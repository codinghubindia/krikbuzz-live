import type { NextFunction, Request, Response } from 'express';
import { verifyToken, type AuthUser, type UserRole } from './jwt.ts';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) return null;
  return parts[1];
}

export function createAuthMiddleware(jwtSecret: string) {
  async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
    const token = extractBearer(req);
    if (token) {
      const user = await verifyToken(token, jwtSecret);
      if (user) req.user = user;
    }
    next();
  }

  async function requireAuth(req: Request, res: Response, next: NextFunction) {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const user = await verifyToken(token, jwtSecret);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    req.user = user;
    next();
  }

  function requireRole(role: UserRole) {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (req.user.role !== role) {
        res.status(403).json({ error: 'Insufficient permissions' });
        return;
      }
      next();
    };
  }

  return { optionalAuth, requireAuth, requireRole };
}
