/* eslint-disable vue/one-component-per-file */
import { createRenderer, defineComponent, h, nextTick, reactive, ref } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UserFormDraftConflictError,
  type UserFormDraftDetail
} from "../api/user-form-draft.api";
import {
  stripSensitiveDraftFields,
  useServerFormDraft,
  type UseServerFormDraftOptions,
  type UseServerFormDraftReturn
} from "./useServerFormDraft";

vi.mock("../api/user-form-draft.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/user-form-draft.api")>();
  return {
    ...actual,
    listUserFormDrafts: vi.fn(),
    createUserFormDraft: vi.fn(),
    updateUserFormDraft: vi.fn(),
    fetchUserFormDraft: vi.fn(),
    deleteUserFormDraft: vi.fn()
  };
});

import {
  createUserFormDraft,
  deleteUserFormDraft,
  fetchUserFormDraft,
  listUserFormDrafts,
  updateUserFormDraft
} from "../api/user-form-draft.api";

const mockList = vi.mocked(listUserFormDrafts);
const mockCreate = vi.mocked(createUserFormDraft);
const mockUpdate = vi.mocked(updateUserFormDraft);
const mockFetch = vi.mocked(fetchUserFormDraft);
const mockDelete = vi.mocked(deleteUserFormDraft);

class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>();
  name: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;

  constructor(name: string) {
    this.name = name;
    const set = FakeBroadcastChannel.channels.get(name) ?? new Set();
    set.add(this);
    FakeBroadcastChannel.channels.set(name, set);
  }

  postMessage(data: unknown) {
    if (this.closed) return;
    const peers = FakeBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === this || peer.closed) continue;
      peer.onmessage?.({ data } as MessageEvent);
    }
  }

  close() {
    this.closed = true;
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }

  static reset() {
    FakeBroadcastChannel.channels.clear();
  }
}

function createNoopRenderer() {
  return createRenderer<Record<string, unknown>, Record<string, unknown>>({
    patchProp() {},
    insert() {},
    remove() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null
  });
}

function makeDraft(overrides: Partial<UserFormDraftDetail> = {}): UserFormDraftDetail {
  return {
    id: "draft-1",
    formKey: "fund_cash_return",
    schemaVersion: 1,
    revision: 1,
    title: "项目甲 · 现金回流",
    amountText: "¥1,000.00",
    projectId: "proj-1",
    scopeKey: "acct-1",
    attachmentCount: 0,
    createdAt: "2026-12-11T09:00:00.000Z",
    updatedAt: "2026-12-11T09:00:00.000Z",
    payload: { amount: "1000", remark: "初始" },
    attachments: [],
    ...overrides
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
  await nextTick();
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

async function mountWithRouter(
  initialPath: string,
  createOptions: (form: {
    amount: string;
    remark: string;
    confirmationPassword: string;
    fileIds: string[];
  }) => Partial<UseServerFormDraftOptions> = () => ({})
) {
  const form = reactive({
    amount: "",
    remark: "",
    confirmationPassword: "",
    fileIds: [] as string[]
  });
  const applyDraftSpy = vi.fn((draft: UserFormDraftDetail) => {
    form.amount = String(draft.payload.amount ?? "");
    form.remark = String(draft.payload.remark ?? "");
    form.fileIds = draft.attachments.map((item) => item.fileId);
  });

  let api!: UseServerFormDraftReturn;

  const FormPage = defineComponent({
    setup() {
      const overrides = createOptions(form);
      api = useServerFormDraft({
        formKey: "fund_cash_return",
        schemaVersion: 1,
        getSnapshot: () => ({
          title: form.remark ? `项目甲 · ${form.remark}` : "项目甲 · 现金回流",
          amountText: form.amount ? `¥${form.amount}` : null,
          projectId: "proj-1",
          scopeKey: "acct-1",
          payload: {
            amount: form.amount,
            remark: form.remark,
            confirmationPassword: form.confirmationPassword
          },
          attachments: form.fileIds.map((fileId) => ({ slotKey: "evidence", fileId }))
        }),
        applyDraft: applyDraftSpy,
        ...overrides
      });
      return () => h("div");
    }
  });

  const OtherPage = defineComponent({
    setup() {
      return () => h("span");
    }
  });

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/form", component: FormPage },
      { path: "/other", component: OtherPage }
    ]
  });

  await router.push(initialPath);
  await router.isReady();

  const Root = defineComponent({
    setup() {
      return () => h(RouterView);
    }
  });

  const renderer = createNoopRenderer();
  const app = renderer.createApp(Root);
  app.use(router);
  app.mount({});
  await flushMicrotasks();

  return {
    form,
    get api() {
      return api;
    },
    router,
    applyDraftSpy,
    unmount: () => app.unmount()
  };
}

describe("useServerFormDraft", () => {
  const cleanup: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    FakeBroadcastChannel.reset();
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    mockList.mockReset();
    mockList.mockResolvedValue({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    mockCreate.mockReset();
    mockUpdate.mockReset();
    mockFetch.mockReset();
    mockDelete.mockReset();
  });

  afterEach(() => {
    while (cleanup.length) {
      cleanup.pop()?.();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("never auto-creates a draft on a blank form even after edits and 30s elapsed", async () => {
    const mounted = await mountWithRouter("/form?accountId=acct-1");
    cleanup.push(mounted.unmount);

    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.status.value).toBe("idle");
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);

    mounted.form.amount = "8800";
    await flushMicrotasks();
    expect(mounted.api.hasUnsavedChanges.value).toBe(true);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mounted.api.draftId.value).toBeNull();
  });

  it("creates draft on explicit save, strips passwords, preserves route query, and enables 30s debounced autosave", async () => {
    mockCreate.mockResolvedValueOnce(
      makeDraft({ id: "draft-100", revision: 1, payload: { amount: "5000", remark: "第一笔" } })
    );
    mockUpdate.mockResolvedValueOnce(
      makeDraft({ id: "draft-100", revision: 2, payload: { amount: "6500", remark: "第一笔" } })
    );

    const mounted = await mountWithRouter("/form?accountId=acct-1&source=ledger");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "5000";
    mounted.form.remark = "第一笔";
    mounted.form.confirmationPassword = "TopSecretPassword123!";
    await flushMicrotasks();

    const created = await mounted.api.saveDraft();
    await flushMicrotasks();

    expect(created?.id).toBe("draft-100");
    expect(mounted.api.draftId.value).toBe("draft-100");
    expect(mounted.api.revision.value).toBe(1);
    expect(mounted.api.status.value).toBe("saved");
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        formKey: "fund_cash_return",
        payload: { amount: "5000", remark: "第一笔" }
      })
    );
    // Preserves other route query parameters while appending draftId
    expect(mounted.router.currentRoute.value.query).toEqual({
      accountId: "acct-1",
      source: "ledger",
      draftId: "draft-100"
    });

    // Typing only confirmationPassword must NOT mark dirty or trigger autosave
    mounted.form.confirmationPassword = "AnotherSecret!";
    await flushMicrotasks();
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(mockUpdate).not.toHaveBeenCalled();

    // Real form edit schedules 30s debounced autosave; editing again resets debounce
    mounted.form.amount = "6000";
    await flushMicrotasks();
    expect(mounted.api.hasUnsavedChanges.value).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mockUpdate).not.toHaveBeenCalled();

    mounted.form.amount = "6500";
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mockUpdate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      "draft-100",
      expect.objectContaining({
        expectedRevision: 1,
        payload: { amount: "6500", remark: "第一笔" }
      })
    );
    expect(mounted.api.revision.value).toBe(2);
    expect(mounted.api.status.value).toBe("saved");
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
  });

  it("handles 409 conflict by pausing autosave and supporting reloadLatestDraft and overwriteWithCurrent", async () => {
    const serverLatest = makeDraft({
      id: "draft-conflict",
      revision: 4,
      payload: { amount: "9999", remark: "服务端最新" }
    });
    mockCreate.mockResolvedValueOnce(makeDraft({ id: "draft-conflict", revision: 1 }));
    mockUpdate
      .mockRejectedValueOnce(new UserFormDraftConflictError("该草稿已在其他页面更新", serverLatest))
      .mockResolvedValueOnce(
        makeDraft({
          id: "draft-conflict",
          revision: 5,
          payload: { amount: "7777", remark: "本地覆盖" }
        })
      );
    mockFetch.mockResolvedValueOnce(serverLatest);

    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "1000";
    await mounted.api.saveDraft();
    expect(mounted.api.revision.value).toBe(1);

    // Trigger conflict
    mounted.form.amount = "7777";
    mounted.form.remark = "本地覆盖";
    await flushMicrotasks();
    const failed = await mounted.api.saveDraft();
    expect(failed).toBeNull();
    expect(mounted.api.status.value).toBe("conflict");
    expect(mounted.api.conflictLatestDraft.value).toEqual(serverLatest);

    // Autosave must stay paused while in conflict
    mounted.form.remark = "本地覆盖";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockUpdate).toHaveBeenCalledTimes(1);

    // Overwrite uses latest revision (4)
    const overwritten = await mounted.api.overwriteWithCurrent();
    expect(overwritten?.revision).toBe(5);
    expect(mockUpdate).toHaveBeenLastCalledWith(
      "draft-conflict",
      expect.objectContaining({ expectedRevision: 4 })
    );
    expect(mounted.api.status.value).toBe("saved");
    expect(mounted.api.conflictLatestDraft.value).toBeNull();

    // Reload fetches latest draft and calls applyDraft
    const reloaded = await mounted.api.reloadLatestDraft();
    expect(reloaded).toEqual(serverLatest);
    expect(mounted.form.amount).toBe("9999");
    expect(mounted.form.remark).toBe("服务端最新");
    expect(mounted.api.revision.value).toBe(4);
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
  });

  it("syncs multi-tab updates and deletes via BroadcastChannel and degrades cleanly when unsupported", async () => {
    mockCreate.mockResolvedValueOnce(makeDraft({ id: "draft-bc", revision: 2 }));
    mockFetch.mockResolvedValueOnce(makeDraft({ id: "draft-bc", revision: 3 }));
    mockUpdate.mockResolvedValueOnce(makeDraft({ id: "draft-bc", revision: 4 }));

    const onBroadcastDeleted = vi.fn();
    const mounted = await mountWithRouter("/form", () => ({ onBroadcastDeleted }));
    cleanup.push(mounted.unmount);

    mounted.form.amount = "2000";
    await mounted.api.saveDraft();

    // Simulate another tab updating the same draft to revision 3
    const peer = new FakeBroadcastChannel("jg-user-form-draft-sync");
    peer.postMessage({
      type: "updated",
      draftId: "draft-bc",
      formKey: "fund_cash_return",
      revision: 3,
      senderId: "other-tab"
    });
    await flushMicrotasks();

    expect(mounted.api.status.value).toBe("conflict");

    // overwriteWithCurrent fetches latest revision when conflictLatestDraft was null
    const overwritten = await mounted.api.overwriteWithCurrent();
    expect(mockFetch).toHaveBeenCalledWith("draft-bc");
    expect(overwritten?.revision).toBe(4);

    // Simulate another tab deleting the draft
    peer.postMessage({
      type: "deleted",
      draftId: "draft-bc",
      formKey: "fund_cash_return",
      revision: 5,
      senderId: "other-tab"
    });
    await flushMicrotasks();

    expect(onBroadcastDeleted).toHaveBeenCalledWith("draft-bc");
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.status.value).toBe("error");
    peer.close();

    // Without BroadcastChannel global, composable initializes cleanly
    vi.stubGlobal("BroadcastChannel", undefined);
    const mountedNoBc = await mountWithRouter("/form");
    cleanup.push(mountedNoBc.unmount);
    expect(mountedNoBc.api.status.value).toBe("idle");
  });

  it("auto-restores from ?draftId= and warns on schemaVersion mismatch without crashing", async () => {
    const legacyDraft = makeDraft({
      id: "draft-old",
      schemaVersion: 0,
      revision: 2,
      payload: { amount: "3200", remark: "旧版本草稿" }
    });
    mockFetch.mockResolvedValueOnce(legacyDraft);
    const onSchemaVersionMismatch = vi.fn();

    const mounted = await mountWithRouter("/form?draftId=draft-old", () => ({
      schemaVersion: 1,
      onSchemaVersionMismatch
    }));
    cleanup.push(mounted.unmount);

    expect(mockFetch).toHaveBeenCalledWith("draft-old");
    expect(mounted.api.draftId.value).toBe("draft-old");
    expect(mounted.api.revision.value).toBe(2);
    expect(mounted.form.amount).toBe("3200");
    expect(mounted.form.remark).toBe("旧版本草稿");
    expect(mounted.api.schemaVersionWarning.value).toContain("早期表单版本");
    expect(onSchemaVersionMismatch).toHaveBeenCalledWith(
      { schemaVersionMismatch: true, expectedSchemaVersion: 1, actualSchemaVersion: 0 },
      legacyDraft
    );
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
  });

  it("prompts 3-choice leave dialog on route navigation when dirty (cancel / discard / save-and-leave)", async () => {
    mockCreate.mockResolvedValueOnce(makeDraft({ id: "draft-leave", revision: 1 }));
    mockUpdate.mockResolvedValueOnce(makeDraft({ id: "draft-leave", revision: 2 }));

    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    // 1. Dirty form -> cancel leave stays on /form
    mounted.form.amount = "1200";
    await flushMicrotasks();

    const navCancel = mounted.router.push("/other");
    await flushMicrotasks();
    expect(mounted.api.leaveDialogVisible.value).toBe(true);
    mounted.api.cancelLeave();
    await navCancel;
    expect(mounted.router.currentRoute.value.path).toBe("/form");
    expect(mockCreate).not.toHaveBeenCalled();

    // 2. Dirty form -> save and leave calls POST then navigates to /other
    const navSave = mounted.router.push("/other");
    await flushMicrotasks();
    expect(mounted.api.leaveDialogVisible.value).toBe(true);
    await mounted.api.confirmSaveAndLeave();
    await navSave;
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mounted.router.currentRoute.value.path).toBe("/other");

    // 3. Return to /form, test discard-and-leave via requestLeaveGuard
    await mounted.router.push("/form");
    mounted.form.amount = "9999";
    await flushMicrotasks();
    const guardPromise = mounted.api.requestLeaveGuard();
    await flushMicrotasks();
    expect(mounted.api.leaveDialogVisible.value).toBe(true);
    mounted.api.confirmDiscardAndLeave();
    await expect(guardPromise).resolves.toBe(true);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("consumes draft on submit, clears URL draftId, skips leave prompt, and tolerates delete network errors", async () => {
    mockCreate.mockResolvedValueOnce(makeDraft({ id: "draft-consume", revision: 1 }));
    mockDelete.mockRejectedValueOnce(new Error("network jitter"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const peerMessages: unknown[] = [];
    const peer = new FakeBroadcastChannel("jg-user-form-draft-sync");
    peer.onmessage = (event) => peerMessages.push(event.data);

    const mounted = await mountWithRouter("/form?accountId=acct-9");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "4500";
    await mounted.api.saveDraft();
    await flushMicrotasks();
    expect(mounted.router.currentRoute.value.query.draftId).toBe("draft-consume");

    // Make another edit then formally submit and consume
    mounted.form.remark = "提交前补充";
    await flushMicrotasks();

    const consumedOk = await mounted.api.consumeDraft();
    await flushMicrotasks();

    expect(consumedOk).toBe(false); // network jitter logged, never throws
    expect(warnSpy).toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith("draft-consume");
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.router.currentRoute.value.query).toEqual({ accountId: "acct-9" });
    expect(peerMessages).toContainEqual(
      expect.objectContaining({ type: "deleted", draftId: "draft-consume" })
    );

    // Leaving after consume must NOT show leave dialog
    await mounted.router.push("/other");
    expect(mounted.api.leaveDialogVisible.value).toBe(false);
    expect(mounted.router.currentRoute.value.path).toBe("/other");

    peer.close();
    warnSpy.mockRestore();
  });

  it("completely disables restore, save, autosave and leave guard when enabled is false", async () => {
    const enabled = ref(false);
    const mounted = await mountWithRouter("/form?draftId=draft-ignored", () => ({ enabled }));
    cleanup.push(mounted.unmount);

    expect(mockFetch).not.toHaveBeenCalled();
    mounted.form.amount = "3000";
    await flushMicrotasks();

    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
    await expect(mounted.api.saveDraft()).resolves.toBeNull();
    expect(mockCreate).not.toHaveBeenCalled();

    // Navigating away does NOT open leave dialog when disabled
    await mounted.router.push("/other");
    expect(mounted.api.leaveDialogVisible.value).toBe(false);
    expect(mounted.router.currentRoute.value.path).toBe("/other");
  });

  it("saveDraftAndStartNext saves current draft, resets form cleanly without leaving draftId in URL, and allows consecutive drafts", async () => {
    mockCreate
      .mockResolvedValueOnce(makeDraft({ id: "draft-first", revision: 1, title: "第一笔" }))
      .mockResolvedValueOnce(makeDraft({ id: "draft-second", revision: 1, title: "第二笔" }));

    const peerMessages: unknown[] = [];
    const peer = new FakeBroadcastChannel("jg-user-form-draft-sync");
    peer.onmessage = (event) => peerMessages.push(event.data);

    const mounted = await mountWithRouter("/form?account=public_cash");
    cleanup.push(mounted.unmount);

    // 1. Untouched blank form must NOT create an empty draft
    const emptyReset = vi.fn();
    await expect(mounted.api.saveDraftAndStartNext(emptyReset)).resolves.toEqual({
      outcome: "empty",
      savedDraft: null
    });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(emptyReset).not.toHaveBeenCalled();

    // 2. Fill first entry and click saveDraftAndStartNext
    mounted.form.amount = "45000";
    mounted.form.remark = "新运粮河项目部房租";
    await flushMicrotasks();

    const firstResult = await mounted.api.saveDraftAndStartNext(() => {
      mounted.form.amount = "";
      mounted.form.remark = "";
    });
    await flushMicrotasks();

    expect(firstResult.outcome).toBe("saved_and_reset");
    expect(firstResult.savedDraft?.id).toBe("draft-first");
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.status.value).toBe("idle");
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
    expect(mounted.router.currentRoute.value.query).toEqual({ account: "public_cash" });
    expect(peerMessages).toContainEqual(
      expect.objectContaining({ type: "updated", draftId: "draft-first", revision: 1 })
    );

    // 3. Immediately fill second entry and save as a brand-new independent draft
    mounted.form.amount = "1200";
    mounted.form.remark = "水电费补录";
    await flushMicrotasks();

    const secondResult = await mounted.api.saveDraftAndStartNext(() => {
      mounted.form.amount = "";
      mounted.form.remark = "";
    });
    await flushMicrotasks();

    expect(secondResult.outcome).toBe("saved_and_reset");
    expect(secondResult.savedDraft?.id).toBe("draft-second");
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);

    peer.close();
  });

  it("saveDraftAndStartNext detaches untouched resumed draft without redundant PATCH and preserves data on failure", async () => {
    const existing = makeDraft({
      id: "draft-resumed",
      revision: 3,
      title: "历史草稿",
      payload: { amount: "8800", remark: "已存" }
    });
    mockFetch.mockResolvedValueOnce(existing);

    const mounted = await mountWithRouter("/form?account=public_cash&draftId=draft-resumed");
    cleanup.push(mounted.unmount);

    expect(mounted.api.draftId.value).toBe("draft-resumed");
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);

    // 1. Untouched resumed draft -> keeps draft intact without PATCH, clears URL draftId, resets form
    const keptResult = await mounted.api.saveDraftAndStartNext(() => {
      mounted.form.amount = "";
      mounted.form.remark = "";
    });
    await flushMicrotasks();

    expect(keptResult).toEqual({ outcome: "kept_and_reset", savedDraft: null });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.router.currentRoute.value.query).toEqual({ account: "public_cash" });
    expect(mounted.form.amount).toBe("");

    // 2. Network error during saveDraftAndStartNext must NOT clear form inputs
    mockCreate.mockRejectedValueOnce(new Error("个人草稿箱已达上限"));
    mounted.form.amount = "6600";
    mounted.form.remark = "待保存草稿";
    await flushMicrotasks();

    const resetSpy = vi.fn();
    const failedResult = await mounted.api.saveDraftAndStartNext(resetSpy);
    await flushMicrotasks();

    expect(failedResult).toEqual({ outcome: "failed", savedDraft: null });
    expect(resetSpy).not.toHaveBeenCalled();
    expect(mounted.form.amount).toBe("6600");
    expect(mounted.form.remark).toBe("待保存草稿");
    expect(mounted.api.status.value).toBe("error");
  });

  it("re-exports stripSensitiveDraftFields", () => {
    expect(stripSensitiveDraftFields({ a: 1, confirmPassword: "secret" })).toEqual({ a: 1 });
  });

  it("bails out before create/update when consumeDraft or dispose happens during capability probe", async () => {
    let resolveCapability!: (value: { items: never[]; availableActions: Array<"create_draft" | "update_draft" | "delete_draft"> }) => void;
    mockList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCapability = resolve;
        })
    );

    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "3300";
    await flushMicrotasks();

    const savePromise = mounted.api.saveDraft();
    await flushMicrotasks();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(mockCreate).not.toHaveBeenCalled();

    // User formally submits while capability probe is still in-flight
    await mounted.api.consumeDraft();

    resolveCapability({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    const result = await savePromise;
    await flushMicrotasks();

    expect(result).toBeNull();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.status.value).toBe("idle");

    // Also verify unmount during capability probe aborts before updateUserFormDraft
    mockCreate.mockResolvedValueOnce(makeDraft({ id: "draft-dispose", revision: 1 }));
    const mounted2 = await mountWithRouter("/form");
    mounted2.form.amount = "100";
    await mounted2.api.saveDraft();

    let resolveUpdateCap!: (value: { items: never[]; availableActions: Array<"create_draft" | "update_draft" | "delete_draft"> }) => void;
    mockList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdateCap = resolve;
        })
    );
    mounted2.form.amount = "200";
    await flushMicrotasks();

    const updatePromise = mounted2.api.saveDraft();
    await flushMicrotasks();
    mounted2.unmount();

    resolveUpdateCap({
      items: [],
      availableActions: ["create_draft", "update_draft", "delete_draft"]
    });
    await expect(updatePromise).resolves.toBeNull();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("best-effort deletes orphan draft and does not restore reactive state when createUserFormDraft resolves after consumeDraft", async () => {
    let resolveCreate!: (draft: UserFormDraftDetail) => void;
    mockCreate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    mockDelete.mockResolvedValueOnce({ id: "draft-orphan-1", deleted: true });

    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "5200";
    await flushMicrotasks();

    const savePromise = mounted.api.saveDraft();
    await flushMicrotasks();
    expect(mockCreate).toHaveBeenCalledTimes(1);

    // Formal submit runs consumeDraft while POST /user-form-drafts is in-flight
    await expect(mounted.api.consumeDraft()).resolves.toBe(true);
    expect(mockDelete).not.toHaveBeenCalled();

    // POST finally returns a brand-new orphan draft ID
    resolveCreate(makeDraft({ id: "draft-orphan-1", revision: 1 }));
    const saved = await savePromise;
    await flushMicrotasks();

    expect(saved).toBeNull();
    expect(mockDelete).toHaveBeenCalledWith("draft-orphan-1");
    expect(mounted.api.draftId.value).toBeNull();
    expect(mounted.api.revision.value).toBeNull();
    expect(mounted.api.status.value).toBe("idle");
  });

  it("ignores stale restoreFromDraftId responses and errors when switching rapidly from draft A to draft B", async () => {
    let resolveA!: (draft: UserFormDraftDetail) => void;
    let resolveB!: (draft: UserFormDraftDetail) => void;
    let rejectStale!: (error: Error) => void;

    mockFetch
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve;
          })
      );

    const mounted = await mountWithRouter("/form?draftId=draft-a");
    cleanup.push(mounted.unmount);
    expect(mockFetch).toHaveBeenCalledWith("draft-a");
    expect(mounted.api.restoring.value).toBe(true);

    // Rapidly switch route query to draft-b before draft-a resolves
    await mounted.router.replace({ path: "/form", query: { draftId: "draft-b" } });
    await flushMicrotasks();
    expect(mockFetch).toHaveBeenCalledWith("draft-b");

    // Draft B finishes first
    resolveB(
      makeDraft({
        id: "draft-b",
        revision: 3,
        payload: { amount: "2222", remark: "草稿B" }
      })
    );
    await flushMicrotasks();

    expect(mounted.api.draftId.value).toBe("draft-b");
    expect(mounted.form.amount).toBe("2222");
    expect(mounted.form.remark).toBe("草稿B");
    expect(mounted.api.restoring.value).toBe(false);

    // Late Draft A arrives afterwards and must be completely ignored
    resolveA(
      makeDraft({
        id: "draft-a",
        revision: 1,
        payload: { amount: "1111", remark: "草稿A" }
      })
    );
    await flushMicrotasks();

    expect(mounted.api.draftId.value).toBe("draft-b");
    expect(mounted.api.revision.value).toBe(3);
    expect(mounted.form.amount).toBe("2222");
    expect(mounted.form.remark).toBe("草稿B");
    expect(mounted.applyDraftSpy).toHaveBeenCalledTimes(1);

    // Also verify late rejection from a superseded restore does not overwrite current state with error
    mockFetch
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectStale = reject;
          })
      )
      .mockResolvedValueOnce(
        makeDraft({
          id: "draft-c",
          revision: 5,
          payload: { amount: "3333", remark: "草稿C" }
        })
      );

    const staleRestore = mounted.api.restoreFromDraftId("draft-stale");
    const freshRestore = mounted.api.restoreFromDraftId("draft-c");
    await expect(freshRestore).resolves.toMatchObject({ id: "draft-c" });

    rejectStale(new Error("stale network error"));
    await expect(staleRestore).resolves.toBeNull();
    expect(mounted.api.draftId.value).toBe("draft-c");
    expect(mounted.api.status.value).toBe("saved");
    expect(mounted.api.errorMessage.value).toBe("");
  });

  it("serializes and coalesces concurrent saveDraft callers without launching duplicate HTTP saves", async () => {
    let resolveCreate!: (draft: UserFormDraftDetail) => void;
    let resolveUpdate!: (draft: UserFormDraftDetail) => void;

    mockCreate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        })
    );
    mockUpdate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        })
    );

    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "1000";
    await flushMicrotasks();

    // Save 1 starts
    const save1 = mounted.api.saveDraft();
    await flushMicrotasks();
    expect(mockCreate).toHaveBeenCalledTimes(1);

    // User keeps editing while Save 1 is in-flight, and TWO callers trigger saveDraft concurrently
    mounted.form.amount = "2000";
    await flushMicrotasks();
    const save2 = mounted.api.saveDraft();
    const save3 = mounted.api.saveDraft();

    // Complete Save 1
    resolveCreate(makeDraft({ id: "draft-serial", revision: 1, payload: { amount: "1000", remark: "" } }));
    const res1 = await save1;
    await flushMicrotasks();

    // Only ONE follow-up PATCH should be in-flight, not two
    expect(res1?.revision).toBe(1);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      "draft-serial",
      expect.objectContaining({
        expectedRevision: 1,
        payload: { amount: "2000", remark: "" }
      })
    );

    // Complete Save 2
    const updatedDraft = makeDraft({ id: "draft-serial", revision: 2, payload: { amount: "2000", remark: "" } });
    resolveUpdate(updatedDraft);

    const [res2, res3] = await Promise.all([save2, save3]);
    expect(res2).toEqual(updatedDraft);
    expect(res3).toEqual(updatedDraft);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mounted.api.revision.value).toBe(2);
    expect(mounted.api.hasUnsavedChanges.value).toBe(false);
  });

  it("shares the pending leave-confirm promise on re-entrant requestLeaveGuard calls", async () => {
    const mounted = await mountWithRouter("/form");
    cleanup.push(mounted.unmount);

    mounted.form.amount = "7800";
    await flushMicrotasks();

    const firstGuard = mounted.api.requestLeaveGuard();
    const secondGuard = mounted.api.requestLeaveGuard();
    expect(secondGuard).toBe(firstGuard);
    expect(mounted.api.leaveDialogVisible.value).toBe(true);

    mounted.api.confirmDiscardAndLeave();
    await expect(Promise.all([firstGuard, secondGuard])).resolves.toEqual([true, true]);
    expect(mounted.api.leaveDialogVisible.value).toBe(false);

    // Subsequent call after settlement creates a fresh pending prompt and shares cancel result
    const thirdGuard = mounted.api.requestLeaveGuard();
    const fourthGuard = mounted.api.requestLeaveGuard();
    expect(fourthGuard).toBe(thirdGuard);
    expect(thirdGuard).not.toBe(firstGuard);

    mounted.api.cancelLeave();
    await expect(Promise.all([thirdGuard, fourthGuard])).resolves.toEqual([false, false]);
  });
});
