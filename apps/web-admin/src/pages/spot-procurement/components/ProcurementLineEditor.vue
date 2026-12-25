<script setup lang="ts">
import { formatUnknownApiError } from "../../../api/error-message";
import { computed, defineAsyncComponent, nextTick, ref } from "vue";
import { calculateBusinessLineAmount, normalizeBusinessAmount, normalizeBusinessQuantity, sumBusinessAmounts } from "@jiangkong/shared-domain";
import { vInputMode } from "../../../lib/input-mode";
import JgBusinessGridSelectionCell from "../../../components/JgBusinessGridSelectionCell.vue";
import JgBusinessGridRowActionsCell from "../../../components/JgBusinessGridRowActionsCell.vue";
import {
  applyJgBusinessGridLiveEdit,
  createJgBusinessGridTemplate,
  normalizeLivePreviewDecimalText,
  type JgBusinessGridColumn,
  type JgBusinessGridLiveEdit
} from "../../../components/jg-business-grid.config";
const JgBusinessGrid = defineAsyncComponent(() => import("../../../components/JgBusinessGrid.vue").then((m) => m.default));
type JgBusinessGridHandle = { editCell(rowIndex: number, prop: string): Promise<void>; focusCell(rowIndex: number, prop: string): Promise<void>; commitActiveEdit?: () => Promise<void> };
export interface ProcurementLineDraft extends Record<string, string> {
  materialName: string; specification: string; unit: string; quantity: string; note: string;
}
const props = withDefaults(defineProps<{modelValue: ProcurementLineDraft[]; readonly?: boolean}>(), {readonly: false});
const emit = defineEmits<{"update:modelValue": [value: ProcurementLineDraft[]]; "editor-input": [state: {pending: boolean; edited: boolean}]} >();
const rootRef = ref<HTMLElement | null>(null);
const grid = ref<JgBusinessGridHandle>();
const liveEdit = ref<JgBusinessGridLiveEdit | null>(null);
const selected = ref<number[]>([]);
const undo = ref<ProcurementLineDraft[] | null>(null);
let anchor = 0;
function formatYuanAmount(raw: string | null): string | null {
  if (raw === null) return null;
  if (raw === "需修改输入") return raw;
  const trimmed = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/u.test(trimmed)) return raw;
  const [integerPart = "0", fractionPart = ""] = trimmed.split(".");
  const normalizedFraction = fractionPart.replace(/0+$/u, "");
  const displayFraction = normalizedFraction.length >= 2 ? normalizedFraction : normalizedFraction.padEnd(2, "0");
  return `¥${integerPart}.${displayFraction}`;
}
function amount(row: ProcurementLineDraft) {
  try {
    const rawAmount = normalizeLivePreviewDecimalText(row.estimatedAmount ?? "");
    const rawQty = normalizeLivePreviewDecimalText(row.quantity ?? "");
    const rawPrice = normalizeLivePreviewDecimalText(row.estimatedUnitPrice ?? "");
    return rawAmount || calculateBusinessLineAmount(rawQty || null, rawPrice || null);
  }
  catch { return "需修改输入"; }
}
function mobileLineAmountLabel(row: ProcurementLineDraft): string {
  const value = amount(row);
  if (value === null) return "待确定";
  if (value === "需修改输入") return "需核对输入";
  return formatYuanAmount(value) ?? "待确定";
}
const errors = computed(() => props.readonly ? [] : props.modelValue.flatMap((row, index) => {
  const result: Array<{index: number; key: string; label: string; message: string}> = [];
  if (!row.materialName.trim()) result.push({index, key: "materialName", label: "材料名称", message: "请填写材料名称"});
  for (const [key, label] of [["quantity", "数量"], ["estimatedUnitPrice", "预计单价"], ["estimatedAmount", "预计金额"]] as const) {
    if (!row[key]?.trim()) continue;
    try {if (key === "quantity") {normalizeBusinessQuantity(row[key]!); if (Number(row[key]) <= 0) throw new Error("数量已知时须大于0，未知请留空");} else normalizeBusinessAmount(row[key]!);}
    catch (error) {result.push({index, key: key!, label: label!, message: formatUnknownApiError(error, "请核对输入")});}
  }
  return result;
}));
const fallbackRowKeys = new Map<number, string>();
function resolveMobileRowKey(row: ProcurementLineDraft, index: number): string {
  if (row.clientRowKey) {
    fallbackRowKeys.delete(index);
    return row.clientRowKey;
  }
  let key = fallbackRowKeys.get(index);
  if (!key) {
    key = crypto.randomUUID();
    fallbackRowKeys.set(index, key);
  }
  return key;
}
function locateError(error: {index: number; key: string}) {
  const mobileWrap = rootRef.value?.querySelector<HTMLElement>(".procurement-line-editor__mobile");
  const isMobileVisible =
    Boolean(mobileWrap && mobileWrap.offsetParent !== null) ||
    (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 767px)").matches);
  if (isMobileVisible && mobileWrap) {
    const fieldWrap = mobileWrap.querySelector<HTMLElement>(
      `[data-mobile-line-index="${error.index}"] [data-mobile-field="${error.key}"]`
    );
    const input = fieldWrap?.querySelector<HTMLElement>("input, textarea");
    (input ?? fieldWrap)?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    input?.focus?.();
    return;
  }
  void grid.value?.editCell(error.index, error.key);
}
const previewLines = computed(() => applyJgBusinessGridLiveEdit(props.modelValue, liveEdit.value));
const estimatedSum = computed(() => {try { return sumBusinessAmounts(previewLines.value.map(amount)); } catch { return "需修改输入"; }});
const totalLabel = computed(() => {
  if (estimatedSum.value === null) return "部分预计金额待确定";
  if (estimatedSum.value === "需修改输入") return "预计合计：需修改输入";
  const formatted = formatYuanAmount(estimatedSum.value) ?? "¥0.00";
  return `预计合计：${formatted}`;
});
const selectedTotal = computed(() => {
  try {
    if (!selected.value.length) return "所选预计合计：¥0.00";
    const amounts = selected.value.flatMap(index => {const row = previewLines.value[index]; return row ? [amount(row)] : [];});
    const known = amounts.filter((value): value is string => value !== null);
    if (amounts.length && !known.length) return "所选预计金额待确定";
    const knownAmount = sumBusinessAmounts(known);
    const formatted = formatYuanAmount(knownAmount) ?? "¥0.00";
    return known.length < amounts.length ? `所选已知预计合计：${formatted}（部分预计金额待确定）` : `所选预计合计：${formatted}`;
  } catch { return "所选预计金额需修改输入"; }
});
const source = computed(() => props.modelValue.map((row, index) => ({...row, __rowIndex: String(index), __selected: selected.value.includes(index) ? "true" : "false", __calculatedAmount: formatYuanAmount(amount(row)) ?? "待确定"})));
function selectRows(all: boolean) {selected.value = all ? props.modelValue.map((_, index) => index) : [];}
function toggle(index: number | null, shift: boolean) {
  if (props.readonly) return;
  if (index === null) {selectRows(selected.value.length !== props.modelValue.length); return;}
  if (shift) selected.value = [...new Set([...selected.value, ...props.modelValue.map((_, i) => i).filter(i => i >= Math.min(anchor, index) && i <= Math.max(anchor, index))])];
  else {selected.value = selected.value.includes(index) ? selected.value.filter(i => i !== index) : [...selected.value, index]; anchor = index;}
}
function replace(value: Record<string, string>[]) {
  if (props.readonly) return;
  liveEdit.value = null;
  emit("update:modelValue", value.map((row, idx) => ({clientRowKey: row.clientRowKey || fallbackRowKeys.get(idx) || crypto.randomUUID(), materialName: row.materialName ?? "", specification: row.specification ?? "", unit: row.unit ?? "", quantity: row.quantity ?? "", estimatedUnitPrice: row.estimatedUnitPrice ?? "", estimatedAmount: row.estimatedAmount ?? "", note: row.note ?? ""})));
}
function updateField(index: number, field: string, value: unknown) {
  if (props.readonly) return;
  const text = String(value ?? "");
  replace(props.modelValue.map((row, rowIndex) => (rowIndex === index ? { ...row, [field]: text } : row)));
}
async function commitActiveEdit() {
  await grid.value?.commitActiveEdit?.();
  liveEdit.value = null;
  emit("editor-input", { pending: false, edited: false });
}
defineExpose({ commitActiveEdit });
function copy(indices: number[]) {const next = [...props.modelValue]; for (const index of indices) {const row = props.modelValue[index]; if (row) next.push({...row, clientRowKey: crypto.randomUUID()});} replace(next); void nextTick(() => grid.value?.focusCell(next.length - 1, "materialName"));}
function remove(indices: number[]) {undo.value = props.modelValue.map(row => ({...row})); replace(props.modelValue.filter((_, index) => !indices.includes(index))); selected.value = [];}
function restore() {if (undo.value) {replace(undo.value); undo.value = null;}}
function add() {replace([...props.modelValue, {materialName: "", specification: "", unit: "", quantity: "", estimatedUnitPrice: "", estimatedAmount: "", note: ""}]);}
function move(index: number, offset: -1 | 1) {const rows = [...props.modelValue]; if (!rows[index] || !rows[index + offset]) return; [rows[index], rows[index + offset]] = [rows[index + offset]!, rows[index]!]; replace(rows); selectRows(false);}
const columns = computed<JgBusinessGridColumn[]>(() => [{prop: "__selected", name: "选择", size: 80, minSize: 76, readonly: true, pin: "colPinStart", cellTemplate: createJgBusinessGridTemplate(JgBusinessGridSelectionCell, {disabled: props.readonly, toggle, selectRows}), columnTemplate: createJgBusinessGridTemplate(JgBusinessGridSelectionCell, {header: true, disabled: props.readonly, toggle, selectRows, allSelected: !!props.modelValue.length && selected.value.length === props.modelValue.length, partiallySelected: !!selected.value.length && selected.value.length < props.modelValue.length})},
  ...[{prop: "materialName", name: "材料名称 *", size: 140, pin: "colPinStart" as const}, {prop: "specification", name: "规格型号", size: 150}, {prop: "unit", name: "单位", size: 96}, {prop: "quantity", name: "数量（可空，最多4位）", size: 160}, {prop: "estimatedUnitPrice", name: "预计单价（元）", size: 150}, {prop: "estimatedAmount", name: "预计金额（元，可空）", size: 180}, {prop: "note", name: "说明", size: 180}].map(column => ({...column, cellProperties: ({model}: {model: Record<string, string>}) => ({className: `${selected.value.includes(Number(model.__rowIndex)) ? "spot-grid-selected" : ""} ${["quantity", "estimatedUnitPrice", "estimatedAmount"].includes(column.prop) ? "spot-grid-number" : ""} ${errors.value.some(error => error.index === Number(model.__rowIndex) && error.key === column.prop) ? "spot-grid-error" : ""}`})})),
  {prop: "__calculatedAmount", name: "本行预计金额", size: 160, readonly: true, cellProperties: () => ({className: "spot-grid-number spot-grid-calculated"})},
  {prop: "__actions", name: "行操作", size: 220, readonly: true, cellTemplate: createJgBusinessGridTemplate(JgBusinessGridRowActionsCell, {disabled: props.readonly, lastIndex: props.modelValue.length - 1, canDelete: () => true, copy: (index: number) => copy([index]), remove: (index: number) => remove([index]), move})}
]);
</script>
<template>
  <section
    ref="rootRef"
    class="procurement-line-editor"
    data-testid="spot-request-grid"
  >
    <header><div><h3>材料需求明细</h3><p>填写需要什么；规格、单位、数量、预计单价及金额未知可留空。预计与实际差异供核对，无收货登记。</p></div></header>
    <div
      v-if="errors.length"
      role="alert"
    >
      <t-button
        v-for="issue in errors.slice(0, 3)"
        :key="`${issue.index}:${issue.key}`"
        variant="text"
        theme="danger"
        @click="locateError(issue)"
      >
        第{{ issue.index + 1 }}行{{ issue.label }}：{{ issue.message }}（定位）
      </t-button>
    </div>
    <div class="procurement-line-editor__desktop">
      <div
        v-if="!readonly"
        class="procurement-line-editor__row-actions"
      >
        <span>已选择 {{ selected.length }} 行</span>
        <span>{{ selectedTotal }}</span>
        <t-button
          variant="outline"
          size="small"
          :disabled="!selected.length"
          @click="copy(selected)"
        >
          复制所选
        </t-button>
        <t-button
          variant="outline"
          size="small"
          :disabled="!selected.length"
          @click="remove(selected)"
        >
          删除所选
        </t-button>
        <t-button
          variant="text"
          size="small"
          :disabled="!undo"
          @click="restore"
        >
          撤销删除
        </t-button>
        <t-button
          variant="text"
          size="small"
          @click="selectRows(false)"
        >
          取消选择
        </t-button>
      </div>
      <JgBusinessGrid
        ref="grid"
        :source="source"
        :columns="columns"
        :readonly="readonly"
        :min-height="300"
        expand-paste-rows
        row-selection-keyboard
        @update:source="replace"
        @toggle-focused-row="index => toggle(index, false)"
        @editor-input="emit('editor-input', $event)"
        @live-edit="liveEdit = $event"
      />
    </div>
    <div
      class="procurement-line-editor__mobile"
      aria-label="移动端采购材料明细卡片"
    >
      <article
        v-for="(line, index) in modelValue"
        :key="resolveMobileRowKey(line, index)"
        :data-mobile-line-index="index"
        class="procurement-line-editor__card"
      >
        <div class="procurement-line-editor__card-head">
          <div class="procurement-line-editor__card-title">
            <strong>第 {{ index + 1 }} 项材料</strong>
            <span class="procurement-line-editor__subtotal">小计：{{ mobileLineAmountLabel(line) }}</span>
          </div>
          <div
            v-if="!readonly"
            class="procurement-line-editor__card-ops"
          >
            <t-button
              size="small"
              variant="text"
              @click="copy([index])"
            >
              复制
            </t-button>
            <t-button
              v-if="modelValue.length > 1"
              size="small"
              theme="danger"
              variant="text"
              @click="remove([index])"
            >
              删除
            </t-button>
          </div>
        </div>
        <div class="procurement-line-editor__card-grid">
          <label
            class="procurement-line-editor__field"
            data-mobile-field="materialName"
          >
            <span>材料名称 *</span>
            <t-input
              :value="line.materialName"
              :readonly="readonly"
              placeholder="如：镀锌钢管 / 膨胀螺栓"
              @change="updateField(index, 'materialName', $event)"
            />
          </label>
          <label
            class="procurement-line-editor__field"
            data-mobile-field="specification"
          >
            <span>规格型号</span>
            <t-input
              :value="line.specification"
              :readonly="readonly"
              placeholder="选填，如 DN25 / M12×100"
              @change="updateField(index, 'specification', $event)"
            />
          </label>
          <div class="procurement-line-editor__field-row">
            <label
              class="procurement-line-editor__field"
              data-mobile-field="quantity"
            >
              <span>数量</span>
              <t-input
                v-input-mode="'decimal'"
                :value="line.quantity"
                :readonly="readonly"
                placeholder="可留空"
                @change="updateField(index, 'quantity', $event)"
              />
            </label>
            <label
              class="procurement-line-editor__field"
              data-mobile-field="unit"
            >
              <span>单位</span>
              <t-input
                :value="line.unit"
                :readonly="readonly"
                placeholder="如：米 / 盒"
                @change="updateField(index, 'unit', $event)"
              />
            </label>
          </div>
          <div class="procurement-line-editor__field-row">
            <label
              class="procurement-line-editor__field"
              data-mobile-field="estimatedUnitPrice"
            >
              <span>预计单价（元）</span>
              <t-input
                v-input-mode="'decimal'"
                :value="line.estimatedUnitPrice ?? ''"
                :readonly="readonly"
                placeholder="可留空"
                suffix="元"
                @change="updateField(index, 'estimatedUnitPrice', $event)"
              />
            </label>
            <label
              class="procurement-line-editor__field"
              data-mobile-field="estimatedAmount"
            >
              <span>预计金额（元）</span>
              <t-input
                v-input-mode="'decimal'"
                :value="line.estimatedAmount ?? ''"
                :readonly="readonly"
                placeholder="留空自动计算"
                suffix="元"
                @change="updateField(index, 'estimatedAmount', $event)"
              />
            </label>
          </div>
        </div>
        <details class="procurement-line-editor__optional">
          <summary>更多选填（备注说明）</summary>
          <div class="procurement-line-editor__card-grid">
            <label class="procurement-line-editor__field">
              <span>说明</span>
              <t-input
                :value="line.note"
                :readonly="readonly"
                placeholder="选填说明"
                @change="updateField(index, 'note', $event)"
              />
            </label>
          </div>
        </details>
      </article>
    </div>
    <div class="procurement-line-editor__row-actions">
      <t-button
        v-if="!readonly"
        variant="outline"
        @click="add"
      >
        新增材料
      </t-button>
      <t-button
        v-if="!readonly && undo"
        class="procurement-line-editor__mobile-undo"
        variant="text"
        size="small"
        @click="restore"
      >
        撤销删除
      </t-button>
      <span>{{ totalLabel }}</span>
    </div>
  </section>
</template>
<style scoped>
.procurement-line-editor {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.procurement-line-editor > header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.procurement-line-editor h3,
.procurement-line-editor p {
  margin: 0;
}

.procurement-line-editor h3 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.procurement-line-editor p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.procurement-line-editor strong {
  color: var(--jg-color-text-primary);
  white-space: nowrap;
}

.procurement-line-editor__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.procurement-line-editor__desktop {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.procurement-line-editor__mobile,
.procurement-line-editor__mobile-undo {
  display: none;
}

.procurement-line-editor__mobile {
  gap: var(--jg-space-md);
}

.procurement-line-editor__card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.procurement-line-editor__card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.procurement-line-editor__card-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}

.procurement-line-editor__subtotal {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.procurement-line-editor__card-ops {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.procurement-line-editor__card-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.procurement-line-editor__field-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.procurement-line-editor__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.procurement-line-editor__optional {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  padding-top: var(--jg-space-xs);
}

.procurement-line-editor__optional summary {
  cursor: pointer;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  margin-bottom: var(--jg-space-xs);
}

.procurement-line-editor :deep(.spot-grid-selected) { background: var(--jg-color-bg-brand-soft); }
.procurement-line-editor :deep(.spot-grid-number) { text-align: right; }
.procurement-line-editor :deep(.spot-grid-calculated) { background: var(--jg-color-bg-muted); }

.procurement-line-editor :deep(.spot-grid-error) { outline: var(--jg-border-width-base) solid var(--jg-color-danger); outline-offset: calc(-1 * var(--jg-border-width-base)); background: var(--jg-color-bg-danger-soft); }

@media (max-width: 767px) {
  .procurement-line-editor__desktop {
    display: none;
  }

  .procurement-line-editor__mobile {
    display: grid;
  }

  .procurement-line-editor__mobile-undo {
    display: inline-flex;
  }

  .procurement-line-editor__field-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
