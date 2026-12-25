import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface ChatRateLimiter {
  consume(key: string): Promise<RateLimitResult>;
}

/**
 * Atomic Redis sorted-set sliding window limiter (exact rolling window across all API instances).
 * KEYS[1] = sorted set key
 * ARGV[1] = nowMs
 * ARGV[2] = windowMs
 * ARGV[3] = maxCount
 * ARGV[4] = unique member id
 */
const ROLLING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local maxCount = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window

redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
local count = redis.call('ZCARD', key)

if count >= maxCount then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestTs = oldest[2] and tonumber(oldest[2]) or now
  local retryMs = math.max(1, (oldestTs + window) - now)
  return {0, 0, retryMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return {1, maxCount - count - 1, 0}
`;

export class RedisChatRateLimiter implements ChatRateLimiter {
  private readonly redis: Redis;
  private readonly max: number;
  private readonly windowMs: number;

  constructor(redis: Redis, max = 5, windowMs = 10_000) {
    this.redis = redis;
    this.max = max;
    this.windowMs = windowMs;
  }

  async consume(key: string): Promise<RateLimitResult> {
    const now = Date.now();
    const member = `${now}-${randomBytes(4).toString('hex')}`;
    const res = (await this.redis.eval(
      ROLLING_WINDOW_LUA,
      1,
      `rl:chat:${key}`,
      String(now),
      String(this.windowMs),
      String(this.max),
      member,
    )) as [number, number, number];

    const allowed = res[0] === 1;
    const remaining = Number(res[1]);
    const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil(Number(res[2]) / 1000));
    return { allowed, remaining, retryAfterSec };
  }
}

/**
 * In-memory rolling sliding-window limiter (supports shared clock & cross-instance tests).
 */
export class InMemoryChatRateLimiter implements ChatRateLimiter {
  private readonly max: number;
  private readonly windowMs: number;
  private readonly nowFn: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(max = 5, windowMs = 10_000, nowFn: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.nowFn = nowFn;
  }

  async consume(key: string): Promise<RateLimitResult> {
    const now = this.nowFn();
    const cutoff = now - this.windowMs;
    const history = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (history.length >= this.max) {
      const retryMs = Math.max(1, history[0] + this.windowMs - now);
      this.buckets.set(key, history);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil(retryMs / 1000),
      };
    }

    history.push(now);
    this.buckets.set(key, history);
    return {
      allowed: true,
      remaining: this.max - history.length,
      retryAfterSec: 0,
    };
  }
}
