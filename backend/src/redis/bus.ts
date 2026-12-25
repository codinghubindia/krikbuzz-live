import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export interface BusMessage {
  matchId: string;
  eventType: string;
  seq: number | null;
  payload: string;
}

export type BusHandler = (msg: BusMessage) => void;

export interface EventBus {
  publish(msg: BusMessage): Promise<void>;
  subscribe(matchId: string, handler: BusHandler): Promise<() => Promise<void>>;
  isHealthy(): boolean;
  close(): Promise<void>;
}

export function channelForMatch(matchId: string) {
  return `match:${matchId}:events`;
}

/**
 * In-process pub/sub bus used for single-node dev and deterministic multi-instance tests
 * (including simulated pub/sub outages to verify PostgreSQL watchdog recovery).
 */
export class InProcessEventBus implements EventBus {
  private readonly emitter = new EventEmitter();
  private outage = false;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  /** Test helper to simulate a temporary Redis interruption without losing DB writes. */
  setOutage(enabled: boolean) {
    this.outage = enabled;
  }

  isHealthy(): boolean {
    return !this.outage;
  }

  async publish(msg: BusMessage): Promise<void> {
    if (this.outage) throw Error('Event bus temporarily unavailable');
    this.emitter.emit(channelForMatch(msg.matchId), msg);
  }

  async subscribe(matchId: string, handler: BusHandler): Promise<() => Promise<void>> {
    const channel = channelForMatch(matchId);
    this.emitter.on(channel, handler);
    return async () => {
      this.emitter.off(channel, handler);
    };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

/**
 * Multi-instance Redis Pub/Sub event bus.
 * IMPORTANT: Redis Pub/Sub is fire-and-forget fan-out, NOT durable event storage.
 * PostgreSQL remains the source of truth; missed notifications are recovered via PG replay/watchdog.
 */
export class RedisEventBus implements EventBus {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly handlers = new Map<string, Set<BusHandler>>();
  private healthy = false;

  constructor(redisUrl: string) {
    const opts = {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      retryStrategy: (times: number) => Math.min(times * 250, 5000),
    };
    this.pub = new Redis(redisUrl, opts);
    this.sub = new Redis(redisUrl, opts);

    this.pub.on('ready', () => {
      this.healthy = true;
    });
    this.pub.on('error', () => {
      this.healthy = false;
    });
    this.pub.on('close', () => {
      this.healthy = false;
    });
    this.sub.on('error', () => {
      this.healthy = false;
    });

    this.sub.on('message', (channel: string, raw: string) => {
      const set = this.handlers.get(channel);
      if (!set || set.size === 0) return;
      let msg: BusMessage;
      try {
        msg = JSON.parse(raw) as BusMessage;
      } catch {
        return;
      }
      for (const handler of set) {
        try {
          handler(msg);
        } catch {
          // Never let one subscriber throw and interrupt sibling handlers.
        }
      }
    });
  }

  async connect(): Promise<void> {
    await Promise.all([this.pub.connect(), this.sub.connect()]);
    this.healthy = true;
  }

  isHealthy(): boolean {
    return this.healthy && this.pub.status === 'ready' && this.sub.status === 'ready';
  }

  async publish(msg: BusMessage): Promise<void> {
    const channel = channelForMatch(msg.matchId);
    await this.pub.publish(channel, JSON.stringify(msg));
  }

  async subscribe(matchId: string, handler: BusHandler): Promise<() => Promise<void>> {
    const channel = channelForMatch(matchId);
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      await this.sub.subscribe(channel);
    }
    set.add(handler);
    return async () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(channel);
        await this.sub.unsubscribe(channel);
      }
    };
  }

  async close(): Promise<void> {
    this.healthy = false;
    this.handlers.clear();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
