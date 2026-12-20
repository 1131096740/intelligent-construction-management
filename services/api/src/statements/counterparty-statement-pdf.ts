import { ServiceUnavailableException } from "@nestjs/common";
import { applyDynamicPdfWatermark, type WatermarkActor } from "../common/pdf-watermark";
import { sharedChromiumPool, type SharedChromiumPool } from "../pdf/shared-chromium.service";
import type { CounterpartyStatementReadModel } from "./counterparty-statement.service";

export const COUNTERPARTY_STATEMENT_PDF_TIMEOUT_MS = 20_000;

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildCounterpartyStatementHtml(
  statement: CounterpartyStatementReadModel
): string {
  const supplementalRowsHtml = statement.supplementalAgreements.length
    ? statement.supplementalAgreements
        .map(
          (item) => `
            <tr>
              <td class="num">补协 #${escapeHtml(item.sequenceNo)}</td>
              <td>${escapeHtml(item.summary)}</td>
              <td class="num">${escapeHtml(item.confirmedAt ?? "—")}</td>
              <td class="num amount">${escapeHtml(item.amountDeltaDisplay)}</td>
            </tr>
          `
        )
        .join("")
    : `<tr><td colspan="4" class="empty">无已生效补充协议</td></tr>`;

  const settlementRowsHtml = statement.settlements.length
    ? statement.settlements
        .map(
          (item, index) => `
            <tr>
              <td class="num">${index + 1}</td>
              <td class="mono">${escapeHtml(item.code)}</td>
              <td>${escapeHtml(item.periodLabel)}</td>
              <td class="num">${escapeHtml(item.effectiveDate ?? "—")}</td>
              <td class="num amount">${escapeHtml(item.amountDisplay)}</td>
            </tr>
          `
        )
        .join("")
    : `<tr><td colspan="5" class="empty">截至基准日暂无已生效结算记录</td></tr>`;

  const paymentRowsHtml = statement.payments.length
    ? statement.payments
        .map(
          (item, index) => `
            <tr>
              <td class="num">${index + 1}</td>
              <td class="num">${escapeHtml(item.paidDate)}</td>
              <td class="mono">${escapeHtml(item.paymentRequestCode)}</td>
              <td>${escapeHtml(item.payerCompanyName)}</td>
              <td class="num amount">${escapeHtml(item.amountDisplay)}</td>
              <td class="center">${escapeHtml(item.voucherStatus)}</td>
            </tr>
          `
        )
        .join("")
    : `<tr><td colspan="6" class="empty">截至基准日暂无已付工程款明细</td></tr>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>工程款对账单 - ${escapeHtml(statement.statementNo)}</title>
  <style>
    @page { size: A4 portrait; margin: 14mm 14mm 16mm 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      color: #1d2129;
      font-family: "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 11px;
      line-height: 1.55;
    }
    .header {
      text-align: center;
      border-bottom: 2px solid #1d2129;
      padding-bottom: 10px;
      margin-bottom: 14px;
    }
    .header h1 {
      margin: 0;
      font-size: 20px;
      letter-spacing: 4px;
      font-weight: 700;
    }
    .header-meta {
      margin-top: 6px;
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #4e5969;
    }
    .meta-grid {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 14px;
    }
    .meta-grid th, .meta-grid td {
      border: 1px solid #c9cdd4;
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
    }
    .meta-grid th {
      background: #f7f8fa;
      color: #4e5969;
      font-weight: 600;
      width: 16%;
      white-space: nowrap;
    }
    .section-title {
      margin: 14px 0 6px;
      font-size: 12.5px;
      font-weight: 700;
      border-left: 3px solid #165dff;
      padding-left: 8px;
    }
    .summary-table, .detail-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 10px;
    }
    .summary-table th, .summary-table td,
    .detail-table th, .detail-table td {
      border: 1px solid #c9cdd4;
      padding: 5px 7px;
    }
    .summary-table th, .detail-table th {
      background: #f7f8fa;
      color: #4e5969;
      font-weight: 600;
      text-align: left;
    }
    .num { font-variant-numeric: tabular-nums; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; }
    .amount { text-align: right; font-weight: 600; white-space: nowrap; }
    .center { text-align: center; }
    .empty { text-align: center; color: #86909c; padding: 10px; }
    .highlight-row td { background: #f2f3f5; font-weight: 700; }
    .basis-note {
      margin-top: 8px;
      padding: 8px 10px;
      background: #f7f8fa;
      border: 1px solid #e5e6eb;
      color: #4e5969;
      font-size: 10px;
    }
    .seal-grid {
      margin-top: 22px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 18px;
      page-break-inside: avoid;
    }
    .seal-box {
      border: 1px solid #86909c;
      padding: 12px 14px;
      min-height: 128px;
    }
    .seal-box h3 {
      margin: 0 0 8px;
      font-size: 12px;
      border-bottom: 1px solid #e5e6eb;
      padding-bottom: 5px;
    }
    .seal-box p { margin: 6px 0; color: #4e5969; }
    .seal-lines { margin-top: 22px; display: flex; justify-content: space-between; }
  </style>
</head>
<body>
  <header class="header">
    <h1>工 程 款 对 账 单</h1>
    <div class="header-meta">
      <span class="mono">对账单编号：${escapeHtml(statement.statementNo)}</span>
      <span class="num">对账基准日：${escapeHtml(statement.asOfDate)}</span>
      <span class="num">金额单位：人民币（元）</span>
    </div>
  </header>

  <table class="meta-grid">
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
  </table>

  <div class="section-title">一、款项与发票对账汇总</div>
  <table class="summary-table">
    <tr>
      <th style="width:26%">原合同有效金额</th>
      <td class="num amount" style="width:24%">${escapeHtml(statement.summary.baseContractAmountDisplay)}</td>
      <th style="width:26%">已生效补充协议净增减</th>
      <td class="num amount" style="width:24%">${escapeHtml(statement.summary.supplementalTotalDeltaDisplay)}</td>
    </tr>
    <tr>
      <th>合同有效总金额（含补协）</th>
      <td class="num amount">${escapeHtml(statement.summary.effectiveContractAmountDisplay)}</td>
      <th>累计已生效结算金额</th>
      <td class="num amount">${escapeHtml(statement.summary.cumulativeEffectiveSettlementDisplay)}</td>
    </tr>
    <tr>
      <th>应付款总额（扣除质保金）</th>
      <td class="num amount">${escapeHtml(statement.summary.cumulativePayableDisplay)}</td>
      <th>质保金扣留（未到期）</th>
      <td class="num amount">${escapeHtml(statement.summary.retentionWithheldDisplay)}</td>
    </tr>
    <tr>
      <th>累计已付工程款总额</th>
      <td class="num amount">${escapeHtml(statement.summary.cumulativePaidDisplay)}</td>
      <th>合同未付余款（合同额减已付）</th>
      <td class="num amount">${escapeHtml(statement.summary.remainingContractAmountDisplay)}</td>
    </tr>
    <tr>
      <th>累计已收合规发票金额</th>
      <td class="num amount">${escapeHtml(statement.summary.receivedInvoiceDisplay)}</td>
      <th>欠票金额（已付未收票）</th>
      <td class="num amount">${escapeHtml(statement.summary.missingInvoiceDisplay)}</td>
    </tr>
    <tr class="highlight-row">
      <th>当期应付未付余额（应付款总额减已付）</th>
      <td class="num amount">${escapeHtml(statement.summary.payableUnpaidDisplay)}</td>
      <th>当期应付未付余额（人民币大写）</th>
      <td>${escapeHtml(statement.summary.payableUnpaidUppercase)}</td>
    </tr>
  </table>

  <div class="section-title">二、已生效补充协议明细</div>
  <table class="detail-table">
    <thead>
      <tr>
        <th style="width:14%">序号</th>
        <th>变更事项说明</th>
        <th style="width:16%">确认日期</th>
        <th style="width:20%;text-align:right">增减金额（元）</th>
      </tr>
    </thead>
    <tbody>${supplementalRowsHtml}</tbody>
  </table>

  <div class="section-title">三、累计已生效结算明细</div>
  <table class="detail-table">
    <thead>
      <tr>
        <th style="width:8%">序号</th>
        <th style="width:24%">结算编号</th>
        <th>结算期次 / 说明</th>
        <th style="width:16%">生效日期</th>
        <th style="width:20%;text-align:right">结算金额（元）</th>
      </tr>
    </thead>
    <tbody>${settlementRowsHtml}</tbody>
  </table>

  <div class="section-title">四、累计已付工程款明细</div>
  <table class="detail-table">
    <thead>
      <tr>
        <th style="width:7%">序号</th>
        <th style="width:14%">实付日期</th>
        <th style="width:22%">付款单号</th>
        <th>付款主体 / 摘要</th>
        <th style="width:18%;text-align:right">实付金额（元）</th>
        <th style="width:14%;text-align:center">凭证状态</th>
      </tr>
    </thead>
    <tbody>${paymentRowsHtml}</tbody>
  </table>

  <div class="basis-note">
    <strong>对账口径说明：</strong>${escapeHtml(statement.basisNote)}
  </div>

  <section class="seal-grid">
    <div class="seal-box">
      <h3>甲方核对确认（盖章）</h3>
      <p>单位名称：${escapeHtml(statement.partyA)}</p>
      <p>核对意见：□ 金额无误，予以确认 &nbsp;&nbsp; □ 存在差异（另附明细）</p>
      <div class="seal-lines">
        <span>经办人签字：______________</span>
        <span>日期：____年__月__日</span>
      </div>
    </div>
    <div class="seal-box">
      <h3>乙方核对确认（盖章）</h3>
      <p>单位名称：${escapeHtml(statement.partyB)}</p>
      <p>核对意见：□ 金额无误，予以确认 &nbsp;&nbsp; □ 存在差异（另附明细）</p>
      <div class="seal-lines">
        <span>经办人签字：______________</span>
        <span>日期：____年__月__日</span>
      </div>
    </div>
  </section>
</body>
</html>`;
}

export async function renderCounterpartyStatementPdf(
  statement: CounterpartyStatementReadModel,
  actor: WatermarkActor,
  options: {
    renderHtmlToPdf?: (html: string) => Promise<Buffer>;
    chromiumPool?: SharedChromiumPool;
    pdfTimeoutMs?: number;
  } = {}
): Promise<Buffer> {
  const html = buildCounterpartyStatementHtml(statement);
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
                format: "A4",
                printBackground: true,
                margin: { top: "14mm", right: "14mm", bottom: "16mm", left: "14mm" }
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

  const watermarked = await applyDynamicPdfWatermark(rawPdf, actor, {
    extraLines: [statement.statementNo]
  });
  return watermarked.buffer;
}
