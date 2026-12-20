<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";
import type { BusinessEntrySceneDefinition, GeneralProcurementRequestLine } from "@jiangkong/shared-domain";
import { VGridVueTemplate } from "@revolist/vue3-datagrid";
import JgBusinessGridRowActionsCell from "../../../components/JgBusinessGridRowActionsCell.vue";
import type { JgBusinessGridColumn, JgBusinessGridRow } from "../../../components/jg-business-grid.config";
const JgBusinessGrid = defineAsyncComponent(() => import("../../../components/JgBusinessGrid.vue").then((m) => m.default));
const props = defineProps<{ lines: GeneralProcurementRequestLine[]; definition?: BusinessEntrySceneDefinition; readonly?: boolean }>();
const emit = defineEmits<{ "update:lines": [lines: GeneralProcurementRequestLine[]]; "editor-input": [state: { pending: boolean; edited: boolean }] }>();
const widths: Record<string, number> = { name: 180, specification: 160, unit: 80, quantity: 120, unitPrice: 140, estimatedAmount: 140, requiredOn: 140, note: 220 };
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
    class="request-grid"
    aria-label="综合采购需求清单"
  >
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
</template>
<style scoped>
.request-grid { width: 100%; min-width: 0; max-width: 100%; overflow-x: auto; }
</style>
