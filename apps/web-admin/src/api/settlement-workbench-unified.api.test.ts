import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./api-fetch", () => ({
  apiFetch: apiFetchMock
}));

import {
  exportSettlementWorkbenchUnified,
  fetchSettlementLedgerCrossCounts,
  fetchSettlementWorkbenchUnified
} from "./settlement-core.api";

describe("settlement-core.api Plan B unified workbench & cross-counts wrappers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetchSettlementWorkbenchUnified serializes all filter, direction, sort, and pagination params", async () => {
    const payload = {
      items: [],
      meta: { page: 2, pageSize: 20, total: 24, totalPages: 2 },
      viewCounts: { in_progress: 12, my_drafts: 3, returned_for_revision: 2, ended: 7 },
      stageCounts: {
        pending_review: 5,
        pending_confirm: 4,
        legacy_in_progress: 3,
        returned_for_revision: 2
      },
      effectiveCrossCount: {
        canReadLedger: true,
        effectiveTotal: 19,
        effectiveByCategory: { inside: 10, outside: 4, upward: 2, owner: 3 },
        unclassifiedCount: 1
      }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchSettlementWorkbenchUnified({
      view: "in_progress",
      relationship: "inside",
      stage: "pending_review",
      direction: "negative",
      projectId: "proj-1",
      keyword: "幕墙冲减",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-30",
      sort: "amount:desc",
      page: 2,
      pageSize: 20
    });

    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url] = apiFetchMock.mock.calls[0] as [string];
    expect(url).toContain("/settlements/workbench-unified?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("in_progress");
    expect(params.get("relationship")).toBe("inside");
    expect(params.get("stage")).toBe("pending_review");
    expect(params.get("direction")).toBe("negative");
    expect(params.get("projectId")).toBe("proj-1");
    expect(params.get("keyword")).toBe("幕墙冲减");
    expect(params.get("dateFrom")).toBe("2026-12-01");
    expect(params.get("dateTo")).toBe("2026-12-30");
    expect(params.get("sort")).toBe("amount:desc");
    expect(params.get("page")).toBe("2");
    expect(params.get("pageSize")).toBe("20");
  });

  it("fetchSettlementWorkbenchUnified returns safe zeroed defaults when backend returns partial/empty payload", async () => {
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchSettlementWorkbenchUnified();
    expect(result).toEqual({
      items: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      viewCounts: { in_progress: 0, my_drafts: 0, returned_for_revision: 0, ended: 0 },
      stageCounts: {
        pending_review: 0,
        pending_confirm: 0,
        legacy_in_progress: 0,
        returned_for_revision: 0
      },
      effectiveCrossCount: {
        canReadLedger: false,
        effectiveTotal: 0,
        effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0
      }
    });
  });

  it("fetchSettlementLedgerCrossCounts forwards optional projectId and falls back safely", async () => {
    const payload = {
      effectiveTotal: 15,
      effectiveByCategory: { inside: 7, outside: 3, upward: 2, owner: 2 },
      unclassifiedCount: 1,
      inProgressTotal: 6,
      inProgressByStage: {
        pending_review: 3,
        pending_confirm: 2,
        legacy_in_progress: 1
      }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchSettlementLedgerCrossCounts({ projectId: "proj-9" });
    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/settlements/ledger-cross-counts?projectId=proj-9",
      undefined
    );
  });

  it("exportSettlementWorkbenchUnified requests /settlements/workbench-unified/export with columns and direction", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-settlement-url");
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
        headers: { "Content-Disposition": "attachment; filename*=UTF-8''settlement-workbench.xlsx" }
      })
    );

    await exportSettlementWorkbenchUnified({
      view: "returned_for_revision",
      direction: "positive",
      projectId: "proj-2",
      columns: ["code", "title", "directionLabel", "amountNumeric", "returnReason"]
    });

    const [url] = apiFetchMock.mock.calls[0] as [string];
    expect(url).toContain("/settlements/workbench-unified/export?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("returned_for_revision");
    expect(params.get("direction")).toBe("positive");
    expect(params.get("projectId")).toBe("proj-2");
    expect(params.get("columns")).toBe("code,title,directionLabel,amountNumeric,returnReason");
    expect(click).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});
