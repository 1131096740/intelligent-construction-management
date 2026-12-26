import type { Component } from "vue";

export type JgBusinessGridRow = Record<string, string>;

export const JG_BUSINESS_SEARCH_SELECT_EDITOR = "jg-business-search-select";

export type JgBusinessGridPin = "colPinStart" | "colPinEnd";

export interface JgBusinessGridCellContext {
  model: JgBusinessGridRow;
  column: JgBusinessGridColumn;
  prop: string;
  rowIndex: number;
  colIndex: number;
}

export interface JgBusinessGridComponentTemplate {
  component: Component;
  props?: Record<string, unknown>;
}

export function createJgBusinessGridTemplate(
  component: Component,
  props?: Record<string, unknown>
): JgBusinessGridComponentTemplate {
  return { component, props };
}

export interface JgBusinessGridCellProperties {
  className?: string;
  title?: string;
  "aria-invalid"?: "true" | "false" | "grammar" | "spelling";
  "data-cell-error"?: string;
  [key: string]: string | undefined;
}

export interface JgBusinessGridColumn {
  prop: string;
  name?: string;
  size?: number;
  minSize?: number;
  maxSize?: number;
  pin?: JgBusinessGridPin;
  readonly?: boolean | ((context: JgBusinessGridCellContext) => boolean);
  editor?: string;
  businessSelectOptions?: ReadonlyArray<{ label: string; value: string }>;
  businessSelectMultiple?: boolean;
  cellTemplate?: JgBusinessGridComponentTemplate;
  columnTemplate?: JgBusinessGridComponentTemplate;
  cellProperties?: (context: JgBusinessGridCellContext) => JgBusinessGridCellProperties | undefined;
}

export interface JgBusinessGridCellEdit {
  rowIndex: number;
  prop: string;
  val: unknown;
}

export interface JgBusinessGridRangeEdit {
  data: Record<number, Partial<JgBusinessGridRow>>;
}

export interface JgBusinessGridFocus {
  rowIndex: number;
  colIndex: number;
}

export interface JgBusinessGridLiveEdit {
  rowIndex: number;
  prop: string;
  value: string;
}

export interface JgBusinessGridNormalizedRange {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

export function cloneJgBusinessGridRows(rows: readonly JgBusinessGridRow[]): JgBusinessGridRow[] {
  return rows.map((row) => ({ ...row }));
}

export function applyJgBusinessGridLiveEdit<T extends object>(
  rows: readonly T[],
  liveEdit: JgBusinessGridLiveEdit | null | undefined
): T[] {
  if (!liveEdit) return [...rows];
  if (
    !Number.isSafeInteger(liveEdit.rowIndex) ||
    liveEdit.rowIndex < 0 ||
    liveEdit.rowIndex >= rows.length ||
    !liveEdit.prop
  ) {
    return [...rows];
  }
  return rows.map((row, index) =>
    index === liveEdit.rowIndex ? ({ ...row, [liveEdit.prop]: liveEdit.value } as T) : row
  );
}

export function normalizeLivePreviewDecimalText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^-?\d+\.$/u.test(trimmed)) return trimmed.slice(0, -1);
  return trimmed;
}

function validPasteFocus(focus: JgBusinessGridFocus | null): JgBusinessGridFocus | null {
  return focus
    && Number.isSafeInteger(focus.rowIndex)
    && focus.rowIndex >= 0
    && Number.isSafeInteger(focus.colIndex)
    && focus.colIndex >= 0
    ? focus
    : null;
}

export function resolveJgBusinessGridPasteFocus(
  path: readonly EventTarget[],
  fallback: JgBusinessGridFocus | null
): JgBusinessGridFocus | null {
  for (const target of path) {
    const getAttribute = (target as { getAttribute?: (name: string) => string | null }).getAttribute;
    if (typeof getAttribute !== "function") continue;
    const row = getAttribute.call(target, "data-rgrow") ?? getAttribute.call(target, "data-jg-row");
    const column = getAttribute.call(target, "data-rgcol") ?? getAttribute.call(target, "data-jg-col");
    if (row === null || column === null) continue;
    return validPasteFocus({ rowIndex: Number(row), colIndex: Number(column) })
      ?? validPasteFocus(fallback);
  }
  return validPasteFocus(fallback);
}

export function parseJgBusinessGridClipboardText(text: string): string[][] | null {
  if (!text) return null;
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === "\t") {
      currentRow.push(field);
      field = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\n") {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
      fieldStarted = false;
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  if (fieldStarted || field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  return rows.length > 0 ? rows : null;
}

function escapeClipboardCell(value: string): string {
  if (value.includes("\t") || value.includes("\n") || value.includes("\r") || value.includes('"')) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function serializeJgBusinessGridRange(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[],
  range: JgBusinessGridNormalizedRange
): string {
  const lines: string[] = [];
  for (let r = range.minRow; r <= range.maxRow; r += 1) {
    const row = rows[r];
    if (!row) continue;
    const cells: string[] = [];
    for (let c = range.minCol; c <= range.maxCol; c += 1) {
      const col = columns[c];
      cells.push(col ? escapeClipboardCell(String(row[col.prop] ?? "")) : "");
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

function buildBlankRowShape(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[]
): JgBusinessGridRow {
  return Object.fromEntries(
    [...new Set([
      ...rows.flatMap((row) => Object.keys(row)),
      ...columns.flatMap((column) => typeof column.prop === "string" ? [column.prop] : [])
    ])].map((key) => [key, ""])
  ) as JgBusinessGridRow;
}

export function expandJgBusinessGridPaste(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[],
  focus: JgBusinessGridFocus,
  parsed: readonly (readonly string[])[]
): JgBusinessGridRow[] | null {
  if (
    !Number.isSafeInteger(focus.rowIndex)
    || focus.rowIndex < 0
    || focus.rowIndex >= rows.length
    || !Number.isSafeInteger(focus.colIndex)
    || focus.colIndex < 0
    || parsed.length === 0
    || parsed.some((row) => !Array.isArray(row))
    || focus.rowIndex + parsed.length <= rows.length
  ) {
    return null;
  }
  const widestRow = Math.max(...parsed.map((row) => row.length));
  const targetedColumns = columns.slice(focus.colIndex, focus.colIndex + widestRow);
  if (
    targetedColumns.length === 0
    || targetedColumns.some((column) => typeof column.readonly === "function")
  ) {
    return null;
  }
  const readonlyBoundary = targetedColumns.findIndex((column) => column.readonly === true);
  if (readonlyBoundary === 0) return null;

  const rowShape = buildBlankRowShape(rows, columns);
  const result = cloneJgBusinessGridRows(rows);
  while (result.length < focus.rowIndex + parsed.length) result.push({ ...rowShape });

  parsed.forEach((values, rowOffset) => {
    const rowIndex = focus.rowIndex + rowOffset;
    const patch: JgBusinessGridRow = {};
    values.forEach((value, columnOffset) => {
      if (readonlyBoundary >= 0 && columnOffset >= readonlyBoundary) return;
      const column = columns[focus.colIndex + columnOffset];
      if (!column || typeof column.prop !== "string") return;
      patch[column.prop] = value;
    });
    result[rowIndex] = { ...result[rowIndex], ...patch };
  });
  return result;
}

export function applyJgBusinessGridPaste(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[],
  focus: JgBusinessGridFocus,
  parsed: readonly (readonly string[])[],
  isEditable: (rowIndex: number, colIndex: number) => boolean,
  options: {
    expandRows?: boolean;
    selectionRange?: JgBusinessGridNormalizedRange | null;
  } = {}
): { rows: JgBusinessGridRow[]; endRow: number; endCol: number; changed: boolean } {
  if (parsed.length === 0 || focus.rowIndex < 0 || focus.colIndex < 0) {
    return { rows: cloneJgBusinessGridRows(rows), endRow: focus.rowIndex, endCol: focus.colIndex, changed: false };
  }

  // If expanding past current row count and expandRows is enabled, delegate to
  // the strict boundary-respecting expand helper first.
  if (options.expandRows && focus.rowIndex + parsed.length > rows.length) {
    const expanded = expandJgBusinessGridPaste(rows, columns, focus, parsed);
    if (expanded) {
      const widestRow = Math.max(...parsed.map((item) => item.length));
      return {
        rows: expanded,
        endRow: Math.min(expanded.length - 1, focus.rowIndex + parsed.length - 1),
        endCol: Math.min(columns.length - 1, focus.colIndex + widestRow - 1),
        changed: true
      };
    }
  }

  const result = cloneJgBusinessGridRows(rows);
  let changed = false;

  // Excel convenience: pasting a single 1x1 value while a multi-cell range is selected fills the whole selection.
  const isSingleValue = parsed.length === 1 && parsed[0]!.length === 1;
  const sel = options.selectionRange;
  if (
    isSingleValue
    && sel
    && (sel.maxRow > sel.minRow || sel.maxCol > sel.minCol)
  ) {
    const value = parsed[0]![0] ?? "";
    for (let r = sel.minRow; r <= sel.maxRow; r += 1) {
      for (let c = sel.minCol; c <= sel.maxCol; c += 1) {
        const col = columns[c];
        if (!col || !result[r] || !isEditable(r, c)) continue;
        if (result[r]![col.prop] !== value) {
          result[r]![col.prop] = value;
          changed = true;
        }
      }
    }
    return { rows: result, endRow: sel.maxRow, endCol: sel.maxCol, changed };
  }

  let endRow = focus.rowIndex;
  let endCol = focus.colIndex;
  const widestRow = Math.max(...parsed.map((item) => item.length));
  const targetedColumns = columns.slice(focus.colIndex, focus.colIndex + widestRow);
  const staticReadonlyBoundary = targetedColumns.findIndex((column) => column.readonly === true);

  for (let rowOffset = 0; rowOffset < parsed.length; rowOffset += 1) {
    const r = focus.rowIndex + rowOffset;
    if (r >= result.length) break;
    const values = parsed[rowOffset]!;
    for (let colOffset = 0; colOffset < values.length; colOffset += 1) {
      if (staticReadonlyBoundary >= 0 && colOffset >= staticReadonlyBoundary) break;
      const c = focus.colIndex + colOffset;
      const col = columns[c];
      if (!col) break;
      if (!isEditable(r, c)) continue;
      const nextVal = values[colOffset] ?? "";
      if (result[r]![col.prop] !== nextVal) {
        result[r]![col.prop] = nextVal;
        changed = true;
      }
      endRow = Math.max(endRow, r);
      endCol = Math.max(endCol, c);
    }
  }
  return { rows: result, endRow, endCol, changed };
}

export function clearJgBusinessGridRange(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[],
  range: JgBusinessGridNormalizedRange,
  isEditable: (rowIndex: number, colIndex: number) => boolean
): { rows: JgBusinessGridRow[]; changed: boolean } {
  const result = cloneJgBusinessGridRows(rows);
  let changed = false;
  for (let r = range.minRow; r <= range.maxRow; r += 1) {
    const row = result[r];
    if (!row) continue;
    for (let c = range.minCol; c <= range.maxCol; c += 1) {
      const col = columns[c];
      if (!col || !isEditable(r, c)) continue;
      if ((row[col.prop] ?? "") !== "") {
        row[col.prop] = "";
        changed = true;
      }
    }
  }
  return { rows: result, changed };
}

function resolveFillSeriesValue(sourceValues: readonly string[], targetOffset: number): string {
  if (sourceValues.length === 0) return "";
  if (sourceValues.length === 1) return sourceValues[0]!;
  // If all source values form an exact arithmetic sequence of integers, extend the sequence.
  const ints = sourceValues.map((v) => (/^-?\d+$/u.test(v.trim()) ? Number(v.trim()) : Number.NaN));
  if (ints.every((n) => Number.isSafeInteger(n))) {
    const step = ints[1]! - ints[0]!;
    let isArithmetic = true;
    for (let i = 2; i < ints.length; i += 1) {
      if (ints[i]! - ints[i - 1]! !== step) {
        isArithmetic = false;
        break;
      }
    }
    if (isArithmetic) {
      const last = ints[ints.length - 1]!;
      return String(last + step * (targetOffset + 1));
    }
  }
  const index = ((targetOffset % sourceValues.length) + sourceValues.length) % sourceValues.length;
  return sourceValues[index]!;
}

export function applyJgBusinessGridFill(
  rows: readonly JgBusinessGridRow[],
  columns: readonly JgBusinessGridColumn[],
  sourceRange: JgBusinessGridNormalizedRange,
  targetRange: JgBusinessGridNormalizedRange,
  axis: "vertical" | "horizontal",
  isEditable: (rowIndex: number, colIndex: number) => boolean
): { rows: JgBusinessGridRow[]; changed: boolean } {
  const result = cloneJgBusinessGridRows(rows);
  let changed = false;

  if (axis === "vertical") {
    const srcHeight = sourceRange.maxRow - sourceRange.minRow + 1;
    const fillingDown = targetRange.maxRow > sourceRange.maxRow;
    const startR = fillingDown ? sourceRange.maxRow + 1 : targetRange.minRow;
    const endR = fillingDown ? targetRange.maxRow : sourceRange.minRow - 1;
    for (let c = sourceRange.minCol; c <= sourceRange.maxCol; c += 1) {
      const col = columns[c];
      if (!col) continue;
      const srcValues: string[] = [];
      for (let sr = sourceRange.minRow; sr <= sourceRange.maxRow; sr += 1) {
        srcValues.push(String(rows[sr]?.[col.prop] ?? ""));
      }
      const orderedSrc = fillingDown ? srcValues : [...srcValues].reverse();
      const count = endR - startR + 1;
      for (let step = 0; step < count; step += 1) {
        const r = fillingDown ? startR + step : endR - step;
        if (!result[r] || !isEditable(r, c)) continue;
        const val = srcHeight >= 2 ? resolveFillSeriesValue(orderedSrc, step) : orderedSrc[0]!;
        if (result[r]![col.prop] !== val) {
          result[r]![col.prop] = val;
          changed = true;
        }
      }
    }
  } else {
    const srcWidth = sourceRange.maxCol - sourceRange.minCol + 1;
    const fillingRight = targetRange.maxCol > sourceRange.maxCol;
    const startC = fillingRight ? sourceRange.maxCol + 1 : targetRange.minCol;
    const endC = fillingRight ? targetRange.maxCol : sourceRange.minCol - 1;
    for (let r = sourceRange.minRow; r <= sourceRange.maxRow; r += 1) {
      if (!result[r]) continue;
      const srcValues: string[] = [];
      for (let sc = sourceRange.minCol; sc <= sourceRange.maxCol; sc += 1) {
        const scCol = columns[sc];
        srcValues.push(scCol ? String(rows[r]?.[scCol.prop] ?? "") : "");
      }
      const orderedSrc = fillingRight ? srcValues : [...srcValues].reverse();
      const count = endC - startC + 1;
      for (let step = 0; step < count; step += 1) {
        const c = fillingRight ? startC + step : endC - step;
        const col = columns[c];
        if (!col || !isEditable(r, c)) continue;
        const val = srcWidth >= 2 ? resolveFillSeriesValue(orderedSrc, step) : orderedSrc[0]!;
        if (result[r]![col.prop] !== val) {
          result[r]![col.prop] = val;
          changed = true;
        }
      }
    }
  }

  return { rows: result, changed };
}

export function applyJgBusinessGridEdit(
  rows: readonly JgBusinessGridRow[],
  detail: JgBusinessGridCellEdit | JgBusinessGridRangeEdit
): JgBusinessGridRow[] {
  if ("rowIndex" in detail) {
    return rows.map((row, index) => index === detail.rowIndex
      ? { ...row, [detail.prop]: String(detail.val ?? "") }
      : { ...row });
  }

  const candidatePatches = Object.entries(detail.data)
    .map(([index, patch]) => ({ index: Number(index), patch }))
    .filter(({ index }) => Number.isSafeInteger(index) && index >= 0);
  const maximumIndex = rows.length + candidatePatches.length - 1;
  const patches = candidatePatches
    .filter(({ index }) => index <= maximumIndex)
    .sort((left, right) => left.index - right.index);
  const result = cloneJgBusinessGridRows(rows);
  const rowShape = Object.fromEntries(
    [...new Set(rows.flatMap((row) => Object.keys(row)))].map((key) => [key, ""])
  ) as JgBusinessGridRow;
  const highestIndex = patches.at(-1)?.index;
  if (highestIndex !== undefined) {
    while (result.length <= highestIndex) result.push({ ...rowShape });
  }
  for (const { index, patch } of patches) {
    const definedPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined)
    ) as JgBusinessGridRow;
    result[index] = { ...result[index], ...definedPatch };
  }
  return result;
}
