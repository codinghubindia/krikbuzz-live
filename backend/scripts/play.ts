import { freshMatch, current, prepare } from '../src/match.ts';
import { simulate, seeded } from '../src/generator.ts';

const seed = Number(process.argv[2] ?? 42);
const count = Number(process.argv[3] ?? 1);
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(count) || count < 1)
  throw Error('Use integer seed and positive match count');
const rng = seeded(seed);
let state = freshMatch();
do {
  const ready = prepare(state);
  const { event: b, state: next } = simulate(ready, rng);
  state = next;
  if (current(ready).deliveries === 0)
    console.log('\nGame', b.gameId, 'innings', b.innings, b.team, 'target', b.score.target ?? 'setting');
  if (count === 1 || b.inningsComplete) {
    console.log(
      '#' + b.seq,
      b.score.overs,
      b.bowler,
      'to',
      b.batter,
      b.extraType ?? '',
      '+' + b.runs,
      b.wicket ?? '',
      b.dismissed ?? '',
      b.team,
      b.score.runs + '/' + b.score.wickets,
      b.isFreeHit ? '(free hit)' : '',
    );
  }
  if (b.result) console.log('Result', b.result);
} while (!state.result || state.gameId < count);
