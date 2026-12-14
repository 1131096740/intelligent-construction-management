import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as dateDisplay from "../lib/date-display";
import type { ApprovalProgress } from "../api/approval-progress.api";
import {
  emptyHomeWorkItemFilters,
  filterAndSortHomeWorkItemRows,
  toHomeWorkItemRows,
  toWorkItemQueues
} from "../pages/home/home.config";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

type TestNode = { tag: string; text: string; props: Record<string, unknown>; children: TestNode[]; parent: TestNode | null };
const makeNode = (tag: string, text = ""): TestNode => ({ tag, text, props: {}, children: [], parent: null });
const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => { child.parent = parent; parent.children.push(child); },
  remove: (child) => { if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child); },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
});

function compileBanner(fetchRelatedApprovals: (...args: unknown[]) => Promise<{ items: ApprovalProgress[]; nextCursor: string | null }>): Vue.Component {
  const source = readSrc("components/ApprovalRejectionBanner.vue");
  const { descriptor } = parse(source, { filename: "ApprovalRejectionBanner.vue" });
  const script = compileScript(descriptor, { id: "ApprovalRejectionBanner.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../api/approval-progress.api") return { fetchRelatedApprovals };
    if (name === "../lib/date-display") return dateDisplay;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function collectText(node: TestNode): string {
  return [node.text, String(node.props.title ?? ""), ...node.children.map(collectText)].filter(Boolean).join(" ");
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("全站审批驳回统一展示与申请人提醒", () => {
  it("ApprovalRejectionBanner 仅在最新一轮被驳回时展示驳回人、环节和驳回意见；新一轮重提后自动隐藏", async () => {
    const olderRejected: ApprovalProgress = {
      id: "round-1",
      businessType: "contract_version",
      businessId: "ver-1",
      title: "合同审批",
      businessCode: "HT-001",
      projectName: "测试项目",
      applicant: { id: "u1", name: "经办人" },
      status: "returned_to_applicant",
      createdAt: "2026-12-08T06:00:00.000Z",
      currentNodeIndex: 2,
      currentNodeName: "流程已结束",
      rejection: {
        nodeName: "财务主管",
        actor: { id: "u-fin", name: "桂丽" },
        action: "return_to_applicant",
        comment: "发票和报销金额不匹配，重新填，",
        actedAt: "2026-12-08T07:56:21.000Z",
        canResubmit: true
      },
      nodes: [],
      pendingRecipients: [],
      reminderToken: "tok",
      canRemind: false,
      reminderUnavailableReason: "流程已结束",
      nextRemindAt: null,
      viewerOnly: false,
      canHandle: false,
      history: [],
      reminders: []
    };

    const fetchMock = vi.fn().mockResolvedValue({ items: [olderRejected], nextCursor: null });
    const Banner = compileBanner(fetchMock);
    const root = makeNode("root");
    const app = testRenderer.createApp(defineComponent({
      render: () => h(Banner, { businessType: "contract_version", businessId: "ver-1", active: true })
    }));
    app.mount(root);
    await flush();
    const text = collectText(root);
    expect(text).toContain("本申请已被驳回（退回申请人修改）");
    expect(text).toContain("财务主管");
    expect(text).toContain("桂丽");
    expect(text).toContain("发票和报销金额不匹配，重新填，");
    app.unmount();

    const newerActive: ApprovalProgress = {
      ...olderRejected,
      id: "round-2",
      status: "in_progress",
      createdAt: "2026-12-08T08:10:00.000Z",
      rejection: null
    };
    const fetchResubmitted = vi.fn().mockResolvedValue({ items: [olderRejected, newerActive], nextCursor: null });
    const Banner2 = compileBanner(fetchResubmitted);
    const root2 = makeNode("root");
    const app2 = testRenderer.createApp(defineComponent({
      render: () => h(Banner2, { businessType: "contract_version", businessId: "ver-1", active: true })
    }));
    app2.mount(root2);
    await flush();
    expect(collectText(root2)).not.toContain("本申请已被驳回");
    app2.unmount();
  });

  it("首页工作项将已驳回待修改单据标为红色已驳回状态并置顶排序", () => {
    const queues = toWorkItemQueues({
      generatedAt: "2026-12-08T08:30:00.000Z",
      visibleProjectCount: 1,
      queues: {
        pending: [
          {
            id: "normal-approval",
            type: "approval",
            title: "常规审批",
            projectName: "测试项目",
            businessCode: "BX-001",
            businessType: "expense_claim",
            amountText: "100 元",
            currentNode: "财务主管",
            stayedText: "2 小时",
            nextAction: "办理审批",
            targetPath: "/费用与报销/1",
            tone: "primary"
          },
          {
            id: "rejected-approval:round-1",
            type: "draft",
            actionGroup: "supplement",
            title: "【已驳回】费用报销：办公用品",
            projectName: "测试项目",
            businessCode: "BX-002",
            businessType: "expense_claim",
            amountText: "308 元",
            currentNode: "财务主管·桂丽已驳回：发票和报销金额不匹配",
            stayedText: "已驳回 10 分钟",
            nextAction: "查看驳回意见并修改重提",
            targetPath: "/费用与报销/2",
            tone: "danger"
          }
        ],
        blocked: [],
        started: [],
        drafts: []
      },
      queueMeta: {
        pending: { total: 2, returned: 2, truncated: false },
        blocked: { total: 0, returned: 0, truncated: false },
        started: { total: 0, returned: 0, truncated: false },
        drafts: { total: 0, returned: 0, truncated: false }
      },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [] }
    });
    const rows = filterAndSortHomeWorkItemRows(toHomeWorkItemRows(queues), emptyHomeWorkItemFilters());
    expect(rows[0]).toMatchObject({
      businessCode: "BX-002",
      statusLabel: "已驳回",
      statusTone: "danger"
    });
  });

  it("全站 8 个主要业务详情页均接入 ApprovalRejectionBanner，且审批进度图与费用审批按钮统一驳回口径", () => {
    const detailPages = [
      "pages/expense-claims/ExpenseClaimDetailPage.vue",
      "pages/contracts/ContractDetailPage.vue",
      "pages/payments/PaymentDetailPage.vue",
      "pages/settlements/SettlementDetailPage.vue",
      "pages/spot-procurement/SpotProcurementDetailPage.vue",
      "pages/spot-procurement/SpotProcurementPaymentDetailPage.vue",
      "pages/projects/ProjectExpenseApprovalDetailPage.vue",
      "pages/general-procurement/GeneralProcurementDetailPage.vue"
    ];
    for (const page of detailPages) {
      expect(readSrc(page)).toContain("<ApprovalRejectionBanner");
    }
    const panel = readSrc("components/ApprovalProgressPanel.vue");
    expect(panel).toContain("已驳回（退回申请人修改）");
    expect(panel).toContain("驳回意见：{{ node.rejection.comment }}");
    expect(panel).toContain("未分配审批人");

    const expenseDetail = readSrc("pages/expense-claims/ExpenseClaimDetailPage.vue");
    expect(expenseDetail).toContain("驳回（退回修改）");
    expect(expenseDetail).toContain("驳回意见");
  });
});
