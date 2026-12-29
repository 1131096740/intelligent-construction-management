import {
  chinaDateOnly,
  normalizeTemporaryAdvanceCounterpartyName,
  TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS,
  TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS,
  type ApprovalNodeMode,
  type RoleKey,
  type TemporaryContractAdvanceStatus
} from "@jiangkong/shared-domain";

export const TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE = "temporary_contract_advance" as const;
export const TEMPORARY_CONTRACT_ADVANCE_FLOW_TYPE = "temporary_contract_advance.approve" as const;
export const TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE =
  "temporary_contract_advance_expense_conversion" as const;
export const TEMPORARY_CONTRACT_ADVANCE_EXPENSE_FLOW_TYPE =
  "temporary_contract_advance_expense_conversion.approve" as const;
export const TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE =
  "temporary_contract_advance_event" as const;

export interface TemporaryAdvanceApprovalNodeTemplate {
  readonly name: string;
  readonly mode: "any";
  readonly roleKeys: readonly RoleKey[];
}

export interface TemporaryAdvanceParallelFrozenNode {
  name: string;
  mode: ApprovalNodeMode;
  roleKeys: RoleKey[];
  protocolVersion: 1;
  executionMode: "parallel" | "serial";
  approvedRoleKeys: string[];
}

/**
 * 四岗位特批（并联审批）：
 * 项目经理、合同部主管、财务主管、董事长/总经理（OR 签）并行办理，全部通过后进入待实付。
 */
export const TEMPORARY_ADVANCE_APPROVAL_NODES: readonly TemporaryAdvanceApprovalNodeTemplate[] = [
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
];

/**
 * 出口 3「转为无合同费用」双岗位特批（并联审批）：
 * 财务主管、董事长/总经理（OR 签）并行办理，全部通过后确认项目无合同成本。
 */
export const TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES: readonly TemporaryAdvanceApprovalNodeTemplate[] = [
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
];

export function buildParallelTemporaryAdvanceNodes(
  nodes: readonly { name: string; mode: ApprovalNodeMode; roleKeys: readonly RoleKey[] }[]
): TemporaryAdvanceParallelFrozenNode[] {
  return nodes.map((node) => ({
    name: node.name,
    mode: node.mode,
    roleKeys: [...node.roleKeys],
    protocolVersion: 1 as const,
    executionMode: "parallel" as const,
    approvedRoleKeys: []
  }));
}

export function buildSerialTemporaryAdvanceNodes(
  nodes: readonly { name: string; mode: ApprovalNodeMode; roleKeys: readonly RoleKey[] }[]
): TemporaryAdvanceParallelFrozenNode[] {
  return nodes.map((node) => ({
    name: node.name,
    mode: node.mode,
    roleKeys: [...node.roleKeys],
    protocolVersion: 1 as const,
    executionMode: "serial" as const,
    approvedRoleKeys: []
  }));
}

export function isExecutiveTemporaryAdvanceNode(node: { roleKeys?: unknown }): boolean {
  const roleKeys = Array.isArray(node.roleKeys) ? node.roleKeys : [];
  return roleKeys.some((role) => role === "chairman" || role === "general_manager");
}

export const OPEN_OVERDUE_BLOCKING_STATUSES: readonly TemporaryContractAdvanceStatus[] = [
  "approved_pending_payment",
  "partially_paid",
  "paid_open"
];

export const ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES: readonly TemporaryContractAdvanceStatus[] = [
  "partially_paid",
  "paid_open"
];

export function statusLabelOfTemporaryAdvance(status: string): string {
  if (status === "draft") return "草稿";
  return (
    TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS[status as TemporaryContractAdvanceStatus] ?? status
  );
}

export function expenseCategoryLabelOf(code: string): string {
  return (
    TEMPORARY_ADVANCE_EXPENSE_CATEGORY_OPTIONS.find((item) => item.value === code)?.label ?? code
  );
}

export function parseChinaDateOnlyToUtcMidnight(dateText: string): Date {
  const trimmed = dateText.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new Error("日期格式必须为 YYYY-MM-DD");
  }
  const date = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== trimmed) {
    throw new Error("日期不是有效的自然日");
  }
  return date;
}

export function dateOnlyStringFromDbDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function computeOverdueDays(expectedSignDate: Date, asOf: Date = new Date()): number {
  const expectedText = dateOnlyStringFromDbDate(expectedSignDate);
  const todayText = chinaDateOnly(asOf);
  if (todayText <= expectedText) return 0;
  const expectedMs = Date.parse(`${expectedText}T00:00:00.000Z`);
  const todayMs = Date.parse(`${todayText}T00:00:00.000Z`);
  return Math.max(0, Math.floor((todayMs - expectedMs) / 86_400_000));
}

export interface TemporaryAdvanceBalanceSnapshot {
  openBalanceCents: bigint;
  pendingExpenseCents: bigint;
  availableForClosureCents: bigint;
  isOverdue: boolean;
  overdueDays: number;
}

export function computeTemporaryAdvanceBalances(
  row: {
    status: string;
    paidAmountCents: bigint;
    convertedAmountCents: bigint;
    refundedAmountCents: bigint;
    expenseConvertedAmountCents: bigint;
    expectedSignDate: Date;
  },
  pendingExpenseCents: bigint,
  asOf: Date = new Date()
): TemporaryAdvanceBalanceSnapshot {
  const settledCents =
    row.convertedAmountCents + row.refundedAmountCents + row.expenseConvertedAmountCents;
  const openBalanceCents =
    row.paidAmountCents > settledCents ? row.paidAmountCents - settledCents : 0n;
  const availableForClosureCents =
    openBalanceCents > pendingExpenseCents ? openBalanceCents - pendingExpenseCents : 0n;
  const rawOverdueDays = computeOverdueDays(row.expectedSignDate, asOf);
  const stillBlocking =
    OPEN_OVERDUE_BLOCKING_STATUSES.includes(row.status as TemporaryContractAdvanceStatus) &&
    (openBalanceCents > 0n || row.status === "approved_pending_payment");
  return {
    openBalanceCents,
    pendingExpenseCents,
    availableForClosureCents,
    isOverdue: stillBlocking && rawOverdueDays > 0,
    overdueDays: stillBlocking ? rawOverdueDays : 0
  };
}

/**
 * 根据累计实付额度与三出口核销进度推导暂付款状态。
 *
 * 业务不变量：
 * 仅当已实付累计达到批准额度（paidAmountCents >= approvedCents）且已实付金额已全部核销
 * （settledCents >= paidAmountCents）时，单据才进入终态 `closed`；
 * 若处于分次实付中（0 < paidAmountCents < approvedCents），即便已付部分已被 100% 核销
 * （openBalanceCents === 0），仍须保持 `partially_paid`，以便出纳继续实付剩余已批准额度
 * （同时 `computeTemporaryAdvanceBalances` 会在 `openBalanceCents === 0` 时解除超期拦截）。
 */
export function deriveStatusAfterPaymentOrClosure(row: {
  approvedAmountCents: bigint | null;
  requestedAmountCents: bigint;
  paidAmountCents: bigint;
  voidedRemainingAmountCents?: bigint | null;
  convertedAmountCents: bigint;
  refundedAmountCents: bigint;
  expenseConvertedAmountCents: bigint;
}): TemporaryContractAdvanceStatus {
  const approvedCents = row.approvedAmountCents ?? row.requestedAmountCents;
  const effectiveApprovedCents =
    approvedCents - (row.voidedRemainingAmountCents ?? 0n);
  const settledCents =
    row.convertedAmountCents + row.refundedAmountCents + row.expenseConvertedAmountCents;
  if (row.paidAmountCents === 0n) {
    return "approved_pending_payment";
  }
  if (row.paidAmountCents >= effectiveApprovedCents && settledCents >= row.paidAmountCents) {
    return "closed";
  }
  if (row.paidAmountCents < effectiveApprovedCents) {
    return "partially_paid";
  }
  return "paid_open";
}

export interface CounterpartyMatchTarget {
  payeeBusinessPartyId?: string | null;
  payeeCreditCodeSnapshot?: string | null;
  payeeNormalizedName: string;
}

/**
 * 同一项目内收款方同源判定（防止通过空格、大小写或漏填信用代码绕过超期拦截）。
 */
export function matchesCounterpartyIdentity(
  existing: CounterpartyMatchTarget,
  incoming: CounterpartyMatchTarget
): boolean {
  if (
    existing.payeeBusinessPartyId &&
    incoming.payeeBusinessPartyId &&
    existing.payeeBusinessPartyId === incoming.payeeBusinessPartyId
  ) {
    return true;
  }
  const existingCode = existing.payeeCreditCodeSnapshot?.trim().toUpperCase();
  const incomingCode = incoming.payeeCreditCodeSnapshot?.trim().toUpperCase();
  if (existingCode && incomingCode && existingCode === incomingCode) {
    return true;
  }
  return (
    normalizeTemporaryAdvanceCounterpartyName(existing.payeeNormalizedName) ===
    normalizeTemporaryAdvanceCounterpartyName(incoming.payeeNormalizedName)
  );
}

export function formatYuanFromCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const yuan = abs / 100n;
  const fen = (abs % 100n).toString().padStart(2, "0");
  const withCommas = yuan.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  return `${negative ? "-" : ""}${withCommas}.${fen}`;
}
