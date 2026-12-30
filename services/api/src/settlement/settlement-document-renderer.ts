import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { approvalDate, approvalDateTime } from "../approval/approval-date";
import {
  DEFAULT_CJK_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf,
  validateRasterImageToDataUri
} from "../pdf/html-to-pdf";

const A4_LANDSCAPE_WIDTH_PT = 841.89;
const A4_LANDSCAPE_HEIGHT_PT = 595.28;
const PDF_CONTENT_CAPACITY = 382;
const PDF_FINAL_CONTENT_CAPACITY = 242;
const PDF_TABLE_FONT_SIZE_PT = 6.5;
const PDF_TABLE_LINE_HEIGHT_PT = 9.412;
const LINE_TABLE_WIDTHS = [26, 94, 84, 34, 48, 64, 64, 40, 70, 56, 70, 143.89];
const PDF_TABLE_HEADERS = [
  "序号",
  "名称",
  "规格型号",
  "单位",
  "数量",
  "不含税单价",
  "含税单价",
  "税率",
  "不含税金额",
  "税额",
  "含税金额",
  "备注"
] as const;

const SETTLEMENT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  approval_pending: "审批中",
  approval_rejected: "审批退回",
  pending_generation: "待生成",
  approved_pending_archive: "已批待归档",
  archive_pending: "待归档确认",
  pending_archive_confirm: "待归档确认",
  effective: "已生效",
  partially_paid: "部分已付款",
  paid: "已付款",
  withdrawn: "已撤回",
  abandoned: "已放弃",
  voided: "已作废"
};
export const SETTLEMENT_SIGNATURE_BOARD_LAYOUT = {
  margin: 24,
  boardTop: 470,
  boardHeight: 78,
  imageTopOffset: 18,
  imageHeight: 28,
  dateTopOffset: 61,
  dateHeight: 10
} as const;

export type SettlementDocumentContractType =
  | "material_purchase"
  | "equipment_rental"
  | "labor_subcontract"
  | "professional_subcontract"
  | "other"
  | "general_settlement";

export interface SettlementApprovalSignatureRow {
  nodeName: string;
  roleName: string;
  roleKey?: string | null;
  approverName: string;
  comment: string;
  approvedAt: Date | null;
  signatureImage?: Buffer | null;
}

export interface SettlementDocumentInput {
  settlementId: string;
  settlementCode: string;
  periodLabel: string;
  status: string;
  projectName: string;
  contractCode: string;
  contractName: string;
  counterparty: string;
  companyEntityName: string;
  contractRelationshipLabel?: string;
  amountCents: bigint;
  invoiceType: string;
  taxMode: string;
  defaultTaxRatePercent: string | null;
  taxFactRevision: number | null;
  finalCumulativeAmountCents?: bigint | null;
  payableAmountCents: bigint;
  previousEffectiveSettlementCents: bigint;
  isFinal: boolean;
  generatedAt: Date;
  approvalPreview?: boolean;
  documentRevision?: number | null;
  contractTypeKey?: SettlementDocumentContractType | null;
  /** 历史已存档结算单只读渲染兼容已退役的 engineering_tech；新结算一律仅使用现行岗位。 */
  fieldReviewerRoleKey?: "material_staff" | "engineering_foreman" | "engineering_tech" | null;
  lines: SettlementDocumentLine[];
  approvalRows: SettlementApprovalSignatureRow[];
}

export interface SettlementDocumentLine {
  sourceType: "contract_bill_row" | "visa_change" | "manual_adjustment";
  name: string;
  specification?: string | null;
  unit: string | null;
  quantity: string | null;
  taxInclusiveUnitPrice: string | null;
  taxExclusiveUnitPrice: string | null;
  taxRatePercent: string | null;
  taxInclusiveAmountCents: bigint;
  taxExclusiveAmountCents: bigint | null;
  taxAmountCents: bigint | null;
  remark: string | null;
}

export function settlementDocumentTitle(input: Pick<SettlementDocumentInput, "contractTypeKey" | "isFinal">) {
  const names: Record<string, string> = {
    material_purchase: "材料采购",
    equipment_rental: "机械设备租赁",
    labor_subcontract: "劳务",
    professional_subcontract: "专业分包",
    other: "其他",
    general_settlement: "其他"
  };
  return `${names[input.contractTypeKey ?? ""] ?? "工程"}${input.isFinal ? "最终" : "过程"}结算单`;
}

export function settlementStatusLabel(value: string): string {
  return SETTLEMENT_STATUS_LABELS[value] ?? "状态待确认";
}

export interface SettlementDocumentRow {
  source: string;
  previousCumulativeCents: bigint;
  currentSettlementCents: bigint;
  afterCumulativeCents: bigint;
  payableAmountCents: bigint;
  remark: string;
}

export function settlementDocumentRows(input: SettlementDocumentInput): SettlementDocumentRow[] {
  const previousCumulativeCents =
    input.previousEffectiveSettlementCents > 0n
      ? input.previousEffectiveSettlementCents
      : 0n;
  const finalCumulativeCents =
    input.finalCumulativeAmountCents ??
    (input.amountCents > previousCumulativeCents
      ? input.amountCents
      : previousCumulativeCents);
  const currentSettlementCents = input.isFinal
    ? input.finalCumulativeAmountCents == null
      ? input.amountCents - previousCumulativeCents > 0n
        ? input.amountCents - previousCumulativeCents
        : 0n
      : input.amountCents
    : input.amountCents;
  const afterCumulativeCents = input.isFinal
    ? input.finalCumulativeAmountCents == null
      ? previousCumulativeCents + currentSettlementCents
      : finalCumulativeCents
    : previousCumulativeCents + input.amountCents;

  return [
    {
      source: input.isFinal ? "最终结算" : input.periodLabel,
      previousCumulativeCents,
      currentSettlementCents,
      afterCumulativeCents,
      payableAmountCents: input.payableAmountCents,
      remark: input.isFinal
        ? "最终审定累计结算总额 - 前序已生效累计结算金额"
        : "本期结算金额"
    }
  ];
}

export function settlementSignatureBoardPageIndexes(
  rangeStart: number,
  rangeCount: number,
  signaturePageCount: number
): number[] {
  const pageCount = Math.max(Math.trunc(rangeCount), 0);
  return pageCount > 0 && signaturePageCount > 0 ? [rangeStart + pageCount - 1] : [];
}

export async function renderSettlementDraftExcel(input: SettlementDocumentInput): Promise<Buffer> {
  assertSettlementTaxLabels(input);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "建工智管";
  workbook.created = input.generatedAt;
  workbook.modified = input.generatedAt;

  const sheet = workbook.addWorksheet("结算单", {
    pageSetup: {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: {
        left: 0.3,
        right: 0.3,
        top: 0.5,
        bottom: 0.5,
        header: 0.2,
        footer: 0.2
      }
    }
  });
  sheet.pageSetup.printTitlesRow = "1:9";
  sheet.headerFooter.oddHeader = '&C&"Arial,Bold"&24草稿';
  sheet.views = [{ state: "frozen", ySplit: 9 }];
  sheet.columns = [
    { width: 6 },
    { width: 12 },
    { width: 20 },
    { width: 7 },
    { width: 10 },
    { width: 12 },
    { width: 12 },
    { width: 8 },
    { width: 13 },
    { width: 13 },
    { width: 12 },
    { width: 24 }
  ];

  sheet.mergeCells("A1:L1");
  sheet.getCell("A1").value = "工程结算单";
  sheet.getCell("A1").font = { size: 18, bold: true };
  sheet.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
  sheet.getRow(1).height = 28;

  sheet.mergeCells("A2:L2");
  sheet.getCell("A2").value = "草稿";
  sheet.getCell("A2").font = { size: 22, bold: true, color: { argb: "FFBFBFBF" } };
  sheet.getCell("A2").alignment = { horizontal: "center", vertical: "middle" };
  sheet.getRow(2).height = 32;

  const infoRows = [
    ["项目名称", input.projectName, "", "结算编号", input.settlementCode, "", "结算期次", input.periodLabel, "", "", "", ""],
    ["合同名称", input.contractName, "", "合同编号", input.contractCode, "", "相对方", input.counterparty, "", "", "", ""],
    ["签约主体", input.companyEntityName, "", "结算类型", input.isFinal ? "最终结算" : "过程结算", "", "生成日期", formatDate(input.generatedAt), "", "", "", ""],
    ["状态", settlementStatusLabel(input.status), "", "合同分类", input.contractRelationshipLabel ?? "待确认分类", "", "", "", "", "", "", ""]
  ];
  for (const values of infoRows) {
    sheet.addRow(values);
  }

  sheet.addRow([
    "税务事实",
    "发票类型",
    settlementInvoiceTypeLabel(input.invoiceType),
    "税率模式",
    settlementTaxModeLabel(input.taxMode),
    "默认税率",
    input.defaultTaxRatePercent ? `${input.defaultTaxRatePercent}%` : "—",
    "税务资料",
    input.taxFactRevision == null ? "未提供" : "已核对",
    "",
    "",
    ""
  ]);
  sheet.addRow([]);
  sheet.addRow(["序号", "来源", "名称", "单位", "数量", "含税单价", "不含税单价", "税率", "含税金额", "不含税金额", "税额", "备注"]);
  const headerRow = sheet.getRow(9);
  headerRow.font = { bold: true };
  headerRow.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  headerRow.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF7" } };
    cell.border = thinBorder();
  });

  input.lines.forEach((line, index) => {
    const manualAdjustment = line.sourceType === "manual_adjustment";
    const visaChange = line.sourceType === "visa_change";
    const excelRow = sheet.addRow([
      index + 1,
      manualAdjustment ? "人工调整" : visaChange ? "签证/变更" : "合同清单项",
      line.name,
      line.unit ?? "-",
      line.quantity ?? "-",
      line.taxInclusiveUnitPrice ?? "-",
      line.taxExclusiveUnitPrice ?? "-",
      line.taxRatePercent === null ? "-" : `${line.taxRatePercent}%`,
      centsToYuanText(line.taxInclusiveAmountCents),
      line.taxExclusiveAmountCents === null
        ? "-"
        : centsToYuanText(line.taxExclusiveAmountCents),
      line.taxAmountCents === null ? "-" : centsToYuanText(line.taxAmountCents),
      manualAdjustment
        ? `人工调整，不适用合同单价税额拆分${line.remark ? `；${line.remark}` : ""}`
        : line.remark ?? ""
    ]);
    excelRow.eachCell((cell, columnNumber) => {
      cell.border = thinBorder();
      cell.alignment = {
        horizontal:
          (columnNumber >= 5 && columnNumber <= 11) ? "right" : "center",
        vertical: "middle",
        wrapText: true
      };
    });
  });

  sheet.addRow([]);
  const summaryHeader = sheet.addRow([
    "来源",
    "期前累计结算金额",
    "本期结算金额",
    "期后累计结算金额",
    "本期可付金额",
    "备注"
  ]);
  summaryHeader.font = { bold: true };
  settlementDocumentRows(input).forEach((row) => {
    sheet.addRow([
      row.source,
      centsToYuanText(row.previousCumulativeCents),
      centsToYuanText(row.currentSettlementCents),
      centsToYuanText(row.afterCumulativeCents),
      centsToYuanText(row.payableAmountCents),
      row.remark
    ]);
  });
  sheet.addRow([]);
  const signTitle = sheet.addRow(["审批签字栏"]);
  signTitle.font = { bold: true };
  sheet.addRow(["审批节点", "审批角色", "审批人姓名", "审批意见", "审批时间", "手写签名/姓名", ""]);
  const signatureRows = input.approvalRows.length
    ? input.approvalRows
    : [{ nodeName: "", roleName: "", approverName: "", comment: "", approvedAt: null }];
  for (const row of signatureRows) {
    sheet.addRow([
      row.nodeName,
      row.roleName,
      row.approverName,
      row.comment,
      row.approvedAt ? formatDateTime(row.approvedAt) : "",
      row.approverName,
      ""
    ]);
  }

  sheet.eachRow((row) => {
    row.eachCell((cell) => {
      cell.alignment = { ...cell.alignment, vertical: "middle", wrapText: true };
    });
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export async function renderSettlementArchivePdf(input: SettlementDocumentInput): Promise<Buffer> {
  assertSettlementTaxLabels(input);
  const pages = settlementPdfPagePlan(input);
  const slots = settlementSignatureRoleSlots(input);
  const signatureDataUris = new Map<string, string>();
  for (const slot of slots) {
    const evidence = findSignatureEvidence(input.approvalRows, slot.key, slot.label);
    if (evidence?.signatureImage) {
      const dataUri = await validateRasterImageToDataUri(evidence.signatureImage, {
        invalidMessage: "结算签名图片无法解码，不能生成正式结算单",
        asBadRequest: true
      });
      signatureDataUris.set(slot.key, dataUri);
    }
  }
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const html = buildSettlementArchiveHtml(input, pages, signatureDataUris, fontFaceCss);
  return renderOfflineHtmlToPdf(html, {
    pageSize: { width: A4_LANDSCAPE_WIDTH_PT, height: A4_LANDSCAPE_HEIGHT_PT },
    normalizeBoxes: true,
    useObjectStreams: false,
    unavailableMessage: "结算单 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "结算单 PDF 生成超时，请稍后重试",
    failureMessage: "结算单 PDF 生成失败，请稍后重试"
  });
}

export interface SettlementPdfPagePlan {
  pageNumber: number;
  pageCount: number;
  settlementCode: string;
  revisionLabel: string;
  pageMarker: string;
  lineStartIndex: number;
  lines: SettlementDocumentLine[];
  tableHeaders: readonly string[];
  renderedRows: Array<{ cells: string[]; height: number }>;
  signatureRoleLabels: readonly string[];
}

function estimateCharAdvancePt(char: string, fontSize: number): number {
  const code = char.codePointAt(0) ?? 0;
  if (char === " " || char === "\t") return fontSize * 0.25;
  if (code <= 0x7e) {
    if (/[ilI1.,;:'"|!]/u.test(char)) return fontSize * 0.36;
    if (/[MWmw@#%&]/u.test(char)) return fontSize * 0.85;
    return fontSize * 0.58;
  }
  return fontSize * 1.0;
}

function estimateWrappedTextHeightPt(
  text: string,
  maxWidthPt: number,
  fontSize = PDF_TABLE_FONT_SIZE_PT
): number {
  if (!text) return PDF_TABLE_LINE_HEIGHT_PT;
  const widthLimit = Math.max(maxWidthPt - 0.5, fontSize);
  let totalLines = 0;
  for (const paragraph of text.split(/\r?\n/u)) {
    if (!paragraph) {
      totalLines += 1;
      continue;
    }
    let lines = 1;
    let lineWidth = 0;
    for (const ch of Array.from(paragraph)) {
      const advance = estimateCharAdvancePt(ch, fontSize);
      if (lineWidth > 0 && lineWidth + advance > widthLimit) {
        lines += 1;
        lineWidth = advance;
      } else {
        lineWidth += advance;
      }
    }
    totalLines += lines;
  }
  return totalLines * PDF_TABLE_LINE_HEIGHT_PT;
}

export function settlementPdfPagePlan(input: SettlementDocumentInput): SettlementPdfPagePlan[] {
  const heightOf = (cells: string[]) => Math.max(26, ...cells.map((cell, i) =>
    estimateWrappedTextHeightPt(cell, LINE_TABLE_WIDTHS[i] - 6) + 10));
  const pages: Array<{ lines: SettlementDocumentLine[]; renderedRows: Array<{ cells: string[]; height: number }>; lineStartIndex: number }> = [];
  let current = { lines: [] as SettlementDocumentLine[], renderedRows: [] as Array<{ cells: string[]; height: number }>, lineStartIndex: 0 };
  let used = 0;
  const append = (line: SettlementDocumentLine, cells: string[], lineIndex: number) => {
    const height = heightOf(cells);
    if (used + height > PDF_CONTENT_CAPACITY) {
      pages.push(current);
      current = { lines: [], renderedRows: [], lineStartIndex: lineIndex };
      used = 0;
    }
    current.lines.push(line);
    current.renderedRows.push({ cells, height });
    used += height;
  };
  input.lines.forEach((line, index) => {
    let remaining = settlementLineCells(line, index + 1);
    while (heightOf(remaining) > 242) {
      const segment = remaining.map((text, column) => {
        const chars = Array.from(text);
        let low = 0, high = chars.length;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (estimateWrappedTextHeightPt(chars.slice(0, middle).join(""), LINE_TABLE_WIDTHS[column] - 6) + 10 <= 242) low = middle;
          else high = middle - 1;
        }
        return chars.slice(0, low).join("");
      });
      append(line, segment, index);
      remaining = remaining.map((text, column) => text.slice(segment[column].length));
    }
    if (remaining.some(Boolean)) append(line, remaining, index);
  });
  if (current.renderedRows.length || !pages.length) pages.push(current);
  const last = pages.at(-1)!;
  if (last.renderedRows.reduce((sum, row) => sum + row.height, 0) > PDF_FINAL_CONTENT_CAPACITY) {
    let split = last.renderedRows.length;
    let tailHeight = 0;
    while (split > 0 && tailHeight + last.renderedRows[split - 1].height <= PDF_FINAL_CONTENT_CAPACITY) {
      tailHeight += last.renderedRows[--split].height;
    }
    pages.push({ lines: last.lines.splice(split), renderedRows: last.renderedRows.splice(split), lineStartIndex: last.lineStartIndex + split });
  }
  const signatureRoleLabels = settlementSignatureRoleSlots(input).map((slot) => slot.label);
  return pages.map((page, pageIndex) => ({
    ...page,
    pageNumber: pageIndex + 1,
    pageCount: pages.length,
    settlementCode: input.settlementCode,
    revisionLabel: "结算单",
    pageMarker: `第 ${pageIndex + 1}/${pages.length} 页`,
    tableHeaders: PDF_TABLE_HEADERS,
    signatureRoleLabels: pageIndex === pages.length - 1 ? signatureRoleLabels : []
  }));
}

function settlementLineCells(line: SettlementDocumentLine, number: number): string[] {
  const prefix = line.sourceType === "manual_adjustment" ? "人工调整" : line.sourceType === "visa_change" ? "签证/变更" : "";
  return [String(number), line.name, line.specification ?? "—", line.unit ?? "—", line.quantity ?? "—",
    line.taxExclusiveUnitPrice ?? "—", line.taxInclusiveUnitPrice ?? "—",
    line.taxRatePercent == null ? "—" : `${line.taxRatePercent}%`,
    line.taxExclusiveAmountCents === null ? "—" : centsToYuanText(line.taxExclusiveAmountCents),
    line.taxAmountCents === null ? "—" : centsToYuanText(line.taxAmountCents), centsToYuanText(line.taxInclusiveAmountCents),
    [prefix, line.remark].filter(Boolean).join("；")];
}

export function settlementSignatureRoleSlots(input: SettlementDocumentInput) {
  const contractType = input.contractTypeKey;
  const fieldRole = input.fieldReviewerRoleKey;
  const materialRoute =
    contractType === "material_purchase" ||
    contractType === "equipment_rental" ||
    fieldRole === "material_staff";
  const engineeringRoute =
    contractType === "labor_subcontract" ||
    contractType === "professional_subcontract" ||
    contractType === "other" ||
    contractType === "general_settlement" ||
    fieldRole === "engineering_foreman" ||
    fieldRole === "engineering_tech";
  if (materialRoute) {
    return [
      { key: "counterparty", label: "乙方" },
      { key: "preparer", label: "编制人" },
      { key: "material_staff", label: "物资员" },
      { key: "material_director", label: "物资部主管" },
      { key: "contract_director", label: "合同部主管" },
      { key: "project_manager", label: "项目经理" },
      { key: "finance_director", label: "财务主管" }
    ] as const;
  }
  if (engineeringRoute) {
    const fieldLabel = fieldRole === "engineering_tech" ? "技术负责人" : "施工员";
    return [
      { key: "counterparty", label: "乙方" },
      { key: "preparer", label: "编制人" },
      { key: fieldRole ?? "engineering_foreman", label: fieldLabel },
      { key: "engineering_director", label: "项目技术总工" },
      { key: "contract_director", label: "合同部主管" },
      { key: "project_manager", label: "项目经理" },
      { key: "finance_director", label: "财务主管" }
    ] as const;
  }
  return [
    { key: "counterparty", label: "乙方" },
    { key: "preparer", label: "编制人" },
    { key: "field_reviewer", label: "现场复核人" },
    { key: "route_supervisor", label: "业务主管" },
    { key: "contract_director", label: "合同部主管" },
    { key: "project_manager", label: "项目经理" },
    { key: "finance_director", label: "财务主管" }
  ] as const;
}

function buildSettlementArchiveHtml(
  input: SettlementDocumentInput,
  pages: SettlementPdfPagePlan[],
  signatureDataUris: ReadonlyMap<string, string>,
  fontFaceCss: string
): string {
  const margin = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.margin;
  const contentWidth = A4_LANDSCAPE_WIDTH_PT - margin * 2;
  const title = input.approvalPreview ? "结算审批单（审批未完成）" : settlementDocumentTitle(input);

  const pagesHtml = pages
    .map((page, index) => {
      const isLastPage = index === pages.length - 1;
      const summaryHtml = isLastPage ? buildSettlementSummaryHtml(input, margin, contentWidth) : "";
      const signatureHtml = isLastPage
        ? buildSingleRowSignatureBoardHtml(input, margin, contentWidth, signatureDataUris)
        : "";
      return `
        <section class="page${isLastPage ? " page-last" : ""}">
          <div class="doc-title" style="left:${margin}pt;top:18pt;width:${contentWidth}pt;">${escapeHtml(title)}</div>
          <div class="sub-header" style="left:${margin}pt;top:44pt;width:${contentWidth}pt;">
            <span class="sub-left">结算编号：${escapeHtml(page.settlementCode)}&nbsp;&nbsp;&nbsp;&nbsp;合同编号：${escapeHtml(input.contractCode)}&nbsp;&nbsp;&nbsp;&nbsp;单据：${escapeHtml(page.revisionLabel)}</span>
            <span class="sub-right">${escapeHtml(page.pageMarker)}</span>
          </div>
          ${buildCompactInfoRowsHtml(input, margin, 60, contentWidth)}
          ${buildSettlementLineTableHtml(page, margin, 136, contentWidth)}
          ${summaryHtml}
          ${signatureHtml}
          <div class="doc-footer" style="left:${margin}pt;top:558pt;width:${contentWidth}pt;">生成日期：${escapeHtml(formatDate(input.generatedAt))}</div>
        </section>
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${OFFLINE_PDF_CSP_META}
  <title>${escapeHtml(title)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: ${A4_LANDSCAPE_WIDTH_PT}pt ${A4_LANDSCAPE_HEIGHT_PT}pt;
      margin: 0;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #111827;
      font-family: ${DEFAULT_CJK_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page {
      position: relative;
      width: ${A4_LANDSCAPE_WIDTH_PT}pt;
      height: ${A4_LANDSCAPE_HEIGHT_PT}pt;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .page-last {
      page-break-after: auto;
      break-after: auto;
    }
    .doc-title {
      position: absolute;
      font-size: 16pt;
      line-height: 1.25;
      text-align: center;
      color: #111827;
    }
    .sub-header {
      position: absolute;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      font-size: 7.5pt;
      line-height: 1.3;
      color: #334155;
    }
    .sub-left { text-align: left; }
    .sub-right { text-align: right; }
    .fixed-table {
      position: absolute;
      border-collapse: collapse;
      table-layout: fixed;
    }
    .fixed-table td {
      border: 0.5pt solid #94a3b8;
      padding: 0;
      vertical-align: top;
      color: #111827;
      overflow: hidden;
    }
    .fixed-table td.hl {
      background: #edf2f7;
    }
    .cell-box {
      width: 100%;
      height: 100%;
      padding: 4pt 3pt 3pt 3pt;
      overflow: hidden;
      word-break: break-all;
      overflow-wrap: anywhere;
    }
    .cell-info {
      font-size: 7.5pt;
      line-height: 1.3;
      text-align: center;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .cell-grid {
      font-size: ${PDF_TABLE_FONT_SIZE_PT}pt;
      line-height: ${PDF_TABLE_LINE_HEIGHT_PT}pt;
    }
    .align-center { text-align: center; }
    .align-right { text-align: right; }
    .sig-board {
      position: absolute;
      display: flex;
      flex-direction: row;
    }
    .sig-cell {
      position: relative;
      height: 100%;
      border: 0.6pt solid #64748b;
      margin-left: -0.6pt;
      overflow: hidden;
    }
    .sig-cell:first-child {
      margin-left: 0;
    }
    .sig-role {
      position: absolute;
      top: 4pt;
      left: 3pt;
      right: 3pt;
      height: 12pt;
      font-size: 8pt;
      line-height: 12pt;
      text-align: center;
      color: #111827;
      overflow: hidden;
      white-space: nowrap;
    }
    .sig-img-wrap {
      position: absolute;
      top: ${SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageTopOffset}pt;
      left: 8pt;
      right: 8pt;
      height: ${SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageHeight}pt;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .sig-img {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
      display: block;
    }
    .sig-fallback {
      position: absolute;
      top: 32pt;
      left: 4pt;
      right: 4pt;
      height: 12pt;
      font-size: 7pt;
      line-height: 12pt;
      text-align: center;
      color: #334155;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .sig-date {
      position: absolute;
      top: ${SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateTopOffset}pt;
      left: 3pt;
      right: 3pt;
      height: ${SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateHeight}pt;
      font-size: 6.5pt;
      line-height: ${SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateHeight}pt;
      text-align: center;
      color: #334155;
      overflow: hidden;
      white-space: nowrap;
    }
    .doc-footer {
      position: absolute;
      font-size: 6.5pt;
      line-height: 1.3;
      text-align: center;
      color: #475569;
    }
  </style>
</head>
<body>${pagesHtml}</body>
</html>`;
}

function buildCompactInfoRowsHtml(
  input: SettlementDocumentInput,
  x: number,
  y: number,
  contentWidth: number
): string {
  const widths = [58, 210, 58, 150, 58, contentWidth - 534];
  const rows: Array<{ height: number; values: string[] }> = [
    {
      height: 21,
      values: ["项目", input.projectName, "合同", input.contractName, "乙方", input.counterparty]
    },
    {
      height: 21,
      values: [
        "签约主体",
        input.companyEntityName,
        "合同分类",
        input.contractRelationshipLabel ?? "待确认分类",
        "结算期次",
        input.periodLabel
      ]
    },
    {
      height: 22,
      values: [
        "发票类型",
        settlementInvoiceTypeLabel(input.invoiceType),
        "税率",
        input.defaultTaxRatePercent ? `${input.defaultTaxRatePercent}%` : "—",
        "税务事实",
        `${input.taxFactRevision == null ? "未提供" : "已核对"} · ${settlementTaxModeLabel(input.taxMode)}`
      ]
    }
  ];
  const colgroup = widths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const body = rows
    .map((row) => {
      const cells = row.values
        .map((value, idx) => {
          const hl = idx === 0 || idx === 2 || idx === 4 ? ' class="hl"' : "";
          return `<td${hl} style="height:${row.height}pt;"><div class="cell-box cell-info">${escapeHtml(value)}</div></td>`;
        })
        .join("");
      return `<tr style="height:${row.height}pt;">${cells}</tr>`;
    })
    .join("");
  return `<table class="fixed-table" style="left:${x}pt;top:${y}pt;width:${contentWidth}pt;"><colgroup>${colgroup}</colgroup><tbody>${body}</tbody></table>`;
}

const SETTLEMENT_INVOICE_TYPE_LABELS: Record<string, string> = {
  vat_general: "增值税普通发票",
  vat_special: "增值税专用发票",
  none: "无票",
  增值税普通发票: "增值税普通发票",
  增值税专用发票: "增值税专用发票",
  无票: "无票"
};

const SETTLEMENT_TAX_MODE_LABELS: Record<string, string> = {
  single_rate: "单一税率",
  multiple_rate: "多税率",
  单一税率: "单一税率",
  多税率: "多税率",
  特殊多税率: "特殊多税率"
};

function settlementInvoiceTypeLabel(value: string): string {
  return SETTLEMENT_INVOICE_TYPE_LABELS[value] ?? "—";
}

function settlementTaxModeLabel(value: string): string {
  return SETTLEMENT_TAX_MODE_LABELS[value] ?? "—";
}

function assertSettlementTaxLabels(input: SettlementDocumentInput) {
  const invoiceTypeMissing = !input.invoiceType || input.invoiceType === "—";
  const taxModeMissing = !input.taxMode || input.taxMode === "—";
  if ((!invoiceTypeMissing && !SETTLEMENT_INVOICE_TYPE_LABELS[input.invoiceType]) ||
    (!taxModeMissing && !SETTLEMENT_TAX_MODE_LABELS[input.taxMode])) {
    throw new BadRequestException("结算单发票或税率信息不完整，暂无法生成文件");
  }
}

function buildSettlementLineTableHtml(
  page: SettlementPdfPagePlan,
  x: number,
  y: number,
  contentWidth: number
): string {
  const widths = [...LINE_TABLE_WIDTHS.slice(0, 11), contentWidth - 650];
  const rightAligned = new Set([0, 4, 5, 6, 7, 8, 9, 10]);
  const colgroup = widths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const headerCells = PDF_TABLE_HEADERS.map(
    (label) => `<td class="hl" style="height:30pt;"><div class="cell-box cell-grid align-center">${escapeHtml(label)}</div></td>`
  ).join("");
  const dataRows = page.renderedRows
    .map((row) => {
      const cells = row.cells
        .map((value, idx) => {
          const alignClass = rightAligned.has(idx) ? "align-right" : "align-center";
          return `<td style="height:${row.height}pt;"><div class="cell-box cell-grid ${alignClass}">${escapeHtml(value)}</div></td>`;
        })
        .join("");
      return `<tr style="height:${row.height}pt;">${cells}</tr>`;
    })
    .join("");
  return `<table class="fixed-table" style="left:${x}pt;top:${y}pt;width:${contentWidth}pt;"><colgroup>${colgroup}</colgroup><tbody><tr style="height:30pt;">${headerCells}</tr>${dataRows}</tbody></table>`;
}

function buildSettlementSummaryHtml(
  input: SettlementDocumentInput,
  x: number,
  contentWidth: number
): string {
  const row = settlementDocumentRows(input)[0];
  const widths = [88, 118, 118, 118, 118, contentWidth - 560];
  const headers = ["期前累计", "本期结算", "期后累计", "本期可付", "结算类型", "说明"];
  const values = [
    centsToYuanText(row.previousCumulativeCents),
    centsToYuanText(row.currentSettlementCents),
    centsToYuanText(row.afterCumulativeCents),
    centsToYuanText(row.payableAmountCents),
    row.source,
    row.remark
  ];
  const colgroup = widths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const headerCells = headers
    .map((label) => `<td class="hl" style="height:18pt;"><div class="cell-box cell-grid align-center">${escapeHtml(label)}</div></td>`)
    .join("");
  const valueCells = values
    .map((value, idx) => {
      const alignClass = idx <= 3 ? "align-right" : "align-center";
      return `<td style="height:26pt;"><div class="cell-box cell-grid ${alignClass}">${escapeHtml(value)}</div></td>`;
    })
    .join("");
  return `<table class="fixed-table" style="left:${x}pt;top:408pt;width:${contentWidth}pt;"><colgroup>${colgroup}</colgroup><tbody><tr style="height:18pt;">${headerCells}</tr><tr style="height:26pt;">${valueCells}</tr></tbody></table>`;
}

function buildSingleRowSignatureBoardHtml(
  input: SettlementDocumentInput,
  margin: number,
  contentWidth: number,
  signatureDataUris: ReadonlyMap<string, string>
): string {
  const boardY = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardTop;
  const boardHeight = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardHeight;
  const slots = settlementSignatureRoleSlots(input);
  const cellWidth = contentWidth / slots.length;
  const cells = slots
    .map((slot) => {
      const evidence = findSignatureEvidence(input.approvalRows, slot.key, slot.label);
      const dataUri = signatureDataUris.get(slot.key);
      const bodyHtml = dataUri
        ? `<div class="sig-img-wrap"><img class="sig-img" src="${dataUri}" alt="" /></div>`
        : `<div class="sig-fallback">${escapeHtml(evidence?.approverName ?? "")}</div>`;
      const dateText = evidence?.approvedAt ? formatDate(evidence.approvedAt) : "";
      return `
        <div class="sig-cell" style="width:${cellWidth}pt;">
          <div class="sig-role">${escapeHtml(slot.label)}</div>
          ${bodyHtml}
          <div class="sig-date">${escapeHtml(dateText)}</div>
        </div>
      `;
    })
    .join("");
  return `<div class="sig-board" style="left:${margin}pt;top:${boardY}pt;width:${contentWidth}pt;height:${boardHeight}pt;">${cells}</div>`;
}

function findSignatureEvidence(
  rows: SettlementApprovalSignatureRow[],
  roleKey: string,
  roleLabel: string
) {
  return rows.find((row) =>
    row.roleKey === roleKey ||
    row.roleName === roleLabel ||
    row.nodeName === roleLabel
  );
}

function thinBorder(): Partial<ExcelJS.Borders> {
  return {
    top: { style: "thin" },
    left: { style: "thin" },
    bottom: { style: "thin" },
    right: { style: "thin" }
  };
}

function centsToYuanText(amountCents: bigint) {
  const negative = amountCents < 0n;
  const absolute = negative ? -amountCents : amountCents;
  return `${negative ? "-" : ""}${absolute / 100n}.${(absolute % 100n)
    .toString()
    .padStart(2, "0")}`;
}

function formatDate(value: Date) {
  return approvalDate(value);
}

function formatDateTime(value: Date) {
  return approvalDateTime(value);
}
