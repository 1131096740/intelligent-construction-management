import { describe, expect, it } from "vitest";
import { useTablePreferences } from "../../app/use-table-preferences";
import {
  HOME_DEFAULT_VISIBLE_LIMIT,
  HOME_WORK_ITEM_COLUMNS,
  HOME_WORK_ITEM_SORT_OPTIONS,
  actionGroupLabel,
  buildHomeActionGroupChips,
  buildMobileHomeHeroSummary,
  classifySignedUploadWorkItem,
  defaultHomeWorkItemSortForQueue,
  formatWorkItemHandlerDisplay,
  formatWorkItemSubmittedAt,
  hasOpenWorkbenchItems,
  hasOpenWorkItems,
  hasWorkbenchPermissionData,
  hasWorkItemPermissionData,
  emptyHomeWorkItemFilters,
  filterAndSortHomeWorkItemRows,
  homeQueueTruncationNotice,
  homeWorkItemQuery,
  homeWorkItemSortToTableSort,
  inferUserFormDraftFormKeyFromWorkItem,
  parseStayedMinutes,
  readHomeWorkItemQuery,
  resolveDeletableUserFormDraftId,
  resolveEffectiveHomeWorkItemSort,
  resolveHomeWorkItemActionLabel,
  sliceHomeVisibleRows,
  tableSortToHomeWorkItemSort,
  toHomeActionGroups,
  toHomeWorkItemRows,
  toWorkbenchCards,
  toWorkbenchQueues,
  toWorkItemQueues,
  workItemBusinessTypeLabel
} from "./home.config";
import type { WorkbenchSummaryReadModel, WorkItemsReadModel } from "../../api/core-flow-read.api";

describe("home workbench card helpers", () => {
  const summary: WorkbenchSummaryReadModel = {
    generatedAt: "2026-07-03T10:00:00.000Z",
    visibleProjectCount: 1,
    cards: [
      {
        id: "contract_takeover_todo",
        title: "待接管合同",
        count: 3,
        description: "历史合同草稿或待补充资料，需要补录后提交复核。",
        targetPath: "/历史合同接管",
        actionText: "去接管",
        tone: "primary"
      },
      {
        id: "approved_pending_payment",
        title: "已批待付款",
        count: 1,
        description: "付款审批已通过，等待出纳登记实付和凭证。",
        targetPath: "/付款管理",
        actionText: "去付款",
        tone: "warning"
      }
    ]
  };

  it("renders Chinese card titles and counts from backend summary", () => {
    const cards = toWorkbenchCards(summary);

    expect(cards.map((card) => [card.title, card.countText, card.toneClass])).toEqual([
      ["待接管合同", "3", "tone-primary"],
      ["已批待付款", "1", "tone-warning"]
    ]);
    expect(hasOpenWorkbenchItems(cards)).toBe(true);
  });

  it("keeps backend jump links intact", () => {
    expect(toWorkbenchCards(summary).map((card) => card.targetPath)).toEqual([
      "/历史合同接管",
      "/付款管理"
    ]);
  });

  it("treats all-zero cards as a no-open-item state", () => {
    const cards = toWorkbenchCards({
      ...summary,
      cards: summary.cards.map((card) => ({ ...card, count: 0 }))
    });

    expect(hasWorkbenchPermissionData({ ...summary, cards })).toBe(true);
    expect(hasOpenWorkbenchItems(cards)).toBe(false);
  });

  it("treats empty card data as no visible business permission", () => {
    const emptySummary = { ...summary, cards: [] };

    expect(toWorkbenchCards(emptySummary)).toEqual([]);
    expect(hasWorkbenchPermissionData(emptySummary)).toBe(false);
  });

  it("groups summary cards into pending, blocked and started queues", () => {
    const queues = toWorkbenchQueues({
      ...summary,
      cards: [
        ...summary.cards,
        {
          id: "payment_blocked",
          title: "付款阻塞风险",
          count: 2,
          description: "付款容量不足或资料缺失。",
          targetPath: "/付款管理",
          actionText: "查看风险",
          tone: "danger"
        }
      ]
    });

    expect(queues.map((queue) => queue.title)).toEqual([
      "待我处理",
      "阻塞事项",
      "我发起的进行中"
    ]);
    expect(queues[0].cards.map((card) => card.id)).toEqual([
      "contract_takeover_todo",
      "approved_pending_payment"
    ]);
    expect(queues[1].cards.map((card) => card.id)).toEqual(["payment_blocked"]);
    expect(queues[2].cards).toEqual([]);
  });

  it("maps real work items into the three workbench queues", () => {
    const workItems: WorkItemsReadModel = {
      generatedAt: "2026-07-07T10:00:00.000Z",
      visibleProjectCount: 1,
      queues: {
        pending: [
          {
            id: "approval:1",
            type: "approval",
            title: "付款审批：测试合同",
            projectName: "测试项目",
            businessCode: "FK-001",
            amountText: "¥1,000.00",
            currentNode: "董事长/总经理任一人审批",
            stayedText: "已停留 2 小时",
            nextAction: "处理当前审批",
            targetPath: "/付款管理/FK-001",
            tone: "warning"
          }
        ],
        blocked: [],
        started: [],
        drafts: []
      },
      approvalCenter: {
        pendingApproval: [],
        startedByMe: [],
        handledByMe: []
      }
    };

    const queues = toWorkItemQueues(workItems);

    expect(hasWorkItemPermissionData(workItems)).toBe(true);
    expect(hasOpenWorkItems(queues)).toBe(true);
    expect(queues[0].items[0]).toMatchObject({
      id: "approval:1",
      toneClass: "tone-warning",
      targetPath: "/付款管理/FK-001"
    });
  });

  it("keeps saved drafts in an independent queue without counting them as pending", () => {
    const queues = toWorkItemQueues(workItemsFixture());
    const rows = toHomeWorkItemRows(queues);

    expect(queues.map((queue) => queue.title)).toEqual([
      "待我处理",
      "阻塞事项",
      "我发起的进行中",
      "我的草稿"
    ]);
    expect(queues[0].items.map((item) => item.id)).not.toContain("takeover:draft-1");
    expect(queues[3].items.map((item) => item.id)).toEqual(["takeover:draft-1"]);
    expect(rows.find((row) => row.id === "takeover:draft-1")).toMatchObject({
      queueId: "drafts",
      statusLabel: "草稿",
      statusTone: "default"
    });
    expect(queues[0].tabLabel).toBe("待我处理 2");
  });

  it("uses the server draft total when the returned draft queue is truncated", () => {
    const workItems = workItemsFixture();
    workItems.queueMeta = {
      pending: { total: 2, returned: 2, truncated: false },
      blocked: { total: 1, returned: 1, truncated: false },
      started: { total: 1, returned: 1, truncated: false },
      drafts: { total: 42, returned: 1, truncated: true }
    };

    const queues = toWorkItemQueues(workItems);

    expect(queues[3]).toMatchObject({ total: 42, truncated: true });
    expect(queues[3].tabLabel).toBe("我的草稿 42");
  });

  it("uses actual business type for procurement and expense approvals", () => {
    const data = workItemsFixture();
    data.queues.pending[0] = { ...data.queues.pending[0]!, businessType: "general_procurement" };
    data.queues.pending[1] = { ...data.queues.pending[1]!, businessType: "expense_claim" };
    const rows = toHomeWorkItemRows(toWorkItemQueues(data));
    expect(rows.filter((row) => row.queueId === "pending").map((row) => row.businessTypeLabel))
      .toEqual(["综合采购审批", "费用申请审批"]);
  });

  it("filters work items by project, business type, status and keyword", () => {
    const rows = toHomeWorkItemRows(toWorkItemQueues(workItemsFixture()));

    expect(
      filterAndSortHomeWorkItemRows(rows, {
        ...emptyHomeWorkItemFilters(),
        project: "项目甲",
        businessType: "付款审批",
        status: "超时",
        keyword: "FK-002"
      }).map((row) => row.id)
    ).toEqual(["approval:overdue"]);
  });

  it("supports blocker, overdue, amount-asc/desc and staying-time sorting", () => {
    const rows = toHomeWorkItemRows(toWorkItemQueues(workItemsFixture()));

    expect(filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), sort: "blocker" })[0].id)
      .toBe("blocker:1");
    expect(filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), sort: "overdue" })[0].id)
      .toBe("approval:overdue");
    expect(filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), sort: "amount_desc" })[0].id)
      .toBe("approval:overdue");
    expect(filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), sort: "amount_asc" })[0].id)
      .toBe("approval:1");
    expect(filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), sort: "stayed" })[0].id)
      .toBe("blocker:1");
  });
});

function workItemsFixture(): WorkItemsReadModel {
  const base = {
    type: "approval" as const,
    projectName: "项目甲",
    businessCode: "FK-001",
    businessType: "payment",
    amountText: "¥1,000.00",
    currentNode: "财务审批",
    stayedText: "已停留 2 小时",
    nextAction: "处理付款审批",
    targetPath: "/付款管理/FK-001",
    tone: "warning" as const
  };

  return {
    generatedAt: "2026-07-14T08:00:00.000Z",
    visibleProjectCount: 2,
    queues: {
      pending: [
        { ...base, id: "approval:1", title: "付款审批" },
        {
          ...base,
          id: "approval:overdue",
          title: "付款审批已超时",
          businessCode: "FK-002",
          amountText: "¥500,000.00",
          stayedText: "已停留 3 天",
          tone: "danger"
        }
      ],
      blocked: [
        {
          ...base,
          id: "blocker:1",
          type: "blocker",
          title: "付款资料阻塞",
          businessCode: "FK-003",
          amountText: "¥20,000.00",
          stayedText: "已停留 5 天",
          tone: "danger"
        }
      ],
      started: [
        {
          ...base,
          id: "started:1",
          title: "我发起的付款",
          businessCode: "FK-004",
          amountText: "¥5,000.00",
          stayedText: "已停留 1 小时",
          tone: "default"
        }
      ],
      drafts: [
        {
          ...base,
          id: "takeover:draft-1",
          type: "contract_takeover",
          title: "历史合同草稿",
          businessCode: "LS-001",
          currentNode: "草稿填写",
          nextAction: "继续补录后提交复核",
          tone: "default"
        }
      ]
    },
    approvalCenter: {
      pendingApproval: [],
      startedByMe: [],
      handledByMe: []
    }
  };
}

describe("draft aging labels", () => {
  it("marks 31-day and 91-day drafts without changing their lifecycle identity", () => {
    const model = workItemsFixture();
    model.queues.drafts = [
      { ...model.queues.drafts[0]!, id: "draft-long", agingStatus: "long_running", ageDays: 31 },
      { ...model.queues.drafts[0]!, id: "draft-stale", agingStatus: "stale", ageDays: 91 }
    ];

    const rows = toHomeWorkItemRows(toWorkItemQueues(model));
    expect(rows.filter((row) => row.queueId === "drafts").map((row) => ({
      id: row.id,
      statusLabel: row.statusLabel,
      statusTone: row.statusTone
    }))).toEqual([
      { id: "draft-long", statusLabel: "长期未处理", statusTone: "warning" },
      { id: "draft-stale", statusLabel: "90天以上草稿", statusTone: "warning" }
    ]);
  });
});

describe("home action groups and list state", () => {
  const pendingItems = [
    {
      id: "approval:1",
      type: "approval" as const,
      title: "钢材采购合同审批",
      projectName: "一号项目",
      businessCode: "HT-001",
      amountText: "¥100.00",
      currentNode: "项目经理审批",
      stayedText: "2 小时",
      nextAction: "去审批",
      targetPath: "/合同管理/HT-001",
      tone: "warning" as const,
      actionGroup: "approval" as const
    },
    {
      id: "approval:2",
      type: "approval" as const,
      title: "结算审批",
      projectName: "二号项目",
      businessCode: "JS-002",
      amountText: "¥200.00",
      currentNode: "预算主管审批",
      stayedText: "1 天",
      nextAction: "去审批",
      targetPath: "/结算管理/JS-002",
      tone: "warning" as const,
      actionGroup: "approval" as const
    },
    {
      id: "payment-execution:1",
      type: "payment_execution" as const,
      title: "登记实际付款",
      projectName: "一号项目",
      businessCode: "FK-001",
      amountText: "¥50.00",
      currentNode: "财务登记",
      stayedText: "3 小时",
      nextAction: "登记实付",
      targetPath: "/付款管理/FK-001",
      tone: "warning" as const,
      actionGroup: "payment" as const
    }
  ];
  const workItems: WorkItemsReadModel = {
    generatedAt: "2026-11-23T10:00:00.000Z",
    visibleProjectCount: 2,
    queues: { pending: pendingItems, blocked: [], started: [], drafts: [] },
    queueMeta: {
      pending: { total: 3, returned: 3, truncated: false },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    },
    approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [] },
    groups: [
      {
        key: "approval" as const,
        title: "待审批",
        description: "等待你当前岗位审批或同意的单据。",
        count: 4,
        targetPath: "/审批中心?view=pendingApproval",
        items: [pendingItems[0], pendingItems[1]]
      },
      {
        key: "payment" as const,
        title: "待付款",
        description: "已批准待实付，等你登记付款与凭证。",
        count: 1,
        targetPath: "/付款管理",
        items: [pendingItems[2]]
      }
    ]
  };

  it("projects backend action groups into cards with counts, summaries and deep links", () => {
    const cards = toHomeActionGroups(workItems);
    expect(cards.map((card) => [card.key, card.title, card.count])).toEqual([
      ["approval", "待审批", 4],
      ["payment", "待付款", 1]
    ]);
    expect(cards[0].items.map((item) => item.title)).toEqual([
      "钢材采购合同审批",
      "结算审批"
    ]);
    expect(cards[0].items[0].meta).toBe("一号项目 · HT-001");
    expect(cards[0].items[0].targetPath).toBe("/合同管理/HT-001");
    expect(cards[0].targetPath).toBe("/审批中心?view=pendingApproval");
    expect(cards[0].countText).toBe("4");
  });

  it("degrades to the four queues when the backend omits groups", () => {
    expect(toHomeActionGroups({ ...workItems, groups: undefined })).toEqual([]);
    const queues = toWorkItemQueues(workItems);
    expect(queues.map((queue) => queue.id)).toEqual(["pending", "blocked", "started", "drafts"]);
  });

  it("filters the work list by action group without losing other filters", () => {
    const rows = toHomeWorkItemRows(toWorkItemQueues(workItems));
    const filters = { ...emptyHomeWorkItemFilters(), group: "approval" };
    // 默认按提交时间排序；两条均无 submittedAt 且紧急度相同时保持后端原始顺序。
    expect(filterAndSortHomeWorkItemRows(rows, filters, "pending").map((row) => row.id)).toEqual([
      "approval:1",
      "approval:2"
    ]);
    expect(
      filterAndSortHomeWorkItemRows(rows, { ...filters, group: "payment" }, "pending").map((row) => row.id)
    ).toEqual(["payment-execution:1"]);
  });

  it("builds action-group quick filter chips in canonical order, falls back to pending rows when groups omitted, and preserves selected zero-count group", () => {
    const rows = toHomeWorkItemRows(toWorkItemQueues(workItems));
    expect(buildHomeActionGroupChips(workItems, rows)).toEqual([
      { key: "", label: "全部", count: 3 },
      { key: "approval", label: "待审批", count: 4 },
      { key: "payment", label: "待付款", count: 1 }
    ]);

    expect(buildHomeActionGroupChips({ ...workItems, groups: undefined }, rows)).toEqual([
      { key: "", label: "全部", count: 3 },
      { key: "approval", label: "待审批", count: 2 },
      { key: "payment", label: "待付款", count: 1 }
    ]);

    expect(buildHomeActionGroupChips(workItems, rows, "supplement")).toEqual([
      { key: "", label: "全部", count: 3 },
      { key: "approval", label: "待审批", count: 4 },
      { key: "payment", label: "待付款", count: 1 },
      { key: "supplement", label: "待补资料", count: 0 }
    ]);

    expect(
      buildHomeActionGroupChips(
        {
          ...workItems,
          queues: { pending: [], blocked: [], started: [], drafts: [] },
          queueMeta: {
            pending: { total: 0, returned: 0, truncated: false },
            blocked: { total: 0, returned: 0, truncated: false },
            started: { total: 0, returned: 0, truncated: false },
            drafts: { total: 0, returned: 0, truncated: false }
          },
          groups: []
        },
        []
      )
    ).toEqual([]);

    expect(actionGroupLabel("supplement")).toBe("待补资料");
    expect(actionGroupLabel("")).toBe("全部");
  });

  it("ignores pending action-group filter when viewing non-pending queues so drafts/started are not falsely emptied", () => {
    const draftModel: WorkItemsReadModel = {
      ...workItems,
      queues: {
        ...workItems.queues,
        drafts: [
          {
            id: "draft:1",
            type: "draft",
            title: "报销草稿",
            projectName: "一号项目",
            businessCode: "BX-DRAFT-1",
            amountText: "¥100.00",
            currentNode: "草稿",
            stayedText: "10 分钟",
            nextAction: "继续填写",
            targetPath: "/费用与报销/draft-1/修改草稿",
            tone: "default"
          }
        ]
      }
    };
    const draftRows = toHomeWorkItemRows(toWorkItemQueues(draftModel)).filter(
      (row) => row.queueId === "drafts"
    );
    expect(
      filterAndSortHomeWorkItemRows(
        draftRows,
        { ...emptyHomeWorkItemFilters(), group: "supplement" },
        "drafts"
      ).map((row) => row.id)
    ).toEqual(["draft:1"]);
  });

  it("round-trips queue, filters and group through the route query so back navigation keeps them", () => {
    const state = readHomeWorkItemQuery({
      queue: "drafts",
      project: "一号项目",
      businessType: "合同审批",
      status: "待处理",
      keyword: "钢材",
      sort: "overdue",
      group: "approval",
      stale: "1"
    });
    expect(state).toEqual({
      queue: "drafts",
      filters: {
        project: "一号项目",
        businessType: "合同审批",
        status: "待处理",
        keyword: "钢材",
        sort: "overdue",
        group: "approval",
        paymentPriority: ""
      },
      showStaleDrafts: true
    });
    expect(homeWorkItemQuery(state)).toEqual({
      queue: "drafts",
      project: "一号项目",
      businessType: "合同审批",
      status: "待处理",
      keyword: "钢材",
      sort: "overdue",
      group: "approval",
      stale: "1"
    });
  });

  it("ignores invalid queue and sort values from the query and maps legacy sort=amount", () => {
    const state = readHomeWorkItemQuery({ queue: "unknown", sort: "nonsense", stale: "0" });
    expect(state.queue).toBe("pending");
    expect(state.filters.sort).toBe("default");
    expect(state.showStaleDrafts).toBe(false);
    expect(homeWorkItemQuery(state)).toEqual({});

    const legacyAmount = readHomeWorkItemQuery({ sort: "amount" });
    expect(legacyAmount.filters.sort).toBe("amount_desc");
  });
});

describe("unified user form drafts in home drafts queue", () => {
  it("labels all 6 unified UserFormDraft types accurately and preserves ?draftId= targetPath", () => {
    const model = workItemsFixture();
    model.queues.drafts = [
      {
        id: "user_form_draft:d-1",
        type: "draft",
        title: "一号项目 · 项目现金回流",
        projectName: "一号项目",
        businessCode: "草稿",
        businessType: "user_form_draft",
        businessId: "d-1",
        amountText: "¥50,000.00",
        currentNode: "草稿填写",
        stayedText: "10 分钟前更新",
        nextAction: "继续填写",
        targetPath: "/资金账户/项目现金回流/新建?draftId=d-1",
        tone: "default"
      },
      {
        id: "user_form_draft:d-2",
        type: "draft",
        title: "二号项目 · 线下已付补录",
        projectName: "二号项目",
        businessCode: "草稿",
        businessType: "offline_paid_backfill",
        businessId: "d-2",
        amountText: "¥80,000.00",
        currentNode: "草稿填写",
        stayedText: "32 天未处理",
        nextAction: "继续填写",
        targetPath: "/线下已付补录/新建?draftId=d-2",
        tone: "warning",
        agingStatus: "long_running",
        ageDays: 32
      },
      {
        id: "user_form_draft:d-3",
        type: "draft",
        title: "三号项目 · 付款申请",
        projectName: "三号项目",
        businessCode: "草稿",
        businessType: "user_form_draft",
        businessId: "d-3",
        amountText: "¥120,000.00",
        currentNode: "草稿填写",
        stayedText: "95 天未处理",
        nextAction: "继续填写",
        targetPath: "/付款工作台?draftId=d-3",
        tone: "warning",
        agingStatus: "stale",
        ageDays: 95
      }
    ];

    const rows = toHomeWorkItemRows(toWorkItemQueues(model)).filter((row) => row.queueId === "drafts");
    expect(rows.map((row) => ({
      id: row.id,
      businessTypeLabel: row.businessTypeLabel,
      statusLabel: row.statusLabel,
      targetPath: row.targetPath,
      deletableId: resolveDeletableUserFormDraftId(row),
      formKey: inferUserFormDraftFormKeyFromWorkItem(row)
    }))).toEqual([
      {
        id: "user_form_draft:d-1",
        businessTypeLabel: "项目现金回流草稿",
        statusLabel: "草稿",
        targetPath: "/资金账户/项目现金回流/新建?draftId=d-1",
        deletableId: "d-1",
        formKey: "fund_cash_return"
      },
      {
        id: "user_form_draft:d-2",
        businessTypeLabel: "线下已付补录草稿",
        statusLabel: "长期未处理",
        targetPath: "/线下已付补录/新建?draftId=d-2",
        deletableId: "d-2",
        formKey: "offline_paid_backfill"
      },
      {
        id: "user_form_draft:d-3",
        businessTypeLabel: "付款申请草稿",
        statusLabel: "90天以上草稿",
        targetPath: "/付款工作台?draftId=d-3",
        deletableId: "d-3",
        formKey: "payment_request"
      }
    ]);

    // Legacy takeover drafts are not treated as UserFormDraft deletions
    const legacyDraft = workItemsFixture().queues.drafts[0]!;
    expect(resolveDeletableUserFormDraftId(legacyDraft)).toBeNull();

    // Also supports hyphenated backend prefix user-form-draft:<id>
    expect(
      resolveDeletableUserFormDraftId({
        id: "user-form-draft:d-9",
        type: "draft",
        businessType: undefined,
        businessId: undefined,
        targetPath: "/付款工作台"
      })
    ).toBe("d-9");
  });
});

describe("untruncated pending queue display, truncation titles, and business type labels", () => {
  it("shows first 30 rows by default while allowing expansion and full-list action group filtering", () => {
    const model = workItemsFixture();
    const baseItem = model.queues.pending[0]!;
    model.queues.pending = Array.from({ length: 45 }, (_, index) => ({
      ...baseItem,
      id: `pending-${index + 1}`,
      title: `待办事项 ${index + 1}`,
      businessCode: `CODE-${index + 1}`,
      actionGroup: index >= 30 ? "review" : "approval"
    }));
    model.queueMeta = {
      pending: { total: 45, returned: 45, truncated: false },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    };

    const pendingRows = toHomeWorkItemRows(toWorkItemQueues(model)).filter(
      (row) => row.queueId === "pending"
    );

    expect(HOME_DEFAULT_VISIBLE_LIMIT).toBe(30);
    expect(sliceHomeVisibleRows(pendingRows, false)).toHaveLength(30);
    expect(sliceHomeVisibleRows(pendingRows, true)).toHaveLength(45);

    const reviewRows = filterAndSortHomeWorkItemRows(pendingRows, {
      ...emptyHomeWorkItemFilters(),
      group: "review"
    });
    expect(reviewRows).toHaveLength(15);
    expect(reviewRows.every((row) => row.actionGroup === "review")).toBe(true);
  });

  it("renders queue-specific truncation alert titles instead of hardcoding 草稿较多", () => {
    expect(
      homeQueueTruncationNotice({ id: "pending", total: 80, truncated: true, items: [] })
    ).toMatchObject({ title: "待办事项较多" });
    expect(
      homeQueueTruncationNotice({ id: "drafts", total: 80, truncated: true, items: [] })
    ).toMatchObject({ title: "草稿较多" });
    expect(
      homeQueueTruncationNotice({ id: "blocked", total: 40, truncated: true, items: [] })
    ).toMatchObject({ title: "阻塞事项较多" });
    expect(
      homeQueueTruncationNotice({ id: "started", total: 40, truncated: true, items: [] })
    ).toMatchObject({ title: "进行中事项较多" });
    expect(
      homeQueueTruncationNotice({ id: "pending", total: 40, truncated: false, items: [] })
    ).toBeNull();
  });

  it("provides clean Chinese labels for all newly wired business types", () => {
    const newBusinessTypes = [
      "contract_work_completion",
      "temporary_contract_advance",
      "temporary_contract_advance_expense_conversion",
      "external_contract_application",
      "registered_principal_return",
      "fund_account_balance_registration",
      "contract_seal",
      "signed_contract_settlement",
      "contract_signed_change",
      "employee_registration",
      "payment_execution_correction",
      "public_cash_handover",
      "operating_cost_attribution_confirmation",
      "company_transfer_correction",
      "registered_fund_transfer",
      "project_cash_return",
      "fund_advance_receipt",
      "outbound_loan",
      "outbound_loan_write_off",
      "outbound_loan_backfill",
      "outbound_loan_repayment",
      "loan_bilateral_offset",
      "non_operating_income",
      "offline_paid_backfill",
      "contract_economic_review",
      "upward_contract_amount_revision",
      "contract_bank_verification",
      "contract_proxy_execution",
      "upward_receipt_match",
      "project_upstream_fund_fact",
      "project_affiliate_contract_fact",
      "project_affiliate_settlement_fact",
      "project_affiliate_payment_fact",
      "project_affiliate_company_contract",
      "project_upstream_settlement",
      "project_owner_contract",
      "project_owner_contract_supplement",
      "project_construction_payment_correction",
      "contract_tax_fact_revision",
      "contract_takeover_batch",
      "contract_takeover_contract_facts",
      "contract_takeover_finance_facts",
      "contract_takeover_correction",
      "operating_takeover_batch",
      "company_history_expense_batch",
      "spot_procurement_abnormal_termination",
      "contract_business_template",
      "contract_layout_template",
      "standard_clause"
    ];

    for (const businessType of newBusinessTypes) {
      const label = workItemBusinessTypeLabel({
        type: "approval",
        businessType,
        targetPath: "/首页"
      });
      expect(label, `${businessType} should have a specific Chinese label`).not.toBe("审批待办");
      expect(label, `${businessType} should not fall back to 其他业务`).not.toBe("其他业务");
    }

    expect(
      workItemBusinessTypeLabel({
        type: "payment_execution",
        businessType: "outbound_loan",
        targetPath: "/借款总台账/对外出借/ol-1"
      })
    ).toBe("对外出借放款");
  });
});

describe("home workbench ledger table columns, proxy handler display, sorting and search", () => {
  it("defines 12 default visible columns in owner-approved order plus 3 hidden optional columns without ellipsis", () => {
    const defaultVisible = HOME_WORK_ITEM_COLUMNS.filter((col) => col.defaultVisible !== false);
    const hiddenOptional = HOME_WORK_ITEM_COLUMNS.filter((col) => col.defaultVisible === false);

    expect(defaultVisible.map((col) => col.key)).toEqual([
      "statusLabel",
      "businessTypeLabel",
      "summary",
      "projectName",
      "payeeName",
      "handlerName",
      "contractRelationshipLabel",
      "amountText",
      "businessCode",
      "submittedAt",
      "currentNode",
      "operation"
    ]);
    expect(hiddenOptional.map((col) => col.key)).toEqual([
      "applicantName",
      "title",
      "stayedText"
    ]);

    const byKey = new Map(HOME_WORK_ITEM_COLUMNS.map((col) => [col.key, col]));
    expect(byKey.get("businessTypeLabel")?.cellRole).toBe("short");
    expect(byKey.get("businessTypeLabel")?.defaultWidth).toBeGreaterThanOrEqual(136);
    expect(byKey.get("summary")?.cellRole).toBe("summary");
    expect(byKey.get("projectName")?.cellRole).toBe("full-name");
    expect(byKey.get("projectName")?.defaultWidth).toBeGreaterThanOrEqual(230);
    expect(byKey.get("projectName")?.defaultWidth).toBeLessThanOrEqual(260);
    expect(byKey.get("payeeName")?.cellRole).toBe("full-name");
    expect(byKey.get("handlerName")?.cellRole).toBe("short");
    expect(byKey.get("contractRelationshipLabel")?.cellRole).toBe("short");
    expect(byKey.get("amountText")).toMatchObject({ cellRole: "money", sortable: true });
    expect(byKey.get("businessCode")?.cellRole).toBe("code");
    expect(byKey.get("submittedAt")).toMatchObject({ cellRole: "time", sortable: true });
    expect(byKey.get("operation")).toMatchObject({
      required: true,
      fixed: "right",
      cellRole: "actions",
      resizable: false
    });
    expect(HOME_WORK_ITEM_COLUMNS.every((col) => col.ellipsis !== true)).toBe(true);
  });

  it("distinguishes proxy handler and applicant cleanly with fallback semantics", () => {
    expect(
      formatWorkItemHandlerDisplay({ handlerName: "李四", applicantName: "张三" })
    ).toEqual({
      handlerText: "李四",
      proxyApplicantNote: "申请人：张三"
    });

    expect(
      formatWorkItemHandlerDisplay({ handlerName: "张三", applicantName: "张三" })
    ).toEqual({
      handlerText: "张三",
      proxyApplicantNote: ""
    });

    expect(
      formatWorkItemHandlerDisplay({ handlerName: null, applicantName: "王五" })
    ).toEqual({
      handlerText: "王五",
      proxyApplicantNote: ""
    });

    expect(
      formatWorkItemHandlerDisplay({ handlerName: "", applicantName: null })
    ).toEqual({
      handlerText: "—",
      proxyApplicantNote: ""
    });
  });

  it("sorts pending/blocked by submittedAt ASC and started/drafts by submittedAt DESC with undated items at the bottom", () => {
    expect(defaultHomeWorkItemSortForQueue("pending")).toBe("submitted_asc");
    expect(defaultHomeWorkItemSortForQueue("blocked")).toBe("submitted_asc");
    expect(defaultHomeWorkItemSortForQueue("started")).toBe("submitted_desc");
    expect(defaultHomeWorkItemSortForQueue("drafts")).toBe("submitted_desc");

    const model = workItemsFixture();
    const base = model.queues.pending[0]!;
    model.queues.pending = [
      { ...base, id: "p-no-date", title: "无提交时间", submittedAt: null },
      { ...base, id: "p-late", title: "后提交", submittedAt: "2026-12-09T06:20:00.000Z" },
      { ...base, id: "p-early", title: "早提交", submittedAt: "2026-12-03T01:00:00.000Z" }
    ];
    model.queues.blocked = [
      { ...base, id: "b-no-date", type: "blocker", title: "阻塞无日期", submittedAt: undefined },
      { ...base, id: "b-late", type: "blocker", title: "阻塞后提交", submittedAt: "2026-12-08T08:00:00.000Z" },
      { ...base, id: "b-early", type: "blocker", title: "阻塞早提交", submittedAt: "2026-12-02T08:00:00.000Z" }
    ];
    model.queues.started = [
      { ...base, id: "s-no-date", title: "发起无日期", submittedAt: null },
      { ...base, id: "s-early", title: "发起早提交", submittedAt: "2026-12-01T08:00:00.000Z" },
      { ...base, id: "s-late", title: "发起后提交", submittedAt: "2026-12-10T08:00:00.000Z" }
    ];
    model.queues.drafts = [
      { ...base, id: "d-no-date", type: "draft", title: "草稿无日期", submittedAt: null },
      { ...base, id: "d-early", type: "draft", title: "草稿早提交", submittedAt: "2026-12-01T08:00:00.000Z" },
      { ...base, id: "d-late", type: "draft", title: "草稿后提交", submittedAt: "2026-12-11T08:00:00.000Z" }
    ];

    const allRows = toHomeWorkItemRows(toWorkItemQueues(model));
    const defaults = emptyHomeWorkItemFilters();

    expect(
      filterAndSortHomeWorkItemRows(
        allRows.filter((row) => row.queueId === "pending"),
        defaults,
        "pending"
      ).map((row) => row.id)
    ).toEqual(["p-early", "p-late", "p-no-date"]);

    expect(
      filterAndSortHomeWorkItemRows(
        allRows.filter((row) => row.queueId === "blocked"),
        defaults,
        "blocked"
      ).map((row) => row.id)
    ).toEqual(["b-early", "b-late", "b-no-date"]);

    expect(
      filterAndSortHomeWorkItemRows(
        allRows.filter((row) => row.queueId === "started"),
        defaults,
        "started"
      ).map((row) => row.id)
    ).toEqual(["s-late", "s-early", "s-no-date"]);

    expect(
      filterAndSortHomeWorkItemRows(
        allRows.filter((row) => row.queueId === "drafts"),
        defaults,
        "drafts"
      ).map((row) => row.id)
    ).toEqual(["d-late", "d-early", "d-no-date"]);
  });

  it("syncs header sort clicks and filter dropdown sort options without conflict", () => {
    expect(HOME_WORK_ITEM_SORT_OPTIONS.map((option) => option.value)).toContain("submitted_asc");
    expect(HOME_WORK_ITEM_SORT_OPTIONS.map((option) => option.value)).toContain("submitted_desc");

    expect(resolveEffectiveHomeWorkItemSort("default", "pending")).toBe("submitted_asc");
    expect(resolveEffectiveHomeWorkItemSort("default", "started")).toBe("submitted_desc");
    expect(homeWorkItemSortToTableSort("submitted_asc")).toEqual({ key: "submittedAt", direction: "asc" });
    expect(homeWorkItemSortToTableSort("amount_desc")).toEqual({ key: "amountText", direction: "desc" });
    expect(homeWorkItemSortToTableSort("blocker")).toBeNull();

    // Pending tab (default ASC): click submittedAt -> DESC; click again (clear) -> default (ASC)
    expect(
      tableSortToHomeWorkItemSort({ sortBy: "submittedAt", descending: true }, "pending", "submitted_asc")
    ).toBe("submitted_desc");
    expect(tableSortToHomeWorkItemSort(undefined, "pending", "submitted_desc")).toBe("default");

    // Started tab (default DESC): click submittedAt (TDesign clears DESC -> undefined) -> ASC; click again -> default (DESC)
    expect(tableSortToHomeWorkItemSort(undefined, "started", "submitted_desc")).toBe("submitted_asc");
    expect(
      tableSortToHomeWorkItemSort({ sortBy: "submittedAt", descending: true }, "started", "submitted_asc")
    ).toBe("default");

    // Amount header sort
    expect(
      tableSortToHomeWorkItemSort({ sortBy: "amountText", descending: false }, "pending", "submitted_asc")
    ).toBe("amount_asc");
    expect(
      tableSortToHomeWorkItemSort({ sortBy: "amountText", descending: true }, "pending", "amount_asc")
    ).toBe("amount_desc");
  });

  it("never misparses calendar dates such as 登记于 2026-12-01 as stay minutes", () => {
    expect(parseStayedMinutes("登记于 2026-12-01")).toBe(0);
    expect(parseStayedMinutes("登记于 2026年12月01日")).toBe(0);
    expect(parseStayedMinutes("2026/12/09 14:20")).toBe(0);
    expect(parseStayedMinutes("已停留 6 天")).toBe(6 * 24 * 60);
    expect(parseStayedMinutes("已停留 2 小时")).toBe(120);
    expect(parseStayedMinutes("10 分钟前更新")).toBe(10);
    expect(parseStayedMinutes("1 天 3 小时")).toBe(27 * 60);
    expect(parseStayedMinutes("")).toBe(0);
  });

  it("formats submittedAt in Beijing time, prefers summary over title, and searches summary/payee/handler/applicant", () => {
    expect(formatWorkItemSubmittedAt("2026-12-09T06:20:00.000Z")).toBe("2026-12-09 14:20");
    expect(formatWorkItemSubmittedAt(null)).toBe("");

    const model = workItemsFixture();
    const base = model.queues.pending[0]!;
    model.queues.pending = [
      {
        ...base,
        id: "item-rich",
        title: "费用申请审批：BX-009",
        summary: "项目现场临电电缆采购垫付报销",
        payeeName: "成都华源机电有限公司",
        handlerName: "赵敏",
        applicantName: "周芷若",
        submittedAt: "2026-12-09T06:20:00.000Z",
        stayedText: "已停留 6 天"
      },
      {
        ...base,
        id: "item-fallback",
        title: "无独立事由的付款审批",
        summary: null,
        payeeName: null,
        handlerName: null,
        applicantName: "张无忌",
        submittedAt: null,
        stayedText: "登记于 2026-12-01"
      },
      {
        ...base,
        id: "item-same-summary",
        title: "待复核历史合同",
        summary: " 待复核历史合同 ",
        payeeName: null,
        handlerName: null,
        applicantName: null,
        submittedAt: null,
        stayedText: ""
      }
    ];

    const rows = toHomeWorkItemRows(toWorkItemQueues(model)).filter((row) => row.queueId === "pending");
    const rich = rows.find((row) => row.id === "item-rich")!;
    const fallback = rows.find((row) => row.id === "item-fallback")!;
    const sameSummary = rows.find((row) => row.id === "item-same-summary")!;

    expect(rich.summaryText).toBe("项目现场临电电缆采购垫付报销");
    expect(rich.mobileSummaryText).toBe("项目现场临电电缆采购垫付报销");
    expect(rich.displayHandlerName).toBe("赵敏");
    expect(rich.proxyApplicantNote).toBe("申请人：周芷若");
    expect(rich.submittedAtText).toBe("2026-12-09 14:20");

    expect(fallback.summaryText).toBe("无独立事由的付款审批");
    expect(fallback.mobileSummaryText).toBe("");
    expect(fallback.displayHandlerName).toBe("张无忌");
    expect(fallback.proxyApplicantNote).toBe("");
    expect(fallback.submittedAtText).toBe("");
    expect(fallback.stayMinutes).toBe(0);

    expect(sameSummary.summaryText).toBe("待复核历史合同");
    expect(sameSummary.mobileSummaryText).toBe("");

    // Keyword searches across summary, payeeName, handlerName, and applicantName
    for (const keyword of ["临电电缆", "华源机电", "赵敏", "周芷若"]) {
      expect(
        filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), keyword }, "pending").map(
          (row) => row.id
        ),
        `keyword "${keyword}" should match item-rich`
      ).toEqual(["item-rich"]);
    }
    expect(
      filterAndSortHomeWorkItemRows(rows, { ...emptyHomeWorkItemFilters(), keyword: "张无忌" }, "pending").map(
        (row) => row.id
      )
    ).toEqual(["item-fallback"]);
  });

  it("integrates HOME_WORK_ITEM_COLUMNS with useTablePreferences (v2 key, 12 defaults, optional toggle & reset)", () => {
    const store = new Map<string, string>();
    const memoryStorage: Pick<Storage, "getItem" | "setItem"> = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      }
    };

    const prefs = useTablePreferences({
      pageId: "home-work-items",
      schemaVersion: 2,
      userId: () => "user-42",
      columns: HOME_WORK_ITEM_COLUMNS,
      storage: memoryStorage
    });

    expect(prefs.storageKey.value).toBe("jiangkong:web-admin:table:home-work-items:v2:user-42");
    expect(prefs.resolvedColumns.value).toHaveLength(12);
    expect(prefs.resolvedColumns.value.map((col) => col.colKey)).toEqual([
      "statusLabel",
      "businessTypeLabel",
      "summary",
      "projectName",
      "payeeName",
      "handlerName",
      "contractRelationshipLabel",
      "amountText",
      "businessCode",
      "submittedAt",
      "currentNode",
      "operation"
    ]);
    expect(prefs.resolvedColumns.value.every((col) => col.ellipsis === false)).toBe(true);
    expect(prefs.resolvedColumns.value.find((col) => col.colKey === "operation")).toMatchObject({
      fixed: "right",
      resizable: false
    });
    expect(prefs.resolvedColumns.value.find((col) => col.colKey === "submittedAt")?.sorter).toBe(true);
    expect(prefs.resolvedColumns.value.find((col) => col.colKey === "amountText")?.sorter).toBe(true);

    // Enabling optional columns and then resetting restores the 12 defaults
    prefs.setVisibleColumnKeys([...prefs.visibleColumnKeys.value, "applicantName", "title", "stayedText"]);
    expect(prefs.resolvedColumns.value).toHaveLength(15);
    prefs.resetPreferences();
    expect(prefs.resolvedColumns.value).toHaveLength(12);
  });

  it("ignores non-monetary text such as '共 15 条' and '第 2 次修订' when parsing amount risk values", async () => {
    const { parseAmountRiskValue } = await import("./home.config");
    expect(parseAmountRiskValue("共 15 条")).toBeNull();
    expect(parseAmountRiskValue("第 2 次修订")).toBeNull();
    expect(parseAmountRiskValue("V3")).toBeNull();
    expect(parseAmountRiskValue("2026-12-24")).toBeNull();
    expect(parseAmountRiskValue("¥12,345.67")).toBe(12345.67);
    expect(parseAmountRiskValue("-¥100.00")).toBe(-100);
    expect(parseAmountRiskValue("500元")).toBe(500);
    expect(parseAmountRiskValue("2.5万元")).toBe(25000);
    expect(parseAmountRiskValue("1200.50")).toBe(1200.5);
  });

  it("sorts urgent payments first and deferred payments last in pending queue default order, and supports priority filters", () => {
    const queues = toWorkItemQueues({
      generatedAt: "2026-12-29T08:00:00.000Z",
      visibleProjectCount: 1,
      queues: {
        pending: [
          {
            id: "pay-deferred-oldest",
            type: "payment_execution",
            actionGroup: "payment",
            title: "老单可暂缓",
            projectName: "测试项目",
            businessCode: "FY-001",
            businessType: "expense_claim",
            businessId: "ec-1",
            amountText: "¥100.00",
            currentNode: "财务登记实际付款",
            stayedText: "已停留 20 天",
            submittedAt: "2026-11-05T07:00:00.000Z",
            nextAction: "登记实际付款",
            targetPath: "/费用与报销工作台/ec-1",
            tone: "warning",
            paymentPriority: "deferred"
          },
          {
            id: "pay-normal-mid",
            type: "payment_execution",
            actionGroup: "payment",
            title: "普通付款",
            projectName: "测试项目",
            businessCode: "FY-002",
            businessType: "expense_claim",
            businessId: "ec-2",
            amountText: "¥200.00",
            currentNode: "财务登记实际付款",
            stayedText: "已停留 5 天",
            submittedAt: "2026-12-20T07:00:00.000Z",
            nextAction: "登记实际付款",
            targetPath: "/费用与报销工作台/ec-2",
            tone: "warning",
            paymentPriority: "normal"
          },
          {
            id: "pay-urgent-newest",
            type: "payment_execution",
            actionGroup: "payment",
            title: "今天急付款",
            projectName: "测试项目",
            businessCode: "FY-003",
            businessType: "expense_claim",
            businessId: "ec-3",
            amountText: "¥50000.00",
            currentNode: "财务登记实际付款",
            stayedText: "已停留 1 小时",
            submittedAt: "2026-12-29T07:00:00.000Z",
            nextAction: "登记实际付款",
            targetPath: "/费用与报销工作台/ec-3",
            tone: "warning",
            paymentPriority: "urgent"
          }
        ],
        blocked: [],
        started: [],
        drafts: []
      },
      queueMeta: {
        pending: { total: 3, returned: 3, truncated: false },
        blocked: { total: 0, returned: 0, truncated: false },
        started: { total: 0, returned: 0, truncated: false },
        drafts: { total: 0, returned: 0, truncated: false }
      },
      approvalCenter: {
        pendingApproval: [],
        upcomingApproval: [],
        startedByMe: [],
        handledByMe: []
      },
      groups: []
    });
    const rows = toHomeWorkItemRows(queues);
    expect(
      filterAndSortHomeWorkItemRows(rows, emptyHomeWorkItemFilters(), "pending").map((r) => r.id)
    ).toEqual(["pay-urgent-newest", "pay-normal-mid", "pay-deferred-oldest"]);
    expect(
      filterAndSortHomeWorkItemRows(
        rows,
        { ...emptyHomeWorkItemFilters(), paymentPriority: "urgent" },
        "pending"
      ).map((r) => r.id)
    ).toEqual(["pay-urgent-newest"]);
    expect(
      filterAndSortHomeWorkItemRows(
        rows,
        { ...emptyHomeWorkItemFilters(), paymentPriority: "hide_deferred" },
        "pending"
      ).map((r) => r.id)
    ).toEqual(["pay-urgent-newest", "pay-normal-mid"]);
  });

  it("defaults paymentPriority to empty string and ignores paymentPriority filter on non-pending tabs", () => {
    expect(emptyHomeWorkItemFilters().paymentPriority).toBe("");
    expect(readHomeWorkItemQuery({}).filters.paymentPriority).toBe("");
    expect(readHomeWorkItemQuery({ paymentPriority: "invalid" }).filters.paymentPriority).toBe("");
    expect(readHomeWorkItemQuery({ paymentPriority: "urgent" }).filters.paymentPriority).toBe("urgent");

    const model = workItemsFixture();
    const allRows = toHomeWorkItemRows(toWorkItemQueues(model));
    const urgentFilter = { ...emptyHomeWorkItemFilters(), paymentPriority: "urgent" as const };

    for (const queueId of ["blocked", "started", "drafts"] as const) {
      const queueRows = allRows.filter((row) => row.queueId === queueId);
      expect(queueRows.length).toBeGreaterThan(0);
      expect(
        filterAndSortHomeWorkItemRows(queueRows, urgentFilter, queueId).map((row) => row.id)
      ).toEqual(
        filterAndSortHomeWorkItemRows(queueRows, emptyHomeWorkItemFilters(), queueId).map((row) => row.id)
      );
    }
  });
});

describe("Scheme A signed-scan upload labeling, supplement group navigation, and mobile hero dual summary", () => {
  it("labels contract and settlement signed-scan uploads explicitly and distinguishes them from approvals, seals, and confirmations", () => {
    const model = workItemsFixture();
    const base = model.queues.pending[0]!;
    model.queues.pending = [
      {
        ...base,
        id: "contract-v2-archive:v1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "contract_version",
        title: "草海西片区配套合同",
        businessCode: "CHYB-2026-其-004",
        currentNode: "上传双方签章原件",
        nextAction: "上传双方签章PDF后提交合同部主管确认",
        targetPath: "/合同管理/CHYB-2026-其-004",
        tone: "primary"
      },
      {
        ...base,
        id: "external-contract-archive-upload:app-1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "external_contract_application",
        businessStatus: "seal_approved_pending_archive",
        title: "表外合同上传签章归档件：钢材合同",
        businessCode: "BW-2026-001",
        currentNode: "上传双方签章归档原件",
        nextAction: "上传双方签章原件并提交归档确认",
        targetPath: "/合同工作台/表外对上/app-1",
        tone: "primary"
      },
      {
        ...base,
        id: "settlement-archive:s-1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "settlement",
        title: "主体工程进度结算",
        businessCode: "JS-2026-001",
        currentNode: "上传双方签章结算书",
        nextAction: "上传签认扫描件",
        targetPath: "/结算管理/s-1",
        tone: "primary"
      },
      {
        ...base,
        id: "contract-v2-seal:v2",
        type: "archive",
        actionGroup: "approval",
        businessType: "contract_version",
        title: "待用印合同",
        businessCode: "HT-SEAL-1",
        currentNode: "确认已盖章",
        nextAction: "核对线下盖章完成后确认",
        targetPath: "/合同管理/HT-SEAL-1",
        tone: "warning"
      },
      {
        ...base,
        id: "contract-v2-archive-confirm:v3",
        type: "archive",
        actionGroup: "review",
        businessType: "contract_version",
        title: "待主管归档确认合同",
        businessCode: "HT-CFM-1",
        currentNode: "待合同主管确认归档",
        nextAction: "核对双方签章原件并确认合同归档生效",
        targetPath: "/合同管理/HT-CFM-1",
        tone: "warning"
      },
      {
        ...base,
        id: "approval:contract-normal",
        type: "approval",
        actionGroup: "approval",
        businessType: "contract_version",
        title: "常规审批合同",
        businessCode: "HT-APR-1",
        currentNode: "合同主管审批",
        nextAction: "去审批",
        targetPath: "/合同管理/HT-APR-1",
        tone: "warning"
      }
    ];

    const rows = toHomeWorkItemRows(toWorkItemQueues(model)).filter((row) => row.queueId === "pending");
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(byId.get("contract-v2-archive:v1")).toMatchObject({
      businessTypeLabel: "合同待传双签件",
      statusLabel: "待上传双签件",
      statusTone: "warning",
      actionLabel: "去上传双签件",
      isSignedUpload: true
    });
    expect(byId.get("external-contract-archive-upload:app-1")).toMatchObject({
      businessTypeLabel: "合同待传双签件",
      statusLabel: "待上传双签件",
      statusTone: "warning",
      actionLabel: "去上传双签件",
      isSignedUpload: true
    });
    expect(byId.get("settlement-archive:s-1")).toMatchObject({
      businessTypeLabel: "结算待传双签件",
      statusLabel: "待上传双签件",
      statusTone: "warning",
      actionLabel: "去上传双签件",
      isSignedUpload: true
    });
    expect(byId.get("contract-v2-seal:v2")).toMatchObject({
      businessTypeLabel: "合同用印审批",
      statusLabel: "待处理",
      isSignedUpload: false
    });
    expect(byId.get("contract-v2-archive-confirm:v3")).toMatchObject({
      businessTypeLabel: "合同归档确认",
      statusLabel: "待处理",
      isSignedUpload: false
    });
    expect(byId.get("approval:contract-normal")).toMatchObject({
      businessTypeLabel: "合同审批",
      statusLabel: "待处理",
      actionLabel: "去审批",
      isSignedUpload: false
    });

    expect(classifySignedUploadWorkItem(model.queues.pending[0]!)).toBe("contract");
    expect(classifySignedUploadWorkItem(model.queues.pending[2]!)).toBe("settlement");
    expect(resolveHomeWorkItemActionLabel("started", model.queues.pending[0]!)).not.toBe("去上传双签件");
  });

  it("prevents supplement action group from misdirecting contract uploads to /历史合同接管", () => {
    const contractUpload = {
      id: "contract-v2-archive:v-004",
      type: "archive" as const,
      actionGroup: "supplement" as const,
      businessType: "contract_version",
      title: "草海西片区配套工程合同",
      projectName: "草海西片区项目",
      businessCode: "CHYB-2026-其-004",
      amountText: "¥500,000.00",
      currentNode: "上传双方签章原件",
      stayedText: "1 天",
      nextAction: "上传双方签章PDF后提交合同部主管确认",
      targetPath: "/合同管理/CHYB-2026-其-004",
      tone: "primary" as const
    };
    const takeoverItem = {
      id: "takeover:tk-1",
      type: "contract_takeover" as const,
      actionGroup: "supplement" as const,
      businessType: "contract_takeover",
      title: "老项目土方合同",
      projectName: "老项目",
      businessCode: "LS-001",
      amountText: "¥100,000.00",
      currentNode: "待补充资料",
      stayedText: "2 天",
      nextAction: "继续补录",
      targetPath: "/历史合同接管?takeoverId=tk-1",
      tone: "warning" as const
    };
    const takeoverItem2 = {
      ...takeoverItem,
      id: "takeover:tk-2",
      businessCode: "LS-002",
      targetPath: "/历史合同接管?takeoverId=tk-2"
    };

    // 1) Single contract upload -> direct link to exact contract detail (never /历史合同接管)
    const singleContractModel: WorkItemsReadModel = {
      ...workItemsFixture(),
      queues: { pending: [contractUpload], blocked: [], started: [], drafts: [] },
      groups: [
        {
          key: "supplement",
          title: "待补资料",
          description: "缺资料、缺上传或待补录的事项。",
          count: 1,
          targetPath: "/历史合同接管",
          items: [contractUpload]
        }
      ]
    };
    expect(toHomeActionGroups(singleContractModel)[0]).toMatchObject({
      key: "supplement",
      actionMode: "route",
      targetPath: "/合同管理/CHYB-2026-其-004",
      signedUploadCount: 1
    });

    // 2) Mixed contract upload + historical takeover -> filter on home page instead of /历史合同接管
    const mixedModel: WorkItemsReadModel = {
      ...workItemsFixture(),
      queues: { pending: [contractUpload, takeoverItem], blocked: [], started: [], drafts: [] },
      groups: [
        {
          key: "supplement",
          title: "待补资料",
          description: "缺资料、缺上传或待补录的事项。",
          count: 2,
          targetPath: "/历史合同接管",
          items: [contractUpload, takeoverItem]
        }
      ]
    };
    expect(toHomeActionGroups(mixedModel)[0]).toMatchObject({
      key: "supplement",
      actionMode: "filter",
      targetPath: "",
      signedUploadCount: 1
    });

    // 3) Pure historical takeover items -> preserves direct /历史合同接管 route
    const pureTakeoverModel: WorkItemsReadModel = {
      ...workItemsFixture(),
      queues: { pending: [takeoverItem, takeoverItem2], blocked: [], started: [], drafts: [] },
      groups: [
        {
          key: "supplement",
          title: "待补资料",
          description: "缺资料、缺上传或待补录的事项。",
          count: 2,
          targetPath: "/历史合同接管",
          items: [takeoverItem, takeoverItem2]
        }
      ]
    };
    expect(toHomeActionGroups(pureTakeoverModel)[0]).toMatchObject({
      key: "supplement",
      actionMode: "route",
      targetPath: "/历史合同接管",
      signedUploadCount: 0
    });
  });

  it("builds dual-metric mobile hero summary that avoids showing '待我审批 0' alone for upload/handling todos", () => {
    const uploadItem = {
      id: "contract-v2-archive:v-004",
      type: "archive" as const,
      actionGroup: "supplement" as const,
      businessType: "contract_version",
      title: "草海西片区配套工程合同",
      projectName: "草海西片区项目",
      businessCode: "CHYB-2026-其-004",
      amountText: "¥500,000.00",
      currentNode: "上传双方签章原件",
      stayedText: "1 天",
      nextAction: "上传双方签章PDF后提交合同部主管确认",
      targetPath: "/合同管理/CHYB-2026-其-004",
      tone: "primary" as const
    };
    const approvalItem = {
      ...workItemsFixture().queues.pending[0]!,
      id: "approval:10",
      actionGroup: "approval" as const
    };

    // Case 1: Only 1 contract upload (0 approvals) -> handling_only with direct upload CTA
    const uploadOnlyModel: WorkItemsReadModel = {
      ...workItemsFixture(),
      queues: { pending: [uploadItem], blocked: [], started: [], drafts: [] },
      queueMeta: {
        pending: { total: 1, returned: 1, truncated: false },
        blocked: { total: 0, returned: 0, truncated: false },
        started: { total: 0, returned: 0, truncated: false },
        drafts: { total: 0, returned: 0, truncated: false }
      },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [] },
      approvalCenterMeta: { pendingApprovalTotal: 0, startedByMeTotal: 0, handledByMeTotal: 0 },
      navBadgeCounts: { "/首页": 1 }
    };
    const uploadOnlyRows = toHomeWorkItemRows(toWorkItemQueues(uploadOnlyModel)).filter(
      (row) => row.queueId === "pending"
    );
    expect(buildMobileHomeHeroSummary(uploadOnlyModel, uploadOnlyRows)).toMatchObject({
      approvalCount: 0,
      handlingCount: 1,
      signedUploadCount: 1,
      mode: "handling_only",
      handlingCtaLabel: "去上传双签件 ›",
      handlingTargetPath: "/合同管理/CHYB-2026-其-004"
    });

    // Case 2: Both approval and upload -> approval_and_handling dual metrics
    const dualModel: WorkItemsReadModel = {
      ...uploadOnlyModel,
      queues: { pending: [approvalItem, uploadItem], blocked: [], started: [], drafts: [] },
      queueMeta: {
        pending: { total: 2, returned: 2, truncated: false },
        blocked: { total: 0, returned: 0, truncated: false },
        started: { total: 0, returned: 0, truncated: false },
        drafts: { total: 0, returned: 0, truncated: false }
      },
      approvalCenter: { pendingApproval: [approvalItem], startedByMe: [], handledByMe: [] },
      approvalCenterMeta: { pendingApprovalTotal: 1, startedByMeTotal: 0, handledByMeTotal: 0 },
      navBadgeCounts: { "/首页": 1, "/审批中心": 1 }
    };
    const dualRows = toHomeWorkItemRows(toWorkItemQueues(dualModel)).filter(
      (row) => row.queueId === "pending"
    );
    expect(buildMobileHomeHeroSummary(dualModel, dualRows)).toMatchObject({
      approvalCount: 1,
      handlingCount: 1,
      signedUploadCount: 1,
      mode: "approval_and_handling",
      handlingCtaLabel: "去上传双签件 ›",
      handlingTargetPath: "/合同管理/CHYB-2026-其-004"
    });
  });
});
