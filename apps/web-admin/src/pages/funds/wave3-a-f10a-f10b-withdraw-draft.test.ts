import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonFundCorrection,
  resubmitFundCorrection,
  updateFundCorrectionDraft
} from "../../api/fund-account.api";
import { actOnFundAccountTransfer } from "../../api/fund-account-transfer.api";
import {
  abandonPaymentCorrection,
  resubmitPaymentCorrection,
  updatePaymentCorrectionDraft,
  withdrawPaymentCorrection
} from "../../api/payment-financial.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 3 Class A, F10a, F10b frontend APIs & ApprovalWithdrawDialog + draft UI closures", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("Class A: FundAccountsPage & FundAccountLedgerPanel integrate ApprovalWithdrawDialog and draft edit/resubmit/abandon APIs", async () => {
    const accountsPage = readFileSync(resolve(__dirname, "FundAccountsPage.vue"), "utf8");
    const ledgerPanel = readFileSync(resolve(__dirname, "components/FundAccountLedgerPanel.vue"), "utf8");

    expect(accountsPage).toContain("<ApprovalWithdrawDialog");
    expect(accountsPage).toContain("仅保存草稿");
    expect(accountsPage).toContain("保存并重新提交复核");
    expect(accountsPage).toContain("放弃余额核对更正草稿");
    expect(accountsPage).toContain("jg-work-items-sync");
    expect(ledgerPanel).toContain("open-draft-edit");
    expect(ledgerPanel).toContain("open-draft-abandon");
    expect(ledgerPanel).toContain("编辑草稿 / 重提");
    expect(ledgerPanel).toContain("放弃草稿");

    apiFetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "reg-2", status: "draft" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "reg-2", status: "pending_review" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "reg-2", status: "abandoned" }) });

    await updateFundCorrectionDraft("reg-2", {
      balanceYuan: "5000.0000",
      asOfDate: "2026-10-12",
      evidenceReference: "回单",
      reconciliationNote: "说明",
      reason: "核对",
      sources: []
    });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      "/fund-accounts/registrations/reg-2/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await resubmitFundCorrection("reg-2", {});
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      2,
      "/fund-accounts/registrations/reg-2/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    await abandonFundCorrection("reg-2", { reason: "取消" });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      3,
      "/fund-accounts/registrations/reg-2/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("F10a: FundAccountTransfers integrates ApprovalWithdrawDialog and draft edit/resubmit/abandon actions", async () => {
    const source = readFileSync(resolve(__dirname, "FundAccountTransfers.vue"), "utf8");

    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain('draft: "草稿"');
    expect(source).toContain('abandoned: "已放弃"');
    expect(source).toContain("撤回至草稿");
    expect(source).toContain("编辑草稿 / 重提");
    expect(source).toContain("仅保存草稿");
    expect(source).toContain("保存并重新提交");
    expect(source).toContain("放弃转款");
    expect(source).toContain("jg-work-items-sync");

    apiFetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "tr-1", revision: 2, status: "draft" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "tr-1", revision: 3, status: "draft" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "tr-1", revision: 4, status: "abandoned" }) });

    const w = await actOnFundAccountTransfer("tr-1", {
      idempotencyKey: "k-1",
      expectedRevision: 1,
      action: "withdraw"
    });
    expect(w.status).toBe("draft");

    const e = await actOnFundAccountTransfer("tr-1", {
      idempotencyKey: "k-2",
      expectedRevision: 2,
      action: "edit_draft",
      evidenceReference: "新依据",
      transferredOn: "2026-10-12",
      lines: [{ sourceBatchId: "sb-1", amountYuan: "100" }]
    });
    expect(e.status).toBe("draft");

    const a = await actOnFundAccountTransfer("tr-1", {
      idempotencyKey: "k-3",
      expectedRevision: 3,
      action: "abandon"
    });
    expect(a.status).toBe("abandoned");
  });

  it("F10b: PaymentExecutionCorrectionRefundPanel integrates ApprovalWithdrawDialog and draft edit/resubmit/abandon APIs", async () => {
    const source = readFileSync(
      resolve(__dirname, "../payments/components/PaymentExecutionCorrectionRefundPanel.vue"),
      "utf8"
    );

    expect(source).toContain("<ApprovalWithdrawDialog");
    expect(source).toContain("撤回至草稿");
    expect(source).toContain("草稿状态的实付更正");
    expect(source).toContain("编辑草稿 / 重提");
    expect(source).toContain("仅保存草稿");
    expect(source).toContain("保存并重新提交复核");
    expect(source).toContain("放弃草稿");
    expect(source).toContain("jg-work-items-sync");

    apiFetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ correctionId: "c-1", status: "draft" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ correctionId: "c-1", status: "draft" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ correctionId: "c-1", status: "pending_confirm" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ correctionId: "c-1", status: "abandoned" }) });

    await withdrawPaymentCorrection("c-1", { reason: "重核" });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      1,
      "/payment-financial/corrections/c-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );

    await updatePaymentCorrectionDraft("c-1", {
      correctedAmountCents: "95000",
      correctedPaidAt: "2026-10-08",
      correctionReason: "修正金额"
    });
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      2,
      "/payment-financial/corrections/c-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await resubmitPaymentCorrection("c-1", {});
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      3,
      "/payment-financial/corrections/c-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    await abandonPaymentCorrection("c-1", {});
    expect(apiFetchMock).toHaveBeenNthCalledWith(
      4,
      "/payment-financial/corrections/c-1/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });
});
