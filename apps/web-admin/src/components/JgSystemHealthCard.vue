<template>
  <t-card
    title="系统运行健康体检"
    :bordered="true"
    class="jg-health-card"
  >
    <template #actions>
      <t-tag
        v-if="overview"
        :theme="overallTheme"
        variant="light"
        size="small"
      >
        {{ overallLabel }}
      </t-tag>
    </template>

    <t-alert
      v-if="errorMessage"
      theme="error"
      :message="errorMessage"
      class="jg-health-alert"
    >
      <template #operation>
        <t-button variant="text" size="small" @click="loadOverview">重试</t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="overview?.writeFreeze.active"
      theme="warning"
      title="当前处于维护只读窗口"
      message="系统已开启业务写入保护，当前仅允许查询与核对，待维护窗口解除后恢复提交。"
      class="jg-health-alert"
    />

    <t-skeleton
      v-if="loading && !overview"
      :loading="true"
      theme="paragraph"
    />

    <div v-else-if="overview" class="jg-health-grid">
      <article
        v-for="item in overview.indicators"
        :key="item.key"
        class="jg-health-item"
      >
        <header class="jg-health-item__head">
          <span class="jg-health-item__label">{{ item.label }}</span>
          <t-tag
            :theme="indicatorTheme(item.status)"
            variant="light"
            size="small"
          >
            {{ item.statusLabel }}
          </t-tag>
        </header>
        <strong class="jg-health-item__value">{{ item.value }}</strong>
        <p class="jg-health-item__detail">{{ item.detail }}</p>
      </article>
    </div>

    <footer v-if="overview" class="jg-health-footer">
      <span class="jg-health-meta">
        巡检时间：{{ formatCheckedAt(overview.checkedAt) }}
      </span>
      <span class="jg-health-meta">
        运行环境：Node {{ overview.api.nodeVersion }} · 内存 {{ overview.api.memory.rssMb }} MB
      </span>
    </footer>
  </t-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  fetchSystemHealthOverview,
  type SystemHealthIndicatorStatus,
  type SystemHealthOverviewReadModel
} from "../api/system-health.api";
import { formatUnknownApiError } from "../api/error-message";

const props = defineProps<{
  preloaded?: SystemHealthOverviewReadModel | null;
}>();

const overview = ref<SystemHealthOverviewReadModel | null>(props.preloaded ?? null);
const loading = ref(false);
const errorMessage = ref("");

const overallTheme = computed(() => {
  if (!overview.value) return "default";
  if (overview.value.overallStatus === "critical") return "danger";
  if (overview.value.overallStatus === "warning") return "warning";
  return "success";
});

const overallLabel = computed(() => {
  if (!overview.value) return "检查中";
  if (overview.value.overallStatus === "critical") return "存在异常";
  if (overview.value.overallStatus === "warning") return "需关注";
  return "全项正常";
});

function indicatorTheme(status: SystemHealthIndicatorStatus): "success" | "warning" | "danger" | "default" {
  if (status === "ok") return "success";
  if (status === "warning") return "warning";
  if (status === "error") return "danger";
  return "default";
}

function formatCheckedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

async function loadOverview() {
  loading.value = true;
  errorMessage.value = "";
  try {
    overview.value = await fetchSystemHealthOverview();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "读取系统运行健康状态失败，请稍后重试");
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (!props.preloaded) {
    void loadOverview();
  }
});
</script>

<style scoped>
.jg-health-card {
  border-radius: var(--jg-radius-panel);
  border-color: var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.jg-health-alert {
  margin-bottom: var(--jg-space-md);
}

.jg-health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  gap: var(--jg-space-md);
}

.jg-health-item {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.jg-health-item__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-health-item__label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-medium);
}

.jg-health-item__value {
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.jg-health-item__detail {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
  font-variant-numeric: tabular-nums;
}

.jg-health-footer {
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-health-meta {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums;
}
</style>
