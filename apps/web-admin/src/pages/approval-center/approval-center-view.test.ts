import { describe, expect, it } from "vitest";
import type { WorkItemReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";
import {
  approvalActionGroupFilterOptions,
  approvalActionGroupTag,
  approvalCenterTabCount,
  approvalCenterTabs,
  approvalStatusLabel,
  countApprovalActionGroups,
  readApprovalCenterQuery,
  approvalItemSummary,
  filterApprovalItems,
  isRejectedWorkItem,
  overdueBadgeText,
  paginateApprovalItems,
  parallelCompletionText,
  emptyApprovalCenterFilters
} from "./approval-center-view";

function item(overrides: Partial<WorkItemReadModel> = {}): WorkItemReadModel {
  return {
    id: "approval:instance-1",
    type: "approval",
    title: "付款审批：钢材采购合同",
    projectName: "一号项目",
    businessCode: "FK-001",
    amountText: "¥1,200.00",
    currentNode: "财务主管",
    stayedText: "已停留 2 小时",
    nextAction: "处理当前审批",
    targetPath: "/付款管理/FK-001",
    tone: "warning",
    applicantName: "张三",
    businessStatus: "in_progress",
    overdue: false,
    canHandle: true,
    actionGroup: "approval",
    parallelCompletion: { completed: 2, total: 5 },
    ...overrides
  };
}

describe("审批中心四视图与筛选", () => {
  it("固定四个视图，委托并入待审批且逾期不是独立视图", () => {
    expect(approvalCenterTabs.map(tab => tab.key)).toEqual(["pendingApproval", "startedByMe", "participated", "viewable"]);
    expect(approvalCenterTabs.some(tab => tab.key === ("delegatedToMe" as never))).toBe(false);
    expect(approvalCenterTabs.some(tab => tab.key === ("overdueReminder" as never))).toBe(false);
  });

  it("按项目、发起人、状态、关键词、逾期和办理类型快速筛选", () => {
    const items = [
      item(),
      item({
        id: "approval:instance-2",
        title: "结算审批：劳务分包",
        businessCode: "JS-002",
        applicantName: "李四",
        businessStatus: "approval_pending",
        overdue: true,
        projectName: "二号项目",
        actionGroup: "approval"
      }),
      item({
        id: "review:settlement-3",
        type: "archive",
        title: "已签合同结算复核",
        businessCode: "JS-003",
        applicantName: "王五",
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
      .toEqual(["approval:instance-2"]);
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
  });

  it("摘要显示主要事项、对象/金额和并联完成数", () => {
    const summary = approvalItemSummary(item());
    expect(summary).toEqual({ title: "付款审批：钢材采购合同", object: "一号项目 · FK-001", amount: "¥1,200.00", current: "财务主管" });
    expect(parallelCompletionText(item())).toBe("并联完成 2/5");
    expect(parallelCompletionText(item({ parallelCompletion: undefined }))).toBe("");
  });

  it("从 query 恢复视图与筛选，未知视图与类型回落到默认值", () => {
    expect(
      readApprovalCenterQuery({
        view: "startedByMe",
        keyword: "钢材",
        project: "一号项目",
        status: "in_progress",
        applicant: "张三",
        overdue: "1",
        actionGroup: "review"
      })
    ).toEqual({
      view: "startedByMe",
      filters: {
        keyword: "钢材",
        projectName: "一号项目",
        applicantName: "张三",
        status: "in_progress",
        overdueOnly: true,
        actionGroup: "review"
      }
    });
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

  it("标签页数量优先使用未截断的 approvalCenterMeta 并回退到数组全长", () => {
    const model: WorkItemsReadModel = {
      generatedAt: "2026-12-14T00:00:00.000Z",
      visibleProjectCount: 2,
      queues: { pending: [], blocked: [], started: [], drafts: [] },
      approvalCenter: {
        pendingApproval: [item({ id: "a-1" })],
        startedByMe: [item({ id: "s-1" }), item({ id: "s-2" })],
        handledByMe: []
      },
      approvalCenterMeta: {
        pendingApprovalTotal: 47,
        startedByMeTotal: 35,
        handledByMeTotal: 10
      }
    };

    expect(approvalCenterTabCount(model, "pendingApproval")).toBe(47);
    expect(approvalCenterTabCount(model, "startedByMe")).toBe(35);
    expect(approvalCenterTabCount(model, "participated")).toBeUndefined();
    expect(approvalCenterTabCount(model, "viewable")).toBeUndefined();

    const withoutMeta = { ...model, approvalCenterMeta: undefined };
    expect(approvalCenterTabCount(withoutMeta, "pendingApproval")).toBe(1);
    expect(approvalCenterTabCount(withoutMeta, "startedByMe")).toBe(2);
  });
});
