<template>
  <section
    class="project-contracts-tab"
    aria-label="项目合同与业主主合同"
  >
    <section class="panel project-contracts-tab__bar">
      <div class="project-contracts-tab__intro">
        <h2>本项目合同办理入口</h2>
        <p>
          {{
            isSelfOperated
              ? "自营总包项目聚焦表内合同与业主主合同；所有入口已自动带入当前项目，无需重复选择项目。"
              : "所有入口已自动带入当前项目，无需重复选择项目；新签表外与对上合同支持先走审批再盖章归档。"
          }}
        </p>
      </div>
      <div class="project-contracts-tab__actions">
        <t-button
          v-if="canManageContracts && isSelfOperated"
          theme="primary"
          size="small"
          @click="openInsideContractCreate"
        >
          新建表内合同（送审）
        </t-button>
        <t-dropdown
          v-else-if="canManageContracts"
          :options="newContractDropdownOptions"
          trigger="click"
          @click="handleNewContractSelect"
        >
          <t-button
            theme="primary"
            size="small"
          >
            新建合同（送审）
          </t-button>
        </t-dropdown>
        <t-button
          v-if="canManageContracts && !isSelfOperated"
          variant="outline"
          size="small"
          @click="activeQuickPanel = activeQuickPanel === 'outside' ? null : 'outside'"
        >
          表外已签补录
        </t-button>
        <t-button
          v-if="canManageContracts && !isSelfOperated"
          variant="outline"
          size="small"
          @click="activeQuickPanel = activeQuickPanel === 'upward' ? null : 'upward'"
        >
          对上已签补录
        </t-button>
        <JgBusinessRecordLink
          v-if="canReadHistoricalContractTakeover"
          :to="{ path: '/历史合同接管', query: { projectId } }"
          appearance="button-outline"
          size="small"
          label="历史合同接管"
        />
        <JgBusinessRecordLink
          v-if="canOpenPaymentWorkbench"
          :to="{ path: '/付款工作台', query: { project: projectId } }"
          appearance="button-outline"
          size="small"
          label="发起付款申请"
        />
      </div>
    </section>

    <section
      v-if="!isSelfOperated && activeQuickPanel === 'outside'"
      class="panel"
    >
      <div class="panel-head">
        <h2>表外合同线下已签补录</h2>
        <t-button
          variant="text"
          size="small"
          @click="activeQuickPanel = null"
        >
          收起
        </t-button>
      </div>
      <AffiliateBusinessLedgerPanel
        :project-id="projectId"
        initial-quick-action="contract"
      />
    </section>

    <section
      v-if="!isSelfOperated && activeQuickPanel === 'upward'"
      class="panel"
    >
      <div class="panel-head">
        <h2>对上合同线下已签补录</h2>
        <t-button
          variant="text"
          size="small"
          @click="activeQuickPanel = null"
        >
          收起
        </t-button>
      </div>
      <AffiliateCompanyContractPanel
        :project-id="projectId"
        :auto-open-create="true"
      />
    </section>

    <OwnerContractPanel
      :project-id="projectId"
      :auto-open-create="quickAction === 'owner'"
      :focus-record-id="focusRecordId"
      @changed="emit('changed')"
    />

    <section
      v-if="!isSelfOperated"
      class="panel"
    >
      <div class="panel-head">
        <div>
          <h2>本项目新签表外与对上合同审批</h2>
          <p>盖章前直接上传草稿正文发起我方审批，审批通过并归档后自动进入对应台账。</p>
        </div>
      </div>

      <t-alert
        v-if="appsError"
        theme="error"
        :message="appsError"
      />

      <JgLedgerTable
        v-if="!isCompact"
        row-key="id"
        size="small"
        table-width-mode="wide"
        :preferences="appTablePrefs"
        :data="sortedApplications"
        :loading="loadingApps"
        empty="本项目暂无新签表外或对上合同审批申请"
        @sort-change="handleAppSortChange"
        @reset-preferences="handleResetAppPreferences"
      >
        <template #applicationType="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="row.applicationType === 'outside' ? 'primary' : 'warning'"
          >
            {{ row.applicationType === "outside" ? "表外（施工企业与下游）" : "对上（施工企业与我方）" }}
          </t-tag>
        </template>
        <template #applicationCode="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            business-type="external_contract_application"
            :record-id="row.id"
            :label="row.applicationCode"
            mono
          />
        </template>
        <template #partyB="{ row }">
          {{ row.applicationType === "upward" ? (row.companyEntityNameSnapshot || "我方参与公司") : row.counterpartyName }}
        </template>
        <template #amount="{ row }">
          <strong class="jg-money">
            {{ row.amountNature === "fixed" && row.amountCents ? `¥${centsTextToYuanText(row.amountCents)}` : "无固定总价" }}
          </strong>
        </template>
        <template #applicantName="{ row }">
          {{ row.applicantName?.trim() || "—" }}
        </template>
        <template #createdAt="{ row }">
          <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
        </template>
        <template #status="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="statusTheme(row.status)"
          >
            {{ statusLabel(row.status) }}
          </t-tag>
        </template>
        <template #operation="{ row }">
          <div class="project-contracts-tab__row-actions">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="external_contract_application"
              :record-id="row.id"
              label="查看办理"
            />
            <JgBusinessRecordLink
              v-if="canOpenPaymentWorkbench && row.applicationType === 'outside' && row.status === 'effective' && row.materializedAffiliateFactId"
              :to="{ path: '/付款工作台', query: { project: projectId, contract: row.materializedAffiliateFactId } }"
              label="发起付款需求"
            />
          </div>
        </template>
      </JgLedgerTable>
      <div
        v-else
        class="project-contracts-tab__mobile"
      >
        <p
          v-if="sortedApplications.length === 0 && !loadingApps"
          class="project-contracts-tab__empty"
        >
          本项目暂无新签表外或对上合同审批申请
        </p>
        <article
          v-for="row in sortedApplications"
          :key="row.id"
          class="project-contracts-tab__card"
        >
          <div class="project-contracts-tab__card-head">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="external_contract_application"
              :record-id="row.id"
              :label="row.applicationCode"
              mono
            />
            <t-tag
              size="small"
              variant="light"
              :theme="statusTheme(row.status)"
            >
              {{ statusLabel(row.status) }}
            </t-tag>
          </div>
          <div class="project-contracts-tab__card-title">
            <strong>{{ row.contractName }}</strong>
            <t-tag
              size="small"
              variant="light"
              :theme="row.applicationType === 'outside' ? 'primary' : 'warning'"
            >
              {{ row.applicationType === "outside" ? "表外" : "对上" }}
            </t-tag>
          </div>
          <div class="project-contracts-tab__card-meta">
            <span>金额</span>
            <strong class="jg-money">
              {{ row.amountNature === "fixed" && row.amountCents ? `¥${centsTextToYuanText(row.amountCents)}` : "无固定总价" }}
            </strong>
          </div>
          <p class="project-contracts-tab__card-sub">
            甲方：{{ row.affiliateNameSnapshot || "—" }} · 乙方：{{ row.applicationType === "upward" ? (row.companyEntityNameSnapshot || "我方参与公司") : row.counterpartyName }}
          </p>
          <p class="project-contracts-tab__card-sub">
            经办人：{{ row.applicantName?.trim() || "—" }} · {{ formatBeijingDateTime(row.createdAt) }}
          </p>
          <div class="project-contracts-tab__row-actions">
            <JgBusinessRecordLink
              :new-tab="true"
              business-type="external_contract_application"
              :record-id="row.id"
              appearance="button-outline"
              size="small"
              label="查看办理"
            />
            <JgBusinessRecordLink
              v-if="canOpenPaymentWorkbench && row.applicationType === 'outside' && row.status === 'effective' && row.materializedAffiliateFactId"
              :to="{ path: '/付款工作台', query: { project: projectId, contract: row.materializedAffiliateFactId } }"
              appearance="button-outline"
              size="small"
              label="发起付款需求"
            />
          </div>
        </article>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import type { DropdownOption, TableSort } from "tdesign-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import {
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  hasNavigationEntryAccess
} from "@jiangkong/shared-domain";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import { useAuthStore } from "../../../auth/auth.store";
import {
  listExternalContractApplications,
  type ExternalContractApplicationListItem,
  type ExternalContractApplicationStatus
} from "../../../api/external-contract-application.api";
import { formatUnknownApiError } from "../../../api/error-message";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { centsTextToYuanText } from "../../../lib/money";
import { openRouteInNewTab } from "../../../lib/new-tab-navigation";
import { canManageContractRecords } from "../../business-readonly-access";
import {
  compareSortableStrings,
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import AffiliateBusinessLedgerPanel from "./AffiliateBusinessLedgerPanel.vue";
import AffiliateCompanyContractPanel from "./AffiliateCompanyContractPanel.vue";
import OwnerContractPanel from "./OwnerContractPanel.vue";

const props = withDefaults(defineProps<{
  projectId: string;
  quickAction?: "owner" | "outside" | "upward" | "";
  isSelfOperated?: boolean;
  focusRecordId?: string;
}>(), {
  quickAction: "",
  isSelfOperated: false,
  focusRecordId: ""
});

const emit = defineEmits<{
  changed: [];
}>();

const router = useRouter();
const isCompact = useCompactViewport();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const canManageContracts = computed(() =>
  canManageContractRecords(auth?.user?.roleKeys ?? [])
);
const canReadHistoricalContractTakeover = computed(() => {
  const user = auth?.user;
  if (!user) return false;
  const roles = new Set([...(user.globalRoleKeys ?? []), ...(user.roleKeys ?? [])]);
  return HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS.some((role) => roles.has(role));
});
const canOpenPaymentWorkbench = computed(() => {
  const user = auth?.user;
  if (!user) return false;
  return hasNavigationEntryAccess("payment_workbench", user.roleKeys, user.globalRoleKeys);
});

const applications = ref<ExternalContractApplicationListItem[]>([]);
const loadingApps = ref(false);
const appsError = ref("");
const activeQuickPanel = ref<"outside" | "upward" | null>(
  props.quickAction === "outside" || props.quickAction === "upward" ? props.quickAction : null
);

const newContractDropdownOptions: DropdownOption[] = [
  { content: "表内合同（我方与下游）", value: "inside" },
  { content: "表外合同（施工企业与下游）", value: "outside" },
  { content: "对上合同（施工企业与我方公司）", value: "upward" }
];

const DEFAULT_APP_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const appColumns: readonly JgLedgerColumnDefinition<ExternalContractApplicationListItem>[] = [
  { key: "applicationCode", label: "申请编号", required: true, fixed: "left", defaultWidth: 156, minWidth: 140, cellRole: "code" },
  { key: "applicationType", label: "合同分类", defaultWidth: 184, minWidth: 156, cellRole: "short" },
  { key: "contractName", label: "合同名称", defaultWidth: 240, minWidth: 180, cellRole: "full-name", sortable: true },
  { key: "affiliateNameSnapshot", label: "甲方（施工企业）", defaultWidth: 200, minWidth: 150, cellRole: "full-name" },
  { key: "partyB", label: "乙方", defaultWidth: 200, minWidth: 150, cellRole: "full-name" },
  { key: "amount", label: "金额", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", sortable: true },
  { key: "applicantName", label: "经办人", defaultWidth: 108, minWidth: 88, cellRole: "short" },
  { key: "status", label: "审批与归档状态", defaultWidth: 140, minWidth: 116, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 180, minWidth: 116, cellRole: "actions", resizable: false }
];

const appTablePrefs = useTablePreferences<ExternalContractApplicationListItem>({
  pageId: "project-contracts-applications",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: appColumns,
  defaultSort: DEFAULT_APP_SORT
});
const lastAppSort = ref(appTablePrefs.sort.value ?? { ...DEFAULT_APP_SORT });

watch(
  () => appTablePrefs.storageKey.value,
  () => {
    lastAppSort.value = appTablePrefs.sort.value ?? { ...DEFAULT_APP_SORT };
  }
);

function handleAppSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastAppSort.value, DEFAULT_APP_SORT);
  lastAppSort.value = resolved;
  appTablePrefs.setSort(resolved);
}

function handleResetAppPreferences() {
  lastAppSort.value = { ...DEFAULT_APP_SORT };
}

const sortedApplications = computed(() => {
  const effective = appTablePrefs.sort.value ?? DEFAULT_APP_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...applications.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amount") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "contractName") {
      diff = compareSortableStrings(a.contractName, b.contractName);
    } else {
      diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.createdAt) - parseSortableTimestamp(a.createdAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

function openInsideContractCreate() {
  openRouteInNewTab(router, { path: "/合同工作台/新建", query: { projectId: props.projectId } });
}

function handleNewContractSelect(option: DropdownOption) {
  const value = String(option.value ?? "");
  if (value === "inside") {
    openInsideContractCreate();
  } else if (value === "outside" || value === "upward") {
    openRouteInNewTab(router, {
      path: "/合同工作台/表外对上新建",
      query: { type: value, projectId: props.projectId }
    });
  }
}

function statusLabel(status: ExternalContractApplicationStatus): string {
  const map: Record<ExternalContractApplicationStatus, string> = {
    draft: "草稿",
    in_approval: "审批中",
    returned_for_revision: "退回待修改",
    approved_pending_seal: "已批待用印",
    seal_approved_pending_archive: "待传双签件",
    pending_archive_confirm: "待主管确认归档",
    effective: "已归档生效",
    rejected: "已驳回",
    abandoned: "已作废"
  };
  return map[status] ?? "其他状态";
}

function statusTheme(status: ExternalContractApplicationStatus): "default" | "primary" | "warning" | "danger" | "success" {
  if (status === "effective") return "success";
  if (status === "in_approval") return "primary";
  if (status === "rejected") return "danger";
  if (status === "draft" || status === "abandoned") return "default";
  return "warning";
}

async function loadApplications() {
  if (!props.projectId || props.isSelfOperated) {
    applications.value = [];
    appsError.value = "";
    loadingApps.value = false;
    return;
  }
  loadingApps.value = true;
  appsError.value = "";
  try {
    applications.value = await listExternalContractApplications({ projectId: props.projectId });
  } catch (error) {
    appsError.value = formatUnknownApiError(error, "读取项目表外与对上合同申请失败");
  } finally {
    loadingApps.value = false;
  }
}

watch(
  [() => props.projectId, () => props.isSelfOperated],
  ([, selfOperated]) => {
    if (selfOperated) {
      activeQuickPanel.value = null;
    }
    void loadApplications();
  }
);

watch(
  () => props.quickAction,
  (next) => {
    if (!props.isSelfOperated && (next === "outside" || next === "upward")) {
      activeQuickPanel.value = next;
    }
  }
);

onMounted(() => {
  void loadApplications();
});
</script>

<style scoped>
.project-contracts-tab {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.project-contracts-tab__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.project-contracts-tab__intro h2,
.project-contracts-tab__intro p {
  margin: 0;
}

.project-contracts-tab__intro p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.project-contracts-tab__actions,
.project-contracts-tab__row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.project-contracts-tab__mobile {
  display: grid;
  gap: var(--jg-space-sm);
}

.project-contracts-tab__empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.project-contracts-tab__card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}

.project-contracts-tab__card-head,
.project-contracts-tab__card-title,
.project-contracts-tab__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.project-contracts-tab__card-title strong {
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.project-contracts-tab__card-meta span,
.project-contracts-tab__card-sub {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}
</style>
