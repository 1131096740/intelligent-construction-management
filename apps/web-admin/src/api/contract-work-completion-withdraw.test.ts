import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const mockApiFetch = vi.fn();
vi.mock("./api-fetch", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args)
}));

import { withdrawWorkCompletion } from "./contract-core.api";

describe("Wave 2: ContractWorkCompletion withdrawal API & UI", () => {
  it("calls POST /contracts/:versionId/work-completions/:entryId/withdrawal with optional reason", async () => {
    mockApiFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "entry-1", approvalInstanceId: "round-1", status: "draft" }), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      })
    );

    const res = await withdrawWorkCompletion("ver/1", "entry/1", { reason: "修改金额" });
    expect(res).toEqual({ id: "entry-1", approvalInstanceId: "round-1", status: "draft" });
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/contracts/ver%2F1/work-completions/entry%2F1/withdrawal",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "修改金额" })
      })
    );
  });

  it("ContractWorkCompletionSection renders withdraw button and password-free TDesign confirmation dialog", () => {
    const sfc = readFileSync(
      resolve(__dirname, "../pages/contracts/ContractWorkCompletionSection.vue"),
      "utf8"
    );
    expect(sfc).toContain('v-if="entry.canWithdrawApproval"');
    expect(sfc).toContain("撤回审批");
    expect(sfc).toContain('header="撤回履约审批"');
    expect(sfc).toContain("撤回原因（选填）");
    expect(sfc).toContain("withdrawWorkCompletion");
    const withdrawDialogSection = sfc.slice(sfc.indexOf('header="撤回履约审批"'));
    expect(withdrawDialogSection).not.toContain('type="password"');
  });
});
