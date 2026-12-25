import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { createBackend } from '../src/server.ts';
import { openStore } from '../src/store.ts';
import { seeded } from '../src/generator.ts';

test('checkpoint and exact delivery log survive close/reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'krikbuzz-'));
  const file = join(dir, 'test.sqlite');
  const first = openStore(file);
  const rng = seeded(100);
  for (let i = 0; i < 400; i++) first.tick(rng);
  const snapshot = first.state;
  const records = first.after(395, 400);
  first.close();
  const second = openStore(file);
  try {
    assert.deepEqual(second.state, snapshot);
    assert.deepEqual(second.after(395, 400), records);
    assert.equal(second.tick(rng).ball.seq, 401);
  } finally {
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'HTTP after cursor, concurrent WebSocket replay, reconnect and live handoff',
  { timeout: 15000 },
  async (t) => {
    const app = createBackend(':memory:');
    t.after(() => app.close());
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const host = '127.0.0.1:' + address.port;
    const get = (path: string) => fetch('http://' + host + '/api/' + path);
    assert.deepEqual(await (await get('health')).json(), { status: 'ok' });
    assert.equal((await get('matches/other/balls')).status, 404);
    assert.equal((await get('matches/demo/balls?since=-1')).status, 400);
    const balls = Array.from({ length: 400 }, () => app.tick());
    const path = 'matches/demo/balls?since=';
    assert.deepEqual(await (await get(path + 2)).json(), { balls: balls.slice(2) });
    assert.deepEqual(await (await get(path + 400)).json(), { balls: [] });
    assert.equal((await (await get('matches')).json()).matches[0].seq, 400);
    async function receive(since: number, until: number) {
      const ws = new WebSocket('ws://' + host + '/ws?matchId=demo&since=' + since);
      const got: number[] = [];
      const received = Promise.withResolvers<void>();
      ws.on('error', received.reject);
      ws.on('message', (raw) => {
        const b = JSON.parse(raw.toString());
        got.push(b.seq);
        if (b.seq === until) received.resolve();
      });
      await once(ws, 'open');
      app.tick();
      await received.promise;
      const live = once(ws, 'message');
      app.tick();
      await live;
      assert.deepEqual(
        got,
        Array.from({ length: until + 1 - since }, (_, i) => since + i + 1),
      );
      ws.close();
      await once(ws, 'close');
    }
    await receive(3, 401);
    for (let i = 0; i < 6; i++) app.tick();
    await receive(402, 409);
  },
);
