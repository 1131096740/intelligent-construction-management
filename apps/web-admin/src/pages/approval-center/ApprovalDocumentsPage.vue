<template>
  <section class="approval-documents jg-responsive-ledger">
    <JgPageHeader
      title="审批归档"
      subtitle="统一查阅已审批通过的 PDF 审批单、全部已办结记录及已驳回 / 已撤回流程。"
    />
    <JgLedgerCard
      class="document-records"
      :tabs="archiveTabs"
      :active-tab="activeArchiveTab"
      title="审批归档"
      :count-text="activeCountText"
      table-width-mode="wide"
      aria-label="审批归档台账"
      @update:active-tab="handleArchiveTabChange"
    >
      <template
        v-if="activeArchiveTab === 'approved'"
        #tabs-extra
      >
        <t-space
          size="small"
          role="group"
          aria-label="已审批通过视图切换"
        >
          <t-button
            size="small"
            data-testid="archive-scope-pdf-btn"
            :variant="approvedScope === 'pdf_forms' ? 'base' : 'outline'"
            :theme="approvedScope === 'pdf_forms' ? 'primary' : 'default'"
            @click="switchApprovedScope('pdf_forms')"
          >
            审批单 PDF 留存
          </t-button>
          <t-button
            size="small"
            data-testid="archive-scope-all-ended-btn"
            :variant="approvedScope === 'all_ended' ? 'base' : 'outline'"
            :theme="approvedScope === 'all_ended' ? 'primary' : 'default'"
            @click="switchApprovedScope('all_ended')"
          >
            全部已办结（含独立复核）
          </t-button>
        </t-space>
      </template>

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
          :loading="activeLoading"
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
        v-if="activeError || (isPdfFormsMode && (downloadError || printNotice || selectedItems.length))"
        #banners
      >
        <div
          v-if="activeError"
          class="document-error"
        >
          <t-alert
            theme="error"
            :message="activeError"
          />
          <t-button
            variant="outline"
            size="medium"
            :loading="activeLoading"
            @click="retryActiveArchiveLoad"
          >
            重试
          </t-button>
        </div>
        <t-alert
          v-if="isPdfFormsMode && downloadError"
          theme="error"
          :message="downloadError"
        />
        <t-alert
          v-if="isPdfFormsMode && printNotice"
          theme="info"
          :message="printNotice"
          close
          @close="printNotice = ''"
        />
        <div
          v-if="isPdfFormsMode && selectedItems.length"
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

      <div
        v-if="isPdfFormsMode"
        :aria-busy="loading"
      >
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
                    <JgStatusTag
                      v-if="field.label === '预付预警'"
                      :label="field.value"
                      tone="danger"
                      :dot="false"
                    />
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
                <JgStatusTag
                  label="审批完成"
                  tone="success"
                  variant="dot"
                />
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
          >
            <JgMobileRecordCard
              :title="item.summary?.subject || item.title"
              :code="item.code"
              :subtitle="item.summary?.subject ? item.title : undefined"
              status-label="审批完成"
              status-tone="success"
              :amount="item.summary?.amount ? normalizeMobileCardAmount(item.summary.amount.value) : undefined"
              :amount-label="item.summary?.amount?.label || ''"
              :facts="approvalDocumentMobileFacts(item)"
              :footer-meta="approvalDocumentFooterMeta(item)"
            >
              <template
                v-if="item.available"
                #selection
              >
                <t-checkbox
                  :checked="selectedIdSet.has(item.id)"
                  :aria-label="`勾选 ${item.code}`"
                  @change="(checked: boolean) => toggleCardSelection(item.id, checked)"
                />
              </template>
              <template #title>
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
              </template>
              <template
                v-if="approvalDocumentWarnings(item).length"
                #tags
              >
                <JgStatusTag
                  v-for="warningText in approvalDocumentWarnings(item)"
                  :key="warningText"
                  :label="warningText"
                  tone="danger"
                  :dot="false"
                />
              </template>
              <template #actions>
                <div class="document-row-actions card-operation">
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
              </template>
            </JgMobileRecordCard>
          </li>
        </ul>
      </div>

      <div
        v-else
        :aria-busy="activeEndedFeed.loading"
      >
        <p
          v-if="activeEndedFeed.loading && !visibleEndedRows.length"
          class="document-status"
          role="status"
        >
          正在读取归档记录…
        </p>
        <div
          v-else-if="!visibleEndedRows.length && !activeEndedFeed.error"
          class="document-empty"
        >
          <t-empty
            :title="hasActiveFilters ? '没有匹配的归档记录' : endedEmptyTitle"
            :description="hasActiveFilters
              ? '当前筛选条件下未找到匹配记录，可调整筛选条件或清空筛选后重试。'
              : endedEmptyDescription"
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
          v-if="visibleEndedRows.length"
          class="document-table-wrap"
        >
          <JgLedgerTable
            scroll-mode="viewport"
            class="document-table"
            row-key="id"
            size="small"
            table-width-mode="wide"
            :preferences="endedTablePreferences"
            :data="visibleEndedRows"
            :loading="activeEndedFeed.loading"
          >
            <template #toolbar-left>
              <span class="document-meta">共 {{ visibleEndedRows.length }} 条归档记录</span>
            </template>
            <template #subject="{ row }">
              <div class="document-identity">
                <span>{{ row.summary }}</span>
                <span class="document-meta">{{ row.businessTypeLabel }}</span>
              </div>
            </template>
            <template #project="{ row }">
              {{ row.scopeDisplayText }}
            </template>
            <template #document="{ row }">
              <div class="document-identity">
                <span>{{ row.businessTypeLabel }}</span>
                <span class="document-meta jg-mono-code">{{ row.businessCode }}</span>
              </div>
            </template>
            <template #people="{ row }">
              <div class="document-identity">
                <span>{{ row.peoplePrimaryText }}</span>
                <span
                  v-if="row.peopleSubText"
                  class="document-meta"
                >{{ row.peopleSubText }}</span>
              </div>
            </template>
            <template #amount="{ row }">
              <div class="document-amount">
                <strong>{{ row.amountText }}</strong>
              </div>
            </template>
            <template #result="{ row }">
              <div class="document-completion">
                <JgStatusTag
                  :label="row.statusLabel"
                  :tone="row.statusTheme"
                  variant="dot"
                />
                <span
                  v-if="row.outcomeComment"
                  class="document-meta"
                >{{ row.outcomeActorName ? `${row.outcomeActorName}：` : "" }}{{ row.outcomeComment }}</span>
              </div>
            </template>
            <template #endedAt="{ row }">
              <div class="document-completion">
                <time
                  v-if="row.updatedAt"
                  :datetime="row.updatedAt"
                >{{ row.endedAtText }}</time>
                <span v-else>{{ row.endedAtText }}</span>
                <time
                  v-if="row.submittedAt"
                  class="document-meta"
                  :datetime="row.submittedAt"
                >提交 {{ row.submittedAtText }}</time>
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
                  variant="text"
                  theme="default"
                  size="small"
                  @click="openEndedProgressDialog(row)"
                >
                  查看进度
                </t-button>
              </div>
            </template>
          </JgLedgerTable>
        </div>
        <ul
          v-if="visibleEndedRows.length"
          class="document-cards"
        >
          <li
            v-for="row in visibleEndedRows"
            :key="row.id"
          >
            <JgMobileRecordCard
              :title="row.summary"
              :code="row.businessCode !== '—' ? row.businessCode : undefined"
              :subtitle="`${row.scopeDisplayText} · ${row.businessTypeLabel}`"
              :status-label="row.statusLabel"
              :status-tone="row.statusTheme"
              status-variant="dot"
              :risk="row.isRejected"
              :amount="row.amountText !== '—' ? normalizeMobileCardAmount(row.amountText) : undefined"
              :facts="endedRowMobileFacts(row)"
              :footer-meta="`办结于 ${row.endedAtText}`"
            >
              <template #actions>
                <div class="document-row-actions card-operation">
                  <JgBusinessRecordLink
                    v-if="row.targetPath"
                    :to="row.targetPath"
                    size="small"
                    label="查看原单"
                    :new-tab="true"
                  />
                  <t-button
                    variant="text"
                    theme="default"
                    size="small"
                    @click="openEndedProgressDialog(row)"
                  >
                    查看进度
                  </t-button>
                </div>
              </template>
            </JgMobileRecordCard>
          </li>
        </ul>
      </div>

      <template
        v-if="showArchiveFooter"
        #footer
      >
        <span v-if="isPdfFormsMode">共 {{ visibleItems.length }} 份留存审批单</span>
        <span v-else>共 {{ visibleEndedRows.length }} 条归档记录</span>
        <t-button
          v-if="isPdfFormsMode && nextCursor"
          class="load-more"
          size="small"
          :loading="loading"
          variant="outline"
          @click="load(true)"
        >
          继续加载
        </t-button>
        <t-button
          v-else-if="!isPdfFormsMode && activeEndedFeed.nextCursor"
          class="load-more"
          size="small"
          :loading="activeEndedFeed.loading"
          variant="outline"
          @click="loadEndedOutcome(activeEndedOutcome, true)"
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
    <t-dialog
      :visible="Boolean(endedProgressRow)"
      :header="endedProgressRow ? `${endedProgressRow.businessTypeLabel} · 审批进度` : '审批进度'"
      width="min(800px, 94vw)"
      placement="center"
      attach="body"
      :footer="false"
      destroy-on-close
      @close="endedProgressRow = null"
    >
      <ApprovalProgressPanel
        v-if="endedProgressRow"
        :instance-id="endedProgressRow.id"
        :viewer="endedProgressRow.viewerOnly"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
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
import {
  fetchRelatedApprovals,
  type ApprovalProgress
} from "../../api/approval-progress.api";
import { fetchProjects, saveBlob } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import { useAuthStore } from "../../auth/auth.store";
import { formatBeijingDateTime } from "../../lib/date-display";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../components/JgFilterBar.vue";
import JgLedgerCard from "../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../components/jg-ledger-card.config";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, {
  normalizeMobileCardAmount,
  type JgMobileRecordFact
} from "../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { JgLedgerTablePreferencesBinding } from "../../components/jg-ledger-table.config";
import { printPdfBlob } from "../../lib/pdf-print";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import { contractTypeLabel } from "../contracts/contract-labels";
import { parseApprovalAmountSortValue } from "./approval-center-view";
import {
  APPROVAL_ARCHIVE_ENDED_COLUMNS,
  approvalProgressToArchiveRow,
  buildVisibleApprovalDocTypeOptions,
  filterApprovalArchiveEndedRows,
  type ApprovalArchiveApprovedScope,
  type ApprovalArchiveEndedRow,
  type ApprovalArchiveTabKey
} from "./approval-documents.config";
const ApprovalDocumentPreview = defineAsyncComponent(() => import("./ApprovalDocumentPreview.vue"));

const auth = useAuthStore();
const route = useRoute();

type EndedOutcomeKey = "approved" | "rejected_or_withdrawn";

interface EndedProgressFeedState {
  items: ApprovalProgress[];
  nextCursor: string | null;
  loading: boolean;
  loaded: boolean;
  error: string;
  lastFailedLoadMore: boolean;
}

const archiveTabs: JgLedgerCardTab[] = [
  { value: "approved", label: "已审批通过" },
  { value: "rejected_or_withdrawn", label: "已驳回 / 已撤回" }
];

function readArchiveQueryValue(value: unknown): string {
  return typeof value === "string"
    ? value
    : Array.isArray(value) && typeof value[0] === "string"
      ? value[0]
      : "";
}

function resolveArchiveTabQuery(value: unknown): ApprovalArchiveTabKey {
  return readArchiveQueryValue(value) === "rejected_or_withdrawn"
    ? "rejected_or_withdrawn"
    : "approved";
}

function resolveApprovedScopeQuery(value: unknown): ApprovalArchiveApprovedScope {
  return readArchiveQueryValue(value) === "all_ended" ? "all_ended" : "pdf_forms";
}

const activeArchiveTab = ref<ApprovalArchiveTabKey>(resolveArchiveTabQuery(route.query.tab));
const approvedScope = ref<ApprovalArchiveApprovedScope>(resolveApprovedScopeQuery(route.query.scope));
const endedProgressRow = ref<ApprovalArchiveEndedRow | null>(null);

const endedFeeds = ref<Record<EndedOutcomeKey, EndedProgressFeedState>>({
  approved: { items: [], nextCursor: null, loading: false, loaded: false, error: "", lastFailedLoadMore: false },
  rejected_or_withdrawn: { items: [], nextCursor: null, loading: false, loaded: false, error: "", lastFailedLoadMore: false }
});
const endedGenerations: Record<EndedOutcomeKey, number> = {
  approved: 0,
  rejected_or_withdrawn: 0
};
const endedControllers: Record<EndedOutcomeKey, AbortController | null> = {
  approved: null,
  rejected_or_withdrawn: null
};

const isPdfFormsMode = computed(
  () => activeArchiveTab.value === "approved" && approvedScope.value === "pdf_forms"
);
const activeEndedOutcome = computed<EndedOutcomeKey>(() =>
  activeArchiveTab.value === "rejected_or_withdrawn" ? "rejected_or_withdrawn" : "approved"
);
const activeEndedFeed = computed(() => endedFeeds.value[activeEndedOutcome.value]);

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
const seenPdfDocTypes = ref<Array<{ label: string; value: string }>>([]);
const seenEndedDocTypes = ref<Array<{ label: string; value: string }>>([]);
const seenApplicants = ref<string[]>([]);
const pdfFiltersDirty = ref(false);
const lastLoadedPdfFilterKey = ref<string | null>(null);
const lastFailedLoadMore = ref(false);

const pdfDocTypeOptions = computed(() =>
  buildVisibleApprovalDocTypeOptions(
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys,
    seenPdfDocTypes.value
  )
);

const endedDocTypeOptions = computed(() =>
  buildVisibleApprovalDocTypeOptions(
    auth.user?.roleKeys,
    auth.user?.globalRoleKeys,
    [...seenPdfDocTypes.value, ...seenEndedDocTypes.value]
  )
);

const docTypeOptions = computed(() =>
  isPdfFormsMode.value ? pdfDocTypeOptions.value : endedDocTypeOptions.value
);

function isSupportedPdfDocType(docType: string): boolean {
  if (!docType) return true;
  return pdfDocTypeOptions.value.some((option) => option.value === docType);
}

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

function buildPdfFilterFingerprint(): string {
  return JSON.stringify(buildServerQuery());
}

function syncPdfFormsOnReturn() {
  let docTypeCleared = false;
  if (selectedDocType.value && !isSupportedPdfDocType(selectedDocType.value)) {
    selectedDocType.value = "";
    docTypeCleared = true;
  }
  const filterKeyChanged =
    lastLoadedPdfFilterKey.value !== null &&
    buildPdfFilterFingerprint() !== lastLoadedPdfFilterKey.value;
  if (pdfFiltersDirty.value || docTypeCleared || filterKeyChanged) {
    pdfFiltersDirty.value = false;
    void load(false);
  }
}

watch(
  [search, selectedDocType, selectedProjectId, selectedApplicant, dateRange],
  () => {
    if (!isPdfFormsMode.value) {
      pdfFiltersDirty.value = true;
    }
  },
  { deep: true }
);

watch(
  () => [route.query.tab, route.query.scope],
  ([nextTabRaw, nextScopeRaw]) => {
    const wasPdfForms = isPdfFormsMode.value;
    const nextTab = resolveArchiveTabQuery(nextTabRaw);
    const nextScope = resolveApprovedScopeQuery(nextScopeRaw);
    activeArchiveTab.value = nextTab;
    approvedScope.value = nextScope;
    if (nextTab === "rejected_or_withdrawn") {
      const feed = endedFeeds.value.rejected_or_withdrawn;
      if (!feed.loaded && !feed.loading) {
        void loadEndedOutcome("rejected_or_withdrawn", false);
      }
    } else if (nextScope === "all_ended") {
      const feed = endedFeeds.value.approved;
      if (!feed.loaded && !feed.loading) {
        void loadEndedOutcome("approved", false);
      }
    } else if (!wasPdfForms) {
      syncPdfFormsOnReturn();
    }
  }
);

function applyServerFilters() {
  if (isPdfFormsMode.value) {
    if (selectedDocType.value && !isSupportedPdfDocType(selectedDocType.value)) {
      selectedDocType.value = "";
    }
    void load(false);
  } else {
    pdfFiltersDirty.value = true;
    if (!activeEndedFeed.value.loaded) {
      void loadEndedOutcome(activeEndedOutcome.value, false);
    }
  }
}

function removeFilterChip(key: string) {
  if (key === "keyword") search.value = "";
  else if (key === "docType") selectedDocType.value = "";
  else if (key === "projectId") selectedProjectId.value = "";
  else if (key === "applicant") selectedApplicant.value = "";
  else if (key === "dateRange") dateRange.value = [];
  if (isPdfFormsMode.value) {
    void load(false);
  } else {
    pdfFiltersDirty.value = true;
  }
}

function resetFilters() {
  search.value = "";
  selectedDocType.value = "";
  selectedProjectId.value = "";
  selectedApplicant.value = "";
  dateRange.value = [];
  if (isPdfFormsMode.value) {
    void load(false);
  } else {
    pdfFiltersDirty.value = true;
  }
}

function handleArchiveTabChange(value: string) {
  const wasPdfForms = isPdfFormsMode.value;
  const next: ApprovalArchiveTabKey =
    value === "rejected_or_withdrawn" ? "rejected_or_withdrawn" : "approved";
  activeArchiveTab.value = next;
  if (next === "rejected_or_withdrawn") {
    const feed = endedFeeds.value.rejected_or_withdrawn;
    if (!feed.loaded && !feed.loading) {
      void loadEndedOutcome("rejected_or_withdrawn", false);
    }
  } else if (approvedScope.value === "all_ended") {
    const feed = endedFeeds.value.approved;
    if (!feed.loaded && !feed.loading) {
      void loadEndedOutcome("approved", false);
    }
  } else if (!wasPdfForms) {
    syncPdfFormsOnReturn();
  }
}

function switchApprovedScope(scope: ApprovalArchiveApprovedScope) {
  const wasPdfForms = isPdfFormsMode.value;
  approvedScope.value = scope;
  if (scope === "all_ended") {
    const feed = endedFeeds.value.approved;
    if (!feed.loaded && !feed.loading) {
      void loadEndedOutcome("approved", false);
    }
  } else if (!wasPdfForms && isPdfFormsMode.value) {
    syncPdfFormsOnReturn();
  }
}

function openEndedProgressDialog(row: ApprovalArchiveEndedRow) {
  endedProgressRow.value = row;
}

function endedRowMobileFacts(row: ApprovalArchiveEndedRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (row.peoplePrimaryText && row.peoplePrimaryText !== "—") {
    facts.push({ key: "people", label: "经办人", value: row.peoplePrimaryText });
  }
  if (row.outcomeComment) {
    facts.push({
      key: "comment",
      label: row.isRejected ? "退回 / 驳回意见" : "撤回说明",
      value: row.outcomeActorName ? `${row.outcomeActorName}：${row.outcomeComment}` : row.outcomeComment,
      fullWidth: true
    });
  }
  return facts;
}

function handlerDisplayName(item: ApprovalDocumentItem): string {
  const handler = item.handlerName ?? item.summary?.handlerName;
  if (!handler || handler === item.applicantName) return "";
  return handler;
}

function approvalDocumentWarnings(item: ApprovalDocumentItem): string[] {
  return (item.summary?.details ?? [])
    .filter((field) => field.label === "预付预警" && field.value?.trim())
    .map((field) => field.value.trim());
}

function approvalDocumentMobileFacts(item: ApprovalDocumentItem): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [];
  if (item.summary?.projectName) {
    facts.push({ key: "project", label: "项目", value: item.summary.projectName, fullWidth: true });
  }
  if (item.applicantName) {
    facts.push({ key: "applicant", label: "提交人", value: item.applicantName });
  }
  const handler = handlerDisplayName(item);
  if (handler) {
    facts.push({ key: "handler", label: "经办人", value: handler });
  }
  if (item.summary?.contractTypeKey) {
    facts.push({ key: "contractType", label: "合同类型", value: contractTypeLabel(item.summary.contractTypeKey) });
  }
  for (const field of item.summary?.details ?? []) {
    if (field.label === "预付预警") continue;
    facts.push({ key: `detail-${field.label}`, label: field.label, value: field.value });
  }
  return facts;
}

function approvalDocumentFooterMeta(item: ApprovalDocumentItem): string {
  const parts = [`完成于 ${displayDate(item.approvedAt)}`];
  if (item.submittedAt) {
    parts.push(`提交于 ${displayDate(item.submittedAt)}`);
  }
  return parts.join(" · ");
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

const endedTablePrefs = useTablePreferences<ApprovalArchiveEndedRow>({
  pageId: "approval-documents-ended",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: APPROVAL_ARCHIVE_ENDED_COLUMNS,
  defaultSort: { key: "endedAt", direction: "desc" }
});

const endedTablePreferences: JgLedgerTablePreferencesBinding<ApprovalArchiveEndedRow> = {
  ...endedTablePrefs
};

const visibleEndedRows = computed<ApprovalArchiveEndedRow[]>(() => {
  const mapped = activeEndedFeed.value.items.map(approvalProgressToArchiveRow);
  const filtered = filterApprovalArchiveEndedRows(mapped, {
    keyword: search.value,
    docType: selectedDocType.value,
    projectId: selectedProjectId.value,
    applicant: selectedApplicant.value,
    dateFrom: activeDateRange.value.dateFrom,
    dateTo: activeDateRange.value.dateTo
  });
  const activeSort = endedTablePrefs.sort.value;
  if (!activeSort) return filtered;
  return filtered
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      let diff = 0;
      if (activeSort.key === "endedAt") {
        const lVal = left.item.updatedAtMs ?? left.item.submittedAtMs;
        const rVal = right.item.updatedAtMs ?? right.item.submittedAtMs;
        if (lVal === null && rVal === null) diff = 0;
        else if (lVal === null) diff = 1;
        else if (rVal === null) diff = -1;
        else diff = activeSort.direction === "asc" ? lVal - rVal : rVal - lVal;
      } else if (activeSort.key === "amount") {
        const lVal = left.item.amountSortValue;
        const rVal = right.item.amountSortValue;
        if (lVal === null && rVal === null) diff = 0;
        else if (lVal === null) diff = 1;
        else if (rVal === null) diff = -1;
        else diff = activeSort.direction === "asc" ? lVal - rVal : rVal - lVal;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map((entry) => entry.item);
});

const activeLoading = computed(() =>
  isPdfFormsMode.value ? loading.value : activeEndedFeed.value.loading
);
const activeError = computed(() =>
  isPdfFormsMode.value ? error.value : activeEndedFeed.value.error
);
const activeCountText = computed(() => {
  if (!hasActiveFilters.value) return "";
  return isPdfFormsMode.value
    ? `已加载 ${visibleItems.value.length} 份`
    : `已筛选 ${visibleEndedRows.value.length} 条`;
});
const showArchiveFooter = computed(() =>
  isPdfFormsMode.value
    ? visibleItems.value.length > 0 || Boolean(nextCursor.value)
    : visibleEndedRows.value.length > 0 || Boolean(activeEndedFeed.value.nextCursor)
);
const endedEmptyTitle = computed(() =>
  activeArchiveTab.value === "rejected_or_withdrawn"
    ? "暂无已驳回或已撤回记录"
    : "暂无全部已办结记录"
);
const endedEmptyDescription = computed(() =>
  activeArchiveTab.value === "rejected_or_withdrawn"
    ? "被驳回、退回修改或申请人主动撤回的审批流程会集中归档于此，便于回溯处理意见与原单。"
    : "含正式审批与独立复核（历史合同接管、已签结算、补充协议、合同归档等）在内的全部已通过记录会归档至此。"
);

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
  const nextDocTypes = new Map(seenPdfDocTypes.value.map((entry) => [entry.value, entry.label]));
  for (const row of rows) {
    if (row.applicantName?.trim()) nextApplicants.add(row.applicantName.trim());
    if (row.businessType && row.title && !nextDocTypes.has(row.businessType)) {
      nextDocTypes.set(row.businessType, row.title);
    }
  }
  seenApplicants.value = [...nextApplicants];
  seenPdfDocTypes.value = [...nextDocTypes.entries()].map(([value, label]) => ({ value, label }));
}
function recordSeenEndedOptions(rows: ApprovalProgress[]) {
  const nextApplicants = new Set(seenApplicants.value);
  const nextDocTypes = new Map(seenEndedDocTypes.value.map((entry) => [entry.value, entry.label]));
  for (const row of rows) {
    const person = row.applicantName?.trim() || row.applicant?.name?.trim() || row.handlerName?.trim();
    if (person) nextApplicants.add(person);
    if (row.businessType && !nextDocTypes.has(row.businessType)) {
      nextDocTypes.set(row.businessType, row.businessTypeLabel?.trim() || row.title || row.businessType);
    }
  }
  seenApplicants.value = [...nextApplicants];
  seenEndedDocTypes.value = [...nextDocTypes.entries()].map(([value, label]) => ({ value, label }));
}
async function loadEndedOutcome(outcome: EndedOutcomeKey, more: boolean) {
  const current = endedFeeds.value[outcome];
  if (more && current.loading) return;
  const own = ++endedGenerations[outcome];
  endedControllers[outcome]?.abort();
  const controller = new AbortController();
  endedControllers[outcome] = controller;
  endedFeeds.value = {
    ...endedFeeds.value,
    [outcome]: { ...current, loading: true, error: "", lastFailedLoadMore: false }
  };
  try {
    const cursor = more ? current.nextCursor ?? undefined : undefined;
    const result = await fetchRelatedApprovals(
      { view: "ended", outcome, ...(cursor ? { cursor } : {}) },
      controller.signal
    );
    if (own !== endedGenerations[outcome]) return;
    const merged = more ? [...endedFeeds.value[outcome].items, ...result.items] : result.items;
    const deduped = [...new Map(merged.map((row) => [row.id, row])).values()];
    recordSeenEndedOptions(result.items);
    endedFeeds.value = {
      ...endedFeeds.value,
      [outcome]: {
        items: deduped,
        nextCursor: result.nextCursor,
        loading: false,
        loaded: true,
        error: "",
        lastFailedLoadMore: false
      }
    };
  } catch (cause) {
    if (own === endedGenerations[outcome] && !controller.signal.aborted) {
      endedFeeds.value = {
        ...endedFeeds.value,
        [outcome]: {
          ...endedFeeds.value[outcome],
          loading: false,
          error: formatUnknownApiError(cause, "读取审批归档失败，请重试"),
          lastFailedLoadMore: more
        }
      };
    }
  } finally {
    if (own === endedGenerations[outcome]) {
      endedControllers[outcome] = null;
      if (endedFeeds.value[outcome].loading) {
        endedFeeds.value = {
          ...endedFeeds.value,
          [outcome]: { ...endedFeeds.value[outcome], loading: false }
        };
      }
    }
  }
}
function retryActiveArchiveLoad() {
  if (isPdfFormsMode.value) {
    void load(lastFailedLoadMore.value);
  } else {
    void loadEndedOutcome(activeEndedOutcome.value, activeEndedFeed.value.lastFailedLoadMore);
  }
}
async function load(more: boolean) {
  if (more && loading.value) return;
  if (selectedDocType.value && !isSupportedPdfDocType(selectedDocType.value)) {
    selectedDocType.value = "";
  }
  const requestId = ++loadGeneration;
  loading.value = true;
  error.value = "";
  lastFailedLoadMore.value = false;
  if (!more) {
    selectedIds.value = [];
  }
  const filterFingerprint = buildPdfFilterFingerprint();
  try {
    const query = buildServerQuery(more ? nextCursor.value ?? undefined : undefined);
    const hasQuery = Object.keys(query).length > 0;
    const result = await listApprovalDocuments(hasQuery ? query : undefined);
    if (requestId !== loadGeneration) return;
    const merged = more ? [...items.value, ...result.items] : result.items;
    items.value = [...new Map(merged.map((row) => [row.id, row])).values()];
    recordSeenFilterOptions(result.items);
    nextCursor.value = result.nextCursor;
    lastFailedLoadMore.value = false;
    if (!more) {
      pdfFiltersDirty.value = false;
      lastLoadedPdfFilterKey.value = filterFingerprint;
    }
  } catch (cause) {
    if (requestId !== loadGeneration) return;
    lastFailedLoadMore.value = more;
    if (!more) {
      pdfFiltersDirty.value = true;
    }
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
  if (activeArchiveTab.value === "rejected_or_withdrawn") {
    void loadEndedOutcome("rejected_or_withdrawn", false);
  } else if (approvedScope.value === "all_ended") {
    void loadEndedOutcome("approved", false);
  }
});
onBeforeUnmount(() => {
  endedGenerations.approved += 1;
  endedGenerations.rejected_or_withdrawn += 1;
  endedControllers.approved?.abort();
  endedControllers.rejected_or_withdrawn?.abort();
  endedControllers.approved = null;
  endedControllers.rejected_or_withdrawn = null;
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
.card-operation :deep(.jg-business-link) { display: inline-flex; align-items: center; }
.unavailable-reason { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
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
  .document-filter :deep(.t-input) {
    min-height: 44px;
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
  .document-filter :deep(.t-input) {
    min-height: 44px;
  }
}
</style>
