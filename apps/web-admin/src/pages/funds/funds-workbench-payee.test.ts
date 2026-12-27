import { readFileSync } from "node:fs";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, ref, type Component, type Ref, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFundsWorkbench, type FundsWorkbenchItem } from "../../api/funds-workbench.api";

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
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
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
  app.use(storeRegistry);
  app.component("TTable", {
    props: ["data", "columns"],
    setup(props: { data?: FundsWorkbenchItem[] }, { slots }: { slots: Slots }) {
      return () =>
        h(
          "div",
          { "data-stub": "TTable" },
          (props.data ?? []).map((row) =>
            h("div", { "data-row-code": row.code }, [
              h("span", { "data-col": "matterSummary" }, slots.matterSummary?.({ row })),
              h("span", { "data-col": "parties" }, slots.parties?.({ row })),
              h("span", { "data-col": "progress" }, slots.progress?.({ row })),
              h("span", { "data-col": "handlerAndTime" }, slots.handlerAndTime?.({ row })),
              h("span", { "data-col": "status" }, slots.status?.({ row })),
              h("span", { "data-col": "reason" }, slots.reason?.({ row })),
              h("span", { "data-col": "payeeName" }, slots.payeeName?.({ row })),
              h("span", { "data-col": "payerName" }, slots.payerName?.({ row })),
              h("span", { "data-col": "handlerName" }, slots.handlerName?.({ row })),
              h("span", { "data-col": "createdAt" }, slots.createdAt?.({ row }))
            ])
          )
        );
    }
  });
  for (const name of [
    "TButton", "TSelect", "TCheckbox", "TPagination", "TAlert", "TInput", "TTag", "TTooltip", "TLink",
    "RouterLink", "TRadioGroup", "TRadioButton", "TPopup", "TInputNumber", "TTabs", "TTabPanel"
  ]) {
    app.component(name, {
      props: ["label", "message"],
      setup(_props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () => h("div", { "data-stub": name }, slots.default?.());
      }
    });
  }
  return renderToString(app);
}

function stripVueComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

describe("FundsWorkbenchPage 收款对象列统一兜底展示", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    vi.clearAllMocks();
  });

  it("桌面表格与移动卡片均优先展示 effectivePayeeName，避免只填户名的报销单显示未登记", async () => {
    const items = [
      makeRow({ id: "c1", code: "BX-006", payeeName: null, effectivePayeeName: "丁文锦" }),
      makeRow({ id: "c2", code: "BX-007", payeeName: null, effectivePayeeName: null })
    ];

    const desktopHtml = stripVueComments(await renderFundsPage(items, false));
    expect(desktopHtml).toMatch(/data-row-code="BX-006"[^>]*>.*?<span data-col="payeeName">\s*丁文锦\s*<\/span>/);
    expect(desktopHtml).toMatch(/data-row-code="BX-007"[^>]*>.*?<span data-col="payeeName">\s*未登记\s*<\/span>/);

    const mobileHtml = stripVueComments(await renderFundsPage(items, true));
    expect(mobileHtml).toContain("BX-006");
    expect(mobileHtml).toContain("丁文锦");
    expect(mobileHtml).toContain("未登记");
  });

  it("合同付款行无缝展示表内与表外真实付款主体与收款对象，缺失或空白付款主体兜底为来源单据补全", async () => {
    const items = [
      makeRow({
        id: "pay-onbook",
        code: "FK-20261215-001",
        source: "contract_payment",
        sourceDocument: "分包合同 HT-001",
        reason: "进度款支付",
        payeeName: "云南劳务有限公司",
        effectivePayeeName: null,
        payerName: "宏盛建设有限公司",
        handlerName: "王经办",
        applicantName: "李申请",
        createdAt: "2026-12-15T06:00:00.000Z"
      }),
      makeRow({
        id: "pay-offbook",
        code: "FK-20261215-002",
        source: "contract_payment",
        sourceDocument: "表外合同 WB-002",
        reason: "表外直付节点款",
        payeeName: "大理机械租赁部",
        effectivePayeeName: null,
        payerName: "外部业主发包方公司",
        handlerName: "赵财务",
        createdAt: "2026-12-15T07:00:00.000Z"
      }),
      makeRow({
        id: "pay-fallback",
        code: "FK-20261215-003",
        source: "contract_payment",
        sourceDocument: "合同 HT-003",
        reason: "历史待补全付款",
        payeeName: "昆明建材商行",
        effectivePayeeName: null,
        payerName: "   ",
        createdAt: "2026-12-15T08:00:00.000Z"
      })
    ];

    const desktopHtml = stripVueComments(await renderFundsPage(items, false));
    expect(desktopHtml).toMatch(
      /data-row-code="FK-20261215-001"[^>]*>.*?<span data-col="payeeName">\s*云南劳务有限公司\s*<\/span><span data-col="payerName">\s*宏盛建设有限公司\s*<\/span>/
    );
    expect(desktopHtml).toMatch(
      /data-row-code="FK-20261215-002"[^>]*>.*?<span data-col="payeeName">\s*大理机械租赁部\s*<\/span><span data-col="payerName">\s*外部业主发包方公司\s*<\/span>/
    );
    expect(desktopHtml).toMatch(
      /data-row-code="FK-20261215-003"[^>]*>.*?<span data-col="payeeName">\s*昆明建材商行\s*<\/span><span data-col="payerName">\s*来源单据补全\s*<\/span>/
    );
    expect(desktopHtml).toContain("王经办");
    expect(desktopHtml).toContain("申请人：李申请");
    expect(desktopHtml).toContain("进度款支付");

    const mobileHtml = stripVueComments(await renderFundsPage(items, true));
    expect(mobileHtml).toContain("云南劳务有限公司");
    expect(mobileHtml).toContain("宏盛建设有限公司");
    expect(mobileHtml).toContain("大理机械租赁部");
    expect(mobileHtml).toContain("外部业主发包方公司");
    expect(mobileHtml).toContain("来源单据补全");
    expect(mobileHtml).toContain("王经办（代办）");
    expect(mobileHtml).toContain("李申请");
  });

  it("零采/报销/无合同直付清晰展示双相对方、3 秒摘要标签、材料与发票信息及采购人/报销人智能去重", async () => {
    const items = [
      makeRow({
        id: "spot-1",
        code: "LCFK-20261216-001",
        source: "spot_procurement_payment",
        project: { id: "proj-1", code: "XM-01", name: "示范项目" },
        sourceDocument: "零星材料采购",
        reason: "零星材料付款",
        materialSummary: "水泥 20 吨、中砂 15 方",
        invoiceSummary: "专票 13%",
        summaryTags: ["专票 13%", "材料直付"],
        payerName: "建工总公司",
        payeeName: "昆钢建材店",
        effectivePayeeName: "昆钢建材店",
        handlerName: "赵六",
        purchaserName: "王五",
        createdAt: "2026-12-16T02:00:00.000Z"
      }),
      makeRow({
        id: "spot-same-1",
        code: "LCFK-20261216-002",
        source: "spot_procurement_payment",
        project: null,
        sourceDocument: "零星材料采购",
        reason: "补购阀门管件",
        materialSummary: "PPR 管件一批",
        summaryTags: ["无票"],
        payerName: "建工总公司",
        payeeName: "五金机电部",
        effectivePayeeName: "五金机电部",
        handlerName: "王五",
        purchaserName: "王五",
        createdAt: "2026-12-16T03:00:00.000Z"
      }),
      makeRow({
        id: "bx-proxy-1",
        code: "BX-20261216-003",
        source: "expense_reimbursement",
        project: null,
        sourceDocument: "员工报销",
        reason: "外勤差旅费",
        summaryTags: ["有发票（3张）", "公司日常"],
        payerName: "建工总公司",
        payeeName: "张三",
        effectivePayeeName: "张三",
        handlerName: "李四",
        applicantName: "张三",
        createdAt: "2026-12-16T04:00:00.000Z"
      })
    ];

    const desktopHtml = stripVueComments(await renderFundsPage(items, false));
    expect(desktopHtml).toContain("公司互转台账");
    expect(desktopHtml).toContain("水泥 20 吨、中砂 15 方");
    expect(desktopHtml).toContain("专票 13%");
    expect(desktopHtml).toContain("采购人：王五");
    expect(desktopHtml).toContain("王五（采购）");
    expect(desktopHtml).toContain("李四（代办）");
    expect(desktopHtml).toContain("报销人：张三");
    expect(desktopHtml).toContain("付款/承担方");
    expect(desktopHtml).toContain("收款/报销人");
    expect(desktopHtml).toContain("公司日常");
    expect(desktopHtml).toContain("funds-tag--risk");

    const mobileHtml = stripVueComments(await renderFundsPage(items, true));
    expect(mobileHtml).toContain("jg-mobile-record-card");
    expect(mobileHtml).toContain("水泥 20 吨、中砂 15 方");
    expect(mobileHtml).toContain("采购人");
    expect(mobileHtml).toContain("王五（采购）");
    expect(mobileHtml).toContain("报销人");
    expect(mobileHtml).toContain("付款/承担方");
    expect(mobileHtml).toContain("收款/报销人");
    expect(mobileHtml).toContain("公司日常");
  });

  it("关键词搜索覆盖 purchaserName、materialSummary、invoiceSummary 与 summaryTags", () => {
    const pageComponent = FundsWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: Ref<FundsWorkbenchItem[]>;
      keyword: Ref<string>;
      filteredRows: Ref<FundsWorkbenchItem[]>;
    };

    vm.rows.value = [
      makeRow({
        id: "spot-search",
        code: "LCFK-999",
        source: "spot_procurement_payment",
        materialSummary: "镀锌钢管 50 根",
        invoiceSummary: "专票 13%",
        summaryTags: ["含无票明细"],
        purchaserName: "孙采购"
      })
    ];

    for (const term of ["孙采购", "镀锌钢管", "专票 13%", "含无票明细"]) {
      vm.keyword.value = term;
      expect(vm.filteredRows.value.map((r) => r.id)).toEqual(["spot-search"]);
    }
    scope.stop();
  });

  it("支持默认 createdAt DESC 表头顺滑排序（desc -> undefined -> asc）并透传 sort 给后端接口", () => {
    vi.mocked(fetchFundsWorkbench).mockResolvedValue({
      view: "all",
      source: "all",
      items: [],
      viewCounts: {
        all: 0,
        pending_action: 0,
        in_progress: 0,
        pending_funds: 0,
        partial_payment: 0,
        pending_refund: 0,
        pending_evidence: 0,
        completed: 0
      },
      sourceCounts: {
        contract_payment: 0,
        spot_procurement_payment: 0,
        expense_reimbursement: 0,
        incidental_expense: 0,
        loan_disbursement: 0
      }
    });
    const pageComponent = FundsWorkbenchPage as Component & {
      setup?: NonNullable<typeof FundsWorkbenchPage.setup>;
    };
    const scope = effectScope();
    const vm = scope.run(() =>
      pageComponent.setup!(
        {} as never,
        { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined }
      )
    ) as unknown as {
      rows: Ref<FundsWorkbenchItem[]>;
      filteredRows: Ref<FundsWorkbenchItem[]>;
      tablePrefs: { sort: Ref<{ key: string; direction: string } | null>; onSortChange: (v: unknown) => void };
      handleSortChange: (ctx?: { sortBy?: string; descending?: boolean } | null) => void;
    };

    vm.rows.value = [
      makeRow({ id: "old", code: "OLD", requestedAmountCents: "90000", createdAt: "2026-12-10T08:00:00.000Z" }),
      makeRow({ id: "new", code: "NEW", requestedAmountCents: "10000", createdAt: "2026-12-15T08:00:00.000Z" })
    ];

    expect(vm.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual(["new", "old"]);

    // 模拟 JgLedgerTable 先清空 sort 再触发 @sort-change(undefined)
    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "asc" });
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual(["old", "new"]);
    expect(fetchFundsWorkbench).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    // 切到金额排序
    vm.handleSortChange({ sortBy: "progress", descending: true });
    expect(vm.filteredRows.value.map((row) => row.id)).toEqual(["old", "new"]);
    expect(fetchFundsWorkbench).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "amount:desc" })
    );

    // 清空非默认列排序后回到默认 createdAt desc
    vm.tablePrefs.onSortChange(undefined);
    vm.handleSortChange(undefined);
    expect(vm.tablePrefs.sort.value).toEqual({ key: "createdAt", direction: "desc" });
    expect(fetchFundsWorkbench).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    scope.stop();
  });

  it("手机端修复页签汉字裁断（隐藏桌面箭头、允许横滑防切字）并将卡片勾选复选框热区扩大至 ≥44px", async () => {
    const mobileHtml = stripVueComments(await renderFundsPage([makeRow({ id: "c-tap", code: "BX-TAP-1" })], true));
    expect(mobileHtml).toContain("funds-selection-trigger--mobile");

    const source = readFileSync(new URL("./FundsWorkbenchPage.vue", import.meta.url), "utf8");
    expect(source).toContain(".funds-ledger :deep(.t-tabs__operations) { display: none; }");
    expect(source).toContain("overflow-x: auto;");
    expect(source).toContain(".funds-ledger :deep(.t-tabs__nav-item) { flex: 0 0 auto; white-space: nowrap; }");
    expect(source).toContain("min-width: 44px; min-height: 44px;");
  });
});
