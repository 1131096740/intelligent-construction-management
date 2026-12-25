<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { resolveCanonicalProjectIdQuery } from "../../lib/use-url-table-query";
import CompaniesMatrixTab from "./components/CompaniesMatrixTab.vue";
import CompanyOverheadTab from "./components/CompanyOverheadTab.vue";
import CounterpartyGlobalLedgerTab from "./components/CounterpartyGlobalLedgerTab.vue";
import ProjectsOverviewComparisonTab from "./components/ProjectsOverviewComparisonTab.vue";
import {
  FINANCE_REPORT_TAB_OPTIONS,
  canAccessReportRoute,
  normalizeFinanceReportTab,
  type FinanceReportTabKey
} from "./finance-reports.helpers";

const route = useRoute();
const router = useRouter();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();

const activeTab = ref<FinanceReportTabKey>(normalizeFinanceReportTab(route.query.tab));

watch(
  () => route.query.tab,
  (nextQueryTab) => {
    const normalized = normalizeFinanceReportTab(nextQueryTab);
    if (normalized !== activeTab.value) {
      activeTab.value = normalized;
    }
  }
);

const activeTabMeta = computed(
  () =>
    FINANCE_REPORT_TAB_OPTIONS.find((item) => item.value === activeTab.value) ??
    FINANCE_REPORT_TAB_OPTIONS[0]
);

const internalBankLocation = computed(() => {
  const projectId = resolveCanonicalProjectIdQuery(route.query);
  return projectId
    ? { path: "/资金账户/内部银行总表", query: { projectId } }
    : "/资金账户/内部银行总表";
});
const canOpenInternalBank = computed(() =>
  canAccessReportRoute(router, auth?.user, internalBankLocation.value)
);

function handleTabChange(nextValue: string | number) {
  const normalized = normalizeFinanceReportTab(String(nextValue));
  activeTab.value = normalized;
  if (route.query.tab !== normalized) {
    const nextQuery = { ...route.query } as Record<string, unknown>;
    const projectId = resolveCanonicalProjectIdQuery(route.query);
    delete nextQuery.project;
    if (projectId) nextQuery.projectId = projectId;
    nextQuery.tab = normalized;
    void router.replace({
      path: "/财务报表中心",
      query: nextQuery as Record<string, string>
    });
  }
}
</script>

<template>
  <JgWorkbenchShell
    title="财务报表中心"
    subtitle="四大核心财务决策总表：点击任意汇总指标卡片即可穿透核查对应台账与明细。"
    skeleton="ledger"
  >
    <template #actions>
      <JgBusinessRecordLink
        v-if="canOpenInternalBank"
        :to="internalBankLocation"
        appearance="button-primary"
        label="进入内部银行总表 →"
      />
    </template>

    <section class="fr-hub-body">
      <div class="fr-hub-tabs-card">
        <t-tabs
          :value="activeTab"
          :size="isCompact ? 'medium' : 'large'"
          @change="handleTabChange"
        >
          <t-tab-panel
            v-for="tab in FINANCE_REPORT_TAB_OPTIONS"
            :key="tab.value"
            :value="tab.value"
            :label="isCompact ? tab.shortLabel : tab.label"
          />
        </t-tabs>
        <p class="fr-hub-tabs-card__desc">
          {{ activeTabMeta.description }}
        </p>
      </div>

      <CounterpartyGlobalLedgerTab v-if="activeTab === 'counterparties'" />
      <ProjectsOverviewComparisonTab v-else-if="activeTab === 'projects'" />
      <CompaniesMatrixTab v-else-if="activeTab === 'companies'" />
      <CompanyOverheadTab v-else />
    </section>
  </JgWorkbenchShell>
</template>

<style scoped>
.fr-hub-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.fr-hub-tabs-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-lg) var(--jg-space-md);
  background: var(--jg-color-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.fr-hub-tabs-card__desc {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}

@media (max-width: 767px) {
  .fr-hub-tabs-card {
    padding: var(--jg-space-xs) var(--jg-space-sm) var(--jg-space-sm);
  }

  .fr-hub-tabs-card :deep(.t-tabs__operations) {
    display: none;
  }

  .fr-hub-tabs-card :deep(.t-tabs__nav-wrap) {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    width: 100%;
  }

  .fr-hub-tabs-card :deep(.t-tabs__nav-item) {
    display: flex;
    justify-content: center;
    min-width: 0;
    padding-inline: var(--jg-space-xs);
    font-size: var(--jg-font-size-meta);
  }

  .fr-hub-tabs-card :deep(.t-tabs__nav-item-text-wrapper) {
    overflow: visible;
    text-overflow: clip;
    white-space: nowrap;
  }
}
</style>
