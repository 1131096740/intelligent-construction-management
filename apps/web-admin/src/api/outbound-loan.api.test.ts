import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  actOutboundLoanApproval,
  actOutboundLoanWriteOffApproval,
  attachOutboundLoanDisbursementVoucher,
  attachOutboundLoanEvidenceFile,
  cancelLoanBilateralOffset,
  cancelOutboundLoanBackfill,
  cancelOutboundLoanRepayment,
  confirmLoanBilateralOffset,
  confirmOutboundLoanBackfill,
  confirmOutboundLoanRepayment,
  createLoanBilateralOffset,
  createOutboundLoan,
  createOutboundLoanBackfill,
  createOutboundLoanRepayment,
  createOutboundLoanWriteOff,
  disburseOutboundLoan,
  downloadOutboundLoanFileWithCapability,
  fetchLoanBilateralOffsetDetail,
  fetchLoanBilateralOffsetOptions,
  fetchLoanBilateralOffsets,
  fetchLoanLedgerCompanyTransfers,
  fetchLoanLedgerEmployeeLoans,
  fetchLoanLedgerInbound,
  fetchLoanLedgerOutbound,
  fetchLoanLedgerSummary,
  fetchOutboundLoanBorrowerRepaymentPreview,
  fetchOutboundLoanBorrowerSummaries,
  fetchOutboundLoanDetail,
  fetchOutboundLoanOptions,
  fetchOutboundLoanRepaymentDetail,
  fetchOutboundLoanRepaymentOptions,
  fetchOutboundLoanRepayments,
  fetchOutboundLoanWriteOffDetail,
  fetchOutboundLoanWriteOffOptions,
  fetchOutboundLoanWriteOffs,
  fetchOutboundLoans,
  resubmitLoanBilateralOffset,
  resubmitOutboundLoan,
  resubmitOutboundLoanBackfill,
  resubmitOutboundLoanRepayment,
  returnLoanBilateralOffset,
  returnOutboundLoanBackfill,
  returnOutboundLoanRepayment,
  reverseLoanBilateralOffset,
  reverseOutboundLoanBackfill,
  reverseOutboundLoanDisbursement,
  reverseOutboundLoanRepayment,
  uploadLoanBilateralOffsetEvidenceFile,
  uploadOutboundLoanDisbursementVoucherFile,
  uploadOutboundLoanEvidenceFile,
  uploadOutboundLoanRepaymentEvidenceFile,
  uploadOutboundLoanWriteOffEvidenceFile
} from "./outbound-loan.api";

const { apiFetch, getPrivateFileDownloadTicketCapability, downloadPrivateFileByTicket } =
  vi.hoisted(() => ({
    apiFetch: vi.fn(),
    getPrivateFileDownloadTicketCapability: vi.fn(),
    downloadPrivateFileByTicket: vi.fn()
  }));

vi.mock("./api-fetch", () => ({ apiFetch }));
vi.mock("./private-file.api", () => ({
  getPrivateFileDownloadTicketCapability,
  downloadPrivateFileByTicket
}));

beforeEach(() => {
  apiFetch.mockReset();
  getPrivateFileDownloadTicketCapability.mockReset();
  downloadPrivateFileByTicket.mockReset();
});

describe("outbound-loan.api", () => {
  it("covers all OutboundLoanController read/upload/write endpoints", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ canApplyApproval: true, accounts: [] }));
    await fetchOutboundLoanOptions();
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loans/options", { cache: "no-store" });

    apiFetch.mockResolvedValueOnce(Response.json({ asOfDate: "2026-12-15", totals: {}, items: [] }));
    await fetchOutboundLoanBorrowerSummaries({
      keyword: "张三",
      overdueOnly: true,
      onlyOutstanding: false
    });
    const borrowersUrl = apiFetch.mock.calls[1]![0] as string;
    expect(borrowersUrl).toContain("/outbound-loans/borrowers?");
    const borrowersParams = new URLSearchParams(borrowersUrl.split("?")[1]);
    expect(borrowersParams.get("keyword")).toBe("张三");
    expect(borrowersParams.get("overdueOnly")).toBe("true");
    expect(borrowersParams.get("onlyOutstanding")).toBe("false");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [], readOnly: false }));
    await fetchOutboundLoans({
      entryMode: "approval",
      status: "approved_pending_disbursement",
      counterpartyKey: "person:张三",
      projectId: "p-1",
      keyword: "周转",
      overdueOnly: true,
      includeReversed: false
    });
    const loansUrl = apiFetch.mock.calls[2]![0] as string;
    expect(loansUrl).toContain("/outbound-loans?");
    const loansParams = new URLSearchParams(loansUrl.split("?")[1]);
    expect(loansParams.get("entryMode")).toBe("approval");
    expect(loansParams.get("status")).toBe("approved_pending_disbursement");
    expect(loansParams.get("counterpartyKey")).toBe("person:张三");
    expect(loansParams.get("projectId")).toBe("p-1");
    expect(loansParams.get("keyword")).toBe("周转");
    expect(loansParams.get("overdueOnly")).toBe("true");
    expect(loansParams.get("includeReversed")).toBe("false");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol/1" }));
    await fetchOutboundLoanDetail("ol/1");
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loans/ol%2F1", { cache: "no-store" });

    const file = new File(["pdf"], "loan.pdf", { type: "application/pdf" });
    apiFetch.mockResolvedValueOnce(Response.json({ id: "file-1" }));
    await uploadOutboundLoanEvidenceFile(file, "up-1");
    expect(apiFetch.mock.calls[4]![0]).toBe("/outbound-loans/evidence-file-uploads");
    expect(apiFetch.mock.calls[4]![1].body).toBeInstanceOf(FormData);

    apiFetch.mockResolvedValueOnce(Response.json({ id: "file-2" }));
    await uploadOutboundLoanDisbursementVoucherFile(file, "up-2");
    expect(apiFetch.mock.calls[5]![0]).toBe("/outbound-loans/disbursement-voucher-uploads");

    const createPayload = {
      borrowerKind: "person" as const,
      borrowerName: "张三",
      amountYuan: "50000.0000",
      preferredFundingChannel: "company" as const,
      reason: "临时周转",
      idempotencyKey: "idem-loan-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await createOutboundLoan(createPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans",
      expect.objectContaining({ method: "POST", body: JSON.stringify(createPayload) })
    );

    const actPayload = { action: "approve" as const, expectedRevision: 1, reason: "同意" };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await actOutboundLoanApproval("ol-1", actPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/actions",
      expect.objectContaining({ method: "POST", body: JSON.stringify(actPayload) })
    );

    const resubmitPayload = {
      expectedRevision: 2,
      borrowerKind: "person" as const,
      borrowerName: "张三",
      amountYuan: "45000.0000",
      preferredFundingChannel: "company" as const,
      reason: "调整金额"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await resubmitOutboundLoan("ol-1", resubmitPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/resubmit",
      expect.objectContaining({ method: "POST", body: JSON.stringify(resubmitPayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await attachOutboundLoanEvidenceFile("ol-1", { evidenceFileId: "file-1" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/evidence-file",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ evidenceFileId: "file-1" })
      })
    );

    const disbursePayload = {
      scopeKey: "company:c-1",
      openingTreatment: "post_opening_deduct" as const,
      expectedRegistrationId: "reg-1",
      amountYuan: "20000.0000",
      paidOn: "2026-12-15",
      paymentMethod: "银行转账",
      evidenceReference: "回单-001",
      sourceAllocations: [{ sourceBatchId: "sb-1", amountYuan: "20000.0000" }],
      idempotencyKey: "disb-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ disbursementId: "d-1", attachedBankFee: null, loan: { id: "ol-1" } }));
    await disburseOutboundLoan("ol-1", disbursePayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/disbursements",
      expect.objectContaining({ method: "POST", body: JSON.stringify(disbursePayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await attachOutboundLoanDisbursementVoucher("ol-1", "d/1", { voucherFileId: "file-2" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/disbursements/d%2F1/voucher",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ voucherFileId: "file-2" }) })
    );

    const revDisbPayload = {
      idempotencyKey: "rev-d-1",
      reason: "账号误选",
      confirmationPassword: "pwd"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-1" }));
    await reverseOutboundLoanDisbursement("ol-1", "d-1", revDisbPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/ol-1/disbursements/d-1/reverse",
      expect.objectContaining({ method: "POST", body: JSON.stringify(revDisbPayload) })
    );

    const backfillPayload = {
      borrowerKind: "other" as const,
      borrowerName: "合作方甲",
      amountYuan: "30000.0000",
      disbursedOn: "2026-11-01",
      fundingChannel: "external_channel" as const,
      openingTreatment: "included_in_opening" as const,
      externalChannelLabel: "历史手工台账",
      reason: "历史借款",
      evidenceReference: "借条-01",
      idempotencyKey: "bf-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await createOutboundLoanBackfill(backfillPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills",
      expect.objectContaining({ method: "POST", body: JSON.stringify(backfillPayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await confirmOutboundLoanBackfill("ol-bf-1", { expectedRevision: 1, reviewNote: "核对无误" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills/ol-bf-1/confirm",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await returnOutboundLoanBackfill("ol-bf-1", { expectedRevision: 1, returnReason: "补充借条" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills/ol-bf-1/return",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await resubmitOutboundLoanBackfill("ol-bf-1", {
      expectedRevision: 2,
      borrowerKind: "other",
      borrowerName: "合作方甲",
      amountYuan: "30000.0000",
      disbursedOn: "2026-11-01",
      fundingChannel: "external_channel",
      openingTreatment: "included_in_opening",
      externalChannelLabel: "历史手工台账",
      reason: "历史借款",
      evidenceReference: "借条-01-补"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills/ol-bf-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await cancelOutboundLoanBackfill("ol-bf-1", { expectedRevision: 2, cancelReason: "重复录入" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills/ol-bf-1/cancel",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "ol-bf-1" }));
    await reverseOutboundLoanBackfill("ol-bf-1", {
      idempotencyKey: "rev-bf-1",
      reason: "金额录错",
      confirmationPassword: "pwd"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loans/backfills/ol-bf-1/reverse",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("covers all OutboundLoanRepaymentController endpoints", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ accounts: [], borrowerSummaries: [] }));
    await fetchOutboundLoanRepaymentOptions();
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loan-repayments/options", {
      cache: "no-store"
    });

    apiFetch.mockResolvedValueOnce(Response.json({ counterpartyKey: "person:张三", ledger: {}, preview: null }));
    await fetchOutboundLoanBorrowerRepaymentPreview({
      counterpartyKey: "person:张三",
      amountYuan: "10000.0000",
      excludeRepaymentId: "r-0"
    });
    const previewUrl = apiFetch.mock.calls[1]![0] as string;
    const previewParams = new URLSearchParams(previewUrl.split("?")[1]);
    expect(previewUrl).toContain("/outbound-loan-repayments/borrower-preview?");
    expect(previewParams.get("counterpartyKey")).toBe("person:张三");
    expect(previewParams.get("amountYuan")).toBe("10000.0000");
    expect(previewParams.get("excludeRepaymentId")).toBe("r-0");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [], readOnly: false }));
    await fetchOutboundLoanRepayments({
      status: "pending_review",
      receiptChannel: "company",
      openingTreatment: "post_opening_add",
      scopeKey: "company:c-1",
      counterpartyKey: "person:张三",
      keyword: "代还",
      includeReversed: false
    });
    const listUrl = apiFetch.mock.calls[2]![0] as string;
    expect(listUrl).toContain("/outbound-loan-repayments?");
    const listParams = new URLSearchParams(listUrl.split("?")[1]);
    expect(listParams.get("status")).toBe("pending_review");
    expect(listParams.get("receiptChannel")).toBe("company");
    expect(listParams.get("openingTreatment")).toBe("post_opening_add");
    expect(listParams.get("includeReversed")).toBe("false");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await fetchOutboundLoanRepaymentDetail("rep/1");
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loan-repayments/rep%2F1", {
      cache: "no-store"
    });

    const file = new File(["img"], "repay.png", { type: "image/png" });
    apiFetch.mockResolvedValueOnce(Response.json({ id: "file-r1" }));
    await uploadOutboundLoanRepaymentEvidenceFile(file, "up-r1");
    expect(apiFetch.mock.calls[4]![0]).toBe("/outbound-loan-repayments/evidence-file-uploads");

    const createPayload = {
      borrowerKind: "person" as const,
      borrowerName: "张三",
      amountYuan: "10000.0000",
      receivedOn: "2026-12-15",
      receiptChannel: "company" as const,
      openingTreatment: "post_opening_add" as const,
      scopeKey: "company:c-1",
      expectedRegistrationId: "reg-1",
      thirdPartyPayerEnabled: true,
      actualPayerName: "李四",
      thirdPartyPayerBasis: "代为归还",
      evidenceReference: "收款回单-1",
      idempotencyKey: "rep-idem-1"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await createOutboundLoanRepayment(createPayload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments",
      expect.objectContaining({ method: "POST", body: JSON.stringify(createPayload) })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await confirmOutboundLoanRepayment("rep-1", { expectedRevision: 1, reviewNote: "核对通过" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments/rep-1/confirm",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await returnOutboundLoanRepayment("rep-1", { expectedRevision: 1, returnReason: "补充代还说明" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments/rep-1/return",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await resubmitOutboundLoanRepayment("rep-1", {
      expectedRevision: 2,
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "10000.0000",
      receivedOn: "2026-12-15",
      receiptChannel: "company",
      openingTreatment: "post_opening_add",
      scopeKey: "company:c-1",
      evidenceReference: "收款回单-2"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments/rep-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await cancelOutboundLoanRepayment("rep-1", { expectedRevision: 2, cancelReason: "放弃" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments/rep-1/cancel",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "rep-1" }));
    await reverseOutboundLoanRepayment("rep-1", {
      idempotencyKey: "rev-rep-1",
      reason: "入账有误",
      confirmationPassword: "pwd"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-repayments/rep-1/reverse",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("covers all OutboundLoanWriteOffController and LoanBilateralOffsetController endpoints", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ eligibleOrigins: [] }));
    await fetchOutboundLoanWriteOffOptions();
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loan-write-offs/options", {
      cache: "no-store"
    });

    apiFetch.mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchOutboundLoanWriteOffs({
      status: "approval_pending",
      outboundLoanId: "ol-1",
      counterpartyKey: "person:张三",
      projectId: "p-1",
      keyword: "失联"
    });
    expect(apiFetch.mock.calls[1]![0]).toContain("/outbound-loan-write-offs?");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "wo-1" }));
    await fetchOutboundLoanWriteOffDetail("wo/1");
    expect(apiFetch).toHaveBeenLastCalledWith("/outbound-loan-write-offs/wo%2F1", {
      cache: "no-store"
    });

    const file = new File(["doc"], "proof.pdf", { type: "application/pdf" });
    apiFetch.mockResolvedValueOnce(Response.json({ id: "file-w1" }));
    await uploadOutboundLoanWriteOffEvidenceFile(file, "up-w1");
    expect(apiFetch.mock.calls[3]![0]).toBe("/outbound-loan-write-offs/evidence-file-uploads");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "wo-1" }));
    await createOutboundLoanWriteOff({
      outboundLoanId: "ol-1",
      originKind: "backfill_loan",
      amountYuan: "5000.0000",
      reason: "无法追回",
      idempotencyKey: "wo-idem-1"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-write-offs",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "wo-1" }));
    await actOutboundLoanWriteOffApproval("wo-1", { action: "approve", reason: "同意核销" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/outbound-loan-write-offs/wo-1/actions",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ candidates: [], defaultOffsetOn: "2026-12-15" }));
    await fetchLoanBilateralOffsetOptions();
    expect(apiFetch).toHaveBeenLastCalledWith("/loan-bilateral-offsets/options", {
      cache: "no-store"
    });

    apiFetch.mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchLoanBilateralOffsets({
      status: "confirmed",
      counterpartyKey: "person:张三",
      keyword: "互抵",
      includeReversed: false
    });
    expect(apiFetch.mock.calls[7]![0]).toContain("/loan-bilateral-offsets?");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await fetchLoanBilateralOffsetDetail("bo/1");
    expect(apiFetch).toHaveBeenLastCalledWith("/loan-bilateral-offsets/bo%2F1", {
      cache: "no-store"
    });

    apiFetch.mockResolvedValueOnce(Response.json({ id: "file-b1" }));
    await uploadLoanBilateralOffsetEvidenceFile(file, "up-b1");
    expect(apiFetch.mock.calls[9]![0]).toBe("/loan-bilateral-offsets/evidence-file-uploads");

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await createLoanBilateralOffset({
      counterpartyKey: "person:张三",
      amountYuan: "10000.0000",
      basisText: "双方书面确认互抵",
      idempotencyKey: "bo-idem-1",
      confirmationPassword: "pwd"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await confirmLoanBilateralOffset("bo-1", {
      expectedRevision: 1,
      confirmationPassword: "pwd",
      reviewNote: "核对无误"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets/bo-1/confirm",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await returnLoanBilateralOffset("bo-1", { expectedRevision: 1, returnReason: "补充确认单" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets/bo-1/return",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await resubmitLoanBilateralOffset("bo-1", {
      expectedRevision: 2,
      amountYuan: "9000.0000",
      basisText: "已补确认单",
      keepExistingEvidenceFile: true
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets/bo-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await cancelLoanBilateralOffset("bo-1", { expectedRevision: 2, cancelReason: "撤回放弃" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets/bo-1/cancel",
      expect.objectContaining({ method: "POST" })
    );

    apiFetch.mockResolvedValueOnce(Response.json({ id: "bo-1" }));
    await reverseLoanBilateralOffset("bo-1", {
      expectedRevision: 2,
      reason: "金额有误",
      confirmationPassword: "pwd",
      idempotencyKey: "rev-bo-1"
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/loan-bilateral-offsets/bo-1/reverse",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("covers all LoanLedgerController endpoints and capability-checked private file downloads", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ receivableTotalYuan: "0.0000" }));
    await fetchLoanLedgerSummary();
    expect(apiFetch).toHaveBeenLastCalledWith("/loan-ledgers/summary", { cache: "no-store" });

    apiFetch.mockResolvedValueOnce(Response.json({ view: "by_loan", items: [] }));
    await fetchLoanLedgerOutbound({
      view: "by_loan",
      keyword: "张三",
      overdueOnly: true,
      onlyOutstanding: true,
      entryMode: "backfill",
      status: "confirmed",
      counterpartyKey: "person:张三",
      projectId: "p-1",
      includeReversed: false
    });
    const outboundUrl = apiFetch.mock.calls[1]![0] as string;
    const outboundParams = new URLSearchParams(outboundUrl.split("?")[1]);
    expect(outboundUrl).toContain("/loan-ledgers/outbound?");
    expect(outboundParams.get("view")).toBe("by_loan");
    expect(outboundParams.get("overdueOnly")).toBe("true");
    expect(outboundParams.get("onlyOutstanding")).toBe("true");
    expect(outboundParams.get("entryMode")).toBe("backfill");
    expect(outboundParams.get("includeReversed")).toBe("false");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchLoanLedgerEmployeeLoans({ keyword: "李四", onlyOutstanding: true, projectId: "p-2" });
    expect(apiFetch.mock.calls[2]![0]).toContain("/loan-ledgers/employee-loans?");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchLoanLedgerInbound({
      keyword: "王五",
      onlyOutstanding: true,
      contributorKey: "person:王五"
    });
    expect(apiFetch.mock.calls[3]![0]).toContain("/loan-ledgers/inbound?");

    apiFetch.mockResolvedValueOnce(Response.json({ items: [] }));
    await fetchLoanLedgerCompanyTransfers({
      keyword: "调剂",
      kind: "loan",
      onlyOutstanding: true,
      companyId: "co-1"
    });
    expect(apiFetch.mock.calls[4]![0]).toContain("/loan-ledgers/company-transfers?");

    getPrivateFileDownloadTicketCapability.mockResolvedValueOnce({
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
    downloadPrivateFileByTicket.mockResolvedValueOnce(undefined);
    await downloadOutboundLoanFileWithCapability("file-1", { downloadReason: "核对借条" });
    expect(getPrivateFileDownloadTicketCapability).toHaveBeenCalledWith("file-1", undefined);
    expect(downloadPrivateFileByTicket).toHaveBeenCalledWith(
      "file-1",
      { downloadReason: "核对借条" },
      undefined,
      undefined
    );

    getPrivateFileDownloadTicketCapability.mockResolvedValueOnce({
      availableActions: [],
      action: { key: "create_private_file_download_ticket", enabled: false }
    });
    await expect(downloadOutboundLoanFileWithCapability("file-denied")).rejects.toThrow(
      "当前账号无权下载该对外出借附件"
    );
    expect(downloadPrivateFileByTicket).toHaveBeenCalledTimes(1);
  });

  it("formats array and string API error responses cleanly", async () => {
    apiFetch.mockResolvedValueOnce(
      Response.json({ message: ["借款人必填", "出借金额必须大于零"] }, { status: 400 })
    );
    await expect(fetchLoanLedgerSummary()).rejects.toThrow("借款人必填；出借金额必须大于零");

    apiFetch.mockResolvedValueOnce(
      Response.json({ message: "当前账号无权查看统一借款总台账" }, { status: 403 })
    );
    await expect(fetchLoanLedgerInbound()).rejects.toThrow("当前账号无权查看统一借款总台账");
  });
});
