# Krikbuzz Live — Engineering Decisions (ADR Log)

---

## ADR-001: Preserve & Extend Existing Modular Node.js 24 TypeScript Simulator
- **Status:** Accepted
- **Context:** Workspace already contains a clean, tested T20 simulator running natively on Node.js `v24.19.0` (`erasableSyntaxOnly`, `node:test`, `node:sqlite`, Express 5, `ws`). `engine.test.ts` passes 12/12 including a 25,000-delivery invariant fuzz test.
- **Decision:** Keep the pure functional `deliver(state, outcome)` architecture and improve it incrementally rather than rewriting from scratch.
- **Consequences:** Low regression risk, clear separation between deterministic scoring rules (`engine.ts`) and tunable probabilities (`generator.ts`).

## ADR-002: Modular Monolith with 4 Runnable Entrypoints
- **Status:** Accepted
- **Context:** Solo student competition project targeting reliability, horizontal WS scaling (>= 2 backend instances), and low RAM footprint on an Azure for Students VM.
- **Decision:** Single TypeScript codebase (`packages/shared`, `backend`) compiled/run as `api` (x2), `simulator` (x1 active leader), and `worker` (x1).
- **Alternatives Considered:** Microservices (rejected — unnecessary network hops, schema drift, operational overhead on a 1–2 vCPU VM). Single monolithic process (rejected — cannot demonstrate multi-instance fan-out or isolate AI latency from ticks).

## ADR-003: PostgreSQL as Source of Truth + Redis Pub/Sub Strictly for Fan-Out
- **Status:** Accepted
- **Context:** Official contract demands gapless ordered replay across reconnects, restarts, and >= 2 server instances. Redis Pub/Sub is fire-and-forget and drops messages for disconnected subscribers.
- **Decision:** Every delivery is committed transactionally to PostgreSQL (`deliveries` + `event_outbox` + `match_checkpoints`) *before* publishing to Redis. Replays always read from PostgreSQL. A lightweight PG polling watchdog handles Redis outages.
- **Alternatives Considered:** Redis Streams only (rejected — extra memory cost and weaker relational consistency with predictions/leaderboard). SQLite only (rejected — single-writer limitation prevents true multi-instance deployments).

## ADR-004: Native WebSocket (`ws`) — No Socket.IO
- **Status:** Accepted
- **Context:** Official contract requires compatibility with standard WebSocket clients at `/ws?matchId=<id>&since=<seq>`.
- **Decision:** Use `ws` attached to Node HTTP `upgrade`, with explicit 3-state replay machine (`REPLAYING` → `CATCHING_UP` → `LIVE`), ping/pong heartbeats, and `bufferedAmount` backpressure.

## ADR-005: Integer Legal Delivery Counts (Never Decimal Overs)
- **Status:** Accepted
- **Context:** Adding `0.1` floats (`0.5 + 0.1 = 0.6` instead of `1.0`, plus IEEE 754 precision errors) corrupts run rates, bowling econ, and over transitions.
- **Decision:** Store `legal_balls` as `INTEGER` everywhere in DB and engine state. Compute display strings (`"3.4"`) and run rates (`(runs * 6) / legal_balls`) at read time only.

## ADR-006: Single-Leader Fenced Simulation via PostgreSQL Advisory Lock
- **Status:** Accepted
- **Context:** Two active simulators emitting balls for `demo` would cause duplicate `seq` values or corrupted match state.
- **Decision:** Use PostgreSQL session advisory lock (`pg_try_advisory_lock`) paired with an incrementing `fencing_epoch` in `simulator_leases` checked inside every commit transaction.
- **Alternatives Considered:** Redis Redlock (rejected — clock-drift edge cases and violates PG-as-source-of-truth principle).

## ADR-007: Transactional Prediction Locking & Idempotent Settlement
- **Status:** Accepted
- **Context:** Race conditions occur when a user submits a prediction concurrently with the first delivery (including a wide or no-ball), or submits duplicate HTTP requests simultaneously.
- **Decision:** Enforce `UNIQUE (user_id, game_id, innings, over_number)` in PG and serialize prediction writes against simulator ticks using a row lock (`SELECT ... FOR UPDATE` on `games` / `overs` state) so a prediction can never commit after `delivery_in_over >= 1` is committed. Settlement runs in the over-completion TX with `UNIQUE (prediction_id)` on `prediction_results`.

## ADR-008: Deterministic Grounding for *Ask the Match*
- **Status:** Accepted
- **Context:** LLMs hallucinate cricket stats, strike rates, and economy figures when fed raw JSON dumps or asked to write SQL directly.
- **Decision:** Route questions through structured intent detection → parameter validation → allowlisted parameterized PG query/stats functions → deterministic response rendering from verified numbers (optional LLM phrasing strictly checked against source numbers). Refuse unsupported questions and prompt injections. Include `seq` and `gameId` used.

## ADR-009: Zero-Budget AI Provider Strategy
- **Status:** Accepted
- **Context:** Student budget is strictly \$0. At `2.7s/ball`, the simulator creates ~32,000 deliveries/day.
- **Decision:** Abstract providers behind a common interface: **Cloudflare Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`)** primary, **Groq** and **Gemini API free tier** as secondary/specialized fallbacks. Never generate commentary per viewer (always 1 per delivery, cached & broadcast). Use low-latency single-ball generation when viewers are connected and micro-batching when idle to stretch free daily quotas. See `docs/AI_ARCHITECTURE.md` for verified 2026 neuron/token math.

## ADR-010: Fail-Closed Chat Moderation
- **Status:** Accepted
- **Context:** Requirement explicitly forbids broadcasting unmoderated messages and mandates HTTP `422` for abuse and safe failure on provider outage.
- **Decision:** Run fast local rule/lexicon check (English + Hinglish patterns) first (free, sub-ms, blocks obvious abuse immediately without spending AI tokens), then run AI moderation for nuanced text. If the AI moderation provider is unavailable and circuit is open, reject with `503 Service Unavailable` rather than publishing unmoderated text.

## ADR-011: Argon2id + JWT Bearer + Env-Only Admin Provisioning
- **Status:** Accepted
- **Context:** OWASP-recommended password hashing, stateless API scaling, and zero client-controlled privilege escalation.
- **Decision:** Hash passwords with Argon2id (memory-hard), issue short-lived HS256 JWTs (`expiresIn` configurable, e.g. `24h`), strip/reject `role` in signup schema, and upsert admin account only from server env vars on bootstrap.

## ADR-012: Void Incomplete Overs for Predictions
- **Status:** Accepted
- **Context:** If an innings ends mid-over (all-out or chase completed at e.g. `17.3` overs), the over never produces 6 legal deliveries.
- **Decision:** Mark all `open`/`locked` predictions for incomplete overs as `void` (0 points, excluded from accuracy denominator and streak breaks), matching competition guidance and preserving fairness.

## ADR-013: Zero-Dependency `packages/shared` Package
- **Status:** Accepted (Phase 1)
- **Context:** Both backend (`api`, `simulator`, `worker`) and future frontend (`React`/`Vite`) need identical cricket types, display helpers (`overs`, `rate`, `strikeRate`, `bucket`), and prediction scoring math (`10`/`3`/`0`) without drift or build-step friction.
- **Decision:** Place pure TypeScript (`erasableSyntaxOnly`) types and helpers in `packages/shared/src/cricket.ts` with zero external dependencies so Node.js 24 runs them natively via direct relative imports.

## ADR-014: Self-Scheduling `SimulatorRunner` with `continuous` & `demand` Modes
- **Status:** Accepted (Phase 1)
- **Context:** `setInterval` in `main.ts` can overlap ticks if database writes stall. The specification also requires two operating modes: mandatory `continuous` (default) and optional `demand` (idle when no viewers remain after finishing the current match, with configurable grace period).
- **Decision:** Encapsulate scheduling inside `SimulatorRunner` using `setTimeout` scheduled **after** each tick completes plus an `inFlight` guard, injectable `Scheduler` for instant deterministic unit tests, and strict env validation via `loadSimulatorConfig`.

## ADR-015: Exact Statistical Accounting Invariants in `engine.ts`
- **Status:** Accepted (Phase 1)
- **Context:** *Ask the Match* and scorecards require consistent definitions of dot balls, partnerships, dismissals, and physically completed runs.
- **Decision:** Enforce exact invariants verified on every delivery of the 25,000-ball fuzz test:
  - `partnership.balls` counts legal deliveries (`sum(partnerships.balls) === innings.legalBalls`).
  - `completedPhysicalRuns` strictly excludes automatic extras and boundary allowances (`4`/`6`).
  - `batters[out].dismissedBy` records the bowler who delivered the wicket ball, while `creditedToBowler` is `false` for run-outs (`sum(bowlers.wickets) + uncreditedFoW === innings.wickets`).
  - `innings.dotBalls` = legal deliveries with 0 total runs; `bowler.dots` = legal deliveries with 0 charged runs; `batter.dots` = balls faced (excl. wides) with 0 bat runs.
  - `allPartnerships(card)` deduplicates when the final wicket closes the innings simultaneously (bug caught and fixed by the 25k fuzz test).

## ADR-016: Versioned SQL Migrations + Drizzle Schema (Zero `drizzle-kit` Runtime Bloat)
- **Status:** Accepted (Phase 2)
- **Context:** Production containers and automated tests need fast, deterministic, idempotent schema creation with CHECK constraints, partial indexes (`WHERE published_at IS NULL`), and `lower(email)` functional unique indexes.
- **Decision:** Keep the complete typed Drizzle schema in `backend/src/db/schema.ts` for queries/types, and execute versioned SQL migrations (`backend/src/db/migrations/0001_initial.sql`) via `backend/src/db/migrate.ts` tracked in `schema_migrations`.

## ADR-017: `argon2` (Argon2id) + `jose` (HS256 JWT) + Native Node 24 Env Loading
- **Status:** Accepted (Phase 2)
- **Context:** Secure password hashing and standards-compliant JWT verification without unnecessary dependencies (`dotenv` omitted since Node 24 supports `--env-file`).
- **Decision:** Use Argon2id (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`) and `jose` HS256 JWTs with strict `issuer`, `audience`, `algorithm` whitelist, and configurable expiry (`JWT_EXPIRES_IN`, default `24h`). In `NODE_ENV=production`, `loadConfig()` refuses to start unless `JWT_SECRET` is ≥ 32 chars and PostgreSQL `DATABASE_URL` is configured.

## ADR-018: Strict Signup Schema & Env-Only Admin Provisioning
- **Status:** Accepted (Phase 2)
- **Context:** Competition requires zero client-controlled admin role assignment and zero hardcoded credentials.
- **Decision:** `POST /api/auth/signup` uses Zod `.strict()` (rejects unknown fields like `"role": "admin"` with `400`) and unconditionally assigns `role: 'fan'`. Admin accounts are provisioned solely from `ADMIN_EMAIL` + `ADMIN_PASSWORD` env vars via `provisionAdminFromEnv()`. Password hashes are never selected or serialized in API responses.

## ADR-019: 3-State WebSocket Replay Machine + PG Polling Watchdog
- **Status:** Accepted (Phase 3)
- **Context:** Single-process synchronous catch-up breaks with async PostgreSQL reads + Redis Pub/Sub across multiple API instances. Redis Pub/Sub can also silently drop messages during brief disconnects.
- **Decision:** Every WebSocket connection enters `REPLAYING` immediately *before* any async DB read, buffering incoming live `ball` events keyed by `seq` and non-ball side events separately. It streams DB rows in 128-row batches, drops duplicates (`seq <= lastSentSeq`), transitions to `CATCHING_UP` on any gap (`seq > lastSentSeq + 1`), drains contiguous buffered balls synchronously, and switches to `LIVE`. A 1.5s DB polling watchdog recovers missed live deliveries if Redis Pub/Sub drops.

## ADR-020: Separate Redis Pub/Sub Clients & Non-Blocking `SCAN` Presence
- **Status:** Accepted (Phase 3)
- **Context:** Redis requires a dedicated connection in subscriber mode (cannot issue `PUBLISH`/`SET`/`SCAN` on the same client). Calling `KEYS` blocks Redis under large keyspaces.
- **Decision:** `RedisEventBus` uses separate `pub` and `sub` `ioredis` clients with reconnect backoff and health tracking. `RedisPresenceTracker` uses expiring per-instance keys (`presence:<matchId>:<instanceId>`) enumerated via non-blocking `SCAN`.

## ADR-021: Fenced PG Advisory Lock & Durable `OutboxRelay`
- **Status:** Accepted (Phase 3)
- **Context:** Duplicate simulator processes cause split-brain sequences; crashes between DB `COMMIT` and Redis `PUBLISH` cause silent live stalls.
- **Decision:** `PgLeaderElector` pairs a session-level PostgreSQL advisory lock (`pg_try_advisory_lock`) with an incrementing `fencing_epoch` in `simulator_leases`. `OutboxRelay` drains unpublished `event_outbox` rows on leader acquisition and after every tick.

## ADR-022: Immediate Live Ball Broadcast & Serialized Prediction Locking
- **Status:** Accepted (Phase 4)
- **Context:** Predictions must lock immediately when delivery 1 occurs (even a wide/no-ball) and settle once without duplicates, while never adding latency to the `< 1s` live `ball` fan-out path.
- **Decision:** `PgPredictionRepository.submit()` locks `match_checkpoints` (`FOR UPDATE`) and checks `inOver === 0` plus `UNIQUE (user_id, game_id, innings, over_number)` to eliminate race conditions. Settlement uses `UNIQUE (prediction_id)` (`ON CONFLICT DO NOTHING`) inside a single transaction. On `server.ts`, the `ball` frame publishes to `EventBus` **before** awaiting prediction settlement so score delivery is never delayed.

## ADR-023: Atomic Redis Sorted-Set Lua Script for Rolling 5/10s Chat Limit
- **Status:** Accepted (Phase 5)
- **Context:** Fixed-window counters allow burst abuse (5 messages at 00:09 + 5 at 00:11 = 10 in 2 seconds). Separate `ZCARD`/`ZADD` round-trips introduce race conditions across multiple API instances.
- **Decision:** Implement `RedisChatRateLimiter` with a single atomic Lua script (`ZREMRANGEBYSCORE` → `ZCARD` → `ZADD` → `PEXPIRE`) ensuring an exact rolling 10-second window across `api-1` and `api-2`.

## ADR-024: Two-Tier Fail-Closed Chat Moderation
- **Status:** Accepted (Phase 5)
- **Context:** Abusive English/Hinglish text must be blocked (`422`), and unmoderated messages must NEVER be broadcast if the moderation provider fails.
- **Decision:** Normalize obfuscations (zero-width chars, leetspeak, elongated repeats, punctuation splitting), run local English+Hinglish+spam rules (0 tokens, `< 1ms`), then call the optional `ModerationProvider`. Any provider error/timeout throws `ModerationUnavailableError` and returns `503` without persisting or publishing.

## ADR-025: Provider-Independent `AiGateway` with Circuit Breakers & Daily Neuron Budget
- **Status:** Accepted (Phase 6)
- **Context:** Student budget is strictly \$0. At ~32,000 deliveries/day, free tiers differ sharply (Cloudflare 10k neurons/day, Groq ~1k RPD, Gemini ~500 RPD), and providers periodically return `429` or time out.
- **Decision:** Abstract `CloudflareWorkersAiProvider`, `GroqProvider`, and `GeminiProvider` behind `AiGateway` with per-provider `CircuitBreaker` (`closed` → `open` → `half_open`), retry backoff, UTC-resetting `DailyQuotaTracker` (default `9500` neuron cap), and persistent `ai_usage_records` telemetry. Deterministic fallback lines are explicitly tagged `source: 'fallback'`.

## ADR-026: Idle Micro-Batching & Fact Validation for Per-Delivery Commentary
- **Status:** Accepted (Phase 6)
- **Context:** Naive single-ball verbose prompts consume ~31,898 neurons/day (>3× Cloudflare's 10k free limit). LLMs can also hallucinate player names, fours, sixes, or wickets.
- **Decision:** Generate commentary once per delivery (never per viewer). Use single-ball mode only when `activeViewers > 0` and micro-batch (default 8 balls/call) when idle. Run `validateCommentaryFacts()` on every AI line, rejecting lines with uninvolved player names or false boundary/wicket claims.

## ADR-027: Deterministic Tool-Routed *Ask the Match* & Strict 3-Highlight Summary Verification
- **Status:** Accepted (Phase 6)
- **Context:** Letting LLMs generate SQL or compute strike rates causes hallucinations, SQL injection risks, and cross-match leaks.
- **Decision:** Route questions through injection/future filters → allowlisted intent extraction (with follow-up coreference from `history`) → deterministic answer rendering from the live match snapshot bound to `gameId` + `seq`. Validate innings summaries with Zod tuple (`length === 3`) and `verifyNumericClaims()`.

## ADR-028: Frontend State Split (Zustand for Live Stream + TanStack Query for REST)
- **Status:** Accepted (Phase 7)
- **Context:** Mixing high-frequency WebSocket `ball` events with REST caching inside a single state layer causes redundant re-renders and stale overwrites.
- **Decision:** Keep live stream state (`lastAppliedSeq`, `balls`, `commentary`, `chatMessages`, `leaderboard`, `connection`, `celebration`) in **Zustand** with strict `seq` deduplication, and use **TanStack Query** for polling/caching REST endpoints (`summaries`, `leaderboard`, `my-predictions`, `admin-metrics`).

## ADR-029: Honest Client-Measured Latency Telemetry
- **Status:** Accepted (Phase 7)
- **Context:** Server-side publish timing alone does not measure end-to-end delivery latency experienced by users.
- **Decision:** Sample `Date.now() - ball.timestamp` on every 5th live delivery inside `useLiveSocket`, POST to `/api/matches/demo/client-latency` (ring buffer of 500 samples), and display `avg`, `p95`, and `max` on the protected Admin dashboard explicitly labeled as browser-reported client samples.

## ADR-030: Bonus Features — PWA/IndexedDB, VAPID Dedup, & Editable Voice Transcript
- **Status:** Accepted (Phase 8)
- **Context:** Bonus features must degrade gracefully on unsupported devices, never leak auth tokens into service-worker caches, never send duplicate wicket pushes, and keep voice input trustworthy.
- **Decision:**
  - `sw.js` caches only the app shell and explicitly bypasses `/api/*` and `/ws`. IndexedDB persists the latest match snapshot with `savedAt` timestamp for offline view + `CACHED` badge.
  - `PushNotificationService` tracks `last_sent_seq` per subscription to prevent duplicate wicket alerts and auto-deletes expired `404`/`410` endpoints.
  - `VoiceAskControls` populates the editable input field (never auto-submitting blindly) so users can fix speech-recognition errors before calling `/ask`, and falls back cleanly when Web Speech API is absent.

## ADR-031: Vite Manual Chunk Splitting & Dedicated Native WS Load Harness
- **Status:** Accepted (Phase 9)
- **Context:** Single JS bundle (`886 kB` raw) exceeded Vite's 500 kB chunk warning and forced mobile browsers to re-download Recharts/Motion on every app code change. Also needed reproducible load-test evidence up to 1,000 concurrent WS clients.
- **Decision:** Split vendor chunks (`charts`, `motion`, `query`), bringing the main app chunk to `293.37 kB` (`86.18 kB` gzip) with zero Vite warnings. Built `backend/scripts/load-test.ts` testing 50/100/500/1,000 clients + 200-client reconnect storm with strict 0-duplicate / 0-gap assertions.

## ADR-032: Multi-Stage Docker + Caddy 2 Automatic TLS + Azure 1 GiB Tuning
- **Status:** Accepted (Phase 10)
- **Context:** Azure for Students free VMs (`B1s` / `B2ats v2`) provide 1 GiB RAM, and competition requires HTTPS/WSS load-balanced across >= 2 API instances on a \$0 cash budget.
- **Decision:** Use `node:24-slim` non-root backend images (no TS build step needed!), `caddy:2-alpine` serving the built Vite PWA + load-balancing `/api/*` (`round_robin` w/ health checks) and `/ws*` (`least_conn`), and cap Postgres (`shared_buffers=128MB`, `max_connections=40`), Redis (`maxmemory 64mb`), and Node heaps (`--max-old-space-size=96` in `docker-compose.prod.yml`) alongside a 2 GiB host swap file.
