import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import { fetchUpwardRemittanceCompanyContext } from "./fund-account.api";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("./api-fetch", () => ({ apiFetch }));

describe("fund-account.api upward remittance company context", () => {
  beforeEach(() => apiFetch.mockReset());

  it("queries GET /fund-accounts/upward-remittance/company-context without cache and returns 3-state context", async () => {
    const context = {
      companyEntityId: "company/1",
      companyName: "我方一公司",
      companyActive: true,
      accountId: "acc-1",
      scopeKey: "company:company/1",
      hasOpening: true,
      currentRegistrationId: "reg-1",
      asOfDate: "2026-08-10",
      balanceKnown: true,
      balanceYuan: "50000.0000",
      pendingReview: false,
      occurredOn: "2026-08-15",
      canRegisterPostOpening: true,
      canRegisterHistorical: false,
      allowedTreatments: ["post_opening_add"],
      recommendedTreatment: "post_opening_add",
      blockedReason: null
    };
    apiFetch.mockResolvedValue(Response.json(context));

    await expect(
      fetchUpwardRemittanceCompanyContext("company/1", "2026-08-15")
    ).resolves.toEqual(context);

    expect(apiFetch).toHaveBeenCalledWith(
      "/fund-accounts/upward-remittance/company-context?companyEntityId=company%2F1&occurredAt=2026-08-15",
      { cache: "no-store" }
    );
  });

  it("preserves HTTP status and structured error code on failure", async () => {
    apiFetch.mockResolvedValue(
      Response.json(
        {
          code: "FUND_ACCOUNT_OPENING_REQUIRED",
          message: "收款公司尚未登记期初"
        },
        { status: 409 }
      )
    );

    const rejection = fetchUpwardRemittanceCompanyContext("co-missing");
    await expect(rejection).rejects.toBeInstanceOf(CoreFlowApiError);
    await expect(rejection).rejects.toMatchObject({
      status: 409,
      code: "FUND_ACCOUNT_OPENING_REQUIRED"
    });
  });
});
