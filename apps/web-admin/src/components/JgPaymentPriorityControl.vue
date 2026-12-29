<template>
  <span class="jg-pay-priority" @click.stop="stopClickPropagation">
    <t-popup
      v-if="canEdit"
      v-model:visible="open"
      trigger="click"
      placement="bottom-left"
      :z-index="2550"
      :destroy-on-close="false"
    >
      <t-tooltip
        :content="tooltipText"
        placement="top"
      >
        <t-button
          variant="text"
          size="small"
          class="jg-pay-priority__trigger"
          :aria-label="`调整付款优先级，当前：${priorityLabel}`"
          @click="openEditor"
        >
          <t-tag
            size="small"
            :theme="tagTheme"
            :variant="tagVariant"
          >
            {{ priorityLabel }}
          </t-tag>
        </t-button>
      </t-tooltip>
      <template #content>
        <div class="jg-pay-priority__panel">
          <div class="jg-pay-priority__head">
            <strong>付款优先级</strong>
            <span class="jg-pay-priority__sub">优先付排最前，可暂缓沉底</span>
          </div>
          <t-radio-group
            v-model="draftPriority"
            variant="default-filled"
            size="small"
          >
            <t-radio-button value="urgent">优先付</t-radio-button>
            <t-radio-button value="normal">正常</t-radio-button>
            <t-radio-button value="deferred">可暂缓</t-radio-button>
          </t-radio-group>
          <t-input
            v-model="draftNote"
            size="small"
            clearable
            :maxlength="200"
            placeholder="选填说明，如：老板交代今天付 / 等发票到再付"
            @enter="save"
          />
          <p v-if="updatedMeta" class="jg-pay-priority__meta">{{ updatedMeta }}</p>
          <p v-if="saveError" class="jg-pay-priority__error">{{ saveError }}</p>
          <div class="jg-pay-priority__actions">
            <t-button
              size="small"
              variant="outline"
              :disabled="saving"
              @click="open = false"
            >
              取消
            </t-button>
            <t-button
              size="small"
              theme="primary"
              :loading="saving"
              @click="save"
            >
              确定
            </t-button>
          </div>
        </div>
      </template>
    </t-popup>
    <t-tooltip
      v-else-if="priority !== 'normal' || note"
      :content="tooltipText"
      placement="top"
    >
      <t-tag
        size="small"
        :theme="tagTheme"
        :variant="tagVariant"
      >
        {{ priorityLabel }}
      </t-tag>
    </t-tooltip>
    <span v-if="note && showInlineNote" class="jg-pay-priority__note">{{ note }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { MessagePlugin } from "tdesign-vue-next";
import {
  fetchPaymentQueuePriorityCapability,
  setPaymentQueuePriority,
  type PaymentQueuePriorityBusinessType,
  type PaymentQueuePriorityLevel,
  type PaymentQueuePriorityResponse
} from "../api/payment-queue-priority.api";
import { formatUnknownApiError } from "../api/error-message";
import { formatBeijingDateTime } from "../lib/date-display";

const props = withDefaults(
  defineProps<{
    businessType: PaymentQueuePriorityBusinessType;
    businessId: string;
    priority?: PaymentQueuePriorityLevel;
    note?: string | null;
    updatedByName?: string | null;
    updatedAt?: string | null;
    canEdit?: boolean;
    showInlineNote?: boolean;
  }>(),
  {
    priority: "normal",
    note: null,
    updatedByName: null,
    updatedAt: null,
    canEdit: false,
    showInlineNote: false
  }
);

const emit = defineEmits<{
  (e: "updated", payload: PaymentQueuePriorityResponse): void;
}>();

const open = ref(false);
const saving = ref(false);
const saveError = ref("");
const draftPriority = ref<PaymentQueuePriorityLevel>(props.priority);
const draftNote = ref(props.note ?? "");

const priorityLabel = computed(() => {
  if (props.priority === "urgent") return "优先付";
  if (props.priority === "deferred") return "可暂缓";
  return "正常";
});

const tagTheme = computed<"danger" | "default">(() => {
  if (props.priority === "urgent") return "danger";
  return "default";
});

const tagVariant = computed<"light" | "light-outline" | "outline">(() => {
  if (props.priority === "urgent") return "light";
  if (props.priority === "deferred") return "outline";
  return "light-outline";
});

const updatedMeta = computed(() => {
  if (!props.updatedByName && !props.updatedAt) return "";
  const parts: string[] = [];
  if (props.updatedByName) parts.push(`最近由 ${props.updatedByName} 标记`);
  if (props.updatedAt) {
    const formatted = formatBeijingDateTime(new Date(props.updatedAt), { seconds: false, emptyText: "" });
    if (formatted) parts.push(formatted);
  }
  return parts.join(" · ");
});

const tooltipText = computed(() => {
  const base = props.canEdit ? `点击调整付款优先级（当前：${priorityLabel.value}）` : `付款优先级：${priorityLabel.value}`;
  const details = [props.note ? `说明：${props.note}` : "", updatedMeta.value].filter(Boolean).join(" · ");
  return details ? `${base} · ${details}` : base;
});

function stopClickPropagation() {
  // Prevent parent row click navigation when interacting with priority controls.
}

function syncDraftFromProps() {
  draftPriority.value = props.priority;
  draftNote.value = props.note ?? "";
  saveError.value = "";
}

function openEditor() {
  syncDraftFromProps();
}

watch(open, (visible) => {
  if (visible) {
    syncDraftFromProps();
  }
});

watch([() => props.priority, () => props.note], () => {
  if (!saving.value) {
    draftPriority.value = props.priority;
    draftNote.value = props.note ?? "";
  }
});

async function setPaymentQueuePriorityWithCapability(
  payload: Parameters<typeof setPaymentQueuePriority>[0]
) {
  const capability = await fetchPaymentQueuePriorityCapability(
    payload.businessType,
    payload.businessId
  );
  const operationAllowed = capability.canEdit;
  if (!operationAllowed) {
    throw new Error("当前账号无权调整该待付申请单的付款优先级，请刷新页面");
  }
  return setPaymentQueuePriority(payload);
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  saveError.value = "";
  try {
    const result = await setPaymentQueuePriorityWithCapability({
      businessType: props.businessType,
      businessId: props.businessId,
      priority: draftPriority.value,
      note: draftNote.value.trim() || null
    });
    open.value = false;
    emit("updated", result);
    MessagePlugin.success(
      result.priority === "urgent"
        ? "已标为「优先付」，已自动排到最前"
        : result.priority === "deferred"
          ? "已标为「可暂缓」，已自动排到后面"
          : "已恢复为「正常」优先级"
    );
  } catch (err) {
    saveError.value = formatUnknownApiError(err, "优先级保存失败");
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.jg-pay-priority {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.jg-pay-priority__trigger {
  padding: 0;
  height: auto;
  min-width: 0;
}

.jg-pay-priority__panel {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs);
  min-width: 240px;
  max-width: 300px;
}

.jg-pay-priority__head {
  display: grid;
  gap: var(--jg-space-xs);
}

.jg-pay-priority__head strong {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.jg-pay-priority__sub,
.jg-pay-priority__meta,
.jg-pay-priority__note {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-pay-priority__error {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-danger);
}

.jg-pay-priority__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
}
</style>
