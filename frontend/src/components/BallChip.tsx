import type { BallEvent } from '../types';

export function BallChip({ ball }: { ball: BallEvent }) {
  let label = String(ball.runs);
  let cls = 'bg-black/35 text-white border-white/55 font-bold';

  if (ball.isWicket) {
    label = 'W';
    cls = 'bg-[#dc2626] text-white border-white/70 font-black shadow-md';
  } else if (ball.extraType === 'wide') {
    label = ball.runs > 1 ? `Wd${ball.runs}` : 'Wd';
    cls = 'bg-[#f59e0b]/30 text-[#ffd166] border-[#ffd166] font-bold';
  } else if (ball.extraType === 'noBall') {
    label = ball.batterRuns > 0 ? `Nb+${ball.batterRuns}` : 'Nb';
    cls = 'bg-black/30 text-[#ffd166] border-[#ffd166] border-dashed font-bold';
  } else if (ball.batterRuns === 6) {
    label = '6';
    cls = 'bg-[#0284c7] text-white border-white/70 font-black shadow-md';
  } else if (ball.batterRuns === 4) {
    label = '4';
    cls = 'bg-[#f59e0b] text-[#0b1912] border-white/70 font-black shadow-md';
  } else if (ball.runs === 0) {
    label = '•';
    cls = 'bg-black/20 text-white border-white/45 font-bold';
  }

  return (
    <span
      title={`Over ${ball.over - 1}.${ball.ball} — ${ball.bowler} to ${ball.batter}`}
      style={{ textShadow: 'none' }}
      className={`inline-flex h-10 min-w-10 items-center justify-center rounded-full border-[1.5px] px-2 font-display text-xl leading-none tracking-wide tabular-nums ${cls}`}
    >
      {label}
    </span>
  );
}
