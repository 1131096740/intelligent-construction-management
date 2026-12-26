<script lang="ts">
import type { RouteLocationRaw } from "vue-router";
import type { JgAmountTone } from "./jg-amount.config";
import type { JgMobileRecordFact } from "./JgMobileRecordCard.vue";

export interface BusinessMobileCard {
  id: string;
  title: string;
  code?: string;
  meta?: string;
  status?: string;
  tone?: "default" | "primary" | "warning" | "danger" | "success";
  amount?: string;
  facts?: Array<{ label: string; value: string }>;
  nextAction: string;
  to?: RouteLocationRaw | null;
}

export interface ParsedBusinessMobileCardAmount {
  amount: string;
  amountLabel: string;
  amountPrefix: string;
  amountTone: JgAmountTone;
}

const SIGNED_CURRENCY_RE = /^([-+−]?)\s*[¥￥]\s*([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)(?:\s*元)?$/u;
const YUAN_SUFFIX_RE = /^([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)\s*元$/u;
const PLAIN_NUMBER_RE = /^([-+−]?)\s*(\d[\d,]*(?:\.\d+)?)$/u;
const LABELED_AMOUNT_RE =
  /^([^\d¥￥\-+−\s]{1,12})\s+((?:[-+−]?\s*[¥￥]\s*[-+−]?\s*\d[\d,]*(?:\.\d+)?(?:\s*元)?)|(?:[-+−]?\s*\d[\d,]*(?:\.\d+)?(?:\s*元)?))$/u;

const LONG_PROSE_LABELS = new Set([
  "退回原因",
  "驳回意见",
  "付款事由",
  "事由摘要",
  "业务摘要",
  "急付原因",
  "准备原因/依据",
  "资金分类明细",
  "说明",
  "采购材料 / 事由"
]);

function resolvePrefixAndTone(
  rawSign: string,
  label: string
): { sign: string; amountPrefix: string; amountTone: JgAmountTone } {
  const isPositive = rawSign === "+";
  const isNegative = rawSign === "-" || rawSign === "−";
  if (isNegative) {
    return {
      sign: "-",
      amountPrefix: "¥",
      amountTone: "outflow"
    };
  }
  if (label === "流入" || label === "收入" || isPositive) {
    return {
      sign: "",
      amountPrefix: isPositive ? "+¥" : "¥",
      amountTone: "inflow"
    };
  }
  if (label === "流出" || label === "支出") {
    return {
      sign: "",
      amountPrefix: "¥",
      amountTone: "outflow"
    };
  }
  return {
    sign: "",
    amountPrefix: "¥",
    amountTone: "neutral"
  };
}

export function parseBusinessMobileCardAmount(
  rawAmount: string | undefined
): ParsedBusinessMobileCardAmount | null {
  if (!rawAmount) return null;
  const trimmed = rawAmount.trim();
  if (!trimmed) return null;

  const labeledMatch = LABELED_AMOUNT_RE.exec(trimmed);
  if (labeledMatch) {
    const label = labeledMatch[1];
    const body = labeledMatch[2].trim();
    const currMatch = SIGNED_CURRENCY_RE.exec(body);
    if (currMatch) {
      const rawSign = currMatch[1] || currMatch[2] || "";
      const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, label);
      return {
        amountLabel: label,
        amount: `${sign}${currMatch[3]}`,
        amountPrefix,
        amountTone
      };
    }
    const suffixMatch = YUAN_SUFFIX_RE.exec(body);
    if (suffixMatch) {
      const rawSign = suffixMatch[1] || "";
      const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, label);
      return {
        amountLabel: label,
        amount: `${sign}${suffixMatch[2]}`,
        amountPrefix,
        amountTone
      };
    }
    const plainMatch = PLAIN_NUMBER_RE.exec(body);
    if (plainMatch) {
      const rawSign = plainMatch[1] || "";
      const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, label);
      return {
        amountLabel: label,
        amount: `${sign}${plainMatch[2]}`,
        amountPrefix,
        amountTone
      };
    }
  }

  const currMatch = SIGNED_CURRENCY_RE.exec(trimmed);
  if (currMatch) {
    const rawSign = currMatch[1] || currMatch[2] || "";
    const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, "");
    return {
      amountLabel: "",
      amount: `${sign}${currMatch[3]}`,
      amountPrefix,
      amountTone
    };
  }

  const suffixMatch = YUAN_SUFFIX_RE.exec(trimmed);
  if (suffixMatch) {
    const rawSign = suffixMatch[1] || "";
    const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, "");
    return {
      amountLabel: "",
      amount: `${sign}${suffixMatch[2]}`,
      amountPrefix,
      amountTone
    };
  }

  return {
    amountLabel: "",
    amount: trimmed,
    amountPrefix: "¥",
    amountTone: "neutral"
  };
}

export function mapBusinessMobileCardFacts(
  facts?: ReadonlyArray<{ label: string; value: string }>
): JgMobileRecordFact[] {
  if (!facts?.length) return [];
  return facts.map((fact, index) => {
    const rawValue = fact.value?.trim() ?? "";
    const currMatch = SIGNED_CURRENCY_RE.exec(rawValue);
    if (currMatch) {
      const rawSign = currMatch[1] || currMatch[2] || "";
      const { sign, amountPrefix, amountTone } = resolvePrefixAndTone(rawSign, "");
      return {
        key: `${fact.label}-${index}`,
        label: fact.label,
        amount: `${sign}${currMatch[3]}`,
        amountPrefix,
        amountTone
      };
    }
    return {
      key: `${fact.label}-${index}`,
      label: fact.label,
      value: fact.value,
      fullWidth: LONG_PROSE_LABELS.has(fact.label) || rawValue.length > 24
    };
  });
}
</script>

<script setup lang="ts">
import { computed } from "vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgMobileRecordCard from "./JgMobileRecordCard.vue";

const props = withDefaults(
  defineProps<{
    items: BusinessMobileCard[];
    loading?: boolean;
    emptyText?: string;
    newTab?: boolean;
  }>(),
  {
    loading: false,
    emptyText: undefined,
    newTab: false
  }
);
const emit = defineEmits<{ open: [id: string] }>();

const normalizedItems = computed(() =>
  props.items.map((item) => ({
    item,
    parsedAmount: parseBusinessMobileCardAmount(item.amount),
    facts: mapBusinessMobileCardFacts(item.facts)
  }))
);
</script>

<template>
  <div
    class="business-mobile-cards"
    :aria-busy="loading"
  >
    <p
      v-if="loading"
      role="status"
      class="business-mobile-cards__loading"
    >
      正在读取记录，请稍候…
    </p>
    <t-empty
      v-else-if="!items.length && emptyText"
      :title="emptyText"
      description="可调整筛选条件后再次查看。"
    />
    <template v-else>
      <JgMobileRecordCard
        v-for="{ item, parsedAmount, facts } in normalizedItems"
        :key="item.id"
        class="business-mobile-card"
        :title="item.title"
        :code="item.code"
        :subtitle="item.meta"
        :status-label="item.status"
        :status-tone="item.tone || 'default'"
        :amount="parsedAmount?.amount"
        :amount-label="parsedAmount?.amountLabel ?? ''"
        :amount-prefix="parsedAmount?.amountPrefix ?? '¥'"
        :amount-tone="parsedAmount?.amountTone ?? 'neutral'"
        :facts="facts"
      >
        <template
          v-if="$slots.selection"
          #selection
        >
          <slot
            name="selection"
            :item="item"
          />
        </template>
        <template #title>
          <JgBusinessRecordLink
            v-if="item.to"
            :new-tab="newTab"
            :to="item.to"
            appearance="block"
            :label="item.title"
          />
          <span
            v-else
            class="business-mobile-card__title-trigger"
            @click="emit('open', item.id)"
          >
            {{ item.title }}
          </span>
        </template>
        <template #actions>
          <slot
            name="actions"
            :item="item"
          />
          <JgBusinessRecordLink
            v-if="item.to"
            :to="item.to"
            appearance="mobile-primary"
            class="business-mobile-card__action"
            :label="item.nextAction"
            :new-tab="newTab"
          />
          <t-button
            v-else
            variant="outline"
            theme="primary"
            class="business-mobile-card__action"
            @click="emit('open', item.id)"
          >
            {{ item.nextAction }}
          </t-button>
        </template>
      </JgMobileRecordCard>
    </template>
  </div>
</template>

<style scoped>
.business-mobile-cards {
  display: none;
  gap: var(--jg-space-md);
}

.business-mobile-cards__loading {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.business-mobile-card__title-trigger {
  cursor: pointer;
}

.business-mobile-card__action {
  min-height: 44px;
}

@media (max-width: 767px) {
  .business-mobile-cards {
    display: grid;
  }
}
</style>
