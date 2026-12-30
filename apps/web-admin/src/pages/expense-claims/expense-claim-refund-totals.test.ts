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

  it("PR-3B: 4位小数本页合计使用定点数无失真、formatLedgerMoney保留千分位¥币符、补齐部分放款与财务主管批量付款入口", () => {
    const scope = effectScope();
    const setupResult = scope.run(() =>
      ExpenseClaimWorkbenchPage.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: { value: Array<Record<string, unknown>> };
      expensePageFootData: { value: Array<Record<string, unknown>> };
      formatLedgerMoney: (amountYuan: string | null | undefined, amountCents: string) => string;
      statusOptions: ReadonlyArray<{ label: string; value: string }>;
      canOpenFundsBatchPayment: { value: boolean };
    };

    expect(setupResult.formatLedgerMoney(null, "100000")).toBe("¥1,000.00");
    expect(setupResult.formatLedgerMoney("", "1234567")).toBe("¥12,345.67");
    expect(setupResult.formatLedgerMoney("123.4567", "12346")).toBe("¥123.4567");
    expect(setupResult.statusOptions.map((o) => o.value)).toContain("部分放款");
    // Auth mock is finance_director — must be allowed to open funds batch payment
    expect(setupResult.canOpenFundsBatchPayment.value).toBe(true);

    setupResult.rows.value = [
      {
        id: "claim-4dec-1",
        code: "BX-4DEC-001",
        claimType: "reimbursement",
        claimTypeLabel: "员工报销",
        categoryLabel: "差旅费",
        status: "approved_pending_payment",
        statusLabel: "待公司付款",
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
        reason: "四位小数单1",
        payeeName: "张三",
        requestedAmountCents: "12346",
        requestedAmountYuan: "123.4567",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "12346",
        fundedAmountCents: "0",
        refundedAmountCents: "0",
        createdAt: "2026-12-01T00:00:00.000Z",
        submittedAt: "2026-12-01T01:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z"
      },
      {
        id: "claim-4dec-2",
        code: "BX-4DEC-002",
        claimType: "reimbursement",
        claimTypeLabel: "员工报销",
        categoryLabel: "差旅费",
        status: "approved_pending_payment",
        statusLabel: "待公司付款",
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
        reason: "四位小数单2",
        payeeName: "张三",
        requestedAmountCents: "10000",
        requestedAmountYuan: "100.0001",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "10000",
        fundedAmountCents: "0",
        refundedAmountCents: "0",
        createdAt: "2026-12-01T00:00:00.000Z",
        submittedAt: "2026-12-01T01:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z"
      }
    ];
    expect(setupResult.expensePageFootData.value[0]?.requestedAmount).toBe("¥223.4568");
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

  it("ExpenseClaimWorkbenchPage 对已按实结清或整单作废的备用金暂支单显示 ¥0.00 待付且不虚增本页合计", () => {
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

    const shortClosedLoan = {
      id: "loan-short-1",
      code: "JK-SHORT-001",
      claimType: "loan",
      claimTypeLabel: "暂支备用金",
      categoryLabel: "暂支备用金",
      status: "disbursed",
      statusLabel: "已放款",
      latestRejection: null,
      currentNodeName: "已完成",
      pendingApproverNames: "—",
      returnReason: "—",
      projectId: "proj-1",
      projectName: "测试项目",
      companyName: "甲公司",
      applicantUserId: "emp-1",
      applicantName: "张三",
      handledByName: "张三",
      reason: "项目备用金按实结清",
      payeeName: "张三",
      requestedAmountCents: "100000",
      requestedAmountYuan: "1000.00",
      loanOffsetAmountCents: "0",
      companyPayableAmountCents: "0",
      fundedAmountCents: "40000",
      voidedRemainingAmountCents: "60000",
      closedShortAt: "2026-12-29T08:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      submittedAt: "2026-12-01T01:00:00.000Z",
      updatedAt: "2026-12-29T08:00:00.000Z"
    };
    const fullVoidedLoan = {
      ...shortClosedLoan,
      id: "loan-void-1",
      code: "JK-VOID-001",
      status: "voided",
      statusLabel: "已作废",
      fundedAmountCents: "0",
      voidedRemainingAmountCents: "100000"
    };
    const partialLoan = {
      ...shortClosedLoan,
      id: "loan-partial-1",
      code: "JK-PARTIAL-001",
      status: "partially_disbursed",
      statusLabel: "部分放款",
      fundedAmountCents: "30000",
      voidedRemainingAmountCents: "0",
      closedShortAt: null
    };

    setupResult.rows.value = [shortClosedLoan, fullVoidedLoan, partialLoan];

    expect(setupResult.outstandingAmount(shortClosedLoan)).toBe("¥0.00");
    expect(setupResult.outstandingAmount(fullVoidedLoan)).toBe("¥0.00");
    expect(setupResult.outstandingAmount(partialLoan)).toBe("¥700.00");
    expect(setupResult.expensePageFootData.value[0]).toMatchObject({
      requestedAmount: "¥3,000.00",
      settledAmount: "¥700.00",
      outstandingAmount: "¥700.00"
    });
    scope.stop();
  });

  it("P1-F: never treats reversed/confirmed offline employee loan receivable or draft/rejected online loans as company pending payable", () => {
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

    // Real production bug: BL-20261130-012 reversed offline employee loan with remainingLoanAmountCents=5,000,000
    const reversedOfflineLoan = {
      id: "offline:bl-rev-012",
      offlineBackfillId: "bl-rev-012",
      isOfflineBackfill: true,
      offlineRemainingLoanCents: "0",
      code: "BL-20261130-012",
      claimType: "loan",
      claimTypeLabel: "员工借款",
      categoryLabel: "员工借款",
      status: "voided",
      statusLabel: "已冲销",
      latestRejection: null,
      currentNodeName: "已冲销",
      pendingApproverNames: "—",
      returnReason: "—",
      projectId: "proj-1",
      projectName: "测试项目",
      companyName: "甲公司",
      applicantUserId: "emp-1",
      applicantName: "张三",
      handledByName: "张三",
      reason: "线下补录员工借款（已冲销）",
      payeeName: "张三",
      requestedAmountCents: "5000000",
      requestedAmountYuan: "50000.00",
      loanOffsetAmountCents: "0",
      companyPayableAmountCents: "0",
      fundedAmountCents: "0",
      createdAt: "2026-11-30T00:00:00.000Z",
      submittedAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z"
    };
    // Confirmed offline employee loan: company ALREADY disbursed 50,000 -> settled = 50,000, company pending payable = 0 (remaining 30,000 is employee receivable!)
    const confirmedOfflineLoan = {
      ...reversedOfflineLoan,
      id: "offline:bl-conf-013",
      offlineBackfillId: "bl-conf-013",
      offlineRemainingLoanCents: "3000000",
      code: "BL-20261201-013",
      status: "disbursed",
      statusLabel: "已复核确认",
      loanOffsetAmountCents: "2000000",
      fundedAmountCents: "5000000"
    };
    // Online draft & rejected loans must NOT inflate pending payable
    const draftOnlineLoan = {
      ...reversedOfflineLoan,
      id: "loan-draft-1",
      offlineBackfillId: undefined,
      isOfflineBackfill: false,
      offlineRemainingLoanCents: undefined,
      code: "JK-DRAFT-01",
      status: "draft",
      statusLabel: "草稿",
      requestedAmountCents: "2000000",
      requestedAmountYuan: "20000.00",
      fundedAmountCents: "0"
    };
    const rejectedOnlineLoan = {
      ...draftOnlineLoan,
      id: "loan-rej-1",
      code: "JK-REJ-01",
      status: "rejected",
      statusLabel: "已驳回"
    };

    setupResult.rows.value = [
      reversedOfflineLoan,
      confirmedOfflineLoan,
      draftOnlineLoan,
      rejectedOnlineLoan
    ];

    expect(setupResult.settledAmount(reversedOfflineLoan)).toBe("¥0.00");
    expect(setupResult.outstandingAmount(reversedOfflineLoan)).toBe("¥0.00");
    expect(setupResult.settledAmount(confirmedOfflineLoan)).toBe("¥50,000.00");
    expect(setupResult.outstandingAmount(confirmedOfflineLoan)).toBe("¥0.00");
    expect(setupResult.outstandingAmount(draftOnlineLoan)).toBe("¥0.00");
    expect(setupResult.outstandingAmount(rejectedOnlineLoan)).toBe("¥0.00");
    expect(setupResult.expensePageFootData.value[0]).toMatchObject({
      settledAmount: "¥50,000.00",
      outstandingAmount: "¥0.00"
    });

    // Helper-level check on computeExpenseClaimFundsSummary for non-disbursable loan statuses
    expect(
      computeExpenseClaimFundsSummary({
        claimType: "loan",
        status: "draft",
        requestedAmountCents: "2000000",
        companyPayableAmountCents: "0",
        fundedAmountCents: "0"
      }).remainingPayableCents
    ).toBe("0");
    expect(
      computeExpenseClaimFundsSummary({
        claimType: "loan",
        status: "rejected",
        requestedAmountCents: "2000000",
        companyPayableAmountCents: "0",
        fundedAmountCents: "0"
      }).remainingPayableCents
    ).toBe("0");
    scope.stop();
  });
});
