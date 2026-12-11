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
}

export interface HomeActionGroupCard {
  key: Exclude<WorkItemActionGroupKey, "other">;
  title: string;
  description: string;
  count: number;
  countText: string;
  targetPath: string;
  items: HomeActionGroupItem[];
}

export interface HomeWorkItemQueryState {
  queue: WorkItemQueueViewModel["id"];
  filters: HomeWorkItemFilters;
  showStaleDrafts: boolean;
}

export interface WorkItemViewModel extends WorkItemReadModel {
  toneClass: string;
}

export type HomeWorkItemSort = "blocker" | "overdue" | "amount" | "stayed";

export interface HomeWorkItemFilters {
  project: string;
  businessType: string;
  status: string;
  keyword: string;
  sort: HomeWorkItemSort;
  group: string;
}

export interface HomeWorkItemRow extends WorkItemViewModel {
  queueId: WorkItemQueueViewModel["id"];
  queueTitle: string;
  businessTypeLabel: string;
  statusLabel: string;
  statusTone: "default" | "primary" | "warning" | "danger" | "success";
  stayMinutes: number;
  amountRiskValue: number;
  sourceIndex: number;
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
      description: "会影响付款、归档或试运行事实链的风险项。",
      cards: []
    },
    {
      id: "started",
      title: "我发起的进行中",
      description: "现有摘要接口暂未返回逐单发起记录，待后端工作项模型补齐。",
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
    sort: "blocker",
    group: ""
  };
}

/** 后端已按职责给出动作分组；缺失时返回空数组，首页退回四队列。 */
export function toHomeActionGroups(
  workItems: WorkItemsReadModel | null | undefined
): HomeActionGroupCard[] {
  return (workItems?.groups ?? []).map((group: WorkItemActionGroupReadModel) => ({
    key: group.key,
    title: group.title,
    description: group.description,
    count: group.count,
    countText: String(group.count),
    targetPath: group.targetPath,
    items: group.items.map((item) => ({
      id: item.id,
      title: item.title,
      meta: [item.projectName, item.businessCode].filter(Boolean).join(" · "),
      targetPath: item.targetPath
    }))
  }));
}

export function toHomeWorkItemRows(
  queues: readonly WorkItemQueueViewModel[]
): HomeWorkItemRow[] {
  let sourceIndex = 0;
  return queues.flatMap((queue) =>
    queue.items.map((item) => {
      const row = {
        ...item,
        queueId: queue.id,
        queueTitle: queue.title,
        businessTypeLabel: workItemBusinessTypeLabel(item),
        statusLabel: workItemStatusLabel(queue.id, item),
        statusTone: workItemStatusTone(queue.id, item),
        stayMinutes: parseStayedMinutes(item.stayedText),
        amountRiskValue: parseAmountRiskValue(item.amountText),
        sourceIndex
      } satisfies HomeWorkItemRow;
      sourceIndex += 1;
      return row;
    })
  );
}

export function filterAndSortHomeWorkItemRows(
  rows: readonly HomeWorkItemRow[],
  filters: HomeWorkItemFilters
): HomeWorkItemRow[] {
  const filtered = rows.filter((row) => {
    const keyword = filters.keyword.trim().toLocaleLowerCase();
    const searchable = [
      row.title,
      row.projectName,
      row.businessCode,
      row.currentNode,
      row.nextAction,
      row.amountText
    ].join(" ").toLocaleLowerCase();

    return (
      (!filters.group || row.actionGroup === filters.group) &&
      (!filters.project || row.projectName === filters.project) &&
      (!filters.businessType || row.businessTypeLabel === filters.businessType) &&
      (!filters.status || row.statusLabel === filters.status) &&
      (!keyword || searchable.includes(keyword))
    );
  });

  return [...filtered].sort((left, right) => {
    const difference = sortValue(right, filters.sort) - sortValue(left, filters.sort);
    return difference || left.sourceIndex - right.sourceIndex;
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

function queryValue(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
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
  return {
    queue: queueIds.includes(queue as WorkItemQueueViewModel["id"])
      ? (queue as WorkItemQueueViewModel["id"])
      : "pending",
    filters: {
      project: queryValue(query.project),
      businessType: queryValue(query.businessType),
      status: queryValue(query.status),
      keyword: queryValue(query.keyword),
      sort: (["blocker", "overdue", "amount", "stayed"] as const).includes(sort as HomeWorkItemSort)
        ? (sort as HomeWorkItemSort)
        : "blocker",
      group: queryValue(query.group)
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
  if (state.filters.sort !== "blocker") query.sort = state.filters.sort;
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
    description: "会影响付款、归档或试运行事实链的风险项。"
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

function workItemBusinessTypeLabel(item: WorkItemReadModel) {
  if (item.type === "draft") {
    if (item.businessType === "user_form_draft" || isUserFormDraftFormKey(item.businessType)) {
      const formKey = inferUserFormDraftFormKeyFromWorkItem(item);
      return formKey ? USER_FORM_DRAFT_FORM_LABELS[formKey] : "表单草稿";
    }
  }

  const labels: Record<string, string> = {
    contract_takeover: "历史接管",
    archive: "归档确认",
    approval: "审批待办",
    payment: "付款审批",
    payment_request: "付款审批",
    contract_version: "合同审批",
    general_procurement: "综合采购审批",
    expense_claim: "费用申请审批",
    settlement: "结算审批",
    spot_procurement_version: "零星采购审批",
    spot_procurement_payment: "零星付款审批",
    project_expense_request: "项目支出审批",
    company_transfer: "公司互转审批",
    fund_execution_case: "资金执行审批",
    payment_execution: "付款实付",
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
  return "待处理";
}

function workItemStatusTone(
  queueId: WorkItemQueueViewModel["id"],
  item: WorkItemReadModel
): HomeWorkItemRow["statusTone"] {
  const status = workItemStatusLabel(queueId, item);
  if (status === "超时" || status === "阻塞" || status === "已驳回") return "danger";
  if (status === "90天以上草稿" || status === "长期未处理") return "warning";
  if (status === "草稿") return "default";
  if (status === "进行中") return "default";
  return item.tone;
}

function parseStayedMinutes(value: string) {
  const amount = Number(value.match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
  if (/天/.test(value)) return amount * 24 * 60;
  if (/小时/.test(value)) return amount * 60;
  return amount;
}

function parseAmountRiskValue(value: string) {
  const amount = Number(value.replace(/[^\d.]/g, ""));
  return Number.isFinite(amount) ? amount : 0;
}

function sortValue(row: HomeWorkItemRow, sort: HomeWorkItemSort) {
  if (sort === "overdue") return (row.statusLabel === "超时" ? 10 ** 12 : 0) + row.stayMinutes;
  if (sort === "amount") return row.amountRiskValue;
  if (sort === "stayed") return row.stayMinutes;
  return (
    (row.queueId === "blocked" ? 10 ** 12 : 0) +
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
