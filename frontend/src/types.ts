export type Team = 'IND' | 'AUS';
export type Bucket = '0-5' | '6-10' | '11+';
export type TabId =
  | 'live'
  | 'home'
  | 'feed'
  | 'scorecard'
  | 'predict'
  | 'leaderboard'
  | 'chat'
  | 'ask'
  | 'profile'
  | 'auth'
  | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number | null;
  target: number | null;
  needed: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
}

export interface BatterStats {
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dots: number;
  out: string | null;
  dismissedBy: string | null;
  creditedToBowler: boolean;
}

export interface BowlerStats {
  balls: number;
  runs: number;
  wickets: number;
  maidens: number;
  wides: number;
  noBalls: number;
  dots: number;
}

export interface PartnershipRecord {
  wicket: number;
  batterA: string;
  batterB: string;
  runs: number;
  balls: number;
  active: boolean;
}

export interface FallOfWicket {
  wicket: number;
  batter: string;
  dismissal: string;
  bowler: string;
  creditedToBowler: boolean;
  teamRuns: number;
  legalBalls: number;
  overs: string;
  seq: number;
}

export interface OverSummary {
  over: number;
  bowler: string;
  phase: string;
  runs: number;
  charged: number;
  extras: number;
  wickets: number;
  legalBalls: number;
  deliveries: number;
  dots: number;
  complete: boolean;
  maiden: boolean;
  bucket: Bucket | null;
}

export interface Card {
  innings: number;
  superOver: number;
  team: Team;
  target: number | null;
  lineup: string[];
  batters: Record<string, BatterStats>;
  bowlers: Record<string, BowlerStats>;
  striker: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  extras: { wide: number; noBall: number; bye: number; legBye: number };
  wickets: number;
  legalBalls: number;
  deliveries: number;
  dotBalls: number;
  overRuns: number;
  inOver: number;
  currentPartnership: PartnershipRecord;
  partnerships: PartnershipRecord[];
  fallOfWickets: FallOfWicket[];
  overs: OverSummary[];
  freeHit: boolean;
  done: boolean;
}

export interface MatchResult {
  winner: Team | null;
  margin: number;
  by: 'runs' | 'wickets' | 'tie';
  superOver: number;
}

export interface PredictionWindow {
  gameId: number;
  innings: number;
  currentOver: number;
  currentOverLocked: boolean;
  nextOpenOver: number | null;
  maxOvers: number;
}

export interface MatchSnapshot {
  id: string;
  gameId: number;
  seq: number;
  teams: string[];
  result: MatchResult | null;
  innings: number;
  team: Team;
  score: ScoreSnapshot;
  inningsComplete: boolean;
  cards: Card[];
  predictionWindow?: PredictionWindow;
}

export interface BallEvent {
  type: 'ball';
  matchId: string;
  seq: number;
  gameId: number;
  innings: number;
  superOver: number;
  team: Team;
  phase: string;
  over: number;
  ball: number;
  deliveryInOver: number;
  batter: string;
  nonStriker: string;
  bowler: string;
  isLegal: boolean;
  isFreeHit: boolean;
  nextFreeHit: boolean;
  runs: number;
  batterRuns: number;
  extras: number;
  extraType: 'wide' | 'noBall' | 'bye' | 'legBye' | null;
  charged: number;
  isWicket: boolean;
  wicket: string | null;
  dismissed: string | null;
  overRuns: number;
  overComplete: boolean;
  bucket: Bucket | null;
  score: ScoreSnapshot;
  inningsComplete: boolean;
  result: MatchResult | null;
  timestamp: number;
}

export interface CommentaryItem {
  seq: number;
  gameId: number;
  text: string;
  source: 'ai' | 'fallback';
  provider: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  exactHits: number;
  adjacentHits: number;
  accuracy: number;
  currentStreak: number;
  bestStreak: number;
}

export interface ChatMessage {
  id: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummary {
  id: string;
  gameId: number;
  innings: number;
  summaryText: string;
  highlights: [string, string, string];
  provider: string;
  source: 'ai' | 'fallback';
}

export interface AdminMetrics {
  instanceId: string;
  uptimeSeconds: number;
  simulationMode: string;
  ballIntervalMs: number;
  currentGameId: number;
  currentSeq: number;
  dbStatus: string;
  redisStatus: string;
  activeInstances: number;
  activeViewersTotal: number;
  ws: {
    connectedClients: number;
    replayingClients: number;
    highestKnownSeq: number;
    totalSent: number;
    totalDroppedDuplicates: number;
    totalGapFills: number;
    totalSlowDisconnects: number;
    totalWatchdogRecovered: number;
    busHealthy: boolean;
    lastEventAtMs: number | null;
  };
  clientLatency: {
    sampleCount: number;
    avgMs: number | null;
    p95Ms: number | null;
    maxMs: number | null;
  };
  ai: {
    configuredProviders: Array<{ name: string; model: string; circuit: string }>;
    quota: {
      dayUtc: string;
      requests: number;
      promptTokens: number;
      completionTokens: number;
      estimatedNeurons: number;
      dailyNeuronBudget: number;
      errors: number;
      failureRate: number;
      avgLatencyMs: number;
    };
  };
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
}
