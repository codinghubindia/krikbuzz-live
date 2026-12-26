import { create } from 'zustand';
import { playDeliverySound } from '../lib/sound';
import { ingestDelivery, mergeHistory } from '../lib/ballSync';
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
  lastContiguousSeq: number;
  pendingBalls: Record<number, BallEvent>;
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
  applyBall: (ball: BallEvent) => { since: number; targetSeq: number } | null;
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
  lastContiguousSeq: 0,
  pendingBalls: {},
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
      // Never advance lastContiguousSeq from a scoreboard snapshot — only actual delivered balls advance it!
      lastAppliedSeq: Math.max(s.lastAppliedSeq, snapshot.seq),
      lastUpdatedAt: Date.now(),
      isStaleOffline: !!opts?.offline,
    })),

  hydrateHistory: (incoming) =>
    set((s) => {
      if (!incoming.length) return s;
      const merged = mergeHistory(
        {
          lastContiguousSeq: s.lastContiguousSeq,
          balls: s.balls,
          pending: s.pendingBalls,
        },
        incoming,
      );
      return {
        balls: merged.balls,
        lastContiguousSeq: merged.lastContiguousSeq,
        pendingBalls: merged.pending,
        lastAppliedSeq: Math.max(s.lastAppliedSeq, merged.lastContiguousSeq),
      };
    }),

  applyBall: (ball) => {
    let gap: { since: number; targetSeq: number } | null = null;
    set((s) => {
      const result = ingestDelivery(
        {
          lastContiguousSeq: s.lastContiguousSeq,
          balls: s.balls,
          pending: s.pendingBalls,
        },
        ball,
      );
      gap = result.gap;

      if (result.applied.length === 0) {
        if (result.next.pending === s.pendingBalls) return s;
        return { pendingBalls: result.next.pending };
      }

      const latest = result.applied[result.applied.length - 1];
      if (s.soundEnabled && s.lastContiguousSeq > 0) {
        playDeliverySound(latest);
      }

      let nextToasts = s.toasts;
      for (const b of result.applied) {
        if (b.isWicket) {
          nextToasts = [
            ...nextToasts.filter((t) => t.id !== b.seq),
            {
              id: b.seq,
              kind: 'wicket' as const,
              label: `WICKET! ${b.dismissed ?? ''} (${b.wicket ?? 'out'})`,
            },
          ].slice(-3);
        } else if (b.batterRuns === 6) {
          nextToasts = [
            ...nextToasts.filter((t) => t.id !== b.seq),
            { id: b.seq, kind: 'six' as const, label: `SIX! ${b.batter}` },
          ].slice(-3);
        } else if (b.batterRuns === 4) {
          nextToasts = [
            ...nextToasts.filter((t) => t.id !== b.seq),
            { id: b.seq, kind: 'four' as const, label: `FOUR! ${b.batter}` },
          ].slice(-3);
        }
      }

      const lockedOverKey = `${latest.gameId}:${latest.innings}:${latest.over}`;
      const nextSnapshot = s.snapshot
        ? {
            ...s.snapshot,
            gameId: latest.gameId,
            seq: latest.seq,
            innings: latest.innings,
            team: latest.team,
            score: latest.score,
            result: latest.result,
            inningsComplete: latest.inningsComplete,
          }
        : null;

      return {
        lastContiguousSeq: result.next.lastContiguousSeq,
        lastAppliedSeq: Math.max(s.lastAppliedSeq, result.next.lastContiguousSeq),
        lastUpdatedAt: Date.now(),
        isStaleOffline: false,
        balls: result.next.balls,
        pendingBalls: result.next.pending,
        toasts: nextToasts,
        lockedOverKey,
        snapshot: nextSnapshot,
      };
    });
    return gap;
  },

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
