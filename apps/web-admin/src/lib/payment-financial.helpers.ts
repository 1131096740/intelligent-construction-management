import { centsTextToYuanText, yuanTextToCentsText } from "./money";
import type {
  PaymentExecutionCorrectionItem,
  PaymentRefundCapabilityExecution
} from "../api/payment-financial.api";

export interface CorrectionImpactPreview {
  deltaCents: bigint;
  deltaText: string;
  tone: "info" | "warning";
  summary: string;
  offsetWarning: string | null;
}

export function formatSignedCentsDelta(deltaCents: bigint): string {
  if (deltaCents === 0n) return "¥0.00";
  const sign = deltaCents > 0n ? "+" : "-";
  const abs = deltaCents > 0n ? deltaCents : -deltaCents;
  return `${sign}¥${centsTextToYuanText(abs.toString())}`;
}

export function formatCentsDisplay(cents: string | bigint | null | undefined): string {
  if (cents === null || cents === undefined || cents === "") return "¥0.00";
  const raw = typeof cents === "bigint" ? cents.toString() : cents.trim();
  if (!/^-?\d+$/u.test(raw)) return "¥0.00";
  const value = BigInt(raw);
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}¥${centsTextToYuanText(abs.toString())}`;
}

export function centsToPlainYuanInput(cents: string | null | undefined): string {
  if (!cents || !/^\d+$/u.test(cents.trim())) return "";
  return centsTextToYuanText(cents.trim()).replaceAll(",", "");
}

export function correctionStatusLabel(status: PaymentExecutionCorrectionItem["status"]): string {
  if (status === "draft") return "草稿";
  if (status === "confirmed") return "已确认生效";
  if (status === "rejected") return "已驳回";
  if (status === "abandoned" || status === "cancelled") return "已放弃";
  return "待财务主管复核";
}

export function correctionStatusTheme(
  status: PaymentExecutionCorrectionItem["status"]
): "default" | "warning" | "success" | "danger" {
  if (status === "draft" || status === "abandoned" || status === "cancelled") return "default";
  if (status === "confirmed") return "success";
  if (status === "rejected") return "danger";
  return "warning";
}

export function buildCorrectionImpactPreview(
  execution: PaymentRefundCapabilityExecution,
  correctedAmountYuan: string,
  correctedPaidAt: string
): CorrectionImpactPreview | null {
  const trimmedAmount = correctedAmountYuan.trim();
  if (!trimmedAmount) return null;
  let correctedCents: bigint;
  try {
    correctedCents = BigInt(yuanTextToCentsText(trimmedAmount));
  } catch {
    return null;
  }
  if (correctedCents <= 0n) return null;

  const currentCents = BigInt(execution.effectiveAmountCents);
  const deltaCents = correctedCents - currentCents;
  const deltaText = formatSignedCentsDelta(deltaCents);
  const accountLabel = execution.fundingAccountName || "原付款资金账户";

  if (deltaCents === 0n) {
    return {
      deltaCents,
      deltaText,
      tone: "info",
      summary:
        correctedPaidAt.trim() && correctedPaidAt.trim() !== execution.effectivePaidAt
          ? "仅更正实际付款日期，不发生金额或资金账户余额变动。"
          : "更正后的金额与日期均未变化。",
      offsetWarning: null
    };
  }

  if (execution.openingTreatment === "included") {
    return {
      deltaCents,
      deltaText,
      tone: "info",
      summary: `该笔为已含期初余额的历史实付，确认后仅调整付款单、结算单与经营账对外支付依据（${deltaText}），不会变动「${accountLabel}」当前系统余额。`,
      offsetWarning: null
    };
  }

  if (execution.outboundLoanOffset) {
    if (execution.outboundLoanOffset.isZeroCashFullOffset) {
      return {
        deltaCents,
        deltaText,
        tone: "warning",
        summary: "该笔为全额抵扣对外出借（0元打款），不允许更正金额，仅支持调整付款日期。",
        offsetWarning: "请保持金额与当前有效实付一致。"
      };
    }
    const cashPaidCents = BigInt(execution.outboundLoanOffset.cashPaidCents);
    const effectiveCashDelta = correctedCents - cashPaidCents;
    const cashEffect =
      effectiveCashDelta > 0n
        ? `从「${accountLabel}」补扣 ${formatCentsDisplay(effectiveCashDelta)}`
        : effectiveCashDelta < 0n
          ? `向「${accountLabel}」回补 ${formatCentsDisplay(-effectiveCashDelta)}`
          : `不变动「${accountLabel}」余额`;
    return {
      deltaCents,
      deltaText,
      tone: "warning",
      summary: `确认金额更正后，付款净已付变动 ${deltaText}，资金账户将${cashEffect}。`,
      offsetWarning: `本笔实付关联对外出借抵扣 ${formatCentsDisplay(execution.outboundLoanOffset.offsetAmountCents)}（借款人：${execution.outboundLoanOffset.borrowerName}，原现金打款 ${formatCentsDisplay(cashPaidCents)}）。财务主管确认金额更正后，系统将在同一事务中自动冲销该笔对外出借抵扣及对应跨公司往来。`
    };
  }

  if (!execution.fundingAccountId) {
    return {
      deltaCents,
      deltaText,
      tone: "info",
      summary: `原实付未关联系统资金账户，确认后付款净已付变动 ${deltaText}。`,
      offsetWarning: null
    };
  }

  const cashEffect =
    deltaCents > 0n
      ? `从「${accountLabel}」补扣 ${formatCentsDisplay(deltaCents)}`
      : `向「${accountLabel}」回补 ${formatCentsDisplay(-deltaCents)}`;

  return {
    deltaCents,
    deltaText,
    tone: "info",
    summary: `财务主管确认后，付款净已付变动 ${deltaText}，并同步${cashEffect}；原实付记录完整保留。`,
    offsetWarning: null
  };
}

export function validateCorrectionRequestInput(params: {
  execution: PaymentRefundCapabilityExecution;
  correctedAmountYuan: string;
  correctedPaidAt: string;
  correctionReason: string;
}): { ok: true; correctedAmountCents: string; correctedPaidAt: string; correctionReason: string } | { ok: false; error: string } {
  const { execution } = params;
  const trimmedAmount = params.correctedAmountYuan.trim();
  const trimmedDate = params.correctedPaidAt.trim();
  const trimmedReason = params.correctionReason.trim();
  if (!trimmedAmount) return { ok: false, error: "请填写更正后的实付金额" };
  let correctedCentsStr: string;
  try {
    correctedCentsStr = yuanTextToCentsText(trimmedAmount);
  } catch {
    return { ok: false, error: "更正后的金额格式不正确，请最多输入两位小数" };
  }
  const correctedCents = BigInt(correctedCentsStr);
  if (correctedCents <= 0n) return { ok: false, error: "更正后的实付金额必须大于 0" };
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmedDate)) {
    return { ok: false, error: "请选择正确的更正后付款日期（YYYY-MM-DD）" };
  }
  if (!trimmedReason) return { ok: false, error: "请填写更正原因" };

  const currentCents = BigInt(execution.effectiveAmountCents);
  if (correctedCents === currentCents && trimmedDate === execution.effectivePaidAt) {
    return { ok: false, error: "更正后的金额和日期与当前有效实付完全相同，无需提交更正" };
  }
  if (correctedCents !== currentCents && !execution.canCorrectAmount) {
    return {
      ok: false,
      error: execution.correctAmountBlockedReason || "当前实付不支持更正金额，仅允许调整付款日期"
    };
  }
  const refundedCents = BigInt(execution.refundedCents);
  if (correctedCents < refundedCents) {
    return {
      ok: false,
      error: `更正后的实付金额不能低于本笔已退款金额 ${formatCentsDisplay(refundedCents)}`
    };
  }
  return {
    ok: true,
    correctedAmountCents: correctedCentsStr,
    correctedPaidAt: trimmedDate,
    correctionReason: trimmedReason
  };
}

export function validateRefundInput(params: {
  execution: PaymentRefundCapabilityExecution;
  amountYuan: string;
  receivedAt: string;
  accountId: string;
  reason: string;
}): { ok: true; amountCents: string; receivedAt: string; accountId: string; reason: string } | { ok: false; error: string } {
  const { execution } = params;
  const trimmedAmount = params.amountYuan.trim();
  const trimmedDate = params.receivedAt.trim();
  const trimmedAccount = params.accountId.trim();
  const trimmedReason = params.reason.trim();
  if (!trimmedAmount) return { ok: false, error: "请填写实际收到的退款金额" };
  let amountCentsStr: string;
  try {
    amountCentsStr = yuanTextToCentsText(trimmedAmount);
  } catch {
    return { ok: false, error: "退款金额格式不正确，请最多输入两位小数" };
  }
  const amountCents = BigInt(amountCentsStr);
  if (amountCents <= 0n) return { ok: false, error: "退款金额必须大于 0" };
  const refundableCents = BigInt(execution.refundableCents);
  if (amountCents > refundableCents) {
    return {
      ok: false,
      error: `退款金额不能超过本笔当前可退上限 ${formatCentsDisplay(refundableCents)}`
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmedDate)) {
    return { ok: false, error: "请选择正确的退款到账日期（YYYY-MM-DD）" };
  }
  if (trimmedDate < execution.effectivePaidAt) {
    return {
      ok: false,
      error: `退款到账日期不能早于有效付款日期（${execution.effectivePaidAt}）`
    };
  }
  if (!trimmedAccount) {
    return { ok: false, error: "请选择实际收款的资金账户" };
  }
  if (!trimmedReason) {
    return { ok: false, error: "请填写退款原因" };
  }
  return {
    ok: true,
    amountCents: amountCentsStr,
    receivedAt: trimmedDate,
    accountId: trimmedAccount,
    reason: trimmedReason
  };
}
