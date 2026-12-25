import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.ts';
import type { PushNotificationService } from '../push/service.ts';

const subscribeSchema = z
  .object({
    matchId: z.string().min(1).max(32).default('demo'),
    endpoint: z.string().url().max(2048),
    expirationTime: z.number().nullable().optional(),
    keys: z.object({
      p256dh: z.string().min(10).max(512),
      auth: z.string().min(6).max(512),
    }),
  })
  .strict();

const unsubscribeSchema = z
  .object({
    endpoint: z.string().url().max(2048),
  })
  .strict();

export function createPushRouter(options: { push: PushNotificationService; jwtSecret: string }) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(options.jwtSecret);

  router.get('/push/vapid-public-key', (_req, res) => {
    res.json({
      configured: options.push.configured,
      publicKey: options.push.publicKey,
    });
  });

  router.get('/push/status', requireAuth, async (req, res) => {
    const subscribed = await options.push.repo.hasSubscription(req.user!.id, 'demo');
    res.json({ configured: options.push.configured, subscribed });
  });

  router.post('/push/subscribe', requireAuth, async (req, res) => {
    const parsed = subscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push subscription', details: parsed.error.flatten().fieldErrors });
      return;
    }
    const saved = await options.push.repo.upsert({
      userId: req.user!.id,
      matchId: parsed.data.matchId,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.keys.p256dh,
      auth: parsed.data.keys.auth,
    });
    res.status(201).json({ subscribed: true, id: saved.id });
  });

  router.delete('/push/subscribe', requireAuth, async (req, res) => {
    const parsed = unsubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid endpoint' });
      return;
    }
    const removed = await options.push.repo.remove(req.user!.id, parsed.data.endpoint);
    res.json({ subscribed: false, removed });
  });

  return router;
}
