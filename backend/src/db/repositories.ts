import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { current, freshMatch, opponent, playerProfiles, type Match } from '../match.ts';
import { simulate } from '../generator.ts';
import type { Ball } from '../engine.ts';
import type { AuthUser, UserRole } from '../auth/jwt.ts';

export interface StoredUser extends AuthUser {
  passwordHash: string;
  createdAt: string;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('Email is already registered');
    this.name = 'DuplicateEmailError';
  }
}

export interface UserRepository {
  findByEmail(email: string): Promise<StoredUser | null>;
  findById(id: string): Promise<AuthUser | null>;
  createUser(input: { email: string; passwordHash: string; name: string; role: UserRole }): Promise<AuthUser>;
  upsertAdmin(input: { email: string; passwordHash: string; name: string }): Promise<AuthUser>;
}

export interface TickResult {
  payload: string;
  ball: Ball & { timestamp: number };
}

export interface MatchRepository {
  readonly state: Match;
  init(): Promise<void>;
  /** Reads the authoritative latest match state (PG checkpoint in multi-instance mode). */
  getFreshState(matchId: string): Promise<Match>;
  getLatestSeq(matchId: string): Promise<number>;
  after(matchId: string, seq: number, through: number, limit?: number): Promise<string[]>;
  tick(random?: () => number): Promise<TickResult>;
  close(): Promise<void>;
}

// ---------- PostgreSQL User Repository ----------

export class PgUserRepository implements UserRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async findByEmail(email: string): Promise<StoredUser | null> {
    const normalized = email.trim().toLowerCase();
    const res = await this.pool.query(
      `SELECT id, email, password_hash, name, role, created_at
       FROM users WHERE lower(email) = $1 LIMIT 1`,
      [normalized],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      name: row.name,
      role: row.role,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async findById(id: string): Promise<AuthUser | null> {
    const res = await this.pool.query(
      `SELECT id, email, name, role FROM users WHERE id = $1 LIMIT 1`,
      [id],
    );
    const row = res.rows[0];
    return row ? { id: row.id, email: row.email, name: row.name, role: row.role } : null;
  }

  async createUser(input: {
    email: string;
    passwordHash: string;
    name: string;
    role: UserRole;
  }): Promise<AuthUser> {
    const normalized = input.email.trim().toLowerCase();
    try {
      const res = await this.pool.query(
        `INSERT INTO users (id, email, password_hash, name, role)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, name, role`,
        [randomUUID(), normalized, input.passwordHash, input.name.trim(), input.role],
      );
      return res.rows[0];
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
        throw new DuplicateEmailError();
      }
      throw err;
    }
  }

  async upsertAdmin(input: { email: string; passwordHash: string; name: string }): Promise<AuthUser> {
    const normalized = input.email.trim().toLowerCase();
    const res = await this.pool.query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT (email) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         name = EXCLUDED.name,
         role = 'admin',
         updated_at = now()
       RETURNING id, email, name, role`,
      [randomUUID(), normalized, input.passwordHash, input.name.trim()],
    );
    return res.rows[0];
  }
}

// ---------- PostgreSQL Transactional Match Repository ----------

export class PgMatchRepository implements MatchRepository {
  private readonly pool: pg.Pool;
  private readonly matchId: string;
  private currentState: Match = freshMatch();

  constructor(pool: pg.Pool, matchId = 'demo') {
    this.pool = pool;
    this.matchId = matchId;
  }

  get state(): Match {
    return this.currentState;
  }

  async init(): Promise<void> {
    const cp = await this.pool.query(
      `SELECT state FROM match_checkpoints WHERE match_id = $1`,
      [this.matchId],
    );
    this.currentState = cp.rows[0] ? (cp.rows[0].state as Match) : freshMatch();

    const maxRes = await this.pool.query(
      `SELECT coalesce(max(seq), 0)::bigint AS seq FROM deliveries WHERE match_id = $1`,
      [this.matchId],
    );
    const maxSeq = Number(maxRes.rows[0]?.seq ?? 0);
    if (maxSeq !== this.currentState.seq) {
      throw Error(`Checkpoint seq (${this.currentState.seq}) does not match deliveries max seq (${maxSeq})`);
    }
  }

  async getFreshState(_matchId: string): Promise<Match> {
    const cp = await this.pool.query(
      `SELECT state FROM match_checkpoints WHERE match_id = $1`,
      [this.matchId],
    );
    if (cp.rows[0]) {
      this.currentState = cp.rows[0].state as Match;
    }
    return this.currentState;
  }

  async getLatestSeq(_matchId: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT coalesce(max(seq), 0)::bigint AS seq FROM deliveries WHERE match_id = $1`,
      [this.matchId],
    );
    return Number(res.rows[0]?.seq ?? 0);
  }

  async after(_matchId: string, seq: number, through: number, limit = 128): Promise<string[]> {
    const res = await this.pool.query(
      `SELECT payload::text AS payload
       FROM deliveries
       WHERE match_id = $1 AND seq > $2 AND seq <= $3
       ORDER BY seq ASC
       LIMIT $4`,
      [this.matchId, seq, through, limit],
    );
    return res.rows.map((r) => String(r.payload));
  }

  async tick(random = Math.random): Promise<TickResult> {
    await this.getFreshState(this.matchId);
    const next = simulate(this.currentState, random);
    const b = { ...next.event, timestamp: Date.now() };
    const payload = JSON.stringify(b);
    const c = current(next.state);
    const overSummary = c.overs[c.overs.length - 1];
    const teamA = b.gameId % 2 ? 'IND' : 'AUS';
    const teamB = opponent(teamA);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Upsert game row
      await client.query(
        `INSERT INTO games (id, match_id, status, team_a, team_b, start_seq)
         VALUES ($1, $2, 'in_progress', $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [b.gameId, this.matchId, teamA, teamB, b.seq],
      );

      if (b.result) {
        await client.query(
          `UPDATE games SET
             status = 'completed',
             winner_team = $2,
             win_by = $3,
             win_margin = $4,
             super_overs_played = $5,
             end_seq = $6,
             ended_at = now()
           WHERE id = $1`,
          [b.gameId, b.result.winner, b.result.by, b.result.margin, b.result.superOver, b.seq],
        );
      }

      // 2. Upsert innings snapshot
      await client.query(
        `INSERT INTO innings (
           game_id, innings_number, super_over, batting_team, bowling_team, target,
           runs, wickets, legal_balls, deliveries_count, wides, no_balls, byes, leg_byes, dot_balls, is_complete
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (game_id, innings_number) DO UPDATE SET
           runs = EXCLUDED.runs,
           wickets = EXCLUDED.wickets,
           legal_balls = EXCLUDED.legal_balls,
           deliveries_count = EXCLUDED.deliveries_count,
           wides = EXCLUDED.wides,
           no_balls = EXCLUDED.no_balls,
           byes = EXCLUDED.byes,
           leg_byes = EXCLUDED.leg_byes,
           dot_balls = EXCLUDED.dot_balls,
           is_complete = EXCLUDED.is_complete`,
        [
          b.gameId,
          c.innings,
          c.superOver,
          c.team,
          opponent(c.team),
          c.target,
          c.runs,
          c.wickets,
          c.legalBalls,
          c.deliveries,
          c.extras.wide,
          c.extras.noBall,
          c.extras.bye,
          c.extras.legBye,
          c.dotBalls,
          c.done,
        ],
      );

      // 3. Insert immutable delivery row
      await client.query(
        `INSERT INTO deliveries (
           seq, match_id, game_id, innings, super_over, over_number, ball_in_over, delivery_in_over,
           phase, batting_team, striker_name, non_striker_name, bowler_name, is_legal, is_free_hit,
           next_free_hit, runs_total, runs_batter, runs_extras, extra_type, runs_charged,
           completed_physical_runs, is_wicket, wicket_type, dismissed_batter, dismissed_by_bowler,
           credited_to_bowler, over_runs, over_complete, bucket, innings_complete, emitted_at_ms, payload
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33::jsonb
         )`,
        [
          b.seq,
          this.matchId,
          b.gameId,
          b.innings,
          b.superOver,
          b.over,
          b.ball,
          b.deliveryInOver,
          b.phase,
          b.team,
          b.batter,
          b.nonStriker,
          b.bowler,
          b.isLegal,
          b.isFreeHit,
          b.nextFreeHit,
          b.runs,
          b.batterRuns,
          b.extras,
          b.extraType,
          b.charged,
          b.completedPhysicalRuns,
          b.isWicket,
          b.wicket,
          b.dismissed,
          b.dismissedByBowler,
          b.creditedToBowler,
          b.overRuns,
          b.overComplete,
          b.bucket,
          b.inningsComplete,
          b.timestamp,
          payload,
        ],
      );

      // 4. Upsert per-over summary
      if (overSummary) {
        await client.query(
          `INSERT INTO overs (
             game_id, innings, over_number, bowler_name, phase, runs_total, runs_charged, extras,
             wickets, legal_balls, deliveries_count, dot_balls, is_complete, is_maiden, bucket, first_seq, last_seq
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
           ON CONFLICT (game_id, innings, over_number) DO UPDATE SET
             runs_total = EXCLUDED.runs_total,
             runs_charged = EXCLUDED.runs_charged,
             extras = EXCLUDED.extras,
             wickets = EXCLUDED.wickets,
             legal_balls = EXCLUDED.legal_balls,
             deliveries_count = EXCLUDED.deliveries_count,
             dot_balls = EXCLUDED.dot_balls,
             is_complete = EXCLUDED.is_complete,
             is_maiden = EXCLUDED.is_maiden,
             bucket = EXCLUDED.bucket,
             last_seq = EXCLUDED.last_seq`,
          [
            b.gameId,
            b.innings,
            overSummary.over,
            overSummary.bowler,
            overSummary.phase,
            overSummary.runs,
            overSummary.charged,
            overSummary.extras,
            overSummary.wickets,
            overSummary.legalBalls,
            overSummary.deliveries,
            overSummary.dots,
            overSummary.complete,
            overSummary.maiden,
            overSummary.bucket,
            overSummary.firstSeq,
            overSummary.lastSeq,
          ],
        );
      }

      // 5. Upsert striker & dismissed batter stats
      const touchedBatters = new Set([b.batter, ...(b.dismissed ? [b.dismissed] : [])]);
      for (const name of touchedBatters) {
        const bs = c.batters[name];
        const order = playerProfiles[name]?.battingOrder ?? 99;
        await client.query(
          `INSERT INTO batting_stats (
             game_id, innings, player_name, team_code, batting_order, runs, balls_faced,
             fours, sixes, dot_balls, is_out, dismissal_type, dismissed_by_bowler, credited_to_bowler
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (game_id, innings, player_name) DO UPDATE SET
             runs = EXCLUDED.runs,
             balls_faced = EXCLUDED.balls_faced,
             fours = EXCLUDED.fours,
             sixes = EXCLUDED.sixes,
             dot_balls = EXCLUDED.dot_balls,
             is_out = EXCLUDED.is_out,
             dismissal_type = EXCLUDED.dismissal_type,
             dismissed_by_bowler = EXCLUDED.dismissed_by_bowler,
             credited_to_bowler = EXCLUDED.credited_to_bowler`,
          [
            b.gameId,
            b.innings,
            name,
            b.team,
            order,
            bs.runs,
            bs.balls,
            bs.fours,
            bs.sixes,
            bs.dots,
            bs.out !== null,
            bs.out,
            bs.dismissedBy,
            bs.creditedToBowler,
          ],
        );
      }

      // 6. Upsert bowler stats
      const bw = c.bowlers[b.bowler];
      await client.query(
        `INSERT INTO bowling_stats (
           game_id, innings, player_name, team_code, legal_balls, runs_conceded,
           wickets, maidens, wides, no_balls, dot_balls
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (game_id, innings, player_name) DO UPDATE SET
           legal_balls = EXCLUDED.legal_balls,
           runs_conceded = EXCLUDED.runs_conceded,
           wickets = EXCLUDED.wickets,
           maidens = EXCLUDED.maidens,
           wides = EXCLUDED.wides,
           no_balls = EXCLUDED.no_balls,
           dot_balls = EXCLUDED.dot_balls`,
        [
          b.gameId,
          b.innings,
          b.bowler,
          opponent(b.team),
          bw.balls,
          bw.runs,
          bw.wickets,
          bw.maidens,
          bw.wides,
          bw.noBalls,
          bw.dots,
        ],
      );

      // 7. Fall of wicket + partnership records
      if (b.isWicket) {
        const fow = c.fallOfWickets[c.fallOfWickets.length - 1];
        if (fow) {
          await client.query(
            `INSERT INTO fall_of_wickets (
               game_id, innings, wicket_number, dismissed_batter, dismissal_type,
               bowler_name, credited_to_bowler, team_runs, legal_balls, seq
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (game_id, innings, wicket_number) DO NOTHING`,
            [
              b.gameId,
              b.innings,
              fow.wicket,
              fow.batter,
              fow.dismissal,
              fow.bowler,
              fow.creditedToBowler,
              fow.teamRuns,
              fow.legalBalls,
              fow.seq,
            ],
          );
        }
        const closedP = c.partnerships[c.partnerships.length - 1];
        if (closedP) {
          await client.query(
            `INSERT INTO partnerships (
               game_id, innings, wicket_number, batter_a, batter_b, runs, balls, is_active, start_seq, end_seq
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,false,$8,$9)
             ON CONFLICT (game_id, innings, wicket_number) DO UPDATE SET
               runs = EXCLUDED.runs, balls = EXCLUDED.balls, is_active = false, end_seq = EXCLUDED.end_seq`,
            [b.gameId, b.innings, closedP.wicket, closedP.batterA, closedP.batterB, closedP.runs, closedP.balls, closedP.startSeq, closedP.endSeq],
          );
        }
      } else {
        const activeP = c.currentPartnership;
        await client.query(
          `INSERT INTO partnerships (
             game_id, innings, wicket_number, batter_a, batter_b, runs, balls, is_active, start_seq, end_seq
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (game_id, innings, wicket_number) DO UPDATE SET
             runs = EXCLUDED.runs, balls = EXCLUDED.balls, is_active = EXCLUDED.is_active, end_seq = EXCLUDED.end_seq`,
          [
            b.gameId,
            b.innings,
            activeP.wicket,
            activeP.batterA,
            activeP.batterB,
            activeP.runs,
            activeP.balls,
            activeP.active,
            activeP.startSeq || b.seq,
            activeP.endSeq,
          ],
        );
      }

      // 8. Update checkpoint, match head, and durable event outbox atomically
      await client.query(
        `INSERT INTO match_checkpoints (match_id, game_id, seq, state, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (match_id) DO UPDATE SET
           game_id = EXCLUDED.game_id,
           seq = EXCLUDED.seq,
           state = EXCLUDED.state,
           updated_at = now()`,
        [this.matchId, b.gameId, b.seq, JSON.stringify(next.state)],
      );

      await client.query(
        `UPDATE matches SET current_game_id = $2, last_seq = $3 WHERE id = $1`,
        [this.matchId, b.gameId, b.seq],
      );

      await client.query(
        `INSERT INTO event_outbox (match_id, seq, event_type, payload)
         VALUES ($1, $2, 'ball', $3::jsonb)`,
        [this.matchId, b.seq, payload],
      );

      await client.query('COMMIT');
      this.currentState = next.state;
      return { payload, ball: b };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    // Pool lifecycle is managed by the caller so API/worker/simulator share connections cleanly.
  }
}
