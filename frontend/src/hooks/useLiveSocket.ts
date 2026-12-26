import { useEffect, useRef } from 'react';
import { api } from '../lib/api';
import { useAppStore } from '../store/useAppStore';
import type { BallEvent, ChatMessage, CommentaryItem, LeaderboardEntry } from '../types';

/**
 * Connects to native /ws?matchId=demo&since=<lastContiguousSeq> AFTER initial history hydration:
 * - Exponential backoff + full jitter on disconnect
 * - Strict client-side contiguous seq tracking + out-of-order buffer + HTTP gap backfill
 * - Refreshing full snapshot on ball boundaries for accurate scorecards/charts
 * - Client-measured delivery latency reporting (honest telemetry)
 */
export function useLiveSocket(onSnapshotRefresh: () => void, enabled = true) {
  const refreshRef = useRef(onSnapshotRefresh);
  refreshRef.current = onSnapshotRefresh;

  useEffect(() => {
    if (!enabled) return;

    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let attempt = 0;
    let disposed = false;
    let lastRefreshAt = 0;
    let latencyCounter = 0;
    let gapFillInFlight = false;

    function buildWsUrl() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = useAppStore.getState().lastContiguousSeq;
      const sinceParam = since > 0 ? `&since=${since}` : '';
      return `${protocol}//${window.location.host}/ws?matchId=demo${sinceParam}`;
    }

    function backfillGap(since: number) {
      if (gapFillInFlight || disposed) return;
      gapFillInFlight = true;
      void api
        .getBallsSince(since)
        .then((res) => {
          if (disposed || !res.balls.length) return;
          useAppStore.getState().hydrateHistory(res.balls);
        })
        .catch(() => {})
        .finally(() => {
          gapFillInFlight = false;
        });
    }

    function connect() {
      if (disposed) return;
      if (!navigator.onLine) {
        useAppStore.getState().setConnection('offline');
        return;
      }

      useAppStore.getState().setConnection(attempt === 0 ? 'connecting' : 'reconnecting');
      const socket = new WebSocket(buildWsUrl());
      ws = socket;

      socket.onopen = () => {
        if (disposed) return;
        attempt = 0;
        useAppStore.getState().setConnection('live');
        // Refresh full snapshot on reconnect to sync scorecards, FoW, partnerships, and prediction window.
        refreshRef.current();
      };

      socket.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        const store = useAppStore.getState();

        if (msg.type === 'ball') {
          const ball = msg as unknown as BallEvent;
          const gap = store.applyBall(ball);
          if (gap) backfillGap(gap.since);

          // Sample real client-measured latency every 5th live delivery.
          if (ball.timestamp && ++latencyCounter % 5 === 0) {
            const delta = Date.now() - ball.timestamp;
            if (delta >= 0 && delta < 30_000) void api.reportClientLatency(delta);
          }

          // Throttle full snapshot refresh (instant on wicket / overComplete / inningsComplete / matchComplete).
          const now = Date.now();
          if (
            ball.isWicket ||
            ball.overComplete ||
            ball.inningsComplete ||
            ball.result ||
            now - lastRefreshAt > 4000
          ) {
            lastRefreshAt = now;
            refreshRef.current();
          }
          return;
        }

        if (msg.type === 'commentary') {
          store.applyCommentary(msg as unknown as CommentaryItem);
          return;
        }

        if (msg.type === 'chat') {
          store.appendChatMessage(msg as unknown as ChatMessage);
          return;
        }

        if (msg.type === 'leaderboard' && Array.isArray(msg.top)) {
          store.setLeaderboard(msg.top as LeaderboardEntry[]);
          return;
        }

        if (msg.type === 'predictionLocked') {
          store.setLockedOver(`${msg.gameId}:${msg.innings}:${msg.over}`);
          refreshRef.current();
        }
      };

      socket.onerror = () => {
        socket.close();
      };

      socket.onclose = () => {
        if (disposed) return;
        if (!navigator.onLine) {
          useAppStore.getState().setConnection('offline');
          return;
        }
        useAppStore.getState().setConnection('reconnecting');
        // Exponential backoff with full jitter: max 10s
        const cap = Math.min(10_000, 350 * 2 ** attempt);
        const delay = Math.floor(Math.random() * cap) + 150;
        attempt = Math.min(attempt + 1, 8);
        retryTimer = window.setTimeout(connect, delay);
      };
    }

    const onOnline = () => {
      attempt = 0;
      if (ws?.readyState !== WebSocket.OPEN) connect();
    };
    const onOffline = () => {
      useAppStore.getState().setConnection('offline');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, [enabled]);
}
