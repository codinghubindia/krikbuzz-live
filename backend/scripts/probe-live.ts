import { writeFileSync } from 'node:fs';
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
const clientCount = getNumArg('clients', 60);
const rounds = getNumArg('rounds', 5);
const storm = process.argv.includes('--storm');
const csvPath = getArg('csv', '');
const timeoutMs = getNumArg('timeout-ms', Math.max(45_000, rounds * 6_500 + 20_000));
const printAll = process.argv.includes('--print-all') || clientCount <= 60;

interface ClientStat {
  id: number;
  lastSeq: number;
  received: number;
  duplicates: number;
  gaps: number;
  liveLatencies: number[];
  replayedCount: number;
  reconnected: boolean;
  errors: number;
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length * p) / 100) - 1)];
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function summarizeLat(arr: number[]) {
  const s = [...arr].sort((a, b) => a - b);
  return {
    min: s[0] ?? 0,
    avg: Number(avg(s).toFixed(1)),
    p50: pct(s, 50),
    p95: pct(s, 95),
    p99: pct(s, 99),
    max: s.at(-1) ?? 0,
  };
}

async function main() {
  const wsBase = baseUrl.replace(/^http/, 'ws') + '/ws?matchId=demo';
  const stats: ClientStat[] = Array.from({ length: clientCount }, (_, id) => ({
    id,
    lastSeq: 0,
    received: 0,
    duplicates: 0,
    gaps: 0,
    liveLatencies: [],
    replayedCount: 0,
    reconnected: false,
    errors: 0,
  }));

  const perBall = new Map<number, number[]>();
  const sockets: WebSocket[] = new Array(clientCount);
  const stormDropped = new Set<number>();
  let stormOfflineThroughSeq = 0;
  let stormTriggered = false;
  let stormReconnected = false;
  let startSeq: number | null = null;
  let targetEndSeq: number | null = null;
  let clockOffsetMs = 0; // serverMs - localMs (compensates for Windows vs Azure NTP drift)
  let completedClients = 0;

  const done = Promise.withResolvers<void>();
  const deadline = setTimeout(() => {
    done.reject(
      Error(
        `Timed out after ${timeoutMs}ms (completed ${completedClients}/${clientCount}, start=${startSeq}, target=${targetEndSeq})`,
      ),
    );
  }, timeoutMs);

  function attach(ws: WebSocket, idx: number, isReconnect: boolean) {
    const st = stats[idx];
    ws.on('error', () => {
      st.errors++;
    });
    ws.on('message', (raw) => {
      let b: { type?: string; seq?: number; timestamp?: number };
      try {
        b = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (b.type !== 'ball' || typeof b.seq !== 'number') return;
      if (startSeq === null || targetEndSeq === null) return;
      if (b.seq <= startSeq || b.seq > targetEndSeq) return;

      // Deduplication & strict ordering check
      if (st.lastSeq > 0) {
        if (b.seq <= st.lastSeq) {
          st.duplicates++;
          return;
        }
        if (b.seq > st.lastSeq + 1) {
          st.gaps += b.seq - st.lastSeq - 1;
        }
      } else if (b.seq > startSeq + 1) {
        st.gaps += b.seq - (startSeq + 1);
      }

      st.lastSeq = b.seq;
      st.received++;

      const isReplayedBall = isReconnect && b.seq <= stormOfflineThroughSeq;
      if (isReplayedBall) {
        st.replayedCount++;
      } else if (typeof b.timestamp === 'number') {
        const delta = Math.round(Date.now() + clockOffsetMs - b.timestamp);
        if (delta >= 0) {
          st.liveLatencies.push(delta);
          const list = perBall.get(b.seq) ?? [];
          list.push(delta);
          perBall.set(b.seq, list);
        }
      }

      // Trigger reconnect storm once client 0 receives half the rounds
      if (storm && !stormTriggered && idx === Math.floor(clientCount / 2) && b.seq >= startSeq + Math.max(1, Math.floor(rounds / 2))) {
        stormTriggered = true;
        const dropCount = Math.floor(clientCount / 2);
        const dropSeq = b.seq;
        for (let i = 0; i < dropCount; i++) {
          stormDropped.add(i);
          sockets[i]?.terminate();
        }
        console.log(
          `[storm] Dropped ${dropCount} clients at seq=${dropSeq}; waiting 2 balls before reconnecting with ?since=<lastSeq>...`,
        );
        // Wait until an active client sees dropSeq + 2, then reconnect everyone simultaneously.
        const poll = setInterval(() => {
          const sampleSeq = stats[dropCount].lastSeq;
          if (sampleSeq >= dropSeq + 2 || sampleSeq >= targetEndSeq!) {
            clearInterval(poll);
            stormOfflineThroughSeq = sampleSeq;
            stormReconnected = true;
            const reopen: Promise<unknown>[] = [];
            for (const i of stormDropped) {
              const since = stats[i].lastSeq || startSeq!;
              stats[i].reconnected = true;
              const nws = new WebSocket(`${wsBase}&since=${since}`);
              sockets[i] = nws;
              attach(nws, i, true);
              reopen.push(once(nws, 'open'));
            }
            Promise.all(reopen)
              .then(() => {
                console.log(`[storm] Reconnected ${stormDropped.size} clients at live seq=${sampleSeq}.`);
              })
              .catch((err) => done.reject(err));
          }
        }, 120);
        poll.unref();
      }

      if (b.seq === targetEndSeq) {
        completedClients++;
        if (completedClients === clientCount) done.resolve();
      }
    });
  }

  try {
    // Snapshot startSeq and estimate HTTP server clock offset BEFORE opening sockets
    // so early clients never discard the first ball during a slow cross-region handshake.
    const t0 = Date.now();
    const snapRes = await fetch(`${baseUrl}/api/matches/demo`);
    const t1 = Date.now();
    const snap = (await snapRes.json()) as { seq: number };
    const dateHdr = snapRes.headers.get('date');
    if (dateHdr) {
      const serverMs = Date.parse(dateHdr);
      if (Number.isFinite(serverMs)) {
        // HTTP Date has 1s granularity (+500ms expected midpoint).
        clockOffsetMs = serverMs + 500 - (t0 + t1) / 2;
      }
    }
    startSeq = snap.seq;
    targetEndSeq = startSeq + rounds;
    console.log(
      `Snapshot seq=${startSeq}, est. clockOffset=${Math.round(clockOffsetMs)}ms. Measuring seq ${startSeq + 1}..${targetEndSeq}...`,
    );

    console.log(
      `Connecting ${clientCount} WebSocket clients to ${wsBase}&since=${startSeq} (rounds=${rounds}, storm=${storm})...`,
    );
    const connectStart = Date.now();
    for (let offset = 0; offset < clientCount; offset += 100) {
      const end = Math.min(clientCount, offset + 100);
      const batch: Promise<unknown>[] = [];
      for (let i = offset; i < end; i++) {
        const ws = new WebSocket(`${wsBase}&since=${startSeq}`);
        sockets[i] = ws;
        attach(ws, i, false);
        batch.push(once(ws, 'open'));
      }
      await Promise.all(batch);
    }
    console.log(`All ${clientCount} clients connected in ${Date.now() - connectStart}ms.`);

    await done.promise;

    // Build per-client summaries
    const rows = stats.map((st) => {
      const lat = summarizeLat(st.liveLatencies);
      const pass =
        st.received === rounds &&
        st.duplicates === 0 &&
        st.gaps === 0 &&
        st.errors === 0 &&
        lat.max < 1000;
      return {
        client: st.id,
        recv: st.received,
        replayed: st.replayedCount,
        dup: st.duplicates,
        gap: st.gaps,
        err: st.errors,
        reconn: st.reconnected ? 'yes' : 'no',
        minMs: lat.min,
        avgMs: lat.avg,
        p95Ms: lat.p95,
        maxMs: lat.max,
        status: pass ? 'PASS' : 'FAIL',
      };
    });

    const displayRows = printAll
      ? rows
      : [...rows].sort((a, b) => b.maxMs - a.maxMs).slice(0, 15);

    console.log(
      printAll
        ? '\n--- Per-Client Latency Report (all clients) ---'
        : '\n--- Slowest 15 Clients (use --print-all for full table) ---',
    );
    console.log(
      'ID   | RECV | RPLY | DUP | GAP | MIN(ms) | AVG(ms) | P95(ms) | MAX(ms) | STATUS',
    );
    for (const r of displayRows) {
      console.log(
        `${String(r.client).padStart(4)} | ${String(r.recv).padStart(4)} | ${String(r.replayed).padStart(4)} | ${String(r.dup).padStart(3)} | ${String(r.gap).padStart(3)} | ${String(r.minMs).padStart(7)} | ${r.avgMs.toFixed(1).padStart(7)} | ${String(r.p95Ms).padStart(7)} | ${String(r.maxMs).padStart(7)} | ${r.status}`,
      );
    }

    console.log('\n--- Per-Ball Delivery Breakdown (live deliveries only) ---');
    console.log('SEQ    | SAMPLES | AVG(ms) | P95(ms) | MAX(ms)');
    for (const seq of [...perBall.keys()].sort((a, b) => a - b)) {
      const l = summarizeLat(perBall.get(seq)!);
      console.log(
        `${String(seq).padStart(6)} | ${String(perBall.get(seq)!.length).padStart(7)} | ${l.avg.toFixed(1).padStart(7)} | ${String(l.p95).padStart(7)} | ${String(l.max).padStart(7)}`,
      );
    }

    const allLive = stats.flatMap((s) => s.liveLatencies);
    const agg = summarizeLat(allLive);
    const totalRecv = stats.reduce((a, b) => a + b.received, 0);
    const totalDup = stats.reduce((a, b) => a + b.duplicates, 0);
    const totalGap = stats.reduce((a, b) => a + b.gaps, 0);
    const passed = rows.filter((r) => r.status === 'PASS').length;

    console.log('\n--- Aggregate Summary ---');
    console.log({
      url: baseUrl,
      clients: clientCount,
      rounds,
      stormTriggered: storm ? stormReconnected : false,
      expectedTotal: clientCount * rounds,
      totalReceived: totalRecv,
      totalDuplicates: totalDup,
      totalGaps: totalGap,
      passedClients: `${passed}/${clientCount}`,
      liveSamples: allLive.length,
      minMs: agg.min,
      avgMs: agg.avg,
      p50Ms: agg.p50,
      p95Ms: agg.p95,
      p99Ms: agg.p99,
      maxMs: agg.max,
    });

    if (csvPath) {
      const header = 'client,recv,replayed,dup,gap,err,reconn,minMs,avgMs,p95Ms,maxMs,status\n';
      const body = rows
        .map(
          (r) =>
            `${r.client},${r.recv},${r.replayed},${r.dup},${r.gap},${r.err},${r.reconn},${r.minMs},${r.avgMs},${r.p95Ms},${r.maxMs},${r.status}`,
        )
        .join('\n');
      writeFileSync(csvPath, header + body + '\n', 'utf8');
      console.log(`CSV saved to ${csvPath}`);
    }

    if (passed !== clientCount || totalDup > 0 || totalGap > 0) {
      process.exitCode = 1;
    }
  } finally {
    clearTimeout(deadline);
    for (const s of sockets) s?.terminate();
  }
}

main().catch((err) => {
  console.error('probe-live failed:', err);
  process.exit(1);
});
