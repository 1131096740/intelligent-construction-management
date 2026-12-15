import { resolve } from "node:path";
import PDFDocument = require("pdfkit");
import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import { formatChineseUppercaseMoney } from "../contract-document/contract-docx-renderer";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { approvalDate } from "../approval/approval-date";

const FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");

export type ExpenseClaimFinalPaymentPdfInput = {
  claimType?: "reimbursement" | "loan" | "incidental_expense";
  title?: string;
  footerText?: string;
  applicantLabel?: string;
  offsetLabel?: string;
  offsetValueText?: string;
  payableLabel?: string;
  paidLabel?: string;
  code: string;
  companyName: string;
  paymentSubjectName: string;
  projectName: string;
  applicantName: string;
  handlerName?: string | null;
  payeeName?: string | null;
  payeeAccountName?: string | null;
  reason: string;
  requestedAmountCents: bigint;
  requestedAmountYuan?: string | null;
  loanOffsetAmountCents: bigint;
  companyPayableAmountCents: bigint;
  paidAmountCents: bigint;
  linkedProcurementSummary?: string;
  payments: Array<{
    paidAt: Date;
    paymentMethod: string;
    amountCents: bigint;
    note: string | null;
    actualPayerName?: string;
    paymentBatch?: { code: string; claimCount: number; totalAmountCents: bigint } | null;
  }>;
};

/** 最终付讫版独立于审批完成版，冻结实际公司补付事实，不覆盖审批 PDF。 */
export async function renderExpenseClaimFinalPaymentPdf(input: ExpenseClaimFinalPaymentPdfInput): Promise<Buffer> {
  const margin = 20;
  const doc = new PDFDocument({ size: "A5", layout: "landscape", margin });
  doc.registerFont("cn", FONT_PATH);
  doc.font("cn");
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolvePromise, rejectPromise) => {
    doc.on("end", () => resolvePromise(Buffer.concat(chunks)));
    doc.on("error", rejectPromise);
  });
  const width = doc.page.width - margin * 2;
  doc.fontSize(17).text(input.title ?? "费用报销付讫归档单", margin, 16, { width, align: "center" });
  let y = 44;
  y = row(doc, margin, y, [76, width - 76], 22, ["使用单位", input.companyName || "按实际放款账户确定"]);
  const hasRegisteredPayers = input.payments.some((payment) => payment.actualPayerName !== undefined);
  y = row(doc, margin, y, [76, width - 76], 22, [
    "实际付款主体",
    hasRegisteredPayers ? "详见下方付款明细" : input.paymentSubjectName
  ]);
  y = row(doc, margin, y, [64, 210, 64, width - 338], 22, ["单据编号", input.code, "项目", input.projectName || "非项目费用"]);
  const applicantLabel =
    input.applicantLabel ??
    (input.claimType === "loan" || (!input.claimType && /暂支|借款/u.test(input.title ?? ""))
      ? "借款人"
      : input.claimType === "incidental_expense"
        ? "申请人"
        : "报销人");
  const resolvedPayee =
    resolveExpensePayeeName({
      payeeNameSnapshot: input.payeeName ?? null,
      payeeAccountNameSnapshot: input.payeeAccountName ?? null,
      applicantNameSnapshot: input.applicantName
    }) ?? input.applicantName;
  const resolvedHandler = input.handlerName?.trim() || input.applicantName;
  y = row(doc, margin, y, [54, 110, 48, 175, 48, width - 435], 22, [
    applicantLabel,
    input.applicantName,
    "收款方",
    resolvedPayee,
    "经办人",
    resolvedHandler
  ]);
  const reasonText = input.linkedProcurementSummary
    ? `${input.reason}（关联采购：${input.linkedProcurementSummary}）`
    : input.reason;
  y = row(doc, margin, y, [64, width - 64], 26, ["事由", reasonText]);
  y = row(doc, margin, y, [64, 112, 64, 112, 64, width - 416], 22, [
    "申请金额", `￥${input.requestedAmountYuan ?? formatMoneyCentsAsYuan(input.requestedAmountCents)}`,
    input.offsetLabel ?? "借款冲销", input.offsetValueText ?? `￥${formatMoneyCentsAsYuan(input.loanOffsetAmountCents)}`,
    input.payableLabel ?? "公司补付", `￥${formatMoneyCentsAsYuan(input.companyPayableAmountCents)}`
  ]);
  y = row(doc, margin, y, [64, 150, 52, width - 266], 22, [
    input.paidLabel ?? "实际补付", `￥${formatMoneyCentsAsYuan(input.paidAmountCents)}`,
    "大写", formatChineseUppercaseMoney(input.paidAmountCents)
  ]);
  y += 4;
  const paymentWidths = hasRegisteredPayers ? [62, 80, 90, 145, width - 377] : [74, 106, 106, width - 286];
  y = row(doc, margin, y, paymentWidths, 20, [
    "付款日期", "付款方式", "实际金额", ...(hasRegisteredPayers ? ["实际付款主体"] : []), "备注"
  ], true);
  for (const payment of input.payments) {
    const batchText = payment.paymentBatch
      ? `合并实付（${payment.paymentBatch.code}，共${payment.paymentBatch.claimCount}张合计￥${formatMoneyCentsAsYuan(payment.paymentBatch.totalAmountCents)}，本单￥${formatMoneyCentsAsYuan(payment.amountCents)}；共用共同回单）`
      : "";
    const noteText = [batchText, payment.note].filter(Boolean).join("；");
    y = row(doc, margin, y, paymentWidths, 24, [
      formatDate(payment.paidAt),
      formatPaymentMethodLabel(payment.paymentMethod),
      `￥${formatMoneyCentsAsYuan(payment.amountCents)}`,
      ...(hasRegisteredPayers ? [payment.actualPayerName ?? input.paymentSubjectName] : []),
      noteText
    ]);
  }
  doc.fontSize(7.5).text(input.footerText ?? "付讫归档版：仅在公司补付已全部登记后生成；付款事实、凭证与审批完成版均独立冻结，不得覆盖。", margin, Math.min(y + 5, doc.page.height - 18), { width });
  doc.end();
  return done;
}

function row(doc: PDFKit.PDFDocument, startX: number, startY: number, widths: number[], height: number, cells: string[], header = false) {
  let x = startX;
  for (const [index, cellWidth] of widths.entries()) {
    doc.rect(x, startY, cellWidth, height).lineWidth(0.6).strokeColor("#111").stroke();
    doc.fontSize(header ? 7.5 : 8.5).fillColor("#111").text(cells[index] ?? "", x + 3, startY + 4, { width: Math.max(cellWidth - 6, 1), height: Math.max(height - 6, 1), align: header ? "center" : "left" });
    x += cellWidth;
  }
  return startY + height;
}

function formatPaymentMethodLabel(method: string) {
  const normalized = method.trim();
  const labels: Record<string, string> = {
    bank_transfer: "银行转账",
    cash: "现金",
    wechat: "微信",
    alipay: "支付宝"
  };
  return labels[normalized] ?? (normalized || "未填写");
}

function formatDate(value: Date) {
  return approvalDate(value);
}
