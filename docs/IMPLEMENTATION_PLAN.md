# Krikbuzz Live — Phased Implementation Plan

> Sequential execution maintaining a working, verified application after every phase. No architectural changes begin until Phase 0 is approved.

---

## Phase Overview

```mermaid
flowchart LR
    P0["Phase 0\nAudit & Docs"] --> P1["Phase 1\nEngine & Modes"]
    P1 --> P2["Phase 2\nPG, Auth & RBAC"]
    P2 --> P3["Phase 3\nWS, Redis & Recovery"]
    P3 --> P4["Phase 4\nPredictions & Board"]
    P4 --> P5["Phase 5\nChat & Moderation"]
    P5 --> P6["Phase 6\nAI Suite"]
    P6 --> P7["Phase 7\nFrontend UI"]
    P7 --> P8["Phase 8\nBonus: PWA/Push/Voice"]
    P8 --> P9["Phase 9\nLoad & Fault Tests"]
    P9 --> P10["Phase 10\nDeploy & Walkthrough"]
```

---

## Detailed Phase Breakdown

| Phase | Scope & Deliverables | Verification Gate |
| --- | --- | --- |
| **Phase 0** *(Current)* | Full repo audit, baseline test & SQLite benchmark, verified 2026 free AI/Azure quotas, 13 docs in `docs/` | User reviews & approves plan; no source modified yet |
| **Phase 1: Engine & Simulator Modes** | Extract `packages/shared`; enhance `engine.ts` (dismissal bowler credit, FoW, per-over summary, partnership balls, dot balls, wide/NB bowler counts); upgrade `generator.ts` (player skill, wickets in hand, chase pressure, `hitWicket`); add `SIMULATION_MODE=continuous\|demand` & self-scheduling loop; add MCC/ICC edge-case tests | `npm run check`, `npm test` (all engine + 25k fuzz + new rule tests pass), deterministic `demo -- 42` |
| **Phase 2: PostgreSQL, Auth & RBAC** | Install approved deps; Drizzle schema + SQL migrations; PG repository & checkpoint; `migrate-sqlite-to-pg.ts`; Argon2id + JWT Bearer auth (`/signup`, `/login`, `/me`); env-seeded admin; auth rate limiting; `POST /api/matches/:id/simulate` (admin only); parameterized `:id` routes | Migration clean up/down; auth tests (dup email, bad creds, expired/missing JWT, 401/403, role escalation blocked) |
| **Phase 3: Realtime WS, Redis & Recovery** | Multi-instance Redis Pub/Sub; PG advisory lock + fenced `simulator_leases`; `event_outbox` relay; 3-state WS replay/catchup/live machine; heartbeat ping/pong + backpressure; PG polling fallback when Redis drops; `demand` mode distributed presence heartbeats | 2 API instances + 1 simulator in tests; gapless replay across live deliveries, match rollover, restart, and Redis blip |
| **Phase 4: Predictions & Leaderboard** | `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`, `GET /predictions/me`; transactional lock on `deliveryInOver === 1` (incl. wide/NB); unique constraint race protection; 10/3/0 scoring + void incomplete overs; live `predictionLocked`/`predictionResult`/`leaderboard` WS events | Concurrent burst submission test; wide/NB lock test; dup settlement prevention; restart during settlement |
| **Phase 5: Fan Chat & Moderation** | `POST` & `GET /api/matches/:id/chat`; Redis rolling 5 msg / 10s limiter (`429`); pre-publish moderation pipeline (rules + Hinglish lexicon + AI provider); fail-closed `503`; XSS sanitization; `clientMsgId` idempotency; broadcast `chat` event | 6th message rejected `429` across 2 API instances; abuse blocked `422` & never broadcast; provider-down returns `503` |
| **Phase 6: AI Suite & BullMQ Worker** | Provider abstraction (Cloudflare Workers AI primary, Groq/Gemini fallback); circuit breakers + quota tracker + `ai_usage_records`; `ai-commentary` worker (live vs idle micro-batching); grounded *Ask the Match* (intent -> allowlisted PG functions -> deterministic render/verify, follow-ups, injection guard); 3-highlight innings summary | 50+ question eval dataset passes factual/numerical checks; injection & unsupported refused; commentary non-blocking benchmark |
| **Phase 7: Frontend Design System & App** | React + Vite + TS + Tailwind + shadcn/ui + Motion + Zustand + TanStack Query + Recharts + Lucide; deep navy/charcoal broadcast theme + light mode; all 11 screens (sticky header, mobile bottom nav, charts, wicket/4/6 animations, empty/skeleton/offline/reconnecting states, admin dashboard) | Playwright responsive (mobile + desktop), keyboard accessibility, live E2E flows against real backend |
| **Phase 8: Bonus Features** | **A.** PWA (manifest, SW shell cache, IndexedDB scorecard + stale indicator). **B.** Web Push VAPID wicket alerts (opt-in/out, persistence, dedup, permission denial UX). **C.** Voice Ask the Match (Web Speech API STT, editable transcript, TTS, text fallback) | Offline reload shows cached scorecard; Push subscribe/unsubscribe works; Voice gracefully degrades |
| **Phase 9: Integration, Load & Failure Tests** | Full API contract test suite; WS load tests (50, 100, 500, 1,000 clients where local RAM permits); reconnect storm; slow consumer; Redis interruption; simulator kill/restart; AI outage simulation | Record honest actual metrics (avg, P95, P99, max, sample size, limitations) |
| **Phase 10: Deployment & Walkthrough** | Dockerfiles, `docker-compose.yml` & `.prod.yml`, Caddyfile, `.env.example`, GitHub Actions CI, Azure for Students cost verification through Jan 31, 2027, finalize `docs/WALKTHROUGH.md`, `docs/PROGRESS.md`, `docs/AI_USAGE.md` | `docker compose config` valid, full build/test green, walkthrough Q&A complete |

---

## Approvals Required Before Phase 1/2 Execution
1. Confirm whether to run `git init` to track genuine commit history going forward (currently no `.git` directory exists in the workspace).
2. Confirm approval to install npm packages (`backend/node_modules` via `npm ci`, plus Phase 2+ packages like `drizzle-orm`, `pg`, `ioredis`, `bullmq`, `argon2`, `jose`/`jsonwebtoken`, `zod`, `pino`, `web-push`, frontend Vite/React stack).
3. Confirm whether Docker Desktop is available to start locally for PostgreSQL & Redis during Phase 2+ development (we detected `docker.exe` is installed).
4. Confirm which free AI API keys (if any) you plan to provision (Cloudflare Workers AI, Groq, Gemini) for live verification in Phase 5–6.
