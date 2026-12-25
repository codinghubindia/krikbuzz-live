import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createBackend } from '../src/server.ts';
import { provisionAdminFromEnv } from '../src/auth/bootstrap.ts';
import { signToken } from '../src/auth/jwt.ts';
import { loadConfig } from '../src/config/env.ts';

const TEST_SECRET = 'test-secret-key-with-at-least-32-characters-long';

async function startTestServer(opts: Parameters<typeof createBackend>[1] = {}) {
  const app = createBackend(':memory:', {
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    ...opts,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  return { app, base };
}

test('signup, login, duplicate email, role escalation block, and password hash secrecy', async (t) => {
  const { app, base } = await startTestServer();
  t.after(() => app.close());

  const json = (path: string, body: unknown, token?: string) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  // Invalid signup payloads
  assert.equal((await json('/api/auth/signup', { email: 'bad', password: 'short', name: '' })).status, 400);

  // Client-controlled admin role escalation MUST be rejected
  const escalation = await json('/api/auth/signup', {
    email: 'hacker@example.com',
    password: 'StrongPassword123',
    name: 'Mallory',
    role: 'admin',
  });
  assert.equal(escalation.status, 400);
  assert.equal(await app.users.findByEmail('hacker@example.com'), null);

  // Valid signup
  const signupRes = await json('/api/auth/signup', {
    email: '  Aarav@Example.com ',
    password: 'StrongPassword123',
    name: 'Aarav',
  });
  assert.equal(signupRes.status, 201);
  const signupBody = await signupRes.json();
  assert.equal(typeof signupBody.token, 'string');
  assert.equal(signupBody.user.email, 'aarav@example.com');
  assert.equal(signupBody.user.role, 'fan');
  assert.equal('passwordHash' in signupBody.user, false);
  assert.equal('password_hash' in signupBody.user, false);

  // Verify Argon2id hash stored in DB (never plaintext)
  const stored = await app.users.findByEmail('aarav@example.com');
  assert.ok(stored && stored.passwordHash.startsWith('$argon2id$'));

  // Duplicate signup (different case) -> 409 Conflict
  const dup = await json('/api/auth/signup', {
    email: 'AARAV@example.COM',
    password: 'AnotherPassword123',
    name: 'Aarav 2',
  });
  assert.equal(dup.status, 409);

  // Login with wrong password -> 401
  assert.equal(
    (await json('/api/auth/login', { email: 'aarav@example.com', password: 'WrongPassword' })).status,
    401,
  );
  // Login unknown user -> 401
  assert.equal(
    (await json('/api/auth/login', { email: 'nobody@example.com', password: 'StrongPassword123' })).status,
    401,
  );

  // Valid login -> 200 without passwordHash
  const loginRes = await json('/api/auth/login', {
    email: 'aarav@example.com',
    password: 'StrongPassword123',
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(typeof loginBody.token, 'string');
  assert.equal(loginBody.user.role, 'fan');
  assert.equal('passwordHash' in loginBody.user, false);

  // GET /api/auth/me with valid / missing / bad / expired token
  assert.equal((await fetch(`${base}/api/auth/me`)).status, 401);
  assert.equal(
    (await fetch(`${base}/api/auth/me`, { headers: { Authorization: 'Bearer not-a-jwt' } })).status,
    401,
  );
  const expiredToken = await signToken(loginBody.user, TEST_SECRET, '-1s');
  assert.equal(
    (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${expiredToken}` } })).status,
    401,
  );
  const meRes = await fetch(`${base}/api/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(meRes.status, 200);
  assert.equal((await meRes.json()).user.email, 'aarav@example.com');
});

test('POST /api/matches/:id/simulate enforces admin RBAC', async (t) => {
  const { app, base } = await startTestServer();
  t.after(() => app.close());

  // Provision admin from env-style config (no hardcoded default in app code)
  const created = await provisionAdminFromEnv(app.users, {
    adminEmail: 'ops@krikbuzz.test',
    adminPassword: 'AdminStrongPassword!9',
    adminName: 'Ops Admin',
  });
  assert.equal(created, true);

  // Sign up normal fan
  const fanRes = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan@example.com', password: 'FanPassword123', name: 'Fan' }),
  });
  const fanToken = (await fanRes.json()).token;

  // Log in admin
  const adminRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ops@krikbuzz.test', password: 'AdminStrongPassword!9' }),
  });
  const adminToken = (await adminRes.json()).token;

  // Unauthenticated -> 401
  assert.equal((await fetch(`${base}/api/matches/demo/simulate`, { method: 'POST' })).status, 401);
  // Fan -> 403
  assert.equal(
    (
      await fetch(`${base}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
      })
    ).status,
    403,
  );
  // Admin unknown match -> 404
  assert.equal(
    (
      await fetch(`${base}/api/matches/unknown/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).status,
    404,
  );
  // Admin on demo -> 200 and advances seq
  const simRes = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(simRes.status, 200);
  const simBody = await simRes.json();
  assert.equal(simBody.ball.type, 'ball');
  assert.equal(simBody.ball.seq, 1);
});

test('auth rate limiter returns HTTP 429 with Retry-After', async (t) => {
  const { app, base } = await startTestServer({ authRateLimitMax: 3, authRateLimitWindowMs: 60_000 });
  t.after(() => app.close());

  for (let i = 0; i < 3; i++) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'x@example.com', password: 'wrong' }),
    });
    assert.equal(res.status, 401);
  }
  const blocked = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'x@example.com', password: 'wrong' }),
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
});

test('loadConfig enforces production security rules', () => {
  assert.throws(() =>
    loadConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }),
  ); // missing JWT_SECRET
  assert.throws(() =>
    loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40) }),
  ); // missing Postgres in prod
  assert.throws(() =>
    loadConfig({ NODE_ENV: 'development', ADMIN_EMAIL: 'a@b.com' }),
  ); // partial admin env
  const prod = loadConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    JWT_SECRET: 's'.repeat(40),
    ADMIN_EMAIL: '',
    ADMIN_PASSWORD: '',
    ADMIN_NAME: '',
  });
  assert.equal(prod.storageDriver, 'postgres');
  assert.equal(prod.simulationMode, 'continuous');
  assert.equal(prod.adminEmail, undefined);
  assert.equal(prod.adminPassword, undefined);
  assert.equal(prod.adminName, 'Administrator');
});
