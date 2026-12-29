import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { effectScope, nextTick, reactive, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationQuery } from "vue-router";
import type { ProjectsOverviewComparisonResponse } from "../../api/finance-reports.api";
import {
  buildCompanyMatrixGridRows,
  buildFinanceReportTabSwitchQuery,
  buildOverheadPeriodDateRange,
  buildOverheadYearOptions,
  buildReportDrilldownQuery,
  findPairDirectedBreakdown,
  formatNetPairHeadline,
  formatReportYuan,
  formatReportYuanTitle,
  internalBankPositionTag,
  isNegativeYuan,
  isNonZeroYuan,
  normalizeFinanceReportTab,
  reportAmountToneClass,
  reportExpenseToneClass,
  reportPayableToneClass,
  resolveCounterpartyPayableAndRetention,
  resolveFocusedProjectBannerInfo,
  resolveReportDrilldownTarget,
  sumReportYuanStrings,
  summarizeRegisteredBalances,
  type FinanceReportTabKey
} from "./finance-reports.helpers";
import FinanceReportsHubPage from "./FinanceReportsHubPage.vue";
import ProjectsOverviewComparisonTab from "./components/ProjectsOverviewComparisonTab.vue";

const { mockApiFetch, mockRouterState } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockRouterState: {
    route: null as { path: string; query: LocationQuery; hash: string } | null,
    replace: vi.fn(),
    resolve: vi.fn(() => ({ matched: [{ meta: { accessMode: "authenticated_any" } }] }))
  }
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  useSSRContext: () => ({ modules: new Set<string>() }),
  onMounted: (fn: () => void) => {
    fn();
  }
}));

vi.mock("vue-router", async (original) => ({
  ...(await original<typeof import("vue-router")>()),
  useRoute: () => mockRouterState.route,
  useRouter: () => ({
    replace: mockRouterState.replace,
    resolve: mockRouterState.resolve
  })
}));

vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

function readLocal(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

describe("finance-reports helpers", () => {
  it("normalizes tab query parameter with safe fallback", () => {
    expect(normalizeFinanceReportTab("counterparties")).toBe("counterparties");
    expect(normalizeFinanceReportTab("projects")).toBe("projects");
    expect(normalizeFinanceReportTab("companies")).toBe("companies");
    expect(normalizeFinanceReportTab("overhead")).toBe("overhead");
    expect(normalizeFinanceReportTab("  projects  ")).toBe("projects");
    expect(normalizeFinanceReportTab("unknown")).toBe("counterparties");
    expect(normalizeFinanceReportTab(undefined)).toBe("counterparties");
  });

  it("formats yuan amounts, signs, sub-cent precision, BigInt precision, and tone classes accurately", () => {
    expect(formatReportYuan("123456.7")).toBe("¥123,456.70");
    expect(formatReportYuan("-9800.5")).toBe("−¥9,800.50");
    expect(formatReportYuan("500", { signed: true })).toBe("+¥500.00");
    expect(formatReportYuan("0.00", { signed: true })).toBe("¥0.00");
    expect(formatReportYuan("-0.0000")).toBe("¥0.00");
    expect(formatReportYuan(null)).toBe("—");

    // BigInt lossless formatting beyond Number.MAX_SAFE_INTEGER
    expect(formatReportYuan("9007199254740993.12")).toBe("¥9,007,199,254,740,993.12");
    expect(formatReportYuan("-9007199254740993.1234")).toBe("≈−¥9,007,199,254,740,993.12");

    // 4-decimal sub-cent precision displays ≈ instead of silent rounding, while .xx00 stays clean
    expect(formatReportYuan("1234.5600")).toBe("¥1,234.56");
    expect(formatReportYuan("1234.5678")).toBe("≈¥1,234.57");
    expect(formatReportYuan("-25.5001")).toBe("≈−¥25.50");
    expect(formatReportYuan("500.1234", { signed: true })).toBe("≈+¥500.12");
    expect(formatReportYuan("0.0049")).toBe("≈¥0.00");
    expect(formatReportYuan("-0.0049")).toBe("≈¥0.00");
    expect(formatReportYuan("1234.5678", { exact: true })).toBe("¥1,234.5678");
    expect(formatReportYuan("-25.5001", { exact: true })).toBe("−¥25.5001");
    expect(formatReportYuanTitle("1234.5678")).toBe("精确金额：¥1,234.5678");
    expect(formatReportYuanTitle("-25.5001")).toBe("精确金额：−¥25.5001");
    expect(formatReportYuanTitle("1234.5600")).toBeUndefined();

    expect(isNonZeroYuan("0.0035")).toBe(true);
    expect(isNonZeroYuan("-0.0000")).toBe(false);
    expect(isNegativeYuan("-0.01")).toBe(true);
    expect(isNegativeYuan("-0.0000")).toBe(false);
    expect(isNegativeYuan("100.00")).toBe(false);

    expect(reportAmountToneClass("100.00")).toBe("fr-amount--positive");
    expect(reportAmountToneClass("-100.00")).toBe("fr-amount--negative");
    expect(reportAmountToneClass("100.00", { invert: true })).toBe("fr-amount--negative");
    expect(reportAmountToneClass("0.00")).toBe("fr-amount--neutral");

    // Visual de-noising: routine payable & routine expense stay primary ink; only overpaid/loss goes red
    expect(reportPayableToneClass("50000.00")).toBe("jg-money--outflow");
    expect(reportPayableToneClass("-500.00")).toBe("fr-amount--negative");
    expect(reportPayableToneClass("0.00")).toBe("fr-amount--neutral");
    expect(reportExpenseToneClass("12000.00")).toBe("jg-money--outflow");
    expect(reportExpenseToneClass("-3000.00")).toBe("fr-amount--positive");
    expect(reportExpenseToneClass("0.00")).toBe("fr-amount--muted");

    expect(internalBankPositionTag("25000.00")).toEqual({ label: "存池结余", theme: "success" });
    expect(internalBankPositionTag("-12000.00")).toEqual({ label: "占用资金池", theme: "danger" });
    expect(internalBankPositionTag("0.00")).toEqual({ label: "资金持平", theme: "default" });
  });

  it("builds N×N inter-company matrix grid and net settlement suggestions", () => {
    const companies = [
      {
        companyId: "c-a",
        companyName: "甲公司",
        registeredBalanceYuan: "500000.00",
        asOfDate: "2026-12-18",
        confirmedRevenueYuan: "1000000.00",
        confirmedCostYuan: "800000.00",
        operatingProfitYuan: "200000.00",
        unpaidPayableYuan: "50000.00",
        invoicedYuan: "750000.00",
        uninvoicedYuan: "50000.00",
        netInterCompanyReceivableYuan: "120000.00"
      },
      {
        companyId: "c-b",
        companyName: "乙公司",
        registeredBalanceYuan: "200000.00",
        asOfDate: "2026-12-18",
        confirmedRevenueYuan: "600000.00",
        confirmedCostYuan: "500000.00",
        operatingProfitYuan: "100000.00",
        unpaidPayableYuan: "20000.00",
        invoicedYuan: "480000.00",
        uninvoicedYuan: "20000.00",
        netInterCompanyReceivableYuan: "-120000.00"
      }
    ];
    const matrix = [
      {
        debtorCompanyId: "c-b",
        debtorCompanyName: "乙公司",
        creditorCompanyId: "c-a",
        creditorCompanyName: "甲公司",
        transferLoanYuan: "100000.00",
        proxyPaymentYuan: "30000.00",
        outboundLoanOffsetYuan: "20000.00",
        totalDebtYuan: "150000.00"
      },
      {
        debtorCompanyId: "c-a",
        debtorCompanyName: "甲公司",
        creditorCompanyId: "c-b",
        creditorCompanyName: "乙公司",
        transferLoanYuan: "30000.00",
        proxyPaymentYuan: "0.00",
        outboundLoanOffsetYuan: "0.00",
        totalDebtYuan: "30000.00"
      }
    ];
    const pair = {
      companyAId: "c-a",
      companyAName: "甲公司",
      companyBId: "c-b",
      companyBName: "乙公司",
      aOwesBYuan: "30000.00",
      bOwesAYuan: "150000.00",
      netDebtorCompanyId: "c-b",
      netDebtorCompanyName: "乙公司",
      netCreditorCompanyId: "c-a",
      netCreditorCompanyName: "甲公司",
      netAmountYuan: "120000.00"
    };

    const grid = buildCompanyMatrixGridRows(companies, matrix);
    expect(grid).toHaveLength(2);
    expect(grid[0].cells["c-a"]).toBeNull();
    expect(grid[0].cells["c-b"]?.totalDebtYuan).toBe("30000.00");
    expect(grid[1].cells["c-a"]?.totalDebtYuan).toBe("150000.00");
    expect(grid[1].cells["c-b"]).toBeNull();

    expect(formatNetPairHeadline(pair)).toBe("乙公司 净欠 甲公司 ¥120,000.00");
    expect(
      formatNetPairHeadline({
        ...pair,
        netDebtorCompanyId: null,
        netDebtorCompanyName: null,
        netCreditorCompanyId: null,
        netCreditorCompanyName: null,
        netAmountYuan: "0.00"
      })
    ).toBe("甲公司 与 乙公司 往来已结清");

    const breakdown = findPairDirectedBreakdown(pair, matrix);
    expect(breakdown.aToB?.transferLoanYuan).toBe("30000.00");
    expect(breakdown.bToA?.proxyPaymentYuan).toBe("30000.00");
    expect(buildOverheadYearOptions(2026)[0]).toEqual({ label: "2027 年", value: 2027 });
  });

  it("computes overhead period ranges, canonical drilldown queries, and exact yuan sums", () => {
    expect(buildOverheadPeriodDateRange(2026, "")).toEqual({
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31"
    });
    expect(buildOverheadPeriodDateRange(2024, 2)).toEqual({
      dateFrom: "2024-02-01",
      dateTo: "2024-02-29"
    });
    expect(
      buildReportDrilldownQuery({
        projectId: "proj-1",
        project: "legacy-ignored",
        q: "  钢筋 ",
        empty: "   ",
        missing: undefined
      })
    ).toEqual({ projectId: "proj-1", q: "钢筋" });
    expect(sumReportYuanStrings(["¥1,000.10", "250.25", "-50.35", null])).toBe("1200.00");
    expect(sumReportYuanStrings(["1.234", "2.345"])).toBe("3.579");
    expect(sumReportYuanStrings(["1.005", "1.005"])).toBe("2.01");
    expect(sumReportYuanStrings(["10.1234", "0.0066"])).toBe("10.13");
    expect(sumReportYuanStrings(["0.0012", "0.0023"])).toBe("0.0035");
    expect(sumReportYuanStrings(["+100.5", "-20.255"])).toBe("80.245");
  });

  it("summarizes registered balances without masking pending null values as complete totals", () => {
    expect(summarizeRegisteredBalances(["1000.10", "200.25"])).toEqual({
      verifiedCount: 2,
      pendingCount: 0,
      totalCount: 2,
      totalYuan: "1200.35",
      displayValue: "¥1,200.35",
      statusNote: null
    });
    expect(summarizeRegisteredBalances(["1000.10", null, "200.25", ""])).toEqual({
      verifiedCount: 2,
      pendingCount: 2,
      totalCount: 4,
      totalYuan: "1200.35",
      displayValue: "¥1,200.35",
      statusNote: "部分已核对（含 2 项待核对）"
    });
    expect(summarizeRegisteredBalances([null, undefined, "   "])).toEqual({
      verifiedCount: 0,
      pendingCount: 3,
      totalCount: 3,
      totalYuan: null,
      displayValue: "待核对",
      statusNote: "共 3 项待核对"
    });
    expect(summarizeRegisteredBalances([])).toEqual({
      verifiedCount: 0,
      pendingCount: 0,
      totalCount: 0,
      totalYuan: "0.00",
      displayValue: "¥0.00",
      statusNote: null
    });
  });
});

describe("FinanceReportsHubPage and 4 report tabs structure & UI governance", () => {
  const hubSource = readLocal("./FinanceReportsHubPage.vue");
  const counterpartiesSource = readLocal("./components/CounterpartyGlobalLedgerTab.vue");
  const projectsSource = readLocal("./components/ProjectsOverviewComparisonTab.vue");
  const companiesSource = readLocal("./components/CompaniesMatrixTab.vue");
  const overheadSource = readLocal("./components/CompanyOverheadTab.vue");

  const allSources = [
    ["FinanceReportsHubPage.vue", hubSource],
    ["CounterpartyGlobalLedgerTab.vue", counterpartiesSource],
    ["ProjectsOverviewComparisonTab.vue", projectsSource],
    ["CompaniesMatrixTab.vue", companiesSource],
    ["CompanyOverheadTab.vue", overheadSource]
  ] as const;

  it("enforces TDesign-only controls, no drawers, and token-only styling across all report components", () => {
    for (const [name, source] of allSources) {
      expect(source, `${name} must not use native button`).not.toMatch(/<button\b/i);
      expect(source, `${name} must not use native select`).not.toMatch(/<select\b/i);
      expect(source, `${name} must not use native table`).not.toMatch(/<table\b/i);
      expect(source, `${name} must not use forbidden t-drawer`).not.toMatch(/<t-drawer\b/i);
      expect(source, `${name} must not hardcode hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(source, `${name} must not hardcode rgb colors`).not.toMatch(/\brgba?\s*\(/i);
    }
  });

  it("wires all 4 tabs, URL query sync, and the 5th internal-bank shortcut card", () => {
    expect(hubSource).toContain("<JgWorkbenchShell");
    expect(hubSource).toContain("/资金账户/内部银行总表");
    expect(hubSource).toContain("route.query.tab");
    expect(hubSource).toContain("router.replace");
    expect(hubSource).toContain("<CounterpartyGlobalLedgerTab");
    expect(hubSource).toContain("<ProjectsOverviewComparisonTab");
    expect(hubSource).toContain("<CompaniesMatrixTab");
    expect(hubSource).toContain("<CompanyOverheadTab");
  });

  it("exposes Excel export, drill-down dialog, project jump links, and original document links", () => {
    expect(counterpartiesSource).toContain("exportCounterpartyGlobalLedgerExcel");
    expect(counterpartiesSource).toContain("fetchCounterpartyGlobalDetail");
    expect(counterpartiesSource).toContain("<t-dialog");
    expect(projectsSource).toContain("exportProjectsOverviewComparisonExcel");
    expect(projectsSource).toContain("path: '/项目经营'");
    expect(projectsSource).toContain("数据待补充");
    expect(companiesSource).toContain("exportCompaniesMatrixExcel");
    expect(companiesSource).toContain("法人间净欠款结算建议");
    expect(overheadSource).toContain("exportCompanyOverheadExcel");
    expect(overheadSource).toContain("safeDetailPath");
  });

  it("uses nowrap sans tabular-nums >=164px money columns and muted zero bad-debt styling", () => {
    for (const tabSource of [counterpartiesSource, projectsSource, companiesSource, overheadSource]) {
      expect(tabSource).toContain("font-family: var(--jg-font-family-sans);");
      expect(tabSource).toContain("font-variant-numeric: tabular-nums lining-nums;");
      expect(tabSource).toContain("white-space: nowrap;");
      expect(tabSource).not.toContain("font-family: var(--jg-font-family-mono);");
    }
    expect(counterpartiesSource).toContain('{ colKey: "contractAmountYuan", title: "总签约额", width: 164');
    expect(overheadSource).toContain(
      'isNonZeroYuan(s.badDebtLossYuan) ? "fr-amount--negative" : "fr-amount--muted"'
    );
  });

  it("wires useUrlTableQuery on filterable tabs and clickable RouterLink KPI drill-downs across all 4 tabs", () => {
    for (const tabSource of [counterpartiesSource, projectsSource, overheadSource]) {
      expect(tabSource).toContain("useUrlTableQuery");
    }
    for (const tabSource of [counterpartiesSource, projectsSource, companiesSource, overheadSource]) {
      expect(tabSource).toContain("<RouterLink");
      expect(tabSource).toContain("fr-kpi-card--interactive");
      expect(tabSource).toContain("fr-kpi-card__arrow");
      expect(tabSource).toContain("var(--jg-duration-fast)");
      expect(tabSource).not.toContain("--jg-motion-fast");
    }
    expect(counterpartiesSource).toContain("全部往来");
    expect(projectsSource).toContain("applyModePreset");
    expect(overheadSource).toContain("本月");
    expect(overheadSource).toContain("重置筛选");
  });

  it("enforces Owner Decisions 1 & 4 and Tab1-Tab4 UI reconciliation rules", () => {
    // Owner Decision 1: remove redundant "应付款总额" KPI card and display explicit formula on "应付未付合计"
    const summaryCardsBlock = counterpartiesSource.slice(
      counterpartiesSource.indexOf("const summaryCards"),
      counterpartiesSource.indexOf("const ledgerColumns")
    );
    expect(summaryCardsBlock).not.toContain('label: "应付款总额"');
    expect(summaryCardsBlock).toContain("= 累计结算 − 质保金扣留 − 累计已付");

    // Owner Decision 4: open temp advances, procurement unpaid, renamed supplier pre-deposit, cumulative invoiced
    expect(counterpartiesSource).toContain('label: "待补合同暂付款（未转挂）"');
    expect(counterpartiesSource).toContain('label: "采购应付未付"');
    expect(counterpartiesSource).toContain('label: "供应商多付预存余额"');
    expect(counterpartiesSource).not.toContain('label: "零星采购余额"');
    expect(counterpartiesSource).toContain('label: "累计已收票"');
    expect(counterpartiesSource).toContain("/借款总台账/补录已出借/");
    expect(counterpartiesSource).toContain("projectId: projectIdFilter.value.trim() || undefined");

    // Tab2: OPS-13/14 null rendering, internal bank opening attributed, locked funds, corrected drilldowns
    expect(projectsSource).toContain("待核定");
    expect(projectsSource).toContain("internalBankOpeningAttributedYuan");
    expect(projectsSource).toContain("totalLockedFundsYuan");

    // Tab3: no fake projectId pass-through, exposes nonOperatingIncomeYuan & companyAdvanceYuan
    expect(companiesSource).not.toContain("projectIdFilter");
    expect(companiesSource).not.toContain("projectId:");
    expect(companiesSource).toContain("nonOperatingIncomeYuan");
    expect(companiesSource).toContain("companyAdvanceYuan");

    // Tab4: clarifies reimbursement vs history/backfill and explains 200-item UI vs full Excel export
    expect(overheadSource).toContain("日常报销与历史/补录费用");
    expect(overheadSource).toContain("最近 200 条");
    expect(overheadSource).toContain("全量");
  });

  it("exposes payable and retention columns in counterparty ledger & guards drilldowns by role", () => {
    expect(counterpartiesSource).toContain('{ colKey: "retentionWithheldYuan", title: "质保金扣留"');
    expect(counterpartiesSource).toContain('{ colKey: "payableYuan", title: "应付款总额"');
    expect(
      resolveCounterpartyPayableAndRetention({
        settledYuan: "100000.00",
        retentionWithheldYuan: "5000.00"
      })
    ).toEqual({
      payableYuan: "95000.00",
      retentionWithheldYuan: "5000.00"
    });
    expect(
      resolveCounterpartyPayableAndRetention({
        settledYuan: "100000.00",
        payableYuan: "92000.00"
      })
    ).toEqual({
      payableYuan: "92000.00",
      retentionWithheldYuan: "8000.00"
    });

    const fakeRouter = {
      resolve(to: unknown) {
        const path = typeof to === "string" ? to : (to as { path?: string })?.path ?? "";
        if (path === "/资金账户") {
          return {
            matched: [
              {
                meta: {
                  accessMode: "role_scoped",
                  requiredGlobalRoleKeys: ["chairman", "finance_director", "finance_staff"]
                }
              }
            ]
          };
        }
        if (path === "/全局发票与清分分配") {
          return {
            matched: [
              {
                meta: {
                  accessMode: "role_scoped",
                  requiredGlobalRoleKeys: ["chairman", "finance_director", "finance_accountant"]
                }
              }
            ]
          };
        }
        if (path === "/资金账户/内部银行总表") {
          return {
            matched: [
              {
                meta: {
                  accessMode: "role_scoped",
                  requiredGlobalRoleKeys: ["chairman", "general_manager", "deputy_general_manager"]
                }
              }
            ]
          };
        }
        return { matched: [{ meta: { accessMode: "authenticated_any" } }] };
      }
    };

    const gmFundTarget = resolveReportDrilldownTarget({
      router: fakeRouter as never,
      userRoles: { roleKeys: ["general_manager"], globalRoleKeys: ["general_manager"] },
      to: { path: "/资金账户" },
      hint: "查看资金账户",
      fallbackTo: { path: "/资金账户/内部银行总表" },
      fallbackHint: "查看内部银行"
    });
    expect(gmFundTarget).toEqual({
      to: { path: "/资金账户/内部银行总表" },
      hint: "查看内部银行"
    });

    const dgmInvoiceTarget = resolveReportDrilldownTarget({
      router: fakeRouter as never,
      userRoles: { roleKeys: ["deputy_general_manager"], globalRoleKeys: ["deputy_general_manager"] },
      to: { path: "/全局发票与清分分配" },
      hint: "核查发票记录",
      fallbackTo: null,
      readonlyHint: "点击下方单位行核对欠票明细"
    });
    expect(dgmInvoiceTarget).toEqual({
      to: null,
      hint: "点击下方单位行核对欠票明细"
    });
  });

  it("prevents pending balance masking, drops unsupported projectId/q drilldowns, and keeps mobile cards same-tab", () => {
    // CompaniesMatrixTab uses summarizeRegisteredBalances and surfaces partial/pending notes
    expect(companiesSource).toContain("summarizeRegisteredBalances");
    expect(companiesSource).not.toContain("sumReportYuanStrings(companies.map((item) => item.registeredBalanceYuan))");
    expect(companiesSource).toContain("fr-kpi-card__meta");

    // CompanyOverheadTab does not bind or forward unsupported projectId, and scopes general procurement drilldown to company_daily
    expect(overheadSource).not.toContain("projectIdFilter");
    expect(overheadSource).not.toContain("projectId:");
    expect(overheadSource).toContain('scope: "company_daily"');

    // CounterpartyGlobalLedgerTab keeps mobile record card actions same-tab
    expect(counterpartiesSource).not.toContain(':primary-action-new-tab="true"');

    // ProjectsOverviewComparisonTab never forwards project keyword as ?q= or misjumps non-op income to overhead tab
    expect(projectsSource).not.toContain("q: filters.keyword");
    expect(projectsSource).not.toContain('tab: "overhead"');
    expect(projectsSource).toContain('tab: "non-operating-income"');
    expect(projectsSource).toContain('fallbackTo: { path: "/项目经营", query: projectQuery }');

    // Target drilldown pages consume dateFrom/dateTo, projectId, and q from URL
    const generalProcurementPage = readLocal("../general-procurement/GeneralProcurementWorkbenchPage.vue");
    expect(generalProcurementPage).toContain('projectId: { type: "string", state: projectFilter, debounceMs: 0 }');
    expect(generalProcurementPage).toContain('dateFrom: { type: "string", state: dateFrom, debounceMs: 0 }');
    expect(generalProcurementPage).toContain('dateTo: { type: "string", state: dateTo, debounceMs: 0 }');

    const businessPartyPage = readLocal("../business-parties/BusinessPartyListPage.vue");
    expect(businessPartyPage).toContain("useUrlQuerySync");
    expect(businessPartyPage).toContain('q: { type: "string", state: query }');
  });

  it("integrates Wave 2 invoice receipt guidance and contract detail drawer invoiced/uninvoiced/retention columns", () => {
    expect(counterpartiesSource).toContain("期初已收票 + 合同收票登记 + 历史发票");
    expect(counterpartiesSource).toContain("点击合同查看或登记收票");
    expect(counterpartiesSource).toContain('{ colKey: "invoicedYuan", title: "已收票"');
    expect(counterpartiesSource).toContain('{ colKey: "uninvoicedYuan", title: "欠票"');
    expect(counterpartiesSource).toContain('{ colKey: "retentionWithheldYuan", title: "质保金扣留"');
    expect(counterpartiesSource).toContain("?tab=funds");
    expect(companiesSource).toContain("期初已收票、合同收票登记及历史项目进项票");
  });

  it("enforces Wave 2A typography unification, visual de-noising, plain business copy, and BigInt money helpers", () => {
    const helpersSource = readLocal("./finance-reports.helpers.ts");
    expect(helpersSource).toContain("../../lib/money");
    expect(helpersSource).not.toContain(".toLocaleString(");

    // Unified 18px desktop KPI values across all 4 tabs; mobile KPI stays clamp(17px, 4.6vw, 20px)
    for (const tabSource of [counterpartiesSource, projectsSource, companiesSource, overheadSource]) {
      expect(tabSource).toContain("font-size: var(--jg-font-size-summary-value);");
      expect(tabSource).not.toContain("font-size: var(--jg-font-size-hero-amount);");
      expect(tabSource).toContain("font-size: clamp(17px, 4.6vw, 20px);");
    }

    // Tab 1 plain business copy for uninvoiced formula & de-noised payable tone
    expect(counterpartiesSource).toContain("已付超已收票差额（不足零按 0 计；含期初与历史发票）");
    expect(counterpartiesSource).not.toContain("max(0, 累计已付");
    expect(counterpartiesSource).toContain("reportPayableToneClass(");

    // Tab 2 neutral meta at 12px tertiary (warning only on warning rows) & uncrowded locked-funds tooltip
    expect(projectsSource).toContain("fr-kpi-card__meta--warning");
    expect(projectsSource).toContain("fr-locked-cell__item");
    expect(projectsSource).toContain("lockedFundsTooltip");
    expect(projectsSource).toContain("reportPayableToneClass(");

    // Tab 3 slash header replacing raw backslash
    expect(companiesSource).toContain('title: "欠款方（行）/ 债权方（列）"');
    expect(companiesSource).not.toContain('title: "欠款方（行） \\\\ 债权方（列）"');
    expect(companiesSource).toContain("reportPayableToneClass(");

    // Tab 4 routine expenses use primary ink (jg-money--outflow), preserving red for bad_debt_loss only
    expect(overheadSource).toContain("reportExpenseToneClass(");
    expect(overheadSource).toContain("row.category === 'bad_debt_loss' ? 'fr-amount--negative' : 'jg-money--outflow'");
    expect(overheadSource).toContain("row.category === 'bad_debt_loss' ? 'risk' : 'outflow'");
  });

  it("isolates per-tab search keywords in buildFinanceReportTabSwitchQuery and formats focused project banner cleanly", () => {
    // Switching from Tab 1 (counterparties) with keyword & scope to Tab 2 (projects) strips q & scope while saving counterparties keyword
    const step1 = buildFinanceReportTabSwitchQuery({
      currentQuery: {
        tab: "counterparties",
        q: "华建建材",
        scope: "all",
        projectId: "proj-1"
      },
      fromTab: "counterparties",
      toTab: "projects",
      savedKeywords: {}
    });
    expect(step1.nextQuery).toEqual({ tab: "projects", projectId: "proj-1" });
    expect(step1.nextSavedKeywords).toEqual({ counterparties: "华建建材" });

    // Switching from Tab 2 (with its own keyword & mode) back to Tab 1 restores Tab 1's keyword & strips mode
    const step2 = buildFinanceReportTabSwitchQuery({
      currentQuery: {
        tab: "projects",
        q: "滨海一期",
        mode: "self_operated_general_contractor",
        projectId: "proj-1"
      },
      fromTab: "projects",
      toTab: "counterparties",
      savedKeywords: step1.nextSavedKeywords
    });
    expect(step2.nextQuery).toEqual({
      tab: "counterparties",
      projectId: "proj-1",
      q: "华建建材"
    });
    expect(step2.nextSavedKeywords).toEqual({
      counterparties: "华建建材",
      projects: "滨海一期"
    });

    // Switching from Tab 1 to Tab 3 (companies) / Tab 4 (overhead) drops q cleanly
    const step3 = buildFinanceReportTabSwitchQuery({
      currentQuery: { tab: "counterparties", q: "华建建材" },
      fromTab: "counterparties",
      toTab: "companies",
      savedKeywords: step2.nextSavedKeywords
    });
    expect(step3.nextQuery).toEqual({ tab: "companies" });

    // Clearing a tab's keyword removes its saved keyword
    const step4 = buildFinanceReportTabSwitchQuery({
      currentQuery: { tab: "counterparties" },
      fromTab: "counterparties",
      toTab: "projects",
      savedKeywords: step3.nextSavedKeywords,
      fromTabKeyword: ""
    });
    expect(step4.nextSavedKeywords).toEqual({ projects: "滨海一期" });
    expect(step4.nextQuery).toEqual({ tab: "projects", q: "滨海一期" });

    // Focused project banner never leaks raw UUIDs
    expect(resolveFocusedProjectBannerInfo("", [])).toBeNull();
    expect(
      resolveFocusedProjectBannerInfo(
        "proj-1",
        [{ projectId: "proj-1", projectCode: "JGXM-001", projectName: "滨海大道一期" }],
        false
      )
    ).toEqual({
      title: "当前已按项目筛选：滨海大道一期（JGXM-001）",
      message:
        "仅展示该项目经营盈亏与现金流数据，点击右侧「查看全部项目」可立即切换回全部项目横向对比。"
    });
    expect(resolveFocusedProjectBannerInfo("proj-uuid-raw", [], true)?.title).toBe(
      "当前已按指定项目筛选"
    );
    expect(resolveFocusedProjectBannerInfo("proj-uuid-raw", [], false)?.title).toBe(
      "当前已按指定项目筛选"
    );
  });
});

describe("FinanceReportsHubPage & ProjectsOverviewComparisonTab runtime interactions", () => {
  let scope: ReturnType<typeof effectScope>;

  function mockJsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  }

  function createProjectsOverviewResponse(
    rows: ProjectsOverviewComparisonResponse["rows"]
  ): ProjectsOverviewComparisonResponse {
    return {
      generatedAt: "2026-12-27T08:00:00.000Z",
      summary: {
        projectCount: rows.length,
        totalOwnerIncomeYuan: "1000000.00",
        totalNonOperatingIncomeYuan: "0.00",
        totalConfirmedCostYuan: "600000.00",
        totalOperatingProfitYuan: "400000.00",
        totalOwnerReceivedYuan: "800000.00",
        totalAffiliateRetainedYuan: "0.00",
        totalExternalPaidYuan: "500000.00",
        totalUnpaidPayableYuan: "100000.00",
        totalInternalBankNetPositionYuan: "300000.00"
      },
      rows
    };
  }

  beforeEach(() => {
    mockApiFetch.mockReset();
    mockRouterState.replace.mockReset();
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
  });

  it("isolates search keywords across tab switches in FinanceReportsHubPage without leaking q into the next tab", async () => {
    const route = reactive({
      path: "/财务报表中心",
      query: {
        tab: "counterparties",
        q: "华建建材",
        scope: "all",
        projectId: "proj-1"
      } as LocationQuery,
      hash: ""
    });
    mockRouterState.route = route;
    mockRouterState.replace.mockImplementation((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    type HubBindings = {
      activeTab: Ref<FinanceReportTabKey>;
      handleTabChange: (next: string | number) => Promise<void>;
      handleTabKeywordChange: (tab: FinanceReportTabKey, keyword: string) => void;
    };
    const component = FinanceReportsHubPage as unknown as {
      setup: (props: Record<string, never>, ctx: { expose: () => void; emit: () => void }) => HubBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;

    expect(bindings.activeTab.value).toBe("counterparties");

    // Switch to Tab 2 (projects): counterparties keyword & scope must NOT leak into projects query
    await bindings.handleTabChange("projects");
    await nextTick();
    expect(bindings.activeTab.value).toBe("projects");
    expect(route.query).toEqual({ tab: "projects", projectId: "proj-1" });

    // Record a projects-specific keyword, then switch back to Tab 1 (counterparties)
    bindings.handleTabKeywordChange("projects", "滨海一期");
    await bindings.handleTabChange("counterparties");
    await nextTick();
    expect(bindings.activeTab.value).toBe("counterparties");
    expect(route.query).toEqual({
      tab: "counterparties",
      projectId: "proj-1",
      q: "华建建材"
    });

    // Switch back to Tab 2: projects restores its own keyword independently
    await bindings.handleTabChange("projects");
    await nextTick();
    expect(route.query).toEqual({
      tab: "projects",
      projectId: "proj-1",
      q: "滨海一期"
    });
  });

  it("forwards route.query.projectId to projects-overview API & export and clears it via 查看全部项目", async () => {
    const route = reactive({
      path: "/财务报表中心",
      query: {
        tab: "projects",
        projectId: "proj-jgxm-001"
      } as LocationQuery,
      hash: ""
    });
    mockRouterState.route = route;
    mockRouterState.replace.mockImplementation((target: { query?: LocationQuery }) => {
      route.query = { ...(target.query ?? {}) };
      return Promise.resolve();
    });

    const singleProjectRow = {
      projectId: "proj-jgxm-001",
      projectCode: "JGXM-001",
      projectName: "滨海大道一期",
      isActive: true,
      executionMode: "self_operated_general_contractor",
      executionModeLabel: "我方自营总包",
      ownerContractAmountYuan: "2000000.00",
      ownerSettledIncomeYuan: "1000000.00",
      nonOperatingIncomeYuan: "0.00",
      confirmedCostYuan: "600000.00",
      legacyDebtOffsetYuan: "0.00",
      operatingProfitYuan: "400000.00",
      grossMarginPercent: "40.00%",
      ownerReceivedYuan: "800000.00",
      affiliateRetainedYuan: "0.00",
      externalPaidYuan: "500000.00",
      unpaidPayableYuan: "100000.00",
      internalBankInflowYuan: "800000.00",
      internalBankOutflowYuan: "500000.00",
      internalBankNetPositionYuan: "300000.00",
      dataIncomplete: false
    };
    const secondProjectRow = {
      ...singleProjectRow,
      projectId: "proj-jgxm-002",
      projectCode: "JGXM-002",
      projectName: "空港物流园二期"
    };

    mockApiFetch.mockResolvedValueOnce(
      mockJsonResponse(createProjectsOverviewResponse([singleProjectRow]))
    );

    type ProjectsTabBindings = {
      projectIdFilter: Ref<string>;
      focusedProjectBanner: Ref<{ title: string; message: string } | null>;
      report: Ref<ProjectsOverviewComparisonResponse | null>;
      handleClearProjectFilter: () => void;
    };
    const component = ProjectsOverviewComparisonTab as unknown as {
      setup: (
        props: Record<string, never>,
        ctx: { expose: () => void; emit: () => void }
      ) => ProjectsTabBindings;
    };
    const bindings = scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.projectIdFilter.value).toBe("proj-jgxm-001");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/finance-reports/projects-overview?mode=all&projectId=proj-jgxm-001",
      { cache: "no-store" }
    );
    expect(bindings.focusedProjectBanner.value?.title).toBe(
      "当前已按项目筛选：滨海大道一期（JGXM-001）"
    );
    expect(bindings.report.value?.rows).toHaveLength(1);

    // Exporting while focused on a project forwards projectId to export endpoint too
    const { exportProjectsOverviewComparisonExcel } = await import("../../api/finance-reports.api");
    const click = vi.fn();
    const remove = vi.fn();
    const appendChild = vi.fn();
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({ href: "", download: "", click, remove })),
      body: { appendChild }
    });
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:projects-overview"),
      revokeObjectURL: vi.fn()
    });
    mockApiFetch.mockResolvedValueOnce(
      new Response(new Blob(["xlsx"]), {
        status: 200,
        headers: {
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("多项目对比.xlsx")}`
        }
      })
    );
    await exportProjectsOverviewComparisonExcel({ mode: "all", projectId: "proj-jgxm-001" });
    expect(mockApiFetch).toHaveBeenLastCalledWith(
      "/finance-reports/projects-overview/export.xlsx?mode=all&projectId=proj-jgxm-001",
      { cache: "no-store" }
    );
    vi.unstubAllGlobals();

    // Clicking 「查看全部项目」 removes projectId from URL, hides banner, and refetches all projects
    mockApiFetch.mockResolvedValueOnce(
      mockJsonResponse(createProjectsOverviewResponse([singleProjectRow, secondProjectRow]))
    );
    bindings.handleClearProjectFilter();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(bindings.projectIdFilter.value).toBe("");
    expect(route.query).toEqual({ tab: "projects" });
    expect(bindings.focusedProjectBanner.value).toBeNull();
    expect(mockApiFetch).toHaveBeenLastCalledWith(
      "/finance-reports/projects-overview?mode=all",
      { cache: "no-store" }
    );
    expect(bindings.report.value?.rows).toHaveLength(2);
  });
});
