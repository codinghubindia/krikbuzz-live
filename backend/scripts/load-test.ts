import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { WebSocket } from 'ws';
import { createBackend } from '../src/server.ts';

function parseArg(name: string, fallback: number): number {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const val = Number(process.argv[idx + 1]);
  return Number.isInteger(val) && val > 0 ? val : fallback;
}

const clients = parseArg('clients', 50);
const rounds = parseArg('rounds', 5);
const reconnectStorm = process.argv.includes('--reconnect-storm');

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length * p) / 100) - 1)];
}

async function runTier(clientCount: number, ballRounds: number, withStorm: boolean) {
  const app = createBackend(':memory:', { watchdogIntervalMs: 0 });
  await app.ready;
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const addr = app.server.address();
  if (!addr || typeof addr !== 'object') throw Error('Failed to bind server');
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws?matchId=demo`;

  const startedAt = performance.now();
  const latencies: number[] = [];
  let duplicates = 0;
  let gaps = 0;
  const sockets: WebSocket[] = [];
  const lastSeq = new Array<number>(clientCount).fill(0);
  const receivedCount = new Array<number>(clientCount).fill(0);
  const expectedFinalSeq = ballRounds;
  let finished = 0;
  const allDone = Promise.withResolvers<void>();

  function attachListeners(ws: WebSocket, idx: number) {
    ws.on('error', () => {
      // Errors counted if missing seqs prevent completion.
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number; timestamp?: number };
      if (msg.type !== 'ball' || typeof msg.seq !== 'number') return;

      if (msg.seq <= lastSeq[idx]) {
        duplicates++;
        return;
      }
      if (lastSeq[idx] > 0 && msg.seq > lastSeq[idx] + 1) {
        gaps += msg.seq - lastSeq[idx] - 1;
      }
      lastSeq[idx] = msg.seq;
      receivedCount[idx]++;
      if (msg.timestamp) {
        const delta = Date.now() - msg.timestamp;
        if (delta >= 0) latencies.push(delta);
      }
      if (msg.seq === expectedFinalSeq) {
        finished++;
        if (finished === clientCount) allDone.resolve();
      }
    });
  }

  try {
    // Open sockets in chunks of 100 to avoid transient OS listen-backlog spikes.
    for (let start = 0; start < clientCount; start += 100) {
      const end = Math.min(clientCount, start + 100);
      const batchOpens: Promise<unknown>[] = [];
      for (let i = start; i < end; i++) {
        const ws = new WebSocket(`${wsUrl}&since=0`);
        sockets.push(ws);
        attachListeners(ws, i);
        batchOpens.push(once(ws, 'open'));
      }
      await Promise.all(batchOpens);
    }

    // Deterministically wait for all sockets to enter LIVE state.
    for (let i = 0; i < 200; i++) {
      if (app.gateway.connectedCount() === clientCount && app.gateway.replayingCount() === 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const stormPoint = Math.max(1, Math.floor(ballRounds / 2));
    const reconnected: WebSocket[] = [];

    for (let r = 1; r <= ballRounds; r++) {
      if (withStorm && r === stormPoint + 1) {
        // Drop first half of connected clients simultaneously!
        const dropCount = Math.floor(clientCount / 2);
        const dropCloses: Promise<unknown>[] = [];
        for (let i = 0; i < dropCount; i++) {
          const s = sockets[i];
          dropCloses.push(once(s, 'close').catch(() => {}));
          s.terminate();
        }
        await Promise.all(dropCloses);

        // Emit one ball while half the crowd is offline
        app.tick();
        r++;

        // Reconnect storm: all dropped clients reconnect simultaneously with their last applied seq!
        const reopenBatch: Promise<unknown>[] = [];
        for (let i = 0; i < dropCount; i++) {
          const ws = new WebSocket(`${wsUrl}&since=${lastSeq[i]}`);
          sockets[i] = ws;
          reconnected.push(ws);
          attachListeners(ws, i);
          reopenBatch.push(once(ws, 'open'));
        }
        await Promise.all(reopenBatch);
        if (r > ballRounds) break;
      }

      app.tick();
      await new Promise((res) => setTimeout(res, 25));
    }

    await Promise.race([
      allDone.promise,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(Error(`Timed out: only ${finished}/${clientCount} clients reached seq ${expectedFinalSeq}`)),
          15_000,
        ),
      ),
    ]);

    latencies.sort((a, b) => a - b);
    const avg = latencies.length
      ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2))
      : 0;
    const mem = process.memoryUsage();
    const report = {
      clients: clientCount,
      rounds: ballRounds,
      reconnectStorm: withStorm,
      reconnectedCount: reconnected.length,
      totalMessages: latencies.length,
      expectedMessages: clientCount * ballRounds,
      duplicates,
      gaps,
      avgMs: avg,
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
      maxMs: latencies.at(-1) ?? 0,
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      durationMs: Math.round(performance.now() - startedAt),
      note: 'Localhost loopback (in-memory SQLite + InProcessEventBus); NOT public internet latency.',
    };
    console.log(JSON.stringify(report));
    if (duplicates !== 0 || gaps !== 0) {
      throw Error(`Correctness violation: duplicates=${duplicates}, gaps=${gaps}`);
    }
  } finally {
    for (const ws of sockets) ws.terminate();
    app.close();
  }
}

runTier(clients, rounds, reconnectStorm).catch((err) => {
  console.error(err);
  process.exit(1);
});
