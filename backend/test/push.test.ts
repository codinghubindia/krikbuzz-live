import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openStore } from '../src/store.ts';
import {
  PushNotificationService,
  SqlitePushSubscriptionRepository,
} from '../src/push/service.ts';
import { createBackend } from '../src/server.ts';

test('Web Push deduplicates wicket notifications and cleans up 410 expired endpoints', async () => {
  const store = openStore(':memory:');
  const repo = new SqlitePushSubscriptionRepository(store.db);
  const delivered: Array<{ endpoint: string; payload: any }> = [];

  const service = new PushNotificationService({
    repo,
    sender: async (sub, payload) => {
      if (sub.endpoint.includes('expired')) {
        const err = Object.assign(new Error('Gone'), { statusCode: 410 });
        throw err;
      }
      delivered.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    },
  });

  await repo.upsert({
    userId: 'u1',
    matchId: 'demo',
    endpoint: 'https://push.example/active',
    p256dh: 'p256dh-valid-key-value',
    auth: 'auth-key-value',
  });
  await repo.upsert({
    userId: 'u2',
    matchId: 'demo',
    endpoint: 'https://push.example/expired',
    p256dh: 'p256dh-expired-key-value',
    auth: 'auth-key-value',
  });

  // Non-wicket ball -> 0 notifications sent
  const dotBall = store.tickOutcome({ bat: 0 }).ball;
  assert.deepEqual(await service.notifyWicket('demo', dotBall), {
    sent: 0,
    skippedDuplicates: 0,
    removed: 0,
  });

  // Wicket ball -> 1 sent, 1 removed (410 Gone)
  const wktBall = store.tickOutcome({ wicket: 'bowled' }).ball;
  assert.deepEqual(await service.notifyWicket('demo', wktBall), {
    sent: 1,
    skippedDuplicates: 0,
    removed: 1,
  });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.tag, `wicket-${wktBall.seq}`);

  // Re-sending same wicket seq -> skipped duplicate!
  assert.deepEqual(await service.notifyWicket('demo', wktBall), {
    sent: 0,
    skippedDuplicates: 1,
    removed: 0,
  });

  store.close();
});

test('Push routes enforce auth, persist subscription, and allow unsubscribe', async (t) => {
  const app = createBackend(':memory:', {
    jwtSecret: 'test-secret-key-with-at-least-32-characters-long',
    authRateLimitMax: 100,
    watchdogIntervalMs: 0,
  });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  // Public VAPID endpoint reports unconfigured honestly when env keys absent
  const key = await (await fetch(`${base}/api/push/vapid-public-key`)).json();
  assert.equal(key.configured, false);

  // Unauthenticated subscribe -> 401
  assert.equal(
    (
      await fetch(`${base}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://push.example/sub1',
          keys: { p256dh: 'valid-p256dh-key', auth: 'valid-auth' },
        }),
      })
    ).status,
    401,
  );

  const token = (
    await (
      await fetch(`${base}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'push@example.com', password: 'Password123!', name: 'PushUser' }),
      })
    ).json()
  ).token;

  const subRes = await fetch(`${base}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      matchId: 'demo',
      endpoint: 'https://push.example/sub1',
      expirationTime: null,
      keys: { p256dh: 'valid-p256dh-key', auth: 'valid-auth' },
    }),
  });
  assert.equal(subRes.status, 201);
  assert.equal(
    (await (await fetch(`${base}/api/push/status`, { headers: { Authorization: `Bearer ${token}` } })).json())
      .subscribed,
    true,
  );

  const delRes = await fetch(`${base}/api/push/subscribe`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ endpoint: 'https://push.example/sub1' }),
  });
  assert.equal(delRes.status, 200);
  assert.equal(
    (await (await fetch(`${base}/api/push/status`, { headers: { Authorization: `Bearer ${token}` } })).json())
      .subscribed,
    false,
  );
});
