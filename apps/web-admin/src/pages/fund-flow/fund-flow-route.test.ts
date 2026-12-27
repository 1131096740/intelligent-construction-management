import { effectScope, reactive, type Component, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFundFlows, type FundFlowRow } from "../../api/fund-flow.api";
import { resolveFundFlowSourceLocation } from "./fund-flow-route";

const runtime = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

vi.mock("../../api/fund-flow.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-flow.api")>();
  return {
    ...original,
    fetchFundFlows: vi.fn().mockResolvedValue({
      rows: [],
      summary: { inflowCents: "0", outflowCents: "0", refundCents: "0", rowCount: 0 },
      meta: { page: 1, pageSize: 100, total: 0, totalPages: 0 },
      filters: { projectId: null, companyEntityId: null, dateFrom: null, dateTo: null, type: null }
    })
  };
});

const reactiveRoute = reactive<{ path: string; query: Record<string, string>; params: Record<string, string> }>({
  path: "/资金流水",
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
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace
    })
  };
});

import FundFlowPage from "./FundFlowPage.vue";

function makeRow(overrides: Partial<FundFlowRow> = {}): FundFlowRow {
  return {
    id: "impact-1",
    factId: "fact-operating-999",
    impactId: "impact-1",
    projectId: "proj-1",
    projectCode: "PRJ-001",
    projectName: "示范工程",
    occurredAt: "2026-12-15T08:00:00.000Z",
    holderKind: "company",
    holderId: "company-1",
    holderName: "宏盛建设",
    direction: "out",
    directionLabel: "流出",
    type: "payment",
    typeLabel: "付款",
    amountCents: "50000",
    balanceAfterCents: "150000",
    sourceType: "payment_execution",
    sourceTypeLabel: "合同付款",
    sourceBusinessCode: "FK-20261215-001",
    description: "合同进度款实付",
    paymentRequestId: null,
    targetPath: null,
    ...overrides
  };
}

describe("fund flow source routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn()
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      },
      configurable: true,
      writable: true
    });
  });

  it("prefers safe server-provided targetPath over fallback routing", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      paymentRequestId: "pr-real-123",
      targetPath: "/付款管理/pr-real-123"
    });
    expect(resolveFundFlowSourceLocation(row)).toBe("/付款管理/pr-real-123");
  });

  it("routes payment_execution using paymentRequestId instead of factId when targetPath is absent", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      factId: "fact-should-not-be-used",
      paymentRequestId: "pr-456",
      targetPath: null
    });
    expect(resolveFundFlowSourceLocation(row)).toEqual({
      path: "/付款管理/pr-456"
    });
  });

  it("falls back safely to project payment ledger when payment_execution lacks both targetPath and paymentRequestId", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      factId: "fact-broken-id",
      paymentRequestId: null,
      targetPath: null
    });
    const resolved = resolveFundFlowSourceLocation(row);
    expect(resolved).toEqual({
      path: "/付款管理",
      query: { project: "proj-1" }
    });
    expect(JSON.stringify(resolved)).not.toContain("fact-broken-id");
  });

  it("ignores unsafe external or javascript targetPath and falls back safely", () => {
    const row = makeRow({
      sourceType: "payment_execution",
      paymentRequestId: "pr-safe-1",
      targetPath: "//evil.example/phish"
    });
    expect(resolveFundFlowSourceLocation(row)).toEqual({
      path: "/付款管理/pr-safe-1"
    });
  });

  it("routes all business types via server targetPath and fixes owner_settlement misrouting + fallback routes", () => {
    // 全部业务类型优先直达后端 targetPath
    for (const targetPath of [
      "/费用与报销/claim-1",
      "/零星材料付款/spot-pay-1",
      "/待补合同暂付款/tca-1",
      "/资金执行案件?recordId=case-1",
      "/公司互转台账?recordId=ct-1",
      "/资金账户/项目现金回流/cr-1",
      "/项目经营?project=proj-1"
    ]) {
      expect(resolveFundFlowSourceLocation(makeRow({ targetPath }))).toBe(targetPath);
    }

    // 修正 owner_settlement 误跳下游结算工作台 Bug
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "owner_settlement", targetPath: null }))
    ).toEqual({ path: "/项目经营", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "owner_receipt", targetPath: null }))
    ).toEqual({ path: "/项目经营", query: { project: "proj-1" } });

    // 下游分包结算仍跳结算工作台
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "settlement" }))
    ).toEqual({ path: "/结算工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "company_transfer_event" }))
    ).toEqual({ path: "/公司互转台账", query: { projectId: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "fund_movement" }))
    ).toEqual({ path: "/资金移动工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "expense_claim_payment_execution" }))
    ).toEqual({ path: "/费用与报销工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "spot_procurement_payment" }))
    ).toEqual({ path: "/零星材料付款工作台", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "temporary_contract_advance" }))
    ).toEqual({ path: "/待补合同暂付款", query: { project: "proj-1" } });
    expect(
      resolveFundFlowSourceLocation(makeRow({ sourceType: "fund_execution_case" }))
    ).toEqual({ path: "/资金执行案件" });

    const pageComponent = FundFlowPage as Component & {
      setup?: NonNullable<typeof FundFlowPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      sourceLocation: (row: FundFlowRow) => unknown;
      keyword: Ref<string>;
      handleKeywordSearch: () => void;
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
      tablePrefs: { sort: Ref<{ key: string; direction: string } | null>; onSortChange: (v: unknown) => void };
      mobileFundFlowTitle: (row: FundFlowRow & { descriptionText: string }) => string;
      mobileFundFlowParties: (row: FundFlowRow) => {
        payerName?: string | null;
        payeeName?: string | null;
        payerLabel?: string;
        payeeLabel?: string;
      };
    };

    expect(
      vm.mobileFundFlowTitle({
        ...makeRow({ description: "主体钢筋第2期进度款" }),
        descriptionText: "主体钢筋第2期进度款"
      })
    ).toBe("主体钢筋第2期进度款");
    expect(
      vm.mobileFundFlowParties(
        makeRow({
          direction: "out",
          directionLabel: "流出",
          holderName: "云南建工总公司",
          counterpartyName: "昆明钢材供应链有限公司"
        })
      )
    ).toEqual({
      payerName: "云南建工总公司",
      payeeName: "昆明钢材供应链有限公司",
      payerLabel: "付款方",
      payeeLabel: "收款方"
    });
    expect(
      vm.mobileFundFlowParties(
        makeRow({
          direction: "in",
          directionLabel: "流入",
          holderName: "云南建工总公司",
          counterpartyName: "西山区建设投资业主"
        })
      )
    ).toEqual({
      payerName: "西山区建设投资业主",
      payeeName: "云南建工总公司",
      payerLabel: "付款方",
      payeeLabel: "收款方"
    });

    expect(
      vm.sourceLocation(
        makeRow({
          sourceType: "payment_execution",
          paymentRequestId: "pr-page-1",
          targetPath: "/付款管理/pr-page-1"
        })
      )
    ).toBe("/付款管理/pr-page-1");
    expect(
      vm.sourceLocation(
        makeRow({
          sourceType: "payment_execution",
          factId: "fact-never-link",
          paymentRequestId: null,
          targetPath: null
        })
      )
    ).toEqual({ path: "/付款管理", query: { project: "proj-1" } });

    // 服务端 keyword 搜索与默认倒序表头顺滑排序（desc -> undefined -> asc）
    vm.keyword.value = "宏盛";
    vm.handleKeywordSearch();
    expect(fetchFundFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: "宏盛", sort: "occurredAt:desc" })
    );

    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.tablePrefs.sort.value).toEqual({ key: "occurredText", direction: "asc" });
    expect(fetchFundFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: "宏盛", sort: "occurredAt:asc" })
    );

    vm.handleSortChange({ sortBy: "amountText", descending: true });
    expect(fetchFundFlows).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: "宏盛", sort: "amount:desc" })
    );

    scope.stop();
  });
});
