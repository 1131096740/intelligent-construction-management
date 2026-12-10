import { describe, expect, it } from "vitest";
import {
  appendApprovalQueueQuery,
  isContinuousApprovalQuery,
  resolveLiveNextApprovalQueue
} from "../lib/approval-queue";
import type { WorkItemReadModel } from "../api/core-flow-read.types";

function makeWorkItem(overrides: Partial<WorkItemReadModel>): WorkItemReadModel {
  return {
    id: "wi-1",
    businessType: "payment_request",
    businessId: "pr-1",
    title: "钢筋进度款付款审批",
    businessCode: "FK-2026-001",
    projectName: "昆明示范项目",
    applicantName: "经办人",
    amountText: "¥50,000.00",
    businessStatus: "approval_pending",
    currentNode: "董事长/总经理审批",
    overdue: false,
    canHandle: true,
    targetPath: "/payments/pr-1",
    ...overrides
  } as WorkItemReadModel;
}

describe("continuous approval queue helpers", () => {
  it("detects approvalQueue query parameter and appends it cleanly to target paths", () => {
    expect(isContinuousApprovalQuery({ approvalQueue: "1" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "true" })).toBe(true);
    expect(isContinuousApprovalQuery({ approvalQueue: "0" })).toBe(false);
    expect(isContinuousApprovalQuery({})).toBe(false);

    expect(appendApprovalQueueQuery("/payments/pr-2?tab=process")).toEqual({
      path: "/payments/pr-2",
      query: { tab: "process", approvalQueue: "1" }
    });
  });

  it("filters out current item and non-actionable items from live server queue", () => {
    const items = [
      makeWorkItem({ id: "wi-current", targetPath: "/payments/pr-1", canHandle: true }),
      makeWorkItem({ id: "wi-readonly", targetPath: "/payments/pr-ro", canHandle: false }),
      makeWorkItem({ id: "wi-next", title: "混凝土结算付款", targetPath: "/payments/pr-2", canHandle: true }),
      makeWorkItem({ id: "wi-third", title: "差旅费报销", targetPath: "/费用与报销工作台/bx-3", canHandle: true })
    ];

    const resolved = resolveLiveNextApprovalQueue(items, "/payments/pr-1");
    expect(resolved.remainingCount).toBe(2);
    expect(resolved.nextItem?.id).toBe("wi-next");
    expect(resolved.nextItem?.targetPath).toBe("/payments/pr-2");
    expect(resolved.queue.map((q) => q.id)).toEqual(["wi-next", "wi-third"]);
  });

  it("returns remainingCount 0 and null nextItem when queue is exhausted", () => {
    const items = [
      makeWorkItem({ id: "wi-current", targetPath: "/payments/pr-1", canHandle: true })
    ];
    const resolved = resolveLiveNextApprovalQueue(items, "/payments/pr-1");
    expect(resolved.remainingCount).toBe(0);
    expect(resolved.nextItem).toBeNull();
  });
});
