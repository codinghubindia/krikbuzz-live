export interface SequencedBall {
  seq: number;
}

export interface BallSyncState<T extends SequencedBall> {
  lastContiguousSeq: number;
  balls: T[];
  pending: Record<number, T>;
}

export interface IngestResult<T extends SequencedBall> {
  next: BallSyncState<T>;
  applied: T[];
  gap: { since: number; targetSeq: number } | null;
}

const MAX_BALLS = 120;

/**
 * Pure delivery-stream synchronizer:
 * - Tracks lastContiguousSeq independently from scoreboard snapshots.
 * - Buffers out-of-order deliveries when seq > lastContiguousSeq + 1 and reports a gap.
 * - Drains consecutive buffered deliveries strictly in ascending order once filled.
 */
export function ingestDelivery<T extends SequencedBall>(
  state: BallSyncState<T>,
  incoming: T,
): IngestResult<T> {
  // Duplicate or already-applied delivery.
  if (incoming.seq <= state.lastContiguousSeq) {
    return { next: state, applied: [], gap: null };
  }

  // First ever delivery when no history existed yet.
  if (state.lastContiguousSeq === 0) {
    const balls = [incoming, ...state.balls.filter((b) => b.seq !== incoming.seq)]
      .sort((a, b) => b.seq - a.seq)
      .slice(0, MAX_BALLS);
    return {
      next: { lastContiguousSeq: incoming.seq, balls, pending: state.pending },
      applied: [incoming],
      gap: null,
    };
  }

  // Out-of-order future delivery: buffer it and request missing range since lastContiguousSeq.
  if (incoming.seq > state.lastContiguousSeq + 1) {
    return {
      next: {
        lastContiguousSeq: state.lastContiguousSeq,
        balls: state.balls,
        pending: { ...state.pending, [incoming.seq]: incoming },
      },
      applied: [],
      gap: { since: state.lastContiguousSeq, targetSeq: incoming.seq },
    };
  }

  // Exact next delivery: apply it and drain any contiguous buffered deliveries in order.
  const pending = { ...state.pending };
  const bySeq = new Map<number, T>();
  for (const b of state.balls) bySeq.set(b.seq, b);

  const applied: T[] = [];
  let cursor = incoming.seq;
  let current: T | undefined = incoming;

  while (current) {
    bySeq.set(current.seq, current);
    applied.push(current);
    delete pending[current.seq];
    cursor = current.seq;
    current = pending[cursor + 1];
  }

  const balls = [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, MAX_BALLS);
  return {
    next: { lastContiguousSeq: cursor, balls, pending },
    applied,
    gap: null,
  };
}

/**
 * Merges historical/replayed deliveries without firing live UI effects.
 * Advances lastContiguousSeq strictly across contiguous sequences (and drains buffered live balls).
 */
export function mergeHistory<T extends SequencedBall>(
  state: BallSyncState<T>,
  incoming: T[],
): BallSyncState<T> {
  if (!incoming.length) return state;

  const bySeq = new Map<number, T>();
  for (const b of state.balls) bySeq.set(b.seq, b);
  const pending: Record<number, T> = { ...state.pending };

  for (const b of incoming) {
    if (!bySeq.has(b.seq)) bySeq.set(b.seq, b);
    delete pending[b.seq];
  }

  let cursor = state.lastContiguousSeq;
  if (cursor === 0) {
    // Seed initial contiguous cursor to the highest seq returned in the initial history window.
    cursor = Math.max(...incoming.map((b) => b.seq));
  }

  // Advance cursor strictly while the next seq exists in either merged history or buffered live arrivals.
  while (true) {
    const nextSeq = cursor + 1;
    if (bySeq.has(nextSeq)) {
      cursor = nextSeq;
      delete pending[nextSeq];
    } else if (pending[nextSeq]) {
      bySeq.set(nextSeq, pending[nextSeq]);
      delete pending[nextSeq];
      cursor = nextSeq;
    } else {
      break;
    }
  }

  const balls = [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, MAX_BALLS);
  return { lastContiguousSeq: cursor, balls, pending };
}
