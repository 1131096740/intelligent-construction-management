import { Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { excelExportConcurrencyGate } from "../common/concurrency-gate";
import {
  applyExcelBufferWatermark,
  watermarkExportedExcelBuffer
} from "../common/export-watermark";
import type { WatermarkActor } from "../common/pdf-watermark";
import { PrismaService } from "../database/prisma.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  buildFundAccountLedgerWorkbookBuffer,
  filterFundAccountLedgerEntries,
  formatFundAccountLedgerExportFileName,
  normalizeFundAccountLedgerFilterOptions,
  type FundAccountLedgerExportEntry,
  type FundAccountLedgerExportSummary,
  type FundAccountLedgerFilterOptions
} from "./fund-account-ledger-excel";

export interface BuildFundAccountLedgerExcelInput {
  entries: readonly FundAccountLedgerExportEntry[];
  actorUserId?: string | null;
  accountLabel?: string;
  sheetName?: string;
  includeSummaryFooter?: boolean;
  watermarkActor?: WatermarkActor;
  now?: Date;
}

export interface ExportFundAccountLedgerExcelInput {
  entries: readonly FundAccountLedgerExportEntry[];
  filters?: Partial<FundAccountLedgerFilterOptions>;
  actorUserId: string;
  accountLabel?: string;
  sheetName?: string;
  watermarkActor?: WatermarkActor;
  now?: Date;
}

export interface BuiltFundAccountLedgerExcelResult {
  buffer: Buffer;
  fileName: string;
  summary: FundAccountLedgerExportSummary;
  exportedRows: number;
  columnWidths: number[];
}

@Injectable()
export class FundAccountLedgerExcelService {
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly auditLog?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async buildWorkbook(input: BuildFundAccountLedgerExcelInput): Promise<BuiltFundAccountLedgerWorkbookResult> {
    return excelExportConcurrencyGate.run(async () => {
      const built = await buildFundAccountLedgerWorkbookBuffer({
        entries: input.entries,
        sheetName: input.sheetName,
        includeSummaryFooter: input.includeSummaryFooter
      });

      const buffer = await this.applyWatermarkIfConfigured(
        built.buffer,
        input.actorUserId,
        input.watermarkActor
      );

      return {
        buffer,
        fileName: formatFundAccountLedgerExportFileName(input.accountLabel, input.now),
        summary: built.summary,
        exportedRows: built.exportedRows,
        columnWidths: built.columnWidths
      };
    });
  }

  async exportLedger(input: ExportFundAccountLedgerExcelInput): Promise<BuiltFundAccountLedgerExcelResult> {
    if (!this.auditLog || !this.prisma) {
      throw new ServiceUnavailableException("资金账户明细账导出审计服务暂不可用，请稍后重试");
    }

    const normalizedFilters = normalizeFundAccountLedgerFilterOptions(input.filters);
    const filtered = filterFundAccountLedgerEntries(input.entries, normalizedFilters);
    const result = await this.buildWorkbook({
      entries: filtered,
      actorUserId: input.actorUserId,
      accountLabel: input.accountLabel,
      sheetName: input.sheetName,
      watermarkActor: input.watermarkActor,
      now: input.now
    });

    await this.auditLog.record(this.prisma, {
      actorUserId: input.actorUserId,
      action: "fund_account.ledger.export",
      businessType: "fund_account_ledger",
      metadata: {
        scopeKey: normalizedFilters.scopeKey || "all",
        exportedRows: result.exportedRows,
        filters: {
          scopeKey: normalizedFilters.scopeKey || null,
          dateFrom: normalizedFilters.dateFrom || null,
          dateTo: normalizedFilters.dateTo || null,
          direction: normalizedFilters.direction || null,
          businessKindGroup: normalizedFilters.businessKindGroup || null,
          keyword: normalizedFilters.keyword || null,
          includeNonEffective: normalizedFilters.includeNonEffective,
          includeOpeningIncluded: normalizedFilters.includeOpeningIncluded
        },
        summary: {
          businessCount: result.summary.businessCount,
          inflowYuan: result.summary.inflowYuan,
          outflowYuan: result.summary.outflowYuan,
          netYuan: result.summary.netYuan
        }
      }
    });

    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId: input.actorUserId,
        fileCount: 1,
        totalBytes: result.buffer.length,
        source: "ledger_export",
        targetLabel: `${input.accountLabel || "全部资金账户"}业务明细账（${result.exportedRows} 行）`
      })
      .catch(() => undefined);

    return result;
  }

  private async applyWatermarkIfConfigured(
    buffer: Buffer,
    actorUserId: string | null | undefined,
    watermarkActor?: WatermarkActor
  ): Promise<Buffer> {
    if (process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED === "false" || !buffer.length) {
      return buffer;
    }
    if (watermarkActor) {
      return applyExcelBufferWatermark(buffer, watermarkActor);
    }
    if (this.prisma && actorUserId) {
      return watermarkExportedExcelBuffer(this.prisma, actorUserId, buffer);
    }
    return buffer;
  }
}

type BuiltFundAccountLedgerWorkbookResult = BuiltFundAccountLedgerExcelResult;
