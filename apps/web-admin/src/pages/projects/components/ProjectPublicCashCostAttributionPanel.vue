<script setup lang="ts">
import { computed } from "vue";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  CostAttributionCandidate,
  CostAttributionConfirmation,
  CostAttributionPage
} from "../../../api/cost-attribution.api";
import { formatOperatingCents, formatOperatingDate } from "../project-operating-metrics";

const props = defineProps<{
  costAttribution: CostAttributionPage | null;
  needsReview: boolean;
  error: string;
}>();

interface CostAttributionCandidateRow extends CostAttributionCandidate {
  _rowKey: string;
  _raw: CostAttributionCandidate;
}

const candidateRows = computed<CostAttributionCandidateRow[]>(() =>
  (props.costAttribution?.candidates ?? []).map((candidate) => ({
    ...candidate,
    _rowKey: candidate.expenseCashCostLinkId ?? candidate.factId,
    _raw: candidate
  }))
);

const candidateColumns: PrimaryTableCol<CostAttributionCandidateRow>[] = [
  { colKey: "sourceBusinessCode", title: "业务编号", minWidth: 160 },
  { colKey: "occurredAt", title: "发生日期", width: 120 },
  { colKey: "amountCents", title: "成本金额", width: 144, align: "right" },
  { colKey: "description", title: "说明", minWidth: 200 },
  { colKey: "status", title: "归属状态", width: 140 },
  { colKey: "actions", title: "操作", width: 168 }
];

const confirmationColumns: PrimaryTableCol<CostAttributionConfirmation>[] = [
  { colKey: "factCode", title: "业务编号", minWidth: 150 },
  { colKey: "companyName", title: "承担公司", minWidth: 160 },
  { colKey: "attributedAmountCents", title: "确认范围金额", width: 148, align: "right" },
  { colKey: "statusLabel", title: "状态", width: 168 },
  { colKey: "reason", title: "发起原因", minWidth: 180 },
  { colKey: "reviewReason", title: "复核原因", minWidth: 180 }
];

function candidateStatusLabel(candidate: CostAttributionCandidate): string {
  if (candidate.cashEvidenceChanged) return "实付证据已变化";
  if (candidate.activeStatus === "pending_review") return "待财务主管确认";
  if (candidate.activeStatus === "confirmed") return "已确认归属";
  return "待归属";
}

function candidateStatusTheme(
  candidate: CostAttributionCandidate
): "danger" | "warning" | "success" | "default" {
  if (candidate.cashEvidenceChanged) return "danger";
  if (candidate.activeStatus === "pending_review") return "warning";
  if (candidate.activeStatus === "confirmed") return "success";
  return "default";
}
</script>

<template>
  <section class="cost-attribution-panel">
    <div class="cost-attribution-panel__head">
      <h2>公共现金成本待归属</h2>
      <p
        v-if="needsReview"
        class="cost-attribution-panel__hint"
      >
        已确认的归属记录仍保留。后续退款或费用更正涉及的承担金额待核对。
      </p>
    </div>

    <t-alert
      v-if="error"
      theme="error"
      title="公共现金成本归属提示"
      :message="error"
    />

    <p
      v-if="(costAttribution?.candidates ?? []).length === 0"
      class="cost-attribution-panel__hint"
    >
      当前没有待归属的公共现金成本。
    </p>

    <div
      v-else
      class="jg-table-region"
    >
      <t-table
        row-key="_rowKey"
        size="small"
        table-layout="auto"
        :columns="candidateColumns"
        :data="candidateRows"
      >
        <template #sourceBusinessCode="{ row }">
          <span class="jg-mono-code">{{ row.sourceBusinessCode }}</span>
        </template>
        <template #occurredAt="{ row }">
          {{ formatOperatingDate(row.occurredAt) }}
        </template>
        <template #amountCents="{ row }">
          <span class="jg-money">{{ formatOperatingCents(row.amountCents) }}</span>
        </template>
        <template #description="{ row }">
          {{ row.description ?? "公共现金支出" }}
        </template>
        <template #status="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="candidateStatusTheme(row)"
          >
            {{ candidateStatusLabel(row) }}
          </t-tag>
        </template>
        <template #actions="{ row }">
          <div class="cost-attribution-panel__actions">
            <slot
              name="candidate-actions"
              :candidate="row._raw"
            />
          </div>
        </template>
      </t-table>
    </div>

    <div
      v-if="(costAttribution?.confirmations ?? []).length > 0"
      class="cost-attribution-panel__confirmations"
    >
      <h3>归属确认记录</h3>
      <div class="jg-table-region">
        <t-table
          row-key="id"
          size="small"
          table-layout="auto"
          :columns="confirmationColumns"
          :data="costAttribution?.confirmations ?? []"
        >
          <template #factCode="{ row }">
            <span class="jg-mono-code">{{ row.factCode || "—" }}</span>
          </template>
          <template #attributedAmountCents="{ row }">
            <span class="jg-money">{{ row.attributedAmountCents ? formatOperatingCents(row.attributedAmountCents) : "—" }}</span>
          </template>
          <template #statusLabel="{ row }">
            <div class="cost-attribution-panel__status-cell">
              <span>{{ row.statusLabel }}</span>
              <slot
                name="confirmation-status-actions"
                :row="row"
              />
            </div>
          </template>
          <template #reviewReason="{ row }">
            {{ row.reviewReason ?? "—" }}
          </template>
        </t-table>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cost-attribution-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-surface);
}

.cost-attribution-panel__head {
  display: grid;
  gap: var(--jg-space-xs);
}

.cost-attribution-panel h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.cost-attribution-panel h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}

.cost-attribution-panel__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cost-attribution-panel__confirmations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-sm);
}

.cost-attribution-panel__actions,
.cost-attribution-panel__status-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
</style>
