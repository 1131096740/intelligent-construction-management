import {
  getCurrentInstance,
  getCurrentScope,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  type MaybeRefOrGetter,
  toValue
} from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { DialogPlugin } from "tdesign-vue-next";

export const DEFAULT_UNSAVED_CHANGES_TITLE = "确认离开当前页面";
export const DEFAULT_UNSAVED_CHANGES_MESSAGE =
  "当前表单有未保存的内容，离开后已填写的内容将丢失，确定要离开吗？";

interface BeforeUnloadTarget {
  addEventListener(type: "beforeunload", listener: (event: BeforeUnloadEvent) => void): void;
  removeEventListener(type: "beforeunload", listener: (event: BeforeUnloadEvent) => void): void;
}

export interface UnsavedChangesGuardOptions {
  isDirty: MaybeRefOrGetter<boolean>;
  confirmLeave?: () => boolean | Promise<boolean>;
  discardChanges?: () => void | Promise<void>;
  title?: string;
  message?: string;
  /** Set false when mounted inside dialogs/drawers or non-routed subcomponents that manage close via requestClose + beforeunload only. */
  guardRoute?: boolean;
}

export interface UnsavedChangesGuard {
  requestLeave: () => Promise<boolean>;
  requestClose: () => Promise<boolean>;
  beforeUnload: (event: BeforeUnloadEvent) => void;
  mount: (target: BeforeUnloadTarget) => void;
  dispose: () => void;
  markSubmitted: () => void;
  resetSubmitted: () => void;
  allowNextNavigation: () => void;
}

interface PendingDecision {
  promise: Promise<boolean>;
  resolve: (decision: boolean) => void;
}

export function confirmLeaveWithDialog(options: {
  title?: string;
  message?: string;
} = {}): Promise<boolean> {
  if (typeof window === "undefined" || typeof DialogPlugin?.confirm !== "function") {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let instance: ReturnType<typeof DialogPlugin.confirm> | null = null;
    const finish = (decision: boolean) => {
      if (settled) return;
      settled = true;
      try {
        instance?.destroy?.();
      } catch {
        // Ignore dialog cleanup errors when unmounting.
      }
      resolve(decision);
    };
    instance = DialogPlugin.confirm({
      header: options.title ?? DEFAULT_UNSAVED_CHANGES_TITLE,
      body: options.message ?? DEFAULT_UNSAVED_CHANGES_MESSAGE,
      confirmBtn: { content: "放弃修改并离开", theme: "danger" },
      cancelBtn: { content: "继续编辑", variant: "outline" },
      closeOnOverlayClick: false,
      onConfirm: () => finish(true),
      onCancel: () => finish(false),
      onClose: () => finish(false)
    });
  });
}

export function createUnsavedChangesGuard(
  options: UnsavedChangesGuardOptions
): UnsavedChangesGuard {
  let target: BeforeUnloadTarget | null = null;
  let pending: PendingDecision | null = null;
  let disposed = false;
  let submitted = false;
  let bypassNext = false;

  const confirmLeave =
    options.confirmLeave ??
    (() =>
      confirmLeaveWithDialog({
        title: options.title,
        message: options.message
      }));

  function settle(current: PendingDecision, decision: boolean) {
    if (pending !== current) return;
    pending = null;
    current.resolve(decision);
  }

  function requestLeave(): Promise<boolean> {
    if (submitted) return Promise.resolve(true);
    if (bypassNext) {
      bypassNext = false;
      return Promise.resolve(true);
    }
    if (!toValue(options.isDirty)) return Promise.resolve(true);
    if (disposed) return Promise.resolve(false);
    if (pending) return pending.promise;

    let resolve!: (decision: boolean) => void;
    const promise = new Promise<boolean>((next) => { resolve = next; });
    const current = { promise, resolve };
    pending = current;

    let confirmation: boolean | Promise<boolean>;
    try {
      confirmation = confirmLeave();
    } catch {
      settle(current, false);
      return promise;
    }
    Promise.resolve(confirmation)
      .then(async (decision) => {
        if (decision !== true) return false;
        await options.discardChanges?.();
        return true;
      })
      .then(
        (decision) => settle(current, decision),
        () => settle(current, false)
      );
    return promise;
  }

  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (submitted || bypassNext || !toValue(options.isDirty) || disposed) return;
    event.preventDefault();
    event.returnValue = "";
  };

  function mount(nextTarget: BeforeUnloadTarget) {
    if (disposed || target === nextTarget) return;
    if (target) target.removeEventListener("beforeunload", beforeUnload);
    target = nextTarget;
    target.addEventListener("beforeunload", beforeUnload);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (target) target.removeEventListener("beforeunload", beforeUnload);
    target = null;
    if (pending) settle(pending, false);
  }

  function markSubmitted() {
    submitted = true;
  }

  function resetSubmitted() {
    submitted = false;
  }

  function allowNextNavigation() {
    bypassNext = true;
  }

  if (getCurrentScope()) onScopeDispose(dispose);

  return {
    requestLeave,
    requestClose: requestLeave,
    beforeUnload,
    mount,
    dispose,
    markSubmitted,
    resetSubmitted,
    allowNextNavigation
  };
}

export function useUnsavedChangesGuard(options: UnsavedChangesGuardOptions) {
  const guard = createUnsavedChangesGuard(options);

  if (getCurrentInstance()) {
    if (options.guardRoute !== false) {
      try {
        onBeforeRouteLeave((): Promise<boolean> => guard.requestLeave());
        onBeforeRouteUpdate((): Promise<boolean> => guard.requestLeave());
      } catch {
        // Mounted outside an active router context; beforeunload and requestClose stay active.
      }
    }
    onMounted(() => {
      if (typeof window !== "undefined") {
        guard.mount(window);
      }
    });
    onBeforeUnmount(guard.dispose);
  }

  return {
    requestLeave: guard.requestLeave,
    requestClose: guard.requestClose,
    markSubmitted: guard.markSubmitted,
    resetSubmitted: guard.resetSubmitted,
    allowNextNavigation: guard.allowNextNavigation
  };
}
