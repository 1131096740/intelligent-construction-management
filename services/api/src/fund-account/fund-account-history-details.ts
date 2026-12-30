import {
  BANK_FEE_COST_ATTRIBUTION_LABEL,
  bankFeeCategoryLabel,
  bankFeeSourceBusinessTypeLabel,
  chinaDateOnly,
  resolveExpensePayeeName
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import type { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { nonOperatingIncomeCategoryLabel } from "./non-operating-income.dto";
import { companyPoolReceiptCategoryLabel } from "./company-pool-receipt.dto";

const Decimal = Prisma.Decimal.clone({ precision: 30 });

export type FundAccountLedgerDirection = "inflow" | "outflow" | "baseline" | "none";

export type FundAccountLedgerBusinessKind =
  | "opening"
  | "correction"
  | "upward_remittance_receipt"
  | "upward_remittance_correction"
  | "upward_remittance_reversal"
  | "owner_direct_receipt"
  | "owner_direct_correction"
  | "owner_direct_reversal"
  | "expense_reimbursement"
  | "expense_payment_reversal"
  | "incidental_expense"
  | "spot_procurement_payment"
  | "contract_payment"
  | "employee_loan_disbursement"
  | "employee_loan_repayment"
  | "employee_loan_repayment_reversal"
  | "cash_return_receipt"
  | "cash_return_reversal"
  | "transfer_in"
  | "transfer_out"
  | "advance_receipt"
  | "advance_reversal"
  | "principal_return"
  | "principal_return_reversal"
  | "non_operating_income"
  | "non_operating_income_reversal"
  | "company_pool_receipt"
  | "company_pool_receipt_reversal"
  | "payment_refund"
  | "payment_correction"
  | "offline_backfill_payment"
  | "offline_backfill_reversal"
  | "company_transfer_out"
  | "company_transfer_in"
  | "company_transfer_out_reversal"
  | "company_transfer_in_reversal"
  | "principal_repayment_backfill"
  | "principal_repayment_backfill_reversal"
  | "bank_fee"
  | "bank_fee_reversal"
  | "outbound_loan_disbursement"
  | "outbound_loan_disbursement_reversal"
  | "outbound_loan_repayment"
  | "outbound_loan_repayment_reversal"
  | "temporary_contract_advance_payment"
  | "temporary_contract_advance_refund";

export interface FundAccountLedgerSourceChange {
  sourceStatus: "pending" | "known";
  sourceName: string | null;
  projectStatus: "pending" | "project" | "company_daily";
  projectId: string | null;
  projectName: string;
  changeYuan: string;
  balanceAfterYuan: string | null;
}

export interface FundAccountLedgerApprovalEvidence {
  actorUserId: string;
  representedUserId: string | null;
  action: string;
  signed: boolean;
  signatureVersionId: string | null;
  signedAt: string;
  metadata: Record<string, unknown> | null;
}

export interface FundAccountLedgerEntry {
  id: string;
  entrySource:
    | "registration"
    | "contract_payment"
    | "operational_payment"
    | "employee_loan"
    | "offline_backfill"
    | "cash_return"
    | "advance_receipt"
    | "non_operating_income"
    | "company_pool_receipt"
    | "upward_remittance"
    | "owner_direct_receipt"
    | "principal_repayment_backfill"
    | "bank_fee"
    | "outbound_loan"
    | "outbound_loan_repayment"
    | "temporary_contract_advance";
  registrationId: string | null;
  executionId: string | null;
  scopeKey: string;
  accountName: string;
  accountKind: "company" | "public_cash";
  kind: string;
  businessKind: FundAccountLedgerBusinessKind;
  businessKindLabel: string;
  status: "confirmed" | "pending_review" | "returned" | "withdrawn" | "draft" | "abandoned" | "cancelled";
  statusLabel: string;
  affectsBalance: boolean;
  includedInOpening: boolean;
  direction: FundAccountLedgerDirection;
  changeYuan: string | null;
  originalAmountYuan: string | null;
  balanceAfterYuan: string | null;
  occurredDate: string;
  recordedAt: string;
  sequenceOrder: number;
  businessCode: string | null;
  projectId: string | null;
  projectName: string | null;
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
  evidenceReference: string | null;
  reconciliationNote: string | null;
  actorName: string;
  confirmedByName: string | null;
  confirmedAt: string | null;
  reviewNote: string | null;
  closeReason: string | null;
  closedByName: string | null;
  detailPath: string | null;
  detailActionLabel: string | null;
  sourceChanges: FundAccountLedgerSourceChange[];
  coveredPaymentCount: number;
  approvalEvidence: FundAccountLedgerApprovalEvidence[];
  canConfirm: boolean;
  canWithdraw: boolean;
  canEditDraft?: boolean;
  canResubmit?: boolean;
  canAbandon?: boolean;
  pendingConfiguration: boolean;
  paymentBatch?: {
    id: string;
    code: string;
    claimCount: number;
    totalAmountYuan: string;
  } | null;
  offlineBackfillBusinessType?: string | null;
}

type PersistedRegistration = Prisma.FundAccountBalanceRegistrationGetPayload<{ include: { sources: true } }>;
type PersistedAccount = {
  id: string;
  scopeKey: string;
  kind: string;
  companyEntityId: string | null;
  registrations: PersistedRegistration[];
};
type AccountScope = {
  scopeKey: string;
  name: string;
  companyEntityId: string | null;
  kind: "company" | "public_cash";
  active: boolean;
};

type ApprovalLogLike = {
  approvalInstanceId: string;
  actorUserId: string;
  representedUserId: string | null;
  action: string;
  signatureVersionIdSnapshot: string | null;
  signatureSha256Snapshot: string | null;
  signatureFileIdSnapshot: string | null;
  createdAt: Date;
  metadata: Prisma.JsonValue;
};

export interface BuildFundAccountHistoryDetailsInput {
  tx: Prisma.TransactionClient;
  persisted: PersistedAccount[];
  allAccountNames?: Array<{ id: string; scopeKey: string; kind: string }>;
  scopes: AccountScope[];
  companies: Array<{ id: string; name: string }>;
  availableByAccount: Map<string, Awaited<ReturnType<typeof availableRegisteredBalance>>>;
  approvalLogs: ApprovalLogLike[];
  actorName: (id: string | null) => string;
  validPending: Set<string>;
  reviewable: Set<string>;
  reviewerAvailable: boolean;
  roles: readonly string[];
  actorUserId: string;
}

export interface FundAccountHistoryDetailsResult {
  ledgerEntriesByScope: Map<string, FundAccountLedgerEntry[]>;
  heldTransferAmountByScope: Map<string, string>;
}

const STATUS_LABELS: Record<string, string> = {
  confirmed: "已生效",
  pending_review: "待财务主管复核",
  returned: "已退回待重登",
  withdrawn: "已撤回",
  draft: "草稿",
  abandoned: "已放弃",
  cancelled: "已取消"
};

const BUSINESS_KIND_LABELS: Record<FundAccountLedgerBusinessKind, string> = {
  opening: "期初余额登记",
  correction: "余额核对更正",
  upward_remittance_receipt: "对上合同工程款到账",
  upward_remittance_correction: "对上合同工程款更正",
  upward_remittance_reversal: "对上合同工程款冲减",
  owner_direct_receipt: "业主直接工程款到账",
  owner_direct_correction: "业主直接收款更正",
  owner_direct_reversal: "业主直接收款冲减",
  expense_reimbursement: "费用报销",
  expense_payment_reversal: "报销实付冲销回补",
  incidental_expense: "无合同直接付款",
  spot_procurement_payment: "零星材料付款",
  contract_payment: "合同付款",
  employee_loan_disbursement: "员工暂支放款",
  employee_loan_repayment: "暂支余款退回",
  employee_loan_repayment_reversal: "暂支退回冲销",
  cash_return_receipt: "项目现金回流",
  cash_return_reversal: "现金回流冲销",
  transfer_in: "资金转入",
  transfer_out: "资金转出",
  advance_receipt: "垫资/本金到账",
  advance_reversal: "垫资/借款冲销",
  principal_return: "本金归还",
  principal_return_reversal: "本金归还冲销回补",
  non_operating_income: "营业外收入",
  non_operating_income_reversal: "营业外收入冲销",
  company_pool_receipt: "统筹资金入账",
  company_pool_receipt_reversal: "统筹资金入账冲销",
  payment_refund: "付款退款回补",
  payment_correction: "付款更正变动",
  offline_backfill_payment: "线下已付补录",
  offline_backfill_reversal: "线下补录冲销",
  company_transfer_out: "公司互转转出",
  company_transfer_in: "公司互转转入",
  company_transfer_out_reversal: "公司互转转出冲销",
  company_transfer_in_reversal: "公司互转转入冲销",
  principal_repayment_backfill: "已归还本金补录",
  principal_repayment_backfill_reversal: "已归还本金补录冲销",
  bank_fee: "银行手续费",
  bank_fee_reversal: "银行手续费冲销",
  outbound_loan_disbursement: "对外出借放款",
  outbound_loan_disbursement_reversal: "对外出借冲销回补",
  outbound_loan_repayment: "对外出借收回本金",
  outbound_loan_repayment_reversal: "对外出借收回本金冲销",
  temporary_contract_advance_payment: "待补合同暂付款实付",
  temporary_contract_advance_refund: "待补合同暂付款退款"
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isUuidLike(value: string | null | undefined): boolean {
  if (!value) return false;
  return UUID_PATTERN.test(value.trim());
}

function centsToDecimal(cents: bigint): Prisma.Decimal {
  return new Decimal(cents.toString()).div(100);
}

function signedYuan(value: Prisma.Decimal): string {
  if (value.gt(0)) return `+${value.toFixed(4)}`;
  return value.toFixed(4);
}

function formatSignedYuanCompact(value: Prisma.Decimal): string {
  const abs = value.abs().toFixed(4);
  const [intPart, frac4] = abs.split(".");
  const frac = frac4.slice(2) !== "00" ? frac4 : frac4.slice(0, 2);
  const sign = value.gt(0) ? "+" : value.lt(0) ? "-" : "";
  return `${sign}${intPart}.${frac}`;
}

export function buildUpwardRemittanceReferenceSummary(
  contract: { contractReference: string; contractName: string } | undefined,
  settlement: { periodLabel: string } | undefined,
  invoice: { invoiceCode: string | null; invoiceNumber: string | null; externalIdentifier: string | null } | undefined
): string {
  const parts: string[] = [];
  if (contract) {
    const title = contract.contractName?.trim();
    const ref = contract.contractReference?.trim();
    if (ref && title && ref !== title) parts.push(`合同 ${ref}（${title}）`);
    else if (ref || title) parts.push(`合同 ${ref || title}`);
  }
  if (settlement?.periodLabel?.trim()) {
    parts.push(`结算 ${settlement.periodLabel.trim()}`);
  }
  if (invoice) {
    const invNo =
      invoice.invoiceNumber?.trim() ||
      invoice.invoiceCode?.trim() ||
      invoice.externalIdentifier?.trim();
    if (invNo) parts.push(`发票 ${invNo}`);
  }
  return parts.join(" · ");
}

function buildPrincipalRepaymentBackfillLedgerDisplay(params: {
  record:
    | {
        code: string;
        contributorNameSnapshot: string;
        thirdPartyPayeeEnabled: boolean;
        actualPayeeName: string | null;
        thirdPartyPayeeBasis: string | null;
        evidenceReference: string;
        note: string | null;
        reversalReason: string | null;
      }
    | undefined;
  accountName: string;
  fallbackReason: string;
  isReversal: boolean;
  isHistorical: boolean;
}): {
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
} {
  const { record, accountName, fallbackReason, isReversal, isHistorical } = params;
  const contributor = record?.contributorNameSnapshot?.trim() || "原出资方";
  const hasThirdParty = Boolean(record?.thirdPartyPayeeEnabled && record?.actualPayeeName?.trim());
  const actualPayee = hasThirdParty ? record!.actualPayeeName!.trim() : contributor;
  const thirdPartyBasis = hasThirdParty ? (record?.thirdPartyPayeeBasis?.trim() || null) : null;
  const payeeDisplay = hasThirdParty ? `${actualPayee}（原出资方指定代收）` : contributor;
  const thirdPartySegment = hasThirdParty
    ? ` · 实际收款方：${actualPayee}（原出资方指定代收）${thirdPartyBasis ? ` · 代收依据：${thirdPartyBasis}` : ""}`
    : "";
  const codeSegment = record?.code ? ` · ${record.code}` : "";
  const summaryPrefix = isHistorical
    ? "历史已归还本金（不动余额）"
    : isReversal
      ? "冲销作废 · 已归还本金补录"
      : "已归还本金补录";
  const reason = isReversal
    ? (record?.reversalReason?.trim() || fallbackReason)
    : ([
        record?.note?.trim(),
        thirdPartyBasis ? `代收依据：${thirdPartyBasis}` : null,
        record?.evidenceReference?.trim()
      ]
        .filter(Boolean)
        .join("；") || fallbackReason);

  return {
    summary: `${summaryPrefix} · 冲抵出资方：${contributor}${thirdPartySegment}${codeSegment}`,
    payerName: isReversal ? payeeDisplay : accountName,
    payeeName: isReversal ? accountName : payeeDisplay,
    reason
  };
}

function buildBankFeeLedgerDisplay(params: {
  record:
    | {
        id: string;
        code: string;
        entryMode: string;
        feeCategory: string;
        sourceBusinessType: string | null;
        sourceBusinessCodeSnapshot: string | null;
        evidenceReference: string;
        note: string | null;
        reversalReason: string | null;
      }
    | undefined;
  accountName: string;
  fallbackReason: string;
  isReversal: boolean;
  isHistorical: boolean;
}): {
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
} {
  const { record, accountName, fallbackReason, isReversal, isHistorical } = params;
  const codeSegment = record?.code ? ` · ${record.code}` : "";
  const categoryLabel = record ? bankFeeCategoryLabel(record.feeCategory) : "银行手续费";
  let detailTag = categoryLabel;
  if (record?.entryMode === "attached_to_payment") {
    const originTypeLabel = record.sourceBusinessType
      ? bankFeeSourceBusinessTypeLabel(record.sourceBusinessType)
      : "业务出款";
    const originCode = record.sourceBusinessCodeSnapshot?.trim() || "";
    detailTag = `随单·${originTypeLabel}${originCode ? ` ${originCode}` : ""}`;
  }
  const prefix = isHistorical
    ? "历史银行手续费（不动余额）"
    : isReversal
      ? "银行手续费冲销"
      : "银行手续费";
  const reason = isReversal
    ? (record?.reversalReason?.trim() || fallbackReason)
    : ([record?.note?.trim(), record?.evidenceReference?.trim()].filter(Boolean).join("；") || fallbackReason);

  return {
    summary: `${prefix}（${detailTag}）${codeSegment}`,
    payerName: isReversal ? "开户银行" : accountName,
    payeeName: isReversal ? accountName : "开户银行",
    reason
  };
}

function buildOutboundLoanRepaymentLedgerDisplay(params: {
  record:
    | {
        code: string;
        borrowerNameSnapshot: string;
        thirdPartyPayerEnabled: boolean;
        actualPayerName: string | null;
        thirdPartyPayerBasis: string | null;
        evidenceReference: string;
        note: string | null;
        reversalReason: string | null;
      }
    | undefined;
  accountName: string;
  fallbackReason: string;
  isReversal: boolean;
  isHistorical: boolean;
}): {
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
} {
  const { record, accountName, fallbackReason, isReversal, isHistorical } = params;
  const borrower = record?.borrowerNameSnapshot?.trim() || "借款人";
  const hasThirdParty = Boolean(record?.thirdPartyPayerEnabled && record?.actualPayerName?.trim());
  const actualPayer = hasThirdParty ? record!.actualPayerName!.trim() : borrower;
  const thirdPartyBasis = hasThirdParty ? (record?.thirdPartyPayerBasis?.trim() || null) : null;
  const payerDisplay = hasThirdParty ? `${actualPayer}（第三方代还）` : borrower;
  const thirdPartySegment = hasThirdParty
    ? ` · 实际付款方：${actualPayer}（第三方代还）${thirdPartyBasis ? ` · 代还依据：${thirdPartyBasis}` : ""}`
    : "";
  const codeSegment = record?.code ? ` · ${record.code}` : "";
  const summaryPrefix = isHistorical
    ? "历史收回出借本金（不动余额）"
    : isReversal
      ? "冲销作废 · 对外出借收回本金"
      : "对外出借收回本金";
  const reason = isReversal
    ? (record?.reversalReason?.trim() || fallbackReason)
    : ([
        record?.note?.trim(),
        thirdPartyBasis ? `代还依据：${thirdPartyBasis}` : null,
        record?.evidenceReference?.trim()
      ]
        .filter(Boolean)
        .join("；") || fallbackReason);

  return {
    summary: `${summaryPrefix} · 借款人：${borrower}${thirdPartySegment}${codeSegment}`,
    payerName: isReversal ? accountName : payerDisplay,
    payeeName: isReversal ? payerDisplay : accountName,
    reason
  };
}

function formatDateOnly(value: Date | string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  if (typeof value === "string") {
    return /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : chinaDateOnly(new Date(value));
  }
  return chinaDateOnly(value);
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function uniq(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

async function safeFindMany<T>(
  delegate: { findMany?: (args: Record<string, unknown>) => Promise<T[]> } | undefined,
  args: Record<string, unknown>
): Promise<T[]> {
  if (!delegate?.findMany) return [];
  return delegate.findMany(args);
}

function isPgPermissionDeniedError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object") {
    const candidate = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
    if (candidate.code === "42501" || candidate.meta?.code === "42501") return true;
    const message = typeof candidate.message === "string" ? candidate.message : String(error);
    return message.includes("42501") || /permission denied/iu.test(message);
  }
  const message = String(error);
  return message.includes("42501") || /permission denied/iu.test(message);
}

async function safeFindSignedContractSettlements(
  tx: Prisma.TransactionClient,
  ids: string[]
): Promise<Array<{ id: string; number: string | null }>> {
  if (!ids.length) return [];
  const delegate = (
    tx as unknown as {
      signedContractSettlement?: {
        findMany?: (args: Record<string, unknown>) => Promise<Array<{ id: string; number: string | null }>>;
      };
    }
  ).signedContractSettlement;
  if (typeof delegate?.findMany !== "function") return [];

  const executeRawUnsafe = (
    tx as unknown as { $executeRawUnsafe?: (query: string) => Promise<unknown> }
  ).$executeRawUnsafe;
  const savepointName = "sp_fund_ledger_signed_settlement_fallback";
  let savepointActive = false;
  if (typeof executeRawUnsafe === "function") {
    try {
      await executeRawUnsafe.call(tx, `SAVEPOINT ${savepointName}`);
      savepointActive = true;
    } catch {
      savepointActive = false;
    }
  }
  try {
    const rows = await delegate.findMany({
      where: { id: { in: ids } },
      select: { id: true, number: true }
    });
    if (savepointActive) {
      await executeRawUnsafe!.call(tx, `RELEASE SAVEPOINT ${savepointName}`);
    }
    return rows;
  } catch (error) {
    if (savepointActive) {
      await executeRawUnsafe!.call(tx, `ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => undefined);
      await executeRawUnsafe!.call(tx, `RELEASE SAVEPOINT ${savepointName}`).catch(() => undefined);
    }
    if (isPgPermissionDeniedError(error)) {
      return [];
    }
    throw error;
  }
}

function formatPayerWithDebtor(
  accountName: string,
  actualPayerCompanyId: string | null,
  originalDebtorCompanyId: string | null,
  companyNameById: Map<string, string>
): string {
  if (!originalDebtorCompanyId) return accountName;
  if (actualPayerCompanyId && actualPayerCompanyId === originalDebtorCompanyId) return accountName;
  const debtorName = companyNameById.get(originalDebtorCompanyId);
  if (!debtorName || debtorName === accountName) return accountName;
  return `${accountName}（原承担：${debtorName}）`;
}

function cleanEvidenceReference(raw: string | null | undefined, fallbackCode: string | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return fallbackCode;
  if (isUuidLike(trimmed)) return fallbackCode;
  if (/^(payment_refund|payment_correction):[0-9a-f-]{36}$/iu.test(trimmed)) return fallbackCode;
  return trimmed;
}

function resolveProjectLabel(
  projectStatus: string,
  projectId: string | null,
  projectNameById: Map<string, string>
): string {
  if (projectStatus === "project") {
    return (projectId ? projectNameById.get(projectId) : null) ?? "原登记项目";
  }
  if (projectStatus === "company_daily") return "公司日常";
  return "项目归属待核对";
}

function computeRegistrationSourceChanges(
  row: PersistedRegistration,
  previousConfirmed: PersistedRegistration | null,
  projectNameById: Map<string, string>
): FundAccountLedgerSourceChange[] {
  if (row.kind === "opening" || row.kind === "correction" || !previousConfirmed) {
    return row.sources.map(source => ({
      sourceStatus: source.sourceStatus === "known" ? "known" : "pending",
      sourceName: source.sourceName,
      projectStatus: source.projectStatus === "project" ? "project" : source.projectStatus === "company_daily" ? "company_daily" : "pending",
      projectId: source.projectId,
      projectName: resolveProjectLabel(source.projectStatus, source.projectId, projectNameById),
      changeYuan: new Decimal(source.amountYuan.toFixed(4)).toFixed(4),
      balanceAfterYuan: new Decimal(source.amountYuan.toFixed(4)).toFixed(4)
    }));
  }
  const prevById = new Map(previousConfirmed.sources.map(source => [source.id, source]));
  const matchedPrevIds = new Set<string>();
  const changes: FundAccountLedgerSourceChange[] = [];

  for (const source of row.sources) {
    const currentAmount = new Decimal(source.amountYuan.toFixed(4));
    if (source.previousSourceBatchId && prevById.has(source.previousSourceBatchId)) {
      const prev = prevById.get(source.previousSourceBatchId)!;
      matchedPrevIds.add(prev.id);
      const delta = currentAmount.minus(new Decimal(prev.amountYuan.toFixed(4)));
      if (!delta.isZero()) {
        changes.push({
          sourceStatus: source.sourceStatus === "known" ? "known" : "pending",
          sourceName: source.sourceName,
          projectStatus: source.projectStatus === "project" ? "project" : source.projectStatus === "company_daily" ? "company_daily" : "pending",
          projectId: source.projectId,
          projectName: resolveProjectLabel(source.projectStatus, source.projectId, projectNameById),
          changeYuan: signedYuan(delta),
          balanceAfterYuan: currentAmount.toFixed(4)
        });
      }
    } else if (!currentAmount.isZero()) {
      changes.push({
        sourceStatus: source.sourceStatus === "known" ? "known" : "pending",
        sourceName: source.sourceName,
        projectStatus: source.projectStatus === "project" ? "project" : source.projectStatus === "company_daily" ? "company_daily" : "pending",
        projectId: source.projectId,
        projectName: resolveProjectLabel(source.projectStatus, source.projectId, projectNameById),
        changeYuan: signedYuan(currentAmount),
        balanceAfterYuan: currentAmount.toFixed(4)
      });
    }
  }

  for (const prev of previousConfirmed.sources) {
    if (matchedPrevIds.has(prev.id)) continue;
    const prevAmount = new Decimal(prev.amountYuan.toFixed(4));
    if (!prevAmount.isZero()) {
      changes.push({
        sourceStatus: prev.sourceStatus === "known" ? "known" : "pending",
        sourceName: prev.sourceName,
        projectStatus: prev.projectStatus === "project" ? "project" : prev.projectStatus === "company_daily" ? "company_daily" : "pending",
        projectId: prev.projectId,
        projectName: resolveProjectLabel(prev.projectStatus, prev.projectId, projectNameById),
        changeYuan: signedYuan(prevAmount.neg()),
        balanceAfterYuan: "0.0000"
      });
    }
  }

  return changes;
}

export async function buildFundAccountHistoryDetails(
  input: BuildFundAccountHistoryDetailsInput
): Promise<FundAccountHistoryDetailsResult> {
  const {
    tx, persisted, allAccountNames, scopes, companies, availableByAccount,
    approvalLogs, actorName, validPending, reviewable, reviewerAvailable, roles, actorUserId
  } = input;

  const accountIds = persisted.map(account => account.id);
  const scopeByKey = new Map(scopes.map(scope => [scope.scopeKey, scope]));
  const companyNameById = new Map(companies.map(company => [company.id, company.name]));
  const resolveAccountName = (account: { scopeKey: string; kind: string }) => {
    const scopeName = scopeByKey.get(account.scopeKey)?.name;
    if (scopeName) return scopeName;
    if (account.kind === "public_cash" || account.scopeKey === "public_cash") return "公共现金";
    if (account.scopeKey.startsWith("company:")) {
      const companyId = account.scopeKey.slice("company:".length);
      const companyName = companyNameById.get(companyId);
      if (companyName) return companyName;
    }
    return "资金账户";
  };
  const accountNameById = new Map(
    (allAccountNames ?? persisted).map(account => [account.id, resolveAccountName(account)])
  );

  const allRegs = persisted.flatMap(account => account.registrations);
  const sourceBatchById = new Map(allRegs.flatMap(reg => reg.sources.map(source => [source.id, source])));

  const operationalRegIds = allRegs.filter(reg => reg.kind === "operational_payment").map(reg => reg.id);
  const expensePaymentReversalRegIds = allRegs.filter(reg => reg.kind === "expense_payment_reversal").map(reg => reg.id);
  const employeeLoanRegIds = allRegs
    .filter(reg => ["employee_loan_disbursement", "employee_loan_repayment", "employee_loan_repayment_reversal"].includes(reg.kind))
    .map(reg => reg.id);
  const transferIds = uniq(allRegs.map(reg => reg.transferId));
  const principalReturnRegIds = allRegs.filter(reg => reg.kind === "principal_return").map(reg => reg.id);
  const principalReturnReversalRegIds = allRegs.filter(reg => reg.kind === "principal_return_reversal").map(reg => reg.id);
  const refundRegIds = allRegs.filter(reg => reg.kind === "payment_refund").map(reg => reg.id);
  const paymentCorrectionRegIds = allRegs.filter(reg => reg.kind === "payment_correction").map(reg => reg.id);
  const companyTransferRegIds = allRegs
    .filter(reg => [
      "company_transfer_out",
      "company_transfer_in",
      "company_transfer_out_reversal",
      "company_transfer_in_reversal"
    ].includes(reg.kind))
    .map(reg => reg.id);
  const upwardRemittanceRegIds = allRegs
    .filter(reg => [
      "upward_remittance_receipt",
      "upward_remittance_correction",
      "upward_remittance_reversal",
      "owner_direct_receipt",
      "owner_direct_correction",
      "owner_direct_reversal"
    ].includes(reg.kind))
    .map(reg => reg.id);
  const tempAdvancePaymentRegIds = allRegs
    .filter(reg => reg.kind === "temporary_contract_advance_payment")
    .map(reg => reg.id);
  const tempAdvanceRefundRegIds = allRegs
    .filter(reg => reg.kind === "temporary_contract_advance_refund")
    .map(reg => reg.id);
  const accountCompanyIds = uniq(persisted.map(account => account.companyEntityId));

  const [
    operationalPayments,
    contractFundings,
    loanEntries,
    loanRepayments,
    cashReturns,
    transfers,
    advanceReceipts,
    principalReturnPayments,
    refunds,
    paymentCorrections,
    offlineBackfills,
    nonOperatingIncomes,
    companyPoolReceipts,
    companyTransferExecutions,
    upwardRemittances,
    principalRepaymentBackfills,
    bankFees,
    outboundLoanDisbursements,
    outboundLoanBackfills,
    outboundLoanRepayments,
    tempAdvanceExecutions,
    tempAdvanceRefunds
  ] = await Promise.all([
    accountIds.length || operationalRegIds.length
      ? safeFindMany<{
        id: string; accountId: string; registrationId: string | null; openingTreatment: string;
        openingReason: string | null; openingEvidence: string | null;
        expenseExecutionId: string | null; spotExecutionId: string | null;
        projectId: string | null; originalDebtorCompanyId: string | null; actualPayerCompanyId: string | null;
        actualPayerName: string; actorUserId: string; amountCents: bigint; paidAt: Date; createdAt: Date;
      }>(tx.registeredOperationalPayment as never, {
        where: accountIds.length
          ? {
              OR: [
                ...(operationalRegIds.length ? [{ registrationId: { in: operationalRegIds } }] : []),
                { accountId: { in: accountIds }, openingTreatment: "included_in_opening" }
              ]
            }
          : { registrationId: { in: operationalRegIds } },
        select: {
          id: true, accountId: true, registrationId: true, openingTreatment: true,
          openingReason: true, openingEvidence: true,
          expenseExecutionId: true, spotExecutionId: true,
          projectId: true, originalDebtorCompanyId: true, actualPayerCompanyId: true,
          actualPayerName: true, actorUserId: true, amountCents: true, paidAt: true, createdAt: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        executionId: string; accountId: string; balanceRegistrationId: string;
        actualPayerKind: string; actualPayerId: string;
        openingTreatment: string; openingReason: string; openingEvidence: string;
      }>(tx.registeredPaymentFunding as never, {
        where: { accountId: { in: accountIds } },
        select: {
          executionId: true, accountId: true, balanceRegistrationId: true,
          actualPayerKind: true, actualPayerId: true,
          openingTreatment: true, openingReason: true, openingEvidence: true
        }
      })
      : Promise.resolve([]),
    accountIds.length || employeeLoanRegIds.length
      ? safeFindMany<{
        id: string; loanAccountId: string; entryType: string; amountCents: bigint;
        sourceExpenseClaimId: string | null; sourceRepaymentId: string | null;
        fundAccountId: string | null; fundRegistrationId: string | null;
        openingTreatment: string; openingReason: string | null; openingEvidence: string | null;
        occurredAt: Date; createdAt: Date; createdByUserId: string; note: string | null;
      }>(tx.employeeProjectLoanEntry as never, {
        where: accountIds.length
          ? {
              OR: [
                ...(employeeLoanRegIds.length ? [{ fundRegistrationId: { in: employeeLoanRegIds } }] : []),
                { fundAccountId: { in: accountIds }, openingTreatment: "included_in_opening", entryType: "disbursement" }
              ]
            }
          : { fundRegistrationId: { in: employeeLoanRegIds } },
        select: {
          id: true, loanAccountId: true, entryType: true, amountCents: true,
          sourceExpenseClaimId: true, sourceRepaymentId: true,
          fundAccountId: true, fundRegistrationId: true,
          openingTreatment: true, openingReason: true, openingEvidence: true,
          occurredAt: true, createdAt: true, createdByUserId: true, note: true
        }
      })
      : Promise.resolve([]),
    employeeLoanRegIds.length
      ? safeFindMany<{
        id: string; loanAccountId: string; amountCents: bigint; repaidAt: Date;
        confirmationNote: string | null; reversedAt: Date | null; reversalReason: string | null;
        fundRegistrationId: string | null; reversalFundRegistrationId: string | null;
      }>(tx.employeeLoanRepayment as never, {
        where: {
          OR: [
            { fundRegistrationId: { in: employeeLoanRegIds } },
            { reversalFundRegistrationId: { in: employeeLoanRegIds } }
          ]
        },
        select: {
          id: true, loanAccountId: true, amountCents: true, repaidAt: true,
          confirmationNote: true, reversedAt: true, reversalReason: true,
          fundRegistrationId: true, reversalFundRegistrationId: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; accountId: string; openingTreatment: string; status: string;
        attributionScope?: string; projectId: string | null; registrationId: string | null; reversalRegistrationId: string | null;
        sourceKind: string; linkedCompanyNameSnapshot: string | null; contractCodeSnapshot: string | null;
        contractNameSnapshot: string | null; counterpartyName: string | null;
        netCashReceivedCents: bigint; receivedOn: string; evidenceReference: string; note: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedAt: Date | null; reversalReason: string | null;
      }>(tx.projectCashReturnRegistration as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, accountId: true, openingTreatment: true, status: true,
          attributionScope: true, projectId: true, registrationId: true, reversalRegistrationId: true,
          sourceKind: true, linkedCompanyNameSnapshot: true, contractCodeSnapshot: true,
          contractNameSnapshot: true, counterpartyName: true,
          netCashReceivedCents: true, receivedOn: true, evidenceReference: true, note: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    transferIds.length
      ? safeFindMany<{
        id: string; sourceAccountId: string; destinationAccountId: string;
        amountYuan: Prisma.Decimal; transferredOn: string; evidenceReference: string;
      }>(tx.registeredFundTransfer as never, {
        where: { id: { in: transferIds } },
        select: {
          id: true, sourceAccountId: true, destinationAccountId: true,
          amountYuan: true, transferredOn: true, evidenceReference: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; accountId: string; openingTreatment: string; status: string;
        registrationId: string | null; reversalRegistrationId: string | null;
        contributorKind: string; contributorNameSnapshot: string | null;
        projectId: string | null; amountYuan: Prisma.Decimal;
        historicalRepaymentStatus: string; historicalRepaidYuan: Prisma.Decimal;
        receivedOn: string; evidenceReference: string; note: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedAt: Date | null; reversalReason: string | null;
      }>(tx.registeredFundAdvanceReceipt as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, accountId: true, openingTreatment: true, status: true,
          registrationId: true, reversalRegistrationId: true,
          contributorKind: true, contributorNameSnapshot: true,
          projectId: true, amountYuan: true,
          historicalRepaymentStatus: true, historicalRepaidYuan: true,
          receivedOn: true, evidenceReference: true, note: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    principalReturnRegIds.length || principalReturnReversalRegIds.length
      ? safeFindMany<{
        id: string; applicationId: string; registrationId: string; reversalRegistrationId?: string | null;
        reversalReason?: string | null; reversedAt?: Date | null;
        amountYuan: Prisma.Decimal;
        paidOn: string; evidenceReference: string; paidByUserId: string;
      }>(tx.registeredPrincipalReturnPayment as never, {
        where: {
          OR: [
            ...(principalReturnRegIds.length ? [{ registrationId: { in: principalReturnRegIds } }] : []),
            ...(principalReturnReversalRegIds.length ? [{ reversalRegistrationId: { in: principalReturnReversalRegIds } }] : [])
          ]
        },
        select: {
          id: true, applicationId: true, registrationId: true, reversalRegistrationId: true,
          reversalReason: true, reversedAt: true, amountYuan: true,
          paidOn: true, evidenceReference: true, paidByUserId: true
        }
      })
      : Promise.resolve([]),
    refundRegIds.length
      ? safeFindMany<{
        id: string; fundRegistrationId: string | null; executionType: string;
        paymentExecutionId: string | null; spotProcurementPaymentExecutionId: string | null;
        expenseClaimPaymentExecutionId: string | null; paymentRequestId: string | null;
        projectId: string | null; amountCents: bigint; receivedAt: Date;
        reason: string; evidenceReference: string | null;
      }>(tx.paymentExecutionRefund as never, {
        where: { fundRegistrationId: { in: refundRegIds } },
        select: {
          id: true, fundRegistrationId: true, executionType: true,
          paymentExecutionId: true, spotProcurementPaymentExecutionId: true,
          expenseClaimPaymentExecutionId: true, paymentRequestId: true,
          projectId: true, amountCents: true, receivedAt: true,
          reason: true, evidenceReference: true
        }
      })
      : Promise.resolve([]),
    paymentCorrectionRegIds.length
      ? safeFindMany<{
        id: string; fundRegistrationId: string | null; paymentExecutionId: string; paymentRequestId: string;
        projectId: string; correctionReason: string; amountDeltaCents: bigint; correctedPaidAt: Date;
      }>(tx.paymentExecutionCorrection as never, {
        where: { fundRegistrationId: { in: paymentCorrectionRegIds } },
        select: {
          id: true, fundRegistrationId: true, paymentExecutionId: true, paymentRequestId: true,
          projectId: true, correctionReason: true, amountDeltaCents: true, correctedPaidAt: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; accountId: string; businessType: string; openingTreatment: string; status: string;
        paidAmountCents: bigint; projectId: string | null; projectNameSnapshot: string | null;
        payeeName: string; loanBorrowerUserId?: string | null; loanBorrowerNameSnapshot?: string | null;
        paidOn: string; summary: string; reason: string; offlineDocumentNo: string | null;
        paymentRegistrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedAt: Date | null; reversalReason: string | null;
      }>(tx.offlinePaidBackfillRecord as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, accountId: true, businessType: true, openingTreatment: true, status: true,
          paidAmountCents: true, projectId: true, projectNameSnapshot: true,
          payeeName: true, loanBorrowerUserId: true, loanBorrowerNameSnapshot: true,
          paidOn: true, summary: true, reason: true, offlineDocumentNo: true,
          paymentRegistrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; accountId: string; openingTreatment: string; status: string;
        projectId: string | null; projectNameSnapshot: string | null;
        incomeCategory: string; payerName: string; amountCents: bigint;
        receivedOn: string; evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { nonOperatingIncomeRegistration?: unknown }).nonOperatingIncomeRegistration as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, accountId: true, openingTreatment: true, status: true,
          projectId: true, projectNameSnapshot: true,
          incomeCategory: true, payerName: true, amountCents: true,
          receivedOn: true, evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; accountId: string; openingTreatment: string; status: string;
        receiptCategory: string; sourceLabel: string; payerName: string; amountCents: bigint;
        receivedOn: string; evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { companyPoolReceipt?: unknown }).companyPoolReceipt as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, accountId: true, openingTreatment: true, status: true,
          receiptCategory: true, sourceLabel: true, payerName: true, amountCents: true,
          receivedOn: true, evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    companyTransferRegIds.length
      ? safeFindMany<{
        id: string; transferId: string; sourceAccountId: string; destinationAccountId: string;
        sourceRegistrationId: string; destinationRegistrationId: string;
        sourceReversalRegistrationId: string | null; destinationReversalRegistrationId: string | null;
        amountCents: bigint; paidOn: string; status: string;
        executedByUserId: string; executedAsDirectorProxy: boolean; directorProxyReason: string | null;
        reversedAt: Date | null; reversedByUserId: string | null; reversalReason: string | null;
      }>((tx as unknown as { registeredCompanyTransferExecution?: unknown }).registeredCompanyTransferExecution as never, {
        where: {
          OR: [
            { sourceRegistrationId: { in: companyTransferRegIds } },
            { destinationRegistrationId: { in: companyTransferRegIds } },
            { sourceReversalRegistrationId: { in: companyTransferRegIds } },
            { destinationReversalRegistrationId: { in: companyTransferRegIds } }
          ]
        },
        select: {
          id: true, transferId: true, sourceAccountId: true, destinationAccountId: true,
          sourceRegistrationId: true, destinationRegistrationId: true,
          sourceReversalRegistrationId: true, destinationReversalRegistrationId: true,
          amountCents: true, paidOn: true, status: true,
          executedByUserId: true, executedAsDirectorProxy: true, directorProxyReason: true,
          reversedAt: true, reversedByUserId: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length || upwardRemittanceRegIds.length
      ? safeFindMany<{
        id: string; projectId: string; factType: string; entryKind: string; adjustsFactId: string | null;
        effectDirection: string; occurredAt: Date; amountCents: bigint; counterpartyName: string;
        companyEntityId: string | null; affiliateCompanyContractId: string | null;
        affiliateSettlementFactId: string | null; invoiceRecordId: string | null;
        affiliateNameSnapshot: string; description: string | null; evidenceReference: string | null;
        fundOpeningTreatment: string | null; fundAnchorAsOfDate: string | null;
        fundAccountId: string | null; fundRegistrationId: string | null; fundBalanceSkippedReason: string | null;
        status: string; recordedByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
      }>((tx as unknown as { projectUpstreamFundFact?: unknown }).projectUpstreamFundFact as never, {
        where: accountIds.length
          ? {
              factType: { in: ["affiliate_remittance_to_company", "owner_payment_to_company"] },
              OR: [
                ...(upwardRemittanceRegIds.length ? [{ fundRegistrationId: { in: upwardRemittanceRegIds } }] : []),
                { fundAccountId: { in: accountIds }, fundOpeningTreatment: "included_in_opening", status: "confirmed" },
                ...(accountCompanyIds.length
                  ? [{ fundAccountId: null, companyEntityId: { in: accountCompanyIds }, fundOpeningTreatment: "included_in_opening", status: "confirmed" }]
                  : [])
              ]
            }
          : { factType: { in: ["affiliate_remittance_to_company", "owner_payment_to_company"] }, fundRegistrationId: { in: upwardRemittanceRegIds } },
        select: {
          id: true, projectId: true, factType: true, entryKind: true, adjustsFactId: true,
          effectDirection: true, occurredAt: true, amountCents: true, counterpartyName: true,
          companyEntityId: true, affiliateCompanyContractId: true,
          affiliateSettlementFactId: true, invoiceRecordId: true,
          affiliateNameSnapshot: true, description: true, evidenceReference: true,
          fundOpeningTreatment: true, fundAnchorAsOfDate: true,
          fundAccountId: true, fundRegistrationId: true, fundBalanceSkippedReason: true,
          status: true, recordedByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; status: string; contributorKey: string; contributorKind: string;
        contributorId: string | null; contributorNameSnapshot: string; amountYuan: Prisma.Decimal;
        paidOn: string; paymentChannel: string; openingTreatment: string; anchorAsOfDate: string | null;
        accountId: string | null; companyEntityId: string | null;
        thirdPartyPayeeEnabled: boolean; actualPayeeName: string | null; thirdPartyPayeeBasis: string | null;
        evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedByUserId: string | null; reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { principalRepaymentBackfillRecord?: unknown }).principalRepaymentBackfillRecord as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, status: true, contributorKey: true, contributorKind: true,
          contributorId: true, contributorNameSnapshot: true, amountYuan: true,
          paidOn: true, paymentChannel: true, openingTreatment: true, anchorAsOfDate: true,
          accountId: true, companyEntityId: true,
          thirdPartyPayeeEnabled: true, actualPayeeName: true, thirdPartyPayeeBasis: true,
          evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedByUserId: true, reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; status: string; entryMode: string; feeCategory: string;
        accountId: string; openingTreatment: string; amountCents: bigint; occurredOn: string;
        sourceBusinessType: string | null; sourceBusinessId: string | null;
        sourceBusinessCodeSnapshot: string | null; evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedByUserId: string | null; reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { bankFeeRegistration?: unknown }).bankFeeRegistration as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, status: true, entryMode: true, feeCategory: true,
          accountId: true, openingTreatment: true, amountCents: true, occurredOn: true,
          sourceBusinessType: true, sourceBusinessId: true,
          sourceBusinessCodeSnapshot: true, evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedByUserId: true, reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; outboundLoanId: string; status: string;
        fundingChannel: string; openingTreatment: string; accountId: string;
        amountYuan: Prisma.Decimal; paidOn: string; paymentMethod: string;
        directorProxyReason: string | null; evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        executedByUserId: string; executedAt: Date; createdAt: Date;
        reversedByUserId: string | null; reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { outboundLoanDisbursement?: unknown }).outboundLoanDisbursement as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, outboundLoanId: true, status: true,
          fundingChannel: true, openingTreatment: true, accountId: true,
          amountYuan: true, paidOn: true, paymentMethod: true,
          directorProxyReason: true, evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          executedByUserId: true, executedAt: true, createdAt: true,
          reversedByUserId: true, reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; entryMode: string; status: string;
        borrowerKind: string; borrowerNameSnapshot: string;
        projectId: string | null; projectNameSnapshot: string | null;
        amountYuan: Prisma.Decimal; disbursedOn: string | null;
        fundingChannel: string | null; openingTreatment: string | null;
        accountId: string | null; externalChannelLabel: string | null;
        reason: string; interestNote: string | null; note: string | null;
        evidenceReference: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedByUserId: string | null; reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { outboundLoan?: unknown }).outboundLoan as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, entryMode: true, status: true,
          borrowerKind: true, borrowerNameSnapshot: true,
          projectId: true, projectNameSnapshot: true,
          amountYuan: true, disbursedOn: true,
          fundingChannel: true, openingTreatment: true,
          accountId: true, externalChannelLabel: true,
          reason: true, interestNote: true, note: true,
          evidenceReference: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedByUserId: true, reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length
      ? safeFindMany<{
        id: string; code: string; status: string;
        borrowerKind: string; borrowerNameSnapshot: string;
        projectId: string | null; projectNameSnapshot: string | null;
        amountYuan: Prisma.Decimal; receivedOn: string;
        receiptChannel: string; openingTreatment: string;
        accountId: string | null; externalChannelLabel: string | null;
        thirdPartyPayerEnabled: boolean; actualPayerName: string | null; thirdPartyPayerBasis: string | null;
        evidenceReference: string; note: string | null;
        registrationId: string | null; reversalRegistrationId: string | null;
        createdByUserId: string; confirmedByUserId: string | null; confirmedAt: Date | null; createdAt: Date;
        reversedByUserId: string | null; reversedAt: Date | null; reversalReason: string | null;
      }>((tx as unknown as { outboundLoanRepayment?: unknown }).outboundLoanRepayment as never, {
        where: { accountId: { in: accountIds } },
        select: {
          id: true, code: true, status: true,
          borrowerKind: true, borrowerNameSnapshot: true,
          projectId: true, projectNameSnapshot: true,
          amountYuan: true, receivedOn: true,
          receiptChannel: true, openingTreatment: true,
          accountId: true, externalChannelLabel: true,
          thirdPartyPayerEnabled: true, actualPayerName: true, thirdPartyPayerBasis: true,
          evidenceReference: true, note: true,
          registrationId: true, reversalRegistrationId: true,
          createdByUserId: true, confirmedByUserId: true, confirmedAt: true, createdAt: true,
          reversedByUserId: true, reversedAt: true, reversalReason: true
        }
      })
      : Promise.resolve([]),
    accountIds.length || tempAdvancePaymentRegIds.length
      ? safeFindMany<{
        id: string; temporaryAdvanceId: string; amountCents: bigint; paidAt: Date;
        executedByUserId: string; accountId: string | null; fundRegistrationId: string | null;
        openingTreatment: string | null; note: string | null; createdAt: Date;
      }>((tx as unknown as { temporaryContractAdvanceExecution?: unknown }).temporaryContractAdvanceExecution as never, {
        where: accountIds.length
          ? {
              OR: [
                ...(tempAdvancePaymentRegIds.length ? [{ fundRegistrationId: { in: tempAdvancePaymentRegIds } }] : []),
                { accountId: { in: accountIds }, openingTreatment: "included_in_opening" }
              ]
            }
          : { fundRegistrationId: { in: tempAdvancePaymentRegIds } },
        select: {
          id: true, temporaryAdvanceId: true, amountCents: true, paidAt: true,
          executedByUserId: true, accountId: true, fundRegistrationId: true,
          openingTreatment: true, note: true, createdAt: true
        }
      })
      : Promise.resolve([]),
    tempAdvanceRefundRegIds.length
      ? safeFindMany<{
        id: string; temporaryAdvanceId: string; executionId: string; amountCents: bigint;
        receivedAt: Date; reason: string; recordedByUserId: string;
        accountId: string | null; fundRegistrationId: string | null; createdAt: Date;
      }>((tx as unknown as { temporaryContractAdvanceRefund?: unknown }).temporaryContractAdvanceRefund as never, {
        where: { fundRegistrationId: { in: tempAdvanceRefundRegIds } },
        select: {
          id: true, temporaryAdvanceId: true, executionId: true, amountCents: true,
          receivedAt: true, reason: true, recordedByUserId: true,
          accountId: true, fundRegistrationId: true, createdAt: true
        }
      })
      : Promise.resolve([])
  ]);

  // Second-level batched lookups for business headers, counterparties, projects & users
  const expenseExecutionIds = uniq([
    ...operationalPayments.map(row => row.expenseExecutionId),
    ...refunds.map(row => row.expenseClaimPaymentExecutionId)
  ]);
  const spotExecutionIds = uniq([
    ...operationalPayments.map(row => row.spotExecutionId),
    ...refunds.map(row => row.spotProcurementPaymentExecutionId)
  ]);
  const contractExecutionIds = uniq([
    ...contractFundings.map(row => row.executionId),
    ...refunds.map(row => row.paymentExecutionId),
    ...bankFees
      .filter(row => row.sourceBusinessType === "contract_payment_execution")
      .map(row => row.sourceBusinessId)
  ]);
  const loanAccountIds = uniq([
    ...loanEntries.map(row => row.loanAccountId),
    ...loanRepayments.map(row => row.loanAccountId)
  ]);
  const advanceReceiptIds = advanceReceipts.map(row => row.id);
  const principalReturnAppIds = uniq(principalReturnPayments.map(row => row.applicationId));
  const companyTransferIds = uniq(companyTransferExecutions.map(row => row.transferId));
  const outboundLoanParentIds = uniq(outboundLoanDisbursements.map(row => row.outboundLoanId));
  const tempAdvanceParentIds = uniq([
    ...tempAdvanceExecutions.map(row => row.temporaryAdvanceId),
    ...tempAdvanceRefunds.map(row => row.temporaryAdvanceId)
  ]);

  const [
    expenseExecutions,
    spotExecutions,
    contractExecutions,
    contractAllocations,
    contractOutboundLoanOffsets,
    loanAccounts,
    companyOwnedReceipts,
    principalReturnApps,
    companyTransfers,
    outboundLoanParents,
    tempAdvanceParents
  ] = await Promise.all([
    expenseExecutionIds.length || expensePaymentReversalRegIds.length
      ? safeFindMany<{
        id: string; expenseClaimId: string; paymentBatchId: string | null; amountCents: bigint; paidAt: Date; note: string | null; recordedByUserId: string;
        status?: string | null; reversalRegistrationId?: string | null; reversalReason?: string | null; reversedAt?: Date | null;
      }>(tx.expenseClaimPaymentExecution as never, {
        where: {
          OR: [
            ...(expenseExecutionIds.length ? [{ id: { in: expenseExecutionIds } }] : []),
            ...(expensePaymentReversalRegIds.length ? [{ reversalRegistrationId: { in: expensePaymentReversalRegIds } }] : [])
          ]
        },
        select: {
          id: true, expenseClaimId: true, paymentBatchId: true, amountCents: true, paidAt: true, note: true, recordedByUserId: true,
          status: true, reversalRegistrationId: true, reversalReason: true, reversedAt: true
        }
      })
      : Promise.resolve([]),
    spotExecutionIds.length
      ? safeFindMany<{
        id: string; paymentId: string; amountCents: bigint; paidAt: Date; executedByUserId: string; voidedAt?: Date | null;
      }>(tx.spotProcurementPaymentExecution as never, {
        where: { id: { in: spotExecutionIds } },
        select: { id: true, paymentId: true, amountCents: true, paidAt: true, executedByUserId: true, voidedAt: true }
      })
      : Promise.resolve([]),
    contractExecutionIds.length
      ? safeFindMany<{
        id: string; paymentRequestId: string; companyEntityIdSnapshot: string; companyEntityNameSnapshot: string;
        amountCents: bigint; paidAt: Date; executedByUserId: string; createdAt: Date;
      }>(tx.paymentExecution as never, {
        where: { id: { in: contractExecutionIds } },
        select: {
          id: true, paymentRequestId: true, companyEntityIdSnapshot: true, companyEntityNameSnapshot: true,
          amountCents: true, paidAt: true, executedByUserId: true, createdAt: true
        }
      })
      : Promise.resolve([]),
    contractExecutionIds.length
      ? safeFindMany<{
        executionId: string; accountId: string; sourceBatchId: string; amountCents: bigint;
      }>(tx.registeredFundPaymentAllocation as never, {
        where: { executionId: { in: contractExecutionIds } },
        select: { executionId: true, accountId: true, sourceBatchId: true, amountCents: true }
      })
      : Promise.resolve([]),
    contractExecutionIds.length
      ? safeFindMany<{
        paymentExecutionId: string; cashPaidCents: bigint; offsetAmountCents: bigint;
        borrowerNameSnapshot: string; status: string;
      }>((tx as unknown as { paymentExecutionOutboundLoanOffset?: unknown }).paymentExecutionOutboundLoanOffset as never, {
        where: { paymentExecutionId: { in: contractExecutionIds } },
        select: {
          paymentExecutionId: true, cashPaidCents: true, offsetAmountCents: true,
          borrowerNameSnapshot: true, status: true
        }
      })
      : Promise.resolve([]),
    loanAccountIds.length
      ? safeFindMany<{
        id: string;
        userId: string | null;
        borrowerKind?: string;
        borrowerKey?: string;
        borrowerNameSnapshot?: string | null;
        projectId: string | null;
        companyEntityId: string | null;
      }>(tx.employeeProjectLoanAccount as never, {
        where: { id: { in: loanAccountIds } },
        select: {
          id: true,
          userId: true,
          borrowerKind: true,
          borrowerKey: true,
          borrowerNameSnapshot: true,
          projectId: true,
          companyEntityId: true
        }
      })
      : Promise.resolve([]),
    advanceReceiptIds.length
      ? safeFindMany<{ receiptId: string; companyId: string; ownershipEvidence: string }>(tx.registeredFundCompanyOwnedReceipt as never, {
        where: { receiptId: { in: advanceReceiptIds } },
        select: { receiptId: true, companyId: true, ownershipEvidence: true }
      })
      : Promise.resolve([]),
    principalReturnAppIds.length
      ? safeFindMany<{
        id: string; projectId: string | null; contributorName: string; reason: string;
      }>(tx.registeredPrincipalReturnApplication as never, {
        where: { id: { in: principalReturnAppIds } },
        select: { id: true, projectId: true, contributorName: true, reason: true }
      })
      : Promise.resolve([]),
    companyTransferIds.length
      ? safeFindMany<{
        id: string; code: string; kind: string; reason: string;
        sourceCompanyId: string; destinationCompanyId: string;
        sourceProjectId: string | null; destinationProjectId: string | null;
        frozenParties: Prisma.JsonValue;
      }>((tx as unknown as { companyTransfer?: unknown }).companyTransfer as never, {
        where: { id: { in: companyTransferIds } },
        select: {
          id: true, code: true, kind: true, reason: true,
          sourceCompanyId: true, destinationCompanyId: true,
          sourceProjectId: true, destinationProjectId: true,
          frozenParties: true
        }
      })
      : Promise.resolve([]),
    outboundLoanParentIds.length
      ? safeFindMany<{
        id: string; code: string; entryMode: string;
        borrowerKind: string; borrowerNameSnapshot: string;
        projectId: string | null; projectNameSnapshot: string | null;
        reason: string; note: string | null;
      }>((tx as unknown as { outboundLoan?: unknown }).outboundLoan as never, {
        where: { id: { in: outboundLoanParentIds } },
        select: {
          id: true, code: true, entryMode: true,
          borrowerKind: true, borrowerNameSnapshot: true,
          projectId: true, projectNameSnapshot: true,
          reason: true, note: true
        }
      })
      : Promise.resolve([]),
    tempAdvanceParentIds.length
      ? safeFindMany<{
        id: string; code: string; projectId: string; payeeNameSnapshot: string;
        payerCompanyEntityId: string; expectedContractSummary: string;
      }>((tx as unknown as { temporaryContractAdvance?: unknown }).temporaryContractAdvance as never, {
        where: { id: { in: tempAdvanceParentIds } },
        select: {
          id: true, code: true, projectId: true, payeeNameSnapshot: true,
          payerCompanyEntityId: true, expectedContractSummary: true
        }
      })
      : Promise.resolve([])
  ]);

  const expenseClaimIds = uniq([
    ...expenseExecutions.map(row => row.expenseClaimId),
    ...loanEntries.map(row => row.sourceExpenseClaimId)
  ]);
  const spotPaymentIds = uniq(spotExecutions.map(row => row.paymentId));
  const paymentRequestIds = uniq([
    ...contractExecutions.map(row => row.paymentRequestId),
    ...refunds.map(row => row.paymentRequestId),
    ...paymentCorrections.map(row => row.paymentRequestId)
  ]);

  const expenseBatchIds = uniq([
    ...expenseExecutions.map(row => row.paymentBatchId),
    ...bankFees
      .filter(row => row.sourceBusinessType === "expense_claim_payment_batch")
      .map(row => row.sourceBusinessId)
  ]);
  const [expenseClaims, expenseBatches, spotPayments, paymentRequests] = await Promise.all([
    expenseClaimIds.length
      ? safeFindMany<{
        id: string; code: string; claimType: string; projectId: string | null;
        applicantNameSnapshot: string; payeeNameSnapshot: string | null; payeeAccountNameSnapshot: string | null;
        reason: string; companyEntityId: string | null; companyEntityNameSnapshot: string | null;
      }>(tx.expenseClaim as never, {
        where: { id: { in: expenseClaimIds } },
        select: {
          id: true, code: true, claimType: true, projectId: true,
          applicantNameSnapshot: true, payeeNameSnapshot: true, payeeAccountNameSnapshot: true,
          reason: true, companyEntityId: true, companyEntityNameSnapshot: true
        }
      })
      : Promise.resolve([]),
    expenseBatchIds.length
      ? safeFindMany<{
        id: string; code: string; claimCount: number; totalAmountCents: bigint;
      }>((tx as unknown as { expenseClaimPaymentBatch?: unknown }).expenseClaimPaymentBatch as never, {
        where: { id: { in: expenseBatchIds } },
        select: { id: true, code: true, claimCount: true, totalAmountCents: true }
      })
      : Promise.resolve([]),
    spotPaymentIds.length
      ? safeFindMany<{
        id: string; code: string; projectId: string; procurementId: string;
        merchantNameSnapshot: string | null; payeeNameSnapshot: string | null;
        paymentNote: string | null; originalDebtorCompanyId: string | null;
      }>(tx.spotProcurementPayment as never, {
        where: { id: { in: spotPaymentIds } },
        select: {
          id: true, code: true, projectId: true, procurementId: true,
          merchantNameSnapshot: true, payeeNameSnapshot: true,
          paymentNote: true, originalDebtorCompanyId: true
        }
      })
      : Promise.resolve([]),
    paymentRequestIds.length
      ? safeFindMany<{
        id: string; code: string; projectId: string; contractId: string | null;
        affiliateContractFactId: string | null; paymentMatter: string | null;
        amountCalculationExplanation: string | null;
      }>(tx.paymentRequest as never, {
        where: { id: { in: paymentRequestIds } },
        select: {
          id: true, code: true, projectId: true, contractId: true,
          affiliateContractFactId: true, paymentMatter: true,
          amountCalculationExplanation: true
        }
      })
      : Promise.resolve([])
  ]);

  const spotProcurementIds = uniq(spotPayments.map(row => row.procurementId));
  const contractIds = uniq(paymentRequests.map(row => row.contractId));
  const affiliateContractIds = uniq(paymentRequests.map(row => row.affiliateContractFactId));
  const affiliateCompanyContractIds = uniq(upwardRemittances.map(row => row.affiliateCompanyContractId));
  const affiliateSettlementFactIds = uniq(upwardRemittances.map(row => row.affiliateSettlementFactId));
  const upwardInvoiceRecordIds = uniq(upwardRemittances.map(row => row.invoiceRecordId));

  const extraUserIds = uniq([
    ...operationalPayments.map(row => row.actorUserId),
    ...loanEntries.map(row => row.createdByUserId),
    ...contractExecutions.map(row => row.executedByUserId),
    ...loanAccounts.map(row => row.userId),
    ...offlineBackfills.flatMap(row => [row.createdByUserId, row.confirmedByUserId]),
    ...cashReturns.flatMap(row => [row.createdByUserId, row.confirmedByUserId]),
    ...advanceReceipts.flatMap(row => [row.createdByUserId, row.confirmedByUserId]),
    ...nonOperatingIncomes.flatMap(row => [row.createdByUserId, row.confirmedByUserId]),
    ...companyPoolReceipts.flatMap(row => [row.createdByUserId, row.confirmedByUserId]),
    ...companyTransferExecutions.flatMap(row => [row.executedByUserId, row.reversedByUserId]),
    ...upwardRemittances.flatMap(row => [row.recordedByUserId, row.confirmedByUserId]),
    ...principalRepaymentBackfills.flatMap(row => [row.createdByUserId, row.confirmedByUserId, row.reversedByUserId]),
    ...bankFees.flatMap(row => [row.createdByUserId, row.confirmedByUserId, row.reversedByUserId]),
    ...outboundLoanDisbursements.flatMap(row => [row.executedByUserId, row.reversedByUserId]),
    ...outboundLoanBackfills.flatMap(row => [row.createdByUserId, row.confirmedByUserId, row.reversedByUserId]),
    ...outboundLoanRepayments.flatMap(row => [row.createdByUserId, row.confirmedByUserId, row.reversedByUserId]),
    ...tempAdvanceExecutions.map(row => row.executedByUserId),
    ...tempAdvanceRefunds.map(row => row.recordedByUserId)
  ]);

  const allProjectIds = uniq([
    ...allRegs.flatMap(reg => reg.sources.map(source => source.projectId)),
    ...operationalPayments.map(row => row.projectId),
    ...expenseClaims.map(row => row.projectId),
    ...spotPayments.map(row => row.projectId),
    ...paymentRequests.map(row => row.projectId),
    ...loanAccounts.map(row => row.projectId),
    ...cashReturns.map(row => row.projectId),
    ...advanceReceipts.map(row => row.projectId),
    ...principalReturnApps.map(row => row.projectId),
    ...refunds.map(row => row.projectId),
    ...paymentCorrections.map(row => row.projectId),
    ...offlineBackfills.map(row => row.projectId),
    ...nonOperatingIncomes.map(row => row.projectId),
    ...companyTransfers.flatMap(row => [row.sourceProjectId, row.destinationProjectId]),
    ...upwardRemittances.map(row => row.projectId),
    ...outboundLoanBackfills.map(row => row.projectId),
    ...outboundLoanParents.map(row => row.projectId),
    ...outboundLoanRepayments.map(row => row.projectId),
    ...tempAdvanceParents.map(row => row.projectId)
  ]);

  const [
    spotProcurements,
    contracts,
    affiliateContracts,
    extraUsers,
    allProjects,
    affiliateCompanyContracts,
    affiliateSettlementFacts,
    upwardInvoiceRecords
  ] = await Promise.all([
    spotProcurementIds.length
      ? safeFindMany<{ id: string; code: string }>(tx.spotProcurement as never, {
        where: { id: { in: spotProcurementIds } },
        select: { id: true, code: true }
      })
      : Promise.resolve([]),
    contractIds.length
      ? safeFindMany<{ id: string; code: string | null; name: string; counterparty: string }>(tx.contract as never, {
        where: { id: { in: contractIds } },
        select: { id: true, code: true, name: true, counterparty: true }
      })
      : Promise.resolve([]),
    affiliateContractIds.length
      ? safeFindMany<{ id: string; externalContractReference: string; counterpartyName: string }>(tx.projectAffiliateContractFact as never, {
        where: { id: { in: affiliateContractIds } },
        select: { id: true, externalContractReference: true, counterpartyName: true }
      })
      : Promise.resolve([]),
    extraUserIds.length
      ? safeFindMany<{ id: string; name: string }>(tx.user as never, {
        where: { id: { in: extraUserIds } },
        select: { id: true, name: true }
      })
      : Promise.resolve([]),
    allProjectIds.length
      ? safeFindMany<{ id: string; name: string }>(tx.project as never, {
        where: { id: { in: allProjectIds } },
        select: { id: true, name: true }
      })
      : Promise.resolve([]),
    affiliateCompanyContractIds.length
      ? safeFindMany<{ id: string; contractReference: string; contractName: string }>(
        (tx as unknown as { projectAffiliateCompanyContract?: unknown }).projectAffiliateCompanyContract as never,
        {
          where: { id: { in: affiliateCompanyContractIds } },
          select: { id: true, contractReference: true, contractName: true }
        }
      )
      : Promise.resolve([]),
    affiliateSettlementFactIds.length
      ? safeFindMany<{ id: string; periodLabel: string }>(
        (tx as unknown as { projectAffiliateSettlementFact?: unknown }).projectAffiliateSettlementFact as never,
        {
          where: { id: { in: affiliateSettlementFactIds } },
          select: { id: true, periodLabel: true }
        }
      )
      : Promise.resolve([]),
    upwardInvoiceRecordIds.length
      ? safeFindMany<{ id: string; invoiceCode: string | null; invoiceNumber: string | null; externalIdentifier: string | null }>(
        (tx as unknown as { invoiceRecord?: unknown }).invoiceRecord as never,
        {
          where: { id: { in: upwardInvoiceRecordIds } },
          select: { id: true, invoiceCode: true, invoiceNumber: true, externalIdentifier: true }
        }
      )
      : Promise.resolve([])
  ]);

  const affiliateCompanyContractById = new Map(affiliateCompanyContracts.map(row => [row.id, row]));
  const missingAffiliateCompanyContractIds = affiliateCompanyContractIds.filter(
    id => !affiliateCompanyContractById.has(id)
  );
  const affiliateSettlementById = new Map(affiliateSettlementFacts.map(row => [row.id, row]));
  const missingAffiliateSettlementFactIds = affiliateSettlementFactIds.filter(
    id => !affiliateSettlementById.has(id)
  );

  const [fallbackUpwardContracts, fallbackUpwardSettlements] = await Promise.all([
    missingAffiliateCompanyContractIds.length
      ? safeFindMany<{ id: string; code: string | null; temporaryCode: string | null; name: string }>(
        tx.contract as never,
        {
          where: { id: { in: missingAffiliateCompanyContractIds } },
          select: { id: true, code: true, temporaryCode: true, name: true }
        }
      )
      : Promise.resolve([]),
    missingAffiliateSettlementFactIds.length
      ? safeFindMany<{ id: string; periodLabel: string; code: string }>(
        tx.settlement as never,
        {
          where: { id: { in: missingAffiliateSettlementFactIds } },
          select: { id: true, periodLabel: true, code: true }
        }
      )
      : Promise.resolve([])
  ]);

  for (const row of fallbackUpwardContracts) {
    if (!affiliateCompanyContractById.has(row.id)) {
      affiliateCompanyContractById.set(row.id, {
        id: row.id,
        contractReference: row.code?.trim() || row.temporaryCode?.trim() || row.name,
        contractName: row.name
      });
    }
  }

  for (const row of fallbackUpwardSettlements) {
    if (!affiliateSettlementById.has(row.id)) {
      affiliateSettlementById.set(row.id, {
        id: row.id,
        periodLabel: row.periodLabel?.trim() || row.code
      });
    }
  }

  const remainingAffiliateSettlementIds = missingAffiliateSettlementFactIds.filter(
    id => !affiliateSettlementById.has(id)
  );
  if (remainingAffiliateSettlementIds.length) {
    const fallbackSignedSettlements = await safeFindSignedContractSettlements(tx, remainingAffiliateSettlementIds);
    for (const row of fallbackSignedSettlements) {
      if (!affiliateSettlementById.has(row.id)) {
        affiliateSettlementById.set(row.id, {
          id: row.id,
          periodLabel: row.number?.trim() || "已签结算"
        });
      }
    }
  }

  // Index maps for O(1) lookup
  const opById = new Map(operationalPayments.map(row => [row.id, row]));
  const opByRegId = new Map(
    operationalPayments
      .filter((row): row is (typeof operationalPayments)[number] & { registrationId: string } => Boolean(row.registrationId))
      .map(row => [row.registrationId, row])
  );
  const expExecById = new Map(expenseExecutions.map(row => [row.id, row]));
  const expExecByReversalRegId = new Map(
    expenseExecutions
      .filter((row): row is (typeof expenseExecutions)[number] & { reversalRegistrationId: string } => Boolean(row.reversalRegistrationId))
      .map(row => [row.reversalRegistrationId, row])
  );
  const opByExpenseExecId = new Map(
    operationalPayments
      .filter((row): row is (typeof operationalPayments)[number] & { expenseExecutionId: string } => Boolean(row.expenseExecutionId))
      .map(row => [row.expenseExecutionId, row])
  );
  const expClaimById = new Map(expenseClaims.map(row => [row.id, row]));
  const expBatchById = new Map(expenseBatches.map(row => [row.id, row]));
  const spotExecById = new Map(spotExecutions.map(row => [row.id, row]));
  const spotPaymentById = new Map(spotPayments.map(row => [row.id, row]));
  const spotProcById = new Map(spotProcurements.map(row => [row.id, row]));
  const contractExecById = new Map(contractExecutions.map(row => [row.id, row]));
  const paymentReqById = new Map(paymentRequests.map(row => [row.id, row]));
  const contractById = new Map(contracts.map(row => [row.id, row]));
  const affiliateById = new Map(affiliateContracts.map(row => [row.id, row]));
  const loanEntryById = new Map(loanEntries.map(row => [row.id, row]));
  const loanEntryByRegId = new Map(loanEntries.filter(row => row.fundRegistrationId).map(row => [row.fundRegistrationId!, row]));
  const loanRepayByRegId = new Map<string, (typeof loanRepayments)[number]>();
  for (const row of loanRepayments) {
    if (row.fundRegistrationId) loanRepayByRegId.set(row.fundRegistrationId, row);
    if (row.reversalFundRegistrationId) loanRepayByRegId.set(row.reversalFundRegistrationId, row);
  }
  const loanAccountById = new Map(loanAccounts.map(row => [row.id, row]));
  const cashReturnByRegId = new Map<string, (typeof cashReturns)[number]>();
  for (const row of cashReturns) {
    if (row.registrationId) cashReturnByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) cashReturnByRegId.set(row.reversalRegistrationId, row);
  }
  const transferById = new Map(transfers.map(row => [row.id, row]));
  const advanceByRegId = new Map<string, (typeof advanceReceipts)[number]>();
  for (const row of advanceReceipts) {
    if (row.registrationId) advanceByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) advanceByRegId.set(row.reversalRegistrationId, row);
  }
  const nonOperatingIncomeByRegId = new Map<string, (typeof nonOperatingIncomes)[number]>();
  for (const row of nonOperatingIncomes) {
    if (row.registrationId) nonOperatingIncomeByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) nonOperatingIncomeByRegId.set(row.reversalRegistrationId, row);
  }
  const companyPoolReceiptByRegId = new Map<string, (typeof companyPoolReceipts)[number]>();
  for (const row of companyPoolReceipts) {
    if (row.registrationId) companyPoolReceiptByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) companyPoolReceiptByRegId.set(row.reversalRegistrationId, row);
  }
  const companyOwnedByReceiptId = new Map(companyOwnedReceipts.map(row => [row.receiptId, row]));
  const principalPayById = new Map(principalReturnPayments.map(row => [row.id, row]));
  const principalPayByRegId = new Map<string, (typeof principalReturnPayments)[number]>();
  for (const row of principalReturnPayments) {
    principalPayByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) principalPayByRegId.set(row.reversalRegistrationId, row);
  }
  const principalAppById = new Map(principalReturnApps.map(row => [row.id, row]));
  const refundByRegId = new Map(refunds.filter(row => row.fundRegistrationId).map(row => [row.fundRegistrationId!, row]));
  const paymentCorrByRegId = new Map(paymentCorrections.filter(row => row.fundRegistrationId).map(row => [row.fundRegistrationId!, row]));
  const offlineBackfillByRegId = new Map<string, (typeof offlineBackfills)[number]>();
  for (const row of offlineBackfills) {
    if (row.paymentRegistrationId) offlineBackfillByRegId.set(row.paymentRegistrationId, row);
    if (row.reversalRegistrationId) offlineBackfillByRegId.set(row.reversalRegistrationId, row);
  }
  const companyTransferById = new Map(companyTransfers.map(row => [row.id, row]));
  const companyTransferExecById = new Map(companyTransferExecutions.map(row => [row.id, row]));
  const companyTransferExecByRegId = new Map<string, (typeof companyTransferExecutions)[number]>();
  for (const row of companyTransferExecutions) {
    companyTransferExecByRegId.set(row.sourceRegistrationId, row);
    companyTransferExecByRegId.set(row.destinationRegistrationId, row);
    if (row.sourceReversalRegistrationId) companyTransferExecByRegId.set(row.sourceReversalRegistrationId, row);
    if (row.destinationReversalRegistrationId) companyTransferExecByRegId.set(row.destinationReversalRegistrationId, row);
  }
  const upwardRemittanceByRegId = new Map(
    upwardRemittances
      .filter((row): row is (typeof upwardRemittances)[number] & { fundRegistrationId: string } => Boolean(row.fundRegistrationId))
      .map(row => [row.fundRegistrationId, row])
  );
  const principalBackfillByRegId = new Map<string, (typeof principalRepaymentBackfills)[number]>();
  for (const row of principalRepaymentBackfills) {
    if (row.registrationId) principalBackfillByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) principalBackfillByRegId.set(row.reversalRegistrationId, row);
  }
  const bankFeeByRegId = new Map<string, (typeof bankFees)[number]>();
  for (const row of bankFees) {
    if (row.registrationId) bankFeeByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) bankFeeByRegId.set(row.reversalRegistrationId, row);
  }
  const outboundLoanParentById = new Map(outboundLoanParents.map(row => [row.id, row]));
  const outboundLoanDisbById = new Map(outboundLoanDisbursements.map(row => [row.id, row]));
  const outboundLoanDisbByRegId = new Map<string, (typeof outboundLoanDisbursements)[number]>();
  for (const row of outboundLoanDisbursements) {
    if (row.registrationId) outboundLoanDisbByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) outboundLoanDisbByRegId.set(row.reversalRegistrationId, row);
  }
  const outboundLoanBackfillByRegId = new Map<string, (typeof outboundLoanBackfills)[number]>();
  for (const row of outboundLoanBackfills) {
    if (row.registrationId) outboundLoanBackfillByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) outboundLoanBackfillByRegId.set(row.reversalRegistrationId, row);
  }
  const outboundLoanRepayByRegId = new Map<string, (typeof outboundLoanRepayments)[number]>();
  for (const row of outboundLoanRepayments) {
    if (row.registrationId) outboundLoanRepayByRegId.set(row.registrationId, row);
    if (row.reversalRegistrationId) outboundLoanRepayByRegId.set(row.reversalRegistrationId, row);
  }

  const resolveBankFeeOriginNavigation = (
    rec: (typeof bankFees)[number] | undefined
  ): {
    detailPath: string | null;
    detailActionLabel: string | null;
    paymentBatch?: {
      id: string;
      code: string;
      claimCount: number;
      totalAmountYuan: string;
    } | null;
    offlineBackfillBusinessType?: string | null;
  } => {
    if (!rec) {
      return { detailPath: "/资金账户", detailActionLabel: null };
    }
    const fallbackPath = `/资金账户/银行扣费/${encodeURIComponent(rec.id)}`;
    if (rec.entryMode !== "attached_to_payment" || !rec.sourceBusinessType || !rec.sourceBusinessId) {
      return { detailPath: fallbackPath, detailActionLabel: "查看原单" };
    }
    switch (rec.sourceBusinessType) {
      case "contract_payment_execution": {
        const exec = contractExecById.get(rec.sourceBusinessId);
        return exec
          ? { detailPath: `/付款管理/${encodeURIComponent(exec.paymentRequestId)}`, detailActionLabel: "查看关联付款单" }
          : { detailPath: fallbackPath, detailActionLabel: "查看银行扣费" };
      }
      case "operational_payment": {
        const op = opById.get(rec.sourceBusinessId);
        if (op?.expenseExecutionId) {
          const exec = expExecById.get(op.expenseExecutionId);
          if (exec?.expenseClaimId) {
            return { detailPath: `/费用与报销/${encodeURIComponent(exec.expenseClaimId)}`, detailActionLabel: "查看关联报销单" };
          }
        }
        if (op?.spotExecutionId) {
          const exec = spotExecById.get(op.spotExecutionId);
          if (exec?.paymentId) {
            return { detailPath: `/零星材料付款/${encodeURIComponent(exec.paymentId)}`, detailActionLabel: "查看关联零星付款" };
          }
        }
        return { detailPath: fallbackPath, detailActionLabel: "查看银行扣费" };
      }
      case "expense_claim_payment_batch": {
        const batch = expBatchById.get(rec.sourceBusinessId);
        return {
          detailPath: fallbackPath,
          detailActionLabel: "查看银行扣费",
          ...(batch
            ? {
                paymentBatch: {
                  id: batch.id,
                  code: batch.code,
                  claimCount: batch.claimCount,
                  totalAmountYuan: centsToDecimal(batch.totalAmountCents).toFixed(4)
                }
              }
            : {})
        };
      }
      case "employee_loan_disbursement": {
        const loanEntry = loanEntryById.get(rec.sourceBusinessId);
        return loanEntry?.sourceExpenseClaimId
          ? { detailPath: `/费用与报销/${encodeURIComponent(loanEntry.sourceExpenseClaimId)}`, detailActionLabel: "查看关联暂支单" }
          : { detailPath: fallbackPath, detailActionLabel: "查看银行扣费" };
      }
      case "fund_account_transfer":
        return { detailPath: "/资金账户?tab=transfers", detailActionLabel: "查看关联转款" };
      case "company_transfer": {
        const exec = companyTransferExecById.get(rec.sourceBusinessId);
        return exec
          ? { detailPath: `/公司互转台账?recordId=${encodeURIComponent(exec.transferId)}`, detailActionLabel: "查看关联互转单" }
          : { detailPath: "/公司互转台账", detailActionLabel: "查看互转单" };
      }
      case "principal_return_payment": {
        const pay = principalPayById.get(rec.sourceBusinessId);
        return pay
          ? { detailPath: `/垫资本金归还/${encodeURIComponent(pay.applicationId)}`, detailActionLabel: "查看关联归还申请" }
          : { detailPath: "/资金账户?tab=principal-returns", detailActionLabel: "查看待归还本金" };
      }
      case "offline_paid_backfill":
        return { detailPath: `/线下已付补录/${encodeURIComponent(rec.sourceBusinessId)}`, detailActionLabel: "查看关联补录单" };
      case "outbound_loan_disbursement": {
        const disb = outboundLoanDisbById.get(rec.sourceBusinessId);
        return disb
          ? { detailPath: `/借款总台账/对外出借/${encodeURIComponent(disb.outboundLoanId)}`, detailActionLabel: "查看关联对外出借" }
          : { detailPath: fallbackPath, detailActionLabel: "查看银行扣费" };
      }
      case "outbound_loan_backfill":
        return { detailPath: `/借款总台账/补录已出借/${encodeURIComponent(rec.sourceBusinessId)}`, detailActionLabel: "查看关联补录已出借" };
      default:
        return { detailPath: fallbackPath, detailActionLabel: "查看银行扣费" };
    }
  };
  const upwardInvoiceById = new Map(upwardInvoiceRecords.map(row => [row.id, row]));
  const allocationsByExecId = new Map<string, Array<(typeof contractAllocations)[number]>>();
  for (const alloc of contractAllocations) {
    const list = allocationsByExecId.get(alloc.executionId) ?? [];
    list.push(alloc);
    allocationsByExecId.set(alloc.executionId, list);
  }
  const outboundLoanOffsetByExecId = new Map(
    contractOutboundLoanOffsets.map(row => [row.paymentExecutionId, row])
  );
  const tempAdvanceExecByRegId = new Map<string, (typeof tempAdvanceExecutions)[number]>();
  for (const row of tempAdvanceExecutions) {
    if (row.fundRegistrationId) tempAdvanceExecByRegId.set(row.fundRegistrationId, row);
  }
  const tempAdvanceRefundByRegId = new Map<string, (typeof tempAdvanceRefunds)[number]>();
  for (const row of tempAdvanceRefunds) {
    if (row.fundRegistrationId) tempAdvanceRefundByRegId.set(row.fundRegistrationId, row);
  }
  const tempAdvanceParentById = new Map(tempAdvanceParents.map(row => [row.id, row]));
  const isOpeningIncludedTreatment = (treatment: string | null | undefined) =>
    treatment === "included" || treatment === "included_in_opening";
  const resolveContractPaymentAmounts = (
    executionId: string,
    execAmountCents: bigint,
    affectsBalance: boolean
  ) => {
    const allocations = allocationsByExecId.get(executionId) ?? [];
    const offset = outboundLoanOffsetByExecId.get(executionId);
    const allocatedCents = allocations.reduce((sum, alloc) => sum + alloc.amountCents, 0n);
    const cashCents = offset
      ? offset.cashPaidCents
      : affectsBalance && allocations.length > 0
        ? allocatedCents
        : execAmountCents;
    const offsetCents = offset
      ? offset.offsetAmountCents
      : affectsBalance && allocations.length > 0 && execAmountCents > allocatedCents
        ? execAmountCents - allocatedCents
        : 0n;
    return { allocations, offset, cashCents, offsetCents };
  };

  const projectNameById = new Map(allProjects.map(row => [row.id, row.name]));
  const extraUserNameById = new Map(extraUsers.map(row => [row.id, row.name]));
  const resolveUserName = (id: string | null) => {
    if (!id) return "原登记人员";
    return extraUserNameById.get(id) ?? actorName(id);
  };
  const resolveLoanBorrowerDisplay = (
    loanAccount: (typeof loanAccounts)[number] | undefined,
    claim: (typeof expenseClaims)[number] | undefined
  ): string => {
    const isExternal =
      loanAccount?.borrowerKind === "external_person" ||
      (loanAccount !== undefined && loanAccount.userId === null);
    if (isExternal) {
      const externalName =
        loanAccount?.borrowerNameSnapshot?.trim() ||
        claim?.applicantNameSnapshot?.trim() ||
        "";
      return externalName ? `${externalName}（非系统内人员）` : "非系统内人员";
    }
    if (loanAccount?.userId) {
      return (
        extraUserNameById.get(loanAccount.userId) ??
        loanAccount.borrowerNameSnapshot?.trim() ??
        claim?.applicantNameSnapshot?.trim() ??
        actorName(loanAccount.userId)
      );
    }
    return claim?.applicantNameSnapshot?.trim() || "暂支员工";
  };
  const resolveOfflineBackfillPayeeDisplay = (
    rec: (typeof offlineBackfills)[number] | undefined
  ): string => {
    if (!rec) return "原收款方";
    const basePayee = rec.payeeName?.trim() || rec.loanBorrowerNameSnapshot?.trim() || "";
    const isExternalLoanBorrower =
      rec.businessType === "employee_loan" &&
      !rec.loanBorrowerUserId &&
      Boolean(rec.loanBorrowerNameSnapshot?.trim());
    if (isExternalLoanBorrower) {
      return basePayee ? `${basePayee}（非系统内人员）` : "非系统内人员";
    }
    return basePayee || "原收款方";
  };

  const approvalLogsByInstanceId = new Map<string, FundAccountLedgerApprovalEvidence[]>();
  for (const log of approvalLogs) {
    const list = approvalLogsByInstanceId.get(log.approvalInstanceId) ?? [];
    list.push({
      actorUserId: log.actorUserId,
      representedUserId: log.representedUserId,
      action: log.action,
      signed: Boolean(log.signatureVersionIdSnapshot && log.signatureSha256Snapshot && log.signatureFileIdSnapshot),
      signatureVersionId: log.signatureVersionIdSnapshot,
      signedAt: log.createdAt.toISOString(),
      metadata: (log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata))
        ? log.metadata as Record<string, unknown>
        : null
    });
    approvalLogsByInstanceId.set(log.approvalInstanceId, list);
  }

  const ledgerEntriesByScope = new Map<string, FundAccountLedgerEntry[]>();
  const heldTransferAmountByScope = new Map<string, string>();

  const buildRegistrationMetadata = (
    account: PersistedAccount,
    scope: AccountScope,
    row: PersistedRegistration,
    delta: Prisma.Decimal | null
  ): {
    businessKind: FundAccountLedgerBusinessKind;
    occurredDate: string;
    businessCode: string | null;
    projectId: string | null;
    projectName: string | null;
    summary: string;
    payerName: string;
    payeeName: string;
    reason: string;
    evidenceReference: string | null;
    detailPath: string | null;
    detailActionLabel: string | null;
    paymentBatch?: {
      id: string;
      code: string;
      claimCount: number;
      totalAmountYuan: string;
    } | null;
    offlineBackfillBusinessType?: string | null;
  } => {
    const accountName = scope.name;
    const defaultDate = row.asOfDate;

    if (row.kind === "opening") {
      return {
        businessKind: "opening",
        occurredDate: row.asOfDate,
        businessCode: null,
        projectId: null,
        projectName: null,
        summary: "期初余额登记",
        payerName: "—",
        payeeName: accountName,
        reason: row.reason,
        evidenceReference: row.evidenceReference,
        detailPath: null,
        detailActionLabel: null
      };
    }

    if (row.kind === "correction") {
      return {
        businessKind: "correction",
        occurredDate: row.asOfDate,
        businessCode: null,
        projectId: null,
        projectName: null,
        summary: "余额核对更正",
        payerName: "—",
        payeeName: accountName,
        reason: row.reason,
        evidenceReference: row.evidenceReference,
        detailPath: null,
        detailActionLabel: null
      };
    }

    if (row.kind === "operational_payment") {
      const op = opByRegId.get(row.id);
      if (op?.expenseExecutionId) {
        const exec = expExecById.get(op.expenseExecutionId);
        const claim = exec ? expClaimById.get(exec.expenseClaimId) : undefined;
        const batch = exec?.paymentBatchId ? expBatchById.get(exec.paymentBatchId) : undefined;
        const isIncidental = claim?.claimType === "incidental_expense";
        const businessKind: FundAccountLedgerBusinessKind = isIncidental ? "incidental_expense" : "expense_reimbursement";
        const projectId = claim?.projectId ?? op.projectId ?? null;
        const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
        const code = claim?.code ?? null;
        const payee = resolveExpensePayeeName(claim) || "收款人";
        const payer = formatPayerWithDebtor(accountName, op.actualPayerCompanyId, op.originalDebtorCompanyId, companyNameById);
        const batchSummary = batch ? `批量合付 ${batch.code}（共${batch.claimCount}笔，合计${centsToDecimal(batch.totalAmountCents).toFixed(2)}元）` : null;
        const reasonParts = [claim?.reason?.trim(), exec?.note?.trim(), batchSummary].filter((item): item is string => Boolean(item));
        const reason = [...new Set(reasonParts)].join("；") || row.reason;
        return {
          businessKind,
          occurredDate: formatDateOnly(exec?.paidAt ?? op.paidAt, defaultDate),
          businessCode: code,
          projectId,
          projectName,
          summary: `${BUSINESS_KIND_LABELS[businessKind]}${code ? ` · ${code}` : ""}${batch ? ` · 批次 ${batch.code}` : ""}`,
          payerName: payer,
          payeeName: payee,
          reason,
          evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
          detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
          detailActionLabel: claim ? "查看原单" : null,
          ...(batch ? {
            paymentBatch: {
              id: batch.id,
              code: batch.code,
              claimCount: batch.claimCount,
              totalAmountYuan: centsToDecimal(batch.totalAmountCents).toFixed(4)
            }
          } : {})
        };
      }
      if (op?.spotExecutionId) {
        const exec = spotExecById.get(op.spotExecutionId);
        const payment = exec ? spotPaymentById.get(exec.paymentId) : undefined;
        const proc = payment ? spotProcById.get(payment.procurementId) : undefined;
        const projectId = payment?.projectId ?? op.projectId ?? null;
        const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
        const code = payment?.code ?? null;
        const payee = payment?.payeeNameSnapshot?.trim() || payment?.merchantNameSnapshot?.trim() || "零星供应商";
        const payer = formatPayerWithDebtor(accountName, op.actualPayerCompanyId, op.originalDebtorCompanyId ?? payment?.originalDebtorCompanyId ?? null, companyNameById);
        const reason = payment?.paymentNote?.trim() || (proc ? `关联零星采购 ${proc.code}` : "零星材料实际付款");
        return {
          businessKind: "spot_procurement_payment",
          occurredDate: formatDateOnly(exec?.paidAt ?? op.paidAt, defaultDate),
          businessCode: code,
          projectId,
          projectName,
          summary: `零星材料付款${code ? ` · ${code}` : ""}`,
          payerName: payer,
          payeeName: payee,
          reason,
          evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
          detailPath: payment ? `/零星材料付款/${encodeURIComponent(payment.id)}` : null,
          detailActionLabel: payment ? "查看原单" : null
        };
      }
      return {
        businessKind: "expense_reimbursement",
        occurredDate: formatDateOnly(op?.paidAt, defaultDate),
        businessCode: null,
        projectId: op?.projectId ?? null,
        projectName: op?.projectId ? (projectNameById.get(op.projectId) ?? "原登记项目") : null,
        summary: "业务实付扣减",
        payerName: accountName,
        payeeName: "原业务收款方",
        reason: row.reason,
        evidenceReference: cleanEvidenceReference(row.evidenceReference, null),
        detailPath: null,
        detailActionLabel: null
      };
    }

    if (row.kind === "expense_payment_reversal") {
      const exec = expExecByReversalRegId.get(row.id);
      const op = exec ? opByExpenseExecId.get(exec.id) : undefined;
      const claim = exec ? expClaimById.get(exec.expenseClaimId) : undefined;
      const projectId = claim?.projectId ?? op?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const code = claim?.code ?? null;
      const payee = resolveExpensePayeeName(claim) || "原收款人";
      return {
        businessKind: "expense_payment_reversal",
        occurredDate: formatDateOnly(exec?.reversedAt ?? row.confirmedAt ?? row.createdAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `报销实付冲销回补${code ? ` · ${code}` : ""}`,
        payerName: payee,
        payeeName: accountName,
        reason: exec?.reversalReason?.trim() || row.reason,
        evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
        detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
        detailActionLabel: claim ? "查看原单" : null
      };
    }

    if (row.kind === "employee_loan_disbursement") {
      const entry = loanEntryByRegId.get(row.id);
      const loanAccount = entry ? loanAccountById.get(entry.loanAccountId) : undefined;
      const claim = entry?.sourceExpenseClaimId ? expClaimById.get(entry.sourceExpenseClaimId) : undefined;
      const projectId = claim?.projectId ?? loanAccount?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const code = claim?.code ?? cleanEvidenceReference(row.evidenceReference, null);
      const borrower = resolveLoanBorrowerDisplay(loanAccount, claim);
      return {
        businessKind: "employee_loan_disbursement",
        occurredDate: formatDateOnly(entry?.occurredAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `员工暂支放款${code ? ` · ${code}` : ""}`,
        payerName: accountName,
        payeeName: borrower,
        reason: claim?.reason?.trim() || entry?.note?.trim() || row.reason,
        evidenceReference: code,
        detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
        detailActionLabel: claim ? "查看原单" : null
      };
    }

    if (row.kind === "employee_loan_repayment" || row.kind === "employee_loan_repayment_reversal") {
      const isReversal = row.kind === "employee_loan_repayment_reversal";
      const entry = loanEntryByRegId.get(row.id);
      const repayment = loanRepayByRegId.get(row.id);
      const loanAccount = (repayment ? loanAccountById.get(repayment.loanAccountId) : undefined)
        ?? (entry ? loanAccountById.get(entry.loanAccountId) : undefined);
      const claim = entry?.sourceExpenseClaimId ? expClaimById.get(entry.sourceExpenseClaimId) : undefined;
      const projectId = claim?.projectId ?? loanAccount?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const code = claim?.code ?? cleanEvidenceReference(row.evidenceReference, null);
      const borrower = resolveLoanBorrowerDisplay(loanAccount, claim);
      return {
        businessKind: isReversal ? "employee_loan_repayment_reversal" : "employee_loan_repayment",
        occurredDate: formatDateOnly(isReversal ? (repayment?.reversedAt ?? entry?.occurredAt) : (repayment?.repaidAt ?? entry?.occurredAt), defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `${isReversal ? "暂支退回冲销" : "暂支余款退回"}${code ? ` · ${code}` : ""}`,
        payerName: isReversal ? accountName : borrower,
        payeeName: isReversal ? borrower : accountName,
        reason: (isReversal ? repayment?.reversalReason : repayment?.confirmationNote)?.trim() || entry?.note?.trim() || row.reason,
        evidenceReference: code,
        detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
        detailActionLabel: claim ? "查看原单" : null
      };
    }

    if (row.kind === "cash_return_receipt" || row.kind === "cash_return_reversal") {
      const isReversal = row.kind === "cash_return_reversal";
      const cashReturn = cashReturnByRegId.get(row.id);
      const isPoolScope = cashReturn?.attributionScope === "company_pool" || (cashReturn != null && !cashReturn.projectId);
      const projectId = cashReturn?.projectId ?? null;
      const projectName = isPoolScope
        ? "多项目混池（公司统筹）"
        : projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const counterparty = cashReturn?.counterpartyName?.trim()
        || cashReturn?.linkedCompanyNameSnapshot?.trim()
        || projectName
        || "项目回流方";
      const code = cashReturn?.code ?? null;
      const reason = isReversal
        ? (cashReturn?.reversalReason?.trim() || row.reason)
        : [cashReturn?.contractNameSnapshot?.trim(), cashReturn?.note?.trim()].filter(Boolean).join("；") || row.reconciliationNote || row.reason;
      return {
        businessKind: isReversal ? "cash_return_reversal" : "cash_return_receipt",
        occurredDate: isReversal
          ? formatDateOnly(cashReturn?.reversedAt, defaultDate)
          : formatDateOnly(cashReturn?.receivedOn, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `${isReversal ? "现金回流冲销" : isPoolScope ? "多项目混池现金回流" : "项目现金回流"}${code ? ` · ${code}` : ""}`,
        payerName: isReversal ? accountName : counterparty,
        payeeName: isReversal ? counterparty : accountName,
        reason,
        evidenceReference: cashReturn?.evidenceReference ?? row.evidenceReference,
        detailPath: cashReturn
          ? `/资金账户/项目现金回流/${encodeURIComponent(cashReturn.id)}`
          : "/资金账户?tab=cash-returns",
        detailActionLabel: cashReturn ? "查看原单" : "查看现金回流"
      };
    }

    if (row.kind === "transfer") {
      const transfer = row.transferId ? transferById.get(row.transferId) : undefined;
      const isOutflow = transfer
        ? transfer.sourceAccountId === account.id
        : Boolean(delta?.lt(0));
      const srcName = transfer ? (accountNameById.get(transfer.sourceAccountId) ?? "转出账户") : (isOutflow ? accountName : "原转出账户");
      const dstName = transfer ? (accountNameById.get(transfer.destinationAccountId) ?? "转入账户") : (isOutflow ? "目标账户" : accountName);
      return {
        businessKind: isOutflow ? "transfer_out" : "transfer_in",
        occurredDate: formatDateOnly(transfer?.transferredOn, defaultDate),
        businessCode: null,
        projectId: null,
        projectName: null,
        summary: isOutflow ? `资金转出至 ${dstName}` : `资金转入自 ${srcName}`,
        payerName: srcName,
        payeeName: dstName,
        reason: transfer?.evidenceReference?.trim() || row.evidenceReference || row.reason,
        evidenceReference: transfer?.evidenceReference ?? row.evidenceReference,
        detailPath: "/资金账户?tab=transfers",
        detailActionLabel: "查看转款"
      };
    }

    if (row.kind === "advance_receipt" || row.kind === "advance_reversal") {
      const isReversal = row.kind === "advance_reversal";
      const receipt = advanceByRegId.get(row.id);
      const companyOwned = receipt ? companyOwnedByReceiptId.get(receipt.id) : undefined;
      const projectId = receipt?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const contributor = receipt?.contributorNameSnapshot?.trim() || (companyOwned ? accountName : "出资方待核对");
      const code = receipt?.code ?? null;
      return {
        businessKind: isReversal ? "advance_reversal" : "advance_receipt",
        occurredDate: isReversal
          ? formatDateOnly(receipt?.reversedAt, defaultDate)
          : formatDateOnly(receipt?.receivedOn, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: isReversal
          ? `垫资/借款冲销${code ? ` · ${code}` : ""}`
          : `${companyOwned ? "公司自有本金到账" : "项目垫资到账"}${code ? ` · ${code}` : ""}`,
        payerName: isReversal ? accountName : contributor,
        payeeName: isReversal ? contributor : accountName,
        reason: isReversal
          ? (receipt?.reversalReason?.trim() || row.reason)
          : (receipt?.note?.trim() || receipt?.evidenceReference?.trim() || row.evidenceReference || row.reason),
        evidenceReference: receipt?.evidenceReference ?? row.evidenceReference,
        detailPath: receipt
          ? `/资金账户/垫资借款/${encodeURIComponent(receipt.id)}`
          : "/资金账户?tab=advance-receipts",
        detailActionLabel: receipt ? "查看原单" : "查看垫资借款"
      };
    }

    if (row.kind === "non_operating_income_receipt" || row.kind === "non_operating_income_reversal") {
      const isReversal = row.kind === "non_operating_income_reversal";
      const income = nonOperatingIncomeByRegId.get(row.id);
      const projectId = income?.projectId ?? null;
      const projectName = income?.projectNameSnapshot
        ?? (projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常");
      const categoryLabel = income ? nonOperatingIncomeCategoryLabel(income.incomeCategory) : "营业外收入";
      const payer = income?.payerName?.trim() || "付款方";
      const code = income?.code ?? null;
      return {
        businessKind: isReversal ? "non_operating_income_reversal" : "non_operating_income",
        occurredDate: isReversal
          ? formatDateOnly(income?.reversedAt, defaultDate)
          : formatDateOnly(income?.receivedOn, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: isReversal
          ? `营业外收入冲销${code ? ` · ${code}` : ""}`
          : `营业外收入（${categoryLabel}）${code ? ` · ${code}` : ""}`,
        payerName: isReversal ? accountName : payer,
        payeeName: isReversal ? payer : accountName,
        reason: isReversal
          ? (income?.reversalReason?.trim() || row.reason)
          : (income?.note?.trim() || income?.evidenceReference?.trim() || row.evidenceReference || row.reason),
        evidenceReference: income?.evidenceReference ?? row.evidenceReference,
        detailPath: income
          ? `/资金账户/营业外收入/${encodeURIComponent(income.id)}`
          : "/资金账户?tab=non-operating-income",
        detailActionLabel: income ? "查看原单" : "查看营业外收入"
      };
    }

    if (row.kind === "company_pool_receipt" || row.kind === "company_pool_receipt_reversal") {
      const isReversal = row.kind === "company_pool_receipt_reversal";
      const receipt = companyPoolReceiptByRegId.get(row.id);
      const categoryLabel = receipt ? companyPoolReceiptCategoryLabel(receipt.receiptCategory) : "统筹资金入账";
      const payer = receipt?.payerName?.trim() || "付款方";
      const sourceLabel = receipt?.sourceLabel?.trim() || "";
      const code = receipt?.code ?? null;
      return {
        businessKind: isReversal ? "company_pool_receipt_reversal" : "company_pool_receipt",
        occurredDate: isReversal
          ? formatDateOnly(receipt?.reversedAt, defaultDate)
          : formatDateOnly(receipt?.receivedOn, defaultDate),
        businessCode: code,
        projectId: null,
        projectName: "公司统筹资金池",
        summary: isReversal
          ? `统筹资金入账冲销${code ? ` · ${code}` : ""}`
          : `统筹资金入账（${categoryLabel}${sourceLabel ? `·${sourceLabel}` : ""}）${code ? ` · ${code}` : ""}`,
        payerName: isReversal ? accountName : payer,
        payeeName: isReversal ? payer : accountName,
        reason: isReversal
          ? (receipt?.reversalReason?.trim() || row.reason)
          : (receipt?.note?.trim() || receipt?.evidenceReference?.trim() || row.evidenceReference || row.reason),
        evidenceReference: receipt?.evidenceReference ?? row.evidenceReference,
        detailPath: receipt
          ? `/资金账户/统筹资金入账/${encodeURIComponent(receipt.id)}`
          : "/资金账户?tab=company-pool-receipts",
        detailActionLabel: receipt ? "查看原单" : "查看统筹资金入账"
      };
    }

    if (row.kind === "principal_return" || row.kind === "principal_return_reversal") {
      const isReversal = row.kind === "principal_return_reversal";
      const returnPay = principalPayByRegId.get(row.id);
      const app = returnPay ? principalAppById.get(returnPay.applicationId) : undefined;
      const projectId = app?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const contributor = app?.contributorName?.trim() || "原出资方";
      return {
        businessKind: isReversal ? "principal_return_reversal" : "principal_return",
        occurredDate: isReversal
          ? formatDateOnly(returnPay?.reversedAt ?? row.confirmedAt ?? row.createdAt, defaultDate)
          : formatDateOnly(returnPay?.paidOn, defaultDate),
        businessCode: null,
        projectId,
        projectName,
        summary: isReversal ? `本金归还冲销回补 · ${contributor}` : `本金归还 · ${contributor}`,
        payerName: isReversal ? contributor : accountName,
        payeeName: isReversal ? accountName : contributor,
        reason: isReversal
          ? (returnPay?.reversalReason?.trim() || row.reason)
          : (app?.reason?.trim() || returnPay?.evidenceReference?.trim() || row.reason),
        evidenceReference: returnPay?.evidenceReference ?? row.evidenceReference,
        detailPath: app ? `/垫资本金归还/${encodeURIComponent(app.id)}` : "/资金账户?tab=principal-returns",
        detailActionLabel: "查看归还申请"
      };
    }

    if (row.kind === "payment_refund") {
      const refund = refundByRegId.get(row.id);
      let code: string | null = null;
      let counterparty = "原收款方退款";
      let detailPath: string | null = null;
      let projectId = refund?.projectId ?? null;

      if (refund?.expenseClaimPaymentExecutionId) {
        const exec = expExecById.get(refund.expenseClaimPaymentExecutionId);
        const claim = exec ? expClaimById.get(exec.expenseClaimId) : undefined;
        code = claim?.code ?? null;
        counterparty = resolveExpensePayeeName(claim) || counterparty;
        projectId = claim?.projectId ?? projectId;
        detailPath = claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null;
      } else if (refund?.spotProcurementPaymentExecutionId) {
        const exec = spotExecById.get(refund.spotProcurementPaymentExecutionId);
        const payment = exec ? spotPaymentById.get(exec.paymentId) : undefined;
        code = payment?.code ?? null;
        counterparty = payment?.payeeNameSnapshot?.trim() || payment?.merchantNameSnapshot?.trim() || counterparty;
        projectId = payment?.projectId ?? projectId;
        detailPath = payment ? `/零星材料付款/${encodeURIComponent(payment.id)}` : null;
      } else if (refund?.paymentRequestId || refund?.paymentExecutionId) {
        const reqId = refund.paymentRequestId ?? (refund.paymentExecutionId ? contractExecById.get(refund.paymentExecutionId)?.paymentRequestId ?? null : null);
        const req = reqId ? paymentReqById.get(reqId) : undefined;
        const contract = req?.contractId ? contractById.get(req.contractId) : undefined;
        const affiliate = req?.affiliateContractFactId ? affiliateById.get(req.affiliateContractFactId) : undefined;
        code = req?.code ?? null;
        counterparty = contract?.counterparty || affiliate?.counterpartyName || counterparty;
        projectId = req?.projectId ?? projectId;
        detailPath = req ? `/付款管理/${encodeURIComponent(req.id)}` : null;
      }

      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      return {
        businessKind: "payment_refund",
        occurredDate: formatDateOnly(refund?.receivedAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `付款退款回补${code ? ` · ${code}` : ""}`,
        payerName: counterparty,
        payeeName: accountName,
        reason: refund?.reason?.trim() || row.reason,
        evidenceReference: cleanEvidenceReference(refund?.evidenceReference ?? row.evidenceReference, code),
        detailPath,
        detailActionLabel: detailPath ? "查看原单" : null
      };
    }

    if (row.kind === "payment_correction") {
      const corr = paymentCorrByRegId.get(row.id);
      const req = corr ? paymentReqById.get(corr.paymentRequestId) : undefined;
      const contract = req?.contractId ? contractById.get(req.contractId) : undefined;
      const affiliate = req?.affiliateContractFactId ? affiliateById.get(req.affiliateContractFactId) : undefined;
      const counterparty = contract?.counterparty || affiliate?.counterpartyName || "合同相对方";
      const code = req?.code ?? null;
      const projectId = corr?.projectId ?? req?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const isDebit = delta ? delta.lt(0) : (corr ? corr.amountDeltaCents > 0n : false);
      return {
        businessKind: "payment_correction",
        occurredDate: formatDateOnly(corr?.correctedPaidAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `付款更正变动${code ? ` · ${code}` : ""}`,
        payerName: isDebit ? accountName : counterparty,
        payeeName: isDebit ? counterparty : accountName,
        reason: corr?.correctionReason?.trim() || row.reason,
        evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
        detailPath: req ? `/付款管理/${encodeURIComponent(req.id)}` : null,
        detailActionLabel: req ? "查看原单" : null
      };
    }

    if (
      row.kind === "upward_remittance_receipt" ||
      row.kind === "upward_remittance_correction" ||
      row.kind === "upward_remittance_reversal"
    ) {
      const fact = upwardRemittanceByRegId.get(row.id);
      const addedSource = row.sources.find(source => source.previousSourceBatchId === null && source.projectId);
      const projectId = fact?.projectId ?? addedSource?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const contract = fact?.affiliateCompanyContractId
        ? affiliateCompanyContractById.get(fact.affiliateCompanyContractId)
        : undefined;
      const settlement = fact?.affiliateSettlementFactId
        ? affiliateSettlementById.get(fact.affiliateSettlementFactId)
        : undefined;
      const invoice = fact?.invoiceRecordId
        ? upwardInvoiceById.get(fact.invoiceRecordId)
        : undefined;
      const fallbackAffiliate = addedSource?.sourceName?.startsWith("施工企业工程款 · ")
        ? addedSource.sourceName.slice("施工企业工程款 · ".length).trim()
        : null;
      const constructionEnterprise =
        fact?.affiliateNameSnapshot?.trim() ||
        fact?.counterpartyName?.trim() ||
        fallbackAffiliate ||
        "施工企业";
      const refSummary = buildUpwardRemittanceReferenceSummary(contract, settlement, invoice);
      const businessCode = contract?.contractReference ?? null;
      const detailPath = projectId ? `/项目经营?projectId=${encodeURIComponent(projectId)}` : "/项目经营";
      const detailActionLabel = projectId ? "查看项目总览" : null;
      const evidenceReference =
        fact?.evidenceReference?.trim() ||
        cleanEvidenceReference(row.evidenceReference, businessCode);
      const occurredDate = formatDateOnly(fact?.occurredAt, defaultDate);

      if (row.kind === "upward_remittance_correction") {
        const diffLabel = delta !== null ? formatSignedYuanCompact(delta) : "0.00";
        return {
          businessKind: "upward_remittance_correction",
          occurredDate,
          businessCode,
          projectId,
          projectName,
          summary: `对上合同工程款更正（差额 ${diffLabel} 元）${refSummary ? ` · ${refSummary}` : ""}`,
          payerName: constructionEnterprise,
          payeeName: accountName,
          reason: fact?.description?.trim() || row.reason,
          evidenceReference,
          detailPath,
          detailActionLabel
        };
      }

      if (row.kind === "upward_remittance_reversal") {
        return {
          businessKind: "upward_remittance_reversal",
          occurredDate,
          businessCode,
          projectId,
          projectName,
          summary: `对上合同工程款冲减${refSummary ? ` · ${refSummary}` : ""}`,
          payerName: accountName,
          payeeName: constructionEnterprise,
          reason: fact?.description?.trim() || row.reason,
          evidenceReference,
          detailPath,
          detailActionLabel
        };
      }

      return {
        businessKind: "upward_remittance_receipt",
        occurredDate,
        businessCode,
        projectId,
        projectName,
        summary: `对上合同工程款到账${refSummary ? ` · ${refSummary}` : ""}`,
        payerName: constructionEnterprise,
        payeeName: accountName,
        reason: fact?.description?.trim() || row.reason,
        evidenceReference,
        detailPath,
        detailActionLabel
      };
    }

    if (
      row.kind === "owner_direct_receipt" ||
      row.kind === "owner_direct_correction" ||
      row.kind === "owner_direct_reversal"
    ) {
      const fact = upwardRemittanceByRegId.get(row.id);
      const addedSource = row.sources.find(source => source.previousSourceBatchId === null && source.projectId);
      const projectId = fact?.projectId ?? addedSource?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const fallbackOwner = addedSource?.sourceName?.startsWith("业主工程款 · ")
        ? addedSource.sourceName.slice("业主工程款 · ".length).trim()
        : null;
      const ownerName =
        fact?.counterpartyName?.trim() ||
        fallbackOwner ||
        "业主单位";
      const ownerAndProjectSummary = [ownerName, projectName].filter(Boolean).join(" · ");
      const detailPath = projectId
        ? `/项目经营?projectId=${encodeURIComponent(projectId)}&tab=operations`
        : "/项目经营";
      const detailActionLabel = projectId ? "查看项目收支" : null;
      const evidenceReference =
        fact?.evidenceReference?.trim() ||
        cleanEvidenceReference(row.evidenceReference, null);
      const occurredDate = formatDateOnly(fact?.occurredAt, defaultDate);

      if (row.kind === "owner_direct_correction") {
        const diffLabel = delta !== null ? formatSignedYuanCompact(delta) : "0.00";
        return {
          businessKind: "owner_direct_correction",
          occurredDate,
          businessCode: null,
          projectId,
          projectName,
          summary: `业主直接收款更正（差额 ${diffLabel} 元）${ownerAndProjectSummary ? ` · ${ownerAndProjectSummary}` : ""}`,
          payerName: ownerName,
          payeeName: accountName,
          reason: fact?.description?.trim() || row.reason,
          evidenceReference,
          detailPath,
          detailActionLabel
        };
      }

      if (row.kind === "owner_direct_reversal") {
        return {
          businessKind: "owner_direct_reversal",
          occurredDate,
          businessCode: null,
          projectId,
          projectName,
          summary: `业主直接收款冲减${ownerAndProjectSummary ? ` · ${ownerAndProjectSummary}` : ""}`,
          payerName: accountName,
          payeeName: ownerName,
          reason: fact?.description?.trim() || row.reason,
          evidenceReference,
          detailPath,
          detailActionLabel
        };
      }

      return {
        businessKind: "owner_direct_receipt",
        occurredDate,
        businessCode: null,
        projectId,
        projectName,
        summary: `业主直接工程款到账${ownerAndProjectSummary ? ` · ${ownerAndProjectSummary}` : ""}`,
        payerName: ownerName,
        payeeName: accountName,
        reason: fact?.description?.trim() || row.reason,
        evidenceReference,
        detailPath,
        detailActionLabel
      };
    }

    if (row.kind === "offline_backfill_payment" || row.kind === "offline_backfill_reversal") {
      const isReversal = row.kind === "offline_backfill_reversal";
      const rec = offlineBackfillByRegId.get(row.id);
      const typeLabelMap: Record<string, string> = {
        expense_reimbursement: "费用报销（线下补录）",
        incidental_expense: "无合同直接付款（线下补录）",
        spot_procurement_payment: "零星材料付款（线下补录）",
        employee_loan: "员工暂支放款（线下补录）"
      };
      const code = rec?.code ?? cleanEvidenceReference(row.evidenceReference, null);
      const projectId = rec?.projectId ?? null;
      const projectName = rec?.projectNameSnapshot ?? (projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常");
      const payee = resolveOfflineBackfillPayeeDisplay(rec);
      const baseSummary = rec ? `${typeLabelMap[rec.businessType] ?? "线下已付补录"} · ${rec.summary}` : "线下已付补录";
      return {
        businessKind: isReversal ? "offline_backfill_reversal" : "offline_backfill_payment",
        occurredDate: isReversal ? formatDateOnly(rec?.reversedAt, defaultDate) : formatDateOnly(rec?.paidOn, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: isReversal ? `冲销作废 · ${baseSummary}` : baseSummary,
        payerName: isReversal ? payee : accountName,
        payeeName: isReversal ? accountName : payee,
        reason: isReversal ? (rec?.reversalReason || row.reason) : (rec?.reason || row.reason),
        evidenceReference: rec?.offlineDocumentNo || code || row.evidenceReference,
        detailPath: rec ? `/线下已付补录/${encodeURIComponent(rec.id)}` : null,
        detailActionLabel: rec ? "查看原单" : null,
        offlineBackfillBusinessType: rec?.businessType ?? null
      };
    }

    if (
      row.kind === "company_transfer_out" ||
      row.kind === "company_transfer_in" ||
      row.kind === "company_transfer_out_reversal" ||
      row.kind === "company_transfer_in_reversal"
    ) {
      const exec = companyTransferExecByRegId.get(row.id);
      const transfer = exec ? companyTransferById.get(exec.transferId) : undefined;
      const parties = (transfer?.frozenParties ?? {}) as {
        source?: { name?: string };
        destination?: { name?: string };
      };
      const isOutflowKind = row.kind === "company_transfer_out" || row.kind === "company_transfer_out_reversal";
      const isReversal = row.kind === "company_transfer_out_reversal" || row.kind === "company_transfer_in_reversal";
      const srcName =
        (transfer ? companyNameById.get(transfer.sourceCompanyId) : undefined) ??
        parties.source?.name ??
        (exec ? accountNameById.get(exec.sourceAccountId) : undefined) ??
        (isOutflowKind ? accountName : "转出公司");
      const dstName =
        (transfer ? companyNameById.get(transfer.destinationCompanyId) : undefined) ??
        parties.destination?.name ??
        (exec ? accountNameById.get(exec.destinationAccountId) : undefined) ??
        (isOutflowKind ? "转入公司" : accountName);
      const projectId = isOutflowKind
        ? (transfer?.sourceProjectId ?? null)
        : (transfer?.destinationProjectId ?? null);
      const projectName = projectId
        ? (projectNameById.get(projectId) ?? "原登记项目")
        : "公司自有资金";
      const code = transfer?.code ?? null;
      const summaryMap: Record<string, string> = {
        company_transfer_out: `公司互转转出至 ${dstName}${code ? ` · ${code}` : ""}`,
        company_transfer_in: `公司互转转入自 ${srcName}${code ? ` · ${code}` : ""}`,
        company_transfer_out_reversal: `公司互转转出冲销（原转至 ${dstName}）${code ? ` · ${code}` : ""}`,
        company_transfer_in_reversal: `公司互转转入冲销（原转自 ${srcName}）${code ? ` · ${code}` : ""}`
      };
      const detailPath = transfer
        ? `/公司互转台账?recordId=${encodeURIComponent(transfer.id)}`
        : "/公司互转台账";
      return {
        businessKind: row.kind,
        occurredDate: isReversal
          ? formatDateOnly(exec?.reversedAt, defaultDate)
          : formatDateOnly(exec?.paidOn, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: summaryMap[row.kind],
        payerName: isReversal ? dstName : srcName,
        payeeName: isReversal ? srcName : dstName,
        reason: isReversal
          ? (exec?.reversalReason?.trim() || row.reason)
          : (transfer?.reason?.trim() || row.reason),
        evidenceReference: code ?? row.evidenceReference,
        detailPath,
        detailActionLabel: "查看互转单"
      };
    }

    if (row.kind === "principal_repayment_backfill" || row.kind === "principal_repayment_backfill_reversal") {
      const isReversal = row.kind === "principal_repayment_backfill_reversal";
      const rec = principalBackfillByRegId.get(row.id);
      const display = buildPrincipalRepaymentBackfillLedgerDisplay({
        record: rec,
        accountName,
        fallbackReason: row.reason,
        isReversal,
        isHistorical: false
      });
      return {
        businessKind: isReversal
          ? "principal_repayment_backfill_reversal"
          : "principal_repayment_backfill",
        occurredDate: isReversal
          ? formatDateOnly(rec?.reversedAt, defaultDate)
          : formatDateOnly(rec?.paidOn, defaultDate),
        businessCode: rec?.code ?? cleanEvidenceReference(row.evidenceReference, null),
        projectId: null,
        projectName: "按出资方滚动冲抵",
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec?.evidenceReference ?? cleanEvidenceReference(row.evidenceReference, null),
        detailPath: rec
          ? `/资金账户/已归还本金补录/${encodeURIComponent(rec.id)}`
          : "/资金账户?tab=principal-returns",
        detailActionLabel: rec ? "查看原单" : "查看待归还本金"
      };
    }

    if (row.kind === "bank_fee" || row.kind === "bank_fee_reversal") {
      const isReversal = row.kind === "bank_fee_reversal";
      const rec = bankFeeByRegId.get(row.id);
      const display = buildBankFeeLedgerDisplay({
        record: rec,
        accountName,
        fallbackReason: row.reason,
        isReversal,
        isHistorical: false
      });
      const nav = resolveBankFeeOriginNavigation(rec);
      return {
        businessKind: isReversal ? "bank_fee_reversal" : "bank_fee",
        occurredDate: isReversal
          ? formatDateOnly(rec?.reversedAt, defaultDate)
          : formatDateOnly(rec?.occurredOn, defaultDate),
        businessCode: rec?.code ?? cleanEvidenceReference(row.evidenceReference, null),
        projectId: null,
        projectName: BANK_FEE_COST_ATTRIBUTION_LABEL,
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec?.evidenceReference ?? cleanEvidenceReference(row.evidenceReference, null),
        detailPath: nav.detailPath,
        detailActionLabel: nav.detailActionLabel,
        ...(nav.paymentBatch ? { paymentBatch: nav.paymentBatch } : {})
      };
    }

    if (row.kind === "outbound_loan_disbursement" || row.kind === "outbound_loan_disbursement_reversal") {
      const isReversal = row.kind === "outbound_loan_disbursement_reversal";
      const disb = outboundLoanDisbByRegId.get(row.id);
      if (disb) {
        const parent = outboundLoanParentById.get(disb.outboundLoanId);
        const borrower = parent?.borrowerNameSnapshot?.trim() || "借款人";
        const projectId = parent?.projectId ?? null;
        const projectName = projectId
          ? (projectNameById.get(projectId) ?? parent?.projectNameSnapshot ?? "原登记项目")
          : "公司层面出借";
        const parentCodeSeg = parent?.code ? `（申请单 ${parent.code}）` : "";
        const summary = isReversal
          ? `冲销作废 · 对外出借放款 · 借款人：${borrower}${parentCodeSeg} · ${disb.code}`
          : `对外出借放款 · 借款人：${borrower}${parentCodeSeg} · ${disb.code}`;
        const reason = isReversal
          ? (disb.reversalReason?.trim() || row.reason)
          : ([parent?.reason?.trim(), disb.note?.trim(), disb.evidenceReference?.trim()].filter(Boolean).join("；") || row.reason);
        return {
          businessKind: isReversal ? "outbound_loan_disbursement_reversal" : "outbound_loan_disbursement",
          occurredDate: isReversal
            ? formatDateOnly(disb.reversedAt, defaultDate)
            : formatDateOnly(disb.paidOn, defaultDate),
          businessCode: disb.code || parent?.code || cleanEvidenceReference(row.evidenceReference, null),
          projectId,
          projectName,
          summary,
          payerName: isReversal ? borrower : accountName,
          payeeName: isReversal ? accountName : borrower,
          reason,
          evidenceReference: disb.evidenceReference?.trim() || cleanEvidenceReference(row.evidenceReference, null),
          detailPath: `/借款总台账/对外出借/${encodeURIComponent(disb.outboundLoanId)}`,
          detailActionLabel: "查看对外出借"
        };
      }
      const backfill = outboundLoanBackfillByRegId.get(row.id);
      if (backfill) {
        const borrower = backfill.borrowerNameSnapshot?.trim() || "借款人";
        const projectId = backfill.projectId ?? null;
        const projectName = projectId
          ? (projectNameById.get(projectId) ?? backfill.projectNameSnapshot ?? "原登记项目")
          : "公司层面出借";
        const summary = isReversal
          ? `冲销作废 · 补录已出借 · 借款人：${borrower} · ${backfill.code}`
          : `补录已出借 · 借款人：${borrower} · ${backfill.code}`;
        const reason = isReversal
          ? (backfill.reversalReason?.trim() || row.reason)
          : ([backfill.reason?.trim(), backfill.note?.trim(), backfill.evidenceReference?.trim()].filter(Boolean).join("；") || row.reason);
        return {
          businessKind: isReversal ? "outbound_loan_disbursement_reversal" : "outbound_loan_disbursement",
          occurredDate: isReversal
            ? formatDateOnly(backfill.reversedAt, defaultDate)
            : formatDateOnly(backfill.disbursedOn, defaultDate),
          businessCode: backfill.code || cleanEvidenceReference(row.evidenceReference, null),
          projectId,
          projectName,
          summary,
          payerName: isReversal ? borrower : accountName,
          payeeName: isReversal ? accountName : borrower,
          reason,
          evidenceReference: backfill.evidenceReference?.trim() || cleanEvidenceReference(row.evidenceReference, null),
          detailPath: `/借款总台账/补录已出借/${encodeURIComponent(backfill.id)}`,
          detailActionLabel: "查看补录已出借"
        };
      }
      return {
        businessKind: isReversal ? "outbound_loan_disbursement_reversal" : "outbound_loan_disbursement",
        occurredDate: defaultDate,
        businessCode: cleanEvidenceReference(row.evidenceReference, null),
        projectId: null,
        projectName: "公司层面出借",
        summary: isReversal ? "对外出借冲销回补" : "对外出借放款",
        payerName: isReversal ? "借款人" : accountName,
        payeeName: isReversal ? accountName : "借款人",
        reason: row.reason,
        evidenceReference: cleanEvidenceReference(row.evidenceReference, null),
        detailPath: "/借款总台账",
        detailActionLabel: "查看借款总台账"
      };
    }

    if (row.kind === "outbound_loan_repayment" || row.kind === "outbound_loan_repayment_reversal") {
      const isReversal = row.kind === "outbound_loan_repayment_reversal";
      const rec = outboundLoanRepayByRegId.get(row.id);
      const display = buildOutboundLoanRepaymentLedgerDisplay({
        record: rec,
        accountName,
        fallbackReason: row.reason,
        isReversal,
        isHistorical: false
      });
      const projectId = rec?.projectId ?? null;
      const projectName = projectId
        ? (projectNameById.get(projectId) ?? rec?.projectNameSnapshot ?? "原登记项目")
        : "按借款人滚动抵扣";
      return {
        businessKind: isReversal ? "outbound_loan_repayment_reversal" : "outbound_loan_repayment",
        occurredDate: isReversal
          ? formatDateOnly(rec?.reversedAt, defaultDate)
          : formatDateOnly(rec?.receivedOn, defaultDate),
        businessCode: rec?.code ?? cleanEvidenceReference(row.evidenceReference, null),
        projectId,
        projectName,
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec?.evidenceReference ?? cleanEvidenceReference(row.evidenceReference, null),
        detailPath: rec
          ? `/借款总台账/收回本金/${encodeURIComponent(rec.id)}`
          : "/借款总台账",
        detailActionLabel: rec ? "查看原单" : "查看借款总台账"
      };
    }

    if (row.kind === "temporary_contract_advance_payment") {
      const exec = tempAdvanceExecByRegId.get(row.id);
      const parent = exec ? tempAdvanceParentById.get(exec.temporaryAdvanceId) : undefined;
      const projectId = parent?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const payee = parent?.payeeNameSnapshot?.trim() || "暂付款收款方";
      const code = parent?.code ?? cleanEvidenceReference(row.evidenceReference, null);
      return {
        businessKind: "temporary_contract_advance_payment",
        occurredDate: formatDateOnly(exec?.paidAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `待补合同暂付款实付${code ? ` · ${code}` : ""}${parent?.expectedContractSummary ? ` · ${parent.expectedContractSummary}` : ""}`,
        payerName: formatPayerWithDebtor(
          accountName,
          scope.companyEntityId,
          parent?.payerCompanyEntityId ?? null,
          companyNameById
        ),
        payeeName: payee,
        reason: exec?.note?.trim() || row.reason || "待补合同暂付款实付",
        evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
        detailPath: parent ? `/待补合同暂付款/${encodeURIComponent(parent.id)}` : "/待补合同暂付款",
        detailActionLabel: "查看原单"
      };
    }

    if (row.kind === "temporary_contract_advance_refund") {
      const refRec = tempAdvanceRefundByRegId.get(row.id);
      const parent = refRec ? tempAdvanceParentById.get(refRec.temporaryAdvanceId) : undefined;
      const projectId = parent?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const payer = parent?.payeeNameSnapshot?.trim() || "退款退回方";
      const code = parent?.code ?? cleanEvidenceReference(row.evidenceReference, null);
      return {
        businessKind: "temporary_contract_advance_refund",
        occurredDate: formatDateOnly(refRec?.receivedAt, defaultDate),
        businessCode: code,
        projectId,
        projectName,
        summary: `待补合同暂付款退款回补${code ? ` · ${code}` : ""}`,
        payerName: payer,
        payeeName: accountName,
        reason: refRec?.reason?.trim() || row.reason || "待补合同暂付款退款回补",
        evidenceReference: cleanEvidenceReference(row.evidenceReference, code),
        detailPath: parent ? `/待补合同暂付款/${encodeURIComponent(parent.id)}` : "/待补合同暂付款",
        detailActionLabel: "查看原单"
      };
    }

    return {
      businessKind: "correction",
      occurredDate: defaultDate,
      businessCode: null,
      projectId: null,
      projectName: null,
      summary: row.reason || row.kind,
      payerName: "—",
      payeeName: accountName,
      reason: row.reason,
      evidenceReference: cleanEvidenceReference(row.evidenceReference, null),
      detailPath: null,
      detailActionLabel: null
    };
  };

  for (const scope of scopes) {
    const account = persisted.find(item => item.scopeKey === scope.scopeKey);
    if (!account) {
      ledgerEntriesByScope.set(scope.scopeKey, []);
      heldTransferAmountByScope.set(scope.scopeKey, "0.0000");
      continue;
    }

    const available = availableByAccount.get(account.id);
    const heldYuan = (available?.heldTransferAllocations ?? []).reduce(
      (sum, hold) => sum.plus(hold.amountYuan),
      new Decimal(0)
    );
    heldTransferAmountByScope.set(scope.scopeKey, heldYuan.toFixed(4));

    const regsAsc = [...account.registrations].sort((a, b) => a.version - b.version);
    const confirmedRegsAsc = regsAsc.filter(row => row.status === "confirmed");
    const nonConfirmedRegs = regsAsc.filter(row => row.status !== "confirmed");

    const accountFundings = contractFundings.filter(row => row.accountId === account.id);
    const notIncludedByBaseRegId = new Map<string, Array<(typeof accountFundings)[number]>>();
    const includedInOpeningFundings: Array<(typeof accountFundings)[number]> = [];

    for (const funding of accountFundings) {
      if (isOpeningIncludedTreatment(funding.openingTreatment)) {
        includedInOpeningFundings.push(funding);
      } else {
        const list = notIncludedByBaseRegId.get(funding.balanceRegistrationId) ?? [];
        list.push(funding);
        notIncludedByBaseRegId.set(funding.balanceRegistrationId, list);
      }
    }

    const sortFundingsAsc = (items: Array<(typeof accountFundings)[number]>) =>
      [...items].sort((a, b) => {
        const execA = contractExecById.get(a.executionId);
        const execB = contractExecById.get(b.executionId);
        const timeDiff = (execA?.createdAt?.getTime() ?? execA?.paidAt?.getTime() ?? 0)
          - (execB?.createdAt?.getTime() ?? execB?.paidAt?.getTime() ?? 0);
        return timeDiff !== 0 ? timeDiff : a.executionId.localeCompare(b.executionId);
      });

    const buildContractPaymentEntry = (
      funding: (typeof accountFundings)[number],
      affectsBalance: boolean,
      runningBalance: Prisma.Decimal | null,
      sequenceOrder: number
    ): FundAccountLedgerEntry | null => {
      const exec = contractExecById.get(funding.executionId);
      if (!exec) return null;
      const req = paymentReqById.get(exec.paymentRequestId);
      const contract = req?.contractId ? contractById.get(req.contractId) : undefined;
      const affiliate = req?.affiliateContractFactId ? affiliateById.get(req.affiliateContractFactId) : undefined;
      const projectId = req?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const totalAmountDecimal = centsToDecimal(exec.amountCents);
      const { allocations, cashCents, offsetCents } = resolveContractPaymentAmounts(
        funding.executionId,
        exec.amountCents,
        affectsBalance
      );
      const cashDecimal = centsToDecimal(cashCents);
      const negCashAmount = cashDecimal.neg();
      const code = req?.code ?? null;
      const contractTitle = contract?.name || affiliate?.externalContractReference || null;
      const counterparty = contract?.counterparty || affiliate?.counterpartyName || "合同相对方";
      const payer = formatPayerWithDebtor(
        scope.name,
        scope.companyEntityId,
        exec.companyEntityIdSnapshot,
        companyNameById
      );
      const reason = req?.paymentMatter?.trim()
        || req?.amountCalculationExplanation?.trim()
        || funding.openingReason?.trim()
        || "合同结算实际付款";
      const offsetSummaryNote = offsetCents > 0n
        ? `（实打现金 ¥${cashDecimal.toFixed(2)}，抵扣对外出借 ¥${centsToDecimal(offsetCents).toFixed(2)}）`
        : "";
      const sourceChanges: FundAccountLedgerSourceChange[] = allocations.map(alloc => {
        const batch = sourceBatchById.get(alloc.sourceBatchId);
        return {
          sourceStatus: batch?.sourceStatus === "known" ? "known" : "pending",
          sourceName: batch?.sourceName ?? null,
          projectStatus: batch?.projectStatus === "project" ? "project" : batch?.projectStatus === "company_daily" ? "company_daily" : "pending",
          projectId: batch?.projectId ?? null,
          projectName: batch ? resolveProjectLabel(batch.projectStatus, batch.projectId, projectNameById) : "原资金来源",
          changeYuan: signedYuan(centsToDecimal(alloc.amountCents).neg()),
          balanceAfterYuan: null
        };
      });
      return {
        id: `pay:${funding.executionId}`,
        entrySource: "contract_payment",
        registrationId: null,
        executionId: funding.executionId,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "contract_payment",
        businessKind: "contract_payment",
        businessKindLabel: BUSINESS_KIND_LABELS.contract_payment,
        status: "confirmed",
        statusLabel: affectsBalance ? "已生效" : "已含期初（不扣余额）",
        affectsBalance,
        includedInOpening: !affectsBalance,
        direction: !affectsBalance || cashDecimal.isZero() ? "none" : "outflow",
        changeYuan: affectsBalance ? signedYuan(negCashAmount) : null,
        originalAmountYuan: totalAmountDecimal.toFixed(4),
        balanceAfterYuan: affectsBalance && runningBalance !== null ? runningBalance.toFixed(4) : null,
        occurredDate: formatDateOnly(exec.paidAt, chinaDateOnly(exec.createdAt)),
        recordedAt: toIso(exec.createdAt),
        sequenceOrder,
        businessCode: code,
        projectId,
        projectName,
        summary: `合同付款${contractTitle ? ` · ${contractTitle}` : code ? ` · ${code}` : ""}${offsetSummaryNote}`,
        payerName: payer,
        payeeName: counterparty,
        reason,
        evidenceReference: cleanEvidenceReference(funding.openingEvidence, code),
        reconciliationNote: affectsBalance
          ? null
          : (funding.openingReason?.trim()
              ? `已含在期初余额内：${funding.openingReason.trim()}`
              : "已含在期初余额内（不扣余额）"),
        actorName: resolveUserName(exec.executedByUserId),
        confirmedByName: resolveUserName(exec.executedByUserId),
        confirmedAt: toIso(exec.createdAt),
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: req ? `/付款管理/${encodeURIComponent(req.id)}` : null,
        detailActionLabel: req ? "查看原单" : null,
        sourceChanges,
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      };
    };

    // Replay balance-affecting events chronologically to guarantee running balance continuity.
    const entriesAsc: FundAccountLedgerEntry[] = [];
    let sequence = 0;
    let runningBalance: Prisma.Decimal | null = null;
    let lastKnownRunningBalance: Prisma.Decimal | null = null;
    let prevConfirmedReg: PersistedRegistration | null = null;
    const activeUncoveredPayments = new Map<string, Prisma.Decimal>();
    const consumedFundingExecIds = new Set<string>();

    for (const reg of confirmedRegsAsc) {
      let delta: Prisma.Decimal | null = null;
      if (reg.kind === "opening") {
        runningBalance = reg.balanceYuan === null ? null : new Decimal(reg.balanceYuan.toFixed(4));
        if (runningBalance !== null) {
          lastKnownRunningBalance = runningBalance;
        }
        delta = null;
      } else if (reg.kind === "correction") {
        for (const coveredId of reg.coveredExecutionIds ?? []) {
          activeUncoveredPayments.delete(coveredId);
        }
        const uncoveredSum = [...activeUncoveredPayments.values()].reduce((sum, item) => sum.plus(item), new Decimal(0));
        const newBalance = reg.balanceYuan === null
          ? null
          : new Decimal(reg.balanceYuan.toFixed(4)).minus(uncoveredSum);
        const deltaBaseBalance = runningBalance ?? lastKnownRunningBalance;
        delta = deltaBaseBalance !== null && newBalance !== null ? newBalance.minus(deltaBaseBalance) : null;
        runningBalance = newBalance;
        if (newBalance !== null) {
          lastKnownRunningBalance = newBalance;
        }
      } else {
        const regBalance = reg.balanceYuan === null ? null : new Decimal(reg.balanceYuan.toFixed(4));
        const prevBalance = prevConfirmedReg?.balanceYuan == null ? null : new Decimal(prevConfirmedReg.balanceYuan.toFixed(4));
        if (regBalance !== null && prevBalance !== null) {
          delta = regBalance.minus(prevBalance);
        }
        const uncoveredSum = [...activeUncoveredPayments.values()].reduce((sum, item) => sum.plus(item), new Decimal(0));
        const nextRunningBalance: Prisma.Decimal | null = regBalance !== null
          ? regBalance.minus(uncoveredSum)
          : (runningBalance !== null && delta !== null ? runningBalance.plus(delta) : null);
        if (delta === null && nextRunningBalance !== null) {
          const deltaBaseBalance = runningBalance ?? lastKnownRunningBalance;
          if (deltaBaseBalance !== null) {
            delta = nextRunningBalance.minus(deltaBaseBalance);
          }
        }
        runningBalance = nextRunningBalance;
        if (runningBalance !== null) {
          lastKnownRunningBalance = runningBalance;
        }
      }

      const meta = buildRegistrationMetadata(account, scope, reg, delta);
      const direction: FundAccountLedgerDirection =
        reg.kind === "opening" || reg.kind === "correction"
          ? "baseline"
          : delta === null || delta.isZero()
            ? "none"
            : delta.gt(0)
              ? "inflow"
              : "outflow";

      entriesAsc.push({
        id: `reg:${reg.id}`,
        entrySource: "registration",
        registrationId: reg.id,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: reg.kind,
        businessKind: meta.businessKind,
        businessKindLabel: BUSINESS_KIND_LABELS[meta.businessKind],
        status: "confirmed",
        statusLabel: STATUS_LABELS.confirmed,
        affectsBalance: true,
        includedInOpening: false,
        direction,
        changeYuan: delta !== null ? signedYuan(delta) : null,
        originalAmountYuan: delta !== null ? delta.abs().toFixed(4) : null,
        balanceAfterYuan: runningBalance !== null ? runningBalance.toFixed(4) : null,
        occurredDate: meta.occurredDate,
        recordedAt: toIso(reg.confirmedAt ?? reg.createdAt),
        sequenceOrder: ++sequence,
        businessCode: meta.businessCode,
        projectId: meta.projectId,
        projectName: meta.projectName,
        summary: meta.summary,
        payerName: meta.payerName,
        payeeName: meta.payeeName,
        reason: meta.reason,
        evidenceReference: meta.evidenceReference,
        reconciliationNote: reg.reconciliationNote || null,
        actorName: actorName(reg.createdByUserId),
        confirmedByName: reg.confirmedByUserId ? actorName(reg.confirmedByUserId) : null,
        confirmedAt: reg.confirmedAt ? toIso(reg.confirmedAt) : null,
        reviewNote: reg.reviewNote ?? null,
        closeReason: reg.closeReason ?? null,
        closedByName: reg.closedByUserId ? actorName(reg.closedByUserId) : null,
        detailPath: meta.detailPath,
        detailActionLabel: meta.detailActionLabel,
        ...(meta.paymentBatch ? { paymentBatch: meta.paymentBatch } : {}),
        ...(meta.offlineBackfillBusinessType !== undefined
          ? { offlineBackfillBusinessType: meta.offlineBackfillBusinessType }
          : {}),
        sourceChanges: computeRegistrationSourceChanges(reg, prevConfirmedReg, projectNameById),
        coveredPaymentCount: (reg.coveredExecutionIds ?? []).length,
        approvalEvidence: reg.approvalInstanceId ? (approvalLogsByInstanceId.get(reg.approvalInstanceId) ?? []) : [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });

      prevConfirmedReg = reg;

      const attachedFundings = sortFundingsAsc(notIncludedByBaseRegId.get(reg.id) ?? []);
      for (const funding of attachedFundings) {
        consumedFundingExecIds.add(funding.executionId);
        const exec = contractExecById.get(funding.executionId);
        if (!exec) continue;
        const { cashCents } = resolveContractPaymentAmounts(funding.executionId, exec.amountCents, true);
        const amountDecimal = centsToDecimal(cashCents);
        activeUncoveredPayments.set(funding.executionId, amountDecimal);
        if (runningBalance !== null) {
          runningBalance = runningBalance.minus(amountDecimal);
        }
        if (lastKnownRunningBalance !== null) {
          lastKnownRunningBalance = lastKnownRunningBalance.minus(amountDecimal);
        }
        const entry = buildContractPaymentEntry(funding, true, runningBalance, ++sequence);
        if (entry) entriesAsc.push(entry);
      }
    }

    // Any remaining not_included contract payments whose base registration wasn't matched (defensive fallback)
    const orphanFundings = sortFundingsAsc(
      accountFundings.filter(row => !isOpeningIncludedTreatment(row.openingTreatment) && !consumedFundingExecIds.has(row.executionId))
    );
    for (const funding of orphanFundings) {
      const exec = contractExecById.get(funding.executionId);
      if (!exec) continue;
      const { cashCents } = resolveContractPaymentAmounts(funding.executionId, exec.amountCents, true);
      const amountDecimal = centsToDecimal(cashCents);
      activeUncoveredPayments.set(funding.executionId, amountDecimal);
      if (runningBalance !== null) {
        runningBalance = runningBalance.minus(amountDecimal);
      }
      if (lastKnownRunningBalance !== null) {
        lastKnownRunningBalance = lastKnownRunningBalance.minus(amountDecimal);
      }
      const entry = buildContractPaymentEntry(funding, true, runningBalance, ++sequence);
      if (entry) entriesAsc.push(entry);
    }

    // Add non-effective records (draft / pending_review / returned / withdrawn / abandoned / cancelled corrections)
    const hasPendingReview = nonConfirmedRegs.some(reg => reg.status === "pending_review");
    const latestConfirmedId = confirmedRegsAsc[confirmedRegsAsc.length - 1]?.id ?? null;
    for (const reg of nonConfirmedRegs) {
      const meta = buildRegistrationMetadata(account, scope, reg, null);
      const status = (
        reg.status === "draft" ||
        reg.status === "pending_review" ||
        reg.status === "returned" ||
        reg.status === "withdrawn" ||
        reg.status === "abandoned" ||
        reg.status === "cancelled"
      )
        ? reg.status
        : "pending_review";
      const canOperateCorrection = roles.some(role => role === "finance_staff" || role === "finance_director");
      const isOwnDraftCorrection = reg.kind === "correction" && status === "draft" && reg.createdByUserId === actorUserId && canOperateCorrection;
      entriesAsc.push({
        id: `reg:${reg.id}`,
        entrySource: "registration",
        registrationId: reg.id,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: reg.kind,
        businessKind: meta.businessKind,
        businessKindLabel: BUSINESS_KIND_LABELS[meta.businessKind],
        status,
        statusLabel: STATUS_LABELS[status] ?? status,
        affectsBalance: false,
        includedInOpening: false,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: reg.balanceYuan !== null ? new Decimal(reg.balanceYuan.toFixed(4)).toFixed(4) : null,
        balanceAfterYuan: reg.balanceYuan !== null ? new Decimal(reg.balanceYuan.toFixed(4)).toFixed(4) : null,
        occurredDate: meta.occurredDate,
        recordedAt: toIso(reg.createdAt),
        sequenceOrder: ++sequence,
        businessCode: meta.businessCode,
        projectId: meta.projectId,
        projectName: meta.projectName,
        summary: `${meta.summary}（拟核对余额 ${reg.balanceYuan !== null ? `¥${new Decimal(reg.balanceYuan.toFixed(4)).toFixed(2)}` : "未知"}）`,
        payerName: meta.payerName,
        payeeName: meta.payeeName,
        reason: meta.reason,
        evidenceReference: meta.evidenceReference,
        reconciliationNote: reg.reconciliationNote || null,
        actorName: actorName(reg.createdByUserId),
        confirmedByName: reg.confirmedByUserId ? actorName(reg.confirmedByUserId) : null,
        confirmedAt: reg.confirmedAt ? toIso(reg.confirmedAt) : null,
        reviewNote: reg.reviewNote ?? null,
        closeReason: reg.closeReason ?? null,
        closedByName: reg.closedByUserId ? actorName(reg.closedByUserId) : null,
        detailPath: null,
        detailActionLabel: null,
        sourceChanges: computeRegistrationSourceChanges(reg, null, projectNameById),
        coveredPaymentCount: (reg.coveredExecutionIds ?? []).length,
        approvalEvidence: reg.approvalInstanceId ? (approvalLogsByInstanceId.get(reg.approvalInstanceId) ?? []) : [],
        canConfirm: reviewable.has(reg.id),
        canWithdraw: validPending.has(reg.id) && reg.createdByUserId === actorUserId && canOperateCorrection,
        canEditDraft: isOwnDraftCorrection,
        canResubmit: isOwnDraftCorrection && !hasPendingReview && latestConfirmedId === reg.previousRegistrationId,
        canAbandon: isOwnDraftCorrection,
        pendingConfiguration: status === "pending_review" && !reviewerAvailable
      });
    }

    // Add included_in_opening historical contract payments (opt-in toggle on frontend, affectsBalance = false)
    for (const funding of sortFundingsAsc(includedInOpeningFundings)) {
      const entry = buildContractPaymentEntry(funding, false, null, ++sequence);
      if (entry) entriesAsc.push(entry);
    }

    // Add included_in_opening historical operational payments (BX / LXFY / LXFK, affectsBalance = false)
    const includedOperationalPayments = operationalPayments
      .filter(op => op.accountId === account.id && op.openingTreatment === "included_in_opening")
      .sort((a, b) => {
        const paidDiff = a.paidAt.getTime() - b.paidAt.getTime();
        if (paidDiff !== 0) return paidDiff;
        const createdDiff = (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
        return createdDiff !== 0 ? createdDiff : a.id.localeCompare(b.id);
      });
    for (const op of includedOperationalPayments) {
      const amountDecimal = centsToDecimal(op.amountCents);
      const occurredDate = formatDateOnly(op.paidAt, chinaDateOnly(op.createdAt ?? op.paidAt));
      const recordedAt = toIso(op.createdAt ?? op.paidAt);
      const openingNote = op.openingReason?.trim()
        ? `已含在当前核对余额内：${op.openingReason.trim()}`
        : "已含在当前核对余额内（仅核销原单与留存凭证，不重复扣减余额）";
      if (op.expenseExecutionId) {
        const exec = expExecById.get(op.expenseExecutionId);
        if (
          exec &&
          ((exec.status !== undefined && exec.status !== null && exec.status !== "confirmed") ||
            exec.reversedAt != null)
        ) {
          continue;
        }
        const claim = exec ? expClaimById.get(exec.expenseClaimId) : undefined;
        const batch = exec?.paymentBatchId ? expBatchById.get(exec.paymentBatchId) : undefined;
        const isIncidental = claim?.claimType === "incidental_expense";
        const businessKind: FundAccountLedgerBusinessKind = isIncidental ? "incidental_expense" : "expense_reimbursement";
        const projectId = claim?.projectId ?? op.projectId ?? null;
        const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
        const code = claim?.code ?? null;
        const payee = resolveExpensePayeeName(claim) || "收款人";
        const payer = formatPayerWithDebtor(scope.name, op.actualPayerCompanyId, op.originalDebtorCompanyId, companyNameById);
        const batchSummary = batch ? `批量合付 ${batch.code}（共${batch.claimCount}笔，合计${centsToDecimal(batch.totalAmountCents).toFixed(2)}元）` : null;
        const reasonParts = [claim?.reason?.trim(), exec?.note?.trim(), op.openingReason?.trim(), batchSummary].filter((item): item is string => Boolean(item));
        entriesAsc.push({
          id: `op-opening:${op.id}`,
          entrySource: "operational_payment",
          registrationId: null,
          executionId: op.expenseExecutionId,
          scopeKey: scope.scopeKey,
          accountName: scope.name,
          accountKind: scope.kind,
          kind: "operational_payment",
          businessKind,
          businessKindLabel: BUSINESS_KIND_LABELS[businessKind],
          status: "confirmed",
          statusLabel: "已含期初（不扣余额）",
          affectsBalance: false,
          includedInOpening: true,
          direction: "none",
          changeYuan: null,
          originalAmountYuan: amountDecimal.toFixed(4),
          balanceAfterYuan: null,
          occurredDate: formatDateOnly(exec?.paidAt ?? op.paidAt, occurredDate),
          recordedAt,
          sequenceOrder: ++sequence,
          businessCode: code,
          projectId,
          projectName,
          summary: `${BUSINESS_KIND_LABELS[businessKind]}${code ? ` · ${code}` : ""}${batch ? ` · 批次 ${batch.code}` : ""}`,
          payerName: payer,
          payeeName: payee,
          reason: [...new Set(reasonParts)].join("；") || "历史已付核销",
          evidenceReference: cleanEvidenceReference(op.openingEvidence, code),
          reconciliationNote: openingNote,
          actorName: resolveUserName(op.actorUserId),
          confirmedByName: resolveUserName(op.actorUserId),
          confirmedAt: recordedAt,
          reviewNote: null,
          closeReason: null,
          closedByName: null,
          detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
          detailActionLabel: claim ? "查看原单" : null,
          ...(batch ? {
            paymentBatch: {
              id: batch.id,
              code: batch.code,
              claimCount: batch.claimCount,
              totalAmountYuan: centsToDecimal(batch.totalAmountCents).toFixed(4)
            }
          } : {}),
          sourceChanges: [],
          coveredPaymentCount: 0,
          approvalEvidence: [],
          canConfirm: false,
          canWithdraw: false,
          pendingConfiguration: false
        });
      } else if (op.spotExecutionId) {
        const exec = spotExecById.get(op.spotExecutionId);
        if (exec && exec.voidedAt != null) {
          continue;
        }
        const payment = exec ? spotPaymentById.get(exec.paymentId) : undefined;
        const proc = payment ? spotProcById.get(payment.procurementId) : undefined;
        const projectId = payment?.projectId ?? op.projectId ?? null;
        const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
        const code = payment?.code ?? null;
        const payee = payment?.payeeNameSnapshot?.trim() || payment?.merchantNameSnapshot?.trim() || "零星供应商";
        const payer = formatPayerWithDebtor(
          scope.name,
          op.actualPayerCompanyId,
          op.originalDebtorCompanyId ?? payment?.originalDebtorCompanyId ?? null,
          companyNameById
        );
        const reasonParts = [
          payment?.paymentNote?.trim() || (proc ? `关联零星采购 ${proc.code}` : undefined),
          op.openingReason?.trim()
        ].filter((item): item is string => Boolean(item));
        entriesAsc.push({
          id: `op-opening:${op.id}`,
          entrySource: "operational_payment",
          registrationId: null,
          executionId: op.spotExecutionId,
          scopeKey: scope.scopeKey,
          accountName: scope.name,
          accountKind: scope.kind,
          kind: "operational_payment",
          businessKind: "spot_procurement_payment",
          businessKindLabel: BUSINESS_KIND_LABELS.spot_procurement_payment,
          status: "confirmed",
          statusLabel: "已含期初（不扣余额）",
          affectsBalance: false,
          includedInOpening: true,
          direction: "none",
          changeYuan: null,
          originalAmountYuan: amountDecimal.toFixed(4),
          balanceAfterYuan: null,
          occurredDate: formatDateOnly(exec?.paidAt ?? op.paidAt, occurredDate),
          recordedAt,
          sequenceOrder: ++sequence,
          businessCode: code,
          projectId,
          projectName,
          summary: `零星材料付款${code ? ` · ${code}` : ""}`,
          payerName: payer,
          payeeName: payee,
          reason: [...new Set(reasonParts)].join("；") || "零星材料历史已付核销",
          evidenceReference: cleanEvidenceReference(op.openingEvidence, code),
          reconciliationNote: openingNote,
          actorName: resolveUserName(op.actorUserId),
          confirmedByName: resolveUserName(op.actorUserId),
          confirmedAt: recordedAt,
          reviewNote: null,
          closeReason: null,
          closedByName: null,
          detailPath: payment ? `/零星材料付款/${encodeURIComponent(payment.id)}` : null,
          detailActionLabel: payment ? "查看原单" : null,
          sourceChanges: [],
          coveredPaymentCount: 0,
          approvalEvidence: [],
          canConfirm: false,
          canWithdraw: false,
          pendingConfiguration: false
        });
      }
    }

    // Add included_in_opening historical employee loan disbursements (JK, affectsBalance = false)
    const includedLoanEntries = loanEntries
      .filter(entry => entry.fundAccountId === account.id && entry.openingTreatment === "included_in_opening" && entry.entryType === "disbursement")
      .sort((a, b) => {
        const occurredDiff = a.occurredAt.getTime() - b.occurredAt.getTime();
        if (occurredDiff !== 0) return occurredDiff;
        const createdDiff = (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
        return createdDiff !== 0 ? createdDiff : a.id.localeCompare(b.id);
      });
    for (const entry of includedLoanEntries) {
      const loanAccount = loanAccountById.get(entry.loanAccountId);
      const claim = entry.sourceExpenseClaimId ? expClaimById.get(entry.sourceExpenseClaimId) : undefined;
      const projectId = claim?.projectId ?? loanAccount?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : "公司日常";
      const code = claim?.code ?? null;
      const borrower = resolveLoanBorrowerDisplay(loanAccount, claim);
      const amountDecimal = centsToDecimal(entry.amountCents);
      const recordedAt = toIso(entry.createdAt ?? entry.occurredAt);
      const reasonParts = [claim?.reason?.trim(), entry.note?.trim(), entry.openingReason?.trim()].filter((item): item is string => Boolean(item));
      entriesAsc.push({
        id: `loan-opening:${entry.id}`,
        entrySource: "employee_loan",
        registrationId: null,
        executionId: entry.id,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "employee_loan_disbursement",
        businessKind: "employee_loan_disbursement",
        businessKindLabel: BUSINESS_KIND_LABELS.employee_loan_disbursement,
        status: "confirmed",
        statusLabel: "已含期初（不扣余额）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: formatDateOnly(entry.occurredAt, chinaDateOnly(entry.createdAt ?? entry.occurredAt)),
        recordedAt,
        sequenceOrder: ++sequence,
        businessCode: code,
        projectId,
        projectName,
        summary: `员工暂支放款${code ? ` · ${code}` : ""}`,
        payerName: scope.name,
        payeeName: borrower,
        reason: [...new Set(reasonParts)].join("；") || "历史已放款暂支核销",
        evidenceReference: cleanEvidenceReference(entry.openingEvidence, code),
        reconciliationNote: entry.openingReason?.trim()
          ? `已含在当前核对余额内：${entry.openingReason.trim()}`
          : "已含在当前核对余额内（仅挂账员工暂支余额与留存凭证，不重复扣减余额）",
        actorName: resolveUserName(entry.createdByUserId),
        confirmedByName: resolveUserName(entry.createdByUserId),
        confirmedAt: recordedAt,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: claim ? `/费用与报销/${encodeURIComponent(claim.id)}` : null,
        detailActionLabel: claim ? "查看原单" : null,
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed offline paid backfill vouchers (opt-in toggle, affectsBalance = false)
    const includedOfflineBackfills = offlineBackfills
      .filter(rec => rec.accountId === account.id && rec.openingTreatment === "included_in_opening" && rec.status === "confirmed")
      .sort((a, b) => {
        const dateDiff = a.paidOn.localeCompare(b.paidOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime();
      });
    const offlineTypeLabelMap: Record<string, string> = {
      expense_reimbursement: "费用报销（线下补录）",
      incidental_expense: "无合同直接付款（线下补录）",
      spot_procurement_payment: "零星材料付款（线下补录）",
      employee_loan: "员工暂支放款（线下补录）"
    };
    for (const rec of includedOfflineBackfills) {
      const amountDecimal = centsToDecimal(rec.paidAmountCents);
      const projectName = rec.projectNameSnapshot ?? (rec.projectId ? (projectNameById.get(rec.projectId) ?? "原登记项目") : "公司日常");
      entriesAsc.push({
        id: `offline:${rec.id}`,
        entrySource: "offline_backfill",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "offline_backfill_payment",
        businessKind: "offline_backfill_payment",
        businessKindLabel: BUSINESS_KIND_LABELS.offline_backfill_payment,
        offlineBackfillBusinessType: rec.businessType,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.paidOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: rec.projectId,
        projectName,
        summary: `${offlineTypeLabelMap[rec.businessType] ?? "线下已付补录"} · ${rec.summary}`,
        payerName: scope.name,
        payeeName: resolveOfflineBackfillPayeeDisplay(rec),
        reason: rec.reason,
        evidenceReference: rec.offlineDocumentNo || rec.code,
        reconciliationNote: "历史支出已含在当前核对余额内，仅补录凭证与台账，不重复扣减当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/线下已付补录/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed project cash returns (opt-in toggle, affectsBalance = false)
    const includedCashReturns = cashReturns
      .filter(rec => rec.accountId === account.id && rec.openingTreatment === "included_in_opening" && rec.status === "confirmed")
      .sort((a, b) => {
        const dateDiff = a.receivedOn.localeCompare(b.receivedOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime();
      });
    for (const rec of includedCashReturns) {
      const amountDecimal = centsToDecimal(rec.netCashReceivedCents);
      const isPoolScope = rec.attributionScope === "company_pool" || !rec.projectId;
      const projectName = isPoolScope
        ? "多项目混池（公司统筹）"
        : (rec.projectId ? (projectNameById.get(rec.projectId) ?? "原登记项目") : "原登记项目");
      const counterparty = rec.counterpartyName?.trim()
        || rec.linkedCompanyNameSnapshot?.trim()
        || projectName
        || "项目回流方";
      const reason = [rec.contractNameSnapshot?.trim(), rec.note?.trim()].filter(Boolean).join("；") || rec.evidenceReference;
      entriesAsc.push({
        id: `cash-return:${rec.id}`,
        entrySource: "cash_return",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "cash_return_receipt",
        businessKind: "cash_return_receipt",
        businessKindLabel: BUSINESS_KIND_LABELS.cash_return_receipt,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.receivedOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: rec.projectId,
        projectName,
        summary: `${isPoolScope ? "多项目混池现金回流" : "项目现金回流"} · ${rec.code}`,
        payerName: counterparty,
        payeeName: scope.name,
        reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史回流已含在当前核对余额内，仅补录凭证与项目成本调整，不重复增加当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/资金账户/项目现金回流/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed advance receipts (opt-in toggle, affectsBalance = false)
    const includedAdvanceReceipts = advanceReceipts
      .filter(rec => rec.accountId === account.id && rec.openingTreatment === "included_in_opening" && rec.status === "confirmed")
      .sort((a, b) => {
        const dateDiff = a.receivedOn.localeCompare(b.receivedOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime();
      });
    for (const rec of includedAdvanceReceipts) {
      const amountDecimal = new Decimal(rec.amountYuan.toFixed(4));
      const companyOwned = companyOwnedByReceiptId.get(rec.id);
      const projectName = rec.projectId ? (projectNameById.get(rec.projectId) ?? "原登记项目") : "公司日常";
      const contributor = rec.contributorNameSnapshot?.trim() || (companyOwned ? scope.name : "出资方待核对");
      const repaymentSuffix = rec.historicalRepaymentStatus === "full"
        ? "（接管前已全额还清，仅留档）"
        : rec.historicalRepaymentStatus === "partial"
          ? `（接管前已归还 ¥${new Decimal(rec.historicalRepaidYuan.toFixed(4)).toFixed(2)}，仅余款进入待还本金）`
          : "";
      entriesAsc.push({
        id: `advance:${rec.id}`,
        entrySource: "advance_receipt",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "advance_receipt",
        businessKind: "advance_receipt",
        businessKindLabel: BUSINESS_KIND_LABELS.advance_receipt,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.receivedOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: rec.projectId,
        projectName,
        summary: `${companyOwned ? "公司自有本金到账" : "项目垫资到账"} · ${rec.code}`,
        payerName: contributor,
        payeeName: scope.name,
        reason: rec.note?.trim() || rec.evidenceReference,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: `历史垫资已含在当前核对余额内，不重复增加当前余额${repaymentSuffix}`,
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/资金账户/垫资借款/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed non-operating incomes (opt-in toggle, affectsBalance = false)
    const includedNonOperatingIncomes = nonOperatingIncomes
      .filter(rec => rec.accountId === account.id && rec.openingTreatment === "included_in_opening" && rec.status === "confirmed")
      .sort((a, b) => {
        const dateDiff = a.receivedOn.localeCompare(b.receivedOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime();
      });
    for (const rec of includedNonOperatingIncomes) {
      const amountDecimal = centsToDecimal(rec.amountCents);
      const projectName = rec.projectNameSnapshot
        ?? (rec.projectId ? (projectNameById.get(rec.projectId) ?? "原登记项目") : "公司日常");
      const categoryLabel = nonOperatingIncomeCategoryLabel(rec.incomeCategory);
      entriesAsc.push({
        id: `non-operating-income:${rec.id}`,
        entrySource: "non_operating_income",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "non_operating_income_receipt",
        businessKind: "non_operating_income",
        businessKindLabel: BUSINESS_KIND_LABELS.non_operating_income,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.receivedOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: rec.projectId,
        projectName,
        summary: `营业外收入（${categoryLabel}） · ${rec.code}`,
        payerName: rec.payerName,
        payeeName: scope.name,
        reason: rec.note?.trim() || rec.evidenceReference,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史营业外收入已含在当前核对余额内，仅补录凭证与项目盈亏台账，不重复增加当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/资金账户/营业外收入/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed company pool receipts (opt-in toggle, affectsBalance = false)
    const includedCompanyPoolReceipts = companyPoolReceipts
      .filter(rec => rec.accountId === account.id && rec.openingTreatment === "included_in_opening" && rec.status === "confirmed")
      .sort((a, b) => {
        const dateDiff = a.receivedOn.localeCompare(b.receivedOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime();
      });
    for (const rec of includedCompanyPoolReceipts) {
      const amountDecimal = centsToDecimal(rec.amountCents);
      const categoryLabel = companyPoolReceiptCategoryLabel(rec.receiptCategory);
      entriesAsc.push({
        id: `company-pool-receipt:${rec.id}`,
        entrySource: "company_pool_receipt",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "company_pool_receipt",
        businessKind: "company_pool_receipt",
        businessKindLabel: BUSINESS_KIND_LABELS.company_pool_receipt,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.receivedOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: null,
        projectName: "公司统筹资金池",
        summary: `统筹资金入账（${categoryLabel}·${rec.sourceLabel}） · ${rec.code}`,
        payerName: rec.payerName,
        payeeName: scope.name,
        reason: rec.note?.trim() || rec.evidenceReference,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史老项目回款/公司统筹资金已含在当前核对余额内，仅补录留痕，不重复增加当前余额，不计入系统内新项目利润",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/资金账户/统筹资金入账/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed upward contract remittances & self-operated owner direct receipts (opt-in toggle, affectsBalance = false)
    const includedUpwardRemittances = upwardRemittances
      .filter(rec =>
        rec.fundOpeningTreatment === "included_in_opening" &&
        rec.status === "confirmed" &&
        !rec.fundRegistrationId &&
        (
          rec.fundAccountId === account.id ||
          (rec.fundAccountId == null && Boolean(account.companyEntityId) && rec.companyEntityId === account.companyEntityId)
        )
      )
      .sort((a, b) => {
        const timeDiff = a.occurredAt.getTime() - b.occurredAt.getTime();
        if (timeDiff !== 0) return timeDiff;
        return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedUpwardRemittances) {
      const amountDecimal = centsToDecimal(rec.amountCents);
      const projectName = projectNameById.get(rec.projectId) ?? "原登记项目";
      const isHistoricalReversal = rec.entryKind === "reversal" || rec.effectDirection === "decrease";
      const isHistoricalCorrection = rec.entryKind === "correction";

      if (rec.factType === "owner_payment_to_company") {
        const ownerName = rec.counterpartyName?.trim() || "业主单位";
        const ownerAndProjectSummary = [ownerName, projectName].filter(Boolean).join(" · ");
        const businessKind: FundAccountLedgerBusinessKind = isHistoricalReversal
          ? "owner_direct_reversal"
          : isHistoricalCorrection
            ? "owner_direct_correction"
            : "owner_direct_receipt";
        const summaryPrefix = isHistoricalReversal
          ? "业主直接收款冲减（已含期初）"
          : isHistoricalCorrection
            ? "业主直接收款更正（已含期初）"
            : "业主直接工程款到账";

        entriesAsc.push({
          id: `owner-direct:${rec.id}`,
          entrySource: "owner_direct_receipt",
          registrationId: null,
          executionId: null,
          scopeKey: scope.scopeKey,
          accountName: scope.name,
          accountKind: scope.kind,
          kind: businessKind,
          businessKind,
          businessKindLabel: BUSINESS_KIND_LABELS[businessKind],
          status: "confirmed",
          statusLabel: isHistoricalReversal ? "已含核对余额（历史冲减）" : "已含核对余额（不重复增加）",
          affectsBalance: false,
          includedInOpening: true,
          direction: "none",
          changeYuan: null,
          originalAmountYuan: amountDecimal.toFixed(4),
          balanceAfterYuan: null,
          occurredDate: formatDateOnly(rec.occurredAt, chinaDateOnly(rec.createdAt)),
          recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
          sequenceOrder: ++sequence,
          businessCode: null,
          projectId: rec.projectId,
          projectName,
          summary: `${summaryPrefix}${ownerAndProjectSummary ? ` · ${ownerAndProjectSummary}` : ""}`,
          payerName: isHistoricalReversal ? scope.name : ownerName,
          payeeName: isHistoricalReversal ? ownerName : scope.name,
          reason: rec.description?.trim() || rec.evidenceReference?.trim() || "核对日前已含期初业主直接工程款",
          evidenceReference: rec.evidenceReference?.trim() || null,
          reconciliationNote: "历史业主直接工程款已含在当前核对余额内，仅记项目经营与业主收款台账，不重复增加当前余额",
          actorName: resolveUserName(rec.recordedByUserId),
          confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
          confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
          reviewNote: null,
          closeReason: null,
          closedByName: null,
          detailPath: `/项目经营?projectId=${encodeURIComponent(rec.projectId)}&tab=operations`,
          detailActionLabel: "查看项目收支",
          sourceChanges: [],
          coveredPaymentCount: 0,
          approvalEvidence: [],
          canConfirm: false,
          canWithdraw: false,
          pendingConfiguration: false
        });
        continue;
      }

      const contract = rec.affiliateCompanyContractId
        ? affiliateCompanyContractById.get(rec.affiliateCompanyContractId)
        : undefined;
      const settlement = rec.affiliateSettlementFactId
        ? affiliateSettlementById.get(rec.affiliateSettlementFactId)
        : undefined;
      const invoice = rec.invoiceRecordId
        ? upwardInvoiceById.get(rec.invoiceRecordId)
        : undefined;
      const constructionEnterprise =
        rec.affiliateNameSnapshot?.trim() ||
        rec.counterpartyName?.trim() ||
        "施工企业";
      const refSummary = buildUpwardRemittanceReferenceSummary(contract, settlement, invoice);
      const businessCode = contract?.contractReference ?? null;
      const businessKind: FundAccountLedgerBusinessKind = isHistoricalReversal
        ? "upward_remittance_reversal"
        : isHistoricalCorrection
          ? "upward_remittance_correction"
          : "upward_remittance_receipt";
      const summaryPrefix = isHistoricalReversal
        ? "对上合同工程款冲减（已含期初）"
        : isHistoricalCorrection
          ? "对上合同工程款更正（已含期初）"
          : "对上合同工程款到账";

      entriesAsc.push({
        id: `upward:${rec.id}`,
        entrySource: "upward_remittance",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: businessKind,
        businessKind,
        businessKindLabel: BUSINESS_KIND_LABELS[businessKind],
        status: "confirmed",
        statusLabel: isHistoricalReversal ? "已含核对余额（历史冲减）" : "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: formatDateOnly(rec.occurredAt, chinaDateOnly(rec.createdAt)),
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode,
        projectId: rec.projectId,
        projectName,
        summary: `${summaryPrefix}${refSummary ? ` · ${refSummary}` : ""}`,
        payerName: isHistoricalReversal ? scope.name : constructionEnterprise,
        payeeName: isHistoricalReversal ? constructionEnterprise : scope.name,
        reason: rec.description?.trim() || rec.evidenceReference?.trim() || "核对日前已含期初对上合同工程款",
        evidenceReference: rec.evidenceReference?.trim() || businessCode,
        reconciliationNote: "历史对上合同工程款已含在当前核对余额内，仅记项目经营与对上台账，不重复增加当前余额",
        actorName: resolveUserName(rec.recordedByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/项目经营?projectId=${encodeURIComponent(rec.projectId)}`,
        detailActionLabel: "查看项目总览",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed principal repayment backfills (opt-in toggle, affectsBalance = false)
    const includedPrincipalBackfills = principalRepaymentBackfills
      .filter(
        rec =>
          rec.accountId === account.id &&
          rec.openingTreatment === "included_in_opening" &&
          rec.paymentChannel !== "external_channel" &&
          rec.status === "confirmed"
      )
      .sort((a, b) => {
        const dateDiff = a.paidOn.localeCompare(b.paidOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedPrincipalBackfills) {
      const amountDecimal = new Decimal(rec.amountYuan.toFixed(4));
      const display = buildPrincipalRepaymentBackfillLedgerDisplay({
        record: rec,
        accountName: scope.name,
        fallbackReason: rec.evidenceReference,
        isReversal: false,
        isHistorical: true
      });
      entriesAsc.push({
        id: `principal-backfill:${rec.id}`,
        entrySource: "principal_repayment_backfill",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "principal_repayment_backfill",
        businessKind: "principal_repayment_backfill",
        businessKindLabel: BUSINESS_KIND_LABELS.principal_repayment_backfill,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.paidOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: null,
        projectName: "按出资方滚动冲抵",
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史已归还本金（不动余额）已含在当前核对余额内，仅记出资方滚动本金台账，不重复扣减当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/资金账户/已归还本金补录/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed bank fees (opt-in toggle, affectsBalance = false)
    const includedBankFees = bankFees
      .filter(
        rec =>
          rec.accountId === account.id &&
          rec.openingTreatment === "included_in_opening" &&
          rec.status === "confirmed"
      )
      .sort((a, b) => {
        const dateDiff = a.occurredOn.localeCompare(b.occurredOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedBankFees) {
      const amountDecimal = centsToDecimal(rec.amountCents);
      const display = buildBankFeeLedgerDisplay({
        record: rec,
        accountName: scope.name,
        fallbackReason: rec.evidenceReference,
        isReversal: false,
        isHistorical: true
      });
      const nav = resolveBankFeeOriginNavigation(rec);
      entriesAsc.push({
        id: `bank-fee:${rec.id}`,
        entrySource: "bank_fee",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "bank_fee",
        businessKind: "bank_fee",
        businessKindLabel: BUSINESS_KIND_LABELS.bank_fee,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.occurredOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId: null,
        projectName: BANK_FEE_COST_ATTRIBUTION_LABEL,
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "核对日前已含期初银行手续费，不重复扣减当前余额，归属公司日常财务费用",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: nav.detailPath,
        detailActionLabel: nav.detailActionLabel,
        ...(nav.paymentBatch ? { paymentBatch: nav.paymentBatch } : {}),
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed outbound loan backfills (opt-in toggle, affectsBalance = false)
    const includedOutboundLoanBackfills = outboundLoanBackfills
      .filter(
        rec =>
          rec.accountId === account.id &&
          rec.entryMode === "backfill" &&
          rec.openingTreatment === "included_in_opening" &&
          rec.fundingChannel !== "external_channel" &&
          rec.status === "confirmed"
      )
      .sort((a, b) => {
        const dateDiff = (a.disbursedOn ?? "").localeCompare(b.disbursedOn ?? "");
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedOutboundLoanBackfills) {
      const amountDecimal = new Decimal(rec.amountYuan.toFixed(4));
      const borrower = rec.borrowerNameSnapshot?.trim() || "借款人";
      const projectId = rec.projectId ?? null;
      const projectName = projectId
        ? (projectNameById.get(projectId) ?? rec.projectNameSnapshot ?? "原登记项目")
        : "公司层面出借";
      const reason = [rec.reason?.trim(), rec.note?.trim(), rec.evidenceReference?.trim()].filter(Boolean).join("；")
        || "历史已出借补录";
      entriesAsc.push({
        id: `outbound-loan-backfill:${rec.id}`,
        entrySource: "outbound_loan",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "outbound_loan_disbursement",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: BUSINESS_KIND_LABELS.outbound_loan_disbursement,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.disbursedOn ?? formatDateOnly(rec.createdAt, chinaDateOnly(rec.createdAt)),
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId,
        projectName,
        summary: `历史补录已出借（不动余额） · 借款人：${borrower} · ${rec.code}`,
        payerName: scope.name,
        payeeName: borrower,
        reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史已出借补录（不动余额）已含在当前核对余额内，仅记对外出借台账，不重复扣减当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/借款总台账/补录已出借/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看补录已出借",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed outbound loan approval disbursements (opt-in toggle, affectsBalance = false)
    const includedOutboundLoanDisbursements = outboundLoanDisbursements
      .filter(
        rec =>
          rec.accountId === account.id &&
          rec.openingTreatment === "included_in_opening" &&
          rec.status === "confirmed"
      )
      .sort((a, b) => {
        const dateDiff = a.paidOn.localeCompare(b.paidOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedOutboundLoanDisbursements) {
      const amountDecimal = new Decimal(rec.amountYuan.toFixed(4));
      const parent = outboundLoanParentById.get(rec.outboundLoanId);
      const borrower = parent?.borrowerNameSnapshot?.trim() || "借款人";
      const projectId = parent?.projectId ?? null;
      const projectName = projectId
        ? (projectNameById.get(projectId) ?? parent?.projectNameSnapshot ?? "原登记项目")
        : "公司层面出借";
      const parentCodeSeg = parent?.code ? `（申请单 ${parent.code}）` : "";
      const reason = [parent?.reason?.trim(), rec.note?.trim(), rec.evidenceReference?.trim()].filter(Boolean).join("；")
        || "历史对外出借放款";
      entriesAsc.push({
        id: `outbound-loan-disb:${rec.id}`,
        entrySource: "outbound_loan",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "outbound_loan_disbursement",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: BUSINESS_KIND_LABELS.outbound_loan_disbursement,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复扣减）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.paidOn,
        recordedAt: toIso(rec.executedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId,
        projectName,
        summary: `历史对外出借放款（不动余额） · 借款人：${borrower}${parentCodeSeg} · ${rec.code}`,
        payerName: scope.name,
        payeeName: borrower,
        reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "核对日前对外出借放款（不动余额）已含在当前核对余额内，不重复扣减当前余额",
        actorName: resolveUserName(rec.executedByUserId),
        confirmedByName: resolveUserName(rec.executedByUserId),
        confirmedAt: toIso(rec.executedAt ?? rec.createdAt),
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/借款总台账/对外出借/${encodeURIComponent(rec.outboundLoanId)}`,
        detailActionLabel: "查看对外出借",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening confirmed outbound loan repayments (opt-in toggle, affectsBalance = false)
    const includedOutboundLoanRepayments = outboundLoanRepayments
      .filter(
        rec =>
          rec.accountId === account.id &&
          rec.openingTreatment === "included_in_opening" &&
          rec.receiptChannel !== "external_channel" &&
          rec.status === "confirmed"
      )
      .sort((a, b) => {
        const dateDiff = a.receivedOn.localeCompare(b.receivedOn);
        return dateDiff !== 0 ? dateDiff : a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      });
    for (const rec of includedOutboundLoanRepayments) {
      const amountDecimal = new Decimal(rec.amountYuan.toFixed(4));
      const display = buildOutboundLoanRepaymentLedgerDisplay({
        record: rec,
        accountName: scope.name,
        fallbackReason: rec.evidenceReference,
        isReversal: false,
        isHistorical: true
      });
      const projectId = rec.projectId ?? null;
      const projectName = projectId
        ? (projectNameById.get(projectId) ?? rec.projectNameSnapshot ?? "原登记项目")
        : "按借款人滚动抵扣";
      entriesAsc.push({
        id: `outbound-loan-repayment:${rec.id}`,
        entrySource: "outbound_loan_repayment",
        registrationId: null,
        executionId: null,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "outbound_loan_repayment",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: BUSINESS_KIND_LABELS.outbound_loan_repayment,
        status: "confirmed",
        statusLabel: "已含核对余额（不重复增加）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: rec.receivedOn,
        recordedAt: toIso(rec.confirmedAt ?? rec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: rec.code,
        projectId,
        projectName,
        summary: display.summary,
        payerName: display.payerName,
        payeeName: display.payeeName,
        reason: display.reason,
        evidenceReference: rec.evidenceReference,
        reconciliationNote: "历史收回出借本金（不动余额）已含在当前核对余额内，仅记借款人滚动抵扣台账，不重复增加当前余额",
        actorName: resolveUserName(rec.createdByUserId),
        confirmedByName: rec.confirmedByUserId ? resolveUserName(rec.confirmedByUserId) : null,
        confirmedAt: rec.confirmedAt ? toIso(rec.confirmedAt) : null,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: `/借款总台账/收回本金/${encodeURIComponent(rec.id)}`,
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Add included_in_opening historical temporary contract advance executions (opt-in toggle, affectsBalance = false)
    const includedTempAdvances = tempAdvanceExecutions
      .filter(
        exec =>
          exec.accountId === account.id &&
          exec.openingTreatment === "included_in_opening" &&
          !exec.fundRegistrationId
      )
      .sort((a, b) => {
        const paidDiff = a.paidAt.getTime() - b.paidAt.getTime();
        return paidDiff !== 0 ? paidDiff : a.id.localeCompare(b.id);
      });
    for (const exec of includedTempAdvances) {
      const parent = tempAdvanceParentById.get(exec.temporaryAdvanceId);
      const projectId = parent?.projectId ?? null;
      const projectName = projectId ? (projectNameById.get(projectId) ?? "原登记项目") : null;
      const code = parent?.code ?? null;
      const payee = parent?.payeeNameSnapshot?.trim() || "暂付款收款方";
      const amountDecimal = centsToDecimal(exec.amountCents);
      entriesAsc.push({
        id: `temp-advance-opening:${exec.id}`,
        entrySource: "temporary_contract_advance",
        registrationId: null,
        executionId: exec.id,
        scopeKey: scope.scopeKey,
        accountName: scope.name,
        accountKind: scope.kind,
        kind: "temporary_contract_advance_payment",
        businessKind: "temporary_contract_advance_payment",
        businessKindLabel: BUSINESS_KIND_LABELS.temporary_contract_advance_payment,
        status: "confirmed",
        statusLabel: "已含期初（不扣余额）",
        affectsBalance: false,
        includedInOpening: true,
        direction: "none",
        changeYuan: null,
        originalAmountYuan: amountDecimal.toFixed(4),
        balanceAfterYuan: null,
        occurredDate: formatDateOnly(exec.paidAt, chinaDateOnly(exec.createdAt)),
        recordedAt: toIso(exec.createdAt),
        sequenceOrder: ++sequence,
        businessCode: code,
        projectId,
        projectName,
        summary: `待补合同暂付款实付${code ? ` · ${code}` : ""}${parent?.expectedContractSummary ? ` · ${parent.expectedContractSummary}` : ""}`,
        payerName: formatPayerWithDebtor(
          scope.name,
          scope.companyEntityId,
          parent?.payerCompanyEntityId ?? null,
          companyNameById
        ),
        payeeName: payee,
        reason: exec.note?.trim() || "核对日前已含期初待补合同暂付款",
        evidenceReference: code,
        reconciliationNote: "已含在当前核对余额内（仅记录暂付款实付，不重复扣减账户余额）",
        actorName: resolveUserName(exec.executedByUserId),
        confirmedByName: resolveUserName(exec.executedByUserId),
        confirmedAt: toIso(exec.createdAt),
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: parent ? `/待补合同暂付款/${encodeURIComponent(parent.id)}` : "/待补合同暂付款",
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      });
    }

    // Return newest-first per account (for effective entries, strictly reverse sequenceOrder)
    const sortedDesc = [...entriesAsc].sort((a, b) => {
      if (a.affectsBalance && b.affectsBalance) {
        return b.sequenceOrder - a.sequenceOrder;
      }
      const timeDiff = new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime();
      return timeDiff !== 0 ? timeDiff : b.sequenceOrder - a.sequenceOrder;
    });

    ledgerEntriesByScope.set(scope.scopeKey, sortedDesc);
  }

  return { ledgerEntriesByScope, heldTransferAmountByScope };
}
