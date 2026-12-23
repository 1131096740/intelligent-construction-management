import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreFlowApiError } from "./core-flow-http.helpers";
import {
  exportFundAccountLedgerExcel,
  fetchFundAccountTabBadges,
  fetchUpwardRemittanceCompanyContext
} from "./fund-account.api";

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

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls GET /fund-account-ledger/export.xlsx with active filters, decodes filename, and propagates errors", async () => {
    const click = vi.fn();
    const remove = vi.fn();
    const anchor = { href: "", download: "", click, remove };
    const createObjectURL = vi.fn(() => "blob:ledger-xlsx");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => anchor),
      body: { appendChild: vi.fn() }
    });

    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    apiFetch.mockResolvedValueOnce(
      new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition":
            "attachment; filename*=UTF-8''%E6%88%91%E6%96%B9%E4%B8%80%E5%85%AC%E5%8F%B8-%E8%B5%84%E9%87%91%E6%98%8E%E7%BB%86.xlsx"
        }
      })
    );

    const outcome = await exportFundAccountLedgerExcel({
      scopeKey: "company:co-1",
      dateFrom: "2026-08-01",
      dateTo: "2026-08-31",
      direction: "inflow",
      businessKindGroup: "upward_remittance",
      keyword: "回单",
      includeNonEffective: true,
      includeOpeningIncluded: false
    });

    expect(apiFetch).toHaveBeenCalledWith(
      "/fund-account-ledger/export.xlsx?scopeKey=company%3Aco-1&dateFrom=2026-08-01&dateTo=2026-08-31&direction=inflow&businessKindGroup=upward_remittance&keyword=%E5%9B%9E%E5%8D%95&includeNonEffective=true&includeOpeningIncluded=false",
      { cache: "no-store" }
    );
    expect(outcome.fileName).toBe("我方一公司-资金明细.xlsx");
    expect(anchor.download).toBe("我方一公司-资金明细.xlsx");
    expect(click).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:ledger-xlsx");

    apiFetch.mockResolvedValueOnce(
      Response.json(
        { code: "FORBIDDEN", message: "当前角色无权导出该资金明细账" },
        { status: 403 }
      )
    );
    await expect(exportFundAccountLedgerExcel()).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN"
    });
  });

  it("queries GET /fund-accounts/tab-badges and returns structured badge counts", async () => {
    const badges = {
      offlineBackfills: { pending: 1, returned: 0 },
      cashReturns: { pending: 2, returned: 1 },
      advances: { pending: 0, returned: 0 },
      nonOpIncomes: { pending: 3, returned: 0 },
      companyPoolReceipts: { pending: 0, returned: 0 },
      legacyDebtOffsets: { pending: 1 },
      principalBackfills: { pending: 2, returned: 1 },
      bankFees: { pending: 0, returned: 2 }
    };
    apiFetch.mockResolvedValueOnce(Response.json(badges));

    await expect(fetchFundAccountTabBadges()).resolves.toEqual(badges);
    expect(apiFetch).toHaveBeenCalledWith("/fund-accounts/tab-badges", {
      responseIsCurrent: undefined
    });
  });

  it("filters out English technical error items without discarding readable Chinese details", async () => {
    apiFetch.mockResolvedValueOnce(
      Response.json(
        {
          code: "DRAFT_VALIDATION_FAILED",
          message: "提交内容格式不正确，请检查后重试",
          errors: ["previousRegistrationId 不是允许提交的字段", "请填写真实核对日期"]
        },
        { status: 400 }
      )
    );

    await expect(fetchUpwardRemittanceCompanyContext("co-1")).rejects.toMatchObject({
      status: 400,
      code: "DRAFT_VALIDATION_FAILED",
      message: "提交内容格式不正确，请检查后重试：请填写真实核对日期"
    });
  });
});
