import {
  bucket,
  current,
  emptyBowler,
  maxBalls,
  maxWickets,
  opponent,
  overs,
  phase,
  prepare,
  scheduledBowler,
  score,
  teams,
} from './match.ts';
import type { Card, Match, Outcome, OverSummary, Result } from './match.ts';

function check(c: Card, d: Outcome) {
  const { bat = 0, extra, extraRuns = 0, wicket } = d;
  if (bat && extra && extra !== 'noBall') throw Error('Bat runs conflict with extras');
  if (extraRuns && (!extra || extra === 'noBall')) throw Error('Invalid extra runs');
  if ((extra === 'bye' || extra === 'legBye') && !extraRuns) throw Error('Missing bye runs');
  if (d.runOutEnd && wicket !== 'runOut') throw Error('Invalid run out');
  if (!wicket) return;
  if ((c.freeHit || extra === 'noBall') && wicket !== 'runOut') throw Error('Protected delivery');
  if (extra === 'wide' && !['runOut', 'stumped', 'hitWicket'].includes(wicket))
    throw Error('Invalid wide wicket');
  if ((bat || extraRuns) && wicket !== 'runOut') throw Error('Invalid scoring dismissal');
  if (bat >= 4 || extraRuns >= 4) throw Error('Cannot run out on a boundary');
}

function decide(c: Card, cards: Card[]): Result | null {
  if (c.target === null) return null;
  const superOver = c.superOver;
  if (c.runs >= c.target)
    return { winner: c.team, by: 'wickets', margin: maxWickets(c) - c.wickets, superOver };
  if (c.runs < c.target - 1)
    return { winner: opponent(c.team), by: 'runs', margin: c.target - 1 - c.runs, superOver };
  // Extremely long tied games can exhaust eligible Super Over batters (< 2 remaining).
  if (
    Object.values(teams).some(
      (roster) => roster.filter((p) => !cards.some((a) => a.superOver && a.batters[p]?.out)).length < 2,
    )
  )
    return { winner: null, by: 'tie', margin: 0, superOver };
  return null;
}

function swap(c: Card) {
  [c.striker, c.nonStriker] = [c.nonStriker, c.striker];
}

// Pure transition. No clock, database, network, random draws, or AI here.
export function deliver(previous: Match, input: Outcome) {
  const m = structuredClone(prepare(previous));
  const c = current(m);
  check(c, input);

  const { team, innings, superOver, striker: batter, nonStriker, bowler, freeHit } = c;
  const over = Math.floor(c.legalBalls / 6) + 1;
  const ball = (c.legalBalls % 6) + 1;
  const stage = phase(c);
  const extra = input.extra;
  const legal = extra !== 'wide' && extra !== 'noBall';

  // Winning automatic extra (wide / no-ball) terminates play immediately before subsequent shot or stumping (MCC Law 16/21).
  const need = c.target === null ? Infinity : c.target - c.runs;
  const automatic = legal ? 0 : 1;
  const remaining = need - automatic;
  // Boundaries (4/6, including wide boundary extraRuns=4) award the full boundary allowance.
  const limit = (n = 0) => (remaining <= 0 ? 0 : n >= 4 ? n : Math.min(n, remaining));
  const bat = limit(input.bat);
  const additional = limit(input.extraRuns);
  const extras = automatic + additional;
  const total = bat + extras;
  // Completed physical runs strictly exclude automatic extras and boundary allowances (4/6).
  const completedPhysicalRuns = (bat < 4 ? bat : 0) + (additional < 4 ? additional : 0);

  const wicket = total >= need ? undefined : input.wicket;
  const out = wicket ? (input.runOutEnd === 'nonStriker' ? nonStriker : batter) : null;
  const creditedToBowler = !!(out && wicket && wicket !== 'runOut');
  const charged = bat + (extra === 'wide' || extra === 'noBall' ? extras : 0);

  // Advance sequence before recording FoW/over/partnership anchors.
  m.seq++;

  const hitter = c.batters[batter];
  const bowling = (c.bowlers[bowler] ??= emptyBowler());

  hitter.runs += bat;
  if (extra !== 'wide') {
    hitter.balls++;
    if (bat === 0) hitter.dots++;
  }
  if (bat === 4) hitter.fours++;
  if (bat === 6) hitter.sixes++;

  bowling.runs += charged;
  if (extra === 'wide') bowling.wides++;
  if (extra === 'noBall') bowling.noBalls++;

  c.chargedThisOver += charged;
  c.runs += total;
  c.overRuns += total;
  c.deliveries++;
  c.inOver++;
  if (extra) c.extras[extra] += extras;

  if (legal) {
    c.legalBalls++;
    bowling.balls++;
    if (total === 0) c.dotBalls++;
    if (charged === 0) bowling.dots++;
  }

  // Partnership tracking (balls = legal balls for exact sum(partnership.balls) === innings.legalBalls).
  if (c.currentPartnership.startSeq === 0) c.currentPartnership.startSeq = m.seq;
  c.currentPartnership.runs += total;
  if (legal) c.currentPartnership.balls++;
  c.currentPartnership.endSeq = m.seq;
  c.partnership = c.currentPartnership.runs;

  // Per-over summary tracking (O(1) incremental update).
  let overRec: OverSummary | undefined = c.overs[c.overs.length - 1];
  if (!overRec || overRec.over !== over) {
    overRec = {
      over,
      bowler,
      phase: stage,
      runs: 0,
      charged: 0,
      extras: 0,
      wickets: 0,
      legalBalls: 0,
      deliveries: 0,
      dots: 0,
      complete: false,
      maiden: false,
      bucket: null,
      firstSeq: m.seq,
      lastSeq: m.seq,
    };
    c.overs.push(overRec);
  }
  overRec.runs += total;
  overRec.charged += charged;
  overRec.extras += extras;
  overRec.deliveries++;
  overRec.lastSeq = m.seq;
  if (legal) {
    overRec.legalBalls++;
    if (total === 0) overRec.dots++;
  }

  // Free hit survives wides and subsequent no-balls, and expires after the next legal ball (MCC Law 21.19).
  c.freeHit = extra === 'noBall' || (freeHit && !legal);

  // Only completed physical runs change ends. Automatic extras never do.
  if (completedPhysicalRuns % 2 === 1) swap(c);

  if (out && wicket) {
    c.wickets++;
    overRec.wickets++;
    c.batters[out].out = wicket;
    c.batters[out].dismissedBy = bowler;
    c.batters[out].creditedToBowler = creditedToBowler;
    if (creditedToBowler) bowling.wickets++;

    c.fallOfWickets.push({
      wicket: c.wickets,
      batter: out,
      dismissal: wicket,
      bowler,
      creditedToBowler,
      teamRuns: c.runs,
      legalBalls: c.legalBalls,
      overs: overs(c.legalBalls),
      seq: m.seq,
    });

    c.partnerships.push({ ...c.currentPartnership, active: false, endSeq: m.seq });
    c.partnership = 0;
  }

  const overComplete = legal && c.legalBalls % 6 === 0;
  const overRuns = c.overRuns;
  const deliveryInOver = c.inOver;
  const overBucket = overComplete ? bucket(overRuns) : null;

  if (overComplete) {
    overRec.complete = true;
    overRec.bucket = overBucket;
    if (c.chargedThisOver === 0) {
      bowling.maidens++;
      overRec.maiden = true;
    }
  }

  c.done = c.legalBalls >= maxBalls(c) || c.wickets >= maxWickets(c) || total >= need;

  if (c.done) {
    c.freeHit = false;
    c.currentPartnership.active = false;
    m.result = decide(c, m.cards);
  } else {
    if (out && wicket) {
      // MCC Law 18.12: incoming batter replaces dismissed batter's slot; run-outs occur after completed runs.
      const slot = c.striker === out ? 'striker' : 'nonStriker';
      c[slot] = c.lineup[c.wickets + 1];
      c.currentPartnership = {
        wicket: c.wickets + 1,
        batterA: c.striker,
        batterB: c.nonStriker,
        runs: 0,
        balls: 0,
        startSeq: 0,
        endSeq: null,
        active: true,
      };
    }
    if (overComplete) {
      swap(c);
      c.bowler = scheduledBowler(c);
      c.overRuns = c.chargedThisOver = c.inOver = 0;
    }
  }

  const event = {
    type: 'ball' as const,
    matchId: 'demo' as const,
    seq: m.seq,
    gameId: m.gameId,
    innings,
    superOver,
    team,
    phase: stage,
    over,
    ball,
    deliveryInOver,
    batter,
    nonStriker,
    bowler,
    isLegal: legal,
    isFreeHit: freeHit,
    nextFreeHit: c.freeHit,
    runs: total,
    batterRuns: bat,
    extras,
    extraType: extra ?? null,
    charged,
    completedPhysicalRuns,
    isWicket: !!wicket,
    wicket: wicket ?? null,
    dismissed: out,
    dismissedByBowler: creditedToBowler ? bowler : null,
    creditedToBowler,
    overRuns,
    overComplete,
    bucket: overBucket,
    score: score(c),
    nextStriker: c.done ? null : c.striker,
    inningsComplete: c.done,
    result: m.result,
  };

  return { state: m, event };
}

export type Ball = ReturnType<typeof deliver>['event'];
