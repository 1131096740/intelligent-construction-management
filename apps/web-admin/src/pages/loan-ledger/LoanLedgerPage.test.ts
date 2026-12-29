import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, type ComputedRef, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LoanLedgerCompanyTransfersResponse,
  LoanLedgerEmployeeLoansResponse,
  LoanLedgerInboundResponse,
  LoanLedgerOutboundByBorrowerResponse,
  LoanLedgerOutboundByLoanResponse,
  LoanLedgerSummaryResponse
} from "../../api/outbound-loan.api";
import type { RoleKey } from "@jiangkong/shared-domain";
import type { LoanLedgerActionPermissions, LoanLedgerTabKey } from "./loan-ledger.helpers";
import LoanLedgerPage from "./LoanLedgerPage.vue";

const runtime = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  push: vi.fn(),
  replace: vi.fn(),
  roles: ["finance_director"] as RoleKey[],
  fetchSummary: vi.fn(),
  fetchOutbound: vi.fn(),
  fetchEmployeeLoans: vi.fn(),
  fetchInbound: vi.fn(),
  fetchCompanyTransfers: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      fn();
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => ({ path: "/借款总台账", query: runtime.query, params: {} }),
    useRouter: () => ({
      push: runtime.push,
      replace: runtime.replace
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "user-1",
      name: "测试账号",
      globalRoleKeys: runtime.roles,
      roleKeys: runtime.roles
    }
  })
}));

vi.mock("../../api/outbound-loan.api", () => ({
  fetchLoanLedgerSummary: runtime.fetchSummary,
  fetchLoanLedgerOutbound: runtime.fetchOutbound,
  fetchLoanLedgerEmployeeLoans: runtime.fetchEmployeeLoans,
  fetchLoanLedgerInbound: runtime.fetchInbound,
  fetchLoanLedgerCompanyTransfers: runtime.fetchCompanyTransfers
}));

const summaryFixture: LoanLedgerSummaryResponse = {
  asOfDate: "2026-12-15",
  receivableTotalYuan: "130000.0000",
  payableTotalYuan: "80000.0000",
  outboundLoanNetRemainingYuan: "100000.0000",
  outboundTotalPrincipalYuan: "150000.0000",
  outboundConfirmedWriteOffYuan: "10000.0000",
  outboundPendingWriteOffYuan: "0.0000",
  outboundConfirmedRepaymentYuan: "20000.0000",
  outboundConfirmedContractOffsetYuan: "10000.0000",
  outboundConfirmedBilateralOffsetYuan: "10000.0000",
  outboundExcessReceivedYuan: "0.0000",
  outboundBorrowerCount: 2,
  outboundOutstandingBorrowerCount: 2,
  overdueCount: 1,
  overdueOriginCount: 1,
  overdueAmountYuan: "40000.0000",
  employeeLoanBalanceYuan: "30000.0000",
  employeeLoanOutstandingCount: 1,
  employeeLoanAccountCount: 1,
  employeeLoanReservedOffsetYuan: "5000.0000",
  inboundAdvanceNetRemainingYuan: "80000.0000",
  inboundTotalPrincipalYuan: "100000.0000",
  inboundFormalPaidYuan: "10000.0000",
  inboundFormalReservedYuan: "0.0000",
  inboundBackfillRepaidYuan: "0.0000",
  inboundBilateralOffsetYuan: "10000.0000",
  inboundAvailableForOffsetYuan: "80000.0000",
  inboundExcessRepaidYuan: "2500.0000",
  inboundContributorCount: 1,
  inboundOutstandingContributorCount: 1,
  receivable: {
    totalYuan: "130000.0000",
    outboundLoanNetRemainingYuan: "100000.0000",
    overdueCount: 1,
    overdueOriginCount: 1,
    overdueAmountYuan: "40000.0000",
    outboundExcessReceivedYuan: "0.0000",
    employeeLoanBalanceYuan: "30000.0000",
    employeeLoanOutstandingCount: 1,
    employeeLoanReservedOffsetYuan: "5000.0000"
  },
  payable: {
    totalYuan: "80000.0000",
    inboundAdvanceNetRemainingYuan: "80000.0000",
    inboundFormalReservedYuan: "0.0000",
    inboundExcessRepaidYuan: "2500.0000",
    inboundAvailableForOffsetYuan: "80000.0000"
  },
  companyInternalTransferLoanSummary: {
    excludedFromExternalTotals: true,
    isolationNotice: "公司内部左右口袋往来，不计入上方对外应收/应付总额。",
    netOutstandingBalanceYuan: "50000.0000",
    totalLoanedYuan: "50000.0000",
    totalRepaidYuan: "0.0000",
    inTransitYuan: "0.0000",
    loanRecordCount: 1,
    repaymentRecordCount: 0,
    totalRecordCount: 1,
    outstandingLoanCount: 1
  },
  internalCompanyAdvanceSummary: {
    excludedFromExternalTotals: true,
    contributorCount: 1,
    outstandingContributorCount: 1,
    totalPrincipalYuan: "15000.0000",
    totalFormalPaidYuan: "0.0000",
    totalFormalReservedYuan: "0.0000",
    totalFormalOccupiedYuan: "0.0000",
    totalBackfillRepaidYuan: "0.0000",
    totalBilateralOffsetYuan: "0.0000",
    totalBackfillAllocatedYuan: "0.0000",
    pendingBackfillYuan: "0.0000",
    pendingBilateralOffsetYuan: "0.0000",
    excessRepaidYuan: "0.0000",
    netRemainingPrincipalYuan: "15000.0000",
    totalAvailableForFormalApplyYuan: "15000.0000"
  },
  bilateralMatchCount: 1,
  bilateralMatches: [
    {
      counterpartyKey: "person:张三",
      counterpartyKind: "person",
      counterpartyName: "张三",
      outboundNetRemainingYuan: "60000.0000",
      inboundNetRemainingYuan: "80000.0000",
      inboundFormalReservedYuan: "0.0000",
      inboundAvailableForOffsetYuan: "80000.0000",
      maxBilateralOffsetYuan: "60000.0000",
      referenceNetDiffYuan: "20000.0000",
      signedNetDiffYuan: "-20000.0000",
      netDiffDirection: "payable",
      netDiffDirectionLabel: "参考净应付",
      canCreateBilateralOffset: true
    }
  ]
};

const outboundByBorrowerFixture: LoanLedgerOutboundByBorrowerResponse = {
  view: "by_borrower",
  asOfDate: "2026-12-15",
  totals: {
    borrowerCount: 1,
    totalPrincipalYuan: "60000.0000",
    totalConfirmedWriteOffYuan: "0.0000",
    totalPendingWriteOffYuan: "0.0000",
    totalConfirmedRepaymentYuan: "0.0000",
    totalConfirmedContractOffsetYuan: "0.0000",
    totalConfirmedBilateralOffsetYuan: "0.0000",
    totalAllocatedReductionYuan: "0.0000",
    netRemainingPrincipalYuan: "60000.0000",
    excessReceivedYuan: "0.0000",
    overdueCount: 1,
    overdueOriginCount: 1,
    overdueAmountYuan: "40000.0000"
  },
  items: []
};

const outboundByLoanFixture: LoanLedgerOutboundByLoanResponse = {
  view: "by_loan",
  asOfDate: "2026-12-15",
  totals: {
    loanCount: 1,
    totalLoanAmountYuan: "40000.0000",
    totalPrincipalYuan: "40000.0000",
    totalConfirmedWriteOffYuan: "0.0000",
    totalPendingWriteOffYuan: "0.0000",
    totalAllocatedReductionYuan: "0.0000",
    netRemainingPrincipalYuan: "40000.0000",
    overdueCount: 1,
    overdueAmountYuan: "40000.0000"
  },
  items: []
};

const employeeFixture: LoanLedgerEmployeeLoansResponse = {
  asOfDate: "2026-12-15",
  totals: {
    accountCount: 1,
    outstandingCount: 1,
    totalFundedYuan: "30000.0000",
    totalOffsetYuan: "0.0000",
    totalRepaidYuan: "0.0000",
    totalReservedOffsetYuan: "5000.0000",
    totalBalanceYuan: "30000.0000"
  },
  items: []
};

const inboundFixture: LoanLedgerInboundResponse = {
  totals: {
    contributorCount: 1,
    totalPrincipalYuan: "100000.0000",
    totalFormalPaidYuan: "10000.0000",
    totalFormalReservedYuan: "0.0000",
    totalFormalOccupiedYuan: "10000.0000",
    totalBackfillRepaidYuan: "0.0000",
    totalBilateralOffsetYuan: "10000.0000",
    totalBackfillAllocatedYuan: "10000.0000",
    pendingBackfillYuan: "0.0000",
    pendingBilateralOffsetYuan: "0.0000",
    excessRepaidYuan: "2500.0000",
    netRemainingPrincipalYuan: "80000.0000",
    totalAvailableForFormalApplyYuan: "80000.0000"
  },
  items: []
};

const companyTransferFixture: LoanLedgerCompanyTransfersResponse = {
  excludedFromExternalTotals: true,
  isolationNotice: "公司内部左右口袋往来，不计入上方对外应收/应付总额。",
  summary: summaryFixture.companyInternalTransferLoanSummary,
  companyBalances: [],
  items: []
};

type PageBindings = {
  permissions: ComputedRef<LoanLedgerActionPermissions>;
  activeTab: Ref<LoanLedgerTabKey>;
  outboundView: Ref<"by_borrower" | "by_loan">;
  outboundFilters: {
    keyword: string;
    counterpartyKey: string;
    overdueOnly: boolean;
    onlyOutstanding: boolean;
    entryMode: string;
  };
  outboundCounterpartyLabel: ComputedRef<string>;
  internalCombinedOutstandingYuan: ComputedRef<string>;
  summary: Ref<LoanLedgerSummaryResponse | null>;
  handleTabChange: (next: string) => void;
  focusOverdueOutbound: () => void;
  clearOutboundCounterpartyFilter: () => void;
  resetOutboundFilters: () => void;
};

let scope: ReturnType<typeof effectScope>;

function mountSetup(): PageBindings {
  const component = LoanLedgerPage as unknown as {
    setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => PageBindings;
  };
  return scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
}

beforeEach(() => {
  runtime.query = {};
  runtime.roles = ["finance_director"];
  runtime.push.mockReset();
  runtime.replace.mockReset();
  runtime.fetchSummary.mockReset().mockResolvedValue(summaryFixture);
  runtime.fetchOutbound.mockReset().mockImplementation(async (q?: { view?: string }) =>
    q?.view === "by_loan" ? outboundByLoanFixture : outboundByBorrowerFixture
  );
  runtime.fetchEmployeeLoans.mockReset().mockResolvedValue(employeeFixture);
  runtime.fetchInbound.mockReset().mockResolvedValue(inboundFixture);
  runtime.fetchCompanyTransfers.mockReset().mockResolvedValue(companyTransferFixture);
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

describe("LoanLedgerPage", () => {
  it("初始化加载汇总与对外出借数据，并支持切换按单据明细、逾期筛选与 4 个主 Tab", async () => {
    const page = mountSetup();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runtime.fetchSummary).toHaveBeenCalledTimes(1);
    expect(runtime.fetchOutbound).toHaveBeenCalledWith(
      expect.objectContaining({ view: "by_borrower" })
    );
    expect(page.summary.value?.bilateralMatchCount).toBe(1);
    expect(page.summary.value?.payableTotalYuan).toBe("80000.0000");
    expect(page.internalCombinedOutstandingYuan.value).toBe("65000.0000");
    expect(page.permissions.value.isReadOnly).toBe(false);
    expect(page.permissions.value.canCreateBilateralOffset).toBe(true);

    page.outboundView.value = "by_loan";
    await nextTick();
    expect(runtime.fetchOutbound).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "by_loan" })
    );

    page.handleTabChange("employee");
    expect(runtime.fetchEmployeeLoans).toHaveBeenCalledTimes(1);

    page.handleTabChange("inbound");
    expect(runtime.fetchInbound).toHaveBeenCalledTimes(1);

    page.handleTabChange("company_transfers");
    expect(runtime.fetchCompanyTransfers).toHaveBeenCalledTimes(1);

    page.focusOverdueOutbound();
    expect(page.activeTab.value).toBe("outbound");
    expect(page.outboundFilters.overdueOnly).toBe(true);
    expect(runtime.fetchOutbound).toHaveBeenLastCalledWith(
      expect.objectContaining({ overdueOnly: true })
    );
  });

  it("支持从 route.query.counterpartyKey 预填借款人筛选并默认切到「别人欠我们」Tab", async () => {
    runtime.query = { tab: "inbound", counterpartyKey: "person:王包工" };
    const page = mountSetup();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.activeTab.value).toBe("outbound");
    expect(page.outboundFilters.counterpartyKey).toBe("person:王包工");
    expect(page.outboundCounterpartyLabel.value).toBe("王包工");
    expect(runtime.fetchOutbound).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "by_borrower",
        counterpartyKey: "person:王包工"
      })
    );

    page.clearOutboundCounterpartyFilter();
    expect(page.outboundFilters.counterpartyKey).toBe("");
    expect(runtime.replace).toHaveBeenCalledWith({
      query: { tab: "outbound" }
    });
    expect(runtime.fetchOutbound).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "by_borrower",
        counterpartyKey: undefined
      })
    );
  });

  it("支持从 route.query.q 预填当前页签关键词并在重置时清除 q", async () => {
    runtime.query = { q: "华新水泥" };
    const page = mountSetup();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.activeTab.value).toBe("outbound");
    expect(page.outboundFilters.keyword).toBe("华新水泥");
    expect(runtime.fetchOutbound).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "by_borrower",
        keyword: "华新水泥"
      })
    );

    page.resetOutboundFilters();
    expect(page.outboundFilters.keyword).toBe("");
    expect(runtime.replace).toHaveBeenCalledWith({
      query: {}
    });
    expect(runtime.fetchOutbound).toHaveBeenLastCalledWith(
      expect.objectContaining({
        view: "by_borrower",
        keyword: undefined
      })
    );
  });

  it("会计与董事长账号进入总台账时全量只读，不暴露写权限", async () => {
    runtime.roles = ["finance_accountant"];
    const accountantPage = mountSetup();
    expect(accountantPage.permissions.value.isReadOnly).toBe(true);
    expect(accountantPage.permissions.value.canCreateApprovalLoan).toBe(false);
    expect(accountantPage.permissions.value.canCreateBilateralOffset).toBe(false);
    scope.stop();

    scope = effectScope();
    runtime.roles = ["chairman"];
    const chairmanPage = mountSetup();
    expect(chairmanPage.permissions.value.isReadOnly).toBe(true);
    expect(chairmanPage.permissions.value.canCreateRepayment).toBe(false);
  });

  it("遵循前端 UI 治理规范：使用 JgWorkbenchShell/JgLedgerCard/JgFilterBar/JgResultState，无直接 fetch 且隔离内部互转提示完整", () => {
    const pagePath = path.resolve(
      fileURLToPath(new URL("./LoanLedgerPage.vue", import.meta.url))
    );
    const source = readFileSync(pagePath, "utf8");
    expect(source).toContain("<JgWorkbenchShell");
    expect(source).toContain("<JgLedgerCard");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<JgResultState");
    expect(source).toContain("应收借款总额");
    expect(source).toContain("应付借入总额");
    expect(source).toContain("我方内部公司垫资与代付");
    expect(source).toContain("双向往来提醒");
    expect(source).toContain("公司内部跨账户往来，不计入上方对外应收/应付总额");
    expect(source).toContain("/借款总台账/对外出借/新建");
    expect(source).toContain("/借款总台账/补录已出借/新建");
    expect(source).toContain("/借款总台账/收回本金/新建");
    expect(source).toContain("/借款总台账/双向互抵/新建");
    expect(source).not.toMatch(/\bfetch\s*\(/);
    // Tab 3 (原借入) and Tab 4 (原垫资) expanded origin rows bind effectivePrincipalYuan (and originalAmountYuan/historicalRepaidYuan), never undefined principalYuan
    expect(source).toContain("原借入 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }}");
    expect(source).toContain("原垫资 {{ formatLoanLedgerYuan(origin.effectivePrincipalYuan) }}");
    expect(source).not.toContain("原借入 {{ formatLoanLedgerYuan(origin.principalYuan) }}");
    expect(source).not.toContain("原垫资 {{ formatLoanLedgerYuan(origin.principalYuan) }}");
    expect(source).toContain("origin.historicalRepaidYuan");
    expect(source).toContain("origin.originalAmountYuan");
    expect(source).toContain(
      '{ colKey: "progress", title: "已收净额 / 在途 / 剩余未还", minWidth: 210, align: "right" as const }'
    );
    // PR 6B: KPI 卡片可点击切页签、去掉 Tab 内重复合计摘要条、统一折叠 4 个草稿盒入口
    expect(source).toContain("@click=\"handleTabChange('outbound')\"");
    expect(source).toContain("@click=\"handleTabChange('inbound')\"");
    expect(source).toContain("@click=\"handleTabChange('company_transfers')\"");
    expect(source).not.toContain("loan-ledger__tab-totals");
    expect(source).toContain("我的借款草稿箱");
    expect(source).toContain("draftBoxExpanded");
  });

  it("移动端 6 张台账视图全面接入 JgMobileRecordCard 并准确构造双相对方/余额/状态/项目卡片事实", () => {
    const pagePath = path.resolve(
      fileURLToPath(new URL("./LoanLedgerPage.vue", import.meta.url))
    );
    const source = readFileSync(pagePath, "utf8");
    const mobileStart = source.indexOf("<template #mobile>");
    expect(mobileStart).toBeGreaterThan(-1);
    const mobileBlock = source.slice(mobileStart);
    const mobileCardMatches = mobileBlock.match(/<JgMobileRecordCard\b/g) ?? [];
    expect(mobileCardMatches).toHaveLength(6);
    expect(mobileBlock).not.toContain('class="loan-ledger__mobile-card"');

    const page = mountSetup() as PageBindings & {
      mobileOutboundBorrowerFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
      mobileOutboundLoanFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
      mobileEmployeeLoanFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
      mobileInboundFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
      mobileCompanyTransferFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
      mobileInternalAdvanceFacts: (row: unknown) => Array<{ key?: string; label: string; amount?: unknown; value?: unknown }>;
    };

    const borrowerFacts = page.mobileOutboundBorrowerFacts({
      totalPrincipalYuan: "100000.00",
      totalConfirmedRepaymentYuan: "20000.00",
      totalConfirmedContractOffsetYuan: "5000.00",
      totalConfirmedBilateralOffsetYuan: "0.00",
      totalConfirmedWriteOffYuan: "0.00",
      isOverdue: true,
      overdueAmountYuan: "30000.00",
      excessReceivedYuan: "0.00"
    });
    expect(borrowerFacts.map((f) => f.label)).toContain("累计借出");
    expect(borrowerFacts.map((f) => f.label)).toContain("逾期金额");

    const loanFacts = page.mobileOutboundLoanFacts({
      projectName: "昆明示范项目",
      amountYuan: "80000.00",
      confirmedPrincipalYuan: "80000.00",
      expectedRepayOn: "2027-01-31",
      confirmedWriteOffYuan: "0.00"
    });
    expect(loanFacts.find((f) => f.key === "project")?.value).toBe("昆明示范项目");
    expect(loanFacts.find((f) => f.key === "expectedRepayOn")?.value).toBe("2027-01-31");

    const employeeFacts = page.mobileEmployeeLoanFacts({
      projectName: "示范项目A",
      fundedAmountYuan: "30000.00",
      offsetAmountYuan: "10000.00",
      repaidAmountYuan: "5000.00",
      reservedOffsetAmountYuan: "2000.00",
      expectedClearanceOn: "2027-02-01"
    });
    expect(employeeFacts.find((f) => f.key === "funded")?.amount).toBe("30000.00");
    expect(employeeFacts.find((f) => f.key === "expectedClearanceOn")?.value).toBe("2027-02-01");

    const inboundFacts = page.mobileInboundFacts({
      totalPrincipalYuan: "120000.00",
      totalFormalPaidYuan: "20000.00",
      totalFormalReservedYuan: "0.00",
      totalBackfillRepaidYuan: "10000.00",
      totalBilateralOffsetYuan: "5000.00",
      excessRepaidYuan: "0.00"
    });
    expect(inboundFacts.find((f) => f.key === "totalPrincipal")?.amount).toBe("120000.00");

    const transferFacts = page.mobileCompanyTransferFacts({
      kind: "loan",
      sourceProjectName: "公司统筹",
      destinationProjectName: "项目B",
      netReceivedYuan: "50000.00",
      inTransitYuan: "0.00",
      repaidAgainstLoanYuan: "10000.00",
      remainingLoanYuan: "40000.00",
      originalTransferCode: null
    });
    expect(transferFacts.find((f) => f.key === "projects")?.value).toBe("公司统筹 → 项目B");
    expect(transferFacts.find((f) => f.key === "remaining")?.amount).toBe("40000.00");

    const advanceFacts = page.mobileInternalAdvanceFacts({
      totalPrincipalYuan: "15000.00",
      totalFormalPaidYuan: "0.00",
      totalFormalReservedYuan: "0.00",
      totalBackfillRepaidYuan: "0.00"
    });
    expect(advanceFacts.find((f) => f.key === "totalPrincipal")?.amount).toBe("15000.00");
  });
});
