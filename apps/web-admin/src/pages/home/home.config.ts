import type {
  WorkItemActionGroupKey,
  WorkItemActionGroupReadModel,
  WorkItemReadModel,
  WorkItemsReadModel,
  WorkbenchSummaryCardReadModel,
  WorkbenchSummaryReadModel
} from "../../api/core-flow-read.api";
import {
  USER_FORM_DRAFT_FORM_LABELS,
  USER_FORM_DRAFT_TARGET_PATHS,
  isUserFormDraftFormKey,
  type UserFormDraftFormKey
} from "../../api/user-form-draft.api";
import {
  navigationWorkItemBadgeCounts,
  resolveNavigationPathForWorkItem
} from "../../app/navigation-work-item-badges";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { formatBeijingDateTime } from "../../lib/date-display";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../lib/ledger-plain-text";

export interface WorkbenchCardViewModel extends WorkbenchSummaryCardReadModel {
  countText: string;
  toneClass: string;
}

export interface WorkbenchQueueViewModel {
  id: "pending" | "blocked" | "started";
  title: string;
  description: string;
  cards: WorkbenchCardViewModel[];
}

export interface WorkItemQueueViewModel {
  id: "pending" | "blocked" | "started" | "drafts";
  title: string;
  tabLabel: string;
  description: string;
  items: WorkItemViewModel[];
  total: number;
  truncated: boolean;
}

export interface HomeActionGroupItem {
  id: string;
  title: string;
  meta: string;
  targetPath: string;
  businessTypeLabel: string;
  actionLabel: string;
  isSignedUpload: boolean;
}

export interface HomeActionGroupCard {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  count: number;
  countText: string;
  targetPath: string;
  actionMode: "route" | "filter";
  signedUploadCount: number;
  items: HomeActionGroupItem[];
}

export interface HomeActionGroupChip {
  key: "" | Exclude<WorkItemActionGroupKey, "other">;
  label: string;
  count: number;
}

export interface MobileHomeHeroSummary {
  approvalCount: number;
  handlingCount: number;
  totalPendingCount: number;
  overdueCount: number;
  signedUploadCount: number;
  mode: "approval_and_handling" | "handling_only" | "approval_only" | "empty";
  handlingCtaLabel: string;
  handlingTargetPath: string | null;
  handlingFilterGroup: WorkItemActionGroupKey | "";
}

export type SignedUploadWorkItemKind = "contract" | "settlement";
export interface HomeWorkItemQueryState {
  queue: WorkItemQueueViewModel["id"];
  filters: HomeWorkItemFilters;
  showStaleDrafts: boolean;
}

export interface WorkItemViewModel extends WorkItemReadModel {
  toneClass: string;
}

export type HomeWorkItemSort =
  | "default"
  | "priority"
  | "submitted_asc"
  | "submitted_desc"
  | "amount_desc"
  | "amount_asc"
  | "blocker"
  | "overdue"
  | "stayed";

export type ResolvedHomeWorkItemSort = Exclude<HomeWorkItemSort, "default">;

export type HomePaymentPriorityFilter = "" | "urgent" | "hide_deferred";

export interface HomeWorkItemFilters {
  project: string;
  businessType: string;
  status: string;
  keyword: string;
  sort: HomeWorkItemSort;
  group: string;
  paymentPriority?: HomePaymentPriorityFilter;
}

export interface HomeWorkItemRow extends WorkItemViewModel {
  [key: string]: unknown;
  queueId: WorkItemQueueViewModel["id"];
  queueTitle: string;
  businessTypeLabel: string;
  statusLabel: string;
  statusTone: "default" | "primary" | "warning" | "danger" | "success";
  actionLabel: string;
  isSignedUpload: boolean;
  summaryText: string;
  mobileSummaryText: string;
  displayHandlerName: string;
  proxyApplicantNote: string;
  submittedAtMs: number | null;
  submittedAtText: string;
  stayMinutes: number;
  amountRiskValue: number | null;
  sourceIndex: number;
}

export const HOME_WORK_ITEM_SORT_OPTIONS: ReadonlyArray<{
  label: string;
  value: HomeWorkItemSort;
}> = [
  { label: "默认排序（优先付置顶 · 按提交时间）", value: "default" },
  { label: "付款优先级优先", value: "priority" },
  { label: "提交时间正序（最早优先）", value: "submitted_asc" },
  { label: "提交时间倒序（最新优先）", value: "submitted_desc" },
  { label: "金额从高到低", value: "amount_desc" },
  { label: "金额从低到高", value: "amount_asc" },
  { label: "阻塞/风险优先", value: "blocker" },
  { label: "超时优先", value: "overdue" },
  { label: "停留时间优先", value: "stayed" }
];

export const HOME_WORK_ITEM_COLUMNS: readonly JgLedgerColumnDefinition<HomeWorkItemRow>[] = [
  {
    key: "statusLabel",
    label: "状态",
    cellRole: "short",
    defaultWidth: 108,
    minWidth: 84
  },
  {
    key: "businessTypeLabel",
    label: "业务类型",
    cellRole: "short",
    defaultWidth: 144,
    minWidth: 112
  },
  {
    key: "summary",
    label: "事由/事项",
    cellRole: "summary",
    defaultWidth: 280,
    minWidth: 180
  },
  {
    key: "projectName",
    label: "项目全名",
    cellRole: "full-name",
    defaultWidth: 240,
    minWidth: 160
  },
  {
    key: "payeeName",
    label: "收款人/相对方",
    cellRole: "full-name",
    defaultWidth: 180,
    minWidth: 120
  },
  {
    key: "handlerName",
    label: "经办人",
    cellRole: "short",
    defaultWidth: 128,
    minWidth: 96
  },
  {
    key: "contractRelationshipLabel",
    label: "合同分类",
    cellRole: "short",
    defaultWidth: 104,
    minWidth: 88
  },
  {
    key: "amountText",
    label: "金额/数量",
    cellRole: "money",
    sortable: true,
    defaultWidth: 140,
    minWidth: 108
  },
  {
    key: "businessCode",
    label: "业务编号",
    cellRole: "code",
    defaultWidth: 188,
    minWidth: 140
  },
  {
    key: "submittedAt",
    label: "提交时间",
    cellRole: "time",
    sortable: true,
    defaultWidth: 156,
    minWidth: 132
  },
  {
    key: "currentNode",
    label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
    cellRole: "full-name",
    defaultWidth: 180,
    minWidth: 132
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    cellRole: "actions",
    align: "right",
    resizable: false,
    defaultWidth: 148,
    minWidth: 120
  },
  {
    key: "applicantName",
    label: "申请人/报销人",
    defaultVisible: false,
    cellRole: "short",
    defaultWidth: 112,
    minWidth: 88
  },
  {
    key: "title",
    label: "事项标题",
    defaultVisible: false,
    cellRole: "full-name",
    defaultWidth: 240,
    minWidth: 160
  },
  {
    key: "stayedText",
    label: "停留时长",
    defaultVisible: false,
    cellRole: "time",
    defaultWidth: 116,
    minWidth: 88
  }
];

export function defaultHomeWorkItemSortForQueue(
  queueId: WorkItemQueueViewModel["id"]
): "submitted_asc" | "submitted_desc" {
  if (queueId === "started" || queueId === "drafts") {
    return "submitted_desc";
  }
  return "submitted_asc";
}

export function resolveEffectiveHomeWorkItemSort(
  sort: HomeWorkItemSort,
  queueId: WorkItemQueueViewModel["id"]
): ResolvedHomeWorkItemSort {
  if (sort === "default") {
    return defaultHomeWorkItemSortForQueue(queueId);
  }
  return sort;
}

export function homeWorkItemSortToTableSort(
  sort: ResolvedHomeWorkItemSort
): PersonalTableSort | null {
  if (sort === "submitted_asc") return { key: "submittedAt", direction: "asc" };
  if (sort === "submitted_desc") return { key: "submittedAt", direction: "desc" };
  if (sort === "amount_asc") return { key: "amountText", direction: "asc" };
  if (sort === "amount_desc") return { key: "amountText", direction: "desc" };
  return null;
}

export function tableSortToHomeWorkItemSort(
  nextSort:
    | { sortBy?: string; descending?: boolean }
    | Array<{ sortBy?: string; descending?: boolean }>
    | null
    | undefined,
  queueId: WorkItemQueueViewModel["id"],
  previousEffectiveSort?: ResolvedHomeWorkItemSort
): HomeWorkItemSort {
  const candidate = Array.isArray(nextSort) ? nextSort[0] : nextSort;
  const defaultSort = defaultHomeWorkItemSortForQueue(queueId);

  if (!candidate || typeof candidate.sortBy !== "string") {
    // TDesign 表头排序循环为 asc -> desc -> none；在默认倒序的队列上点击「提交时间」表头会触发 none，
    // 此时应顺滑切到正序，避免用户反复点击始终停在倒序。
    if (previousEffectiveSort === "submitted_desc" && defaultSort === "submitted_desc") {
      return "submitted_asc";
    }
    return "default";
  }

  if (candidate.sortBy === "submittedAt") {
    const target: ResolvedHomeWorkItemSort = candidate.descending
      ? "submitted_desc"
      : "submitted_asc";
    return target === defaultSort ? "default" : target;
  }

  if (candidate.sortBy === "amountText") {
    return candidate.descending ? "amount_desc" : "amount_asc";
  }

  return "default";
}

export function formatWorkItemHandlerDisplay(
  item: Pick<WorkItemReadModel, "handlerName" | "applicantName">
): { handlerText: string; proxyApplicantNote: string } {
  const handler = (item.handlerName ?? "").trim();
  const applicant = (item.applicantName ?? "").trim();
  const handlerText = handler || applicant || "—";
  const proxyApplicantNote = handler && applicant && applicant !== handler
    ? `申请人：${applicant}`
    : "";
  return { handlerText, proxyApplicantNote };
}

export function parseSubmittedAtMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T00:00:00.000+08:00`);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatWorkItemSubmittedAt(value: string | null | undefined): string {
  const ms = parseSubmittedAtMs(value);
  if (ms === null) return "";
  return formatBeijingDateTime(new Date(ms), { seconds: false, emptyText: "" });
}

export function toWorkbenchCards(
  summary: WorkbenchSummaryReadModel | null | undefined
): WorkbenchCardViewModel[] {
  return (summary?.cards ?? []).map((card) => ({
    ...card,
    countText: String(card.count),
    toneClass: `tone-${card.tone}`
  }));
}

export function toWorkbenchQueues(
  summary: WorkbenchSummaryReadModel | null | undefined
): WorkbenchQueueViewModel[] {
  const queues: WorkbenchQueueViewModel[] = [
    {
      id: "pending",
      title: "待我处理",
      description: "需要你当前岗位继续处理的接管、审批、归档和付款事项。",
      cards: []
    },
    {
      id: "blocked",
      title: "阻塞事项",
      description: "会影响付款、归档或业务流转的风险项。",
      cards: []
    },
    {
      id: "started",
      title: "我发起的进行中",
      description: "逐单发起记录请以我的待办为准。",
      cards: []
    }
  ];

  for (const card of toWorkbenchCards(summary)) {
    queues[queueIndexForCard(card)].cards.push(card);
  }

  return queues;
}

export function hasWorkbenchPermissionData(
  summary: WorkbenchSummaryReadModel | null | undefined
): boolean {
  return (summary?.cards.length ?? 0) > 0;
}

export function hasOpenWorkbenchItems(cards: readonly WorkbenchCardViewModel[]): boolean {
  return cards.some((card) => card.count > 0);
}

export function toWorkItemQueues(
  workItems: WorkItemsReadModel | null | undefined
): WorkItemQueueViewModel[] {
  return queueDefs.map((queue) => {
    const items = (workItems?.queues[queue.id] ?? []).map((item) => ({
      ...item,
      toneClass: `tone-${item.tone}`
    }));
    const meta = workItems?.queueMeta?.[queue.id];
    const total = meta?.total ?? items.length;
    return {
      ...queue,
      tabLabel: `${queue.title} ${total}`,
      items,
      total,
      truncated: meta?.truncated ?? false
    };
  });
}

export function hasWorkItemPermissionData(
  workItems: WorkItemsReadModel | null | undefined
): boolean {
  return (workItems?.visibleProjectCount ?? 0) > 0;
}

export function hasOpenWorkItems(queues: readonly WorkItemQueueViewModel[]): boolean {
  return queues.some((queue) => queue.total > 0);
}

export function emptyHomeWorkItemFilters(): HomeWorkItemFilters {
  return {
    project: "",
    businessType: "",
    status: "",
    keyword: "",
    sort: "default",
    group: "",
    paymentPriority: ""
  };
}

export const HOME_ACTION_GROUP_ORDER: readonly Exclude<WorkItemActionGroupKey, "other">[] = [
  "approval",
  "review",
  "procurement",
  "payment",
  "supplement"
];

export function actionGroupLabel(groupKey: string | null | undefined): string {
  if (!groupKey) return "全部";
  return actionGroupLabels[groupKey as WorkItemActionGroupKey] ?? groupKey;
}

/** 生成「待我处理」顶部按办理动作筛选胶囊（全部 + 非空动作桶，保留已选分组）。 */
export function buildHomeActionGroupChips(
  workItems: WorkItemsReadModel | null | undefined,
  pendingRows: readonly HomeWorkItemRow[],
  selectedGroup = ""
): HomeActionGroupChip[] {
  const groupCountMap = new Map<Exclude<WorkItemActionGroupKey, "other">, number>();
  const groupTitleMap = new Map<Exclude<WorkItemActionGroupKey, "other">, string>();

  for (const group of workItems?.groups ?? []) {
    if (group.count > 0) {
      groupCountMap.set(group.key, group.count);
      groupTitleMap.set(group.key, group.title);
    }
  }

  if (groupCountMap.size === 0) {
    for (const row of pendingRows) {
      const key = row.actionGroup;
      if (!key || key === "other") continue;
      groupCountMap.set(key, (groupCountMap.get(key) ?? 0) + 1);
    }
  }

  const buckets: HomeActionGroupChip[] = [];
  for (const key of HOME_ACTION_GROUP_ORDER) {
    const count = groupCountMap.get(key) ?? 0;
    if (count > 0 || selectedGroup === key) {
      buckets.push({
        key,
        label: groupTitleMap.get(key) ?? actionGroupLabels[key],
        count
      });
    }
  }

  if (buckets.length === 0) {
    return [];
  }

  const pendingTotal = workItems?.queueMeta?.pending?.total ?? pendingRows.length;
  return [{ key: "", label: "全部", count: pendingTotal }, ...buckets];
}

function normalizeWorkItemTargetPath(rawPath: string | undefined): string {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed) return "";
  return trimmed.length > 1 && trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function resolveHomeActionGroupNavigation(
  group: Pick<WorkItemActionGroupReadModel, "key" | "count" | "targetPath">,
  sourceItems: readonly WorkItemReadModel[]
): { actionMode: "route" | "filter"; targetPath: string } {
  const rawTarget = normalizeWorkItemTargetPath(group.targetPath);

  if (group.key === "supplement") {
    if (group.count === 1) {
      const singleTarget = normalizeWorkItemTargetPath(sourceItems[0]?.targetPath);
      if (singleTarget && !singleTarget.startsWith("/首页")) {
        return { actionMode: "route", targetPath: singleTarget };
      }
    }
    if (sourceItems.length > 0 && sourceItems.length === group.count) {
      const resolvedNavPaths = sourceItems
        .map((item) => resolveNavigationPathForWorkItem(item))
        .filter((navPath): navPath is string => Boolean(navPath && !navPath.startsWith("/首页")));
      if (resolvedNavPaths.length === sourceItems.length) {
        const uniqueNavPaths = new Set(resolvedNavPaths);
        if (uniqueNavPaths.size === 1) {
          return { actionMode: "route", targetPath: resolvedNavPaths[0]! };
        }
      }
    }
    // 混合待补资料（如合同待传双签件 + 结算上传 + 退回修改）或截断列表不再误跳历史合同接管，直接在首页定位该分组。
    return { actionMode: "filter", targetPath: "" };
  }

  if (group.key === "procurement" && sourceItems.length > 0 && sourceItems.length === group.count) {
    if (group.count === 1) {
      const singleTarget = normalizeWorkItemTargetPath(sourceItems[0]?.targetPath);
      if (singleTarget && !singleTarget.startsWith("/首页")) {
        return { actionMode: "route", targetPath: singleTarget };
      }
    }
    const resolvedNavPaths = sourceItems
      .map((item) => resolveNavigationPathForWorkItem(item))
      .filter((navPath): navPath is string => Boolean(navPath && !navPath.startsWith("/首页")));
    if (resolvedNavPaths.length === sourceItems.length) {
      const uniqueNavPaths = new Set(resolvedNavPaths);
      if (uniqueNavPaths.size === 1) {
        return { actionMode: "route", targetPath: resolvedNavPaths[0]! };
      }
      return { actionMode: "filter", targetPath: "" };
    }
  }

  if (!rawTarget || rawTarget.startsWith("/首页")) {
    return { actionMode: "filter", targetPath: "" };
  }
  return { actionMode: "route", targetPath: rawTarget };
}

/** @deprecated 首页动作分组卡片已收口为顶部快捷筛选胶囊，保留纯函数兼容既有调用与单测。 */
export function toHomeActionGroups(
  workItems: WorkItemsReadModel | null | undefined
): HomeActionGroupCard[] {
  const allPending = workItems?.queues?.pending ?? [];
  return (workItems?.groups ?? []).map((group: WorkItemActionGroupReadModel) => {
    const bucketFromPending = allPending.filter((item) => item.actionGroup === group.key);
    const sourceItems = bucketFromPending.length >= group.items.length ? bucketFromPending : group.items;
    const signedUploadCount = sourceItems.filter((item) => isSignedUploadWorkItem(item)).length;
    const navigation = resolveHomeActionGroupNavigation(group, sourceItems);
    return {
      key: group.key,
      title: group.title,
      description: group.description,
      count: group.count,
      countText: String(group.count),
      targetPath: navigation.targetPath,
      actionMode: navigation.actionMode,
      signedUploadCount,
      items: group.items.map((item) => ({
        id: item.id,
        title: item.title,
        meta: [item.projectName, item.businessCode].filter(Boolean).join(" · "),
        targetPath: item.targetPath,
        businessTypeLabel: workItemBusinessTypeLabel(item),
        actionLabel: resolveHomeWorkItemActionLabel("pending", item),
        isSignedUpload: isSignedUploadWorkItem(item)
      }))
    };
  });
}

export function buildMobileHomeHeroSummary(
  workItems: WorkItemsReadModel | null | undefined,
  pendingRows: readonly HomeWorkItemRow[]
): MobileHomeHeroSummary {
  const badges = navigationWorkItemBadgeCounts(workItems);
  const approvalCount = badges["/审批中心"] ?? 0;
  const handlingCount = badges["/首页"] ?? 0;
  const totalPendingCount = approvalCount + handlingCount;
  const pendingApprovalItems = workItems?.approvalCenter?.pendingApproval ?? [];
  const approvalOverdue = pendingApprovalItems.filter((item) => item.overdue).length;
  const overdueCount =
    approvalOverdue > 0
      ? approvalOverdue
      : pendingRows.filter((row) => row.overdue || row.statusLabel === "超时").length;

  const nonApprovalRows = pendingRows.filter((row) => isNonApprovalHandlingWorkItem(row));
  const signedUploadRows = nonApprovalRows.filter((row) => row.isSignedUpload);
  const signedUploadCount = signedUploadRows.length;

  let mode: MobileHomeHeroSummary["mode"] = "empty";
  if (approvalCount > 0 && handlingCount > 0) mode = "approval_and_handling";
  else if (handlingCount > 0) mode = "handling_only";
  else if (approvalCount > 0) mode = "approval_only";

  let handlingCtaLabel = "";
  let handlingTargetPath: string | null = null;
  let handlingFilterGroup: WorkItemActionGroupKey | "" = "";

  if (handlingCount > 0) {
    if (handlingCount === 1 && nonApprovalRows.length === 1 && nonApprovalRows[0]?.targetPath) {
      handlingTargetPath = nonApprovalRows[0].targetPath;
      handlingCtaLabel = signedUploadCount === 1 ? "去上传双签件 ›" : "立即办理 ›";
      handlingFilterGroup = nonApprovalRows[0].actionGroup ?? "";
    } else if (signedUploadCount > 0) {
      handlingCtaLabel =
        mode === "handling_only"
          ? `去上传双签件 (${signedUploadCount}) ›`
          : `待我办理 (${handlingCount})`;
      handlingFilterGroup = "supplement";
    } else {
      handlingCtaLabel =
        mode === "handling_only"
          ? `查看待我办理 (${handlingCount}) ›`
          : `待我办理 (${handlingCount})`;
      const groups = new Set(
        nonApprovalRows
          .map((row) => row.actionGroup)
          .filter((group): group is WorkItemActionGroupKey => Boolean(group && group !== "other"))
      );
      if (groups.size === 1) {
        handlingFilterGroup = [...groups][0]!;
      }
    }
  }

  return {
    approvalCount,
    handlingCount,
    totalPendingCount,
    overdueCount,
    signedUploadCount,
    mode,
    handlingCtaLabel,
    handlingTargetPath,
    handlingFilterGroup
  };
}

export function toHomeWorkItemRows(
  queues: readonly WorkItemQueueViewModel[]
): HomeWorkItemRow[] {
  let sourceIndex = 0;
  return queues.flatMap((queue) =>
    queue.items.map((item) => {
      const { handlerText, proxyApplicantNote } = formatWorkItemHandlerDisplay(item);
      const submittedAtMs = parseSubmittedAtMs(item.submittedAt);
      const titleText = (item.title ?? "").trim();
      const summaryText = (item.summary ?? "").trim() || item.title;
      const trimmedSummary = (summaryText ?? "").trim();
      const mobileSummaryText = trimmedSummary && trimmedSummary !== titleText ? trimmedSummary : "";
      const row = {
        ...item,
        queueId: queue.id,
        queueTitle: queue.title,
        businessTypeLabel: workItemBusinessTypeLabel(item),
        statusLabel: workItemStatusLabel(queue.id, item),
        statusTone: workItemStatusTone(queue.id, item),
        actionLabel: resolveHomeWorkItemActionLabel(queue.id, item),
        isSignedUpload: isSignedUploadWorkItem(item),
        summaryText,
        mobileSummaryText,
        displayHandlerName: handlerText,
        proxyApplicantNote,
        submittedAtMs,
        submittedAtText: submittedAtMs !== null ? formatWorkItemSubmittedAt(item.submittedAt) : "",
        stayMinutes: parseStayedMinutes(item.stayedText),
        amountRiskValue: parseAmountRiskValue(item.amountText),
        sourceIndex
      } satisfies HomeWorkItemRow;
      sourceIndex += 1;
      return row;
    })
  );
}

export const HOME_DEFAULT_VISIBLE_LIMIT = 30;

export function sliceHomeVisibleRows(
  rows: readonly HomeWorkItemRow[],
  expanded: boolean,
  limit = HOME_DEFAULT_VISIBLE_LIMIT
): HomeWorkItemRow[] {
  if (expanded || rows.length <= limit) return [...rows];
  return rows.slice(0, limit);
}

export function homeQueueTruncationNotice(
  queue: Pick<WorkItemQueueViewModel, "id" | "total" | "truncated" | "items"> | null | undefined
): { title: string; message: string } | null {
  if (!queue?.truncated) return null;
  if (queue.id === "drafts") {
    return {
      title: "草稿较多",
      message: `共 ${queue.total} 条。首页最多展示 30 条近期草稿和 30 条长期草稿，完整记录见对应台账。`
    };
  }
  if (queue.id === "pending") {
    return {
      title: "待办事项较多",
      message: `共 ${queue.total} 条，首页已加载 ${queue.items.length} 条。完整记录见对应台账。`
    };
  }
  if (queue.id === "blocked") {
    return {
      title: "阻塞事项较多",
      message: `共 ${queue.total} 条，首页展示最近 ${queue.items.length} 条。完整记录见对应台账。`
    };
  }
  return {
    title: "进行中事项较多",
    message: `共 ${queue.total} 条，首页展示最近 ${queue.items.length} 条。完整记录见对应台账。`
  };
}

export function filterAndSortHomeWorkItemRows(
  rows: readonly HomeWorkItemRow[],
  filters: HomeWorkItemFilters,
  queueId?: WorkItemQueueViewModel["id"]
): HomeWorkItemRow[] {
  const effectiveQueue = queueId ?? rows[0]?.queueId ?? "pending";
  const activePaymentPriorityFilter: HomePaymentPriorityFilter =
    effectiveQueue === "pending" ? (filters.paymentPriority ?? "") : "";
  const activeGroupFilter = effectiveQueue === "pending" ? filters.group : "";
  const keyword = filters.keyword.trim().toLocaleLowerCase();
  const filtered = rows.filter((row) => {
    const searchable = [
      row.title,
      row.summary,
      row.summaryText,
      row.projectName,
      row.payeeName,
      row.handlerName,
      row.applicantName,
      row.businessCode,
      row.businessTypeLabel,
      row.statusLabel,
      row.contractRelationshipLabel,
      row.currentNode,
      ...(row.currentHandlerNames ?? []),
      row.currentHandlerSubtitle,
      row.nextAction,
      row.actionLabel,
      row.amountText
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase();

    const matchesPriority =
      !activePaymentPriorityFilter ||
      (activePaymentPriorityFilter === "urgent"
        ? row.paymentPriority === "urgent"
        : activePaymentPriorityFilter === "hide_deferred"
          ? row.paymentPriority !== "deferred"
          : true);

    return (
      (!activeGroupFilter || row.actionGroup === activeGroupFilter) &&
      (!filters.project || row.projectName === filters.project) &&
      (!filters.businessType || row.businessTypeLabel === filters.businessType) &&
      (!filters.status ||
        (filters.status === "待上传双签件"
          ? Boolean(row.isSignedUpload || row.statusLabel === "待上传双签件")
          : row.statusLabel === filters.status)) &&
      matchesPriority &&
      (!keyword || searchable.includes(keyword))
    );
  });

  const effectiveSort = resolveEffectiveHomeWorkItemSort(filters.sort, effectiveQueue);
  const applyPriorityTier =
    filters.sort === "priority" ||
    (filters.sort === "default" && effectiveQueue === "pending");

  return [...filtered].sort((left, right) => {
    if (applyPriorityTier) {
      const pDiff =
        homePaymentPriorityRank(left.paymentPriority) -
        homePaymentPriorityRank(right.paymentPriority);
      if (pDiff !== 0) return pDiff;
    }
    return compareHomeWorkItemRows(
      left,
      right,
      effectiveSort === "priority" ? "submitted_asc" : effectiveSort
    );
  });
}

const actionGroupLabels: Record<WorkItemActionGroupKey, string> = {
  approval: "待审批",
  review: "待复核",
  procurement: "待采购",
  payment: "待付款",
  supplement: "待补资料",
  other: "其他"
};

export function homeWorkItemFilterOptions(rows: readonly HomeWorkItemRow[]) {
  const groupValues = Array.from(new Set(
    rows
      .map((row) => row.actionGroup)
      .filter((value): value is WorkItemActionGroupKey => Boolean(value))
  ));
  return {
    project: selectOptions(rows.map((row) => row.projectName), "全部项目"),
    businessType: selectOptions(rows.map((row) => row.businessTypeLabel), "全部业务类型"),
    status: selectOptions(rows.map((row) => row.statusLabel), "全部状态"),
    group: [
      { label: "全部分组", value: "" },
      ...groupValues.map((value) => ({ label: actionGroupLabels[value], value }))
    ]
  };
}

const queueIds: readonly WorkItemQueueViewModel["id"][] = ["pending", "blocked", "started", "drafts"];
const validSorts: readonly HomeWorkItemSort[] = [
  "default",
  "priority",
  "submitted_asc",
  "submitted_desc",
  "amount_desc",
  "amount_asc",
  "blocker",
  "overdue",
  "stayed"
];

function homePaymentPriorityRank(priority: string | null | undefined): number {
  if (priority === "urgent") return 0;
  if (priority === "deferred") return 2;
  return 1;
}

function queryValue(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
}

function normalizeQuerySort(rawSort: string): HomeWorkItemSort {
  if (rawSort === "amount") return "amount_desc";
  if (validSorts.includes(rawSort as HomeWorkItemSort)) {
    return rawSort as HomeWorkItemSort;
  }
  return "default";
}

/**
 * 从路由 query 恢复首页列表状态（G7）。
 *
 * 办理完流程后浏览器后退会重新挂载首页；只要状态写入 query，
 * 队列、筛选、分组与草稿折叠都会原样恢复。
 */
export function readHomeWorkItemQuery(query: Record<string, unknown>): HomeWorkItemQueryState {
  const queue = queryValue(query.queue);
  const sort = queryValue(query.sort);
  const rawPriority = queryValue(query.paymentPriority);
  const paymentPriority: HomePaymentPriorityFilter =
    rawPriority === "urgent" || rawPriority === "hide_deferred"
      ? rawPriority
      : "";
  return {
    queue: queueIds.includes(queue as WorkItemQueueViewModel["id"])
      ? (queue as WorkItemQueueViewModel["id"])
      : "pending",
    filters: {
      project: queryValue(query.project),
      businessType: queryValue(query.businessType),
      status: queryValue(query.status),
      keyword: queryValue(query.keyword),
      sort: normalizeQuerySort(sort),
      group: queryValue(query.group),
      paymentPriority
    },
    showStaleDrafts: queryValue(query.stale) === "1"
  };
}

/** 只把非默认值写进 query，避免首页地址被默认筛选污染。 */
export function homeWorkItemQuery(state: HomeWorkItemQueryState): Record<string, string> {
  const query: Record<string, string> = {};
  if (state.queue !== "pending") query.queue = state.queue;
  for (const key of ["project", "businessType", "status", "keyword", "group"] as const) {
    if (state.filters[key]) query[key] = state.filters[key];
  }
  if (state.filters.sort !== "default") query.sort = state.filters.sort;
  if (state.filters.paymentPriority) query.paymentPriority = state.filters.paymentPriority;
  if (state.showStaleDrafts) query.stale = "1";
  return query;
}

function queueIndexForCard(card: WorkbenchCardViewModel): number {
  if (
    card.tone === "danger" ||
    /阻塞|风险|未确认|退回|失败|容量不足|超额/.test(`${card.title}${card.description}`)
  ) {
    return 1;
  }

  if (/我发起|进行中/.test(`${card.title}${card.description}`)) {
    return 2;
  }

  return 0;
}

const queueDefs: Array<Omit<WorkItemQueueViewModel, "items" | "total" | "truncated" | "tabLabel">> = [
  {
    id: "pending",
    title: "待我处理",
    description: "需要你当前岗位继续处理的接管、审批、归档和付款事项。"
  },
  {
    id: "blocked",
    title: "阻塞事项",
    description: "会影响付款、归档或业务流转的风险项。"
  },
  {
    id: "started",
    title: "我发起的进行中",
    description: "由你发起、还在审批或办理中的单据。"
  },
  {
    id: "drafts",
    title: "我的草稿",
    description: "已保存但尚未提交的草稿，不计入待审批。"
  }
];

export function inferUserFormDraftFormKeyFromWorkItem(
  item: Pick<WorkItemReadModel, "businessType" | "targetPath">
): UserFormDraftFormKey | null {
  if (isUserFormDraftFormKey(item.businessType)) {
    return item.businessType;
  }
  const pathOnly = (item.targetPath || "").split("?", 1)[0];
  for (const [formKey, targetPath] of Object.entries(USER_FORM_DRAFT_TARGET_PATHS) as Array<
    [UserFormDraftFormKey, string]
  >) {
    if (pathOnly === targetPath) {
      return formKey;
    }
  }
  return null;
}

export function resolveDeletableUserFormDraftId(
  item: Pick<WorkItemReadModel, "id" | "type" | "businessType" | "businessId" | "targetPath">
): string | null {
  if (item.type !== "draft") return null;
  const isUserFormDraft =
    item.businessType === "user_form_draft" ||
    isUserFormDraftFormKey(item.businessType) ||
    item.id.startsWith("user_form_draft:") ||
    item.id.startsWith("user-form-draft:");
  if (!isUserFormDraft) return null;

  const fromBusinessId = item.businessId?.trim();
  if (fromBusinessId) return fromBusinessId;

  const queryIndex = (item.targetPath || "").indexOf("?");
  if (queryIndex >= 0) {
    const draftId = new URLSearchParams(item.targetPath.slice(queryIndex + 1)).get("draftId")?.trim();
    if (draftId) return draftId;
  }

  for (const prefix of ["user_form_draft:", "user-form-draft:"]) {
    if (item.id.startsWith(prefix)) {
      const stripped = item.id.slice(prefix.length).trim();
      if (stripped) return stripped;
    }
  }
  return null;
}

type WorkItemIdentityLike = Pick<WorkItemReadModel, "type" | "businessType" | "targetPath"> &
  Partial<
    Pick<
      WorkItemReadModel,
      "id" | "actionGroup" | "businessStatus" | "title" | "currentNode" | "nextAction" | "canHandle"
    >
  >;

const SIGNED_UPLOAD_HINT_RE = /上传|签章|签认|双签/;
const ARCHIVE_CONFIRM_HINT_RE = /确认归档|归档确认|主管确认/;

function normalizeWorkItemId(rawId: string | undefined): string {
  const trimmed = (rawId ?? "").trim();
  return trimmed.startsWith("started:") ? trimmed.slice("started:".length) : trimmed;
}

export function classifySignedUploadWorkItem(
  item: WorkItemIdentityLike
): SignedUploadWorkItemKind | null {
  const id = normalizeWorkItemId(item.id);
  const text = `${item.title ?? ""} ${item.currentNode ?? ""} ${item.nextAction ?? ""}`;
  const currentNode = item.currentNode ?? "";

  if (
    id.startsWith("contract-v2-archive:") ||
    id.startsWith("external-contract-archive-upload:")
  ) {
    return "contract";
  }
  if (
    id.startsWith("contract-archive:") &&
    (item.actionGroup === "supplement" ||
      (!item.actionGroup &&
        SIGNED_UPLOAD_HINT_RE.test(text) &&
        !ARCHIVE_CONFIRM_HINT_RE.test(currentNode)))
  ) {
    return "contract";
  }
  if (
    item.type === "archive" &&
    (item.businessType === "contract_version" ||
      item.businessType === "external_contract_application" ||
      item.businessType === "contract") &&
    (item.actionGroup === "supplement" ||
      item.businessStatus === "seal_approved_pending_archive")
  ) {
    return "contract";
  }

  if (
    id.startsWith("settlement-archive:") &&
    (item.actionGroup === "supplement" ||
      (!item.actionGroup &&
        SIGNED_UPLOAD_HINT_RE.test(text) &&
        !ARCHIVE_CONFIRM_HINT_RE.test(currentNode)))
  ) {
    return "settlement";
  }
  if (
    item.type === "archive" &&
    (item.businessType === "settlement" || item.businessType === "settlement_archive") &&
    item.actionGroup === "supplement"
  ) {
    return "settlement";
  }
  return null;
}

export function isSignedUploadWorkItem(item: WorkItemIdentityLike): boolean {
  return classifySignedUploadWorkItem(item) !== null;
}

export function isNonApprovalHandlingWorkItem(
  item: Pick<WorkItemReadModel, "type" | "actionGroup">
): boolean {
  if (item.actionGroup) {
    return item.actionGroup !== "approval" && item.actionGroup !== "review";
  }
  return item.type !== "approval";
}

export function resolveHomeWorkItemActionLabel(
  queueId: WorkItemQueueViewModel["id"],
  item: WorkItemIdentityLike
): string {
  if (
    queueId === "pending" &&
    item.canHandle !== false &&
    classifySignedUploadWorkItem(item) !== null
  ) {
    return "去上传双签件";
  }
  return item.nextAction?.trim() || "去办理";
}

export function workItemBusinessTypeLabel(
  item: WorkItemIdentityLike
): string {
  if (item.type === "draft") {
    if (item.businessType === "user_form_draft" || isUserFormDraftFormKey(item.businessType)) {
      const formKey = inferUserFormDraftFormKeyFromWorkItem(item);
      return formKey ? USER_FORM_DRAFT_FORM_LABELS[formKey] : "表单草稿";
    }
  }
  if (item.businessType === "outbound_loan" && item.type === "payment_execution") {
    return "对外出借放款";
  }

  const signedUploadKind = classifySignedUploadWorkItem(item);
  if (signedUploadKind === "contract") return "合同待传双签件";
  if (signedUploadKind === "settlement") return "结算待传双签件";

  const id = normalizeWorkItemId(item.id);
  if (
    id.startsWith("contract-v2-seal:") ||
    id.startsWith("external-contract-seal:") ||
    (id.startsWith("contract-archive:") && item.actionGroup === "approval")
  ) {
    return "合同用印审批";
  }
  if (
    id.startsWith("contract-v2-archive-confirm:") ||
    id.startsWith("external-contract-archive-confirm:") ||
    (id.startsWith("contract-archive:") && item.actionGroup === "review")
  ) {
    return "合同归档确认";
  }
  if (id.startsWith("settlement-archive:") && item.actionGroup === "review") {
    return "结算归档确认";
  }

  const labels: Record<string, string> = {
    contract_takeover: "历史接管",
    contract_takeover_batch: "历史合同批次",
    contract_takeover_contract_facts: "历史合同信息确认",
    contract_takeover_finance_facts: "历史财务信息确认",
    contract_takeover_correction: "历史接管更正",
    operating_takeover_batch: "历史费用入账",
    company_history_expense_batch: "历史费用入账",
    archive: "归档确认",
    approval: "审批待办",
    payment: "付款审批",
    payment_request: "付款审批",
    project_fund_plan: "项目资金计划审批",
    payment_execution: "付款实付",
    payment_execution_correction: "实付更正复核",
    contract_version: "合同审批",
    contract_seal: "合同用印审批",
    contract_archive: "合同归档确认",
    contract_post_approval: "合同盖章与归档",
    contract_signed_change: "已签补充协议",
    contract_work_completion: "合同履约确认",
    contract_economic_review: "合同经济复核",
    upward_contract_amount_revision: "对上合同金额修订",
    contract_bank_verification: "合同银行账户核验",
    contract_proxy_execution: "合同代付确认",
    upward_receipt_match: "对上收款匹配",
    contract_tax_fact_revision: "合同税务修订",
    external_contract_application: "表外/对上合同",
    external_contract_seal: "合同用印审批",
    external_contract_archive: "合同归档确认",
    external_contract_post_approval: "合同盖章与归档",
    general_procurement: "综合采购审批",
    expense_claim: "费用申请审批",
    settlement: "结算审批",
    signed_contract_settlement: "已签结算复核",
    spot_procurement_version: "零星采购审批",
    spot_procurement_payment: "零星付款审批",
    spot_procurement_abnormal_termination: "零星采购异常终止",
    operating_cost_attribution_confirmation: "成本归属确认",
    project_upstream_fund_fact: "项目上游收款复核",
    project_affiliate_contract_fact: "挂靠合同复核",
    project_affiliate_settlement_fact: "挂靠结算复核",
    project_affiliate_payment_fact: "挂靠付款复核",
    project_affiliate_company_contract: "联营公司合同",
    project_upstream_settlement: "对上结算复核",
    project_owner_contract: "业主主合同复核",
    project_owner_contract_supplement: "业主补充协议",
    project_construction_payment_correction: "工程款更正复核",
    company_transfer: "公司互转审批",
    company_transfer_correction: "公司互转更正",
    registered_fund_transfer: "资金划转复核",
    registered_principal_return: "垫资本金归还",
    fund_account_balance_registration: "资金余额核对",
    public_cash_handover: "公户现金交接",
    project_cash_return: "项目现金回流",
    fund_advance_receipt: "项目垫资借款",
    outbound_loan: "对外出借审批",
    outbound_loan_write_off: "坏账核销审批",
    outbound_loan_backfill: "补录已出借",
    outbound_loan_repayment: "收回出借本金",
    loan_bilateral_offset: "双向显式互抵",
    non_operating_income: "营业外收入",
    company_pool_receipt: "统筹资金入账",
    contract_legacy_debt_offset: "老项目旧欠抵扣",
    offline_paid_backfill: "线下已付补录",
    temporary_contract_advance: "待补合同暂付款",
    temporary_contract_advance_expense_conversion: "暂付款转费用",
    employee_registration: "员工入职审核",
    contract_business_template: "合同业务模板",
    contract_layout_template: "合同版式模板",
    standard_clause: "标准条款发布",
    procurement: "综合采购",
    blocker: "阻塞事项",
    contract: "合同",
    spot_procurement: "零星采购",
    spot_payment: "零星付款",
    template: "模板",
    user_form_draft: "表单草稿"
  };
  return labels[item.businessType ?? ""] ?? labels[item.type] ?? "其他业务";
}

function workItemStatusLabel(queueId: WorkItemQueueViewModel["id"], item: WorkItemReadModel) {
  const text = `${item.title} ${item.currentNode} ${item.nextAction}`;
  if (/已驳回|驳回待修改|退回修改|修改退回的申请/.test(text)) return "已驳回";
  if (/超时|逾期/.test(text)) return "超时";
  if (queueId === "blocked" || item.type === "blocker") return "阻塞";
  if (queueId === "drafts" && item.agingStatus === "stale") return "90天以上草稿";
  if (queueId === "drafts" && item.agingStatus === "long_running") return "长期未处理";
  if (queueId === "drafts") return "草稿";
  if (queueId === "started") return "进行中";
  if (classifySignedUploadWorkItem(item) !== null) return "待上传双签件";
  return "待处理";
}

function workItemStatusTone(
  queueId: WorkItemQueueViewModel["id"],
  item: WorkItemReadModel
): HomeWorkItemRow["statusTone"] {
  const status = workItemStatusLabel(queueId, item);
  if (status === "超时" || status === "阻塞" || status === "已驳回") return "danger";
  if (status === "待上传双签件") return "warning";
  if (status === "90天以上草稿" || status === "长期未处理") return "warning";
  if (status === "草稿") return "default";
  if (status === "进行中") return "default";
  return item.tone;
}

/**
 * 仅解析显式带「天 / 小时 / 分钟」单位的停留时长文案；
 * 先剥离 `YYYY-MM-DD` / `YYYY/MM/DD` / `YYYY年MM月DD日` 日期串，严禁将年份误解析为分钟。
 */
export function parseStayedMinutes(value: string | null | undefined): number {
  if (!value) return 0;
  const sanitized = value.replace(
    /\d{4}[-/年]\d{1,2}[-/月]\d{1,2}(?:日)?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?/gu,
    ""
  );
  let totalMinutes = 0;
  let matched = false;
  for (const match of sanitized.matchAll(/(\d+(?:\.\d+)?)\s*(天|小时|分钟)/gu)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) continue;
    matched = true;
    const unit = match[2];
    if (unit === "天") totalMinutes += amount * 24 * 60;
    else if (unit === "小时") totalMinutes += amount * 60;
    else if (unit === "分钟") totalMinutes += amount;
  }
  return matched ? totalMinutes : 0;
}

export function parseAmountRiskValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/,/g, "");
  // 仅解析带明确货币符号（¥/￥）、货币单位（元/万元）或纯货币数字格式，严禁把「共 15 条」「第 2 次修订」等计数文本误判为金额。
  const symbolMatch = /([+-]?)\s*[¥￥]\s*([+-]?\d+(?:\.\d+)?)\s*(万(?:元)?)?/u.exec(cleaned);
  if (symbolMatch) {
    const signPrefix = symbolMatch[1] === "-" && !symbolMatch[2].startsWith("-") ? -1 : 1;
    const base = Number(symbolMatch[2]);
    if (!Number.isFinite(base)) return null;
    const multiplier = symbolMatch[3] ? 10000 : 1;
    return signPrefix * base * multiplier;
  }
  const unitMatch = /([+-]?\d+(?:\.\d+)?)\s*(万元|万|元)/u.exec(cleaned);
  if (unitMatch) {
    const base = Number(unitMatch[1]);
    if (!Number.isFinite(base)) return null;
    const multiplier = unitMatch[2].startsWith("万") ? 10000 : 1;
    return base * multiplier;
  }
  if (/^[+-]?\d+(?:\.\d{1,4})?$/u.test(cleaned)) {
    const amount = Number(cleaned);
    return Number.isFinite(amount) ? amount : null;
  }
  return null;
}

function undatedUrgencyRank(row: HomeWorkItemRow): number {
  return (
    (row.queueId === "blocked" ? 4 : 0) +
    (row.statusLabel === "已驳回" ? 3 : 0) +
    (row.statusLabel === "超时" ? 2 : 0) +
    (row.tone === "danger" ? 1 : 0)
  );
}

function compareBySubmittedAt(
  left: HomeWorkItemRow,
  right: HomeWorkItemRow,
  direction: "asc" | "desc"
): number {
  const leftMs = left.submittedAtMs;
  const rightMs = right.submittedAtMs;
  if (leftMs !== null && rightMs === null) return -1;
  if (leftMs === null && rightMs !== null) return 1;
  if (leftMs !== null && rightMs !== null) {
    const diff = direction === "asc" ? leftMs - rightMs : rightMs - leftMs;
    return diff || left.sourceIndex - right.sourceIndex;
  }
  const urgencyDiff = undatedUrgencyRank(right) - undatedUrgencyRank(left);
  return urgencyDiff || left.sourceIndex - right.sourceIndex;
}

function compareByAmount(
  left: HomeWorkItemRow,
  right: HomeWorkItemRow,
  direction: "asc" | "desc"
): number {
  const leftVal = left.amountRiskValue;
  const rightVal = right.amountRiskValue;
  if (leftVal !== null && rightVal === null) return -1;
  if (leftVal === null && rightVal !== null) return 1;
  if (leftVal !== null && rightVal !== null) {
    const diff = direction === "asc" ? leftVal - rightVal : rightVal - leftVal;
    return diff || left.sourceIndex - right.sourceIndex;
  }
  return left.sourceIndex - right.sourceIndex;
}

function compareHomeWorkItemRows(
  left: HomeWorkItemRow,
  right: HomeWorkItemRow,
  sort: ResolvedHomeWorkItemSort
): number {
  if (sort === "priority") {
    const pDiff =
      homePaymentPriorityRank(left.paymentPriority) -
      homePaymentPriorityRank(right.paymentPriority);
    return pDiff || compareBySubmittedAt(left, right, "asc");
  }
  if (sort === "submitted_asc") return compareBySubmittedAt(left, right, "asc");
  if (sort === "submitted_desc") return compareBySubmittedAt(left, right, "desc");
  if (sort === "amount_desc") return compareByAmount(left, right, "desc");
  if (sort === "amount_asc") return compareByAmount(left, right, "asc");

  const difference = legacySortScore(right, sort) - legacySortScore(left, sort);
  return difference || left.sourceIndex - right.sourceIndex;
}

function legacySortScore(row: HomeWorkItemRow, sort: "blocker" | "overdue" | "stayed"): number {
  if (sort === "overdue") return (row.statusLabel === "超时" ? 10 ** 12 : 0) + row.stayMinutes;
  if (sort === "stayed") return row.stayMinutes;
  return (
    (row.queueId === "blocked" ? 10 ** 12 : 0) +
    (row.statusLabel === "已驳回" ? 5 * 10 ** 11 : 0) +
    (row.statusLabel === "超时" ? 10 ** 9 : 0) +
    (row.tone === "danger" ? 10 ** 6 : 0) +
    row.stayMinutes
  );
}

function selectOptions(values: readonly string[], allLabel: string) {
  const unique = [...new Set(values.filter(Boolean))].sort((left, right) =>
    left.localeCompare(right, "zh-CN")
  );
  return [{ label: allLabel, value: "" }, ...unique.map((value) => ({ label: value, value }))];
}
