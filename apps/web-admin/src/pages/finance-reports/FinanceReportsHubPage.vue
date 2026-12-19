<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import { resolveCanonicalProjectIdQuery } from "../../lib/use-url-table-query";
import CompaniesMatrixTab from "./components/CompaniesMatrixTab.vue";
import CompanyOverheadTab from "./components/CompanyOverheadTab.vue";
import CounterpartyGlobalLedgerTab from "./components/CounterpartyGlobalLedgerTab.vue";
import ProjectsOverviewComparisonTab from "./components/ProjectsOverviewComparisonTab.vue";
import {
  FINANCE_REPORT_TAB_OPTIONS,
  normalizeFinanceReportTab,
  type FinanceReportTabKey
} from "./finance-reports.helpers";

const route = useRoute();
const router = useRouter();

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
    title="老板财务报表中心"
    subtitle="五大核心财务决策总表闭环：点击任意汇总指标卡片即可穿透核查对应台账与明细。"
    skeleton="ledger"
  >
    <template #actions>
      <JgBusinessRecordLink
        :to="internalBankLocation"
        appearance="button-primary"
        label="进入内部银行总表 →"
      />
    </template>

    <template #summary>
      <t-card
        class="fr-internal-bank-banner"
        :bordered="true"
      >
        <div class="fr-internal-bank-banner__content">
          <div class="fr-internal-bank-banner__copy">
            <span class="fr-internal-bank-banner__eyebrow">资金实盘底座</span>
            <span class="fr-internal-bank-banner__title">
              集团资金池与项目内部银行总表
            </span>
            <span class="fr-internal-bank-banner__desc">
              实时核对三家公司对公户余额、项目存池结余与占用净头寸。
            </span>
          </div>
          <JgBusinessRecordLink
            :to="internalBankLocation"
            appearance="button-outline"
            size="small"
            label="查看对账总表 →"
          />
        </div>
      </t-card>
    </template>

    <section class="fr-hub-body">
      <div class="fr-hub-tabs-card">
        <t-tabs
          :value="activeTab"
          size="large"
          @change="handleTabChange"
        >
          <t-tab-panel
            v-for="tab in FINANCE_REPORT_TAB_OPTIONS"
            :key="tab.value"
            :value="tab.value"
            :label="tab.label"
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
.fr-internal-bank-banner {
  background: var(--jg-color-bg-panel);
}

.fr-internal-bank-banner__content {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.fr-internal-bank-banner__copy {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.fr-internal-bank-banner__eyebrow {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-brand);
}

.fr-internal-bank-banner__title {
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.fr-internal-bank-banner__desc {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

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
</style>
