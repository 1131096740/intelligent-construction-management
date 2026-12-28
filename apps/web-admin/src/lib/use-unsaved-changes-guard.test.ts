import { createSSRApp, defineComponent, effectScope, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { DialogPlugin } from "tdesign-vue-next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { useAuthStore } from "../auth/auth.store";

const routeHooks = vi.hoisted(() => ({
  leave: null as null | ((to?: unknown, from?: unknown) => boolean | Promise<boolean>),
  update: null as null | ((to?: unknown, from?: unknown) => boolean | Promise<boolean>)
}));

vi.mock("vue-router", () => ({
  onBeforeRouteLeave: (hook: (to?: unknown, from?: unknown) => boolean | Promise<boolean>) => {
    routeHooks.leave = hook;
  },
  onBeforeRouteUpdate: (
    hook: (to?: unknown, from?: unknown) => boolean | Promise<boolean>
  ) => {
    routeHooks.update = hook;
  }
}));

import {
  confirmAndPrepareContinuousApprovalNavigation,
  confirmLeaveWithDialog,
  createUnsavedChangesGuard,
  registerApprovalDraftHandler,
  UNSAVED_CHANGES_CONFIRM_Z_INDEX,
  useUnsavedChangesGuard
} from "./use-unsaved-changes-guard";

describe("unsaved changes guard", () => {
  beforeEach(() => {
    routeHooks.leave = null;
    routeHooks.update = null;
    setActiveStoreRegistry(undefined);
  });

  afterEach(() => {
    setActiveStoreRegistry(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("allows clean closes without asking and never clears dirty itself", async () => {
    const dirty = ref(false);
    const confirmLeave = vi.fn(async () => true);
    const guard = createUnsavedChangesGuard({ isDirty: () => dirty.value, confirmLeave });

    await expect(guard.requestClose()).resolves.toBe(true);
    expect(confirmLeave).not.toHaveBeenCalled();

    dirty.value = true;
    await expect(guard.requestClose()).resolves.toBe(true);
    expect(dirty.value).toBe(true);
  });

  it("merges concurrent requests and does not let a later request replace the pending decision", async () => {
    let decide!: (value: boolean) => void;
    const confirmLeave = vi.fn(() => new Promise<boolean>((resolve) => { decide = resolve; }));
    const guard = createUnsavedChangesGuard({ isDirty: () => true, confirmLeave });

    const routeDecision = guard.requestLeave();
    const componentCloseDecision = guard.requestClose();
    expect(routeDecision).toBe(componentCloseDecision);
    expect(confirmLeave).toHaveBeenCalledTimes(1);

    decide(false);
    await expect(routeDecision).resolves.toBe(false);
  });

  it("uses one stable beforeunload listener and cleans it up", () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const target = { addEventListener, removeEventListener };
    const guard = createUnsavedChangesGuard({ isDirty: () => true, confirmLeave: async () => true });

    guard.mount(target);
    guard.mount(target);
    expect(addEventListener).toHaveBeenCalledTimes(1);
    const listener = addEventListener.mock.calls[0]?.[1] as (event: BeforeUnloadEvent) => void;
    const event = { preventDefault: vi.fn(), returnValue: undefined } as unknown as BeforeUnloadEvent;
    listener(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe("");

    guard.dispose();
    expect(removeEventListener).toHaveBeenCalledWith("beforeunload", listener);
  });

  it("resolves a pending decision as false when disposed", async () => {
    const guard = createUnsavedChangesGuard({
      isDirty: () => true,
      confirmLeave: () => new Promise<boolean>(() => undefined)
    });
    const pending = guard.requestLeave();
    guard.dispose();
    await expect(pending).resolves.toBe(false);
  });

  it("can be owned by a Vue scope and disposes with the component scope", async () => {
    const scope = effectScope();
    let guard!: ReturnType<typeof createUnsavedChangesGuard>;
    scope.run(() => {
      guard = createUnsavedChangesGuard({
        isDirty: () => true,
        confirmLeave: () => new Promise<boolean>(() => undefined)
      });
    });
    const pending = guard.requestClose();
    scope.stop();
    await expect(pending).resolves.toBe(false);
  });

  it.each([
    [
      "contractId",
      { params: { contractId: "contract-2" }, query: {} },
      { params: { contractId: "contract-1" }, query: {} }
    ],
    [
      "versionId",
      { params: { contractId: "contract-1" }, query: { versionId: "version-2" } },
      { params: { contractId: "contract-1" }, query: { versionId: "version-1" } }
    ]
  ])(
    "guards same-component %s updates before route watchers can replace local state",
    async (_kind, to, from) => {
      const rows = ref(["baseline", "unsaved-candidate"]);
      const decisions = [false, true];
      const discardChanges = vi.fn(() => {
        rows.value = ["baseline"];
      });
      const app = createSSRApp(defineComponent({
        setup() {
          useUnsavedChangesGuard({
            isDirty: () => rows.value.length > 1,
            confirmLeave: async () => decisions.shift() ?? false,
            discardChanges
          });
          return () => h("div");
        }
      }));
      await renderToString(app);

      expect(routeHooks.leave).toBeTypeOf("function");
      expect(routeHooks.update).toBeTypeOf("function");
      const routeWatcher = vi.fn(() => [...rows.value]);
      const navigate = async () => {
        const allowed = await routeHooks.update?.(to, from);
        if (allowed) routeWatcher();
        return allowed;
      };

      await expect(navigate()).resolves.toBe(false);
      expect(discardChanges).not.toHaveBeenCalled();
      expect(routeWatcher).not.toHaveBeenCalled();
      expect(rows.value).toEqual(["baseline", "unsaved-candidate"]);

      await expect(navigate()).resolves.toBe(true);
      expect(discardChanges).toHaveBeenCalledTimes(1);
      expect(routeWatcher).toHaveBeenCalledWith();
      expect(routeWatcher.mock.results[0]?.value).toEqual(["baseline"]);
      expect(rows.value).toEqual(["baseline"]);
    }
  );

  it("fails closed when discarding local state throws", async () => {
    const guard = createUnsavedChangesGuard({
      isDirty: () => true,
      confirmLeave: async () => true,
      discardChanges: () => {
        throw new Error("discard failed");
      }
    });

    await expect(guard.requestLeave()).resolves.toBe(false);
  });

  it("blocks navigation while a save is active and allows a fresh retry after it settles", async () => {
    const saving = ref(true);
    const dirty = ref(true);
    const discardChanges = vi.fn(() => {
      if (saving.value) {
        throw new Error("合同草稿正在保存");
      }
      dirty.value = false;
    });
    const guard = createUnsavedChangesGuard({
      isDirty: () => dirty.value,
      confirmLeave: async () => true,
      discardChanges
    });

    await expect(guard.requestLeave()).resolves.toBe(false);
    expect(dirty.value).toBe(true);

    saving.value = false;
    await expect(guard.requestLeave()).resolves.toBe(true);
    expect(discardChanges).toHaveBeenCalledTimes(2);
    expect(dirty.value).toBe(false);
  });

  it("coordinates continuous-approval navigation with registered approval drafts", async () => {
    let draftDirty = false;
    let bypassFlag = false;
    const discard = vi.fn(() => {
      bypassFlag = true;
      draftDirty = false;
    });
    const releaseBypassHook = vi.fn(() => {
      bypassFlag = false;
    });
    const unregister = registerApprovalDraftHandler({
      isDirty: () => draftDirty,
      discard,
      releaseBypass: releaseBypassHook
    });

    // Clean state -> allows immediately without confirmation dialog
    const confirmLeave = vi.fn(async () => true);
    const cleanResult = await confirmAndPrepareContinuousApprovalNavigation({ confirmLeave });
    expect(cleanResult.allowed).toBe(true);
    expect(confirmLeave).not.toHaveBeenCalled();

    // Dirty state + cancel -> blocks and preserves draft
    draftDirty = true;
    const cancelResult = await confirmAndPrepareContinuousApprovalNavigation({
      confirmLeave: async () => false
    });
    expect(cancelResult.allowed).toBe(false);
    expect(discard).not.toHaveBeenCalled();
    expect(draftDirty).toBe(true);

    // Dirty state + confirm -> discards draft, sets bypass, and releaseBypass resets bypass cleanly
    const confirmResult = await confirmAndPrepareContinuousApprovalNavigation({
      confirmLeave: async () => true
    });
    expect(confirmResult.allowed).toBe(true);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(draftDirty).toBe(false);
    expect(bypassFlag).toBe(true);
    confirmResult.releaseBypass();
    expect(releaseBypassHook).toHaveBeenCalledTimes(1);
    expect(bypassFlag).toBe(false);

    unregister();
  });

  it("unconditionally allows route leave to /login, /change-password, or when unauthenticated to prevent white-screen deadlocks", async () => {
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const auth = useAuthStore();
    auth.$patch({
      accessToken: "token-1",
      refreshToken: "refresh-1",
      user: {
        id: "u-1",
        name: "张总",
        phone: "13800000001",
        mustChangePassword: false,
        roleKeys: ["general_manager"],
        globalRoleKeys: ["general_manager"]
      }
    });

    const confirmLeave = vi.fn(async () => false);
    const app = createSSRApp(
      defineComponent({
        setup() {
          useUnsavedChangesGuard({
            isDirty: () => true,
            confirmLeave
          });
          return () => h("div");
        }
      })
    );
    await renderToString(app);

    // Normal business navigation while authenticated still triggers prompt
    await expect(routeHooks.leave?.({ path: "/审批中心" }, { path: "/合同管理/c-1" })).resolves.toBe(
      false
    );
    expect(confirmLeave).toHaveBeenCalledTimes(1);

    // Auth escape routes bypass unconditionally without prompting
    expect(routeHooks.leave?.({ path: "/login" }, { path: "/合同管理/c-1" })).toBe(true);
    expect(routeHooks.leave?.({ path: "/change-password" }, { path: "/合同管理/c-1" })).toBe(true);
    expect(confirmLeave).toHaveBeenCalledTimes(1);

    // Cross-tab logout / clearSession makes isAuthenticated=false -> bypasses unconditionally
    auth.clearSession();
    expect(auth.isAuthenticated).toBe(false);
    expect(routeHooks.leave?.({ path: "/审批中心" }, { path: "/合同管理/c-1" })).toBe(true);
    expect(confirmLeave).toHaveBeenCalledTimes(1);
  });

  it("sets zIndex=2560 on DialogPlugin.confirm and hides/destroys active dialog on guard.dispose() to prevent zombie overlays", async () => {
    vi.stubGlobal("window", {});
    const hide = vi.fn();
    const destroy = vi.fn();
    const confirmSpy = vi
      .spyOn(DialogPlugin, "confirm")
      .mockReturnValue({ hide, destroy } as unknown as ReturnType<typeof DialogPlugin.confirm>);

    expect(UNSAVED_CHANGES_CONFIRM_Z_INDEX).toBe(2560);
    expect(UNSAVED_CHANGES_CONFIRM_Z_INDEX).toBeLessThanOrEqual(2600);
    expect(UNSAVED_CHANGES_CONFIRM_Z_INDEX).toBeGreaterThan(2555);

    // Direct confirmLeaveWithDialog passes zIndex=2560 and cleans up on abort
    const controller = new AbortController();
    const directPromise = confirmLeaveWithDialog({ signal: controller.signal });
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        zIndex: 2560,
        closeOnOverlayClick: false
      })
    );
    controller.abort();
    await expect(directPromise).resolves.toBe(false);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);

    // Guard dispose aborts & destroys any open default confirm dialog immediately
    hide.mockClear();
    destroy.mockClear();
    const guard = createUnsavedChangesGuard({ isDirty: () => true });
    const leavePromise = guard.requestLeave();
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    guard.dispose();
    await expect(leavePromise).resolves.toBe(false);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
