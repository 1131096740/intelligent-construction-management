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
  amountCents: string;
  balanceAfterCents: string;
  sourceType: string;
  sourceTypeLabel: string;
  sourceBusinessCode: string;
  paymentRequestId?: string | null;
  targetPath?: string | null;
  description: string | null;
}

export interface FundFlowPage {
  rows: FundFlowRow[];
  summary: {
    inflowCents: string;
    outflowCents: string;
    refundCents: string;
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
  temporary_contract_advance_execution: "待补合同暂付款",
  temporary_contract_advance_refund: "待补合同暂付款退款",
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
    case "temporary_contract_advance_execution":
    case "temporary_contract_advance_refund":
      return temporaryAdvanceId
        ? `/待补合同暂付款/${encodeURIComponent(temporaryAdvanceId)}`
        : null;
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
  fact: { sourceType: string; factKind: string },
  direction: "in" | "out"
): FundFlowType {
  if (
    fact.sourceType.includes("refund") ||
    fact.factKind.includes("refund")
  ) {
    return "refund";
  }
  if (
    fact.factKind === "fund_movement" ||
    ["company_transfer_event", "fund_movement", "project_upstream_fund_fact"].includes(
      fact.sourceType
    )
  ) {
    return direction === "in" ? "transfer_in" : "transfer_out";
  }
  return direction === "in" ? "receipt" : "payment";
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

function toFundFlowExportRow(row: FundFlowRow): FundFlowRow {
  return {
    ...row,
    occurredAt: formatBeijingDateTime(row.occurredAt),
    amountCents: yuanNumber(row.amountCents),
    balanceAfterCents: yuanNumber(row.balanceAfterCents)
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

  private exportColumns(): LedgerExcelColumn<FundFlowRow>[] {
    return [
      { header: "项目编号", key: "projectCode", required: true, width: 16 },
      { header: "项目名称", key: "projectName", required: true, width: 24 },
      { header: "发生时间", key: "occurredAt", required: true, width: 20 },
      { header: "资金主体", key: "holderName", required: true, width: 22 },
      { header: "方向", key: "directionLabel", required: true, width: 8 },
      { header: "类型", key: "typeLabel", required: true, width: 10 },
      { header: "金额（元）", key: "amountCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00", total: "sum" },
      { header: "余额（元）", key: "balanceAfterCents", required: true, width: 16, kind: "number", numFmt: "#,##0.00" },
      { header: "来源", key: "sourceTypeLabel", required: true, width: 18 },
      { header: "业务编号", key: "sourceBusinessCode", required: true, width: 24 },
      { header: "说明", key: "description", width: 30 }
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
              OR COALESCE(w."sourceSnapshot"->>'payerName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'supplierName', '') ILIKE ${pattern} ESCAPE '\\'
              OR COALESCE(w."sourceSnapshot"->>'applicantName', '') ILIKE ${pattern} ESCAPE '\\'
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
        LEFT JOIN "User" u ON u."id" = COALESCE(w."recordedByUserId", w."confirmedByUserId")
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
        ON m."sourceType" = 'temporary_contract_advance_execution'
       AND tae."id" = m."sourceBusinessId"
      LEFT JOIN "TemporaryContractAdvanceRefund" tar
        ON m."sourceType" = 'temporary_contract_advance_refund'
       AND tar."id" = m."sourceBusinessId"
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
    rows: AsyncGenerator<FundFlowRow>;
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

    const rows = (async function* (self: FundFlowService): AsyncGenerator<FundFlowRow> {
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
    let rowsIterable: Iterable<FundFlowRow> | AsyncIterable<FundFlowRow>;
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
    const typeFilterSql = filters.type
      ? Prisma.sql`AND "flowType" = ${filters.type}`
      : Prisma.empty;

    return Prisma.sql`
      WITH latest_payment_correction AS (
        SELECT DISTINCT ON (c."paymentExecutionId")
          c."paymentExecutionId",
          c."correctedAmountCents",
          c."originalPaidAt",
          c."correctedPaidAt",
          (c."correctedPaidAt"::timestamp AT TIME ZONE 'UTC') AS "correctedOccurredAt"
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
            WHEN POSITION('refund' IN f."sourceType") > 0 OR POSITION('refund' IN f."factKind") > 0 THEN 'refund'
            WHEN f."factKind" = 'fund_movement'
              OR f."sourceType" IN ('company_transfer_event', 'fund_movement', 'project_upstream_fund_fact')
              THEN CASE WHEN i."direction" = 'increase' THEN 'transfer_in' ELSE 'transfer_out' END
            ELSE CASE WHEN i."direction" = 'increase' THEN 'receipt' ELSE 'payment' END
          END AS "flowType",
          CASE
            WHEN lpc."paymentExecutionId" IS NOT NULL
              AND f."sourceType" = 'payment_execution'
              AND i."direction" = 'decrease'
              AND i."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
              THEN lpc."correctedAmountCents"::bigint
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
         AND lpc."paymentExecutionId" = COALESCE(NULLIF(f."paymentExecutionId", ''), NULLIF(f."sourceBusinessId", ''))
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
                AND i."direction" = 'decrease'
                AND i."impactKind" IN ('company_project_funds_decrease', 'construction_enterprise_funds_decrease', 'public_cash_funds_decrease')
                THEN lpc."correctedAmountCents"::bigint
              ELSE COALESCE(i."amountCents", 0)::bigint
            END
          ) <> 0
          ${companyFilterSql}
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
    const counterpartyName = resolveCounterpartyName({
      affiliateNameSnapshot: row.affiliateNameSnapshot,
      subjectSnapshot: row.subjectSnapshot,
      sourceSnapshot: row.sourceSnapshot,
      holderKind: row.holderKind,
      holderId: row.holderId,
      holderDisplayName: resolvedHolderName,
      direction: row.direction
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
      typeLabel: TYPE_LABELS[row.flowType],
      amountCents: BigInt(row.amountCents).toString(),
      balanceAfterCents: BigInt(row.balanceAfterCents).toString(),
      sourceType: row.sourceType,
      sourceTypeLabel: SOURCE_LABELS[row.sourceType] ?? "其他资金事实",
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
            rowCount: number | bigint;
          }>
        >(Prisma.sql`
          ${matchedCtes}
          SELECT
            COALESCE(SUM(CASE WHEN "direction" = 'in' AND "flowType" <> 'refund' THEN "amountCentsNum" ELSE 0 END), 0)::text AS "inflowCents",
            COALESCE(SUM(CASE WHEN "direction" = 'out' AND "flowType" <> 'refund' THEN "amountCentsNum" ELSE 0 END), 0)::text AS "outflowCents",
            COALESCE(SUM(CASE WHEN "flowType" = 'refund' THEN "amountCentsNum" ELSE 0 END), 0)::text AS "refundCents",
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
    return {
      rows: pageRows.map((row) => this.mapSqlRowToFundFlowRow(row)),
      summary: {
        inflowCents: BigInt(summaryRow?.inflowCents ?? "0").toString(),
        outflowCents: BigInt(summaryRow?.outflowCents ?? "0").toString(),
        refundCents: BigInt(summaryRow?.refundCents ?? "0").toString(),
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
    const paymentExecutionIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "payment_execution")
          .map((fact) => text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const expenseExecutionIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "expense_claim_payment_execution")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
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
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "spot_procurement_payment_execution")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const tempAdvanceExecutionIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "temporary_contract_advance_execution")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const tempAdvanceRefundIds = [
      ...new Set(
        facts
          .filter((fact) => fact.sourceType === "temporary_contract_advance_refund")
          .map((fact) => text(fact.sourceBusinessId))
          .filter((id): id is string => Boolean(id))
      )
    ];
    const refundIds = [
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
    const actorUserIds = [
      ...new Set(
        facts
          .map((fact) => text(fact.recordedByUserId) ?? text(fact.confirmedByUserId))
          .filter((id): id is string => Boolean(id))
      )
    ];

    const prismaOptional = this.prisma as unknown as {
      expenseClaimPaymentExecution?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; expenseClaimId: true } }) => Promise<Array<{ id: string; expenseClaimId: string }>> };
      employeeProjectLoanEntry?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; sourceExpenseClaimId: true } }) => Promise<Array<{ id: string; sourceExpenseClaimId: string | null }>> };
      spotProcurementPaymentExecution?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; paymentId: true } }) => Promise<Array<{ id: string; paymentId: string }>> };
      temporaryContractAdvanceExecution?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; temporaryAdvanceId: true } }) => Promise<Array<{ id: string; temporaryAdvanceId: string }>> };
      temporaryContractAdvanceRefund?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; temporaryAdvanceId: true } }) => Promise<Array<{ id: string; temporaryAdvanceId: string }>> };
      paymentExecutionRefund?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; paymentRequestId: true; expenseClaimPaymentExecutionId: true; spotProcurementPaymentExecutionId: true } }) => Promise<Array<{ id: string; paymentRequestId: string | null; expenseClaimPaymentExecutionId: string | null; spotProcurementPaymentExecutionId: string | null }>> };
      fundExecutionCase?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; caseKey: true } }) => Promise<Array<{ id: string; caseKey: string }>> };
      clearingEventVersion?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; clearingCaseId: true } }) => Promise<Array<{ id: string; clearingCaseId: string }>> };
      projectFundDisputeEntry?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; disputeId: true } }) => Promise<Array<{ id: string; disputeId: string }>> };
      user?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>> };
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
    };

    const [
      paymentExecutions,
      paymentCorrections,
      expenseExecutions,
      employeeLoanEntries,
      spotExecutions,
      tempAdvanceExecutions,
      tempAdvanceRefunds,
      refunds,
      fundExecutionCases,
      clearingVersions,
      disputeEntries,
      users
    ] = await Promise.all([
      paymentExecutionIds.length && typeof this.prisma.paymentExecution?.findMany === "function"
        ? this.prisma.paymentExecution.findMany({
            where: { id: { in: paymentExecutionIds } },
            select: { id: true, paymentRequestId: true }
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
      refundIds.length && typeof prismaOptional.paymentExecutionRefund?.findMany === "function"
        ? prismaOptional.paymentExecutionRefund.findMany({
            where: { id: { in: refundIds } },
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
      actorUserIds.length && typeof prismaOptional.user?.findMany === "function"
        ? prismaOptional.user.findMany({
            where: { id: { in: actorUserIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const refundExtraExpenseExecIds = [
      ...new Set(
        refunds
          .map((r) => r.expenseClaimPaymentExecutionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0 && !expenseExecutionIds.includes(id))
      )
    ];
    const refundExtraSpotExecIds = [
      ...new Set(
        refunds
          .map((r) => r.spotProcurementPaymentExecutionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0 && !spotExecutionIds.includes(id))
      )
    ];
    const [extraExpenseExecs, extraSpotExecs] = await Promise.all([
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
        : Promise.resolve([])
    ]);

    const paymentRequestIdByExecutionId = new Map(
      paymentExecutions.map((execution) => [execution.id, execution.paymentRequestId])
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
    const refundById = new Map(refunds.map((item) => [item.id, item]));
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

    const balances = new Map<string, bigint>();
    const rows: FundFlowRow[] = [];
    const dateFromBound = filters.from ? this.dayStart(filters.from) : null;
    const dateToBound = filters.to ? this.dayEnd(filters.to) : null;
    const effectiveFacts = facts.map((fact) => {
      const execId =
        fact.sourceType === "payment_execution"
          ? text(fact.paymentExecutionId) ?? text(fact.sourceBusinessId)
          : null;
      const correction = execId ? latestCorrectionByExecutionId.get(execId) : undefined;
      const effectiveOccurredAt =
        correction &&
        correction.correctedPaidAt.getTime() !== correction.originalPaidAt.getTime()
          ? correction.correctedPaidAt
          : fact.occurredAt;
      return { fact, correction, effectiveOccurredAt };
    });
    const orderedFacts = effectiveFacts.sort(
      (left, right) =>
        left.effectiveOccurredAt.getTime() - right.effectiveOccurredAt.getTime() ||
        compareCodePoints(left.fact.id, right.fact.id)
    );
    for (const { fact, correction, effectiveOccurredAt } of orderedFacts) {
      const project = projectById.get(fact.projectId);
      const orderedImpacts = [...fact.impacts].sort((left, right) =>
        compareCodePoints(left.id, right.id)
      );
      for (const impact of orderedImpacts) {
        const kind = impact.subjectKind;
        const holderId = impact.subjectId;
        if (!kind || !holderId) continue;
        if (
          filters.companyEntityId &&
          !(
            kind === "participating_company" &&
            holderId === filters.companyEntityId
          )
        ) {
          continue;
        }
        const increase = impact.direction === "increase";
        const isCorrectedPaymentCashOutflow =
          Boolean(correction) &&
          fact.sourceType === "payment_execution" &&
          impact.direction === "decrease" &&
          (impact.impactKind === "company_project_funds_decrease" ||
            impact.impactKind === "construction_enterprise_funds_decrease" ||
            impact.impactKind === "public_cash_funds_decrease");
        const amount = isCorrectedPaymentCashOutflow
          ? correction!.correctedAmountCents
          : (impact.amountCents ?? 0n);
        if (amount === 0n) continue;
        const direction: "in" | "out" = increase ? "in" : "out";
        const type = classify(fact, direction);
        const holderKey = `${kind}\u0000${holderId}`;
        const balance =
          (balances.get(holderKey) ?? 0n) + (increase ? amount : -amount);
        balances.set(holderKey, balance);
        if (dateFromBound && effectiveOccurredAt < dateFromBound) continue;
        if (dateToBound && effectiveOccurredAt >= dateToBound) continue;
        if (filters.type && filters.type !== type) continue;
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
        const temporaryAdvanceId =
          (fact.sourceBusinessId ? tempAdvanceIdByExecId.get(fact.sourceBusinessId) : null) ??
          (fact.sourceBusinessId ? tempAdvanceIdByRefundId.get(fact.sourceBusinessId) : null) ??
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
        const targetPath = resolveFundFlowTargetPath({
          sourceType: fact.sourceType,
          projectId: fact.projectId,
          sourceBusinessId: fact.sourceBusinessId,
          sourceSnapshot: fact.sourceSnapshot,
          paymentRequestId,
          expenseClaimId,
          spotPaymentId,
          temporaryAdvanceId,
          fundExecutionCaseKey,
          clearingCaseId,
          disputeId
        });
        const resolvedHolderName = holderName(
          {
            affiliateNameSnapshot: fact.affiliateNameSnapshot,
            subjectSnapshot: fact.subjectSnapshot
          },
          kind,
          holderId
        );
        const counterpartyName = resolveCounterpartyName({
          affiliateNameSnapshot: fact.affiliateNameSnapshot,
          subjectSnapshot: fact.subjectSnapshot,
          sourceSnapshot: fact.sourceSnapshot,
          holderKind: kind,
          holderId,
          holderDisplayName: resolvedHolderName,
          direction
        });
        const actorId = text(fact.recordedByUserId) ?? text(fact.confirmedByUserId);
        const handlerName =
          (actorId ? userNameById.get(actorId) : undefined) ??
          text(record(fact.sourceSnapshot).handlerName) ??
          text(record(fact.sourceSnapshot).applicantName) ??
          null;
        const occurredAtIso = effectiveOccurredAt.toISOString();
        const createdAtIso = fact.createdAt ? fact.createdAt.toISOString() : occurredAtIso;
        rows.push({
          id: `${fact.id}:${impact.id}`,
          factId: fact.id,
          impactId: impact.id,
          projectId: fact.projectId,
          projectCode: project?.code ?? "",
          projectName: project?.name ?? "项目资料待核对",
          occurredAt: occurredAtIso,
          createdAt: createdAtIso,
          holderKind: kind,
          holderId,
          holderName: resolvedHolderName,
          counterpartyName,
          handlerName,
          direction,
          directionLabel: direction === "in" ? "流入" : "流出",
          type,
          typeLabel: TYPE_LABELS[type],
          amountCents: amount.toString(),
          balanceAfterCents: balance.toString(),
          sourceType: fact.sourceType,
          sourceTypeLabel: SOURCE_LABELS[fact.sourceType] ?? "其他资金事实",
          sourceBusinessCode: fact.sourceBusinessCode,
          paymentRequestId,
          targetPath,
          description: impact.description ?? null
        });
      }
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
    const inflow = matchedRows
      .filter((row) => row.direction === "in" && row.type !== "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    const outflow = matchedRows
      .filter((row) => row.direction === "out" && row.type !== "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    const refund = matchedRows
      .filter((row) => row.type === "refund")
      .reduce((sum, row) => sum + BigInt(row.amountCents), 0n);
    return {
      rows: matchedRows,
      summary: {
        inflowCents: inflow.toString(),
        outflowCents: outflow.toString(),
        refundCents: refund.toString(),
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
