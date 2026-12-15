import type { WorkItem } from "./me.service";
import {
  computeNavBadgeCounts,
  resolveSidebarRouteForWorkItem,
  sortPendingWorkItems
} from "./navigation-badge-counts";
import { workItemNoticeAt } from "./work-item-notice-order";

function makeItem(overrides: Partial<WorkItem> & { id: string; noticedAt?: Date }): WorkItem {
  const { noticedAt, ...rest } = overrides;
  return {
    type: "approval",
    title: "测试待办",
    projectName: "项目A",
    businessCode: "CODE-1",
    amountText: "¥100.00",
    currentNode: "当前节点",
    stayedText: "已停留 1 小时",
    nextAction: "去办理",
    targetPath: "/合同管理/HT-001",
    tone: "warning",
    ...(noticedAt ? { [workItemNoticeAt]: noticedAt } : {}),
    ...rest
  };
}

describe("navigation-badge-counts & pending priority sorting", () => {
  it("maps targetPath and businessType to exact route-records sidebar menu paths and omits 0 counts", () => {
    const pending: WorkItem[] = [
      makeItem({ id: "1", actionGroup: "approval", businessType: "contract_version", targetPath: "/合同管理/HT-001" }),
      makeItem({ id: "2", actionGroup: "review", businessType: "external_contract_application", targetPath: "/合同工作台/表外对上/app-1" }),
      makeItem({ id: "3", actionGroup: "review", businessType: "signed_contract_settlement", targetPath: "/结算工作台/已签登记?projectId=p1" }),
      makeItem({ id: "4", actionGroup: "payment", type: "payment_execution", businessType: "payment_request", targetPath: "/付款管理/FK-001" }),
      makeItem({ id: "5", actionGroup: "approval", businessType: "expense_claim", targetPath: "/费用与报销/ec-1" }),
      makeItem({ id: "6", actionGroup: "review", businessType: "offline_paid_backfill", targetPath: "/线下已付补录/ob-1" }),
      makeItem({ id: "7", actionGroup: "review", businessType: "public_cash_handover", targetPath: "/资金账户" }),
      makeItem({ id: "8", actionGroup: "approval", businessType: "registered_principal_return", targetPath: "/垫资本金归还/pr-1" }),
      makeItem({ id: "9", actionGroup: "review", businessType: "fund_account_balance_registration", targetPath: "/资金余额复核/reg-1" }),
      makeItem({ id: "10", actionGroup: "approval", businessType: "employee_registration", targetPath: "/员工管理" }),
      makeItem({ id: "11", actionGroup: "review", businessType: "payment_execution_correction", targetPath: "/更正中心" }),
      makeItem({ id: "12", actionGroup: "review", businessType: "settlement_template", targetPath: "/结算模板库/tpl-1" }),
      makeItem({ id: "13", actionGroup: "review", businessType: "clearing_event", targetPath: "/清分工作台" }),
      makeItem({ id: "14", actionGroup: "review", businessType: "necessary_expense_reserve", targetPath: "/必要费用准备?projectId=p1" }),
      makeItem({ id: "15", actionGroup: "review", businessType: "project_fund_dispute", targetPath: "/一般争议资金?projectId=p1" }),
      makeItem({ id: "16", actionGroup: "approval", businessType: "fund_execution_case", targetPath: "/资金执行案件" }),
      makeItem({ id: "17", actionGroup: "review", businessType: "fund_movement", targetPath: "/资金移动工作台" }),
      makeItem({ id: "18", actionGroup: "payment", type: "payment_execution", businessType: "company_transfer", targetPath: "/公司互转台账?transferId=ct-1" }),
      makeItem({ id: "19", actionGroup: "approval", businessType: "project_financing_quota", targetPath: "/项目经营?projectId=p1" }),
      makeItem({ id: "20", actionGroup: "review", businessType: "spot_procurement_receipt", targetPath: "/零星采购/sp-1" })
    ];
    const pendingApproval = pending.filter(
      (item) => item.actionGroup === "approval" || item.actionGroup === "review"
    );

    const counts = computeNavBadgeCounts(pending, pendingApproval);
    expect(counts).toEqual({
      "/首页": 20,
      "/审批中心": 18,
      "/合同工作台": 2,
      "/结算工作台": 1,
      "/付款工作台": 1,
      "/费用与报销工作台": 2,
      "/资金账户": 3,
      "/员工管理": 1,
      "/更正中心": 1,
      "/合同模板库": 1,
      "/清分工作台": 1,
      "/必要费用准备": 1,
      "/一般争议资金": 1,
      "/资金执行案件": 1,
      "/资金移动工作台": 1,
      "/公司互转台账": 1,
      "/项目经营": 1,
      "/零星采购工作台": 1
    });
    expect(computeNavBadgeCounts([], [])).toEqual({});
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/审批中心",
        businessType: "operating_takeover_batch",
        type: "approval"
      })
    ).toBe("/历史经营接管");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/资金账户/已归还本金补录/prbf-1",
        businessType: "principal_repayment_backfill",
        type: "approval"
      })
    ).toBe("/资金账户");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/资金账户/银行扣费/bf-1",
        businessType: "bank_fee_registration",
        type: "approval"
      })
    ).toBe("/资金账户");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/借款总台账/对外出借/ol-1",
        businessType: "outbound_loan",
        type: "payment_execution"
      })
    ).toBe("/借款总台账");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/借款总台账/补录已出借/ol-bf-1",
        businessType: "outbound_loan_backfill",
        type: "approval"
      })
    ).toBe("/借款总台账");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/借款总台账/收回本金/olr-1",
        businessType: "outbound_loan_repayment",
        type: "approval"
      })
    ).toBe("/借款总台账");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/审批中心",
        businessType: "outbound_loan_repayment",
        type: "approval"
      })
    ).toBe("/借款总台账");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/审批中心",
        businessType: "outbound_loan_write_off",
        type: "approval"
      })
    ).toBe("/借款总台账");
    expect(
      resolveSidebarRouteForWorkItem({
        targetPath: "/借款总台账/双向互抵/bo-1",
        businessType: "loan_bilateral_offset",
        type: "approval"
      })
    ).toBe("/借款总台账");

    const loanLedgerBadges = computeNavBadgeCounts(
      [
        makeItem({ id: "ol-1", type: "payment_execution", actionGroup: "payment", businessType: "outbound_loan", targetPath: "/借款总台账/对外出借/ol-1" }),
        makeItem({ id: "ol-2", type: "approval", actionGroup: "review", businessType: "outbound_loan_backfill", targetPath: "/借款总台账/补录已出借/ol-2" }),
        makeItem({ id: "ol-3", type: "approval", actionGroup: "review", businessType: "outbound_loan_repayment", targetPath: "/借款总台账/收回本金/ol-3" })
      ],
      [
        makeItem({ id: "ol-2", type: "approval", actionGroup: "review", businessType: "outbound_loan_backfill", targetPath: "/借款总台账/补录已出借/ol-2" }),
        makeItem({ id: "ol-3", type: "approval", actionGroup: "review", businessType: "outbound_loan_repayment", targetPath: "/借款总台账/收回本金/ol-3" })
      ]
    );
    expect(loanLedgerBadges).toEqual({
      "/首页": 3,
      "/审批中心": 2,
      "/借款总台账": 3
    });
  });

  it("sorts pending items strictly by overdue < rejected/returned < approval < review < other, then newest first", () => {
    const t1 = new Date("2026-12-10T01:00:00Z");
    const t2 = new Date("2026-12-10T02:00:00Z");
    const t3 = new Date("2026-12-10T03:00:00Z");

    const items = [
      makeItem({ id: "other-new", type: "payment_execution", actionGroup: "payment", noticedAt: t3 }),
      makeItem({ id: "review-old", actionGroup: "review", noticedAt: t1 }),
      makeItem({ id: "review-new", actionGroup: "review", noticedAt: t2 }),
      makeItem({ id: "approval-old", actionGroup: "approval", noticedAt: t1 }),
      makeItem({ id: "approval-new", actionGroup: "approval", noticedAt: t3 }),
      makeItem({ id: "rejected-approval:r1", type: "draft", actionGroup: "supplement", title: "【已驳回】报销", noticedAt: t1 }),
      makeItem({ id: "overdue-item", actionGroup: "review", overdue: true, noticedAt: t1 })
    ];

    const sorted = sortPendingWorkItems(items);
    expect(sorted.map((item) => item.id)).toEqual([
      "overdue-item",
      "rejected-approval:r1",
      "approval-new",
      "approval-old",
      "review-new",
      "review-old",
      "other-new"
    ]);
  });
});
