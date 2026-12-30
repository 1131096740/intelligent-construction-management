/* eslint-disable vue/one-component-per-file */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as dateDisplay from "../lib/date-display";
import type { ApprovalProgress } from "../api/approval-progress.api";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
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

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) hits.push(...findNodes(child, predicate));
  return hits;
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function compileApprovalProgressPanel(api: {
  fetchRelatedApprovals: ReturnType<typeof vi.fn>;
  fetchApprovalProgress: ReturnType<typeof vi.fn>;
  remindApprovalBySms: ReturnType<typeof vi.fn>;
}): Vue.Component {
  const source = fs.readFileSync(path.join(srcRoot, "components/ApprovalProgressPanel.vue"), "utf8");
  const { descriptor } = parse(source, { filename: "ApprovalProgressPanel.vue" });
  const script = compileScript(descriptor, { id: "ApprovalProgressPanel.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;

  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "@jiangkong/shared-domain") return sharedDomain;
    if (name === "../api/approval-progress.api") {
      return {
        ApprovalProgressApiError: class extends Error {
          status = 404;
        },
        fetchApprovalProgress: api.fetchApprovalProgress,
        fetchRelatedApprovals: api.fetchRelatedApprovals,
        remindApprovalBySms: api.remindApprovalBySms
      };
    }
    if (name === "../auth/auth.store") return { useAuthStore: () => ({ user: { id: "u-init" } }) };
    if (name === "../lib/date-display") return dateDisplay;
    if (name === "./DutySmsStatusPanel.vue") return { default: defineComponent({ render: () => null }) };
    if (name === "./approval/ApprovalDocumentDownload.vue") {
      return {
        default: defineComponent({
          name: "ApprovalDocumentDownload",
          props: ["businessType", "businessId", "approvalInstanceId", "refreshKey"],
          setup(props) {
            return () =>
              h("approval-doc-download", {
                businessType: props.businessType,
                businessId: props.businessId,
                approvalInstanceId: props.approvalInstanceId,
                refreshKey: props.refreshKey
              });
          }
        })
      };
    }
    if (name === "./JgActionButton.vue") {
      return {
        default: defineComponent({
          name: "JgActionButton",
          props: ["disabled", "disabledReason", "loading", "theme", "variant"],
          setup(props, { slots }) {
            return () =>
              h(
                "jg-action-button",
                { disabled: props.disabled, disabledReason: props.disabledReason },
                slots.default?.()
              );
          }
        })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);

  return exports.default;
}

function makeBaseFlow(overrides: Partial<ApprovalProgress> = {}): ApprovalProgress {
  return {
    id: "inst-primary",
    businessType: "contract_version",
    businessId: "ver-1",
    title: "商混供应合同",
    businessCode: "HT-DEMO-001",
    projectName: "演示项目",
    applicant: { id: "u-init", name: "项目经理" },
    status: "in_progress",
    createdAt: "2026-12-28T01:00:00Z",
    currentNodeIndex: 0,
    currentNodeName: "合同部主管审批",
    totalNodeCount: 2,
    nodes: [
      {
        name: "合同部主管审批",
        mode: "单签",
        status: "处理中",
        participants: [{ id: "u-cd", name: "陈全航" }],
        pending: [{ id: "u-cd", name: "陈全航" }],
        legacyRoster: false
      },
      {
        name: "董事长/总经理审批",
        mode: "或签",
        status: "未开始",
        participants: [{ id: "u-gm", name: "总经理" }],
        pending: [],
        legacyRoster: false
      }
    ],
    pendingRecipients: [{ id: "u-cd", name: "陈全航" }],
    remindableRecipients: [{ id: "u-cd", name: "陈全航" }],
    reminderToken: "a".repeat(64),
    canRemind: true,
    reminderUnavailableReason: null,
    nextRemindAt: null,
    history: [
      {
        id: "h-1",
        action: "submit",
        actor: { id: "u-init", name: "项目经理" },
        comment: "",
        createdAt: "2026-12-28T01:00:00Z"
      }
    ],
    reminders: [],
    viewerOnly: false,
    canHandle: false,
    ...overrides
  };
}

function mountPanel(
  Panel: Vue.Component,
  props: Record<string, unknown>,
  onLoaded?: (flow: ApprovalProgress | null) => void
) {
  const root = makeNode("root");
  const Stub = (name: string) =>
    defineComponent({
      name,
      props: ["confirmBtn", "value", "options", "disabled", "loading", "theme", "variant", "placement", "message"],
      emits: ["confirm", "change", "click"],
      setup(p, { slots, emit }) {
        return () =>
          h(
            name,
            {
              ...p,
              onConfirm: () => emit("confirm"),
              onChange: (val: unknown) => emit("change", val),
              onClick: () => emit("click")
            },
            [name === "TAlert" && p.message ? String(p.message) : null, slots.content?.(), slots.default?.()]
          );
      }
    });

  const app = testRenderer.createApp(Panel, { ...props, onLoaded });
  for (const name of ["TButton", "TAlert", "TPopconfirm", "TCheckboxGroup", "TTag", "TTextarea"]) {
    app.component(name, Stub(name));
  }
  app.mount(root);
  return { root, app };
}

describe("ApprovalProgressPanel unified 2-in-1 contract signing flowchart", () => {
  it("renders a single submission node + internal nodes + 3 preview post-approval nodes during internal approval (outside skips our seal)", async () => {
    const primaryFlow = makeBaseFlow({
      businessType: "external_contract_application",
      businessId: "ext-1"
    });
    const fetchRelatedApprovals = vi.fn().mockImplementation(async ({ businessType }: { businessType: string }) => {
      if (businessType === "external_contract_application") {
        return { items: [primaryFlow], nextCursor: null };
      }
      return { items: [], nextCursor: null };
    });
    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals,
      fetchApprovalProgress: vi.fn(),
      remindApprovalBySms: vi.fn()
    });
    const onLoaded = vi.fn();
    const { root, app } = mountPanel(
      Panel,
      {
        businessType: "external_contract_application",
        businessId: "ext-1",
        postApprovalBusinessType: "external_contract_post_approval",
        postApprovalPreset: "outside"
      },
      onLoaded
    );
    await flush();

    // Emits primaryFlow unchanged
    expect(onLoaded).toHaveBeenCalledWith(primaryFlow);
    // Only ONE 提交申请 node
    const submissionNodes = findNodes(root, (n) => n.tag === "li" && n.props.class === "approval-progress__submission-node");
    expect(submissionNodes).toHaveLength(1);
    // 2 internal + 3 post-approval preview nodes in the same serial <ol>
    const postNodes = findNodes(root, (n) => n.tag === "li" && n.props["data-stage"] === "post_approval");
    expect(postNodes).toHaveLength(3);
    expect(postNodes.every((n) => n.props["data-status"] === "未开始")).toBe(true);
    const fullText = collectText(root);
    expect(fullText).toContain("施工企业盖章（免我方用章）");
    expect(fullText).toContain("免我方用章");
    expect(fullText).toContain("上传双方签章原件");
    expect(fullText).toContain("合同部主管归档确认");
    app.unmount();
  });

  it("fuses live postFlow nodes, routes reminder to postFlow, merges records & reminders, and shows post-approval summary", async () => {
    const primaryFlow = makeBaseFlow({
      status: "approved",
      currentNodeIndex: 1,
      currentNodeName: "已通过",
      nodes: [
        {
          name: "合同部主管审批",
          mode: "单签",
          status: "已通过",
          participants: [{ id: "u-cd", name: "陈全航" }],
          pending: [],
          signatures: [{ id: "u-cd", name: "陈全航", role: "contract_director", signedAt: "2026-12-28T02:00:00Z" }],
          legacyRoster: false
        },
        {
          name: "董事长/总经理审批",
          mode: "或签",
          status: "已通过",
          participants: [{ id: "u-gm", name: "总经理" }],
          pending: [],
          signatures: [{ id: "u-gm", name: "总经理", role: "general_manager", signedAt: "2026-12-28T03:00:00Z" }],
          legacyRoster: false
        }
      ],
      pendingRecipients: [],
      remindableRecipients: [],
      canRemind: false,
      history: [
        { id: "h-1", action: "submit", actor: { id: "u-init", name: "项目经理" }, comment: "", createdAt: "2026-12-28T01:00:00Z" },
        { id: "h-2", action: "approve", actor: { id: "u-gm", name: "总经理" }, comment: "同意", createdAt: "2026-12-28T03:00:00Z" }
      ],
      reminders: [
        {
          id: "rem-internal-1",
          createdAt: "2026-12-28T02:30:00Z",
          actor: { id: "u-init", name: "项目经理" },
          recipients: [{ id: "u-gm", name: "总经理" }],
          channel: "sms",
          pending: false,
          results: []
        }
      ]
    });

    const postFlow = makeBaseFlow({
      id: "independent:contract_post_approval:ver-1",
      businessType: "contract_post_approval",
      businessId: "ver-1",
      status: "in_progress",
      currentNodeIndex: 1,
      currentNodeName: "上传双方签章原件",
      totalNodeCount: 3,
      nodes: [
        {
          name: "综合部确认盖章",
          mode: "单签",
          status: "已通过",
          participants: [{ id: "u-yy", name: "杨颖" }],
          pending: [],
          signatures: [{ id: "u-yy", name: "杨颖", role: "comprehensive_director", signedAt: "2026-12-28T04:00:00Z" }],
          legacyRoster: false
        },
        {
          name: "上传双方签章原件",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-staff", name: "张工" }],
          pending: [{ id: "u-staff", name: "张工" }],
          legacyRoster: false
        },
        {
          name: "合同部主管归档确认",
          mode: "单签",
          status: "未开始",
          participants: [{ id: "u-cd", name: "陈全航" }],
          pending: [],
          legacyRoster: false
        }
      ],
      pendingRecipients: [{ id: "u-staff", name: "张工" }],
      remindableRecipients: [{ id: "u-staff", name: "张工" }],
      reminderToken: "b".repeat(64),
      canRemind: true,
      history: [
        { id: "h-3", action: "确认已盖章", actor: { id: "u-yy", name: "杨颖" }, comment: "", createdAt: "2026-12-28T04:00:00Z" }
      ],
      reminders: [
        {
          id: "rem-post-1",
          createdAt: "2026-12-28T05:00:00Z",
          actor: { id: "u-cd", name: "陈全航" },
          recipients: [{ id: "u-staff", name: "张工" }],
          channel: "sms",
          pending: false,
          results: []
        }
      ]
    });

    const fetchRelatedApprovals = vi.fn().mockImplementation(async ({ businessType }: { businessType: string }) => {
      if (businessType === "contract_version") return { items: [primaryFlow], nextCursor: null };
      if (businessType === "contract_post_approval") return { items: [postFlow], nextCursor: null };
      return { items: [], nextCursor: null };
    });
    const fetchApprovalProgress = vi.fn().mockResolvedValue(postFlow);
    const remindApprovalBySms = vi.fn().mockResolvedValue(postFlow);

    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals,
      fetchApprovalProgress,
      remindApprovalBySms
    });
    const { root, app } = mountPanel(Panel, {
      businessType: "contract_version",
      businessId: "ver-1",
      postApprovalBusinessType: "contract_post_approval",
      postApprovalPreset: "inside"
    });
    await flush();

    // ApprovalDocumentDownload still targets primary contract_version
    const docDl = findNodes(root, (n) => n.tag === "approval-doc-download");
    expect(docDl).toHaveLength(1);
    expect(docDl[0].props.businessType).toBe("contract_version");

    // Status summary shows live post-approval step
    const text = collectText(root);
    expect(text).toContain("当前：上传双方签章原件 · 等待张工");
    expect(text).toContain("审批与流转记录");

    // Merged records contain both internal and post-approval events
    const recordItems = findNodes(root, (n) => n.tag === "li" && String(n.props.class ?? "").includes("approval-progress__record-item"));
    expect(recordItems).toHaveLength(3);

    // Trigger remind -> routes to postFlow.id (independent:contract_post_approval:ver-1)
    const popconfirm = findNodes(root, (n) => n.tag === "TPopconfirm")[0];
    expect(popconfirm.props.disabled).toBe(false);
    (popconfirm.props.onConfirm as () => void)();
    await flush();
    expect(fetchApprovalProgress).toHaveBeenCalledWith("independent:contract_post_approval:ver-1", "participant");
    expect(remindApprovalBySms).toHaveBeenCalledWith(
      "independent:contract_post_approval:ver-1",
      expect.any(String),
      postFlow.reminderToken,
      ["u-staff"],
      undefined
    );
    app.unmount();
  });

  it("renders parallel legacy flow + post-approval 3-step tail with single submission node and disables remind when effective", async () => {
    const primaryFlow = makeBaseFlow({
      status: "approved",
      parallelCompletion: { completed: 2, total: 2 },
      canRemind: false,
      pendingRecipients: [],
      remindableRecipients: []
    });
    const postFlow = makeBaseFlow({
      id: "independent:contract_post_approval:ver-1",
      businessType: "contract_post_approval",
      status: "approved",
      currentNodeName: "已归档生效",
      nodes: [
        { name: "综合部确认盖章", mode: "单签", status: "已通过", participants: [], pending: [], signatures: [{ id: "u1", name: "杨颖", role: "comprehensive_director", signedAt: "2026-12-28T04:00:00Z" }], legacyRoster: false },
        { name: "上传双方签章原件", mode: "单签", status: "已通过", participants: [], pending: [], signatures: [{ id: "u2", name: "张工", role: "contract_staff", signedAt: "2026-12-28T05:00:00Z" }], legacyRoster: false },
        { name: "合同部主管归档确认", mode: "单签", status: "已通过", participants: [], pending: [], signatures: [{ id: "u3", name: "陈全航", role: "contract_director", signedAt: "2026-12-28T06:00:00Z" }], legacyRoster: false }
      ],
      canRemind: false,
      pendingRecipients: [],
      remindableRecipients: []
    });

    const fetchRelatedApprovals = vi.fn().mockImplementation(async ({ businessType }: { businessType: string }) => {
      if (businessType === "contract_version") return { items: [primaryFlow], nextCursor: null };
      if (businessType === "contract_post_approval") return { items: [postFlow], nextCursor: null };
      return { items: [], nextCursor: null };
    });

    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals,
      fetchApprovalProgress: vi.fn(),
      remindApprovalBySms: vi.fn()
    });
    const { root, app } = mountPanel(Panel, {
      businessType: "contract_version",
      businessId: "ver-1",
      postApprovalBusinessType: "contract_post_approval",
      postApprovalPreset: "inside"
    });
    await flush();

    // Only one parallel-start submission endpoint, plus bottom post-tail with 3 nodes
    const parallelStarts = findNodes(root, (n) => String(n.props.class ?? "").includes("approval-progress__parallel-start"));
    expect(parallelStarts).toHaveLength(1);
    const tailLists = findNodes(root, (n) => String(n.props.class ?? "").includes("approval-progress__post-tail"));
    expect(tailLists).toHaveLength(1);
    const tailNodes = findNodes(tailLists[0], (n) => n.tag === "li");
    expect(tailNodes).toHaveLength(3);
    expect(collectText(root)).toContain("流程已完成（合同已归档生效）");

    const remindBtn = findNodes(root, (n) => n.tag === "jg-action-button")[0];
    expect(remindBtn.props.disabled).toBe(true);
    expect(remindBtn.props.disabledReason).toBe("流程已结束");
    app.unmount();
  });

  it("marks post-approval preview nodes as 未执行 when internal approval is rejected", async () => {
    const primaryFlow = makeBaseFlow({
      status: "rejected",
      canRemind: false,
      pendingRecipients: [],
      remindableRecipients: []
    });
    const fetchRelatedApprovals = vi.fn().mockImplementation(async ({ businessType }: { businessType: string }) => {
      if (businessType === "contract_version") return { items: [primaryFlow], nextCursor: null };
      return { items: [], nextCursor: null };
    });
    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals,
      fetchApprovalProgress: vi.fn(),
      remindApprovalBySms: vi.fn()
    });
    const { root, app } = mountPanel(Panel, {
      businessType: "contract_version",
      businessId: "ver-1",
      postApprovalBusinessType: "contract_post_approval",
      postApprovalPreset: "inside"
    });
    await flush();

    const postNodes = findNodes(root, (n) => n.tag === "li" && n.props["data-stage"] === "post_approval");
    expect(postNodes).toHaveLength(3);
    expect(postNodes.every((n) => n.props["data-status"] === "未执行")).toBe(true);
    app.unmount();
  });

  it("passes documentBusinessId override for V1 contract_seal, scopes project_fund_plan instanceId, and bumps refreshKey on reload", async () => {
    const sealFlow = makeBaseFlow({
      id: "independent:contract_seal:ver-v1",
      businessType: "contract_seal",
      businessId: "ver-v1",
      status: "pending",
      currentNodeIndex: 0
    });
    const planFlow = makeBaseFlow({
      id: "inst-plan-99",
      businessType: sharedDomain.PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
      businessId: "plan-99",
      status: "pending",
      currentNodeIndex: 0
    });
    let activeFlow = sealFlow;
    const fetchRelatedApprovals = vi.fn().mockImplementation(async () => ({
      items: [activeFlow],
      nextCursor: null
    }));
    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals,
      fetchApprovalProgress: vi.fn(),
      remindApprovalBySms: vi.fn()
    });

    // 1. V1 contract_seal: documentBusinessId overrides flow.businessId (sealTask.id instead of contractVersionId)
    const first = mountPanel(Panel, {
      businessType: "contract_seal",
      businessId: "ver-v1",
      documentBusinessId: "seal-task-42",
      refreshKey: "seal:ver-v1:seal-task-42"
    });
    await flush();
    const docNode1 = findNodes(first.root, (n) => n.tag === "approval-doc-download")[0];
    expect(docNode1).toBeDefined();
    expect(docNode1.props.businessType).toBe("contract_seal");
    expect(docNode1.props.businessId).toBe("seal-task-42");
    expect(docNode1.props.approvalInstanceId).toBeUndefined();
    const initialRefreshKey = String(docNode1.props.refreshKey);
    expect(initialRefreshKey).toContain("seal:ver-v1:seal-task-42");

    // Clicking "刷新进度" reloads and increments documentRefreshNonce inside refreshKey even when status is unchanged
    const refreshBtn = findNodes(
      first.root,
      (n) => n.tag === "TButton" && collectText(n).includes("刷新进度")
    )[0];
    expect(refreshBtn).toBeDefined();
    (refreshBtn.props.onClick as () => void)();
    await flush();
    const docNodeAfterRefresh = findNodes(first.root, (n) => n.tag === "approval-doc-download")[0];
    expect(String(docNodeAfterRefresh.props.refreshKey)).not.toBe(initialRefreshKey);
    first.app.unmount();

    // 2. project_fund_plan (PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE) passes approvalInstanceId = flow.id
    activeFlow = planFlow;
    const second = mountPanel(Panel, {
      businessType: sharedDomain.PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
      businessId: "plan-99"
    });
    await flush();
    const docNode2 = findNodes(second.root, (n) => n.tag === "approval-doc-download")[0];
    expect(docNode2).toBeDefined();
    expect(docNode2.props.businessType).toBe("project_fund_plan");
    expect(docNode2.props.businessId).toBe("plan-99");
    expect(docNode2.props.approvalInstanceId).toBe("inst-plan-99");
    second.app.unmount();
  });

  it("renders 已跳过 nodes calmly without 待配置/暂无有效人员 and formats node_skipped/已跳过 records as 已跳过 with default theme", async () => {
    const skippedFlow = makeBaseFlow({
      currentNodeIndex: 2,
      currentNodeName: "合同部主管审批",
      totalNodeCount: 3,
      nodes: [
        {
          name: "项目经理",
          mode: "单签",
          status: "已通过",
          participants: [{ id: "u-pm", name: "张经理" }],
          pending: [],
          signatures: [{ id: "u-pm", name: "张经理", role: "project_manager", signedAt: "2026-12-30T01:30:00Z" }],
          legacyRoster: false
        },
        {
          name: "项目技术总工",
          mode: "单签",
          status: "已跳过",
          participants: [],
          pending: [],
          legacyRoster: false
        },
        {
          name: "合同部主管",
          mode: "单签",
          status: "处理中",
          participants: [{ id: "u-cd", name: "陈全航" }],
          pending: [{ id: "u-cd", name: "陈全航" }],
          legacyRoster: false
        }
      ],
      history: [
        { id: "h-1", action: "submit", actor: { id: "u-init", name: "合同员" }, comment: "", createdAt: "2026-12-30T01:00:00Z" },
        { id: "h-2", action: "approve", actor: { id: "u-pm", name: "张经理" }, comment: "同意", createdAt: "2026-12-30T01:30:00Z" },
        {
          id: "h-3",
          action: "node_skipped",
          actor: { id: "u-pm", name: "张经理" },
          comment: "该项目暂未配置启用中的项目技术总工，已自动跳过本环节",
          createdAt: "2026-12-30T01:30:01Z"
        },
        {
          id: "h-4",
          action: "已跳过",
          actor: { id: "u-pm", name: "张经理" },
          comment: "历史中文跳过动作兼容",
          createdAt: "2026-12-30T01:30:02Z"
        }
      ]
    });
    const Panel = compileApprovalProgressPanel({
      fetchRelatedApprovals: vi.fn().mockResolvedValue({ items: [skippedFlow], nextCursor: null }),
      fetchApprovalProgress: vi.fn(),
      remindApprovalBySms: vi.fn()
    });
    const { root, app } = mountPanel(Panel, {
      businessType: "contract_version",
      businessId: "ver-skip-1"
    });
    await flush();

    const skippedLi = findNodes(root, (n) => n.tag === "li" && n.props["data-status"] === "已跳过");
    expect(skippedLi).toHaveLength(1);
    const skippedText = collectText(skippedLi[0]);
    expect(skippedText).toContain("项目技术总工");
    expect(skippedText).toContain("已跳过");
    expect(skippedText).toContain("未配置，已自动跳过");
    expect(skippedText).not.toContain("暂无有效人员");
    expect(skippedText).not.toContain("待配置");

    const recordTags = findNodes(root, (n) => n.tag === "TTag" && String(n.props.class ?? "").includes("approval-progress__record-action"));
    const skippedTags = recordTags.filter((tag) => collectText(tag).includes("已跳过"));
    expect(skippedTags).toHaveLength(2);
    for (const tag of skippedTags) {
      expect(tag.props.theme).toBe("default");
    }
    expect(collectText(root)).not.toContain("自动通过");
    app.unmount();
  });
});
