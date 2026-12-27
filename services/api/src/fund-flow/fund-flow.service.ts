import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  buildLedgerWorkbook,
  shanghaiDateStamp,
  streamLedgerWorkbook,
  type LedgerExcelColumn,
  type StreamedLedgerWorkbook
} from "../core-flow/ledger-excel";
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import { resolveStreamLedgerWatermark } from "../core-flow/business-ledger-export";
import { PrismaService } from "../database/prisma.service";

/**
 * FND-23 资金流水读取模型。
 *
 * 行来自正式经营事实的现金影响分录（与经营总览同一事实源），不另建影子流水。
 * 到账/付款/转入/转出/退款按来源与事实类型分类；余额变化按持有主体逐笔滚动。
 * 权限：财务、财务主管、综合主管、总经理、董事长看全部可见项目；
 * 项目经理只看自己项目相关资金。导出与列表同一筛选与权限。
 */
export const FUND_FLOW_TYPES = [
  "receipt",
  "payment",
  "transfer_in",
  "transfer_out",
  "refund"
] as const;
export type FundFlowType = (typeof FUND_FLOW_TYPES)[number];

export const FUND_FLOW_SORTS = [
  "occurredAt:desc",
  "occurredAt:asc",
  "createdAt:desc",
  "createdAt:asc",
  "amount:desc",
  "amount:asc"
] as const;
export type FundFlowSort = (typeof FUND_FLOW_SORTS)[number];

const CASH_IMPACT_KINDS = [
  "construction_enterprise_funds_increase",
  "construction_enterprise_funds_decrease",
  "company_project_funds_increase",
  "company_project_funds_decrease",
  "public_cash_funds_increase",
  "public_cash_funds_decrease"
] as const;

const TYPE_LABELS: Record<FundFlowType, string> = {
  receipt: "到账",
  payment: "付款",
  transfer_in: "转入",
  transfer_out: "转出",
  refund: "退款"
};

export interface FundFlowRow {
  [key: string]: unknown;
  id: string;
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  occurredAt: string;
  createdAt: string;
  holderKind: string;
  holderId: string;
  holderName: string;
  counterpartyName: string | null;
  handlerName: string | null;
  direction: "in" | "out";
  directionLabel: "流入" | "流出";
  type: FundFlowType;
  typeLabel: string;
  entryKind: string;
  isReversal: boolean;
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceTypeLabel: string;
  sourceBusinessCode: string;
  paymentRequestId?: string | null;
  targetPath?: string | null;
  description: string | null;
}

type FundFlowExportRow = FundFlowRow & {
  inflowAmountYuan: string | null;
  outflowAmountYuan: string | null;
  netChangeYuan: string;
};

export interface FundFlowPage {
  rows: FundFlowRow[];
  summary: {
    inflowCents: string;
    outflowCents: string;
    refundCents: string;
    netCashFlowCents: string;
    rowCount: number;
  };
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  filters: {
    projectId: string | null;
    companyEntityId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    type: FundFlowType | null;
    keyword: string | null;
    sort: FundFlowSort;
  };
}

const SOURCE_LABELS: Record<string, string> = {
  payment_execution: "合同付款",
  expense_claim: "费用报销",
  expense_claim_approval: "费用报销",
  expense_claim_payment_execution: "费用报销付款",
  expense_claim_refund: "费用报销退款",
  employee_project_loan_entry: "员工暂支/借款",
  spot_procurement_payment: "零星材料付款",
  spot_procurement_payment_execution: "零星材料付款",
  temporary_contract_advance: "待补合同暂付款",
  temporary_contract_advance_event: "待补合同暂付款",
  temporary_contract_advance_execution: "待补合同暂付款",
  temporary_contract_advance_refund: "待补合同暂付款退款",
  offline_paid_backfill: "线下已付补录",
  fund_execution: "资金执行",
  fund_execution_case: "资金执行",
  fund_movement: "资金调度",
  company_transfer_event: "公司互转",
  company_transfer: "公司互转",
  fund_principal_return: "垫资本金归还",
  principal_return: "垫资本金归还",
  project_cash_return: "项目现金回流",
  non_operating_income: "营业外收入",
  fund_account_advance: "垫资借款",
  registered_fund_advance: "垫资借款",
  clearing_event_version: "清分",
  clearing_case: "清分",
  project_fund_dispute_entry: "一般争议资金",
  project_fund_dispute: "一般争议资金",
  project_necessary_expense_reserve_entry: "必要费用准备",
  project_upstream_fund_fact: "施工企业资金",
  project_affiliate_payment_fact: "施工企业付款",
  project_affiliate_contract_fact: "施工企业合同",
  spot_procurement_refund: "零星材料退款",
  payment_refund: "付款退款",
  payment_execution_refund: "付款退款",
  owner_settlement: "业主结算",
  project_owner_settlement_entry: "业主结算登记",
  owner_receipt: "业主收款",
  project_receipt: "项目收款",
  history_expense: "历史费用核实入账",
  history_expense_batch: "历史费用核实入账",
  historical_expense: "历史费用核实入账",
  operating_takeover: "历史经营接管",
  outbound_loan_write_off: "对外出借坏账核销"
};

function yuanNumber(cents: string): string {
  const value = BigInt(cents);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const yuan = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${yuan}.${fraction}`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isTemporaryAdvanceRefund(
  sourceType: string,
  sourceBusinessId?: string | null,
  sourceSnapshot?: unknown
): boolean {
  if (sourceType !== "temporary_contract_advance_event") return false;
  const snapshot = record(sourceSnapshot);
  return (
    text(snapshot.eventKind) === "refund" ||
    (typeof sourceBusinessId === "string" && sourceBusinessId.startsWith("refund:"))
  );
}

function resolveSourceTypeLabel(
  sourceType: string,
  sourceBusinessId?: string | null,
  sourceSnapshot?: unknown
): string {
  if (isTemporaryAdvanceRefund(sourceType, sourceBusinessId, sourceSnapshot)) {
    return SOURCE_LABELS.temporary_contract_advance_refund;
  }
  return SOURCE_LABELS[sourceType] ?? "其他资金事实";
}

function isNegativeCashAdjustment(
  entryKind: string | null | undefined,
  impactKind: string,
  impactDirection: string
): boolean {
  if (entryKind === "reversal") return true;
  if (entryKind === "correction") {
    const isIncreaseKind =
      impactKind === "company_project_funds_increase" ||
      impactKind === "construction_enterprise_funds_increase" ||
      impactKind === "public_cash_funds_increase";
    const isDecreaseKind =
      impactKind === "company_project_funds_decrease" ||
      impactKind === "construction_enterprise_funds_decrease" ||
      impactKind === "public_cash_funds_decrease";
    if (isIncreaseKind && impactDirection === "decrease") return true;
    if (isDecreaseKind && impactDirection === "increase") return true;
  }
  return false;
}

function resolveFlowTypeLabel(
  type: FundFlowType,
  entryKind: string,
  isReversal: boolean
): string {
  const base = TYPE_LABELS[type];
  if (!isReversal) return base;
  return entryKind === "correction" ? `${base}调减` : `${base}冲销`;
}

function dateOnlyMiddayUtc(dateOnly: string): Date {
  return new Date(`${dateOnly}T04:00:00.000Z`);
}

function resolveFundFlowPaymentRequestId(
  sourceType: string,
  paymentRequestId: string | null | undefined,
  sourceSnapshot?: unknown
): string | null {
  if (
    sourceType !== "payment_execution" &&
    sourceType !== "payment_refund" &&
    sourceType !== "payment_execution_refund"
  ) {
    return null;
  }
  return text(paymentRequestId) ?? text(record(sourceSnapshot).paymentRequestId);
}

function resolveFundFlowTargetPath(input: {
  sourceType: string;
  projectId: string;
  sourceBusinessId?: string | null;
  sourceSnapshot?: unknown;
  paymentRequestId?: string | null;
  expenseClaimId?: string | null;
  spotPaymentId?: string | null;
  temporaryAdvanceId?: string | null;
  fundExecutionCaseKey?: string | null;
  clearingCaseId?: string | null;
  disputeId?: string | null;
}): string | null {
  const snapshot = record(input.sourceSnapshot);
  const sourceId = text(input.sourceBusinessId);
  const paymentRequestId =
    text(input.paymentRequestId) ?? text(snapshot.paymentRequestId);
  const expenseClaimId =
    text(input.expenseClaimId) ??
    text(snapshot.expenseClaimId) ??
    text(snapshot.claimId) ??
    text(snapshot.sourceExpenseClaimId);
  const spotPaymentId =
    text(input.spotPaymentId) ??
    text(snapshot.spotProcurementPaymentId) ??
    text(snapshot.paymentId);
  const spotProcurementId =
    text(snapshot.spotProcurementId) ?? text(snapshot.procurementId);
  const temporaryAdvanceId =
    text(input.temporaryAdvanceId) ??
    text(snapshot.temporaryAdvanceId) ??
    text(snapshot.temporaryContractAdvanceId) ??
    text(snapshot.advanceId);
  const fundExecutionCaseKey =
    text(input.fundExecutionCaseKey) ??
    text(snapshot.caseKey) ??
    text(snapshot.caseId);
  const clearingCaseId =
    text(input.clearingCaseId) ??
    text(snapshot.clearingCaseId) ??
    text(snapshot.caseId);
  const disputeId =
    text(input.disputeId) ?? text(snapshot.disputeId);

  switch (input.sourceType) {
    case "payment_execution":
      return paymentRequestId
        ? `/付款管理/${encodeURIComponent(paymentRequestId)}`
        : null;
    case "payment_refund":
    case "payment_execution_refund":
      if (paymentRequestId) return `/付款管理/${encodeURIComponent(paymentRequestId)}`;
      if (spotPaymentId) return `/零星材料付款/${encodeURIComponent(spotPaymentId)}`;
      if (expenseClaimId) return `/费用与报销/${encodeURIComponent(expenseClaimId)}`;
      return null;
    case "expense_claim":
    case "expense_claim_approval": {
      const id = expenseClaimId ?? sourceId;
      return id ? `/费用与报销/${encodeURIComponent(id)}` : null;
    }
    case "expense_claim_payment_execution":
    case "expense_claim_refund":
      return expenseClaimId ? `/费用与报销/${encodeURIComponent(expenseClaimId)}` : null;
    case "employee_project_loan_entry": {
      if (expenseClaimId) return `/费用与报销/${encodeURIComponent(expenseClaimId)}`;
      const offlineId = text(snapshot.sourceOfflineBackfillId);
      if (offlineId) return `/线下已付补录/${encodeURIComponent(offlineId)}`;
      return null;
    }
    case "spot_procurement_payment": {
      const id = spotPaymentId ?? sourceId;
      return id ? `/零星材料付款/${encodeURIComponent(id)}` : null;
    }
    case "spot_procurement_payment_execution":
    case "spot_procurement_refund":
      if (spotPaymentId) return `/零星材料付款/${encodeURIComponent(spotPaymentId)}`;
      if (spotProcurementId) return `/零星采购/${encodeURIComponent(spotProcurementId)}`;
      return null;
    case "temporary_contract_advance": {
      const id = temporaryAdvanceId ?? sourceId;
      return id ? `/待补合同暂付款/${encodeURIComponent(id)}` : null;
    }
    case "temporary_contract_advance_event":
    case "temporary_contract_advance_execution":
    case "temporary_contract_advance_refund":
      return temporaryAdvanceId
        ? `/待补合同暂付款/${encodeURIComponent(temporaryAdvanceId)}`
        : null;
    case "offline_paid_backfill":
      return sourceId ? `/线下已付补录/${encodeURIComponent(sourceId)}` : null;
    case "fund_execution":
    case "fund_execution_case":
      return fundExecutionCaseKey
        ? `/资金执行案件?recordId=${encodeURIComponent(fundExecutionCaseKey)}`
        : "/资金执行案件";
    case "company_transfer_event":
    case "company_transfer": {
      const eventId = text(snapshot.eventId) ?? text(snapshot.transferId) ?? sourceId;
      return eventId
        ? `/公司互转台账?recordId=${encodeURIComponent(eventId)}`
        : null;
    }
    case "fund_movement":
      return sourceId
        ? `/资金移动工作台?recordId=${encodeURIComponent(sourceId)}`
        : "/资金移动工作台";
    case "fund_principal_return":
    case "principal_return": {
      const appId = text(snapshot.applicationId) ?? sourceId;
      return appId ? `/垫资本金归还/${encodeURIComponent(appId)}` : null;
    }
    case "project_cash_return":
      return sourceId ? `/资金账户/项目现金回流/${encodeURIComponent(sourceId)}` : null;
    case "non_operating_income":
      return sourceId ? `/资金账户/营业外收入/${encodeURIComponent(sourceId)}` : null;
    case "fund_account_advance":
    case "registered_fund_advance":
      return sourceId ? `/资金账户/垫资借款/${encodeURIComponent(sourceId)}` : null;
    case "clearing_event_version":
    case "clearing_case": {
      const id = clearingCaseId ?? (input.sourceType === "clearing_case" ? sourceId : null);
      return id
        ? `/清分工作台?recordId=${encodeURIComponent(id)}&projectId=${encodeURIComponent(input.projectId)}`
        : null;
    }
    case "project_fund_dispute_entry":
    case "project_fund_dispute": {
      const id = disputeId ?? (input.sourceType === "project_fund_dispute" ? sourceId : null);
      return id
        ? `/一般争议资金?recordId=${encodeURIComponent(id)}&projectId=${encodeURIComponent(input.projectId)}`
        : null;
    }
    case "project_necessary_expense_reserve_entry":
      return sourceId
        ? `/必要费用准备?recordId=${encodeURIComponent(sourceId)}&projectId=${encodeURIComponent(input.projectId)}`
        : null;
    case "owner_settlement":
    case "project_owner_settlement_entry":
    case "owner_receipt":
    case "project_receipt":
      return `/项目经营?projectId=${encodeURIComponent(input.projectId)}&tab=upstream`;
    case "project_upstream_fund_fact":
    case "project_affiliate_payment_fact":
    case "project_affiliate_contract_fact":
      return `/项目经营?projectId=${encodeURIComponent(input.projectId)}&tab=affiliate`;
    case "history_expense":
    case "history_expense_batch":
    case "historical_expense": {
      const batchId = text(snapshot.batchId) ?? sourceId;
      return batchId
        ? `/历史费用核实入账?recordId=${encodeURIComponent(batchId)}&projectId=${encodeURIComponent(input.projectId)}`
        : null;
    }
    case "operating_takeover":
      return `/历史经营接管?projectId=${encodeURIComponent(input.projectId)}`;
    case "outbound_loan_write_off":
      return sourceId ? `/借款总台账/坏账核销/${encodeURIComponent(sourceId)}` : null;
    default:
      return null;
  }
}

function resolveCounterpartyName(input: {
  affiliateNameSnapshot: string;
  subjectSnapshot: unknown;
  sourceSnapshot?: unknown;
  holderKind: string;
  holderId: string;
  holderDisplayName: string;
  direction: "in" | "out";
}): string | null {
  const snapshot = record(input.subjectSnapshot);
  const roleOrder =
    input.direction === "out"
      ? ["payee", "creditor", "counterparty", "supplier", "actualPayer", "debtor"]
      : ["actualPayer", "debtor", "payer", "counterparty", "payee", "creditor"];
  for (const role of roleOrder) {
    const subject = record(snapshot[role]);
    const name = text(subject.name);
    if (!name) continue;
    const isSameHolder =
      subject.id === input.holderId ||
      subject.companyEntityId === input.holderId ||
      subject.companyEntityVersionId === input.holderId ||
      name === input.holderDisplayName;
    if (!isSameHolder) {
      return name;
    }
  }
  const src = record(input.sourceSnapshot);
  for (const key of [
    "counterpartyName",
    "payeeName",
    "payeeNameSnapshot",
    "payerName",
    "supplierName",
    "applicantName"
  ]) {
    const candidate = text(src[key]);
    if (candidate && candidate !== input.holderDisplayName) {
      return candidate;
    }
  }
  const affiliate = text(input.affiliateNameSnapshot);
  if (
    input.holderKind !== "construction_enterprise" &&
    affiliate &&
    affiliate !== input.holderDisplayName
  ) {
    return affiliate;
  }
  return null;
}

function escapeSqlLikePattern(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function classify(
  fact: {
    sourceType: string;
    factKind: string;
    sourceBusinessId?: string | null;
    sourceSnapshot?: unknown;
  },
  direction: "in" | "out",
  isReversal = false
): FundFlowType {
  if (
    fact.sourceType.includes("refund") ||
    fact.factKind.includes("refund") ||
    isTemporaryAdvanceRefund(fact.sourceType, fact.sourceBusinessId, fact.sourceSnapshot)
  ) {
    return "refund";
  }
  const effectiveDirection: "in" | "out" = isReversal
    ? direction === "in"
      ? "out"
      : "in"
    : direction;
  if (
    fact.factKind === "fund_movement" ||
    ["company_transfer_event", "fund_movement", "project_upstream_fund_fact"].includes(
      fact.sourceType
    )
  ) {
    return effectiveDirection === "in" ? "transfer_in" : "transfer_out";
  }
  return effectiveDirection === "in" ? "receipt" : "payment";
}

function holderName(
  fact: {
    affiliateNameSnapshot: string;
    subjectSnapshot: unknown;
  },
  kind: string,
  id: string
): string {
  if (kind === "construction_enterprise") return fact.affiliateNameSnapshot;
  if (kind === "public_cash") return "公共现金";
  const snapshot = record(fact.subjectSnapshot);
  for (const role of ["actualPayer", "debtor", "creditor", "payee"]) {
    const subject = record(snapshot[role]);
    if (
      (subject.id === id || subject.companyEntityId === id || subject.companyEntityVersionId === id) &&
      text(subject.name)
    ) {
      return text(subject.name)!;
    }
  }
  return "公司资料待核对";
}

type FundFlowSqlRow = {
  factId: string;
  impactId: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  occurredAt: Date;
  createdAt?: Date | string | null;
  holderKind: string;
  holderId: string;
  affiliateNameSnapshot: string;
  subjectSnapshot: unknown;
  direction: "in" | "out";
  flowType: FundFlowType;
  entryKind?: string | null;
  isReversal?: boolean | null;
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceBusinessId?: string | null;
  paymentExecutionId?: string | null;
  sourceSnapshot?: unknown;
  paymentRequestId?: string | null;
  expenseClaimId?: string | null;
  spotPaymentId?: string | null;
  temporaryAdvanceId?: string | null;
  fundExecutionCaseKey?: string | null;
  clearingCaseId?: string | null;
  disputeId?: string | null;
  handlerName?: string | null;
  sourceBusinessCode: string;
  description: string | null;
};

type FundFlowKeysetCursor = {
  occurredAt: Date;
  factId: string;
  impactId: string;
};

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function formatBeijingDateTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return typeof value === "string" ? value : "";
  }
  return new Date(date.getTime() + BEIJING_OFFSET_MS)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

function toFundFlowExportRow(row: FundFlowRow): FundFlowExportRow {
  const amount = BigInt(row.amountCents);
  const absAmount = amount < 0n ? -amount : amount;
  const isReversal = Boolean(row.isReversal);
  const signedNet = row.direction === "in" ? absAmount : -absAmount;
  let inflowAmountYuan: string | null = null;
  let outflowAmountYuan: string | null = null;
  if (!isReversal) {
    if (row.direction === "in") {
      inflowAmountYuan = yuanNumber(absAmount.toString());
    } else {
      outflowAmountYuan = yuanNumber(absAmount.toString());
    }
  } else if (row.direction === "in") {
    // 冲销原流出（红字冲减流出，不虚增流入）
    outflowAmountYuan = yuanNumber((-absAmount).toString());
  } else {
    // 冲销原流入（红字冲减流入，不虚增流出）
    inflowAmountYuan = yuanNumber((-absAmount).toString());
  }
  return {
    ...row,
    occurredAt: formatBeijingDateTime(row.occurredAt),
    amountCents: yuanNumber(absAmount.toString()),
    balanceAfterCents: yuanNumber(row.balanceAfterCents),
    inflowAmountYuan,
    outflowAmountYuan,
    netChangeYuan: yuanNumber(signedNet.toString())
  };
}

/** 财务/综合/领导看全部可见项目；项目经理只保留自己项目。 */
export function allowedFundFlowProjectIds(
  visibleProjectIds: readonly string[],
  rolesByProject: ReadonlyMap<string, readonly string[]>
): string[] {
  return visibleProjectIds.filter((projectId) =>
    canPerform("fund_flow.read", (rolesByProject.get(projectId) ?? []) as never)
  );
}

@Injectable()
export class FundFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly audit: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async list(projectId: string | null, actor: string, raw: Record<string, unknown>) {
    const page = this.page(raw.page);
    const pageSize = this.pageSize(raw.pageSize);
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    if (this.canUseSqlPushdown()) {
      return this.listViaSqlPushdown(resolved, page, pageSize);
    }
    const filtered = await this.readFromResolved(resolved);
    const total = filtered.rows.length;
    const start = (page - 1) * pageSize;
    return {
      rows: filtered.rows.slice(start, start + pageSize),
      summary: filtered.summary,
      meta: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize)
      },
      filters: filtered.filters
    } satisfies FundFlowPage;
  }

  private exportColumns(): LedgerExcelColumn<FundFlowExportRow>[] {
    return [
      { header: "项目编号", key: "projectCode", required: true, width: 16 },
      { header: "项目名称", key: "projectName", required: true, width: 24 },
      { header: "发生时间", key: "occurredAt", required: true, width: 20 },
      { header: "资金主体", key: "holderName", required: true, width: 22 },
      { header: "方向", key: "directionLabel", required: true, width: 8 },
      { header: "类型", key: "typeLabel", required: true, width: 12 },
      { header: "金额（元）", key: "amountCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00" },
      { header: "余额（元）", key: "balanceAfterCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00" },
      { header: "来源", key: "sourceTypeLabel", required: true, width: 18 },
      { header: "业务编号", key: "sourceBusinessCode", required: true, width: 24 },
      { header: "说明", key: "description", width: 30 },
      { header: "流入金额（元）", key: "inflowAmountYuan", required: true, width: 16, kind: "number", numFmt: "#,##0.00", total: "sum" },
      { header: "流出金额（元）", key: "outflowAmountYuan", required: true, width: 16, kind: "number", numFmt: "#,##0.00", total: "sum" },
      { header: "净变动（元）", key: "netChangeYuan", required: true, width: 16, kind: "number", numFmt: "+#,##0.00;-#,##0.00;0.00", total: "sum" },
      { header: "对手方", key: "counterpartyName", width: 22 },
      { header: "经办人", key: "handlerName", width: 14 }
    ];
  }

  private sqlOrderByClause(sort: FundFlowSort): Prisma.Sql {
    switch (sort) {
      case "occurredAt:asc":
        return Prisma.sql`ORDER BY m."occurredAt" ASC, m."factId" COLLATE "C" ASC, m."impactId" COLLATE "C" ASC`;
      case "createdAt:desc":
        return Prisma.sql`ORDER BY m."createdAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC`;
      case "createdAt:asc":
        return Prisma.sql`ORDER BY m."createdAt" ASC, m."factId" COLLATE "C" ASC, m."impactId" COLLATE "C" ASC`;
      case "amount:desc":
        return Prisma.sql`ORDER BY m."amountCentsNum" DESC, m."occurredAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC`;
      case "amount:asc":
        return Prisma.sql`ORDER BY m."amountCentsNum" ASC, m."occurredAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC`;
      case "occurredAt:desc":
      default:
        return Prisma.sql`ORDER BY m."occurredAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC`;
    }
  }

  private buildSqlMatchedCtes(
    baseCtes: Prisma.Sql,
    keyword: string | null
  ): Prisma.Sql {
    const keywordWhereSql = keyword
      ? (() => {
          const pattern = `%${escapeSqlLikePattern(keyword)}%`;
          return Prisma.sql`
            WHERE (
              COALESCE(p."name", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(p."code", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."description", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceBusinessCode", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(u."name", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."affiliateNameSnapshot", '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'payee'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'creditor'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'actualPayer'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'debtor'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'counterparty'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'payer'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."subjectSnapshot"->'supplier'->>'name', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'counterpartyName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'payeeName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'payeeNameSnapshot', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'payerName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'supplierName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'applicantName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'handlerName', '') ILIKE ${pattern} ESCAPE '\\'
              OR (CASE WHEN w."holderKind" = 'public_cash' THEN '公共现金' ELSE '' END) ILIKE ${pattern} ESCAPE '\\'
            )
          `;
        })()
      : Prisma.empty;

    return Prisma.sql`
      ${baseCtes},
      windowed AS (
        SELECT
          "factId",
          "impactId",
          "projectId",
          "occurredAt",
          "createdAt",
          "recordedByUserId",
          "confirmedByUserId",
          "holderKind",
          "holderId",
          "affiliateNameSnapshot",
          "subjectSnapshot",
          "direction",
          "flowType",
          "entryKind",
          "isReversal",
          "amountCents" AS "amountCentsNum",
          "amountCents"::text AS "amountCents",
          "balanceAfterCents",
          "sourceType",
          "sourceBusinessId",
          "paymentExecutionId",
          "fundExecutionCaseId",
          "sourceSnapshot",
          "sourceBusinessCode",
          "description"
        FROM filtered
      ),
      matched AS (
        SELECT
          w."factId",
          w."impactId",
          w."projectId",
          COALESCE(p."code", '') AS "projectCode",
          COALESCE(p."name", '项目资料待核对') AS "projectName",
          w."occurredAt",
          w."createdAt",
          w."holderKind",
          w."holderId",
          w."affiliateNameSnapshot",
          w."subjectSnapshot",
          w."direction",
          w."flowType",
          w."entryKind",
          w."isReversal",
          w."amountCentsNum",
          w."amountCents",
          w."balanceAfterCents",
          w."sourceType",
          w."sourceBusinessId",
          w."paymentExecutionId",
          w."fundExecutionCaseId",
          w."sourceSnapshot",
          u."name" AS "handlerName",
          w."sourceBusinessCode",
          w."description"
        FROM windowed w
        LEFT JOIN "Project" p ON p."id" = w."projectId"
        LEFT JOIN "User" u ON u."id" = COALESCE(NULLIF(w."recordedByUserId", ''), NULLIF(w."confirmedByUserId", ''))
        ${keywordWhereSql}
      )
    `;
  }

  private queryWindowedBatchSql(
    baseCtes: Prisma.Sql,
    pagination:
      | { mode: "offset"; limit: number; offset: number; sort?: FundFlowSort; keyword?: string | null }
      | { mode: "keyset"; limit: number; cursor: FundFlowKeysetCursor | null; keyword?: string | null }
  ): Prisma.Sql {
    const matchedCtes = this.buildSqlMatchedCtes(baseCtes, pagination.keyword ?? null);
    const keysetWhereSql =
      pagination.mode === "keyset" && pagination.cursor
        ? Prisma.sql`
          WHERE (
            m."occurredAt" < ${pagination.cursor.occurredAt}
            OR (
              m."occurredAt" = ${pagination.cursor.occurredAt}
              AND (
                m."factId" COLLATE "C" < ${pagination.cursor.factId}
                OR (
                  m."factId" COLLATE "C" = ${pagination.cursor.factId}
                  AND m."impactId" COLLATE "C" < ${pagination.cursor.impactId}
                )
              )
            )
          )
        `
        : Prisma.empty;
    const orderBySql =
      pagination.mode === "offset"
        ? this.sqlOrderByClause(pagination.sort ?? "occurredAt:desc")
        : Prisma.sql`ORDER BY m."occurredAt" DESC, m."factId" COLLATE "C" DESC, m."impactId" COLLATE "C" DESC`;
    const limitOffsetSql =
      pagination.mode === "offset"
        ? Prisma.sql`LIMIT ${pagination.limit} OFFSET ${pagination.offset}`
        : Prisma.sql`LIMIT ${pagination.limit}`;

    return Prisma.sql`
      ${matchedCtes}
      SELECT
        m."factId",
        m."impactId",
        m."projectId",
        m."projectCode",
        m."projectName",
        m."occurredAt",
        m."createdAt",
        m."holderKind",
        m."holderId",
        m."affiliateNameSnapshot",
        m."subjectSnapshot",
        m."direction",
        m."flowType",
        m."entryKind",
        m."isReversal",
        m."amountCents",
        m."balanceAfterCents",
        m."sourceType",
        m."sourceBusinessId",
        m."paymentExecutionId",
        m."sourceSnapshot",
        COALESCE(pe."paymentRequestId", per."paymentRequestId") AS "paymentRequestId",
        COALESCE(epe."expenseClaimId", eple."sourceExpenseClaimId", per_exp."expenseClaimId") AS "expenseClaimId",
        COALESCE(spe."paymentId", per_spot."paymentId") AS "spotPaymentId",
        COALESCE(tae."temporaryAdvanceId", tar."temporaryAdvanceId") AS "temporaryAdvanceId",
        fec."caseKey" AS "fundExecutionCaseKey",
        cev."clearingCaseId" AS "clearingCaseId",
        pfde."disputeId" AS "disputeId",
        m."handlerName",
        m."sourceBusinessCode",
        m."description"
      FROM matched m
      LEFT JOIN "PaymentExecution" pe
        ON m."sourceType" = 'payment_execution'
       AND pe."id" = COALESCE(m."paymentExecutionId", m."sourceBusinessId")
      LEFT JOIN "ExpenseClaimPaymentExecution" epe
        ON m."sourceType" = 'expense_claim_payment_execution'
       AND epe."id" = m."sourceBusinessId"
      LEFT JOIN "EmployeeProjectLoanEntry" eple
        ON m."sourceType" = 'employee_project_loan_entry'
       AND eple."id" = m."sourceBusinessId"
      LEFT JOIN "SpotProcurementPaymentExecution" spe
        ON m."sourceType" = 'spot_procurement_payment_execution'
       AND spe."id" = m."sourceBusinessId"
      LEFT JOIN "TemporaryContractAdvanceExecution" tae
        ON (
          (m."sourceType" = 'temporary_contract_advance_execution' AND tae."id" = m."sourceBusinessId")
          OR (
            m."sourceType" = 'temporary_contract_advance_event'
            AND m."sourceBusinessId" LIKE 'exec:%'
            AND tae."id" = SUBSTRING(m."sourceBusinessId" FROM 6)
          )
        )
      LEFT JOIN "TemporaryContractAdvanceRefund" tar
        ON (
          (m."sourceType" = 'temporary_contract_advance_refund' AND tar."id" = m."sourceBusinessId")
          OR (
            m."sourceType" = 'temporary_contract_advance_event'
            AND m."sourceBusinessId" LIKE 'refund:%'
            AND tar."id" = SUBSTRING(m."sourceBusinessId" FROM 8)
          )
        )
      LEFT JOIN "PaymentExecutionRefund" per
        ON m."sourceType" IN ('payment_refund', 'payment_execution_refund', 'spot_procurement_refund', 'expense_claim_refund')
       AND per."id" = m."sourceBusinessId"
      LEFT JOIN "ExpenseClaimPaymentExecution" per_exp
        ON per."expenseClaimPaymentExecutionId" IS NOT NULL
       AND per_exp."id" = per."expenseClaimPaymentExecutionId"
      LEFT JOIN "SpotProcurementPaymentExecution" per_spot
        ON per."spotProcurementPaymentExecutionId" IS NOT NULL
       AND per_spot."id" = per."spotProcurementPaymentExecutionId"
      LEFT JOIN "FundExecutionCase" fec
        ON m."sourceType" IN ('fund_execution', 'fund_execution_case')
       AND fec."id" = COALESCE(m."fundExecutionCaseId", m."sourceBusinessId")
      LEFT JOIN "ClearingEventVersion" cev
        ON m."sourceType" = 'clearing_event_version'
       AND cev."id" = m."sourceBusinessId"
      LEFT JOIN "ProjectFundDisputeEntry" pfde
        ON m."sourceType" = 'project_fund_dispute_entry'
       AND pfde."id" = m."sourceBusinessId"
      ${keysetWhereSql}
      ${orderBySql}
      ${limitOffsetSql}
    `;
  }

  private async openSqlExportSnapshot(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>,
    signal?: AbortSignal,
    batchSize = 500
  ): Promise<{
    rowCount: number;
    rows: AsyncGenerator<FundFlowExportRow>;
    close: () => Promise<void>;
  }> {
    const baseCtes = this.buildSqlPushdownBaseCtes(resolved);
    let closed = Boolean(signal?.aborted);
    let txFinished = false;
    let countSettled = false;
    let resolveCount!: (count: number) => void;
    let rejectCount!: (error: unknown) => void;
    const countPromise = new Promise<number>((resolve, reject) => {
      resolveCount = resolve;
      rejectCount = reject;
    });

    let pendingPull: {
      resolve: (batch: FundFlowSqlRow[]) => void;
      reject: (error: unknown) => void;
    } | null = null;
    let wakeTx: (() => void) | null = null;
    const notifyTx = () => {
      const fn = wakeTx;
      wakeTx = null;
      fn?.();
    };
    const onAbort = () => {
      closed = true;
      if (pendingPull) {
        const pull = pendingPull;
        pendingPull = null;
        pull.resolve([]);
      }
      notifyTx();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const txPromise = this.prisma
      .$transaction(
        async (tx) => {
          if (typeof tx.$executeRawUnsafe === "function") {
            await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
          }
          const queryClient = typeof tx.$queryRaw === "function" ? tx : this.prisma;
          const matchedCtes = this.buildSqlMatchedCtes(baseCtes, resolved.filters.keyword);
          const countRows = await queryClient.$queryRaw<Array<{ rowCount: number | bigint }>>(
            Prisma.sql`
              ${matchedCtes}
              SELECT COUNT(*)::int AS "rowCount" FROM matched
            `
          );
          const totalCount = Number(countRows[0]?.rowCount ?? 0);
          countSettled = true;
          resolveCount(totalCount);

          if (totalCount === 0 || closed || signal?.aborted) {
            return;
          }

          let cursor: FundFlowKeysetCursor | null = null;
          for (;;) {
            while (!pendingPull && !closed && !signal?.aborted) {
              await new Promise<void>((resolve) => {
                wakeTx = resolve;
              });
            }
            if (closed || signal?.aborted) {
              break;
            }
            const pull = pendingPull;
            pendingPull = null;
            if (!pull) continue;

            try {
              const batch: FundFlowSqlRow[] = await queryClient.$queryRaw<FundFlowSqlRow[]>(
                this.queryWindowedBatchSql(baseCtes, {
                  mode: "keyset",
                  limit: batchSize,
                  cursor,
                  keyword: resolved.filters.keyword
                })
              );
              pull.resolve(batch);

              if (batch.length < batchSize) {
                break;
              }
              const last = batch[batch.length - 1]!;
              cursor = {
                occurredAt:
                  last.occurredAt instanceof Date
                    ? last.occurredAt
                    : new Date(last.occurredAt),
                factId: last.factId,
                impactId: last.impactId
              };
            } catch (queryError) {
              pull.reject(queryError);
              throw queryError;
            }
          }
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
          maxWait: 10_000,
          timeout: 60_000
        }
      )
      .catch((error) => {
        if (!countSettled) {
          countSettled = true;
          rejectCount(error);
        }
        if (pendingPull) {
          const pull = pendingPull;
          pendingPull = null;
          pull.reject(error);
        }
      })
      .finally(() => {
        txFinished = true;
        signal?.removeEventListener("abort", onAbort);
        if (pendingPull) {
          const pull = pendingPull;
          pendingPull = null;
          pull.resolve([]);
        }
      });

    const close = async () => {
      closed = true;
      if (pendingPull) {
        const pull = pendingPull;
        pendingPull = null;
        pull.resolve([]);
      }
      notifyTx();
      await txPromise;
    };

    const rowCount = await countPromise;

    const requestNextBatch = (): Promise<FundFlowSqlRow[]> => {
      if (closed || txFinished || signal?.aborted) {
        return Promise.resolve([]);
      }
      return new Promise<FundFlowSqlRow[]>((resolve, reject) => {
        pendingPull = { resolve, reject };
        notifyTx();
      });
    };

    const rows = (async function* (self: FundFlowService): AsyncGenerator<FundFlowExportRow> {
      try {
        if (rowCount === 0) return;
        for (;;) {
          const batch = await requestNextBatch();
          if (!batch.length) break;
          for (const rawRow of batch) {
            const mapped = self.mapSqlRowToFundFlowRow(rawRow);
            yield toFundFlowExportRow(mapped);
          }
          if (batch.length < batchSize) break;
        }
      } finally {
        await close();
      }
    })(this);

    return { rowCount, rows, close };
  }

  async exportStream(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ file: StreamedLedgerWorkbook["file"]; fileName: string; done: StreamedLedgerWorkbook["done"] }> {
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    let rowCount: number;
    let rowsIterable: Iterable<FundFlowExportRow> | AsyncIterable<FundFlowExportRow>;
    let closeSnapshot: (() => Promise<void>) | null = null;

    if (this.canUseSqlPushdown()) {
      const snapshot = await this.openSqlExportSnapshot(resolved, options.signal);
      rowCount = snapshot.rowCount;
      rowsIterable = snapshot.rows;
      closeSnapshot = snapshot.close;
    } else {
      const filtered = await this.readFromResolved(resolved);
      rowCount = filtered.rows.length;
      rowsIterable = filtered.rows.map(toFundFlowExportRow);
    }

    try {
      await this.audit.record(this.prisma, {
        actorUserId: actor,
        action: "fund_flow.export",
        businessType: "fund_flow",
        businessId: projectId,
        metadata: {
          rowCount,
          type: resolved.filters.type
        }
      });
      await this.downloadAnomalyMonitor
        ?.recordDownloadAndInspect({
          actorUserId: actor,
          fileCount: 1,
          totalBytes: Math.max(4096, rowCount * 256),
          source: "ledger_export",
          targetLabel: `资金流水（${rowCount} 行）`
        })
        .catch(() => undefined);

      const watermark = await resolveStreamLedgerWatermark(this.prisma, actor);
      const streamed = await streamLedgerWorkbook({
        signal: options.signal,
        watermark,
        sheets: [
          {
            sheetName: "资金流水",
            columns: this.exportColumns(),
            rows: rowsIterable,
            totals: { label: "合计", note: "按当前筛选的全部可见流水" }
          }
        ]
      });

      const done = closeSnapshot
        ? streamed.done.finally(() => closeSnapshot?.())
        : streamed.done;
      // Attach a no-op rejection handler on the derived promise so mid-stream export
      // errors never trigger Node 20 UnhandledPromiseRejection when callers only pipe file.
      done.catch(() => undefined);

      return {
        file: streamed.file,
        fileName: `资金流水_${shanghaiDateStamp()}.xlsx`,
        done
      };
    } catch (error) {
      if (closeSnapshot) {
        await closeSnapshot();
      }
      throw error;
    }
  }

  async export(projectId: string | null, actor: string, raw: Record<string, unknown>) {
    const filtered = await this.read(projectId, actor, raw);
    const exportRows = filtered.rows.map(toFundFlowExportRow);
    const rawBuffer = await buildLedgerWorkbook({
      sheetName: "资金流水",
      columns: this.exportColumns(),
      rows: exportRows,
      totals: { label: "合计", note: "按当前筛选的全部可见流水" }
    });
    const buffer = await watermarkExportedExcelBuffer(this.prisma, actor, rawBuffer);
    await this.audit.record(this.prisma, {
      actorUserId: actor,
      action: "fund_flow.export",
      businessType: "fund_flow",
      businessId: projectId,
      metadata: {
        rowCount: filtered.rows.length,
        type: filtered.filters.type
      }
    });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId: actor,
        fileCount: 1,
        totalBytes: buffer.length,
        source: "ledger_export",
        targetLabel: `资金流水（${filtered.rows.length} 行）`
      })
      .catch(() => undefined);
    return {
      buffer,
      fileName: `资金流水_${shanghaiDateStamp()}.xlsx`
    };
  }

  private canUseSqlPushdown(): boolean {
    return (
      typeof this.prisma.$queryRaw === "function" &&
      typeof (this.prisma.operatingFact as unknown as { aggregate?: unknown })?.aggregate === "function"
    );
  }

  private async resolveAuthorizedQuery(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>
  ) {
    const filters = this.filters(raw);
    if (filters.projectId && projectId && filters.projectId !== projectId) {
      throw new BadRequestException("项目筛选不一致");
    }
    const selectedProjectId = projectId ?? filters.projectId;
    const allowedProjectIds = await this.prisma.$transaction(async (tx) => {
      const visible = await this.visibility.visibleProjectIdsInTransaction(tx, actor);
      if (!visible.length) throw new ForbiddenException("当前账号没有可见项目");
      const roles = await this.visibility.effectiveRoleKeysByProjectInTransaction(
        tx,
        actor,
        visible
      );
      return allowedFundFlowProjectIds(visible, roles);
    });
    if (selectedProjectId && !allowedProjectIds.includes(selectedProjectId)) {
      throw new ForbiddenException("无权读取该项目资金流水");
    }
    const projectIds = selectedProjectId ? [selectedProjectId] : allowedProjectIds;
    if (!projectIds.length) throw new ForbiddenException("当前岗位无权读取资金流水");
    return {
      selectedProjectId,
      projectIds,
      filters
    };
  }

  private buildSqlPushdownBaseCtes(resolved: {
    projectIds: readonly string[];
    filters: {
      companyEntityId: string | null;
      from: string | null;
      to: string | null;
      type: FundFlowType | null;
    };
  }) {
    const { projectIds, filters } = resolved;
    const dateFromSql = filters.from
      ? Prisma.sql`AND "occurredAt" >= ${this.dayStart(filters.from)}`
      : Prisma.empty;
    const dateToSql = filters.to
      ? Prisma.sql`AND "occurredAt" < ${this.dayEnd(filters.to)}`
      : Prisma.empty;
    const companyFilterSql = filters.companyEntityId
      ? Prisma.sql`AND i."subjectKind" = 'participating_company' AND i."subjectId" = ${filters.companyEntityId}`
      : Prisma.empty;
    const refundCompanyFilterSql = filters.companyEntityId
      ? Prisma.sql`
          AND rfa."kind" IS DISTINCT FROM 'public_cash'
          AND COALESCE(
            rfa."companyEntityId",
            CASE WHEN r."executionType" = 'payment_execution' THEN NULLIF(pe."companyEntityIdSnapshot", '') ELSE NULL END
          ) = ${filters.companyEntityId}
        `
      : Prisma.empty;
    const cashReturnCompanyFilterSql = filters.companyEntityId
      ? Prisma.sql`
          AND rfa."kind" IS DISTINCT FROM 'public_cash'
          AND rfa."companyEntityId" = ${filters.companyEntityId}
        `
      : Prisma.empty;
    const nonOperatingCompanyFilterSql = filters.companyEntityId
      ? Prisma.sql`
          AND COALESCE(rfa."kind", noi."accountKind") IS DISTINCT FROM 'public_cash'
          AND COALESCE(noi."companyEntityId", rfa."companyEntityId") = ${filters.companyEntityId}
        `
      : Prisma.empty;
    const offlineBackfillCompanyFilterSql = filters.companyEntityId
      ? Prisma.sql`
          AND COALESCE(rfa."kind", opb."accountKind") IS DISTINCT FROM 'public_cash'
          AND COALESCE(opb."companyEntityId", rfa."companyEntityId") = ${filters.companyEntityId}
        `
      : Prisma.empty;
    const typeFilterSql = filters.type
      ? Prisma.sql`AND "flowType" = ${filters.type}`
      : Prisma.empty;
    const isNegativeAdjSql = Prisma.sql`(
      f."entryKind" = 'reversal'
      OR (
        f."entryKind" = 'correction'
        AND (
          (i."impactKind" IN ('company_project_funds_increase', 'construction_enterprise_funds_increase', 'public_cash_funds_increase') AND i."direction" = 'decrease')
          OR (i."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease') AND i."direction" = 'increase')
        )
      )
    )`;

    const correctedPaymentCashOutflowSql = Prisma.sql`GREATEST(
      lpc."correctedAmountCents"::bigint - (
        CASE
          WHEN olo."id" IS NOT NULL THEN
            CASE
              WHEN olo."status" = 'confirmed' AND olo."reversedAt" IS NULL
                THEN COALESCE(olo."offsetAmountCents", 0)::bigint
              ELSE 0::bigint
            END
          WHEN (f."sourceSnapshot"->'outboundLoanOffset'->>'offsetAmountCents') ~ '^(0|[1-9][0-9]*)$'
            THEN (f."sourceSnapshot"->'outboundLoanOffset'->>'offsetAmountCents')::bigint
          ELSE 0::bigint
        END
      ),
      0::bigint
    )`;

    return Prisma.sql`
      WITH latest_payment_correction AS (
        SELECT DISTINCT ON (c."paymentExecutionId")
          c."paymentExecutionId",
          c."correctedAmountCents",
          c."originalPaidAt",
          c."correctedPaidAt",
          c."correctedPaidAt"::timestamp(3) AS "correctedOccurredAt"
        FROM "PaymentExecutionCorrection" c
        WHERE c."projectId" IN (${Prisma.join(projectIds)})
          AND c."status" = 'confirmed'
        ORDER BY c."paymentExecutionId", c."confirmedAt" DESC NULLS LAST, c."createdAt" DESC, c."id" DESC
      ),
      classified AS (
        SELECT
          f."id" AS "factId",
          i."id" AS "impactId",
          f."projectId" AS "projectId",
          CASE
            WHEN lpc."paymentExecutionId" IS NOT NULL
              AND f."entryKind" = 'original'
              AND lpc."correctedPaidAt" IS DISTINCT FROM lpc."originalPaidAt"
              THEN lpc."correctedOccurredAt"
            ELSE f."occurredAt"
          END AS "occurredAt",
          f."createdAt" AS "createdAt",
          f."recordedByUserId" AS "recordedByUserId",
          f."confirmedByUserId" AS "confirmedByUserId",
          i."subjectKind" AS "holderKind",
          i."subjectId" AS "holderId",
          f."affiliateNameSnapshot" AS "affiliateNameSnapshot",
          f."subjectSnapshot" AS "subjectSnapshot",
          CASE WHEN i."direction" = 'increase' THEN 'in' ELSE 'out' END AS "direction",
          CASE
            WHEN POSITION('refund' IN f."sourceType") > 0
              OR POSITION('refund' IN f."factKind") > 0
              OR (
                f."sourceType" = 'temporary_contract_advance_event'
                AND (
                  f."sourceSnapshot"->>'eventKind' = 'refund'
                  OR f."sourceBusinessId" LIKE 'refund:%'
                )
              )
              THEN 'refund'
            WHEN f."factKind" = 'fund_movement'
              OR f."sourceType" IN ('company_transfer_event', 'fund_movement', 'project_upstream_fund_fact')
              THEN CASE
                WHEN ${isNegativeAdjSql}
                  THEN CASE WHEN i."direction" = 'increase' THEN 'transfer_out' ELSE 'transfer_in' END
                ELSE CASE WHEN i."direction" = 'increase' THEN 'transfer_in' ELSE 'transfer_out' END
              END
            ELSE CASE
              WHEN ${isNegativeAdjSql}
                THEN CASE WHEN i."direction" = 'increase' THEN 'payment' ELSE 'receipt' END
              ELSE CASE WHEN i."direction" = 'increase' THEN 'receipt' ELSE 'payment' END
            END
          END AS "flowType",
          COALESCE(NULLIF(f."entryKind", ''), 'original') AS "entryKind",
          ${isNegativeAdjSql} AS "isReversal",
          CASE
            WHEN lpc."paymentExecutionId" IS NOT NULL
              AND f."sourceType" = 'payment_execution'
              AND f."entryKind" = 'original'
              AND i."direction" = 'decrease'
              AND i."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
              THEN ${correctedPaymentCashOutflowSql}
            ELSE COALESCE(i."amountCents", 0)::bigint
          END AS "amountCents",
          f."sourceType" AS "sourceType",
          f."sourceBusinessId" AS "sourceBusinessId",
          f."paymentExecutionId" AS "paymentExecutionId",
          f."fundExecutionCaseId" AS "fundExecutionCaseId",
          f."sourceSnapshot" AS "sourceSnapshot",
          f."sourceBusinessCode" AS "sourceBusinessCode",
          i."description" AS "description"
        FROM "OperatingImpactEntry" i
        INNER JOIN "OperatingFact" f ON f."id" = i."factId"
        LEFT JOIN latest_payment_correction lpc
          ON f."sourceType" = 'payment_execution'
         AND f."entryKind" = 'original'
         AND lpc."paymentExecutionId" = COALESCE(NULLIF(f."paymentExecutionId", ''), NULLIF(f."sourceBusinessId", ''))
        LEFT JOIN "PaymentExecutionOutboundLoanOffset" olo
          ON f."sourceType" = 'payment_execution'
         AND f."entryKind" = 'original'
         AND olo."paymentExecutionId" = COALESCE(NULLIF(f."paymentExecutionId", ''), NULLIF(f."sourceBusinessId", ''))
        WHERE f."projectId" IN (${Prisma.join(projectIds)})
          AND f."status" = 'confirmed'
          AND f."evidenceLevel" <> 'C'
          AND i."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
          AND NULLIF(i."subjectKind", '') IS NOT NULL
          AND NULLIF(i."subjectId", '') IS NOT NULL
          AND (
            CASE
              WHEN lpc."paymentExecutionId" IS NOT NULL
                AND f."sourceType" = 'payment_execution'
                AND f."entryKind" = 'original'
                AND i."direction" = 'decrease'
                AND i."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
                THEN ${correctedPaymentCashOutflowSql}
              ELSE COALESCE(i."amountCents", 0)::bigint
            END
          ) <> 0
          ${companyFilterSql}

        UNION ALL

        SELECT
          ('payment-refund:' || r."id")::text AS "factId",
          ('payment-refund:' || r."id" || ':funds')::text AS "impactId",
          COALESCE(r."projectId", pr."projectId", ec."projectId", spp."projectId") AS "projectId",
          r."receivedAt"::timestamp(3) AS "occurredAt",
          r."createdAt" AS "createdAt",
          r."recordedByUserId" AS "recordedByUserId",
          r."recordedByUserId" AS "confirmedByUserId",
          CASE
            WHEN rfa."kind" = 'public_cash' THEN 'public_cash'
            ELSE 'participating_company'
          END AS "holderKind",
          CASE
            WHEN rfa."kind" = 'public_cash' THEN 'public_cash'
            ELSE COALESCE(
              rfa."companyEntityId",
              CASE WHEN r."executionType" = 'payment_execution' THEN NULLIF(pe."companyEntityIdSnapshot", '') ELSE NULL END,
              ''
            )
          END AS "holderId",
          ''::text AS "affiliateNameSnapshot",
          (
            CASE
              WHEN rfa."kind" = 'public_cash' THEN '{}'::jsonb
              ELSE jsonb_build_object(
                'payee', jsonb_build_object(
                  'id', COALESCE(
                    rfa."companyEntityId",
                    CASE WHEN r."executionType" = 'payment_execution' THEN NULLIF(pe."companyEntityIdSnapshot", '') ELSE NULL END,
                    ''
                  ),
                  'name', COALESCE(
                    NULLIF(ce."name", ''),
                    CASE WHEN r."executionType" = 'payment_execution' THEN NULLIF(pe."companyEntityNameSnapshot", '') ELSE NULL END,
                    '公司资料待核对'
                  )
                )
              )
            END
            || CASE
              WHEN COALESCE(
                NULLIF(BTRIM(orig_pay."subjectSnapshot"->'payee'->>'name'), ''),
                NULLIF(BTRIM(ec."payeeNameSnapshot"), ''),
                NULLIF(BTRIM(ec."applicantNameSnapshot"), ''),
                NULLIF(BTRIM(spp."payeeNameSnapshot"), ''),
                NULLIF(BTRIM(spp."merchantNameSnapshot"), '')
              ) IS NOT NULL
                THEN jsonb_build_object(
                  'actualPayer', jsonb_build_object(
                    'id', 'counterparty',
                    'name', COALESCE(
                      NULLIF(BTRIM(orig_pay."subjectSnapshot"->'payee'->>'name'), ''),
                      NULLIF(BTRIM(ec."payeeNameSnapshot"), ''),
                      NULLIF(BTRIM(ec."applicantNameSnapshot"), ''),
                      NULLIF(BTRIM(spp."payeeNameSnapshot"), ''),
                      NULLIF(BTRIM(spp."merchantNameSnapshot"), '')
                    )
                  )
                )
              ELSE '{}'::jsonb
            END
          ) AS "subjectSnapshot",
          'in'::text AS "direction",
          'refund'::text AS "flowType",
          'original'::text AS "entryKind",
          FALSE AS "isReversal",
          r."amountCents"::bigint AS "amountCents",
          CASE
            WHEN r."executionType" = 'expense_claim_payment_execution' THEN 'expense_claim_refund'
            WHEN r."executionType" = 'spot_procurement_payment_execution' THEN 'spot_procurement_refund'
            ELSE 'payment_execution_refund'
          END AS "sourceType",
          r."id" AS "sourceBusinessId",
          r."paymentExecutionId" AS "paymentExecutionId",
          NULL::text AS "fundExecutionCaseId",
          jsonb_strip_nulls(jsonb_build_object(
            'paymentRequestId', COALESCE(r."paymentRequestId", pe."paymentRequestId"),
            'expenseClaimId', epe."expenseClaimId",
            'spotProcurementPaymentId', spe."paymentId",
            'counterpartyName', COALESCE(
              NULLIF(BTRIM(orig_pay."subjectSnapshot"->'payee'->>'name'), ''),
              NULLIF(BTRIM(ec."payeeNameSnapshot"), ''),
              NULLIF(BTRIM(ec."applicantNameSnapshot"), ''),
              NULLIF(BTRIM(spp."payeeNameSnapshot"), ''),
              NULLIF(BTRIM(spp."merchantNameSnapshot"), '')
            )
          )) AS "sourceSnapshot",
          COALESCE(
            NULLIF(pr."code", ''),
            NULLIF(ec."code", ''),
            NULLIF(spp."code", ''),
            NULLIF(orig_pay."sourceBusinessCode", ''),
            NULLIF(r."evidenceReference", ''),
            r."id"
          ) AS "sourceBusinessCode",
          COALESCE(NULLIF(BTRIM(r."reason"), ''), '实际退款到账') AS "description"
        FROM "PaymentExecutionRefund" r
        LEFT JOIN "RegisteredFundAccount" rfa ON rfa."id" = r."accountId"
        LEFT JOIN "CompanyEntity" ce ON ce."id" = rfa."companyEntityId"
        LEFT JOIN "PaymentExecution" pe
          ON r."paymentExecutionId" IS NOT NULL
         AND pe."id" = r."paymentExecutionId"
        LEFT JOIN "PaymentRequest" pr
          ON COALESCE(r."paymentRequestId", pe."paymentRequestId") IS NOT NULL
         AND pr."id" = COALESCE(r."paymentRequestId", pe."paymentRequestId")
        LEFT JOIN "OperatingFact" orig_pay
          ON r."executionType" = 'payment_execution'
         AND r."paymentExecutionId" IS NOT NULL
         AND orig_pay."sourceType" = 'payment_execution'
         AND orig_pay."sourceBusinessId" = r."paymentExecutionId"
         AND orig_pay."entryKind" = 'original'
         AND orig_pay."status" = 'confirmed'
        LEFT JOIN "ExpenseClaimPaymentExecution" epe
          ON r."expenseClaimPaymentExecutionId" IS NOT NULL
         AND epe."id" = r."expenseClaimPaymentExecutionId"
        LEFT JOIN "ExpenseClaim" ec
          ON epe."expenseClaimId" IS NOT NULL
         AND ec."id" = epe."expenseClaimId"
        LEFT JOIN "SpotProcurementPaymentExecution" spe
          ON r."spotProcurementPaymentExecutionId" IS NOT NULL
         AND spe."id" = r."spotProcurementPaymentExecutionId"
        LEFT JOIN "SpotProcurementPayment" spp
          ON spe."paymentId" IS NOT NULL
         AND spp."id" = spe."paymentId"
        WHERE r."executionType" IN (
            'payment_execution',
            'expense_claim_payment_execution',
            'spot_procurement_payment_execution'
          )
          AND r."companyTransferReturnEventId" IS NULL
          AND COALESCE(r."projectId", pr."projectId", ec."projectId", spp."projectId") IN (${Prisma.join(projectIds)})
          AND r."amountCents" > 0
          AND (
            rfa."kind" = 'public_cash'
            OR COALESCE(
              rfa."companyEntityId",
              CASE WHEN r."executionType" = 'payment_execution' THEN NULLIF(pe."companyEntityIdSnapshot", '') ELSE NULL END
            ) IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1
            FROM "OperatingFact" ef
            INNER JOIN "OperatingImpactEntry" ei ON ei."factId" = ef."id"
            WHERE ef."projectId" = COALESCE(r."projectId", pr."projectId", ec."projectId", spp."projectId")
              AND ef."status" = 'confirmed'
              AND ef."evidenceLevel" <> 'C'
              AND ef."sourceType" IN ('payment_refund', 'payment_execution_refund', 'expense_claim_refund', 'spot_procurement_refund')
              AND ef."sourceBusinessId" = r."id"
              AND ei."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
              AND COALESCE(ei."amountCents", 0) <> 0
          )
          ${refundCompanyFilterSql}

        UNION ALL

        SELECT
          ('cash-return:' || pcr."id")::text AS "factId",
          ('cash-return:' || pcr."id" || ':funds')::text AS "impactId",
          pcr."projectId" AS "projectId",
          (pcr."receivedOn"::date::timestamp(3) + INTERVAL '4 hours')::timestamp(3) AS "occurredAt",
          pcr."createdAt" AS "createdAt",
          pcr."createdByUserId" AS "recordedByUserId",
          pcr."confirmedByUserId" AS "confirmedByUserId",
          CASE
            WHEN rfa."kind" = 'public_cash' THEN 'public_cash'
            ELSE 'participating_company'
          END AS "holderKind",
          CASE
            WHEN rfa."kind" = 'public_cash' THEN 'public_cash'
            ELSE COALESCE(rfa."companyEntityId", '')
          END AS "holderId",
          ''::text AS "affiliateNameSnapshot",
          (
            CASE
              WHEN rfa."kind" = 'public_cash' THEN '{}'::jsonb
              ELSE jsonb_build_object(
                'payee', jsonb_build_object(
                  'id', COALESCE(rfa."companyEntityId", ''),
                  'name', COALESCE(NULLIF(ce."name", ''), '公司资料待核对')
                )
              )
            END
            || CASE
              WHEN NULLIF(BTRIM(pcr."counterpartyName"), '') IS NOT NULL
                THEN jsonb_build_object(
                  'actualPayer', jsonb_build_object('id', 'counterparty', 'name', BTRIM(pcr."counterpartyName"))
                )
              ELSE '{}'::jsonb
            END
          ) AS "subjectSnapshot",
          'in'::text AS "direction",
          'receipt'::text AS "flowType",
          'original'::text AS "entryKind",
          FALSE AS "isReversal",
          pcr."netCashReceivedCents"::bigint AS "amountCents",
          'project_cash_return'::text AS "sourceType",
          pcr."id" AS "sourceBusinessId",
          NULL::text AS "paymentExecutionId",
          NULL::text AS "fundExecutionCaseId",
          jsonb_strip_nulls(jsonb_build_object(
            'counterpartyName', NULLIF(BTRIM(pcr."counterpartyName"), ''),
            'contractCode', NULLIF(BTRIM(pcr."contractCodeSnapshot"), '')
          )) AS "sourceSnapshot",
          pcr."code" AS "sourceBusinessCode",
          COALESCE(NULLIF(BTRIM(pcr."note"), ''), '项目现金回流实收到账') AS "description"
        FROM "ProjectCashReturnRegistration" pcr
        LEFT JOIN "RegisteredFundAccount" rfa ON rfa."id" = pcr."accountId"
        LEFT JOIN "CompanyEntity" ce ON ce."id" = rfa."companyEntityId"
        WHERE pcr."projectId" IN (${Prisma.join(projectIds)})
          AND pcr."attributionScope" <> 'company_pool'
          AND pcr."status" = 'confirmed'
          AND pcr."reversedAt" IS NULL
          AND pcr."openingTreatment" <> 'included_in_opening'
          AND pcr."netCashReceivedCents" > 0
          AND (rfa."kind" = 'public_cash' OR rfa."companyEntityId" IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1
            FROM "OperatingFact" ef
            INNER JOIN "OperatingImpactEntry" ei ON ei."factId" = ef."id"
            WHERE ef."projectId" = pcr."projectId"
              AND ef."status" = 'confirmed'
              AND ef."evidenceLevel" <> 'C'
              AND ef."sourceType" = 'project_cash_return'
              AND ef."sourceBusinessId" = pcr."id"
              AND ei."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
              AND COALESCE(ei."amountCents", 0) <> 0
          )
          ${cashReturnCompanyFilterSql}

        UNION ALL

        SELECT
          ('non-operating-income:' || noi."id")::text AS "factId",
          ('non-operating-income:' || noi."id" || ':funds')::text AS "impactId",
          noi."projectId" AS "projectId",
          (noi."receivedOn"::date::timestamp(3) + INTERVAL '4 hours')::timestamp(3) AS "occurredAt",
          noi."createdAt" AS "createdAt",
          noi."createdByUserId" AS "recordedByUserId",
          noi."confirmedByUserId" AS "confirmedByUserId",
          CASE
            WHEN COALESCE(rfa."kind", noi."accountKind") = 'public_cash' THEN 'public_cash'
            ELSE 'participating_company'
          END AS "holderKind",
          CASE
            WHEN COALESCE(rfa."kind", noi."accountKind") = 'public_cash' THEN 'public_cash'
            ELSE COALESCE(noi."companyEntityId", rfa."companyEntityId", '')
          END AS "holderId",
          ''::text AS "affiliateNameSnapshot",
          (
            CASE
              WHEN COALESCE(rfa."kind", noi."accountKind") = 'public_cash' THEN '{}'::jsonb
              ELSE jsonb_build_object(
                'payee', jsonb_build_object(
                  'id', COALESCE(noi."companyEntityId", rfa."companyEntityId", ''),
                  'name', COALESCE(NULLIF(ce."name", ''), NULLIF(BTRIM(noi."accountNameSnapshot"), ''), '公司资料待核对')
                )
              )
            END
            || CASE
              WHEN NULLIF(BTRIM(noi."payerName"), '') IS NOT NULL
                THEN jsonb_build_object(
                  'actualPayer', jsonb_build_object('id', 'counterparty', 'name', BTRIM(noi."payerName"))
                )
              ELSE '{}'::jsonb
            END
          ) AS "subjectSnapshot",
          'in'::text AS "direction",
          'receipt'::text AS "flowType",
          'original'::text AS "entryKind",
          FALSE AS "isReversal",
          noi."amountCents"::bigint AS "amountCents",
          'non_operating_income'::text AS "sourceType",
          noi."id" AS "sourceBusinessId",
          NULL::text AS "paymentExecutionId",
          NULL::text AS "fundExecutionCaseId",
          jsonb_strip_nulls(jsonb_build_object(
            'payerName', NULLIF(BTRIM(noi."payerName"), ''),
            'incomeCategory', NULLIF(BTRIM(noi."incomeCategory"), '')
          )) AS "sourceSnapshot",
          noi."code" AS "sourceBusinessCode",
          COALESCE(NULLIF(BTRIM(noi."note"), ''), '营业外收入实收到账') AS "description"
        FROM "NonOperatingIncomeRegistration" noi
        LEFT JOIN "RegisteredFundAccount" rfa ON rfa."id" = noi."accountId"
        LEFT JOIN "CompanyEntity" ce ON ce."id" = COALESCE(noi."companyEntityId", rfa."companyEntityId")
        WHERE noi."projectId" IN (${Prisma.join(projectIds)})
          AND noi."status" = 'confirmed'
          AND noi."reversedAt" IS NULL
          AND noi."openingTreatment" <> 'included_in_opening'
          AND noi."amountCents" > 0
          AND (
            COALESCE(rfa."kind", noi."accountKind") = 'public_cash'
            OR COALESCE(noi."companyEntityId", rfa."companyEntityId") IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1
            FROM "OperatingFact" ef
            INNER JOIN "OperatingImpactEntry" ei ON ei."factId" = ef."id"
            WHERE ef."projectId" = noi."projectId"
              AND ef."status" = 'confirmed'
              AND ef."evidenceLevel" <> 'C'
              AND ef."sourceType" = 'non_operating_income'
              AND ef."sourceBusinessId" = noi."id"
              AND ei."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
              AND COALESCE(ei."amountCents", 0) <> 0
          )
          ${nonOperatingCompanyFilterSql}

        UNION ALL

        SELECT
          ('offline-backfill:' || opb."id")::text AS "factId",
          ('offline-backfill:' || opb."id" || ':funds')::text AS "impactId",
          opb."projectId" AS "projectId",
          (opb."paidOn"::date::timestamp(3) + INTERVAL '4 hours')::timestamp(3) AS "occurredAt",
          opb."createdAt" AS "createdAt",
          opb."createdByUserId" AS "recordedByUserId",
          opb."confirmedByUserId" AS "confirmedByUserId",
          CASE
            WHEN COALESCE(rfa."kind", opb."accountKind") = 'public_cash' THEN 'public_cash'
            ELSE 'participating_company'
          END AS "holderKind",
          CASE
            WHEN COALESCE(rfa."kind", opb."accountKind") = 'public_cash' THEN 'public_cash'
            ELSE COALESCE(opb."companyEntityId", rfa."companyEntityId", '')
          END AS "holderId",
          ''::text AS "affiliateNameSnapshot",
          (
            CASE
              WHEN COALESCE(rfa."kind", opb."accountKind") = 'public_cash' THEN '{}'::jsonb
              ELSE jsonb_build_object(
                'actualPayer', jsonb_build_object(
                  'id', COALESCE(opb."companyEntityId", rfa."companyEntityId", ''),
                  'name', COALESCE(NULLIF(ce."name", ''), NULLIF(BTRIM(opb."accountNameSnapshot"), ''), '公司资料待核对')
                )
              )
            END
            || CASE
              WHEN NULLIF(BTRIM(opb."payeeName"), '') IS NOT NULL
                THEN jsonb_build_object(
                  'payee', jsonb_build_object('id', 'counterparty', 'name', BTRIM(opb."payeeName"))
                )
              ELSE '{}'::jsonb
            END
          ) AS "subjectSnapshot",
          'out'::text AS "direction",
          'payment'::text AS "flowType",
          'original'::text AS "entryKind",
          FALSE AS "isReversal",
          opb."paidAmountCents"::bigint AS "amountCents",
          'offline_paid_backfill'::text AS "sourceType",
          opb."id" AS "sourceBusinessId",
          NULL::text AS "paymentExecutionId",
          NULL::text AS "fundExecutionCaseId",
          jsonb_strip_nulls(jsonb_build_object(
            'payeeName', NULLIF(BTRIM(opb."payeeName"), ''),
            'handlerName', COALESCE(NULLIF(BTRIM(opb."createdByNameSnapshot"), ''), NULLIF(BTRIM(opb."confirmedByNameSnapshot"), '')),
            'businessType', NULLIF(BTRIM(opb."businessType"), '')
          )) AS "sourceSnapshot",
          opb."code" AS "sourceBusinessCode",
          COALESCE(NULLIF(BTRIM(opb."summary"), ''), NULLIF(BTRIM(opb."reason"), ''), '线下已付补录实付扣款') AS "description"
        FROM "OfflinePaidBackfillRecord" opb
        LEFT JOIN "RegisteredFundAccount" rfa ON rfa."id" = opb."accountId"
        LEFT JOIN "CompanyEntity" ce ON ce."id" = COALESCE(opb."companyEntityId", rfa."companyEntityId")
        WHERE opb."projectId" IN (${Prisma.join(projectIds)})
          AND opb."status" = 'confirmed'
          AND opb."reversedAt" IS NULL
          AND opb."openingTreatment" <> 'included_in_opening'
          AND opb."paidAmountCents" > 0
          AND (
            COALESCE(rfa."kind", opb."accountKind") = 'public_cash'
            OR COALESCE(opb."companyEntityId", rfa."companyEntityId") IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1
            FROM "OperatingFact" ef
            INNER JOIN "OperatingImpactEntry" ei ON ei."factId" = ef."id"
            WHERE ef."projectId" = opb."projectId"
              AND ef."status" = 'confirmed'
              AND ef."evidenceLevel" <> 'C'
              AND ei."impactKind" IN (${Prisma.join([...CASH_IMPACT_KINDS])})
              AND COALESCE(ei."amountCents", 0) <> 0
              AND (
                (ef."sourceType" = 'offline_paid_backfill' AND ef."sourceBusinessId" = opb."id")
                OR (
                  ef."sourceType" = 'employee_project_loan_entry'
                  AND (
                    (opb."loanEntryId" IS NOT NULL AND ef."sourceBusinessId" = opb."loanEntryId")
                    OR ef."sourceSnapshot"->>'sourceOfflineBackfillId' = opb."id"
                  )
                )
              )
          )
          ${offlineBackfillCompanyFilterSql}
      ),
      windowed_full AS (
        SELECT
          *,
          SUM(CASE WHEN "direction" = 'in' THEN "amountCents" ELSE -"amountCents" END)
            OVER (
              PARTITION BY "holderKind", "holderId"
              ORDER BY "occurredAt" ASC, "factId" COLLATE "C" ASC, "impactId" COLLATE "C" ASC
            )::text AS "balanceAfterCents"
        FROM classified
      ),
      filtered AS (
        SELECT * FROM windowed_full
        WHERE TRUE
          ${dateFromSql}
          ${dateToSql}
          ${typeFilterSql}
      )
    `;
  }

  private mapSqlRowToFundFlowRow(row: {
    factId: string;
    impactId: string;
    projectId: string;
    projectCode: string;
    projectName: string;
    occurredAt: Date | string;
    createdAt?: Date | string | null;
    holderKind: string;
    holderId: string;
    affiliateNameSnapshot: string;
    subjectSnapshot: unknown;
    direction: "in" | "out";
    flowType: FundFlowType;
    entryKind?: string | null;
    isReversal?: boolean | null;
    amountCents: string;
    balanceAfterCents: string;
    sourceType: string;
    sourceBusinessId?: string | null;
    paymentExecutionId?: string | null;
    sourceSnapshot?: unknown;
    paymentRequestId?: string | null;
    expenseClaimId?: string | null;
    spotPaymentId?: string | null;
    temporaryAdvanceId?: string | null;
    fundExecutionCaseKey?: string | null;
    clearingCaseId?: string | null;
    disputeId?: string | null;
    handlerName?: string | null;
    sourceBusinessCode: string;
    description: string | null;
  }): FundFlowRow {
    const occurredAtIso =
      row.occurredAt instanceof Date
        ? row.occurredAt.toISOString()
        : new Date(row.occurredAt).toISOString();
    const createdAtIso = row.createdAt
      ? row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : new Date(row.createdAt).toISOString()
      : occurredAtIso;
    const entryKind = text(row.entryKind) ?? "original";
    const isReversal = Boolean(row.isReversal) || entryKind === "reversal";
    const resolvedHolderName = holderName(
      {
        affiliateNameSnapshot: row.affiliateNameSnapshot,
        subjectSnapshot: row.subjectSnapshot
      },
      row.holderKind,
      row.holderId
    );
    const paymentRequestId = resolveFundFlowPaymentRequestId(
      row.sourceType,
      row.paymentRequestId,
      row.sourceSnapshot
    );
    const targetPath = resolveFundFlowTargetPath({
      sourceType: row.sourceType,
      projectId: row.projectId,
      sourceBusinessId: row.sourceBusinessId,
      sourceSnapshot: row.sourceSnapshot,
      paymentRequestId,
      expenseClaimId: row.expenseClaimId,
      spotPaymentId: row.spotPaymentId,
      temporaryAdvanceId: row.temporaryAdvanceId,
      fundExecutionCaseKey: row.fundExecutionCaseKey,
      clearingCaseId: row.clearingCaseId,
      disputeId: row.disputeId
    });
    const counterpartyDirection: "in" | "out" = isReversal
      ? row.direction === "in"
        ? "out"
        : "in"
      : row.direction;
    const counterpartyName = resolveCounterpartyName({
      affiliateNameSnapshot: row.affiliateNameSnapshot,
      subjectSnapshot: row.subjectSnapshot,
      sourceSnapshot: row.sourceSnapshot,
      holderKind: row.holderKind,
      holderId: row.holderId,
      holderDisplayName: resolvedHolderName,
      direction: counterpartyDirection
    });
    const handlerName =
      text(row.handlerName) ??
      text(record(row.sourceSnapshot).handlerName) ??
      text(record(row.sourceSnapshot).applicantName) ??
      null;
    return {
      id: `${row.factId}:${row.impactId}`,
      factId: row.factId,
      impactId: row.impactId,
      projectId: row.projectId,
      projectCode: row.projectCode ?? "",
      projectName: row.projectName || "项目资料待核对",
      occurredAt: occurredAtIso,
      createdAt: createdAtIso,
      holderKind: row.holderKind,
      holderId: row.holderId,
      holderName: resolvedHolderName,
      counterpartyName,
      handlerName,
      direction: row.direction,
      directionLabel: row.direction === "in" ? "流入" : "流出",
      type: row.flowType,
      typeLabel: resolveFlowTypeLabel(row.flowType, entryKind, isReversal),
      entryKind,
      isReversal,
      amountCents: BigInt(row.amountCents).toString(),
      balanceAfterCents: BigInt(row.balanceAfterCents).toString(),
      sourceType: row.sourceType,
      sourceTypeLabel: resolveSourceTypeLabel(row.sourceType, row.sourceBusinessId, row.sourceSnapshot),
      sourceBusinessCode: row.sourceBusinessCode,
      paymentRequestId,
      targetPath,
      description: row.description ?? null
    };
  }

  private async listViaSqlPushdown(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>,
    page: number,
    pageSize: number
  ): Promise<FundFlowPage> {
    const baseCtes = this.buildSqlPushdownBaseCtes(resolved);
    const matchedCtes = this.buildSqlMatchedCtes(baseCtes, resolved.filters.keyword);
    const offset = (page - 1) * pageSize;

    const { summaryRow, pageRows } = await this.prisma.$transaction(
      async (tx) => {
        if (typeof tx.$executeRawUnsafe === "function") {
          await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        }
        const queryClient = typeof tx.$queryRaw === "function" ? tx : this.prisma;
        const summaryRows = await queryClient.$queryRaw<
          Array<{
            inflowCents: string;
            outflowCents: string;
            refundCents: string;
            netCashFlowCents?: string;
            rowCount: number | bigint;
          }>
        >(Prisma.sql`
          ${matchedCtes}
          SELECT
            COALESCE(SUM(
              CASE
                WHEN "flowType" = 'refund' THEN 0
                WHEN NOT "isReversal" AND "direction" = 'in' THEN "amountCentsNum"
                WHEN "isReversal" AND "direction" = 'out' THEN -"amountCentsNum"
                ELSE 0
              END
            ), 0)::text AS "inflowCents",
            COALESCE(SUM(
              CASE
                WHEN "flowType" = 'refund' THEN 0
                WHEN NOT "isReversal" AND "direction" = 'out' THEN "amountCentsNum"
                WHEN "isReversal" AND "direction" = 'in' THEN -"amountCentsNum"
                ELSE 0
              END
            ), 0)::text AS "outflowCents",
            COALESCE(SUM(
              CASE
                WHEN "flowType" <> 'refund' THEN 0
                WHEN "direction" = 'in' THEN "amountCentsNum"
                ELSE -"amountCentsNum"
              END
            ), 0)::text AS "refundCents",
            COALESCE(SUM(
              CASE
                WHEN "direction" = 'in' THEN "amountCentsNum"
                ELSE -"amountCentsNum"
              END
            ), 0)::text AS "netCashFlowCents",
            COUNT(*)::int AS "rowCount"
          FROM matched
        `);
        const rows = await queryClient.$queryRaw<FundFlowSqlRow[]>(
          this.queryWindowedBatchSql(baseCtes, {
            mode: "offset",
            limit: pageSize,
            offset,
            sort: resolved.filters.sort,
            keyword: resolved.filters.keyword
          })
        );
        return { summaryRow: summaryRows[0], pageRows: rows };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );

    const total = Number(summaryRow?.rowCount ?? 0);
    const inflowBig = BigInt(summaryRow?.inflowCents ?? "0");
    const outflowBig = BigInt(summaryRow?.outflowCents ?? "0");
    const refundBig = BigInt(summaryRow?.refundCents ?? "0");
    const netBig =
      summaryRow?.netCashFlowCents !== undefined
        ? BigInt(summaryRow.netCashFlowCents)
        : inflowBig - outflowBig + refundBig;
    return {
      rows: pageRows.map((row) => this.mapSqlRowToFundFlowRow(row)),
      summary: {
        inflowCents: inflowBig.toString(),
        outflowCents: outflowBig.toString(),
        refundCents: refundBig.toString(),
        netCashFlowCents: netBig.toString(),
        rowCount: total
      },
      meta: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize)
      },
      filters: {
        projectId: resolved.selectedProjectId,
        companyEntityId: resolved.filters.companyEntityId,
        dateFrom: resolved.filters.from,
        dateTo: resolved.filters.to,
        type: resolved.filters.type,
        keyword: resolved.filters.keyword,
        sort: resolved.filters.sort
      }
    };
  }

  private async read(
    projectId: string | null,
    actor: string,
    raw: Record<string, unknown>
  ) {
    const resolved = await this.resolveAuthorizedQuery(projectId, actor, raw);
    return this.readFromResolved(resolved);
  }

  private async readFromResolved(
    resolved: Awaited<ReturnType<FundFlowService["resolveAuthorizedQuery"]>>
  ) {
    const { selectedProjectId, projectIds, filters } = resolved;
    const projectIdSet = new Set(projectIds);
    const facts = await this.prisma.operatingFact.findMany({
      where: {
        projectId: { in: projectIds },
        status: "confirmed",
        evidenceLevel: { not: "C" },
        impacts: {
          some: { impactKind: { in: [...CASH_IMPACT_KINDS] } }
        }
      },
      select: {
        id: true,
        projectId: true,
        sourceType: true,
        sourceBusinessId: true,
        paymentExecutionId: true,
        fundExecutionCaseId: true,
        sourceSnapshot: true,
        sourceBusinessCode: true,
        factKind: true,
        entryKind: true,
        occurredAt: true,
        createdAt: true,
        recordedByUserId: true,
        confirmedByUserId: true,
        affiliateNameSnapshot: true,
        subjectSnapshot: true,
        impacts: {
          where: { impactKind: { in: [...CASH_IMPACT_KINDS] } },
          orderBy: { id: "asc" },
          select: {
            id: true,
            impactKind: true,
            amountCents: true,
            direction: true,
            subjectKind: true,
            subjectId: true,
            description: true
          }
        }
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
    });
    const projects = await this.prisma.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true, code: true, name: true }
    });
    const projectById = new Map(projects.map((project) => [project.id, project]));

    const prismaOptional = this.prisma as unknown as {
      paymentExecution?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: {
            id: true;
            paymentRequestId: true;
            companyEntityIdSnapshot?: true;
            companyEntityNameSnapshot?: true;
          };
        }) => Promise<
          Array<{
            id: string;
            paymentRequestId: string;
            companyEntityIdSnapshot?: string | null;
            companyEntityNameSnapshot?: string | null;
          }>
        >;
      };
      paymentRequest?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; code: true; projectId: true };
        }) => Promise<Array<{ id: string; code: string; projectId: string }>>;
      };
      expenseClaimPaymentExecution?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; expenseClaimId: true };
        }) => Promise<Array<{ id: string; expenseClaimId: string }>>;
      };
      expenseClaim?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: {
            id: true;
            code: true;
            projectId: true;
            payeeNameSnapshot: true;
            applicantNameSnapshot: true;
          };
        }) => Promise<
          Array<{
            id: string;
            code: string;
            projectId: string | null;
            payeeNameSnapshot: string | null;
            applicantNameSnapshot: string | null;
          }>
        >;
      };
      employeeProjectLoanEntry?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; sourceExpenseClaimId: true };
        }) => Promise<Array<{ id: string; sourceExpenseClaimId: string | null }>>;
      };
      spotProcurementPaymentExecution?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; paymentId: true };
        }) => Promise<Array<{ id: string; paymentId: string }>>;
      };
      spotProcurementPayment?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: {
            id: true;
            code: true;
            projectId: true;
            payeeNameSnapshot: true;
            merchantNameSnapshot: true;
          };
        }) => Promise<
          Array<{
            id: string;
            code: string;
            projectId: string;
            payeeNameSnapshot: string | null;
            merchantNameSnapshot: string | null;
          }>
        >;
      };
      temporaryContractAdvanceExecution?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; temporaryAdvanceId: true };
        }) => Promise<Array<{ id: string; temporaryAdvanceId: string }>>;
      };
      temporaryContractAdvanceRefund?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; temporaryAdvanceId: true };
        }) => Promise<Array<{ id: string; temporaryAdvanceId: string }>>;
      };
      paymentExecutionRefund?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            id: string;
            executionType?: string | null;
            paymentExecutionId?: string | null;
            paymentRequestId: string | null;
            expenseClaimPaymentExecutionId: string | null;
            spotProcurementPaymentExecutionId: string | null;
            companyTransferReturnEventId?: string | null;
            projectId?: string | null;
            accountId?: string | null;
            amountCents?: bigint;
            receivedAt?: Date;
            reason?: string | null;
            evidenceReference?: string | null;
            recordedByUserId?: string | null;
            createdAt?: Date;
          }>
        >;
      };
      projectCashReturnRegistration?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            id: string;
            code: string;
            status: string;
            openingTreatment: string;
            attributionScope?: string | null;
            projectId: string | null;
            accountId: string;
            counterpartyName: string | null;
            contractCodeSnapshot?: string | null;
            netCashReceivedCents: bigint;
            receivedOn: string;
            note: string | null;
            createdByUserId: string;
            confirmedByUserId: string | null;
            createdAt: Date;
            reversedAt: Date | null;
          }>
        >;
      };
      nonOperatingIncomeRegistration?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            id: string;
            code: string;
            status: string;
            openingTreatment: string;
            accountId: string;
            accountKind: string;
            accountNameSnapshot: string;
            companyEntityId: string | null;
            projectId: string | null;
            incomeCategory: string;
            payerName: string;
            amountCents: bigint;
            receivedOn: string;
            note: string | null;
            createdByUserId: string;
            confirmedByUserId: string | null;
            createdAt: Date;
            reversedAt: Date | null;
          }>
        >;
      };
      offlinePaidBackfillRecord?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            id: string;
            code: string;
            status: string;
            businessType: string;
            accountId: string;
            accountKind: string;
            accountNameSnapshot: string;
            companyEntityId: string | null;
            openingTreatment: string;
            paidOn: string;
            paidAmountCents: bigint;
            projectId: string | null;
            payeeName: string;
            summary: string;
            reason: string;
            loanEntryId: string | null;
            createdByUserId: string;
            createdByNameSnapshot?: string | null;
            confirmedByUserId: string | null;
            confirmedByNameSnapshot?: string | null;
            createdAt: Date;
            reversedAt: Date | null;
          }>
        >;
      };
      registeredFundAccount?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; kind: true; companyEntityId: true };
        }) => Promise<Array<{ id: string; kind: string; companyEntityId: string | null }>>;
      };
      companyEntity?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; name: true };
        }) => Promise<Array<{ id: string; name: string }>>;
      };
      fundExecutionCase?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; caseKey: true };
        }) => Promise<Array<{ id: string; caseKey: string }>>;
      };
      clearingEventVersion?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; clearingCaseId: true };
        }) => Promise<Array<{ id: string; clearingCaseId: string }>>;
      };
      projectFundDisputeEntry?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; disputeId: true };
        }) => Promise<Array<{ id: string; disputeId: string }>>;
      };
      user?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: { id: true; name: true };
        }) => Promise<Array<{ id: string; name: string }>>;
      };
      paymentExecutionCorrection?: {
        findMany?: (args: {
          where: { paymentExecutionId: { in: string[] }; status: string };
          orderBy: Array<Record<string, "asc" | "desc">>;
          select: {
            paymentExecutionId: true;
            originalPaidAt: true;
            correctedPaidAt: true;
            correctedAmountCents: true;
          };
        }) => Promise<
          Array<{
            paymentExecutionId: string;
            originalPaidAt: Date;
            correctedPaidAt: Date;
            correctedAmountCents: bigint;
          }>
        >;
      };
      paymentExecutionOutboundLoanOffset?: {
        findMany?: (args: {
          where: { paymentExecutionId: { in: string[] } };
          select: {
            paymentExecutionId: true;
            offsetAmountCents: true;
            status: true;
            reversedAt: true;
          };
        }) => Promise<
          Array<{
            paymentExecutionId: string;
            offsetAmountCents: bigint;
            status: string;
            reversedAt: Date | null;
          }>
        >;
      };
    };

    const [
      supplementalRefundsRaw,
      cashReturnsRaw,
      nonOperatingIncomesRaw,
      offlinePaidBackfillsRaw
    ] = await Promise.all([
      typeof prismaOptional.paymentExecutionRefund?.findMany === "function"
        ? prismaOptional.paymentExecutionRefund.findMany({
            where: {
              executionType: {
                in: [
                  "payment_execution",
                  "expense_claim_payment_execution",
                  "spot_procurement_payment_execution"
                ]
              },
              companyTransferReturnEventId: null,
              OR: [{ projectId: { in: projectIds } }, { projectId: null }]
            },
            select: {
              id: true,
              executionType: true,
              paymentExecutionId: true,
              paymentRequestId: true,
              expenseClaimPaymentExecutionId: true,
              spotProcurementPaymentExecutionId: true,
              companyTransferReturnEventId: true,
              projectId: true,
              accountId: true,
              amountCents: true,
              receivedAt: true,
              reason: true,
              evidenceReference: true,
              recordedByUserId: true,
              createdAt: true
            }
          })
        : Promise.resolve([]),
      typeof prismaOptional.projectCashReturnRegistration?.findMany === "function"
        ? prismaOptional.projectCashReturnRegistration.findMany({
            where: {
              projectId: { in: projectIds },
              attributionScope: { not: "company_pool" },
              status: "confirmed",
              reversedAt: null,
              openingTreatment: { not: "included_in_opening" }
            },
            select: {
              id: true,
              code: true,
              status: true,
              openingTreatment: true,
              attributionScope: true,
              projectId: true,
              accountId: true,
              counterpartyName: true,
              contractCodeSnapshot: true,
              netCashReceivedCents: true,
              receivedOn: true,
              note: true,
              createdByUserId: true,
              confirmedByUserId: true,
              createdAt: true,
              reversedAt: true
            }
          })
        : Promise.resolve([]),
      typeof prismaOptional.nonOperatingIncomeRegistration?.findMany === "function"
        ? prismaOptional.nonOperatingIncomeRegistration.findMany({
            where: {
              projectId: { in: projectIds },
              status: "confirmed",
              reversedAt: null,
              openingTreatment: { not: "included_in_opening" }
            },
            select: {
              id: true,
              code: true,
              status: true,
              openingTreatment: true,
              accountId: true,
              accountKind: true,
              accountNameSnapshot: true,
              companyEntityId: true,
              projectId: true,
              incomeCategory: true,
              payerName: true,
              amountCents: true,
              receivedOn: true,
              note: true,
              createdByUserId: true,
              confirmedByUserId: true,
              createdAt: true,
              reversedAt: true
            }
          })
        : Promise.resolve([]),
      typeof prismaOptional.offlinePaidBackfillRecord?.findMany === "function"
        ? prismaOptional.offlinePaidBackfillRecord.findMany({
            where: {
              projectId: { in: projectIds },
              status: "confirmed",
              reversedAt: null,
              openingTreatment: { not: "included_in_opening" }
            },
            select: {
              id: true,
              code: true,
              status: true,
              businessType: true,
              accountId: true,
              accountKind: true,
              accountNameSnapshot: true,
              companyEntityId: true,
              openingTreatment: true,
              paidOn: true,
              paidAmountCents: true,
              projectId: true,
              payeeName: true,
              summary: true,
              reason: true,
              loanEntryId: true,
              createdByUserId: true,
              createdByNameSnapshot: true,
              confirmedByUserId: true,
              confirmedByNameSnapshot: true,
              createdAt: true,
              reversedAt: true
            }
          })
        : Promise.resolve([])
    ]);

    const existingRefundFactKeys = new Set<string>();
    const existingCashReturnFactKeys = new Set<string>();
    const existingNonOperatingIncomeFactKeys = new Set<string>();
    const existingOfflineBackfillFactKeys = new Set<string>();
    const existingLoanEntryCashFactKeys = new Set<string>();
    const originalPaymentFactByExecId = new Map<
      string,
      { subjectSnapshot: unknown; sourceBusinessCode: string }
    >();

    for (const fact of facts) {
      const hasCashImpact = fact.impacts.some(
        (impact) =>
          (CASH_IMPACT_KINDS as readonly string[]).includes(impact.impactKind) &&
          (impact.amountCents ?? 0n) !== 0n
      );
      if (
        fact.sourceType === "payment_execution" &&
        (fact.entryKind ?? "original") === "original" &&
        fact.sourceBusinessId
      ) {
        originalPaymentFactByExecId.set(fact.sourceBusinessId, {
          subjectSnapshot: fact.subjectSnapshot,
          sourceBusinessCode: fact.sourceBusinessCode
        });
      }
      if (!hasCashImpact) continue;
      if (
        fact.sourceBusinessId &&
        ["payment_refund", "payment_execution_refund", "expense_claim_refund", "spot_procurement_refund"].includes(
          fact.sourceType
        )
      ) {
        existingRefundFactKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "project_cash_return") {
        existingCashReturnFactKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "non_operating_income") {
        existingNonOperatingIncomeFactKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
      }
      if (fact.sourceBusinessId && fact.sourceType === "offline_paid_backfill") {
        existingOfflineBackfillFactKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
      }
      if (fact.sourceType === "employee_project_loan_entry") {
        if (fact.sourceBusinessId) {
          existingLoanEntryCashFactKeys.add(`${fact.projectId}\u0000${fact.sourceBusinessId}`);
        }
        const linkedBackfillId = text(record(fact.sourceSnapshot).sourceOfflineBackfillId);
        if (linkedBackfillId) {
          existingOfflineBackfillFactKeys.add(`${fact.projectId}\u0000${linkedBackfillId}`);
        }
      }
    }

    const paymentExecutionIds = [
      ...new Set([
        ...facts
          .filter((fact) => fact.sourceType === "payment_execution")
          .map((fact) => text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id)),
        ...supplementalRefundsRaw
          .map((r) => text(r.paymentExecutionId))
          .filter((id): id is string => Boolean(id))
      ])
    ];
    const expenseExecutionIds = [
      ...new Set([
        ...facts
          .filter((fact) => fact.sourceType === "expense_claim_payment_execution")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id)),
        ...supplementalRefundsRaw
          .map((r) => text(r.expenseClaimPaymentExecutionId))
          .filter((id): id is string => Boolean(id))
      ])
    ];
    const employeeLoanEntryIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "employee_project_loan_entry")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const spotExecutionIds = [
      ...new Set([
        ...facts
          .filter((fact) => fact.sourceType === "spot_procurement_payment_execution")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id)),
        ...supplementalRefundsRaw
          .map((r) => text(r.spotProcurementPaymentExecutionId))
          .filter((id): id is string => Boolean(id))
      ])
    ];
    const tempAdvanceExecutionIds = [
      ...new Set(
        facts
          .flatMap((fact) => {
            const sourceId = text(fact.sourceBusinessId);
            if (!sourceId) return [];
            if (fact.sourceType === "temporary_contract_advance_execution") return [sourceId];
            if (fact.sourceType === "temporary_contract_advance_event" && sourceId.startsWith("exec:")) {
              const stripped = sourceId.slice(5).trim();
              return stripped ? [stripped] : [];
            }
            return [];
          })
      )
    ];
    const tempAdvanceRefundIds = [
      ...new Set(
        facts
          .flatMap((fact) => {
            const sourceId = text(fact.sourceBusinessId);
            if (!sourceId) return [];
            if (fact.sourceType === "temporary_contract_advance_refund") return [sourceId];
            if (fact.sourceType === "temporary_contract_advance_event" && sourceId.startsWith("refund:")) {
              const stripped = sourceId.slice(7).trim();
              return stripped ? [stripped] : [];
            }
            return [];
          })
      )
    ];
    const factRefundIds = [
      ...new Set(
        facts
          .filter((fact) =>
            ["payment_refund", "payment_execution_refund", "spot_procurement_refund", "expense_claim_refund"].includes(
              fact.sourceType
            )
          )
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const fundExecutionCaseIds = [
      ...new Set(
        facts
          .filter((fact) => ["fund_execution", "fund_execution_case"].includes(fact.sourceType))
          .map((fact) => text(fact.fundExecutionCaseId) ?? text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const clearingVersionIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "clearing_event_version")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const disputeEntryIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "project_fund_dispute_entry")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const fundAccountIds = [
      ...new Set([
        ...supplementalRefundsRaw.map((r) => text(r.accountId)),
        ...cashReturnsRaw.map((r) => text(r.accountId)),
        ...nonOperatingIncomesRaw.map((r) => text(r.accountId)),
        ...offlinePaidBackfillsRaw.map((r) => text(r.accountId))
      ].filter((id): id is string => Boolean(id)))
    ];
    const actorUserIds = [
      ...new Set([
        ...facts.map((fact) => text(fact.recordedByUserId) ?? text(fact.confirmedByUserId)),
        ...supplementalRefundsRaw.map((r) => text(r.recordedByUserId)),
        ...cashReturnsRaw.map((r) => text(r.createdByUserId) ?? text(r.confirmedByUserId)),
        ...nonOperatingIncomesRaw.map((r) => text(r.createdByUserId) ?? text(r.confirmedByUserId)),
        ...offlinePaidBackfillsRaw.map((r) => text(r.createdByUserId) ?? text(r.confirmedByUserId))
      ].filter((id): id is string => Boolean(id)))
    ];

    const [
      paymentExecutions,
      paymentCorrections,
      paymentOutboundLoanOffsets,
      expenseExecutions,
      employeeLoanEntries,
      spotExecutions,
      tempAdvanceExecutions,
      tempAdvanceRefunds,
      factLinkedRefunds,
      fundExecutionCases,
      clearingVersions,
      disputeEntries,
      fundAccounts,
      users
    ] = await Promise.all([
      paymentExecutionIds.length && typeof this.prisma.paymentExecution?.findMany === "function"
        ? prismaOptional.paymentExecution!.findMany!({
            where: { id: { in: paymentExecutionIds } },
            select: {
              id: true,
              paymentRequestId: true,
              companyEntityIdSnapshot: true,
              companyEntityNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      paymentExecutionIds.length && typeof prismaOptional.paymentExecutionCorrection?.findMany === "function"
        ? prismaOptional.paymentExecutionCorrection.findMany({
            where: { paymentExecutionId: { in: paymentExecutionIds }, status: "confirmed" },
            orderBy: [{ confirmedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
            select: {
              paymentExecutionId: true,
              originalPaidAt: true,
              correctedPaidAt: true,
              correctedAmountCents: true
            }
          })
        : Promise.resolve([]),
      paymentExecutionIds.length && typeof prismaOptional.paymentExecutionOutboundLoanOffset?.findMany === "function"
        ? prismaOptional.paymentExecutionOutboundLoanOffset.findMany({
            where: { paymentExecutionId: { in: paymentExecutionIds } },
            select: {
              paymentExecutionId: true,
              offsetAmountCents: true,
              status: true,
              reversedAt: true
            }
          })
        : Promise.resolve([]),
      expenseExecutionIds.length && typeof prismaOptional.expenseClaimPaymentExecution?.findMany === "function"
        ? prismaOptional.expenseClaimPaymentExecution.findMany({
            where: { id: { in: expenseExecutionIds } },
            select: { id: true, expenseClaimId: true }
          })
        : Promise.resolve([]),
      employeeLoanEntryIds.length && typeof prismaOptional.employeeProjectLoanEntry?.findMany === "function"
        ? prismaOptional.employeeProjectLoanEntry.findMany({
            where: { id: { in: employeeLoanEntryIds } },
            select: { id: true, sourceExpenseClaimId: true }
          })
        : Promise.resolve([]),
      spotExecutionIds.length && typeof prismaOptional.spotProcurementPaymentExecution?.findMany === "function"
        ? prismaOptional.spotProcurementPaymentExecution.findMany({
            where: { id: { in: spotExecutionIds } },
            select: { id: true, paymentId: true }
          })
        : Promise.resolve([]),
      tempAdvanceExecutionIds.length && typeof prismaOptional.temporaryContractAdvanceExecution?.findMany === "function"
        ? prismaOptional.temporaryContractAdvanceExecution.findMany({
            where: { id: { in: tempAdvanceExecutionIds } },
            select: { id: true, temporaryAdvanceId: true }
          })
        : Promise.resolve([]),
      tempAdvanceRefundIds.length && typeof prismaOptional.temporaryContractAdvanceRefund?.findMany === "function"
        ? prismaOptional.temporaryContractAdvanceRefund.findMany({
            where: { id: { in: tempAdvanceRefundIds } },
            select: { id: true, temporaryAdvanceId: true }
          })
        : Promise.resolve([]),
      factRefundIds.length && typeof prismaOptional.paymentExecutionRefund?.findMany === "function"
        ? prismaOptional.paymentExecutionRefund.findMany({
            where: { id: { in: factRefundIds } },
            select: {
              id: true,
              paymentRequestId: true,
              expenseClaimPaymentExecutionId: true,
              spotProcurementPaymentExecutionId: true
            }
          })
        : Promise.resolve([]),
      fundExecutionCaseIds.length && typeof prismaOptional.fundExecutionCase?.findMany === "function"
        ? prismaOptional.fundExecutionCase.findMany({
            where: { id: { in: fundExecutionCaseIds } },
            select: { id: true, caseKey: true }
          })
        : Promise.resolve([]),
      clearingVersionIds.length && typeof prismaOptional.clearingEventVersion?.findMany === "function"
        ? prismaOptional.clearingEventVersion.findMany({
            where: { id: { in: clearingVersionIds } },
            select: { id: true, clearingCaseId: true }
          })
        : Promise.resolve([]),
      disputeEntryIds.length && typeof prismaOptional.projectFundDisputeEntry?.findMany === "function"
        ? prismaOptional.projectFundDisputeEntry.findMany({
            where: { id: { in: disputeEntryIds } },
            select: { id: true, disputeId: true }
          })
        : Promise.resolve([]),
      fundAccountIds.length && typeof prismaOptional.registeredFundAccount?.findMany === "function"
        ? prismaOptional.registeredFundAccount.findMany({
            where: { id: { in: fundAccountIds } },
            select: { id: true, kind: true, companyEntityId: true }
          })
        : Promise.resolve([]),
      actorUserIds.length && typeof prismaOptional.user?.findMany === "function"
        ? prismaOptional.user.findMany({
            where: { id: { in: actorUserIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const refundExtraExpenseExecIds = [
      ...new Set(
        factLinkedRefunds
          .map((r) => r.expenseClaimPaymentExecutionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0 && !expenseExecutionIds.includes(id))
      )
    ];
    const refundExtraSpotExecIds = [
      ...new Set(
        factLinkedRefunds
          .map((r) => r.spotProcurementPaymentExecutionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0 && !spotExecutionIds.includes(id))
      )
    ];
    const paymentExecutionById = new Map(paymentExecutions.map((execution) => [execution.id, execution]));
    const refundPaymentRequestIds = [
      ...new Set(
        supplementalRefundsRaw
          .map((r) => text(r.paymentRequestId) ?? (r.paymentExecutionId ? text(paymentExecutionById.get(r.paymentExecutionId)?.paymentRequestId) : null))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const refundExpenseClaimIds = [
      ...new Set(
        expenseExecutions
          .filter((e) => supplementalRefundsRaw.some((r) => r.expenseClaimPaymentExecutionId === e.id))
          .map((e) => e.expenseClaimId)
      )
    ];
    const refundSpotPaymentIds = [
      ...new Set(
        spotExecutions
          .filter((s) => supplementalRefundsRaw.some((r) => r.spotProcurementPaymentExecutionId === s.id))
          .map((s) => s.paymentId)
      )
    ];
    const companyEntityIds = [
      ...new Set([
        ...fundAccounts.map((a) => text(a.companyEntityId)),
        ...nonOperatingIncomesRaw.map((r) => text(r.companyEntityId)),
        ...offlinePaidBackfillsRaw.map((r) => text(r.companyEntityId))
      ].filter((id): id is string => Boolean(id)))
    ];

    const [
      extraExpenseExecs,
      extraSpotExecs,
      paymentRequests,
      expenseClaims,
      spotPayments,
      companies
    ] = await Promise.all([
      refundExtraExpenseExecIds.length && typeof prismaOptional.expenseClaimPaymentExecution?.findMany === "function"
        ? prismaOptional.expenseClaimPaymentExecution.findMany({
            where: { id: { in: refundExtraExpenseExecIds } },
            select: { id: true, expenseClaimId: true }
          })
        : Promise.resolve([]),
      refundExtraSpotExecIds.length && typeof prismaOptional.spotProcurementPaymentExecution?.findMany === "function"
        ? prismaOptional.spotProcurementPaymentExecution.findMany({
            where: { id: { in: refundExtraSpotExecIds } },
            select: { id: true, paymentId: true }
          })
        : Promise.resolve([]),
      refundPaymentRequestIds.length && typeof prismaOptional.paymentRequest?.findMany === "function"
        ? prismaOptional.paymentRequest.findMany({
            where: { id: { in: refundPaymentRequestIds } },
            select: { id: true, code: true, projectId: true }
          })
        : Promise.resolve([]),
      refundExpenseClaimIds.length && typeof prismaOptional.expenseClaim?.findMany === "function"
        ? prismaOptional.expenseClaim.findMany({
            where: { id: { in: refundExpenseClaimIds } },
            select: {
              id: true,
              code: true,
              projectId: true,
              payeeNameSnapshot: true,
              applicantNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      refundSpotPaymentIds.length && typeof prismaOptional.spotProcurementPayment?.findMany === "function"
        ? prismaOptional.spotProcurementPayment.findMany({
            where: { id: { in: refundSpotPaymentIds } },
            select: {
              id: true,
              code: true,
              projectId: true,
              payeeNameSnapshot: true,
              merchantNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      companyEntityIds.length && typeof prismaOptional.companyEntity?.findMany === "function"
        ? prismaOptional.companyEntity.findMany({
            where: { id: { in: companyEntityIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const paymentRequestIdByExecutionId = new Map(
      paymentExecutions.map((execution) => [execution.id, execution.paymentRequestId])
    );
    const paymentRequestById = new Map(paymentRequests.map((item) => [item.id, item]));
    const expenseClaimById = new Map(expenseClaims.map((item) => [item.id, item]));
    const spotPaymentById = new Map(spotPayments.map((item) => [item.id, item]));
    const fundAccountById = new Map(fundAccounts.map((item) => [item.id, item]));
    const companyNameById = new Map(
      companies
        .filter((item) => typeof item.name === "string" && item.name.trim().length > 0)
        .map((item) => [item.id, item.name.trim()])
    );
    const expenseClaimIdByExecutionId = new Map(
      [...expenseExecutions, ...extraExpenseExecs].map((item) => [item.id, item.expenseClaimId])
    );
    const expenseClaimIdByLoanEntryId = new Map(
      employeeLoanEntries
        .filter((item): item is { id: string; sourceExpenseClaimId: string } => Boolean(item.sourceExpenseClaimId))
        .map((item) => [item.id, item.sourceExpenseClaimId])
    );
    const spotPaymentIdByExecutionId = new Map(
      [...spotExecutions, ...extraSpotExecs].map((item) => [item.id, item.paymentId])
    );
    const tempAdvanceIdByExecId = new Map(
      tempAdvanceExecutions.map((item) => [item.id, item.temporaryAdvanceId])
    );
    const tempAdvanceIdByRefundId = new Map(
      tempAdvanceRefunds.map((item) => [item.id, item.temporaryAdvanceId])
    );
    const refundById = new Map(factLinkedRefunds.map((item) => [item.id, item]));
    const caseKeyByFundExecutionCaseId = new Map(
      fundExecutionCases.map((item) => [item.id, item.caseKey])
    );
    const clearingCaseIdByVersionId = new Map(
      clearingVersions.map((item) => [item.id, item.clearingCaseId])
    );
    const disputeIdByEntryId = new Map(
      disputeEntries.map((item) => [item.id, item.disputeId])
    );
    const userNameById = new Map(
      users
        .filter((user) => typeof user.name === "string" && user.name.trim().length > 0)
        .map((user) => [user.id, user.name.trim()])
    );

    const latestCorrectionByExecutionId = new Map<
      string,
      { originalPaidAt: Date; correctedPaidAt: Date; correctedAmountCents: bigint }
    >();
    for (const correction of paymentCorrections) {
      if (!latestCorrectionByExecutionId.has(correction.paymentExecutionId)) {
        latestCorrectionByExecutionId.set(correction.paymentExecutionId, correction);
      }
    }
    const outboundLoanOffsetByExecutionId = new Map<
      string,
      { offsetAmountCents: bigint; active: boolean }
    >();
    for (const offset of paymentOutboundLoanOffsets) {
      outboundLoanOffsetByExecutionId.set(offset.paymentExecutionId, {
        offsetAmountCents: offset.offsetAmountCents,
        active: offset.status === "confirmed" && offset.reversedAt === null
      });
    }

    type NormalizedFlowEntry = {
      factId: string;
      impactId: string;
      projectId: string;
      occurredAt: Date;
      createdAt: Date;
      holderKind: string;
      holderId: string;
      affiliateNameSnapshot: string;
      subjectSnapshot: unknown;
      sourceSnapshot: unknown;
      direction: "in" | "out";
      type: FundFlowType;
      entryKind: string;
      isReversal: boolean;
      amountCents: bigint;
      sourceType: string;
      sourceBusinessId: string | null;
      sourceBusinessCode: string;
      paymentRequestId: string | null;
      expenseClaimId: string | null;
      spotPaymentId: string | null;
      temporaryAdvanceId: string | null;
      fundExecutionCaseKey: string | null;
      clearingCaseId: string | null;
      disputeId: string | null;
      actorId: string | null;
      description: string | null;
    };

    const entries: NormalizedFlowEntry[] = [];

    // 1) OperatingFact + OperatingImpactEntry
    for (const fact of facts) {
      const entryKind = text(fact.entryKind) ?? "original";
      const execId =
        fact.sourceType === "payment_execution" && entryKind === "original"
          ? text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId)
          : null;
      const correction = execId ? latestCorrectionByExecutionId.get(execId) : undefined;
      const effectiveOccurredAt =
        correction &&
        correction.correctedPaidAt.getTime() !== correction.originalPaidAt.getTime()
          ? correction.correctedPaidAt
          : fact.occurredAt;
      for (const impact of fact.impacts) {
        const kind = impact.subjectKind;
        const holderId = impact.subjectId;
        if (!kind || !holderId) continue;
        const increase = impact.direction === "increase";
        const isCorrectedPaymentCashOutflow =
          Boolean(correction) &&
          fact.sourceType === "payment_execution" &&
          entryKind === "original" &&
          impact.direction === "decrease" &&
          (impact.impactKind === "company_project_funds_decrease" ||
            impact.impactKind === "construction_enterprise_funds_decrease" ||
            impact.impactKind === "public_cash_funds_decrease");
        let amount = impact.amountCents ?? 0n;
        if (isCorrectedPaymentCashOutflow) {
          let offsetCents = 0n;
          const dbOffset = execId ? outboundLoanOffsetByExecutionId.get(execId) : undefined;
          if (dbOffset) {
            offsetCents = dbOffset.active ? dbOffset.offsetAmountCents : 0n;
          } else {
            const rawSnapshotOffset = record(record(fact.sourceSnapshot).outboundLoanOffset).offsetAmountCents;
            if (typeof rawSnapshotOffset === "string" && /^(0|[1-9]\d*)$/u.test(rawSnapshotOffset)) {
              offsetCents = BigInt(rawSnapshotOffset);
            }
          }
          const adjusted = correction!.correctedAmountCents - offsetCents;
          amount = adjusted > 0n ? adjusted : 0n;
        }
        if (amount === 0n) continue;
        const direction: "in" | "out" = increase ? "in" : "out";
        const isReversal = isNegativeCashAdjustment(entryKind, impact.impactKind, impact.direction);
        const type = classify(
          {
            sourceType: fact.sourceType,
            factKind: fact.factKind,
            sourceBusinessId: fact.sourceBusinessId,
            sourceSnapshot: fact.sourceSnapshot
          },
          direction,
          isReversal
        );
        const executionLookupId = text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId);
        const refundRecord = fact.sourceBusinessId ? refundById.get(fact.sourceBusinessId) : undefined;
        const paymentRequestId = resolveFundFlowPaymentRequestId(
          fact.sourceType,
          (executionLookupId ? paymentRequestIdByExecutionId.get(executionLookupId) : null) ??
            refundRecord?.paymentRequestId ??
            null,
          fact.sourceSnapshot
        );
        const expenseClaimId =
          (fact.sourceBusinessId ? expenseClaimIdByExecutionId.get(fact.sourceBusinessId) : null) ??
          (fact.sourceBusinessId ? expenseClaimIdByLoanEntryId.get(fact.sourceBusinessId) : null) ??
          (refundRecord?.expenseClaimPaymentExecutionId
            ? expenseClaimIdByExecutionId.get(refundRecord.expenseClaimPaymentExecutionId)
            : null) ??
          null;
        const spotPaymentId =
          (fact.sourceBusinessId ? spotPaymentIdByExecutionId.get(fact.sourceBusinessId) : null) ??
          (refundRecord?.spotProcurementPaymentExecutionId
            ? spotPaymentIdByExecutionId.get(refundRecord.spotProcurementPaymentExecutionId)
            : null) ??
          null;
        const tempExecLookupKey =
          fact.sourceType === "temporary_contract_advance_event" &&
          typeof fact.sourceBusinessId === "string" &&
          fact.sourceBusinessId.startsWith("exec:")
            ? fact.sourceBusinessId.slice(5)
            : fact.sourceBusinessId;
        const tempRefundLookupKey =
          fact.sourceType === "temporary_contract_advance_event" &&
          typeof fact.sourceBusinessId === "string" &&
          fact.sourceBusinessId.startsWith("refund:")
            ? fact.sourceBusinessId.slice(7)
            : fact.sourceBusinessId;
        const temporaryAdvanceId =
          (tempExecLookupKey ? tempAdvanceIdByExecId.get(tempExecLookupKey) : null) ??
          (tempRefundLookupKey ? tempAdvanceIdByRefundId.get(tempRefundLookupKey) : null) ??
          null;
        const fundExecutionCaseLookupId =
          text(fact.fundExecutionCaseId) ?? text(fact.sourceBusinessId);
        const fundExecutionCaseKey = fundExecutionCaseLookupId
          ? caseKeyByFundExecutionCaseId.get(fundExecutionCaseLookupId) ?? null
          : null;
        const clearingCaseId = fact.sourceBusinessId
          ? clearingCaseIdByVersionId.get(fact.sourceBusinessId) ?? null
          : null;
        const disputeId = fact.sourceBusinessId
          ? disputeIdByEntryId.get(fact.sourceBusinessId) ?? null
          : null;
        entries.push({
          factId: fact.id,
          impactId: impact.id,
          projectId: fact.projectId,
          occurredAt: effectiveOccurredAt,
          createdAt: fact.createdAt ?? effectiveOccurredAt,
          holderKind: kind,
          holderId,
          affiliateNameSnapshot: fact.affiliateNameSnapshot,
          subjectSnapshot: fact.subjectSnapshot,
          sourceSnapshot: fact.sourceSnapshot,
          direction,
          type,
          entryKind,
          isReversal,
          amountCents: amount,
          sourceType: fact.sourceType,
          sourceBusinessId: fact.sourceBusinessId ?? null,
          sourceBusinessCode: fact.sourceBusinessCode,
          paymentRequestId,
          expenseClaimId,
          spotPaymentId,
          temporaryAdvanceId,
          fundExecutionCaseKey,
          clearingCaseId,
          disputeId,
          actorId: text(fact.recordedByUserId) ?? text(fact.confirmedByUserId),
          description: impact.description ?? null
        });
      }
    }

    // 2) PaymentExecutionRefund (合同付款/报销付款/零采付款银行退款，严格排除互转退回与已入账 OperatingFact)
    for (const r of supplementalRefundsRaw) {
      const executionType = text(r.executionType) ?? "payment_execution";
      if (
        executionType !== "payment_execution" &&
        executionType !== "expense_claim_payment_execution" &&
        executionType !== "spot_procurement_payment_execution"
      ) {
        continue;
      }
      if (r.companyTransferReturnEventId) continue;
      const amount = r.amountCents ?? 0n;
      if (amount <= 0n || !r.receivedAt) continue;

      const pe = r.paymentExecutionId ? paymentExecutionById.get(r.paymentExecutionId) : undefined;
      const resolvedPaymentRequestId = text(r.paymentRequestId) ?? text(pe?.paymentRequestId);
      const pr = resolvedPaymentRequestId ? paymentRequestById.get(resolvedPaymentRequestId) : undefined;
      const resolvedExpenseClaimId = r.expenseClaimPaymentExecutionId
        ? expenseClaimIdByExecutionId.get(r.expenseClaimPaymentExecutionId) ?? null
        : null;
      const ec = resolvedExpenseClaimId ? expenseClaimById.get(resolvedExpenseClaimId) : undefined;
      const resolvedSpotPaymentId = r.spotProcurementPaymentExecutionId
        ? spotPaymentIdByExecutionId.get(r.spotProcurementPaymentExecutionId) ?? null
        : null;
      const spp = resolvedSpotPaymentId ? spotPaymentById.get(resolvedSpotPaymentId) : undefined;
      const origPayFact =
        executionType === "payment_execution" && r.paymentExecutionId
          ? originalPaymentFactByExecId.get(r.paymentExecutionId)
          : undefined;

      const resolvedProjectId =
        text(r.projectId) ?? text(pr?.projectId) ?? text(ec?.projectId) ?? text(spp?.projectId);
      if (!resolvedProjectId || !projectIdSet.has(resolvedProjectId)) continue;
      if (existingRefundFactKeys.has(`${resolvedProjectId}\u0000${r.id}`)) continue;

      const account = r.accountId ? fundAccountById.get(r.accountId) : undefined;
      const isPublicCash = account?.kind === "public_cash";
      const companyEntityId = isPublicCash
        ? null
        : text(account?.companyEntityId) ??
          (executionType === "payment_execution" ? text(pe?.companyEntityIdSnapshot) : null);
      if (!isPublicCash && !companyEntityId) continue;

      const holderKind = isPublicCash ? "public_cash" : "participating_company";
      const holderId = isPublicCash ? "public_cash" : companyEntityId!;
      const companyName = isPublicCash
        ? "公共现金"
        : companyNameById.get(companyEntityId!) ??
          (executionType === "payment_execution" ? text(pe?.companyEntityNameSnapshot) : null) ??
          "公司资料待核对";

      const origPayeeName = origPayFact
        ? text(record(record(origPayFact.subjectSnapshot).payee).name)
        : null;
      const counterparty =
        origPayeeName ??
        text(ec?.payeeNameSnapshot) ??
        text(ec?.applicantNameSnapshot) ??
        text(spp?.payeeNameSnapshot) ??
        text(spp?.merchantNameSnapshot) ??
        null;

      const subjectSnapshot: Record<string, unknown> = {
        ...(isPublicCash ? {} : { payee: { id: holderId, name: companyName } }),
        ...(counterparty ? { actualPayer: { id: "counterparty", name: counterparty } } : {})
      };
      const sourceType =
        executionType === "expense_claim_payment_execution"
          ? "expense_claim_refund"
          : executionType === "spot_procurement_payment_execution"
            ? "spot_procurement_refund"
            : "payment_execution_refund";
      const sourceSnapshot: Record<string, unknown> = {
        ...(resolvedPaymentRequestId ? { paymentRequestId: resolvedPaymentRequestId } : {}),
        ...(resolvedExpenseClaimId ? { expenseClaimId: resolvedExpenseClaimId } : {}),
        ...(resolvedSpotPaymentId ? { spotProcurementPaymentId: resolvedSpotPaymentId } : {}),
        ...(counterparty ? { counterpartyName: counterparty } : {})
      };
      const sourceBusinessCode =
        text(pr?.code) ??
        text(ec?.code) ??
        text(spp?.code) ??
        text(origPayFact?.sourceBusinessCode) ??
        text(r.evidenceReference) ??
        r.id;
      const occurredAt = r.receivedAt instanceof Date ? r.receivedAt : new Date(r.receivedAt);
      const createdAt = r.createdAt instanceof Date ? r.createdAt : occurredAt;

      entries.push({
        factId: `payment-refund:${r.id}`,
        impactId: `payment-refund:${r.id}:funds`,
        projectId: resolvedProjectId,
        occurredAt,
        createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot,
        sourceSnapshot,
        direction: "in",
        type: "refund",
        entryKind: "original",
        isReversal: false,
        amountCents: amount,
        sourceType,
        sourceBusinessId: r.id,
        sourceBusinessCode,
        paymentRequestId: resolveFundFlowPaymentRequestId(sourceType, resolvedPaymentRequestId, sourceSnapshot),
        expenseClaimId: resolvedExpenseClaimId,
        spotPaymentId: resolvedSpotPaymentId,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        clearingCaseId: null,
        disputeId: null,
        actorId: text(r.recordedByUserId),
        description: text(r.reason) ?? "实际退款到账"
      });
    }

    // 3) ProjectCashReturnRegistration (项目现金回流登记，核对日后实收，去重)
    for (const pcr of cashReturnsRaw) {
      if (
        !pcr.projectId ||
        !projectIdSet.has(pcr.projectId) ||
        pcr.attributionScope === "company_pool" ||
        pcr.status !== "confirmed" ||
        pcr.reversedAt !== null ||
        pcr.openingTreatment === "included_in_opening" ||
        pcr.netCashReceivedCents <= 0n
      ) {
        continue;
      }
      if (existingCashReturnFactKeys.has(`${pcr.projectId}\u0000${pcr.id}`)) continue;

      const account = fundAccountById.get(pcr.accountId);
      const isPublicCash = account?.kind === "public_cash";
      const companyEntityId = isPublicCash ? null : text(account?.companyEntityId);
      if (!isPublicCash && !companyEntityId) continue;

      const holderKind = isPublicCash ? "public_cash" : "participating_company";
      const holderId = isPublicCash ? "public_cash" : companyEntityId!;
      const companyName = isPublicCash
        ? "公共现金"
        : companyNameById.get(companyEntityId!) ?? "公司资料待核对";
      const counterparty = text(pcr.counterpartyName);
      const subjectSnapshot: Record<string, unknown> = {
        ...(isPublicCash ? {} : { payee: { id: holderId, name: companyName } }),
        ...(counterparty ? { actualPayer: { id: "counterparty", name: counterparty } } : {})
      };
      const sourceSnapshot: Record<string, unknown> = {
        ...(counterparty ? { counterpartyName: counterparty } : {}),
        ...(text(pcr.contractCodeSnapshot) ? { contractCode: text(pcr.contractCodeSnapshot) } : {})
      };
      entries.push({
        factId: `cash-return:${pcr.id}`,
        impactId: `cash-return:${pcr.id}:funds`,
        projectId: pcr.projectId,
        occurredAt: dateOnlyMiddayUtc(pcr.receivedOn),
        createdAt: pcr.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot,
        sourceSnapshot,
        direction: "in",
        type: "receipt",
        entryKind: "original",
        isReversal: false,
        amountCents: pcr.netCashReceivedCents,
        sourceType: "project_cash_return",
        sourceBusinessId: pcr.id,
        sourceBusinessCode: pcr.code,
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        clearingCaseId: null,
        disputeId: null,
        actorId: text(pcr.createdByUserId) ?? text(pcr.confirmedByUserId),
        description: text(pcr.note) ?? "项目现金回流实收到账"
      });
    }

    // 4) NonOperatingIncomeRegistration (营业外收入登记，核对日后项目级实收，去重)
    for (const noi of nonOperatingIncomesRaw) {
      if (
        !noi.projectId ||
        !projectIdSet.has(noi.projectId) ||
        noi.status !== "confirmed" ||
        noi.reversedAt !== null ||
        noi.openingTreatment === "included_in_opening" ||
        noi.amountCents <= 0n
      ) {
        continue;
      }
      if (existingNonOperatingIncomeFactKeys.has(`${noi.projectId}\u0000${noi.id}`)) continue;

      const account = fundAccountById.get(noi.accountId);
      const effectiveAccountKind = text(account?.kind) ?? text(noi.accountKind);
      const isPublicCash = effectiveAccountKind === "public_cash";
      const companyEntityId = isPublicCash
        ? null
        : text(noi.companyEntityId) ?? text(account?.companyEntityId);
      if (!isPublicCash && !companyEntityId) continue;

      const holderKind = isPublicCash ? "public_cash" : "participating_company";
      const holderId = isPublicCash ? "public_cash" : companyEntityId!;
      const companyName = isPublicCash
        ? "公共现金"
        : companyNameById.get(companyEntityId!) ?? text(noi.accountNameSnapshot) ?? "公司资料待核对";
      const payerName = text(noi.payerName);
      const subjectSnapshot: Record<string, unknown> = {
        ...(isPublicCash ? {} : { payee: { id: holderId, name: companyName } }),
        ...(payerName ? { actualPayer: { id: "counterparty", name: payerName } } : {})
      };
      const sourceSnapshot: Record<string, unknown> = {
        ...(payerName ? { payerName } : {}),
        ...(text(noi.incomeCategory) ? { incomeCategory: text(noi.incomeCategory) } : {})
      };
      entries.push({
        factId: `non-operating-income:${noi.id}`,
        impactId: `non-operating-income:${noi.id}:funds`,
        projectId: noi.projectId,
        occurredAt: dateOnlyMiddayUtc(noi.receivedOn),
        createdAt: noi.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot,
        sourceSnapshot,
        direction: "in",
        type: "receipt",
        entryKind: "original",
        isReversal: false,
        amountCents: noi.amountCents,
        sourceType: "non_operating_income",
        sourceBusinessId: noi.id,
        sourceBusinessCode: noi.code,
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        clearingCaseId: null,
        disputeId: null,
        actorId: text(noi.createdByUserId) ?? text(noi.confirmedByUserId),
        description: text(noi.note) ?? "营业外收入实收到账"
      });
    }

    // 5) OfflinePaidBackfillRecord (核对日后线下已付补录，去重)
    for (const opb of offlinePaidBackfillsRaw) {
      if (
        !opb.projectId ||
        !projectIdSet.has(opb.projectId) ||
        opb.status !== "confirmed" ||
        opb.reversedAt !== null ||
        opb.openingTreatment === "included_in_opening" ||
        opb.paidAmountCents <= 0n
      ) {
        continue;
      }
      if (
        existingOfflineBackfillFactKeys.has(`${opb.projectId}\u0000${opb.id}`) ||
        (opb.loanEntryId &&
          existingLoanEntryCashFactKeys.has(`${opb.projectId}\u0000${opb.loanEntryId}`))
      ) {
        continue;
      }

      const account = fundAccountById.get(opb.accountId);
      const effectiveAccountKind = text(account?.kind) ?? text(opb.accountKind);
      const isPublicCash = effectiveAccountKind === "public_cash";
      const companyEntityId = isPublicCash
        ? null
        : text(opb.companyEntityId) ?? text(account?.companyEntityId);
      if (!isPublicCash && !companyEntityId) continue;

      const holderKind = isPublicCash ? "public_cash" : "participating_company";
      const holderId = isPublicCash ? "public_cash" : companyEntityId!;
      const companyName = isPublicCash
        ? "公共现金"
        : companyNameById.get(companyEntityId!) ?? text(opb.accountNameSnapshot) ?? "公司资料待核对";
      const payeeName = text(opb.payeeName);
      const handlerFallback =
        text(opb.createdByNameSnapshot) ?? text(opb.confirmedByNameSnapshot);
      const subjectSnapshot: Record<string, unknown> = {
        ...(isPublicCash ? {} : { actualPayer: { id: holderId, name: companyName } }),
        ...(payeeName ? { payee: { id: "counterparty", name: payeeName } } : {})
      };
      const sourceSnapshot: Record<string, unknown> = {
        ...(payeeName ? { payeeName } : {}),
        ...(handlerFallback ? { handlerName: handlerFallback } : {}),
        ...(text(opb.businessType) ? { businessType: text(opb.businessType) } : {})
      };
      entries.push({
        factId: `offline-backfill:${opb.id}`,
        impactId: `offline-backfill:${opb.id}:funds`,
        projectId: opb.projectId,
        occurredAt: dateOnlyMiddayUtc(opb.paidOn),
        createdAt: opb.createdAt,
        holderKind,
        holderId,
        affiliateNameSnapshot: "",
        subjectSnapshot,
        sourceSnapshot,
        direction: "out",
        type: "payment",
        entryKind: "original",
        isReversal: false,
        amountCents: opb.paidAmountCents,
        sourceType: "offline_paid_backfill",
        sourceBusinessId: opb.id,
        sourceBusinessCode: opb.code,
        paymentRequestId: null,
        expenseClaimId: null,
        spotPaymentId: null,
        temporaryAdvanceId: null,
        fundExecutionCaseKey: null,
        clearingCaseId: null,
        disputeId: null,
        actorId: text(opb.createdByUserId) ?? text(opb.confirmedByUserId),
        description: text(opb.summary) ?? text(opb.reason) ?? "线下已付补录实付扣款"
      });
    }

    const companyFiltered = filters.companyEntityId
      ? entries.filter(
          (entry) =>
            entry.holderKind === "participating_company" &&
            entry.holderId === filters.companyEntityId
        )
      : entries;

    companyFiltered.sort(
      (left, right) =>
        left.occurredAt.getTime() - right.occurredAt.getTime() ||
        compareCodePoints(left.factId, right.factId) ||
        compareCodePoints(left.impactId, right.impactId)
    );

    const balances = new Map<string, bigint>();
    const rows: FundFlowRow[] = [];
    const dateFromBound = filters.from ? this.dayStart(filters.from) : null;
    const dateToBound = filters.to ? this.dayEnd(filters.to) : null;

    for (const entry of companyFiltered) {
      const holderKey = `${entry.holderKind}\u0000${entry.holderId}`;
      const balance =
        (balances.get(holderKey) ?? 0n) +
        (entry.direction === "in" ? entry.amountCents : -entry.amountCents);
      balances.set(holderKey, balance);
      if (dateFromBound && entry.occurredAt < dateFromBound) continue;
      if (dateToBound && entry.occurredAt >= dateToBound) continue;
      if (filters.type && filters.type !== entry.type) continue;

      const project = projectById.get(entry.projectId);
      const targetPath = resolveFundFlowTargetPath({
        sourceType: entry.sourceType,
        projectId: entry.projectId,
        sourceBusinessId: entry.sourceBusinessId,
        sourceSnapshot: entry.sourceSnapshot,
        paymentRequestId: entry.paymentRequestId,
        expenseClaimId: entry.expenseClaimId,
        spotPaymentId: entry.spotPaymentId,
        temporaryAdvanceId: entry.temporaryAdvanceId,
        fundExecutionCaseKey: entry.fundExecutionCaseKey,
        clearingCaseId: entry.clearingCaseId,
        disputeId: entry.disputeId
      });
      const resolvedHolderName = holderName(
        {
          affiliateNameSnapshot: entry.affiliateNameSnapshot,
          subjectSnapshot: entry.subjectSnapshot
        },
        entry.holderKind,
        entry.holderId
      );
      const counterpartyDirection: "in" | "out" = entry.isReversal
        ? entry.direction === "in"
          ? "out"
          : "in"
        : entry.direction;
      const counterpartyName = resolveCounterpartyName({
        affiliateNameSnapshot: entry.affiliateNameSnapshot,
        subjectSnapshot: entry.subjectSnapshot,
        sourceSnapshot: entry.sourceSnapshot,
        holderKind: entry.holderKind,
        holderId: entry.holderId,
        holderDisplayName: resolvedHolderName,
        direction: counterpartyDirection
      });
      const handlerName =
        (entry.actorId ? userNameById.get(entry.actorId) : undefined) ??
        text(record(entry.sourceSnapshot).handlerName) ??
        text(record(entry.sourceSnapshot).applicantName) ??
        null;
      const occurredAtIso = entry.occurredAt.toISOString();
      const createdAtIso = entry.createdAt ? entry.createdAt.toISOString() : occurredAtIso;

      rows.push({
        id: `${entry.factId}:${entry.impactId}`,
        factId: entry.factId,
        impactId: entry.impactId,
        projectId: entry.projectId,
        projectCode: project?.code ?? "",
        projectName: project?.name ?? "项目资料待核对",
        occurredAt: occurredAtIso,
        createdAt: createdAtIso,
        holderKind: entry.holderKind,
        holderId: entry.holderId,
        holderName: resolvedHolderName,
        counterpartyName,
        handlerName,
        direction: entry.direction,
        directionLabel: entry.direction === "in" ? "流入" : "流出",
        type: entry.type,
        typeLabel: resolveFlowTypeLabel(entry.type, entry.entryKind, entry.isReversal),
        entryKind: entry.entryKind,
        isReversal: entry.isReversal,
        amountCents: entry.amountCents.toString(),
        balanceAfterCents: balance.toString(),
        sourceType: entry.sourceType,
        sourceTypeLabel: resolveSourceTypeLabel(
          entry.sourceType,
          entry.sourceBusinessId,
          entry.sourceSnapshot
        ),
        sourceBusinessCode: entry.sourceBusinessCode,
        paymentRequestId: entry.paymentRequestId,
        targetPath,
        description: entry.description
      });
    }

    const keywordLower = filters.keyword?.toLowerCase() ?? null;
    const matchedRows = keywordLower
      ? rows.filter((row) =>
          [
            row.projectName,
            row.projectCode,
            row.description ?? "",
            row.sourceBusinessCode,
            row.handlerName ?? "",
            row.counterpartyName ?? "",
            row.holderName
          ].some((field) => field.toLowerCase().includes(keywordLower))
        )
      : rows;
    matchedRows.sort((left, right) => this.compareRows(left, right, filters.sort));

    let inflow = 0n;
    let outflow = 0n;
    let refund = 0n;
    let netCashFlow = 0n;
    for (const row of matchedRows) {
      const amt = BigInt(row.amountCents);
      netCashFlow += row.direction === "in" ? amt : -amt;
      if (row.type === "refund") {
        refund += row.direction === "in" ? amt : -amt;
      } else if (!row.isReversal) {
        if (row.direction === "in") inflow += amt;
        else outflow += amt;
      } else if (row.direction === "out") {
        inflow -= amt;
      } else {
        outflow -= amt;
      }
    }

    return {
      rows: matchedRows,
      summary: {
        inflowCents: inflow.toString(),
        outflowCents: outflow.toString(),
        refundCents: refund.toString(),
        netCashFlowCents: netCashFlow.toString(),
        rowCount: matchedRows.length
      },
      filters: {
        projectId: selectedProjectId,
        companyEntityId: filters.companyEntityId,
        dateFrom: filters.from,
        dateTo: filters.to,
        type: filters.type,
        keyword: filters.keyword,
        sort: filters.sort
      }
    };
  }

  private compareRows(left: FundFlowRow, right: FundFlowRow, sort: FundFlowSort): number {
    switch (sort) {
      case "occurredAt:asc":
        return (
          compareCodePoints(left.occurredAt, right.occurredAt) ||
          compareCodePoints(left.factId, right.factId) ||
          compareCodePoints(left.impactId, right.impactId)
        );
      case "createdAt:desc":
        return (
          compareCodePoints(right.createdAt, left.createdAt) ||
          compareCodePoints(right.factId, left.factId) ||
          compareCodePoints(right.impactId, left.impactId)
        );
      case "createdAt:asc":
        return (
          compareCodePoints(left.createdAt, right.createdAt) ||
          compareCodePoints(left.factId, right.factId) ||
          compareCodePoints(left.impactId, right.impactId)
        );
      case "amount:desc": {
        const l = BigInt(left.amountCents);
        const r = BigInt(right.amountCents);
        return (
          (r < l ? -1 : r > l ? 1 : 0) ||
          compareCodePoints(right.occurredAt, left.occurredAt) ||
          compareCodePoints(right.factId, left.factId) ||
          compareCodePoints(right.impactId, left.impactId)
        );
      }
      case "amount:asc": {
        const l = BigInt(left.amountCents);
        const r = BigInt(right.amountCents);
        return (
          (l < r ? -1 : l > r ? 1 : 0) ||
          compareCodePoints(right.occurredAt, left.occurredAt) ||
          compareCodePoints(right.factId, left.factId) ||
          compareCodePoints(right.impactId, left.impactId)
        );
      }
      case "occurredAt:desc":
      default:
        return (
          compareCodePoints(right.occurredAt, left.occurredAt) ||
          compareCodePoints(right.factId, left.factId) ||
          compareCodePoints(right.impactId, left.impactId)
        );
    }
  }

  private filters(raw: Record<string, unknown>) {
    const type = text(raw.type);
    if (type && !(FUND_FLOW_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException("资金流水类型不正确");
    }
    const sortRaw = text(raw.sort);
    if (sortRaw && !(FUND_FLOW_SORTS as readonly string[]).includes(sortRaw)) {
      throw new BadRequestException("资金流水排序参数无效");
    }
    const from = text(raw.dateFrom);
    const to = text(raw.dateTo);
    for (const [label, value] of [["开始日期", from], ["结束日期", to]] as const) {
      if (value && !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
        throw new BadRequestException(`${label}须为 YYYY-MM-DD`);
      }
    }
    return {
      projectId: text(raw.projectId),
      companyEntityId: text(raw.companyEntityId),
      from,
      to,
      type: type as FundFlowType | null,
      keyword: text(raw.keyword),
      sort: (sortRaw as FundFlowSort | null) ?? "occurredAt:desc"
    };
  }

  private dayStart(date: string) {
    return new Date(`${date}T00:00:00+08:00`);
  }

  private dayEnd(date: string) {
    const end = new Date(`${date}T00:00:00+08:00`);
    end.setUTCDate(end.getUTCDate() + 1);
    return end;
  }

  private page(value: unknown) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
  }

  private pageSize(value: unknown) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return 100;
    return Math.min(parsed, 500);
  }
}
