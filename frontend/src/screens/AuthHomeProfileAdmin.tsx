import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAppStore } from '../store/useAppStore';

export function AuthScreen() {
  const setAuth = useAppStore((s) => s.setAuth);
  const setTab = useAppStore((s) => s.setTab);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res =
        mode === 'signup'
          ? await api.signup(email, password, name)
          : await api.login(email, password);
      setAuth(res.token, res.user);
      setTab('live');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-md pt-6">
      <section className="pitch-hero p-7 sm:p-8 space-y-6">
        <div className="text-center space-y-1.5">
          <p className="eyebrow !text-[var(--accent-gold)]">Member Pavilion</p>
          <h1 className="font-editorial text-4xl font-bold text-[var(--text-primary)]">
            {mode === 'login' ? 'Welcome Back' : 'Join Krikbuzz'}
          </h1>
          <p className="text-base text-[var(--text-muted)]">
            Predict overs, climb the rankings, join live chat, and query match statistics.
          </p>
        </div>

        <div className="grid grid-cols-2 border-b border-[var(--border)]">
          {(['login', 'signup'] as const).map((m) => (
            <button
              key={m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`pb-2.5 text-xs font-bold uppercase tracking-[0.14em] border-b-2 transition ${
                mode === m
                  ? 'border-[var(--accent-gold)] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)]'
              }`}
            >
              {m === 'login' ? 'Sign In' : 'Sign Up'}
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4">
          {mode === 'signup' && (
            <label className="block space-y-1.5">
              <span className="eyebrow">Display Name</span>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav"
                className="w-full rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-gold)] focus:outline-none"
              />
            </label>
          )}
          <label className="block space-y-1.5">
            <span className="eyebrow">Email</span>
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="w-full rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-gold)] focus:outline-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="eyebrow">Password</span>
            <input
              required
              type="password"
              minLength={mode === 'signup' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full rounded-sm border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-gold)] focus:outline-none"
            />
          </label>

          {error && <p className="text-xs font-semibold text-[var(--accent-wicket)]">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-sm bg-[var(--accent-gold)] py-3.5 text-sm font-bold uppercase tracking-[0.12em] text-[var(--on-gold)] hover:opacity-90 disabled:opacity-50"
          >
            {loading ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>
        </form>
      </section>
    </div>
  );
}

export function MatchHomeScreen() {
  const snapshot = useAppStore((s) => s.snapshot);
  const setTab = useAppStore((s) => s.setTab);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Fixture Desk</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Matches
          </h1>
        </div>
        <span className="eyebrow !text-[var(--accent-live)]">T20 Continuous Series</span>
      </div>

      {snapshot ? (
        <button
          onClick={() => setTab('live')}
          className="pitch-hero w-full p-6 sm:p-8 text-left hover:border-[var(--accent-gold)] transition space-y-4"
        >
          <div className="flex items-center justify-between eyebrow">
            <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)]">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-wicket)] animate-pulse" />
              Live · Game #{snapshot.gameId}
            </span>
            <span>ID: demo</span>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)]">
                India <span className="font-normal italic text-[var(--text-muted)] text-2xl">vs</span> Australia
              </div>
              <div className="text-sm text-[var(--text-muted)]">
                Innings {snapshot.innings} · {snapshot.team} batting
              </div>
            </div>
            <div className="text-right tabular-nums">
              <div className="font-display text-5xl sm:text-6xl font-black leading-none text-[var(--text-primary)]">
                {snapshot.score.runs}/{snapshot.score.wickets}
              </div>
              <div className="eyebrow mt-1">{snapshot.score.overs} overs</div>
            </div>
          </div>
        </button>
      ) : (
        <div className="surface-card p-10 text-center text-sm text-[var(--text-muted)]">
          Connecting to live match...
        </div>
      )}
    </div>
  );
}

export function ProfileScreen({ extraSettingsSlot }: { extraSettingsSlot?: React.ReactNode }) {
  const user = useAppStore((s) => s.user);
  const token = useAppStore((s) => s.token);
  const logout = useAppStore((s) => s.logout);
  const setTab = useAppStore((s) => s.setTab);

  const myQuery = useQuery({
    queryKey: ['my-predictions', token],
    queryFn: () => api.getMyPredictions(token!),
    enabled: !!token,
  });

  if (!user || !token) {
    return (
      <section className="surface-card p-10 text-center space-y-4">
        <p className="font-editorial text-2xl text-[var(--text-primary)]">Sign in to view your profile</p>
        <button
          onClick={() => setTab('auth')}
          className="rounded-sm bg-[var(--accent-gold)] px-6 py-2.5 text-xs font-bold uppercase tracking-[0.14em] text-[var(--on-gold)]"
        >
          Sign In / Sign Up
        </button>
      </section>
    );
  }

  const st = myQuery.data?.standing;

  return (
    <div className="space-y-6">
      <section className="surface-card p-6 sm:p-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow !text-[var(--accent-gold)]">{user.role}</p>
          <h1 className="font-editorial text-4xl font-bold text-[var(--text-primary)] mt-1">{user.name}</h1>
          <div className="text-sm text-[var(--text-muted)] mt-0.5">{user.email}</div>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              logout();
              setTab('live');
            }}
            className="rounded-md border border-[var(--accent-wicket)]/60 bg-[var(--accent-wicket-soft)] px-4 py-2 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--accent-wicket)]"
          >
            Sign Out
          </button>
        </div>
      </section>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <MetricBox label="Points" value={st?.points ?? 0} />
        <MetricBox label="Rank" value={st ? `#${st.rank}` : '—'} />
        <MetricBox label="Accuracy" value={`${st?.accuracy ?? 0}%`} />
        <MetricBox label="Best Streak" value={st?.bestStreak ?? 0} />
      </div>

      {extraSettingsSlot}
    </div>
  );
}

export function AdminDashboardScreen() {
  const token = useAppStore((s) => s.token);
  const user = useAppStore((s) => s.user);
  const [simMsg, setSimMsg] = useState<string | null>(null);

  const metricsQuery = useQuery({
    queryKey: ['admin-metrics', token],
    queryFn: () => api.getAdminMetrics(token!),
    enabled: !!token && user?.role === 'admin',
    refetchInterval: 4_000,
  });

  if (!token || user?.role !== 'admin') {
    return (
      <section className="surface-card p-10 text-center space-y-2">
        <h1 className="font-editorial text-2xl font-bold text-[var(--text-primary)]">Admin Access Required</h1>
        <p className="text-sm text-[var(--text-muted)]">Sign in with a provisioned administrator account.</p>
      </section>
    );
  }

  const m = metricsQuery.data;

  async function triggerSim() {
    if (!token) return;
    setSimMsg(null);
    try {
      const res = await api.adminSimulateBall(token);
      setSimMsg(`Simulated seq #${res.ball.seq}: ${res.ball.team} ${res.ball.score.runs}/${res.ball.score.wickets}`);
      void metricsQuery.refetch();
    } catch (e) {
      setSimMsg(e instanceof ApiError ? e.message : 'Simulate failed.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <p className="eyebrow">Control Room</p>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[var(--text-primary)] mt-0.5">
            Operations
          </h1>
        </div>
        <button
          onClick={() => void triggerSim()}
          className="rounded-sm bg-[var(--accent-gold)] px-4 py-2.5 text-xs font-bold uppercase tracking-[0.14em] text-[var(--on-gold)] hover:opacity-90"
        >
          Simulate Next Ball
        </button>
      </div>
      {simMsg && <div className="text-sm font-medium text-[var(--accent-live)]">{simMsg}</div>}

      {!m ? (
        <div className="surface-card p-10 text-center text-sm text-[var(--text-muted)]">Loading live metrics...</div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <MetricBox label="WS Clients" value={m.ws.connectedClients} />
            <MetricBox label="API Instances" value={m.activeInstances} />
            <MetricBox label="Game / Seq" value={`G${m.currentGameId} · #${m.currentSeq}`} />
            <MetricBox label="Sim Interval" value={`${m.ballIntervalMs} ms`} />
            <MetricBox label="Database" value={m.dbStatus.toUpperCase()} />
            <MetricBox label="Redis / Bus" value={m.redisStatus.toUpperCase()} />
            <MetricBox label="Client Avg Lat" value={m.clientLatency.avgMs !== null ? `${m.clientLatency.avgMs} ms` : '—'} />
            <MetricBox label="Client P95 Lat" value={m.clientLatency.p95Ms !== null ? `${m.clientLatency.p95Ms} ms` : '—'} />
            <MetricBox label="AI Requests" value={m.ai.quota.requests} />
            <MetricBox label="AI Neurons" value={`${m.ai.quota.estimatedNeurons}/${m.ai.quota.dailyNeuronBudget}`} />
            <MetricBox label="AI Fail Rate" value={`${m.ai.quota.failureRate}%`} />
            <MetricBox label="Memory RSS" value={`${Math.round(m.memory.rssBytes / (1024 * 1024))} MB`} />
          </div>
          <section className="surface-card p-5 text-sm leading-relaxed text-[var(--text-secondary)] space-y-1.5 tabular-nums">
            <div>
              Instance: <strong className="text-[var(--text-primary)]">{m.instanceId}</strong> · Mode:{' '}
              <strong className="text-[var(--text-primary)]">{m.simulationMode}</strong> · Uptime:{' '}
              <strong className="text-[var(--text-primary)]">{m.uptimeSeconds}s</strong>
            </div>
            <div>
              WS Sent: <strong className="text-[var(--text-primary)]">{m.ws.totalSent}</strong> · Dupes Dropped:{' '}
              <strong className="text-[var(--text-primary)]">{m.ws.totalDroppedDuplicates}</strong> · Gap Fills:{' '}
              <strong className="text-[var(--text-primary)]">{m.ws.totalGapFills}</strong> · Watchdog Recovered:{' '}
              <strong className="text-[var(--text-primary)]">{m.ws.totalWatchdogRecovered}</strong>
            </div>
            <div>
              AI Providers:{' '}
              <strong className="text-[var(--text-primary)]">
                {m.ai.configuredProviders.map((p) => `${p.name} (${p.circuit})`).join(', ') ||
                  'None configured (deterministic fallback)'}
              </strong>
            </div>
            <div className="text-[11px] text-[var(--text-muted)] pt-1">
              Latency samples are real browser-reported wall-clock deltas (n={m.clientLatency.sampleCount}).
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function MetricBox({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="surface-card p-4 sm:p-5">
      <div className="eyebrow">{label}</div>
      <div className="mt-1.5 font-display text-3xl sm:text-4xl font-extrabold leading-none tabular-nums text-[var(--text-primary)]">
        {value}
      </div>
    </div>
  );
}
