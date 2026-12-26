import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingestDelivery, mergeHistory, type BallSyncState } from '../../frontend/src/lib/ballSync.ts';

interface StubBall {
  seq: number;
  label: string;
}

function fakeBall(seq: number): StubBall {
  return { seq, label: `b${seq}` };
}

test('Delayed WebSocket gap-fill recovers 4917..4919 seamlessly and drains buffered 4920..4922', () => {
  // Initial history hydrated through seq=4916
  let state: BallSyncState<StubBall> = { lastContiguousSeq: 0, balls: [], pending: {} };
  state = mergeHistory(state, [fakeBall(4914), fakeBall(4915), fakeBall(4916)]);
  assert.equal(state.lastContiguousSeq, 4916);

  // Delayed WS opens late and pushes 4920, 4921, 4922 (skipping 4917..4919!)
  for (const seq of [4920, 4921, 4922]) {
    const res = ingestDelivery(state, fakeBall(seq));
    state = res.next;
    assert.equal(res.applied.length, 0);
    assert.deepEqual(res.gap, { since: 4916, targetSeq: seq });
    assert.equal(state.lastContiguousSeq, 4916);
  }

  // HTTP backfill returns 4917..4919 -> merges AND drains buffered 4920..4922 in order!
  state = mergeHistory(state, [fakeBall(4917), fakeBall(4918), fakeBall(4919)]);
  assert.equal(state.lastContiguousSeq, 4922);
  assert.equal(Object.keys(state.pending).length, 0);

  const ascSeqs = state.balls.map((b) => b.seq).sort((a, b) => a - b);
  assert.deepEqual(ascSeqs, [4914, 4915, 4916, 4917, 4918, 4919, 4920, 4921, 4922]);

  // Duplicate 4920 is ignored cleanly
  const dup = ingestDelivery(state, fakeBall(4920));
  assert.equal(dup.applied.length, 0);
  assert.equal(dup.gap, null);
  assert.equal(dup.next.lastContiguousSeq, 4922);

  // Exact next delivery 4923 applies immediately with zero gap
  const next = ingestDelivery(state, fakeBall(4923));
  assert.equal(next.applied.length, 1);
  assert.equal(next.gap, null);
  assert.equal(next.next.lastContiguousSeq, 4923);
});
