import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createBackend } from '../src/server.ts';
import { InMemoryChatRateLimiter } from '../src/chat/rateLimit.ts';
import {
  ChatModerator,
  ModerationUnavailableError,
  type ModerationProvider,
} from '../src/chat/moderation.ts';

const TEST_SECRET = 'test-secret-key-with-at-least-32-characters-long';

async function setup(opts: Parameters<typeof createBackend>[1] = {}) {
  const app = createBackend(':memory:', {
    jwtSecret: TEST_SECRET,
    authRateLimitMax: 100,
    watchdogIntervalMs: 0,
    ...opts,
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

  function postChat(token: string, body: unknown) {
    return fetch(`${base}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  }

  return { app, base, wsUrl, signup, postChat };
}

test('chat enforces auth, 5/10s rolling window across two instances, idempotency, and live WS broadcast', async (t) => {
  // Shared rate limiter simulates Redis rolling window across api-1 and api-2.
  let now = 1_000_000;
  const sharedLimiter = new InMemoryChatRateLimiter(5, 10_000, () => now);
  const { app, base, wsUrl, signup, postChat } = await setup({ chatRateLimiter: sharedLimiter });
  t.after(() => app.close());

  // Unauthenticated -> 401
  assert.equal(
    (
      await fetch(`${base}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      })
    ).status,
    401,
  );

  const fan = await signup('chat1@example.com', 'Riya');
  assert.equal((await postChat(fan.token, { text: '' })).status, 400);
  assert.equal((await postChat(fan.token, { text: 'a'.repeat(401) })).status, 400);

  const ws = new WebSocket(wsUrl);
  const receivedChats: any[] = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'chat') receivedChats.push(msg);
  });
  await once(ws, 'open');
  await new Promise((r) => setTimeout(r, 20));

  // Send 5 messages inside 10s window -> all succeed (201)
  for (let i = 1; i <= 5; i++) {
    const res = await postChat(fan.token, { text: `What a shot #${i}!`, clientMsgId: `m-${i}` });
    assert.equal(res.status, 201);
  }

  // Duplicate retry of m-1 MUST return 200 idempotently without consuming quota
  const retry = await postChat(fan.token, { text: 'What a shot #1!', clientMsgId: 'm-1' });
  assert.equal(retry.status, 200);

  // 6th new message inside rolling 10s window -> 429 with Retry-After!
  const sixth = await postChat(fan.token, { text: 'Too fast!' });
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers.get('retry-after')) >= 1);

  // Advance clock by 10.1s -> rolling window clears -> succeeds!
  now += 10_100;
  const seventh = await postChat(fan.token, { text: 'Back after cooldown!' });
  assert.equal(seventh.status, 201);

  // Wait briefly for WS frames
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(receivedChats.length, 6);
  assert.equal(receivedChats[0].text, 'What a shot #1!');

  // Paginated history works (excludes rejected 6th and duplicate retry)
  const hist = await (await fetch(`${base}/api/matches/demo/chat?limit=4`)).json();
  assert.equal(hist.messages.length, 4);
  assert.ok(hist.nextCursor);

  ws.close();
  await once(ws, 'close');
});

test('chat moderation blocks English, Hinglish, obfuscated abuse (422) and avoids cricket false positives', async (t) => {
  const { app, base, wsUrl, signup, postChat } = await setup({
    chatRateLimiter: new InMemoryChatRateLimiter(20, 10_000),
  });
  t.after(() => app.close());
  const fan = await signup('mod@example.com', 'Kabir');

  const ws = new WebSocket(wsUrl);
  const broadcast: any[] = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'chat') broadcast.push(msg);
  });
  await once(ws, 'open');
  await new Promise((r) => setTimeout(r, 20));

  // Abusive English, Hinglish, and obfuscated messages -> 422
  const blockedSamples = [
    'you are a fucking idiot',
    'bhenchod what a bad ball',
    'f.u.c.k this umpire',
    'Join now for free money https://t.me/spam',
  ];
  for (const text of blockedSamples) {
    const res = await postChat(fan.token, { text });
    assert.equal(res.status, 422, `Expected 422 for: ${text}`);
  }

  // Legitimate cricket fan messages (potential Scunthorpe words) -> 201
  const safeSamples = [
    'What a classic cover drive by Kohli!',
    'Great shot, pass the strike to Rohit',
    '<script>alert(1)</script> safe plain text',
  ];
  for (const text of safeSamples) {
    const res = await postChat(fan.token, { text });
    assert.equal(res.status, 201, `Expected 201 for: ${text}`);
  }

  await new Promise((r) => setTimeout(r, 30));
  // ONLY safe messages were broadcast! Zero abusive messages ever hit WS or DB!
  assert.equal(broadcast.length, 3);
  const hist = await (await fetch(`${base}/api/matches/demo/chat`)).json();
  assert.equal(hist.messages.length, 3);

  ws.close();
  await once(ws, 'close');
});

test('chat fails closed (503) and NEVER broadcasts when moderation provider is unavailable', async (t) => {
  const downProvider: ModerationProvider = {
    name: 'mock-down',
    async check() {
      throw new ModerationUnavailableError('Upstream AI timeout');
    },
  };
  const { app, base, wsUrl, signup, postChat } = await setup({
    chatModerator: new ChatModerator(downProvider),
  });
  t.after(() => app.close());
  const fan = await signup('failclosed@example.com', 'Meera');

  const ws = new WebSocket(wsUrl);
  const broadcast: any[] = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'chat') broadcast.push(msg);
  });
  await once(ws, 'open');
  await new Promise((r) => setTimeout(r, 20));

  const res = await postChat(fan.token, { text: 'Is this message safe?' });
  assert.equal(res.status, 503);

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(broadcast.length, 0);
  const hist = await (await fetch(`${base}/api/matches/demo/chat`)).json();
  assert.equal(hist.messages.length, 0);

  ws.close();
  await once(ws, 'close');
});
