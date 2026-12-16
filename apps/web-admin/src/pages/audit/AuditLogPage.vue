<template>
  <section ref="pageRef" class="audit-page jg-responsive-ledger">
    <JgPageHeader title="审计日志">
      <template #actions>
        <details class="audit-rules-toggle">
          <summary>记录范围说明</summary>
          <ul class="rule-list">
            <li
              v-for="rule in auditRequiredActions"
              :key="rule"
            >
              {{ rule }}
            </li>
          </ul>
        </details>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="loadError"
      theme="error"
      :message="loadError"
    >
      <template #operation>
        <t-button
          variant="text"
          size="small"
          @click="activeTab === 'download' ? loadFileDownloadAudits() : loadAuditLogs()"
        >
          重试
        </t-button>
      </template>
    </t-alert>

    <section class="jg-ledger-card audit-ledger-card">
      <div class="jg-ledger-card__tabs audit-tabs-bar">
        <t-tabs v-model="activeTab">
          <t-tab-panel
            value="recent"
            :label="`近期审计日志 ${summary.total}`"
          />
          <t-tab-panel
            value="download"
            :label="`文件下载审计 ${fileDownloadSummary.total}`"
          />
        </t-tabs>
      </div>

      <section
        v-if="activeTab === 'recent'"
        class="audit-tab-pane"
        aria-labelledby="recent-audit-title"
        :aria-busy="loading"
      >
        <h2 id="recent-audit-title" class="sr-only">
          近期审计日志
        </h2>
        <dl class="audit-kpi-strip">
          <div
            v-for="item in summaryValues"
            :key="item.label"
            class="audit-kpi-item"
          >
            <dt>{{ item.label }}</dt>
            <dd>{{ item.value }}</dd>
          </div>
        </dl>
        <div
          class="jg-ledger-card__toolbar recent-filter-bar"
          role="group"
          aria-label="近期审计筛选"
        >
          <t-select
            v-model="recentFilters.actor"
            size="small"
            clearable
            aria-label="操作人"
            placeholder="全部操作人"
            :options="recentActorOptions"
          />
          <t-select
            v-model="recentFilters.action"
            size="small"
            clearable
            aria-label="动作类型"
            placeholder="全部动作类型"
            :options="recentActionOptions"
          />
          <t-select
            v-model="recentFilters.businessType"
            size="small"
            clearable
            aria-label="业务类型"
            placeholder="全部业务类型"
            :options="recentBusinessTypeOptions"
          />
          <t-date-picker
            v-model="recentFilters.dateFrom"
            size="small"
            value-type="YYYY-MM-DD"
            clearable
            aria-label="开始日期"
            placeholder="开始日期"
          />
          <t-date-picker
            v-model="recentFilters.dateTo"
            size="small"
            value-type="YYYY-MM-DD"
            clearable
            aria-label="结束日期"
            placeholder="结束日期"
          />
          <t-input
            v-model="recentFilters.keyword"
            size="small"
            clearable
            aria-label="搜索审计日志"
            placeholder="搜索操作人 / 业务对象 / IP / 追溯信息"
          />
          <div class="filter-actions">
            <t-button
              variant="outline"
              size="small"
              @click="resetRecentFilters"
            >
              重置
            </t-button>
          </div>
        </div>
        <div v-if="isCompact" class="audit-cards">
          <p
            v-if="loading"
            role="status"
          >
            正在读取审计日志…
          </p>
          <t-empty
            v-else-if="!pagedAuditRows.length"
            title="暂无审计日志"
          />
          <BusinessRecordCard
            v-for="row in pagedAuditRows"
            :key="row.id"
            :title="row.action || '—'"
            :context="[row.actor || '—', row.businessType || '—', row.businessTarget || '—', formatAuditTimestamp(row.occurredAt)].filter(Boolean).join(' · ')"
          >
            <template #status>
              <t-tag
                size="small"
                :theme="statusTagTheme(row.riskTone)"
                variant="light"
              >
                {{ row.resultRisk || '—' }}
              </t-tag>
            </template>
            <template #details>
              <dl>
                <dt>业务对象</dt>
                <dd>
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="resolveAuditBusinessRoute(row)"
                    :label="row.businessTarget || '—'"
                  />
                </dd>
                <dt>原始 UTC</dt><dd class="jg-mono-code">{{ row.occurredAt || '—' }}</dd>
                <dt>IP 与设备</dt>
                <dd class="audit-network-cell">
                  <JgCopyText
                    :text="row.ipAddress === '-' ? '' : row.ipAddress"
                    :display-text="row.ipAddress || '—'"
                    label="IP 地址"
                  />
                  <t-tag
                    v-if="row.deviceLabel && row.deviceLabel !== '—'"
                    size="small"
                    variant="light"
                  >
                    {{ row.deviceLabel }}
                  </t-tag>
                </dd>
                <dt>操作说明</dt><dd>{{ row.summary || row.trace || '—' }}</dd>
              </dl>
            </template>
            <template #actions>
              <t-link
                theme="primary"
                @click="showAuditTrace(row)"
              >
                追溯详情
              </t-link>
            </template>
          </BusinessRecordCard>
        </div>
        <div v-else class="audit-table jg-table-region jg-table-region--wide">
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="recentTablePrefs"
            :data="pagedAuditRows"
            empty="暂无审计日志"
            empty-cell-text="—"
            :loading="loading"
            @sort-change="handleRecentSortChange"
            @reset-preferences="handleRecentResetPreferences"
          >
            <template #toolbar-left>
              <span class="audit-table-count">共 {{ sortedAuditRows.length }} 条日志</span>
            </template>
            <template #occurredAt="{ row }">
              <div
                class="audit-time"
                :title="formatAuditTimeTooltip(row.occurredAt)"
              >
                <span class="audit-time__date">{{ auditTimeParts(row.occurredAt)?.date ?? row.occurredAt }}</span>
                <span
                  v-if="auditTimeParts(row.occurredAt)"
                  class="audit-time__clock"
                >{{ auditTimeParts(row.occurredAt)?.time }}</span>
              </div>
            </template>
            <template #action="{ row }">
              <t-tag
                size="small"
                :theme="statusTagTheme(row.actionTone)"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.action, "—") }}
              </t-tag>
            </template>
            <template #businessType="{ row }">
              {{ sanitizeLedgerDisplayText(row.businessType, "—") }}
            </template>
            <template #businessTarget="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="resolveAuditBusinessRoute(row)"
                :label="row.businessTarget || '—'"
              />
            </template>
            <template #ipAddress="{ row }">
              <div class="audit-network-cell">
                <JgCopyText
                  :text="row.ipAddress === '-' ? '' : row.ipAddress"
                  :display-text="row.ipAddress || '—'"
                  label="IP 地址"
                />
                <t-tag
                  v-if="row.deviceLabel && row.deviceLabel !== '—'"
                  size="small"
                  variant="light"
                >
                  {{ row.deviceLabel }}
                </t-tag>
              </div>
            </template>
            <template #resultRisk="{ row }">
              <t-tag
                size="small"
                :theme="statusTagTheme(row.riskTone)"
                variant="light"
              >
                {{ row.resultRisk }}
              </t-tag>
            </template>
            <template #trace="{ row }">
              <JgLedgerSummaryCell :text="row.summary || row.trace || '—'" />
            </template>
            <template #operation="{ row }">
              <t-link
                theme="primary"
                @click="showAuditTrace(row)"
              >
                追溯详情
              </t-link>
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-if="filteredAuditRows.length"
          class="jg-ledger-card__footer audit-pagination"
        >
          <span class="audit-pagination__summary">共 {{ filteredAuditRows.length }} 条</span>
          <t-pagination
            v-model:current="recentPage"
            v-model:page-size="recentPageSize"
            size="small"
            :total="filteredAuditRows.length"
            :page-size-options="[20, 50, 100]"
            show-page-size
          />
        </div>
      </section>

      <section
        v-else-if="activeTab === 'download'"
        class="audit-tab-pane"
        aria-labelledby="file-audit-title"
        :aria-busy="fileDownloadLoading"
      >
        <h2 id="file-audit-title" class="sr-only">
          文件下载审计
        </h2>
        <dl class="audit-kpi-strip">
          <div
            v-for="item in fileDownloadMetrics"
            :key="item.label"
            class="audit-kpi-item"
          >
            <dt>{{ item.label }}</dt>
            <dd>{{ item.value }}</dd>
          </div>
        </dl>
        <div class="jg-ledger-card__toolbar download-filter-bar">
          <t-input
            v-model="fileDownloadFilters.actor"
            size="small"
            clearable
            aria-label="操作人"
            placeholder="操作人姓名"
          />
          <t-input
            v-model="fileDownloadFilters.fileName"
            size="small"
            clearable
            aria-label="文件名"
            placeholder="文件名"
          />
          <t-input
            v-model="fileDownloadFilters.downloadReason"
            size="small"
            clearable
            aria-label="下载原因"
            placeholder="下载原因"
          />
          <t-date-picker
            v-model="fileDownloadFilters.dateFrom"
            size="small"
            value-type="YYYY-MM-DD"
            clearable
            aria-label="下载开始日期"
            placeholder="开始日期"
          />
          <t-date-picker
            v-model="fileDownloadFilters.dateTo"
            size="small"
            value-type="YYYY-MM-DD"
            clearable
            aria-label="下载结束日期"
            placeholder="结束日期"
          />
          <t-input
            v-model="fileDownloadFilters.keyword"
            size="small"
            clearable
            aria-label="关键词"
            placeholder="业务对象 / IP / 审计说明"
          />
          <div class="filter-actions">
            <t-button
              variant="outline"
              size="small"
              @click="resetFileDownloadFilters"
            >
              重置
            </t-button>
          </div>
        </div>
        <div v-if="isCompact" class="audit-cards">
          <p
            v-if="fileDownloadLoading"
            role="status"
          >
            正在读取文件下载审计…
          </p>
          <t-empty
            v-else-if="!pagedFileDownloadRows.length"
            title="暂无文件下载审计"
          />
          <BusinessRecordCard
            v-for="row in pagedFileDownloadRows"
            :key="row.id"
            :title="row.fileName || '—'"
            :context="[row.actor || '—', row.downloadReason || '—', formatAuditTimestamp(row.occurredAt)].filter(Boolean).join(' · ')"
          >
            <template #status>
              <t-tag
                size="small"
                :theme="row.actionKind === 'download' ? 'warning' : 'primary'"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.action, "—") }}
              </t-tag>
            </template>
            <template #details>
              <dl>
                <dt>原始 UTC</dt><dd class="jg-mono-code">{{ row.occurredAt || '—' }}</dd>
                <dt>业务对象</dt>
                <dd>
                  <JgBusinessRecordLink
                    :new-tab="true"
                    :to="resolveAuditBusinessRoute(row)"
                    :label="row.businessTarget || '—'"
                  />
                </dd>
                <dt>IP 与设备</dt>
                <dd class="audit-network-cell">
                  <JgCopyText
                    :text="row.ipAddress === '-' ? '' : row.ipAddress"
                    :display-text="row.ipAddress || '—'"
                    label="IP 地址"
                  />
                  <t-tag
                    v-if="row.deviceLabel && row.deviceLabel !== '—'"
                    size="small"
                    variant="light"
                  >
                    {{ row.deviceLabel }}
                  </t-tag>
                </dd>
                <dt>审计说明</dt><dd>{{ row.summary || row.auditNote || '—' }}</dd>
              </dl>
            </template>
          </BusinessRecordCard>
        </div>
        <div v-else class="audit-table jg-table-region jg-table-region--wide">
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="wide"
            scroll-mode="viewport"
            :preferences="downloadTablePrefs"
            :data="pagedFileDownloadRows"
            empty="暂无文件下载审计"
            empty-cell-text="—"
            :loading="fileDownloadLoading"
            @sort-change="handleDownloadSortChange"
            @reset-preferences="handleDownloadResetPreferences"
          >
            <template #toolbar-left>
              <span class="audit-table-count">共 {{ sortedFileDownloadRows.length }} 条下载记录</span>
            </template>
            <template #occurredAt="{ row }">
              <div
                class="audit-time"
                :title="formatAuditTimeTooltip(row.occurredAt)"
              >
                <span class="audit-time__date">{{ auditTimeParts(row.occurredAt)?.date ?? row.occurredAt }}</span>
                <span
                  v-if="auditTimeParts(row.occurredAt)"
                  class="audit-time__clock"
                >{{ auditTimeParts(row.occurredAt)?.time }}</span>
              </div>
            </template>
            <template #action="{ row }">
              <t-tag
                size="small"
                :theme="row.actionKind === 'download' ? 'warning' : 'primary'"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.action, "—") }}
              </t-tag>
            </template>
            <template #businessTarget="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="resolveAuditBusinessRoute(row)"
                :label="row.businessTarget || '—'"
              />
            </template>
            <template #ipAddress="{ row }">
              <div class="audit-network-cell">
                <JgCopyText
                  :text="row.ipAddress === '-' ? '' : row.ipAddress"
                  :display-text="row.ipAddress || '—'"
                  label="IP 地址"
                />
                <t-tag
                  v-if="row.deviceLabel && row.deviceLabel !== '—'"
                  size="small"
                  variant="light"
                >
                  {{ row.deviceLabel }}
                </t-tag>
              </div>
            </template>
            <template #auditNote="{ row }">
              <JgLedgerSummaryCell :text="row.summary || row.auditNote || '—'" />
            </template>
          </JgLedgerTable>
        </div>
        <div
          v-if="filteredFileDownloadRows.length"
          class="jg-ledger-card__footer audit-pagination"
        >
          <span class="audit-pagination__summary">共 {{ filteredFileDownloadRows.length }} 条</span>
          <t-pagination
            v-model:current="downloadPage"
            v-model:page-size="downloadPageSize"
            size="small"
            :total="filteredFileDownloadRows.length"
            :page-size-options="[20, 50, 100]"
            show-page-size
          />
        </div>
      </section>
    </section>

    <t-dialog
      v-model:visible="traceDialogVisible"
      header="审计追溯详情"
      width="560px"
      :footer="false"
    >
      <div
        v-if="activeTraceRow"
        class="audit-trace-dialog"
      >
        <dl class="audit-trace-dl">
          <div class="audit-trace-dl__row">
            <dt>发生时间（北京时间 UTC+8）</dt>
            <dd class="jg-mono-code">
              {{ formatAuditTimestamp(activeTraceRow.occurredAt) || "—" }}
            </dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>原始 UTC</dt>
            <dd class="jg-mono-code">
              <JgCopyText
                :text="activeTraceRow.occurredAt || ''"
                :display-text="activeTraceRow.occurredAt || '—'"
                label="原始 UTC 时间"
              />
            </dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>操作人</dt>
            <dd>{{ activeTraceRow.actor || "—" }}</dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>动作类型</dt>
            <dd>
              <t-tag
                size="small"
                :theme="statusTagTheme(activeTraceRow.actionTone)"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(activeTraceRow.action, "—") }}
              </t-tag>
            </dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>业务类型</dt>
            <dd>{{ sanitizeLedgerDisplayText(activeTraceRow.businessType, "—") }}</dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>业务对象</dt>
            <dd>
              <JgBusinessRecordLink
                :to="resolveAuditBusinessRoute(activeTraceRow)"
                :label="activeTraceRow.businessTarget || '—'"
              />
            </dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>IP 地址</dt>
            <dd>
              <JgCopyText
                :text="activeTraceRow.ipAddress === '-' ? '' : activeTraceRow.ipAddress"
                :display-text="activeTraceRow.ipAddress || '—'"
                label="IP 地址"
              />
            </dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>终端设备</dt>
            <dd>{{ activeTraceRow.deviceLabel || "—" }}</dd>
          </div>
          <div class="audit-trace-dl__row">
            <dt>结果 / 风险</dt>
            <dd>
              <t-tag
                size="small"
                :theme="statusTagTheme(activeTraceRow.riskTone)"
                variant="light"
              >
                {{ activeTraceRow.resultRisk || "—" }}
              </t-tag>
            </dd>
          </div>
          <div class="audit-trace-dl__row audit-trace-dl__row--block">
            <dt>追溯说明</dt>
            <dd>{{ activeTraceRow.summary || activeTraceRow.trace || "—" }}</dd>
          </div>
        </dl>
        <div class="audit-trace-dialog__copy">
          <JgCopyText
            :text="activeTraceCopyText"
            display-text="复制完整追溯摘要"
            label="追溯摘要"
          />
        </div>
      </div>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { fetchAuditLogs, fetchFileDownloadAudits } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgCopyText from "../../components/JgCopyText.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { useCompactContainer } from "../../composables/useCompactViewport";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import { resolveAuditBusinessRoute } from "../../lib/business-record-route";
import { formatBeijingDateTime, splitBeijingDateTime } from "../../lib/date-display";
import { sanitizeLedgerDisplayText } from "../../lib/ledger-plain-text";
import type {
  AuditLogClientFilters,
  AuditLogRow,
  AuditTone,
  FileDownloadAuditFilters,
  FileDownloadAuditRow
} from "./audit-log.config";
import {
  AUDIT_LEDGER_COLUMN_DEFINITIONS,
  AUDIT_LEDGER_DEFAULT_SORT,
  auditRequiredActions,
  auditSummaryItems,
  emptyAuditLogClientFilters,
  emptyFileDownloadAuditFilters,
  FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS,
  filterAuditLogRows,
  filterFileDownloadAuditRows,
  resolveNextAuditTableSort,
  sortAuditLogRows,
  sortFileDownloadAuditRows
} from "./audit-log.config";

const auth = useAuthStore();
const loadError = ref("");
const activeTab = ref<"recent" | "download">("recent");
const traceDialogVisible = ref(false);
const activeTraceRow = ref<AuditLogRow | null>(null);
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 840);
const loading = ref(false);
const fileDownloadLoading = ref(false);
const auditRows = ref<AuditLogRow[]>([]);
const fileDownloadRows = ref<FileDownloadAuditRow[]>([]);
const recentFilters = reactive<AuditLogClientFilters>(emptyAuditLogClientFilters());
const recentPage = ref(1);
const recentPageSize = ref(20);
const fileDownloadFilters = reactive<FileDownloadAuditFilters>(emptyFileDownloadAuditFilters());
const downloadPage = ref(1);
const downloadPageSize = ref(20);
const summary = ref({
  total: 0,
  login: 0,
  approval: 0,
  file: 0,
  security: 0
});
const fileDownloadSummary = ref({
  total: 0,
  ticket: 0,
  downloaded: 0,
  missingReason: 0
});

const fileDownloadMetrics = computed(() => [
  { label: "下载相关", value: fileDownloadSummary.value.total },
  { label: "生成下载链接", value: fileDownloadSummary.value.ticket },
  { label: "实际下载", value: fileDownloadSummary.value.downloaded },
  { label: "缺少原因", value: fileDownloadSummary.value.missingReason }
]);

const summaryValues = computed(() => {
  const values = [
    summary.value.total,
    summary.value.login,
    summary.value.approval,
    summary.value.file,
    summary.value.security
  ];
  return auditSummaryItems.map((item, index) => ({ ...item, value: String(values[index] ?? 0) }));
});

const recentTablePrefs = useTablePreferences<AuditLogRow>({
  pageId: "audit-recent-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: AUDIT_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: AUDIT_LEDGER_DEFAULT_SORT
});
let lastAppliedRecentSort: PersonalTableSort | null = recentTablePrefs.sort.value
  ? { ...recentTablePrefs.sort.value }
  : { ...AUDIT_LEDGER_DEFAULT_SORT };

const downloadTablePrefs = useTablePreferences<FileDownloadAuditRow>({
  pageId: "audit-download-ledger",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS,
  defaultSort: AUDIT_LEDGER_DEFAULT_SORT
});
let lastAppliedDownloadSort: PersonalTableSort | null = downloadTablePrefs.sort.value
  ? { ...downloadTablePrefs.sort.value }
  : { ...AUDIT_LEDGER_DEFAULT_SORT };

const recentActorOptions = computed(() =>
  Array.from(new Set(auditRows.value.map((row) => row.actor).filter(Boolean)))
    .map((value) => ({ label: value, value }))
);

const recentActionOptions = computed(() =>
  Array.from(new Set(auditRows.value.map((row) => row.action).filter(Boolean)))
    .map((value) => ({ label: value, value }))
);

const recentBusinessTypeOptions = computed(() =>
  Array.from(new Set(auditRows.value.map((row) => row.businessType).filter(Boolean)))
    .map((value) => ({ label: value, value }))
);

const filteredAuditRows = computed(() =>
  filterAuditLogRows(auditRows.value, recentFilters)
);

const sortedAuditRows = computed(() =>
  sortAuditLogRows(
    filteredAuditRows.value,
    recentTablePrefs.sort.value ?? AUDIT_LEDGER_DEFAULT_SORT
  )
);

const pagedAuditRows = computed(() => {
  const start = (recentPage.value - 1) * recentPageSize.value;
  return sortedAuditRows.value.slice(start, start + recentPageSize.value);
});

const filteredFileDownloadRows = computed(() =>
  filterFileDownloadAuditRows(fileDownloadRows.value, fileDownloadFilters)
);

const sortedFileDownloadRows = computed(() =>
  sortFileDownloadAuditRows(
    filteredFileDownloadRows.value,
    downloadTablePrefs.sort.value ?? AUDIT_LEDGER_DEFAULT_SORT
  )
);

const pagedFileDownloadRows = computed(() => {
  const start = (downloadPage.value - 1) * downloadPageSize.value;
  return sortedFileDownloadRows.value.slice(start, start + downloadPageSize.value);
});

watch(
  () => [
    recentFilters.actor,
    recentFilters.action,
    recentFilters.businessType,
    recentFilters.dateFrom,
    recentFilters.dateTo,
    recentFilters.keyword,
    recentPageSize.value
  ],
  () => {
    recentPage.value = 1;
  }
);

watch(
  () => [
    fileDownloadFilters.actor,
    fileDownloadFilters.fileName,
    fileDownloadFilters.downloadReason,
    fileDownloadFilters.dateFrom,
    fileDownloadFilters.dateTo,
    fileDownloadFilters.keyword,
    downloadPageSize.value
  ],
  () => {
    downloadPage.value = 1;
  }
);

function handleRecentSortChange() {
  const nextSort = resolveNextAuditTableSort(
    recentTablePrefs.sort.value,
    lastAppliedRecentSort,
    AUDIT_LEDGER_DEFAULT_SORT
  );
  if (
    recentTablePrefs.sort.value?.key !== nextSort.key ||
    recentTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    recentTablePrefs.setSort(nextSort);
  }
  lastAppliedRecentSort = { ...nextSort };
  recentPage.value = 1;
}

function handleRecentResetPreferences() {
  lastAppliedRecentSort = { ...AUDIT_LEDGER_DEFAULT_SORT };
  recentPage.value = 1;
}

function handleDownloadSortChange() {
  const nextSort = resolveNextAuditTableSort(
    downloadTablePrefs.sort.value,
    lastAppliedDownloadSort,
    AUDIT_LEDGER_DEFAULT_SORT
  );
  if (
    downloadTablePrefs.sort.value?.key !== nextSort.key ||
    downloadTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    downloadTablePrefs.setSort(nextSort);
  }
  lastAppliedDownloadSort = { ...nextSort };
  downloadPage.value = 1;
}

function handleDownloadResetPreferences() {
  lastAppliedDownloadSort = { ...AUDIT_LEDGER_DEFAULT_SORT };
  downloadPage.value = 1;
}

function resetRecentFilters() {
  Object.assign(recentFilters, emptyAuditLogClientFilters());
  recentPage.value = 1;
}

let fileDownloadTabLoaded = false;

watch(activeTab, (tab) => {
  if (tab === "download" && !fileDownloadTabLoaded) {
    fileDownloadTabLoaded = true;
    void loadFileDownloadAudits();
  }
});

onMounted(() => {
  void loadAuditLogs();
});

async function loadAuditLogs() {
  loading.value = true;
  try {
    const result = await fetchAuditLogs();
    auditRows.value = result.rows as AuditLogRow[];
    summary.value = result.summary;
    loadError.value = "";
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "读取审计日志失败");
  } finally {
    loading.value = false;
  }
}

async function loadFileDownloadAudits() {
  fileDownloadLoading.value = true;
  try {
    const result = await fetchFileDownloadAudits();
    fileDownloadRows.value = result.rows as FileDownloadAuditRow[];
    fileDownloadSummary.value = result.summary;
    loadError.value = "";
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "读取文件下载审计失败");
  } finally {
    fileDownloadLoading.value = false;
  }
}

function resetFileDownloadFilters() {
  Object.assign(fileDownloadFilters, emptyFileDownloadAuditFilters());
  downloadPage.value = 1;
}

function auditTimeParts(value: string) {
  return splitBeijingDateTime(value);
}

function formatAuditTimestamp(value: string) {
  return formatBeijingDateTime(value, { seconds: true });
}

function formatAuditTimeTooltip(value: string) {
  const parts = splitBeijingDateTime(value);
  if (!parts) return value;
  return `北京时间 (UTC+8)：${parts.full}\n原始 UTC：${parts.rawIso}`;
}

const activeTraceCopyText = computed(() => {
  const row = activeTraceRow.value;
  if (!row) return "";
  const parts = splitBeijingDateTime(row.occurredAt);
  const timeInfo = parts
    ? `北京时间 ${parts.full}（原始 UTC：${parts.rawIso}）`
    : row.occurredAt;
  const deviceInfo = row.deviceLabel && row.deviceLabel !== "—" ? ` · 终端：${row.deviceLabel}` : "";
  return `${timeInfo} · 操作人：${row.actor || "—"} · IP：${row.ipAddress}${deviceInfo} · ${row.summary || row.trace || "—"}`;
});

function showAuditTrace(row: AuditLogRow) {
  activeTraceRow.value = row;
  traceDialogVisible.value = true;
}

function statusTagTheme(tone: AuditTone) {
  const themeByTone = {
    default: "default",
    primary: "primary",
    warning: "warning",
    danger: "danger",
    success: "success"
  } as const;

  return themeByTone[tone];
}
</script>

<style scoped>
.audit-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.recent-filter-bar {
  display: grid;
  grid-template-columns: repeat(3, minmax(140px, 180px)) repeat(2, minmax(136px, 160px)) minmax(180px, 1fr) auto;
  gap: var(--jg-space-sm);
  align-items: center;
}

.audit-table-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.audit-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.audit-pagination__summary {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

@container jg-page (max-width: 1120px) {
  .recent-filter-bar {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 820px) {
  .recent-filter-bar {
    grid-template-columns: minmax(0, 1fr);
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.audit-rules-toggle {
  position: relative;
  font-size: 13px;
}

.audit-rules-toggle summary {
  cursor: pointer;
  color: var(--jg-color-brand);
  list-style: none;
  padding: 4px 10px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
}

.rule-list {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 20;
  width: min(380px, 88vw);
  margin: 0;
  padding: 12px 16px 12px 28px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
  color: var(--jg-color-text-secondary);
  font-size: 12px;
  display: grid;
  gap: 6px;
}

.audit-trace-dialog {
  display: grid;
  gap: var(--jg-space-lg);
}

.audit-trace-dl {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
}

.audit-trace-dl__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding-bottom: var(--jg-space-sm);
  border-bottom: 1px solid var(--jg-color-border);
  font-size: var(--jg-font-size-body);
}

.audit-trace-dl__row--block {
  display: grid;
  gap: var(--jg-space-xs);
}

.audit-trace-dl__row dt {
  margin: 0;
  color: var(--jg-color-text-secondary);
  flex-shrink: 0;
}

.audit-trace-dl__row dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  text-align: right;
  overflow-wrap: anywhere;
}

.audit-trace-dl__row--block dd {
  text-align: left;
  line-height: var(--jg-line-height-body);
}

.audit-trace-dialog__copy {
  display: flex;
  justify-content: flex-end;
}

.audit-ledger-card { overflow: hidden; }
.audit-tab-pane { display: grid; min-width: 0; }

.audit-kpi-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 28px;
  margin: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
}

.audit-kpi-item {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
}

.audit-kpi-item dt {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.audit-kpi-item dd {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.download-filter-bar {
  display: grid;
  grid-template-columns: repeat(3, minmax(130px, 1fr)) repeat(2, minmax(136px, 160px)) minmax(160px, 1fr) auto;
  gap: var(--jg-space-sm);
  align-items: center;
}

.filter-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.audit-time {
  display: grid;
  gap: 2px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.audit-time__date {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.audit-time__clock {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.audit-network-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.audit-summary-text {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  line-height: 1.5;
}

.audit-cards { display: grid; gap: 10px; min-width: 0; padding: 12px; }

@container jg-page (max-width: 960px) {
  .download-filter-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .filter-actions { grid-column: 1 / -1; }
}

@container jg-page (max-width: 620px) {
  .download-filter-bar { grid-template-columns: minmax(0, 1fr); }
  .rule-list { left: 0; right: auto; }
}
</style>
