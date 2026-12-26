import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import { approvalDate } from "../approval/approval-date";
import { formatChineseUppercaseMoney } from "../contract-document/contract-docx-renderer";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf
} from "../pdf/html-to-pdf";
import {
  VOUCHER_EMPTY_TEXT,
  VOUCHER_PDF_TOKENS,
  buildVoucherBaseCss,
  formatVoucherCurrency,
  formatVoucherDisplay
} from "../pdf/voucher-pdf-styles";

const A5_LANDSCAPE_WIDTH_PT = 595.28;
const A5_LANDSCAPE_HEIGHT_PT = 419.53;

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
    displayHeaderFooter: false,
    unavailableMessage: "费用报销付讫凭证单 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "费用报销付讫凭证单 PDF 生成超时，请稍后重试",
    failureMessage: "费用报销付讫凭证单 PDF 生成失败，请稍后重试"
  });
}

export function buildExpenseClaimFinalPaymentHtml(
  input: ExpenseClaimFinalPaymentPdfInput,
  fontFaceCss = ""
): string {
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

  const requestedAmountText = formatVoucherCurrency(
    input.requestedAmountYuan ?? formatMoneyCentsAsYuan(input.requestedAmountCents)
  );
  const rawOffsetText = input.offsetValueText?.trim();
  const offsetIsMoney =
    rawOffsetText === undefined || /^[-−]?[¥￥]?\d[\d,]*(?:\.\d+)?$/u.test(rawOffsetText);
  const offsetDisplayText =
    rawOffsetText !== undefined
      ? offsetIsMoney
        ? formatVoucherCurrency(rawOffsetText)
        : rawOffsetText.replaceAll("￥", "¥")
      : formatVoucherCurrency(formatMoneyCentsAsYuan(input.loanOffsetAmountCents));
  const payableAmountText = formatVoucherCurrency(
    formatMoneyCentsAsYuan(input.companyPayableAmountCents)
  );
  const paidAmountText = formatVoucherCurrency(formatMoneyCentsAsYuan(input.paidAmountCents));
  const paidUppercaseText = formatChineseUppercaseMoney(input.paidAmountCents);

  const isCompact = input.payments.length >= 4;
  const baseFontSize = isCompact ? "8pt" : "8.5pt";
  const titleFontSize = isCompact ? "14.5pt" : "15.5pt";
  const cellPad = isCompact ? "2.6pt 5pt" : "3.6pt 6pt";

  const paymentColgroup = hasRegisteredPayers
    ? `<col style="width:13%" /><col style="width:13%" /><col style="width:16%" /><col style="width:24%" /><col style="width:34%" />`
    : `<col style="width:15%" /><col style="width:16%" /><col style="width:18%" /><col style="width:51%" />`;

  const paymentHeaderHtml = hasRegisteredPayers
    ? `
      <tr>
        <th class="v-align-center">付款日期</th>
        <th class="v-align-center">付款方式</th>
        <th class="v-align-right">实际金额</th>
        <th class="v-align-left">实际付款主体</th>
        <th class="v-align-left">备注</th>
      </tr>
    `
    : `
      <tr>
        <th class="v-align-center">付款日期</th>
        <th class="v-align-center">付款方式</th>
        <th class="v-align-right">实际金额</th>
        <th class="v-align-left">备注</th>
      </tr>
    `;

  const paymentRowsHtml = input.payments.length
    ? input.payments
        .map((payment) => {
          const batchText = payment.paymentBatch
            ? `合并实付（${payment.paymentBatch.code}，共${payment.paymentBatch.claimCount}张合计${formatVoucherCurrency(formatMoneyCentsAsYuan(payment.paymentBatch.totalAmountCents))}，本单${formatVoucherCurrency(formatMoneyCentsAsYuan(payment.amountCents))}；共用共同回单）`
            : "";
          const noteText = [batchText, payment.note].filter(Boolean).join("；") || VOUCHER_EMPTY_TEXT;
          const payerCell = hasRegisteredPayers
            ? `<td>${escapeHtml(formatVoucherDisplay(payment.actualPayerName ?? input.paymentSubjectName))}</td>`
            : "";
          return `
            <tr>
              <td class="v-align-center v-num v-nowrap">${escapeHtml(formatDate(payment.paidAt))}</td>
              <td class="v-align-center v-nowrap">${escapeHtml(formatPaymentMethodLabel(payment.paymentMethod))}</td>
              <td class="v-amount v-num">${escapeHtml(formatVoucherCurrency(formatMoneyCentsAsYuan(payment.amountCents)))}</td>
              ${payerCell}
              <td>${escapeHtml(noteText)}</td>
            </tr>
          `;
        })
        .join("")
    : `<tr><td colspan="${hasRegisteredPayers ? 5 : 4}" class="v-empty">${VOUCHER_EMPTY_TEXT}</td></tr>`;

  const footerText =
    input.footerText ??
    "付讫凭证版：仅在公司补付已全部登记后生成；付款事实、凭证与审批完成版均独立冻结，不得覆盖。";

  const baseCss = buildVoucherBaseCss({
    fontSize: baseFontSize,
    lineHeight: "1.36",
    titleFontSize,
    outerBorderWidth: VOUCHER_PDF_TOKENS.outerBorderWidth,
    cellPadding: cellPad,
    theadFontSize: isCompact ? "7.8pt" : "8.2pt",
    labelFontSize: isCompact ? "7.8pt" : "8.2pt"
  });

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
      margin: 12pt 18pt 12pt 18pt;
    }
    ${baseCss}
    .voucher-header {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: end;
      gap: 8px;
      margin-bottom: 6pt;
    }
    .voucher-header-left {
      font-size: 8pt;
      color: ${VOUCHER_PDF_TOKENS.textMuted};
      text-align: left;
    }
    .voucher-header-left strong {
      color: ${VOUCHER_PDF_TOKENS.textPrimary};
      font-weight: 600;
    }
    .voucher-header-center {
      text-align: center;
    }
    .voucher-header-right {
      display: flex;
      justify-content: flex-end;
      align-items: center;
    }
    .voucher-badge {
      border: 1.25px solid #1e293b;
      color: #1e293b;
      padding: 1px 6px;
      font-size: 7.8pt;
      font-weight: 600;
      letter-spacing: 0.06em;
      white-space: nowrap;
    }
    .info-table td.uppercase-cell {
      font-weight: 600;
      color: ${VOUCHER_PDF_TOKENS.textStrong};
      letter-spacing: 0.03em;
    }
    .info-table td.paid-amount-cell {
      font-size: ${isCompact ? "9.2pt" : "9.8pt"};
      font-weight: 700;
    }
    .payment-table {
      margin-top: 5pt;
    }
    .doc-footer {
      margin-top: 5pt;
      font-size: 7.3pt;
      line-height: 1.35;
      color: ${VOUCHER_PDF_TOKENS.textMuted};
    }
  </style>
</head>
<body>
  <div class="v-sheet">
    <header class="voucher-header">
      <div class="voucher-header-left">单据编号：<strong class="v-num">${escapeHtml(input.code)}</strong></div>
      <div class="voucher-header-center"><h1 class="v-title">${escapeHtml(title)}</h1></div>
      <div class="voucher-header-right"><span class="voucher-badge">已付讫冻结</span></div>
    </header>

    <table class="v-table no-thead info-table">
      <colgroup>
        <col style="width:13%" />
        <col style="width:20.5%" />
        <col style="width:13%" />
        <col style="width:20.5%" />
        <col style="width:12%" />
        <col style="width:21%" />
      </colgroup>
      <tbody>
        <tr>
          <th class="v-label">使用单位</th>
          <td colspan="5" class="v-strong">${escapeHtml(input.companyName || "按实际放款账户确定")}</td>
        </tr>
        <tr>
          <th class="v-label">实际付款主体</th>
          <td colspan="5">${escapeHtml(hasRegisteredPayers ? "详见下方付款明细" : formatVoucherDisplay(input.paymentSubjectName))}</td>
        </tr>
        <tr>
          <th class="v-label">单据编号</th>
          <td colspan="2" class="v-mono">${escapeHtml(input.code)}</td>
          <th class="v-label">项目</th>
          <td colspan="2">${escapeHtml(input.projectName || "非项目费用")}</td>
        </tr>
        <tr>
          <th class="v-label">${escapeHtml(applicantLabel)}</th>
          <td class="v-strong">${escapeHtml(formatVoucherDisplay(input.applicantName))}</td>
          <th class="v-label">收款方</th>
          <td class="v-strong">${escapeHtml(formatVoucherDisplay(resolvedPayee))}</td>
          <th class="v-label">经办人</th>
          <td>${escapeHtml(formatVoucherDisplay(resolvedHandler))}</td>
        </tr>
        <tr>
          <th class="v-label">事由</th>
          <td colspan="5">${escapeHtml(formatVoucherDisplay(reasonText))}</td>
        </tr>
        <tr class="v-money-row">
          <th class="v-label">申请金额</th>
          <td class="v-amount v-num">${escapeHtml(requestedAmountText)}</td>
          <th class="v-label">${escapeHtml(input.offsetLabel ?? "借款冲销")}</th>
          <td class="${offsetIsMoney ? "v-amount v-num" : "v-align-left"}">${escapeHtml(offsetDisplayText)}</td>
          <th class="v-label">${escapeHtml(input.payableLabel ?? "公司补付")}</th>
          <td class="v-amount v-num">${escapeHtml(payableAmountText)}</td>
        </tr>
        <tr class="v-money-row">
          <th class="v-label">${escapeHtml(input.paidLabel ?? "实际补付")}</th>
          <td class="v-amount v-num paid-amount-cell">${escapeHtml(paidAmountText)}</td>
          <th class="v-label">大写</th>
          <td colspan="3" class="uppercase-cell">${escapeHtml(paidUppercaseText)}</td>
        </tr>
      </tbody>
    </table>

    <table class="v-table payment-table">
      <colgroup>${paymentColgroup}</colgroup>
      <thead>${paymentHeaderHtml}</thead>
      <tbody>${paymentRowsHtml}</tbody>
    </table>

    <div class="doc-footer">${escapeHtml(footerText)}</div>
  </div>
</body>
</html>`;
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
