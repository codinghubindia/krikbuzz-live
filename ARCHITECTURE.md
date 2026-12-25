# Krikbuzz Live — Architecture Overview

> For deep-dive specifications, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md), [docs/API_CONTRACT.md](docs/API_CONTRACT.md), [docs/AI_ARCHITECTURE.md](docs/AI_ARCHITECTURE.md), and [docs/ENGINEERING_DECISIONS.md](docs/ENGINEERING_DECISIONS.md) (ADR-001 to ADR-032).

---

## 1. System Topology

A **modular monolith** split into independently runnable processes communicating through **PostgreSQL 17** (source of truth) and **Redis 7** (ephemeral fan-out, rate limiting, presence, and BullMQ queues).

```mermaid
flowchart TB
    Client["React 19 PWA Client\n(Mobile-first, IndexedDB offline cache)"]
    Caddy["Caddy 2 Reverse Proxy\n(TLS + Static SPA + /api round_robin + /ws least_conn)"]

    subgraph Compute["Stateless & Coordinated Processes (Node.js 24 LTS)"]
        API1["api-1\n(Express 5 + ws Gateway)"]
        API2["api-2\n(Express 5 + ws Gateway)"]
        Sim["simulator\n(Single Leader via PG advisory lock)"]
        Worker["ai-worker\n(BullMQ: ai-commentary, ai-summary)"]
    end

    PG[("PostgreSQL 17\n(Source of Truth · 22 tables)")]
    Redis[("Redis 7\n(Pub/Sub · Lua Rate Limit · Presence · BullMQ)")]
    AI["Free-Tier AI Providers\n(Cloudflare Workers AI → Groq → Gemini)"]

    Client -->|"HTTPS / WSS"| Caddy
    Caddy --> API1
    Caddy --> API2
    Sim -->|"TX commit + outbox"| PG
    Sim -->|"Publish events"| Redis
    Sim -->|"Enqueue jobs"| Redis
    API1 & API2 --> PG
    API1 & API2 <--> Redis
    Worker <--> Redis
    Worker --> PG
    Worker -->|"Async, non-blocking"| AI
    API1 & API2 -->|"Chat moderation (fail-closed)"| AI
```

---

## 2. Core Data Model (PostgreSQL 17)

22 normalized tables in [`backend/src/db/migrations/0001_initial.sql`](backend/src/db/migrations/0001_initial.sql):

- **Cricket domain:** `matches`, `games`, `innings`, `deliveries` (global monotonic `seq` BIGSERIAL/INT), `overs`, `batter_innings`, `bowler_innings`, `partnerships`, `fall_of_wickets`, `player_profiles`.
  - Overs are **never stored as decimals** — integer `legal_balls` is persisted and display overs (`X.Y`) are derived.
- **Reliability & coordination:** `event_outbox` (transactional post-commit relay, pruned hourly > 24h after publish), `simulator_leases` (advisory lock + fencing epoch).
- **Auth & users:** `users` (Argon2id hashes, `fan` / `admin` role, unique lower-case email).
- **Engagement:** `predictions` (`UNIQUE (user_id, game_id, innings, over_number)`), `prediction_results`, `leaderboard_entries`, `chat_messages` (`UNIQUE (user_id, client_msg_id)`).
- **AI & Push:** `ai_commentary` (per `seq`, tagged `source: 'ai' | 'fallback'`), `ai_summaries` (strict 3-highlight JSON), `ai_usage_records` (tokens, latency, status, neurons), `push_subscriptions`.

---

## 3. Reliability & Consistency Guarantees

| Concern | Mechanism |
| --- | --- |
| **Single authoritative simulator** | PostgreSQL `pg_try_advisory_lock` + fenced `epoch` lease; standby containers wait cleanly |
| **Zero lost deliveries on crash** | Transactional `event_outbox` written inside the delivery DB commit, drained on startup/tick by `OutboxRelay` |
| **Gapless WebSocket reconnect** | 3-state `WsGateway` (`REPLAYING → CATCHING_UP → LIVE`) + `?since=<seq>` ascending PG replay + dedup buffer |
| **Redis Pub/Sub outage recovery** | `1.5s` PostgreSQL polling watchdog fills skipped events automatically |
| **Atomic prediction locking** | `FOR UPDATE` row lock + unique constraint; delivery 1 (including wide/no-ball) immediately locks the over |
| **Distributed chat rate limit** | Atomic Redis sorted-set Lua script (`5 msgs / rolling 10s` → HTTP `429`) |
| **Safe AI isolation** | BullMQ `ai-worker` keeps inference latency completely off the simulator & live WS path; commentary generated **once per ball**, never per viewer |

---

## 4. Key Architectural Trade-Offs

1. **PostgreSQL as source of truth over Redis Streams / Kafka:** Fewer moving parts inside a 1 GiB free-tier student VM (all 7 containers run in **~339 MiB RAM**) while still guaranteeing strong ACID ordering and durable replay.
2. **Deterministic `Ask the Match` over LLM-generated SQL:** 17 allowlisted parameterized intents prevent SQL injection and numerical hallucination (55/55 eval tests pass).
3. **Fail-closed chat moderation (`503`) over silent bypass:** Never broadcasts unmoderated messages when an external AI provider is unreachable.
4. **Native `ws` over Socket.IO:** Mandatory contract compatibility with standard WebSocket evaluators and minimal payload/CPU overhead (`250/250` live clients in **`37 ms` max** locally).
5. **Known trade-offs:** Auth/Ask rate limiters are currently in-memory per API instance (effective ceiling doubles across 2 replicas); `POST /api/matches/:id/simulate` is admin-only and relies on DB transactions rather than forwarding to the simulator process; `live` latency figures are measured locally over loopback until re-probed against the deployed HTTPS domain.

---

## 5. Measured Live Docker Performance (`http://127.0.0.1`)

| Test | Clients | Delivered | Dup / Gap | Avg | P95 | Max |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Steady live | `60` | `300/300` | `0 / 0` | `21.3 ms` | `27 ms` | **`28 ms`** |
| Reconnect storm (30 dropped) | `60` | `420/420` | `0 / 0` | `15.3 ms` | `29 ms` | **`30 ms`** |
| Scaled live | `250` | `1,250/1,250` | `0 / 0` | `21.9 ms` | `34 ms` | **`37 ms`** |

Re-run anytime via `cd backend && npm run probe:live -- --url https://<your-domain> --clients 60 --rounds 10`.
