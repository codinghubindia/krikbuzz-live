# Krikbuzz Live

Real-time, mobile-first, AI-powered T20 cricket match centre built for **AccioJob India AI Open 2026**.

- **Live deployment:** https://krikbuzz-live.indonesiacentral.cloudapp.azure.com
- **Demo match ID:** `demo` (constant public ID; internal `gameId` increments across continuous looping T20 matches)
- **Delivery cadence:** `BALL_INTERVAL_MS=2500` (deadline-scheduled continuous loop forever, global monotonic `seq`)
- **Architecture:** Node.js 24 LTS · TypeScript · Express 5 · Native `ws` · PostgreSQL 17 · Drizzle ORM · Redis 7 · BullMQ · Argon2id · JWT (`jose`) · Zod · Web Push · React 19 · Vite 6 · Tailwind v4 · Zustand · TanStack Query · Recharts · Framer Motion · Caddy 2 · Docker Compose

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, data model, guarantees, and trade-offs.

---

## Feature Status

| Feature | Status | Notes |
| --- | :---: | --- |
| Continuous T20 simulator (`demo`, 2.5s deadline cadence, Super Overs, MCC rules) | **Live** | Seeded RNG, integer `legal_balls`, deadline scheduling, 25k-ball fuzz test |
| Live scoreboard & ball-by-ball feed | **Live** | Anime stadium UI, dynamic phase sky moods, score-roll digits, momentum estimate |
| Real-time WebSocket hub + gapless reconnect | **Live** | 2 stateless APIs, Redis Pub/Sub, PG outbox + watchdog, `REPLAYING → CATCHING_UP → LIVE`, separate frontend `lastContiguousSeq` + gap-fill |
| AI commentary & innings summaries | **Live** | Cloudflare Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`), BullMQ `ai-worker`, `AI_IDLE_MODE=batch`, placeholder template guard (`{BOWLER}`/`{BATTER}`/`{OUTCOME}`) + Groq/Gemini failover |
| Over predictions (`0-5` / `6-10` / `11+`, 10/3/0 scoring) | **Live** | Atomic wide/no-ball locking, void incomplete overs, live tracking meter |
| Live leaderboard & podium | **Live** | Real-time WS updates, streaks, accuracy, top-3 podium |
| Moderated fan chat | **Live** | Redis Lua `5 msgs / 10s` (`429`), English + Hinglish + fail-closed (`422`/`503`) |
| Ask the Match (grounded Q&A + typo/AI fallback) | **Live** | 3-tier funnel: 17 deterministic intents (`0` neurons) → slang/OSA typo normalizer → compact grounded AI fallback (15s cache, shared Redis `9,500`-neuron cap) |
| Auth & RBAC (Argon2id + JWT) | **Live** | Server-side `fan`/`admin`, env-only admin provisioning, rejects client `role` |
| Desktop fixed `Chat · Ask` rail + mobile bottom sheet | **Live** | Shared Zustand state, independent scrolling |
| Extras: SFX, Share Poster PNG, `Ctrl+K`, Offline PWA, Voice Ask | **Live** | Opt-in Web Audio, Canvas PNG, IndexedDB + build-time precached `sw.js`, mobile `Cached` badge |
| Web Push wicket alerts | **Live** | VAPID-signed, deduplicated per `seq`, auto-cleans expired endpoints (triggered by `simulator` & `/simulate` when `VAPID_*` keys are set) |

---

## Quick Start (Local Development — Zero Docker Needed)

```sh
# Terminal 1: Backend API + continuous T20 simulator (SQLite dev adapter)
cd backend
npm ci
npm run check
npm test
npm start

# Terminal 2: Mobile-first React + Vite PWA frontend
cd frontend
npm ci
npm run dev
```

Visit `http://localhost:5173`. All REST (`/api/*`) and native WebSocket (`/ws?matchId=demo`) requests proxy to `http://127.0.0.1:3000`.

## Full Production Stack (Docker Compose)

```sh
cp .env.example .env
# Fill in strong random values for POSTGRES_PASSWORD, JWT_SECRET (32+ chars),
# ADMIN_EMAIL, ADMIN_PASSWORD, and optional free-tier AI / VAPID keys.
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
```

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the **Azure for Students \$0 out-of-pocket** deployment guide (including 2 GiB swap for 1 GiB free VMs).

---

## Test Logins & Access

- **Public spectator access:** Live scoreboard, commentary, scorecard, rankings, and WebSocket stream require **no login**.
- **Demo fan login (for evaluators):** `ai@gmail.com` / `Password@123` (role: `fan`), or create your own account via `Sign in → Sign Up` / `POST /api/auth/signup` (role is always server-assigned as `fan`).
- **Admin account:** Provisioned strictly via `ADMIN_EMAIL` / `ADMIN_PASSWORD` environment variables (never hardcoded or committed to the repository). Required only for `POST /api/matches/:id/simulate` and `GET /api/admin/metrics`.

---

## Official API & WebSocket Contract

| Method | Endpoint | Auth |
| --- | --- | --- |
| `GET` | `/api/health` | Public (`{"status":"ok"}`) |
| `POST` | `/api/auth/signup` | Public (`{token, user}`, Argon2id, rejects client `role`) |
| `POST` | `/api/auth/login` | Public (`{token, user}`) |
| `GET` | `/api/matches` | Public |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public (native `ws`, ordered gapless replay + live handoff) |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT (`0-5`, `6-10`, `11+`; locks on delivery 1) |
| `GET` | `/api/matches/:id/leaderboard` | Public (optional Bearer JWT adds `me`) |
| `POST` | `/api/matches/:id/chat` | Bearer JWT (Redis `5/10s` → `429`, moderation → `422`/`503`) |
| `POST` | `/api/matches/:id/ask` | Bearer JWT (3-tier funnel: 17 intents → typo normalizer → grounded AI) |
| `POST` | `/api/matches/:id/simulate` | Bearer JWT (`admin` only) |

---

## Verification & Real Load Benchmarks

```sh
cd backend
npm test                                                           # 58/58 automated tests PASS
npm run probe:live -- --url https://krikbuzz-live.indonesiacentral.cloudapp.azure.com --clients 65 --rounds 6
npm run probe:live -- --url http://127.0.0.1 --clients 60 --rounds 5
npm run probe:live -- --url http://127.0.0.1 --clients 60 --rounds 7 --storm
npm run probe:live -- --url http://127.0.0.1 --clients 250 --rounds 5
npm run load:mixed -- --url http://127.0.0.1 --ws 100 --http 15 --duration 20
```

**Measured on live public Azure HTTPS/WSS (`https://krikbuzz-live.indonesiacentral.cloudapp.azure.com`):**
- **65 live clients (India ↔ Indonesia):** `390/390` delivered, `0` dup / `0` gap; live balls (`seq 35586–35590`) arrived in **`261–327 ms`** (`6–21 ms` spread across all 65 clients; `seq 35585` replayed cleanly via `?since=35584`).
- **Simulator cadence (last `99` balls at `game #148`, `seq #35,583`):** `min 2,317 ms`, **`median 2,501 ms`**, **`p95 2,504 ms`**, **`max 2,684 ms`**, **`0` over 3s**.

**Measured on live 7-container Docker Compose (`http://127.0.0.1`, Caddy → `api-1`/`api-2` → Redis 7 → PG 17):**
- **60 live clients:** `300/300` delivered, `0` dup / `0` gap, `avg 21.3 ms`, `p95 27 ms`, `max 28 ms` (`60/60 PASS`).
- **60 clients + reconnect storm (30 dropped at `seq=27`):** `420/420` delivered, `0` dup / `0` gap, `avg 15.3 ms`, `p95 29 ms`, `max 30 ms` (`60/60 PASS`).
- **250 live clients:** `1,250/1,250` delivered, `0` dup / `0` gap, `avg 21.9 ms`, `p95 34 ms`, `max 37 ms` (`250/250 PASS`).
- **Total RAM across all 7 containers:** **`339.04 MiB`**.
- **In-process WS load test:** `1,000` clients (`5,000/5,000`, `0` dup / `0` gap, `25 ms` max).

---

## AI Usage Summary

Built solo by Manjunatha N with AI assistance (Codex on initial simulation scaffold; Antigravity AI Assistant across phases, debugging, documentation, and UI polish). All tests, Docker runs, Cloudflare API fixes, and benchmarks were executed and verified locally. Full transparency log: [docs/AI_USAGE.md](docs/AI_USAGE.md).

---

## Documentation Index

- [Architecture Overview](ARCHITECTURE.md) · [Deep Dive](docs/ARCHITECTURE.md)
- [PRD & Traceability Matrix](docs/PRD.md)
- [Database Schema](docs/DATABASE_SCHEMA.md)
- [API & WebSocket Contract](docs/API_CONTRACT.md)
- [AI Architecture & Quota Math](docs/AI_ARCHITECTURE.md)
- [Engineering Decisions (ADR-001 to ADR-032)](docs/ENGINEERING_DECISIONS.md)
- [Edge Cases](docs/EDGE_CASES.md) · [Testing Strategy](docs/TESTING_STRATEGY.md) · [Scalability](docs/SCALABILITY.md)
- [Deployment (Azure for Students)](docs/DEPLOYMENT.md)
- [Technical Walkthrough Guide](docs/WALKTHROUGH.md)
- [AI Usage Log](docs/AI_USAGE.md) · [Progress Log](docs/PROGRESS.md)
