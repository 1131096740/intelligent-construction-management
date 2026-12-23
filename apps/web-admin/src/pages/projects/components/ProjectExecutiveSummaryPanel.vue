<script setup lang="ts">
import type { PrimaryTableCol } from "tdesign-vue-next";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import type { ExecutiveProjectOverview, ExecutiveProjectOverviewRow } from "../project-operating.config";
import { glossaryTermForOperatingLabel, type OperatingMetricItem } from "../project-operating-metrics";

withDefaults(
  defineProps<{
    executiveOverview: ExecutiveProjectOverview | null;
    summaryItems: OperatingMetricItem[];
    loading: boolean;
    error: string;
    projectSwitching: boolean;
    canOpenFinanceReports?: boolean;
  }>(),
  {
    canOpenFinanceReports: true
  }
);

const emit = defineEmits<{
  "select-project": [projectId: string];
}>();

const executiveTableColumns: PrimaryTableCol<ExecutiveProjectOverviewRow>[] = [
  { colKey: "project", title: "项目", minWidth: 280 },
  { colKey: "actions", title: "操作", width: 140, align: "right" }
];
</script>

<template>
  <section class="executive-panel">
    <div class="executive-panel__head">
      <div class="executive-panel__copy">
        <div class="executive-panel__title-row">
          <h2>跨项目经营总览</h2>
          <t-tag
            v-if="executiveOverview?.summary.integrityStatusLabel"
            size="small"
            variant="light"
            :theme="(executiveOverview?.summary.dataGapCount ?? 0) > 0 ? 'warning' : 'success'"
          >
            {{ executiveOverview.summary.integrityStatusLabel }}
          </t-tag>
          <span
            v-if="executiveOverview?.summary.asOfDate"
            class="executive-panel__date"
          >
            基准日 {{ executiveOverview.summary.asOfDate }}
          </span>
        </div>
        <p>按当前可见项目汇总合同、已确认收支、经营盈亏、现金头寸和数据缺口</p>
      </div>
      <div class="executive-panel__actions">
        <span
          v-if="loading"
          class="executive-panel__loading"
        >
          正在汇总
        </span>
        <JgBusinessRecordLink
          v-if="canOpenFinanceReports"
          :to="{ path: '/财务报表中心', query: { tab: 'projects' } }"
          appearance="button-outline"
          size="small"
          label="多项目经营对比总表"
        />
        <JgBusinessRecordLink
          v-if="canOpenFinanceReports"
          to="/资金账户/内部银行总表"
          appearance="button-outline"
          size="small"
          label="项目内部银行总表"
        />
      </div>
    </div>

    <t-alert
      v-if="error"
      theme="error"
      title="加载跨项目经营总览失败"
      :message="error"
    />

    <template v-else-if="executiveOverview">
      <div class="executive-summary-grid">
        <div
          v-for="item in summaryItems"
          :key="item.label"
          class="executive-summary-item"
        >
          <span>
            {{ item.label }}
            <JgBusinessHelp
              v-if="glossaryTermForOperatingLabel(item.label)"
              :term="glossaryTermForOperatingLabel(item.label)"
            />
          </span>
          <strong class="jg-money">{{ item.value }}</strong>
        </div>
      </div>

      <div class="jg-table-region">
        <t-table
          row-key="id"
          size="small"
          table-layout="auto"
          :columns="executiveTableColumns"
          :data="executiveOverview.rows"
          empty="暂无可见项目"
        >
          <template #project="{ row }">
            <span class="executive-project-name">{{ row.code }} · {{ row.name }}</span>
          </template>
          <template #actions="{ row }">
            <t-link
              theme="primary"
              hover="color"
              :disabled="projectSwitching"
              @click="emit('select-project', row.id)"
            >
              进入项目 →
            </t-link>
          </template>
        </t-table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.executive-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md);
}

.executive-panel__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.executive-panel__copy {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.executive-panel__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.executive-panel__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.executive-panel__date {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

.executive-panel__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.executive-panel__head p {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.executive-panel__loading {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.executive-summary-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--jg-space-xs);
}

.executive-summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.executive-summary-item span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.executive-summary-item strong {
  font-size: var(--jg-font-size-stat);
  color: var(--jg-color-text-primary);
}

.executive-project-name {
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

@container jg-page (max-width: 1100px) {
  .executive-summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container jg-page (max-width: 620px) {
  .executive-summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .executive-summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
