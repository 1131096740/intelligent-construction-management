<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import {
  CONTRACT_RELATIONSHIP_LABELS,
  type ContractRelationship,
  type ContractLedgerSection,
  type ContractRelationshipLedger,
  type ContractRelationshipLedgerRow
} from "@jiangkong/shared-domain";
import { useAuthStore } from "../auth/auth.store";
import type { PersonalTableSort } from "../app/personal-table-preferences";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../app/use-table-preferences";
import { fetchContractClassificationPreflight, fetchContractRelationshipLedger, exportContractRelationshipLedger } from "../api/contract-relationship-ledger.api";
import { fetchProjects, type ProjectOptionReadModel } from "../api/core-flow-read.api";
import { formatUnknownApiError } from "../api/error-message";
import { centsTextToYuanText, formatYuanDisplay } from "../lib/money";
import { formatBeijingDate, formatBeijingDateTime } from "../lib/date-display";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import JgFullscreenActionPage from "./JgFullscreenActionPage.vue";
import JgLedgerTable from "./JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "./jg-ledger-table.config";
import ContractBankVerificationPanel from "./ContractBankVerificationPanel.vue";
import UpwardReceiptMatchPanel from "./UpwardReceiptMatchPanel.vue";
import UpwardContractAmountPanel from "./UpwardContractAmountPanel.vue";
import ContractProxyExecutionPanel from "./ContractProxyExecutionPanel.vue";
import ContractFinancialBalances from "./ContractFinancialBalances.vue";
import ContractEconomicReviewPanel from "./ContractEconomicReviewPanel.vue";
import AffiliateCompanyContractPanel from "../pages/projects/components/AffiliateCompanyContractPanel.vue";
import AffiliateBusinessLedgerPanel from "../pages/projects/components/AffiliateBusinessLedgerPanel.vue";

const props = withDefaults(
  defineProps<{
    projectId?: string;
    initialSection?: ContractLedgerSection;
    embedded?: boolean;
    isSelfOperated?: boolean;
  }>(),
  { projectId: "", initialSection: "contracts", embedded: false, isSelfOperated: false }
);
const auth = useAuthStore();
const route=useRoute();
const routeSection=String(route.query.ledgerSection??"");
const section = ref<ContractLedgerSection>(["contracts","settlements","payments","receipts"].includes(routeSection)?routeSection as ContractLedgerSection:props.initialSection);
const selectedProject = ref(props.projectId||String(route.query.projectId??""));
const selectedCompany = ref("");
const exporting = ref(false);
const preflight=ref<Awaited<ReturnType<typeof fetchContractClassificationPreflight>>|null>(null),checking=ref(false);
let inspection = 0;
async function inspectHistory(){const current=++inspection;checking.value=true;error.value="";try{const result=await fetchContractClassificationPreflight(selectedProject.value);if(alive&&current===inspection)preflight.value=result;}catch(cause){if(alive&&current===inspection)error.value=formatUnknownApiError(cause,"预检失败");}finally{if(alive&&current===inspection)checking.value=false;}}
const asOf = ref(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" }));
const page = ref(1);
const relationship = ref<ContractRelationship | "">("");
const projects = ref<Array<{ label: string; value: string }>>([]);
const projectRecords = ref<ProjectOptionReadModel[]>([]);
const data = ref<ContractRelationshipLedger | null>(null);
const financialBalances = ref<{ refresh: () => Promise<void> } | null>(null);
const busy = ref(false);
const error = ref("");
const showHandling = ref(false);
const handling = ref<"outside" | "upward" | "upward_settlement">("outside");
let generation = 0;
let alive = true;
const effectiveSelfOperated = computed(() => {
  if (props.isSelfOperated) return true;
  if (!selectedProject.value) return false;
  return projectRecords.value.some(
    (project) => project.id === selectedProject.value && project.contractingMode === "self_operated"
  );
});
const canReadReceipts = computed(() => (auth.user?.roleKeys ?? []).some((role) => ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager", "project_manager", "super_admin"].includes(role)));
const canReadEconomicAndUpwardPanels = computed(() =>
  (auth.user?.roleKeys ?? []).some((role) =>
    [
      "contract_staff",
      "contract_director",
      "budget_staff",
      "budget_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "project_manager",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ].includes(role)
  )
);
const sections = computed(() => [
  { label: "合同承诺", value: "contracts" }, { label: "确认结算", value: "settlements" },
  { label: "实际付款", value: "payments" },
  ...(canReadReceipts.value ? [{ label: effectiveSelfOperated.value ? "业主收款" : "收款与拨款", value: "receipts" }] : [])
]);
const classes = computed(() => {
  const entries = Object.entries(CONTRACT_RELATIONSHIP_LABELS).filter(([value]) =>
    effectiveSelfOperated.value ? value !== "outside" && value !== "upward" : true
  );
  return [{ label: "全部分类（分别小计）", value: "" }, ...entries.map(([value, label]) => ({ value, label }))];
});

function resolveRelationshipLabel(row: RelationshipLedgerTableRow): string {
  const factType = typeof row.factType === "string" ? row.factType : "";
  if (factType === "owner_payment_to_company") {
    return CONTRACT_RELATIONSHIP_LABELS.owner;
  }
  return row.relationshipLabel;
}

type RelationshipLedgerTableRow = ContractRelationshipLedgerRow & Record<string, unknown>;

const RELATIONSHIP_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const relationshipColumns: JgLedgerColumnDefinition<RelationshipLedgerTableRow>[] = [
  { key: "relationshipLabel", label: "合同分类", defaultWidth: 164, minWidth: 140, cellRole: "short" },
  { key: "projectName", label: "项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "reference", label: "业务编号/期间", required: true, defaultWidth: 184, minWidth: 168, cellRole: "code", sortable: true },
  { key: "name", label: "业务名称", defaultWidth: 200, minWidth: 160, cellRole: "full-name" },
  { key: "signingParty", label: "签约/原债务主体", defaultWidth: 180, minWidth: 156, cellRole: "full-name" },
  { key: "counterparty", label: "相对方", defaultWidth: 180, minWidth: 156, cellRole: "full-name" },
  { key: "initiatorName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "amountCents", label: "本类金额（元）", defaultWidth: 164, minWidth: 156, align: "right", cellRole: "money", sortable: true },
  { key: "actualPayer", label: "实际付款方", defaultWidth: 180, minWidth: 156, cellRole: "full-name" },
  { key: "accountingEffect", label: "经营影响", defaultWidth: 240, minWidth: 180, cellRole: "summary" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "occurredAt", label: "发生/生效日期", defaultVisible: false, defaultWidth: 128, minWidth: 116, cellRole: "time", sortable: true },
  { key: "operation", label: "查看办理", required: true, fixed: "right", defaultWidth: 124, minWidth: 112, cellRole: "actions", resizable: false }
];

const relationshipTablePrefs = useTablePreferences<RelationshipLedgerTableRow>({
  pageId: "contract-relationship-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: relationshipColumns,
  defaultSort: RELATIONSHIP_DEFAULT_SORT
});

const RELATIONSHIP_SORT_COLUMN_TO_SERVER: Record<string, string> = {
  createdAt: "createdAt",
  occurredAt: "occurredAt",
  amountCents: "amount",
  reference: "reference",
  projectName: "project"
};

const activeServerSort = computed(() => {
  const current = relationshipTablePrefs.sort.value ?? RELATIONSHIP_DEFAULT_SORT;
  const serverField = RELATIONSHIP_SORT_COLUMN_TO_SERVER[current.key] ?? "createdAt";
  return `${serverField}:${current.direction}`;
});

const tableRows = computed<RelationshipLedgerTableRow[]>(
  () => (data.value?.rows ?? []) as RelationshipLedgerTableRow[]
);

const lastRelationshipSort = ref<PersonalTableSort | null>(
  relationshipTablePrefs.sort.value
    ? { ...relationshipTablePrefs.sort.value }
    : { ...RELATIONSHIP_DEFAULT_SORT }
);

watch(relationshipTablePrefs.storageKey, () => {
  lastRelationshipSort.value = relationshipTablePrefs.sort.value
    ? { ...relationshipTablePrefs.sort.value }
    : { ...RELATIONSHIP_DEFAULT_SORT };
});

function handleRelationshipSortChange() {
  const incoming = relationshipTablePrefs.sort.value;
  let resolved: PersonalTableSort;
  if (incoming) {
    resolved = { ...incoming };
  } else {
    const prev = lastRelationshipSort.value ?? RELATIONSHIP_DEFAULT_SORT;
    resolved =
      prev.key === RELATIONSHIP_DEFAULT_SORT.key && prev.direction === "desc"
        ? { key: RELATIONSHIP_DEFAULT_SORT.key, direction: "asc" }
        : { ...RELATIONSHIP_DEFAULT_SORT };
  }
  lastRelationshipSort.value = { ...resolved };
  if (
    relationshipTablePrefs.sort.value?.key !== resolved.key ||
    relationshipTablePrefs.sort.value?.direction !== resolved.direction
  ) {
    relationshipTablePrefs.setSort(resolved);
  }
  void load();
}

function handleRelationshipPreferencesReset() {
  lastRelationshipSort.value = { ...RELATIONSHIP_DEFAULT_SORT };
  void load();
}

function amount(value: string | null) { return value === null ? "未定/待确认金额" : centsTextToYuanText(value); }
function formatDisplayYuan(yuan: string | null | undefined, cents: string | null) {
  if (yuan !== null && yuan !== undefined && yuan.trim() !== "") {
    return formatYuanDisplay(yuan, { currencyPrefix: "" });
  }
  return amount(cents);
}
function formatDisplayYuanWithUnit(yuan: string | null | undefined, cents: string | null | undefined): string {
  const formatted = formatDisplayYuan(yuan, cents ?? null);
  return /^[+-]?[\d,]+(?:\.\d+)?$/u.test(formatted.trim()) ? `${formatted} 元` : formatted;
}
async function load() {
  const request = ++generation;
  data.value = null; error.value = ""; busy.value = true; page.value = 1;
  try {
    const result = await fetchContractRelationshipLedger({
      section: section.value,
      asOf: asOf.value,
      sort: activeServerSort.value,
      ...(selectedProject.value ? { projectId: selectedProject.value } : {}),
      ...(relationship.value ? { relationship: relationship.value } : {}),
      ...(selectedCompany.value ? { companyEntityId: selectedCompany.value } : {})
    });
    if (alive && generation === request) data.value = result;
  } catch (cause) {
    if (alive && generation === request) error.value = formatUnknownApiError(cause, "分类台账读取失败，请重试");
  } finally {
    if (alive && generation === request) {
      busy.value = false;
      await financialBalances.value?.refresh();
    }
  }
}
defineExpose({ refresh: load });
async function download() {
  exporting.value = true;
  try {
    const blob = await exportContractRelationshipLedger({
      section: section.value,
      asOf: asOf.value,
      sort: activeServerSort.value,
      projectId: selectedProject.value,
      relationship: relationship.value || undefined,
      companyEntityId: selectedCompany.value
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "签约关系分类台账.xlsx"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (cause) { error.value = formatUnknownApiError(cause, "分类台账导出失败"); }
  finally { exporting.value = false; }
}
function onPageChange(info: unknown) {
  const current = typeof info === "object" && info !== null && "current" in info
    ? Number((info as { current?: unknown }).current)
    : 1;
  page.value = Number.isFinite(current) && current > 0 ? current : 1;
}
function handle(type: "outside" | "upward" | "upward_settlement") {
  if (effectiveSelfOperated.value) return;
  handling.value = type;
  showHandling.value = true;
}
watch(() => props.projectId, (id) => { selectedProject.value = id; showHandling.value = false; });
watch(effectiveSelfOperated, (selfOperated) => {
  if (selfOperated) {
    showHandling.value = false;
    if (relationship.value === "outside" || relationship.value === "upward") {
      relationship.value = "";
    }
  }
});
watch([selectedProject, section, relationship, selectedCompany, asOf], () => { inspection++; checking.value=false; preflight.value=null; showHandling.value = false; void load(); });
onMounted(async () => {
  await load();
  if (!effectiveSelfOperated.value && selectedProject.value && (route.query.contractHandling === "outside" || route.query.contractHandling === "upward")) {
    handle(route.query.contractHandling);
  }
  if (!props.projectId) try {
    const result = await fetchProjects();
    if (alive) {
      projectRecords.value = result;
      projects.value = result.map((p) => ({ label: p.name, value: p.id }));
    }
  } catch (cause) { if (alive) error.value = formatUnknownApiError(cause, "项目范围读取失败，请刷新"); }
});
onBeforeUnmount(() => { alive = false; generation += 1; });
</script>

<template>
  <section
    class="relationship-ledger"
    :class="{ 'relationship-ledger--embedded': embedded }"
    aria-label="签约关系分类台账"
  >
    <header
      v-if="!embedded"
      class="relationship-ledger__head"
    >
      <h2>签约关系分类台账</h2>
    </header>
    <h2
      v-else
      class="sr-only"
    >
      签约关系分类台账
    </h2>
    <div class="relationship-ledger__filters">
      <t-select
        v-if="!props.projectId"
        v-model="selectedProject"
        aria-label="分类台账所属项目"
        :options="[{ label: '全部授权项目', value: '' }, ...projects]"
      />
      <t-select
        v-model="section"
        aria-label="分类台账种类"
        :options="sections"
      />
      <t-select
        v-model="relationship"
        aria-label="合同分类筛选"
        :options="classes"
      />
      <t-select
        v-model="selectedCompany"
        aria-label="我方公司分账筛选"
        :options="[{ label: effectiveSelfOperated ? '全部我方公司' : '全部我方公司及施工企业', value: '' }, ...(data?.companies ?? []).map((c) => ({ label: c.name, value: c.id }))]"
      />
      <t-date-picker
        v-model="asOf"
        aria-label="统计基准日"
        :allow-input="false"
      />
      <div class="relationship-ledger__filter-actions">
        <t-button
          variant="outline"
          size="small"
          :loading="exporting"
          :disabled="busy || !data"
          @click="download"
        >
          导出当前分类范围
        </t-button>
      </div>
    </div>
    <UpwardReceiptMatchPanel
      v-if="selectedProject && !effectiveSelfOperated && section==='receipts' && (auth.user?.roleKeys??[]).some(r=>['finance_staff','finance_accountant','finance_director'].includes(r))"
      :project-id="selectedProject"
      @changed="load"
    />
    <ContractBankVerificationPanel
      v-if="selectedProject && (auth.user?.roleKeys??[]).some(r=>['finance_staff','finance_accountant','finance_director'].includes(r))"
      :project-id="selectedProject"
      @changed="load"
    />
    <ContractProxyExecutionPanel
      v-if="selectedProject && (auth.user?.roleKeys ?? []).some(role=>['finance_accountant','finance_director'].includes(role))"
      :project-id="selectedProject"
      @changed="load"
    />
    <ContractFinancialBalances
      v-if="canReadReceipts"
      ref="financialBalances"
      :project-id="selectedProject"
      :company-entity-id="selectedCompany"
      :as-of="asOf"
    />
    <section
      v-if="selectedProject && (auth.user?.roleKeys??[]).some(role=>['contract_director','budget_director','finance_director','project_manager','chairman','general_manager','deputy_general_manager'].includes(role))"
      aria-label="历史口径只读预检"
    >
      <t-button
        variant="outline"
        :loading="checking"
        @click="inspectHistory"
      >
        历史口径只读预检
      </t-button>
      <template v-if="preflight">
        <p>{{ preflight.notice }}</p><p>已检经营事实 {{ preflight.checkedFacts }} 条；尚未形成经营事实的正式来源 {{ preflight.unprojectedFormalSources }} 条；缺相对方档案 {{ preflight.unclassifiedExternalDocuments }} 份；待专业复核 {{ preflight.pendingEconomicReviews }} 项。</p><article
          v-for="(item,index) in preflight.differences"
          :key="index"
        >
          <strong>{{ item.relationship }} · {{ item.reference }} · {{ item.status }}</strong><p>原金额 {{ formatDisplayYuanWithUnit(item.beforeAmountYuan, item.beforeAmountCents) }}；候选口径 {{ formatDisplayYuanWithUnit(item.afterAmountYuan, item.afterAmountCents) }}。{{ item.reason }}</p>
        </article>
      </template>
    </section>
    <UpwardContractAmountPanel
      v-if="selectedProject && !effectiveSelfOperated && section==='contracts' && canReadEconomicAndUpwardPanels"
      :project-id="selectedProject"
      @changed="load"
    />
    <ContractEconomicReviewPanel
      v-if="selectedProject && section === 'contracts' && canReadEconomicAndUpwardPanels"
      :project-id="selectedProject"
      @changed="load"
    />
    <div
      v-if="selectedProject"
      class="relationship-ledger__actions"
    >
      <t-button
        v-if="!effectiveSelfOperated"
        variant="outline"
        @click="handle('outside')"
      >
        表外合同、结算及付款办理
      </t-button>
      <t-button
        v-if="!effectiveSelfOperated"
        variant="outline"
        @click="handle('upward')"
      >
        对上合同登记与核对
      </t-button>
      <t-button
        v-if="!effectiveSelfOperated"
        variant="outline"
        @click="handle('upward_settlement')"
      >
        对上结算办理
      </t-button>
      <JgBusinessRecordLink
        :to="{ path: '/合同工作台/新建', query: { projectId: selectedProject } }"
        appearance="button-text"
        label="表内合同办理"
      />
    </div>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <template v-if="data">
      <p>{{ data.notice }}</p>
      <p>统计基准日：{{ data.asOf }} · 读取时间：{{ formatBeijingDateTime(data.readAt, { seconds: true }) }} · 金额单位：元</p>
      <div class="relationship-ledger__totals">
        <div
          v-for="total in data.totals"
          :key="total.relationship"
        >
          <strong>{{ total.label }}</strong>
          <span class="jg-money">{{ formatDisplayYuanWithUnit(total.knownAmountYuan, total.knownAmountCents) }} · {{ total.count }} 条</span>
          <span v-if="total.unknownAmountCount">另有 {{ total.unknownAmountCount }} 条未定/待确认金额</span>
        </div>
      </div>
      <JgLedgerTable
        class="relationship-ledger__desktop"
        :data="tableRows"
        :preferences="relationshipTablePrefs"
        row-key="id"
        size="small"
        table-width-mode="wide"
        :header-affixed-top="false"
        :loading="busy"
        :pagination="{ current: page, pageSize: 10, total: tableRows.length }"
        @page-change="onPageChange"
        @sort-change="handleRelationshipSortChange"
        @reset-preferences="handleRelationshipPreferencesReset"
      >
        <template #relationshipLabel="{ row }">
          {{ resolveRelationshipLabel(row) }}
        </template>
        <template #reference="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            :label="row.reference || '—'"
            mono
          />
        </template>
        <template #initiatorName="{ row }">
          {{ row.initiatorName || "—" }}
        </template>
        <template #amountCents="{ row }">
          <span class="jg-money">{{ formatDisplayYuan(row.amountYuan, row.amountCents) }}</span>
          <small v-if="row.documentAmountCents">（原文书 {{ amount(row.documentAmountCents) }} 元）</small>
        </template>
        <template #actualPayer="{ row }">
          {{ row.actualPayer ?? "不适用" }}
        </template>
        <template #accountingEffect="{ row }">
          <JgLedgerSummaryCell :text="row.accountingEffect" />
        </template>
        <template #createdAt="{ row }">
          {{ formatBeijingDateTime(row.createdAt) }}
        </template>
        <template #occurredAt="{ row }">
          {{ formatBeijingDate(row.occurredAt) }}
        </template>
        <template #operation="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            size="small"
            label="原业务办理"
          />
        </template>
      </JgLedgerTable>
      <div class="relationship-ledger__mobile">
        <article
          v-for="row in data.rows.slice((page - 1) * 10, page * 10)"
          :key="row.id"
        >
          <strong>{{ resolveRelationshipLabel(row as RelationshipLedgerTableRow) }} · {{ row.statusLabel }}</strong>
          <p>{{ row.projectName }} · {{ row.reference }}</p>
          <p v-if="row.name">
            业务名称：{{ row.name }}
          </p>
          <p>签约/原债务主体：{{ row.signingParty }}<br>相对方：{{ row.counterparty }}</p>
          <p v-if="row.initiatorName">
            经办人：{{ row.initiatorName }}
          </p>
          <p v-if="row.createdAt">
            创建时间：{{ formatBeijingDateTime(row.createdAt) }}
          </p>
          <p>{{ row.amountLabel }}：<span class="jg-money">{{ formatDisplayYuanWithUnit(row.amountYuan, row.amountCents) }}</span></p>
          <p v-if="row.documentAmountCents">
            原文书金额：{{ amount(row.documentAmountCents) }} 元
          </p>
          <p v-if="row.actualPayer">
            实际付款方：{{ row.actualPayer }}
          </p>
          <p>{{ row.accountingEffect }}</p>
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            label="查看原业务"
          />
        </article>
        <t-pagination
          v-model:current="page"
          :page-size="10"
          :total="data.rows.length"
          :show-page-size="false"
          size="small"
        />
      </div>
      <p v-if="!data.rows.length">
        当前授权范围及筛选条件下没有已确认记录；不代表全部历史资料已接管。
      </p>
    </template>
    <JgFullscreenActionPage
      v-model:visible="showHandling"
      :title="`${handling === 'outside' ? '表外' : '对上'}${route.query.entryMode === 'takeover' ? '合同历史接管' : '业务办理'}`"
      back-label="返回合同关系台账"
      wide
    >
      <AffiliateCompanyContractPanel
        v-if="showHandling && handling === 'upward'"
        :project-id="selectedProject"
      />
      <AffiliateBusinessLedgerPanel
        v-if="showHandling && handling !== 'upward'"
        :project-id="selectedProject"
        :start-with-upward-settlement="handling === 'upward_settlement'"
      />
    </JgFullscreenActionPage>
  </section>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}
.relationship-ledger {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  margin-block: var(--jg-space-md);
  min-width: 0;
}
.relationship-ledger--embedded {
  margin-block: 0;
  border: 0;
  border-radius: 0;
}
.relationship-ledger__head {
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.relationship-ledger h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}
.relationship-ledger p {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.relationship-ledger__filters,
.relationship-ledger__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.relationship-ledger__filter-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  margin-inline-start: auto;
}
.relationship-ledger__filters > :deep(.t-select__wrap),
.relationship-ledger__filters > :deep(.t-date-picker) { width: 200px; max-width: 100%; min-width: 0; }
.relationship-ledger__totals {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  overflow: hidden;
  background: var(--jg-color-bg-muted);
}
.relationship-ledger__totals > div {
  display: grid;
  gap: 4px;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
  font-variant-numeric: tabular-nums;
}
.relationship-ledger__totals > div:last-child { border-right: 0; }
.relationship-ledger__totals strong { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); font-weight: var(--jg-font-weight-medium); }
.relationship-ledger__totals span { font-size: var(--jg-font-size-body); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.relationship-ledger :deep(.t-table) { max-width: 100%; overflow-x: auto; }
.relationship-ledger :deep(.t-table th) { background: var(--jg-color-bg-muted); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-secondary); }
.relationship-ledger :deep(.t-table td) { font-size: var(--jg-font-size-body); font-variant-numeric: tabular-nums; }
.relationship-ledger__mobile { display: none; }
@media (max-width: 767px) {
  .relationship-ledger { box-sizing: border-box; width: 100%; overflow-wrap: anywhere; }
  .relationship-ledger__filter-actions { margin-inline-start: 0; width: 100%; }
  .relationship-ledger__totals { grid-template-columns: 1fr; }
  .relationship-ledger__totals > div { border-right: 0; border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); }
  .relationship-ledger__totals > div:last-child { border-bottom: 0; }
  .relationship-ledger__actions :deep(.t-button) { max-width: 100%; height: auto; min-height: 44px; white-space: normal; }
  .relationship-ledger__desktop { display: none; }
  .relationship-ledger__mobile { display: block; }
  .relationship-ledger__mobile article { border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); padding-block: var(--jg-space-sm); overflow-wrap: anywhere; }
  .relationship-ledger__filters > :deep(.t-select__wrap),
  .relationship-ledger__filters > :deep(.t-date-picker) { width: 100%; }
}
</style>
