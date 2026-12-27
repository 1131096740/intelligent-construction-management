<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties, type VNode } from "vue";
import { Input as TInput } from "tdesign-vue-next";
import JgBusinessGridSelectEditor from "./JgBusinessGridSelectEditor.vue";
import {
  applyJgBusinessGridEdit,
  applyJgBusinessGridFill,
  applyJgBusinessGridPaste,
  clearJgBusinessGridRange,
  JG_BUSINESS_SEARCH_SELECT_EDITOR,
  parseJgBusinessGridClipboardText,
  resolveJgBusinessGridPasteFocus,
  serializeJgBusinessGridRange,
  type JgBusinessGridCellProperties,
  type JgBusinessGridColumn,
  type JgBusinessGridComponentTemplate,
  type JgBusinessGridFocus,
  type JgBusinessGridLiveEdit,
  type JgBusinessGridRow
} from "./jg-business-grid.config";
import { createJgBusinessGridHistory } from "./jg-business-grid-history";
import {
  clampJgBusinessGridCoord,
  computeJgBusinessGridFillPreview,
  computeJgBusinessGridVirtualWindow,
  findNextEditableJgBusinessGridCell,
  isCellInJgBusinessGridRange,
  JG_BUSINESS_GRID_HEADER_HEIGHT,
  JG_BUSINESS_GRID_ROW_HEIGHT,
  normalizeJgBusinessGridRange
} from "./jg-business-grid-selection";

const MIN_COL_WIDTH = 64;
const MAX_COL_WIDTH = 600;
const DEFAULT_COL_WIDTH = 140;

const props = withDefaults(defineProps<{
  source: JgBusinessGridRow[];
  columns: JgBusinessGridColumn[];
  readonly?: boolean;
  minHeight?: number;
  expandPasteRows?: boolean;
  managedPaste?: boolean;
  rowSelectionKeyboard?: boolean;
}>(), {
  readonly: false,
  minHeight: 240,
  expandPasteRows: false,
  managedPaste: false,
  rowSelectionKeyboard: false
});

const emit = defineEmits<{
  "update:source": [value: JgBusinessGridRow[]];
  "focus-row": [rowIndex: number];
  "toggle-focused-row": [rowIndex: number];
  "paste-cells": [paste: { rowIndex: number; colIndex: number; cells: string[][] }];
  "editor-input": [state: { pending: boolean; edited: boolean }];
  "live-edit": [edit: JgBusinessGridLiveEdit | null];
}>();

const sectionRef = ref<HTMLElement | null>(null);
const scrollRef = ref<HTMLElement | null>(null);
const editorHostRef = ref<HTMLElement | null>(null);
const textEditorRef = ref<{
  inputRef?: HTMLInputElement | null;
  focus?: () => void;
  blur?: () => void;
} | null>(null);

const activeCell = ref<JgBusinessGridFocus | null>(null);
const selectionEnd = ref<JgBusinessGridFocus | null>(null);
const editingCell = ref<JgBusinessGridFocus | null>(null);
const editingDraft = ref("");
const editorSyncTick = ref(0);
const selectEditingDraft = ref("");
const editingInitialValue = ref("");
const editorDirty = ref(false);
const composing = ref(false);
const isPointerSelecting = ref(false);
const isFillDragging = ref(false);
const fillPointer = ref<JgBusinessGridFocus | null>(null);

const scrollTop = ref(0);
const scrollLeft = ref(0);
const viewportHeight = ref(360);
const viewportWidth = ref(0);

const resizedWidths = ref<Record<string, number>>({});
const resizingState = ref<{
  prop: string;
  startX: number;
  startWidth: number;
  min: number;
  max: number;
} | null>(null);

const history = createJgBusinessGridHistory(50);
const handledPasteEvents = new WeakSet<Event>();
let activeLiveEdit: JgBusinessGridLiveEdit | null = null;
let skipNextBlurCommit = false;
let revealFrame: number | null = null;
let resizeObserver: ResizeObserver | null = null;

function getColumnWidth(colIndex: number): number {
  const column = props.columns[colIndex];
  if (!column) return DEFAULT_COL_WIDTH;
  const custom = resizedWidths.value[column.prop];
  const min = column.minSize ?? MIN_COL_WIDTH;
  const max = column.maxSize ?? MAX_COL_WIDTH;
  const raw = custom ?? column.size ?? DEFAULT_COL_WIDTH;
  return Math.max(min, Math.min(max, raw));
}

const columnLayout = computed(() => {
  const widths: number[] = [];
  const leftOffsets: number[] = [];
  const stickyLefts: Array<number | null> = [];
  const stickyRights: Array<number | null> = [];
  let runningLeft = 0;
  let pinStartAcc = 0;
  let lastPinStartIndex = -1;
  let firstPinEndIndex = -1;

  for (let i = 0; i < props.columns.length; i += 1) {
    const col = props.columns[i]!;
    const width = getColumnWidth(i);
    widths.push(width);
    leftOffsets.push(runningLeft);
    runningLeft += width;
    if (col.pin === "colPinStart") {
      stickyLefts.push(pinStartAcc);
      pinStartAcc += width;
      lastPinStartIndex = i;
    } else {
      stickyLefts.push(null);
    }
    stickyRights.push(null);
  }

  let pinEndAcc = 0;
  for (let i = props.columns.length - 1; i >= 0; i -= 1) {
    const col = props.columns[i]!;
    if (col.pin === "colPinEnd") {
      stickyRights[i] = pinEndAcc;
      pinEndAcc += widths[i]!;
      firstPinEndIndex = i;
    }
  }

  return {
    widths,
    leftOffsets,
    stickyLefts,
    stickyRights,
    totalWidth: runningLeft,
    lastPinStartIndex,
    firstPinEndIndex
  };
});

const virtualWindow = computed(() =>
  computeJgBusinessGridVirtualWindow({
    totalRows: props.source.length,
    scrollTop: scrollTop.value,
    viewportHeight: Math.max(viewportHeight.value, props.minHeight),
    rowHeight: JG_BUSINESS_GRID_ROW_HEIGHT
  })
);

const visibleRows = computed(() => {
  const win = virtualWindow.value;
  if (win.endIndex < win.startIndex) return [];
  const result: Array<{ row: JgBusinessGridRow; rowIndex: number }> = [];
  for (let i = win.startIndex; i <= win.endIndex; i += 1) {
    const row = props.source[i];
    if (row) result.push({ row, rowIndex: i });
  }
  return result;
});

const normalizedSelection = computed(() =>
  normalizeJgBusinessGridRange(activeCell.value, selectionEnd.value)
);

const fillPreview = computed(() => {
  if (!isFillDragging.value || !normalizedSelection.value || !fillPointer.value) return null;
  return computeJgBusinessGridFillPreview(normalizedSelection.value, fillPointer.value);
});

const editingColumn = computed(() =>
  editingCell.value ? props.columns[editingCell.value.colIndex] ?? null : null
);

const isEditingSelect = computed(() =>
  Boolean(editingCell.value && editingColumn.value?.editor === JG_BUSINESS_SEARCH_SELECT_EDITOR)
);

const isEditingText = computed(() =>
  Boolean(editingCell.value && !isEditingSelect.value)
);

const overlayTargetCoord = computed(() => editingCell.value ?? activeCell.value);

const editorOverlayStyle = computed<CSSProperties>(() => {
  const coord = overlayTargetCoord.value;
  if (!coord) {
    return { top: "0px", left: "0px", width: "1px", height: "1px" };
  }
  const layout = columnLayout.value;
  const col = props.columns[coord.colIndex];
  const width = layout.widths[coord.colIndex] ?? DEFAULT_COL_WIDTH;
  const top = JG_BUSINESS_GRID_HEADER_HEIGHT + coord.rowIndex * JG_BUSINESS_GRID_ROW_HEIGHT;
  let left = layout.leftOffsets[coord.colIndex] ?? 0;

  if (col?.pin === "colPinStart") {
    const stickyLeft = layout.stickyLefts[coord.colIndex] ?? 0;
    left = stickyLeft + scrollLeft.value;
  } else if (col?.pin === "colPinEnd" && viewportWidth.value > 0) {
    const stickyRight = layout.stickyRights[coord.colIndex] ?? 0;
    left = Math.max(0, scrollLeft.value + viewportWidth.value - stickyRight - width);
  }

  if (isEditingText.value || isEditingSelect.value) {
    return {
      top: `${top}px`,
      left: `${left}px`,
      width: `${width}px`,
      height: `${JG_BUSINESS_GRID_ROW_HEIGHT}px`
    };
  }
  return {
    top: `${top}px`,
    left: `${left}px`,
    width: "1px",
    height: "1px"
  };
});

const viewportStyle = computed<CSSProperties>(() => {
  const style: CSSProperties = {
    minHeight: `${props.minHeight}px`
  };
  if (virtualWindow.value.virtualized) {
    style.maxHeight = `${Math.max(props.minHeight, 520)}px`;
  }
  return style;
});

function rowKey(row: JgBusinessGridRow, rowIndex: number): string {
  return row.clientRowKey || row.id || `row-${rowIndex}`;
}

function getTextEditorInput(): HTMLInputElement | null {
  const exposed = textEditorRef.value?.inputRef;
  if (exposed) return exposed;
  return editorHostRef.value?.querySelector<HTMLInputElement>("input") ?? null;
}

function isCellEditable(rowIndex: number, colIndex: number): boolean {
  const model = props.source[rowIndex];
  const column = props.columns[colIndex];
  if (props.readonly || !model || !column || column.cellTemplate) return false;
  return typeof column.readonly === "function"
    ? !column.readonly({ model, column, prop: column.prop, rowIndex, colIndex })
    : !column.readonly;
}

function resolveCellProps(
  row: JgBusinessGridRow,
  rowIndex: number,
  column: JgBusinessGridColumn,
  colIndex: number
): JgBusinessGridCellProperties | undefined {
  return column.cellProperties?.({ model: row, column, prop: column.prop, rowIndex, colIndex });
}

function columnCellStyle(colIndex: number): CSSProperties {
  const layout = columnLayout.value;
  const width = layout.widths[colIndex] ?? DEFAULT_COL_WIDTH;
  const style: CSSProperties = {
    width: `${width}px`,
    minWidth: `${width}px`,
    maxWidth: `${width}px`
  };
  const stickyLeft = layout.stickyLefts[colIndex];
  const stickyRight = layout.stickyRights[colIndex];
  if (stickyLeft !== null && stickyLeft !== undefined) {
    style.left = `${stickyLeft}px`;
  }
  if (stickyRight !== null && stickyRight !== undefined) {
    style.right = `${stickyRight}px`;
  }
  return style;
}

function pinClasses(colIndex: number): Record<string, boolean> {
  const col = props.columns[colIndex];
  return {
    "jg-business-grid__cell--pin-start": col?.pin === "colPinStart",
    "jg-business-grid__cell--pin-end": col?.pin === "colPinEnd",
    "jg-business-grid__cell--pin-start-edge": colIndex === columnLayout.value.lastPinStartIndex,
    "jg-business-grid__cell--pin-end-edge": colIndex === columnLayout.value.firstPinEndIndex
  };
}

function cellClassList(
  row: JgBusinessGridRow,
  rowIndex: number,
  column: JgBusinessGridColumn,
  colIndex: number
) {
  const extra = resolveCellProps(row, rowIndex, column, colIndex);
  const sel = normalizedSelection.value;
  const inRange = isCellInJgBusinessGridRange(rowIndex, colIndex, sel);
  const isMultiRange = Boolean(sel && (sel.maxRow > sel.minRow || sel.maxCol > sel.minCol));
  const isActive = activeCell.value?.rowIndex === rowIndex && activeCell.value?.colIndex === colIndex;
  const isEditing = editingCell.value?.rowIndex === rowIndex && editingCell.value?.colIndex === colIndex;
  const preview = fillPreview.value?.previewRange ?? null;
  const inFillPreview = isCellInJgBusinessGridRange(rowIndex, colIndex, preview);

  return [
    pinClasses(colIndex),
    extra?.className ?? "",
    {
      "jg-business-grid__cell--readonly": !isCellEditable(rowIndex, colIndex),
      "jg-business-grid__cell--active": isActive,
      "jg-business-grid__cell--editing": isEditing,
      "jg-business-grid__cell--in-range": inRange && isMultiRange,
      "jg-business-grid__cell--range-top": inRange && isMultiRange && rowIndex === sel?.minRow,
      "jg-business-grid__cell--range-bottom": inRange && isMultiRange && rowIndex === sel?.maxRow,
      "jg-business-grid__cell--range-left": inRange && isMultiRange && colIndex === sel?.minCol,
      "jg-business-grid__cell--range-right": inRange && isMultiRange && colIndex === sel?.maxCol,
      "jg-business-grid__cell--fill-preview": inFillPreview,
      "jg-business-grid__cell--has-error": extra?.["aria-invalid"] === "true"
    }
  ];
}

function showFillHandle(rowIndex: number, colIndex: number): boolean {
  if (props.readonly || editingCell.value) return false;
  const sel = normalizedSelection.value;
  if (!sel || rowIndex !== sel.maxRow || colIndex !== sel.maxCol) return false;
  return isCellEditable(rowIndex, colIndex)
    || (sel.maxRow > sel.minRow || sel.maxCol > sel.minCol);
}

function emitLiveEdit(next: JgBusinessGridLiveEdit | null) {
  if (
    activeLiveEdit?.rowIndex === next?.rowIndex
    && activeLiveEdit?.prop === next?.prop
    && activeLiveEdit?.value === next?.value
  ) {
    return;
  }
  activeLiveEdit = next;
  emit("live-edit", next);
}

function finishEditorInput() {
  emit("editor-input", { pending: false, edited: false });
}

function rowsEqual(a: readonly JgBusinessGridRow[], b: readonly JgBusinessGridRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
      if (left[key] !== right[key]) return false;
    }
  }
  return true;
}

function commitSourceChange(nextRows: JgBusinessGridRow[], recordHistory = true) {
  if (rowsEqual(nextRows, props.source)) return;
  if (recordHistory) {
    history.push(props.source);
  }
  emit("update:source", nextRows);
}

function syncScrollState() {
  const el = scrollRef.value;
  if (!el) return;
  scrollTop.value = el.scrollTop;
  scrollLeft.value = el.scrollLeft;
  if (el.clientHeight > 0) viewportHeight.value = el.clientHeight;
  if (el.clientWidth > 0) viewportWidth.value = el.clientWidth;
}

function ensureCellVisible(rowIndex: number, colIndex: number) {
  const el = scrollRef.value;
  const layout = columnLayout.value;
  const rowTop = rowIndex * JG_BUSINESS_GRID_ROW_HEIGHT;
  const rowBottom = rowTop + JG_BUSINESS_GRID_ROW_HEIGHT;
  const currentViewportH = Math.max(
    el?.clientHeight ? el.clientHeight - JG_BUSINESS_GRID_HEADER_HEIGHT : viewportHeight.value,
    JG_BUSINESS_GRID_ROW_HEIGHT * 2
  );

  if (rowTop < scrollTop.value) {
    scrollTop.value = rowTop;
    if (el) el.scrollTop = rowTop;
  } else if (rowBottom > scrollTop.value + currentViewportH) {
    const nextTop = Math.max(0, rowBottom - currentViewportH);
    scrollTop.value = nextTop;
    if (el) el.scrollTop = nextTop;
  }

  if (el && el.clientWidth > 0) {
    const col = props.columns[colIndex];
    if (!col?.pin) {
      const colLeft = layout.leftOffsets[colIndex] ?? 0;
      const colWidth = layout.widths[colIndex] ?? DEFAULT_COL_WIDTH;
      const colRight = colLeft + colWidth;
      const pinnedLeftWidth = layout.lastPinStartIndex >= 0
        ? (layout.stickyLefts[layout.lastPinStartIndex] ?? 0) + (layout.widths[layout.lastPinStartIndex] ?? 0)
        : 0;
      const pinnedRightWidth = layout.firstPinEndIndex >= 0
        ? (layout.stickyRights[layout.firstPinEndIndex] ?? 0) + (layout.widths[layout.firstPinEndIndex] ?? 0)
        : 0;
      const visibleLeft = el.scrollLeft + pinnedLeftWidth;
      const visibleRight = el.scrollLeft + el.clientWidth - pinnedRightWidth;
      if (colLeft < visibleLeft) {
        const nextLeft = Math.max(0, colLeft - pinnedLeftWidth);
        el.scrollLeft = nextLeft;
        scrollLeft.value = nextLeft;
      } else if (colRight > visibleRight) {
        const nextLeft = Math.max(0, colRight - (el.clientWidth - pinnedRightWidth));
        el.scrollLeft = nextLeft;
        scrollLeft.value = nextLeft;
      }
    }
  }
}

function focusProxyInput() {
  const input = getTextEditorInput();
  if (!input) return;
  if (document.activeElement !== input) {
    input.focus({ preventScroll: true });
  }
}

function clearProxyInputDom() {
  editingDraft.value = "";
  if (!composing.value) {
    editorSyncTick.value += 1;
  }
  const input = getTextEditorInput();
  if (input && input.value !== "") {
    input.value = "";
  }
}

function setActiveCell(rowIndex: number, colIndex: number, extendSelection = false) {
  const clamped = clampJgBusinessGridCoord(
    { rowIndex, colIndex },
    props.source.length,
    props.columns.length
  );
  if (!clamped) return;
  if (extendSelection && activeCell.value) {
    selectionEnd.value = clamped;
  } else {
    activeCell.value = clamped;
    selectionEnd.value = clamped;
    emit("focus-row", clamped.rowIndex);
  }
  ensureCellVisible(clamped.rowIndex, clamped.colIndex);
}

function beginEdit(
  rowIndex: number,
  colIndex: number,
  options: { clearValue?: boolean; fromTyping?: boolean; preserveDomInput?: boolean } = {}
): boolean {
  if (!isCellEditable(rowIndex, colIndex)) return false;
  const column = props.columns[colIndex]!;
  const initialVal = String(props.source[rowIndex]?.[column.prop] ?? "");
  syncScrollState();
  setActiveCell(rowIndex, colIndex, false);
  editingCell.value = { rowIndex, colIndex };
  editingInitialValue.value = initialVal;
  if (!options.preserveDomInput) {
    composing.value = false;
  }
  skipNextBlurCommit = false;

  if (column.editor === JG_BUSINESS_SEARCH_SELECT_EDITOR) {
    composing.value = false;
    selectEditingDraft.value = initialVal;
    clearProxyInputDom();
    editorDirty.value = false;
    return true;
  }

  if (options.clearValue) {
    editorDirty.value = Boolean(options.fromTyping);
    if (!options.preserveDomInput) {
      editingDraft.value = "";
      editorSyncTick.value += 1;
      const input = getTextEditorInput();
      if (input) {
        input.value = "";
      }
    }
    return true;
  }

  editingDraft.value = initialVal;
  editorSyncTick.value += 1;
  editorDirty.value = false;
  void nextTick(() => {
    if (!isEditingText.value || composing.value) return;
    const input = getTextEditorInput();
    if (!input) return;
    if (input.value !== editingDraft.value) {
      input.value = editingDraft.value;
    }
    input.focus({ preventScroll: true });
    try {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    } catch {
      // Ignore selection errors in non-standard input environments.
    }
  });
  return true;
}

function commitCellEditValue(rowIndex: number, colIndex: number, rawVal: string) {
  const column = props.columns[colIndex];
  if (!column || !isCellEditable(rowIndex, colIndex)) return;
  emitLiveEdit(null);
  const nextRows = applyJgBusinessGridEdit(props.source, {
    rowIndex,
    prop: column.prop,
    val: rawVal
  });
  commitSourceChange(nextRows, true);
}

function closeEditorAndRestoreProxy(refocusProxy = true) {
  editingCell.value = null;
  selectEditingDraft.value = "";
  composing.value = false;
  editorDirty.value = false;
  emitLiveEdit(null);
  clearProxyInputDom();
  finishEditorInput();
  if (refocusProxy) {
    void nextTick(() => {
      if (!editingCell.value) focusProxyInput();
    });
  }
}

function commitAndCloseTextEditor(refocusProxy = true) {
  if (!isEditingText.value || !editingCell.value) return;
  const { rowIndex, colIndex } = editingCell.value;
  const input = getTextEditorInput();
  const value = input ? input.value : editingDraft.value;
  const shouldCommit = editorDirty.value || value !== editingInitialValue.value;
  skipNextBlurCommit = true;
  if (shouldCommit) {
    commitCellEditValue(rowIndex, colIndex, value);
  } else {
    emitLiveEdit(null);
  }
  closeEditorAndRestoreProxy(refocusProxy);
}

function cancelEditAndRestoreProxy(refocusProxy = true) {
  if (!editingCell.value) return;
  skipNextBlurCommit = true;
  closeEditorAndRestoreProxy(refocusProxy);
}

function onSelectEditorSave(value: unknown) {
  if (!editingCell.value) return;
  const { rowIndex, colIndex } = editingCell.value;
  const column = props.columns[colIndex];
  if (!column || !isCellEditable(rowIndex, colIndex)) return;
  const options = column.businessSelectOptions ?? [];
  let textVal: string;
  if (Array.isArray(value)) {
    textVal = value
      .map((item) => {
        const key = String(item);
        return options.find((opt) => opt.value === key)?.label ?? key;
      })
      .join("、");
  } else if (value === undefined || value === null) {
    textVal = "";
  } else {
    const key = String(value);
    textVal = options.find((opt) => opt.value === key)?.label ?? key;
  }
  commitCellEditValue(rowIndex, colIndex, textVal);
}

function onSelectEditorClose(focusNext = true) {
  const current = editingCell.value;
  editingCell.value = null;
  selectEditingDraft.value = "";
  composing.value = false;
  editorDirty.value = false;
  emitLiveEdit(null);
  clearProxyInputDom();
  finishEditorInput();
  if (focusNext && current) {
    const nextCell = findNextEditableJgBusinessGridCell(
      current,
      1,
      props.source.length,
      props.columns.length,
      isCellEditable
    );
    if (nextCell) {
      setActiveCell(nextCell.rowIndex, nextCell.colIndex, false);
    }
  }
  void nextTick(() => focusProxyInput());
}

function onCellMouseDown(event: MouseEvent, rowIndex: number, colIndex: number) {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  const isInteractiveControl = Boolean(
    target?.closest("button, input, textarea, select, label, .t-checkbox, .grid-selection, .grid-row-actions")
  );
  syncScrollState();

  if (editingCell.value) {
    if (editingCell.value.rowIndex === rowIndex && editingCell.value.colIndex === colIndex) {
      return;
    }
    if (isEditingText.value) {
      commitAndCloseTextEditor(false);
    } else {
      cancelEditAndRestoreProxy(false);
    }
  }

  if (isInteractiveControl) {
    activeCell.value = { rowIndex, colIndex };
    selectionEnd.value = { rowIndex, colIndex };
    emit("focus-row", rowIndex);
    return;
  }

  event.preventDefault();
  setActiveCell(rowIndex, colIndex, event.shiftKey);
  isPointerSelecting.value = true;
  void nextTick(() => {
    if (!editingCell.value) {
      clearProxyInputDom();
      focusProxyInput();
    }
  });
}

function onCellMouseEnter(rowIndex: number, colIndex: number) {
  if (isFillDragging.value) {
    fillPointer.value = { rowIndex, colIndex };
    return;
  }
  if (isPointerSelecting.value && activeCell.value) {
    selectionEnd.value = { rowIndex, colIndex };
  }
}

function onCellDblClick(_event: MouseEvent, rowIndex: number, colIndex: number) {
  if (!isCellEditable(rowIndex, colIndex)) return;
  if (editingCell.value && (editingCell.value.rowIndex !== rowIndex || editingCell.value.colIndex !== colIndex)) {
    commitAndCloseTextEditor(false);
  }
  beginEdit(rowIndex, colIndex, { clearValue: false });
}

function startFillDrag(_event: MouseEvent, rowIndex: number, colIndex: number) {
  if (props.readonly || !normalizedSelection.value) return;
  isFillDragging.value = true;
  fillPointer.value = { rowIndex, colIndex };
}

function completeFillDrag() {
  const preview = fillPreview.value;
  const sourceRange = normalizedSelection.value;
  isFillDragging.value = false;
  fillPointer.value = null;
  if (!preview || !sourceRange || props.readonly) return;

  const { rows: nextRows, changed } = applyJgBusinessGridFill(
    props.source,
    props.columns,
    sourceRange,
    preview.targetRange,
    preview.axis,
    isCellEditable
  );
  if (changed) {
    commitSourceChange(nextRows, true);
  }
  activeCell.value = { rowIndex: preview.targetRange.minRow, colIndex: preview.targetRange.minCol };
  selectionEnd.value = { rowIndex: preview.targetRange.maxRow, colIndex: preview.targetRange.maxCol };
}

function performUndo(): boolean {
  if (props.readonly) return false;
  const previous = history.undo(props.source);
  if (!previous) return false;
  emitLiveEdit(null);
  emit("update:source", previous);
  return true;
}

function performRedo(): boolean {
  if (props.readonly) return false;
  const next = history.redo(props.source);
  if (!next) return false;
  emitLiveEdit(null);
  emit("update:source", next);
  return true;
}

function onEditorCompositionStart() {
  composing.value = true;
  if (!editingCell.value && activeCell.value) {
    const { rowIndex, colIndex } = activeCell.value;
    const col = props.columns[colIndex];
    if (col && col.editor !== JG_BUSINESS_SEARCH_SELECT_EDITOR && isCellEditable(rowIndex, colIndex)) {
      beginEdit(rowIndex, colIndex, { clearValue: true, fromTyping: true, preserveDomInput: true });
      composing.value = true;
    }
  }
  if (isEditingText.value) {
    emit("editor-input", { pending: true, edited: false });
  }
}

function onEditorCompositionEnd(event: CompositionEvent) {
  composing.value = false;
  const input = event.target instanceof HTMLInputElement ? event.target : getTextEditorInput();
  if (!input || !isEditingText.value || !editingCell.value) return;
  const value = input.value;
  editingDraft.value = value;
  editorDirty.value = true;
  const col = props.columns[editingCell.value.colIndex];
  if (col && isCellEditable(editingCell.value.rowIndex, editingCell.value.colIndex)) {
    emit("editor-input", { pending: true, edited: true });
    emitLiveEdit({ rowIndex: editingCell.value.rowIndex, prop: col.prop, value });
  }
}

function onEditorDomInput(event: Event) {
  const input = event.target instanceof HTMLInputElement ? event.target : getTextEditorInput();
  if (!input) return;
  const inputEvent = event as InputEvent;
  const isComposingEvent = composing.value
    || Boolean(inputEvent.isComposing)
    || inputEvent.inputType === "insertCompositionText";
  const value = input.value;

  if (!editingCell.value && activeCell.value) {
    const { rowIndex, colIndex } = activeCell.value;
    const col = props.columns[colIndex];
    if (col && col.editor !== JG_BUSINESS_SEARCH_SELECT_EDITOR && isCellEditable(rowIndex, colIndex)) {
      beginEdit(rowIndex, colIndex, { clearValue: true, fromTyping: true, preserveDomInput: true });
      if (isComposingEvent) {
        composing.value = true;
      }
    }
  }

  if (!isEditingText.value || !editingCell.value) return;
  editorDirty.value = true;
  if (isComposingEvent) {
    emit("editor-input", { pending: true, edited: false });
    return;
  }
  editingDraft.value = value;
  const col = props.columns[editingCell.value.colIndex];
  if (col && isCellEditable(editingCell.value.rowIndex, editingCell.value.colIndex)) {
    emit("editor-input", { pending: true, edited: true });
    emitLiveEdit({ rowIndex: editingCell.value.rowIndex, prop: col.prop, value });
  }
}

function onTInputChange(value: string | number) {
  if (!isEditingText.value || !editingCell.value || composing.value) return;
  const text = String(value ?? "");
  if (text === editingDraft.value && editorDirty.value) return;
  editingDraft.value = text;
  editorDirty.value = true;
  const col = props.columns[editingCell.value.colIndex];
  if (col && isCellEditable(editingCell.value.rowIndex, editingCell.value.colIndex)) {
    emit("editor-input", { pending: true, edited: true });
    emitLiveEdit({ rowIndex: editingCell.value.rowIndex, prop: col.prop, value: text });
  }
}

function onEditorFocusOut(event: FocusEvent) {
  const nextTarget = event.relatedTarget;
  if (nextTarget instanceof Node && editorHostRef.value?.contains(nextTarget)) return;
  composing.value = false;
  if (skipNextBlurCommit) {
    skipNextBlurCommit = false;
    return;
  }
  if (!isEditingText.value || !editingCell.value) return;
  const { rowIndex, colIndex } = editingCell.value;
  const input = getTextEditorInput();
  const value = input ? input.value : editingDraft.value;
  const shouldCommit = editorDirty.value || value !== editingInitialValue.value;
  if (shouldCommit) {
    commitCellEditValue(rowIndex, colIndex, value);
  } else {
    emitLiveEdit(null);
  }
  editingCell.value = null;
  editorDirty.value = false;
  clearProxyInputDom();
  finishEditorInput();
}

function handleNavigationKeydown(event: KeyboardEvent) {
  const current = activeCell.value;
  const key = event.key;
  const mod = event.ctrlKey || event.metaKey;

  // Undo / Redo in navigation mode (respects native input undo while editing!)
  if (mod && !event.altKey) {
    const lower = key.toLowerCase();
    const isUndo = lower === "z" && !event.shiftKey;
    const isRedo = lower === "y" || (lower === "z" && event.shiftKey);
    if (isUndo || isRedo) {
      if (current) {
        event.preventDefault();
        event.stopPropagation();
      }
      const applied = isUndo ? performUndo() : performRedo();
      if (applied && !current) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    return;
  }

  if (!current) {
    if (props.source.length > 0 && props.columns.length > 0 && key.startsWith("Arrow")) {
      event.preventDefault();
      setActiveCell(0, 0, false);
    }
    return;
  }

  // Shift + Space toggles focused row selection
  if (props.rowSelectionKeyboard && !props.readonly && event.shiftKey && key === " ") {
    event.preventDefault();
    event.stopPropagation();
    emit("toggle-focused-row", current.rowIndex);
    return;
  }

  // Arrow navigation & Shift + Arrow range selection
  if (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight") {
    event.preventDefault();
    event.stopPropagation();
    const base = event.shiftKey ? (selectionEnd.value ?? current) : current;
    const dRow = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
    const dCol = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    setActiveCell(base.rowIndex + dRow, base.colIndex + dCol, event.shiftKey);
    return;
  }

  if (key === "Home" || key === "End") {
    event.preventDefault();
    event.stopPropagation();
    const targetCol = key === "Home" ? 0 : props.columns.length - 1;
    setActiveCell(current.rowIndex, targetCol, event.shiftKey);
    return;
  }

  // Tab / Shift+Tab navigates to next/previous editable cell
  if (key === "Tab") {
    const direction: -1 | 1 = event.shiftKey ? -1 : 1;
    const nextCell = findNextEditableJgBusinessGridCell(
      current,
      direction,
      props.source.length,
      props.columns.length,
      isCellEditable
    );
    if (nextCell) {
      event.preventDefault();
      event.stopPropagation();
      setActiveCell(nextCell.rowIndex, nextCell.colIndex, false);
    }
    return;
  }

  // Enter / F2 opens edit mode keeping existing text
  if (key === "Enter" || key === "F2") {
    event.preventDefault();
    event.stopPropagation();
    if (isCellEditable(current.rowIndex, current.colIndex)) {
      beginEdit(current.rowIndex, current.colIndex, { clearValue: false });
    }
    return;
  }

  // Delete / Backspace clears all editable cells in selected range in one atomic undo step
  if (key === "Delete" || key === "Backspace") {
    if (props.readonly || !normalizedSelection.value) return;
    event.preventDefault();
    event.stopPropagation();
    const { rows: nextRows, changed } = clearJgBusinessGridRange(
      props.source,
      props.columns,
      normalizedSelection.value,
      isCellEditable
    );
    if (changed) {
      commitSourceChange(nextRows, true);
    }
    return;
  }

  // Escape collapses multi-cell selection back to active cell
  if (key === "Escape") {
    if (selectionEnd.value && (selectionEnd.value.rowIndex !== current.rowIndex || selectionEnd.value.colIndex !== current.colIndex)) {
      event.preventDefault();
      selectionEnd.value = { ...current };
    }
    return;
  }

  // Direct typing or IME trigger on editable cell
  const isImeTrigger = event.isComposing || key === "Process" || event.keyCode === 229;
  const isPrintableKey = key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
  if ((isImeTrigger || isPrintableKey) && isCellEditable(current.rowIndex, current.colIndex)) {
    const col = props.columns[current.colIndex]!;
    if (col.editor === JG_BUSINESS_SEARCH_SELECT_EDITOR) {
      event.preventDefault();
      beginEdit(current.rowIndex, current.colIndex, { clearValue: false });
      return;
    }
    beginEdit(current.rowIndex, current.colIndex, {
      clearValue: true,
      fromTyping: true,
      preserveDomInput: isImeTrigger
    });
    if (isImeTrigger) {
      composing.value = true;
      emit("editor-input", { pending: true, edited: false });
    }
    // Do NOT preventDefault — allow the keystroke/IME to land directly in the focused input!
  }
}

function handleEditingKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) {
    event.stopPropagation();
    return;
  }
  if (!isEditingText.value || !editingCell.value) return;
  const key = event.key;
  if (key !== "Enter" && key !== "Tab" && key !== "Escape") return;

  event.preventDefault();
  event.stopPropagation();

  const current = { ...editingCell.value };
  if (key === "Escape") {
    cancelEditAndRestoreProxy(true);
    return;
  }

  const input = getTextEditorInput();
  const value = input ? input.value : editingDraft.value;
  const shouldCommit = editorDirty.value || value !== editingInitialValue.value;
  skipNextBlurCommit = true;
  if (shouldCommit) {
    commitCellEditValue(current.rowIndex, current.colIndex, value);
  } else {
    emitLiveEdit(null);
  }

  let nextCoord: JgBusinessGridFocus | null = null;
  if (key === "Enter") {
    const targetRow = current.rowIndex + (event.shiftKey ? -1 : 1);
    if (isCellEditable(targetRow, current.colIndex)) {
      nextCoord = { rowIndex: targetRow, colIndex: current.colIndex };
    }
  } else if (key === "Tab") {
    nextCoord = findNextEditableJgBusinessGridCell(
      current,
      event.shiftKey ? -1 : 1,
      props.source.length,
      props.columns.length,
      isCellEditable
    );
  }

  editingCell.value = null;
  composing.value = false;
  editorDirty.value = false;
  clearProxyInputDom();
  finishEditorInput();

  if (nextCoord) {
    beginEdit(nextCoord.rowIndex, nextCoord.colIndex, { clearValue: false });
  } else {
    setActiveCell(current.rowIndex, current.colIndex, false);
    void nextTick(() => focusProxyInput());
  }
}

function onProxyOrEditorKeydown(event: KeyboardEvent) {
  if (editingCell.value) {
    handleEditingKeydown(event);
  } else {
    handleNavigationKeydown(event);
  }
}

function onViewportKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (target && editorHostRef.value?.contains(target)) return;
  if (target?.closest(".jg-business-grid-select-editor, .grid-selection, .grid-row-actions")) return;
  if (editingCell.value) {
    handleEditingKeydown(event);
  } else {
    handleNavigationKeydown(event);
  }
}

function onCopy(event: ClipboardEvent) {
  if (editingCell.value) return;
  const range = normalizedSelection.value;
  if (!range) return;
  const tsv = serializeJgBusinessGridRange(props.source, props.columns, range);
  event.preventDefault();
  event.clipboardData?.setData("text/plain", tsv);
}

function handlePasteEvent(event: ClipboardEvent) {
  if (handledPasteEvents.has(event)) return;
  if (props.readonly || composing.value) return;
  const rawText = event.clipboardData?.getData("text/plain") ?? "";
  const parsed = parseJgBusinessGridClipboardText(rawText);
  if (!parsed) return;

  const isMultiCell = parsed.length > 1 || parsed.some((row) => row.length > 1);
  // While actively typing inside a text input, allow native single-cell paste into the input text.
  if (isEditingText.value && !isMultiCell) return;

  const sel = normalizedSelection.value;
  const focus = sel
    ? { rowIndex: sel.minRow, colIndex: sel.minCol }
    : (activeCell.value
      ?? resolveJgBusinessGridPasteFocus(
        typeof event.composedPath === "function" ? event.composedPath() : [],
        activeCell.value
      ));
  if (!focus) return;

  handledPasteEvents.add(event);

  if (props.managedPaste && isMultiCell) {
    event.preventDefault();
    event.stopPropagation();
    if (editingCell.value) {
      skipNextBlurCommit = true;
      closeEditorAndRestoreProxy(false);
    }
    emitLiveEdit(null);
    emit("paste-cells", { ...focus, cells: parsed });
    finishEditorInput();
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  if (editingCell.value) {
    skipNextBlurCommit = true;
    closeEditorAndRestoreProxy(false);
  }

  const applied = applyJgBusinessGridPaste(
    props.source,
    props.columns,
    focus,
    parsed,
    isCellEditable,
    {
      expandRows: props.expandPasteRows,
      selectionRange: normalizedSelection.value
    }
  );
  if (applied.changed) {
    commitSourceChange(applied.rows, true);
  }
  activeCell.value = { ...focus };
  selectionEnd.value = { rowIndex: applied.endRow, colIndex: applied.endCol };
  void nextTick(() => focusProxyInput());
}

function onPaste(event: ClipboardEvent) {
  handlePasteEvent(event);
}

function onDocumentPaste(event: ClipboardEvent) {
  if (handledPasteEvents.has(event)) return;
  const active = document.activeElement;
  if (!active || !sectionRef.value?.contains(active)) return;
  handlePasteEvent(event);
}

function onDocumentMouseDown(event: MouseEvent) {
  if (!isEditingSelect.value) return;
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  if (typeof target?.closest === "function") {
    if (target.closest(".jg-business-grid__editor--select, .t-popup, .t-select__dropdown, .t-select-option")) {
      return;
    }
  }
  selectEditingDraft.value = "";
  cancelEditAndRestoreProxy(false);
}

// Column width drag resizing
function startColumnResize(event: MouseEvent | PointerEvent, colIndex: number) {
  const column = props.columns[colIndex];
  if (!column) return;
  resizingState.value = {
    prop: column.prop,
    startX: event.clientX,
    startWidth: getColumnWidth(colIndex),
    min: column.minSize ?? MIN_COL_WIDTH,
    max: column.maxSize ?? MAX_COL_WIDTH
  };
}

function onWindowPointerMove(event: MouseEvent | PointerEvent) {
  const state = resizingState.value;
  if (!state) return;
  const delta = event.clientX - state.startX;
  const nextWidth = Math.max(state.min, Math.min(state.max, Math.round(state.startWidth + delta)));
  resizedWidths.value = {
    ...resizedWidths.value,
    [state.prop]: nextWidth
  };
}

function onWindowMouseUp() {
  if (resizingState.value) {
    resizingState.value = null;
  }
  if (isPointerSelecting.value) {
    isPointerSelecting.value = false;
  }
  if (isFillDragging.value) {
    completeFillDrag();
  }
}

function onViewportScroll() {
  syncScrollState();
}

function revealActiveEditor() {
  if (revealFrame !== null) cancelAnimationFrame(revealFrame);
  revealFrame = requestAnimationFrame(() => {
    revealFrame = null;
    const active = document.activeElement;
    if (active instanceof HTMLElement && sectionRef.value?.contains(active) && editingCell.value) {
      active.scrollIntoView({ block: props.managedPaste ? "center" : "nearest", inline: "nearest" });
    }
  });
}

// Clamp selection if source rows or columns shrink externally
watch(
  () => [props.source.length, props.columns.length] as const,
  ([rowLen, colLen]) => {
    if (rowLen === 0 || colLen === 0) {
      activeCell.value = null;
      selectionEnd.value = null;
      if (editingCell.value) {
        skipNextBlurCommit = true;
        closeEditorAndRestoreProxy(false);
      }
      return;
    }
    if (activeCell.value) {
      activeCell.value = clampJgBusinessGridCoord(activeCell.value, rowLen, colLen);
    }
    if (selectionEnd.value) {
      selectionEnd.value = clampJgBusinessGridCoord(selectionEnd.value, rowLen, colLen);
    }
    if (
      editingCell.value
      && (editingCell.value.rowIndex >= rowLen || editingCell.value.colIndex >= colLen)
    ) {
      skipNextBlurCommit = true;
      closeEditorAndRestoreProxy(false);
    }
  }
);

onMounted(() => {
  syncScrollState();
  window.addEventListener("mousemove", onWindowPointerMove);
  window.addEventListener("mouseup", onWindowMouseUp);
  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerup", onWindowMouseUp);
  window.addEventListener("resize", revealActiveEditor);
  window.visualViewport?.addEventListener("resize", revealActiveEditor);
  document.addEventListener("paste", onDocumentPaste);
  document.addEventListener("mousedown", onDocumentMouseDown, true);
  if (typeof ResizeObserver !== "undefined" && scrollRef.value) {
    resizeObserver = new ResizeObserver(() => syncScrollState());
    resizeObserver.observe(scrollRef.value);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("mousemove", onWindowPointerMove);
  window.removeEventListener("mouseup", onWindowMouseUp);
  window.removeEventListener("pointermove", onWindowPointerMove);
  window.removeEventListener("pointerup", onWindowMouseUp);
  window.removeEventListener("resize", revealActiveEditor);
  window.visualViewport?.removeEventListener("resize", revealActiveEditor);
  document.removeEventListener("paste", onDocumentPaste);
  document.removeEventListener("mousedown", onDocumentMouseDown, true);
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (revealFrame !== null) cancelAnimationFrame(revealFrame);
});

async function focusCell(
  rowIndex: number,
  columnProp: string,
  expectedClientKey?: string,
  edit = false
): Promise<boolean> {
  const colIndex = props.columns.findIndex((column) => column.prop === columnProp);
  if (
    colIndex < 0
    || !Number.isInteger(rowIndex)
    || rowIndex < 0
    || rowIndex >= props.source.length
  ) {
    return false;
  }
  if (expectedClientKey && props.source[rowIndex]?.clientRowKey !== expectedClientKey) {
    return false;
  }
  if (edit && !isCellEditable(rowIndex, colIndex)) {
    return false;
  }

  if (editingCell.value) {
    if (isEditingText.value) {
      commitAndCloseTextEditor(false);
    } else {
      cancelEditAndRestoreProxy(false);
    }
  }

  setActiveCell(rowIndex, colIndex, false);
  await nextTick();
  if (expectedClientKey && props.source[rowIndex]?.clientRowKey !== expectedClientKey) {
    return false;
  }

  if (edit) {
    const opened = beginEdit(rowIndex, colIndex, { clearValue: false });
    await nextTick();
    return opened;
  }

  clearProxyInputDom();
  focusProxyInput();
  return true;
}

async function editCell(
  rowIndex: number,
  columnProp: string,
  expectedClientKey?: string
): Promise<boolean> {
  const colIndex = props.columns.findIndex((column) => column.prop === columnProp);
  if (!isCellEditable(rowIndex, colIndex)) return false;
  return focusCell(rowIndex, columnProp, expectedClientKey, true);
}

async function commitActiveEdit(): Promise<void> {
  if (isEditingText.value && editingCell.value) {
    commitAndCloseTextEditor(false);
  } else if (editingCell.value) {
    cancelEditAndRestoreProxy(false);
  }
  composing.value = false;
  emitLiveEdit(null);
  finishEditorInput();
  await nextTick();
}

function renderColumnTemplate(template: JgBusinessGridComponentTemplate): VNode {
  return h(template.component, template.props ?? {});
}

function renderCellTemplate(
  template: JgBusinessGridComponentTemplate,
  row: JgBusinessGridRow,
  rowIndex: number,
  colIndex: number
): VNode {
  return h(template.component, {
    ...(template.props ?? {}),
    model: row,
    rowIndex,
    colIndex
  });
}

function stopOverlayPointerPropagation() {
  // Pointer propagation is stopped via the `.stop` modifier on editor overlays.
}

defineExpose({
  focusCell,
  editCell,
  commitActiveEdit,
  clipboardAnchor: () => activeCell.value,
  undo: performUndo,
  redo: performRedo
});
</script>

<template>
  <section
    ref="sectionRef"
    class="jg-business-grid"
    :class="{
      'jg-business-grid--readonly': readonly,
      'jg-business-grid--selecting': isPointerSelecting,
      'jg-business-grid--filling': isFillDragging,
      'jg-business-grid--resizing': Boolean(resizingState)
    }"
    :style="{ minHeight: `${minHeight}px` }"
    :aria-readonly="readonly"
    data-jg-grid="true"
    @paste.capture="onPaste"
    @copy.capture="onCopy"
  >
    <div
      ref="scrollRef"
      class="jg-business-grid__viewport"
      role="grid"
      :aria-rowcount="source.length"
      :aria-colcount="columns.length"
      :aria-readonly="readonly"
      :style="viewportStyle"
      tabindex="0"
      @scroll="onViewportScroll"
      @keydown="onViewportKeydown"
    >
      <div
        class="jg-business-grid__canvas"
        :style="{ width: `${columnLayout.totalWidth}px` }"
      >
        <div
          class="jg-business-grid__header"
          role="rowgroup"
        >
          <div
            class="jg-business-grid__row jg-business-grid__row--header"
            role="row"
          >
            <div
              v-for="(column, colIndex) in columns"
              :key="column.prop"
              class="jg-business-grid__header-cell"
              :class="[
                pinClasses(colIndex),
                { 'jg-business-grid__header-cell--active': activeCell?.colIndex === colIndex }
              ]"
              :style="columnCellStyle(colIndex)"
              role="columnheader"
              :aria-colindex="colIndex + 1"
              :data-rgcol="colIndex"
              :data-jg-col="colIndex"
              :data-jg-prop="column.prop"
              :data-jg-pin="column.pin ?? 'none'"
            >
              <component
                :is="renderColumnTemplate(column.columnTemplate)"
                v-if="column.columnTemplate"
              />
              <span
                v-else
                class="jg-business-grid__header-label"
              >{{ column.name ?? column.prop }}</span>
              <span
                class="jg-business-grid__resize-handle"
                data-jg-resize-handle="true"
                :aria-label="`调整${column.name ?? column.prop}列宽`"
                @mousedown.stop.prevent="startColumnResize($event, colIndex)"
              />
            </div>
          </div>
        </div>

        <div
          class="jg-business-grid__body"
          role="rowgroup"
          :data-jg-virtualized="virtualWindow.virtualized ? 'true' : 'false'"
        >
          <div
            v-if="virtualWindow.virtualized && virtualWindow.topSpacerHeight > 0"
            class="jg-business-grid__spacer"
            :style="{ height: `${virtualWindow.topSpacerHeight}px` }"
            aria-hidden="true"
          />

          <div
            v-for="item in visibleRows"
            :key="rowKey(item.row, item.rowIndex)"
            class="jg-business-grid__row"
            :class="{
              'jg-business-grid__row--even': item.rowIndex % 2 === 1,
              'jg-business-grid__row--active': activeCell?.rowIndex === item.rowIndex
            }"
            role="row"
            :aria-rowindex="item.rowIndex + 1"
            :data-jg-row="item.rowIndex"
          >
            <div
              v-for="(column, colIndex) in columns"
              :key="column.prop"
              class="jg-business-grid__cell"
              :class="cellClassList(item.row, item.rowIndex, column, colIndex)"
              :style="columnCellStyle(colIndex)"
              role="gridcell"
              :aria-colindex="colIndex + 1"
              :aria-readonly="!isCellEditable(item.rowIndex, colIndex)"
              :aria-selected="
                isCellInJgBusinessGridRange(item.rowIndex, colIndex, normalizedSelection)
                  || (activeCell?.rowIndex === item.rowIndex && activeCell?.colIndex === colIndex)
              "
              :aria-invalid="resolveCellProps(item.row, item.rowIndex, column, colIndex)?.['aria-invalid']"
              :data-rgrow="item.rowIndex"
              :data-rgcol="colIndex"
              :data-jg-row="item.rowIndex"
              :data-jg-col="colIndex"
              :data-jg-prop="column.prop"
              :data-cell-error="resolveCellProps(item.row, item.rowIndex, column, colIndex)?.['data-cell-error']"
              :title="resolveCellProps(item.row, item.rowIndex, column, colIndex)?.title"
              @mousedown="onCellMouseDown($event, item.rowIndex, colIndex)"
              @mouseenter="onCellMouseEnter(item.rowIndex, colIndex)"
              @dblclick="onCellDblClick($event, item.rowIndex, colIndex)"
            >
              <component
                :is="renderCellTemplate(column.cellTemplate, item.row, item.rowIndex, colIndex)"
                v-if="column.cellTemplate"
              />
              <span
                v-else
                class="jg-business-grid__cell-text"
              >{{ item.row[column.prop] ?? "" }}</span>

              <span
                v-if="showFillHandle(item.rowIndex, colIndex)"
                class="jg-business-grid__fill-handle"
                data-jg-fill-handle="true"
                title="拖动填充"
                @mousedown.stop.prevent="startFillDrag($event, item.rowIndex, colIndex)"
              />
            </div>
          </div>

          <div
            v-if="virtualWindow.virtualized && virtualWindow.bottomSpacerHeight > 0"
            class="jg-business-grid__spacer"
            :style="{ height: `${virtualWindow.bottomSpacerHeight}px` }"
            aria-hidden="true"
          />
        </div>

        <!-- Persistent Text Editor & IME Focus Proxy Overlay (never remounted mid-IME!) -->
        <div
          v-if="!readonly"
          ref="editorHostRef"
          :class="isEditingText
            ? 'jg-business-grid__editor jg-business-grid__editor--active'
            : 'jg-business-grid__editor-proxy'"
          :style="editorOverlayStyle"
          :data-jg-editor="isEditingText ? 'true' : undefined"
          :data-jg-edit-row="isEditingText && editingCell ? editingCell.rowIndex : undefined"
          :data-jg-edit-prop="isEditingText && editingColumn ? editingColumn.prop : undefined"
          @keydown.capture="onProxyOrEditorKeydown"
          @input.capture="onEditorDomInput"
          @compositionstart.capture="onEditorCompositionStart"
          @compositionend.capture="onEditorCompositionEnd"
          @focusout="onEditorFocusOut"
          @mousedown.stop="stopOverlayPointerPropagation"
          @dblclick.stop="stopOverlayPointerPropagation"
        >
          <TInput
            ref="textEditorRef"
            v-memo="[editingDraft, editorSyncTick]"
            class="jg-business-grid__text-input"
            aria-label="表格单元格输入"
            borderless
            size="small"
            :value="editingDraft"
            @change="onTInputChange"
          />
        </div>

        <!-- Searchable Select Editor Overlay -->
        <div
          v-if="isEditingSelect && editingColumn && editingCell"
          class="jg-business-grid__editor jg-business-grid__editor--select"
          :style="editorOverlayStyle"
          data-jg-editor="true"
          :data-jg-edit-row="editingCell.rowIndex"
          :data-jg-edit-prop="editingColumn.prop"
          @mousedown.stop="stopOverlayPointerPropagation"
          @dblclick.stop="stopOverlayPointerPropagation"
        >
          <JgBusinessGridSelectEditor
            :val="selectEditingDraft"
            :column="editingColumn"
            :save="onSelectEditorSave"
            :close="onSelectEditorClose"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.jg-business-grid {
  position: relative;
  min-width: 0;
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.jg-business-grid--selecting,
.jg-business-grid--filling,
.jg-business-grid--resizing {
  user-select: none;
}

.jg-business-grid--resizing {
  cursor: col-resize;
}

.jg-business-grid--filling {
  cursor: crosshair;
}

.jg-business-grid__viewport {
  position: relative;
  isolation: isolate;
  width: 100%;
  height: 100%;
  overflow: auto;
  outline: none;
}

.jg-business-grid__canvas {
  position: relative;
  min-width: 100%;
}

.jg-business-grid__header {
  position: sticky;
  top: 0;
  z-index: 3;
  box-sizing: border-box;
  height: 40px;
  background: var(--jg-color-bg-muted);
}

.jg-business-grid__body {
  position: relative;
}

.jg-business-grid__row {
  box-sizing: border-box;
  display: flex;
  align-items: stretch;
  height: 40px;
  min-height: 40px;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-panel);
}

.jg-business-grid__row--header {
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.jg-business-grid__row--even {
  background: var(--jg-color-bg-zebra);
}

.jg-business-grid__row:not(.jg-business-grid__row--header):hover {
  background: var(--jg-color-bg-table-hover);
}

.jg-business-grid__header-cell,
.jg-business-grid__cell {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: 100%;
  padding: 0 var(--jg-space-sm);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: inherit;
  min-width: 0;
}

.jg-business-grid__header-cell {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
  border-right-color: var(--jg-color-border);
  white-space: nowrap;
  word-break: keep-all;
}

.jg-business-grid__header-cell--active {
  color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.jg-business-grid__header-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jg-business-grid__resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 2;
}

.jg-business-grid__resize-handle:hover {
  background: var(--jg-color-brand);
  opacity: 0.35;
}

.jg-business-grid__cell--pin-start,
.jg-business-grid__cell--pin-end {
  position: sticky;
  z-index: 2;
}

.jg-business-grid__header-cell.jg-business-grid__cell--pin-start,
.jg-business-grid__header-cell.jg-business-grid__cell--pin-end {
  z-index: 4;
}

.jg-business-grid__cell--pin-start-edge {
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  box-shadow: var(--jg-shadow-pin-edge);
}

.jg-business-grid__cell--pin-end-edge {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  box-shadow: var(--jg-shadow-pin-edge);
}

.jg-business-grid__cell {
  cursor: cell;
  font-variant-numeric: tabular-nums lining-nums;
  transition: background-color var(--jg-transition-fast);
}

.jg-business-grid__cell--readonly {
  cursor: default;
  color: var(--jg-color-text-secondary);
}

.jg-business-grid__cell-text {
  display: block;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-business-grid__cell--in-range {
  background: var(--jg-color-bg-brand-soft);
}

.jg-business-grid__cell--range-top {
  border-top: var(--jg-border-width-base) solid var(--jg-color-brand);
}

.jg-business-grid__cell--range-bottom {
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-brand);
}

.jg-business-grid__cell--range-left {
  border-left: var(--jg-border-width-base) solid var(--jg-color-brand);
}

.jg-business-grid__cell--range-right {
  border-right: var(--jg-border-width-base) solid var(--jg-color-brand);
}

.jg-business-grid__cell--active {
  z-index: 2;
  outline: var(--jg-border-width-accent) solid var(--jg-color-brand);
  outline-offset: calc(-1 * var(--jg-border-width-accent));
}

.jg-business-grid__cell--pin-start.jg-business-grid__cell--active,
.jg-business-grid__cell--pin-end.jg-business-grid__cell--active {
  z-index: 3;
}

.jg-business-grid__cell--fill-preview {
  background: var(--jg-color-bg-table-hover);
  outline: var(--jg-border-width-base) dashed var(--jg-color-brand);
  outline-offset: calc(-1 * var(--jg-border-width-base));
}

.jg-business-grid__cell--has-error {
  outline: var(--jg-border-width-base) solid var(--jg-color-danger);
  outline-offset: calc(-1 * var(--jg-border-width-base));
  background: var(--jg-color-bg-danger-soft);
}

.jg-business-grid__fill-handle {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 7px;
  height: 7px;
  background: var(--jg-color-brand);
  border: var(--jg-border-width-base) solid var(--jg-color-bg-panel);
  cursor: crosshair;
  z-index: 5;
  box-sizing: border-box;
}

.jg-business-grid__editor-proxy {
  position: absolute;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 1;
}

.jg-business-grid__editor {
  position: absolute;
  z-index: 6;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  background: var(--jg-color-bg-panel);
  outline: var(--jg-border-width-accent) solid var(--jg-color-brand);
  outline-offset: calc(-1 * var(--jg-border-width-accent));
  box-shadow: var(--jg-shadow-popover);
}

.jg-business-grid__editor--active {
  padding: 0 var(--jg-space-xs);
}

.jg-business-grid__editor--select {
  padding: 0;
}

.jg-business-grid__text-input {
  width: 100%;
  min-width: 0;
}

.jg-business-grid__text-input :deep(.t-input) {
  height: 36px;
  padding: 0 var(--jg-space-xs);
  background: transparent;
  box-shadow: none;
}

.jg-business-grid__text-input :deep(.t-input__inner) {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-variant-numeric: tabular-nums lining-nums;
}

@media (max-width: 767px) {
  .jg-business-grid__text-input :deep(.t-input__inner) {
    font-size: var(--jg-font-size-card-title);
  }
}

.jg-business-grid__spacer {
  width: 100%;
  pointer-events: none;
}
</style>
