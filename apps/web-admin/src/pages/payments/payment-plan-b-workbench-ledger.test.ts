import type { RoleKey } from "@jiangkong/shared-domain";
import { createSSRApp, defineComponent, effectScope, h, nextTick, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import type { PaymentWorkbenchUnifiedRow } from "../../api/payment-core.api";

const runtime = vi.hoisted(() => ({
  mountedHooks: [] as Array<() => unknown>,
  fetchPaymentWorkbenchUnified: vi.fn(),
  fetchPaymentLedgerCrossCounts: vi.fn(),
  exportPaymentWorkbenchUnified: vi.fn(),
  fetchContractRelationshipLedger: vi.fn(),
  exportContractRelationshipLedger: vi.fn(),
  fetchProjects: vi.fn(),
  fetchActiveCompanyEntities: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  deleteUserFormDraft: vi.fn(),
  fetchFundsWorkbench: vi.fn(),
  fetchFundFlowLedger: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

const routeState = reactive<{
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  hash: string;
}>({
  path: "/付款工作台",
  params: {},
  query: {},
  hash: ""
});

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => unknown) => {
      runtime.mountedHooks.push(fn);
    },
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => routeState,
    useRouter: () => ({
      push: runtime.routerPush,
      replace: runtime.routerReplace,
      resolve: (to: unknown) => ({ href: typeof to === "string" ? to : "/resolved" })
    })
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  fetchPaymentWorkbenchUnified: runtime.fetchPaymentWorkbenchUnified,
  fetchPaymentLedgerCrossCounts: runtime.fetchPaymentLedgerCrossCounts,
  exportPaymentWorkbenchUnified: runtime.exportPaymentWorkbenchUnified,
  fetchProjects: runtime.fetchProjects,
  saveBlob: vi.fn()
}));

vi.mock("../../api/contract-relationship-ledger.api", () => ({
  fetchContractRelationshipLedger: runtime.fetchContractRelationshipLedger,
  exportContractRelationshipLedger: runtime.exportContractRelationshipLedger
}));

vi.mock("../../api/company-entity.api", () => ({
  fetchActiveCompanyEntities: runtime.fetchActiveCompanyEntities
}));

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...actual,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/user-form-draft.api", () => ({
  deleteUserFormDraft: runtime.deleteUserFormDraft,
  listUserFormDrafts: vi.fn().mockResolvedValue({ availableActions: ["delete_draft"], drafts: [] })
}));

vi.mock("../../api/funds-workbench.api", () => ({
  fetchFundsWorkbench: runtime.fetchFundsWorkbench
}));

vi.mock("../../api/fund-flow.api", () => ({
  fetchFundFlowLedger: runtime.fetchFundFlowLedger,
  exportFundFlowLedger: vi.fn()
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

import PaymentWorkbenchListPage from "./PaymentWorkbenchListPage.vue";
import FullPaymentLedgerPanel from "./components/FullPaymentLedgerPanel.vue";
import FundsWorkbenchPage from "../funds/FundsWorkbenchPage.vue";
import FundFlowPage from "../fund-flow/FundFlowPage.vue";

function createStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots.default?.(),
          slots.suffix?.(),
          ...(name === "TTable" ? [] : [slots.operation?.()])
        ]);
    }
  });
}

function setupAuth(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const registry = createStoreRegistry();
  setActiveStoreRegistry(registry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-p2-test",
    name: "测试账号",
    phone: null,
    mustChangePassword: false,
    roleKeys,
    globalRoleKeys
  };
  return registry;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function runSetup<T>(component: unknown, props: Record<string, unknown> = {}) {
  const scope = effectScope();
  const setupFn = (
    component as {
      setup: (p: Record<string, unknown>, ctx: { emit: () => void; expose: () => void }) => T;
    }
  ).setup;
  const vm = scope.run(() => setupFn(props, { emit: () => undefined, expose: () => undefined }))!;
  return { scope, vm };
}

async function renderSsr(component: unknown, props: Record<string, unknown>, roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const registry = setupAuth(roleKeys, globalRoleKeys);
  const router = createRouter({ history: createMemoryHistory(), routes: webAdminRoutes });
  await router.push(routeState.path);
  await router.isReady();
  const app = createSSRApp({ render: () => h(component as never, props) });
  app.use(registry);
  app.use(router);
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
    "TTable",
    "TLink",
    "TLoading",
    "TSkeleton",
    "TDescriptions",
    "TDescriptionsItem"
  ]) {
    app.component(name, createStub(name));
  }
  return renderToString(app);
}

function sampleUnifiedPaymentRow(overrides: Partial<PaymentWorkbenchUnifiedRow> = {}): PaymentWorkbenchUnifiedRow {
  return {
    rowKey: "payment_request:pr-1",
    recordKind: "payment_request",
    entityId: "pr-1",
    paymentRequestId: "pr-1",
    draftId: null,
    code: "FK-2026-1001",
    title: "主体钢筋第 2 期进度款",
    relationship: "inside",
    relationshipLabel: "表内合同",
    sourceMode: "payment_request",
    sourceModeLabel: "合同付款申请",
    projectId: "proj-1",
    projectName: "测试项目A",
    projectContractingMode: "external_construction_enterprise",
    contractId: "con-1",
    contractNo: "HT-2026-001",
    contractName: "钢筋采购合同",
    signingParty: "我方一公司",
    payeeName: "钢材供应商",
    paymentPlanId: null,
    paymentPlanCode: null,
    paymentPlanTitle: null,
    paymentSubjectType: "company",
    requestedAmountCents: "10000000",
    approvedAmountCents: "10000000",
    payableAmountCents: "10000000",
    paidAmountCents: "4000000",
    remainingAmountCents: "6000000",
    voidedRemainingAmountCents: "0",
    isRemainingVoided: false,
    amountDisplay: "¥100,000.00",
    paymentProgressSummary: "已付 ¥40,000.00 · 待付 ¥60,000.00",
    status: "partially_paid",
    statusLabel: "部分付款",
    bucket: "in_progress",
    stage: "partially_paid",
    stageLabel: "部分付款",
    closureKind: null,
    capacitySuspended: false,
    currentHandlerLabel: "出纳",
    isMyTurn: false,
    returnReason: null,
    ownerUserId: "u-1",
    ownerName: "合同员甲",
    createdAt: "2026-12-28T01:00:00.000Z",
    updatedAt: "2026-12-29T02:00:00.000Z",
    targetPath: "/付款管理/pr-1",
    primaryActionLabel: "去登记实付",
    canDeleteDraft: false,
    canAbandonReturned: false,
    ...overrides
  };
}

describe("Plan B Phase 2: Payment Workbench vs Formal Contract Payment Ledger & Funds Scope Tips", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.mountedHooks.length = 0;
    routeState.path = "/付款工作台";
    routeState.params = {};
    routeState.query = {};
    routeState.hash = "";
    vi.stubGlobal("window", {
      history: { state: {} },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    });

    runtime.fetchProjects.mockResolvedValue([
      { id: "proj-1", code: "PRJ-01", name: "测试项目A" },
      { id: "proj-2", code: "PRJ-02", name: "自营示范项目" }
    ]);
    runtime.fetchActiveCompanyEntities.mockResolvedValue([
      { id: "comp-1", name: "我方一公司" },
      { id: "comp-2", name: "我方二公司" }
    ]);
    runtime.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "external_construction_enterprise",
      constructionEnterprise: { name: "施工企业A" },
      generalContractorCompany: null,
      participatingCompanies: []
    });
    runtime.fetchPaymentWorkbenchUnified.mockResolvedValue({
      items: [sampleUnifiedPaymentRow()],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      viewCounts: { in_progress: 5, my_drafts: 2, returned_for_revision: 1, ended: 3 },
      stageCounts: {
        in_approval: 2,
        approved_pending_payment: 1,
        partially_paid: 1,
        pending_confirm: 1,
        returned_for_revision: 1
      },
      paidLedgerCrossCount: {
        canReadLedger: true,
        paidTotal: 14,
        paidByCategory: { inside: 8, outside: 4, non_contract: 2 },
        unclassifiedCount: 0
      }
    });
    runtime.fetchPaymentLedgerCrossCounts.mockResolvedValue({
      paidTotal: 4,
      paidByCategory: { inside: 2, outside: 1, non_contract: 1 },
      unclassifiedCount: 1,
      inProgressTotal: 5,
      inProgressByStage: {
        in_approval: 2,
        approved_pending_payment: 1,
        partially_paid: 1,
        pending_confirm: 1
      }
    });
    runtime.fetchContractRelationshipLedger.mockResolvedValue({
      readAt: "2026-12-30T00:00:00.000Z",
      companies: [{ id: "comp-1", name: "我方一公司" }],
      rows: [
        {
          id: "pay-exec-inside-1",
          paymentRequestId: "pr-inside-1",
          contractId: "con-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "payments",
          relationship: "inside",
          relationshipLabel: "表内合同",
          reference: "FK-BN-001",
          name: "表内钢筋合同",
          signingParty: "我方一公司",
          counterparty: "钢材商甲",
          companyEntityId: "comp-1",
          actualPayer: "我方二公司",
          amountCents: "5000000",
          amountLabel: "实际付款净额",
          occurredAt: "2026-12-10T00:00:00.000Z",
          statusLabel: "已实付",
          accountingEffect: "跨主体代付，计入往来",
          detailPath: "/付款管理/pr-inside-1",
          sourceMode: "proxy_execution",
          voucherStatus: "uploaded",
          voucherStatusLabel: "已传凭证"
        },
        {
          id: "pay-exec-outside-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "payments",
          relationship: "outside",
          relationshipLabel: "表外合同",
          reference: "FK-BW-001",
          name: "表外劳务合同",
          signingParty: "施工企业A",
          counterparty: "劳务班组",
          companyEntityId: null,
          actualPayer: "施工企业A",
          amountCents: "2000000",
          amountLabel: "实际付款净额",
          occurredAt: "2026-12-11T00:00:00.000Z",
          statusLabel: "已实付",
          accountingEffect: "表外施工企业实付",
          detailPath: "/项目经营?projectId=proj-1",
          sourceMode: "affiliate_payment",
          voucherStatus: "pending",
          voucherStatusLabel: "待补凭证"
        },
        {
          id: "pay-exec-noncontract-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "payments",
          relationship: "non_contract",
          relationshipLabel: "无合同支出",
          reference: "ZFK-001",
          name: "临时抢修垫付转挂",
          signingParty: "我方一公司",
          counterparty: "抢修队",
          companyEntityId: "comp-1",
          actualPayer: "我方一公司",
          amountCents: "800000",
          amountLabel: "实际付款净额",
          occurredAt: "2026-12-12T00:00:00.000Z",
          statusLabel: "已实付",
          accountingEffect: "暂付款转挂",
          detailPath: "/待补合同暂付款/zfk-1",
          sourceMode: "temp_advance_conversion",
          voucherStatus: "exempt",
          voucherStatusLabel: "免传凭证"
        },
        {
          id: "pay-exec-unclassified-1",
          projectId: "proj-1",
          projectName: "测试项目A",
          section: "payments",
          relationship: "unclassified",
          relationshipLabel: "待确认分类",
          reference: "FK-UN-001",
          name: "历史接管待确认款",
          signingParty: "待核对",
          counterparty: "待核对收款方",
          companyEntityId: null,
          actualPayer: null,
          amountCents: "300000",
          amountLabel: "实际付款净额",
          occurredAt: "2026-12-13T00:00:00.000Z",
          statusLabel: "已实付",
          accountingEffect: "历史接管期初",
          detailPath: "/历史合同接管?projectId=proj-1",
          sourceMode: "legacy_takeover",
          voucherStatus: "not_applicable",
          voucherStatusLabel: "无需凭证"
        }
      ],
      totals: [
        { relationship: "inside", label: "表内合同实付", count: 1, knownAmountCents: "5000000", unknownAmountCount: 0 },
        { relationship: "outside", label: "表外合同实付", count: 1, knownAmountCents: "2000000", unknownAmountCount: 0 },
        { relationship: "non_contract", label: "无合同支出", count: 1, knownAmountCents: "800000", unknownAmountCount: 0 },
        { relationship: "unclassified", label: "待确认分类", count: 1, knownAmountCents: "300000", unknownAmountCount: 0 }
      ],
      notice: ""
    });
    runtime.fetchFundsWorkbench.mockResolvedValue({ items: [], counts: { all: 0, pending_payment: 0, pending_voucher: 0, completed: 0 } });
    runtime.fetchFundFlowLedger.mockResolvedValue({
      rows: [],
      summary: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      projects: [],
      accounts: []
    });
  });

  it("renders PaymentWorkbenchListPage with 4 tabs, 5 stage pills, cross-link for ledger roles, and strict ledger hiding for the 4 creator-only roles", async () => {
    const ledgerRoleHtml = await renderSsr(PaymentWorkbenchListPage, {}, ["finance_director"], ["finance_director"]);
    expect(ledgerRoleHtml).toContain("付款工作台");
    expect(ledgerRoleHtml).toContain("查看合同付款台账");
    expect(ledgerRoleHtml).toContain("前往资金办理工作台");
    expect(ledgerRoleHtml).not.toContain("新建付款申请");
    expect(ledgerRoleHtml).not.toContain("我的草稿");
    expect(ledgerRoleHtml).toContain("审批中");
    expect(ledgerRoleHtml).toContain("已批待付");
    expect(ledgerRoleHtml).toContain("部分付款");
    expect(ledgerRoleHtml).toContain("待确认补录/更正");
    expect(ledgerRoleHtml).toContain("退回待修改");

    for (const creatorRole of ["contract_staff", "material_staff", "material_director", "engineering_director"] as const) {
      const html = await renderSsr(PaymentWorkbenchListPage, {}, [creatorRole], []);
      expect(html, `${creatorRole} 不应看到合同付款台账入口`).not.toContain("查看合同付款台账");
      expect(html, `${creatorRole} 不应看到正式实付计数`).not.toContain("已实际付出的");
      expect(html, `${creatorRole} 应显示本人范围副标题`).toContain("查看与跟进本人发起的合同付款申请与草稿。");
      expect(html, `${creatorRole} 应可新建付款申请`).toContain("新建付款申请");
      expect(html, `${creatorRole} 应可见我的草稿页签`).toContain("我的草稿");
    }
  });

  it("seamlessly redirects legacy create/edit deep links on /付款工作台 to /付款工作台/新建 preserving all query params", async () => {
    const legacyQueries: Array<Record<string, string>> = [
      { draftId: "draft-123" },
      { editPaymentId: "pay-456" },
      { resubmitPaymentId: "pay-789" },
      { contract: "ht-1", project: "proj-1" },
      { project: "proj-1" }
    ];
    for (const legacyQuery of legacyQueries) {
      vi.clearAllMocks();
      runtime.mountedHooks.length = 0;
      routeState.path = "/付款工作台";
      routeState.query = { ...legacyQuery };
      setupAuth(["contract_staff"]);
      const { scope } = runSetup(PaymentWorkbenchListPage);
      for (const hook of runtime.mountedHooks) await hook();
      await flush();

      expect(runtime.routerReplace).toHaveBeenCalledWith({
        path: "/付款工作台/新建",
        query: legacyQuery
      });
      expect(runtime.fetchPaymentWorkbenchUnified).not.toHaveBeenCalled();
      scope.stop();
    }
  });

  it("handles stage pills, #1009 short-close progress display, draft deletion, self-operated outside reset, export, and null-safe responses on PaymentWorkbenchListPage", async () => {
    setupAuth(["contract_director"], ["contract_director"]);
    const { scope, vm } = runSetup<{
      activeTab: { value: string };
      serverFilters: { projectId: string; relationship: string; stage: string; keyword: string; sort: string };
      unifiedRows: { value: PaymentWorkbenchUnifiedRow[] };
      viewCounts: { value: { in_progress: number; my_drafts: number; returned_for_revision: number; ended: number } };
      activeUnifiedColumns: { value: Array<{ key: string; defaultVisible?: boolean; required?: boolean }> };
      stageSummaryPills: { value: Array<{ key: string; label: string; count: number; active: boolean }> };
      isSelectedProjectSelfOperated: { value: boolean };
      handleStagePillClick: (key: "in_approval" | "approved_pending_payment" | "partially_paid" | "pending_confirm") => void;
      resolveProgressSubtext: (row: PaymentWorkbenchUnifiedRow) => string;
      requestDeleteDraft: (row: PaymentWorkbenchUnifiedRow) => void;
      confirmDeleteDraft: () => Promise<void>;
      handleMoreActionOption: (option: { value: string }) => void;
      loadUnifiedWorkbench: () => Promise<void>;
    }>(PaymentWorkbenchListPage);

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    // Partial payment & #1009 short-close progress formatting
    expect(vm.resolveProgressSubtext(sampleUnifiedPaymentRow())).toBe("已付 ¥40,000.00 · 待付 ¥60,000.00");
    expect(
      vm.resolveProgressSubtext(
        sampleUnifiedPaymentRow({
          bucket: "ended",
          closureKind: "short_closed_void",
          isRemainingVoided: true,
          paidAmountCents: "4000000",
          voidedRemainingAmountCents: "6000000",
          remainingAmountCents: "0",
          paymentProgressSummary: null
        })
      )
    ).toBe("已实付 ¥40,000.00 · 余款 ¥60,000.00 作废");

    // Stage pills cover the 4 in-progress stages only (without duplicating the returned_for_revision tab)
    expect(vm.stageSummaryPills.value.map((p) => p.key)).toEqual([
      "in_approval",
      "approved_pending_payment",
      "partially_paid",
      "pending_confirm"
    ]);
    vm.handleStagePillClick("pending_confirm");
    await flush();
    expect(runtime.fetchPaymentWorkbenchUnified).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: "in_progress", stage: "pending_confirm" })
    );

    vm.activeTab.value = "returned_for_revision";
    await flush();
    expect(vm.activeTab.value).toBe("returned_for_revision");
    expect(vm.serverFilters.stage).toBe("");
    expect(vm.activeUnifiedColumns.value.find((c) => c.key === "returnReason")?.defaultVisible).toBe(true);

    // Draft deletion calls deleteUserFormDraft
    runtime.deleteUserFormDraft.mockResolvedValueOnce(undefined);
    vm.requestDeleteDraft(
      sampleUnifiedPaymentRow({
        recordKind: "user_form_draft",
        draftId: "draft-99",
        canDeleteDraft: true
      })
    );
    await vm.confirmDeleteDraft();
    expect(runtime.deleteUserFormDraft).toHaveBeenCalledWith("draft-99");

    // Export forwards columns & filters
    runtime.exportPaymentWorkbenchUnified.mockResolvedValueOnce(undefined);
    vm.handleMoreActionOption({ value: "export_current" });
    await flush();
    expect(runtime.exportPaymentWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "returned_for_revision",
        columns: expect.arrayContaining(["code", "returnReason"])
      })
    );

    // Self-operated project clears outside relationship filter
    runtime.fetchProjectOperatingProfile.mockResolvedValueOnce({
      projectId: "proj-2",
      contractingMode: "self_operated_general_contract",
      constructionEnterprise: null,
      generalContractorCompany: { name: "我方总包" },
      participatingCompanies: []
    });
    vm.serverFilters.relationship = "outside";
    vm.serverFilters.projectId = "proj-2";
    await flush();
    expect(vm.isSelectedProjectSelfOperated.value).toBe(true);
    expect(vm.serverFilters.relationship).toBe("");

    // Null/malformed response fallback must not crash
    runtime.fetchPaymentWorkbenchUnified.mockResolvedValueOnce({} as never);
    await vm.loadUnifiedWorkbench();
    expect(vm.unifiedRows.value).toEqual([]);
    expect(vm.viewCounts.value).toEqual({
      in_progress: 0,
      my_drafts: 0,
      returned_for_revision: 0,
      ended: 0
    });

    scope.stop();
  });

  it("opens readonly summary without self-loop for /付款工作台 targetPath even when paymentRequestId is set, and preserves initial URL ?sort param", async () => {
    routeState.path = "/付款工作台";
    routeState.query = { view: "returned_for_revision", sort: "amount:desc" };
    setupAuth(["finance_director"], ["finance_director"]);
    const { scope, vm } = runSetup<{
      serverFilters: { sort: string };
      readonlySummaryVisible: { value: boolean };
      readonlySummaryRow: { value: PaymentWorkbenchUnifiedRow | null };
      hasUnifiedTargetPath: (row: PaymentWorkbenchUnifiedRow) => boolean;
      resolvedActionLabel: (row: PaymentWorkbenchUnifiedRow) => string;
      handleUnifiedRowClick: (context: { row: PaymentWorkbenchUnifiedRow }) => void;
    }>(PaymentWorkbenchListPage);

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    // URL ?sort=amount:desc must not be overwritten by persisted default sort
    expect(vm.serverFilters.sort).toBe("amount:desc");
    expect(runtime.fetchPaymentWorkbenchUnified).toHaveBeenCalledWith(
      expect.objectContaining({ view: "returned_for_revision", sort: "amount:desc" })
    );

    // Self-loop targetPath="/付款工作台" with non-null paymentRequestId must fall back to readonly summary dialog
    const returnedNonApplicantRow = sampleUnifiedPaymentRow({
      paymentRequestId: "pr-ret-non-applicant",
      bucket: "returned_for_revision",
      stage: "returned",
      targetPath: "/付款工作台",
      primaryActionLabel: "查看摘要",
      returnReason: "收款账号有误"
    });
    expect(vm.hasUnifiedTargetPath(returnedNonApplicantRow)).toBe(false);
    expect(vm.resolvedActionLabel(returnedNonApplicantRow)).toBe("查看摘要");
    vm.handleUnifiedRowClick({ row: returnedNonApplicantRow });
    expect(runtime.routerPush).not.toHaveBeenCalled();
    expect(vm.readonlySummaryVisible.value).toBe(true);
    expect(vm.readonlySummaryRow.value?.paymentRequestId).toBe("pr-ret-non-applicant");

    scope.stop();
  });

  it("reconciles FullPaymentLedgerPanel 3 subtotal cards + unclassified alert === rows, hides outside on self-operated, highlights proxy payers, prevents dead links, and syncs export filters", async () => {
    routeState.path = "/付款管理";
    setupAuth(["finance_director"], ["finance_director"]);
    const { scope, vm } = runSetup<{
      filters: {
        relationship: string;
        sourceMode: string;
        projectId: string;
        companyEntityId: string;
        asOf: string;
        dateFrom: string;
        dateTo: string;
        keyword: string;
        sort: string;
      };
      subtotalCards: { value: Array<{ key: string; count: number }> };
      sourceModeOptions: { value: ReadonlyArray<{ label: string; value: string }> };
      unclassifiedCount: { value: number };
      displayedRows: { value: Array<{ id: string; relationship: string; detailPath?: string | null }> };
      inProgressTotalDisplay: { value: number };
      isSelectedProjectSelfOperated: { value: boolean };
      isProxyPayerRow: (row: { signingParty?: string | null; actualPayer?: string | null }) => boolean;
      rowDetailTarget: (row: { relationship: string; detailPath?: string | null; paymentRequestId?: string | null }) => string;
      openReadonlySummary: (row: unknown) => void;
      readonlySummaryVisible: { value: boolean };
      toggleCategoryCard: (key: "inside" | "outside" | "non_contract") => void;
      toggleUnclassifiedFilter: () => void;
      loadLedger: () => Promise<void>;
      exportFilteredLedger: () => Promise<void>;
    }>(FullPaymentLedgerPanel, { canExportLedger: true });

    for (const hook of runtime.mountedHooks) await hook();
    await flush();

    // Cross-counts & 3 subtotal cards (NEVER upward/owner!) + unclassified === total rows (4)
    expect(vm.inProgressTotalDisplay.value).toBe(5);
    expect(vm.subtotalCards.value.map((c) => c.key)).toEqual(["inside", "outside", "non_contract"]);
    const cardsSum = vm.subtotalCards.value.reduce((acc, card) => acc + card.count, 0);
    expect(cardsSum + vm.unclassifiedCount.value).toBe(vm.displayedRows.value.length);

    // Proxy payer highlight detection
    expect(vm.isProxyPayerRow({ signingParty: "我方一公司", actualPayer: "我方二公司" })).toBe(true);
    expect(vm.isProxyPayerRow({ signingParty: "我方一公司", actualPayer: "我方一公司" })).toBe(false);

    // Clicking unclassified filters to unclassified row; clicking inside filters to inside
    vm.toggleUnclassifiedFilter();
    expect(vm.displayedRows.value).toHaveLength(1);
    expect(vm.displayedRows.value[0].relationship).toBe("unclassified");
    vm.toggleCategoryCard("inside");
    expect(vm.displayedRows.value).toHaveLength(1);
    expect(vm.displayedRows.value[0].relationship).toBe("inside");

    // Zero dead links: unauthorized detailPath falls back to "" -> opens readonly summary dialog
    setupAuth(["project_manager"], []);
    const pm = runSetup<{
      rowDetailTarget: (row: { relationship: string; detailPath?: string | null; paymentRequestId?: string | null }) => string;
      openReadonlySummary: (row: unknown) => void;
      readonlySummaryVisible: { value: boolean };
    }>(FullPaymentLedgerPanel, { canExportLedger: false });
    expect(pm.vm.rowDetailTarget({ relationship: "unclassified", detailPath: "/历史合同接管?projectId=proj-1" })).toBeNull();
    pm.vm.openReadonlySummary({ id: "pay-exec-unclassified-1", reference: "FK-UN-001" });
    expect(pm.vm.readonlySummaryVisible.value).toBe(true);
    pm.scope.stop();

    // Synced export sends appliedFilters snapshot (not unsubmitted keyword edits)
    vm.filters.projectId = "proj-1";
    vm.filters.sourceMode = "proxy_execution";
    vm.filters.companyEntityId = "comp-1";
    vm.filters.asOf = "2026-12-31";
    vm.filters.dateFrom = "2026-12-01";
    vm.filters.dateTo = "2026-12-31";
    vm.filters.keyword = "钢筋";
    await vm.loadLedger();
    vm.filters.keyword = "未点查询的新关键词";
    await vm.exportFilteredLedger();
    expect(runtime.exportContractRelationshipLedger).toHaveBeenCalledWith(
      expect.objectContaining({
        section: "payments",
        relationship: "inside",
        sourceMode: "proxy_execution",
        projectId: "proj-1",
        companyEntityId: "comp-1",
        asOf: "2026-12-31",
        dateFrom: "2026-12-01",
        dateTo: "2026-12-31",
        keyword: "钢筋"
      })
    );

    // Self-operated project hides outside card (2 cards), hides affiliate_payment sourceMode, clears outside & sourceMode=affiliate_payment, and reloads ledger
    runtime.fetchProjectOperatingProfile.mockResolvedValueOnce({
      projectId: "proj-2",
      contractingMode: "self_operated_general_contract",
      constructionEnterprise: null,
      generalContractorCompany: { name: "我方总包" },
      participatingCompanies: []
    });
    const ledgerCallsBeforeSwitch = runtime.fetchContractRelationshipLedger.mock.calls.length;
    vm.filters.relationship = "outside";
    vm.filters.sourceMode = "affiliate_payment";
    vm.filters.projectId = "proj-2";
    await flush();
    expect(vm.isSelectedProjectSelfOperated.value).toBe(true);
    expect(vm.subtotalCards.value.map((c) => c.key)).toEqual(["inside", "non_contract"]);
    expect(vm.sourceModeOptions.value.map((opt) => opt.value)).not.toContain("affiliate_payment");
    expect(vm.filters.relationship).toBe("");
    expect(vm.filters.sourceMode).toBe("");
    expect(runtime.fetchContractRelationshipLedger.mock.calls.length).toBeGreaterThan(ledgerCallsBeforeSwitch);
    expect(runtime.fetchContractRelationshipLedger).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ sourceMode: "affiliate_payment" })
    );

    scope.stop();
  });

  it("aligns PaymentWorkbenchListPage export capability with backend SENSITIVE_LEDGER_READ_ROLE_KEYS (including general_manager & project_manager) and prevents stale race overrides", async () => {
    for (const sensitiveRole of ["general_manager", "deputy_general_manager", "project_manager", "comprehensive_staff"] as const) {
      setupAuth([sensitiveRole], sensitiveRole === "project_manager" ? [] : [sensitiveRole]);
      const { scope, vm } = runSetup<{ canExportLedger: { value: boolean } }>(PaymentWorkbenchListPage);
      expect(vm.canExportLedger.value, `${sensitiveRole} 应开放付款工作台导出`).toBe(true);
      scope.stop();
    }

    // Stale async response on FullPaymentLedgerPanel must not overwrite newer response
    setupAuth(["finance_director"], ["finance_director"]);
    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    runtime.fetchContractRelationshipLedger
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    const { scope: ledgerScope, vm: ledgerVm } = runSetup<{
      displayedRows: { value: Array<{ id: string }> };
      loadLedger: () => Promise<void>;
    }>(FullPaymentLedgerPanel, { canExportLedger: true });
    const firstPromise = ledgerVm.loadLedger();
    const secondPromise = ledgerVm.loadLedger();
    resolveSecond({
      readAt: "2026-12-30T00:00:00.000Z",
      rows: [{ id: "newer-row", relationship: "inside" }],
      totals: [],
      notice: ""
    });
    await secondPromise;
    resolveFirst({
      readAt: "2026-12-30T00:00:00.000Z",
      rows: [{ id: "stale-row", relationship: "inside" }],
      totals: [],
      notice: ""
    });
    await firstPromise;
    expect(ledgerVm.displayedRows.value.map((r) => r.id)).toEqual(["newer-row"]);
    ledgerScope.stop();
  });

  it("renders scope light tips with role-gated cross-links on FundsWorkbenchPage and FundFlowPage", async () => {
    routeState.path = "/统一资金办理工作台";
    const fundsHtml = await renderSsr(FundsWorkbenchPage, {}, ["finance_staff"], ["finance_staff"]);
    expect(fundsHtml).toContain('data-testid="funds-workbench-scope-tip"');
    expect(fundsHtml).toContain("全站待付支出申请单");
    expect(fundsHtml).toContain("前往资金流水明细账");

    routeState.path = "/资金流水";
    const flowHtml = await renderSsr(FundFlowPage, {}, ["finance_staff"], ["finance_staff"]);
    expect(flowHtml).toContain('data-testid="fund-flow-scope-tip"');
    expect(flowHtml).toContain("全站已入账现金流分录");
    expect(flowHtml).toContain("前往资金办理工作台");

    // Finance accountant (no fund_handling_workbench access) sees scope tip on FundFlowPage without unauthorized button
    const accountantFlowHtml = await renderSsr(FundFlowPage, {}, ["finance_accountant"], ["finance_accountant"]);
    expect(accountantFlowHtml).toContain('data-testid="fund-flow-scope-tip"');
    expect(accountantFlowHtml).not.toContain("前往资金办理工作台");
  });
});
