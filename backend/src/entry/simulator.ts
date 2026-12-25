import pg from 'pg';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { loadConfig } from '../config/env.ts';
import { runMigrations } from '../db/migrate.ts';
import { seedReferenceData } from '../db/seed.ts';
import { pruneExpiredData } from '../db/retention.ts';
import { PgMatchRepository } from '../db/repositories.ts';
import { PgPredictionRepository } from '../predictions/repository.ts';
import { PgPushSubscriptionRepository, PushNotificationService } from '../push/service.ts';
import { RedisEventBus } from '../redis/bus.ts';
import { RedisPresenceTracker } from '../redis/presence.ts';
import { PgLeaderElector } from '../simulator/leader.ts';
import { OutboxRelay, PgOutboxStore } from '../simulator/outbox.ts';
import { SimulatorRunner } from '../simulator/runner.ts';
import { buildLifecycleMessages } from '../ws/events.ts';
import type { Ball } from '../engine.ts';
import type { Card } from '../match.ts';

/**
 * Authoritative single-leader simulator process.
 * Acquires PostgreSQL advisory lock + fenced lease epoch before generating any delivery.
 * Relays unpublished event_outbox rows before ticking new deliveries.
 */
async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) throw Error('DATABASE_URL is required for simulator entrypoint');
  if (!config.redisUrl) throw Error('REDIS_URL is required for simulator entrypoint');

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 6 });
  await runMigrations(pool);
  await seedReferenceData(pool);

  const bus = new RedisEventBus(config.redisUrl);
  await bus.connect();

  const presenceRedis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
  await presenceRedis.connect();
  const presence = new RedisPresenceTracker(presenceRedis);

  const bullRedis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const commentaryQueue = new Queue<{ ball: Ball }>('ai-commentary', { connection: bullRedis });
  const summaryQueue = new Queue<{ gameId: number; card: Card }>('ai-summary', { connection: bullRedis });

  const leader = new PgLeaderElector(pool, 'demo', config.instanceId);
  const outbox = new OutboxRelay(new PgOutboxStore(pool), bus, 'demo');
  const matchRepo = new PgMatchRepository(pool, 'demo');
  const predictions = new PgPredictionRepository(pool);
  const pushService = new PushNotificationService({
    repo: new PgPushSubscriptionRepository(pool),
    publicKey: process.env.VAPID_PUBLIC_KEY || undefined,
    privateKey: process.env.VAPID_PRIVATE_KEY || undefined,
    subject: process.env.VAPID_SUBJECT || undefined,
  });

  let activeViewers = 0;
  let lastGameId: number | null = null;
  let stopped = false;

  const runner = new SimulatorRunner({
    config: {
      mode: config.simulationMode,
      intervalMs: config.ballIntervalMs,
      idleGracePeriodMs: config.idleGracePeriodMs,
    },
    getActiveViewers: () => activeViewers,
    tick: async () => {
      const stillLeader = await leader.renew();
      if (!stillLeader) throw Error('Lost simulator leadership');

      const result = await matchRepo.tick();
      const prevGame = lastGameId;
      lastGameId = result.ball.gameId;

      const settlement = await predictions.processBallTransition('demo', result.ball);

      try {
        await outbox.flush();
        for (const msg of buildLifecycleMessages('demo', result.ball, prevGame)) {
          await bus.publish(msg);
        }
        if (settlement.settledCount > 0) {
          const top = await predictions.getLeaderboard('demo', 20);
          await bus.publish({
            matchId: 'demo',
            eventType: 'leaderboard',
            seq: result.ball.seq,
            payload: JSON.stringify({
              type: 'leaderboard',
              matchId: 'demo',
              seq: result.ball.seq,
              top,
              timestamp: result.ball.timestamp,
            }),
          });
        }
      } catch (err) {
        console.error('Publish failed (will retry via outbox/watchdog):', err);
      }

      // Enqueue async AI jobs without blocking live ball generation or WS delivery.
      try {
        await commentaryQueue.add(
          'ball',
          { ball: result.ball },
          {
            jobId: `ball-${result.ball.seq}`,
            removeOnComplete: 50,
            removeOnFail: 50,
          },
        );
        if (result.ball.inningsComplete) {
          const completedCard = matchRepo.state.cards.find((c) => c.innings === result.ball.innings);
          if (completedCard) {
            await summaryQueue.add(
              'innings',
              { gameId: result.ball.gameId, card: completedCard },
              {
                jobId: `sum-${result.ball.gameId}-${completedCard.innings}`,
                removeOnComplete: 20,
                removeOnFail: 20,
              },
            );
          }
        }
      } catch (err) {
        console.error('AI job enqueue failed (live delivery unaffected):', err);
      }

      if (result.ball.isWicket && pushService.configured) {
        void pushService
          .notifyWicket('demo', result.ball)
          .then((res) => {
            if (res.sent > 0 || res.removed > 0) {
              console.log(
                `[push] wicket seq=${result.ball.seq} sent=${res.sent} skipped=${res.skippedDuplicates} removed=${res.removed}`,
              );
            }
          })
          .catch((err) => {
            console.warn('[push] wicket notify failed:', err instanceof Error ? err.message : String(err));
          });
      }
      return result.ball;
    },
    onTick: (b) => {
      console.log(
        `[sim:${config.instanceId}] #${b.seq} game=${b.gameId} ${b.team} ${b.score.runs}/${b.score.wickets} (${b.score.overs}) ${b.batter} +${b.runs}`,
      );
    },
    onError: (err) => {
      console.error('Simulator tick error:', err);
    },
  });

  const presencePoll = setInterval(async () => {
    try {
      activeViewers = await presence.getActiveCount('demo');
      if (activeViewers > 0) runner.notifyViewerActivity();
    } catch {
      // Keep last known count on transient Redis blip.
    }
  }, 2000);
  presencePoll.unref();

  // Hourly FK-safe rolling retention (3-day games/deliveries, 24h published outbox, 7d AI usage, 30d chat).
  // Never deletes the active game, users, leaderboard_entries, or push_subscriptions; never resets seq.
  const retentionDays = Math.max(1, Number(process.env.RETENTION_DAYS ?? 3) || 3);
  const retentionInterval = setInterval(async () => {
    try {
      const currentGameId = matchRepo.state.gameId;
      if (!Number.isInteger(currentGameId) || currentGameId < 1) return;
      const res = await pruneExpiredData(pool, {
        matchId: 'demo',
        currentGameId,
        retentionDays,
        outboxHours: 24,
        usageDays: 7,
        chatDays: 30,
      });
      if (
        res.gamesDeleted > 0 ||
        res.outboxDeleted > 0 ||
        res.usageDeleted > 0 ||
        res.chatDeleted > 0
      ) {
        console.log(
          `[retention] pruned games=${res.gamesDeleted} deliveries=${res.deliveriesDeleted} outbox=${res.outboxDeleted} usage=${res.usageDeleted} chat=${res.chatDeleted} (keep=${retentionDays}d)`,
        );
      }
    } catch (err) {
      console.warn('[retention] prune failed:', err instanceof Error ? err.message : String(err));
    }
  }, 60 * 60 * 1000);
  retentionInterval.unref();

  // Wait until leadership is acquired (allows standby simulator containers!).
  while (!stopped) {
    const acquired = await leader.tryAcquire();
    if (acquired) {
      console.log(`Acquired simulator leadership (owner=${config.instanceId}, epoch=${leader.getEpoch()})`);
      await matchRepo.init();
      lastGameId = matchRepo.state.seq > 0 ? matchRepo.state.gameId : null;
      await outbox.flush();
      runner.start();
      break;
    }
    console.log('Another simulator holds leadership; standing by...');
    await new Promise((r) => setTimeout(r, 3000));
  }

  async function stop() {
    stopped = true;
    clearInterval(presencePoll);
    clearInterval(retentionInterval);
    runner.stop();
    await Promise.allSettled([commentaryQueue.close(), summaryQueue.close()]);
    await bullRedis.quit();
    await leader.release();
    await bus.close();
    await presenceRedis.quit();
    await pool.end();
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

main().catch((err) => {
  console.error('Simulator startup failed:', err);
  process.exit(1);
});
