<template>
  <section class="party-list-page jg-responsive-ledger">
    <BusinessPageHeader title="合作单位档案">
      <template #actions>
        <t-button v-if="canCreate" theme="primary" @click="goCreate">
          新建合作单位
        </t-button>
      </template>
    </BusinessPageHeader>

    <BusinessTableToolbar title="单位目录" appearance="plain">
      <label class="party-query">
        <span>名称或统一社会信用代码</span>
        <t-input
          v-model="query"
          placeholder="名称 / 统一社会信用代码"
          clearable
          @enter="loadParties"
        />
      </label>
      <t-button class="party-query-submit" variant="outline" :loading="loading" @click="loadParties">
        查询
      </t-button>
    </BusinessTableToolbar>

    <BusinessFeedback
      v-if="message"
      :state="tone === 'warning' ? 'info' : 'error'"
      :title="tone === 'warning' ? '无法创建合作单位' : '无法读取合作单位'"
      :description="message"
    />

    <div v-if="!compactRecords" class="jg-table-region jg-table-region--standard">
      <t-table
        row-key="id"
        size="small"
        :columns="columns"
        :data="parties"
        :loading="loading"
        :horizontal-scroll-affixed-bottom="true"
        empty="暂无合作单位"
      >
        <template #status="{ row }">
          <t-tag :theme="row.status === 'active' ? 'success' : 'default'" size="small" variant="light">
            {{ row.status === "active" ? "启用" : "停用" }}
          </t-tag>
        </template>
        <template #updatedAt="{ row }">
          {{ utcDateTimeToDateOnly(row.updatedAt) || "未记录" }}
        </template>
        <template #operation="{ row }">
          <RouterLink class="party-link" :to="businessPartyDetailPath(row.id)">查看详情</RouterLink>
        </template>
      </t-table>
    </div>

    <t-loading v-else-if="loading && !parties.length" text="正在读取合作单位" />
    <EmptyBusinessState
      v-else-if="!parties.length"
      title="暂无合作单位"
      description="可以调整名称或统一社会信用代码后重新查询。"
    />
    <ul v-else class="party-records" role="list" aria-label="合作单位" :aria-busy="loading">
      <li v-for="party in parties" :key="party.id" class="party-record">
        <div class="party-record__heading">
          <RouterLink class="party-link" :to="businessPartyDetailPath(party.id)">
            {{ party.name }}
          </RouterLink>
          <t-tag :theme="party.status === 'active' ? 'success' : 'default'" size="small" variant="light">
            {{ party.status === "active" ? "启用" : "停用" }}
          </t-tag>
        </div>
        <dl>
          <div>
            <dt>统一社会信用代码</dt><dd>{{ party.unifiedSocialCreditCode || "未填写" }}</dd>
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
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import BusinessTableToolbar from "../../components/BusinessTableToolbar.vue";
import EmptyBusinessState from "../../components/EmptyBusinessState.vue";
import { utcDateTimeToDateOnly } from "../../lib/date-only";
import { businessPartyDetailPath } from "./business-party-create.state";
import { formatUnknownApiError } from "../../api/error-message";
import {
  getBusinessPartyCreateCapability,
  listBusinessParties
} from "../../api/contract-workbench.api";

interface PartyRow {
  id: string;
  name?: string;
  unifiedSocialCreditCode?: string | null;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
}

const router = useRouter();
const route = useRoute();
const columns = [
  { colKey: "name", title: "名称", minWidth: 180 },
  { colKey: "unifiedSocialCreditCode", title: "统一社会信用代码", minWidth: 180 },
  { colKey: "status", title: "状态", width: 90 },
  { colKey: "updatedAt", title: "更新时间", width: 142 },
  { colKey: "createdAt", title: "创建时间", width: 180 },
  { colKey: "operation", title: "操作", width: 120, fixed: "right" }
];
const query = ref("");
const parties = ref<PartyRow[]>([]);
const loading = ref(false);
const message = ref("");
const tone = ref<"danger" | "warning">("danger");
const createActions = ref<string[]>([]);
const canCreate = computed(() => createActions.value.includes("business_party.create"));

const compactRecordQuery = window.matchMedia("(max-width: 720px)");
const compactRecords = ref(compactRecordQuery.matches);

function updateCompactRecords(event: MediaQueryListEvent) {
  compactRecords.value = event.matches;
}

function goCreate() {
  void router.push("/business-parties/new");
}

async function loadParties() {
  loading.value = true;
  try {
    parties.value = (await listBusinessParties(query.value.trim() || undefined)) as PartyRow[];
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
  compactRecordQuery.addEventListener("change", updateCompactRecords);
  if (route.query.notice === "create-forbidden") {
    message.value = "当前账号没有创建合作单位的服务端授权。";
    tone.value = "warning";
    void router.replace({ path: "/business-parties" });
  }
  void loadParties();
  void loadCreateCapability();
});
onBeforeUnmount(() => compactRecordQuery.removeEventListener("change", updateCompactRecords));
</script>

<style scoped>
.party-list-page {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}

.party-query {
  display: grid;
  gap: var(--jg-space-xs);
  width: min(100%, var(--jg-layout-template-card-min-width));
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.party-query-submit {
  align-self: end;
}

.party-link {
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
  text-underline-offset: var(--jg-space-xs);
  overflow-wrap: anywhere;
}

.party-records {
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.party-record {
  padding-block: var(--jg-space-sm) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.party-record__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.party-record__heading .party-link {
  display: grid;
  align-items: center;
  min-height: 44px;
}

.party-record dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
  overflow-wrap: anywhere;
}

.party-record dl > :first-child {
  grid-column: 1 / -1;
}

.party-record dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.party-record dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
</style>
