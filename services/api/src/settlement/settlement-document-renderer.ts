import { resolve } from "node:path";
import { BadRequestException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { degrees, PDFDocument as PdfLibDocument } from "pdf-lib";
import PDFDocument = require("pdfkit");

const FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");
const PDF_CONTENT_CAPACITY = 382;
const PDF_FINAL_CONTENT_CAPACITY = 242;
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
  | "professional_subcontract";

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
  const names: Record<string, string> = { material_purchase: "材料采购", equipment_rental: "机械设备租赁", labor_subcontract: "劳务", professional_subcontract: "专业分包" };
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
  const margin = 24;
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin,
    autoFirstPage: false,
    compress: false
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolvePromise) => {
    doc.on("end", () => resolvePromise(Buffer.concat(chunks)));
  });

  doc.registerFont("cn", FONT_PATH);
  const pages = settlementPdfPagePlan(input);
  pages.forEach((page) => drawSettlementPdfPage(doc, input, page, margin));

  doc.end();
  const rendered = await done;
  const normalized = await PdfLibDocument.load(rendered);
  for (const page of normalized.getPages()) {
    const { width, height } = page.getSize();
    page.setMediaBox(0, 0, width, height);
    page.setCropBox(0, 0, width, height);
    page.setRotation(degrees(0));
  }
  return Buffer.from(await normalized.save({ useObjectStreams: false }));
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

export function settlementPdfPagePlan(input: SettlementDocumentInput): SettlementPdfPagePlan[] {
  const measure = new PDFDocument({ size: "A4", layout: "landscape", margin: 0 });
  measure.on("data", () => undefined);
  measure.registerFont("cn", FONT_PATH).font("cn").fontSize(6.5);
  const heightOf = (cells: string[]) => Math.max(26, ...cells.map((cell, i) =>
    measure.heightOfString(cell, { width: LINE_TABLE_WIDTHS[i] - 6 }) + 10));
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
          if (measure.heightOfString(chars.slice(0, middle).join(""), { width: LINE_TABLE_WIDTHS[column] - 6 }) + 10 <= 242) low = middle;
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
  measure.end();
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
    const fieldLabel = fieldRole === "engineering_tech" ? "施工员" : "工长";
    return [
      { key: "counterparty", label: "乙方" },
      { key: "preparer", label: "编制人" },
      { key: fieldRole ?? "engineering_foreman", label: fieldLabel },
      { key: "engineering_director", label: "项目总工" },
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

function drawSettlementPdfPage(
  doc: PDFKit.PDFDocument,
  input: SettlementDocumentInput,
  page: SettlementPdfPagePlan,
  margin: number
) {
  doc.addPage({ size: "A4", layout: "landscape", margin });
  doc.font("cn");
  const pageWidth = doc.page.width;
  const contentWidth = pageWidth - margin * 2;
  const title = input.approvalPreview ? "结算审批单（审批未完成）" : settlementDocumentTitle(input);
  doc.fontSize(16).text(title, margin, 18, { width: contentWidth, align: "center" });
  doc.fontSize(7.5).fillColor("#334155").text(
    `结算编号：${page.settlementCode}    合同编号：${input.contractCode}    单据：${page.revisionLabel}`,
    margin,
    44,
    { width: contentWidth / 2, align: "left" }
  );
  doc.text(page.pageMarker, margin + contentWidth / 2, 44, {
    width: contentWidth / 2,
    align: "right"
  });
  doc.fillColor("#111827");

  drawCompactInfoRows(doc, input, margin, 60, contentWidth);
  drawSettlementLineTable(doc, page, margin, 136, contentWidth);
  if (page.pageNumber === page.pageCount) {
    drawSettlementSummary(doc, input, margin, 408, contentWidth);
    drawSingleRowSignatureBoard(doc, input, margin, contentWidth);
  }
  doc.fontSize(6.5).fillColor("#475569").text(
    `生成日期：${formatDate(input.generatedAt)}`,
    margin,
    558,
    { width: contentWidth, align: "center" }
  );
  doc.fillColor("#111827");
}

function drawCompactInfoRows(
  doc: PDFKit.PDFDocument,
  input: SettlementDocumentInput,
  x: number,
  y: number,
  contentWidth: number
) {
  const widths = [58, 210, 58, 150, 58, contentWidth - 534];
  drawFixedRow(doc, x, y, ["项目", input.projectName, "合同", input.contractName, "乙方", input.counterparty], widths, 21, [0, 2, 4]);
  drawFixedRow(doc, x, y + 21, ["签约主体", input.companyEntityName, "合同分类", input.contractRelationshipLabel ?? "待确认分类", "结算期次", input.periodLabel], widths, 21, [0, 2, 4]);
  drawFixedRow(
    doc,
    x,
    y + 42,
    [
      "发票类型", settlementInvoiceTypeLabel(input.invoiceType),
      "税率", input.defaultTaxRatePercent ? `${input.defaultTaxRatePercent}%` : "—",
      "税务事实",
      `${input.taxFactRevision == null ? "未提供" : "已核对"} · ${settlementTaxModeLabel(input.taxMode)}`
    ],
    widths,
    22,
    [0, 2, 4]
  );
}

const SETTLEMENT_INVOICE_TYPE_LABELS: Record<string, string> = {
  vat_general: "增值税普通发票",
  vat_special: "增值税专用发票",
  增值税普通发票: "增值税普通发票",
  增值税专用发票: "增值税专用发票"
};

const SETTLEMENT_TAX_MODE_LABELS: Record<string, string> = {
  single_rate: "单一税率",
  multiple_rate: "特殊多税率",
  单一税率: "单一税率",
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
    throw new BadRequestException("结算单税务事实不完整，不能生成业务制品");
  }
}

function drawSettlementLineTable(
  doc: PDFKit.PDFDocument,
  page: SettlementPdfPagePlan,
  x: number,
  y: number,
  contentWidth: number
) {
  const widths = [...LINE_TABLE_WIDTHS.slice(0, 11), contentWidth - 650];
  drawFixedRow(doc, x, y, [...PDF_TABLE_HEADERS], widths, 30, PDF_TABLE_HEADERS.map((_, index) => index), 6.5);
  let rowY = y + 30;
  for (const row of page.renderedRows) {
    drawFixedRow(doc, x, rowY, row.cells, widths, row.height, [], 6.5, [0, 4, 5, 6, 7, 8, 9, 10]);
    rowY += row.height;
  }
}

function drawSettlementSummary(
  doc: PDFKit.PDFDocument,
  input: SettlementDocumentInput,
  x: number,
  y: number,
  contentWidth: number
) {
  const row = settlementDocumentRows(input)[0];
  const widths = [88, 118, 118, 118, 118, contentWidth - 560];
  drawFixedRow(doc, x, y, ["期前累计", "本期结算", "期后累计", "本期可付", "结算类型", "说明"], widths, 18, [0, 1, 2, 3, 4, 5], 6.5);
  drawFixedRow(
    doc,
    x,
    y + 18,
    [
      centsToYuanText(row.previousCumulativeCents),
      centsToYuanText(row.currentSettlementCents),
      centsToYuanText(row.afterCumulativeCents),
      centsToYuanText(row.payableAmountCents),
      row.source,
      row.remark
    ],
    widths,
    26,
    [],
    6.5,
    [0, 1, 2, 3]
  );
}

function drawSingleRowSignatureBoard(
  doc: PDFKit.PDFDocument,
  input: SettlementDocumentInput,
  margin: number,
  contentWidth: number
) {
  const boardY = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardTop;
  const boardHeight = SETTLEMENT_SIGNATURE_BOARD_LAYOUT.boardHeight;
  const slots = settlementSignatureRoleSlots(input);
  const cellWidth = contentWidth / slots.length;
  slots.forEach((slot, index) => {
    const x = margin + index * cellWidth;
    const evidence = findSignatureEvidence(input.approvalRows, slot.key, slot.label);
    doc.rect(x, boardY, cellWidth, boardHeight).strokeColor("#64748b").lineWidth(0.6).stroke();
    doc.font("cn").fillColor("#111827").fontSize(8).text(slot.label, x + 3, boardY + 4, {
      width: cellWidth - 6,
      height: 12,
      align: "center"
    });
    if (evidence?.signatureImage) {
      try {
        doc.image(evidence.signatureImage, x + 8, boardY + SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageTopOffset, {
          fit: [cellWidth - 16, SETTLEMENT_SIGNATURE_BOARD_LAYOUT.imageHeight],
          align: "center",
          valign: "center"
        });
      } catch {
        throw new BadRequestException("结算签名图片无法解码，不能生成正式结算单");
      }
    } else {
      drawSignatureFallback(doc, evidence?.approverName ?? "", x, boardY, cellWidth);
    }
    doc.fontSize(6.5).fillColor("#334155").text(
      evidence?.approvedAt ? formatDate(evidence.approvedAt) : "",
      x + 3,
      boardY + SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateTopOffset,
      { width: cellWidth - 6, height: SETTLEMENT_SIGNATURE_BOARD_LAYOUT.dateHeight, align: "center" }
    );
  });
  doc.strokeColor("#000000").fillColor("#111827").lineWidth(1);
}

function drawSignatureFallback(
  doc: PDFKit.PDFDocument,
  name: string,
  x: number,
  y: number,
  width: number
) {
  doc.font("cn").fontSize(7).fillColor("#334155").text(name, x + 4, y + 32, {
    width: width - 8,
    height: 12,
    align: "center"
  });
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

function drawFixedRow(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  values: string[],
  widths: number[],
  rowHeight: number,
  highlightedColumns: number[] = [],
  fontSize = 7.5,
  rightAlignedColumns: number[] = []
) {
  let currentX = x;
  values.forEach((value, index) => {
    const width = widths[index] ?? 0;
    if (highlightedColumns.includes(index)) {
      doc.save().rect(currentX, y, width, rowHeight).fill("#edf2f7").restore();
    }
    doc.rect(currentX, y, width, rowHeight).strokeColor("#94a3b8").lineWidth(0.5).stroke();
    doc.font("cn").fillColor("#111827").fontSize(fontSize).text(value, currentX + 3, y + 5, {
      width: width - 6,
      height: rowHeight - 8,
      align: rightAlignedColumns.includes(index) ? "right" : "center",
      ellipsis: true
    });
    currentX += width;
  });
  doc.strokeColor("#000000").lineWidth(1);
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
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function formatDateTime(value: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ` +
    `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
  );
}
