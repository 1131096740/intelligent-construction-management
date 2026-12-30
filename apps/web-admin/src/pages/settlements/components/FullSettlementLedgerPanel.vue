<template>
  <section
    class="full-settlement-ledger"
    aria-label="全口径已确认结算台账"
  >
    <JgPageHeader title="结算台账">
      <template
        v-if="canExportLedger"
        #actions
      >
        <t-button
          variant="outline"
          size="medium"
          :disabled="loading || Boolean(loadError)"
          :loading="exporting"
          data-testid="settlement-ledger-export-btn"
          @click="exportFilteredLedger"
        >
          导出当前筛选
        </t-button>
      </template>
    </JgPageHeader>

    <div
      class="jg-scope-cross-bar"
      role="status"
      data-testid="settlement-ledger-cross-link-bar"
    >
      <span class="jg-scope-cross-bar__text">
        本台账仅统计已确认生效的正式结算（共 {{ effectiveTotalDisplay }} 笔，含历史接管期初、已签结算与正负冲减，不含草稿与待复核）；当前范围内另有 {{ inProgressTotalDisplay }} 笔结算正在复核办理中
      </span>
      <JgBusinessRecordLink
        :to="workbenchInProgressRoute"
        size="small"
        label="前往结算工作台跟进 →"
        :new-tab="false"
        data-testid="settlement-ledger-cross-workbench-link"
      />
    </div>

    <t-alert
      v-if="isSelectedProjectSelfOperated"
      theme="info"
      :close="false"
      message="当前所选项目为我方自营总包项目，仅包含表内下游结算与业主收入结算，无表外/对上结算。"
    />

    <div
      class="full-settlement-ledger__subtotals"
      :class="{ 'full-settlement-ledger__subtotals--two': isSelectedProjectSelfOperated }"
      role="group"
      aria-label="4 类结算独立分口径小计"
    >
      <t-button
        v-for="card in subtotalCards"
        :key="card.key"
        variant="outline"
        class="subtotal-card jg-subtotal-card"
        :class="{ 'is-active': filters.relationship === card.key }"
        :aria-pressed="filters.relationship === card.key"
        :data-subtotal-category="card.key"
        @click="toggleCategoryCard(card.key)"
      >
        <span class="subtotal-card__body">
          <span class="subtotal-card__head">
            <span class="subtotal-card__title">
              <span>{{ card.titleMain }}</span>
              <span
                v-if="card.titleScope"
                class="subtotal-card__scope"
              >{{ card.titleScope }}</span>
            </span>
            <JgStatusTag
              class="subtotal-card__tag"
              :label="card.shortLabel"
              :tone="card.theme"
              size="small"
              :dot="false"
            />
          </span>
          <strong class="subtotal-card__value">{{ card.count }} 笔</strong>
          <span class="subtotal-card__meta">
            {{ card.amountPrefix }} {{ card.amountText }}
          </span>
          <span
            class="subtotal-card__note"
            :class="{ 'subtotal-card__note--unknown': card.unknownCount > 0 }"
          >
            {{ card.unknownCount > 0 ? `另含 ${card.unknownCount} 笔金额待确定（不计作 ¥0.00）` : card.boundaryNote }}
          </span>
        </span>
      </t-button>
    </div>

    <t-alert
      v-if="unclassifiedCount > 0"
      theme="warning"
      :close="false"
      data-testid="settlement-ledger-unclassified-alert"
      :message="`另有 ${unclassifiedCount} 笔「待确认分类」结算未归入上述四类，点击筛选核对`"
    >
      <template #operation>
        <t-button
          size="small"
          variant="text"
          theme="primary"
          data-testid="settlement-ledger-unclassified-btn"
          @click="toggleUnclassifiedFilter"
        >
          {{ filters.relationship === "unclassified" ? "取消筛选" : "点击筛选核对" }}
        </t-button>
      </template>
    </t-alert>

    <section
      class="jg-ledger-card"
      aria-labelledby="full-settlement-ledger-title"
    >
      <div class="jg-ledger-card__tabs full-settlement-ledger__head">
        <h2 id="full-settlement-ledger-title">
          已确认结算台账
          <JgBusinessHelp
            title="全口径结算口径说明"
            text="全口径结算台账汇集当前授权范围内全部已确认/已生效结算（含历史接管期初、已签结算登记、表外/对上/业主补录结算、业主收入结算及旧系统结算），不含草稿与待复核单据；4 类签约关系分别独立小计，绝不跨关系混加，导出 Excel 亦不跨关系求和。"
          />
        </h2>
        <span class="full-settlement-ledger__count">
          {{ loadError ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}
        </span>
      </div>

      <JgFilterBar
        v-model:keyword="filters.keyword"
        v-model:expanded="showMoreFilters"
        title="全口径结算台账筛选"
        filter-mode="server"
        keyword-placeholder="搜索结算编号、合同、项目或甲乙方"
        keyword-aria-label="搜索结算编号、合同、项目或甲乙方"
        :active-filter-count="activeAdvancedFilterCount"
        :mobile-active-filter-count="activeMobileFilterCount"
        :has-active-filters="hasActiveFilters"
        :show-search-button="!isCompact"
        :loading="loading"
        :mobile-drawer="true"
        :mobile-result-count="displayedRows.length"
        embedded
        @search="loadLedger"
        @reset="resetFilters"
      >
        <label class="filter-field filter-field--select">
          <span class="sr-only">签约关系</span>
          <t-select
            v-model="filters.relationship"
            :options="categoryOptions"
            placeholder="全部签约关系"
            aria-label="按签约关系筛选"
          />
        </label>
        <label class="filter-field filter-field--select">
          <span class="sr-only">结算来源</span>
          <t-select
            v-model="filters.sourceMode"
            :options="sourceModeOptions"
            placeholder="全部结算来源"
            aria-label="按结算来源筛选"
            @change="loadLedger"
          />
        </label>
        <label class="filter-field filter-field--select">
          <span class="sr-only">所属项目</span>
          <t-select
            v-model="filters.projectId"
            :options="projectOptions"
            filterable
            clearable
            placeholder="全部项目"
            aria-label="按所属项目筛选"
            @change="loadLedger"
          />
        </label>
        <template #advanced>
          <label class="filter-field">
            <span>我方公司分账</span>
            <t-select
              v-model="filters.companyEntityId"
              :options="companyEntityOptions"
              filterable
              clearable
              placeholder="全部我方公司"
              aria-label="按我方公司分账筛选"
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>统计基准日（可选）</span>
            <t-date-picker
              v-model="filters.asOf"
              value-type="YYYY-MM-DD"
              placeholder="默认查全部已确认"
              aria-label="选择统计基准日"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="filters.dateFrom"
              value-type="YYYY-MM-DD"
              aria-label="筛选开始日期"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="filters.dateTo"
              value-type="YYYY-MM-DD"
              aria-label="筛选结束日期"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>排序</span>
            <t-select
              v-model="filters.sort"
              :options="sortOptions"
              aria-label="选择排序方式"
              @change="handleSortFilterChange"
            />
          </label>
        </template>
      </JgFilterBar>

      <BusinessFeedback
        v-if="loadError"
        class="data-feedback"
        state="error"
        title="全口径结算台账读取失败"
        :description="loadError"
        action-label="重新加载"
        @action="loadLedger"
      />

      <template v-else>
        <div
          v-if="!isCompact"
          class="jg-ledger-card__table"
        >
          <JgLedgerTable
            v-if="loading || displayedRows.length"
            scroll-mode="viewport"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :data="displayedRows"
            :preferences="tablePrefs"
            :loading="loading"
            :loading-props="{ delay: 200 }"
            empty-cell-text="—"
            @sort-change="handleTableSortChange"
            @reset-preferences="handleTablePreferencesReset"
          >
            <template #toolbar-left>
              <span class="full-settlement-ledger__count">
                当前显示 {{ displayedRows.length }} 条已确认结算
              </span>
            </template>
            <template #relationship="{ row }">
              <JgStatusTag
                :label="relationshipShortLabel(row.relationship)"
                :tone="relationshipTheme(row.relationship)"
                size="small"
                :dot="false"
              />
            </template>
            <template #sourceMode="{ row }">
              <JgStatusTag
                :label="sourceModeLabel(row.sourceMode, row.relationship)"
                :tone="sourceModeTheme(row.sourceMode)"
                size="small"
                :dot="false"
              />
            </template>
            <template #reference="{ row }">
              <JgBusinessRecordLink
                v-if="rowDetailTarget(row)"
                :new-tab="false"
                :to="rowDetailTarget(row)!"
                :label="row.reference || '—'"
                mono
              />
              <t-link
                v-else
                theme="primary"
                size="small"
                class="jg-mono-code"
                @click="openReadonlySummary(row)"
              >
                {{ row.reference || "—" }}
              </t-link>
            </template>
            <template #initiatorName="{ row }">
              {{ row.initiatorName || "—" }}
            </template>
            <template #counterparty="{ row }">
              {{ resolveCounterpartyName(row) }}
            </template>
            <template #amount="{ row }">
              <strong class="jg-money">{{ formatRowAmount(row) }}</strong>
            </template>
            <template #occurredAt="{ row }">
              {{ formatBeijingDate(row.occurredAt) }}
            </template>
            <template #createdAt="{ row }">
              {{ formatCreatedAt(row.createdAt) }}
            </template>
            <template #statusLabel="{ row }">
              <JgStatusTag
                :label="row.statusLabel || '已确认'"
                tone="success"
                size="small"
              />
            </template>
            <template #operation="{ row }">
              <div class="ledger-row-actions">
                <JgBusinessRecordLink
                  v-if="rowDetailTarget(row)"
                  :new-tab="false"
                  :to="rowDetailTarget(row)!"
                  size="small"
                  label="查看详情"
                />
                <t-link
                  v-else
                  theme="primary"
                  size="small"
                  data-testid="settlement-ledger-readonly-summary-btn"
                  @click="openReadonlySummary(row)"
                >
                  查看详情
                </t-link>
              </div>
            </template>
          </JgLedgerTable>

          <JgResultState
            v-else
            empty-title="当前筛选条件下暂无已确认结算"
            empty-description="可切换签约关系、结算来源或清空关键词后重试；待复核与草稿结算请前往「结算工作台」办理。"
            :empty-actions="[{ label: '前往结算工作台', to: '/结算工作台' }]"
          />
        </div>

        <div
          v-else
          class="jg-mobile-record-list settlement-mobile-list"
          :aria-busy="loading"
        >
          <div
            v-if="displayedRows.length"
            class="full-settlement-mobile-cards"
          >
            <div
              v-for="row in displayedRows"
              :key="row.id"
              role="row"
            >
              <JgMobileRecordCard
                :title="row.name || row.projectName || row.reference || '已确认结算'"
                :code="row.reference && row.reference !== '—' ? row.reference : undefined"
                :subtitle="mobileRowSubtitle(row)"
                :status-label="row.statusLabel || '已确认'"
                status-tone="success"
                status-variant="dot"
                :amount="formatRowAmount(row)"
                amount-label="结算金额"
                :parties="mobileRowParties(row)"
                :facts="mobileRowFacts(row)"
                :footer-meta="mobileRowFooterMeta(row)"
              >
                <template #actions>
                  <JgBusinessRecordLink
                    v-if="rowDetailTarget(row)"
                    :new-tab="false"
                    :to="rowDetailTarget(row)!"
                    appearance="mobile-primary"
                    size="small"
                    label="查看详情"
                  />
                  <t-button
                    v-else
                    size="small"
                    variant="outline"
                    theme="primary"
                    @click="openReadonlySummary(row)"
                  >
                    查看详情
                  </t-button>
                </template>
              </JgMobileRecordCard>
            </div>
          </div>
          <JgResultState
            v-else-if="!loading"
            empty-title="当前筛选条件下暂无已确认结算"
            empty-description="可调整筛选条件后重新查询；待复核与草稿结算请前往「结算工作台」查看。"
            :empty-actions="[{ label: '前往结算工作台', to: '/结算工作台' }]"
          />
        </div>
      </template>
    </section>

    <t-dialog
      v-model:visible="readonlySummaryVisible"
      attach="body"
      header="已确认结算只读摘要"
      width="560px"
      :footer="false"
      destroy-on-close
    >
      <dl
        v-if="readonlySummaryRow"
        class="readonly-summary-grid"
        data-testid="settlement-ledger-readonly-dialog"
      >
        <div class="readonly-summary-item">
          <dt>签约关系</dt>
          <dd>{{ relationshipShortLabel(readonlySummaryRow.relationship) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>结算来源</dt>
          <dd>{{ sourceModeLabel(readonlySummaryRow.sourceMode, readonlySummaryRow.relationship) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>结算编号 / 期间</dt>
          <dd class="jg-mono-code">
            {{ readonlySummaryRow.reference || "—" }}
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>状态</dt>
          <dd>{{ readonlySummaryRow.statusLabel || "已确认" }}</dd>
        </div>
        <div class="readonly-summary-item readonly-summary-item--full">
          <dt>合同 / 业务名称</dt>
          <dd>{{ readonlySummaryRow.name || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>所属项目</dt>
          <dd>{{ readonlySummaryRow.projectName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>结算金额</dt>
          <dd class="jg-money">
            {{ formatRowAmount(readonlySummaryRow) }}
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>甲方</dt>
          <dd>{{ readonlySummaryRow.signingParty || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>乙方</dt>
          <dd>{{ resolveCounterpartyName(readonlySummaryRow) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>确认 / 结算日期</dt>
          <dd>{{ formatBeijingDate(readonlySummaryRow.occurredAt) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>经办人</dt>
          <dd>{{ readonlySummaryRow.initiatorName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item readonly-summary-item--full">
          <dt>口径说明</dt>
          <dd>{{ readonlySummaryRow.accountingEffect || "已确认生效的正式结算依据" }}</dd>
        </div>
      </dl>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import {
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess,
  type ContractRelationship,
  type ContractRelationshipLedger,
  type ContractRelationshipLedgerRow
} from "@jiangkong/shared-domain";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { formatBeijingDate, formatBeijingDateTime } from "../../../lib/date-display";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { readSingleRouteQuery } from "../../../lib/new-tab-navigation";
import { resolveNextSettlementTableSort } from "../settlement-list.config";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import {
  exportContractRelationshipLedger,
  fetchContractRelationshipLedger,
  type RelationshipLedgerSourceMode
} from "../../../api/contract-relationship-ledger.api";
import {
  fetchProjects,
  fetchSettlementLedgerCrossCounts,
  saveBlob,
  type SettlementLedgerCrossCountsResponse
} from "../../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../../api/project-operating-profile.api";
import { formatUnknownApiError } from "../../../api/error-message";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../../../app/use-table-preferences";
import { useAuthStore } from "../../../auth/auth.store";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  type JgMobileRecordFact,
  type JgMobileRecordParties
} from "../../../components/JgMobileRecordCard.vue";
import JgPageHeader from "../../../components/JgPageHeader.vue";
import JgResultState from "../../../components/JgResultState.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { formatCentsDisplay, formatYuanDisplay } from "../../../lib/money";
import { canReadHistoricalContractTakeovers } from "../../business-readonly-access";

type TagTone = "default" | "primary" | "warning" | "danger" | "success";
type MainCategory = "inside" | "outside" | "upward" | "owner";
type FullSettlementLedgerRow = ContractRelationshipLedgerRow & Record<string, unknown>;

defineProps<{
  canExportLedger: boolean;
}>();

const route = useRoute();
const auth = useAuthStore();
const actorRoleKeys = computed(() => auth.user?.roleKeys ?? []);
const allActorRoleKeys = computed(() => [
  ...(auth.user?.roleKeys ?? []),
  ...(auth.user?.globalRoleKeys ?? [])
]);

const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);
const SIGNED_SETTLEMENT_PAGE_ROLES = new Set<string>(["contract_staff", "contract_director"]);

const canReadOperatingProfile = computed(() =>
  allActorRoleKeys.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canAccessProjectWorkbench = computed(() =>
  hasNavigationEntryAccess("project_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessOwnerSettlementPayment = computed(() =>
  hasNavigationEntryAccess("owner_settlement_payments", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessSignedSettlementPage = computed(() =>
  allActorRoleKeys.value.some((role) => SIGNED_SETTLEMENT_PAGE_ROLES.has(role))
);
const canReadTakeovers = computed(() =>
  canReadHistoricalContractTakeovers(actorRoleKeys.value)
);

const isCompact = useCompactViewport();
const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const showMoreFilters = ref(false);
const ledger = ref<ContractRelationshipLedger | null>(null);
const crossCounts = ref<SettlementLedgerCrossCountsResponse | null>(null);
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const fallbackCompanyEntities = ref<Array<{ id: string; name: string }>>([]);
const isSelectedProjectSelfOperated = ref(false);
const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<FullSettlementLedgerRow | null>(null);
let projectProfileSeq = 0;
let crossCountSeq = 0;
let ledgerRequestSeq = 0;

const filters = reactive<{
  relationship: "" | ContractRelationship;
  sourceMode: "" | RelationshipLedgerSourceMode;
  projectId: string;
  companyEntityId: string;
  asOf: string;
  keyword: string;
  dateFrom: string;
  dateTo: string;
  sort: string;
}>({
  relationship: "",
  sourceMode: "",
  projectId: readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project"),
  companyEntityId: readSingleRouteQuery(route.query, "companyEntityId"),
  asOf: readSingleRouteQuery(route.query, "asOf"),
  keyword: readSingleRouteQuery(route.query, "q") || readSingleRouteQuery(route.query, "keyword"),
  dateFrom: readSingleRouteQuery(route.query, "dateFrom"),
  dateTo: readSingleRouteQuery(route.query, "dateTo"),
  sort: readSingleRouteQuery(route.query, "sort")
});
if (filters.companyEntityId || filters.asOf || filters.dateFrom || filters.dateTo || filters.sort) {
  showMoreFilters.value = true;
}

const appliedFilters = ref<{
  sourceMode: "" | RelationshipLedgerSourceMode;
  projectId: string;
  companyEntityId: string;
  asOf: string;
  keyword: string;
  dateFrom: string;
  dateTo: string;
  sort: string;
}>({
  sourceMode: "",
  projectId: "",
  companyEntityId: "",
  asOf: "",
  keyword: "",
  dateFrom: "",
  dateTo: "",
  sort: ""
});

const safeLedgerRows = computed<FullSettlementLedgerRow[]>(() =>
  Array.isArray(ledger.value?.rows) ? (ledger.value.rows as FullSettlementLedgerRow[]) : []
);
const safeLedgerTotals = computed(() =>
  Array.isArray(ledger.value?.totals) ? ledger.value.totals : []
);

const unclassifiedCount = computed(() => {
  const fromTotals = safeLedgerTotals.value.find((item) => item.relationship === "unclassified")?.count;
  if (typeof fromTotals === "number") return fromTotals;
  return safeLedgerRows.value.filter((row) => row.relationship === "unclassified").length;
});

const effectiveTotalDisplay = computed(() => {
  if (crossCounts.value) return crossCounts.value.effectiveTotal;
  return safeLedgerRows.value.length;
});

const inProgressTotalDisplay = computed(() => crossCounts.value?.inProgressTotal ?? 0);

const workbenchInProgressRoute = computed<RouteLocationRaw>(() => ({
  path: "/结算工作台",
  ...(filters.projectId ? { query: { projectId: filters.projectId } } : {})
}));

const categoryOptions = computed(() => {
  const options: Array<{ label: string; value: "" | ContractRelationship }> = [
    { label: "全部签约关系", value: "" },
    { label: "表内下游（我方 ↔ 下游）", value: "inside" }
  ];
  if (!isSelectedProjectSelfOperated.value) {
    options.push(
      { label: "表外下游（施工企业 ↔ 下游）", value: "outside" },
      { label: "对上应收（施工企业 ↔ 我方）", value: "upward" }
    );
  }
  options.push({ label: "业主收入（业主 ↔ 施工企业）", value: "owner" });
  if (unclassifiedCount.value > 0 || filters.relationship === "unclassified") {
    options.push({ label: "待确认分类", value: "unclassified" });
  }
  return options;
});

const companyEntityOptions = computed(() => {
  const merged = new Map<string, string>();
  for (const company of fallbackCompanyEntities.value) {
    if (company.id && company.name) merged.set(company.id, company.name);
  }
  for (const company of Array.isArray(ledger.value?.companies) ? ledger.value.companies : []) {
    if (company.id && company.name) merged.set(company.id, company.name);
  }
  return [
    { label: "全部我方公司", value: "" },
    ...Array.from(merged.entries()).map(([value, label]) => ({ label, value }))
  ];
});

const sourceModeOptions = [
  { label: "全部结算来源", value: "" },
  { label: "历史接管期初", value: "legacy_takeover" },
  { label: "已签结算登记", value: "signed_settlement" },
  { label: "表外/对上/业主补录", value: "post_sign_record" },
  { label: "旧系统结算", value: "legacy_system_settlement" }
];

const sortOptions = [
  { label: "最近创建优先", value: "" },
  { label: "创建时间从早到晚", value: "createdAt:asc" },
  { label: "最近确认优先", value: "occurredAt:desc" },
  { label: "确认日期从早到晚", value: "occurredAt:asc" },
  { label: "编号顺序", value: "reference:asc" },
  { label: "所属项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amount:desc" },
  { label: "金额从低到高", value: "amount:asc" }
];

const DEFAULT_FULL_SETTLEMENT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const FULL_SETTLEMENT_LEDGER_COLUMNS: readonly JgLedgerColumnDefinition<FullSettlementLedgerRow>[] = [
  { key: "relationship", label: "签约关系", cellRole: "short", defaultWidth: 112, minWidth: 96 },
  { key: "sourceMode", label: "结算来源", cellRole: "short", defaultWidth: 124, minWidth: 104 },
  {
    key: "reference",
    label: "结算编号/期间",
    required: true,
    cellRole: "code",
    defaultWidth: 184,
    minWidth: 148,
    sortable: true
  },
  { key: "name", label: "合同/业务名称", cellRole: "full-name", defaultWidth: 220, minWidth: 160 },
  {
    key: "projectName",
    label: "所属项目",
    cellRole: "full-name",
    defaultWidth: 220,
    minWidth: 160,
    sortable: true
  },
  { key: "signingParty", label: "甲方", cellRole: "full-name", defaultWidth: 180, minWidth: 140 },
  { key: "counterparty", label: "乙方", cellRole: "full-name", defaultWidth: 180, minWidth: 140 },
  { key: "initiatorName", label: "经办人", cellRole: "short", defaultWidth: 112, minWidth: 88 },
  {
    key: "amount",
    label: "结算金额",
    cellRole: "money",
    defaultWidth: 156,
    minWidth: 132,
    align: "right",
    sortable: true
  },
  { key: "statusLabel", label: "状态", cellRole: "short", defaultWidth: 108, minWidth: 88 },
  {
    key: "occurredAt",
    label: "确认/结算日期",
    cellRole: "time",
    defaultWidth: 128,
    minWidth: 112,
    sortable: true
  },
  {
    key: "createdAt",
    label: "创建时间",
    cellRole: "time",
    defaultWidth: 156,
    minWidth: 140,
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    cellRole: "actions",
    defaultWidth: 100,
    minWidth: 88,
    resizable: false
  }
];

const tablePrefs = useTablePreferences<FullSettlementLedgerRow>({
  pageId: "full-settlement-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: FULL_SETTLEMENT_LEDGER_COLUMNS,
  defaultSort: DEFAULT_FULL_SETTLEMENT_SORT
});
let lastAppliedFullSettlementSort: PersonalTableSort | null = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_FULL_SETTLEMENT_SORT };

function toBackendSort(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const fieldMap: Record<string, string> = {
    createdAt: "createdAt",
    occurredAt: "occurredAt",
    reference: "reference",
    projectName: "project",
    amount: "amount"
  };
  const field = fieldMap[sort.key];
  return field ? `${field}:${sort.direction}` : "";
}

function fromBackendSort(value: string): PersonalTableSort | null {
  const trimmed = value.trim();
  if (!trimmed) return { ...DEFAULT_FULL_SETTLEMENT_SORT };
  const [rawField, rawDirection] = trimmed.split(":");
  const keyMap: Record<string, string> = {
    createdAt: "createdAt",
    occurredAt: "occurredAt",
    reference: "reference",
    project: "projectName",
    amount: "amount"
  };
  const key = keyMap[rawField ?? ""];
  if (!key) return null;
  return {
    key,
    direction: rawDirection === "asc" ? "asc" : "desc"
  };
}

function handleSortFilterChange() {
  const nextSort = fromBackendSort(filters.sort);
  tablePrefs.setSort(nextSort);
  lastAppliedFullSettlementSort = nextSort ? { ...nextSort } : { ...DEFAULT_FULL_SETTLEMENT_SORT };
  void loadLedger();
}

function handleTableSortChange() {
  const nextSort = resolveNextSettlementTableSort(
    tablePrefs.sort.value,
    lastAppliedFullSettlementSort,
    DEFAULT_FULL_SETTLEMENT_SORT
  );
  if (
    tablePrefs.sort.value?.key !== nextSort.key ||
    tablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    tablePrefs.setSort(nextSort);
  }
  lastAppliedFullSettlementSort = { ...nextSort };
  filters.sort = toBackendSort(nextSort);
  void loadLedger();
}

function handleTablePreferencesReset() {
  lastAppliedFullSettlementSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_FULL_SETTLEMENT_SORT };
  filters.sort = "";
  void loadLedger();
}

function syncPersistedSort() {
  const urlSort = readSingleRouteQuery(route.query, "sort").trim();
  if (urlSort) {
    const mappedSort = fromBackendSort(urlSort);
    if (
      mappedSort &&
      ((tablePrefs.sort.value?.key ?? null) !== mappedSort.key ||
        (tablePrefs.sort.value?.direction ?? null) !== mappedSort.direction)
    ) {
      tablePrefs.setSort(mappedSort);
    }
    lastAppliedFullSettlementSort = mappedSort ? { ...mappedSort } : { ...DEFAULT_FULL_SETTLEMENT_SORT };
    filters.sort = urlSort;
    return;
  }
  const persistedSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_FULL_SETTLEMENT_SORT };
  lastAppliedFullSettlementSort = persistedSort;
  const backendSort = toBackendSort(persistedSort);
  filters.sort =
    persistedSort.key === DEFAULT_FULL_SETTLEMENT_SORT.key &&
    persistedSort.direction === DEFAULT_FULL_SETTLEMENT_SORT.direction
      ? ""
      : backendSort;
}

watch(
  () => tablePrefs.storageKey.value,
  () => {
    syncPersistedSort();
  },
  { immediate: true }
);

function formatCreatedAt(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  return formatBeijingDateTime(trimmed);
}

const displayedRows = computed<FullSettlementLedgerRow[]>(() => {
  const rows = safeLedgerRows.value;
  if (!filters.relationship) return rows;
  return rows.filter((row) => row.relationship === filters.relationship);
});

const activeAdvancedFilterCount = computed(() =>
  [filters.companyEntityId, filters.asOf, filters.dateFrom, filters.dateTo, filters.sort].filter(Boolean).length
);

const activeMobileFilterCount = computed(() =>
  [
    filters.relationship,
    filters.sourceMode,
    filters.projectId,
    filters.companyEntityId,
    filters.asOf,
    filters.dateFrom,
    filters.dateTo,
    filters.sort
  ].filter(Boolean).length
);

const hasActiveFilters = computed(
  () => activeMobileFilterCount.value > 0 || Boolean(filters.keyword.trim())
);

function mobileRowSubtitle(row: FullSettlementLedgerRow): string {
  return [
    row.projectName || "",
    relationshipShortLabel(row.relationship),
    sourceModeLabel(row.sourceMode, row.relationship)
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileRowParties(row: FullSettlementLedgerRow): JgMobileRecordParties {
  return {
    payerName: row.signingParty || "—",
    payeeName: resolveCounterpartyName(row),
    payerLabel: "甲方",
    payeeLabel: "乙方"
  };
}

function mobileRowFacts(row: FullSettlementLedgerRow): JgMobileRecordFact[] {
  return [
    { key: "occurredAt", label: "确认日期", value: formatBeijingDate(row.occurredAt) },
    { key: "createdAt", label: "创建时间", value: formatCreatedAt(row.createdAt) }
  ];
}

function mobileRowFooterMeta(row: FullSettlementLedgerRow): string {
  return [row.initiatorName || "", formatBeijingDate(row.occurredAt || row.createdAt)]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

const subtotalCards = computed(() => {
  const byRel = new Map(safeLedgerTotals.value.map((item) => [item.relationship, item]));
  const specs: Array<{
    key: MainCategory;
    title: string;
    shortLabel: string;
    theme: TagTone;
    amountPrefix: string;
    boundaryNote: string;
  }> = [
    {
      key: "inside",
      title: "表内下游结算（我方 ↔ 下游）",
      shortLabel: "表内下游",
      theme: "primary",
      amountPrefix: "独立小计",
      boundaryNote: "我方直接签约下游确认结算"
    },
    {
      key: "outside",
      title: "表外下游结算（施工企业 ↔ 下游）",
      shortLabel: "表外下游",
      theme: "default",
      amountPrefix: "独立小计",
      boundaryNote: "施工企业对外签约下游确认结算"
    },
    {
      key: "upward",
      title: "对上应收结算（施工企业 ↔ 我方）",
      shortLabel: "对上应收",
      theme: "warning",
      amountPrefix: "独立小计",
      boundaryNote: "内部往来，绝不并入下游成本"
    },
    {
      key: "owner",
      title: "业主收入结算（业主 ↔ 施工企业）",
      shortLabel: "业主收入",
      theme: "success",
      amountPrefix: "独立小计",
      boundaryNote: "项目收入口径，绝不与下游混加"
    }
  ];
  const visibleSpecs = isSelectedProjectSelfOperated.value
    ? specs.filter((spec) => spec.key === "inside" || spec.key === "owner")
    : specs;

  return visibleSpecs.map((spec) => {
    const stat = byRel.get(spec.key);
    const amountText = stat?.knownAmountYuan
      ? formatYuanDisplay(stat.knownAmountYuan, { mode: "summary" })
      : formatCentsDisplay(stat?.knownAmountCents ?? "0");
    const scopeStart = spec.title.indexOf("（");
    const titleMain = scopeStart > 0 ? spec.title.slice(0, scopeStart) : spec.title;
    const titleScope = scopeStart > 0 ? spec.title.slice(scopeStart) : "";
    return {
      ...spec,
      titleMain,
      titleScope,
      count: stat?.count ?? 0,
      amountText,
      unknownCount: stat?.unknownAmountCount ?? 0
    };
  });
});

function relationshipShortLabel(rel: ContractRelationship): string {
  if (rel === "inside") return "表内下游";
  if (rel === "outside") return "表外下游";
  if (rel === "upward") return "对上应收";
  if (rel === "owner") return "业主收入";
  return "待确认分类";
}

function relationshipTheme(rel: ContractRelationship): TagTone {
  if (rel === "inside") return "primary";
  if (rel === "upward") return "warning";
  if (rel === "owner") return "success";
  if (rel === "unclassified") return "danger";
  return "default";
}

function sourceModeLabel(mode?: string, rel?: ContractRelationship): string {
  if (mode === "legacy_takeover") return "历史接管期初";
  if (mode === "signed_settlement") return "已签结算";
  if (mode === "post_sign_record") return rel === "owner" ? "业主结算" : "表外/对上补录";
  if (mode === "legacy_system_settlement") return "旧系统结算";
  return "—";
}

function sourceModeTheme(mode?: string): TagTone {
  if (mode === "signed_settlement") return "primary";
  if (mode === "legacy_takeover") return "warning";
  if (mode === "post_sign_record") return "success";
  return "default";
}

function formatRowAmount(row: ContractRelationshipLedgerRow): string {
  if (row.amountYuan) return formatYuanDisplay(row.amountYuan, { mode: "summary" });
  if (row.amountCents === null) return "待确定";
  return formatCentsDisplay(row.amountCents);
}

function resolveCounterpartyName(row: ContractRelationshipLedgerRow): string {
  const extended = row as ContractRelationshipLedgerRow & {
    contractorPartyName?: string | null;
    generalContractorNameSnapshot?: string | null;
  };
  return (
    row.counterparty?.trim() ||
    extended.contractorPartyName?.trim() ||
    extended.generalContractorNameSnapshot?.trim() ||
    "—"
  );
}

async function loadCrossCounts() {
  const seq = ++crossCountSeq;
  try {
    const result = await fetchSettlementLedgerCrossCounts(
      filters.projectId ? { projectId: filters.projectId } : undefined
    );
    if (seq === crossCountSeq) {
      crossCounts.value = result;
    }
  } catch {
    if (seq === crossCountSeq) {
      crossCounts.value = null;
    }
  }
}

watch(
  () => filters.projectId,
  async (nextProjectId) => {
    void loadCrossCounts();
    const seq = ++projectProfileSeq;
    if (!nextProjectId || !canReadOperatingProfile.value) {
      isSelectedProjectSelfOperated.value = false;
      return;
    }
    try {
      const profile = await fetchProjectOperatingProfile(nextProjectId);
      if (seq !== projectProfileSeq) return;
      const selfOperated = resolveProjectContractingMode(profile) === "self_operated";
      isSelectedProjectSelfOperated.value = selfOperated;
      if (selfOperated && (filters.relationship === "outside" || filters.relationship === "upward")) {
        filters.relationship = "";
      }
    } catch {
      if (seq !== projectProfileSeq) return;
      isSelectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);

function toggleCategoryCard(key: MainCategory) {
  filters.relationship = filters.relationship === key ? "" : key;
}

function toggleUnclassifiedFilter() {
  filters.relationship = filters.relationship === "unclassified" ? "" : "unclassified";
}

function openReadonlySummary(row: FullSettlementLedgerRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

function rowDetailTarget(row: ContractRelationshipLedgerRow): string | null {
  if (typeof row.detailPath === "string") {
    const detailPath = row.detailPath.trim();
    if (!detailPath) {
      return null;
    }
    if (detailPath.startsWith("/合同工作台/已签补录")) {
      if (row.relationship === "owner" && row.projectId) {
        return canAccessOwnerSettlementPayment.value
          ? `/业主结算与收款?projectId=${encodeURIComponent(row.projectId)}`
          : null;
      }
      if ((row.relationship === "outside" || row.relationship === "upward") && row.projectId) {
        return canAccessProjectWorkbench.value
          ? `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business&subTab=settlement`
          : null;
      }
      return null;
    }
    if (detailPath.startsWith("/项目经营")) {
      return canAccessProjectWorkbench.value ? detailPath : null;
    }
    if (detailPath.startsWith("/业主结算与收款")) {
      return canAccessOwnerSettlementPayment.value ? detailPath : null;
    }
    if (detailPath.startsWith("/结算工作台/已签登记")) {
      return canAccessSignedSettlementPage.value ? detailPath : null;
    }
    if (detailPath.startsWith("/历史合同接管")) {
      return canReadTakeovers.value ? detailPath : null;
    }
    if (detailPath.startsWith("/结算管理/") || detailPath.startsWith("/合同管理/")) {
      return detailPath;
    }
    return detailPath;
  }

  if (row.sourceMode === "signed_settlement" && row.projectId && row.id) {
    return canAccessSignedSettlementPage.value
      ? `/结算工作台/已签登记?projectId=${encodeURIComponent(row.projectId)}&settlementId=${encodeURIComponent(row.id)}`
      : null;
  }
  if (row.relationship === "owner" && row.projectId) {
    return canAccessOwnerSettlementPayment.value
      ? `/业主结算与收款?projectId=${encodeURIComponent(row.projectId)}`
      : null;
  }
  if ((row.relationship === "outside" || row.relationship === "upward") && row.projectId) {
    return canAccessProjectWorkbench.value
      ? `/项目经营?projectId=${encodeURIComponent(row.projectId)}&tab=affiliate-business&subTab=settlement`
      : null;
  }
  return null;
}

async function loadLedger() {
  const reqSeq = ++ledgerRequestSeq;
  loading.value = true;
  loadError.value = "";
  const effectiveSort = filters.sort || toBackendSort(tablePrefs.sort.value);
  const querySnapshot = {
    sourceMode: filters.sourceMode,
    projectId: filters.projectId,
    companyEntityId: filters.companyEntityId,
    asOf: filters.asOf,
    keyword: filters.keyword.trim(),
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    sort: effectiveSort
  };
  appliedFilters.value = querySnapshot;
  try {
    const nextLedger = await fetchContractRelationshipLedger({
      section: "settlements",
      ...(querySnapshot.projectId ? { projectId: querySnapshot.projectId } : {}),
      ...(querySnapshot.sourceMode ? { sourceMode: querySnapshot.sourceMode } : {}),
      ...(querySnapshot.companyEntityId ? { companyEntityId: querySnapshot.companyEntityId } : {}),
      ...(querySnapshot.asOf ? { asOf: querySnapshot.asOf } : {}),
      ...(querySnapshot.keyword ? { keyword: querySnapshot.keyword } : {}),
      ...(querySnapshot.dateFrom ? { dateFrom: querySnapshot.dateFrom } : {}),
      ...(querySnapshot.dateTo ? { dateTo: querySnapshot.dateTo } : {}),
      ...(querySnapshot.sort ? { sort: querySnapshot.sort } : {})
    });
    if (reqSeq !== ledgerRequestSeq) return;
    ledger.value = nextLedger;
  } catch (failure) {
    if (reqSeq !== ledgerRequestSeq) return;
    loadError.value = formatUnknownApiError(failure, "读取全口径结算台账失败，请稍后重试");
  } finally {
    if (reqSeq === ledgerRequestSeq) {
      loading.value = false;
    }
  }
}

async function exportFilteredLedger() {
  exporting.value = true;
  const query = appliedFilters.value;
  try {
    const blob = await exportContractRelationshipLedger({
      section: "settlements",
      ...(filters.relationship ? { relationship: filters.relationship } : {}),
      ...(query.sourceMode ? { sourceMode: query.sourceMode } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.companyEntityId ? { companyEntityId: query.companyEntityId } : {}),
      ...(query.asOf ? { asOf: query.asOf } : {}),
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.dateFrom ? { dateFrom: query.dateFrom } : {}),
      ...(query.dateTo ? { dateTo: query.dateTo } : {}),
      ...(query.sort ? { sort: query.sort } : {})
    });
    saveBlob(blob, "全口径结算台账.xlsx");
    toastSuccess("全口径结算台账已按当前筛选导出，各关系分列且不跨关系合计。");
  } catch (failure) {
    toastError(formatUnknownApiError(failure, "导出全口径结算台账失败，请检查权限后重试"));
  } finally {
    exporting.value = false;
  }
}

function resetFilters() {
  filters.relationship = "";
  filters.sourceMode = "";
  filters.projectId = "";
  filters.companyEntityId = "";
  filters.asOf = "";
  filters.keyword = "";
  filters.dateFrom = "";
  filters.dateTo = "";
  filters.sort = "";
  tablePrefs.setSort({ ...DEFAULT_FULL_SETTLEMENT_SORT });
  lastAppliedFullSettlementSort = { ...DEFAULT_FULL_SETTLEMENT_SORT };
  void loadLedger();
}

async function loadProjectOptions() {
  try {
    const projects = await fetchProjects();
    projectOptions.value = projects.map((project) => ({
      label: project.code ? `${project.code} · ${project.name}` : project.name,
      value: project.id
    }));
  } catch {
    // 保持空列表，不影响主台账读取
  }
}

async function loadCompanyEntities() {
  try {
    const companies = await fetchActiveCompanyEntities();
    fallbackCompanyEntities.value = companies.map((item) => ({ id: item.id, name: item.name }));
  } catch {
    fallbackCompanyEntities.value = [];
  }
}

watch(
  () => [
    route.query.projectId,
    route.query.project,
    route.query.companyEntityId,
    route.query.asOf,
    route.query.q,
    route.query.keyword,
    route.query.sort
  ] as const,
  () => {
    const nextProjectId = readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    const nextCompanyEntityId = readSingleRouteQuery(route.query, "companyEntityId");
    const nextAsOf = readSingleRouteQuery(route.query, "asOf");
    const nextKeyword = readSingleRouteQuery(route.query, "q") || readSingleRouteQuery(route.query, "keyword");
    const nextSort = readSingleRouteQuery(route.query, "sort");
    if (
      nextProjectId !== filters.projectId ||
      nextCompanyEntityId !== filters.companyEntityId ||
      nextAsOf !== filters.asOf ||
      nextKeyword !== filters.keyword ||
      nextSort !== filters.sort
    ) {
      filters.projectId = nextProjectId;
      filters.companyEntityId = nextCompanyEntityId;
      filters.asOf = nextAsOf;
      filters.keyword = nextKeyword;
      if (nextSort !== filters.sort) {
        syncPersistedSort();
      }
      void loadLedger();
    }
  }
);

onMounted(() => {
  void loadProjectOptions();
  void loadCompanyEntities();
  void loadLedger();
});
</script>

<style scoped>
.full-settlement-ledger {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.full-settlement-ledger__subtotals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.full-settlement-ledger__subtotals--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@media (max-width: 1023px) {
  .full-settlement-ledger__subtotals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.subtotal-card {
  width: 100%;
  height: auto;
  padding: var(--jg-space-md);
  text-align: left;
  justify-content: flex-start;
  align-items: stretch;
  white-space: normal;
  background: var(--jg-color-bg-surface);
  border-color: var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  transition: border-color var(--jg-duration-fast) var(--jg-ease-standard);
}

.subtotal-card :deep(.t-button__text) {
  display: block;
  width: 100%;
}

.subtotal-card.is-active {
  border-color: var(--jg-color-brand);
}

.subtotal-card__body {
  display: grid;
  gap: var(--jg-space-xs);
}

.subtotal-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.subtotal-card__title {
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  line-height: 1.4;
}

.subtotal-card__scope {
  display: inline-block;
  white-space: nowrap;
}

.subtotal-card__tag {
  flex-shrink: 0;
  white-space: nowrap;
}

.subtotal-card__value {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.subtotal-card__meta {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.subtotal-card__note {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}

.subtotal-card__note--unknown {
  color: var(--jg-color-warning);
}

.full-settlement-ledger__head {
  min-height: 44px;
}

.full-settlement-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.full-settlement-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.full-settlement-ledger :deep(.jg-filter-bar__row) {
  align-items: flex-start;
}

.full-settlement-ledger :deep(.jg-filter-bar__actions) {
  align-self: flex-start;
  flex-shrink: 0;
}

.filter-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 152px;
}

.filter-field--select {
  flex: 0 1 168px;
  min-width: 152px;
  width: auto;
}

.readonly-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: 0;
}

.readonly-summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.readonly-summary-item--full {
  grid-column: 1 / -1;
}

.readonly-summary-item dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.readonly-summary-item dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.readonly-summary-item dd.jg-mono-code {
  white-space: normal;
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .full-settlement-ledger__subtotals,
  .full-settlement-ledger__subtotals--two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-xs);
  }

  .subtotal-card {
    padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  }

  .subtotal-card__scope {
    display: block;
    font-size: var(--jg-font-size-mini);
    color: var(--jg-color-text-tertiary);
    white-space: normal;
  }

  .subtotal-card__note:not(.subtotal-card__note--unknown),
  .subtotal-card__tag {
    display: none;
  }

  .subtotal-card__note--unknown {
    display: block;
    color: var(--jg-color-warning);
  }

  .subtotal-card__value {
    font-size: var(--jg-font-size-body);
  }

  .readonly-summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .filter-field,
  .filter-field--select {
    flex: 1 1 100%;
    width: 100%;
    max-width: none;
    min-width: 0;
  }
}

.filter-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.data-feedback {
  margin: var(--jg-space-md);
}

.ledger-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.settlement-mobile-list {
  padding: var(--jg-space-sm);
}

.full-settlement-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
}
</style>
