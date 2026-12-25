import type pg from 'pg';
import type { EventBus } from '../redis/bus.ts';

export interface OutboxRow {
  id: number;
  matchId: string;
  seq: number | null;
  eventType: string;
  payload: string;
}

export interface OutboxStore {
  fetchUnpublished(matchId: string, limit?: number): Promise<OutboxRow[]>;
  markPublished(ids: number[]): Promise<void>;
  prunePublished?(olderThanHours: number): Promise<number>;
}

/**
 * PostgreSQL outbox store for durable post-commit event publishing.
 */
export class PgOutboxStore implements OutboxStore {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async fetchUnpublished(matchId: string, limit = 100): Promise<OutboxRow[]> {
    const res = await this.pool.query(
      `SELECT id, match_id, seq, event_type, payload::text AS payload
       FROM event_outbox
       WHERE match_id = $1 AND published_at IS NULL
       ORDER BY id ASC
       LIMIT $2`,
      [matchId, limit],
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      matchId: String(r.match_id),
      seq: r.seq === null ? null : Number(r.seq),
      eventType: String(r.event_type),
      payload: String(r.payload),
    }));
  }

  async markPublished(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query(
      `UPDATE event_outbox SET published_at = now() WHERE id = ANY($1::bigint[])`,
      [ids],
    );
  }

  async prunePublished(olderThanHours = 24): Promise<number> {
    const res = await this.pool.query(
      `DELETE FROM event_outbox
       WHERE published_at IS NOT NULL
         AND published_at < now() - ($1::int * INTERVAL '1 hour')`,
      [olderThanHours],
    );
    return res.rowCount ?? 0;
  }
}

/**
 * Drains unpublished event_outbox rows to the EventBus.
 * Guarantees that if the simulator crashes between DB COMMIT and Redis PUBLISH,
 * committed events are still fanned out once leadership recovers.
 */
export class OutboxRelay {
  private readonly store: OutboxStore;
  private readonly bus: EventBus;
  private readonly matchId: string;
  private draining = false;

  constructor(store: OutboxStore, bus: EventBus, matchId = 'demo') {
    this.store = store;
    this.bus = bus;
    this.matchId = matchId;
  }

  async flush(limit = 100): Promise<number> {
    if (this.draining || !this.bus.isHealthy()) return 0;
    this.draining = true;
    try {
      const rows = await this.store.fetchUnpublished(this.matchId, limit);
      if (rows.length === 0) return 0;

      const publishedIds: number[] = [];
      for (const row of rows) {
        await this.bus.publish({
          matchId: row.matchId,
          eventType: row.eventType,
          seq: row.seq,
          payload: row.payload,
        });
        publishedIds.push(row.id);
      }
      await this.store.markPublished(publishedIds);
      return publishedIds.length;
    } finally {
      this.draining = false;
    }
  }

  async prunePublished(olderThanHours = 24): Promise<number> {
    if (!this.store.prunePublished) return 0;
    return this.store.prunePublished(olderThanHours);
  }
}
