import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonSignedContractChangeDraft,
  resubmitSignedContractChangeDraft,
  updateSignedContractChangeDraft,
  withdrawSignedContractArchiveV2Review,
  withdrawSignedContractChange
} from "../api/contract-core.api";
import {
  abandonEconomicReviewDraft,
  resubmitEconomicReviewDraft,
  updateEconomicReviewDraft,
  withdrawEconomicReview
} from "../api/contract-economic-review.api";
import {
  abandonBankVerificationDraft,
  resubmitBankVerificationDraft,
  updateBankVerificationDraft,
  withdrawBankVerification
} from "../api/contract-bank-verification.api";
import {
  abandonContractProxyExecutionDraft,
  resubmitContractProxyExecutionDraft,
  updateContractProxyExecutionDraft,
  withdrawContractProxyExecution
} from "../api/contract-proxy-execution.api";
import {
  abandonUpwardAmountDraft,
  resubmitUpwardAmountDraft,
  updateUpwardAmountDraft,
  withdrawUpwardAmount
} from "../api/upward-contract-amount.api";
import {
  abandonReceiptMatchDraft,
  resubmitReceiptMatchDraft,
  updateReceiptMatchDraft,
  withdrawReceiptMatch
} from "../api/upward-receipt-match.api";

const fetchMock = vi.fn();
vi.mock("../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => fetchMock(...args)
}));

function okJson(payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Wave 3 E1/E2 & F5 frontend API clients", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => okJson({ status: "ok" }));
  });

  it("wires E1 signed-change withdraw, draft PATCH, resubmit, and abandon endpoints", async () => {
    await withdrawSignedContractChange("ver/1", "chg/1", { reason: "修改金额" });
    await updateSignedContractChangeDraft("ver/1", "chg/1", { summary: "新说明", amountDeltaYuan: "100.0000" });
    await resubmitSignedContractChangeDraft("ver/1", "chg/1", { summary: "新说明" });
    await abandonSignedContractChangeDraft("ver/1", "chg/1", { reason: "放弃" });

    expect(fetchMock.mock.calls.map(([path, init]) => [path, (init as RequestInit | undefined)?.method])).toEqual([
      ["/contracts/ver%2F1/signed-changes/chg%2F1/withdraw", "POST"],
      ["/contracts/ver%2F1/signed-changes/chg%2F1/draft", "PATCH"],
      ["/contracts/ver%2F1/signed-changes/chg%2F1/resubmit", "POST"],
      ["/contracts/ver%2F1/signed-changes/chg%2F1/abandon", "POST"]
    ]);
  });

  it("wires E2 V2 archive submission withdraw endpoint without password", async () => {
    await withdrawSignedContractArchiveV2Review("ver/2", "rev/2", { reason: "漏页" }, () => true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/contracts/ver%2F2/signed-archive-submissions/rev%2F2/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "漏页" })
      })
    );
  });

  it("wires all 5 F5 ledger review withdraw, draft PATCH, resubmit, and abandon endpoints", async () => {
    await withdrawEconomicReview("er/1", { reason: "调整" });
    await updateEconomicReviewDraft("er/1", { reason: "新说明" });
    await resubmitEconomicReviewDraft("er/1", {});
    await abandonEconomicReviewDraft("er/1", {});

    await withdrawBankVerification("bv/1", {});
    await updateBankVerificationDraft("bv/1", { bankReference: "NEW-REF" });
    await resubmitBankVerificationDraft("bv/1", {});
    await abandonBankVerificationDraft("bv/1", {});

    await withdrawContractProxyExecution("px/1", {});
    await updateContractProxyExecutionDraft("px/1", { reason: "调整" });
    await resubmitContractProxyExecutionDraft("px/1", {});
    await abandonContractProxyExecutionDraft("px/1", {});

    await withdrawUpwardAmount("ua/1", {});
    await updateUpwardAmountDraft("ua/1", { reason: "调整" });
    await resubmitUpwardAmountDraft("ua/1", {});
    await abandonUpwardAmountDraft("ua/1", {});

    await withdrawReceiptMatch("rm/1", {});
    await updateReceiptMatchDraft("rm/1", { reason: "调整" });
    await resubmitReceiptMatchDraft("rm/1", {});
    await abandonReceiptMatchDraft("rm/1", {});

    expect(fetchMock.mock.calls.map(([path, init]) => [path, (init as RequestInit | undefined)?.method])).toEqual([
      ["/contract-economic-reviews/er%2F1/withdraw", "POST"],
      ["/contract-economic-reviews/er%2F1/draft", "PATCH"],
      ["/contract-economic-reviews/er%2F1/resubmit", "POST"],
      ["/contract-economic-reviews/er%2F1/abandon", "POST"],
      ["/contract-bank-verifications/bv%2F1/withdraw", "POST"],
      ["/contract-bank-verifications/bv%2F1/draft", "PATCH"],
      ["/contract-bank-verifications/bv%2F1/resubmit", "POST"],
      ["/contract-bank-verifications/bv%2F1/abandon", "POST"],
      ["/contract-proxy-executions/px%2F1/withdraw", "POST"],
      ["/contract-proxy-executions/px%2F1/draft", "PATCH"],
      ["/contract-proxy-executions/px%2F1/resubmit", "POST"],
      ["/contract-proxy-executions/px%2F1/abandon", "POST"],
      ["/upward-contract-amount-revisions/ua%2F1/withdraw", "POST"],
      ["/upward-contract-amount-revisions/ua%2F1/draft", "PATCH"],
      ["/upward-contract-amount-revisions/ua%2F1/resubmit", "POST"],
      ["/upward-contract-amount-revisions/ua%2F1/abandon", "POST"],
      ["/upward-receipt-matches/rm%2F1/withdraw", "POST"],
      ["/upward-receipt-matches/rm%2F1/draft", "PATCH"],
      ["/upward-receipt-matches/rm%2F1/resubmit", "POST"],
      ["/upward-receipt-matches/rm%2F1/abandon", "POST"]
    ]);
  });
});

describe("Wave 3 E1/E2 & F5 UI components integration", () => {
  const readRelative = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("integrates ApprovalWithdrawDialog and draft edit/resubmit/abandon across all 7 UI surfaces", () => {
    const panelsWithDraftLifecycle = [
      "../pages/contracts/SignedContractChanges.vue",
      "./ContractEconomicReviewPanel.vue",
      "./ContractBankVerificationPanel.vue",
      "./ContractProxyExecutionPanel.vue",
      "./UpwardContractAmountPanel.vue",
      "./UpwardReceiptMatchPanel.vue"
    ];
    for (const file of panelsWithDraftLifecycle) {
      const src = readRelative(file);
      expect(src).toContain("<ApprovalWithdrawDialog");
      expect(src).toContain("broadcastWorkItemsMutated");
      expect(src).toContain("编辑草稿");
      expect(src).toContain("重新提交");
      expect(src).toContain("放弃草稿");
    }

    const v2Archive = readRelative("../pages/contracts/ContractSignedArchiveDualReviewSection.vue");
    expect(v2Archive).toContain("<ApprovalWithdrawDialog");
    expect(v2Archive).toContain("withdrawSignedContractArchiveV2Review");
    expect(v2Archive).toContain("撤回归档提交");
    expect(v2Archive).toContain("broadcastWorkItemsMutated");
  });
});
