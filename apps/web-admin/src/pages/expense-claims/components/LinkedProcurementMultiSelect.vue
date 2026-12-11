<script setup lang="ts">
import { computed } from "vue";
import type { SelectableAdvanceProcurement } from "../../../api/expense-claim.api";

const props = withDefaults(
  defineProps<{
    modelValue: string[];
    options: SelectableAdvanceProcurement[];
    loading?: boolean;
    disabled?: boolean;
    lockedKind?: "general" | "spot_material" | null;
    lockedScope?: "project" | "company_daily" | null;
    lockedProjectId?: string | null;
    maxCount?: number;
    placeholder?: string;
  }>(),
  {
    loading: false,
    disabled: false,
    lockedKind: null,
    lockedScope: null,
    lockedProjectId: undefined,
    maxCount: 20,
    placeholder: "不选＝普通员工报销；可多选同项目（或同为公司日常）同类型采购单合并报销"
  }
);

const emit = defineEmits<{
  "update:modelValue": [value: string[]];
}>();

function optionKey(item: Pick<SelectableAdvanceProcurement, "kind" | "id">): string {
  return `${item.kind}:${item.id}`;
}

const optionByKey = computed(() => {
  const map = new Map<string, SelectableAdvanceProcurement>();
  for (const item of props.options) {
    map.set(optionKey(item), item);
  }
  return map;
});

const firstSelected = computed<SelectableAdvanceProcurement | null>(() => {
  for (const key of props.modelValue) {
    const matched = optionByKey.value.get(key);
    if (matched) return matched;
  }
  return null;
});

const effectiveLock = computed(() => {
  if (firstSelected.value) {
    return {
      kind: firstSelected.value.kind,
      scope: firstSelected.value.scope,
      projectId: firstSelected.value.scope === "company_daily" ? null : firstSelected.value.projectId
    };
  }
  if (props.lockedKind || props.lockedScope || props.lockedProjectId !== undefined) {
    return {
      kind: props.lockedKind ?? null,
      scope: props.lockedScope ?? null,
      projectId: props.lockedProjectId === undefined ? null : props.lockedProjectId
    };
  }
  return null;
});

function incompatibilityReason(item: SelectableAdvanceProcurement): string | null {
  const key = optionKey(item);
  if (props.modelValue.includes(key)) {
    return null;
  }
  if (props.modelValue.length >= props.maxCount) {
    return `最多合并 ${props.maxCount} 单`;
  }
  const lock = effectiveLock.value;
  if (!lock) return null;
  if (lock.kind && item.kind !== lock.kind) {
    return "不同类型不可混报";
  }
  const itemScope = item.scope;
  const itemProjectId = itemScope === "company_daily" ? null : item.projectId;
  if (lock.scope && itemScope !== lock.scope) {
    return "项目与公司日常不可混报";
  }
  if (lock.projectId !== null && itemProjectId !== lock.projectId) {
    return "不同项目不可合并";
  }
  if (lock.scope === "company_daily" && itemScope !== "company_daily") {
    return "不同项目不可合并";
  }
  return null;
}

const selectOptions = computed(() =>
  props.options.map((item) => {
    const kindText = item.kind === "general" ? "综合采购" : "零星材料";
    const baseLabel = `${kindText} · ${item.code} · ${item.projectName} · ${item.reason}`;
    const reason = incompatibilityReason(item);
    return {
      label: reason ? `${baseLabel}（${reason}）` : baseLabel,
      value: optionKey(item),
      disabled: Boolean(reason)
    };
  })
);

function handleChange(nextValue: unknown) {
  const rawList = Array.isArray(nextValue)
    ? nextValue.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const deduped: string[] = [];
  const seen = new Set<string>();
  let anchor: { kind: "general" | "spot_material"; scope: "project" | "company_daily"; projectId: string | null } | null =
    props.lockedKind || props.lockedScope || props.lockedProjectId !== undefined
      ? {
          kind: props.lockedKind ?? (optionByKey.value.get(rawList[0] ?? "")?.kind ?? "general"),
          scope: props.lockedScope ?? (optionByKey.value.get(rawList[0] ?? "")?.scope ?? "project"),
          projectId: props.lockedProjectId === undefined
            ? (optionByKey.value.get(rawList[0] ?? "")?.projectId ?? null)
            : props.lockedProjectId
        }
      : null;

  for (const key of rawList) {
    if (seen.has(key)) continue;
    const item = optionByKey.value.get(key);
    if (!item) {
      seen.add(key);
      deduped.push(key);
      continue;
    }
    if (!anchor) {
      anchor = {
        kind: item.kind,
        scope: item.scope,
        projectId: item.scope === "company_daily" ? null : item.projectId
      };
    } else {
      if (props.lockedKind && item.kind !== props.lockedKind) continue;
      if (!props.lockedKind && item.kind !== anchor.kind) continue;
      if (item.scope !== anchor.scope) continue;
      const itemProject = item.scope === "company_daily" ? null : item.projectId;
      if (anchor.projectId !== null && itemProject !== anchor.projectId) continue;
    }
    if (deduped.length >= props.maxCount) break;
    seen.add(key);
    deduped.push(key);
  }
  emit("update:modelValue", deduped);
}
</script>

<template>
  <t-select
    :value="modelValue"
    :options="selectOptions"
    :loading="loading"
    :disabled="disabled"
    :placeholder="placeholder"
    multiple
    filterable
    clearable
    @change="handleChange"
  />
</template>
