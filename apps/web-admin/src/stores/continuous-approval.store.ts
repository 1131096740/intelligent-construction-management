import { isPasswordFieldErrorCode } from "@jiangkong/shared-domain";
import { defineReactiveStore, getActiveStoreRegistry } from "./reactive-store";
import {
  isNavigationFailure,
  NavigationFailureType,
  type LocationQuery,
  type RouteLocationRaw,
  type Router
} from "vue-router";
import { extractApiErrorCode, formatUnknownApiError } from "../api/error-message";
import { fetchWorkItems } from "../api/core-flow-read.api";
import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.types";
import { broadcastWorkItemsMutated } from "../app/work-item-sync";
import {
  appendApprovalQueueQuery,
  clearApprovalQueueEntries,
  findSameRecordNextWorkItem,
  isContinuousApprovalQuery,
  isEligibleForContinuousApproval,
  normalizeQueuePath,
  onApprovalDownloadActivity,
  onApprovalQueueCleared,
  onApprovalSessionExpired,
  readContinuousApprovalSession,
  saveContinuousApprovalSession,
  stripApprovalQueueQuery,
  workItemToQueueEntry,
  type ApprovalQueueEntry
} from "../lib/approval-queue";
import { confirmAndPrepareContinuousApprovalNavigation } from "../lib/use-unsaved-changes-guard";
import { useWorkItemsStore } from "./work-items.store";

export const CONTINUOUS_APPROVAL_COUNTDOWN_MS = 2500;
const STOLEN_CHECK_HTTP_STATUSES = new Set([400, 403, 409]);
const DRAWER_PAUSE_REASON = "已打开队列清单，自动跳转已暂停";
const DEFAULT_MODAL_HOLD_REASON = "正在确认操作，自动跳转已暂停";
const MANUAL_PAUSE_FALLBACK_REASON = "自动跳转已暂停，可手动继续或前往下一条";

export type ContinuousApprovalPhase =
  | "idle"
  | "reviewing"
  | "viewing_completed"
  | "checking"
  | "countdown"
  | "same_record_next"
  | "deferred_summary"
  | "completed"
  | "error";

export interface ContinuousApprovalCompletionContext {
  action?: string;
  businessType?: string;
  businessId?: string;
  workItemId?: string;
  routeFullPath?: string;
}

export interface HandleActionErrorResult {
  handledAsStolen: boolean;
  errorMessage: string;
}

export type ContinuousApprovalRouterLike = Pick<Router, "push" | "replace">;

interface StoreRuntime {
  router: ContinuousApprovalRouterLike | null;
  generation: number;
  navigating: boolean;
  internalNavigationCount: number;
  modalCountdownHolds: Map<symbol, string>;
  countdownTimer: ReturnType<typeof setTimeout> | null;
  countdownStartedAt: number;
  lastErrorRetryKind: "completion" | "deferred_review" | null;
  lastCompletionContext: ContinuousApprovalCompletionContext | null;
  lastCompletionUserId: string;
  scrollResetFn: () => void;
}

const runtimeByStore = new WeakMap<object, StoreRuntime>();
let globalBridgeInstalled = false;

function ensureGlobalBridgeInstalled(): void {
  if (globalBridgeInstalled) return;
  globalBridgeInstalled = true;
  onApprovalQueueCleared(() => {
    if (!getActiveStoreRegistry()) return;
    try {
      useContinuousApprovalStore().resetSession({ clearStorage: false });
    } catch {
      // Ignore when store is not active.
    }
  });
  onApprovalSessionExpired(() => {
    if (!getActiveStoreRegistry()) return;
    try {
      useContinuousApprovalStore().handleScreenLockOrSessionExpired();
    } catch {
      // Ignore when store is not active.
    }
  });
  onApprovalDownloadActivity(() => {
    if (!getActiveStoreRegistry()) return;
    try {
      useContinuousApprovalStore().handleDownloadTriggered();
    } catch {
      // Ignore when store is not active.
    }
  });
}

function defaultScrollReset(): void {
  if (typeof window !== "undefined") {
    try {
      window.scrollTo(0, 0);
    } catch {
      // Ignore in test environments without layout scrolling.
    }
  }
  if (typeof document !== "undefined") {
    try {
      const mainContent = document.querySelector<HTMLElement>("#main-content");
      if (mainContent) {
        if (typeof mainContent.scrollTo === "function") {
          mainContent.scrollTo({ top: 0, left: 0 });
        } else {
          mainContent.scrollTop = 0;
          mainContent.scrollLeft = 0;
        }
      }
    } catch {
      // Ignore scroll errors on detached containers.
    }
  }
}

function getRuntime(store: object): StoreRuntime {
  ensureGlobalBridgeInstalled();
  let runtime = runtimeByStore.get(store);
  if (!runtime) {
    runtime = {
      router: null,
      generation: 0,
      navigating: false,
      internalNavigationCount: 0,
      modalCountdownHolds: new Map(),
      countdownTimer: null,
      countdownStartedAt: 0,
      lastErrorRetryKind: null,
      lastCompletionContext: null,
      lastCompletionUserId: "",
      scrollResetFn: defaultScrollReset
    };
    runtimeByStore.set(store, runtime);
  }
  return runtime;
}

function getActiveModalHoldReason(runtime: StoreRuntime): string | null {
  if (runtime.modalCountdownHolds.size === 0) return null;
  let lastReason = DEFAULT_MODAL_HOLD_REASON;
  for (const reason of runtime.modalCountdownHolds.values()) {
    lastReason = reason;
  }
  return lastReason;
}

function clearCountdownTimer(runtime: StoreRuntime): void {
  if (runtime.countdownTimer !== null) {
    clearTimeout(runtime.countdownTimer);
    runtime.countdownTimer = null;
  }
  runtime.countdownStartedAt = 0;
}

function createBatchId(): string {
  return `ca-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function extractHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { status?: unknown; statusCode?: unknown };
  if (typeof candidate.status === "number") return candidate.status;
  if (typeof candidate.statusCode === "number") return candidate.statusCode;
  return null;
}

function isBlockingNavigationFailure(failure: unknown): boolean {
  if (!failure) return false;
  // Vue Router returns NavigationFailure; duplicated navigation is not a blocking abort.
  if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
    return false;
  }
  return true;
}

export const useContinuousApprovalStore = defineReactiveStore("continuous-approval", {
  state: () => ({
    active: false,
    batchId: "",
    userId: "",
    filterSummary: "",
    createdAt: 0,
    entries: [] as ApprovalQueueEntry[],
    currentId: null as string | null,
    viewingEntryId: null as string | null,
    deferredReviewMode: false,
    phase: "idle" as ContinuousApprovalPhase,
    drawerVisible: false,
    countdownTarget: null as ApprovalQueueEntry | null,
    countdownRemainingMs: 0,
    countdownPaused: false,
    countdownPauseReason: "",
    sameRecordNextNodeLabel: "",
    sameRecordNextStepSignal: 0,
    autoSkippedCount: 0,
    statusMessage: "",
    errorMessage: "",
    remainingGlobalCount: 0,
    remainingGlobalItems: [] as WorkItemReadModel[]
  }),
  getters: {
    totalCount: (state): number => state.entries.length,
    pendingEntries: (state): ApprovalQueueEntry[] =>
      state.entries.filter((entry) => (entry.status ?? "pending") === "pending"),
    deferredEntries: (state): ApprovalQueueEntry[] =>
      state.entries.filter((entry) => entry.status === "deferred"),
    completedEntries: (state): ApprovalQueueEntry[] =>
      state.entries.filter(
        (entry) => entry.status === "completed" || entry.status === "skipped_external"
      ),
    handledCount(): number {
      return this.completedEntries.length;
    },
    remainingActiveCount(): number {
      return this.pendingEntries.length + this.deferredEntries.length;
    },
    currentEntry: (state): ApprovalQueueEntry | null =>
      state.currentId ? state.entries.find((entry) => entry.id === state.currentId) ?? null : null,
    viewingEntry: (state): ApprovalQueueEntry | null =>
      state.viewingEntryId
        ? state.entries.find((entry) => entry.id === state.viewingEntryId) ?? null
        : null,
    nextActionableEntry(): ApprovalQueueEntry | null {
      if (this.pendingEntries.length > 0) {
        return this.pendingEntries[0] ?? null;
      }
      if (this.deferredEntries.length > 0) {
        return this.deferredEntries[0] ?? null;
      }
      return null;
    },
    nextActionableIndex1Based(): number {
      const target = this.nextActionableEntry;
      if (!target) return 0;
      const idx = this.entries.findIndex((entry) => entry.id === target.id);
      return idx >= 0 ? idx + 1 : 0;
    },
    canSkipCurrent(): boolean {
      if (!this.active) return false;
      if (
        this.phase === "checking" ||
        this.phase === "completed" ||
        this.phase === "deferred_summary" ||
        this.phase === "viewing_completed"
      ) {
        return false;
      }
      const entry = this.currentEntry;
      return Boolean(entry && (entry.status === "pending" || entry.status === "deferred"));
    }
  },
  actions: {
    bindRouter(router: ContinuousApprovalRouterLike | null, scrollResetFn?: () => void) {
      const runtime = getRuntime(this);
      runtime.router = router;
      if (scrollResetFn) {
        runtime.scrollResetFn = scrollResetFn;
      }
    },

    persistSession() {
      if (!this.active || !this.userId) {
        clearApprovalQueueEntries({ notifyListeners: false });
        return;
      }
      saveContinuousApprovalSession({
        version: 2,
        batchId: this.batchId,
        userId: this.userId,
        filterSummary: this.filterSummary,
        createdAt: this.createdAt || Date.now(),
        entries: this.entries,
        currentId: this.currentId,
        deferredReviewMode: this.deferredReviewMode
      });
    },

    resetSession(options: { clearStorage?: boolean } = {}) {
      const runtime = getRuntime(this);
      runtime.generation += 1;
      runtime.navigating = false;
      runtime.modalCountdownHolds.clear();
      clearCountdownTimer(runtime);
      runtime.lastErrorRetryKind = null;
      runtime.lastCompletionContext = null;
      runtime.lastCompletionUserId = "";

      this.active = false;
      this.batchId = "";
      this.userId = "";
      this.filterSummary = "";
      this.createdAt = 0;
      this.entries = [];
      this.currentId = null;
      this.viewingEntryId = null;
      this.deferredReviewMode = false;
      this.phase = "idle";
      this.drawerVisible = false;
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.sameRecordNextNodeLabel = "";
      this.autoSkippedCount = 0;
      this.statusMessage = "";
      this.errorMessage = "";
      this.remainingGlobalCount = 0;
      this.remainingGlobalItems = [];

      if (options.clearStorage !== false) {
        clearApprovalQueueEntries({ notifyListeners: false });
      }
    },

    hydrateFromStorage(userId: string): boolean {
      const normalizedUserId = userId.trim();
      if (!normalizedUserId) return false;
      const saved = readContinuousApprovalSession(normalizedUserId);
      if (!saved || !saved.entries.length) return false;
      this.active = true;
      this.batchId = saved.batchId;
      this.userId = saved.userId;
      this.filterSummary = saved.filterSummary;
      this.createdAt = saved.createdAt;
      this.entries = saved.entries.map((entry) => ({
        ...entry,
        canonicalPath: entry.canonicalPath || normalizeQueuePath(entry.targetPath),
        status: entry.status ?? "pending"
      }));
      this.currentId = saved.currentId ?? this.entries[0]?.id ?? null;
      this.viewingEntryId = null;
      this.deferredReviewMode = saved.deferredReviewMode;
      this.phase = "reviewing";
      return true;
    },

    async navigateToTarget(
      target: RouteLocationRaw,
      options: {
        router?: ContinuousApprovalRouterLike | null;
        checkUnsaved?: boolean;
        confirmLeave?: () => boolean | Promise<boolean>;
      } = {}
    ): Promise<boolean> {
      const runtime = getRuntime(this);
      const router = options.router ?? runtime.router;
      if (!router) return false;

      let releaseBypass: () => void = () => undefined;
      if (options.checkUnsaved) {
        const prepared = await confirmAndPrepareContinuousApprovalNavigation({
          confirmLeave: options.confirmLeave
        });
        if (!prepared.allowed) {
          return false;
        }
        releaseBypass = prepared.releaseBypass;
      }

      runtime.internalNavigationCount += 1;
      try {
        const failure = await router.push(target);
        if (isBlockingNavigationFailure(failure)) {
          return false;
        }
        runtime.scrollResetFn();
        return true;
      } catch {
        return false;
      } finally {
        runtime.internalNavigationCount = Math.max(0, runtime.internalNavigationCount - 1);
        releaseBypass();
      }
    },

    async startBatch(params: {
      items: readonly WorkItemReadModel[];
      userId: string;
      filterSummary?: string;
      router?: ContinuousApprovalRouterLike | null;
    }): Promise<boolean> {
      const normalizedUserId = params.userId.trim();
      if (!normalizedUserId) return false;
      const eligible = params.items.filter(isEligibleForContinuousApproval);
      if (!eligible.length) return false;

      const entries = eligible.map(workItemToQueueEntry);
      const first = entries[0]!;
      const runtime = getRuntime(this);
      const router = params.router ?? runtime.router;

      runtime.generation += 1;
      runtime.navigating = false;
      clearCountdownTimer(runtime);
      runtime.lastErrorRetryKind = null;
      runtime.lastCompletionContext = null;

      this.active = true;
      this.batchId = createBatchId();
      this.userId = normalizedUserId;
      this.filterSummary = params.filterSummary?.trim() ?? "";
      this.createdAt = Date.now();
      this.entries = entries;
      this.currentId = first.id;
      this.viewingEntryId = null;
      this.deferredReviewMode = false;
      this.phase = "reviewing";
      this.drawerVisible = false;
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.sameRecordNextNodeLabel = "";
      this.autoSkippedCount = 0;
      this.statusMessage = "";
      this.errorMessage = "";
      this.remainingGlobalCount = 0;
      this.remainingGlobalItems = [];
      this.persistSession();

      if (router) {
        const moved = await this.navigateToTarget(appendApprovalQueueQuery(first.targetPath), {
          router,
          checkUnsaved: false
        });
        if (!moved) {
          this.resetSession({ clearStorage: true });
          return false;
        }
      }
      return true;
    },

    async syncWithRoute(params: {
      path: string;
      fullPath: string;
      query: Record<string, unknown> | LocationQuery;
      hash?: string;
      userId?: string | null;
      router?: ContinuousApprovalRouterLike | null;
    }): Promise<void> {
      const runtime = getRuntime(this);
      const router = params.router ?? runtime.router;
      const userId = params.userId?.trim() ?? "";
      const hasQueueFlag = isContinuousApprovalQuery(params.query);

      if (!userId) {
        if (this.active) {
          this.resetSession({ clearStorage: true });
        }
        return;
      }

      if (this.active && this.userId !== userId) {
        this.resetSession({ clearStorage: true });
      }

      if (!this.active && hasQueueFlag) {
        const hydrated = this.hydrateFromStorage(userId);
        if (!hydrated) {
          // 复制带 approvalQueue=1 的链接到无队列的新标签页：静默剥离参数，退回普通详情页
          if (router) {
            await router.replace(
              stripApprovalQueueQuery({
                path: params.path,
                query: params.query,
                hash: params.hash
              })
            );
          }
          return;
        }
      }

      if (!this.active) {
        return;
      }

      if (!hasQueueFlag) {
        // 用户通过菜单或后退离开了连审链路，退出当前连审会话
        this.resetSession({ clearStorage: true });
        return;
      }

      if (runtime.internalNavigationCount > 0) {
        // 由本 store 发起的 router.push 回声：状态转移由调用方在导航落定后原子提交，不抢先递增代数或覆写游标
        return;
      }

      const routeKey = normalizeQueuePath(params.fullPath);
      const current = this.currentEntry;
      const matched =
        (current && (current.canonicalPath || normalizeQueuePath(current.targetPath)) === routeKey
          ? current
          : null) ??
        this.entries.find(
          (entry) => (entry.canonicalPath || normalizeQueuePath(entry.targetPath)) === routeKey
        ) ??
        null;

      if (!matched) {
        return;
      }

      if (matched.status === "completed" || matched.status === "skipped_external") {
        // 浏览器后退回到已处理单据：递增代数拦截旧单异步回写，禁止自动跳走，顶部展示复查状态
        runtime.generation += 1;
        clearCountdownTimer(runtime);
        this.countdownTarget = null;
        this.countdownRemainingMs = 0;
        this.countdownPaused = false;
        this.countdownPauseReason = "";
        this.viewingEntryId = matched.id;
        this.phase = "viewing_completed";
        return;
      }

      this.viewingEntryId = null;
      if (matched.id !== this.currentId) {
        runtime.generation += 1;
        clearCountdownTimer(runtime);
        this.countdownTarget = null;
        this.countdownRemainingMs = 0;
        this.countdownPaused = false;
        this.countdownPauseReason = "";
        this.sameRecordNextNodeLabel = "";
        this.currentId = matched.id;
        this.phase = "reviewing";
        this.persistSession();
      } else if (this.phase === "viewing_completed") {
        this.phase = "reviewing";
      }
    },

    async fetchFreshWorkItems(userId: string): Promise<WorkItemsReadModel> {
      if (getActiveStoreRegistry()) {
        return useWorkItemsStore().load(userId, fetchWorkItems, { force: true, fresh: true });
      }
      return fetchWorkItems({ fresh: true });
    },

    pruneEntriesAgainstFresh(
      freshById: Map<string, WorkItemReadModel>,
      includeDeferred: boolean
    ): number {
      let skippedCount = 0;
      for (const entry of this.entries) {
        const status = entry.status ?? "pending";
        if (status !== "pending" && !(includeDeferred && status === "deferred")) {
          continue;
        }
        const live = freshById.get(entry.id);
        if (!live) {
          entry.status = "skipped_external";
          skippedCount += 1;
        } else {
          entry.currentNode = live.currentNode?.trim() || entry.currentNode;
          entry.dutyStepKey = live.dutyStepKey?.trim() || entry.dutyStepKey;
          entry.nodeIndex = typeof live.nodeIndex === "number" ? live.nodeIndex : entry.nodeIndex;
          entry.targetPath = live.targetPath.trim() || entry.targetPath;
          entry.canonicalPath = normalizeQueuePath(entry.targetPath);
          entry.projectName = live.projectName?.trim() || entry.projectName;
          entry.summary = live.summary?.trim() || live.title?.trim() || entry.summary;
          entry.payerName = live.payerName?.trim() || live.signingParty?.trim() || entry.payerName;
          entry.payeeName = live.payeeName?.trim() || entry.payeeName;
          entry.amountText = live.amountText?.trim() || entry.amountText;
          entry.actionGroup = live.actionGroup ?? entry.actionGroup;
        }
      }
      return skippedCount;
    },

    startCountdown(target: ApprovalQueueEntry, durationMs = CONTINUOUS_APPROVAL_COUNTDOWN_MS) {
      const runtime = getRuntime(this);
      clearCountdownTimer(runtime);

      this.countdownTarget = target;
      this.countdownRemainingMs = durationMs;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.phase = "countdown";

      if (typeof document !== "undefined" && document.hidden) {
        this.pauseCountdown("页面已切至后台，自动跳转已暂停");
        return;
      }
      if (this.drawerVisible) {
        this.pauseCountdown(DRAWER_PAUSE_REASON);
        return;
      }
      const activeModalReason = getActiveModalHoldReason(runtime);
      if (activeModalReason) {
        this.pauseCountdown(activeModalReason);
        return;
      }

      const myGeneration = runtime.generation;
      runtime.countdownStartedAt = Date.now();
      runtime.countdownTimer = setTimeout(() => {
        runtime.countdownTimer = null;
        if (
          myGeneration !== runtime.generation ||
          !this.active ||
          this.phase !== "countdown" ||
          this.countdownPaused ||
          !this.countdownTarget
        ) {
          return;
        }
        void this.executeCountdownJump(myGeneration);
      }, durationMs);
    },

    async executeCountdownJump(expectedGeneration: number): Promise<boolean> {
      const runtime = getRuntime(this);
      const target = this.countdownTarget;
      if (
        runtime.navigating ||
        expectedGeneration !== runtime.generation ||
        !this.active ||
        this.phase !== "countdown" ||
        this.countdownPaused ||
        !target
      ) {
        return false;
      }
      const liveTarget = this.entries.find((entry) => entry.id === target.id) ?? target;
      const liveStatus = liveTarget.status ?? "pending";
      const targetStillActionable =
        liveStatus === "pending" || (this.deferredReviewMode && liveStatus === "deferred");
      if (!targetStillActionable) {
        runtime.generation += 1;
        clearCountdownTimer(runtime);
        this.countdownTarget = null;
        this.countdownRemainingMs = 0;
        this.countdownPaused = false;
        this.countdownPauseReason = "";
        const nextPending = this.pendingEntries[0] ?? null;
        if (nextPending) {
          this.startCountdown(nextPending);
        } else if (this.deferredEntries.length > 0) {
          if (this.deferredReviewMode) {
            this.startCountdown(this.deferredEntries[0]!);
          } else {
            this.phase = "deferred_summary";
          }
        } else {
          this.phase = "completed";
        }
        this.persistSession();
        return false;
      }
      const activeModalReason = getActiveModalHoldReason(runtime);
      if (activeModalReason) {
        this.pauseCountdown(activeModalReason);
        return false;
      }
      if (typeof document !== "undefined" && document.hidden) {
        this.pauseCountdown("页面已切至后台，自动跳转已暂停");
        return false;
      }

      clearCountdownTimer(runtime);
      const jumpGeneration = ++runtime.generation;
      runtime.navigating = true;
      let moved = false;
      try {
        moved = await this.navigateToTarget(appendApprovalQueueQuery(target.targetPath), {
          checkUnsaved: false
        });
      } finally {
        runtime.navigating = false;
      }
      if (jumpGeneration !== runtime.generation || !this.active) {
        return false;
      }
      if (!moved) {
        this.countdownTarget = target;
        this.countdownPaused = true;
        this.countdownPauseReason = "页面阻止了自动切换，您可处理后手动前往下一条";
        return false;
      }

      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.currentId = target.id;
      this.viewingEntryId = null;
      this.phase = "reviewing";
      this.sameRecordNextNodeLabel = "";
      this.persistSession();
      return true;
    },

    acquireModalCountdownHold(reason = DEFAULT_MODAL_HOLD_REASON): () => void {
      const runtime = getRuntime(this);
      const token = Symbol("modal-countdown-hold");
      const normalizedReason = reason.trim() || DEFAULT_MODAL_HOLD_REASON;
      runtime.modalCountdownHolds.set(token, normalizedReason);
      if (this.phase === "countdown" && !this.countdownPaused) {
        this.pauseCountdown(normalizedReason);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        runtime.modalCountdownHolds.delete(token);
        if (
          this.phase === "countdown" &&
          this.countdownPaused &&
          this.countdownPauseReason === normalizedReason
        ) {
          this.countdownPauseReason =
            getActiveModalHoldReason(runtime) ??
            (this.drawerVisible ? DRAWER_PAUSE_REASON : MANUAL_PAUSE_FALLBACK_REASON);
        }
      };
    },

    pauseCountdown(reason: string) {
      const runtime = getRuntime(this);
      if (this.phase !== "countdown") return;
      if (runtime.countdownTimer !== null) {
        const elapsed = runtime.countdownStartedAt ? Date.now() - runtime.countdownStartedAt : 0;
        this.countdownRemainingMs = Math.max(200, this.countdownRemainingMs - elapsed);
        clearCountdownTimer(runtime);
      }
      this.countdownPaused = true;
      this.countdownPauseReason = reason;
    },

    resumeCountdown() {
      if (this.phase !== "countdown" || !this.countdownPaused || !this.countdownTarget) return;
      const runtime = getRuntime(this);
      const activeModalReason = getActiveModalHoldReason(runtime);
      if (activeModalReason) {
        this.countdownPauseReason = activeModalReason;
        return;
      }
      this.startCountdown(
        this.countdownTarget,
        Math.max(200, this.countdownRemainingMs || CONTINUOUS_APPROVAL_COUNTDOWN_MS)
      );
    },

    cancelCountdown(reason = "已留在本页") {
      const runtime = getRuntime(this);
      runtime.generation += 1;
      clearCountdownTimer(runtime);
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      if (this.phase === "countdown") {
        const current = this.currentEntry;
        const currentCompleted = Boolean(
          current && (current.status === "completed" || current.status === "skipped_external")
        );
        if (currentCompleted && current) {
          this.viewingEntryId = current.id;
          this.phase = "viewing_completed";
        } else {
          this.phase = "reviewing";
        }
        this.statusMessage = reason;
      }
    },

    async goToCountdownTargetNow(): Promise<boolean> {
      const runtime = getRuntime(this);
      const target = this.countdownTarget;
      if (runtime.navigating || !this.active || !target) return false;
      const activeModalReason = getActiveModalHoldReason(runtime);
      if (activeModalReason) {
        this.pauseCountdown(activeModalReason);
        return false;
      }
      clearCountdownTimer(runtime);
      const myGeneration = runtime.generation;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.phase = "countdown";
      return this.executeCountdownJump(myGeneration);
    },

    openDrawer() {
      if (!this.active) return;
      if (this.phase === "countdown" && !this.countdownPaused) {
        this.pauseCountdown(DRAWER_PAUSE_REASON);
      }
      this.drawerVisible = true;
    },

    closeDrawer() {
      this.drawerVisible = false;
      if (
        this.phase === "countdown" &&
        this.countdownPaused &&
        this.countdownPauseReason === DRAWER_PAUSE_REASON
      ) {
        const runtime = getRuntime(this);
        this.countdownPauseReason =
          getActiveModalHoldReason(runtime) ?? MANUAL_PAUSE_FALLBACK_REASON;
      }
    },

    handleVisibilityChange(hidden: boolean) {
      if (hidden && this.phase === "countdown" && !this.countdownPaused) {
        this.pauseCountdown("页面已切至后台，自动跳转已暂停");
      }
    },

    handleDownloadTriggered() {
      if (this.phase === "countdown") {
        this.cancelCountdown("正在下载附件，已取消自动跳转");
      }
    },

    handleScreenLockOrSessionExpired() {
      this.drawerVisible = false;
      if (this.phase === "countdown") {
        this.cancelCountdown("屏幕已锁定，已取消自动跳转");
      }
    },

    dismissNotice() {
      this.statusMessage = "";
      this.autoSkippedCount = 0;
      if (this.phase === "same_record_next") {
        this.phase = "reviewing";
        this.sameRecordNextNodeLabel = "";
      }
    },

    async notifyActionCompleted(
      context: ContinuousApprovalCompletionContext = {},
      options: { userId?: string | null } = {}
    ): Promise<void> {
      const resolvedUserId = (options.userId ?? this.userId ?? "").trim();
      const routePath = context.routeFullPath ?? "";

      if (resolvedUserId) {
        broadcastWorkItemsMutated(resolvedUserId, routePath);
      }

      if (!this.active) {
        if (resolvedUserId) {
          try {
            await this.fetchFreshWorkItems(resolvedUserId);
          } catch {
            // Keep ordinary detail completion resilient when background refresh fails.
          }
        }
        return;
      }

      const runtime = getRuntime(this);
      const myGeneration = ++runtime.generation;
      const capturedBatchId = this.batchId;
      const capturedUserId = resolvedUserId || this.userId;
      const capturedCurrentId = this.currentId;

      clearCountdownTimer(runtime);
      runtime.lastCompletionContext = { ...context };
      runtime.lastCompletionUserId = capturedUserId;
      runtime.lastErrorRetryKind = null;

      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";
      this.sameRecordNextNodeLabel = "";
      this.autoSkippedCount = 0;
      this.statusMessage = "";
      this.errorMessage = "";
      this.phase = "checking";

      let fresh: WorkItemsReadModel;
      try {
        fresh = await this.fetchFreshWorkItems(capturedUserId);
      } catch (error) {
        if (
          myGeneration !== runtime.generation ||
          !this.active ||
          this.batchId !== capturedBatchId ||
          this.userId !== capturedUserId
        ) {
          return;
        }
        // P0-3 修复：弱网/异常绝不误报全部完成，展示错误态与「重试核对」
        runtime.lastErrorRetryKind = "completion";
        this.phase = "error";
        this.errorMessage = formatUnknownApiError(error, "核对最新待办队列失败，请重试");
        return;
      }

      if (
        myGeneration !== runtime.generation ||
        !this.active ||
        this.batchId !== capturedBatchId ||
        this.userId !== capturedUserId
      ) {
        return;
      }

      const freshPending = (fresh?.approvalCenter?.pendingApproval ?? []).filter(
        isEligibleForContinuousApproval
      );
      const freshById = new Map(freshPending.map((item) => [item.id, item]));
      const currentEntry =
        (capturedCurrentId
          ? this.entries.find((entry) => entry.id === capturedCurrentId)
          : null) ??
        (context.workItemId
          ? this.entries.find((entry) => entry.id === context.workItemId)
          : null) ??
        null;

      // 1) 兼岗/本单下一环节判定：命中则留本单不跳走
      const batchEntryIds = new Set(this.entries.map((entry) => entry.id));
      const sameRecordNext = findSameRecordNextWorkItem(currentEntry, freshPending, {
        workItemId: context.workItemId,
        businessType: context.businessType,
        businessId: context.businessId,
        batchEntryIds
      });
      if (sameRecordNext) {
        const existingOtherEntry = this.entries.find(
          (entry) => entry.id === sameRecordNext.id && entry !== currentEntry
        );
        if (existingOtherEntry) {
          if (
            currentEntry &&
            (currentEntry.status === "pending" || currentEntry.status === "deferred")
          ) {
            currentEntry.status = "completed";
          }
          existingOtherEntry.title =
            sameRecordNext.summary?.trim() || sameRecordNext.title?.trim() || existingOtherEntry.title;
          existingOtherEntry.targetPath =
            sameRecordNext.targetPath.trim() || existingOtherEntry.targetPath;
          existingOtherEntry.canonicalPath = normalizeQueuePath(existingOtherEntry.targetPath);
          existingOtherEntry.currentNode =
            sameRecordNext.currentNode?.trim() || existingOtherEntry.currentNode;
          existingOtherEntry.dutyStepKey = sameRecordNext.dutyStepKey?.trim() || undefined;
          existingOtherEntry.nodeIndex =
            typeof sameRecordNext.nodeIndex === "number" ? sameRecordNext.nodeIndex : undefined;
          existingOtherEntry.amountText =
            sameRecordNext.amountText?.trim() || existingOtherEntry.amountText;
          existingOtherEntry.actionGroup =
            sameRecordNext.actionGroup ?? existingOtherEntry.actionGroup;
          existingOtherEntry.status = "pending";
        } else if (currentEntry) {
          currentEntry.id = sameRecordNext.id;
          currentEntry.title =
            sameRecordNext.summary?.trim() || sameRecordNext.title?.trim() || currentEntry.title;
          currentEntry.targetPath = sameRecordNext.targetPath.trim() || currentEntry.targetPath;
          currentEntry.canonicalPath = normalizeQueuePath(currentEntry.targetPath);
          currentEntry.currentNode = sameRecordNext.currentNode?.trim() || currentEntry.currentNode;
          currentEntry.dutyStepKey = sameRecordNext.dutyStepKey?.trim() || undefined;
          currentEntry.nodeIndex =
            typeof sameRecordNext.nodeIndex === "number" ? sameRecordNext.nodeIndex : undefined;
          currentEntry.amountText = sameRecordNext.amountText?.trim() || currentEntry.amountText;
          currentEntry.actionGroup = sameRecordNext.actionGroup ?? currentEntry.actionGroup;
          currentEntry.status = "pending";
        }
        this.currentId = sameRecordNext.id;
        this.viewingEntryId = null;
        this.sameRecordNextNodeLabel =
          sameRecordNext.currentNode?.trim() || sameRecordNext.nextAction?.trim() || "下一节点";
        this.sameRecordNextStepSignal += 1;
        this.statusMessage = `本单下一节点仍需您继续办理（${this.sameRecordNextNodeLabel}）`;
        this.phase = "same_record_next";
        this.persistSession();
        return;
      }

      // 2) 当前单据已完成，标记 completed
      if (currentEntry && (currentEntry.status === "pending" || currentEntry.status === "deferred")) {
        currentEntry.status = "completed";
      }

      // 3) 切下一条前一次性剔除已被他人抢先办结/撤回的失效项
      const hasPendingBeforePrune = this.entries.some((entry) => entry.status === "pending");
      const shouldAlsoPruneDeferred = this.deferredReviewMode || !hasPendingBeforePrune;
      let skippedExternal = this.pruneEntriesAgainstFresh(freshById, shouldAlsoPruneDeferred);
      // 如果裁剪后主队列空了但之前未裁剪已暂缓项，立即顺便裁剪已暂缓项，避免进入空的暂缓汇总态
      if (!shouldAlsoPruneDeferred && this.pendingEntries.length === 0 && this.deferredEntries.length > 0) {
        skippedExternal += this.pruneEntriesAgainstFresh(freshById, true);
      }

      if (skippedExternal > 0) {
        this.autoSkippedCount = skippedExternal;
        this.statusMessage = `已自动跳过 ${skippedExternal} 条已被他人办理或撤回的待办`;
      }

      this.persistSession();

      // 4) 决策下一步：2.5s 倒计时 / 暂缓汇总转折态 / 全部完成态
      const nextPending = this.pendingEntries[0] ?? null;
      if (nextPending) {
        this.startCountdown(nextPending);
        return;
      }

      const remainingDeferred = this.deferredEntries;
      if (remainingDeferred.length > 0) {
        if (this.deferredReviewMode) {
          this.startCountdown(remainingDeferred[0]!);
        } else {
          this.phase = "deferred_summary";
        }
        return;
      }

      // 本批审完：统计全站仍有其余可连审待办（不含已排除类型）
      this.remainingGlobalItems = freshPending;
      this.remainingGlobalCount = freshPending.length;
      this.phase = "completed";
      this.persistSession();
    },

    async retryVerification(): Promise<void> {
      const runtime = getRuntime(this);
      if (!this.active) return;
      if (runtime.lastErrorRetryKind === "deferred_review") {
        await this.startDeferredReview();
        return;
      }
      await this.notifyActionCompleted(runtime.lastCompletionContext ?? {}, {
        userId: runtime.lastCompletionUserId || this.userId
      });
    },

    async skipCurrentToDeferred(options: {
      router?: ContinuousApprovalRouterLike | null;
      confirmLeave?: () => boolean | Promise<boolean>;
    } = {}): Promise<boolean> {
      if (!this.active || !this.canSkipCurrent) return false;
      const entry = this.currentEntry;
      if (!entry) return false;

      const runtime = getRuntime(this);
      const myGeneration = ++runtime.generation;
      clearCountdownTimer(runtime);
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";

      const previousEntries = this.entries.map((item) => ({ ...item }));
      const previousCurrentId = this.currentId;
      const previousPhase = this.phase;

      // 计算目标：先找除当前项外的下一条 pending；若已在暂缓回溯模式且还有其他暂缓项则切下一条暂缓项
      const otherPending = this.entries.filter(
        (item) => item.id !== entry.id && (item.status ?? "pending") === "pending"
      );
      const otherDeferred = this.entries.filter(
        (item) => item.id !== entry.id && item.status === "deferred"
      );

      const nextTarget =
        otherPending[0] ?? (this.deferredReviewMode ? otherDeferred[0] ?? null : null);

      if (nextTarget) {
        const moved = await this.navigateToTarget(appendApprovalQueueQuery(nextTarget.targetPath), {
          router: options.router,
          checkUnsaved: true,
          confirmLeave: options.confirmLeave
        });
        if (!moved || myGeneration !== runtime.generation || !this.active) {
          return false;
        }
        // 仅在导航无失败后推进队列并移至队尾
        const rest = this.entries.filter((item) => item.id !== entry.id);
        this.entries = [...rest, { ...entry, status: "deferred" }];
        this.currentId = nextTarget.id;
        this.viewingEntryId = null;
        this.phase = "reviewing";
        this.sameRecordNextNodeLabel = "";
        this.statusMessage = `已暂缓「${entry.title}」并移至队尾`;
        this.persistSession();
        return true;
      }

      // 最后 1 条或全员均已跳过：若当前页有未提交草稿先弹窗确认，再进入「暂缓汇总转折态」杜绝死循环
      const prepared = await confirmAndPrepareContinuousApprovalNavigation({
        confirmLeave: options.confirmLeave
      });
      if (!prepared.allowed || myGeneration !== runtime.generation || !this.active) {
        if (myGeneration === runtime.generation && this.active) {
          this.entries = previousEntries;
          this.currentId = previousCurrentId;
          this.phase = previousPhase;
        }
        prepared.releaseBypass();
        return false;
      }
      prepared.releaseBypass();

      const rest = this.entries.filter((item) => item.id !== entry.id);
      this.entries = [...rest, { ...entry, status: "deferred" }];
      this.viewingEntryId = null;
      this.phase = "deferred_summary";
      this.sameRecordNextNodeLabel = "";
      this.statusMessage = `本批剩余 ${this.deferredEntries.length} 条已暂缓待办`;
      this.persistSession();
      return true;
    },

    async startDeferredReview(options: {
      router?: ContinuousApprovalRouterLike | null;
      confirmLeave?: () => boolean | Promise<boolean>;
    } = {}): Promise<boolean> {
      if (!this.active) return false;
      const runtime = getRuntime(this);
      const myGeneration = ++runtime.generation;
      const capturedBatchId = this.batchId;
      const capturedUserId = this.userId;

      clearCountdownTimer(runtime);
      runtime.lastErrorRetryKind = null;
      this.phase = "checking";
      this.errorMessage = "";
      this.statusMessage = "";

      let fresh: WorkItemsReadModel;
      try {
        fresh = await this.fetchFreshWorkItems(capturedUserId);
      } catch (error) {
        if (myGeneration !== runtime.generation || !this.active || this.batchId !== capturedBatchId) {
          return false;
        }
        runtime.lastErrorRetryKind = "deferred_review";
        this.phase = "error";
        this.errorMessage = formatUnknownApiError(error, "核对已暂缓待办失败，请重试");
        return false;
      }

      if (myGeneration !== runtime.generation || !this.active || this.batchId !== capturedBatchId) {
        return false;
      }

      const freshPending = (fresh?.approvalCenter?.pendingApproval ?? []).filter(
        isEligibleForContinuousApproval
      );
      const freshById = new Map(freshPending.map((item) => [item.id, item]));
      const skippedExternal = this.pruneEntriesAgainstFresh(freshById, true);
      if (skippedExternal > 0) {
        this.autoSkippedCount = skippedExternal;
        this.statusMessage = `已自动跳过 ${skippedExternal} 条已被他人办理或撤回的待办`;
      }

      const liveDeferred = this.deferredEntries;
      if (!liveDeferred.length) {
        this.remainingGlobalItems = freshPending;
        this.remainingGlobalCount = freshPending.length;
        this.phase = "completed";
        this.persistSession();
        return true;
      }

      const target = liveDeferred[0]!;
      const moved = await this.navigateToTarget(appendApprovalQueueQuery(target.targetPath), {
        router: options.router,
        checkUnsaved: true,
        confirmLeave: options.confirmLeave
      });
      if (myGeneration !== runtime.generation || !this.active || this.batchId !== capturedBatchId) {
        return false;
      }
      if (!moved) {
        this.phase = "deferred_summary";
        this.persistSession();
        return false;
      }

      this.deferredReviewMode = true;
      this.currentId = target.id;
      this.viewingEntryId = null;
      this.phase = "reviewing";
      this.sameRecordNextNodeLabel = "";
      this.persistSession();
      return true;
    },

    async jumpToEntry(
      entryId: string,
      options: {
        router?: ContinuousApprovalRouterLike | null;
        confirmLeave?: () => boolean | Promise<boolean>;
      } = {}
    ): Promise<boolean> {
      if (!this.active) return false;
      const target = this.entries.find((entry) => entry.id === entryId);
      if (!target) return false;

      const runtime = getRuntime(this);
      const myGeneration = ++runtime.generation;
      clearCountdownTimer(runtime);
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";

      const moved = await this.navigateToTarget(appendApprovalQueueQuery(target.targetPath), {
        router: options.router,
        checkUnsaved: true,
        confirmLeave: options.confirmLeave
      });
      if (!moved || myGeneration !== runtime.generation || !this.active) {
        return false;
      }

      this.drawerVisible = false;
      this.sameRecordNextNodeLabel = "";
      if (target.status === "completed" || target.status === "skipped_external") {
        this.viewingEntryId = target.id;
        this.phase = "viewing_completed";
      } else {
        this.currentId = target.id;
        this.viewingEntryId = null;
        this.phase = "reviewing";
      }
      this.persistSession();
      return true;
    },

    async jumpToNextActionable(options: {
      router?: ContinuousApprovalRouterLike | null;
      confirmLeave?: () => boolean | Promise<boolean>;
    } = {}): Promise<boolean> {
      const target = this.nextActionableEntry;
      if (!target) {
        return this.exitBatch(options);
      }
      return this.jumpToEntry(target.id, options);
    },

    async continueRemainingGlobalBatch(options: {
      router?: ContinuousApprovalRouterLike | null;
    } = {}): Promise<boolean> {
      if (!this.remainingGlobalItems.length || !this.userId) return false;
      return this.startBatch({
        items: this.remainingGlobalItems,
        userId: this.userId,
        filterSummary: "",
        router: options.router
      });
    },

    async exitBatch(options: {
      router?: ContinuousApprovalRouterLike | null;
      confirmLeave?: () => boolean | Promise<boolean>;
    } = {}): Promise<boolean> {
      const runtime = getRuntime(this);
      runtime.generation += 1;
      clearCountdownTimer(runtime);
      this.countdownTarget = null;
      this.countdownRemainingMs = 0;
      this.countdownPaused = false;
      this.countdownPauseReason = "";

      const router = options.router ?? runtime.router;
      if (router) {
        const moved = await this.navigateToTarget("/审批中心", {
          router,
          checkUnsaved: true,
          confirmLeave: options.confirmLeave
        });
        if (!moved) {
          return false;
        }
      }
      this.resetSession({ clearStorage: true });
      return true;
    },

    /**
     * 供业务页在审批/复核接口报错时调用：
     * 收到 400/403/409 时强刷 ?fresh=1，仅当确认当前待办已不在本人待办列表中时，
     * 才轻提示自动跳过；否则停留在当前页，返回原始错误信息（绝不把密码错/漏填意见误跳走）。
     */
    async handleActionErrorAndCheckStolen(
      error: unknown,
      context: ContinuousApprovalCompletionContext = {}
    ): Promise<HandleActionErrorResult> {
      const fallbackMessage = formatUnknownApiError(error, "操作失败");
      if (isPasswordFieldErrorCode(extractApiErrorCode(error))) {
        return { handledAsStolen: false, errorMessage: fallbackMessage };
      }
      const status = extractHttpStatus(error);
      if (!this.active || status === null || !STOLEN_CHECK_HTTP_STATUSES.has(status)) {
        return { handledAsStolen: false, errorMessage: fallbackMessage };
      }

      const runtime = getRuntime(this);
      const myGeneration = ++runtime.generation;
      const capturedBatchId = this.batchId;
      const capturedUserId = this.userId;

      let fresh: WorkItemsReadModel;
      try {
        fresh = await this.fetchFreshWorkItems(capturedUserId);
      } catch {
        return { handledAsStolen: false, errorMessage: fallbackMessage };
      }

      if (myGeneration !== runtime.generation || !this.active || this.batchId !== capturedBatchId) {
        return { handledAsStolen: false, errorMessage: fallbackMessage };
      }

      const freshPending = (fresh?.approvalCenter?.pendingApproval ?? []).filter(
        isEligibleForContinuousApproval
      );
      const currentEntry = this.currentEntry;
      const batchEntryIds = new Set(this.entries.map((entry) => entry.id));
      const stillMine = findSameRecordNextWorkItem(currentEntry, freshPending, {
        workItemId: context.workItemId,
        businessType: context.businessType,
        businessId: context.businessId,
        batchEntryIds
      });

      if (stillMine) {
        return { handledAsStolen: false, errorMessage: fallbackMessage };
      }

      if (currentEntry && (currentEntry.status === "pending" || currentEntry.status === "deferred")) {
        currentEntry.status = "skipped_external";
      }
      const freshById = new Map(freshPending.map((item) => [item.id, item]));
      const hasPendingBeforePrune = this.entries.some((entry) => (entry.status ?? "pending") === "pending");
      const shouldAlsoPruneDeferred = this.deferredReviewMode || !hasPendingBeforePrune;
      let extraSkipped = this.pruneEntriesAgainstFresh(freshById, shouldAlsoPruneDeferred);
      if (!shouldAlsoPruneDeferred && this.pendingEntries.length === 0 && this.deferredEntries.length > 0) {
        extraSkipped += this.pruneEntriesAgainstFresh(freshById, true);
      }
      const totalSkipped = 1 + extraSkipped;
      this.autoSkippedCount = totalSkipped;
      const stolenNotice =
        totalSkipped > 1
          ? `当前待办及另外 ${extraSkipped} 条已被他人办理或撤回，已为您自动跳过`
          : "该待办已被他人办理或撤回，已为您自动跳过";
      this.statusMessage = stolenNotice;
      this.persistSession();

      const nextPending = this.pendingEntries[0] ?? null;
      if (nextPending) {
        this.startCountdown(nextPending);
      } else if (this.deferredEntries.length > 0) {
        if (this.deferredReviewMode) {
          this.startCountdown(this.deferredEntries[0]!);
        } else {
          this.phase = "deferred_summary";
        }
      } else {
        this.remainingGlobalItems = freshPending;
        this.remainingGlobalCount = freshPending.length;
        this.phase = "completed";
        this.persistSession();
      }

      return { handledAsStolen: true, errorMessage: stolenNotice };
    },

    async handleCrossTabWorkItemsMutated(): Promise<void> {
      if (!this.active || !this.userId || this.phase === "checking" || this.phase === "completed") {
        return;
      }
      const runtime = getRuntime(this);
      const capturedBatchId = this.batchId;
      const capturedUserId = this.userId;
      try {
        const fresh = await this.fetchFreshWorkItems(capturedUserId);
        const phaseAfterFetch = this.phase as ContinuousApprovalPhase;
        if (
          !this.active ||
          this.batchId !== capturedBatchId ||
          this.userId !== capturedUserId ||
          phaseAfterFetch === "checking" ||
          phaseAfterFetch === "completed"
        ) {
          return;
        }
        const freshPending = (fresh?.approvalCenter?.pendingApproval ?? []).filter(
          isEligibleForContinuousApproval
        );
        const freshById = new Map(freshPending.map((item) => [item.id, item]));
        const currentEntry = this.currentEntry;
        const currentWasActionable = Boolean(
          currentEntry &&
            ((currentEntry.status ?? "pending") === "pending" || currentEntry.status === "deferred")
        );
        const currentStillLive = currentEntry ? freshById.has(currentEntry.id) : true;
        const skipped = this.pruneEntriesAgainstFresh(freshById, true);

        if (this.phase === "countdown") {
          const target = this.countdownTarget;
          const liveTarget = target
            ? this.entries.find((entry) => entry.id === target.id) ?? target
            : null;
          const liveTargetStatus = liveTarget?.status ?? "pending";
          const targetStillActionable = Boolean(
            liveTarget &&
              (liveTargetStatus === "pending" ||
                (this.deferredReviewMode && liveTargetStatus === "deferred"))
          );
          if (!targetStillActionable) {
            runtime.generation += 1;
            clearCountdownTimer(runtime);
            this.countdownTarget = null;
            this.countdownRemainingMs = 0;
            this.countdownPaused = false;
            this.countdownPauseReason = "";
            if (skipped > 0) {
              this.autoSkippedCount = skipped;
              this.statusMessage = `已自动跳过 ${skipped} 条已被他人办理或撤回的待办`;
            }
            const nextPending = this.pendingEntries[0] ?? null;
            if (nextPending) {
              this.startCountdown(nextPending);
            } else if (this.deferredEntries.length > 0) {
              if (this.deferredReviewMode) {
                this.startCountdown(this.deferredEntries[0]!);
              } else {
                this.phase = "deferred_summary";
              }
            } else {
              this.remainingGlobalItems = freshPending;
              this.remainingGlobalCount = freshPending.length;
              this.phase = "completed";
            }
            this.persistSession();
            return;
          }
        }

        if (
          (this.phase === "deferred_summary" ||
            this.phase === "reviewing" ||
            this.phase === "viewing_completed") &&
          this.pendingEntries.length === 0 &&
          this.deferredEntries.length === 0
        ) {
          this.remainingGlobalItems = freshPending;
          this.remainingGlobalCount = freshPending.length;
          this.phase = "completed";
        }

        if (currentWasActionable && !currentStillLive && currentEntry) {
          this.statusMessage = "当前单据已在其他标签页处理，可前往下一条待办";
        } else if (skipped > 0) {
          this.autoSkippedCount = skipped;
          this.statusMessage = `已自动跳过 ${skipped} 条已被他人办理或撤回的待办`;
        }
        this.persistSession();
      } catch {
        // Ignore background cross-tab sync failure.
      }
    }
  }
});
