<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";

const props = defineProps<{
  definition: BusinessEntrySceneDefinition;
  amountYuan: string;
  occurredAt: string;
  disabled: boolean;
}>();
const emit = defineEmits<{
  "update:amountYuan": [value: string];
  "update:occurredAt": [value: string];
}>();

const userEdited = ref(false);
const baseline = ref({ amountYuan: props.amountYuan, occurredAt: props.occurredAt });

watch(
  () => [props.amountYuan, props.occurredAt] as const,
  ([nextAmount, nextOccurredAt]) => {
    if (!userEdited.value) {
      baseline.value = { amountYuan: nextAmount, occurredAt: nextOccurredAt };
    }
  }
);

const hasUnsavedChanges = computed(
  () =>
    !props.disabled &&
    userEdited.value &&
    (props.amountYuan !== baseline.value.amountYuan || props.occurredAt !== baseline.value.occurredAt)
);

useUnsavedChangesGuard({
  isDirty: hasUnsavedChanges,
  message: "财务入账表单有未提交的填写内容，离开后将丢失，确定要离开吗？"
});

const amountDefinition = computed(() => ({
  ...props.definition,
  fields: props.definition.fields.filter((field) => field.key === "amountYuan")
}));
const occurredAtField = computed(() => props.definition.fields.find((field) => field.key === "occurredAt"));
const amountEntry = computed<BusinessEntryDraftPayload>(() => ({
  sceneKey: props.definition.key,
  definitionVersion: props.definition.version,
  values: { amountYuan: props.amountYuan }
}));
function updateAmount(entry: BusinessEntryDraftPayload) {
  if (!props.disabled && typeof entry.values.amountYuan === "string") {
    userEdited.value = true;
    emit("update:amountYuan", entry.values.amountYuan);
  }
}
function updateOccurredAt(value: unknown) {
  if (!props.disabled && !occurredAtField.value?.readOnly) {
    userEdited.value = true;
    emit("update:occurredAt", String(value ?? ""));
  }
}
</script>

<template>
  <div>
    <BusinessEntryForm
      :definition="amountDefinition"
      :model-value="amountEntry"
      :readonly="disabled"
      @update:model-value="updateAmount"
    />
    <label v-if="occurredAtField">
      <span>{{ occurredAtField.label }}{{ occurredAtField.required ? ' *' : '' }}</span>
      <t-date-picker
        :model-value="occurredAt"
        :disabled="disabled || occurredAtField.readOnly"
        :placeholder="occurredAtField.display.formHint"
        enable-time-picker
        need-confirm
        format="YYYY-MM-DD HH:mm"
        value-type="YYYY-MM-DD HH:mm:ss"
        @update:model-value="updateOccurredAt"
      />
      <small>{{ occurredAtField.description }}</small>
    </label>
  </div>
</template>
