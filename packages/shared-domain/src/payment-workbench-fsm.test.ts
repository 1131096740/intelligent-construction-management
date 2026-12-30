import { describe, expect, it } from "vitest";
import {
  classifyContractPaymentForFundsWorkbench,
  classifyPaymentRequestForWorkbench,
  classifyPendingConfirmPaymentForWorkbench,
  formatPaymentCentsDisplay,
  matchesPaymentWorkbenchStageFilter,
  paymentWorkbenchStatusLabel
} from "./payment-workbench-fsm";

describe("payment-workbench-fsm (方案 B 第 2 期单一状态机真相源)", () => {
  it("0 实付整单作废（#1009）归入 ended 并输出整单作废文案", () => {
    const res = classifyPaymentRequestForWorkbench({
      status: "approved_pending_payment",
      requestedAmountCents: 500_000_00n,
      approvedAmountCents: 500_000_00n,
      paidAmountCents: 0n,
      remainingWithdrawnCents: 500_000_00n,
      remainingVoidedAt: new Date("2026-12-29T08:00:00.000Z")
    });
    expect(res).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      closureKind: "full_unpaid_void",
      effectiveStatus: "voided_full_unpaid",
      statusLabel: "已整单作废（未付）",
      remainingAmountCents: 0n,
      voidedRemainingAmountCents: 500_000_00n,
      isRemainingVoided: true,
      paymentProgressSummary: "0 实付 · 整单作废 ¥500,000.00"
    });
  });

  it("部分实付短结结案（#1009 批100万付40万作废60万）归入 ended 并明示实付 X / 余款 Y 作废", () => {
    const res = classifyPaymentRequestForWorkbench({
      status: "partially_paid",
      requestedAmountCents: 1_000_000_00n,
      approvedAmountCents: 1_000_000_00n,
      paidAmountCents: 400_000_00n,
      remainingWithdrawnCents: 600_000_00n,
      remainingVoidedAt: new Date("2026-12-29T08:00:00.000Z")
    });
    expect(res).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      closureKind: "short_closed_void",
      effectiveStatus: "short_closed_void",
      statusLabel: "已按实结清（余款已作废）",
      netPaidAmountCents: 400_000_00n,
      remainingAmountCents: 0n,
      voidedRemainingAmountCents: 600_000_00n,
      isRemainingVoided: true,
      paymentProgressSummary: "已实付 ¥400,000.00 · 余款 ¥600,000.00 作废"
    });
  });

  it("旧余款撤回（无 remainingVoidedAt）区分作废与撤回文案", () => {
    const res = classifyPaymentRequestForWorkbench({
      status: "partially_paid",
      requestedAmountCents: 100_000n,
      approvedAmountCents: 100_000n,
      paidAmountCents: 40_000n,
      remainingWithdrawnCents: 60_000n,
      remainingVoidedAt: null
    });
    expect(res).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      closureKind: "short_closed_withdrawn",
      effectiveStatus: "short_closed_withdrawn",
      statusLabel: "已按实结清（余款已撤回）",
      isRemainingVoided: false,
      paymentProgressSummary: "已实付 ¥400.00 · 余款 ¥600.00 撤回"
    });
  });

  it("全额付清（P1 1A）彻底退出工作台落台账；付清后退款且未短结则自动重回待续付", () => {
    const paidFull = classifyPaymentRequestForWorkbench({
      status: "paid",
      requestedAmountCents: 1_000_000_00n,
      approvedAmountCents: 800_000_00n,
      paidAmountCents: 800_000_00n,
      remainingWithdrawnCents: null
    });
    expect(paidFull).toMatchObject({
      includeInWorkbench: false,
      bucket: null,
      stage: null,
      closureKind: "paid_full",
      remainingAmountCents: 0n
    });

    const reopenedPartial = classifyPaymentRequestForWorkbench({
      status: "paid",
      requestedAmountCents: 1_000_000_00n,
      approvedAmountCents: 800_000_00n,
      paidAmountCents: 500_000_00n,
      remainingWithdrawnCents: null
    });
    expect(reopenedPartial).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "partially_paid",
      remainingAmountCents: 300_000_00n,
      paymentProgressSummary: "已付 ¥500,000.00 · 待付 ¥300,000.00"
    });

    const reopenedFullRefund = classifyPaymentRequestForWorkbench({
      status: "partially_paid",
      requestedAmountCents: 800_000_00n,
      approvedAmountCents: 800_000_00n,
      paidAmountCents: 0n,
      remainingWithdrawnCents: null
    });
    expect(reopenedFullRefund).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "approved_pending_payment",
      remainingAmountCents: 800_000_00n
    });
  });

  it("已批待付、部分付款、结算调减暂停中与审批中均保留在 in_progress", () => {
    expect(
      classifyPaymentRequestForWorkbench({
        status: "in_approval",
        requestedAmountCents: 200_000n,
        paidAmountCents: 0n
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "in_approval",
      statusLabel: "审批中"
    });

    expect(
      classifyPaymentRequestForWorkbench({
        status: "approved_pending_payment",
        requestedAmountCents: 1_000_000_00n,
        approvedAmountCents: 1_000_000_00n,
        paidAmountCents: 0n
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "approved_pending_payment",
      paymentProgressSummary: "待付 ¥1,000,000.00"
    });

    expect(
      classifyPaymentRequestForWorkbench({
        status: "partially_paid",
        requestedAmountCents: 1_000_000_00n,
        approvedAmountCents: 1_000_000_00n,
        paidAmountCents: 400_000_00n,
        isCapacitySuspended: true
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "paused",
      effectiveStatus: "capacity_suspended",
      statusLabel: "结算调减暂停中"
    });
  });

  it("区分退回/撤回草稿（returned_for_revision）与普通未送审草稿（my_drafts），补齐 B15 状态标签", () => {
    expect(
      classifyPaymentRequestForWorkbench({
        status: "draft",
        requestedAmountCents: 50_000n,
        paidAmountCents: 0n,
        hasReturnedApprovalFacts: false
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });

    expect(
      classifyPaymentRequestForWorkbench({
        status: "draft",
        requestedAmountCents: 50_000n,
        paidAmountCents: 0n,
        hasReturnedApprovalFacts: true,
        latestApprovalStatus: "withdrawn"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "withdrawn_for_revision",
      statusLabel: "撤回待修改"
    });

    expect(paymentWorkbenchStatusLabel("in_approval")).toBe("审批中");
    expect(paymentWorkbenchStatusLabel("withdrawn")).toBe("已撤回");
    expect(paymentWorkbenchStatusLabel("voided")).toBe("已作废");
  });

  it("待确认补录/更正与阶段过滤（含 paused 映射）及资金工作台短结判定一致", () => {
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "pending_confirm" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm"
    });
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "confirmed" })).toMatchObject({
      includeInWorkbench: false,
      bucket: null
    });
    // Wave 3 statuses on ContractProxyExecution & PaymentExecutionCorrection
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "draft" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "returned" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned"
    });
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "rejected" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended"
    });
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "abandoned" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended"
    });
    expect(classifyPendingConfirmPaymentForWorkbench({ status: "cancelled" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      statusLabel: "已取消"
    });

    // Zero-approved payment request must not deadlock in in_progress
    expect(
      classifyPaymentRequestForWorkbench({
        status: "approved_pending_payment",
        requestedAmountCents: 10_000n,
        approvedAmountCents: 0n,
        paidAmountCents: 0n
      })
    ).toMatchObject({
      includeInWorkbench: false,
      bucket: null,
      closureKind: "paid_full",
      remainingAmountCents: 0n
    });

    expect(matchesPaymentWorkbenchStageFilter("paused", "in_progress", "partially_paid", 40_000n)).toBe(true);
    expect(matchesPaymentWorkbenchStageFilter("paused", "in_progress", "approved_pending_payment", 0n)).toBe(true);
    expect(matchesPaymentWorkbenchStageFilter("paused", "in_progress", "approved_pending_payment", 40_000n)).toBe(false);

    expect(
      classifyContractPaymentForFundsWorkbench({
        status: "partially_paid",
        paidAmountCents: 40_000n,
        remainingWithdrawnCents: 60_000n,
        remainingVoidedAt: new Date("2026-12-29T00:00:00.000Z")
      })
    ).toEqual({
      isShortClosed: true,
      isFullUnpaidVoid: false,
      isVoidedRemainder: true,
      statusLabel: "已作废未付余款"
    });

    expect(
      classifyContractPaymentForFundsWorkbench({
        status: "approved_pending_payment",
        paidAmountCents: 0n,
        remainingWithdrawnCents: 50_000n,
        remainingVoidedAt: new Date("2026-12-29T00:00:00.000Z")
      })
    ).toEqual({
      isShortClosed: false,
      isFullUnpaidVoid: true,
      isVoidedRemainder: true,
      statusLabel: "已整单作废"
    });

    expect(formatPaymentCentsDisplay(-123456n)).toBe("-¥1,234.56");
  });
});
