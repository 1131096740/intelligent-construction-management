<script lang="ts">
import { ref as moduleRef } from "vue";

const activeKeyboardTableRegistry: symbol[] = [];
const activeKeyboardToken = moduleRef<symbol | null>(null);
</script>

<script setup lang="ts" generic="TRow extends TableRowData = TableRowData">
import {
  computed,
  h,
  nextTick,
  onBeforeUnmount,
  onBeforeUpdate,
  onMounted,
  onUpdated,
  provide,
  ref,
  shallowRef,
  unref,
  useAttrs,
  useSlots,
  watch,
  type StyleValue
} from "vue";
import type { PrimaryTableCol, TableRowData, TableSort } from "tdesign-vue-next";
import { LEDGER_VIEWPORT_MAX_HEIGHT } from "../lib/ledger-totals";
import { useListKeyboardNav } from "../lib/use-list-keyboard-nav";
import type { PersonalTableDensity } from "../app/personal-table-preferences";
import JgCopyText from "./JgCopyText.vue";
import LedgerColumnSettings from "./LedgerColumnSettings.vue";
import {
  JG_LEDGER_DENSITY_OPTIONS,
  JG_LEDGER_TABLE_DENSITY_KEY,
  type JgLedgerColumnSettingOption,
  type JgLedgerTableProps
} from "./jg-ledger-table.config";

defineOptions({
  name: "JgLedgerTable",
  inheritAttrs: false
});

const props = withDefaults(defineProps<JgLedgerTableProps<TRow>>(), {
  rowKey: "id",
  preferences: undefined,
  columns: undefined,
  columnSettings: undefined,
  visibleColumnKeys: undefined,
  columnOrder: undefined,
  columnWidths: undefined,
  sort: undefined,
  density: undefined,
  loading: false,
  loadingProps: undefined,
  size: "medium",
  hover: true,
  stripe: false,
  bordered: false,
  tableLayout: "fixed",
  tableContentWidth: undefined,
  resizable: true,
  horizontalScrollAffixedBottom: false,
  headerAffixedTop: false,
  footerAffixedBottom: undefined,
  footData: undefined,
  tableWidthMode: "auto",
  scrollMode: "natural",
  hideMobileSwipeHint: false,
  showToolbar: true,
  showDensityToggle: true,
  showColumnSettings: undefined,
  columnSettingsLabel: "列设置",
  resetPreferencesLabel: "恢复默认",
  empty: undefined,
  selectedRowKeys: undefined,
  expandedRowKeys: undefined,
  expandIcon: undefined,
  expandOnRowClick: undefined,
  cellEmptyContent: undefined,
  emptyCellText: undefined,
  maxHeight: undefined,
  height: undefined,
  rowClassName: undefined,
  rowAttributes: undefined,
  pagination: undefined,
  disableDataPage: undefined,
  scroll: undefined,
  activeRowType: undefined,
  selectOnRowClick: undefined,
  ariaLabel: undefined
});

const emit = defineEmits<{
  "update:visibleColumnKeys": [value: string[]];
  "update:columnOrder": [value: string[]];
  "update:columnWidths": [value: Record<string, number>];
  "update:density": [value: PersonalTableDensity];
  "sort-change": [sort: TableSort, options?: unknown];
  "column-resize-change": [context: { columnsWidth: Record<string, number> }];
  "select-change": [selectedRowKeys: Array<string | number>, options?: unknown];
  "expand-change": [expandedRowKeys: Array<string | number>, options?: unknown];
  "active-change": [highlightRowKeys: Array<string | number>, context?: unknown];
  "row-click": [context: unknown];
  "row-dblclick": [context: unknown];
  "row-activate": [context: { row: TRow; rowIndex: number }];
  "page-change": [pageInfo: unknown, newDataSource?: unknown];
  "change": [data: unknown, context?: unknown];
  "reset-preferences": [];
}>();

const attrs = useAttrs();
const slots = useSlots();
const regionRef = ref<HTMLElement | null>(null);
const tableRef = ref<{ refreshTable?: () => void } | null>(null);
const localDensity = ref<PersonalTableDensity>("standard");

function applyHeaderScopes() {
  const root = regionRef.value;
  if (!root || typeof root.querySelectorAll !== "function") return;
  const headers = root.querySelectorAll<HTMLTableCellElement>("thead th");
  for (const th of headers) {
    if (!th.hasAttribute("scope")) {
      th.setAttribute("scope", th.colSpan > 1 ? "colgroup" : "col");
    }
  }
}

const effectiveDensity = computed<PersonalTableDensity>(() => {
  if (props.preferences) {
    return unref(props.preferences.density);
  }
  if (props.density) {
    return props.density;
  }
  return localDensity.value;
});

provide(JG_LEDGER_TABLE_DENSITY_KEY, effectiveDensity);

const COPYABLE_COLUMN_KEY_RE = /(?:^|[_-])(?:code|account|bankAccount)$|(?:No|Number|Code|Account)$/u;
const instanceKeyboardToken = Symbol("jg-ledger-table-kbd");

function claimKeyboardTableFocus() {
  activeKeyboardToken.value = instanceKeyboardToken;
  const idx = activeKeyboardTableRegistry.indexOf(instanceKeyboardToken);
  if (idx >= 0) {
    activeKeyboardTableRegistry.splice(idx, 1);
  }
  activeKeyboardTableRegistry.unshift(instanceKeyboardToken);
}

const isActiveKeyboardTable = computed(() => {
  if (activeKeyboardToken.value === instanceKeyboardToken) return true;
  if (activeKeyboardTableRegistry.length === 0) return true;
  return activeKeyboardTableRegistry[0] === instanceKeyboardToken;
});

function scrollKeyboardActiveRowIntoView() {
  void nextTick(() => {
    const root = regionRef.value;
    if (!root || typeof root.querySelector !== "function") return;
    const rowEl = root.querySelector<HTMLElement>("tbody tr.jg-ledger-table__row--keyboard-active");
    rowEl?.scrollIntoView?.({ block: "nearest" });
  });
}

const RESERVED_TOOLBAR_SLOTS = new Set(["toolbar-left", "toolbar-right"]);

function getForwardedTableSlotNames(currentSlots: Record<string, unknown>): string[] {
  return Object.keys(currentSlots).filter((name) => !RESERVED_TOOLBAR_SLOTS.has(name));
}

const slotNames = ref<string[]>(getForwardedTableSlotNames(slots));
const slotNameSet = computed(() => new Set(slotNames.value));

function syncSlotNames() {
  const next = getForwardedTableSlotNames(slots);
  const prev = slotNames.value;
  if (next.length !== prev.length || next.some((name, idx) => name !== prev[idx])) {
    slotNames.value = next;
  }
}

const localPageCurrent = ref(1);
const localPageSize = ref(0);
const latestRenderedPageRows = shallowRef<TRow[] | null>(null);

watch(
  () => props.pagination,
  (pagination) => {
    if (!pagination || typeof pagination !== "object") {
      localPageCurrent.value = 1;
      localPageSize.value = 0;
      latestRenderedPageRows.value = null;
      return;
    }
    const pageObj = pagination as {
      current?: number;
      defaultCurrent?: number;
      pageSize?: number;
      defaultPageSize?: number;
    };
    const nextCurrent = Number(pageObj.current ?? pageObj.defaultCurrent ?? 1);
    const nextPageSize = Number(pageObj.pageSize ?? pageObj.defaultPageSize ?? 0);
    localPageCurrent.value =
      Number.isFinite(nextCurrent) && nextCurrent > 0 ? Math.floor(nextCurrent) : 1;
    localPageSize.value =
      Number.isFinite(nextPageSize) && nextPageSize > 0 ? Math.floor(nextPageSize) : 0;
  },
  { immediate: true, deep: true }
);

watch(
  () => props.data,
  () => {
    latestRenderedPageRows.value = null;
  }
);

const isClientPaginated = computed(() => {
  if (!props.pagination || typeof props.pagination !== "object") return false;
  if (props.disableDataPage) return false;
  return localPageSize.value > 0 && props.data.length > localPageSize.value;
});

const keyboardPageOffset = computed(() =>
  isClientPaginated.value ? (localPageCurrent.value - 1) * localPageSize.value : 0
);

const visibleKeyboardRows = computed<TRow[]>(() => {
  if (latestRenderedPageRows.value) {
    return latestRenderedPageRows.value;
  }
  if (isClientPaginated.value) {
    const start = keyboardPageOffset.value;
    return props.data.slice(start, start + localPageSize.value);
  }
  return props.data;
});

function activateKeyboardRow(activeIdx: number) {
  const row = visibleKeyboardRows.value[activeIdx];
  if (!row) return;
  const rawIdx = props.data.indexOf(row);
  const dataRowIndex = rawIdx >= 0 ? rawIdx : keyboardPageOffset.value + activeIdx;
  emit("row-activate", { row, rowIndex: dataRowIndex });
  const root = regionRef.value;
  if (!root || typeof root.querySelectorAll !== "function") return;
  const activeRowEl =
    typeof root.querySelector === "function"
      ? root.querySelector<HTMLElement>("tbody > tr.jg-ledger-table__row--keyboard-active")
      : null;
  const targetRow =
    activeRowEl ??
    Array.from(root.querySelectorAll<HTMLElement>("tbody > tr")).filter(
      (tr) =>
        !tr.classList?.contains("t-table__expanded-row") &&
        !tr.classList?.contains("t-table__empty-row")
    )[activeIdx];
  if (!targetRow) return;
  const primaryAction = targetRow.querySelector<HTMLElement>(
    ".jg-business-record-link, a[href], td.jg-col-role--actions button"
  );
  primaryAction?.click();
}

const { activeIndex: keyboardActiveIndex, clearActive: clearKeyboardActive } = useListKeyboardNav({
  itemsCount: () => visibleKeyboardRows.value.length,
  enabled: () => isActiveKeyboardTable.value && !props.loading,
  onActivate: activateKeyboardRow,
  onActiveChange: (index) => {
    if (index >= 0) {
      scrollKeyboardActiveRowIntoView();
    }
  }
});

const effectiveRowClassName = computed(() => {
  if (keyboardActiveIndex.value < 0) return props.rowClassName;
  const activeIdx = keyboardActiveIndex.value;
  const activeRow = visibleKeyboardRows.value[activeIdx];
  const baseClassName = props.rowClassName;
  return (context: { row: TRow; rowIndex: number }) => {
    const base =
      typeof baseClassName === "function"
        ? baseClassName(context as never)
        : baseClassName;
    const isMatch = activeRow ? context.row === activeRow : context.rowIndex === activeIdx;
    if (!isMatch) return base ?? "";
    if (!base) return "jg-ledger-table__row--keyboard-active";
    if (Array.isArray(base)) return [...base, "jg-ledger-table__row--keyboard-active"];
    return `${String(base)} jg-ledger-table__row--keyboard-active`;
  };
});

function isCopyableColumn(col: PrimaryTableCol<TRow>): boolean {
  const key = String(col.colKey ?? "");
  if (!key || key === "selection" || key === "actions" || key === "operation") return false;
  const className = typeof col.className === "string" ? col.className : "";
  if (className.includes("jg-col-role--code") || className.includes("jg-col-role--money")) {
    return true;
  }
  return COPYABLE_COLUMN_KEY_RE.test(key);
}

const effectiveColumns = computed<PrimaryTableCol<TRow>[]>(() => {
  const rawColumns = props.preferences
    ? unref(props.preferences.resolvedColumns)
    : props.columns ?? [];
  return rawColumns.map((col) => {
    const key = String(col.colKey ?? "");
    if (!isCopyableColumn(col) || col.cell || (key && slotNameSet.value.has(key))) {
      return col;
    }
    const className = typeof col.className === "string" ? col.className : "";
    const isMoney = className.includes("jg-col-role--money");
    const label = typeof col.title === "string" ? col.title : "";
    return {
      ...col,
      cell: (cellH: unknown, context: { row: TRow }) => {
        const raw = (context.row as Record<string, unknown>)[key];
        const text = raw === null || raw === undefined ? "" : String(raw).trim();
        if (!text || text === "—" || text === "-") {
          const empty = props.cellEmptyContent;
          if (typeof empty === "function") {
            return empty(cellH as never, context as never);
          }
          return empty ?? props.emptyCellText ?? "—";
        }
        return h(JgCopyText, {
          text,
          label,
          mono: !isMoney
        });
      }
    };
  });
});

const effectiveSort = computed<TableSort | undefined>(() => {
  if (props.preferences) {
    return unref(props.preferences.tDesignSort);
  }
  return props.sort;
});

const effectiveColumnSettings = computed<JgLedgerColumnSettingOption[]>(() => {
  if (props.preferences) {
    return unref(props.preferences.columnSettingsOptions);
  }
  return props.columnSettings ?? [];
});

const effectiveVisibleColumnKeys = computed<string[]>(() => {
  if (props.preferences) {
    return unref(props.preferences.visibleColumnKeys);
  }
  if (props.visibleColumnKeys) {
    return props.visibleColumnKeys;
  }
  return effectiveColumnSettings.value.map((col) => col.key);
});

const effectiveColumnOrder = computed<string[]>(() => {
  if (props.preferences) {
    return unref(props.preferences.columnOrder);
  }
  if (props.columnOrder) {
    return props.columnOrder;
  }
  return effectiveColumnSettings.value.map((col) => col.key);
});

const effectiveColumnWidths = computed<Record<string, number>>(() => {
  if (props.preferences) {
    return unref(props.preferences.columnWidths);
  }
  return props.columnWidths ?? {};
});

const canShowColumnSettings = computed(() => {
  if (effectiveColumnSettings.value.length === 0) return false;
  if (props.showColumnSettings !== undefined) return props.showColumnSettings;
  return true;
});

const hasToolbar = computed(() => {
  if (!props.showToolbar) return false;
  return Boolean(
    slots["toolbar-left"] ||
      slots["toolbar-right"] ||
      props.showDensityToggle ||
      canShowColumnSettings.value
  );
});

const wrapperClass = computed(() => attrs.class);
const wrapperStyle = computed(() => attrs.style as StyleValue);

const effectiveCellEmptyContent = computed(
  () => props.cellEmptyContent ?? props.emptyCellText
);

const effectiveMaxHeight = computed<string | number | undefined>(() => {
  if (props.maxHeight !== undefined) return props.maxHeight;
  if (props.height !== undefined) return undefined;
  if (props.scrollMode === "viewport") return LEDGER_VIEWPORT_MAX_HEIGHT;
  return undefined;
});

const rootClasses = computed(() => [
  "jg-ledger-table",
  effectiveDensity.value === "expanded"
    ? "jg-ledger-table--expanded"
    : "jg-ledger-table--standard",
  props.scrollMode === "viewport"
    ? "jg-ledger-table--viewport"
    : "jg-ledger-table--natural",
  wrapperClass.value
]);

const tableRegionClasses = computed(() => [
  "jg-table-region",
  "jg-ledger-table__region",
  props.tableWidthMode !== "auto" ? `jg-table-region--${props.tableWidthMode}` : "",
  props.hideMobileSwipeHint ? "jg-table-region--no-swipe-hint" : ""
]);

function handleDensityChange(value: string | number | boolean) {
  const next: PersonalTableDensity = value === "expanded" ? "expanded" : "standard";
  if (props.preferences) {
    props.preferences.setDensity(next);
  } else {
    localDensity.value = next;
  }
  emit("update:density", next);
}

function handleVisibleColumnsChange(keys: string[]) {
  if (props.preferences) {
    props.preferences.setVisibleColumnKeys(keys);
  }
  emit("update:visibleColumnKeys", keys);
}

function handleColumnOrderChange(order: string[]) {
  if (props.preferences) {
    props.preferences.setColumnOrder(order);
  }
  emit("update:columnOrder", order);
}

function handleColumnWidthsChange(widths: Record<string, number>) {
  if (props.preferences) {
    props.preferences.setColumnWidths(widths);
  }
  emit("update:columnWidths", widths);
}

function handleResetPreferences() {
  if (props.preferences) {
    props.preferences.resetPreferences();
  } else {
    localDensity.value = "standard";
  }
  emit("reset-preferences");
}

function handleColumnResizeChange(context: { columnsWidth: Record<string, number> }) {
  if (props.preferences) {
    props.preferences.onColumnResize(context);
  }
  emit("column-resize-change", context);
}

function handleSortChange(sort: TableSort, options?: unknown) {
  if (props.preferences) {
    props.preferences.onSortChange(sort);
  }
  emit("sort-change", sort, options);
}

function handleSelectChange(selectedRowKeys: Array<string | number>, options?: unknown) {
  emit("select-change", selectedRowKeys, options);
}

function handleExpandChange(expandedRowKeys: Array<string | number>, options?: unknown) {
  emit("expand-change", expandedRowKeys, options);
}

function handleActiveChange(highlightRowKeys: Array<string | number>, context?: unknown) {
  emit("active-change", highlightRowKeys, context);
}

function handleRowClick(context: unknown) {
  emit("row-click", context);
}

function handleRowDblclick(context: unknown) {
  emit("row-dblclick", context);
}

function handlePageChange(pageInfo: unknown, newDataSource?: unknown) {
  if (pageInfo && typeof pageInfo === "object") {
    const info = pageInfo as { current?: number; pageSize?: number };
    const nextCurrent = Number(info.current);
    const nextPageSize = Number(info.pageSize);
    if (Number.isFinite(nextCurrent) && nextCurrent > 0) {
      localPageCurrent.value = Math.floor(nextCurrent);
    }
    if (Number.isFinite(nextPageSize) && nextPageSize > 0) {
      localPageSize.value = Math.floor(nextPageSize);
    }
  }
  latestRenderedPageRows.value = Array.isArray(newDataSource) ? (newDataSource as TRow[]) : null;
  clearKeyboardActive();
  emit("page-change", pageInfo, newDataSource);
}

function handleTableChange(data: unknown, context?: unknown) {
  emit("change", data, context);
}

onMounted(() => {
  activeKeyboardTableRegistry.push(instanceKeyboardToken);
  applyHeaderScopes();
});

onBeforeUnmount(() => {
  const idx = activeKeyboardTableRegistry.indexOf(instanceKeyboardToken);
  if (idx >= 0) {
    activeKeyboardTableRegistry.splice(idx, 1);
  }
  if (activeKeyboardToken.value === instanceKeyboardToken) {
    activeKeyboardToken.value = null;
  }
});

onBeforeUpdate(() => {
  syncSlotNames();
});

onUpdated(() => {
  applyHeaderScopes();
});

watch(effectiveColumns, () => {
  void nextTick(applyHeaderScopes);
});

defineExpose({
  tableRef,
  refreshTable: () => tableRef.value?.refreshTable?.()
});
</script>

<template>
  <div
    :class="rootClasses"
    :style="wrapperStyle"
    :data-density="effectiveDensity"
    :data-scroll-mode="scrollMode"
  >
    <div
      v-if="hasToolbar"
      class="jg-ledger-table__toolbar"
    >
      <div class="jg-ledger-table__toolbar-left">
        <slot
          name="toolbar-left"
          :density="effectiveDensity"
        />
      </div>
      <div class="jg-ledger-table__toolbar-right">
        <slot
          name="toolbar-right"
          :density="effectiveDensity"
        />
        <t-radio-group
          v-if="showDensityToggle"
          variant="default-filled"
          size="small"
          class="jg-ledger-table__density-toggle"
          aria-label="表格内容显示模式"
          :value="effectiveDensity"
          @change="handleDensityChange"
        >
          <t-radio-button
            v-for="option in JG_LEDGER_DENSITY_OPTIONS"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </t-radio-button>
        </t-radio-group>
        <LedgerColumnSettings
          v-if="canShowColumnSettings"
          trigger-mode="popover"
          :trigger-label="columnSettingsLabel"
          :reset-label="resetPreferencesLabel"
          :columns="effectiveColumnSettings"
          :visible-column-keys="effectiveVisibleColumnKeys"
          :column-order="effectiveColumnOrder"
          :column-widths="effectiveColumnWidths"
          @update:visible-column-keys="handleVisibleColumnsChange"
          @update:column-order="handleColumnOrderChange"
          @update:column-widths="handleColumnWidthsChange"
          @reset="handleResetPreferences"
        />
      </div>
    </div>

    <div
      ref="regionRef"
      :class="tableRegionClasses"
      @pointerdown="claimKeyboardTableFocus"
      @focusin="claimKeyboardTableFocus"
    >
      <t-table
        ref="tableRef"
        :data="data"
        :columns="effectiveColumns"
        :row-key="rowKey"
        :loading="loading"
        :loading-props="loadingProps"
        :size="size"
        :hover="hover"
        :stripe="stripe"
        :bordered="bordered"
        :table-layout="tableLayout"
        :table-content-width="tableContentWidth"
        :resizable="resizable"
        :horizontal-scroll-affixed-bottom="horizontalScrollAffixedBottom"
        :header-affixed-top="headerAffixedTop"
        :footer-affixed-bottom="footerAffixedBottom"
        :foot-data="footData"
        :sort="effectiveSort"
        :empty="empty"
        :selected-row-keys="selectedRowKeys"
        :expanded-row-keys="expandedRowKeys"
        :expand-icon="expandIcon"
        :expand-on-row-click="expandOnRowClick"
        :cell-empty-content="effectiveCellEmptyContent"
        :max-height="effectiveMaxHeight"
        :height="height"
        :row-class-name="effectiveRowClassName"
        :row-attributes="rowAttributes"
        :pagination="pagination"
        :disable-data-page="disableDataPage"
        :scroll="scroll"
        :active-row-type="activeRowType"
        :select-on-row-click="selectOnRowClick"
        :aria-label="ariaLabel"
        @column-resize-change="handleColumnResizeChange"
        @sort-change="handleSortChange"
        @select-change="handleSelectChange"
        @expand-change="handleExpandChange"
        @active-change="handleActiveChange"
        @row-click="handleRowClick"
        @row-dblclick="handleRowDblclick"
        @page-change="handlePageChange"
        @change="handleTableChange"
      >
        <template
          v-for="slotName in slotNames"
          :key="slotName"
          #[slotName]="slotProps"
        >
          <slot
            :name="slotName"
            :density="effectiveDensity"
            :row="slotProps?.row"
            :col="slotProps?.col"
            :row-index="slotProps?.rowIndex"
            :col-index="slotProps?.colIndex"
            :index="slotProps?.index"
            :type="slotProps?.type"
            :value="slotProps?.value"
          />
        </template>
      </t-table>
    </div>
  </div>
</template>

<style scoped>
.jg-ledger-table {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.jg-ledger-table__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  background: var(--jg-color-bg-surface);
}

.jg-ledger-table__toolbar-left,
.jg-ledger-table__toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-ledger-table__toolbar-right {
  margin-left: auto;
}

.jg-ledger-table__region :deep(.t-table tbody > tr > td) {
  transition: background-color var(--jg-transition-fast);
}

.jg-ledger-table__region :deep(.t-table tbody > tr:nth-child(even) > td) {
  background: var(--jg-color-bg-zebra);
}

.jg-ledger-table__region :deep(.t-table tbody > tr:hover > td),
.jg-ledger-table__region :deep(.t-table tbody > tr.t-table__row--hover > td) {
  background: var(--jg-color-bg-table-hover);
}

.jg-ledger-table__region :deep(.t-table tbody > tr.jg-ledger-table__row--keyboard-active > td) {
  background: var(--jg-color-bg-brand-soft);
}

.jg-ledger-table__region :deep(.t-table tbody > tr.jg-ledger-table__row--keyboard-active > td:first-child) {
  border-left: 3px solid var(--jg-color-brand);
}

.jg-ledger-table__region :deep(.t-table tfoot td) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-primary);
  font-family: var(--jg-font-family-sans);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  word-break: keep-all;
  vertical-align: middle;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  border-bottom: 0;
}
</style>
