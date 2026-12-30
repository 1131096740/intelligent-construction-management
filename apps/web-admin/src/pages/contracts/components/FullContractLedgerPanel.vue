<template>
  <section
    class="full-contract-ledger"
    aria-label="全口径已入账合同总台账"
  >
    <JgPageHeader title="合同台账">
      <template
        v-if="canExportLedger"
        #actions
      >
        <t-button
          variant="outline"
          size="medium"
          :disabled="loading || Boolean(loadError)"
          :loading="exporting"
          data-testid="formal-ledger-export-btn"
          @click="exportFilteredLedger"
        >
          导出当前筛选
        </t-button>
      </template>
    </JgPageHeader>

    <div
      class="full-contract-ledger__cross-bar"
      role="status"
      data-testid="formal-ledger-cross-link-bar"
    >
      <span class="full-contract-ledger__cross-text">
        本台账仅统计已归档 / 已确认生效的正式合同（共 {{ effectiveTotalDisplay }} 份，不含草稿、审批中与已作废）；当前范围内另有 {{ inProgressTotalDisplay }} 份合同正在办理中
      </span>
      <JgBusinessRecordLink
        :to="workbenchInProgressRoute"
        size="small"
        label="前往合同工作台跟进 →"
        :new-tab="false"
        data-testid="formal-ledger-cross-workbench-link"
      />
    </div>

    <t-alert
      v-if="isSelectedProjectSelfOperated"
      theme="info"
      :close="false"
      message="当前所选项目为我方自营总包项目，仅包含表内合同与业主主合同，无表外/对上合同。"
    />

    <div
      class="full-contract-ledger__subtotals"
      :class="{ 'full-contract-ledger__subtotals--two': isSelectedProjectSelfOperated }"
      role="group"
      aria-label="4 类合同独立分口径小计"
    >
      <t-button
        v-for="card in subtotalCards"
        :key="card.key"
        variant="outline"
        class="subtotal-card"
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
          <strong class="subtotal-card__value">{{ card.count }} 份</strong>
          <span class="subtotal-card__meta">
            {{ card.amountPrefix }} {{ card.amountText }}
          </span>
          <span
            class="subtotal-card__note"
            :class="{ 'subtotal-card__note--unknown': card.unknownCount > 0 }"
          >
            {{ card.unknownCount > 0 ? `另含 ${card.unknownCount} 份无固定总价（不计作 ¥0.00）` : card.boundaryNote }}
          </span>
        </span>
      </t-button>
    </div>

    <t-alert
      v-if="unclassifiedCount > 0"
      theme="warning"
      :close="false"
      data-testid="formal-ledger-unclassified-alert"
      :message="`另有 ${unclassifiedCount} 份「待确认分类」合同未归入上述四类，点击筛选核对`"
    >
      <template #operation>
        <t-button
          size="small"
          variant="text"
          theme="primary"
          data-testid="formal-ledger-unclassified-btn"
          @click="toggleUnclassifiedFilter"
        >
          {{ filters.relationship === "unclassified" ? "取消筛选" : "点击筛选核对" }}
        </t-button>
      </template>
    </t-alert>

    <section
      class="jg-ledger-card"
      aria-labelledby="full-contract-ledger-title"
    >
      <div class="jg-ledger-card__tabs full-contract-ledger__head">
        <h2 id="full-contract-ledger-title">
          已入账合同总台账
          <JgBusinessHelp
            title="全口径合同口径说明"
            text="全口径合同总台账汇集当前授权范围内全部已归档/已确认生效的 4 类合同（表内、表外、对上、业主主合同），不含草稿和审批中单据；对上合同与业主主合同均单独小计、绝不并入下游合同总额，无固定总价合同不计作 ¥0.00。"
          />
        </h2>
        <span class="full-contract-ledger__count">
          {{ loadError ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}
        </span>
      </div>

      <JgFilterBar
        v-model:keyword="filters.keyword"
        v-model:expanded="showMoreFilters"
        title="全口径合同总台账筛选"
        filter-mode="server"
        keyword-placeholder="搜索合同编号、名称、项目或甲乙方"
        keyword-aria-label="搜索合同编号、名称、项目或甲乙方"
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
          <span class="sr-only">合同分类</span>
          <t-select
            v-model="filters.relationship"
            :options="categoryOptions"
            placeholder="全部合同分类"
            aria-label="按合同分类筛选"
          />
        </label>
        <label class="filter-field filter-field--select">
          <span class="sr-only">入账来源</span>
          <t-select
            v-model="filters.sourceMode"
            :options="sourceModeOptions"
            placeholder="全部入账来源"
            aria-label="按入账来源筛选"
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
              placeholder="默认查全部现行有效"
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
              @change="onFilterSortChange"
            />
          </label>
        </template>
      </JgFilterBar>

      <BusinessFeedback
        v-if="loadError"
        class="data-feedback"
        state="error"
        title="全口径合同台账读取失败"
        :description="loadError"
        action-label="重新加载"
        @action="loadLedger"
      />

      <div
        v-if="!loadError"
        class="jg-ledger-card__table"
      >
        <div
          v-if="!isCompact"
          class="jg-desktop-record-list"
        >
          <JgLedgerTable
            v-if="loading || displayedRows.length"
            scroll-mode="viewport"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :preferences="fullContractTablePrefs"
            :data="displayedRows"
            :loading="loading"
            @sort-change="handleTableSortChange"
            @reset-preferences="handlePreferencesReset"
          >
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
                :label="sourceModeLabel(row.sourceMode)"
                :tone="sourceModeTheme(row.sourceMode)"
                size="small"
                :dot="false"
              />
            </template>
            <template #reference="{ row }">
              <JgBusinessRecordLink
                v-if="rowDetailTarget(row)"
                :new-tab="false"
                :to="rowDetailTarget(row)"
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
            <template #createdAt="{ row }">
              {{ formatBeijingDateTime(row.createdAt) }}
            </template>
            <template #occurredAt="{ row }">
              {{ formatBeijingDate(row.occurredAt) }}
            </template>
            <template #statusLabel="{ row }">
              <JgStatusTag
                :label="row.statusLabel || '已生效'"
                tone="success"
                size="small"
              />
            </template>
            <template #operation="{ row }">
              <div class="ledger-row-actions">
                <JgBusinessRecordLink
                  v-if="rowDetailTarget(row)"
                  :new-tab="false"
                  :to="rowDetailTarget(row)"
                  size="small"
                  :label="rowOperationLabel(row)"
                />
                <t-link
                  v-else
                  theme="primary"
                  size="small"
                  data-testid="formal-ledger-readonly-summary-btn"
                  @click="openReadonlySummary(row)"
                >
                  查看详情
                </t-link>
                <JgBusinessRecordLink
                  v-if="canInitiatePaymentRow(row)"
                  :new-tab="false"
                  :to="paymentWorkbenchRoute(row)"
                  size="small"
                  label="发起付款"
                  data-testid="formal-ledger-initiate-payment-link"
                />
                <JgBusinessRecordLink
                  v-if="canOpenSignedChangeRow(row)"
                  business-type="contract"
                  :record-id="resolveContractSystemId(row) ?? ''"
                  :route-context="{ signedChange: true }"
                  size="small"
                  label="补充/变更"
                  :new-tab="false"
                  data-testid="formal-ledger-signed-change-link"
                />
              </div>
            </template>
          </JgLedgerTable>

          <JgResultState
            v-else
            empty-title="当前筛选条件下暂无已入账合同"
            empty-description="可切换合同分类、入账来源或清空关键词后重试；草稿与审批中合同请前往「合同工作台」查看。"
          />
        </div>

        <div
          v-else
          class="jg-mobile-record-list full-contract-mobile-list"
          :aria-busy="loading"
        >
          <div
            v-if="displayedRows.length"
            class="full-contract-mobile-cards"
          >
            <JgMobileRecordCard
              v-for="row in displayedRows"
              :key="row.id"
              :title="row.name || row.reference || '已入账合同'"
              :code="row.reference && row.reference !== '—' ? row.reference : undefined"
              :subtitle="mobileRowSubtitle(row)"
              :status-label="row.statusLabel || '已生效'"
              status-tone="success"
              status-variant="dot"
              :amount="formatRowAmount(row)"
              :parties="mobileRowParties(row)"
              :footer-meta="mobileRowFooterMeta(row)"
            >
              <template #actions>
                <JgBusinessRecordLink
                  v-if="canInitiatePaymentRow(row)"
                  :new-tab="false"
                  :to="paymentWorkbenchRoute(row)"
                  size="small"
                  label="发起付款"
                />
                <JgBusinessRecordLink
                  v-if="canOpenSignedChangeRow(row)"
                  business-type="contract"
                  :record-id="resolveContractSystemId(row) ?? ''"
                  :route-context="{ signedChange: true }"
                  size="small"
                  label="补充/变更"
                  :new-tab="false"
                />
                <JgBusinessRecordLink
                  v-if="rowDetailTarget(row)"
                  :new-tab="false"
                  :to="rowDetailTarget(row)"
                  appearance="mobile-primary"
                  size="small"
                  :label="rowOperationLabel(row)"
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
          <JgResultState
            v-else-if="!loading"
            empty-title="当前筛选条件下暂无已入账合同"
            empty-description="可切换合同分类、入账来源或清空关键词后重试；草稿与审批中合同请前往「合同工作台」查看。"
          />
        </div>
      </div>
    </section>

    <t-dialog
      v-model:visible="readonlySummaryVisible"
      attach="body"
      header="已入账合同只读详情"
      :footer="false"
      width="560px"
      destroy-on-close
    >
      <dl
        v-if="readonlySummaryRow"
        class="readonly-summary-grid"
      >
        <div class="readonly-summary-item">
          <dt>合同分类</dt>
          <dd>{{ relationshipShortLabel(readonlySummaryRow.relationship) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>入账来源</dt>
          <dd>{{ sourceModeLabel(readonlySummaryRow.sourceMode) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>合同编号</dt>
          <dd class="jg-mono-code">
            {{ readonlySummaryRow.reference || "—" }}
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>合同名称</dt>
          <dd>{{ readonlySummaryRow.name || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>所属项目</dt>
          <dd>{{ readonlySummaryRow.projectName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>有效金额</dt>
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
          <dt>生效/签订日期</dt>
          <dd>{{ formatBeijingDate(readonlySummaryRow.occurredAt) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>经办人</dt>
          <dd>{{ readonlySummaryRow.initiatorName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item readonly-summary-item--full">
          <dt>经营口径说明</dt>
          <dd>{{ readonlySummaryRow.accountingEffect || "已确认生效的正式合同依据" }}</dd>
        </div>
      </dl>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import {
  canPerform,
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess,
  type ContractRelationship,
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  type ContractRelationshipLedger
} from "@jiangkong/shared-domain";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { readSingleRouteQuery } from "../../../lib/new-tab-navigation";
import {
  exportContractRelationshipLedger,
  fetchContractRelationshipLedger,
  type ContractRelationshipLedgerRowWithContractId,
  type RelationshipLedgerSourceMode
} from "../../../api/contract-relationship-ledger.api";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import {
  fetchContractLedgerCrossCounts,
  fetchProjects,
  saveBlob,
  type ContractLedgerCrossCountsResponse
} from "../../../api/core-flow-read.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../../api/project-operating-profile.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { useAuthStore } from "../../../auth/auth.store";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import { useTablePreferences, type JgLedgerColumnDefinition } from "../../../app/use-table-preferences";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgMobileRecordCard, { type JgMobileRecordParties } from "../../../components/JgMobileRecordCard.vue";
import JgPageHeader from "../../../components/JgPageHeader.vue";
import JgResultState from "../../../components/JgResultState.vue";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { formatCentsDisplay, formatYuanDisplay } from "../../../lib/money";
import { formatBeijingDate, formatBeijingDateTime } from "../../../lib/date-display";
import {
  canManageContractRecords,
  canReadHistoricalContractTakeovers
} from "../../business-readonly-access";
import { resolveNextDefaultDescTableSort } from "../contract-list.config";

type TagTone = "default" | "primary" | "warning" | "danger" | "success";
type MainCategory = "inside" | "outside" | "upward" | "owner";
type FullContractLedgerRow = ContractRelationshipLedgerRowWithContractId;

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
const AFFILIATE_SIGNED_RECORD_READ_ROLES = new Set<string>([
  ...PROJECT_OVERVIEW_READ_ROLE_KEYS,
  "contract_staff"
]);

const canReadOperatingProfile = computed(() =>
  allActorRoleKeys.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canReadAffiliateSignedRecords = computed(() =>
  canAccessSignedContractRecord.value ||
  allActorRoleKeys.value.some((role) => AFFILIATE_SIGNED_RECORD_READ_ROLES.has(role))
);
const canAccessSignedContractRecord = computed(() =>
  hasNavigationEntryAccess("signed_contract_record", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessProjectWorkbench = computed(() =>
  hasNavigationEntryAccess("project_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canReadTakeovers = computed(() =>
  canReadHistoricalContractTakeovers(actorRoleKeys.value)
);
const canCreatePayment = computed(() =>
  canPerform("payment.create", allActorRoleKeys.value)
);
const canManageContracts = computed(() =>
  canManageContractRecords(actorRoleKeys.value)
);

const isCompact = useCompactViewport();
const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const showMoreFilters = ref(false);
const ledger = ref<ContractRelationshipLedger | null>(null);
const crossCounts = ref<ContractLedgerCrossCountsResponse | null>(null);
const projectContractorNameByProjectId = ref<Record<string, string>>({});
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const fallbackCompanyEntities = ref<Array<{ id: string; name: string }>>([]);
const isSelectedProjectSelfOperated = ref(false);
const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<FullContractLedgerRow | null>(null);
let projectProfileSeq = 0;
let crossCountSeq = 0;
let ledgerRequestSeq = 0;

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
  sort: "createdAt:desc"
});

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
  dateFrom: "",
  dateTo: "",
  sort: ""
});

const unclassifiedCount = computed(() => {
  const fromTotals = (ledger.value?.totals ?? []).find((item) => item.relationship === "unclassified")?.count;
  if (typeof fromTotals === "number") return fromTotals;
  return (ledger.value?.rows ?? []).filter((row) => row.relationship === "unclassified").length;
});

const effectiveTotalDisplay = computed(() => {
  if (crossCounts.value) return crossCounts.value.effectiveTotal;
  return ledger.value?.rows.length ?? 0;
});

const inProgressTotalDisplay = computed(() => crossCounts.value?.inProgressTotal ?? 0);

const workbenchInProgressRoute = computed<RouteLocationRaw>(() => ({
  path: "/合同工作台",
  ...(filters.projectId ? { query: { projectId: filters.projectId } } : {})
}));

const categoryOptions = computed(() => {
  const options: Array<{ label: string; value: "" | ContractRelationship }> = [
    { label: "全部合同分类", value: "" },
    { label: "表内合同（我方 ↔ 下游）", value: "inside" }
  ];
  if (!isSelectedProjectSelfOperated.value) {
    options.push(
      { label: "表外合同（施工企业 ↔ 下游）", value: "outside" },
      { label: "对上合同（施工企业 ↔ 我方）", value: "upward" }
    );
  }
  options.push({ label: "业主主合同（业主 ↔ 施工企业）", value: "owner" });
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
  for (const company of ledger.value?.companies ?? []) {
    if (company.id && company.name) merged.set(company.id, company.name);
  }
  return [
    { label: "全部我方公司", value: "" },
    ...Array.from(merged.entries()).map(([value, label]) => ({ label, value }))
  ];
});

const sourceModeOptions = [
  { label: "全部入账来源", value: "" },
  { label: "新签送审", value: "approved_new_contract" },
  { label: "已签补录", value: "post_sign_record" },
  { label: "历史接管", value: "legacy_takeover" }
];

const DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const sortOptions = [
  { label: "创建时间倒序（默认）", value: "" },
  { label: "创建时间正序", value: "createdAt:asc" },
  { label: "最近生效/签订优先", value: "occurredAt:desc" },
  { label: "合同编号顺序", value: "reference:asc" },
  { label: "所属项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amount:desc" },
  { label: "金额从低到高", value: "amount:asc" }
];

const fullContractColumns: JgLedgerColumnDefinition<FullContractLedgerRow>[] = [
  { key: "relationship", label: "合同分类", defaultWidth: 112, minWidth: 100, cellRole: "short" },
  { key: "sourceMode", label: "入账来源", defaultWidth: 104, minWidth: 96, cellRole: "short" },
  { key: "reference", label: "合同编号", required: true, defaultWidth: 184, minWidth: 164, cellRole: "code", sortable: true },
  { key: "name", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "所属项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "signingParty", label: "甲方", defaultWidth: 180, minWidth: 156, cellRole: "full-name" },
  { key: "counterparty", label: "乙方", defaultWidth: 180, minWidth: 156, cellRole: "full-name" },
  { key: "initiatorName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "amount", label: "有效金额", defaultWidth: 156, minWidth: 148, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "状态", defaultWidth: 100, minWidth: 92, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "occurredAt", label: "生效/签订日期", defaultWidth: 128, minWidth: 116, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 220, minWidth: 196, cellRole: "actions", resizable: false }
];

const fullContractTablePrefs = useTablePreferences<FullContractLedgerRow>({
  pageId: "full-contract-ledger",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: fullContractColumns,
  defaultSort: DEFAULT_SORT
});

const SORT_COLUMN_TO_SERVER: Record<string, string> = {
  createdAt: "createdAt",
  occurredAt: "occurredAt",
  reference: "reference",
  projectName: "project",
  amount: "amount"
};

const SERVER_TO_SORT_COLUMN: Record<string, string> = {
  createdAt: "createdAt",
  occurredAt: "occurredAt",
  reference: "reference",
  project: "projectName",
  amount: "amount"
};

function mapSortToServer(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const serverField = SORT_COLUMN_TO_SERVER[sort.key];
  if (!serverField) return "";
  if (serverField === "createdAt" && sort.direction === "desc") return "";
  return `${serverField}:${sort.direction}`;
}

function parseServerSort(rawSort: string): PersonalTableSort | null {
  const trimmed = rawSort.trim();
  if (!trimmed) return { ...DEFAULT_SORT };
  const [rawField, rawDirection] = trimmed.split(":");
  const columnKey = SERVER_TO_SORT_COLUMN[rawField];
  if (!columnKey) return null;
  return { key: columnKey, direction: rawDirection === "asc" ? "asc" : "desc" };
}

function syncPersistedSort() {
  filters.sort = mapSortToServer(fullContractTablePrefs.sort.value);
}

watch(fullContractTablePrefs.storageKey, syncPersistedSort, { immediate: true });

function handleTableSortChange() {
  const previousSort = parseServerSort(filters.sort);
  const resolvedSort = resolveNextDefaultDescTableSort(
    fullContractTablePrefs.sort.value,
    previousSort,
    DEFAULT_SORT
  );
  if (
    fullContractTablePrefs.sort.value?.key !== resolvedSort.key ||
    fullContractTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    fullContractTablePrefs.setSort(resolvedSort);
  }
  const nextSort = mapSortToServer(resolvedSort);
  if (filters.sort === nextSort) return;
  filters.sort = nextSort;
  void loadLedger();
}

function onFilterSortChange() {
  fullContractTablePrefs.setSort(parseServerSort(filters.sort));
  void loadLedger();
}

function handlePreferencesReset() {
  if (!filters.sort) return;
  filters.sort = "";
  void loadLedger();
}

const displayedRows = computed<FullContractLedgerRow[]>(() => {
  const rows = (ledger.value?.rows ?? []) as FullContractLedgerRow[];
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

function mobileRowSubtitle(row: FullContractLedgerRow): string {
  return [
    row.projectName || "",
    relationshipShortLabel(row.relationship),
    sourceModeLabel(row.sourceMode)
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileRowParties(row: FullContractLedgerRow): JgMobileRecordParties {
  return {
    payerName: row.signingParty || "—",
    payeeName: resolveCounterpartyName(row),
    payerLabel: "甲方",
    payeeLabel: "乙方"
  };
}

function mobileRowFooterMeta(row: FullContractLedgerRow): string {
  return [row.initiatorName || "", formatBeijingDate(row.occurredAt || row.createdAt)]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

const subtotalCards = computed(() => {
  const byRel = new Map((ledger.value?.totals ?? []).map((item) => [item.relationship, item]));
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
      title: "表内合同（我方 ↔ 下游）",
      shortLabel: "表内",
      theme: "primary",
      amountPrefix: "已生效固定额",
      boundaryNote: "我方直接签约下游合同"
    },
    {
      key: "outside",
      title: "表外合同（施工企业 ↔ 下游）",
      shortLabel: "表外",
      theme: "default",
      amountPrefix: "已生效固定额",
      boundaryNote: "施工企业对外签约下游合同"
    },
    {
      key: "upward",
      title: "对上合同（施工企业 ↔ 我方）",
      shortLabel: "对上",
      theme: "warning",
      amountPrefix: "单独小计",
      boundaryNote: "内部往来，绝不并入下游总额"
    },
    {
      key: "owner",
      title: "业主主合同（业主 ↔ 施工企业）",
      shortLabel: "业主主合同",
      theme: "success",
      amountPrefix: "有效总包额",
      boundaryNote: "下游超额预警基准，不并入下游"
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
  if (rel === "inside") return "表内合同";
  if (rel === "outside") return "表外合同";
  if (rel === "upward") return "对上合同";
  if (rel === "owner") return "业主主合同";
  return "待确认分类";
}

function relationshipTheme(rel: ContractRelationship): TagTone {
  if (rel === "inside") return "primary";
  if (rel === "upward") return "warning";
  if (rel === "owner") return "success";
  if (rel === "unclassified") return "danger";
  return "default";
}

function sourceModeLabel(mode?: string): string {
  if (mode === "approved_new_contract") return "新签送审";
  if (mode === "post_sign_record") return "已签补录";
  if (mode === "legacy_takeover") return "历史接管";
  return "—";
}

function sourceModeTheme(mode?: string): TagTone {
  if (mode === "approved_new_contract") return "primary";
  if (mode === "post_sign_record") return "warning";
  return "default";
}

function formatRowAmount(row: FullContractLedgerRow): string {
  if (row.amountYuan) return formatYuanDisplay(row.amountYuan, { mode: "summary" });
  if (row.amountCents === null) return "无固定总价";
  return formatCentsDisplay(row.amountCents);
}

function resolveCounterpartyName(row: FullContractLedgerRow): string {
  const extended = row as FullContractLedgerRow & {
    contractorPartyName?: string | null;
    generalContractorNameSnapshot?: string | null;
    affiliateNameSnapshot?: string | null;
  };
  const direct =
    row.counterparty?.trim() ||
    extended.contractorPartyName?.trim() ||
    extended.generalContractorNameSnapshot?.trim() ||
    extended.affiliateNameSnapshot?.trim();
  if (direct) return direct;
  if (row.relationship === "owner") {
    const matchedEnterpriseRow = (ledger.value?.rows ?? []).find(
      (item) =>
        item.projectId === row.projectId &&
        (item.relationship === "outside" || item.relationship === "upward") &&
        item.signingParty?.trim()
    );
    if (matchedEnterpriseRow?.signingParty?.trim()) {
      return matchedEnterpriseRow.signingParty.trim();
    }
    const profileFallback = projectContractorNameByProjectId.value[row.projectId]?.trim();
    if (profileFallback) return profileFallback;
  }
  return "—";
}

function resolveContractSystemId(row: FullContractLedgerRow): string | null {
  if (row.contractId?.trim()) {
    return row.contractId.trim();
  }
  const match = /^\/合同管理\/([^/?#]+)/u.exec(row.detailPath?.trim() ?? "");
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return null;
}

function resolvePaymentContractParam(row: FullContractLedgerRow): string | null {
  const systemContractId = resolveContractSystemId(row);
  if (systemContractId) return systemContractId;
  if (row.relationship === "outside" && row.id?.trim()) {
    return row.id.trim();
  }
  return null;
}

function canInitiatePaymentRow(row: FullContractLedgerRow): boolean {
  if (!canCreatePayment.value) return false;
  if (row.relationship !== "inside" && row.relationship !== "outside") return false;
  if (!row.projectId?.trim()) return false;
  return Boolean(resolvePaymentContractParam(row));
}

function paymentWorkbenchRoute(row: FullContractLedgerRow): RouteLocationRaw {
  const contractParam = resolvePaymentContractParam(row) ?? "";
  return {
    path: "/付款工作台/新建",
    query: {
      project: row.projectId,
      contract: contractParam
    }
  };
}

function canOpenSignedChangeRow(row: FullContractLedgerRow): boolean {
  if (!canManageContracts.value) return false;
  if (row.relationship !== "inside") return false;
  return Boolean(resolveContractSystemId(row));
}

async function loadCrossCounts() {
  const seq = ++crossCountSeq;
  try {
    const result = await fetchContractLedgerCrossCounts(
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

function openReadonlySummary(row: FullContractLedgerRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

function rowOperationLabel(row: FullContractLedgerRow): string {
  if (row.relationship === "owner") {
    return canAccessSignedContractRecord.value ? "查看 / 补充协议" : "查看业主主合同";
  }
  return "查看详情";
}

function rowDetailTarget(row: FullContractLedgerRow): string | null {
  const detailPath = row.detailPath?.trim() ?? "";
  if (detailPath.startsWith("/合同管理/") || detailPath.startsWith("/合同工作台/表外对上/")) {
    return detailPath;
  }
  if (detailPath.startsWith("/历史合同接管")) {
    if (canReadTakeovers.value) return detailPath;
    const contractId = resolveContractSystemId(row);
    return contractId ? `/合同管理/${encodeURIComponent(contractId)}` : null;
  }
  if (row.relationship === "owner" && row.projectId) {
    return `/合同工作台/已签补录?type=owner&projectId=${encodeURIComponent(row.projectId)}`;
  }
  if (row.approvalApplicationId?.trim()) {
    return `/合同工作台/表外对上/${encodeURIComponent(row.approvalApplicationId.trim())}`;
  }
  if ((row.relationship === "outside" || row.relationship === "upward") && row.projectId) {
    if (canReadAffiliateSignedRecords.value) {
      return `/合同工作台/已签补录?type=${row.relationship}&projectId=${encodeURIComponent(row.projectId)}`;
    }
    if (canAccessProjectWorkbench.value) {
      return `/项目经营?projectId=${encodeURIComponent(row.projectId)}`;
    }
    return null;
  }
  const systemContractId = resolveContractSystemId(row);
  if (systemContractId) {
    return `/合同管理/${encodeURIComponent(systemContractId)}`;
  }
  if (detailPath && !detailPath.startsWith("/项目经营") && !detailPath.startsWith("/合同工作台/已签补录")) {
    return detailPath;
  }
  if (canAccessProjectWorkbench.value && row.projectId) {
    return `/项目经营?projectId=${encodeURIComponent(row.projectId)}`;
  }
  return null;
}

async function loadLedger() {
  const reqSeq = ++ledgerRequestSeq;
  loading.value = true;
  loadError.value = "";
  const querySnapshot = {
    sourceMode: filters.sourceMode,
    projectId: filters.projectId,
    companyEntityId: filters.companyEntityId,
    asOf: filters.asOf,
    keyword: filters.keyword.trim(),
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    sort: filters.sort || "createdAt:desc"
  };
  appliedFilters.value = querySnapshot;
  try {
    const nextLedger = await fetchContractRelationshipLedger({
      section: "contracts",
      ...(querySnapshot.projectId ? { projectId: querySnapshot.projectId } : {}),
      ...(querySnapshot.sourceMode ? { sourceMode: querySnapshot.sourceMode } : {}),
      ...(querySnapshot.companyEntityId ? { companyEntityId: querySnapshot.companyEntityId } : {}),
      ...(querySnapshot.asOf ? { asOf: querySnapshot.asOf } : {}),
      ...(querySnapshot.keyword ? { keyword: querySnapshot.keyword } : {}),
      ...(querySnapshot.dateFrom ? { dateFrom: querySnapshot.dateFrom } : {}),
      ...(querySnapshot.dateTo ? { dateTo: querySnapshot.dateTo } : {}),
      sort: querySnapshot.sort
    });
    if (reqSeq !== ledgerRequestSeq) return;
    ledger.value = nextLedger;
    const missingOwnerProjectIds = Array.from(
      new Set(
        (nextLedger?.rows ?? [])
          .filter((row) => row.relationship === "owner" && resolveCounterpartyName(row) === "—" && Boolean(row.projectId))
          .map((row) => row.projectId)
      )
    );
    if (canReadOperatingProfile.value && missingOwnerProjectIds.length) {
      const uncachedProjectIds = missingOwnerProjectIds.filter(
        (projectId) => !(projectId in projectContractorNameByProjectId.value)
      );
      if (uncachedProjectIds.length) {
        const profiles = await Promise.allSettled(
          uncachedProjectIds.map(async (projectId) => {
            const profile = await fetchProjectOperatingProfile(projectId);
            const name =
              profile.generalContractorCompany?.name?.trim() ||
              profile.constructionEnterprise?.name?.trim() ||
              "";
            return [projectId, name] as const;
          })
        );
        if (reqSeq !== ledgerRequestSeq) return;
        const nextMap = { ...projectContractorNameByProjectId.value };
        for (const entry of profiles) {
          if (entry.status === "fulfilled" && entry.value[1]) {
            nextMap[entry.value[0]] = entry.value[1];
          }
        }
        projectContractorNameByProjectId.value = nextMap;
      }
    }
  } catch (failure) {
    if (reqSeq !== ledgerRequestSeq) return;
    loadError.value = formatUnknownApiError(failure, "读取全口径合同总台账失败，请稍后重试");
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
      section: "contracts",
      ...(filters.relationship ? { relationship: filters.relationship } : {}),
      ...(query.sourceMode ? { sourceMode: query.sourceMode } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.companyEntityId ? { companyEntityId: query.companyEntityId } : {}),
      ...(query.asOf ? { asOf: query.asOf } : {}),
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.dateFrom ? { dateFrom: query.dateFrom } : {}),
      ...(query.dateTo ? { dateTo: query.dateTo } : {}),
      sort: query.sort || "createdAt:desc"
    });
    saveBlob(blob, "全口径合同总台账.xlsx");
    toastSuccess("全口径合同总台账已按当前筛选导出，内容仅包含当前账号可见范围。");
  } catch (failure) {
    toastError(formatUnknownApiError(failure, "导出全口径合同总台账失败，请检查权限后重试"));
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
  fullContractTablePrefs.setSort({ ...DEFAULT_SORT });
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

async function loadCompanyEntityOptions() {
  try {
    const companies = await fetchActiveCompanyEntities();
    fallbackCompanyEntities.value = companies.map((company) => ({
      id: company.id,
      name: company.name
    }));
  } catch {
    // 由台账响应 companies 字段兜底
  }
}

watch(
  () => [route.query.projectId, route.query.project, route.query.q, route.query.keyword] as const,
  () => {
    const nextProjectId = readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    const nextKeyword = readSingleRouteQuery(route.query, "q") || readSingleRouteQuery(route.query, "keyword");
    if (nextProjectId !== filters.projectId || nextKeyword !== filters.keyword) {
      filters.projectId = nextProjectId;
      filters.keyword = nextKeyword;
      void loadLedger();
    }
  }
);

onMounted(() => {
  void loadProjectOptions();
  void loadCompanyEntityOptions();
  void loadLedger();
});
</script>

<style scoped>
.full-contract-ledger {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.full-contract-ledger__cross-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  font-size: var(--jg-font-size-compact);
  line-height: var(--jg-line-height-compact);
}

.full-contract-ledger__cross-text {
  color: var(--jg-color-text-secondary);
}

.full-contract-ledger__subtotals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.full-contract-ledger__subtotals--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@media (max-width: 1023px) {
  .full-contract-ledger__subtotals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.subtotal-card {
  width: 100%;
  height: auto;
  padding: var(--jg-space-md);
  justify-content: flex-start;
  align-items: stretch;
  text-align: left;
  white-space: normal;
  background: var(--jg-color-bg-surface);
  border-color: var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  transition: border-color var(--jg-duration-fast) var(--jg-ease-standard);
}

.subtotal-card :deep(.t-button__text) {
  display: block;
  width: 100%;
  min-width: 0;
}

.full-contract-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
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
  line-height: var(--jg-line-height-compact);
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

.full-contract-ledger__head {
  min-height: 44px;
}

.full-contract-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.full-contract-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.ledger-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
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

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.full-contract-ledger :deep(.jg-filter-bar__row) {
  align-items: flex-start;
}

.full-contract-ledger :deep(.jg-filter-bar__actions) {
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

.filter-field--keyword {
  min-width: min(100%, 200px);
  max-width: 260px;
  flex: 1 1 220px;
}

@media (max-width: 767px) {
  .full-contract-ledger__subtotals {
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
  .filter-field--select,
  .filter-field--keyword {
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

.full-contract-mobile-list {
  padding: var(--jg-space-sm) var(--jg-space-md) var(--jg-space-md);
}
</style>
