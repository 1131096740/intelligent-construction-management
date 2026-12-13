import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createIdleLockController,
  DEFAULT_IDLE_LOCK_MS,
  resolveConfiguredIdleLockMs
} from "./idle-lock";

function createFakeTargets() {
  const winListeners = new Map<string, Set<EventListener>>();
  const docListeners = new Map<string, Set<EventListener>>();
  let visibilityState: DocumentVisibilityState = "visible";

  const win = {
    addEventListener: vi.fn((name: string, fn: EventListener) => {
      const set = winListeners.get(name) ?? new Set();
      set.add(fn);
      winListeners.set(name, set);
    }),
    removeEventListener: vi.fn((name: string, fn: EventListener) => {
      winListeners.get(name)?.delete(fn);
    }),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>)
  };

  const doc = {
    get visibilityState() {
      return visibilityState;
    },
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
    },
    addEventListener: vi.fn((name: string, fn: EventListener) => {
      const set = docListeners.get(name) ?? new Set();
      set.add(fn);
      docListeners.set(name, set);
    }),
    removeEventListener: vi.fn((name: string, fn: EventListener) => {
      docListeners.get(name)?.delete(fn);
    })
  };

  return {
    win,
    doc,
    winListeners,
    docListeners,
    emitWin(name: string) {
      for (const fn of winListeners.get(name) ?? []) fn({} as Event);
    },
    emitDoc(name: string) {
      for (const fn of docListeners.get(name) ?? []) fn({} as Event);
    }
  };
}

describe("idle-lock controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses configured idle lock minutes with 30-minute default and disable support", () => {
    expect(resolveConfiguredIdleLockMs(undefined)).toBe(DEFAULT_IDLE_LOCK_MS);
    expect(resolveConfiguredIdleLockMs("15")).toBe(15 * 60 * 1000);
    expect(resolveConfiguredIdleLockMs("0")).toBe(0);
    expect(resolveConfiguredIdleLockMs("-5")).toBe(0);
    expect(resolveConfiguredIdleLockMs("0.1")).toBe(60 * 1000);
  });

  it("locks after inactivity timeout, resets on user activity, and unlocks cleanly", () => {
    const targets = createFakeTargets();
    const onLock = vi.fn();
    let clock = 1_000_000;
    const controller = createIdleLockController({
      timeoutMs: 120_000,
      onLock,
      now: () => clock,
      win: targets.win as unknown as Window,
      doc: targets.doc as unknown as Document
    });

    controller.start();
    expect(controller.isRunning()).toBe(true);

    clock += 90_000;
    vi.advanceTimersByTime(90_000);
    expect(onLock).not.toHaveBeenCalled();

    // User presses a key -> resets idle window
    targets.emitWin("keydown");
    clock += 90_000;
    vi.advanceTimersByTime(90_000);
    expect(onLock).not.toHaveBeenCalled();

    // Remaining 30s passes -> locks once
    clock += 30_000;
    vi.advanceTimersByTime(30_000);
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(controller.isLocked()).toBe(true);

    // Unlock restarts timer cleanly
    controller.unlock();
    expect(controller.isLocked()).toBe(false);

    clock += 120_000;
    vi.advanceTimersByTime(120_000);
    expect(onLock).toHaveBeenCalledTimes(2);

    controller.stop();
  });

  it("locks immediately on tab visibility return after laptop sleep exceeds timeout", () => {
    const targets = createFakeTargets();
    const onLock = vi.fn();
    let clock = 5_000_000;
    const controller = createIdleLockController({
      timeoutMs: 30 * 60 * 1000,
      onLock,
      now: () => clock,
      win: targets.win as unknown as Window,
      doc: targets.doc as unknown as Document
    });

    controller.start();
    targets.doc.setVisibility("hidden");
    // Laptop slept for 45 minutes while JS timers were frozen
    clock += 45 * 60 * 1000;
    targets.doc.setVisibility("visible");
    targets.emitDoc("visibilitychange");

    expect(onLock).toHaveBeenCalledTimes(1);
    expect(controller.isLocked()).toBe(true);

    controller.stop();
  });

  it("removes all listeners and timers cleanly on stop() with zero leaks", () => {
    const targets = createFakeTargets();
    const onLock = vi.fn();
    const controller = createIdleLockController({
      timeoutMs: 60_000,
      onLock,
      win: targets.win as unknown as Window,
      doc: targets.doc as unknown as Document
    });

    controller.start();
    controller.stop();
    expect(controller.isRunning()).toBe(false);

    for (const set of targets.winListeners.values()) {
      expect(set.size).toBe(0);
    }
    for (const set of targets.docListeners.values()) {
      expect(set.size).toBe(0);
    }

    vi.advanceTimersByTime(120_000);
    expect(onLock).not.toHaveBeenCalled();
  });

  it("reports distinct 'idle' vs 'manual' reasons and extends timeout on syncExternalActivity", () => {
    const targets = createFakeTargets();
    const onLock = vi.fn();
    let clock = 2_000_000;
    const controller = createIdleLockController({
      timeoutMs: 60_000,
      onLock,
      now: () => clock,
      win: targets.win as unknown as Window,
      doc: targets.doc as unknown as Document
    });

    controller.start();
    clock += 45_000;
    vi.advanceTimersByTime(45_000);
    expect(onLock).not.toHaveBeenCalled();

    // Another tab reported activity at current clock -> extends deadline by another 60s
    controller.syncExternalActivity(clock);
    clock += 30_000;
    vi.advanceTimersByTime(30_000);
    expect(onLock).not.toHaveBeenCalled();

    clock += 30_000;
    vi.advanceTimersByTime(30_000);
    expect(onLock).toHaveBeenCalledWith("idle");

    controller.unlock();
    controller.lockNow();
    expect(onLock).toHaveBeenLastCalledWith("manual");

    controller.stop();
  });
});
