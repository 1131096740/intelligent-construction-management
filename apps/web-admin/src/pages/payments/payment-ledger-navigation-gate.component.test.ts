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
  paymentDetailBackTarget: { value: null | { label: string; path: "/付款管理" | "/付款工作台" } };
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

  it("hides 返回付款台账 on PaymentWorkbenchPage for contract_staff and routes 放弃填写 to /首页", async () => {
    const html = await renderWorkbenchHtml(["contract_staff"]);
    expect(html).not.toContain("返回付款台账");
    expect(html).not.toContain("前往付款台账");
    expect(html).toContain("新建付款申请");

    const { bindings, scope } = setupWorkbenchBindings(["contract_staff"]);
    expect(bindings.canCreatePayment.value).toBe(true);
    expect(bindings.canOpenPaymentLedger.value).toBe(false);
    bindings.requestBackToLedger();
    expect(runtime.routerPush).toHaveBeenCalledWith("/首页");
    scope.stop();
  });

  it("shows 返回付款台账 on PaymentWorkbenchPage for comprehensive_director and project_manager", async () => {
    for (const [roleKeys, globalRoleKeys] of [
      [["comprehensive_director"], ["comprehensive_director"]],
      [["project_manager"], []]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      const html = await renderWorkbenchHtml(roleKeys, globalRoleKeys);
      expect(html).toContain("返回付款台账");

      runtime.routerPush.mockReset();
      const { bindings, scope } = setupWorkbenchBindings(roleKeys, globalRoleKeys);
      expect(bindings.canCreatePayment.value).toBe(true);
      expect(bindings.canOpenPaymentLedger.value).toBe(true);
      bindings.requestBackToLedger();
      expect(runtime.routerPush).toHaveBeenCalledWith("/付款管理");
      scope.stop();
    }
  });

  it("keeps 前往付款台账 on the !canCreatePayment fallback for finance_staff who has ledger_payment", async () => {
    const html = await renderWorkbenchHtml(["finance_staff"], ["finance_staff"]);
    expect(html).toContain("当前岗位无需新建付款申请");
    expect(html).toContain("返回付款台账");
    expect(html).toContain("前往付款台账");
  });

  it("never exposes ledger_payment return buttons for material_staff, material_director, or engineering_director", async () => {
    for (const [roleKeys, globalRoleKeys] of [
      [["material_staff"], []],
      [["material_director"], ["material_director"]],
      [["engineering_director"], []]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      const html = await renderWorkbenchHtml(roleKeys, globalRoleKeys);
      expect(html).not.toContain("返回付款台账");
      expect(html).not.toContain("前往付款台账");

      runtime.routerPush.mockReset();
      const { bindings, scope } = setupWorkbenchBindings(roleKeys, globalRoleKeys);
      expect(bindings.canOpenPaymentLedger.value).toBe(false);
      bindings.requestBackToLedger();
      expect(runtime.routerPush).toHaveBeenCalledWith("/首页");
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
});
