import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

import { fetchSpotProcurements } from "./spot-procurement.api";
import { downloadProcurementLedger } from "./general-procurement.api";

describe("Spot & General procurement query/export parameter passthrough (Wave 4B Items 6a & 8b)", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalDocument = globalThis.document;

  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:gp-export");
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal("document", {
      createElement: () => ({
        href: "",
        download: "",
        click: vi.fn(),
        remove: vi.fn()
      }),
      body: { appendChild: vi.fn() }
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    if (originalDocument) {
      vi.stubGlobal("document", originalDocument);
    }
  });

  it("fetchSpotProcurements appends dateFrom, dateTo, and sort parameters to the query string", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], pagination: { page: 1, pageSize: 20, total: 0 } })
    });

    await fetchSpotProcurements({
      projectId: "proj-1",
      status: "approved_in_progress",
      keyword: "螺丝",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-20",
      sort: "createdAt:asc",
      page: 1,
      pageSize: 20
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(apiFetchMock.mock.calls[0]?.[0] ?? ""), "http://localhost");
    expect(url.pathname).toBe("/spot-procurements");
    expect(url.searchParams.get("dateFrom")).toBe("2026-12-01");
    expect(url.searchParams.get("dateTo")).toBe("2026-12-20");
    expect(url.searchParams.get("sort")).toBe("createdAt:asc");
    expect(url.searchParams.get("keyword")).toBe("螺丝");
  });

  it("downloadProcurementLedger forwards scope alongside other active workbench filters", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      headers: new Headers({
        "Content-Disposition": "attachment; filename*=UTF-8''%E7%BB%BC%E5%90%88%E9%87%87%E8%B4%AD.xlsx"
      }),
      blob: async () => new Blob(["xlsx"])
    });

    await downloadProcurementLedger({
      status: "drafts",
      scope: "company_daily",
      keyword: "打印纸",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-25",
      sort: "updatedAt:desc"
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(apiFetchMock.mock.calls[0]?.[0] ?? ""), "http://localhost");
    expect(url.pathname).toBe("/general-procurements/ledger-export");
    expect(url.searchParams.get("scope")).toBe("company_daily");
    expect(url.searchParams.get("status")).toBe("drafts");
    expect(url.searchParams.get("keyword")).toBe("打印纸");
  });
});
