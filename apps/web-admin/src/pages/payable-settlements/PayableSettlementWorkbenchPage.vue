<script setup lang="ts">
import { useRouter } from "vue-router";
import { computed, onMounted, ref } from "vue";

import { formatUnknownApiError } from "../../api/error-message";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { centsTextToYuanText } from "../../lib/money";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { usePersonnelMobile } from "../organization/use-personnel-mobile";
import {
  fetchInterEntityRelationships,
  fetchPayableSettlementCapabilities,
  fetchPayableSettlementWorkbench,
  fetchWagePayableCases,
  type PayableSettlementCapabilities,
  type PayableSettlementWorkbenchItem,
  type InterEntityRelationshipReadModel,
  type WagePayableCaseOption
} from "../../api/payable-settlement.api";

const emptyCapabilities: PayableSettlementCapabilities = {
  read: false,
  allocate: false,
  submit: false,
  confirm: false,
  return: false,
  returnRelationship: false
};

const router = useRouter();
const loading = ref(false);
const errorMessage = ref("");
const capabilities = ref<PayableSettlementCapabilities>({ ...emptyCapabilities });
const wageCases = ref<WagePayableCaseOption[]>([]);
const workbench = ref<PayableSettlementWorkbenchItem[]>([]);
const interEntityRelationships = ref<InterEntityRelationshipReadModel[]>([]);
const mobile = usePersonnelMobile();
const relationshipDescription = "实际付款主体与原债务主体不一致时，系统只记录实际付款主体对原债务主体的等额往来；归还不会改写工资应付或付款事实。";
type MobileHistoryRecord = {
  id: string;
  title: string;
  status: string;
  facts: Array<{ label: string; value: string }>;
  returnRelationshipId?: string;
};

const mobilePanels = computed<Array<{ title: string; empty: string; description?: string; records: MobileHistoryRecord[] }>>(() => [
  {
    title: "历史工资应付",
    empty: "暂无历史工资应付",
    records: wageCases.value.map(row => ({
      id: row.payableRef,
      title: row.displayLabel,
      status: row.statusLabel,
      facts: [
        { label: "债务主体", value: row.debtorCompanyLabel },
        { label: "剩余金额（元）", value: formatCents(row.remainingAmountCents) }
      ]
    }))
  },
  {
    title: "历史核销案件",
    empty: "暂无核销案件",
    records: workbench.value.map(row => ({
      id: row.settlementCaseId,
      title: row.statusLabel,
      status: "",
      facts: [
        { label: "已分配金额（元）", value: formatCents(row.allocatedAmountCents) },
        { label: "更新时间", value: formatDate(row.updatedAt) }
      ]
    }))
  },
  {
    title: "跨主体代付往来",
    empty: "暂无跨主体代付往来",
    description: relationshipDescription,
    records: interEntityRelationships.value.map(row => ({
      id: row.relationshipEntryId,
      title: row.creditorLabel,
      status: row.statusLabel,
      facts: [
        { label: "原债务主体", value: row.debtorLabel },
        { label: "批准付款主体", value: row.approvedPayerLabel },
        { label: "代付金额（元）", value: formatCents(row.amountCents) },
        { label: "未结余额（元）", value: formatCents(row.remainingAmountCents) }
      ],
      returnRelationshipId: canReturnRelationship(row) ? row.relationshipEntryId : undefined
    }))
  }
]);

const overSettledCases = computed(() => wageCases.value.filter(
  (item) => item.status === "over_settled_reconciliation_required"
));
const wageHistoryColumns = [
  { colKey: "displayLabel", title: "工资应付", minWidth: 230 },
  { colKey: "debtorCompanyLabel", title: "债务主体", minWidth: 150 },
  { colKey: "statusLabel", title: "状态", width: 140 },
  { colKey: "remainingAmountCents", title: "剩余金额（元）", width: 150 }
];
const workbenchColumns = [
  { colKey: "statusLabel", title: "状态", width: 120 },
  { colKey: "allocatedAmountCents", title: "已分配金额（元）", width: 170 },
  { colKey: "updatedAt", title: "更新时间", minWidth: 190 }
];
const relationshipColumns = [
  { colKey: "debtorLabel", title: "原债务主体", minWidth: 170 },
  { colKey: "approvedPayerLabel", title: "批准付款主体", minWidth: 170 },
  { colKey: "creditorLabel", title: "实际付款主体", minWidth: 170 },
  { colKey: "amountCents", title: "代付金额（元）", width: 150 },
  { colKey: "remainingAmountCents", title: "未结余额（元）", width: 150 },
  { colKey: "statusLabel", title: "往来状态", width: 110 },
  { colKey: "actions", title: "操作", width: 110 }
];

onMounted(loadInitial);

async function loadInitial() {
  loading.value = true;
  errorMessage.value = "";
  try {
    const [serverCapabilities, cases, rows, relationships] = await Promise.all([
      fetchPayableSettlementCapabilities(),
      fetchWagePayableCases(),
      fetchPayableSettlementWorkbench(),
      fetchInterEntityRelationships()
    ]);
    capabilities.value = serverCapabilities;
    wageCases.value = cases;
    workbench.value = rows;
    interEntityRelationships.value = relationships;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "加载历史工资应付核销失败");
  } finally {
    loading.value = false;
  }
}

function canReturnRelationship(row: InterEntityRelationshipReadModel) {
  return row.status === "open" && capabilities.value.returnRelationship;
}

function requestRelationshipReturn(relationshipId: string) {
  openRouteInNewTab(router, {
    path: "/公司互转台账",
    query: { originalInterEntityRelationshipId: relationshipId }
  });
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatCents(value: string) {
  try {
    return centsTextToYuanText(value);
  } catch {
    return "金额待核对";
  }
}
</script>

<template>
  <JgWorkbenchShell
    title="历史工资应付核销"
    description="工资应付核销已停止办理，历史案件、核销记录和余额可查询。"
  >
    <template #actions>
      <t-button variant="outline" :loading="loading" @click="loadInitial">刷新</t-button>
    </template>

    <div class="payable-settlement-panels">
      <t-alert v-if="errorMessage" theme="error" title="暂时无法加载" :message="errorMessage" />
      <t-alert
        v-if="overSettledCases.length"
        theme="warning"
        title="超额核销待核对"
        :message="`${overSettledCases.length} 条工资应付的有效金额低于已确认核销额，已停止新增核销，请先完成核对。`"
      />

      <template v-if="!mobile">
        <t-card class="jg-table-region" title="历史工资应付">
          <t-table
            row-key="payableRef"
            :columns="wageHistoryColumns"
            :data="wageCases"
            :loading="loading"
            empty="暂无历史工资应付"
          >
            <template #remainingAmountCents="{ row }">{{ formatCents(row.remainingAmountCents) }}</template>
          </t-table>
        </t-card>

        <t-card class="jg-table-region" title="历史核销案件">
          <t-table
            row-key="settlementCaseId"
            :columns="workbenchColumns"
            :data="workbench"
            :loading="loading"
            empty="暂无核销案件"
          >
            <template #updatedAt="{ row }">{{ formatDate(row.updatedAt) }}</template>
            <template #allocatedAmountCents="{ row }">{{ formatCents(row.allocatedAmountCents) }}</template>
          </t-table>
        </t-card>

        <t-card class="jg-table-region" title="跨主体代付往来">
          <t-alert
            theme="info"
            title="独立往来事实"
            :message="relationshipDescription"
          />
          <t-table
            row-key="relationshipEntryId"
            :columns="relationshipColumns"
            :data="interEntityRelationships"
            :loading="loading"
            :scroll="{ x: 1030 }"
            empty="暂无跨主体代付往来"
          >
            <template #amountCents="{ row }">{{ formatCents(row.amountCents) }}</template>
            <template #remainingAmountCents="{ row }">{{ formatCents(row.remainingAmountCents) }}</template>
            <template #actions="{ row }">
              <JgBusinessRecordLink
                v-if="canReturnRelationship(row)"
                :to="{ path: '/公司互转台账', query: { originalInterEntityRelationshipId: row.relationshipEntryId } }"
                label="追加归还"
              />
              <span v-else>—</span>
            </template>
          </t-table>
        </t-card>
      </template>
      <template v-else>
        <t-card v-for="panel in mobilePanels" :key="panel.title" :title="panel.title">
          <div class="mobile-history-records" :aria-busy="loading">
            <t-alert
              v-if="panel.description"
              theme="info"
              title="独立往来事实"
              :message="panel.description"
            />
            <p v-if="loading" role="status">正在读取记录…</p>
            <t-empty v-else-if="!panel.records.length" :title="panel.empty" />
            <article v-for="record in panel.records" :key="record.id" class="mobile-history-record">
              <header>
                <h3>{{ record.title }}</h3>
                <t-tag v-if="record.status" variant="light">{{ record.status }}</t-tag>
              </header>
              <dl>
                <div v-for="fact in record.facts" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div>
              </dl>
              <t-button
                v-if="record.returnRelationshipId"
                variant="outline"
                @click="requestRelationshipReturn(record.returnRelationshipId)"
              >
                追加归还
              </t-button>
            </article>
          </div>
        </t-card>
      </template>
    </div>
  </JgWorkbenchShell>
</template>

<style scoped>
.payable-settlement-panels {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.mobile-history-records {
  display: grid;
  gap: var(--jg-space-md);
}

.mobile-history-record {
  min-width: 0;
  overflow-wrap: anywhere;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-md);
}

.mobile-history-record header {
  align-items: flex-start;
  display: flex;
  gap: var(--jg-space-sm);
  justify-content: space-between;
}

.mobile-history-record h3,
.mobile-history-record dd {
  margin: 0;
}

.mobile-history-record dl {
  display: grid;
  gap: var(--jg-space-xs);
  margin: var(--jg-space-sm) 0;
}

.mobile-history-record dl div {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: var(--jg-space-sm);
}

.mobile-history-record dt {
  color: var(--jg-color-text-secondary);
}

</style>
