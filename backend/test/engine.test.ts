import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allPartnerships,
  freshMatch,
  current,
  maxBalls,
  maxWickets,
  prepare,
  phase,
  rate,
  strikeRate,
  bucket,
} from '../src/match.ts';
import type { Match, Outcome } from '../src/match.ts';
import { scorePredictionBucket } from '../../packages/shared/src/cricket.ts';
import { deliver } from '../src/engine.ts';
import { seeded, simulate } from '../src/generator.ts';

const play = (a: Outcome[], m = freshMatch()) => a.reduce((s, d) => deliver(s, d).state, m);
const dots = (n: number, m = freshMatch()) => play(Array(n).fill({}), m);
test('Module 2: a last-ball single and end change cancel', () => {
  const c = current(play([{ bat: 4 }, { bat: 1 }, { bat: 3 }, { bat: 6 }, { bat: 2 }, { bat: 1 }]));
  assert.equal(c.runs, 17);
  assert.equal(c.striker, 'Rohit');
  assert.equal(c.batters.Rohit.runs, 14);
  assert.equal(c.batters.Kohli.balls, 1);
});
test('Module 3: nine deliveries, six legal, seven faced, 23 team runs', () => {
  const c = current(
    play([
      { bat: 4 },
      { extra: 'wide' },
      { bat: 1 },
      { extra: 'noBall', bat: 6 },
      { extra: 'wide' },
      {},
      { extra: 'legBye', extraRuns: 1 },
      { bat: 2 },
      { bat: 6 },
    ]),
  );
  assert.deepEqual(
    [c.deliveries, c.legalBalls, c.runs, c.batters.Rohit.runs, c.batters.Kohli.runs],
    [9, 6, 23, 13, 6],
  );
  assert.equal(c.batters.Rohit.balls + c.batters.Kohli.balls, 7);
  assert.equal(c.bowlers.Starc.runs, 22);
  assert.equal(c.freeHit, false);
});
test('Module 4: caught on sixth legal ball puts surviving batter on strike', () => {
  const c = current(
    play([
      { bat: 4 },
      { bat: 1 },
      { wicket: 'bowled' },
      { bat: 6 },
      { extra: 'wide' },
      { bat: 1 },
      { wicket: 'caught' },
    ]),
  );
  assert.deepEqual(
    [c.runs, c.wickets, c.striker, c.nonStriker, c.bowlers.Starc.wickets],
    [13, 2, 'Gill', 'Pant', 2],
  );
});
test('free hit survives wides and more no-balls, then expires', () => {
  const m = play([{ extra: 'noBall' }, { extra: 'noBall' }, { extra: 'wide' }]);
  assert.throws(() => deliver(m, { wicket: 'caught' }));
  assert.throws(() => deliver(m, { extra: 'wide', wicket: 'stumped' }));
  const b = deliver(m, {}).event;
  assert.ok(b.isFreeHit && !b.nextFreeHit);
  assert.equal(current(m).legalBalls, 0);
});
test('run out on free hit retains the completed run, no bowler wicket', () => {
  const m = play([{ extra: 'noBall' }, { wicket: 'runOut', runOutEnd: 'nonStriker', bat: 1 }]);
  const c = current(m);
  assert.deepEqual([c.striker, c.nonStriker, c.runs, c.bowlers.Starc.wickets], ['Gill', 'Rohit', 2, 0]);
});
test('stumping on wide and wide with completed run', () => {
  const c = current(
    play([
      { extra: 'wide', wicket: 'stumped' },
      { extra: 'wide', extraRuns: 1 },
    ]),
  );
  assert.deepEqual(
    [c.striker, c.nonStriker, c.legalBalls, c.inOver, c.runs, c.wickets],
    ['Kohli', 'Gill', 0, 2, 3, 1],
  );
});
test('phase, rate and bucket boundaries', () => {
  assert.equal(phase(current(dots(35))), 'powerplay');
  assert.equal(phase(current(dots(36))), 'middle');
  assert.equal(phase(current(dots(90))), 'death');
  assert.equal(rate(145, 93), 9.35);
  assert.equal(rate(1, 0), null);
  assert.deepEqual([5, 6, 10, 11].map(bucket), ['0-5', '6-10', '6-10', '11+']);
});
test('ten wickets close innings and give opponents a full chase', () => {
  const m = play(Array(10).fill({ wicket: 'bowled' }));
  const next = current(prepare(m));
  assert.ok(current(m).done);
  assert.equal(maxBalls(next), 120);
  assert.equal(next.target, 1);
  const { event, state } = deliver(m, { extra: 'wide', wicket: 'stumped' });
  assert.equal(event.result?.margin, 10);
  assert.equal(event.score.legalBalls, 0);
  const reset = deliver(state, {}).event;
  assert.deepEqual([reset.seq, reset.gameId, reset.innings], [12, 2, 1]);
});
test('winning no-ball ends before bat runs, winning legal six counts in full', () => {
  const m = dots(120);
  assert.equal(deliver(m, { extra: 'noBall', bat: 6 }).event.runs, 1);
  assert.equal(deliver(m, { bat: 6 }).event.runs, 6);
});
test('defending side wins by runs, not target minus chase', () => {
  const m = dots(239, play([{ bat: 4 }]));
  assert.deepEqual(m.result, { winner: 'IND', by: 'runs', margin: 4, superOver: 0 });
});
test('repeat tie-breaks reverse order and replace dismissed batters and bowler', () => {
  const m = dots(240);
  const first = current(prepare(m));
  assert.equal(first.team, 'AUS');
  const twoOuts: Outcome[] = [{ wicket: 'caught' }, { wicket: 'bowled' }];
  const tiedAgain = play([...twoOuts, ...twoOuts], m);
  const second = current(prepare(tiedAgain));
  assert.equal(second.team, 'IND');
  assert.equal(second.superOver, 2);
  assert.deepEqual(second.lineup.slice(0, 2), ['Kohli', 'Pant']); // Rohit and Gill were out.
  const chase = dots(6, tiedAgain);
  assert.notEqual(current(prepare(chase)).bowler, first.bowler);
  assert.equal(deliver(chase, { bat: 1 }).event.result?.winner, 'AUS');
});
test('fixed seed, 25,000 deliveries across many matches preserve invariants', () => {
  let m = freshMatch();
  const rng = seeded(100);
  for (let seq = 1; seq <= 25000; seq++) {
    const { state, event } = simulate(m, rng);
    const c = current(state);
    assert.equal(event.seq, seq);
    assert.equal(
      c.runs,
      Object.values(c.batters).reduce((s, b) => s + b.runs, 0) +
        Object.values(c.extras).reduce((s, x) => s + x, 0),
    );
    assert.equal(
      c.legalBalls,
      Object.values(c.bowlers).reduce((s, x) => s + x.balls, 0),
    );
    assert.equal(c.wickets, Object.values(c.batters).filter((p) => p.out).length);
    assert.equal(c.fallOfWickets.length, c.wickets);
    assert.equal(
      c.runs,
      c.overs.reduce((s, o) => s + o.runs, 0),
    );
    assert.equal(
      c.legalBalls,
      c.overs.reduce((s, o) => s + o.legalBalls, 0),
    );
    const partnerships = allPartnerships(c);
    assert.equal(
      c.runs,
      partnerships.reduce((s, p) => s + p.runs, 0),
    );
    assert.equal(
      c.legalBalls,
      partnerships.reduce((s, p) => s + p.balls, 0),
    );
    assert.equal(
      c.wickets,
      Object.values(c.bowlers).reduce((s, b) => s + b.wickets, 0) +
        c.fallOfWickets.filter((f) => !f.creditedToBowler).length,
    );
    assert.ok(c.dotBalls <= c.legalBalls);
    assert.ok(c.legalBalls <= maxBalls(c) && c.wickets <= maxWickets(c));
    assert.ok(c.bowlers[event.bowler].balls <= 24);
    if (!c.done) {
      assert.notEqual(c.striker, c.nonStriker);
      assert.ok(!c.batters[c.striker].out && !c.batters[c.nonStriker].out);
      if (event.overComplete) assert.notEqual(event.bowler, c.bowler);
    }
    m = state;
  }
  assert.ok(m.gameId > 100);
});

test('Phase 1: consecutive wides and wide boundary award full allowance', () => {
  const m = play([{ extra: 'wide' }, { extra: 'wide' }, { extra: 'wide' }]);
  const c = current(m);
  assert.equal(c.deliveries, 3);
  assert.equal(c.legalBalls, 0);
  assert.equal(c.inOver, 3);
  assert.equal(c.runs, 3);
  assert.equal(c.extras.wide, 3);
  assert.equal(c.batters.Rohit.balls, 0);
  assert.equal(c.bowlers.Starc.wides, 3);
  assert.equal(c.bowlers.Starc.runs, 3);

  // Winning chase needing 2 runs (IND scored 1 in innings 1 -> target 2), wide runs to the boundary -> 5 wides counted in full.
  const chaseNeed2 = dots(119, play([{ bat: 1 }]));
  const wideBoundary = deliver(chaseNeed2, { extra: 'wide', extraRuns: 4 });
  assert.equal(wideBoundary.event.runs, 5);
  assert.equal(wideBoundary.event.completedPhysicalRuns, 0);
  assert.equal(wideBoundary.event.extras, 5);
  assert.equal(wideBoundary.event.result?.winner, 'AUS');
});

test('Phase 1: hit wicket rules on legal ball, wide, no-ball, and free hit', () => {
  const onLegal = deliver(freshMatch(), { wicket: 'hitWicket' });
  assert.equal(onLegal.event.isWicket, true);
  assert.equal(onLegal.event.wicket, 'hitWicket');
  assert.equal(onLegal.event.creditedToBowler, true);
  assert.equal(onLegal.event.dismissedByBowler, 'Starc');
  assert.equal(current(onLegal.state).bowlers.Starc.wickets, 1);

  const onWide = deliver(freshMatch(), { extra: 'wide', wicket: 'hitWicket' });
  assert.equal(onWide.event.isWicket, true);
  assert.equal(onWide.event.isLegal, false);
  assert.equal(onWide.event.creditedToBowler, true);
  assert.equal(current(onWide.state).batters.Rohit.balls, 0);

  const afterNoBall = deliver(freshMatch(), { extra: 'noBall' }).state;
  assert.throws(() => deliver(afterNoBall, { wicket: 'hitWicket' }));
  assert.throws(() => deliver(freshMatch(), { extra: 'noBall', wicket: 'hitWicket' }));
  assert.throws(() => deliver(afterNoBall, { extra: 'wide', wicket: 'hitWicket' }));
});

test('Phase 1: enriched dismissal attribution, FoW, partnerships, over summaries, and dot counts', () => {
  const m = play([
    { bat: 0 }, // dot
    { bat: 4 }, // boundary
    { extra: 'wide' }, // wide (not a dot, not batter ball faced)
    { extra: 'noBall', bat: 1 }, // NB + 1 physical run
    { wicket: 'runOut', runOutEnd: 'striker', bat: 0 }, // Kohli run out on free hit (was on strike after NB 1)
    { wicket: 'bowled' }, // Gill bowled by Starc
    { bat: 1 },
  ]);
  const c = current(m);
  assert.equal(c.fallOfWickets.length, 2);
  assert.equal(c.fallOfWickets[0].batter, 'Kohli');
  assert.equal(c.fallOfWickets[0].creditedToBowler, false);
  assert.equal(c.fallOfWickets[0].bowler, 'Starc');
  assert.equal(c.fallOfWickets[1].batter, 'Gill');
  assert.equal(c.fallOfWickets[1].creditedToBowler, true);
  assert.equal(c.batters.Kohli.dismissedBy, 'Starc');
  assert.equal(c.batters.Kohli.creditedToBowler, false);
  assert.equal(c.batters.Gill.dismissedBy, 'Starc');
  assert.equal(c.batters.Gill.creditedToBowler, true);
  assert.equal(c.bowlers.Starc.wides, 1);
  assert.equal(c.bowlers.Starc.noBalls, 1);
  assert.equal(c.bowlers.Starc.wickets, 1);
  assert.equal(c.dotBalls, 3); // ball 1 (0), runOut (0), bowled (0)
  assert.equal(c.overs.length, 1);
  assert.equal(c.overs[0].runs, 8);
  assert.equal(c.overs[0].wickets, 2);
  assert.equal(c.overs[0].deliveries, 7);
  assert.equal(c.overs[0].legalBalls, 5);
  assert.equal(c.overs[0].complete, false);
  assert.equal(c.partnerships.length, 2);
  assert.equal(c.partnerships[0].runs, 7);
  assert.equal(c.partnerships[0].balls, 3); // ball 1 (0), ball 2 (4), runOut (0) are legal; wide & NB are not.
  assert.equal(strikeRate(48, 27), 177.78);
  assert.equal(strikeRate(0, 0), null);
  assert.equal(scorePredictionBucket('0-5', '0-5'), 10);
  assert.equal(scorePredictionBucket('0-5', '6-10'), 3);
  assert.equal(scorePredictionBucket('0-5', '11+'), 0);
  assert.equal(scorePredictionBucket('11+', '6-10'), 3);
});

test('Phase 1: generator produces hitWicket and realistic match variety over seeded sample', () => {
  let m = freshMatch();
  const rng = seeded(2026);
  let hitWickets = 0;
  let superOvers = 0;
  const seenSuperGames = new Set<number>();
  for (let i = 0; i < 40000; i++) {
    const { state, event } = simulate(m, rng);
    if (event.wicket === 'hitWicket') hitWickets++;
    if (event.superOver > 0 && !seenSuperGames.has(event.gameId)) {
      seenSuperGames.add(event.gameId);
      superOvers++;
    }
    m = state;
  }
  assert.ok(hitWickets >= 1, `Expected at least 1 hitWicket in 40,000 balls, got ${hitWickets}`);
  assert.ok(superOvers >= 1, `Expected at least 1 Super Over in 40,000 balls, got ${superOvers}`);
});

test('Phase 1: Super Over tie exhausts roster safely when fewer than 2 batters remain', () => {
  // Tie regulation match first (0 vs 0).
  let m = dots(240);
  // Play 5 consecutive tied Super Overs (2 wickets lost by each team per SO -> 10 batters out each!).
  for (let so = 0; so < 5; so++) {
    m = play([{ wicket: 'caught' }, { wicket: 'bowled' }, { wicket: 'caught' }, { wicket: 'bowled' }], m);
  }
  assert.deepEqual(m.result, { winner: null, by: 'tie', margin: 0, superOver: 5 });
});
