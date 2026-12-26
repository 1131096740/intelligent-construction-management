import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDebouncedRecoverySaver,
  isLocalBusinessFormConflictError,
  LocalBusinessFormConflictError,
  localBusinessForm
} from "./local-business-form";
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() { return map.size; }
  } satisfies Storage;
}
describe("local business form recovery", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("rechecks the draft after waiting for another tab to finish submitting", async () => {
    let queue: Promise<unknown> = Promise.resolve();
    vi.stubGlobal("navigator", { locks: { request: (_key: string, task: () => Promise<unknown>) => {
      const result = queue.then(task); queue = result.catch(() => undefined); return result;
    } } });
    const storage = memoryStorage();
    const a = localBusinessForm(storage, "owner", "form");
    a.restore(); a.save({ reason: "本次申请" });
    const b = localBusinessForm(storage, "owner", "form"); b.restore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const submitting = a.submit(async () => {
      a.save({ reason: "本次申请", uncertain: true });
      await gate;
      a.complete({ reason: "本次申请" });
    });
    const attachmentMutation = vi.fn(async () => undefined);
    const queued = b.submit(attachmentMutation);
    const rejection = expect(queued).rejects.toThrow("另一页面");
    release();
    await submitting; await rejection;
    expect(attachmentMutation).not.toHaveBeenCalled();
    expect(localBusinessForm(storage, "owner", "form").restore()).toBeUndefined();
  });
  it("falls back safely without navigator.locks while preserving serialization and CAS conflict detection", async () => {
    vi.stubGlobal("navigator", {});
    const storage = memoryStorage();
    const a = localBusinessForm<{ reason: string; uncertain?: boolean }>(storage, "owner", "form");
    a.restore();
    a.save({ reason: "仍在本机" });
    const b = localBusinessForm<{ reason: string; uncertain?: boolean }>(storage, "owner", "form");
    b.restore();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const submitting = a.submit(async () => {
      a.save({ reason: "仍在本机", uncertain: true });
      await gate;
      a.complete({ reason: "仍在本机" });
      return "submitted";
    });
    const staleTabSubmit = vi.fn(async () => "should-not-run");
    const queued = b.submit(staleTabSubmit);
    const conflictAssertion = expect(queued).rejects.toThrow(LocalBusinessFormConflictError);

    release();
    await expect(submitting).resolves.toBe("submitted");
    await conflictAssertion;
    expect(staleTabSubmit).not.toHaveBeenCalled();
    expect(localBusinessForm(storage, "owner", "form").restore()).toBeUndefined();
    // Fallback lock lease is cleaned up, leaving only the completed tombstone entry.
    expect(storage.length).toBe(1);
  });
  it("recovers project and request identity on refresh, isolated by account and form", () => {
    const storage = memoryStorage();
    const saved = { projectId: "project-a", requestKey: "same-operation", reason: "待保存", uncertain: true };
    const original = localBusinessForm(storage, "owner-a", "procurement");
    original.restore(); original.save(saved);
    expect(localBusinessForm(storage, "owner-a", "procurement").restore()).toEqual(saved);
    expect(localBusinessForm(storage, "owner-b", "procurement").restore()).toBeUndefined();
    expect(localBusinessForm(storage, "owner-a", "expense").restore()).toBeUndefined();
  });
  it("rejects a stale tab overwrite and retains the newer saved content", () => {
    const storage = memoryStorage();
    const a = localBusinessForm(storage, "owner", "form");
    const b = localBusinessForm(storage, "owner", "form");
    a.restore(); b.restore();
    a.save({ reason: "先保存的内容" });
    expect(() => b.save({ reason: "旧页面内容" })).toThrow(LocalBusinessFormConflictError);
    expect(localBusinessForm(storage, "owner", "form").restore()).toEqual({ reason: "先保存的内容" });
  });
  it("syncs revision with a completed tombstone and supports explicit takeover after a two-tab conflict", async () => {
    vi.stubGlobal("navigator", {
      locks: { request: (_key: string, task: () => Promise<unknown>) => task() }
    });
    const storage = memoryStorage();
    const first = localBusinessForm<{ reason: string }>(storage, "owner", "expense-create");
    first.restore();
    first.save({ reason: "第一单" });
    first.complete({ reason: "第一单" });

    // Contextual launch syncs revision against tombstone without restoring payload
    const contextual = localBusinessForm<{ reason: string }>(storage, "owner", "expense-create");
    expect(contextual.syncRevision()).toBeTruthy();
    expect(() => contextual.save({ reason: "带参发起新单" })).not.toThrow();

    // True two-tab conflict throws recognizable LocalBusinessFormConflictError
    const tabA = localBusinessForm<{ reason: string }>(storage, "owner", "expense-create");
    const tabB = localBusinessForm<{ reason: string }>(storage, "owner", "expense-create");
    tabA.restore();
    tabB.restore();
    tabA.save({ reason: "A标签页更新" });

    let caughtSave: unknown;
    try {
      tabB.save({ reason: "B标签页内容" });
    } catch (err) {
      caughtSave = err;
    }
    expect(isLocalBusinessFormConflictError(caughtSave)).toBe(true);

    let caughtSubmit: unknown;
    try {
      await tabB.submit(async () => "ok");
    } catch (err) {
      caughtSubmit = err;
    }
    expect(isLocalBusinessFormConflictError(caughtSubmit)).toBe(true);

    // Explicit takeover adopts latest revision and allows saving & submitting
    tabB.takeover({ reason: "B标签页确认接管" });
    await expect(tabB.submit(async () => "submitted")).resolves.toBe("submitted");
    expect(localBusinessForm<{ reason: string }>(storage, "owner", "expense-create").restore()).toEqual({
      reason: "B标签页确认接管"
    });
  });
  it("does not replay confirmed business submissions, persist credentials, or retain draft payload after complete()", () => {
    const storage = memoryStorage();
    const local = localBusinessForm(storage, "owner", "form");
    local.restore();
    local.save({ reason: "保留正文", password: "never-persist", accessToken: "never-persist" });
    const restored = localBusinessForm<Record<string, string>>(storage, "owner", "form").restore();
    expect(restored?.reason).toBe("保留正文");
    expect(JSON.stringify(restored)).not.toContain("never-persist");
    local.complete({ reason: "敏感草稿正文不应留在本地", amountYuan: "99999.00" });
    expect(localBusinessForm(storage, "owner", "form").restore()).toBeUndefined();
    expect(storage.length).toBe(1);
    const rawTombstone = storage.getItem("jg:business-form:v1:owner:form")!;
    expect(rawTombstone).not.toContain("敏感草稿正文不应留在本地");
    expect(rawTombstone).not.toContain("99999.00");
    expect(JSON.parse(rawTombstone)).toMatchObject({ owner: "owner", completed: true });
    expect(JSON.parse(rawTombstone).value).toBeUndefined();
  });
  it("preserves uncertain=true recovery saved before ambiguous submission while scrubbing draft body once completed", () => {
    const storage = memoryStorage();
    const spot = localBusinessForm<{ form: { reason: string; amount: string }; id: string; uncertain: boolean }>(
      storage,
      "owner",
      "spot-procurement-create"
    );
    spot.restore();
    spot.save({ form: { reason: "紧急材料", amount: "18800" }, id: "draft-1", uncertain: true });

    const reloaded = localBusinessForm<{ form: { reason: string; amount: string }; id: string; uncertain: boolean }>(
      storage,
      "owner",
      "spot-procurement-create"
    );
    expect(reloaded.restore()).toEqual({
      form: { reason: "紧急材料", amount: "18800" },
      id: "draft-1",
      uncertain: true
    });

    reloaded.complete({ form: { reason: "紧急材料", amount: "18800" }, id: "draft-1", uncertain: false });
    expect(localBusinessForm(storage, "owner", "spot-procurement-create").restore()).toBeUndefined();
    const raw = storage.getItem("jg:business-form:v1:owner:spot-procurement-create")!;
    expect(raw).not.toContain("紧急材料");
    expect(raw).not.toContain("18800");
  });
  it("does not claim success when browser storage rejects a write", () => {
    const storage = memoryStorage();
    const local = localBusinessForm(storage, "owner", "form");
    local.restore();
    local.save({ reason: "原内容" });
    storage.setItem = () => { throw new Error("quota"); };
    expect(() => local.save({ reason: "新内容" })).toThrow("quota");
    expect(localBusinessForm(storage, "owner", "form").restore()).toEqual({ reason: "原内容" });
  });
  it("debounces rapid edits and flushes synchronously on demand or unload", () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn(() => true);
      const saver = createDebouncedRecoverySaver(save, 350);

      saver.schedule();
      vi.advanceTimersByTime(100);
      saver.schedule();
      vi.advanceTimersByTime(100);
      saver.schedule();
      expect(save).not.toHaveBeenCalled();
      expect(saver.hasPending()).toBe(true);

      // Flush pending writes synchronously (e.g. beforeunload / pagehide)
      expect(saver.flush()).toBe(true);
      expect(save).toHaveBeenCalledTimes(1);
      expect(saver.hasPending()).toBe(false);

      // Advancing timers afterwards does not double-save
      vi.advanceTimersByTime(500);
      expect(save).toHaveBeenCalledTimes(1);

      // Normal debounce fires once after 350ms
      saver.schedule();
      vi.advanceTimersByTime(350);
      expect(save).toHaveBeenCalledTimes(2);

      // Cancel drops pending timer without saving
      saver.schedule();
      saver.cancel();
      vi.advanceTimersByTime(500);
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
