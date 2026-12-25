import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { MatchSnapshot } from '../types';

/**
 * Broadcast-style vertical digit flipboard roller.
 * Only animates individual digits that actually changed, keeping tabular width locked.
 */
export function ScoreRollNumber({ value, className = '' }: { value: number; className?: string }) {
  const reduced = useReducedMotion();
  const digits = String(value).split('');

  return (
    <span className={`inline-flex items-baseline tabular-nums ${className}`}>
      {digits.map((digit, i) => {
        // Key from right so units/tens stay aligned when score crosses 9->10 or 99->100.
        const slot = digits.length - 1 - i;
        return (
          <span key={slot} className="relative inline-block overflow-hidden align-baseline">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={digit}
                initial={reduced ? { opacity: 1 } : { y: '65%', opacity: 0 }}
                animate={{ y: '0%', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { y: '-65%', opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
                className="inline-block"
              >
                {digit}
              </motion.span>
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}

/**
 * Transparent, deterministic live momentum / win-probability estimate (NOT an official stat).
 * Uses only runs, target, wickets in hand, and legal balls remaining.
 */
export function computeWinProbability(snapshot: MatchSnapshot): {
  battingTeam: string;
  bowlingTeam: string;
  battingPct: number;
  bowlingPct: number;
} {
  const card = snapshot.cards[snapshot.cards.length - 1];
  const battingTeam = snapshot.team;
  const bowlingTeam = snapshot.team === 'IND' ? 'AUS' : 'IND';
  const wktsLeft = Math.max(0, (card.superOver > 0 ? 2 : 10) - card.wickets);
  const maxBalls = card.superOver > 0 ? 6 : 120;
  const ballsLeft = Math.max(0, maxBalls - card.legalBalls);

  let raw = 50;

  if (snapshot.result) {
    if (snapshot.result.winner === battingTeam) raw = 100;
    else if (snapshot.result.winner === bowlingTeam) raw = 0;
    else raw = 50;
  } else if (snapshot.score.target !== null) {
    // Innings 2 chase: compare required run rate vs par chase rate (~8.5 RPO) + wicket buffer.
    const needed = snapshot.score.needed ?? Math.max(0, snapshot.score.target - card.runs);
    if (needed <= 0) raw = 100;
    else if (ballsLeft === 0 || wktsLeft === 0) raw = 0;
    else {
      const rrr = (needed * 6) / ballsLeft;
      const maxWkts = card.superOver > 0 ? 2 : 10;
      const wktFactor = ((wktsLeft / maxWkts) - 0.5) * 38;
      const rateFactor = (8.8 - rrr) * 6.5;
      raw = 50 + rateFactor + wktFactor;
    }
  } else {
    // Innings 1: compare projected score vs par T20 total (~165; ~14 for Super Over).
    const par = card.superOver > 0 ? 14 : 165;
    const crr = card.legalBalls > 0 ? (card.runs * 6) / card.legalBalls : 8.2;
    const proj = card.superOver > 0 ? crr : crr * 20;
    const maxWkts = card.superOver > 0 ? 2 : 10;
    const wktAdj = ((wktsLeft / maxWkts) - 0.65) * 28;
    const weight = Math.min(1, 0.25 + (card.legalBalls / maxBalls) * 0.75);
    raw = 50 + ((proj - par) * 0.75 + wktAdj) * weight;
  }

  const battingPct = Math.max(3, Math.min(97, snapshot.result ? raw : Math.round(raw)));
  return {
    battingTeam,
    bowlingTeam,
    battingPct,
    bowlingPct: 100 - battingPct,
  };
}

export function MomentumBar({ snapshot }: { snapshot: MatchSnapshot }) {
  const { battingTeam, bowlingTeam, battingPct, bowlingPct } = computeWinProbability(snapshot);
  const batColor = battingTeam === 'IND' ? '#3b82f6' : '#f59e0b';
  const bowlColor = bowlingTeam === 'IND' ? '#3b82f6' : '#f59e0b';

  return (
    <div className="mt-4 space-y-1.5" aria-label="Estimated live win probability">
      <div className="flex items-center justify-between text-xs font-bold uppercase tracking-[0.1em] tabular-nums">
        <span style={{ color: batColor }}>
          {battingTeam} {battingPct}%
        </span>
        <span className="text-[10px] font-semibold text-white/75 tracking-[0.14em]">
          Momentum · Model Est.
        </span>
        <span style={{ color: bowlColor }}>
          {bowlingPct}% {bowlingTeam}
        </span>
      </div>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/15">
        <motion.div
          className="h-full"
          initial={false}
          animate={{ width: `${battingPct}%` }}
          transition={{ duration: 0.55, ease: 'easeOut' }}
          style={{ backgroundColor: batColor }}
        />
        <motion.div
          className="h-full"
          initial={false}
          animate={{ width: `${bowlingPct}%` }}
          transition={{ duration: 0.55, ease: 'easeOut' }}
          style={{ backgroundColor: bowlColor }}
        />
      </div>
    </div>
  );
}
