import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createBackend } from '../src/server.ts';

const TEST_SECRET = 'test-secret-key-with-at-least-32-characters-long';

async function setup() {
  const app = createBackend(':memory:', {
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    watchdogIntervalMs: 0,
    emitLifecycleEvents: true,
  });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws?matchId=demo`;

  async function signup(email: string, name: string) {
    const res = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!', name }),
    });
    assert.equal(res.status, 201);
    return (await res.json()) as { token: string; user: { id: string; name: string } };
  }

  function predict(token: string, body: unknown) {
    return fetch(`${base}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  }

  return { app, base, wsUrl, signup, predict };
}

test('predictions enforce auth, validation, concurrent uniqueness, and wide/no-ball locking', async (t) => {
  const { app, base, signup, predict } = await setup();
  t.after(() => app.close());

  // Unauthenticated -> 401
  assert.equal(
    (
      await fetch(`${base}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      })
    ).status,
    401,
  );

  const fan = await signup('fan1@example.com', 'Aarav');

  // Invalid bucket / over -> 400
  assert.equal((await predict(fan.token, { innings: 1, over: 1, bucket: '100+' })).status, 400);
  assert.equal((await predict(fan.token, { innings: 1, over: 25, bucket: '0-5' })).status, 400);
  // Wrong innings -> 409
  assert.equal((await predict(fan.token, { innings: 2, over: 1, bucket: '0-5' })).status, 409);

  // Concurrent duplicate submission race -> exactly 1 succeeds (201), 9 get 409
  const burst = await Promise.all(
    Array.from({ length: 10 }, () => predict(fan.token, { innings: 1, over: 1, bucket: '6-10' })),
  );
  const statuses = burst.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1);
  assert.equal(statuses.filter((s) => s === 409).length, 9);

  // First delivery is a WIDE -> MUST immediately lock over 1 predictions!
  const b1 = await app.tickOutcome({ extra: 'wide' });
  assert.equal(b1.deliveryInOver, 1);
  assert.equal(b1.isLegal, false);

  const fan2 = await signup('fan2@example.com', 'Diya');
  const lateAfterWide = await predict(fan2.token, { innings: 1, over: 1, bucket: '6-10' });
  assert.equal(lateAfterWide.status, 409);

  // Over 2 is still open -> allowed!
  const over2 = await predict(fan2.token, { innings: 1, over: 2, bucket: '11+' });
  assert.equal(over2.status, 201);

  // Complete over 1 cleanly (wide=1 + 6 singles=6 -> total 7 runs, bucket '6-10' -> EXACT 10 pts for Aarav!)
  for (let i = 0; i < 6; i++) await app.tickOutcome({ bat: 1 });

  // First delivery of over 2 is a NO-BALL -> MUST immediately lock over 2!
  const over2Nb = await app.tickOutcome({ extra: 'noBall', bat: 0 });
  assert.equal(over2Nb.over, 2);
  assert.equal(over2Nb.deliveryInOver, 1);
  assert.equal((await predict(fan.token, { innings: 1, over: 2, bucket: '6-10' })).status, 409);

  // Verify extras counted in over 1 bucket (wide=1 + 6x1=6 => 7 => '6-10')
  const lb = await (await fetch(`${base}/api/matches/demo/leaderboard`)).json();
  assert.equal(lb.leaderboard.length, 1);
  assert.equal(lb.leaderboard[0].name, 'Aarav');
  assert.equal(lb.leaderboard[0].points, 10);
  assert.equal(lb.leaderboard[0].exactHits, 1);
  assert.equal(lb.leaderboard[0].currentStreak, 1);
  assert.equal(lb.leaderboard[0].accuracy, 100);
});

test('scoring 10/3/0, idempotent settlement, streaks, incomplete-over void, and live leaderboard broadcast', async (t) => {
  const { app, base, wsUrl, signup, predict } = await setup();
  t.after(() => app.close());

  const uExact = await signup('exact@example.com', 'Exact');
  const uAdj = await signup('adj@example.com', 'Adjacent');
  const uMiss = await signup('miss@example.com', 'Miss');

  // Over 1 will score 12 runs (2x6) -> bucket '11+'
  assert.equal((await predict(uExact.token, { innings: 1, over: 1, bucket: '11+' })).status, 201);
  assert.equal((await predict(uAdj.token, { innings: 1, over: 1, bucket: '6-10' })).status, 201);
  assert.equal((await predict(uMiss.token, { innings: 1, over: 1, bucket: '0-5' })).status, 201);

  const ws = new WebSocket(wsUrl);
  const lbEvent = Promise.withResolvers<any>();
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'leaderboard') lbEvent.resolve(msg);
  });
  await once(ws, 'open');
  await new Promise((r) => setTimeout(r, 20));

  await app.tickOutcome({ bat: 6 });
  await app.tickOutcome({ bat: 6 });
  let lastBall;
  for (let i = 0; i < 4; i++) lastBall = await app.tickOutcome({ bat: 0 });

  // Verify live leaderboard WebSocket broadcast arrived
  const broadcast = await lbEvent.promise;
  assert.equal(broadcast.type, 'leaderboard');
  assert.equal(broadcast.top[0].points, 10);
  assert.equal(broadcast.top[1].points, 3);
  assert.equal(broadcast.top[2].points, 0);
  ws.close();
  await once(ws, 'close');

  // Re-running settlement for the exact same ball MUST be idempotent (zero duplicate points!)
  const replaySettlement = await app.predictions.processBallTransition('demo', lastBall!);
  assert.equal(replaySettlement.settledCount, 0);

  // Over 2: all-out after 10 wickets -> incomplete over predictions must be VOID (streak preserved!)
  assert.equal((await predict(uExact.token, { innings: 1, over: 2, bucket: '0-5' })).status, 201);
  for (let i = 0; i < 10; i++) {
    // Only 6 legal balls allowed in over 2, so 10 wickets ends innings 1 at 2.4 -> Wait:
    // 10 wickets ends at 2.4 (4 legal balls in over 2 -> Wait over 2 has 6 balls, over 3 has 4!)
    // Actually predict over 3 too so the incomplete over is definitely voided.
    if (i === 6) {
      assert.equal((await predict(uExact.token, { innings: 1, over: 3, bucket: '0-5' })).status, 201);
    }
    await app.tickOutcome({ wicket: 'bowled' });
  }

  // Check Exact's history and standing: over 1 exact (10), over 2 exact (10, 0 runs -> '0-5'), over 3 VOID (0, excluded from accuracy!)
  const meRes = await fetch(`${base}/api/matches/demo/predictions/me`, {
    headers: { Authorization: `Bearer ${uExact.token}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.standing.points, 20);
  assert.equal(meBody.standing.predictions, 2); // void over 3 excluded from denominator!
  assert.equal(meBody.standing.accuracy, 100);
  assert.equal(meBody.standing.currentStreak, 2); // void over 3 did NOT break streak!
  assert.ok(meBody.predictions.some((p: any) => p.over === 3 && p.status === 'void' && p.result.outcome === 'void'));

  // Leaderboard API with optional auth populates `me`
  const lbAuth = await (
    await fetch(`${base}/api/matches/demo/leaderboard`, {
      headers: { Authorization: `Bearer ${uAdj.token}` },
    })
  ).json();
  assert.equal(lbAuth.me.name, 'Adjacent');
  assert.equal(lbAuth.me.points, 3);
});

