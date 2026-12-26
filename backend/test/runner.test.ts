import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadSimulatorConfig,
  SimulatorRunner,
  type Scheduler,
  type TimerHandle,
} from '../src/simulator/runner.ts';
import { freshMatch } from '../src/match.ts';
import { seeded, simulate } from '../src/generator.ts';
import type { Ball } from '../src/engine.ts';

function createFakeScheduler() {
  let nextId = 1;
  let now = 0;
  const tasks = new Map<number, { runAt: number; fn: () => void }>();

  const scheduler: Scheduler = {
    setTimeout(fn, ms) {
      const id = nextId++;
      tasks.set(id, { runAt: now + ms, fn });
      const handle: TimerHandle = {
        cancel() {
          tasks.delete(id);
        },
      };
      return handle;
    },
  };

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  }

  async function advanceBy(ms: number) {
    const target = now + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestTime = Infinity;
      for (const [id, task] of tasks) {
        if (task.runAt <= target && task.runAt < earliestTime) {
          earliestTime = task.runAt;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const task = tasks.get(earliestId)!;
      tasks.delete(earliestId);
      now = task.runAt;
      task.fn();
      await flushMicrotasks();
    }
    now = target;
  }

  return {
    scheduler,
    advanceBy,
    flushMicrotasks,
    pendingCount: () => tasks.size,
  };
}

function makeTick(seed = 7) {
  let state = freshMatch();
  const rng = seeded(seed);
  return (): Ball => {
    const res = simulate(state, rng);
    state = res.state;
    return res.event;
  };
}

test('loadSimulatorConfig validates mode, interval, and grace period', () => {
  assert.deepEqual(loadSimulatorConfig({}), {
    mode: 'continuous',
    intervalMs: 2700,
    idleGracePeriodMs: 60000,
  });
  assert.deepEqual(
    loadSimulatorConfig({
      SIMULATION_MODE: 'demand',
      BALL_INTERVAL_MS: '500',
      IDLE_GRACE_PERIOD_MS: '15000',
    }),
    { mode: 'demand', intervalMs: 500, idleGracePeriodMs: 15000 },
  );
  assert.throws(() => loadSimulatorConfig({ SIMULATION_MODE: 'turbo' }));
  assert.throws(() => loadSimulatorConfig({ BALL_INTERVAL_MS: '50' }));
  assert.throws(() => loadSimulatorConfig({ BALL_INTERVAL_MS: '3500' }));
  assert.throws(() => loadSimulatorConfig({ IDLE_GRACE_PERIOD_MS: '-1' }));
});

test('continuous mode emits immediately with zero viewers and never overlaps ticks', async () => {
  const fake = createFakeScheduler();
  const balls: Ball[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const tickImpl = makeTick(11);

  const runner = new SimulatorRunner({
    config: { mode: 'continuous', intervalMs: 1000, idleGracePeriodMs: 60000 },
    scheduler: fake.scheduler,
    getActiveViewers: () => 0,
    tick: async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await Promise.resolve();
      const b = tickImpl();
      balls.push(b);
      concurrent--;
      return b;
    },
  });

  runner.start();
  await fake.flushMicrotasks();
  assert.equal(runner.state, 'running');
  assert.equal(balls.length, 1);
  assert.equal(fake.pendingCount(), 1);

  await fake.advanceBy(3000);
  assert.equal(balls.length, 4);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(
    balls.map((b) => b.seq),
    [1, 2, 3, 4],
  );
  runner.stop();
  assert.equal(runner.state, 'stopped');
  assert.equal(fake.pendingCount(), 0);
});

test('demand mode stays idle, prevents duplicate timers, finishes match, handles grace reconnect', async () => {
  const fake = createFakeScheduler();
  let viewers = 0;
  let matchCompleted = 0;
  const balls: Ball[] = [];
  const states: string[] = [];
  const tickImpl = makeTick(42);

  const runner = new SimulatorRunner({
    config: { mode: 'demand', intervalMs: 100, idleGracePeriodMs: 5000 },
    scheduler: fake.scheduler,
    getActiveViewers: () => viewers,
    tick: tickImpl,
    onTick: (b) => {
      balls.push(b);
      if (b.result) matchCompleted++;
    },
    onStateChange: (s) => states.push(s),
  });

  runner.start();
  await fake.flushMicrotasks();
  assert.equal(runner.state, 'idle');
  assert.equal(balls.length, 0);

  // Two simultaneous viewers connect -> only ONE timer must be active.
  viewers = 2;
  runner.notifyViewerActivity();
  runner.notifyViewerActivity();
  await fake.flushMicrotasks();
  assert.equal(runner.state, 'running');
  assert.equal(balls.length, 1);
  assert.equal(fake.pendingCount(), 1);

  // All viewers leave mid-match -> current match MUST continue to completion!
  viewers = 0;
  for (let i = 0; i < 400 && matchCompleted === 0; i++) {
    await fake.advanceBy(100);
  }
  assert.equal(matchCompleted, 1);
  assert.equal(runner.state, 'grace');
  const countAtMatch1End = balls.length;

  // Viewer reconnects during grace period -> cancels idle transition and starts match 2!
  await fake.advanceBy(2000);
  viewers = 1;
  runner.notifyViewerActivity();
  await fake.flushMicrotasks();
  assert.equal(runner.state, 'running');
  assert.equal(balls.length, countAtMatch1End + 1);
  assert.equal(balls.at(-1)!.gameId, 2);

  // Viewers leave again before match 2 ends -> completes match 2, enters grace, then idle after 5000ms.
  viewers = 0;
  for (let i = 0; i < 400 && matchCompleted === 1; i++) {
    await fake.advanceBy(100);
  }
  assert.equal(matchCompleted, 2);
  assert.equal(runner.state, 'grace');
  await fake.advanceBy(5000);
  assert.equal(runner.state, 'idle');
  const frozenCount = balls.length;

  // No further deliveries while idle.
  await fake.advanceBy(10000);
  assert.equal(balls.length, frozenCount);
  assert.ok(states.includes('idle') && states.includes('grace') && states.includes('running'));

  runner.stop();
});

test('deadline-based scheduling compensates for slow tick duration without drifting past interval', async () => {
  let fakeNow = 10_000;
  const scheduledDelays: number[] = [];
  const tickImpl = makeTick(7);

  const runner = new SimulatorRunner({
    config: { mode: 'continuous', intervalMs: 2500, idleGracePeriodMs: 60000 },
    nowFn: () => fakeNow,
    scheduler: {
      setTimeout(_fn, ms) {
        scheduledDelays.push(ms);
        return { cancel() {} };
      },
    },
    tick: async () => {
      // Simulate a 350ms DB + Redis commit
      fakeNow += 350;
      return tickImpl();
    },
  });

  runner.start();
  await new Promise((r) => setImmediate(r));
  runner.stop();

  // Delay must be 2500 - 350 = 2150ms (NOT 2500ms after completion -> zero drift!)
  assert.deepEqual(scheduledDelays, [2150]);
});
