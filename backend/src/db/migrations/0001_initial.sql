-- Krikbuzz Live — Initial PostgreSQL Schema (Migration 0001)
-- Always stores cricket legal_balls as INTEGER (never decimal floats).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'T20',
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'idle', 'paused')),
  current_game_id INT,
  last_seq BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teams (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  color_primary TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  team_code TEXT NOT NULL REFERENCES teams(code),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('batter', 'allrounder', 'bowler', 'wicketkeeper')),
  batting_order INT NOT NULL,
  batting_skill NUMERIC(4,2) NOT NULL,
  bowling_skill NUMERIC(4,2) NOT NULL,
  UNIQUE (team_code, name)
);

CREATE TABLE IF NOT EXISTS games (
  id INT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  seed INT,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  team_a TEXT NOT NULL REFERENCES teams(code),
  team_b TEXT NOT NULL REFERENCES teams(code),
  winner_team TEXT REFERENCES teams(code),
  win_by TEXT CHECK (win_by IN ('runs', 'wickets', 'tie')),
  win_margin INT,
  super_overs_played INT NOT NULL DEFAULT 0,
  start_seq BIGINT NOT NULL,
  end_seq BIGINT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_games_match_id_desc ON games (match_id, id DESC);

CREATE TABLE IF NOT EXISTS innings (
  id BIGSERIAL PRIMARY KEY,
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings_number INT NOT NULL,
  super_over INT NOT NULL DEFAULT 0,
  batting_team TEXT NOT NULL REFERENCES teams(code),
  bowling_team TEXT NOT NULL REFERENCES teams(code),
  target INT,
  runs INT NOT NULL DEFAULT 0,
  wickets INT NOT NULL DEFAULT 0,
  legal_balls INT NOT NULL DEFAULT 0,
  deliveries_count INT NOT NULL DEFAULT 0,
  wides INT NOT NULL DEFAULT 0,
  no_balls INT NOT NULL DEFAULT 0,
  byes INT NOT NULL DEFAULT 0,
  leg_byes INT NOT NULL DEFAULT 0,
  dot_balls INT NOT NULL DEFAULT 0,
  is_complete BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (game_id, innings_number)
);

CREATE TABLE IF NOT EXISTS deliveries (
  seq BIGINT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  game_id INT NOT NULL REFERENCES games(id),
  innings INT NOT NULL,
  super_over INT NOT NULL DEFAULT 0,
  over_number INT NOT NULL,
  ball_in_over INT NOT NULL,
  delivery_in_over INT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('powerplay', 'middle', 'death', 'super')),
  batting_team TEXT NOT NULL REFERENCES teams(code),
  striker_name TEXT NOT NULL,
  non_striker_name TEXT NOT NULL,
  bowler_name TEXT NOT NULL,
  is_legal BOOLEAN NOT NULL,
  is_free_hit BOOLEAN NOT NULL,
  next_free_hit BOOLEAN NOT NULL,
  runs_total INT NOT NULL,
  runs_batter INT NOT NULL,
  runs_extras INT NOT NULL,
  extra_type TEXT CHECK (extra_type IN ('wide', 'noBall', 'bye', 'legBye')),
  runs_charged INT NOT NULL,
  completed_physical_runs INT NOT NULL,
  is_wicket BOOLEAN NOT NULL,
  wicket_type TEXT CHECK (wicket_type IN ('bowled', 'caught', 'lbw', 'stumped', 'hitWicket', 'runOut')),
  dismissed_batter TEXT,
  dismissed_by_bowler TEXT,
  credited_to_bowler BOOLEAN NOT NULL DEFAULT false,
  over_runs INT NOT NULL,
  over_complete BOOLEAN NOT NULL,
  bucket TEXT CHECK (bucket IN ('0-5', '6-10', '11+')),
  innings_complete BOOLEAN NOT NULL,
  emitted_at_ms BIGINT NOT NULL,
  payload JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deliveries_match_seq ON deliveries (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_deliveries_game_innings_over ON deliveries (game_id, innings, over_number, seq);
CREATE INDEX IF NOT EXISTS idx_deliveries_game_bowler ON deliveries (game_id, innings, bowler_name);
CREATE INDEX IF NOT EXISTS idx_deliveries_game_striker ON deliveries (game_id, innings, striker_name);

CREATE TABLE IF NOT EXISTS overs (
  id BIGSERIAL PRIMARY KEY,
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  over_number INT NOT NULL,
  bowler_name TEXT NOT NULL,
  phase TEXT NOT NULL,
  runs_total INT NOT NULL DEFAULT 0,
  runs_charged INT NOT NULL DEFAULT 0,
  extras INT NOT NULL DEFAULT 0,
  wickets INT NOT NULL DEFAULT 0,
  legal_balls INT NOT NULL DEFAULT 0,
  deliveries_count INT NOT NULL DEFAULT 0,
  dot_balls INT NOT NULL DEFAULT 0,
  is_complete BOOLEAN NOT NULL DEFAULT false,
  is_maiden BOOLEAN NOT NULL DEFAULT false,
  bucket TEXT CHECK (bucket IN ('0-5', '6-10', '11+')),
  first_seq BIGINT NOT NULL,
  last_seq BIGINT NOT NULL,
  UNIQUE (game_id, innings, over_number)
);

CREATE TABLE IF NOT EXISTS batting_stats (
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  player_name TEXT NOT NULL,
  team_code TEXT NOT NULL,
  batting_order INT NOT NULL,
  runs INT NOT NULL DEFAULT 0,
  balls_faced INT NOT NULL DEFAULT 0,
  fours INT NOT NULL DEFAULT 0,
  sixes INT NOT NULL DEFAULT 0,
  dot_balls INT NOT NULL DEFAULT 0,
  is_out BOOLEAN NOT NULL DEFAULT false,
  dismissal_type TEXT,
  dismissed_by_bowler TEXT,
  credited_to_bowler BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (game_id, innings, player_name)
);

CREATE TABLE IF NOT EXISTS bowling_stats (
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  player_name TEXT NOT NULL,
  team_code TEXT NOT NULL,
  legal_balls INT NOT NULL DEFAULT 0,
  runs_conceded INT NOT NULL DEFAULT 0,
  wickets INT NOT NULL DEFAULT 0,
  maidens INT NOT NULL DEFAULT 0,
  wides INT NOT NULL DEFAULT 0,
  no_balls INT NOT NULL DEFAULT 0,
  dot_balls INT NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, innings, player_name)
);

CREATE TABLE IF NOT EXISTS partnerships (
  id BIGSERIAL PRIMARY KEY,
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  wicket_number INT NOT NULL,
  batter_a TEXT NOT NULL,
  batter_b TEXT NOT NULL,
  runs INT NOT NULL DEFAULT 0,
  balls INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  start_seq BIGINT NOT NULL,
  end_seq BIGINT,
  UNIQUE (game_id, innings, wicket_number)
);

CREATE TABLE IF NOT EXISTS fall_of_wickets (
  id BIGSERIAL PRIMARY KEY,
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  innings INT NOT NULL,
  wicket_number INT NOT NULL,
  dismissed_batter TEXT NOT NULL,
  dismissal_type TEXT NOT NULL,
  bowler_name TEXT NOT NULL,
  credited_to_bowler BOOLEAN NOT NULL,
  team_runs INT NOT NULL,
  legal_balls INT NOT NULL,
  seq BIGINT NOT NULL REFERENCES deliveries(seq),
  UNIQUE (game_id, innings, wicket_number)
);

CREATE TABLE IF NOT EXISTS match_checkpoints (
  match_id TEXT PRIMARY KEY REFERENCES matches(id),
  game_id INT NOT NULL,
  seq BIGINT NOT NULL,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS simulator_leases (
  match_id TEXT PRIMARY KEY REFERENCES matches(id),
  owner_id TEXT NOT NULL,
  fencing_epoch BIGINT NOT NULL DEFAULT 1,
  lease_expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS event_outbox (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL,
  seq BIGINT,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_outbox_unpublished ON event_outbox (id) WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL REFERENCES matches(id),
  game_id INT NOT NULL REFERENCES games(id),
  innings INT NOT NULL,
  over_number INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'scored', 'void')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, game_id, innings, over_number)
);
CREATE INDEX IF NOT EXISTS idx_predictions_settle ON predictions (game_id, innings, over_number, status);

CREATE TABLE IF NOT EXISTS prediction_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prediction_id UUID NOT NULL UNIQUE REFERENCES predictions(id),
  user_id UUID NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL,
  game_id INT NOT NULL,
  innings INT NOT NULL,
  over_number INT NOT NULL,
  predicted_bucket TEXT NOT NULL,
  actual_bucket TEXT,
  actual_runs INT NOT NULL,
  points INT NOT NULL CHECK (points IN (0, 3, 10)),
  outcome TEXT NOT NULL CHECK (outcome IN ('exact', 'adjacent', 'miss', 'void')),
  settled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS leaderboard_entries (
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id UUID NOT NULL REFERENCES users(id),
  points INT NOT NULL DEFAULT 0,
  predictions_total INT NOT NULL DEFAULT 0,
  exact_hits INT NOT NULL DEFAULT 0,
  adjacent_hits INT NOT NULL DEFAULT 0,
  current_streak INT NOT NULL DEFAULT 0,
  best_streak INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_leaderboard_rank ON leaderboard_entries (match_id, points DESC, exact_hits DESC, updated_at ASC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id UUID NOT NULL REFERENCES users(id),
  client_msg_id TEXT,
  text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 400),
  moderation_status TEXT NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_msg_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages (match_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS ai_commentary (
  seq BIGINT PRIMARY KEY REFERENCES deliveries(seq),
  match_id TEXT NOT NULL,
  game_id INT NOT NULL,
  text TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ai', 'fallback')),
  latency_ms INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id INT NOT NULL REFERENCES games(id),
  innings INT NOT NULL,
  summary_text TEXT NOT NULL,
  highlights JSONB NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('ai', 'fallback')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (game_id, innings)
);

CREATE TABLE IF NOT EXISTS ai_usage_records (
  id BIGSERIAL PRIMARY KEY,
  task TEXT NOT NULL CHECK (task IN ('commentary', 'commentary_batch', 'ask', 'summary', 'moderation')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INT NOT NULL DEFAULT 0,
  completion_tokens INT NOT NULL DEFAULT 0,
  estimated_neurons INT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'circuit_open', 'quota_skip')),
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage_records (created_at DESC, provider, status);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL DEFAULT 'demo',
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  last_sent_seq BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
