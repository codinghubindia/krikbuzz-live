# Krikbuzz Live — Database Schema Design

> **Engine:** PostgreSQL 17 (Source of Truth)  
> **ORM & Migrations:** Drizzle ORM + `drizzle-kit` SQL migrations  
> **Critical Rule:** Never store cricket overs as decimal floats (`3.4`). Always store `legal_balls` as `INTEGER` and derive display string `Math.floor(n / 6) + '.' + (n % 6)`.

---

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ predictions : submits
    users ||--o{ chat_messages : posts
    users ||--o{ push_subscriptions : owns
    users ||--o{ prediction_results : scores
    users ||--o{ leaderboard_entries : ranks

    matches ||--o{ games : hosts
    matches ||--o| match_checkpoints : tracks
    matches ||--o| simulator_leases : locks

    teams ||--o{ players : fields
    games ||--o{ innings : contains
    games ||--o{ deliveries : records
    games ||--o{ predictions : receives
    games ||--o{ ai_summaries : summarizes

    innings ||--o{ overs : groups
    innings ||--o{ batting_stats : tracks
    innings ||--o{ bowling_stats : tracks
    innings ||--o{ partnerships : tracks
    innings ||--o{ fall_of_wickets : logs

    deliveries ||--o| ai_commentary : narrates
    deliveries ||--o{ event_outbox : emits
    predictions ||--o| prediction_results : settles
```

---

## 2. Core Tables & Constraints

### 2.1 Identity & Access
- **`users`**
  - `id UUID PK`
  - `email TEXT NOT NULL UNIQUE` (stored lowercased + trimmed; index on `lower(email)`)
  - `password_hash TEXT NOT NULL` (Argon2id hash; NEVER selected in API responses)
  - `name TEXT NOT NULL`
  - `role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### 2.2 Reference Rosters & Match Hierarchy
- **`matches`**
  - `id TEXT PK` (e.g., `'demo'`)
  - `name TEXT NOT NULL`
  - `format TEXT NOT NULL DEFAULT 'T20'`
  - `status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'idle', 'paused'))`
  - `current_game_id INT`
  - `last_seq BIGINT NOT NULL DEFAULT 0`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`teams`**
  - `code TEXT PK` (`'IND'`, `'AUS'`)
  - `name TEXT NOT NULL`
  - `short_name TEXT NOT NULL`
  - `color_primary TEXT NOT NULL`

- **`players`**
  - `id TEXT PK` (e.g., `'ind_rohit'`)
  - `team_code TEXT NOT NULL REFERENCES teams(code)`
  - `name TEXT NOT NULL`
  - `role TEXT NOT NULL CHECK (role IN ('batter', 'allrounder', 'bowler', 'wicketkeeper'))`
  - `batting_order INT NOT NULL`
  - `batting_skill NUMERIC(4,2) NOT NULL` (0.00–1.00 simulation parameter)
  - `bowling_skill NUMERIC(4,2) NOT NULL` (0.00–1.00 simulation parameter)
  - `UNIQUE (team_code, name)`

- **`games`**
  - `id INT PK` (monotonically increasing internal ID, e.g., `1, 2, 3...`)
  - `match_id TEXT NOT NULL REFERENCES matches(id)`
  - `seed INT` (nullable; set for deterministic debug/test games)
  - `status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed'))`
  - `team_a TEXT NOT NULL REFERENCES teams(code)`
  - `team_b TEXT NOT NULL REFERENCES teams(code)`
  - `winner_team TEXT REFERENCES teams(code)`
  - `win_by TEXT CHECK (win_by IN ('runs', 'wickets', 'tie'))`
  - `win_margin INT`
  - `super_overs_played INT NOT NULL DEFAULT 0`
  - `start_seq BIGINT NOT NULL`
  - `end_seq BIGINT`
  - `started_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `ended_at TIMESTAMPTZ`
  - `INDEX (match_id, id DESC)`

- **`innings`**
  - `id BIGSERIAL PK`
  - `game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE`
  - `innings_number INT NOT NULL` (1, 2, 3+, where 3/4 = Super Over 1)
  - `super_over INT NOT NULL DEFAULT 0`
  - `batting_team TEXT NOT NULL REFERENCES teams(code)`
  - `bowling_team TEXT NOT NULL REFERENCES teams(code)`
  - `target INT`
  - `runs INT NOT NULL DEFAULT 0`
  - `wickets INT NOT NULL DEFAULT 0`
  - `legal_balls INT NOT NULL DEFAULT 0` (**integer, never float**)
  - `deliveries_count INT NOT NULL DEFAULT 0`
  - `wides INT NOT NULL DEFAULT 0`
  - `no_balls INT NOT NULL DEFAULT 0`
  - `byes INT NOT NULL DEFAULT 0`
  - `leg_byes INT NOT NULL DEFAULT 0`
  - `dot_balls INT NOT NULL DEFAULT 0`
  - `is_complete BOOLEAN NOT NULL DEFAULT false`
  - `UNIQUE (game_id, innings_number)`

### 2.3 Immutable Delivery Log & Checkpoints
- **`deliveries`** *(append-only source of truth for replay)*
  - `seq BIGINT PK` (**global monotonic sequence across match cycles; NEVER resets**)
  - `match_id TEXT NOT NULL REFERENCES matches(id)`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `super_over INT NOT NULL DEFAULT 0`
  - `over_number INT NOT NULL` (1-based)
  - `ball_in_over INT NOT NULL` (legal slot 1–6)
  - `delivery_in_over INT NOT NULL` (1-based actual attempt, incl. wides/NB)
  - `phase TEXT NOT NULL CHECK (phase IN ('powerplay', 'middle', 'death', 'super'))`
  - `batting_team TEXT NOT NULL REFERENCES teams(code)`
  - `striker_name TEXT NOT NULL`
  - `non_striker_name TEXT NOT NULL`
  - `bowler_name TEXT NOT NULL`
  - `is_legal BOOLEAN NOT NULL`
  - `is_free_hit BOOLEAN NOT NULL`
  - `next_free_hit BOOLEAN NOT NULL`
  - `runs_total INT NOT NULL`
  - `runs_batter INT NOT NULL`
  - `runs_extras INT NOT NULL`
  - `extra_type TEXT CHECK (extra_type IN ('wide', 'noBall', 'bye', 'legBye'))`
  - `runs_charged INT NOT NULL` (bowler conceded)
  - `completed_physical_runs INT NOT NULL`
  - `is_wicket BOOLEAN NOT NULL`
  - `wicket_type TEXT CHECK (wicket_type IN ('bowled', 'caught', 'lbw', 'stumped', 'hitWicket', 'runOut'))`
  - `dismissed_batter TEXT`
  - `over_runs INT NOT NULL`
  - `over_complete BOOLEAN NOT NULL`
  - `bucket TEXT CHECK (bucket IN ('0-5', '6-10', '11+'))`
  - `innings_complete BOOLEAN NOT NULL`
  - `emitted_at_ms BIGINT NOT NULL` (server pre-commit timestamp for honest latency measurement)
  - `payload JSONB NOT NULL` (pre-serialized WS event contract matching `type: 'ball'`)
  - `INDEX idx_deliveries_match_seq (match_id, seq)`
  - `INDEX idx_deliveries_game_innings_over (game_id, innings, over_number, seq)`
  - `INDEX idx_deliveries_game_bowler (game_id, innings, bowler_name)`
  - `INDEX idx_deliveries_game_striker (game_id, innings, striker_name)`

- **`overs`** *(materialized per-over summary for fast charts, Ask the Match, prediction settlement)*
  - `id BIGSERIAL PK`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `over_number INT NOT NULL`
  - `bowler_name TEXT NOT NULL`
  - `phase TEXT NOT NULL`
  - `runs_total INT NOT NULL DEFAULT 0`
  - `runs_charged INT NOT NULL DEFAULT 0`
  - `extras INT NOT NULL DEFAULT 0`
  - `wickets INT NOT NULL DEFAULT 0`
  - `legal_balls INT NOT NULL DEFAULT 0`
  - `deliveries_count INT NOT NULL DEFAULT 0`
  - `dot_balls INT NOT NULL DEFAULT 0`
  - `is_complete BOOLEAN NOT NULL DEFAULT false`
  - `is_maiden BOOLEAN NOT NULL DEFAULT false`
  - `bucket TEXT CHECK (bucket IN ('0-5', '6-10', '11+'))`
  - `first_seq BIGINT NOT NULL`
  - `last_seq BIGINT NOT NULL`
  - `UNIQUE (game_id, innings, over_number)`

- **`batting_stats`**
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `player_name TEXT NOT NULL`
  - `team_code TEXT NOT NULL`
  - `batting_order INT NOT NULL`
  - `runs INT NOT NULL DEFAULT 0`
  - `balls_faced INT NOT NULL DEFAULT 0` (excludes wides)
  - `fours INT NOT NULL DEFAULT 0`
  - `sixes INT NOT NULL DEFAULT 0`
  - `dot_balls INT NOT NULL DEFAULT 0`
  - `is_out BOOLEAN NOT NULL DEFAULT false`
  - `dismissal_type TEXT`
  - `dismissed_by_bowler TEXT` (**new — fixes Ask the Match gap**)
  - `PK (game_id, innings, player_name)`

- **`bowling_stats`**
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `player_name TEXT NOT NULL`
  - `team_code TEXT NOT NULL`
  - `legal_balls INT NOT NULL DEFAULT 0` (**integer, never float**)
  - `runs_conceded INT NOT NULL DEFAULT 0`
  - `wickets INT NOT NULL DEFAULT 0` (excludes run-outs)
  - `maidens INT NOT NULL DEFAULT 0`
  - `wides INT NOT NULL DEFAULT 0`
  - `no_balls INT NOT NULL DEFAULT 0`
  - `dot_balls INT NOT NULL DEFAULT 0`
  - `PK (game_id, innings, player_name)`

- **`partnerships`**
  - `id BIGSERIAL PK`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `wicket_number INT NOT NULL` (1 = opening partnership, 2 = 2nd wicket...)
  - `batter_a TEXT NOT NULL`
  - `batter_b TEXT NOT NULL`
  - `runs INT NOT NULL DEFAULT 0`
  - `balls INT NOT NULL DEFAULT 0` (actual deliveries excluding wides? Standard cricket: partnership balls = legal balls faced together, incl. no-balls if batter faced — we'll document & use legal balls + note convention clearly)
  - `is_active BOOLEAN NOT NULL DEFAULT true`
  - `start_seq BIGINT NOT NULL`
  - `end_seq BIGINT`
  - `UNIQUE (game_id, innings, wicket_number)`

- **`fall_of_wickets`**
  - `id BIGSERIAL PK`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `wicket_number INT NOT NULL`
  - `dismissed_batter TEXT NOT NULL`
  - `dismissal_type TEXT NOT NULL`
  - `bowler_name TEXT NOT NULL`
  - `team_runs INT NOT NULL`
  - `legal_balls INT NOT NULL`
  - `seq BIGINT NOT NULL REFERENCES deliveries(seq)`
  - `UNIQUE (game_id, innings, wicket_number)`

- **`match_checkpoints`**
  - `match_id TEXT PK REFERENCES matches(id)`
  - `game_id INT NOT NULL`
  - `seq BIGINT NOT NULL`
  - `state JSONB NOT NULL` (full serializable engine state for instant crash resume)
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`simulator_leases`** *(fencing against split-brain)*
  - `match_id TEXT PK REFERENCES matches(id)`
  - `owner_id TEXT NOT NULL`
  - `fencing_epoch BIGINT NOT NULL DEFAULT 1`
  - `lease_expires_at TIMESTAMPTZ NOT NULL`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`event_outbox`** *(reliable post-commit Redis publishing)*
  - `id BIGSERIAL PK`
  - `match_id TEXT NOT NULL`
  - `seq BIGINT`
  - `event_type TEXT NOT NULL`
  - `payload JSONB NOT NULL`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `published_at TIMESTAMPTZ`
  - `INDEX idx_outbox_unpublished (id) WHERE published_at IS NULL`

### 2.4 Predictions & Leaderboard
- **`predictions`**
  - `id UUID PK`
  - `user_id UUID NOT NULL REFERENCES users(id)`
  - `match_id TEXT NOT NULL REFERENCES matches(id)`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `over_number INT NOT NULL`
  - `bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+'))`
  - `status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'scored', 'void'))`
  - `submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `UNIQUE (user_id, game_id, innings, over_number)` (**mandatory race-safe constraint**)
  - `INDEX idx_predictions_settle (game_id, innings, over_number, status)`

- **`prediction_results`**
  - `id UUID PK`
  - `prediction_id UUID NOT NULL UNIQUE REFERENCES predictions(id)` (**prevents duplicate scoring**)
  - `user_id UUID NOT NULL REFERENCES users(id)`
  - `match_id TEXT NOT NULL`
  - `game_id INT NOT NULL`
  - `innings INT NOT NULL`
  - `over_number INT NOT NULL`
  - `predicted_bucket TEXT NOT NULL`
  - `actual_bucket TEXT` (NULL if voided)
  - `actual_runs INT NOT NULL`
  - `points INT NOT NULL CHECK (points IN (0, 3, 10))`
  - `outcome TEXT NOT NULL CHECK (outcome IN ('exact', 'adjacent', 'miss', 'void'))`
  - `settled_at TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`leaderboard_entries`** *(all-time per match `demo` — persists across games)*
  - `match_id TEXT NOT NULL REFERENCES matches(id)`
  - `user_id UUID NOT NULL REFERENCES users(id)`
  - `points INT NOT NULL DEFAULT 0`
  - `predictions_total INT NOT NULL DEFAULT 0` (scored non-void)
  - `exact_hits INT NOT NULL DEFAULT 0`
  - `adjacent_hits INT NOT NULL DEFAULT 0`
  - `current_streak INT NOT NULL DEFAULT 0` (consecutive non-zero or exact — we'll define exact+adjacent or exact clearly; see `EDGE_CASES.md`)
  - `best_streak INT NOT NULL DEFAULT 0`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `PK (match_id, user_id)`
  - `INDEX idx_leaderboard_rank (match_id, points DESC, exact_hits DESC, updated_at ASC)`

### 2.5 Fan Chat
- **`chat_messages`**
  - `id UUID PK`
  - `match_id TEXT NOT NULL REFERENCES matches(id)`
  - `user_id UUID NOT NULL REFERENCES users(id)`
  - `client_msg_id TEXT` (optional idempotency key for duplicate client retries)
  - `text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 400)`
  - `moderation_status TEXT NOT NULL CHECK (moderation_status IN ('approved'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `UNIQUE (user_id, client_msg_id)` (nullable unique prevents duplicate sends on retry)
  - `INDEX idx_chat_match_time (match_id, created_at DESC, id DESC)`

### 2.6 AI Artifacts & Telemetry
- **`ai_commentary`**
  - `seq BIGINT PK REFERENCES deliveries(seq)`
  - `match_id TEXT NOT NULL`
  - `game_id INT NOT NULL`
  - `text TEXT NOT NULL`
  - `provider TEXT NOT NULL`
  - `model TEXT NOT NULL`
  - `source TEXT NOT NULL CHECK (source IN ('ai', 'fallback'))`
  - `latency_ms INT`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`

- **`ai_summaries`**
  - `id UUID PK`
  - `game_id INT NOT NULL REFERENCES games(id)`
  - `innings INT NOT NULL`
  - `summary_text TEXT NOT NULL`
  - `highlights JSONB NOT NULL` (validated JSON array of **exactly 3** grounded highlight strings)
  - `provider TEXT NOT NULL`
  - `model TEXT NOT NULL`
  - `source TEXT NOT NULL CHECK (source IN ('ai', 'fallback'))`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `UNIQUE (game_id, innings)`

- **`ai_usage_records`**
  - `id BIGSERIAL PK`
  - `task TEXT NOT NULL CHECK (task IN ('commentary', 'commentary_batch', 'ask', 'summary', 'moderation'))`
  - `provider TEXT NOT NULL`
  - `model TEXT NOT NULL`
  - `prompt_tokens INT NOT NULL DEFAULT 0`
  - `completion_tokens INT NOT NULL DEFAULT 0`
  - `estimated_neurons INT NOT NULL DEFAULT 0`
  - `latency_ms INT NOT NULL`
  - `status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'circuit_open', 'quota_skip'))`
  - `error_code TEXT`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `INDEX idx_ai_usage_day (created_at DESC, provider, status)`

### 2.7 Push Notifications
- **`push_subscriptions`**
  - `id UUID PK`
  - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `match_id TEXT NOT NULL DEFAULT 'demo'`
  - `endpoint TEXT NOT NULL UNIQUE`
  - `p256dh TEXT NOT NULL`
  - `auth TEXT NOT NULL`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `last_sent_seq BIGINT` (deduplication anchor for wicket alerts)

---

## 3. Data Retention & Migration Path

- **Legacy SQLite Migration:** Provide `backend/scripts/migrate-sqlite-to-pg.ts` (Phase 2) to read an existing `data/demo.sqlite` `balls` log + `checkpoint` and replay/import cleanly into PostgreSQL in a single transaction, preserving `seq` and `gameId`. The existing SQLite adapter (`backend/src/store.ts`) stays available in `legacy/` for zero-dependency engine unit tests if desired.
- **Storage Growth Estimate (32,000 balls/day):**
  - `deliveries`: ~1.1 KB/row incl. JSONB + indexes ≈ **35 MB/day** (~1.05 GB/month).
  - `ai_commentary`: ~250 B/row ≈ **8 MB/day** (~240 MB/month).
  - All other tables: `< 5 MB/day`.
  - **Azure 30 GB Standard SSD note:** Fits ~20+ months unpruned, or comfortably forever with an optional weekly retention job archiving ancient games older than 30 days (while NEVER deleting the latest game or breaking `seq` continuity).
- **Backup & Restore:** Daily `pg_dump -Fc` to local volume with 7-day rotation documented in `docs/DEPLOYMENT.md`.
