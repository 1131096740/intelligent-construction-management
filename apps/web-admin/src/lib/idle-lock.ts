export const DEFAULT_IDLE_LOCK_MINUTES = 30;
export const DEFAULT_IDLE_LOCK_MS = DEFAULT_IDLE_LOCK_MINUTES * 60 * 1000;
const MIN_IDLE_LOCK_MS = 60 * 1000;
const ACTIVITY_THROTTLE_MS = 1000;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

export type IdleLockReason = "idle" | "manual";

export interface IdleLockControllerOptions {
  /** Idle duration in milliseconds before triggering lock. Pass <= 0 to disable. */
  timeoutMs?: number;
  onLock: (reason: IdleLockReason) => void;
  onActivity?: (timestampMs: number) => void;
  now?: () => number;
  win?: Pick<Window, "addEventListener" | "removeEventListener" | "setTimeout" | "clearTimeout">;
  doc?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
}

export interface IdleLockController {
  start(): void;
  stop(): void;
  recordActivity(timestampMs?: number): void;
  syncExternalActivity(timestampMs: number): void;
  lockNow(): void;
  unlock(): void;
  isLocked(): boolean;
  isRunning(): boolean;
}

export function resolveConfiguredIdleLockMs(rawMinutes?: string | number | null): number {
  if (rawMinutes === undefined || rawMinutes === null || rawMinutes === "") {
    return DEFAULT_IDLE_LOCK_MS;
  }
  const parsed = Number(rawMinutes);
  if (!Number.isFinite(parsed)) return DEFAULT_IDLE_LOCK_MS;
  if (parsed <= 0) return 0;
  return Math.max(MIN_IDLE_LOCK_MS, Math.floor(parsed * 60 * 1000));
}

/**
 * Quiet, leak-free workstation inactivity detector.
 * Tracks pointer/keyboard/wheel/touch activity and wall-clock wake from tab sleep
 * so unattended office computers lock cleanly behind a password unlock modal.
 */
export function createIdleLockController(
  options: IdleLockControllerOptions
): IdleLockController {
  const timeoutMs = options.timeoutMs ?? DEFAULT_IDLE_LOCK_MS;
  const now = options.now ?? (() => Date.now());
  const win = options.win ?? (typeof window === "undefined" ? undefined : window);
  const doc = options.doc ?? (typeof document === "undefined" ? undefined : document);

  let running = false;
  let locked = false;
  let lastActivityAt = now();
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timerId !== undefined) {
      if (win && typeof win.clearTimeout === "function") {
        win.clearTimeout(timerId as unknown as number);
      } else {
        clearTimeout(timerId);
      }
      timerId = undefined;
    }
  };

  const triggerLock = (reason: IdleLockReason) => {
    if (locked) return;
    locked = true;
    clearTimer();
    options.onLock(reason);
  };

  const scheduleCheck = () => {
    clearTimer();
    if (!running || locked || timeoutMs <= 0) return;
    const elapsed = Math.max(0, now() - lastActivityAt);
    const remaining = timeoutMs - elapsed;
    if (remaining <= 0) {
      triggerLock("idle");
      return;
    }
    const scheduleFn =
      win && typeof win.setTimeout === "function"
        ? (fn: () => void, ms: number) => win.setTimeout(fn, ms)
        : (fn: () => void, ms: number) => setTimeout(fn, ms);
    timerId = scheduleFn(() => {
      timerId = undefined;
      if (!running || locked) return;
      if (now() - lastActivityAt >= timeoutMs) {
        triggerLock("idle");
      } else {
        scheduleCheck();
      }
    }, remaining) as ReturnType<typeof setTimeout>;
  };

  const handleActivity = () => {
    if (!running || locked) return;
    const current = now();
    if (current - lastActivityAt < ACTIVITY_THROTTLE_MS) {
      return;
    }
    lastActivityAt = current;
    options.onActivity?.(current);
    scheduleCheck();
  };

  const handleVisibilityChange = () => {
    if (!running || locked || timeoutMs <= 0) return;
    if (doc?.visibilityState === "visible") {
      if (now() - lastActivityAt >= timeoutMs) {
        triggerLock("idle");
      } else {
        scheduleCheck();
      }
    }
  };

  return {
    start() {
      if (running || timeoutMs <= 0) return;
      running = true;
      locked = false;
      lastActivityAt = now();
      if (win) {
        for (const eventName of ACTIVITY_EVENTS) {
          win.addEventListener(eventName, handleActivity, { passive: true });
        }
      }
      if (doc) {
        doc.addEventListener("visibilitychange", handleVisibilityChange);
      }
      scheduleCheck();
    },
    stop() {
      if (!running) return;
      running = false;
      clearTimer();
      if (win) {
        for (const eventName of ACTIVITY_EVENTS) {
          win.removeEventListener(eventName, handleActivity);
        }
      }
      if (doc) {
        doc.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    },
    recordActivity(timestampMs?: number) {
      if (!running || locked) return;
      const next = timestampMs ?? now();
      lastActivityAt = next;
      options.onActivity?.(next);
      scheduleCheck();
    },
    syncExternalActivity(timestampMs: number) {
      if (!running || locked || !Number.isFinite(timestampMs)) return;
      if (timestampMs > lastActivityAt) {
        lastActivityAt = timestampMs;
        scheduleCheck();
      }
    },
    lockNow() {
      triggerLock("manual");
    },
    unlock() {
      locked = false;
      lastActivityAt = now();
      if (running) {
        scheduleCheck();
      }
    },
    isLocked() {
      return locked;
    },
    isRunning() {
      return running;
    }
  };
}
