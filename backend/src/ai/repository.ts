import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type pg from 'pg';
import type { AiUsageEvent, AiUsageSink } from './gateway.ts';

export interface CommentaryRecord {
  seq: number;
  matchId: string;
  gameId: number;
  text: string;
  provider: string;
  model: string;
  source: 'ai' | 'fallback';
  latencyMs: number | null;
  createdAt: string;
}

export interface InningsSummaryRecord {
  id: string;
  gameId: number;
  innings: number;
  summaryText: string;
  highlights: [string, string, string];
  provider: string;
  model: string;
  source: 'ai' | 'fallback';
  createdAt: string;
}

export interface AiArtifactRepository extends AiUsageSink {
  saveCommentary(input: Omit<CommentaryRecord, 'createdAt'>): Promise<CommentaryRecord>;
  getCommentarySince(matchId: string, sinceSeq: number, limit?: number): Promise<CommentaryRecord[]>;
  saveSummary(input: Omit<InningsSummaryRecord, 'id' | 'createdAt'>): Promise<InningsSummaryRecord>;
  getSummariesForGame(gameId: number): Promise<InningsSummaryRecord[]>;
}

// ---------- SQLite Implementation ----------

export class SqliteAiArtifactRepository implements AiArtifactRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_commentary (
        seq INTEGER PRIMARY KEY,
        match_id TEXT NOT NULL,
        game_id INTEGER NOT NULL,
        text TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('ai', 'fallback')),
        latency_ms INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_summaries (
        id TEXT PRIMARY KEY,
        game_id INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        summary_text TEXT NOT NULL,
        highlights TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('ai', 'fallback')),
        created_at TEXT NOT NULL,
        UNIQUE(game_id, innings)
      );
      CREATE TABLE IF NOT EXISTS ai_usage_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_neurons INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL,
        status TEXT NOT NULL,
        error_code TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  async saveCommentary(input: Omit<CommentaryRecord, 'createdAt'>): Promise<CommentaryRecord> {
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO ai_commentary (seq, match_id, game_id, text, provider, model, source, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(seq) DO NOTHING`,
      )
      .run(
        input.seq,
        input.matchId,
        input.gameId,
        input.text,
        input.provider,
        input.model,
        input.source,
        input.latencyMs,
        createdAt,
      );
    const row = this.db.prepare('SELECT * FROM ai_commentary WHERE seq = ?').get(input.seq)!;
    return {
      seq: Number(row.seq),
      matchId: String(row.match_id),
      gameId: Number(row.game_id),
      text: String(row.text),
      provider: String(row.provider),
      model: String(row.model),
      source: String(row.source) as 'ai' | 'fallback',
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      createdAt: String(row.created_at),
    };
  }

  async getCommentarySince(matchId: string, sinceSeq: number, limit = 50): Promise<CommentaryRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM ai_commentary WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(matchId, sinceSeq, limit);
    return rows.map((row) => ({
      seq: Number(row.seq),
      matchId: String(row.match_id),
      gameId: Number(row.game_id),
      text: String(row.text),
      provider: String(row.provider),
      model: String(row.model),
      source: String(row.source) as 'ai' | 'fallback',
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      createdAt: String(row.created_at),
    }));
  }

  async saveSummary(input: Omit<InningsSummaryRecord, 'id' | 'createdAt'>): Promise<InningsSummaryRecord> {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO ai_summaries (id, game_id, innings, summary_text, highlights, provider, model, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(game_id, innings) DO NOTHING`,
      )
      .run(
        id,
        input.gameId,
        input.innings,
        input.summaryText,
        JSON.stringify(input.highlights),
        input.provider,
        input.model,
        input.source,
        createdAt,
      );
    const row = this.db
      .prepare('SELECT * FROM ai_summaries WHERE game_id = ? AND innings = ?')
      .get(input.gameId, input.innings)!;
    return {
      id: String(row.id),
      gameId: Number(row.game_id),
      innings: Number(row.innings),
      summaryText: String(row.summary_text),
      highlights: JSON.parse(String(row.highlights)) as [string, string, string],
      provider: String(row.provider),
      model: String(row.model),
      source: String(row.source) as 'ai' | 'fallback',
      createdAt: String(row.created_at),
    };
  }

  async getSummariesForGame(gameId: number): Promise<InningsSummaryRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM ai_summaries WHERE game_id = ? ORDER BY innings ASC')
      .all(gameId);
    return rows.map((row) => ({
      id: String(row.id),
      gameId: Number(row.game_id),
      innings: Number(row.innings),
      summaryText: String(row.summary_text),
      highlights: JSON.parse(String(row.highlights)) as [string, string, string],
      provider: String(row.provider),
      model: String(row.model),
      source: String(row.source) as 'ai' | 'fallback',
      createdAt: String(row.created_at),
    }));
  }

  record(event: AiUsageEvent): void {
    this.db
      .prepare(
        `INSERT INTO ai_usage_records (task, provider, model, prompt_tokens, completion_tokens, estimated_neurons, latency_ms, status, error_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.task,
        event.provider,
        event.model,
        event.promptTokens,
        event.completionTokens,
        Math.ceil(event.estimatedNeurons),
        event.latencyMs,
        event.status,
        event.errorCode ?? null,
        new Date().toISOString(),
      );
  }
}

// ---------- PostgreSQL Implementation ----------

export class PgAiArtifactRepository implements AiArtifactRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async saveCommentary(input: Omit<CommentaryRecord, 'createdAt'>): Promise<CommentaryRecord> {
    await this.pool.query(
      `INSERT INTO ai_commentary (seq, match_id, game_id, text, provider, model, source, latency_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (seq) DO NOTHING`,
      [
        input.seq,
        input.matchId,
        input.gameId,
        input.text,
        input.provider,
        input.model,
        input.source,
        input.latencyMs,
      ],
    );
    const res = await this.pool.query('SELECT * FROM ai_commentary WHERE seq = $1', [input.seq]);
    const r = res.rows[0];
    return {
      seq: Number(r.seq),
      matchId: r.match_id,
      gameId: Number(r.game_id),
      text: r.text,
      provider: r.provider,
      model: r.model,
      source: r.source,
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async getCommentarySince(matchId: string, sinceSeq: number, limit = 50): Promise<CommentaryRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ai_commentary WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
      [matchId, sinceSeq, limit],
    );
    return res.rows.map((r) => ({
      seq: Number(r.seq),
      matchId: r.match_id,
      gameId: Number(r.game_id),
      text: r.text,
      provider: r.provider,
      model: r.model,
      source: r.source,
      latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async saveSummary(input: Omit<InningsSummaryRecord, 'id' | 'createdAt'>): Promise<InningsSummaryRecord> {
    await this.pool.query(
      `INSERT INTO ai_summaries (id, game_id, innings, summary_text, highlights, provider, model, source)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
       ON CONFLICT (game_id, innings) DO NOTHING`,
      [
        randomUUID(),
        input.gameId,
        input.innings,
        input.summaryText,
        JSON.stringify(input.highlights),
        input.provider,
        input.model,
        input.source,
      ],
    );
    const res = await this.pool.query('SELECT * FROM ai_summaries WHERE game_id = $1 AND innings = $2', [
      input.gameId,
      input.innings,
    ]);
    const r = res.rows[0];
    return {
      id: r.id,
      gameId: Number(r.game_id),
      innings: Number(r.innings),
      summaryText: r.summary_text,
      highlights: r.highlights as [string, string, string],
      provider: r.provider,
      model: r.model,
      source: r.source,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async getSummariesForGame(gameId: number): Promise<InningsSummaryRecord[]> {
    const res = await this.pool.query(
      'SELECT * FROM ai_summaries WHERE game_id = $1 ORDER BY innings ASC',
      [gameId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      gameId: Number(r.game_id),
      innings: Number(r.innings),
      summaryText: r.summary_text,
      highlights: r.highlights as [string, string, string],
      provider: r.provider,
      model: r.model,
      source: r.source,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async record(event: AiUsageEvent): Promise<void> {
    await this.pool.query(
      `INSERT INTO ai_usage_records (task, provider, model, prompt_tokens, completion_tokens, estimated_neurons, latency_ms, status, error_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        event.task,
        event.provider,
        event.model,
        event.promptTokens,
        event.completionTokens,
        Math.ceil(event.estimatedNeurons),
        event.latencyMs,
        event.status,
        event.errorCode ?? null,
      ],
    );
  }
}
