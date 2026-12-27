import { effectScope, nextTick, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import { useAuthStore } from "../../../auth/auth.store";

vi.mock("vue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

const mocks = vi.hoisted(() => ({
  fetchConstructionEnterprisePaid: vi.fn(),
  fetchConstructionPaymentCorrectionCapability: vi.fn(),
  fetchProjectUpstreamFundFacts: vi.fn(),
  fetchProjectUpstreamFundReferenceOptions: vi.fn(),
  requestConstructionPaymentCorrection: vi.fn(),
  confirmConstructionPaymentCorrection: vi.fn(),
  fetchProjectConstructionEnterpriseDeductions: vi.fn(),
  fetchProjectConstructionEnterpriseDeductionCapability: vi.fn(),
  recordProjectConstructionEnterpriseDeduction: vi.fn(),
  uploadProjectUpstreamFundPrivateFile: vi.fn(),
  confirmProjectUpstreamFundFact: vi.fn(),
  fetchUpwardRemittanceCompanyContext: vi.fn()
}));

vi.mock("../../../api/core-flow-read.api", () => ({
  confirmConstructionPaymentCorrection: (...args: unknown[]) =>
    mocks.confirmConstructionPaymentCorrection(...args),
  confirmProjectUpstreamFundFact: (...args: unknown[]) =>
    mocks.confirmProjectUpstreamFundFact(...args),
  fetchConstructionEnterprisePaid: (...args: unknown[]) =>
    mocks.fetchConstructionEnterprisePaid(...args),
  fetchConstructionPaymentCorrectionCapability: (...args: unknown[]) =>
    mocks.fetchConstructionPaymentCorrectionCapability(...args),
  fetchProjectConstructionEnterpriseDeductionCapability: (...args: unknown[]) =>
    mocks.fetchProjectConstructionEnterpriseDeductionCapability(...args),
  fetchProjectConstructionEnterpriseDeductions: (...args: unknown[]) =>
    mocks.fetchProjectConstructionEnterpriseDeductions(...args),
  fetchProjectUpstreamFundFacts: (...args: unknown[]) =>
    mocks.fetchProjectUpstreamFundFacts(...args),
  fetchProjectUpstreamFundReferenceOptions: (...args: unknown[]) =>
    mocks.fetchProjectUpstreamFundReferenceOptions(...args),
  recordProjectConstructionEnterpriseDeduction: (...args: unknown[]) =>
    mocks.recordProjectConstructionEnterpriseDeduction(...args),
  requestConstructionPaymentCorrection: (...args: unknown[]) =>
    mocks.requestConstructionPaymentCorrection(...args),
  uploadProjectUpstreamFundPrivateFile: (...args: unknown[]) =>
    mocks.uploadProjectUpstreamFundPrivateFile(...args)
}));

vi.mock("../../../api/fund-account.api", () => ({
  fetchUpwardRemittanceCompanyContext: (...args: unknown[]) =>
    mocks.fetchUpwardRemittanceCompanyContext(...args)
}));

vi.mock("../../../composables/useCompactViewport", () => ({
  useCompactViewport: () => ({ value: false })
}));

import ConstructionEnterprisePaidDrawer from "./ConstructionEnterprisePaidDrawer.vue";
import ConstructionEnterpriseDeductionDrawer from "./ConstructionEnterpriseDeductionDrawer.vue";

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("ConstructionEnterprisePaidDrawer & ConstructionEnterpriseDeductionDrawer regressions (Wave 4B Item 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const registry = createStoreRegistry();
    setActiveStoreRegistry(registry);
    const auth = useAuthStore();
    auth.user = {
      id: "fd-1",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    } as never;
  });

  it("ConstructionEnterprisePaidDrawer exposes confirm-correction entry for pending cross-role corrections and confirms cleanly", async () => {
    const pendingEntry = {
      id: "pay-orig-1",
      entryKind: "original" as const,
      sourceType: "project_affiliate_payment_fact" as const,
      kind: "downstream_payment" as const,
      counterpartyName: "供应商甲",
      occurredAt: "2026-12-01T00:00:00.000Z",
      amountCents: "100000",
      direction: "increase" as const,
      settlementLedgerId: null,
      paymentKind: "direct",
      overpaidCents: "0",
      correctable: false,
      hasConfirmedReversal: false,
      pendingCorrection: {
        originalFactId: "pay-orig-1",
        reversalFactId: "pay-rev-1",
        replacementFactId: "pay-corr-1",
        amountCents: "90000",
        occurredAt: "2026-12-02T00:00:00.000Z",
        counterpartyName: "供应商乙",
        recordedByUserId: "comp-dir-1"
      }
    };
    mocks.fetchConstructionEnterprisePaid.mockResolvedValue({
      projectId: "proj-1",
      items: [pendingEntry],
      summary: {
        paidCents: "100000",
        downstreamCents: "100000",
        remittanceCents: "0",
        overpaidCents: "0"
      },
      nextCursor: null
    });
    mocks.fetchConstructionPaymentCorrectionCapability.mockResolvedValue({
      projectId: "proj-1",
      availableActions: [
        "request_construction_payment_correction",
        "confirm_construction_payment_correction"
      ]
    });
    mocks.confirmConstructionPaymentCorrection.mockResolvedValue({ status: "confirmed" });

    const scope = effectScope();
    const vm = scope.run(() =>
      (ConstructionEnterprisePaidDrawer as unknown as {
        setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup(
        { modelValue: true, projectId: "proj-1", canConfirm: true },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      canRequestCorrection: (entry: typeof pendingEntry) => boolean;
      canConfirmPendingCorrection: (entry: typeof pendingEntry) => boolean;
      openConfirmPendingCorrection: (entry: typeof pendingEntry) => void;
      submitCorrectionConfirmation: () => Promise<void>;
      correctionStage: Ref<"request" | "confirm">;
      correctionVisible: Ref<boolean>;
      correctionForm: {
        amountYuan: string;
        counterpartyName: string;
        confirmationPassword: string;
      };
    };
    await flush();

    expect(vm.canRequestCorrection(pendingEntry)).toBe(false);
    expect(vm.canConfirmPendingCorrection(pendingEntry)).toBe(true);

    vm.openConfirmPendingCorrection(pendingEntry);
    expect(vm.correctionVisible.value).toBe(true);
    expect(vm.correctionStage.value).toBe("confirm");
    expect(vm.correctionForm.amountYuan).toBe("900.00");
    expect(vm.correctionForm.counterpartyName).toBe("供应商乙");

    vm.correctionForm.confirmationPassword = "secret";
    await vm.submitCorrectionConfirmation();
    expect(mocks.confirmConstructionPaymentCorrection).toHaveBeenCalledWith(
      "proj-1",
      "downstream_payment",
      "pay-orig-1",
      expect.objectContaining({ confirmationPassword: "secret" })
    );
    scope.stop();
  });

  it("ConstructionEnterpriseDeductionDrawer exposes confirm-correction for pending deductions and clears attachment state after submit", async () => {
    const pendingCorrRow = {
      id: "ded-corr-1",
      projectId: "proj-1",
      feeName: "管理费（更正）",
      occurredAt: "2026-12-03T00:00:00.000Z",
      amountCents: "15000",
      direction: "increase" as const,
      entryKind: "correction" as const,
      adjustsFactId: "ded-orig-1",
      status: "pending_confirm" as const,
      basisType: "written" as const,
      evidenceFileId: null,
      deductionCategory: "other" as const,
      counterpartyName: "挂靠施工企业",
      confirmedAt: null,
      createdAt: "2026-12-03T00:00:00.000Z",
      signedAmountCents: "15000",
      hasReversal: false,
      correctable: false,
      pendingCorrection: {
        originalFactId: "ded-orig-1",
        reversalFactId: "ded-rev-1",
        replacementFactId: "ded-corr-1",
        feeName: "管理费（更正）",
        amountCents: "15000",
        occurredAt: "2026-12-03T00:00:00.000Z",
        recordedByUserId: "comp-dir-1"
      }
    };
    mocks.fetchProjectConstructionEnterpriseDeductions.mockResolvedValue({
      projectId: "proj-1",
      items: [pendingCorrRow],
      summary: { deductedCents: "10000", pendingCents: "15000" },
      nextCursor: null
    });
    mocks.fetchProjectConstructionEnterpriseDeductionCapability.mockResolvedValue({
      projectId: "proj-1",
      availableActions: ["record_construction_enterprise_deduction"]
    });
    mocks.fetchConstructionPaymentCorrectionCapability.mockResolvedValue({
      projectId: "proj-1",
      availableActions: [
        "request_construction_payment_correction",
        "confirm_construction_payment_correction"
      ]
    });
    mocks.uploadProjectUpstreamFundPrivateFile.mockResolvedValue({ id: "file-ded-1" });
    mocks.recordProjectConstructionEnterpriseDeduction.mockResolvedValue({ id: "ded-new-1" });
    mocks.confirmConstructionPaymentCorrection.mockResolvedValue({ status: "confirmed" });

    const scope = effectScope();
    const vm = scope.run(() =>
      (ConstructionEnterpriseDeductionDrawer as unknown as {
        setup: (props: Record<string, unknown>, ctx: Record<string, unknown>) => Record<string, unknown>;
      }).setup(
        { modelValue: false, projectId: "proj-1", canConfirmWritten: true, canConfirmOral: true },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      load: (reset?: boolean) => Promise<void>;
      canConfirmPendingCorrection: (row: typeof pendingCorrRow) => boolean;
      openConfirmPendingCorrection: (row: typeof pendingCorrRow) => void;
      submitCorrectionConfirmation: () => Promise<void>;
      correctionStage: Ref<"request" | "confirm">;
      correctionForm: { confirmationPassword: string; feeName: string; amountYuan: string };
      registration: { feeName: string; amountYuan: string; occurredAt: string; evidenceFile: File | null };
      registrationEvidenceFiles: Ref<Array<{ name: string; raw?: File }>>;
      registrationScopeNonce: Ref<string>;
      onRegistrationEvidenceFilesChange: (files: Array<{ name: string; raw?: File }>) => void;
      submitRegistration: () => Promise<void>;
    };
    await vm.load(true);
    await flush();

    // 1) Cross-role pending deduction correction can be confirmed directly by finance_director
    expect(vm.canConfirmPendingCorrection(pendingCorrRow)).toBe(true);
    vm.openConfirmPendingCorrection(pendingCorrRow);
    expect(vm.correctionStage.value).toBe("confirm");
    expect(vm.correctionForm.feeName).toBe("管理费（更正）");
    vm.correctionForm.confirmationPassword = "secret";
    await vm.submitCorrectionConfirmation();
    expect(mocks.confirmConstructionPaymentCorrection).toHaveBeenCalledWith(
      "proj-1",
      "affiliate_deduction",
      "ded-orig-1",
      expect.objectContaining({ confirmationPassword: "secret" })
    );

    // 2) Submitting a deduction resets staged evidence files AND rotates picker scope nonce
    const initialNonce = vm.registrationScopeNonce.value;
    const dummyFile = new File(["pdf"], "deduction-1.pdf", { type: "application/pdf" });
    vm.registration.feeName = "税金";
    vm.registration.amountYuan = "120.00";
    vm.registration.occurredAt = "2026-12-05";
    vm.onRegistrationEvidenceFilesChange([{ name: "deduction-1.pdf", raw: dummyFile }]);
    expect(vm.registrationEvidenceFiles.value).toHaveLength(1);
    expect(vm.registration.evidenceFile).toBe(dummyFile);

    await vm.submitRegistration();
    expect(vm.registrationEvidenceFiles.value).toEqual([]);
    expect(vm.registration.evidenceFile).toBeNull();
    expect(vm.registrationScopeNonce.value).not.toBe(initialNonce);
    scope.stop();
  });
});
