import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exportCompaniesMatrixExcel,
  exportCompanyOverheadExcel,
  exportCounterpartyGlobalLedgerExcel,
  exportProjectsOverviewComparisonExcel,
  fetchCompaniesMatrixReport,
  fetchCompanyOverheadReport,
  fetchCounterpartyGlobalDetail,
  fetchCounterpartyGlobalLedger,
  fetchProjectsOverviewComparison
} from "./finance-reports.api";

const apiFetchMock = vi.fn();

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function mockExcelResponse(fileName: string): Response {
  return new Response(new Blob(["xlsx-bytes"]), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
    }
  });
}

describe("finance-reports.api", () => {
  afterEach(() => {
    apiFetchMock.mockReset();
    vi.restoreAllMocks();
  });

  it("queries counterparty global ledger and detail with exact contract query strings", async () => {
    apiFetchMock.mockResolvedValueOnce(
      mockJsonResponse({ generatedAt: "2026-12-18T00:00:00Z", summary: {}, rows: [] })
    );
    await fetchCounterpartyGlobalLedger({ keyword: " 华建建材 ", onlyWithBalance: true });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/finance-reports/counterparties?keyword=%E5%8D%8E%E5%BB%BA%E5%BB%BA%E6%9D%90&onlyWithBalance=true",
      { cache: "no-store" }
    );

    apiFetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        counterpartyKey: "bp-1",
        counterpartyName: "华建建材",
        contracts: [],
        legacyDebtOffsets: [],
        spotBalances: [],
        outboundLoans: [],
        inboundAdvances: []
      })
    );
    await fetchCounterpartyGlobalDetail("bp-1");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/counterparties/detail?counterpartyKey=bp-1",
      { cache: "no-store" }
    );
  });

  it("queries projects overview, companies matrix, and company overhead with exact paths", async () => {
    apiFetchMock.mockResolvedValueOnce(mockJsonResponse({ generatedAt: "", summary: {}, rows: [] }));
    await fetchProjectsOverviewComparison({ keyword: "一期", mode: "self_operated_general_contractor" });
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/projects-overview?keyword=%E4%B8%80%E6%9C%9F&mode=self_operated_general_contractor",
      { cache: "no-store" }
    );

    apiFetchMock.mockResolvedValueOnce(
      mockJsonResponse({ generatedAt: "", companies: [], matrix: [], netPairs: [] })
    );
    await fetchCompaniesMatrixReport();
    expect(apiFetchMock).toHaveBeenLastCalledWith("/finance-reports/companies-matrix", {
      cache: "no-store"
    });

    apiFetchMock.mockResolvedValueOnce(
      mockJsonResponse({ generatedAt: "", year: 2026, month: 8, summary: {}, monthlyRows: [], recentItems: [] })
    );
    await fetchCompanyOverheadReport({ year: 2026, month: 8 });
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/company-overhead?year=2026&month=8",
      { cache: "no-store" }
    );
  });

  it("downloads all 4 excel exports and resolves UTF-8 filenames", async () => {
    const click = vi.fn();
    const remove = vi.fn();
    const appendChild = vi.fn();
    const createElement = vi.fn(() => ({ href: "", download: "", click, remove }));
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();

    vi.stubGlobal("document", { createElement, body: { appendChild } });
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    apiFetchMock.mockResolvedValueOnce(mockExcelResponse("供应商对账2026.xlsx"));
    const r1 = await exportCounterpartyGlobalLedgerExcel({ onlyWithBalance: false });
    expect(r1.fileName).toBe("供应商对账2026.xlsx");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/counterparties/export.xlsx?onlyWithBalance=false",
      { cache: "no-store" }
    );

    apiFetchMock.mockResolvedValueOnce(mockExcelResponse("多项目对比.xlsx"));
    const r2 = await exportProjectsOverviewComparisonExcel({ mode: "all" });
    expect(r2.fileName).toBe("多项目对比.xlsx");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/projects-overview/export.xlsx?mode=all",
      { cache: "no-store" }
    );

    apiFetchMock.mockResolvedValueOnce(mockExcelResponse("三家公司分账.xlsx"));
    const r3 = await exportCompaniesMatrixExcel();
    expect(r3.fileName).toBe("三家公司分账.xlsx");
    expect(apiFetchMock).toHaveBeenLastCalledWith("/finance-reports/companies-matrix/export.xlsx", {
      cache: "no-store"
    });

    apiFetchMock.mockResolvedValueOnce(mockExcelResponse("公司费用2026.xlsx"));
    const r4 = await exportCompanyOverheadExcel({ year: 2026, month: null });
    expect(r4.fileName).toBe("公司费用2026.xlsx");
    expect(apiFetchMock).toHaveBeenLastCalledWith(
      "/finance-reports/company-overhead/export.xlsx?year=2026",
      { cache: "no-store" }
    );

    expect(click).toHaveBeenCalledTimes(4);
    expect(revokeObjectURL).toHaveBeenCalledTimes(4);
  });

  it("throws formatted Chinese CoreFlowApiError when request fails", async () => {
    apiFetchMock.mockResolvedValueOnce(mockJsonResponse({ message: "当前岗位无权查看财务总表" }, 403));
    await expect(fetchCompaniesMatrixReport()).rejects.toThrow("当前岗位无权查看财务总表");
  });
});
