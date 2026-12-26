import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PaymentRefundCapabilityExecution } from "../../api/payment-financial.api";
import {
  buildCorrectionImpactPreview,
  centsToPlainYuanInput,
  correctionStatusLabel,
  correctionStatusTheme,
  formatCentsDisplay,
  formatSignedCentsDelta,
  validateCorrectionRequestInput,
  validateRefundInput
} from "../../lib/payment-financial.helpers";

function makeExecution(
  overrides: Partial<PaymentRefundCapabilityExecution> = {}
): PaymentRefundCapabilityExecution {
  return {
    executionId: "22222222-2222-4222-8222-222222222222",
    batchLabel: "FK-001 · 第1笔",
    paidAt: "2026-11-01",
    amountCents: "100000",
    effectivePaidAt: "2026-11-01",
    effectiveAmountCents: "100000",
    isCorrected: false,
    executedByUserId: "u-cashier",
    executedByName: "出纳甲",
    fundingAccountId: "11111111-1111-4111-8111-111111111111",
    fundingAccountName: "甲公司对公户",
    fundingAccountKind: "company",
    openingTreatment: "not_included",
    refundedCents: "0",
    refundableCents: "100000",
    hasPendingCorrection: false,
    pendingCorrectionId: null,
    canCorrectExecution: true,
    correctBlockedReason: null,
    canCorrectAmount: true,
    correctAmountBlockedReason: null,
    crossBalanceCorrectionBlocked: false,
    crossBalanceCorrectionReason: null,
    pendingFundBalanceReviewBlocked: false,
    canRefundExecution: true,
    refundBlockedReason: null,
    outboundLoanOffset: null,
    attachedBankFee: null,
    ...overrides
  };
}

describe("payment-financial-panel.helpers", () => {
  it("formats signed deltas, cents display, and correction status metadata", () => {
    expect(formatSignedCentsDelta(20000n)).toBe("+¥200.00");
    expect(formatSignedCentsDelta(-5050n)).toBe("-¥50.50");
    expect(formatSignedCentsDelta(0n)).toBe("¥0.00");
    expect(formatCentsDisplay("123456")).toBe("¥1,234.56");
    expect(formatCentsDisplay(20000n)).toBe("¥200.00");
    expect(formatCentsDisplay(-5050n)).toBe("-¥50.50");
    // NUM-05: 空值与非法串默认严守 "—"，绝不抛错也不静默伪造为 ¥0.00；仅明确「无记录即零」时显式传 emptyText
    expect(formatCentsDisplay(null)).toBe("—");
    expect(formatCentsDisplay(undefined)).toBe("—");
    expect(formatCentsDisplay("")).toBe("—");
    expect(formatCentsDisplay("abc")).toBe("—");
    expect(formatCentsDisplay("12.34")).toBe("—");
    expect(formatCentsDisplay("abc", { emptyText: "待核对" })).toBe("待核对");
    expect(formatCentsDisplay(null, { emptyText: "¥0.00" })).toBe("¥0.00");
    expect(centsToPlainYuanInput("123456")).toBe("1234.56");
    expect(correctionStatusLabel("pending_confirm")).toBe("待财务主管复核");
    expect(correctionStatusLabel("confirmed")).toBe("已确认生效");
    expect(correctionStatusLabel("rejected")).toBe("已驳回");
    expect(correctionStatusTheme("rejected")).toBe("danger");
  });

  it("previews fund impact accurately for normal, opening-included, and mixed outbound-loan offset executions", () => {
    const normal = buildCorrectionImpactPreview(makeExecution(), "800.00", "2026-11-01");
    expect(normal?.deltaCents).toBe(-20000n);
    expect(normal?.summary).toContain("回补 ¥200.00");
    expect(normal?.offsetWarning).toBeNull();

    const included = buildCorrectionImpactPreview(
      makeExecution({ openingTreatment: "included" }),
      "800.00",
      "2026-11-01"
    );
    expect(included?.summary).toContain("不会变动「甲公司对公户」当前系统余额");

    const mixedOffset = buildCorrectionImpactPreview(
      makeExecution({
        outboundLoanOffset: {
          id: "off-1",
          code: "OFF-001",
          counterpartyKey: "person:张三",
          borrowerName: "张三",
          cashPaidCents: "60000",
          offsetAmountCents: "40000",
          isCrossParty: false,
          isZeroCashFullOffset: false
        }
      }),
      "800.00",
      "2026-11-01"
    );
    expect(mixedOffset?.tone).toBe("warning");
    expect(mixedOffset?.summary).toContain("补扣 ¥200.00");
    expect(mixedOffset?.offsetWarning).toContain("自动冲销该笔对外出借抵扣");
  });

  it("validates correction request and refund inputs strictly against effective caps and dates", () => {
    const exec = makeExecution({
      effectiveAmountCents: "80000",
      effectivePaidAt: "2026-11-05",
      refundedCents: "20000",
      refundableCents: "60000"
    });

    expect(
      validateCorrectionRequestInput({
        execution: exec,
        correctedAmountYuan: "800.00",
        correctedPaidAt: "2026-11-05",
        correctionReason: "无变化"
      })
    ).toEqual({
      ok: false,
      error: "更正后的金额和日期与当前有效实付完全相同，无需提交更正"
    });

    expect(
      validateCorrectionRequestInput({
        execution: exec,
        correctedAmountYuan: "150.00",
        correctedPaidAt: "2026-11-05",
        correctionReason: "低于已退"
      })
    ).toMatchObject({ ok: false });

    expect(
      validateCorrectionRequestInput({
        execution: exec,
        correctedAmountYuan: "750.00",
        correctedPaidAt: "2026-11-06",
        correctionReason: "核对银行回单调整"
      })
    ).toEqual({
      ok: true,
      correctedAmountCents: "75000",
      correctedPaidAt: "2026-11-06",
      correctionReason: "核对银行回单调整"
    });

    expect(
      validateRefundInput({
        execution: exec,
        amountYuan: "700.00",
        receivedAt: "2026-11-06",
        accountId: "11111111-1111-4111-8111-111111111111",
        reason: "超上限"
      })
    ).toMatchObject({ ok: false });

    expect(
      validateRefundInput({
        execution: exec,
        amountYuan: "100.00",
        receivedAt: "2026-11-04",
        accountId: "11111111-1111-4111-8111-111111111111",
        reason: "早于付款日"
      })
    ).toMatchObject({ ok: false });

    expect(
      validateRefundInput({
        execution: exec,
        amountYuan: "100.00",
        receivedAt: "2026-11-06",
        accountId: "11111111-1111-4111-8111-111111111111",
        reason: "尾款退回"
      })
    ).toEqual({
      ok: true,
      amountCents: "10000",
      receivedAt: "2026-11-06",
      accountId: "11111111-1111-4111-8111-111111111111",
      reason: "尾款退回"
    });
  });
});

describe("PaymentExecutionCorrectionRefundPanel & PaymentDetailPage wiring", () => {
  it("mounts PaymentExecutionCorrectionRefundPanel in PaymentDetailPage and supports deep-link highlight", () => {
    const detailPage = readFileSync(new URL("./PaymentDetailPage.vue", import.meta.url), "utf8");
    const panel = readFileSync(
      new URL("./components/PaymentExecutionCorrectionRefundPanel.vue", import.meta.url),
      "utf8"
    );
    expect(detailPage).toContain("<PaymentExecutionCorrectionRefundPanel");
    expect(detailPage).toContain("routeHighlightCorrectionId");
    expect(detailPage).toContain("handlePaymentFinancialMutated");
    expect(panel).toContain("<SensitiveActionDialog");
    expect(panel).toContain("requestPaymentCorrection");
    expect(panel).toContain("confirmPaymentCorrection");
    expect(panel).toContain("rejectPaymentCorrection");
    expect(panel).toContain("recordPaymentRefund");
  });
});
