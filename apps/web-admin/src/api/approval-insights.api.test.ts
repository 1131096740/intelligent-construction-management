import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchApprovalRiskSummary,
  fetchContractDiff,
  fetchDuplicateRadar
} from "./approval-insights.api";

describe("approval-insights API wrapper", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("requests /approval-insights/risk-summary with businessType and businessId", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ businessType: "payment_request", businessId: "pr-1", overallRiskLevel: "clear" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchApprovalRiskSummary("payment_request", "pr-1");
    expect(result.businessId).toBe("pr-1");
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/approval-insights/risk-summary?businessType=payment_request&businessId=pr-1"
    );
  });

  it("requests /approval-insights/contract-diff/:contractId with optional version params", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ contractId: "c-1", hasDiff: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchContractDiff("c-1", { targetVersionId: "v-2", baseVersionId: "v-1" });
    expect(result.hasDiff).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/approval-insights/contract-diff/c-1?targetVersionId=v-2&baseVersionId=v-1"
    );
  });

  it("requests /approval-insights/duplicate-radar with project, counterparty, amountCents, and fileIds", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ hasDuplicates: true, fileHashMatches: [], nearDuplicateMatches: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await fetchDuplicateRadar({
      businessType: "payment_request",
      projectId: "proj-1",
      counterpartyName: "云南钢铁",
      amountCents: "500000",
      fileIds: ["f-1", "f-2"]
    });
    expect(result.hasDuplicates).toBe(true);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/approval-insights/duplicate-radar?");
    expect(url).toContain("projectId=proj-1");
    expect(url).toContain("amountCents=500000");
    expect(url).toContain("fileIds=f-1%2Cf-2");
  });
});
