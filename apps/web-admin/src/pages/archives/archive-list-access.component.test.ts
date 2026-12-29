import type { RoleKey } from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth.store";
import { webAdminRoutes } from "../../routes/route-records";

vi.mock("../../api/core-flow-read.api", () => ({
  createArchiveDownloadPackage: vi.fn(),
  createPrivateFileDownloadTicket: vi.fn(),
  downloadPrivateFileByTicket: vi.fn(),
  fetchArchives: vi.fn().mockResolvedValue({
    rows: [],
    summary: { total: 0, contractArchives: 0, settlementArchives: 0, paymentFiles: 0, pending: 0 }
  }),
  fetchProjects: vi.fn().mockResolvedValue([]),
  getArchiveDownloadPackageCapability: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn(),
  saveBlob: vi.fn()
}));

vi.mock("../../api/archive-bundle.api", () => ({
  downloadContractArchiveBundle: vi.fn(),
  downloadProjectArchiveBundle: vi.fn(),
  getArchiveBundleCapability: vi.fn()
}));

import ArchiveListPage from "./ArchiveListPage.vue";

interface CapturedCall {
  name: string;
  attrs: Record<string, unknown>;
}

async function renderArchivePage(roleKeys: RoleKey[], globalRoleKeys: RoleKey[] = []) {
  const captured: CapturedCall[] = [];
  const storeRegistry = createStoreRegistry();
  setActiveStoreRegistry(storeRegistry);
  const auth = useAuthStore();
  auth.user = {
    id: "user-archive-test",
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
  await router.push("/资料库");
  await router.isReady();

  const createStub = (name: string, tag = "div") =>
    defineComponent({
      name,
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        captured.push({ name, attrs: { ...attrs } });
        return () =>
          h(tag, { "data-stub": name }, [
            slots.default?.(),
            slots.content?.(),
            slots.action?.(),
            slots.actions?.()
          ]);
      }
    });

  const app = createSSRApp({ render: () => h(ArchiveListPage) });
  app.use(storeRegistry);
  app.use(router);
  for (const name of [
    "TAlert",
    "TButton",
    "TCheckbox",
    "TDatePicker",
    "TDialog",
    "TDropdown",
    "TEmpty",
    "TForm",
    "TFormItem",
    "TInput",
    "TPagination",
    "TPopup",
    "TSelect",
    "TTable",
    "TTag"
  ]) {
    app.component(name, createStub(name));
  }

  const html = await renderToString(app);
  const dropdown = captured.find((item) => item.name === "TDropdown");
  const options = Array.isArray(dropdown?.attrs.options)
    ? (dropdown.attrs.options as Array<{ content: string; value: string }>)
    : [];
  return { html, options };
}

describe("ArchiveListPage business archive shortcut access guard", () => {
  it("hides 去付款凭证 (/付款管理) for contract_staff without ledger_payment access", async () => {
    const { options } = await renderArchivePage(["contract_staff"], ["contract_staff"]);
    expect(options).toEqual([
      { content: "去合同归档", value: "/合同工作台" },
      { content: "去结算归档", value: "/结算工作台" }
    ]);
    expect(options.some((opt) => opt.value === "/付款管理")).toBe(false);
  });

  it("includes 去付款凭证 (/付款管理) for sensitive ledger roles with ledger_payment access", async () => {
    for (const roles of [
      ["contract_director"],
      ["finance_staff"],
      ["finance_director"],
      ["project_manager"],
      ["chairman"]
    ] as RoleKey[][]) {
      const { options } = await renderArchivePage(roles, roles);
      expect(options).toEqual([
        { content: "去合同归档", value: "/合同工作台" },
        { content: "去结算归档", value: "/结算工作台" },
        { content: "去付款凭证", value: "/付款管理" }
      ]);
    }
  });
});
