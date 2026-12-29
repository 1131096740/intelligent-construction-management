/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import * as vueRouter from "vue-router";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as errorMessage from "../../api/error-message";
import * as dateDisplay from "../../lib/date-display";
import * as deepLinkFocus from "../../lib/deep-link-focus";
import * as ledgerPlainText from "../../lib/ledger-plain-text";
import * as newTabNavigation from "../../lib/new-tab-navigation";
import * as tablePreferences from "../../app/use-table-preferences";
import * as orgConfig from "./organization.config";
import * as orgLedgerConfig from "./organization-ledger.config";
import { useAuthStore } from "../../auth/auth.store";

type Node = { tag: string; text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null };
const node = (tag: string, text = ""): Node => ({ tag, text, props: {}, children: [], parent: null });
const renderer = createRenderer<Node, Node>({
  createElement: node,
  createText: (text) => node("text", text),
  createComment: (text) => node("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) child.parent.children = child.parent.children.filter((value) => value !== child);
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function compile(file: string, dependencies: Record<string, unknown>): Vue.Component {
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected component dependency: ${name}`);
  }, exports);
  return exports.default;
}

const ApprovalDocumentDownloadStub = defineComponent({
  name: "ApprovalDocumentDownload",
  props: {
    businessType: { type: String, required: true },
    businessId: { type: String, required: true },
    refreshKey: { type: [String, Number, Boolean, Object], default: undefined }
  },
  setup(props) {
    return () => h("approval-doc", { businessType: props.businessType, businessId: props.businessId, refreshKey: props.refreshKey });
  }
});

const passthrough = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup(_props, { attrs, slots }) {
    return () => h(tag, attrs, slots.default?.());
  }
});

const fetchEmployeeApplications = vi.fn();
const reviewEmployeeApplication = vi.fn();
const fetchEmploymentHistory = vi.fn();
const fetchPersonnelResult = vi.fn();
const fetchOrganizationManagementCapabilities = vi.fn();
const fetchActiveCompanyEntities = vi.fn();

const EmployeeApplicationsCard = compile("./components/EmployeeApplicationsCard.vue", {
  "vue-router": vueRouter,
  "@jiangkong/shared-domain": sharedDomain,
  "../../../auth/auth.store": { useAuthStore },
  "../../../app/use-table-preferences": tablePreferences,
  "../../../lib/date-display": dateDisplay,
  "../../../lib/deep-link-focus": deepLinkFocus,
  "../../../lib/ledger-plain-text": ledgerPlainText,
  "../../../lib/new-tab-navigation": newTabNavigation,
  "../../../components/approval/ApprovalDocumentDownload.vue": { default: ApprovalDocumentDownloadStub },
  "../../../components/BusinessEntryForm.vue": { default: passthrough("entry-form") },
  "../../../components/JgFullscreenActionPage.vue": { default: passthrough("fullscreen-page") },
  "../../../components/JgLedgerTable.vue": { default: passthrough("ledger-table") },
  "../../../components/JgStatusTag.vue": { default: passthrough("status-tag") },
  "../../../components/AccountCredentialDialog.vue": { default: passthrough("credential-dialog") },
  "../../../api/organization.api": {
    DUAL_SCOPE_ORGANIZATION_ROLE_KEYS: [],
    GLOBAL_ORGANIZATION_ROLE_KEYS: ["chairman", "comprehensive_director"],
    fetchOrganizationManagementCapabilities
  },
  "../../../api/employee-onboarding.api": {
    fetchEmployeeApplications,
    reviewEmployeeApplication
  },
  "../../../api/error-message": errorMessage,
  "../use-personnel-mobile": { usePersonnelMobile: () => ref(false) },
  "../organization.config": orgConfig,
  "../organization-ledger.config": orgLedgerConfig
});

const PersonnelDetailsDrawer = compile("./components/PersonnelDetailsDrawer.vue", {
  "@jiangkong/shared-domain": sharedDomain,
  "../../../auth/auth.store": { useAuthStore },
  "../../../api/company-entity.api": { fetchActiveCompanyEntities },
  "../personnel-pending": {
    loadPendingPersonnel: () => null,
    savePendingPersonnel: vi.fn(),
    clearPendingPersonnel: vi.fn()
  },
  "../personnel-authorized-actions": {
    previewPersonnelWithCapability: vi.fn(),
    applyPersonnelWithCapability: vi.fn()
  },
  "../../../components/approval/ApprovalDocumentDownload.vue": { default: ApprovalDocumentDownloadStub },
  "../../../components/BusinessEntryForm.vue": { default: passthrough("entry-form") },
  "../../../components/JgSlideDrawer.vue": { default: passthrough("slide-drawer") },
  "../../../api/error-message": errorMessage,
  "../../../lib/use-unsaved-changes-guard": {
    useUnsavedChangesGuard: () => ({ resetSubmitted: vi.fn(), markSubmitted: vi.fn(), confirmLeave: vi.fn() })
  },
  "../../../lib/date-display": dateDisplay,
  "../../../lib/ledger-plain-text": ledgerPlainText,
  "../../../api/organization.api": {
    OrganizationApiError: class extends Error { status = 500; },
    fetchEmploymentHistory,
    fetchPersonnelResult
  },
  "../organization.config": orgConfig
});

const cleanup: Array<() => void> = [];
function mount(component: Vue.Component, props: Record<string, unknown>) {
  const root = node("root");
  const app = renderer.createApp(component, props);
  for (const [name, tag] of [
    ["TCard", "card"], ["TAlert", "alert"], ["TTable", "table"], ["TButton", "button"],
    ["TCheckbox", "checkbox"], ["TTextarea", "textarea"], ["TInput", "input"], ["TSelect", "select"]
  ]) {
    app.component(name, passthrough(tag));
  }
  app.mount(root);
  cleanup.push(() => app.unmount());
  return root;
}
function all(root: Node): Node[] { return [root, ...root.children.flatMap(all)]; }
async function flush() { await nextTick(); await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); }

const directory = {
  summary: { departments: 1, activeUsers: 1, inactiveUsers: 0, positions: 1 },
  departments: [{ id: "dept-1", name: "综合部", parentId: null, isActive: true, children: [] }],
  users: [],
  projects: [],
  positions: [{ id: "pos-1", key: "employee", name: "普通员工" }]
};
const capabilities = {
  canReviewApplications: true,
  canApproveImportantEmployees: true,
  canManageUsers: true,
  canManageRoles: true,
  canCreateUser: true,
  canManageDepartments: true,
  manageableDepartmentIds: ["dept-1"],
  manageableUserIds: ["user-1"],
  manageableRoleKeys: ["employee"]
};

beforeEach(() => {
  setActiveStoreRegistry(createStoreRegistry());
  useAuthStore().$patch({
    accessToken: "token",
    refreshToken: "refresh",
    user: { id: "chairman-1", name: "董事长", phone: "13900000000", mustChangePassword: false, roleKeys: ["chairman"], globalRoleKeys: ["chairman"] }
  });
  vi.clearAllMocks();
  fetchActiveCompanyEntities.mockResolvedValue([]);
});

afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

describe("顶部入职申请卡片隐藏与员工详情入职审批单", () => {
  it("无待处理且仅有已开通历史时，顶部入职申请卡片完全隐藏不占位", async () => {
    fetchEmployeeApplications.mockResolvedValue({
      pendingCount: 0,
      applications: [
        { id: "reg-done", name: "杨东旭", phone: "13759403504", status: "approved", revision: 2, reason: "", phoneVerified: true, mustChangePassword: false }
      ]
    });
    const root = mount(EmployeeApplicationsCard, { directory, capabilities, refreshKey: 0 });
    await flush();
    expect(all(root).filter((item) => item.tag === "card")).toHaveLength(0);
  });

  it("存在待审核入职申请时，顶部卡片正常渲染", async () => {
    fetchEmployeeApplications.mockResolvedValue({
      pendingCount: 1,
      applications: [
        { id: "reg-pending", name: "新申请员工", phone: "13900002001", status: "pending", revision: 1, reason: "", phoneVerified: true, mustChangePassword: false }
      ]
    });
    const root = mount(EmployeeApplicationsCard, { directory, capabilities, refreshKey: 0 });
    await flush();
    const cards = all(root).filter((item) => item.tag === "card");
    expect(cards).toHaveLength(1);
    expect(cards[0]?.props.title).toBe("入职申请（待处理 1）");
  });

  it("员工详情页对自助入职开通的员工展示入职审批单下载组件，对直接建号员工不展示", async () => {
    const user = {
      id: "user-1",
      name: "杨东旭",
      phone: "13759403504",
      status: "active",
      departmentId: "dept-1",
      departmentName: "综合部",
      globalPositions: [],
      projectPositions: [],
      rosterProjects: []
    };
    fetchEmploymentHistory.mockResolvedValueOnce({
      periods: [],
      changes: [],
      onboardingRegistration: {
        id: "reg-yang",
        status: "approved",
        createdAt: "2026-12-08T02:00:00.000Z",
        reviewedAt: "2026-12-08T03:00:00.000Z"
      }
    });
    const onboardedRoot = mount(PersonnelDetailsDrawer, { visible: true, user, directory, capabilities });
    await flush();
    const docNodes = all(onboardedRoot).filter((item) => item.tag === "approval-doc");
    expect(docNodes).toHaveLength(1);
    expect(docNodes[0]?.props).toMatchObject({
      businessType: "employee_registration",
      businessId: "reg-yang",
      refreshKey: "approved"
    });

    fetchEmploymentHistory.mockResolvedValueOnce({
      periods: [],
      changes: [],
      onboardingRegistration: null
    });
    const directRoot = mount(PersonnelDetailsDrawer, { visible: true, user: { ...user, id: "user-2", name: "直接建号员工" }, directory, capabilities });
    await flush();
    expect(all(directRoot).filter((item) => item.tag === "approval-doc")).toHaveLength(0);
  });
});
