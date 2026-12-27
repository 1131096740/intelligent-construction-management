<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  fetchContractLegacyDebtOffsets,
  type ContractLegacyDebtOffsetListResponse,
  type ContractLegacyDebtOffsetRecord,
  type ContractLegacyDebtOffsetStatus
} from "../../api/contract-legacy-debt-offset.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { formatYuanDisplay } from "../../lib/money";
import { useCompactViewport } from "../../composables/useCompactViewport";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";

function formatLedgerMoney(value: string | null | undefined): string {
  return formatYuanDisplay(value, { currencyPrefix: "" });
}

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();

const loading = ref(true);
const loadError = ref("");
const data = ref<ContractLegacyDebtOffsetListResponse | null>(null);

const filters = reactive({
  projectId: "",
  contractId: "",
  supplierName: "",
  legacyProjectName: "",
  status: "" as ContractLegacyDebtOffsetStatus | "",
  includeReversed: true
});

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "待财务主管复核", value: "pending_review" },
  { label: "已退回待修改", value: "returned" },
  { label: "已生效", value: "confirmed" },
  { label: "已冲销", value: "reversed" },
  { label: "已放弃", value: "cancelled" }
];

const items = computed<ContractLegacyDebtOffsetRecord[]>(
  () => data.value?.items ?? []
);

function mobileOffsetFacts(row: ContractLegacyDebtOffsetRecord): JgMobileRecordFact[] {
  return [
    { key: "source", label: "抵扣来源", value: row.sourceKindLabel },
    { key: "contract", label: "关联合同", value: row.contractCodeSnapshot || row.contractNameSnapshot || "—" },
    ...(row.linkedCompanyNameSnapshot
      ? [{ key: "company", label: "分账主体", value: row.linkedCompanyNameSnapshot, fullWidth: true }]
      : [])
  ];
}

const summary = computed(() => data.value?.summary ?? null);

function statusTheme(status: ContractLegacyDebtOffsetStatus) {
  if (status === "confirmed") return "success" as const;
  if (status === "pending_review") return "warning" as const;
  if (status === "returned" || status === "reversed") return "danger" as const;
  return "default" as const;
}

const OFFSET_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销",
  cancelled: "已放弃"
};

function statusLabelText(row: ContractLegacyDebtOffsetRecord): string {
  return OFFSET_STATUS_LABELS[row.status] ?? row.statusLabel ?? row.status;
}

async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    data.value = await fetchContractLegacyDebtOffsets({
      projectId: filters.projectId || undefined,
      contractId: filters.contractId || undefined,
      supplierName: filters.supplierName.trim() || undefined,
      legacyProjectName: filters.legacyProjectName.trim() || undefined,
      status: filters.status || undefined,
      includeReversed: filters.includeReversed
    });
  } catch (failure) {
    loadError.value = formatUnknownApiError(
      failure,
      "老项目旧欠抵扣核销台账读取失败"
    );
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  const params = new URLSearchParams();
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.contractId) params.set("contractId", filters.contractId);
  const qs = params.toString() ? `?${params.toString()}` : "";
  void router.push(`/合同管理/老项目旧欠抵扣/新建${qs}`);
}

function resumeFormDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath(draft.formKey, draft.id));
}

function openDetail(id: string) {
  void router.push(`/合同管理/老项目旧欠抵扣/${encodeURIComponent(id)}`);
}

function resetFilters() {
  filters.projectId = "";
  filters.contractId = "";
  filters.supplierName = "";
  filters.legacyProjectName = "";
  filters.status = "";
  filters.includeReversed = true;
  void load();
}

function syncFiltersFromRouteQuery(): boolean {
  const qProjectId = readSingleRouteQuery(route.query, "projectId");
  const qContractId = readSingleRouteQuery(route.query, "contractId");
  const qSupplier =
    readSingleRouteQuery(route.query, "supplierName") ||
    readSingleRouteQuery(route.query, "q") ||
    readSingleRouteQuery(route.query, "keyword");
  const changed =
    qProjectId !== filters.projectId ||
    qContractId !== filters.contractId ||
    qSupplier !== filters.supplierName;
  filters.projectId = qProjectId;
  filters.contractId = qContractId;
  filters.supplierName = qSupplier;
  return changed;
}

watch(
  () => [route.query.projectId, route.query.contractId, route.query.supplierName, route.query.q, route.query.keyword] as const,
  () => {
    if (syncFiltersFromRouteQuery()) {
      void load();
    }
  }
);

onMounted(() => {
  syncFiltersFromRouteQuery();
  void load();
});
</script>

<template>
  <section class="legacy-offset-page jg-responsive-ledger">
    <t-card :bordered="true" class="legacy-offset-header-card">
      <div class="legacy-offset-header">
        <div>
          <h1 class="legacy-offset-title">老项目旧欠抵扣汇总台账</h1>
          <p class="legacy-offset-desc">
            用于核销新项目合同纸面结算中包含的系统外老项目旧欠：不修改原合同纸面已结/已付与应付，不动银行/现金余额，财务主管复核生效后精准扣减新项目经营成本。
          </p>
        </div>
        <div class="legacy-offset-actions">
          <t-button
            v-if="data?.canCreate"
            theme="primary"
            data-testid="legacy-offset-create-btn"
            @click="openCreate"
          >
            发起老项目旧欠抵扣核销
          </t-button>
        </div>
      </div>

      <t-alert
        v-if="summary && summary.pendingCount > 0"
        theme="warning"
        class="legacy-offset-pending-alert"
        :message="`当前有 ${summary.pendingCount} 笔老项目旧欠抵扣核销待财务主管复核（合计 ¥${formatLedgerMoney(summary.totalPendingAmountYuan)}）。`"
      />
    </t-card>

    <JgFormDraftListPanel
      v-if="data?.canCreate"
      form-key="contract_legacy_debt_offset"
      title="我的老项目旧欠抵扣草稿"
      @resume="resumeFormDraft"
    />

    <div v-if="summary" class="legacy-offset-summary-grid">
      <t-card :bordered="true">
        <div class="summary-label">已生效总抵扣金额</div>
        <div class="summary-value" data-testid="legacy-offset-total-confirmed">
          ¥{{ formatLedgerMoney(summary.totalConfirmedAmountYuan) }}
        </div>
        <div class="summary-sub">共 {{ summary.confirmedCount }} 笔已生效</div>
      </t-card>

      <t-card :bordered="true">
        <div class="summary-label">待财务主管复核</div>
        <div class="summary-value summary-value-warn">
          ¥{{ formatLedgerMoney(summary.totalPendingAmountYuan) }}
        </div>
        <div class="summary-sub">共 {{ summary.pendingCount }} 笔待审</div>
      </t-card>

      <t-card :bordered="true">
        <div class="summary-label">按供应商/班组汇总（前 5）</div>
        <div v-if="summary.bySupplier.length" class="summary-breakdown">
          <div
            v-for="row in summary.bySupplier.slice(0, 5)"
            :key="row.supplierName"
            class="summary-breakdown-row"
          >
            <span>{{ row.supplierName }}（{{ row.count }} 笔）</span>
            <strong>¥{{ formatLedgerMoney(row.totalAmountYuan) }}</strong>
          </div>
        </div>
        <div v-else class="summary-sub">暂无已生效记录</div>
      </t-card>

      <t-card :bordered="true">
        <div class="summary-label">按系统外老项目汇总（前 5）</div>
        <div v-if="summary.byLegacyProject.length" class="summary-breakdown">
          <div
            v-for="row in summary.byLegacyProject.slice(0, 5)"
            :key="row.legacyProjectName"
            class="summary-breakdown-row"
          >
            <span>{{ row.legacyProjectName }}（{{ row.count }} 笔）</span>
            <strong>¥{{ formatLedgerMoney(row.totalAmountYuan) }}</strong>
          </div>
        </div>
        <div v-else class="summary-sub">暂无已生效记录</div>
      </t-card>
    </div>

    <t-card :bordered="true">
      <div class="legacy-offset-filters">
        <t-input
          v-model="filters.supplierName"
          placeholder="按供应商/班组名称筛选"
          aria-label="按供应商或班组名称筛选"
          clearable
          class="filter-item"
          @enter="load"
        />
        <t-input
          v-model="filters.legacyProjectName"
          placeholder="按系统外老项目名称筛选"
          aria-label="按系统外老项目名称筛选"
          clearable
          class="filter-item"
          @enter="load"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          placeholder="按状态筛选"
          aria-label="按状态筛选"
          class="filter-item"
          @change="load"
        />
        <t-checkbox v-model="filters.includeReversed" @change="load">
          包含已冲销
        </t-checkbox>
        <t-button theme="primary" variant="outline" @click="load">查询</t-button>
        <t-button variant="text" @click="resetFilters">重置</t-button>
      </div>

      <t-alert v-if="loadError" theme="error" :message="loadError" class="legacy-offset-error" />

      <t-loading :loading="loading">
        <div
          v-if="!isCompact"
          class="jg-table-region jg-table-region--wide jg-desktop-record-list"
        >
          <t-table
            :data="items"
            row-key="id"
            :bordered="true"
            :hover="true"
            :columns="[
              { colKey: 'code', title: '核销单号 / 发生日期', width: 170 },
              { colKey: 'project', title: '新项目 / 关联合同', minWidth: 220 },
              { colKey: 'legacyProjectName', title: '所抵系统外老项目', minWidth: 180 },
              { colKey: 'supplierName', title: '供应商 / 班组', minWidth: 160 },
              { colKey: 'amountYuan', title: '抵扣核销金额', width: 150, align: 'right' },
              { colKey: 'status', title: '状态', width: 135 },
              { colKey: 'actions', title: '操作', width: 110 }
            ]"
          >
            <template #code="{ row }">
              <div class="cell-primary">{{ row.code }}</div>
              <div class="cell-secondary">{{ row.occurredOn }}</div>
            </template>
            <template #project="{ row }">
              <div class="cell-primary">{{ row.project.name }}</div>
              <div class="cell-secondary">
                {{ row.sourceKindLabel }} · {{ row.contractCodeSnapshot || row.contractNameSnapshot || "—" }}
              </div>
            </template>
            <template #legacyProjectName="{ row }">
              <div class="cell-primary">{{ row.legacyProjectName }}</div>
            </template>
            <template #supplierName="{ row }">
              <div class="cell-primary">{{ row.supplierName }}</div>
              <div v-if="row.linkedCompanyNameSnapshot" class="cell-secondary">
                分账主体：{{ row.linkedCompanyNameSnapshot }}
              </div>
            </template>
            <template #amountYuan="{ row }">
              <span class="amount-cell">¥{{ formatLedgerMoney(row.amountYuan) }}</span>
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="statusLabelText(row)"
                :tone="statusTheme(row.status)"
                variant="dot"
              />
            </template>
            <template #actions="{ row }">
              <t-button size="small" variant="text" theme="primary" @click="openDetail(row.id)">
                查看详情
              </t-button>
            </template>
          </t-table>
        </div>
        <div
          v-else
          class="jg-mobile-record-list legacy-offset-mobile-list"
        >
          <t-empty
            v-if="!loading && !items.length"
            title="暂无老项目旧欠抵扣记录"
          />
          <JgMobileRecordCard
            v-for="row in items"
            v-else
            :key="row.id"
            :title="row.project.name"
            :code="`${row.code} · ${row.occurredOn}`"
            :status-label="statusLabelText(row)"
            :status-tone="statusTheme(row.status)"
            :risk="row.status === 'returned' || row.status === 'reversed'"
            :amount="row.amountYuan"
            amount-label="抵扣核销金额"
            :parties="{
              payerName: row.legacyProjectName,
              payeeName: row.supplierName,
              payerLabel: '老项目',
              payeeLabel: '往来单位'
            }"
            :facts="mobileOffsetFacts(row)"
            primary-action-label="查看详情"
            @primary="openDetail(row.id)"
          />
        </div>
      </t-loading>
    </t-card>
  </section>
</template>

<style scoped>
.legacy-offset-page {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
}
.legacy-offset-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-lg);
  flex-wrap: wrap;
}
.legacy-offset-title {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  color: var(--jg-color-text-primary);
}
.legacy-offset-desc {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}
.legacy-offset-actions {
  display: flex;
  gap: var(--jg-space-sm);
}
.legacy-offset-pending-alert {
  margin-top: var(--jg-space-md);
}
.legacy-offset-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: var(--jg-space-md);
}
.summary-label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.summary-value {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-summary-value);
  font-weight: 600;
  color: var(--jg-color-text-primary);
}
.summary-value-warn {
  color: var(--jg-color-warning);
}
.summary-sub {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.summary-breakdown {
  margin-top: var(--jg-space-sm);
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}
.summary-breakdown-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}
.summary-breakdown-row > span {
  flex: 1 1 120px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.summary-breakdown-row > strong {
  flex-shrink: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.legacy-offset-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-md);
}
.filter-item {
  width: 220px;
}
.legacy-offset-error {
  margin-bottom: var(--jg-space-md);
}
.cell-primary {
  font-weight: 500;
  color: var(--jg-color-text-primary);
}
.cell-secondary {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.amount-cell {
  font-weight: 600;
  color: var(--jg-color-text-primary);
}
@media (max-width: 767px) {
  .legacy-offset-summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .filter-item {
    width: 100%;
  }
  .legacy-offset-mobile-list {
    display: grid;
    gap: var(--jg-space-md);
  }
}
</style>
