import { hasNavigationEntryAccess, type RoleKey } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";

const runtime = vi.hoisted(() => ({
  route: {
    path: "/付款工作台",
    params: { paymentId: "FK-2026-001" } as Record<string, string>,
    query: {} as Record<string, string>,
    hash: ""
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routerBack: vi.fn()
}));

vi.mock("vue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue")>()),
  onMounted: () => undefined,
  onBeforeUnmount: () => undefined,
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("vue-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("vue-router")>()),
  useRoute: () => runtime.route,
  useRouter: () => ({
    push: runtime.routerPush,
    replace: runtime.routerReplace,
    back: runtime.routerBack
  }),
  onBeforeRouteLeave: () => undefined,
  onBeforeRouteUpdate: () => undefined
}));

import PaymentDetailPage from "./PaymentDetailPage.vue";
import PaymentWorkbenchPage from "./PaymentWorkbenchPage.vue";

function passthroughStub(name: string, tag = "div") {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      return () =>
        h(tag, { "data-stub": name, ...attrs }, [
          slots.default?.(),
          slots.header?.(),
          slots.actions?.(),
          slots.operation?.()
        ]);
    }
  });
}

function setAuthenticatedRoles(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const authStore = useAuthStore();
  authStore.user = {
    id: "user-1",
    name: "测试人员",
    phone: "13800138000",
    roleKeys,
    globalRoleKeys
  } as typeof authStore.user;
  return storeRegistry;
}

async function renderWorkbenchHtml(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const storeRegistry = setAuthenticatedRoles(roleKeys, globalRoleKeys);
  const app = createSSRApp({
    render: () => h(PaymentWorkbenchPage)
  });
  app.use(storeRegistry);
  for (const name of [
    "TAlert",
    "TButton",
    "TDialog",
    "TInput",
    "TInputNumber",
    "TRadio",
    "TRadioGroup",
    "TSelect",
    "TTag",
    "TTextarea"
  ]) {
    app.component(name, passthroughStub(name, name === "TButton" ? "button" : "div"));
  }
  return renderToString(app);
}

interface WorkbenchGateBindings {
  canCreatePayment: { value: boolean };
  canOpenPaymentLedger: { value: boolean };
  requestBackToLedger: () => void;
}

function setupWorkbenchBindings(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  setAuthenticatedRoles(roleKeys, globalRoleKeys);
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      PaymentWorkbenchPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => WorkbenchGateBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("PaymentWorkbenchPage setup failed");
  return { bindings, scope };
}

interface DetailGateBindings {
  canOpenPaymentLedger: { value: boolean };
  canOpenPaymentWorkbench: { value: boolean };
  canOpenAuditLogs: { value: boolean };
  paymentDetail: { value: Record<string, unknown> | null };
  paymentDetailBackTarget: { value: null | { label: string; path: "/付款管理" | "/付款工作台" } };
  paymentAuditLogRoute: { value: unknown };
  paymentDetailChainLinksView: { value: Array<{ to: string; label: string }> };
  paymentExecutionCoverageTableColumns: { value: Array<{ colKey?: string }> };
  paymentExecutionCoverageRowsView: { value: Array<{ id: string; executionCode: string }> };
  handleRegisteredRecordedItemsChange: (snapshot: {
    items: Array<{
      executionId: string;
      paymentId: string;
      code: string;
      projectId: string;
      amountCents: string;
      paidAt: string;
      registeredByName: string;
      voucherPending: boolean;
      canSupplementVoucher: boolean;
      resultKey: string;
    }>;
    offsetsByExecutionId: Record<string, null>;
    zeroCashByExecutionId: Record<string, boolean>;
    intercompanyByExecutionId: Record<string, never[]>;
    downloadBusyId: string;
    voucherBusy: boolean;
    offsetEvidenceDownloadingId: string;
  }) => void;
  goBackToPaymentLedger: () => void;
}

function setupDetailBindings(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  setAuthenticatedRoles(roleKeys, globalRoleKeys);
  const scope = effectScope();
  const bindings = scope.run(() =>
    (
      PaymentDetailPage as unknown as {
        setup: (props: object, ctx: { expose: () => void; emit: () => void }) => DetailGateBindings;
      }
    ).setup({}, { expose() {}, emit() {} })
  );
  if (!bindings) throw new Error("PaymentDetailPage setup failed");
  return { bindings, scope };
}

describe("payment workbench and detail ledger_payment navigation gates", () => {
  beforeEach(() => {
    runtime.route = reactive({
      path: "/付款工作台",
      params: { paymentId: "FK-2026-001" },
      query: {},
      hash: ""
    });
    runtime.routerPush.mockReset();
    runtime.routerReplace.mockReset();
    runtime.routerBack.mockReset();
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
  });

  it("never exposes ledger_payment links on PaymentWorkbenchPage for contract_staff and routes 返回/放弃 to /付款工作台", async () => {
    const html = await renderWorkbenchHtml(["contract_staff"]);
    expect(html).not.toContain("返回付款台账");
    expect(html).not.toContain("前往付款台账");
    expect(html).not.toContain("前往合同付款台账");
    expect(html).toContain("返回付款工作台");
    expect(html).toContain("新建付款申请");

    const { bindings, scope } = setupWorkbenchBindings(["contract_staff"]);
    expect(bindings.canCreatePayment.value).toBe(true);
    expect(bindings.canOpenPaymentLedger.value).toBe(false);
    expect(runtime.routerReplace).not.toHaveBeenCalled();
    bindings.requestBackToLedger();
    expect(runtime.routerPush).toHaveBeenCalledWith("/付款工作台");
    scope.stop();
  });

  it("shows 返回付款工作台 on PaymentWorkbenchPage for comprehensive_director and project_manager", async () => {
    for (const [roleKeys, globalRoleKeys] of [
      [["comprehensive_director"], ["comprehensive_director"]],
      [["project_manager"], []]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      const html = await renderWorkbenchHtml(roleKeys, globalRoleKeys);
      expect(html).toContain("返回付款工作台");

      runtime.routerPush.mockReset();
      runtime.routerReplace.mockReset();
      const { bindings, scope } = setupWorkbenchBindings(roleKeys, globalRoleKeys);
      expect(bindings.canCreatePayment.value).toBe(true);
      expect(bindings.canOpenPaymentLedger.value).toBe(true);
      expect(runtime.routerReplace).not.toHaveBeenCalled();
      bindings.requestBackToLedger();
      expect(runtime.routerPush).toHaveBeenCalledWith("/付款工作台");
      scope.stop();
    }
  });

  it("shows friendly notice without auto-redirect on PaymentWorkbenchPage (/付款工作台/新建) for non-creator roles", async () => {
    for (const [roleKeys, globalRoleKeys] of [
      [["finance_staff"], ["finance_staff"]],
      [["finance_director"], ["finance_director"]],
      [["chairman"], ["chairman"]]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      runtime.routerPush.mockReset();
      runtime.routerReplace.mockReset();
      const { bindings, scope } = setupWorkbenchBindings(roleKeys, globalRoleKeys);
      expect(bindings.canCreatePayment.value).toBe(false);
      expect(bindings.canOpenPaymentLedger.value).toBe(true);
      expect(runtime.routerReplace).not.toHaveBeenCalled();
      bindings.requestBackToLedger();
      const expectedBackPath = hasNavigationEntryAccess("payment_workbench", roleKeys, globalRoleKeys)
        ? "/付款工作台"
        : "/付款管理";
      expect(runtime.routerPush).toHaveBeenCalledWith(expectedBackPath);
      scope.stop();
    }

    runtime.routerReplace.mockReset();
    const html = await renderWorkbenchHtml(["finance_staff"], ["finance_staff"]);
    expect(runtime.routerReplace).not.toHaveBeenCalled();
    expect(html).toContain("当前岗位无需新建付款申请");
    const expectedLabel = hasNavigationEntryAccess("payment_workbench", ["finance_staff"], ["finance_staff"])
      ? "返回付款工作台"
      : "前往合同付款台账";
    expect(html).toContain(expectedLabel);
  });

  it("never exposes ledger_payment return buttons or redirects for material_staff, material_director, or engineering_director", async () => {
    for (const [roleKeys, globalRoleKeys] of [
      [["material_staff"], []],
      [["material_director"], ["material_director"]],
      [["engineering_director"], []]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      runtime.routerReplace.mockReset();
      const html = await renderWorkbenchHtml(roleKeys, globalRoleKeys);
      expect(html).not.toContain("返回付款台账");
      expect(html).not.toContain("前往付款台账");
      expect(html).not.toContain("前往合同付款台账");
      expect(html).toContain("返回付款工作台");
      expect(runtime.routerReplace).not.toHaveBeenCalled();

      runtime.routerPush.mockReset();
      runtime.routerReplace.mockReset();
      const { bindings, scope } = setupWorkbenchBindings(roleKeys, globalRoleKeys);
      expect(bindings.canOpenPaymentLedger.value).toBe(false);
      expect(runtime.routerReplace).not.toHaveBeenCalled();
      bindings.requestBackToLedger();
      expect(runtime.routerPush).toHaveBeenCalledWith("/付款工作台");
      scope.stop();
    }
  });

  it("routes PaymentDetailPage back button to /付款管理 for ledger roles, /付款工作台 for workbench-only roles, and omits when neither", () => {
    const ledgerRole = setupDetailBindings(["comprehensive_director"], ["comprehensive_director"]);
    expect(ledgerRole.bindings.canOpenPaymentLedger.value).toBe(true);
    expect(ledgerRole.bindings.paymentDetailBackTarget.value).toEqual({
      label: "← 返回付款台账",
      path: "/付款管理"
    });
    ledgerRole.bindings.goBackToPaymentLedger();
    expect(runtime.routerPush).toHaveBeenCalledWith("/付款管理");
    ledgerRole.scope.stop();

    runtime.routerPush.mockReset();
    const projectManager = setupDetailBindings(["project_manager"]);
    expect(projectManager.bindings.paymentDetailBackTarget.value).toEqual({
      label: "← 返回付款台账",
      path: "/付款管理"
    });
    projectManager.bindings.goBackToPaymentLedger();
    expect(runtime.routerPush).toHaveBeenCalledWith("/付款管理");
    projectManager.scope.stop();

    runtime.routerPush.mockReset();
    const contractStaff = setupDetailBindings(["contract_staff"]);
    expect(contractStaff.bindings.canOpenPaymentLedger.value).toBe(false);
    expect(contractStaff.bindings.canOpenPaymentWorkbench.value).toBe(true);
    expect(contractStaff.bindings.paymentDetailBackTarget.value).toEqual({
      label: "← 返回付款工作台",
      path: "/付款工作台"
    });
    contractStaff.bindings.goBackToPaymentLedger();
    expect(runtime.routerPush).toHaveBeenCalledWith("/付款工作台");
    contractStaff.scope.stop();

    runtime.routerPush.mockReset();
    const employee = setupDetailBindings(["employee"]);
    expect(employee.bindings.canOpenPaymentLedger.value).toBe(false);
    expect(employee.bindings.canOpenPaymentWorkbench.value).toBe(false);
    expect(employee.bindings.paymentDetailBackTarget.value).toBeNull();
    employee.bindings.goBackToPaymentLedger();
    expect(runtime.routerPush).not.toHaveBeenCalled();
    employee.scope.stop();

    for (const [roleKeys, globalRoleKeys] of [
      [["material_staff"], []],
      [["material_director"], ["material_director"]],
      [["engineering_director"], []]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      runtime.routerPush.mockReset();
      const nonLedgerRole = setupDetailBindings(roleKeys, globalRoleKeys);
      expect(nonLedgerRole.bindings.canOpenPaymentLedger.value).toBe(false);
      const expectedWorkbench = hasNavigationEntryAccess("payment_workbench", roleKeys, globalRoleKeys);
      expect(nonLedgerRole.bindings.paymentDetailBackTarget.value).toEqual(
        expectedWorkbench ? { label: "← 返回付款工作台", path: "/付款工作台" } : null
      );
      nonLedgerRole.bindings.goBackToPaymentLedger();
      if (expectedWorkbench) {
        expect(runtime.routerPush).toHaveBeenCalledWith("/付款工作台");
      } else {
        expect(runtime.routerPush).not.toHaveBeenCalled();
      }
      nonLedgerRole.scope.stop();
    }
  });

  it("guards audit_logs visibility, builds filtered /审计日志 route, and merges recorded payment actions on PaymentDetailPage", () => {
    const nonAudit = setupDetailBindings(["finance_staff"], ["finance_staff"]);
    expect(nonAudit.bindings.canOpenAuditLogs.value).toBe(false);
    nonAudit.bindings.paymentDetail.value = {
      id: "pay-1",
      paymentId: "pay-1",
      projectId: "proj-42",
      title: "付款详情",
      meta: [],
      baseInfo: [{ label: "付款编号", value: "FK-2026-042" }],
      executionSteps: [],
      executionAllocations: [],
      executionCoverages: [
        {
          id: "exec-1",
          executionCode: "FK-2026-042 · 第1笔",
          paidAt: "2026-12-20",
          paidAmount: "¥1,000.00",
          voucherName: "未上传付款凭证",
          financeRecordedAmount: "¥0.00",
          unrecordedAmount: "¥1,000.00",
          coverageStatus: "待入账"
        }
      ],
      evidenceFiles: [],
      approvalTimeline: [],
      availableActions: [],
      availableActionKeys: [],
      primaryAction: null,
      disabledReasons: [],
      traceRules: [],
      executionBlockMessage: "",
      chainLinks: [
        { label: "关联合同", to: "/合同管理/c-1" },
        { label: "审计记录", to: "/audit" }
      ],
      registeredExecutionCapability: {
        supportedDomain: true,
        allowedActor: true,
        workflowReady: true,
        canSupplementVoucher: true,
        blockedReason: null
      }
    };

    expect(nonAudit.bindings.paymentDetailChainLinksView.value).toEqual([
      { label: "关联合同", to: "/合同管理/c-1" }
    ]);

    expect(
      nonAudit.bindings.paymentExecutionCoverageTableColumns.value.some((col) => col.colKey === "actions")
    ).toBe(false);

    nonAudit.bindings.handleRegisteredRecordedItemsChange({
      items: [
        {
          executionId: "exec-1",
          paymentId: "pay-1",
          code: "FK-2026-042",
          projectId: "proj-42",
          amountCents: "100000",
          paidAt: "2026-12-20",
          registeredByName: "李出纳",
          voucherPending: true,
          canSupplementVoucher: true,
          resultKey: "rk-1"
        }
      ],
      offsetsByExecutionId: { "exec-1": null },
      zeroCashByExecutionId: { "exec-1": false },
      intercompanyByExecutionId: { "exec-1": [] },
      downloadBusyId: "",
      voucherBusy: false,
      offsetEvidenceDownloadingId: ""
    });

    expect(
      nonAudit.bindings.paymentExecutionCoverageTableColumns.value.some((col) => col.colKey === "actions")
    ).toBe(true);
    expect(nonAudit.bindings.paymentExecutionCoverageRowsView.value).toHaveLength(1);
    nonAudit.scope.stop();

    const auditDirector = setupDetailBindings(["finance_director"], ["finance_director"]);
    expect(auditDirector.bindings.canOpenAuditLogs.value).toBe(true);
    auditDirector.bindings.paymentDetail.value = {
      id: "pay-1",
      paymentId: "pay-1",
      projectId: "proj-42",
      title: "付款详情",
      meta: [],
      baseInfo: [{ label: "付款编号", value: "FK-2026-042" }],
      executionSteps: [],
      executionAllocations: [],
      executionCoverages: [],
      evidenceFiles: [],
      approvalTimeline: [],
      availableActions: [],
      availableActionKeys: [],
      primaryAction: null,
      disabledReasons: [],
      traceRules: [],
      executionBlockMessage: "",
      chainLinks: [
        { label: "关联合同", to: "/合同管理/c-1" },
        { label: "审计记录", to: "/audit" }
      ]
    };
    expect(auditDirector.bindings.paymentAuditLogRoute.value).toEqual({
      path: "/审计日志",
      query: { keyword: "FK-2026-042", projectId: "proj-42" }
    });
    expect(auditDirector.bindings.paymentDetailChainLinksView.value).toEqual([
      { label: "关联合同", to: "/合同管理/c-1" },
      { label: "审计记录", to: "/审计日志?keyword=FK-2026-042&projectId=proj-42" }
    ]);
    auditDirector.scope.stop();
  });
});
