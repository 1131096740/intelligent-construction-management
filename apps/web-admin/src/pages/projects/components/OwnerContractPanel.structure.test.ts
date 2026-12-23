/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ApprovalWithdrawDialog from "../../../components/ApprovalWithdrawDialog.vue";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import OwnerContractPanel from "./OwnerContractPanel.vue";
import type { ProjectOwnerContractsListResponse } from "../../../api/project-owner-contract.api";

const apiMocks = vi.hoisted(() => ({
  fetchProjectOwnerContracts: vi.fn(),
  fetchProjectOwnerContractDetail: vi.fn(),
  uploadProjectOwnerContractFile: vi.fn(),
  recordProjectOwnerContract: vi.fn(),
  confirmProjectOwnerContract: vi.fn(),
  returnProjectOwnerContract: vi.fn(),
  withdrawProjectOwnerContract: vi.fn(),
  updateProjectOwnerContractDraft: vi.fn(),
  resubmitProjectOwnerContract: vi.fn(),
  abandonProjectOwnerContract: vi.fn(),
  voidProjectOwnerContract: vi.fn(),
  recordProjectOwnerContractSupplement: vi.fn(),
  confirmProjectOwnerContractSupplement: vi.fn(),
  returnProjectOwnerContractSupplement: vi.fn(),
  withdrawProjectOwnerContractSupplement: vi.fn(),
  updateProjectOwnerContractSupplementDraft: vi.fn(),
  resubmitProjectOwnerContractSupplement: vi.fn(),
  abandonProjectOwnerContractSupplement: vi.fn(),
  voidProjectOwnerContractSupplement: vi.fn()
}));

vi.mock("../../../api/project-owner-contract.api", () => apiMocks);
vi.mock("../../../api/private-file.api", () => ({
  downloadPrivateFileByTicket: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn()
}));
vi.mock("../../../composables/useCompactViewport", () => ({
  useCompactViewport: () => Vue.ref(false)
}));
vi.mock("../../../lib/use-unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({ requestClose: vi.fn().mockResolvedValue(true) })
}));
vi.mock("../../../components/JgInlineFileGallery.vue", () => ({
  default: Vue.defineComponent({ render: () => Vue.h("div", { class: "jg-gallery-stub" }) })
}));
vi.mock("../../../components/JgFullscreenActionPage.vue", () => ({
  default: Vue.defineComponent({
    props: ["visible", "title", "subtitle"],
    setup(props, { slots }) {
      return () =>
        props.visible
          ? Vue.h("div", { class: "jg-fullscreen-stub", "data-title": props.title }, [
              slots.default?.(),
              slots.footer?.()
            ])
          : null;
    }
  })
}));

const source = readFileSync(new URL("./OwnerContractPanel.vue", import.meta.url), "utf8");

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

attachClientRender(
  OwnerContractPanel as unknown as Record<string, unknown>,
  new URL("./OwnerContractPanel.vue", import.meta.url)
);
attachClientRender(
  ApprovalWithdrawDialog as unknown as Record<string, unknown>,
  new URL("../../../components/ApprovalWithdrawDialog.vue", import.meta.url)
);
attachClientRender(
  SensitiveActionDialog as unknown as Record<string, unknown>,
  new URL("../../../components/SensitiveActionDialog.vue", import.meta.url)
);

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const createNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: createNode,
  createText: (text) => createNode("text", text),
  createComment: (text) => createNode("comment", text),
  insert: (child, parent, anchor) => {
    child.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, child);
    else parent.children.push(child);
  },
  remove: (child) => {
    if (!child.parent) return;
    const idx = child.parent.children.indexOf(child);
    if (idx >= 0) child.parent.children.splice(idx, 1);
    child.parent = null;
  },
  patchProp: (el, key, _prev, next) => {
    el.props[key] = next;
  },
  setText: (node, text) => {
    node.text = text;
  },
  setElementText: (el, text) => {
    el.children = [createNode("text", text)];
  },
  parentNode: (node) => node?.parent ?? null,
  nextSibling: (node) => {
    if (!node?.parent) return null;
    const idx = node.parent.children.indexOf(node);
    return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
  }
});

function collectText(node: TestNode): string {
  if (node.tag === "text") return node.text;
  return node.children.map(collectText).join("");
}

function findAll(node: TestNode, predicate: (n: TestNode) => boolean): TestNode[] {
  const out: TestNode[] = [];
  if (predicate(node)) out.push(node);
  for (const child of node.children) out.push(...findAll(child, predicate));
  return out;
}

async function flush() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

describe("OwnerContractPanel layout overflow & contractor fallback", () => {
  it("constrains grid/card width and wraps the table to prevent 1440px clipping", () => {
    expect(source).toMatch(/\.owner-contract-panel\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*min-width:\s*0/s);
    expect(source).toContain(".owner-contract-panel :deep(.t-card__body)");
    expect(source).toContain('class="owner-contract-panel__table-wrap"');
    expect(source).toMatch(/\.owner-contract-panel__table-wrap\s*\{[^}]*min-width:\s*0[^}]*overflow-x:\s*auto/s);
    expect(source).toMatch(/\.owner-contract-panel__metric\s*\{[^}]*min-width:\s*0/s);
  });

  it("falls back to bound project contractor party display name before dash", () => {
    expect(source).toContain("contractorPartyDisplayName.value ||");
  });

  it("aligns gallery file-read whitelist with full owner contract read roles and excludes employee/super_admin", () => {
    for (const role of [
      "general_manager",
      "deputy_general_manager",
      "project_manager",
      "budget_director",
      "budget_staff",
      "material_director",
      "material_staff",
      "comprehensive_director",
      "comprehensive_staff"
    ]) {
      expect(source).toContain(`"${role}"`);
    }
    const setMatch = source.match(/OWNER_CONTRACT_FILE_READ_ROLES = new Set\(\[([\s\S]*?)\]\);/);
    expect(setMatch).not.toBeNull();
    expect(setMatch![1]).not.toContain('"employee"');
    expect(setMatch![1]).not.toContain('"super_admin"');
  });

  it("integrates ApprovalWithdrawDialog for pending contract & supplement withdrawal and supports draft/resubmit/abandon/legacy statuses", () => {
    expect(source).toContain("import ApprovalWithdrawDialog");
    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("openWithdraw({ kind: 'withdraw_contract'");
    expect(source).toContain("openWithdraw({ kind: 'withdraw_supplement'");
    expect(source).toContain("updateProjectOwnerContractDraft");
    expect(source).toContain("resubmitProjectOwnerContract");
    expect(source).toContain("abandonProjectOwnerContract");
    expect(source).toContain("updateProjectOwnerContractSupplementDraft");
    expect(source).toContain("resubmitProjectOwnerContractSupplement");
    expect(source).toContain("abandonProjectOwnerContractSupplement");
    expect(source).toContain('draft: "草稿"');
    expect(source).toContain('withdrawn: "已撤回"');
    expect(source).toContain('abandoned: "已放弃"');
    expect(source).toContain("编辑草稿");
    expect(source).toContain("保存草稿");
    expect(source).toContain("重新提交待确认");
    expect(source).toContain("放弃业主主合同草稿");
    expect(source).toContain("放弃补充协议草稿");
  });
});

describe("OwnerContractPanel Wave 3 interactive withdraw/draft/resubmit/abandon flows", () => {
  const baseResponse: ProjectOwnerContractsListResponse = {
    project: {
      id: "proj-1",
      name: "测试总包项目",
      code: "PRJ-001",
      isActive: true,
      contractingMode: "external_construction_enterprise"
    },
    contractingMode: "external_construction_enterprise",
    constructionEnterprise: {
      assignmentId: "aff-1",
      name: "中建某局集团有限公司",
      unifiedSocialCreditCode: "91110000100000001X"
    },
    availableActions: ["record_owner_contract"],
    canSelfConfirm: true,
    summary: {
      totalCount: 3,
      effectiveCount: 1,
      pendingConfirmCount: 1,
      effectiveFixedTotalCents: "100000000",
      hasUncappedEffective: false
    },
    contracts: [
      {
        id: "oc-pending",
        projectId: "proj-1",
        ownerName: "厦门建投",
        contractName: "待确认主合同",
        contractCode: "YZ-PENDING-01",
        signedAt: "2026-06-01T00:00:00.000Z",
        amountNature: "fixed",
        amountCents: "50000000",
        estimatedAmountCents: null,
        supplementDeltaCents: "0",
        effectiveAmountCents: "50000000",
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按月进度",
        retentionSummary: "3%质保金",
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "中建某局集团有限公司",
        affiliateCreditCodeSnapshot: "91110000100000001X",
        fileId: "file-p1",
        documentVersion: 1,
        fileContentSha256Snapshot: "a".repeat(64),
        recordedByUserId: "staff-1",
        recordedByName: "合同专员",
        recordedByRoleKey: "contract_staff",
        confirmedByUserId: null,
        confirmedByName: null,
        confirmedAt: null,
        selfConfirmed: false,
        selfConfirmReason: null,
        requiresSelfConfirmReason: false,
        status: "pending_confirm",
        returnReason: null,
        returnedAt: null,
        withdrawReason: null,
        withdrawnAt: null,
        voidReason: null,
        voidedAt: null,
        availableActions: ["withdraw"],
        supplements: [],
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z"
      },
      {
        id: "oc-draft",
        projectId: "proj-1",
        ownerName: "厦门建投",
        contractName: "草稿主合同",
        contractCode: "YZ-DRAFT-01",
        signedAt: "2026-06-02T00:00:00.000Z",
        amountNature: "fixed",
        amountCents: "60000000",
        estimatedAmountCents: null,
        supplementDeltaCents: "0",
        effectiveAmountCents: "60000000",
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按月进度",
        retentionSummary: "3%质保金",
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "中建某局集团有限公司",
        affiliateCreditCodeSnapshot: "91110000100000001X",
        fileId: "file-d1",
        documentVersion: 1,
        fileContentSha256Snapshot: "a".repeat(64),
        recordedByUserId: "staff-1",
        recordedByName: "合同专员",
        recordedByRoleKey: "contract_staff",
        confirmedByUserId: null,
        confirmedByName: null,
        confirmedAt: null,
        selfConfirmed: false,
        selfConfirmReason: null,
        requiresSelfConfirmReason: false,
        status: "draft",
        returnReason: null,
        returnedAt: null,
        withdrawReason: "修改后重提",
        withdrawnAt: "2026-06-03T00:00:00.000Z",
        voidReason: null,
        voidedAt: null,
        availableActions: ["edit_draft", "resubmit", "abandon"],
        supplements: [],
        createdAt: "2026-06-02T00:00:00.000Z",
        updatedAt: "2026-06-03T00:00:00.000Z"
      },
      {
        id: "oc-eff",
        projectId: "proj-1",
        ownerName: "厦门建投",
        contractName: "已生效主合同",
        contractCode: "YZ-EFF-01",
        signedAt: "2026-05-01T00:00:00.000Z",
        amountNature: "fixed",
        amountCents: "100000000",
        estimatedAmountCents: null,
        supplementDeltaCents: "0",
        effectiveAmountCents: "100000000",
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按月进度",
        retentionSummary: "3%质保金",
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "中建某局集团有限公司",
        affiliateCreditCodeSnapshot: "91110000100000001X",
        fileId: "file-e1",
        documentVersion: 1,
        fileContentSha256Snapshot: "a".repeat(64),
        recordedByUserId: "staff-1",
        recordedByName: "合同专员",
        recordedByRoleKey: "contract_staff",
        confirmedByUserId: "director-1",
        confirmedByName: "合同主管",
        confirmedAt: "2026-05-02T00:00:00.000Z",
        selfConfirmed: false,
        selfConfirmReason: null,
        requiresSelfConfirmReason: false,
        status: "effective",
        returnReason: null,
        returnedAt: null,
        withdrawReason: null,
        withdrawnAt: null,
        voidReason: null,
        voidedAt: null,
        availableActions: ["record_supplement"],
        supplements: [
          {
            id: "supp-pending",
            projectId: "proj-1",
            ownerContractId: "oc-eff",
            supplementCode: "YZ-EFF-B1",
            supplementName: "待确认补充协议",
            signedAt: "2026-07-01T00:00:00.000Z",
            changeDirection: "increase",
            amountDeltaCents: "5000000",
            summary: "增项",
            fileId: "file-sp1",
            documentVersion: 1,
            fileContentSha256Snapshot: "a".repeat(64),
            recordedByUserId: "staff-1",
            recordedByName: "合同专员",
            recordedByRoleKey: "contract_staff",
            status: "pending_confirm",
            confirmedByUserId: null,
            confirmedByName: null,
            confirmedAt: null,
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedAt: null,
            withdrawReason: null,
            withdrawnAt: null,
            voidReason: null,
            voidedAt: null,
            availableActions: ["withdraw"],
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z"
          },
          {
            id: "supp-draft",
            projectId: "proj-1",
            ownerContractId: "oc-eff",
            supplementCode: "YZ-EFF-B2",
            supplementName: "草稿补充协议",
            signedAt: "2026-07-02T00:00:00.000Z",
            changeDirection: "increase",
            amountDeltaCents: "8000000",
            summary: "增项草稿",
            fileId: "file-sd2",
            documentVersion: 1,
            fileContentSha256Snapshot: "a".repeat(64),
            recordedByUserId: "staff-1",
            recordedByName: "合同专员",
            recordedByRoleKey: "contract_staff",
            status: "draft",
            confirmedByUserId: null,
            confirmedByName: null,
            confirmedAt: null,
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedAt: null,
            withdrawReason: null,
            withdrawnAt: null,
            voidReason: null,
            voidedAt: null,
            availableActions: ["edit_draft", "resubmit", "abandon"],
            createdAt: "2026-07-02T00:00:00.000Z",
            updatedAt: "2026-07-02T00:00:00.000Z"
          },
          {
            id: "supp-abandoned",
            projectId: "proj-1",
            ownerContractId: "oc-eff",
            supplementCode: "YZ-EFF-B3",
            supplementName: "已放弃补充协议",
            signedAt: "2026-07-03T00:00:00.000Z",
            changeDirection: "unchanged",
            amountDeltaCents: "0",
            summary: "已放弃",
            fileId: "file-sa3",
            documentVersion: 1,
            fileContentSha256Snapshot: "a".repeat(64),
            recordedByUserId: "staff-1",
            recordedByName: "合同专员",
            recordedByRoleKey: "contract_staff",
            status: "abandoned",
            confirmedByUserId: null,
            confirmedByName: null,
            confirmedAt: null,
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedAt: null,
            withdrawReason: null,
            withdrawnAt: null,
            voidReason: null,
            voidedAt: null,
            availableActions: [],
            createdAt: "2026-07-03T00:00:00.000Z",
            updatedAt: "2026-07-03T00:00:00.000Z"
          }
        ],
        createdAt: "2026-05-01T00:00:00.000Z",
        updatedAt: "2026-05-02T00:00:00.000Z"
      }
    ]
  };

  beforeEach(() => {
    Object.values(apiMocks).forEach((fn) => fn.mockReset());
    apiMocks.fetchProjectOwnerContracts.mockResolvedValue(baseResponse);
    apiMocks.withdrawProjectOwnerContract.mockResolvedValue({ id: "oc-pending", status: "draft" });
    apiMocks.withdrawProjectOwnerContractSupplement.mockResolvedValue({ id: "supp-pending", status: "draft" });
    apiMocks.updateProjectOwnerContractDraft.mockResolvedValue({ id: "oc-draft", status: "draft" });
    apiMocks.resubmitProjectOwnerContract.mockResolvedValue({ id: "oc-draft", status: "pending_confirm" });
    apiMocks.abandonProjectOwnerContract.mockResolvedValue({ id: "oc-draft", status: "abandoned" });
    apiMocks.updateProjectOwnerContractSupplementDraft.mockResolvedValue({ id: "supp-draft", status: "draft" });
    apiMocks.resubmitProjectOwnerContractSupplement.mockResolvedValue({ id: "supp-draft", status: "pending_confirm" });
    apiMocks.abandonProjectOwnerContractSupplement.mockResolvedValue({ id: "supp-draft", status: "abandoned" });
  });

  function mountPanel() {
    const root = createNode("root");
    const app = renderer.createApp(OwnerContractPanel, { projectId: "proj-1" });
    app.provide(ssrContextKey, { modules: new Set<string>() });
    const passThrough = (tag: string) =>
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => h(tag, attrs, slots.default?.());
        }
      });
    app.component("t-card", passThrough("t-card"));
    app.component("t-loading", passThrough("t-loading"));
    app.component("t-space", passThrough("t-space"));
    app.component("t-tag", passThrough("t-tag"));
    app.component("t-alert", passThrough("t-alert"));
    app.component("t-empty", passThrough("t-empty"));
    app.component("t-button", passThrough("t-button"));
    app.component("t-link", passThrough("t-link"));
    app.component("t-input", passThrough("t-input"));
    app.component("t-textarea", passThrough("t-textarea"));
    app.component("t-select", passThrough("t-select"));
    app.component("t-date-picker", passThrough("t-date-picker"));
    app.component("t-upload", passThrough("t-upload"));
    app.component("t-checkbox", passThrough("t-checkbox"));
    app.component("t-radio-group", passThrough("t-radio-group"));
    app.component("t-radio-button", passThrough("t-radio-button"));
    app.component("t-form", passThrough("t-form"));
    app.component("t-form-item", passThrough("t-form-item"));
    app.component(
      "t-dialog",
      defineComponent({
        props: ["visible", "header"],
        setup(props, { slots }) {
          return () =>
            props.visible
              ? h("t-dialog", { header: props.header }, [slots.default?.(), slots.footer?.()])
              : null;
        }
      })
    );
    app.component(
      "t-table",
      defineComponent({
        props: ["data"],
        setup(props, { slots }) {
          return () =>
            h(
              "t-table",
              {},
              ((props.data as Array<Record<string, unknown>>) ?? []).map((row) =>
                h("tr", { "data-row-id": row.id }, [
                  slots.status?.({ row }),
                  slots.operation?.({ row })
                ])
              )
            );
        }
      })
    );
    app.mount(root);
    return { root, unmount: () => app.unmount() };
  }

  it("renders draft & abandoned badges and executes withdraw via ApprovalWithdrawDialog, draft save, resubmit, and abandon", async () => {
    const { root, unmount } = mountPanel();
    await flush();

    const text = collectText(root);
    expect(text).toContain("草稿");
    expect(text).toContain("已放弃");
    expect(text).toContain("编辑草稿");
    expect(text).toContain("重新提交");
    expect(text).toContain("放弃");

    // 1. Click withdraw on pending owner contract -> opens ApprovalWithdrawDialog -> confirm without password
    const withdrawLinks = findAll(root, (n) => n.tag === "t-link" && collectText(n).trim() === "撤回");
    expect(withdrawLinks.length).toBe(2); // 1 contract + 1 supplement
    (withdrawLinks[0].props.onClick as () => void)();
    await flush();

    const withdrawDialog = findAll(root, (n) => n.tag === "t-dialog" && n.props.header === "撤回待确认业主主合同");
    expect(withdrawDialog.length).toBe(1);
    const confirmWithdrawBtn = findAll(
      withdrawDialog[0],
      (n) => n.tag === "t-button" && collectText(n).trim() === "确认撤回至草稿"
    )[0];
    (confirmWithdrawBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.withdrawProjectOwnerContract).toHaveBeenCalledWith("proj-1", "oc-pending", undefined);

    // 2. Withdraw pending supplement via ApprovalWithdrawDialog
    const suppWithdrawLink = findAll(root, (n) => n.tag === "t-link" && collectText(n).trim() === "撤回")[1];
    (suppWithdrawLink.props.onClick as () => void)();
    await flush();
    const suppWithdrawDialog = findAll(root, (n) => n.tag === "t-dialog" && n.props.header === "撤回待确认补充协议");
    expect(suppWithdrawDialog.length).toBe(1);
    const confirmSuppWithdrawBtn = findAll(
      suppWithdrawDialog[0],
      (n) => n.tag === "t-button" && collectText(n).trim() === "确认撤回至草稿"
    )[0];
    (confirmSuppWithdrawBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.withdrawProjectOwnerContractSupplement).toHaveBeenCalledWith(
      "proj-1",
      "oc-eff",
      "supp-pending",
      undefined
    );

    // 3. Edit draft owner contract -> Save Draft & Resubmit
    const editLinks = findAll(root, (n) => n.tag === "t-link" && collectText(n).trim() === "编辑草稿");
    expect(editLinks.length).toBe(2);
    (editLinks[0].props.onClick as () => void)();
    await flush();
    const saveDraftBtn = findAll(root, (n) => n.tag === "t-button" && collectText(n).trim() === "保存草稿")[0];
    (saveDraftBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.updateProjectOwnerContractDraft).toHaveBeenCalledWith(
      "proj-1",
      "oc-draft",
      expect.objectContaining({ contractCode: "YZ-DRAFT-01", amountCents: "60000000" })
    );

    (editLinks[0].props.onClick as () => void)();
    await flush();
    const resubmitBtn = findAll(root, (n) => n.tag === "t-button" && collectText(n).trim() === "重新提交待确认")[0];
    (resubmitBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.resubmitProjectOwnerContract).toHaveBeenCalledWith(
      "proj-1",
      "oc-draft",
      expect.objectContaining({ contractCode: "YZ-DRAFT-01" })
    );

    // 4. Edit draft supplement -> Save Draft & Resubmit
    const editSuppLinks = findAll(root, (n) => n.tag === "t-link" && collectText(n).trim() === "编辑草稿");
    (editSuppLinks[1].props.onClick as () => void)();
    await flush();
    const saveSuppDraftBtn = findAll(root, (n) => n.tag === "t-button" && collectText(n).trim() === "保存草稿")[0];
    (saveSuppDraftBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.updateProjectOwnerContractSupplementDraft).toHaveBeenCalledWith(
      "proj-1",
      "oc-eff",
      "supp-draft",
      expect.objectContaining({ supplementCode: "YZ-EFF-B2", amountDeltaCents: "8000000" })
    );

    (editSuppLinks[1].props.onClick as () => void)();
    await flush();
    const resubmitSuppBtn = findAll(root, (n) => n.tag === "t-button" && collectText(n).trim() === "重新提交待确认")[0];
    (resubmitSuppBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.resubmitProjectOwnerContractSupplement).toHaveBeenCalledWith(
      "proj-1",
      "oc-eff",
      "supp-draft",
      expect.objectContaining({ supplementCode: "YZ-EFF-B2" })
    );

    // 5. Abandon draft owner contract (no password)
    const abandonLinks = findAll(root, (n) => n.tag === "t-link" && collectText(n).trim() === "放弃");
    expect(abandonLinks.length).toBe(2);
    (abandonLinks[0].props.onClick as () => void)();
    await flush();
    const abandonDialog = findAll(root, (n) => n.tag === "t-dialog" && n.props.header === "放弃业主主合同草稿");
    expect(abandonDialog.length).toBe(1);
    const confirmAbandonBtn = findAll(
      abandonDialog[0],
      (n) => n.tag === "t-button" && collectText(n).trim() === "确认放弃"
    )[0];
    (confirmAbandonBtn.props.onClick as () => void)();
    await flush();
    expect(apiMocks.abandonProjectOwnerContract).toHaveBeenCalledWith("proj-1", "oc-draft", undefined);

    unmount();
  });
});
