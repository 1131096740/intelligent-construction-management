import { readFileSync } from "node:fs";
import { effectScope, nextTick, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InternalBankLedgerResponse,
  InternalBankProjectFlowsResponse,
  InternalBankProjectPositionItem
} from "../../api/internal-bank.api";
import { webAdminRoutes } from "../../routes/route-records";
import {
  buildPoolComponentBreakdownRows,
  classifyInternalBankPhysicalAccount,
  formatInternalBankAmount,
  formatInternalBankAmountTitle,
  formatInternalBankPhysicalBalanceText,
  formatInternalBankStatusLabel,
  internalBankAmountClass,
  internalBankStatusTagTheme,
  resolveInternalBankComprehensiveBadge,
  summarizeInternalBankPhysicalAccounts,
  summarizeInternalBankProjectPositions
} from "./internal-bank-ledger.helpers";
import InternalBankLedgerPage from "./InternalBankLedgerPage.vue";

const { mockFetchLedger, mockFetchFlows, mockExportExcel } = vi.hoisted(() => ({
  mockFetchLedger: vi.fn(),
  mockFetchFlows: vi.fn(),
  mockExportExcel: vi.fn()
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  useSSRContext: () => ({ modules: new Set<string>() }),
  onMounted: (fn: () => void) => {
    fn();
  }
}));

vi.mock("../../api/internal-bank.api", () => ({
  fetchInternalBankLedger: mockFetchLedger,
  fetchInternalBankProjectFlows: mockFetchFlows,
  exportInternalBankLedgerExcel: mockExportExcel
}));

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}));

const sampleLedger: InternalBankLedgerResponse = {
  generatedAt: "2026-12-18T02:00:00.000Z",
  asOfDate: null,
  filters: { asOfDate: null, keyword: "", onlyWithPosition: false },
  physicalAccounts: [
    {
      scopeKey: "company:co-1",
      accountName: "云南署舜建设有限公司",
      accountKind: "company",
      companyEntityId: "co-1",
      active: true,
      hasOpening: true,
      asOfDate: "2026-12-18",
      confirmedBalanceYuan: "350000.00",
      heldTransferAmountYuan: "0.00",
      custodianLabel: "财务"
    },
    {
      scopeKey: "public_cash",
      accountName: "公共现金",
      accountKind: "public_cash",
      companyEntityId: null,
      active: true,
      hasOpening: true,
      asOfDate: "2026-12-18",
      confirmedBalanceYuan: "50000.00",
      heldTransferAmountYuan: "0.00",
      custodianLabel: "当前综合部主管"
    }
  ],
  physicalTotalBalanceYuan: "400000.00",
  projects: [
    {
      projectId: "proj-a",
      projectCode: "JGXM-A",
      projectName: "项目A",
      isActive: true,
      operatingMode: "self_operated_general_contractor",
      openingAttributedYuan: "0.00",
      inflowYuan: "1000000.00",
      outflowYuan: "1200000.00",
      netPositionYuan: "-200000.00",
      netPositionStatus: "deficit",
      netPositionStatusLabel: "占用资金池（-）",
      comprehensivePositionYuan: "-200000.00",
      comprehensivePositionStatus: "deficit",
      comprehensivePositionStatusLabel: "占用资金池（-）",
      flowCount: 2,
      inflowCount: 1,
      outflowCount: 1,
      lastOccurredDate: "2026-12-10"
    },
    {
      projectId: "proj-b",
      projectCode: "JGXM-B",
      projectName: "项目B",
      isActive: true,
      operatingMode: "external_construction_enterprise",
      openingAttributedYuan: "0.00",
      inflowYuan: "1000000.00",
      outflowYuan: "600000.00",
      netPositionYuan: "400000.00",
      netPositionStatus: "surplus",
      netPositionStatusLabel: "存池结余（+）",
      comprehensivePositionYuan: "400000.00",
      comprehensivePositionStatus: "surplus",
      comprehensivePositionStatusLabel: "存池结余（+）",
      flowCount: 2,
      inflowCount: 1,
      outflowCount: 1,
      lastOccurredDate: "2026-12-10"
    }
  ],
  totalProjectCount: 2,
  filteredProjectCount: 2,
  surplusProjectCount: 1,
  surplusTotalYuan: "400000.00",
  deficitProjectCount: 1,
  deficitTotalYuan: "200000.00",
  poolComponents: {
    projectsOpeningAttributedTotalYuan: "0.00",
    projectsInflowTotalYuan: "2000000.00",
    projectsOutflowTotalYuan: "1800000.00",
    projectsNetPositionTotalYuan: "200000.00",
    projectsComprehensiveTotalYuan: "200000.00",
    companyDailyInflowYuan: "0.00",
    companyDailyOutflowYuan: "0.00",
    companyDailyNetYuan: "0.00",
    companyDailyFlowCount: 0,
    externalBorrowingInflowYuan: "0.00",
    externalBorrowingRepaidYuan: "0.00",
    externalBorrowingNetYuan: "0.00",
    externalBorrowingFlowCount: 0,
    outboundAndEmployeeLendingDisbursedYuan: "0.00",
    outboundAndEmployeeLendingRepaidYuan: "0.00",
    outboundAndEmployeeLendingUncollectedYuan: "0.00",
    outboundAndEmployeeLendingPoolEffectYuan: "0.00",
    outboundAndEmployeeLendingFlowCount: 0,
    borrowingAndLendingPoolEffectYuan: "0.00",
    openingUnallocatedPoolYuan: "200000.00",
    openingCompanyDailyYuan: "0.00",
    companyPoolReceiptsNetYuan: "0.00",
    companyPoolCashReturnsNetYuan: "0.00",
    balanceCorrectionDeltaYuan: "0.00",
    companyPoolAndUnallocatedTotalYuan: "200000.00"
  },
  reconciliation: {
    physicalTotalBalanceYuan: "400000.00",
    sumOfAllInternalPositionsYuan: "400000.00",
    reconciliationDiffYuan: "0.00",
    isBalanced: true,
    statusLabel: "总分一致 · 账实严丝合缝",
    inTransitTransferHeldYuan: "0.00",
    interAccountTransferNetDeltaYuan: "0.00",
    unknownBalanceAccountNames: [],
    diffReasons: []
  },
  caliberNote: "口径说明"
};

const sampleFlows: InternalBankProjectFlowsResponse = {
  asOfDate: null,
  project: sampleLedger.projects[0],
  flows: [
    {
      id: "pay:exec-1",
      occurredDate: "2026-12-10",
      recordedAt: "2026-12-10T10:00:00.000Z",
      accountScopeKey: "company:co-1",
      accountName: "云南署舜建设有限公司",
      businessKind: "contract_payment",
      businessKindLabel: "合同付款",
      flowCategory: "outflow",
      signedChangeYuan: "-1200000.00",
      originalAmountYuan: "1200000.00",
      businessCode: "FK-2026-001",
      summary: "合同付款 · 钢材采购",
      payerName: "云南署舜建设有限公司",
      payeeName: "宏达钢材公司",
      reason: "进度款支付",
      evidenceReference: "FK-2026-001",
      actorName: "出纳",
      detailPath: "/付款管理/pay-1",
      detailActionLabel: "查看原单"
    }
  ],
  totalCount: 1
};

type SetupBindings = {
  filters: {
    asOfDate: string;
    keyword: string;
    onlyWithPosition: boolean;
  };
  ledger: Ref<InternalBankLedgerResponse | null>;
  flowPanelVisible: Ref<boolean>;
  flowsLoading: Ref<boolean>;
  projectFlows: Ref<InternalBankProjectFlowsResponse | null>;
  hasUnverifiedPhysicalAccounts: Ref<boolean>;
  physicalBalanceKpiValue: Ref<string>;
  physicalBalanceKpiMeta: Ref<string>;
  reconciliationBannerTheme: Ref<"success" | "warning">;
  reconciliationBannerTitle: Ref<string>;
  cutoffExclusionNote: Ref<string | null>;
  loadLedger: () => Promise<void>;
  handleResetFilters: () => void;
  openProjectFlows: (project: InternalBankProjectPositionItem) => Promise<void>;
  closeProjectFlows: () => void;
};

describe("internal-bank-ledger helpers & page", () => {
  let scope: ReturnType<typeof effectScope>;

  beforeEach(() => {
    mockFetchLedger.mockReset();
    mockFetchFlows.mockReset();
    mockExportExcel.mockReset();
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
  });

  it("formats signed and unsigned amounts via BigInt, normalizes status minus, and builds 5 pool breakdown rows", () => {
    expect(formatInternalBankAmount("400000.00")).toBe("¥400,000.00");
    expect(formatInternalBankAmount("400000.00", { signed: true })).toBe("+¥400,000.00");
    expect(formatInternalBankAmount("-200000.00", { signed: true })).toBe("−¥200,000.00");
    expect(formatInternalBankAmount("-0.0000")).toBe("¥0.00");
    expect(formatInternalBankAmount(null)).toBe("—");
    expect(formatInternalBankAmount("9007199254740993.12")).toBe("¥9,007,199,254,740,993.12");
    expect(formatInternalBankAmount("1234.5600")).toBe("¥1,234.56");
    expect(formatInternalBankAmount("1234.5678")).toBe("≈¥1,234.57");
    expect(formatInternalBankAmount("-25.5001")).toBe("≈−¥25.50");
    expect(formatInternalBankAmountTitle("1234.5678")).toBe("精确金额：¥1,234.5678");
    expect(formatInternalBankAmountTitle("1234.5600")).toBeUndefined();
    expect(formatInternalBankStatusLabel("占用资金池（-）")).toBe("占用资金池（−）");
    expect(formatInternalBankStatusLabel("存池结余（+）")).toBe("存池结余（+）");

    expect(internalBankStatusTagTheme("surplus")).toBe("success");
    expect(internalBankStatusTagTheme("deficit")).toBe("danger");
    expect(internalBankStatusTagTheme("balanced")).toBe("default");

    expect(internalBankAmountClass("100.00")).toBe("ib-amount--positive");
    expect(internalBankAmountClass("-50.00")).toBe("ib-amount--negative");
    expect(internalBankAmountClass("0.00")).toBe("ib-amount--neutral");
    expect(internalBankAmountClass("-0.0000")).toBe("ib-amount--neutral");

    const rows = buildPoolComponentBreakdownRows(sampleLedger);
    expect(rows).toHaveLength(5);
    expect(rows[0].groupLabel).toContain("项目内部银行");
    expect(rows[4].amountYuan).toBe("200000.00");
  });

  it("registers /资金账户/内部银行总表 route with required read roles", () => {
    const rootChildren = webAdminRoutes.flatMap((route) => route.children ?? []);
    const targetRoute = rootChildren.find((r) => r.path === "资金账户/内部银行总表");
    expect(targetRoute).toBeDefined();
    expect(targetRoute?.meta?.title).toBe("集团资金池与项目内部银行总表");
    const roles = (targetRoute?.meta?.requiredGlobalRoleKeys ?? []) as string[];
    expect(roles).toContain("finance_director");
    expect(roles).toContain("finance_accountant");
    expect(roles).toContain("chairman");
    expect(roles).not.toContain("super_admin");
    expect(roles).not.toContain("employee");
  });

  it("loads ledger on mount and drills down into project flows on click", async () => {
    mockFetchLedger.mockResolvedValueOnce(sampleLedger);
    mockFetchFlows.mockResolvedValueOnce(sampleFlows);

    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockFetchLedger).toHaveBeenCalledTimes(1);
    expect(bindings.ledger.value?.physicalTotalBalanceYuan).toBe("400000.00");
    expect(bindings.ledger.value?.reconciliation.isBalanced).toBe(true);

    await bindings.openProjectFlows(sampleLedger.projects[0]);
    expect(mockFetchFlows).toHaveBeenCalledWith("proj-a", undefined);
    expect(bindings.flowPanelVisible.value).toBe(true);
    expect(bindings.projectFlows.value?.flows[0].summary).toBe("合同付款 · 钢材采购");

    bindings.closeProjectFlows();
    expect(bindings.flowPanelVisible.value).toBe(false);
    expect(bindings.projectFlows.value).toBeNull();
  });

  it("complies with UI governance rules (JgLedgerTable, TDesign, --jg-* tokens, no native controls or drawer)", () => {
    const source = readFileSync(
      new URL("./InternalBankLedgerPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("<JgWorkbenchShell");
    expect(source).toContain(':error="loadError"');
    expect(source).toContain('retry-label="重新加载总表"');
    expect(source).toContain('@retry="loadLedger"');
    expect(source).toContain(':error="flowsError"');
    expect(source).toContain('retry-label="重新加载流水明细"');
    expect(source).toContain('@retry="retryProjectFlows"');
    expect(source).not.toContain('type="error"');
    expect(source).not.toMatch(/<t-drawer\b/i);
    expect(source).not.toMatch(/<table\b/i);
    expect(source).not.toMatch(/<button\b/i);
    expect(source).not.toMatch(/<input\b/i);

    // Wave 2A: sans tabular-nums for money/Chinese, de-noised routine outflow, unwrapped detailText, unified （+）/（−）, BigInt money helper
    const helpersSource = readFileSync(
      new URL("./internal-bank-ledger.helpers.ts", import.meta.url),
      "utf8"
    );
    expect(helpersSource).toContain("../../lib/money");
    expect(helpersSource).not.toContain(".toLocaleString(");
    expect(source).not.toContain("font-family: var(--jg-font-family-mono);");
    expect(source).toContain("font-variant-numeric: tabular-nums lining-nums;");
    expect(source).toContain("ib-mono jg-money--outflow");
    expect(source).toContain("项目占用资金池合计（−）");
    expect(source).not.toContain("项目占用资金池合计（-）");
    expect(source).not.toMatch(/colKey:\s*"detailText"[^}]*ellipsis:\s*true/);
    expect(source).toContain("ib-pool-detail-text");
  });

  it("shows pending verification KPI and warning banner when opening balances are unverified (0/2)", async () => {
    mockFetchLedger.mockResolvedValueOnce({
      ...sampleLedger,
      physicalTotalBalanceYuan: "0.00",
      physicalAccounts: sampleLedger.physicalAccounts.map((acc) => ({
        ...acc,
        hasOpening: false,
        asOfDate: null,
        confirmedBalanceYuan: null
      })),
      reconciliation: {
        ...sampleLedger.reconciliation,
        physicalTotalBalanceYuan: "0.00",
        sumOfAllInternalPositionsYuan: "0.00",
        reconciliationDiffYuan: "0.00",
        isBalanced: true,
        statusLabel: "总分一致 · 账实严丝合缝"
      }
    });

    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.hasUnverifiedPhysicalAccounts.value).toBe(true);
    expect(bindings.physicalBalanceKpiValue.value).toBe("待核对（已核 0/2 户）");
    expect(bindings.reconciliationBannerTheme.value).toBe("warning");
    expect(bindings.reconciliationBannerTitle.value).not.toContain("账实严丝合缝");
    expect(bindings.reconciliationBannerTitle.value).toContain("已核 0/2 户");
  });

  it("distinguishes historical cutoff before account opening date from genuinely unverified accounts", async () => {
    // 1. Historical cutoff 2026-12-03: company 1 opened 2026-12-01 (verified), public_cash opened 2026-12-05 (not yet opened at cutoff)
    const partialCutoffLedger: InternalBankLedgerResponse = {
      ...sampleLedger,
      asOfDate: "2026-12-03",
      filters: { asOfDate: "2026-12-03", keyword: "", onlyWithPosition: false },
      physicalTotalBalanceYuan: "350000.00",
      physicalAccounts: [
        {
          ...sampleLedger.physicalAccounts[0],
          hasOpening: true,
          asOfDate: "2026-12-01",
          confirmedBalanceYuan: "350000.00"
        },
        {
          ...sampleLedger.physicalAccounts[1],
          hasOpening: false,
          asOfDate: "2026-12-05",
          confirmedBalanceYuan: null
        }
      ],
      reconciliation: {
        ...sampleLedger.reconciliation,
        physicalTotalBalanceYuan: "350000.00",
        sumOfAllInternalPositionsYuan: "350000.00",
        reconciliationDiffYuan: "0.00",
        isBalanced: true,
        statusLabel: "总分一致 · 账实严丝合缝",
        unknownBalanceAccountNames: [],
        diffReasons: []
      }
    };

    expect(
      classifyInternalBankPhysicalAccount(partialCutoffLedger.physicalAccounts[0], partialCutoffLedger)
    ).toBe("verified");
    expect(
      classifyInternalBankPhysicalAccount(partialCutoffLedger.physicalAccounts[1], partialCutoffLedger)
    ).toBe("not_yet_opened_at_cutoff");
    expect(
      formatInternalBankPhysicalBalanceText(partialCutoffLedger.physicalAccounts[1], partialCutoffLedger)
    ).toBe("该日尚未到核对日");

    mockFetchLedger.mockResolvedValueOnce(partialCutoffLedger);
    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.hasUnverifiedPhysicalAccounts.value).toBe(false);
    expect(bindings.physicalBalanceKpiValue.value).toBe("¥350,000.00");
    expect(bindings.physicalBalanceKpiMeta.value).toContain("截至 2026-12-03");
    expect(bindings.physicalBalanceKpiMeta.value).toContain("1/2 个账户");
    expect(bindings.reconciliationBannerTheme.value).toBe("success");
    expect(bindings.reconciliationBannerTitle.value).toBe("总分一致 · 账实严丝合缝");
    expect(bindings.cutoffExclusionNote.value).toContain("公共现金");

    // 2. Historical cutoff 2026-11-30 before ALL accounts opened: still balanced & not falsely flagged unverified
    const allPreOpeningSummary = summarizeInternalBankPhysicalAccounts({
      ...partialCutoffLedger,
      asOfDate: "2026-11-30",
      filters: { asOfDate: "2026-11-30", keyword: "", onlyWithPosition: false },
      physicalTotalBalanceYuan: "0.00",
      physicalAccounts: [
        {
          ...sampleLedger.physicalAccounts[0],
          hasOpening: false,
          asOfDate: "2026-12-01",
          confirmedBalanceYuan: null
        },
        {
          ...sampleLedger.physicalAccounts[1],
          hasOpening: false,
          asOfDate: "2026-12-05",
          confirmedBalanceYuan: null
        }
      ]
    });
    expect(allPreOpeningSummary.hasUnverifiedAccounts).toBe(false);
    expect(allPreOpeningSummary.kpiValue).toBe("¥0.00");
    expect(allPreOpeningSummary.bannerTheme).toBe("success");
    expect(allPreOpeningSummary.notYetOpenedCount).toBe(2);

    // 3. Mixed historical cutoff with a genuinely unverified account (marked in unknownBalanceAccountNames, even with a later asOfDate): MUST still warn!
    const mixedUnverifiedLedger: InternalBankLedgerResponse = {
      ...partialCutoffLedger,
      physicalAccounts: [
        partialCutoffLedger.physicalAccounts[0],
        partialCutoffLedger.physicalAccounts[1],
        {
          scopeKey: "company:co-unknown",
          accountName: "待核对建设公司",
          accountKind: "company",
          companyEntityId: "co-unknown",
          active: true,
          hasOpening: false,
          asOfDate: "2026-12-05",
          confirmedBalanceYuan: null,
          heldTransferAmountYuan: "0.00",
          custodianLabel: "财务"
        }
      ],
      reconciliation: {
        ...partialCutoffLedger.reconciliation,
        isBalanced: false,
        unknownBalanceAccountNames: ["待核对建设公司"],
        statusLabel: "存在 1 个未核对余额账户，暂不可判定总分一致"
      }
    };
    const mixedSummary = summarizeInternalBankPhysicalAccounts(mixedUnverifiedLedger);
    expect(
      classifyInternalBankPhysicalAccount(mixedUnverifiedLedger.physicalAccounts[2], mixedUnverifiedLedger)
    ).toBe("unverified");
    expect(
      formatInternalBankPhysicalBalanceText(mixedUnverifiedLedger.physicalAccounts[2], mixedUnverifiedLedger)
    ).toBe("余额未知（待核对）");
    expect(mixedSummary.hasUnverifiedAccounts).toBe(true);
    expect(mixedSummary.verifiedCount).toBe(1);
    expect(mixedSummary.applicableCount).toBe(2);
    expect(mixedSummary.notYetOpenedCount).toBe(1);
    expect(mixedSummary.kpiValue).toBe("待核对（已核 1/2 户）");
    expect(mixedSummary.bannerTheme).toBe("warning");
    expect(mixedSummary.bannerTitle).toContain("已核 1/2 户");
  });

  it("binds mobile project card badge strictly to comprehensive position sign (not period net position)", () => {
    // Project has +500w opening, -10w period net (deficit), so +490w comprehensive (surplus)
    const positiveComprehensiveRow: InternalBankProjectPositionItem = {
      ...sampleLedger.projects[0],
      openingAttributedYuan: "5000000.00",
      inflowYuan: "0.00",
      outflowYuan: "100000.00",
      netPositionYuan: "-100000.00",
      netPositionStatus: "deficit",
      netPositionStatusLabel: "占用资金池（-）",
      comprehensivePositionYuan: "4900000.00",
      comprehensivePositionStatus: "surplus",
      comprehensivePositionStatusLabel: "存池结余（+）"
    };

    expect(resolveInternalBankComprehensiveBadge(positiveComprehensiveRow)).toEqual({
      status: "surplus",
      label: "存池结余（+）",
      theme: "success"
    });

    expect(
      resolveInternalBankComprehensiveBadge({
        ...positiveComprehensiveRow,
        comprehensivePositionYuan: "-200000.00",
        comprehensivePositionStatus: "deficit",
        comprehensivePositionStatusLabel: "占用资金池（-）"
      })
    ).toEqual({
      status: "deficit",
      label: "占用资金池（−）",
      theme: "danger"
    });

    expect(
      resolveInternalBankComprehensiveBadge({
        ...positiveComprehensiveRow,
        comprehensivePositionYuan: "0.00",
        comprehensivePositionStatus: "balanced",
        comprehensivePositionStatusLabel: "收支平衡"
      })
    ).toEqual({
      status: "balanced",
      label: "收支平衡",
      theme: "default"
    });

    // Even if status metadata disagrees with comprehensivePositionYuan, sign consistency wins
    expect(
      resolveInternalBankComprehensiveBadge({
        ...positiveComprehensiveRow,
        comprehensivePositionYuan: "4900000.00",
        comprehensivePositionStatus: "deficit",
        comprehensivePositionStatusLabel: "占用资金池（-）"
      })
    ).toEqual({
      status: "surplus",
      label: "存池结余（+）",
      theme: "success"
    });

    // Template guard: mobile project card must use resolveInternalBankComprehensiveBadge and never period net status
    const source = readFileSync(
      new URL("./InternalBankLedgerPage.vue", import.meta.url),
      "utf8"
    );
    const mobileCardBlock = source.slice(
      source.indexOf('v-for="row in displayedProjects"'),
      source.indexOf('amount-label="综合净头寸（含期初）"')
    );
    expect(mobileCardBlock).toContain("resolveInternalBankComprehensiveBadge(row).label");
    expect(mobileCardBlock).toContain("resolveInternalBankComprehensiveBadge(row).theme");
    expect(mobileCardBlock).not.toContain("netPositionStatusLabel");
    expect(mobileCardBlock).not.toContain("netPositionStatus");
  });

  it("refreshes expanded project flows when asOfDate changes and ignores stale out-of-order responses", async () => {
    const flowsDec05: InternalBankProjectFlowsResponse = {
      ...sampleFlows,
      asOfDate: "2026-12-05",
      totalCount: 1,
      flows: [{ ...sampleFlows.flows[0], id: "flow-dec05", occurredDate: "2026-12-05" }]
    };
    const flowsDec01: InternalBankProjectFlowsResponse = {
      ...sampleFlows,
      asOfDate: "2026-12-01",
      totalCount: 1,
      flows: [{ ...sampleFlows.flows[0], id: "flow-dec01", occurredDate: "2026-12-01" }]
    };
    const flowsDec10: InternalBankProjectFlowsResponse = {
      ...sampleFlows,
      asOfDate: "2026-12-10",
      totalCount: 1,
      flows: [{ ...sampleFlows.flows[0], id: "flow-dec10", occurredDate: "2026-12-10" }]
    };

    let resolveSlowDec01!: (value: InternalBankProjectFlowsResponse) => void;
    const slowDec01Promise = new Promise<InternalBankProjectFlowsResponse>((resolve) => {
      resolveSlowDec01 = resolve;
    });

    mockFetchLedger.mockResolvedValue(sampleLedger);
    mockFetchFlows
      .mockResolvedValueOnce(sampleFlows) // initial openProjectFlows (live)
      .mockResolvedValueOnce(flowsDec05) // date change -> 2026-12-05
      .mockImplementationOnce(() => slowDec01Promise) // slow 2026-12-01
      .mockResolvedValueOnce(flowsDec10) // fast 2026-12-10
      .mockResolvedValueOnce(sampleFlows); // reset back to live

    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Open project A flows in live mode
    await bindings.openProjectFlows(sampleLedger.projects[0]);
    expect(mockFetchFlows).toHaveBeenLastCalledWith("proj-a", undefined);
    expect(bindings.projectFlows.value?.asOfDate).toBeNull();

    // Switch asOfDate to 2026-12-05 and reload ledger (simulates <t-date-picker v-model + @change>)
    bindings.filters.asOfDate = "2026-12-05";
    await bindings.loadLedger();
    await nextTick();
    expect(mockFetchFlows).toHaveBeenCalledTimes(2);
    expect(mockFetchFlows).toHaveBeenLastCalledWith("proj-a", "2026-12-05");
    expect(bindings.projectFlows.value?.asOfDate).toBe("2026-12-05");
    expect(bindings.projectFlows.value?.flows[0].id).toBe("flow-dec05");

    // Race test: switch to slow 2026-12-01, then quickly to fast 2026-12-10
    bindings.filters.asOfDate = "2026-12-01";
    await nextTick();
    expect(mockFetchFlows).toHaveBeenCalledTimes(3);
    expect(mockFetchFlows).toHaveBeenLastCalledWith("proj-a", "2026-12-01");

    bindings.filters.asOfDate = "2026-12-10";
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockFetchFlows).toHaveBeenCalledTimes(4);
    expect(mockFetchFlows).toHaveBeenLastCalledWith("proj-a", "2026-12-10");
    expect(bindings.projectFlows.value?.asOfDate).toBe("2026-12-10");
    expect(bindings.projectFlows.value?.flows[0].id).toBe("flow-dec10");

    // Now the older slow 2026-12-01 response arrives late: MUST be ignored!
    resolveSlowDec01(flowsDec01);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bindings.projectFlows.value?.asOfDate).toBe("2026-12-10");
    expect(bindings.projectFlows.value?.flows[0].id).toBe("flow-dec10");

    // Reset filters clears asOfDate and refreshes expanded flows back to live
    bindings.handleResetFilters();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockFetchFlows).toHaveBeenCalledTimes(5);
    expect(mockFetchFlows).toHaveBeenLastCalledWith("proj-a", undefined);
    expect(bindings.projectFlows.value?.asOfDate).toBeNull();

    // Closing the flow panel while a flow request is still in-flight discards the stale response
    let resolveAfterClose!: (value: InternalBankProjectFlowsResponse) => void;
    mockFetchFlows.mockImplementationOnce(
      () =>
        new Promise<InternalBankProjectFlowsResponse>((resolve) => {
          resolveAfterClose = resolve;
        })
    );
    bindings.filters.asOfDate = "2026-12-08";
    await nextTick();
    expect(mockFetchFlows).toHaveBeenCalledTimes(6);
    bindings.closeProjectFlows();
    expect(bindings.flowPanelVisible.value).toBe(false);
    expect(bindings.flowsLoading.value).toBe(false);
    resolveAfterClose(flowsDec05);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bindings.projectFlows.value).toBeNull();
  });

  it("falls back surplusProjectCount/deficitProjectCount to 0 when missing and hides redundant search button on mobile", async () => {
    const missingCountsLedger = {
      ...sampleLedger,
      surplusProjectCount: undefined as unknown as number,
      deficitProjectCount: null as unknown as number
    };
    mockFetchLedger.mockResolvedValueOnce(missingCountsLedger);

    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings & {
        surplusProjectCount: Ref<number>;
        deficitProjectCount: Ref<number>;
      };
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.surplusProjectCount.value).toBe(0);
    expect(bindings.deficitProjectCount.value).toBe(0);

    const source = readFileSync(
      new URL("./InternalBankLedgerPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain(':show-search-button="!isCompact"');
    expect(source).toContain("共 {{ surplusProjectCount }} 个项目当前在集团资金池有结余");
    expect(source).toContain("共 {{ deficitProjectCount }} 个项目当前占用资金池（后续回款自动冲抵）");
  });

  it("summarizes displayed project positions accurately and aligns KPI/export/banner when focused by projectId (PR-3B)", async () => {
    const posSummary = summarizeInternalBankProjectPositions([
      { comprehensivePositionYuan: "-200000.1234" },
      { comprehensivePositionYuan: "400000.50" },
      { comprehensivePositionYuan: "0.00" }
    ]);
    expect(posSummary).toEqual({
      projectCount: 3,
      surplusProjectCount: 1,
      surplusTotalYuan: "400000.50",
      deficitProjectCount: 1,
      deficitTotalYuan: "200000.1234"
    });

    mockFetchLedger.mockResolvedValueOnce(sampleLedger);
    mockFetchFlows.mockResolvedValueOnce(sampleFlows);
    mockExportExcel.mockResolvedValueOnce({ fileName: "internal-bank-JGXM-A.xlsx" });

    const component = InternalBankLedgerPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => SetupBindings & {
        routeProjectId: Ref<string>;
        isProjectFocused: Ref<boolean>;
        focusedProjectBanner: Ref<{ title: string; message: string } | null>;
        surplusProjectCount: Ref<number>;
        surplusTotalYuan: Ref<string>;
        deficitProjectCount: Ref<number>;
        deficitTotalYuan: Ref<string>;
        handleExportExcel: () => Promise<void>;
        clearRouteProjectFilter: () => void;
      };
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Focus single deficit project proj-a
    bindings.routeProjectId.value = "proj-a";
    await nextTick();

    expect(bindings.isProjectFocused.value).toBe(true);
    expect(bindings.focusedProjectBanner.value?.title).toContain("项目A（JGXM-A）");
    expect(bindings.surplusProjectCount.value).toBe(0);
    expect(bindings.surplusTotalYuan.value).toBe("0.00");
    expect(bindings.deficitProjectCount.value).toBe(1);
    expect(bindings.deficitTotalYuan.value).toBe("200000.00");

    await bindings.handleExportExcel();
    expect(mockExportExcel).toHaveBeenCalledWith({
      asOfDate: undefined,
      keyword: "JGXM-A",
      onlyWithPosition: false
    });

    // Clear project filter restores full-pool project KPIs
    bindings.clearRouteProjectFilter();
    await nextTick();
    expect(bindings.isProjectFocused.value).toBe(false);
    expect(bindings.focusedProjectBanner.value).toBeNull();
    expect(bindings.surplusProjectCount.value).toBe(1);
    expect(bindings.surplusTotalYuan.value).toBe("400000.00");
    expect(bindings.deficitProjectCount.value).toBe(1);
    expect(bindings.deficitTotalYuan.value).toBe("200000.00");
  });
});
