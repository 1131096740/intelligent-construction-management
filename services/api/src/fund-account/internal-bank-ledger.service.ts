import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { excelExportConcurrencyGate } from "../common/concurrency-gate";
import {
  applyExcelBufferWatermark,
  watermarkExportedExcelBuffer
} from "../common/export-watermark";
import type { WatermarkActor } from "../common/pdf-watermark";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  buildFundAccountHistoryDetails,
  type FundAccountLedgerEntry
} from "./fund-account-history-details";
import { parseFundLedgerYuanToTenThousandths } from "./fund-account-ledger-excel";
import {
  buildInternalBankLedgerWorkbookBuffer,
  formatInternalBankExportFileName
} from "./internal-bank-ledger-excel";
import {
  QueryInternalBankLedgerDto,
  QueryInternalBankProjectFlowsDto
} from "./internal-bank-ledger.dto";

export const INTERNAL_BANK_LEDGER_READ_ROLE_KEYS: readonly RoleKey[] = [
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

export const INTERNAL_BANK_CALIBER_NOTE =
  "口径说明：本表以各资金账户核对确认余额为物理实盘基准，仅汇总核对日后实时动余额的业务收支（已含期初历史记录不重复计入，合同实付仅计实打现金扣减额、不含对外出借抵扣）；各项目期间净头寸 = 实收进池 − 从池实付，综合净头寸 = 期初归属 + 期间净头寸；物理资金实盘总余额与内部头寸总和（项目头寸 + 公司日常 + 外部借入/出借 + 公司统筹池）实时勾稽，非零差额如实列明原因。";

export type InternalBankPositionStatus = "surplus" | "deficit" | "balanced";

export interface InternalBankPhysicalAccountItem {
  scopeKey: string;
  accountName: string;
  accountKind: "company" | "public_cash";
  companyEntityId: string | null;
  active: boolean;
  hasOpening: boolean;
  asOfDate: string | null;
  confirmedBalanceYuan: string | null;
  heldTransferAmountYuan: string;
  custodianLabel: string;
}

export interface InternalBankProjectPositionItem {
  projectId: string;
  projectCode: string | null;
  projectName: string;
  isActive: boolean;
  operatingMode: string | null;
  openingAttributedYuan: string;
  inflowYuan: string;
  outflowYuan: string;
  netPositionYuan: string;
  netPositionStatus: InternalBankPositionStatus;
  netPositionStatusLabel: string;
  comprehensivePositionYuan: string;
  comprehensivePositionStatus: InternalBankPositionStatus;
  comprehensivePositionStatusLabel: string;
  flowCount: number;
  inflowCount: number;
  outflowCount: number;
  lastOccurredDate: string | null;
}

export interface InternalBankPoolComponentSummary {
  projectsOpeningAttributedTotalYuan: string;
  projectsInflowTotalYuan: string;
  projectsOutflowTotalYuan: string;
  projectsNetPositionTotalYuan: string;
  projectsComprehensiveTotalYuan: string;
  companyDailyInflowYuan: string;
  companyDailyOutflowYuan: string;
  companyDailyNetYuan: string;
  companyDailyFlowCount: number;
  externalBorrowingInflowYuan: string;
  externalBorrowingRepaidYuan: string;
  externalBorrowingNetYuan: string;
  externalBorrowingFlowCount: number;
  outboundAndEmployeeLendingDisbursedYuan: string;
  outboundAndEmployeeLendingRepaidYuan: string;
  outboundAndEmployeeLendingUncollectedYuan: string;
  outboundAndEmployeeLendingPoolEffectYuan: string;
  outboundAndEmployeeLendingFlowCount: number;
  borrowingAndLendingPoolEffectYuan: string;
  openingUnallocatedPoolYuan: string;
  openingCompanyDailyYuan: string;
  companyPoolReceiptsNetYuan: string;
  companyPoolCashReturnsNetYuan: string;
  balanceCorrectionDeltaYuan: string;
  companyPoolAndUnallocatedTotalYuan: string;
}

export interface InternalBankReconciliationSummary {
  physicalTotalBalanceYuan: string;
  sumOfAllInternalPositionsYuan: string;
  reconciliationDiffYuan: string;
  isBalanced: boolean;
  statusLabel: string;
  inTransitTransferHeldYuan: string;
  interAccountTransferNetDeltaYuan: string;
  unknownBalanceAccountNames: string[];
  diffReasons: string[];
}

export interface InternalBankProjectFlowItem {
  id: string;
  occurredDate: string;
  recordedAt: string;
  accountScopeKey: string;
  accountName: string;
  businessKind: string;
  businessKindLabel: string;
  flowCategory: "inflow" | "outflow";
  signedChangeYuan: string;
  originalAmountYuan: string | null;
  businessCode: string | null;
  summary: string;
  payerName: string;
  payeeName: string;
  reason: string;
  evidenceReference: string | null;
  actorName: string;
  detailPath: string | null;
  detailActionLabel: string | null;
}

export interface InternalBankLedgerResponse {
  generatedAt: string;
  asOfDate: string | null;
  filters: {
    asOfDate: string | null;
    keyword: string;
    onlyWithPosition: boolean;
  };
  physicalAccounts: InternalBankPhysicalAccountItem[];
  physicalTotalBalanceYuan: string;
  projects: InternalBankProjectPositionItem[];
  totalProjectCount: number;
  filteredProjectCount: number;
  surplusProjectCount: number;
  surplusTotalYuan: string;
  deficitProjectCount: number;
  deficitTotalYuan: string;
  poolComponents: InternalBankPoolComponentSummary;
  reconciliation: InternalBankReconciliationSummary;
  caliberNote: string;
}

export interface InternalBankProjectFlowsResponse {
  asOfDate: string | null;
  project: InternalBankProjectPositionItem;
  flows: InternalBankProjectFlowItem[];
  totalCount: number;
}

export interface InternalBankProjectionSourceInput {
  amountYuan: string | Prisma.Decimal;
  projectStatus: string;
  projectId: string | null;
}

export interface InternalBankProjectionRegistrationInput {
  id: string;
  version: number;
  kind: string;
  status: string;
  asOfDate: string;
  balanceYuan: string | Prisma.Decimal | null;
  sources: InternalBankProjectionSourceInput[];
}

export interface InternalBankProjectionAccountInput {
  scopeKey: string;
  accountName: string;
  accountKind: "company" | "public_cash";
  companyEntityId: string | null;
  active: boolean;
  custodianLabel: string;
  /** 当前实盘可用余额（已扣减未覆盖合同实付及在途转款）；无期初或未知余额时为 null */
  liveAvailableBalanceYuan: string | null;
  /** 当前在途转款冻结金额（>= 0） */
  heldTransferAmountYuan: string;
  registrations: InternalBankProjectionRegistrationInput[];
  ledgerEntries: FundAccountLedgerEntry[];
}

export interface InternalBankProjectionProjectInput {
  id: string;
  code: string | null;
  name: string;
  isActive: boolean;
  operatingMode: string | null;
}

export interface ProjectInternalBankLedgerInput {
  accounts: readonly InternalBankProjectionAccountInput[];
  projects: readonly InternalBankProjectionProjectInput[];
  asOfDate?: string | null;
  keyword?: string;
  onlyWithPosition?: boolean;
  now?: Date;
}

export interface ProjectedInternalBankDataset {
  response: InternalBankLedgerResponse;
  allProjectsById: Map<string, InternalBankProjectPositionItem>;
  flowsByProjectId: Map<string, InternalBankProjectFlowItem[]>;
}

const TEN_THOUSAND = 10000n;
const HUNDRED = 100n;

export function formatInternalBankYuan(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / TEN_THOUSAND;
  const fracPart = abs % TEN_THOUSAND;
  const prefix = negative ? "-" : "";
  if (fracPart % HUNDRED === 0n) {
    return `${prefix}${intPart.toString()}.${(fracPart / HUNDRED).toString().padStart(2, "0")}`;
  }
  return `${prefix}${intPart.toString()}.${fracPart.toString().padStart(4, "0")}`;
}

export function formatInternalBankYuanWithSign(units: bigint): string {
  if (units > 0n) return `+${formatInternalBankYuan(units)}`;
  return formatInternalBankYuan(units);
}

function toUnits(value: string | Prisma.Decimal | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === "string" ? value : value.toFixed(4);
  return parseFundLedgerYuanToTenThousandths(raw);
}

function toUnitsOrZero(value: string | Prisma.Decimal | null | undefined): bigint {
  return toUnits(value) ?? 0n;
}

function resolvePositionStatus(units: bigint): {
  status: InternalBankPositionStatus;
  label: string;
} {
  if (units > 0n) {
    return { status: "surplus", label: "存池结余（+）" };
  }
  if (units < 0n) {
    return { status: "deficit", label: "占用资金池（-）" };
  }
  return { status: "balanced", label: "收支平衡" };
}

function parseOptionalAsOfDate(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new BadRequestException("截止日期须为 YYYY-MM-DD 格式");
  }
  try {
    if (chinaDateOnly(`${trimmed}T00:00:00+08:00`) !== trimmed) {
      throw new BadRequestException("截止日期不是有效的日历日期");
    }
  } catch {
    throw new BadRequestException("截止日期不是有效的日历日期");
  }
  return trimmed;
}

function parseOptionalBoolean(raw: string | boolean | undefined, label: string): boolean {
  if (raw === undefined || raw === null || raw === "") return false;
  if (typeof raw === "boolean") return raw;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "" || normalized === "false" || normalized === "0") return false;
  if (normalized === "true" || normalized === "1") return true;
  throw new BadRequestException(`${label}参数格式不正确`);
}

function formatMoneyDisplayForReason(units: bigint): string {
  const abs = units < 0n ? -units : units;
  const yuanNumber = Number(abs) / 10000;
  const formatted = Number.isFinite(yuanNumber)
    ? yuanNumber.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    : formatInternalBankYuan(abs);
  return `${units < 0n ? "-" : ""}¥${formatted}`;
}

type EntryBucket =
  | { kind: "skip_baseline" }
  | { kind: "balance_correction" }
  | { kind: "inter_account_transfer" }
  | { kind: "external_borrowing"; side: "inflow" | "repaid" }
  | { kind: "outbound_lending"; side: "disbursed" | "repaid" }
  | { kind: "company_pool_receipt" }
  | { kind: "company_pool_cash_return" }
  | { kind: "company_daily"; side: "inflow" | "outflow" }
  | { kind: "project"; projectId: string; side: "inflow" | "outflow" };

function isCompanyPoolReceiptEntry(entry: FundAccountLedgerEntry): boolean {
  const rawKind = (entry.kind ?? "").trim();
  const rawBusinessKind = (entry.businessKind as string) ?? "";
  return (
    rawKind === "company_pool_receipt" ||
    rawKind === "company_pool_receipt_reversal" ||
    rawKind.startsWith("company_pool_") ||
    rawBusinessKind === "company_pool_receipt" ||
    rawBusinessKind === "company_pool_receipt_reversal" ||
    rawBusinessKind.startsWith("company_pool_")
  );
}

function classifyLedgerEntry(
  entry: FundAccountLedgerEntry,
  baselineRegistrationId: string | null
): EntryBucket {
  // 1. Baseline registration itself (opening, or first correction when opening balance was unknown)
  if (
    entry.businessKind === "opening" ||
    (baselineRegistrationId && entry.registrationId === baselineRegistrationId)
  ) {
    return { kind: "skip_baseline" };
  }

  // 2. Phase 2 company pool receipts (CompanyPoolReceipt / reversal, checked before correction fallback)
  if (isCompanyPoolReceiptEntry(entry)) {
    return { kind: "company_pool_receipt" };
  }

  // 3. Subsequent balance reconciliation corrections
  if (entry.businessKind === "correction") {
    return { kind: "balance_correction" };
  }

  // 4. Internal inter-account transfers (net 0 across the group pool when both legs confirmed)
  if (
    entry.businessKind === "transfer_in" ||
    entry.businessKind === "transfer_out" ||
    entry.businessKind === "company_transfer_out" ||
    entry.businessKind === "company_transfer_in" ||
    entry.businessKind === "company_transfer_out_reversal" ||
    entry.businessKind === "company_transfer_in_reversal"
  ) {
    return { kind: "inter_account_transfer" };
  }

  // 5. External borrowing (post_opening_add advances & principal returns/backfills)
  if (entry.businessKind === "advance_receipt" || entry.businessKind === "advance_reversal") {
    return { kind: "external_borrowing", side: "inflow" };
  }
  if (
    entry.businessKind === "principal_return" ||
    entry.businessKind === "principal_return_reversal" ||
    entry.businessKind === "principal_repayment_backfill" ||
    entry.businessKind === "principal_repayment_backfill_reversal"
  ) {
    return { kind: "external_borrowing", side: "repaid" };
  }

  // 6. Outbound loans & employee temporary loans
  if (
    entry.businessKind === "outbound_loan_disbursement" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.businessKind === "employee_loan_disbursement"
  ) {
    return { kind: "outbound_lending", side: "disbursed" };
  }
  if (
    entry.businessKind === "outbound_loan_repayment" ||
    entry.businessKind === "outbound_loan_repayment_reversal" ||
    entry.businessKind === "employee_loan_repayment" ||
    entry.businessKind === "employee_loan_repayment_reversal"
  ) {
    return { kind: "outbound_lending", side: "repaid" };
  }
  if (
    entry.businessKind === "offline_backfill_payment" ||
    entry.businessKind === "offline_backfill_reversal"
  ) {
    const isEmployeeLoanBackfill =
      entry.offlineBackfillBusinessType !== undefined
        ? entry.offlineBackfillBusinessType === "employee_loan"
        : entry.summary.startsWith("员工暂支放款（线下补录）") ||
          entry.summary.startsWith("冲销作废 · 员工暂支放款（线下补录）");
    if (isEmployeeLoanBackfill) {
      return { kind: "outbound_lending", side: "disbursed" };
    }
  }

  // 7. Bank fees always belong to company daily expenses
  if (entry.businessKind === "bank_fee" || entry.businessKind === "bank_fee_reversal") {
    return { kind: "company_daily", side: "outflow" };
  }

  // 8. Cash returns: project-scoped -> project inflow; unattributed/company_pool -> company pool ④
  if (
    entry.businessKind === "cash_return_receipt" ||
    entry.businessKind === "cash_return_reversal"
  ) {
    if (entry.projectId) {
      return { kind: "project", projectId: entry.projectId, side: "inflow" };
    }
    return { kind: "company_pool_cash_return" };
  }

  // 9. Operating receipts & refunds
  if (
    entry.businessKind === "owner_direct_receipt" ||
    entry.businessKind === "owner_direct_correction" ||
    entry.businessKind === "owner_direct_reversal" ||
    entry.businessKind === "upward_remittance_receipt" ||
    entry.businessKind === "upward_remittance_correction" ||
    entry.businessKind === "upward_remittance_reversal" ||
    entry.businessKind === "non_operating_income" ||
    entry.businessKind === "non_operating_income_reversal" ||
    entry.businessKind === "payment_refund" ||
    entry.businessKind === "temporary_contract_advance_refund"
  ) {
    if (entry.projectId) {
      return { kind: "project", projectId: entry.projectId, side: "inflow" };
    }
    return { kind: "company_daily", side: "inflow" };
  }

  // 10. Operating disbursements & payment corrections
  if (
    entry.businessKind === "contract_payment" ||
    entry.businessKind === "expense_reimbursement" ||
    entry.businessKind === "expense_payment_reversal" ||
    entry.businessKind === "incidental_expense" ||
    entry.businessKind === "spot_procurement_payment" ||
    entry.businessKind === "offline_backfill_payment" ||
    entry.businessKind === "offline_backfill_reversal" ||
    entry.businessKind === "temporary_contract_advance_payment" ||
    entry.businessKind === "payment_correction"
  ) {
    if (entry.projectId) {
      return { kind: "project", projectId: entry.projectId, side: "outflow" };
    }
    return { kind: "company_daily", side: "outflow" };
  }

  // Defensive fallback for any unrecognized future balance-affecting kind
  return { kind: "company_pool_receipt" };
}

interface MutableProjectAccumulator {
  projectId: string;
  projectCode: string | null;
  projectName: string;
  isActive: boolean;
  operatingMode: string | null;
  openingAttributedUnits: bigint;
  inflowUnits: bigint;
  outflowUnits: bigint;
  flowCount: number;
  inflowCount: number;
  outflowCount: number;
  lastOccurredDate: string | null;
  flows: Array<InternalBankProjectFlowItem & { sequenceOrder: number }>;
}

/**
 * 纯读侧确定性聚合投影：《集团资金池与项目内部银行总表》。
 *
 * 恒等式（当无在途冻结转款、无跨日截断互转差、所有账户余额均已核对确认时，差额严格等于 0.00）：
 * 物理资金实盘总余额 === ① 各项目综合净头寸（期初归属 + 期间收支）
 *                     + ② 公司日常收支净额
 *                     + ③ 外部借入净未还 − 对外出借/员工暂支净未收
 *                     + ④ 公司统筹池与期初未分配基准余额（含统筹收款/回流与余额核对调整）
 */
export function projectInternalBankLedger(
  input: ProjectInternalBankLedgerInput
): ProjectedInternalBankDataset {
  const now = input.now ?? new Date();
  const todayChina = chinaDateOnly(now);
  const asOfDate = input.asOfDate?.trim() || null;
  const keyword = input.keyword?.trim() ?? "";
  const onlyWithPosition = Boolean(input.onlyWithPosition);
  const useLiveBalances = !asOfDate;
  const applyHeldTransfers = useLiveBalances || asOfDate >= todayChina;

  const projectMetaById = new Map<string, InternalBankProjectionProjectInput>();
  for (const project of input.projects) {
    projectMetaById.set(project.id, project);
  }

  const projectAccById = new Map<string, MutableProjectAccumulator>();
  const ensureProjectAcc = (
    projectId: string,
    fallbackName?: string | null
  ): MutableProjectAccumulator => {
    const existing = projectAccById.get(projectId);
    if (existing) return existing;
    const meta = projectMetaById.get(projectId);
    const created: MutableProjectAccumulator = {
      projectId,
      projectCode: meta?.code ?? null,
      projectName: meta?.name ?? fallbackName ?? "原登记项目",
      isActive: meta?.isActive ?? false,
      operatingMode: meta?.operatingMode ?? null,
      openingAttributedUnits: 0n,
      inflowUnits: 0n,
      outflowUnits: 0n,
      flowCount: 0,
      inflowCount: 0,
      outflowCount: 0,
      lastOccurredDate: null,
      flows: []
    };
    projectAccById.set(projectId, created);
    return created;
  };

  // Pre-seed all active projects so every active project has a row even with 0 activity
  for (const project of input.projects) {
    if (project.isActive) {
      ensureProjectAcc(project.id);
    }
  }

  // Pool accumulators (all in 1e-4 yuan bigint units)
  let physicalTotalUnits = 0n;
  let inTransitTransferHeldUnits = 0n;
  let interAccountTransferNetDeltaUnits = 0n;

  let companyDailyInflowUnits = 0n;
  let companyDailyOutflowUnits = 0n;
  let companyDailyFlowCount = 0;

  let externalBorrowingInflowUnits = 0n;
  let externalBorrowingRepaidUnits = 0n;
  let externalBorrowingFlowCount = 0;

  let lendingDisbursedUnits = 0n;
  let lendingRepaidUnits = 0n;
  let lendingFlowCount = 0;

  let openingUnallocatedPoolUnits = 0n;
  let openingCompanyDailyUnits = 0n;
  let companyPoolReceiptsNetUnits = 0n;
  let companyPoolCashReturnsNetUnits = 0n;
  let balanceCorrectionDeltaUnits = 0n;

  const unknownBalanceAccountNames: string[] = [];
  const physicalAccounts: InternalBankPhysicalAccountItem[] = [];

  for (const account of input.accounts) {
    const confirmedRegsAsc = [...account.registrations]
      .filter((reg) => reg.status === "confirmed")
      .sort((a, b) => a.version - b.version);

    const latestConfirmedReg = confirmedRegsAsc[confirmedRegsAsc.length - 1] ?? null;
    const baselineReg =
      confirmedRegsAsc.find((reg) => toUnits(reg.balanceYuan) !== null) ?? null;

    // Exclude inactive companies that have never been opened and hold no money
    const liveBalanceUnits = toUnits(account.liveAvailableBalanceYuan);
    if (
      !account.active &&
      !baselineReg &&
      (liveBalanceUnits === null || liveBalanceUnits === 0n)
    ) {
      continue;
    }

    const heldUnits = applyHeldTransfers ? toUnitsOrZero(account.heldTransferAmountYuan) : 0n;

    // Check if account was opened on or before asOfDate
    const openedOnOrBeforeCutoff =
      baselineReg !== null && (!asOfDate || baselineReg.asOfDate <= asOfDate);

    if (!openedOnOrBeforeCutoff) {
      if (!baselineReg) {
        unknownBalanceAccountNames.push(account.accountName);
      }
      physicalAccounts.push({
        scopeKey: account.scopeKey,
        accountName: account.accountName,
        accountKind: account.accountKind,
        companyEntityId: account.companyEntityId,
        active: account.active,
        hasOpening: Boolean(latestConfirmedReg) && !asOfDate,
        asOfDate: latestConfirmedReg?.asOfDate ?? null,
        confirmedBalanceYuan: null,
        heldTransferAmountYuan: formatInternalBankYuan(0n),
        custodianLabel: account.custodianLabel
      });
      continue;
    }

    // 1. Baseline attribution from initial baseline registration sources
    const baselineTotalUnits = toUnits(baselineReg.balanceYuan) ?? 0n;
    let baselineSourcesSumUnits = 0n;
    for (const source of baselineReg.sources) {
      const sourceUnits = toUnitsOrZero(source.amountYuan);
      baselineSourcesSumUnits += sourceUnits;
      if (source.projectStatus === "project" && source.projectId) {
        const acc = ensureProjectAcc(source.projectId);
        acc.openingAttributedUnits += sourceUnits;
      } else if (source.projectStatus === "company_daily") {
        openingCompanyDailyUnits += sourceUnits;
      } else {
        openingUnallocatedPoolUnits += sourceUnits;
      }
    }
    const baselineRemainderUnits = baselineTotalUnits - baselineSourcesSumUnits;
    if (baselineRemainderUnits !== 0n) {
      openingUnallocatedPoolUnits += baselineRemainderUnits;
    }

    // 2. Replay confirmed balance-affecting entries after baseline (strictly excluding includedInOpening)
    let accountReplayUnits = baselineTotalUnits;
    let latestIncludedDate = baselineReg.asOfDate;

    const effectiveEntriesAsc = [...account.ledgerEntries]
      .filter(
        (entry) =>
          entry.status === "confirmed" &&
          entry.affectsBalance &&
          !entry.includedInOpening
      )
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder);

    for (const entry of effectiveEntriesAsc) {
      if (asOfDate && entry.occurredDate > asOfDate) {
        continue;
      }
      const bucket = classifyLedgerEntry(entry, baselineReg.id);
      if (bucket.kind === "skip_baseline") {
        continue;
      }
      let deltaUnits = toUnits(entry.changeYuan);
      if (deltaUnits === null && bucket.kind === "balance_correction") {
        const afterUnits = toUnits(entry.balanceAfterYuan);
        if (afterUnits !== null) {
          deltaUnits = afterUnits - accountReplayUnits;
        }
      }
      if (deltaUnits === null) {
        continue;
      }

      accountReplayUnits += deltaUnits;
      if (entry.occurredDate > latestIncludedDate) {
        latestIncludedDate = entry.occurredDate;
      }

      switch (bucket.kind) {
        case "balance_correction":
          balanceCorrectionDeltaUnits += deltaUnits;
          break;
        case "inter_account_transfer":
          interAccountTransferNetDeltaUnits += deltaUnits;
          break;
        case "external_borrowing":
          externalBorrowingFlowCount += 1;
          if (bucket.side === "inflow") {
            externalBorrowingInflowUnits += deltaUnits;
          } else {
            externalBorrowingRepaidUnits += -deltaUnits;
          }
          break;
        case "outbound_lending":
          lendingFlowCount += 1;
          if (bucket.side === "disbursed") {
            lendingDisbursedUnits += -deltaUnits;
          } else {
            lendingRepaidUnits += deltaUnits;
          }
          break;
        case "company_pool_receipt":
          companyPoolReceiptsNetUnits += deltaUnits;
          break;
        case "company_pool_cash_return":
          companyPoolCashReturnsNetUnits += deltaUnits;
          break;
        case "company_daily":
          companyDailyFlowCount += 1;
          if (bucket.side === "inflow") {
            companyDailyInflowUnits += deltaUnits;
          } else {
            companyDailyOutflowUnits += -deltaUnits;
          }
          break;
        case "project": {
          const acc = ensureProjectAcc(bucket.projectId, entry.projectName);
          acc.flowCount += 1;
          if (bucket.side === "inflow") {
            acc.inflowUnits += deltaUnits;
            acc.inflowCount += 1;
          } else {
            acc.outflowUnits += -deltaUnits;
            acc.outflowCount += 1;
          }
          if (!acc.lastOccurredDate || entry.occurredDate > acc.lastOccurredDate) {
            acc.lastOccurredDate = entry.occurredDate;
          }
          acc.flows.push({
            id: entry.id,
            occurredDate: entry.occurredDate,
            recordedAt: entry.recordedAt,
            accountScopeKey: entry.scopeKey,
            accountName: entry.accountName,
            businessKind: entry.businessKind,
            businessKindLabel: entry.businessKindLabel,
            flowCategory: bucket.side,
            signedChangeYuan: formatInternalBankYuanWithSign(deltaUnits),
            originalAmountYuan:
              entry.originalAmountYuan !== null
                ? formatInternalBankYuan(toUnitsOrZero(entry.originalAmountYuan))
                : null,
            businessCode: entry.businessCode,
            summary: entry.summary,
            payerName: entry.payerName,
            payeeName: entry.payeeName,
            reason: entry.reason,
            evidenceReference: entry.evidenceReference,
            actorName: entry.actorName,
            detailPath: entry.detailPath,
            detailActionLabel: entry.detailActionLabel,
            sequenceOrder: entry.sequenceOrder
          });
          break;
        }
      }
    }

    // Determine physical balance for this account (live uses exact availableRegisteredBalance)
    let accountPhysicalUnits: bigint | null;
    if (useLiveBalances) {
      accountPhysicalUnits = liveBalanceUnits;
      if (accountPhysicalUnits === null) {
        unknownBalanceAccountNames.push(account.accountName);
      }
    } else {
      accountPhysicalUnits = accountReplayUnits - heldUnits;
    }

    if (accountPhysicalUnits !== null) {
      physicalTotalUnits += accountPhysicalUnits;
    }
    inTransitTransferHeldUnits += heldUnits;

    physicalAccounts.push({
      scopeKey: account.scopeKey,
      accountName: account.accountName,
      accountKind: account.accountKind,
      companyEntityId: account.companyEntityId,
      active: account.active,
      hasOpening: true,
      asOfDate: useLiveBalances
        ? (latestConfirmedReg?.asOfDate ?? baselineReg.asOfDate)
        : latestIncludedDate,
      confirmedBalanceYuan:
        accountPhysicalUnits !== null
          ? formatInternalBankYuan(accountPhysicalUnits)
          : null,
      heldTransferAmountYuan: formatInternalBankYuan(heldUnits),
      custodianLabel: account.custodianLabel
    });
  }

  // Finalize project positions & totals
  let projectsOpeningAttributedTotalUnits = 0n;
  let projectsInflowTotalUnits = 0n;
  let projectsOutflowTotalUnits = 0n;
  let projectsNetPositionTotalUnits = 0n;
  let projectsComprehensiveTotalUnits = 0n;
  let surplusProjectCount = 0;
  let surplusTotalUnits = 0n;
  let deficitProjectCount = 0;
  let deficitTotalUnits = 0n;

  const allProjects: InternalBankProjectPositionItem[] = [];
  const allProjectsById = new Map<string, InternalBankProjectPositionItem>();
  const flowsByProjectId = new Map<string, InternalBankProjectFlowItem[]>();

  for (const acc of projectAccById.values()) {
    const netUnits = acc.inflowUnits - acc.outflowUnits;
    const comprehensiveUnits = acc.openingAttributedUnits + netUnits;
    const netStatus = resolvePositionStatus(netUnits);
    const comprehensiveStatus = resolvePositionStatus(comprehensiveUnits);

    projectsOpeningAttributedTotalUnits += acc.openingAttributedUnits;
    projectsInflowTotalUnits += acc.inflowUnits;
    projectsOutflowTotalUnits += acc.outflowUnits;
    projectsNetPositionTotalUnits += netUnits;
    projectsComprehensiveTotalUnits += comprehensiveUnits;

    if (comprehensiveUnits > 0n) {
      surplusProjectCount += 1;
      surplusTotalUnits += comprehensiveUnits;
    } else if (comprehensiveUnits < 0n) {
      deficitProjectCount += 1;
      deficitTotalUnits += -comprehensiveUnits;
    }

    const item: InternalBankProjectPositionItem = {
      projectId: acc.projectId,
      projectCode: acc.projectCode,
      projectName: acc.projectName,
      isActive: acc.isActive,
      operatingMode: acc.operatingMode,
      openingAttributedYuan: formatInternalBankYuan(acc.openingAttributedUnits),
      inflowYuan: formatInternalBankYuan(acc.inflowUnits),
      outflowYuan: formatInternalBankYuan(acc.outflowUnits),
      netPositionYuan: formatInternalBankYuan(netUnits),
      netPositionStatus: netStatus.status,
      netPositionStatusLabel: netStatus.label,
      comprehensivePositionYuan: formatInternalBankYuan(comprehensiveUnits),
      comprehensivePositionStatus: comprehensiveStatus.status,
      comprehensivePositionStatusLabel: comprehensiveStatus.label,
      flowCount: acc.flowCount,
      inflowCount: acc.inflowCount,
      outflowCount: acc.outflowCount,
      lastOccurredDate: acc.lastOccurredDate
    };

    allProjects.push(item);
    allProjectsById.set(acc.projectId, item);

    const sortedFlows = [...acc.flows]
      .sort((a, b) => {
        const dateCmp = b.occurredDate.localeCompare(a.occurredDate);
        if (dateCmp !== 0) return dateCmp;
        const recCmp = b.recordedAt.localeCompare(a.recordedAt);
        if (recCmp !== 0) return recCmp;
        return b.sequenceOrder - a.sequenceOrder;
      })
      .map((flow): InternalBankProjectFlowItem => ({
        id: flow.id,
        occurredDate: flow.occurredDate,
        recordedAt: flow.recordedAt,
        accountScopeKey: flow.accountScopeKey,
        accountName: flow.accountName,
        businessKind: flow.businessKind,
        businessKindLabel: flow.businessKindLabel,
        flowCategory: flow.flowCategory,
        signedChangeYuan: flow.signedChangeYuan,
        originalAmountYuan: flow.originalAmountYuan,
        businessCode: flow.businessCode,
        summary: flow.summary,
        payerName: flow.payerName,
        payeeName: flow.payeeName,
        reason: flow.reason,
        evidenceReference: flow.evidenceReference,
        actorName: flow.actorName,
        detailPath: flow.detailPath,
        detailActionLabel: flow.detailActionLabel
      }));
    flowsByProjectId.set(acc.projectId, sortedFlows);
  }

  // Sort projects: deficit (occupying pool) first by magnitude, then surplus by magnitude, then balanced by code/name
  allProjects.sort((a, b) => {
    const aComp = toUnitsOrZero(a.comprehensivePositionYuan);
    const bComp = toUnitsOrZero(b.comprehensivePositionYuan);
    const aRank = aComp < 0n ? 0 : aComp > 0n ? 1 : 2;
    const bRank = bComp < 0n ? 0 : bComp > 0n ? 1 : 2;
    if (aRank !== bRank) return aRank - bRank;
    if (aComp !== bComp) {
      const aAbs = aComp < 0n ? -aComp : aComp;
      const bAbs = bComp < 0n ? -bComp : bComp;
      if (aAbs !== bAbs) return aAbs > bAbs ? -1 : 1;
    }
    return (a.projectCode ?? a.projectName).localeCompare(b.projectCode ?? b.projectName, "zh-CN");
  });

  // Apply display filters without affecting full-pool reconciliation
  const normalizedKeyword = keyword.toLowerCase();
  const filteredProjects = allProjects.filter((project) => {
    if (onlyWithPosition) {
      const hasNet = toUnitsOrZero(project.netPositionYuan) !== 0n;
      const hasComp = toUnitsOrZero(project.comprehensivePositionYuan) !== 0n;
      if (!hasNet && !hasComp) return false;
    }
    if (normalizedKeyword) {
      const hay = `${project.projectCode ?? ""} ${project.projectName}`.toLowerCase();
      if (!hay.includes(normalizedKeyword)) return false;
    }
    return true;
  });

  // Compute pool components ② ③ ④
  const companyDailyNetUnits = companyDailyInflowUnits - companyDailyOutflowUnits;
  const externalBorrowingNetUnits = externalBorrowingInflowUnits - externalBorrowingRepaidUnits;
  const lendingUncollectedUnits = lendingDisbursedUnits - lendingRepaidUnits;
  const lendingPoolEffectUnits = -lendingUncollectedUnits;
  const borrowingAndLendingPoolEffectUnits = externalBorrowingNetUnits + lendingPoolEffectUnits;
  const companyPoolAndUnallocatedTotalUnits =
    openingUnallocatedPoolUnits +
    openingCompanyDailyUnits +
    companyPoolReceiptsNetUnits +
    companyPoolCashReturnsNetUnits +
    balanceCorrectionDeltaUnits;

  const sumOfAllInternalPositionsUnits =
    projectsComprehensiveTotalUnits +
    companyDailyNetUnits +
    borrowingAndLendingPoolEffectUnits +
    companyPoolAndUnallocatedTotalUnits;

  const reconciliationDiffUnits = physicalTotalUnits - sumOfAllInternalPositionsUnits;
  const isBalanced = reconciliationDiffUnits === 0n && unknownBalanceAccountNames.length === 0;

  const diffReasons: string[] = [];
  if (unknownBalanceAccountNames.length > 0) {
    diffReasons.push(
      `以下账户当前余额尚未核对确认（未知余额），未计入物理资金实盘：${unknownBalanceAccountNames.join("、")}。`
    );
  }
  if (reconciliationDiffUnits !== 0n) {
    if (inTransitTransferHeldUnits > 0n) {
      diffReasons.push(
        `当前存在在途内部转款冻结 ${formatMoneyDisplayForReason(inTransitTransferHeldUnits)}（转出账户已扣减、转入账户尚未确认收款），待对方确认入账后总分将自动归零。`
      );
    }
    if (interAccountTransferNetDeltaUnits !== 0n) {
      diffReasons.push(
        `存在跨账户内部转款净时间差 ${formatMoneyDisplayForReason(interAccountTransferNetDeltaUnits)}（如截止日期落在转出与转入之间或单侧账户未纳入池内）。`
      );
    }
    const explainedDiff = -inTransitTransferHeldUnits + interAccountTransferNetDeltaUnits;
    const residualDiff = reconciliationDiffUnits - explainedDiff;
    if (residualDiff !== 0n) {
      diffReasons.push(
        `存在未归属期初差额或历史口径差异 ${formatMoneyDisplayForReason(residualDiff)}，请核对各资金账户期初登记及余额核对更正记录。`
      );
    }
  }

  const poolComponents: InternalBankPoolComponentSummary = {
    projectsOpeningAttributedTotalYuan: formatInternalBankYuan(projectsOpeningAttributedTotalUnits),
    projectsInflowTotalYuan: formatInternalBankYuan(projectsInflowTotalUnits),
    projectsOutflowTotalYuan: formatInternalBankYuan(projectsOutflowTotalUnits),
    projectsNetPositionTotalYuan: formatInternalBankYuan(projectsNetPositionTotalUnits),
    projectsComprehensiveTotalYuan: formatInternalBankYuan(projectsComprehensiveTotalUnits),
    companyDailyInflowYuan: formatInternalBankYuan(companyDailyInflowUnits),
    companyDailyOutflowYuan: formatInternalBankYuan(companyDailyOutflowUnits),
    companyDailyNetYuan: formatInternalBankYuan(companyDailyNetUnits),
    companyDailyFlowCount,
    externalBorrowingInflowYuan: formatInternalBankYuan(externalBorrowingInflowUnits),
    externalBorrowingRepaidYuan: formatInternalBankYuan(externalBorrowingRepaidUnits),
    externalBorrowingNetYuan: formatInternalBankYuan(externalBorrowingNetUnits),
    externalBorrowingFlowCount,
    outboundAndEmployeeLendingDisbursedYuan: formatInternalBankYuan(lendingDisbursedUnits),
    outboundAndEmployeeLendingRepaidYuan: formatInternalBankYuan(lendingRepaidUnits),
    outboundAndEmployeeLendingUncollectedYuan: formatInternalBankYuan(lendingUncollectedUnits),
    outboundAndEmployeeLendingPoolEffectYuan: formatInternalBankYuan(lendingPoolEffectUnits),
    outboundAndEmployeeLendingFlowCount: lendingFlowCount,
    borrowingAndLendingPoolEffectYuan: formatInternalBankYuan(borrowingAndLendingPoolEffectUnits),
    openingUnallocatedPoolYuan: formatInternalBankYuan(openingUnallocatedPoolUnits),
    openingCompanyDailyYuan: formatInternalBankYuan(openingCompanyDailyUnits),
    companyPoolReceiptsNetYuan: formatInternalBankYuan(companyPoolReceiptsNetUnits),
    companyPoolCashReturnsNetYuan: formatInternalBankYuan(companyPoolCashReturnsNetUnits),
    balanceCorrectionDeltaYuan: formatInternalBankYuan(balanceCorrectionDeltaUnits),
    companyPoolAndUnallocatedTotalYuan: formatInternalBankYuan(companyPoolAndUnallocatedTotalUnits)
  };

  const reconciliation: InternalBankReconciliationSummary = {
    physicalTotalBalanceYuan: formatInternalBankYuan(physicalTotalUnits),
    sumOfAllInternalPositionsYuan: formatInternalBankYuan(sumOfAllInternalPositionsUnits),
    reconciliationDiffYuan: formatInternalBankYuan(reconciliationDiffUnits),
    isBalanced,
    statusLabel: isBalanced
      ? "总分一致 · 账实严丝合缝"
      : reconciliationDiffUnits === 0n && unknownBalanceAccountNames.length > 0
        ? `存在 ${unknownBalanceAccountNames.length} 个未核对余额账户，暂不可判定总分一致`
        : `存在账实差额 ${formatMoneyDisplayForReason(reconciliationDiffUnits)}，请核查下方原因`,
    inTransitTransferHeldYuan: formatInternalBankYuan(inTransitTransferHeldUnits),
    interAccountTransferNetDeltaYuan: formatInternalBankYuan(interAccountTransferNetDeltaUnits),
    unknownBalanceAccountNames,
    diffReasons
  };

  return {
    response: {
      generatedAt: now.toISOString(),
      asOfDate,
      filters: {
        asOfDate,
        keyword,
        onlyWithPosition
      },
      physicalAccounts,
      physicalTotalBalanceYuan: formatInternalBankYuan(physicalTotalUnits),
      projects: filteredProjects,
      totalProjectCount: allProjects.length,
      filteredProjectCount: filteredProjects.length,
      surplusProjectCount,
      surplusTotalYuan: formatInternalBankYuan(surplusTotalUnits),
      deficitProjectCount,
      deficitTotalYuan: formatInternalBankYuan(deficitTotalUnits),
      poolComponents,
      reconciliation,
      caliberNote: INTERNAL_BANK_CALIBER_NOTE
    },
    allProjectsById,
    flowsByProjectId
  };
}

@Injectable()
export class InternalBankLedgerService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditLog?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async getSummary(
    actorUserId: string,
    query: QueryInternalBankLedgerDto = new QueryInternalBankLedgerDto()
  ): Promise<InternalBankLedgerResponse> {
    const asOfDate = parseOptionalAsOfDate(query.asOfDate);
    const keyword = query.keyword?.trim() ?? "";
    const onlyWithPosition = parseOptionalBoolean(query.onlyWithPosition, "仅看有余缺项目");

    const dataset = await this.loadDataset(actorUserId, {
      asOfDate,
      keyword,
      onlyWithPosition
    });
    return dataset.response;
  }

  async getProjectFlows(
    actorUserId: string,
    projectId: string,
    query: QueryInternalBankProjectFlowsDto = new QueryInternalBankProjectFlowsDto()
  ): Promise<InternalBankProjectFlowsResponse> {
    const normalizedProjectId = projectId?.trim();
    if (!normalizedProjectId) {
      throw new BadRequestException("请选择要查询的项目");
    }
    const asOfDate = parseOptionalAsOfDate(query.asOfDate);
    const dataset = await this.loadDataset(actorUserId, { asOfDate });
    const project = dataset.allProjectsById.get(normalizedProjectId);
    if (!project) {
      throw new NotFoundException("未找到对应项目的内部银行记录");
    }
    const flows = dataset.flowsByProjectId.get(normalizedProjectId) ?? [];
    return {
      asOfDate,
      project,
      flows,
      totalCount: flows.length
    };
  }

  async exportExcel(
    actorUserId: string,
    query: QueryInternalBankLedgerDto = new QueryInternalBankLedgerDto(),
    options?: { watermarkActor?: WatermarkActor; now?: Date }
  ): Promise<{ buffer: Buffer; fileName: string; exportedRows: number }> {
    const asOfDate = parseOptionalAsOfDate(query.asOfDate);
    const keyword = query.keyword?.trim() ?? "";
    const onlyWithPosition = parseOptionalBoolean(query.onlyWithPosition, "仅看有余缺项目");
    const now = options?.now ?? new Date();

    const dataset = await this.loadDataset(actorUserId, {
      asOfDate,
      keyword,
      onlyWithPosition,
      now
    });

    const built = await excelExportConcurrencyGate.run(async () => {
      const rawWorkbook = await buildInternalBankLedgerWorkbookBuffer({
        ledger: dataset.response,
        now
      });
      const buffer = await this.applyWatermarkIfConfigured(
        rawWorkbook.buffer,
        actorUserId,
        options?.watermarkActor
      );
      return {
        buffer,
        fileName: formatInternalBankExportFileName(asOfDate, now),
        exportedRows: rawWorkbook.exportedRows
      };
    });

    if (this.auditLog) {
      await this.auditLog.record(this.prisma, {
        actorUserId,
        action: "fund_account.internal_bank_ledger.export",
        businessType: "fund_account_internal_bank_ledger",
        metadata: {
          asOfDate,
          keyword: keyword || null,
          onlyWithPosition,
          exportedProjectRows: built.exportedRows,
          physicalTotalBalanceYuan: dataset.response.physicalTotalBalanceYuan,
          sumOfAllInternalPositionsYuan:
            dataset.response.reconciliation.sumOfAllInternalPositionsYuan,
          reconciliationDiffYuan: dataset.response.reconciliation.reconciliationDiffYuan,
          isBalanced: dataset.response.reconciliation.isBalanced
        }
      });
    }

    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId,
        fileCount: 1,
        totalBytes: built.buffer.length,
        source: "ledger_export",
        targetLabel: `集团资金池与项目内部银行总表（${built.exportedRows} 个项目）`
      })
      .catch(() => undefined);

    return built;
  }

  private async loadDataset(
    actorUserId: string,
    options: {
      asOfDate: string | null;
      keyword?: string;
      onlyWithPosition?: boolean;
      now?: Date;
    }
  ): Promise<ProjectedInternalBankDataset> {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.authorizeRead(tx, actorUserId);

      const [companies, persisted, projects] = await Promise.all([
        tx.companyEntity.findMany({ orderBy: { name: "asc" } }),
        tx.registeredFundAccount.findMany({
          include: {
            registrations: {
              include: { sources: true }
            }
          }
        }),
        tx.project.findMany({
          select: {
            id: true,
            code: true,
            name: true,
            isActive: true,
            contractingMode: true
          },
          orderBy: [{ code: "asc" }, { name: "asc" }]
        })
      ]);

      const availableByAccount = new Map<
        string,
        Awaited<ReturnType<typeof availableRegisteredBalance>>
      >();
      for (const account of persisted) {
        const current = [...account.registrations]
          .sort((a, b) => b.version - a.version)
          .find((row) => row.status === "confirmed");
        if (current) {
          availableByAccount.set(account.id, await availableRegisteredBalance(tx, current));
        }
      }

      const actorIds = [
        ...new Set(
          persisted.flatMap((account) =>
            account.registrations.flatMap((row) =>
              [row.createdByUserId, row.confirmedByUserId, row.closedByUserId].filter(
                (id): id is string => Boolean(id)
              )
            )
          )
        )
      ];
      const actors = actorIds.length
        ? await tx.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true }
          })
        : [];
      const actorNameById = new Map(actors.map((actor) => [actor.id, actor.name]));
      const actorName = (id: string | null) =>
        (id ? actorNameById.get(id) : undefined) ?? "原登记人员";

      const scopes = [
        ...companies.map((company) => ({
          scopeKey: `company:${company.id}`,
          name: company.name,
          companyEntityId: company.id as string | null,
          kind: "company" as const,
          active: company.isActive
        })),
        {
          scopeKey: "public_cash",
          name: "公共现金",
          companyEntityId: null,
          kind: "public_cash" as const,
          active: true
        }
      ];

      const historyDetails = await buildFundAccountHistoryDetails({
        tx,
        persisted,
        scopes,
        companies,
        availableByAccount,
        approvalLogs: [],
        actorName,
        validPending: new Set<string>(),
        reviewable: new Set<string>(),
        reviewerAvailable: false,
        roles,
        actorUserId
      });

      const persistedByScope = new Map(persisted.map((account) => [account.scopeKey, account]));
      const projectionAccounts: InternalBankProjectionAccountInput[] = scopes.map((scope) => {
        const account = persistedByScope.get(scope.scopeKey);
        const available = account ? availableByAccount.get(account.id) : undefined;
        return {
          scopeKey: scope.scopeKey,
          accountName: scope.name,
          accountKind: scope.kind,
          companyEntityId: scope.companyEntityId,
          active: scope.active,
          custodianLabel: scope.kind === "public_cash" ? "当前综合部主管" : "财务",
          liveAvailableBalanceYuan: available?.balanceYuan?.toFixed(4) ?? null,
          heldTransferAmountYuan:
            historyDetails.heldTransferAmountByScope.get(scope.scopeKey) ?? "0.0000",
          registrations: (account?.registrations ?? []).map((reg) => ({
            id: reg.id,
            version: reg.version,
            kind: reg.kind,
            status: reg.status,
            asOfDate: reg.asOfDate,
            balanceYuan: reg.balanceYuan,
            sources: reg.sources.map((src) => ({
              amountYuan: src.amountYuan,
              projectStatus: src.projectStatus,
              projectId: src.projectId
            }))
          })),
          ledgerEntries: historyDetails.ledgerEntriesByScope.get(scope.scopeKey) ?? []
        };
      });

      return projectInternalBankLedger({
        accounts: projectionAccounts,
        projects: projects.map((project) => ({
          id: project.id,
          code: project.code,
          name: project.name,
          isActive: project.isActive,
          operatingMode: project.contractingMode ?? null
        })),
        asOfDate: options.asOfDate,
        keyword: options.keyword,
        onlyWithPosition: options.onlyWithPosition,
        now: options.now
      });
    });
  }

  private async authorizeRead(tx: Prisma.TransactionClient, actorUserId: string) {
    let roles: RoleKey[];
    try {
      roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      throw new ForbiddenException("当前账号缺少查看集团资金池与内部银行总表的岗位权限");
    }
    if (!roles.some((role) => INTERNAL_BANK_LEDGER_READ_ROLE_KEYS.includes(role))) {
      throw new ForbiddenException("当前岗位无权查阅集团资金池与项目内部银行总表");
    }
    return roles;
  }

  private async applyWatermarkIfConfigured(
    buffer: Buffer,
    actorUserId: string | null | undefined,
    watermarkActor?: WatermarkActor
  ): Promise<Buffer> {
    if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false" || !buffer.length) {
      return buffer;
    }
    if (watermarkActor) {
      return applyExcelBufferWatermark(buffer, watermarkActor);
    }
    if (actorUserId) {
      return watermarkExportedExcelBuffer(this.prisma, actorUserId, buffer);
    }
    return buffer;
  }
}
