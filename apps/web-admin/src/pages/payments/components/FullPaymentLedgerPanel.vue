<template>
  <section
    class="full-payment-ledger"
    aria-label="全口径已实付合同付款台账"
  >
    <JgPageHeader title="合同付款台账">
      <template
        v-if="canOpenFundsWorkbench || canExportLedger"
        #actions
      >
        <t-button
          v-if="canOpenFundsWorkbench"
          variant="outline"
          size="medium"
          data-testid="payment-ledger-funds-workbench-btn"
          @click="router.push('/统一资金办理工作台')"
        >
          前往资金办理工作台
        </t-button>
        <t-button
          v-if="canExportLedger"
          variant="outline"
          size="medium"
          :disabled="loading || Boolean(loadError)"
          :loading="exporting"
          data-testid="payment-ledger-export-btn"
          @click="exportFilteredLedger"
        >
          导出当前筛选
        </t-button>
      </template>
    </JgPageHeader>

    <div
      class="full-payment-ledger__cross-bar"
      role="status"
      data-testid="payment-ledger-cross-link-bar"
    >
      <span class="full-payment-ledger__cross-text">
        本台账仅统计已实际付出的净额事实（含历史接管期初、表外施工方实付、代付与暂付转挂，已扣除退款与更正，不含审批中与未付申请）；当前范围内另有 {{ inProgressTotalDisplay }} 笔付款申请正在审批或待付中
      </span>
      <JgBusinessRecordLink
        :to="workbenchInProgressRoute"
        size="small"
        label="前往付款工作台跟进 →"
        :new-tab="false"
        data-testid="payment-ledger-cross-workbench-link"
      />
    </div>

    <t-alert
      v-if="isSelectedProjectSelfOperated"
      theme="info"
      :close="false"
      message="当前所选项目为我方自营总包项目，仅包含表内合同实付与无合同支出，无表外施工企业实付。"
    />

    <div
      class="full-payment-ledger__subtotals"
      :class="isSelectedProjectSelfOperated ? 'full-payment-ledger__subtotals--two' : 'full-payment-ledger__subtotals--three'"
      role="group"
      aria-label="分口径正式实付小计"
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
            {{ card.unknownCount > 0 ? `另含 ${card.unknownCount} 笔金额待核对` : card.boundaryNote }}
          </span>
        </span>
      </t-button>
    </div>

    <t-alert
      v-if="unclassifiedCount > 0"
      theme="warning"
      :close="false"
      data-testid="payment-ledger-unclassified-alert"
      :message="`另有 ${unclassifiedCount} 笔「待确认分类」实付未归入上述分类，点击筛选核对`"
    >
      <template #operation>
        <t-button
          size="small"
          variant="text"
          theme="primary"
          data-testid="payment-ledger-unclassified-btn"
          @click="toggleUnclassifiedFilter"
        >
          {{ filters.relationship === "unclassified" ? "取消筛选" : "点击筛选核对" }}
        </t-button>
      </template>
    </t-alert>

    <section
      class="jg-ledger-card"
      aria-labelledby="full-payment-ledger-title"
    >
      <div class="jg-ledger-card__tabs full-payment-ledger__head">
        <h2 id="full-payment-ledger-title">
          已实付合同付款总台账
          <JgBusinessHelp
            title="合同付款台账口径说明"
            text="本台账仅汇集当前授权范围内已实际付出的净额事实（我方实付、历史接管期初、表外施工企业实付、跨主体代付与暂付款转挂，已扣除退款与已确认更正），绝不含审批中或未付申请，绝不将对上收款混入付款；不同签约关系分别小计、绝不混加。"
          />
        </h2>
        <span class="full-payment-ledger__count">
          {{ loadError ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}
        </span>
      </div>

      <JgFilterBar
        v-model:keyword="filters.keyword"
        v-model:expanded="showMoreFilters"
        title="合同付款台账筛选"
        filter-mode="server"
        keyword-placeholder="搜索付款编号、合同、项目、原债务主体或收款方"
        keyword-aria-label="搜索付款编号、合同、项目、原债务主体或收款方"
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
          <span class="sr-only">实付来源</span>
          <t-select
            v-model="filters.sourceMode"
            :options="sourceModeOptions"
            placeholder="全部实付来源"
            aria-label="按实付来源筛选"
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
              placeholder="默认查全部已实付"
              aria-label="选择统计基准日"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>实际付款开始日期</span>
            <t-date-picker
              v-model="filters.dateFrom"
              value-type="YYYY-MM-DD"
              aria-label="筛选实际付款开始日期"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>实际付款结束日期</span>
            <t-date-picker
              v-model="filters.dateTo"
              value-type="YYYY-MM-DD"
              aria-label="筛选实际付款结束日期"
              clearable
              @change="loadLedger"
            />
          </label>
          <label class="filter-field">
            <span>排序</span>
            <t-select
              v-model="filters.sort"
              :options="sortOptions"
              aria-label="选择合同付款台账排序方式"
              @change="onFilterSortChange"
            />
          </label>
        </template>
      </JgFilterBar>

      <BusinessFeedback
        v-if="loadError"
        class="data-feedback"
        state="error"
        title="合同付款台账读取失败"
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
            :preferences="fullPaymentTablePrefs"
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
                :label="paymentSourceLabel(row)"
                :tone="paymentSourceTheme(row)"
                size="small"
                :dot="false"
              />
            </template>
            <template #reference="{ row }">
              <div class="payment-ref-cell">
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
                <span
                  v-if="row.name && row.name !== row.reference"
                  class="payment-ref-cell__sub"
                >
                  {{ row.name }}
                </span>
              </div>
            </template>
            <template #payerSummary="{ row }">
              <div class="payment-payer-cell">
                <span class="payment-payer-cell__debtor">
                  原债务主体：{{ row.signingParty || "待核对" }}
                </span>
                <span
                  v-if="isProxyPayerRow(row)"
                  class="payment-payer-cell__proxy"
                  data-testid="payment-ledger-proxy-badge"
                >
                  实际付款方（代付）：{{ row.actualPayer }}
                </span>
                <span
                  v-else-if="row.actualPayer"
                  class="payment-payer-cell__actual"
                >
                  实际付款方：{{ row.actualPayer }}
                </span>
              </div>
            </template>
            <template #counterparty="{ row }">
              {{ row.counterparty || "—" }}
            </template>
            <template #amount="{ row }">
              <div class="payment-amount-cell">
                <strong class="jg-money">{{ formatRowAmount(row) }}</strong>
                <span
                  v-if="row.documentAmountCents"
                  class="payment-amount-cell__note"
                >
                  原文书 {{ formatCentsDisplay(row.documentAmountCents) }}（{{ row.amountLabel || "不计对外付款" }}）
                </span>
              </div>
            </template>
            <template #occurredAt="{ row }">
              <span class="payment-tabular">{{ formatBeijingDate(row.occurredAt) }}</span>
            </template>
            <template #voucherStatus="{ row }">
              <JgStatusTag
                :label="voucherStatusLabel(row)"
                :tone="voucherStatusTheme(row)"
                size="small"
              />
            </template>
            <template #initiatorName="{ row }">
              {{ row.initiatorName || "—" }}
            </template>
            <template #createdAt="{ row }">
              <span class="payment-tabular">{{ formatBeijingDateTime(row.createdAt) }}</span>
            </template>
            <template #operation="{ row }">
              <div class="ledger-row-actions">
                <JgBusinessRecordLink
                  v-if="rowDetailTarget(row)"
                  :new-tab="false"
                  :to="rowDetailTarget(row)"
                  size="small"
                  label="查看原单"
                />
                <t-link
                  v-else
                  theme="primary"
                  size="small"
                  data-testid="payment-ledger-readonly-summary-btn"
                  @click="openReadonlySummary(row)"
                >
                  查看摘要
                </t-link>
              </div>
            </template>
          </JgLedgerTable>

          <JgResultState
            v-else
            empty-title="当前筛选条件下暂无已实付记录"
            empty-description="本台账仅展示已实际付出的净额事实；审批中或已批待付申请请前往「付款工作台」查看。"
            :empty-actions="[{ label: '前往付款工作台', to: '/付款工作台' }]"
          />
        </div>

        <div
          v-else
          class="jg-mobile-record-list full-payment-mobile-list"
          :aria-busy="loading"
        >
          <div
            v-if="displayedRows.length"
            class="full-payment-mobile-cards"
          >
            <JgMobileRecordCard
              v-for="row in displayedRows"
              :key="row.id"
              :title="row.name || row.reference || '合同实付记录'"
              :code="row.reference && row.reference !== '—' ? row.reference : undefined"
              :subtitle="mobileRowSubtitle(row)"
              :status-label="voucherStatusLabel(row)"
              :status-tone="voucherStatusTheme(row)"
              status-variant="dot"
              :amount="formatRowAmount(row)"
              amount-label="实付净额"
              :parties="mobileRowParties(row)"
              :facts="mobileRowFacts(row)"
              :footer-meta="mobileRowFooterMeta(row)"
            >
              <template #actions>
                <JgBusinessRecordLink
                  v-if="rowDetailTarget(row)"
                  :new-tab="false"
                  :to="rowDetailTarget(row)"
                  appearance="mobile-primary"
                  size="small"
                  label="查看原单"
                />
                <t-button
                  v-else
                  size="small"
                  variant="outline"
                  theme="primary"
                  @click="openReadonlySummary(row)"
                >
                  查看摘要
                </t-button>
              </template>
            </JgMobileRecordCard>
          </div>
          <JgResultState
            v-else-if="!loading"
            empty-title="当前筛选条件下暂无已实付记录"
            empty-description="本台账仅展示已实际付出的净额事实；审批中或已批待付申请请前往「付款工作台」查看。"
            :empty-actions="[{ label: '前往付款工作台', to: '/付款工作台' }]"
          />
        </div>
      </div>
    </section>

    <t-dialog
      v-model:visible="readonlySummaryVisible"
      attach="body"
      header="已实付记录只读摘要"
      :footer="false"
      width="560px"
      destroy-on-close
    >
      <dl
        v-if="readonlySummaryRow"
        class="readonly-summary-grid"
        data-testid="payment-ledger-readonly-dialog"
      >
        <div class="readonly-summary-item">
          <dt>合同分类</dt>
          <dd>{{ relationshipShortLabel(readonlySummaryRow.relationship) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>实付来源</dt>
          <dd>{{ paymentSourceLabel(readonlySummaryRow) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>付款编号 / 依据</dt>
          <dd class="jg-mono-code">
            {{ readonlySummaryRow.reference || "—" }}
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>关联合同 / 事项</dt>
          <dd>{{ readonlySummaryRow.name || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>所属项目</dt>
          <dd>{{ readonlySummaryRow.projectName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>实付净额</dt>
          <dd class="jg-money">
            {{ formatRowAmount(readonlySummaryRow) }}
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>原债务主体</dt>
          <dd>{{ readonlySummaryRow.signingParty || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>实际付款方</dt>
          <dd>
            {{ readonlySummaryRow.actualPayer || readonlySummaryRow.signingParty || "—" }}
            <span v-if="isProxyPayerRow(readonlySummaryRow)">（代付）</span>
          </dd>
        </div>
        <div class="readonly-summary-item">
          <dt>收款方</dt>
          <dd>{{ readonlySummaryRow.counterparty || "—" }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>实际付款日期</dt>
          <dd>{{ formatBeijingDate(readonlySummaryRow.occurredAt) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>凭证状态</dt>
          <dd>{{ voucherStatusLabel(readonlySummaryRow) }}</dd>
        </div>
        <div class="readonly-summary-item">
          <dt>经办 / 登记人</dt>
          <dd>{{ readonlySummaryRow.initiatorName || "—" }}</dd>
        </div>
        <div class="readonly-summary-item readonly-summary-item--full">
          <dt>口径说明</dt>
          <dd>{{ readonlySummaryRow.accountingEffect || "已实际付出的净额事实" }}</dd>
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
  type ContractRelationshipLedger
} from "@jiangkong/shared-domain";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import {
  exportContractRelationshipLedger,
  fetchContractRelationshipLedger,
  type ContractRelationshipLedgerRowWithContractId,
  type PaymentLedgerSourceMode
} from "../../../api/contract-relationship-ledger.api";
import {
  fetchPaymentLedgerCrossCounts,
  fetchProjects,
  saveBlob,
  type PaymentLedgerCrossCountsResponse
} from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../../api/project-operating-profile.api";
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
import { formatBeijingDate, formatBeijingDateTime } from "../../../lib/date-display";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { formatCentsDisplay, formatYuanDisplay } from "../../../lib/money";
import { readSingleRouteQuery } from "../../../lib/new-tab-navigation";
import { canReadHistoricalContractTakeovers } from "../../business-readonly-access";
import { resolveNextPaymentTableSort } from "../payment-list.config";

type TagTone = "default" | "primary" | "warning" | "danger" | "success";
type PaymentMainCategory = "inside" | "outside" | "non_contract";
type FullPaymentLedgerRow = ContractRelationshipLedgerRowWithContractId;

const props = defineProps<{
  canExportLedger: boolean;
  initialPaymentQuery?: string;
}>();

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const actorRoleKeys = computed(() => auth.user?.roleKeys ?? []);
const allActorRoleKeys = computed(() => [
  ...(auth.user?.roleKeys ?? []),
  ...(auth.user?.globalRoleKeys ?? [])
]);

const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);

const canReadOperatingProfile = computed(() =>
  allActorRoleKeys.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canOpenFundsWorkbench = computed(() =>
  hasNavigationEntryAccess("fund_handling_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessProjectWorkbench = computed(() =>
  hasNavigationEntryAccess("project_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canReadTakeovers = computed(() =>
  canReadHistoricalContractTakeovers(actorRoleKeys.value)
);
const canAccessTempAdvance = computed(() =>
  hasNavigationEntryAccess("temporary_contract_advance", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);

const isCompact = useCompactViewport();
const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const showMoreFilters = ref(false);
const ledger = ref<ContractRelationshipLedger | null>(null);
const crossCounts = ref<PaymentLedgerCrossCountsResponse | null>(null);
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const fallbackCompanyEntities = ref<Array<{ id: string; name: string }>>([]);
const isSelectedProjectSelfOperated = ref(false);
const readonlySummaryVisible = ref(false);
const readonlySummaryRow = ref<FullPaymentLedgerRow | null>(null);
let projectProfileSeq = 0;
let crossCountSeq = 0;
let ledgerRequestSeq = 0;

const appliedFilters = ref<{
  sourceMode: "" | PaymentLedgerSourceMode;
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
  sort: "occurredAt:desc"
});

function resolveInitialKeyword(): string {
  return (
    props.initialPaymentQuery?.trim() ||
    readSingleRouteQuery(route.query, "payment") ||
    readSingleRouteQuery(route.query, "q") ||
    readSingleRouteQuery(route.query, "keyword")
  );
}

const filters = reactive<{
  relationship: "" | ContractRelationship;
  sourceMode: "" | PaymentLedgerSourceMode;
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
  keyword: resolveInitialKeyword(),
  dateFrom: readSingleRouteQuery(route.query, "dateFrom"),
  dateTo: readSingleRouteQuery(route.query, "dateTo"),
  sort: ""
});

const allLedgerRows = computed<FullPaymentLedgerRow[]>(() =>
  ((ledger.value?.rows ?? []) as FullPaymentLedgerRow[]).filter(
    (row) => row.relationship !== "upward" && row.relationship !== "owner"
  )
);

const unclassifiedCount = computed(() => {
  const fromTotals = (ledger.value?.totals ?? []).find((item) => item.relationship === "unclassified")?.count;
  if (typeof fromTotals === "number") return fromTotals;
  return allLedgerRows.value.filter((row) => row.relationship === "unclassified").length;
});

const inProgressTotalDisplay = computed(() => crossCounts.value?.inProgressTotal ?? 0);

const workbenchInProgressRoute = computed<RouteLocationRaw>(() => ({
  path: "/付款工作台",
  ...(filters.projectId ? { query: { projectId: filters.projectId } } : {})
}));

const categoryOptions = computed(() => {
  const options: Array<{ label: string; value: "" | ContractRelationship }> = [
    { label: "全部合同分类", value: "" },
    { label: "表内合同实付（我方 ↔ 下游）", value: "inside" }
  ];
  if (!isSelectedProjectSelfOperated.value) {
    options.push({ label: "表外合同实付（施工企业 ↔ 下游）", value: "outside" });
  }
  options.push({ label: "无合同/其他支出", value: "non_contract" });
  if (unclassifiedCount.value > 0 || filters.relationship === "unclassified") {
    options.push({ label: "待确认分类", value: "unclassified" });
  }
  return options;
});

const sourceModeOptions = computed<ReadonlyArray<{ label: string; value: "" | PaymentLedgerSourceMode }>>(() => {
  const options: Array<{ label: string; value: "" | PaymentLedgerSourceMode }> = [
    { label: "全部实付来源", value: "" },
    { label: "我方实付", value: "company_execution" },
    { label: "历史接管期初", value: "legacy_takeover" }
  ];
  if (!isSelectedProjectSelfOperated.value) {
    options.push({ label: "表外施工企业实付", value: "affiliate_payment" });
  }
  options.push(
    { label: "跨主体代付", value: "proxy_execution" },
    { label: "暂付款转挂", value: "temp_advance_conversion" }
  );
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

const DEFAULT_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

const sortOptions = [
  { label: "实际付款日期倒序（默认）", value: "" },
  { label: "实际付款日期正序", value: "occurredAt:asc" },
  { label: "创建时间倒序", value: "createdAt:desc" },
  { label: "创建时间正序", value: "createdAt:asc" },
  { label: "实付金额从高到低", value: "amount:desc" },
  { label: "实付金额从低到高", value: "amount:asc" },
  { label: "付款编号顺序", value: "reference:asc" },
  { label: "所属项目顺序", value: "project:asc" }
];

const fullPaymentColumns: JgLedgerColumnDefinition<FullPaymentLedgerRow>[] = [
  { key: "relationship", label: "合同分类", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "sourceMode", label: "实付来源", defaultWidth: 124, minWidth: 108, cellRole: "short" },
  { key: "reference", label: "编号 / 关联合同", required: true, defaultWidth: 216, minWidth: 180, cellRole: "full-name", sortable: true },
  { key: "projectName", label: "所属项目", defaultWidth: 188, minWidth: 152, cellRole: "full-name", sortable: true },
  { key: "payerSummary", label: "原债务主体与实际付款方", defaultWidth: 236, minWidth: 196, cellRole: "full-name" },
  { key: "counterparty", label: "收款方", defaultWidth: 176, minWidth: 148, cellRole: "full-name" },
  { key: "amount", label: "实付净额（元）", defaultWidth: 156, minWidth: 144, align: "right", cellRole: "money", sortable: true },
  { key: "occurredAt", label: "实际付款日期", defaultWidth: 128, minWidth: 116, cellRole: "time", sortable: true },
  { key: "voucherStatus", label: "凭证状态", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "initiatorName", label: "经办人", defaultVisible: false, defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "createdAt", label: "登记时间", defaultVisible: false, defaultWidth: 156, minWidth: 144, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 104, minWidth: 92, cellRole: "actions", resizable: false }
];

const fullPaymentTablePrefs = useTablePreferences<FullPaymentLedgerRow>({
  pageId: "full-payment-ledger",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: fullPaymentColumns,
  defaultSort: DEFAULT_SORT
});

const SORT_COLUMN_TO_SERVER: Record<string, string> = {
  occurredAt: "occurredAt",
  createdAt: "createdAt",
  reference: "reference",
  projectName: "project",
  amount: "amount"
};

const SERVER_TO_SORT_COLUMN: Record<string, string> = {
  occurredAt: "occurredAt",
  createdAt: "createdAt",
  reference: "reference",
  project: "projectName",
  amount: "amount"
};

function mapSortToServer(sort: PersonalTableSort | null): string {
  if (!sort) return "";
  const serverField = SORT_COLUMN_TO_SERVER[sort.key];
  if (!serverField) return "";
  if (serverField === "occurredAt" && sort.direction === "desc") return "";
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
  filters.sort = mapSortToServer(fullPaymentTablePrefs.sort.value);
}

watch(fullPaymentTablePrefs.storageKey, syncPersistedSort, { immediate: true });

function handleTableSortChange() {
  const previousSort = parseServerSort(filters.sort);
  const resolvedSort = resolveNextPaymentTableSort(
    fullPaymentTablePrefs.sort.value,
    previousSort,
    DEFAULT_SORT
  );
  if (
    fullPaymentTablePrefs.sort.value?.key !== resolvedSort.key ||
    fullPaymentTablePrefs.sort.value?.direction !== resolvedSort.direction
  ) {
    fullPaymentTablePrefs.setSort(resolvedSort);
  }
  const nextSort = mapSortToServer(resolvedSort);
  if (filters.sort === nextSort) return;
  filters.sort = nextSort;
  void loadLedger();
}

function onFilterSortChange() {
  fullPaymentTablePrefs.setSort(parseServerSort(filters.sort));
  void loadLedger();
}

function handlePreferencesReset() {
  if (!filters.sort) return;
  filters.sort = "";
  void loadLedger();
}

const displayedRows = computed<FullPaymentLedgerRow[]>(() => {
  const rows = allLedgerRows.value;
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

const subtotalCards = computed(() => {
  const byRel = new Map((ledger.value?.totals ?? []).map((item) => [item.relationship, item]));
  const specs: Array<{
    key: PaymentMainCategory;
    title: string;
    shortLabel: string;
    theme: TagTone;
    amountPrefix: string;
    boundaryNote: string;
  }> = [
    {
      key: "inside",
      title: "表内合同实付（我方 ↔ 下游）",
      shortLabel: "表内",
      theme: "primary",
      amountPrefix: "净实付总额",
      boundaryNote: "我方直接签约下游合同净实付"
    },
    {
      key: "outside",
      title: "表外合同实付（施工企业 ↔ 下游）",
      shortLabel: "表外",
      theme: "default",
      amountPrefix: "净实付总额",
      boundaryNote: "施工企业对外签约下游实付净额"
    },
    {
      key: "non_contract",
      title: "无合同/其他支出（非合同业务）",
      shortLabel: "无合同",
      theme: "warning",
      amountPrefix: "净实付总额",
      boundaryNote: "无合同特殊项目支出实付净额"
    }
  ];
  const visibleSpecs = isSelectedProjectSelfOperated.value
    ? specs.filter((spec) => spec.key !== "outside")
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
  if (rel === "non_contract") return "无合同支出";
  return "待确认分类";
}

function relationshipTheme(rel: ContractRelationship): TagTone {
  if (rel === "inside") return "primary";
  if (rel === "non_contract") return "warning";
  if (rel === "unclassified") return "danger";
  return "default";
}

function resolveEffectivePaymentSource(row: FullPaymentLedgerRow): PaymentLedgerSourceMode {
  if (
    row.sourceMode === "company_execution" ||
    row.sourceMode === "legacy_takeover" ||
    row.sourceMode === "affiliate_payment" ||
    row.sourceMode === "proxy_execution" ||
    row.sourceMode === "temp_advance_conversion"
  ) {
    return row.sourceMode;
  }
  const detailPath = row.detailPath?.trim() ?? "";
  const effect = row.accountingEffect ?? "";
  if (detailPath.startsWith("/历史合同接管") || row.id.startsWith("simple-opening-paid:") || effect.includes("历史")) {
    return "legacy_takeover";
  }
  if (detailPath.startsWith("/待补合同暂付款/") || row.id.startsWith("temp-advance-conversion:") || effect.includes("暂付款转挂")) {
    return "temp_advance_conversion";
  }
  if (effect.includes("代付") || effect.includes("归还代付")) {
    return "proxy_execution";
  }
  if (effect.includes("施工企业实际付款") || row.relationship === "outside") {
    return "affiliate_payment";
  }
  return "company_execution";
}

function paymentSourceLabel(row: FullPaymentLedgerRow): string {
  const mode = resolveEffectivePaymentSource(row);
  if (mode === "company_execution") return "我方实付";
  if (mode === "legacy_takeover") return "历史接管期初";
  if (mode === "affiliate_payment") return "表外施工企业实付";
  if (mode === "proxy_execution") return "跨主体代付";
  if (mode === "temp_advance_conversion") return "暂付款转挂";
  return "我方实付";
}

function paymentSourceTheme(row: FullPaymentLedgerRow): TagTone {
  const mode = resolveEffectivePaymentSource(row);
  if (mode === "company_execution") return "primary";
  if (mode === "proxy_execution" || mode === "temp_advance_conversion") return "warning";
  return "default";
}

function isProxyPayerRow(row: FullPaymentLedgerRow): boolean {
  const debtor = row.signingParty?.trim() ?? "";
  const actual = row.actualPayer?.trim() ?? "";
  if (!actual || !debtor || actual === debtor) return false;
  if (actual.includes("待核对") || debtor.includes("待核对")) return false;
  return true;
}

function voucherStatusLabel(row: FullPaymentLedgerRow): string {
  if (row.voucherStatusLabel?.trim()) return row.voucherStatusLabel.trim();
  if (row.voucherStatus === "uploaded") return "已传凭证";
  if (row.voucherStatus === "pending") return "待补凭证";
  if (row.voucherStatus === "exempt") return "免传凭证";
  if (row.voucherStatus === "not_applicable") return "历史/不适用";
  const source = resolveEffectivePaymentSource(row);
  if (source === "legacy_takeover") return "历史接管期初";
  return row.statusLabel || "已确认";
}

function voucherStatusTheme(row: FullPaymentLedgerRow): TagTone {
  if (row.voucherStatus === "uploaded") return "success";
  if (row.voucherStatus === "pending") return "warning";
  if (row.voucherStatus === "exempt" || row.voucherStatus === "not_applicable") return "default";
  return "success";
}

function formatRowAmount(row: FullPaymentLedgerRow): string {
  if (row.amountYuan) return formatYuanDisplay(row.amountYuan, { mode: "summary" });
  if (row.amountCents === null) return "待核对";
  return formatCentsDisplay(row.amountCents);
}

function rowDetailTarget(row: FullPaymentLedgerRow): string | null {
  const detailPath = row.detailPath?.trim() ?? "";
  if (detailPath.startsWith("/付款管理/")) {
    return detailPath;
  }
  if (row.paymentRequestId?.trim()) {
    return `/付款管理/${encodeURIComponent(row.paymentRequestId.trim())}`;
  }
  if (detailPath.startsWith("/历史合同接管")) {
    return canReadTakeovers.value ? detailPath : null;
  }
  if (detailPath.startsWith("/待补合同暂付款/")) {
    return canAccessTempAdvance.value ? detailPath : null;
  }
  if (detailPath.startsWith("/项目经营")) {
    return canAccessProjectWorkbench.value ? detailPath : null;
  }
  if (detailPath.startsWith("/合同管理/")) {
    return detailPath;
  }
  return null;
}

function mobileRowSubtitle(row: FullPaymentLedgerRow): string {
  return [
    row.projectName || "",
    relationshipShortLabel(row.relationship),
    paymentSourceLabel(row)
  ]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function mobileRowParties(row: FullPaymentLedgerRow): JgMobileRecordParties {
  return {
    payerName: row.actualPayer || row.signingParty || "待核对",
    payeeName: row.counterparty || "待核对",
    payerLabel: isProxyPayerRow(row) ? "实际付款方（代付）" : "付款方",
    payeeLabel: "收款方"
  };
}

function mobileRowFacts(row: FullPaymentLedgerRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (isProxyPayerRow(row)) {
    facts.push({
      key: "debtor",
      label: "原债务主体",
      value: row.signingParty || "待核对",
      fullWidth: true
    });
  }
  if (row.documentAmountCents) {
    facts.push({
      key: "docAmount",
      label: row.amountLabel || "原文书金额",
      value: formatCentsDisplay(row.documentAmountCents),
      fullWidth: true
    });
  }
  return facts;
}

function mobileRowFooterMeta(row: FullPaymentLedgerRow): string {
  return [row.initiatorName || "", formatBeijingDate(row.occurredAt || row.createdAt)]
    .filter((item) => item && item !== "—")
    .join(" · ");
}

function toggleCategoryCard(key: PaymentMainCategory) {
  filters.relationship = filters.relationship === key ? "" : key;
}

function toggleUnclassifiedFilter() {
  filters.relationship = filters.relationship === "unclassified" ? "" : "unclassified";
}

function openReadonlySummary(row: FullPaymentLedgerRow) {
  readonlySummaryRow.value = row;
  readonlySummaryVisible.value = true;
}

async function loadCrossCounts() {
  const seq = ++crossCountSeq;
  try {
    const result = await fetchPaymentLedgerCrossCounts(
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
      if (selfOperated) {
        if (filters.relationship === "outside") {
          filters.relationship = "";
        }
        if (filters.sourceMode === "affiliate_payment") {
          filters.sourceMode = "";
          void loadLedger();
        }
      }
    } catch {
      if (seq !== projectProfileSeq) return;
      isSelectedProjectSelfOperated.value = false;
    }
  },
  { immediate: true }
);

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
    sort: filters.sort || "occurredAt:desc"
  };
  appliedFilters.value = querySnapshot;
  try {
    const nextLedger = await fetchContractRelationshipLedger({
      section: "payments",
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
  } catch (failure) {
    if (reqSeq !== ledgerRequestSeq) return;
    loadError.value = formatUnknownApiError(failure, "读取合同付款台账失败，请稍后重试");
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
      section: "payments",
      ...(filters.relationship ? { relationship: filters.relationship } : {}),
      ...(query.sourceMode ? { sourceMode: query.sourceMode } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.companyEntityId ? { companyEntityId: query.companyEntityId } : {}),
      ...(query.asOf ? { asOf: query.asOf } : {}),
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.dateFrom ? { dateFrom: query.dateFrom } : {}),
      ...(query.dateTo ? { dateTo: query.dateTo } : {}),
      sort: query.sort || "occurredAt:desc"
    });
    saveBlob(blob, "合同付款台账.xlsx");
    toastSuccess("合同付款台账已按当前筛选导出，内容仅包含当前账号可见范围。");
  } catch (failure) {
    toastError(formatUnknownApiError(failure, "导出合同付款台账失败，请检查权限后重试"));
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
  fullPaymentTablePrefs.setSort({ ...DEFAULT_SORT });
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
    projectOptions.value = [];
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
    fallbackCompanyEntities.value = [];
  }
}

watch(
  () => [route.query.projectId, route.query.project, route.query.payment, route.query.q, route.query.keyword] as const,
  () => {
    const nextProjectId = readSingleRouteQuery(route.query, "projectId") || readSingleRouteQuery(route.query, "project");
    const nextKeyword = resolveInitialKeyword();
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
.full-payment-ledger {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.full-payment-ledger__cross-bar {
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

.full-payment-ledger__cross-text {
  color: var(--jg-color-text-secondary);
}

.full-payment-ledger__subtotals {
  display: grid;
  gap: var(--jg-space-sm);
}

.full-payment-ledger__subtotals--three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.full-payment-ledger__subtotals--two {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@media (max-width: 1023px) {
  .full-payment-ledger__subtotals--three {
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

.full-payment-ledger__head {
  min-height: 44px;
}

.full-payment-ledger__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.full-payment-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.payment-ref-cell,
.payment-payer-cell,
.payment-amount-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.payment-amount-cell {
  justify-items: end;
}

.payment-ref-cell__sub,
.payment-payer-cell__actual,
.payment-amount-cell__note {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
  line-height: var(--jg-line-height-compact);
}

.payment-payer-cell__debtor {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.payment-payer-cell__proxy {
  color: var(--jg-status-warning-ink);
  font-size: var(--jg-font-size-mini);
  font-weight: var(--jg-font-weight-medium);
}

.payment-tabular {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ledger-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.full-payment-mobile-cards {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm);
}

.full-payment-mobile-list {
  padding: var(--jg-space-sm) var(--jg-space-md) var(--jg-space-md);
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

.full-payment-ledger :deep(.jg-filter-bar__row) {
  align-items: flex-start;
}

.full-payment-ledger :deep(.jg-filter-bar__actions) {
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

.filter-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.data-feedback {
  margin: var(--jg-space-md);
}

@media (max-width: 767px) {
  .full-payment-ledger__subtotals--three,
  .full-payment-ledger__subtotals--two {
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
</style>
