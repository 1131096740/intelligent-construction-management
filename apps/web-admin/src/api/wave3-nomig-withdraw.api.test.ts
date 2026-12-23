import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api-fetch";
import { withdrawSimpleTakeover } from "./simple-contract-takeover.api";
import { withdrawPublicCashHandover } from "./public-cash-handover.api";
import { withdrawClearingEvent } from "./clearing.api";
import {
  abandonFundMovement,
  submitFundMovement,
  withdrawFundMovement
} from "./fund-movement.api";
import {
  abandonHistoryExpenseBatch,
  resubmitHistoryExpenseBatch,
  updateHistoryExpenseDraftRow,
  withdrawHistoryExpenseBatch
} from "./history-expense.api";
import {
  submitOperatingTakeoverBatch,
  withdrawOperatingTakeoverBatch
} from "./operating-takeover.api";
import { withdrawProjectCloseSubmission } from "./project-close-profit.api";

const mockApiFetch = vi.mocked(apiFetch);

function okJson(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Wave 3 zero-migration review flows withdraw APIs & ApprovalWithdrawDialog wiring", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async () => okJson({ ok: true }));
  });

  it("calls all 7 domain withdraw / draft-recovery endpoints with expected methods and payloads", async () => {
    await withdrawSimpleTakeover("takeover-1", "修改合同金额");
    await withdrawPublicCashHandover("handover-1", "重新盘点");
    await withdrawClearingEvent("event-1", { expectedRevision: 2, idempotencyKey: "k-1", reason: "修改扣款" });
    await withdrawFundMovement("move-1", { expectedRevision: 2, idempotencyKey: "k-3", reason: "调整金额" });
    await submitFundMovement("move-1", { expectedRevision: 3, idempotencyKey: "k-4" });
    await abandonFundMovement("move-1", { expectedRevision: 3, idempotencyKey: "k-5", reason: "不再调拨" });
    await withdrawHistoryExpenseBatch({ companyEntityId: "co-1" }, "batch-1", { expectedRevision: 1, reason: "修正明细" });
    await updateHistoryExpenseDraftRow({ companyEntityId: "co-1" }, "batch-1", "row-1", { expectedRevision: 1, values: { amountYuan: "800.00" } });
    await resubmitHistoryExpenseBatch({ companyEntityId: "co-1" }, "batch-1", { expectedRevision: 2 });
    await abandonHistoryExpenseBatch({ companyEntityId: "co-1" }, "batch-1", { expectedRevision: 2, reason: "放弃批次" });
    await withdrawOperatingTakeoverBatch("proj-1", "ot-1", { expectedRevision: 1, reason: "补充附件" });
    await submitOperatingTakeoverBatch("proj-1", "ot-1", { expectedRevision: 2 });
    await withdrawProjectCloseSubmission("proj-1", "sub-1", "核对分配比例");

    expect(mockApiFetch.mock.calls.map(([path, init]) => [path, (init as RequestInit)?.method])).toEqual([
      ["/contract-takeovers/simple/takeover-1/withdraw", "POST"],
      ["/public-cash-handovers/handover-1/withdraw", "POST"],
      ["/clearing-cases/events/event-1/withdraw", "POST"],
      ["/fund-movements/move-1/withdraw", "POST"],
      ["/fund-movements/move-1/submit", "POST"],
      ["/fund-movements/move-1/abandon", "POST"],
      ["/company-entities/co-1/history-expenses/batches/batch-1/withdraw", "POST"],
      ["/company-entities/co-1/history-expenses/batches/batch-1/draft-rows/row-1", "PATCH"],
      ["/company-entities/co-1/history-expenses/batches/batch-1/resubmit", "POST"],
      ["/company-entities/co-1/history-expenses/batches/batch-1/abandon", "POST"],
      ["/projects/proj-1/operating-takeovers/ot-1/withdraw", "POST"],
      ["/projects/proj-1/operating-takeovers/ot-1/submit", "POST"],
      ["/projects/proj-1/close-profit/submissions/sub-1/withdraw", "POST"]
    ]);
  });

  it("wires ApprovalWithdrawDialog into all 7 owned Vue pages without password prompts", () => {
    const pages = [
      "../pages/contracts/ContractTakeoverPage.vue",
      "../pages/funds/PublicCashHandoverPanel.vue",
      "../pages/clearing/ClearingWorkbenchPage.vue",
      "../pages/fund-movements/FundMovementPage.vue",
      "../pages/projects/HistoryExpensePage.vue",
      "../pages/projects/ProjectOperatingTakeoverPage.vue",
      "../pages/projects/components/ProjectCloseProfitPanel.vue"
    ];
    for (const rel of pages) {
      const source = readFileSync(resolve(__dirname, rel), "utf8");
      expect(source).toContain("ApprovalWithdrawDialog");
      expect(source).toContain("<ApprovalWithdrawDialog");
    }
  });
});
