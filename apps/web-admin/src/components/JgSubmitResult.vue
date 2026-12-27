<script lang="ts">
export const NON_WORKING_HOURS_SMS_TIMING_HINT =
  "当前为非工作时段，审批人最早将于下一个工作日 09:30 收到短信通知；如为急件，可点击下方查看详情发送短信催办。";

export const EARLY_WORKDAY_SMS_TIMING_HINT =
  "当前为工作时段前，审批人最早将于今日 09:30 收到定时汇总短信通知（工作日 09:30 / 14:30 两次汇总）；如为急件，可点击下方查看详情发送短信催办。";

/**
 * 按北京时间（Asia/Shanghai, 固定 UTC+8）判断短信到达时段：
 * - 工作日 00:00–08:29：提示审批人最早将于今日 09:30 收到定时汇总短信；
 * - 工作日 08:30–18:00：展示工作时段汇总提醒说明与下一次汇总节点；
 * - 周末或工作日 18:00 及以后：明示审批人最早将于下一个工作日 09:30 收到短信通知，并提示急件可去详情页手动短信催办。
 */
export function resolveApprovalSmsTimingHint(now: Date = new Date()): string {
  const validDate = Number.isNaN(now.getTime()) ? new Date() : now;
  const beijing = new Date(validDate.getTime() + 8 * 60 * 60 * 1000);
  const dayOfWeek = beijing.getUTCDay();
  const minutesOfDay = beijing.getUTCHours() * 60 + beijing.getUTCMinutes();
  const isWorkday = dayOfWeek >= 1 && dayOfWeek <= 5;

  if (!isWorkday || minutesOfDay >= 18 * 60) {
    return NON_WORKING_HOURS_SMS_TIMING_HINT;
  }
  if (minutesOfDay < 8 * 60 + 30) {
    return EARLY_WORKDAY_SMS_TIMING_HINT;
  }
  if (minutesOfDay < 9 * 60 + 30) {
    return "当前为工作时段，系统将于今日 09:30 定时汇总短信通知审批人（工作日 09:30 / 14:30 两次汇总）；如为急件，可点击下方查看详情发送短信催办。";
  }
  if (minutesOfDay < 14 * 60 + 30) {
    return "当前为工作时段，系统将于今日 14:30 定时汇总短信通知审批人（工作日 09:30 / 14:30 两次汇总）；如为急件，可点击下方查看详情发送短信催办。";
  }
  return "当前为工作时段（已过今日 14:30 汇总），系统将于下一个工作日 09:30 定时汇总短信通知审批人；如为急件，可点击下方查看详情发送短信催办。";
}
</script>

<script setup lang="ts">
import { computed, getCurrentInstance, inject } from "vue";
import { routerKey, type RouteLocationRaw } from "vue-router";
import JgAmount from "./JgAmount.vue";
import JgCopyText from "./JgCopyText.vue";
import JgNavIcon from "./JgNavIcon.vue";

const LEADING_CURRENCY_AMOUNT_RE = /^(?:([+-])\s*[¥￥]|[¥￥]\s*([+-])?)\s*(\d[\d,]*(?:\.\d+)?)$/u;

const props = withDefaults(defineProps<{
  title?: string;
  subtitle?: string;
  businessCode?: string;
  businessCodeLabel?: string;
  amountText?: string;
  amountCents?: string | number | bigint | null;
  amountLabel?: string;
  businessTypeLabel?: string;
  scopeLabel?: string;
  payerLabel?: string;
  payerName?: string;
  payeeLabel?: string;
  payeeName?: string;
  approvalRoute?: readonly string[];
  smsTimingHint?: string;
  primaryActionLabel?: string;
  primaryActionTo?: RouteLocationRaw | null;
  createAnotherLabel?: string;
  showCreateAnother?: boolean;
  secondaryActionLabel?: string;
  secondaryActionTo?: RouteLocationRaw | null;
}>(), {
  title: "费用申请已提交审批",
  subtitle: "",
  businessCode: "",
  businessCodeLabel: "单据编号",
  amountText: undefined,
  amountCents: undefined,
  amountLabel: "提交金额",
  businessTypeLabel: "",
  scopeLabel: "",
  payerLabel: "付款方 / 承担主体",
  payerName: "",
  payeeLabel: "收款方 / 报销人",
  payeeName: "",
  approvalRoute: () => [],
  smsTimingHint: undefined,
  primaryActionLabel: "查看单据详情",
  primaryActionTo: null,
  createAnotherLabel: "再填一单",
  showCreateAnother: true,
  secondaryActionLabel: "返回列表",
  secondaryActionTo: null
});

const emit = defineEmits<{
  "primary-action": [];
  "create-another": [];
  "secondary-action": [];
}>();

const instance = getCurrentInstance();
const router = inject(routerKey, null);

const hasCentsAmount = computed(
  () => props.amountCents !== undefined && props.amountCents !== null && String(props.amountCents).trim() !== ""
);

const normalizedAmountValue = computed(() => {
  if (typeof props.amountText !== "string") return undefined;
  const trimmed = props.amountText.trim().replace(/\u2212/gu, "-");
  if (!trimmed) return "";
  const currencyMatch = LEADING_CURRENCY_AMOUNT_RE.exec(trimmed);
  if (currencyMatch) {
    const sign = (currencyMatch[1] ?? currencyMatch[2] ?? "") === "-" ? "-" : "";
    return `${sign}${currencyMatch[3]}`;
  }
  return trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
});

const showAmount = computed(
  () => props.amountCents !== undefined || (typeof props.amountText === "string" && props.amountText.trim().length > 0)
);

const resolvedPayerLabel = computed(() => props.payerLabel.trim() || "付款方 / 承担主体");
const resolvedPayerName = computed(() => props.payerName.trim());
const resolvedPayeeLabel = computed(() => props.payeeLabel.trim() || "收款方 / 报销人");
const resolvedPayeeName = computed(() => props.payeeName.trim());

const normalizedRoute = computed(() =>
  props.approvalRoute.map((item) => item.trim()).filter(Boolean)
);

const resolvedSmsTimingHint = computed(() => {
  if (typeof props.smsTimingHint === "string" && props.smsTimingHint.trim()) {
    return props.smsTimingHint.trim();
  }
  return resolveApprovalSmsTimingHint();
});

const showPrimaryButton = computed(
  () => Boolean(props.primaryActionTo || instance?.vnode.props?.onPrimaryAction)
);

const showSecondaryButton = computed(
  () => Boolean(props.secondaryActionTo || instance?.vnode.props?.onSecondaryAction)
);

function handlePrimaryAction() {
  const hasListener = Boolean(instance?.vnode.props?.onPrimaryAction);
  if (hasListener) {
    emit("primary-action");
    return;
  }
  if (props.primaryActionTo && router) {
    void router.push(props.primaryActionTo);
    return;
  }
  emit("primary-action");
}

function handleSecondaryAction() {
  const hasListener = Boolean(instance?.vnode.props?.onSecondaryAction);
  if (hasListener) {
    emit("secondary-action");
    return;
  }
  if (props.secondaryActionTo && router) {
    void router.push(props.secondaryActionTo);
    return;
  }
  emit("secondary-action");
}
</script>

<template>
  <section
    class="jg-submit-result jg-surface-panel"
    aria-label="提交结果"
  >
    <header class="jg-submit-result__hero">
      <span
        class="jg-submit-result__badge"
        aria-hidden="true"
      >
        <JgNavIcon
          name="check"
          :size="24"
        />
      </span>
      <div class="jg-submit-result__heading">
        <h2 class="jg-submit-result__title">
          {{ title }}
        </h2>
        <p
          v-if="subtitle"
          class="jg-submit-result__subtitle jg-readable-prose"
        >
          {{ subtitle }}
        </p>
      </div>
    </header>

    <dl class="jg-submit-result__facts">
      <div
        v-if="businessCode"
        class="jg-submit-result__fact"
      >
        <dt>{{ businessCodeLabel }}</dt>
        <dd>
          <JgCopyText
            :text="businessCode"
            :label="businessCodeLabel"
            mono
            show-toast
          />
        </dd>
      </div>
      <div
        v-if="showAmount"
        class="jg-submit-result__fact"
      >
        <dt>{{ amountLabel }}</dt>
        <dd>
          <JgAmount
            v-if="hasCentsAmount"
            :cents="amountCents"
            size="summary"
            align="left"
          />
          <JgAmount
            v-else
            :value="normalizedAmountValue"
            size="summary"
            align="left"
          />
        </dd>
      </div>
      <div
        v-if="businessTypeLabel"
        class="jg-submit-result__fact"
      >
        <dt>业务类型</dt>
        <dd>{{ businessTypeLabel }}</dd>
      </div>
      <div
        v-if="scopeLabel"
        class="jg-submit-result__fact"
      >
        <dt>所属项目 / 范围</dt>
        <dd>{{ scopeLabel }}</dd>
      </div>
      <div
        v-if="resolvedPayerName"
        class="jg-submit-result__fact"
        data-testid="submit-result-payer"
      >
        <dt>{{ resolvedPayerLabel }}</dt>
        <dd>{{ resolvedPayerName }}</dd>
      </div>
      <div
        v-if="resolvedPayeeName"
        class="jg-submit-result__fact"
        data-testid="submit-result-payee"
      >
        <dt>{{ resolvedPayeeLabel }}</dt>
        <dd>{{ resolvedPayeeName }}</dd>
      </div>
    </dl>

    <section
      class="jg-submit-result__transparency"
      aria-label="审批路线与短信通知说明"
    >
      <div
        v-if="normalizedRoute.length > 0"
        class="jg-submit-result__route-block"
      >
        <h3 class="jg-submit-result__section-label">
          依次串联审批路线
        </h3>
        <ol class="jg-submit-result__route">
          <li
            v-for="(nodeLabel, index) in normalizedRoute"
            :key="`${index}-${nodeLabel}`"
            class="jg-submit-result__route-item"
          >
            <span
              class="jg-submit-result__step-pill"
              :class="{ 'jg-submit-result__step-pill--current': index === 0 }"
            >
              <span class="jg-submit-result__step-index">{{ index + 1 }}</span>
              <span class="jg-submit-result__step-name">{{ nodeLabel }}</span>
            </span>
            <span
              v-if="index < normalizedRoute.length - 1"
              class="jg-submit-result__step-sep"
              aria-hidden="true"
            >
              <JgNavIcon
                name="chevron-right"
                :size="14"
              />
            </span>
          </li>
        </ol>
      </div>

      <div
        class="jg-submit-result__sms-notice"
        role="note"
      >
        <strong class="jg-submit-result__sms-title">短信提醒到达时间说明</strong>
        <p class="jg-submit-result__sms-text">
          {{ resolvedSmsTimingHint }}
        </p>
      </div>
    </section>

    <div class="jg-submit-result__actions">
      <t-button
        v-if="showPrimaryButton"
        theme="primary"
        @click="handlePrimaryAction"
      >
        {{ primaryActionLabel }}
      </t-button>
      <t-button
        v-if="showCreateAnother"
        theme="default"
        variant="outline"
        @click="emit('create-another')"
      >
        {{ createAnotherLabel }}
      </t-button>
      <t-button
        v-if="showSecondaryButton"
        theme="default"
        variant="outline"
        @click="handleSecondaryAction"
      >
        {{ secondaryActionLabel }}
      </t-button>
    </div>
  </section>
</template>

<style scoped>
.jg-submit-result {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xl);
  min-width: 0;
  padding: var(--jg-space-xl);
}

.jg-submit-result__hero {
  display: flex;
  align-items: flex-start;
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-submit-result__badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--jg-color-bg-success-soft);
  color: var(--jg-status-success-ink);
}

.jg-submit-result__heading {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-submit-result__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
}

.jg-submit-result__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-submit-result__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: var(--jg-space-md) var(--jg-space-xl);
  margin: 0;
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.jg-submit-result__fact {
  display: grid;
  gap: var(--jg-space-xs);
  align-content: start;
  min-width: 0;
}

.jg-submit-result__fact dt {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-submit-result__fact dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-submit-result__transparency {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-submit-result__route-block {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-submit-result__section-label {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}

.jg-submit-result__route {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  margin: 0;
  padding: 0;
  list-style: none;
}

.jg-submit-result__route-item {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-submit-result__step-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-sm-plus);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-tag);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.jg-submit-result__step-pill--current {
  border-color: var(--jg-color-focus-outline);
  background: var(--jg-color-bg-brand-soft);
}

.jg-submit-result__step-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-mini);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.jg-submit-result__step-pill--current .jg-submit-result__step-index {
  background: var(--jg-color-brand);
  color: var(--jg-color-text-inverse);
}

.jg-submit-result__step-name {
  white-space: nowrap;
}

.jg-submit-result__step-sep {
  display: inline-flex;
  align-items: center;
  color: var(--jg-color-text-tertiary);
}

.jg-submit-result__sms-notice {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-border-strong);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.jg-submit-result__sms-title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-compact);
}

.jg-submit-result__sms-text {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-body);
}

.jg-submit-result__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}

@media (max-width: 767px) {
  .jg-submit-result {
    padding: var(--jg-space-lg);
    gap: var(--jg-space-lg);
  }

  .jg-submit-result__facts {
    padding: var(--jg-space-md);
  }

  .jg-submit-result__actions :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
