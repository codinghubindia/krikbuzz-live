# Krikbuzz Live — Technical Walkthrough Guide

> **Purpose:** Prepare the solo owner to explain and defend every architectural decision, implementation detail, and trade-off during the competition technical walkthrough.  
> **Status:** Initial Phase 0 outline — populated with concrete file links, complexities, and real test evidence after each phase completes.

---

## Module Explanations (Updated Incrementally)

### Phase 1: Cricket Simulation Engine & Operating Modes
- **Files:** `packages/shared/src/cricket.ts`, `backend/src/match.ts`, `backend/src/engine.ts`, `backend/src/generator.ts`, `backend/src/simulator/runner.ts`, `backend/src/main.ts`
- **Problem Solved:** Deterministic, MCC/ICC-aligned uninterrupted T20 simulation with rich stats for scorecards, charts, and grounded *Ask the Match* Q&A, plus non-overlapping `continuous`/`demand` execution modes.
- **How It Works:**
  1. `prepare(match)` advances cleanly from completed innings → chase, tied match → Super Over, repeated tied Super Over → next Super Over (reversing batting order & excluding dismissed batters), or completed game → next `gameId` while preserving global `seq`.
  2. `generate(card, random)` selects an `Outcome` using hand-selected `PROBABILITY_CONFIG` weights adjusted for phase, individual batter/bowler skill ratio, remaining wickets, chase pressure, and free-hit status (including rare `hitWicket`).
  3. `deliver(state, outcome)` clones state (pure function — zero DB, clock, network, or AI calls), validates legality (`check()`), separates `deliveries`, `legalBalls`, `batter.balls`, `batter.runs`, `extras`, `charged`, `completedPhysicalRuns`, and `team.runs`, updates `overs`, `partnerships`, `fallOfWickets`, and emits an additive `ball` event.
  4. `SimulatorRunner` schedules the *next* tick only after the current tick resolves (`setTimeout`, never overlapping `setInterval`). In `demand` mode, it stays idle until genuine viewer activity (health checks excluded), finishes any active match even if viewers drop, waits `IDLE_GRACE_PERIOD_MS`, and cancels the idle transition cleanly if a viewer reconnects.
- **Complexity:** `O(1)` incremental updates per delivery for batting, bowling, over summary, partnership, and FoW records (`O(state)` `structuredClone` per tick, ~`0.06 ms` per ball in the 25k fuzz run).
- **Bug Found & Fixed During Testing:** The 25,000-delivery fuzz test caught `allPartnerships()` double-counting the final partnership when a wicket ended the innings (`149 !== 150` legal balls invariant). Fixed by checking `c.partnerships.some(p => p.wicket === c.currentPartnership.wicket)`.
- **Testing Evidence:** 20/20 unit + invariant tests pass (`engine.test.ts`, `runner.test.ts`); 40,000-delivery generator check confirms `hitWicket` & Super Overs.
- **Remaining Limitation:** `tsc` and `server.test.ts` await `npm ci` approval; persistence is still SQLite until Phase 2 PostgreSQL migration.

- **Persistence, Auth & RBAC (Phase 2):**
  - **Files:** `backend/src/config/env.ts`, `backend/src/db/schema.ts`, `backend/src/db/migrations/0001_initial.sql`, `backend/src/db/migrate.ts`, `backend/src/db/seed.ts`, `backend/src/db/repositories.ts`, `backend/src/auth/*`, `backend/src/routes/auth.ts`, `backend/scripts/migrate-sqlite-to-pg.ts`
  - **Problem Solved:** Durable normalized PostgreSQL data model (keeping `legal_balls` as `INTEGER`), secure password hashing + JWT auth, server-side RBAC for admin `/simulate`, and zero hardcoded secrets.
  - **Flow:** Signup validates strictly via Zod (rejecting unknown `role`), lowercases email, hashes via Argon2id (`19 MiB`, `timeCost=2`), forces `role='fan'`, returns HS256 JWT + public user object (no `passwordHash`). Protected routes extract `Authorization: Bearer <token>`, verify signature/issuer/audience/expiry with `jose`, and enforce `requireRole('admin')` (`401` missing/invalid, `403` wrong role).
  - **SQLite Adapter & Safety:** `createBackend()` accepts any `MatchRepository` / `UserRepository`; `main.ts` uses `PgMatchRepository` + `PgUserRepository` when `DATABASE_URL` is configured (and `loadConfig()` **forbids** SQLite and short/missing `JWT_SECRET` in `NODE_ENV=production`).
  - **Testing Evidence:** `tsc --noEmit` 0 errors; `auth.test.ts` 4/4, `server.test.ts` 2/2, `engine.test.ts` 17/17, `runner.test.ts` 3/3 (26/26 PASS). **Honest caveat:** Live PG migration execution awaits starting Docker Desktop.
- **Distributed WS, Redis Pub/Sub & Recovery (Phase 3):**
  - **Files:** `backend/src/ws/gateway.ts`, `backend/src/ws/events.ts`, `backend/src/redis/bus.ts`, `backend/src/redis/presence.ts`, `backend/src/simulator/leader.ts`, `backend/src/simulator/outbox.ts`, `backend/src/entry/api.ts`, `backend/src/entry/simulator.ts`
  - **Problem Solved:** Guarantees ordered, gapless, duplicate-free WebSocket delivery across multiple stateless API instances, reconnects across match boundaries, Redis outages, and simulator restarts.
  - **3-State Machine (`REPLAYING` → `CATCHING_UP` → `LIVE`):** Sockets register into `clients` *before* any async DB read, buffer incoming live `ball` events keyed by `seq`, stream DB pages of 128 rows, drop duplicates (`seq <= lastSentSeq`), gap-fill from DB if any `seq` is skipped, flush contiguous buffered events, then transition synchronously to `LIVE`.
  - **Why `perMessageDeflate: false`:** Disabling WS compression keeps CPU flat during high fan-out bursts (each JSON ball frame is ~750 bytes).
  - **Redis Outage Protection:** `WsGateway.runWatchdog()` polls `getLatestSeq()` every `1.5s`; if DB advances while pub/sub is silent, it injects missing balls through the exact same `deliverBallToAll()` path.
  - **Split-Brain & Crash-After-Commit Protection:** `PgLeaderElector` uses `pg_try_advisory_lock` + incrementing `fencing_epoch`; `OutboxRelay` replays unpublished `event_outbox` rows before ticking new deliveries.
  - **Testing Evidence:** 33/33 tests PASS (`realtime.test.ts` 7/7: cross-instance reconnect `api-1 → api-2`, dup drop + gap-fill, simulated bus outage watchdog recovery, `game 1 → 2` boundary replay, outbox drain, 50-client `< 1000ms` local fan-out). **Honest caveat:** Live Docker PG/Redis execution pending Docker startup.
- **Predictions & Leaderboard (Phase 4):**
  - **Files:** `backend/src/predictions/repository.ts`, `backend/src/routes/predictions.ts`, `backend/test/predictions.test.ts`
  - **How Race Safety Works:** `submit()` runs inside a transaction holding a row lock on `match_checkpoints` (`FOR UPDATE` in PG; `BEGIN IMMEDIATE` in SQLite), validates `over >= currentOver` and `inOver === 0` (locking immediately even on a wide/no-ball!), and enforces `UNIQUE (user_id, game_id, innings, over_number)`.
  - **Idempotent Settlement:** `processBallTransition()` locks open predictions on `deliveryInOver === 1`, settles `10`/`3`/`0` on `overComplete` using `overRuns` (incl. extras), and voids incomplete overs (`inningsComplete && !overComplete`) without breaking streaks or hurting accuracy. `UNIQUE (prediction_id)` guarantees zero double-scoring on replay/restart.
  - **Testing Evidence:** `predictions.test.ts` 2/2 PASS (10-way concurrent burst → `1×201`, `9×409`; wide/NB locks; extras counted; idempotent re-settle; void streak preserved; live `leaderboard` WS broadcast).
- **Fan Chat, Rate Limiting & Moderation (Phase 5):**
  - **Files:** `backend/src/chat/{rateLimit,moderation,repository}.ts`, `backend/src/routes/chat.ts`, `backend/test/chat.test.ts`
  - **Why Lua Sorted Set:** Eliminates fixed-window boundary bursts and cross-instance `ZCARD`/`ZADD` race conditions; enforces an exact rolling 5 messages / 10 seconds limit (`429` + `Retry-After`).
  - **Why Fail-Closed:** Local English/Hinglish/spam filter runs in `< 1ms` (0 AI tokens); if an external `ModerationProvider` fails/times out, the API returns `503` and **never** persists or broadcasts unmoderated text.
  - **Testing Evidence:** `chat.test.ts` 3/3 PASS (rolling 5/10s, `clientMsgId` idempotency, English/Hinglish/obfuscated `422`, false-positive safety, fail-closed `503`).
- **AI Suite: Commentary, Grounded *Ask the Match* & Innings Summaries (Phase 6):**
  - **Files:** `backend/src/ai/{gateway,repository,commentary,summary,ask,moderationAdapter}.ts`, `backend/src/routes/ai.ts`, `backend/src/entry/worker.ts`, `backend/test/ai.test.ts`
  - **Zero-Hallucination Design:** `askTheMatch()` blocks prompt injection/SQLi/PII and future predictions, extracts allowlisted intents (+ follow-up coreference from `history`), reads verified match stats directly, and tags every answer with `gameId` + `seq`. `InningsSummaryService` enforces Zod `tuple([s, s, s])` (exactly 3 highlights) + `verifyNumericClaims()`. `validateCommentaryFacts()` rejects hallucinated players, sixes, fours, and wickets.
  - **Cost & Resilience:** `AiGateway` abstracts Cloudflare Workers AI (`granite-4.0-h-micro`), Groq, and Gemini behind circuit breakers (`closed` → `open` → `half_open`), retry backoff, and a UTC daily neuron cap (`9500`). `CommentaryService` micro-batches deliveries when idle (0 viewers). BullMQ isolates AI processing in `entry/worker.ts`.
  - **Testing Evidence:** 43/43 tests PASS (`ai.test.ts` 5/5 incl. **55/55 grounded eval questions**; caught & fixed regex `\b` after `!`, `"most expensive"` phrasing, and plural `"dot balls"`). **Honest caveat:** Live provider API calls await user-supplied keys.
- **Frontend, PWA, Push & Voice (Phases 7–8):**
  - **Files:** `frontend/src/*`, `frontend/public/{manifest.webmanifest,sw.js,icon.svg}`, `frontend/src/lib/idb.ts`, `frontend/src/components/BonusFeatures.tsx`, `backend/src/push/service.ts`, `backend/src/routes/{admin,push}.ts`
  - **Key Decisions:** Zustand handles live WS stream with strict `seq` deduplication while TanStack Query caches REST endpoints; `sw.js` bypasses `/api/*` & `/ws` so auth tokens are never cached; IndexedDB persists scorecards offline with `savedAt` timestamp; VAPID push deduplicates by `last_sent_seq` and auto-deletes `410` expired endpoints; Voice Ask populates an editable input field before submitting.
  - **Testing & Optimization Evidence:** `push.test.ts` 2/2 PASS; Vite `manualChunks` reduced main chunk to `293.37 kB` (`86.18 kB` gzip) with zero warnings; local WS load test verified **1,000 clients / 5,000 messages / 0 dup / 0 gap / 25 ms max** and **200-client reconnect storm (100 rejoined) / 0 dup / 0 gap / 33 ms max**.

---

## 15 Core Walkthrough Questions (Architectural Answers — Refined Each Phase)

1. **How does a reconnecting fan recover missed deliveries?**  
   Client tracks `lastAppliedSeq` and reconnects to `/ws?matchId=demo&since=<seq>`. Server enters `REPLAYING`, buffers incoming live Redis events for that socket, streams committed PostgreSQL rows `(since, highWater]` in batches of 128, gap-fills any delta from PG, flushes contiguous buffered events, then switches to `LIVE`.
2. **How are ordering and duplicate prevention guaranteed?**  
   Global monotonic `seq` integer in PostgreSQL (never resets across matches), single fenced simulator leader, sequential replay ordering, and client/server deduplication (`seq <= lastAppliedSeq` dropped).
3. **How do you prevent AI hallucinations?**  
   *Ask the Match* never lets an LLM run SQL or invent numbers: structured intent → allowlisted parameterized PG function → deterministic answer rendering + numeric token verification. Commentary validates factual player names & run deltas.
4. **How do you prevent concurrent prediction submissions?**  
   DB `UNIQUE (user_id, game_id, innings, over_number)` constraint + row-level lock (`FOR UPDATE`) serializing submission against `delivery_in_over >= 1` (including wides and no-balls).
5. **What happens when Redis fails?**  
   PostgreSQL stays the source of truth; API instances run a 1.5s PG polling watchdog to deliver new balls in degraded mode; chat moderation/rate-limit fails closed safely; BullMQ pauses and catches up on recovery.
6. **What happens when the AI provider fails?**  
   Circuit breaker opens, retries with backoff, tries secondary provider; official scoreboard & live `ball` events never block; temporary deterministic commentary is explicitly tagged `source: "fallback"`.
7. **What happens when a simulator instance crashes?**  
   Mid-tick crashes roll back cleanly inside PG transaction; restart/standby acquires the advisory lock, relays any unpublished `event_outbox` rows, loads `match_checkpoints`, verifies `max(seq)`, and resumes at `seq + 1`.
8. **How would you scale to 100,000 concurrent fans?**  
   Pre-serialized UTF-8 frames, horizontal WS gateway fleet (10–20 nodes), Redis hot replay ring buffer, PG read replicas + PgBouncer, per-match channel sharding. *(See `docs/SCALABILITY.md`.)*
9. **What would break first at 100,000 fans?**  
   OS file descriptors / RAM on a single VM, PG connection pool during reconnect storms, single-process event loop fan-out latency, and chat moderation throughput.
10. **How do you control infrastructure and AI costs?**  
    Azure for Students free B1s/B2ats v2 compute (750 hrs/mo) + self-hosted PG/Redis/Caddy in Docker; Cloudflare Workers AI (`granite-4.0-h-micro`, 10k neurons/day free) with single-gen-per-ball + idle micro-batching; Groq/Gemini free tiers for low-QPS tasks. *(See `docs/AI_ARCHITECTURE.md` & `docs/DEPLOYMENT.md`.)*
11. **Why did you choose this technology stack?**  
    Node 24 native TS + Express 5 + `ws` (matches existing simulator & evaluator compatibility), PostgreSQL + Drizzle (ACID truth), Redis + BullMQ (fan-out, rate limit, async jobs), React + Vite + Tailwind (fast mobile-first PWA).
12. **Where did you use AI during development?**  
    Logged transparently in `docs/AI_USAGE.md`.
13. **How did you validate AI-generated code?**  
    Strict TypeScript (`tsc --noEmit`), MCC/ICC unit tests, 25,000-delivery invariant fuzz test, contract/integration tests, 50+ AI eval questions, and real load benchmarks.
14. **How do you guarantee cricket scoring correctness?**  
    Pure deterministic transition function separated from randomness & AI, integer `legal_balls`, unit tests for every MCC/ICC edge case, and seeded invariant fuzz testing.
15. **What are the current limitations?**  
    Updated honestly at the end of every phase in `docs/PROGRESS.md`.
