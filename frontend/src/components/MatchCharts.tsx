import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Card } from '../types';

export function OverByOverChart({ card }: { card: Card }) {
  if (card.overs.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[var(--text-muted)]">
        Over-by-over breakdown appears after the first completed over.
      </div>
    );
  }
  const data = card.overs.map((o) => ({
    over: `O${o.over}`,
    runs: o.runs,
    wickets: o.wickets,
    bowler: o.bowler,
  }));

  return (
    <div className="h-56 w-full min-w-0">
      <ResponsiveContainer width="100%" height={224} minWidth={0}>
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="2 4" stroke="rgba(255,255,255,0.28)" vertical={false} />
          <XAxis dataKey="over" tick={{ fill: '#ffffff', fontSize: 12, fontWeight: 600 }} axisLine={false} tickLine={false} />
          <YAxis width={36} tick={{ fill: '#ffffff', fontSize: 12, fontWeight: 600 }} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip
            contentStyle={{
              backgroundColor: 'rgba(10, 22, 18, 0.9)',
              borderColor: 'rgba(255, 255, 255, 0.45)',
              borderRadius: 8,
              fontSize: 13,
              color: '#ffffff',
            }}
            formatter={(value: number, _name, item) => [
              `${value} runs${item.payload.wickets ? ` (${item.payload.wickets}W)` : ''} · ${item.payload.bowler}`,
              'Over',
            ]}
          />
          <Bar dataKey="runs" radius={[2, 2, 0, 0]}>
            {data.map((entry, i) => (
              <Cell
                key={i}
                fill={
                  entry.wickets > 0
                    ? 'var(--accent-wicket)'
                    : entry.runs >= 11
                      ? 'var(--accent-gold)'
                      : entry.runs >= 6
                        ? 'var(--accent-live)'
                        : 'var(--border-strong)'
                }
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function WormChart({ cards }: { cards: Card[] }) {
  const inn1 = cards[0];
  const inn2 = cards[1];
  if (!inn1 || inn1.overs.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[var(--text-muted)]">
        Cumulative worm chart builds once overs are bowled.
      </div>
    );
  }
  const maxOver = Math.max(inn1.overs.length, inn2?.overs.length ?? 0);
  let cum1 = 0;
  let cum2 = 0;
  const data = Array.from({ length: maxOver }, (_, idx) => {
    const overNum = idx + 1;
    const o1 = inn1.overs.find((o) => o.over === overNum);
    const o2 = inn2?.overs.find((o) => o.over === overNum);
    if (o1) cum1 += o1.runs;
    if (o2) cum2 += o2.runs;
    return {
      over: overNum,
      [inn1.team]: o1 ? cum1 : null,
      ...(inn2 ? { [inn2.team]: o2 ? cum2 : null } : {}),
    };
  });

  return (
    <div className="h-56 w-full min-w-0">
      <ResponsiveContainer width="100%" height={224} minWidth={0}>
        <LineChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
          <CartesianGrid strokeDasharray="2 4" stroke="rgba(255,255,255,0.28)" vertical={false} />
          <XAxis dataKey="over" tick={{ fill: '#ffffff', fontSize: 12, fontWeight: 600 }} axisLine={false} tickLine={false} />
          <YAxis width={42} tick={{ fill: '#ffffff', fontSize: 12, fontWeight: 600 }} axisLine={false} tickLine={false} allowDecimals={false} />
          <Tooltip
            contentStyle={{
              backgroundColor: 'rgba(10, 22, 18, 0.9)',
              borderColor: 'rgba(255, 255, 255, 0.45)',
              borderRadius: 8,
              fontSize: 13,
              color: '#ffffff',
            }}
          />
          <Legend wrapperStyle={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em' }} />
          <Line
            type="monotone"
            dataKey={inn1.team}
            stroke={inn1.team === 'IND' ? 'var(--accent-ind)' : 'var(--accent-aus)'}
            strokeWidth={2.5}
            dot={false}
            connectNulls
          />
          {inn2 && (
            <Line
              type="monotone"
              dataKey={inn2.team}
              stroke={inn2.team === 'IND' ? 'var(--accent-ind)' : 'var(--accent-aus)'}
              strokeWidth={2.5}
              strokeDasharray="6 4"
              dot={false}
              connectNulls
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PartnershipBars({ card }: { card: Card }) {
  const items = [...card.partnerships, card.currentPartnership].filter(
    (p, idx, arr) =>
      (p.runs > 0 || p.balls > 0) && arr.findIndex((x) => x.wicket === p.wicket) === idx,
  );
  if (items.length === 0) {
    return (
      <div className="py-6 text-center text-sm text-[var(--text-muted)]">
        No partnership runs recorded yet.
      </div>
    );
  }
  const maxRuns = Math.max(10, ...items.map((p) => p.runs));

  return (
    <div className="space-y-3.5">
      {items.map((p) => {
        const pct = Math.max(4, Math.round((p.runs / maxRuns) * 100));
        return (
          <div key={p.wicket} className="space-y-1.5">
            <div className="flex items-baseline justify-between text-base">
              <span className="font-medium text-[var(--text-primary)]">
                <span className="text-sm font-bold text-[var(--text-muted)] mr-1.5">W{p.wicket}</span>
                {p.batterA} & {p.batterB}
                {p.active && (
                  <span className="ml-2 text-xs font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)]">
                    Current
                  </span>
                )}
              </span>
              <span className="tabular-nums text-sm text-[var(--text-muted)]">
                <strong className="font-display text-2xl font-bold text-[var(--text-primary)] mr-1">{p.runs}</strong>
                ({p.balls}b)
              </span>
            </div>
            <div className="h-1.5 w-full bg-[var(--bg-elevated)]">
              <div
                className="h-full transition-all duration-300"
                style={{
                  width: `${pct}%`,
                  backgroundColor: p.active ? 'var(--accent-gold)' : 'var(--accent-live)',
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
