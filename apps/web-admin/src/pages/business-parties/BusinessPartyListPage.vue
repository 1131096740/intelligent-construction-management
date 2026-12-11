<template>
  <section class="party-list-page jg-responsive-ledger">
    <BusinessPageHeader title="合作单位档案">
      <template #actions>
        <JgBusinessRecordLink
          v-if="canCreate"
          to="/business-parties/new"
          appearance="button-primary"
          size="small"
          label="新建合作单位"
        />
      </template>
    </BusinessPageHeader>

    <BusinessFeedback
      v-if="message"
      :state="tone === 'warning' ? 'info' : 'error'"
      :title="tone === 'warning' ? '无法创建合作单位' : '无法读取合作单位'"
      :description="message"
    />

    <section class="jg-ledger-card party-ledger-card">
      <div class="jg-ledger-card__tabs party-tabs-bar">
        <t-tabs v-model="statusFilter">
          <t-tab-panel value="all" :label="`全部单位 ${parties.length}`" />
          <t-tab-panel value="active" :label="`启用中 ${activeCount}`" />
          <t-tab-panel value="inactive" :label="`已停用 ${parties.length - activeCount}`" />
        </t-tabs>
        <span class="party-tabs-count">当前显示 {{ visibleParties.length }} 家</span>
      </div>

      <div class="jg-ledger-card__toolbar party-toolbar">
        <t-input
          v-model="query"
          class="party-search-input"
          size="small"
          aria-label="名称或统一社会信用代码"
          placeholder="搜索合作单位名称或统一社会信用代码"
          clearable
          @enter="loadParties"
          @clear="loadParties"
        />
        <t-select
          v-model="categoryFilter"
          class="party-category-select"
          size="small"
          clearable
          placeholder="按合作分类筛选"
          aria-label="合作单位分类筛选"
          :options="categoryOptions"
          @change="loadParties"
        />
        <t-button theme="primary" size="small" :loading="loading" @click="loadParties">
          查询
        </t-button>
      </div>

      <div v-if="!compactRecords" class="jg-table-region jg-table-region--standard">
        <t-table
          row-key="id"
          size="small"
          hover
          :columns="columns"
          :data="visibleParties"
          :loading="loading"
          :horizontal-scroll-affixed-bottom="true"
          :max-height="visibleParties.length >= 60 ? 640 : undefined"
          :scroll="{ type: 'virtual', rowHeight: 46, bufferSize: 20, threshold: 60, isFixedRowHeight: false }"
          empty="暂无合作单位"
        >
          <template #unifiedSocialCreditCode="{ row }">
            <JgCopyText
              :text="row.unifiedSocialCreditCode"
              label="统一社会信用代码"
              empty-text="待补充"
            />
          </template>
          <template #categories="{ row }">
            <div class="party-category-tags">
              <t-tag
                v-for="cat in (row.categories ?? [])"
                :key="cat"
                size="small"
                variant="light"
                theme="primary"
              >
                {{ categoryLabel(cat) }}
              </t-tag>
              <t-tag
                v-if="row.autoCreatedSource"
                size="small"
                variant="outline"
                theme="default"
              >
                自动建档
              </t-tag>
              <span v-if="!(row.categories?.length) && !row.autoCreatedSource" class="party-empty-tag">未分类</span>
            </div>
          </template>
          <template #status="{ row }">
            <t-tag :theme="row.status === 'active' ? 'success' : 'default'" size="small" variant="light">
              {{ row.status === "active" ? "启用" : "停用" }}
            </t-tag>
          </template>
          <template #updatedAt="{ row }">
            <span class="jg-mono-code">{{ utcDateTimeToDateOnly(row.updatedAt) || "未记录" }}</span>
          </template>
          <template #createdAt="{ row }">
            <span class="jg-mono-code">{{ utcDateTimeToDateOnly(row.createdAt) || "未记录" }}</span>
          </template>
          <template #operation="{ row }">
            <JgBusinessRecordLink
              class="party-link"
              :to="businessPartyDetailPath(row.id)"
              label="查看详情"
              :new-tab="true"
            />
          </template>
        </t-table>
      </div>

      <div v-else class="party-mobile-wrap">
        <t-loading v-if="loading && !visibleParties.length" text="正在读取合作单位" />
        <EmptyBusinessState
          v-else-if="!visibleParties.length"
          title="暂无合作单位"
          description="可以调整名称或统一社会信用代码后重新查询。"
        />
        <ul v-else class="party-records" role="list" aria-label="合作单位" :aria-busy="loading">
          <li v-for="party in visibleParties" :key="party.id" class="party-record">
            <div class="party-record__heading">
              <JgBusinessRecordLink
                class="party-link"
                :to="businessPartyDetailPath(party.id)"
                :label="party.name"
                :new-tab="true"
              />
              <t-tag :theme="party.status === 'active' ? 'success' : 'default'" size="small" variant="light">
                {{ party.status === "active" ? "启用" : "停用" }}
              </t-tag>
            </div>
            <dl>
              <div>
                <dt>合作分类</dt>
                <dd class="party-category-tags">
                  <t-tag
                    v-for="cat in (party.categories ?? [])"
                    :key="cat"
                    size="small"
                    variant="light"
                    theme="primary"
                  >
                    {{ categoryLabel(cat) }}
                  </t-tag>
                  <span v-if="!(party.categories?.length)">未分类</span>
                </dd>
              </div>
              <div>
                <dt>统一社会信用代码</dt><dd class="jg-mono-code">{{ party.unifiedSocialCreditCode || "待补充" }}</dd>
              </div>
              <div>
                <dt>更新时间</dt><dd>{{ utcDateTimeToDateOnly(party.updatedAt) || "未记录" }}</dd>
              </div>
              <div>
                <dt>创建日期</dt><dd>{{ utcDateTimeToDateOnly(party.createdAt) || "未记录" }}</dd>
              </div>
            </dl>
          </li>
        </ul>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useCompactViewport } from "../../composables/useCompactViewport";
import {
  BUSINESS_PARTY_CATEGORY_OPTIONS,
  businessPartyCategoryLabel
} from "@jiangkong/shared-domain";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { utcDateTimeToDateOnly } from "../../lib/date-only";
import { businessPartyDetailPath } from "./business-party-create.state";
import { formatUnknownApiError } from "../../api/error-message";
import JgCopyText from "../../components/JgCopyText.vue";
import {
  getBusinessPartyCreateCapability,
  listBusinessParties
} from "../../api/contract-workbench.api";

interface PartyRow {
  id: string;
  name?: string;
  unifiedSocialCreditCode?: string | null;
  categories?: string[];
  autoCreatedSource?: string | null;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
}

const route = useRoute();
const router = useRouter();
const categoryOptions = [...BUSINESS_PARTY_CATEGORY_OPTIONS];
const categoryLabel = businessPartyCategoryLabel;
const columns = [
  { colKey: "name", title: "名称", minWidth: 180 },
  { colKey: "categories", title: "合作分类", minWidth: 200 },
  { colKey: "unifiedSocialCreditCode", title: "统一社会信用代码", minWidth: 180 },
  { colKey: "status", title: "状态", width: 90 },
  { colKey: "updatedAt", title: "更新时间", width: 142 },
  { colKey: "createdAt", title: "创建时间", width: 180 },
  { colKey: "operation", title: "操作", width: 120, fixed: "right" }
];
const query = ref("");
const categoryFilter = ref("");
const statusFilter = ref<"all" | "active" | "inactive">("all");
const parties = ref<PartyRow[]>([]);
const activeCount = computed(() => parties.value.filter((item) => item.status === "active").length);
const visibleParties = computed(() => {
  if (statusFilter.value === "active") return parties.value.filter((item) => item.status === "active");
  if (statusFilter.value === "inactive") return parties.value.filter((item) => item.status !== "active");
  return parties.value;
});
const loading = ref(false);
const message = ref("");
const tone = ref<"danger" | "warning">("danger");
const createActions = ref<string[]>([]);
const canCreate = computed(() => createActions.value.includes("business_party.create"));

const compactRecords = useCompactViewport(720);

async function loadParties() {
  loading.value = true;
  try {
    parties.value = (await listBusinessParties(
      query.value.trim() || undefined,
      categoryFilter.value || undefined
    )) as PartyRow[];
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载合作单位失败");
    tone.value = "danger";
  } finally {
    loading.value = false;
  }
}

async function loadCreateCapability() {
  try {
    const capability = await getBusinessPartyCreateCapability();
    createActions.value = capability.availableActions;
  } catch {
    createActions.value = [];
  }
}

onMounted(() => {
  if (route.query.notice === "create-forbidden") {
    message.value = "当前账号没有创建合作单位的服务端授权。";
    tone.value = "warning";
    void router.replace({ path: "/business-parties" });
  }
  void loadParties();
  void loadCreateCapability();
});
</script>

<style scoped>
.party-list-page {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.party-ledger-card { overflow: hidden; }

.party-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-inline-end: 16px;
}

.party-tabs-count {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.party-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.party-search-input {
  flex: 1 1 300px;
  max-width: 440px;
}

.party-category-select {
  width: 200px;
}

.party-category-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.party-empty-tag {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}

.party-link {
  color: var(--jg-color-brand);
  font-weight: 500;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.party-link:hover { text-decoration: underline; }

.party-mobile-wrap { padding: 12px; }

.party-records {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 10px;
}

.party-record {
  padding: 12px 14px;
  border: 1px solid var(--jg-border);
  border-radius: 4px;
  background: var(--jg-bg-panel);
}

.party-record__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.party-record dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.party-record dl > :first-child { grid-column: 1 / -1; }
.party-record dt { color: var(--jg-color-text-secondary); }
.party-record dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; }

@container jg-page (max-width: 720px) {
  .party-tabs-count { display: none; }
}
</style>
