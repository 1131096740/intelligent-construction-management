<script setup lang="ts">
import { computed } from "vue";
import JgMoneyInput from "./JgMoneyInput.vue";
import { vInputMode } from "../lib/input-mode";

export interface FundSourcePoolRow {
  id: string;
  label: string;
  amountYuan: string;
  subLabel?: string;
}

const props = withDefaults(
  defineProps<{
    accountKind: "public_cash" | "company";
    accountName?: string;
    availableBalanceYuan: string | null;
    sources: readonly FundSourcePoolRow[];
    manualMode: boolean;
    allocations: Record<string, string>;
    unit?: "cents" | "yuan";
    isCrossCompanyProxy?: boolean;
    disabled?: boolean;
    showAutoFillButton?: boolean;
    emptyMessage?: string;
  }>(),
  {
    accountName: "",
    unit: "yuan",
    isCrossCompanyProxy: false,
    disabled: false,
    showAutoFillButton: false,
    emptyMessage: "当前账户暂无可用资金来源批次，请先核对资金账户余额。"
  }
);

const emit = defineEmits<{
  "update:manualMode": [value: boolean];
  "update:allocations": [value: Record<string, string>];
  "auto-fill": [];
}>();

const isPublicCash = computed(() => props.accountKind === "public_cash");

const formattedBalance = computed(() => {
  if (props.availableBalanceYuan === null || props.availableBalanceYuan === "") {
    return "待核对";
  }
  const num = Number(props.availableBalanceYuan);
  if (!Number.isFinite(num)) return `¥${props.availableBalanceYuan}`;
  return `¥${num.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
});

const headlineText = computed(() => {
  if (isPublicCash.value) {
    return `公共现金当前可用余额 ${formattedBalance.value}`;
  }
  const label = props.accountName || "公司对公户";
  return `${label} · 可用余额 ${formattedBalance.value}`;
});

const ruleDescription = computed(() => {
  if (isPublicCash.value) {
    return "系统已自动按统一资金池顺序扣减，日常付款无需手工勾选来源批次。";
  }
  if (props.isCrossCompanyProxy) {
    return "跨公司代付模式：系统仅自动扣减本项目专款或已核实的本公司自有资金，严禁挪用其他项目专款。";
  }
  return "系统默认自动按顺序扣减来源（优先本项目 → 统筹池 → 其余可用余额），无需逐笔勾选。";
});

const toggleLabel = computed(() => {
  if (props.manualMode) {
    return "收起并恢复自动扣减";
  }
  return isPublicCash.value ? "查看/微调来源明细" : "展开手工微调";
});

function toggleManualMode() {
  emit("update:manualMode", !props.manualMode);
}

function updateLine(sourceId: string, value: string) {
  emit("update:allocations", {
    ...props.allocations,
    [sourceId]: String(value ?? "")
  });
}
</script>

<template>
  <div class="jg-auto-pool-fieldset">
    <div class="jg-auto-pool-fieldset__summary">
      <div class="jg-auto-pool-fieldset__summary-main">
        <div class="jg-auto-pool-fieldset__headline-row">
          <t-tag
            size="small"
            variant="light"
            :theme="manualMode ? 'warning' : isCrossCompanyProxy ? 'primary' : 'success'"
          >
            {{ manualMode ? "手工微调来源" : "系统自动扣减" }}
          </t-tag>
          <span class="jg-auto-pool-fieldset__headline">{{ headlineText }}</span>
        </div>
        <p class="jg-auto-pool-fieldset__desc">
          {{ ruleDescription }}
        </p>
      </div>
      <div
        v-if="sources.length > 0"
        class="jg-auto-pool-fieldset__summary-actions"
      >
        <t-button
          size="small"
          variant="text"
          theme="primary"
          :disabled="disabled"
          data-testid="fund-source-auto-pool-toggle"
          @click="toggleManualMode"
        >
          {{ toggleLabel }}
        </t-button>
      </div>
    </div>

    <t-alert
      v-if="sources.length === 0"
      theme="warning"
      :message="emptyMessage"
    />

    <div
      v-else-if="manualMode"
      class="jg-auto-pool-fieldset__manual-panel"
      data-testid="fund-source-auto-pool-manual-panel"
    >
      <div class="jg-auto-pool-fieldset__manual-header">
        <span class="jg-auto-pool-fieldset__manual-tip">
          手工指定各来源扣减金额（合计须等于本次实付金额）；若不需要微调，可随时点击右上角恢复自动扣减。
        </span>
        <t-button
          v-if="showAutoFillButton"
          size="small"
          variant="outline"
          :disabled="disabled"
          @click="emit('auto-fill')"
        >
          按优先级预填
        </t-button>
      </div>

      <div class="jg-auto-pool-fieldset__grid jg-form-grid--2">
        <t-form-item
          v-for="source in sources"
          :key="source.id"
          :label="`${source.label}${source.subLabel ? ` · ${source.subLabel}` : ''} · 可用 ¥${source.amountYuan}`"
        >
          <JgMoneyInput
            v-if="unit === 'cents'"
            :model-value="allocations[source.id] ?? ''"
            unit="cents"
            align="right"
            :disabled="disabled"
            placeholder="留空表示不扣减"
            @update:model-value="updateLine(source.id, $event)"
          />
          <t-input
            v-else
            :model-value="allocations[source.id] ?? ''"
            v-input-mode="'decimal'"
            :disabled="disabled"
            placeholder="留空表示不扣减"
            @update:model-value="updateLine(source.id, String($event ?? ''))"
          />
        </t-form-item>
      </div>

      <slot name="manual-footer" />
    </div>
  </div>
</template>

<style scoped>
.jg-auto-pool-fieldset {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.jg-auto-pool-fieldset__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.jg-auto-pool-fieldset__summary-main {
  display: flex;
  flex-direction: column;
  flex: 1 1 200px;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-auto-pool-fieldset__headline-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.jg-auto-pool-fieldset__headline {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.jg-auto-pool-fieldset__desc {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: 1.5;
}

.jg-auto-pool-fieldset__summary-actions {
  flex-shrink: 0;
}

.jg-auto-pool-fieldset__manual-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px dashed var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.jg-auto-pool-fieldset__manual-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.jg-auto-pool-fieldset__manual-tip {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.jg-auto-pool-fieldset__grid {
  width: 100%;
}

@media (max-width: 767px) {
  .jg-auto-pool-fieldset__summary {
    flex-direction: column;
    align-items: stretch;
  }

  .jg-auto-pool-fieldset__summary-main {
    flex: 0 1 auto;
  }

  .jg-auto-pool-fieldset__summary-actions {
    align-self: flex-start;
  }
}
</style>
