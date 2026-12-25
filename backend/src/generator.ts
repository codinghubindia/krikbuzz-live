import { current, maxBalls, phase, playerProfiles, prepare } from './match.ts';
import { deliver } from './engine.ts';
import type { Card, Dismissal, Match, Outcome, Phase } from './match.ts';

/**
 * Repeatable LCG PRNG for deterministic testing and debugging.
 * The running server uses Math.random by default.
 */
export function seeded(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/**
 * Hand-selected heuristic probabilities for realistic T20 simulation pacing.
 * Kept strictly separate from deterministic scoring rules in engine.ts.
 *
 * Weights order: [dot, 1, 2, 3, 4, 6, wicket]
 */
export const PROBABILITY_CONFIG = {
  phaseWeights: {
    powerplay: [36, 33, 8, 1, 13, 5, 4],
    middle: [31, 41, 11, 1, 9, 3, 4],
    death: [24, 30, 10, 1, 16, 11, 8],
    super: [22, 26, 11, 1, 18, 13, 9],
  } satisfies Record<Phase, readonly [number, number, number, number, number, number, number]>,
  extras: {
    baseWide: 0.032,
    baseNoBall: 0.011,
    baseByeLegBye: 0.023,
    deathSuperMultiplier: 1.25,
    wideStumpedProb: 0.014,
    wideHitWicketProb: 0.002,
    wideExtraRunProb: 0.06,
    wideBoundaryProb: 0.005,
    legByeShare: 0.65,
    singleByeShare: 0.85,
  },
  dismissalPool: [
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'caught',
    'bowled',
    'bowled',
    'bowled',
    'bowled',
    'lbw',
    'lbw',
    'stumped',
    'stumped',
    'runOut',
    'runOut',
    'hitWicket',
  ] as readonly Dismissal[],
} as const;

function draw<T>(choices: readonly T[], random: () => number): T {
  return choices[Math.floor(random() * choices.length)];
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function generate(c: Card, random: () => number): Outcome {
  const stage = phase(c);
  const batterSkill = playerProfiles[c.striker]?.battingSkill ?? 0.7;
  const bowlerSkill = playerProfiles[c.bowler]?.bowlingSkill ?? 0.75;
  // Skill ratio > 1 favors the batter; < 1 favors the bowler.
  const matchup = clamp(batterSkill / Math.max(0.45, bowlerSkill), 0.52, 1.35);

  // Extras occur slightly more in death/super overs and slightly less for elite bowlers.
  const phaseExtraMult = stage === 'death' || stage === 'super' ? PROBABILITY_CONFIG.extras.deathSuperMultiplier : 1;
  const controlMult = clamp(1.25 - bowlerSkill * 0.45, 0.78, 1.15);
  const wideProb = PROBABILITY_CONFIG.extras.baseWide * phaseExtraMult * controlMult;
  const noBallProb = PROBABILITY_CONFIG.extras.baseNoBall * phaseExtraMult * controlMult;
  const byeProb = PROBABILITY_CONFIG.extras.baseByeLegBye;

  const special = random();
  if (special < wideProb) {
    if (!c.freeHit) {
      const rareWicket = random();
      if (rareWicket < PROBABILITY_CONFIG.extras.wideStumpedProb) return { extra: 'wide', wicket: 'stumped' };
      if (rareWicket < PROBABILITY_CONFIG.extras.wideStumpedProb + PROBABILITY_CONFIG.extras.wideHitWicketProb)
        return { extra: 'wide', wicket: 'hitWicket' };
    }
    const extraRoll = random();
    if (extraRoll < PROBABILITY_CONFIG.extras.wideBoundaryProb) return { extra: 'wide', extraRuns: 4 };
    if (extraRoll < PROBABILITY_CONFIG.extras.wideBoundaryProb + PROBABILITY_CONFIG.extras.wideExtraRunProb)
      return { extra: 'wide', extraRuns: 1 };
    return { extra: 'wide', extraRuns: 0 };
  }
  if (special < wideProb + noBallProb) {
    const bat = draw([0, 0, 1, 1, 2, 4, 6] as const, random);
    return { extra: 'noBall', bat };
  }
  if (special < wideProb + noBallProb + byeProb) {
    return {
      extra: random() < PROBABILITY_CONFIG.extras.legByeShare ? 'legBye' : 'bye',
      extraRuns: random() < PROBABILITY_CONFIG.extras.singleByeShare ? 1 : 2,
    };
  }

  const w = [...PROBABILITY_CONFIG.phaseWeights[stage]];
  const ballsLeft = maxBalls(c) - c.legalBalls;
  const required = c.target === null ? 8.8 : (6 * (c.target - c.runs)) / ballsLeft;
  const chasePressure = clamp(required / 8.8, 0.5, 1.85);

  // Remaining wickets conservation: collapse teams play more conservatively outside the death/super overs.
  const wicketsLeft = c.superOver ? Math.max(1, 2 - c.wickets) : 10 - c.wickets;
  const conservationFactor =
    stage === 'death' || stage === 'super'
      ? 1.0
      : wicketsLeft <= 3
        ? 0.72
        : wicketsLeft <= 5
          ? 0.88
          : 1.0;

  const aggression = chasePressure * conservationFactor;

  // Apply matchup, aggression, and free-hit modifiers.
  w[0] *= clamp(1.2 - matchup * 0.25, 0.78, 1.3); // Dots rise when bowler dominates
  w[4] *= aggression * matchup; // Fours
  w[5] *= aggression * matchup * (c.freeHit ? 2.0 : 1.0); // Sixes
  w[6] *= c.freeHit ? 0.13 : clamp((chasePressure / matchup) * (stage === 'death' ? 1.05 : 1.0), 0.5, 2.1);

  let roll = random() * w.reduce((a, b) => a + b, 0);
  for (const [index, bat] of ([0, 1, 2, 3, 4, 6] as const).entries()) {
    roll -= w[index];
    if (roll < 0) return { bat };
  }

  const wicket: Dismissal = c.freeHit ? 'runOut' : draw(PROBABILITY_CONFIG.dismissalPool, random);
  if (wicket === 'runOut') {
    return {
      wicket,
      bat: random() < 0.25 ? 1 : 0,
      runOutEnd: random() < 0.5 ? 'striker' : 'nonStriker',
    };
  }
  return { wicket };
}

export function simulate(m: Match, random = Math.random) {
  const ready = prepare(m);
  return deliver(ready, generate(current(ready), random));
}
