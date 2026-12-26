import { StreamableFile } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { PassThrough } from "node:stream";
import {
  ConcurrencyGate,
  excelExportConcurrencyGate
} from "../common/concurrency-gate";

export { excelExportConcurrencyGate };

export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * 业务台账导出的单元格类型。
 *
 * - `text`：业务文本，写入前做公式注入转义；
 * - `number`：金额/数量，可参与合计；超出 Excel 数值精度时按文本写入；
 * - `date`：日期，写入日期单元格（可排序/筛选）。
 *
 * 未知值（`null`/`undefined`/空串）永远保持空白或原有业务文案，
 * 不在这里被转换成 `0`；无法解析为数字的非空文案按文本写入，
 * 合计使用已知的原始数值，包括按文本写入的高精度金额。
 */
export type LedgerCellKind = "text" | "number" | "date";

export interface LedgerExcelColumn<Row> {
  header: string;
  key: keyof Row | string;
  width?: number;
  kind?: LedgerCellKind;
  /** ExcelJS numFmt，例如金额 `#,##0.0000`、日期 `yyyy-mm-dd`。 */
  numFmt?: string;
  align?: "left" | "center" | "right";
  /** 必要业务列：即使用户隐藏也始终导出（UI-14/A32）。 */
  required?: boolean;
  /** 参与合计行：仅累加能解析为数值的单元格。 */
  total?: "sum";
}

export interface LedgerExcelTotalsOptions {
  /** 合计行标签，默认「合计」。 */
  label?: string;
  /** 合计口径说明，例如「不含待确定金额」。 */
  note?: string;
}

export interface LedgerExcelPrintOptions {
  landscape?: boolean;
  paperSize?: number;
  fitToWidth?: number;
  fitToHeight?: number;
  repeatHeaderRow?: boolean;
}

export const LEDGER_MONEY_FORMAT = "#,##0.0000";
export const LEDGER_DATE_FORMAT = "yyyy-mm-dd";
export const LEDGER_DEFAULT_FONT_NAME = "Microsoft YaHei";

const DEFAULT_COLUMN_WIDTH = 18;
const NUMERIC_COLUMN_WIDTH_BUFFER = 4;
const NUMERIC_COLUMN_MIN_WIDTH = 22;

const HEADER_ROW_FONT: Partial<ExcelJS.Font> = {
  name: LEDGER_DEFAULT_FONT_NAME,
  bold: true,
  color: { argb: "FF1F2329" }
};
const DATA_CELL_FONT: Partial<ExcelJS.Font> = {
  name: LEDGER_DEFAULT_FONT_NAME
};
const TOTALS_ROW_FONT: Partial<ExcelJS.Font> = {
  name: LEDGER_DEFAULT_FONT_NAME,
  bold: true
};

function resolveLedgerColumnWidth<Row>(column: LedgerExcelColumn<Row>): number {
  const baseWidth = column.width ?? DEFAULT_COLUMN_WIDTH;
  if (column.kind === "number") {
    return Math.max(NUMERIC_COLUMN_MIN_WIDTH, baseWidth + NUMERIC_COLUMN_WIDTH_BUFFER);
  }
  return baseWidth;
}

const FORMULA_PREFIX = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u;

/**
 * 业务文本防公式注入（OWASP：`=`、`+`、`-`、`@` 及前导 Tab/回车）。
 *
 * 命中时在文本前加单引号，Excel 按纯文本展示；不影响 `null`/空串，
 * 也不把业务文本改写成数字。
 */
export function escapeSpreadsheetText(value: string): string {
  if (typeof value !== "string" || value.length === 0) return value;
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

/** 台账排序用的近似数值。工作簿写入与合计使用原始十进制值。 */
export function ledgerNumericCellValue(value: unknown): number | null {
  const text = ledgerDecimalText(value);
  return text === null ? null : Number(text);
}

function ledgerDecimalText(value: unknown): string | null {
  if (typeof value === "object" && value !== null && "toFixed" in value && typeof value.toFixed === "function") {
    value = value.toString();
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  const text = String(value).trim().replace(/[¥￥,\s]/gu, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(text)) return null;
  return Number.isFinite(Number(text)) ? text : null;
}

type LedgerDecimal = { units: bigint; scale: number };

function readLedgerDecimal(value: unknown): LedgerDecimal | null {
  const text = ledgerDecimalText(value);
  if (text === null) return null;
  const [mantissa, exponent = "0"] = text.toLowerCase().split("e");
  const [integer, fraction = ""] = mantissa.split(".");
  const shift = Number(exponent);
  // 超出原数值范围的指数不属于台账金额/数量，也不展开成超长文本。
  if (shift < -324 || shift > 308) return null;
  const units = BigInt(`${integer}${fraction}`);
  const scale = fraction.length - shift;
  return scale >= 0 ? { units, scale } : { units: units * 10n ** BigInt(-scale), scale: 0 };
}

function writeLedgerDecimal(cell: ExcelJS.Cell, value: LedgerDecimal, numFmt: string) {
  const { units, scale } = value;
  const unsignedDigits = (units < 0n ? -units : units).toString();
  const digits = unsignedDigits.padStart(scale + 1, "0");
  const magnitude = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  const text = units < 0n ? `-${magnitude}` : magnitude;
  const significantDigits = unsignedDigits.replace(/0+$/u, "").length;
  const numeric = Number(text);
  // 仅写入可以由 Excel 数值单元格精确表示的值。已校验的十进制文本没有公式。
  if (significantDigits <= 15 && Number.isFinite(numeric) && (numeric !== 0 || units === 0n)) {
    cell.numFmt = numFmt;
    cell.value = numeric;
  } else {
    cell.numFmt = "@";
    cell.value = text;
  }
}

/** 把 ISO 字符串/Date 解析成日期单元格；无效返回 `null`。 */
export function ledgerDateCellValue(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export interface LedgerWorksheetInput<Row extends Record<string, unknown>> {
  sheetName: string;
  columns: readonly LedgerExcelColumn<Row>[];
  rows: readonly Row[];
  totals?: LedgerExcelTotalsOptions | false;
  print?: LedgerExcelPrintOptions;
}

/**
 * 向既有 ExcelJS 工作簿追加一张统一风格的台账 Sheet，
 * 复用相同的公式注入转义、数值/日期格式与冻结表头规则。
 */
export function appendLedgerWorksheet<Row extends Record<string, unknown>>(
  workbook: ExcelJS.Workbook,
  input: LedgerWorksheetInput<Row>
) {
  const sheet = workbook.addWorksheet(input.sheetName);
  sheet.columns = input.columns.map((column) => ({
    header: escapeSpreadsheetText(column.header),
    key: String(column.key),
    width: resolveLedgerColumnWidth(column)
  }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: input.columns.length }
  };

  const header = sheet.getRow(1);
  header.height = 24;
  header.font = HEADER_ROW_FONT;
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF2F3F5" }
  };
  header.alignment = { vertical: "middle", horizontal: "center" };

  for (const row of input.rows) {
    const worksheetRow = sheet.addRow(
      input.columns.map((column) => row[column.key as keyof Row] ?? null)
    );
    worksheetRow.height = 22;
    worksheetRow.font = DATA_CELL_FONT;
    worksheetRow.alignment = { vertical: "middle", wrapText: true };
    input.columns.forEach((column, index) => {
      const cell = worksheetRow.getCell(index + 1);
      cell.font = DATA_CELL_FONT;
      applyLedgerCell(cell, column, row[column.key as keyof Row]);
    });
  }

  if (input.totals !== false) {
    const sumColumns = input.columns.filter((column) => column.total === "sum");
    if (sumColumns.length > 0) {
      appendTotalsRow(sheet, input.columns, sumColumns, input.rows, input.totals ?? {});
    }
  }

  applyPrintLayout(sheet, input.print);

  sheet.eachRow((row) => {
    row.eachCell((cell) => {
      cell.border = {
        top: { style: "thin", color: { argb: "FFDCDCDC" } },
        left: { style: "thin", color: { argb: "FFDCDCDC" } },
        bottom: { style: "thin", color: { argb: "FFDCDCDC" } },
        right: { style: "thin", color: { argb: "FFDCDCDC" } }
      };
    });
  });

  return sheet;
}

export interface LedgerStreamWorksheetInput<Row extends object = Record<string, unknown>> {
  sheetName: string;
  columns: readonly LedgerExcelColumn<Row>[];
  rows: Iterable<Row> | AsyncIterable<Row>;
  totals?: LedgerExcelTotalsOptions | false;
  print?: LedgerExcelPrintOptions;
}

export interface AnyLedgerStreamWorksheetInput {
  sheetName: string;
  columns: readonly LedgerExcelColumn<never>[];
  rows: Iterable<object> | AsyncIterable<object>;
  totals?: LedgerExcelTotalsOptions | false;
  print?: LedgerExcelPrintOptions;
}

export interface LedgerStreamWatermarkOptions {
  text: string;
  creator?: string;
  subject?: string;
}

export interface StreamLedgerWorkbookOptions {
  sheets: readonly AnyLedgerStreamWorksheetInput[];
  signal?: AbortSignal;
  gate?: ConcurrencyGate;
  useStyles?: boolean;
  useSharedStrings?: boolean;
  watermark?: LedgerStreamWatermarkOptions;
  onComplete?: (stats: { totalRows: number }) => Promise<void> | void;
}

export interface StreamedLedgerWorkbook {
  stream: PassThrough;
  file: StreamableFile;
  done: Promise<{ totalRows: number }>;
}

const THIN_CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFDCDCDC" } },
  left: { style: "thin", color: { argb: "FFDCDCDC" } },
  bottom: { style: "thin", color: { argb: "FFDCDCDC" } },
  right: { style: "thin", color: { argb: "FFDCDCDC" } }
};

function addLedgerDecimals(
  left: LedgerDecimal | null,
  right: LedgerDecimal
): LedgerDecimal {
  if (left === null) return right;
  const scale = Math.max(left.scale, right.scale);
  return {
    units:
      left.units * 10n ** BigInt(scale - left.scale) +
      right.units * 10n ** BigInt(scale - right.scale),
    scale
  };
}

function waitForStreamDrain(
  stream: PassThrough,
  isAborted: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  if (!stream.writableNeedDrain || stream.destroyed || isAborted()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const cleanup = () => {
      stream.off("drain", onWake);
      stream.off("close", onWake);
      stream.off("error", onWake);
      signal?.removeEventListener("abort", onWake);
    };
    const onWake = () => {
      cleanup();
      resolve();
    };
    stream.once("drain", onWake);
    stream.once("close", onWake);
    stream.once("error", onWake);
    signal?.addEventListener("abort", onWake, { once: true });
  });
}

export interface AbortableHttpRequest {
  complete?: boolean;
  on?: (event: string, listener: () => void) => unknown;
  once?: (event: string, listener: () => void) => unknown;
  off?: (event: string, listener: () => void) => unknown;
  removeListener?: (event: string, listener: () => void) => unknown;
}

export interface AbortableHttpResponse {
  writableEnded?: boolean;
  once?: (event: string, listener: () => void) => unknown;
  off?: (event: string, listener: () => void) => unknown;
  removeListener?: (event: string, listener: () => void) => unknown;
}

/**
 * 绑定 HTTP 响应断开 / 请求中断事件到 AbortController，防止客户端中途断开后流式
 * Excel 导出继续空转或泄漏并发槽位。
 *
 * 注意：Node 16+/20 在健康 GET 请求的空请求体读取完毕后会立即触发 `request.close`
 * （此时 `request.complete === true` 且 `response.writableEnded === false`），绝不能
 * 将正常的请求体结束误判为客户端断连。
 */
export function createRequestAbortSignal(
  request?: AbortableHttpRequest,
  response?: AbortableHttpResponse
): { signal: AbortSignal; abort: () => void; dispose: () => void } {
  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };
  const onResponseClose = () => {
    if (!response?.writableEnded) {
      abort();
    }
  };
  const onRequestAborted = () => {
    abort();
  };
  const onRequestClose = () => {
    if (request?.complete === false && !response?.writableEnded) {
      abort();
    }
  };

  response?.once?.("close", onResponseClose);
  if (request?.once) {
    request.once("aborted", onRequestAborted);
  } else {
    request?.on?.("aborted", onRequestAborted);
  }
  request?.on?.("close", onRequestClose);

  return {
    signal: controller.signal,
    abort,
    dispose: () => {
      if (response?.off) {
        response.off("close", onResponseClose);
      } else {
        response?.removeListener?.("close", onResponseClose);
      }
      if (request?.off) {
        request.off("aborted", onRequestAborted);
        request.off("close", onRequestClose);
      } else {
        request?.removeListener?.("aborted", onRequestAborted);
        request?.removeListener?.("close", onRequestClose);
      }
    }
  };
}

/**
 * 真正的流式 Excel 工作簿导出（`ExcelJS.stream.xlsx.WorkbookWriter` + 全局并发上限 `max=2`）：
 * - `useSharedStrings: false` 逐行直写内联文本并即时 `row.commit()`，保持堆内存有界（O(1) 级）；
 * - 严格复用 `applyLedgerCell` 与 `escapeSpreadsheetText`，完整保留 OWASP 公式注入转义
 *   （`=`, `+`, `-`, `@`, `\t`, `\r`）以及真实数值货币格式（如负金额 `-50` 保持真实数字单元格）；
 * - 使用 O(列数) `BigInt` 累计器在流式遍历中精确汇总合计行，零浮点误差；
 * - 客户端断开或发生异常时自动中止游标迭代、销毁流并释放并发闸门槽位。
 */
export async function streamLedgerWorkbook(
  options: StreamLedgerWorkbookOptions
): Promise<StreamedLedgerWorkbook> {
  const gate = options.gate ?? excelExportConcurrencyGate;
  const releaseGate = await gate.acquire({ signal: options.signal });

  const stream = new PassThrough({ highWaterMark: 64 * 1024 });
  let aborted = Boolean(options.signal?.aborted);
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releaseGate();
  };

  const onAbort = () => {
    aborted = true;
    if (!stream.destroyed) {
      stream.destroy();
    }
  };
  const onStreamClose = () => {
    if (!stream.writableFinished) {
      aborted = true;
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  stream.once("close", onStreamClose);

  const done = (async (): Promise<{ totalRows: number }> => {
    let totalRows = 0;
    try {
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream,
        useStyles: options.useStyles ?? true,
        useSharedStrings: options.useSharedStrings ?? false
      });
      const activeWatermark =
        options.watermark && process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED !== "false"
          ? options.watermark
          : undefined;
      const safeWatermarkText = activeWatermark
        ? escapeSpreadsheetText(
            activeWatermark.text.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim()
          )
        : undefined;
      const safeFooterText = safeWatermarkText?.replace(/&/gu, "&&");
      const safeCreator = activeWatermark?.creator
        ? escapeSpreadsheetText(
            activeWatermark.creator.replace(/\p{Cc}+/gu, " ").replace(/\s+/gu, " ").trim()
          )
        : "建工智管";
      workbook.creator = safeCreator || "建工智管";
      workbook.lastModifiedBy = workbook.creator;
      workbook.company = "建工智管";
      if (activeWatermark && safeWatermarkText) {
        workbook.subject = escapeSpreadsheetText(
          (activeWatermark.subject ?? "建工智管受控导出")
            .replace(/\p{Cc}+/gu, " ")
            .replace(/\s+/gu, " ")
            .trim()
        );
        workbook.description = safeWatermarkText;
      }
      workbook.created = new Date();

      for (const sheetInput of options.sheets) {
        if (aborted || stream.destroyed) break;
        const sheet = workbook.addWorksheet(sheetInput.sheetName, {
          views: [{ state: "frozen", ySplit: 1 }]
        });
        sheet.columns = sheetInput.columns.map((column) => ({
          header: escapeSpreadsheetText(column.header),
          key: String(column.key),
          width: resolveLedgerColumnWidth(column)
        }));
        sheet.autoFilter = {
          from: { row: 1, column: 1 },
          to: { row: 1, column: sheetInput.columns.length }
        };
        applyPrintLayout(sheet, sheetInput.print);
        if (safeFooterText) {
          sheet.headerFooter = {
            ...(sheet.headerFooter ?? {}),
            oddHeader: `&C&8&K86909C${safeFooterText}`,
            evenHeader: `&C&8&K86909C${safeFooterText}`,
            oddFooter: `&L&8&K86909C${safeFooterText}&R&8第 &P 页 / 共 &N 页`,
            evenFooter: `&L&8&K86909C${safeFooterText}&R&8第 &P 页 / 共 &N 页`
          };
        }

        const header = sheet.getRow(1);
        header.height = 24;
        header.font = HEADER_ROW_FONT;
        header.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF2F3F5" }
        };
        header.alignment = { vertical: "middle", horizontal: "center" };
        sheetInput.columns.forEach((_, index) => {
          const cell = header.getCell(index + 1);
          cell.font = HEADER_ROW_FONT;
          cell.border = THIN_CELL_BORDER;
        });
        header.commit();

        const sumColumns =
          sheetInput.totals === false
            ? []
            : sheetInput.columns.filter((column) => column.total === "sum");
        const runningSums = new Map<number, LedgerDecimal | null>();
        for (const col of sumColumns) {
          runningSums.set(columnIndex(sheetInput.columns, col), null);
        }

        for await (const rawRow of sheetInput.rows) {
          if (aborted || stream.destroyed) break;
          const row = rawRow as Record<string, unknown>;
          const worksheetRow = sheet.addRow(
            sheetInput.columns.map((column) => row[String(column.key)] ?? null)
          );
          worksheetRow.height = 22;
          worksheetRow.font = DATA_CELL_FONT;
          worksheetRow.alignment = { vertical: "middle", wrapText: true };
          sheetInput.columns.forEach((column, index) => {
            const cell = worksheetRow.getCell(index + 1);
            const rawValue = row[String(column.key)];
            cell.font = DATA_CELL_FONT;
            applyLedgerCell(cell, column, rawValue);
            cell.border = THIN_CELL_BORDER;
            if (column.total === "sum" && sheetInput.totals !== false) {
              const parsed = readLedgerDecimal(rawValue);
              if (parsed !== null) {
                const colIdx = index + 1;
                runningSums.set(
                  colIdx,
                  addLedgerDecimals(runningSums.get(colIdx) ?? null, parsed)
                );
              }
            }
          });
          worksheetRow.commit();
          totalRows += 1;

          if (stream.writableNeedDrain) {
            await waitForStreamDrain(stream, () => aborted, options.signal);
          }
        }

        if (aborted || stream.destroyed) break;

        if (sheetInput.totals !== false && sumColumns.length > 0) {
          const totalsOptions = sheetInput.totals ?? {};
          const totalsRow = sheet.addRow(sheetInput.columns.map(() => null));
          totalsRow.height = 24;
          totalsRow.font = TOTALS_ROW_FONT;
          totalsRow.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFFF7E6" }
          };
          const label = totalsOptions.note
            ? `${totalsOptions.label ?? "合计"}（${totalsOptions.note}）`
            : (totalsOptions.label ?? "合计");
          totalsRow.getCell(1).value = escapeSpreadsheetText(label);
          totalsRow.getCell(1).font = TOTALS_ROW_FONT;
          for (const column of sumColumns) {
            const colIdx = columnIndex(sheetInput.columns, column);
            const sum = runningSums.get(colIdx) ?? null;
            if (sum === null) continue;
            const cell = totalsRow.getCell(colIdx);
            writeLedgerDecimal(cell, sum, column.numFmt ?? LEDGER_MONEY_FORMAT);
            cell.alignment = { vertical: "middle", horizontal: "right" };
            cell.font = TOTALS_ROW_FONT;
          }
          sheetInput.columns.forEach((_, index) => {
            const cell = totalsRow.getCell(index + 1);
            cell.font = TOTALS_ROW_FONT;
            cell.border = THIN_CELL_BORDER;
          });
          totalsRow.commit();
        }

        sheet.commit();
      }

      if (!aborted && !stream.destroyed) {
        await workbook.commit();
        await options.onComplete?.({ totalRows });
      }
      return { totalRows };
    } catch (error) {
      if (!aborted && !stream.destroyed) {
        stream.destroy(error instanceof Error ? error : new Error(String(error)));
      }
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      stream.off("close", onStreamClose);
      releaseOnce();
    }
  })();

  // Attach fallback rejection sink so callers consuming only `stream`/`file` never trigger unhandledRejection.
  done.catch(() => undefined);

  return {
    stream,
    file: new StreamableFile(stream),
    done
  };
}

/**
 * 生成统一业务台账工作簿：中文表头、列宽、冻结首行、自动筛选、
 * 数值/日期单元格、合计行、打印布局与公式注入转义。
 */
export async function buildLedgerWorkbook<Row extends Record<string, unknown>>(
  input: LedgerWorksheetInput<Row>
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "建工智管";
  workbook.created = new Date();
  appendLedgerWorksheet(workbook, input);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function applyLedgerCell<Row>(
  cell: ExcelJS.Cell,
  column: LedgerExcelColumn<Row>,
  raw: unknown
) {
  const align = column.align ?? (column.kind === "number" ? "right" : undefined);
  if (align) cell.alignment = { vertical: "middle", horizontal: align };
  if (column.kind === "number") {
    cell.numFmt = column.numFmt ?? LEDGER_MONEY_FORMAT;
    const numeric = readLedgerDecimal(raw);
    if (numeric !== null) {
      writeLedgerDecimal(cell, numeric, cell.numFmt);
      return;
    }
    // 未知值保持原始业务文案（如「待确定」「不设合同总价」），绝不写 0。
    cell.value = isNonEmptyText(raw) ? escapeSpreadsheetText(raw) : null;
    return;
  }
  if (column.kind === "date") {
    cell.numFmt = column.numFmt ?? LEDGER_DATE_FORMAT;
    const date = ledgerDateCellValue(raw);
    cell.value = date;
    return;
  }
  cell.value = raw === null || raw === undefined ? null : escapeSpreadsheetText(String(raw));
}

function appendTotalsRow<Row>(
  sheet: ExcelJS.Worksheet,
  columns: readonly LedgerExcelColumn<Row>[],
  sumColumns: readonly LedgerExcelColumn<Row>[],
  rows: readonly Row[],
  options: LedgerExcelTotalsOptions
) {
  const totalsRow = sheet.addRow(columns.map(() => null));
  totalsRow.height = 24;
  totalsRow.font = TOTALS_ROW_FONT;
  totalsRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFFF7E6" }
  };
  const label = options.note ? `${options.label ?? "合计"}（${options.note}）` : (options.label ?? "合计");
  totalsRow.getCell(1).value = escapeSpreadsheetText(label);
  totalsRow.getCell(1).font = TOTALS_ROW_FONT;
  for (const column of sumColumns) {
    const index = columnIndex(columns, column);
    let sum: LedgerDecimal | null = null;
    for (const row of rows) {
      const value = readLedgerDecimal(row[column.key as keyof Row]);
      if (value === null) continue;
      if (sum === null) {
        sum = value;
        continue;
      }
      const scale = Math.max(sum.scale, value.scale);
      sum = {
        units: sum.units * 10n ** BigInt(scale - sum.scale) + value.units * 10n ** BigInt(scale - value.scale),
        scale
      };
    }
    // 没有任何已知数值时保持空白，不把「未知」写成 0。
    if (sum === null) continue;
    const cell = totalsRow.getCell(index);
    writeLedgerDecimal(cell, sum, column.numFmt ?? LEDGER_MONEY_FORMAT);
    cell.alignment = { vertical: "middle", horizontal: "right" };
    cell.font = TOTALS_ROW_FONT;
  }
}

function columnIndex<Row>(
  columns: readonly LedgerExcelColumn<Row>[],
  column: LedgerExcelColumn<Row>
) {
  const index = columns.indexOf(column);
  if (index < 0) throw new Error("台账列不存在");
  return index + 1;
}

function applyPrintLayout(
  sheet: ExcelJS.Worksheet,
  options: LedgerExcelPrintOptions | undefined
) {
  if (options === undefined) return;
  sheet.pageSetup = {
    paperSize: options.paperSize ?? 9,
    orientation: options.landscape === false ? "portrait" : "landscape",
    fitToPage: true,
    fitToWidth: options.fitToWidth ?? 1,
    fitToHeight: options.fitToHeight ?? 0,
    horizontalCentered: true,
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.6,
      bottom: 0.6,
      header: 0.2,
      footer: 0.2
    }
  };
  if (options.repeatHeaderRow !== false) sheet.pageSetup.printTitlesRow = "1:1";
}

export function shanghaiDateStamp(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  })
    .format(now)
    .replace(/-/g, "");
}
