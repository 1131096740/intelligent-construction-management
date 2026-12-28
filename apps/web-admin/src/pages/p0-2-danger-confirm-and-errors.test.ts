/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../auth/auth.store";

function attachClientRender(component: Record<string, unknown>, sfcUrl: URL) {
  if (typeof component.render === "function") return;
  const filename = fileURLToPath(sfcUrl);
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const script = compileScript(descriptor, { id: filename });
  const template = compileTemplate({
    source: descriptor.template?.content ?? "",
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings }
  });
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: { render?: unknown } = {};
  new Function("require", "exports", js)((name: string) => {
    if (name === "vue") return Vue;
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

const mocks = vi.hoisted(() => ({
  // SettingsPage
  fetchBusinessEntryDefinition: vi.fn(),
  validateBusinessEntryDraft: vi.fn(),
  updateProfile: vi.fn(),
  fetchAccountOptions: vi.fn(),
  fetchDraftRetentionPreview: vi.fn(),
  getCanvasSignatureCapabilities: vi.fn(),
  getSignatureTicket: vi.fn(),
  uploadCanvasSignature: vi.fn(),

  // JgActiveSessionsPanel
  fetchActiveSessions: vi.fn(),
  revokeActiveSession: vi.fn(),
  revokeOtherActiveSessions: vi.fn(),

  // CompanyEntityListPage
  fetchCompanyEntityManagement: vi.fn(),
  fetchCompanyEntityManagementCapability: vi.fn(),
  updateCompanyEntityStatus: vi.fn(),

  // AuditLogPage
  fetchAuditLogs: vi.fn(),
  fetchFileDownloadAudits: vi.fn(),

  // ProjectCloseProfitPanel
  completeProjectCloseStage: vi.fn(),
  confirmProjectFinalProfit: vi.fn(),
  confirmProjectProfitDistribution: vi.fn(),
  postTemporaryProfitDistribution: vi.fn(),
  fetchProjectCloseProfitWorkbench: vi.fn(),

  // PublicCashHandoverPanel
  fetchPublicCashHandovers: vi.fn(),
  startPublicCashHandover: vi.fn(),
  confirmPublicCashHandover: vi.fn(),

  // SignedContractSettlementPage
  fetchProjects: vi.fn(),
  fetchSignedSettlementContracts: vi.fn(),
  fetchSignedSettlementOverview: vi.fn(),
  fetchSignedSettlements: vi.fn(),
  reviewSignedSettlement: vi.fn(),

  // ExternalContractDetailPage
  getExternalContractApplicationDetail: vi.fn(),
  abandonExternalContractApplication: vi.fn(),
  reviewExternalContractApplication: vi.fn(),
  uploadExternalContractSignedArchive: vi.fn(),
  withdrawExternalContractApplication: vi.fn(),

  // HistoryExpensePage
  fetchHistoryExpenseCapability: vi.fn(),
  fetchHistoryExpenseBatches: vi.fn(),
  fetchHistoryExpenseBatch: vi.fn(),
  confirmHistoryExpenseBatch: vi.fn(),
  activateHistoryExpenseBatch: vi.fn(),

  // Router
  route: { params: { applicationId: "ext-1" }, query: {} as Record<string, string> },
  routerPush: vi.fn(),
  routerReplace: vi.fn()
}));

vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return {
    ...actual,
    useRoute: () => mocks.route,
    useRouter: () => ({
      push: mocks.routerPush,
      replace: mocks.routerReplace
    }),
    onBeforeRouteLeave: () => undefined
  };
});

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn()
  }
}));

vi.mock("../api/business-entry.api", () => ({
  fetchBusinessEntryDefinition: mocks.fetchBusinessEntryDefinition,
  validateBusinessEntryDraft: mocks.validateBusinessEntryDraft
}));

vi.mock("../lib/user-self-profile", () => ({
  updateProfile: mocks.updateProfile
}));

vi.mock("../api/employee-onboarding.api", () => ({
  fetchAccountOptions: mocks.fetchAccountOptions
}));

vi.mock("../api/core-flow-read.api", () => ({
  fetchProjects: mocks.fetchProjects,
  saveBlob: vi.fn(),
  fetchAuditLogs: mocks.fetchAuditLogs,
  fetchFileDownloadAudits: mocks.fetchFileDownloadAudits,
  fetchDraftRetentionPreview: mocks.fetchDraftRetentionPreview,
  getCanvasSignatureCapabilities: mocks.getCanvasSignatureCapabilities,
  getSignatureTicket: mocks.getSignatureTicket,
  uploadCanvasSignature: mocks.uploadCanvasSignature
}));

vi.mock("../api/auth-sessions.api", () => ({
  fetchActiveSessions: mocks.fetchActiveSessions,
  revokeActiveSession: mocks.revokeActiveSession,
  revokeOtherActiveSessions: mocks.revokeOtherActiveSessions
}));

vi.mock("../api/company-entity.api", () => ({
  fetchCompanyEntityManagement: mocks.fetchCompanyEntityManagement,
  fetchCompanyEntityManagementCapability: mocks.fetchCompanyEntityManagementCapability,
  updateCompanyEntityStatus: mocks.updateCompanyEntityStatus
}));

vi.mock("../api/project-close-profit.api", () => ({
  attestProjectDownstreamContractCost: vi.fn(),
  attestProjectDownstreamFinanceCost: vi.fn(),
  completeProjectCloseStage: mocks.completeProjectCloseStage,
  confirmProjectFinalProfit: mocks.confirmProjectFinalProfit,
  confirmProjectProfitDistribution: mocks.confirmProjectProfitDistribution,
  submitProjectFinalProfit: vi.fn(),
  submitProjectProfitDistribution: vi.fn(),
  postTemporaryProfitDistribution: mocks.postTemporaryProfitDistribution,
  fetchProjectCloseProfitWorkbench: mocks.fetchProjectCloseProfitWorkbench
}));

vi.mock("../api/public-cash-handover.api", () => ({
  fetchPublicCashHandovers: mocks.fetchPublicCashHandovers,
  PublicCashHandoverError: class extends Error {
    constructor(message: string, readonly superseded: boolean, readonly definitive: boolean) {
      super(message);
    }
  },
  assertPublicCashHandoverReceipt: vi.fn(),
  claimInitialPublicCashCustody: vi.fn(),
  startPublicCashHandover: mocks.startPublicCashHandover,
  confirmPublicCashHandover: mocks.confirmPublicCashHandover
}));

vi.mock("../api/signed-contract-settlement.api", () => ({
  fetchSignedSettlementContracts: mocks.fetchSignedSettlementContracts,
  fetchSignedSettlementOverview: mocks.fetchSignedSettlementOverview,
  fetchSignedSettlements: mocks.fetchSignedSettlements,
  readSignedSettlementAttachment: vi.fn(),
  reviewSignedSettlement: mocks.reviewSignedSettlement,
  saveSignedSettlement: vi.fn(),
  submitSignedSettlement: vi.fn(),
  uploadSignedSettlementFile: vi.fn()
}));

vi.mock("../api/external-contract-application.api", () => ({
  EXTERNAL_CONTRACT_STATUS_LABELS: {
    in_approval: "审批中",
    seal_approved_pending_archive: "待上传双签归档",
    abandoned: "已放弃",
    rejected: "已驳回",
    effective: "已生效"
  },
  EXTERNAL_CONTRACT_TYPE_LABELS: { material_purchase: "材料采购" },
  getExternalContractApplicationDetail: mocks.getExternalContractApplicationDetail,
  abandonExternalContractApplication: mocks.abandonExternalContractApplication,
  reviewExternalContractApplication: mocks.reviewExternalContractApplication,
  submitExternalContractApplication: vi.fn(),
  uploadExternalContractApplicationFile: vi.fn(),
  uploadExternalContractSignedArchive: mocks.uploadExternalContractSignedArchive,
  withdrawExternalContractApplication: mocks.withdrawExternalContractApplication,
  confirmExternalContractArchive: vi.fn(),
  confirmExternalContractSeal: vi.fn()
}));

vi.mock("../api/history-expense.api", () => ({
  activateHistoryExpenseBatch: mocks.activateHistoryExpenseBatch,
  confirmHistoryExpenseBatch: mocks.confirmHistoryExpenseBatch,
  correctHistoryExpenseRow: vi.fn(),
  createHistoryExpenseBatch: vi.fn(),
  downloadHistoryExpenseTemplate: vi.fn(),
  fetchCompanyHistoryExpenseLedger: vi.fn(),
  fetchHistoryExpenseBatch: mocks.fetchHistoryExpenseBatch,
  fetchHistoryExpenseBatches: mocks.fetchHistoryExpenseBatches,
  fetchHistoryExpenseCapability: mocks.fetchHistoryExpenseCapability,
  precheckHistoryExpenseExcel: vi.fn(),
  precheckHistoryExpenses: vi.fn(),
  verifyHistoryExpenseRow: vi.fn()
}));

vi.mock("../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    requestClose: async () => true,
    markSubmitted: () => undefined,
    resetSubmitted: () => undefined,
    allowNextNavigation: () => undefined
  })
}));

vi.mock("../pages/organization/use-personnel-mobile", () => ({
  usePersonnelMobile: () => ref(false)
}));

vi.mock("../composables/useCompactViewport", () => ({
  useCompactContainer: () => ref(false),
  useCompactViewport: () => ref(false),
  useMobileViewport: () => ref(false)
}));

import SensitiveActionDialog from "../components/SensitiveActionDialog.vue";
import JgInlineApprovalPanel from "../components/JgInlineApprovalPanel.vue";
import JgSelfReviewConfirmDialog from "../components/JgSelfReviewConfirmDialog.vue";
import JgActionButton from "../components/JgActionButton.vue";
import ApprovalSelfReviewFields from "../components/ApprovalSelfReviewFields.vue";
import JgPageHeader from "../components/JgPageHeader.vue";
import JgDetailHeader from "../components/JgDetailHeader.vue";
import JgStatusTag from "../components/JgStatusTag.vue";
import JgAmount from "../components/JgAmount.vue";
import JgNavIcon from "../components/JgNavIcon.vue";
import JgFilterBar from "../components/JgFilterBar.vue";
import JgResultState from "../components/JgResultState.vue";
import BusinessFeedback from "../components/BusinessFeedback.vue";
import BusinessRecordCard from "../components/BusinessRecordCard.vue";
import JgCopyText from "../components/JgCopyText.vue";
import JgBusinessRecordLink from "../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../components/JgLedgerTable.vue";
import JgMoneyInput from "../components/JgMoneyInput.vue";
import LedgerColumnSettings from "../components/LedgerColumnSettings.vue";
import SettingsPage from "./settings/SettingsPage.vue";
import JgActiveSessionsPanel from "./settings/components/JgActiveSessionsPanel.vue";
import CompanyEntityListPage from "./company-entities/CompanyEntityListPage.vue";
import AuditLogPage from "./audit/AuditLogPage.vue";
import ProjectCloseProfitPanel from "./projects/components/ProjectCloseProfitPanel.vue";
import PublicCashHandoverPanel from "./funds/PublicCashHandoverPanel.vue";
import SignedContractSettlementPage from "./settlements/SignedContractSettlementPage.vue";
import ExternalContractDetailPage from "./contracts/ExternalContractDetailPage.vue";
import HistoryExpensePage from "./projects/HistoryExpensePage.vue";

for (const [comp, rel] of [
  [SensitiveActionDialog, "../components/SensitiveActionDialog.vue"],
  [JgInlineApprovalPanel, "../components/JgInlineApprovalPanel.vue"],
  [JgSelfReviewConfirmDialog, "../components/JgSelfReviewConfirmDialog.vue"],
  [JgActionButton, "../components/JgActionButton.vue"],
  [ApprovalSelfReviewFields, "../components/ApprovalSelfReviewFields.vue"],
  [JgPageHeader, "../components/JgPageHeader.vue"],
  [JgDetailHeader, "../components/JgDetailHeader.vue"],
  [JgStatusTag, "../components/JgStatusTag.vue"],
  [JgAmount, "../components/JgAmount.vue"],
  [JgNavIcon, "../components/JgNavIcon.vue"],
  [JgFilterBar, "../components/JgFilterBar.vue"],
  [JgResultState, "../components/JgResultState.vue"],
  [BusinessFeedback, "../components/BusinessFeedback.vue"],
  [BusinessRecordCard, "../components/BusinessRecordCard.vue"],
  [JgCopyText, "../components/JgCopyText.vue"],
  [JgBusinessRecordLink, "../components/JgBusinessRecordLink.vue"],
  [JgLedgerTable, "../components/JgLedgerTable.vue"],
  [JgMoneyInput, "../components/JgMoneyInput.vue"],
  [LedgerColumnSettings, "../components/LedgerColumnSettings.vue"],
  [SettingsPage, "./settings/SettingsPage.vue"],
  [JgActiveSessionsPanel, "./settings/components/JgActiveSessionsPanel.vue"],
  [CompanyEntityListPage, "./company-entities/CompanyEntityListPage.vue"],
  [AuditLogPage, "./audit/AuditLogPage.vue"],
  [ProjectCloseProfitPanel, "./projects/components/ProjectCloseProfitPanel.vue"],
  [PublicCashHandoverPanel, "./funds/PublicCashHandoverPanel.vue"],
  [SignedContractSettlementPage, "./settlements/SignedContractSettlementPage.vue"],
  [ExternalContractDetailPage, "./contracts/ExternalContractDetailPage.vue"],
  [HistoryExpensePage, "./projects/HistoryExpensePage.vue"]
] as Array<[unknown, string]>) {
  attachClientRender(comp as Record<string, unknown>, new URL(rel, import.meta.url));
}

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  style: Record<string, string>;
  children: TestNode[];
  parent: TestNode | null;
};

const createNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  style: {},
  children: [],
  parent: null
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: createNode,
  createText: (text) => createNode("text", text),
  createComment: (text) => createNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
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

const cleanup: Array<() => void> = [];

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function nodeText(root: TestNode): string {
  return allNodes(root)
    .map((n) => [n.text, n.props.title, n.props.header, n.props.message, n.props.label].filter(Boolean).join(" "))
    .join(" ");
}

async function flush() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

function mountComponent(component: object, props: Record<string, unknown> = {}) {
  const root = createNode("root");
  const app = renderer.createApp({
    render: () => h(component, props)
  });
  app.use(activeStoreRegistry);
  app.provide(ssrContextKey, { modules: new Set<string>() });

  const stubSpecs: Array<[string, string]> = [
    ["TDialog", "t-dialog-stub"],
    ["TDrawer", "t-drawer-stub"],
    ["TAlert", "t-alert-stub"],
    ["TButton", "t-button-stub"],
    ["TInput", "t-input-stub"],
    ["TTextarea", "t-textarea-stub"],
    ["TSelect", "t-select-stub"],
    ["TOption", "t-option-stub"],
    ["TDatePicker", "t-date-picker-stub"],
    ["TCard", "t-card-stub"],
    ["TTabs", "t-tabs-stub"],
    ["TTabPanel", "t-tab-panel-stub"],
    ["TTag", "t-tag-stub"],
    ["TSkeleton", "t-skeleton-stub"],
    ["TSpace", "t-space-stub"],
    ["TForm", "t-form-stub"],
    ["TFormItem", "t-form-item-stub"],
    ["TCheckbox", "t-checkbox-stub"],
    ["TUpload", "t-upload-stub"],
    ["TEmpty", "t-empty-stub"],
    ["TLink", "t-link-stub"],
    ["TSteps", "t-steps-stub"],
    ["TStepItem", "t-step-item-stub"],
    ["TDescriptions", "t-descriptions-stub"],
    ["TDescriptionsItem", "t-descriptions-item-stub"],
    ["TPagination", "t-pagination-stub"],
    ["TRadioGroup", "t-radio-group-stub"],
    ["TRadioButton", "t-radio-button-stub"],
    ["TPopconfirm", "t-popconfirm-stub"],
    ["TPopup", "t-popup-stub"],
    ["TInputNumber", "t-input-number-stub"],
    ["TTooltip", "t-tooltip-stub"]
  ];
  for (const [name, tag] of stubSpecs) {
    app.component(
      name,
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => {
            if ((name === "TDialog" || name === "TDrawer") && attrs.visible === false) return null;
            return h(tag, attrs, [
              ...(slots.actions?.() ?? []),
              ...(slots.default?.() ?? []),
              ...(slots.operation?.() ?? []),
              ...(slots.footer?.() ?? [])
            ]);
          };
        }
      })
    );
  }
  app.component(
    "TTable",
    defineComponent({
      inheritAttrs: false,
      props: {
        data: { type: Array, default: () => [] },
        columns: { type: Array, default: () => [] }
      },
      setup(tableProps, { attrs, slots }) {
        return () =>
          h(
            "t-table-stub",
            { ...attrs, data: tableProps.data, columns: tableProps.columns },
            (tableProps.data as Array<Record<string, unknown>>).map((row, idx) =>
              h(
                "t-table-row-stub",
                { key: idx },
                (tableProps.columns as Array<{ colKey: string }>).map((col) =>
                  slots[col.colKey]
                    ? slots[col.colKey]!({ row })
                    : h("span", String(row[col.colKey] ?? ""))
                )
              )
            )
          );
      }
    })
  );

  app.mount(root);
  cleanup.push(() => app.unmount());
  return root;
}

let activeStoreRegistry = createStoreRegistry();

beforeEach(() => {
  vi.clearAllMocks();
  const storageMap = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => { storageMap.set(key, value); },
    removeItem: (key: string) => { storageMap.delete(key); },
    clear: () => { storageMap.clear(); }
  });
  activeStoreRegistry = createStoreRegistry();
  setActiveStoreRegistry(activeStoreRegistry);
  const auth = useAuthStore();
  auth.$patch({
    accessToken: "synthetic-access",
    refreshToken: "synthetic-refresh",
    user: {
      id: "user-1",
      name: "张主管",
      phone: "13800001111",
      roleKeys: ["finance_director", "contract_director", "chairman", "super_admin"],
      globalRoleKeys: ["finance_director", "contract_director", "chairman"],
      mustChangePassword: false
    }
  });
  mocks.route.params = { applicationId: "ext-1" };
  mocks.route.query = {};
});

afterEach(() => {
  cleanup.splice(0).forEach((fn) => fn());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PR-P0-2: 4 Trust-Collapsing Bugs", () => {
  it("SettingsPage: surfaces profile definition error with retry button instead of swallowing into blank screen, and keeps password input on local validation error", async () => {
    mocks.fetchAccountOptions.mockResolvedValue({ smsEnabled: false });
    mocks.fetchActiveSessions.mockResolvedValue({ sessions: [], availableActions: [] });
    mocks.fetchBusinessEntryDefinition
      .mockRejectedValueOnce(new Error("网络繁忙，字段定义暂不可用"))
      .mockResolvedValueOnce({
        key: "user_self_profile",
        version: 1,
        title: "本人资料",
        entityType: "user_self_profile",
        fields: []
      });

    const root = mountComponent(SettingsPage);
    await flush();

    // Error alert MUST be visible outside v-if="loadedDefinition"
    const errorAlert = allNodes(root).find(
      (n) => n.tag === "t-alert-stub" && n.props.theme === "error" && String(n.props.title ?? "").includes("基本资料加载失败")
    );
    expect(errorAlert).toBeDefined();
    expect(nodeText(errorAlert!)).toContain("网络繁忙，字段定义暂不可用");

    // Clicking retry recovers the form
    const retryBtn = allNodes(errorAlert!).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("重试")
    );
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();
    await flush();

    expect(
      allNodes(root).some((n) => n.tag === "t-button-stub" && nodeText(n).includes("保存基本资料"))
    ).toBe(true);

    // Local password validation error must NOT wipe currentPassword
    const passwordInputs = allNodes(root).filter(
      (n) => n.tag === "t-input-stub" && n.props.type === "password"
    );
    const currentPwdInput = passwordInputs.find((n) => n.props.placeholder === "请输入当前密码")!;
    const newPwdInput = passwordInputs.find((n) => n.props.placeholder === "至少 8 位")!;
    const confirmPwdInput = passwordInputs.find((n) => n.props.placeholder === "请再次输入新密码")!;
    (currentPwdInput.props["onUpdate:modelValue"] as (v: string) => void)("OldPass@2026");
    (newPwdInput.props["onUpdate:modelValue"] as (v: string) => void)("Short1");
    (confirmPwdInput.props["onUpdate:modelValue"] as (v: string) => void)("Short1");
    await nextTick();

    const passwordForm = allNodes(root).filter((n) => n.tag === "form").pop()!;
    (passwordForm.props.onSubmit as (e?: { preventDefault?: () => void }) => void)({ preventDefault: () => undefined });
    await flush();

    expect(nodeText(root)).toContain("新密码至少需要 8 个字符");
    expect(currentPwdInput.props.modelValue).toBe("OldPass@2026");
  });

  it("CompanyEntityListPage: never renders a green success alert when disabling fails, and shows error alert inside dialog", async () => {
    mocks.fetchCompanyEntityManagement.mockResolvedValue([
      {
        id: "ent-1",
        name: "云南建工一建有限公司",
        unifiedSocialCreditCode: "91530000123456789X",
        registeredAddress: "昆明市",
        dataStatus: "complete",
        isActive: true,
        updatedAt: "2026-12-10T08:00:00Z"
      }
    ]);
    mocks.fetchCompanyEntityManagementCapability.mockResolvedValue({
      availableActions: ["update_company_entity", "update_company_entity_status"]
    });
    mocks.updateCompanyEntityStatus.mockRejectedValue(new Error("存在未完结付款，暂时无法停用"));

    const root = mountComponent(CompanyEntityListPage);
    await flush();

    const stopBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).trim() === "停用"
    )!;
    expect(stopBtn.props.theme).toBe("danger");
    (stopBtn.props.onClick as () => void)();
    await flush();

    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(dialog).toBeDefined();
    expect((dialog.props["confirm-btn"] as { theme?: string })?.theme).toBe("danger");

    (dialog.props.onConfirm as () => void)();
    await flush();

    // Must NOT show any green success alert!
    const successAlerts = allNodes(root).filter(
      (n) => n.tag === "t-alert-stub" && n.props.theme === "success"
    );
    expect(successAlerts).toHaveLength(0);

    // Must show error alert INSIDE the open dialog
    const dialogErrorAlerts = allNodes(dialog).filter(
      (n) => n.tag === "t-alert-stub" && n.props.theme === "error"
    );
    expect(dialogErrorAlerts).toHaveLength(1);
    expect(nodeText(dialogErrorAlerts[0]!)).toContain("存在未完结付款，暂时无法停用");
  });

  it("AuditLogPage: removes fake query button in download tab and renders trace details in a scroll-safe TDesign Dialog", async () => {
    mocks.fetchAuditLogs.mockResolvedValue({
      rows: [
        {
          id: "audit-1",
          occurredAt: "2026-12-10T09:30:00.000Z",
          actor: "张财务",
          action: "审批通过",
          actionTone: "success",
          businessType: "付款申请",
          businessTarget: "FK-2026-088",
          ipAddress: "118.122.10.9",
          deviceLabel: "Chrome / macOS",
          resultRisk: "敏感",
          riskTone: "warning",
          summary: "批准付款申请 FK-2026-088",
          trace: "trace-raw-088"
        }
      ],
      summary: { total: 1, login: 0, approval: 1, file: 0, security: 0 }
    });
    mocks.fetchFileDownloadAudits.mockResolvedValue({
      rows: [],
      summary: { total: 0, ticket: 0, downloaded: 0, missingReason: 0 }
    });

    const root = mountComponent(AuditLogPage);
    await flush();

    // Dialog is closed initially
    expect(allNodes(root).find((n) => n.tag === "t-dialog-stub")).toBeUndefined();

    // Click "追溯详情"
    const traceLink = allNodes(root).find(
      (n) => n.tag === "t-link-stub" && nodeText(n).includes("追溯详情")
    )!;
    (traceLink.props.onClick as () => void)();
    await flush();

    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub");
    expect(dialog).toBeDefined();
    expect(nodeText(dialog!)).toContain("审计追溯详情");
    expect(nodeText(dialog!)).toContain("2026-12-10T09:30:00.000Z");
    expect(nodeText(dialog!)).toContain("张财务");
    expect(nodeText(dialog!)).toContain("118.122.10.9");
    expect(nodeText(dialog!)).toContain("Chrome / macOS");
    expect(nodeText(dialog!)).toContain("批准付款申请 FK-2026-088");

    // Switch to download tab -> must NOT contain fake "查询" button
    const tabs = allNodes(root).find((n) => n.tag === "t-tabs-stub")!;
    (tabs.props["onUpdate:modelValue"] as (v: string) => void)("download");
    await flush();

    const queryBtns = allNodes(root).filter(
      (n) => n.tag === "t-button-stub" && nodeText(n).trim() === "查询"
    );
    expect(queryBtns).toHaveLength(0);
  });

  it("JgActiveSessionsPanel: renders revoke errors inside the open confirmation dialog instead of behind backdrop", async () => {
    mocks.fetchActiveSessions.mockResolvedValue({
      sessions: [
        {
          id: "sess-cur",
          deviceLabel: "Chrome / macOS",
          ipAddress: "10.0.0.1",
          loginAt: "2026-12-10T01:00:00Z",
          lastActiveAt: "2026-12-10T02:00:00Z",
          expiresAt: "2026-12-17T02:00:00Z",
          isCurrent: true
        },
        {
          id: "sess-other",
          deviceLabel: "Safari / iOS",
          ipAddress: "10.0.0.2",
          loginAt: "2026-12-10T01:00:00Z",
          lastActiveAt: "2026-12-10T02:00:00Z",
          expiresAt: "2026-12-17T02:00:00Z",
          isCurrent: false
        }
      ],
      availableActions: ["revoke_session", "revoke_other_sessions"]
    });
    mocks.revokeActiveSession.mockRejectedValue(new Error("目标设备会话已过期"));
    mocks.revokeOtherActiveSessions.mockRejectedValue(new Error("批量下线服务繁忙"));

    const root = mountComponent(JgActiveSessionsPanel);
    await flush();

    // 1. Single device revoke failure renders inside dialog
    const singleBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).trim() === "下线"
    )!;
    (singleBtn.props.onClick as () => void)();
    await flush();

    const singleDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认下线该设备")
    )!;
    expect(singleDialog).toBeDefined();
    expect((singleDialog.props["confirm-btn"] as { theme?: string })?.theme).toBe("danger");

    (singleDialog.props.onConfirm as () => void)();
    await flush();

    const singleDialogError = allNodes(singleDialog).find(
      (n) => n.tag === "t-alert-stub" && n.props.theme === "error"
    );
    expect(singleDialogError).toBeDefined();
    expect(nodeText(singleDialogError!)).toContain("目标设备会话已过期");

    // 2. Revoke others failure renders inside dialog
    const othersBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("下线其他所有设备")
    )!;
    (othersBtn.props.onClick as () => void)();
    await flush();

    const othersDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认下线其他所有设备")
    )!;
    expect(othersDialog).toBeDefined();
    (othersDialog.props.onConfirm as () => void)();
    await flush();

    const othersDialogError = allNodes(othersDialog).find(
      (n) => n.tag === "t-alert-stub" && n.props.theme === "error"
    );
    expect(othersDialogError).toBeDefined();
    expect(nodeText(othersDialogError!)).toContain("批量下线服务繁忙");
  });
});

describe("PR-P0-2: 12 P0 Zero-Confirmation High-Risk Actions Interception", () => {
  it("ProjectCloseProfitPanel: blocks direct profit/distribution mutations until L3 password confirmation succeeds", async () => {
    const auth = useAuthStore();
    const verifySpy = vi.spyOn(auth, "verifyUnlockPassword")
      .mockRejectedValueOnce(new Error("当前登录密码不正确"))
      .mockResolvedValueOnce({ ok: true });
    mocks.fetchProjectCloseProfitWorkbench.mockResolvedValue({
      availableActions: ["confirm_final_profit"]
    });
    mocks.confirmProjectFinalProfit.mockResolvedValue({});

    const root = mountComponent(ProjectCloseProfitPanel, {
      projectId: "proj-1",
      loading: false,
      error: "",
      workbench: {
        schema: "project_close_profit/V1",
        projectId: "proj-1",
        canReconcileImpacts: false,
        availableActions: ["confirm_final_profit"],
        projection: {
          readAt: "2026-12-10T08:00:00Z",
          cutoffAt: "2026-12-10T08:00:00Z",
          fingerprint: "fp-1",
          view: {
            integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
            operating: { confirmedIncomeCents: "5000000", confirmedCostCents: "3000000" },
            actualFunds: {},
            restrictions: {},
            profitAndLoss: {
              currentOperatingProfitCents: "2000000",
              estimatedClearingExpenseCents: "0",
              currentEstimatedProfitCents: "2000000"
            },
            distribution: {
              cashCeilingCents: "2000000",
              projectedProfitCeilingCents: "2000000",
              currentDistributableProfitCents: "2000000"
            },
            evidence: {}
          }
        },
        stages: [
          {
            key: "final_profit",
            label: "最终盈亏确认",
            status: "ready",
            responsibility: "高管确认",
            blockedReason: null,
            currentVersion: null,
            availableActions: ["confirm_final_profit"]
          }
        ],
        currentProfitConfirmation: null,
        currentDistribution: null,
        currentDecisionSubmissions: {
          finalProfit: {
            id: "sub-1",
            decisionKind: "final_profit",
            revision: 1,
            projectionFingerprint: "fp-1",
            proposalSnapshot: { finalProfitCents: "2000000" },
            basisSnapshot: {},
            preparedAt: "2026-12-10T07:00:00Z",
            submittedAt: "2026-12-10T07:30:00Z"
          },
          distribution: null
        },
        downstreamCostAttestations: [],
        participatingCompanies: [],
        temporaryDistributions: [],
        impacts: [],
        history: {
          stageVersions: [],
          profitConfirmations: [],
          distributions: [],
          decisionSubmissions: []
        }
      }
    });
    await flush();

    // Clicking button opens L3 confirmation dialog, does NOT call API
    const actionBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("最终确认盈亏")
    )!;
    (actionBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.confirmProjectFinalProfit).not.toHaveBeenCalled();
    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(dialog).toBeDefined();
    expect(nodeText(dialog)).toContain("¥20,000.00");

    // Wrong password -> blocked, error shown in dialog
    const pwdInput = allNodes(dialog).find((n) => n.tag === "t-input-stub" && n.props.type === "password")!;
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("wrong");
    await nextTick();
    const confirmBtn = allNodes(dialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认最终确认盈亏")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await flush();

    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(mocks.confirmProjectFinalProfit).not.toHaveBeenCalled();
    expect(nodeText(dialog)).toContain("当前登录密码不正确");

    // Correct password -> executes API once
    (pwdInput.props["onUpdate:modelValue"] as (v: string) => void)("Correct@2026");
    await nextTick();
    (confirmBtn.props.onClick as () => void)();
    await flush();

    expect(verifySpy).toHaveBeenCalledTimes(2);
    expect(mocks.confirmProjectFinalProfit).toHaveBeenCalledTimes(1);
  });

  it("PublicCashHandoverPanel: requires L3 password confirmation with facts before starting cash handover", async () => {
    const auth = useAuthStore();
    const verifySpy = vi.spyOn(auth, "verifyUnlockPassword").mockResolvedValue({ ok: true });
    mocks.fetchPublicCashHandovers.mockResolvedValue({
      revision: 2,
      currentCustodian: { id: "user-1", name: "张主管", isActive: true },
      candidates: [{ id: "user-2", name: "李出纳" }],
      canStart: true,
      canClaimInitial: false,
      canRecoverInitial: false,
      handovers: []
    });

    const root = mountComponent(PublicCashHandoverPanel);
    await flush();

    const select = allNodes(root).find((n) => n.tag === "t-select-stub")!;
    const input = allNodes(root).find((n) => n.tag === "t-input-stub")!;
    const textarea = allNodes(root).find((n) => n.tag === "t-textarea-stub")!;
    (select.props["onUpdate:modelValue"] as (v: string) => void)("user-2");
    (input.props["onUpdate:modelValue"] as (v: string) => void)("5000.00");
    (textarea.props["onUpdate:modelValue"] as (v: string) => void)("盘点现金清点单#1");
    await nextTick();

    const startBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("发起现金交接")
    )!;
    (startBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.startPublicCashHandover).not.toHaveBeenCalled();
    const dialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(dialog).toBeDefined();
    expect(nodeText(dialog)).toContain("李出纳");
    expect(nodeText(dialog)).toContain("¥5,000.00");

    // Empty password blocks submit
    const confirmBtn = allNodes(dialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认发起交接")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await nextTick();
    expect(verifySpy).not.toHaveBeenCalled();
    expect(nodeText(dialog)).toContain("请输入当前登录密码");
  });

  it("SignedContractSettlementPage: intercepts confirm (L3 password) and return (L2 danger reason) before calling review API", async () => {
    mocks.route.query = { projectId: "p-1", settlementId: "s-1" };
    mocks.fetchProjects.mockResolvedValue([{ id: "p-1", name: "示范项目" }]);
    mocks.fetchSignedSettlementContracts.mockResolvedValue([
      { id: "c-1", kind: "downstream", label: "HT-001 钢材采购", relationship: "inside" }
    ]);
    mocks.fetchSignedSettlements.mockResolvedValue([
      {
        id: "s-1",
        contractId: "c-1",
        contractKind: "downstream",
        number: "JS-001",
        amountYuan: "88000.00",
        state: "pending_review",
        revision: 1,
        reviewReason: null,
        attachments: [],
        canUpdate: false,
        canReview: true,
        canReadAttachments: true,
        selfReview: false
      }
    ]);
    mocks.fetchSignedSettlementOverview.mockResolvedValue({
      name: "钢材采购",
      party: "我方公司",
      counterparty: "华兴建材",
      confirmedYuan: "10000.00",
      canRegister: false
    });

    const root = mountComponent(SignedContractSettlementPage);
    await flush();

    // 1. Clicking "通过并入账" opens L3 password dialog without calling API
    const approveBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("通过并入账")
    )!;
    (approveBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.reviewSignedSettlement).not.toHaveBeenCalled();

    const confirmDialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(nodeText(confirmDialog)).toContain("¥88,000.00");
    expect(allNodes(confirmDialog).some((n) => n.tag === "t-input-stub" && n.props.type === "password")).toBe(true);

    // Close and click "驳回" (must be danger button and require reason)
    const cancelBtn = allNodes(confirmDialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("取消")
    )!;
    (cancelBtn.props.onClick as () => void)();
    await flush();

    const rejectBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).trim() === "驳回"
    )!;
    expect(rejectBtn.props.theme).toBe("danger");
    (rejectBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.reviewSignedSettlement).not.toHaveBeenCalled();

    const rejectDialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    const confirmRejectBtn = allNodes(rejectDialog).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("确认驳回")
    )!;
    expect(confirmRejectBtn.props.theme).toBe("danger");
    (confirmRejectBtn.props.onClick as () => void)();
    await nextTick();
    expect(mocks.reviewSignedSettlement).not.toHaveBeenCalled();
    expect(nodeText(rejectDialog)).toContain("请填写驳回原因");
  });

  it("ExternalContractDetailPage: intercepts abandon (L2 danger), reject (L2 danger), withdraw (L1 popconfirm), and direct archive (L3 password)", async () => {
    mocks.getExternalContractApplicationDetail.mockResolvedValue({
      id: "ext-1",
      applicationCode: "BW-2026-001",
      paperContractNumber: "HT-EXT-001",
      contractName: "外协钢结构分包合同",
      applicationType: "outside",
      status: "in_approval",
      project: { id: "p-1", code: "XM-01", name: "示范项目" },
      applicantName: "李经办",
      applicantRoleKey: "contract_director",
      affiliateNameSnapshot: "施工企业A",
      counterpartyName: "钢构分包商B",
      contractTypeKey: "material_purchase",
      amountNature: "fixed",
      amountCents: "35000000",
      taxRateBps: 900,
      signedAt: "2026-12-01",
      summary: "钢结构施工",
      paymentTermsSummary: "按进度付款",
      advanceAllowed: false,
      advanceLimitCents: null,
      advanceTermsSummary: null,
      draftFiles: [],
      signedFiles: [{ id: "sf-1", fileId: "file-1", originalName: "双签原件.pdf", sizeBytes: 20480 }],
      ownerContractRisk: { status: "clear", message: "", requiresExplicitConfirmation: false },
      reviewContext: { isSelfReview: false },
      canDirectArchiveConfirm: true,
      availableActions: ["withdraw", "abandon", "review", "upload_signed_archive"],
      approvalInstance: null
    });

    const root = mountComponent(ExternalContractDetailPage);
    await flush();

    // Withdraw opens TDesign confirmation dialog (no immediate API call until confirmed)
    const withdrawBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("撤回修改")
    )!;
    expect(withdrawBtn).toBeDefined();
    (withdrawBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.withdrawExternalContractApplication).not.toHaveBeenCalled();
    const withdrawDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认撤回合同审批")
    )!;
    expect(withdrawDialog).toBeDefined();
    (withdrawDialog.props.onCancel as () => void)();
    await flush();

    // Clicking "放弃申请" opens danger L2 dialog requiring reason
    const abandonBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("放弃申请")
    )!;
    (abandonBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.abandonExternalContractApplication).not.toHaveBeenCalled();
    const abandonDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认放弃合同审批申请")
    )!;
    expect(abandonDialog).toBeDefined();
    expect(nodeText(abandonDialog)).toContain("外协钢结构分包合同");

    // Close abandon dialog, click "驳回终止" -> inline JgInlineApprovalPanel blocks empty reason and wraps in L1 popconfirm (zero modal)
    (allNodes(abandonDialog).find((n) => n.tag === "t-button-stub" && nodeText(n).includes("取消"))!.props.onClick as () => void)();
    await flush();

    const rejectPopconfirm = allNodes(root).find(
      (n) => n.tag === "t-popconfirm-stub" && n.props["data-popconfirm-action"] === "reject"
    )!;
    expect(rejectPopconfirm).toBeDefined();
    const rejectBtn = allNodes(rejectPopconfirm).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("驳回终止")
    )!;
    expect(rejectBtn).toBeDefined();
    (rejectPopconfirm.props.onVisibleChange as (v: boolean) => void)(true);
    await flush();
    expect(mocks.reviewExternalContractApplication).not.toHaveBeenCalled();
    expect(
      allNodes(root).some(
        (n) => n.tag === "t-alert-stub" && n.props["data-testid"] === "jg-inline-approval-error" && String(n.props.message ?? "").includes("请填写驳回原因")
      )
    ).toBe(true);

    // Check confirmImmediately -> clicking "上传并立即归档生效" opens L3 password dialog
    const checkbox = allNodes(root).find((n) => n.tag === "t-checkbox-stub")!;
    (checkbox.props["onUpdate:modelValue"] as (v: boolean) => void)(true);
    await nextTick();
    const directArchiveBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("上传并立即归档生效")
    )!;
    (directArchiveBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.uploadExternalContractSignedArchive).not.toHaveBeenCalled();
    const archiveDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && String(n.props.header ?? "").includes("确认上传并立即归档生效")
    )!;
    expect(archiveDialog).toBeDefined();
    expect(allNodes(archiveDialog).some((n) => n.tag === "t-input-stub" && n.props.type === "password")).toBe(true);
  });

  it("HistoryExpensePage: intercepts supervisor confirm (L2 reason) and activate verified rows (L3 password + primary theme)", async () => {
    mocks.route.query = { projectId: "p-1", recordId: "b-1" };
    mocks.fetchProjects.mockResolvedValue([{ id: "p-1", name: "示范项目" }]);
    mocks.fetchHistoryExpenseCapability.mockResolvedValue({
      actions: { manage: true, verify: true, confirm: true, activate: true, correct: true }
    });
    mocks.fetchHistoryExpenseBatches.mockResolvedValue([
      {
        id: "b-1",
        batchNo: "LSFY-2026-001",
        status: "verified",
        statusLabel: "待入账",
        revision: 2,
        totalRows: 3,
        activatedRows: 0,
        pendingRows: 1,
        createdAt: "2026-12-10T08:00:00Z",
        activatedAt: null
      }
    ]);
    mocks.fetchHistoryExpenseBatch.mockResolvedValue({
      id: "b-1",
      projectId: "p-1",
      batchNo: "LSFY-2026-001",
      status: "verified",
      statusLabel: "待入账",
      revision: 2,
      importFingerprint: "fp",
      totalRows: 3,
      activatedRows: 0,
      pendingRows: 1,
      verifiedRows: 2,
      createdAt: "2026-12-10T08:00:00Z",
      activatedAt: null,
      summary: {
        totalRows: 3,
        verifiedRows: 2,
        pendingRows: 1,
        notOccurredRows: 0,
        activatedRows: 0,
        unknownPaymentRows: 0,
        unpaidRows: 0,
        zeroAmountRows: 0,
        pendingSourceRows: 0,
        totalAmountCents: "300000",
        verifiedAmountCents: "200000",
        postedAmountCents: "0",
        pendingAmountCents: "100000",
        paidAmountCents: "200000",
        categories: []
      },
      confirmation: null,
      canVerify: true,
      canConfirm: true,
      canActivate: true,
      canCorrect: false,
      rows: []
    });

    const root = mountComponent(HistoryExpensePage);
    await flush();

    // Activate button must be primary (not success) and open L3 password dialog
    const activateBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("入账已核实行")
    )!;
    expect(activateBtn.props.theme).toBe("primary");
    (activateBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.activateHistoryExpenseBatch).not.toHaveBeenCalled();
    const activateDialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(nodeText(activateDialog)).toContain("LSFY-2026-001");
    expect(allNodes(activateDialog).some((n) => n.tag === "t-input-stub" && n.props.type === "password")).toBe(true);

    // Close and click "主管复核" -> opens L2 reason dialog
    (allNodes(activateDialog).find((n) => n.tag === "t-button-stub" && nodeText(n).includes("取消"))!.props.onClick as () => void)();
    await flush();

    const confirmBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("主管复核")
    )!;
    (confirmBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.confirmHistoryExpenseBatch).not.toHaveBeenCalled();
    const reviewDialog = allNodes(root).find((n) => n.tag === "t-dialog-stub")!;
    expect(allNodes(reviewDialog).some((n) => n.tag === "t-textarea-stub")).toBe(true);
  });

  it("verifies TemporaryContractAdvanceDetailPage, ProjectOperatingOverviewPage, and LayoutTemplateEditorPage confirmation wiring", () => {
    const tempSource = readFileSync(
      new URL("./temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue", import.meta.url),
      "utf8"
    );
    expect(tempSource).toContain("openMainApprovalConfirm('approve')");
    expect(tempSource).toContain("openMainApprovalConfirm('return_to_applicant')");
    expect(tempSource).toContain("openMainApprovalConfirm('reject')");
    expect(tempSource).toContain("openWithdrawApprovalDialog");
    expect(tempSource).toContain("openBindConfirmDialog");
    expect(tempSource).toContain("openExpenseRequestConfirm");
    expect(tempSource).toContain("openExpenseConversionApprovalConfirm(conv, 'approve')");
    expect(tempSource).toContain("openExpenseConversionApprovalConfirm(conv, 'reject')");
    expect(tempSource).toContain("await auth.verifyUnlockPassword(values.password)");

    const overviewSource = readFileSync(
      new URL("./projects/ProjectOperatingOverviewPage.vue", import.meta.url),
      "utf8"
    );
    expect(overviewSource).toContain('@click="openExpenseSubmitConfirm"');
    expect(overviewSource).toContain('@submit.prevent="openExpenseSubmitConfirm"');
    expect(overviewSource).toContain('v-model="expenseSubmitDialogVisible"');
    expect(overviewSource).toContain(':facts="expenseSubmitConfirmFacts"');

    const layoutSource = readFileSync(
      new URL("./contract-templates/LayoutTemplateEditorPage.vue", import.meta.url),
      "utf8"
    );
    expect(layoutSource).toContain('@click="openPublishDialog"');
    expect(layoutSource).toContain('v-model="publishDialogVisible"');
    expect(layoutSource).toContain(':facts="publishConfirmFacts"');
    expect(layoutSource).toContain(':require-reason="!publicationSummary.trim()"');
  });
});
