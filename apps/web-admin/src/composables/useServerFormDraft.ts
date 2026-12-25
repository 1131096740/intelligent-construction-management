import {
  computed,
  getCurrentInstance,
  getCurrentScope,
  inject,
  nextTick,
  onScopeDispose,
  ref,
  watch,
  type ComputedRef,
  type Ref
} from "vue";
import {
  onBeforeRouteLeave,
  routeLocationKey,
  routerKey,
  type LocationQuery,
  type RouteLocationNormalizedLoaded,
  type Router
} from "vue-router";
import { formatUnknownApiError } from "../api/error-message";
import {
  USER_FORM_DRAFT_SYNC_CHANNEL,
  createUserFormDraft,
  deleteUserFormDraft,
  fetchUserFormDraft,
  isUserFormDraftConflictError,
  listUserFormDrafts,
  stripSensitiveDraftFields,
  updateUserFormDraft,
  type CreateUserFormDraftInput,
  type UpdateUserFormDraftInput,
  type UserFormDraftAttachmentInput,
  type UserFormDraftDetail,
  type UserFormDraftFormKey,
  type UserFormDraftSyncMessage
} from "../api/user-form-draft.api";
import { readSingleRouteQuery } from "../lib/new-tab-navigation";

export { stripSensitiveDraftFields };

interface DraftSaveAbortSignal {
  readonly aborted: boolean;
}

async function createUserFormDraftWithCapability(
  input: CreateUserFormDraftInput,
  signal: DraftSaveAbortSignal
): Promise<UserFormDraftDetail | null> {
  const capability = await listUserFormDrafts({ formKey: input.formKey });
  const operationAllowed = capability.availableActions.includes("create_draft");
  if (!operationAllowed) throw new Error("当前账号无权保存草稿");
  const saveAborted = signal.aborted;
  if (saveAborted) return null;
  return createUserFormDraft(input);
}

async function updateUserFormDraftWithCapability(
  formKey: UserFormDraftFormKey,
  id: string,
  input: UpdateUserFormDraftInput,
  signal: DraftSaveAbortSignal
): Promise<UserFormDraftDetail | null> {
  const capability = await listUserFormDrafts({ formKey });
  const operationAllowed = capability.availableActions.includes("update_draft");
  if (!operationAllowed) throw new Error("当前账号无权更新草稿");
  const saveAborted = signal.aborted;
  if (saveAborted) return null;
  return updateUserFormDraft(id, input);
}

async function deleteUserFormDraftWithCapability(formKey: UserFormDraftFormKey, id: string) {
  const capability = await listUserFormDrafts({ formKey });
  const operationAllowed = capability.availableActions.includes("delete_draft");
  if (!operationAllowed) throw new Error("当前账号无权删除草稿");
  return deleteUserFormDraft(id);
}

export type ServerFormDraftStatus = "idle" | "saving" | "saved" | "conflict" | "error";

export interface ServerFormDraftSnapshot {
  title: string;
  amountText?: string | null;
  projectId?: string | null;
  scopeKey?: string | null;
  payload: Record<string, unknown>;
  attachments?: UserFormDraftAttachmentInput[];
}

export interface ApplyServerFormDraftContext {
  schemaVersionMismatch: boolean;
  expectedSchemaVersion: number;
  actualSchemaVersion: number;
}

export interface SaveServerFormDraftOptions {
  silent?: boolean;
  /** 跳过把 draftId 同步回路由 query（用于存稿后立即切至新一笔空白单）。 */
  skipUrlSync?: boolean;
}

export interface SaveDraftAndStartNextResult {
  outcome: "saved_and_reset" | "kept_and_reset" | "empty" | "failed";
  savedDraft: UserFormDraftDetail | null;
}

export interface UseServerFormDraftOptions {
  formKey: UserFormDraftFormKey;
  schemaVersion?: number;
  /** 仅新建模式启用（例如 computed(() => !isResubmit.value)）；false 时完全禁用草稿读写与离页弹窗。 */
  enabled?: Ref<boolean> | ComputedRef<boolean> | (() => boolean);
  /** 响应式收集当前表单草稿内容，系统在发包及比对前自动剥离敏感密码字段。 */
  getSnapshot: () => ServerFormDraftSnapshot;
  /** 恢复或重新载入服务端草稿后，将载荷与附件回填到业务表单。 */
  applyDraft: (
    draft: UserFormDraftDetail,
    context: ApplyServerFormDraftContext
  ) => void | Promise<void>;
  /** 可选自定义脏检查；默认比对当前脱敏草稿签名与基准签名。 */
  hasUnsavedChanges?: () => boolean;
  /** 落库后的防抖自动保存间隔（毫秒），默认 30_000。 */
  autosaveDelayMs?: number;
  /** 是否自动响应路由 query.draftId 恢复草稿，默认 true。 */
  autoRestoreFromRoute?: boolean;
  /** 新建保存/恢复/消单时是否同步 URL 中的 ?draftId=（保留其余 query），默认 true。 */
  syncRouteQuery?: boolean;
  /** URL 参数名，默认 "draftId"。 */
  routeQueryKey?: string;
  /** 是否注册 Vue Router onBeforeRouteLeave 离页确认守卫，默认 true。 */
  guardRouteLeave?: boolean;
  /** 是否注册浏览器 beforeunload 离页提示，默认 true。 */
  guardBeforeUnload?: boolean;
  /** 可选：正式提交中状态（提交中跳过自动保存与离页确认）。 */
  isSubmitting?: Ref<boolean> | ComputedRef<boolean> | (() => boolean);
  /** 多标签同步频道名，默认 "jg-user-form-draft-sync"。 */
  channelName?: string;
  onSchemaVersionMismatch?: (
    context: ApplyServerFormDraftContext,
    draft: UserFormDraftDetail
  ) => void;
  onBroadcastDeleted?: (draftId: string) => void;
  /** 仅用于无 router 上下文的测试/高级自定义场景。 */
  router?: Pick<Router, "replace"> | null;
  route?: Pick<RouteLocationNormalizedLoaded, "path" | "query" | "hash"> | null;
}

export interface UseServerFormDraftReturn {
  formKey: UserFormDraftFormKey;
  enabled: ComputedRef<boolean>;
  draftId: Ref<string | null>;
  revision: Ref<number | null>;
  status: Ref<ServerFormDraftStatus>;
  lastSavedAt: Ref<string | null>;
  errorMessage: Ref<string>;
  schemaVersionWarning: Ref<string>;
  conflictLatestDraft: Ref<UserFormDraftDetail | null>;
  restoring: Ref<boolean>;
  hasUnsavedChanges: ComputedRef<boolean>;
  leaveDialogVisible: Ref<boolean>;
  leaveActionPending: Ref<boolean>;
  saveDraft: (options?: SaveServerFormDraftOptions) => Promise<UserFormDraftDetail | null>;
  saveDraftAndStartNext: (
    resetForNext: () => void | Promise<void>
  ) => Promise<SaveDraftAndStartNextResult>;
  restoreFromDraftId: (id: string) => Promise<UserFormDraftDetail | null>;
  reloadLatestDraft: () => Promise<UserFormDraftDetail | null>;
  overwriteWithCurrent: () => Promise<UserFormDraftDetail | null>;
  consumeDraft: () => Promise<boolean>;
  deleteCurrentDraft: () => Promise<boolean>;
  markBaseline: () => void;
  resetDraftState: () => void;
  requestLeaveGuard: () => Promise<boolean>;
  confirmSaveAndLeave: () => Promise<void>;
  confirmDiscardAndLeave: () => void;
  cancelLeave: () => void;
}

const DEFAULT_AUTOSAVE_DELAY_MS = 30_000;

function generateSenderId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `draft-tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeAttachments(
  attachments: readonly UserFormDraftAttachmentInput[] | undefined
): UserFormDraftAttachmentInput[] {
  if (!attachments?.length) return [];
  const seen = new Set<string>();
  const normalized: UserFormDraftAttachmentInput[] = [];
  for (const item of attachments) {
    const slotKey = typeof item?.slotKey === "string" ? item.slotKey.trim() : "";
    const fileId = typeof item?.fileId === "string" ? item.fileId.trim() : "";
    if (!slotKey || !fileId) continue;
    const dedupeKey = `${slotKey}\u0000${fileId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push({ slotKey, fileId });
  }
  return normalized;
}

function canonicalizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return [];
    seen.add(value);
    return value.map((item) => canonicalizeValue(item, seen));
  }
  if (value && typeof value === "object") {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (seen.has(value)) return {};
    seen.add(value);
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    const ordered: Record<string, unknown> = {};
    for (const [key, entry] of entries) {
      ordered[key] = canonicalizeValue(entry, seen);
    }
    return ordered;
  }
  return value;
}

function stableSignature(value: unknown): string {
  try {
    return JSON.stringify(canonicalizeValue(value, new WeakSet<object>()));
  } catch {
    return "";
  }
}

function readBooleanSource(
  source: Ref<boolean> | ComputedRef<boolean> | (() => boolean) | undefined,
  defaultValue: boolean
): boolean {
  if (source === undefined) return defaultValue;
  return typeof source === "function" ? Boolean(source()) : Boolean(source.value);
}

interface PreparedSnapshot {
  title: string;
  amountText: string | null;
  projectId: string | null;
  scopeKey: string | null;
  payload: Record<string, unknown>;
  attachments: UserFormDraftAttachmentInput[];
  signature: string;
}

export function useServerFormDraft(options: UseServerFormDraftOptions): UseServerFormDraftReturn {
  const expectedSchemaVersion = options.schemaVersion ?? 1;
  const autosaveDelayMs = options.autosaveDelayMs ?? DEFAULT_AUTOSAVE_DELAY_MS;
  const autoRestoreFromRoute = options.autoRestoreFromRoute ?? true;
  const syncRouteQuery = options.syncRouteQuery ?? true;
  const routeQueryKey = options.routeQueryKey ?? "draftId";
  const guardRouteLeave = options.guardRouteLeave ?? true;
  const guardBeforeUnload = options.guardBeforeUnload ?? true;
  const channelName = options.channelName ?? USER_FORM_DRAFT_SYNC_CHANNEL;

  const hasInstance = Boolean(getCurrentInstance());
  const injectedRouter = hasInstance ? inject(routerKey, null) : null;
  const injectedRoute = hasInstance ? inject(routeLocationKey, null) : null;
  const router = options.router !== undefined ? options.router : injectedRouter;
  const route = options.route !== undefined ? options.route : injectedRoute;

  const senderId = generateSenderId();
  const isEnabled = computed(() => readBooleanSource(options.enabled, true));
  const isSubmittingNow = computed(() => readBooleanSource(options.isSubmitting, false));

  const draftId = ref<string | null>(null);
  const revision = ref<number | null>(null);
  const status = ref<ServerFormDraftStatus>("idle");
  const lastSavedAt = ref<string | null>(null);
  const errorMessage = ref("");
  const schemaVersionWarning = ref("");
  const conflictLatestDraft = ref<UserFormDraftDetail | null>(null);
  const restoring = ref(false);
  const leaveDialogVisible = ref(false);
  const leaveActionPending = ref(false);

  const isConsumed = ref(false);
  const isApplyingDraft = ref(false);
  let applyingDraftDepth = 0;
  let lastConsumedDraftId: string | null = null;
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightSave: Promise<UserFormDraftDetail | null> | null = null;
  let pendingLeavePromise: Promise<boolean> | null = null;
  let pendingLeaveResolve: ((allow: boolean) => void) | null = null;
  let lifecycleGeneration = 0;
  let consumeGeneration = 0;
  let restoreSequence = 0;
  let disposed = false;

  const preparedSnapshot = computed<PreparedSnapshot>(() => {
    const raw = options.getSnapshot();
    const safePayload = stripSensitiveDraftFields(raw.payload ?? {});
    const attachments = normalizeAttachments(raw.attachments);
    const title = (raw.title ?? "").trim();
    const amountText = raw.amountText ?? null;
    const projectId = raw.projectId ?? null;
    const scopeKey = raw.scopeKey ?? null;
    const signature = stableSignature({
      payload: safePayload,
      attachments
    });
    return {
      title,
      amountText,
      projectId,
      scopeKey,
      payload: safePayload,
      attachments,
      signature
    };
  });

  const baselineSignature = ref(preparedSnapshot.value.signature);

  const hasUnsavedChanges = computed(() => {
    if (!isEnabled.value || isConsumed.value || isApplyingDraft.value) {
      return false;
    }
    if (options.hasUnsavedChanges) {
      return Boolean(options.hasUnsavedChanges());
    }
    return preparedSnapshot.value.signature !== baselineSignature.value;
  });

  function clearAutosaveTimer(): void {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  }

  function resolvePendingLeave(allow: boolean): void {
    const resolver = pendingLeaveResolve;
    pendingLeaveResolve = null;
    pendingLeavePromise = null;
    leaveDialogVisible.value = false;
    leaveActionPending.value = false;
    resolver?.(allow);
  }

  function enterApplyingDraft(): void {
    applyingDraftDepth += 1;
    isApplyingDraft.value = true;
  }

  function leaveApplyingDraft(): void {
    applyingDraftDepth = Math.max(0, applyingDraftDepth - 1);
    isApplyingDraft.value = applyingDraftDepth > 0;
  }

  async function syncDraftIdInUrl(nextId: string | null): Promise<void> {
    // 正在离页导航（如“保存为草稿并离开”）期间不要 replace 当前路由，避免抢占并中止离页跳转。
    if (!syncRouteQuery || !router || !route || pendingLeaveResolve) return;
    const current = readSingleRouteQuery(route.query as LocationQuery, routeQueryKey);
    try {
      if (nextId) {
        if (current === nextId) return;
        const nextQuery: LocationQuery = {
          ...route.query,
          [routeQueryKey]: nextId
        };
        await router.replace({
          path: route.path,
          query: nextQuery,
          hash: route.hash
        });
        return;
      }
      if (route.query[routeQueryKey] !== undefined) {
        const nextQuery: LocationQuery = { ...route.query };
        delete nextQuery[routeQueryKey];
        await router.replace({
          path: route.path,
          query: nextQuery,
          hash: route.hash
        });
      }
    } catch {
      // Ignore router navigation duplication/cancellation errors during URL query sync.
    }
  }

  let channel: BroadcastChannel | null = null;
  function postSyncMessage(message: Omit<UserFormDraftSyncMessage, "senderId">): void {
    const fullMessage: UserFormDraftSyncMessage = {
      ...message,
      senderId
    };
    if (channel) {
      try {
        channel.postMessage(fullMessage);
        return;
      } catch {
        // Ignore postMessage errors when channel is already closed.
      }
    }
    if (typeof BroadcastChannel !== "function") return;
    let temp: BroadcastChannel | null = null;
    try {
      temp = new BroadcastChannel(channelName);
      temp.postMessage(fullMessage);
    } catch {
      // Safe fallback when BroadcastChannel is unavailable or blocked.
    } finally {
      try {
        temp?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  function handleSyncMessage(raw: unknown): void {
    if (disposed || !isEnabled.value) return;
    if (!raw || typeof raw !== "object") return;
    const message = raw as Partial<UserFormDraftSyncMessage>;
    if (message.senderId === senderId) return;
    if (!draftId.value || message.draftId !== draftId.value) return;

    if (
      message.type === "updated" &&
      typeof message.revision === "number" &&
      revision.value !== null &&
      message.revision > revision.value
    ) {
      clearAutosaveTimer();
      status.value = "conflict";
      errorMessage.value = "该草稿已在其他标签页更新，请加载最新草稿或确认覆盖保存。";
      return;
    }

    if (message.type === "deleted") {
      clearAutosaveTimer();
      lifecycleGeneration += 1;
      const deletedId = draftId.value;
      draftId.value = null;
      revision.value = null;
      conflictLatestDraft.value = null;
      status.value = "error";
      errorMessage.value = "该草稿已在其他标签页删除或提交，如需保留当前内容请重新保存草稿。";
      syncDraftIdInUrl(null);
      options.onBroadcastDeleted?.(deletedId);
    }
  }

  if (typeof BroadcastChannel === "function") {
    try {
      channel = new BroadcastChannel(channelName);
      channel.onmessage = (event: MessageEvent) => {
        handleSyncMessage(event.data);
      };
    } catch {
      channel = null;
    }
  }

  function scheduleAutosaveIfEligible(): void {
    clearAutosaveTimer();
    if (disposed) return;
    if (!isEnabled.value || isConsumed.value || isApplyingDraft.value || isSubmittingNow.value) {
      return;
    }
    // 铁律 1：空白新建绝不自动建稿；只有 draftId 已落库后才开启 30 秒防抖自动保存。
    if (!draftId.value) return;
    if (status.value === "saving" || status.value === "conflict") return;
    if (!hasUnsavedChanges.value) return;

    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      if (
        disposed ||
        !isEnabled.value ||
        isConsumed.value ||
        isApplyingDraft.value ||
        isSubmittingNow.value ||
        !draftId.value ||
        status.value === "saving" ||
        status.value === "conflict" ||
        !hasUnsavedChanges.value
      ) {
        return;
      }
      void saveDraft({ silent: true });
    }, autosaveDelayMs);
  }

  async function executeSave(
    overrideExpectedRevision?: number,
    saveOptions: SaveServerFormDraftOptions = {}
  ): Promise<UserFormDraftDetail | null> {
    if (disposed || !isEnabled.value || isConsumed.value) return null;
    clearAutosaveTimer();

    const saveLifecycleGeneration = lifecycleGeneration;
    const saveConsumeGeneration = consumeGeneration;
    const isStaleSave = () =>
      disposed ||
      !isEnabled.value ||
      isConsumed.value ||
      lifecycleGeneration !== saveLifecycleGeneration;

    const snap = preparedSnapshot.value;
    const title = snap.title || "未命名草稿";
    const targetDraftId = draftId.value;

    status.value = "saving";
    errorMessage.value = "";

    try {
      if (isStaleSave()) {
        return null;
      }
      const saveAbortSignal: DraftSaveAbortSignal = {
        get aborted() {
          return isStaleSave();
        }
      };
      let saved: UserFormDraftDetail | null;
      if (!targetDraftId) {
        saved = await createUserFormDraftWithCapability(
          {
            formKey: options.formKey,
            schemaVersion: expectedSchemaVersion,
            title,
            amountText: snap.amountText,
            projectId: snap.projectId,
            scopeKey: snap.scopeKey,
            payload: snap.payload,
            attachments: snap.attachments
          },
          saveAbortSignal
        );
      } else {
        const expectedRev = overrideExpectedRevision ?? revision.value ?? 1;
        saved = await updateUserFormDraftWithCapability(
          options.formKey,
          targetDraftId,
          {
            expectedRevision: expectedRev,
            schemaVersion: expectedSchemaVersion,
            title,
            amountText: snap.amountText,
            projectId: snap.projectId,
            scopeKey: snap.scopeKey,
            payload: snap.payload,
            attachments: snap.attachments
          },
          saveAbortSignal
        );
      }

      if (!saved) {
        return null;
      }

      if (isStaleSave()) {
        // 如果新建草稿的 HTTP 请求在 consumeDraft() 之后才返回，会产生服务端孤儿草稿；尽最大努力清理且不回写本地状态。
        if (!targetDraftId && consumeGeneration !== saveConsumeGeneration) {
          postSyncMessage({
            type: "deleted",
            draftId: saved.id,
            formKey: options.formKey,
            revision: saved.revision + 1
          });
          try {
            await deleteUserFormDraftWithCapability(options.formKey, saved.id);
          } catch (cleanupError) {
            console.warn("[useServerFormDraft] orphan draft cleanup failed:", cleanupError);
          }
        }
        return null;
      }

      draftId.value = saved.id;
      revision.value = saved.revision;
      lastSavedAt.value = saved.updatedAt || new Date().toISOString();
      conflictLatestDraft.value = null;
      status.value = "saved";
      errorMessage.value = "";
      isConsumed.value = false;
      baselineSignature.value = snap.signature;
      lastConsumedDraftId = null;

      if (!saveOptions.skipUrlSync) {
        await syncDraftIdInUrl(saved.id);
      }
      if (isStaleSave()) {
        return null;
      }
      postSyncMessage({
        type: "updated",
        draftId: saved.id,
        formKey: options.formKey,
        revision: saved.revision
      });

      // 保存期间用户若继续编辑了表单，重新排一次防抖自动保存。
      if (preparedSnapshot.value.signature !== snap.signature) {
        scheduleAutosaveIfEligible();
      }

      return saved;
    } catch (error) {
      if (isStaleSave()) return null;
      if (isUserFormDraftConflictError(error)) {
        clearAutosaveTimer();
        status.value = "conflict";
        errorMessage.value = error.message;
        conflictLatestDraft.value = error.latestDraft;
        return null;
      }
      status.value = "error";
      errorMessage.value = formatUnknownApiError(error, "草稿保存失败，请稍后重试。");
      return null;
    }
  }

  async function saveDraft(
    saveOptions: SaveServerFormDraftOptions = {}
  ): Promise<UserFormDraftDetail | null> {
    void saveOptions.silent;
    if (disposed || !isEnabled.value || isConsumed.value) return null;

    let previous: UserFormDraftDetail | null = null;
    while (inFlightSave) {
      previous = await inFlightSave;
      if (disposed || !isEnabled.value || isConsumed.value) return null;
      if (!inFlightSave && (!hasUnsavedChanges.value || status.value === "conflict")) {
        return previous;
      }
    }

    if (disposed || !isEnabled.value || isConsumed.value) return null;
    const promise = executeSave(undefined, saveOptions);
    inFlightSave = promise;
    try {
      return await promise;
    } finally {
      if (inFlightSave === promise) {
        inFlightSave = null;
      }
    }
  }

  async function saveDraftAndStartNext(
    resetForNext: () => void | Promise<void>
  ): Promise<SaveDraftAndStartNextResult> {
    if (disposed || !isEnabled.value) {
      return { outcome: "failed", savedDraft: null };
    }
    if (status.value === "conflict") {
      return { outcome: "failed", savedDraft: null };
    }

    const hadExistingDraft = Boolean(draftId.value);
    const needsSave =
      hasUnsavedChanges.value ||
      (hadExistingDraft && status.value === "error") ||
      Boolean(inFlightSave);

    if (!hadExistingDraft && !needsSave) {
      return { outcome: "empty", savedDraft: null };
    }

    let savedDraft: UserFormDraftDetail | null = null;
    if (needsSave) {
      savedDraft = await saveDraft({ skipUrlSync: true });
      if (!savedDraft || disposed || !isEnabled.value) {
        return { outcome: "failed", savedDraft: null };
      }
    }

    clearAutosaveTimer();
    lifecycleGeneration += 1;
    restoreSequence += 1;
    restoring.value = false;
    enterApplyingDraft();
    try {
      await syncDraftIdInUrl(null);
      if (pendingLeaveResolve) {
        resolvePendingLeave(false);
      }
      draftId.value = null;
      revision.value = null;
      status.value = "idle";
      lastSavedAt.value = null;
      errorMessage.value = "";
      schemaVersionWarning.value = "";
      conflictLatestDraft.value = null;
      isConsumed.value = false;
      lastConsumedDraftId = null;

      await resetForNext();
      await nextTick();
      baselineSignature.value = preparedSnapshot.value.signature;
    } finally {
      leaveApplyingDraft();
    }

    return {
      outcome: savedDraft ? "saved_and_reset" : "kept_and_reset",
      savedDraft
    };
  }

  async function applyLoadedDraft(
    draft: UserFormDraftDetail,
    expectedRestoreSeq: number
  ): Promise<UserFormDraftDetail | null> {
    if (disposed || !isEnabled.value || expectedRestoreSeq !== restoreSequence) {
      return null;
    }

    const context: ApplyServerFormDraftContext = {
      schemaVersionMismatch: draft.schemaVersion !== expectedSchemaVersion,
      expectedSchemaVersion,
      actualSchemaVersion: draft.schemaVersion
    };

    if (context.schemaVersionMismatch) {
      schemaVersionWarning.value =
        "该草稿由早期表单版本保存，部分字段可能已调整，请仔细核对后再提交。";
      options.onSchemaVersionMismatch?.(context, draft);
    } else {
      schemaVersionWarning.value = "";
    }

    enterApplyingDraft();
    try {
      await options.applyDraft(draft, context);
      await nextTick();
      if (disposed || !isEnabled.value || expectedRestoreSeq !== restoreSequence) {
        return null;
      }
      lifecycleGeneration += 1;
      draftId.value = draft.id;
      revision.value = draft.revision;
      lastSavedAt.value = draft.updatedAt || new Date().toISOString();
      conflictLatestDraft.value = null;
      errorMessage.value = "";
      isConsumed.value = false;
      lastConsumedDraftId = null;
      baselineSignature.value = preparedSnapshot.value.signature;
      status.value = "saved";
      await syncDraftIdInUrl(draft.id);
      if (disposed || !isEnabled.value || expectedRestoreSeq !== restoreSequence) {
        return null;
      }
      return draft;
    } finally {
      leaveApplyingDraft();
    }
  }

  async function restoreFromDraftId(id: string): Promise<UserFormDraftDetail | null> {
    const trimmed = id.trim();
    if (disposed || !isEnabled.value || !trimmed) return null;

    clearAutosaveTimer();
    const seq = ++restoreSequence;
    lifecycleGeneration += 1;
    restoring.value = true;
    errorMessage.value = "";

    try {
      const draft = await fetchUserFormDraft(trimmed);
      if (disposed || !isEnabled.value || seq !== restoreSequence) return null;

      if (draft.formKey !== options.formKey) {
        status.value = "error";
        errorMessage.value = "该草稿与当前表单类型不匹配，请从对应业务入口打开。";
        return null;
      }

      return await applyLoadedDraft(draft, seq);
    } catch (error) {
      if (disposed || !isEnabled.value || seq !== restoreSequence) return null;
      status.value = "error";
      errorMessage.value = formatUnknownApiError(error, "加载草稿失败，请刷新或重试。");
      return null;
    } finally {
      if (seq === restoreSequence) {
        restoring.value = false;
      }
    }
  }

  async function reloadLatestDraft(): Promise<UserFormDraftDetail | null> {
    if (disposed || !isEnabled.value || !draftId.value) return null;
    return restoreFromDraftId(draftId.value);
  }

  async function overwriteWithCurrent(): Promise<UserFormDraftDetail | null> {
    if (disposed || !isEnabled.value || isConsumed.value || !draftId.value) return null;
    clearAutosaveTimer();

    while (inFlightSave) {
      await inFlightSave;
      if (disposed || !isEnabled.value || isConsumed.value || !draftId.value) return null;
    }

    let targetRevision = conflictLatestDraft.value?.revision ?? null;
    if (targetRevision === null) {
      try {
        const latest = await fetchUserFormDraft(draftId.value);
        if (disposed || !isEnabled.value || isConsumed.value || !draftId.value) return null;
        targetRevision = latest.revision;
        conflictLatestDraft.value = latest;
      } catch (error) {
        if (disposed || !isEnabled.value || isConsumed.value) return null;
        status.value = "error";
        errorMessage.value = formatUnknownApiError(error, "读取最新草稿版本失败，请重试。");
        return null;
      }
    }

    while (inFlightSave) {
      await inFlightSave;
      if (disposed || !isEnabled.value || isConsumed.value || !draftId.value) return null;
    }
    const promise = executeSave(targetRevision);
    inFlightSave = promise;
    try {
      return await promise;
    } finally {
      if (inFlightSave === promise) {
        inFlightSave = null;
      }
    }
  }

  async function consumeDraft(): Promise<boolean> {
    clearAutosaveTimer();
    lifecycleGeneration += 1;
    consumeGeneration += 1;
    restoreSequence += 1;
    restoring.value = false;
    isConsumed.value = true;
    if (pendingLeaveResolve) {
      resolvePendingLeave(true);
    }

    const idToDelete = draftId.value;
    const prevRevision = revision.value ?? 1;
    draftId.value = null;
    revision.value = null;
    conflictLatestDraft.value = null;
    status.value = "idle";
    errorMessage.value = "";
    schemaVersionWarning.value = "";
    baselineSignature.value = preparedSnapshot.value.signature;

    if (idToDelete) {
      lastConsumedDraftId = idToDelete;
    }
    await syncDraftIdInUrl(null);

    if (!idToDelete) {
      return true;
    }

    postSyncMessage({
      type: "deleted",
      draftId: idToDelete,
      formKey: options.formKey,
      revision: prevRevision + 1
    });

    try {
      await deleteUserFormDraftWithCapability(options.formKey, idToDelete);
      return true;
    } catch (error) {
      // 容错：删除草稿接口抖动绝不阻断正式提交成功流。
      console.warn("[useServerFormDraft] consumeDraft delete failed:", error);
      return false;
    }
  }

  async function deleteCurrentDraft(): Promise<boolean> {
    if (disposed || !draftId.value) return false;
    clearAutosaveTimer();
    const idToDelete = draftId.value;
    const prevRevision = revision.value ?? 1;

    try {
      await deleteUserFormDraftWithCapability(options.formKey, idToDelete);
      lifecycleGeneration += 1;
      restoreSequence += 1;
      restoring.value = false;
      draftId.value = null;
      revision.value = null;
      lastSavedAt.value = null;
      conflictLatestDraft.value = null;
      status.value = "idle";
      errorMessage.value = "";
      schemaVersionWarning.value = "";
      lastConsumedDraftId = idToDelete;
      syncDraftIdInUrl(null);
      postSyncMessage({
        type: "deleted",
        draftId: idToDelete,
        formKey: options.formKey,
        revision: prevRevision + 1
      });
      return true;
    } catch (error) {
      status.value = "error";
      errorMessage.value = formatUnknownApiError(error, "删除草稿失败，请稍后重试。");
      return false;
    }
  }

  function markBaseline(): void {
    baselineSignature.value = preparedSnapshot.value.signature;
  }

  function resetDraftState(): void {
    clearAutosaveTimer();
    lifecycleGeneration += 1;
    restoreSequence += 1;
    restoring.value = false;
    if (pendingLeaveResolve) {
      resolvePendingLeave(false);
    }
    draftId.value = null;
    revision.value = null;
    status.value = "idle";
    lastSavedAt.value = null;
    errorMessage.value = "";
    schemaVersionWarning.value = "";
    conflictLatestDraft.value = null;
    isConsumed.value = false;
    lastConsumedDraftId = null;
    baselineSignature.value = preparedSnapshot.value.signature;
    syncDraftIdInUrl(null);
  }

  function requestLeaveGuard(): Promise<boolean> {
    if (
      disposed ||
      !isEnabled.value ||
      isConsumed.value ||
      isSubmittingNow.value
    ) {
      return Promise.resolve(true);
    }
    if (pendingLeavePromise) {
      return pendingLeavePromise;
    }
    if (!hasUnsavedChanges.value) {
      return Promise.resolve(true);
    }
    leaveDialogVisible.value = true;
    pendingLeavePromise = new Promise<boolean>((resolve) => {
      pendingLeaveResolve = resolve;
    });
    return pendingLeavePromise;
  }

  async function confirmSaveAndLeave(): Promise<void> {
    if (leaveActionPending.value) return;
    leaveActionPending.value = true;
    const saved = await saveDraft();
    leaveActionPending.value = false;
    if (saved) {
      resolvePendingLeave(true);
      return;
    }
    // 保存失败或冲突时不离开页面，让用户在当前页看到提示且不丢内容。
    resolvePendingLeave(false);
  }

  function confirmDiscardAndLeave(): void {
    if (leaveActionPending.value) return;
    clearAutosaveTimer();
    resolvePendingLeave(true);
  }

  function cancelLeave(): void {
    if (leaveActionPending.value) return;
    resolvePendingLeave(false);
  }

  watch(
    () => preparedSnapshot.value.signature,
    () => {
      scheduleAutosaveIfEligible();
    }
  );

  watch(isEnabled, (nextEnabled) => {
    if (!nextEnabled) {
      clearAutosaveTimer();
      lifecycleGeneration += 1;
      restoreSequence += 1;
      restoring.value = false;
      if (status.value === "saving") {
        status.value = "idle";
      }
      if (pendingLeaveResolve) {
        resolvePendingLeave(true);
      }
    }
  });

  if (autoRestoreFromRoute && route) {
    watch(
      () => [isEnabled.value, readSingleRouteQuery(route.query as LocationQuery, routeQueryKey)] as const,
      ([enabledNow, queryDraftId]) => {
        if (!enabledNow || !queryDraftId) return;
        if (queryDraftId === draftId.value || queryDraftId === lastConsumedDraftId) return;
        void restoreFromDraftId(queryDraftId);
      },
      { immediate: true }
    );
  }

  if (guardRouteLeave && hasInstance && injectedRouter) {
    onBeforeRouteLeave(() => requestLeaveGuard());
  }

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (
      disposed ||
      !isEnabled.value ||
      isConsumed.value ||
      isSubmittingNow.value ||
      !hasUnsavedChanges.value
    ) {
      return;
    }
    event.preventDefault();
    event.returnValue = "";
  };

  if (guardBeforeUnload && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("beforeunload", handleBeforeUnload);
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      lifecycleGeneration += 1;
      restoreSequence += 1;
      restoring.value = false;
      clearAutosaveTimer();
      if (pendingLeaveResolve) {
        resolvePendingLeave(true);
      }
      if (
        guardBeforeUnload &&
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("beforeunload", handleBeforeUnload);
      }
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors.
        }
        channel = null;
      }
    });
  }

  return {
    formKey: options.formKey,
    enabled: isEnabled,
    draftId,
    revision,
    status,
    lastSavedAt,
    errorMessage,
    schemaVersionWarning,
    conflictLatestDraft,
    restoring,
    hasUnsavedChanges,
    leaveDialogVisible,
    leaveActionPending,
    saveDraft,
    saveDraftAndStartNext,
    restoreFromDraftId,
    reloadLatestDraft,
    overwriteWithCurrent,
    consumeDraft,
    deleteCurrentDraft,
    markBaseline,
    resetDraftState,
    requestLeaveGuard,
    confirmSaveAndLeave,
    confirmDiscardAndLeave,
    cancelLeave
  };
}
