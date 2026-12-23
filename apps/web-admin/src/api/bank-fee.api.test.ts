import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiFetchModule from "./api-fetch";
import {
  BankFeeApiError,
  cancelBankFee,
  confirmBankFee,
  fetchBankFeeDetail,
  fetchBankFeeOptions,
  fetchBankFees,
  fetchBankFeeSummary,
  registerBankFee,
  resubmitBankFee,
  returnBankFee,
  reverseBankFee,
  updateBankFeeDraft,
  uploadBankFeeEvidenceFile,
  withdrawBankFee
} from "./bank-fee.api";

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("bank-fee.api", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads options, list with filters, summary, and detail with proper query strings", async () => {
    const spy = vi
      .spyOn(apiFetchModule, "apiFetch")
      .mockResolvedValueOnce(
        jsonResponse({
          costAttributionLabel: "公司日常 / 财务费用",
          feeCategories: [],
          openingTreatments: [],
          accounts: []
        })
      )
      .mockResolvedValueOnce(jsonResponse({ items: [], summary: {} }))
      .mockResolvedValueOnce(jsonResponse({ year: "2026", totalConfirmedCount: 1 }))
      .mockResolvedValueOnce(jsonResponse({ id: "bf-1", code: "SXF20261214-001" }));

    const options = await fetchBankFeeOptions();
    expect(options.costAttributionLabel).toBe("公司日常 / 财务费用");
    expect(spy).toHaveBeenNthCalledWith(1, "/bank-fees/options", { cache: "no-store" });

    await fetchBankFees({
      scopeKey: "company:co-1",
      status: "pending_review",
      entryMode: "standalone",
      feeCategory: "account_management_fee",
      year: "2026",
      includeReversed: false
    });
    expect(spy).toHaveBeenNthCalledWith(
      2,
      "/bank-fees?scopeKey=company%3Aco-1&status=pending_review&entryMode=standalone&feeCategory=account_management_fee&year=2026&includeReversed=false"
    );

    await fetchBankFeeSummary({
      year: "2026",
      companyEntityId: "co-1",
      includeIncludedInOpening: false
    });
    expect(spy).toHaveBeenNthCalledWith(
      3,
      "/bank-fees/summary?year=2026&companyEntityId=co-1&includeIncludedInOpening=false"
    );

    const detail = await fetchBankFeeDetail("bf/1");
    expect(detail.id).toBe("bf-1");
    expect(spy).toHaveBeenNthCalledWith(4, "/bank-fees/bf%2F1", { cache: "no-store" });
  });

  it("uploads evidence file as multipart FormData with idempotencyKey", async () => {
    const spy = vi
      .spyOn(apiFetchModule, "apiFetch")
      .mockResolvedValue(
        jsonResponse(
          { id: "file-1", originalName: "receipt.pdf", mimeType: "application/pdf", sizeBytes: 128 },
          201
        )
      );
    const file = new File(["pdf"], "receipt.pdf", { type: "application/pdf" });
    const uploaded = await uploadBankFeeEvidenceFile(file, "idem-upload-1");
    expect(uploaded.id).toBe("file-1");
    const [path, init] = spy.mock.calls[0]!;
    expect(path).toBe("/bank-fees/evidence-file-uploads");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.body as FormData).get("idempotencyKey")).toBe("idem-upload-1");
  });

  it("allows included_in_opening / pending_review registration without registrationId, but blocks confirmed post_opening_deduct missing registrationId", async () => {
    vi.spyOn(apiFetchModule, "apiFetch")
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: "bf-hist-1",
            status: "pending_review",
            openingTreatment: "included_in_opening",
            registrationId: null
          },
          201
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: "bf-post-bad",
            status: "confirmed",
            openingTreatment: "post_opening_deduct",
            registrationId: null
          },
          201
        )
      );

    const hist = await registerBankFee({
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-1",
      feeCategory: "sms_fee",
      amountYuan: "10.00",
      occurredOn: "2026-12-01",
      evidenceReference: "短信月费回单"
    });
    expect(hist.id).toBe("bf-hist-1");

    await expect(
      registerBankFee({
        scopeKey: "company:co-1",
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_deduct",
        idempotencyKey: "k-2",
        feeCategory: "account_management_fee",
        amountYuan: "50.00",
        occurredOn: "2026-12-14",
        evidenceReference: "账户管理费"
      })
    ).rejects.toThrow("回执尚未确认");
  });

  it("sends confirm, return, resubmit, cancel, and reversal mutations to exact endpoints", async () => {
    const spy = vi
      .spyOn(apiFetchModule, "apiFetch")
      .mockImplementation(async () => jsonResponse({ id: "bf-1", status: "confirmed" }));

    await confirmBankFee("bf-1", { expectedRevision: 1, reviewNote: "核对无误", idempotencyKey: "c-1" });
    await returnBankFee("bf-1", { expectedRevision: 1, returnReason: "摘要不完整" });
    await withdrawBankFee("bf-1", { expectedRevision: 1, reason: "金额重核" });
    await updateBankFeeDraft("bf-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      feeCategory: "other",
      amountYuan: "18.00",
      occurredOn: "2026-12-01",
      evidenceReference: "草稿修订"
    });
    await resubmitBankFee("bf-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      feeCategory: "other",
      amountYuan: "20.00",
      occurredOn: "2026-12-01",
      evidenceReference: "补齐摘要"
    });
    await cancelBankFee("bf-1", { expectedRevision: 2, cancelReason: "重复录入放弃" });
    await reverseBankFee("bf-1", {
      expectedRegistrationId: "reg-2",
      idempotencyKey: "rev-1",
      reason: "金额录错",
      confirmationPassword: "secret"
    });

    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      "/bank-fees/bf-1/confirm",
      "/bank-fees/bf-1/return",
      "/bank-fees/bf-1/withdraw",
      "/bank-fees/bf-1/draft",
      "/bank-fees/bf-1/resubmit",
      "/bank-fees/bf-1/cancel",
      "/bank-fees/bf-1/reversals"
    ]);
    expect(spy.mock.calls[2]?.[1]?.method).toBe("POST");
    expect(spy.mock.calls[3]?.[1]?.method).toBe("PATCH");
  });

  it("maps array validation errors into BankFeeApiError with definiteNoWrite flag", async () => {
    vi.spyOn(apiFetchModule, "apiFetch").mockImplementation(async () =>
      jsonResponse({ message: ["请填写银行扣费金额（元）", "请填写实际扣费日期"] }, 400)
    );

    await expect(fetchBankFees()).rejects.toMatchObject({
      name: "BankFeeApiError",
      status: 400,
      definiteNoWrite: true
    });
    try {
      await fetchBankFees();
    } catch (error) {
      expect(error).toBeInstanceOf(BankFeeApiError);
    }
  });
});
