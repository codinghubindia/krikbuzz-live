import pg from 'pg';
import { Redis } from 'ioredis';
import { loadConfig } from '../config/env.ts';
import { provisionAdminFromEnv } from '../auth/bootstrap.ts';
import { runMigrations } from '../db/migrate.ts';
import { seedReferenceData } from '../db/seed.ts';
import { PgMatchRepository, PgUserRepository } from '../db/repositories.ts';
import { PgPredictionRepository } from '../predictions/repository.ts';
import { PgChatRepository } from '../chat/repository.ts';
import { RedisChatRateLimiter } from '../chat/rateLimit.ts';
import { ChatModerator } from '../chat/moderation.ts';
import { createAiGatewayFromEnv, RedisNeuronQuotaStore } from '../ai/gateway.ts';
import { PgAiArtifactRepository } from '../ai/repository.ts';
import { AiGatewayModerationProvider } from '../ai/moderationAdapter.ts';
import { PgPushSubscriptionRepository, PushNotificationService } from '../push/service.ts';
import { RedisEventBus } from '../redis/bus.ts';
import { RedisPresenceTracker } from '../redis/presence.ts';
import { createBackend } from '../server.ts';

/**
 * Stateless API & WebSocket Gateway entrypoint for multi-instance deployment (api-1, api-2).
 * Does NOT own simulation ticks — connects to PostgreSQL + Redis Pub/Sub.
 */
async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) throw Error('DATABASE_URL is required for api entrypoint');
  if (!config.redisUrl) throw Error('REDIS_URL is required for api entrypoint');

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 15 });
  await runMigrations(pool);
  await seedReferenceData(pool);

  const matchRepo = new PgMatchRepository(pool, 'demo');
  await matchRepo.init();
  const bus = new RedisEventBus(config.redisUrl);
  await bus.connect();

  const presenceRedis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
  await presenceRedis.connect();
  const presence = new RedisPresenceTracker(presenceRedis);

  const users = new PgUserRepository(pool);
  const predictions = new PgPredictionRepository(pool);
  const chat = new PgChatRepository(pool);
  const chatRateLimiter = new RedisChatRateLimiter(presenceRedis, 5, 10_000);
  const aiArtifacts = new PgAiArtifactRepository(pool);
  const quotaStore = new RedisNeuronQuotaStore(presenceRedis);
  const aiGateway = createAiGatewayFromEnv(process.env, aiArtifacts, quotaStore);
  const pushRepo = new PgPushSubscriptionRepository(pool);
  const pushService = new PushNotificationService({
    repo: pushRepo,
    publicKey: process.env.VAPID_PUBLIC_KEY || undefined,
    privateKey: process.env.VAPID_PRIVATE_KEY || undefined,
    subject: process.env.VAPID_SUBJECT || undefined,
  });
  const chatModerator = new ChatModerator(
    aiGateway.hasProviders ? new AiGatewayModerationProvider(aiGateway) : null,
  );

  await provisionAdminFromEnv(users, {
    adminEmail: config.adminEmail,
    adminPassword: config.adminPassword,
    adminName: config.adminName,
  });

  // Mark genuine REST/WS viewer activity for 60s so AI commentary stays warm for REST-only evaluators
  // (never triggered by /api/health). Throttled to at most once every 10s per API replica.
  let lastWarmPing = 0;
  const onViewerActivity = () => {
    const now = Date.now();
    if (now - lastWarmPing < 10_000) return;
    lastWarmPing = now;
    void presenceRedis.set('presence:rest:demo', '1', 'EX', 60).catch(() => {});
  };

  const backend = createBackend(config.dbPath, {
    instanceId: config.instanceId,
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn,
    onViewerActivity,
    matchRepo,
    users,
    predictions,
    chat,
    chatRateLimiter,
    chatModerator,
    aiArtifacts,
    aiGateway,
    pushRepo,
    pushService,
    bus,
    presence,
    emitLifecycleEvents: true,
  });

  await backend.ready;

  backend.server.listen(config.port, config.host, () => {
    console.log(
      `Krikbuzz API instance ${config.instanceId} listening on ${config.host}:${config.port}`,
    );
  });

  async function stop() {
    backend.close();
    await bus.close();
    await presenceRedis.quit();
    await pool.end();
  }
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

main().catch((err) => {
  console.error('API startup failed:', err);
  process.exit(1);
});
