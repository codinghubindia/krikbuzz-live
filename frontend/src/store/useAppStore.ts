import { create } from 'zustand';
import { playDeliverySound } from '../lib/sound';
import type {
  AuthUser,
  BallEvent,
  ChatMessage,
  CommentaryItem,
  LeaderboardEntry,
  MatchSnapshot,
  TabId,
} from '../types';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export type ToastKind = 'wicket' | 'six' | 'four' | 'milestone';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  label: string;
}

interface AppState {
  tab: TabId;
  token: string | null;
  user: AuthUser | null;
  connection: ConnectionStatus;
  lastUpdatedAt: number | null;
  isStaleOffline: boolean;
  lastAppliedSeq: number;
  snapshot: MatchSnapshot | null;
  balls: BallEvent[];
  commentary: Record<number, CommentaryItem>;
  chatMessages: ChatMessage[];
  leaderboard: LeaderboardEntry[];
  lockedOverKey: string | null;
  toasts: ToastItem[];
  seenMilestones: Record<string, boolean>;
  soundEnabled: boolean;

  setTab: (tab: TabId) => void;
  toggleSound: () => void;
  setAuth: (token: string, user: AuthUser) => void;
  logout: () => void;
  setConnection: (status: ConnectionStatus) => void;
  setSnapshot: (snapshot: MatchSnapshot, opts?: { offline?: boolean }) => void;
  hydrateHistory: (balls: BallEvent[]) => void;
  applyBall: (ball: BallEvent) => void;
  applyCommentary: (item: CommentaryItem) => void;
  setChatHistory: (messages: ChatMessage[]) => void;
  appendChatMessage: (msg: ChatMessage) => void;
  setLeaderboard: (entries: LeaderboardEntry[]) => void;
  setLockedOver: (key: string) => void;
  pushMilestone: (key: string, label: string) => void;
  dismissToast: (id: number) => void;
}

const storedToken = typeof localStorage !== 'undefined' ? localStorage.getItem('kb_token') : null;
const storedUser = (() => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('kb_user') : null;
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
})();
if (typeof document !== 'undefined') {
  document.documentElement.classList.remove('dark');
}

const storedSound =
  typeof localStorage !== 'undefined' && localStorage.getItem('kb_sound') === '1';

export const useAppStore = create<AppState>((set) => ({
  tab: 'live',
  token: storedToken,
  user: storedUser,
  connection: 'connecting',
  lastUpdatedAt: null,
  isStaleOffline: false,
  lastAppliedSeq: 0,
  snapshot: null,
  balls: [],
  commentary: {},
  chatMessages: [],
  leaderboard: [],
  lockedOverKey: null,
  toasts: [],
  seenMilestones: {},
  soundEnabled: storedSound,

  setTab: (tab) => set({ tab }),

  toggleSound: () =>
    set((s) => {
      const next = !s.soundEnabled;
      try {
        localStorage.setItem('kb_sound', next ? '1' : '0');
      } catch {
        // Ignore storage errors in private mode.
      }
      return { soundEnabled: next };
    }),

  setAuth: (token, user) => {
    localStorage.setItem('kb_token', token);
    localStorage.setItem('kb_user', JSON.stringify(user));
    set({ token, user });
  },

  logout: () => {
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
    set({ token: null, user: null });
  },

  setConnection: (connection) => set({ connection }),

  setSnapshot: (snapshot, opts) =>
    set((s) => ({
      snapshot,
      lastAppliedSeq: Math.max(s.lastAppliedSeq, snapshot.seq),
      lastUpdatedAt: Date.now(),
      isStaleOffline: !!opts?.offline,
    })),

  hydrateHistory: (incoming) =>
    set((s) => {
      if (!incoming.length) return s;
      // Merge historical deliveries by seq without firing live toasts/SFX or regressing lastAppliedSeq.
      const bySeq = new Map<number, BallEvent>();
      for (const b of s.balls) bySeq.set(b.seq, b);
      for (const b of incoming) {
        if (!bySeq.has(b.seq)) bySeq.set(b.seq, b);
      }
      const merged = [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, 120);
      return { balls: merged };
    }),

  applyBall: (ball) =>
    set((s) => {
      // Strict client-side deduplication & monotonicity guard.
      if (ball.seq <= s.lastAppliedSeq) return s;

      if (s.soundEnabled && s.lastAppliedSeq > 0) {
        playDeliverySound(ball);
      }

      const nextBalls = [ball, ...s.balls.filter((b) => b.seq !== ball.seq)].slice(0, 120);
      let nextToasts = s.toasts;
      if (ball.isWicket) {
        nextToasts = [
          ...s.toasts.filter((t) => t.id !== ball.seq),
          {
            id: ball.seq,
            kind: 'wicket' as const,
            label: `WICKET! ${ball.dismissed ?? ''} (${ball.wicket ?? 'out'})`,
          },
        ].slice(-3);
      } else if (ball.batterRuns === 6) {
        nextToasts = [
          ...s.toasts.filter((t) => t.id !== ball.seq),
          { id: ball.seq, kind: 'six' as const, label: `SIX! ${ball.batter}` },
        ].slice(-3);
      } else if (ball.batterRuns === 4) {
        nextToasts = [
          ...s.toasts.filter((t) => t.id !== ball.seq),
          { id: ball.seq, kind: 'four' as const, label: `FOUR! ${ball.batter}` },
        ].slice(-3);
      }

      const lockedOverKey = `${ball.gameId}:${ball.innings}:${ball.over}`;
      const nextSnapshot = s.snapshot
        ? {
            ...s.snapshot,
            gameId: ball.gameId,
            seq: ball.seq,
            innings: ball.innings,
            team: ball.team,
            score: ball.score,
            result: ball.result,
            inningsComplete: ball.inningsComplete,
          }
        : null;

      return {
        lastAppliedSeq: ball.seq,
        lastUpdatedAt: Date.now(),
        isStaleOffline: false,
        balls: nextBalls,
        toasts: nextToasts,
        lockedOverKey,
        snapshot: nextSnapshot,
      };
    }),

  applyCommentary: (item) =>
    set((s) => ({
      commentary: { ...s.commentary, [item.seq]: item },
    })),

  setChatHistory: (messages) => set({ chatMessages: messages }),

  appendChatMessage: (msg) =>
    set((s) => {
      if (s.chatMessages.some((m) => m.id === msg.id)) return s;
      return { chatMessages: [...s.chatMessages, msg].slice(-150) };
    }),

  setLeaderboard: (leaderboard) => set({ leaderboard }),

  setLockedOver: (lockedOverKey) => set({ lockedOverKey }),

  pushMilestone: (key, label) =>
    set((s) => {
      if (s.seenMilestones[key]) return s;
      const id = Date.now() + Math.floor(Math.random() * 1000);
      return {
        seenMilestones: { ...s.seenMilestones, [key]: true },
        toasts: [...s.toasts, { id, kind: 'milestone' as const, label }].slice(-3),
      };
    }),

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
