import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { current, score, teams } from './match.ts';
import { openStore } from './store.ts';
import { createAuthMiddleware } from './auth/middleware.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createPredictionsRouter } from './routes/predictions.ts';
import { createChatRouter } from './routes/chat.ts';
import { createAiRouter } from './routes/ai.ts';
import { createAdminRouter } from './routes/admin.ts';
import { createPushRouter } from './routes/push.ts';
import {
  PushNotificationService,
  SqlitePushSubscriptionRepository,
  type PushSubscriptionRepository,
} from './push/service.ts';
import { InMemoryChatRateLimiter, type ChatRateLimiter } from './chat/rateLimit.ts';
import { ChatModerator } from './chat/moderation.ts';
import { SqliteChatRepository, type ChatRepository } from './chat/repository.ts';
import { createAiGatewayFromEnv, type AiGateway } from './ai/gateway.ts';
import { SqliteAiArtifactRepository, type AiArtifactRepository } from './ai/repository.ts';
import { CommentaryService } from './ai/commentary.ts';
import { InningsSummaryService } from './ai/summary.ts';
import {
  computePredictionWindow,
  SqlitePredictionRepository,
  type PredictionRepository,
} from './predictions/repository.ts';
import { InProcessEventBus, type EventBus } from './redis/bus.ts';
import { InProcessPresenceTracker, type PresenceTracker } from './redis/presence.ts';
import { WsGateway } from './ws/gateway.ts';
import { buildLifecycleMessages } from './ws/events.ts';
import type { MatchRepository, TickResult, UserRepository } from './db/repositories.ts';

function cursor(raw: unknown, fallback: number) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return null;
  return Number(raw);
}

export interface BackendOptions {
  instanceId?: string;
  onViewerActivity?: () => void;
  jwtSecret?: string;
  jwtExpiresIn?: string;
  authRateLimitMax?: number;
  authRateLimitWindowMs?: number;
  users?: UserRepository;
  matchRepo?: MatchRepository;
  predictions?: PredictionRepository;
  chat?: ChatRepository;
  chatRateLimiter?: ChatRateLimiter;
  chatModerator?: ChatModerator;
  aiArtifacts?: AiArtifactRepository;
  aiGateway?: AiGateway;
  pushRepo?: PushSubscriptionRepository;
  pushService?: PushNotificationService;
  enableAutoCommentary?: boolean;
  bus?: EventBus;
  presence?: PresenceTracker;
  watchdogIntervalMs?: number;
  heartbeatIntervalMs?: number;
  maxBufferedBytes?: number;
  emitLifecycleEvents?: boolean;
}

export function createBackend(file: string, options: BackendOptions = {}) {
  const instanceId = options.instanceId ?? `api-${process.pid}-${randomBytes(3).toString('hex')}`;
  const sqliteStore = options.matchRepo ? null : openStore(file);
  const repo: MatchRepository = options.matchRepo ?? {
    get state() {
      return sqliteStore!.state;
    },
    async init() {},
    async getFreshState() {
      return sqliteStore!.state;
    },
    async getLatestSeq() {
      return sqliteStore!.state.seq;
    },
    async after(_matchId: string, seq: number, through: number) {
      return sqliteStore!.after(seq, through);
    },
    async tick(random = Math.random): Promise<TickResult> {
      return sqliteStore!.tick(random);
    },
    async close() {
      sqliteStore!.close();
    },
  };
  const users = options.users ?? sqliteStore?.users;
  if (!users) {
    throw Error('users repository is required when using a custom matchRepo');
  }
  const predRepo: PredictionRepository | null =
    options.predictions ?? (sqliteStore ? new SqlitePredictionRepository(sqliteStore.db) : null);
  if (!predRepo) {
    throw Error('predictions repository is required when using a custom matchRepo');
  }
  const predictions: PredictionRepository = predRepo;
  const chatRepo: ChatRepository | null =
    options.chat ?? (sqliteStore ? new SqliteChatRepository(sqliteStore.db) : null);
  if (!chatRepo) {
    throw Error('chat repository is required when using a custom matchRepo');
  }
  const chat: ChatRepository = chatRepo;
  const chatRateLimiter = options.chatRateLimiter ?? new InMemoryChatRateLimiter(5, 10_000);
  const chatModerator = options.chatModerator ?? new ChatModerator(null);
  const aiRepo: AiArtifactRepository | null =
    options.aiArtifacts ?? (sqliteStore ? new SqliteAiArtifactRepository(sqliteStore.db) : null);
  if (!aiRepo) {
    throw Error('aiArtifacts repository is required when using a custom matchRepo');
  }
  const aiArtifacts: AiArtifactRepository = aiRepo;
  const pushRepo: PushSubscriptionRepository | null =
    options.pushRepo ?? (sqliteStore ? new SqlitePushSubscriptionRepository(sqliteStore.db) : null);
  const pushService =
    options.pushService ??
    (pushRepo
      ? new PushNotificationService({
          repo: pushRepo,
          publicKey: process.env.VAPID_PUBLIC_KEY || undefined,
          privateKey: process.env.VAPID_PRIVATE_KEY || undefined,
          subject: process.env.VAPID_SUBJECT || undefined,
        })
      : null);
  const aiGateway = options.aiGateway ?? createAiGatewayFromEnv(process.env, aiArtifacts);
  const bus = options.bus ?? new InProcessEventBus();
  const ownsBus = !options.bus;
  const commentaryServiceWired = new CommentaryService({
    gateway: aiGateway,
    repo: aiArtifacts,
    bus,
    matchId: 'demo',
  });
  const summaryService = new InningsSummaryService(aiGateway, aiArtifacts);
  const presence = options.presence ?? new InProcessPresenceTracker();
  const jwtSecret = options.jwtSecret ?? randomBytes(32).toString('hex');
  const jwtExpiresIn = options.jwtExpiresIn ?? '24h';
  const { requireAuth, requireRole } = createAuthMiddleware(jwtSecret);

  const app = express();
  app.disable('x-powered-by');
  // Trust Caddy reverse proxy so req.ip reflects real clients for rate limiting.
  app.set('trust proxy', 1);
  app.use((_, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err && (err as { status: number }).status === 400) {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    next(err);
  });

  // Official health contract MUST stay exact: { "status": "ok" }. Never triggers demand viewer presence.
  app.get('/api/health', (_, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/health/ready', async (_, res) => {
    try {
      const seq = await repo.getLatestSeq('demo');
      const busOk = bus.isHealthy();
      res.status(busOk ? 200 : 200).json({
        status: busOk ? 'ready' : 'degraded',
        instanceId,
        db: 'ok',
        bus: busOk ? 'ok' : 'degraded_pg_watchdog',
        seq,
        ws: gateway.metrics(),
      });
    } catch {
      res.status(503).json({ status: 'unavailable', db: 'error' });
    }
  });

  app.use(
    '/api/auth',
    createAuthRouter({
      users,
      jwtSecret,
      jwtExpiresIn,
      rateLimitMax: options.authRateLimitMax,
      rateLimitWindowMs: options.authRateLimitWindowMs,
    }),
  );

  app.use(
    '/api',
    createPredictionsRouter({
      predictions,
      jwtSecret,
      getMatchState: () => repo.getFreshState('demo'),
    }),
  );

  app.use(
    '/api',
    createChatRouter({
      chat,
      rateLimiter: chatRateLimiter,
      moderator: chatModerator,
      bus,
      jwtSecret,
    }),
  );

  app.use(
    '/api',
    createAiRouter({
      jwtSecret,
      getMatchState: () => repo.getFreshState('demo'),
      artifacts: aiArtifacts,
      aiGateway,
    }),
  );

  if (pushService) {
    app.use('/api', createPushRouter({ push: pushService, jwtSecret }));
  }

  // Admin observability route mounted right after gateway creation below.

  function summaryFrom(state: import('./match.ts').Match) {
    const { gameId, seq, result } = state;
    const c = current(state);
    return {
      id: 'demo',
      gameId,
      seq,
      teams: Object.keys(teams),
      result,
      innings: c.innings,
      team: c.team,
      score: score(c),
      inningsComplete: c.done,
    };
  }

  app.get('/api/matches', async (_, res) => {
    options.onViewerActivity?.();
    const state = await repo.getFreshState('demo');
    res.json({ matches: [summaryFrom(state)] });
  });

  app.get('/api/matches/:id', async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    options.onViewerActivity?.();
    const state = await repo.getFreshState('demo');
    res.json({
      ...summaryFrom(state),
      cards: state.cards,
      predictionWindow: computePredictionWindow(state),
    });
  });

  app.get('/api/matches/:id/balls', async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    options.onViewerActivity?.();
    const since = cursor(req.query.since, 0);
    if (since === null) {
      res.status(400).json({ error: 'Invalid since' });
      return;
    }
    const through = await repo.getLatestSeq('demo');
    res.type('json').write('{"balls":[');
    let wroteAny = false;
    for (let pos = since; pos < through && !res.destroyed;) {
      const rows = await repo.after('demo', pos, through);
      if (!rows.length) {
        break;
      }
      const flushed = res.write((wroteAny ? ',' : '') + rows.join(','));
      wroteAny = true;
      // Advance cursor to the actual last returned seq so rolling retention gaps never cause duplicates.
      let nextPos = pos + rows.length;
      try {
        const lastObj = JSON.parse(rows[rows.length - 1]) as { seq?: number };
        if (typeof lastObj.seq === 'number' && lastObj.seq > pos) {
          nextPos = lastObj.seq;
        }
      } catch {
        // Fall back to count increment on unexpected payload shape.
      }
      pos = nextPos;
      if (!flushed && !res.destroyed)
        await new Promise<void>((resolve) => {
          function resume() {
            res.off('drain', resume);
            res.off('close', resume);
            resolve();
          }
          res.once('drain', resume).once('close', resume);
        });
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    res.end(']}');
  });

  // Official admin-only simulation trigger.
  app.post('/api/matches/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const ball = await tickAsync();
    res.json({ ball });
  });

  const server = createServer(app);
  const gateway = new WsGateway({
    matchId: 'demo',
    reader: repo,
    bus,
    maxBufferedBytes: options.maxBufferedBytes,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    watchdogIntervalMs: options.watchdogIntervalMs,
    onViewerActivity: options.onViewerActivity,
    onViewerChange: (count) => {
      void presence.report('demo', instanceId, count).catch(() => {});
    },
  });

  app.use(
    '/api',
    createAdminRouter({
      jwtSecret,
      instanceId,
      getMatchState: () => repo.getFreshState('demo'),
      getLatestSeq: () => repo.getLatestSeq('demo'),
      gateway,
      bus,
      presence,
      aiGateway,
    }),
  );

  app.use((_, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  const presenceHeartbeat = setInterval(() => {
    void presence.report('demo', instanceId, gateway.connectedCount()).catch(() => {});
  }, 5_000);
  presenceHeartbeat.unref();

  // Start subscribing immediately so synchronous tests work identically to prior phases.
  const ready = gateway.start();

  server.on('upgrade', (req, socket, head) => {
    gateway.handleUpgrade(req, socket, head);
  });

  let lastEmittedGameId: number | null = repo.state.seq > 0 ? repo.state.gameId : null;

  async function publishBallAndLifecycle(result: TickResult) {
    const prevGame = lastEmittedGameId;
    lastEmittedGameId = result.ball.gameId;

    // Publish live ball immediately so prediction settlement never delays the <1s score delivery target.
    void bus
      .publish({
        matchId: 'demo',
        eventType: 'ball',
        seq: result.ball.seq,
        payload: result.payload,
      })
      .catch(() => {
        // PG watchdog recovers missed pub/sub notifications if the bus drops.
      });

    if (options.emitLifecycleEvents) {
      for (const msg of buildLifecycleMessages('demo', result.ball, prevGame)) {
        void bus.publish(msg).catch(() => {});
      }
    }

    if (options.enableAutoCommentary) {
      // Async non-blocking commentary & innings summary (never blocks live ball delivery).
      void commentaryServiceWired.handleBall(result.ball, gateway.connectedCount()).catch(() => {});
      if (result.ball.inningsComplete) {
        const card = repo.state.cards.find((c) => c.innings === result.ball.innings);
        if (card) {
          void summaryService.generateAndSave(result.ball.gameId, card).catch(() => {});
        }
      }
    }

    if (result.ball.isWicket && pushService?.configured) {
      void pushService.notifyWicket('demo', result.ball).catch(() => {});
    }

    const settlement = await predictions.processBallTransition('demo', result.ball);
    if (settlement.settledCount > 0) {
      const top = await predictions.getLeaderboard('demo', 20);
      void bus
        .publish({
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
        })
        .catch(() => {});
    }
  }

  function tick() {
    if (!sqliteStore) throw Error('Synchronous tick() is only available with SQLite store; use tickAsync()');
    const result = sqliteStore.tick();
    void publishBallAndLifecycle(result);
    return result.ball;
  }

  async function tickAsync() {
    const result = await repo.tick();
    await publishBallAndLifecycle(result);
    return result.ball;
  }

  async function tickOutcome(outcome: import('./match.ts').Outcome) {
    if (!sqliteStore) throw Error('tickOutcome() is only available with SQLite test adapter');
    const result = sqliteStore.tickOutcome(outcome);
    await publishBallAndLifecycle(result);
    return result.ball;
  }

  function activeViewers() {
    return gateway.connectedCount();
  }

  function close() {
    clearInterval(presenceHeartbeat);
    void presence.removeInstance('demo', instanceId).catch(() => {});
    void gateway.close();
    if (ownsBus) void bus.close();
    server.close();
    server.closeAllConnections();
    if (sqliteStore) sqliteStore.close();
  }

  return {
    server,
    tick,
    tickAsync,
    tickOutcome,
    close,
    activeViewers,
    users,
    predictions,
    gateway,
    ready,
    bus,
    presence,
    instanceId,
  };
}
