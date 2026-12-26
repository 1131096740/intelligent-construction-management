import type {
  InternalBankLedgerResponse,
  InternalBankPositionStatus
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
