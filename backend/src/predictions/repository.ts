import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type pg from 'pg';
import {
  bucket as toBucket,
  maxBalls,
  scorePredictionBucket,
  type Bucket,
  type Match,
} from '../../../packages/shared/src/cricket.ts';
import { current, prepare } from '../match.ts';
import type { Ball } from '../engine.ts';

export type PredictionStatus = 'open' | 'locked' | 'scored' | 'void';
export type PredictionOutcome = 'exact' | 'adjacent' | 'miss' | 'void';

export interface PredictionRecord {
  id: string;
  userId: string;
  matchId: string;
  gameId: number;
  innings: number;
  over: number;
  bucket: Bucket;
  status: PredictionStatus;
  submittedAt: string;
}

export interface PredictionHistoryItem extends PredictionRecord {
  result: {
    actualBucket: Bucket | null;
    actualRuns: number;
    points: number;
    outcome: PredictionOutcome;
    settledAt: string;
  } | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  exactHits: number;
  adjacentHits: number;
  accuracy: number;
  currentStreak: number;
  bestStreak: number;
}

export interface OpenPredictionWindow {
  gameId: number;
  innings: number;
  currentOver: number;
  currentOverLocked: boolean;
  nextOpenOver: number | null;
  maxOvers: number;
}

export class PredictionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'PredictionError';
    this.status = status;
  }
}

export interface SettlementSummary {
  lockedCount: number;
  settledCount: number;
  voidedCount: number;
}

export interface PredictionRepository {
  submit(input: {
    userId: string;
    matchId: string;
    innings: number;
    over: number;
    bucket: Bucket;
    matchState: Match;
  }): Promise<PredictionRecord>;
  /** Lock predictions on delivery 1 and settle/void on over or incomplete-innings end. */
  processBallTransition(matchId: string, ball: Ball): Promise<SettlementSummary>;
  getLeaderboard(matchId: string, limit?: number): Promise<LeaderboardEntry[]>;
  getUserStanding(matchId: string, userId: string): Promise<LeaderboardEntry | null>;
  getUserHistory(matchId: string, userId: string, limit?: number): Promise<PredictionHistoryItem[]>;
}

/**
 * Pure helper computing which over is currently open for predictions.
 * Never allows predicting an over whose first delivery (even wide/no-ball) has occurred.
 */
export function computePredictionWindow(state: Match): OpenPredictionWindow {
  const ready = prepare(state);
  const c = current(ready);
  const maxOvers = Math.floor(maxBalls(c) / 6);
  const currentOver = Math.floor(c.legalBalls / 6) + 1;
  const currentOverLocked = c.inOver > 0;
  const candidate = currentOverLocked ? currentOver + 1 : currentOver;
  return {
    gameId: ready.gameId,
    innings: c.innings,
    currentOver,
    currentOverLocked,
    nextOpenOver: candidate <= maxOvers ? candidate : null,
    maxOvers,
  };
}

function validateWindow(state: Match, reqInnings: number, reqOver: number): { gameId: number } {
  const win = computePredictionWindow(state);
  if (reqInnings !== win.innings) {
    throw new PredictionError(
      409,
      `Predictions are only accepted for the active innings (${win.innings})`,
    );
  }
  if (reqOver < 1 || reqOver > win.maxOvers) {
    throw new PredictionError(400, `Over must be between 1 and ${win.maxOvers} for innings ${win.innings}`);
  }
  if (reqOver < win.currentOver) {
    throw new PredictionError(409, `Over ${reqOver} has already finished`);
  }
  if (reqOver === win.currentOver && win.currentOverLocked) {
    throw new PredictionError(409, `Over ${reqOver} is locked because its first delivery has occurred`);
  }
  return { gameId: win.gameId };
}

function outcomeForPoints(points: number): PredictionOutcome {
  if (points === 10) return 'exact';
  if (points === 3) return 'adjacent';
  return 'miss';
}

function formatAccuracy(exactHits: number, total: number): number {
  if (total === 0) return 0;
  return Number(((exactHits * 100) / total).toFixed(1));
}

// ---------- SQLite Implementation (Zero-Docker Dev & Automated Tests) ----------

export class SqlitePredictionRepository implements PredictionRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        game_id INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        over_number INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'locked', 'scored', 'void')),
        submitted_at TEXT NOT NULL,
        UNIQUE(user_id, game_id, innings, over_number)
      );
      CREATE INDEX IF NOT EXISTS idx_pred_settle ON predictions(game_id, innings, over_number, status);

      CREATE TABLE IF NOT EXISTS prediction_results (
        id TEXT PRIMARY KEY,
        prediction_id TEXT NOT NULL UNIQUE REFERENCES predictions(id),
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        game_id INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        over_number INTEGER NOT NULL,
        predicted_bucket TEXT NOT NULL,
        actual_bucket TEXT,
        actual_runs INTEGER NOT NULL,
        points INTEGER NOT NULL CHECK(points IN (0, 3, 10)),
        outcome TEXT NOT NULL CHECK(outcome IN ('exact', 'adjacent', 'miss', 'void')),
        settled_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS leaderboard_entries (
        match_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        predictions_total INTEGER NOT NULL DEFAULT 0,
        exact_hits INTEGER NOT NULL DEFAULT 0,
        adjacent_hits INTEGER NOT NULL DEFAULT 0,
        current_streak INTEGER NOT NULL DEFAULT 0,
        best_streak INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(match_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_lb_rank
        ON leaderboard_entries(match_id, points DESC, exact_hits DESC, updated_at ASC);
    `);
  }

  async submit(input: {
    userId: string;
    matchId: string;
    innings: number;
    over: number;
    bucket: Bucket;
    matchState: Match;
  }): Promise<PredictionRecord> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const { gameId } = validateWindow(input.matchState, input.innings, input.over);
      const id = randomUUID();
      const submittedAt = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO predictions (id, user_id, match_id, game_id, innings, over_number, bucket, status, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
        )
        .run(id, input.userId, input.matchId, gameId, input.innings, input.over, input.bucket, submittedAt);
      this.db.exec('COMMIT');
      return {
        id,
        userId: input.userId,
        matchId: input.matchId,
        gameId,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket,
        status: 'open',
        submittedAt,
      };
    } catch (err: unknown) {
      this.db.exec('ROLLBACK');
      if (err instanceof PredictionError) throw err;
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE constraint')) {
        throw new PredictionError(409, 'Prediction already submitted for this over');
      }
      throw err;
    }
  }

  async processBallTransition(matchId: string, ball: Ball): Promise<SettlementSummary> {
    let lockedCount = 0;
    let settledCount = 0;
    let voidedCount = 0;
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Lock immediately on the first delivery of an over (even a wide or no-ball!).
      if (ball.deliveryInOver === 1) {
        const res = this.db
          .prepare(
            `UPDATE predictions SET status = 'locked'
             WHERE match_id = ? AND game_id = ? AND innings = ? AND over_number = ? AND status = 'open'`,
          )
          .run(matchId, ball.gameId, ball.innings, ball.over);
        lockedCount = Number(res.changes ?? 0);
      }

      const shouldVoid = ball.inningsComplete && !ball.overComplete;
      if (ball.overComplete || shouldVoid) {
        const rows = this.db
          .prepare(
            `SELECT id, user_id, bucket FROM predictions
             WHERE match_id = ? AND game_id = ? AND innings = ? AND over_number = ?
               AND status IN ('open', 'locked')`,
          )
          .all(matchId, ball.gameId, ball.innings, ball.over);

        const actualBucket = ball.overComplete ? (ball.bucket ?? toBucket(ball.overRuns)) : null;

        for (const row of rows) {
          const predId = String(row.id);
          const userId = String(row.user_id);
          const predictedBucket = String(row.bucket) as Bucket;

          // Idempotency guard: skip if already settled.
          const exists = this.db
            .prepare('SELECT 1 FROM prediction_results WHERE prediction_id = ?')
            .get(predId);
          if (exists) continue;

          if (shouldVoid) {
            this.db
              .prepare(
                `INSERT INTO prediction_results
                 (id, prediction_id, user_id, match_id, game_id, innings, over_number,
                  predicted_bucket, actual_bucket, actual_runs, points, outcome, settled_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 'void', ?)`,
              )
              .run(randomUUID(), predId, userId, matchId, ball.gameId, ball.innings, ball.over, predictedBucket, ball.overRuns, now);
            this.db.prepare(`UPDATE predictions SET status = 'void' WHERE id = ?`).run(predId);
            voidedCount++;
            continue;
          }

          const points = scorePredictionBucket(predictedBucket, actualBucket!);
          const outcome = outcomeForPoints(points);

          this.db
            .prepare(
              `INSERT INTO prediction_results
               (id, prediction_id, user_id, match_id, game_id, innings, over_number,
                predicted_bucket, actual_bucket, actual_runs, points, outcome, settled_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              randomUUID(),
              predId,
              userId,
              matchId,
              ball.gameId,
              ball.innings,
              ball.over,
              predictedBucket,
              actualBucket,
              ball.overRuns,
              points,
              outcome,
              now,
            );
          this.db.prepare(`UPDATE predictions SET status = 'scored' WHERE id = ?`).run(predId);

          const existing = this.db
            .prepare(
              `SELECT points, predictions_total, exact_hits, adjacent_hits, current_streak, best_streak
               FROM leaderboard_entries WHERE match_id = ? AND user_id = ?`,
            )
            .get(matchId, userId);

          const prevPoints = Number(existing?.points ?? 0);
          const prevTotal = Number(existing?.predictions_total ?? 0);
          const prevExact = Number(existing?.exact_hits ?? 0);
          const prevAdj = Number(existing?.adjacent_hits ?? 0);
          const prevStreak = Number(existing?.current_streak ?? 0);
          const prevBest = Number(existing?.best_streak ?? 0);
          const nextStreak = points > 0 ? prevStreak + 1 : 0;
          const nextBest = Math.max(prevBest, nextStreak);

          this.db
            .prepare(
              `INSERT INTO leaderboard_entries
               (match_id, user_id, points, predictions_total, exact_hits, adjacent_hits, current_streak, best_streak, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(match_id, user_id) DO UPDATE SET
                 points = excluded.points,
                 predictions_total = excluded.predictions_total,
                 exact_hits = excluded.exact_hits,
                 adjacent_hits = excluded.adjacent_hits,
                 current_streak = excluded.current_streak,
                 best_streak = excluded.best_streak,
                 updated_at = excluded.updated_at`,
            )
            .run(
              matchId,
              userId,
              prevPoints + points,
              prevTotal + 1,
              prevExact + (outcome === 'exact' ? 1 : 0),
              prevAdj + (outcome === 'adjacent' ? 1 : 0),
              nextStreak,
              nextBest,
              now,
            );

          settledCount++;
        }
      }

      this.db.exec('COMMIT');
      return { lockedCount, settledCount, voidedCount };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private rankAll(matchId: string): LeaderboardEntry[] {
    const rows = this.db
      .prepare(
        `SELECT l.user_id, u.name, l.points, l.predictions_total, l.exact_hits,
                l.adjacent_hits, l.current_streak, l.best_streak
         FROM leaderboard_entries l
         JOIN users u ON u.id = l.user_id
         WHERE l.match_id = ?
         ORDER BY l.points DESC, l.exact_hits DESC, l.updated_at ASC`,
      )
      .all(matchId);

    return rows.map((r, idx) => {
      const total = Number(r.predictions_total);
      const exact = Number(r.exact_hits);
      return {
        rank: idx + 1,
        userId: String(r.user_id),
        name: String(r.name),
        points: Number(r.points),
        predictions: total,
        exactHits: exact,
        adjacentHits: Number(r.adjacent_hits),
        accuracy: formatAccuracy(exact, total),
        currentStreak: Number(r.current_streak),
        bestStreak: Number(r.best_streak),
      };
    });
  }

  async getLeaderboard(matchId: string, limit = 50): Promise<LeaderboardEntry[]> {
    return this.rankAll(matchId).slice(0, limit);
  }

  async getUserStanding(matchId: string, userId: string): Promise<LeaderboardEntry | null> {
    return this.rankAll(matchId).find((e) => e.userId === userId) ?? null;
  }

  async getUserHistory(matchId: string, userId: string, limit = 50): Promise<PredictionHistoryItem[]> {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.user_id, p.match_id, p.game_id, p.innings, p.over_number,
                p.bucket, p.status, p.submitted_at,
                r.actual_bucket, r.actual_runs, r.points, r.outcome, r.settled_at
         FROM predictions p
         LEFT JOIN prediction_results r ON r.prediction_id = p.id
         WHERE p.match_id = ? AND p.user_id = ?
         ORDER BY p.submitted_at DESC
         LIMIT ?`,
      )
      .all(matchId, userId, limit);

    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      matchId: String(r.match_id),
      gameId: Number(r.game_id),
      innings: Number(r.innings),
      over: Number(r.over_number),
      bucket: String(r.bucket) as Bucket,
      status: String(r.status) as PredictionStatus,
      submittedAt: String(r.submitted_at),
      result:
        r.outcome === null || r.outcome === undefined
          ? null
          : {
              actualBucket: r.actual_bucket === null ? null : (String(r.actual_bucket) as Bucket),
              actualRuns: Number(r.actual_runs),
              points: Number(r.points),
              outcome: String(r.outcome) as PredictionOutcome,
              settledAt: String(r.settled_at),
            },
    }));
  }
}

// ---------- PostgreSQL Implementation (Production ACID Source of Truth) ----------

export class PgPredictionRepository implements PredictionRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async submit(input: {
    userId: string;
    matchId: string;
    innings: number;
    over: number;
    bucket: Bucket;
  }): Promise<PredictionRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize prediction acceptance against simulator delivery-1 commit using row lock on match_checkpoints.
      const cp = await client.query<{ state: Match }>(
        `SELECT state FROM match_checkpoints WHERE match_id = $1 FOR UPDATE`,
        [input.matchId],
      );
      if (!cp.rows[0]) throw new PredictionError(404, 'Match state not initialized');

      const { gameId } = validateWindow(cp.rows[0].state, input.innings, input.over);
      const res = await client.query(
        `INSERT INTO predictions (id, user_id, match_id, game_id, innings, over_number, bucket, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
         RETURNING id, user_id, match_id, game_id, innings, over_number, bucket, status, submitted_at`,
        [randomUUID(), input.userId, input.matchId, gameId, input.innings, input.over, input.bucket],
      );
      await client.query('COMMIT');
      const r = res.rows[0];
      return {
        id: r.id,
        userId: r.user_id,
        matchId: r.match_id,
        gameId: r.game_id,
        innings: r.innings,
        over: r.over_number,
        bucket: r.bucket,
        status: r.status,
        submittedAt: new Date(r.submitted_at).toISOString(),
      };
    } catch (err: unknown) {
      await client.query('ROLLBACK');
      if (err instanceof PredictionError) throw err;
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
        throw new PredictionError(409, 'Prediction already submitted for this over');
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async processBallTransition(matchId: string, ball: Ball): Promise<SettlementSummary> {
    const client = await this.pool.connect();
    let lockedCount = 0;
    let settledCount = 0;
    let voidedCount = 0;

    try {
      await client.query('BEGIN');

      if (ball.deliveryInOver === 1) {
        const lockRes = await client.query(
          `UPDATE predictions SET status = 'locked'
           WHERE match_id = $1 AND game_id = $2 AND innings = $3 AND over_number = $4 AND status = 'open'`,
          [matchId, ball.gameId, ball.innings, ball.over],
        );
        lockedCount = lockRes.rowCount ?? 0;
      }

      const shouldVoid = ball.inningsComplete && !ball.overComplete;
      if (ball.overComplete || shouldVoid) {
        const preds = await client.query<{ id: string; user_id: string; bucket: Bucket }>(
          `SELECT id, user_id, bucket FROM predictions
           WHERE match_id = $1 AND game_id = $2 AND innings = $3 AND over_number = $4
             AND status IN ('open', 'locked')
           FOR UPDATE`,
          [matchId, ball.gameId, ball.innings, ball.over],
        );

        const actualBucket = ball.overComplete ? (ball.bucket ?? toBucket(ball.overRuns)) : null;

        for (const p of preds.rows) {
          if (shouldVoid) {
            const ins = await client.query(
              `INSERT INTO prediction_results (
                 id, prediction_id, user_id, match_id, game_id, innings, over_number,
                 predicted_bucket, actual_bucket, actual_runs, points, outcome
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,0,'void')
               ON CONFLICT (prediction_id) DO NOTHING`,
              [randomUUID(), p.id, p.user_id, matchId, ball.gameId, ball.innings, ball.over, p.bucket, ball.overRuns],
            );
            await client.query(`UPDATE predictions SET status = 'void' WHERE id = $1`, [p.id]);
            if (ins.rowCount) voidedCount++;
            continue;
          }

          const points = scorePredictionBucket(p.bucket, actualBucket!);
          const outcome = outcomeForPoints(points);

          const ins = await client.query(
            `INSERT INTO prediction_results (
               id, prediction_id, user_id, match_id, game_id, innings, over_number,
               predicted_bucket, actual_bucket, actual_runs, points, outcome
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             ON CONFLICT (prediction_id) DO NOTHING`,
            [
              randomUUID(),
              p.id,
              p.user_id,
              matchId,
              ball.gameId,
              ball.innings,
              ball.over,
              p.bucket,
              actualBucket,
              ball.overRuns,
              points,
              outcome,
            ],
          );
          await client.query(`UPDATE predictions SET status = 'scored' WHERE id = $1`, [p.id]);
          if (!ins.rowCount) continue;

          await client.query(
            `INSERT INTO leaderboard_entries (
               match_id, user_id, points, predictions_total, exact_hits, adjacent_hits,
               current_streak, best_streak, updated_at
             ) VALUES ($1, $2, $3, 1, $4, $5, $6, $6, now())
             ON CONFLICT (match_id, user_id) DO UPDATE SET
               points = leaderboard_entries.points + EXCLUDED.points,
               predictions_total = leaderboard_entries.predictions_total + 1,
               exact_hits = leaderboard_entries.exact_hits + EXCLUDED.exact_hits,
               adjacent_hits = leaderboard_entries.adjacent_hits + EXCLUDED.adjacent_hits,
               current_streak = CASE WHEN EXCLUDED.points > 0 THEN leaderboard_entries.current_streak + 1 ELSE 0 END,
               best_streak = GREATEST(
                 leaderboard_entries.best_streak,
                 CASE WHEN EXCLUDED.points > 0 THEN leaderboard_entries.current_streak + 1 ELSE 0 END
               ),
               updated_at = now()`,
            [
              matchId,
              p.user_id,
              points,
              outcome === 'exact' ? 1 : 0,
              outcome === 'adjacent' ? 1 : 0,
              points > 0 ? 1 : 0,
            ],
          );
          settledCount++;
        }
      }

      await client.query('COMMIT');
      return { lockedCount, settledCount, voidedCount };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getLeaderboard(matchId: string, limit = 50): Promise<LeaderboardEntry[]> {
    const res = await this.pool.query(
      `SELECT l.user_id, u.name, l.points, l.predictions_total, l.exact_hits,
              l.adjacent_hits, l.current_streak, l.best_streak,
              ROW_NUMBER() OVER (ORDER BY l.points DESC, l.exact_hits DESC, l.updated_at ASC) AS rank
       FROM leaderboard_entries l
       JOIN users u ON u.id = l.user_id
       WHERE l.match_id = $1
       ORDER BY rank ASC
       LIMIT $2`,
      [matchId, limit],
    );
    return res.rows.map((r) => ({
      rank: Number(r.rank),
      userId: r.user_id,
      name: r.name,
      points: Number(r.points),
      predictions: Number(r.predictions_total),
      exactHits: Number(r.exact_hits),
      adjacentHits: Number(r.adjacent_hits),
      accuracy: formatAccuracy(Number(r.exact_hits), Number(r.predictions_total)),
      currentStreak: Number(r.current_streak),
      bestStreak: Number(r.best_streak),
    }));
  }

  async getUserStanding(matchId: string, userId: string): Promise<LeaderboardEntry | null> {
    const res = await this.pool.query(
      `WITH ranked AS (
         SELECT l.user_id, u.name, l.points, l.predictions_total, l.exact_hits,
                l.adjacent_hits, l.current_streak, l.best_streak,
                ROW_NUMBER() OVER (ORDER BY l.points DESC, l.exact_hits DESC, l.updated_at ASC) AS rank
         FROM leaderboard_entries l
         JOIN users u ON u.id = l.user_id
         WHERE l.match_id = $1
       )
       SELECT * FROM ranked WHERE user_id = $2`,
      [matchId, userId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      rank: Number(r.rank),
      userId: r.user_id,
      name: r.name,
      points: Number(r.points),
      predictions: Number(r.predictions_total),
      exactHits: Number(r.exact_hits),
      adjacentHits: Number(r.adjacent_hits),
      accuracy: formatAccuracy(Number(r.exact_hits), Number(r.predictions_total)),
      currentStreak: Number(r.current_streak),
      bestStreak: Number(r.best_streak),
    };
  }

  async getUserHistory(matchId: string, userId: string, limit = 50): Promise<PredictionHistoryItem[]> {
    const res = await this.pool.query(
      `SELECT p.id, p.user_id, p.match_id, p.game_id, p.innings, p.over_number,
              p.bucket, p.status, p.submitted_at,
              r.actual_bucket, r.actual_runs, r.points, r.outcome, r.settled_at
       FROM predictions p
       LEFT JOIN prediction_results r ON r.prediction_id = p.id
       WHERE p.match_id = $1 AND p.user_id = $2
       ORDER BY p.submitted_at DESC
       LIMIT $3`,
      [matchId, userId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      matchId: r.match_id,
      gameId: Number(r.game_id),
      innings: Number(r.innings),
      over: Number(r.over_number),
      bucket: r.bucket,
      status: r.status,
      submittedAt: new Date(r.submitted_at).toISOString(),
      result: r.outcome
        ? {
            actualBucket: r.actual_bucket,
            actualRuns: Number(r.actual_runs),
            points: Number(r.points),
            outcome: r.outcome,
            settledAt: new Date(r.settled_at).toISOString(),
          }
        : null,
    }));
  }
}

