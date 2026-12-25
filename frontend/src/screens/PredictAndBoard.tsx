import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import { PlayerMonogram } from '../components/PlayerBadge';
import type { Bucket } from '../types';

export function PredictionsScreen() {
  const token = useAppStore((s) => s.token);
  const snapshot = useAppStore((s) => s.snapshot);
  const setTab = useAppStore((s) => s.setTab);
  const qc = useQueryClient();

  const [selected, setSelected] = useState<Bucket>('6-10');
  const [feedback, setFeedback] = useState<{ text: string; err?: boolean } | null>(null);
  const [loading, setLoading] = useState(false);

  const myQuery = useQuery({
    queryKey: ['my-predictions', token],
    queryFn: () => api.getMyPredictions(token!),
    enabled: !!token,
    refetchInterval: 6_000,
  });

  const win = myQuery.data?.window ?? snapshot?.predictionWindow;

  async function submit() {
    if (!token) {
      setTab('auth');
      return;
    }
    if (!win?.nextOpenOver) return;
    setLoading(true);
    setFeedback(null);
    try {
      await api.submitPrediction(token, {
        innings: win.innings,
        over: win.nextOpenOver,
        bucket: selected,
      });
      setFeedback({ text: `Saved "${selected}" for Over ${win.nextOpenOver}.` });
      void qc.invalidateQueries({ queryKey: ['my-predictions'] });
    } catch (e) {
      setFeedback({
        text: e instanceof ApiError ? e.message : 'Unable to submit prediction.',
        err: true,
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">
            Match #{win?.gameId ?? snapshot?.gameId ?? '—'} · Innings {win?.innings ?? snapshot?.innings ?? '—'}
          </p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Over Run Predictions
          </h1>
        </div>
        {win?.currentOverLocked && (
          <span className="border border-[var(--accent-wicket)] bg-[var(--accent-wicket-soft)] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--accent-wicket)]">
            Over {win.currentOver} Locked
          </span>
        )}
      </div>

      <section className="surface-card p-6 sm:p-8 space-y-6">
        <p className="text-base leading-relaxed text-[var(--text-secondary)]">
          Exact bucket earns <strong className="text-[var(--text-primary)]">10 points</strong>, adjacent earns{' '}
          <strong className="text-[var(--text-primary)]">3 points</strong>. Extras are included in the over total,
          and entries lock immediately on the first delivery.
        </p>

        <div className="grid grid-cols-3 gap-3 sm:gap-4">
          {(['0-5', '6-10', '11+'] as const).map((b) => {
            const active = selected === b;
            return (
              <button
                key={b}
                onClick={() => setSelected(b)}
                className={`rounded-sm border py-6 sm:py-8 text-center transition ${
                  active
                    ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)] text-[var(--on-gold)]'
                    : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent-gold)]'
                }`}
              >
                <div className="font-display text-4xl sm:text-5xl font-black leading-none tabular-nums">
                  {b}
                </div>
                <div className="mt-2 text-[10px] font-bold uppercase tracking-[0.16em] opacity-80">
                  Runs
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-5">
          <button
            onClick={() => void submit()}
            disabled={loading || (!!token && !win?.nextOpenOver)}
            className="rounded-sm bg-[var(--accent-gold)] px-6 py-3.5 text-sm font-bold uppercase tracking-[0.12em] text-[var(--on-gold)] hover:opacity-90 disabled:opacity-45 transition"
          >
            {!token
              ? 'Sign in to Predict'
              : win?.nextOpenOver
                ? `Lock "${selected}" · Over ${win.nextOpenOver}`
                : 'Waiting for next innings'}
          </button>
          {feedback && (
            <span
              className={`text-sm font-medium ${
                feedback.err ? 'text-[var(--accent-wicket)]' : 'text-[var(--accent-live)]'
              }`}
            >
              {feedback.text}
            </span>
          )}
        </div>
      </section>

      {token && (
      <section className="surface-card overflow-x-auto">
          <div className="px-5 py-4 border-b border-[var(--border)] flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-editorial text-2xl font-bold text-[var(--text-primary)]">Your Entries</h2>
            {myQuery.data?.standing && (
              <span className="text-xs font-semibold text-[var(--accent-gold)] uppercase tracking-[0.1em] tabular-nums">
                Rank #{myQuery.data.standing.rank} · {myQuery.data.standing.points} pts · Streak{' '}
                {myQuery.data.standing.currentStreak}
              </span>
            )}
          </div>
          {!myQuery.data?.predictions.length ? (
            <div className="p-8 text-center text-sm text-[var(--text-muted)]">
              No predictions submitted yet. Select a run bucket above to get started.
            </div>
          ) : (
            <table className="w-full text-left text-base">
              <thead className="bg-[var(--bg-elevated)] eyebrow">
                <tr>
                  <th className="px-5 py-3">Over</th>
                  <th className="px-3 py-3">Pick</th>
                  <th className="px-3 py-3">Actual</th>
                  <th className="px-3 py-3">Outcome</th>
                  <th className="px-5 py-3 text-right">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {myQuery.data.predictions.map((p) => (
                  <tr key={p.id}>
                    <td className="px-5 py-3 tabular-nums font-medium">
                      G{p.gameId} · Inn {p.innings} · O{p.over}
                    </td>
                    <td className="px-3 py-3 font-display text-lg font-bold tabular-nums">{p.bucket}</td>
                    <td className="px-3 py-3 tabular-nums text-[var(--text-secondary)]">
                      {p.result
                        ? p.result.outcome === 'void'
                          ? 'Incomplete (Void)'
                          : `${p.result.actualRuns} (${p.result.actualBucket})`
                        : '—'}
                    </td>
                    <td className="px-3 py-3 capitalize text-[var(--text-secondary)]">
                      {p.result?.outcome ?? p.status}
                    </td>
                    <td className="px-5 py-3 text-right font-display text-xl font-bold tabular-nums text-[var(--accent-live)]">
                      {p.result ? `+${p.result.points}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}

export function LeaderboardScreen() {
  const token = useAppStore((s) => s.token);
  const wsBoard = useAppStore((s) => s.leaderboard);
  const user = useAppStore((s) => s.user);

  const query = useQuery({
    queryKey: ['leaderboard', token],
    queryFn: () => api.getLeaderboard(token),
    refetchInterval: 10_000,
  });

  const rows = wsBoard.length > 0 ? wsBoard : (query.data?.leaderboard ?? []);
  const me = query.data?.me;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Season Standings</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Live Rankings
          </h1>
        </div>
        {me && (
          <span className="border border-[var(--accent-gold)] bg-[var(--accent-gold-soft)] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)] tabular-nums">
            Your Rank #{me.rank} · {me.points} pts
          </span>
        )}
      </div>

      {/* Editorial Top-3 Podium */}
      {rows.length >= 3 && (
        <div className="grid grid-cols-3 items-end gap-3 sm:gap-5 pt-2">
          {[rows[1], rows[0], rows[2]].map((r, idx) => {
            const isFirst = idx === 1;
            const tone = isFirst ? 'gold' : idx === 0 ? 'silver' : 'bronze';
            const pad = isFirst ? 'py-6 border-[var(--accent-gold)]' : idx === 0 ? 'py-4 border-white/50' : 'py-3 border-white/35';
            return (
              <div
                key={r.userId}
                className={`surface-card border-2 ${pad} px-2 sm:px-4 flex flex-col items-center text-center gap-1.5`}
              >
                <span className="font-display text-2xl sm:text-3xl font-black text-[var(--accent-gold)] tabular-nums">
                  {String(r.rank).padStart(2, '0')}
                </span>
                <PlayerMonogram name={r.name} tone={tone} size="md" />
                <span className="text-sm sm:text-base font-bold text-white truncate max-w-full">
                  {r.name}
                </span>
                <span className="font-display text-2xl sm:text-3xl font-extrabold text-[var(--accent-turf)] tabular-nums leading-none">
                  {r.points} <span className="text-xs font-sans text-white/80">pts</span>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <section className="surface-card overflow-x-auto">
        {rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--text-muted)]">
            No scored predictions yet. Be the first on the standings board.
          </div>
        ) : (
          <table className="w-full text-left text-base">
            <thead className="bg-[var(--bg-elevated)] eyebrow">
              <tr>
                <th className="px-5 py-3">Pos</th>
                <th className="px-3 py-3">Fan</th>
                <th className="px-3 py-3 text-right">Pts</th>
                <th className="px-3 py-3 text-right">Acc</th>
                <th className="px-3 py-3 text-right">Exact</th>
                <th className="px-5 py-3 text-right">Streak</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((r) => {
                const isMe = user?.id === r.userId;
                const posCls =
                  r.rank === 1
                    ? 'text-[var(--accent-gold)]'
                    : r.rank === 2
                      ? 'text-[var(--text-primary)]'
                      : r.rank === 3
                        ? 'text-[var(--text-secondary)]'
                        : 'text-[var(--text-muted)]';
                return (
                  <tr key={r.userId} className={isMe ? 'bg-[var(--accent-gold-soft)]' : ''}>
                    <td className={`px-5 py-3.5 font-display text-2xl font-extrabold tabular-nums ${posCls}`}>
                      {String(r.rank).padStart(2, '0')}
                    </td>
                    <td className="px-3 py-3.5 font-semibold text-[var(--text-primary)]">
                      <div className="flex items-center gap-2.5">
                        <PlayerMonogram
                          name={r.name}
                          tone={r.rank === 1 ? 'gold' : r.rank === 2 ? 'silver' : r.rank === 3 ? 'bronze' : 'fan'}
                        />
                        <span>
                          {r.name}
                          {isMe && (
                            <span className="ml-2 text-xs font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)]">
                              You
                            </span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3.5 text-right font-display text-2xl font-extrabold tabular-nums text-[var(--text-primary)]">
                      {r.points}
                    </td>
                    <td className="px-3 py-3.5 text-right tabular-nums text-[var(--text-secondary)]">
                      {r.accuracy}%
                    </td>
                    <td className="px-3 py-3.5 text-right tabular-nums text-[var(--text-secondary)]">
                      {r.exactHits}/{r.predictions}
                    </td>
                    <td className="px-5 py-3.5 text-right tabular-nums font-semibold text-[var(--accent-gold)]">
                      {r.currentStreak}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
