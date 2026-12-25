import type pg from 'pg';

export interface RetentionOptions {
  matchId?: string;
  currentGameId: number;
  retentionDays?: number;
  outboxHours?: number;
  usageDays?: number;
  chatDays?: number;
}

export interface RetentionResult {
  outboxDeleted: number;
  gamesDeleted: number;
  deliveriesDeleted: number;
  usageDeleted: number;
  chatDeleted: number;
}

/**
 * FK-safe rolling retention job for PostgreSQL.
 *
 * Safety invariants:
 * - Never deletes the active game (id < currentGameId AND status = 'completed' AND ended_at < cutoff).
 * - Never resets the global delivery sequence (`seq`).
 * - Never deletes `users`, `leaderboard_entries`, `push_subscriptions`, `matches`,
 *   `match_checkpoints`, `simulator_leases`, `teams`, or `players`.
 * - Deletes strictly child -> parent inside a single transaction.
 */
export async function pruneExpiredData(
  pool: pg.Pool,
  options: RetentionOptions,
): Promise<RetentionResult> {
  const matchId = options.matchId ?? 'demo';
  const retentionDays = Math.max(1, Math.floor(options.retentionDays ?? 3));
  const outboxHours = Math.max(1, Math.floor(options.outboxHours ?? 24));
  const usageDays = Math.max(1, Math.floor(options.usageDays ?? 7));
  const chatDays = Math.max(1, Math.floor(options.chatDays ?? 30));

  const outboxRes = await pool.query(
    `DELETE FROM event_outbox
     WHERE published_at IS NOT NULL
       AND published_at < now() - ($1::int * INTERVAL '1 hour')`,
    [outboxHours],
  );
  const outboxDeleted = outboxRes.rowCount ?? 0;

  let gamesDeleted = 0;
  let deliveriesDeleted = 0;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const oldGamesRes = await client.query<{ id: number }>(
      `SELECT id
       FROM games
       WHERE match_id = $1
         AND id < $2
         AND status = 'completed'
         AND ended_at IS NOT NULL
         AND ended_at < now() - ($3::int * INTERVAL '1 day')
       ORDER BY id ASC
       LIMIT 200`,
      [matchId, options.currentGameId, retentionDays],
    );

    const oldIds = oldGamesRes.rows.map((r) => Number(r.id));
    if (oldIds.length > 0) {
      // Child -> parent FK-safe order
      await client.query(`DELETE FROM ai_commentary WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM fall_of_wickets WHERE game_id = ANY($1::int[])`, [oldIds]);
      const delRes = await client.query(`DELETE FROM deliveries WHERE game_id = ANY($1::int[])`, [oldIds]);
      deliveriesDeleted = delRes.rowCount ?? 0;
      await client.query(`DELETE FROM prediction_results WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM predictions WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM ai_summaries WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM partnerships WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM bowling_stats WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM batting_stats WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM overs WHERE game_id = ANY($1::int[])`, [oldIds]);
      await client.query(`DELETE FROM innings WHERE game_id = ANY($1::int[])`, [oldIds]);
      const gRes = await client.query(`DELETE FROM games WHERE id = ANY($1::int[])`, [oldIds]);
      gamesDeleted = gRes.rowCount ?? 0;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const usageRes = await pool.query(
    `DELETE FROM ai_usage_records WHERE created_at < now() - ($1::int * INTERVAL '1 day')`,
    [usageDays],
  );
  const chatRes = await pool.query(
    `DELETE FROM chat_messages WHERE created_at < now() - ($1::int * INTERVAL '1 day')`,
    [chatDays],
  );

  return {
    outboxDeleted,
    gamesDeleted,
    deliveriesDeleted,
    usageDeleted: usageRes.rowCount ?? 0,
    chatDeleted: chatRes.rowCount ?? 0,
  };
}
