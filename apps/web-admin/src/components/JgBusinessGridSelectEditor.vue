<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { JgBusinessGridColumn } from "./jg-business-grid.config";

const props = defineProps<{
  val?: unknown;
  column: JgBusinessGridColumn | { column: JgBusinessGridColumn };
  save: (value: unknown, preventFocus?: boolean) => void;
  close: (focusNext?: boolean) => void;
}>();

// RevoGrid supplies ColumnDataSchemaModel to editor constructors; its actual
// column configuration is nested. Retain direct configuration for callers.
const configuration = computed(() => "column" in props.column
  ? props.column.column as JgBusinessGridColumn : props.column);
const isMultiple = computed(() => Boolean(configuration.value.businessSelectMultiple));
const options = computed(() => [...(configuration.value.businessSelectOptions ?? [])]);

function parseSelectedValue(raw: unknown): string | string[] | undefined {
  const values = (Array.isArray(raw) ? raw : String(raw ?? "")
    .split(/[、，,;；]/u))
    .map((value) => String(value).trim())
    .filter(Boolean)
    .map((value) => options.value.find(
      (option) => option.value === value || option.label === value
    )?.value)
    .filter((value): value is string => Boolean(value));
  return isMultiple.value ? values : values[0];
}

const selectedValue = ref<string | string[] | undefined>(parseSelectedValue(props.val));
let finished = false;

watch(
  () => [props.val, options.value, isMultiple.value] as const,
  ([val]) => {
    finished = false;
    selectedValue.value = parseSelectedValue(val);
  }
);

function commit(value: unknown) {
  selectedValue.value = Array.isArray(value)
    ? value.map((item) => String(item))
    : value === undefined || value === null
      ? undefined
      : String(value);
  props.save(value);
  if (!isMultiple.value) {
    finished = true;
    props.close(true);
  }
}

function finishMultipleEdit() {
  if (!isMultiple.value || finished) return;
  finished = true;
  props.close(true);
}

function preventSelectBlur() {
  // Keep focus on the select while clicking the inline confirm button.
}
</script>

<template>
  <t-select
    class="jg-business-grid-select-editor"
    :model-value="selectedValue"
    :options="options"
    :multiple="isMultiple"
    :filterable="true"
    :autofocus="true"
    placeholder="搜索并选择业务选项"
    @update:model-value="commit"
    @blur="finishMultipleEdit"
    @enter="finishMultipleEdit"
  >
    <template
      v-if="isMultiple"
      #panelBottomContent
    >
      <div class="jg-business-grid-select-editor__footer">
        <t-button
          theme="primary"
          size="small"
          @mousedown.prevent="preventSelectBlur"
          @click="finishMultipleEdit"
        >
          完成
        </t-button>
      </div>
    </template>
  </t-select>
</template>

<style scoped>
.jg-business-grid-select-editor {
  width: 100%;
  min-width: 0;
}

.jg-business-grid-select-editor__footer {
  display: flex;
  justify-content: flex-end;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}
</style>
