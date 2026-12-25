import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.ts';
import type { Match } from '../match.ts';
import type { AiGateway } from '../ai/gateway.ts';
import type { EventBus } from '../redis/bus.ts';
import type { PresenceTracker } from '../redis/presence.ts';
import type { WsGateway } from '../ws/gateway.ts';

const clientLatencySchema = z
  .object({
    latencyMs: z.number().finite().min(0).max(60_000),
  })
  .strict();

export interface AdminRouterOptions {
  jwtSecret: string;
  instanceId: string;
  getMatchState: () => Match | Promise<Match>;
  getLatestSeq: () => Promise<number>;
  gateway: WsGateway;
  bus: EventBus;
  presence: PresenceTracker;
  aiGateway: AiGateway;
  ballIntervalMs?: number;
  simulationMode?: string;
}

export function createAdminRouter(options: AdminRouterOptions) {
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(options.jwtSecret);
  const startedAt = Date.now();
  const clientSamples: number[] = [];

  router.post('/matches/:id/client-latency', (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = clientLatencySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid latencyMs' });
      return;
    }
    clientSamples.push(parsed.data.latencyMs);
    if (clientSamples.length > 500) clientSamples.shift();
    res.status(204).end();
  });

  router.get('/admin/metrics', requireAuth, requireRole('admin'), async (_req, res) => {
    const state = await options.getMatchState();
    let dbOk = true;
    let latestSeq = state.seq;
    try {
      latestSeq = await options.getLatestSeq();
    } catch {
      dbOk = false;
    }
    const activeInstances = await options.presence.getActiveInstanceCount('demo').catch(() => 1);
    const activeViewersTotal = await options.presence
      .getActiveCount('demo')
      .catch(() => options.gateway.connectedCount());

    const sorted = [...clientSamples].sort((a, b) => a - b);
    const clientLatency =
      sorted.length === 0
        ? { sampleCount: 0, avgMs: null, p95Ms: null, maxMs: null }
        : {
            sampleCount: sorted.length,
            avgMs: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
            p95Ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
            maxMs: Math.round(sorted[sorted.length - 1]),
          };

    const mem = process.memoryUsage();
    res.json({
      instanceId: options.instanceId,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      simulationMode: options.simulationMode ?? process.env.SIMULATION_MODE ?? 'continuous',
      ballIntervalMs: options.ballIntervalMs ?? Number(process.env.BALL_INTERVAL_MS ?? 2700),
      currentGameId: state.gameId,
      currentSeq: latestSeq,
      dbStatus: dbOk ? 'ok' : 'error',
      redisStatus: options.bus.isHealthy() ? 'ok' : 'degraded',
      activeInstances: Math.max(1, activeInstances),
      activeViewersTotal,
      ws: options.gateway.metrics(),
      clientLatency,
      ai: options.aiGateway.metrics(),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
      timestamp: Date.now(),
    });
  });

  return router;
}
