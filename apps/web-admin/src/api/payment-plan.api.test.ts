import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvePaymentPlan,
  createPaymentPlan,
  deletePaymentPlan,
  fetchPaymentPlanBalancePreview,
  fetchPaymentPlanCreateCapability,
  fetchPaymentPlanDetail,
  fetchPaymentPlanProjectCandidates,
  fetchPaymentPlans,
  rejectPaymentPlan,
  submitPaymentPlan,
  updatePaymentPlan,
  withdrawPaymentPlan
} from "./payment-plan.api";

const mockApiFetch = vi.fn();

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

describe("payment-plan.api", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("calls create-capability, project-candidates, balance-preview, list, and detail with proper query params", async () => {
    mockApiFetch
      .mockResolvedValueOnce(Response.json({ canCreate: true, blockedReason: null }))
      .mockResolvedValueOnce(Response.json({ project: { id: "p-1" } }))
      .mockResolvedValueOnce(Response.json({ balanceVisibility: "hidden", accountBalances: null, affiliateFunds: null }))
      .mockResolvedValueOnce(Response.json({ items: [], nextCursor: null, total: 0 }))
      .mockResolvedValueOnce(Response.json({ plan: { id: "plan-1" } }));

    await fetchPaymentPlanCreateCapability("proj-1");
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/project-fund-plans/create-capability?projectId=proj-1"
    );

    await fetchPaymentPlanProjectCandidates("proj-1", "plan-1");
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/project-fund-plans/project-candidates?projectId=proj-1&excludePlanId=plan-1"
    );

    await fetchPaymentPlanBalancePreview("proj-1", "plan-1");
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      3,
      "/project-fund-plans/balance-preview?projectId=proj-1&excludePlanId=plan-1"
    );

    await fetchPaymentPlans({
      projectId: "proj-1",
      status: "in_approval",
      periodType: "weekly",
      keyword: "ZJJH",
      mineOnly: true,
      limit: 20
    });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      4,
      "/project-fund-plans?projectId=proj-1&status=in_approval&periodType=weekly&keyword=ZJJH&mineOnly=true&limit=20"
    );

    await fetchPaymentPlanDetail("plan-1");
    expect(mockApiFetch).toHaveBeenNthCalledWith(5, "/project-fund-plans/plan-1");
  });

  it("calls write endpoints with JSON bodies and exact HTTP methods", async () => {
    mockApiFetch.mockImplementation(() => Promise.resolve(Response.json({ ok: true })));

    await createPaymentPlan({
      projectId: "proj-1",
      periodType: "weekly",
      periodStartDate: "2026-12-14",
      periodEndDate: "2026-12-20",
      items: [
        {
          paymentSubjectType: "our_company",
          sourceType: "signed_settlement",
          contractId: "c-1",
          plannedPayerAccountScopeKey: "company:co-1",
          requestedAmountCents: "10000"
        }
      ]
    });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/project-fund-plans",
      expect.objectContaining({ method: "POST" })
    );

    await updatePaymentPlan("plan-1", {
      title: "更新标题",
      items: []
    });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/project-fund-plans/plan-1",
      expect.objectContaining({ method: "PATCH" })
    );

    await deletePaymentPlan("plan-1", { reason: "作废" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      3,
      "/project-fund-plans/plan-1",
      expect.objectContaining({ method: "DELETE" })
    );

    await submitPaymentPlan("plan-1", { expectedUpdatedAt: "2026-12-18T00:00:00.000Z" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      4,
      "/project-fund-plans/plan-1/submit",
      expect.objectContaining({ method: "POST" })
    );

    await withdrawPaymentPlan("plan-1", { reason: "需修改" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      5,
      "/project-fund-plans/plan-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );

    await approvePaymentPlan("plan-1", {
      comment: "同意",
      selfReviewReason: "自审",
      confirmationPassword: "secret"
    });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      6,
      "/project-fund-plans/plan-1/approve",
      expect.objectContaining({ method: "POST" })
    );

    await rejectPaymentPlan("plan-1", { reason: "金额超限" });
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      7,
      "/project-fund-plans/plan-1/reject",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("formats backend 403/400 errors into readable Chinese messages", async () => {
    mockApiFetch.mockResolvedValueOnce(
      Response.json({ message: ["表外合同严禁新增预付款", "金额必须大于 0"] }, { status: 400 })
    );

    await expect(
      createPaymentPlan({
        projectId: "proj-1",
        periodType: "weekly",
        periodStartDate: "2026-12-14",
        periodEndDate: "2026-12-20",
        items: []
      })
    ).rejects.toThrow("表外合同严禁新增预付款；金额必须大于 0");
  });
});
