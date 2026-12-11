<template>
  <section
    class="full-settlement-ledger"
    aria-label="全口径已确认结算台账"
  >
    <t-alert
      theme="info"
      message="全口径结算台账汇集当前授权范围内全部已确认/已生效结算（含历史接管期初、已签结算登记、表外/对上/业主补录结算及旧系统结算），不含草稿与待复核单据；4 类签约关系分别独立小计，绝不跨关系混加，导出 Excel 亦不跨关系求和。"
    />

    <div
      class="full-settlement-ledger__subtotals"
      aria-label="4 类结算独立分口径小计"
    >
      <t-card
        v-for="card in subtotalCards"
        :key="card.key"
        :bordered="true"
        class="subtotal-card"
        :class="{ 'is-active': filters.relationship === card.key }"
        @click="toggleCategoryCard(card.key)"
      >
        <div class="subtotal-card__body">
          <div class="subtotal-card__head">
            <span class="subtotal-card__title">{{ card.title }}</span>
            <t-tag
              size="small"
              variant="light"
              :theme="card.theme"
            >
              {{ card.shortLabel }}
            </t-tag>
          </div>
          <strong class="subtotal-card__value">{{ card.count }} 笔</strong>
          <span class="subtotal-card__meta">
            {{ card.amountPrefix }} {{ card.amountText }}
          </span>
          <span class="subtotal-card__note">
            {{ card.unknownCount > 0 ? `另含 ${card.unknownCount} 笔金额待确定（不计作 ¥0.00）` : card.boundaryNote }}
          </span>
        </div>
      </t-card>
    </div>

    <section
      class="jg-ledger-card"
      aria-labelledby="full-settlement-ledger-title"
    >
      <div class="jg-ledger-card__tabs full-settlement-ledger__head">
        <h2 id="full-settlement-ledger-title">
          已确认结算台账
        </h2>
        <span class="full-settlement-ledger__count">
          {{ loadError ? "当前记录暂不可用" : `当前显示 ${displayedRows.length} 条` }}
        </span>
      </div>

      <JgFilterBar
        title="全口径结算台账筛选"
        filter-mode="server"
        embedded
      >
        <template #actions>
          <t-button
            variant="outline"
            size="small"
            :aria-expanded="showMoreFilters"
            @click="showMoreFilters = !showMoreFilters"
          >
            {{ showMoreFilters ? "收起筛选" : "更多筛选" }}
          </t-button>
          <t-button
            v-if="canExportLedger"
            variant="outline"
            size="small"
            :disabled="loading || Boolean(loadError)"
            :loading="exporting"
            @click="exportFilteredLedger"
          >
            导出当前筛选
          </t-button>
          <t-button
            variant="text"
            size="small"
            @click="resetFilters"
          >
            重置
          </t-button>
          <t-button
            theme="primary"
            variant="outline"
            size="small"
            :loading="loading"
            @click="loadLedger"
          >
            查询
          </t-button>
        </template>

        <label class="filter-field filter-field--keyword">
          <span class="sr-only">关键词</span>
          <t-input
            v-model="filters.keyword"
            placeholder="搜索结算编号、合同、项目或甲乙方"
            clearable
            @enter="loadLedger"
          />
        </label>
        <label class="filter-field">
          <span class="sr-only">签约关系</span>
          <t-select
            v-model="filters.relationship"
            :options="categoryOptions"
            placeholder="全部签约关系"
          />
        </label>
        <label class="filter-field">
          <span class="sr-only">结算来源</span>
          <t-select
            v-model="filters.sourceMode"
            :options="sourceModeOptions"
            placeholder="全部结算来源"
            @change="loadLedger"
          />
        </label>
        <label :class="['filter-field', { 'jg-desktop-record-list': !showMoreFilters }]">
          <span class="sr-only">所属项目</span>
          <t-select
            v-model="filters.projectId"
            :options="projectOptions"
            filterable
            clearable
            placeholder="全部项目"
            @change="loadLedger"
          />
        </label>
        <label
          v-show="showMoreFilters"
          class="filter-field"
        >
          <span>开始日期</span>
          <t-date-picker
            v-model="filters.dateFrom"
            value-type="YYYY-MM-DD"
            clearable
            @change="loadLedger"
          />
        </label>
        <label
          v-show="showMoreFilters"
          class="filter-field"
        >
          <span>结束日期</span>
          <t-date-picker
            v-model="filters.dateTo"
            value-type="YYYY-MM-DD"
            clearable
            @change="loadLedger"
          />
        </label>
        <label
          v-show="showMoreFilters"
          class="filter-field"
        >
          <span>排序</span>
          <t-select
            v-model="filters.sort"
            :options="sortOptions"
            @change="loadLedger"
          />
        </label>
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
        <div class="jg-table-region jg-table-region--wide jg-ledger-card__table jg-desktop-record-list">
          <t-table
            v-if="loading || displayedRows.length"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="columns"
            :data="displayedRows"
            :loading="loading"
            :loading-props="{ delay: 200 }"
          >
            <template #relationship="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="relationshipTheme(row.relationship)"
              >
                {{ relationshipShortLabel(row.relationship) }}
              </t-tag>
            </template>
            <template #sourceMode="{ row }">
              <t-tag
                size="small"
                variant="light"
                :theme="sourceModeTheme(row.sourceMode)"
              >
                {{ sourceModeLabel(row.sourceMode, row.relationship) }}
              </t-tag>
            </template>
            <template #reference="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="rowDetailTarget(row)"
                :label="row.reference || '—'"
                mono
              />
            </template>
            <template #amount="{ row }">
              <strong class="jg-money">{{ formatRowAmount(row) }}</strong>
            </template>
            <template #occurredAt="{ row }">
              {{ row.occurredAt ? row.occurredAt.slice(0, 10) : "—" }}
            </template>
            <template #statusLabel="{ row }">
              <t-tag
                size="small"
                variant="light"
                theme="success"
              >
                {{ row.statusLabel || "已确认" }}
              </t-tag>
            </template>
            <template #operation="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="rowDetailTarget(row)"
                label="查看原单"
              />
            </template>
          </t-table>

          <EmptyBusinessState
            v-else
            title="当前筛选条件下暂无已确认结算"
            description="可切换签约关系、结算来源或清空关键词后重试；待复核与草稿结算请前往「结算工作台」办理。"
          />
        </div>

        <div
          class="jg-mobile-record-list settlement-mobile-list"
          :aria-busy="loading"
        >
          <BusinessFeedback
            v-if="loading"
            state="loading"
            title="正在读取全口径结算台账"
            description=""
          />
          <EmptyBusinessState
            v-else-if="!displayedRows.length"
            title="当前筛选条件下暂无已确认结算"
            description="可调整筛选条件后重新查询。"
          />
          <t-table
            v-else
            class="ledger-compact"
            aria-label="已确认结算"
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="compactColumns"
            :data="displayedRows"
          >
            <template #reference="{ row }">
              <strong class="jg-mono-code">{{ row.reference || "—" }}</strong>
              <span class="ledger-compact__meta">
                {{ relationshipShortLabel(row.relationship) }} · {{ sourceModeLabel(row.sourceMode, row.relationship) }}
              </span>
              <span
                v-if="row.name"
                class="ledger-compact__meta"
              >
                {{ row.name }}
              </span>
              <span class="ledger-compact__meta">{{ row.projectName }}</span>
            </template>
            <template #amount="{ row }">
              <strong class="jg-money ledger-compact__amount">{{ formatRowAmount(row) }}</strong>
              <span class="ledger-compact__meta">{{ row.statusLabel || "已确认" }}</span>
              <JgBusinessRecordLink
                :new-tab="true"
                :to="rowDetailTarget(row)"
                label="查看原单"
              />
            </template>
          </t-table>
        </div>
      </template>
    </section>
  </section>
</template>

<script setup lang="ts">
import type {
  ContractRelationship,
  ContractRelationshipLedger,
  ContractRelationshipLedgerRow
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { computed, onMounted, reactive, ref } from "vue";
import {
  exportContractRelationshipLedger,
  fetchContractRelationshipLedger,
  type RelationshipLedgerSourceMode
} from "../../../api/contract-relationship-ledger.api";
import { fetchProjects, saveBlob } from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import EmptyBusinessState from "../../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../../components/JgFilterBar.vue";
import { centsTextToYuanText } from "../../../lib/money";

type TagTone = "default" | "primary" | "warning" | "danger" | "success";
type MainCategory = "inside" | "outside" | "upward" | "owner";

defineProps<{
  canExportLedger: boolean;
}>();

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const showMoreFilters = ref(false);
const ledger = ref<ContractRelationshipLedger | null>(null);
const projectOptions = ref<Array<{ label: string; value: string }>>([]);

const filters = reactive<{
  relationship: "" | ContractRelationship;
  sourceMode: "" | RelationshipLedgerSourceMode;
  projectId: string;
  keyword: string;
  dateFrom: string;
  dateTo: string;
  sort: string;
}>({
  relationship: "",
  sourceMode: "",
  projectId: "",
  keyword: "",
  dateFrom: "",
  dateTo: "",
  sort: ""
});

const appliedFilters = ref<{
  sourceMode: "" | RelationshipLedgerSourceMode;
  projectId: string;
  keyword: string;
  dateFrom: string;
  dateTo: string;
  sort: string;
}>({
  sourceMode: "",
  projectId: "",
  keyword: "",
  dateFrom: "",
  dateTo: "",
  sort: ""
});

const categoryOptions = [
  { label: "全部签约关系", value: "" },
  { label: "表内下游（我方 ↔ 下游）", value: "inside" },
  { label: "表外下游（施工企业 ↔ 下游）", value: "outside" },
  { label: "对上应收（施工企业 ↔ 我方）", value: "upward" },
  { label: "业主收入（业主 ↔ 施工企业）", value: "owner" }
];

const sourceModeOptions = [
  { label: "全部结算来源", value: "" },
  { label: "历史接管期初", value: "legacy_takeover" },
  { label: "已签结算登记", value: "signed_settlement" },
  { label: "表外/对上/业主补录", value: "post_sign_record" },
  { label: "旧系统结算", value: "legacy_system_settlement" }
];

const sortOptions = [
  { label: "最近确认优先", value: "" },
  { label: "确认日期从早到晚", value: "occurredAt:asc" },
  { label: "编号顺序", value: "reference:asc" },
  { label: "所属项目顺序", value: "project:asc" },
  { label: "金额从高到低", value: "amount:desc" },
  { label: "金额从低到高", value: "amount:asc" }
];

const columns: PrimaryTableCol[] = [
  { colKey: "relationship", title: "签约关系", width: 112 },
  { colKey: "sourceMode", title: "结算来源", width: 112 },
  { colKey: "reference", title: "结算编号/期间", width: 180 },
  { colKey: "name", title: "合同/业务名称", minWidth: 180, ellipsis: true },
  { colKey: "projectName", title: "所属项目", minWidth: 150, ellipsis: true },
  { colKey: "signingParty", title: "甲方", minWidth: 150, ellipsis: true },
  { colKey: "counterparty", title: "乙方", minWidth: 150, ellipsis: true },
  { colKey: "amount", title: "结算金额", width: 156, align: "right" },
  { colKey: "statusLabel", title: "状态", width: 110 },
  { colKey: "occurredAt", title: "确认/结算日期", width: 116 },
  { colKey: "operation", title: "操作", width: 100, fixed: "right" }
];

const compactColumns: PrimaryTableCol[] = [
  { colKey: "reference", title: "结算编号 / 合同" },
  { colKey: "amount", title: "结算金额", align: "right", width: "56%" }
];

const displayedRows = computed(() => {
  const rows = ledger.value?.rows ?? [];
  if (!filters.relationship) return rows;
  return rows.filter((row) => row.relationship === filters.relationship);
});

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
  return specs.map((spec) => {
    const stat = byRel.get(spec.key);
    const amountText = stat?.knownAmountYuan
      ? `¥${stat.knownAmountYuan}`
      : `¥${centsTextToYuanText(stat?.knownAmountCents ?? "0")}`;
    return {
      ...spec,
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
  if (row.amountYuan) return `¥${row.amountYuan}`;
  if (row.amountCents === null) return "待确定";
  return `¥${centsTextToYuanText(row.amountCents)}`;
}

function toggleCategoryCard(key: MainCategory) {
  filters.relationship = filters.relationship === key ? "" : key;
}

function rowDetailTarget(row: ContractRelationshipLedgerRow): string {
  if (row.detailPath && !row.detailPath.startsWith("/项目经营")) {
    return row.detailPath;
  }
  if (row.sourceMode === "signed_settlement") {
    return `/结算工作台/已签登记?projectId=${encodeURIComponent(row.projectId)}&settlementId=${encodeURIComponent(row.id)}`;
  }
  if (row.relationship === "owner") {
    return `/合同工作台/已签补录?type=owner&projectId=${encodeURIComponent(row.projectId)}`;
  }
  if (row.relationship === "upward") {
    return `/合同工作台/已签补录?type=upward&projectId=${encodeURIComponent(row.projectId)}`;
  }
  if (row.relationship === "outside") {
    return `/合同工作台/已签补录?type=outside&projectId=${encodeURIComponent(row.projectId)}`;
  }
  return "/结算工作台";
}

async function loadLedger() {
  loading.value = true;
  loadError.value = "";
  const querySnapshot = {
    sourceMode: filters.sourceMode,
    projectId: filters.projectId,
    keyword: filters.keyword.trim(),
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    sort: filters.sort
  };
  appliedFilters.value = querySnapshot;
  try {
    ledger.value = await fetchContractRelationshipLedger({
      section: "settlements",
      ...(querySnapshot.projectId ? { projectId: querySnapshot.projectId } : {}),
      ...(querySnapshot.sourceMode ? { sourceMode: querySnapshot.sourceMode } : {}),
      ...(querySnapshot.keyword ? { keyword: querySnapshot.keyword } : {}),
      ...(querySnapshot.dateFrom ? { dateFrom: querySnapshot.dateFrom } : {}),
      ...(querySnapshot.dateTo ? { dateTo: querySnapshot.dateTo } : {}),
      ...(querySnapshot.sort ? { sort: querySnapshot.sort } : {})
    });
  } catch (failure) {
    loadError.value = formatUnknownApiError(failure, "读取全口径结算台账失败，请稍后重试");
  } finally {
    loading.value = false;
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
  filters.keyword = "";
  filters.dateFrom = "";
  filters.dateTo = "";
  filters.sort = "";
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

onMounted(() => {
  void loadProjectOptions();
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

@media (max-width: 1120px) {
  .full-settlement-ledger__subtotals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .full-settlement-ledger__subtotals {
    grid-template-columns: minmax(0, 1fr);
  }
}

.subtotal-card {
  cursor: pointer;
  border-color: var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  transition: border-color var(--jg-duration-fast) var(--jg-ease-standard);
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
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.subtotal-card__title {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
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

.filter-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 165px;
}

.filter-field--keyword {
  min-width: min(100%, 240px);
  max-width: 320px;
  flex: 1;
}

.filter-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.data-feedback {
  margin: var(--jg-space-md);
}

.settlement-mobile-list {
  padding: var(--jg-space-sm);
}

.ledger-compact :deep(td) {
  overflow-wrap: anywhere;
}

.ledger-compact :deep(th) {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.ledger-compact__amount {
  display: block;
  overflow-wrap: anywhere;
}

.ledger-compact__meta {
  display: block;
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
</style>
