import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import type { LoanBilateralOffsetCandidate } from "../../../api/outbound-loan.api";
import { parseYuanTenThousandths } from "../loan-ledger.helpers";

export interface BilateralPostOffsetPreview {
  proposedAmountYuan: string;
  exceedsMaxOffset: boolean;
  exceedByYuan: string;
  afterOutboundNetRemainingYuan: string;
  afterInboundAvailableForOffsetYuan: string;
  afterInboundNetRemainingYuan: string;
  afterReferenceNetDiffYuan: string;
  afterReferenceNetDirection: "they_owe_us" | "we_owe_them" | "balanced";
}

function formatScaled4Units(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const integer = abs / 10000n;
  const frac = (abs % 10000n).toString().padStart(4, "0");
  return `${negative ? "-" : ""}${integer.toString()}.${frac}`;
}

export function bilateralDirectionLabel(
  direction: "they_owe_us" | "we_owe_them" | "balanced"
): string {
  if (direction === "they_owe_us") return "参考净应收（对方净欠我们）";
  if (direction === "we_owe_them") return "参考净应付（我们净欠对方）";
  return "双边余额持平";
}

/**
 * 纯函数计算同人双向显式互抵生效后的双边剩余本金预览（使用 BigInt 万分之一元避免浮点误差）。
 */
export function computeBilateralPostOffsetPreview(
  candidate: Pick<
    LoanBilateralOffsetCandidate,
    "outboundNetRemainingYuan" | "inboundAvailableForOffsetYuan" | "inboundNetRemainingYuan" | "maxOffsetYuan"
  > | null,
  rawAmountYuan: string
): BilateralPostOffsetPreview | null {
  if (!candidate) return null;
  let normalized: string | null = null;
  try {
    normalized = normalizeBusinessAmount(rawAmountYuan.trim());
  } catch {
    return null;
  }
  if (!normalized || normalized === "0.0000") return null;

  const amountUnits = parseYuanTenThousandths(normalized);
  const outboundUnits = parseYuanTenThousandths(candidate.outboundNetRemainingYuan);
  const inboundAvailableUnits = parseYuanTenThousandths(candidate.inboundAvailableForOffsetYuan);
  const inboundNetUnits = parseYuanTenThousandths(candidate.inboundNetRemainingYuan);
  const maxUnits = parseYuanTenThousandths(candidate.maxOffsetYuan);

  if (
    amountUnits === null ||
    amountUnits <= 0n ||
    outboundUnits === null ||
    inboundAvailableUnits === null ||
    inboundNetUnits === null ||
    maxUnits === null
  ) {
    return null;
  }

  const exceedsMaxOffset = amountUnits > maxUnits;
  const exceedUnits = exceedsMaxOffset ? amountUnits - maxUnits : 0n;
  const effectiveUnits = exceedsMaxOffset ? maxUnits : amountUnits;

  const afterOutboundUnits =
    outboundUnits > effectiveUnits ? outboundUnits - effectiveUnits : 0n;
  const afterInboundAvailableUnits =
    inboundAvailableUnits > effectiveUnits ? inboundAvailableUnits - effectiveUnits : 0n;
  const afterInboundNetUnits =
    inboundNetUnits > effectiveUnits ? inboundNetUnits - effectiveUnits : 0n;
  const afterDiffUnits = afterOutboundUnits - afterInboundNetUnits;

  return {
    proposedAmountYuan: normalized,
    exceedsMaxOffset,
    exceedByYuan: formatScaled4Units(exceedUnits),
    afterOutboundNetRemainingYuan: formatScaled4Units(afterOutboundUnits),
    afterInboundAvailableForOffsetYuan: formatScaled4Units(afterInboundAvailableUnits),
    afterInboundNetRemainingYuan: formatScaled4Units(afterInboundNetUnits),
    afterReferenceNetDiffYuan: formatScaled4Units(
      afterDiffUnits < 0n ? -afterDiffUnits : afterDiffUnits
    ),
    afterReferenceNetDirection:
      afterDiffUnits > 0n
        ? "they_owe_us"
        : afterDiffUnits < 0n
          ? "we_owe_them"
          : "balanced"
  };
}

export interface FiveStateAuditStep {
  key: string;
  label: string;
  tone: "primary" | "success" | "warning" | "danger" | "default";
  actorName: string;
  timestamp: string;
  detail: string;
}

/**
 * 构建统一 5 态（待复核 / 退回 / 生效 / 作废放弃 / 冲销）审计时间线条目。
 */
export function buildFiveStateAuditTimeline(record: {
  createdAt: string;
  createdBy: { name: string } | null;
  returnedAt: string | null;
  returnedBy: { name: string } | null;
  returnReason: string | null;
  confirmedAt: string | null;
  confirmedBy: { name: string } | null;
  reviewNote: string | null;
  cancelledAt: string | null;
  cancelledBy: { name: string } | null;
  cancelReason: string | null;
  reversedAt: string | null;
  reversedBy: { name: string } | null;
  reversalReason: string | null;
}): FiveStateAuditStep[] {
  const steps: FiveStateAuditStep[] = [
    {
      key: "created",
      label: "制单提交",
      tone: "primary",
      actorName: record.createdBy?.name ?? "经办人",
      timestamp: record.createdAt,
      detail: "已创建并提交单据"
    }
  ];

  if (record.returnedAt) {
    steps.push({
      key: "returned",
      label: "退回修改",
      tone: "warning",
      actorName: record.returnedBy?.name ?? "财务主管",
      timestamp: record.returnedAt,
      detail: record.returnReason ? `退回原因：${record.returnReason}` : "已退回原制单人修改"
    });
  }

  if (record.confirmedAt) {
    steps.push({
      key: "confirmed",
      label: "确认生效",
      tone: "success",
      actorName: record.confirmedBy?.name ?? "复核人",
      timestamp: record.confirmedAt,
      detail: record.reviewNote ? `复核意见：${record.reviewNote}` : "单据已确认生效"
    });
  }

  if (record.cancelledAt) {
    steps.push({
      key: "cancelled",
      label: "作废放弃",
      tone: "default",
      actorName: record.cancelledBy?.name ?? "经办人",
      timestamp: record.cancelledAt,
      detail: record.cancelReason ? `作废原因：${record.cancelReason}` : "已作废放弃"
    });
  }

  if (record.reversedAt) {
    steps.push({
      key: "reversed",
      label: "冲销作废",
      tone: "danger",
      actorName: record.reversedBy?.name ?? "主管",
      timestamp: record.reversedAt,
      detail: record.reversalReason ? `冲销原因：${record.reversalReason}` : "已冲销作废并重算台账"
    });
  }

  return steps.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
