<template>
  <section ref="pageRef" class="archive-page jg-responsive-ledger">
    <JgPageHeader title="资料库">
      <template #actions>
        <t-button
          theme="primary"
          size="medium"
          :loading="bundleBusy || projectOptionsLoading"
          @click="openProjectBundleDialog"
        >
          打包下载项目档案 (ZIP)
        </t-button>
        <t-dropdown
          v-if="businessArchiveShortcutOptions.length"
          :options="businessArchiveShortcutOptions"
          trigger="click"
          @click="onBusinessArchiveShortcut"
        >
          <t-button
            variant="outline"
            size="medium"
          >
            去业务归档
          </t-button>
        </t-dropdown>
        <JgBusinessRecordLink
          v-if="canViewAuditLogs"
          to="/审计日志"
          appearance="button-outline"
          size="medium"
          label="查看下载审计"
        />
      </template>
    </JgPageHeader>

    <section class="jg-ledger-card archive-ledger-card">
      <div class="archive-kpi-strip">
        <div
          v-for="item in summaryValues"
          :key="item.label"
          class="archive-kpi-item"
        >
          <span class="archive-kpi-label">{{ item.label }}</span>
          <strong :class="['archive-kpi-value', `tone-${item.tone}`]">
            {{ item.value }}
          </strong>
        </div>
        <div class="archive-rules-toggle">
          <t-popup
            trigger="click"
            placement="bottom-right"
            :z-index="2550"
          >
            <t-button
              variant="text"
              size="small"
            >
              下载与留痕说明
            </t-button>
            <template #content>
              <div class="archive-rules-body">
                <p
                  v-for="rule in archiveRules"
                  :key="rule"
                >
                  {{ rule }}
                </p>
              </div>
            </template>
          </t-popup>
        </div>
      </div>

      <JgFilterBar
        v-model:keyword="archiveFilters.keyword"
        v-model:expanded="showAllFilters"
        filter-mode="server"
        keyword-placeholder="业务编号/文件名称/上传人"
        keyword-aria-label="资料关键词搜索"
        :show-search-button="true"
        :active-filter-count="advancedFilterCount"
        :has-active-filters="hasActiveFilters"
        :loading="loading"
        @search="applyArchiveFilters"
        @reset="resetArchiveFilters"
      >
        <template #primary>
          <t-select
            v-model="archiveFilters.project"
            class="archive-filter-select"
            :options="filterOptions('project')"
            placeholder="全部项目"
            aria-label="按项目筛选"
            size="medium"
            clearable
            @change="applyArchiveFilters"
          />
          <t-select
            v-model="archiveFilters.documentType"
            class="archive-filter-select"
            :options="filterOptions('documentType')"
            placeholder="全部类型"
            aria-label="按资料类型筛选"
            size="medium"
            clearable
            @change="applyArchiveFilters"
          />
        </template>
        <template #advanced>
          <label class="filter-field">
            <span>合同</span>
            <t-input
              v-model="archiveFilters.contract"
              placeholder="合同编号或名称"
              aria-label="按合同筛选"
              size="medium"
              clearable
              @enter="applyArchiveFilters"
            />
          </label>
          <label class="filter-field">
            <span>单位名称</span>
            <t-input
              v-model="archiveFilters.counterparty"
              placeholder="相对方名称"
              aria-label="按单位名称筛选"
              size="medium"
              clearable
              @enter="applyArchiveFilters"
            />
          </label>
          <label class="filter-field">
            <span>归档状态</span>
            <t-select
              v-model="archiveFilters.archiveStatus"
              :options="filterOptions('archiveStatus')"
              placeholder="全部状态"
              aria-label="按归档状态筛选"
              size="medium"
              clearable
              @change="applyArchiveFilters"
            />
          </label>
          <label class="filter-field">
            <span>开始日期</span>
            <t-date-picker
              v-model="archiveFilters.dateFrom"
              value-type="YYYY-MM-DD"
              placeholder="2026-01-01"
              aria-label="按开始日期筛选"
              size="medium"
              clearable
              @change="applyArchiveFilters"
            />
          </label>
          <label class="filter-field">
            <span>结束日期</span>
            <t-date-picker
              v-model="archiveFilters.dateTo"
              value-type="YYYY-MM-DD"
              placeholder="2026-12-31"
              aria-label="按结束日期筛选"
              size="medium"
              clearable
              @change="applyArchiveFilters"
            />
          </label>
        </template>
        <template #actions>
          <div class="selection-inline">
            <span class="selection-count">已选 {{ selectedRows.length }} 份</span>
            <JgActionButton
              theme="primary"
              variant="outline"
              size="medium"
              :loading="packageBusy"
              :disabled="Boolean(packageSelectionError)"
              :disabled-reason="packageSelectionError"
              @click="openPackageDialog"
            >
              打包下载
            </JgActionButton>
          </div>
        </template>
      </JgFilterBar>
      <p
        v-if="selectedRows.length && packageSelectionError"
        class="selection-hint"
      >
        {{ packageSelectionError }}
      </p>

      <div
        v-if="message"
        :class="['list-message', messageTone]"
        role="status"
      >
        {{ message }}
      </div>

      <div v-if="isCompact" class="record-cards" :aria-busy="loading">
        <div
          v-if="archiveRows.length"
          class="record-cards__bar"
        >
          <t-checkbox
            :checked="selectedRows.length === archiveRows.length"
            :indeterminate="selectedRows.length > 0 && selectedRows.length < archiveRows.length"
            :disabled="loading"
            @change="selectAllCards"
          >
            选择全部资料
          </t-checkbox>
          <span>共 {{ archiveRows.length }} 份</span>
        </div>
        <p
          v-if="loading"
          role="status"
        >
          正在读取资料…
        </p>
        <t-empty
          v-else-if="!archiveRows.length"
          title="没有符合条件的资料"
          :description="hasActiveFilters ? '当前筛选条件下暂无匹配资料，可清空筛选后重试。' : '已归档确认的合同、结算及付款凭证会自动汇总至此。'"
        >
          <template #action>
            <t-button
              v-if="hasActiveFilters"
              variant="outline"
              size="small"
              @click="resetArchiveFilters"
            >
              清空筛选
            </t-button>
          </template>
        </t-empty>
        <JgMobileRecordCard
          v-for="row in pagedArchiveRows"
          :key="row.id"
          :title="row.fileSource"
          :code="formatArchiveDocumentNo(row)"
          :subtitle="`${row.documentType} · ${row.project} · ${row.businessRef}`"
          :status-label="row.archiveStatus"
          :status-tone="statusTagTheme(row.statusTone)"
          :facts="archiveMobileFacts(row)"
        >
          <template #selection>
            <t-checkbox
              :aria-label="`选择 ${row.fileSource}`"
              :checked="selectedRowKeys.includes(row.id)"
              @change="selectCard(row.id, $event === true)"
            />
          </template>
          <template
            v-if="row.contractId"
            #extra
          >
            <JgBusinessRecordLink
              business-type="contract"
              :record-id="row.contractId"
              :label="`关联合同：${row.contractName || row.contractNo || '查看合同'}`"
              :new-tab="true"
            />
          </template>
          <template #actions>
            <div class="archive-row-actions">
              <JgBusinessRecordLink
                v-if="resolveArchiveBusinessRecordRoute(row)"
                :to="resolveArchiveBusinessRecordRoute(row)"
                label="查看原单"
                :new-tab="true"
              />
              <ArchiveFileActions
                :row="row"
                :busy="fileBusyId === row.fileId"
                @open="openFile(row, $event)"
              />
              <t-button
                v-if="row.contractId"
                theme="primary"
                variant="text"
                size="small"
                :disabled="bundleBusy || projectOptionsLoading"
                @click="openContractBundleDialog(row)"
              >
                打包合同档案 (ZIP)
              </t-button>
            </div>
          </template>
        </JgMobileRecordCard>
      </div>

      <div
        v-else
        class="ledger-panel archive-ledger-region jg-table-region jg-table-region--wide"
        :style="{ '--archive-table-min-width': archiveTableMinWidth }"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          table-width-mode="wide"
          scroll-mode="viewport"
          :preferences="archiveTableBinding"
          :data="pagedArchiveRows"
          :selected-row-keys="selectedRowKeys"
          empty="没有符合条件的资料，请调整筛选条件或回到业务单据补齐附件。"
          :loading="loading"
          @select-change="onSelectChange"
          @sort-change="handleArchiveSortChange"
          @reset-preferences="handleArchiveResetPreferences"
        >
          <template #toolbar-left>
            <span class="archive-table-count">共 {{ sortedArchiveRows.length }} 份资料</span>
          </template>
          <template #documentNo="{ row }">
            <span class="jg-mono-code">{{ formatArchiveDocumentNo(row) }}</span>
          </template>
          <template #lastAction="{ row }">
            <span>{{ formatArchiveLastAction(row.lastAction) }}</span>
          </template>
          <template #archiveStatus="{ row }">
            <JgStatusTag
              :label="row.archiveStatus"
              :tone="statusTagTheme(row.statusTone)"
              variant="dot"
            />
          </template>
          <template #counterpartyName="{ row }">
            {{ row.counterpartyName || "未记录相对方" }}
          </template>
          <template #contractName="{ row }">
            <JgBusinessRecordLink
              v-if="row.contractId"
              business-type="contract"
              :record-id="row.contractId"
              :label="row.contractName || row.contractNo || '查看合同'"
              :new-tab="true"
            />
            <template v-else>{{ row.contractName || "未关联合同" }}</template>
          </template>
          <template #businessRef="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="resolveArchiveBusinessRecordRoute(row)"
              :label="row.businessRef || '—'"
              mono
            />
          </template>
          <template #uploadedByName="{ row }">
            {{ row.uploadedByName || "—" }}
          </template>
          <template #createdAt="{ row }">
            <span>{{ formatArchiveDateTime(row.createdAt) }}</span>
          </template>
          <template #operation="{ row }">
            <div class="archive-row-actions">
              <JgBusinessRecordLink
                v-if="resolveArchiveBusinessRecordRoute(row)"
                :to="resolveArchiveBusinessRecordRoute(row)"
                label="查看原单"
                :new-tab="true"
              />
              <ArchiveFileActions
                :row="row"
                :busy="fileBusyId === row.fileId"
                @open="openFile(row, $event)"
              />
              <t-button
                v-if="row.contractId"
                theme="primary"
                variant="text"
                size="small"
                :disabled="bundleBusy || projectOptionsLoading"
                @click="openContractBundleDialog(row)"
              >
                打包合同档案 (ZIP)
              </t-button>
            </div>
          </template>
        </JgLedgerTable>
      </div>

      <div
        v-if="archiveRows.length > pageSize"
        class="archive-pagination"
      >
        <t-pagination
          :current="currentPage"
          :page-size="pageSize"
          :total="archiveRows.length"
          :total-content="false"
          size="small"
          :show-page-size="false"
          @change="handlePageChange"
        />
      </div>
    </section>

    <t-dialog
      v-model:visible="packageDialogVisible"
      attach="body"
      role="dialog"
      aria-modal="true"
      aria-label="打包下载资料"
      header="打包下载资料"
      :confirm-btn="{ content: '确认打包下载', loading: packageBusy }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      width="min(480px, 94vw)"
      placement="center"
      @confirm="confirmPackageDownload"
      @close="packageDialogVisible = false"
    >
      <p class="package-confirm-text">
        {{ packageConfirmText }}
      </p>
      <t-alert
        v-if="message && messageTone === 'danger'"
        class="package-error"
        theme="error"
        :message="message"
      />
    </t-dialog>
    <t-dialog
      :visible="Boolean(bundleTarget)"
      attach="body"
      :header="bundleTarget?.type === 'contract' ? '打包合同档案' : '打包下载项目档案'"
      width="min(640px, 94vw)"
      placement="center"
      :confirm-btn="{
        content: '确认打包下载',
        loading: bundleBusy,
        disabled: !bundleTarget || (bundleTarget.type === 'project' && !bundleProjectId)
      }"
      :cancel-btn="{ content: '取消', disabled: bundleBusy }"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!bundleBusy"
      :close-btn="!bundleBusy"
      @confirm="confirmBundleDownload"
      @close="closeBundleDialog"
    >
      <p v-if="bundleTarget?.type === 'contract'">
        确认打包下载「{{ bundleTarget.label }}」的合同档案？
      </p>
      <t-form
        v-else
        label-align="top"
      >
        <t-form-item label="项目">
          <t-select
            v-model="bundleProjectId"
            :options="bundleProjectOptions"
            :disabled="bundleBusy"
            placeholder="请选择项目"
            aria-label="选择打包下载的项目"
            filterable
          />
        </t-form-item>
      </t-form>
      <p>系统将把可下载的归档资料整理为 ZIP 文件，并记录本次下载。</p>
      <t-alert
        v-if="bundleError"
        theme="error"
        :message="bundleError"
      />
    </t-dialog>
    <t-dialog
      :visible="Boolean(previewState)"
      attach="body"
      :header="previewState ? `资料预览 · ${previewState.fileName}` : '资料预览'"
      mode="full-screen"
      :footer="false"
      :destroy-on-close="true"
      @close="closeArchivePreview"
    >
      <div
        v-if="previewState"
        class="archive-preview-body"
      >
        <ContinuousPdfPreview
          v-if="previewState.kind === 'pdf'"
          :url="previewState.url"
          :blob="previewState.blob"
          :context-label="previewState.fileName"
          :allow-download="true"
          download-label="下载原件"
          @download="downloadCurrentPreview"
        />
        <div
          v-else
          class="archive-image-preview"
        >
          <div class="archive-image-preview__toolbar">
            <t-button
              size="small"
              variant="outline"
              @click="openCurrentPreviewInNewTab"
            >
              新标签页查看大图
            </t-button>
            <t-button
              size="small"
              variant="outline"
              theme="primary"
              @click="downloadCurrentPreview"
            >
              下载原件
            </t-button>
          </div>
          <div class="archive-image-preview__stage">
            <img
              :src="previewState.url"
              :alt="previewState.fileName"
            >
          </div>
        </div>
      </div>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from "vue";
import {
  hasNavigationEntryAccess,
  navigationEntryRoleKeys,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { DropdownOption, PrimaryTableCol } from "tdesign-vue-next";
import { downloadContractArchiveBundle, downloadProjectArchiveBundle, getArchiveBundleCapability } from "../../api/archive-bundle.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import {
  createArchiveDownloadPackage,
  createPrivateFileDownloadTicket,
  downloadPrivateFileByTicket,
  fetchArchives,
  fetchProjects,
  getArchiveDownloadPackageCapability,
  getPrivateFileDownloadTicketCapability,
  saveBlob
} from "../../api/core-flow-read.api";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFilterBar from "../../components/JgFilterBar.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { JgLedgerTablePreferencesBinding } from "../../components/jg-ledger-table.config";
import { useCompactContainer } from "../../composables/useCompactViewport";
import { resolveArchiveBusinessRecordRoute } from "../../lib/business-record-route";
import { isPdfFile } from "../../lib/inline-file-gallery";
import { openBlobInNewTab, openRouteInNewTab, openUrlInNewTab } from "../../lib/new-tab-navigation";
import ArchiveFileActions from "./ArchiveFileActions.vue";
import type { ArchiveLedgerRow, ArchiveTone } from "./archive-list.config";
import {
  ARCHIVE_DEFAULT_DOCUMENT_TYPES,
  ARCHIVE_DEFAULT_STATUSES,
  ARCHIVE_LEDGER_COLUMN_DEFINITIONS,
  ARCHIVE_LEDGER_DEFAULT_SORT,
  ARCHIVE_ROW_SELECT_COLUMN,
  archivePackageConfirmMessage,
  archivePackageSelectionMessage,
  archivePackageSuccessMessage,
  archiveRules,
  archiveSummaryItems,
  buildArchiveSelectOptions,
  emptyArchiveLedgerFilters,
  formatArchiveDateTime,
  formatArchiveDocumentNo,
  formatArchiveLastAction,
  resolveEffectiveArchiveDownloadAccess,
  resolveNextArchiveTableSort,
  sortArchiveLedgerRows
} from "./archive-list.config";

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("../../components/files/ContinuousPdfPreview.vue")
);

const auth = useAuthStore();
const auditLogRoleKeys = navigationEntryRoleKeys("audit_logs") ?? [];
const canViewAuditLogs = computed(() =>
  (auth.user?.globalRoleKeys ?? []).some((role) => auditLogRoleKeys.includes(role))
);
const actorRoleKeys = computed<RoleKey[]>(() => [
  ...(auth.user?.globalRoleKeys ?? []),
  ...(auth.user?.roleKeys ?? [])
]);
const router = useRouter();
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 840);
const route = useRoute();
const message = ref("");
const messageTone = ref<"success" | "danger" | "default">("default");
const loading = ref(false);
const archiveRows = ref<ArchiveLedgerRow[]>([]);
const selectedRowKeys = ref<Array<string | number>>([]);
const fileBusyId = ref("");
const previewState = shallowRef<{
  kind: "pdf" | "image";
  url: string;
  blob: Blob;
  fileName: string;
} | null>(null);
const packageBusy = ref(false);
const bundleTarget = ref<{ type: "contract"; id: string; label: string } | { type: "project" } | null>(null);
const bundleProjectId = ref("");
const bundleProjectOptions = ref<Array<{ value: string; label: string }>>([]);
const projectOptionsLoading = ref(false);
const bundleBusy = ref(false);
const bundleError = ref("");
const packageDialogVisible = ref(false);
const packageConfirmText = ref("");
const archiveDownloadAction = shallowRef<{
  key: "create_private_file_download_ticket";
  enabled: boolean;
} | null>(null);
const archivePackageAction = shallowRef<{
  key: "download_archive_package";
  enabled: boolean;
} | null>(null);
const archiveFilters = reactive(emptyArchiveLedgerFilters());
const showAllFilters = ref(false);
const currentPage = ref(1);
const pageSize = ref(20);
const allProjectNames = ref<string[]>([]);
const seenProjectNames = ref<string[]>([]);
const seenDocumentTypes = ref<string[]>([]);
const seenArchiveStatuses = ref<string[]>([]);

const BUSINESS_ARCHIVE_SHORTCUT_ENTRIES: ReadonlyArray<{
  content: string;
  value: string;
  access: NavigationEntryKey;
}> = [
  { content: "去合同归档", value: "/合同工作台", access: "contract_workbench" },
  { content: "去结算归档", value: "/结算工作台", access: "settlement_workbench" },
  { content: "去付款凭证", value: "/付款管理", access: "ledger_payment" }
];

const businessArchiveShortcutOptions = computed<DropdownOption[]>(() =>
  BUSINESS_ARCHIVE_SHORTCUT_ENTRIES.filter((entry) =>
    hasNavigationEntryAccess(entry.access, auth.user?.roleKeys, auth.user?.globalRoleKeys ?? [])
  ).map(({ content, value }) => ({ content, value }))
);

const advancedFilterCount = computed(() =>
  [
    archiveFilters.contract,
    archiveFilters.counterparty,
    archiveFilters.archiveStatus,
    archiveFilters.dateFrom,
    archiveFilters.dateTo
  ].filter((value) => Boolean(value && value.trim())).length
);

const hasActiveFilters = computed(() =>
  Boolean(
    archiveFilters.project.trim() ||
    archiveFilters.documentType.trim() ||
    archiveFilters.keyword.trim() ||
    advancedFilterCount.value > 0
  )
);

const archiveTablePrefs = useTablePreferences<ArchiveLedgerRow>({
  pageId: "archive-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: ARCHIVE_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: ARCHIVE_LEDGER_DEFAULT_SORT
});
let lastAppliedArchiveSort: PersonalTableSort | null = archiveTablePrefs.sort.value
  ? { ...archiveTablePrefs.sort.value }
  : { ...ARCHIVE_LEDGER_DEFAULT_SORT };

const archiveTableBinding: JgLedgerTablePreferencesBinding<ArchiveLedgerRow> = {
  ...archiveTablePrefs,
  resolvedColumns: computed<PrimaryTableCol<ArchiveLedgerRow>[]>(() => [
    ARCHIVE_ROW_SELECT_COLUMN,
    ...archiveTablePrefs.resolvedColumns.value
  ])
};
const archiveTableMinWidth = computed(() => {
  const total = archiveTableBinding.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});

const effectiveArchiveRows = computed<ArchiveLedgerRow[]>(() =>
  archiveRows.value.map((row) => {
    const access = resolveEffectiveArchiveDownloadAccess(row, actorRoleKeys.value);
    if (
      access.canDownload === row.canDownload &&
      access.disabledReason === row.disabledReason
    ) {
      return row;
    }
    return {
      ...row,
      canDownload: access.canDownload,
      disabledReason: access.disabledReason
    };
  })
);

const sortedArchiveRows = computed(() =>
  sortArchiveLedgerRows(effectiveArchiveRows.value, archiveTablePrefs.sort.value ?? ARCHIVE_LEDGER_DEFAULT_SORT)
);

const pagedArchiveRows = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  return sortedArchiveRows.value.slice(start, start + pageSize.value);
});
const summary = ref({
  total: 0,
  contractArchives: 0,
  settlementArchives: 0,
  paymentFiles: 0,
  pending: 0
});

const summaryValues = computed(() => {
  const values = [
    summary.value.total,
    summary.value.contractArchives,
    summary.value.settlementArchives,
    summary.value.paymentFiles,
    summary.value.pending
  ];
  return archiveSummaryItems.map((item, index) => ({ ...item, value: String(values[index] ?? 0) }));
});
const selectedRows = computed(() =>
  effectiveArchiveRows.value.filter((row) => selectedRowKeys.value.includes(row.id))
);
const packageSelectionError = computed(() =>
  archivePackageSelectionMessage(selectedRows.value)
);

async function loadFilterProjectOptions() {
  try {
    const projects = await fetchProjects();
    allProjectNames.value = projects
      .map((project) => project.name.trim())
      .filter(Boolean);
  } catch {
    // Keep any options discovered from archive rows when project list fails.
  }
}

onMounted(() => {
  applyRouteProjectFilter(route.query.project);
  void Promise.all([loadFilterProjectOptions(), loadArchives()]);
});

function showNotice(text: string, tone: "success" | "danger" | "default" = "default") {
  message.value = text;
  messageTone.value = tone;
}

function openBusinessArchive(path: string) {
  const project = archiveFilters.project.trim();
  openRouteInNewTab(router, project ? `${path}?project=${encodeURIComponent(project)}` : path);
}

function onBusinessArchiveShortcut(option: DropdownOption) {
  if (typeof option.value === "string" && option.value) {
    openBusinessArchive(option.value);
  }
}

function applyRouteProjectFilter(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return;
  }
  archiveFilters.project = value.trim();
}

function filterOptions(key: keyof typeof archiveFilters) {
  if (key === "project") {
    return buildArchiveSelectOptions(
      allProjectNames.value,
      seenProjectNames.value,
      archiveFilters.project
    );
  }
  if (key === "documentType") {
    return buildArchiveSelectOptions(
      ARCHIVE_DEFAULT_DOCUMENT_TYPES,
      seenDocumentTypes.value,
      archiveFilters.documentType
    );
  }
  if (key === "archiveStatus") {
    return buildArchiveSelectOptions(
      ARCHIVE_DEFAULT_STATUSES,
      seenArchiveStatuses.value,
      archiveFilters.archiveStatus
    );
  }
  return [];
}

function handlePageChange(pageInfo: { current: number; pageSize: number }) {
  currentPage.value = pageInfo.current;
  pageSize.value = pageInfo.pageSize;
}

function handleArchiveSortChange() {
  const nextSort = resolveNextArchiveTableSort(
    archiveTablePrefs.sort.value,
    lastAppliedArchiveSort,
    ARCHIVE_LEDGER_DEFAULT_SORT
  );
  if (
    archiveTablePrefs.sort.value?.key !== nextSort.key ||
    archiveTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    archiveTablePrefs.setSort(nextSort);
  }
  lastAppliedArchiveSort = { ...nextSort };
  currentPage.value = 1;
}

function handleArchiveResetPreferences() {
  lastAppliedArchiveSort = { ...ARCHIVE_LEDGER_DEFAULT_SORT };
  currentPage.value = 1;
}

function onSelectChange(keys: Array<string | number>) {
  selectedRowKeys.value = keys;
}

function selectAllCards(checked: boolean | Array<string | number>) {
  if (typeof checked === "boolean") onSelectChange(checked ? archiveRows.value.map(row => row.id) : []);
}

function selectCard(id: string, checked: boolean) {
  const keys = selectedRowKeys.value.filter(key => key !== id);
  onSelectChange(checked ? [...keys, id] : keys);
}

async function loadArchives() {
  loading.value = true;
  try {
    const result = await fetchArchives({
      project: archiveFilters.project,
      contract: archiveFilters.contract,
      counterparty: archiveFilters.counterparty,
      documentType: archiveFilters.documentType,
      archiveStatus: archiveFilters.archiveStatus,
      dateFrom: archiveFilters.dateFrom,
      dateTo: archiveFilters.dateTo,
      keyword: archiveFilters.keyword
    });
    archiveRows.value = result.rows as ArchiveLedgerRow[];
    currentPage.value = 1;
    seenProjectNames.value = [...new Set([...seenProjectNames.value, ...result.rows.map((row) => row.project).filter(Boolean)])];
    seenDocumentTypes.value = [...new Set([...seenDocumentTypes.value, ...result.rows.map((row) => row.documentType).filter(Boolean)])];
    seenArchiveStatuses.value = [...new Set([...seenArchiveStatuses.value, ...result.rows.map((row) => row.archiveStatus).filter(Boolean)])];
    summary.value = result.summary;
    selectedRowKeys.value = selectedRowKeys.value.filter((key) =>
      result.rows.some((row) => row.id === key)
    );
    if (!message.value.startsWith("已")) {
      message.value = "";
    }
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取资料库失败"), "danger");
  } finally {
    loading.value = false;
  }
}

function applyArchiveFilters() {
  void loadArchives().then(() => {
    if (messageTone.value !== "danger") {
      showNotice(`已按当前条件筛选出 ${archiveRows.value.length} 条资料。`);
    }
  });
}

function resetArchiveFilters() {
  Object.assign(archiveFilters, emptyArchiveLedgerFilters());
  selectedRowKeys.value = [];
  showNotice("");
  void loadArchives();
}

async function previewArchiveFileByTicketWithCapability(fileId: string) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权预览该资料");
  archiveDownloadAction.value = capability.action;
  return downloadPrivateFileByTicket(fileId, { accessMode: "preview" }, "preview-blob");
}

async function createArchiveFileDownloadTicketWithCapability(
  fileId: string,
  accessMode: "preview" | "download"
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权读取该资料");
  archiveDownloadAction.value = capability.action;
  return createPrivateFileDownloadTicket(fileId, { accessMode });
}

async function downloadArchivePackageWithCapability(fileIds: string[]) {
  const capability = await getArchiveDownloadPackageCapability(fileIds);
  const operationAllowed = capability.availableActions.includes("download_archive_package");
  if (!operationAllowed) throw new Error("所选资料中有暂不可下载项，请取消选择后重试");
  archivePackageAction.value = capability.action;
  return createArchiveDownloadPackage(fileIds);
}

function closeArchivePreview() {
  if (previewState.value?.url) URL.revokeObjectURL(previewState.value.url);
  previewState.value = null;
}

function downloadCurrentPreview() {
  if (!previewState.value) return;
  saveBlob(previewState.value.blob, previewState.value.fileName);
}

function openCurrentPreviewInNewTab() {
  if (!previewState.value) return;
  openBlobInNewTab(previewState.value.blob, { fileName: previewState.value.fileName });
}

onBeforeUnmount(closeArchivePreview);

async function openFile(row: ArchiveLedgerRow, accessMode: "preview" | "download") {
  if (!row.canDownload || fileBusyId.value) return;
  fileBusyId.value = row.fileId;
  try {
    if (accessMode === "preview") {
      const result = await previewArchiveFileByTicketWithCapability(row.fileId);
      if (!result) {
        showNotice("该文件暂不支持站内预览，已为您转为安全下载。", "success");
        return;
      }
      closeArchivePreview();
      const kind = isPdfFile(result.fileName || row.fileSource, result.mimeType || row.mimeType)
        ? "pdf"
        : "image";
      previewState.value = {
        kind,
        url: URL.createObjectURL(result.blob),
        blob: result.blob,
        fileName: result.fileName || row.fileSource
      };
      return;
    }
    const ticket = await createArchiveFileDownloadTicketWithCapability(row.fileId, accessMode);
    openUrlInNewTab(apiDownloadUrl(ticket.downloadUrl));
    showNotice("已申请资料下载，实际下载可在审计日志查看。", "success");
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取资料下载权限失败"), "danger");
  } finally {
    fileBusyId.value = "";
  }
}

function openPackageDialog() {
  if (archivePackageSelectionMessage(selectedRows.value)) return;
  packageConfirmText.value = archivePackageConfirmMessage(selectedRows.value.length);
  showNotice("");
  packageDialogVisible.value = true;
}

async function confirmPackageDownload() {
  if (packageBusy.value) return;
  const rows = selectedRows.value;
  const selectionError = archivePackageSelectionMessage(rows);
  if (selectionError) {
    showNotice(selectionError, "danger");
    packageDialogVisible.value = false;
    return;
  }
  packageBusy.value = true;
  try {
    const result = await downloadArchivePackageWithCapability(rows.map((row) => row.fileId));
    saveBlob(result.blob, result.fileName);
    selectedRowKeys.value = [];
    packageDialogVisible.value = false;
    showNotice(archivePackageSuccessMessage(rows.length), "success");
  } catch (error) {
    showNotice(formatUnknownApiError(error, "打包下载失败"), "danger");
  } finally {
    packageBusy.value = false;
  }
}

async function openProjectBundleDialog() {
  if (bundleBusy.value || bundleTarget.value || projectOptionsLoading.value) return;
  projectOptionsLoading.value = true;
  try {
    const projects = await fetchProjects();
    if (!projects.length) {
      showNotice("当前没有可查看的项目", "danger");
      return;
    }
    bundleProjectOptions.value = projects.map(({ id, code, name }) => ({ value: id, label: `${code} ${name}` }));
    const filter = archiveFilters.project.trim();
    const matches = projects.filter(({ id, code, name }) => [id, code, name].includes(filter));
    bundleProjectId.value = matches.length === 1 ? matches[0].id : "";
    bundleError.value = "";
    bundleTarget.value = { type: "project" };
  } catch (error) {
    showNotice(formatUnknownApiError(error, "读取可查看项目失败"), "danger");
  } finally {
    projectOptionsLoading.value = false;
  }
}

function openContractBundleDialog(row: ArchiveLedgerRow) {
  if (!row.contractId || bundleBusy.value || projectOptionsLoading.value) return;
  bundleError.value = "";
  bundleTarget.value = { type: "contract", id: row.contractId, label: row.contractNo || row.contractName || row.businessRef };
}

function closeBundleDialog() {
  if (!bundleBusy.value) bundleTarget.value = null;
}

async function downloadContractBundleWithCapability(contractId: string) {
  const capability = await getArchiveBundleCapability("contract", contractId);
  const operationAllowed = capability.canDownload;
  if (!operationAllowed) throw new Error("当前账号无权下载该合同的归档资料");
  return downloadContractArchiveBundle(contractId);
}

async function downloadProjectBundleWithCapability(projectId: string) {
  const capability = await getArchiveBundleCapability("project", projectId);
  const operationAllowed = capability.canDownload;
  if (!operationAllowed) throw new Error("当前账号无权下载该项目的归档资料");
  return downloadProjectArchiveBundle(projectId);
}

async function confirmBundleDownload() {
  const target = bundleTarget.value;
  if (!target || bundleBusy.value || (target.type === "project" && !bundleProjectId.value)) return;
  bundleBusy.value = true;
  bundleError.value = "";
  try {
    const result = target.type === "contract"
      ? await downloadContractBundleWithCapability(target.id)
      : await downloadProjectBundleWithCapability(bundleProjectId.value);
    saveBlob(result.blob, result.fileName);
    bundleTarget.value = null;
    showNotice("档案已开始下载", "success");
  } catch (error) {
    bundleError.value = formatUnknownApiError(error, "打包下载档案失败，请重试");
  } finally {
    bundleBusy.value = false;
  }
}

function apiDownloadUrl(url: string) {
  return url.startsWith("/api") ? url : `/api${url}`;
}

function statusTagTheme(tone: ArchiveTone) {
  const themeByTone = {
    default: "default",
    primary: "primary",
    warning: "warning",
    success: "success"
  } as const;

  return themeByTone[tone];
}

function archiveMobileFacts(row: ArchiveLedgerRow): JgMobileRecordFact[] {
  return [
    { key: "rel", label: "合同分类", value: row.contractRelationshipLabel || "—" },
    { key: "party", label: "单位", value: row.counterpartyName || "未记录相对方" },
    { key: "dept", label: "上传部门", value: row.uploadDepartment || "—" },
    { key: "uploader", label: "上传人", value: row.uploadedByName || "—" },
    { key: "confirmer", label: "确认/入账人", value: row.confirmedBy || "—" },
    { key: "createdAt", label: "上传/归档时间", value: formatArchiveDateTime(row.createdAt), mono: true },
    { key: "lastAction", label: "最近操作", value: formatArchiveLastAction(row.lastAction), fullWidth: true }
  ];
}
</script>

<style scoped>
.archive-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.archive-ledger-card {
  overflow: hidden;
}

.archive-kpi-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 24px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
}

.archive-kpi-item {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
}

.archive-kpi-label {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.archive-kpi-value {
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-primary);
}

.archive-kpi-value.tone-primary { color: var(--jg-color-brand); }
.archive-kpi-value.tone-success { color: var(--jg-color-success); }
.archive-kpi-value.tone-warning { color: var(--jg-color-warning); }

.archive-rules-toggle {
  margin-inline-start: auto;
}

.archive-rules-body {
  width: min(360px, 86vw);
  padding: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  display: grid;
  gap: 6px;
}

.archive-rules-body p { margin: 0; line-height: 1.5; font-size: var(--jg-font-size-meta); }

.archive-filter-select {
  width: 180px;
}

.filter-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 0 1 200px;
}
.filter-field span { font-size: 12px; color: var(--jg-color-text-secondary); }

.selection-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.selection-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.selection-hint {
  margin: 0;
  padding: 6px 16px 10px;
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.archive-pagination {
  display: flex;
  justify-content: flex-end;
  padding: 12px 16px;
  border-top: 1px solid var(--jg-color-border);
}

.archive-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
}

.archive-table-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.ledger-panel { min-width: 0; }
.archive-ledger-region :deep(.t-table__content > table) {
  min-width: var(--archive-table-min-width, var(--jg-layout-ledger-table-wide-min-width));
}
.ledger-panel :deep(.t-table th.t-table__cell--selectable) {
  text-align: center;
  vertical-align: middle;
  padding-inline: var(--jg-space-sm);
}
.ledger-panel :deep(.t-table td.t-table__cell--selectable) {
  text-align: center;
  vertical-align: top;
  padding-inline: var(--jg-space-sm);
}
.ledger-panel :deep(.t-table td.t-table__cell--selectable .t-checkbox) {
  display: inline-flex;
  align-items: center;
  vertical-align: top;
}
.ledger-panel :deep(.t-table:not(.t-table--bordered) .t-table__cell--selectable + th),
.ledger-panel :deep(.t-table:not(.t-table--bordered) .t-table__cell--selectable + td) {
  padding-left: var(--jg-space-md);
}
.ledger-panel :deep(.jg-mono-code) { white-space: nowrap; }
.record-cards { display: grid; gap: 10px; min-width: 0; padding: 12px; }
.record-cards__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--jg-color-border);
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.list-message {
  margin: 0;
  padding: 10px 16px;
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

.list-message.success { background: var(--jg-color-bg-success-soft); color: var(--jg-color-success); }
.list-message.danger { background: var(--jg-color-bg-danger-soft); color: var(--jg-color-danger); }
.package-confirm-text { margin: 0; color: var(--jg-color-text-secondary); }
.package-error { margin-top: var(--jg-space-sm); }

.archive-preview-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: calc(var(--jg-space-sm) + env(safe-area-inset-bottom, 0px));
}

.archive-image-preview {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.archive-image-preview__toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
}

.archive-image-preview__stage {
  display: grid;
  place-items: center;
  max-height: calc(var(--jg-visible-height, 100dvh) - 180px);
  overflow: auto;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-document-tray);
  border-radius: var(--jg-radius-control);
}

.archive-image-preview__stage img {
  display: block;
  max-width: 100%;
  max-height: calc(var(--jg-visible-height, 100dvh) - 220px);
  object-fit: contain;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-control);
}

@container jg-page (max-width: 620px) {
  .archive-filter-select,
  .filter-field {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
  .archive-kpi-strip { gap: var(--jg-space-sm) var(--jg-space-lg); }
  .archive-rules-toggle { margin-inline-start: 0; width: 100%; }
  .archive-rules-body { left: 0; right: auto; }
}
@media (max-width: 767px) {
  .archive-filter-select,
  .filter-field {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
  .archive-kpi-strip { gap: var(--jg-space-sm) var(--jg-space-lg); }
  .archive-rules-toggle { margin-inline-start: 0; width: 100%; }
  .archive-rules-body { left: 0; right: auto; }
  .archive-image-preview {
    padding-inline: var(--jg-space-xs);
  }
  .archive-image-preview__stage {
    max-height: none;
    overflow: visible;
    padding: var(--jg-space-sm);
  }
  .archive-image-preview__stage img {
    max-height: calc(var(--jg-visible-height, 100dvh) - 180px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
</style>
