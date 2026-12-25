import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { runMigrations } from '../src/db/migrate.ts';
import { seedReferenceData } from '../src/db/seed.ts';
import { opponent, type Match } from '../src/match.ts';

/**
 * Safe one-time migration from legacy SQLite (data/demo.sqlite) to PostgreSQL.
 * Preserves global seq and gameId values idempotently (ON CONFLICT DO NOTHING).
 *
 * Usage: DATABASE_URL=... DB_PATH=data/demo.sqlite node scripts/migrate-sqlite-to-pg.ts
 */
async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const sqlitePath = process.env.DB_PATH ?? 'data/demo.sqlite';
  if (!databaseUrl) throw Error('DATABASE_URL is required');

  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const pool = new pg.Pool({ connectionString: databaseUrl });

  try {
    await runMigrations(pool);
    await seedReferenceData(pool);

    const cpRow = sqlite.prepare('SELECT state FROM checkpoint WHERE id = 1').get();
    if (!cpRow) {
      console.log('No SQLite checkpoint found; nothing to migrate.');
      return;
    }
    const state: Match = JSON.parse(String(cpRow.state));
    const rows = sqlite
      .prepare('SELECT seq, game, innings, over_number, payload FROM balls ORDER BY seq ASC')
      .all();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const row of rows) {
        const b = JSON.parse(String(row.payload));
        const teamA = b.gameId % 2 ? 'IND' : 'AUS';
        await client.query(
          `INSERT INTO games (id, match_id, status, team_a, team_b, start_seq)
           VALUES ($1, 'demo', 'in_progress', $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [b.gameId, teamA, opponent(teamA), b.seq],
        );
        await client.query(
          `INSERT INTO deliveries (
             seq, match_id, game_id, innings, super_over, over_number, ball_in_over, delivery_in_over,
             phase, batting_team, striker_name, non_striker_name, bowler_name, is_legal, is_free_hit,
             next_free_hit, runs_total, runs_batter, runs_extras, extra_type, runs_charged,
             completed_physical_runs, is_wicket, wicket_type, dismissed_batter, dismissed_by_bowler,
             credited_to_bowler, over_runs, over_complete, bucket, innings_complete, emitted_at_ms, payload
           ) VALUES (
             $1,'demo',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32::jsonb
           ) ON CONFLICT (seq) DO NOTHING`,
          [
            b.seq,
            b.gameId,
            b.innings,
            b.superOver ?? 0,
            b.over,
            b.ball,
            b.deliveryInOver ?? b.ball,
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
            b.completedPhysicalRuns ?? 0,
            b.isWicket,
            b.wicket,
            b.dismissed,
            b.dismissedByBowler ?? null,
            b.creditedToBowler ?? false,
            b.overRuns,
            b.overComplete,
            b.bucket,
            b.inningsComplete,
            b.timestamp ?? Date.now(),
            JSON.stringify(b),
          ],
        );
      }

      await client.query(
        `INSERT INTO match_checkpoints (match_id, game_id, seq, state, updated_at)
         VALUES ('demo', $1, $2, $3::jsonb, now())
         ON CONFLICT (match_id) DO UPDATE SET
           game_id = EXCLUDED.game_id, seq = EXCLUDED.seq, state = EXCLUDED.state, updated_at = now()`,
        [state.gameId, state.seq, JSON.stringify(state)],
      );
      await client.query(
        `UPDATE matches SET current_game_id = $1, last_seq = $2 WHERE id = 'demo'`,
        [state.gameId, state.seq],
      );
      await client.query('COMMIT');
      console.log(`Migrated ${rows.length} deliveries up to seq=${state.seq} (gameId=${state.gameId}).`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    sqlite.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
