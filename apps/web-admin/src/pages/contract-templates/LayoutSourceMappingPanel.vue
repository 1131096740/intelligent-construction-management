<template>
  <t-card title="原文自动填写位置">
    <p>逐项选择原文段落，输入其中需自动填写的准确文字。系统不自动猜测；重复文字请明确选择第几处，并核对前后文。</p>
    <t-alert v-if="message" theme="error" :message="message" />
    <t-loading :loading="loading">
      <section v-if="source" aria-label="Word实际原文" class="source-text">
        <p v-for="position in source.positions" :key="position.positionId">{{ position.text }}</p>
      </section>
      <dl
        v-if="!editable && rows.length"
        class="mapping-readonly-list"
        aria-label="已发布版式自动填写映射"
      >
        <div
          v-for="row in rows"
          :key="row.rowId"
          class="mapping-readonly-item"
        >
          <dt>{{ row.label }}{{ row.required ? '（必选）' : '（可选）' }}</dt>
          <dd>
            <strong>{{ row.selectedText || '未映射原文' }}</strong>
            <span>{{ positionLabel(row.positionId) }}</span>
          </dd>
        </div>
      </dl>
      <template v-else>
        <section v-for="row in rows" :key="row.rowId" :aria-label="`${row.label}填写位置`" class="mapping-row">
          <h3>{{ row.label }}{{ row.required ? '（必选）' : '（可选）' }}</h3>
          <t-select v-model="row.positionId" :options="positionOptions" :disabled="!editable || busy" placeholder="选择原文段落" clearable @update:model-value="row.occurrenceStart = null" />
          <t-input v-model="row.selectedText" :disabled="!editable || busy" placeholder="输入需自动填写的原文" @update:model-value="row.occurrenceStart = null" />
          <t-select v-if="occurrences(row).length > 1" v-model="row.occurrenceStart" :options="occurrences(row)" :disabled="!editable || busy" placeholder="选择出现位置" clearable />
          <t-input v-model="sampleValues[row.key]" :disabled="!editable || busy" placeholder="填写预览样例值" />
          <JgActionButton
            v-if="!row.required"
            variant="text"
            :disabled="!editable || busy"
            :disabled-reason="busy ? '正在处理中，请稍候' : !editable ? '当前为只读模式，不可移除填写位置' : ''"
            @click="rows = rows.filter(value => value.rowId !== row.rowId)"
          >
            移除此位置
          </JgActionButton>
        </section>
      </template>
    </t-loading>
    <t-space v-if="editable" class="mapping-actions" break-line>
      <t-select v-model="additionalField" :options="fieldOptions" placeholder="选择其他字段或增加重复位置" />
      <JgActionButton
        :disabled="!additionalField || busy"
        :disabled-reason="addPositionDisabledReason"
        @click="addPosition"
      >
        增加填写位置
      </JgActionButton>
    </t-space>
    <t-space class="mapping-actions" break-line>
      <JgActionButton
        v-if="editable"
        :disabled="!canMapSource || busy"
        :disabled-reason="saveDisabledReason"
        :loading="busy"
        @click="save"
      >
        保存填写位置
      </JgActionButton>
      <JgActionButton
        v-if="editable"
        theme="primary"
        :disabled="!canConfirmSource || dirty || !source?.mappingFingerprint || !inspectionCurrent || !previewSucceeded || busy"
        :disabled-reason="confirmDisabledReason"
        @click="confirm"
      >
        确认当前原文、位置和真实预览
      </JgActionButton>
      <span>{{ confirmed ? '当前修订填写位置已由主管确认' : '尚未确认当前修订，不可提交发布' }}</span>
    </t-space>
  </t-card>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getLayoutSourcePositions, saveLayoutSourceMapping, confirmLayoutSourceMapping, type LayoutSourcePositions } from "../../api/contract-template-mapping.api";
import { formatUnknownApiError } from "../../api/error-message";
import JgActionButton from "../../components/JgActionButton.vue";
const props = defineProps<{ versionId: string; revision: number; editable: boolean; inspectionCurrent: boolean; previewSucceeded: boolean; previewJobId?: string }>();
const emit = defineEmits<{ (event: "changed"): void; (event: "dirty-change", value: boolean): void; (event: "confirmation-state", value: boolean): void }>();
type MappingRow = { rowId: number; key: string; label: string; required: boolean; positionId: string; selectedText: string; occurrenceStart: number | null };
const source = ref<LayoutSourcePositions | null>(null);
const rows = ref<MappingRow[]>([]);
const sampleValues = ref<Record<string, string>>({});
const baseline = ref("");
const message = ref("");
const loading = ref(false);
const busy = ref(false);
const confirmed = ref(false);
let generation = 0;
let nextRowId = 1;
const additionalField = ref("");
const fieldOptions = computed(() => source.value?.fields.map(field => ({ label: field.label, value: field.key })) ?? []);
const serialized = computed(() => JSON.stringify(rows.value.map(row => [row.key, row.positionId, row.selectedText, row.occurrenceStart])));
const dirty = computed(() => Boolean(baseline.value) && serialized.value !== baseline.value);
const mapSourceAction = computed(() => source.value?.availableActions.find((action) => action.key === "map_source") ?? null);
const confirmSourceAction = computed(() => source.value?.availableActions.find((action) => action.key === "confirm_source") ?? null);
const canMapSource = computed(() => Boolean(mapSourceAction.value?.enabled));
const canConfirmSource = computed(() => Boolean(confirmSourceAction.value?.enabled));
const addPositionDisabledReason = computed(() => {
  if (busy.value) return "正在处理中，请稍候";
  if (!additionalField.value) return "请先在左侧下拉框选择要增加的字段";
  return "";
});
const saveDisabledReason = computed(() => {
  if (busy.value) return "正在保存填写位置，请稍候";
  if (!canMapSource.value) {
    return mapSourceAction.value?.disabledReason?.trim() || "当前版式状态或权限暂不允许保存填写位置";
  }
  return "";
});
const confirmDisabledReason = computed(() => {
  if (busy.value) return "正在处理中，请稍候";
  const missing: string[] = [];
  if (!canConfirmSource.value) {
    missing.push(confirmSourceAction.value?.disabledReason?.trim() || "当前账号或版式状态暂无确认权限");
  }
  if (dirty.value) {
    missing.push("存在未保存的填写位置修改，请先保存填写位置");
  }
  if (!source.value?.mappingFingerprint) {
    missing.push("尚未保存有效的原文填写位置映射");
  }
  if (!props.inspectionCurrent) {
    missing.push("当前修订尚未完成版式检查，请先执行检查");
  }
  if (!props.previewSucceeded) {
    missing.push("当前修订尚未通过真实预览校验，请先生成真实预览");
  }
  if (missing.length === 0) return "";
  if (missing.length === 1) return missing[0];
  return `尚缺以下前置条件：${missing.map((item, idx) => `${idx + 1}. ${item}`).join("；")}`;
});
const positionOptions = computed(() => source.value?.positions.map(position => ({ label: `${position.part.includes("header") ? "页眉" : position.part.includes("footer") ? "页脚" : "正文"}第${position.paragraphIndex + 1}段：${position.text}`, value: position.positionId })) ?? []);
function positionLabel(positionId: string) {
  return positionOptions.value.find((option) => option.value === positionId)?.label ?? "未指定段落";
}
watch(dirty, value => { emit("dirty-change", value); emit("confirmation-state", !value && confirmed.value); });
watch(confirmed, value => emit("confirmation-state", value && !dirty.value));
watch(() => [props.versionId, props.revision, props.previewJobId], () => { void load(); }, { immediate: true });
watch(() => [props.previewSucceeded, props.inspectionCurrent], () => { if (!dirty.value) void load(); });
async function load() {
  const request = ++generation;
  loading.value = true;
  message.value = "";
  try {
    const result = await getLayoutSourcePositions(props.versionId);
    if (generation !== request) return;
    if (source.value?.versionId !== result.versionId) sampleValues.value = {};
    source.value = result;
    rows.value = result.fields.flatMap(field => {
      const bindings = result.bindings.filter(value => value.fieldKey === field.key);
      if (!bindings.length && !field.required) return [];
      return (bindings.length ? bindings : [undefined]).map((binding, index) => {
        const position = result.positions.find(value => value.positionId === binding?.positionId);
        return { ...field, rowId: nextRowId++, required: field.required && index === 0, positionId: position?.positionId ?? "", selectedText: position && binding ? position.text.slice(binding.start, binding.end) : "", occurrenceStart: binding?.start ?? null };
      });
    });
    baseline.value = serialized.value;
    confirmed.value = result.confirmed;
    emit("dirty-change", false);
    emit("confirmation-state", result.confirmed);
  } catch (error) {
    if (generation === request) { source.value = null; confirmed.value = false; message.value = formatUnknownApiError(error, "Word 原文读取失败，请检查后重试"); }
  } finally { if (generation === request) loading.value = false; }
}
function addPosition() {
  const field = source.value?.fields.find(value => value.key === additionalField.value);
  if (!field) return;
  rows.value.push({ ...field, rowId: nextRowId++, required: false, positionId: "", selectedText: "", occurrenceStart: null });
  additionalField.value = "";
}
async function saveMappingWithCapability(versionId: string, body: Parameters<typeof saveLayoutSourceMapping>[1]) {
  const capability = await getLayoutSourcePositions(versionId);
  const operationAllowed = capability.availableActions.some(action => action.key === "map_source" && action.enabled);
  if (!operationAllowed) throw new Error("当前版式不允许此操作，请刷新后重试");
  const matchesRequestedVersion = capability.versionId === versionId;
  if (!matchesRequestedVersion) throw new Error("版式版本已变化，请刷新后重试");
  const matchesRequestedRevision = capability.draftRevision === body.expectedRevision;
  if (!matchesRequestedRevision) throw new Error("版式修订已变化，请重新选择填写位置");
  return saveLayoutSourceMapping(versionId, body);
}

async function confirmMappingWithCapability(versionId: string, body: Parameters<typeof confirmLayoutSourceMapping>[1]) {
  const capability = await getLayoutSourcePositions(versionId);
  const operationAllowed = capability.availableActions.some(action => action.key === "confirm_source" && action.enabled);
  if (!operationAllowed) throw new Error("当前版式不允许此操作，请刷新后重试");
  const matchesRequestedVersion = capability.versionId === versionId;
  if (!matchesRequestedVersion) throw new Error("版式版本已变化，请刷新后重试");
  const matchesRequestedRevision = capability.draftRevision === body.expectedRevision;
  if (!matchesRequestedRevision) throw new Error("版式修订已变化，请重新选择填写位置");
  return confirmLayoutSourceMapping(versionId, body);
}

function occurrences(row: MappingRow) {
  const text = source.value?.positions.find(position => position.positionId === row.positionId)?.text;
  if (!text || !row.selectedText) return [];
  const result: Array<{ value: number; label: string }> = [];
  let start = text.indexOf(row.selectedText);
  while (start >= 0) {
    const end = start + row.selectedText.length;
    result.push({ value: start, label: `第${result.length + 1}处：${start > 12 ? "…" : ""}${text.slice(Math.max(0, start - 12), start)}【${row.selectedText}】${text.slice(end, end + 12)}${end + 12 < text.length ? "…" : ""}` });
    start = text.indexOf(row.selectedText, start + 1);
  }
  return result;
}

async function save() {
  const current = source.value;
  if (!current?.availableActions.some(action => action.key === "map_source" && action.enabled)) return;
  busy.value = true;
  message.value = "";
  try {
    const bindings = rows.value.map(row => {
      const position = current.positions.find(value => value.positionId === row.positionId);
      const choices = occurrences(row);
      const start = choices.length === 1 ? choices[0].value : row.occurrenceStart;
      if (!position || !row.selectedText || start === null || !choices.some(choice => choice.value === start)) throw new Error(`请为${row.label}选择准确的原文出现位置`);
      return { fieldKey: row.key, positionId: position.positionId, start, end: start + row.selectedText.length };
    });
    await saveMappingWithCapability(props.versionId, { expectedRevision: current.draftRevision, sourceFileId: current.sourceFileId, sourceSha256: current.sourceSha256, bindings });
    baseline.value = serialized.value;
    confirmed.value = false;
    emit("dirty-change", false);
    emit("changed");
  } catch (error) { message.value = formatUnknownApiError(error, "填写位置保存失败，所选原文已保留"); }
  finally { busy.value = false; }
}
async function confirm() {
  const current = source.value;
  if (!current?.mappingFingerprint || !current.availableActions.some(action => action.key === "confirm_source" && action.enabled)) return;
  busy.value = true;
  message.value = "";
  try {
    await confirmMappingWithCapability(props.versionId, { expectedRevision: current.draftRevision, sourceFileId: current.sourceFileId, sourceSha256: current.sourceSha256, mappingFingerprint: current.mappingFingerprint });
    await load();
    emit("changed");
  } catch (error) { message.value = formatUnknownApiError(error, "确认失败，请重新检查并预览"); }
  finally { busy.value = false; }
}
function previewSampleData() {
  const result: Record<string, unknown> = {};
  for (const row of rows.value) {
    const value = sampleValues.value[row.key] ?? "";
    if (row.required && !value.trim()) throw new Error(`请填写${row.label}的预览样例值`);
    if (!value) continue;
    const parts = row.key.split(".");
    let target = result;
    for (const part of parts.slice(0, -1)) { target[part] ??= {}; target = target[part] as Record<string, unknown>; }
    target[parts[parts.length - 1]] = value;
  }
  return result;
}
defineExpose({ previewSampleData });
</script>
<style scoped>
.source-text { max-height: min(50vh, 24rem); overflow: auto; border: 1px solid var(--jg-color-border); padding: var(--jg-space-md); white-space: pre-wrap; overflow-wrap: anywhere; }
.mapping-row { display: grid; gap: var(--jg-space-sm); margin-block: var(--jg-space-lg); grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); }
.mapping-row h3 { grid-column: 1 / -1; margin: 0; font-size: var(--jg-font-size-body); }
.mapping-readonly-list { display: grid; gap: var(--jg-space-xs); margin: var(--jg-space-md) 0 0; padding: 0; }
.mapping-readonly-item { display: grid; grid-template-columns: minmax(140px, 220px) minmax(0, 1fr); gap: var(--jg-space-xs) var(--jg-space-md); padding: var(--jg-space-sm) var(--jg-space-md); border: 1px solid var(--jg-color-border-subtle); border-radius: var(--jg-radius-control); background: var(--jg-color-bg-muted); }
.mapping-readonly-item dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.mapping-readonly-item dd { margin: 0; display: grid; gap: 2px; min-width: 0; }
.mapping-readonly-item dd strong { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); overflow-wrap: anywhere; }
.mapping-readonly-item dd span { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); overflow-wrap: anywhere; }
@media (max-width: 767px) { .mapping-readonly-item { grid-template-columns: minmax(0, 1fr); } }
.mapping-actions { margin-top: var(--jg-space-lg); flex-wrap: wrap; }
</style>
