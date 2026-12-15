import { PDFDocument } from "pdf-lib";
import PDFKit = require("pdfkit");
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { renderExpenseClaimFinalPaymentPdf } from "./expense-claim-final-payment-pdf";

function extractPdfText(buffer: Buffer): string {
  return pdfPublicTextItems(buffer)
    .map((item) => item.text)
    .join("\n")
    .replace(/戶/gu, "户");
}

describe("renderExpenseClaimFinalPaymentPdf", () => {
  it("renders a one-page A5 landscape PDF for a frozen final payment fact", async () => {
    const buffer = await renderExpenseClaimFinalPaymentPdf({
      code: "BX-20260724-001",
      companyName: "建工智管有限公司",
      paymentSubjectName: "建工智管有限公司",
      projectName: "JGXM-001 · 科技园项目",
      applicantName: "张三",
      reason: "现场交通费",
      requestedAmountCents: 12_500n,
      loanOffsetAmountCents: 2_500n,
      companyPayableAmountCents: 10_000n,
      paidAmountCents: 10_000n,
      payments: [{ paidAt: new Date("2026-07-24T00:00:00.000Z"), paymentMethod: "对公转账", amountCents: 10_000n, note: "最终付款" }]
    });

    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    const document = await PDFDocument.load(buffer);
    expect(document.getPageCount()).toBe(1);
    const { width, height } = document.getPage(0)!.getSize();
    expect(width).toBeGreaterThan(height);
    expect(width).toBeCloseTo(595.28, 1);
    expect(height).toBeCloseTo(419.53, 1);
  });

  it("renders each frozen registered payer on its own row", async () => {
    const text = jest.spyOn(PDFKit.prototype, "text");
    try {
      const buffer = await renderExpenseClaimFinalPaymentPdf({
        code: "BX-20260724-002",
        companyName: "原债务公司",
        paymentSubjectName: "当前审批主体",
        projectName: "科技园项目",
        applicantName: "张三",
        reason: "现场交通费",
        requestedAmountCents: 10_000n,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 10_000n,
        paidAmountCents: 10_000n,
        payments: [
          { paidAt: new Date("2026-07-24"), paymentMethod: "对公转账", amountCents: 4_000n, note: null, actualPayerName: "第一次登记付款公司" },
          { paidAt: new Date("2026-07-25"), paymentMethod: "对公转账", amountCents: 6_000n, note: null, actualPayerName: "第二次登记付款公司" }
        ]
      });

      expect((await PDFDocument.load(buffer)).getPageCount()).toBe(1);
      expect(text.mock.calls.map(([value]) => value)).toEqual(expect.arrayContaining([
        "详见下方付款明细", "第一次登记付款公司", "第二次登记付款公司"
      ]));
      expect(text.mock.calls.map(([value]) => value)).not.toContain("当前审批主体");
    } finally {
      text.mockRestore();
    }
  });

  it("distinguishes 报销人 vs 借款人 and renders 收款方 and 经办人 cleanly on one A5 landscape page", async () => {
    const reimbursementPdf = await renderExpenseClaimFinalPaymentPdf({
      claimType: "reimbursement",
      code: "BX-20261215-008",
      companyName: "云南建工智管有限公司",
      paymentSubjectName: "云南建工智管有限公司",
      projectName: "JGXM-002 · 西山项目",
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      payeeName: null,
      payeeAccountName: "丁文锦收款户",
      reason: "项目差旅交通费报销",
      requestedAmountCents: 185_000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 185_000n,
      paidAmountCents: 185_000n,
      payments: [
        { paidAt: new Date("2026-12-15T00:00:00.000Z"), paymentMethod: "bank_transfer", amountCents: 185_000n, note: null }
      ]
    });
    expect((await PDFDocument.load(reimbursementPdf)).getPageCount()).toBe(1);
    const reimbCompact = extractPdfText(reimbursementPdf).replace(/\s+/gu, "");
    expect(reimbCompact).toContain("报销人丁文锦");
    expect(reimbCompact).toContain("收款方丁文锦收款户");
    expect(reimbCompact).toContain("经办人路雪娟");
    expect(reimbCompact).not.toContain("借款人");

    const loanPdf = await renderExpenseClaimFinalPaymentPdf({
      claimType: "loan",
      title: "暂支备用金放款归档单",
      offsetLabel: "放款渠道",
      offsetValueText: "公共现金（现金放款）",
      payableLabel: "批准放款",
      paidLabel: "实际放款",
      code: "JK-20261215-003",
      companyName: "公共现金（现金放款）",
      paymentSubjectName: "详见下方放款明细",
      projectName: "JGXM-002 · 西山项目",
      applicantName: "王师傅",
      handlerName: "路雪娟",
      payeeName: "王师傅本人",
      reason: "现场零星周转备用金",
      requestedAmountCents: 300_000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 300_000n,
      paidAmountCents: 300_000n,
      payments: [
        { paidAt: new Date("2026-12-15T00:00:00.000Z"), paymentMethod: "cash", amountCents: 300_000n, note: null, actualPayerName: "公共现金" }
      ]
    });
    expect((await PDFDocument.load(loanPdf)).getPageCount()).toBe(1);
    const loanCompact = extractPdfText(loanPdf).replace(/\s+/gu, "");
    expect(loanCompact).toContain("借款人王师傅");
    expect(loanCompact).toContain("收款方王师傅本人");
    expect(loanCompact).toContain("经办人路雪娟");
    expect(loanCompact).not.toContain("报销人");
  });
});
