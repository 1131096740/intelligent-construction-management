<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  BusinessEntryDraftPayload,
  BusinessEntryFieldDefinition,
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

interface BusinessEntryFieldGroup {
  key: string;
  title: string;
  fields: BusinessEntryFieldDefinition[];
}

const hasNamedGroups = computed(() =>
  visibleFields.value.some((field) => Boolean(field.group?.trim()))
);

const groupedFields = computed<BusinessEntryFieldGroup[]>(() => {
  const result: BusinessEntryFieldGroup[] = [];
  const namedGroups = new Map<string, BusinessEntryFieldGroup>();
  let ungroupedIndex = 0;

  for (const field of visibleFields.value) {
    const title = (field.group ?? "").trim();
    if (title) {
      let group = namedGroups.get(title);
      if (!group) {
        group = { key: `group:${title}`, title, fields: [] };
        namedGroups.set(title, group);
        result.push(group);
      }
      group.fields.push(field);
    } else {
      const previous = result[result.length - 1];
      if (previous && !previous.title) {
        previous.fields.push(field);
      } else {
        result.push({
          key: `__ungrouped__${ungroupedIndex++}`,
          title: "",
          fields: [field]
        });
      }
    }
  }
  return result;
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
    :class="{ 'business-entry-form--grouped': hasNamedGroups }"
    :aria-label="`${definition.name}单条业务表单`"
  >
    <slot name="leading" />
    <template v-if="hasNamedGroups">
      <div
        v-for="group in groupedFields"
        :key="group.key"
        class="business-entry-form__group"
      >
        <h3
          v-if="group.title"
          class="business-entry-form__group-title"
        >
          {{ group.title }}
        </h3>
        <div class="business-entry-form__grid">
          <BusinessEntryFieldControl
            v-for="field in group.fields"
            :key="field.key"
            :class="{ 'business-entry-form__field--full': field.type === 'long_text' }"
            :field="field"
            :model-value="modelValue.values[field.key]"
            :disabled="readonly"
            :error="errorMap.get(field.key)"
            :options="optionsByField[field.key]"
            @update:model-value="updateField(field.key, $event)"
          />
        </div>
      </div>
    </template>
    <template v-else>
      <BusinessEntryFieldControl
        v-for="field in visibleFields"
        :key="field.key"
        :class="{ 'business-entry-form__field--full': field.type === 'long_text' }"
        :field="field"
        :model-value="modelValue.values[field.key]"
        :disabled="readonly"
        :error="errorMap.get(field.key)"
        :options="optionsByField[field.key]"
        @update:model-value="updateField(field.key, $event)"
      />
    </template>
    <slot name="trailing" />
  </section>
</template>

<style scoped>
.business-entry-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.business-entry-form--grouped {
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xl);
}

.business-entry-form__group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.business-entry-form__group-title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  text-wrap: balance;
}

.business-entry-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
  min-width: 0;
}

.business-entry-form__field--full {
  grid-column: 1 / -1;
}

.business-entry-form__field--full :deep(.t-textarea),
.business-entry-form__field--full :deep(textarea) {
  max-inline-size: 64ic;
}

@media (max-width: 767px) {
  .business-entry-form,
  .business-entry-form__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
