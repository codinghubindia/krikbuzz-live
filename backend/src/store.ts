import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { freshMatch } from './match.ts';
import type { Match } from './match.ts';
import { simulate } from './generator.ts';
import { deliver as deliverOutcome } from './engine.ts';
import {
  DuplicateEmailError,
  type StoredUser,
  type UserRepository,
} from './db/repositories.ts';
import type { AuthUser, UserRole } from './auth/jwt.ts';

/**
 * Optional SQLite development adapter (zero-Docker local dev & unit tests).
 * PostgreSQL (PgMatchRepository / PgUserRepository) is the production source of truth.
 */
export function openStore(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS balls(
      seq INTEGER PRIMARY KEY, game INTEGER NOT NULL, innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_over ON balls(game, innings, over_number, seq);
    CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan', 'admin')),
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users(lower(email));
  `);

  const insert = db.prepare('INSERT INTO balls VALUES (?, ?, ?, ?, ?)');
  const save = db.prepare('INSERT OR REPLACE INTO checkpoint VALUES (1, ?)');
  const page = db.prepare('SELECT payload FROM balls WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT 128');
  const last = db.prepare('SELECT state FROM checkpoint WHERE id=1').get();
  let state: Match = last ? JSON.parse(String(last.state)) : freshMatch();
  if (db.prepare('SELECT coalesce(max(seq),0) AS seq FROM balls').get()?.seq !== state.seq) {
    db.close();
    throw Error('Checkpoint does not match delivery log');
  }

  const findUserByEmail = db.prepare(
    'SELECT id, email, password_hash, name, role, created_at FROM users WHERE lower(email) = ? LIMIT 1',
  );
  const findUserById = db.prepare('SELECT id, email, name, role FROM users WHERE id = ? LIMIT 1');
  const insertUser = db.prepare(
    'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const upsertAdminStmt = db.prepare(`
    INSERT INTO users (id, email, password_hash, name, role, created_at)
    VALUES (?, ?, ?, ?, 'admin', ?)
    ON CONFLICT(email) DO UPDATE SET
      password_hash = excluded.password_hash,
      name = excluded.name,
      role = 'admin'
  `);

  const users: UserRepository = {
    async findByEmail(email: string): Promise<StoredUser | null> {
      const row = findUserByEmail.get(email.trim().toLowerCase());
      if (!row) return null;
      return {
        id: String(row.id),
        email: String(row.email),
        passwordHash: String(row.password_hash),
        name: String(row.name),
        role: String(row.role) as UserRole,
        createdAt: String(row.created_at),
      };
    },
    async findById(id: string): Promise<AuthUser | null> {
      const row = findUserById.get(id);
      if (!row) return null;
      return {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        role: String(row.role) as UserRole,
      };
    },
    async createUser(input): Promise<AuthUser> {
      const id = randomUUID();
      const email = input.email.trim().toLowerCase();
      const name = input.name.trim();
      try {
        insertUser.run(id, email, input.passwordHash, name, input.role, new Date().toISOString());
        return { id, email, name, role: input.role };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : '';
        if (message.includes('UNIQUE constraint')) throw new DuplicateEmailError();
        throw err;
      }
    },
    async upsertAdmin(input): Promise<AuthUser> {
      const email = input.email.trim().toLowerCase();
      const name = input.name.trim();
      const id = randomUUID();
      upsertAdminStmt.run(id, email, input.passwordHash, name, new Date().toISOString());
      const row = findUserByEmail.get(email)!;
      return {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        role: 'admin',
      };
    },
  };

  return {
    get state() {
      return state;
    },
    db,
    users,
    after(seq: number, through: number) {
      return page.all(seq, through).map((row) => String(row.payload));
    },
    tick(random = Math.random) {
      const next = simulate(state, random);
      const b = { ...next.event, timestamp: Date.now() };
      const payload = JSON.stringify(b);
      // Either both writes succeed, or the old checkpoint is still authoritative.
      db.exec('BEGIN IMMEDIATE');
      try {
        insert.run(b.seq, b.gameId, b.innings, b.over, payload);
        save.run(JSON.stringify(next.state));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      state = next.state;
      return { payload, ball: b };
    },
    tickOutcome(outcome: import('./match.ts').Outcome) {
      const next = deliverOutcome(state, outcome);
      const b = { ...next.event, timestamp: Date.now() };
      const payload = JSON.stringify(b);
      db.exec('BEGIN IMMEDIATE');
      try {
        insert.run(b.seq, b.gameId, b.innings, b.over, payload);
        save.run(JSON.stringify(next.state));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      state = next.state;
      return { payload, ball: b };
    },
    close() {
      db.close();
    },
  };
}
