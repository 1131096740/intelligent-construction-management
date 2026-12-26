import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import {
  DEFAULT_CJK_FONT_STACK,
  DEFAULT_SERIF_TITLE_FONT_STACK,
  getOptionalInlineFontFaceCss
} from "../pdf/html-to-pdf";
import { normalizePdfToUnicodeCmaps } from "../pdf/pdf-cjk-cmap";
import {
  DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS,
  DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS,
  resolveChromiumRenderTimeoutMs,
  sharedChromiumPool
} from "../pdf/shared-chromium.service";
import { buildPdfPageNumberFooterTemplate } from "../pdf/voucher-pdf-styles";
import { sanitizeApprovalPdfValue } from "./approval-pdf-labels";

const PDF_EPOCH = new Date("2000-01-01T00:00:00.000Z");

export type ApprovalPdfPaper = "A4_PORTRAIT" | "A5_LANDSCAPE";

export interface ApprovalPdfPrimaryParties {
  leftLabel: string;
  leftValue: string;
  rightLabel: string;
  rightValue: string;
}

export interface ApprovalPdfInfoField {
  label: string;
  value: string;
  spanFull?: boolean;
  emphasis?: "money" | "strong";
}

export interface ApprovalPdfSummaryTable {
  /** 可选表格分区标题（用于 A4 多页汇总表，如《项目资金计划审批单》表内/表外分块） */
  sectionTitle?: string;
  /** 可选左侧通天 14% 跨行标签（如「合同履约累计参考」） */
  sideLabel?: string;
  columns: Array<{
    header: string;
    width?: string;
    align?: "left" | "center" | "right";
  }>;
  rows: string[][];
  footerRow?: {
    label: string;
    spanText: string;
    amountText: string;
  };
}

export interface ApprovalPdfSignatureRow {
  role: string;
  name: string;
  signedAt: string;
  comment: string;
  relationship: string;
  signature: Buffer | null;
  pending?: boolean;
}

export interface ApprovalPdfV3Document {
  paper: ApprovalPdfPaper;
  title: string;
  code: string;
  codeLabel?: string;
  metaItems?: Array<{ label: string; value: string }>;
  incomplete?: boolean;
  primaryParties?: ApprovalPdfPrimaryParties;
  infoFields: ApprovalPdfInfoField[];
  summaryTable?: ApprovalPdfSummaryTable;
  summaryTables?: ApprovalPdfSummaryTable[];
  approvals: ApprovalPdfSignatureRow[];
  attachments?: string[];
  watermarkLines?: string[];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatMultiline(value: string): string {
  return escapeHtml(value).replaceAll("\n", "<br/>");
}

function detectImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function signatureDataUri(signature: Buffer | null): string | null {
  if (!signature) return null;
  const mime = detectImageMime(signature);
  if (!mime) {
    throw new BadRequestException("审批签名图片无法解码，不能生成正式审批单");
  }
  return `data:${mime};base64,${signature.toString("base64")}`;
}

function buildInfoRowsHtml(
  primaryParties: ApprovalPdfPrimaryParties | undefined,
  fields: readonly ApprovalPdfInfoField[],
  isA5: boolean
): string {
  const rows: string[] = [];
  const labelPad = isA5 ? "4px 6px" : "7px 8px";
  const valuePad = isA5 ? "4px 8px" : "7px 10px";

  if (primaryParties) {
    rows.push(`
      <tr>
        <td class="cell-label" style="padding:${labelPad}">${escapeHtml(primaryParties.leftLabel)}</td>
        <td class="cell-strong" style="padding:${valuePad}">${formatMultiline(sanitizeApprovalPdfValue(primaryParties.leftValue))}</td>
        <td class="cell-label" style="padding:${labelPad}">${escapeHtml(primaryParties.rightLabel)}</td>
        <td class="cell-strong" style="padding:${valuePad}">${formatMultiline(sanitizeApprovalPdfValue(primaryParties.rightValue))}</td>
      </tr>
    `);
  }

  let index = 0;
  while (index < fields.length) {
    const current = fields[index];
    if (!current) break;
    const isMoneyPair = current.emphasis === "money";
    const next = fields[index + 1];
    if (current.spanFull || !next || next.spanFull) {
      const valueClass =
        current.emphasis === "money"
          ? "cell-money"
          : current.emphasis === "strong"
            ? "cell-strong"
            : "";
      rows.push(`
        <tr class="${isMoneyPair ? "money-row" : ""}">
          <td class="cell-label" style="padding:${labelPad}">${escapeHtml(current.label)}</td>
          <td colspan="3" class="${valueClass}" style="padding:${valuePad}">${formatMultiline(sanitizeApprovalPdfValue(current.value))}</td>
        </tr>
      `);
      index += 1;
      continue;
    }

    const leftClass =
      current.emphasis === "money"
        ? "cell-money"
        : current.emphasis === "strong"
          ? "cell-strong"
          : "";
    const rightClass =
      next.emphasis === "money"
        ? "cell-money"
        : next.emphasis === "strong"
          ? "cell-strong"
          : "";
    const rowClass = current.emphasis === "money" || next.emphasis === "money" ? "money-row" : "";
    rows.push(`
      <tr class="${rowClass}">
        <td class="cell-label" style="padding:${labelPad}">${escapeHtml(current.label)}</td>
        <td class="${leftClass}" style="padding:${valuePad}">${formatMultiline(sanitizeApprovalPdfValue(current.value))}</td>
        <td class="cell-label" style="padding:${labelPad}">${escapeHtml(next.label)}</td>
        <td class="${rightClass}" style="padding:${valuePad}">${formatMultiline(sanitizeApprovalPdfValue(next.value))}</td>
      </tr>
    `);
    index += 2;
  }

  return `
    <table class="doc-table no-thead info-table">
      <colgroup>
        <col style="width:14%" /><col style="width:36%" />
        <col style="width:14%" /><col style="width:36%" />
      </colgroup>
      <tbody>${rows.join("")}</tbody>
    </table>
  `;
}

function buildSummaryTableHtml(table: ApprovalPdfSummaryTable | undefined, isA5: boolean): string {
  if (!table) return "";
  const cellPad = isA5 ? "3.5px 6px" : "6px 8px";
  const headPad = isA5 ? "3.5px 5px" : "5px 6px";

  if (table.sideLabel) {
    const colWidth = `${(86 / Math.max(1, table.columns.length)).toFixed(2)}%`;
    const colgroup = `<col style="width:14%" />${table.columns.map(() => `<col style="width:${colWidth}" />`).join("")}`;
    const totalRowSpan = table.rows.length + 1;
    const headerCells = table.columns.map((col) => `<th style="padding:${headPad}">${escapeHtml(col.header)}</th>`).join("");
    const dataRows = table.rows.map((row) =>
      `<tr class="rowspan-continuation">${row.map((cell, idx) => {
        const align = table.columns[idx]?.align ?? "center";
        return `<td class="num" style="padding:${cellPad};text-align:${align}">${formatMultiline(sanitizeApprovalPdfValue(cell))}</td>`;
      }).join("")}</tr>`
    ).join("");
    return `
      <table class="doc-table no-thead summary-table">
        <colgroup>${colgroup}</colgroup>
        <tbody>
          <tr>
            <td rowspan="${totalRowSpan}" class="cell-label cell-rowspan-full" style="padding:${cellPad}">${formatMultiline(table.sideLabel)}</td>
            ${headerCells}
          </tr>
          ${dataRows}
        </tbody>
      </table>
    `;
  }

  const colgroup = table.columns
    .map((col) => (col.width ? `<col style="width:${col.width}" />` : "<col />"))
    .join("");
  const headers = table.columns.map((col) => `<th style="padding:${headPad}">${escapeHtml(col.header)}</th>`).join("");
  const dataRows = table.rows.map((row) =>
    `<tr>${row.map((cell, idx) => {
      const align = table.columns[idx]?.align ?? "left";
      const cls = idx === 0 ? "num" : align === "right" ? "num" : "";
      return `<td class="${cls}" style="padding:${cellPad};text-align:${align}">${formatMultiline(sanitizeApprovalPdfValue(cell, ""))}</td>`;
    }).join("")}</tr>`
  ).join("");

  const footerHtml = table.footerRow
    ? `
      <tr class="money-row">
        <td class="cell-label" style="padding:${cellPad}">${escapeHtml(table.footerRow.label)}</td>
        <td colspan="${Math.max(1, table.columns.length - 2)}" class="cell-strong" style="padding:${cellPad}">
          ${formatMultiline(sanitizeApprovalPdfValue(table.footerRow.spanText))}
        </td>
        <td class="cell-money num" style="padding:${cellPad};text-align:right">
          ${escapeHtml(sanitizeApprovalPdfValue(table.footerRow.amountText))}
        </td>
      </tr>
    `
    : "";

  const sectionTitleHtml = table.sectionTitle
    ? `<div class="table-section-title">${escapeHtml(table.sectionTitle)}</div>`
    : "";

  return `
    ${sectionTitleHtml}
    <table class="doc-table summary-table">
      <colgroup>${colgroup}</colgroup>
      <thead><tr>${headers}</tr></thead>
      <tbody>${dataRows}${footerHtml}</tbody>
    </table>
  `;
}

function buildApprovalsHtml(approvals: readonly ApprovalPdfSignatureRow[], isA5: boolean): string {
  const rows = approvals.length
    ? approvals.map((row) => {
        const isPending = row.pending === true;
        const sigUri = isPending ? null : signatureDataUri(row.signature);
        const commentParts = [row.relationship, row.comment]
          .map((part) => part?.trim())
          .filter((part): part is string => Boolean(part))
          .map((part) => sanitizeApprovalPdfValue(part, ""));
        const commentText = commentParts.join("；");
        return `
          <tr class="sig-row">
            <td class="cell-label sig-role">${escapeHtml(sanitizeApprovalPdfValue(row.role, "审批岗位"))}</td>
            <td class="sig-actor">
              ${
                isPending
                  ? `<span class="pending-label">待办理</span>`
                  : `<div class="actor-name">${escapeHtml(sanitizeApprovalPdfValue(row.name, "—"))}</div><div class="actor-time num">${escapeHtml(row.signedAt)}</div>`
              }
            </td>
            <td class="sig-comment"><div class="sig-comment-inner">${isPending ? "" : formatMultiline(commentText)}</div></td>
            <td class="sig-image-cell">
              ${
                isPending
                  ? `<span class="pending-sig">（待签字）</span>`
                  : sigUri
                    ? `<img class="sig-img" src="${sigUri}" alt="" />`
                    : `<span class="pending-sig">—</span>`
              }
            </td>
          </tr>
        `;
      }).join("")
    : `
      <tr class="sig-row">
        <td colspan="4" style="text-align:center;color:#64748b;padding:10px">（无签批记录）</td>
      </tr>
    `;

  const pad = isA5 ? "3.5px 5px" : "6px 6px";
  return `
    <table class="doc-table sig-table">
      <colgroup>
        <col style="width:14%" />
        <col style="width:21%" />
        <col style="width:43%" />
        <col style="width:22%" />
      </colgroup>
      <thead>
        <tr>
          <th style="padding:${pad}">审批岗位</th>
          <th style="padding:${pad}">审批人 / 签批时间</th>
          <th style="padding:${pad}">审批意见</th>
          <th style="padding:${pad}">签名</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function buildAttachmentsHtml(attachments: readonly string[] | undefined, isA5: boolean): string {
  if (!attachments?.length) return "";
  const pad = isA5 ? "4px 6px" : "7px 10px";
  const items = attachments
    .map((name, idx) => `${idx + 1}. ${sanitizeApprovalPdfValue(name, "附件")}`)
    .join(isA5 ? "；" : "\n");
  return `
    <table class="doc-table no-thead attach-table">
      <colgroup>
        <col style="width:14%" />
        <col style="width:86%" />
      </colgroup>
      <tbody>
        <tr>
          <td class="cell-label" style="padding:${pad}">随单附件<br/><span class="attach-count">（共 ${attachments.length} 份）</span></td>
          <td style="padding:${pad};color:#334155;line-height:1.5">${formatMultiline(items)}</td>
        </tr>
      </tbody>
    </table>
  `;
}

function buildWatermarkHtml(lines: readonly string[] | undefined, incomplete: boolean): string {
  const text = (lines ?? []).map((line) => line.trim()).filter(Boolean).join("  ·  ");
  if (!text) return "";
  const safe = escapeHtml(text);
  const cls = incomplete ? "wm-item wm-item-pending" : "wm-item";
  const cells = Array.from({ length: 12 }, () => `<div class="${cls}">${safe}</div>`).join("");
  return `<div class="wm-layer"><div class="wm-grid">${cells}</div></div>`;
}

export function buildApprovalFormV3Html(doc: ApprovalPdfV3Document, fontFaceCss = ""): string {
  const isA5 = doc.paper === "A5_LANDSCAPE";
  const incomplete = doc.incomplete === true;
  const sealText = incomplete ? "审批中 · 仅供查看" : "已审结";
  const sealClass = incomplete ? "seal-pending" : "seal-done";
  const codeLabel = doc.codeLabel ?? "单据编号";
  const metaItems = (doc.metaItems ?? [])
    .filter((item) => item.value.trim())
    .map(
      (item) =>
        `<span>${escapeHtml(item.label)}：<span class="meta-val num">${escapeHtml(sanitizeApprovalPdfValue(item.value))}</span></span>`
    )
    .join("");

  const density =
    isA5 && (doc.approvals.length >= 6 || (doc.summaryTable?.rows.length ?? 0) >= 5 || doc.infoFields.length >= 9)
      ? "ultra"
      : isA5 && (doc.approvals.length >= 5 || (doc.summaryTable?.rows.length ?? 0) >= 4 || doc.infoFields.length >= 7)
        ? "compact"
        : "normal";

  const pageCss = isA5
    ? "@page { size: 595.28pt 419.53pt; margin: 6mm 9mm; }"
    : "@page { size: 595.28pt 841.89pt; margin: 12mm 13mm 14mm 13mm; }";

  const baseFont = isA5
    ? density === "ultra"
      ? "8.5pt"
      : density === "compact"
        ? "9pt"
        : "9.5pt"
    : "10pt";
  const titleFont = isA5 ? (density === "ultra" ? "14.5pt" : "16pt") : "19pt";
  const sigMinHeight = isA5 ? (density === "ultra" ? "30px" : density === "compact" ? "35px" : "42px") : "50px";
  const sigImgHeight = isA5 ? (density === "ultra" ? "21px" : density === "compact" ? "25px" : "29px") : "36px";

  const headerHtml = isA5
    ? `
      <div class="header-a5">
        <div class="meta-left">${escapeHtml(codeLabel)}：<strong class="num">${escapeHtml(doc.code)}</strong></div>
        <div class="title-center"><h1 class="doc-title">${escapeHtml(doc.title)}</h1></div>
        <div class="meta-right">${metaItems}<span class="${sealClass}">${sealText}</span></div>
      </div>
    `
    : `
      <div class="title-block-a4"><h1 class="doc-title">${escapeHtml(doc.title)}</h1></div>
      <div class="meta-bar-a4">
        <div class="meta-group">
          <span>${escapeHtml(codeLabel)}：<strong class="num">${escapeHtml(doc.code)}</strong></span>
          ${metaItems}
        </div>
        <span class="${sealClass}">${sealText}</span>
      </div>
    `;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />
  <style>
    ${fontFaceCss}
    ${pageCss}
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #ffffff; color: #0f172a; }
    body {
      font-family: ${DEFAULT_CJK_FONT_STACK};
      font-size: ${baseFont};
      line-height: 1.42;
      line-break: strict;
      font-synthesis: weight style;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    p, dd, li { orphans: 3; widows: 3; }
    .sheet { position: relative; width: 100%; }
    .num {
      font-variant-numeric: tabular-nums lining-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
    }
    .doc-title {
      font-family: ${DEFAULT_SERIF_TITLE_FONT_STACK};
      font-size: ${titleFont};
      font-weight: 700;
      letter-spacing: 0.06em;
      color: #0f172a;
      display: inline-block;
      margin: 0;
      padding: 0 14px 4px 14px;
      border-bottom: 3px double #111827;
      line-height: 1.15;
    }
    .title-block-a4 { text-align: center; margin-bottom: 10px; }
    .meta-bar-a4 {
      display: flex; align-items: flex-end; justify-content: space-between;
      font-size: 9pt; color: #475569; margin-bottom: 6px; padding: 0 2px;
    }
    .meta-group { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; }
    .meta-group strong, .meta-left strong { color: #0f172a; font-weight: 600; }
    .meta-val { color: #1e293b; }
    .header-a5 {
      display: grid; grid-template-columns: 1fr auto 1fr; align-items: end;
      margin-bottom: 6px; gap: 8px;
    }
    .meta-left { font-size: 8.5pt; color: #475569; }
    .title-center { text-align: center; }
    .meta-right {
      display: flex; align-items: center; justify-content: flex-end;
      gap: 3px 8px; font-size: 8.5pt; color: #475569; flex-wrap: wrap;
    }
    .seal-done {
      border: 1.25px solid #1e293b; color: #1e293b; padding: 1.5px 6px;
      font-size: 8.5pt; font-weight: 600; letter-spacing: 0.06em; line-height: 1.2; white-space: nowrap;
    }
    .seal-pending {
      border: 1.5px double #92400e; color: #92400e; background: rgba(251, 191, 36, 0.06);
      padding: 1.5px 7px; font-size: 8.5pt; font-weight: 700; letter-spacing: 0.06em; line-height: 1.2; white-space: nowrap;
    }
    /*
     * 单元格级四边外框绘制法（border-collapse: separate + 容器无外框）：
     * 彻底消除 A4 多页审批单跨页断框、左右竖线毛刺与右边界裁切；
     * 重复表头 thead 每页顶部自带完整 1.5px 封口黑线。
     */
    .unified-form { width: 100%; }
    .doc-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      border: none;
    }
    .unified-form > .doc-table + .doc-table,
    .unified-form > .doc-table + .table-section-title {
      margin-top: ${isA5 ? "-1.5px" : "5px"};
    }
    .table-section-title + .doc-table {
      margin-top: 0;
    }
    .doc-table th, .doc-table td {
      border-right: 0.75px solid #475569;
      border-bottom: 0.75px solid #475569;
      vertical-align: middle;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .doc-table tr:not(.rowspan-continuation) > :first-child {
      border-left: 1.5px solid #111827;
    }
    .doc-table tr > :last-child {
      border-right: 1.5px solid #111827;
    }
    .doc-table thead th {
      border-top: 1.5px solid #111827;
      border-bottom: 1px solid #334155;
    }
    .doc-table.no-thead tbody tr:first-child > th,
    .doc-table.no-thead tbody tr:first-child > td {
      border-top: 1.5px solid #111827;
    }
    .doc-table tbody tr:last-child > th,
    .doc-table tbody tr:last-child > td,
    .doc-table .cell-rowspan-full {
      border-bottom: 1.5px solid #111827;
    }
    .doc-table th {
      background: #f1f5f9; color: #1e293b; font-weight: 600; text-align: center;
      font-size: ${isA5 ? "8.5pt" : "9.5pt"};
    }
    .cell-label { background: #f8fafc; color: #334155; font-weight: 500; text-align: center; }
    .cell-strong { font-weight: 600; color: #0f172a; }
    .cell-money {
      font-weight: 700;
      color: #020617;
      font-size: ${isA5 ? "10.5pt" : "12pt"};
      font-variant-numeric: tabular-nums lining-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
    }
    .summary-table .cell-money {
      font-size: ${isA5 ? "9.5pt" : "10pt"};
      white-space: nowrap;
    }
    .money-row td:not(.cell-label) { background: #fcfcfd; }
    .sig-table thead, .summary-table thead { display: table-header-group; }
    .summary-table tbody tr { break-inside: avoid; page-break-inside: avoid; }
    .table-section-title {
      background: #e2e8f0; color: #0f172a; font-weight: 700;
      font-size: ${isA5 ? "8.5pt" : "9.5pt"};
      padding: ${isA5 ? "3px 6px" : "5px 10px"};
      border-top: 1.5px solid #111827;
      border-left: 1.5px solid #111827;
      border-right: 1.5px solid #111827;
      border-bottom: none;
      break-after: avoid; page-break-after: avoid;
    }
    .sig-row { break-inside: avoid; page-break-inside: avoid; height: ${sigMinHeight}; }
    .sig-role { padding: ${isA5 ? "3px 5px" : "5px 6px"}; font-size: ${isA5 ? "8.5pt" : "9.5pt"}; height: ${sigMinHeight}; }
    .sig-actor { padding: ${isA5 ? "3px 5px" : "5px 6px"}; text-align: center; line-height: 1.25; height: ${sigMinHeight}; }
    .actor-name { font-weight: 500; color: #0f172a; }
    .actor-time { font-size: ${isA5 ? "7.5pt" : "8pt"}; color: #64748b; margin-top: 1px; }
    .sig-comment { padding: ${isA5 ? "3px 6px" : "5px 8px"}; color: #1e293b; line-height: 1.25; height: ${sigMinHeight}; }
    .sig-comment-inner {
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .sig-image-cell { padding: 2px 4px; text-align: center; height: ${sigMinHeight}; }
    .sig-img { max-height: ${sigImgHeight}; max-width: 92%; object-fit: contain; display: block; margin: 0 auto; }
    .pending-label { color: #b45309; font-size: ${isA5 ? "8pt" : "8.5pt"}; }
    .pending-sig { color: #94a3b8; font-size: ${isA5 ? "7.5pt" : "8pt"}; }
    .attach-count { font-size: ${isA5 ? "7.5pt" : "8pt"}; color: #64748b; }
    .wm-layer {
      position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 50;
    }
    .wm-grid {
      position: absolute; inset: -35%; display: grid; grid-template-columns: repeat(2, 1fr);
      gap: ${isA5 ? "56px 26px" : "92px 34px"}; transform: rotate(-24deg);
      align-content: center; justify-items: center;
    }
    .wm-item {
      font-size: ${isA5 ? "10pt" : "11pt"}; font-weight: 500; color: rgba(100, 116, 139, 0.13);
      white-space: nowrap; letter-spacing: 0.04em;
    }
    .wm-item-pending { color: rgba(146, 64, 14, 0.16); }
  </style>
</head>
<body>
  ${buildWatermarkHtml(doc.watermarkLines, incomplete)}
  <div class="sheet">
    ${headerHtml}
    <div class="unified-form">
      ${buildInfoRowsHtml(doc.primaryParties, doc.infoFields, isA5)}
      ${buildSummaryTableHtml(doc.summaryTable, isA5)}
      ${(doc.summaryTables ?? []).map((table) => buildSummaryTableHtml(table, isA5)).join("")}
      ${buildApprovalsHtml(doc.approvals, isA5)}
      ${buildAttachmentsHtml(doc.attachments, isA5)}
    </div>
  </div>
</body>
</html>`;
}

/**
 * 构建 A4 竖向审批单独立帧页脚模板（`第 X 页 / 共 Y 页`，`7.5pt`）。
 * Chromium `footerTemplate` 运行于独立隔离帧，不继承主文档 `@font-face`，显式声明系统字体栈。
 */
export function buildApprovalA4FooterTemplate(): string {
  return buildPdfPageNumberFooterTemplate({ fontSize: "7.5pt", paddingX: "13mm" });
}

export async function closeApprovalPdfBrowser(): Promise<void> {
  await sharedChromiumPool.close();
}

async function getFontFaceCss(): Promise<string> {
  return getOptionalInlineFontFaceCss({ cjkFontFamily: "Jiangkong Chinese" });
}

/**
 * 渲染新版 V3.1 正式凭证级审批单 PDF：
 * - A4 竖向：合同审批单、项目付款审批表、多页《项目资金计划审批单》（底边距 14mm，带页码且跨页不断框）；
 * - A5 横向：其余全部审批单，严守 `displayHeaderFooter: false` 且自动严控为单页（A5 绝不溢出到第 2 页）。
 */
export async function renderApprovalFormV3Pdf(doc: ApprovalPdfV3Document): Promise<Buffer> {
  return renderQueuedV3Pdf(doc);
}

async function renderQueuedV3Pdf(doc: ApprovalPdfV3Document): Promise<Buffer> {
  const fontFace = await getFontFaceCss();
  const html = buildApprovalFormV3Html(doc, fontFace);
  const isA4 = doc.paper === "A4_PORTRAIT";
  const setContentTimeoutMs = resolveChromiumRenderTimeoutMs(
    process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS,
    DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS
  );
  const pdfPrintTimeoutMs = resolveChromiumRenderTimeoutMs(
    process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS,
    DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS
  );

  try {
    return await sharedChromiumPool.withContext(
      async (context) => {
        let pdfTimeout: NodeJS.Timeout | undefined;
        const page = await context.newPage();
        try {
          await page.route("**/*", (route) => route.abort());
          await page.setContent(html, { waitUntil: "load", timeout: setContentTimeoutMs });

          const renderWithScale = async (scale: number) => {
            const bytes = await Promise.race([
              page.pdf(
                isA4
                  ? {
                      preferCSSPageSize: true,
                      printBackground: true,
                      scale,
                      displayHeaderFooter: true,
                      headerTemplate: "<span></span>",
                      footerTemplate: buildApprovalA4FooterTemplate(),
                      margin: { top: "12mm", right: "13mm", bottom: "14mm", left: "13mm" }
                    }
                  : {
                      preferCSSPageSize: true,
                      printBackground: true,
                      scale,
                      displayHeaderFooter: false
                    }
              ),
              new Promise<never>((_resolve, reject) => {
                pdfTimeout = setTimeout(() => reject(new Error("审批单 PDF 生成超时")), pdfPrintTimeoutMs);
                pdfTimeout.unref?.();
              })
            ]);
            clearTimeout(pdfTimeout);
            return Buffer.from(bytes);
          };

          let buffer = await renderWithScale(1);
          let pdf = await PDFDocument.load(buffer, { updateMetadata: false });

          // A5 横向恒定 1 页：若内容偏多触发第 2 页，按单调页数二分查找可落入 1 页 A5 的最大缩放比例（最多 3 次打印）。
          if (doc.paper === "A5_LANDSCAPE" && pdf.getPageCount() > 1) {
            const scales = [0.92, 0.85, 0.78, 0.72, 0.66, 0.6, 0.54] as const;
            let lo = 0;
            let hi = scales.length - 1;
            let bestBuffer: typeof buffer | null = null;
            let bestPdf: PDFDocument | null = null;
            let lastBuffer = buffer;
            let lastPdf = pdf;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const candidateBuffer = await renderWithScale(scales[mid]);
              const candidatePdf = await PDFDocument.load(candidateBuffer, { updateMetadata: false });
              lastBuffer = candidateBuffer;
              lastPdf = candidatePdf;
              if (candidatePdf.getPageCount() === 1) {
                bestBuffer = candidateBuffer;
                bestPdf = candidatePdf;
                hi = mid - 1;
              } else {
                lo = mid + 1;
              }
            }
            buffer = bestBuffer ?? lastBuffer;
            pdf = bestPdf ?? lastPdf;
          }

          // 精确校准 ISO 216 物理纸张尺寸（消除 Chromium CSS 像素取整带来的 0.32pt 微差）
          const targetWidth = 595.28;
          const targetHeight = doc.paper === "A5_LANDSCAPE" ? 419.53 : 841.89;
          for (const pdfPage of pdf.getPages()) {
            pdfPage.setSize(targetWidth, targetHeight);
          }

          normalizePdfToUnicodeCmaps(pdf);
          pdf.setCreationDate(PDF_EPOCH);
          pdf.setModificationDate(PDF_EPOCH);
          return Buffer.from(await pdf.save());
        } finally {
          clearTimeout(pdfTimeout);
          await page.close().catch(() => undefined);
        }
      },
      { unavailableMessage: "审批单 PDF 渲染服务暂未就绪，请联系管理员" }
    );
  } catch (error) {
    if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) {
      throw error;
    }
    throw new ServiceUnavailableException("审批单 PDF 生成失败，请稍后重试");
  }
}

export interface ExpenseLineForSummary {
  sortOrder: number;
  expenseCategory: string;
  occurredOn: Date;
  purpose: string;
  quantity?: string | null;
  receiptCount: number;
  amountCents: bigint;
  amountYuan?: string | null;
}

/**
 * 兜底 A（费用报销明细）：
 * - ≤ 5 条：逐条展示完整明细（含数量）；
 * - > 5 条：自动按费用类别归并汇总（最多 4 行），保住 1 页 A5 清晰易读。
 */
export function buildExpenseDetailSummaryTable(
  lines: readonly ExpenseLineForSummary[],
  formatDateFn: (date: Date) => string,
  formatCentsFn: (cents: bigint) => string,
  footer: { uppercase: string; offsetText: string; payableText: string; totalText: string }
): ApprovalPdfSummaryTable {
  if (lines.length <= 5) {
    const rows = lines.length
      ? lines.map((line) => [
          line.occurredOn.getTime() ? formatDateFn(line.occurredOn) : "—",
          sanitizeApprovalPdfValue(line.expenseCategory, "其他费用"),
          sanitizeApprovalPdfValue(line.purpose, "—"),
          line.quantity?.trim() || "—",
          `${line.receiptCount} 张`,
          line.amountYuan ? line.amountYuan : formatCentsFn(line.amountCents)
        ])
      : [["—", "—", "（无费用明细）", "—", "0 张", "0.00"]];
    return {
      columns: [
        { header: "发生日期", width: "14%", align: "center" },
        { header: "费用类别", width: "14%", align: "center" },
        { header: "用途明细", width: "37%", align: "left" },
        { header: "数量", width: "8%", align: "center" },
        { header: "票据", width: "9%", align: "center" },
        { header: "金额（元）", width: "18%", align: "right" }
      ],
      rows,
      footerRow: {
        label: "合计金额",
        spanText: `大写：${footer.uppercase}（${footer.offsetText} · ${footer.payableText}）`,
        amountText: footer.totalText
      }
    };
  }

  // > 5 条：按费用类别归并（兜底 A）
  const grouped = new Map<string, { count: number; receipts: number; cents: bigint; purposes: string[] }>();
  for (const line of lines) {
    const category = sanitizeApprovalPdfValue(line.expenseCategory, "其他费用");
    const entry = grouped.get(category) ?? { count: 0, receipts: 0, cents: 0n, purposes: [] };
    entry.count += 1;
    entry.receipts += line.receiptCount;
    entry.cents += line.amountCents;
    if (line.purpose.trim() && entry.purposes.length < 2) {
      entry.purposes.push(line.purpose.trim());
    }
    grouped.set(category, entry);
  }
  const entries = [...grouped.entries()].sort((a, b) => (b[1].cents > a[1].cents ? 1 : b[1].cents < a[1].cents ? -1 : 0));
  const capped = entries.slice(0, 3);
  if (entries.length > 3) {
    const rest = entries.slice(3).reduce(
      (acc, [cat, item]) => ({
        count: acc.count + item.count,
        receipts: acc.receipts + item.receipts,
        cents: acc.cents + item.cents,
        categories: acc.categories.length < 3 ? [...acc.categories, cat] : acc.categories
      }),
      { count: 0, receipts: 0, cents: 0n, categories: [] as string[] }
    );
    capped.push([
      "其他类别汇总",
      {
        count: rest.count,
        receipts: rest.receipts,
        cents: rest.cents,
        purposes: [rest.categories.join("、") + (entries.length > 6 ? " 等" : "")]
      }
    ]);
  }

  return {
    columns: [
      { header: "费用类别汇总", width: "14%", align: "center" },
      { header: `汇总摘要（共 ${lines.length} 条明细，已按类别归并，详见附表）`, width: "48%", align: "left" },
      { header: "明细 / 票据", width: "18%", align: "center" },
      { header: "小计（元）", width: "20%", align: "right" }
    ],
    rows: capped.map(([category, item]) => [
      category,
      item.purposes.join("；") || "详见费用明细附表",
      `${item.count} 笔 · ${item.receipts} 张票`,
      formatCentsFn(item.cents)
    ]),
    footerRow: {
      label: "合计金额",
      spanText: `大写：${footer.uppercase}（${footer.offsetText} · ${footer.payableText}）`,
      amountText: footer.totalText
    }
  };
}

export interface SpotMaterialLineForSummary {
  materialName: string;
  specification: string | null;
  unit: string | null;
  quantity: string;
  note: string | null;
}

/**
 * 兜底 A（零星材料采购清单）：
 * - ≤ 5 条：逐项展示完整清单；
 * - > 5 条：展示前 4 项 + 末行合并汇总说明，保住 1 页 A5。
 */
export function buildSpotMaterialSummaryTable(
  lines: readonly SpotMaterialLineForSummary[]
): ApprovalPdfSummaryTable {
  const columns: ApprovalPdfSummaryTable["columns"] = [
    { header: "材料名称", width: "26%", align: "left" },
    { header: "规格型号", width: "22%", align: "left" },
    { header: "单位", width: "12%", align: "center" },
    { header: "数量", width: "14%", align: "right" },
    { header: "备注", width: "26%", align: "left" }
  ];
  if (lines.length <= 5) {
    return {
      columns,
      rows: lines.length
        ? lines.map((line) => [
            line.materialName,
            line.specification ?? "—",
            line.unit ?? "待确定",
            line.quantity,
            line.note ?? ""
          ])
        : [["（无材料明细）", "—", "—", "—", ""]]
    };
  }
  const head = lines.slice(0, 4).map((line) => [
    line.materialName,
    line.specification ?? "—",
    line.unit ?? "待确定",
    line.quantity,
    line.note ?? ""
  ]);
  head.push([
    `其余 ${lines.length - 4} 项材料`,
    "已合并汇总",
    "—",
    `共 ${lines.length} 项`,
    "完整清单详见系统采购明细附表"
  ]);
  return { columns, rows: head };
}
