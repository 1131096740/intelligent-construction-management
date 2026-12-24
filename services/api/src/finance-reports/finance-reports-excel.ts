import { chinaDateOnly } from "@jiangkong/shared-domain";
import * as ExcelJS from "exceljs";
import {
  computeExcelDisplayWidth,
  escapeFundLedgerCellText,
  FUND_ACCOUNT_LEDGER_MONEY_FORMAT
} from "../fund-account/fund-account-ledger-excel";
import type {
  CompaniesMatrixReportResponse,
  CompanyOverheadReportResponse,
  CounterpartiesReportResponse,
  ProjectsOverviewReportResponse
} from "./finance-reports.service";

export const COUNTERPARTIES_SHEET_NAME = "供应商往来对账总账";
export const PROJECTS_OVERVIEW_SHEET_NAME = "多项目经营盈亏与现金流";
export const COMPANIES_SUBLEDGER_SHEET_NAME = "主体分账汇总";
export const COMPANIES_MATRIX_SHEET_NAME = "法人往来矩阵";
export const COMPANY_OVERHEAD_MONTHLY_SHEET_NAME = "公司费用损益月度汇总";
export const COMPANY_OVERHEAD_ITEMS_SHEET_NAME = "公司费用损益明细";

const THIN_CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFDCDCDC" } },
  left: { style: "thin", color: { argb: "FFDCDCDC" } },
  bottom: { style: "thin", color: { argb: "FFDCDCDC" } },
  right: { style: "thin", color: { argb: "FFDCDCDC" } }
};

interface TableColumnSpec {
  key: string;
  header: string;
  kind: "text" | "money" | "integer";
  align: "left" | "center" | "right";
  minW: number;
  maxW: number;
}

function parseDecimalValue(value: unknown): { units: bigint; scale: number } | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim().replace(/[¥￥,\s]/gu, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/iu.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return null;
  const [integer, fraction = ""] = text.split(".");
  return { units: BigInt(`${integer}${fraction}`), scale: fraction.length };
}

function formatScaledUnits(units: bigint, scale: number): string {
  const negative = units < 0n;
  const absDigits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const whole = scale === 0 ? absDigits : absDigits.slice(0, -scale);
  const fracRaw = scale === 0 ? "" : absDigits.slice(-scale);
  const fracTrimmed = fracRaw.replace(/0+$/u, "");
  const frac = fracTrimmed.length >= 2 ? fracTrimmed : fracRaw.padEnd(2, "0").slice(0, 2);
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

function sumDecimalStrings(values: ReadonlyArray<string | null | undefined>): string {
  const parsed: Array<{ units: bigint; scale: number }> = [];
  let maxScale = 2;
  for (const raw of values) {
    const value = parseDecimalValue(raw);
    if (!value) continue;
    parsed.push(value);
    if (value.scale > maxScale) maxScale = value.scale;
  }
  let total = 0n;
  for (const item of parsed) {
    total += item.units * 10n ** BigInt(maxScale - item.scale);
  }
  return formatScaledUnits(total, maxScale);
}

function subtractDecimalStrings(
  left: string | null | undefined,
  right: string | null | undefined
): string {
  const parsedRight = parseDecimalValue(right);
  if (!parsedRight) return sumDecimalStrings([left]);
  const negatedRight = formatScaledUnits(-parsedRight.units, parsedRight.scale);
  return sumDecimalStrings([left, negatedRight]);
}

function resolveCounterpartyRowPayableAndRetention(row: {
  settledYuan: string;
  payableYuan?: string | null;
  retentionWithheldYuan?: string | null;
}): { payableYuan: string; retentionWithheldYuan: string } {
  if (row.payableYuan !== undefined && row.payableYuan !== null) {
    const retentionWithheldYuan =
      row.retentionWithheldYuan !== undefined && row.retentionWithheldYuan !== null
        ? row.retentionWithheldYuan
        : subtractDecimalStrings(row.settledYuan, row.payableYuan);
    return { payableYuan: row.payableYuan, retentionWithheldYuan };
  }
  if (row.retentionWithheldYuan !== undefined && row.retentionWithheldYuan !== null) {
    return {
      payableYuan: subtractDecimalStrings(row.settledYuan, row.retentionWithheldYuan),
      retentionWithheldYuan: row.retentionWithheldYuan
    };
  }
  return {
    payableYuan: row.settledYuan,
    retentionWithheldYuan: "0.00"
  };
}

function writeMoneyCell(
  cell: ExcelJS.Cell,
  raw: unknown,
  numFmt = FUND_ACCOUNT_LEDGER_MONEY_FORMAT
): string {
  const parsed = parseDecimalValue(raw);
  if (parsed === null) {
    cell.value = null;
    cell.numFmt = numFmt;
    return "";
  }
  const { units, scale } = parsed;
  const unsignedDigits = (units < 0n ? -units : units).toString();
  const digits = unsignedDigits.padStart(scale + 1, "0");
  const magnitude = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  const normalizedText = units < 0n ? `-${magnitude}` : magnitude;
  const significantDigits = unsignedDigits.replace(/0+$/u, "").length;
  const numeric = Number(normalizedText);

  if (significantDigits <= 15 && Number.isFinite(numeric) && (numeric !== 0 || units === 0n)) {
    cell.numFmt = numFmt;
    cell.value = numeric;
    const abs = Math.abs(numeric);
    const formatted = abs.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return numeric < 0 ? `-${formatted}` : formatted;
  }
  cell.numFmt = "@";
  cell.value = normalizedText;
  return normalizedText;
}

function styleHeaderRow(sheet: ExcelJS.Worksheet, columnCount: number) {
  const header = sheet.getRow(1);
  header.height = 24;
  header.font = { bold: true, color: { argb: "FF1F2329" } };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF2F3F5" }
  };
  header.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  for (let col = 1; col <= columnCount; col += 1) {
    header.getCell(col).border = THIN_CELL_BORDER;
  }
}

function applyLandscapePrintSetup(sheet: ExcelJS.Worksheet) {
  sheet.pageSetup = {
    paperSize: 9,
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    printTitlesRow: "1:1",
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.6,
      bottom: 0.6,
      header: 0.2,
      footer: 0.2
    }
  };
}

function createWorkbook(now: Date): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "建工智管";
  workbook.lastModifiedBy = "建工智管";
  workbook.company = "建工智管";
  workbook.created = now;
  return workbook;
}

function initTableSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  columns: readonly TableColumnSpec[],
  withAutoFilter = true
) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = columns.map((col) => ({
    header: escapeFundLedgerCellText(col.header),
    key: col.key,
    width: col.minW
  }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  if (withAutoFilter) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length }
    };
  }
  applyLandscapePrintSetup(sheet);
  styleHeaderRow(sheet, columns.length);
  const widths = columns.map((col) => computeExcelDisplayWidth(col.header));
  return { sheet, widths };
}

function appendTableRow(
  sheet: ExcelJS.Worksheet,
  columns: readonly TableColumnSpec[],
  widths: number[],
  values: Record<string, string | number | null | undefined>,
  options?: { bold?: boolean; fillArgb?: string; height?: number }
) {
  const row = sheet.addRow(columns.map(() => null));
  row.height = options?.height ?? 22;
  if (options?.bold) {
    row.font = { bold: true, color: { argb: "FF1F2329" } };
  }
  if (options?.fillArgb) {
    row.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: options.fillArgb }
    };
  }
  columns.forEach((col, idx) => {
    const cell = row.getCell(idx + 1);
    cell.border = THIN_CELL_BORDER;
    cell.alignment = { vertical: "middle", horizontal: col.align, wrapText: true };
    const raw = values[col.key];
    if (col.kind === "money") {
      const display = writeMoneyCell(cell, raw, FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
      if (options?.bold) {
        cell.font = { bold: true, color: { argb: "FF1F2329" } };
      }
      const w = computeExcelDisplayWidth(display);
      if (w > widths[idx]) widths[idx] = w;
      return;
    }
    if (col.kind === "integer") {
      if (raw === null || raw === undefined || raw === "") {
        cell.value = null;
      } else {
        cell.value = typeof raw === "number" ? raw : Number(raw);
        cell.numFmt = "#,##0";
        const w = computeExcelDisplayWidth(String(cell.value));
        if (w > widths[idx]) widths[idx] = w;
      }
      if (options?.bold) {
        cell.font = { bold: true, color: { argb: "FF1F2329" } };
      }
      return;
    }
    const text = raw === null || raw === undefined ? "" : String(raw);
    const escaped = escapeFundLedgerCellText(text);
    cell.value = escaped === "" ? null : escaped;
    if (options?.bold) {
      cell.font = { bold: true, color: { argb: "FF1F2329" } };
    }
    const w = computeExcelDisplayWidth(escaped);
    if (w > widths[idx]) widths[idx] = w;
  });
}

function finalizeColumnWidths(
  sheet: ExcelJS.Worksheet,
  columns: readonly TableColumnSpec[],
  widths: number[]
) {
  columns.forEach((col, idx) => {
    sheet.getColumn(idx + 1).width = Math.min(col.maxW, Math.max(col.minW, widths[idx] + 4));
  });
}

export interface BuiltFinanceReportWorkbook {
  buffer: Buffer;
  fileName: string;
  exportedRows: number;
}

// ============================================================================
// 1. 《供应商 / 往来单位全局对账总账》Excel
// ============================================================================

export async function buildCounterpartiesWorkbookBuffer(
  report: CounterpartiesReportResponse,
  now = new Date()
): Promise<BuiltFinanceReportWorkbook> {
  const workbook = createWorkbook(now);
  const columns: readonly TableColumnSpec[] = [
    { key: "counterpartyName", header: "往来单位名称", kind: "text", align: "left", minW: 24, maxW: 44 },
    { key: "projectCount", header: "涉及项目数", kind: "integer", align: "right", minW: 12, maxW: 16 },
    { key: "contractCount", header: "合同数", kind: "integer", align: "right", minW: 10, maxW: 14 },
    { key: "contractAmountYuan", header: "有效合同额（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "settledYuan", header: "累计已结算（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "retentionWithheldYuan", header: "质保金扣留（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "payableYuan", header: "应付款总额（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "paidCashYuan", header: "银行/现金实付（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "paidLoanOffsetYuan", header: "抵扣对外出借（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "paidTotalYuan", header: "累计已付合计（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "unpaidPayableYuan", header: "应付未付（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "tempAdvanceOpenYuan", header: "待补合同暂付款（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "procurementUnpaidYuan", header: "采购应付未付（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "legacyDebtOffsetYuan", header: "抵扣老项目旧欠（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "spotSupplierBalanceYuan", header: "供应商多付预存余额（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "outboundLoanReceivableYuan", header: "对外出借待收（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "inboundAdvancePayableYuan", header: "外部垫资待还（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "invoicedYuan", header: "累计已收票（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "uninvoicedYuan", header: "欠票金额（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "hasBilateralActivity", header: "双向往来", kind: "text", align: "center", minW: 12, maxW: 16 }
  ];

  const { sheet, widths } = initTableSheet(workbook, COUNTERPARTIES_SHEET_NAME, columns);

  const resolvedRows = report.rows.map((row) => ({
    row,
    ...resolveCounterpartyRowPayableAndRetention(row)
  }));

  for (const { row, retentionWithheldYuan, payableYuan } of resolvedRows) {
    appendTableRow(sheet, columns, widths, {
      counterpartyName: row.counterpartyName,
      projectCount: row.projectCount,
      contractCount: row.contractCount,
      contractAmountYuan: row.contractAmountYuan,
      settledYuan: row.settledYuan,
      retentionWithheldYuan,
      payableYuan,
      paidCashYuan: row.paidCashYuan,
      paidLoanOffsetYuan: row.paidLoanOffsetYuan,
      paidTotalYuan: row.paidTotalYuan,
      unpaidPayableYuan: row.unpaidPayableYuan,
      tempAdvanceOpenYuan: row.tempAdvanceOpenYuan ?? "0.00",
      procurementUnpaidYuan: row.procurementUnpaidYuan ?? "0.00",
      legacyDebtOffsetYuan: row.legacyDebtOffsetYuan,
      spotSupplierBalanceYuan: row.spotSupplierBalanceYuan,
      outboundLoanReceivableYuan: row.outboundLoanReceivableYuan,
      inboundAdvancePayableYuan: row.inboundAdvancePayableYuan,
      invoicedYuan: row.invoicedYuan,
      uninvoicedYuan: row.uninvoicedYuan,
      hasBilateralActivity: row.hasBilateralActivity ? "是" : "否"
    });
  }

  const totalPayableYuan =
    report.summary.totalPayableYuan !== undefined && report.summary.totalPayableYuan !== null
      ? report.summary.totalPayableYuan
      : report.summary.totalRetentionWithheldYuan !== undefined &&
          report.summary.totalRetentionWithheldYuan !== null
        ? subtractDecimalStrings(
            report.summary.totalSettledYuan,
            report.summary.totalRetentionWithheldYuan
          )
        : sumDecimalStrings(resolvedRows.map((item) => item.payableYuan));
  const totalRetentionWithheldYuan =
    report.summary.totalRetentionWithheldYuan !== undefined &&
    report.summary.totalRetentionWithheldYuan !== null
      ? report.summary.totalRetentionWithheldYuan
      : subtractDecimalStrings(report.summary.totalSettledYuan, totalPayableYuan);
  const totalProjectCount =
    report.summary.totalProjectCount ??
    report.rows.reduce((sum, item) => sum + item.projectCount, 0);
  const totalPaidCashYuan =
    report.summary.totalPaidCashYuan ??
    sumDecimalStrings(report.rows.map((item) => item.paidCashYuan));
  const totalPaidLoanOffsetYuan =
    report.summary.totalPaidLoanOffsetYuan ??
    sumDecimalStrings(report.rows.map((item) => item.paidLoanOffsetYuan));
  const totalTempAdvanceOpenYuan =
    report.summary.totalTempAdvanceOpenYuan ??
    sumDecimalStrings(report.rows.map((item) => item.tempAdvanceOpenYuan ?? "0.00"));
  const totalProcurementUnpaidYuan =
    report.summary.totalProcurementUnpaidYuan ??
    sumDecimalStrings(report.rows.map((item) => item.procurementUnpaidYuan ?? "0.00"));
  const totalInvoicedYuan =
    report.summary.totalInvoicedYuan ??
    sumDecimalStrings(report.rows.map((item) => item.invoicedYuan));

  appendTableRow(
    sheet,
    columns,
    widths,
    {
      counterpartyName: `合计（共 ${report.summary.counterpartyCount} 家单位）`,
      projectCount: totalProjectCount,
      contractCount: report.rows.reduce((sum, item) => sum + item.contractCount, 0),
      contractAmountYuan: report.summary.totalContractAmountYuan,
      settledYuan: report.summary.totalSettledYuan,
      retentionWithheldYuan: totalRetentionWithheldYuan,
      payableYuan: totalPayableYuan,
      paidCashYuan: totalPaidCashYuan,
      paidLoanOffsetYuan: totalPaidLoanOffsetYuan,
      paidTotalYuan: report.summary.totalPaidYuan,
      unpaidPayableYuan: report.summary.totalUnpaidPayableYuan,
      tempAdvanceOpenYuan: totalTempAdvanceOpenYuan,
      procurementUnpaidYuan: totalProcurementUnpaidYuan,
      legacyDebtOffsetYuan: report.summary.totalLegacyDebtOffsetYuan,
      spotSupplierBalanceYuan: report.summary.totalSpotBalanceYuan,
      outboundLoanReceivableYuan: report.summary.totalOutboundLoanReceivableYuan,
      inboundAdvancePayableYuan: report.summary.totalInboundAdvancePayableYuan,
      invoicedYuan: totalInvoicedYuan,
      uninvoicedYuan: report.summary.totalUninvoicedYuan,
      hasBilateralActivity: "—"
    },
    { bold: true, fillArgb: "FFFFF7E6", height: 24 }
  );

  finalizeColumnWidths(sheet, columns, widths);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    fileName: `供应商往来全局对账总账-${chinaDateOnly(now)}.xlsx`,
    exportedRows: report.rows.length
  };
}

// ============================================================================
// 2. 《多项目一屏经营盈亏与现金流对比总表》Excel
// ============================================================================

export async function buildProjectsOverviewWorkbookBuffer(
  report: ProjectsOverviewReportResponse,
  now = new Date()
): Promise<BuiltFinanceReportWorkbook> {
  const workbook = createWorkbook(now);
  const columns: readonly TableColumnSpec[] = [
    { key: "projectCode", header: "项目编号", kind: "text", align: "left", minW: 14, maxW: 24 },
    { key: "projectName", header: "项目名称", kind: "text", align: "left", minW: 22, maxW: 42 },
    { key: "executionModeLabel", header: "承接模式", kind: "text", align: "center", minW: 18, maxW: 24 },
    { key: "ownerContractAmountYuan", header: "业主合同额（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "ownerSettledIncomeYuan", header: "业主已确认结算收入（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "nonOperatingIncomeYuan", header: "项目营业外收入（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "confirmedCostYuan", header: "已确认成本（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "legacyDebtOffsetYuan", header: "抵扣老项目旧欠（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "operatingProfitYuan", header: "经营盈亏（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "grossMarginPercent", header: "毛利率", kind: "text", align: "right", minW: 12, maxW: 16 },
    { key: "ownerReceivedYuan", header: "业主累计回款（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "affiliateRetainedYuan", header: "施工企业滞留资金（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "externalPaidYuan", header: "项目对外实付（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "unpaidPayableYuan", header: "应付未付（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "totalLockedFundsYuan", header: "锁定/受限资金（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "internalBankOpeningAttributedYuan", header: "内部银行期初归属（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "internalBankInflowYuan", header: "内部银行实收进池（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "internalBankOutflowYuan", header: "内部银行从池实付（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "internalBankNetPositionYuan", header: "内部银行净头寸（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "dataIncomplete", header: "数据完整性", kind: "text", align: "center", minW: 14, maxW: 18 }
  ];

  const { sheet, widths } = initTableSheet(workbook, PROJECTS_OVERVIEW_SHEET_NAME, columns);

  for (const row of report.rows) {
    appendTableRow(sheet, columns, widths, {
      projectCode: row.projectCode,
      projectName: row.projectName,
      executionModeLabel: row.executionModeLabel,
      ownerContractAmountYuan: row.ownerContractAmountYuan,
      ownerSettledIncomeYuan: row.ownerSettledIncomeYuan,
      nonOperatingIncomeYuan: row.nonOperatingIncomeYuan,
      confirmedCostYuan: row.confirmedCostYuan,
      legacyDebtOffsetYuan: row.legacyDebtOffsetYuan,
      operatingProfitYuan: row.operatingProfitYuan,
      grossMarginPercent: row.grossMarginPercent ?? "—",
      ownerReceivedYuan: row.ownerReceivedYuan,
      affiliateRetainedYuan: row.affiliateRetainedYuan,
      externalPaidYuan: row.externalPaidYuan,
      unpaidPayableYuan: row.unpaidPayableYuan,
      totalLockedFundsYuan: row.totalLockedFundsYuan ?? "0.00",
      internalBankOpeningAttributedYuan: row.internalBankOpeningAttributedYuan ?? "0.00",
      internalBankInflowYuan: row.internalBankInflowYuan,
      internalBankOutflowYuan: row.internalBankOutflowYuan,
      internalBankNetPositionYuan: row.internalBankNetPositionYuan,
      dataIncomplete: row.dataIncomplete ? "存在未明口径" : "完整"
    });
  }

  const knownContractRows = report.rows.filter((r) => r.ownerContractAmountYuan !== null);
  const totalOwnerContractAmountYuan =
    report.summary.totalOwnerContractAmountYuan !== undefined
      ? report.summary.totalOwnerContractAmountYuan
      : knownContractRows.length > 0
        ? sumDecimalStrings(knownContractRows.map((r) => r.ownerContractAmountYuan))
        : null;
  const totalLegacyDebtOffsetYuan =
    report.summary.totalLegacyDebtOffsetYuan ??
    sumDecimalStrings(report.rows.map((r) => r.legacyDebtOffsetYuan));
  const totalLockedFundsYuan =
    report.summary.totalLockedFundsYuan ??
    sumDecimalStrings(report.rows.map((r) => r.totalLockedFundsYuan ?? "0.00"));
  const totalInternalBankOpeningAttributedYuan =
    report.summary.totalInternalBankOpeningAttributedYuan ??
    sumDecimalStrings(report.rows.map((r) => r.internalBankOpeningAttributedYuan ?? "0.00"));
  const totalInternalBankInflowYuan =
    report.summary.totalInternalBankInflowYuan ??
    sumDecimalStrings(report.rows.map((r) => r.internalBankInflowYuan));
  const totalInternalBankOutflowYuan =
    report.summary.totalInternalBankOutflowYuan ??
    sumDecimalStrings(report.rows.map((r) => r.internalBankOutflowYuan));

  appendTableRow(
    sheet,
    columns,
    widths,
    {
      projectCode: "合计",
      projectName: `共 ${report.summary.projectCount} 个项目`,
      executionModeLabel: "—",
      ownerContractAmountYuan: totalOwnerContractAmountYuan,
      ownerSettledIncomeYuan: report.summary.totalOwnerIncomeYuan,
      nonOperatingIncomeYuan: report.summary.totalNonOperatingIncomeYuan,
      confirmedCostYuan: report.summary.totalConfirmedCostYuan,
      legacyDebtOffsetYuan: totalLegacyDebtOffsetYuan,
      operatingProfitYuan: report.summary.totalOperatingProfitYuan,
      grossMarginPercent: "—",
      ownerReceivedYuan: report.summary.totalOwnerReceivedYuan,
      affiliateRetainedYuan: report.summary.totalAffiliateRetainedYuan,
      externalPaidYuan: report.summary.totalExternalPaidYuan,
      unpaidPayableYuan: report.summary.totalUnpaidPayableYuan,
      totalLockedFundsYuan,
      internalBankOpeningAttributedYuan: totalInternalBankOpeningAttributedYuan,
      internalBankInflowYuan: totalInternalBankInflowYuan,
      internalBankOutflowYuan: totalInternalBankOutflowYuan,
      internalBankNetPositionYuan: report.summary.totalInternalBankNetPositionYuan,
      dataIncomplete:
        (report.summary.incompleteProjectCount ?? 0) > 0
          ? `含 ${report.summary.incompleteProjectCount} 项未明口径`
          : "完整"
    },
    { bold: true, fillArgb: "FFFFF7E6", height: 24 }
  );

  finalizeColumnWidths(sheet, columns, widths);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    fileName: `多项目经营盈亏与现金流对比总表-${chinaDateOnly(now)}.xlsx`,
    exportedRows: report.rows.length
  };
}

// ============================================================================
// 3. 《三家公司主体分账与法人间 N×N 往来矩阵表》Excel（双工作表）
// ============================================================================

export async function buildCompaniesMatrixWorkbookBuffer(
  report: CompaniesMatrixReportResponse,
  now = new Date()
): Promise<BuiltFinanceReportWorkbook> {
  const workbook = createWorkbook(now);

  // Sheet 1: 主体分账汇总
  const companyColumns: readonly TableColumnSpec[] = [
    { key: "companyName", header: "公司主体名称", kind: "text", align: "left", minW: 26, maxW: 44 },
    { key: "registeredBalanceYuan", header: "对公户核对可用余额（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "asOfDate", header: "最近核对日期", kind: "text", align: "center", minW: 14, maxW: 18 },
    { key: "confirmedRevenueYuan", header: "已确认经营收入（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "nonOperatingIncomeYuan", header: "营业外收入（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "confirmedCostYuan", header: "已确认经营成本（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "operatingProfitYuan", header: "经营盈亏（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "unpaidPayableYuan", header: "应付未付（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "invoicedYuan", header: "已收项目进项发票（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "uninvoicedYuan", header: "成本缺票金额（元）", kind: "money", align: "right", minW: 18, maxW: 24 },
    { key: "netInterCompanyReceivableYuan", header: "法人间净应收（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "dataIncomplete", header: "数据完整性", kind: "text", align: "center", minW: 14, maxW: 18 }
  ];

  const { sheet: subledgerSheet, widths: subledgerWidths } = initTableSheet(
    workbook,
    COMPANIES_SUBLEDGER_SHEET_NAME,
    companyColumns
  );

  for (const company of report.companies) {
    appendTableRow(subledgerSheet, companyColumns, subledgerWidths, {
      companyName: company.companyName,
      registeredBalanceYuan: company.registeredBalanceYuan,
      asOfDate: company.asOfDate ?? "—",
      confirmedRevenueYuan: company.confirmedRevenueYuan,
      nonOperatingIncomeYuan: company.nonOperatingIncomeYuan ?? "0.00",
      confirmedCostYuan: company.confirmedCostYuan,
      operatingProfitYuan: company.operatingProfitYuan,
      unpaidPayableYuan: company.unpaidPayableYuan,
      invoicedYuan: company.invoicedYuan,
      uninvoicedYuan: company.uninvoicedYuan,
      netInterCompanyReceivableYuan: company.netInterCompanyReceivableYuan,
      dataIncomplete: company.dataIncomplete ? "存在未明口径" : "完整"
    });
  }
  finalizeColumnWidths(subledgerSheet, companyColumns, subledgerWidths);

  // Sheet 2: 法人往来矩阵（有向明细 + 两两轧差净欠）
  const matrixColumns: readonly TableColumnSpec[] = [
    { key: "section", header: "口径分类", kind: "text", align: "center", minW: 16, maxW: 22 },
    { key: "debtorCompanyName", header: "欠款公司（债务方）", kind: "text", align: "left", minW: 24, maxW: 40 },
    { key: "creditorCompanyName", header: "应收公司（债权方）", kind: "text", align: "left", minW: 24, maxW: 40 },
    { key: "transferLoanYuan", header: "公司互转未还本金（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "proxyPaymentYuan", header: "跨公司代付净额（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "outboundLoanOffsetYuan", header: "跨公司抵扣出借净额（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "companyAdvanceYuan", header: "公司间垫资未还（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "totalDebtYuan", header: "合计欠款 / 轧差净额（元）", kind: "money", align: "right", minW: 22, maxW: 26 }
  ];

  const { sheet: matrixSheet, widths: matrixWidths } = initTableSheet(
    workbook,
    COMPANIES_MATRIX_SHEET_NAME,
    matrixColumns,
    false
  );

  for (const edge of report.matrix) {
    appendTableRow(matrixSheet, matrixColumns, matrixWidths, {
      section: "法人有向欠款",
      debtorCompanyName: edge.debtorCompanyName,
      creditorCompanyName: edge.creditorCompanyName,
      transferLoanYuan: edge.transferLoanYuan,
      proxyPaymentYuan: edge.proxyPaymentYuan,
      outboundLoanOffsetYuan: edge.outboundLoanOffsetYuan,
      companyAdvanceYuan: edge.companyAdvanceYuan ?? "0.00",
      totalDebtYuan: edge.totalDebtYuan
    });
  }

  for (const pair of report.netPairs) {
    appendTableRow(
      matrixSheet,
      matrixColumns,
      matrixWidths,
      {
        section: "两两轧差净欠",
        debtorCompanyName: pair.netDebtorCompanyName ?? `${pair.companyAName} ↔ ${pair.companyBName}（已持平）`,
        creditorCompanyName: pair.netCreditorCompanyName ?? "—",
        transferLoanYuan: null,
        proxyPaymentYuan: null,
        outboundLoanOffsetYuan: null,
        companyAdvanceYuan: null,
        totalDebtYuan: pair.netAmountYuan
      },
      { bold: true, fillArgb: "FFE8F3FF" }
    );
  }

  finalizeColumnWidths(matrixSheet, matrixColumns, matrixWidths);

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    fileName: `公司主体分账与法人往来矩阵表-${chinaDateOnly(now)}.xlsx`,
    exportedRows: report.companies.length + report.matrix.length
  };
}

// ============================================================================
// 4. 《公司日常管理费用与财务费用损益总表》Excel
// ============================================================================

export async function buildCompanyOverheadWorkbookBuffer(
  report: CompanyOverheadReportResponse,
  now = new Date()
): Promise<BuiltFinanceReportWorkbook> {
  const workbook = createWorkbook(now);

  // Sheet 1: 月度汇总
  const monthlyColumns: readonly TableColumnSpec[] = [
    { key: "month", header: "月份", kind: "text", align: "center", minW: 14, maxW: 18 },
    { key: "reimbursementExpenseYuan", header: "日常报销及历史/补录费用（元）", kind: "money", align: "right", minW: 24, maxW: 28 },
    { key: "generalProcurementYuan", header: "无项目综合采购（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "bankFeeYuan", header: "公司银行手续费（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "cashReturnFeeYuan", header: "混池回流手续费（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "badDebtLossYuan", header: "无项目坏账核销损失（元）", kind: "money", align: "right", minW: 22, maxW: 26 },
    { key: "totalOverheadExpenseYuan", header: "费用支出合计（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "nonOperatingIncomeYuan", header: "公司营业外收入（元）", kind: "money", align: "right", minW: 20, maxW: 24 },
    { key: "netCompanyOverheadYuan", header: "公司净费用支出（元）", kind: "money", align: "right", minW: 20, maxW: 24 }
  ];

  const { sheet: monthlySheet, widths: monthlyWidths } = initTableSheet(
    workbook,
    COMPANY_OVERHEAD_MONTHLY_SHEET_NAME,
    monthlyColumns
  );

  for (const row of report.monthlyRows) {
    appendTableRow(monthlySheet, monthlyColumns, monthlyWidths, {
      month: row.month,
      reimbursementExpenseYuan: row.reimbursementExpenseYuan,
      generalProcurementYuan: row.generalProcurementYuan,
      bankFeeYuan: row.bankFeeYuan,
      cashReturnFeeYuan: row.cashReturnFeeYuan,
      badDebtLossYuan: row.badDebtLossYuan,
      totalOverheadExpenseYuan: row.totalOverheadExpenseYuan,
      nonOperatingIncomeYuan: row.nonOperatingIncomeYuan,
      netCompanyOverheadYuan: row.netCompanyOverheadYuan
    });
  }

  const periodLabel = report.month
    ? `${report.year}-${String(report.month).padStart(2, "0")} 合计`
    : `${report.year} 全年合计`;

  appendTableRow(
    monthlySheet,
    monthlyColumns,
    monthlyWidths,
    {
      month: periodLabel,
      reimbursementExpenseYuan: report.summary.reimbursementExpenseYuan,
      generalProcurementYuan: report.summary.generalProcurementYuan,
      bankFeeYuan: report.summary.bankFeeYuan,
      cashReturnFeeYuan: report.summary.cashReturnFeeYuan,
      badDebtLossYuan: report.summary.badDebtLossYuan,
      totalOverheadExpenseYuan: report.summary.totalOverheadExpenseYuan,
      nonOperatingIncomeYuan: report.summary.nonOperatingIncomeYuan,
      netCompanyOverheadYuan: report.summary.netCompanyOverheadYuan
    },
    { bold: true, fillArgb: "FFFFF7E6", height: 24 }
  );
  finalizeColumnWidths(monthlySheet, monthlyColumns, monthlyWidths);

  // Sheet 2: 费用损益明细
  const itemColumns: readonly TableColumnSpec[] = [
    { key: "occurredOn", header: "发生日期", kind: "text", align: "center", minW: 14, maxW: 18 },
    { key: "categoryLabel", header: "费用 / 收入类别", kind: "text", align: "center", minW: 18, maxW: 24 },
    { key: "directionLabel", header: "收支方向", kind: "text", align: "center", minW: 12, maxW: 16 },
    { key: "companyOrAccountName", header: "公司 / 账户", kind: "text", align: "left", minW: 22, maxW: 36 },
    { key: "summary", header: "业务摘要", kind: "text", align: "left", minW: 28, maxW: 54 },
    { key: "amountYuan", header: "金额（元）", kind: "money", align: "right", minW: 18, maxW: 24 }
  ];

  const { sheet: itemsSheet, widths: itemsWidths } = initTableSheet(
    workbook,
    COMPANY_OVERHEAD_ITEMS_SHEET_NAME,
    itemColumns
  );

  for (const item of report.recentItems) {
    appendTableRow(itemsSheet, itemColumns, itemsWidths, {
      occurredOn: item.occurredOn,
      categoryLabel: item.categoryLabel,
      directionLabel: item.direction === "income" ? "收入" : "支出",
      companyOrAccountName: item.companyOrAccountName,
      summary: item.summary,
      amountYuan: item.amountYuan
    });
  }
  finalizeColumnWidths(itemsSheet, itemColumns, itemsWidths);

  const periodSuffix = report.month
    ? `${report.year}-${String(report.month).padStart(2, "0")}`
    : `${report.year}年`;
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    fileName: `公司日常管理费用与财务费用损益总表-${periodSuffix}.xlsx`,
    exportedRows: report.recentItems.length
  };
}
