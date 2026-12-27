import { chinaDateTimeInput } from "@jiangkong/shared-domain";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";
import type { JgMetricStripItem } from "../../components/JgMetricStrip.vue";
import type {
  FundAccount,
  FundAccountLedgerBusinessKind,
  FundAccountLedgerBusinessKindFilter,
  FundAccountLedgerDirection,
  FundAccountLedgerEntry
} from "../../api/fund-account.api";

export interface FundAccountsPoolSummary {
  totalAccountCount: number;
  activeAccountCount: number;
  verifiedAccountCount: number;
  unverifiedAccountCount: number;
  inactiveWithBalanceCount: number;
  publicCashCount: number;
  publicCashVerifiedCount: number;
  companyCount: number;
  companyVerifiedCount: number;
  confirmedTotalYuan: string | null;
  publicCashTotalYuan: string | null;
  companyTotalYuan: string | null;
  heldTransferTotalYuan: string;
  unallocatedPaymentTotalYuan: string;
  pendingCount: number;
  returnedCount: number;
  totalTodoCount: number;
}

export function summarizeFundAccountsPool(
  accounts: readonly FundAccount[],
  counts: { pending?: number; returned?: number } = {}
): FundAccountsPoolSummary {
  let confirmedTotalUnits = 0n;
  let publicCashUnits = 0n;
  let companyUnits = 0n;
  let heldTransferUnits = 0n;
  let unallocatedPaymentUnits = 0n;
  let totalAccountCount = 0;
  let activeAccountCount = 0;
  let verifiedAccountCount = 0;
  let inactiveWithBalanceCount = 0;
  let publicCashCount = 0;
  let publicCashVerifiedCount = 0;
  let companyCount = 0;
  let companyVerifiedCount = 0;

  for (const account of accounts) {
    const balanceUnits = parseYuanToTenThousandths(account.balanceYuan);
    if (account.active === false && balanceUnits === null) {
      continue;
    }

    totalAccountCount += 1;
    if (account.active) {
      activeAccountCount += 1;
    } else if (balanceUnits !== null && balanceUnits !== 0n) {
      inactiveWithBalanceCount += 1;
    }

    if (account.kind === "public_cash") publicCashCount += 1;
    else companyCount += 1;

    if (balanceUnits !== null) {
      verifiedAccountCount += 1;
      confirmedTotalUnits += balanceUnits;
      if (account.kind === "public_cash") {
        publicCashVerifiedCount += 1;
        publicCashUnits += balanceUnits;
      } else {
        companyVerifiedCount += 1;
        companyUnits += balanceUnits;
      }
    }

    const heldUnits = parseYuanToTenThousandths(account.heldTransferAmountYuan);
    if (heldUnits !== null && heldUnits > 0n) {
      heldTransferUnits += heldUnits;
    }

    const unallocatedUnits = parseYuanToTenThousandths(account.unallocatedPaymentAmountYuan);
    if (unallocatedUnits !== null && unallocatedUnits > 0n) {
      unallocatedPaymentUnits += unallocatedUnits;
    }
  }

  const unverifiedAccountCount = totalAccountCount - verifiedAccountCount;
  const pendingCount = Math.max(0, Math.floor(counts.pending ?? 0));
  const returnedCount = Math.max(0, Math.floor(counts.returned ?? 0));

  return {
    totalAccountCount,
    activeAccountCount,
    verifiedAccountCount,
    unverifiedAccountCount,
    inactiveWithBalanceCount,
    publicCashCount,
    publicCashVerifiedCount,
    companyCount,
    companyVerifiedCount,
    confirmedTotalYuan:
      verifiedAccountCount > 0 ? formatTenThousandthsToDecimal(confirmedTotalUnits, false) : null,
    publicCashTotalYuan:
      publicCashVerifiedCount > 0 ? formatTenThousandthsToDecimal(publicCashUnits, false) : null,
    companyTotalYuan:
      companyVerifiedCount > 0 ? formatTenThousandthsToDecimal(companyUnits, false) : null,
    heldTransferTotalYuan: formatTenThousandthsToDecimal(heldTransferUnits, false),
    unallocatedPaymentTotalYuan: formatTenThousandthsToDecimal(unallocatedPaymentUnits, false),
    pendingCount,
    returnedCount,
    totalTodoCount: pendingCount + returnedCount
  };
}

export function buildFundAccountsPoolMetricItems(
  accounts: readonly FundAccount[],
  counts: { pending?: number; returned?: number } = {}
): JgMetricStripItem[] {
  const s = summarizeFundAccountsPool(accounts, counts);
  const companyDisplay =
    s.companyTotalYuan !== null
      ? formatLedgerMoney(s.companyTotalYuan)
      : s.companyCount > 0
        ? "待核对"
        : "¥0.00";
  const cashDisplay =
    s.publicCashTotalYuan !== null
      ? formatLedgerMoney(s.publicCashTotalYuan)
      : s.publicCashCount > 0
        ? "待核对"
        : "¥0.00";

  const hasHeld = (parseYuanToTenThousandths(s.heldTransferTotalYuan) ?? 0n) > 0n;
  const hasUnallocated = (parseYuanToTenThousandths(s.unallocatedPaymentTotalYuan) ?? 0n) > 0n;
  const inactiveResidualHint =
    s.inactiveWithBalanceCount > 0 ? `含 ${s.inactiveWithBalanceCount} 个已停用账户残留余额` : "";

  return [
    {
      label: "集团已确认总余额",
      value:
        s.confirmedTotalYuan !== null
          ? formatLedgerMoney(s.confirmedTotalYuan)
          : s.totalAccountCount > 0
            ? "待核对"
            : "¥0.00",
      isHero: true,
      tone: s.confirmedTotalYuan === null && s.totalAccountCount > 0 ? "muted" : "",
      meta: `公司账户 ${companyDisplay} · 公共现金 ${cashDisplay}`,
      ...(s.unverifiedAccountCount > 0
        ? {
            warningHint: `另有 ${s.unverifiedAccountCount} 个账户余额待核对（未计入总池）${inactiveResidualHint ? `；${inactiveResidualHint}` : ""}`
          }
        : {
            hint: inactiveResidualHint
              ? `按当前已核对资金账户实盘余额汇总（${inactiveResidualHint}）`
              : "按当前已核对资金账户实盘余额汇总"
          })
    },
    {
      label: "活跃资金账户",
      value: `${s.activeAccountCount} 个`,
      meta: `共 ${s.totalAccountCount} 个账户 · 已核对 ${s.verifiedAccountCount} 个`,
      ...(s.unverifiedAccountCount > 0
        ? { warningHint: `${s.unverifiedAccountCount} 个尚未完成期初核对` }
        : { hint: s.totalAccountCount > 0 ? "全部账户已完成期初核对" : "暂未配置资金账户" })
    },
    {
      label: "在途转款占用",
      value: hasHeld ? formatLedgerMoney(s.heldTransferTotalYuan) : "¥0.00",
      tone: !hasHeld && !hasUnallocated ? "muted" : "",
      meta: `已扣待分摊 ${hasUnallocated ? formatLedgerMoney(s.unallocatedPaymentTotalYuan) : "¥0.00"}`,
      ...(hasHeld
        ? { warningHint: "在途转款已预扣余额，待对方确认实收" }
        : hasUnallocated
          ? { warningHint: "存在已扣实付来源待核对分摊" }
          : { hint: "当前无在途转款或待分摊占用" })
    },
    {
      label: "待处理 / 未确认项",
      value: `${s.totalTodoCount} 项`,
      tone: s.totalTodoCount > 0 ? "danger" : "muted",
      meta: `待主管复核 ${s.pendingCount} · 已退回 ${s.returnedCount}`,
      ...(s.totalTodoCount > 0
        ? { warningHint: "复核通过前，余额仍按原有效登记显示" }
        : { hint: "当前无积压待复核或退回事项" })
    }
  ];
}

export type LedgerBusinessKindFilter =
  | FundAccountLedgerBusinessKindFilter
  | "temporary_contract_advance"
  | "temporary_contract_advance_payment"
  | "temporary_contract_advance_refund";

export interface FundAccountLedgerFilters {
  scopeKey: string;
  dateFrom: string;
  dateTo: string;
  direction: "" | "inflow" | "outflow";
  businessKindGroup: LedgerBusinessKindFilter;
  keyword: string;
  includeNonEffective: boolean;
  includeOpeningIncluded: boolean;
}

export interface FundAccountLedgerSummary {
  totalCount: number;
  businessCount: number;
  inflowYuan: string;
  outflowYuan: string;
  netYuan: string;
  netSign: "positive" | "negative" | "zero";
}

export const LEDGER_BUSINESS_KIND_OPTIONS: Array<{ label: string; value: LedgerBusinessKindFilter }> = [
  { label: "全部业务类型", value: "" },
  { label: "对上合同工程款（到账/更正/冲减）", value: "upward_remittance" },
  { label: "对上合同工程款到账", value: "upward_remittance_receipt" },
  { label: "对上合同工程款更正", value: "upward_remittance_correction" },
  { label: "对上合同工程款冲减", value: "upward_remittance_reversal" },
  { label: "业主直接工程款（到账/更正/冲减）", value: "owner_direct" },
  { label: "业主直接工程款到账", value: "owner_direct_receipt" },
  { label: "业主直接收款更正", value: "owner_direct_correction" },
  { label: "业主直接收款冲减", value: "owner_direct_reversal" },
  { label: "费用报销", value: "expense_reimbursement" },
  { label: "无合同直接付款", value: "incidental_expense" },
  { label: "零星材料付款", value: "spot_procurement_payment" },
  { label: "合同付款", value: "contract_payment" },
  { label: "待补合同暂付款（实付/退款）", value: "temporary_contract_advance" },
  { label: "待补合同暂付款实付", value: "temporary_contract_advance_payment" },
  { label: "待补合同暂付款退款", value: "temporary_contract_advance_refund" },
  { label: "员工暂支（放款/退回/冲销）", value: "employee_loan" },
  { label: "项目现金回流（登记/冲销）", value: "cash_return" },
  { label: "资金转款（转入/转出）", value: "transfer" },
  { label: "公司间互转（转出/转入/冲销）", value: "company_transfer" },
  { label: "垫资与借款 / 本金归还", value: "advance_and_return" },
  { label: "已归还本金补录（含冲销）", value: "principal_repayment_backfill" },
  { label: "已归还本金补录冲销", value: "principal_repayment_backfill_reversal" },
  { label: "银行手续费（含冲销）", value: "bank_fee" },
  { label: "银行手续费冲销", value: "bank_fee_reversal" },
  { label: "对外出借（放款/收回/冲销）", value: "outbound_loan" },
  { label: "对外出借放款（含冲销）", value: "outbound_loan_disbursement" },
  { label: "对外出借冲销回补", value: "outbound_loan_disbursement_reversal" },
  { label: "对外出借收回本金（含冲销）", value: "outbound_loan_repayment" },
  { label: "对外出借收回本金冲销", value: "outbound_loan_repayment_reversal" },
  { label: "营业外收入（登记/冲销）", value: "non_operating_income" },
  { label: "统筹资金入账（登记/冲销）", value: "company_pool_receipt" },
  { label: "付款退款 / 付款更正", value: "refund_and_correction" },
  { label: "线下已付补录（含冲销）", value: "offline_backfill" },
  { label: "期初登记 / 余额更正", value: "opening_and_correction" }
];

export const LEDGER_DIRECTION_OPTIONS: Array<{ label: string; value: "" | "inflow" | "outflow" }> = [
  { label: "全部收支方向", value: "" },
  { label: "仅入账（+）", value: "inflow" },
  { label: "仅出账（-）", value: "outflow" }
];

const LEGACY_KIND_LABELS: Record<string, string> = {
  opening: "期初余额登记",
  correction: "余额核对更正",
  upward_remittance_receipt: "对上合同工程款到账",
  upward_remittance_correction: "对上合同工程款更正",
  upward_remittance_reversal: "对上合同工程款冲减",
  owner_direct_receipt: "业主直接工程款到账",
  owner_direct_correction: "业主直接收款更正",
  owner_direct_reversal: "业主直接收款冲减",
  transfer: "资金转款",
  advance_receipt: "垫资/本金到账",
  advance_reversal: "垫资/借款冲销",
  principal_return: "本金归还",
  principal_return_reversal: "本金归还冲销回补",
  non_operating_income: "营业外收入",
  non_operating_income_reversal: "营业外收入冲销",
  company_pool_receipt: "统筹资金入账",
  company_pool_receipt_reversal: "统筹资金入账冲销",
  operational_payment: "业务实付扣减",
  expense_payment_reversal: "报销实付冲销回补",
  payment_refund: "付款退款回补",
  payment_correction: "付款更正变动",
  employee_loan_disbursement: "员工暂支放款",
  employee_loan_repayment: "暂支余款退回",
  employee_loan_repayment_reversal: "暂支退回冲销",
  cash_return_receipt: "项目现金回流",
  cash_return_reversal: "现金回流冲销",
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

export const COMPANY_TRANSFER_BUSINESS_KINDS: ReadonlySet<FundAccountLedgerBusinessKind> = new Set([
  "company_transfer_out",
  "company_transfer_in",
  "company_transfer_out_reversal",
  "company_transfer_in_reversal"
]);

export const OUTBOUND_LOAN_BUSINESS_KINDS: ReadonlySet<FundAccountLedgerBusinessKind> = new Set([
  "outbound_loan_disbursement",
  "outbound_loan_disbursement_reversal",
  "outbound_loan_repayment",
  "outbound_loan_repayment_reversal"
]);

export function resolveLedgerKindTagTheme(
  entry: Pick<FundAccountLedgerEntry, "affectsBalance" | "status" | "businessKind" | "direction">
): "default" | "primary" | "success" | "warning" | "danger" {
  if (!entry.affectsBalance) return entry.status === "pending_review" ? "warning" : "default";
  if (entry.businessKind === "opening" || entry.businessKind === "correction") return "primary";
  if (
    entry.businessKind === "upward_remittance_correction" ||
    entry.businessKind === "owner_direct_correction" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.businessKind === "outbound_loan_repayment_reversal" ||
    entry.businessKind === "principal_return_reversal" ||
    entry.businessKind === "expense_payment_reversal"
  ) {
    return "warning";
  }
  if (entry.businessKind === "outbound_loan_repayment") return "success";
  if (entry.businessKind === "outbound_loan_disbursement") return "danger";
  if (entry.direction === "inflow") return "success";
  if (entry.direction === "outflow") return "danger";
  return "default";
}

export function resolveLedgerBusinessKindLabel(
  entry: Pick<FundAccountLedgerEntry, "businessKind" | "businessKindLabel">
): string {
  const mapped = LEGACY_KIND_LABELS[entry.businessKind];
  if (mapped && (!entry.businessKindLabel || entry.businessKindLabel === entry.businessKind)) {
    return mapped;
  }
  return entry.businessKindLabel || mapped || entry.businessKind;
}

export function resolveLedgerDetailPath(
  entry: Pick<FundAccountLedgerEntry, "businessKind" | "detailPath"> & Partial<Pick<FundAccountLedgerEntry, "entrySource" | "projectId">>
): string | null {
  if (entry.detailPath) return entry.detailPath;
  if (COMPANY_TRANSFER_BUSINESS_KINDS.has(entry.businessKind)) {
    return "/公司互转台账";
  }
  if (
    OUTBOUND_LOAN_BUSINESS_KINDS.has(entry.businessKind) ||
    entry.entrySource === "outbound_loan" ||
    entry.entrySource === "outbound_loan_repayment"
  ) {
    return "/借款总台账";
  }
  if (
    (entry.entrySource === "upward_remittance" || entry.businessKind.startsWith("upward_remittance_")) &&
    entry.projectId
  ) {
    return `/项目经营?projectId=${encodeURIComponent(entry.projectId)}`;
  }
  if (
    (entry.entrySource === "owner_direct_receipt" || entry.businessKind.startsWith("owner_direct_")) &&
    entry.projectId
  ) {
    return `/项目经营?projectId=${encodeURIComponent(entry.projectId)}&tab=operations`;
  }
  return null;
}

export function resolveLedgerDetailActionLabel(
  entry: Pick<FundAccountLedgerEntry, "businessKind" | "detailActionLabel"> & Partial<Pick<FundAccountLedgerEntry, "entrySource">>
): string {
  if (entry.detailActionLabel) return entry.detailActionLabel;
  if (COMPANY_TRANSFER_BUSINESS_KINDS.has(entry.businessKind)) {
    return "查看互转单";
  }
  if (
    entry.businessKind === "outbound_loan_disbursement" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.entrySource === "outbound_loan"
  ) {
    return "查看对外出借";
  }
  if (
    entry.businessKind === "outbound_loan_repayment" ||
    entry.businessKind === "outbound_loan_repayment_reversal" ||
    entry.entrySource === "outbound_loan_repayment"
  ) {
    return "查看收回本金";
  }
  if (entry.entrySource === "upward_remittance" || entry.businessKind.startsWith("upward_remittance_")) {
    return "查看项目总览";
  }
  if (entry.entrySource === "owner_direct_receipt" || entry.businessKind.startsWith("owner_direct_")) {
    return "查看项目收款";
  }
  return "查看原单";
}

const LEGACY_STATUS_LABELS: Record<string, string> = {
  confirmed: "已生效",
  pending_review: "待财务主管复核",
  returned: "已退回待重登",
  withdrawn: "已撤回"
};

const REGISTRATION_HISTORY_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ...LEGACY_KIND_LABELS,
  transfer: "资金转款到账",
  advance_receipt: "垫资到账登记",
  principal_return: "本金归还扣减",
  payment_refund: "退款回补入账",
  employee_loan_disbursement: "暂支放款扣减",
  employee_loan_repayment: "暂支退回入账",
  cash_return_receipt: "项目现金回流登记",
  cash_return_reversal: "项目现金回流冲销",
  non_operating_income: "营业外收入登记",
  company_pool_receipt: "统筹资金入账登记"
});

const REGISTRATION_HISTORY_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  confirmed: "已核对登记",
  pending_review: "待财务主管复核",
  returned: "已退回待重新登记",
  withdrawn: "已撤回"
});

export function formatFundRegistrationKindLabel(kind: string | null | undefined): string {
  const key = typeof kind === "string" ? kind.trim() : "";
  if (!key) return "资金变动登记";
  return REGISTRATION_HISTORY_KIND_LABELS[key] ?? formatLedgerStatusToken(key, "资金变动登记");
}

export function formatFundRegistrationStatusLabel(status: string | null | undefined): string {
  const key = typeof status === "string" ? status.trim() : "";
  if (!key) return "状态待核对";
  return REGISTRATION_HISTORY_STATUS_LABELS[key] ?? formatLedgerStatusToken(key, "状态待核对");
}

/**
 * 解析带正负号的十进制金额字符串为「万分之一元」（1e-4）BigInt，避免浮点精度误差。
 */
export function parseYuanToTenThousandths(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = BigInt(match[2]);
  const fracRaw = (match[3] ?? "").slice(0, 4).padEnd(4, "0");
  return sign * (intPart * 10000n + BigInt(fracRaw));
}

/**
 * 将「万分之一元」BigInt 格式化为精确 4 位小数字符串（带正负号可选）。
 */
export function formatTenThousandthsToDecimal(units: bigint, showPlus = false): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / 10000n;
  const fracPart = (abs % 10000n).toString().padStart(4, "0");
  const prefix = negative ? "-" : (showPlus && units > 0n ? "+" : "");
  return `${prefix}${intPart.toString()}.${fracPart}`;
}

/**
 * 按业务规则格式化金额显示：
 * - 默认显示两位小数（如 ¥5,481.00）；
 * - 仅当第三、四位小数非零时保留四位小数（如 ¥12.3450）；
 * - 可选输出正负符号（+¥ / -¥）。
 */
export function formatLedgerMoney(
  value: string | null | undefined,
  options?: { signed?: boolean; unknownText?: string }
): string {
  const units = parseYuanToTenThousandths(value);
  if (units === null) return options?.unknownText ?? "余额待核对";
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = (abs / 10000n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const frac4 = (abs % 10000n).toString().padStart(4, "0");
  const hasSubFen = frac4.slice(2) !== "00";
  const frac = hasSubFen ? frac4 : frac4.slice(0, 2);
  const sign = negative ? "-" : (options?.signed && units > 0n ? "+" : "");
  return `${sign}¥${intPart}.${frac}`;
}

function mapLegacyKindToBusinessKind(kind: string, changeUnits: bigint | null): FundAccountLedgerBusinessKind {
  if (kind === "opening") return "opening";
  if (kind === "correction") return "correction";
  if (kind === "upward_remittance_receipt") return "upward_remittance_receipt";
  if (kind === "upward_remittance_correction") return "upward_remittance_correction";
  if (kind === "upward_remittance_reversal") return "upward_remittance_reversal";
  if (kind === "owner_direct_receipt") return "owner_direct_receipt";
  if (kind === "owner_direct_correction") return "owner_direct_correction";
  if (kind === "owner_direct_reversal") return "owner_direct_reversal";
  if (kind === "transfer") return changeUnits !== null && changeUnits < 0n ? "transfer_out" : "transfer_in";
  if (kind === "advance_receipt") return "advance_receipt";
  if (kind === "advance_reversal") return "advance_reversal";
  if (kind === "principal_return") return "principal_return";
  if (kind === "principal_return_reversal") return "principal_return_reversal";
  if (kind === "expense_payment_reversal") return "expense_payment_reversal";
  if (kind === "non_operating_income") return "non_operating_income";
  if (kind === "non_operating_income_reversal") return "non_operating_income_reversal";
  if (kind === "company_pool_receipt") return "company_pool_receipt";
  if (kind === "company_pool_receipt_reversal") return "company_pool_receipt_reversal";
  if (kind === "payment_refund") return "payment_refund";
  if (kind === "payment_correction") return "payment_correction";
  if (kind === "employee_loan_disbursement") return "employee_loan_disbursement";
  if (kind === "employee_loan_repayment") return "employee_loan_repayment";
  if (kind === "employee_loan_repayment_reversal") return "employee_loan_repayment_reversal";
  if (kind === "cash_return_receipt") return "cash_return_receipt";
  if (kind === "cash_return_reversal") return "cash_return_reversal";
  if (kind === "offline_backfill_payment") return "offline_backfill_payment";
  if (kind === "offline_backfill_reversal") return "offline_backfill_reversal";
  if (kind === "company_transfer_out") return "company_transfer_out";
  if (kind === "company_transfer_in") return "company_transfer_in";
  if (kind === "company_transfer_out_reversal") return "company_transfer_out_reversal";
  if (kind === "company_transfer_in_reversal") return "company_transfer_in_reversal";
  if (kind === "principal_repayment_backfill") return "principal_repayment_backfill";
  if (kind === "principal_repayment_backfill_reversal") return "principal_repayment_backfill_reversal";
  if (kind === "bank_fee") return "bank_fee";
  if (kind === "bank_fee_reversal") return "bank_fee_reversal";
  if (kind === "outbound_loan_disbursement") return "outbound_loan_disbursement";
  if (kind === "outbound_loan_disbursement_reversal") return "outbound_loan_disbursement_reversal";
  if (kind === "outbound_loan_repayment") return "outbound_loan_repayment";
  if (kind === "outbound_loan_repayment_reversal") return "outbound_loan_repayment_reversal";
  if (kind === "temporary_contract_advance_payment") {
    return "temporary_contract_advance_payment" as FundAccountLedgerBusinessKind;
  }
  if (kind === "temporary_contract_advance_refund") {
    return "temporary_contract_advance_refund" as FundAccountLedgerBusinessKind;
  }
  return "expense_reimbursement";
}

/**
 * 收集所有账户的明细条目；若接口响应中缺少 ledgerEntries（如老夹具），自动从 history 回退推导。
 */
export function collectAccountLedgerEntries(
  accounts: FundAccount[],
  projects: Array<{ id: string; name: string }>
): FundAccountLedgerEntry[] {
  const projectMap = new Map(projects.map(project => [project.id, project.name]));
  const result: FundAccountLedgerEntry[] = [];

  for (const account of accounts) {
    if (Array.isArray(account.ledgerEntries)) {
      result.push(...account.ledgerEntries);
      continue;
    }
    const asc = [...account.history].sort((a, b) => a.version - b.version);
    let prevBalance: bigint | null = null;
    let seq = 0;
    for (const row of asc) {
      const affectsBalance = row.status === "confirmed";
      const currentBalance = parseYuanToTenThousandths(row.balanceYuan);
      let delta: bigint | null = null;
      if (affectsBalance && row.kind !== "opening" && currentBalance !== null && prevBalance !== null) {
        delta = currentBalance - prevBalance;
      }
      if (affectsBalance) prevBalance = currentBalance;
      const businessKind = mapLegacyKindToBusinessKind(row.kind, delta);
      const direction: FundAccountLedgerDirection = !affectsBalance
        ? "none"
        : row.kind === "opening" || row.kind === "correction"
          ? "baseline"
          : delta === null || delta === 0n
            ? "none"
            : delta > 0n
              ? "inflow"
              : "outflow";

      result.push({
        id: `reg:${row.id}`,
        entrySource: "registration",
        registrationId: row.id,
        executionId: null,
        scopeKey: account.scopeKey,
        accountName: account.name,
        accountKind: account.kind,
        kind: row.kind,
        businessKind,
        businessKindLabel: LEGACY_KIND_LABELS[row.kind] ?? "其他资金登记",
        status: row.status,
        statusLabel: LEGACY_STATUS_LABELS[row.status] ?? "状态待核对",
        affectsBalance,
        includedInOpening: false,
        direction,
        changeYuan: delta !== null ? formatTenThousandthsToDecimal(delta, true) : null,
        originalAmountYuan: delta !== null ? formatTenThousandthsToDecimal(delta < 0n ? -delta : delta, false) : row.balanceYuan,
        balanceAfterYuan: row.balanceYuan,
        occurredDate: row.asOfDate,
        recordedAt: row.confirmedAt ?? `${row.asOfDate}T00:00:00.000Z`,
        sequenceOrder: ++seq,
        businessCode: null,
        projectId: null,
        projectName: null,
        summary: LEGACY_KIND_LABELS[row.kind] ?? "其他资金登记",
        payerName: direction === "outflow" ? account.name : "—",
        payeeName: direction === "outflow" ? "业务收款方" : account.name,
        reason: row.reason || row.reconciliationNote || "—",
        evidenceReference: row.evidenceReference || null,
        reconciliationNote: row.reconciliationNote || null,
        actorName: row.createdByName || "原登记人员",
        confirmedByName: row.confirmedByName ?? null,
        confirmedAt: row.confirmedAt ?? null,
        reviewNote: row.reviewNote ?? null,
        closeReason: row.closeReason ?? null,
        closedByName: row.closedByName ?? null,
        detailPath: null,
        detailActionLabel: null,
        sourceChanges: row.sources.map(source => ({
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId,
          projectName: source.projectStatus === "project"
            ? (source.projectId ? projectMap.get(source.projectId) ?? "原登记项目" : "原登记项目")
            : source.projectStatus === "company_daily"
              ? "公司日常"
              : "项目归属待核对",
          changeYuan: source.amountYuan,
          balanceAfterYuan: source.amountYuan
        })),
        coveredPaymentCount: (row.coveredExecutionIds ?? []).length,
        approvalEvidence: row.approvalEvidence ?? [],
        canConfirm: Boolean(row.canConfirm),
        canWithdraw: Boolean(row.canWithdraw),
        pendingConfiguration: Boolean(row.pendingConfiguration)
      });
    }
  }

  return result;
}

function matchesBusinessKindGroup(kind: FundAccountLedgerBusinessKind, group: LedgerBusinessKindFilter): boolean {
  if (!group) return true;
  if (group === "upward_remittance") {
    return (
      kind === "upward_remittance_receipt" ||
      kind === "upward_remittance_correction" ||
      kind === "upward_remittance_reversal"
    );
  }
  if (group === "owner_direct") {
    return (
      kind === "owner_direct_receipt" ||
      kind === "owner_direct_correction" ||
      kind === "owner_direct_reversal"
    );
  }
  if (group === "employee_loan") {
    return kind === "employee_loan_disbursement" || kind === "employee_loan_repayment" || kind === "employee_loan_repayment_reversal";
  }
  if (group === "cash_return") {
    return kind === "cash_return_receipt" || kind === "cash_return_reversal";
  }
  if (group === "transfer") {
    return kind === "transfer_in" || kind === "transfer_out";
  }
  if (group === "company_transfer") {
    return (
      kind === "company_transfer_out" ||
      kind === "company_transfer_in" ||
      kind === "company_transfer_out_reversal" ||
      kind === "company_transfer_in_reversal"
    );
  }
  if (group === "expense_reimbursement") {
    return kind === "expense_reimbursement" || kind === "expense_payment_reversal";
  }
  if (group === "advance_and_return") {
    return (
      kind === "advance_receipt" ||
      kind === "advance_reversal" ||
      kind === "principal_return" ||
      kind === "principal_return_reversal"
    );
  }
  if (group === "principal_repayment_backfill") {
    return (
      kind === "principal_repayment_backfill" ||
      kind === "principal_repayment_backfill_reversal"
    );
  }
  if (group === "bank_fee") {
    return kind === "bank_fee" || kind === "bank_fee_reversal";
  }
  if (group === "outbound_loan") {
    return OUTBOUND_LOAN_BUSINESS_KINDS.has(kind);
  }
  if (group === "outbound_loan_disbursement") {
    return kind === "outbound_loan_disbursement" || kind === "outbound_loan_disbursement_reversal";
  }
  if (group === "outbound_loan_repayment") {
    return kind === "outbound_loan_repayment" || kind === "outbound_loan_repayment_reversal";
  }
  if (group === "non_operating_income") {
    return kind === "non_operating_income" || kind === "non_operating_income_reversal";
  }
  if (group === "company_pool_receipt") {
    return kind === "company_pool_receipt" || kind === "company_pool_receipt_reversal";
  }
  if (group === "refund_and_correction") {
    return kind === "payment_refund" || kind === "payment_correction";
  }
  if (group === "offline_backfill") {
    return kind === "offline_backfill_payment" || kind === "offline_backfill_reversal";
  }
  if (group === "temporary_contract_advance") {
    return (
      (kind as string) === "temporary_contract_advance_payment" ||
      (kind as string) === "temporary_contract_advance_refund"
    );
  }
  if (group === "opening_and_correction") {
    return kind === "opening" || kind === "correction";
  }
  return (kind as string) === group;
}

export function filterLedgerEntries(
  entries: FundAccountLedgerEntry[],
  filters: FundAccountLedgerFilters
): FundAccountLedgerEntry[] {
  const keyword = filters.keyword.trim().toLowerCase();
  const filtered = entries.filter(entry => {
    if (filters.scopeKey && entry.scopeKey !== filters.scopeKey) return false;
    if (entry.status !== "confirmed" && !filters.includeNonEffective) return false;
    if (entry.includedInOpening && !filters.includeOpeningIncluded) return false;
    if (!entry.affectsBalance && !entry.includedInOpening && !filters.includeNonEffective) return false;
    if (filters.dateFrom && entry.occurredDate < filters.dateFrom) return false;
    if (filters.dateTo && entry.occurredDate > filters.dateTo) return false;
    if (filters.direction && entry.direction !== filters.direction) return false;
    if (!matchesBusinessKindGroup(entry.businessKind, filters.businessKindGroup)) return false;
    if (keyword) {
      const haystack = [
        entry.accountName,
        entry.businessKindLabel,
        entry.businessCode,
        entry.projectName,
        entry.summary,
        entry.payerName,
        entry.payeeName,
        entry.reason,
        entry.evidenceReference,
        entry.actorName
      ].filter(Boolean).join(" ").toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  if (filters.scopeKey) {
    return [...filtered].sort((a, b) => {
      if (a.affectsBalance && b.affectsBalance) {
        return b.sequenceOrder - a.sequenceOrder;
      }
      const timeDiff = new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime();
      return timeDiff !== 0 ? timeDiff : b.sequenceOrder - a.sequenceOrder;
    });
  }

  return [...filtered].sort((a, b) => {
    const timeDiff = new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    if (a.scopeKey !== b.scopeKey) return a.scopeKey.localeCompare(b.scopeKey);
    return b.sequenceOrder - a.sequenceOrder;
  });
}

/**
 * 计算顶部业务收支汇总小计：
 * 严格剔除「期初登记」「余额核对更正」「未生效记录」「已含期初历史实付」，防止将期初余额错算为业务收入。
 */
export function summarizeLedgerEntries(entries: FundAccountLedgerEntry[]): FundAccountLedgerSummary {
  let inflowUnits = 0n;
  let outflowUnits = 0n;
  let businessCount = 0;

  for (const entry of entries) {
    if (!entry.affectsBalance || entry.includedInOpening || entry.status !== "confirmed") continue;
    if (entry.businessKind === "opening" || entry.businessKind === "correction") continue;
    const units = parseYuanToTenThousandths(entry.changeYuan);
    if (units === null || units === 0n) continue;
    businessCount += 1;
    if (units > 0n) inflowUnits += units;
    else outflowUnits += -units;
  }

  const netUnits = inflowUnits - outflowUnits;
  return {
    totalCount: entries.length,
    businessCount,
    inflowYuan: formatTenThousandthsToDecimal(inflowUnits, false),
    outflowYuan: formatTenThousandthsToDecimal(outflowUnits, false),
    netYuan: formatTenThousandthsToDecimal(netUnits, true),
    netSign: netUnits > 0n ? "positive" : netUnits < 0n ? "negative" : "zero"
  };
}

const CSV_FORMULA_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+\-@\t\r]/u;

export function escapeCsvCell(value: string, guardFormula = true): string {
  const normalized = value.replace(/\r?\n/gu, " ");
  const safe = guardFormula && CSV_FORMULA_PREFIX.test(normalized) ? `'${normalized}` : normalized;
  if (/[",\r\n]/u.test(safe)) {
    return `"${safe.replace(/"/gu, "\"\"")}"`;
  }
  return safe;
}

export function isLedgerReceiptEntry(entry: Pick<FundAccountLedgerEntry, "direction" | "businessKind" | "entrySource">): boolean {
  if (entry.direction === "inflow") return true;
  if (entry.direction === "outflow") return false;
  if (
    entry.businessKind === "upward_remittance_reversal" ||
    entry.businessKind === "owner_direct_reversal" ||
    entry.businessKind === "outbound_loan_repayment_reversal"
  ) {
    return false;
  }
  if (
    entry.entrySource === "cash_return" ||
    entry.entrySource === "advance_receipt" ||
    entry.entrySource === "non_operating_income" ||
    entry.entrySource === "company_pool_receipt" ||
    entry.entrySource === "upward_remittance" ||
    entry.entrySource === "owner_direct_receipt" ||
    entry.entrySource === "outbound_loan_repayment"
  ) {
    return true;
  }
  return (
    entry.businessKind === "upward_remittance_receipt" ||
    entry.businessKind === "upward_remittance_correction" ||
    entry.businessKind === "owner_direct_receipt" ||
    entry.businessKind === "owner_direct_correction" ||
    entry.businessKind === "cash_return_receipt" ||
    entry.businessKind === "advance_receipt" ||
    entry.businessKind === "non_operating_income" ||
    entry.businessKind === "company_pool_receipt" ||
    entry.businessKind === "transfer_in" ||
    entry.businessKind === "company_transfer_in" ||
    entry.businessKind === "company_transfer_out_reversal" ||
    entry.businessKind === "employee_loan_repayment" ||
    entry.businessKind === "outbound_loan_repayment" ||
    entry.businessKind === "outbound_loan_disbursement_reversal" ||
    entry.businessKind === "payment_refund" ||
    (entry.businessKind as string) === "temporary_contract_advance_refund"
  );
}

export function buildLedgerCsv(entries: FundAccountLedgerEntry[]): string {
  const headers = [
    "业务日期",
    "资金账户",
    "业务类型",
    "状态",
    "口径（实时动余额 / 已含期初）",
    "业务单号",
    "关联项目",
    "业务摘要",
    "付款方",
    "收款方",
    "付款/变动原因",
    "原单金额（元）",
    "本次变动金额（元）",
    "变动后余额（元）",
    "经办人",
    "核对/复核人",
    "登记时间（北京）",
    "核对依据"
  ];
  const rows = entries.map(entry => {
    const treatmentDisplay = entry.includedInOpening
      ? "已含期初（不动余额）"
      : entry.affectsBalance
        ? "实时动余额"
        : entry.statusLabel;
    const originalDisplay = entry.originalAmountYuan !== null
      ? formatLedgerMoney(entry.originalAmountYuan).replace(/¥/gu, "")
      : "";
    const changeDisplay = entry.includedInOpening
      ? "0.00"
      : entry.changeYuan !== null
        ? formatLedgerMoney(entry.changeYuan, { signed: true }).replace(/¥/gu, "")
        : "";
    const balanceDisplay = entry.affectsBalance && entry.balanceAfterYuan !== null
      ? formatLedgerMoney(entry.balanceAfterYuan).replace(/¥/gu, "")
      : "";
    const recordedBeijing = entry.recordedAt ? chinaDateTimeInput(new Date(entry.recordedAt)) : "";
    return [
      escapeCsvCell(entry.occurredDate),
      escapeCsvCell(entry.accountName),
      escapeCsvCell(entry.businessKindLabel),
      escapeCsvCell(entry.statusLabel),
      escapeCsvCell(treatmentDisplay),
      escapeCsvCell(entry.businessCode ?? ""),
      escapeCsvCell(entry.projectName ?? ""),
      escapeCsvCell(entry.summary),
      escapeCsvCell(entry.payerName),
      escapeCsvCell(entry.payeeName),
      escapeCsvCell(entry.reason),
      escapeCsvCell(originalDisplay, false),
      escapeCsvCell(changeDisplay, false),
      escapeCsvCell(balanceDisplay, false),
      escapeCsvCell(entry.actorName),
      escapeCsvCell(entry.confirmedByName ?? ""),
      escapeCsvCell(recordedBeijing),
      escapeCsvCell(entry.evidenceReference ?? "")
    ].join(",");
  });
  return `\uFEFF${[headers.map(item => escapeCsvCell(item)).join(","), ...rows].join("\r\n")}`;
}
