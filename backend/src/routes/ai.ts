import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.ts';
import { createInMemoryRateLimiter } from '../auth/rateLimit.ts';
import { askTheMatchWithAi } from '../ai/ask.ts';
import type { AiGateway } from '../ai/gateway.ts';
import type { AiArtifactRepository } from '../ai/repository.ts';
import type { Match } from '../match.ts';

const askSchema = z
  .object({
    question: z.string().trim().min(1).max(300),
    history: z
      .array(
        z.object({
          question: z.string().max(300),
          answer: z.string().max(600),
          intent: z.string().max(60).optional(),
        }),
      )
      .max(6)
      .optional(),
  })
  .strict();

export interface AiRouterOptions {
  jwtSecret: string;
  getMatchState: () => Match | Promise<Match>;
  artifacts: AiArtifactRepository;
  aiGateway?: AiGateway;
}

export function createAiRouter(options: AiRouterOptions) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(options.jwtSecret);
  const askLimiter = createInMemoryRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'ask' });

  router.post('/matches/:id/ask', requireAuth, askLimiter, async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid question payload', details: parsed.error.flatten().fieldErrors });
      return;
    }
    const state = await options.getMatchState();
    const result = await askTheMatchWithAi(
      state,
      parsed.data.question,
      parsed.data.history,
      options.aiGateway,
    );
    res.json(result);
  });

  router.get('/matches/:id/commentary', async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const since = req.query.since ? Number(req.query.since) : 0;
    if (!Number.isSafeInteger(since) || since < 0) {
      res.status(400).json({ error: 'Invalid since parameter' });
      return;
    }
    const commentary = await options.artifacts.getCommentarySince('demo', since, 100);
    res.json({ matchId: 'demo', commentary });
  });

  router.get('/matches/:id/summaries', async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const state = req.query.gameId ? null : await options.getMatchState();
    const gameId = req.query.gameId ? Number(req.query.gameId) : state!.gameId;
    if (!Number.isSafeInteger(gameId) || gameId < 1) {
      res.status(400).json({ error: 'Invalid gameId parameter' });
      return;
    }
    const summaries = await options.artifacts.getSummariesForGame(gameId);
    res.json({ matchId: 'demo', gameId, summaries });
  });

  return router;
}
