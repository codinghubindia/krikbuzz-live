# Krikbuzz Live — Progress Log

## Current Status
- **Active Phase:** Phase 10 — Deployment Packaging, CI Workflow & Final Documentation (**ALL PHASES 0–10 COMPLETE**)
- **Last Updated:** 2026-12-25

---

## Phase Tracker (Complete)

| Phase | Title | Status | Verification Evidence |
| --- | --- | :---: | --- |
| **0** | Repo inspection, baseline & docs | **Complete** | All 14 existing files read; baseline tests & SQLite benchmark; 14 docs created |
| **1** | Cricket engine & simulator modes | **Complete** | `packages/shared`, enriched stats, skill/pressure generator + `hitWicket`, `SimulatorRunner`, 20/20 tests PASS |
| **2** | PostgreSQL, migrations, Auth & RBAC | **Complete (live PG pending Docker)** | `schema.ts`, `0001_initial.sql`, `PgMatchRepository`, `PgUserRepository`, Argon2id + JWT + RBAC, 26/26 tests PASS |
| **3** | Realtime WS, Redis Pub/Sub & recovery | **Complete (live PG/Redis pending Docker)** | `WsGateway` 3-state machine, `RedisEventBus`, `RedisPresenceTracker`, `PgLeaderElector`, `OutboxRelay`, 33/33 tests PASS |
| **4** | Predictions & live leaderboard | **Complete (live PG pending Docker)** | `PredictionRepository` (PG + SQLite), atomic wide/NB lock, 10/3/0 scoring, void incomplete overs, live WS `leaderboard` |
| **5** | Fan chat, rate limit & AI moderation | **Complete (live Redis/AI mod key pending)** | `RedisChatRateLimiter` (Lua 5/10s), `ChatModerator` (English+Hinglish+fail-closed `503`), `ChatRepository`, 38/38 tests PASS |
| **6** | AI commentary, Ask the Match & summaries | **Complete (live AI keys & BullMQ Docker run pending)** | `AiGateway`, `CommentaryService`, `askTheMatch` (55/55 evals PASS), `InningsSummaryService`, `entry/worker.ts` (BullMQ), 43/43 tests PASS |
| **7** | Frontend design system & 11 screens | **Complete** | React 19 + Vite + Tailwind v4 + Zustand + TanStack Query + Recharts + Framer Motion; 11 screens + `routes/admin.ts` |
| **8** | Bonus: PWA, Web Push & Voice Ask | **Complete (VAPID keys pending live push)** | `manifest.webmanifest`, `sw.js`, `lib/idb.ts`, `push/service.ts` + `routes/push.ts`, Voice Ask + TTS, 45/45 tests PASS |
| **9** | Load tests, fault injection & optimization | **Complete (localhost loopback)** | `contract.test.ts`, **46/46 backend tests PASS**, Vite chunk-split (`2.87s`, `86.18 kB` gzip main), **1,000 WS load + 200 reconnect storm: 0 dupes, 0 gaps, 25 ms max** |
| **10** | Docker, Caddy, CI, Azure docs & walkthrough | **Complete** | `Dockerfile.{backend,frontend}`, `Caddyfile`, `docker-compose.yml` & `.prod.yml`, `.env.example`, `.github/workflows/ci.yml`, `README.md`, `WALKTHROUGH.md` finalized; compose YAML validated |

---

## Live Docker Stack Verification (2026-12-23 & 2026-12-25)

All 7 containers (`postgres:17-alpine`, `redis:7-alpine`, `api-1`, `api-2`, `simulator`, `ai-worker`, `caddy`) built, started healthy, and verified end-to-end:
- **Official 50-client live WebSocket probe (`npm run probe -- http://127.0.0.1`):** **`250/250` ordered (`seq 39..43`), `p95Ms: 21`, `maxMs: 22`** (full path: `simulator` → PG 17 TX → `outbox` → Redis 7 Pub/Sub → `api-1`/`api-2` → Caddy → 50 WS clients).
- **Leader resume verified:** Recreated `simulator-1` acquired PG advisory lock (`epoch=2`) and resumed seamlessly from `#35` without resetting `seq`.
- **BullMQ AI pipeline + live Cloudflare Workers AI verified (2026-12-25):**
  - `entry/simulator.ts` now enqueues `ai-commentary` (`ball-<seq>`) and `ai-summary` (`sum-<gameId>-<innings>`) jobs with bounded retention (`removeOnComplete`/`removeOnFail`) and dedicated `ioredis` (`maxRetriesPerRequest: null`) in both `simulator.ts` and `worker.ts`.
  - Fixed `CloudflareWorkersAiProvider` in `ai/gateway.ts` to parse `@cf/ibm-granite/granite-4.0-h-micro`'s OpenAI `result.choices[0].message.content` response shape (plus legacy `result.response`), strip optional JSON markdown fences, and read Cloudflare's reported `usage.neurons` (measured `0.0628` neurons for 21 in / 3 out tokens).
  - Real live output inspection caught hallucinations from terse JSON prompts (`"six"`/`"wicket"` on dot balls); switched `ai/commentary.ts` to explicit plain-English fact strings (`temperature: 0.15`) and tightened `validateCommentaryFacts()` (requires both bowler & batter names, strips score/over before digit checks, rejects unprompted wicket/boundary words).
  - **Live Docker proof (`source=ai provider=cloudflare`):** `seq 277..282` persisted with `status=ok`, `98–99` prompt tokens, `17–24` completion tokens, `728–2003 ms` latency; `seq 283..286` caught by fact-check and safely fell back to deterministic commentary. Both `ai_summaries` rows for Game 1 also persisted via the `ai-summary` queue (prior to the parser fix).
- **4 real production issues caught & fixed during live Docker test:**
  1. `env.ts`: Docker Compose passes `""` for unset `${VAR:-}` vars; added `emptyToUndefined` preprocessor so Zod optional validators pass cleanly (regression test added in `auth.test.ts`).
  2. `repositories.ts` + `server.ts` + routes: Added `getFreshState()` so stateless `api-1`/`api-2` always serve live PostgreSQL checkpoints instead of boot-time cached `seq: 0`.
  3. `migrate.ts`: Wrapped DDL migrations in `pg_advisory_lock(987654321)` so simultaneous container boots never race on `CREATE TABLE`.
  4. Added `.dockerignore` (cut Docker build context from `164.21 MB` → **`3.98 MB`**).

## Final Summary of Honest Pending External Verifications
Live Docker PostgreSQL, Redis, `api-1`/`api-2`, `simulator`, `ai-worker`, and Caddy are now **verified live locally**. Remaining optional external items:
1. **Free-tier AI keys:** Populate `CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_API_TOKEN`, `GROQ_API_KEY`, and/or `GEMINI_API_KEY` in `.env` to test live AI inference & real token/neuron usage.
2. **VAPID keys & HTTPS:** Run `npx web-push generate-vapid-keys` and set `VAPID_*` in `.env` for live background push alerts.
3. **Remote latency probe:** Run `node backend/scripts/probe.ts -- https://<your-domain>` after Azure VM deployment to measure true public internet + TLS latency.
4. **Git repository:** Run `git init` when ready to begin tracking commits.
