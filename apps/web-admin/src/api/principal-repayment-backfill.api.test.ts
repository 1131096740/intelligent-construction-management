import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelPrincipalRepaymentBackfill,
  confirmPrincipalRepaymentBackfill,
  createPrincipalRepaymentBackfill,
  fetchPrincipalRepaymentBackfillDetail,
  fetchPrincipalRepaymentBackfillOptions,
  fetchPrincipalRepaymentBackfills,
  fetchPrincipalRepaymentContributorPreview,
  resubmitPrincipalRepaymentBackfill,
  returnPrincipalRepaymentBackfill,
  reversePrincipalRepaymentBackfill,
  updatePrincipalRepaymentBackfillDraft,
  uploadPrincipalRepaymentBackfillEvidence,
  withdrawPrincipalRepaymentBackfill
} from "./principal-repayment-backfill.api";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("./api-fetch", () => ({ apiFetch }));

beforeEach(() => apiFetch.mockReset());

describe("principal-repayment-backfill.api", () => {
  it("loads options, list filters, contributor preview, and detail via top-level routes", async () => {
    apiFetch.mockResolvedValueOnce(
      Response.json({
        companies: [],
        constructionEnterprises: [],
        existingContributors: [],
        accounts: [],
        externalChannel: { allowed: true, directConfirm: true, requiresPassword: true },
        contributorSummaries: []
      })
    );
    await fetchPrincipalRepaymentBackfillOptions();
    expect(apiFetch).toHaveBeenLastCalledWith("/principal-repayment-backfills/options");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [], readOnly: false }));
    await fetchPrincipalRepaymentBackfills({
      status: "pending_review",
      paymentChannel: "company",
      openingTreatment: "post_opening_deduct",
      scopeKey: "company:c-1",
      contributorKey: "person:张三",
      includeReversed: false,
      keyword: "回单"
    });
    const listUrl = apiFetch.mock.calls[1]![0] as string;
    expect(listUrl).toContain("/principal-repayment-backfills?");
    const listParams = new URLSearchParams(listUrl.split("?")[1]);
    expect(listParams.get("status")).toBe("pending_review");
    expect(listParams.get("paymentChannel")).toBe("company");
    expect(listParams.get("openingTreatment")).toBe("post_opening_deduct");
    expect(listParams.get("scopeKey")).toBe("company:c-1");
    expect(listParams.get("contributorKey")).toBe("person:张三");
    expect(listParams.get("includeReversed")).toBe("false");
    expect(listParams.get("keyword")).toBe("回单");

    apiFetch.mockResolvedValueOnce(
      Response.json({ contributorKey: "person:张三", ledger: { contributorKey: "person:张三", origins: [], summary: {} }, preview: null })
    );
    await fetchPrincipalRepaymentContributorPreview({
      contributorKey: "person:张三",
      amountYuan: "15000.0000",
      paidOn: "2026-12-10",
      excludeBackfillId: "bf-0"
    });
    const previewUrl = apiFetch.mock.calls[2]![0] as string;
    expect(previewUrl).toContain("/principal-repayment-backfills/contributor-preview?");
    const previewParams = new URLSearchParams(previewUrl.split("?")[1]);
    expect(previewParams.get("contributorKey")).toBe("person:张三");
    expect(previewParams.get("amountYuan")).toBe("15000.0000");
    expect(previewParams.get("paidOn")).toBe("2026-12-10");
    expect(previewParams.get("excludeBackfillId")).toBe("bf-0");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf/1", code: "HKBL-20261214-001" }));
    await fetchPrincipalRepaymentBackfillDetail("bf/1");
    expect(apiFetch).toHaveBeenLastCalledWith("/principal-repayment-backfills/bf%2F1");
  });

  it("uploads voucher file as FormData and submits create/confirm/return/resubmit/cancel/reverse actions", async () => {
    const file = new File(["pdf-bytes"], "receipt.pdf", { type: "application/pdf" });
    apiFetch.mockResolvedValueOnce(
      Response.json({ id: "file-1", originalName: "receipt.pdf", mimeType: "application/pdf", sizeBytes: 9 })
    );
    await uploadPrincipalRepaymentBackfillEvidence(file, "upload-idem-1");
    const uploadCall = apiFetch.mock.calls[0]!;
    expect(uploadCall[0]).toBe("/principal-repayment-backfills/evidence-file-uploads");
    expect(uploadCall[1].method).toBe("POST");
    expect(uploadCall[1].body).toBeInstanceOf(FormData);
    expect((uploadCall[1].body as FormData).get("idempotencyKey")).toBe("upload-idem-1");

    const createPayload = {
      idempotencyKey: "idem-1",
      contributorKind: "person" as const,
      contributorName: "张三",
      amountYuan: "50000.0000",
      paidOn: "2026-12-01",
      paymentChannel: "external_channel" as const,
      openingTreatment: "included_in_opening" as const,
      externalChannelLabel: "原现金手工账",
      thirdPartyPayeeEnabled: true,
      actualPayeeName: "李四",
      thirdPartyPayeeBasis: "张三书面委托代收",
      evidenceReference: "历史收据001",
      confirmationPassword: "secret"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "confirmed" }));
    await createPrincipalRepaymentBackfill(createPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills",
      expect.objectContaining({ method: "POST", body: JSON.stringify(createPayload) })
    );

    const confirmPayload = {
      expectedRevision: 1,
      reviewNote: "核对无误",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "sb-1", amountYuan: "50000.0000" }],
      confirmationPassword: "secret",
      idempotencyKey: "confirm-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "confirmed" }));
    await confirmPrincipalRepaymentBackfill("bf-1", confirmPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/confirm",
      expect.objectContaining({ method: "POST", body: JSON.stringify(confirmPayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "returned" }));
    await returnPrincipalRepaymentBackfill("bf-1", { expectedRevision: 1, returnReason: "补充依据" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/return",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 1, returnReason: "补充依据" })
      })
    );

    const resubmitPayload = {
      expectedRevision: 2,
      contributorKind: "person" as const,
      contributorName: "张三",
      amountYuan: "48000.0000",
      paidOn: "2026-12-01",
      paymentChannel: "external_channel" as const,
      openingTreatment: "included_in_opening" as const,
      externalChannelLabel: "原现金手工账",
      thirdPartyPayeeEnabled: false,
      evidenceReference: "补充收据002"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "pending_review" }));
    await resubmitPrincipalRepaymentBackfill("bf-1", resubmitPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/resubmit",
      expect.objectContaining({ method: "POST", body: JSON.stringify(resubmitPayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "cancelled" }));
    await cancelPrincipalRepaymentBackfill("bf-1", { expectedRevision: 2, cancelReason: "改录新单" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/cancel",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expectedRevision: 2, cancelReason: "改录新单" })
      })
    );

    const reversePayload = {
      expectedRegistrationId: "reg-2",
      idempotencyKey: "rev-1",
      reason: "金额录错",
      confirmationPassword: "secret"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "reversed" }));
    await reversePrincipalRepaymentBackfill("bf-1", reversePayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/reverse",
      expect.objectContaining({ method: "POST", body: JSON.stringify(reversePayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "draft" }));
    await withdrawPrincipalRepaymentBackfill("bf-1", { reason: "修改分摊" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "修改分摊" })
      })
    );

    const draftPayload = {
      expectedRevision: 1,
      contributorKind: "person" as const,
      contributorName: "张三",
      amountYuan: "49000.0000",
      paidOn: "2026-12-01",
      paymentChannel: "external_channel" as const,
      openingTreatment: "included_in_opening" as const,
      externalChannelLabel: "原现金手工账",
      thirdPartyPayeeEnabled: false,
      evidenceReference: "草稿更新依据"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "bf-1", status: "draft" }));
    await updatePrincipalRepaymentBackfillDraft("bf-1", draftPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/principal-repayment-backfills/bf-1/draft",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify(draftPayload) })
    );
  });

  it("formats array and string error payloads cleanly", async () => {
    apiFetch.mockResolvedValueOnce(
      Response.json({ message: ["实际收款方名称必填", "代收依据必填"] }, { status: 400 })
    );
    await expect(fetchPrincipalRepaymentBackfillDetail("bf-400")).rejects.toThrow(
      "实际收款方名称必填；代收依据必填"
    );
  });
});
