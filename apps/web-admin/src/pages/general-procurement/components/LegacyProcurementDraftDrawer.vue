<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useAuthStore } from "../../../auth/auth.store";
import type { BusinessEntryDraftPayload, GeneralProcurementCategory } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import JgSlideDrawer from "../../../components/JgSlideDrawer.vue";
import { fetchProcurementOptions, fetchProcurementDetail, updateProcurement, type ProcurementDetail, type ProcurementOptions } from "../../../api/general-procurement.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { centsTextToYuanText, yuanTextToCentsText } from "../../../lib/money";
const props = defineProps<{ visible: boolean; detail: ProcurementDetail }>();
const emit = defineEmits<{ "update:visible": [value: boolean]; saved: [id: string] }>();
const options = ref<ProcurementOptions>(); const busy = ref(false); const loading = ref(false); const error = ref("");
const draft = ref<BusinessEntryDraftPayload>({ sceneKey: "general_procurement.application", values: {} });
const baselineSnapshot = ref("");
const isDirty = computed(
  () =>
    props.visible &&
    !busy.value &&
    Boolean(baselineSnapshot.value) &&
    JSON.stringify(draft.value.values) !== baselineSnapshot.value
);
const auth = useAuthStore(); const ownerId = ref(""); let loadGeneration = 0;
const choices = computed(() => ({ projectId: (options.value?.projects ?? []).map(item => ({ label: item.name, value: item.id })), companyEntityId: (options.value?.companies ?? []).map(item => ({ label: item.name, value: item.id })) }));
watch(() => props.visible, async visible => {
  const generation = ++loadGeneration; if (!visible) return;
  loading.value = true; error.value = ""; ownerId.value = auth.user?.id ?? "";
  try {
    const nextOptions = await fetchProcurementOptions();
    if (generation !== loadGeneration || !props.visible) return;
    const row = props.detail;
    if (row.requestProtocolVersion === 2 || row.requestedAmountCents === null) throw new Error("历史申请信息不完整，请刷新后核对");
    options.value = nextOptions;
    draft.value = { sceneKey: "general_procurement.application", definitionVersion: nextOptions.entryDefinition.version, values: {
      projectId: row.projectId, companyEntityId: row.companyEntityId, category: row.category, reason: row.reason,
      requestedAmountYuan: centsTextToYuanText(row.requestedAmountCents).replaceAll(",", "")
    } };
    baselineSnapshot.value = JSON.stringify(draft.value.values);
  } catch (cause) { if (generation === loadGeneration) error.value = formatUnknownApiError(cause, "申请表读取失败"); }
  finally { if (generation === loadGeneration) loading.value = false; }
});
async function save() {
  if (busy.value || loading.value) return; busy.value = true; error.value = "";
  try {
    if (!ownerId.value || auth.user?.id !== ownerId.value) throw new Error("登录状态已变化，请保留填写，重新登录后再核对");
    const value = draft.value.values;
    const payload = { projectId: String(value.projectId ?? ""), companyEntityId: String(value.companyEntityId ?? ""), category: String(value.category ?? "") as GeneralProcurementCategory,
      reason: String(value.reason ?? "").trim(), requestedAmountCents: yuanTextToCentsText(String(value.requestedAmountYuan ?? "")) };
    if (!payload.projectId || !payload.companyEntityId || !payload.reason || payload.requestedAmountCents == null || BigInt(payload.requestedAmountCents) <= 0n) throw new Error("请填齐项目、费用承担公司、用途和大于零的金额");
    const saved = await updateProcurementWithCapability(props.detail.id, { ...payload, revision: props.detail.revision });
    baselineSnapshot.value = JSON.stringify(draft.value.values);
    emit("update:visible", false); emit("saved", saved.id);
  } catch (cause) { error.value = formatUnknownApiError(cause, "草稿保存失败"); }
  finally { busy.value = false; }
}
async function updateProcurementWithCapability(id: string, body: Parameters<typeof updateProcurement>[1]) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) throw new Error("当前账号不能修改此申请");
  return updateProcurement(id, body);
}
const drawerRef = ref<{ requestClose?: () => void }>();
</script>
<template>
  <JgSlideDrawer
    ref="drawerRef"
    :visible="visible"
    title="修改历史综合采购申请"
    size="medium"
    :dirty="isDirty"
    :busy="busy"
    :close-on-overlay-click="false"
    @close="!busy && emit('update:visible', false)"
  >
    <section class="jg-surface-panel legacy-procurement-panel">
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      />
      <t-loading v-if="loading" :delay="200" />
      <BusinessEntryForm
        v-if="!loading && options"
        v-model="draft"
        :definition="options.entryDefinition"
        :options-by-field="choices"
        :readonly="busy"
      />
    </section>
    <template #footer>
      <t-space>
        <t-button
          theme="default"
          :disabled="busy"
          @click="drawerRef?.requestClose ? drawerRef.requestClose() : emit('update:visible', false)"
        >
          取消
        </t-button><t-button
          :loading="busy"
          :disabled="loading || !options"
          @click="save"
        >
          保存草稿
        </t-button>
      </t-space>
    </template>
  </JgSlideDrawer>
</template>

<style scoped>
.legacy-procurement-panel {
  padding: var(--jg-space-xl);
  display: grid;
  gap: var(--jg-space-md);
}
</style>
