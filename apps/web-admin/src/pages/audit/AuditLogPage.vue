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

      <div
        v-if="activeProjectFilterLabel"
        class="audit-project-banner"
        role="status"
      >
        <t-tag
          size="small"
          theme="primary"
          variant="light"
        >
          项目筛选：{{ activeProjectFilterLabel }}
        </t-tag>
        <t-button
          variant="text"
          size="small"
          @click="clearProjectFilter"
        >
          清除项目筛选
        </t-button>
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
        <div
          class="audit-kpi-strip"
          role="group"
          aria-label="日志分类统计"
        >
          <t-button
            v-for="item in summaryValues"
            :key="item.key"
            variant="text"
            size="small"
            class="audit-kpi-item"
            :class="{ 'audit-kpi-item--active': recentFilters.actionCategory === item.key }"
            :aria-pressed="recentFilters.actionCategory === item.key"
            @click="selectActionCategory(item.key)"
          >
            <span class="audit-kpi-item__label">{{ item.label }}</span>
            <span class="audit-kpi-item__value">{{ item.value }}</span>
          </t-button>
        </div>
        <div
          class="jg-ledger-card__toolbar recent-filter-bar"
          role="group"
          aria-label="近期审计筛选"
        >
          <t-select
            v-model="recentFilters.actionCategory"
            size="small"
            aria-label="动作分类"
            placeholder="全部类别"
            :options="auditActionCategoryOptions"
          />
          <t-auto-complete
            v-model="recentFilters.actor"
            size="small"
            clearable
            filterable
            highlight-keyword
            aria-label="操作人"
            placeholder="操作人姓名"
            :options="recentActorOptions"
          />
          <t-select
            v-model="recentFilters.action"
            size="small"
            clearable
            filterable
            aria-label="动作类型"
            placeholder="全部动作类型"
            :options="recentActionOptions"
          />
          <t-select
            v-model="recentFilters.businessType"
            size="small"
            clearable
            filterable
            aria-label="业务类型"
            placeholder="全部业务类型"
            :options="recentBusinessTypeOptions"
          />
          <t-input
            v-model="recentFilters.projectId"
            size="small"
            clearable
            aria-label="项目筛选"
            placeholder="项目编号 / 名称"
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
            class="recent-filter-bar__keyword"
            size="small"
            clearable
            aria-label="搜索审计日志"
            placeholder="搜索动作 / 业务编号 / 操作人 / IP / 摘要"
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
            v-else-if="!sortedAuditRows.length"
            title="暂无审计日志"
          />
          <BusinessRecordCard
            v-for="row in sortedAuditRows"
            :key="row.id"
            :title="row.summary || row.action || '—'"
            :context="[row.actor || '—', sanitizeLedgerDisplayText(row.action, '—'), row.businessTarget || '—', formatAuditTimestamp(row.occurredAt)].filter(Boolean).join(' · ')"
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
                <dt>业务类型</dt><dd>{{ sanitizeLedgerDisplayText(row.businessType, '—') }}</dd>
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
        <div v-else class="audit-table jg-table-region">
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="auto"
            scroll-mode="viewport"
            :table-content-width="recentTableContentWidth"
            :preferences="recentTablePrefs"
            :data="sortedAuditRows"
            empty="暂无审计日志"
            empty-cell-text="—"
            :loading="loading"
            @sort-change="handleRecentSortChange"
            @reset-preferences="handleRecentResetPreferences"
          >
            <template #toolbar-left>
              <span class="audit-table-count">共 {{ recentTotal }} 条日志</span>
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
            <template #summary="{ row }">
              <JgLedgerSummaryCell :text="row.summary || row.trace || '—'" />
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
          v-if="recentTotal > 0"
          class="jg-ledger-card__footer audit-pagination"
        >
          <span class="audit-pagination__summary">共 {{ recentTotal }} 条</span>
          <t-pagination
            v-model:current="recentPage"
            v-model:page-size="recentPageSize"
            size="small"
            :total="recentTotal"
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
        <dl class="audit-kpi-strip audit-kpi-strip--static">
          <div
            v-for="item in fileDownloadMetrics"
            :key="item.label"
            class="audit-kpi-item audit-kpi-item--static"
          >
            <dt class="audit-kpi-item__label">{{ item.label }}</dt>
            <dd class="audit-kpi-item__value">{{ item.value }}</dd>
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
          <t-input
            v-model="fileDownloadFilters.projectId"
            size="small"
            clearable
            aria-label="项目筛选"
            placeholder="项目编号 / 名称"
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
            v-else-if="!sortedFileDownloadRows.length"
            title="暂无文件下载审计"
          />
          <BusinessRecordCard
            v-for="row in sortedFileDownloadRows"
            :key="row.id"
            :title="row.fileName || '—'"
            :context="[row.actor || '—', row.downloadReason || '—', formatAuditTimestamp(row.occurredAt)].filter(Boolean).join(' · ')"
          >
            <template #status>
              <t-tag
                size="small"
                :theme="downloadActionTagTheme(row)"
                variant="light"
              >
                {{ sanitizeLedgerDisplayText(row.action, "—") }}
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
        <div v-else class="audit-table jg-table-region">
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="auto"
            scroll-mode="viewport"
            :table-content-width="downloadTableContentWidth"
            :preferences="downloadTablePrefs"
            :data="sortedFileDownloadRows"
            empty="暂无文件下载审计"
            empty-cell-text="—"
            :loading="fileDownloadLoading"
            @sort-change="handleDownloadSortChange"
            @reset-preferences="handleDownloadResetPreferences"
          >
            <template #toolbar-left>
              <span class="audit-table-count">共 {{ downloadTotal }} 条下载记录</span>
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
                :theme="downloadActionTagTheme(row)"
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
          v-if="downloadTotal > 0"
          class="jg-ledger-card__footer audit-pagination"
        >
          <span class="audit-pagination__summary">共 {{ downloadTotal }} 条</span>
          <t-pagination
            v-model:current="downloadPage"
            v-model:page-size="downloadPageSize"
            size="small"
            :total="downloadTotal"
            :page-size-options="[20, 50, 100]"
            show-page-size
          />
        </div>
      </section>
    </section>

    <t-dialog
      attach="body"
      v-model:visible="traceDialogVisible"
      header="审计追溯详情"
      width="min(640px, 94vw)"
      placement="center"
      :footer="false"
    >
      <div
        v-if="activeTraceRow"
        class="audit-trace-dialog"
      >
        <dl class="audit-trace-dl">
          <div class="audit-trace-dl__row">
            <dt>操作时间（北京时间）</dt>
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
                :new-tab="true"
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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  fetchAuditLogs,
  fetchFileDownloadAudits,
  type AuditLogProjectContext
} from "../../api/core-flow-read.api";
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
  AuditActionCategory,
  AuditLogClientFilters,
  AuditLogRow,
  AuditTone,
  FileDownloadAuditFilters,
  FileDownloadAuditRow
} from "./audit-log.config";
import {
  AUDIT_LEDGER_COLUMN_DEFINITIONS,
  AUDIT_LEDGER_DEFAULT_SORT,
  auditActionCategoryOptions,
  auditRequiredActions,
  auditSummaryItems,
  emptyAuditLogClientFilters,
  emptyFileDownloadAuditFilters,
  FILE_DOWNLOAD_AUDIT_COLUMN_DEFINITIONS,
  normalizeAuditActionCategoryQuery,
  readRouteProjectFilter,
  resolveNextAuditTableSort
} from "./audit-log.config";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const loadError = ref("");
const activeTab = ref<"recent" | "download">(
  route.query?.tab === "download" ? "download" : "recent"
);
const traceDialogVisible = ref(false);
const activeTraceRow = ref<AuditLogRow | null>(null);
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 840);
const loading = ref(false);
const fileDownloadLoading = ref(false);
const auditRows = ref<AuditLogRow[]>([]);
const fileDownloadRows = ref<FileDownloadAuditRow[]>([]);
const knownActors = ref<string[]>([]);
const knownActions = ref<string[]>([]);
const knownBusinessTypes = ref<string[]>([]);
const resolvedProject = ref<AuditLogProjectContext | null>(null);

const initialProjectFilter = readRouteProjectFilter((route.query ?? {}) as Record<string, unknown>);
const initialKeyword = typeof route.query?.keyword === "string" ? route.query.keyword.trim() : "";
const initialCategory = normalizeAuditActionCategoryQuery(route.query?.actionCategory);

const recentFilters = reactive<AuditLogClientFilters>({
  ...emptyAuditLogClientFilters(),
  projectId: initialProjectFilter,
  keyword: initialKeyword,
  actionCategory: initialCategory
});
const recentPage = ref(1);
const recentPageSize = ref(20);
const recentTotal = ref(0);

const fileDownloadFilters = reactive<FileDownloadAuditFilters>({
  ...emptyFileDownloadAuditFilters(),
  projectId: initialProjectFilter,
  keyword: initialKeyword
});
const downloadPage = ref(1);
const downloadPageSize = ref(20);
const downloadTotal = ref(0);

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

const activeProjectFilterText = computed(() =>
  (activeTab.value === "download" ? fileDownloadFilters.projectId : recentFilters.projectId).trim()
);

const activeProjectFilterLabel = computed(() => {
  const raw = activeProjectFilterText.value;
  if (!raw) return "";
  if (
    resolvedProject.value &&
    (resolvedProject.value.id === raw ||
      resolvedProject.value.code === raw ||
      resolvedProject.value.name === raw)
  ) {
    return `${resolvedProject.value.code} · ${resolvedProject.value.name}`;
  }
  return raw;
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
  schemaVersion: 4,
  userId: () => auth.user?.id,
  columns: AUDIT_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: AUDIT_LEDGER_DEFAULT_SORT
});
const recentTableContentWidth = computed(() => {
  const total = recentTablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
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
const downloadTableContentWidth = computed(() => {
  const total = downloadTablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});
let lastAppliedDownloadSort: PersonalTableSort | null = downloadTablePrefs.sort.value
  ? { ...downloadTablePrefs.sort.value }
  : { ...AUDIT_LEDGER_DEFAULT_SORT };

const sortedAuditRows = computed(() => auditRows.value);

const recentActorOptions = computed(() => {
  const values = new Set(knownActors.value);
  const current = (recentFilters.actor ?? "").trim();
  if (current) values.add(current);
  return Array.from(values);
});

const recentActionOptions = computed(() => {
  const values = new Set(knownActions.value);
  const current = recentFilters.action.trim();
  if (current) values.add(current);
  return Array.from(values).map((value) => ({ label: value, value }));
});

const recentBusinessTypeOptions = computed(() => {
  const values = new Set(knownBusinessTypes.value);
  const current = recentFilters.businessType.trim();
  if (current) values.add(current);
  return Array.from(values).map((value) => ({ label: value, value }));
});

function recordRecentFilterOptions(rows: readonly AuditLogRow[]) {
  const actorSet = new Set(knownActors.value);
  const actionSet = new Set(knownActions.value);
  const businessTypeSet = new Set(knownBusinessTypes.value);
  for (const row of rows) {
    if (row.actor) actorSet.add(row.actor);
    if (row.action) actionSet.add(row.action);
    if (row.businessType) businessTypeSet.add(row.businessType);
  }
  knownActors.value = Array.from(actorSet);
  knownActions.value = Array.from(actionSet);
  knownBusinessTypes.value = Array.from(businessTypeSet);
}

const sortedFileDownloadRows = computed(() => fileDownloadRows.value);

let recentReloadTimer: ReturnType<typeof setTimeout> | null = null;
let downloadReloadTimer: ReturnType<typeof setTimeout> | null = null;
let fileDownloadTabLoaded = false;
let suppressWatchDepth = 0;
let recentPageResetByFilter = false;
let downloadPageResetByFilter = false;
let pendingSyncedQueryKey: string | null = null;
let auditLogsRequestSeq = 0;
let fileDownloadRequestSeq = 0;

function serializeQuery(query: Record<string, unknown>): string {
  return Object.keys(query)
    .filter((key) => typeof query[key] === "string" && (query[key] as string).length > 0)
    .sort()
    .map((key) => `${key}=${query[key] as string}`)
    .join("&");
}

function clearPendingReloadTimers() {
  if (recentReloadTimer) {
    clearTimeout(recentReloadTimer);
    recentReloadTimer = null;
  }
  if (downloadReloadTimer) {
    clearTimeout(downloadReloadTimer);
    downloadReloadTimer = null;
  }
}

function runWithSuppressedWatchers(mutate: () => void) {
  suppressWatchDepth += 1;
  try {
    mutate();
  } finally {
    void nextTick().finally(() => {
      suppressWatchDepth = Math.max(0, suppressWatchDepth - 1);
    });
  }
}

function scheduleRecentReload(resetPage = true) {
  if (resetPage && recentPage.value !== 1) {
    recentPageResetByFilter = true;
    recentPage.value = 1;
  }
  if (recentReloadTimer) clearTimeout(recentReloadTimer);
  recentReloadTimer = setTimeout(() => {
    recentReloadTimer = null;
    syncUrlQuery();
    void loadAuditLogs();
  }, 220);
}

function scheduleDownloadReload(resetPage = true) {
  if (resetPage && downloadPage.value !== 1) {
    downloadPageResetByFilter = true;
    downloadPage.value = 1;
  }
  if (downloadReloadTimer) clearTimeout(downloadReloadTimer);
  downloadReloadTimer = setTimeout(() => {
    downloadReloadTimer = null;
    syncUrlQuery();
    void loadFileDownloadAudits();
  }, 220);
}

function syncUrlQuery() {
  if (typeof router?.replace !== "function") return;
  const projectId = activeProjectFilterText.value;
  const nextQuery: Record<string, string> = {};
  if (activeTab.value === "download") nextQuery.tab = "download";
  if (projectId) nextQuery.projectId = projectId;
  const kw = (activeTab.value === "download" ? fileDownloadFilters.keyword : recentFilters.keyword).trim();
  if (kw) nextQuery.keyword = kw;
  if (activeTab.value === "recent" && recentFilters.actionCategory !== "all") {
    nextQuery.actionCategory = recentFilters.actionCategory;
  }
  const currentQuery = (route.query ?? {}) as Record<string, unknown>;
  const unchanged =
    Object.keys(nextQuery).length === Object.keys(currentQuery).length &&
    Object.entries(nextQuery).every(([key, value]) => currentQuery[key] === value);
  if (unchanged) return;
  pendingSyncedQueryKey = serializeQuery(nextQuery);
  void router.replace({ query: nextQuery });
}

watch(
  () => [
    recentFilters.actionCategory,
    recentFilters.actor,
    recentFilters.projectId,
    recentFilters.action,
    recentFilters.businessType,
    recentFilters.dateFrom,
    recentFilters.dateTo,
    recentFilters.keyword
  ],
  () => {
    if (suppressWatchDepth > 0) return;
    if (recentFilters.projectId !== fileDownloadFilters.projectId) {
      fileDownloadFilters.projectId = recentFilters.projectId;
    }
    scheduleRecentReload(true);
  }
);

watch([recentPage, recentPageSize], ([page, size], [prevPage, prevSize]) => {
  if (suppressWatchDepth > 0) {
    recentPageResetByFilter = false;
    return;
  }
  if (size !== prevSize && page !== 1) {
    recentPageResetByFilter = false;
    recentPage.value = 1;
    return;
  }
  if (recentPageResetByFilter) {
    recentPageResetByFilter = false;
    if (size === prevSize) return;
  }
  if (page === prevPage && size === prevSize) return;
  if (recentReloadTimer) {
    clearTimeout(recentReloadTimer);
    recentReloadTimer = null;
    syncUrlQuery();
  }
  void loadAuditLogs();
});

watch(
  () => [
    fileDownloadFilters.projectId,
    fileDownloadFilters.actor,
    fileDownloadFilters.fileName,
    fileDownloadFilters.downloadReason,
    fileDownloadFilters.dateFrom,
    fileDownloadFilters.dateTo,
    fileDownloadFilters.keyword
  ],
  () => {
    if (suppressWatchDepth > 0) return;
    if (fileDownloadFilters.projectId !== recentFilters.projectId) {
      recentFilters.projectId = fileDownloadFilters.projectId;
    }
    if (!fileDownloadTabLoaded) return;
    scheduleDownloadReload(true);
  }
);

watch([downloadPage, downloadPageSize], ([page, size], [prevPage, prevSize]) => {
  if (suppressWatchDepth > 0) {
    downloadPageResetByFilter = false;
    return;
  }
  if (size !== prevSize && page !== 1) {
    downloadPageResetByFilter = false;
    downloadPage.value = 1;
    return;
  }
  if (downloadPageResetByFilter) {
    downloadPageResetByFilter = false;
    if (size === prevSize) return;
  }
  if (page === prevPage && size === prevSize) return;
  if (!fileDownloadTabLoaded) return;
  if (downloadReloadTimer) {
    clearTimeout(downloadReloadTimer);
    downloadReloadTimer = null;
    syncUrlQuery();
  }
  void loadFileDownloadAudits();
});

watch(
  () => route.query,
  (nextQuery) => {
    const queryObj = (nextQuery ?? {}) as Record<string, unknown>;
    const incomingKey = serializeQuery(queryObj);
    if (pendingSyncedQueryKey !== null && incomingKey === pendingSyncedQueryKey) {
      pendingSyncedQueryKey = null;
      return;
    }
    pendingSyncedQueryKey = null;
    const nextProject = readRouteProjectFilter(queryObj);
    const nextKeyword = typeof queryObj.keyword === "string" ? queryObj.keyword.trim() : "";
    const nextCategory = normalizeAuditActionCategoryQuery(queryObj.actionCategory);
    const nextTab = queryObj.tab === "download" ? "download" : "recent";
    const changed =
      nextProject !== recentFilters.projectId ||
      nextProject !== fileDownloadFilters.projectId ||
      nextKeyword !== recentFilters.keyword ||
      nextKeyword !== fileDownloadFilters.keyword ||
      nextCategory !== recentFilters.actionCategory ||
      nextTab !== activeTab.value;
    if (!changed) return;
    clearPendingReloadTimers();
    recentPageResetByFilter = false;
    downloadPageResetByFilter = false;
    runWithSuppressedWatchers(() => {
      recentFilters.projectId = nextProject;
      fileDownloadFilters.projectId = nextProject;
      recentFilters.keyword = nextKeyword;
      fileDownloadFilters.keyword = nextKeyword;
      recentFilters.actionCategory = nextCategory;
      activeTab.value = nextTab;
      recentPage.value = 1;
      downloadPage.value = 1;
    });
    const loadFullDownload = nextTab === "download" || fileDownloadTabLoaded;
    if (nextTab === "download") {
      fileDownloadTabLoaded = true;
    }
    void loadAuditLogs();
    void loadFileDownloadAudits({ summaryOnly: !loadFullDownload });
  }
);

function selectActionCategory(category: AuditActionCategory) {
  recentFilters.actionCategory = category;
}

function reloadBothTabsAfterFilterReset() {
  clearPendingReloadTimers();
  syncUrlQuery();
  void loadAuditLogs();
  void loadFileDownloadAudits({ summaryOnly: !fileDownloadTabLoaded });
}

function clearProjectFilter() {
  recentPageResetByFilter = false;
  downloadPageResetByFilter = false;
  runWithSuppressedWatchers(() => {
    recentFilters.projectId = "";
    fileDownloadFilters.projectId = "";
    resolvedProject.value = null;
    recentPage.value = 1;
    downloadPage.value = 1;
  });
  reloadBothTabsAfterFilterReset();
}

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
  if (recentPage.value !== 1) {
    recentPageResetByFilter = true;
    recentPage.value = 1;
  }
  void loadAuditLogs();
}

function handleRecentResetPreferences() {
  lastAppliedRecentSort = { ...AUDIT_LEDGER_DEFAULT_SORT };
  if (recentPage.value !== 1) {
    recentPageResetByFilter = true;
    recentPage.value = 1;
  }
  void loadAuditLogs();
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
  if (downloadPage.value !== 1) {
    downloadPageResetByFilter = true;
    downloadPage.value = 1;
  }
  fileDownloadTabLoaded = true;
  void loadFileDownloadAudits();
}

function handleDownloadResetPreferences() {
  lastAppliedDownloadSort = { ...AUDIT_LEDGER_DEFAULT_SORT };
  if (downloadPage.value !== 1) {
    downloadPageResetByFilter = true;
    downloadPage.value = 1;
  }
  fileDownloadTabLoaded = true;
  void loadFileDownloadAudits();
}

function resetRecentFilters() {
  recentPageResetByFilter = false;
  downloadPageResetByFilter = false;
  runWithSuppressedWatchers(() => {
    Object.assign(recentFilters, emptyAuditLogClientFilters());
    fileDownloadFilters.projectId = "";
    resolvedProject.value = null;
    recentPage.value = 1;
    downloadPage.value = 1;
  });
  reloadBothTabsAfterFilterReset();
}

watch(activeTab, (tab) => {
  if (suppressWatchDepth > 0) return;
  syncUrlQuery();
  if (tab === "download" && !fileDownloadTabLoaded) {
    fileDownloadTabLoaded = true;
    void loadFileDownloadAudits();
  }
});

onMounted(() => {
  void loadAuditLogs();
  if (activeTab.value === "download") {
    fileDownloadTabLoaded = true;
    void loadFileDownloadAudits();
  } else {
    void loadFileDownloadAudits({ summaryOnly: true });
  }
});

onBeforeUnmount(() => {
  clearPendingReloadTimers();
});

async function loadAuditLogs() {
  const requestSeq = ++auditLogsRequestSeq;
  loading.value = true;
  const activeSort = recentTablePrefs.sort.value ?? AUDIT_LEDGER_DEFAULT_SORT;
  try {
    const result = await fetchAuditLogs({
      page: recentPage.value,
      pageSize: recentPageSize.value,
      projectId: recentFilters.projectId,
      actionCategory: recentFilters.actionCategory,
      actor: recentFilters.actor,
      action: recentFilters.action,
      businessType: recentFilters.businessType,
      dateFrom: recentFilters.dateFrom,
      dateTo: recentFilters.dateTo,
      keyword: recentFilters.keyword,
      sortBy: activeSort.key,
      sortOrder: activeSort.direction
    });
    if (requestSeq !== auditLogsRequestSeq) return;
    const rows = result.rows as AuditLogRow[];
    auditRows.value = rows;
    recordRecentFilterOptions(rows);
    summary.value = result.summary;
    recentTotal.value = result.total ?? result.summary?.total ?? result.rows.length;
    if (result.project) {
      resolvedProject.value = result.project;
    } else if (!recentFilters.projectId.trim()) {
      resolvedProject.value = null;
    }
    loadError.value = "";
  } catch (error) {
    if (requestSeq !== auditLogsRequestSeq) return;
    loadError.value = formatUnknownApiError(error, "读取审计日志失败");
  } finally {
    if (requestSeq === auditLogsRequestSeq) {
      loading.value = false;
    }
  }
}

async function loadFileDownloadAudits(options: { summaryOnly?: boolean } = {}) {
  const requestSeq = ++fileDownloadRequestSeq;
  const summaryOnly = options.summaryOnly === true;
  if (!summaryOnly) {
    fileDownloadLoading.value = true;
  }
  const activeSort = downloadTablePrefs.sort.value ?? AUDIT_LEDGER_DEFAULT_SORT;
  try {
    const result = await fetchFileDownloadAudits({
      page: summaryOnly ? 1 : downloadPage.value,
      pageSize: summaryOnly ? 1 : downloadPageSize.value,
      projectId: fileDownloadFilters.projectId,
      actor: fileDownloadFilters.actor,
      fileName: fileDownloadFilters.fileName,
      downloadReason: fileDownloadFilters.downloadReason,
      dateFrom: fileDownloadFilters.dateFrom,
      dateTo: fileDownloadFilters.dateTo,
      keyword: fileDownloadFilters.keyword,
      ...(summaryOnly ? {} : { sortBy: activeSort.key, sortOrder: activeSort.direction })
    });
    if (requestSeq !== fileDownloadRequestSeq) return;
    fileDownloadSummary.value = result.summary;
    downloadTotal.value = result.total ?? result.summary?.total ?? result.rows.length;
    if (result.project) {
      resolvedProject.value = result.project;
    } else if (!fileDownloadFilters.projectId.trim()) {
      resolvedProject.value = null;
    }
    if (!summaryOnly) {
      fileDownloadRows.value = result.rows as FileDownloadAuditRow[];
      loadError.value = "";
    }
  } catch (error) {
    if (requestSeq !== fileDownloadRequestSeq) return;
    if (!summaryOnly) {
      loadError.value = formatUnknownApiError(error, "读取文件下载审计失败");
    }
  } finally {
    if (requestSeq === fileDownloadRequestSeq && !summaryOnly) {
      fileDownloadLoading.value = false;
    }
  }
}

function resetFileDownloadFilters() {
  recentPageResetByFilter = false;
  downloadPageResetByFilter = false;
  runWithSuppressedWatchers(() => {
    Object.assign(fileDownloadFilters, emptyFileDownloadAuditFilters());
    recentFilters.projectId = "";
    resolvedProject.value = null;
    recentPage.value = 1;
    downloadPage.value = 1;
  });
  reloadBothTabsAfterFilterReset();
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

function downloadActionTagTheme(row: FileDownloadAuditRow) {
  if (row.action.includes("拦截")) return "danger";
  if (row.actionKind === "download") return "warning";
  return "primary";
}
</script>

<style scoped>
.audit-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.audit-project-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-md);
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}

.recent-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: center;
}

.recent-filter-bar > * {
  flex: 1 1 168px;
  min-width: 152px;
}

.recent-filter-bar > :deep(.t-date-picker) {
  flex: 1 1 168px;
  min-width: 156px;
}

.recent-filter-bar > .recent-filter-bar__keyword {
  flex: 2 1 220px;
  min-width: 180px;
}

.recent-filter-bar > .filter-actions {
  flex: 0 0 auto;
  min-width: auto;
  margin-left: auto;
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

@container jg-page (max-width: 820px) {
  .recent-filter-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .recent-filter-bar > .filter-actions {
    margin-left: 0;
  }
}

@media (max-width: 767px) {
  .recent-filter-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }

  .recent-filter-bar > .filter-actions {
    margin-left: 0;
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

.audit-rules-toggle summary::-webkit-details-marker {
  display: none;
}

.rule-list {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: var(--jg-z-summary-bar);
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
  gap: var(--jg-space-xs) var(--jg-space-md);
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-panel);
}

.audit-kpi-item {
  display: inline-flex;
  align-items: baseline;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: 1px solid transparent;
  border-radius: var(--jg-radius-control);
  background: transparent;
  transition: background-color var(--jg-duration-fast) ease, border-color var(--jg-duration-fast) ease;
}

.audit-kpi-item:hover {
  background: var(--jg-color-bg-muted);
}

.audit-kpi-item--active {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.audit-kpi-item--static {
  cursor: default;
  padding-inline: var(--jg-space-xs);
}

.audit-kpi-item--static:hover {
  background: transparent;
}

.audit-kpi-item__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  margin-right: var(--jg-space-xs);
}

.audit-kpi-item__value {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.download-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  align-items: center;
}

.download-filter-bar > * {
  flex: 1 1 168px;
  min-width: 152px;
}

.download-filter-bar > :deep(.t-date-picker) {
  flex: 1 1 168px;
  min-width: 156px;
}

.download-filter-bar > .filter-actions {
  flex: 0 0 auto;
  min-width: auto;
  margin-left: auto;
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

.audit-cards { display: grid; gap: 10px; min-width: 0; padding: 12px; }

@container jg-page (max-width: 820px) {
  .download-filter-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .download-filter-bar > .filter-actions {
    margin-left: 0;
    justify-content: flex-start;
  }
  .rule-list { left: 0; right: auto; }
}

@media (max-width: 767px) {
  .download-filter-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .download-filter-bar > .filter-actions {
    margin-left: 0;
    justify-content: flex-start;
  }
  .rule-list { left: 0; right: auto; }
}
</style>
