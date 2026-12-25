import { Router } from 'express';
import { z } from 'zod';
import { ALLOWED_BUCKETS, type Match } from '../../../packages/shared/src/cricket.ts';
import { createAuthMiddleware } from '../auth/middleware.ts';
import {
  computePredictionWindow,
  PredictionError,
  type PredictionRepository,
} from '../predictions/repository.ts';

const predictionSchema = z
  .object({
    innings: z.number().int().min(1).max(20),
    over: z.number().int().min(1).max(20),
    bucket: z.enum(ALLOWED_BUCKETS),
  })
  .strict();

export interface PredictionsRouterOptions {
  predictions: PredictionRepository;
  jwtSecret: string;
  getMatchState: () => Match | Promise<Match>;
}

export function createPredictionsRouter(options: PredictionsRouterOptions) {
  const router = Router();
  const { requireAuth, optionalAuth } = createAuthMiddleware(options.jwtSecret);

  router.post('/matches/:id/predictions', requireAuth, async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid prediction payload', details: parsed.error.flatten().fieldErrors });
      return;
    }
    try {
      const matchState = await options.getMatchState();
      const prediction = await options.predictions.submit({
        userId: req.user!.id,
        matchId: 'demo',
        innings: parsed.data.innings,
        over: parsed.data.over,
        bucket: parsed.data.bucket,
        matchState,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      if (err instanceof PredictionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Prediction error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.get('/matches/:id/leaderboard', optionalAuth, async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const leaderboard = await options.predictions.getLeaderboard('demo', 50);
    const me = req.user ? await options.predictions.getUserStanding('demo', req.user.id) : null;
    res.json({ matchId: 'demo', leaderboard, me });
  });

  router.get('/matches/:id/predictions/me', requireAuth, async (req, res) => {
    if (req.params.id !== 'demo') {
      res.status(404).json({ error: 'Match not found' });
      return;
    }
    const [history, standing, matchState] = await Promise.all([
      options.predictions.getUserHistory('demo', req.user!.id, 50),
      options.predictions.getUserStanding('demo', req.user!.id),
      options.getMatchState(),
    ]);
    res.json({
      matchId: 'demo',
      window: computePredictionWindow(matchState),
      standing,
      predictions: history,
    });
  });

  return router;
}

