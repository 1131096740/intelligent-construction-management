<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  BusinessEntryDraftPayload,
  BusinessEntrySceneDefinition
} from "@jiangkong/shared-domain";
import {
  normalizeBusinessEntryValues,
  visibleBusinessEntryFields,
  visibleBusinessEntryValues
} from "../lib/business-entry-adapters";
import { useUnsavedChangesGuard } from "../lib/use-unsaved-changes-guard";
import BusinessEntryFieldControl from "./BusinessEntryFieldControl.vue";

const props = withDefaults(defineProps<{
  definition: BusinessEntrySceneDefinition;
  modelValue: BusinessEntryDraftPayload;
  errors?: Array<{ fieldKey?: string; message: string }>;
  readonly?: boolean;
  optionsByField?: Record<string, Array<{ label: string; value: string }>>;
  fieldOrder?: readonly string[];
  /** Enable built-in unsaved changes guard (route leave + beforeunload). Leave false when parent page manages its own guard. */
  guardUnsaved?: boolean;
  /** Optional explicit dirty override; when omitted, compares current values against the initial baseline snapshot. */
  dirty?: boolean;
  /** Optional custom confirmation message for built-in unsaved guard. */
  unsavedMessage?: string;
}>(), {
  errors: () => [],
  readonly: false,
  optionsByField: () => ({}),
  guardUnsaved: false,
  dirty: undefined,
  unsavedMessage: undefined
});

const emit = defineEmits<{
  "update:modelValue": [value: BusinessEntryDraftPayload];
  "dirty-change": [dirty: boolean];
}>();

function serializeValues(values: Record<string, unknown> | undefined): string {
  if (!values || typeof values !== "object") return "{}";
  const sortedKeys = Object.keys(values).sort();
  const normalized: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = values[key];
    normalized[key] = val === undefined ? null : val;
  }
  return JSON.stringify(normalized);
}

const baselineSnapshot = ref(serializeValues(props.modelValue?.values));
const userInteracted = ref(false);

const autoDirty = computed(
  () =>
    !props.readonly &&
    userInteracted.value &&
    serializeValues(props.modelValue?.values) !== baselineSnapshot.value
);

const effectiveDirty = computed(() =>
  props.dirty !== undefined ? props.dirty : autoDirty.value
);

const guardEnabled = computed(() => Boolean(props.guardUnsaved || props.dirty !== undefined));

watch(
  () => props.modelValue?.values,
  (nextValues) => {
    if (!userInteracted.value) {
      baselineSnapshot.value = serializeValues(nextValues);
    }
  },
  { deep: true }
);

watch(effectiveDirty, (nextDirty, prevDirty) => {
  if (nextDirty !== prevDirty) {
    emit("dirty-change", nextDirty);
  }
});

const unsavedGuard = useUnsavedChangesGuard({
  isDirty: () => Boolean(guardEnabled.value && !props.readonly && effectiveDirty.value),
  message: props.unsavedMessage,
  guardRoute: Boolean(props.guardUnsaved || props.dirty !== undefined)
});

function resetBaseline() {
  userInteracted.value = false;
  baselineSnapshot.value = serializeValues(props.modelValue?.values);
  unsavedGuard.resetSubmitted();
}

const errorMap = computed(() => new Map(
  props.errors.flatMap((error) => error.fieldKey ? [[error.fieldKey, error.message] as const] : [])
));
const visibleFields = computed(() => {
  const fields = visibleBusinessEntryFields(props.definition, props.modelValue.values);
  return props.fieldOrder ? props.fieldOrder.flatMap(key => fields.filter(field => field.key === key)) : fields;
});

function updateField(key: string, value: unknown) {
  userInteracted.value = true;
  const values = visibleBusinessEntryValues(props.definition, normalizeBusinessEntryValues(
    props.definition,
    {
      ...props.modelValue.values,
      [key]: value
    }
  ));
  emit("update:modelValue", { ...props.modelValue, values });
}

defineExpose({
  isDirty: effectiveDirty,
  resetBaseline,
  requestClose: unsavedGuard.requestClose,
  markSubmitted: unsavedGuard.markSubmitted,
  resetSubmitted: unsavedGuard.resetSubmitted,
  allowNextNavigation: unsavedGuard.allowNextNavigation
});
</script>

<template>
  <section
    class="business-entry-form"
    :aria-label="`${definition.name}单条业务表单`"
  >
    <slot name="leading" />
    <BusinessEntryFieldControl
      v-for="field in visibleFields"
      :key="field.key"
      :field="field"
      :model-value="modelValue.values[field.key]"
      :disabled="readonly"
      :error="errorMap.get(field.key)"
      :options="optionsByField[field.key]"
      @update:model-value="updateField(field.key, $event)"
    />
    <slot name="trailing" />
  </section>
</template>

<style scoped>
.business-entry-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

@media (max-width: 767px) {
  .business-entry-form { grid-template-columns: minmax(0, 1fr); }
}
</style>
