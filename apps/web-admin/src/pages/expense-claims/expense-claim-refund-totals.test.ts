import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn()
}));

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/费用与报销工作台",
  query: {},
  params: {}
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
    user: { id: "finance-1", name: "财务主管", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

import ExpenseClaimWorkbenchPage from "./ExpenseClaimWorkbenchPage.vue";
import { computeExpenseClaimFundsSummary } from "./expense-claim-money";

describe("ExpenseClaimWorkbenchPage 退款后已付/待付与本页合计口径", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("window", { history: { state: {} } });
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("退款后从已付扣减退款并加回待付，同时正确更新本页合计", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: Array<Record<string, unknown>> };
      settledAmount: (row: Record<string, unknown>) => string;
      outstandingAmount: (row: Record<string, unknown>) => string;
      expensePageFootData: { value: Array<Record<string, unknown>> };
    };

    const refundedClaim = {
      id: "claim-ref-1",
      code: "BX-REF-001",
      claimType: "reimbursement",
      claimTypeLabel: "员工报销",
      categoryLabel: "差旅费",
      status: "partially_paid",
      statusLabel: "部分公司付款",
      latestRejection: null,
      currentNodeName: "出纳付款",
      pendingApproverNames: "出纳",
      returnReason: "—",
      projectId: "proj-1",
      projectName: "测试项目",
      companyName: "甲公司",
      applicantUserId: "emp-1",
      applicantName: "张三",
      handledByName: "张三",
      reason: "出差报销",
      payeeName: "张三",
      requestedAmountCents: "100000",
      requestedAmountYuan: "1000.00",
      loanOffsetAmountCents: "10000",
      companyPayableAmountCents: "90000",
      fundedAmountCents: "90000",
      refundedAmountCents: "20000",
      createdAt: "2026-12-01T00:00:00.000Z",
      submittedAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z"
    };

    setupResult.rows.value = [refundedClaim];

    // settled = loanOffset(100) + (funded(900) - refunded(200)) = 800.00
    expect(setupResult.settledAmount(refundedClaim)).toBe("¥800.00");
    // outstanding = companyPayable(900) - (funded(900) - refunded(200)) = 200.00
    expect(setupResult.outstandingAmount(refundedClaim)).toBe("¥200.00");

    expect(setupResult.expensePageFootData.value[0]).toMatchObject({
      requestedAmount: "¥1,000.00",
      settledAmount: "¥800.00",
      outstandingAmount: "¥200.00"
    });
    scope.stop();
  });

  it("computeExpenseClaimFundsSummary 对已作废余款的备用金暂支单扣减 voidedRemainingAmountCents", () => {
    const shortClosedLoan = computeExpenseClaimFundsSummary({
      claimType: "loan",
      requestedAmountCents: "100000",
      companyPayableAmountCents: "0",
      fundedAmountCents: "40000",
      voidedRemainingAmountCents: "60000"
    });
    expect(shortClosedLoan).toEqual({
      payableCents: "40000",
      grossFundedCents: "40000",
      refundedCents: "0",
      netPaidCents: "40000",
      remainingPayableCents: "0"
    });

    const fullVoidedLoan = computeExpenseClaimFundsSummary({
      claimType: "loan",
      requestedAmountCents: "100000",
      companyPayableAmountCents: "0",
      fundedAmountCents: "0",
      voidedRemainingAmountCents: "100000"
    });
    expect(fullVoidedLoan.remainingPayableCents).toBe("0");
  });
});
