import type { RoleKey } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, effectScope, h, reactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettlementDetailPage from "./SettlementDetailPage.vue";

const runtime = vi.hoisted(() => ({
  openRouteInNewTab: vi.fn(),
  authUser: {
    id: "user-chairman-1",
    name: "董事长",
    roleKeys: ["chairman"] as RoleKey[],
    globalRoleKeys: ["chairman"] as RoleKey[]
  },
  route: {
    params: { settlementId: "JS-2026-018" },
    query: {} as Record<string, string>,
    fullPath: "/结算管理/JS-2026-018"
  },
  router: {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    resolve: vi.fn((to: string) => ({ href: to }))
  }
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
    useRoute: () => runtime.route,
    useRouter: () => runtime.router
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    get user() {
      return runtime.authUser;
    }
  })
}));

vi.mock("../../lib/new-tab-navigation", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/new-tab-navigation")>();
  return {
    ...original,
    openRouteInNewTab: runtime.openRouteInNewTab
  };
});

runtime.route = reactive(runtime.route);

interface SettlementDetailAuditBindings {
  canViewAuditLogs: { value: boolean };
  settlementDetail: { value: Record<string, unknown> | null };
  settlementAuditLogRoute: { value: string };
  settlementDetailChainLinksView: { value: Array<{ label: string; to: string }> };
  openChainLink: (to: string) => void;
}

function setActorRoles(roleKeys: RoleKey[], globalRoleKeys: RoleKey[]) {
  runtime.authUser = {
    id: "user-audit-test",
    name: "测试用户",
    roleKeys,
    globalRoleKeys
  };
}

function sampleDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: "JS-2026-018",
    settlementId: "settlement-uuid-18",
    projectName: "西山区新运粮河项目",
    title: "JS-2026-018 · 5月结算",
    meta: [],
    baseInfo: [{ label: "所属项目", value: "西山区新运粮河项目" }],
    taxFactSummary: [],
    effectivenessSteps: [],
    archiveResponsibilities: [],
    paymentRules: [],
    settlementLines: [],
    payableCalculation: { items: [], note: "" },
    paymentBlockMessage: "",
    archiveFiles: [],
    approvalTimeline: [],
    availableActions: [],
    availableActionKeys: [],
    lifecycleUpdatedAt: "2026-12-29T00:00:00.000Z",
    withdrawApprovalContext: null,
    primaryAction: null,
    disabledReasons: [],
    chainLinks: [
      { label: "关联合同", to: "/contracts/HT-2026-001" },
      { label: "审计日志", to: "/audit" }
    ],
    ...overrides
  };
}

async function renderSettlementDetailHeaderHtml(roleKeys: RoleKey[], globalRoleKeys: RoleKey[]) {
  setActorRoles(roleKeys, globalRoleKeys);
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);

  const createStub = (name: string, tag = "div") =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        return () =>
          h(tag, { "data-stub": name, ...attrs }, [
            slots.default?.(),
            slots.header?.(),
            slots.actions?.()
          ]);
      }
    });

  const app = createSSRApp({ render: () => h(SettlementDetailPage) });
  app.use(storeRegistry);
  for (const name of [
    "TAlert",
    "TButton",
    "TDialog",
    "TInput",
    "TSelect",
    "TTabPanel",
    "TTabs",
    "TTable",
    "TTag",
    "TTooltip",
    "TUpload"
  ]) {
    app.component(name, createStub(name, name === "TButton" ? "button" : "div"));
  }

  return renderToString(app);
}

describe("SettlementDetailPage audit log query link and audit_logs access guard", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    runtime.route.params.settlementId = "JS-2026-018";
    runtime.openRouteInNewTab.mockReset();
    setActorRoles(["chairman"], ["chairman"]);
  });

  it("shows header 审计记录 button and parameterized /审计日志 route for authorized global audit roles", async () => {
    for (const role of ["chairman", "finance_director", "super_admin"] as RoleKey[]) {
      const html = await renderSettlementDetailHeaderHtml([role], [role]);
      expect(html).toContain("审计记录");
    }

    setActorRoles(["chairman"], ["chairman"]);
    const scope = effectScope();
    try {
      const bindings = scope.run(() =>
        (
          SettlementDetailPage as unknown as {
            setup: (props: object, ctx: object) => SettlementDetailAuditBindings;
          }
        ).setup({}, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
      );
      if (!bindings) throw new Error("SettlementDetailPage setup failed");

      expect(bindings.canViewAuditLogs.value).toBe(true);
      bindings.settlementDetail.value = sampleDetail();

      const expected = `/审计日志?keyword=JS-2026-018&projectId=${encodeURIComponent("西山区新运粮河项目")}`;
      expect(bindings.settlementAuditLogRoute.value).toBe(expected);
      expect(bindings.settlementDetailChainLinksView.value).toEqual([
        { label: "关联合同", to: "/contracts/HT-2026-001" },
        { label: "审计日志", to: expected }
      ]);

      bindings.openChainLink(bindings.settlementAuditLogRoute.value);
      expect(runtime.openRouteInNewTab).toHaveBeenCalledWith(runtime.router, expected);
    } finally {
      scope.stop();
    }
  });

  it("hides header 审计记录 button and filters out audit chainLinks for unauthorized or non-global roles", async () => {
    const deniedCases: Array<[RoleKey[], RoleKey[]]> = [
      [["contract_staff"], ["contract_staff"]],
      [["contract_director"], ["contract_director"]],
      [["project_manager"], []],
      [["finance_director"], []]
    ];

    for (const [roleKeys, globalRoleKeys] of deniedCases) {
      const html = await renderSettlementDetailHeaderHtml(roleKeys, globalRoleKeys);
      expect(html).not.toContain("审计记录");

      const scope = effectScope();
      try {
        const bindings = scope.run(() =>
          (
            SettlementDetailPage as unknown as {
              setup: (props: object, ctx: object) => SettlementDetailAuditBindings;
            }
          ).setup({}, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
        );
        if (!bindings) throw new Error("SettlementDetailPage setup failed");

        expect(bindings.canViewAuditLogs.value).toBe(false);
        bindings.settlementDetail.value = sampleDetail({
          chainLinks: [
            { label: "关联合同", to: "/contracts/HT-2026-001" },
            { label: "审计日志", to: "/audit" },
            { label: "审计日志2", to: "/审计日志" }
          ]
        });

        expect(bindings.settlementDetailChainLinksView.value).toEqual([
          { label: "关联合同", to: "/contracts/HT-2026-001" }
        ]);
      } finally {
        scope.stop();
      }
    }
  });

  it("prefers explicit projectId over projectName when present on settlementDetail", () => {
    const scope = effectScope();
    try {
      const bindings = scope.run(() =>
        (
          SettlementDetailPage as unknown as {
            setup: (props: object, ctx: object) => SettlementDetailAuditBindings;
          }
        ).setup({}, { attrs: {}, slots: {}, emit: () => undefined, expose: () => undefined })
      );
      if (!bindings) throw new Error("SettlementDetailPage setup failed");

      bindings.settlementDetail.value = sampleDetail({
        id: "JS-2026-099",
        settlementId: "settlement-uuid-99",
        projectId: "proj-uuid-99",
        title: "JS-2026-099 · 竣工结算",
        baseInfo: [],
        chainLinks: []
      });

      expect(bindings.settlementAuditLogRoute.value).toBe(
        "/审计日志?keyword=JS-2026-099&projectId=proj-uuid-99"
      );
    } finally {
      scope.stop();
    }
  });
});
