import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelFundAdvance,
  updateFundAdvanceDraft,
  withdrawFundAdvance
} from "../../api/fund-account-advance.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 3 D4: FundAdvance withdraw/draft API & UI closure", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("withdrawFundAdvance calls POST /fund-account-advance-receipts/:id/withdraw without password and optional reason", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "adv-1", status: "draft", statusLabel: "草稿" }), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      })
    );
    const res = await withdrawFundAdvance("adv-1", { expectedRevision: 1, reason: "核对金额" });
    expect(res.status).toBe("draft");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/fund-account-advance-receipts/adv-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1, reason: "核对金额" })
      })
    );
  });

  it("updateFundAdvanceDraft calls PATCH /fund-account-advance-receipts/:id/draft", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "adv-1", status: "draft", revision: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    const payload = {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening" as const,
      contributorKind: "person" as const,
      contributorName: "张三",
      amountYuan: "12000.0000",
      receivedOn: "2026-12-05",
      evidenceReference: "回单 002"
    };
    const res = await updateFundAdvanceDraft("adv-1", payload);
    expect(res.status).toBe("draft");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/fund-account-advance-receipts/adv-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(payload)
      })
    );
  });

  it("cancelFundAdvance supports optional cancelReason for draft abandonment", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "adv-1", status: "cancelled", cancelReason: "发起人放弃草稿" }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );
    const res = await cancelFundAdvance("adv-1", { expectedRevision: 1 });
    expect(res.status).toBe("cancelled");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/fund-account-advance-receipts/adv-1/cancel",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1 })
      })
    );
  });

  it("FundAdvanceDetailPage wires ApprovalWithdrawDialog, work-items sync, draft label, and draft actions", () => {
    const source = readFileSync(resolve(__dirname, "FundAdvanceDetailPage.vue"), "utf8");
    expect(source).toContain("../../components/ApprovalWithdrawDialog.vue");
    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("broadcastWorkItemsMutated");
    expect(source).toContain('draft: "草稿"');
    expect(source).toContain("detail.canWithdraw");
    expect(source).toContain("detail.canEditDraft");
    expect(source).toContain("编辑草稿");
    expect(source).toContain("重新提交");
    expect(source).toContain("放弃");
    expect(source).toContain("withdrawFundAdvance");
    expect(source).toContain("resubmitFundAdvance");
  });

  it("FundAdvanceReceiptsPanel supports draft status filter, ApprovalWithdrawDialog, and draft action loop", () => {
    const source = readFileSync(resolve(__dirname, "FundAdvanceReceiptsPanel.vue"), "utf8");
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

  it("FundAdvanceFormPage supports draft entity editing with saveEntityDraft and resubmit without disturbing create draft box", () => {
    const source = readFileSync(resolve(__dirname, "FundAdvanceFormPage.vue"), "utf8");
    expect(source).toContain("updateFundAdvanceDraft");
    expect(source).toContain("isDraftEntityEdit");
    expect(source).toContain("saveEntityDraft");
    expect(source).toContain("computed(() => !isResubmit.value)");
    expect(source).toContain("formDraft.consumeDraft()");
    expect(source).toContain("broadcastWorkItemsMutated");
  });
});
