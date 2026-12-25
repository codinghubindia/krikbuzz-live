import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import { signToken } from '../auth/jwt.ts';
import { createAuthMiddleware } from '../auth/middleware.ts';
import { createInMemoryRateLimiter } from '../auth/rateLimit.ts';
import { DuplicateEmailError, type UserRepository } from '../db/repositories.ts';

// Strict schemas: any unknown field (e.g. client attempting {"role": "admin"}) is rejected with 400.
const signupSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    name: z.string().trim().min(1).max(80),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export interface AuthRouterOptions {
  users: UserRepository;
  jwtSecret: string;
  jwtExpiresIn: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export function createAuthRouter(options: AuthRouterOptions) {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(options.jwtSecret);
  const authLimiter = createInMemoryRateLimiter({
    windowMs: options.rateLimitWindowMs ?? 60_000,
    max: options.rateLimitMax ?? 20,
    keyPrefix: 'auth',
  });

  router.post('/signup', authLimiter, async (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten().fieldErrors });
      return;
    }
    const { email, password, name } = parsed.data;
    try {
      const passwordHash = await hashPassword(password);
      // Role is ALWAYS server-assigned as 'fan' on public signup.
      const user = await options.users.createUser({ email, passwordHash, name, role: 'fan' });
      const token = await signToken(user, options.jwtSecret, options.jwtExpiresIn);
      res.status(201).json({ token, user });
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        res.status(409).json({ error: 'Email is already registered' });
        return;
      }
      console.error('Signup error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/login', authLimiter, async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid login payload' });
      return;
    }
    const { email, password } = parsed.data;
    try {
      const record = await options.users.findByEmail(email);
      if (!record) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const ok = await verifyPassword(record.passwordHash, password);
      if (!ok) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      // Explicitly omit passwordHash from API response.
      const user = { id: record.id, email: record.email, name: record.name, role: record.role };
      const token = await signToken(user, options.jwtSecret, options.jwtExpiresIn);
      res.json({ token, user });
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.get('/me', requireAuth, async (req, res) => {
    const fresh = await options.users.findById(req.user!.id);
    if (!fresh) {
      res.status(401).json({ error: 'User not found' });
      return;
    }
    res.json({ user: fresh });
  });

  return router;
}
