<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import {
  COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS,
  fetchCompanyPoolReceipts,
  type CompanyPoolReceiptCategory,
  type CompanyPoolReceiptRecord
} from "../../api/company-pool-receipt.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { FundAccount } from "../../api/fund-account.api";
import type {
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "../../api/fund-account-advance.api";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const props = defineProps<{
  accounts: FundAccount[];
  canOperate?: boolean;
}>();

const router = useRouter();
const loading = ref(false);
const error = ref("");
const records = ref<CompanyPoolReceiptRecord[]>([]);

const filters = reactive({
  scopeKey: "",
  status: "" as FundReceiptStatus | "",
  openingTreatment: "" as FundReceiptOpeningTreatment | "",
  receiptCategory: "" as CompanyPoolReceiptCategory | "",
  includeReversed: true
});

const canCreate = computed(() =>
  props.accounts.some((account) => account.canRegisterAdvance)
);

const accountOptions = computed(() => [
  { label: "全部资金账户", value: "" },
  ...props.accounts.map((acc) => ({ label: acc.name, value: acc.scopeKey }))
]);

const categoryOptions = [
  { label: "全部收款类别", value: "" },
  ...COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS
];

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "待财务主管复核", value: "pending_review" },
  { label: "已退回待修改", value: "returned" },
  { label: "已生效", value: "confirmed" },
  { label: "已冲销", value: "reversed" },
  { label: "已作废放弃", value: "cancelled" }
];

function statusTheme(status: FundReceiptStatus) {
  if (status === "confirmed") return "success" as const;
  if (status === "pending_review") return "warning" as const;
  if (status === "returned" || status === "reversed") return "danger" as const;
  return "default" as const;
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const res = await fetchCompanyPoolReceipts({
      scopeKey: filters.scopeKey || undefined,
      status: filters.status || undefined,
      openingTreatment: filters.openingTreatment || undefined,
      receiptCategory: filters.receiptCategory || undefined,
      includeReversed: filters.includeReversed
    });
    records.value = res.items;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "统筹资金入账台账读取失败");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  void router.push("/资金账户/统筹资金入账/新建");
}

function openDetail(id: string) {
  void router.push(`/资金账户/统筹资金入账/${encodeURIComponent(id)}`);
}

defineExpose({ reload: load });

onMounted(() => {
  void load();
});
</script>

<template>
  <section class="pool-receipts-panel">
    <div class="panel-toolbar">
      <div class="panel-filters">
        <t-select
          v-model="filters.scopeKey"
          :options="accountOptions"
          aria-label="按收款账户筛选"
          class="filter-select"
          @change="load"
        />
        <t-select
          v-model="filters.receiptCategory"
          :options="categoryOptions"
          aria-label="按入账分类筛选"
          class="filter-select"
          @change="load"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          aria-label="按单据状态筛选"
          class="filter-select"
          @change="load"
        />
        <t-checkbox v-model="filters.includeReversed" @change="load">
          包含已冲销
        </t-checkbox>
      </div>
      <div class="panel-actions">
        <t-button
          v-if="canCreate"
          theme="primary"
          data-testid="company-pool-panel-create-btn"
          @click="openCreate"
        >
          老项目回款 / 统筹资金入账
        </t-button>
        <t-tooltip
          v-else-if="props.canOperate"
          content="请先在「账户总览与期初」完成账户期初余额登记并核验后，再新建统筹资金入账"
        >
          <span tabindex="0">
            <t-button
              theme="primary"
              disabled
              data-testid="company-pool-panel-create-btn"
            >
              老项目回款 / 统筹资金入账
            </t-button>
          </span>
        </t-tooltip>
      </div>
    </div>

    <t-alert
      v-if="props.canOperate && !canCreate"
      theme="info"
      message="当前账户尚未完成期初余额登记与核验，请先在「账户总览与期初」完成核验后，再新建统筹资金入账。"
      class="panel-alert"
    />

    <t-alert v-if="error" theme="error" :message="error" class="panel-alert" />

    <t-loading :loading="loading">
      <div class="jg-table-region">
        <t-table
          :data="records"
          row-key="id"
          :bordered="true"
          :hover="true"
          :columns="[
            { colKey: 'code', title: '单号 / 到账日', width: 170 },
            { colKey: 'accountName', title: '入账账户 / 口径', minWidth: 180 },
            { colKey: 'receiptCategoryLabel', title: '类别 / 来源说明', minWidth: 210 },
            { colKey: 'payerName', title: '付款方', minWidth: 150 },
            { colKey: 'amountYuan', title: '金额（元）', width: 145, align: 'right' },
            { colKey: 'status', title: '状态', width: 130 },
            { colKey: 'actions', title: '操作', width: 100 }
          ]"
        >
          <template #code="{ row }">
            <div class="cell-primary">{{ row.code }}</div>
            <div class="cell-secondary">{{ row.receivedOn }}</div>
          </template>
          <template #accountName="{ row }">
            <div class="cell-primary">{{ row.accountName }}</div>
            <div class="cell-secondary">{{ row.openingTreatmentLabel }}</div>
          </template>
          <template #receiptCategoryLabel="{ row }">
            <div class="cell-primary">{{ row.receiptCategoryLabel }}</div>
            <div class="cell-secondary">{{ row.sourceLabel }}</div>
          </template>
          <template #amountYuan="{ row }">
            <span class="amount-cell">{{ formatLedgerMoney(row.amountYuan) }}</span>
          </template>
          <template #status="{ row }">
            <t-tag :theme="statusTheme(row.status)" variant="light">
              {{ row.statusLabel }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <t-button size="small" variant="text" theme="primary" @click="openDetail(row.id)">
              查看详情
            </t-button>
          </template>
        </t-table>
      </div>
    </t-loading>
  </section>
</template>

<style scoped>
.pool-receipts-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.pool-receipts-panel :deep(.t-loading__parent) {
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.pool-receipts-panel .jg-table-region {
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.panel-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.panel-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.filter-select {
  width: 190px;
}
.panel-actions {
  display: flex;
  gap: var(--jg-space-sm);
}
.panel-alert {
  margin-bottom: var(--jg-space-sm);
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
</style>
