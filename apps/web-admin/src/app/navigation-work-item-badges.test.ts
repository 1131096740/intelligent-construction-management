import { describe, expect, it } from "vitest";
import type { WorkItemReadModel, WorkItemsReadModel } from "../api/core-flow-read.api";
import { adminNavigationItems } from "../routes/route-records";
import {
  navigationWorkItemBadgeCounts,
  resolveNavigationPathForWorkItem
} from "./navigation-work-item-badges";

function pendingItem(overrides: Partial<WorkItemReadModel> = {}): WorkItemReadModel {
  return {
    id: "work-item-1",
    type: "approval",
    title: "测试待办",
    projectName: "测试项目",
    businessCode: "CODE-1",
    amountText: "¥100.00",
    currentNode: "主管审批",
    stayedText: "1 小时",
    nextAction: "去办理",
    targetPath: "/合同管理/ht-1",
    tone: "warning",
    ...overrides
  };
}

function workItemsFixture(): WorkItemsReadModel {
  return {
    generatedAt: "2026-07-23T00:00:00.000Z",
    visibleProjectCount: 1,
    queues: { pending: [], blocked: [], started: [], drafts: [] },
    queueMeta: {
      pending: { total: 101, returned: 30, truncated: true },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    },
    approvalCenter: {
      pendingApproval: [pendingItem({ id: "approval-1" })],
      startedByMe: [],
      handledByMe: []
    }
  };
}

describe("navigation work-item badges", () => {
  it("uses authoritative queue totals and pending approval facts", () => {
    expect(navigationWorkItemBadgeCounts(workItemsFixture())).toEqual({
      "/首页": 101,
      "/审批中心": 1
    });
  });

  it("does not invent a badge when the work-item projection is unavailable", () => {
    expect(navigationWorkItemBadgeCounts(null)).toEqual({
      "/首页": 0,
      "/审批中心": 0
    });
  });

  it("prefers backend-provided navBadgeCounts including untruncated totals and workbench paths", () => {
    const fixture = workItemsFixture();
    fixture.approvalCenterMeta = {
      pendingApprovalTotal: 42,
      startedByMeTotal: 15,
      handledByMeTotal: 8
    };
    fixture.navBadgeCounts = {
      "/首页": 120,
      "/审批中心": 42,
      "/合同工作台": 18,
      "/付款工作台": 12,
      "/资金账户": 0,
      "/员工管理": -1
    };

    expect(navigationWorkItemBadgeCounts(fixture)).toEqual({
      "/首页": 120,
      "/审批中心": 42,
      "/合同工作台": 18,
      "/付款工作台": 12
    });
  });

  it("uses untruncated approvalCenterMeta totals even when navBadgeCounts is absent", () => {
    const fixture = workItemsFixture();
    fixture.approvalCenterMeta = {
      pendingApprovalTotal: 55,
      startedByMeTotal: 38,
      handledByMeTotal: 0
    };

    expect(navigationWorkItemBadgeCounts(fixture)["/审批中心"]).toBe(55);
  });

  it("derives workbench badges client-side from queues.pending when navBadgeCounts is omitted", () => {
    const fixture = workItemsFixture();
    fixture.queueMeta = {
      pending: { total: 12, returned: 12, truncated: false },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    };
    fixture.queues.pending = [
      pendingItem({ id: "1", targetPath: "/合同管理/c-1", businessType: "contract_version" }),
      pendingItem({ id: "2", targetPath: "/合同工作台/表外对上/ext-1", businessType: "external_contract_application" }),
      pendingItem({ id: "3", targetPath: "/合同工作台/已签补录", businessType: "contract_signed_change" }),
      pendingItem({ id: "4", targetPath: "/结算管理/s-1", businessType: "settlement" }),
      pendingItem({ id: "5", targetPath: "/付款管理/p-1", businessType: "payment_request" }),
      pendingItem({ id: "6", targetPath: "/零星采购/sp-1", businessType: "spot_procurement_version" }),
      pendingItem({ id: "7", targetPath: "/零星材料付款/spp-1", businessType: "spot_procurement_payment" }),
      pendingItem({ id: "8", targetPath: "/费用与报销/ec-1", businessType: "expense_claim" }),
      pendingItem({ id: "9", targetPath: "/线下已付补录/ob-1", businessType: "offline_paid_backfill" }),
      pendingItem({ id: "10", targetPath: "/资金余额复核/br-1", businessType: "fund_account_balance_registration" }),
      pendingItem({ id: "11", targetPath: "/项目支出/p1/e1", businessType: "project_expense_request" }),
      pendingItem({ id: "12", targetPath: "", businessType: "employee_registration" })
    ];

    const counts = navigationWorkItemBadgeCounts(fixture);
    expect(counts).toEqual({
      "/首页": 12,
      "/审批中心": 1,
      "/合同工作台": 2,
      "/合同工作台/已签补录": 1,
      "/结算工作台": 1,
      "/付款工作台": 1,
      "/零星采购工作台": 2,
      "/费用与报销工作台": 2,
      "/资金账户": 1,
      "/项目经营": 1,
      "/员工管理": 1
    });

    const validSidebarPaths = new Set(adminNavigationItems.map((item) => item.path));
    for (const path of Object.keys(counts)) {
      expect(validSidebarPaths.has(path), `${path} should be a valid sidebar menu path`).toBe(true);
    }
  });

  it("maps special workbench routes and businessType fallbacks accurately", () => {
    expect(
      resolveNavigationPathForWorkItem({
        type: "payment_execution",
        targetPath: "/费用与报销/合并登记实付?batch=1"
      })
    ).toBe("/统一资金办理工作台");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/垫资本金归还/app-1"
      })
    ).toBe("/资金账户");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/结算模板库/tpl-1"
      })
    ).toBe("/合同模板库");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/审批中心?review=1",
        businessType: "company_transfer"
      })
    ).toBe("/公司互转台账");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "",
        businessType: "payment_execution_correction"
      })
    ).toBe("/更正中心");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "",
        businessType: "no_invoice_confirmation"
      })
    ).toBe("/零星采购工作台");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "",
        businessType: "invoice_exception_confirmation"
      })
    ).toBe("/零星采购工作台");
    expect(
      resolveNavigationPathForWorkItem({
        type: "payment_execution",
        targetPath: "/借款总台账/对外出借/ol-1",
        businessType: "outbound_loan"
      })
    ).toBe("/借款总台账");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/借款总台账/补录已出借/bf-1",
        businessType: "outbound_loan_backfill"
      })
    ).toBe("/借款总台账");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/借款总台账/收回本金/rep-1",
        businessType: "outbound_loan_repayment"
      })
    ).toBe("/借款总台账");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/审批中心?review=1",
        businessType: "outbound_loan_write_off"
      })
    ).toBe("/借款总台账");
    expect(
      resolveNavigationPathForWorkItem({
        type: "approval",
        targetPath: "/借款总台账/双向互抵/bo-1",
        businessType: "loan_bilateral_offset"
      })
    ).toBe("/借款总台账");
  });
});
