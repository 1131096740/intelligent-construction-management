import { EventEmitter } from "node:events";

export const CONTRACT_DOCUMENT_JOBS_CHANNEL = "jg_contract_document_jobs";
export const DUTY_NOTIFICATION_OUTBOX_CHANNEL = "jg_duty_notification_outbox";

const DISABLED_FLAG_VALUES = new Set(["false", "0", "no", "off"]);

const localWakeBus = new EventEmitter();
localWakeBus.setMaxListeners(0);

/**
 * Global background worker switch (`BACKGROUND_WORKERS_ENABLED`).
 * Defaults to enabled (`true`) when unset/empty for single-instance compatibility.
 * Set to `false`/`0`/`no`/`off` for stateless HTTP slots (e.g. Blue-Green slot B).
 */
export function isBackgroundWorkersEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const raw = env.BACKGROUND_WORKERS_ENABLED;
  if (raw === undefined) return true;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return true;
  return !DISABLED_FLAG_VALUES.has(normalized);
}

/**
 * Standard lifecycle gate for periodic background workers inside NestJS modules.
 * Suppresses timers in `NODE_ENV=test`, when `SKIP_DATABASE_CONNECT=true`, or when
 * `BACKGROUND_WORKERS_ENABLED` is explicitly disabled.
 */
export function shouldRunBackgroundWorkers(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.NODE_ENV === "test") return false;
  if (env.SKIP_DATABASE_CONNECT === "true") return false;
  return isBackgroundWorkersEnabled(env);
}

export function emitLocalWorkerWake(channel: string, payload = ""): void {
  localWakeBus.emit(channel, payload);
}

export function onLocalWorkerWake(
  channel: string,
  handler: (payload: string) => void
): () => void {
  localWakeBus.on(channel, handler);
  return () => {
    localWakeBus.off(channel, handler);
  };
}

export interface ManagedBackgroundLoopDelayContext {
  worked: boolean;
  idleStreak: number;
  defaultDelayMs: number;
}

export interface ManagedBackgroundLoopOptions {
  name: string;
  tick: () => Promise<boolean | number | void> | boolean | number | void;
  /** Interval used after the first idle tick (ms). */
  baseIntervalMs: number;
  /** Upper bound for exponential idle backoff (ms). Defaults to max(baseIntervalMs, 300_000). */
  maxIdleIntervalMs?: number;
  /** Interval after a productive tick (ms). Defaults to 0 (drain immediately). */
  activeIntervalMs?: number;
  /** Idle backoff multiplier. Defaults to 2. */
  backoffFactor?: number;
  /** Fixed delay before the very first tick (ms). Defaults to 0. */
  initialDelayMs?: number;
  /** Random jitter [0, startupJitterMs] added to initialDelayMs to prevent startup thundering herd. */
  startupJitterMs?: number;
  /** When true and initial delay is 0, runs the first tick synchronously during start(). */
  runImmediatelyOnStart?: boolean;
  /** Custom delay override after each tick. */
  computeNextDelayMs?: (context: ManagedBackgroundLoopDelayContext) => number;
  /** Error callback when tick() throws/rejects. */
  onError?: (error: unknown) => void;
  /** Optional RNG override for deterministic tests. */
  random?: () => number;
}

/**
 * Single-flight, non-overlapping background loop with startup jitter,
 * adaptive idle backoff, immediate event wake(), and clean async stop().
 * All timers are unref()'d so graceful shutdown and Jest never hang.
 */
export class ManagedBackgroundLoop {
  private readonly baseIntervalMs: number;
  private readonly maxIdleIntervalMs: number;
  private readonly activeIntervalMs: number;
  private readonly backoffFactor: number;
  private readonly initialDelayMs: number;
  private readonly startupJitterMs: number;
  private readonly runImmediatelyOnStart: boolean;
  private readonly random: () => number;

  private started = false;
  private stopped = false;
  private idleStreak = 0;
  private wakePending = false;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<void>;

  constructor(private readonly options: ManagedBackgroundLoopOptions) {
    this.baseIntervalMs = Math.max(1, Math.floor(options.baseIntervalMs));
    this.maxIdleIntervalMs = Math.max(
      this.baseIntervalMs,
      Math.floor(options.maxIdleIntervalMs ?? Math.max(this.baseIntervalMs, 300_000))
    );
    this.activeIntervalMs = Math.max(0, Math.floor(options.activeIntervalMs ?? 0));
    this.backoffFactor = Math.max(1, options.backoffFactor ?? 2);
    this.initialDelayMs = Math.max(0, Math.floor(options.initialDelayMs ?? 0));
    this.startupJitterMs = Math.max(0, Math.floor(options.startupJitterMs ?? 0));
    this.runImmediatelyOnStart = options.runImmediatelyOnStart === true;
    this.random = options.random ?? Math.random;
  }

  get name(): string {
    return this.options.name;
  }

  isActive(): boolean {
    return this.started && !this.stopped;
  }

  isExecuting(): boolean {
    return this.inFlight !== undefined;
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    const jitter =
      this.startupJitterMs > 0
        ? Math.floor(Math.min(0.999999, Math.max(0, this.random())) * this.startupJitterMs)
        : 0;
    const firstDelay = this.initialDelayMs + jitter;
    if (firstDelay === 0 && this.runImmediatelyOnStart) {
      this.triggerExecution();
      return;
    }
    this.schedule(firstDelay);
  }

  wake(): void {
    if (!this.started || this.stopped) return;
    this.idleStreak = 0;
    if (this.inFlight) {
      this.wakePending = true;
      return;
    }
    this.clearTimer();
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wakePending = false;
    this.clearTimer();
    const pending = this.inFlight;
    if (pending) {
      await pending.catch(() => undefined);
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.clearTimer();
    const safeDelay = Math.max(0, Math.floor(delayMs));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.triggerExecution();
    }, safeDelay);
    this.timer.unref?.();
  }

  private triggerExecution(): void {
    if (this.stopped || this.inFlight) return;
    this.wakePending = false;
    let worked = false;
    const run = (async () => {
      try {
        const result = await this.options.tick();
        worked = typeof result === "number" ? result > 0 : Boolean(result);
      } catch (error) {
        worked = false;
        this.options.onError?.(error);
      }
    })();

    this.inFlight = run.finally(() => {
      this.inFlight = undefined;
      if (this.stopped) return;
      if (this.wakePending) {
        this.wakePending = false;
        this.idleStreak = 0;
        this.schedule(0);
        return;
      }
      if (worked) {
        this.idleStreak = 0;
      } else {
        this.idleStreak += 1;
      }
      const defaultDelayMs = worked
        ? this.activeIntervalMs
        : Math.min(
            this.maxIdleIntervalMs,
            Math.round(this.baseIntervalMs * Math.pow(this.backoffFactor, Math.max(0, this.idleStreak - 1)))
          );
      const nextDelayMs = this.options.computeNextDelayMs
        ? Math.max(
            0,
            Math.floor(
              this.options.computeNextDelayMs({
                worked,
                idleStreak: this.idleStreak,
                defaultDelayMs
              })
            )
          )
        : defaultDelayMs;
      this.schedule(nextDelayMs);
    });
  }
}
