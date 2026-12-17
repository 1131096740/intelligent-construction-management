import { chinaDateOnly } from "@jiangkong/shared-domain";
import * as ExcelJS from "exceljs";
import {
  computeExcelDisplayWidth,
  escapeFundLedgerCellText,
  FUND_ACCOUNT_LEDGER_MONEY_FORMAT
} from "./fund-account-ledger-excel";
import type { InternalBankLedgerResponse } from "./internal-bank-ledger.service";

export const INTERNAL_BANK_RECONCILIATION_SHEET_NAME = "账实勾稽总表";
export const INTERNAL_BANK_PROJECTS_SHEET_NAME = "项目内部银行净头寸";

const THIN_CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFDCDCDC" } },
  left: { style: "thin", color: { argb: "FFDCDCDC" } },
  bottom: { style: "thin", color: { argb: "FFDCDCDC" } },
  right: { style: "thin", color: { argb: "FFDCDCDC" } }
};

function parseDecimalValue(value: unknown): { units: bigint; scale: number } | null {
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim().replace(/[¥￥,\s]/gu, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/iu.test(text)) return null;
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return null;
  const [integer, fraction = ""] = text.split(".");
  return { units: BigInt(`${integer}${fraction}`), scale: fraction.length };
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
  header.alignment = { vertical: "middle", horizontal: "center" };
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

export function formatInternalBankExportFileName(
  asOfDate: string | null | undefined,
  now = new Date()
): string {
  const datePart = asOfDate && /^\d{4}-\d{2}-\d{2}$/u.test(asOfDate)
    ? `截至${asOfDate}`
    : chinaDateOnly(now);
  return `集团资金池与项目内部银行总表-${datePart}.xlsx`;
}

export interface BuildInternalBankLedgerWorkbookInput {
  ledger: InternalBankLedgerResponse;
  now?: Date;
}

export interface BuiltInternalBankLedgerWorkbook {
  buffer: Buffer;
  exportedRows: number;
}

/**
 * 构建《集团资金池与项目内部银行总表》标准 Excel（`.xlsx`）工作簿：
 * - Sheet 1「账实勾稽总表」：物理资金实盘明细 + 内部资金池构成勾稽表 + 顶部门牌强校验；
 * - Sheet 2「项目内部银行净头寸」：各项目期初归属、期间收支、期间净头寸、综合净头寸及合计；
 * - 全表冻结首行表头、金额列采用 `#,##0.00` 真实数值格式、文本列严格执行 OWASP 公式注入转义。
 */
export async function buildInternalBankLedgerWorkbookBuffer(
  input: BuildInternalBankLedgerWorkbookInput
): Promise<BuiltInternalBankLedgerWorkbook> {
  const { ledger } = input;
  const now = input.now ?? new Date();

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "建工智管";
  workbook.lastModifiedBy = "建工智管";
  workbook.company = "建工智管";
  workbook.created = now;

  // =========================================================================
  // Sheet 1: 账实勾稽总表（物理余额实盘 vs 内部头寸总和）
  // =========================================================================
  const reconSheet = workbook.addWorksheet(INTERNAL_BANK_RECONCILIATION_SHEET_NAME);
  const reconHeaders = [
    "模块分类",
    "项目 / 账户名称",
    "口径与状态",
    "核对日期 / 笔数",
    "金额（元）",
    "备注说明"
  ];
  reconSheet.columns = reconHeaders.map((header, idx) => ({
    header: escapeFundLedgerCellText(header),
    key: `col_${idx}`,
    width: idx === 4 ? 20 : idx === 5 ? 42 : 24
  }));
  reconSheet.views = [{ state: "frozen", ySplit: 1 }];
  applyLandscapePrintSetup(reconSheet);
  styleHeaderRow(reconSheet, reconHeaders.length);

  const reconWidths = reconHeaders.map((h) => computeExcelDisplayWidth(h));

  const appendReconRow = (
    values: [string, string, string, string, string | null, string],
    options?: { bold?: boolean; fillArgb?: string; amountBold?: boolean }
  ) => {
    const row = reconSheet.addRow([null, null, null, null, null, null]);
    row.height = 22;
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

    values.forEach((raw, idx) => {
      const cell = row.getCell(idx + 1);
      cell.border = THIN_CELL_BORDER;
      if (idx === 4) {
        const display = writeMoneyCell(cell, raw, FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
        cell.alignment = { vertical: "middle", horizontal: "right" };
        if (options?.bold || options?.amountBold) {
          cell.font = { bold: true, color: { argb: "FF1F2329" } };
        }
        const w = computeExcelDisplayWidth(display);
        if (w > reconWidths[idx]) reconWidths[idx] = w;
        return;
      }
      const text = raw ?? "";
      const escaped = escapeFundLedgerCellText(text);
      cell.value = escaped === "" ? null : escaped;
      cell.alignment = {
        vertical: "middle",
        horizontal: idx === 3 ? "center" : "left",
        wrapText: true
      };
      const w = computeExcelDisplayWidth(escaped);
      if (w > reconWidths[idx]) reconWidths[idx] = w;
    });
  };

  // Section A: Physical Fund Accounts
  for (const account of ledger.physicalAccounts) {
    const kindLabel = account.accountKind === "public_cash" ? "公共现金账户" : "我方公司对公户";
    const statusLabel = !account.hasOpening
      ? "尚未登记期初"
      : account.confirmedBalanceYuan === null
        ? "余额未知（待核对）"
        : account.active
          ? "已确认余额"
          : "已停用（含余款）";
    const heldNote =
      account.heldTransferAmountYuan !== "0.00" && account.heldTransferAmountYuan !== "0.0000"
        ? `在途转款冻结 ¥${account.heldTransferAmountYuan}；保管口径：${account.custodianLabel}`
        : `保管口径：${account.custodianLabel}`;
    appendReconRow([
      "上半区 · 物理资金实盘",
      account.accountName,
      `${kindLabel} · ${statusLabel}`,
      account.asOfDate ?? "—",
      account.confirmedBalanceYuan,
      heldNote
    ]);
  }
  appendReconRow(
    [
      "上半区合计",
      "物理资金实盘总余额",
      ledger.asOfDate ? `截至 ${ledger.asOfDate}` : "最新已确认实盘",
      `${ledger.physicalAccounts.length} 个账户`,
      ledger.physicalTotalBalanceYuan,
      "全部启用中公司对公户 + 公共现金最新已确认可用余额汇总"
    ],
    { bold: true, fillArgb: "FFE8F3FF" }
  );

  // Section B: Internal Pool Decomposition
  const pc = ledger.poolComponents;
  appendReconRow([
    "内部构成 ①",
    "各项目期初基准归属资金合计",
    "期初归属",
    `${ledger.totalProjectCount} 个项目`,
    pc.projectsOpeningAttributedTotalYuan,
    "各账户期初核对余额中标明归属具体项目的资金合计"
  ]);
  appendReconRow([
    "内部构成 ①",
    "各项目期间净头寸合计（实收 − 实付）",
    `实收 ${pc.projectsInflowTotalYuan} / 实付 ${pc.projectsOutflowTotalYuan}`,
    `存池 ${ledger.surplusProjectCount} / 占池 ${ledger.deficitProjectCount}`,
    pc.projectsNetPositionTotalYuan,
    "仅含核对日后实时动余额收支，合同实付仅计实打现金，不含借款抵扣"
  ]);
  appendReconRow(
    [
      "内部构成 ① 小计",
      "各项目综合净头寸合计（期初 + 期间）",
      "项目内部银行总头寸",
      `${ledger.totalProjectCount} 个项目`,
      pc.projectsComprehensiveTotalYuan,
      "等于各项目「期初基准归属 + 期间净头寸」总和"
    ],
    { bold: true, fillArgb: "FFF7F8FA" }
  );
  appendReconRow([
    "内部构成 ②",
    "公司日常收支净额",
    `收入 ${pc.companyDailyInflowYuan} / 支出 ${pc.companyDailyOutflowYuan}`,
    `${pc.companyDailyFlowCount} 笔`,
    pc.companyDailyNetYuan,
    "无项目报销、无项目综合采购、银行手续费、无项目营业外收入等"
  ]);
  appendReconRow([
    "内部构成 ③",
    "外部借入净未还（垫资借入 − 实扣归还）",
    `借入 ${pc.externalBorrowingInflowYuan} / 归还 ${pc.externalBorrowingRepaidYuan}`,
    `${pc.externalBorrowingFlowCount} 笔`,
    pc.externalBorrowingNetYuan,
    "核对日后实时进池垫资借入扣除实付本金归还/补录"
  ]);
  appendReconRow([
    "内部构成 ③",
    "对外出借及员工暂支对池净影响",
    `净未收 ${pc.outboundAndEmployeeLendingUncollectedYuan}`,
    `${pc.outboundAndEmployeeLendingFlowCount} 笔`,
    pc.outboundAndEmployeeLendingPoolEffectYuan,
    `累计放款 ${pc.outboundAndEmployeeLendingDisbursedYuan}，累计收回 ${pc.outboundAndEmployeeLendingRepaidYuan}（负数表示占用资金池）`
  ]);
  appendReconRow([
    "内部构成 ④",
    "公司统筹池 / 期初未分配基准余额",
    "统筹基准 + 统筹收款/回流 + 核对调整",
    "—",
    pc.companyPoolAndUnallocatedTotalYuan,
    `期初未分配 ${pc.openingUnallocatedPoolYuan}；期初公司日常 ${pc.openingCompanyDailyYuan}；统筹收款池 ${pc.companyPoolReceiptsNetYuan}；混池回流 ${pc.companyPoolCashReturnsNetYuan}；核对更正调整 ${pc.balanceCorrectionDeltaYuan}`
  ]);
  appendReconRow(
    [
      "内部构成总计",
      "内部头寸总和（① + ② + ③ + ④）",
      "全集团内部资金池总和",
      "—",
      ledger.reconciliation.sumOfAllInternalPositionsYuan,
      "所有项目头寸 + 公司日常 + 外部借贷 + 统筹池总和"
    ],
    { bold: true, fillArgb: "FFFFF7E6" }
  );

  // Section C: Top Reconciliation Check
  const recon = ledger.reconciliation;
  appendReconRow(
    [
      "账实强校验",
      "总分校验差额（物理实盘 − 内部头寸总和）",
      recon.statusLabel,
      recon.isBalanced ? "0.00 勾稽通过" : "存在差额",
      recon.reconciliationDiffYuan,
      recon.isBalanced
        ? "物理资金实盘总余额与内部头寸总和完全一致，账实严丝合缝。"
        : recon.diffReasons.join(" ")
    ],
    {
      bold: true,
      fillArgb: recon.isBalanced ? "FFE8FFEA" : "FFFFECE8"
    }
  );

  const reconNoteRow = reconSheet.addRow([null, null, null, null, null, null]);
  reconNoteRow.height = 30;
  const reconNoteCell = reconNoteRow.getCell(1);
  reconNoteCell.value = escapeFundLedgerCellText(ledger.caliberNote);
  reconNoteCell.font = { size: 10, color: { argb: "FF4E5969" } };
  reconNoteCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  reconSheet.mergeCells(reconNoteRow.number, 1, reconNoteRow.number, reconHeaders.length);
  for (let col = 1; col <= reconHeaders.length; col += 1) {
    reconNoteRow.getCell(col).border = THIN_CELL_BORDER;
  }

  reconHeaders.forEach((_, idx) => {
    const minW = idx === 4 ? 18 : idx === 5 ? 36 : 16;
    const maxW = idx === 5 ? 64 : 34;
    reconSheet.getColumn(idx + 1).width = Math.min(maxW, Math.max(minW, reconWidths[idx] + 4));
  });

  // =========================================================================
  // Sheet 2: 项目内部银行净头寸明细表
  // =========================================================================
  const projSheet = workbook.addWorksheet(INTERNAL_BANK_PROJECTS_SHEET_NAME);
  const projColumns = [
    { key: "projectCode", header: "项目编号", kind: "text" as const, align: "left" as const, minW: 14, maxW: 24 },
    { key: "projectName", header: "项目名称", kind: "text" as const, align: "left" as const, minW: 22, maxW: 42 },
    { key: "openingAttributedYuan", header: "期初基准归属（元）", kind: "money" as const, align: "right" as const, minW: 18, maxW: 24 },
    { key: "inflowYuan", header: "期间实收进池（元）", kind: "money" as const, align: "right" as const, minW: 18, maxW: 24 },
    { key: "outflowYuan", header: "期间从池实付（元）", kind: "money" as const, align: "right" as const, minW: 18, maxW: 24 },
    { key: "netPositionYuan", header: "期间净头寸（元）", kind: "money" as const, align: "right" as const, minW: 18, maxW: 24 },
    { key: "netPositionStatusLabel", header: "期间头寸状态", kind: "text" as const, align: "center" as const, minW: 16, maxW: 22 },
    { key: "comprehensivePositionYuan", header: "综合净头寸（含期初）（元）", kind: "money" as const, align: "right" as const, minW: 22, maxW: 26 },
    { key: "comprehensivePositionStatusLabel", header: "综合头寸状态", kind: "text" as const, align: "center" as const, minW: 16, maxW: 22 },
    { key: "flowCount", header: "动余额笔数", kind: "integer" as const, align: "right" as const, minW: 12, maxW: 16 },
    { key: "lastOccurredDate", header: "最近变动日期", kind: "text" as const, align: "center" as const, minW: 14, maxW: 18 }
  ];

  projSheet.columns = projColumns.map((col) => ({
    header: escapeFundLedgerCellText(col.header),
    key: col.key,
    width: col.minW
  }));
  projSheet.views = [{ state: "frozen", ySplit: 1 }];
  projSheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: projColumns.length }
  };
  applyLandscapePrintSetup(projSheet);
  styleHeaderRow(projSheet, projColumns.length);

  const projWidths = projColumns.map((col) => computeExcelDisplayWidth(col.header));

  for (const project of ledger.projects) {
    const row = projSheet.addRow(projColumns.map(() => null));
    row.height = 22;
    const map: Record<string, string | number | null> = {
      projectCode: project.projectCode ?? "—",
      projectName: project.isActive ? project.projectName : `${project.projectName}（已停用）`,
      openingAttributedYuan: project.openingAttributedYuan,
      inflowYuan: project.inflowYuan,
      outflowYuan: project.outflowYuan,
      netPositionYuan: project.netPositionYuan,
      netPositionStatusLabel: project.netPositionStatusLabel,
      comprehensivePositionYuan: project.comprehensivePositionYuan,
      comprehensivePositionStatusLabel: project.comprehensivePositionStatusLabel,
      flowCount: project.flowCount,
      lastOccurredDate: project.lastOccurredDate ?? "—"
    };

    projColumns.forEach((col, idx) => {
      const cell = row.getCell(idx + 1);
      cell.border = THIN_CELL_BORDER;
      cell.alignment = { vertical: "middle", horizontal: col.align, wrapText: true };
      const raw = map[col.key];
      if (col.kind === "money") {
        const display = writeMoneyCell(cell, raw, FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
        const w = computeExcelDisplayWidth(display);
        if (w > projWidths[idx]) projWidths[idx] = w;
        return;
      }
      if (col.kind === "integer") {
        cell.value = typeof raw === "number" ? raw : Number(raw ?? 0);
        cell.numFmt = "#,##0";
        const w = computeExcelDisplayWidth(String(cell.value));
        if (w > projWidths[idx]) projWidths[idx] = w;
        return;
      }
      const text = raw === null || raw === undefined ? "" : String(raw);
      const escaped = escapeFundLedgerCellText(text);
      cell.value = escaped === "" ? null : escaped;
      const w = computeExcelDisplayWidth(escaped);
      if (w > projWidths[idx]) projWidths[idx] = w;
    });
  }

  // Summary footer row (full-pool project totals)
  const totalRow = projSheet.addRow(projColumns.map(() => null));
  totalRow.height = 24;
  totalRow.font = { bold: true, color: { argb: "FF1F2329" } };
  totalRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFFF7E6" }
  };
  const totalMap: Record<string, string | number | null> = {
    projectCode: "全量合计",
    projectName:
      ledger.filteredProjectCount === ledger.totalProjectCount
        ? `共 ${ledger.totalProjectCount} 个项目`
        : `当前筛选 ${ledger.filteredProjectCount} 个（全量共 ${ledger.totalProjectCount} 个项目）`,
    openingAttributedYuan: pc.projectsOpeningAttributedTotalYuan,
    inflowYuan: pc.projectsInflowTotalYuan,
    outflowYuan: pc.projectsOutflowTotalYuan,
    netPositionYuan: pc.projectsNetPositionTotalYuan,
    netPositionStatusLabel: "全量项目期间净头寸",
    comprehensivePositionYuan: pc.projectsComprehensiveTotalYuan,
    comprehensivePositionStatusLabel: "全量项目综合净头寸",
    flowCount: ledger.projects.reduce((sum, p) => sum + p.flowCount, 0),
    lastOccurredDate: ledger.asOfDate ?? chinaDateOnly(now)
  };
  projColumns.forEach((col, idx) => {
    const cell = totalRow.getCell(idx + 1);
    cell.border = THIN_CELL_BORDER;
    cell.alignment = { vertical: "middle", horizontal: col.align };
    const raw = totalMap[col.key];
    if (col.kind === "money") {
      const display = writeMoneyCell(cell, raw, FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
      cell.font = { bold: true, color: { argb: "FF1F2329" } };
      const w = computeExcelDisplayWidth(display);
      if (w > projWidths[idx]) projWidths[idx] = w;
      return;
    }
    if (col.kind === "integer") {
      cell.value = typeof raw === "number" ? raw : Number(raw ?? 0);
      cell.numFmt = "#,##0";
      cell.font = { bold: true, color: { argb: "FF1F2329" } };
      return;
    }
    const escaped = escapeFundLedgerCellText(String(raw ?? ""));
    cell.value = escaped || null;
  });

  projColumns.forEach((col, idx) => {
    projSheet.getColumn(idx + 1).width = Math.min(col.maxW, Math.max(col.minW, projWidths[idx] + 4));
  });

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    buffer,
    exportedRows: ledger.projects.length
  };
}
