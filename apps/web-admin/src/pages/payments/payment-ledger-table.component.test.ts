import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick, onServerPrefetch } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { resetCompactViewportCacheForTests } from "../../composables/useCompactViewport";
import { webAdminRoutes } from "../../routes/route-records";

const mocks = vi.hoisted(() => ({
  fetchPaymentWorkbenchUnified: vi.fn(),
  fetchPaymentLedgerCrossCounts: vi.fn(),
  exportPaymentWorkbenchUnified: vi.fn(),
  fetchProjects: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  deleteUserFormDraft: vi.fn(),
  fetchRegisteredPaymentWorkItems: vi.fn(),
  fetchRecordedPaymentItems: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn()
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
  fetchPaymentWorkbenchUnified: mocks.fetchPaymentWorkbenchUnified,
  fetchPaymentLedgerCrossCounts: mocks.fetchPaymentLedgerCrossCounts,
  exportPaymentWorkbenchUnified: mocks.exportPaymentWorkbenchUnified,
  fetchProjects: mocks.fetchProjects
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: mocks.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: mocks.fetchActiveCompanyEntities
}));

vi.mock("../../api/user-form-draft.api", () => ({
  deleteUserFormDraft: mocks.deleteUserFormDraft,
  listUserFormDrafts: vi.fn().mockResolvedValue({ availableActions: ["delete_draft"], drafts: [] })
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
  exportContractRelationshipLedger: mocks.exportContractRelationshipLedger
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
import PaymentWorkbenchListPage from "./PaymentWorkbenchListPage.vue";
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
  initialRoute = "/付款工作台"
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
        return h("div", { "data-stub": "TTable" }, [
          h(
            "div",
            { "data-table-headers": "true" },
            columns.map((col) => h("span", { "data-col-key": col.colKey }, col.title ?? col.colKey))
          ),
          ...rows.map((row, rowIndex) =>
            h(
              "div",
              { key: String(row.rowKey ?? row.id ?? rowIndex), "data-row-id": String(row.rowKey ?? row.id ?? rowIndex) },
              columns.map((col) =>
                h(
                  "div",
                  { "data-cell-key": col.colKey },
                  slots[col.colKey]?.({ row, rowIndex }) ?? String(row[col.colKey] ?? "")
                )
              )
            )
          )
        ]);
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
    "TDropdown",
    "TTextarea",
    "TUpload",
    "TLoading"
  ]) {
    app.component(name, createStub(name));
  }

  const html = await renderToString(app);
  return { html, captured, router };
}

describe("PaymentWorkbenchListPage, PaymentListPage & RegisteredPaymentExecutionPanel table refactor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCompactViewportCacheForTests();
    createWindowStub();
    mocks.fetchProjects.mockResolvedValue([{ id: "proj-1", code: "PRJ-01", name: "西山区示范项目" }]);
    mocks.fetchActiveCompanyEntities.mockResolvedValue([{ id: "comp-1", name: "建工总公司" }]);
    mocks.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "external_construction_enterprise",
      constructionEnterprise: { name: "施工企业甲" },
      generalContractorCompany: null,
      participatingCompanies: []
    });
    mocks.fetchPaymentLedgerCrossCounts.mockResolvedValue({
      paidTotal: 4,
      paidByCategory: { inside: 2, outside: 1, non_contract: 1 },
      unclassifiedCount: 0,
      inProgressTotal: 2,
      inProgressByStage: {
        in_approval: 1,
        approved_pending_payment: 0,
        partially_paid: 1,
        pending_confirm: 0
      }
    });
    mocks.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-15T00:00:00.000Z",
      companies: [{ id: "comp-1", name: "建工总公司" }],
      rows: [
        {
          id: "exec-inside-1",
          paymentRequestId: "pay-1",
          contractId: "con-1",
          projectId: "proj-1",
          projectName: "西山区示范项目",
          section: "payments",
          relationship: "inside",
          relationshipLabel: "表内合同",
          reference: "FK-2026-001",
          name: "主体结构钢筋采购合同",
          signingParty: "建工总公司",
          counterparty: "云南钢材供应有限公司",
          companyEntityId: "comp-1",
          actualPayer: "建工总公司",
          amountCents: "5000000",
          amountLabel: "实际付款净额",
          occurredAt: "2026-12-11T04:00:00.000Z",
          statusLabel: "已实付",
          accountingEffect: "已登记我方实付",
          detailPath: "/付款管理/pay-1",
          sourceMode: "company_execution",
          voucherStatus: "uploaded",
          voucherStatusLabel: "已传凭证"
        }
      ],
      totals: [
        {
          relationship: "inside",
          label: "表内合同实付",
          count: 1,
          knownAmountCents: "5000000",
          unknownAmountCount: 0
        }
      ],
      notice: ""
    });
    mocks.fetchPaymentWorkbenchUnified.mockResolvedValue({
      items: [
        {
          rowKey: "payment_request:pay-1",
          recordKind: "payment_request",
          entityId: "pay-1",
          paymentRequestId: "pay-1",
          draftId: null,
          code: "FK-2026-001",
          title: "支付第 2 期主体钢筋进度款，附验收单与发票清单",
          relationship: "inside",
          relationshipLabel: "表内合同",
          sourceMode: "payment_request",
          sourceModeLabel: "合同付款申请",
          projectId: "proj-1",
          projectName: "西山区示范项目",
          projectContractingMode: "external_construction_enterprise",
          contractId: "con-1",
          contractNo: "HT-2026-001",
          contractName: "主体结构钢筋采购合同",
          signingParty: "建工总公司",
          payeeName: "云南钢材供应有限公司",
          paymentPlanId: null,
          paymentPlanCode: null,
          paymentPlanTitle: null,
          paymentSubjectType: "company",
          requestedAmountCents: "12000000",
          approvedAmountCents: "12000000",
          payableAmountCents: "12000000",
          paidAmountCents: "5000000",
          remainingAmountCents: "7000000",
          voidedRemainingAmountCents: "0",
          isRemainingVoided: false,
          amountDisplay: "¥120,000.00",
          paymentProgressSummary: "已付 ¥50,000.00 · 待付 ¥70,000.00",
          status: "partially_paid",
          statusLabel: "部分付款",
          bucket: "in_progress",
          stage: "partially_paid",
          stageLabel: "部分付款",
          closureKind: null,
          capacitySuspended: false,
          currentHandlerLabel: "出纳",
          currentHandlerNames: ["李出纳"],
          currentHandlerMode: "single",
          isMyTurn: false,
          returnReason: null,
          ownerUserId: "u-1",
          ownerName: "王经办",
          createdAt: "2026-12-10T02:00:00.000Z",
          updatedAt: "2026-12-11T04:00:00.000Z",
          targetPath: "/付款管理/pay-1",
          primaryActionLabel: "去登记实付",
          canDeleteDraft: false,
          canAbandonReturned: false
        }
      ],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      stageCounts: {
        in_approval: 0,
        approved_pending_payment: 0,
        partially_paid: 1,
        pending_confirm: 0,
        returned_for_revision: 0
      },
      paidLedgerCrossCount: {
        canReadLedger: true,
        paidTotal: 4,
        paidByCategory: { inside: 2, outside: 1, non_contract: 1 },
        unclassifiedCount: 0
      }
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

  it("renders PaymentWorkbenchListPage with elastic columns, zero ellipsis, footer totals, row-click navigation, and header sort forwarding", async () => {
    const { html, captured, router } = await renderComponent(PaymentWorkbenchListPage, ["finance_staff"], "/付款工作台");
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(html).toContain("支付第 2 期主体钢筋进度款，附验收单与发票清单");
    expect(html).toContain("FK-2026-001");
    expect(html).toContain("西山区示范项目");
    expect(html).toContain("主体结构钢筋采购合同");
    expect(html).toContain('data-testid="jg-party-pair"');
    expect(plainText).toContain("付款方 建工总公司");
    expect(plainText).toContain("收款方 云南钢材供应有限公司");
    expect(plainText).toContain("¥120,000.00");
    expect(plainText).toContain("已付 ¥50,000.00 · 待付 ¥70,000.00");
    expect(html).toContain("王经办");
    expect(html).toContain("jg-status-tag--dot");
    expect(html).toContain("部分付款");
    expect(html).toContain("李出纳");

    expect(mocks.fetchPaymentWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({ view: "in_progress", page: 1, pageSize: 20 })
    );

    const tableCall = captured.find((item) => item.name === "TTable");
    expect(tableCall).toBeDefined();
    const columns = (tableCall!.attrs.columns as Array<{ colKey: string; ellipsis?: unknown }>) ?? [];
    expect(columns.every((col) => col.ellipsis === false)).toBe(true);

    const footData = (tableCall!.attrs["foot-data"] ?? tableCall!.attrs.footData) as
      | Array<Record<string, unknown>>
      | undefined;
    expect(footData).toEqual([
      expect.objectContaining({
        __isFoot: true,
        amountDisplay: "¥120,000.00"
      })
    ]);

    const onSortChange = tableCall!.attrs.onSortChange as (sort: {
      sortBy: string;
      descending: boolean;
    } | undefined) => void;
    onSortChange({ sortBy: "amountDisplay", descending: false });
    await flushPromises();
    expect(mocks.fetchPaymentWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "amount:asc" })
    );

    const pushSpy = vi.spyOn(router, "push");
    const onRowClick = tableCall!.attrs.onRowClick as ((ctx: unknown) => void) | undefined;
    expect(onRowClick).toBeDefined();
    onRowClick?.({
      row: { targetPath: "/付款管理/pay-1" },
      e: { target: { closest: () => ({}) } }
    });
    expect(pushSpy).not.toHaveBeenCalled();

    onRowClick?.({
      row: { targetPath: "/付款管理/pay-1" },
      e: { target: { closest: () => null } }
    });
    expect(pushSpy).toHaveBeenCalledWith("/付款管理/pay-1");
  });

  it("renders RegisteredPaymentExecutionPanel with projectName, payeeName, paymentMatter, and direct JgBusinessRecordLink to payment details", async () => {
    const { html } = await renderComponent(RegisteredPaymentExecutionPanel, ["finance_staff"], "/付款管理/pay-pending-1");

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

  it("hides 新建付款申请 on PaymentWorkbenchListPage for finance_staff/employee and shows it for contract_staff", async () => {
    const financeView = await renderComponent(PaymentWorkbenchListPage, ["finance_staff"], "/付款工作台");
    expect(financeView.html).not.toContain("新建付款申请");

    const employeeView = await renderComponent(PaymentWorkbenchListPage, ["employee"], "/付款工作台");
    expect(employeeView.html).not.toContain("新建付款申请");

    const contractView = await renderComponent(PaymentWorkbenchListPage, ["contract_staff"], "/付款工作台");
    expect(contractView.html).toContain("新建付款申请");
  });

  it("clearly displays 待确定 as payer when signingParty is missing on PaymentWorkbenchListPage", async () => {
    mocks.fetchPaymentWorkbenchUnified.mockResolvedValueOnce({
      items: [
        {
          rowKey: "payment_request:pay-pending-payer",
          recordKind: "payment_request",
          entityId: "pay-pending-payer",
          paymentRequestId: "pay-pending-payer",
          draftId: null,
          code: "FK-2026-301",
          title: "机械台班费用结算款",
          relationship: "inside",
          relationshipLabel: "表内合同",
          sourceMode: "payment_request",
          sourceModeLabel: "合同付款申请",
          projectId: "proj-1",
          projectName: "西山区示范项目",
          projectContractingMode: "external_construction_enterprise",
          contractId: "con-3",
          contractNo: "HT-2026-301",
          contractName: "临时机械租赁合同",
          signingParty: null,
          payeeName: "昆明机械租赁有限公司",
          paymentPlanId: null,
          paymentPlanCode: null,
          paymentPlanTitle: null,
          paymentSubjectType: "company",
          requestedAmountCents: "3000000",
          approvedAmountCents: null,
          payableAmountCents: "3000000",
          paidAmountCents: "0",
          remainingAmountCents: "3000000",
          voidedRemainingAmountCents: "0",
          isRemainingVoided: false,
          amountDisplay: "¥30,000.00",
          paymentProgressSummary: null,
          status: "in_approval",
          statusLabel: "审批中",
          bucket: "in_progress",
          stage: "in_approval",
          stageLabel: "审批中",
          closureKind: null,
          capacitySuspended: false,
          currentHandlerLabel: "财务主管",
          isMyTurn: false,
          returnReason: null,
          ownerUserId: "u-2",
          ownerName: "张经办",
          createdAt: "2026-12-10T02:00:00.000Z",
          updatedAt: "2026-12-11T04:00:00.000Z",
          targetPath: "/付款管理/pay-pending-payer",
          primaryActionLabel: "查看详情",
          canDeleteDraft: false,
          canAbandonReturned: false
        }
      ],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 1, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      stageCounts: {
        in_approval: 1,
        approved_pending_payment: 0,
        partially_paid: 0,
        pending_confirm: 0,
        returned_for_revision: 0
      },
      paidLedgerCrossCount: {
        canReadLedger: true,
        paidTotal: 0,
        paidByCategory: { inside: 0, outside: 0, non_contract: 0 },
        unclassifiedCount: 0
      }
    });

    const { html } = await renderComponent(PaymentWorkbenchListPage, ["finance_staff"], "/付款工作台");
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(plainText).toContain("付款方 待确定");
    expect(plainText).toContain("收款方 昆明机械租赁有限公司");
  });

  it("renders compact mobile 52px filter drawer trigger and payment record card with bilateral JgPartyPair on <=767px", async () => {
    resetCompactViewportCacheForTests();
    createWindowStub(true);

    const { html } = await renderComponent(PaymentWorkbenchListPage, ["finance_staff"], "/付款工作台");
    const plainText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(html).toContain('data-testid="jg-filter-bar-mobile-trigger"');
    expect(html).toContain('data-mobile-drawer="true"');
    expect(html).toContain("jg-mobile-record-card--compact");
    expect(html).toContain('data-testid="jg-mobile-record-card-parties"');
    expect(html).toContain('data-testid="jg-mobile-record-card-footer-meta"');
    expect(plainText).toContain("支付第 2 期主体钢筋进度款，附验收单与发票清单");
    expect(plainText).toContain("FK-2026-001");
    expect(plainText).toContain("付款方 建工总公司");
    expect(plainText).toContain("收款方 云南钢材供应有限公司");
    resetCompactViewportCacheForTests();
  });

  it("renders PaymentListPage (/付款管理) strictly as a single paid-facts ledger without triple-stacking and preserves ?projectId= / ?payment= filters", async () => {
    const { html } = await renderComponent(
      PaymentListPage,
      ["finance_director"],
      "/付款管理?projectId=proj-1&payment=FK-2026-001"
    );

    expect(html).toContain("合同付款台账");
    expect(html).toContain("已实付合同付款总台账");
    expect(html).toContain("FK-2026-001");
    expect(html).toContain("已传凭证");
    expect(html).not.toContain("实付登记与已付");
    expect(html).not.toContain("共享实付待办");
    expect(html).not.toContain("签约关系对账");
    expect(mocks.fetchRegisteredPaymentWorkItems).not.toHaveBeenCalled();
    expect(mocks.fetchContractRelationshipLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        section: "payments",
        projectId: "proj-1",
        keyword: "FK-2026-001"
      })
    );
    expect(mocks.fetchPaymentLedgerCrossCounts).toHaveBeenCalledWith({ projectId: "proj-1" });
  });
});
