import { readFileSync } from "node:fs";
import { createSSRApp, defineComponent, effectScope, h, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundMovementListItem } from "../../api/fund-movement.api";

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
    useRoute: () => ({ query: {}, params: {} }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve: (to: unknown) => ({ href: String(to) }) })
  };
});

vi.mock("../../composables/useCompactViewport", () => ({
  useCompactViewport: () => ({ value: false })
}));

import FundMovementPage from "./FundMovementPage.vue";

function makeMovement(overrides: Partial<FundMovementListItem> = {}): FundMovementListItem {
  return {
    id: "mov-1",
    kind: "cross_project_payment",
    status: "confirmed",
    revision: 1,
    sourceProjectId: "proj-a",
    beneficiaryProjectId: "proj-b",
    sourceCompanyEntityId: "co-a",
    beneficiaryCompanyEntityId: "co-b",
    sourceProjectName: "昆明高铁站前项目",
    beneficiaryProjectName: "大理市政道路项目",
    sourceCompanyName: "宏盛建设集团",
    beneficiaryCompanyName: "云南路桥分公司",
    handlerName: "张出纳",
    reasonSummary: "跨项目代付钢筋材料款",
    sourceDocumentCode: "FK-20261215-088",
    targetPath: "/付款管理/pr-088",
    paymentAmountCents: "3500000",
    projectFundUsedCents: "2000000",
    companyAdvanceCents: "1500000",
    createdAt: "2026-12-15T06:30:00.000Z",
    submittedAt: "2026-12-15T06:35:00.000Z",
    confirmedAt: "2026-12-15T08:00:00.000Z",
    legs: [
      { id: "leg-1", legNo: 1, role: "source", projectId: "proj-a", operatingFactId: "fact-1" },
      { id: "leg-2", legNo: 2, role: "beneficiary", projectId: "proj-b", operatingFactId: "fact-2" }
    ],
    ...overrides
  };
}

describe("FundMovementPage Batch 3 JgLedgerTable & real business fields", () => {
  const source = readFileSync(new URL("./FundMovementPage.vue", import.meta.url), "utf8");

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("wires JgLedgerTable + useTablePreferences and completely removes hardcoded frozen-project placeholder text", () => {
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "fund-movement-ledger"');
    expect(source).toContain("schemaVersion: 2");
    expect(source).toContain("JgLedgerSummaryCell");
    expect(source).toContain("<JgBusinessRecordLink");
    expect(source).toContain("本页面为历史资金移动只读台账");
    expect(source).toContain("/公司互转台账");
    expect(source).toContain("/资金账户/内部银行总表");
    expect(source).not.toContain("来源项目与受益项目已冻结");
    expect(source).not.toContain("来源与受益项目已冻结");
    // 历史只读台账移除发起人重提入口，保留只读查看、撤回与放弃
    expect(source).not.toContain("submitFundMovement");
    expect(source).not.toContain("handleResubmit");
    expect(source).not.toContain("canResubmit");
    expect(source).not.toContain("重新提交确认");
    expect(source).toContain("canWithdraw");
    expect(source).toContain("canAbandon");
  });

  it("renders real project names, company names, reason summary, handler, and source link", async () => {
    const pageComponent = FundMovementPage as Component & {
      setup?: NonNullable<typeof FundMovementPage.setup>;
      ssrRender?: unknown;
    };
    const row = makeMovement();
    const Wrapper = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {} as never,
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.rows.value = [row];
        return res;
      }
    });
    Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });

    const app = createSSRApp(Wrapper);
    app.component("TTable", {
      props: ["data", "columns"],
      setup(props: { data?: FundMovementListItem[] }, { slots }: { slots: Slots }) {
        return () =>
          h(
            "div",
            (props.data ?? []).map((item) =>
              h("div", { "data-movement": item.id }, [
                slots.sourceDocumentCode?.({ row: item }),
                slots.projects?.({ row: item }),
                slots.companies?.({ row: item }),
                slots.reasonSummary?.({ row: item }),
                slots.handlerName?.({ row: item }),
                slots.actions?.({ row: item })
              ])
            )
          );
      }
    });
    for (const name of [
      "TButton", "TSelect", "TInput", "TTag", "TDialog", "TAlert", "TEmpty",
      "TRadioGroup", "TRadioButton", "TPopup", "TCheckbox", "TInputNumber", "RouterLink"
    ]) {
      app.component(name, {
        props: ["label", "message"],
        setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", slots.default?.());
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("昆明高铁站前项目");
    expect(html).toContain("大理市政道路项目");
    expect(html).toContain("宏盛建设集团");
    expect(html).toContain("云南路桥分公司");
    expect(html).toContain("跨项目代付钢筋材料款");
    expect(html).toContain("张出纳");
    expect(html).toContain("FK-20261215-088");
    expect(html).not.toContain("来源项目与受益项目已冻结");
  });

  it("supports keyword/kind/status filtering and smooth desc -> undefined -> asc sort cycling", () => {
    const pageComponent = FundMovementPage as Component & {
      setup?: NonNullable<typeof FundMovementPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: Ref<FundMovementListItem[]>;
      keyword: Ref<string>;
      kindFilter: Ref<string>;
      statusFilter: Ref<string>;
      statusOptions: Array<{ label: string; value: string }>;
      filteredAndSortedRows: Ref<FundMovementListItem[]>;
      mobileRows: Ref<Array<{ id: string; status: string; tone: string }>>;
      tablePrefs: { sort: Ref<{ key: string; direction: string } | null>; onSortChange: (v: unknown) => void };
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
    };

    expect(vm.statusOptions).toContainEqual({ label: "已放弃", value: "abandoned" });

    vm.rows.value = [
      makeMovement({ id: "m-old", paymentAmountCents: "900000", createdAt: "2026-12-10T01:00:00.000Z", kind: "company_advance", handlerName: "李会计" }),
      makeMovement({ id: "m-new", paymentAmountCents: "100000", createdAt: "2026-12-15T01:00:00.000Z", kind: "cross_project_payment", handlerName: "张出纳" }),
      makeMovement({ id: "m-abandoned", status: "abandoned", isAbandoned: true, paymentAmountCents: "50000", createdAt: "2026-12-09T01:00:00.000Z", kind: "temporary_project_fund_use", handlerName: "王财务" })
    ];

    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-new", "m-old", "m-abandoned"]);
    expect(vm.mobileRows.value.find((r) => r.id === "m-abandoned")).toMatchObject({
      status: "已放弃",
      tone: "default"
    });

    // 按已放弃状态筛选
    vm.statusFilter.value = "abandoned";
    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-abandoned"]);
    vm.statusFilter.value = "";

    // 默认 createdAt DESC -> undefined -> ASC
    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-abandoned", "m-old", "m-new"]);

    // 按金额排序
    vm.handleSortChange({ sortBy: "paymentAmountCents", descending: true });
    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-old", "m-new", "m-abandoned"]);

    // 关键词与用途筛选
    vm.keyword.value = "李会计";
    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-old"]);
    vm.keyword.value = "";
    vm.kindFilter.value = "cross_project_payment";
    expect(vm.filteredAndSortedRows.value.map((r) => r.id)).toEqual(["m-new"]);

    scope.stop();
  });
});
