import { readFileSync } from "node:fs";
import { effectScope, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InternalBankLedgerResponse,
  InternalBankProjectFlowsResponse,
  InternalBankProjectPositionItem
} from "../../api/internal-bank.api";
import { webAdminRoutes } from "../../routes/route-records";
import {
  buildPoolComponentBreakdownRows,
  formatInternalBankAmount,
  formatInternalBankAmountTitle,
  formatInternalBankStatusLabel,
  internalBankAmountClass,
  internalBankStatusTagTheme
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
  ledger: Ref<InternalBankLedgerResponse | null>;
  flowPanelVisible: Ref<boolean>;
  projectFlows: Ref<InternalBankProjectFlowsResponse | null>;
  hasUnverifiedPhysicalAccounts: Ref<boolean>;
  physicalBalanceKpiValue: Ref<string>;
  reconciliationBannerTheme: Ref<"success" | "warning">;
  reconciliationBannerTitle: Ref<string>;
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
});
