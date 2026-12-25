# Krikbuzz Live — Product Requirements Document (PRD)

> **Event:** AccioJob India AI Open 2026  
> **Project:** Krikbuzz Live — Mobile-First Real-Time AI Cricket Match Centre  
> **Status:** Phase 0 (Planning & Baseline Complete; Awaiting Approval)  
> **Demo Match ID:** `demo` (constant public ID; internal `gameId` increments per match)

---

## 1. Vision & Goals

Krikbuzz Live is a production-oriented, mobile-first real-time cricket match centre combining an authoritative T20 simulation engine, guaranteed-order WebSocket delivery with gapless reconnection recovery, live over-based predictions, moderated fan chat, and grounded AI commentary/Q&A/summaries — built to run on a **zero out-of-pocket student budget**.

### Primary Goals
1. **Correctness:** Deterministic, MCC/ICC-aligned uninterrupted T20 scoring rules, transactional persistence, integer-based legal delivery storage, and zero fabricated statistics.
2. **Real-Time Reliability:** Every connected fan receives every live delivery within `< 1 second`, and reconnecting fans receive every missed delivery strictly in ascending `seq` order before live handoff.
3. **Grounded AI:** Zero-hallucination *Ask the Match*, factual per-delivery AI commentary, AI innings summaries (with exactly 3 highlights), and safe chat moderation within verified free-tier quotas.
4. **Product Quality:** Broadcast-grade mobile-first dark/light UI with live transitions, charts, skeleton/offline states, accessibility, and all three bonus features (PWA, Web Push wicket alerts, Voice Ask the Match).
5. **Walkthrough Readiness:** Every architectural decision, trade-off, and line of code is explainable by the solo owner.

---

## 2. Competition Scoring & Internal Target

| Category | Max Marks | Internal Target | Key Drivers |
| --- | :---: | :---: | --- |
| Authentication & Roles | 10 | 10 | Argon2id, JWT Bearer, `fan`/`admin`, server-side RBAC, rate limiting, safe admin bootstrap |
| Live Feed & Data Model | 12 | 12 | Normalized PostgreSQL schema, Drizzle migrations, continuous T20 simulator, global `seq` |
| Real-Time Communication | 20 | 20 | Native `ws`, Redis Pub/Sub multi-instance fan-out, gapless replay + live handoff, backpressure |
| Predictions & Leaderboard | 15 | 14–15 | Atomic lock on delivery 1 (even wide/NB), unique constraint, 10/3/0 scoring, live rankings |
| Fan Chat | 10 | 10 | Persistent history, Redis rolling 5/10s limiter (`429`), pre-publish AI moderation (`422`) |
| AI Features | 18 | 17–18 | Grounded commentary, tool-routed *Ask the Match* (50+ evals), 3-highlight innings summary |
| Engineering Quality | 15 | 14–15 | Modular monolith, strict TS, CI, Docker/Caddy, tests, real load benchmarks, honest docs |
| Bonus Features (PWA, Push, Voice) | up to 30 | 27–30 | Installable PWA + IndexedDB offline, VAPID Web Push wickets, Voice Ask the Match |
| **Total** | **130** | **125+** | |

---

## 3. User Personas

| Persona | Needs | Auth Required |
| --- | --- | --- |
| **Public Spectator** | Instant live scoreboard, ball-by-ball feed, AI commentary, charts, offline scorecard | No (public read & WS stream) |
| **Registered Fan** | Over predictions, leaderboard rank/streaks, fan chat, Ask the Match, push alerts, profile | Yes (Bearer JWT, role `fan`) |
| **Administrator** | Trigger manual simulation step, monitor live health, WS clients, Redis/DB/AI metrics | Yes (Bearer JWT, role `admin`) |

---

## 4. Functional Requirements

### 4.1 Existing Baseline (Preserved from Existing Repo)
- Uninterrupted T20 engine (`backend/src/engine.ts`, `match.ts`, `generator.ts`) with India vs Australia 11-player rosters, powerplay/middle/death/super-over phases, extras, free hits, run outs, Super Overs, repeated Super Overs, and continuous match cycling.
- SQLite transactional store (`backend/src/store.ts`) persisting delivery rows and checkpoint atomically with global monotonic `seq`.
- Native HTTP/Express 5 + `ws` server (`backend/src/server.ts`) implementing `GET /api/health`, `GET /api/matches`, `GET /api/matches/demo`, `GET /api/matches/demo/balls?since=<seq>`, and `WS /ws?matchId=demo&since=<seq>`.
- Seeded CLI demo (`scripts/play.ts`) and 50-client WS probe (`scripts/probe.ts`).

### 4.2 New Requirements (Phases 1–10)
1. **Engine Enhancements:** Track bowler credited on dismissals, fall of wickets (FoW), structured per-over summaries, partnership runs + balls + batters, batter/bowler skill ratings, wicket-remaining & chase pressure modeling, `hitWicket` generation, and self-scheduled tick loop with `continuous` (default) and `demand-driven` (optional) modes.
2. **Auth & RBAC:** `POST /api/auth/signup`, `POST /api/auth/login`, Argon2id hashing, JWT expiry, env-based admin provisioning, `GET /api/auth/me`, auth rate limiting.
3. **PostgreSQL + Redis Backbone:** Full normalized schema, Drizzle migrations, durable outbox/delivery log, Redis Pub/Sub across >= 2 API instances, single authoritative simulator leader lock (PostgreSQL advisory lock or fenced lease).
4. **Predictions & Leaderboard:** `POST /api/matches/:id/predictions`, buckets `0-5`, `6-10`, `11+`, server-authoritative lock on `deliveryInOver === 1` (including wide/no-ball), transactional scoring (`10`/`3`/`0`), void incomplete overs, live leaderboard (`GET /api/matches/:id/leaderboard`), streaks, accuracy, history.
5. **Fan Chat & Moderation:** `POST /api/matches/:id/chat`, `GET /api/matches/:id/chat` (paginated), Redis rolling window (5 msgs / 10s -> `429`), pre-publish AI moderation (`422` for abuse, fail-closed `503` if provider down), English + Hinglish coverage.
6. **AI Features:** Provider-independent abstraction (Cloudflare Workers AI, Groq, Gemini free tier), circuit breakers, quota tracking, per-delivery factual commentary (async, low-latency with viewers / micro-batching when idle), grounded *Ask the Match* (`POST /api/matches/:id/ask`) with allowlisted parameterized SQL/stats functions & numeric verification, innings summaries with exactly 3 highlights.
7. **Frontend (Mobile-First):** 11 screens (Auth, Match Home, Live Match Centre, Ball-by-Ball, Scorecard, Predictions, Leaderboard, Fan Chat, Ask the Match, Profile/History, Admin Dashboard), deep navy/charcoal broadcast design + light mode, Recharts (over-by-over, worm, partnership), Motion transitions, keyboard/screen-reader accessibility.
8. **Bonus Features:** Installable PWA with IndexedDB offline scorecard + sync; Web Push VAPID wicket notifications with opt-in/out & dedup; Voice Ask the Match (Web Speech API STT + editable transcript + TTS + text fallback).
9. **Admin & Observability:** Protected metrics endpoint & dashboard showing real WS clients, instances, `gameId`, `seq`, simulator health, latencies (distinct server publish vs client-measured), DB/Redis status, AI requests/tokens/queue/failure rate, memory, uptime.

---

## 5. Non-Functional Requirements

- **Delivery Cadence:** At least 1 delivery every 3 seconds; competition default `BALL_INTERVAL_MS=2700`.
- **Fan-Out Latency:** `< 1000 ms` from server pre-persistence timestamp to client receipt for connected fans.
- **Correctness:** 0 duplicate `seq`, 0 missing `seq`, strictly ascending delivery on replay and reconnect.
- **Availability & Recovery:** Survives API restart, simulator failover, Redis interruption, and AI provider outage without corrupting cricket state or losing deliveries.
- **Budget:** \$0 out-of-pocket through **January 31, 2027** using Azure for Students + free AI tiers.
- **Security:** No client-controlled admin role, no secrets in frontend, no raw SQL from LLM, XSS-safe rendering, HTTP 401/403/422/429 correctness.

---

## 6. Out of Scope
- Duckworth-Lewis-Stern (DLS) rain interruptions, DRS player reviews, concussion substitutes, penalty runs (Law 41/42), overthrows, rare dismissals (`timedOut`, `handledBall`/`obstructingField`, `hitTheBallTwice`).
- Real external cricket feed integration (match is fully simulated).
- Paid cloud tiers, SMS/email OTP verification, or native iOS/Android store builds.

---

## 7. Requirement Traceability Matrix (Initial Phase 0 Baseline)

| ID | Requirement | Weight | Current Status | Planned Phase | Target Files |
| --- | --- | :---: | --- | :---: | --- |
| R1 | Health endpoint `GET /api/health` | Core | **Implemented & verified** | Phase 2 (readiness in Phase 3) | `backend/src/server.ts` |
| R2 | Auth signup/login/Bearer JWT/RBAC | 10 | **Complete (verified via `auth.test.ts`; live PG pending)** | Phase 2 | `backend/src/auth/*`, `routes/auth.ts` |
| R3 | Continuous T20 simulator (`demo`, <=3s) | 12 | **Phase 1–2 Complete** (PG wired, live run pending Docker) | Phase 1–2 | `packages/shared/*`, `backend/src/engine.ts`, `match.ts`, `generator.ts`, `simulator/runner.ts` |
| R4 | Normalized PostgreSQL data model + migrations | 12 | **Implemented & type-checked (live PG pending Docker)** | Phase 2 | `backend/src/db/*`, `scripts/migrate-sqlite-to-pg.ts` |
| R5 | `GET /api/matches` & `/:id/balls?since=` | 20 | **Complete & verified** (PG repo wired) | Phase 2–3 | `backend/src/server.ts`, `db/repositories.ts` |
| R6 | `WS /ws?matchId=<id>&since=<seq>` + gapless replay | 20 | **Complete & verified** (3-state machine + 50-client test) | Phase 3 | `backend/src/ws/gateway.ts`, `ws/events.ts` |
| R7 | Multi-instance Redis Pub/Sub + single sim owner | 20 | **Implemented & verified via in-process bus** (live Docker PG/Redis pending) | Phase 3 | `backend/src/redis/*`, `simulator/{leader,outbox}.ts`, `entry/{api,simulator}.ts` |
| R8 | Predictions + atomic lock + leaderboard | 15 | **Complete & verified** (live PG run pending Docker) | Phase 4 | `backend/src/predictions/*`, `routes/predictions.ts` |
| R9 | Fan chat + Redis 5/10s + AI moderation | 10 | **Complete & verified** (live Redis/AI mod key pending) | Phase 5 | `backend/src/chat/*`, `routes/chat.ts` |
| R10 | AI commentary (async, grounded, batching) | 18 | **Complete & verified via test doubles** (live API key pending) | Phase 6 | `backend/src/ai/{gateway,commentary,repository}.ts`, `entry/worker.ts` |
| R11 | AI Ask the Match (tool-routed, verified) | 18 | **Complete & verified** (55/55 evals PASS) | Phase 6 | `backend/src/ai/ask.ts`, `routes/ai.ts` |
| R12 | AI innings summary (3 highlights) | 18 | **Complete & verified via test doubles** (live API key pending) | Phase 6 | `backend/src/ai/summary.ts` |
| R13 | Admin simulate + observability dashboard | 15 | **Complete & built** (`GET /api/admin/metrics`, `/simulate`, UI) | Phase 2, 7 | `backend/src/routes/admin.ts`, `frontend/src/screens/AuthHomeProfileAdmin.tsx` |
| R14 | Mobile-first responsive UI (11 screens) | 15 | **Complete & built** (Playwright E2E in Phase 9) | Phase 7 | `frontend/src/*` |
| R15 | PWA + IndexedDB offline scorecard | Bonus | **Complete & built** | Phase 8 | `frontend/public/{manifest.webmanifest,sw.js,icon.svg}`, `frontend/src/lib/idb.ts` |
| R16 | Web Push VAPID wicket notifications | Bonus | **Complete & verified via test doubles** (live VAPID keys pending) | Phase 8 | `backend/src/push/service.ts`, `routes/push.ts`, `BonusFeatures.tsx` |
| R17 | Voice Ask the Match (STT + TTS) | Bonus | **Complete & built** | Phase 8 | `frontend/src/components/BonusFeatures.tsx` |
| R18 | Docker, Caddy, CI, Azure docs, Load tests | 15 | **Complete & validated** (`docker compose config`, CI, 1,000 WS load test) | Phase 9–10 | `infrastructure/*`, `docker-compose*.yml`, `.github/workflows/ci.yml`, `backend/scripts/load-test.ts` |
