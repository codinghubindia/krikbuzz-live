import { WebSocket, WebSocketServer } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { BusMessage, EventBus } from '../redis/bus.ts';

type ClientMode = 'REPLAYING' | 'CATCHING_UP' | 'LIVE';

interface ClientState {
  ws: WebSocket;
  matchId: string;
  mode: ClientMode;
  lastSentSeq: number;
  awaitingPong: boolean;
  /** Buffered live ball messages keyed by seq while REPLAYING or CATCHING_UP. */
  ballBuffer: Map<number, string>;
  /** Buffered non-ball events (commentary, chat, wicket, etc.) while catching up. */
  sideBuffer: string[];
  pumpRunning: boolean;
}

export interface ReplayReader {
  getLatestSeq(matchId: string): Promise<number>;
  after(matchId: string, seq: number, through: number, limit?: number): Promise<string[]>;
}

export interface WsGatewayOptions {
  matchId: string;
  reader: ReplayReader;
  bus: EventBus;
  maxBufferedBytes?: number;
  maxPayloadBytes?: number;
  heartbeatIntervalMs?: number;
  watchdogIntervalMs?: number;
  onViewerChange?: (count: number) => void;
  onViewerActivity?: () => void;
}

function parseSinceCursor(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return null;
  return Number(raw);
}

/**
 * Production WebSocket Gateway implementing:
 * - Standard native ws protocol (/ws?matchId=demo&since=<seq>)
 * - 3-state per-socket machine: REPLAYING -> CATCHING_UP -> LIVE
 *   (safe under async PostgreSQL reads + Redis Pub/Sub across multiple API instances!)
 * - Strict ascending seq ordering + duplicate suppression + automatic gap-fill
 * - Bounded bufferedAmount backpressure (terminates slow consumers cleanly)
 * - Heartbeat ping/pong dead-connection cleanup
 * - PG polling watchdog recovering live deliveries even if Redis Pub/Sub drops
 */
export class WsGateway {
  private readonly matchId: string;
  private readonly reader: ReplayReader;
  private readonly bus: EventBus;
  private readonly maxBufferedBytes: number;
  private readonly onViewerChange?: (count: number) => void;
  private readonly onViewerActivity?: () => void;

  private readonly wss: WebSocketServer;
  private readonly clients = new Map<WebSocket, ClientState>();
  private unsubscribeBus: (() => Promise<void>) | null = null;
  private heartbeatTimer: NodeJS.Timeout;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private highestKnownSeq = 0;
  private watchdogRunning = false;
  private closed = false;

  // Operational metrics
  private totalSent = 0;
  private totalDroppedDuplicates = 0;
  private totalGapFills = 0;
  private totalSlowDisconnects = 0;
  private totalWatchdogRecovered = 0;
  private lastEventAtMs: number | null = null;

  constructor(options: WsGatewayOptions) {
    this.matchId = options.matchId;
    this.reader = options.reader;
    this.bus = options.bus;
    this.maxBufferedBytes = options.maxBufferedBytes ?? 1024 * 1024;
    this.onViewerChange = options.onViewerChange;
    this.onViewerActivity = options.onViewerActivity;

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? 4096,
      perMessageDeflate: false, // Disabled intentionally to keep high fan-out CPU flat.
    });

    const heartbeatMs = options.heartbeatIntervalMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => this.runHeartbeat(), heartbeatMs);
    this.heartbeatTimer.unref();

    const watchdogMs = options.watchdogIntervalMs ?? 1_500;
    if (watchdogMs > 0) {
      this.watchdogTimer = setInterval(() => void this.runWatchdog(), watchdogMs);
      this.watchdogTimer.unref();
    }
  }

  async start(): Promise<void> {
    this.highestKnownSeq = await this.reader.getLatestSeq(this.matchId);
    this.unsubscribeBus = await this.bus.subscribe(this.matchId, (msg) => this.onBusMessage(msg));
  }

  connectedCount(): number {
    return this.clients.size;
  }

  replayingCount(): number {
    let n = 0;
    for (const c of this.clients.values()) {
      if (c.mode !== 'LIVE') n++;
    }
    return n;
  }

  metrics() {
    return {
      connectedClients: this.clients.size,
      replayingClients: this.replayingCount(),
      highestKnownSeq: this.highestKnownSeq,
      totalSent: this.totalSent,
      totalDroppedDuplicates: this.totalDroppedDuplicates,
      totalGapFills: this.totalGapFills,
      totalSlowDisconnects: this.totalSlowDisconnects,
      totalWatchdogRecovered: this.totalWatchdogRecovered,
      busHealthy: this.bus.isHealthy(),
      lastEventAtMs: this.lastEventAtMs,
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (this.closed) {
      socket.destroy();
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== this.matchId) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }

    const rawSince = url.searchParams.get('since');
    const preCheck = parseSinceCursor(rawSince, 0);
    if (preCheck === null) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.onConnection(ws, rawSince);
    });
  }

  private async onConnection(ws: WebSocket, rawSince: string | null) {
    const startSeq =
      rawSince === null ? await this.reader.getLatestSeq(this.matchId) : parseSinceCursor(rawSince, 0)!;
    if (ws.readyState !== WebSocket.OPEN) return;

    this.highestKnownSeq = Math.max(this.highestKnownSeq, startSeq);

    const state: ClientState = {
      ws,
      matchId: this.matchId,
      mode: 'REPLAYING',
      lastSentSeq: startSeq,
      awaitingPong: false,
      ballBuffer: new Map(),
      sideBuffer: [],
      pumpRunning: false,
    };

    // Register IMMEDIATELY before any async DB replay read so no live bus event is missed.
    this.clients.set(ws, state);
    this.onViewerActivity?.();
    this.onViewerChange?.(this.clients.size);

    ws.on('error', () => ws.terminate());
    ws.on('pong', () => {
      state.awaitingPong = false;
    });
    ws.once('close', () => {
      this.clients.delete(ws);
      this.onViewerChange?.(this.clients.size);
    });

    this.schedulePump(state);
  }

  private onBusMessage(msg: BusMessage) {
    if (msg.eventType === 'ball' && msg.seq !== null) {
      if (msg.seq > this.highestKnownSeq) this.highestKnownSeq = msg.seq;
      this.lastEventAtMs = Date.now();
      this.deliverBallToAll(msg.seq, msg.payload);
      return;
    }

    // Additive non-ball events (commentary, chat, wicket, predictionLocked, etc.)
    for (const client of this.clients.values()) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.mode !== 'LIVE') {
        if (client.sideBuffer.length < 256) client.sideBuffer.push(msg.payload);
        continue;
      }
      this.safeSend(client, msg.payload);
    }
  }

  private deliverBallToAll(seq: number, payload: string) {
    for (const client of this.clients.values()) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;

      if (client.mode !== 'LIVE') {
        // Deduplicate & buffer live balls arriving during replay/catch-up.
        if (seq > client.lastSentSeq && !client.ballBuffer.has(seq)) {
          if (client.ballBuffer.size >= 2048) {
            // Unbounded buffer protection: drop oldest? No — trigger gap-fill from DB instead!
            client.ballBuffer.clear();
          }
          client.ballBuffer.set(seq, payload);
        } else if (seq <= client.lastSentSeq) {
          this.totalDroppedDuplicates++;
        }
        continue;
      }

      // LIVE mode strict ordering checks:
      if (seq <= client.lastSentSeq) {
        this.totalDroppedDuplicates++;
        continue;
      }
      if (seq > client.lastSentSeq + 1) {
        // Gap detected (e.g., missed pub/sub notification) -> transition back to CATCHING_UP!
        this.totalGapFills++;
        client.mode = 'CATCHING_UP';
        client.ballBuffer.set(seq, payload);
        this.schedulePump(client);
        continue;
      }

      if (this.safeSend(client, payload)) {
        client.lastSentSeq = seq;
      }
    }
  }

  private safeSend(client: ClientState, payload: string): boolean {
    if (client.ws.readyState !== WebSocket.OPEN) return false;
    if (client.ws.bufferedAmount > this.maxBufferedBytes) {
      this.totalSlowDisconnects++;
      client.ws.terminate();
      return false;
    }
    client.ws.send(payload);
    this.totalSent++;
    return true;
  }

  private schedulePump(client: ClientState) {
    if (client.pumpRunning || client.ws.readyState !== WebSocket.OPEN) return;
    client.pumpRunning = true;
    void this.pumpReplay(client);
  }

  private async pumpReplay(client: ClientState) {
    try {
      while (client.ws.readyState === WebSocket.OPEN && client.mode !== 'LIVE') {
        if (client.ws.bufferedAmount > this.maxBufferedBytes) {
          await new Promise<void>((r) => setTimeout(r, 20).unref());
          continue;
        }

        // 1. Drain any contiguous buffered live balls starting exactly at lastSentSeq + 1.
        let flushedAny = false;
        while (client.ballBuffer.has(client.lastSentSeq + 1)) {
          const nextSeq = client.lastSentSeq + 1;
          const payload = client.ballBuffer.get(nextSeq)!;
          client.ballBuffer.delete(nextSeq);
          if (!this.safeSend(client, payload)) return;
          client.lastSentSeq = nextSeq;
          flushedAny = true;
        }

        // Clean any stale duplicates from buffer.
        for (const seq of client.ballBuffer.keys()) {
          if (seq <= client.lastSentSeq) {
            client.ballBuffer.delete(seq);
            this.totalDroppedDuplicates++;
          }
        }

        // 2. Check authoritative store high-water mark (either latest DB seq or smallest buffered gap).
        const latestDbSeq = await this.reader.getLatestSeq(this.matchId);
        if (latestDbSeq > this.highestKnownSeq) this.highestKnownSeq = latestDbSeq;

        if (client.lastSentSeq < latestDbSeq) {
          const target = Math.min(
            latestDbSeq,
            client.ballBuffer.size > 0 ? Math.min(...client.ballBuffer.keys()) - 1 : latestDbSeq,
          );
          if (target >= client.lastSentSeq + 1) {
            const rows = await this.reader.after(this.matchId, client.lastSentSeq, target, 128);
            if (client.ws.readyState !== WebSocket.OPEN) return;
            for (const row of rows) {
              if (!this.safeSend(client, row)) return;
              let actualSeq = client.lastSentSeq + 1;
              try {
                const parsed = JSON.parse(row) as { seq?: number };
                if (typeof parsed.seq === 'number' && parsed.seq > client.lastSentSeq) {
                  actualSeq = parsed.seq;
                }
              } catch {
                // Keep sequential fallback if payload is non-JSON.
              }
              client.lastSentSeq = actualSeq;
            }
            await new Promise<void>((r) => setImmediate(r));
            continue;
          }
        }

        // 3. Re-check buffer synchronously (no await!) before entering LIVE.
        if (client.ballBuffer.has(client.lastSentSeq + 1)) {
          continue;
        }
        if (client.ballBuffer.size > 0) {
          // Non-contiguous higher seq sitting in buffer while DB didn't show gap yet -> CATCHING_UP retry.
          client.mode = 'CATCHING_UP';
          await new Promise<void>((r) => setTimeout(r, 25).unref());
          continue;
        }

        // Flush any buffered non-ball side events, then switch cleanly to LIVE!
        if (client.sideBuffer.length > 0) {
          const side = client.sideBuffer.splice(0);
          for (const frame of side) {
            if (!this.safeSend(client, frame)) return;
          }
        }

        if (!flushedAny || client.ballBuffer.size === 0) {
          client.mode = 'LIVE';
        }
      }
    } catch {
      // Transient DB error during replay: close socket cleanly so client auto-reconnects with lastAppliedSeq.
      client.ws.terminate();
    } finally {
      client.pumpRunning = false;
    }
  }

  /**
   * Watchdog polling PostgreSQL when Redis Pub/Sub drops or misses a notification.
   * Ensures connected fans stay updated in degraded mode rather than stalling silently.
   */
  async runWatchdog(): Promise<number> {
    if (this.closed || this.watchdogRunning || this.clients.size === 0) return 0;
    this.watchdogRunning = true;
    try {
      const dbMax = await this.reader.getLatestSeq(this.matchId);
      if (dbMax <= this.highestKnownSeq) return 0;

      let recovered = 0;
      let cursor = this.highestKnownSeq;
      while (cursor < dbMax) {
        const rows = await this.reader.after(this.matchId, cursor, dbMax, 128);
        if (rows.length === 0) break;
        for (const payload of rows) {
          let seq: number;
          try {
            seq = Number((JSON.parse(payload) as { seq: number }).seq);
          } catch {
            continue;
          }
          if (seq > this.highestKnownSeq) this.highestKnownSeq = seq;
          this.deliverBallToAll(seq, payload);
          cursor = Math.max(cursor, seq);
          recovered++;
        }
      }
      this.totalWatchdogRecovered += recovered;
      return recovered;
    } catch {
      return 0;
    } finally {
      this.watchdogRunning = false;
    }
  }

  private runHeartbeat() {
    for (const client of this.clients.values()) {
      if (client.awaitingPong) {
        client.ws.terminate();
        continue;
      }
      client.awaitingPong = true;
      client.ws.ping();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.heartbeatTimer);
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.unsubscribeBus) await this.unsubscribeBus();
    for (const ws of this.clients.keys()) ws.terminate();
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
