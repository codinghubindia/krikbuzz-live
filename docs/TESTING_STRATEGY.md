# Krikbuzz Live — Testing Strategy & Phase 0 Baseline

## 1. Phase 0 Verified Baseline (Executed 2026-12-22)

**Environment:** Windows, Node.js `v24.19.0`, npm `11.17.0` (`backend/node_modules` **not yet installed**; Docker CLI installed).

| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| TypeScript check | `npm run check` (`tsc --noEmit`) | Blocked | `tsc` missing until `npm ci` approved |
| Engine tests | `node --test test/engine.test.ts` | **12 / 12 PASS** | `duration_ms: 4603.93` (25k fuzz test took `3836.96 ms`, ~6,515 balls/s) |
| Server/WS tests | `node --test test/server.test.ts` | Blocked | `ws` missing until `npm ci` approved |
| Seeded demo | `node scripts/play.ts 42 5` | **PASS** | Game 1: IND won by 15 runs (matches README); Game 4: Super Over (IND won by 5 runs) |
| `store.tick()` (in-memory SQLite) | Node `perf_hooks` (n=1000) | `avg 0.192 ms` | `p50 0.132`, `p95 0.500`, `p99 0.875`, `max 4.212` |
| `store.tick()` (WAL disk SQLite) | Node `perf_hooks` (n=500) | `avg 1.609 ms` | `p50 1.493`, `p95 2.926`, `p99 3.656`, `max 5.289` |

*No benchmark numbers above are estimated; all are direct measurements from this workspace.*

## 1.1 Phase 9 Measured WebSocket Load Benchmarks (2026-12-23)

**Environment:** Windows, Node.js `v24.19.0`, localhost loopback, in-memory SQLite + `InProcessEventBus` (`backend/scripts/load-test.ts`). *Not public internet / TLS / Docker PG / Redis latency.*

| Tier | Clients | Rounds | Delivered | Duplicates | Gaps | Avg ms | P50 ms | P95 ms | P99 ms | Max ms | RSS MB | Heap MB |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Standard | 50 | 5 | 250 / 250 | 0 | 0 | 2.74 | 3 | 5 | 6 | 6 | 103.9 | 34.4 |
| Standard | 100 | 5 | 500 / 500 | 0 | 0 | 3.77 | 4 | 5 | 5 | 6 | 108.9 | 31.7 |
| Standard | 500 | 5 | 2,500 / 2,500 | 0 | 0 | 9.75 | 10 | 12 | 13 | 14 | 122.1 | 40.7 |
| Standard | 1,000 | 5 | 5,000 / 5,000 | 0 | 0 | 16.24 | 16 | 22 | 24 | 25 | 143.7 | 36.7 |
| Reconnect Storm | 200 (100 dropped & rejoined) | 6 | 1,200 / 1,200 | 0 | 0 | 7.19 | 5 | 30 | 33 | 33 | 121.5 | 34.2 |

*(All 46/46 backend tests incl. `contract.test.ts` pass.)*

## 1.2 Live Multi-Container Docker Probe (2026-12-23)

Full stack (`simulator-1` → PostgreSQL 17 TX → `event_outbox` → Redis 7 Pub/Sub → `api-1` + `api-2` → Caddy 2 → 50 WS clients):
- Command: `npm run probe -- http://127.0.0.1`
- Result: **`clients: 50`, `rounds: 5`, `received: 250`, `first: 39`, `last: 43`, `p95Ms: 21`, `maxMs: 22`** (local Docker bridge; public internet latency must still be re-measured after cloud deployment).

---

## 2. Test Pyramid & Suites (Phases 1–9)

```mermaid
flowchart TB
    E2E["Playwright E2E & Load Tests\n(Mobile/Desktop, 50–1000 WS, Fault Injection)"]
    AI["AI Evaluation Suite\n(50+ Grounded Q&A, Injection, Numerical Checks)"]
    INT["Integration & Contract Tests\n(PG + Redis + 2 API Instances + Simulator)"]
    UNIT["Unit & Invariant Tests\n(Cricket Laws, Fuzz, Auth, Scoring, Limiter)"]

    UNIT --> INT --> AI --> E2E
```

### 2.1 Cricket Engine Unit & Fuzz Tests (Node test runner)
- All 12 existing tests preserved.
- Added: consecutive wides, wide boundary (`extraRuns: 4` vs `need=2`), `hitWicket` (legal/NB/free-hit/wide), 3+ Super Overs, bowler dismissal attribution, FoW ordering, partnership runs+balls, 2-batter remaining SO case, seeded determinism across 25,000+ deliveries.

### 2.2 Auth & RBAC Integration Tests
- Signup (`201`), duplicate email case-insensitive (`409`), weak password/invalid email (`400`), client sending `"role": "admin"` (rejected/ignored → remains `fan`), login wrong password (`401`), missing/expired/tampered JWT (`401`), `fan` hitting `POST /api/matches/demo/simulate` (`403`), `admin` hitting simulate (`200`), password hash absent from all responses.

### 2.3 Real-Time WebSocket & Recovery Tests
- Official contract shape (`type: 'ball'`, increasing integer `seq`).
- Replay from `since=N` while live deliveries occur simultaneously (zero gap, zero dup).
- Reconnection across match boundary (`gameId 1 → 2`).
- Two API instances behind test router + Redis Pub/Sub: disconnect from Instance 1, reconnect to Instance 2.
- Kill & restart simulator mid-game: resumes cleanly at `max(seq)+1`.
- Pause Redis briefly: watchdog continues delivering via PG fallback, resumes Pub/Sub cleanly.
- Slow consumer (`bufferedAmount > 1 MiB`) terminated cleanly without stalling other clients.
- Load tiers: **50**, **100**, **500**, and **1,000** concurrent WS clients (as local RAM/OS permits). Record client count, duration, avg, P95, P99, max latency, memory, and 0 missing/dup guarantee.

### 2.4 Predictions & Leaderboard Tests
- Duplicate HTTP request & 10 concurrent parallel requests → exactly 1 succeeds (`201`), 9 get `409`.
- Prediction submitted after delivery 1 wide or no-ball → `409`.
- Over runs including extras decide bucket (`0-5`, `6-10`, `11+`).
- Scoring: exact `10`, adjacent `3`, far `0`, incomplete over `void`.
- Duplicate settlement prevention & restart during over boundary.
- Leaderboard rank tie-breaking & streak continuity across match rollover.

### 2.5 Fan Chat & Moderation Tests
- 5 messages inside rolling 10s succeed; 6th returns `429` with `Retry-After`.
- Distributed rate limiting across 2 API instances (3 on API-1 + 2 on API-2 = ok, 3rd on API-2 = `429`).
- English & Hinglish abuse returns `422` and NEVER appears on WS or DB.
- Moderation provider unavailable returns `503` and NEVER broadcasts unmoderated text.
- XSS strings escaped safely.

### 2.6 AI Grounded Evaluation Suite (`tests/ai-eval/`)
- Reproducible dataset of **50+ questions** spanning: highest scorer, most wickets, sixes, current partnership, RRR, highest strike rate, best economy, runs in last 5 overs, previous over summary, who dismissed player X, most expensive over, dot balls, runs needed, match situation, compare 2 batters/bowlers, contextual follow-ups.
- Adversarial set: prompt injection attempts, cross-match probe, unsupported future predictions, stale `seq` awareness.
- Commentary validation: assert zero hallucinated player names or wrong run deltas.
- Provider quota exhaustion & circuit breaker recovery verified with deterministic test doubles (and live free-tier smoke tests once user supplies keys).

### 2.7 Frontend E2E (Playwright)
- Mobile (390×844) & desktop (1440×900) layouts, no horizontal overflow.
- Live score updates, prediction lock countdown, chat send/rate-limit error, Ask the Match flow, theme toggle, keyboard navigation.
- Offline mode: reload renders cached IndexedDB scorecard with stale timestamp banner; reconnect syncs automatically.

---

## 3. Honesty & Reporting Rules
- Every benchmark report MUST record: hardware/OS, local vs remote, sample size, duration, avg/P95/P99/max latency, errors, and known limitations (e.g., localhost loopback latency is NOT public internet latency).
- Test doubles used in CI for external AI providers are clearly labeled; live AI verification status is tracked separately in `docs/PROGRESS.md`.
