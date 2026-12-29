import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./api-fetch", () => ({
  apiFetch: apiFetchMock
}));

import {
  exportPaymentWorkbenchUnified,
  fetchPaymentLedgerCrossCounts,
  fetchPaymentWorkbenchUnified
} from "./payment-core.api";

describe("payment-core.api Plan B unified workbench & cross-counts wrappers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetchPaymentWorkbenchUnified serializes all filter, sort, and pagination params", async () => {
    const payload = {
      items: [],
      meta: { page: 2, pageSize: 20, total: 24, totalPages: 2 },
      viewCounts: { in_progress: 12, my_drafts: 3, returned_for_revision: 2, ended: 7 },
      stageCounts: {
        in_approval: 4,
        approved_pending_payment: 3,
        partially_paid: 3,
        pending_confirm: 2,
        returned_for_revision: 2
      },
      paidLedgerCrossCount: {
        canReadLedger: true,
        paidTotal: 19,
        paidByCategory: { inside: 12, outside: 5, non_contract: 2 },
        unclassifiedCount: 0
      }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchPaymentWorkbenchUnified({
      view: "in_progress",
      relationship: "inside",
      stage: "partially_paid",
      projectId: "proj-1",
      keyword: "钢筋款",
      dateFrom: "2026-12-01",
      dateTo: "2026-12-30",
      sort: "amount:desc",
      page: 2,
      pageSize: 20
    });

    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url] = apiFetchMock.mock.calls[0] as [string];
    expect(url).toContain("/payments/workbench-unified?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("in_progress");
    expect(params.get("relationship")).toBe("inside");
    expect(params.get("stage")).toBe("partially_paid");
    expect(params.get("projectId")).toBe("proj-1");
    expect(params.get("keyword")).toBe("钢筋款");
    expect(params.get("dateFrom")).toBe("2026-12-01");
    expect(params.get("dateTo")).toBe("2026-12-30");
    expect(params.get("sort")).toBe("amount:desc");
    expect(params.get("page")).toBe("2");
    expect(params.get("pageSize")).toBe("20");
  });

  it("fetchPaymentLedgerCrossCounts forwards optional projectId", async () => {
    const payload = {
      paidTotal: 11,
      paidByCategory: { inside: 6, outside: 3, non_contract: 1 },
      unclassifiedCount: 1,
      inProgressTotal: 5,
      inProgressByStage: {
        in_approval: 2,
        approved_pending_payment: 1,
        partially_paid: 1,
        pending_confirm: 1
      }
    };
    apiFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    );

    const result = await fetchPaymentLedgerCrossCounts({ projectId: "proj-9" });
    expect(result).toEqual(payload);
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/payments/ledger-cross-counts?projectId=proj-9",
      undefined
    );
  });

  it("exportPaymentWorkbenchUnified requests /payments/workbench-unified/export with columns", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-payment-url");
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
        headers: { "Content-Disposition": "attachment; filename*=UTF-8''payment-workbench.xlsx" }
      })
    );

    await exportPaymentWorkbenchUnified({
      view: "ended",
      projectId: "proj-2",
      columns: ["code", "title", "payableAmountNumeric", "paidAmountNumeric"]
    });

    const [url] = apiFetchMock.mock.calls[0] as [string];
    expect(url).toContain("/payments/workbench-unified/export?");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("view")).toBe("ended");
    expect(params.get("projectId")).toBe("proj-2");
    expect(params.get("columns")).toBe("code,title,payableAmountNumeric,paidAmountNumeric");
    expect(click).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });
});
