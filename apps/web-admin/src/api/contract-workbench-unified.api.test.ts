import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./api-fetch", () => ({
  apiFetch: apiFetchMock
}));

import {
  exportContractWorkbenchUnified,
  fetchContractLedgerCrossCounts,
  fetchContractWorkbenchUnified
} from "./contract-core.api";

describe("contract-core.api Plan B unified workbench & cross-counts wrappers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetchContractWorkbenchUnified builds full query params and sends numeric protocol v2 header", async () => {
    const payload = {
      items: [],
      meta: { page: 2, pageSize: 20, total: 25, totalPages: 2 },
      viewCounts: { in_progress: 25, my_drafts: 1, returned_for_revision: 2, ended: 3 },
      stageCounts: {
        in_approval: 10,
        pending_seal: 5,
        pending_archive_upload: 5,
        pending_archive_confirm_or_confirm: 5,
        returned_for_revision: 2
      },
      effectiveCrossCount: {
        effectiveTotal: 40,
        effectiveByCategory: { inside: 20, outside: 10, upward: 6, owner: 4 },
        unclassifiedCount: 0
      }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchContractWorkbenchUnified({
      view: "in_progress",
      relationship: "inside",
      stage: "pending_seal",
      sourceMode: "supplement_change",
      projectId: "proj-1",
      keyword: "钢筋",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-30",
      sort: "updatedAt:desc",
      page: 2,
      pageSize: 20
    });

    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/contracts/workbench-unified?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("in_progress");
    expect(params.get("relationship")).toBe("inside");
    expect(params.get("stage")).toBe("pending_seal");
    expect(params.get("sourceMode")).toBe("supplement_change");
    expect(params.get("projectId")).toBe("proj-1");
    expect(params.get("keyword")).toBe("钢筋");
    expect(params.get("dateFrom")).toBe("2026-12-01");
    expect(params.get("dateTo")).toBe("2026-12-30");
    expect(params.get("sort")).toBe("updatedAt:desc");
    expect(params.get("page")).toBe("2");
    expect(params.get("pageSize")).toBe("20");
    expect(init.headers).toEqual({ "x-contract-numeric-protocol": "2" });
  });

  it("fetchContractLedgerCrossCounts forwards optional projectId", async () => {
    const payload = {
      effectiveTotal: 15,
      effectiveByCategory: { inside: 8, outside: 3, upward: 2, owner: 2 },
      unclassifiedCount: 1,
      inProgressTotal: 4,
      inProgressByCategory: { inside: 2, outside: 1, upward: 1, owner: 0 }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchContractLedgerCrossCounts({ projectId: "proj-9" });
    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/contracts/ledger-cross-counts?projectId=proj-9",
      { headers: { "x-contract-numeric-protocol": "2" } }
    );
  });

  it("exportContractWorkbenchUnified requests /contracts/workbench-unified/export with filter params", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-url");
    const revokeObjectURL = vi.fn();
    const click = vi.fn();
    const remove = vi.fn();
    const appendChild = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    vi.stubGlobal("document", {
      createElement: () => ({ href: "", download: "", click, remove }),
      body: { appendChild }
    });

    apiFetchMock.mockResolvedValueOnce(
      new Response(new Blob(["xlsx-data"]), {
        status: 200,
        headers: { "Content-Disposition": "attachment; filename*=UTF-8''contract-workbench.xlsx" }
      })
    );

    await exportContractWorkbenchUnified({
      view: "returned_for_revision",
      projectId: "proj-1",
      columns: ["code", "name"]
    });

    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/contracts/workbench-unified/export?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("returned_for_revision");
    expect(params.get("projectId")).toBe("proj-1");
    expect(params.get("columns")).toBe("code,name");
    expect(init.headers).toEqual({ "x-contract-numeric-protocol": "2" });
    expect(click).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});
