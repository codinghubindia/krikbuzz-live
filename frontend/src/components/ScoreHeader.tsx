import { Volume2, VolumeX } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function ScoreHeader() {
  const snapshot = useAppStore((s) => s.snapshot);
  const connection = useAppStore((s) => s.connection);
  const user = useAppStore((s) => s.user);
  const tab = useAppStore((s) => s.tab);
  const setTab = useAppStore((s) => s.setTab);
  const isStaleOffline = useAppStore((s) => s.isStaleOffline);
  const soundEnabled = useAppStore((s) => s.soundEnabled);
  const toggleSound = useAppStore((s) => s.toggleSound);

  const statusMeta =
    connection === 'live'
      ? { label: 'Live', dot: 'bg-[#ef4444]', text: 'text-white' }
      : connection === 'reconnecting'
        ? { label: 'Syncing', dot: 'bg-[#ffd166]', text: 'text-[#ffd166]' }
        : connection === 'offline'
          ? { label: 'Offline', dot: 'bg-[#ef4444]', text: 'text-[#fca5a5]' }
          : { label: 'Connecting', dot: 'bg-white/70', text: 'text-white/90' };

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--card-glass-border)] bg-transparent">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <button
          onClick={() => setTab('live')}
          className="flex shrink-0 items-baseline gap-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-gold)] rounded-sm"
          aria-label="Krikbuzz Live Home"
        >
          <span className="font-editorial text-2xl sm:text-[30px] font-bold tracking-tight text-white">
            Krikbuzz
          </span>
          <span className="eyebrow !text-[var(--accent-gold)] hidden sm:inline">Live</span>
        </button>

        {/* Hide duplicate score on mobile when already viewing the Live scoreboard */}
        {snapshot && (
          <div
            className={`${
              tab === 'live' ? 'hidden sm:flex' : 'flex'
            } items-baseline gap-1.5 sm:gap-2.5 tabular-nums whitespace-nowrap`}
          >
            <span className="text-xs sm:text-sm font-bold uppercase tracking-[0.1em] text-white/90">
              {snapshot.team}
            </span>
            <span className="font-display text-2xl sm:text-[38px] font-black leading-none text-white">
              {snapshot.score.runs}
              <span className="text-[0.8em] opacity-80 px-0.5">/</span>
              {snapshot.score.wickets}
            </span>
            <span className="hidden sm:inline text-sm font-semibold text-white/90">
              ({snapshot.score.overs})
            </span>
            {isStaleOffline && (
              <span className="border border-[var(--accent-gold)] px-1.5 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)] rounded-sm">
                Cached
              </span>
            )}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-2.5 sm:gap-4">
          {isStaleOffline && tab === 'live' && (
            <span className="sm:hidden border border-[var(--accent-gold)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--accent-gold)] rounded-sm">
              Cached
            </span>
          )}
          <span
            className={`inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] ${statusMeta.text}`}
            role="status"
            aria-label={`Connection status: ${statusMeta.label}`}
          >
            <span className="relative inline-flex h-2.5 w-2.5">
              {connection === 'live' && (
                <span className="absolute inline-flex h-full w-full rounded-full bg-[#ef4444] opacity-75 animate-ping" />
              )}
              <span className={`relative inline-block h-2.5 w-2.5 rounded-full ${statusMeta.dot}`} />
            </span>
            <span className="hidden sm:inline">{statusMeta.label}</span>
          </span>

          <button
            type="button"
            onClick={toggleSound}
            aria-label={soundEnabled ? 'Mute match audio' : 'Enable match audio'}
            title={soundEnabled ? 'Match SFX On (tap to mute)' : 'Match SFX Off (tap to enable)'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition ${
              soundEnabled
                ? 'border-[var(--accent-gold)] text-[var(--accent-gold)]'
                : 'border-white/40 text-white/85 hover:border-white hover:text-white'
            }`}
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          {user?.role === 'admin' && (
            <button
              onClick={() => setTab('admin')}
              className="hidden sm:inline-flex text-xs font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)] hover:underline"
            >
              Admin
            </button>
          )}

          <button
            onClick={() => setTab(user ? 'profile' : 'auth')}
            className="border border-white/65 px-3.5 py-1.5 text-xs font-bold uppercase tracking-[0.12em] text-white hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] rounded-md transition max-w-[130px] truncate"
          >
            {user ? user.name : 'Sign in'}
          </button>
        </div>
      </div>
    </header>
  );
}
