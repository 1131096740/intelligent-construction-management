import { ServiceUnavailableException } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { normalizePdfToUnicodeCmaps } from "../pdf/pdf-cjk-cmap";
import { sharedChromiumPool, type SharedChromiumPool } from "../pdf/shared-chromium.service";
import type { CounterpartyStatementReadModel } from "./counterparty-statement.service";

export const COUNTERPARTY_STATEMENT_PDF_TIMEOUT_MS = 20_000;

export const COUNTERPARTY_STATEMENT_LEGAL_DECLARATIONS: readonly string[] = [
  "双方经核对确认，本对账单所列截至对账基准日的合同金额、已生效结算、已付工程款（含实际付款、项目代付、借款抵扣及已退回款项）、当期应付未付余额及已收发票金额均属实无误；",
  "如存在已付欠票金额或已结算未收票金额，乙方应按原合同约定及国家税收管理规定及时向甲方补开合法合规的增值税发票；",
  "未到期扣留质保金按原合同约定，待质保期届满且无质量保修扣款情形后另行办理返还手续，不计入本次当期应付未付余额；",
  "本对账单仅作为截至对账基准日双方工程款项及发票往来的对账确认依据，不替代工程竣工结算/决算，亦不影响双方依据原合同享有的质量保修、违约索赔及其他合法权利义务；",
  "本对账单一式两份，甲乙双方各执一份，自双方授权代表签字并加盖公章（或财务专用章）之日起生效；正文超过一页时，双方须加盖骑缝章。"
];

const FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");
const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const SECTION_NUMERALS = ["一", "二", "三", "四", "五", "六"] as const;

let sharedFontFaceCss: Promise<string> | undefined;

async function getOptionalInlineFontFaceCss(): Promise<string> {
  if (process.env.PDF_INLINE_FONT_FALLBACK !== "true") {
    return "";
  }
  sharedFontFaceCss ??= readFile(FONT_PATH).then(
    (font) =>
      `@font-face { font-family: "Statement Chinese"; src: url(data:font/otf;base64,${font.toString("base64")}) format("opentype"); font-weight: 100 900; font-style: normal; font-display: block; }`,
    () => ""
  );
  return sharedFontFaceCss;
}

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sectionTitle(index: number, label: string): string {
  const numeral = SECTION_NUMERALS[index] ?? String(index + 1);
  return `${numeral}、${label}`;
}

export interface BuildCounterpartyStatementHtmlOptions {
  includeInvoices?: boolean;
  fontFaceCss?: string;
}

export function buildCounterpartyStatementHtml(
  statement: CounterpartyStatementReadModel,
  options: BuildCounterpartyStatementHtmlOptions = {}
): string {
  const includeInvoices = options.includeInvoices ?? true;
  const fontFaceCss = options.fontFaceCss ?? "";
  const showRetentionColumns =
    statement.hasRetentionWithheld ||
    BigInt(statement.summary.retentionWithheldCents || "0") > 0n ||
    statement.settlements.some((item) => BigInt(item.retentionWithheldCents ?? "0") > 0n);

  let sectionCursor = 0;
  const summaryTitle = sectionTitle(sectionCursor++, "款项与发票对账汇总");

  // 全文统一基准竖线网格：7%（序号）| 21%（日期右界，对齐基本信息表首列）| 50%（全页中轴）| 80%（尾列金额左界，对齐汇总表右列）
  const supplementalSectionHtml = statement.supplementalAgreements.length
    ? `
      <section class="doc-section">
        <div class="section-heading">${escapeHtml(sectionTitle(sectionCursor++, "已生效补充协议明细"))}</div>
        <table class="doc-table detail-table">
          <colgroup>
            <col style="width:7%" />
            <col style="width:14%" />
            <col style="width:59%" />
            <col style="width:20%" />
          </colgroup>
          <thead>
            <tr>
              <th class="center">序号</th>
              <th class="center nowrap">生效日期</th>
              <th>变更事项说明</th>
              <th class="right nowrap">增减金额（元）</th>
            </tr>
          </thead>
          <tbody>
            ${statement.supplementalAgreements
              .map(
                (item) => `
                  <tr>
                    <td class="center num">${escapeHtml(item.sequenceNo)}</td>
                    <td class="center num nowrap">${escapeHtml(item.confirmedAt ?? "—")}</td>
                    <td>补协 #${escapeHtml(item.sequenceNo)}：${escapeHtml(item.summary)}</td>
                    <td class="num amount">${escapeHtml(item.amountDeltaDisplay)}</td>
                  </tr>
                `
              )
              .join("")}
            <tr class="total-row">
              <td colspan="3" class="total-label">合计（共 ${statement.supplementalAgreements.length} 份补充协议）</td>
              <td class="num amount">${escapeHtml(statement.summary.supplementalTotalDeltaDisplay)}</td>
            </tr>
          </tbody>
        </table>
      </section>
    `
    : "";

  const settlementHeading = sectionTitle(sectionCursor++, "累计已生效结算明细");
  const settlementRowsHtml = statement.settlements.length
    ? `
      ${statement.settlements
        .map(
          (item, index) => `
            <tr>
              <td class="center num">${index + 1}</td>
              <td class="center num nowrap">${escapeHtml(item.effectiveDate ?? "—")}</td>
              <td class="mono nowrap">${escapeHtml(item.code)}</td>
              <td>${escapeHtml(item.periodLabel)}</td>
              <td class="num amount">${escapeHtml(item.amountDisplay)}</td>
              ${
                showRetentionColumns
                  ? `<td class="num amount">${escapeHtml(item.retentionWithheldDisplay ?? "0.00")}</td>
                     <td class="num amount">${escapeHtml(item.payableAmountDisplay ?? item.amountDisplay)}</td>`
                  : ""
              }
            </tr>
          `
        )
        .join("")}
      <tr class="total-row">
        <td colspan="4" class="total-label">合计（共 ${statement.settlements.length} 笔结算）</td>
        <td class="num amount">${escapeHtml(statement.summary.cumulativeEffectiveSettlementDisplay)}</td>
        ${
          showRetentionColumns
            ? `<td class="num amount">${escapeHtml(statement.summary.retentionWithheldDisplay)}</td>
               <td class="num amount">${escapeHtml(statement.summary.cumulativePayableDisplay)}</td>`
            : ""
        }
      </tr>
    `
    : `<tr><td colspan="${showRetentionColumns ? 7 : 5}" class="empty">截至基准日暂无已生效结算记录</td></tr>`;

  const settlementSectionHtml = `
    <section class="doc-section">
      <div class="section-heading">${escapeHtml(settlementHeading)}</div>
      <table class="doc-table detail-table">
        ${
          showRetentionColumns
            ? `<colgroup>
                 <col style="width:7%" />
                 <col style="width:14%" />
                 <col style="width:16%" />
                 <col style="width:21%" />
                 <col style="width:14%" />
                 <col style="width:14%" />
                 <col style="width:14%" />
               </colgroup>`
            : `<colgroup>
                 <col style="width:7%" />
                 <col style="width:14%" />
                 <col style="width:29%" />
                 <col style="width:30%" />
                 <col style="width:20%" />
               </colgroup>`
        }
        <thead>
          <tr>
            <th class="center">序号</th>
            <th class="center nowrap">生效日期</th>
            <th>结算编号</th>
            <th>结算期次 / 说明</th>
            <th class="right nowrap">结算金额（元）</th>
            ${
              showRetentionColumns
                ? `<th class="right nowrap">扣留质保金（元）</th>
                   <th class="right nowrap">当期可付（元）</th>`
                : ""
            }
          </tr>
        </thead>
        <tbody>${settlementRowsHtml}</tbody>
      </table>
    </section>
  `;

  const paymentHeading = sectionTitle(sectionCursor++, "累计已付工程款明细");
  const paymentRowsHtml = statement.payments.length
    ? `
      ${statement.payments
        .map(
          (item, index) => `
            <tr${item.isRefund ? ' class="refund-row"' : ""}>
              <td class="center num">${index + 1}</td>
              <td class="center num nowrap">${escapeHtml(item.paidDate)}</td>
              <td>${escapeHtml(item.payerCompanyName)}</td>
              <td>${escapeHtml(item.paymentMethodSummary)}</td>
              <td class="num amount${item.isRefund ? " amount-negative" : ""}">${escapeHtml(item.amountDisplay)}</td>
            </tr>
          `
        )
        .join("")}
      <tr class="total-row">
        <td colspan="4" class="total-label">净额合计（共 ${statement.payments.length} 笔资金往来）</td>
        <td class="num amount">${escapeHtml(statement.summary.cumulativePaidDisplay)}</td>
      </tr>
    `
    : `<tr><td colspan="5" class="empty">截至基准日暂无已付工程款往来记录</td></tr>`;

  const paymentSectionHtml = `
    <section class="doc-section">
      <div class="section-heading">${escapeHtml(paymentHeading)}</div>
      <table class="doc-table detail-table">
        <colgroup>
          <col style="width:7%" />
          <col style="width:14%" />
          <col style="width:29%" />
          <col style="width:30%" />
          <col style="width:20%" />
        </colgroup>
        <thead>
          <tr>
            <th class="center">序号</th>
            <th class="center nowrap">付款日期</th>
            <th>付款主体</th>
            <th>付款方式与说明</th>
            <th class="right nowrap">实付金额（元）</th>
          </tr>
        </thead>
        <tbody>${paymentRowsHtml}</tbody>
      </table>
    </section>
  `;

  const invoices = statement.invoices ?? [];
  const invoiceSectionHtml = includeInvoices
    ? `
      <section class="doc-section">
        <div class="section-heading">${escapeHtml(sectionTitle(sectionCursor++, "已收合规发票明细"))}</div>
        <table class="doc-table detail-table">
          <colgroup>
            <col style="width:7%" />
            <col style="width:14%" />
            <col style="width:29%" />
            <col style="width:30%" />
            <col style="width:20%" />
          </colgroup>
          <thead>
            <tr>
              <th class="center">序号</th>
              <th class="center nowrap">开票日期</th>
              <th>发票号码</th>
              <th>发票类型 / 税率</th>
              <th class="right nowrap">价税合计（元）</th>
            </tr>
          </thead>
          <tbody>
            ${
              invoices.length
                ? `
                  ${invoices
                    .map(
                      (item, index) => `
                        <tr>
                          <td class="center num">${index + 1}</td>
                          <td class="center num nowrap">${escapeHtml(item.issueDate)}</td>
                          <td class="mono">${escapeHtml(item.invoiceNumber)}</td>
                          <td>${escapeHtml(item.invoiceTypeLabel)}${item.taxRateDisplay && item.taxRateDisplay !== "—" ? `（${escapeHtml(item.taxRateDisplay)}）` : ""}</td>
                          <td class="num amount">${escapeHtml(item.amountDisplay)}</td>
                        </tr>
                      `
                    )
                    .join("")}
                  <tr class="total-row">
                    <td colspan="4" class="total-label">合计（共 ${invoices.length} 张合规发票）</td>
                    <td class="num amount">${escapeHtml(statement.summary.receivedInvoiceDisplay)}</td>
                  </tr>
                `
                : `<tr><td colspan="5" class="empty">截至基准日暂无已收合规发票记录</td></tr>`
            }
          </tbody>
        </table>
      </section>
    `
    : "";

  const declarations = statement.legalDeclarations?.length
    ? statement.legalDeclarations
    : COUNTERPARTY_STATEMENT_LEGAL_DECLARATIONS;

  const isOverpaid =
    statement.summary.isOverpaid ?? BigInt(statement.summary.payableUnpaidCents || "0") < 0n;
  const balanceSuffixHtml = isOverpaid
    ? `<span class="overpaid-badge">多付/预付余额</span>`
    : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
  <title>工程款对账单 - ${escapeHtml(statement.statementNo)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: 595.28pt 841.89pt;
      margin: 11mm 12mm 14mm 12mm;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
    }
    body {
      font-family: "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Zen Hei", "Statement Chinese", sans-serif;
      font-size: 9pt;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      width: 100%;
      padding: 0 1pt;
    }
    .doc-header {
      text-align: center;
      margin-bottom: 7px;
    }
    .doc-title {
      font-family: "Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Noto Sans SC", "Statement Chinese", serif;
      font-size: 18pt;
      font-weight: 700;
      letter-spacing: 0.18em;
      color: #0f172a;
      display: inline-block;
      margin: 0;
      padding: 0 18px 4px 22px;
      border-bottom: 3px double #111827;
      line-height: 1.16;
    }
    /* 三列等权网格确保中间「对账基准日」绝对居中压在主标题正下方，左右两端与表格外框齐平 */
    .meta-bar {
      margin-top: 7px;
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      gap: 8px;
      font-size: 8.3pt;
      color: #334155;
      padding: 0;
    }
    .meta-left { text-align: left; }
    .meta-center { text-align: center; }
    .meta-right { text-align: right; }
    .meta-bar strong {
      color: #0f172a;
      font-weight: 600;
    }
    /*
     * 单元格级四边外框绘制法（border-collapse: separate + table 本身无 border）：
     * 1. 彻底杜绝 Chromium 在页面右边界裁切外框；
     * 2. 彻底消除表格跨页时底部多出左右竖线毛刺；
     * 3. 跨页重复表头每页顶部自带完整 1.5px 封口黑线。
     */
    .doc-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      border: none;
    }
    .doc-table th,
    .doc-table td {
      border-right: 0.75px solid #475569;
      border-bottom: 0.75px solid #475569;
      padding: 3.4px 8px;
      vertical-align: middle;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .doc-table tr > :first-child {
      border-left: 2px solid #111827;
    }
    .doc-table tr > :last-child {
      border-right: 2px solid #111827;
    }
    .doc-table thead {
      display: table-header-group;
    }
    .doc-table thead th {
      border-top: 2px solid #111827;
      border-bottom: 1px solid #334155;
    }
    .doc-table.no-thead tbody tr:first-child > th,
    .doc-table.no-thead tbody tr:first-child > td {
      border-top: 2px solid #111827;
    }
    .doc-table tbody tr:last-child > th,
    .doc-table tbody tr:last-child > td {
      border-bottom: 2px solid #111827;
    }
    .doc-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .doc-table th {
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 600;
      font-size: 8.4pt;
      text-align: left;
    }
    .info-table {
      margin-bottom: 7.5px;
    }
    .info-table th {
      background: #f8fafc;
      color: #334155;
      text-align: left;
      font-weight: 600;
      white-space: nowrap;
    }
    .info-table td {
      color: #0f172a;
      font-weight: 500;
    }
    .doc-section {
      margin-top: 7.5px;
    }
    .section-heading {
      margin: 0 0 3.5px;
      font-size: 9.5pt;
      font-weight: 700;
      color: #0f172a;
      padding-left: 7px;
      border-left: 3px solid #111827;
      line-height: 1.22;
      page-break-after: avoid;
      break-after: avoid;
    }
    .summary-table th.field-label {
      background: #f8fafc;
      color: #334155;
      font-weight: 500;
      font-size: 8.3pt;
    }
    .summary-table td.field-value {
      font-size: 9.1pt;
      color: #0f172a;
    }
    .summary-table tr.group-divider > th,
    .summary-table tr.group-divider > td {
      border-top: 1px solid #334155;
    }
    .summary-table tr.conclusion-row th,
    .summary-table tr.conclusion-row td {
      background: #f1f5f9;
      border-top: 1.25px solid #111827;
      color: #020617;
      font-weight: 700;
    }
    .summary-table tr.conclusion-row th {
      font-size: 8pt;
      white-space: nowrap;
      padding: 4.5px 6px 4.5px 8px;
    }
    .summary-table tr.conclusion-row td.conclusion-money {
      font-size: 11.2pt;
      font-weight: 700;
      color: #020617;
    }
    .summary-table tr.conclusion-uppercase-row th {
      background: #f8fafc;
      color: #0f172a;
      font-weight: 700;
    }
    .summary-table tr.conclusion-uppercase-row td {
      background: #fcfcfd;
      font-size: 9.8pt;
      font-weight: 700;
      letter-spacing: 0.04em;
      color: #0f172a;
    }
    .overpaid-badge {
      display: inline-block;
      margin-left: 6px;
      padding: 1px 5px;
      font-size: 7.4pt;
      font-weight: 600;
      border: 0.75px solid #991b1b;
      color: #991b1b;
      vertical-align: middle;
    }
    .detail-table th.center,
    .detail-table td.center {
      text-align: center;
    }
    .detail-table th.right {
      text-align: right;
    }
    .nowrap {
      white-space: nowrap;
    }
    .num {
      font-variant-numeric: tabular-nums;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 8.2pt;
      font-variant-numeric: tabular-nums;
    }
    .amount {
      text-align: right;
      font-weight: 600;
      white-space: nowrap;
    }
    .amount-negative {
      color: #991b1b;
    }
    .sub-note {
      font-size: 7.3pt;
      font-weight: 400;
      color: #475569;
      margin-top: 1px;
    }
    .refund-row td {
      background: #fef2f2;
    }
    .total-row td {
      background: #f1f5f9;
      font-weight: 700;
      color: #020617;
      border-top: 1px solid #1e293b;
    }
    .total-label {
      text-align: left;
    }
    .empty {
      text-align: center;
      color: #64748b;
      padding: 8px;
      font-size: 8.6pt;
    }
    .closing-block {
      margin-top: 7.5px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .statement-terms {
      border: 2px solid #111827;
      background: #ffffff;
    }
    .terms-header {
      background: #f1f5f9;
      border-bottom: 1px solid #334155;
      padding: 3.5px 8px;
      font-size: 8.5pt;
      font-weight: 700;
      color: #0f172a;
    }
    .terms-body {
      padding: 5.5px 9px;
      background: #fcfcfd;
    }
    .basis-text {
      margin: 0 0 4px;
      font-size: 7.9pt;
      color: #334155;
      line-height: 1.42;
    }
    .legal-list {
      margin: 0;
      padding-left: 15px;
      font-size: 7.9pt;
      color: #1e293b;
      line-height: 1.42;
    }
    .legal-list li {
      margin-bottom: 1px;
    }
    .legal-list li:last-child {
      margin-bottom: 0;
    }
    .seal-table {
      margin-top: 8px;
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      border: none;
    }
    .seal-table th {
      background: #f1f5f9;
      border-top: 2px solid #111827;
      border-right: 0.75px solid #334155;
      border-bottom: 1px solid #334155;
      padding: 4.5px 10px;
      text-align: left;
      font-size: 8.9pt;
      font-weight: 700;
      color: #0f172a;
    }
    .seal-table td {
      border-right: 0.75px solid #334155;
      border-bottom: 2px solid #111827;
      padding: 7px 11px 8px;
      vertical-align: top;
      height: 134px;
    }
    .seal-table tr > :first-child {
      border-left: 2px solid #111827;
    }
    .seal-table tr > :last-child {
      border-right: 2px solid #111827;
    }
    .seal-cell-inner {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: 120px;
    }
    .seal-party-name {
      margin: 0 0 5px;
      font-size: 8.8pt;
      color: #0f172a;
      font-weight: 600;
    }
    .seal-opinion {
      margin: 0;
      display: flex;
      align-items: flex-start;
      font-size: 8.3pt;
      color: #1e293b;
      line-height: 1.5;
    }
    .seal-opinion-choices {
      display: flex;
      flex-direction: column;
    }
    .seal-sign-block {
      margin-top: auto;
      padding-top: 14px;
    }
    .seal-sign-row {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      margin: 0 0 9px;
      font-size: 8.4pt;
      color: #0f172a;
    }
    .seal-sign-label {
      white-space: nowrap;
    }
    .seal-sign-blank {
      flex: 1;
      border-bottom: 0.75px solid #334155;
      height: 11px;
    }
    .seal-footer-line {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 8.1pt;
      color: #334155;
    }
  </style>
</head>
<body>
  <div class="sheet">
    <header class="doc-header">
      <h1 class="doc-title">工 程 款 对 账 单</h1>
      <div class="meta-bar">
        <span class="meta-left mono">对账单编号：<strong>${escapeHtml(statement.statementNo)}</strong></span>
        <span class="meta-center num">对账基准日：<strong>${escapeHtml(statement.asOfDate)}</strong></span>
        <span class="meta-right">金额单位：<strong>人民币（元）</strong></span>
      </div>
    </header>

    <table class="doc-table no-thead info-table">
      <colgroup>
        <col style="width:21%" />
        <col style="width:29%" />
        <col style="width:21%" />
        <col style="width:29%" />
      </colgroup>
      <tbody>
        <tr>
          <th>项目名称</th>
          <td>${escapeHtml(statement.projectName)}${statement.projectCode ? `（${escapeHtml(statement.projectCode)}）` : ""}</td>
          <th>合同编号</th>
          <td class="mono">${escapeHtml(statement.contractCode)}</td>
        </tr>
        <tr>
          <th>合同名称</th>
          <td colspan="3">${escapeHtml(statement.contractName)}</td>
        </tr>
        <tr>
          <th>甲方（发包/付款方）</th>
          <td>${escapeHtml(statement.partyA)}</td>
          <th>乙方（承包/收款方）</th>
          <td>${escapeHtml(statement.partyB)}</td>
        </tr>
      </tbody>
    </table>

    <section class="doc-section">
      <div class="section-heading">${escapeHtml(summaryTitle)}</div>
      <table class="doc-table no-thead summary-table">
        <colgroup>
          <col style="width:30%" />
          <col style="width:20%" />
          <col style="width:30%" />
          <col style="width:20%" />
        </colgroup>
        <tbody>
          <tr>
            <th class="field-label">原合同有效金额</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.baseContractAmountDisplay)}</td>
            <th class="field-label">已生效补充协议净增减</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.supplementalTotalDeltaDisplay)}</td>
          </tr>
          <tr>
            <th class="field-label">合同有效总金额（含补协）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.effectiveContractAmountDisplay)}</td>
            <th class="field-label">合同未付余款（合同总额减已付）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.remainingContractAmountDisplay)}</td>
          </tr>
          <tr class="group-divider">
            <th class="field-label">累计已生效结算金额</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.cumulativeEffectiveSettlementDisplay)}</td>
            <th class="field-label">质保金扣留（未到期）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.retentionWithheldDisplay)}</td>
          </tr>
          <tr>
            <th class="field-label">应付款总额（扣除质保金）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.cumulativePayableDisplay)}</td>
            <th class="field-label">累计已付工程款总额</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.cumulativePaidDisplay)}${BigInt(statement.summary.refundedCents || "0") > 0n ? `<div class="sub-note">已扣减退回款 ${escapeHtml(statement.summary.refundedDisplay ?? "0.00")}</div>` : ""}</td>
          </tr>
          <tr class="group-divider">
            <th class="field-label">累计已收合规发票金额</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.receivedInvoiceDisplay)}</td>
            <th class="field-label">已付欠票金额（已付未收票）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.missingInvoiceDisplay)}</td>
          </tr>
          <tr>
            <th class="field-label">已结算未收票金额（结算减收票）</th>
            <td class="field-value num amount">${escapeHtml(statement.summary.unbilledSettledDisplay)}</td>
            <th class="field-label">已收合规发票张数</th>
            <td class="field-value num amount">共 ${invoices.length} 张</td>
          </tr>
          <tr class="conclusion-row">
            <th>当期应付未付余额（应付款总额减已付）</th>
            <td colspan="3" class="num amount conclusion-money">${escapeHtml(statement.summary.payableUnpaidDisplay)}${balanceSuffixHtml}</td>
          </tr>
          <tr class="conclusion-uppercase-row">
            <th>当期应付未付余额（人民币大写）</th>
            <td colspan="3">${escapeHtml(statement.summary.payableUnpaidUppercase)}</td>
          </tr>
        </tbody>
      </table>
    </section>

    ${supplementalSectionHtml}
    ${settlementSectionHtml}
    ${paymentSectionHtml}
    ${invoiceSectionHtml}

    <div class="closing-block">
      <section class="statement-terms">
        <div class="terms-header">对账口径与双方确认声明</div>
        <div class="terms-body">
          <p class="basis-text">${escapeHtml(statement.basisNote)}</p>
          <ol class="legal-list">
            ${declarations.map((clause) => `<li>${escapeHtml(clause)}</li>`).join("")}
          </ol>
        </div>
      </section>

      <table class="seal-table">
        <colgroup>
          <col style="width:50%" />
          <col style="width:50%" />
        </colgroup>
        <thead>
          <tr>
            <th>甲方核对确认（盖章）</th>
            <th>乙方核对确认（盖章）</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <div class="seal-cell-inner">
                <div>
                  <p class="seal-party-name">单位名称：${escapeHtml(statement.partyA)}</p>
                  <div class="seal-opinion">
                    <span>核对结论：</span>
                    <div class="seal-opinion-choices">
                      <span>□ 核对无误，予以确认</span>
                      <span>□ 存在差异（另附书面说明）</span>
                    </div>
                  </div>
                </div>
                <div class="seal-sign-block">
                  <div class="seal-sign-row">
                    <span class="seal-sign-label">经办人 / 授权代表签字：</span>
                    <span class="seal-sign-blank"></span>
                  </div>
                  <div class="seal-footer-line">
                    <span>（加盖公章或财务专用章）</span>
                    <span>日期：____年__月__日</span>
                  </div>
                </div>
              </div>
            </td>
            <td>
              <div class="seal-cell-inner">
                <div>
                  <p class="seal-party-name">单位名称：${escapeHtml(statement.partyB)}</p>
                  <div class="seal-opinion">
                    <span>核对结论：</span>
                    <div class="seal-opinion-choices">
                      <span>□ 核对无误，予以确认</span>
                      <span>□ 存在差异（另附书面说明）</span>
                    </div>
                  </div>
                </div>
                <div class="seal-sign-block">
                  <div class="seal-sign-row">
                    <span class="seal-sign-label">经办人 / 授权代表签字：</span>
                    <span class="seal-sign-blank"></span>
                  </div>
                  <div class="seal-footer-line">
                    <span>（加盖公章或财务专用章）</span>
                    <span>日期：____年__月__日</span>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</body>
</html>`;
}

function buildStatementFooterTemplate(): string {
  return `
    <div style="width:100%;text-align:center;font-family:'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif;font-size:8.5px;color:#475569;box-sizing:border-box;">
      第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页
    </div>
  `.trim();
}

export interface RenderCounterpartyStatementPdfOptions {
  includeInvoices?: boolean;
  renderHtmlToPdf?: (html: string) => Promise<Buffer>;
  chromiumPool?: SharedChromiumPool;
  pdfTimeoutMs?: number;
}

export async function renderCounterpartyStatementPdf(
  statement: CounterpartyStatementReadModel,
  options: RenderCounterpartyStatementPdfOptions = {}
): Promise<Buffer> {
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const html = buildCounterpartyStatementHtml(statement, {
    includeInvoices: options.includeInvoices ?? true,
    fontFaceCss
  });
  const pool = options.chromiumPool ?? sharedChromiumPool;
  const pdfTimeoutMs = options.pdfTimeoutMs ?? COUNTERPARTY_STATEMENT_PDF_TIMEOUT_MS;

  const rawPdf = options.renderHtmlToPdf
    ? await options.renderHtmlToPdf(html)
    : await pool.withContext(
        async (context) => {
          let pdfTimeout: NodeJS.Timeout | undefined;
          const page = await context.newPage();
          try {
            await page.route("**/*", (route) => route.abort());
            await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
            const bytes = await Promise.race([
              page.pdf({
                preferCSSPageSize: true,
                printBackground: true,
                displayHeaderFooter: true,
                headerTemplate: "<span></span>",
                footerTemplate: buildStatementFooterTemplate(),
                margin: { top: "11mm", right: "12mm", bottom: "14mm", left: "12mm" }
              }),
              new Promise<never>((_resolve, reject) => {
                pdfTimeout = setTimeout(
                  () => reject(new ServiceUnavailableException("工程款对账单 PDF 生成超时，请稍后重试")),
                  pdfTimeoutMs
                );
                pdfTimeout.unref?.();
              })
            ]);
            return Buffer.from(bytes);
          } finally {
            clearTimeout(pdfTimeout);
            await page.close().catch(() => undefined);
          }
        },
        { unavailableMessage: "工程款对账单 PDF 服务暂未就绪，请联系管理员" }
      );

  // 纯对外正式文书：不叠加任何内部机密/手机号水印；仅归一化 CJK ToUnicode CMap 并校准标准 A4 尺寸。
  const pdf = await PDFDocument.load(rawPdf, { updateMetadata: false });
  for (const pdfPage of pdf.getPages()) {
    pdfPage.setSize(A4_WIDTH_PT, A4_HEIGHT_PT);
  }
  normalizePdfToUnicodeCmaps(pdf);
  return Buffer.from(await pdf.save());
}
