<template>
  <section class="template-list-page jg-responsive-ledger">
    <BusinessPageHeader :title="isWorkbench ? '结算模板工作台' : '结算模板库'">
      <template #actions>
        <JgBusinessRecordLink
          v-if="isWorkbench"
          to="/结算模板工作台/新建"
          appearance="button-primary"
          size="small"
          label="新建结算模板"
        />
        <t-button
          v-else
          size="small"
          theme="default"
          variant="outline"
          @click="router.push('/结算模板工作台')"
        >
          进入模板工作台
        </t-button>
      </template>
    </BusinessPageHeader>

    <t-alert
      v-if="message"
      theme="error"
      :message="message"
    />

    <section class="jg-ledger-card template-ledger-card">
      <div class="jg-ledger-card__tabs template-ledger-head">
        <span class="template-ledger-head__title">模板与版本</span>
        <span class="template-ledger-head__count">共 {{ rows.length }} 份</span>
      </div>
      <div
        v-if="!isMobile"
        class="templates-table jg-table-region jg-table-region--standard"
      >
        <t-table
          row-key="id"
          size="small"
          hover
          :columns="columns"
          :data="rows"
          :loading="loading"
          table-layout="fixed"
          :horizontal-scroll-affixed-bottom="true"
          empty="尚未创建结算模板"
        >
        <template #templateName="{ row }">
          <div class="name-cell">
            <strong>{{ row.name }}</strong>
            <span>{{ row.code }}</span>
          </div>
        </template>
        <template #latestVersion="{ row }">
          <span v-if="latestVersion(row)">V{{ latestVersion(row)?.versionNo }}</span>
          <span v-else>尚无版本</span>
        </template>
        <template #status="{ row }">
          <t-tag
            v-if="latestVersion(row)"
            :theme="latestVersion(row)?.status === 'published' ? 'success' : 'default'"
            variant="light"
          >
            {{ settlementTemplateStatusLabel(latestVersion(row)!.status) }}
          </t-tag>
          <span v-else>—</span>
        </template>
        <template #compatibility="{ row }">
          {{ compatibilitySummary(row) }}
        </template>
        <template #updatedAt="{ row }">
          {{ formatDateTime(row.updatedAt) }}
        </template>
        <template #operation="{ row }">
          <JgBusinessRecordLink
            class="template-link"
            :to="templatePath(row)"
            :label="isWorkbench ? '治理版本' : '查看版本'"
            :new-tab="true"
          />
        </template>
      </t-table>
    </div>
    <div
      v-else
      class="templates-cards"
      :aria-busy="loading"
    >
      <h2>模板与版本</h2>
      <t-loading
        v-if="loading"
        text="正在读取模板…"
      />
      <t-empty
        v-else-if="!rows.length && !message"
        description="尚未创建结算模板"
      />
      <t-card
        v-for="row in rows"
        :key="row.id"
        :title="row.name"
        bordered
      >
        <div class="name-cell">
          <span>
            {{ row.code }} · {{ latestVersion(row) ? `V${latestVersion(row)?.versionNo} · ${settlementTemplateStatusLabel(latestVersion(row)!.status)}` : "尚无版本" }}
          </span>
          <span>{{ compatibilitySummary(row) }}</span>
          <span>更新时间 {{ formatDateTime(row.updatedAt) }}</span>
          <JgBusinessRecordLink
            class="template-link"
            :to="templatePath(row)"
            :label="isWorkbench ? '治理版本' : '查看版本'"
            :new-tab="true"
          />
        </div>
      </t-card>
    </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import type { PrimaryTableCol } from "tdesign-vue-next";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { listSettlementTemplates as listWorkbenchTemplates } from "../../api/settlement-template-workbench.api";
import {
  listSettlementTemplates,
  type SettlementTemplateReadModel,
  type SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";
import { settlementTemplateStatusLabel } from "./settlement-template.state";
import { formatUnknownApiError } from "../../api/error-message";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";

const router = useRouter();
const route = useRoute();
const isWorkbench = computed(() => route.path.startsWith("/结算模板工作台"));
const rows = ref<SettlementTemplateReadModel[]>([]);
const loading = ref(false);
const message = ref("");
const isMobile = ref(
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 640px)").matches
    : false
);
let mobileMediaQuery: MediaQueryList | null = null;
function handleMobileMediaChange(event: MediaQueryListEvent) {
  isMobile.value = event.matches;
}
onMounted(() => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  mobileMediaQuery = window.matchMedia("(max-width: 640px)");
  isMobile.value = mobileMediaQuery.matches;
  mobileMediaQuery.addEventListener("change", handleMobileMediaChange);
});
onBeforeUnmount(() => {
  mobileMediaQuery?.removeEventListener("change", handleMobileMediaChange);
});
const columns: PrimaryTableCol<SettlementTemplateReadModel>[] = [
  { colKey: "templateName", title: "模板", minWidth: 220 },
  { colKey: "latestVersion", title: "最新版本", width: 110 },
  { colKey: "status", title: "状态", width: 110 },
  { colKey: "compatibility", title: "兼容范围", minWidth: 280 },
  { colKey: "updatedAt", title: "更新时间", width: 180 },
  { colKey: "operation", title: "操作", width: 100, fixed: "right" }
];

function latestVersion(template: SettlementTemplateReadModel): SettlementTemplateVersionReadModel | null {
  return template.versions[0] ?? null;
}

function compatibilitySummary(template: SettlementTemplateReadModel) {
  const version = latestVersion(template);
  if (!version) return "尚未配置";
  const types = version.compatibleContractTypeKeys.length
    ? `${version.compatibleContractTypeKeys.length} 项`
    : "全部";
  const roles = version.compatibleAmountRoles.length
    ? `${version.compatibleAmountRoles.length} 项`
    : "全部";
  const pricing = version.compatiblePricingModes.length
    ? `${version.compatiblePricingModes.length} 项`
    : "全部";
  return `合同类型 ${types} · 金额角色 ${roles} · 计价模式 ${pricing}`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

function templatePath(template: SettlementTemplateReadModel) {
  return `${isWorkbench.value ? "/结算模板工作台" : "/结算模板库"}/${encodeURIComponent(template.id)}`;
}

watch(isWorkbench, async (workbench, _previous, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  loading.value = true;
  message.value = "";
  rows.value = [];
  try {
    const templates = await (workbench ? listWorkbenchTemplates(true) : listSettlementTemplates());
    if (active) rows.value = templates;
  } catch (error) {
    if (active) message.value = formatUnknownApiError(error, "加载结算模板失败，请刷新后重试。");
  } finally {
    if (active) loading.value = false;
  }
}, { immediate: true });
</script>

<style scoped>
.template-list-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.template-ledger-card { overflow: hidden; }
.template-ledger-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}
.template-ledger-head__title { font-size: 14px; font-weight: 600; color: var(--jg-text-strong); }
.template-ledger-head__count { font-size: 12px; color: var(--jg-color-text-secondary); font-variant-numeric: tabular-nums; }

.name-cell span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.name-cell {
  display: grid;
  gap: var(--jg-space-xs);
}

.name-cell strong {
  overflow-wrap: anywhere;
}

.template-link {
  color: var(--jg-color-brand);
}

.templates-cards {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  padding: 12px 16px;
  overflow-wrap: anywhere;
}

.templates-cards h2 {
  margin: 0;
  font-size: var(--jg-font-size-body);
}

.templates-cards .template-link {
  justify-self: start;
  padding-block: var(--jg-space-xs);
}
</style>
