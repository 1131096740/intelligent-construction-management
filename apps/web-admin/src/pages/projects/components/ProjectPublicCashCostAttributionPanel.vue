<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getActivePinia } from "pinia";
import type { TableSort } from "tdesign-vue-next";
import type { RouteLocationRaw } from "vue-router";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import { useAuthStore } from "../../../auth/auth.store";
import type {
  CostAttributionCandidate,
  CostAttributionConfirmation,
  CostAttributionPage
} from "../../../api/cost-attribution.api";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { formatOperatingCents, formatOperatingDate } from "../project-operating-metrics";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveCostAttributionRecordTarget,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";

const props = defineProps<{
  costAttribution: CostAttributionPage | null;
  needsReview: boolean;
  error: string;
  projectId?: string;
}>();

const auth = getActivePinia() ? useAuthStore() : null;

interface CostAttributionCandidateRow extends CostAttributionCandidate {
  _rowKey: string;
  _raw: CostAttributionCandidate;
  _target: RouteLocationRaw | null;
}

interface CostAttributionConfirmationRow extends CostAttributionConfirmation {
  _target: RouteLocationRaw | null;
}

const DEFAULT_CANDIDATE_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};
const DEFAULT_CONFIRMATION_SORT: PersonalTableSort = {
  key: "requestedAt",
  direction: "desc"
};

const candidateRows = computed<CostAttributionCandidateRow[]>(() =>
  (props.costAttribution?.candidates ?? []).map((candidate) => ({
    ...candidate,
    _rowKey: candidate.expenseCashCostLinkId ?? candidate.factId,
    _raw: candidate,
    _target: resolveCostAttributionRecordTarget(candidate, props.projectId)
  }))
);

const confirmationRows = computed<CostAttributionConfirmationRow[]>(() =>
  (props.costAttribution?.confirmations ?? []).map((confirmation) => ({
    ...confirmation,
    _target: resolveCostAttributionRecordTarget(confirmation, props.projectId)
  }))
);

const candidateColumns: readonly JgLedgerColumnDefinition<CostAttributionCandidateRow>[] = [
  { key: "sourceBusinessCode", label: "业务编号", required: true, fixed: "left", defaultWidth: 180, minWidth: 150, cellRole: "code" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 124, minWidth: 110, cellRole: "time", sortable: true },
  { key: "amountCents", label: "成本金额", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", sortable: true },
  { key: "description", label: "说明", defaultWidth: 240, minWidth: 180, cellRole: "summary" },
  { key: "status", label: "归属状态", defaultWidth: 144, minWidth: 120, cellRole: "short" },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 176, minWidth: 120, cellRole: "actions", resizable: false }
];

const confirmationColumns: readonly JgLedgerColumnDefinition<CostAttributionConfirmationRow>[] = [
  { key: "factCode", label: "业务编号", required: true, fixed: "left", defaultWidth: 176, minWidth: 144, cellRole: "code" },
  { key: "companyName", label: "承担公司", defaultWidth: 200, minWidth: 150, cellRole: "full-name" },
  { key: "attributedAmountCents", label: "确认范围金额", defaultWidth: 152, minWidth: 128, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "状态", defaultWidth: 172, minWidth: 136, cellRole: "short" },
  { key: "reason", label: "发起原因", defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "reviewReason", label: "复核原因", defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "requestedAt", label: "发起时间", defaultVisible: false, defaultWidth: 148, minWidth: 124, cellRole: "time", sortable: true }
];

const candidateTablePrefs = useTablePreferences<CostAttributionCandidateRow>({
  pageId: "project-cost-attribution-candidates",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: candidateColumns,
  defaultSort: DEFAULT_CANDIDATE_SORT
});
const confirmationTablePrefs = useTablePreferences<CostAttributionConfirmationRow>({
  pageId: "project-cost-attribution-confirmations",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: confirmationColumns,
  defaultSort: DEFAULT_CONFIRMATION_SORT
});
const lastCandidateSort = ref(candidateTablePrefs.sort.value ?? { ...DEFAULT_CANDIDATE_SORT });
const lastConfirmationSort = ref(confirmationTablePrefs.sort.value ?? { ...DEFAULT_CONFIRMATION_SORT });

watch(
  () => candidateTablePrefs.storageKey.value,
  () => {
    lastCandidateSort.value = candidateTablePrefs.sort.value ?? { ...DEFAULT_CANDIDATE_SORT };
    lastConfirmationSort.value = confirmationTablePrefs.sort.value ?? { ...DEFAULT_CONFIRMATION_SORT };
  }
);

function handleCandidateSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastCandidateSort.value, DEFAULT_CANDIDATE_SORT);
  lastCandidateSort.value = resolved;
  candidateTablePrefs.setSort(resolved);
}
function handleResetCandidatePreferences() {
  lastCandidateSort.value = { ...DEFAULT_CANDIDATE_SORT };
}
function handleConfirmationSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastConfirmationSort.value, DEFAULT_CONFIRMATION_SORT);
  lastConfirmationSort.value = resolved;
  confirmationTablePrefs.setSort(resolved);
}
function handleResetConfirmationPreferences() {
  lastConfirmationSort.value = { ...DEFAULT_CONFIRMATION_SORT };
}

const sortedCandidateRows = computed(() => {
  const effective = candidateTablePrefs.sort.value ?? DEFAULT_CANDIDATE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...candidateRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.occurredAt) - parseSortableTimestamp(a.occurredAt);
    if (fallback !== 0) return fallback;
    return b._rowKey.localeCompare(a._rowKey);
  });
});

const sortedConfirmationRows = computed(() => {
  const effective = confirmationTablePrefs.sort.value ?? DEFAULT_CONFIRMATION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...confirmationRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "attributedAmountCents") {
      const left = parseSortableBigInt(a.attributedAmountCents);
      const right = parseSortableBigInt(b.attributedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.requestedAt) - parseSortableTimestamp(b.requestedAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.requestedAt) - parseSortableTimestamp(a.requestedAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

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
      <JgLedgerTable
        row-key="_rowKey"
        size="small"
        :preferences="candidateTablePrefs"
        :data="sortedCandidateRows"
        @sort-change="handleCandidateSortChange"
        @reset-preferences="handleResetCandidatePreferences"
      >
        <template #sourceBusinessCode="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row._target"
            :label="row.sourceBusinessCode || '—'"
            mono
          />
        </template>
        <template #occurredAt="{ row }">
          {{ formatOperatingDate(row.occurredAt) }}
        </template>
        <template #amountCents="{ row }">
          <span class="jg-money">{{ formatOperatingCents(row.amountCents) }}</span>
        </template>
        <template #description="{ row }">
          <JgLedgerSummaryCell :text="row.description ?? '公共现金支出'" />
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
      </JgLedgerTable>
    </div>

    <div
      v-if="(costAttribution?.confirmations ?? []).length > 0"
      class="cost-attribution-panel__confirmations"
    >
      <h3>归属确认记录</h3>
      <div class="jg-table-region">
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="confirmationTablePrefs"
          :data="sortedConfirmationRows"
          @sort-change="handleConfirmationSortChange"
          @reset-preferences="handleResetConfirmationPreferences"
        >
          <template #factCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row._target"
              :label="row.factCode || '—'"
              mono
            />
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
          <template #reason="{ row }">
            <JgLedgerSummaryCell :text="row.reason" />
          </template>
          <template #reviewReason="{ row }">
            <JgLedgerSummaryCell :text="row.reviewReason" />
          </template>
          <template #requestedAt="{ row }">
            {{ formatOperatingDate(row.requestedAt) }}
          </template>
        </JgLedgerTable>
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
