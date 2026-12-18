import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import {
  DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS,
  DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS,
  resolveChromiumRenderTimeoutMs,
  sharedChromiumPool
} from "../pdf/shared-chromium.service";
import { sanitizeApprovalPdfValue } from "./approval-pdf-labels";

const FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");
const PDF_EPOCH = new Date("2000-01-01T00:00:00.000Z");

const CJK_RADICAL_SUPPLEMENT_MAP: Readonly<Record<number, number>> = {
  0x2e9f: 0x6bcd, // ⺟ -> 母
  0x2ea0: 0x6c11, // ⺠ -> 民
  0x2ea9: 0x738b, // ⺩ -> 王
  0x2eab: 0x76ee, // ⺫ -> 目
  0x2eb4: 0x7f51, // ⺴ -> 网
  0x2ebc: 0x8089, // ⺼ -> 肉
  0x2ec4: 0x897f, // ⻄ -> 西
  0x2ec5: 0x89c1, // ⻅ -> 见
  0x2ec6: 0x89d2, // ⻆ -> 角
  0x2ec9: 0x8d1d, // ⻉ -> 贝
  0x2ecb: 0x8f66, // ⻋ -> 车
  0x2ed1: 0x9577, // ⻑ -> 長
  0x2ed3: 0x957f, // ⻓ -> 长
  0x2ed4: 0x95e8, // ⻔ -> 门
  0x2ed8: 0x9752, // ⻘ -> 青
  0x2ed9: 0x97e6, // ⻙ -> 韦
  0x2eda: 0x9875, // ⻚ -> 页
  0x2edb: 0x98ce, // ⻛ -> 风
  0x2edc: 0x98de, // ⻜ -> 飞
  0x2ee2: 0x9a6c, // ⻢ -> 马
  0x2ee3: 0x9aa8, // ⻣ -> 骨
  0x2ee4: 0x9b3c, // ⻤ -> 鬼
  0x2ee5: 0x9c7c, // ⻥ -> 鱼
  0x2ee6: 0x9e1f, // ⻦ -> 鸟
  0x2ee7: 0x5364, // ⻧ -> 卤
  0x2ee8: 0x9ea6, // ⻨ -> 麦
  0x2ee9: 0x9ec4, // ⻩ -> 黄
  0x2eeb: 0x6589, // ⻫ -> 齊
  0x2eec: 0x9f50, // ⻬ -> 齐
  0x2eed: 0x6b6f, // ⻭ -> 歯
  0x2eee: 0x9f7f, // ⻮ -> 齿
  0x2eef: 0x7adc, // ⻯ -> 竜
  0x2ef0: 0x9f99, // ⻰ -> 龙
  0x2ef3: 0x9f9f  // ⻳ -> 龟
};

function normalizeCjkRadicalCodePoint(cp: number): number {
  if (cp >= 0x2f00 && cp <= 0x2fd5) {
    const normalized = String.fromCodePoint(cp).normalize("NFKC");
    if (normalized.length === 1) {
      return normalized.codePointAt(0) ?? cp;
    }
  }
  return CJK_RADICAL_SUPPLEMENT_MAP[cp] ?? cp;
}

function formatHex4(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, "0");
}

function normalizeToUnicodeCmapText(cmap: string): string {
  let updated = cmap.replace(/beginbfchar([\s\S]*?)endbfchar/g, (_match, body: string) => {
    const rewritten = body.replace(
      /(<[0-9A-Fa-f]+>\s*)<([0-9A-Fa-f]{4})>/g,
      (entry, src: string, dstHex: string) => {
        const cp = parseInt(dstHex, 16);
        const normalized = normalizeCjkRadicalCodePoint(cp);
        return normalized === cp ? entry : `${src}<${formatHex4(normalized)}>`;
      }
    );
    return `beginbfchar${rewritten}endbfchar`;
  });

  updated = updated.replace(/beginbfrange([\s\S]*?)endbfrange/g, (_match, body: string) => {
    const rewritten = body
      .replace(
        /(<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*)\[([^\]]+)\]/g,
        (_entry, prefix: string, list: string) => {
          const mappedList = list.replace(/<([0-9A-Fa-f]{4})>/g, (token, hex: string) => {
            const cp = parseInt(hex, 16);
            const normalized = normalizeCjkRadicalCodePoint(cp);
            return normalized === cp ? token : `<${formatHex4(normalized)}>`;
          });
          return `${prefix}[${mappedList}]`;
        }
      )
      .replace(
        /(<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*)<([0-9A-Fa-f]{4})>/g,
        (entry, prefix: string, startHex: string, endHex: string, dstHex: string) => {
          const start = parseInt(startHex, 16);
          const end = parseInt(endHex, 16);
          const dst = parseInt(dstHex, 16);
          const count = end - start + 1;
          if (count <= 0 || count > 256) return entry;
          let changed = false;
          const mapped: string[] = [];
          for (let offset = 0; offset < count; offset += 1) {
            const cp = dst + offset;
            const normalized = normalizeCjkRadicalCodePoint(cp);
            if (normalized !== cp) changed = true;
            mapped.push(`<${formatHex4(normalized)}>`);
          }
          return changed ? `${prefix}[${mapped.join(" ")}]` : entry;
        }
      );
    return `beginbfrange${rewritten}endbfrange`;
  });

  return updated;
}

/**
 * Chromium/Skia 嵌入 NotoSansSC-Regular.otf 时，共享字形（方/目/人/金/用/工/日/民/见/长/页等）
 * 的 ToUnicode CMap 会优先映射到低位康熙部首（U+2E80..U+2FD5），导致 PDF 文本复制与搜索异常。
 * 这里将 ToUnicode CMap 中的康熙/CJK 部首统一归一化为标准中文汉字码位。
 */
function normalizePdfToUnicodeCmaps(pdf: PDFDocument): void {
  for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.getContentsSize() > 128_000) continue;
    let decoded: Uint8Array;
    try {
      const filter = object.dict.get(PDFName.of("Filter"))?.toString();
      if (filter && filter !== "/FlateDecode") continue;
      decoded = filter === "/FlateDecode" ? decodePDFRawStream(object).decode() : object.getContents();
    } catch {
      continue;
    }
    const text = Buffer.from(decoded).toString("latin1");
    if (!text.includes("begincmap") || !text.includes("endcmap")) continue;
    const normalized = normalizeToUnicodeCmapText(text);
    if (normalized === text) continue;
    const replacement = pdf.context.flateStream(Buffer.from(normalized, "latin1"));
    pdf.context.assign(ref, replacement);
  }
}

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
    <table class="doc-table info-table">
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
      `<tr>${row.map((cell, idx) => {
        const align = table.columns[idx]?.align ?? "center";
        return `<td class="num" style="padding:${cellPad};text-align:${align}">${formatMultiline(sanitizeApprovalPdfValue(cell))}</td>`;
      }).join("")}</tr>`
    ).join("");
    return `
      <table class="doc-table summary-table">
        <colgroup>${colgroup}</colgroup>
        <tbody>
          <tr>
            <td rowspan="${totalRowSpan}" class="cell-label" style="padding:${cellPad}">${formatMultiline(table.sideLabel)}</td>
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
    <table class="doc-table attach-table">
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
    : "@page { size: 595.28pt 841.89pt; margin: 12mm 13mm; }";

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
      font-family: "Noto Sans SC", "Noto Sans CJK SC", "Heiti SC", "STHeiti", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Zen Hei", "WenQuanYi Micro Hei", "Approval Chinese", sans-serif;
      font-size: ${baseFont};
      line-height: 1.42;
      font-synthesis: weight style;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet { position: relative; width: 100%; }
    .num { font-variant-numeric: tabular-nums; }
    .doc-title {
      font-family: "Songti SC", "STSong", "SimSun", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "WenQuanYi Zen Hei", "Noto Serif CJK SC", "Approval Chinese", serif;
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
    .unified-form { border: 1.5px solid #111827; width: 100%; }
    .doc-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    .doc-table + .doc-table { border-top: 1.25px solid #1f2937; }
    .doc-table th, .doc-table td {
      border-right: 0.75px solid #64748b;
      border-bottom: 0.75px solid #64748b;
      vertical-align: middle;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .doc-table tr > :last-child { border-right: none; }
    .doc-table tbody tr:last-child td { border-bottom: none; }
    .doc-table th {
      background: #f1f5f9; color: #1e293b; font-weight: 600; text-align: center;
      border-bottom: 0.9px solid #475569; font-size: ${isA5 ? "8.5pt" : "9.5pt"};
    }
    .cell-label { background: #f8fafc; color: #334155; font-weight: 500; text-align: center; }
    .cell-strong { font-weight: 600; color: #0f172a; }
    .cell-money { font-weight: 700; color: #020617; font-size: ${isA5 ? "10.5pt" : "12pt"}; }
    .money-row td:not(.cell-label) { background: #fcfcfd; }
    .sig-table thead, .summary-table thead { display: table-header-group; }
    .summary-table tbody tr { break-inside: avoid; page-break-inside: avoid; }
    .table-section-title {
      background: #e2e8f0; color: #0f172a; font-weight: 700;
      font-size: ${isA5 ? "8.5pt" : "9.5pt"};
      padding: ${isA5 ? "3px 6px" : "5px 10px"};
      border-top: 1.25px solid #1f2937; border-bottom: 0.75px solid #475569;
      break-after: avoid; page-break-after: avoid;
    }
    .sig-row { break-inside: avoid; page-break-inside: avoid; height: ${sigMinHeight}; }
    .sig-role { padding: ${isA5 ? "3px 5px" : "5px 6px"}; font-size: ${isA5 ? "8.5pt" : "9.5pt"}; height: ${sigMinHeight}; }
    .sig-actor { padding: ${isA5 ? "3px 5px" : "5px 6px"}; text-align: center; line-height: 1.25; height: ${sigMinHeight}; }
    .actor-name { font-weight: 500; color: #0f172a; }
    .actor-time { font-size: ${isA5 ? "7.5pt" : "8pt"}; color: #64748b; margin-top: 1px; }
    .sig-comment { padding: ${isA5 ? "3px 6px" : "5px 8px"}; color: #1e293b; line-height: 1.25; height: ${sigMinHeight}; }
    .sig-comment-inner {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: ${isA5 ? "2" : "3"};
      overflow: hidden;
      max-height: ${isA5 ? "2.5em" : "3.8em"};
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

let sharedFontFace: Promise<string> | undefined;

export async function closeApprovalPdfBrowser(): Promise<void> {
  await sharedChromiumPool.close();
}

async function getFontFaceCss(): Promise<string> {
  // Rely on OS / fontconfig Noto Sans SC by default (eliminating 10.6 MB Base64 HTML injection per render).
  if (process.env.PDF_INLINE_FONT_FALLBACK !== "true") {
    return "";
  }
  sharedFontFace ??= readFile(FONT_PATH).then(
    (font) =>
      `@font-face { font-family: "Approval Chinese"; src: url(data:font/otf;base64,${font.toString("base64")}) format("opentype"); font-weight: 100 900; font-style: normal; font-display: block; }`,
    () => ""
  );
  return sharedFontFace;
}

/**
 * 渲染新版 V3.1 正式凭证级审批单 PDF：
 * - A4 竖向：合同审批单、项目付款审批表；
 * - A5 横向：其余全部审批单，且自动严控为单页（A5 绝不溢出到第 2 页）。
 */
export async function renderApprovalFormV3Pdf(doc: ApprovalPdfV3Document): Promise<Buffer> {
  return renderQueuedV3Pdf(doc);
}

async function renderQueuedV3Pdf(doc: ApprovalPdfV3Document): Promise<Buffer> {
  const fontFace = await getFontFaceCss();
  const html = buildApprovalFormV3Html(doc, fontFace);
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
              page.pdf({ preferCSSPageSize: true, printBackground: true, scale }),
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
