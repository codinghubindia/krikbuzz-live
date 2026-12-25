import { once } from 'node:events';
import WebSocket from 'ws';

function getArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

function getNumArg(name: string, fallback: number): number {
  const val = Number(getArg(name, String(fallback)));
  return Number.isInteger(val) && val > 0 ? val : fallback;
}

const baseUrl = getArg('url', 'http://127.0.0.1').replace(/\/$/, '');
const wsClients = getNumArg('ws', 60);
const httpWorkers = getNumArg('http', 10);
const durationSec = getNumArg('duration', 15);

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length * p) / 100) - 1)];
}

async function main() {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws?matchId=demo';
  const wsLatencies: number[] = [];
  const httpLatencies: number[] = [];
  let httpOk = 0;
  let httpErr = 0;
  let wsDup = 0;
  let wsGap = 0;
  let wsBalls = 0;

  const sockets: WebSocket[] = [];
  const lastSeq = new Array<number>(wsClients).fill(0);

  console.log(
    `Mixed load test: ${wsClients} WS fans + ${httpWorkers} HTTP workers for ${durationSec}s against ${baseUrl}`,
  );

  for (let i = 0; i < wsClients; i++) {
    const ws = new WebSocket(wsUrl);
    sockets.push(ws);
    ws.on('message', (raw) => {
      try {
        const b = JSON.parse(raw.toString()) as { type?: string; seq?: number; timestamp?: number };
        if (b.type !== 'ball' || typeof b.seq !== 'number') return;
        if (lastSeq[i] > 0) {
          if (b.seq <= lastSeq[i]) {
            wsDup++;
            return;
          }
          if (b.seq > lastSeq[i] + 1) wsGap += b.seq - lastSeq[i] - 1;
        }
        lastSeq[i] = b.seq;
        wsBalls++;
        if (typeof b.timestamp === 'number') {
          const d = Date.now() - b.timestamp;
          if (d >= 0) wsLatencies.push(d);
        }
      } catch {
        // Ignore non-JSON frames.
      }
    });
  }
  await Promise.all(sockets.map((s) => once(s, 'open')));

  const stopAt = Date.now() + durationSec * 1000;
  const endpoints = [
    '/api/health',
    '/api/matches/demo',
    '/api/matches/demo/leaderboard',
    '/api/matches/demo/commentary',
  ];

  const workers = Array.from({ length: httpWorkers }, async (_, w) => {
    let i = w;
    while (Date.now() < stopAt) {
      const ep = endpoints[i++ % endpoints.length];
      const t0 = Date.now();
      try {
        const res = await fetch(baseUrl + ep);
        await res.arrayBuffer();
        httpLatencies.push(Date.now() - t0);
        if (res.ok) httpOk++;
        else httpErr++;
      } catch {
        httpErr++;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  });

  await Promise.all(workers);
  for (const s of sockets) s.terminate();

  wsLatencies.sort((a, b) => a - b);
  httpLatencies.sort((a, b) => a - b);

  console.log({
    durationSec,
    wsClients,
    wsBallsDelivered: wsBalls,
    wsDuplicates: wsDup,
    wsGaps: wsGap,
    wsP50Ms: pct(wsLatencies, 50),
    wsP95Ms: pct(wsLatencies, 95),
    wsMaxMs: wsLatencies.at(-1) ?? 0,
    httpWorkers,
    httpOk,
    httpErr,
    httpRps: Number((httpOk / durationSec).toFixed(1)),
    httpP50Ms: pct(httpLatencies, 50),
    httpP95Ms: pct(httpLatencies, 95),
    httpMaxMs: httpLatencies.at(-1) ?? 0,
  });

  if (wsDup > 0 || wsGap > 0 || (wsLatencies.at(-1) ?? 0) >= 1000) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('load-mixed failed:', err);
  process.exit(1);
});
