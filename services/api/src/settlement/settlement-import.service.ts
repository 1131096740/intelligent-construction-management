import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as ExcelJS from "exceljs";
import { AuditService } from "../audit/audit.service";
import { escapeSpreadsheetText } from "../core-flow/ledger-excel";
import { PrismaService } from "../database/prisma.service";
import {
  formatMoneyCentsAsYuan
} from "../money/decimal-money";
import type { CreateSettlementLineDto } from "./dto/create-settlement.dto";
import { SettlementWorkbenchService } from "./settlement-workbench.service";

export const SETTLEMENT_IMPORT_XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DATA_SHEET = "本期结算明细";
const VISIBLE_COLUMNS = [
  "清单编码/行号",
  "清单项名称",
  "是否本期结算",
  "本期数量",
  "本期金额（元）",
  "调整原因",
  "备注"
] as const;
const ALL_COLUMNS = VISIBLE_COLUMNS;

export interface SettlementImportError {
  row: number;
  column: string;
  message: string;
}

interface StoredPreview {
  selectedCount: number;
  settlementLines: CreateSettlementLineDto[];
  canonical: unknown | null;
  errors: SettlementImportError[];
  displayRows?: Array<{ contractBillRowId: string | null; sourceKey: string; name: string }>;
}

@Injectable()
export class SettlementImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly workbench: SettlementWorkbenchService
  ) {}

  async exportTemplate(contractVersionId: string, actorUserId: string) {
    const source = await this.workbench.sourceLines(contractVersionId);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(DATA_SHEET);
    sheet.addRow([...ALL_COLUMNS]);
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.columns = [
      { width: 38 },
      { width: 28 },
      { width: 16 },
      { width: 16 },
      { width: 22 },
      { width: 28 },
      { width: 28 }
    ];
    const displayKeyById = this.displaySourceKeys(source.rows);
    for (const row of source.rows) {
      sheet.addRow([
        escapeSpreadsheetText(displayKeyById.get(row.id) ?? ""),
        escapeSpreadsheetText(row.itemName),
        "否",
        "",
        "",
        "",
        ""
      ]);
    }
    for (let rowNumber = 2; rowNumber <= Math.max(2, source.rows.length + 1); rowNumber += 1) {
      sheet.getCell(`C${rowNumber}`).dataValidation = {
        type: "list",
        allowBlank: false,
        formulae: ['"是,否"']
      };
    }
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: "settlement.import.template.download",
        businessType: "contract_version",
        businessId: contractVersionId,
        metadata: { projectId: source.projectId, sourceRowCount: source.rows.length }
      })
    );
    return { buffer, fileName: "本期结算导入模板.xlsx" };
  }

  async exportErrors(projectId: string, importId: string, actorUserId: string) {
    const record = await this.prisma.settlementImport.findUnique({ where: { id: importId } });
    if (!record) throw new NotFoundException("结算导入记录不存在");
    this.assertProject(record.projectId, projectId);
    const preview = this.storedPreview(record.preview);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("导入错误");
    sheet.addRow(["Excel 行号", "字段", "错误原因"]);
    preview.errors.forEach((error) =>
      sheet.addRow([error.row, escapeSpreadsheetText(error.column), escapeSpreadsheetText(error.message)])
    );
    sheet.columns = [{ width: 14 }, { width: 24 }, { width: 64 }];
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: "settlement.import.errors.download",
        businessType: "settlement_import",
        businessId: importId,
        metadata: { projectId, errorCount: preview.errors.length }
      })
    );
    return { buffer, fileName: "结算导入错误.xlsx" };
  }

  async exportResult(projectId: string, importId: string, actorUserId: string) {
    const record = await this.prisma.settlementImport.findUnique({ where: { id: importId } });
    if (!record) throw new NotFoundException("结算导入记录不存在");
    this.assertProject(record.projectId, projectId);
    const preview = this.storedPreview(record.preview);
    const canonicalSource =
      record.status === "applied" && record.result && typeof record.result === "object"
        ? (record.result as Record<string, unknown>).canonical
        : preview.canonical;
    const canonicalRows = this.canonicalRows(canonicalSource);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("本期结算结果");
    sheet.addRow([
      "清单编码/行号",
      "明细名称",
      "计算模式",
      "本期数量",
      "合同单价",
      "本期金额（元）",
      "调整原因",
      "备注"
    ]);
    const displayById = new Map(
      (preview.displayRows ?? [])
        .filter((row) => row.contractBillRowId)
        .map((row) => [row.contractBillRowId as string, row])
    );
    for (const row of canonicalRows) {
      const display = row.contractBillRowId ? displayById.get(row.contractBillRowId) : undefined;
      sheet.addRow([
        escapeSpreadsheetText(display?.sourceKey ?? ""),
        escapeSpreadsheetText(row.name ?? ""),
        this.calculationModeLabel(row.calculationMode),
        row.quantity ?? "",
        row.unitPrice ?? "",
        this.moneyYuan(row.amountCents),
        escapeSpreadsheetText(row.reason ?? ""),
        escapeSpreadsheetText(row.remark ?? "")
      ]);
    }
    sheet.columns = [
      { width: 38 },
      { width: 28 },
      { width: 20 },
      { width: 18 },
      { width: 18 },
      { width: 24 },
      { width: 28 },
      { width: 28 }
    ];
    const errorSheet = workbook.addWorksheet("导入错误");
    errorSheet.addRow(["Excel 行号", "字段", "错误原因"]);
    preview.errors.forEach((error) =>
      errorSheet.addRow([error.row, escapeSpreadsheetText(error.column), escapeSpreadsheetText(error.message)])
    );
    errorSheet.columns = [{ width: 14 }, { width: 24 }, { width: 64 }];
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: "settlement.import.result.download",
        businessType: "settlement_import",
        businessId: importId,
        metadata: {
          projectId,
          status: record.status,
          selectedCount: canonicalRows.length,
          errorCount: preview.errors.length
        }
      })
    );
    return { buffer, fileName: "结算导入结果.xlsx" };
  }

  private storedPreview(value: Prisma.JsonValue): StoredPreview {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new BadRequestException("结算导入预检结果损坏，请重新预检");
    }
    const preview = value as unknown as StoredPreview;
    if (!Array.isArray(preview.errors) || !Array.isArray(preview.settlementLines)) {
      throw new BadRequestException("结算导入预检结果损坏，请重新预检");
    }
    return preview;
  }

  private canonicalRows(value: unknown): Array<Record<string, string | null>> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const lines = (value as { lines?: unknown }).lines;
    if (!Array.isArray(lines)) return [];
    return lines.filter(
      (line): line is Record<string, string | null> =>
        !!line && typeof line === "object" && !Array.isArray(line)
    );
  }

  private displaySourceKeys(rows: Array<{
    id: string;
    itemCode: string | null;
    itemName: string;
    billName: string;
  }>): Map<string, string> {
    const occurrenceByBase = new Map<string, number>();
    const usedKeys = new Set<string>();
    return new Map(rows.map((row) => {
      const base = row.itemCode?.trim() || `${row.billName}/${row.itemName}`;
      let occurrence = (occurrenceByBase.get(base) ?? 0) + 1;
      let key = occurrence === 1 ? base : `${base}（第${occurrence}项）`;
      while (usedKeys.has(key)) {
        occurrence += 1;
        key = `${base}（第${occurrence}项）`;
      }
      occurrenceByBase.set(base, occurrence);
      usedKeys.add(key);
      return [row.id, key];
    }));
  }

  private moneyYuan(value: unknown): string {
    try {
      return formatMoneyCentsAsYuan(BigInt(String(value)));
    } catch {
      return "—";
    }
  }

  private calculationModeLabel(value: string | null | undefined): string {
    return {
      normal_auto: "自动计价",
      manual_amount: "人工金额",
      manual_adjustment: "人工调整"
    }[value ?? ""] ?? "历史明细";
  }

  private assertProject(actualProjectId: string, requestedProjectId: string) {
    if (actualProjectId !== requestedProjectId) {
      throw new BadRequestException("结算导入记录不属于当前项目");
    }
  }
}

