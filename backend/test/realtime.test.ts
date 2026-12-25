import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { openStore } from '../src/store.ts';
import { InProcessEventBus } from '../src/redis/bus.ts';
import { InProcessPresenceTracker } from '../src/redis/presence.ts';
import { WsGateway, type ReplayReader } from '../src/ws/gateway.ts';
import { OutboxRelay, type OutboxRow } from '../src/simulator/outbox.ts';
import { buildLifecycleMessages } from '../src/ws/events.ts';
import { createBackend } from '../src/server.ts';
import { seeded } from '../src/generator.ts';
import { lockKeyForMatch } from '../src/simulator/leader.ts';

async function attachGateway(reader: ReplayReader, bus: InProcessEventBus, watchdogIntervalMs = 0) {
  const gw = new WsGateway({ matchId: 'demo', reader, bus, watchdogIntervalMs });
  await gw.start();
  const srv = createServer();
  srv.on('upgrade', (req, socket, head) => gw.handleUpgrade(req, socket, head));
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const url = `ws://127.0.0.1:${addr.port}/ws?matchId=demo`;
  return {
    gw,
    url,
    async close() {
      await gw.close();
      srv.close();
      srv.closeAllConnections();
    },
  };
}

function collectBalls(ws: WebSocket, targetCount: number) {
  const seqs: number[] = [];
  const d = Promise.withResolvers<number[]>();
  ws.on('error', d.reject);
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'ball') {
      seqs.push(msg.seq);
      if (seqs.length === targetCount) d.resolve(seqs);
    }
  });
  return d.promise;
}

test('two independent API instances share Pub/Sub and support cross-instance gapless reconnect', async (t) => {
  const store = openStore(':memory:');
  const bus = new InProcessEventBus();
  const reader: ReplayReader = {
    getLatestSeq: async () => store.state.seq,
    after: async (_m, seq, through, limit = 128) => store.after(seq, through).slice(0, limit),
  };
  const rng = seeded(101);
  const emit = async () => {
    const res = store.tick(rng);
    await bus.publish({ matchId: 'demo', eventType: 'ball', seq: res.ball.seq, payload: res.payload });
    return res.ball;
  };

  const api1 = await attachGateway(reader, bus);
  const api2 = await attachGateway(reader, bus);
  t.after(async () => {
    await api1.close();
    await api2.close();
    await bus.close();
    store.close();
  });

  // Connect fan to api-1 and receive live balls 1, 2, 3
  const ws1 = new WebSocket(`${api1.url}&since=0`);
  const got1 = collectBalls(ws1, 3);
  await once(ws1, 'open');
  await emit();
  await emit();
  await emit();
  assert.deepEqual(await got1, [1, 2, 3]);
  ws1.close();
  await once(ws1, 'close');

  // Balls 4, 5, 6, 7 occur while client is offline
  for (let i = 0; i < 4; i++) await emit();

  // Client reconnects to api-2 with since=3, while balls 8 and 9 arrive during replay/live handoff!
  const ws2 = new WebSocket(`${api2.url}&since=3`);
  const got2 = collectBalls(ws2, 6);
  await once(ws2, 'open');
  await emit();
  await emit();
  assert.deepEqual(await got2, [4, 5, 6, 7, 8, 9]);
  ws2.close();
  await once(ws2, 'close');
});

test('gateway drops duplicates and gap-fills skipped pub/sub notifications from DB', async (t) => {
  const store = openStore(':memory:');
  const bus = new InProcessEventBus();
  const reader: ReplayReader = {
    getLatestSeq: async () => store.state.seq,
    after: async (_m, seq, through, limit = 128) => store.after(seq, through).slice(0, limit),
  };
  const rng = seeded(202);
  const api = await attachGateway(reader, bus);
  t.after(async () => {
    await api.close();
    await bus.close();
    store.close();
  });

  const ws = new WebSocket(`${api.url}&since=0`);
  const got = collectBalls(ws, 4);
  await once(ws, 'open');
  // Wait briefly for client to complete initial empty replay and enter LIVE
  await new Promise((r) => setTimeout(r, 20));

  const b1 = store.tick(rng);
  const b2 = store.tick(rng);
  const b3 = store.tick(rng); // intentionally NOT published on bus!
  const b4 = store.tick(rng);

  await bus.publish({ matchId: 'demo', eventType: 'ball', seq: 1, payload: b1.payload });
  await bus.publish({ matchId: 'demo', eventType: 'ball', seq: 2, payload: b2.payload });
  await bus.publish({ matchId: 'demo', eventType: 'ball', seq: 2, payload: b2.payload }); // duplicate!
  await bus.publish({ matchId: 'demo', eventType: 'ball', seq: 4, payload: b4.payload }); // gap skips #3!

  assert.deepEqual(await got, [1, 2, 3, 4]);
  const m = api.gw.metrics();
  assert.ok(m.totalDroppedDuplicates >= 1);
  assert.ok(m.totalGapFills >= 1);
  assert.equal(b3.ball.seq, 3);
  ws.close();
  await once(ws, 'close');
});

test('PG polling watchdog recovers deliveries during simulated Redis outage', async (t) => {
  const store = openStore(':memory:');
  const bus = new InProcessEventBus();
  const reader: ReplayReader = {
    getLatestSeq: async () => store.state.seq,
    after: async (_m, seq, through, limit = 128) => store.after(seq, through).slice(0, limit),
  };
  const rng = seeded(303);
  const api = await attachGateway(reader, bus, 0);
  t.after(async () => {
    await api.close();
    await bus.close();
    store.close();
  });

  const ws = new WebSocket(`${api.url}&since=0`);
  const got = collectBalls(ws, 5);
  await once(ws, 'open');
  await new Promise((r) => setTimeout(r, 20));

  // Simulate total Redis Pub/Sub outage: DB commits continue silently.
  bus.setOutage(true);
  for (let i = 0; i < 5; i++) store.tick(rng);

  const recovered = await api.gw.runWatchdog();
  assert.equal(recovered, 5);
  assert.deepEqual(await got, [1, 2, 3, 4, 5]);
  assert.equal(api.gw.metrics().totalWatchdogRecovered, 5);
  bus.setOutage(false);
  ws.close();
  await once(ws, 'close');
});

test('reconnect seamlessly replays across game 1 -> game 2 boundary', async (t) => {
  const store = openStore(':memory:');
  const bus = new InProcessEventBus();
  const reader: ReplayReader = {
    getLatestSeq: async () => store.state.seq,
    after: async (_m, seq, through, limit = 128) => store.after(seq, through).slice(0, limit),
  };
  const rng = seeded(42);
  let game2Seq = 0;
  for (let i = 0; i < 300; i++) {
    const res = store.tick(rng);
    if (res.ball.gameId === 2 && game2Seq === 0) game2Seq = res.ball.seq;
    if (game2Seq > 0 && res.ball.seq >= game2Seq + 4) break;
  }
  assert.ok(game2Seq > 100);
  const startCursor = game2Seq - 5;
  const endSeq = store.state.seq;

  const api = await attachGateway(reader, bus);
  t.after(async () => {
    await api.close();
    await bus.close();
    store.close();
  });

  const ws = new WebSocket(`${api.url}&since=${startCursor}`);
  const got = collectBalls(ws, endSeq - startCursor);
  await once(ws, 'open');
  assert.deepEqual(
    await got,
    Array.from({ length: endSeq - startCursor }, (_, i) => startCursor + i + 1),
  );
  ws.close();
  await once(ws, 'close');
});

test('OutboxRelay drains unpublished events after bus recovers', async () => {
  const bus = new InProcessEventBus();
  const received: number[] = [];
  await bus.subscribe('demo', (msg) => {
    if (msg.seq !== null) received.push(msg.seq);
  });

  const rows: OutboxRow[] = [
    { id: 1, matchId: 'demo', seq: 10, eventType: 'ball', payload: '{"type":"ball","seq":10}' },
    { id: 2, matchId: 'demo', seq: 11, eventType: 'ball', payload: '{"type":"ball","seq":11}' },
  ];
  const published = new Set<number>();
  const relay = new OutboxRelay(
    {
      fetchUnpublished: async () => rows.filter((r) => !published.has(r.id)),
      markPublished: async (ids) => ids.forEach((id) => published.add(id)),
    },
    bus,
    'demo',
  );

  bus.setOutage(true);
  assert.equal(await relay.flush(), 0);
  assert.deepEqual(received, []);

  bus.setOutage(false);
  assert.equal(await relay.flush(), 2);
  assert.deepEqual(received, [10, 11]);
  assert.equal(await relay.flush(), 0);
  await bus.close();
});

test('lifecycle event builder, presence tracker, advisory lock key, and health/ready endpoint', async (t) => {
  const store = openStore(':memory:');
  const b1 = store.tick(seeded(7)).ball;
  const msgs = buildLifecycleMessages('demo', b1, null);
  assert.ok(msgs.some((m) => m.eventType === 'predictionLocked'));
  assert.ok(lockKeyForMatch('demo') !== lockKeyForMatch('other'));
  store.close();

  const presence = new InProcessPresenceTracker(50);
  await presence.report('demo', 'api-1', 12);
  await presence.report('demo', 'api-2', 8);
  assert.equal(await presence.getActiveCount('demo'), 20);
  assert.equal(await presence.getActiveInstanceCount('demo'), 2);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(await presence.getActiveCount('demo'), 0);

  const bus = new InProcessEventBus();
  const app = createBackend(':memory:', { bus, watchdogIntervalMs: 0 });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;

  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { status: 'ok' });
  const readyOk = await (await fetch(`${base}/api/health/ready`)).json();
  assert.equal(readyOk.status, 'ready');
  bus.setOutage(true);
  const readyDegraded = await (await fetch(`${base}/api/health/ready`)).json();
  assert.equal(readyDegraded.status, 'degraded');
  assert.equal(readyDegraded.bus, 'degraded_pg_watchdog');
});

test('50 concurrent WebSocket clients receive 5 ordered deliveries under 1000ms locally', async (t) => {
  const app = createBackend(':memory:', { watchdogIntervalMs: 0 });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());
  const addr = app.server.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws?matchId=demo`;

  const clientCount = 50;
  const rounds = 5;
  const latencies: number[] = [];
  const sockets: WebSocket[] = [];
  const opens: Promise<unknown>[] = [];
  const waits = Array.from({ length: clientCount }, () => {
    const ws = new WebSocket(wsUrl);
    sockets.push(ws);
    const got: number[] = [];
    const done = Promise.withResolvers<void>();
    ws.on('error', done.reject);
    ws.on('message', (raw) => {
      const b = JSON.parse(raw.toString());
      if (b.type !== 'ball') return;
      latencies.push(Date.now() - b.timestamp);
      got.push(b.seq);
      if (got.length === rounds) {
        assert.deepEqual(got, [1, 2, 3, 4, 5]);
        done.resolve();
      }
    });
    opens.push(once(ws, 'open'));
    return done.promise;
  });

  // Deterministically wait until all 50 sockets have opened and entered LIVE mode.
  await Promise.all(opens);
  for (let i = 0; i < 100; i++) {
    if (app.gateway.connectedCount() === clientCount && app.gateway.replayingCount() === 0) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(app.gateway.connectedCount(), clientCount);
  assert.equal(app.gateway.replayingCount(), 0);

  for (let i = 0; i < rounds; i++) app.tick();
  await Promise.all(waits);

  for (const ws of sockets) ws.close();
  latencies.sort((a, b) => a - b);
  assert.equal(latencies.length, clientCount * rounds);
  assert.ok(latencies.at(-1)! < 1000, `Expected max latency < 1000ms, got ${latencies.at(-1)}ms`);
});
