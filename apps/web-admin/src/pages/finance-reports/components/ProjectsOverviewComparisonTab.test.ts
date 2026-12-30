import { effectScope, nextTick, reactive, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationQuery } from "vue-router";
import type { ProjectsOverviewComparisonResponse } from "../../../api/finance-reports.api";
import ProjectsOverviewComparisonTab from "./ProjectsOverviewComparisonTab.vue";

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

vi.mock("../../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

interface SummaryCardSnapshot {
  label: string;
  value: string;
  meta?: string;
  metaTone?: "warning";
  tone: string;
}

describe("ProjectsOverviewComparisonTab KPI cards (R1 Audit Item 1)", () => {
  let scope: ReturnType<typeof effectScope>;

  function mockJsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  }

  function setupTabWithResponse(payload: ProjectsOverviewComparisonResponse) {
    mockRouterState.route = reactive({
      path: "/财务报表中心",
      query: { tab: "projects" } as LocationQuery,
      hash: ""
    });
    mockApiFetch.mockResolvedValueOnce(mockJsonResponse(payload));
    const component = ProjectsOverviewComparisonTab as unknown as {
      setup: (
        props: Record<string, never>,
        ctx: { expose: () => void; emit: () => void }
      ) => {
        summaryCards: Ref<SummaryCardSnapshot[]>;
      };
    };
    return scope.run(() => component.setup({}, { expose() {}, emit() {} }))!;
  }

  beforeEach(() => {
    mockApiFetch.mockReset();
    mockRouterState.replace.mockReset();
    scope = effectScope();
  });

  afterEach(() => {
    scope.stop();
  });

  it("displays confirmedProjectsCostYuan and confirmedProjectsOperatingProfitYuan subtotal instead of '—' when partial projects are pending confirmation", async () => {
    const bindings = setupTabWithResponse({
      generatedAt: "2026-12-27T08:00:00.000Z",
      summary: {
        projectCount: 3,
        incompleteProjectCount: 1,
        costIncompleteCount: 1,
        profitIncompleteCount: 1,
        payableIncompleteCount: 0,
        confirmedPnlProjectCount: 2,
        totalOwnerIncomeYuan: "1500000.00",
        totalNonOperatingIncomeYuan: "10000.00",
        totalConfirmedCostYuan: null,
        totalOperatingProfitYuan: null,
        confirmedProjectsOwnerIncomeYuan: "1000000.00",
        confirmedProjectsNonOperatingIncomeYuan: "10000.00",
        confirmedProjectsCostYuan: "600000.00",
        confirmedProjectsOperatingProfitYuan: "410000.00",
        totalOwnerReceivedYuan: "900000.00",
        totalAffiliateRetainedYuan: "0.00",
        totalExternalPaidYuan: "500000.00",
        totalUnpaidPayableYuan: "100000.00",
        totalInternalBankNetPositionYuan: "400000.00"
      },
      rows: []
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const ownerIncomeCard = bindings.summaryCards.value.find((c) => c.label === "业主已结收入合计");
    const costCard = bindings.summaryCards.value.find((c) => c.label === "已确认成本合计");
    const profitCard = bindings.summaryCards.value.find((c) => c.label === "经营毛利合计");

    expect(ownerIncomeCard).toMatchObject({
      value: "¥1,500,000.00",
      meta: "已核定 2 个项目同口径收入 ¥1,000,000.00（全量含 1 个待核定项目）",
      metaTone: "warning"
    });

    expect(costCard).toMatchObject({
      value: "¥600,000.00",
      meta: "已核定项目小计（另有 1 个项目待核定）",
      metaTone: "warning",
      tone: "fr-amount--neutral"
    });
    expect(costCard?.value).not.toBe("—");

    expect(profitCard).toMatchObject({
      value: "+¥410,000.00",
      meta: "已核定项目小计（另有 1 个项目待核定）",
      metaTone: "warning",
      tone: "fr-amount--positive"
    });
    expect(profitCard?.value).not.toBe("—");
  });

  it("displays '待核定' when all projects are pending cost/profit confirmation", async () => {
    const bindings = setupTabWithResponse({
      generatedAt: "2026-12-27T08:00:00.000Z",
      summary: {
        projectCount: 2,
        incompleteProjectCount: 2,
        costIncompleteCount: 2,
        profitIncompleteCount: 2,
        payableIncompleteCount: 2,
        confirmedPnlProjectCount: 0,
        totalOwnerIncomeYuan: "500000.00",
        totalNonOperatingIncomeYuan: "0.00",
        totalConfirmedCostYuan: null,
        totalOperatingProfitYuan: null,
        confirmedProjectsCostYuan: "0.00",
        confirmedProjectsOperatingProfitYuan: "0.00",
        totalOwnerReceivedYuan: "200000.00",
        totalAffiliateRetainedYuan: "0.00",
        totalExternalPaidYuan: "100000.00",
        totalUnpaidPayableYuan: "0.00",
        totalInternalBankNetPositionYuan: "100000.00"
      },
      rows: []
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const ownerIncomeCard = bindings.summaryCards.value.find((c) => c.label === "业主已结收入合计");
    const costCard = bindings.summaryCards.value.find((c) => c.label === "已确认成本合计");
    const profitCard = bindings.summaryCards.value.find((c) => c.label === "经营毛利合计");

    expect(ownerIncomeCard).toMatchObject({
      value: "¥500,000.00",
      meta: undefined
    });

    expect(costCard).toMatchObject({
      value: "待核定",
      meta: "含 2 个待核定项目（未计入汇总）",
      metaTone: "warning",
      tone: "fr-amount--muted"
    });
    expect(profitCard).toMatchObject({
      value: "待核定",
      meta: "含 2 个待核定项目（未计入汇总）",
      metaTone: "warning",
      tone: "fr-amount--muted"
    });
  });

  it("displays full total values without pending warning when all projects are confirmed", async () => {
    const bindings = setupTabWithResponse({
      generatedAt: "2026-12-27T08:00:00.000Z",
      summary: {
        projectCount: 2,
        incompleteProjectCount: 0,
        costIncompleteCount: 0,
        profitIncompleteCount: 0,
        payableIncompleteCount: 0,
        confirmedPnlProjectCount: 2,
        totalOwnerIncomeYuan: "1000000.00",
        totalNonOperatingIncomeYuan: "0.00",
        totalConfirmedCostYuan: "1200000.00",
        totalOperatingProfitYuan: "-200000.00",
        confirmedProjectsCostYuan: "1200000.00",
        confirmedProjectsOperatingProfitYuan: "-200000.00",
        totalOwnerReceivedYuan: "800000.00",
        totalAffiliateRetainedYuan: "0.00",
        totalExternalPaidYuan: "700000.00",
        totalUnpaidPayableYuan: "500000.00",
        totalInternalBankNetPositionYuan: "100000.00"
      },
      rows: []
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const ownerIncomeCard = bindings.summaryCards.value.find((c) => c.label === "业主已结收入合计");
    const costCard = bindings.summaryCards.value.find((c) => c.label === "已确认成本合计");
    const profitCard = bindings.summaryCards.value.find((c) => c.label === "经营毛利合计");

    expect(ownerIncomeCard).toMatchObject({
      value: "¥1,000,000.00",
      meta: undefined
    });

    expect(costCard).toMatchObject({
      value: "¥1,200,000.00",
      meta: undefined,
      tone: "fr-amount--neutral"
    });
    expect(profitCard).toMatchObject({
      value: "−¥200,000.00",
      meta: undefined,
      tone: "fr-amount--negative"
    });
  });
});
