import {
  CONTRACT_DOCUMENT_JOBS_CHANNEL,
  DUTY_NOTIFICATION_OUTBOX_CHANNEL,
  emitLocalWorkerWake,
  isBackgroundWorkersEnabled,
  ManagedBackgroundLoop,
  onLocalWorkerWake,
  shouldRunBackgroundWorkers
} from "./background-worker-runtime";
import { isValidPgChannelName, parsePgConnectionUrl } from "./pg-notify-listener";

describe("background-worker-runtime", () => {
  describe("BACKGROUND_WORKERS_ENABLED gate", () => {
    it("defaults to enabled when unset or empty and disables cleanly for false/0/no/off", () => {
      expect(isBackgroundWorkersEnabled({})).toBe(true);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "" })).toBe(true);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "   " })).toBe(true);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "true" })).toBe(true);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "1" })).toBe(true);

      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "false" })).toBe(false);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "FALSE" })).toBe(false);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: " 0 " })).toBe(false);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "no" })).toBe(false);
      expect(isBackgroundWorkersEnabled({ BACKGROUND_WORKERS_ENABLED: "off" })).toBe(false);
    });

    it("gates periodic workers off under NODE_ENV=test, SKIP_DATABASE_CONNECT=true, or BACKGROUND_WORKERS_ENABLED=false", () => {
      expect(shouldRunBackgroundWorkers({ NODE_ENV: "production" })).toBe(true);
      expect(shouldRunBackgroundWorkers({ NODE_ENV: "development" })).toBe(true);
      expect(shouldRunBackgroundWorkers({ NODE_ENV: "test" })).toBe(false);
      expect(
        shouldRunBackgroundWorkers({ NODE_ENV: "production", SKIP_DATABASE_CONNECT: "true" })
      ).toBe(false);
      expect(
        shouldRunBackgroundWorkers({ NODE_ENV: "production", BACKGROUND_WORKERS_ENABLED: "false" })
      ).toBe(false);
    });
  });

  describe("ManagedBackgroundLoop", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    it("applies startup jitter, exponential idle backoff up to cap, unref(), and immediate wake() reset", async () => {
      const unref = jest.fn();
      const realSetTimeout = global.setTimeout;
      const setTimeoutSpy = jest.spyOn(global, "setTimeout").mockImplementation(((
        callback: (...args: unknown[]) => void,
        ms?: number
      ) => {
        const handle = realSetTimeout(callback, ms);
        return Object.assign(handle, { unref });
      }) as unknown as typeof setTimeout);

      const tick = jest.fn().mockResolvedValue(false);
      const loop = new ManagedBackgroundLoop({
        name: "test-backoff",
        tick,
        baseIntervalMs: 1_000,
        maxIdleIntervalMs: 4_000,
        backoffFactor: 2,
        initialDelayMs: 100,
        startupJitterMs: 500,
        random: () => 0.5
      });

      try {
        loop.start();
        // initialDelay(100) + floor(0.5 * 500 = 250) = 350ms
        await jest.advanceTimersByTimeAsync(349);
        expect(tick).toHaveBeenCalledTimes(0);

        await jest.advanceTimersByTimeAsync(1);
        expect(tick).toHaveBeenCalledTimes(1);
        expect(unref).toHaveBeenCalled();

        // 1st idle -> waits 1000ms
        await jest.advanceTimersByTimeAsync(999);
        expect(tick).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(tick).toHaveBeenCalledTimes(2);

        // 2nd idle -> waits 2000ms
        await jest.advanceTimersByTimeAsync(1_999);
        expect(tick).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(1);
        expect(tick).toHaveBeenCalledTimes(3);

        // 3rd idle -> waits 4000ms (cap)
        await jest.advanceTimersByTimeAsync(3_999);
        expect(tick).toHaveBeenCalledTimes(3);
        await jest.advanceTimersByTimeAsync(1);
        expect(tick).toHaveBeenCalledTimes(4);

        // 4th idle -> stays capped at 4000ms, wake() immediately interrupts and resets backoff
        await jest.advanceTimersByTimeAsync(500);
        expect(tick).toHaveBeenCalledTimes(4);
        loop.wake();
        await jest.advanceTimersByTimeAsync(0);
        expect(tick).toHaveBeenCalledTimes(5);

        // Backoff was reset -> next idle wait is back to baseIntervalMs (1000ms)
        await jest.advanceTimersByTimeAsync(1_000);
        expect(tick).toHaveBeenCalledTimes(6);

        await loop.stop();
        await jest.advanceTimersByTimeAsync(10_000);
        expect(tick).toHaveBeenCalledTimes(6);
      } finally {
        await loop.stop();
        setTimeoutSpy.mockRestore();
      }
    });

    it("enforces single-flight non-overlapping execution and coalesces wakes arriving mid-tick", async () => {
      let active = 0;
      let maxConcurrent = 0;
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        // resolved inside tick #1
        void resolve;
      });
      void firstStarted;

      let callCount = 0;
      const tick = jest.fn(async () => {
        callCount += 1;
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        if (callCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        active -= 1;
        return false;
      });

      const loop = new ManagedBackgroundLoop({
        name: "single-flight-test",
        tick,
        baseIntervalMs: 60_000
      });

      loop.start();
      await jest.advanceTimersByTimeAsync(0);
      expect(tick).toHaveBeenCalledTimes(1);
      expect(loop.isExecuting()).toBe(true);

      // Multiple wakes while tick #1 is in-flight must NOT overlap and coalesce into 1 follow-up run
      loop.wake();
      loop.wake();
      loop.wake();
      await jest.advanceTimersByTimeAsync(100);
      expect(tick).toHaveBeenCalledTimes(1);

      releaseFirst();
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(0);
      expect(tick).toHaveBeenCalledTimes(2);
      expect(maxConcurrent).toBe(1);

      await loop.stop();
    });

    it("stop() awaits an in-flight tick cleanly without scheduling any further ticks", async () => {
      let finishTick!: () => void;
      const tick = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishTick = () => resolve(true);
          })
      );
      const loop = new ManagedBackgroundLoop({
        name: "stop-await-test",
        tick,
        baseIntervalMs: 1_000,
        activeIntervalMs: 0
      });

      loop.start();
      await jest.advanceTimersByTimeAsync(0);
      expect(tick).toHaveBeenCalledTimes(1);

      let stopped = false;
      const stopPromise = loop.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);

      finishTick();
      await stopPromise;
      expect(stopped).toBe(true);

      await jest.advanceTimersByTimeAsync(5_000);
      expect(tick).toHaveBeenCalledTimes(1);
    });
  });

  describe("local wakeup bus and PG connection parser", () => {
    it("delivers local wakeup events and cleanly unsubscribes", () => {
      const received: string[] = [];
      const off = onLocalWorkerWake(CONTRACT_DOCUMENT_JOBS_CHANNEL, (payload) => {
        received.push(payload);
      });
      emitLocalWorkerWake(CONTRACT_DOCUMENT_JOBS_CHANNEL, "job-1");
      emitLocalWorkerWake(DUTY_NOTIFICATION_OUTBOX_CHANNEL, "other");
      off();
      emitLocalWorkerWake(CONTRACT_DOCUMENT_JOBS_CHANNEL, "job-2");
      expect(received).toEqual(["job-1"]);
    });

    it("parses valid PostgreSQL URLs and rejects invalid channel names", () => {
      expect(
        parsePgConnectionUrl(
          "postgresql://runtime_user:p%40ss%3A1@127.0.0.1:5433/jiangkong?sslmode=disable&connection_limit=12"
        )
      ).toEqual({
        host: "127.0.0.1",
        port: 5433,
        user: "runtime_user",
        password: "p@ss:1",
        database: "jiangkong",
        sslmode: "disable"
      });
      expect(parsePgConnectionUrl("http://127.0.0.1:5432/db")).toBeNull();
      expect(parsePgConnectionUrl("")).toBeNull();

      expect(isValidPgChannelName(CONTRACT_DOCUMENT_JOBS_CHANNEL)).toBe(true);
      expect(isValidPgChannelName(DUTY_NOTIFICATION_OUTBOX_CHANNEL)).toBe(true);
      expect(isValidPgChannelName("bad; DROP TABLE users;")).toBe(false);
      expect(isValidPgChannelName("1invalid")).toBe(false);
    });
  });
});
