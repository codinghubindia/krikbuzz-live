import type pg from 'pg';

/**
 * Deterministic 32-bit signed integer hash for PostgreSQL advisory lock key per matchId.
 */
export function lockKeyForMatch(matchId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < matchId.length; i++) {
    hash ^= matchId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}

export interface LeaderElector {
  tryAcquire(): Promise<boolean>;
  renew(): Promise<boolean>;
  release(): Promise<void>;
  hasLeadership(): boolean;
  getEpoch(): number;
}

/**
 * Single authoritative simulation owner coordinator using:
 * 1) PostgreSQL session-level advisory lock (pg_try_advisory_lock) on a dedicated client
 * 2) Fencing epoch in simulator_leases incremented on every new leader acquisition
 *
 * Prevents split-brain simulator writes during failover or accidental duplicate processes.
 */
export class PgLeaderElector implements LeaderElector {
  private readonly pool: pg.Pool;
  private readonly matchId: string;
  private readonly ownerId: string;
  private readonly leaseMs: number;
  private readonly lockKey: number;
  private lockClient: pg.PoolClient | null = null;
  private held = false;
  private epoch = 0;

  constructor(pool: pg.Pool, matchId: string, ownerId: string, leaseMs = 15_000) {
    this.pool = pool;
    this.matchId = matchId;
    this.ownerId = ownerId;
    this.leaseMs = leaseMs;
    this.lockKey = lockKeyForMatch(`krikbuzz:sim:${matchId}`);
  }

  hasLeadership(): boolean {
    return this.held;
  }

  getEpoch(): number {
    return this.epoch;
  }

  async tryAcquire(): Promise<boolean> {
    if (this.held && this.lockClient) return this.renew();

    const client = await this.pool.connect();
    try {
      const res = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [
        this.lockKey,
      ]);
      if (!res.rows[0]?.locked) {
        client.release();
        return false;
      }

      // Bump fencing epoch inside simulator_leases atomically so stale leaders cannot commit.
      const leaseRes = await client.query<{ fencing_epoch: string }>(
        `INSERT INTO simulator_leases (match_id, owner_id, fencing_epoch, lease_expires_at, updated_at)
         VALUES ($1, $2, 1, now() + ($3 || ' milliseconds')::interval, now())
         ON CONFLICT (match_id) DO UPDATE SET
           owner_id = EXCLUDED.owner_id,
           fencing_epoch = simulator_leases.fencing_epoch + 1,
           lease_expires_at = EXCLUDED.lease_expires_at,
           updated_at = now()
         RETURNING fencing_epoch`,
        [this.matchId, this.ownerId, String(this.leaseMs)],
      );

      this.lockClient = client;
      this.held = true;
      this.epoch = Number(leaseRes.rows[0]?.fencing_epoch ?? 1);
      return true;
    } catch (err) {
      client.release();
      this.held = false;
      throw err;
    }
  }

  async renew(): Promise<boolean> {
    if (!this.held || !this.lockClient) return false;
    try {
      const res = await this.lockClient.query(
        `UPDATE simulator_leases
         SET lease_expires_at = now() + ($3 || ' milliseconds')::interval, updated_at = now()
         WHERE match_id = $1 AND owner_id = $2 AND fencing_epoch = $4`,
        [this.matchId, this.ownerId, String(this.leaseMs), this.epoch],
      );
      if (res.rowCount !== 1) {
        await this.release();
        return false;
      }
      return true;
    } catch {
      await this.release();
      return false;
    }
  }

  async release(): Promise<void> {
    const client = this.lockClient;
    this.lockClient = null;
    this.held = false;
    if (!client) return;
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [this.lockKey]);
    } catch {
      // Session drop automatically releases PG advisory locks.
    } finally {
      client.release();
    }
  }
}
