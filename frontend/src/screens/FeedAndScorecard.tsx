import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { useAppStore } from '../store/useAppStore';
import { api } from '../lib/api';
import { BallChip } from '../components/BallChip';
import { PartnershipBars } from '../components/MatchCharts';

export function BallFeedScreen() {
  const balls = useAppStore((s) => s.balls);
  const commentary = useAppStore((s) => s.commentary);
  const [filter, setFilter] = useState<'all' | 'wickets' | 'boundaries'>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => clearInterval(t);
  }, []);

  const filtered = balls.filter((b) => {
    if (filter === 'wickets') return b.isWicket;
    if (filter === 'boundaries') return b.batterRuns === 4 || b.batterRuns === 6;
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Live Stream</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Ball-by-Ball Commentary
          </h1>
        </div>
        <div className="flex items-center gap-4">
          {(['all', 'boundaries', 'wickets'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`pb-1 text-sm font-bold uppercase tracking-[0.12em] border-b-2 transition ${
                filter === f
                  ? 'border-[var(--accent-gold)] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="surface-card divide-y divide-[var(--border)]">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--text-muted)]">
            No deliveries match this filter yet.
          </div>
        ) : (
          filtered.map((b) => {
            const com = commentary[b.seq];
            return (
              <article key={b.seq} className="flex items-start gap-4 p-4 sm:p-5">
                <div className="flex flex-col items-center gap-1.5 shrink-0 w-12">
                  <span className="font-display text-lg font-bold tabular-nums text-[var(--text-muted)]">
                    {b.over - 1}.{b.ball}
                  </span>
                  <BallChip ball={b} />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-bold uppercase tracking-[0.08em] text-[var(--text-primary)]">
                      {b.bowler} to {b.batter}
                    </span>
                    <span className="text-sm tabular-nums text-[var(--text-muted)]">
                      {b.team} {b.score.runs}/{b.score.wickets} · #{b.seq}
                    </span>
                  </div>
                  {com ? (
                    <motion.p
                      key={`com-${b.seq}`}
                      initial={{ opacity: 0, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.25 }}
                      className="text-base sm:text-[17px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      {com.text}
                    </motion.p>
                  ) : b.timestamp && nowMs - b.timestamp < 10_000 ? (
                    <div className="space-y-1.5 pt-1" aria-label="Generating commentary">
                      <div className="h-3.5 w-3/4 rounded-sm bg-[var(--bg-elevated)] animate-pulse" />
                      <span className="eyebrow inline-block">Writing commentary...</span>
                    </div>
                  ) : (
                    <p className="text-base sm:text-[17px] leading-relaxed text-[var(--text-secondary)]">
                      {b.isWicket
                        ? `WICKET — ${b.dismissed} dismissed (${b.wicket}) by ${b.bowler}.`
                        : `${b.batter} takes ${b.runs} run${b.runs === 1 ? '' : 's'}${b.extraType ? ` (${b.extraType})` : ''}.`}
                    </p>
                  )}
                  {com && (
                    <span className="eyebrow inline-block pt-0.5">
                      {com.source === 'ai' ? `AI · ${com.provider}` : 'Factual Fallback'}
                    </span>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}

export function ScorecardScreen() {
  const snapshot = useAppStore((s) => s.snapshot);
  const [idx, setIdx] = useState(0);

  const summariesQuery = useQuery({
    queryKey: ['summaries', snapshot?.gameId],
    queryFn: () => api.getSummaries(snapshot?.gameId),
    enabled: !!snapshot?.gameId,
    refetchInterval: 10_000,
  });

  if (!snapshot) {
    return <div className="surface-card p-10 text-center text-sm text-[var(--text-muted)]">Loading scorecard...</div>;
  }

  const card = snapshot.cards[Math.min(idx, snapshot.cards.length - 1)];
  const summary = summariesQuery.data?.summaries.find((s) => s.innings === card.innings);
  const extrasTotal = card.extras.wide + card.extras.noBall + card.extras.bye + card.extras.legBye;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Match Record</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Full Scorecard
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {snapshot.cards.map((c, i) => (
            <button
              key={c.innings}
              onClick={() => setIdx(i)}
              className={`pb-1 text-sm font-bold uppercase tracking-[0.1em] tabular-nums border-b-2 transition ${
                card.innings === c.innings
                  ? 'border-[var(--accent-gold)] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              Inn {c.innings} · {c.team} {c.runs}/{c.wickets}
            </button>
          ))}
        </div>
      </div>

      {summary && (
        <section className="border-l-2 border-[var(--accent-gold)] pl-5 py-1 space-y-2">
          <div className="flex items-center gap-3 eyebrow">
            <span className="text-[var(--accent-gold)]">Innings {summary.innings} Report</span>
            <span>{summary.source === 'ai' ? summary.provider : 'Factual Summary'}</span>
          </div>
          <p className="font-editorial text-lg leading-relaxed text-[var(--text-primary)]">
            {summary.summaryText}
          </p>
          <ul className="space-y-1 text-sm text-[var(--text-secondary)] list-disc pl-5">
            {summary.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Batting Table */}
      <section className="surface-card overflow-x-auto">
        <div className="px-5 py-4 border-b border-[var(--border)] flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-editorial text-2xl font-bold text-[var(--text-primary)]">{card.team} Batting</h2>
          <span className="text-sm text-[var(--text-muted)] tabular-nums">
            Extras {extrasTotal} (W {card.extras.wide}, NB {card.extras.noBall}, B {card.extras.bye}, LB {card.extras.legBye})
          </span>
        </div>
        <table className="w-full text-left text-base">
          <thead className="bg-[var(--bg-elevated)] eyebrow">
            <tr>
              <th className="px-5 py-3">Batter</th>
              <th className="px-3 py-3 text-right">R</th>
              <th className="px-3 py-3 text-right">B</th>
              <th className="px-3 py-3 text-right">4s</th>
              <th className="px-3 py-3 text-right">6s</th>
              <th className="px-5 py-3 text-right">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {card.lineup.map((name) => {
              const b = card.batters[name];
              if (!b || (b.balls === 0 && b.runs === 0 && !b.out && name !== card.striker && name !== card.nonStriker))
                return null;
              const sr = b.balls ? ((b.runs * 100) / b.balls).toFixed(1) : '0.0';
              return (
                <tr key={name} className="hover:bg-[var(--bg-elevated)]/45 transition">
                  <td className="px-5 py-3">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {name}
                      {!b.out && name === card.striker && <span className="ml-1 text-[var(--accent-gold)]">*</span>}
                    </div>
                    <div className="text-sm text-[var(--text-muted)]">
                      {b.out ? `${b.out}${b.dismissedBy ? ` · ${b.dismissedBy}` : ''}` : 'not out'}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right font-display text-xl font-bold tabular-nums">{b.runs}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{b.balls}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{b.fours}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{b.sixes}</td>
                  <td className="px-5 py-3 text-right tabular-nums text-[var(--text-secondary)]">{sr}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* Bowling Table */}
      <section className="surface-card overflow-x-auto">
        <div className="px-5 py-4 border-b border-[var(--border)]">
          <h2 className="font-editorial text-2xl font-bold text-[var(--text-primary)]">Bowling</h2>
        </div>
        <table className="w-full text-left text-base">
          <thead className="bg-[var(--bg-elevated)] eyebrow">
            <tr>
              <th className="px-5 py-3">Bowler</th>
              <th className="px-3 py-3 text-right">O</th>
              <th className="px-3 py-3 text-right">M</th>
              <th className="px-3 py-3 text-right">R</th>
              <th className="px-3 py-3 text-right">W</th>
              <th className="px-3 py-3 text-right">WD</th>
              <th className="px-5 py-3 text-right">Econ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {Object.entries(card.bowlers).map(([name, bw]) => {
              const econ = bw.balls ? ((bw.runs * 6) / bw.balls).toFixed(2) : '0.00';
              return (
                <tr key={name} className="hover:bg-[var(--bg-elevated)]/45 transition">
                  <td className="px-5 py-3 font-semibold text-[var(--text-primary)]">{name}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{`${Math.floor(bw.balls / 6)}.${bw.balls % 6}`}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{bw.maidens}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-secondary)]">{bw.runs}</td>
                  <td className="px-3 py-3 text-right font-display text-xl font-bold tabular-nums text-[var(--accent-wicket)]">
                    {bw.wickets}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-[var(--text-muted)]">{bw.wides}</td>
                  <td className="px-5 py-3 text-right tabular-nums text-[var(--text-secondary)]">{econ}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* Fall of Wickets + Partnerships */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="surface-card p-5 sm:p-6">
          <h2 className="font-editorial text-xl font-bold text-[var(--text-primary)] mb-4">Partnerships</h2>
          <PartnershipBars card={card} />
        </section>
        <section className="surface-card p-5 sm:p-6">
          <h2 className="font-editorial text-xl font-bold text-[var(--text-primary)] mb-4">Fall of Wickets</h2>
          {card.fallOfWickets.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No wickets fallen yet.</p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {card.fallOfWickets.map((f) => (
                <div key={f.wicket} className="flex items-baseline justify-between py-2.5 text-base tabular-nums">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {f.teamRuns}/{f.wicket} <span className="font-normal text-[var(--text-secondary)] ml-1">{f.batter}</span>
                  </span>
                  <span className="text-sm text-[var(--text-muted)]">{f.overs} ov</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
