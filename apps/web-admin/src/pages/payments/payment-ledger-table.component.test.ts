import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick, onServerPrefetch } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { resetCompactViewportCacheForTests } from "../../composables/useCompactViewport";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchPaymentLifecycleLedger: vi.fn(),
  downloadPaymentLedgerExport: vi.fn(),
  fetchProjects: vi.fn(),
  fetchRegisteredPaymentWorkItems: vi.fn(),
  fetchRecordedPaymentItems: vi.fn(),
  fetchContractRelationshipLedger: vi.fn()
}));

vi.mock("vue", async (original) => {
  const actual = await original<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (fn: () => unknown) => {
      actual.onServerPrefetch(async () => {
        await fn();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  fetchPaymentLifecycleLedger: mocks.fetchPaymentLifecycleLedger,
  downloadPaymentLedgerExport: mocks.downloadPaymentLedgerExport,
  fetchProjects: mocks.fetchProjects
}));

vi.mock("../../api/registered-payment-execution.api", () => ({
  fetchRegisteredPaymentWorkItems: mocks.fetchRegisteredPaymentWorkItems,
  fetchRecordedPaymentItems: mocks.fetchRecordedPaymentItems,
  fetchRegisteredPaymentOptions: vi.fn(),
  recordRegisteredPayment: vi.fn(),
  fetchRegisteredPaymentResult: vi.fn(),
  verifyRegisteredPaymentRecovery: vi.fn(),
  uploadRegisteredPaymentVoucher: vi.fn(),
  attachRegisteredPaymentVoucher: vi.fn(),
  fetchRegisteredPaymentVoucherPreviewBlob: vi.fn(),
  downloadRegisteredPaymentVoucher: vi.fn(),
  RegisteredPaymentApiError: class extends Error {}
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: mocks.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: vi.fn()
}));

vi.mock("../../api/fund-account.api", () => ({
  fetchFundAccounts: vi.fn().mockResolvedValue({ accounts: [], projects: [], notice: "" })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

import PaymentListPage from "./PaymentListPage.vue";
import RegisteredPaymentExecutionPanel from "./RegisteredPaymentExecutionPanel.vue";

interface CapturedCall {
  name: string;
  attrs: Record<string, unknown>;
}

async function flushPromises() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function createWindowStub(isCompact = false) {
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, value);
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    }
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("window", {
    history: { state: {} },
    localStorage: storage,
    sessionStorage: storage,
    matchMedia: () => ({
      matches: isCompact,
      media: "(max-width: 767px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  });
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, _options: unknown, cb: () => unknown) => cb()
    }
  });
}

async function renderComponent(
  component: object,
  roleKeys: string[] = ["finance_staff"],
  initialRoute = "/付款管理"
) {
  const captured: CapturedCall[] = [];
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-finance-1",
    username: "finance-staff",
    name: "财务出纳",
    roleKeys,
    globalRoleKeys: roleKeys,
    permissions: [],
    departmentId: null,
    departmentName: null,
    mustChangePassword: false
  } as unknown as typeof auth.user;

  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  await router.push(initialRoute);
  await router.isReady();

  const createStub = (name: string, tag = "div") =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        captured.push({ name, attrs: { ...attrs } });
        return () =>
          h(tag, { "data-stub": name, ...attrs }, [
            slots["prefix-icon"]?.(),
            slots.icon?.(),
            slots.default?.(),
            slots.content?.(),
            slots.operation?.(),
            slots.suffix?.()
          ]);
      }
    });

  const linkStub = defineComponent({
    name: "TLink",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      captured.push({ name: "TLink", attrs: { ...attrs } });
      return () => h("a", { ...attrs }, slots.default?.());
    }
  });

  const tableStub = defineComponent({
    name: "TTable",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      captured.push({ name: "TTable", attrs: { ...attrs } });
      return () => {
        const rows = Array.isArray(attrs.data) ? (attrs.data as Record<string, unknown>[]) : [];
        const columns = Array.isArray(attrs.columns)
          ? (attrs.columns as Array<{ colKey: string; title?: string }>)
          : [];
        return h(
          "div",
          { "data-stub": "TTable" },
          [
            h(
              "div",
              { "data-table-headers": "true" },
              columns.map((col) => h("span", { "data-col-key": col.colKey }, col.title ?? col.colKey))
            ),
            ...rows.map((row, rowIndex) =>
              h(
                "div",
                { key: String(row.id ?? rowIndex), "data-row-id": String(row.id ?? rowIndex) },
                columns.map((col) =>
                  h(
                    "div",
                    { "data-cell-key": col.colKey },
                    slots[col.colKey]?.({ row, rowIndex }) ?? String(row[col.colKey] ?? "")
                  )
                )
              )
            )
          ]
        );
      };
    }
  });

  const app = createSSRApp({
    setup() {
      onServerPrefetch(async () => {
        await Promise.resolve();
      });
      return () => h(component);
    }
  });
  app.use(storeRegistry);
  app.use(router);
  app.component("TTable", tableStub);
  app.component("TLink", linkStub);
  for (const name of [
    "TButton",
    "TInput",
    "TSelect",
    "TDatePicker",
    "TCard",
    "TTabs",
    "TTabPanel",
    "TTag",
    "TTooltip",
    "TPopup",
    "TAlert",
    "TCheckbox",
    "TInputNumber",
    "TPagination",
    "TEmpty",
    "TSpace",
    "TRadioGroup",
    "TRadioButton",
    "TRadio",
    "TDialog",
    "TTextarea",
    "TUpload",
    "TLoading"
  ]) {
    app.component(name, createStub(name));
  }

  const html = await renderToString(app);
  return { html, captured, router };
}

describe("PaymentListPage & RegisteredPaymentExecutionPanel table refactor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCompactViewportCacheForTests();
    createWindowStub();
    mocks.fetchProjects.mockResolvedValue([{ id: "proj-1", name: "西山区示范项目" }]);
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-15T00:00:00.000Z",
      rows: [],
      totals: [],
      notice: ""
    });
    mocks.fetchPaymentLifecycleLedger.mockResolvedValue({
      rows: [
        {
          id: "pay-1",
          paymentNo: "FK-2026-001",
          contractId: "con-1",
          contractNo: "HT-2026-001",
          contractName: "主体结构钢筋采购合同",
          settlementNo: "JS-2026-001",
          projectId: "proj-1",
          project: "西山区示范项目",
          signingParty: "建工总公司",
          counterparty: "云南钢材供应有限公司",
          contractRelationshipLabel: "表内",
          contractTypeLabel: "材料采购",
          paymentSourceLabel: "结算付款",
          paymentMatter: "支付第 2 期主体钢筋进度款，附验收单与发票清单",
          initiatorName: "王经办",
          requestedAmount: "¥120,000.00",
          requestedAmountCents: "12000000",
          paidAmountCents: "5000000",
          approvalStatus: "已批待付",
          approvalTone: "warning",
          paymentStatus: "部分付款",
          paymentTone: "primary",
          currentNode: "已批待付",
          ownerDepartment: "财务部",
          pendingOwner: "出纳",
          stalledFor: "1天",
          returnReason: "—",
          nextAction: "登记实付",
          createdAt: "2026-12-10T02:00:00.000Z",
          updatedAt: "2026-12-11T04:00:00.000Z",
          lifecycleKind: "formal_record",
          ledgerView: "formal_ledger",
          lifecycleUpdatedAt: "2026-12-11T04:00:00.000Z",
          availableActions: [],
          blockedReasons: []
        }
      ],
      view: "formal_ledger",
      hasPersistentDraft: false,
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      statistics: {
        formalRequestedAmountCents: "12000000",
        formalPaidAmountCents: "5000000",
        pendingApproval: 0,
        pendingPayment: 1,
        paid: 0
      },
      columns: []
    });
    mocks.fetchRegisteredPaymentWorkItems.mockResolvedValue({
      items: [
        {
          paymentId: "pay-pending-1",
          paymentRequestId: "pay-pending-1",
          code: "FK-2026-101",
          projectId: "proj-1",
          projectName: "西山区示范项目",
          payeeName: "云南钢材供应有限公司",
          paymentMatter: "主体结构钢材进度款",
          createdAt: "2026-12-10T02:00:00.000Z",
          paidAmountCents: "200000",
          remainingAmountCents: "800000",
          expectedPaymentUpdatedAt: "2026-12-10T03:00:00.000Z"
        }
      ],
      total: 1
    });
    mocks.fetchRecordedPaymentItems.mockResolvedValue({
      items: [
        {
          executionId: "exec-1",
          paymentId: "pay-recorded-1",
          paymentRequestId: "pay-recorded-1",
          code: "FK-2026-088",
          projectId: "proj-1",
          projectName: "盘龙区管网项目",
          payeeName: "昆明混凝土有限公司",
          paymentMatter: "底板商砼结算款",
          createdAt: "2026-12-08T02:00:00.000Z",
          amountCents: "500000",
          paidAt: "2026-12-09",
          registeredByName: "李出纳",
          actualPayerName: "建工公司基本户",
          voucherPending: true,
          canSupplementVoucher: true,
          resultKey: "res-1"
        }
      ],
      total: 1
    });
  });

  it("renders PaymentListPage with 6 elastic dual-track columns, zero ellipsis, footer totals, row-click navigation, and header sort forwarding", async () => {
    const { html, captured, router } = await renderComponent(PaymentListPage);
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(html).toContain("支付第 2 期主体钢筋进度款，附验收单与发票清单");
    expect(html).toContain("表内 · 材料采购 · 结算付款");
    expect(html).toContain("FK-2026-001");
    expect(html).toContain("西山区示范项目");
    expect(html).toContain("主体结构钢筋采购合同");
    expect(html).toContain("云南钢材供应有限公司");
    expect(html).toContain('data-testid="jg-party-pair"');
    expect(plainText).toContain("付款方 建工总公司");
    expect(plainText).toContain("收款方 云南钢材供应有限公司");
    expect(plainText).toContain("120,000.00");
    expect(plainText).toContain("已实付");
    expect(plainText).toContain("50,000.00");
    expect(html).toContain("王经办");
    expect(html).toContain("2026-12-10 10:00");
    expect(html).toContain("jg-status-tag--dot");
    expect(html).toContain("部分付款");
    expect(html).toContain("已批待付");
    expect(html).toContain("出纳");

    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const columns = (tableCall!.attrs.columns as Array<{ colKey: string; ellipsis?: unknown }>) ?? [];
    expect(columns.every((col) => col.ellipsis === false)).toBe(true);
    expect(columns.map((col) => col.colKey)).toEqual([
      "matterSummary",
      "counterparty",
      "requestedAmount",
      "initiatorName",
      "paymentStatus",
      "operation"
    ]);

    const footData = (tableCall!.attrs["foot-data"] ?? tableCall!.attrs.footData) as
      | Array<Record<string, unknown>>
      | undefined;
    expect(footData).toEqual([
      expect.objectContaining({
        __isFoot: true,
        matterSummary: "本页合计（1 笔）",
        requestedAmount: "120,000.00",
        paidAmountCents: "50,000.00"
      })
    ]);

    const onSortChange = tableCall!.attrs.onSortChange as (sort: {
      sortBy: string;
      descending: boolean;
    } | undefined) => void;
    // First click on default createdAt DESC emits undefined in TDesign -> should smoothly toggle to createdAt:asc
    onSortChange(undefined);
    await flushPromises();
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "createdAt:asc" })
    );

    onSortChange({ sortBy: "initiatorName", descending: true });
    await flushPromises();
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    onSortChange({ sortBy: "requestedAmount", descending: false });
    await flushPromises();
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "requestedAmountCents:asc" })
    );

    onSortChange({ sortBy: "paidAmountCents", descending: true });
    await flushPromises();
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "paidAmountCents:desc" })
    );

    // Clearing a non-default column restores default createdAt:desc
    onSortChange(undefined);
    await flushPromises();
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ sort: "createdAt:desc" })
    );

    // Row click opens payment detail while ignoring clicks inside interactive links/buttons
    const pushSpy = vi.spyOn(router, "push");
    const onRowClick = tableCall!.attrs.onRowClick as ((ctx: unknown) => void) | undefined;
    expect(onRowClick).toBeDefined();
    onRowClick?.({
      row: { id: "pay-1" },
      e: { target: { closest: () => ({}) } }
    });
    expect(pushSpy).not.toHaveBeenCalled();

    onRowClick?.({
      row: { id: "pay-1" },
      e: { target: { closest: () => null } }
    });
    expect(pushSpy).toHaveBeenCalledWith("/付款管理/pay-1");
  });

  it("renders RegisteredPaymentExecutionPanel with projectName, payeeName, paymentMatter, and direct JgBusinessRecordLink to payment details", async () => {
    const { html } = await renderComponent(RegisteredPaymentExecutionPanel, ["finance_staff"]);

    expect(html).toContain("FK-2026-101");
    expect(html).toContain("项目：西山区示范项目");
    expect(html).toContain("收款方：云南钢材供应有限公司");
    expect(html).toContain("付款事由：主体结构钢材进度款");
    expect(html).toContain('href="/付款管理/pay-pending-1"');
    expect(html).toContain("办理实付登记");

    expect(html).toContain("FK-2026-088");
    expect(html).toContain("项目：盘龙区管网项目");
    expect(html).toContain("收款方：昆明混凝土有限公司");
    expect(html).toContain("付款事由：底板商砼结算款");
    expect(html).toContain('href="/付款管理/pay-recorded-1"');
    expect(html).toContain("查看登记结果");
  });

  it("hides 新建付款申请 for finance_staff/employee and shows it for contract_staff", async () => {
    const financeView = await renderComponent(PaymentListPage, ["finance_staff"]);
    expect(financeView.html).not.toContain("新建付款申请");

    const employeeView = await renderComponent(PaymentListPage, ["employee"]);
    expect(employeeView.html).not.toContain("新建付款申请");

    const contractView = await renderComponent(PaymentListPage, ["contract_staff"]);
    expect(contractView.html).toContain("新建付款申请");
  });

  it("does not fabricate 部分付款 KPI from formal_ledger subtraction when paginated or on non-formal views", async () => {
    mocks.fetchPaymentLifecycleLedger.mockResolvedValueOnce({
      rows: [
        {
          id: "pay-draft-1",
          paymentNo: "FK-2026-201",
          contractId: "con-1",
          contractNo: "HT-2026-001",
          contractName: "材料采购合同",
          settlementNo: "JS-2026-001",
          projectId: "proj-1",
          project: "西山区示范项目",
          signingParty: "建工总公司",
          counterparty: "云南钢材供应有限公司",
          paymentMatter: "未付款草稿或已撤回余款",
          initiatorName: "王经办",
          requestedAmount: "¥50,000.00",
          requestedAmountCents: "5000000",
          paidAmountCents: "0",
          approvalStatus: "草稿",
          approvalTone: "default",
          paymentStatus: "未付款",
          paymentTone: "default",
          currentNode: "草稿",
          ownerDepartment: "财务部",
          pendingOwner: "—",
          stalledFor: "—",
          returnReason: "—",
          nextAction: "查看",
          createdAt: "2026-12-10T02:00:00.000Z",
          updatedAt: "2026-12-11T04:00:00.000Z",
          lifecycleKind: "formal_record",
          ledgerView: "formal_ledger",
          lifecycleUpdatedAt: "2026-12-11T04:00:00.000Z",
          availableActions: [],
          blockedReasons: []
        }
      ],
      view: "formal_ledger",
      hasPersistentDraft: false,
      pagination: { page: 1, pageSize: 20, total: 25, totalPages: 2 },
      viewCounts: { formal_ledger: 25, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      statistics: {
        formalRequestedAmountCents: "5000000",
        formalPaidAmountCents: "0",
        pendingApproval: 1,
        pendingPayment: 1,
        paid: 1
      },
      columns: []
    });

    const { html } = await renderComponent(PaymentListPage);
    expect(html).toMatch(/<span[^>]*>部分付款<\/span>[\s\S]{0,180}business-status-summary__value[^>]*>—</u);
  });

  it("uses server-provided partiallyPaid count when present in ledger statistics", async () => {
    mocks.fetchPaymentLifecycleLedger.mockResolvedValueOnce({
      rows: [],
      view: "ended",
      hasPersistentDraft: false,
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      viewCounts: { formal_ledger: 25, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      statistics: {
        formalRequestedAmountCents: "5000000",
        formalPaidAmountCents: "1000000",
        pendingApproval: 1,
        pendingPayment: 2,
        partiallyPaid: 3,
        paid: 4
      },
      columns: []
    });

    const { html } = await renderComponent(PaymentListPage, ["finance_staff"], "/付款管理?view=ended");
    expect(html).toMatch(/<span[^>]*>部分付款<\/span>[\s\S]{0,180}business-status-summary__value[^>]*>3</u);
  });

  it("preserves canonical ?projectId= query filter and still resolves legacy ?project= name on initial load", async () => {
    const canonical = await renderComponent(PaymentListPage, ["contract_staff"], "/付款管理?projectId=proj-1");
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ projectId: "proj-1" })
    );
    expect(canonical.router.currentRoute.value.query.projectId).toBe("proj-1");
    expect(canonical.html).toContain("project=proj-1");

    const legacy = await renderComponent(PaymentListPage, ["contract_staff"], "/付款管理?project=西山区示范项目");
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({ projectId: "proj-1" })
    );
    expect(legacy.router.currentRoute.value.query.projectId).toBe("proj-1");
    expect(legacy.html).toContain("project=proj-1");

    // Finance-report drill-down with ?status=paid&q=混凝土
    await renderComponent(
      PaymentListPage,
      ["finance_director"],
      "/付款管理?projectId=proj-1&status=paid&q=混凝土"
    );
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenLastCalledWith(
      "formal_ledger",
      1,
      20,
      expect.objectContaining({
        projectId: "proj-1",
        status: "已付款",
        keyword: "混凝土"
      })
    );
  });

  it("clearly displays 待确定 as payer instead of hiding signingParty when unconfirmed", async () => {
    mocks.fetchPaymentLifecycleLedger.mockResolvedValueOnce({
      rows: [
        {
          id: "pay-pending-payer",
          paymentNo: "FK-2026-301",
          contractId: "con-3",
          contractNo: "HT-2026-301",
          contractName: "临时机械租赁合同",
          settlementNo: "JS-2026-301",
          projectId: "proj-1",
          project: "西山区示范项目",
          signingParty: "待确定",
          counterparty: "昆明机械租赁有限公司",
          paymentMatter: "机械台班费用结算款",
          initiatorName: "张经办",
          requestedAmount: "¥30,000.00",
          requestedAmountCents: "3000000",
          paidAmountCents: "0",
          approvalStatus: "审批中",
          approvalTone: "primary",
          paymentStatus: "未付款",
          paymentTone: "default",
          currentNode: "财务主管",
          ownerDepartment: "财务部",
          pendingOwner: "财务主管",
          stalledFor: "1天",
          returnReason: "—",
          nextAction: "查看",
          createdAt: "2026-12-10T02:00:00.000Z",
          updatedAt: "2026-12-11T04:00:00.000Z",
          lifecycleKind: "formal_record",
          ledgerView: "formal_ledger",
          lifecycleUpdatedAt: "2026-12-11T04:00:00.000Z",
          availableActions: [],
          blockedReasons: []
        }
      ],
      view: "formal_ledger",
      hasPersistentDraft: false,
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      statistics: {
        formalRequestedAmountCents: "3000000",
        formalPaidAmountCents: "0",
        pendingApproval: 1,
        pendingPayment: 0,
        paid: 0
      },
      columns: []
    });

    const { html } = await renderComponent(PaymentListPage);
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(plainText).toContain("付款方 待确定");
    expect(plainText).toContain("收款方 昆明机械租赁有限公司");
  });

  it("deduplicates sourceLabel and paymentSourceLabel for historical takeover rows while exposing relationship and contract type", async () => {
    mocks.fetchPaymentLifecycleLedger.mockResolvedValueOnce({
      rows: [
        {
          id: "pay-hist-1",
          paymentNo: "FK-HIST-001",
          contractId: "con-hist-1",
          contractNo: "HT-HIST-001",
          contractName: "历史接管劳务分包合同",
          settlementNo: "—",
          projectId: "proj-1",
          project: "西山区示范项目",
          signingParty: "建工总公司",
          counterparty: "滇中劳务公司",
          contractRelationshipLabel: "表内",
          contractTypeLabel: "劳务分包",
          sourceLabel: "历史接管期初",
          paymentSourceLabel: "历史接管期初",
          paymentMatter: "历史接管期初已付",
          initiatorName: "系统接管",
          requestedAmount: "¥80,000.00",
          requestedAmountCents: "8000000",
          paidAmountCents: "8000000",
          approvalStatus: "已通过",
          approvalTone: "success",
          paymentStatus: "已付款",
          paymentTone: "success",
          currentNode: "已完成",
          ownerDepartment: "财务部",
          pendingOwner: "—",
          stalledFor: "—",
          returnReason: "—",
          nextAction: "查看",
          createdAt: "2026-12-01T02:00:00.000Z",
          updatedAt: "2026-12-01T02:00:00.000Z",
          lifecycleKind: "formal_record",
          ledgerView: "formal_ledger",
          lifecycleUpdatedAt: "2026-12-01T02:00:00.000Z",
          availableActions: [],
          blockedReasons: []
        }
      ],
      view: "formal_ledger",
      hasPersistentDraft: false,
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { formal_ledger: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      statistics: {
        formalRequestedAmountCents: "8000000",
        formalPaidAmountCents: "8000000",
        pendingApproval: 0,
        pendingPayment: 0,
        paid: 1
      },
      columns: []
    });

    const { html } = await renderComponent(PaymentListPage);
    expect(html).toContain("表内 · 劳务分包");
    expect(html.match(/历史接管期初/g)?.length).toBeGreaterThanOrEqual(1);
    expect(html).not.toContain("表内 · 劳务分包 · 历史接管期初");
  });

  it("renders compact mobile 52px filter drawer trigger and 3-second payment record card with bilateral JgPartyPair on <=767px", async () => {
    resetCompactViewportCacheForTests();
    createWindowStub(true);

    const { html } = await renderComponent(PaymentListPage);
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(html).toContain('data-testid="jg-filter-bar-mobile-trigger"');
    expect(html).toContain('data-mobile-drawer="true"');
    expect(html).toContain("jg-mobile-record-card--compact");
    expect(html).toContain('data-testid="jg-mobile-record-card-parties"');
    expect(html).toContain('data-layout="compact"');
    expect(html).toContain('data-testid="jg-mobile-record-card-secondary-amounts"');
    expect(html).toContain('data-testid="jg-mobile-record-card-footer-meta"');
    expect(html).toContain('class="jg-mobile-record-card__code"');
    expect(plainText).toContain("支付第 2 期主体钢筋进度款，附验收单与发票清单");
    expect(plainText).toContain("FK-2026-001");
    expect(plainText).toContain("西山区示范项目 · 表内 · 材料采购 · 结算付款");
    expect(plainText).toContain("付款方 建工总公司");
    expect(plainText).toContain("收款方 云南钢材供应有限公司");
    expect(plainText).toContain("已实付");
    expect(plainText).toContain("50,000.00");
    expect(plainText).toContain("经办人：王经办 · 2026-12-10 10:00");
    resetCompactViewportCacheForTests();
  });

  it("switches top-level tabs without eager triple-stacking, hides execution tab for non-finance roles, and falls back ?view=my_drafts", async () => {
    // Default /付款管理 renders records tab only (KPI strip above ledger card) without mounting execution or relationship panels
    const defaultView = await renderComponent(PaymentListPage, ["finance_staff"], "/付款管理");
    expect(defaultView.html.indexOf("business-status-summary")).toBeGreaterThan(-1);
    expect(defaultView.html.indexOf("business-status-summary")).toBeLessThan(
      defaultView.html.indexOf("payment-ledger-card")
    );
    expect(defaultView.html).toContain("实付登记与已付");
    expect(defaultView.html).toContain("签约关系对账");
    expect(defaultView.html).not.toContain("我的草稿");
    expect(defaultView.html).not.toContain("共享实付待办");
    expect(mocks.fetchRegisteredPaymentWorkItems).not.toHaveBeenCalled();
    expect(mocks.fetchContractRelationshipLedger).not.toHaveBeenCalled();

    // Legacy ?view=my_drafts falls back to formal_ledger with one-time notice pointing to /付款工作台
    vi.clearAllMocks();
    const legacyDraftView = await renderComponent(
      PaymentListPage,
      ["contract_staff"],
      "/付款管理?view=my_drafts"
    );
    expect(mocks.fetchPaymentLifecycleLedger).toHaveBeenCalledWith(
      "formal_ledger",
      1,
      20,
      expect.any(Object)
    );
    expect(legacyDraftView.html).toContain("付款申请草稿已统一保存在付款工作台草稿箱");
    expect(legacyDraftView.html).toContain("前往付款工作台");
    expect(legacyDraftView.html).not.toContain("实付登记与已付");

    // ?tab=executions mounts RegisteredPaymentExecutionPanel for finance roles, but falls back for contract_staff
    vi.clearAllMocks();
    const financeExecView = await renderComponent(
      PaymentListPage,
      ["finance_staff"],
      "/付款管理?tab=executions"
    );
    expect(financeExecView.html).toContain("共享实付待办");
    expect(mocks.fetchRegisteredPaymentWorkItems).toHaveBeenCalledTimes(1);
    expect(mocks.fetchContractRelationshipLedger).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const contractExecView = await renderComponent(
      PaymentListPage,
      ["contract_staff"],
      "/付款管理?tab=executions"
    );
    expect(contractExecView.html).not.toContain("共享实付待办");
    expect(contractExecView.html).toContain("payment-ledger-card");
    expect(mocks.fetchRegisteredPaymentWorkItems).not.toHaveBeenCalled();

    // ?tab=relationship and legacy ?ledgerSection= / ?reviewId= deep links activate relationship tab
    for (const routePath of [
      "/付款管理?tab=relationship",
      "/付款管理?projectId=proj-1&ledgerSection=receipts",
      "/付款管理?reviewId=rev-1"
    ]) {
      vi.clearAllMocks();
      const relView = await renderComponent(PaymentListPage, ["finance_staff"], routePath);
      expect(relView.html).not.toContain("payment-ledger-card");
      expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalled();
      expect(mocks.fetchRegisteredPaymentWorkItems).not.toHaveBeenCalled();
    }
  });
});
