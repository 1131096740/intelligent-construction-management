import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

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
  remove: (child) => { if (child?.parent) child.parent.children = child.parent.children.filter((item) => item !== child); },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; },
  parentNode: (target) => target.parent,
  nextSibling: (target) => {
    if (!target.parent) return null;
    const idx = target.parent.children.indexOf(target);
    return idx >= 0 && idx + 1 < target.parent.children.length ? target.parent.children[idx + 1] : null;
  },
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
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
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function compileDownloadComponent(capabilityMock: (...args: unknown[]) => Promise<{ available: boolean; incomplete?: boolean }>): Vue.Component {
  const source = readSrc("components/approval/ApprovalDocumentDownload.vue");
  const { descriptor } = parse(source, { filename: "ApprovalDocumentDownload.vue" });
  const script = compileScript(descriptor, { id: "ApprovalDocumentDownload.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../../lib/feedback-toast") return { toastError: vi.fn() };
    if (name === "../JgNavIcon.vue") return { default: defineComponent({ render: () => null }) };
    if (name === "../files/JgPdfPreviewDialog.vue") {
      return {
        default: defineComponent({
          name: "JgPdfPreviewDialog",
          props: ["visible", "title"],
          setup(props) {
            return () => props.visible ? h("div", { "data-dialog-title": props.title }) : null;
          }
        })
      };
    }
    if (name === "../../api/approval-forms.api") return { approvalDocumentCapability: capabilityMock };
    if (name === "../../api/core-flow-read.api") return { downloadApprovalForm: vi.fn() };
    if (name === "../../api/error-message") return { formatUnknownApiError: (_c: unknown, f: string) => f };
    if (name === "../../lib/new-tab-navigation") return { openBlobInNewTab: vi.fn() };
    if (name === "../../lib/pdf-print") return { printPdfBlob: vi.fn() };
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

describe("全站审批单 PDF「两处都有」按钮标准与 ApprovalDocumentDownload 回归", () => {
  it("ApprovalDocumentDownload 按审批中/审批完成切换统一文案并向父组件同步可用状态", async () => {
    const capability = vi.fn<(...args: unknown[]) => Promise<{ available: boolean; incomplete?: boolean }>>();
    const Comp = compileDownloadComponent(capability);
    const ButtonStub = defineComponent({
      name: "TButton",
      props: ["loading", "theme", "variant"],
      emits: ["click"],
      setup(_props, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, [slots.icon?.(), slots.default?.()]);
      }
    });

    const emitted: Array<{ available: boolean; incomplete: boolean }> = [];
    capability.mockResolvedValueOnce({ available: true, incomplete: true });
    const rootPending = makeNode("root");
    const appPending = testRenderer.createApp(Comp, {
      businessType: "payment_request",
      businessId: "pay-1",
      onAvailabilityChange: (state: { available: boolean; incomplete: boolean }) => emitted.push(state)
    });
    appPending.component("TButton", ButtonStub);
    appPending.mount(rootPending);
    await flush();

    const pendingText = collectText(rootPending);
    expect(pendingText).toContain("预览当前审批单（审批中）");
    expect(pendingText).toContain("下载当前审批单 PDF（审批中）");
    expect(emitted.at(-1)).toEqual({ available: true, incomplete: true });
    appPending.unmount();

    const emittedDone: Array<{ available: boolean; incomplete: boolean }> = [];
    capability.mockResolvedValueOnce({ available: true, incomplete: false });
    const rootDone = makeNode("root");
    const appDone = testRenderer.createApp(Comp, {
      businessType: "settlement",
      businessId: "set-1",
      onAvailabilityChange: (state: { available: boolean; incomplete: boolean }) => emittedDone.push(state)
    });
    appDone.component("TButton", ButtonStub);
    appDone.mount(rootDone);
    await flush();

    const doneText = collectText(rootDone);
    expect(doneText).toContain("预览审批单");
    expect(doneText).toContain("下载审批单 PDF");
    expect(doneText).not.toContain("（审批中）");
    expect(emittedDone.at(-1)).toEqual({ available: true, incomplete: false });
    appDone.unmount();

    const emittedOff: Array<{ available: boolean; incomplete: boolean }> = [];
    capability.mockRejectedValueOnce(new Error("403"));
    const rootOff = makeNode("root");
    const appOff = testRenderer.createApp(Comp, {
      businessType: "settlement",
      businessId: "set-2",
      onAvailabilityChange: (state: { available: boolean; incomplete: boolean }) => emittedOff.push(state)
    });
    appOff.component("TButton", ButtonStub);
    appOff.mount(rootOff);
    await flush();

    expect(findNodes(rootOff, (node) => node.tag === "button")).toHaveLength(0);
    expect(emittedOff.at(-1)).toEqual({ available: false, incomplete: false });
    appOff.unmount();
  });

  it("ApprovalProgressPanel 对所有审批流（含审批中与已审批）均在卡片右上角渲染 ApprovalDocumentDownload", () => {
    const panel = readSrc("components/ApprovalProgressPanel.vue");
    const match = panel.match(/<div class="approval-progress__flow-actions">([\s\S]*?)<\/div>/);
    expect(match).not.toBeNull();
    expect(match![1]).toContain("<ApprovalDocumentDownload");
    expect(match![1]).toContain('v-if="flow.businessType && flow.businessId"');
    expect(match![1]).not.toMatch(/flow\.status\s*===\s*["']approved["']/);
  });

  it.each([
    ["pages/settlements/SettlementDetailPage.vue", 'business-type="settlement"', "<ApprovalProgressPanel"],
    ["pages/payments/PaymentDetailPage.vue", 'business-type="payment_request"', "<ApprovalProgressPanel"],
    ["pages/contracts/ContractDetailPage.vue", 'business-type="contract_version"', "<ApprovalProgressPanel"],
    ["pages/contracts/ExternalContractDetailPage.vue", 'business-type="external_contract_application"', "<ApprovalProgressPanel"],
    ["pages/payment-plans/PaymentPlanDetailPage.vue", ':business-type="PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE"', "<ApprovalProgressPanel"],
    ["pages/expense-claims/ExpenseClaimDetailPage.vue", 'business-type="expense_claim"', "<ApprovalProgressPanel"],
    ["pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue", 'business-type="temporary_contract_advance"', "<ApprovalProgressPanel"],
    ["pages/loan-ledger/OutboundLoanDetailPage.vue", 'business-type="outbound_loan"', "<OutboundLoanApprovalPanel"],
    ["pages/loan-ledger/OutboundLoanWriteOffDetailPage.vue", 'business-type="outbound_loan_write_off"', "<OutboundLoanApprovalPanel"],
    ["pages/projects/ProjectExpenseApprovalDetailPage.vue", 'business-type="project_expense_request"', "<ApprovalProgressPanel"]
  ])("%s 顶部头栏与底部审批进度面板两处均挂载审批单 PDF 预览/下载", (pagePath, businessTypeAttr, bottomPanelTag) => {
    const source = readSrc(pagePath);
    const downloadTagMatches = source.match(/<ApprovalDocumentDownload[\s\S]*?\/>/g) ?? [];
    expect(downloadTagMatches.some((tag) => tag.includes(businessTypeAttr))).toBe(true);
    expect(source).toContain(bottomPanelTag);
  });

  it("表外合同详情不再把审批单下载锁死在 approved 状态，付款详情审批态顶部也保留预览/下载入口", () => {
    const external = readSrc("pages/contracts/ExternalContractDetailPage.vue");
    expect(external).not.toContain("v-if=\"detail.approvalInstance?.status === 'approved'\"");
    expect(external).toContain("@availability-change=\"headerApprovalDocAvailable = $event.available\"");

    const payment = readSrc("pages/payments/PaymentDetailPage.vue");
    const headerBlock = payment.match(/<JgDetailHeader[\s\S]*?<\/JgDetailHeader>/);
    expect(headerBlock).not.toBeNull();
    expect(headerBlock![0]).toContain("<ApprovalDocumentDownload");
    expect(headerBlock![0]).not.toContain("v-if=\"paymentDetail && !paymentReviewEnabled\"");
  });
});
