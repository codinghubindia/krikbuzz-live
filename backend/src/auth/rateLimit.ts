import type { NextFunction, Request, Response } from 'express';

export interface SlidingWindowOptions {
  windowMs: number;
  max: number;
  keyPrefix?: string;
}

/**
 * In-memory rolling-window rate limiter used for auth endpoints and single-node dev.
 * Distributed Redis-backed rate limiting is added in Phase 3/5 behind the same HTTP 429 contract.
 */
export function createInMemoryRateLimiter(options: SlidingWindowOptions) {
  const buckets = new Map<string, number[]>();

  function pruneOld(now: number) {
    if (buckets.size < 1000) return;
    const cutoff = now - options.windowMs;
    for (const [key, timestamps] of buckets) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) buckets.delete(key);
      else buckets.set(key, kept);
    }
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    pruneOld(now);
    const id = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix ?? 'rl'}:${id}`;
    const history = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (history.length >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((history[0] + options.windowMs - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many requests, please try again later' });
      return;
    }

    history.push(now);
    buckets.set(key, history);
    next();
  };
}
