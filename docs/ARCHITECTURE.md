# Krikbuzz Live — System Architecture

> **Style:** Modular Monolith with independently runnable `api`, `simulator`, and `ai-worker` processes (sharing one TypeScript codebase and `packages/shared`).

---

## 1. High-Level Architecture

```mermaid
flowchart TB
    subgraph Clients["Clients (Mobile-First Web / PWA)"]
        Browser["React + Vite + Tailwind\nTanStack Query + Zustand + IndexedDB"]
        SW["Service Worker\n(App Shell + Web Push)"]
    end

    subgraph Edge["Edge / Reverse Proxy"]
        Caddy["Caddy 2 (HTTPS / HTTP/2 / WS Upgrade)"]
    end

    subgraph Backend["Application Layer (Docker Network)"]
        API1["API Instance 1\n(Express 5 + ws Gateway)"]
        API2["API Instance 2\n(Express 5 + ws Gateway)"]
        Sim["Simulator Process\n(Single Active Leader per Match)"]
        Worker["AI Worker Process\n(BullMQ Consumer)"]
    end

    subgraph Data["State & Coordination Layer"]
        PG[("PostgreSQL\n(Source of Truth)")]
        Redis[("Redis\n(Pub/Sub + Rate Limits +\nPresence + BullMQ)")]
    end

    subgraph External["External Free-Tier Providers"]
        AI1["Primary AI\n(Cloudflare Workers AI)"]
        AI2["Fallback AI\n(Groq / Gemini Free Tier)"]
        Push["Web Push Services\n(FCM / Mozilla / Apple)"]
    end

    Browser -->|HTTPS / WSS| Caddy
    SW -.->|Push Event| Push
    Caddy -->|/api & /ws| API1
    Caddy -->|/api & /ws| API2

    API1 <--> PG
    API2 <--> PG
    API1 <--> Redis
    API2 <--> Redis

    Sim -->|Fenced Leader Lock +\nTx Persist Ball/Stats/Outbox| PG
    Sim -->|Publish Committed Events +\nEnqueue AI Jobs| Redis

    Worker <-->|BullMQ Jobs| Redis
    Worker <-->|Persist Commentary/Summary| PG
    Worker -->|Publish commentary/summary| Redis
    Worker --> AI1
    Worker -.->|Circuit Fallback| AI2
    Worker -.->|Wicket Alerts| Push
```

---

## 2. Current Baseline vs. Target Architecture

| Concern | Current Repo (`v0.1.0`) | Target Architecture |
| --- | --- | --- |
| Processes | Single Node process (`main.ts`) | 4 runnable entrypoints: `api` (x2), `simulator`, `worker` |
| Database | SQLite (`node:sqlite`, single JSON blob checkpoint) | PostgreSQL 17 + Drizzle ORM (normalized tables + checkpoint + outbox) |
| Fan-out | In-process `Map<WebSocket, number>` | Redis Pub/Sub across API replicas (NOT durable storage) |
| Recovery | Synchronous single-process replay loop | PG ordered range query + per-socket replay buffer + dedup-by-`seq` |
| Leadership | Implicit (single process) | PostgreSQL session-level advisory lock / fenced lease row |
| AI | None | BullMQ queue + provider abstraction + circuit breakers |
| Auth | None | Argon2id + JWT Bearer + RBAC (`fan`/`admin`) |
| Frontend | Empty `client/` folder | React + Vite + TS + Tailwind + shadcn/ui + Motion + Recharts + PWA |

---

## 3. Process Responsibilities

### 3.1 API & WebSocket Gateway (`api-1`, `api-2`) — Stateless
- Terminates REST requests (`/api/*`) and native WebSocket upgrades (`/ws`).
- Validates JWTs, enforces RBAC, runs Redis-backed rate limits (auth, chat).
- Runs chat moderation synchronously **before** persisting or publishing chat messages (never broadcasts unmoderated messages).
- Subscribes to Redis channel `match:demo:events` and fans out committed JSON frames to connected local sockets.
- Serves replay reads (`GET /api/matches/:id/balls?since=` and WS catch-up) strictly from PostgreSQL.
- Tracks local WS client metrics + heartbeat presence in Redis (for observability and optional demand-driven mode).

### 3.2 Simulator Process (`simulator`) — Single Authoritative Owner
- Acquires an exclusive leader lock for `matchId = 'demo'` via PostgreSQL (`pg_try_advisory_lock` + `simulator_leases` fencing epoch).
- Supports `SIMULATION_MODE=continuous` (mandatory default, 2700ms interval) and `SIMULATION_MODE=demand` (optional optimization).
- Uses a **self-scheduling loop** (`setTimeout` after tick completes, never overlapping `setInterval`).
- Executes **one PostgreSQL transaction** per delivery:
  1. Verify fencing token / lock ownership.
  2. Insert `deliveries` row with global strictly increasing `seq`.
  3. Update `games`, `innings`, `batting_stats`, `bowling_stats`, `partnerships`, `overs`, `match_checkpoints`.
  4. If `deliveryInOver === 1`: transition open predictions for `(gameId, innings, over)` to `locked`.
  5. If `overComplete`: settle all locked predictions for `(gameId, innings, over)` idempotently (`prediction_results` unique constraint) and update `leaderboard_entries`.
  6. If `inningsComplete` with incomplete over: void open/locked predictions for that over.
  7. Append committed events to `event_outbox`.
- **After COMMIT only:** publishes event(s) to Redis Pub/Sub (`ball`, `scoreboard`, optional `wicket`, `predictionLocked`, `predictionResult`, `leaderboard`, `inningsComplete`, `matchComplete`, `matchStarted`), marks outbox row published, and enqueues BullMQ jobs (`commentary`, `inningsSummary`, `wicketPush`).
- **Critical rule:** AI calls, slow consumers, or HTTP/WS replays NEVER run inside the simulator transaction or block the 2.7s tick loop.

### 3.3 AI Worker (`worker`) — Asynchronous Consumer
- Consumes BullMQ queues:
  - `ai-commentary`: Generates 1 grounded commentary line per `seq`. Supports immediate single-ball mode (when viewers are active) and micro-batching (when no viewers are active, e.g. 5–10 balls per call).
  - `ai-summary`: Generates concise innings summary + exactly 3 highlights on `inningsComplete`.
  - `push-notifications`: Dispatches deduplicated VAPID Web Push alerts on `wicket` events.
- Persists outputs to PostgreSQL (`ai_commentary`, `ai_summaries`, `ai_usage_records`) idempotently before publishing to Redis.

---

## 4. Critical Sequence: Delivery Commit, Fan-Out & Gapless Reconnection

```mermaid
sequenceDiagram
    autonumber
    participant Sim as Simulator (Leader)
    participant PG as PostgreSQL
    participant R as Redis Pub/Sub
    participant API as API Instance (1 or 2)
    participant WS as Reconnecting Client
    participant W as AI Worker

    Sim->>PG: BEGIN TX: Insert delivery seq=105 + update stats + outbox
    PG-->>Sim: COMMIT (Source of Truth)
    par Fast Live Path (<1s target)
        Sim->>R: PUBLISH match:demo:events {type:"ball", seq:105}
        R-->>API: Deliver seq=105
        API->>WS: Send seq=105 (if caught up)
    and Async AI Path (Non-blocking)
        Sim->>R: Enqueue BullMQ commentary(seq=105)
        W->>PG: Read factual delivery seq=105
        W->>PG: Upsert ai_commentary(seq=105)
        W->>R: PUBLISH {type:"commentary", seq:105}
    end

    Note over WS,API: Reconnection Scenario (Client lastAppliedSeq = 100)
    WS->>API: Connect /ws?matchId=demo&since=100
    API->>API: Enter REPLAYING mode, buffer incoming live Redis events for WS
    loop Batches of 128 from PG
        API->>PG: SELECT payload FROM deliveries WHERE seq > cursor ORDER BY seq LIMIT 128
        PG-->>API: Rows [101..105]
        API->>WS: Send 101, 102, 103, 104, 105
    end
    Note over API: Seq 106 arrived via Redis during replay -> buffered in queue
    API->>API: Flush buffered live events with seq > 105 in ascending order (106)
    API->>API: Transition WS to LIVE mode (dedup any seq <= lastSentSeq)
    API->>WS: Stream live 107, 108...
```

---

## 5. Multi-Instance Race Condition Analysis

In the existing single-process SQLite server (`server.ts:109`), `pos >= store.state.seq` and `live.set(ws, pos)` execute synchronously in the same JS turn, so no ball can slip between them.

In a **multi-instance async PostgreSQL + Redis** system, that naive pattern would lose events! Instead, each socket uses a **3-state machine**:
1. **`REPLAYING`:** Upon upgrade, register the socket in the match's `replaying` set (receiving live Redis events into a bounded in-memory buffer keyed by `seq`), record `highWater = currentMaxSeq`. Stream PG rows `(since, highWater]` in pages of 128.
2. **`CATCHING_UP`:** If the buffer has a gap (`minBufferedSeq > lastSentSeq + 1`), query PG for the gap range `(lastSentSeq, minBufferedSeq - 1]`. Repeat until `lastSentSeq` connects contiguously to the buffer (or PG max when buffer is empty).
3. **`LIVE`:** Flush contiguous buffered events, move socket to `live` map with `lastSentSeq`. Any live event with `seq <= lastSentSeq` is dropped (dedup). Any live event with `seq > lastSentSeq + 1` triggers an automatic PG gap-fill transition back to `CATCHING_UP`.

**Fallback if Redis drops:** A lightweight 1.5s DB polling watchdog inside each API instance detects if `SELECT max(seq) FROM deliveries` advances while no Redis event arrived, pulls missing rows from PG, and fans them out locally — keeping connected clients under degraded latency rather than silently stalled.

---

## 6. Consistency Guarantees & Failure Modes

| Failure Scenario | Impact on Consistency | Recovery Mechanism |
| --- | --- | --- |
| **API instance crashes** | None (stateless) | Client auto-reconnects (exp backoff + jitter) to surviving instance with `since=lastAppliedSeq` |
| **Simulator crashes mid-tick** | Zero partial writes (PG TX rollback) | Standby/restart acquires advisory lock, loads `match_checkpoints` + verifies `max(seq)`, resumes from next `seq` |
| **Simulator crashes post-COMMIT, pre-PUBLISH** | Event persisted in PG + `event_outbox` (`published_at IS NULL`) | Outbox relay on leader startup publishes unpublished rows before ticking new balls |
| **Split-brain (two simulator processes)** | Prevented | Exclusive PG advisory lock + fencing token check inside every commit transaction |
| **Redis goes down** | Live Pub/Sub, rate limit cache, BullMQ pause | PG remains source of truth; API watchdog polls PG for new `seq`; chat fails closed (`503`) or degrades safely per policy; auth limiter falls back to conservative in-memory window |
| **AI provider 429 / outage** | Official match state & live score unaffected | Circuit breaker opens; retries with backoff; secondary provider attempted; deterministic placeholder clearly tagged `source: 'fallback'` (not AI) |
| **Slow WS consumer** | Cannot block event loop or other fans | Bounded `bufferedAmount` check (>1 MiB -> terminate socket); client reconnects and replays from PG |

---

## 7. Security Boundaries

- **Public:** `GET /api/health`, `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls`, `GET /api/matches/:id/leaderboard`, `GET /api/matches/:id/chat`, `WS /ws?matchId=...`
- **Authenticated (`fan` or `admin`):** `GET /api/auth/me`, `POST /api/matches/:id/predictions`, `GET /api/users/me/predictions`, `POST /api/matches/:id/chat`, `POST /api/matches/:id/ask`, `POST /api/push/subscribe`, `DELETE /api/push/subscribe`
- **Admin Only (`admin`):** `POST /api/matches/:id/simulate`, `GET /api/admin/metrics`, `GET /api/admin/status`
- **Trust Boundary:** Zero secrets in frontend bundle; JWT signed server-side (`HS256` with strong secret from env, >= 256-bit entropy); admin role provisioned solely via startup env (`ADMIN_EMAIL` / `ADMIN_PASSWORD`), never accepted from signup payloads.

---

## 8. Repository Target Layout

```text
krikbuzz-live/
├── packages/
│   └── shared/              # Shared TS types, Zod schemas, event contracts, bucket/over helpers
├── backend/
│   ├── src/
│   │   ├── config/          # Env parsing (Zod) + validation
│   │   ├── engine/          # Pure T20 rules, probabilities, match state transitions
│   │   ├── db/              # Drizzle schema, migrations, repositories, PG lock
│   │   ├── redis/           # Client, Pub/Sub bus, rate limiter, presence
│   │   ├── auth/            # Argon2id, JWT, RBAC middleware
│   │   ├── ws/              # Native ws gateway, replay state machine, backpressure
│   │   ├── simulator/       # Continuous & demand-driven runners, leader election, outbox relay
│   │   ├── predictions/     # Atomic lock, submission, transactional scoring, leaderboard
│   │   ├── chat/            # Rate limiting, moderation gate, persistence
│   │   ├── ai/              # Provider abstraction, commentary, Ask the Match, summary, circuit breaker
│   │   ├── push/            # Web Push VAPID manager
│   │   ├── routes/          # Express 5 routers
│   │   ├── observability/   # Pino structured logger, Prometheus/JSON metrics
│   │   ├── entry/           # api.ts, simulator.ts, worker.ts (plus dev all-in-one)
│   │   └── legacy/          # Optional SQLite dev adapter (preserved during migration)
│   ├── test/                # Unit, contract, integration, AI eval tests
│   └── scripts/             # Seed, play.ts, probe.ts, load test scripts
├── frontend/                # React + Vite + TS + Tailwind + shadcn/ui + PWA
├── infrastructure/          # Caddyfile, Dockerfiles, monitoring scripts
├── tests/                   # Playwright E2E, k6 / multi-client WS load tests, AI eval dataset
├── docs/                    # Architecture, PRD, ADRs, walkthrough, progress
├── docker-compose.yml       # Local dev / full stack
├── docker-compose.prod.yml  # Azure for Students production compose
└── .env.example
```
