import { SIMULATION_MODES, type SimulationMode } from '../../../packages/shared/src/cricket.ts';
import type { Ball } from '../engine.ts';

export type SimulatorState = 'stopped' | 'idle' | 'running' | 'grace';

export interface TimerHandle {
  cancel(): void;
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): TimerHandle;
}

const defaultScheduler: Scheduler = {
  setTimeout(fn, ms) {
    const id = setTimeout(fn, ms);
    return { cancel: () => clearTimeout(id) };
  },
};

export interface SimulatorConfig {
  mode: SimulationMode;
  intervalMs: number;
  idleGracePeriodMs: number;
}

export function loadSimulatorConfig(env: Record<string, string | undefined> = process.env): SimulatorConfig {
  const rawMode = (env.SIMULATION_MODE ?? 'continuous').toLowerCase();
  if (!(SIMULATION_MODES as readonly string[]).includes(rawMode)) {
    throw Error(`SIMULATION_MODE must be one of: ${SIMULATION_MODES.join(', ')}`);
  }
  const intervalMs = Number(env.BALL_INTERVAL_MS ?? 2700);
  if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 3000) {
    throw Error('BALL_INTERVAL_MS must be an integer between 100 and 3000');
  }
  const idleGracePeriodMs = Number(env.IDLE_GRACE_PERIOD_MS ?? 60000);
  if (!Number.isInteger(idleGracePeriodMs) || idleGracePeriodMs < 0) {
    throw Error('IDLE_GRACE_PERIOD_MS must be a non-negative integer');
  }
  return {
    mode: rawMode as SimulationMode,
    intervalMs,
    idleGracePeriodMs,
  };
}

export interface SimulatorRunnerOptions {
  config: SimulatorConfig;
  tick: () => Ball | Promise<Ball>;
  /** Returns active genuine viewer count (must exclude health checks). */
  getActiveViewers?: () => number;
  onTick?: (ball: Ball) => void;
  onError?: (error: unknown) => void;
  onStateChange?: (state: SimulatorState) => void;
  scheduler?: Scheduler;
}

/**
 * Self-scheduling simulator loop supporting:
 * - continuous (mandatory competition default): runs immediately and forever
 * - demand (optional optimization): runs when viewers exist, finishes active
 *   match, waits configurable grace period before entering idle
 *
 * Uses setTimeout after each tick completes instead of setInterval to prevent
 * overlapping ticks during slow I/O.
 */
export class SimulatorRunner {
  private readonly config: SimulatorConfig;
  private readonly tickFn: () => Ball | Promise<Ball>;
  private readonly getActiveViewers: () => number;
  private readonly onTick?: (ball: Ball) => void;
  private readonly onError?: (error: unknown) => void;
  private readonly onStateChange?: (state: SimulatorState) => void;
  private readonly scheduler: Scheduler;

  private currentState: SimulatorState = 'stopped';
  private tickTimer: TimerHandle | null = null;
  private graceTimer: TimerHandle | null = null;
  private inFlight = false;
  private stopRequested = false;

  constructor(options: SimulatorRunnerOptions) {
    this.config = options.config;
    this.tickFn = options.tick;
    this.getActiveViewers = options.getActiveViewers ?? (() => 0);
    this.onTick = options.onTick;
    this.onError = options.onError;
    this.onStateChange = options.onStateChange;
    this.scheduler = options.scheduler ?? defaultScheduler;
  }

  get state(): SimulatorState {
    return this.currentState;
  }

  get mode(): SimulationMode {
    return this.config.mode;
  }

  private setState(next: SimulatorState) {
    if (this.currentState === next) return;
    this.currentState = next;
    this.onStateChange?.(next);
  }

  private clearTickTimer() {
    this.tickTimer?.cancel();
    this.tickTimer = null;
  }

  private clearGraceTimer() {
    this.graceTimer?.cancel();
    this.graceTimer = null;
  }

  start() {
    if (this.currentState !== 'stopped') return;
    this.stopRequested = false;
    if (this.config.mode === 'continuous') {
      this.setState('running');
      void this.runOnceAndSchedule();
      return;
    }
    if (this.getActiveViewers() > 0) {
      this.setState('running');
      void this.runOnceAndSchedule();
    } else {
      this.setState('idle');
    }
  }

  /**
   * Called when a genuine viewer connects (never for /api/health checks).
   * Safe against simultaneous duplicate calls (single-timer guard).
   */
  notifyViewerActivity() {
    if (this.config.mode !== 'demand' || this.stopRequested) return;
    if (this.currentState === 'idle') {
      this.clearGraceTimer();
      this.setState('running');
      if (!this.inFlight && !this.tickTimer) {
        void this.runOnceAndSchedule();
      }
      return;
    }
    if (this.currentState === 'grace') {
      // Viewer reconnected during transition to idle: cancel grace timer and resume immediately.
      this.clearGraceTimer();
      this.setState('running');
      if (!this.inFlight && !this.tickTimer) {
        void this.runOnceAndSchedule();
      }
    }
  }

  /**
   * Triggers a manual evaluation of idle/grace transitions if needed.
   * Note: In demand mode, an in-progress match ALWAYS runs to completion first.
   */
  private scheduleNext() {
    if (this.stopRequested || this.currentState !== 'running') return;
    this.clearTickTimer();
    this.tickTimer = this.scheduler.setTimeout(() => {
      this.tickTimer = null;
      void this.runOnceAndSchedule();
    }, this.config.intervalMs);
  }

  private enterGraceOrIdle() {
    if (this.stopRequested) return;
    if (this.config.idleGracePeriodMs === 0) {
      this.setState('idle');
      return;
    }
    this.setState('grace');
    this.clearGraceTimer();
    this.graceTimer = this.scheduler.setTimeout(() => {
      this.graceTimer = null;
      if (this.stopRequested) return;
      if (this.getActiveViewers() > 0) {
        this.setState('running');
        void this.runOnceAndSchedule();
      } else {
        this.setState('idle');
      }
    }, this.config.idleGracePeriodMs);
  }

  private async runOnceAndSchedule() {
    if (this.stopRequested || this.inFlight || this.currentState !== 'running') return;
    this.inFlight = true;
    let ball: Ball | null = null;
    try {
      ball = await this.tickFn();
      this.onTick?.(ball);
    } catch (err) {
      this.onError?.(err);
    } finally {
      this.inFlight = false;
    }

    if (this.stopRequested) return;

    if (this.config.mode === 'demand' && ball?.result !== null && ball?.result !== undefined) {
      // Match just completed. Start another match only if active viewers remain.
      if (this.getActiveViewers() <= 0) {
        this.enterGraceOrIdle();
        return;
      }
    }

    this.scheduleNext();
  }

  stop() {
    this.stopRequested = true;
    this.clearTickTimer();
    this.clearGraceTimer();
    this.setState('stopped');
  }
}
