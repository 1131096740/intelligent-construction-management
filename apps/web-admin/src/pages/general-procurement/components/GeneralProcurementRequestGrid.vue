<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref } from "vue";
import { calculateBusinessLineAmount, type BusinessEntrySceneDefinition, type GeneralProcurementRequestLine } from "@jiangkong/shared-domain";
import { VGridVueTemplate } from "@revolist/vue3-datagrid";
import { vInputMode } from "../../../lib/input-mode";
import JgBusinessGridRowActionsCell from "../../../components/JgBusinessGridRowActionsCell.vue";
import type { JgBusinessGridColumn, JgBusinessGridRow } from "../../../components/jg-business-grid.config";
const JgBusinessGrid = defineAsyncComponent(() => import("../../../components/JgBusinessGrid.vue").then((m) => m.default));
const props = defineProps<{ lines: GeneralProcurementRequestLine[]; definition?: BusinessEntrySceneDefinition; readonly?: boolean }>();
const emit = defineEmits<{ "update:lines": [lines: GeneralProcurementRequestLine[]]; "editor-input": [state: { pending: boolean; edited: boolean }] }>();
const rootRef = ref<HTMLElement | null>(null);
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
function computedLineSubtotal(line: GeneralProcurementRequestLine): string {
  if (line.estimatedAmount?.trim()) return formatYuan(line.estimatedAmount);
  try {
    const calculated = calculateBusinessLineAmount(line.quantity || null, line.unitPrice || null);
    return formatYuan(calculated);
  } catch {
    return "需核对输入";
  }
}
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
  const input = rootRef.value?.querySelector<HTMLInputElement>("revogr-edit input");
  if (input) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await nextTick();
    await Promise.resolve();
    await nextTick();
    if (document.activeElement === input) input.blur();
  }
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
      <JgBusinessGrid
        :source="source"
        :columns="columns"
        :readonly="readonly"
        :min-height="280"
        :expand-paste-rows="true"
        @update:source="update"
        @editor-input="emit('editor-input', $event)"
      />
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
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}
.request-grid__card-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}
.request-grid__subtotal {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.request-grid__card-ops {
  display: flex;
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
@media (max-width: 767px) {
  .request-grid__desktop { display: none; }
  .request-grid__mobile { display: grid; }
}
</style>
