import { describe, expect, it, vi } from "vitest";
import {
  createUnhandledRejectionHandler,
  isAbortLikeRejection,
  UNHANDLED_REJECTION_FALLBACK_MESSAGE
} from "./unhandled-rejection";

describe("unhandled-rejection guard", () => {
  it("ignores abort/canceled rejections silently", () => {
    expect(isAbortLikeRejection({ name: "AbortError" })).toBe(true);
    expect(isAbortLikeRejection({ code: "ERR_CANCELED" })).toBe(true);
    expect(isAbortLikeRejection(new Error("boom"))).toBe(false);

    const notifyError = vi.fn();
    const logError = vi.fn();
    const handler = createUnhandledRejectionHandler({ notifyError, logError });

    handler({ reason: { name: "AbortError" }, preventDefault: vi.fn() } as unknown as PromiseRejectionEvent);
    handler({ reason: { code: "ERR_CANCELED" }, preventDefault: vi.fn() } as unknown as PromiseRejectionEvent);
    expect(notifyError).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it("reloads once for stale chunk errors and prevents default without spamming toast", () => {
    const notifyError = vi.fn();
    const tryChunkReload = vi.fn(() => true);
    const preventDefault = vi.fn();
    const handler = createUnhandledRejectionHandler({
      isStaleChunk: () => true,
      tryChunkReload,
      notifyError
    });

    handler({
      reason: new TypeError("Failed to fetch dynamically imported module"),
      preventDefault
    } as unknown as PromiseRejectionEvent);

    expect(tryChunkReload).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("logs error and throttles friendly Chinese fallback toast across burst rejections", () => {
    let clock = 10_000;
    const notifyError = vi.fn();
    const logError = vi.fn();
    const formatError = vi.fn((_err: unknown, fallback: string) => fallback);
    const handler = createUnhandledRejectionHandler({
      isStaleChunk: () => false,
      formatError,
      notifyError,
      logError,
      now: () => clock,
      cooldownMs: 3_000
    });

    handler({ reason: new Error("secret sql error"), preventDefault: vi.fn() } as unknown as PromiseRejectionEvent);
    clock += 500;
    handler({ reason: new Error("burst error 2"), preventDefault: vi.fn() } as unknown as PromiseRejectionEvent);
    clock += 3_100;
    handler({ reason: new Error("later error 3"), preventDefault: vi.fn() } as unknown as PromiseRejectionEvent);

    expect(logError).toHaveBeenCalledTimes(3);
    expect(notifyError).toHaveBeenCalledTimes(2);
    expect(notifyError).toHaveBeenCalledWith(UNHANDLED_REJECTION_FALLBACK_MESSAGE);
  });
});
