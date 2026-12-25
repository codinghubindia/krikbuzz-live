import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { useAppStore } from '../store/useAppStore';
import { api, ApiError } from '../lib/api';
import { downloadMatchPoster } from '../lib/poster';
import { BallChip } from '../components/BallChip';
import { PlayerMonogram } from '../components/PlayerBadge';
import { MomentumBar, ScoreRollNumber } from '../components/ScoreRollNumber';
import { OverByOverChart, WormChart } from '../components/MatchCharts';
import type { BallEvent, Bucket } from '../types';

function formatBriefDelivery(ball: BallEvent): string {
  if (ball.isWicket) {
    return `${ball.bowler} to ${ball.batter}: WICKET! ${ball.dismissed} (${ball.wicket}) — ${ball.team} ${ball.score.runs}/${ball.score.wickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `${ball.bowler} bowls a wide to ${ball.batter}, +${ball.runs} extra${ball.runs === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'noBall') {
    return `No-ball from ${ball.bowler} to ${ball.batter} (+${ball.runs}). Free hit coming up.`;
  }
  if (ball.batterRuns === 6) {
    return `SIX! ${ball.batter} clears the boundary off ${ball.bowler}.`;
  }
  if (ball.batterRuns === 4) {
    return `FOUR! ${ball.batter} finds the rope off ${ball.bowler}.`;
  }
  if (ball.runs === 0) {
    return `Dot ball — ${ball.bowler} keeps ${ball.batter} quiet.`;
  }
  return `${ball.batter} takes ${ball.runs} run${ball.runs === 1 ? '' : 's'} off ${ball.bowler}.`;
}

export function LiveCentre() {
  const snapshot = useAppStore((s) => s.snapshot);
  const balls = useAppStore((s) => s.balls);
  const commentary = useAppStore((s) => s.commentary);
  const token = useAppStore((s) => s.token);
  const setTab = useAppStore((s) => s.setTab);
  const pushMilestone = useAppStore((s) => s.pushMilestone);
  const qc = useQueryClient();

  const [predStatus, setPredStatus] = useState<{ msg: string; error?: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [posterBusy, setPosterBusy] = useState(false);
  const [selectedOver, setSelectedOver] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const myPredsQuery = useQuery({
    queryKey: ['my-predictions', token],
    queryFn: () => api.getMyPredictions(token!),
    enabled: !!token,
    refetchInterval: 8_000,
  });

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => clearInterval(t);
  }, []);

  // Prestige milestone celebrations (50, 100, 3W, 5W) — fired once per innings/player.
  useEffect(() => {
    if (!snapshot) return;
    const activeCard = snapshot.cards[snapshot.cards.length - 1];
    if (!activeCard) return;
    const prefix = `${snapshot.gameId}:${activeCard.innings}`;
    for (const [name, b] of Object.entries(activeCard.batters)) {
      if (b.runs >= 100) pushMilestone(`${prefix}:bat:${name}:100`, `CENTURY! ${name} 100`);
      else if (b.runs >= 50) pushMilestone(`${prefix}:bat:${name}:50`, `HALF-CENTURY! ${name} 50`);
    }
    for (const [name, bw] of Object.entries(activeCard.bowlers)) {
      if (bw.wickets >= 5) pushMilestone(`${prefix}:bowl:${name}:5`, `5-WICKET HAUL! ${name}`);
      else if (bw.wickets >= 3) pushMilestone(`${prefix}:bowl:${name}:3`, `3-WICKET HAUL! ${name}`);
    }
  }, [snapshot, pushMilestone]);

  if (!snapshot) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-52 rounded-xl border border-white/30" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="h-36 lg:col-span-2 rounded-xl border border-white/30" />
          <div className="h-36 rounded-xl border border-white/30" />
        </div>
      </div>
    );
  }

  const card = snapshot.cards[snapshot.cards.length - 1];
  const latestBall = balls[0];
  const featuredBall = balls.find((b) => commentary[b.seq]);
  const featuredCommentary = featuredBall ? commentary[featuredBall.seq] : undefined;
  const isDraftingNext = !!(
    latestBall &&
    !commentary[latestBall.seq] &&
    (!latestBall.timestamp || nowMs - latestBall.timestamp < 6500)
  );
  // If no AI commentary has arrived after 6.5s (e.g. outage/restart), show factual line instead of staying stuck on "Standing by..."
  const fallbackText =
    !featuredCommentary && latestBall && (!isDraftingNext || (latestBall.timestamp && nowMs - latestBall.timestamp >= 6500))
      ? formatBriefDelivery(latestBall)
      : null;

  const win = snapshot.predictionWindow;
  const phaseLabel =
    card.superOver > 0
      ? `Super Over ${card.superOver}`
      : card.legalBalls < 36
        ? 'Powerplay'
        : card.legalBalls < 90
          ? 'Middle Overs'
          : 'Death Overs';

  const extrasTotal = card.extras.wide + card.extras.noBall + card.extras.bye + card.extras.legBye;
  const isChase = snapshot.score.target !== null;
  const projected =
    snapshot.score.runRate && card.legalBalls > 0
      ? Math.round(snapshot.score.runRate * (card.superOver > 0 ? 1 : 20))
      : '—';

  async function quickPredict(bucket: Bucket) {
    if (!token) {
      setTab('auth');
      return;
    }
    if (!win?.nextOpenOver) return;
    setSubmitting(true);
    setPredStatus(null);
    try {
      await api.submitPrediction(token, {
        innings: win.innings,
        over: win.nextOpenOver,
        bucket,
      });
      setPredStatus({ msg: `Locked "${bucket}" for Over ${win.nextOpenOver}.` });
      void qc.invalidateQueries({ queryKey: ['my-predictions'] });
    } catch (e) {
      setPredStatus({
        msg: e instanceof ApiError ? e.message : 'Prediction failed.',
        error: true,
      });
    } finally {
      setSubmitting(false);
    }
  }

  const teamColor = snapshot.team === 'IND' ? 'var(--accent-ind)' : 'var(--accent-aus)';
  const fullTeam = snapshot.team === 'IND' ? 'India' : 'Australia';
  const oppTeam = snapshot.team === 'IND' ? 'Australia' : 'India';
  const maxLegal = card.superOver > 0 ? 6 : 120;

  const activeOverNum = Math.floor(card.legalBalls / 6) + 1;
  const activePred = myPredsQuery.data?.predictions.find(
    (p) => p.gameId === snapshot.gameId && p.innings === card.innings && p.over === activeOverNum,
  );
  const activePredState = (() => {
    if (!activePred) return null;
    const runs = card.overRuns;
    if (activePred.bucket === '0-5') {
      return runs <= 5
        ? { text: `ON TARGET (${runs} runs)`, cls: 'text-[#4ade80]' }
        : { text: `OVER (${runs} runs)`, cls: 'text-[#fca5a5]' };
    }
    if (activePred.bucket === '6-10') {
      if (runs < 6) return { text: `NEED ${6 - runs}+ (${runs} now)`, cls: 'text-[#ffd166]' };
      if (runs <= 10) return { text: `HITTING (${runs} runs)`, cls: 'text-[#4ade80]' };
      return { text: `OVER (${runs} runs)`, cls: 'text-[#fca5a5]' };
    }
    return runs >= 11
      ? { text: `HITTING (${runs} runs)`, cls: 'text-[#4ade80]' }
      : { text: `NEED ${11 - runs}+ (${runs} now)`, cls: 'text-[#ffd166]' };
  })();

  const inspectedOver =
    selectedOver !== null ? card.overs.find((o) => o.over === selectedOver) : undefined;

  async function handleSharePoster() {
    if (!snapshot || posterBusy) return;
    setPosterBusy(true);
    try {
      await downloadMatchPoster(snapshot);
    } finally {
      setPosterBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Compact Broadcast Hero Scoreboard — Fits Score, Commentary & Crease Above the Fold */}
      <section className="pitch-hero px-5 py-5 sm:px-7 sm:py-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/25 pb-2.5">
          <div className="flex flex-wrap items-center gap-3 eyebrow">
            <span className="inline-flex items-center gap-2 text-white">
              <span className="relative inline-flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full rounded-full bg-[#ef4444] opacity-75 animate-ping" />
                <span className="relative inline-block h-2 w-2 rounded-full bg-[#ef4444]" />
              </span>
              Match #{snapshot.gameId}
            </span>
            <span>Innings {snapshot.innings}</span>
            <span className="rounded-full bg-black/35 border border-[var(--accent-turf)]/60 px-2.5 py-0.5 text-[var(--accent-turf)]">
              {phaseLabel}
            </span>
            {card.freeHit && (
              <span className="rounded-full bg-black/40 border border-[var(--accent-gold)] px-2.5 py-0.5 text-[var(--accent-gold)]">
                Free Hit
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleSharePoster()}
            disabled={posterBusy}
            className="rounded-full border border-white/40 bg-black/25 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-white hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] disabled:opacity-50 transition"
          >
            {posterBusy ? 'Saving…' : 'Share Poster'}
          </button>
        </div>

        <div className="mt-4 flex flex-col lg:flex-row lg:items-end justify-between gap-5">
          <div>
            <div className="flex items-center gap-2.5">
              <span
                className="inline-block h-3 w-3 rounded-full shrink-0"
                style={{ backgroundColor: teamColor }}
                aria-hidden
              />
              <h1 className="font-editorial text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-white">
                {fullTeam}{' '}
                <span className="font-normal italic text-white/90 text-xl sm:text-2xl">
                  vs {oppTeam}
                </span>
              </h1>
            </div>

            <div className="mt-2 flex flex-wrap items-baseline gap-3.5">
              <div className="font-display text-6xl sm:text-7xl lg:text-[88px] font-black leading-[1.02] tracking-tight tabular-nums text-white inline-flex items-baseline">
                <ScoreRollNumber value={snapshot.score.runs} />
                <span className="text-[0.76em] opacity-80 px-0.5 align-baseline">/</span>
                <ScoreRollNumber value={snapshot.score.wickets} />
              </div>
              <span className="font-display text-2xl sm:text-3xl font-bold text-[var(--accent-turf)] tabular-nums">
                {snapshot.score.overs} OVERS
              </span>
            </div>

            {/* Clear spacing below score so the "/" never touches the progress bar */}
            <div className="mt-3.5 max-w-xs space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/25">
                <motion.div
                  className="h-full rounded-full"
                  initial={false}
                  animate={{
                    width: `${Math.min(100, Math.round((card.legalBalls / maxLegal) * 100))}%`,
                  }}
                  transition={{ duration: 0.45, ease: 'easeOut' }}
                  style={{
                    background:
                      'linear-gradient(90deg, var(--accent-turf) 0%, var(--accent-gold-bright) 100%)',
                  }}
                />
              </div>
              <div className="flex justify-between text-xs font-bold uppercase tracking-[0.1em] text-white/85 tabular-nums">
                <span>0 ov</span>
                <span>{card.superOver > 0 ? '1 ov Super Over' : '20 ov'}</span>
              </div>
            </div>
          </div>

          {/* Context-aware stats — useful numbers in Innings 1 AND Innings 2 chase */}
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-7 gap-y-3 border-t lg:border-t-0 pt-4 lg:pt-0 border-white/25">
            <StatItem label="Run Rate" value={snapshot.score.runRate?.toFixed(2) ?? '—'} />
            {isChase ? (
              <>
                <StatItem label="Target" value={snapshot.score.target ?? '—'} />
                <StatItem
                  label="Required"
                  value={
                    snapshot.score.needed !== null
                      ? `${snapshot.score.needed} (${snapshot.score.ballsRemaining}b)`
                      : '—'
                  }
                />
                <StatItem label="Req. Rate" value={snapshot.score.requiredRate?.toFixed(2) ?? '—'} />
              </>
            ) : (
              <>
                <StatItem label="Projected" value={projected} />
                <StatItem label="Extras" value={extrasTotal} />
                <StatItem label="Wkts Left" value={10 - snapshot.score.wickets} />
              </>
            )}
          </dl>
        </div>

        {snapshot.result && (
          <div className="mt-4 border-l-2 border-[var(--accent-live)] bg-black/30 px-4 py-2.5 font-editorial text-lg font-medium text-white">
            {snapshot.result.winner
              ? `${snapshot.result.winner} won by ${snapshot.result.margin} ${snapshot.result.by}${snapshot.result.superOver ? ` (Super Over ${snapshot.result.superOver})` : ''}.`
              : `Match tied after Super Over ${snapshot.result.superOver}.`}
          </div>
        )}

        {/* Win-Probability / Momentum Tug-of-War Bar (Deterministic Estimate) */}
        <MomentumBar snapshot={snapshot} />

        {/* Recent Deliveries Strip — Clean Swipe Without Ugly Scrollbar */}
        <div className="mt-4 flex items-center gap-2 overflow-x-auto no-scrollbar border-t border-white/25 pt-3.5">
          <span className="eyebrow mr-1 shrink-0 text-white/90">This Spell</span>
          <AnimatePresence initial={false}>
            {balls.slice(0, 12).map((b) => (
              <motion.div
                key={b.seq}
                layout
                initial={{ scale: 0.6, opacity: 0, x: -8 }}
                animate={{ scale: 1, opacity: 1, x: 0 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                className="shrink-0"
              >
                <BallChip ball={b} />
              </motion.div>
            ))}
          </AnimatePresence>
          {balls.length === 0 && (
            <span className="text-sm text-white/80">Waiting for the next delivery...</span>
          )}
        </div>
      </section>

      {/* Subtle End-of-Over Summary Ribbon */}
      <AnimatePresence>
        {latestBall?.overComplete && (
          <motion.div
            key={`eoo-${latestBall.seq}`}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="surface-card border-l-[3px] !border-l-[var(--accent-turf)] px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-bold uppercase tracking-[0.12em] text-white"
          >
            <span className="text-[var(--accent-turf)]">End of Over {latestBall.over}</span>
            <span className="tabular-nums">
              {latestBall.overRuns} runs in over · {latestBall.team} {latestBall.score.runs}/
              {latestBall.score.wickets}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Live Commentary — Magazine Pull-Quote with Oversized Gold Mark */}
      <section className="surface-card border-l-[3px] !border-l-[var(--accent-gold)] px-5 sm:px-7 py-5 relative overflow-hidden">
        <span
          aria-hidden
          className="pointer-events-none select-none absolute -top-2 right-5 font-editorial text-7xl sm:text-8xl leading-none text-[var(--accent-gold)]/25"
          style={{ textShadow: 'none' }}
        >
          “
        </span>
        <div className="relative flex flex-wrap items-center justify-between gap-2 eyebrow">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[var(--accent-gold)]">Live Commentary</span>
            {featuredCommentary ? (
              <span>
                {featuredCommentary.source === 'ai' ? featuredCommentary.provider : 'Factual Fallback'}
              </span>
            ) : fallbackText ? (
              <span>Live Update</span>
            ) : null}
            {featuredBall && (
              <span className="tabular-nums text-white/80">
                Over {featuredBall.over - 1}.{featuredBall.ball}
              </span>
            )}
          </div>
          {isDraftingNext && latestBall && (
            <span className="inline-flex items-center gap-1.5 text-white tabular-nums">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-gold)] animate-pulse" />
              Writing {latestBall.over - 1}.{latestBall.ball}
            </span>
          )}
        </div>
        <div className="relative mt-2.5 min-h-[2.8rem] flex items-center pr-8">
          <AnimatePresence mode="wait">
            {featuredCommentary ? (
              <motion.p
                key={featuredCommentary.seq}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.24 }}
                className="font-editorial italic text-xl sm:text-2xl leading-relaxed tracking-[-0.01em] text-white"
              >
                {featuredCommentary.text}
              </motion.p>
            ) : fallbackText ? (
              <motion.p
                key={`fb-${latestBall?.seq}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="font-editorial italic text-xl sm:text-2xl leading-relaxed text-white"
              >
                {fallbackText}
              </motion.p>
            ) : (
              <motion.p
                key="waiting"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="font-editorial italic text-lg text-white/85"
              >
                Standing by for live commentary…
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </section>

      {/* Crease Summary & Next Over Prediction — Calm Open Typography */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <section className="surface-card p-6 lg:col-span-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 sm:gap-9">
            <div className="space-y-3">
              <h2 className="eyebrow border-b border-white/15 pb-2">At The Crease</h2>
              {[card.striker, card.nonStriker].map((name, i) => {
                const st = card.batters[name];
                const sr = st && st.balls > 0 ? ((st.runs * 100) / st.balls).toFixed(0) : null;
                return (
                  <div key={name} className="flex items-center justify-between gap-2 py-0.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`inline-block h-5 w-[3px] rounded-full shrink-0 ${
                          i === 0 ? 'bg-[var(--accent-gold)] animate-pulse' : 'bg-transparent'
                        }`}
                        aria-hidden
                      />
                      <PlayerMonogram name={name} tone={snapshot.team === 'IND' ? 'ind' : 'aus'} />
                      <span className="text-lg font-semibold text-white truncate">
                        {name}
                      </span>
                    </div>
                    <span className="tabular-nums text-base text-white/95 shrink-0">
                      <strong className="font-display text-3xl font-bold text-white mr-1">
                        {st?.runs ?? 0}
                      </strong>
                      ({st?.balls ?? 0})
                      {sr !== null && (
                        <span className="ml-2 text-sm text-[var(--accent-gold)] font-semibold">
                          SR {sr}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
              <div className="border-t border-white/15 pt-2.5 flex items-baseline justify-between text-sm text-white/90">
                <span className="uppercase tracking-[0.1em] font-semibold">Partnership</span>
                <span className="tabular-nums text-base font-semibold text-white">
                  {card.currentPartnership.runs} runs ({card.currentPartnership.balls}b)
                </span>
              </div>
            </div>

            <div className="flex flex-col justify-between space-y-3">
              <div className="space-y-3">
                <h2 className="eyebrow border-b border-white/15 pb-2">Bowling</h2>
                {(() => {
                  const bw = card.bowlers[card.bowler];
                  const ov = bw ? `${Math.floor(bw.balls / 6)}.${bw.balls % 6}` : '0.0';
                  const econ = bw && bw.balls > 0 ? ((bw.runs * 6) / bw.balls).toFixed(2) : null;
                  return (
                    <div className="flex items-center justify-between gap-2 py-0.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <PlayerMonogram name={card.bowler} tone={snapshot.team === 'IND' ? 'aus' : 'ind'} />
                        <span className="text-lg font-semibold text-white truncate">{card.bowler}</span>
                      </div>
                      <span className="tabular-nums text-base text-white/95 shrink-0">
                        <strong className="font-display text-3xl font-bold text-white mr-1">
                          {bw?.wickets ?? 0}/{bw?.runs ?? 0}
                        </strong>
                        ({ov})
                        {econ !== null && (
                          <span className="ml-2 text-sm text-[var(--accent-turf)] font-semibold">
                            ER {econ}
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })()}
              </div>
              <div className="border-t border-white/15 pt-2.5 flex items-baseline justify-between text-sm text-white/90">
                <span className="uppercase tracking-[0.1em] font-semibold">This Over</span>
                <span className="tabular-nums text-base font-semibold text-white">
                  {card.overRuns} runs · {card.inOver} ball{card.inOver === 1 ? '' : 's'}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="surface-card p-6 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between border-b border-white/15 pb-2">
              <h2 className="eyebrow">Predict Over {win?.nextOpenOver ?? '—'}</h2>
              {win?.currentOverLocked && (
                <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#fca5a5]">
                  O{win.currentOver} Locked
                </span>
              )}
            </div>
            <p className="mt-2 text-sm leading-relaxed text-white/95">
              Exact = 10 pts · Adjacent = 3 pts · Locks on first ball.
            </p>
            {activePred && activePredState && (
              <div className="mt-2.5 rounded-lg border border-white/25 bg-black/25 px-3 py-2 text-xs font-bold uppercase tracking-[0.08em] flex items-center justify-between gap-2">
                <span className="text-white/90">
                  O{activePred.over} Pick: <strong className="text-[var(--accent-gold)]">{activePred.bucket}</strong>
                </span>
                <span className={`tabular-nums ${activePredState.cls}`}>{activePredState.text}</span>
              </div>
            )}
            <div className="mt-3 grid grid-cols-3 gap-2">
              {(['0-5', '6-10', '11+'] as const).map((b) => (
                <motion.button
                  key={b}
                  whileHover={{ y: -2 }}
                  whileTap={{ scale: 0.96 }}
                  disabled={submitting || !win?.nextOpenOver}
                  onClick={() => void quickPredict(b)}
                  className="rounded-md border-[1.5px] border-white/60 bg-black/20 py-2.5 font-display text-2xl sm:text-3xl font-black tabular-nums text-white hover:border-[var(--accent-gold)] hover:bg-[var(--accent-gold)] hover:text-[#0b1912] disabled:opacity-45 transition-colors"
                >
                  {b}
                </motion.button>
              ))}
            </div>
            {predStatus && (
              <p
                className={`mt-2 text-xs font-medium ${
                  predStatus.error ? 'text-[#fca5a5]' : 'text-[var(--accent-turf)]'
                }`}
              >
                {predStatus.msg}
              </p>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-white/25 pt-3 text-sm font-bold uppercase tracking-[0.1em]">
            <button onClick={() => setTab('leaderboard')} className="text-[var(--accent-gold)] hover:underline">
              Rankings
            </button>
            <button onClick={() => setTab('ask')} className="text-white/90 hover:text-white">
              Ask the Match
            </button>
          </div>
        </section>
      </div>

      {/* Interactive Over-by-Over Ribbon */}
      {card.overs.length > 0 && (
        <section className="surface-card px-5 py-3.5 space-y-2">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <span className="eyebrow shrink-0 mr-1 text-white/85">Overs</span>
            {card.overs.map((o) => {
              const active = selectedOver === o.over;
              const ring = o.wickets > 0
                ? 'border-[#ef4444]/80 text-[#fca5a5]'
                : o.runs >= 11
                  ? 'border-[var(--accent-gold)] text-[var(--accent-gold)]'
                  : 'border-white/30 text-white';
              return (
                <button
                  key={o.over}
                  onClick={() => setSelectedOver(active ? null : o.over)}
                  className={`shrink-0 rounded-full border px-3 py-1 text-xs font-bold tabular-nums transition ${ring} ${
                    active ? 'bg-white/20 scale-105' : 'bg-black/20 hover:bg-white/10'
                  }`}
                >
                  O{o.over} · {o.runs}
                  {o.wickets > 0 ? ` (${o.wickets}W)` : ''}
                </button>
              );
            })}
          </div>
          {inspectedOver && (
            <div className="text-sm text-white/95 border-t border-white/15 pt-2 tabular-nums">
              <strong className="text-[var(--accent-gold)]">Over {inspectedOver.over}</strong> ·{' '}
              {inspectedOver.bowler} conceded <strong>{inspectedOver.runs} runs</strong>
              {inspectedOver.wickets > 0
                ? ` and took ${inspectedOver.wickets} wicket${inspectedOver.wickets > 1 ? 's' : ''}`
                : ''}.
            </div>
          )}
        </section>
      )}

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="surface-card p-5">
          <h2 className="font-editorial text-2xl font-bold text-white">Over-by-Over Runs</h2>
          <p className="eyebrow mt-0.5 mb-3">Manhattan Breakdown</p>
          <OverByOverChart card={card} />
        </section>
        <section className="surface-card p-5">
          <h2 className="font-editorial text-2xl font-bold text-white">Cumulative Worm</h2>
          <p className="eyebrow mt-0.5 mb-3">Innings Progression</p>
          <WormChart cards={snapshot.cards} />
        </section>
      </div>
    </div>
  );
}

function StatItem({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <dt className="eyebrow">{label}</dt>
      <dd className="mt-1 font-display text-2xl sm:text-3xl font-bold leading-none tabular-nums text-white">
        {value}
      </dd>
    </div>
  );
}
