import type { StreamableFile } from "@nestjs/common";
import type { AuditService } from "../audit/audit.service";
import type { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  buildExcelWatermarkText,
  watermarkExportedExcelBuffer
} from "../common/export-watermark";
import { resolveWatermarkActorSafely } from "../common/pdf-watermark";
import type { PrismaService } from "../database/prisma.service";
import {
  buildLedgerWorkbook,
  shanghaiDateStamp,
  streamLedgerWorkbook,
  XLSX_MIME,
  type LedgerExcelColumn,
  type LedgerExcelPrintOptions,
  type LedgerExcelTotalsOptions,
  type LedgerStreamWatermarkOptions
} from "./ledger-excel";
import {
  resolveLedgerExportColumns,
  type NormalizedLedgerExportQuery
} from "./ledger-export-query";

/**
 * 业务台账导出的统一收口：按当前显示列生成工作簿、写入筛选条件与
 * 实际导出行数审计。
 *
 * 调用方必须先完成行级可见性过滤；本函数不读取数据、不扩大范围，
 * 只负责把「已经可见且已筛选」的行写成业务 Excel。
 */
export interface BusinessLedgerExportInput<Row extends Record<string, unknown>> {
  prisma: PrismaService;
  audit: AuditService | undefined;
  actorUserId: string;
  action: string;
  businessType: string;
  scope: string;
  sheetName: string;
  fileNamePrefix: string;
  columns: readonly LedgerExcelColumn<Row>[];
  rows: readonly Row[];
  columnKeys?: readonly string[];
  filters: NormalizedLedgerExportQuery;
  visibleProjectCount: number;
  totals?: LedgerExcelTotalsOptions | false;
  print?: LedgerExcelPrintOptions;
  downloadAnomalyMonitor?: DownloadAnomalyMonitorService;
}

async function recordLedgerExportAuditAndMonitor<Row extends Record<string, unknown>>(
  input: Omit<BusinessLedgerExportInput<Row>, "rows">,
  selectedColumns: readonly LedgerExcelColumn<Row>[],
  exportedRows: number,
  totalBytes: number
) {
  if (!input.audit) {
    throw new Error(`${input.fileNamePrefix}导出审计服务暂不可用，请稍后重试`);
  }
  await input.audit.record(input.prisma, {
    actorUserId: input.actorUserId,
    action: input.action,
    businessType: input.businessType,
    metadata: {
      exportedRows,
      visibleProjectCount: input.visibleProjectCount,
      scope: input.scope,
      filters: {
        projectId: input.filters.projectId ?? null,
        dateFrom: input.filters.dateFrom ?? null,
        dateTo: input.filters.dateTo ?? null,
        status: input.filters.status ?? null,
        keyword: input.filters.keyword ?? null
      },
      exportedColumns: selectedColumns.map((column) => String(column.key))
    }
  });
  await input.downloadAnomalyMonitor
    ?.recordDownloadAndInspect({
      actorUserId: input.actorUserId,
      fileCount: 1,
      totalBytes,
      source: "ledger_export",
      targetLabel: `${input.fileNamePrefix}（${exportedRows} 行）`
    })
    .catch(() => undefined);
}

export async function exportBusinessLedger<Row extends Record<string, unknown>>(
  input: BusinessLedgerExportInput<Row>
): Promise<{ buffer: Buffer; fileName: string }> {
  const selectedColumns = resolveLedgerExportColumns(input.columns, input.columnKeys);
  const rawBuffer = await buildLedgerWorkbook({
    sheetName: input.sheetName,
    columns: selectedColumns,
    rows: input.rows,
    totals: input.totals ?? { label: "合计", note: "不含待确定金额" },
    print: input.print ?? { landscape: true }
  });
  const buffer = await watermarkExportedExcelBuffer(input.prisma, input.actorUserId, rawBuffer);

  await recordLedgerExportAuditAndMonitor(
    input,
    selectedColumns,
    input.rows.length,
    buffer.length
  );

  return {
    buffer,
    fileName: `${input.fileNamePrefix}-${shanghaiDateStamp()}.xlsx`
  };
}

/** 导出响应头，避免每个控制器重复拼接。 */
export function ledgerExportHeaders(result: { buffer: Buffer; fileName: string }) {
  return {
    "Content-Type": XLSX_MIME,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
    "Content-Length": String(result.buffer.length)
  };
}

/** 流式导出响应头（chunked 传输，不预先缓冲整份工作簿计算 Content-Length）。 */
export function ledgerStreamExportHeaders(fileName: string) {
  return {
    "Content-Type": XLSX_MIME,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
  };
}

export interface BusinessLedgerStreamExportInput<Row extends Record<string, unknown>>
  extends Omit<BusinessLedgerExportInput<Row>, "rows"> {
  rows: Iterable<Row> | AsyncIterable<Row>;
  rowCount?: number;
  signal?: AbortSignal;
}

/**
 * 解析流式 Excel 导出的动态水印元数据与打印页眉页脚文本（复用 #674 规则，不破坏流式 O(1) 内存）。
 */
export async function resolveStreamLedgerWatermark(
  prisma: Parameters<typeof resolveWatermarkActorSafely>[0],
  actorUserId: string | null | undefined,
  fallback?: { name?: string | null; phone?: string | null },
  options?: { documentCode?: string | null; at?: Date }
): Promise<LedgerStreamWatermarkOptions | undefined> {
  if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false") {
    return undefined;
  }
  const actor = await resolveWatermarkActorSafely(prisma, actorUserId, fallback);
  const text = buildExcelWatermarkText(actor, options);
  const cleanName =
    typeof actor.name === "string"
      ? actor.name.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim()
      : "";
  const cleanDoc =
    typeof options?.documentCode === "string"
      ? options.documentCode.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim()
      : "";
  return {
    text,
    creator: cleanName ? `${cleanName}（建工智管）` : "建工智管",
    subject: cleanDoc ? `建工智管受控导出（${cleanDoc}）` : "建工智管受控导出"
  };
}

/**
 * 流式业务台账导出统一收口：使用 `ExcelJS.stream.xlsx.WorkbookWriter` + 全局并发上限 `max=2`，
 * 逐行流式输出并写入动态水印元数据与导出审计。
 */
export async function exportBusinessLedgerStream<Row extends Record<string, unknown>>(
  input: BusinessLedgerStreamExportInput<Row>
): Promise<{ file: StreamableFile; fileName: string; done: Promise<{ totalRows: number }> }> {
  if (!input.audit) {
    throw new Error(`${input.fileNamePrefix}导出审计服务暂不可用，请稍后重试`);
  }
  if (input.signal?.aborted) {
    throw new Error(`${input.fileNamePrefix}导出已取消`);
  }
  const selectedColumns = resolveLedgerExportColumns(input.columns, input.columnKeys);
  const watermark = await resolveStreamLedgerWatermark(input.prisma, input.actorUserId);
  const estimatedRows = input.rowCount ?? (Array.isArray(input.rows) ? input.rows.length : 0);
  const estimatedBytes = Math.max(4096, estimatedRows * 256);

  // 在启动流式写入之前前置写入审计与 DLP 监控，避免客户端读取部分数据后在 EOF 前断连绕过审计。
  await recordLedgerExportAuditAndMonitor(
    input,
    selectedColumns,
    estimatedRows,
    estimatedBytes
  );

  const streamed = await streamLedgerWorkbook({
    signal: input.signal,
    watermark,
    sheets: [
      {
        sheetName: input.sheetName,
        columns: selectedColumns as readonly LedgerExcelColumn<Record<string, unknown>>[],
        rows: input.rows as Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>,
        totals: input.totals ?? { label: "合计", note: "不含待确定金额" },
        print: input.print ?? { landscape: true }
      }
    ]
  });

  return {
    file: streamed.file,
    fileName: `${input.fileNamePrefix}-${shanghaiDateStamp()}.xlsx`,
    done: streamed.done
  };
}
