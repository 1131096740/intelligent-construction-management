import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import { approvalDate } from "../approval/approval-date";
import { formatChineseUppercaseMoney } from "../contract-document/contract-docx-renderer";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  DEFAULT_CJK_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf
} from "../pdf/html-to-pdf";

const A5_LANDSCAPE_WIDTH_PT = 595.28;
const A5_LANDSCAPE_HEIGHT_PT = 419.53;
const PAGE_MARGIN_PT = 20;
const CONTENT_WIDTH_PT = A5_LANDSCAPE_WIDTH_PT - PAGE_MARGIN_PT * 2;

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
export async function renderExpenseClaimFinalPaymentPdf(
  input: ExpenseClaimFinalPaymentPdfInput
): Promise<Buffer> {
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const html = buildExpenseClaimFinalPaymentHtml(input, fontFaceCss);
  return renderOfflineHtmlToPdf(html, {
    pageSize: { width: A5_LANDSCAPE_WIDTH_PT, height: A5_LANDSCAPE_HEIGHT_PT },
    fitSinglePage: true,
    unavailableMessage: "费用报销付讫凭证单 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "费用报销付讫凭证单 PDF 生成超时，请稍后重试",
    failureMessage: "费用报销付讫凭证单 PDF 生成失败，请稍后重试"
  });
}

function buildExpenseClaimFinalPaymentHtml(
  input: ExpenseClaimFinalPaymentPdfInput,
  fontFaceCss: string
): string {
  const width = CONTENT_WIDTH_PT;
  const title = input.title ?? "费用报销付讫凭证单";
  const hasRegisteredPayers = input.payments.some((payment) => payment.actualPayerName !== undefined);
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
  const reasonText = input.linkedProcurementSummary
    ? `${input.reason}（关联采购：${input.linkedProcurementSummary}）`
    : input.reason;

  const infoRowsHtml = [
    renderGridRow([76, width - 76], 22, ["使用单位", input.companyName || "按实际放款账户确定"], false, true),
    renderGridRow(
      [76, width - 76],
      22,
      ["实际付款主体", hasRegisteredPayers ? "详见下方付款明细" : input.paymentSubjectName]
    ),
    renderGridRow(
      [64, 210, 64, width - 338],
      22,
      ["单据编号", input.code, "项目", input.projectName || "非项目费用"]
    ),
    renderGridRow(
      [54, 110, 48, 175, 48, width - 435],
      22,
      [applicantLabel, input.applicantName, "收款方", resolvedPayee, "经办人", resolvedHandler]
    ),
    renderGridRow([64, width - 64], 26, ["事由", reasonText]),
    renderGridRow(
      [64, 112, 64, 112, 64, width - 416],
      22,
      [
        "申请金额",
        `￥${input.requestedAmountYuan ?? formatMoneyCentsAsYuan(input.requestedAmountCents)}`,
        input.offsetLabel ?? "借款冲销",
        input.offsetValueText ?? `￥${formatMoneyCentsAsYuan(input.loanOffsetAmountCents)}`,
        input.payableLabel ?? "公司补付",
        `￥${formatMoneyCentsAsYuan(input.companyPayableAmountCents)}`
      ]
    ),
    renderGridRow(
      [64, 150, 52, width - 266],
      22,
      [
        input.paidLabel ?? "实际补付",
        `￥${formatMoneyCentsAsYuan(input.paidAmountCents)}`,
        "大写",
        formatChineseUppercaseMoney(input.paidAmountCents)
      ]
    )
  ].join("");

  const paymentWidths = hasRegisteredPayers
    ? [62, 80, 90, 145, width - 377]
    : [74, 106, 106, width - 286];
  const paymentColgroup = paymentWidths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const paymentHeaders = [
    "付款日期",
    "付款方式",
    "实际金额",
    ...(hasRegisteredPayers ? ["实际付款主体"] : []),
    "备注"
  ];
  const paymentHeaderHtml = `
    <tr style="height:20pt;">
      ${paymentHeaders
        .map((label) => `<th class="cell-header" style="height:20pt;">${escapeHtml(label)}</th>`)
        .join("")}
    </tr>
  `;
  const paymentRowsHtml = input.payments
    .map((payment) => {
      const batchText = payment.paymentBatch
        ? `合并实付（${payment.paymentBatch.code}，共${payment.paymentBatch.claimCount}张合计￥${formatMoneyCentsAsYuan(payment.paymentBatch.totalAmountCents)}，本单￥${formatMoneyCentsAsYuan(payment.amountCents)}；共用共同回单）`
        : "";
      const noteText = [batchText, payment.note].filter(Boolean).join("；");
      const cells = [
        formatDate(payment.paidAt),
        formatPaymentMethodLabel(payment.paymentMethod),
        `￥${formatMoneyCentsAsYuan(payment.amountCents)}`,
        ...(hasRegisteredPayers ? [payment.actualPayerName ?? input.paymentSubjectName] : []),
        noteText
      ];
      return `
        <tr style="height:24pt;">
          ${cells.map((cell) => `<td class="cell-body" style="min-height:24pt;">${escapeHtml(cell)}</td>`).join("")}
        </tr>
      `;
    })
    .join("");

  const footerText =
    input.footerText ??
    "付讫凭证版：仅在公司补付已全部登记后生成；付款事实、凭证与审批完成版均独立冻结，不得覆盖。";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${OFFLINE_PDF_CSP_META}
  <title>${escapeHtml(title)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: ${A5_LANDSCAPE_WIDTH_PT}pt ${A5_LANDSCAPE_HEIGHT_PT}pt;
      margin: 16pt ${PAGE_MARGIN_PT}pt 14pt ${PAGE_MARGIN_PT}pt;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #111111;
      font-family: ${DEFAULT_CJK_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc-title {
      font-size: 17pt;
      line-height: 1.25;
      text-align: center;
      margin: 0 0 7pt 0;
      color: #111111;
    }
    .grid-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin-top: -0.6pt;
    }
    .grid-table.first-row {
      margin-top: 0;
    }
    .grid-table td,
    .grid-table th {
      border: 0.6pt solid #111111;
      padding: 3pt 3pt;
      vertical-align: top;
      color: #111111;
      font-weight: 400;
      word-break: break-word;
      overflow-wrap: anywhere;
      overflow: hidden;
    }
    .cell-body {
      font-size: 8.5pt;
      line-height: 1.3;
      text-align: left;
    }
    .cell-header {
      font-size: 7.5pt;
      line-height: 1.3;
      text-align: center;
    }
    .payment-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin-top: 4pt;
    }
    .payment-table th,
    .payment-table td {
      border: 0.6pt solid #111111;
      padding: 3pt 3pt;
      vertical-align: top;
      color: #111111;
      font-weight: 400;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .doc-footer {
      margin-top: 5pt;
      font-size: 7.5pt;
      line-height: 1.35;
      color: #111111;
    }
  </style>
</head>
<body>
  <div class="doc-title">${escapeHtml(title)}</div>
  ${infoRowsHtml}
  <table class="payment-table">
    <colgroup>${paymentColgroup}</colgroup>
    <tbody>
      ${paymentHeaderHtml}
      ${paymentRowsHtml}
    </tbody>
  </table>
  <div class="doc-footer">${escapeHtml(footerText)}</div>
</body>
</html>`;
}

function renderGridRow(
  widths: number[],
  height: number,
  cells: string[],
  header = false,
  isFirst = false
): string {
  const colgroup = widths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const cellClass = header ? "cell-header" : "cell-body";
  const tds = cells
    .map((cell) => `<td class="${cellClass}" style="height:${height}pt;">${escapeHtml(cell)}</td>`)
    .join("");
  return `<table class="grid-table${isFirst ? " first-row" : ""}"><colgroup>${colgroup}</colgroup><tbody><tr style="height:${height}pt;">${tds}</tr></tbody></table>`;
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
