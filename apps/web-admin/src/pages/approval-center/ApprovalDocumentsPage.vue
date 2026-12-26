<template>
  <section class="approval-documents jg-responsive-ledger">
    <JgPageHeader title="审批单留存" />
    <JgLedgerCard
      class="document-records"
      title="已审批单据"
      :count-text="hasActiveFilters ? `已加载 ${visibleItems.length} 份` : ''"
      table-width-mode="wide"
      aria-label="审批单留存台账"
    >
      <template #toolbar>
        <JgFilterBar
          v-model:keyword="search"
          v-model:expanded="showMoreFilters"
          filter-mode="server"
          embedded
          keyword-placeholder="搜索事项、项目、单号、提交人或往来单位"
          keyword-aria-label="搜索审批单"
          :active-filter-count="activeAdvancedFilterCount"
          :active-chips="activeFilterChips"
          :has-active-filters="hasActiveFilters"
          :show-search-button="true"
          :show-reset="true"
          :loading="loading"
          @search="applyServerFilters"
          @reset="resetFilters"
          @remove-chip="removeFilterChip"
        >
          <template #primary>
            <div class="document-filter document-filter--select">
              <t-select
                v-model="selectedDocType"
                size="medium"
                clearable
                placeholder="全部单据类型"
                aria-label="按单据类型筛选"
                :options="docTypeOptions"
                @change="applyServerFilters"
              />
            </div>
            <div class="document-filter document-filter--select">
              <t-select
                v-model="selectedProjectId"
                size="medium"
                clearable
                filterable
                placeholder="全部所属项目"
                aria-label="按所属项目筛选"
                :options="projectOptions"
                @change="applyServerFilters"
              />
            </div>
          </template>
          <template #advanced>
            <div class="document-advanced-field">
              <span class="document-advanced-field__label">提交人</span>
              <t-select
                v-model="selectedApplicant"
                size="medium"
                clearable
                filterable
                creatable
                placeholder="全部提交人"
                aria-label="按提交人筛选"
                :options="applicantOptions"
                @change="applyServerFilters"
              />
            </div>
            <div class="document-advanced-field document-advanced-field--date">
              <span class="document-advanced-field__label">审批完成日期</span>
              <t-date-range-picker
                v-model="dateRange"
                size="medium"
                clearable
                value-type="YYYY-MM-DD"
                aria-label="按审批完成日期筛选"
                :placeholder="['开始日期', '结束日期']"
                @change="applyServerFilters"
              />
            </div>
          </template>
        </JgFilterBar>
      </template>

      <template
        v-if="error || downloadError || printNotice || selectedItems.length"
        #banners
      >
        <div
          v-if="error"
          class="document-error"
        >
          <t-alert
            theme="error"
            :message="error"
          />
          <t-button
            variant="outline"
            size="medium"
            :loading="loading"
            @click="load(nextCursor !== null)"
          >
            重试
          </t-button>
        </div>
        <t-alert
          v-if="downloadError"
          theme="error"
          :message="downloadError"
        />
        <t-alert
          v-if="printNotice"
          theme="info"
          :message="printNotice"
          close
          @close="printNotice = ''"
        />
        <div
          v-if="selectedItems.length"
          class="document-batch-bar"
          role="region"
          aria-label="批量审批单操作"
        >
          <span class="document-batch-bar__count">
            已选 <strong>{{ selectedItems.length }}</strong> 份审批单（单次最多合并 50 份）
          </span>
          <div class="document-batch-bar__actions">
            <t-button
              theme="primary"
              variant="base"
              size="small"
              :loading="batchBusy === 'print'"
              :disabled="batchBusy !== null"
              @click="batchExport('print')"
            >
              批量合并打印
            </t-button>
            <t-button
              theme="primary"
              variant="outline"
              size="small"
              :loading="batchBusy === 'download'"
              :disabled="batchBusy !== null"
              @click="batchExport('download')"
            >
              批量合并下载 PDF
            </t-button>
            <t-button
              variant="text"
              size="small"
              :disabled="batchBusy !== null"
              @click="selectedIds = []"
            >
              清空已选
            </t-button>
          </div>
        </div>
      </template>

      <div :aria-busy="loading">
        <p
          v-if="loading && !visibleItems.length"
          class="document-status"
          role="status"
        >
          正在读取审批单…
        </p>
        <div
          v-else-if="!visibleItems.length && !error"
          class="document-empty"
        >
          <t-empty
            :title="hasActiveFilters ? '没有匹配的审批单' : '暂无可留存的审批单'"
            :description="hasActiveFilters
              ? '当前筛选条件下未找到匹配记录，可调整筛选条件或清空筛选后重试。'
              : '你发起、参与审批或按岗位权限可见的单据在审批完成后，会自动归集至此供预览、打印和下载 PDF。'"
          >
            <template #action>
              <t-button
                v-if="hasActiveFilters"
                variant="outline"
                size="small"
                @click="resetFilters"
              >
                清空筛选
              </t-button>
              <JgBusinessRecordLink
                v-else
                to="/审批中心"
                appearance="button-outline"
                size="small"
                label="前往审批中心"
              />
            </template>
          </t-empty>
        </div>
        <div
          v-if="visibleItems.length"
          class="document-table-wrap"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            class="document-table"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :preferences="documentTablePreferences"
            :data="visibleItems"
            :selected-row-keys="selectedIds"
            :loading="loading"
            @select-change="handleSelectChange"
          >
            <template #toolbar-left>
              <span class="document-meta">共 {{ visibleItems.length }} 份留存审批单</span>
            </template>
            <template #subject="{ row }">
              <t-button
                v-if="row.available"
                class="preview-link"
                theme="primary"
                variant="text"
                aria-haspopup="dialog"
                @click="openPreview(row, $event)"
              >
                {{ row.summary?.subject || row.title }}
              </t-button>
              <span v-else>{{ row.summary?.subject || row.title }}</span>
            </template>
            <template #project="{ row }">
              {{ row.summary?.projectName || "—" }}
            </template>
            <template #document="{ row }">
              <div class="document-identity">
                <span>{{ row.title }}</span>
                <span class="document-meta jg-mono-code">{{ row.code }}</span>
              </div>
            </template>
            <template #people="{ row }">
              <div class="document-identity">
                <span>{{ row.applicantName || "—" }}</span>
                <span
                  v-if="handlerDisplayName(row)"
                  class="document-meta"
                >经办：{{ handlerDisplayName(row) }}</span>
              </div>
            </template>
            <template #amount="{ row }">
              <div v-if="row.summary?.amount" class="document-amount">
                <strong>{{ row.summary.amount.value }}</strong>
                <span class="document-meta">{{ row.summary.amount.label }}</span>
              </div>
              <span v-else>—</span>
            </template>
            <template #details="{ row }">
              <dl v-if="row.summary?.contractTypeKey || row.summary?.details?.length" class="document-facts">
                <div v-if="row.summary.contractTypeKey">
                  <dt>合同类型</dt><dd>{{ contractTypeLabel(row.summary.contractTypeKey) }}</dd>
                </div>
                <div v-for="field in row.summary.details" :key="field.label">
                  <dt>{{ field.label }}</dt>
                  <dd>
                    <t-tag
                      v-if="field.label === '预付预警'"
                      size="small"
                      theme="danger"
                      variant="light"
                    >
                      {{ field.value }}
                    </t-tag>
                    <template v-else>{{ field.value }}</template>
                  </dd>
                </div>
              </dl>
              <span v-else>—</span>
            </template>
            <template #approvedAt="{ row }">
              <div class="document-completion">
                <time :datetime="row.approvedAt">{{ displayDate(row.approvedAt) }}</time>
                <time
                  v-if="row.submittedAt"
                  class="document-meta"
                  :datetime="row.submittedAt"
                >提交 {{ displayDate(row.submittedAt) }}</time>
                <t-tag
                  size="small"
                  theme="success"
                  variant="light"
                >
                  审批完成
                </t-tag>
              </div>
            </template>
            <template #operation="{ row }">
              <div class="document-row-actions">
                <JgBusinessRecordLink
                  v-if="row.targetPath"
                  :to="row.targetPath"
                  size="small"
                  label="查看原单"
                  :new-tab="true"
                />
                <t-button
                  v-if="row.available"
                  theme="primary"
                  variant="text"
                  size="small"
                  :loading="downloadingId === row.id"
                  @click="download(row)"
                >
                  下载 PDF
                </t-button>
                <span
                  v-else
                  class="unavailable-reason"
                >{{ row.unavailableReason }}</span>
              </div>
            </template>
          </JgLedgerTable>
        </div>
        <ul
          v-if="visibleItems.length"
          class="document-cards"
        >
          <li
            v-for="item in visibleItems"
            :key="item.id"
            class="document-card"
          >
            <div class="card-heading">
              <div class="card-heading__lead">
                <t-checkbox
                  v-if="item.available"
                  :checked="selectedIdSet.has(item.id)"
                  :aria-label="`勾选 ${item.code}`"
                  @change="(checked: boolean) => toggleCardSelection(item.id, checked)"
                />
                <h3>
                  <t-button
                    v-if="item.available"
                    class="preview-link"
                    theme="primary"
                    variant="text"
                    aria-haspopup="dialog"
                    @click="openPreview(item, $event)"
                  >
                    {{ item.summary?.subject || item.title }}
                  </t-button>
                  <span v-else>{{ item.summary?.subject || item.title }}</span>
                </h3>
              </div>
              <t-tag
                size="small"
                theme="success"
                variant="light"
              >
                审批完成
              </t-tag>
            </div>
            <div class="card-identity document-meta">
              <span v-if="item.summary?.subject">{{ item.title }}</span>
              <span class="jg-mono-code">{{ item.code }}</span>
            </div>
            <dl class="document-facts">
              <div v-if="item.summary?.projectName"><dt>项目</dt><dd>{{ item.summary.projectName }}</dd></div>
              <div v-if="item.applicantName"><dt>提交人</dt><dd>{{ item.applicantName }}</dd></div>
              <div v-if="handlerDisplayName(item)"><dt>经办人</dt><dd>{{ handlerDisplayName(item) }}</dd></div>
              <div v-if="item.summary?.amount">
                <dt>{{ item.summary.amount.label }}</dt><dd><strong>{{ item.summary.amount.value }}</strong></dd>
              </div>
              <div v-if="item.summary?.contractTypeKey">
                <dt>合同类型</dt><dd>{{ contractTypeLabel(item.summary.contractTypeKey) }}</dd>
              </div>
              <div v-for="field in item.summary?.details" :key="field.label">
                <dt>{{ field.label }}</dt>
                <dd>
                  <t-tag
                    v-if="field.label === '预付预警'"
                    size="small"
                    theme="danger"
                    variant="light"
                  >
                    {{ field.value }}
                  </t-tag>
                  <template v-else>{{ field.value }}</template>
                </dd>
              </div>
            </dl>
            <div class="card-operation">
              <div class="card-operation__times">
                <time class="document-meta" :datetime="item.approvedAt">完成于 {{ displayDate(item.approvedAt) }}</time>
                <time
                  v-if="item.submittedAt"
                  class="document-meta"
                  :datetime="item.submittedAt"
                >提交于 {{ displayDate(item.submittedAt) }}</time>
              </div>
              <div class="document-row-actions">
                <JgBusinessRecordLink
                  v-if="item.targetPath"
                  :to="item.targetPath"
                  size="small"
                  label="查看原单"
                  :new-tab="true"
                />
                <t-button
                  v-if="item.available"
                  theme="primary"
                  variant="text"
                  size="small"
                  :loading="downloadingId === item.id"
                  @click="download(item)"
                >
                  下载 PDF
                </t-button>
                <span
                  v-else
                  class="unavailable-reason"
                >{{ item.unavailableReason }}</span>
              </div>
            </div>
          </li>
        </ul>
      </div>

      <template
        v-if="visibleItems.length || nextCursor"
        #footer
      >
        <span>共 {{ visibleItems.length }} 份留存审批单</span>
        <t-button
          v-if="nextCursor"
          class="load-more"
          size="small"
          :loading="loading"
          variant="outline"
          @click="load(true)"
        >
          继续加载
        </t-button>
      </template>
    </JgLedgerCard>
    <ApprovalDocumentPreview
      v-if="previewItem"
      :item="previewItem"
      :downloading="downloadingId === previewItem.id"
      @close="closePreview"
      @download="download"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref } from "vue";
import type { PrimaryTableCol } from "tdesign-vue-next";
import {
  approvalDocumentCapability,
  batchMergeApprovalDocuments,
  downloadRetainedApprovalDocument,
  listApprovalDocuments,
  type ApprovalDocumentBatchItem,
  type ApprovalDocumentItem,
  type ApprovalDocumentListQuery
} from "../../api/approval-forms.api";
import { fetchProjects, saveBlob } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { formatBeijingDateTime } from "../../lib/date-display";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import type { JgLedgerTablePreferencesBinding } from "../../components/jg-ledger-table.config";
import { printPdfBlob } from "../../lib/pdf-print";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { contractTypeLabel } from "../contracts/contract-labels";
import { parseApprovalAmountSortValue } from "./approval-center-view";
import { buildVisibleApprovalDocTypeOptions } from "./approval-documents.config";
const ApprovalDocumentPreview = defineAsyncComponent(() => import("./ApprovalDocumentPreview.vue"));

const auth = useAuthStore();

const items = ref<ApprovalDocumentItem[]>([]);
const nextCursor = ref<string | null>(null);
const loading = ref(false);
const error = ref("");
const search = ref("");
const selectedDocType = ref<string>("");
const selectedProjectId = ref<string>("");
const selectedApplicant = ref<string>("");
const dateRange = ref<string[]>([]);
const showMoreFilters = ref(false);
const selectedIds = ref<Array<string | number>>([]);
const batchBusy = ref<"print" | "download" | null>(null);
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const seenDocTypes = ref<Array<{ label: string; value: string }>>([]);
const seenApplicants = ref<string[]>([]);

const docTypeOptions = computed(() =>
  buildVisibleApprovalDocTypeOptions(
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys,
    seenDocTypes.value
  )
);

const applicantOptions = computed(() => {
  const unique = [...new Set(seenApplicants.value.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  if (selectedApplicant.value.trim() && !unique.includes(selectedApplicant.value.trim())) {
    unique.unshift(selectedApplicant.value.trim());
  }
  return unique.map((name) => ({ label: name, value: name }));
});

const activeDateRange = computed(() => {
  const start = dateRange.value[0]?.trim() || "";
  const end = dateRange.value[1]?.trim() || "";
  return { dateFrom: start, dateTo: end };
});

const activeAdvancedFilterCount = computed(() => {
  let count = 0;
  if (selectedApplicant.value.trim()) count += 1;
  if (activeDateRange.value.dateFrom || activeDateRange.value.dateTo) count += 1;
  return count;
});

const hasActiveFilters = computed(() =>
  Boolean(
    search.value.trim() ||
    selectedDocType.value ||
    selectedProjectId.value ||
    activeAdvancedFilterCount.value > 0
  )
);

const activeFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (search.value.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: search.value.trim() });
  }
  if (selectedDocType.value) {
    const label =
      docTypeOptions.value.find((item) => item.value === selectedDocType.value)?.label ??
      sanitizeLedgerDisplayText(selectedDocType.value, "已选类型");
    chips.push({ key: "docType", label: "单据类型", valueLabel: label });
  }
  if (selectedProjectId.value) {
    const label =
      projectOptions.value.find((item) => item.value === selectedProjectId.value)?.label ??
      "已选项目";
    chips.push({ key: "projectId", label: "项目", valueLabel: label });
  }
  if (selectedApplicant.value.trim()) {
    chips.push({ key: "applicant", label: "提交人", valueLabel: selectedApplicant.value.trim() });
  }
  if (activeDateRange.value.dateFrom || activeDateRange.value.dateTo) {
    const label = `${activeDateRange.value.dateFrom || "不限"} ~ ${activeDateRange.value.dateTo || "不限"}`;
    chips.push({ key: "dateRange", label: "完成日期", valueLabel: label });
  }
  return chips;
});

function buildServerQuery(cursor?: string): ApprovalDocumentListQuery {
  const query: ApprovalDocumentListQuery = {};
  if (cursor) query.cursor = cursor;
  if (search.value.trim()) query.keyword = search.value.trim();
  if (selectedDocType.value) query.docType = selectedDocType.value;
  if (selectedProjectId.value) query.projectId = selectedProjectId.value;
  if (selectedApplicant.value.trim()) query.applicant = selectedApplicant.value.trim();
  if (activeDateRange.value.dateFrom) query.dateFrom = activeDateRange.value.dateFrom;
  if (activeDateRange.value.dateTo) query.dateTo = activeDateRange.value.dateTo;
  return query;
}

function applyServerFilters() {
  void load(false);
}

function removeFilterChip(key: string) {
  if (key === "keyword") search.value = "";
  else if (key === "docType") selectedDocType.value = "";
  else if (key === "projectId") selectedProjectId.value = "";
  else if (key === "applicant") selectedApplicant.value = "";
  else if (key === "dateRange") dateRange.value = [];
  void load(false);
}

function resetFilters() {
  search.value = "";
  selectedDocType.value = "";
  selectedProjectId.value = "";
  selectedApplicant.value = "";
  dateRange.value = [];
  void load(false);
}

function handlerDisplayName(item: ApprovalDocumentItem): string {
  const handler = item.handlerName ?? item.summary?.handlerName;
  if (!handler || handler === item.applicantName) return "";
  return handler;
}

type ApprovalDocumentTableRow = ApprovalDocumentItem & Record<string, unknown>;

const APPROVAL_DOCUMENT_COLUMNS: readonly JgLedgerColumnDefinition<ApprovalDocumentTableRow>[] = [
  { key: "subject", label: "审批事项", required: true, defaultWidth: 240, minWidth: 184, cellRole: "summary" },
  { key: "project", label: "项目", defaultWidth: 220, minWidth: 160, cellRole: "full-name" },
  { key: "document", label: "单据类型与单号", defaultWidth: 204, minWidth: 164, cellRole: "code" },
  { key: "people", label: "提交人 / 经办人", defaultWidth: 148, minWidth: 120, cellRole: "short" },
  { key: "amount", label: "金额", defaultWidth: 148, minWidth: 128, cellRole: "money", align: "right", sortable: true },
  { key: "details", label: "业务明细", defaultWidth: 240, minWidth: 184, cellRole: "summary" },
  { key: "approvedAt", label: "提交 / 完成时间", defaultWidth: 184, minWidth: 156, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 168, minWidth: 156, cellRole: "actions", align: "right", resizable: false }
];

const ROW_SELECT_COLUMN: PrimaryTableCol<ApprovalDocumentTableRow> = {
  colKey: "row-select",
  type: "multiple",
  width: 44,
  fixed: "left",
  resizable: false,
  checkProps: ({ row }) => ({ disabled: !row.available })
};

const tablePrefs = useTablePreferences<ApprovalDocumentTableRow>({
  pageId: "approval-documents",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: APPROVAL_DOCUMENT_COLUMNS,
  defaultSort: { key: "approvedAt", direction: "desc" }
});

const documentTablePreferences: JgLedgerTablePreferencesBinding<ApprovalDocumentTableRow> = {
  ...tablePrefs,
  resolvedColumns: computed<PrimaryTableCol<ApprovalDocumentTableRow>[]>(() => [
    ROW_SELECT_COLUMN,
    ...tablePrefs.resolvedColumns.value
  ])
};

const visibleItems = computed<ApprovalDocumentTableRow[]>(() => {
  const activeSort = tablePrefs.sort.value;
  if (!activeSort) return items.value as ApprovalDocumentTableRow[];
  return items.value
    .map((item, index) => ({ item: item as ApprovalDocumentTableRow, index }))
    .sort((left, right) => {
      let diff = 0;
      if (activeSort.key === "approvedAt") {
        const leftMs = Date.parse(left.item.approvedAt);
        const rightMs = Date.parse(right.item.approvedAt);
        const lVal = Number.isFinite(leftMs) ? leftMs : null;
        const rVal = Number.isFinite(rightMs) ? rightMs : null;
        if (lVal === null && rVal === null) diff = 0;
        else if (lVal === null) diff = 1;
        else if (rVal === null) diff = -1;
        else diff = activeSort.direction === "asc" ? lVal - rVal : rVal - lVal;
      } else if (activeSort.key === "amount") {
        const lVal = parseApprovalAmountSortValue(undefined, left.item.summary?.amount?.value);
        const rVal = parseApprovalAmountSortValue(undefined, right.item.summary?.amount?.value);
        if (lVal === null && rVal === null) diff = 0;
        else if (lVal === null) diff = 1;
        else if (rVal === null) diff = -1;
        else diff = activeSort.direction === "asc" ? lVal - rVal : rVal - lVal;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map((entry) => entry.item);
});

const selectedIdSet = computed(() => new Set(selectedIds.value.map(String)));
const selectedItems = computed(() =>
  visibleItems.value.filter((item) => item.available && selectedIdSet.value.has(item.id))
);

function handleSelectChange(keys: Array<string | number>) {
  selectedIds.value = keys;
}

function toggleCardSelection(id: string, checked: boolean) {
  const next = new Set(selectedIds.value.map(String));
  if (checked) {
    next.add(id);
  } else {
    next.delete(id);
  }
  selectedIds.value = [...next];
}

const previewItem = ref<ApprovalDocumentItem | null>(null);
let previewTrigger: HTMLElement | null = null;
function openPreview(item: ApprovalDocumentItem, event: MouseEvent) {
  previewTrigger = event.currentTarget as HTMLElement;
  previewItem.value = item;
}
async function closePreview() {
  previewItem.value = null;
  await nextTick();
  previewTrigger?.focus({ preventScroll: true });
  previewTrigger = null;
}
function displayDate(value: string) { return formatBeijingDateTime(value); }
const downloadingId = ref<string | null>(null);
const downloadError = ref("");
const printNotice = ref("");
let loadGeneration = 0;
function recordSeenFilterOptions(rows: ApprovalDocumentItem[]) {
  const nextApplicants = new Set(seenApplicants.value);
  const nextDocTypes = new Map(seenDocTypes.value.map((entry) => [entry.value, entry.label]));
  for (const row of rows) {
    if (row.applicantName?.trim()) nextApplicants.add(row.applicantName.trim());
    if (row.businessType && row.title && !nextDocTypes.has(row.businessType)) {
      nextDocTypes.set(row.businessType, row.title);
    }
  }
  seenApplicants.value = [...nextApplicants];
  seenDocTypes.value = [...nextDocTypes.entries()].map(([value, label]) => ({ value, label }));
}
async function load(more: boolean) {
  if (more && loading.value) return;
  const requestId = ++loadGeneration;
  loading.value = true;
  error.value = "";
  if (!more) {
    selectedIds.value = [];
  }
  try {
    const query = buildServerQuery(more ? nextCursor.value ?? undefined : undefined);
    const hasQuery = Object.keys(query).length > 0;
    const result = await listApprovalDocuments(hasQuery ? query : undefined);
    if (requestId !== loadGeneration) return;
    const merged = more ? [...items.value, ...result.items] : result.items;
    items.value = [...new Map(merged.map((row) => [row.id, row])).values()];
    recordSeenFilterOptions(result.items);
    nextCursor.value = result.nextCursor;
  } catch (cause) {
    if (requestId !== loadGeneration) return;
    error.value = formatUnknownApiError(cause, "审批单读取失败，请重试");
  } finally {
    if (requestId === loadGeneration) loading.value = false;
  }
}
async function loadProjects() {
  try {
    const list = await fetchProjects();
    projectOptions.value = list.map((project) => ({ label: project.name, value: project.id }));
  } catch {
    projectOptions.value = [];
  }
}
async function downloadRetainedApprovalFormWithCapability(item: ApprovalDocumentItem) {
  const capability = await approvalDocumentCapability(item.businessType, item.businessId, item.id);
  const operationAllowed = capability.available;
  if (!operationAllowed) throw new Error("当前审批单不可下载，请重新进入审批单留存");
  return downloadRetainedApprovalDocument(item);
}
async function download(item: ApprovalDocumentItem) {
  if (downloadingId.value || !item.available) return;
  downloadingId.value = item.id;
  downloadError.value = "";
  try {
    const { blob, fileName } = await downloadRetainedApprovalFormWithCapability(item);
    saveBlob(blob, fileName);
  } catch (cause) {
    downloadError.value = formatUnknownApiError(cause, "下载失败，请重试");
  } finally {
    downloadingId.value = null;
  }
}
async function batchMergeRetainedApprovalFormsWithCapability(
  first: ApprovalDocumentItem,
  payload: ApprovalDocumentBatchItem[]
) {
  const capability = await approvalDocumentCapability(first.businessType, first.businessId, first.id);
  const operationAllowed = capability.available;
  if (!operationAllowed) throw new Error("部分所选审批单当前不可下载，请刷新审批单留存页后重试");
  return batchMergeApprovalDocuments(payload);
}
async function batchExport(mode: "print" | "download") {
  if (batchBusy.value || !selectedItems.value.length) return;
  if (selectedItems.value.length > 50) {
    downloadError.value = "单次最多合并 50 份审批单，请减少勾选数量后重试";
    return;
  }
  const [first] = selectedItems.value;
  if (!first) return;
  batchBusy.value = mode;
  downloadError.value = "";
  printNotice.value = "";
  try {
    const payload = selectedItems.value.map((item) => ({
      businessType: item.businessType,
      businessId: item.businessId,
      expectedApprovalInstanceId: item.id
    }));
    const { blob, fileName } = await batchMergeRetainedApprovalFormsWithCapability(first, payload);
    if (mode === "print") {
      const printResult = printPdfBlob(blob, {
        fileName,
        afterAsyncGesture: true,
        onFallback: (fallbackBlob) => {
          saveBlob(fallbackBlob, fileName);
        }
      });
      if (printResult.mode === "download_fallback" && printResult.message) {
        printNotice.value = printResult.message;
      }
    } else {
      saveBlob(blob, fileName);
    }
  } catch (cause) {
    downloadError.value = formatUnknownApiError(cause, "批量合并审批单失败，请重试");
  } finally {
    batchBusy.value = null;
  }
}
onMounted(() => {
  void loadProjects();
  void load(false);
});
</script>

<style scoped>
.approval-documents {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.document-records { min-width: 0; }
.document-records__head { min-height: 44px; }
.document-records h2 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.document-records__toolbar { display: flex; align-items: center; gap: var(--jg-space-sm); flex-wrap: wrap; }
.document-filter--search { flex: 1 1 220px; max-inline-size: 22rem; }
.document-filter--select { flex: 0 1 180px; min-width: 150px; }
.document-advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 170px;
}
.document-advanced-field--date {
  min-width: 240px;
}
.document-advanced-field__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}
.document-filter--date { flex: 0 1 240px; min-width: 220px; }
.filter-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.document-filter :deep(.t-input--default) { border-color: var(--jg-color-border); }
.document-batch-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.document-batch-bar__count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.document-batch-bar__count strong {
  color: var(--jg-color-text-primary);
}
.document-batch-bar__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}
.document-error { display: flex; align-items: start; gap: var(--jg-space-sm); }
.document-error > :first-child { flex: 1; min-width: 0; }
.document-status { margin: 0; padding: var(--jg-space-lg); text-align: center; color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.document-empty { padding: var(--jg-space-xl) var(--jg-space-md); }
.document-table-wrap { display: none; }
.document-table :deep(td:last-child .t-button) { padding-inline: var(--jg-space-xs); }
.document-row-actions { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--jg-space-xs); }
.document-identity, .document-amount, .document-completion { display: grid; gap: 3px; }
.document-completion { justify-items: start; }
.document-meta { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.document-amount, .document-completion, .document-facts { font-variant-numeric: tabular-nums; }
.document-amount strong { color: var(--jg-color-text-primary); }
.document-facts { display: grid; gap: 3px; margin: 0; font-size: var(--jg-font-size-meta); }
.document-facts > div { display: grid; grid-template-columns: 4em minmax(0, 1fr); gap: var(--jg-space-xs); }
.document-facts dt { color: var(--jg-color-text-tertiary); font-size: var(--jg-font-size-meta); }
.document-facts dd { margin: 0; color: var(--jg-color-text-secondary); }
.preview-link.t-button {
  height: auto;
  min-height: 28px;
  justify-content: flex-start;
  align-items: flex-start;
  padding-block: var(--jg-space-xs);
  padding-inline: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
  text-align: start;
  max-width: 100%;
  font: inherit;
  line-height: var(--jg-line-height-body);
  font-weight: var(--jg-font-weight-medium);
}
.preview-link :deep(.t-button__text) {
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.preview-link.t-button:hover { background: transparent; text-decoration: underline; }
.preview-link:focus-visible {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}
.document-cards { display: grid; gap: var(--jg-space-sm); list-style: none; margin: 0; padding: var(--jg-space-md); }
.document-card {
  display: grid;
  grid-template-rows: auto auto 1fr auto;
  gap: var(--jg-space-sm);
  min-width: 0;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow-wrap: anywhere;
}
.card-heading { display: flex; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); }
.card-heading__lead { display: flex; align-items: center; gap: var(--jg-space-xs); min-width: 0; }
.card-heading h3 { min-width: 0; margin: 0; font-size: inherit; font-weight: var(--jg-font-weight-semibold); }
.card-heading > :last-child { flex-shrink: 0; }
.card-identity { display: flex; flex-wrap: wrap; gap: var(--jg-space-xs) var(--jg-space-sm); }
.document-card .document-facts { align-content: start; }
.unavailable-reason { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.card-operation { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--jg-space-xs); padding-top: var(--jg-space-xs); border-top: var(--jg-border-width-base) solid var(--jg-color-border); }
.card-operation__times { display: grid; gap: 2px; }
.card-operation .t-button { flex-shrink: 0; }
.load-more { justify-self: start; }

@container jg-page (width >= 680px) {
  .document-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container jg-page (width >= 1080px) {
  .document-table-wrap { display: block; }
  .document-cards { display: none; }
}
@container jg-page (width < 620px) {
  .document-filter--search,
  .document-filter--select,
  .document-filter--date,
  .document-advanced-field,
  .document-advanced-field--date {
    max-inline-size: none;
    min-width: 0;
    width: 100%;
    flex: 1 1 100%;
  }
  .document-cards { padding: var(--jg-space-sm); }
  .card-heading .preview-link, .card-operation .t-button, .card-operation :deep(.jg-business-link), .document-filter :deep(.t-input) {
    min-height: 44px;
  }
  .card-operation :deep(.jg-business-link) {
    display: inline-flex;
    align-items: center;
  }
}
@media (max-width: 767px) {
  .document-filter--search,
  .document-filter--select,
  .document-filter--date,
  .document-advanced-field,
  .document-advanced-field--date {
    max-inline-size: none;
    min-width: 0;
    width: 100%;
    flex: 1 1 100%;
  }
  .document-cards { padding: var(--jg-space-sm); }
  .card-heading .preview-link, .card-operation .t-button, .card-operation :deep(.jg-business-link), .document-filter :deep(.t-input) {
    min-height: 44px;
  }
  .card-operation :deep(.jg-business-link) {
    display: inline-flex;
    align-items: center;
  }
}
</style>
