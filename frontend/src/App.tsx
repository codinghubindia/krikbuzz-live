import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { api } from './lib/api';
import { loadScorecardOffline, saveScorecardOffline } from './lib/idb';
import { downloadMatchPoster } from './lib/poster';
import { useAppStore } from './store/useAppStore';
import { useLiveSocket } from './hooks/useLiveSocket';
import { ScoreHeader } from './components/ScoreHeader';
import { CelebrationToast } from './components/CelebrationToast';
import { StadiumSkyFX } from './components/StadiumSkyFX';
import { CommandPalette, buildDefaultCommands } from './components/CommandPalette';
import {
  LiveCompanionPanel,
  MobileCompanionSheet,
  type CompanionMode,
} from './components/LiveCompanionRail';
import { LiveCentre } from './screens/LiveCentre';
import { BallFeedScreen, ScorecardScreen } from './screens/FeedAndScorecard';
import { LeaderboardScreen, PredictionsScreen } from './screens/PredictAndBoard';
import { AskMatchScreen, ChatScreen } from './screens/ChatAndAsk';
import {
  AdminDashboardScreen,
  AuthScreen,
  MatchHomeScreen,
  ProfileScreen,
} from './screens/AuthHomeProfileAdmin';
import type { TabId } from './types';

export function App({
  voiceInputSlot,
  pushSettingsSlot,
}: {
  voiceInputSlot?: (setQ: (s: string) => void) => React.ReactNode;
  pushSettingsSlot?: React.ReactNode;
} = {}) {
  const tab = useAppStore((s) => s.tab);
  const setTab = useAppStore((s) => s.setTab);
  const user = useAppStore((s) => s.user);
  const toasts = useAppStore((s) => s.toasts);
  const snapshot = useAppStore((s) => s.snapshot);
  const soundEnabled = useAppStore((s) => s.soundEnabled);
  const toggleSound = useAppStore((s) => s.toggleSound);
  const setSnapshot = useAppStore((s) => s.setSnapshot);
  const hydrateHistory = useAppStore((s) => s.hydrateHistory);
  const applyCommentary = useAppStore((s) => s.applyCommentary);
  const [moreOpen, setMoreOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [companionMode, setCompanionMode] = useState<CompanionMode>('chat');
  const [historyReady, setHistoryReady] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshSnapshot = useCallback(() => {
    void api
      .getMatch()
      .then((snap) => {
        setSnapshot(snap);
        void saveScorecardOffline(snap);
      })
      .catch(() => {});
  }, [setSnapshot]);

  useEffect(() => {
    void (async () => {
      try {
        const snap = await api.getMatch();
        setSnapshot(snap);
        void saveScorecardOffline(snap);
        const since = Math.max(0, snap.seq - 30);
        const [ballsRes, comRes] = await Promise.all([
          api.getBallsSince(since),
          api.getCommentary(since),
        ]);
        hydrateHistory(ballsRes.balls);
        for (const c of comRes.commentary) applyCommentary(c);
      } catch {
        // Offline recovery: hydrate last cached scorecard from IndexedDB with clear stale indicator.
        const cached = await loadScorecardOffline('demo');
        if (cached) setSnapshot(cached.snapshot, { offline: true });
      } finally {
        setHistoryReady(true);
      }
    })();
  }, [setSnapshot, hydrateHistory, applyCommentary]);

  useLiveSocket(refreshSnapshot, historyReady);

  const navItems: Array<{ id: TabId; label: string }> = [
    { id: 'live', label: 'Live' },
    { id: 'feed', label: 'Commentary' },
    { id: 'scorecard', label: 'Scorecard' },
    { id: 'predict', label: 'Predict' },
    { id: 'leaderboard', label: 'Rankings' },
    { id: 'chat', label: 'Chat' },
    { id: 'ask', label: 'Ask' },
    { id: 'home', label: 'Matches' },
    { id: 'profile', label: 'Profile' },
    ...(user?.role === 'admin' ? [{ id: 'admin' as TabId, label: 'Operations' }] : []),
  ];

  const primaryMobile = navItems.slice(0, 4);
  const moreMobile = navItems.slice(4);
  const isMoreActive = moreMobile.some((n) => n.id === tab);

  function selectTab(next: TabId) {
    setTab(next);
    setMoreOpen(false);
  }

  const latestToast = toasts[toasts.length - 1];
  const currentCard = snapshot?.cards[snapshot.cards.length - 1];
  const phaseMood = !currentCard
    ? 'middle'
    : currentCard.superOver > 0
      ? 'superover'
      : currentCard.legalBalls < 36
        ? 'powerplay'
        : currentCard.legalBalls < 90
          ? 'middle'
          : 'death';

  return (
    <MotionConfig reducedMotion="user">
      <div
        data-phase={phaseMood}
        className="app-ambient min-h-screen flex flex-col text-[var(--text-primary)]"
      >
        {/* Dramatic sky/outfield arcs & pitch ripples directly over the anime stadium */}
        <StadiumSkyFX event={latestToast} />
        <ScoreHeader />
        <CommandPalette
          open={cmdOpen}
          onClose={() => setCmdOpen(false)}
          items={buildDefaultCommands({
            isAdmin: user?.role === 'admin',
            setTab: selectTab,
            openRail: () => setRailOpen(true),
            toggleSound,
            soundEnabled,
            exportPoster: () => {
              if (snapshot) void downloadMatchPoster(snapshot);
            },
          })}
        />
        <CelebrationToast />

        {/* Desktop Editorial Sub-Navigation Strip */}
        <nav
          aria-label="Section navigation"
          className="relative z-10 hidden lg:block border-b border-[var(--card-glass-border)] bg-transparent"
        >
          <div className="mx-auto flex max-w-6xl items-center gap-8 px-6">
            {navItems.map(({ id, label }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  onClick={() => selectTab(id)}
                  className={`relative py-3 text-sm font-bold uppercase tracking-[0.12em] transition ${
                    active ? 'text-[var(--accent-gold)]' : 'text-white/90 hover:text-white'
                  }`}
                >
                  {label}
                  {active && (
                    <motion.span
                      layoutId="desktopNavRule"
                      transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                      className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-sm bg-[var(--accent-gold)]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <main
          className={`mx-auto w-full flex-1 px-4 py-4 pb-28 sm:px-6 lg:py-5 lg:pb-10 transition-[padding] duration-200 ${
            tab === 'live' && railOpen ? 'max-w-7xl lg:pr-[380px] xl:pr-[410px]' : 'max-w-6xl'
          }`}
        >
          {/* Desktop Companion Toggle Row on Live tab when collapsed */}
          {tab === 'live' && !railOpen && (
            <div className="hidden lg:flex items-center justify-end gap-2.5 mb-3">
              <button
                onClick={() => setCmdOpen(true)}
                className="rounded-full border border-white/25 bg-black/20 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.1em] text-white/80 hover:border-white/60 hover:text-white transition"
              >
                Ctrl+K
              </button>
              <button
                onClick={() => setRailOpen(true)}
                className="rounded-full border border-white/45 bg-black/25 px-4 py-1.5 text-xs font-bold uppercase tracking-[0.12em] text-white hover:border-[var(--accent-gold)] hover:text-[var(--accent-gold)] transition"
              >
                Chat · Ask
              </button>
            </div>
          )}

          <div className="min-w-0">
            <AnimatePresence mode="wait">
              <motion.div
                key={tab}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className="space-y-4"
              >
                {tab === 'live' && <LiveCentre />}
                {tab === 'home' && <MatchHomeScreen />}
                {tab === 'feed' && <BallFeedScreen />}
                {tab === 'scorecard' && <ScorecardScreen />}
                {tab === 'predict' && <PredictionsScreen />}
                {tab === 'leaderboard' && <LeaderboardScreen />}
                {tab === 'chat' && <ChatScreen />}
                {tab === 'ask' && <AskMatchScreen extraInputSlot={voiceInputSlot} />}
                {tab === 'profile' && <ProfileScreen extraSettingsSlot={pushSettingsSlot} />}
                {tab === 'auth' && <AuthScreen />}
                {tab === 'admin' && <AdminDashboardScreen />}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>

        {/* Truly Fixed Desktop Right Companion Rail (Chat | Ask) — Independent Scroll */}
        <AnimatePresence>
          {tab === 'live' && railOpen && (
            <motion.aside
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 24 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="hidden lg:flex fixed top-[7.75rem] right-6 bottom-5 z-30 w-[340px] xl:w-[370px] surface-card overflow-hidden"
              aria-label="Live chat and ask assistant"
            >
              <LiveCompanionPanel
                mode={companionMode}
                onModeChange={setCompanionMode}
                onClose={() => setRailOpen(false)}
                extraInputSlot={voiceInputSlot}
                className="flex-1"
              />
            </motion.aside>
          )}
        </AnimatePresence>

        {/* Compact Mobile Trigger Pill (Chat | Ask) */}
        {tab === 'live' && !sheetOpen && (
          <button
            onClick={() => setSheetOpen(true)}
            style={{ textShadow: 'none' }}
            className="fixed bottom-[calc(4.35rem+env(safe-area-inset-bottom))] right-4 z-40 rounded-full border border-white/55 bg-[#0d1f19]/90 px-4 py-2 text-xs font-bold uppercase tracking-[0.12em] text-[var(--accent-gold)] shadow-xl lg:hidden"
          >
            Chat · Ask
          </button>
        )}

        <MobileCompanionSheet
          open={tab === 'live' && sheetOpen}
          mode={companionMode}
          onModeChange={setCompanionMode}
          onClose={() => setSheetOpen(false)}
          extraInputSlot={voiceInputSlot}
        />

        {/* Subtle scroll-fade directly above the pinned mobile bottom bar */}
        <div
          aria-hidden
          style={{
            background: 'linear-gradient(180deg, rgba(11, 27, 21, 0) 0%, rgba(11, 27, 21, 0.72) 100%)',
          }}
          className="fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom))] inset-x-0 h-10 z-30 pointer-events-none lg:hidden"
        />

        {/* Mobile "More" Drawer Sheet */}
        <AnimatePresence>
          {moreOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setMoreOpen(false)}
                className="fixed inset-0 z-40 bg-black/45 lg:hidden"
              />
              <motion.div
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 18 }}
                transition={{ duration: 0.18 }}
                className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] inset-x-3 z-50 rounded-xl border border-white/40 bg-[#0d1f19]/92 p-3 shadow-2xl lg:hidden"
              >
                <div className="grid grid-cols-2 gap-2">
                  {moreMobile.map(({ id, label }) => {
                    const active = tab === id;
                    return (
                      <button
                        key={id}
                        onClick={() => selectTab(id)}
                        className={`rounded-lg border px-4 py-3 text-left text-xs font-bold uppercase tracking-[0.12em] transition ${
                          active
                            ? 'border-[var(--accent-gold)] bg-[var(--accent-gold-soft)] text-[var(--accent-gold)]'
                            : 'border-white/20 text-white hover:border-white/50'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* Unified Single Mobile Bottom Navigation — Truly Pinned + Safe Area Inset */}
        <nav
          aria-label="Primary navigation"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          className="fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 border-t border-white/30 bg-[#0b1b15]/82 lg:hidden"
        >
          {primaryMobile.map(({ id, label }) => {
            const active = tab === id && !moreOpen;
            return (
              <button
                key={id}
                onClick={() => selectTab(id)}
                className={`relative flex items-center justify-center py-4 text-xs font-bold uppercase tracking-[0.08em] transition ${
                  active ? 'text-[var(--accent-gold)]' : 'text-white/90'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="mobileNavRule"
                    transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                    className="absolute top-0 inset-x-3 h-[3px] rounded-b-sm bg-[var(--accent-gold)]"
                  />
                )}
                {label === 'Commentary' ? 'Feed' : label === 'Scorecard' ? 'Card' : label}
              </button>
            );
          })}
          <button
            onClick={() => setMoreOpen((v) => !v)}
            className={`relative flex items-center justify-center py-4 text-xs font-bold uppercase tracking-[0.08em] transition ${
              moreOpen || isMoreActive ? 'text-[var(--accent-gold)]' : 'text-white/90'
            }`}
            aria-expanded={moreOpen}
          >
            {(moreOpen || isMoreActive) && (
              <motion.span
                layoutId="mobileNavRule"
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                className="absolute top-0 inset-x-3 h-[3px] rounded-b-sm bg-[var(--accent-gold)]"
              />
            )}
            More
          </button>
        </nav>
      </div>
    </MotionConfig>
  );
}
export default App;
