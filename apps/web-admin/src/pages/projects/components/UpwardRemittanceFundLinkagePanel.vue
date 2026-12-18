<script setup lang="ts">
import { computed } from "vue";
import type { UpwardRemittanceCompanyContext } from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";

const props = withDefaults(defineProps<{
  companyEntityId: string;
  loading: boolean;
  loadError: string;
  context: UpwardRemittanceCompanyContext | null;
  openingTreatment: FundReceiptOpeningTreatment;
  openingTreatmentOptions: Array<{
    value: FundReceiptOpeningTreatment;
    label: string;
    disabled: boolean;
    disabledReason: string | null;
  }>;
  postOpeningDisabledReason: string | null;
  includedInOpeningDisabledReason: string | null;
  sameDayReminder: string | null;
  datePolicyError: string | null;
  evidenceReference: string;
  confirmationPassword?: string;
  showPassword?: boolean;
  disabled?: boolean;
  receiptMode?: "affiliate_remittance" | "owner_direct";
  incomingAmountYuan?: string;
}>(), {
  confirmationPassword: "",
  showPassword: true,
  disabled: false,
  receiptMode: "affiliate_remittance",
  incomingAmountYuan: ""
});

const emit = defineEmits<{
  "update:openingTreatment": [value: FundReceiptOpeningTreatment];
  "update:evidenceReference": [value: string];
  "update:confirmationPassword": [value: string];
}>();

function formatBalanceText(balanceYuan: string | null): string {
  if (balanceYuan === null || balanceYuan === undefined) {
    return "余额未知（待核对）";
  }
  const trimmed = balanceYuan.trim();
  const match = /^(-?)(\d+)(\.\d+)?$/u.exec(trimmed);
  if (!match) return `¥${trimmed}`;
  const [, sign, intPart, fracPart = ""] = match;
  return `${sign}¥${intPart.replace(/\B(?=(\d{3})+(?!\d))/gu, ",")}${fracPart}`;
}

const fundAccountSetupLocation = computed(() => ({
  path: "/资金账户",
  query: {
    tab: "company",
    ...(props.context?.scopeKey ? { account: props.context.scopeKey } : {})
  }
}));

const showOpeningShortcut = computed(() => {
  if (!props.context) return false;
  return !props.context.hasOpening || !props.context.balanceKnown || props.context.pendingReview;
});

const isOwnerDirectMode = computed(() => props.receiptMode === "owner_direct");

function parseDecimalToMicroUnits(raw: string | null | undefined): bigint | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/gu, "").trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/u.exec(cleaned);
  if (!match) return null;
  const [, sign, whole, frac = ""] = match;
  const magnitude = BigInt(whole) * 10_000n + BigInt(frac.padEnd(4, "0").slice(0, 4));
  return sign === "-" && magnitude !== 0n ? -magnitude : magnitude;
}

function formatMicroUnitsToYuanText(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 10_000n;
  const frac4 = (abs % 10_000n).toString().padStart(4, "0");
  const frac = frac4.endsWith("00") ? frac4.slice(0, 2) : frac4;
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

const projectedBalanceText = computed<string | null>(() => {
  if (
    props.openingTreatment !== "post_opening_add" ||
    !props.context?.hasOpening ||
    !props.context.balanceKnown ||
    props.context.balanceYuan === null
  ) {
    return null;
  }
  const currentMicro = parseDecimalToMicroUnits(props.context.balanceYuan);
  const incomingMicro = parseDecimalToMicroUnits(props.incomingAmountYuan);
  if (currentMicro === null || incomingMicro === null || incomingMicro <= 0n) {
    return null;
  }
  return formatBalanceText(formatMicroUnitsToYuanText(currentMicro + incomingMicro));
});

const emptyCompanyMessage = computed(() =>
  isOwnerDirectMode.value
    ? "当前项目尚未绑定我方自营总包公司，请先在「项目设置」完成总包公司绑定后，系统将自动核对该公司账户最近核对基准日与三态余额口径。"
    : "请先选择我方合同（带出收款我方公司），系统将自动核对该公司账户最近核对基准日与三态余额口径。"
);

const missingOpeningFallbackMessage = computed(() =>
  isOwnerDirectMode.value
    ? "我方总包收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入业主直接付款。"
    : "收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入施工企业转我方。"
);

const blockingMessage = computed(() => {
  if (props.datePolicyError) return props.datePolicyError;
  if (props.context && props.context.hasOpening && props.context.allowedTreatments.length === 0) {
    return (
      props.context.blockedReason ||
      (isOwnerDirectMode.value
        ? "当前状态暂不可办理该笔业主直接付款到我方对公账户"
        : "当前状态暂不可办理该笔施工企业向我方转款")
    );
  }
  return "";
});
</script>

<template>
  <section
    class="upward-linkage-panel"
    aria-label="收款公司资金账户联动校验"
  >
    <t-alert
      v-if="!companyEntityId"
      theme="info"
      :message="emptyCompanyMessage"
    />

    <div
      v-else-if="loading"
      class="upward-linkage-panel__hint"
    >
      正在核对收款公司资金账户最近核对日期与余额状态…
    </div>

    <t-alert
      v-else-if="loadError"
      theme="error"
      title="收款公司资金账户状态读取失败"
      :message="loadError"
    />

    <template v-else-if="context && !context.hasOpening">
      <t-alert
        theme="warning"
        title="收款公司尚未在资金账户登记期初"
        :message="context.blockedReason || missingOpeningFallbackMessage"
      />
      <div class="upward-linkage-panel__shortcut">
        <JgBusinessRecordLink
          :new-tab="true"
          :to="fundAccountSetupLocation"
          appearance="button-outline"
          size="small"
          label="去「资金账户 → 各公司资金」登记期初"
        />
        <span class="upward-linkage-panel__hint">
          如暂不知当前精确余额，可在期初弹窗中留空余额、先定核对基准日。
        </span>
      </div>
    </template>

    <template v-else-if="context && context.hasOpening">
      <div class="upward-linkage-panel__anchor">
        <div class="upward-linkage-panel__anchor-items">
          <span>{{ isOwnerDirectMode ? "我方总包收款账户：" : "收款公司账户：" }}<strong>{{ context.companyName }}</strong></span>
          <span>最近余额核对日：<strong class="jg-mono-code">{{ context.asOfDate ?? "尚未登记" }}</strong></span>
          <span>
            当前系统登记余额：
            <strong class="jg-money">{{ formatBalanceText(context.balanceYuan) }}</strong>
          </span>
          <span v-if="projectedBalanceText">
            入账后预计可用余额：
            <strong class="jg-money">{{ projectedBalanceText }}</strong>
          </span>
          <t-tag
            v-if="context.pendingReview"
            theme="warning"
            variant="light"
            size="small"
          >
            存在待复核余额更正
          </t-tag>
        </div>
        <JgBusinessRecordLink
          v-if="showOpeningShortcut"
          :new-tab="true"
          :to="fundAccountSetupLocation"
          appearance="button-text"
          size="small"
          label="去「资金账户 → 各公司资金」核对余额"
        />
      </div>

      <div class="upward-linkage-panel__field">
        <span class="jg-field-label">
          余额联动口径（按收款公司核对基准日自动防错锁定）
          <span class="jg-required-mark" aria-hidden="true">*</span>
        </span>
        <t-radio-group
          :model-value="openingTreatment"
          :disabled="disabled"
          @update:model-value="emit('update:openingTreatment', $event as FundReceiptOpeningTreatment)"
        >
          <t-radio
            v-for="item in openingTreatmentOptions"
            :key="item.value"
            :value="item.value"
            :disabled="item.disabled"
          >
            {{ item.label }}
          </t-radio>
        </t-radio-group>
        <p
          v-if="postOpeningDisabledReason"
          class="upward-linkage-panel__hint"
        >
          {{ postOpeningDisabledReason }}
        </p>
        <p
          v-if="includedInOpeningDisabledReason"
          class="upward-linkage-panel__hint"
        >
          {{ includedInOpeningDisabledReason }}
        </p>
      </div>

      <t-alert
        v-if="sameDayReminder"
        theme="warning"
        :message="sameDayReminder"
      />
      <t-alert
        v-if="blockingMessage"
        theme="error"
        :message="blockingMessage"
      />
    </template>

    <div class="upward-linkage-panel__field">
      <span class="jg-field-label">
        实际到账核对文字依据
        <span class="jg-required-mark" aria-hidden="true">*</span>
      </span>
      <t-textarea
        :model-value="evidenceReference"
        :autosize="{ minRows: 2, maxRows: 3 }"
        maxlength="500"
        placeholder="请写明银行回单号、网银流水号或对账凭证摘要（必填；回单附件选填）"
        :disabled="disabled"
        @update:model-value="emit('update:evidenceReference', String($event ?? ''))"
      />
    </div>

    <slot name="after-evidence" />

    <div
      v-if="showPassword"
      class="upward-linkage-panel__field"
    >
      <span class="jg-field-label">
        本人当前登录密码（核实到账一步生效必填，绝不缓存本地）
        <span class="jg-required-mark" aria-hidden="true">*</span>
      </span>
      <t-input
        :model-value="confirmationPassword"
        type="password"
        autocomplete="current-password"
        aria-label="本人当前登录密码"
        placeholder="请输入本人登录密码以一步确认到账"
        :disabled="disabled"
        @update:model-value="emit('update:confirmationPassword', String($event ?? ''))"
      />
    </div>
  </section>
</template>

<style scoped>
.upward-linkage-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.upward-linkage-panel__anchor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.upward-linkage-panel__anchor-items {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.upward-linkage-panel__anchor-items strong {
  color: var(--jg-color-text-primary);
}

.upward-linkage-panel__shortcut {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.upward-linkage-panel__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.upward-linkage-panel__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}
</style>
