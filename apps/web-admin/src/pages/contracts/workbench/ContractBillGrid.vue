<script lang="ts">
export function advanceContractBillErrorCursor<T extends {
  clientRowKey: string;
  field: string;
}>(
  currentIndex: number,
  previousSignature: string,
  errors: readonly T[]
) {
  const signature = JSON.stringify(
    errors.map((error) => [error.clientRowKey, error.field])
  );
  if (!errors.length) {
    return { error: null, nextIndex: 0, signature };
  }
  const index = signature === previousSignature
    ? currentIndex % errors.length
    : 0;
  return {
    error: errors[index]!,
    nextIndex: (index + 1) % errors.length,
    signature
  };
}
</script>

<script setup lang="ts">
import { formatApiErrorMessage } from "../../../api/error-message";
import { VGridVueTemplate, type ColumnRegular } from "@revolist/vue3-datagrid";
import {
  isContractBillCustomColumn,
  normalizeContractBillBoolean
} from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import JgBusinessGrid from "../../../components/JgBusinessGrid.vue";
import JgBusinessGridRowActionsCell from "../../../components/JgBusinessGridRowActionsCell.vue";
import JgBusinessGridSelectionCell from "../../../components/JgBusinessGridSelectionCell.vue";
import {
  JG_BUSINESS_SEARCH_SELECT_EDITOR,
  parseJgBusinessGridClipboardText,
  type JgBusinessGridRow
} from "../../../components/jg-business-grid.config";
import {
  billColumns,
  inheritedTaxRateText,
  type WorkbenchBill,
  type WorkbenchBillColumn
} from "./contract-bill-editor";
import type {
  ContractBillCandidateRow,
  ContractBillCellError
} from "./contract-bill-grid";
import {
  addBillCandidateRow,
  previewBillRowGross,
  rowHasRemainderCancellationCapability,
  netUnitPriceDetail,
  netUnitPriceDisplay
} from "./contract-bill-grid";

const props = defineProps<{
  bill: WorkbenchBill;
  rows: ContractBillCandidateRow[];
  errors: ContractBillCellError[];
  readonly: boolean;
  selectedKeys?: string[];
  presentation?: "grid" | "cards";
  compact?: boolean;
}>();

const emit = defineEmits<{
  "update:rows": [rows: ContractBillCandidateRow[]];
  "update:presentation": [presentation: "grid" | "cards"];
  "temporary-values": [count: number];
  "editor-input": [state: { pending: boolean; edited: boolean }];
  "copy-row": [rowIndex: number];
  "delete-row": [rowIndex: number];
  "move-row": [rowIndex: number, offset: -1 | 1];
  "select-row": [clientRowKey: string];
  "toggle-selection": [clientRowKey: string | null, shift: boolean];
  "select-rows": [all: boolean];
}>();
const businessGridRef = ref<InstanceType<typeof JgBusinessGrid> | null>(null);
const clipboardMessage = ref("");

interface EditableColumn extends WorkbenchBillColumn {
  size: number;
}

const coreColumns: EditableColumn[] = [
  { key: "itemCode", label: "编码", size: 120 },
  { key: "itemName", label: "名称", required: true, size: 180 },
  { key: "specification", label: "规格型号", size: 150 },
  { key: "unit", label: "单位", required: true, size: 96 },
  { key: "quantity", label: "数量", required: true, size: 120 },
  { key: "unitPrice", label: "含税单价", required: true, size: 140 },
  { key: "taxExclusiveUnitPrice", label: "不含税单价", size: 140 },
  { key: "taxRateSource", label: "税率来源", size: 140 },
  { key: "taxRatePercent", label: "税率（%）", required: true, size: 120 },
  { key: "isProvisional", label: "暂定项", size: 96 },
  { key: "settlementBasis", label: "结算依据", size: 180 }
];

const taxRateSourceOptions = [
  { label: "使用合同税率", value: "version_default" },
  { label: "使用例外税率", value: "row_override" }
];
const customBooleanOptions = [
  { label: "未设置", value: "" },
  { label: "是", value: "true" },
  { label: "否", value: "false" }
];

const isMobile = ref(
  typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches
);
const mobileCards = ref(props.presentation === "cards");
watch(() => props.presentation, value => { if (value !== undefined) mobileCards.value = value === "cards"; });
function togglePresentation() {
  mobileCards.value = !mobileCards.value;
  emit("update:presentation", mobileCards.value ? "cards" : "grid");
}
const nextErrorIndex = ref(0);
const errorListSignature = ref("");
const editorErrors = ref<ContractBillCellError[]>([]);
interface TemporaryPasteCell { row: number; column: string; value: string }
const temporaryPasteCells = shallowRef<TemporaryPasteCell[]>([]);
const lastPaste = shallowRef<{
  beforeRows: Map<string, ContractBillCandidateRow>;
  afterRows: Map<string, ContractBillCandidateRow>;
  laterEdits: Map<string, Set<string>>;
  affectedErrorCells: Set<string>;
  editorErrors: ContractBillCellError[];
  temporaryCells: TemporaryPasteCell[];
} | null>(null);
watch(() => temporaryPasteCells.value.length, count => emit("temporary-values", count));
let mobileQuery: MediaQueryList | null = null;

const configuredColumns = computed(() => billColumns(props.bill));
const customColumns = computed<EditableColumn[]>(() =>
  configuredColumns.value
    .filter((column) => isContractBillCustomColumn(column.key))
    .map((column) => ({ ...column, size: 160 }))
);

const resolvedCoreColumns = computed(() => coreColumns.map((column) => {
  const configured = configuredColumns.value.find((candidate) => candidate.key === column.key);
  const resolved = configured ? { ...column, label: configured.label, required: configured.required } : column;
  return column.key === "unitPrice" && props.bill.pricingMode === "tax_exclusive" ? { ...resolved, label: "不含税单价" } : resolved;
}));
const quantityColumn = computed(() =>
  resolvedCoreColumns.value.find((column) => column.key === "quantity") ?? coreColumns[4]!
);
const editableColumns = computed(() => [...resolvedCoreColumns.value.filter(column => props.bill.pricingMode !== "tax_exclusive" || column.key !== "taxExclusiveUnitPrice"), ...customColumns.value]);
const displayErrors = computed(() =>
  Array.from(
    new Map(
      [...props.errors, ...editorErrors.value].map((issue) => [
        cellKey(issue.clientRowKey, issue.field),
        { ...issue, message: formatApiErrorMessage(issue.message, 0, "请核对清单明细") }
      ])
    ).values()
  )
);
const errorLookup = computed(() =>
  new Map(displayErrors.value.map((error) => [cellKey(error.clientRowKey, error.field), error]))
);
const gridRows = computed<JgBusinessGridRow[]>((previous) => {
  const next = props.rows.map(toGridRow);
  return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
});
const columns = computed<ColumnRegular[]>(() =>
  [{
    prop: "__selected", name: "选择", size: isMobile.value ? 56 : 64, readonly: true, pin: "colPinStart",
    cellTemplate: VGridVueTemplate(JgBusinessGridSelectionCell, { disabled: props.readonly, toggle: toggleSelection, selectRows }),
    columnTemplate: VGridVueTemplate(JgBusinessGridSelectionCell, {
      header: true, disabled: props.readonly, toggle: toggleSelection, selectRows,
      allSelected: Boolean(props.rows.length && props.selectedKeys?.length === props.rows.length),
      partiallySelected: Boolean(props.selectedKeys?.length && props.selectedKeys.length < props.rows.length)
    })
  }, ...editableColumns.value.map((column) => ({
    prop: column.key,
    name: column.required ? `${column.label} *` : column.label,
    size: column.key === "itemName" && isMobile.value ? 128 : column.size,
    ...(column.key === "itemName" ? { pin: "colPinStart" as const } : {}),
    ...businessChoiceColumn(column),
    readonly: ({ model }: { model: unknown }) => isReadonlyCell(column.key, model as JgBusinessGridRow),
    cellProperties: ({ model }: { model: unknown }) => {
      const clientRowKey = String((model as JgBusinessGridRow).clientRowKey ?? "");
      const cellIssue = errorLookup.value.get(cellKey(clientRowKey, column.key));
      const classes = [props.selectedKeys?.includes(clientRowKey) ? "contract-bill-grid__cell--selected" : ""];
      if (["quantity", "unitPrice", "taxRatePercent", "taxExclusiveUnitPrice"].includes(column.key)) classes.push("contract-bill-grid__cell--number");
      if (column.key === "taxExclusiveUnitPrice") classes.push("contract-bill-grid__cell--authoritative");
      if (cellIssue) classes.push("contract-bill-grid__cell--error");
      if (!classes.some(Boolean)) return undefined;
      return {
        className: classes.filter(Boolean).join(" "),
        ...(cellIssue ? { "aria-invalid": "true", "data-cell-error": cellKey(clientRowKey, column.key), title: cellIssue.message } :
          column.key === "taxExclusiveUnitPrice" ? { "data-authoritative-field": "taxExclusiveUnitPrice", title: netUnitPriceDetail(props.rows.find(row => row.clientRowKey === clientRowKey)?.taxExclusiveUnitPrice) } : {})
      };
    }
  })), {
    prop: "__grossPreview", name: props.bill.pricingMode === "tax_exclusive" ? "当前行不含税金额" : "当前行含税合计", size: 160, readonly: true,
    cellProperties: () => ({ className: "contract-bill-grid__cell--number contract-bill-grid__cell--authoritative" })
  }, {
    prop: "__rowActions", name: "行操作", size: 220, readonly: true,
    ...(isMobile.value ? {} : { pin: "colPinEnd" as const }),
    cellTemplate: VGridVueTemplate(JgBusinessGridRowActionsCell, {
      disabled: props.readonly, lastIndex: props.rows.length - 1,
      canDelete: (index: number) => Boolean(props.rows[index] && !rowHasRemainderCancellationCapability(props.rows[index]!)),
      copy: (index: number) => emit("copy-row", index), remove: (index: number) => emit("delete-row", index),
      move: (index: number, offset: -1 | 1) => emit("move-row", index, offset)
    })
  }]
);

function businessChoiceColumn(column: EditableColumn): Partial<ColumnRegular> & {
  businessSelectOptions?: ReadonlyArray<{ label: string; value: string }>;
} {
  const options = column.key === "taxRateSource" ? taxRateSourceOptions
    : column.key === "isProvisional" ? customBooleanOptions.filter(option => option.value !== "")
      : column.type === "boolean" ? customBooleanOptions : null;
  if (!options) return {};
  return {
    editor: JG_BUSINESS_SEARCH_SELECT_EDITOR,
    businessSelectOptions: options,
    cellTemplate: (h, { model }) => {
      const value = String(model[column.key] ?? "");
      return h("span", {}, options.find(option => option.value === value)?.label ?? value);
    }
  };
}

function selectRows(all: boolean) {
  if (!props.readonly) emit("select-rows", all);
}

function toggleSelection(rowIndex: number | null, shift: boolean) {
  emit("toggle-selection", rowIndex === null ? null : props.rows[rowIndex]?.clientRowKey ?? null, shift);
}

onMounted(() => {
  mobileQuery = window.matchMedia("(max-width: 767px)");
  updateMobileMode();
  mobileQuery.addEventListener("change", updateMobileMode);
});

onBeforeUnmount(() => {
  mobileQuery?.removeEventListener("change", updateMobileMode);
  mobileQuery = null;
  if (temporaryPasteCells.value.length) emit("temporary-values", 0);
});

watch(
  () => props.errors,
  () => {
    nextErrorIndex.value = 0;
    errorListSignature.value = "";
  },
  { flush: "sync" }
);

function updateMobileMode() {
  isMobile.value = mobileQuery?.matches ?? false;
}

function toGridRow(row: ContractBillCandidateRow): JgBusinessGridRow {
  const customData = Object.fromEntries(customColumns.value.map((column) => [
    column.key,
    column.type === "boolean"
      ? booleanText(row.customData[column.key])
      : text(row.customData[column.key])
  ]));
  return {
    ...customData,
    __grossPreview: (() => { const preview = previewBillRowGross(row, props.bill); return preview.invalid ? "需修改输入" : preview.value ?? "待确定"; })(),
    __selected: props.selectedKeys?.includes(row.clientRowKey) ? "true" : "false",
    clientRowKey: row.clientRowKey,
    itemCode: row.itemCode,
    itemName: row.itemName,
    specification: row.specification,
    unit: row.unit,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    taxExclusiveUnitPrice: netUnitPriceDisplay(row.taxExclusiveUnitPrice, row.precisionPolicy === "four_decimal" ? 4 : 2),
    taxRateSource: row.taxRateSource,
    taxRatePercent: row.taxRatePercent,
    isProvisional: row.isProvisional ? "true" : "false",
    settlementBasis: row.settlementBasis
  };
}

async function pasteFromClipboard() {
  if (props.readonly) return;
  const grid = businessGridRef.value;
  const anchor = grid?.clipboardAnchor() ?? {
    rowIndex: 0, colIndex: columns.value.findIndex(column => column.prop === "itemCode")
  };
  clipboardMessage.value = "";
  try {
    const cells = parseJgBusinessGridClipboardText(await navigator.clipboard.readText());
    if (!cells) {
      clipboardMessage.value = "剪贴板没有可粘贴的清单内容。";
      return;
    }
    if (grid && grid === businessGridRef.value) pasteCells({ ...anchor, cells });
  } catch {
    clipboardMessage.value = "无法读取剪贴板。请将光标移到目标格，使用系统的粘贴操作。";
  }
}

function pasteCells(paste: { rowIndex: number; colIndex: number; cells: string[][] }) {
  if (props.readonly || !Number.isInteger(paste.rowIndex) || paste.rowIndex < 0 || paste.rowIndex > props.rows.length) return;
  clipboardMessage.value = "";
  const beforeRows = new Map(props.rows.slice(paste.rowIndex, paste.rowIndex + paste.cells.length)
    .map(row => [row.clientRowKey, row]));
  const afterRows = new Map<string, ContractBillCandidateRow>();
  const previousTemporaryCells = temporaryPasteCells.value;
  const temporaryCells = [...previousTemporaryCells];
  const previousErrors = editorErrors.value;
  const nextErrors = previousErrors.filter(error => !beforeRows.has(error.clientRowKey));
  let next = [...props.rows];
  while (next.length < paste.rowIndex + paste.cells.length) next = addBillCandidateRow(next);
  paste.cells.forEach((cells, offset) => {
    const index = paste.rowIndex + offset;
    const current = next[index]!;
    const gridRow = toGridRow(current);
    cells.forEach((value, columnOffset) => {
      const columnIndex = paste.colIndex + columnOffset;
      const column = columns.value[columnIndex];
      if (!column || typeof column.prop !== "string" || column.readonly === true || isReadonlyCell(column.prop, gridRow)) {
        if (value !== "") temporaryCells.push({
          row: index + 1, column: String(column?.name ?? `第 ${columnIndex + 1} 列`), value
        });
      } else {
        gridRow[column.prop] = value;
      }
    });
    const updated = candidateFromGridRow(current, gridRow, nextErrors);
    next[index] = updated;
    afterRows.set(updated.clientRowKey, updated);
  });
  const previousErrorMessages = new Map(previousErrors.map(({ clientRowKey, field, message }) => [cellKey(clientRowKey, field), message]));
  const nextErrorMessages = new Map(nextErrors.map(({ clientRowKey, field, message }) => [cellKey(clientRowKey, field), message]));
  const affectedErrorCells = new Set([...previousErrorMessages.keys(), ...nextErrorMessages.keys()]
    .filter(key => previousErrorMessages.get(key) !== nextErrorMessages.get(key)));
  lastPaste.value = {
    beforeRows, afterRows, laterEdits: new Map(), affectedErrorCells,
    editorErrors: previousErrors, temporaryCells: previousTemporaryCells
  };
  temporaryPasteCells.value = temporaryCells;
  editorErrors.value = nextErrors;
  emit("update:rows", next);
}

function clearTemporaryPasteCells() {
  temporaryPasteCells.value = [];
  if (lastPaste.value) lastPaste.value.temporaryCells = [];
}

const pasteRowFields = [
  "itemCode", "itemName", "specification", "unit", "quantity", "unitPrice",
  "taxRateSource", "taxRatePercent", "isProvisional", "settlementBasis"
] as const;

function undoPaste() {
  const paste = lastPaste.value;
  if (props.readonly || !paste) return;
  const keptRowKeys = new Set<string>();
  const rows = props.rows.flatMap(row => {
    const after = paste.afterRows.get(row.clientRowKey);
    if (!after) return [row];
    const before = paste.beforeRows.get(row.clientRowKey);
    const laterEdits = paste.laterEdits.get(row.clientRowKey);
    const customKeys = new Set([...Object.keys(after.customData), ...Object.keys(row.customData), ...Object.keys(before?.customData ?? {})]);
    if (!before) {
      // A manually completed row must keep the pasted values it still depends on.
      const edited = laterEdits?.size ||
        pasteRowFields.some(field => !Object.is(row[field], after[field])) ||
        [...customKeys].some(key => !Object.is(row.customData[key], after.customData[key]));
      if (!edited) return [];
      keptRowKeys.add(row.clientRowKey);
      return [row];
    }
    const restored = Object.fromEntries(pasteRowFields.filter(field =>
      !laterEdits?.has(field) && Object.is(row[field], after[field]) && !Object.is(before[field], after[field])
    ).map(field => [field, before[field]]));
    const customData = { ...row.customData };
    for (const key of customKeys) {
      if (laterEdits?.has(key) || !Object.is(row.customData[key], after.customData[key]) ||
          Object.is(before.customData[key], after.customData[key])) continue;
      if (Object.hasOwn(before.customData, key)) customData[key] = before.customData[key];
      else delete customData[key];
    }
    keptRowKeys.add(row.clientRowKey);
    return [{ ...row, ...restored, customData }];
  });
  const shouldRestoreError = (error: ContractBillCellError) =>
    keptRowKeys.has(error.clientRowKey) && paste.beforeRows.has(error.clientRowKey) &&
    paste.affectedErrorCells.has(cellKey(error.clientRowKey, error.field)) &&
    !paste.laterEdits.get(error.clientRowKey)?.has(error.field);
  editorErrors.value = [
    ...editorErrors.value.filter(error =>
      (!paste.afterRows.has(error.clientRowKey) || keptRowKeys.has(error.clientRowKey)) && !shouldRestoreError(error)
    ),
    ...paste.editorErrors.filter(shouldRestoreError)
  ];
  temporaryPasteCells.value = paste.temporaryCells;
  lastPaste.value = null;
  emit("update:rows", rows);
}

function recordPasteFollowup(clientRowKey: string, fields: Iterable<string>) {
  const paste = lastPaste.value;
  if (!paste?.afterRows.has(clientRowKey)) return;
  const edits = paste.laterEdits.get(clientRowKey) ?? new Set<string>();
  for (const field of fields) {
    edits.add(field);
    if (field === "taxRateSource" || field === "taxRatePercent") {
      edits.add("taxRateSource");
      edits.add("taxRatePercent");
    }
  }
  if (edits.size) paste.laterEdits.set(clientRowKey, edits);
}

function onGridRowsChanged(value: JgBusinessGridRow[]) {
  const byClientKey = new Map(props.rows.map((row) => [row.clientRowKey, row]));
  const changedCells = new Set<string>();
  const nextErrors: ContractBillCellError[] = [];
  const rows = value.flatMap((gridRow, index) => {
    const clientRowKey = gridRow.clientRowKey ?? "";
    const current = byClientKey.get(clientRowKey) ?? props.rows[index];
    if (!current) return [];
    const currentGridRow = toGridRow(current);
    const changedFields = editableColumns.value
      .map(column => column.key)
      .filter(field => text(gridRow[field]) !== text(currentGridRow[field]));
    if (!changedFields.length) return [current];
    const updatedErrors: ContractBillCellError[] = [];
    const next = candidateFromGridRow(current, gridRow, updatedErrors);
    recordPasteFollowup(current.clientRowKey, changedFields);
    for (const field of changedFields) changedCells.add(cellKey(current.clientRowKey, field));
    nextErrors.push(...updatedErrors.filter(error => changedCells.has(cellKey(error.clientRowKey, error.field))));
    return [next];
  });
  editorErrors.value = [
    ...editorErrors.value.filter(error => !changedCells.has(cellKey(error.clientRowKey, error.field))),
    ...nextErrors
  ];
  emit("update:rows", rows);
}

function candidateFromGridRow(
  current: ContractBillCandidateRow,
  gridRow: JgBusinessGridRow,
  errors: ContractBillCellError[]
): ContractBillCandidateRow {
  const taxRateSource = gridRow.taxRateSource === "version_default" ||
    (props.bill.taxMode === "multiple_rate" && gridRow.taxRateSource === "row_override")
    ? gridRow.taxRateSource
    : invalidGridValue(
      errors,
      current,
      "taxRateSource",
      "税率来源只能选择使用合同税率或使用例外税率",
      current.taxRateSource
    );
  const provisional = parseBooleanText(gridRow.isProvisional);
  if (provisional === null) {
    addEditorError(errors, current.clientRowKey, "isProvisional", "暂定项只能填写“是”或“否”");
  }
  const nextCustomData = { ...current.customData };
  for (const column of customColumns.value) {
    if (column.type !== "boolean") {
      nextCustomData[column.key] = text(gridRow[column.key]);
      continue;
    }
    const normalized = normalizeContractBillBoolean(gridRow[column.key]);
    if (normalized === null) {
      if (!column.required && !text(gridRow[column.key]).trim()) {
        delete nextCustomData[column.key];
        continue;
      }
      addEditorError(
        errors,
        current.clientRowKey,
        column.key,
        `${column.label}只能填写“是”或“否”`
      );
      continue;
    }
    nextCustomData[column.key] = normalized;
  }
  return {
    ...current,
    itemCode: text(gridRow.itemCode),
    itemName: text(gridRow.itemName),
    specification: text(gridRow.specification),
    unit: text(gridRow.unit),
    quantity: text(gridRow.quantity),
    unitPrice: text(gridRow.unitPrice),
    taxRateSource,
    taxRatePercent: taxRateSource === "row_override"
      ? text(gridRow.taxRatePercent)
      : props.bill.defaultTaxRatePercent ?? "",
    isProvisional: provisional ?? current.isProvisional,
    settlementBasis: text(gridRow.settlementBasis),
    customData: nextCustomData
  };
}

function updateMobileCell(
  clientRowKey: string,
  field: string,
  value: string | boolean
) {
  recordPasteFollowup(clientRowKey, [field]);
  emit("update:rows", props.rows.map((row) => {
    if (row.clientRowKey !== clientRowKey) return row;
    if (isContractBillCustomColumn(field)) {
      const column = customColumns.value.find((candidate) => candidate.key === field);
      if (column?.type === "boolean") {
        if (!text(value).trim()) {
          const customData = { ...row.customData };
          delete customData[field];
          if (column.required) {
            setMobileEditorError(clientRowKey, field, `${column.label}必须选择“是”或“否”`);
          } else {
            clearMobileEditorError(clientRowKey, field);
          }
          return { ...row, customData };
        }
        const normalized = normalizeContractBillBoolean(value);
        if (normalized === null) {
          setMobileEditorError(clientRowKey, field, `${column.label}只能选择“是”或“否”`);
          return row;
        }
        clearMobileEditorError(clientRowKey, field);
        return {
          ...row,
          customData: {
            ...row.customData,
            [field]: normalized
          }
        };
      }
      return {
        ...row,
        customData: { ...row.customData, [field]: String(value ?? "") }
      };
    }
    if (field === "taxRateSource") {
      if (
        value !== "version_default" &&
        (props.bill.taxMode !== "multiple_rate" || value !== "row_override")
      ) {
        setMobileEditorError(
          clientRowKey,
          field,
          "税率来源只能选择使用合同税率或使用例外税率"
        );
        return row;
      }
      clearMobileEditorError(clientRowKey, field);
      const taxRateSource = value;
      return {
        ...row,
        taxRateSource,
        taxRatePercent: taxRateSource === "version_default"
          ? props.bill.defaultTaxRatePercent ?? ""
          : ""
      };
    }
    if (field === "isProvisional") {
      const normalized = parseBooleanText(value);
      if (normalized === null) {
        setMobileEditorError(clientRowKey, field, "暂定项只能选择“是”或“否”");
        return row;
      }
      clearMobileEditorError(clientRowKey, field);
      return { ...row, isProvisional: normalized };
    }
    return { ...row, [field]: String(value ?? "") };
  }));
}

function selectError(error: ContractBillCellError) {
  void focusReadinessCell(error.clientRowKey, error.field, true);
}

function selectGridRow(rowIndex: number) {
  const row = props.rows[rowIndex];
  if (row) emit("select-row", row.clientRowKey);
}

function selectNextError() {
  const cursor = advanceContractBillErrorCursor(
    nextErrorIndex.value,
    errorListSignature.value,
    displayErrors.value
  );
  if (!cursor.error) return;
  selectError(cursor.error);
  nextErrorIndex.value = cursor.nextIndex;
  errorListSignature.value = cursor.signature;
}

async function focusReadinessCell(
  rowKey: string,
  field: string,
  edit = false
): Promise<boolean> {
  const rowIndex = props.rows.findIndex(
    (row) => row.rowKey === rowKey || row.clientRowKey === rowKey
  );
  if (rowIndex < 0) return false;
  const row = props.rows[rowIndex]!;
  emit("select-row", row.clientRowKey);
  if (!isMobile.value || !mobileCards.value) {
    if (edit && await businessGridRef.value?.editCell(rowIndex, field, row.clientRowKey)) return true;
    return (await businessGridRef.value?.focusCell(rowIndex, field, row.clientRowKey)) ?? false;
  }
  await nextTick();
  const control = [...document.querySelectorAll<HTMLElement>(
    "[data-client-row-key]"
  )].find(
    (candidate) =>
      candidate.dataset["clientRowKey"] === row.clientRowKey &&
      candidate.dataset["field"] === field
  );
  const focusTarget = control?.matches("input, textarea, button, [tabindex]")
    ? control
    : control?.querySelector<HTMLElement>("input, textarea, button, [tabindex]");
  if (
    !focusTarget ||
    focusTarget.hasAttribute("disabled") ||
    focusTarget.getAttribute("aria-disabled") === "true"
  ) {
    return false;
  }
  focusTarget.focus();
  focusTarget.scrollIntoView({ block: "center" });
  return document.activeElement === focusTarget ||
    Boolean(document.activeElement && focusTarget.contains(document.activeElement));
}

defineExpose({ focusReadinessCell });

function errorFor(clientRowKey: string, field: string) {
  return errorLookup.value.get(cellKey(clientRowKey, field));
}

function cellErrorKey(clientRowKey: string, field: string) {
  return errorFor(clientRowKey, field) ? cellKey(clientRowKey, field) : undefined;
}

function errorRowNumber(clientRowKey: string) {
  const index = props.rows.findIndex((row) => row.clientRowKey === clientRowKey);
  return index >= 0 ? index + 1 : "未知";
}

function isReadonlyCell(field: string, row: JgBusinessGridRow) {
  if (props.readonly) return true;
  const candidate = props.rows.find(candidate => candidate.clientRowKey === row.clientRowKey);
  const original = candidate?.rowKey ? props.bill.rows.find(original => original.rowKey === candidate.rowKey) : undefined;
  if (original?.["remainderDisposition"] === "cancelled") return true;
  if (field === "taxExclusiveUnitPrice") return true;
  if (field === "taxRateSource") return props.bill.taxMode !== "multiple_rate";
  if (field === "taxRatePercent") {
    return props.bill.taxMode !== "multiple_rate" || row.taxRateSource !== "row_override";
  }
  return false;
}

function inheritedTaxRate(row: ContractBillCandidateRow) {
  return row.taxRateSource === "row_override"
    ? row.taxRatePercent
    : inheritedTaxRateText(props.bill);
}

function text(value: unknown) {
  return value === null || value === undefined ? "" : String(value);
}

function parseBooleanText(value: unknown): boolean | null {
  const normalized = normalizeContractBillBoolean(value);
  return normalized === null ? null : normalized === "true";
}

function booleanText(value: unknown) {
  return normalizeContractBillBoolean(value) ?? text(value);
}

function booleanSelectValue(value: unknown) {
  return normalizeContractBillBoolean(value) ?? "";
}

function invalidGridValue<T>(
  errors: ContractBillCellError[],
  row: ContractBillCandidateRow,
  field: string,
  message: string,
  current: T
) {
  addEditorError(errors, row.clientRowKey, field, message);
  return current;
}

function addEditorError(
  errors: ContractBillCellError[],
  clientRowKey: string,
  field: string,
  message: string
) {
  errors.push({ clientRowKey, field, message });
}

function setMobileEditorError(clientRowKey: string, field: string, message: string) {
  clearMobileEditorError(clientRowKey, field);
  editorErrors.value = [...editorErrors.value, { clientRowKey, field, message }];
}

function clearMobileEditorError(clientRowKey: string, field: string) {
  editorErrors.value = editorErrors.value.filter(
    (error) => error.clientRowKey !== clientRowKey || error.field !== field
  );
}

function cellKey(clientRowKey: string, field: string) {
  return `${clientRowKey}:${field}`;
}
</script>

<template>
  <section class="contract-bill-grid">
    <div class="contract-bill-grid__actions">
      <t-button
        v-if="!readonly && (!isMobile || !mobileCards)"
        size="small"
        variant="outline"
        @click="pasteFromClipboard"
      >
        粘贴 Excel
      </t-button>
      <t-button v-if="isMobile" size="small" variant="outline" @click="togglePresentation">
        {{ mobileCards ? '切换表格填写' : '切换逐行填写' }}
      </t-button>
      <t-button v-if="lastPaste" size="small" variant="outline" :disabled="readonly" @click="undoPaste">
        撤销本次粘贴
      </t-button>
    </div>
    <p v-if="clipboardMessage" class="contract-bill-grid__clipboard-message" role="status">{{ clipboardMessage }}</p>
    <details v-if="temporaryPasteCells.length" class="contract-bill-grid__temporary">
      <summary>临时粘贴值（{{ temporaryPasteCells.length }} 项）</summary>
      <p>以下值的位置对应只读格或模板之外的列，仅供本次核对。保存草稿时不写入这些值。</p>
      <dl>
        <div v-for="(entry, index) in temporaryPasteCells" :key="index">
          <dt>第 {{ entry.row }} 行 · {{ entry.column }}</dt>
          <dd>{{ entry.value }}</dd>
        </div>
      </dl>
      <t-button size="small" variant="outline" @click="clearTemporaryPasteCells">清除临时值</t-button>
    </details>
    <t-alert
      v-if="displayErrors.length"
      theme="error"
      title="清单校验未通过"
    >
      <div class="contract-bill-grid__error-summary">
        <span>共 {{ displayErrors.length }} 处需修正</span>
        <t-button
          size="small"
          variant="outline"
          data-action="next-error"
          @click="selectNextError"
        >
          下一处错误
        </t-button>
      </div>
      <ul class="contract-bill-grid__error-list">
        <li
          v-for="cellIssue in displayErrors"
          :key="cellKey(cellIssue.clientRowKey, cellIssue.field)"
        >
          <t-button
            size="small"
            variant="text"
            class="contract-bill-grid__error-link"
            :data-cell-error="cellKey(cellIssue.clientRowKey, cellIssue.field)"
            @click="selectError(cellIssue)"
          >
            第 {{ errorRowNumber(cellIssue.clientRowKey) }} 行 · {{ cellIssue.message }}
          </t-button>
        </li>
      </ul>
    </t-alert>

    <JgBusinessGrid
      v-if="!isMobile || !mobileCards"
      ref="businessGridRef"
      :source="gridRows"
      :columns="columns"
      :readonly="readonly"
      :min-height="compact ? 300 : 520"
      managed-paste
      row-selection-keyboard
      @toggle-focused-row="toggleSelection($event, false)"
      @paste-cells="pasteCells"
      @update:source="onGridRowsChanged"
      @focus-row="selectGridRow"
      @editor-input="emit('editor-input', $event)"
    />

    <div
      v-else
      class="contract-bill-grid__cards"
    >
      <t-card
        v-for="(row, index) in rows"
        :key="row.clientRowKey"
        class="contract-bill-grid__card"
        @click="emit('select-row', row.clientRowKey)"
      >
        <template #title>
          第 {{ index + 1 }} 行
        </template>

        <div class="contract-bill-grid__card-fields">
          <label class="contract-bill-grid__field">
            <span>编码</span>
            <t-input
              :model-value="row.itemCode"
              :disabled="readonly"
              data-field="itemCode"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'itemCode')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'itemCode'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'itemCode', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>名称 *</span>
            <t-input
              :model-value="row.itemName"
              :disabled="readonly"
              data-field="itemName"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'itemName')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'itemName'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'itemName', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>规格型号</span>
            <t-input
              :model-value="row.specification"
              :disabled="readonly"
              data-field="specification"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'specification')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'specification'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'specification', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>单位 *</span>
            <t-input
              :model-value="row.unit"
              :disabled="readonly"
              data-field="unit"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'unit')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'unit'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'unit', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>{{ quantityColumn.label }}{{ quantityColumn.required ? " *" : "" }}</span>
            <t-input
              :model-value="row.quantity"
              :disabled="readonly"
              data-field="quantity"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'quantity')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'quantity'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'quantity', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>{{ props.bill.pricingMode === "tax_exclusive" ? "不含税" : "含税" }}单价 *</span>
            <t-input
              :model-value="row.unitPrice"
              :disabled="readonly"
              data-field="unitPrice"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'unitPrice')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'unitPrice'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'unitPrice', String($event))"
            />
          </label>
          <div class="contract-bill-grid__field">
            <span>不含税单价</span>
            <span
              class="contract-bill-grid__derived-value"
              data-field="taxExclusiveUnitPrice"
              :data-client-row-key="row.clientRowKey"
              :title="netUnitPriceDetail(row.taxExclusiveUnitPrice)"
            >
              {{ netUnitPriceDisplay(row.taxExclusiveUnitPrice, row.precisionPolicy === "four_decimal" ? 4 : 2) }}
            </span>
          </div>
          <label class="contract-bill-grid__field">
            <span>税率来源</span>
            <t-select
              :model-value="row.taxRateSource"
              :options="taxRateSourceOptions"
              :disabled="readonly || bill.taxMode !== 'multiple_rate'"
              data-field="taxRateSource"
              :data-client-row-key="row.clientRowKey"
              @update:model-value="updateMobileCell(row.clientRowKey, 'taxRateSource', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>税率（%）*</span>
            <t-input
              :model-value="inheritedTaxRate(row)"
              :disabled="readonly || bill.taxMode !== 'multiple_rate' || row.taxRateSource !== 'row_override'"
              data-field="taxRatePercent"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'taxRatePercent')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'taxRatePercent'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'taxRatePercent', String($event))"
            />
          </label>
          <label class="contract-bill-grid__field">
            <span>暂定项</span>
            <t-checkbox
              :model-value="row.isProvisional"
              :disabled="readonly"
              data-field="isProvisional"
              :data-client-row-key="row.clientRowKey"
              @update:model-value="updateMobileCell(row.clientRowKey, 'isProvisional', Boolean($event))"
            >
              是
            </t-checkbox>
          </label>
          <label class="contract-bill-grid__field">
            <span>结算依据</span>
            <t-input
              :model-value="row.settlementBasis"
              :disabled="readonly"
              data-field="settlementBasis"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, 'settlementBasis')"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, 'settlementBasis'))"
              @update:model-value="updateMobileCell(row.clientRowKey, 'settlementBasis', String($event))"
            />
          </label>
          <label
            v-for="column in customColumns"
            :key="column.key"
            class="contract-bill-grid__field"
          >
            <span>{{ column.label }}{{ column.required ? " *" : "" }}</span>
            <t-select
              v-if="column.type === 'boolean'"
              :model-value="booleanSelectValue(row.customData[column.key])"
              :options="customBooleanOptions"
              :disabled="readonly"
              placeholder="未设置"
              :data-field="column.key"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, column.key)"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, column.key))"
              @update:model-value="
                updateMobileCell(row.clientRowKey, column.key, String($event ?? ''))
              "
            />
            <t-input
              v-else
              :model-value="row.customData[column.key] ?? ''"
              :disabled="readonly"
              :data-field="column.key"
              :data-client-row-key="row.clientRowKey"
              :data-cell-error="cellErrorKey(row.clientRowKey, column.key)"
              :aria-invalid="Boolean(errorFor(row.clientRowKey, column.key))"
              @update:model-value="updateMobileCell(row.clientRowKey, column.key, String($event))"
            />
          </label>
        </div>
      </t-card>
    </div>
  </section>
</template>

<style scoped>
.contract-bill-grid {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-md);
}

.contract-bill-grid__error-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.contract-bill-grid__error-list {
  display: grid;
  margin: var(--jg-space-sm) 0 0;
  padding-left: var(--jg-space-lg-plus);
  gap: var(--jg-space-xs);
}

.contract-bill-grid__error-link {
  padding: 0;
  border: 0;
  color: var(--jg-color-danger);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.contract-bill-grid__cards {
  display: grid;
  gap: var(--jg-space-md);
}

.contract-bill-grid__card-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.contract-bill-grid__field {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.contract-bill-grid :deep([role="gridcell"]) { text-align: left; }

.contract-bill-grid :deep(.contract-bill-grid__cell--selected) { background: var(--jg-color-bg-brand-soft); }
.contract-bill-grid :deep(.contract-bill-grid__cell--number) { text-align: right; }
.contract-bill-grid :deep(.contract-bill-grid__cell--authoritative) { background: var(--jg-color-bg-muted); }

.contract-bill-grid :deep(.contract-bill-grid__cell--error) {
  outline: var(--jg-border-width-base) solid var(--jg-color-danger);
  outline-offset: calc(-1 * var(--jg-border-width-base));
  background: var(--jg-color-danger-soft);
}

@media (max-width: 520px) {
  .contract-bill-grid__card-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}

.contract-bill-grid__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-bill-grid__clipboard-message {
  margin: 0;
  color: var(--jg-color-text-secondary);
}

.contract-bill-grid__temporary {
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-color-text-primary);
  border-radius: var(--jg-radius-control);
  overflow-wrap: anywhere;
}

.contract-bill-grid__temporary summary {
  cursor: pointer;
  font-weight: var(--jg-font-weight-semibold);
}

.contract-bill-grid__temporary dl {
  max-block-size: 180px;
  overflow-y: auto;
}

.contract-bill-grid__temporary dl div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: var(--jg-space-md);
  padding-block: var(--jg-space-xs);
}

.contract-bill-grid__temporary dd {
  margin: 0;
  white-space: pre-wrap;
}
</style>
