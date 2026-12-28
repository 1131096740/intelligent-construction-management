import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import type { WorkItemReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";
import {
  APPROVAL_CENTER_COLUMNS,
  allActiveStageLabel,
  approvalActionGroupFilterOptions,
  approvalActionGroupTag,
  approvalAllActiveStageFilterOptions,
  approvalBusinessTypeLabel,
  approvalCenterRowFilterOptions,
  approvalCenterTabCount,
  approvalCenterTabs,
  approvalItemSummary,
  approvalProgressToApprovalCenterRow,
  approvalResultLabel,
  approvalStatusLabel,
  approvalStatusTheme,
  countApprovalActionGroups,
  defaultApprovalCenterSort,
  emptyApprovalCenterFilters,
  enrichStartedByMeRowsWithWithdraw,
  filterAndSortApprovalCenterRows,
  filterApprovalItems,
  formatCentsToYuanText,
  hasUnresolvedStartedByMeWithdrawRows,
  isRejectedWorkItem,
  isSummaryRiskTag,
  normalizeApprovalAmount,
  normalizeApprovalCenterTabKey,
  overdueBadgeText,
  paginateApprovalItems,
  parallelCompletionText,
  readApprovalCenterQuery,
  resolveApprovalCurrentNode,
  resolveApprovalPartyLabels,
  resolveApprovalPeopleSummary,
  resolveApprovalProgressDrawerTarget,
  resolveWorkItemProgressBusinessType,
  resolveApprovalScopeDisplayText,
  resolveApprovalWorkItemTargetPath,
  resolveHandlerAndProxy,
  resolveNextApprovalCenterTabSort,
  resolveVisibleSummaryTags,
  shouldShowParallelCompletionText,
  upcomingQueueBadgeText,
  upcomingTurnSubtitle,
  workItemToApprovalCenterRow
} from "./approval-center-view";

function item(overrides: Partial<WorkItemReadModel> = {}): WorkItemReadModel {
  return {
    id: "approval:instance-1",
    type: "approval",
    title: "付款审批：钢材采购合同",
    summary: "支付 11 月钢筋进度款",
    projectName: "一号项目",
    businessCode: "FK-001",
    businessType: "payment_request",
    businessId: "pay-1",
    amountText: "¥1,200.00",
    currentNode: "财务主管",
    stayedText: "已停留 2 小时",
    submittedAt: "2026-12-10T08:30:00.000Z",
    nextAction: "处理当前审批",
    targetPath: "/付款管理/FK-001",
    tone: "warning",
    applicantName: "张三",
    handlerName: "张三",
    payeeName: "昆钢贸易有限公司",
    businessStatus: "in_progress",
    overdue: false,
    canHandle: true,
    actionGroup: "approval",
    parallelCompletion: { completed: 2, total: 5 },
    ...overrides
  };
}

function progressItem(overrides: Partial<ApprovalProgress> = {}): ApprovalProgress {
  return {
    id: "inst-100",
    businessType: "payment_request",
    businessId: "pay-100",
    title: "付款审批",
    businessTypeLabel: "付款审批",
    summary: "二号项目混凝土商砼款（第 3 期）",
    businessCode: "FK-2026-100",
    projectName: "二号项目（滇中新区示范段二期工程总承包项目）",
    payeeName: "云南建投混凝土有限公司",
    handlerName: "李经办",
    applicantName: "王报销",
    applicant: { id: "u-wang", name: "王报销" },
    amountCents: 2580000,
    amountText: "¥25,800.00",
    targetPath: "/付款管理/pay-100",
    status: "approved",
    resultLabel: "已通过",
    submittedAt: "2026-12-11T02:15:00.000Z",
    createdAt: "2026-12-11T02:15:00.000Z",
    updatedAt: "2026-12-12T06:00:00.000Z",
    currentNodeIndex: 3,
    currentNodeName: "流程已结束",
    nodes: [],
    pendingRecipients: [],
    reminderToken: "tok",
    canRemind: false,
    reminderUnavailableReason: null,
    nextRemindAt: null,
    viewerOnly: false,
    canHandle: false,
    history: [],
    reminders: [],
    ...overrides
  };
}

describe("审批中心四视图与筛选", () => {
  it("固定四个在途视图（待我审批/即将到我/我发起的/全部在途），委托并入待审批且逾期不是独立视图", () => {
    expect(approvalCenterTabs.map(tab => tab.key)).toEqual([
      "pendingApproval",
      "upcomingApproval",
      "startedByMe",
      "allActive"
    ]);
    expect(approvalCenterTabs.map(tab => tab.label)).toEqual([
      "待我审批",
      "即将到我",
      "我发起的",
      "全部在途"
    ]);
    expect(approvalCenterTabs.some(tab => tab.key === ("delegatedToMe" as never))).toBe(false);
    expect(approvalCenterTabs.some(tab => tab.key === ("overdueReminder" as never))).toBe(false);
    expect(approvalAllActiveStageFilterOptions.map(o => o.value)).toEqual([
      "all",
      "approved_by_me",
      "viewer"
    ]);
  });

  it("统一列结构包含 12 个默认列（含复合交易双方列）与 4 个默认隐藏可选列（含采购人），无 ellipsis 截断且操作列固定右侧", () => {
    const defaultVisible = APPROVAL_CENTER_COLUMNS
      .filter((col) => col.required || col.defaultVisible !== false)
      .map((col) => col.key);
    const defaultHidden = APPROVAL_CENTER_COLUMNS
      .filter((col) => col.defaultVisible === false)
      .map((col) => col.key);

    expect(defaultVisible).toEqual([
      "status",
      "businessTypeLabel",
      "summary",
      "projectName",
      "parties",
      "payeeName",
      "handlerName",
      "amountText",
      "businessCode",
      "submittedAt",
      "currentNode",
      "operation"
    ]);
    expect(defaultHidden).toEqual(["payerName", "purchaserName", "applicantName", "updatedAt"]);
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "purchaserName")?.label).toBe("采购人");
    expect(APPROVAL_CENTER_COLUMNS.every((col) => !col.ellipsis)).toBe(true);
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "parties")?.label).toBe("交易双方");
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "payerName")?.label).toBe("甲方 / 付款方");
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "payeeName")?.label).toBe("乙方 / 收款方");

    const opCol = APPROVAL_CENTER_COLUMNS.find((col) => col.key === "operation");
    expect(opCol).toMatchObject({
      required: true,
      fixed: "right",
      cellRole: "actions",
      resizable: false
    });
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "summary")?.cellRole).toBe("summary");
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "projectName")?.cellRole).toBe("full-name");
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "payeeName")?.cellRole).toBe("full-name");
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "amountText")?.sortable).toBe(true);
    expect(APPROVAL_CENTER_COLUMNS.find((col) => col.key === "submittedAt")?.sortable).toBe(true);
  });

  it("按项目、发起人、状态、关键词、逾期和办理类型快速筛选（兼容旧 filterApprovalItems）", () => {
    const items = [
      item(),
      item({
        id: "approval:instance-2",
        title: "结算审批：劳务分包",
        summary: "11 月主体劳务分包进度结算",
        businessCode: "JS-002",
        applicantName: "李四",
        handlerName: "李四",
        businessStatus: "approval_pending",
        overdue: true,
        projectName: "二号项目",
        actionGroup: "approval"
      }),
      item({
        id: "review:settlement-3",
        type: "archive",
        title: "已签合同结算复核",
        summary: "已签劳务分包结算书归档复核",
        businessCode: "JS-003",
        applicantName: "王五",
        handlerName: "王五",
        businessStatus: "pending_review",
        overdue: false,
        projectName: "二号项目",
        actionGroup: "review"
      })
    ];

    expect(approvalActionGroupFilterOptions.map((o) => o.value)).toEqual(["all", "approval", "review"]);
    expect(countApprovalActionGroups(items)).toEqual({ all: 3, approval: 2, review: 1 });
    expect(filterApprovalItems(items, emptyApprovalCenterFilters)).toHaveLength(3);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, actionGroup: "approval" }).map(i => i.id))
      .toEqual(["approval:instance-2", "approval:instance-1"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, actionGroup: "review" }).map(i => i.id))
      .toEqual(["review:settlement-3"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, projectName: "二号项目" }).map(i => i.id))
      .toEqual(["approval:instance-2", "review:settlement-3"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, applicantName: "张三" }).map(i => i.id))
      .toEqual(["approval:instance-1"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, status: "approval_pending" }).map(i => i.id))
      .toEqual(["approval:instance-2"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, keyword: "劳务" }).map(i => i.id))
      .toEqual(["approval:instance-2", "review:settlement-3"]);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, keyword: "审批中" })).toHaveLength(2);
    expect(filterApprovalItems(items, { ...emptyApprovalCenterFilters, overdueOnly: true }).map(i => i.id))
      .toEqual(["approval:instance-2"]);
  });

  it("在全部视图中区分待审批与待复核确认标签并展示独立复核状态文案", () => {
    expect(approvalActionGroupTag(item({ actionGroup: "approval" }))).toEqual({
      label: "待审批",
      theme: "primary"
    });
    expect(approvalActionGroupTag(item({ actionGroup: "review" }))).toEqual({
      label: "待复核确认",
      theme: "warning"
    });
    expect(approvalActionGroupTag(item({ type: "archive", actionGroup: undefined }))).toEqual({
      label: "待复核确认",
      theme: "warning"
    });
    expect(approvalStatusLabel("pending_review")).toBe("待复核");
    expect(approvalStatusLabel("pending_confirm")).toBe("待确认");
    expect(approvalStatusLabel("pending_finance")).toBe("待财务复核");
    expect(approvalStatusLabel("voided")).toBe("已作废");
  });

  it("摘要显示主要事项、对象/金额和多人审批进度", () => {
    const summary = approvalItemSummary(item());
    expect(summary).toEqual({ title: "付款审批：钢材采购合同", object: "一号项目 · FK-001", amount: "¥1,200.00", current: "财务主管" });
    expect(parallelCompletionText(item())).toBe("已批 2/5");
    expect(parallelCompletionText(item({ parallelCompletion: undefined }))).toBe("");
  });

  it("从 query 恢复视图与筛选，旧 view=participated/viewable 优雅映射至 allActive，未知视图回落到默认值", () => {
    expect(
      readApprovalCenterQuery({
        view: "startedByMe",
        keyword: "钢材",
        project: "一号项目",
        businessType: "付款审批",
        status: "in_progress",
        applicant: "张三",
        overdue: "1",
        actionGroup: "review"
      })
    ).toEqual({
      view: "startedByMe",
      filters: {
        keyword: "钢材",
        projectId: "",
        projectName: "一号项目",
        businessType: "付款审批",
        applicantName: "张三",
        status: "in_progress",
        overdueOnly: true,
        actionGroup: "review",
        allActiveStage: "all"
      }
    });
    expect(readApprovalCenterQuery({ view: "upcomingApproval" }).view).toBe("upcomingApproval");
    expect(readApprovalCenterQuery({ view: "participated" }).view).toBe("allActive");
    expect(readApprovalCenterQuery({ view: "viewable" }).view).toBe("allActive");
    expect(readApprovalCenterQuery({ view: "allActive", stage: "approved_by_me" })).toMatchObject({
      view: "allActive",
      filters: { allActiveStage: "approved_by_me" }
    });
    expect(readApprovalCenterQuery({ view: "allActive", stage: "viewer_only" })).toMatchObject({
      view: "allActive",
      filters: { allActiveStage: "viewer" }
    });
    expect(normalizeApprovalCenterTabKey("participated")).toBe("allActive");
    expect(normalizeApprovalCenterTabKey("viewable")).toBe("allActive");
    expect(readApprovalCenterQuery({ view: "unknown", actionGroup: "other" })).toEqual({
      view: "pendingApproval",
      filters: emptyApprovalCenterFilters
    });
    expect(readApprovalCenterQuery({}).filters).toEqual(emptyApprovalCenterFilters);
  });

  it("被退回与已逾期事项自动置顶排序并生成醒目标签文案", () => {
    const normal = item({ id: "normal-1", overdue: false, businessStatus: "in_progress" });
    const overdue = item({ id: "overdue-1", overdue: true, stayedText: "已停留 2 天", businessStatus: "in_progress" });
    const returned = item({ id: "returned-1", overdue: false, businessStatus: "returned_to_applicant" });
    const ordered = filterApprovalItems([normal, overdue, returned], emptyApprovalCenterFilters);
    expect(ordered.map(entry => entry.id)).toEqual(["returned-1", "overdue-1", "normal-1"]);
    expect(isRejectedWorkItem(returned)).toBe(true);
    expect(isRejectedWorkItem(normal)).toBe(false);
    expect(overdueBadgeText(overdue)).toBe("已逾期 · 已停留 2 天");
    expect(overdueBadgeText(normal)).toBe("");
  });

  it("支持全量数据客户端分页并安全夹紧越界页码", () => {
    const list = Array.from({ length: 45 }, (_, idx) => item({ id: `item-${idx + 1}` }));
    const page1 = paginateApprovalItems(list, 1, 20);
    expect(page1.page).toBe(1);
    expect(page1.totalPages).toBe(3);
    expect(page1.items).toHaveLength(20);
    expect(page1.items[0]?.id).toBe("item-1");

    const page3 = paginateApprovalItems(list, 3, 20);
    expect(page3.page).toBe(3);
    expect(page3.items).toHaveLength(5);
    expect(page3.items[0]?.id).toBe("item-41");

    const clamped = paginateApprovalItems(list, 99, 20);
    expect(clamped.page).toBe(3);
    expect(clamped.items).toHaveLength(5);
  });

  it("标签页数量优先使用未截断的 approvalCenterMeta 并回退到数组全长，upcomingApproval 计数独立不污染 pendingApproval", () => {
    const model: WorkItemsReadModel = {
      generatedAt: "2026-12-14T00:00:00.000Z",
      visibleProjectCount: 2,
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      approvalCenter: {
        pendingApproval: [item({ id: "a-1" })],
        upcomingApproval: [item({ id: "u-1", canHandle: false }), item({ id: "u-2", canHandle: false }), item({ id: "u-3", canHandle: false })],
        startedByMe: [item({ id: "s-1" }), item({ id: "s-2" })],
        handledByMe: []
      },
      approvalCenterMeta: {
        pendingApprovalTotal: 47,
        upcomingApprovalTotal: 12,
        startedByMeTotal: 35,
        handledByMeTotal: 10
      }
    };

    expect(approvalCenterTabCount(model, "pendingApproval")).toBe(47);
    expect(approvalCenterTabCount(model, "upcomingApproval")).toBe(12);
    expect(approvalCenterTabCount(model, "startedByMe")).toBe(35);
    expect(approvalCenterTabCount(model, "allActive")).toBeUndefined();

    const withoutMeta = { ...model, approvalCenterMeta: undefined };
    expect(approvalCenterTabCount(withoutMeta, "pendingApproval")).toBe(1);
    expect(approvalCenterTabCount(withoutMeta, "upcomingApproval")).toBe(3);
    expect(approvalCenterTabCount(withoutMeta, "startedByMe")).toBe(2);
  });

  it("支持对外出借、坏账核销、补录、收回本金与双向互抵的中文标签与详情页路由回落", () => {
    expect(approvalBusinessTypeLabel("outbound_loan")).toBe("对外出借审批");
    expect(approvalBusinessTypeLabel("outbound_loan_write_off")).toBe("坏账核销审批");
    expect(approvalBusinessTypeLabel("outbound_loan_backfill")).toBe("补录已出借");
    expect(approvalBusinessTypeLabel("outbound_loan_repayment")).toBe("收回出借本金");
    expect(approvalBusinessTypeLabel("loan_bilateral_offset")).toBe("双向显式互抵");

    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "outbound_loan",
        businessId: "ol-1"
      })
    ).toBe("/借款总台账/对外出借/ol-1");
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "outbound_loan_write_off",
        businessId: "wo-2"
      })
    ).toBe("/借款总台账/坏账核销/wo-2");
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "outbound_loan_backfill",
        businessId: "bf-3"
      })
    ).toBe("/借款总台账/补录已出借/bf-3");
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "outbound_loan_repayment",
        businessId: "rp-4"
      })
    ).toBe("/借款总台账/收回本金/rp-4");
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "",
        businessType: "loan_bilateral_offset",
        businessId: "bo-5"
      })
    ).toBe("/借款总台账/双向互抵/bo-5");
    expect(
      resolveApprovalWorkItemTargetPath({
        targetPath: "/借款总台账/对外出借/custom-1?from=center",
        businessType: "outbound_loan",
        businessId: "ol-1"
      })
    ).toBe("/借款总台账/对外出借/custom-1?from=center");

    const woItem = item({
      id: "approval:wo-2",
      title: "坏账核销：张三",
      businessType: "outbound_loan_write_off",
      businessId: "wo-2",
      businessStatus: "approved_pending_disbursement",
      targetPath: "/借款总台账/坏账核销/wo-2"
    });
    expect(approvalStatusLabel("approved_pending_disbursement")).toBe("已批待放款");
    expect(
      filterApprovalItems([woItem], { ...emptyApprovalCenterFilters, keyword: "坏账核销审批" })
    ).toHaveLength(1);
  });
});

describe("审批中心统一清单行模型：状态精准化、代填区分、默认排序与原单直达", () => {
  it("彻底告别「流程已结束」，准确映射已通过/已驳回/已撤回/已作废/审批中，已办结当前待办人显示 —", () => {
    expect(approvalResultLabel("approved", null)).toBe("已通过");
    expect(approvalResultLabel("rejected", null)).toBe("已驳回");
    expect(approvalResultLabel("withdrawn", null)).toBe("已撤回");
    expect(approvalResultLabel("voided", null)).toBe("已作废");
    expect(approvalResultLabel("in_progress", null)).toBe("审批中");
    expect(approvalResultLabel("approved", "流程已结束")).toBe("已通过");
    expect(resolveApprovalCurrentNode("流程已结束", "已通过")).toBe("—");
    expect(resolveApprovalCurrentNode("流程已结束", "已驳回")).toBe("—");
    expect(resolveApprovalCurrentNode("流程已结束", "已撤回")).toBe("—");
    expect(resolveApprovalCurrentNode("已通过", "已通过")).toBe("—");
    expect(resolveApprovalCurrentNode("财务总监审批", "审批中")).toBe("财务总监审批");
  });

  it("我参与的/我可查看行展示具体事由、原单直达路径、收款人与代填副行，已办结当前待办人显示 — 且绝不重复状态", () => {
    const row = approvalProgressToApprovalCenterRow(progressItem());
    expect(row.statusLabel).toBe("已通过");
    expect(row.statusTheme).toBe("success");
    expect(row.currentNode).toBe("—");
    expect(row.currentHandlerNames).toBeUndefined();
    expect(row.currentNode).not.toContain("流程已结束");
    expect(row.currentNode).not.toBe("已通过");
    expect(row.businessTypeLabel).toBe("付款审批");
    expect(row.summary).toBe("二号项目混凝土商砼款（第 3 期）");
    expect(row.targetPath).toBe("/付款管理/pay-100");
    expect(row.payeeName).toBe("云南建投混凝土有限公司");
    expect(row.handlerName).toBe("李经办");
    expect(row.applicantName).toBe("王报销");
    expect(row.proxyApplicantSubtitle).toBe("申请人：王报销");
    expect(row.amountText).toBe("¥25,800.00");
    expect(row.amountSortValue).toBe(25800);
    expect(row.submittedAtText).toBe("2026-12-11 10:15");
    expect(resolveApprovalProgressDrawerTarget(row)).toEqual({
      hasTarget: true,
      instanceId: "inst-100"
    });
  });

  it("当后端未回传 targetPath 时也能根据 businessType + businessId 推导原单直达路径，并按 amountCents 格式化金额", () => {
    const row = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "inst-200",
        businessType: "expense_claim",
        businessId: "ec-200",
        targetPath: null,
        amountText: null,
        amountCents: "185050",
        status: "rejected",
        resultLabel: null,
        currentNodeName: "流程已结束",
        summary: null,
        title: "费用审批"
      })
    );
    expect(row.targetPath).toBe("/费用与报销/ec-200");
    expect(row.amountText).toBe("¥1,850.50");
    expect(row.statusLabel).toBe("已驳回");
    expect(row.currentNode).toBe("—");
    expect(row.summary).toContain("FK-2026-100");
    expect(row.summary).not.toBe("费用审批");
  });

  it("代填副行仅在经办人与申请人不同且均存在时展示", () => {
    expect(resolveHandlerAndProxy("赵经办", "钱报销")).toEqual({
      handlerName: "赵经办",
      applicantName: "钱报销",
      proxyApplicantSubtitle: "申请人：钱报销"
    });
    expect(resolveHandlerAndProxy("张三", "张三")).toEqual({
      handlerName: "张三",
      applicantName: "张三",
      proxyApplicantSubtitle: ""
    });
    expect(resolveHandlerAndProxy(null, "王五")).toEqual({
      handlerName: "王五",
      applicantName: "王五",
      proxyApplicantSubtitle: ""
    });
    expect(resolveHandlerAndProxy(null, null)).toEqual({
      handlerName: "—",
      applicantName: "—",
      proxyApplicantSubtitle: ""
    });
  });

  it("待我审批与即将到我默认按提交时间正序，我发起的与全部在途默认按提交时间倒序，无提交时间排末尾", () => {
    expect(defaultApprovalCenterSort("pendingApproval")).toEqual({ key: "submittedAt", direction: "asc" });
    expect(defaultApprovalCenterSort("upcomingApproval")).toEqual({ key: "submittedAt", direction: "asc" });
    expect(defaultApprovalCenterSort("startedByMe")).toEqual({ key: "submittedAt", direction: "desc" });
    expect(defaultApprovalCenterSort("allActive")).toEqual({ key: "submittedAt", direction: "desc" });
    expect(defaultApprovalCenterSort("participated")).toEqual({ key: "submittedAt", direction: "desc" });
    expect(defaultApprovalCenterSort("viewable")).toEqual({ key: "submittedAt", direction: "desc" });

    const rows = [
      workItemToApprovalCenterRow(item({ id: "approval:mid", submittedAt: "2026-12-10T08:00:00.000Z", amountText: "¥5,000.00" })),
      workItemToApprovalCenterRow(item({ id: "approval:no-time", submittedAt: null, amountText: "—" })),
      workItemToApprovalCenterRow(item({ id: "approval:early", submittedAt: "2026-12-08T08:00:00.000Z", amountText: "¥1,000.00" })),
      workItemToApprovalCenterRow(item({ id: "approval:late", submittedAt: "2026-12-12T08:00:00.000Z", amountText: "¥90,000.00" }))
    ];

    expect(
      filterAndSortApprovalCenterRows(rows, emptyApprovalCenterFilters, null, "pendingApproval").map((r) => r.id)
    ).toEqual(["approval:early", "approval:mid", "approval:late", "approval:no-time"]);

    expect(
      filterAndSortApprovalCenterRows(rows, emptyApprovalCenterFilters, null, "startedByMe").map((r) => r.id)
    ).toEqual(["approval:late", "approval:mid", "approval:early", "approval:no-time"]);

    expect(
      filterAndSortApprovalCenterRows(rows, emptyApprovalCenterFilters, null, "participated").map((r) => r.id)
    ).toEqual(["approval:late", "approval:mid", "approval:early", "approval:no-time"]);

    expect(
      filterAndSortApprovalCenterRows(rows, emptyApprovalCenterFilters, { key: "amountText", direction: "desc" }, "pendingApproval").map((r) => r.id)
    ).toEqual(["approval:late", "approval:mid", "approval:early", "approval:no-time"]);
  });

  it("待我审批默认排序下逾期事项优先置顶，再按最早提交（停留最久）升序；显式切列排序不受逾期置顶干预", () => {
    const rows = [
      workItemToApprovalCenterRow(
        item({
          id: "approval:normal-earliest",
          overdue: false,
          submittedAt: "2026-12-01T08:00:00.000Z",
          amountText: "¥90,000.00"
        })
      ),
      workItemToApprovalCenterRow(
        item({
          id: "approval:overdue-newer",
          overdue: true,
          submittedAt: "2026-12-10T08:00:00.000Z",
          amountText: "¥2,000.00"
        })
      ),
      workItemToApprovalCenterRow(
        item({
          id: "approval:overdue-older",
          overdue: true,
          submittedAt: "2026-12-05T08:00:00.000Z",
          amountText: "¥1,000.00"
        })
      ),
      workItemToApprovalCenterRow(
        item({
          id: "approval:normal-later",
          overdue: false,
          submittedAt: "2026-12-12T08:00:00.000Z",
          amountText: "¥50,000.00"
        })
      )
    ];

    expect(
      filterAndSortApprovalCenterRows(rows, emptyApprovalCenterFilters, null, "pendingApproval").map((r) => r.id)
    ).toEqual([
      "approval:overdue-older",
      "approval:overdue-newer",
      "approval:normal-earliest",
      "approval:normal-later"
    ]);

    expect(
      filterAndSortApprovalCenterRows(
        rows,
        emptyApprovalCenterFilters,
        { key: "submittedAt", direction: "asc" },
        "pendingApproval"
      ).map((r) => r.id)
    ).toEqual([
      "approval:overdue-older",
      "approval:overdue-newer",
      "approval:normal-earliest",
      "approval:normal-later"
    ]);

    expect(
      filterAndSortApprovalCenterRows(
        rows,
        emptyApprovalCenterFilters,
        { key: "submittedAt", direction: "desc" },
        "pendingApproval"
      ).map((r) => r.id)
    ).toEqual([
      "approval:normal-later",
      "approval:overdue-newer",
      "approval:overdue-older",
      "approval:normal-earliest"
    ]);

    expect(
      filterAndSortApprovalCenterRows(
        rows,
        emptyApprovalCenterFilters,
        { key: "amountText", direction: "desc" },
        "pendingApproval"
      ).map((r) => r.id)
    ).toEqual([
      "approval:normal-earliest",
      "approval:normal-later",
      "approval:overdue-newer",
      "approval:overdue-older"
    ]);
  });

  it("normalizeApprovalAmount 规范化预格式化金额文本并保留非金额文案，shouldShowParallelCompletionText 去重副行多人审批进度", () => {
    expect(normalizeApprovalAmount("¥1,200.00")).toBe("1,200.00");
    expect(normalizeApprovalAmount("-¥1,250.50")).toBe("-1,250.50");
    expect(normalizeApprovalAmount("¥-1,250.50")).toBe("-1,250.50");
    expect(normalizeApprovalAmount("500元")).toBe("500");
    expect(normalizeApprovalAmount("—")).toBeNull();
    expect(normalizeApprovalAmount("")).toBeNull();
    expect(normalizeApprovalAmount("共 15 条")).toBe("共 15 条");

    expect(
      shouldShowParallelCompletionText({
        parallelCompletionText: "已批 1/4",
        currentHandlerSubtitle: "多人审批（已批 1/4）"
      })
    ).toBe(false);
    expect(
      shouldShowParallelCompletionText({
        parallelCompletionText: "已批 1/4",
        currentHandlerSubtitle: "并联审批（并联完成 1/4）"
      })
    ).toBe(false);
    expect(
      shouldShowParallelCompletionText({
        parallelCompletionText: "已批 1/4",
        currentHandlerSubtitle: "财务主管审批"
      })
    ).toBe(true);
    expect(
      shouldShowParallelCompletionText({
        parallelCompletionText: "",
        currentHandlerSubtitle: null
      })
    ).toBe(false);
  });

  it("默认倒序视图（我发起的/全部在途及旧别名）点击提交时间表头触发 none 时顺滑切到升序，再点回到倒序", () => {
    for (const tab of ["startedByMe", "allActive", "participated", "viewable"] as const) {
      // 初始默认 submittedAt desc，点击表头 TDesign 触发 undefined -> 切到 submittedAt asc
      const afterFirstClick = resolveNextApprovalCenterTabSort(
        undefined,
        tab,
        defaultApprovalCenterSort(tab)
      );
      expect(afterFirstClick).toEqual({ key: "submittedAt", direction: "asc" });

      // 再点表头 TDesign 触发 { sortBy: "submittedAt", descending: true } -> 回到默认（null）
      const afterSecondClick = resolveNextApprovalCenterTabSort(
        { sortBy: "submittedAt", descending: true },
        tab,
        afterFirstClick
      );
      expect(afterSecondClick).toBeNull();

      // 切到金额排序后再取消（undefined）-> 回到该 Tab 默认（null）
      const amountDesc = resolveNextApprovalCenterTabSort(
        { sortBy: "amountText", descending: true },
        tab,
        defaultApprovalCenterSort(tab)
      );
      expect(amountDesc).toEqual({ key: "amountText", direction: "desc" });
      expect(resolveNextApprovalCenterTabSort(undefined, tab, amountDesc)).toBeNull();
    }

    // 待我审批默认 submittedAt asc：点一次切 desc，再点触发 undefined 回到默认 asc（null）
    const pendingDesc = resolveNextApprovalCenterTabSort(
      { sortBy: "submittedAt", descending: true },
      "pendingApproval",
      defaultApprovalCenterSort("pendingApproval")
    );
    expect(pendingDesc).toEqual({ key: "submittedAt", direction: "desc" });
    expect(resolveNextApprovalCenterTabSort(undefined, "pendingApproval", pendingDesc)).toBeNull();
  });

  it("支持全 4 Tab 关键词跨事由/单号/项目/经办人/收款人搜索及业务类型/状态筛选", () => {
    const rows = [
      approvalProgressToApprovalCenterRow(progressItem({ id: "p1", businessTypeLabel: "付款审批", payeeName: "昆钢贸易", handlerName: "陈经办", applicantName: "周报销", summary: "11月螺纹钢货款", status: "approved", resultLabel: "已通过" })),
      approvalProgressToApprovalCenterRow(progressItem({ id: "p2", businessType: "expense_claim", businessTypeLabel: "费用审批", payeeName: "顺丰速运", handlerName: "林经办", applicantName: "林经办", summary: "项目部资料快递费", status: "rejected", resultLabel: "已驳回" }))
    ];

    const opts = approvalCenterRowFilterOptions(rows);
    expect(opts.businessTypes).toEqual(["付款审批", "费用审批"]);
    expect(opts.statuses.map((s) => s.label)).toEqual(["已通过", "已驳回"]);
    expect(opts.applicants).toEqual(expect.arrayContaining(["陈经办", "周报销", "林经办"]));

    expect(
      filterAndSortApprovalCenterRows(rows, { ...emptyApprovalCenterFilters, keyword: "昆钢" }, null, "participated").map((r) => r.id)
    ).toEqual(["p1"]);
    expect(
      filterAndSortApprovalCenterRows(rows, { ...emptyApprovalCenterFilters, keyword: "周报销" }, null, "participated").map((r) => r.id)
    ).toEqual(["p1"]);
    expect(
      filterAndSortApprovalCenterRows(rows, { ...emptyApprovalCenterFilters, businessType: "费用审批" }, null, "participated").map((r) => r.id)
    ).toEqual(["p2"]);
    expect(
      filterAndSortApprovalCenterRows(rows, { ...emptyApprovalCenterFilters, status: "已驳回" }, null, "participated").map((r) => r.id)
    ).toEqual(["p2"]);
  });

  it("审批中心页面全部 4 Tab 接入 JgLedgerTable + useTablePreferences 并配备进度弹窗与双操作按钮", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalCenterPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain("<JgLedgerSummaryCell");
    expect(pageSource).toContain('pageId: "approval-center"');
    expect(pageSource).toContain("useTablePreferences");
    expect(pageSource).toContain("<t-dialog");
    expect(pageSource).toContain("<ApprovalProgressPanel");
    expect(pageSource).toContain('label="查看原单"');
    expect(pageSource).toContain("查看进度");
    expect(pageSource).toContain("proxyApplicantSubtitle");
    expect(pageSource).toContain('attach="body"');
    expect(pageSource).toContain("max-height: min(76vh, 680px);");
    expect(pageSource).toContain("overflow-y: auto;");
    expect(pageSource).toContain("已催办");
    expect(pageSource).toContain("latestInAppReminder");
    expect(pageSource).not.toContain("<RelatedApprovalList");
    expect(pageSource).not.toContain("流程已结束");
  });

  it("workItemToApprovalCenterRow 透传站内催办信息 latestInAppReminder", () => {
    const reminded = workItemToApprovalCenterRow(
      item({
        latestInAppReminder: {
          id: "rem-1",
          actorName: "王总",
          remindedAt: "2026-12-10T09:00:00.000Z",
          note: "请加急处理"
        }
      })
    );
    expect(reminded.latestInAppReminder).toEqual({
      id: "rem-1",
      actorName: "王总",
      remindedAt: "2026-12-10T09:00:00.000Z",
      note: "请加急处理"
    });
  });

  it("approvalProgressToApprovalCenterRow 优先采用后端 currentHandler* 字段，并兼容中文节点状态与审批方式回退", () => {
    const backendOrSignRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "p-or",
        status: "in_progress",
        currentNodeName: "董事长或总经理任一人审批",
        currentHandlerNames: ["王董", "张总"],
        currentHandlerMode: "any",
        currentHandlerSubtitle: "董事长或总经理任一人审批"
      })
    );
    expect(backendOrSignRow.currentHandlerNames).toEqual(["王董", "张总"]);
    expect(backendOrSignRow.currentHandlerMode).toBe("any");
    expect(backendOrSignRow.currentHandlerSubtitle).toBe("董事长或总经理任一人审批");

    const backendRejectedRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "p-rej",
        status: "rejected",
        resultLabel: "已驳回",
        currentNodeName: "财务主管审批",
        currentHandlerNames: ["申请人甲"],
        currentHandlerMode: "single",
        currentHandlerSubtitle: "财务主管已驳回"
      })
    );
    expect(backendRejectedRow.currentNode).toBe("—");
    expect(backendRejectedRow.currentHandlerNames).toBeUndefined();
    expect(backendRejectedRow.currentHandlerMode).toBeUndefined();
    expect(backendRejectedRow.currentHandlerSubtitle).toBeNull();

    const chineseFallbackOrRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "p-fallback-or",
        status: "in_progress",
        currentNodeIndex: 0,
        currentNodeName: "董事长或总经理任一人审批",
        pendingRecipients: [
          { id: "u1", name: "王董" },
          { id: "u2", name: "张总" }
        ],
        nodes: [
          {
            name: "董事长或总经理任一人审批",
            mode: "或签",
            status: "处理中",
            participants: [
              { id: "u1", name: "王董" },
              { id: "u2", name: "张总" }
            ],
            pending: [
              { id: "u1", name: "王董" },
              { id: "u2", name: "张总" }
            ],
            legacyRoster: false
          }
        ]
      })
    );
    expect(chineseFallbackOrRow.currentHandlerNames).toEqual(["王董", "张总"]);
    expect(chineseFallbackOrRow.currentHandlerMode).toBe("any");

    const chineseFallbackParallelRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "p-fallback-parallel",
        status: "in_progress",
        currentNodeIndex: 0,
        currentNodeName: "多人审批",
        parallelCompletion: { completed: 2, total: 5 },
        pendingRecipients: [
          { id: "u3", name: "财务甲" },
          { id: "u4", name: "合同乙" }
        ],
        nodes: [
          {
            name: "财务主管审批",
            mode: "会签",
            status: "处理中",
            participants: [{ id: "u3", name: "财务甲" }],
            pending: [{ id: "u3", name: "财务甲" }],
            legacyRoster: false
          }
        ]
      })
    );
    expect(chineseFallbackParallelRow.currentHandlerNames).toEqual(["财务甲", "合同乙"]);
    expect(chineseFallbackParallelRow.currentHandlerMode).toBe("all");
    expect(chineseFallbackParallelRow.currentHandlerSubtitle).toBe("多人审批（已批 2/5）");
  });

  it("maps canWithdraw/withdrawHint on progress rows and enriches startedByMe rows", () => {
    const progressWithdrawable = progressItem({
      id: "inst-withdraw-1",
      businessType: "expense_claim",
      businessId: "claim-1",
      canWithdraw: true,
      withdrawHint: "撤回后原关联的采购单将立即释放。"
    });
    const progressBlocked = progressItem({
      id: "inst-blocked-2",
      businessType: "payment_request",
      businessId: "pay-2",
      canWithdraw: false,
      withdrawHint: null
    });

    const mapped = approvalProgressToApprovalCenterRow(progressWithdrawable);
    expect(mapped.canWithdraw).toBe(true);
    expect(mapped.withdrawHint).toBe("撤回后原关联的采购单将立即释放。");
    expect(mapped.progressInstanceId).toBe("inst-withdraw-1");

    const startedRows = [
      workItemToApprovalCenterRow({
        id: "approval:inst-withdraw-1",
        type: "approval",
        businessType: "expense_claim",
        businessId: "claim-1",
        title: "费用报销",
        businessCode: "BX-2026-001",
        projectName: "测试项目",
        businessStatus: "in_progress",
        currentNode: "项目经理",
        canHandle: false,
        targetPath: "/费用与报销/claim-1"
      } as WorkItemReadModel),
      workItemToApprovalCenterRow({
        id: "custom:pay-2",
        type: "approval",
        businessType: "payment_request",
        businessId: "pay-2",
        title: "付款申请",
        businessCode: "FK-2026-002",
        projectName: "测试项目",
        businessStatus: "in_progress",
        currentNode: "财务主管",
        canHandle: false,
        targetPath: "/付款管理/pay-2"
      } as WorkItemReadModel)
    ];

    const enriched = enrichStartedByMeRowsWithWithdraw(startedRows, [
      progressWithdrawable,
      progressBlocked
    ]);
    expect(enriched[0]?.canWithdraw).toBe(true);
    expect(enriched[0]?.withdrawHint).toBe("撤回后原关联的采购单将立即释放。");
    expect(enriched[0]?.progressInstanceId).toBe("inst-withdraw-1");
    expect(enriched[1]?.canWithdraw).toBe(false);
    expect(enriched[1]?.progressInstanceId).toBe("inst-blocked-2");
  });

  it("ignores non-monetary text such as '共 15 条' and '第 2 次修订' in parseApprovalAmountSortValue", async () => {
    const { parseApprovalAmountSortValue } = await import("./approval-center-view");
    expect(parseApprovalAmountSortValue(null, "共 15 条")).toBeNull();
    expect(parseApprovalAmountSortValue(null, "第 2 次修订")).toBeNull();
    expect(parseApprovalAmountSortValue(null, "3 笔")).toBeNull();
    expect(parseApprovalAmountSortValue(null, "¥1,200.50")).toBe(1200.5);
    expect(parseApprovalAmountSortValue(null, "-¥100.00")).toBe(-100);
    expect(parseApprovalAmountSortValue(null, "500元")).toBe(500);
    expect(parseApprovalAmountSortValue(null, "2万元")).toBe(20000);
    expect(parseApprovalAmountSortValue("25050", "共 15 条")).toBe(250.5);
  });

  it("maps drawer progressBusinessType for contract takeover, seal, contract archive, and settlement archive work items", () => {
    const takeoverRow = workItemToApprovalCenterRow(
      item({
        id: "takeover-review:tk-1",
        type: "contract_takeover",
        businessType: "contract_takeover",
        businessId: "tk-1"
      })
    );
    expect(resolveApprovalProgressDrawerTarget(takeoverRow)).toEqual({
      hasTarget: true,
      businessType: "takeover_review",
      businessId: "tk-1"
    });

    const explicitBackendRow = workItemToApprovalCenterRow(
      item({
        id: "custom:1",
        businessType: "contract_takeover",
        businessId: "tk-2",
        progressBusinessType: "takeover_review"
      } as WorkItemReadModel & { progressBusinessType: string })
    );
    expect(resolveApprovalProgressDrawerTarget(explicitBackendRow)).toEqual({
      hasTarget: true,
      businessType: "takeover_review",
      businessId: "tk-2"
    });

    const v2SealRow = workItemToApprovalCenterRow(
      item({
        id: "contract-v2-seal:cv-1",
        type: "archive",
        businessType: "contract_version",
        businessId: "cv-1",
        currentNode: "待用印确认"
      })
    );
    expect(resolveApprovalProgressDrawerTarget(v2SealRow)).toEqual({
      hasTarget: true,
      businessType: "contract_seal",
      businessId: "cv-1"
    });

    const contractArchiveRow = workItemToApprovalCenterRow(
      item({
        id: "started:contract-archive:cv-2",
        type: "archive",
        businessType: "contract_version",
        businessId: "cv-2",
        currentNode: "确认合同归档"
      })
    );
    expect(resolveApprovalProgressDrawerTarget(contractArchiveRow)).toEqual({
      hasTarget: true,
      businessType: "contract_archive",
      businessId: "cv-2"
    });

    const contractSealViaArchiveId = workItemToApprovalCenterRow(
      item({
        id: "contract-archive:cv-3",
        type: "archive",
        businessType: "contract_version",
        businessId: "cv-3",
        currentNode: "待确认用章"
      })
    );
    expect(resolveApprovalProgressDrawerTarget(contractSealViaArchiveId)).toEqual({
      hasTarget: true,
      businessType: "contract_seal",
      businessId: "cv-3"
    });

    const settlementArchiveRow = workItemToApprovalCenterRow(
      item({
        id: "settlement-archive:s-9",
        type: "archive",
        businessType: "settlement",
        businessId: "s-9",
        currentNode: "待归档确认"
      })
    );
    expect(resolveApprovalProgressDrawerTarget(settlementArchiveRow)).toEqual({
      hasTarget: true,
      businessType: "settlement_archive",
      businessId: "s-9"
    });
  });

  it("formats cents via pure string/BigInt money helpers without Number().toLocaleString() precision loss", () => {
    expect(formatCentsToYuanText(2580000)).toBe("¥25,800.00");
    expect(formatCentsToYuanText("185050")).toBe("¥1,850.50");
    expect(formatCentsToYuanText("-125000")).toBe("-¥1,250.00");
    expect(formatCentsToYuanText(0)).toBe("¥0.00");
    expect(formatCentsToYuanText("9007199254740993")).toBe("¥90,071,992,547,409.93");
    expect(formatCentsToYuanText(null)).toBe("");
    expect(formatCentsToYuanText("")).toBe("");
    expect(formatCentsToYuanText("invalid")).toBe("");

    const source = readFileSync(
      fileURLToPath(new URL("./approval-center-view.ts", import.meta.url)),
      "utf8"
    );
    expect(source).not.toContain(".toLocaleString(");
    expect(source).toContain("formatCentsDisplay");
  });

  it("resolves domain-accurate bilateral party labels and maps & searches payerName across work items and progress rows", () => {
    expect(resolveApprovalPartyLabels("contract_version")).toEqual({ payerLabel: "甲方", payeeLabel: "乙方" });
    expect(resolveApprovalPartyLabels("settlement")).toEqual({ payerLabel: "甲方", payeeLabel: "乙方" });
    expect(resolveApprovalPartyLabels("contract_seal")).toEqual({ payerLabel: "甲方", payeeLabel: "乙方" });
    expect(resolveApprovalPartyLabels("contract_work_completion")).toEqual({ payerLabel: "甲方", payeeLabel: "乙方" });
    expect(resolveApprovalPartyLabels("external_contract_application")).toEqual({ payerLabel: "甲方", payeeLabel: "乙方" });
    expect(resolveApprovalPartyLabels("company_transfer")).toEqual({ payerLabel: "调出方", payeeLabel: "调入方" });
    expect(resolveApprovalPartyLabels("outbound_loan")).toEqual({ payerLabel: "出借方", payeeLabel: "借款方" });
    expect(resolveApprovalPartyLabels("outbound_loan_write_off")).toEqual({ payerLabel: "出借方", payeeLabel: "借款方" });
    expect(resolveApprovalPartyLabels("expense_claim")).toEqual({ payerLabel: "付款/承担方", payeeLabel: "收款/报销人" });
    expect(resolveApprovalPartyLabels("payment_request")).toEqual({ payerLabel: "付款方", payeeLabel: "收款方" });
    expect(resolveApprovalPartyLabels("temporary_contract_advance")).toEqual({ payerLabel: "付款方", payeeLabel: "收款方" });
    expect(resolveApprovalPartyLabels("spot_procurement_payment")).toEqual({ payerLabel: "付款方", payeeLabel: "收款方" });

    const workItemWithPayer = workItemToApprovalCenterRow(
      item({
        id: "approval:payer-1",
        businessType: "payment_request",
        payerName: "云南建工集团有限公司",
        payeeName: "昆钢贸易有限公司"
      })
    );
    expect(workItemWithPayer.payerName).toBe("云南建工集团有限公司");
    expect(workItemWithPayer.payerLabel).toBe("付款方");
    expect(workItemWithPayer.payeeLabel).toBe("收款方");

    const workItemFromSigningParty = workItemToApprovalCenterRow(
      item({
        id: "approval:payer-2",
        businessType: "contract_version",
        signingParty: "滇中建设总公司",
        payeeName: "昆明混凝土有限公司"
      })
    );
    expect(workItemFromSigningParty.payerName).toBe("滇中建设总公司");
    expect(workItemFromSigningParty.payerLabel).toBe("甲方");
    expect(workItemFromSigningParty.payeeLabel).toBe("乙方");

    const progressWithPayer = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "prog-transfer-1",
        businessType: "company_transfer",
        payerName: "宏盛建设总公司",
        payeeName: "宏盛建材子公司"
      })
    );
    expect(progressWithPayer.payerName).toBe("宏盛建设总公司");
    expect(progressWithPayer.payerLabel).toBe("调出方");
    expect(progressWithPayer.payeeLabel).toBe("调入方");

    expect(
      filterAndSortApprovalCenterRows(
        [workItemWithPayer, workItemFromSigningParty, progressWithPayer],
        { ...emptyApprovalCenterFilters, keyword: "滇中建设总公司" },
        null,
        "pendingApproval"
      ).map((r) => r.id)
    ).toEqual(["approval:payer-2"]);

    expect(
      filterAndSortApprovalCenterRows(
        [workItemWithPayer, workItemFromSigningParty, progressWithPayer],
        { ...emptyApprovalCenterFilters, keyword: "宏盛建设总公司" },
        null,
        "participated"
      ).map((r) => r.id)
    ).toEqual(["prog-transfer-1"]);
  });

  it("智能去重展示经办人/采购人/报销人，规范化归属与 summaryTags，并纳入关键词与人员筛选及 startedByMe 合并", () => {
    // 例 1：报销代办
    expect(
      resolveApprovalPeopleSummary({
        handlerName: "李四",
        applicantName: "张三",
        businessType: "expense_claim"
      })
    ).toMatchObject({
      peoplePrimaryText: "李四（代办）",
      peopleSubText: "报销人：张三",
      showDistinctApplicant: true,
      applicantRoleLabel: "报销人"
    });

    // 例 2：零采/综合采购，采购人 ≠ 经办人（且即使 applicantName 也等于采购人也不重复）
    expect(
      resolveApprovalPeopleSummary({
        handlerName: "赵六",
        applicantName: "王五",
        purchaserName: "王五",
        businessType: "spot_procurement_version"
      })
    ).toMatchObject({
      peoplePrimaryText: "赵六",
      peopleSubText: "采购人：王五",
      showDistinctPurchaser: true,
      showDistinctApplicant: false
    });

    // 例 3：零采/综合采购，采购人 === 经办人（去重不刷两遍）
    expect(
      resolveApprovalPeopleSummary({
        handlerName: "王五",
        applicantName: "王五",
        purchaserName: "王五",
        businessType: "spot_procurement_payment"
      })
    ).toMatchObject({
      peoplePrimaryText: "王五（采购）",
      peopleSubText: "",
      isHandlerAlsoPurchaser: true,
      showDistinctPurchaser: false
    });

    // 例 4：普通单据同人
    expect(
      resolveApprovalPeopleSummary({
        handlerName: "王五",
        applicantName: "王五",
        businessType: "payment_request"
      })
    ).toMatchObject({
      peoplePrimaryText: "王五",
      peopleSubText: ""
    });

    // 归属优雅降级
    expect(resolveApprovalScopeDisplayText("—", ["有发票（3张）", "公司日常"], "expense_claim")).toBe("公司日常");
    expect(resolveApprovalScopeDisplayText("", [], "company_transfer")).toBe("公司自有资金");
    expect(resolveApprovalScopeDisplayText("", [], "contract_version")).toBe("公司层面");
    expect(resolveApprovalScopeDisplayText("一号项目", ["公司日常"], "expense_claim")).toBe("一号项目");

    // 风险词识别与去重裁剪
    expect(isSummaryRiskTag("含无票明细")).toBe(true);
    expect(isSummaryRiskTag("无发票")).toBe(true);
    expect(isSummaryRiskTag("专票 13%")).toBe(false);
    expect(resolveVisibleSummaryTags(["员工报销", "有发票（3张）", "公司日常", "差旅费", "电子普票"], "员工报销", 3)).toEqual([
      "有发票（3张）",
      "公司日常",
      "差旅费"
    ]);

    // workItemToApprovalCenterRow 优先采纳 businessTypeLabel，并支持关键词搜 summaryTags / purchaserName 与按采购人筛选
    const spotRow = workItemToApprovalCenterRow(
      item({
        id: "approval:spot-1",
        businessType: "spot_procurement_payment",
        businessTypeLabel: "零采付款审批",
        handlerName: "赵六",
        applicantName: "王五",
        purchaserName: "王五",
        projectName: "",
        summaryTags: ["专票 13%", "含无票明细", "公司日常"]
      })
    );
    expect(spotRow.businessTypeLabel).toBe("零采付款审批");
    expect(spotRow.purchaserName).toBe("王五");
    expect(spotRow.peoplePrimaryText).toBe("赵六");
    expect(spotRow.peopleSubText).toBe("采购人：王五");
    expect(spotRow.scopeDisplayText).toBe("公司日常");
    expect(spotRow.summaryTags).toEqual(["专票 13%", "含无票明细", "公司日常"]);

    const opts = approvalCenterRowFilterOptions([spotRow]);
    expect(opts.applicants).toEqual(expect.arrayContaining(["赵六", "王五"]));
    expect(
      filterAndSortApprovalCenterRows([spotRow], { ...emptyApprovalCenterFilters, keyword: "专票 13%" }, null, "pendingApproval")
    ).toHaveLength(1);
    expect(
      filterAndSortApprovalCenterRows([spotRow], { ...emptyApprovalCenterFilters, keyword: "王五" }, null, "pendingApproval")
    ).toHaveLength(1);
    expect(
      filterAndSortApprovalCenterRows([spotRow], { ...emptyApprovalCenterFilters, applicantName: "王五" }, null, "pendingApproval")
    ).toHaveLength(1);

    // enrichStartedByMeRowsWithWithdraw 同步合并 summaryTags / purchaserName / businessTypeLabel
    const startedWithoutMeta = workItemToApprovalCenterRow(
      item({
        id: "approval:inst-enrich-1",
        businessType: "expense_claim",
        businessId: "ec-enrich-1",
        title: "费用审批",
        projectName: "",
        handlerName: "李四",
        applicantName: "张三"
      })
    );
    const enriched = enrichStartedByMeRowsWithWithdraw(
      [startedWithoutMeta],
      [
        progressItem({
          id: "inst-enrich-1",
          businessType: "expense_claim",
          businessId: "ec-enrich-1",
          projectName: "",
          businessTypeLabel: "员工报销",
          summaryTags: ["有发票（3张）", "公司日常"],
          purchaserName: null,
          canWithdraw: true
        })
      ]
    );
    expect(enriched[0]?.businessTypeLabel).toBe("员工报销");
    expect(enriched[0]?.summaryTags).toEqual(["有发票（3张）", "公司日常"]);
    expect(enriched[0]?.peoplePrimaryText).toBe("李四（代办）");
    expect(enriched[0]?.peopleSubText).toBe("报销人：张三");
    expect(enriched[0]?.scopeDisplayText).toBe("公司日常");
  });

  it("maps all 18 independent review work-item types and company_transfer_correction drawer targets cleanly", () => {
    const cases: Array<[string, string]> = [
      ["operating_cost_attribution_confirmation", "operating_cost_attribution"],
      ["project_upstream_fund_fact", "upstream_fund"],
      ["project_affiliate_contract_fact", "affiliate_contract"],
      ["project_affiliate_settlement_fact", "affiliate_settlement"],
      ["project_affiliate_payment_fact", "affiliate_payment"],
      ["project_affiliate_company_contract", "affiliate_company_contract"],
      ["project_upstream_settlement", "upstream_settlement"],
      ["project_owner_contract", "owner_contract"],
      ["project_owner_contract_supplement", "owner_contract_supplement"],
      ["project_close_decision_submission", "project_close_profit"],
      ["contract_tax_fact_revision", "tax_fact_review"],
      ["contract_takeover_batch", "takeover_batch_review"],
      ["contract_takeover_contract_facts", "takeover_contract_confirmation"],
      ["contract_takeover_finance_facts", "takeover_finance_confirmation"],
      ["contract_takeover_correction", "takeover_correction"],
      ["spot_procurement_abnormal_termination", "abnormal_termination"],
      ["contract_layout_template", "layout_template"]
    ];
    for (const [businessType, expected] of cases) {
      expect(
        resolveWorkItemProgressBusinessType({
          id: `${businessType}:rec-1`,
          businessType
        })
      ).toBe(expected);
    }

    expect(
      resolveWorkItemProgressBusinessType({
        id: "project-construction-payment-correction:upstream:uf-1",
        businessType: "project_construction_payment_correction"
      })
    ).toBe("upstream_fund");
    expect(
      resolveWorkItemProgressBusinessType({
        id: "started:project-construction-payment-correction:affiliate:af-1",
        businessType: "project_construction_payment_correction"
      })
    ).toBe("affiliate_payment");

    const correctionRow = workItemToApprovalCenterRow(
      item({
        id: "company_transfer_correction:evt-99",
        businessType: "company_transfer",
        businessId: "transfer-1",
        progressBusinessType: "company_transfer_original_debt_correction",
        progressBusinessId: "corr-42",
        title: "原代付归还金额更正"
      } as Partial<WorkItemReadModel> & {
        progressBusinessType: string;
        progressBusinessId: string;
      })
    );
    expect(resolveApprovalProgressDrawerTarget(correctionRow)).toEqual({
      hasTarget: true,
      businessType: "company_transfer_original_debt_correction",
      businessId: "corr-42"
    });
  });

  it("maps upcomingApproval work items with canHandle=false, upcoming queue badges, progressInstanceId, and filters allActive by stage & overdue", () => {
    const upcomingFormal = workItemToApprovalCenterRow(
      item({
        id: "upcoming:inst-88",
        approvalInstanceId: "inst-88",
        progressInstanceId: "inst-88",
        canHandle: false,
        canRemind: true,
        currentNode: "财务主管审批",
        currentNodeIndex: 1,
        totalNodeCount: 4,
        myUpcomingNodeIndex: 3,
        myUpcomingNodeName: "董事长/总经理审批",
        nodesAheadCount: 2,
        overdue: true,
        stayedText: "已停留 3 天"
      })
    );
    expect(upcomingFormal.canHandle).toBe(false);
    expect(upcomingFormal.myQueueStage).toBe("upcoming_me");
    expect(upcomingFormal.progressInstanceId).toBe("inst-88");
    expect(upcomingFormal.currentNodeIndex).toBe(1);
    expect(upcomingFormal.totalNodeCount).toBe(4);
    expect(upcomingFormal.myUpcomingNodeIndex).toBe(3);
    expect(upcomingFormal.myUpcomingNodeName).toBe("董事长/总经理审批");
    expect(upcomingFormal.nodesAheadCount).toBe(2);
    expect(upcomingFormal.canRemind).toBe(true);
    expect(upcomingQueueBadgeText(upcomingFormal)).toBe("排队待到你 · 前方还差 2 棒");
    expect(upcomingTurnSubtitle(upcomingFormal)).toBe("轮到你：董事长/总经理审批");
    expect(resolveApprovalProgressDrawerTarget(upcomingFormal)).toEqual({
      hasTarget: true,
      instanceId: "inst-88"
    });

    const upcomingIndependent = workItemToApprovalCenterRow(
      item({
        id: "upcoming:independent:takeover_review:tk-9",
        progressInstanceId: "independent:takeover_review:tk-9",
        businessType: "contract_takeover",
        businessId: "tk-9",
        canHandle: false,
        canRemind: true,
        myUpcomingNodeIndex: 1,
        myUpcomingNodeName: "合同主管确认",
        nodesAheadCount: 1
      })
    );
    expect(resolveApprovalProgressDrawerTarget(upcomingIndependent)).toEqual({
      hasTarget: true,
      instanceId: "independent:takeover_review:tk-9"
    });

    const staleIso = new Date(Date.now() - 72 * 3_600_000).toISOString();
    const freshIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const approvedByMeRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "act-1",
        status: "in_progress",
        resultLabel: null,
        myQueueStage: "approved_by_me",
        updatedAt: staleIso,
        canRemind: true,
        viewerOnly: false
      })
    );
    const viewerRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "act-2",
        status: "in_progress",
        resultLabel: null,
        myQueueStage: "viewer",
        updatedAt: freshIso,
        canRemind: false,
        viewerOnly: true
      })
    );
    const upcomingProgressRow = approvalProgressToApprovalCenterRow(
      progressItem({
        id: "act-3",
        status: "in_progress",
        resultLabel: null,
        myQueueStage: "upcoming_me",
        currentNodeIndex: 0,
        totalNodeCount: 3,
        myUpcomingNodeIndex: 2,
        myUpcomingNodeName: "财务主管",
        nodesAheadCount: 2,
        updatedAt: freshIso,
        canHandle: true,
        canRemind: true,
        viewerOnly: false
      })
    );

    expect(approvedByMeRow.overdue).toBe(true);
    expect(viewerRow.overdue).toBe(false);
    expect(upcomingProgressRow.canHandle).toBe(false);
    expect(allActiveStageLabel(approvedByMeRow)).toBe("我已批·等下游");
    expect(allActiveStageLabel(viewerRow)).toBe("仅查看");
    expect(allActiveStageLabel(upcomingProgressRow)).toBe("即将到我");

    const allRows = [approvedByMeRow, viewerRow, upcomingProgressRow];
    expect(
      filterAndSortApprovalCenterRows(
        allRows,
        { ...emptyApprovalCenterFilters, allActiveStage: "approved_by_me" },
        null,
        "allActive"
      ).map((r) => r.id)
    ).toEqual(["act-1"]);
    expect(
      filterAndSortApprovalCenterRows(
        allRows,
        { ...emptyApprovalCenterFilters, allActiveStage: "viewer" },
        null,
        "allActive"
      ).map((r) => r.id)
    ).toEqual(["act-2"]);
    expect(
      filterAndSortApprovalCenterRows(
        allRows,
        { ...emptyApprovalCenterFilters, overdueOnly: true },
        null,
        "allActive"
      ).map((r) => r.id)
    ).toEqual(["act-1"]);
  });

  it("maps the 5 real backend businessStatus values cleanly without falling back to 审批中", () => {
    const cases = [
      {
        status: "returned_for_revision",
        expectedLabel: "已退回待修改",
        expectedTheme: "danger",
        expectedRejected: true
      },
      {
        status: "needs_supplement",
        expectedLabel: "待补充材料",
        expectedTheme: "danger",
        expectedRejected: true
      },
      {
        status: "pending_cashier",
        expectedLabel: "待出纳办理",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "pending_receipt",
        expectedLabel: "待确认收款",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "seal_approved_pending_archive",
        expectedLabel: "已批用章待归档",
        expectedTheme: "warning",
        expectedRejected: false
      }
    ] as const;

    for (const c of cases) {
      expect(approvalStatusLabel(c.status)).toBe(c.expectedLabel);
      expect(approvalStatusLabel(c.status)).not.toBe("审批中");
      expect(approvalResultLabel(c.status, null)).toBe(c.expectedLabel);
      expect(approvalStatusTheme(c.status, null)).toBe(c.expectedTheme);
      expect(isRejectedWorkItem(item({ businessStatus: c.status }))).toBe(c.expectedRejected);

      const workRow = workItemToApprovalCenterRow(
        item({ id: `approval:${c.status}`, businessStatus: c.status })
      );
      expect(workRow.statusLabel).toBe(c.expectedLabel);
      expect(workRow.statusTheme).toBe(c.expectedTheme);
      expect(workRow.isRejected).toBe(c.expectedRejected);

      const progressRow = approvalProgressToApprovalCenterRow(
        progressItem({ id: `prog-${c.status}`, status: c.status, resultLabel: null })
      );
      expect(progressRow.statusLabel).toBe(c.expectedLabel);
      expect(progressRow.statusTheme).toBe(c.expectedTheme);
      expect(progressRow.isRejected).toBe(c.expectedRejected);
    }
  });

  it("maps the 6 P1-3 backend businessStatus values cleanly without falling back to 审批中 and keeps abandoned/voided neutral grey", () => {
    const cases = [
      {
        status: "rejected_held",
        expectedLabel: "已驳回待处理",
        expectedTheme: "danger",
        expectedRejected: true
      },
      {
        status: "approved_pending_archive",
        expectedLabel: "已审批待归档",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "archive_pending",
        expectedLabel: "待归档",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "attested",
        expectedLabel: "已核实待复核",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "drafts_generated",
        expectedLabel: "已生成草稿待确认",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "partially_activated",
        expectedLabel: "部分生效待复核",
        expectedTheme: "warning",
        expectedRejected: false
      },
      {
        status: "abandoned",
        expectedLabel: "已放弃",
        expectedTheme: "default",
        expectedRejected: false
      },
      {
        status: "voided",
        expectedLabel: "已作废",
        expectedTheme: "default",
        expectedRejected: false
      },
      {
        status: "cancelled",
        expectedLabel: "已作废",
        expectedTheme: "default",
        expectedRejected: false
      },
      {
        status: "canceled",
        expectedLabel: "已作废",
        expectedTheme: "default",
        expectedRejected: false
      }
    ] as const;

    for (const c of cases) {
      expect(approvalStatusLabel(c.status)).toBe(c.expectedLabel);
      expect(approvalStatusLabel(c.status)).not.toBe("审批中");
      expect(approvalResultLabel(c.status, null)).toBe(c.expectedLabel);
      expect(approvalStatusTheme(c.status, null)).toBe(c.expectedTheme);
      expect(isRejectedWorkItem(item({ businessStatus: c.status }))).toBe(c.expectedRejected);

      const workRow = workItemToApprovalCenterRow(
        item({ id: `approval:${c.status}`, businessStatus: c.status })
      );
      expect(workRow.statusLabel).toBe(c.expectedLabel);
      expect(workRow.statusTheme).toBe(c.expectedTheme);
      expect(workRow.isRejected).toBe(c.expectedRejected);

      const progressRow = approvalProgressToApprovalCenterRow(
        progressItem({ id: `prog-${c.status}`, status: c.status, resultLabel: null })
      );
      expect(progressRow.statusLabel).toBe(c.expectedLabel);
      expect(progressRow.statusTheme).toBe(c.expectedTheme);
      expect(progressRow.isRejected).toBe(c.expectedRejected);
    }
  });

  it("prefers direct boolean canWithdraw from GET /me/work-items past 30 rows and detects unresolved fallback rows", () => {
    const directTrueRow = workItemToApprovalCenterRow(
      item({
        id: "started:approval:inst-35",
        businessType: "expense_claim",
        businessId: "ec-35",
        canHandle: false,
        canWithdraw: true,
        withdrawHint: "撤回后将释放关联单据"
      })
    );
    const directFalseRow = workItemToApprovalCenterRow(
      item({
        id: "approval:inst-36",
        businessType: "payment_request",
        businessId: "pay-36",
        canHandle: false,
        canWithdraw: false
      })
    );
    const fallbackRow = workItemToApprovalCenterRow(
      item({
        id: "approval:inst-37",
        businessType: "settlement",
        businessId: "set-37",
        canHandle: false
      })
    );

    expect(directTrueRow.progressInstanceId).toBe("inst-35");
    expect(directTrueRow.canWithdraw).toBe(true);
    expect(directTrueRow.withdrawHint).toBe("撤回后将释放关联单据");
    expect(directFalseRow.canWithdraw).toBe(false);
    expect(fallbackRow.canWithdraw).toBeUndefined();

    // Direct boolean rows work even when progressItems is empty (e.g. item 35 past page 1)
    const enrichedEmpty = enrichStartedByMeRowsWithWithdraw([directTrueRow, directFalseRow], []);
    expect(enrichedEmpty[0]?.canWithdraw).toBe(true);
    expect(enrichedEmpty[1]?.canWithdraw).toBe(false);
    expect(hasUnresolvedStartedByMeWithdrawRows([directTrueRow, directFalseRow], [])).toBe(false);

    // Direct boolean false wins even if progressItems has a conflicting canWithdraw=true
    const enrichedOverride = enrichStartedByMeRowsWithWithdraw(
      [directFalseRow],
      [progressItem({ id: "inst-36", businessType: "payment_request", businessId: "pay-36", canWithdraw: true })]
    );
    expect(enrichedOverride[0]?.canWithdraw).toBe(false);

    // Fallback row without boolean canWithdraw requires paging when missing from page 1
    expect(hasUnresolvedStartedByMeWithdrawRows([directTrueRow, fallbackRow], [])).toBe(true);
    const page2Progress = [
      progressItem({ id: "inst-37", businessType: "settlement", businessId: "set-37", canWithdraw: true })
    ];
    expect(hasUnresolvedStartedByMeWithdrawRows([directTrueRow, fallbackRow], page2Progress)).toBe(false);
    const enrichedFallback = enrichStartedByMeRowsWithWithdraw([fallbackRow], page2Progress);
    expect(enrichedFallback[0]?.canWithdraw).toBe(true);

    // Direct canWithdraw=true without progressInstanceId (e.g. company-transfer-started:ct-35) still resolves via progressItems
    const transferWithoutInstanceId = workItemToApprovalCenterRow(
      item({
        id: "company-transfer-started:ct-35",
        businessType: "company_transfer",
        businessId: "ct-35",
        canHandle: false,
        canWithdraw: true
      })
    );
    expect(transferWithoutInstanceId.progressInstanceId).toBeUndefined();
    expect(hasUnresolvedStartedByMeWithdrawRows([transferWithoutInstanceId], [])).toBe(true);
    const transferProgress = [
      progressItem({ id: "inst-ct-35", businessType: "company_transfer", businessId: "ct-35", canWithdraw: true })
    ];
    expect(hasUnresolvedStartedByMeWithdrawRows([transferWithoutInstanceId], transferProgress)).toBe(false);
    const enrichedTransfer = enrichStartedByMeRowsWithWithdraw([transferWithoutInstanceId], transferProgress);
    expect(enrichedTransfer[0]?.progressInstanceId).toBe("inst-ct-35");
    expect(enrichedTransfer[0]?.canWithdraw).toBe(true);
  });
});
