<script setup lang="ts" generic="TRow extends TableRowData = TableRowData">
import {
  computed,
  nextTick,
  onMounted,
  onUpdated,
  provide,
  ref,
  unref,
  useAttrs,
  useSlots,
  watch,
  type StyleValue
} from "vue";
import type { PrimaryTableCol, TableRowData, TableSort } from "tdesign-vue-next";
import { LEDGER_VIEWPORT_MAX_HEIGHT } from "../lib/ledger-totals";
import type { PersonalTableDensity } from "../app/personal-table-preferences";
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

const effectiveColumns = computed<PrimaryTableCol<TRow>[]>(() => {
  if (props.preferences) {
    return unref(props.preferences.resolvedColumns);
  }
  return props.columns ?? [];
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

const RESERVED_TOOLBAR_SLOTS = new Set(["toolbar-left", "toolbar-right"]);

function getForwardedTableSlotNames(currentSlots: Record<string, unknown>): string[] {
  return Object.keys(currentSlots).filter((name) => !RESERVED_TOOLBAR_SLOTS.has(name));
}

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
  emit("page-change", pageInfo, newDataSource);
}

function handleTableChange(data: unknown, context?: unknown) {
  emit("change", data, context);
}

onMounted(() => {
  applyHeaderScopes();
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
        :row-class-name="rowClassName"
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
          v-for="slotName in getForwardedTableSlotNames($slots)"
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
