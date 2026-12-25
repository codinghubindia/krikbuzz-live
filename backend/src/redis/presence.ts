import type { Redis } from 'ioredis';

export interface PresenceTracker {
  /** Heartbeat an API instance's active viewer count (excludes /api/health checks). */
  report(matchId: string, instanceId: string, viewerCount: number): Promise<void>;
  /** Returns aggregate active viewers across all live instances whose heartbeats have not expired. */
  getActiveCount(matchId: string): Promise<number>;
  /** Returns active instance count reporting heartbeats for a match. */
  getActiveInstanceCount(matchId: string): Promise<number>;
  removeInstance(matchId: string, instanceId: string): Promise<void>;
}

/**
 * In-process presence tracker for single-node dev and tests.
 */
export class InProcessPresenceTracker implements PresenceTracker {
  private readonly entries = new Map<string, Map<string, { count: number; expiresAt: number }>>();
  private readonly ttlMs: number;

  constructor(ttlMs = 15_000) {
    this.ttlMs = ttlMs;
  }

  async report(matchId: string, instanceId: string, viewerCount: number): Promise<void> {
    let map = this.entries.get(matchId);
    if (!map) {
      map = new Map();
      this.entries.set(matchId, map);
    }
    map.set(instanceId, { count: Math.max(0, viewerCount), expiresAt: Date.now() + this.ttlMs });
  }

  async getActiveCount(matchId: string): Promise<number> {
    const map = this.entries.get(matchId);
    if (!map) return 0;
    const now = Date.now();
    let total = 0;
    for (const [id, entry] of map) {
      if (entry.expiresAt <= now) {
        map.delete(id);
        continue;
      }
      total += entry.count;
    }
    return total;
  }

  async getActiveInstanceCount(matchId: string): Promise<number> {
    const map = this.entries.get(matchId);
    if (!map) return 0;
    const now = Date.now();
    let alive = 0;
    for (const [id, entry] of map) {
      if (entry.expiresAt <= now) {
        map.delete(id);
        continue;
      }
      alive++;
    }
    return alive;
  }

  async removeInstance(matchId: string, instanceId: string): Promise<void> {
    this.entries.get(matchId)?.delete(instanceId);
  }
}

/**
 * Distributed viewer presence backed by Redis expiring keys per (matchId, instanceId).
 * Key format: presence:<matchId>:<instanceId> -> integer viewerCount (TTL = ttlSeconds).
 */
export class RedisPresenceTracker implements PresenceTracker {
  private readonly redis: Redis;
  private readonly ttlSeconds: number;

  constructor(redis: Redis, ttlSeconds = 15) {
    this.redis = redis;
    this.ttlSeconds = ttlSeconds;
  }

  private key(matchId: string, instanceId: string) {
    return `presence:${matchId}:${instanceId}`;
  }

  async report(matchId: string, instanceId: string, viewerCount: number): Promise<void> {
    await this.redis.set(this.key(matchId, instanceId), String(Math.max(0, viewerCount)), 'EX', this.ttlSeconds);
  }

  private async scanKeys(matchId: string): Promise<string[]> {
    const pattern = `presence:${matchId}:*`;
    const found: string[] = [];
    let cursor = '0';
    do {
      const [nextCursor, batch] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      found.push(...batch);
    } while (cursor !== '0');
    return found;
  }

  async getActiveCount(matchId: string): Promise<number> {
    const keys = await this.scanKeys(matchId);
    if (keys.length === 0) return 0;
    const values = await this.redis.mget(...keys);
    return values.reduce((sum, val) => sum + (val ? Number(val) || 0 : 0), 0);
  }

  async getActiveInstanceCount(matchId: string): Promise<number> {
    const keys = await this.scanKeys(matchId);
    return keys.length;
  }

  async removeInstance(matchId: string, instanceId: string): Promise<void> {
    await this.redis.del(this.key(matchId, instanceId));
  }
}
