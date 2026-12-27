import type { LocationQuery, RouteLocationRaw } from "vue-router";
import type { WorkItemActionGroupKey, WorkItemReadModel } from "../api/core-flow-read.types";

export const APPROVAL_QUEUE_QUERY_KEY = "approvalQueue";
export const LEGACY_CONTINUOUS_MODE_PREF_KEY = "jg_continuous_approval_enabled";
const LEGACY_CONTINUOUS_QUEUE_SNAPSHOT_KEY = "jg_continuous_approval_queue_v1";
export const CONTINUOUS_APPROVAL_SESSION_KEY = "jg_continuous_approval_session_v2";

/**
 * 后端 pendingApproval 中明确不纳入连续审批队列的业务类型（仅保留在审批中心列表点击）。
 */
export const CONTINUOUS_APPROVAL_EXCLUDED_BUSINESS_TYPES = new Set<string>([
  "contract_layout_template"
]);

export type ApprovalQueueEntryStatus =
  | "pending"
  | "completed"
  | "deferred"
  | "skipped_external";

export interface ApprovalQueueEntry {
  id: string;
  title: string;
  summary?: string;
  payerName?: string;
  payeeName?: string;
  targetPath: string;
  canonicalPath?: string;
  amountText?: string;
  businessType?: string;
  businessId?: string;
  businessCode?: string;
  projectName?: string;
  currentNode?: string;
  dutyStepKey?: string;
  nodeIndex?: number;
  actionGroup?: WorkItemActionGroupKey;
  status?: ApprovalQueueEntryStatus;
}

export interface ContinuousApprovalSessionState {
  version: 2;
  batchId: string;
  userId: string;
  filterSummary: string;
  createdAt: number;
  entries: ApprovalQueueEntry[];
  currentId: string | null;
  deferredReviewMode: boolean;
}

interface LegacyStoredApprovalQueuePayload {
  userId: string;
  entries: ApprovalQueueEntry[];
}

export function isContinuousApprovalQuery(
  query: Record<string, unknown> | LocationQuery | undefined
): boolean {
  if (!query) return false;
  const raw = query[APPROVAL_QUEUE_QUERY_KEY];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "1" || value === "true";
}

export function isEligibleForContinuousApproval(
  item: Pick<WorkItemReadModel, "canHandle" | "targetPath" | "businessType"> | null | undefined
): boolean {
  if (!item || item.canHandle !== true) return false;
  const target = typeof item.targetPath === "string" ? item.targetPath.trim() : "";
  if (!target) return false;
  const businessType = typeof item.businessType === "string" ? item.businessType.trim() : "";
  if (businessType && CONTINUOUS_APPROVAL_EXCLUDED_BUSINESS_TYPES.has(businessType)) {
    return false;
  }
  return true;
}

export function clearLegacyContinuousApprovalPreference(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(LEGACY_CONTINUOUS_MODE_PREF_KEY);
    }
  } catch {
    // Ignore storage quota/privacy failures.
  }
}

const queueClearListeners = new Set<() => void>();
const sessionExpiredListeners = new Set<() => void>();
const downloadActivityListeners = new Set<() => void>();

export function onApprovalQueueCleared(listener: () => void): () => void {
  queueClearListeners.add(listener);
  return () => {
    queueClearListeners.delete(listener);
  };
}

export function onApprovalSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export function notifyApprovalSessionExpired(): void {
  for (const listener of sessionExpiredListeners) {
    try {
      listener();
    } catch {
      // Keep auth expiration isolated from UI listeners.
    }
  }
}

export const APPROVAL_DOWNLOAD_ACTIVITY_EVENT = "jg-approval-download-activity";

export function onApprovalDownloadActivity(listener: () => void): () => void {
  downloadActivityListeners.add(listener);
  const onWindowEvent = () => {
    try {
      listener();
    } catch {
      // Keep download helpers isolated from UI listeners.
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener(APPROVAL_DOWNLOAD_ACTIVITY_EVENT, onWindowEvent);
  }
  return () => {
    downloadActivityListeners.delete(listener);
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener(APPROVAL_DOWNLOAD_ACTIVITY_EVENT, onWindowEvent);
    }
  };
}

export function notifyApprovalDownloadActivity(): void {
  for (const listener of downloadActivityListeners) {
    try {
      listener();
    } catch {
      // Keep download helpers isolated from UI listeners.
    }
  }
}

export function clearApprovalQueueEntries(options: { notifyListeners?: boolean } = {}): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(CONTINUOUS_APPROVAL_SESSION_KEY);
      sessionStorage.removeItem(LEGACY_CONTINUOUS_QUEUE_SNAPSHOT_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
  clearLegacyContinuousApprovalPreference();
  if (options.notifyListeners !== false) {
    for (const listener of queueClearListeners) {
      try {
        listener();
      } catch {
        // Keep logout/account-switch cleanup resilient.
      }
    }
  }
}

function safeDecodeUriPathname(pathname: string): string {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  try {
    // decodeURI 仅还原中文路径等非保留字符，保留 %2F / %3F / %23 等路径段编码不破坏路由切分
    return decodeURI(normalized).replace(/\/+$/u, "") || "/";
  } catch {
    return normalized.replace(/\/+$/u, "") || "/";
  }
}

export function parseQueueTargetPath(rawPath: string): {
  pathname: string;
  params: URLSearchParams;
  hash: string;
} {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed) {
    return { pathname: "/", params: new URLSearchParams(), hash: "" };
  }
  const normalizedInput = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  try {
    const parsed = new URL(normalizedInput, "https://jiangkong.local");
    return {
      pathname: safeDecodeUriPathname(parsed.pathname),
      params: new URLSearchParams(parsed.search),
      hash: parsed.hash || ""
    };
  } catch {
    const hashIdx = normalizedInput.indexOf("#");
    const hash = hashIdx >= 0 ? normalizedInput.slice(hashIdx) : "";
    const withoutHash = hashIdx >= 0 ? normalizedInput.slice(0, hashIdx) : normalizedInput;
    const queryIdx = withoutHash.indexOf("?");
    const pathnamePart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
    const searchPart = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : "";
    return {
      pathname: safeDecodeUriPathname(pathnamePart),
      params: new URLSearchParams(searchPart),
      hash
    };
  }
}

/**
 * 规范化完整业务路由标识：保留全部业务 query 并按 key/value 确定性排序，
 * 仅移除连审控制参数 approvalQueue，保留 %2F 编码且不吞 #hash。
 */
export function normalizeQueuePath(path: string): string {
  const { pathname, params } = parseQueueTargetPath(path);
  params.delete(APPROVAL_QUEUE_QUERY_KEY);
  const pairs = [...params.entries()].sort(([leftKey, leftVal], [rightKey, rightVal]) => {
    const keyCmp = leftKey.localeCompare(rightKey);
    return keyCmp !== 0 ? keyCmp : leftVal.localeCompare(rightVal);
  });
  if (!pairs.length) {
    return pathname;
  }
  const sorted = new URLSearchParams();
  for (const [key, value] of pairs) {
    sorted.append(key, value);
  }
  return `${pathname}?${sorted.toString()}`;
}

export function appendApprovalQueueQuery(targetPath: string): RouteLocationRaw {
  const { pathname, params, hash } = parseQueueTargetPath(targetPath);
  params.set(APPROVAL_QUEUE_QUERY_KEY, "1");
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    query[key] = values.length > 1 ? values : (values[0] ?? "");
  }
  return hash ? { path: pathname, query, hash } : { path: pathname, query };
}

export function stripApprovalQueueQuery(route: {
  path: string;
  query?: Record<string, unknown> | LocationQuery;
  hash?: string;
}): RouteLocationRaw {
  const nextQuery: Record<string, string | null | (string | null)[]> = {};
  if (route.query) {
    for (const [key, value] of Object.entries(route.query)) {
      if (key === APPROVAL_QUEUE_QUERY_KEY) continue;
      if (value === undefined) continue;
      nextQuery[key] = value as string | null | (string | null)[];
    }
  }
  return route.hash
    ? { path: route.path, query: nextQuery, hash: route.hash }
    : { path: route.path, query: nextQuery };
}

export function workItemToQueueEntry(item: WorkItemReadModel): ApprovalQueueEntry {
  const targetPath = item.targetPath.trim();
  const summaryText = item.summary?.trim() || undefined;
  const title = summaryText || item.title?.trim() || item.businessCode?.trim() || "待办审批";
  return {
    id: item.id,
    title,
    summary: summaryText || item.title?.trim() || undefined,
    payerName: item.payerName?.trim() || item.signingParty?.trim() || undefined,
    payeeName: item.payeeName?.trim() || undefined,
    targetPath,
    canonicalPath: normalizeQueuePath(targetPath),
    amountText: item.amountText?.trim() || "",
    businessType: item.businessType?.trim() || undefined,
    businessId: item.businessId?.trim() || undefined,
    businessCode: item.businessCode?.trim() || undefined,
    projectName: item.projectName?.trim() || undefined,
    currentNode: item.currentNode?.trim() || undefined,
    dutyStepKey: item.dutyStepKey?.trim() || undefined,
    nodeIndex: typeof item.nodeIndex === "number" ? item.nodeIndex : undefined,
    actionGroup: item.actionGroup,
    status: "pending"
  };
}

export function saveContinuousApprovalSession(
  session: ContinuousApprovalSessionState | null
): void {
  if (!session || !session.userId.trim()) {
    clearApprovalQueueEntries();
    return;
  }
  try {
    if (typeof sessionStorage === "undefined") return;
    const normalized: ContinuousApprovalSessionState = {
      version: 2,
      batchId: session.batchId,
      userId: session.userId.trim(),
      filterSummary: session.filterSummary,
      createdAt: session.createdAt,
      entries: session.entries.map((entry) => ({
        ...entry,
        canonicalPath: entry.canonicalPath || normalizeQueuePath(entry.targetPath),
        status: entry.status ?? "pending"
      })),
      currentId: session.currentId,
      deferredReviewMode: Boolean(session.deferredReviewMode)
    };
    sessionStorage.setItem(CONTINUOUS_APPROVAL_SESSION_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

export function readContinuousApprovalSession(
  userId?: string | null
): ContinuousApprovalSessionState | null {
  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) return null;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(CONTINUOUS_APPROVAL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ContinuousApprovalSessionState>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.version !== 2 ||
      parsed.userId !== normalizedUserId ||
      typeof parsed.batchId !== "string" ||
      !Array.isArray(parsed.entries)
    ) {
      return null;
    }
    const entries = parsed.entries
      .filter(
        (item): item is ApprovalQueueEntry =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          typeof item.targetPath === "string" &&
          Boolean(item.targetPath.trim())
      )
      .map((item) => ({
        ...item,
        canonicalPath: item.canonicalPath || normalizeQueuePath(item.targetPath),
        status: item.status ?? "pending"
      }));
    if (!entries.length) return null;
    return {
      version: 2,
      batchId: parsed.batchId,
      userId: normalizedUserId,
      filterSummary: typeof parsed.filterSummary === "string" ? parsed.filterSummary : "",
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      entries,
      currentId: typeof parsed.currentId === "string" ? parsed.currentId : null,
      deferredReviewMode: Boolean(parsed.deferredReviewMode)
    };
  } catch {
    return null;
  }
}

export function saveApprovalQueueEntries(
  entries: readonly ApprovalQueueEntry[],
  userId?: string | null
): void {
  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) {
    clearApprovalQueueEntries();
    return;
  }
  try {
    if (typeof sessionStorage === "undefined") return;
    const payload: LegacyStoredApprovalQueuePayload = {
      userId: normalizedUserId,
      entries: entries.map((entry) => ({
        ...entry,
        canonicalPath: entry.canonicalPath || normalizeQueuePath(entry.targetPath)
      }))
    };
    sessionStorage.setItem(LEGACY_CONTINUOUS_QUEUE_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors.
  }
}

export function readApprovalQueueEntries(userId?: string | null): ApprovalQueueEntry[] {
  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) return [];
  const v2 = readContinuousApprovalSession(normalizedUserId);
  if (v2) {
    return v2.entries;
  }
  try {
    if (typeof sessionStorage === "undefined") return [];
    const raw = sessionStorage.getItem(LEGACY_CONTINUOUS_QUEUE_SNAPSHOT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<LegacyStoredApprovalQueuePayload>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      parsed.userId !== normalizedUserId ||
      !Array.isArray(parsed.entries)
    ) {
      return [];
    }
    return parsed.entries.filter(
      (item): item is ApprovalQueueEntry =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.targetPath === "string"
    );
  } catch {
    return [];
  }
}

/**
 * 判定兼岗/多步骤留本单：
 * 1) 同 workItem.id 仍在最新待办中（含 dutyStepKey / nodeIndex / currentNode 推进，或并行多职责）；
 * 2) 同 (businessType, businessId) 的待办仍轮到本人办理：若当前批次条目带 actionGroup，
 *    仅匹配同 actionGroup 或已在本批队列中的条目，避免跨审批中心筛选条件（如仅待审批 vs 待复核）拉单。
 */
export function findSameRecordNextWorkItem(
  currentEntry: Pick<
    ApprovalQueueEntry,
    "id" | "dutyStepKey" | "nodeIndex" | "businessType" | "businessId" | "canonicalPath" | "actionGroup"
  > | null | undefined,
  freshEligibleItems: readonly WorkItemReadModel[],
  hint?: {
    workItemId?: string;
    businessType?: string;
    businessId?: string;
    batchEntryIds?: ReadonlySet<string>;
  }
): WorkItemReadModel | null {
  const targetId = hint?.workItemId?.trim() || currentEntry?.id?.trim() || "";
  if (targetId) {
    const exactById = freshEligibleItems.find((item) => item.id === targetId);
    if (exactById) {
      return exactById;
    }
  }
  const businessType = hint?.businessType?.trim() || currentEntry?.businessType?.trim() || "";
  const businessId = hint?.businessId?.trim() || currentEntry?.businessId?.trim() || "";
  if (businessType && businessId) {
    const sameBusinessCandidates = freshEligibleItems.filter(
      (item) =>
        item.businessType?.trim() === businessType &&
        item.businessId?.trim() === businessId
    );
    if (!sameBusinessCandidates.length) {
      return null;
    }
    const expectedActionGroup = currentEntry?.actionGroup;
    if (!expectedActionGroup) {
      return sameBusinessCandidates[0] ?? null;
    }
    // 优先命中同 actionGroup，其次命中已在本批队列中的同单条目，不跨筛选条件拉入队列外不同分组待办
    const sameGroup = sameBusinessCandidates.find(
      (item) => !item.actionGroup || item.actionGroup === expectedActionGroup
    );
    if (sameGroup) {
      return sameGroup;
    }
    if (hint?.batchEntryIds?.size) {
      const inCurrentBatch = sameBusinessCandidates.find((item) => hint.batchEntryIds!.has(item.id));
      if (inCurrentBatch) {
        return inCurrentBatch;
      }
    }
  }
  return null;
}

/**
 * 兼容函数：按 workItem.id 与保留业务 query 的规范化完整路径从最新待办中解析剩余可连审队列。
 */
export function resolveLiveNextApprovalQueue(
  pendingItems: readonly WorkItemReadModel[],
  currentRouteFullPath: string,
  userId?: string | null,
  currentWorkItemId?: string
): {
  remainingCount: number;
  nextItem: ApprovalQueueEntry | null;
  queue: ApprovalQueueEntry[];
} {
  const currentNorm = normalizeQueuePath(currentRouteFullPath);
  const liveActionable: ApprovalQueueEntry[] = pendingItems
    .filter(isEligibleForContinuousApproval)
    .map(workItemToQueueEntry);

  const remaining = liveActionable.filter((entry) => {
    if (currentWorkItemId && entry.id === currentWorkItemId) {
      return false;
    }
    if (!currentWorkItemId && normalizeQueuePath(entry.targetPath) === currentNorm) {
      return false;
    }
    return true;
  });
  if (userId && userId.trim()) {
    saveApprovalQueueEntries(remaining, userId);
  } else {
    clearApprovalQueueEntries();
  }

  return {
    remainingCount: remaining.length,
    nextItem: remaining[0] ?? null,
    queue: remaining
  };
}
