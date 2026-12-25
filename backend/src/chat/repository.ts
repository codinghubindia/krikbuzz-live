import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type pg from 'pg';

export interface ChatMessageRecord {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  clientMsgId: string | null;
  text: string;
  createdAt: string;
}

export interface ChatRepository {
  findByClientMsgId(userId: string, clientMsgId: string): Promise<ChatMessageRecord | null>;
  save(input: {
    matchId: string;
    userId: string;
    userName: string;
    clientMsgId?: string | null;
    text: string;
  }): Promise<{ message: ChatMessageRecord; duplicate: boolean }>;
  list(matchId: string, options: { before?: string; limit?: number }): Promise<ChatMessageRecord[]>;
}

// ---------- SQLite Implementation (Zero-Docker Dev & Automated Tests) ----------

export class SqliteChatRepository implements ChatRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        client_msg_id TEXT,
        text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 400),
        moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK(moderation_status = 'approved'),
        created_at TEXT NOT NULL,
        UNIQUE(user_id, client_msg_id)
      );
      CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages(match_id, created_at DESC, id DESC);
    `);
  }

  async findByClientMsgId(userId: string, clientMsgId: string): Promise<ChatMessageRecord | null> {
    const row = this.db
      .prepare(
        `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
         FROM chat_messages m
         JOIN users u ON u.id = m.user_id
         WHERE m.user_id = ? AND m.client_msg_id = ? LIMIT 1`,
      )
      .get(userId, clientMsgId);
    if (!row) return null;
    return {
      id: String(row.id),
      matchId: String(row.match_id),
      userId: String(row.user_id),
      userName: String(row.user_name),
      clientMsgId: row.client_msg_id === null ? null : String(row.client_msg_id),
      text: String(row.text),
      createdAt: String(row.created_at),
    };
  }

  async save(input: {
    matchId: string;
    userId: string;
    userName: string;
    clientMsgId?: string | null;
    text: string;
  }): Promise<{ message: ChatMessageRecord; duplicate: boolean }> {
    const clientMsgId = input.clientMsgId ?? null;
    if (clientMsgId) {
      const existing = await this.findByClientMsgId(input.userId, clientMsgId);
      if (existing) return { message: existing, duplicate: true };
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, match_id, user_id, client_msg_id, text, moderation_status, created_at)
           VALUES (?, ?, ?, ?, ?, 'approved', ?)`,
        )
        .run(id, input.matchId, input.userId, clientMsgId, input.text, createdAt);
      return {
        message: {
          id,
          matchId: input.matchId,
          userId: input.userId,
          userName: input.userName,
          clientMsgId,
          text: input.text,
          createdAt,
        },
        duplicate: false,
      };
    } catch (err: unknown) {
      if (clientMsgId && err instanceof Error && err.message.includes('UNIQUE constraint')) {
        const existing = await this.findByClientMsgId(input.userId, clientMsgId);
        if (existing) return { message: existing, duplicate: true };
      }
      throw err;
    }
  }

  async list(matchId: string, options: { before?: string; limit?: number }): Promise<ChatMessageRecord[]> {
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    const rows = options.before
      ? this.db
          .prepare(
            `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
             FROM chat_messages m
             JOIN users u ON u.id = m.user_id
             WHERE m.match_id = ? AND m.created_at < ?
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT ?`,
          )
          .all(matchId, options.before, limit)
      : this.db
          .prepare(
            `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
             FROM chat_messages m
             JOIN users u ON u.id = m.user_id
             WHERE m.match_id = ?
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT ?`,
          )
          .all(matchId, limit);

    // Return oldest-to-newest within the page for natural chat scroll rendering.
    return rows
      .map((row) => ({
        id: String(row.id),
        matchId: String(row.match_id),
        userId: String(row.user_id),
        userName: String(row.user_name),
        clientMsgId: row.client_msg_id === null ? null : String(row.client_msg_id),
        text: String(row.text),
        createdAt: String(row.created_at),
      }))
      .reverse();
  }
}

// ---------- PostgreSQL Implementation (Production) ----------

export class PgChatRepository implements ChatRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async findByClientMsgId(userId: string, clientMsgId: string): Promise<ChatMessageRecord | null> {
    const res = await this.pool.query(
      `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
       FROM chat_messages m
       JOIN users u ON u.id = m.user_id
       WHERE m.user_id = $1 AND m.client_msg_id = $2
       LIMIT 1`,
      [userId, clientMsgId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      userName: r.user_name,
      clientMsgId: r.client_msg_id,
      text: r.text,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async save(input: {
    matchId: string;
    userId: string;
    userName: string;
    clientMsgId?: string | null;
    text: string;
  }): Promise<{ message: ChatMessageRecord; duplicate: boolean }> {
    const clientMsgId = input.clientMsgId ?? null;
    if (clientMsgId) {
      const existing = await this.findByClientMsgId(input.userId, clientMsgId);
      if (existing) return { message: existing, duplicate: true };
    }

    try {
      const res = await this.pool.query(
        `INSERT INTO chat_messages (id, match_id, user_id, client_msg_id, text, moderation_status)
         VALUES ($1, $2, $3, $4, $5, 'approved')
         RETURNING id, match_id, user_id, client_msg_id, text, created_at`,
        [randomUUID(), input.matchId, input.userId, clientMsgId, input.text],
      );
      const r = res.rows[0];
      return {
        message: {
          id: r.id,
          matchId: r.match_id,
          userId: r.user_id,
          userName: input.userName,
          clientMsgId: r.client_msg_id,
          text: r.text,
          createdAt: new Date(r.created_at).toISOString(),
        },
        duplicate: false,
      };
    } catch (err: unknown) {
      if (
        clientMsgId &&
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        err.code === '23505'
      ) {
        const existing = await this.findByClientMsgId(input.userId, clientMsgId);
        if (existing) return { message: existing, duplicate: true };
      }
      throw err;
    }
  }

  async list(matchId: string, options: { before?: string; limit?: number }): Promise<ChatMessageRecord[]> {
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    const res = options.before
      ? await this.pool.query(
          `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
           FROM chat_messages m
           JOIN users u ON u.id = m.user_id
           WHERE m.match_id = $1 AND m.created_at < $2::timestamptz
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $3`,
          [matchId, options.before, limit],
        )
      : await this.pool.query(
          `SELECT m.id, m.match_id, m.user_id, u.name AS user_name, m.client_msg_id, m.text, m.created_at
           FROM chat_messages m
           JOIN users u ON u.id = m.user_id
           WHERE m.match_id = $1
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $2`,
          [matchId, limit],
        );

    return res.rows
      .map((r) => ({
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        userName: r.user_name,
        clientMsgId: r.client_msg_id,
        text: r.text,
        createdAt: new Date(r.created_at).toISOString(),
      }))
      .reverse();
  }
}
