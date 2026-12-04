<template>
  <section class="audit-page jg-responsive-ledger">
    <BusinessPageHeader title="审计日志">
      <template #actions>
        <t-button
          variant="outline"
          @click="showNotice('导出审计暂未接入；当前可以在线查看近期审计记录。')"
        >
          导出审计
        </t-button>
        <t-button
          variant="outline"
          :aria-expanded="showRules"
          @click="showRules = !showRules"
        >
          查看规则
        </t-button>
      </template>
    </BusinessPageHeader>

    <ul
      v-if="showRules"
      class="rule-list"
    >
      <li
        v-for="rule in auditRequiredActions"
        :key="rule"
      >
        {{ rule }}
      </li>
    </ul>

    <div
      v-if="message"
      class="list-message"
      role="status"
    >
      {{ message }}
    </div>

    <section
      class="audit-section"
      aria-labelledby="file-audit-title"
      :aria-busy="fileDownloadLoading"
    >
      <h2 id="file-audit-title">
        文件下载审计
      </h2>
      <div class="download-filter-bar">
        <label class="filter-field">
          <span>操作人</span>
          <t-input
            v-model="fileDownloadFilters.actor"
            size="small"
            placeholder="输入姓名"
          />
        </label>
        <label class="filter-field">
          <span>文件名</span>
          <t-input
            v-model="fileDownloadFilters.fileName"
            size="small"
            placeholder="输入文件名"
          />
        </label>
        <label class="filter-field">
          <span>下载原因</span>
          <t-input
            v-model="fileDownloadFilters.downloadReason"
            size="small"
            placeholder="输入原因"
          />
        </label>
        <label class="filter-field keyword">
          <span>关键词</span>
          <t-input
            v-model="fileDownloadFilters.keyword"
            size="small"
            placeholder="业务对象/IP/审计说明"
          />
        </label>
        <div class="filter-actions">
          <t-button
            theme="primary"
            @click="applyFileDownloadFilters"
          >
            查询
          </t-button>
          <t-button
            variant="outline"
            @click="resetFileDownloadFilters"
          >
            重置
          </t-button>
          <t-button
            variant="outline"
            :loading="fileDownloadLoading"
            @click="loadFileDownloadAudits"
          >
            刷新下载审计
          </t-button>
        </div>
      </div>
      <dl class="download-stats">
        <div
          v-for="item in fileDownloadMetrics"
          :key="item.label"
        >
          <dt>{{ item.label }}</dt><dd>{{ item.value }} 条</dd>
        </div>
      </dl>
      <h3 class="records-title">
        文件下载审计记录
      </h3>
      <div class="audit-cards">
        <p
          v-if="fileDownloadLoading"
          role="status"
        >
          正在读取文件下载审计…
        </p>
        <t-empty
          v-else-if="!filteredFileDownloadRows.length"
          title="暂无文件下载审计"
        />
        <BusinessRecordCard
          v-for="row in filteredFileDownloadRows"
          :key="row.id"
          :title="row.fileName"
          :context="[row.actor, row.downloadReason, row.occurredAt].filter(Boolean).join(' · ')"
        >
          <template #status>
            <t-tag
              size="small"
              :theme="row.actionKind === 'download' ? 'warning' : 'primary'"
              variant="light"
            >
              {{ row.action }}
            </t-tag>
          </template>
          <template #details>
            <dl>
              <dt>业务对象</dt><dd>{{ row.businessTarget }}</dd>
              <dt>IP 地址</dt><dd>{{ row.ipAddress }}</dd>
              <dt>审计说明</dt><dd>{{ row.auditNote }}</dd>
            </dl>
          </template>
        </BusinessRecordCard>
      </div>
      <div class="audit-table jg-table-region jg-table-region--wide">
        <t-table
          row-key="id"
          size="small"
          :columns="fileDownloadAuditColumns"
          :data="filteredFileDownloadRows"
          empty="暂无文件下载审计"
          :loading="fileDownloadLoading"
          :horizontal-scroll-affixed-bottom="true"
        >
          <template #action="{ row }">
            <t-tag
              size="small"
              :theme="row.actionKind === 'download' ? 'warning' : 'primary'"
              variant="light"
            >
              {{ row.action }}
            </t-tag>
          </template>
        </t-table>
      </div>
    </section>

    <section
      class="audit-section"
      aria-labelledby="recent-audit-title"
      :aria-busy="loading"
    >
      <div class="recent-heading">
        <h2 id="recent-audit-title">
          近期审计日志
        </h2>
        <t-button
          variant="outline"
          :loading="loading"
          @click="loadAuditLogs"
        >
          刷新日志
        </t-button>
      </div>
      <dl class="summary-strip">
        <div
          v-for="item in summaryValues"
          :key="item.label"
        >
          <dt>{{ item.label }}</dt><dd>{{ item.value }} 条</dd>
        </div>
      </dl>
      <div class="audit-cards">
        <p
          v-if="loading"
          role="status"
        >
          正在读取审计日志…
        </p>
        <t-empty
          v-else-if="!auditRows.length"
          title="暂无审计日志"
        />
        <BusinessRecordCard
          v-for="row in auditRows"
          :key="row.id"
          :title="row.action"
          :context="[row.actor, row.businessType, row.businessTarget, row.occurredAt].filter(Boolean).join(' · ')"
        >
          <template #status>
            <t-tag
              size="small"
              :theme="statusTagTheme(row.riskTone)"
              variant="light"
            >
              {{ row.resultRisk }}
            </t-tag>
          </template>
          <template #details>
            <dl>
              <dt>IP 地址</dt><dd>{{ row.ipAddress }}</dd>
              <dt>追溯信息</dt><dd>{{ row.trace }}</dd>
            </dl>
          </template>
        </BusinessRecordCard>
      </div>
      <t-card
        class="ledger-panel audit-table jg-table-region jg-table-region--wide"
        :bordered="true"
      >
        <t-table
          row-key="id"
          size="small"
          :columns="auditLedgerColumns"
          :data="auditRows"
          empty="暂无审计日志"
          :loading="loading"
          :horizontal-scroll-affixed-bottom="true"
        >
          <template #action="{ row }">
            <t-tag
              size="small"
              :theme="statusTagTheme(row.actionTone)"
              variant="light"
            >
              {{ row.action }}
            </t-tag>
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
              @click="showNotice(row.trace)"
            >
              详情
            </t-link>
          </template>
        </t-table>
      </t-card>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { fetchAuditLogs, fetchFileDownloadAudits } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import type {
  AuditLogRow,
  AuditTone,
  FileDownloadAuditFilters,
  FileDownloadAuditRow
} from "./audit-log.config";
import {
  auditLedgerColumns,
  auditRequiredActions,
  auditSummaryItems,
  emptyFileDownloadAuditFilters,
  fileDownloadAuditColumns,
  filterFileDownloadAuditRows
} from "./audit-log.config";

const message = ref("");
const showRules = ref(false);
const loading = ref(false);
const fileDownloadLoading = ref(false);
const auditRows = ref<AuditLogRow[]>([]);
const fileDownloadRows = ref<FileDownloadAuditRow[]>([]);
const fileDownloadFilters = reactive<FileDownloadAuditFilters>(emptyFileDownloadAuditFilters());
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
  { label: "生成票据", value: fileDownloadSummary.value.ticket },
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

const filteredFileDownloadRows = computed(() =>
  filterFileDownloadAuditRows(fileDownloadRows.value, fileDownloadFilters)
);

onMounted(() => {
  void Promise.all([loadAuditLogs(), loadFileDownloadAudits()]);
});

async function loadAuditLogs() {
  loading.value = true;
  try {
    const result = await fetchAuditLogs();
    auditRows.value = result.rows;
    summary.value = result.summary;
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取审计日志失败");
  } finally {
    loading.value = false;
  }
}

async function loadFileDownloadAudits() {
  fileDownloadLoading.value = true;
  try {
    const result = await fetchFileDownloadAudits();
    fileDownloadRows.value = result.rows;
    fileDownloadSummary.value = result.summary;
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取文件下载审计失败");
  } finally {
    fileDownloadLoading.value = false;
  }
}

function applyFileDownloadFilters() {
  message.value = `已筛选出 ${filteredFileDownloadRows.value.length} 条文件下载审计。`;
}

function resetFileDownloadFilters() {
  Object.assign(fileDownloadFilters, emptyFileDownloadAuditFilters());
  message.value = "";
}

function showNotice(text: string) {
  message.value = text;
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
.audit-page,
.audit-section {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

h2,
.records-title { margin: 0; font-size: var(--jg-font-size-section-title); }

.rule-list,
.list-message {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-secondary);
  background: var(--jg-color-bg-muted);
}
.rule-list { padding-inline-start: var(--jg-space-xxl); }

.download-filter-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.filter-field { min-width: 0; display: grid; gap: var(--jg-space-xs); }
.filter-field span,
.summary-strip dt,
.download-stats dt { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.filter-actions,
.recent-heading { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); align-items: center; }
.filter-actions { grid-column: 1 / -1; }
.recent-heading { justify-content: space-between; }

.summary-strip,
.download-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(var(--jg-layout-summary-metric-min-width), 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.summary-strip div,
.download-stats div {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.summary-strip dd,
.download-stats dd { margin: 0; font-weight: var(--jg-font-weight-semibold); }

.ledger-panel :deep(.t-card__body) { padding: 0; }
.audit-cards { display: none; }

@container jg-page (max-width: 840px) {
  .download-filter-bar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .audit-table { display: none; }
  .audit-cards { display: grid; gap: var(--jg-space-sm); }
}

@container jg-page (max-width: 620px) {
  .download-filter-bar { grid-template-columns: minmax(0, 1fr); }
}
</style>
