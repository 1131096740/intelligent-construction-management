import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resubmitLoanBilateralOffset,
  saveLoanBilateralOffsetDraft,
  saveOutboundLoanBackfillDraft,
  saveOutboundLoanRepaymentDraft,
  withdrawLoanBilateralOffset,
  withdrawOutboundLoanBackfill,
  withdrawOutboundLoanRepayment
} from "../../api/outbound-loan.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 3: D6 Backfill, D7 Repayment, D8 Bilateral Offset withdraw-to-draft & counterparty edit", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: "rec-1", status: "draft", revision: 2 })
    });
  });

  it("calls withdraw and draft PATCH endpoints for D6, D7, D8 and passes counterpartyKey on D8 resubmit", async () => {
    await withdrawOutboundLoanBackfill("bf-1", { expectedRevision: 1, reason: "调整金额" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loans/backfills/bf-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );

    await saveOutboundLoanBackfillDraft("bf-1", {
      expectedRevision: 1,
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "10000.00",
      disbursedOn: "2026-12-10",
      fundingChannel: "external_channel",
      openingTreatment: "included_in_opening",
      externalChannelLabel: "旧账",
      reason: "历史出借",
      evidenceReference: "凭证 1"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loans/backfills/bf-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await withdrawOutboundLoanRepayment("rp-1", { expectedRevision: 1 });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loan-repayments/rp-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );

    await saveOutboundLoanRepaymentDraft("rp-1", {
      expectedRevision: 1,
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "5000.00",
      receivedOn: "2026-12-10",
      receiptChannel: "external_channel",
      openingTreatment: "included_in_opening",
      externalChannelLabel: "旧账",
      evidenceReference: "收款 1"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loan-repayments/rp-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await withdrawLoanBilateralOffset("bi-1", { expectedRevision: 1 });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/loan-bilateral-offsets/bi-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );

    await saveLoanBilateralOffsetDraft("bi-1", {
      expectedRevision: 1,
      counterpartyKey: "person:李四",
      amountYuan: "8000.00",
      offsetOn: "2026-12-12",
      basisText: "对账单"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/loan-bilateral-offsets/bi-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: expect.stringContaining('"counterpartyKey":"person:李四"')
      })
    );

    await resubmitLoanBilateralOffset("bi-1", {
      expectedRevision: 2,
      counterpartyKey: "construction_enterprise:bp-9",
      amountYuan: "8000.00",
      offsetOn: "2026-12-12",
      basisText: "对账单重提"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/loan-bilateral-offsets/bi-1/resubmit",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"counterpartyKey":"construction_enterprise:bp-9"')
      })
    );
  });

  it("wires ApprovalWithdrawDialog (optional reason, no password) and draft actions on all 3 detail pages", () => {
    const pages = [
      "OutboundLoanBackfillDetailPage.vue",
      "OutboundLoanRepaymentDetailPage.vue",
      "LoanBilateralOffsetDetailPage.vue"
    ];
    for (const file of pages) {
      const source = readFileSync(resolve(__dirname, file), "utf8");
      expect(source).toContain("ApprovalWithdrawDialog");
      expect(source).toContain("撤回至草稿");
      expect(source).toContain("编辑草稿 / 重新提交");
      expect(source).toContain("放弃草稿");
    }
  });

  it("unlocks counterpartyKey editing on LoanBilateralOffsetFormPage while preserving fallback option and UserFormDraft", () => {
    const source = readFileSync(resolve(__dirname, "LoanBilateralOffsetFormPage.vue"), "utf8");
    expect(source).not.toContain("重提单据不可变更往来对象");
    expect(source).toContain("原已选对象");
    expect(source).toContain("counterpartyKey: form.counterpartyKey.trim()");
    expect(source).toContain("saveLoanBilateralOffsetDraft");
    expect(source).toContain("useServerFormDraft");
    expect(source).toContain("JgFormDraftBar");
  });

  it("preserves UserFormDraft and financial bankFee rule on OutboundLoanBackfillFormPage and OutboundLoanRepaymentFormPage", () => {
    const backfillSource = readFileSync(
      resolve(__dirname, "OutboundLoanBackfillFormPage.vue"),
      "utf8"
    );
    expect(backfillSource).toContain("saveOutboundLoanBackfillDraft");
    expect(backfillSource).toContain("cancelOutboundLoanBackfill");
    expect(backfillSource).toContain("!isResubmit.value &&");
    expect(backfillSource).toContain("useServerFormDraft");
    expect(backfillSource).toContain("JgFormDraftBar");

    const repaySource = readFileSync(
      resolve(__dirname, "OutboundLoanRepaymentFormPage.vue"),
      "utf8"
    );
    expect(repaySource).toContain("saveOutboundLoanRepaymentDraft");
    expect(repaySource).toContain("cancelOutboundLoanRepayment");
    expect(repaySource).toContain("useServerFormDraft");
    expect(repaySource).toContain("JgFormDraftBar");
  });
});
