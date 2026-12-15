import { createPinia, setActivePinia } from "pinia";
import { createSSRApp, defineComponent, h, ref, type Component, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FundsWorkbenchItem } from "../../api/funds-workbench.api";

const runtime = vi.hoisted(() => ({
  isCompact: false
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
    useRoute: () => ({ query: {} }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve: (to: unknown) => ({ href: String(to) }) })
  };
});

vi.mock("../../composables/useCompactViewport", () => ({
  useCompactViewport: () => ref(runtime.isCompact)
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: {
      id: "cashier-1",
      name: "出纳甲",
      globalRoleKeys: ["finance_staff"],
      roleKeys: ["finance_staff"]
    }
  })
}));

vi.mock("../../api/funds-workbench.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/funds-workbench.api")>();
  return {
    ...original,
    fetchFundsWorkbench: vi.fn()
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: vi.fn().mockResolvedValue([])
  };
});

import FundsWorkbenchPage from "./FundsWorkbenchPage.vue";

function makeRow(overrides: Partial<FundsWorkbenchItem>): FundsWorkbenchItem {
  return {
    id: "claim-1",
    code: "BX-20261215-006",
    source: "expense_reimbursement",
    project: { id: "proj-1", code: "XM-01", name: "示范项目" },
    sourceDocument: "员工报销",
    reason: "差旅报销",
    payeeName: null,
    effectivePayeeName: "丁文锦",
    payerName: "建工主体",
    requestedAmountCents: "25000",
    paidAmountCents: "0",
    remainingAmountCents: "25000",
    status: "approved_pending_payment",
    statusLabel: "已批待付",
    pendingRefund: false,
    pendingEvidence: false,
    pendingMyAction: true,
    canRecordPayment: true,
    updatedAt: "2026-12-15T09:00:00.000Z",
    payeeIdentityKey: "user:ding",
    payeeAccountNameSnapshot: "丁文锦",
    ...overrides
  };
}

async function renderFundsPage(items: FundsWorkbenchItem[], compact: boolean) {
  runtime.isCompact = compact;
  const pinia = createPinia();
  setActivePinia(pinia);
  const pageComponent = FundsWorkbenchPage as Component & {
    setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
    ssrRender?: unknown;
  };
  const Wrapper = defineComponent({
    setup() {
      const res = pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      ) as Record<string, { value: unknown }>;
      res.loading.value = false;
      res.rows.value = items;
      return res;
    }
  });
  Object.assign(Wrapper, { ssrRender: pageComponent.ssrRender });

  const app = createSSRApp(Wrapper);
  app.use(pinia);
  app.component("TTable", {
    props: ["data", "columns"],
    setup(props: { data?: FundsWorkbenchItem[] }, { slots }: { slots: Slots }) {
      return () =>
        h(
          "div",
          { "data-stub": "TTable" },
          (props.data ?? []).map((row) =>
            h("div", { "data-row-code": row.code }, [
              h("span", { "data-col": "payeeName" }, slots.payeeName?.({ row }))
            ])
          )
        );
    }
  });
  for (const name of ["TButton", "TSelect", "TCheckbox", "TPagination", "TAlert", "TInput", "TTag", "RouterLink"]) {
    app.component(name, {
      props: ["label", "message"],
      setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () => h("div", { "data-stub": name }, slots.default?.());
      }
    });
  }
  return renderToString(app);
}

describe("FundsWorkbenchPage 收款对象列统一兜底展示", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("桌面表格与移动卡片均优先展示 effectivePayeeName，避免只填户名的报销单显示未登记", async () => {
    const items = [
      makeRow({ id: "c1", code: "BX-006", payeeName: null, effectivePayeeName: "丁文锦" }),
      makeRow({ id: "c2", code: "BX-007", payeeName: null, effectivePayeeName: null })
    ];

    const desktopHtml = await renderFundsPage(items, false);
    expect(desktopHtml).toMatch(/data-row-code="BX-006"[^>]*><span data-col="payeeName">\s*丁文锦\s*<\/span>/);
    expect(desktopHtml).toMatch(/data-row-code="BX-007"[^>]*><span data-col="payeeName">\s*未登记\s*<\/span>/);

    const mobileHtml = await renderFundsPage(items, true);
    expect(mobileHtml).toContain("BX-006");
    expect(mobileHtml).toContain("丁文锦");
    expect(mobileHtml).toContain("未登记");
  });
});
