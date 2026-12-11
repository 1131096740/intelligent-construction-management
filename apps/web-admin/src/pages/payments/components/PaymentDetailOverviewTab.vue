<template>
  <section
    class="tab-content"
    aria-label="付款概览"
  >
    <section
      v-if="businessEntryHistory.length"
      class="content-panel"
      aria-label="付款申请提交记录"
    >
      <header class="section-heading">
        <div>
          <h2>提交记录</h2>
          <p>按付款申请创建时冻结的字段定义和值展示。</p>
        </div>
      </header>
      <BusinessEntryGrid
        v-for="snapshot in businessEntryHistory"
        :key="`${snapshot.sceneKey}:${snapshot.revision}:${snapshot.frozenAt}`"
        :definition="snapshot.definition"
        :model-value="[frozenSnapshotDraft(snapshot)]"
        :readonly="true"
      />
    </section>

    <section class="content-panel content-panel--plain">
      <header class="section-heading">
        <div>
          <h2>审批与合同信息</h2>
          <p>审批状态与实际付款状态分开呈现，避免把审批通过误解为已付款。</p>
        </div>
      </header>
      <dl class="meta-grid">
        <div
          v-for="item in overviewMeta"
          :key="item.label"
        >
          <dt>{{ item.label }}</dt>
          <dd>
            <t-tag
              v-if="item.tone"
              size="small"
              :theme="item.tone"
              variant="light"
            >
              {{ item.value }}
            </t-tag>
            <span v-else>{{ item.value }}</span>
          </dd>
        </div>
      </dl>
    </section>

    <section class="content-panel overview-grid">
      <div class="overview-section">
        <header class="section-heading">
          <div>
            <h2>基础信息</h2>
            <p>展示本次申请的来源、金额和经办信息。</p>
          </div>
        </header>
        <dl class="info-list">
          <template
            v-for="item in baseInfo"
            :key="item.label"
          >
            <dt>{{ item.label }}</dt>
            <dd :class="{ 'payment-agreement-text': item.label.includes('付款约定') }">
              <JgCopyText
                v-if="isCopyablePaymentLabel(item.label)"
                :text="item.value"
                :label="item.label"
                :mono="isMonoPaymentLabel(item.label)"
              />
              <template v-else>{{ item.value }}</template>
            </dd>
          </template>
        </dl>
      </div>

      <div class="overview-section">
        <header class="section-heading">
          <div>
            <h2>追溯规则</h2>
            <p>用于解释这笔付款为什么能办、如何继续办理。</p>
          </div>
        </header>
        <ul class="rule-list">
          <li
            v-for="rule in traceRules"
            :key="rule"
          >
            {{ rule }}
          </li>
        </ul>
      </div>
    </section>

    <div class="execution-boundary">
      <span aria-hidden="true" />
      <strong>实付办理说明</strong>
      <p>{{ executionBlockMessage }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { BusinessEntryDraftPayload, BusinessEntryFrozenSnapshot } from "@jiangkong/shared-domain";
import BusinessEntryGrid from "../../../components/BusinessEntryGrid.vue";
import JgCopyText from "../../../components/JgCopyText.vue";

function isCopyablePaymentLabel(label: string) {
  return /(?:银行账号|账号|开户行|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isMonoPaymentLabel(label: string) {
  return /(?:银行账号|账号|统一社会信用代码|税号|编号|单号)/.test(label);
}
import type { PaymentDetailMetaItem } from "../payment-detail.config";

defineProps<{
  businessEntryHistory: BusinessEntryFrozenSnapshot[];
  overviewMeta: PaymentDetailMetaItem[];
  baseInfo: Array<{ label: string; value: string }>;
  traceRules: string[];
  executionBlockMessage: string;
}>();

function frozenSnapshotDraft(snapshot: BusinessEntryFrozenSnapshot): BusinessEntryDraftPayload {
  return {
    sceneKey: snapshot.sceneKey,
    definitionVersion: snapshot.definitionVersion,
    target: snapshot.target,
    expectedRevision: snapshot.revision,
    values: snapshot.values
  };
}
</script>

<style scoped>
.content-panel,
.content-panel--plain {
  overflow: hidden;
}

.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(280px, 1fr);
  gap: 0;
  padding: 0;
}

.overview-section {
  min-width: 0;
  padding: var(--jg-space-lg-plus) var(--jg-space-xl);
}

.overview-section + .overview-section {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.execution-boundary {
  display: grid;
  grid-template-columns: var(--jg-layout-dot-sm) auto minmax(0, 1fr);
  align-items: center;
  gap: var(--jg-space-sm-plus);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.execution-boundary > span {
  width: var(--jg-layout-dot-sm);
  height: var(--jg-layout-dot-sm);
  margin-top: var(--jg-space-xs);
  border-radius: 50%;
  background: var(--jg-color-warning);
}

.execution-boundary strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.execution-boundary p {
  margin: 0;
  line-height: var(--jg-line-height-body);
}

.info-list {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: var(--jg-space-md) var(--jg-space-lg-plus);
  margin: 0;
  align-items: baseline;
}

.info-list dt {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
}

.info-list dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  overflow-wrap: anywhere;
}

.payment-agreement-text {
  white-space: pre-wrap;
}

.rule-list {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding-left: var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

@media (max-width: 1023px) {
  .overview-grid {
    grid-template-columns: 1fr;
  }

  .overview-section + .overview-section {
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
    border-left: 0;
  }
}
</style>
