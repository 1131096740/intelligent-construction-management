import type { WorkItemReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";

export type ApprovalCenterTabKey = "pendingApproval" | "startedByMe" | "participated" | "viewable";
export type ApprovalActionGroupFilter = "all" | "approval" | "review";

export interface ApprovalCenterTab {
  key: ApprovalCenterTabKey;
  label: string;
  emptyText: string;
}

/** 四视图：委托并入待审批，逾期只作为筛选条件；我参与的/我可查看由审批进度接口提供。 */
export const approvalCenterTabs: ApprovalCenterTab[] = [
  { key: "pendingApproval", label: "待我审批", emptyText: "当前没有需要你处理的审批。" },
  { key: "startedByMe", label: "我发起的", emptyText: "当前没有由你发起且仍在办理中的审批。" },
  { key: "participated", label: "我参与的", emptyText: "暂无与你相关的审批流程。" },
  { key: "viewable", label: "我可查看", emptyText: "当前没有你有查看权但未参与的审批流程。" }
];

export const approvalActionGroupFilterOptions: ReadonlyArray<{
  value: ApprovalActionGroupFilter;
  label: string;
}> = [
  { value: "all", label: "全部" },
  { value: "approval", label: "待审批" },
  { value: "review", label: "待复核确认" }
];

export const APPROVAL_CENTER_DEFAULT_PAGE_SIZE = 20;
export const APPROVAL_CENTER_PAGE_SIZE_OPTIONS = [20, 30, 50, 100];

export interface ApprovalCenterFilters {
  keyword: string;
  projectName: string;
  applicantName: string;
  status: string;
  overdueOnly: boolean;
  actionGroup: ApprovalActionGroupFilter;
}

export const emptyApprovalCenterFilters: ApprovalCenterFilters = {
  keyword: "",
  projectName: "",
  applicantName: "",
  status: "",
  overdueOnly: false,
  actionGroup: "all"
};

function queryValue(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : "";
}

/** 分组深链（G8）把视图与筛选带进审批中心；未知视图回落到待我审批。 */
export function readApprovalCenterQuery(query: Record<string, unknown>): {
  view: ApprovalCenterTabKey;
  filters: ApprovalCenterFilters;
} {
  const view = queryValue(query.view);
  const rawActionGroup = queryValue(query.actionGroup);
  const actionGroup: ApprovalActionGroupFilter =
    rawActionGroup === "approval" || rawActionGroup === "review" ? rawActionGroup : "all";
  return {
    view: approvalCenterTabs.some(tab => tab.key === view)
      ? (view as ApprovalCenterTabKey)
      : "pendingApproval",
    filters: {
      keyword: queryValue(query.keyword),
      projectName: queryValue(query.project),
      applicantName: queryValue(query.applicant),
      status: queryValue(query.status),
      overdueOnly: queryValue(query.overdue) === "1",
      actionGroup
    }
  };
}

export const approvalStatusLabels: Record<string, string> = {
  in_progress: "审批中",
  approval_pending: "审批中",
  pending_review: "待复核",
  pending_confirm: "待确认",
  pending_finance: "待财务复核",
  pending_finance_review: "待财务复核",
  pending_contract_confirmation: "待合同确认",
  pending_archive_confirm: "待归档确认",
  approved_pending_seal: "待用印",
  pending: "待审核",
  chairman_review: "待董事长审核",
  submitted: "待复核",
  requested: "待确认",
  under_review: "待复核",
  approved: "已通过",
  rejected: "已驳回",
  returned: "已退回",
  returned_to_applicant: "已退回",
  approval_rejected: "已退回",
  withdrawn: "已撤回"
};

const REJECTED_STATUSES = new Set(["rejected", "returned", "returned_to_applicant", "approval_rejected"]);

export function isRejectedWorkItem(item: WorkItemReadModel): boolean {
  return Boolean(item.businessStatus && REJECTED_STATUSES.has(item.businessStatus));
}

export function resolveApprovalActionGroup(
  item: Pick<WorkItemReadModel, "actionGroup" | "type">
): "approval" | "review" {
  if (item.actionGroup === "review") return "review";
  if (item.actionGroup === "approval") return "approval";
  return item.type === "archive" ? "review" : "approval";
}

export function approvalActionGroupTag(
  item: Pick<WorkItemReadModel, "actionGroup" | "type">
): { label: string; theme: "primary" | "warning" } {
  return resolveApprovalActionGroup(item) === "review"
    ? { label: "待复核确认", theme: "warning" }
    : { label: "待审批", theme: "primary" };
}

export function countApprovalActionGroups(
  items: readonly WorkItemReadModel[]
): Record<ApprovalActionGroupFilter, number> {
  let approval = 0;
  let review = 0;
  for (const item of items) {
    if (resolveApprovalActionGroup(item) === "review") {
      review += 1;
    } else {
      approval += 1;
    }
  }
  return {
    all: items.length,
    approval,
    review
  };
}

export function approvalCenterTabCount(
  workItems: WorkItemsReadModel | null | undefined,
  tabKey: ApprovalCenterTabKey
): number | undefined {
  if (tabKey === "pendingApproval") {
    return workItems?.approvalCenterMeta?.pendingApprovalTotal ?? workItems?.approvalCenter?.pendingApproval?.length ?? 0;
  }
  if (tabKey === "startedByMe") {
    return workItems?.approvalCenterMeta?.startedByMeTotal ?? workItems?.approvalCenter?.startedByMe?.length ?? 0;
  }
  return undefined;
}

export function overdueBadgeText(item: WorkItemReadModel): string {
  if (item.overdue !== true) return "";
  const stayed = item.stayedText?.trim();
  return stayed ? `已逾期 · ${stayed}` : "已逾期";
}

export function approvalStatusLabel(status?: string): string {
  return status ? approvalStatusLabels[status] ?? "流程中" : "流程中";
}

function workItemAttentionPriority(item: WorkItemReadModel): number {
  if (isRejectedWorkItem(item)) return 0;
  if (item.overdue === true) return 1;
  return 2;
}

export function filterApprovalItems(
  items: readonly WorkItemReadModel[],
  filters: ApprovalCenterFilters
): WorkItemReadModel[] {
  const keyword = filters.keyword.trim().toLowerCase();
  return items
    .filter(item => {
      if (filters.actionGroup && filters.actionGroup !== "all") {
        if (resolveApprovalActionGroup(item) !== filters.actionGroup) return false;
      }
      if (filters.overdueOnly && item.overdue !== true) return false;
      if (filters.projectName && item.projectName !== filters.projectName) return false;
      if (filters.applicantName && item.applicantName !== filters.applicantName) return false;
      if (filters.status && item.businessStatus !== filters.status) return false;
      if (!keyword) return true;
      return [item.title, item.businessCode, item.projectName, item.applicantName, item.amountText,
        approvalStatusLabel(item.businessStatus)].some(value => (value ?? "").toLowerCase().includes(keyword));
    })
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const priorityDiff = workItemAttentionPriority(left.item) - workItemAttentionPriority(right.item);
      return priorityDiff !== 0 ? priorityDiff : left.index - right.index;
    })
    .map(entry => entry.item);
}

export function paginateApprovalItems<T>(
  items: readonly T[],
  currentPage: number,
  pageSize: number
): { page: number; totalPages: number; items: T[] } {
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0
    ? pageSize
    : APPROVAL_CENTER_DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(items.length / safePageSize));
  const safePage = Number.isSafeInteger(currentPage) && currentPage >= 1
    ? Math.min(currentPage, totalPages)
    : 1;
  const start = (safePage - 1) * safePageSize;
  return {
    page: safePage,
    totalPages,
    items: items.slice(start, start + safePageSize)
  };
}

export function approvalFilterOptions(items: readonly WorkItemReadModel[]) {
  const unique = (values: Array<string | undefined>) => Array.from(new Set(values.filter((value): value is string => Boolean(value))));
  return {
    projects: unique(items.map(item => item.projectName)),
    applicants: unique(items.map(item => item.applicantName)),
    statuses: unique(items.map(item => item.businessStatus))
      .map(status => ({ label: approvalStatusLabel(status), value: status }))
  };
}

export function parallelCompletionText(item: WorkItemReadModel): string {
  return item.parallelCompletion ? `并联完成 ${item.parallelCompletion.completed}/${item.parallelCompletion.total}` : "";
}

/** 待审批卡片展示本次要处理的主要事项与对象、金额。 */
export function approvalItemSummary(item: WorkItemReadModel) {
  return {
    title: item.title,
    object: [item.projectName, item.businessCode].filter(Boolean).join(" · "),
    amount: item.amountText,
    current: item.currentNode
  };
}
