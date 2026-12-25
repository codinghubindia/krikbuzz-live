import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.ts';
import type { EventBus } from '../redis/bus.ts';
import type { ChatRateLimiter } from '../chat/rateLimit.ts';
import { ModerationUnavailableError, type ChatModerator } from '../chat/moderation.ts';
import type { ChatRepository } from '../chat/repository.ts';

const chatSchema = z
  .object({
    text: z.string().trim().min(1, 'Message cannot be empty').max(400, 'Message too long (max 400 chars)'),
    clientMsgId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export interface ChatRouterOptions {
  chat: ChatRepository;
  rateLimiter: ChatRateLimiter;
  moderator: ChatModerator;
  bus: EventBus;
  jwtSecret: string;
}

export function createChatRouter(options: ChatRouterOptions) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(options.jwtSecret);

  router.get('/matches/:id/chat', async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;
    const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;

    const messages = await options.chat.list('demo', { before, limit });
    res.json({
      matchId: 'demo',
      messages,
      nextCursor: messages.length === limit ? messages[0].createdAt : null,
    });
  });

  router.post('/matches/:id/chat', requireAuth, async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chat message', details: parsed.error.flatten().fieldErrors });
      return;
    }

    const { text, clientMsgId } = parsed.data;
    const user = req.user!;

    // Idempotent duplicate retry check before spending rate limit or moderation quota.
    if (clientMsgId) {
      const existing = await options.chat.findByClientMsgId(user.id, clientMsgId);
      if (existing) {
        res.status(200).json({ message: existing });
        return;
      }
    }

    // 1. Distributed rolling 5 messages per 10s rate limit
    let rl;
    try {
      rl = await options.rateLimiter.consume(`demo:${user.id}`);
    } catch {
      res.status(503).json({ error: 'Rate limiter temporarily unavailable' });
      return;
    }

    if (!rl.allowed) {
      res.set('Retry-After', String(rl.retryAfterSec));
      res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
      return;
    }

    // 2. Mandatory pre-publish moderation (fail-closed — NEVER broadcast unmoderated messages!)
    let verdict;
    try {
      verdict = await options.moderator.moderate(text);
    } catch (err) {
      if (err instanceof ModerationUnavailableError) {
        res.status(503).json({ error: 'Chat moderation is temporarily unavailable. Please retry shortly.' });
        return;
      }
      res.status(503).json({ error: 'Moderation service error' });
      return;
    }

    if (!verdict.safe) {
      res.status(422).json({
        error: 'Message blocked by moderation policy',
        category: verdict.category,
      });
      return;
    }

    // 3. Persist approved message and broadcast to live WebSocket clients
    const { message, duplicate } = await options.chat.save({
      matchId: 'demo',
      userId: user.id,
      userName: user.name,
      clientMsgId,
      text,
    });

    if (!duplicate) {
      void options.bus
        .publish({
          matchId: 'demo',
          eventType: 'chat',
          seq: null,
          payload: JSON.stringify({
            type: 'chat',
            matchId: 'demo',
            id: message.id,
            userId: message.userId,
            userName: message.userName,
            text: message.text,
            createdAt: message.createdAt,
          }),
        })
        .catch(() => {});
    }

    res.status(duplicate ? 200 : 201).json({ message });
  });

  return router;
}
