import pg from 'pg';
import { Redis } from 'ioredis';
import { Worker } from 'bullmq';
import { loadConfig } from '../config/env.ts';
import { runMigrations } from '../db/migrate.ts';
import { RedisEventBus } from '../redis/bus.ts';
import { RedisPresenceTracker } from '../redis/presence.ts';
import { createAiGatewayFromEnv, RedisNeuronQuotaStore } from '../ai/gateway.ts';
import { PgAiArtifactRepository } from '../ai/repository.ts';
import { CommentaryService } from '../ai/commentary.ts';
import { InningsSummaryService } from '../ai/summary.ts';
import type { Ball } from '../engine.ts';
import type { Card } from '../match.ts';

/**
 * Standalone BullMQ AI worker process.
 * Keeps AI commentary and innings summary latency completely isolated from the simulator & WS gateway.
 */
async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) throw Error('DATABASE_URL is required for worker entrypoint');
  if (!config.redisUrl) throw Error('REDIS_URL is required for worker entrypoint');

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 6 });
  await runMigrations(pool);

  const bus = new RedisEventBus(config.redisUrl);
  await bus.connect();

  const presenceRedis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
  await presenceRedis.connect();
  const presence = new RedisPresenceTracker(presenceRedis);

  const artifacts = new PgAiArtifactRepository(pool);
  const quotaStore = new RedisNeuronQuotaStore(presenceRedis);
  const gateway = createAiGatewayFromEnv(process.env, artifacts, quotaStore);
  const idleMode = process.env.AI_IDLE_MODE === 'batch' ? 'batch' : 'skip';
  const commentaryService = new CommentaryService({
    gateway,
    repo: artifacts,
    bus,
    matchId: 'demo',
    idleMode,
  });
  const summaryService = new InningsSummaryService(gateway, artifacts);

  const bullConnection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });

  const commentaryWorker = new Worker<{ ball: Ball }>(
    'ai-commentary',
    async (job) => {
      const [wsViewers, restWarm] = await Promise.all([
        presence.getActiveCount('demo').catch(() => 0),
        presenceRedis.exists('presence:rest:demo').catch(() => 0),
      ]);
      const effectiveViewers = wsViewers > 0 ? wsViewers : restWarm > 0 ? 1 : 0;
      const recs = await commentaryService.handleBall(job.data.ball, effectiveViewers);
      if (recs.length > 0) {
        const last = recs[recs.length - 1];
        console.log(
          `[ai-worker] commentary count=${recs.length} seq=${last.seq} source=${last.source} provider=${last.provider} ws=${wsViewers} restWarm=${restWarm} latency=${last.latencyMs ?? 0}ms`,
        );
      }
    },
    { connection: bullConnection, concurrency: 2 },
  );

  const summaryWorker = new Worker<{ gameId: number; card: Card }>(
    'ai-summary',
    async (job) => {
      const rec = await summaryService.generateAndSave(job.data.gameId, job.data.card);
      console.log(
        `[ai-worker] summary game=${rec.gameId} innings=${rec.innings} source=${rec.source} provider=${rec.provider}`,
      );
      await bus.publish({
        matchId: 'demo',
        eventType: 'inningsComplete',
        seq: null,
        payload: JSON.stringify({
          type: 'inningsComplete',
          matchId: 'demo',
          gameId: rec.gameId,
          innings: rec.innings,
          summary: rec,
        }),
      });
    },
    { connection: bullConnection, concurrency: 1 },
  );

  commentaryWorker.on('failed', (job, err) => {
    console.error(`[ai-worker] commentary job ${job?.id} failed:`, err.message);
  });
  summaryWorker.on('failed', (job, err) => {
    console.error(`[ai-worker] summary job ${job?.id} failed:`, err.message);
  });

  console.log(
    `Krikbuzz AI Worker ready (providers=${gateway.metrics().configuredProviders.map((p) => p.name).join(',') || 'deterministic-fallback'})`,
  );

  async function stop() {
    await commentaryService.flushIdleBatch();
    await Promise.allSettled([commentaryWorker.close(), summaryWorker.close()]);
    await bullConnection.quit();
    await bus.close();
    await presenceRedis.quit();
    await pool.end();
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

main().catch((err) => {
  console.error('AI worker startup failed:', err);
  process.exit(1);
});
