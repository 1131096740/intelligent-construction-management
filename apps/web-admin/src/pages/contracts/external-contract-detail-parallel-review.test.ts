/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, reactive, ssrContextKey } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalContractApplicationDetail } from "../../api/external-contract-application.api";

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
  getExternalContractApplicationDetail: vi.fn(),
  reviewExternalContractApplication: vi.fn(),
  withdrawExternalContractApplication: vi.fn(),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  route: { params: { applicationId: "ext-parallel-1" }, query: {} as Record<string, string> },
  routerPush: vi.fn()
}));

vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return {
    ...actual,
    useRoute: () => mocks.route,
    useRouter: () => ({ push: mocks.routerPush })
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastWarning: mocks.toastWarning,
  toastSuccess: mocks.toastSuccess,
  toastError: mocks.toastError
}));

vi.mock("../../api/external-contract-application.api", () => ({
  EXTERNAL_CONTRACT_STATUS_LABELS: {
    in_approval: "审批中",
    effective: "已归档生效",
    rejected: "已驳回"
  },
  EXTERNAL_CONTRACT_TYPE_LABELS: {
    labor_subcontract: "劳务分包合同"
  },
  getExternalContractApplicationDetail: mocks.getExternalContractApplicationDetail,
  reviewExternalContractApplication: mocks.reviewExternalContractApplication,
  submitExternalContractApplication: vi.fn(),
  uploadExternalContractApplicationFile: vi.fn(),
  uploadExternalContractSignedArchive: vi.fn(),
  withdrawExternalContractApplication: mocks.withdrawExternalContractApplication,
  abandonExternalContractApplication: vi.fn(),
  confirmExternalContractArchive: vi.fn(),
  confirmExternalContractSeal: vi.fn()
}));

vi.mock("../../components/ApprovalProgressPanel.vue", () => ({
  default: defineComponent({
    name: "ApprovalProgressPanel",
    props: ["businessType", "businessId", "postApprovalBusinessType", "postApprovalPreset", "refreshKey"],
    emits: ["loaded"],
    setup(props, { emit }) {
      return () => h("approval-progress-panel-stub", {
        businessType: props.businessType,
        businessId: props.businessId,
        postApprovalBusinessType: props.postApprovalBusinessType,
        postApprovalPreset: props.postApprovalPreset,
        refreshKey: props.refreshKey,
        onEmitLoaded: (flow: unknown) => emit("loaded", flow)
      });
    }
  })
}));

vi.mock("../../components/JgInlineFileGallery.vue", () => ({
  default: defineComponent({
    name: "JgInlineFileGallery",
    props: ["items", "previewReason", "downloadReason", "imageLayout", "emptyMessage"],
    setup(props) {
      return () => h("jg-inline-file-gallery-stub", {
        items: props.items,
        previewReason: props.previewReason,
        downloadReason: props.downloadReason,
        imageLayout: props.imageLayout,
        emptyMessage: props.emptyMessage
      });
    }
  })
}));

const continuousApprovalMocks = vi.hoisted(() => ({
  notifyActionCompleted: vi.fn().mockResolvedValue(undefined),
  handleActionErrorAndCheckStolen: vi.fn().mockResolvedValue({
    handledAsStolen: false,
    errorMessage: "操作失败"
  })
}));

vi.mock("../../stores/continuous-approval.store", () => ({
  useContinuousApprovalStore: () => continuousApprovalMocks
}));

import ApprovalSelfReviewFields from "../../components/ApprovalSelfReviewFields.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgAmount from "../../components/JgAmount.vue";
import JgCopyText from "../../components/JgCopyText.vue";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgInlineApprovalPanel from "../../components/JgInlineApprovalPanel.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import JgSelfReviewConfirmDialog from "../../components/JgSelfReviewConfirmDialog.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import ExternalContractDetailPage from "./ExternalContractDetailPage.vue";

attachClientRender(
  ApprovalSelfReviewFields as unknown as Record<string, unknown>,
  new URL("../../components/ApprovalSelfReviewFields.vue", import.meta.url)
);
attachClientRender(
  BusinessFeedback as unknown as Record<string, unknown>,
  new URL("../../components/BusinessFeedback.vue", import.meta.url)
);
attachClientRender(
  JgResultState as unknown as Record<string, unknown>,
  new URL("../../components/JgResultState.vue", import.meta.url)
);
attachClientRender(
  JgActionButton as unknown as Record<string, unknown>,
  new URL("../../components/JgActionButton.vue", import.meta.url)
);
attachClientRender(
  JgAmount as unknown as Record<string, unknown>,
  new URL("../../components/JgAmount.vue", import.meta.url)
);
attachClientRender(
  JgCopyText as unknown as Record<string, unknown>,
  new URL("../../components/JgCopyText.vue", import.meta.url)
);
attachClientRender(
  JgStatusTag as unknown as Record<string, unknown>,
  new URL("../../components/JgStatusTag.vue", import.meta.url)
);
attachClientRender(
  JgDetailHeader as unknown as Record<string, unknown>,
  new URL("../../components/JgDetailHeader.vue", import.meta.url)
);
attachClientRender(
  JgInlineApprovalPanel as unknown as Record<string, unknown>,
  new URL("../../components/JgInlineApprovalPanel.vue", import.meta.url)
);
attachClientRender(
  JgMobileStickyActionBar as unknown as Record<string, unknown>,
  new URL("../../components/JgMobileStickyActionBar.vue", import.meta.url)
);
attachClientRender(
  JgSelfReviewConfirmDialog as unknown as Record<string, unknown>,
  new URL("../../components/JgSelfReviewConfirmDialog.vue", import.meta.url)
);

mocks.route = reactive(mocks.route);
attachClientRender(
  SensitiveActionDialog as unknown as Record<string, unknown>,
  new URL("../../components/SensitiveActionDialog.vue", import.meta.url)
);
attachClientRender(
  ExternalContractDetailPage as unknown as Record<string, unknown>,
  new URL("./ExternalContractDetailPage.vue", import.meta.url)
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
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
  },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
});

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function nodeText(root: TestNode): string {
  return allNodes(root)
    .map((n) => [n.text, n.props.title, n.props.header, n.props.message, n.props.label].filter(Boolean).join(" "))
    .join(" ");
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const cleanup: Array<() => void> = [];

function mountPage() {
  const root = createNode("root");
  const app = renderer.createApp({ render: () => h(ExternalContractDetailPage) });
  app.use(createStoreRegistry());
  app.provide(ssrContextKey, { modules: new Set<string>() });

  const stubNames: Array<[string, string]> = [
    ["TDialog", "t-dialog-stub"],
    ["TAlert", "t-alert-stub"],
    ["TButton", "t-button-stub"],
    ["TInput", "t-input-stub"],
    ["TTextarea", "t-textarea-stub"],
    ["TDatePicker", "t-date-picker-stub"],
    ["TCard", "t-card-stub"],
    ["TTag", "t-tag-stub"],
    ["TSpace", "t-space-stub"],
    ["TForm", "t-form-stub"],
    ["TFormItem", "t-form-item-stub"],
    ["TCheckbox", "t-checkbox-stub"],
    ["TUpload", "t-upload-stub"],
    ["TEmpty", "t-empty-stub"],
    ["TSteps", "t-steps-stub"],
    ["TStepItem", "t-step-item-stub"],
    ["TDescriptions", "t-descriptions-stub"],
    ["TDescriptionsItem", "t-descriptions-item-stub"],
    ["TRadioGroup", "t-radio-group-stub"],
    ["TRadioButton", "t-radio-button-stub"],
    ["TPopconfirm", "t-popconfirm-stub"],
    ["TTooltip", "t-tooltip-stub"],
    ["TSkeleton", "t-skeleton-stub"],
    ["TLoading", "t-loading-stub"]
  ];

  for (const [name, tag] of stubNames) {
    app.component(
      name,
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => {
            if (name === "TDialog" && attrs.visible === false) return null;
            return h(tag, attrs, [
              ...(slots.header?.() ?? []),
              ...(slots.default?.() ?? []),
              ...(slots.operation?.() ?? []),
              ...(slots.footer?.() ?? [])
            ]);
          };
        }
      })
    );
  }

  app.mount(root);
  cleanup.push(() => app.unmount());
  return root;
}

function makeDetail(overrides: Partial<ExternalContractApplicationDetail> = {}): ExternalContractApplicationDetail {
  return {
    id: "ext-parallel-1",
    applicationCode: "BW-2026-009",
    paperContractNumber: null,
    applicationType: "outside",
    project: { id: "p-1", name: "示范项目", code: "XM-01", isActive: true },
    contractTypeKey: "labor_subcontract",
    contractName: "主体劳务分包合同",
    affiliateAssignmentId: "aff-1",
    affiliateNameSnapshot: "华筑建工",
    affiliateCreditCodeSnapshot: null,
    counterpartyName: "启明劳务",
    counterpartyVersionId: null,
    counterpartyContactName: null,
    counterpartyContactPhone: null,
    counterpartyBankName: null,
    counterpartyBankAccountName: null,
    counterpartyBankAccountNo: null,
    companyEntityId: null,
    companyEntityNameSnapshot: null,
    companyEntityCreditCodeSnapshot: null,
    amountNature: "fixed",
    amountCents: "35000000",
    taxRateBps: 900,
    summary: "劳务分包",
    paymentTermsSummary: "按进度付款",
    advanceAllowed: false,
    advanceLimitCents: null,
    advanceTermsSummary: null,
    status: "in_approval",
    applicantUserId: "u-1",
    applicantName: "陈主管",
    applicantRoleKey: "contract_director",
    submittedAt: "2026-12-10T00:00:00Z",
    approvedAt: null,
    sealConfirmedByUserId: null,
    sealConfirmedByName: null,
    sealConfirmedAt: null,
    sealComment: null,
    signedAt: null,
    archiveUploadedByUserId: null,
    archiveUploadedByName: null,
    archiveUploadedAt: null,
    archiveConfirmedByUserId: null,
    archiveConfirmedByName: null,
    archiveConfirmedAt: null,
    archiveSelfConfirmed: false,
    archiveSelfConfirmReason: null,
    materializedAffiliateFactId: null,
    materializedAffiliateCompanyContractId: null,
    draftFiles: [],
    signedFiles: [],
    approvalInstance: {
      id: "ai-9",
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: [],
      actionLogs: [
        {
          id: "log-1",
          actorUserId: "u-1",
          actorName: "陈主管",
          approvedRoleKey: null,
          action: "submit",
          comment: null,
          createdAt: "2026-12-10T00:00:00Z"
        }
      ]
    },
    ownerContractRisk: {
      status: "exceeds_owner_contract",
      ownerContractAmountCents: "20000000",
      downstreamContractAmountCents: "35000000",
      excessAmountCents: "15000000",
      requiresExplicitConfirmation: true,
      message: "超出业主主合同金额"
    },
    reviewContext: {
      canReview: true,
      isLastApprovalNode: true,
      isSelfReview: true,
      isParallel: true,
      pendingDuties: [
        {
          nodeIndex: 1,
          name: "合同部主管审核",
          roleKeys: ["contract_director"],
          isSelfReview: true,
          requiresOwnerRiskConfirmation: false
        },
        {
          nodeIndex: 3,
          name: "董事长/总经理审批",
          roleKeys: ["chairman", "general_manager"],
          isSelfReview: false,
          requiresOwnerRiskConfirmation: true
        }
      ]
    },
    availableActions: ["review"],
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    ...overrides
  };
}

describe("ExternalContractDetailPage visual flowchart & parallel multi-duty review", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
    mocks.route.params.applicationId = "ext-parallel-1";
    mocks.route.query = {};
    mocks.getExternalContractApplicationDetail.mockReset();
    mocks.reviewExternalContractApplication.mockReset();
    mocks.withdrawExternalContractApplication.mockReset();
    mocks.toastWarning.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
    continuousApprovalMocks.notifyActionCompleted.mockReset();
    continuousApprovalMocks.notifyActionCompleted.mockResolvedValue(undefined);
    continuousApprovalMocks.handleActionErrorAndCheckStolen.mockReset();
    continuousApprovalMocks.handleActionErrorAndCheckStolen.mockResolvedValue({
      handledAsStolen: false,
      errorMessage: "操作失败"
    });
  });

  afterEach(() => {
    while (cleanup.length) cleanup.pop()?.();
  });

  it("mounts ApprovalProgressPanel and switches risk/self-review gates per selected parallel duty", async () => {
    const detail = makeDetail();
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);
    mocks.reviewExternalContractApplication.mockResolvedValue({
      id: detail.id,
      applicationCode: detail.applicationCode,
      status: "in_approval"
    });

    const root = mountPage();
    await flush();

    // 1. Visual approval flowchart mounted with expected unified 2-in-1 props
    const panel = allNodes(root).find((n) => n.tag === "approval-progress-panel-stub");
    expect(panel).toBeDefined();
    expect(panel?.props).toMatchObject({
      businessType: "external_contract_application",
      businessId: "ext-parallel-1",
      postApprovalBusinessType: "external_contract_post_approval",
      postApprovalPreset: "outside",
      refreshKey: "ext-parallel-1:in_approval:ai-9:1:::0"
    });

    // 2. Multi-duty radio group rendered inside JgInlineApprovalPanel and defaults to duty[0] (nodeIndex=1: selfReview=true, risk=false)
    expect(continuousApprovalMocks.notifyActionCompleted).not.toHaveBeenCalled();
    const radioGroup = allNodes(root).find((n) => n.tag === "t-radio-group-stub");
    expect(radioGroup).toBeDefined();
    expect(radioGroup?.props.modelValue).toBe(1);
    expect(allNodes(root).filter((n) => n.tag === "t-radio-button-stub")).toHaveLength(2);
    expect(nodeText(root)).toContain("本单涉及本人自审，点击下方按钮后将核验登录密码");
    expect(allNodes(root).some((n) => n.tag === "t-input-stub" && n.props.type === "password")).toBe(false);
    expect(allNodes(root).some((n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示"))).toBe(false);

    // 3. Approving non-executive duty[0] opens JgSelfReviewConfirmDialog (skipping popconfirm), does NOT require owner risk checkbox, and sends expectedNodeIndex=1
    const approvePopconfirm = () =>
      allNodes(root).find(
        (n) => n.tag === "t-popconfirm-stub" && n.props["data-popconfirm-action"] === "approve"
      )!;
    expect(approvePopconfirm()).toBeUndefined();
    const selfReviewApproveBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && n.props["data-action"] === "approve"
    )!;
    expect(nodeText(selfReviewApproveBtn)).toContain("自审并同意通过");
    (selfReviewApproveBtn.props.onClick as () => void)();
    await flush();

    const selfReviewDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
    )!;
    expect(selfReviewDialog).toBeDefined();
    expect(nodeText(selfReviewDialog)).toContain(
      "当前单据由您本人发起或与您关联，且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。"
    );
    const selfReviewTextarea = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-textarea-stub" && n.props.placeholder === "请填写独立的自审原因"
    )!;
    const selfReviewPassword = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-input-stub" && n.props.type === "password"
    )!;
    (selfReviewTextarea.props["onUpdate:modelValue"] as (val: string) => void)("合同部主管亲自核验");
    (selfReviewPassword.props["onUpdate:modelValue"] as (val: string) => void)("pass-123");
    await flush();
    const dialogConfirmBtn = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-button-stub" && n.props["data-testid"] === "self-review-dialog-confirm"
    )!;
    (dialogConfirmBtn.props.onClick as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).toHaveBeenCalledWith("ext-parallel-1", {
      decision: "approve",
      comment: undefined,
      ownerContractRiskConfirmed: undefined,
      selfReviewReason: "合同部主管亲自核验",
      confirmationPassword: "pass-123",
      expectedNodeIndex: 1
    });
    expect(continuousApprovalMocks.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(continuousApprovalMocks.notifyActionCompleted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "approve",
        businessType: "external_contract_application",
        businessId: "ext-parallel-1"
      }),
      expect.any(Object)
    );

    // 4. Switch to executive duty[1] (nodeIndex=3: selfReview=false, risk=true)
    mocks.reviewExternalContractApplication.mockClear();
    (radioGroup!.props["onUpdate:modelValue"] as (val: number) => void)(3);
    await flush();
    expect(nodeText(root)).not.toContain("本单涉及本人自审，点击下方按钮后将核验登录密码");
    const riskCheckbox = allNodes(root).find((n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示"));
    expect(riskCheckbox).toBeDefined();

    // Approving without checking risk confirmation is blocked locally
    (approvePopconfirm().props.onConfirm as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).not.toHaveBeenCalled();
    expect(mocks.toastWarning).toHaveBeenCalledWith("请先勾选确认业主主合同风险提示后再同意终审");

    // Check risk confirmation -> approves with expectedNodeIndex=3 & ownerContractRiskConfirmed=true
    (riskCheckbox!.props["onUpdate:modelValue"] as (val: boolean) => void)(true);
    await flush();
    (approvePopconfirm().props.onConfirm as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).toHaveBeenCalledWith("ext-parallel-1", {
      decision: "approve",
      comment: undefined,
      ownerContractRiskConfirmed: true,
      selfReviewReason: undefined,
      confirmationPassword: undefined,
      expectedNodeIndex: 3
    });
    expect(continuousApprovalMocks.notifyActionCompleted).toHaveBeenCalledTimes(2);
  });

  it("handles inline reject via JgInlineApprovalPanel popconfirm without any modal dialog", async () => {
    const detail = makeDetail({
      reviewContext: {
        canReview: true,
        isLastApprovalNode: false,
        isSelfReview: false,
        isParallel: true,
        pendingDuties: [
          {
            nodeIndex: 2,
            name: "财务主管审核",
            roleKeys: ["finance_director"],
            isSelfReview: false,
            requiresOwnerRiskConfirmation: false
          }
        ]
      }
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);
    mocks.reviewExternalContractApplication.mockResolvedValue({
      id: detail.id,
      applicationCode: detail.applicationCode,
      status: "rejected"
    });

    const root = mountPage();
    await flush();

    const commentBox = allNodes(root).find(
      (n) => n.tag === "t-textarea-stub" && n.props["data-testid"] === "jg-inline-approval-comment"
    )!;
    const rejectPopconfirm = allNodes(root).find(
      (n) => n.tag === "t-popconfirm-stub" && n.props["data-popconfirm-action"] === "reject"
    )!;

    // Empty comment blocks inline reject before API call
    (rejectPopconfirm.props.onConfirm as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).not.toHaveBeenCalled();
    expect(nodeText(root)).toContain("请填写驳回原因");

    // Filling comment and confirming popconfirm submits inline reject and increments continuousApprovalSignal
    (commentBox.props["onUpdate:modelValue"] as (val: string) => void)("合作方资质不符");
    await flush();
    (rejectPopconfirm.props.onConfirm as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).toHaveBeenCalledWith("ext-parallel-1", {
      decision: "reject",
      comment: "合作方资质不符",
      ownerContractRiskConfirmed: undefined,
      selfReviewReason: undefined,
      confirmationPassword: undefined,
      expectedNodeIndex: 2
    });
    expect(continuousApprovalMocks.notifyActionCompleted).toHaveBeenCalledTimes(1);
    expect(continuousApprovalMocks.notifyActionCompleted).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "reject",
        businessType: "external_contract_application",
        businessId: "ext-parallel-1"
      }),
      expect.any(Object)
    );
  });

  it("displays single pending duty name clearly and sends its nodeIndex as expectedNodeIndex", async () => {
    const detail = makeDetail({
      reviewContext: {
        canReview: true,
        isLastApprovalNode: false,
        isSelfReview: false,
        isParallel: true,
        pendingDuties: [
          {
            nodeIndex: 2,
            name: "财务主管审核",
            roleKeys: ["finance_director"],
            isSelfReview: false,
            requiresOwnerRiskConfirmation: false
          }
        ]
      }
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);
    mocks.reviewExternalContractApplication.mockResolvedValue({
      id: detail.id,
      applicationCode: detail.applicationCode,
      status: "in_approval"
    });

    const root = mountPage();
    await flush();

    expect(allNodes(root).some((n) => n.tag === "t-radio-group-stub")).toBe(false);
    expect(nodeText(root)).toContain("当前审批岗位");
    expect(nodeText(root)).toContain("财务主管审核");
    expect(allNodes(root).some((n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示"))).toBe(false);

    const approvePopconfirm = allNodes(root).find(
      (n) => n.tag === "t-popconfirm-stub" && n.props["data-popconfirm-action"] === "approve"
    )!;
    (approvePopconfirm.props.onConfirm as () => void)();
    await flush();
    expect(mocks.reviewExternalContractApplication).toHaveBeenCalledWith("ext-parallel-1", {
      decision: "approve",
      comment: undefined,
      ownerContractRiskConfirmed: undefined,
      selfReviewReason: undefined,
      confirmationPassword: undefined,
      expectedNodeIndex: 2
    });
  });

  it("falls back to legacy serial risk and self-review flags when pendingDuties is empty", async () => {
    const detail = makeDetail({
      reviewContext: {
        canReview: true,
        isLastApprovalNode: true,
        isSelfReview: true,
        isParallel: false,
        pendingDuties: []
      }
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);
    mocks.reviewExternalContractApplication.mockResolvedValue({
      id: detail.id,
      applicationCode: detail.applicationCode,
      status: "effective"
    });

    const root = mountPage();
    await flush();

    expect(allNodes(root).some((n) => n.tag === "t-radio-group-stub")).toBe(false);
    expect(allNodes(root).some((n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示"))).toBe(true);
    expect(nodeText(root)).toContain("本单涉及本人自审，点击下方按钮后将核验登录密码");

    const riskCheckbox = allNodes(root).find((n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示"))!;
    (riskCheckbox.props["onUpdate:modelValue"] as (val: boolean) => void)(true);
    await flush();
    const selfReviewApproveBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && n.props["data-action"] === "approve"
    )!;
    (selfReviewApproveBtn.props.onClick as () => void)();
    await flush();

    const selfReviewDialog = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
    )!;
    expect(selfReviewDialog).toBeDefined();
    expect(nodeText(selfReviewDialog)).toContain(
      "当前单据由您本人发起或与您关联，且已进入您的审批节点。按内控规定，请说明自审原因并输入当前登录密码。"
    );
    const selfReviewTextarea = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-textarea-stub" && n.props.placeholder === "请填写独立的自审原因"
    )!;
    const selfReviewPassword = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-input-stub" && n.props.type === "password"
    )!;
    (selfReviewTextarea.props["onUpdate:modelValue"] as (val: string) => void)("本人经办并复核");
    (selfReviewPassword.props["onUpdate:modelValue"] as (val: string) => void)("pass-456");
    await flush();
    const dialogConfirmBtn = allNodes(selfReviewDialog).find(
      (n) => n.tag === "t-button-stub" && n.props["data-testid"] === "self-review-dialog-confirm"
    )!;
    (dialogConfirmBtn.props.onClick as () => void)();
    await flush();

    expect(mocks.reviewExternalContractApplication).toHaveBeenCalledWith("ext-parallel-1", {
      decision: "approve",
      comment: undefined,
      ownerContractRiskConfirmed: true,
      selfReviewReason: "本人经办并复核",
      confirmationPassword: "pass-456",
      expectedNodeIndex: undefined
    });
  });

  it("formats signedAt UTC timestamps in Asia/Shanghai (UTC+8) instead of truncating UTC date", async () => {
    const detail = makeDetail({
      signedAt: "2026-12-13T16:30:00.000Z",
      availableActions: []
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);

    const root = mountPage();
    await flush();

    const text = nodeText(root);
    expect(text).toContain("2026-12-14");
    expect(text).not.toContain("2026-12-13");
  });

  it("renders draftFiles and signedFiles through JgInlineFileGallery with full metadata and audit reasons", async () => {
    const detail = makeDetail({
      draftFiles: [
        {
          id: "df-1",
          fileId: "file-doc-1",
          fileRole: "draft_document",
          displayOrder: 0,
          originalName: "20250927贵铝项目混凝土采购合同.doc",
          mimeType: "application/msword",
          sizeBytes: 171008,
          uploadedAt: "2026-12-10T00:00:00Z"
        },
        {
          id: "df-2",
          fileId: "file-xlsx-1",
          fileRole: "draft_document",
          displayOrder: 1,
          originalName: "1.合同单价表-惠丰-云南聪清.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 24576,
          uploadedAt: "2026-12-10T00:01:00Z"
        }
      ],
      signedFiles: [
        {
          id: "sf-1",
          fileId: "file-pdf-1",
          fileRole: "signed_archive",
          displayOrder: 0,
          originalName: "双方签章归档原件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512000,
          uploadedAt: "2026-12-11T00:00:00Z"
        }
      ],
      availableActions: []
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);

    const root = mountPage();
    await flush();

    const galleries = allNodes(root).filter((n) => n.tag === "jg-inline-file-gallery-stub");
    expect(galleries).toHaveLength(2);
    expect(galleries[0].props).toMatchObject({
      previewReason: "在线预览表外/对上合同待审草稿文档",
      downloadReason: "查阅表外/对上合同待审草稿文档",
      items: [
        {
          id: "df-1",
          fileId: "file-doc-1",
          fileName: "20250927贵铝项目混凝土采购合同.doc",
          mimeType: "application/msword",
          sizeBytes: 171008
        },
        {
          id: "df-2",
          fileId: "file-xlsx-1",
          fileName: "1.合同单价表-惠丰-云南聪清.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 24576
        }
      ]
    });
    expect(galleries[1].props).toMatchObject({
      previewReason: "在线预览表外/对上合同双方签章归档原件",
      downloadReason: "查阅表外/对上合同双方签章归档原件",
      items: [
        {
          id: "sf-1",
          fileId: "file-pdf-1",
          fileName: "双方签章归档原件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512000
        }
      ]
    });
  });

  it("keeps top detail-back-bar visible on error with JgResultState retry, avoids duplicate header back button, and disables edit button when busy", async () => {
    mocks.getExternalContractApplicationDetail
      .mockRejectedValueOnce(new Error("详情接口暂不可用"))
      .mockResolvedValueOnce(makeDetail({ availableActions: ["edit"] }));

    const root = mountPage();
    await flush();

    // Error state preserves top back bar and renders JgResultState retry
    expect(allNodes(root).some((n) => n.props.class === "detail-back-bar")).toBe(true);
    expect(nodeText(root)).toContain("← 返回合同工作台");
    expect(nodeText(root)).toContain("详情接口暂不可用");

    const retryBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("重新加载")
    );
    expect(retryBtn).toBeDefined();
    (retryBtn!.props.onClick as () => void)();
    await flush();

    // Loaded state shows exactly one back button (top bar only, not duplicated in #actions)
    const backButtons = allNodes(root).filter(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("返回合同工作台")
    );
    expect(backButtons).toHaveLength(1);
    const editBtn = allNodes(root).find(
      (n) => n.tag === "t-button-stub" && nodeText(n).includes("编辑草稿")
    );
    expect(editBtn).toBeDefined();
    expect(editBtn?.props.disabled).toBe(false);
  });

  it("blocks self-review modal BEFORE opening when ownerRiskConfirmed is unchecked, and resets password/modal when switching duties", async () => {
    const detail = makeDetail({
      reviewContext: {
        canReview: true,
        isLastApprovalNode: true,
        isSelfReview: true,
        isParallel: true,
        pendingDuties: [
          {
            nodeIndex: 1,
            name: "合同部主管审核",
            roleKeys: ["contract_director"],
            isSelfReview: true,
            requiresOwnerRiskConfirmation: false
          },
          {
            nodeIndex: 3,
            name: "董事长/总经理审批",
            roleKeys: ["chairman", "general_manager"],
            isSelfReview: true,
            requiresOwnerRiskConfirmation: true
          }
        ]
      }
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);

    const root = mountPage();
    await flush();

    // 1. Open self-review dialog on duty[0] and type a plaintext password
    const selfReviewApproveBtn = () =>
      allNodes(root).find((n) => n.tag === "t-button-stub" && n.props["data-action"] === "approve")!;
    (selfReviewApproveBtn().props.onClick as () => void)();
    await flush();
    const dialog1 = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
    )!;
    expect(dialog1).toBeDefined();
    const pwdInput1 = allNodes(dialog1).find(
      (n) => n.tag === "t-input-stub" && n.props.type === "password"
    )!;
    (pwdInput1.props["onUpdate:modelValue"] as (val: string) => void)("secret-duty-1");
    await flush();

    // 2. Switch to duty[1] (requiresOwnerRiskConfirmation=true + isSelfReview=true) -> dialog closes & password clears
    const radioGroup = allNodes(root).find((n) => n.tag === "t-radio-group-stub")!;
    (radioGroup.props["onUpdate:modelValue"] as (val: number) => void)(3);
    await flush();
    expect(
      allNodes(root).find(
        (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
      )
    ).toBeUndefined();

    // 3. Clicking approve on duty[1] WITHOUT checking ownerRiskConfirmed must NOT open the self-review dialog!
    (selfReviewApproveBtn().props.onClick as () => void)();
    await flush();
    expect(
      allNodes(root).find(
        (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
      )
    ).toBeUndefined();
    expect(mocks.toastWarning).toHaveBeenCalledWith("请先勾选确认业主主合同风险提示后再同意终审");

    // 4. After checking ownerRiskConfirmed, opening self-review dialog shows an empty password field (no residue from duty[0])
    const riskCheckbox = allNodes(root).find(
      (n) => n.tag === "t-checkbox-stub" && nodeText(n).includes("业主主合同风险提示")
    )!;
    (riskCheckbox.props["onUpdate:modelValue"] as (val: boolean) => void)(true);
    await flush();
    (selfReviewApproveBtn().props.onClick as () => void)();
    await flush();
    const dialog2 = allNodes(root).find(
      (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
    )!;
    expect(dialog2).toBeDefined();
    const pwdInput2 = allNodes(dialog2).find(
      (n) => n.tag === "t-input-stub" && n.props.type === "password"
    )!;
    expect(pwdInput2.props.modelValue).toBe("");
  });

  it("guards loadDetail against out-of-order responses across rapid applicationId switches", async () => {
    let resolveA!: (value: ExternalContractApplicationDetail) => void;
    const deferredA = new Promise<ExternalContractApplicationDetail>((resolve) => {
      resolveA = resolve;
    });
    const detailA = makeDetail({ id: "ext-a", contractName: "旧单据合同 A" });
    const detailB = makeDetail({ id: "ext-b", contractName: "新单据合同 B" });
    mocks.route.params.applicationId = "ext-a";
    mocks.getExternalContractApplicationDetail.mockImplementation((id: string) =>
      id === "ext-a" ? deferredA : Promise.resolve(detailB)
    );

    const root = mountPage();
    await flush();

    // Switch rapidly to ext-b before ext-a responds
    mocks.route.params.applicationId = "ext-b";
    await flush();
    expect(nodeText(root)).toContain("新单据合同 B");

    // Now stale ext-a response arrives -> must be ignored completely
    resolveA(detailA);
    await flush();
    expect(nodeText(root)).toContain("新单据合同 B");
    expect(nodeText(root)).not.toContain("旧单据合同 A");
  });

  it("mounts JgMobileStickyActionBar with hiddenByTarget + smooth scroll without focusing textarea, closes modal & reloads on stolen/withdraw, and deduplicates @loaded", async () => {
    const detail = makeDetail({
      availableActions: ["review", "withdraw"]
    });
    mocks.getExternalContractApplicationDetail.mockResolvedValue(detail);
    mocks.reviewExternalContractApplication.mockRejectedValueOnce(new Error("409 stolen"));
    continuousApprovalMocks.handleActionErrorAndCheckStolen.mockResolvedValueOnce({
      handledAsStolen: true,
      errorMessage: "该审批节点已被其他审批人处理"
    });
    mocks.withdrawExternalContractApplication.mockResolvedValueOnce({ ok: true });

    const scrollIntoView = vi.fn();
    const containerFocus = vi.fn();
    const textareaFocus = vi.fn();
    const prevDoc = globalThis.document;
    vi.stubGlobal("document", {
      getElementById: vi.fn((id: string) =>
        id === "external-contract-inline-approval-panel"
          ? {
              scrollIntoView,
              focus: containerFocus,
              querySelector: vi.fn(() => ({ focus: textareaFocus }))
            }
          : null
      ),
      querySelector: vi.fn(() => null)
    });

    try {
      const root = mountPage();
      await flush();

      // 1. Mobile sticky bar rendered and clicking it scrolls to start without focusing textarea
      const stickyBar = allNodes(root).find((n) => n.props.class === "jg-mobile-sticky-bar jg-no-print");
      expect(stickyBar).toBeDefined();
      const stickyPrimaryBtn = allNodes(stickyBar!).find(
        (n) => n.tag === "t-button-stub" && nodeText(n).includes("去审批通过")
      )!;
      expect(stickyPrimaryBtn).toBeDefined();
      (stickyPrimaryBtn.props.onClick as (event: MouseEvent) => void)({} as MouseEvent);
      await flush();
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
      expect(containerFocus).toHaveBeenCalledWith({ preventScroll: true });
      expect(textareaFocus).not.toHaveBeenCalled();

      // 2. Stolen 409 during self-review closes modal, clears password, and reloads detail
      const selfReviewApproveBtn = allNodes(root).find(
        (n) => n.tag === "t-button-stub" && n.props["data-action"] === "approve"
      )!;
      (selfReviewApproveBtn.props.onClick as () => void)();
      await flush();
      const selfReviewDialog = allNodes(root).find(
        (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
      )!;
      const reasonBox = allNodes(selfReviewDialog).find(
        (n) => n.tag === "t-textarea-stub" && n.props.placeholder === "请填写独立的自审原因"
      )!;
      const pwdBox = allNodes(selfReviewDialog).find(
        (n) => n.tag === "t-input-stub" && n.props.type === "password"
      )!;
      (reasonBox.props["onUpdate:modelValue"] as (v: string) => void)("本人复核");
      (pwdBox.props["onUpdate:modelValue"] as (v: string) => void)("pass-999");
      await flush();
      mocks.getExternalContractApplicationDetail.mockClear();
      const confirmBtn = allNodes(selfReviewDialog).find(
        (n) => n.tag === "t-button-stub" && n.props["data-testid"] === "self-review-dialog-confirm"
      )!;
      (confirmBtn.props.onClick as () => void)();
      await flush();
      expect(
        allNodes(root).find(
          (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "jg-self-review-confirm-dialog"
        )
      ).toBeUndefined();
      expect(mocks.getExternalContractApplicationDetail).toHaveBeenCalledTimes(1);

      // 3. Withdraw clears review comment & reloads detail
      const commentBox = allNodes(root).find(
        (n) => n.tag === "t-textarea-stub" && n.props["data-testid"] === "jg-inline-approval-comment"
      )!;
      (commentBox.props["onUpdate:modelValue"] as (v: string) => void)("未提交的草稿意见");
      await flush();
      const withdrawBtn = allNodes(root).find(
        (n) => n.tag === "t-button-stub" && n.props["data-testid"] === "ext-detail-withdraw-btn"
      )!;
      (withdrawBtn.props.onClick as () => void)();
      await flush();
      const withdrawDialog = allNodes(root).find(
        (n) => n.tag === "t-dialog-stub" && n.props["data-testid"] === "ext-detail-withdraw-dialog"
      )!;
      mocks.getExternalContractApplicationDetail.mockClear();
      (withdrawDialog.props.onConfirm as () => void)();
      await flush();
      expect(mocks.withdrawExternalContractApplication).toHaveBeenCalledTimes(1);
      expect(mocks.getExternalContractApplicationDetail).toHaveBeenCalledTimes(1);
      expect(commentBox.props.modelValue).toBe("");

      // 4. ApprovalProgressPanel @loaded terminal status deduplicates anti-zombie reload
      mocks.getExternalContractApplicationDetail.mockClear();
      const progressStub = allNodes(root).find((n) => n.tag === "approval-progress-panel-stub")!;
      const terminalFlow = {
        id: "ai-9",
        businessId: "ext-parallel-1",
        status: "withdrawn",
        currentNodeIndex: 0,
        updatedAt: "2026-12-10T01:00:00Z",
        canHandle: false,
        history: []
      };
      (progressStub.props.onEmitLoaded as (flow: unknown) => void)(terminalFlow);
      (progressStub.props.onEmitLoaded as (flow: unknown) => void)(terminalFlow);
      await flush();
      expect(mocks.getExternalContractApplicationDetail).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal("document", prevDoc);
    }
  });
});
