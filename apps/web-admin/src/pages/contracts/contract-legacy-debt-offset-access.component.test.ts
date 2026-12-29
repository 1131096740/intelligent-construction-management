import type { RoleKey } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h, nextTick } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

const runtime = vi.hoisted(() => ({
  mountedHooks: [] as Array<() => void>,
  fetchContractLegacyDebtOffsets: vi.fn(),
  fetchContractLifecycleLedger: vi.fn(),
  fetchProjects: vi.fn(),
  fetchProjectOperatingProfile: vi.fn()
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: (fn: () => void) => {
      runtime.mountedHooks.push(fn);
    },
    onBeforeUnmount: () => undefined
  };
});

vi.mock("../../api/core-flow-read.api", () => ({
  downloadContractLedgerExport: vi.fn(),
  fetchContractLegacyDebtOffsets: runtime.fetchContractLegacyDebtOffsets,
  fetchContractLifecycleLedger: runtime.fetchContractLifecycleLedger,
  fetchProjects: runtime.fetchProjects
}));

vi.mock("../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile,
  resolveProjectContractingMode: () => "affiliate"
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  }
}));

vi.mock("./components/ContractWorkbenchClassificationHub.vue", () => ({
  default: {
    name: "ContractWorkbenchClassificationHub",
    render: () => null
  }
}));

vi.mock("./components/FullContractLedgerPanel.vue", () => ({
  default: {
    name: "FullContractLedgerPanel",
    render: () => null
  }
}));

vi.mock("./components/ContractEndedRetentionPanel.vue", () => ({
  default: {
    name: "ContractEndedRetentionPanel",
    render: () => null
  }
}));

import ContractListPage from "./ContractListPage.vue";

async function renderContractListPage(roleKeys: RoleKey[], globalRoleKeys: RoleKey[]) {
  runtime.mountedHooks = [];
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-contract-test",
    name: "测试账号",
    phone: null,
    mustChangePassword: false,
    roleKeys,
    globalRoleKeys
  };

  const router = createRouter({
    history: createMemoryHistory(),
    routes: webAdminRoutes
  });
  await router.push("/合同工作台");
  await router.isReady();

  const createStub = (name: string, tag = "div") =>
    defineComponent({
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

  const app = createSSRApp({ render: () => h(ContractListPage) });
  app.use(storeRegistry);
  app.use(router);
  for (const name of [
    "TAlert",
    "TButton",
    "TCard",
    "TDatePicker",
    "TDropdown",
    "TEmpty",
    "TInput",
    "TLink",
    "TLoading",
    "TPagination",
    "TPopup",
    "TSelect",
    "TSpace",
    "TTable",
    "TTabPanel",
    "TTabs",
    "TTag",
    "TTooltip"
  ]) {
    app.component(name, createStub(name, name === "TButton" ? "button" : "div"));
  }
  app.component("ContractWorkbenchClassificationHub", createStub("ContractWorkbenchClassificationHub"));
  app.component("FullContractLedgerPanel", createStub("FullContractLedgerPanel"));
  app.component("ContractEndedRetentionPanel", createStub("ContractEndedRetentionPanel"));

  const html = await renderToString(app);
  for (const hook of runtime.mountedHooks) {
    hook();
  }
  await Promise.resolve();
  await nextTick();
  return { html };
}

describe("ContractListPage legacy debt offset global-role guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.fetchContractLegacyDebtOffsets.mockResolvedValue({
      summary: { pendingCount: 2 },
      items: []
    });
    runtime.fetchContractLifecycleLedger.mockResolvedValue({
      rows: [],
      summary: { formal_ledger: 0, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 }
    });
    runtime.fetchProjects.mockResolvedValue([]);
  });

  it("hides 老项目旧欠抵扣台账 and skips onMounted pre-fetch for project-scoped contract_staff", async () => {
    const { html } = await renderContractListPage(["contract_staff"], []);
    expect(html).toContain("新建合同（送审）");
    expect(html).not.toContain("contract-list-legacy-deduct-btn");
    expect(html).not.toContain("老项目旧欠抵扣台账");
    expect(runtime.fetchContractLegacyDebtOffsets).not.toHaveBeenCalled();
  });

  it("hides 老项目旧欠抵扣台账 and skips onMounted pre-fetch for roles without global legacy debt offset access", async () => {
    for (const [roles, globals] of [
      [["project_manager"], []],
      [["budget_director"], ["budget_director"]],
      [["material_staff"], ["material_staff"]]
    ] as Array<[RoleKey[], RoleKey[]]>) {
      runtime.fetchContractLegacyDebtOffsets.mockClear();
      const { html } = await renderContractListPage(roles, globals);
      expect(html).not.toContain("contract-list-legacy-deduct-btn");
      expect(html).not.toContain("老项目旧欠抵扣台账");
      expect(runtime.fetchContractLegacyDebtOffsets).not.toHaveBeenCalled();
    }
  });

  it("shows 老项目旧欠抵扣台账 and runs onMounted pre-fetch for global contract_staff", async () => {
    const { html } = await renderContractListPage(["contract_staff"], ["contract_staff"]);
    expect(html).toContain("新建合同（送审）");
    expect(html).toContain("contract-list-legacy-deduct-btn");
    expect(html).toContain("老项目旧欠抵扣台账");
    expect(runtime.fetchContractLegacyDebtOffsets).toHaveBeenCalledTimes(1);
    expect(runtime.fetchContractLegacyDebtOffsets).toHaveBeenCalledWith({
      status: "pending_review",
      includeReversed: false
    });
  });

  it("shows 老项目旧欠抵扣台账 (without contract creation dropdowns) and runs pre-fetch for global finance_director", async () => {
    const { html } = await renderContractListPage(["finance_director"], ["finance_director"]);
    expect(html).not.toContain("新建合同（送审）");
    expect(html).toContain("contract-list-legacy-deduct-btn");
    expect(html).toContain("老项目旧欠抵扣台账");
    expect(runtime.fetchContractLegacyDebtOffsets).toHaveBeenCalledTimes(1);
  });
});
