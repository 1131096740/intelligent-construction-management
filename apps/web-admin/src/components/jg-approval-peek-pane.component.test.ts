/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import {
  createRenderer,
  defineComponent,
  h,
  nextTick,
  ssrContextKey
} from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { WorkItemReadModel } from "../api/core-flow-read.api";
import type { ApprovalPeekRow } from "../lib/document-summary-display";
import {
  workItemToApprovalCenterRow,
  type ApprovalCenterRow,
  type ApprovalCenterTabKey
} from "../pages/approval-center/approval-center-view";
import JgAmount from "./JgAmount.vue";
import JgApprovalPeekPane from "./JgApprovalPeekPane.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgCopyText from "./JgCopyText.vue";
import JgNavIcon from "./JgNavIcon.vue";
import JgPartyPair from "./JgPartyPair.vue";
import JgPendingHandlerCell from "./JgPendingHandlerCell.vue";
import JgStatusTag from "./JgStatusTag.vue";

function attachClientRender(
  component: Record<string, unknown>,
  sfcUrl: URL,
  importMap: Record<string, unknown> = {}
) {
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
    if (name in importMap) return importMap[name];
    throw new Error(`Unexpected template import: ${name}`);
  }, exports);
  component.render = exports.render;
  delete component.ssrRender;
}

attachClientRender(
  JgNavIcon as unknown as Record<string, unknown>,
  new URL("./JgNavIcon.vue", import.meta.url)
);
attachClientRender(
  JgCopyText as unknown as Record<string, unknown>,
  new URL("./JgCopyText.vue", import.meta.url),
  { "./JgNavIcon.vue": JgNavIcon }
);
attachClientRender(
  JgAmount as unknown as Record<string, unknown>,
  new URL("./JgAmount.vue", import.meta.url),
  { "./JgCopyText.vue": JgCopyText }
);
attachClientRender(
  JgStatusTag as unknown as Record<string, unknown>,
  new URL("./JgStatusTag.vue", import.meta.url)
);
attachClientRender(
  JgBusinessRecordLink as unknown as Record<string, unknown>,
  new URL("./JgBusinessRecordLink.vue", import.meta.url)
);
attachClientRender(
  JgPartyPair as unknown as Record<string, unknown>,
  new URL("./JgPartyPair.vue", import.meta.url)
);
attachClientRender(
  JgPendingHandlerCell as unknown as Record<string, unknown>,
  new URL("./JgPendingHandlerCell.vue", import.meta.url)
);
attachClientRender(
  JgApprovalPeekPane as unknown as Record<string, unknown>,
  new URL("./JgApprovalPeekPane.vue", import.meta.url),
  {
    "./JgAmount.vue": JgAmount,
    "./JgBusinessRecordLink.vue": JgBusinessRecordLink,
    "./JgCopyText.vue": JgCopyText,
    "./JgPartyPair.vue": JgPartyPair,
    "./JgPendingHandlerCell.vue": JgPendingHandlerCell,
    "./JgStatusTag.vue": JgStatusTag
  }
);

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
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx !== -1) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (!child) return;
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
    target.children = [];
  },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function collectText(node: TestNode): string {
  if (node.tag === "comment") return "";
  if (node.tag === "text") return node.text;
  const blockTags = new Set(["root", "aside", "header", "footer", "div", "dl", "dt", "dd", "h3", "p"]);
  const joiner = blockTags.has(node.tag) ? " " : "";
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(joiner);
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

function makeRow(overrides: Partial<WorkItemReadModel> = {}): ApprovalCenterRow {
  return workItemToApprovalCenterRow({
    id: "approval:inst-1",
    type: "approval",
    title: "付款审批：钢材采购合同",
    summary: "支付 11 月钢筋进度款（滇中新区示范段二期）",
    projectName: "滇中新区示范段二期工程总承包项目",
    businessCode: "FK-2026-0091",
    businessType: "payment_request",
    businessId: "pay-91",
    amountText: "¥128,500.00",
    currentNode: "多人审批",
    currentHandlerNames: ["杨济旭", "杨颖", "马利江"],
    currentHandlerMode: "all",
    currentHandlerSubtitle: "多人审批（已批 1/4）",
    stayedText: "已停留 4 天",
    submittedAt: "2026-12-10T08:30:00.000Z",
    nextAction: "请补充发票扫描件后重新提交",
    targetPath: "/付款管理/pay-91",
    tone: "warning",
    applicantName: "王报销",
    handlerName: "李经办",
    payerName: "云南建工集团有限公司",
    payeeName: "云南昆钢建材供应链股份有限公司",
    businessStatus: "in_progress",
    overdue: true,
    canHandle: true,
    actionGroup: "approval",
    parallelCompletion: { completed: 1, total: 4 },
    latestInAppReminder: {
      id: "rem-1",
      actorName: "王总",
      remindedAt: "2026-12-14T02:00:00.000Z",
      note: "请今日内完成核对"
    },
    ...overrides
  });
}

function mountPeekPane(props: {
  row: ApprovalCenterRow;
  activeView: ApprovalCenterTabKey;
  currentUserName?: string | null;
  canWithdraw?: boolean;
  resolveTarget?: (row: ApprovalPeekRow) => string;
  onClose?: () => void;
  onOpenProgress?: (row: ApprovalPeekRow) => void;
  onWithdraw?: (row: ApprovalPeekRow) => void;
}) {
  const container = makeNode("root");
  const app = testRenderer.createApp({
    render: () =>
      h(JgApprovalPeekPane, {
        row: props.row,
        activeView: props.activeView,
        currentUserName: props.currentUserName,
        canWithdraw: props.canWithdraw,
        resolveTarget: props.resolveTarget,
        onClose: props.onClose,
        "onOpen-progress": props.onOpenProgress,
        onWithdraw: props.onWithdraw
      })
  });
  app.provide(ssrContextKey, { modules: new Set() });
  app.component(
    "TButton",
    defineComponent({
      name: "TButton",
      inheritAttrs: false,
      setup(_p, { attrs, slots }) {
        return () => h("TButton", attrs, slots.default?.());
      }
    })
  );
  app.component(
    "TTooltip",
    defineComponent({
      name: "TTooltip",
      inheritAttrs: false,
      setup(_p, { attrs, slots }) {
        return () => h("TTooltip", attrs, slots.default?.());
      }
    })
  );
  app.component(
    "TLink",
    defineComponent({
      name: "TLink",
      inheritAttrs: false,
      setup(_p, { attrs, slots }) {
        return () => h("TLink", attrs, slots.default?.());
      }
    })
  );
  app.component(
    "TTag",
    defineComponent({
      name: "TTag",
      inheritAttrs: false,
      setup(_p, { attrs, slots }) {
        return () => h("TTag", attrs, slots.default?.());
      }
    })
  );
  app.mount(container);
  return container;
}

describe("JgApprovalPeekPane", () => {
  it("renders complete business facts, formatted amount, overdue, reminder, self highlight, and zero t-drawer", async () => {
    const sfcSource = readFileSync(
      fileURLToPath(new URL("./JgApprovalPeekPane.vue", import.meta.url)),
      "utf8"
    );
    expect(sfcSource).not.toContain("<t-drawer");
    expect(sfcSource).not.toContain("theme=\"warning\"");
    expect(sfcSource).toContain("↑↓ 切换 · O 打开原单 · Esc 收起");
    expect(sfcSource).toMatch(
      /\.jg-approval-peek-pane\s*\{[^}]*border:\s*var\(--jg-border-width-base\)\s+solid\s+var\(--jg-color-border-surface\);[^}]*border-radius:\s*var\(--jg-radius-panel\);[^}]*box-shadow:\s*var\(--jg-shadow-hero\);/s
    );
    expect(sfcSource).toMatch(
      /\.jg-approval-peek-pane__parties\s*\{[^}]*background:\s*var\(--jg-color-bg-inset\);[^}]*border:\s*var\(--jg-border-width-base\)\s+solid\s+transparent;/s
    );

    const row = makeRow({ actionGroup: "review" });
    const container = mountPeekPane({
      row,
      activeView: "pendingApproval",
      currentUserName: "杨济旭",
      canWithdraw: true
    });
    await nextTick();

    const text = collectText(container);
    expect(text).toContain("付款审批");
    expect(text).toContain("待复核确认");
    expect(text).toContain("支付 11 月钢筋进度款（滇中新区示范段二期）");
    expect(text).toContain("¥128,500.00");
    expect(text).toContain("审批中");
    expect(text).toContain("已逾期 · 已停留 4 天");
    expect(text).toContain("已批 1/4");
    expect(text).toContain("李经办");
    expect(text).toContain("申请人");
    expect(text).toContain("王报销");
    expect(findNodes(container, (node) => node.props["data-testid"] === "peek-fact-applicant")).toHaveLength(1);
    expect(text).toContain("付款方");
    expect(text).toContain("云南建工集团有限公司");
    expect(text).toContain("收款方");
    expect(text).toContain("云南昆钢建材供应链股份有限公司");
    expect(text).not.toContain("收款人 / 相对方");
    // Bilateral party pair renders in detail layout directly below amount hero
    const partyPair = findNodes(container, (node) => node.props["data-testid"] === "jg-party-pair")[0];
    expect(partyPair?.props["data-layout"]).toBe("detail");
    expect(text).toContain("滇中新区示范段二期工程总承包项目");
    expect(text).toContain("FK-2026-0091");
    expect(text).toContain("2026-12-10 16:30");
    expect(text).toContain("已停留 4 天");
    expect(text).toContain("站内催办提醒");
    expect(text).toContain("王总于 2026-12-14 10:00 催办：请今日内完成核对");
    expect(text).toContain("↑↓ 切换 · O 打开原单 · Esc 收起");

    // Current user highlighted as 你
    const selfNodes = findNodes(container, (node) => node.props["data-is-self"] === "true");
    expect(selfNodes).toHaveLength(1);
    expect(collectText(selfNodes[0]!)).toBe("你");

    // Status tag uses dot variant
    const dotStatus = findNodes(container, (node) => node.props["data-variant"] === "dot");
    expect(dotStatus).toHaveLength(1);

    // Parallel completion is not duplicated in hero status row when handler subtitle already contains it
    const heroParallel = findNodes(container, (node) =>
      String(node.props.class ?? "").includes("jg-approval-peek-pane__parallel")
    );
    expect(heroParallel).toHaveLength(0);

    // Primary link uses button-primary appearance with resolved href
    const primaryLink = findNodes(
      container,
      (node) => node.tag === "a" && String(node.props.class ?? "").includes("jg-business-link--button-primary")
    )[0];
    expect(primaryLink).toBeTruthy();
    expect(primaryLink?.props.href).toBe("/付款管理/pay-91");

    // Withdraw button uses neutral outline default theme (never warning)
    const withdrawBtn = findNodes(
      container,
      (node) => node.tag === "TButton" && collectText(node).trim() === "撤回审批"
    )[0];
    expect(withdrawBtn).toBeTruthy();
    expect(withdrawBtn?.props.variant).toBe("outline");
    expect(withdrawBtn?.props.theme).toBe("default");
  });

  it("shows danger rejection notice when rejected with nextAction and hides reminder outside pendingApproval", async () => {
    const row = makeRow({
      businessStatus: "returned_to_applicant",
      overdue: false,
      nextAction: "修改付款金额后重新发起"
    });
    const container = mountPeekPane({
      row,
      activeView: "startedByMe",
      canWithdraw: false
    });
    await nextTick();

    const text = collectText(container);
    expect(text).toContain("单据已被退回");
    expect(text).toContain("下一步：修改付款金额后重新发起");
    expect(text).not.toContain("站内催办提醒");
    expect(
      findNodes(container, (node) => node.tag === "TButton" && collectText(node).trim() === "撤回审批")
    ).toHaveLength(0);
  });

  it("emits close, open-progress, withdraw events and honors custom resolveTarget", async () => {
    const onClose = vi.fn();
    const onOpenProgress = vi.fn();
    const onWithdraw = vi.fn();
    const row = makeRow();
    const container = mountPeekPane({
      row,
      activeView: "startedByMe",
      canWithdraw: true,
      resolveTarget: (item) => `${item.targetPath}?from=peek`,
      onClose,
      onOpenProgress,
      onWithdraw
    });
    await nextTick();

    const primaryLink = findNodes(container, (node) => node.tag === "a")[0];
    expect(primaryLink?.props.href).toBe("/付款管理/pay-91?from=peek");

    const closeBtn = findNodes(
      container,
      (node) => node.tag === "TButton" && collectText(node).trim() === "收起"
    )[0];
    const progressBtn = findNodes(
      container,
      (node) => node.tag === "TButton" && collectText(node).trim() === "查看进度"
    )[0];
    const withdrawBtn = findNodes(
      container,
      (node) => node.tag === "TButton" && collectText(node).trim() === "撤回审批"
    )[0];

    (closeBtn?.props.onClick as (() => void) | undefined)?.();
    (progressBtn?.props.onClick as (() => void) | undefined)?.();
    (withdrawBtn?.props.onClick as (() => void) | undefined)?.();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenProgress).toHaveBeenCalledWith(row);
    expect(onWithdraw).toHaveBeenCalledWith(row);
  });

  it("renders summaryTags with risk highlighting, deduplicates same handler/purchaser, and separates distinct purchaser/reimbursement applicant", async () => {
    const distinctPurchaserRow = makeRow({
      businessType: "spot_procurement_payment",
      businessTypeLabel: "零采付款审批",
      projectName: "",
      handlerName: "赵六",
      applicantName: "王五",
      purchaserName: "王五",
      summaryTags: ["专票 13%", "含无票明细", "公司日常"]
    });
    const c1 = mountPeekPane({ row: distinctPurchaserRow, activeView: "pendingApproval" });
    await nextTick();
    const t1 = collectText(c1);
    expect(t1).toContain("专票 13%");
    expect(t1).toContain("含无票明细");
    expect(t1).toContain("公司日常");
    expect(t1).toContain("业务归属");
    expect(findNodes(c1, (node) => node.props["data-testid"] === "peek-fact-purchaser")).toHaveLength(1);
    expect(findNodes(c1, (node) => node.props["data-testid"] === "peek-fact-applicant")).toHaveLength(0);
    expect(
      findNodes(c1, (node) => String(node.props.class ?? "").includes("jg-approval-peek-pane__tag--risk"))
    ).toHaveLength(1);

    const samePurchaserRow = makeRow({
      businessType: "spot_procurement_version",
      handlerName: "王五",
      applicantName: "王五",
      purchaserName: "王五",
      summaryTags: ["专票 13%"]
    });
    const c2 = mountPeekPane({ row: samePurchaserRow, activeView: "pendingApproval" });
    await nextTick();
    const t2 = collectText(c2);
    expect(t2).toContain("王五（采购）");
    expect(findNodes(c2, (node) => node.props["data-testid"] === "peek-fact-purchaser")).toHaveLength(0);

    const proxyExpenseRow = makeRow({
      businessType: "expense_claim",
      businessTypeLabel: "员工报销",
      projectName: "",
      handlerName: "李四",
      applicantName: "张三",
      purchaserName: null,
      summaryTags: ["有发票（3张）", "公司日常"]
    });
    const c3 = mountPeekPane({ row: proxyExpenseRow, activeView: "pendingApproval" });
    await nextTick();
    const t3 = collectText(c3);
    expect(t3).toContain("李四");
    expect(t3).toContain("报销人");
    expect(t3).toContain("张三");
    expect(t3).toContain("公司日常");
    expect(findNodes(c3, (node) => node.props["data-testid"] === "peek-fact-applicant")).toHaveLength(1);
  });

  it("renders read-only upcoming turn banner and 催办 / 查看进度 action without approve/reject buttons when peeking upcomingApproval or myQueueStage=upcoming_me", async () => {
    const onOpenProgress = vi.fn();
    const upcomingRow = makeRow({
      id: "upcoming:inst-88",
      canHandle: false,
      canRemind: true,
      currentNode: "财务主管审批",
      currentHandlerNames: ["财务主管张"],
      currentHandlerMode: "single",
      currentNodeIndex: 1,
      totalNodeCount: 4,
      myUpcomingNodeIndex: 3,
      myUpcomingNodeName: "董事长/总经理审批",
      nodesAheadCount: 2,
      overdue: false,
      latestInAppReminder: null
    });

    const container = mountPeekPane({
      row: upcomingRow,
      activeView: "upcomingApproval",
      onOpenProgress
    });
    await nextTick();

    const banner = findNodes(container, (node) => node.props["data-testid"] === "peek-upcoming-banner");
    expect(banner).toHaveLength(1);
    const bannerText = collectText(banner[0]!);
    expect(bannerText).toContain("当前在第 2/4 棒（等待 财务主管张），前方还差 2 棒轮到你审批；暂不可审批，可查看原单或点击催办");

    const upcomingFact = findNodes(container, (node) => node.props["data-testid"] === "peek-fact-upcoming-node");
    expect(upcomingFact).toHaveLength(1);
    expect(collectText(upcomingFact[0]!)).toContain("董事长/总经理审批");

    const actionButtons = findNodes(container, (node) => node.tag === "TButton");
    const actionLabels = actionButtons.map((btn) => collectText(btn).trim());
    expect(actionLabels).toContain("催办 / 查看进度");
    expect(actionLabels).not.toContain("同意");
    expect(actionLabels).not.toContain("审批通过");
    expect(actionLabels).not.toContain("驳回");

    const remindProgressBtn = actionButtons.find((btn) => collectText(btn).trim() === "催办 / 查看进度");
    (remindProgressBtn?.props.onClick as (() => void) | undefined)?.();
    expect(onOpenProgress).toHaveBeenCalledWith(upcomingRow);

    // Also renders when activeView is allActive and row.myQueueStage === "upcoming_me"
    const allActiveContainer = mountPeekPane({
      row: upcomingRow,
      activeView: "allActive"
    });
    await nextTick();
    expect(
      findNodes(allActiveContainer, (node) => node.props["data-testid"] === "peek-upcoming-banner")
    ).toHaveLength(1);
  });

  it("renders 查看进度 (without 催办) when upcomingApproval row is in cooldown (canRemind=false) and stays free of approve/reject/return buttons", async () => {
    const onOpenProgress = vi.fn();
    const cooldownUpcomingRow = makeRow({
      id: "upcoming:inst-89",
      canHandle: false,
      canRemind: false,
      currentNode: "财务主管审批",
      currentHandlerNames: ["财务主管张"],
      currentHandlerMode: "single",
      currentNodeIndex: 1,
      totalNodeCount: 4,
      myUpcomingNodeIndex: 3,
      myUpcomingNodeName: "董事长/总经理审批",
      nodesAheadCount: 2,
      overdue: false,
      latestInAppReminder: null
    });

    const container = mountPeekPane({
      row: cooldownUpcomingRow,
      activeView: "upcomingApproval",
      onOpenProgress
    });
    await nextTick();

    const banner = findNodes(container, (node) => node.props["data-testid"] === "peek-upcoming-banner");
    expect(banner).toHaveLength(1);
    const bannerText = collectText(banner[0]!);
    expect(bannerText).toContain("暂不可审批，可查看原单或查看进度");
    expect(bannerText).not.toContain("点击催办");

    const actionButtons = findNodes(container, (node) => node.tag === "TButton");
    const actionLabels = actionButtons.map((btn) => collectText(btn).trim());
    expect(actionLabels).toContain("查看进度");
    expect(actionLabels).not.toContain("催办 / 查看进度");
    expect(actionLabels).not.toContain("同意");
    expect(actionLabels).not.toContain("审批通过");
    expect(actionLabels).not.toContain("驳回");
    expect(actionLabels).not.toContain("退回");

    const progressBtn = actionButtons.find((btn) => collectText(btn).trim() === "查看进度");
    (progressBtn?.props.onClick as (() => void) | undefined)?.();
    expect(onOpenProgress).toHaveBeenCalledWith(cooldownUpcomingRow);

    // Also renders 查看进度 when activeView is allActive and myQueueStage === "upcoming_me" with canRemind=false
    const allActiveCooldown = mountPeekPane({
      row: cooldownUpcomingRow,
      activeView: "allActive"
    });
    await nextTick();
    const allActiveLabels = findNodes(allActiveCooldown, (node) => node.tag === "TButton").map((btn) =>
      collectText(btn).trim()
    );
    expect(allActiveLabels).toContain("查看进度");
    expect(allActiveLabels).not.toContain("催办 / 查看进度");
  });
});
