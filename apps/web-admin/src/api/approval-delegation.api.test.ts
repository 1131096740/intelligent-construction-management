import { beforeEach, describe, expect, it, vi } from "vitest";
import { revokeApprovalDelegation } from "./approval-delegation.api";

const { mockApiFetch } = vi.hoisted(() => ({
  mockApiFetch: vi.fn()
}));

vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

describe("approval-delegation.api revokeApprovalDelegation (R1 Audit Item 12)", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("encodes delegationId and sends trimmed reason in both query string and JSON body for CDN/proxy compatibility", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "del/1?x=2", enabled: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    const res = await revokeApprovalDelegation("del/1?x=2", "  提前返岗 & 结束委托  ");
    expect(res).toMatchObject({ id: "del/1?x=2", enabled: false });
    expect(mockApiFetch).toHaveBeenCalledWith(
      `/approval-delegations/${encodeURIComponent("del/1?x=2")}?reason=${encodeURIComponent("提前返岗 & 结束委托")}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "提前返岗 & 结束委托" })
      }
    );
  });

  it("omits query string and JSON body when reason is empty or whitespace-only while still encoding delegationId", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "del#blank", enabled: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    await revokeApprovalDelegation("del#blank", "   ");
    expect(mockApiFetch).toHaveBeenCalledWith(
      `/approval-delegations/${encodeURIComponent("del#blank")}`,
      { method: "DELETE" }
    );
  });
});
