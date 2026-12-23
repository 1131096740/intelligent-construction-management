<template>
  <section
    class="tab-content"
    aria-label="付款概览"
  >
    <section
      v-if="submissionRounds.length"
      class="content-panel"
      aria-label="付款申请提交记录"
    >
      <header class="section-heading">
        <div>
          <h2>提交冻结核心摘要</h2>
          <p>按付款申请每次提交时冻结的关键业务字段展示（共 {{ submissionRounds.length }} 次提交，默认展开最新一次）。</p>
        </div>
      </header>
      <div class="entry-rounds">
        <div
          v-for="entry in submissionRounds"
          :key="entry.key"
          class="entry-round"
        >
          <template v-if="entry.isLatest">
            <h3 class="entry-round__title">
              {{ entry.title }}
            </h3>
            <dl class="entry-summary-grid">
              <div
                v-for="item in entry.items"
                :key="item.key"
                :class="item.wide ? 'entry-summary-grid__wide' : undefined"
              >
                <dt>{{ item.label }}</dt>
                <dd>
                  <JgCopyText
                    v-if="item.copyable"
                    :text="item.value"
                    :label="item.label"
                    :mono="item.mono"
                  />
                  <span v-else>{{ item.value }}</span>
                </dd>
              </div>
            </dl>
          </template>
          <details
            v-else
            class="entry-round__collapse"
          >
            <summary>{{ entry.title }}</summary>
            <dl class="entry-summary-grid">
              <div
                v-for="item in entry.items"
                :key="item.key"
                :class="item.wide ? 'entry-summary-grid__wide' : undefined"
              >
                <dt>{{ item.label }}</dt>
                <dd>
                  <JgCopyText
                    v-if="item.copyable"
                    :text="item.value"
                    :label="item.label"
                    :mono="item.mono"
                  />
                  <span v-else>{{ item.value }}</span>
                </dd>
              </div>
            </dl>
          </details>
        </div>
      </div>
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
            v-for="item in normalizedBaseInfo"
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
              <template v-else-if="item.hasInvoiceConflict">
                <t-tag
                  size="small"
                  variant="light"
                  theme="warning"
                >
                  {{ item.value }}
                </t-tag>
              </template>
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

    <div
      class="execution-boundary"
      :class="{ 'execution-boundary--gentle': gentleExecutionNotice }"
    >
      <span aria-hidden="true" />
      <strong>实付办理说明</strong>
      <p>{{ executionBlockMessage }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { BusinessEntryFrozenSnapshot } from "@jiangkong/shared-domain";
import JgCopyText from "../../../components/JgCopyText.vue";
import { resolveInvoiceRequirementLabel } from "../../../components/JgInvoiceSlotCard.vue";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { formatYuanDisplay } from "../../../lib/money";
import type { PaymentDetailMetaItem } from "../payment-detail.config";

const props = defineProps<{
  businessEntryHistory: BusinessEntryFrozenSnapshot[];
  overviewMeta: PaymentDetailMetaItem[];
  baseInfo: Array<{ label: string; value: string }>;
  traceRules: string[];
  executionBlockMessage: string;
  gentleExecutionNotice?: boolean;
}>();

const PLACEHOLDER_LABEL_PATTERN =
  /^已选(?:已签结算|结算|合同|合同版本|付款条款|付款阶段)$/u;
const UUID_VALUE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isCopyablePaymentLabel(label: string) {
  return /(?:银行账号|账号|开户行|统一社会信用代码|税号|编号|单号)/.test(label);
}

function isMonoPaymentLabel(label: string) {
  return /(?:银行账号|账号|统一社会信用代码|税号|编号|单号)/.test(label);
}

const agreementText = computed(() =>
  props.baseInfo
    .filter((item) => item.label.includes("付款约定"))
    .map((item) => item.value)
    .join("；")
);

const normalizedBaseInfo = computed(() =>
  props.baseInfo.map((item) => {
    if (item.label !== "发票要求") {
      return { ...item, hasInvoiceConflict: false };
    }
    const resolved = resolveInvoiceRequirementLabel(item.value, agreementText.value);
    return {
      ...item,
      value: resolved.label,
      hasInvoiceConflict: resolved.hasConflict
    };
  })
);

function buildSnapshotSummaryItems(snapshot: BusinessEntryFrozenSnapshot) {
  const fields = [...(snapshot.definition?.fields ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const items: Array<{
    key: string;
    label: string;
    value: string;
    wide: boolean;
    copyable: boolean;
    mono: boolean;
  }> = [];

  for (const field of fields) {
    const rawValue = snapshot.values?.[field.key];
    if (rawValue === null || rawValue === undefined || rawValue === "") continue;
    let displayText = "";
    if (field.type === "single_select") {
      const matchedOption = field.options?.find((opt) => opt.value === String(rawValue));
      const optionLabel = matchedOption?.label?.trim() ?? "";
      if (PLACEHOLDER_LABEL_PATTERN.test(optionLabel)) continue;
      if (!optionLabel && UUID_VALUE_PATTERN.test(String(rawValue).trim())) continue;
      displayText = optionLabel || String(rawValue).trim();
    } else if (field.type === "money") {
      displayText = formatYuanDisplay(String(rawValue));
    } else {
      const text = String(rawValue).trim();
      if (!text || PLACEHOLDER_LABEL_PATTERN.test(text) || UUID_VALUE_PATTERN.test(text)) continue;
      displayText = text;
    }
    items.push({
      key: field.key,
      label: field.label,
      value: displayText,
      wide: field.type === "long_text",
      copyable: field.key === "code",
      mono: field.key === "code"
    });
  }
  return items;
}

const submissionRounds = computed(() => {
  const nonEmptyEntries = props.businessEntryHistory
    .map((entry, originalIndex) => ({
      entry,
      originalIndex,
      items: buildSnapshotSummaryItems(entry)
    }))
    .filter((item) => item.items.length > 0);
  const lastIndex = nonEmptyEntries.length - 1;
  return nonEmptyEntries
    .map(({ entry, originalIndex, items }, visibleIndex) => {
      const isLatest = visibleIndex === lastIndex;
      const frozenLabel = entry.frozenAt ? formatBeijingDateTime(entry.frozenAt) : "";
      const title = `${isLatest ? "最新提交" : "历史提交"} · 第 ${originalIndex + 1} 次${frozenLabel ? `（${frozenLabel}）` : ""}`;
      return {
        key: `${entry.sceneKey}:${entry.revision}:${entry.frozenAt}:${originalIndex}`,
        title,
        isLatest,
        items
      };
    })
    .reverse();
});
</script>

<style scoped>
.content-panel,
.content-panel--plain {
  overflow: hidden;
}

.entry-rounds {
  display: grid;
  gap: var(--jg-space-md);
}

.entry-round {
  display: grid;
  gap: var(--jg-space-xs);
}

.entry-round__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.entry-round__collapse {
  display: grid;
  gap: var(--jg-space-xs);
}

.entry-round__collapse > summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  padding: var(--jg-space-xs) 0;
}

.entry-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-lg);
  margin: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.entry-summary-grid__wide {
  grid-column: 1 / -1;
}

.entry-summary-grid dt {
  margin: 0;
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-meta);
}

.entry-summary-grid dd {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  font-variant-numeric: tabular-nums;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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

.execution-boundary--gentle {
  background: var(--jg-color-bg-muted);
}

.execution-boundary--gentle > span {
  background: var(--jg-color-text-muted);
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

@container jg-page (min-width: 768px) and (max-width: 960px) {
  .meta-grid > :last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}

@media (max-width: 767px) {
  .meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-section {
    padding: var(--jg-space-md);
  }

  .execution-boundary {
    grid-template-columns: var(--jg-layout-dot-sm) minmax(0, 1fr);
    align-items: start;
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  .execution-boundary p {
    grid-column: 1 / -1;
  }

  .info-list {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }

  .info-list dd {
    margin-bottom: var(--jg-space-sm);
  }
}
</style>
