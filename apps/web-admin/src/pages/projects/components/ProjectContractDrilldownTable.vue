<script setup lang="ts">
import { computed } from "vue";
import type { ProjectContractDrilldownRowReadModel } from "../../../api/core-flow-read.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgPartyPair from "../../../components/JgPartyPair.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  contractDrilldownCategoryBadge,
  contractDrilldownPaidHints,
  contractDrilldownSourceLabel,
  contractDrilldownTableColumns,
  formatContractDrilldownAmount,
  formatContractDrilldownMoneyCents,
  isContractDrilldownUpward
} from "../project-operating.config";

const props = withDefaults(defineProps<{
  rows: ProjectContractDrilldownRowReadModel[];
  projectId: string;
  isSelfOperated?: boolean;
  ourCompanyName?: string;
}>(), {
  isSelfOperated: false,
  ourCompanyName: ""
});

const isCompact = useCompactViewport();

const visibleRows = computed(() =>
  props.isSelfOperated
    ? props.rows.filter((row) => !isContractDrilldownUpward(row))
    : props.rows
);

function contractDrilldownRowClassName({ row }: { row: Record<string, unknown> }): string {
  return isContractDrilldownUpward(row as unknown as ProjectContractDrilldownRowReadModel)
    ? "drilldown-row--upward"
    : "";
}

function resolveContractParties(row: ProjectContractDrilldownRowReadModel): {
  partyA: string;
  partyB: string;
} {
  const ourSide = row.signingParty?.trim() || props.ourCompanyName.trim() || "";
  const otherSide = row.counterpartyName?.trim() || "";
  if (isContractDrilldownUpward(row)) {
    return {
      partyA: otherSide,
      partyB: ourSide
    };
  }
  return {
    partyA: ourSide,
    partyB: otherSide
  };
}

function mobileDrilldownFacts(row: ProjectContractDrilldownRowReadModel): JgMobileRecordFact[] {
  const { partyA, partyB } = resolveContractParties(row);
  const facts: JgMobileRecordFact[] = [];
  if (partyA || partyB) {
    facts.push(
      { key: "partyA", label: "甲方", value: partyA || "—", fullWidth: true },
      { key: "partyB", label: "乙方", value: partyB || "—", fullWidth: true }
    );
  }
  facts.push(
    { key: "contractAmount", label: "合同金额", value: formatContractDrilldownAmount(row), mono: true },
    { key: "settled", label: "已结算", value: formatContractDrilldownMoneyCents(row.settledCents), mono: true },
    { key: "paid", label: isContractDrilldownUpward(row) ? "已收" : "已付", value: formatContractDrilldownMoneyCents(row.paidCents), mono: true },
    { key: "approvalPending", label: "审批中申请", value: formatContractDrilldownMoneyCents(row.approvalPendingRequestCents), mono: true },
    { key: "approvedPending", label: "已批准待付", value: formatContractDrilldownMoneyCents(row.approvedPendingPaymentCents), mono: true }
  );
  const paidHints = contractDrilldownPaidHints(row);
  if (paidHints.length) {
    facts.push({
      key: "paidHints",
      label: "付款说明",
      value: paidHints.join("；"),
      fullWidth: true
    });
  }
  const badgeNote = contractDrilldownCategoryBadge(row).note;
  if (badgeNote) {
    facts.push({
      key: "categoryNote",
      label: "口径说明",
      value: badgeNote,
      fullWidth: true
    });
  }
  return facts;
}
</script>

<template>
  <section class="drilldown-panel">
    <h2>按合同查看下游未付与全量在履约合同</h2>
    <p
      v-if="visibleRows.length === 0"
      class="drilldown-hint"
    >
      当前项目暂无在履约合同与下游结算付款记录。
    </p>
    <div
      v-else-if="isCompact"
      class="drilldown-mobile-cards"
      aria-label="在履约合同与下游未付列表"
    >
      <JgMobileRecordCard
        v-for="row in visibleRows"
        :key="row.contractKey"
        :class="{ 'drilldown-card--upward': isContractDrilldownUpward(row) }"
        :title="row.contractName"
        :code="row.contractCode || undefined"
        :status-label="contractDrilldownCategoryBadge(row).label"
        :status-tone="contractDrilldownCategoryBadge(row).theme"
        :amount-label="isContractDrilldownUpward(row) ? '未收余额' : '未付余额'"
        :amount="formatContractDrilldownMoneyCents(row.unpaidCents)"
        :facts="mobileDrilldownFacts(row)"
      >
        <template
          v-if="contractDrilldownSourceLabel(row.sourceMode)"
          #tags
        >
          <t-tag
            size="small"
            variant="outline"
            theme="default"
          >
            {{ contractDrilldownSourceLabel(row.sourceMode) }}
          </t-tag>
        </template>
        <template #actions>
          <slot
            name="actions"
            :row="row"
          >
            <div class="drilldown-actions">
              <JgBusinessRecordLink
                v-if="row.detailPath"
                :to="row.detailPath"
                label="合同详情"
                :new-tab="true"
              />
              <JgBusinessRecordLink
                :new-tab="true"
                :to="{ path: '/结算工作台', query: { project: projectId } }"
                label="结算台账"
              />
            </div>
          </slot>
        </template>
      </JgMobileRecordCard>
    </div>
    <div
      v-else
      class="jg-table-region jg-table-region--wide drilldown-table-wrap"
    >
      <t-table
        class="drilldown-table"
        row-key="contractKey"
        size="small"
        table-layout="auto"
        :columns="contractDrilldownTableColumns"
        :data="visibleRows"
        :row-class-name="contractDrilldownRowClassName"
      >
        <template #contract="{ row }">
          <div class="drilldown-contract-cell">
            <div class="drilldown-contract-title">
              <JgBusinessRecordLink
                v-if="row.detailPath"
                :to="row.detailPath"
                :label="row.contractName"
                :new-tab="true"
              />
              <strong v-else>{{ row.contractName }}</strong>
              <t-tag
                v-if="contractDrilldownSourceLabel(row.sourceMode)"
                size="small"
                variant="outline"
                theme="default"
              >
                {{ contractDrilldownSourceLabel(row.sourceMode) }}
              </t-tag>
            </div>
            <div class="drilldown-contract-meta">
              <JgBusinessRecordLink
                v-if="row.detailPath && row.contractCode"
                :to="row.detailPath"
                :label="row.contractCode"
                mono
                :new-tab="true"
              />
              <span
                v-else
                class="jg-mono-code"
              >{{ row.contractCode || "—" }}</span>
            </div>
            <JgPartyPair
              :payer-name="resolveContractParties(row).partyA"
              :payee-name="resolveContractParties(row).partyB"
              payer-label="甲方"
              payee-label="乙方"
              layout="stack"
            />
          </div>
        </template>

        <template #category="{ row }">
          <div class="drilldown-category-cell">
            <t-tag
              size="small"
              variant="light"
              :theme="contractDrilldownCategoryBadge(row).theme"
            >
              {{ contractDrilldownCategoryBadge(row).label }}
            </t-tag>
            <span
              v-if="contractDrilldownCategoryBadge(row).note"
              class="drilldown-upward-note"
            >
              {{ contractDrilldownCategoryBadge(row).note }}
            </span>
          </div>
        </template>

        <template #contractAmount="{ row }">
          <span class="jg-money">{{ formatContractDrilldownAmount(row) }}</span>
        </template>

        <template #settled="{ row }">
          <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.settledCents) }}</span>
        </template>

        <template #paid="{ row }">
          <div class="drilldown-paid-cell">
            <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.paidCents) }}</span>
            <span
              v-for="hint in contractDrilldownPaidHints(row)"
              :key="hint"
              class="drilldown-paid-hint"
            >
              {{ hint }}
            </span>
          </div>
        </template>

        <template #unpaid="{ row }">
          <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.unpaidCents) }}</span>
        </template>

        <template #approvalPending="{ row }">
          <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.approvalPendingRequestCents) }}</span>
        </template>

        <template #approvedPending="{ row }">
          <span class="jg-money">{{ formatContractDrilldownMoneyCents(row.approvedPendingPaymentCents) }}</span>
        </template>

        <template #actions="{ row }">
          <slot
            name="actions"
            :row="row"
          >
            <div class="drilldown-actions">
              <JgBusinessRecordLink
                v-if="row.detailPath"
                :to="row.detailPath"
                label="合同详情"
                :new-tab="true"
              />
              <JgBusinessRecordLink
                :new-tab="true"
                :to="{ path: '/结算工作台', query: { project: projectId } }"
                label="结算台账"
              />
            </div>
          </slot>
        </template>
      </t-table>
    </div>
    <p
      v-if="isSelfOperated"
      class="drilldown-hint"
    >
      未付余额 = 本合同已结算 − 已付；审批中申请与已批准待付只是未付的构成说明，不额外相加；不同合同预付与欠款不自动抵扣。
    </p>
    <p
      v-else
      class="drilldown-hint"
    >
      未付/未收余额 = 本合同已结算 − 已付（对上·内部往来按已结 − 已收展示，在项目合并时自动抵销不计入下游合同额、成本与未付）；审批中申请与已批准待付只是未付的构成说明，不额外相加；不同合同预付与欠款不自动抵扣。
    </p>
  </section>
</template>

<style scoped>
.drilldown-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-muted);
}

.drilldown-panel h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.drilldown-hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}

.drilldown-table-wrap {
  margin-top: var(--jg-space-xs);
}

.drilldown-contract-cell,
.drilldown-category-cell,
.drilldown-paid-cell {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.drilldown-contract-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
}

.drilldown-contract-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.drilldown-upward-note {
  font-size: var(--jg-font-size-mini);
  color: var(--jg-status-warning-ink);
  line-height: var(--jg-line-height-body);
}

.drilldown-paid-cell {
  justify-items: end;
}

.drilldown-paid-hint {
  font-size: var(--jg-font-size-mini);
  color: var(--jg-color-text-tertiary);
  white-space: nowrap;
}

.drilldown-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.drilldown-table :deep(.drilldown-row--upward td) {
  background: var(--jg-color-bg-warning-soft);
}

.drilldown-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
  min-width: 0;
}

.drilldown-card--upward {
  background: var(--jg-color-bg-warning-soft);
}
</style>
