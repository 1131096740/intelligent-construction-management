<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  fetchApprovalRiskSummary,
  type ApprovalRiskSummary,
  type MetricTone,
  type RiskLevel
} from "../api/approval-insights.api";
import { formatUnknownApiError } from "../api/error-message";
import { formatCentsDisplay } from "../lib/money";
import { formatMoneyInputRmbHint } from "../lib/rmb-uppercase";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgCopyText from "./JgCopyText.vue";

const props = withDefaults(
  defineProps<{
    businessType: string;
    businessId: string;
    refreshKey?: string | number;
    preloaded?: ApprovalRiskSummary | null;
  }>(),
  {
    refreshKey: "",
    preloaded: null
  }
);

function isRenderableRiskSummary(value: unknown): value is ApprovalRiskSummary {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ApprovalRiskSummary>;
  return (
    typeof candidate.businessType === "string" &&
    candidate.businessType.length > 0 &&
    typeof candidate.businessId === "string" &&
    candidate.businessId.length > 0
  );
}

const summary = ref<ApprovalRiskSummary | null>(
  isRenderableRiskSummary(props.preloaded) ? props.preloaded : null
);
const loading = ref(false);
const loadFailed = ref(false);
const errorMessage = ref("");
let abortController: AbortController | null = null;

async function loadSummary() {
  if (props.preloaded !== null && props.preloaded !== undefined) {
    abortController?.abort();
    abortController = null;
    summary.value = isRenderableRiskSummary(props.preloaded) ? props.preloaded : null;
    loading.value = false;
    loadFailed.value = false;
    errorMessage.value = "";
    return;
  }
  if (!props.businessType || !props.businessId) {
    abortController?.abort();
    abortController = null;
    summary.value = null;
    loading.value = false;
    loadFailed.value = false;
    errorMessage.value = "";
    return;
  }
  abortController?.abort();
  const controller = new AbortController();
  abortController = controller;
  loading.value = true;
  loadFailed.value = false;
  errorMessage.value = "";
  try {
    const fetched = await fetchApprovalRiskSummary(
      props.businessType,
      props.businessId,
      controller.signal
    );
    if (abortController !== controller) return;
    summary.value = isRenderableRiskSummary(fetched) ? fetched : null;
  } catch (error) {
    if (abortController !== controller || (error instanceof DOMException && error.name === "AbortError")) return;
    summary.value = null;
    loadFailed.value = true;
    errorMessage.value = formatUnknownApiError(error, "审批风控摘要加载失败，请重试");
  } finally {
    if (abortController === controller) {
      loading.value = false;
    }
  }
}

onMounted(() => {
  void loadSummary();
});

watch(
  () => [props.businessType, props.businessId, props.refreshKey, props.preloaded],
  () => {
    void loadSummary();
  }
);

onBeforeUnmount(() => {
  abortController?.abort();
});

const riskBadge = computed<{ theme: "success" | "warning" | "danger"; label: string }>(() => {
  const level: RiskLevel = summary.value?.overallRiskLevel ?? "clear";
  if (level === "danger") return { theme: "danger", label: "高风险预警" };
  if (level === "warning") return { theme: "warning", label: "存在关注项" };
  return { theme: "success", label: "风控核查正常" };
});

const heroAmountDisplay = computed(() => {
  const cents = summary.value?.amountCents;
  if (!cents) return "待明确";
  return formatCentsDisplay(cents);
});

const heroRmbUppercase = computed(() => {
  const cents = summary.value?.amountCents;
  if (!cents) return "";
  return formatMoneyInputRmbHint(cents, { unit: "cents", minAbsYuan: 0 });
});

const progressPercentCapped = computed(() => {
  const pct = summary.value?.progress?.percent ?? 0;
  return Math.max(0, Math.min(100, pct));
});

const progressTrackClass = computed(() => {
  const tone = summary.value?.progress?.tone ?? "default";
  return `risk-progress__fill--${tone}`;
});

const hasDuplicateMatches = computed(() =>
  Boolean(summary.value?.duplicateRadar?.hasDuplicates)
);

type RiskSummaryMetricView = ApprovalRiskSummary["metrics"][number] & {
  sublabel?: string | null;
};

const metrics = computed<RiskSummaryMetricView[]>(() =>
  Array.isArray(summary.value?.metrics) ? (summary.value.metrics as RiskSummaryMetricView[]) : []
);
const riskFlags = computed(() =>
  Array.isArray(summary.value?.riskFlags) ? summary.value.riskFlags : []
);
const completeness = computed(() => summary.value?.completeness ?? null);

const duplicateFileMatches = computed(() => summary.value?.duplicateRadar?.fileHashMatches ?? []);
const duplicateNearMatches = computed(() => summary.value?.duplicateRadar?.nearDuplicateMatches ?? []);

function formatMetricValue(metric: { valueCents?: string | null; valueText?: string | null }): string {
  if (metric.valueText) return metric.valueText;
  if (metric.valueCents !== null && metric.valueCents !== undefined) {
    return formatCentsDisplay(metric.valueCents);
  }
  return "—";
}

function metricValueClass(tone?: MetricTone): string {
  if (!tone || tone === "default") return "";
  return `risk-metric__value--${tone}`;
}

function completenessTheme(status: string): "success" | "warning" | "default" {
  if (status === "complete") return "success";
  if (status === "pending" || status === "partial" || status === "missing") return "warning";
  return "default";
}
</script>

<template>
  <section
    v-if="summary || loading || loadFailed"
    class="jg-risk-card jg-surface-panel"
    aria-label="审批风控决策摘要"
  >
    <header class="jg-risk-card__header">
      <div class="jg-risk-card__title-row">
        <h2 class="jg-risk-card__title">
          审批风控摘要
        </h2>
        <t-tag
          v-if="summary"
          size="small"
          :theme="riskBadge.theme"
          variant="light"
        >
          {{ riskBadge.label }}
        </t-tag>
        <t-tag
          v-else-if="loadFailed"
          size="small"
          theme="warning"
          variant="light"
        >
          风控核查未完成
        </t-tag>
        <span
          v-if="summary?.projectName"
          class="jg-risk-card__project"
        >{{ summary.projectName }}</span>
      </div>
      <div
        v-if="summary"
        class="jg-risk-card__hero"
      >
        <span class="jg-risk-card__hero-label">{{ summary.amountLabel }}</span>
        <strong class="jg-risk-card__hero-amount jg-money">{{ heroAmountDisplay }}</strong>
        <span
          v-if="heroRmbUppercase"
          class="jg-risk-card__hero-rmb"
        >{{ heroRmbUppercase }}</span>
      </div>
    </header>

    <div
      v-if="loading && !summary"
      class="jg-risk-card__loading"
      role="status"
    >
      正在核验风控指标与相似单据…
    </div>

    <div
      v-else-if="loadFailed && !summary"
      class="jg-risk-card__error"
      role="alert"
    >
      <t-alert
        theme="warning"
        :message="errorMessage || '审批风控摘要加载失败，暂不能确认防重与超额风险，请重试。'"
      />
      <t-button
        size="small"
        variant="outline"
        @click="loadSummary"
      >
        重试
      </t-button>
    </div>

    <div
      v-else-if="summary"
      class="jg-risk-card__body"
    >
      <dl
        v-if="metrics.length"
        class="jg-risk-card__metrics"
      >
        <div
          v-for="metric in metrics"
          :key="metric.key"
          class="risk-metric"
        >
          <dt class="risk-metric__label">
            {{ metric.label }}
          </dt>
          <dd
            class="risk-metric__value jg-money"
            :class="metricValueClass(metric.tone)"
          >
            {{ formatMetricValue(metric) }}
          </dd>
          <dd
            v-if="metric.sublabel"
            class="risk-metric__sublabel"
          >
            {{ metric.sublabel }}
          </dd>
        </div>
      </dl>

      <div
        v-if="summary.progress"
        class="risk-progress"
      >
        <div class="risk-progress__meta">
          <span>{{ summary.progress.label }}</span>
          <strong class="jg-money">
            {{ formatCentsDisplay(summary.progress.currentCents) }} / {{ formatCentsDisplay(summary.progress.totalCents) }}（{{ summary.progress.percent }}%）
          </strong>
        </div>
        <div
          class="risk-progress__track"
          role="progressbar"
          :aria-valuenow="summary.progress.percent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div
            class="risk-progress__fill"
            :class="progressTrackClass"
            :style="{ width: `${progressPercentCapped}%` }"
          />
        </div>
      </div>

      <div
        v-if="completeness || summary.counterparty"
        class="jg-risk-card__facts"
      >
        <div
          v-if="completeness"
          class="risk-fact-group"
        >
          <span class="risk-fact-group__label">资料与票据</span>
          <t-tag
            size="small"
            :theme="completenessTheme(completeness.archiveStatus)"
            variant="light"
          >
            {{ completeness.archiveLabel }}
          </t-tag>
          <t-tag
            size="small"
            :theme="completenessTheme(completeness.invoiceStatus)"
            variant="light"
          >
            {{ completeness.invoiceLabel }}
          </t-tag>
        </div>

        <div
          v-if="summary.counterparty"
          class="risk-fact-group risk-fact-group--bank"
        >
          <span class="risk-fact-group__label">收款方与银行账户</span>
          <span class="risk-bank-text">{{ summary.counterparty.name || "—" }}</span>
          <span
            v-if="summary.counterparty.accountName"
            class="risk-bank-sub"
          >户名：{{ summary.counterparty.accountName }}</span>
          <span
            v-if="summary.counterparty.bankName"
            class="risk-bank-sub"
          >{{ summary.counterparty.bankName }}</span>
          <JgCopyText
            v-if="summary.counterparty.bankAccount"
            :text="summary.counterparty.bankAccount"
            label="银行账号"
          />
          <t-tag
            v-if="summary.counterparty.bankNameMismatch"
            size="small"
            theme="warning"
            variant="light"
          >
            户名与签约方不一致
          </t-tag>
        </div>
      </div>

      <ul
        v-if="riskFlags.length"
        class="jg-risk-card__flags"
        aria-label="风控核查提醒"
      >
        <li
          v-for="flag in riskFlags"
          :key="flag.code"
          class="risk-flag"
          :class="`risk-flag--${flag.level}`"
        >
          <t-tag
            size="small"
            :theme="flag.level === 'danger' ? 'danger' : flag.level === 'warning' ? 'warning' : 'primary'"
            variant="light"
          >
            {{ flag.level === "danger" ? "高风险" : flag.level === "warning" ? "需核对" : "提示" }}
          </t-tag>
          <div class="risk-flag__content">
            <strong>{{ flag.title }}</strong>
            <span>{{ flag.detail }}</span>
          </div>
        </li>
      </ul>

      <t-alert
        v-if="hasDuplicateMatches"
        theme="warning"
        title="发现相似或可能重复的单据/附件（仅供人工核对，不阻断正常周期付款）"
        class="jg-risk-card__duplicate-alert"
      >
        <template #message>
          <div class="duplicate-matches">
            <div
              v-for="item in duplicateFileMatches"
              :key="`sha-${item.businessType}-${item.businessId}-${item.sha256Prefix}`"
              class="duplicate-match-row"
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
              <span class="duplicate-match-row__desc">
                {{ item.statusLabel }} · {{ item.reason }}
              </span>
            </div>
            <div
              v-for="item in duplicateNearMatches"
              :key="`near-${item.businessType}-${item.businessId}`"
              class="duplicate-match-row"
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
              <span class="duplicate-match-row__desc">
                相隔 {{ item.daysApart }} 天 · {{ item.statusLabel }} · {{ item.reason }}
              </span>
            </div>
          </div>
        </template>
      </t-alert>
    </div>
  </section>
</template>

<style scoped>
.jg-risk-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
}

.jg-risk-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-risk-card__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-risk-card__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-risk-card__project {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.jg-risk-card__hero {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-sm);
}

.jg-risk-card__hero-label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.jg-risk-card__hero-amount {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-none);
  letter-spacing: var(--jg-letter-spacing-display);
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: keep-all;
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-risk-card__hero-rmb {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-risk-card__loading {
  padding: var(--jg-space-md) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.jg-risk-card__error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-risk-card__error :deep(.t-alert) {
  flex: 1 1 280px;
  min-width: 0;
}

.jg-risk-card__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.jg-risk-card__metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
}

.risk-metric {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.risk-metric__label {
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.risk-metric__value {
  min-width: 0;
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-semibold);
  white-space: nowrap;
  overflow-wrap: normal;
  word-break: keep-all;
  font-variant-numeric: tabular-nums lining-nums;
}

.risk-metric__sublabel {
  min-width: 0;
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.risk-metric__value--danger {
  color: var(--jg-color-danger);
}

.risk-metric__value--warning {
  color: var(--jg-status-warning-ink);
}

.risk-metric__value--success {
  color: var(--jg-status-success-ink);
}

.risk-progress {
  display: grid;
  gap: var(--jg-space-xs);
}

.risk-progress__meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}

.risk-progress__track {
  height: 8px;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  overflow: hidden;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}

.risk-progress__fill {
  height: 100%;
  background: var(--jg-color-brand);
}

.risk-progress__fill--warning {
  background: var(--jg-color-warning);
}

.risk-progress__fill--danger {
  background: var(--jg-color-danger);
}

.risk-progress__fill--success {
  background: var(--jg-color-success);
}

.jg-risk-card__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-xl);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

.risk-fact-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.risk-fact-group__label {
  color: var(--jg-color-text-tertiary);
}

.risk-bank-text {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.risk-bank-sub {
  color: var(--jg-color-text-secondary);
}

.jg-risk-card__flags {
  display: grid;
  gap: var(--jg-space-xs);
  list-style: none;
  margin: 0;
  padding: 0;
}

.risk-flag {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.risk-flag--danger {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.risk-flag--warning {
  border-color: var(--jg-color-warning);
  background: var(--jg-color-bg-warning-soft);
}

.risk-flag__content {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1 1 200px;
}

.risk-flag__content strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.risk-flag__content span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.duplicate-matches {
  display: grid;
  gap: var(--jg-space-xs);
}

.duplicate-match-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
}

.duplicate-match-row__desc {
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .jg-risk-card__header,
  .jg-risk-card__body {
    padding: var(--jg-space-md);
  }

  .jg-risk-card__hero-amount {
    min-width: 0;
    max-width: 100%;
    font-size: clamp(18px, 5.2vw, 22px);
    line-height: var(--jg-line-height-none);
    white-space: nowrap;
    overflow-wrap: normal;
    word-break: keep-all;
  }

  .jg-risk-card__metrics {
    gap: var(--jg-space-sm);
  }

  .risk-metric {
    padding: var(--jg-space-sm);
  }

  .risk-metric__value {
    font-size: var(--jg-font-size-body);
    white-space: nowrap;
    overflow-wrap: normal;
    word-break: keep-all;
  }

  .jg-risk-card__metrics > .risk-metric:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}
</style>
