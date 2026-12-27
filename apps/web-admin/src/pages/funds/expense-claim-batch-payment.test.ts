import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  fetchCapability: vi.fn(),
  uploadVoucher: vi.fn(),
  recordBatch: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string> }>({
  path: "/费用与报销/合并实付",
  query: { claimIds: "claim-1,claim-2" }
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => reactiveRoute,
    useRouter: () => ({ push: runtime.push, replace: runtime.replace })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-cashier", name: "出纳甲", globalRoleKeys: ["finance_staff"], roleKeys: ["finance_staff"] }
  })
}));

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({ markSubmitted: vi.fn(), resetSubmitted: vi.fn() })
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    fetchExpenseClaimActionCapability: (...args: unknown[]) => runtime.fetchCapability(...args),
    uploadExpenseClaimPaymentBatchVoucherFile: (...args: unknown[]) => runtime.uploadVoucher(...args),
    recordExpenseClaimPaymentBatch: (...args: unknown[]) => runtime.recordBatch(...args)
  };
});

import ExpenseClaimBatchPaymentPage from "./ExpenseClaimBatchPaymentPage.vue";

describe("Wave 4A Item 4: ExpenseClaimBatchPaymentPage preserves manual allocations in deficit mode & displays bank fee and total outflow in confirm dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("sessionStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn()
    });
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("submits exact manual sourceAllocations (never autoAllocateSources:true) when user edits/balances allocations, and computes bank fee + total outflow for password dialog", async () => {
    runtime.fetchCapability.mockResolvedValue({
      claimId: "claim-1",
      availableActions: ["record_expense_claim_payment"]
    });
    runtime.uploadVoucher.mockResolvedValue({ id: "voucher-file-1" });
    runtime.recordBatch.mockResolvedValue({
      id: "batch-1",
      code: "HBSF-001",
      totalAmountCents: "100000",
      claimCount: 2,
      voucherFileId: "voucher-file-1",
      scopeKey: "company:c1",
      actualPayerCompanyId: "c1",
      actualPayerName: "建工一公司",
      payeeIdentityKey: "person:张三",
      payeeDisplayName: "张三",
      paidAt: "2026-12-20",
      replayed: false,
      executions: []
    });

    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimBatchPaymentPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      preview: { value: Record<string, unknown> | null };
      fundingAccounts: { value: Array<Record<string, unknown>> };
      scopeKey: { value: string };
      paidAt: { value: string };
      paymentMethod: { value: string };
      bankFeeYuan: { value: string };
      confirmationPassword: { value: string };
      preparedVoucherFile: { value: File | null };
      expandedManualAllocation: { value: boolean };
      isManualSourceAllocationActive: { value: boolean };
      confirmBankFeeCents: { value: string };
      confirmTotalOutflowCents: { value: string };
      showConfirmBankFeeSummary: { value: boolean };
      updateClaimSourceAllocation: (claimId: string, sourceId: string, cents: string) => void;
      executeBatchPayment: () => Promise<void>;
    };

    vm.fundingAccounts.value = [
      {
        scopeKey: "company:c1",
        name: "建工一公司",
        kind: "company",
        companyEntityId: "c1",
        active: true,
        currentRegistrationId: "reg-c1-1",
        asOfDate: "2026-12-10",
        balanceYuan: "1500.0000",
        sources: [
          {
            id: "src-proj-1",
            sourceStatus: "known",
            sourceName: "项目1专款",
            projectStatus: "project",
            projectId: "proj-1",
            amountYuan: "800.0000"
          },
          {
            id: "src-daily",
            sourceStatus: "known",
            sourceName: "公司统筹池",
            projectStatus: "company_daily",
            projectId: null,
            amountYuan: "700.0000"
          }
        ]
      }
    ];
    vm.preview.value = {
      claimCount: 2,
      totalAmountCents: "100000",
      payeeCompatibility: {
        effectivePayeeName: "张三",
        payeeIdentityKey: "person:张三",
        matchedAccountName: "张三",
        matchedBankName: "工行",
        matchedBankAccount: "62220001",
        missingBankAccountCount: 0
      },
      claims: [
        {
          id: "claim-1",
          code: "BX-001",
          projectId: "proj-1",
          project: { id: "proj-1", code: "P1", name: "项目一" },
          originalDebtorCompanyId: "c1",
          remainingPayableCents: "60000",
          reason: "报销1",
          cashCostAllocationOptions: []
        },
        {
          id: "claim-2",
          code: "BX-002",
          projectId: null,
          project: null,
          originalDebtorCompanyId: "c1",
          remainingPayableCents: "40000",
          reason: "报销2",
          cashCostAllocationOptions: []
        }
      ]
    };
    vm.scopeKey.value = "company:c1";
    vm.paidAt.value = "2026-12-20";
    vm.paymentMethod.value = "银行转账";
    vm.bankFeeYuan.value = "15.50";
    vm.preparedVoucherFile.value = new File(["pdf"], "voucher.pdf", { type: "application/pdf" });
    await nextTick();

    // User manually redistributes claim-1 across src-proj-1 (300) + src-daily (300) and claim-2 from src-daily (400)
    // Even without explicitly clicking "展开手工微调" (simulating deficit-mode manual edit!)
    expect(vm.expandedManualAllocation.value).toBe(false);
    vm.updateClaimSourceAllocation("claim-1", "src-proj-1", "30000");
    vm.updateClaimSourceAllocation("claim-1", "src-daily", "30000");
    vm.updateClaimSourceAllocation("claim-2", "src-daily", "40000");
    await nextTick();

    expect(vm.isManualSourceAllocationActive.value).toBe(true);
    expect(vm.showConfirmBankFeeSummary.value).toBe(true);
    expect(vm.confirmBankFeeCents.value).toBe("1550");
    expect(vm.confirmTotalOutflowCents.value).toBe("101550");

    vm.confirmationPassword.value = "secret-pass";
    await vm.executeBatchPayment();

    expect(runtime.recordBatch).toHaveBeenCalledTimes(1);
    const submitted = runtime.recordBatch.mock.calls[0]![0] as {
      bankFeeCents?: string;
      registeredFunding: { autoAllocateSources?: boolean };
      items: Array<{
        expenseClaimId: string;
        autoAllocateSources?: boolean;
        sourceAllocations?: Array<{ sourceBatchId: string; amountCents: string }>;
      }>;
    };

    // Must preserve user's exact manual allocations and NEVER pass autoAllocateSources: true
    expect(submitted.registeredFunding.autoAllocateSources).toBeUndefined();
    expect(submitted.bankFeeCents).toBe("1550");
    expect(submitted.items[0]?.autoAllocateSources).toBeUndefined();
    expect(submitted.items[0]?.sourceAllocations).toEqual([
      { sourceBatchId: "src-daily", amountCents: "30000" },
      { sourceBatchId: "src-proj-1", amountCents: "30000" }
    ]);
    expect(submitted.items[1]?.sourceAllocations).toEqual([
      { sourceBatchId: "src-daily", amountCents: "40000" }
    ]);

    // Template renders both bank fee and total actual outflow inside password confirm dialog
    const sfc = readFileSync(new URL("./ExpenseClaimBatchPaymentPage.vue", import.meta.url), "utf8");
    expect(sfc).toContain("随单银行手续费");
    expect(sfc).toContain("实际总出账金额");
    expect(sfc).toContain("confirmTotalOutflowCents");

    scope.stop();
  });
});
