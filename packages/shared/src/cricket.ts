export type Team = 'IND' | 'AUS';

export type PlayerRole = 'batter' | 'allrounder' | 'wicketkeeper' | 'bowler';

export interface PlayerProfile {
  name: string;
  team: Team;
  role: PlayerRole;
  battingOrder: number;
  /** Hand-selected relative T20 batting skill (0.0 to 1.0). */
  battingSkill: number;
  /** Hand-selected relative T20 bowling skill (0.0 to 1.0). */
  bowlingSkill: number;
}

export type ExtraType = 'wide' | 'noBall' | 'bye' | 'legBye';
export type Dismissal = 'bowled' | 'caught' | 'lbw' | 'stumped' | 'hitWicket' | 'runOut';
export type Phase = 'powerplay' | 'middle' | 'death' | 'super';

export const ALLOWED_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof ALLOWED_BUCKETS)[number];

export const PREDICTION_POINTS = {
  exact: 10,
  adjacent: 3,
  miss: 0,
} as const;

export const SIMULATION_MODES = ['continuous', 'demand'] as const;
export type SimulationMode = (typeof SIMULATION_MODES)[number];

export type Outcome = {
  bat?: 0 | 1 | 2 | 3 | 4 | 6;
  extra?: ExtraType;
  /** Runs physically completed on a wide, bye, or leg-bye (boundary allowance if 4). Automatic wide is separate. */
  extraRuns?: 0 | 1 | 2 | 3 | 4;
  wicket?: Dismissal;
  /** Identity before the ball starts. */
  runOutEnd?: 'striker' | 'nonStriker';
};

export interface BatterStats {
  runs: number;
  /** Excludes wides; includes legal balls, no-balls, byes, and leg-byes. */
  balls: number;
  fours: number;
  sixes: number;
  /** Balls faced (excluding wides) where bat runs === 0. */
  dots: number;
  out: Dismissal | null;
  /** Bowler who delivered the ball on which this batter was dismissed. */
  dismissedBy: string | null;
  /** False for run-outs (bowler does not receive wicket credit). */
  creditedToBowler: boolean;
}

export interface BowlerStats {
  /** Integer legal deliveries bowled. NEVER store decimal overs. */
  balls: number;
  /** Runs charged to the bowler (excludes byes and leg-byes). */
  runs: number;
  /** Dismissals credited to the bowler (excludes run-outs). */
  wickets: number;
  maidens: number;
  /** Count of wide deliveries bowled (not total wide runs). */
  wides: number;
  /** Count of no-ball deliveries bowled (not total no-ball runs). */
  noBalls: number;
  /** Legal deliveries with zero runs charged to the bowler. */
  dots: number;
}

export interface PartnershipRecord {
  wicket: number;
  batterA: string;
  batterB: string;
  runs: number;
  /** Integer legal balls faced during this partnership (sum across partnerships === innings.legalBalls). */
  balls: number;
  startSeq: number;
  endSeq: number | null;
  active: boolean;
}

export interface FallOfWicket {
  wicket: number;
  batter: string;
  dismissal: Dismissal;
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
  phase: Phase;
  runs: number;
  charged: number;
  extras: number;
  wickets: number;
  legalBalls: number;
  deliveries: number;
  /** Legal deliveries with zero total team runs. */
  dots: number;
  complete: boolean;
  maiden: boolean;
  bucket: Bucket | null;
  firstSeq: number;
  lastSeq: number;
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
  /** Integer legal deliveries bowled in innings. NEVER store decimal overs. */
  legalBalls: number;
  deliveries: number;
  /** Legal deliveries in innings with zero total team runs. */
  dotBalls: number;
  overRuns: number;
  chargedThisOver: number;
  inOver: number;
  /** Scalar partnership runs kept for backward compatibility. */
  partnership: number;
  currentPartnership: PartnershipRecord;
  partnerships: PartnershipRecord[];
  fallOfWickets: FallOfWicket[];
  overs: OverSummary[];
  freeHit: boolean;
  done: boolean;
}

export type Result = {
  winner: Team | null;
  margin: number;
  by: 'runs' | 'wickets' | 'tie';
  superOver: number;
};

export interface Match {
  gameId: number;
  seq: number;
  cards: Card[];
  result: Result | null;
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

export const maxBalls = (c: Pick<Card, 'superOver'>) => (c.superOver ? 6 : 120);

export const maxWickets = (c: Pick<Card, 'superOver' | 'lineup'>) =>
  c.superOver ? Math.min(2, c.lineup.length - 1) : 10;

export const overs = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export const rate = (runs: number, legalBalls: number): number | null =>
  legalBalls ? Number(((runs * 6) / legalBalls).toFixed(2)) : null;

export const strikeRate = (runs: number, ballsFaced: number): number | null =>
  ballsFaced ? Number(((runs * 100) / ballsFaced).toFixed(2)) : null;

export const bucket = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

export function phase(c: Pick<Card, 'superOver' | 'legalBalls'>): Phase {
  if (c.superOver) return 'super';
  return c.legalBalls < 36 ? 'powerplay' : c.legalBalls < 90 ? 'middle' : 'death';
}

export function scorePredictionBucket(predicted: Bucket, actual: Bucket): number {
  if (predicted === actual) return PREDICTION_POINTS.exact;
  const idxA = ALLOWED_BUCKETS.indexOf(predicted);
  const idxB = ALLOWED_BUCKETS.indexOf(actual);
  return Math.abs(idxA - idxB) === 1 ? PREDICTION_POINTS.adjacent : PREDICTION_POINTS.miss;
}
