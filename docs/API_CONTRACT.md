# Krikbuzz Live — API & WebSocket Contract

> **Rule:** Official competition endpoint paths, HTTP methods, and required request/response fields MUST NOT be altered. Additional endpoints and optional fields are permitted and documented clearly below.

---

## 1. Mandatory Official Endpoints

| Method | Path | Auth | Status Codes |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | `200` |
| `POST` | `/api/auth/signup` | Public | `201`, `400`, `409`, `429` |
| `POST` | `/api/auth/login` | Public | `200`, `400`, `401`, `429` |
| `GET` | `/api/matches` | Public | `200` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `200`, `400`, `404` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | `101`, `400` |
| `POST` | `/api/matches/:id/predictions` | Bearer JWT (`fan`/`admin`) | `201`, `400`, `401`, `404`, `409` |
| `GET` | `/api/matches/:id/leaderboard` | Public | `200`, `404` |
| `POST` | `/api/matches/:id/chat` | Bearer JWT (`fan`/`admin`) | `201`, `400`, `401`, `404`, `422`, `429`, `503` |
| `POST` | `/api/matches/:id/ask` | Bearer JWT (`fan`/`admin`) | `200`, `400`, `401`, `404`, `429` |
| `POST` | `/api/matches/:id/simulate` | Bearer JWT (`admin`) | `200`, `401`, `403`, `404` |

### Exact Schemas

#### `GET /api/health`
```json
{ "status": "ok" }
```
*(Optional diagnostic endpoint `GET /api/health/ready` reports DB, Redis, and simulator status without polluting `/api/health`.)*

#### `POST /api/auth/signup`
Request:
```json
{ "email": "fan@example.com", "password": "strong-password", "name": "Aarav" }
```
Response (`201 Created`):
```json
{
  "token": "<jwt>",
  "user": { "id": "uuid", "email": "fan@example.com", "name": "Aarav", "role": "fan" }
}
```
*Note: Any client-supplied `role` field is stripped/ignored (strict Zod schema rejects unknown privilege fields).*

#### `POST /api/auth/login`
Request:
```json
{ "email": "fan@example.com", "password": "strong-password" }
```
Response (`200 OK`):
```json
{
  "token": "<jwt>",
  "user": { "id": "uuid", "email": "fan@example.com", "name": "Aarav", "role": "fan" }
}
```
Use `Authorization: Bearer <token>` on protected requests. Password hashes are NEVER returned.

#### `GET /api/matches`
```json
{
  "matches": [
    {
      "id": "demo",
      "gameId": 1,
      "seq": 142,
      "teams": ["IND", "AUS"],
      "result": null,
      "innings": 2,
      "team": "AUS",
      "score": {
        "runs": 28,
        "wickets": 1,
        "legalBalls": 14,
        "overs": "2.2",
        "runRate": 12,
        "target": 179,
        "needed": 151,
        "ballsRemaining": 106,
        "requiredRate": 8.55
      },
      "inningsComplete": false
    }
  ]
}
```

#### `GET /api/matches/:id/balls?since=<seq>`
- Streams every committed delivery where `seq > since` in ascending `seq` order.
- If `since` is omitted, defaults to `0`. Negative/non-integer/unsafe values return `400`.
```json
{
  "balls": [
    {
      "type": "ball",
      "matchId": "demo",
      "seq": 123,
      "gameId": 1,
      "innings": 1,
      "superOver": 0,
      "team": "IND",
      "phase": "death",
      "over": 20,
      "ball": 4,
      "deliveryInOver": 4,
      "batter": "Axar",
      "nonStriker": "Hardik",
      "bowler": "Hazlewood",
      "isLegal": true,
      "isFreeHit": false,
      "nextFreeHit": false,
      "runs": 4,
      "batterRuns": 4,
      "extras": 0,
      "extraType": null,
      "charged": 4,
      "isWicket": false,
      "wicket": null,
      "dismissed": null,
      "overRuns": 11,
      "overComplete": false,
      "bucket": null,
      "score": { "...": "..." },
      "nextStriker": "Axar",
      "inningsComplete": false,
      "result": null,
      "timestamp": 1766400000000
    }
  ]
}
```

#### `POST /api/matches/:id/predictions`
Request:
```json
{ "innings": 1, "over": 5, "bucket": "6-10" }
```
Allowed `bucket`: `"0-5" | "6-10" | "11+"`.  
Response (`201 Created`):
```json
{
  "prediction": {
    "id": "uuid",
    "gameId": 1,
    "innings": 1,
    "over": 5,
    "bucket": "6-10",
    "status": "open",
    "submittedAt": "2026-12-22T17:00:00.000Z"
  }
}
```
Errors: `409 Conflict` if over already started (`deliveryInOver >= 1`, including wide/no-ball), over completed, wrong innings, or duplicate submission for `(userId, gameId, innings, over)`.

#### `GET /api/matches/:id/leaderboard`
```json
{
  "matchId": "demo",
  "leaderboard": [
    {
      "rank": 1,
      "userId": "uuid",
      "name": "Aarav",
      "points": 43,
      "predictions": 6,
      "exactHits": 4,
      "adjacentHits": 1,
      "accuracy": 66.7,
      "currentStreak": 3,
      "bestStreak": 4
    }
  ],
  "me": null
}
```
*(If valid Bearer JWT is sent, `me` contains the caller's standing even if outside top 50.)*

#### `POST /api/matches/:id/chat`
Request:
```json
{ "text": "What a shot!" }
```
*(Optional `clientMsgId` for idempotency.)*  
Response (`201 Created`):
```json
{
  "message": {
    "id": "uuid",
    "matchId": "demo",
    "userId": "uuid",
    "userName": "Aarav",
    "text": "What a shot!",
    "createdAt": "2026-12-22T17:00:00.000Z"
  }
}
```
Errors:
- `429 Too Many Requests` (> 5 messages in rolling 10s window; includes `Retry-After` header)
- `422 Unprocessable Entity` (blocked by moderation; never persisted or broadcast)
- `503 Service Unavailable` (moderation provider down; fail-closed)

#### `POST /api/matches/:id/ask`
Request:
```json
{ "question": "Who is the highest scorer?" }
```
*(Optional `history` array of prior Q&A turns for contextual follow-ups.)*  
Response (`200 OK`):
```json
{
  "answer": "In the current game (#1), Rohit leads IND with 48 runs off 27 balls (SR 177.78) as of ball #62.",
  "seq": 62,
  "gameId": 1,
  "intent": "highest_scorer",
  "verified": true,
  "source": "deterministic"
}
```

#### `POST /api/matches/:id/simulate` (Admin Only)
Advances the simulation by one committed delivery (respecting leader/transaction safety). Returns `401` if unauthenticated, `403` if `role !== 'admin'`, `200` with `{ "ball": { ... } }` on success.

---

## 2. WebSocket Protocol

URL: `ws://<host>/ws?matchId=<id>&since=<seq>` (or `wss://` in production).  
**Standard `ws` protocol only — no Socket.IO required.**

### Optional `since` Behavior
- Omitted: Starts live from current `seq` (no historical flood).
- `since=N`: Replays every delivery with `seq > N` in ascending order, then seamlessly streams live deliveries without gaps or duplicates.

### Event Types
Every message is a JSON object with a `type` discriminator:

| `type` | Required Fields | Notes |
| --- | --- | --- |
| `ball` | `seq`, `matchId`, `gameId`, `innings`, `over`, `ball`, `deliveryInOver`, `runs`, `score`, `timestamp`, ... | **Official mandatory contract.** Increasing integer `seq`. |
| `commentary` | `seq`, `gameId`, `text`, `source` (`'ai'\|'fallback'`), `provider` | Async enrichment attached to a prior `ball.seq` |
| `scoreboard` | `seq`, `gameId`, `cards`, `score`, `partnership`, `fallOfWickets` | Lightweight snapshot sync update |
| `wicket` | `seq`, `gameId`, `dismissed`, `wicket`, `bowler`, `score` | Triggers UI animation & push alerts |
| `predictionLocked` | `gameId`, `innings`, `over`, `seq` | Fired when `deliveryInOver === 1` |
| `predictionResult` | `gameId`, `innings`, `over`, `actualRuns`, `bucket`, `voided` | Fired on over completion (or incomplete innings end) |
| `leaderboard` | `matchId`, `seq`, `top` | Updated top standings after settlement |
| `chat` | `id`, `userId`, `userName`, `text`, `createdAt` | Only pre-moderated approved messages |
| `inningsComplete` | `seq`, `gameId`, `innings`, `score`, `summary?` | Triggers innings summary job & UI transition |
| `matchComplete` | `seq`, `gameId`, `result` | Final match banner |
| `matchStarted` | `seq`, `gameId`, `teams` | New cycled game begins |

**Compatibility Note:** Automated evaluators filtering `msg.type === 'ball'` strictly see ordered, gapless, increasing integer `seq` values matching the mandatory contract.

---

## 3. Additional Helper Endpoints (Additive)

- `GET /api/auth/me` — Current authenticated user profile.
- `GET /api/matches/:id` — Full match snapshot (current `seq`, `gameId`, `cards`, `overs`, `fallOfWickets`, `recentCommentary`, `inningsSummaries`, `openPredictionOver`).
- `GET /api/matches/:id/chat?before=<cursor>&limit=50` — Paginated chat history.
- `GET /api/matches/:id/commentary?since=<seq>` — Recent AI commentary entries.
- `GET /api/matches/:id/summaries?gameId=<id>` — Persisted innings summaries (3 highlights each).
- `GET /api/matches/:id/predictions/me` — Caller's prediction history, accuracy, and streaks.
- `POST /api/push/subscribe` / `DELETE /api/push/subscribe` / `GET /api/push/vapid-public-key` — Web Push opt-in management.
- `GET /api/health/ready` — Detailed readiness (PostgreSQL, Redis, simulator heartbeat).
- `GET /api/admin/metrics` — Protected operational telemetry for admin dashboard.
- `GET /api/matches/:id/client-latency` (`POST`) — Optional aggregated client-measured delivery latency reporting for honest admin observability.
