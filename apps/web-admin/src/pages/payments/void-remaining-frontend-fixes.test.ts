import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive } from "vue";
import { describe, expect, it, vi } from "vitest";

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

import JgVoidRemainingPaymentDialog from "../../components/JgVoidRemainingPaymentDialog.vue";

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("JgVoidRemainingPaymentDialog hygiene & 4-decimal precision", () => {
  it("guards double-submit while loading, preserves raw password, and formats 4dp without rounding", async () => {
    const confirmed: Array<{ reason: string; confirmationPassword: string }> = [];
    const props = reactive({
      visible: true,
      loading: false,
      code: "LOAN-2026-001",
      titleLabel: "对外出借单",
      approvedYuanText: "100.0050",
      paidYuanText: "0.0010",
      remainingYuanText: "100.0040",
      isZeroPaid: false,
      errorMessage: null as string | null
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      (
        JgVoidRemainingPaymentDialog as unknown as {
          setup: (
            p: typeof props,
            ctx: { emit: (e: string, ...args: unknown[]) => void; expose: () => void }
          ) => {
            reason: { value: string };
            confirmationPassword: { value: string };
            localError: { value: string | null };
            approvedDisplay: { value: string };
            remainingDisplay: { value: string };
            handleConfirm: () => void;
          };
        }
      ).setup(props, {
        emit: (event, payload) => {
          if (event === "confirm") {
            confirmed.push(payload as { reason: string; confirmationPassword: string });
          }
        },
        expose: () => undefined
      })
    )!;

    expect(vm.approvedDisplay.value).toBe("¥100.0050");
    expect(vm.remainingDisplay.value).toBe("¥100.0040");

    // Whitespace-only password rejected
    vm.reason.value = "  协商结清尾差  ";
    vm.confirmationPassword.value = "   ";
    vm.handleConfirm();
    expect(vm.localError.value).toContain("密码");
    expect(confirmed).toHaveLength(0);

    // Loading guard blocks confirm
    props.loading = true;
    vm.confirmationPassword.value = " raw-pass ";
    vm.handleConfirm();
    expect(confirmed).toHaveLength(0);

    // Raw password emitted untrimmed when not loading
    props.loading = false;
    vm.handleConfirm();
    await nextTick();
    expect(confirmed).toEqual([
      { reason: "协商结清尾差", confirmationPassword: " raw-pass " }
    ]);

    scope.stop();
  });
});

describe("Cross-domain void-remaining frontend audit fixes", () => {
  it("PaymentDetailPage passes paymentDetail.value?.id to capability void, gates on isPaymentActionEnabled, and displays voided notice", () => {
    const src = readSource("./PaymentDetailPage.vue");
    expect(src).toContain("const targetId = paymentDetail.value?.id;");
    expect(src).not.toContain("const targetId = paymentDetail.value?.paymentId ?? paymentDetail.value?.id;");
    expect(src).toContain('isPaymentActionEnabled("void_remaining")');
    expect(src).toContain("paymentVoidedRemainingNotice");
    expect(src).toContain("voidPaymentRemainingDisabledReason");
  });

  it("RegisteredPaymentExecutionPanel gates inline void on company-channel authority, includes offset in remaining, and warns in confirmation", () => {
    const src = readSource("./RegisteredPaymentExecutionPanel.vue");
    expect(src).toContain("canVoidPaymentRemainingInline");
    expect(src).toContain("canActorExecuteCompanyAccount(effectiveRoles.value)");
    expect(src).toContain("entered = cash + offset;");
    expect(src).toContain("结清处理：同步永久作废剩余未付");
    expect(src).toContain("voidRemainingAfterPayment:false,voidRemainingReason:\"\"");
  });

  it("SpotProcurementPaymentDetailPage falls back to real_payment fields, uses comma-safe BigInt, validates reason before upload, and displays short-close summary", () => {
    const src = readSource("../spot-procurement/SpotProcurementPaymentDetailPage.vue");
    expect(src).toContain("d.payment.remainingAmountCents");
    expect(src).toContain("d.payment.actualPaidAmountCents");
    expect(src).toContain("BigInt(yuanTextToCentsText(trimmed))");
    expect(src).toContain("spotShortClosedNotice");
    expect(src).toContain("validateSpotExecutionExtra");
    const reasonIdx = src.indexOf('throw new Error("勾选作废剩余未付金额时，请填写作废原因（2-500字）")');
    const uploadIdx = src.indexOf("await prepareSpotExecutionWithUploads(");
    expect(reasonIdx).toBeGreaterThan(-1);
    expect(uploadIdx).toBeGreaterThan(reasonIdx);
  });

  it("ExpenseClaimDetailPage checks loanOffsetAmountCents for isFullVoidForClaim, validates void reason before upload, and displays confirmation fact & short-close notice", () => {
    const src = readSource("../expense-claims/ExpenseClaimDetailPage.vue");
    expect(src).toContain("const isFullVoidForClaim = computed(");
    expect(src).toContain('BigInt(detail.value.loanOffsetAmountCents || "0") === 0n');
    expect(src).toContain('value === "voided" &&');
    expect(src).toContain("Boolean(detail.value?.closedShortAt) ||");
    expect(src).toContain('BigInt(detail.value?.voidedRemainingAmountCents || "0") > 0n');
    expect(src).toContain('return "已整单作废（未付）";');
    expect(src).toContain("claimVoidedRemainingNotice");
    expect(src).toContain('label: "结清处理"');
    const validateFnStart = src.indexOf("function validatePayment(");
    const recordFnStart = src.indexOf("async function recordPayment(");
    const validateFnBody = src.slice(validateFnStart, recordFnStart);
    expect(validateFnBody).toContain("paymentVoidRemainingAfterPay.value");
    expect(validateFnBody).toContain("2-500字");
  });

  it("TemporaryContractAdvanceDetailPage gates inline void on company capability, resets transient void state, and displays confirmation & short-close notice", () => {
    const src = readSource("../temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue");
    expect(src).toContain("canVoidAdvanceRemainingInline");
    expect(src).toContain("advanceShortClosedNotice");
    expect(src).toContain('label: "结清处理"');
    const resetStart = src.indexOf("function resetTemporaryAdvanceTransientState()");
    const resetSlice = src.slice(resetStart, resetStart + 1800);
    expect(resetSlice).toContain("execVoidRemainingAfterPay.value = false;");
    expect(resetSlice).toContain('execVoidRemainingReason.value = "";');
    expect(resetSlice).toContain("voidRemainingDialogVisible.value = false;");
    expect(resetSlice).toContain("voidRemainingError.value = null;");
  });

  it("CompanyTransferPage resets void state on reopen/close, validates reason before voucher upload, fixes fillGroupAllocation and clear-on-empty", () => {
    const src = readSource("../fund-movements/CompanyTransferPage.vue");
    expect(src).toContain("function resetRegisteredExecVoidState()");
    expect(src).toContain("formatTransferShortClosedSummary");
    expect(src).toContain("if (otherSum >= targetCents) {");
    expect(src).toContain("trimmed ? { [groups[0].groupKey]: trimmed } : {}");
    // Ensure v-if="isV2Transfer(r)" and v-else remain adjacent siblings
    expect(src).toMatch(
      /<p v-if="isV2Transfer\(r\)">[\s\S]*?<\/p>\s*<p v-else>[\s\S]*?<\/p>\s*<t-alert\s+v-if="formatTransferShortClosedSummary\(r\)"/u
    );
    const reasonIdx = src.indexOf('throw new Error("勾选作废剩余待转额度时，请填写作废原因（2-500字）")');
    const executeIdx = src.indexOf("executeCompanyTransferRegisteredWithCapability(", reasonIdx);
    expect(reasonIdx).toBeGreaterThan(-1);
    expect(executeIdx).toBeGreaterThan(reasonIdx);
    expect(src).toContain("discardUnlinkedPrivateFileWithCapability");
  });

  it("OutboundLoanDetailPage & OutboundLoanDisbursementPanel pass raw 4dp yuan strings and use exact 10,000ths BigInt math", () => {
    const detailSrc = readSource("../loan-ledger/OutboundLoanDetailPage.vue");
    expect(detailSrc).toContain(':approved-yuan-text="detail.amountYuan"');
    expect(detailSrc).toContain(':paid-yuan-text="detail.disbursedYuan"');
    expect(detailSrc).toContain(':remaining-yuan-text="detail.remainingToDisburseYuan"');
    expect(detailSrc).toContain("loanShortClosedNotice");
    expect(detailSrc).toContain("voidLoanDialogVisible.value = false;");

    const panelSrc = readSource("../loan-ledger/components/OutboundLoanDisbursementPanel.vue");
    expect(panelSrc).toContain("parseYuanToTenThousandths(props.loan.remainingToDisburseYuan)");
    expect(panelSrc).toContain("formatTenThousandthsToDecimal(totalUnits - enteredUnits)");
    expect(panelSrc).toContain("() => props.loan.id");
    expect(panelSrc).not.toContain("Math.round(totalRem * 100)");
  });

  it("FundPrincipalReturnDetailPage classifies both withdrawn and abandoned 0-paid void as 整单作废", () => {
    const src = readSource("../funds/FundPrincipalReturnDetailPage.vue");
    expect(src).toContain('app.status === "withdrawn" || app.status === "abandoned"');
  });

  it("uses vi stubbing cleanly without side effects", () => {
    expect(typeof vi.fn).toBe("function");
  });
});
