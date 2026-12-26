import { effectScope, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  mounted: [] as Array<() => unknown>,
  beforeUnmount: [] as Array<() => unknown>,
  createCanvasSignatureHandoff: vi.fn(),
  getCanvasSignatureCapabilities: vi.fn(),
  getCanvasSignatureHandoff: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  onMounted: (fn: () => unknown) => runtime.mounted.push(fn),
  onBeforeUnmount: (fn: () => unknown) => runtime.beforeUnmount.push(fn),
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("../api/core-flow-read.api", () => ({
  createCanvasSignatureHandoff: runtime.createCanvasSignatureHandoff,
  getCanvasSignatureCapabilities: runtime.getCanvasSignatureCapabilities,
  getCanvasSignatureHandoff: runtime.getCanvasSignatureHandoff
}));

import { encodeQrMatrix } from "../lib/qrcode-svg";
import JgSignatureHandoff from "./JgSignatureHandoff.vue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface HandoffBindings {
  qrCodeUrl: { value: string };
  handoffUrl: { value: string };
  message: { value: string };
  completed: { value: boolean };
  creatingHandoff: { value: boolean };
  createAuthorizedCanvasSignatureHandoff: () => Promise<void>;
  refresh: () => Promise<void>;
}

function setupHandoff() {
  const emit = vi.fn();
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      JgSignatureHandoff as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: typeof emit }) => HandoffBindings;
      }
    ).setup({}, { expose() {}, emit })
  );
  if (!bindings) throw new Error("Failed to setup JgSignatureHandoff");
  return { bindings, emit, scope };
}

describe("JgSignatureHandoff polling race regression", () => {
  let nextTimerId = 1;
  const activeTimers = new Map<number, () => void>();
  let clearIntervalSpy: ReturnType<typeof vi.fn>;
  let setIntervalSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    runtime.mounted.length = 0;
    runtime.beforeUnmount.length = 0;
    runtime.createCanvasSignatureHandoff.mockReset();
    runtime.getCanvasSignatureCapabilities.mockReset();
    runtime.getCanvasSignatureHandoff.mockReset();

    runtime.getCanvasSignatureCapabilities.mockResolvedValue({
      availableActions: ["create_canvas_signature_handoff"]
    });

    nextTimerId = 1;
    activeTimers.clear();
    clearIntervalSpy = vi.fn((id?: number) => {
      if (typeof id === "number") activeTimers.delete(id);
    });
    setIntervalSpy = vi.fn((fn: () => void) => {
      const id = nextTimerId++;
      activeTimers.set(id, fn);
      return id;
    });

    vi.stubGlobal("window", {
      location: { origin: "https://erp.example.com", hostname: "erp.example.com" },
      setInterval: setIntervalSpy,
      clearInterval: clearIntervalSpy
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores late completion and late error from a superseded QR token and never blocks or stops the new token's polling", async () => {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    runtime.createCanvasSignatureHandoff
      .mockResolvedValueOnce({ token: "token-A", expiresAt })
      .mockResolvedValueOnce({ token: "token-B", expiresAt });

    const pollA = deferred<{ completedAt: string | null }>();
    const pollB1 = deferred<{ completedAt: string | null }>();
    const pollB2 = deferred<{ completedAt: string | null }>();
    runtime.getCanvasSignatureHandoff
      .mockReturnValueOnce(pollA.promise)
      .mockReturnValueOnce(pollB1.promise)
      .mockReturnValueOnce(pollB2.promise);

    const { bindings, emit, scope } = setupHandoff();
    for (const hook of runtime.mounted) {
      await hook();
    }

    // Generate QR A and start an in-flight poll for token A
    await bindings.createAuthorizedCanvasSignatureHandoff();
    expect(activeTimers.size).toBe(2);
    const pollAPromise = bindings.refresh();
    expect(runtime.getCanvasSignatureHandoff).toHaveBeenCalledWith("token-A");

    // Regenerate QR B while poll A is STILL in flight
    await bindings.createAuthorizedCanvasSignatureHandoff();
    expect(bindings.handoffUrl.value).toContain("handoff=token-B");
    expect(activeTimers.size).toBe(2);
    const timersForB = Array.from(activeTimers.keys());

    // Token B's first poll MUST NOT be blocked by token A's still-in-flight poll
    const pollB1Promise = bindings.refresh();
    expect(runtime.getCanvasSignatureHandoff).toHaveBeenCalledTimes(2);
    expect(runtime.getCanvasSignatureHandoff).toHaveBeenLastCalledWith("token-B");

    // Late completion from token A settles while token B's poll is in flight
    pollA.resolve({ completedAt: "2026-12-25T08:00:00.000Z" });
    await pollAPromise;
    await nextTick();

    expect(bindings.completed.value).toBe(false);
    expect(bindings.message.value).toBe("");
    expect(emit).not.toHaveBeenCalled();
    // Token B's timers must still be running
    expect(Array.from(activeTimers.keys())).toEqual(timersForB);

    // Token A's finally MUST NOT have cleared token B's in-flight lock
    await bindings.refresh();
    expect(runtime.getCanvasSignatureHandoff).toHaveBeenCalledTimes(2);

    // Token B's first poll finishes (not yet completed), releasing lock cleanly
    pollB1.resolve({ completedAt: null });
    await pollB1Promise;

    // Next poll for token B succeeds and completes
    const pollB2Promise = bindings.refresh();
    expect(runtime.getCanvasSignatureHandoff).toHaveBeenCalledTimes(3);
    pollB2.resolve({ completedAt: "2026-12-25T08:01:00.000Z" });
    await pollB2Promise;

    expect(bindings.completed.value).toBe(true);
    expect(emit).toHaveBeenCalledWith("completed");
    expect(activeTimers.size).toBe(0);

    scope.stop();
  });

  it("ignores late rejection from a superseded QR token without overwriting error message or stopping new timers", async () => {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    runtime.createCanvasSignatureHandoff
      .mockResolvedValueOnce({ token: "token-A", expiresAt })
      .mockResolvedValueOnce({ token: "token-B", expiresAt });

    const pollA = deferred<{ completedAt: string | null }>();
    runtime.getCanvasSignatureHandoff.mockReturnValueOnce(pollA.promise);

    const { bindings, scope } = setupHandoff();
    for (const hook of runtime.mounted) {
      await hook();
    }

    await bindings.createAuthorizedCanvasSignatureHandoff();
    const pollAPromise = bindings.refresh();

    await bindings.createAuthorizedCanvasSignatureHandoff();
    const timersForB = Array.from(activeTimers.keys());
    expect(timersForB).toHaveLength(2);

    pollA.reject(new Error("旧二维码已失效"));
    await pollAPromise;
    await nextTick();

    expect(bindings.message.value).toBe("");
    expect(Array.from(activeTimers.keys())).toEqual(timersForB);

    scope.stop();
  });

  it("does not emit completed or leak timers when unmounted during an in-flight poll or QR creation", async () => {
    const createReq = deferred<{ token: string; expiresAt: string }>();
    runtime.createCanvasSignatureHandoff.mockReturnValueOnce(createReq.promise);

    const { bindings, emit, scope } = setupHandoff();
    for (const hook of runtime.mounted) {
      await hook();
    }

    const createPromise = bindings.createAuthorizedCanvasSignatureHandoff();
    for (const hook of runtime.beforeUnmount) {
      hook();
    }

    createReq.resolve({
      token: "token-after-unmount",
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString()
    });
    await createPromise;

    expect(activeTimers.size).toBe(0);
    expect(bindings.qrCodeUrl.value).toBe("");
    expect(emit).not.toHaveBeenCalled();

    scope.stop();
  });

  it("renders a scannable SVG QR data URL with ISO 4-module quiet zone and without crispEdges", async () => {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    runtime.createCanvasSignatureHandoff.mockResolvedValueOnce({
      token: "opaque-token-0123456789abcdef0123456789abc",
      expiresAt
    });

    const { bindings, scope } = setupHandoff();
    for (const hook of runtime.mounted) {
      await hook();
    }

    await bindings.createAuthorizedCanvasSignatureHandoff();

    const prefix = "data:image/svg+xml;charset=utf-8,";
    expect(bindings.qrCodeUrl.value.startsWith(prefix)).toBe(true);
    const svg = decodeURIComponent(bindings.qrCodeUrl.value.slice(prefix.length));
    const expectedViewBox = encodeQrMatrix(bindings.handoffUrl.value).size + 4 * 2;
    expect(svg).toContain(`viewBox="0 0 ${expectedViewBox} ${expectedViewBox}"`);
    expect(svg).not.toContain("crispEdges");

    scope.stop();
  });
});
