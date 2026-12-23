import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelOfflinePaidBackfill,
  updateOfflinePaidBackfillDraft,
  withdrawOfflinePaidBackfill
} from "../../api/offline-paid-backfill.api";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../api/api-fetch", () => ({ apiFetch }));

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("D9 OfflinePaidBackfill Wave 3 撤回与草稿闭环", () => {
  beforeEach(() => apiFetch.mockReset());

  it("API 客户端支持撤回、编辑草稿与放弃接口", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bl-1", status: "draft" }));
    await withdrawOfflinePaidBackfill("bl-1", { reason: "修改金额" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/offline-paid-backfills/bl-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "修改金额" })
      })
    );

    const draftInput = {
      expectedRevision: 1,
      businessType: "incidental_expense" as const,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening" as const,
      paidOn: "2026-12-01",
      paidAmountCents: "100000",
      payeeName: "建材店",
      summary: "草稿修改",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bl-1", status: "draft" }));
    await updateOfflinePaidBackfillDraft("bl-1", draftInput);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/offline-paid-backfills/bl-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(draftInput)
      })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bl-1", status: "cancelled" }));
    await cancelOfflinePaidBackfill("bl-1", { expectedRevision: 1, cancelReason: "放弃补录" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/offline-paid-backfills/bl-1/cancel",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1, cancelReason: "放弃补录" })
      })
    );
  });

  it("详情页集成 ApprovalWithdrawDialog、广播 jg-work-items-sync，并具备草稿编辑/重提/放弃与状态标签", () => {
    const detailPage = read("./OfflinePaidBackfillDetailPage.vue");
    expect(detailPage).toContain("ApprovalWithdrawDialog");
    expect(detailPage).toContain("broadcastWorkItemsMutated");
    expect(detailPage).toContain('draft: "草稿"');
    expect(detailPage).toContain('cancelled: "已放弃"');
    expect(detailPage).toContain("canWithdraw");
    expect(detailPage).toContain("编辑草稿");
    expect(detailPage).toContain("重新提交");
    expect(detailPage).toContain("放弃");
    expect(detailPage).toContain("withdrawOfflinePaidBackfillWithCapability");
    expect(detailPage).toContain("cancelOfflinePaidBackfillWithCapability");
  });

  it("表单页在实体草稿编辑模式支持保存草稿与重新提交，同时保持新建模式 UserFormDraft 隔离", () => {
    const createPage = read("./OfflinePaidBackfillCreatePage.vue");
    expect(createPage).toContain("updateOfflinePaidBackfillDraftWithCapability");
    expect(createPage).toContain("isDraftEdit");
    expect(createPage).toContain("saveEntityDraft");
    expect(createPage).toContain("offline-backfill-save-draft-btn");
    expect(createPage).toContain("useServerFormDraft");
    expect(createPage).toContain("JgFormDraftBar");
  });
});
