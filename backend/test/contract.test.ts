import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createBackend } from '../src/server.ts';
import { provisionAdminFromEnv } from '../src/auth/bootstrap.ts';

/**
 * End-to-end automated contract test covering EVERY mandatory endpoint in Section 3
 * of the official Krikbuzz Live competition problem statement.
 */
test('Official API & WebSocket contract verification (all mandatory endpoints)', async (t) => {
  const app = createBackend(':memory:', {
    jwtSecret: 'contract-test-secret-with-at-least-32-chars!!',
    authRateLimitMax: 100,
    watchdogIntervalMs: 0,
  });
  await provisionAdminFromEnv(app.users, {
    adminEmail: 'admin@contract.test',
    adminPassword: 'ContractAdminPassword1!',
    adminName: 'Admin',
  });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());

  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;
  const wsBase = `ws://127.0.0.1:${addr.port}`;

  // 1. GET /api/health
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { status: 'ok' });

  // 2. POST /api/auth/signup
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'eval@contract.test', password: 'EvalPassword123!', name: 'EvalFan' }),
  });
  assert.equal(signup.status, 201);
  const sBody = await signup.json();
  assert.equal(typeof sBody.token, 'string');
  assert.equal(typeof sBody.user, 'object');

  // 3. POST /api/auth/login
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'eval@contract.test', password: 'EvalPassword123!' }),
  });
  assert.equal(login.status, 200);
  const lBody = await login.json();
  assert.equal(typeof lBody.token, 'string');
  assert.equal(typeof lBody.user, 'object');
  const fanToken = lBody.token as string;

  // 4. POST /api/matches/:id/predictions (before ball 1!)
  const pred = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  assert.equal(pred.status, 201);

  // 5. POST /api/matches/:id/simulate (admin only)
  assert.equal((await fetch(`${base}/api/matches/demo/simulate`, { method: 'POST' })).status, 401);
  assert.equal(
    (
      await fetch(`${base}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
      })
    ).status,
    403,
  );
  const adminLogin = await (
    await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@contract.test', password: 'ContractAdminPassword1!' }),
    })
  ).json();
  const simRes = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminLogin.token}` },
  });
  assert.equal(simRes.status, 200);
  assert.equal((await simRes.json()).ball.seq, 1);

  // 6. GET /api/matches
  const matches = await (await fetch(`${base}/api/matches`)).json();
  assert.equal(matches.matches[0].id, 'demo');

  // 7. GET /api/matches/:id/balls?since=<seq>
  app.tick();
  app.tick();
  const ballsAfter1 = await (await fetch(`${base}/api/matches/demo/balls?since=1`)).json();
  assert.deepEqual(
    ballsAfter1.balls.map((b: { seq: number }) => b.seq),
    [2, 3],
  );

  // 8. WS /ws?matchId=<id>&since=<seq>
  const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=1`);
  const gotSeqs: number[] = [];
  const done = Promise.withResolvers<void>();
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'ball') {
      gotSeqs.push(msg.seq);
      if (gotSeqs.length === 3) done.resolve();
    }
  });
  await once(ws, 'open');
  app.tick(); // live #4
  await done.promise;
  assert.deepEqual(gotSeqs, [2, 3, 4]);
  ws.close();
  await once(ws, 'close');

  // 9. GET /api/matches/:id/leaderboard
  const lb = await fetch(`${base}/api/matches/demo/leaderboard`);
  assert.equal(lb.status, 200);

  // 10. POST /api/matches/:id/chat
  const chat = await fetch(`${base}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'What a shot!' }),
  });
  assert.equal(chat.status, 201);

  // 11. POST /api/matches/:id/ask
  const ask = await fetch(`${base}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ question: 'Who is the highest scorer?' }),
  });
  assert.equal(ask.status, 200);
  const askBody = await ask.json();
  assert.equal(typeof askBody.answer, 'string');
});
