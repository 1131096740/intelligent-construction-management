<template>
  <section
    class="bill"
    :class="{ 'bill--file-dragover': fileDragOver }"
    aria-label="合同清单"
    @dragenter="onFileDragEnter"
    @dragover="onFileDragOver"
    @dragleave="onFileDragLeave"
    @drop="onFileDrop"
  >
    <div class="bill-toolbar">
      <div
        class="bill-actions"
        aria-label="清单导入导出"
      >
        <t-button
          size="small"
          variant="outline"
          :disabled="disabled"
          @click="fileInput?.click()"
        >
          导入 Excel (.xlsx/.csv)
        </t-button>
        <t-button
          size="small"
          variant="outline"
          :disabled="Boolean(exportDisabled)"
          @click="$emit('export')"
        >
          导出 Excel
        </t-button>
        <span
          v-if="!disabled"
          class="bill-import-hint"
        >
          支持将 .xlsx / .csv 文件直接拖入清单区导入
        </span>
        <!-- ui-rules-ignore: native-file-input -->
        <input
          ref="fileInput"
          type="file"
          accept=".xlsx,.csv"
          hidden
          @change="importFile"
        >
      </div>
      <div
        v-if="selection.size"
        class="bill-actions"
        aria-label="清单批量操作"
      >
        <strong role="status">已选 {{ selection.size }} 行</strong>
        <t-button
          size="small"
          variant="text"
          :disabled="disabled"
          @click="duplicateRows"
        >
          批量复制
        </t-button>
        <t-popconfirm
          content="确认删除已选中的清单行？删除后需重新录入。"
          :confirm-btn="{ content: '确认删除', theme: 'danger' }"
          cancel-btn="取消"
          @confirm="deleteRows"
        >
          <t-button
            size="small"
            variant="text"
            theme="danger"
            :disabled="disabled"
          >
            批量删除
          </t-button>
        </t-popconfirm>
        <t-button
          size="small"
          variant="text"
          @click="selection.clear()"
        >
          取消选择
        </t-button>
      </div>
    </div>

    <div
      v-if="fileDragOver"
      class="bill-drop-banner"
      role="status"
    >
      松开鼠标即可导入 Excel (.xlsx/.csv) 合同清单
    </div>
    <t-alert
      v-if="fileImportError"
      theme="warning"
      :close="true"
      :message="fileImportError"
      @close="fileImportError = ''"
    />

    <div
      v-if="!isCompact"
      ref="grid"
      class="bill-scroll jg-table-region jg-table-region--standard"
      tabindex="0"
      @paste="paste"
    >
      <t-table
        ref="tableRef"
        row-key="id"
        :data="modelValue.rows"
        :columns="tableColumns"
        :row-attributes="rowAttributes"
        :row-class-name="rowClassName"
        table-layout="fixed"
        :table-content-width="tableWidth"
        :max-height="modelValue.rows.length >= 60 ? 560 : undefined"
        :scroll="{ type: 'virtual', rowHeight: 42, bufferSize: 20, threshold: 60 }"
        bordered
        size="small"
        aria-label="合同清单明细"
      >
        <template #select-all>
          <t-checkbox
            :checked="allSelected"
            :indeterminate="selection.size > 0 && !allSelected"
            :disabled="disabled || !modelValue.rows.length"
            aria-label="选择所有行"
            @change="selectAll"
          />
        </template>
        <template #select-row="{ row, rowIndex }">
          <div class="row-control">
            <span
              class="drag-handle"
              :draggable="!disabled"
              title="拖动调整顺序"
              aria-hidden="true"
              @dragstart="startDrag($event, row.id)"
              @dragend="finishDrag"
            >⋮⋮</span>
            <t-checkbox
              :checked="selection.has(row.id)"
              :disabled="disabled"
              :aria-label="`选择第 ${rowIndex + 1} 行`"
              @change="(checked: boolean) => selectRow(row.id, checked)"
            />
          </div>
        </template>
        <template
          v-for="column in modelValue.columns"
          :key="column.id"
          #[headerSlot(column.id)]
        >
          <span v-if="column.locked">{{ column.name }}</span>
          <t-popup
            v-else
            :visible="columnEditor?.id === column.id"
            trigger="click"
            :z-index="2550"
            @visible-change="(visible: boolean) => editColumn(visible, column)"
          >
            <t-button
              size="small"
              variant="text"
              :disabled="disabled"
              :aria-label="`编辑列 ${column.name}`"
            >
              {{ column.name }}
            </t-button>
            <template #content>
              <div class="column-popover">
                <slot-editor />
              </div>
            </template>
          </t-popup>
        </template>
        <template #new-column>
          <t-popup
            :visible="columnEditor?.id === ''"
            trigger="click"
            :z-index="2550"
            @visible-change="(visible: boolean) => editColumn(visible)"
          >
            <t-button
              size="small"
              variant="text"
              :disabled="disabled"
            >
              + 新增列
            </t-button>
            <template #content>
              <div class="column-popover">
                <slot-editor />
              </div>
            </template>
          </t-popup>
        </template>
        <template
          v-for="(column, columnIndex) in modelValue.columns"
          :key="column.id"
          #[cellSlot(column.id)]="{ row, rowIndex }"
        >
          <div
            :class="{ numeric: column.type === 'number' }"
            :data-cell="`${rowIndex}-${columnIndex}`"
          >
            <t-popup
              v-if="isTagColumn(column)"
              trigger="click"
              :z-index="2550"
              :visible="editing?.row === rowIndex && editing?.column === columnIndex"
              @visible-change="(visible: boolean) => toggleTagEditor(visible, rowIndex, columnIndex)"
            >
              <t-button
                class="cell-button"
                size="small"
                variant="text"
                :disabled="disabled"
                :aria-label="cellLabel(rowIndex, column)"
                @keydown="navigate($event, rowIndex, columnIndex)"
              >
                <t-tag
                  v-for="tag in tagsFor(row, column)"
                  :key="tag"
                  size="small"
                  variant="light"
                  :theme="tagThemes[(column.options?.indexOf(tag) ?? 0) % tagThemes.length] ?? 'default'"
                >
                  {{ tag }}
                </t-tag>
                <span
                  v-if="!tagsFor(row, column).length"
                  class="empty-cell"
                >选择</span>
              </t-button>
              <template #content>
                <div class="column-popover">
                  <div
                    v-for="option in column.options"
                    :key="option"
                  >
                    <t-checkbox
                      v-if="column.type === 'multi_select'"
                      :checked="tagsFor(row, column).includes(option)"
                      @change="toggleTag(row, column, option)"
                    >
                      {{ option }}
                    </t-checkbox>
                    <t-button
                      v-else
                      size="small"
                      variant="text"
                      :theme="row.cells[column.id] === option ? 'primary' : 'default'"
                      @click="toggleTag(row, column, option)"
                    >
                      {{ option }}
                    </t-button>
                  </div>
                  <label
                    class="column-field"
                    @keydown.enter="enterTag($event, row, column)"
                  >新标签
                    <t-input
                      v-model="newTag"
                      size="small"
                      placeholder="输入后按回车添加"
                    />
                  </label>
                </div>
              </template>
            </t-popup>
            <span
              v-else-if="isCalculatedColumn(column)"
              class="calculated-cell"
            >{{ formatNotionBillCell(column, row.cells[column.id]) }}</span>
            <label
              v-else-if="editing?.row === rowIndex && editing?.column === columnIndex"
              class="cell-edit"
              @keydown="navigate($event, rowIndex, columnIndex)"
            >
              <span class="cell-label">{{ cellLabel(rowIndex, column) }}</span>
              <TAutoComplete
                v-if="column.systemKey === 'taxRate'"
                v-model="entry"
                :options="taxPresetOptions"
                :filterable="false"
                size="small"
                @change="(value: unknown) => onDesktopTextInput(rowIndex, columnIndex, String(value ?? ''))"
                @select="(value: string) => selectTaxPreset(value, rowIndex, columnIndex)"
                @blur="commitEdit(rowIndex, columnIndex)"
              />
              <t-input
                v-else
                v-model="entry"
                size="small"
                placeholder=""
                :align="column.type === 'number' ? 'right' : 'left'"
                @change="(value: unknown) => onDesktopTextInput(rowIndex, columnIndex, String(value ?? ''))"
                @blur="commitEdit(rowIndex, columnIndex)"
              />
            </label>
            <div
              v-else
              class="cell-display"
            >
              <t-button
                class="cell-button"
                size="small"
                variant="text"
                :disabled="disabled"
                :aria-label="cellLabel(rowIndex, column)"
                @click="editCell(rowIndex, columnIndex)"
                @keydown="navigate($event, rowIndex, columnIndex)"
              >
                {{ formatNotionBillCell(column, row.cells[column.id]) }}
              </t-button>
              <t-button
                v-if="column.systemKey === 'amountInclTax' && row.amountManual"
                size="small"
                variant="text"
                theme="primary"
                title="恢复自动计算"
                aria-label="手动金额，恢复自动计算"
                :disabled="disabled"
                @mousedown="keepCellFocus"
                @click="resetAmount(row)"
              >
                手动 ↺
              </t-button>
            </div>
          </div>
        </template>
        <template #empty>
          <span class="empty-cell">尚无清单项目</span>
        </template>
        <template #bottomContent>
          <t-button
            size="small"
            variant="text"
            :disabled="disabled"
            @click="addRow(true)"
          >
            + 添加一行
          </t-button>
        </template>
      </t-table>
    </div>

    <div
      v-else
      class="bill-mobile-cards"
      aria-label="合同清单逐项卡片"
    >
      <p
        v-if="!modelValue.rows.length"
        class="bill-mobile-empty"
      >
        尚无清单项目，点击下方按钮逐项添加。
      </p>
      <article
        v-for="(row, rowIndex) in modelValue.rows"
        :key="row.id"
        class="bill-mobile-card"
        :class="{ 'bill-mobile-card--selected': selection.has(row.id) }"
      >
        <header class="bill-mobile-card__head">
          <div class="bill-mobile-card__title">
            <t-checkbox
              :checked="selection.has(row.id)"
              :disabled="disabled"
              :aria-label="`选择第 ${rowIndex + 1} 项`"
              @change="(checked: boolean) => selectRow(row.id, checked)"
            />
            <strong>第 {{ rowIndex + 1 }} 项</strong>
          </div>
          <div class="bill-mobile-card__head-actions">
            <t-button
              size="small"
              variant="text"
              :disabled="disabled"
              @click="duplicateSingleRow(row)"
            >
              复制
            </t-button>
            <t-popconfirm
              content="确认删除该清单项？"
              :confirm-btn="{ content: '确认删除', theme: 'danger' }"
              cancel-btn="取消"
              @confirm="deleteSingleRow(row.id)"
            >
              <t-button
                size="small"
                variant="text"
                theme="danger"
                :disabled="disabled"
              >
                删除
              </t-button>
            </t-popconfirm>
          </div>
        </header>

        <div class="bill-mobile-card__fields">
          <div
            v-for="column in modelValue.columns"
            :key="column.id"
            class="bill-mobile-field"
            :class="{ 'bill-mobile-field--full': isMobileFullWidthColumn(column) }"
          >
            <div class="bill-mobile-field__label-row">
              <span class="bill-mobile-field__label">{{ column.name }}</span>
              <t-button
                v-if="column.systemKey === 'amountInclTax' && row.amountManual"
                size="small"
                variant="text"
                theme="primary"
                :disabled="disabled"
                @click="resetAmount(row)"
              >
                恢复自动
              </t-button>
            </div>
            <span
              v-if="isCalculatedColumn(column)"
              class="bill-mobile-field__readonly"
            >
              {{ formatNotionBillCell(column, row.cells[column.id]) || "—" }}
            </span>
            <t-select
              v-else-if="isTagColumn(column)"
              size="small"
              :multiple="column.type === 'multi_select'"
              creatable
              filterable
              clearable
              :disabled="disabled"
              :model-value="mobileTagValue(row, column)"
              :options="(column.options ?? []).map((opt) => ({ label: opt, value: opt }))"
              :placeholder="`选择或输入${column.name}`"
              @change="(val: unknown) => updateMobileTagCell(row, column, val)"
            />
            <TAutoComplete
              v-else-if="column.systemKey === 'taxRate'"
              size="small"
              :disabled="disabled"
              :model-value="mobileTextValue(row, column)"
              :options="taxPresetOptions"
              :filterable="false"
              placeholder="如 13%"
              @change="(val: unknown) => onMobileTextInput(row, column, String(val ?? ''))"
              @blur="commitMobileTextCell(row, column)"
            />
            <t-input
              v-else
              size="small"
              :disabled="disabled"
              :model-value="mobileTextValue(row, column)"
              :align="column.type === 'number' ? 'right' : 'left'"
              :inputmode="column.type === 'number' ? 'decimal' : undefined"
              :placeholder="`填写${column.name}`"
              @change="(val: unknown) => onMobileTextInput(row, column, String(val ?? ''))"
              @blur="commitMobileTextCell(row, column)"
            />
          </div>
        </div>
      </article>

      <t-button
        variant="outline"
        theme="primary"
        block
        :disabled="disabled"
        @click="addRow(false)"
      >
        + 添加一项明细
      </t-button>
    </div>

    <div
      class="bill-summary"
      aria-live="polite"
    >
      <span>共 {{ modelValue.rows.length }} 项</span>
      <span>不含税合价合计：<strong>¥{{ formatNotionBillMoney(modelValue.totalAmountExclTaxYuan) }}</strong></span>
      <span>税金合计：<strong>¥{{ formatNotionBillMoney(modelValue.totalTaxAmountYuan) }}</strong></span>
      <span>含税合价合计：<strong>¥{{ formatNotionBillMoney(modelValue.totalAmountInclTaxYuan) }}</strong></span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { AutoComplete as TAutoComplete } from "tdesign-vue-next";
import { computed, defineComponent, h, nextTick, reactive, ref, watch } from "vue";
import { Button, Input, Popconfirm, Select, Textarea } from "tdesign-vue-next";
import type { NotionBillColumn, NotionBillDocument, NotionBillRow } from "../../../api/simple-contract-workbench.api";
import { formatNotionBillCell, formatNotionBillMoney, notionBillTaxPresets } from "@jiangkong/shared-domain";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { billCellValue, newBillRow, parseSpreadsheet, pasteBillCells, priceBill, setBillCell, tagNames } from "./notion-bill.utils";

const props = defineProps<{ modelValue: NotionBillDocument; disabled?: boolean; exportDisabled?: boolean; defaultTaxRate?: string }>();
const emit = defineEmits<{
  "update:modelValue": [bill: NotionBillDocument];
  import: [file: File];
  export: [];
}>();
const isCompact = useCompactViewport();
const fileInput = ref<HTMLInputElement>();
const grid = ref<HTMLElement>();
const tableRef = ref<{ scrollToElement?: (params: { index?: number; behavior?: "auto" | "smooth" }) => void }>();
const selection = reactive(new Set<string>());
const allSelected = computed(() => props.modelValue.rows.length > 0 && selection.size === props.modelValue.rows.length);
const taxPresetOptions = notionBillTaxPresets.map(rate => `${rate}%`);
const editing = ref<{ row: number; column: number }>();
const entry = ref("");
const newTag = ref("");
const dragging = ref("");
const dropTarget = ref<{ id: string; after: boolean }>();
const columnEditor = ref<{ id: string; name: string; type: NotionBillColumn["type"]; options: string }>();
const columnTypes = [
  { label: "文本", value: "text" }, { label: "数字", value: "number" },
  { label: "单选", value: "select" }, { label: "多选标签", value: "multi_select" }
];
const tagThemes = ["primary", "success", "warning", "danger", "default"] as const;

const headerSlot = (id: string) => `header-${id}`;
const cellSlot = (id: string) => `cell-${id}`;
const tableColumns = computed(() => [
  { colKey: "select", title: "select-all", cell: "select-row", width: 72, fixed: "left" as const },
  ...props.modelValue.columns.map(column => ({
    colKey: column.id, title: headerSlot(column.id), cell: cellSlot(column.id), width: column.width ?? (column.type === "number" ? 144 : 152),
    fixed: column.systemKey === "name" ? "left" as const : undefined,
    align: column.type === "number" ? "right" as const : "left" as const
  })),
  { colKey: "column-controls", title: "new-column", width: 104 }
]);
const tableWidth = computed(() => `${tableColumns.value.reduce((sum, column) => sum + column.width, 0)}px`);

function rowClassName({ row }: { row: NotionBillRow }) {
  return {
    selected: selection.has(row.id),
    "drop-before": dropTarget.value?.id === row.id && !dropTarget.value.after,
    "drop-after": dropTarget.value?.id === row.id && dropTarget.value.after
  };
}

function rowAttributes({ row }: { row: NotionBillRow }) {
  return { onDragover: (event: DragEvent) => markDrop(event, row.id), onDrop: (event: DragEvent) => dropRow(event, row.id) };
}

watch(() => props.modelValue.rows, rows => {
  const ids = new Set(rows.map(row => row.id));
  for (const id of selection) if (!ids.has(id)) selection.delete(id);
});

function update(rows = props.modelValue.rows, columns = props.modelValue.columns) {
  emit("update:modelValue", priceBill({ ...props.modelValue, rows, columns }));
}

function cellLabel(row: number, column: NotionBillColumn) {
  return `第 ${row + 1} 行 ${column.name}`;
}

function selectRow(id: string, checked: boolean) {
  if (checked) selection.add(id);
  else selection.delete(id);
}

function selectAll(checked: boolean) {
  selection.clear();
  if (checked) props.modelValue.rows.forEach(row => selection.add(row.id));
}

function duplicateRows() {
  update(props.modelValue.rows.flatMap(row => selection.has(row.id)
    ? [row, { ...row, id: crypto.randomUUID(), cells: { ...row.cells } }] : [row]));
  selection.clear();
}

function deleteRows() {
  update(props.modelValue.rows.filter(row => !selection.has(row.id)));
  selection.clear();
  editing.value = undefined;
}

async function addRow(focus = false) {
  const index = props.modelValue.rows.length;
  update([...props.modelValue.rows, newBillRow(props.defaultTaxRate)]);
  await nextTick();
  if (focus) editCell(index, 0);
}

function sourceRow(row: NotionBillRow): NotionBillRow {
  return props.modelValue.rows.find(item => item.id === row.id) ?? row;
}

function changeRow(row: NotionBillRow, replacement: NotionBillRow, columns = props.modelValue.columns) {
  update(props.modelValue.rows.map(item => item.id === row.id ? replacement : item), columns);
}

function keepCellFocus(event: MouseEvent) {
  event.preventDefault();
}

function resetAmount(row: NotionBillRow) {
  const clean = sourceRow(row);
  changeRow(clean, { ...clean, amountManual: false });
}

function isMobileFullWidthColumn(column: NotionBillColumn): boolean {
  if (column.type === "number") return false;
  return (
    column.systemKey === "name" ||
    column.systemKey === "spec" ||
    column.systemKey === "remark" ||
    column.type === "multi_select"
  );
}

function duplicateSingleRow(row: NotionBillRow) {
  const copy: NotionBillRow = { ...row, id: crypto.randomUUID(), cells: { ...row.cells } };
  const idx = props.modelValue.rows.findIndex((item) => item.id === row.id);
  const next = [...props.modelValue.rows];
  next.splice(idx >= 0 ? idx + 1 : next.length, 0, copy);
  update(next);
}

function deleteSingleRow(rowId: string) {
  selection.delete(rowId);
  update(props.modelValue.rows.filter((item) => item.id !== rowId));
}

function mobileTagValue(row: NotionBillRow, column: NotionBillColumn): string | string[] {
  const tags = tagsFor(row, column);
  return column.type === "multi_select" ? tags : (tags[0] ?? "");
}

const mobileTextDrafts = ref<Record<string, string>>({});

function mobileCellKey(row: NotionBillRow, column: NotionBillColumn): string {
  return `${row.id}:${column.id}`;
}

function mobileTextValue(row: NotionBillRow, column: NotionBillColumn): string {
  const key = mobileCellKey(row, column);
  if (Object.hasOwn(mobileTextDrafts.value, key)) {
    return mobileTextDrafts.value[key]!;
  }
  return String(row.cells[column.id] ?? "");
}

function isIntermediateDecimalInput(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed) return false;
  return /^-?(?:\.|\d+\.|\d*\.\d*0)$/u.test(trimmed);
}

function isIncompleteDecimalInput(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (!trimmed) return false;
  return /^-?(?:\.|\d+\.)$/u.test(trimmed);
}

function clearMobileTextDraft(key: string) {
  if (!Object.hasOwn(mobileTextDrafts.value, key)) return;
  const next = { ...mobileTextDrafts.value };
  delete next[key];
  mobileTextDrafts.value = next;
}

function onMobileTextInput(row: NotionBillRow, column: NotionBillColumn, rawValue: string) {
  const key = mobileCellKey(row, column);
  const isDecimalField = column.type === "number" || column.systemKey === "taxRate";
  if (isDecimalField) {
    if (isIncompleteDecimalInput(rawValue)) {
      mobileTextDrafts.value = { ...mobileTextDrafts.value, [key]: rawValue };
      return;
    }
    if (isIntermediateDecimalInput(rawValue)) {
      mobileTextDrafts.value = { ...mobileTextDrafts.value, [key]: rawValue };
      updateMobileTextCell(row, column, rawValue);
      return;
    }
    clearMobileTextDraft(key);
  }
  updateMobileTextCell(row, column, rawValue);
}

function commitMobileTextCell(row: NotionBillRow, column: NotionBillColumn) {
  const key = mobileCellKey(row, column);
  if (!Object.hasOwn(mobileTextDrafts.value, key)) return;
  const draft = mobileTextDrafts.value[key]!;
  clearMobileTextDraft(key);
  updateMobileTextCell(row, column, draft);
}

function updateMobileTextCell(row: NotionBillRow, column: NotionBillColumn, rawValue: string) {
  const clean = sourceRow(row);
  const value = billCellValue(column, rawValue);
  if (clean.cells[column.id] === value || (clean.cells[column.id] === undefined && value === "")) {
    return;
  }
  const replacement = { ...clean, cells: { ...clean.cells } };
  setBillCell(replacement, column, value);
  changeRow(clean, replacement);
}

function updateMobileTagCell(row: NotionBillRow, column: NotionBillColumn, rawValue: unknown) {
  const clean = sourceRow(row);
  const values = Array.isArray(rawValue)
    ? rawValue.map((item) => String(item ?? "").trim()).filter(Boolean)
    : typeof rawValue === "string" && rawValue.trim()
      ? [rawValue.trim()]
      : [];
  const existingOptions = new Set(column.options ?? []);
  const added = values.filter((val) => !existingOptions.has(val));
  const nextColumns = added.length
    ? props.modelValue.columns.map((item) =>
        item.id === column.id ? { ...item, options: [...(item.options ?? []), ...added] } : item
      )
    : props.modelValue.columns;
  const nextCellValue = column.type === "multi_select" ? values : (values[0] ?? "");
  changeRow(clean, { ...clean, cells: { ...clean.cells, [column.id]: nextCellValue } }, nextColumns);
}

function focusCell(row: number, column: number, selector: string) {
  void nextTick(() => {
    const existing = grid.value?.querySelector<HTMLElement>(`[data-cell="${row}-${column}"] ${selector}`);
    if (existing) {
      existing.focus();
      return;
    }
    tableRef.value?.scrollToElement?.({ index: row, behavior: "auto" });
    void nextTick(() => grid.value?.querySelector<HTMLElement>(`[data-cell="${row}-${column}"] ${selector}`)?.focus());
  });
}

let editStartRowSnapshot: { rowId: string; row: NotionBillRow } | undefined;

function editCell(row: number, column: number) {
  const field = props.modelValue.columns[column];
  if (props.disabled || !field || isCalculatedColumn(field) || !props.modelValue.rows[row]) return;
  editing.value = { row, column };
  if (isTagColumn(field)) {
    editStartRowSnapshot = undefined;
    newTag.value = "";
    focusCell(row, column, "button");
    return;
  }
  const source = props.modelValue.rows[row];
  editStartRowSnapshot = {
    rowId: source.id,
    row: { ...source, cells: { ...source.cells } }
  };
  entry.value = String(source.cells[field.id] ?? "");
  focusCell(row, column, "input");
}

function onDesktopTextInput(rowIndex: number, columnIndex: number, rawValue: string) {
  if (editing.value?.row !== rowIndex || editing.value.column !== columnIndex) return;
  entry.value = rawValue;
  const row = props.modelValue.rows[rowIndex];
  const column = props.modelValue.columns[columnIndex];
  if (!row || !column) return;
  const isNumericField = column.type === "number" || column.systemKey === "taxRate";
  if (!isNumericField || isIncompleteDecimalInput(rawValue)) return;
  const current = row.cells[column.id];
  const value = billCellValue(column, rawValue);
  if (current === value || (current === undefined && value === "")) return;
  const replacement = { ...row, cells: { ...row.cells } };
  setBillCell(replacement, column, value);
  changeRow(row, replacement);
}

function commitEdit(rowIndex: number, columnIndex: number) {
  if (editing.value?.row !== rowIndex || editing.value.column !== columnIndex) return;
  editing.value = undefined;
  editStartRowSnapshot = undefined;
  const row = props.modelValue.rows[rowIndex];
  const column = props.modelValue.columns[columnIndex];
  const current = row.cells[column.id];
  const value = billCellValue(column, entry.value);
  if (current === value || (current === undefined && value === "")) return;
  const replacement = { ...row, cells: { ...row.cells } };
  setBillCell(replacement, column, value);
  changeRow(row, replacement);
}

function selectTaxPreset(value: string, row: number, column: number) {
  entry.value = value;
  commitEdit(row, column);
  focusCell(row, column, "button");
}

function isCalculatedColumn(column: NotionBillColumn) {
  return column.systemKey === "amountExclTax" || column.systemKey === "taxAmount";
}

async function navigate(event: KeyboardEvent, row: number, column: number) {
  if (event.isComposing || !["Tab", "Enter", "Escape"].includes(event.key)) return;
  const tag = isTagColumn(props.modelValue.columns[column]);
  if (event.key === "Enter" && (tag || editing.value?.row !== row || editing.value.column !== column)) return;
  if (event.key === "Escape") {
    const snapshot = editStartRowSnapshot;
    editStartRowSnapshot = undefined;
    editing.value = undefined;
    if (snapshot) {
      const currentRow = props.modelValue.rows[row];
      if (currentRow && currentRow.id === snapshot.rowId) {
        changeRow(currentRow, { ...snapshot.row, cells: { ...snapshot.row.cells } });
      }
    }
    focusCell(row, column, "button");
    return;
  }
  if (event.key === "Tab") {
    const columns = props.modelValue.columns;
    const direction = event.shiftKey ? -1 : 1;
    const end = props.modelValue.rows.length * columns.length;
    let next = row * columns.length + column + direction;
    while (next >= 0 && next < end && isCalculatedColumn(columns[next % columns.length])) next += direction;
    if (next < 0 || next >= end) return;
    event.preventDefault();
    if (!tag) commitEdit(row, column);
    await nextTick();
    editCell(Math.floor(next / props.modelValue.columns.length), next % props.modelValue.columns.length);
    return;
  }
  event.preventDefault();
  commitEdit(row, column);
  await nextTick();
  if (row + 1 === props.modelValue.rows.length) await addRow();
  editCell(row + 1, column);
}

function isTagColumn(column: Pick<NotionBillColumn, "type">) {
  return column.type === "select" || column.type === "multi_select";
}

function tagsFor(row: NotionBillRow, column: NotionBillColumn): string[] {
  const value = row.cells[column.id];
  return Array.isArray(value) ? value : value ? [String(value)] : [];
}

function toggleTagEditor(visible: boolean, row: number, column: number) {
  if (visible) editCell(row, column);
  else if (editing.value?.row === row && editing.value.column === column) editing.value = undefined;
}

function toggleTag(row: NotionBillRow, column: NotionBillColumn, tag: string) {
  const clean = sourceRow(row);
  const tags = tagsFor(clean, column);
  const value = column.type === "select" ? tags.includes(tag) ? "" : tag
    : tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag];
  changeRow(clean, { ...clean, cells: { ...clean.cells, [column.id]: value } });
  if (column.type === "select") editing.value = undefined;
}

function enterTag(event: KeyboardEvent, row: NotionBillRow, column: NotionBillColumn) {
  if (event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  createTag(row, column);
}

function createTag(row: NotionBillRow, column: NotionBillColumn) {
  const clean = sourceRow(row);
  const tag = newTag.value.trim();
  if (!tag) return;
  const columns = props.modelValue.columns.map(item => item.id === column.id
    ? { ...item, options: [...new Set([...(item.options ?? []), tag])] } : item);
  const value = column.type === "select" ? tag : [...new Set([...tagsFor(clean, column), tag])];
  changeRow(clean, { ...clean, cells: { ...clean.cells, [column.id]: value } }, columns);
  newTag.value = "";
  if (column.type === "select") editing.value = undefined;
}

function editColumn(visible: boolean, column?: NotionBillColumn) {
  const id = column?.id ?? "";
  if (visible) columnEditor.value = { id, name: column?.name ?? "", type: column?.type ?? "text", options: column?.options?.join("，") ?? "" };
  else if (columnEditor.value?.id === id) columnEditor.value = undefined;
}

function saveColumn() {
  const editor = columnEditor.value;
  if (!editor?.name.trim()) return;
  const column: NotionBillColumn = { id: editor.id || crypto.randomUUID(), name: editor.name.trim(), type: editor.type };
  if (isTagColumn(column)) column.options = tagNames(editor.options);
  if (!editor.id) update(props.modelValue.rows, [...props.modelValue.columns, column]);
  else {
    const options = new Set(column.options);
    const rows = isTagColumn(column) ? props.modelValue.rows.map(row => {
      const tags = tagsFor(row, column).filter(tag => options.has(tag));
      return { ...row, cells: { ...row.cells, [column.id]: column.type === "select" ? tags[0] ?? "" : tags } };
    }) : props.modelValue.rows;
    update(rows, props.modelValue.columns.map(item => item.id === column.id ? { ...item, ...column } : item));
  }
  columnEditor.value = undefined;
}

function deleteColumn(id: string) {
  const rows = props.modelValue.rows.map(row => {
    const cells = { ...row.cells };
    delete cells[id];
    return { ...row, cells };
  });
  update(rows, props.modelValue.columns.filter(column => column.id !== id));
  columnEditor.value = undefined;
}

const SlotEditor = defineComponent({
  setup() {
    return () => {
      const editor = columnEditor.value;
      if (!editor) return;
      return [
        h("label", { class: "column-field" }, ["列名", h(Input, {
          modelValue: editor.name, "onUpdate:modelValue": (name: string) => { editor.name = name; }, placeholder: "列名"
        })]),
        !editor.id && h("label", { class: "column-field" }, ["列类型", h(Select, {
          modelValue: editor.type, "onUpdate:modelValue": (type: NotionBillColumn["type"]) => { editor.type = type; }, options: columnTypes
        })]),
        isTagColumn(editor) && h("label", { class: "column-field" }, ["标签选项", h(Textarea, {
          modelValue: editor.options, "onUpdate:modelValue": (options: string) => { editor.options = options; },
          placeholder: "以逗号或换行分隔标签"
        })]),
        h("div", { class: "bill-actions" }, [
          h(Button, { size: "small", theme: "primary", disabled: !editor.name.trim(), onClick: saveColumn }, () => editor.id ? "保存列" : "添加列"),
          editor.id && h(Popconfirm, {
            content: "确认删除该列及此列下所有数据？",
            confirmBtn: { content: "确认删除", theme: "danger" },
            cancelBtn: "取消",
            onConfirm: () => deleteColumn(editor.id)
          }, {
            default: () => h(Button, { size: "small", variant: "text", theme: "danger" }, () => "删除列")
          })
        ])
      ];
    };
  }
});

function paste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (props.disabled || !/[\t\n]/u.test(text.replace(/\r?\n$/u, ""))) return;
  event.preventDefault();
  const cell = (event.target as HTMLElement)?.closest<HTMLElement>("[data-cell]");
  const [row, column] = cell?.dataset.cell?.split("-").map(Number) ?? [props.modelValue.rows.length, 0];
  editing.value = undefined;
  emit("update:modelValue", pasteBillCells(props.modelValue, parseSpreadsheet(text, "\t"), row, column, props.defaultTaxRate));
}

const fileDragOver = ref(false);
const fileImportError = ref("");
let fileDragDepth = 0;

function isSupportedSpreadsheetFile(file: File): boolean {
  return /\.(?:xlsx|csv)$/iu.test(file.name.trim());
}

function isFileDragEvent(event: DragEvent): boolean {
  if (props.disabled || dragging.value) return false;
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}

function onFileDragEnter(event: DragEvent) {
  if (!isFileDragEvent(event)) return;
  event.preventDefault();
  fileDragDepth += 1;
  fileDragOver.value = true;
}

function onFileDragOver(event: DragEvent) {
  if (!isFileDragEvent(event)) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
  fileDragOver.value = true;
}

function onFileDragLeave(event: DragEvent) {
  if (!isFileDragEvent(event) && !fileDragOver.value) return;
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0) {
    fileDragOver.value = false;
  }
}

function onFileDrop(event: DragEvent) {
  if (!isFileDragEvent(event)) return;
  event.preventDefault();
  fileDragDepth = 0;
  fileDragOver.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (!isSupportedSpreadsheetFile(file)) {
    fileImportError.value = `仅支持拖入 .xlsx 或 .csv 表格文件（当前文件：${file.name || "未命名文件"}）`;
    return;
  }
  fileImportError.value = "";
  emit("import", file);
}

function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    fileImportError.value = "";
    emit("import", file);
  }
  input.value = "";
}

function startDrag(event: DragEvent, id: string) {
  if (props.disabled || !event.dataTransfer) return;
  dragging.value = id;
  event.dataTransfer.setData("text/plain", id);
  event.dataTransfer.effectAllowed = "move";
}

function markDrop(event: DragEvent, id: string) {
  if (!dragging.value) return;
  event.preventDefault();
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  dropTarget.value = { id, after: event.clientY > bounds.top + bounds.height / 2 };
}

function dropRow(event: DragEvent, id: string) {
  const dragged = props.modelValue.rows.find(row => row.id === dragging.value);
  if (!dragged) return;
  event.preventDefault();
  if (dragged.id !== id) {
    const rows = props.modelValue.rows.filter(row => row !== dragged);
    const index = rows.findIndex(row => row.id === id);
    rows.splice(index + (dropTarget.value?.after ? 1 : 0), 0, dragged);
    update(rows);
  }
  finishDrag();
}

function finishDrag() {
  dragging.value = "";
  dropTarget.value = undefined;
}
</script>

<style scoped>
.bill { display: grid; gap: var(--jg-space-md); min-width: 0; }
.bill--file-dragover { outline: var(--jg-border-width-accent) dashed var(--jg-color-border-strong); outline-offset: var(--jg-space-xs); border-radius: var(--jg-radius-panel); }
.bill-import-hint { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.bill-drop-banner { padding: var(--jg-space-xs) var(--jg-space-md); border: var(--jg-border-width-base) dashed var(--jg-color-border-strong); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); color: var(--jg-color-text-primary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.bill-toolbar, .bill-actions, .bill-summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.bill-toolbar, .bill-summary { justify-content: space-between; }
.bill-summary { padding: var(--jg-space-sm) var(--jg-space-md); background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.bill-summary strong { color: var(--jg-color-text-primary); font-variant-numeric: tabular-nums; }
.bill-scroll { border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); background: var(--jg-color-bg-panel); }
.bill-scroll :deep(th) { background: var(--jg-color-bg-muted); color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); white-space: nowrap; }
.bill-scroll :deep(td) { padding-block: var(--jg-space-xs); height: var(--jg-layout-table-row-height); }
.row-control { white-space: nowrap; }
.drag-handle { margin-inline-end: var(--jg-space-xs); color: var(--jg-color-text-muted); cursor: grab; }
.numeric { text-align: end; font-variant-numeric: tabular-nums; }
.numeric :deep(input) { text-align: end; }
.calculated-cell { padding-inline: var(--jg-space-xs); }
.cell-display { display: flex; align-items: center; }
.cell-button { flex: 1; height: auto; padding-block: var(--jg-space-xs); padding-inline: var(--jg-space-xs); justify-content: flex-start; min-height: var(--jg-layout-control-min-height); min-width: 0; white-space: normal; line-height: var(--jg-line-height-body); text-align: start; }
.cell-button :deep(.t-button__text) { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs); overflow-wrap: anywhere; }
.numeric .cell-button { justify-content: flex-end; text-align: end; }
.cell-edit { display: block; padding-inline: var(--jg-space-xs); }
.cell-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.column-field { display: grid; gap: var(--jg-space-xs); }
.empty-cell { color: var(--jg-color-text-muted); }
.bill-scroll :deep(.selected td) { background: var(--jg-color-bg-brand-soft); }
.bill-scroll :deep(.drop-before td) { border-top: var(--jg-border-width-accent) solid var(--jg-color-brand); }
.bill-scroll :deep(.drop-after td) { border-bottom: var(--jg-border-width-accent) solid var(--jg-color-brand); }
.column-popover { display: grid; min-width: var(--jg-layout-form-field-min-width-wide); max-height: 50vh; overflow-y: auto; gap: var(--jg-space-sm); padding: var(--jg-space-sm); }
.bill-mobile-cards { display: grid; gap: var(--jg-space-sm); min-width: 0; }
.bill-mobile-empty { margin: 0; padding: var(--jg-space-md); border: var(--jg-border-width-base) dashed var(--jg-color-border); border-radius: var(--jg-radius-panel); text-align: center; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.bill-mobile-card { display: grid; gap: var(--jg-space-sm); padding: var(--jg-space-md); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); background: var(--jg-color-bg-panel); min-width: 0; }
.bill-mobile-card--selected { border-color: var(--jg-color-brand); background: var(--jg-color-bg-brand-soft); }
.bill-mobile-card__head { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-xs); padding-bottom: var(--jg-space-xs); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.bill-mobile-card__title { display: inline-flex; align-items: center; gap: var(--jg-space-xs); font-size: var(--jg-font-size-body); color: var(--jg-color-text-primary); }
.bill-mobile-card__head-actions { display: inline-flex; align-items: center; gap: var(--jg-space-xs); }
.bill-mobile-card__fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--jg-space-sm); min-width: 0; }
.bill-mobile-field { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.bill-mobile-field--full { grid-column: 1 / -1; }
.bill-mobile-field__label-row { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-xs); }
.bill-mobile-field__label { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-mini); }
.bill-mobile-field__readonly { display: inline-flex; align-items: center; justify-content: flex-end; min-height: 28px; padding: 0 var(--jg-space-xs); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); color: var(--jg-color-text-primary); font-size: var(--jg-font-size-meta); font-variant-numeric: tabular-nums; }
</style>
