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
  it("computes mutually exclusive counts for /首页 (non-approval) and /审批中心 (approval/review)", () => {
    expect(navigationWorkItemBadgeCounts(workItemsFixture())).toEqual({
      "/首页": 100,
      "/审批中心": 1
    });
  });

  it("does not invent a badge when the work-item projection is unavailable", () => {
    expect(navigationWorkItemBadgeCounts(null)).toEqual({
      "/首页": 0,
      "/审批中心": 0
    });
  });

  it("strips all business workbench badges and keeps only mutually exclusive /首页 and /审批中心", () => {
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

    // Legacy payload containing workbench keys -> /首页 deducts /审批中心 to stay mutually exclusive
    expect(navigationWorkItemBadgeCounts(fixture)).toEqual({
      "/首页": 78,
      "/审批中心": 42
    });

    // New backend payload with only core mutually exclusive keys -> preserved directly
    fixture.navBadgeCounts = {
      "/首页": 19,
      "/审批中心": 42
    };
    expect(navigationWorkItemBadgeCounts(fixture)).toEqual({
      "/首页": 19,
      "/审批中心": 42
    });
  });

  it("uses untruncated approvalCenterMeta totals even when navBadgeCounts is absent", () => {
    const fixture = workItemsFixture();
    fixture.approvalCenterMeta = {
      pendingApprovalTotal: 55,
      startedByMeTotal: 38,
      handledByMeTotal: 0
    };

    expect(navigationWorkItemBadgeCounts(fixture)).toEqual({
      "/首页": 46,
      "/审批中心": 55
    });
  });

  it("never emits duplicate business workbench badges when navBadgeCounts is omitted", () => {
    const fixture = workItemsFixture();
    fixture.queueMeta = {
      pending: { total: 4, returned: 4, truncated: false },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    };
    fixture.approvalCenterMeta = {
      pendingApprovalTotal: 2,
      startedByMeTotal: 0,
      handledByMeTotal: 0
    };
    fixture.queues.pending = [
      pendingItem({ id: "1", targetPath: "/合同管理/c-1", businessType: "contract_version", actionGroup: "approval" }),
      pendingItem({ id: "2", targetPath: "/历史合同接管", businessType: "contract_takeover", actionGroup: "review" }),
      pendingItem({ id: "3", targetPath: "/付款管理/p-1", businessType: "payment_request", actionGroup: "payment" }),
      pendingItem({ id: "4", targetPath: "/历史合同接管", businessType: "contract_takeover", actionGroup: "supplement" })
    ];

    const counts = navigationWorkItemBadgeCounts(fixture);
    expect(counts).toEqual({
      "/首页": 2,
      "/审批中心": 2
    });

    const validSidebarPaths = new Set(adminNavigationItems.map((item) => item.path));
    for (const path of Object.keys(counts)) {
      expect(validSidebarPaths.has(path), `${path} should be a valid sidebar menu path`).toBe(true);
    }
  });

  it("counts contract signed-scan uploads under /首页 while keeping seal and archive confirmation under /审批中心", () => {
    const fixture = workItemsFixture();
    fixture.navBadgeCounts = undefined;
    fixture.queueMeta = {
      pending: { total: 4, returned: 4, truncated: false },
      blocked: { total: 0, returned: 0, truncated: false },
      started: { total: 0, returned: 0, truncated: false },
      drafts: { total: 0, returned: 0, truncated: false }
    };
    fixture.approvalCenterMeta = {
      pendingApprovalTotal: 2,
      startedByMeTotal: 0,
      handledByMeTotal: 0
    };
    fixture.queues.pending = [
      pendingItem({
        id: "contract-v2-seal:v1",
        type: "archive",
        businessType: "contract_version",
        actionGroup: "approval",
        targetPath: "/合同管理/HT-01"
      }),
      pendingItem({
        id: "contract-v2-archive:v2",
        type: "archive",
        businessType: "contract_version",
        actionGroup: "supplement",
        targetPath: "/合同管理/HT-02"
      }),
      pendingItem({
        id: "external-contract-archive-upload:app-3",
        type: "archive",
        businessType: "external_contract_application",
        actionGroup: "supplement",
        targetPath: "/合同工作台/表外对上/app-3"
      }),
      pendingItem({
        id: "contract-v2-archive-confirm:v4",
        type: "archive",
        businessType: "contract_version",
        actionGroup: "review",
        targetPath: "/合同管理/HT-04"
      })
    ];

    expect(navigationWorkItemBadgeCounts(fixture)).toEqual({
      "/首页": 2,
      "/审批中心": 2
    });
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
        targetPath: "/合同模板库/tpl-1"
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
