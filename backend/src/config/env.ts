import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { SIMULATION_MODES } from '../../../packages/shared/src/cricket.ts';

// Treat empty strings (e.g. Docker Compose `${VAR:-}` defaults) as unset.
const emptyToUndefined = (val: unknown) =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  STORAGE_DRIVER: z.preprocess(emptyToUndefined, z.enum(['sqlite', 'postgres']).optional()),
  DB_PATH: z.string().min(1).default('data/demo.sqlite'),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  REDIS_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  INSTANCE_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  SIMULATION_MODE: z.enum(SIMULATION_MODES).default('continuous'),
  BALL_INTERVAL_MS: z.coerce.number().int().min(100).max(3000).default(2700),
  IDLE_GRACE_PERIOD_MS: z.coerce.number().int().min(0).default(60000),
  JWT_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  JWT_EXPIRES_IN: z.string().min(2).default('24h'),
  ADMIN_EMAIL: z.preprocess(emptyToUndefined, z.string().email().optional()),
  ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().min(8).optional()),
  ADMIN_NAME: z.preprocess(emptyToUndefined, z.string().min(1).max(80).default('Administrator')),
  CORS_ORIGIN: z.preprocess(emptyToUndefined, z.string().optional()),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  storageDriver: 'sqlite' | 'postgres';
  dbPath: string;
  databaseUrl?: string;
  redisUrl?: string;
  instanceId: string;
  simulationMode: 'continuous' | 'demand';
  ballIntervalMs: number;
  idleGracePeriodMs: number;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail?: string;
  adminPassword?: string;
  adminName: string;
  corsOrigin?: string;
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(rawEnv);
  const storageDriver = parsed.STORAGE_DRIVER ?? (parsed.DATABASE_URL ? 'postgres' : 'sqlite');

  if (storageDriver === 'postgres' && !parsed.DATABASE_URL) {
    throw Error('DATABASE_URL is required when STORAGE_DRIVER=postgres');
  }

  if (parsed.NODE_ENV === 'production') {
    if (!parsed.JWT_SECRET || parsed.JWT_SECRET.length < 32) {
      throw Error('JWT_SECRET must be at least 32 characters in production');
    }
    if (storageDriver !== 'postgres') {
      throw Error('Production requires PostgreSQL (DATABASE_URL / STORAGE_DRIVER=postgres)');
    }
  }

  if ((parsed.ADMIN_EMAIL && !parsed.ADMIN_PASSWORD) || (!parsed.ADMIN_EMAIL && parsed.ADMIN_PASSWORD)) {
    throw Error('Both ADMIN_EMAIL and ADMIN_PASSWORD must be provided together');
  }

  // In non-production only, fall back to a process-local random secret so no credential is ever hardcoded.
  const jwtSecret =
    parsed.JWT_SECRET && parsed.JWT_SECRET.length >= 16
      ? parsed.JWT_SECRET
      : randomBytes(32).toString('hex');

  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    storageDriver,
    dbPath: parsed.DB_PATH,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    instanceId: parsed.INSTANCE_ID ?? `node-${process.pid}-${randomBytes(3).toString('hex')}`,
    simulationMode: parsed.SIMULATION_MODE,
    ballIntervalMs: parsed.BALL_INTERVAL_MS,
    idleGracePeriodMs: parsed.IDLE_GRACE_PERIOD_MS,
    jwtSecret,
    jwtExpiresIn: parsed.JWT_EXPIRES_IN,
    adminEmail: parsed.ADMIN_EMAIL?.trim().toLowerCase(),
    adminPassword: parsed.ADMIN_PASSWORD,
    adminName: parsed.ADMIN_NAME,
    corsOrigin: parsed.CORS_ORIGIN,
  };
}
