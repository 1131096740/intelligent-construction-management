import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelProjectCashReturn,
  updateProjectCashReturnDraft,
  withdrawProjectCashReturn
} from "../../api/fund-account-cash-return.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 3 D5: ProjectCashReturn withdraw/draft API & UI closure", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("withdrawProjectCashReturn calls POST /project-cash-returns/:id/withdraw without password and optional reason", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "cr-1", status: "draft", statusLabel: "草稿" }), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      })
    );
    const res = await withdrawProjectCashReturn("cr-1", { expectedRevision: 1, reason: "补充手续费明细" });
    expect(res.status).toBe("draft");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/project-cash-returns/cr-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1, reason: "补充手续费明细" })
      })
    );
  });

  it("updateProjectCashReturnDraft calls PATCH /project-cash-returns/:id/draft", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "cr-1", status: "draft", revision: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    const payload = {
      expectedRevision: 1,
      openingTreatment: "included_in_opening" as const,
      attributionScope: "project" as const,
      projectId: "proj-1",
      sourceKind: "other" as const,
      grossReturnedAmountYuan: "8000",
      netCashReceivedYuan: "7900",
      handlingFeeYuan: "100",
      receivedOn: "2026-12-05",
      reduceOriginalCost: false,
      evidenceReference: "回流凭据 002"
    };
    const res = await updateProjectCashReturnDraft("cr-1", payload);
    expect(res.status).toBe("draft");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/project-cash-returns/cr-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(payload)
      })
    );
  });

  it("cancelProjectCashReturn supports optional cancelReason for draft abandonment", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "cr-1", status: "cancelled", cancelReason: "发起人放弃草稿" }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );
    const res = await cancelProjectCashReturn("cr-1", { expectedRevision: 1 });
    expect(res.status).toBe("cancelled");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/project-cash-returns/cr-1/cancel",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1 })
      })
    );
  });

  it("FundCashReturnDetailPage wires ApprovalWithdrawDialog, work-items sync, draft label, and draft actions", () => {
    const source = readFileSync(resolve(__dirname, "FundCashReturnDetailPage.vue"), "utf8");
    expect(source).toContain("../../components/ApprovalWithdrawDialog.vue");
    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("broadcastWorkItemsMutated");
    expect(source).toContain('draft: "草稿"');
    expect(source).toContain("detail.canWithdraw");
    expect(source).toContain("detail.canEditDraft");
    expect(source).toContain("编辑草稿");
    expect(source).toContain("重新提交");
    expect(source).toContain("放弃");
    expect(source).toContain("withdrawProjectCashReturn");
    expect(source).toContain("resubmitProjectCashReturn");
  });

  it("FundProjectCashReturns supports draft status filter, ApprovalWithdrawDialog, and draft action loop", () => {
    const source = readFileSync(resolve(__dirname, "FundProjectCashReturns.vue"), "utf8");
    expect(source).toContain("../../components/ApprovalWithdrawDialog.vue");
    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("broadcastWorkItemsMutated");
    expect(source).toContain('draft: "草稿"');
    expect(source).toContain('{ label: "草稿", value: "draft" }');
    expect(source).toContain("row.canWithdraw");
    expect(source).toContain("row.canEditDraft");
    expect(source).toContain("编辑草稿");
    expect(source).toContain("重新提交");
    expect(source).toContain("放弃");
  });

  it("FundCashReturnFormPage supports draft entity editing with saveEntityDraft and resubmit without breaking create draft box or self-operated tests", () => {
    const source = readFileSync(resolve(__dirname, "FundCashReturnFormPage.vue"), "utf8");
    expect(source).toContain("updateProjectCashReturnDraft");
    expect(source).toContain("isDraftEntityEdit");
    expect(source).toContain("saveEntityDraft");
    expect(source).toContain("computed(() => !isResubmit.value)");
    expect(source).toContain("formDraft.consumeDraft()");
    expect(source).toContain("broadcastWorkItemsMutated");
  });
});
