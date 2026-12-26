<script setup lang="ts">
import { computed } from "vue";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import JgCopyText from "./JgCopyText.vue";
import JgStatusTag from "./JgStatusTag.vue";

export interface JgDetailHeaderProps {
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
}

const props = withDefaults(defineProps<JgDetailHeaderProps>(), {
  statusTone: "default",
  requestedAmount: "",
  amountLabel: "申请金额",
  primaryActionLabel: "",
  primaryActionDisabled: false
});

const emit = defineEmits<{
  "primary-action": [];
}>();

const visibleFacts = computed(() =>
  [
    { label: props.amountLabel, value: props.requestedAmount, isAmount: true },
    { label: "责任人/部门", value: props.owner, isAmount: false },
    { label: "当前节点", value: props.currentNode, isAmount: false },
    { label: "下一步", value: props.nextStep, isAmount: false }
  ].filter(
    (item, index, facts) =>
      item.value &&
      item.value !== "-" &&
      item.value !== props.status &&
      facts.findIndex((candidate) => candidate.value === item.value) === index
  )
);
</script>

<template>
  <header class="jg-detail-header business-detail-header">
    <div class="jg-detail-header__layout">
      <div class="jg-detail-header__main">
        <JgCopyText
          class="jg-detail-header__code"
          :text="businessCode"
          label="业务编号"
        />
        <div class="jg-detail-header__title-row">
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
      <div class="jg-detail-header__actions">
        <t-button
          v-if="primaryActionLabel"
          theme="primary"
          size="medium"
          :disabled="primaryActionDisabled"
          @click="emit('primary-action')"
        >
          {{ primaryActionLabel }}
        </t-button>
        <slot name="actions" />
      </div>
      <dl
        v-if="visibleFacts.length"
        class="jg-detail-header__facts"
      >
        <div
          v-for="fact in visibleFacts"
          :key="fact.label"
          :class="{ 'jg-detail-header__fact--amount': fact.isAmount }"
        >
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
    </div>
  </header>
</template>

<style scoped>
.jg-detail-header {
  min-width: 0;
  padding: 0;
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  container-name: jg-detail-header;
  container-type: inline-size;
}

.jg-detail-header__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) fit-content(52%);
  align-items: start;
  gap: var(--jg-space-md) var(--jg-space-xl);
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
}

.jg-detail-header__main {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.jg-detail-header__title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm-plus);
}

.jg-detail-header__title-row > div {
  min-width: 0;
  flex: 0 1 auto;
}

.jg-detail-header__code {
  max-width: 100%;
  margin-bottom: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.jg-detail-header h1 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  text-wrap: balance;
}

.jg-detail-header__title-row :deep(.t-tag) {
  width: max-content;
  flex: 0 0 auto;
  align-self: center;
}

.jg-detail-header__facts {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-md-plus) var(--jg-space-xl);
  margin: var(--jg-space-xs) 0 0;
  padding-top: var(--jg-space-md-plus);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-detail-header__facts > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 112px;
}

.jg-detail-header__facts > div + div {
  padding-inline-start: var(--jg-space-xl);
  border-inline-start: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-detail-header dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
}

.jg-detail-header dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-body);
}

.jg-detail-header__fact--amount dd {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
}

.jg-detail-header__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  max-width: 100%;
}

@container jg-detail-header (max-width: 900px) {
  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr) fit-content(46%);
    gap: var(--jg-space-md) var(--jg-space-lg);
  }
}

@container jg-detail-header (max-width: 760px) {
  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-md-plus);
    padding: var(--jg-space-lg);
  }

  .jg-detail-header__actions {
    width: 100%;
  }

  .jg-detail-header__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md) var(--jg-space-lg);
    align-items: start;
  }

  .jg-detail-header__facts > div {
    min-width: 0;
  }

  .jg-detail-header__facts > div + div {
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .jg-detail-header__fact--amount {
    grid-column: 1 / -1;
  }
}

@media (max-width: 767px) {
  .jg-detail-header__layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-md);
    padding: var(--jg-space-md);
  }

  .jg-detail-header__actions {
    width: 100%;
  }

  .jg-detail-header__facts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-md) var(--jg-space-lg);
    align-items: start;
  }

  .jg-detail-header__facts > div {
    min-width: 0;
  }

  .jg-detail-header__facts > div + div {
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .jg-detail-header__fact--amount {
    grid-column: 1 / -1;
  }
}
</style>
