import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exportInternalBankLedgerExcel,
  fetchInternalBankLedger,
  fetchInternalBankProjectFlows
} from "./internal-bank.api";

const mockApiFetch = vi.fn();

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

describe("internal-bank.api", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("queries GET /fund-account-internal-bank with formatted query parameters", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          physicalTotalBalanceYuan: "400000.00",
          projects: []
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const data = await fetchInternalBankLedger({
      asOfDate: "2026-12-18",
      keyword: "水务局",
      onlyWithPosition: true
    });

    expect(data.physicalTotalBalanceYuan).toBe("400000.00");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/fund-account-internal-bank?asOfDate=2026-12-18&keyword=%E6%B0%B4%E5%8A%A1%E5%B1%80&onlyWithPosition=true",
      { cache: "no-store" }
    );
  });

  it("queries GET /fund-account-internal-bank/projects/:projectId/flows", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ flows: [], totalCount: 0 }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    const data = await fetchInternalBankProjectFlows("proj-a", "2026-12-18");
    expect(data.totalCount).toBe(0);
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/fund-account-internal-bank/projects/proj-a/flows?asOfDate=2026-12-18",
      { cache: "no-store" }
    );
  });

  it("downloads Excel workbook from GET /fund-account-internal-bank/export.xlsx and decodes UTF-8 filename", async () => {
    const click = vi.fn();
    const remove = vi.fn();
    const anchor = { href: "", download: "", click, remove };
    const createObjectURL = vi.fn(() => "blob:internal-bank-xlsx");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => anchor),
      body: { appendChild: vi.fn() }
    });

    mockApiFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition":
            "attachment; filename*=UTF-8''%E9%9B%86%E5%9B%A2%E8%B5%84%E9%87%91%E6%B1%A0%E6%80%BB%E8%A1%A8.xlsx"
        }
      })
    );

    const result = await exportInternalBankLedgerExcel({ asOfDate: "2026-12-18" });
    expect(result.fileName).toBe("集团资金池总表.xlsx");
    expect(anchor.download).toBe("集团资金池总表.xlsx");
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/fund-account-internal-bank/export.xlsx?asOfDate=2026-12-18",
      { cache: "no-store" }
    );
    expect(click).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:internal-bank-xlsx");
  });
});
