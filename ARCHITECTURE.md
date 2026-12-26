# Krikbuzz Live — Architecture Overview

> For deep-dive specifications, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md), [docs/API_CONTRACT.md](docs/API_CONTRACT.md), [docs/AI_ARCHITECTURE.md](docs/AI_ARCHITECTURE.md), and [docs/ENGINEERING_DECISIONS.md](docs/ENGINEERING_DECISIONS.md) (ADR-001 to ADR-032).

---

## 1. System Topology

A **modular monolith** split into independently runnable processes communicating through **PostgreSQL 17** (source of truth) and **Redis 7** (ephemeral fan-out, rate limiting, presence, and BullMQ queues).

```mermaid
flowchart TB
    Client["React 19 PWA Client<br/>(Mobile-first, IndexedDB cache)"]
    Caddy["Caddy 2 Reverse Proxy<br/>(TLS + SPA + /api + /ws health checks)"]

    subgraph Compute["Stateless & Coordinated Node.js 24 Processes"]
        API1["api-1<br/>(Express 5 + ws Gateway)"]
        API2["api-2<br/>(Express 5 + ws Gateway)"]
        Sim["simulator<br/>(Single Leader + Hourly Retention)"]
        Worker["ai-worker<br/>(BullMQ: commentary, summary)"]
    end

    PG[("PostgreSQL 17<br/>Source of Truth · 14-day rolling TTL")]
    Redis[("Redis 7<br/>Pub/Sub · Lua Limit · Presence · BullMQ")]
    AI["Free-Tier AI Providers<br/>(Cloudflare Workers AI -> Groq -> Gemini)"]

    Client -->|"HTTPS / WSS"| Caddy
    Caddy --> API1
    Caddy --> API2
    Sim -->|"TX commit + outbox"| PG
    Sim -->|"Publish events"| Redis
    Sim -->|"Enqueue jobs"| Redis
    API1 --> PG
    API2 --> PG
    API1 <--> Redis
    API2 <--> Redis
    Worker <--> Redis
    Worker --> PG
    Worker -->|"Live single / idle 6-ball batch"| AI
    API1 -->|"Chat moderation (fail-closed)"| AI
    API2 -->|"Chat moderation (fail-closed)"| AI
```

---

## 2. Core Data Model (PostgreSQL 17)

22 normalized tables in [`backend/src/db/migrations/0001_initial.sql`](backend/src/db/migrations/0001_initial.sql):

- **Cricket domain:** `matches`, `teams`, `players`, `games`, `innings`, `deliveries` (global monotonic `seq`), `overs`, `batting_stats`, `bowling_stats`, `partnerships`, `fall_of_wickets`.
  - Overs are **never stored as decimals** — integer `legal_balls` is persisted and display overs (`X.Y`) are derived.
- **Reliability & coordination:** `match_checkpoints`, `event_outbox` (transactional post-commit relay), `simulator_leases` (advisory lock + fencing epoch).
- **Auth & users:** `users` (Argon2id hashes, `fan` / `admin` role, unique lower-case email).
- **Engagement:** `predictions` (`UNIQUE (user_id, game_id, innings, over_number)`), `prediction_results`, `leaderboard_entries`, `chat_messages` (`UNIQUE (user_id, client_msg_id)`).
- **AI & Push:** `ai_commentary` (per `seq`, tagged `source: 'ai' | 'fallback'`), `ai_summaries` (strict 3-highlight JSON), `ai_usage_records` (tokens, latency, status, neurons), `push_subscriptions`.

---

## 3. Data Lifecycle & Zero-Budget AI Flow

```mermaid
flowchart LR
    Tick["Simulator tick<br/>(2.5s deadline-scheduled)"] --> DB[("PG 17 Commit<br/>(delivery + outbox)")]
    DB --> Pub["Redis Pub/Sub"]
    Pub --> WS["Connected Fans<br/>(261-327 ms Azure / &lt; 40 ms local)"]
    Tick --> Q["BullMQ Queue<br/>(ai-commentary)"]
    Q --> Check{"Active viewer<br/>or REST warm?"}
    Check -->|Yes| Single["Single-ball AI template<br/>(Cloudflare Granite)"]
    Check -->|No| Batch["6-ball micro-batch template<br/>(AI_IDLE_MODE=batch)"]
    Single --> Guard{"Placeholder guard<br/>(BOWLER/BATTER/OUTCOME)"}
    Batch --> Guard
    Guard -->|Pass| Render["Inject engine outcome + score"]
    Guard -->|"Reject / quota cap"| FB["Deterministic Fallback<br/>(source: fallback)"]
    Render --> Save["ai_commentary<br/>+ WS broadcast"]
    FB --> Save
```

### Rolling Retention Policy (Hourly, FK-Safe)

Implemented in [`backend/src/db/retention.ts`](backend/src/db/retention.ts), executed hourly by `simulator` without resetting `seq` or touching the active game:

| Table Group | Retention | Notes |
| --- | :---: | --- |
| `event_outbox` (published) | **24 hours** | Keeps disk lean after relay completes |
| Completed `games`, `deliveries`, `ai_commentary`, `overs`, `innings`, `batting_stats`, `bowling_stats`, `partnerships`, `fall_of_wickets`, `ai_summaries`, `predictions`, `prediction_results` | **14 days** (`RETENTION_DAYS=14`) | Preserves long replay cursors across the competition window; active game never deleted |
| `ai_usage_records` | **7 days** | Preserves weekly token/neuron observability |
| `chat_messages` | **30 days** | Preserves fan chat history |
| `users`, `leaderboard_entries`, `push_subscriptions`, `matches`, `match_checkpoints` | **Permanent** | Ranks, streaks, accounts, and alerts survive roll-offs |

*Keeps PostgreSQL steady at **~150–250 MB** indefinitely instead of ~2–3 GB/month.*

---

## 4. Reliability & Consistency Guarantees

| Concern | Mechanism |
| --- | --- |
| **Single authoritative simulator** | PostgreSQL `pg_try_advisory_lock` + fenced `epoch` lease; standby containers wait cleanly |
| **Zero lost deliveries on crash** | Transactional `event_outbox` written inside the delivery DB commit, drained by `OutboxRelay` |
| **Gapless WebSocket reconnect** | 3-state `WsGateway` (`REPLAYING -> CATCHING_UP -> LIVE`) + `?since=<seq>` ascending PG replay + dedup buffer |
| **Redis Pub/Sub outage recovery** | `1.5s` PostgreSQL polling watchdog fills skipped events automatically |
| **Retention-safe cursor replay** | `GET /api/matches/:id/balls?since=<seq>` advances `pos` by actual returned `seq`, never row count |
| **Atomic prediction locking** | `FOR UPDATE` row lock + unique constraint; delivery 1 (including wide/no-ball) locks the over |
| **Distributed chat rate limit** | Atomic Redis sorted-set Lua script (`5 msgs / rolling 10s` -> HTTP `429`) |
| **Zero-budget AI isolation** | `AI_IDLE_MODE=batch` (6-ball micro-batches, `12s` timeout) keeps AI commentary live inside `AI_DAILY_NEURON_BUDGET=9500`; BullMQ isolates latency from live score delivery |
| **Offline PWA & wicket push** | Vite build stamps every hashed asset into `dist/sw.js` (strict nav-only HTML fallback); `simulator.ts` dispatches deduplicated VAPID Web Push alerts on wickets |

---

## 5. Key Architectural Trade-Offs

1. **PostgreSQL as source of truth over Redis Streams / Kafka:** Fewer moving parts inside a 1 GiB free-tier student VM (all 7 containers run in **~339 MiB RAM**) while guaranteeing strong ACID ordering and durable replay.
2. **3-tier `Ask the Match` funnel over LLM-generated SQL:** Tier 1 runs 17 allowlisted parameterized intents (`0` neurons, `<2 ms`, safety/future blocks first); Tier 2 applies zero-cost slang & Optimal String Alignment fuzzy typo correction (e.g. `"wat is totl scroe"`, `"kholi stats"`); Tier 3 calls a compact grounded LLM (`~0.4` neurons, 15s cache, max 22 words, `source: 'ai'`, `verified: false`) only for casual/open-ended questions.
3. **Placeholder-template AI commentary + batch mode (`AI_IDLE_MODE=batch`) + shared Redis 9,500-neuron cap:** LLM generates ONLY neutral phrasing with `{BOWLER}`, `{BATTER}`, and `{OUTCOME}` placeholders — verified against a strict word allowlist before the server injects authoritative player names, outcome, and score (making invented names like `"Faf"` or invented shots impossible). `api-1`, `api-2`, and `ai-worker` share a single Redis fractional UTC counter (`ai:neurons:YYYY-MM-DD`, `INCRBYFLOAT`) capped at `AI_DAILY_NEURON_BUDGET=9500`.
4. **Deadline-scheduled simulator (`BALL_INTERVAL_MS=2500`):** Next tick delay compensates for DB/Redis commit duration so intervals stay tightly under 3 seconds (`median 2,501 ms`, `p95 2,504 ms`, `max 2,684 ms`, `over3s: 0` live) with zero overlapping ticks.
5. **Separate frontend `lastContiguousSeq` + gap-fill:** Initial WebSocket waits for history hydration and connects with `?since=<lastContiguousSeq>`; out-of-order arrivals are buffered and backfilled via `/api/matches/demo/balls?since=` without losing deliveries.
6. **Fail-closed chat moderation (`503`) over silent bypass:** Never broadcasts unmoderated messages when an external AI provider is unreachable.
7. **Native `ws` over Socket.IO:** Mandatory contract compatibility with standard WebSocket evaluators and minimal overhead (`250/250` live clients in **`37 ms` max** locally; `65/65` live over public Azure HTTPS/WSS in **`261–327 ms`**).
8. **Known trade-offs:** A fan disconnected longer than `RETENTION_DAYS` (**14 days**) replays from the oldest retained `seq`; Auth/Ask rate limiters are in-memory per API replica (`trust proxy = 1` enabled behind Caddy); `POST /api/matches/:id/simulate` executes directly via PostgreSQL transaction.

---

## 6. Measured Performance

### Public Azure Deployment (`https://krikbuzz-live.indonesiacentral.cloudapp.azure.com`)

| Test | Clients | Delivered | Dup / Gap | Live Avg | Live Max |
| --- | :---: | :---: | :---: | :---: | :---: |
| Steady live (India ↔ Indonesia) | `65` | `390/390` | `0 / 0` | `270–314 ms` | **`327 ms`** *(live balls `seq 35586–35590`; initial connect-batch replay `seq 35585` included in `390/390`)* |
| Simulator cadence (last `99` balls) | — | — | `0` over 3s | `median 2,501 ms` | `2,684 ms` |

### Local 7-Container Docker Compose (`http://127.0.0.1`)

| Test | Clients | Delivered | Dup / Gap | Avg | P95 | Max |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Steady live | `60` | `300/300` | `0 / 0` | `21.3 ms` | `27 ms` | **`28 ms`** |
| Reconnect storm (30 dropped) | `60` | `420/420` | `0 / 0` | `15.3 ms` | `29 ms` | **`30 ms`** |
| Scaled live | `250` | `1,250/1,250` | `0 / 0` | `21.9 ms` | `34 ms` | **`37 ms`** |

Re-run anytime via `cd backend && npm run probe:live -- --url https://krikbuzz-live.indonesiacentral.cloudapp.azure.com --clients 65 --rounds 6`.
