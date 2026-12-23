<template>
  <t-table
    class="jg-desktop-record-list"
    row-key="id"
    size="small"
    :columns="columns"
    :data="lines"
    :scroll="{ x: scrollX }"
  >
    <template #occurredOn="{ row }">
      {{ formatBeijingDate(row.occurredOn) }}
    </template>
    <template #amount="{ row }">
      {{ displayExpenseAmount(row.amountYuan, row.amountCents) }}
    </template>
    <template #evidenceType="{ row }">
      {{ evidenceTypeLabel(row.evidenceType) }}
    </template>
    <template #footerSummary>
      <div class="expense-claim-detail__line-summary">
        <span>共 {{ lines.length }} 项费用</span>
        <strong>金额合计：{{ linesTotalDisplay }}</strong>
      </div>
    </template>
  </t-table>
  <div
    class="jg-mobile-record-list"
    :aria-label="mobileAriaLabel"
  >
    <t-empty
      v-if="detailedMobile && !lines.length"
      description="暂无费用明细"
    />
    <t-card
      v-for="line in lines"
      :key="line.id"
      class="expense-claim-detail__line-card"
      size="small"
      :bordered="true"
    >
      <div class="expense-claim-detail__line-heading">
        <strong>第 {{ line.sortOrder }} 行 · {{ line.expenseCategory }}</strong>
        <strong>{{ displayExpenseAmount(line.amountYuan, line.amountCents) }}</strong>
      </div>
      <p>{{ line.purpose }}</p>
      <dl class="expense-claim-detail__line-fields">
        <div>
          <dt>发生日期</dt>
          <dd>{{ formatBeijingDate(line.occurredOn) }}</dd>
        </div>
        <div v-if="detailedMobile">
          <dt>数量</dt>
          <dd>{{ line.quantity ?? "—" }}</dd>
        </div>
        <div>
          <dt>单据张数</dt>
          <dd>{{ line.receiptCount }}</dd>
        </div>
        <div>
          <dt>证据类型</dt>
          <dd>{{ evidenceTypeLabel(line.evidenceType) }}</dd>
        </div>
        <div
          v-if="detailedMobile && line.remark"
          class="expense-claim-detail__line-wide"
        >
          <dt>备注</dt>
          <dd>{{ line.remark }}</dd>
        </div>
      </dl>
    </t-card>
    <div
      v-if="lines.length"
      class="expense-claim-detail__line-summary expense-claim-detail__line-summary--mobile"
    >
      <span>共 {{ lines.length }} 项费用</span>
      <strong>金额合计：{{ linesTotalDisplay }}</strong>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import { formatBeijingDate } from "../../../lib/date-display";
import { sanitizeLedgerDisplayText } from "../../../lib/ledger-plain-text";
import { formatCentsDisplay, formatYuanDisplay, sumDecimalYuanTexts } from "../../../lib/money";
import { displayExpenseAmount } from "../expense-claim-money";

const props = withDefaults(defineProps<{
  lines: ExpenseClaimDetailReadModel["lines"];
  scrollX?: number;
  mobileAriaLabel?: string;
  detailedMobile?: boolean;
}>(), {
  scrollX: 1000,
  mobileAriaLabel: "费用明细",
  detailedMobile: false
});

const linesTotalDisplay = computed(() => {
  const yuanValues = props.lines
    .map((line) => line.amountYuan?.trim() ?? null)
    .filter((value): value is string => Boolean(value));
  if (yuanValues.length === props.lines.length && yuanValues.length > 0) {
    const sum = sumDecimalYuanTexts(yuanValues);
    if (sum !== null) return formatYuanDisplay(sum);
  }
  if (props.lines.length > 0) {
    let totalCents = 0n;
    let hasCents = false;
    for (const line of props.lines) {
      if (line.amountCents !== null && line.amountCents !== undefined && String(line.amountCents).trim() !== "") {
        try {
          totalCents += BigInt(String(line.amountCents).trim());
          hasCents = true;
        } catch {
          // ignore invalid cents
        }
      }
    }
    if (hasCents) return formatCentsDisplay(totalCents.toString());
  }
  return "—";
});

const columns = [
  { colKey: "sortOrder", title: "序号", width: 70 },
  { colKey: "expenseCategory", title: "费用类别", width: 120 },
  { colKey: "occurredOn", title: "发生日期", width: 120 },
  { colKey: "purpose", title: "用途说明", minWidth: 200 },
  { colKey: "quantity", title: "数量", width: 90, align: "right" as const },
  { colKey: "receiptCount", title: "单据张数", width: 100, align: "right" as const },
  { colKey: "amount", title: "金额", width: 120, align: "right" as const },
  { colKey: "evidenceType", title: "证据类型", width: 130 },
  { colKey: "remark", title: "备注", minWidth: 160 }
];

function evidenceTypeLabel(value: string) {
  return ({
    invoice: "发票",
    receipt_or_other: "收据或其他凭证",
    none: "无凭证"
  } as Record<string, string>)[value] ?? sanitizeLedgerDisplayText(value, "其他凭证");
}
</script>

<style scoped>
.expense-claim-detail__line-card + .expense-claim-detail__line-card {
  margin-top: var(--jg-space-md);
}

.expense-claim-detail__line-card p {
  margin: var(--jg-space-xs) 0 var(--jg-space-md);
  overflow-wrap: anywhere;
}

.expense-claim-detail__line-heading {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.expense-claim-detail__line-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
  overflow-wrap: anywhere;
}

.expense-claim-detail__line-fields > div {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-claim-detail__line-fields dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-claim-detail__line-fields dd {
  margin: 0;
  color: var(--jg-color-text-primary);
}

.expense-claim-detail__line-wide {
  grid-column: 1 / -1;
}

.expense-claim-detail__line-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  font-size: var(--jg-font-size-body);
}

.expense-claim-detail__line-summary strong {
  color: var(--jg-color-brand);
  font-variant-numeric: tabular-nums;
}

.expense-claim-detail__line-summary--mobile {
  margin-top: var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

@container jg-page (max-width: 840px) {
  .expense-claim-detail__line-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .expense-claim-detail__line-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
