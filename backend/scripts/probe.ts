import WebSocket from 'ws';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const base = process.argv[2] ?? 'http://127.0.0.1:3000';
const count = 50;
const rounds = 5;
const sockets: WebSocket[] = [];
const timing: number[] = [];
const deadline = setTimeout(() => {
  console.error('Timed out waiting for fans or deliveries');
  process.exit(1);
}, 35000);
let start: number | null = null;
const last = Array<number>(count).fill(0);
let finished = 0;
const done = Promise.withResolvers<void>();
try {
  const online = Array.from({ length: count }, (_, i) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?matchId=demo');
    sockets.push(ws);
    ws.on('error', (err) => done.reject(err));
    ws.on('message', (raw) => {
      const b = JSON.parse(raw.toString());
      if (start === null || b.type !== 'ball' || b.seq <= start || b.seq > start + rounds) return;
      const expected = (last[i] || start) + 1;
      if (b.seq !== expected) {
        done.reject(Error('Client ' + i + ' expected ' + expected + ', received ' + b.seq));
        return;
      }
      timing.push(Date.now() - b.timestamp);
      last[i] = b.seq;
      if (b.seq === start + rounds && ++finished === count) done.resolve();
    });
    return once(ws, 'open');
  });
  await Promise.race([Promise.all(online), done.promise]);
  // Measure only events generated once all clients are listening.
  const { seq } = await (await fetch(base + '/api/matches/demo')).json();
  start = seq;
  await done.promise;
  timing.sort((a, b) => a - b);
  console.log({
    clients: count,
    rounds,
    received: timing.length,
    first: seq + 1,
    last: seq + rounds,
    p95Ms: timing[Math.ceil(timing.length * 0.95) - 1],
    maxMs: timing.at(-1),
  });
  assert.equal(timing.length, count * rounds);
  assert.ok(
    timing[0] >= 0 && timing.at(-1)! < 1000,
    'Latency out of range. Check clock sync on remote hosts.',
  );
} finally {
  clearTimeout(deadline);
  for (const ws of sockets) ws.terminate();
}
