import type {
  InternalBankLedgerResponse,
  InternalBankPhysicalAccountItem,
  InternalBankPositionStatus,
  InternalBankProjectPositionItem
} from "../../api/internal-bank.api";
import { formatCentsDisplay, formatYuanDisplay } from "../../lib/money";

const VISUAL_MINUS = "\u2212";
const INTERNAL_BANK_DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/u;

interface ParsedInternalBankDecimal {
  negative: boolean;
  isZero: boolean;
  normalized: string;
  whole: string;
  fraction: string;
  hasSubCentPrecision: boolean;
}

function parseInternalBankDecimal(
  raw: string | null | undefined
): ParsedInternalBankDecimal | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw
    .trim()
    .replace(/\u2212/gu, "-")
    .replace(/[,，\s]/gu, "")
    .replace(/^([+-]?)[¥￥]/u, "$1");
  if (!cleaned) return null;
  const match = INTERNAL_BANK_DECIMAL_PATTERN.exec(cleaned);
  if (!match) return null;
  const [, rawSign, rawWhole, rawFraction = ""] = match;
  const whole = rawWhole.replace(/^0+(?=\d)/u, "");
  const isZero = whole === "0" && /^0*$/u.test(rawFraction);
  const negative = rawSign === "-" && !isZero;
  const normalized = `${negative ? "-" : ""}${whole}${rawFraction ? `.${rawFraction}` : ""}`;
  const hasSubCentPrecision =
    rawFraction.length > 2 && !/^0+$/u.test(rawFraction.slice(2));
  return {
    negative,
    isZero,
    normalized,
    whole,
    fraction: rawFraction,
    hasSubCentPrecision
  };
}

function toVisualMinus(text: string): string {
  return text.startsWith("-") ? `${VISUAL_MINUS}${text.slice(1)}` : text;
}

export function formatInternalBankAmount(
  raw: string | null | undefined,
  options?: { signed?: boolean; emptyText?: string; exact?: boolean }
): string {
  const emptyText = options?.emptyText ?? "—";
  if (raw === null || raw === undefined || raw.trim() === "") {
    return emptyText;
  }
  const parsed = parseInternalBankDecimal(raw);
  if (!parsed) {
    return raw;
  }
  const exactAscii = formatYuanDisplay(parsed.normalized, {
    mode: "summary",
    emptyText
  });
  if (!parsed.hasSubCentPrecision || options?.exact) {
    const exactDisplay = toVisualMinus(exactAscii);
    if (!parsed.isZero && !parsed.negative && options?.signed) {
      return `+${exactDisplay}`;
    }
    return exactDisplay;
  }
  const unscaled = BigInt(`${parsed.whole}${parsed.fraction}`);
  const divisor = 10n ** BigInt(parsed.fraction.length - 2);
  const quotient = unscaled / divisor;
  const remainder = unscaled % divisor;
  const roundedAbsCents = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const signedRoundedCents =
    roundedAbsCents === 0n ? 0n : parsed.negative ? -roundedAbsCents : roundedAbsCents;
  const roundedDisplay = toVisualMinus(formatCentsDisplay(signedRoundedCents, { emptyText }));
  const signPrefix = signedRoundedCents > 0n && options?.signed ? "+" : "";
  return `≈${signPrefix}${roundedDisplay}`;
}

export function formatInternalBankAmountTitle(
  raw: string | null | undefined
): string | undefined {
  const parsed = parseInternalBankDecimal(raw);
  if (!parsed || !parsed.hasSubCentPrecision) return undefined;
  return `精确金额：${formatInternalBankAmount(raw, { exact: true })}`;
}

export function formatInternalBankStatusLabel(
  label: string | null | undefined
): string {
  if (!label) return "—";
  return label.replace(/（-）/gu, `（${VISUAL_MINUS}）`);
}

export function internalBankStatusTagTheme(
  status: InternalBankPositionStatus
): "success" | "danger" | "default" {
  if (status === "surplus") return "success";
  if (status === "deficit") return "danger";
  return "default";
}

export function internalBankAmountClass(
  raw: string | null | undefined
): "ib-amount--positive" | "ib-amount--negative" | "ib-amount--neutral" {
  const parsed = parseInternalBankDecimal(raw);
  if (!parsed || parsed.isZero) return "ib-amount--neutral";
  return parsed.negative ? "ib-amount--negative" : "ib-amount--positive";
}

export type InternalBankPhysicalAccountVerificationStatus =
  | "verified"
  | "not_yet_opened_at_cutoff"
  | "unverified";

export interface InternalBankPhysicalAccountSummary {
  cutoffDate: string | null;
  totalCount: number;
  verifiedCount: number;
  notYetOpenedCount: number;
  notYetOpenedAccountNames: string[];
  unverifiedCount: number;
  unverifiedAccountNames: string[];
  applicableCount: number;
  hasUnverifiedAccounts: boolean;
  kpiValue: string;
  kpiMeta: string;
  bannerTheme: "success" | "warning";
  bannerTitle: string;
  cutoffExclusionNote: string | null;
}

export function classifyInternalBankPhysicalAccount(
  account: InternalBankPhysicalAccountItem,
  ledger: Pick<InternalBankLedgerResponse, "asOfDate" | "filters" | "reconciliation"> | null
): InternalBankPhysicalAccountVerificationStatus {
  const cutoffDate = ledger?.asOfDate?.trim() || ledger?.filters?.asOfDate?.trim() || null;
  const unknownNames = new Set(
    (ledger?.reconciliation.unknownBalanceAccountNames ?? [])
      .map((name) => name.trim())
      .filter(Boolean)
  );
  const isMarkedUnknown = unknownNames.has(account.accountName.trim());

  if (account.hasOpening && account.confirmedBalanceYuan !== null && !isMarkedUnknown) {
    return "verified";
  }
  if (
    account.confirmedBalanceYuan === null &&
    cutoffDate !== null &&
    !isMarkedUnknown &&
    Boolean(account.asOfDate && account.asOfDate.trim() > cutoffDate)
  ) {
    return "not_yet_opened_at_cutoff";
  }
  return "unverified";
}

export function formatInternalBankPhysicalBalanceText(
  account: InternalBankPhysicalAccountItem,
  ledger: Pick<InternalBankLedgerResponse, "asOfDate" | "filters" | "reconciliation"> | null
): string {
  const status = classifyInternalBankPhysicalAccount(account, ledger);
  if (status === "verified" && account.confirmedBalanceYuan !== null) {
    return formatInternalBankAmount(account.confirmedBalanceYuan);
  }
  if (status === "not_yet_opened_at_cutoff") {
    return "该日尚未到核对日";
  }
  return account.hasOpening || Boolean(account.asOfDate)
    ? "余额未知（待核对）"
    : "尚未登记期初";
}

export function summarizeInternalBankPhysicalAccounts(
  ledger: InternalBankLedgerResponse | null
): InternalBankPhysicalAccountSummary {
  if (!ledger) {
    return {
      cutoffDate: null,
      totalCount: 0,
      verifiedCount: 0,
      notYetOpenedCount: 0,
      notYetOpenedAccountNames: [],
      unverifiedCount: 0,
      unverifiedAccountNames: [],
      applicableCount: 0,
      hasUnverifiedAccounts: false,
      kpiValue: "—",
      kpiMeta: "",
      bannerTheme: "warning",
      bannerTitle: "",
      cutoffExclusionNote: null
    };
  }

  const cutoffDate = ledger.asOfDate?.trim() || ledger.filters?.asOfDate?.trim() || null;
  const accounts = ledger.physicalAccounts ?? [];
  let verifiedCount = 0;
  const notYetOpenedAccountNames: string[] = [];
  const unverifiedAccountNames: string[] = [];

  for (const account of accounts) {
    const status = classifyInternalBankPhysicalAccount(account, ledger);
    if (status === "verified") {
      verifiedCount += 1;
    } else if (status === "not_yet_opened_at_cutoff") {
      notYetOpenedAccountNames.push(account.accountName);
    } else {
      unverifiedAccountNames.push(account.accountName);
    }
  }

  const totalCount = accounts.length;
  const notYetOpenedCount = notYetOpenedAccountNames.length;
  const unknownReconCount = (ledger.reconciliation.unknownBalanceAccountNames ?? [])
    .map((name) => name.trim())
    .filter(Boolean).length;
  const unverifiedCount = Math.max(unverifiedAccountNames.length, unknownReconCount);
  const applicableCount = verifiedCount + unverifiedCount;
  const hasUnverifiedAccounts = unverifiedCount > 0;
  const formattedTotal = formatInternalBankAmount(ledger.physicalTotalBalanceYuan);

  let kpiValue: string;
  let kpiMeta: string;
  if (hasUnverifiedAccounts) {
    kpiValue = `待核对（已核 ${verifiedCount}/${applicableCount} 户）`;
    if (cutoffDate && notYetOpenedCount > 0) {
      kpiMeta = `截至 ${cutoffDate} 应核 ${applicableCount} 个账户，尚有 ${unverifiedCount} 个账户未完成期初核验；另有 ${notYetOpenedCount} 个账户于该日后核对开户（已核账户实盘合计 ${formattedTotal}）`;
    } else {
      kpiMeta = `共 ${applicableCount} 个账户，尚有 ${unverifiedCount} 个账户未完成期初核验（已核账户实盘合计 ${formattedTotal}）`;
    }
  } else if (cutoffDate && notYetOpenedCount > 0) {
    kpiValue = formattedTotal;
    if (verifiedCount === 0) {
      kpiMeta = `截至 ${cutoffDate} 全部 ${totalCount} 个账户均尚未到达期初核对日，该时点暂无可统计实盘余额`;
    } else {
      kpiMeta = `截至 ${cutoffDate} 已纳入 ${verifiedCount}/${totalCount} 个账户（另有 ${notYetOpenedCount} 个账户于该日后才核对开户，未计入该时点实盘）`;
    }
  } else {
    kpiValue = formattedTotal;
    kpiMeta = `汇总 ${totalCount} 个账户（含启用中公司对公户及公共现金）`;
  }

  const bannerTheme: "success" | "warning" =
    ledger.reconciliation.isBalanced && !hasUnverifiedAccounts ? "success" : "warning";

  const bannerTitle = hasUnverifiedAccounts
    ? `期初余额待核对（已核 ${verifiedCount}/${applicableCount} 户）· 暂不判定账实平账`
    : ledger.reconciliation.statusLabel;

  let cutoffExclusionNote: string | null = null;
  if (cutoffDate && notYetOpenedCount > 0) {
    if (verifiedCount === 0 && !hasUnverifiedAccounts) {
      cutoffExclusionNote = `截至 ${cutoffDate}，全部 ${notYetOpenedCount} 个账户（${notYetOpenedAccountNames.join("、")}）尚未到达其期初核对日，该时点暂无纳入实盘与内部头寸汇总的资金账户。`;
    } else {
      cutoffExclusionNote = `截至 ${cutoffDate}，有 ${notYetOpenedCount} 个账户（${notYetOpenedAccountNames.join("、")}）尚未到达其期初核对日，未纳入该时点实盘与内部头寸汇总。`;
    }
  }

  return {
    cutoffDate,
    totalCount,
    verifiedCount,
    notYetOpenedCount,
    notYetOpenedAccountNames,
    unverifiedCount,
    unverifiedAccountNames,
    applicableCount,
    hasUnverifiedAccounts,
    kpiValue,
    kpiMeta,
    bannerTheme,
    bannerTitle,
    cutoffExclusionNote
  };
}

export function resolveInternalBankComprehensiveBadge(
  row: Pick<
    InternalBankProjectPositionItem,
    | "comprehensivePositionYuan"
    | "comprehensivePositionStatus"
    | "comprehensivePositionStatusLabel"
  >
): {
  status: InternalBankPositionStatus;
  label: string;
  theme: "success" | "danger" | "default";
} {
  const parsed = parseInternalBankDecimal(row.comprehensivePositionYuan);
  const status: InternalBankPositionStatus = parsed
    ? parsed.isZero
      ? "balanced"
      : parsed.negative
        ? "deficit"
        : "surplus"
    : row.comprehensivePositionStatus;
  const rawLabel =
    status === row.comprehensivePositionStatus && row.comprehensivePositionStatusLabel
      ? row.comprehensivePositionStatusLabel
      : status === "surplus"
        ? "存池结余（+）"
        : status === "deficit"
          ? "占用资金池（-）"
          : "收支平衡";
  return {
    status,
    label: formatInternalBankStatusLabel(rawLabel),
    theme: internalBankStatusTagTheme(status)
  };
}

export interface InternalBankDisplayedProjectPositionSummary {
  projectCount: number;
  surplusProjectCount: number;
  surplusTotalYuan: string;
  deficitProjectCount: number;
  deficitTotalYuan: string;
}

function parseToTenThousandths(raw: string | null | undefined): bigint {
  const parsed = parseInternalBankDecimal(raw);
  if (!parsed || parsed.isZero) return 0n;
  const frac4 = parsed.fraction.slice(0, 4).padEnd(4, "0");
  const absUnits = BigInt(parsed.whole) * 10000n + BigInt(frac4);
  return parsed.negative ? -absUnits : absUnits;
}

function formatTenThousandthsPlain(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 10000n;
  const frac4 = String(abs % 10000n).padStart(4, "0");
  const frac = frac4.endsWith("00") ? frac4.slice(0, 2) : frac4;
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

export function summarizeInternalBankProjectPositions(
  projects: readonly Pick<InternalBankProjectPositionItem, "comprehensivePositionYuan">[]
): InternalBankDisplayedProjectPositionSummary {
  let surplusProjectCount = 0;
  let surplusUnits = 0n;
  let deficitProjectCount = 0;
  let deficitUnits = 0n;

  for (const project of projects) {
    const units = parseToTenThousandths(project.comprehensivePositionYuan);
    if (units > 0n) {
      surplusProjectCount += 1;
      surplusUnits += units;
    } else if (units < 0n) {
      deficitProjectCount += 1;
      deficitUnits += -units;
    }
  }

  return {
    projectCount: projects.length,
    surplusProjectCount,
    surplusTotalYuan: formatTenThousandthsPlain(surplusUnits),
    deficitProjectCount,
    deficitTotalYuan: formatTenThousandthsPlain(deficitUnits)
  };
}

export interface PoolComponentBreakdownRow {
  id: string;
  groupLabel: string;
  itemName: string;
  detailText: string;
  amountYuan: string;
  signed: boolean;
}

export function buildPoolComponentBreakdownRows(
  ledger: InternalBankLedgerResponse | null
): PoolComponentBreakdownRow[] {
  if (!ledger) return [];
  const pc = ledger.poolComponents;
  return [
    {
      id: "projects-total",
      groupLabel: "① 项目内部银行",
      itemName: "各项目综合净头寸合计（含期初归属）",
      detailText: `期初归属 ${formatInternalBankAmount(pc.projectsOpeningAttributedTotalYuan)} + 期间实收 ${formatInternalBankAmount(pc.projectsInflowTotalYuan)} − 期间实付 ${formatInternalBankAmount(pc.projectsOutflowTotalYuan)}`,
      amountYuan: pc.projectsComprehensiveTotalYuan,
      signed: true
    },
    {
      id: "company-daily",
      groupLabel: "② 公司日常收支",
      itemName: "公司日常收支净额（无项目费用/手续费/营业外）",
      detailText: `收入 ${formatInternalBankAmount(pc.companyDailyInflowYuan)} − 支出 ${formatInternalBankAmount(pc.companyDailyOutflowYuan)}（共 ${pc.companyDailyFlowCount} 笔）`,
      amountYuan: pc.companyDailyNetYuan,
      signed: true
    },
    {
      id: "external-borrowing",
      groupLabel: "③ 外部借贷资金",
      itemName: "外部借入净未还（垫资借入 − 实扣本金归还）",
      detailText: `实收借入 ${formatInternalBankAmount(pc.externalBorrowingInflowYuan)} − 实扣归还 ${formatInternalBankAmount(pc.externalBorrowingRepaidYuan)}（共 ${pc.externalBorrowingFlowCount} 笔）`,
      amountYuan: pc.externalBorrowingNetYuan,
      signed: true
    },
    {
      id: "outbound-lending",
      groupLabel: "③ 外部借贷资金",
      itemName: "对外出借及员工暂支对池影响（放款占用资金池）",
      detailText: `累计放款 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingDisbursedYuan)} − 累计收回 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingRepaidYuan)}（净未收 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingUncollectedYuan)}，共 ${pc.outboundAndEmployeeLendingFlowCount} 笔）`,
      amountYuan: pc.outboundAndEmployeeLendingPoolEffectYuan,
      signed: true
    },
    {
      id: "company-pool-unallocated",
      groupLabel: "④ 公司统筹与期初",
      itemName: "公司统筹池 / 期初未分配基准余额及核对调整",
      detailText: `期初未分配 ${formatInternalBankAmount(pc.openingUnallocatedPoolYuan)}；期初公司日常 ${formatInternalBankAmount(pc.openingCompanyDailyYuan)}；统筹收款池 ${formatInternalBankAmount(pc.companyPoolReceiptsNetYuan)}；混池回流 ${formatInternalBankAmount(pc.companyPoolCashReturnsNetYuan)}；余额核对调整 ${formatInternalBankAmount(pc.balanceCorrectionDeltaYuan, { signed: true })}`,
      amountYuan: pc.companyPoolAndUnallocatedTotalYuan,
      signed: true
    }
  ];
}
