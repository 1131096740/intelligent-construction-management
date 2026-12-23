<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { calculateBusinessLineAmount, type BusinessEntrySceneDefinition, type GeneralProcurementRequestLine } from "@jiangkong/shared-domain";
import { VGridVueTemplate } from "@revolist/vue3-datagrid";
import { vInputMode } from "../../../lib/input-mode";
import JgBusinessGridRowActionsCell from "../../../components/JgBusinessGridRowActionsCell.vue";
import {
  applyJgBusinessGridLiveEdit,
  normalizeLivePreviewDecimalText,
  type JgBusinessGridColumn,
  type JgBusinessGridLiveEdit,
  type JgBusinessGridRow
} from "../../../components/jg-business-grid.config";
import { formatYuanDisplay, sumDecimalYuanTexts } from "../../../lib/money";
const JgBusinessGrid = defineAsyncComponent(() => import("../../../components/JgBusinessGrid.vue").then((m) => m.default));
const props = defineProps<{ lines: GeneralProcurementRequestLine[]; definition?: BusinessEntrySceneDefinition; readonly?: boolean }>();
const emit = defineEmits<{ "update:lines": [lines: GeneralProcurementRequestLine[]]; "editor-input": [state: { pending: boolean; edited: boolean }] }>();
const rootRef = ref<HTMLElement | null>(null);
const gridRef = ref<{ commitActiveEdit?: () => Promise<void> } | null>(null);
const liveEdit = ref<JgBusinessGridLiveEdit | null>(null);
const widths: Record<string, number> = { name: 180, specification: 160, unit: 80, quantity: 120, unitPrice: 140, estimatedAmount: 140, requiredOn: 140, note: 220 };
function formatYuan(raw: string | null): string {
  if (!raw) return "待确定";
  const trimmed = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/u.test(trimmed)) return raw;
  const [integerPart = "0", fractionPart = ""] = trimmed.split(".");
  const normalizedFraction = fractionPart.replace(/0+$/u, "");
  const displayFraction = normalizedFraction.length >= 2 ? normalizedFraction : normalizedFraction.padEnd(2, "0");
  return `¥${integerPart}.${displayFraction}`;
}
function resolveLineEstimatedRaw(line: GeneralProcurementRequestLine): string | null {
  const rawEstimated = normalizeLivePreviewDecimalText(line.estimatedAmount ?? "");
  if (rawEstimated) return rawEstimated;
  try {
    const rawQty = normalizeLivePreviewDecimalText(line.quantity ?? "");
    const rawUnitPrice = normalizeLivePreviewDecimalText(line.unitPrice ?? "");
    return calculateBusinessLineAmount(rawQty || null, rawUnitPrice || null);
  } catch {
    return null;
  }
}
function computedLineSubtotal(line: GeneralProcurementRequestLine): string {
  if (line.estimatedAmount?.trim()) return formatYuan(line.estimatedAmount);
  try {
    const calculated = calculateBusinessLineAmount(line.quantity || null, line.unitPrice || null);
    return formatYuan(calculated);
  } catch {
    return "需核对输入";
  }
}
const readonlyTableColumns = [
  { colKey: "sortOrder", title: "序号", width: 64 },
  { colKey: "name", title: "采购名称", width: 180 },
  { colKey: "specification", title: "规格型号", width: 150 },
  { colKey: "unit", title: "单位", width: 80 },
  { colKey: "quantity", title: "数量", width: 100, align: "right" as const },
  { colKey: "unitPrice", title: "预计单价（元）", width: 130, align: "right" as const },
  { colKey: "estimatedAmount", title: "预计金额（元）", width: 140, align: "right" as const },
  { colKey: "requiredOn", title: "要求到位日期", width: 120 },
  { colKey: "note", title: "说明", minWidth: 160 }
];
const readonlyTableRows = computed(() =>
  props.lines.map((line, index) => ({
    id: line.id || `line-${index}`,
    sortOrder: index + 1,
    name: line.name || "—",
    specification: line.specification || "—",
    unit: line.unit || "—",
    quantity: line.quantity || "—",
    unitPrice: line.unitPrice ? formatYuanDisplay(line.unitPrice) : "—",
    estimatedAmount: (() => {
      const raw = resolveLineEstimatedRaw(line);
      return raw ? formatYuanDisplay(raw) : "—";
    })(),
    requiredOn: line.requiredOn || "—",
    note: line.note || "—"
  }))
);
const previewLines = computed(() =>
  applyJgBusinessGridLiveEdit(props.lines, liveEdit.value)
);
const linesEstimatedSummary = computed(() => {
  const lineAmounts = previewLines.value.map((line) => resolveLineEstimatedRaw(line));
  const pricedCount = lineAmounts.filter((item): item is string => Boolean(item)).length;
  const total = sumDecimalYuanTexts(lineAmounts);
  const label = pricedCount > 0 && pricedCount < previewLines.value.length
    ? `已核价 ${pricedCount}/${previewLines.value.length} 项小计`
    : "预计金额合计";
  return {
    pricedCount,
    itemCount: previewLines.value.length,
    label,
    totalDisplay: total ? formatYuanDisplay(total) : "待采购核价"
  };
});
function copyLine(index: number) {
  if (props.readonly) return;
  const target = props.lines[index];
  if (!target) return;
  emit("update:lines", [...props.lines, { ...target, id: crypto.randomUUID() }]);
}
function removeLine(index: number) {
  if (props.readonly || props.lines.length <= 1) return;
  emit("update:lines", props.lines.filter((_, currentIndex) => currentIndex !== index));
}
function moveLine(index: number, offset: -1 | 1) {
  if (props.readonly) return;
  const next = [...props.lines];
  if (!next[index] || !next[index + offset]) return;
  [next[index], next[index + offset]] = [next[index + offset]!, next[index]!];
  emit("update:lines", next);
}
function updateLineField(index: number, field: keyof Omit<GeneralProcurementRequestLine, "id">, value: unknown) {
  if (props.readonly) return;
  const text = String(value ?? "");
  emit(
    "update:lines",
    props.lines.map((line, currentIndex) => {
      if (currentIndex !== index) return line;
      if (field === "name") return { ...line, name: text };
      return { ...line, [field]: text || null };
    })
  );
}
async function commitActiveEdit() {
  await gridRef.value?.commitActiveEdit?.();
  liveEdit.value = null;
  emit("editor-input", { pending: false, edited: false });
}
defineExpose({ commitActiveEdit });
const columns = computed<JgBusinessGridColumn[]>(() => [
  ...(props.definition?.fields ?? []).filter(field => field.scope === "line").map(field => ({ prop: field.key,
    name: field.required ? `${field.label}（必填）` : field.label, size: widths[field.key] ?? 140, ...(field.key === "name" ? { pin: "colPinStart" as const } : {}) })),
  ...(props.readonly ? [] : [{
    prop: "__actions",
    name: "行操作",
    size: 200,
    readonly: true,
    cellTemplate: VGridVueTemplate(JgBusinessGridRowActionsCell, {
      disabled: Boolean(props.readonly),
      lastIndex: props.lines.length - 1,
      canDelete: () => props.lines.length > 1,
      copy: copyLine,
      remove: removeLine,
      move: moveLine
    })
  }])
]);
const source = computed(() => props.lines.map(line => Object.fromEntries(Object.entries(line).map(([key, value]) => [key, value ?? ""]))));
function update(rows: JgBusinessGridRow[]) {
  liveEdit.value = null;
  emit("update:lines", rows.map(row => ({ id: row.id || crypto.randomUUID(), name: row.name ?? "", specification: row.specification || null, unit: row.unit || null,
    quantity: row.quantity || null, unitPrice: row.unitPrice || null, estimatedAmount: row.estimatedAmount || null, requiredOn: row.requiredOn || null, note: row.note || null })));
}
</script>
<template>
  <div
    ref="rootRef"
    class="request-grid"
    aria-label="综合采购需求清单"
  >
    <div class="request-grid__desktop">
      <t-table
        v-if="readonly"
        row-key="id"
        size="small"
        table-layout="fixed"
        :columns="readonlyTableColumns"
        :data="readonlyTableRows"
        :scroll="{ x: 1060 }"
      >
        <template #footerSummary>
          <div class="request-grid__summary">
            <span>共 {{ lines.length }} 项采购需求</span>
            <strong>{{ linesEstimatedSummary.label }}：{{ linesEstimatedSummary.totalDisplay }}</strong>
          </div>
        </template>
      </t-table>
      <template v-else>
        <JgBusinessGrid
          ref="gridRef"
          :source="source"
          :columns="columns"
          :readonly="readonly"
          :min-height="280"
          :expand-paste-rows="true"
          @update:source="update"
          @editor-input="emit('editor-input', $event)"
          @live-edit="liveEdit = $event"
        />
        <div
          v-if="lines.length"
          class="request-grid__summary request-grid__summary--editable"
        >
          <span>共 {{ lines.length }} 项采购需求</span>
          <strong>{{ linesEstimatedSummary.label }}：{{ linesEstimatedSummary.totalDisplay }}</strong>
        </div>
      </template>
    </div>
    <div
      class="request-grid__mobile"
      aria-label="移动端综合采购需求卡片"
    >
      <template v-if="!readonly">
        <article
          v-for="(line, index) in lines"
          :key="line.id || index"
          class="request-grid__card"
        >
          <div class="request-grid__card-head">
            <div class="request-grid__card-title">
              <strong>第 {{ index + 1 }} 项采购</strong>
              <span class="request-grid__subtotal">小计：{{ computedLineSubtotal(line) }}</span>
            </div>
            <div class="request-grid__card-ops">
              <t-button
                size="small"
                variant="text"
                @click="copyLine(index)"
              >
                复制
              </t-button>
              <t-button
                v-if="lines.length > 1"
                size="small"
                theme="danger"
                variant="text"
                @click="removeLine(index)"
              >
                删除
              </t-button>
            </div>
          </div>
          <div class="request-grid__card-grid">
            <label class="request-grid__field">
              <span>采购名称 *</span>
              <t-input
                :value="line.name"
                placeholder="如：办公椅 / 复印纸"
                @change="updateLineField(index, 'name', $event)"
              />
            </label>
            <label class="request-grid__field">
              <span>规格型号</span>
              <t-input
                :value="line.specification ?? ''"
                placeholder="选填，如 A4 80g"
                @change="updateLineField(index, 'specification', $event)"
              />
            </label>
            <div class="request-grid__field-row">
              <label class="request-grid__field">
                <span>数量</span>
                <t-input
                  v-input-mode="'decimal'"
                  :value="line.quantity ?? ''"
                  placeholder="可留空"
                  @change="updateLineField(index, 'quantity', $event)"
                />
              </label>
              <label class="request-grid__field">
                <span>单位</span>
                <t-input
                  :value="line.unit ?? ''"
                  placeholder="如：箱 / 把"
                  @change="updateLineField(index, 'unit', $event)"
                />
              </label>
            </div>
            <div class="request-grid__field-row">
              <label class="request-grid__field">
                <span>预计单价（元）</span>
                <t-input
                  v-input-mode="'decimal'"
                  :value="line.unitPrice ?? ''"
                  placeholder="可留空"
                  suffix="元"
                  @change="updateLineField(index, 'unitPrice', $event)"
                />
              </label>
              <label class="request-grid__field">
                <span>预计总价（元）</span>
                <t-input
                  v-input-mode="'decimal'"
                  :value="line.estimatedAmount ?? ''"
                  placeholder="留空自动计算"
                  suffix="元"
                  @change="updateLineField(index, 'estimatedAmount', $event)"
                />
              </label>
            </div>
          </div>
          <details class="request-grid__optional">
            <summary>更多选填（到位日期、说明）</summary>
            <div class="request-grid__card-grid">
              <label class="request-grid__field">
                <span>要求到位日期</span>
                <t-date-picker
                  :value="line.requiredOn ?? ''"
                  value-type="YYYY-MM-DD"
                  format="YYYY-MM-DD"
                  allow-input
                  placeholder="选填到位日期"
                  @change="updateLineField(index, 'requiredOn', $event)"
                />
              </label>
              <label class="request-grid__field">
                <span>说明</span>
                <t-input
                  :value="line.note ?? ''"
                  placeholder="选填说明"
                  @change="updateLineField(index, 'note', $event)"
                />
              </label>
            </div>
          </details>
        </article>
      </template>
      <template v-else>
        <article
          v-for="(line, index) in lines"
          :key="line.id || index"
          class="request-grid__card"
        >
          <div class="request-grid__card-head">
            <strong>{{ line.name || `第 ${index + 1} 项采购` }}</strong>
            <span class="request-grid__subtotal">{{ computedLineSubtotal(line) }}</span>
          </div>
          <dl class="request-grid__readonly-facts">
            <div><dt>规格型号</dt><dd>{{ line.specification || "—" }}</dd></div>
            <div><dt>数量 / 单位</dt><dd>{{ [line.quantity, line.unit].filter(Boolean).join(" ") || "—" }}</dd></div>
            <div><dt>预计单价</dt><dd>{{ line.unitPrice ? formatYuan(line.unitPrice) : "—" }}</dd></div>
            <div><dt>到位日期</dt><dd>{{ line.requiredOn || "—" }}</dd></div>
            <div
              v-if="line.note"
              class="request-grid__readonly-wide"
            >
              <dt>说明</dt><dd>{{ line.note }}</dd>
            </div>
          </dl>
        </article>
        <div
          v-if="lines.length"
          class="request-grid__summary request-grid__summary--mobile"
        >
          <span>共 {{ lines.length }} 项采购需求</span>
          <strong>{{ linesEstimatedSummary.label }}：{{ linesEstimatedSummary.totalDisplay }}</strong>
        </div>
      </template>
    </div>
  </div>
</template>
<style scoped>
.request-grid { width: 100%; min-width: 0; max-width: 100%; }
.request-grid__desktop { width: 100%; min-width: 0; max-width: 100%; overflow-x: auto; }
.request-grid__mobile { display: none; gap: var(--jg-space-md); }
.request-grid__card {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}
.request-grid__card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.request-grid__card-head > strong {
  min-width: 0;
  overflow-wrap: anywhere;
}
.request-grid__card-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}
.request-grid__subtotal {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.request-grid__card-ops {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
.request-grid__card-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}
.request-grid__field-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}
.request-grid__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.request-grid__optional {
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  padding-top: var(--jg-space-xs);
}
.request-grid__optional summary {
  cursor: pointer;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  margin-bottom: var(--jg-space-xs);
}
.request-grid__readonly-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
}
.request-grid__readonly-facts dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}
.request-grid__readonly-facts dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}
.request-grid__readonly-wide {
  grid-column: 1 / -1;
}
.request-grid__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}
.request-grid__summary strong {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}
.request-grid__summary--mobile,
.request-grid__summary--editable {
  margin-top: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
@media (max-width: 767px) {
  .request-grid__desktop { display: none; }
  .request-grid__mobile { display: grid; }
  .request-grid__field-row { grid-template-columns: minmax(0, 1fr); }
}
</style>
