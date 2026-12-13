import { afterEach, describe, expect, it, vi } from "vitest";
import { createDebouncedRecoverySaver, localBusinessForm } from "./local-business-form";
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
  it("does not call a business API when cross-tab locking is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    const local = localBusinessForm(memoryStorage(), "owner", "form");
    local.restore(); local.save({ reason: "仍在本机" });
    const submit = vi.fn(async () => undefined);
    await expect(local.submit(submit)).rejects.toThrow("浏览器暂不支持");
    expect(submit).not.toHaveBeenCalled();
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
    expect(() => b.save({ reason: "旧页面内容" })).toThrow("另一页面");
    expect(localBusinessForm(storage, "owner", "form").restore()).toEqual({ reason: "先保存的内容" });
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
