import {
  bucket,
  maxBalls,
  maxWickets,
  overs,
  phase,
  rate,
  strikeRate,
  type BatterStats,
  type BowlerStats,
  type Bucket,
  type Card,
  type Dismissal,
  type ExtraType,
  type FallOfWicket,
  type Match,
  type Outcome,
  type OverSummary,
  type PartnershipRecord,
  type Phase,
  type PlayerProfile,
  type Result,
  type ScoreSnapshot,
  type Team,
} from '../../packages/shared/src/cricket.ts';

export { bucket, maxBalls, maxWickets, overs, phase, rate, strikeRate };
export type {
  BatterStats,
  BowlerStats,
  Bucket,
  Card,
  Dismissal,
  ExtraType,
  FallOfWicket,
  Match,
  Outcome,
  OverSummary,
  PartnershipRecord,
  Phase,
  PlayerProfile,
  Result,
  ScoreSnapshot,
  Team,
};

export const teams = {
  IND: [
    'Rohit',
    'Kohli',
    'Gill',
    'Pant',
    'Surya',
    'Hardik',
    'Jadeja',
    'Axar',
    'Bumrah',
    'Arshdeep',
    'Kuldeep',
  ],
  AUS: [
    'Head',
    'Warner',
    'Marsh',
    'Maxwell',
    'Inglis',
    'David',
    'Stoinis',
    'Cummins',
    'Starc',
    'Hazlewood',
    'Zampa',
  ],
} as const satisfies Record<Team, readonly string[]>;

/**
 * Hand-selected synthetic T20 skill assumptions for demonstration only.
 * Not trained on live match data and carry no real-world predictive validity.
 */
export const playerProfiles: Record<string, PlayerProfile> = {
  Rohit: { name: 'Rohit', team: 'IND', role: 'batter', battingOrder: 1, battingSkill: 0.92, bowlingSkill: 0.2 },
  Kohli: { name: 'Kohli', team: 'IND', role: 'batter', battingOrder: 2, battingSkill: 0.94, bowlingSkill: 0.2 },
  Gill: { name: 'Gill', team: 'IND', role: 'batter', battingOrder: 3, battingSkill: 0.87, bowlingSkill: 0.15 },
  Pant: { name: 'Pant', team: 'IND', role: 'wicketkeeper', battingOrder: 4, battingSkill: 0.86, bowlingSkill: 0.1 },
  Surya: { name: 'Surya', team: 'IND', role: 'batter', battingOrder: 5, battingSkill: 0.93, bowlingSkill: 0.15 },
  Hardik: { name: 'Hardik', team: 'IND', role: 'allrounder', battingOrder: 6, battingSkill: 0.83, bowlingSkill: 0.78 },
  Jadeja: { name: 'Jadeja', team: 'IND', role: 'allrounder', battingOrder: 7, battingSkill: 0.72, bowlingSkill: 0.80 },
  Axar: { name: 'Axar', team: 'IND', role: 'allrounder', battingOrder: 8, battingSkill: 0.68, bowlingSkill: 0.82 },
  Bumrah: { name: 'Bumrah', team: 'IND', role: 'bowler', battingOrder: 9, battingSkill: 0.35, bowlingSkill: 0.96 },
  Arshdeep: { name: 'Arshdeep', team: 'IND', role: 'bowler', battingOrder: 10, battingSkill: 0.32, bowlingSkill: 0.86 },
  Kuldeep: { name: 'Kuldeep', team: 'IND', role: 'bowler', battingOrder: 11, battingSkill: 0.30, bowlingSkill: 0.89 },

  Head: { name: 'Head', team: 'AUS', role: 'batter', battingOrder: 1, battingSkill: 0.91, bowlingSkill: 0.35 },
  Warner: { name: 'Warner', team: 'AUS', role: 'batter', battingOrder: 2, battingSkill: 0.89, bowlingSkill: 0.1 },
  Marsh: { name: 'Marsh', team: 'AUS', role: 'allrounder', battingOrder: 3, battingSkill: 0.86, bowlingSkill: 0.65 },
  Maxwell: { name: 'Maxwell', team: 'AUS', role: 'allrounder', battingOrder: 4, battingSkill: 0.88, bowlingSkill: 0.70 },
  Inglis: { name: 'Inglis', team: 'AUS', role: 'wicketkeeper', battingOrder: 5, battingSkill: 0.82, bowlingSkill: 0.1 },
  David: { name: 'David', team: 'AUS', role: 'batter', battingOrder: 6, battingSkill: 0.81, bowlingSkill: 0.25 },
  Stoinis: { name: 'Stoinis', team: 'AUS', role: 'allrounder', battingOrder: 7, battingSkill: 0.77, bowlingSkill: 0.75 },
  Cummins: { name: 'Cummins', team: 'AUS', role: 'bowler', battingOrder: 8, battingSkill: 0.50, bowlingSkill: 0.88 },
  Starc: { name: 'Starc', team: 'AUS', role: 'bowler', battingOrder: 9, battingSkill: 0.42, bowlingSkill: 0.90 },
  Hazlewood: { name: 'Hazlewood', team: 'AUS', role: 'bowler', battingOrder: 10, battingSkill: 0.30, bowlingSkill: 0.91 },
  Zampa: { name: 'Zampa', team: 'AUS', role: 'bowler', battingOrder: 11, battingSkill: 0.28, bowlingSkill: 0.88 },
};

export const opponent = (team: Team): Team => (team === 'IND' ? 'AUS' : 'IND');

// Zero-based roster indices. Each scheduled bowler bowls four non-consecutive overs.
export const bowlingPlan = [8, 9, 8, 9, 7, 5, 10, 7, 5, 10, 5, 10, 7, 10, 5, 7, 8, 9, 8, 9] as const;

export function freshMatch(gameId = 1, seq = 0): Match {
  return { gameId, seq, cards: [newCard([], gameId % 2 ? 'IND' : 'AUS', null)], result: null };
}

export const current = (m: Match) => m.cards[m.cards.length - 1];

export function eligibleLineup(cards: Card[], team: Team): string[] {
  return teams[team].filter(
    (p) => !cards.some((c) => c.superOver && c.team === team && c.batters[p]?.out),
  );
}

export function scheduledBowler(c: Pick<Card, 'team' | 'superOver' | 'legalBalls'>): string {
  const slot = c.superOver ? (c.superOver % 2 ? 8 : 9) : bowlingPlan[Math.floor(c.legalBalls / 6)];
  return teams[opponent(c.team)][slot];
}

function emptyBatter(): BatterStats {
  return {
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    dots: 0,
    out: null,
    dismissedBy: null,
    creditedToBowler: false,
  };
}

export function emptyBowler(): BowlerStats {
  return { balls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0, dots: 0 };
}

function newCard(cards: Card[], team: Team, target: number | null): Card {
  const superOver = Math.floor(cards.length / 2);
  const lineup = eligibleLineup(cards, team);
  const striker = lineup[0];
  const nonStriker = lineup[1];
  return {
    innings: cards.length + 1,
    superOver,
    team,
    target,
    lineup,
    batters: Object.fromEntries(lineup.map((p) => [p, emptyBatter()])),
    bowlers: {},
    striker,
    nonStriker,
    bowler: scheduledBowler({ team, superOver, legalBalls: 0 }),
    runs: 0,
    extras: { wide: 0, noBall: 0, bye: 0, legBye: 0 },
    wickets: 0,
    legalBalls: 0,
    deliveries: 0,
    dotBalls: 0,
    overRuns: 0,
    chargedThisOver: 0,
    inOver: 0,
    partnership: 0,
    currentPartnership: {
      wicket: 1,
      batterA: striker,
      batterB: nonStriker,
      runs: 0,
      balls: 0,
      startSeq: 0,
      endSeq: null,
      active: true,
    },
    partnerships: [],
    fallOfWickets: [],
    overs: [],
    freeHit: false,
    done: false,
  };
}

// Keep the last delivery visible until the next tick, including the winning score.
export function prepare(m: Match): Match {
  if (m.result) return freshMatch(m.gameId + 1, m.seq);
  const c = current(m);
  if (!c.done) return m;
  // In a tie, the team that batted second in the previous round bats first next (ICC Appendix F).
  const next =
    c.target === null ? newCard(m.cards, opponent(c.team), c.runs + 1) : newCard(m.cards, c.team, null);
  return { ...m, cards: [...m.cards, next] };
}

export function score(c: Card): ScoreSnapshot {
  const remaining = maxBalls(c) - c.legalBalls;
  const needed = c.target === null ? null : Math.max(0, c.target - c.runs);
  return {
    runs: c.runs,
    wickets: c.wickets,
    legalBalls: c.legalBalls,
    overs: overs(c.legalBalls),
    runRate: rate(c.runs, c.legalBalls),
    target: c.target,
    needed,
    ballsRemaining: remaining,
    requiredRate: needed === null || c.done ? null : rate(needed, remaining),
  };
}

export function allPartnerships(c: Card): PartnershipRecord[] {
  const alreadyClosed = c.partnerships.some((p) => p.wicket === c.currentPartnership.wicket);
  if (alreadyClosed) return c.partnerships;
  if (c.currentPartnership.runs === 0 && c.currentPartnership.balls === 0 && c.partnerships.length > 0 && c.done) {
    return c.partnerships;
  }
  return [...c.partnerships, c.currentPartnership];
}
