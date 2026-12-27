import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeExpenseClaimFundsSummary,
  resolveExpenseClaimHeaderCurrentNode,
  resolveExpenseClaimHeaderNextStep
} from "./expense-claim-money";

const runtime = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  fetchDetail: vi.fn()
}));

const reactiveRoute = reactive<{ params: Record<string, string>; query: Record<string, string>; path: string; fullPath: string }>({
  params: { claimId: "claim-A" },
  query: {},
  path: "/费用与报销/claim-A",
  fullPath: "/费用与报销/claim-A"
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
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace,
      options: { history: { state: {} } },
      resolve: (p: string) => ({ path: p })
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: { id: "u-fd", name: "财务主管", globalRoleKeys: ["finance_director"], roleKeys: ["finance_director"] }
  })
}));

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    fetchExpenseClaimDetail: (...args: unknown[]) => runtime.fetchDetail(...args)
  };
});

import ExpenseClaimDetailPage from "./ExpenseClaimDetailPage.vue";

describe("Wave 4A Item 8: Expense claim funds summary, pending-payment header node, and route switch closing reverse modal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reactiveRoute.params.claimId = "claim-A";
    vi.stubGlobal("sessionStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn()
    });
    setActiveStoreRegistry(createStoreRegistry());
  });

  it("computes non-negative net paid & remaining payable across unpaid, paid, refunded, and repaid-after-refund states", () => {
    expect(
      computeExpenseClaimFundsSummary({
        claimType: "reimbursement",
        companyPayableAmountCents: "100000",
        fundedAmountCents: "100000"
      })
    ).toEqual({
      payableCents: "100000",
      grossFundedCents: "100000",
      refundedCents: "0",
      netPaidCents: "100000",
      remainingPayableCents: "0"
    });

    // Refund ¥400 -> net paid ¥600, remaining ¥400
    expect(
      computeExpenseClaimFundsSummary({
        claimType: "incidental_expense",
        companyPayableAmountCents: "100000",
        fundedAmountCents: "100000",
        paymentRefunds: [{ amountCents: "40000" }]
      })
    ).toEqual({
      payableCents: "100000",
      grossFundedCents: "100000",
      refundedCents: "40000",
      netPaidCents: "60000",
      remainingPayableCents: "40000"
    });

    // Re-paid ¥400 after ¥400 refund (gross funded ¥1,400) -> remaining is ¥0, NEVER negative
    expect(
      computeExpenseClaimFundsSummary({
        claimType: "incidental_expense",
        companyPayableAmountCents: "100000",
        fundedAmountCents: "140000",
        refundedAmountCents: "40000"
      })
    ).toEqual({
      payableCents: "100000",
      grossFundedCents: "140000",
      refundedCents: "40000",
      netPaidCents: "100000",
      remainingPayableCents: "0"
    });
  });

  it("displays pending-payment / pending-disbursement header node clearly instead of '流程已结束'", () => {
    expect(
      resolveExpenseClaimHeaderCurrentNode({
        status: "approved_pending_payment",
        paymentSubject: "company"
      })
    ).toBe("待财务付款 / 已批待付");
    expect(
      resolveExpenseClaimHeaderCurrentNode({
        status: "approved_pending_payment",
        paymentSubject: "public_cash"
      })
    ).toBe("待公共现金付款 / 已批待付");
    expect(
      resolveExpenseClaimHeaderCurrentNode({
        status: "partially_paid",
        paymentSubject: "company"
      })
    ).toBe("待财务继续付款 / 部分实付");
    expect(
      resolveExpenseClaimHeaderCurrentNode({
        status: "approved_pending_disbursement",
        loanFundingChannel: "company"
      })
    ).toBe("待财务放款 / 已批待放");
    expect(
      resolveExpenseClaimHeaderCurrentNode({
        status: "paid"
      })
    ).toBe("流程已结束");
    expect(
      resolveExpenseClaimHeaderNextStep({
        status: "approved_pending_payment",
        paymentSubject: "company"
      })
    ).toBe("待财务办理实付");
  });

  it("closes reverse-payment modal and clears sensitive inputs immediately when route :claimId switches", async () => {
    const scope = effectScope();
    const vm = scope.run(() =>
      ExpenseClaimDetailPage.setup!(
        { workbenchAction: undefined, actionPage: undefined },
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      reversePaymentTarget: { value: Record<string, unknown> | null };
      reversePaymentError: { value: string };
      reversePaymentForm: { value: { reason: string; confirmationPassword: string; idempotencyKey: string } };
      openReversePaymentExecutionDialog: (payment: Record<string, unknown>) => void;
    };

    vm.openReversePaymentExecutionDialog({
      id: "exec-claim-A",
      amountCents: "50000",
      paidAt: "2026-12-20",
      paymentMethod: "银行转账",
      voucherFileId: null,
      recordedByUserId: "u-1",
      note: null,
      createdAt: "2026-12-20T00:00:00.000Z"
    });
    vm.reversePaymentForm.value.reason = "误付冲销";
    vm.reversePaymentForm.value.confirmationPassword = "my-password";
    vm.reversePaymentError.value = "旧错误";
    expect(vm.reversePaymentTarget.value).not.toBeNull();

    // Switch route to claim-B
    reactiveRoute.params.claimId = "claim-B";
    await nextTick();

    expect(vm.reversePaymentTarget.value).toBeNull();
    expect(vm.reversePaymentForm.value.reason).toBe("");
    expect(vm.reversePaymentForm.value.confirmationPassword).toBe("");
    expect(vm.reversePaymentError.value).toBe("");

    scope.stop();
  });
});
