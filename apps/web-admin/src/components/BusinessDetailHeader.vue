<script setup lang="ts">
import { computed } from "vue";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import JgCopyText from "./JgCopyText.vue";
import JgStatusTag from "./JgStatusTag.vue";

const props = withDefaults(defineProps<{
  businessCode: string;
  title: string;
  status: string;
  statusTone?: BusinessSummaryTone;
  owner: string;
  currentNode: string;
  nextStep: string;
  requestedAmount?: string;
  amountLabel?: string;
  primaryActionLabel?: string;
  primaryActionDisabled?: boolean;
}>(), {
  statusTone: "default",
  requestedAmount: "",
  amountLabel: "申请金额",
  primaryActionLabel: "",
  primaryActionDisabled: false
});

const emit = defineEmits<{
  "primary-action": [];
}>();

const visibleFacts = computed(() => [
  { label: props.amountLabel, value: props.requestedAmount, isAmount: true },
  { label: "责任人/部门", value: props.owner, isAmount: false },
  { label: "当前节点", value: props.currentNode, isAmount: false },
  { label: "下一步", value: props.nextStep, isAmount: false }
].filter((item, index, facts) =>
  item.value &&
  item.value !== "-" &&
  item.value !== props.status &&
  facts.findIndex((candidate) => candidate.value === item.value) === index
));
</script>

<template>
  <header class="business-detail-header">
    <div class="business-detail-header__layout">
      <div class="business-detail-header__main">
        <JgCopyText
          class="business-detail-header__code"
          :text="businessCode"
          label="业务编号"
        />
        <div class="business-detail-header__title-row">
          <div>
            <h1>{{ title }}</h1>
          </div>
          <JgStatusTag
            :label="status"
            :tone="statusTone"
            size="medium"
          />
        </div>
      </div>
      <div class="business-detail-header__actions">
        <t-button
          v-if="primaryActionLabel"
          theme="primary"
          :disabled="primaryActionDisabled"
          @click="emit('primary-action')"
        >
          {{ primaryActionLabel }}
        </t-button>
        <slot name="actions" />
      </div>
      <dl
        v-if="visibleFacts.length"
        class="business-detail-header__facts"
      >
        <div
          v-for="fact in visibleFacts"
          :key="fact.label"
          :class="{ 'business-detail-header__fact--amount': fact.isAmount }"
        >
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
    </div>
  </header>
</template>

<style scoped>
.business-detail-header {
  min-width: 0;
  padding: 0;
  background: var(--jg-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-panel);
  container-name: jg-detail-header;
  container-type: inline-size;
}

.business-detail-header__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--jg-space-md) var(--jg-space-xl);
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
}

.business-detail-header__main {
  min-width: 0;
}

.business-detail-header__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.business-detail-header__title-row > div {
  min-width: 0;
  flex: 0 1 auto;
}

.business-detail-header__code {
  display: inline-block;
  margin-bottom: 6px;
  color: var(--jg-text-muted);
  font-size: 12px;
  font-weight: 500;
}

.business-detail-header h1 {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.35;
}

.business-detail-header__title-row :deep(.t-tag) {
  width: max-content;
  flex: 0 0 auto;
  align-self: center;
}

.business-detail-header__facts {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 14px 28px;
  margin: var(--jg-space-xs) 0 0;
  padding-top: var(--jg-space-md-plus);
  border-top: var(--jg-border-width-base) solid var(--jg-border);
  font-variant-numeric: tabular-nums;
}

.business-detail-header__facts > div {
  display: grid;
  gap: 4px;
  min-width: 112px;
}

.business-detail-header__facts > div + div {
  padding-inline-start: 24px;
  border-inline-start: var(--jg-border-width-base) solid var(--jg-border);
}

.business-detail-header dt {
  color: var(--jg-text-muted);
  font-size: 12px;
  font-weight: 400;
}

.business-detail-header dd {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.business-detail-header__fact--amount dd {
  color: var(--jg-brand);
  font-size: 20px;
  font-weight: 700;
  line-height: 1.25;
}

.business-detail-header__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

@container jg-detail-header (max-width: 760px) {
  .business-detail-header__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-md-plus);
    padding: var(--jg-space-lg);
  }

  .business-detail-header__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 16px;
    align-items: start;
  }

  .business-detail-header__facts > div + div {
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .business-detail-header__fact--amount {
    grid-column: 1 / -1;
  }
}
</style>
