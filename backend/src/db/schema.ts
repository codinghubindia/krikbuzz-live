import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------- Identity & Access ----------

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    name: text('name').notNull(),
    role: text('role').$type<'fan' | 'admin'>().notNull().default('fan'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
);

// ---------- Reference Rosters & Match Hierarchy ----------

export const matches = pgTable('matches', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  format: text('format').notNull().default('T20'),
  status: text('status').$type<'live' | 'idle' | 'paused'>().notNull().default('live'),
  currentGameId: integer('current_game_id'),
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const teams = pgTable('teams', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  shortName: text('short_name').notNull(),
  colorPrimary: text('color_primary').notNull(),
});

export const players = pgTable(
  'players',
  {
    id: text('id').primaryKey(),
    teamCode: text('team_code')
      .notNull()
      .references(() => teams.code),
    name: text('name').notNull(),
    role: text('role').$type<'batter' | 'allrounder' | 'bowler' | 'wicketkeeper'>().notNull(),
    battingOrder: integer('batting_order').notNull(),
    battingSkill: numeric('batting_skill', { precision: 4, scale: 2 }).notNull(),
    bowlingSkill: numeric('bowling_skill', { precision: 4, scale: 2 }).notNull(),
  },
  (t) => [uniqueIndex('players_team_name_unique').on(t.teamCode, t.name)],
);

export const games = pgTable(
  'games',
  {
    id: integer('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    seed: integer('seed'),
    status: text('status').$type<'in_progress' | 'completed'>().notNull().default('in_progress'),
    teamA: text('team_a')
      .notNull()
      .references(() => teams.code),
    teamB: text('team_b')
      .notNull()
      .references(() => teams.code),
    winnerTeam: text('winner_team').references(() => teams.code),
    winBy: text('win_by').$type<'runs' | 'wickets' | 'tie'>(),
    winMargin: integer('win_margin'),
    superOversPlayed: integer('super_overs_played').notNull().default(0),
    startSeq: bigint('start_seq', { mode: 'number' }).notNull(),
    endSeq: bigint('end_seq', { mode: 'number' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [index('idx_games_match_id_desc').on(t.matchId, t.id)],
);

export const innings = pgTable(
  'innings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    inningsNumber: integer('innings_number').notNull(),
    superOver: integer('super_over').notNull().default(0),
    battingTeam: text('batting_team')
      .notNull()
      .references(() => teams.code),
    bowlingTeam: text('bowling_team')
      .notNull()
      .references(() => teams.code),
    target: integer('target'),
    runs: integer('runs').notNull().default(0),
    wickets: integer('wickets').notNull().default(0),
    legalBalls: integer('legal_balls').notNull().default(0),
    deliveriesCount: integer('deliveries_count').notNull().default(0),
    wides: integer('wides').notNull().default(0),
    noBalls: integer('no_balls').notNull().default(0),
    byes: integer('byes').notNull().default(0),
    legByes: integer('leg_byes').notNull().default(0),
    dotBalls: integer('dot_balls').notNull().default(0),
    isComplete: boolean('is_complete').notNull().default(false),
  },
  (t) => [uniqueIndex('innings_game_number_unique').on(t.gameId, t.inningsNumber)],
);

// ---------- Delivery Log, Aggregates & Checkpoints ----------

export const deliveries = pgTable(
  'deliveries',
  {
    seq: bigint('seq', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id),
    innings: integer('innings').notNull(),
    superOver: integer('super_over').notNull().default(0),
    overNumber: integer('over_number').notNull(),
    ballInOver: integer('ball_in_over').notNull(),
    deliveryInOver: integer('delivery_in_over').notNull(),
    phase: text('phase').notNull(),
    battingTeam: text('batting_team')
      .notNull()
      .references(() => teams.code),
    strikerName: text('striker_name').notNull(),
    nonStrikerName: text('non_striker_name').notNull(),
    bowlerName: text('bowler_name').notNull(),
    isLegal: boolean('is_legal').notNull(),
    isFreeHit: boolean('is_free_hit').notNull(),
    nextFreeHit: boolean('next_free_hit').notNull(),
    runsTotal: integer('runs_total').notNull(),
    runsBatter: integer('runs_batter').notNull(),
    runsExtras: integer('runs_extras').notNull(),
    extraType: text('extra_type'),
    runsCharged: integer('runs_charged').notNull(),
    completedPhysicalRuns: integer('completed_physical_runs').notNull(),
    isWicket: boolean('is_wicket').notNull(),
    wicketType: text('wicket_type'),
    dismissedBatter: text('dismissed_batter'),
    dismissedByBowler: text('dismissed_by_bowler'),
    creditedToBowler: boolean('credited_to_bowler').notNull().default(false),
    overRuns: integer('over_runs').notNull(),
    overComplete: boolean('over_complete').notNull(),
    bucket: text('bucket'),
    inningsComplete: boolean('innings_complete').notNull(),
    emittedAtMs: bigint('emitted_at_ms', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
  },
  (t) => [
    index('idx_deliveries_match_seq').on(t.matchId, t.seq),
    index('idx_deliveries_game_innings_over').on(t.gameId, t.innings, t.overNumber, t.seq),
    index('idx_deliveries_game_bowler').on(t.gameId, t.innings, t.bowlerName),
    index('idx_deliveries_game_striker').on(t.gameId, t.innings, t.strikerName),
  ],
);

export const overs = pgTable(
  'overs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    overNumber: integer('over_number').notNull(),
    bowlerName: text('bowler_name').notNull(),
    phase: text('phase').notNull(),
    runsTotal: integer('runs_total').notNull().default(0),
    runsCharged: integer('runs_charged').notNull().default(0),
    extras: integer('extras').notNull().default(0),
    wickets: integer('wickets').notNull().default(0),
    legalBalls: integer('legal_balls').notNull().default(0),
    deliveriesCount: integer('deliveries_count').notNull().default(0),
    dotBalls: integer('dot_balls').notNull().default(0),
    isComplete: boolean('is_complete').notNull().default(false),
    isMaiden: boolean('is_maiden').notNull().default(false),
    bucket: text('bucket'),
    firstSeq: bigint('first_seq', { mode: 'number' }).notNull(),
    lastSeq: bigint('last_seq', { mode: 'number' }).notNull(),
  },
  (t) => [uniqueIndex('overs_game_innings_over_unique').on(t.gameId, t.innings, t.overNumber)],
);

export const battingStats = pgTable(
  'batting_stats',
  {
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    playerName: text('player_name').notNull(),
    teamCode: text('team_code').notNull(),
    battingOrder: integer('batting_order').notNull(),
    runs: integer('runs').notNull().default(0),
    ballsFaced: integer('balls_faced').notNull().default(0),
    fours: integer('fours').notNull().default(0),
    sixes: integer('sixes').notNull().default(0),
    dotBalls: integer('dot_balls').notNull().default(0),
    isOut: boolean('is_out').notNull().default(false),
    dismissalType: text('dismissal_type'),
    dismissedByBowler: text('dismissed_by_bowler'),
    creditedToBowler: boolean('credited_to_bowler').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.innings, t.playerName] })],
);

export const bowlingStats = pgTable(
  'bowling_stats',
  {
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    playerName: text('player_name').notNull(),
    teamCode: text('team_code').notNull(),
    legalBalls: integer('legal_balls').notNull().default(0),
    runsConceded: integer('runs_conceded').notNull().default(0),
    wickets: integer('wickets').notNull().default(0),
    maidens: integer('maidens').notNull().default(0),
    wides: integer('wides').notNull().default(0),
    noBalls: integer('no_balls').notNull().default(0),
    dotBalls: integer('dot_balls').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.innings, t.playerName] })],
);

export const partnerships = pgTable(
  'partnerships',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    wicketNumber: integer('wicket_number').notNull(),
    batterA: text('batter_a').notNull(),
    batterB: text('batter_b').notNull(),
    runs: integer('runs').notNull().default(0),
    balls: integer('balls').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    startSeq: bigint('start_seq', { mode: 'number' }).notNull(),
    endSeq: bigint('end_seq', { mode: 'number' }),
  },
  (t) => [uniqueIndex('partnerships_game_innings_wicket_unique').on(t.gameId, t.innings, t.wicketNumber)],
);

export const fallOfWickets = pgTable(
  'fall_of_wickets',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    wicketNumber: integer('wicket_number').notNull(),
    dismissedBatter: text('dismissed_batter').notNull(),
    dismissalType: text('dismissal_type').notNull(),
    bowlerName: text('bowler_name').notNull(),
    creditedToBowler: boolean('credited_to_bowler').notNull(),
    teamRuns: integer('team_runs').notNull(),
    legalBalls: integer('legal_balls').notNull(),
    seq: bigint('seq', { mode: 'number' })
      .notNull()
      .references(() => deliveries.seq),
  },
  (t) => [uniqueIndex('fow_game_innings_wicket_unique').on(t.gameId, t.innings, t.wicketNumber)],
);

export const matchCheckpoints = pgTable('match_checkpoints', {
  matchId: text('match_id')
    .primaryKey()
    .references(() => matches.id),
  gameId: integer('game_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  state: jsonb('state').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const simulatorLeases = pgTable('simulator_leases', {
  matchId: text('match_id')
    .primaryKey()
    .references(() => matches.id),
  ownerId: text('owner_id').notNull(),
  fencingEpoch: bigint('fencing_epoch', { mode: 'number' }).notNull().default(1),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const eventOutbox = pgTable('event_outbox', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  matchId: text('match_id').notNull(),
  seq: bigint('seq', { mode: 'number' }),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
});

// ---------- Predictions & Leaderboard ----------

export const predictions = pgTable(
  'predictions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id),
    innings: integer('innings').notNull(),
    overNumber: integer('over_number').notNull(),
    bucket: text('bucket').$type<'0-5' | '6-10' | '11+'>().notNull(),
    status: text('status').$type<'open' | 'locked' | 'scored' | 'void'>().notNull().default('open'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('predictions_user_game_innings_over_unique').on(t.userId, t.gameId, t.innings, t.overNumber),
    index('idx_predictions_settle').on(t.gameId, t.innings, t.overNumber, t.status),
  ],
);

export const predictionResults = pgTable('prediction_results', {
  id: uuid('id').defaultRandom().primaryKey(),
  predictionId: uuid('prediction_id')
    .notNull()
    .unique()
    .references(() => predictions.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  matchId: text('match_id').notNull(),
  gameId: integer('game_id').notNull(),
  innings: integer('innings').notNull(),
  overNumber: integer('over_number').notNull(),
  predictedBucket: text('predicted_bucket').notNull(),
  actualBucket: text('actual_bucket'),
  actualRuns: integer('actual_runs').notNull(),
  points: integer('points').notNull(),
  outcome: text('outcome').$type<'exact' | 'adjacent' | 'miss' | 'void'>().notNull(),
  settledAt: timestamp('settled_at', { withTimezone: true }).notNull().defaultNow(),
});

export const leaderboardEntries = pgTable(
  'leaderboard_entries',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    points: integer('points').notNull().default(0),
    predictionsTotal: integer('predictions_total').notNull().default(0),
    exactHits: integer('exact_hits').notNull().default(0),
    adjacentHits: integer('adjacent_hits').notNull().default(0),
    currentStreak: integer('current_streak').notNull().default(0),
    bestStreak: integer('best_streak').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.matchId, t.userId] }),
    index('idx_leaderboard_rank').on(t.matchId, t.points, t.exactHits, t.updatedAt),
  ],
);

// ---------- Chat ----------

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    clientMsgId: text('client_msg_id'),
    text: text('text').notNull(),
    moderationStatus: text('moderation_status').$type<'approved'>().notNull().default('approved'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('chat_user_client_msg_unique').on(t.userId, t.clientMsgId),
    index('idx_chat_match_time').on(t.matchId, t.createdAt, t.id),
  ],
);

// ---------- AI Artifacts & Telemetry ----------

export const aiCommentary = pgTable('ai_commentary', {
  seq: bigint('seq', { mode: 'number' })
    .primaryKey()
    .references(() => deliveries.seq),
  matchId: text('match_id').notNull(),
  gameId: integer('game_id').notNull(),
  text: text('text').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  source: text('source').$type<'ai' | 'fallback'>().notNull(),
  latencyMs: integer('latency_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const aiSummaries = pgTable(
  'ai_summaries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    gameId: integer('game_id')
      .notNull()
      .references(() => games.id),
    innings: integer('innings').notNull(),
    summaryText: text('summary_text').notNull(),
    highlights: jsonb('highlights').$type<string[]>().notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    source: text('source').$type<'ai' | 'fallback'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('ai_summaries_game_innings_unique').on(t.gameId, t.innings)],
);

export const aiUsageRecords = pgTable(
  'ai_usage_records',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    task: text('task').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    estimatedNeurons: integer('estimated_neurons').notNull().default(0),
    latencyMs: integer('latency_ms').notNull(),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_ai_usage_day').on(t.createdAt, t.provider, t.status)],
);

// ---------- Push Notifications ----------

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  matchId: text('match_id').notNull().default('demo'),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  lastSentSeq: bigint('last_sent_seq', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
