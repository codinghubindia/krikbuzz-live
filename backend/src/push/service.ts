import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type pg from 'pg';
import * as webpush from 'web-push';
import type { Ball } from '../engine.ts';

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  matchId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  lastSentSeq: number | null;
}

export interface PushSubscriptionRepository {
  upsert(input: {
    userId: string;
    matchId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }): Promise<PushSubscriptionRecord>;
  remove(userId: string, endpoint: string): Promise<boolean>;
  hasSubscription(userId: string, matchId: string): Promise<boolean>;
  listForMatch(matchId: string): Promise<PushSubscriptionRecord[]>;
  markSent(id: string, seq: number): Promise<void>;
  deleteByEndpoint(endpoint: string): Promise<void>;
}

// ---------- SQLite Implementation ----------

export class SqlitePushSubscriptionRepository implements PushSubscriptionRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        match_id TEXT NOT NULL DEFAULT 'demo',
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        last_sent_seq INTEGER,
        created_at TEXT NOT NULL
      );
    `);
  }

  async upsert(input: {
    userId: string;
    matchId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }): Promise<PushSubscriptionRecord> {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (id, user_id, match_id, endpoint, p256dh, auth, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           user_id = excluded.user_id,
           match_id = excluded.match_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth`,
      )
      .run(id, input.userId, input.matchId, input.endpoint, input.p256dh, input.auth, new Date().toISOString());

    const row = this.db
      .prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?')
      .get(input.endpoint)!;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      matchId: String(row.match_id),
      endpoint: String(row.endpoint),
      p256dh: String(row.p256dh),
      auth: String(row.auth),
      lastSentSeq: row.last_sent_seq === null ? null : Number(row.last_sent_seq),
    };
  }

  async remove(userId: string, endpoint: string): Promise<boolean> {
    const res = this.db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .run(userId, endpoint);
    return Number(res.changes ?? 0) > 0;
  }

  async hasSubscription(userId: string, matchId: string): Promise<boolean> {
    const row = this.db
      .prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? AND match_id = ? LIMIT 1')
      .get(userId, matchId);
    return !!row;
  }

  async listForMatch(matchId: string): Promise<PushSubscriptionRecord[]> {
    const rows = this.db.prepare('SELECT * FROM push_subscriptions WHERE match_id = ?').all(matchId);
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      matchId: String(row.match_id),
      endpoint: String(row.endpoint),
      p256dh: String(row.p256dh),
      auth: String(row.auth),
      lastSentSeq: row.last_sent_seq === null ? null : Number(row.last_sent_seq),
    }));
  }

  async markSent(id: string, seq: number): Promise<void> {
    this.db.prepare('UPDATE push_subscriptions SET last_sent_seq = ? WHERE id = ?').run(seq, id);
  }

  async deleteByEndpoint(endpoint: string): Promise<void> {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }
}

// ---------- PostgreSQL Implementation ----------

export class PgPushSubscriptionRepository implements PushSubscriptionRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async upsert(input: {
    userId: string;
    matchId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }): Promise<PushSubscriptionRecord> {
    const res = await this.pool.query(
      `INSERT INTO push_subscriptions (id, user_id, match_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         match_id = EXCLUDED.match_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth
       RETURNING *`,
      [randomUUID(), input.userId, input.matchId, input.endpoint, input.p256dh, input.auth],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      matchId: r.match_id,
      endpoint: r.endpoint,
      p256dh: r.p256dh,
      auth: r.auth,
      lastSentSeq: r.last_sent_seq === null ? null : Number(r.last_sent_seq),
    };
  }

  async remove(userId: string, endpoint: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
      [userId, endpoint],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async hasSubscription(userId: string, matchId: string): Promise<boolean> {
    const res = await this.pool.query(
      'SELECT 1 FROM push_subscriptions WHERE user_id = $1 AND match_id = $2 LIMIT 1',
      [userId, matchId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listForMatch(matchId: string): Promise<PushSubscriptionRecord[]> {
    const res = await this.pool.query('SELECT * FROM push_subscriptions WHERE match_id = $1', [matchId]);
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      matchId: r.match_id,
      endpoint: r.endpoint,
      p256dh: r.p256dh,
      auth: r.auth,
      lastSentSeq: r.last_sent_seq === null ? null : Number(r.last_sent_seq),
    }));
  }

  async markSent(id: string, seq: number): Promise<void> {
    await this.pool.query('UPDATE push_subscriptions SET last_sent_seq = $2 WHERE id = $1', [id, seq]);
  }

  async deleteByEndpoint(endpoint: string): Promise<void> {
    await this.pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  }
}

// ---------- VAPID Sender Service ----------

export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<void>;

export class PushNotificationService {
  readonly repo: PushSubscriptionRepository;
  readonly publicKey: string | null;
  readonly configured: boolean;
  private readonly sender: PushSender | null;

  constructor(options: {
    repo: PushSubscriptionRepository;
    publicKey?: string;
    privateKey?: string;
    subject?: string;
    sender?: PushSender;
  }) {
    this.repo = options.repo;
    this.publicKey = options.publicKey ?? null;

    if (options.sender) {
      this.sender = options.sender;
      this.configured = true;
    } else if (options.publicKey && options.privateKey) {
      webpush.setVapidDetails(
        options.subject ?? 'mailto:admin@krikbuzz.local',
        options.publicKey,
        options.privateKey,
      );
      this.sender = async (sub, payload) => {
        await webpush.sendNotification(sub, payload);
      };
      this.configured = true;
    } else {
      this.sender = null;
      this.configured = false;
    }
  }

  /**
   * Sends deduplicated Web Push alerts when a wicket falls.
   * Automatically removes expired (404/410) push subscriptions.
   */
  async notifyWicket(matchId: string, ball: Ball): Promise<{ sent: number; skippedDuplicates: number; removed: number }> {
    if (!ball.isWicket || !this.sender) {
      return { sent: 0, skippedDuplicates: 0, removed: 0 };
    }

    const subs = await this.repo.listForMatch(matchId);
    const payload = JSON.stringify({
      title: `WICKET! ${ball.team} ${ball.score.runs}/${ball.score.wickets}`,
      body: `${ball.dismissed} (${ball.wicket}) — ${ball.bowler} (${ball.score.overs} ov)`,
      tag: `wicket-${ball.seq}`,
      seq: ball.seq,
      gameId: ball.gameId,
      url: '/',
    });

    let sent = 0;
    let skippedDuplicates = 0;
    let removed = 0;

    for (const sub of subs) {
      // Deduplicate by seq so a replayed/retried event never notifies twice!
      if (sub.lastSentSeq !== null && sub.lastSentSeq >= ball.seq) {
        skippedDuplicates++;
        continue;
      }
      try {
        await this.sender(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
        );
        await this.repo.markSent(sub.id, ball.seq);
        sent++;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          await this.repo.deleteByEndpoint(sub.endpoint);
          removed++;
        }
      }
    }

    return { sent, skippedDuplicates, removed };
  }
}
