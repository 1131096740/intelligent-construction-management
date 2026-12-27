import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  fetchCapability: vi.fn(),
  fetchCorrections: vi.fn(),
  withdrawCorrection: vi.fn(),
  updateDraft: vi.fn(),
  resubmitCorrection: vi.fn(),
  abandonCorrection: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("../../api/payment-financial.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/payment-financial.api")>();
  return {
    ...original,
    fetchPaymentRefundCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    fetchPaymentCorrections: (...args: unknown[]) => runtime.fetchCorrections(...args),
    withdrawPaymentCorrection: (...args: unknown[]) => runtime.withdrawCorrection(...args),
    updatePaymentCorrectionDraft: (...args: unknown[]) => runtime.updateDraft(...args),
    resubmitPaymentCorrection: (...args: unknown[]) => runtime.resubmitCorrection(...args),
    abandonPaymentCorrection: (...args: unknown[]) => runtime.abandonCorrection(...args)
  };
});

import PaymentExecutionCorrectionRefundPanel from "./components/PaymentExecutionCorrectionRefundPanel.vue";

describe("Wave 4A Item 6A: PaymentExecutionCorrectionRefundPanel uses correction-level capability flags (not capability.canCorrect)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("allows withdrawing pending correction, editing/resubmitting/abandoning draft correction even when capability.canCorrect is false", async () => {
    const execution = {
      executionId: "exec-1",
      batchLabel: "FK-001 · 第1笔",
      paidAt: "2026-12-10",
      amountCents: "100000",
      effectivePaidAt: "2026-12-10",
      effectiveAmountCents: "100000",
      isCorrected: false,
      executedByUserId: "u-cashier",
      executedByName: "出纳甲",
      fundingAccountId: "acc-1",
      fundingAccountName: "甲公司对公户",
      fundingAccountKind: "company",
      openingTreatment: "not_included",
      refundedCents: "0",
      refundableCents: "100000",
      hasPendingCorrection: true,
      pendingCorrectionId: "corr-1",
      canCorrectExecution: false,
      correctBlockedReason: "该笔实付已有待财务主管复核的更正申请",
      canCorrectAmount: true,
      correctAmountBlockedReason: null,
      crossBalanceCorrectionBlocked: false,
      crossBalanceCorrectionReason: null,
      pendingFundBalanceReviewBlocked: false,
      canRefundExecution: false,
      refundBlockedReason: null,
      outboundLoanOffset: null,
      attachedBankFee: null
    };

    const pendingCorrection = {
      correctionId: "corr-1",
      paymentId: "pay-1",
      code: "FK-001",
      executionId: "exec-1",
      status: "pending_confirm",
      originalAmountCents: "100000",
      originalPaidAt: "2026-12-10",
      correctedAmountCents: "90000",
      correctedPaidAt: "2026-12-10",
      amountDeltaCents: "-10000",
      correctionReason: "金额录错",
      requestedByName: "出纳甲",
      canConfirm: false,
      canReject: false,
      canWithdraw: true,
      canEditDraft: false,
      canResubmit: false,
      canAbandon: false,
      createdAt: "2026-12-15T00:00:00.000Z"
    };

    const draftCorrection = {
      ...pendingCorrection,
      status: "draft",
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canAbandon: true
    };

    // capability.canCorrect is FALSE because the single execution already has a pending correction!
    runtime.fetchCapability.mockResolvedValue({
      paymentId: "pay-1",
      code: "FK-001",
      status: "paid",
      approvedAmountCents: "100000",
      paidAmountCents: "100000",
      refundedCents: "0",
      netPaidCents: "100000",
      canRefund: false,
      canCorrect: false,
      canConfirmCorrection: false,
      canRejectCorrection: false,
      executions: [execution],
      refundAccounts: [],
      refunds: [],
      roles: ["finance_staff"]
    });
    runtime.fetchCorrections.mockResolvedValue({ items: [pendingCorrection] });
    runtime.withdrawCorrection.mockResolvedValue(draftCorrection);
    runtime.updateDraft.mockResolvedValue(draftCorrection);
    runtime.resubmitCorrection.mockResolvedValue(pendingCorrection);
    runtime.abandonCorrection.mockResolvedValue({ ...draftCorrection, status: "abandoned" });

    const scope = effectScope();
    const vm = scope.run(() =>
      PaymentExecutionCorrectionRefundPanel.setup!(
        {
          paymentId: "pay-1",
          paymentCode: "FK-001",
          highlightCorrectionId: undefined,
          refreshKey: undefined,
          onMutated: undefined,
          onCorrectionReviewed: undefined
        },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      openWithdrawDialog: (item: Record<string, unknown>) => void;
      submitWithdrawCorrection: (reason: string) => Promise<void>;
      withdrawError: { value: string };
      openDraftEditDialog: (item: Record<string, unknown>) => void;
      saveDraftCorrectionOnly: () => Promise<void>;
      resubmitDraftCorrection: () => Promise<void>;
      openAbandonDialog: (item: Record<string, unknown>) => void;
      submitAbandonCorrection: () => Promise<void>;
      requestError: { value: string };
      abandonError: { value: string };
    };

    // Wait for initial loadData
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    // 1. Withdraw pending correction succeeds even though capability.canCorrect === false
    vm.openWithdrawDialog(pendingCorrection);
    await vm.submitWithdrawCorrection("重新核对金额");
    expect(vm.withdrawError.value).toBe("");
    expect(runtime.withdrawCorrection).toHaveBeenCalledWith("corr-1", { reason: "重新核对金额" });

    // 2. Draft edit / resubmit / abandon also use correction-level flags
    runtime.fetchCorrections.mockResolvedValue({ items: [draftCorrection] });
    vm.openDraftEditDialog(draftCorrection);
    await vm.saveDraftCorrectionOnly();
    expect(vm.requestError.value).toBe("");
    expect(runtime.updateDraft).toHaveBeenCalledTimes(1);

    vm.openDraftEditDialog(draftCorrection);
    await vm.resubmitDraftCorrection();
    expect(vm.requestError.value).toBe("");
    expect(runtime.resubmitCorrection).toHaveBeenCalledTimes(1);

    vm.openAbandonDialog(draftCorrection);
    await vm.submitAbandonCorrection();
    expect(vm.abandonError.value).toBe("");
    expect(runtime.abandonCorrection).toHaveBeenCalledTimes(1);

    scope.stop();
  });
});
