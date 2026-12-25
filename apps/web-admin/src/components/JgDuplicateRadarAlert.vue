<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  fetchDuplicateRadar,
  type DuplicateRadarResult
} from "../api/approval-insights.api";
import { yuanTextToCentsText } from "../lib/money";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";

const props = withDefaults(
  defineProps<{
    businessType?: string;
    businessId?: string;
    projectId?: string | null;
    counterpartyName?: string | null;
    amountYuan?: string | null;
    amountCents?: string | null;
    fileIds?: readonly string[];
  }>(),
  {
    businessType: "payment_request",
    businessId: undefined,
    projectId: null,
    counterpartyName: null,
    amountYuan: null,
    amountCents: null,
    fileIds: () => []
  }
);

const result = ref<DuplicateRadarResult | null>(null);
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let abortController: AbortController | null = null;

const resolvedAmountCents = computed(() => {
  if (props.amountCents && /^\d+$/u.test(props.amountCents.trim())) {
    return props.amountCents.trim();
  }
  if (!props.amountYuan?.trim()) return "";
  try {
    const cents = yuanTextToCentsText(props.amountYuan.trim());
    return cents && /^\d+$/u.test(cents) && cents !== "0" ? cents : "";
  } catch {
    return "";
  }
});

const canQuery = computed(() => {
  const hasFileIds = (props.fileIds?.length ?? 0) > 0;
  const hasNearTuple = Boolean(
    props.projectId?.trim() &&
    props.counterpartyName?.trim() &&
    resolvedAmountCents.value
  );
  return hasFileIds || hasNearTuple;
});

async function runCheck() {
  if (!canQuery.value) {
    abortController?.abort();
    abortController = null;
    result.value = null;
    return;
  }
  abortController?.abort();
  const controller = new AbortController();
  abortController = controller;
  try {
    const fetched = await fetchDuplicateRadar(
      {
        businessType: props.businessType,
        businessId: props.businessId,
        projectId: props.projectId ?? undefined,
        counterpartyName: props.counterpartyName ?? undefined,
        amountCents: resolvedAmountCents.value || undefined,
        fileIds: props.fileIds
      },
      controller.signal
    );
    if (abortController !== controller) return;
    result.value = fetched;
  } catch (error) {
    if (abortController !== controller || (error instanceof DOMException && error.name === "AbortError")) return;
    result.value = null;
  }
}

function scheduleCheck() {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (!canQuery.value) {
    result.value = null;
    return;
  }
  debounceTimer = setTimeout(() => {
    void runCheck();
  }, 350);
}

onMounted(() => {
  scheduleCheck();
});

watch(
  () => [
    props.businessType,
    props.businessId,
    props.projectId,
    props.counterpartyName,
    resolvedAmountCents.value,
    (props.fileIds ?? []).join(",")
  ],
  () => {
    scheduleCheck();
  }
);

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  abortController?.abort();
});
</script>

<template>
  <t-alert
    v-if="result?.hasDuplicates"
    theme="warning"
    title="发现相似或可能重复的单据/附件（仅提醒核对，不阻断正常周期付款）"
    class="jg-duplicate-radar-alert"
  >
    <template #message>
      <div class="radar-list">
        <div
          v-for="item in result.fileHashMatches"
          :key="`file-${item.businessType}-${item.businessId}-${item.sha256Prefix}`"
          class="radar-list__item"
        >
          <t-tag
            size="small"
            theme="danger"
            variant="light"
          >
            完全相同的附件
          </t-tag>
          <JgBusinessRecordLink
            :new-tab="true"
            :business-type="item.businessType"
            :record-id="item.businessId"
            :label="item.businessCode"
            mono
          />
          <span class="radar-list__desc">{{ item.statusLabel }} · {{ item.reason }}</span>
        </div>
        <div
          v-for="item in result.nearDuplicateMatches"
          :key="`near-${item.businessType}-${item.businessId}`"
          class="radar-list__item"
        >
          <t-tag
            size="small"
            theme="warning"
            variant="light"
          >
            近 30 天相似单据
          </t-tag>
          <JgBusinessRecordLink
            :new-tab="true"
            :business-type="item.businessType"
            :record-id="item.businessId"
            :label="item.businessCode"
            mono
          />
          <span class="radar-list__desc">相隔 {{ item.daysApart }} 天 · {{ item.statusLabel }} · {{ item.reason }}</span>
        </div>
      </div>
    </template>
  </t-alert>
</template>

<style scoped>
.jg-duplicate-radar-alert {
  grid-column: 1 / -1;
}

.radar-list {
  display: grid;
  gap: var(--jg-space-xs);
}

.radar-list__item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.radar-list__desc {
  color: var(--jg-color-text-secondary);
}
</style>
