import { createSSRApp, defineComponent, effectScope, h, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundExecutionCaseListItem } from "../../api/fund-execution.api";
import type { FundExecutionDirectionFilter } from "./fund-execution.state";

const runtime = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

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
    useRouter: () => ({ push: runtime.routerPush, replace: runtime.routerReplace }),
    onBeforeRouteLeave: () => undefined
  };
});

import FundExecutionWorkbenchPage from "./FundExecutionWorkbenchPage.vue";

function makeCaseItem(
  overrides: Partial<FundExecutionCaseListItem> = {}
): FundExecutionCaseListItem {
  return {
    caseRef: "case-1",
    caseLabel: "资金执行案件 · 2026/12/15",
    executionKind: "quarantine",
    direction: "inflow",
    directionLabel: "入账",
    observationSummary: "入账 · 宏盛基本户 · CNY 1,234.56",
    amountCents: "123456",
    occurredAt: "2026-12-15T02:00:00.000Z",
    reason: "业主进度款入账",
    classificationSummary: "已冻结 1 条完整四轴分类",
    status: "draft",
    statusLabel: "草稿",
    approvalStatusLabel: null,
    revision: 1,
    updatedAt: "2026-12-15T03:00:00.000Z",
    actions: [],
    ...overrides
  };
}

describe("FundExecutionWorkbenchPage direction filter and amount sign", () => {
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

  it("filters cases accurately using backend 入账 / 出账 labels", () => {
    const pageComponent = FundExecutionWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundExecutionWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {},
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      cases: Ref<FundExecutionCaseListItem[]>;
      directionFilter: Ref<FundExecutionDirectionFilter>;
      directionOptions: ReadonlyArray<{ label: string; value: string }>;
      filteredCases: Ref<FundExecutionCaseListItem[]>;
    };

    const inflowCase = makeCaseItem({
      caseRef: "case-in",
      direction: "inflow",
      directionLabel: "入账",
      amountCents: "123456"
    });
    const outflowCase = makeCaseItem({
      caseRef: "case-out",
      direction: "outflow",
      directionLabel: "出账",
      amountCents: "50000"
    });
    vm.cases.value = [inflowCase, outflowCase];

    expect(vm.directionOptions).toEqual([
      { label: "全部方向", value: "" },
      { label: "入账", value: "入账" },
      { label: "出账", value: "出账" }
    ]);

    expect(vm.filteredCases.value.map((row) => row.caseRef)).toEqual([
      "case-in",
      "case-out"
    ]);

    vm.directionFilter.value = "入账";
    expect(vm.filteredCases.value.map((row) => row.caseRef)).toEqual(["case-in"]);

    vm.directionFilter.value = "出账";
    expect(vm.filteredCases.value.map((row) => row.caseRef)).toEqual(["case-out"]);

    scope.stop();
  });

  it("renders + and jg-money--inflow for 入账 rows, and - and jg-money--outflow for 出账 rows", async () => {
    const pageComponent = FundExecutionWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundExecutionWorkbenchPage.setup>;
      ssrRender?: unknown;
    };

    const inflowCase = makeCaseItem({
      caseRef: "case-in",
      direction: "inflow",
      directionLabel: "入账",
      amountCents: "123456"
    });
    const outflowCase = makeCaseItem({
      caseRef: "case-out",
      direction: "outflow",
      directionLabel: "出账",
      amountCents: "50000"
    });

    const Page = defineComponent({
      setup() {
        const res = pageComponent.setup!(
          {},
          { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
        ) as Record<string, { value: unknown }>;
        res.loading.value = false;
        res.isMobile.value = false;
        res.cases.value = [inflowCase, outflowCase];
        return res;
      }
    });
    Object.assign(Page, { ssrRender: pageComponent.ssrRender });

    const app = createSSRApp(Page);
    app.component("TTable", {
      props: ["data", "columns"],
      setup(props: { data?: FundExecutionCaseListItem[] }, { slots }: { slots: Slots }) {
        return () =>
          h(
            "div",
            (props.data ?? []).map((row) =>
              h("div", { "data-case": row.caseRef }, [
                slots.amountCents?.({ row }),
                slots.observationSummary?.({ row })
              ])
            )
          );
      }
    });
    for (const name of [
      "TButton", "TAlert", "TSelect", "TDatePicker", "TSpace", "TPopconfirm",
      "TLink", "TForm", "TFormItem", "TRadioGroup", "TRadioButton", "TRadio",
      "TTextarea", "TCard", "TLoading", "TTag"
    ]) {
      app.component(name, {
        setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", slots.default?.());
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain('class="jg-money jg-money--inflow">+¥1,234.56</span>');
    expect(html).toContain('class="jg-money jg-money--outflow">-¥500.00</span>');
  });
});
