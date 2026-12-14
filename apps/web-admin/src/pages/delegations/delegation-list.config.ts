import type { PrimaryTableCol } from "tdesign-vue-next";
import type { ApprovalDelegationReadModel } from "../../api/core-flow-read.api";
import { formatBeijingDate } from "../../lib/date-display";

export type DelegationTone = "default" | "primary" | "warning" | "danger" | "success";

export interface DelegationLedgerRow extends ApprovalDelegationReadModel {
  scopeLabel: string;
  actingLabel: string;
  deadlineLabel: string;
  deadlineTone: DelegationTone;
}

export interface DelegationCreateDraft {
  toUserId: string;
  startsAt: string;
  endsAt: string;
}

export const delegationLedgerColumns: PrimaryTableCol<DelegationLedgerRow>[] = [
  { colKey: "fromUserName", title: "委托人", width: 112 },
  { colKey: "toUserName", title: "受托人", width: 112 },
  { colKey: "scopeLabel", title: "委托范围", minWidth: 160 },
  { colKey: "actingLabel", title: "处理标识", minWidth: 144 },
  { colKey: "startsAt", title: "生效时间", width: 176 },
  { colKey: "endsAt", title: "失效时间", width: 176 },
  { colKey: "deadlineLabel", title: "到期提醒", width: 112 },
  { colKey: "enabled", title: "状态", width: 96 },
  { colKey: "actions", title: "操作", width: 100 }
];

export function mapDelegationLedgerRows(
  rows: ApprovalDelegationReadModel[],
  currentUserId: string | null | undefined,
  now: Date = new Date()
): DelegationLedgerRow[] {
  return rows.map((row) => ({
    ...row,
    scopeLabel: row.scopeLabel ?? (row.resourceType === "fund_account_balance_review_duty" ? "指定资金余额核对复核职责" : row.resourceType === "spot_procurement_approval_duty" ? "指定零星申请审批职责" : "历史合同/结算/付款审批"),
    actingLabel: formatActingLabel(row, currentUserId),
    ...formatDeadline(row, now)
  }));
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
