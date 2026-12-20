import type { PrimaryTableCol } from "tdesign-vue-next";
import type { ApprovalDelegationReadModel } from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { normalizeSafeInternalRoutePath } from "../../lib/business-record-route";
import { formatBeijingDate } from "../../lib/date-display";

export type DelegationTone = "default" | "primary" | "warning" | "danger" | "success";

export interface ApprovalDelegationExtendedReadModel extends ApprovalDelegationReadModel {
  projectName?: string | null;
  summary?: string | null;
  businessCode?: string | null;
  targetPath?: string | null;
}

export interface DelegationLedgerRow extends ApprovalDelegationExtendedReadModel {
  scopeLabel: string;
  actingLabel: string;
  deadlineLabel: string;
  deadlineTone: DelegationTone;
  resolvedTargetPath: string | null;
  targetActionLabel: string;
}

export interface DelegationLedgerFilters {
  status: "all" | "active" | "revoked";
  person: string;
  keyword: string;
}

export interface DelegationCreateDraft {
  toUserId: string;
  startsAt: string;
  endsAt: string;
}

export const DELEGATION_LEDGER_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const DELEGATION_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<DelegationLedgerRow>[] = [
  {
    key: "businessCode",
    label: "委托单号",
    defaultWidth: 144,
    minWidth: 124,
    cellRole: "code",
    sortable: true
  },
  {
    key: "projectName",
    label: "项目名称",
    defaultWidth: 156,
    minWidth: 132,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "summary",
    label: "委托事由",
    defaultWidth: 204,
    minWidth: 164,
    cellRole: "summary"
  },
  {
    key: "fromUserName",
    label: "委托人",
    required: true,
    defaultWidth: 96,
    minWidth: 84,
    cellRole: "short",
    sortable: true
  },
  {
    key: "toUserName",
    label: "受托人",
    required: true,
    defaultWidth: 96,
    minWidth: 84,
    cellRole: "short",
    sortable: true
  },
  {
    key: "scopeLabel",
    label: "委托范围",
    defaultVisible: false,
    defaultWidth: 184,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "actingLabel",
    label: "处理标识",
    defaultVisible: false,
    defaultWidth: 140,
    minWidth: 120,
    cellRole: "short"
  },
  {
    key: "startsAt",
    label: "生效时间",
    defaultVisible: false,
    defaultWidth: 152,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "endsAt",
    label: "失效时间",
    defaultVisible: false,
    defaultWidth: 152,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "createdAt",
    label: "创建时间",
    defaultVisible: false,
    defaultWidth: 152,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "deadlineLabel",
    label: "到期提醒",
    defaultWidth: 120,
    minWidth: 100,
    cellRole: "short"
  },
  {
    key: "enabled",
    label: "状态",
    defaultWidth: 88,
    minWidth: 80,
    cellRole: "short"
  },
  {
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 164,
    minWidth: 144,
    cellRole: "actions",
    resizable: false
  }
];

export const delegationLedgerColumns: PrimaryTableCol<DelegationLedgerRow>[] =
  DELEGATION_LEDGER_COLUMN_DEFINITIONS.map((column): PrimaryTableCol<DelegationLedgerRow> => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

export function resolveDelegationTargetPath(
  row: Pick<ApprovalDelegationExtendedReadModel, "targetPath" | "reviewPath">
): string | null {
  return (
    normalizeSafeInternalRoutePath(row.targetPath) ??
    normalizeSafeInternalRoutePath(row.reviewPath)
  );
}

export function resolveDelegationTargetActionLabel(path: string | null): string {
  if (!path) return "";
  if (path.startsWith("/资金余额复核/")) return "办理余额复核";
  if (path.startsWith("/垫资本金归还/")) return "查看本金归还";
  return "查看原单";
}

export function emptyDelegationLedgerFilters(): DelegationLedgerFilters {
  return {
    status: "all",
    person: "",
    keyword: ""
  };
}

export function buildDelegationPersonOptions(
  rows: readonly DelegationLedgerRow[]
): Array<{ label: string; value: string }> {
  const names = new Set<string>();
  for (const row of rows) {
    const fromName = (row.fromUserName ?? "").trim();
    const toName = (row.toUserName ?? "").trim();
    if (fromName) names.add(fromName);
    if (toName) names.add(toName);
  }
  return [...names]
    .sort((left, right) => left.localeCompare(right, "zh-Hans-CN"))
    .map((name) => ({ label: name, value: name }));
}

export function filterDelegationLedgerRows(
  rows: readonly DelegationLedgerRow[],
  filters: DelegationLedgerFilters
): DelegationLedgerRow[] {
  const person = filters.person.trim().toLowerCase();
  const keyword = filters.keyword.trim().toLowerCase();
  return rows.filter((row) => {
    if (filters.status === "active" && !row.enabled) return false;
    if (filters.status === "revoked" && row.enabled) return false;
    if (person) {
      const fromName = (row.fromUserName ?? row.fromUserId ?? "").trim().toLowerCase();
      const toName = (row.toUserName ?? row.toUserId ?? "").trim().toLowerCase();
      if (fromName !== person && toName !== person) return false;
    }
    if (!keyword) return true;
    return [
      row.businessCode,
      row.projectName,
      row.summary,
      row.scopeLabel,
      row.fromUserName,
      row.fromUserId,
      row.toUserName,
      row.toUserId,
      row.actingLabel,
      row.deadlineLabel
    ].some((value) => (value ?? "").toLowerCase().includes(keyword));
  });
}

export function resolveNextDelegationTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = DELEGATION_LEDGER_DEFAULT_SORT
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (
    prev.key === defaultSort.key &&
    prev.direction === "desc" &&
    defaultSort.direction === "desc"
  ) {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function sortDelegationLedgerRows(
  rows: readonly DelegationLedgerRow[],
  sort: PersonalTableSort | null
): DelegationLedgerRow[] {
  const effectiveSort = sort ?? DELEGATION_LEDGER_DEFAULT_SORT;
  const factor = effectiveSort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      let diff = 0;
      if (
        effectiveSort.key === "createdAt" ||
        effectiveSort.key === "startsAt" ||
        effectiveSort.key === "endsAt"
      ) {
        const leftMs = parseTimestampMs(left.row[effectiveSort.key]);
        const rightMs = parseTimestampMs(right.row[effectiveSort.key]);
        if (leftMs === null && rightMs === null) diff = 0;
        else if (leftMs === null) diff = 1;
        else if (rightMs === null) diff = -1;
        else diff = (leftMs - rightMs) * factor;
      } else {
        const leftText = readDelegationSortText(left.row, effectiveSort.key);
        const rightText = readDelegationSortText(right.row, effectiveSort.key);
        diff = leftText.localeCompare(rightText, "zh-Hans-CN", { numeric: true }) * factor;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map(({ row }) => row);
}

export function mapDelegationLedgerRows(
  rows: ApprovalDelegationExtendedReadModel[],
  currentUserId: string | null | undefined,
  now: Date = new Date()
): DelegationLedgerRow[] {
  return rows.map((row) => {
    const resolvedTargetPath = resolveDelegationTargetPath(row);
    return {
      ...row,
      scopeLabel:
        row.scopeLabel ??
        (row.resourceType === "fund_account_balance_review_duty"
          ? "指定资金余额核对复核职责"
          : row.resourceType === "registered_principal_return"
            ? "指定垫资本金归还审批职责"
            : row.resourceType === "spot_procurement_approval_duty"
              ? "指定零星申请审批职责"
              : row.resourceType === "general_procurement_approval_duty"
                ? "指定综合采购审批职责"
                : "历史合同/结算/付款审批"),
      actingLabel: formatActingLabel(row, currentUserId),
      resolvedTargetPath,
      targetActionLabel: resolveDelegationTargetActionLabel(resolvedTargetPath),
      ...formatDeadline(row, now)
    };
  });
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value || !value.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function readDelegationSortText(row: DelegationLedgerRow, key: string): string {
  if (key === "businessCode") return row.businessCode ?? "";
  if (key === "projectName") return row.projectName ?? "";
  if (key === "fromUserName") return row.fromUserName ?? row.fromUserId ?? "";
  if (key === "toUserName") return row.toUserName ?? row.toUserId ?? "";
  return "";
}

export function getDelegationCreateDisabledReason(draft: DelegationCreateDraft): string {
  if (!draft.toUserId.trim()) {
    return "请先选择受托人";
  }

  const startsAt = parseDelegationDatetime(draft.startsAt);
  if (!startsAt) {
    return "请先填写正确的生效时间";
  }

  const endsAt = parseDelegationDatetime(draft.endsAt);
  if (!endsAt) {
    return "请先填写正确的失效时间";
  }

  if (endsAt.getTime() <= startsAt.getTime()) {
    return "失效时间必须晚于生效时间";
  }

  return "";
}

export function toDelegationIsoDatetime(raw: string): string {
  const date = parseDelegationDatetime(raw);
  if (!date) {
    throw new Error("请填写正确的委托时间");
  }

  return date.toISOString();
}

function formatActingLabel(
  row: ApprovalDelegationReadModel,
  currentUserId: string | null | undefined
): string {
  const fromName = row.fromUserName ?? row.fromUserId;
  const toName = row.toUserName ?? row.toUserId;

  if (currentUserId && row.toUserId === currentUserId) {
    return `代 ${fromName} 处理`;
  }

  if (currentUserId && row.fromUserId === currentUserId) {
    return `${toName} 代我处理`;
  }

  return `${fromName} -> ${toName}`;
}

function formatDeadline(
  row: ApprovalDelegationReadModel,
  now: Date
): Pick<DelegationLedgerRow, "deadlineLabel" | "deadlineTone"> {
  if (!row.enabled) {
    return { deadlineLabel: "已撤销", deadlineTone: "default" };
  }

  const startsAt = new Date(row.startsAt);
  const endsAt = new Date(row.endsAt);

  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
    return { deadlineLabel: "期限异常", deadlineTone: "danger" };
  }

  if (startsAt.getTime() > now.getTime()) {
    return { deadlineLabel: "未生效", deadlineTone: "primary" };
  }

  if (endsAt.getTime() < now.getTime()) {
    return { deadlineLabel: "已过期", deadlineTone: "danger" };
  }

  const endsDay = formatBeijingDate(row.endsAt, "");
  const todayDay = formatBeijingDate(now, "");
  const endsOn = startOfBeijingDate(endsDay);
  const daysLeft = Math.round((endsOn.getTime() - startOfBeijingDate(todayDay).getTime()) / 86400000);

  if (daysLeft <= 0) {
    return { deadlineLabel: "今日到期", deadlineTone: "danger" };
  }

  if (daysLeft === 1) {
    return { deadlineLabel: "明日到期", deadlineTone: "warning" };
  }

  if (daysLeft <= 6) {
    return { deadlineLabel: `${daysLeft} 天后到期`, deadlineTone: "warning" };
  }

  return { deadlineLabel: `${endsDay} 到期`, deadlineTone: "success" };
}

function startOfBeijingDate(day: string): Date {
  const [year = "0", month = "1", date = "1"] = day.split("-");
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(date)));
}

function parseDelegationDatetime(raw: string): Date | null {
  const value = raw.trim();
  if (!value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
