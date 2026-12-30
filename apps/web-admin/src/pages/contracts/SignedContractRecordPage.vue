<template>
  <main
    class="signed-record-page jg-responsive-workspace"
    aria-label="已签合同补录"
  >
    <header class="signed-record-header">
      <div class="signed-record-title">
        <t-button
          variant="text"
          size="small"
          @click="router.push('/合同工作台')"
        >
          ← 返回合同工作台
        </t-button>
        <h1>
          已签合同补录
          <JgBusinessHelp
            title="三类合同主体边界说明"
            text="① 表外合同 = 施工企业（甲方）↔ 下游合作单位（乙方）；② 对上合同 = 施工企业（甲方）↔ 我方参与公司（乙方，仅内部往来，绝非业主合同）；③ 业主主合同 = 业主单位（甲方）↔ 施工企业（乙方，总包主合同基准，用于下游超额风控）。"
          />
        </h1>
        <t-tag
          variant="light"
          theme="warning"
        >
          线下已签 · 无历史结/收付款
        </t-tag>
        <p class="signed-record-subtitle">
          未签合同请走「新建合同（送审）」；线下已签且无历史结/收付款走本页补录；老项目已有历史结/收付款请走「历史合同接管」。
        </p>
      </div>
      <div
        v-if="canCreateSignedRecord || canCreateContract || canAccessHistoricalTakeover"
        class="signed-record-actions"
      >
        <t-tooltip
          v-if="canCreateSignedRecord && selectedProjectId"
          :content="activeCreateCapability.disabledReason"
          :disabled="!activeCreateCapability.disabledReason"
        >
          <t-button
            theme="primary"
            size="small"
            :disabled="!activeCreateCapability.canCreate"
            @click="triggerActiveRecordCreate"
          >
            {{ activePrimaryCreateLabel }}
          </t-button>
        </t-tooltip>
        <JgBusinessRecordLink
          v-if="canCreateContract"
          to="/合同工作台/新建"
          appearance="button-outline"
          size="small"
          label="前往新建合同（送审）"
        />
        <JgBusinessRecordLink
          v-if="canAccessHistoricalTakeover"
          to="/历史合同接管"
          appearance="button-outline"
          size="small"
          label="前往历史合同接管"
        />
      </div>
    </header>

    <t-card
      :bordered="true"
      class="signed-record-project-card"
    >
      <div class="project-selector-row">
        <label class="project-selector-field">
          <span class="project-selector-label">所属项目<span class="required-mark" aria-hidden="true">*</span></span>
          <t-select
            v-model="selectedProjectId"
            :options="projectOptions"
            filterable
            :loading="projectsLoading"
            aria-label="选择已签合同补录所属项目"
            placeholder="请选择要办理已签合同补录的项目"
            @change="handleProjectChange"
          />
        </label>
      </div>
      <t-alert
        v-if="projectsError"
        class="project-error-alert"
        theme="error"
        :message="projectsError"
      >
        <template #operation>
          <t-button
            variant="outline"
            size="small"
            :loading="projectsLoading"
            @click="loadProjects"
          >
            重试
          </t-button>
        </template>
      </t-alert>
    </t-card>

    <section class="signed-record-tabs-panel">
      <t-alert
        v-if="isSelfOperatedProject"
        theme="info"
        :close="false"
        message="自营总包项目仅办理表内合同，无表外/对上合同；本页仅需办理业主主合同与补充协议登记。"
      />
      <t-tabs
        v-model="activeType"
        @change="handleTypeChange"
      >
        <t-tab-panel
          v-if="showAffiliateTabs"
          value="outside"
          :label="isCompact ? '表外合同补录' : '表外合同补录（施工企业 ↔ 下游）'"
        />
        <t-tab-panel
          v-if="showAffiliateTabs"
          value="upward"
          :label="isCompact ? '对上合同补录' : '对上合同补录（施工企业 ↔ 我方）'"
        />
        <t-tab-panel
          value="owner"
          :label="isCompact ? '业主主合同' : (isSelfOperatedProject ? '业主主合同登记与补充协议（业主 ↔ 我方总包公司）' : '业主主合同登记与补充协议（业主 ↔ 施工企业）')"
        />
      </t-tabs>

      <div
        v-if="!selectedProjectId"
        class="signed-record-empty"
      >
        <t-alert
          theme="warning"
          title="请先选择所属项目"
          :message="showAffiliateTabs ? '选择所属项目后，即可在本页直接办理该项目的表外合同补录、对上合同补录或业主主合同与补充协议登记。' : '选择所属项目后，即可在本页查看该项目的业主主合同与补充协议记录。'"
        />
      </div>

      <div
        v-else
        class="signed-record-content"
      >
        <AffiliateBusinessLedgerPanel
          v-if="activeType === 'outside' && showAffiliateTabs"
          :key="`outside:${selectedProjectId}`"
          :project-id="selectedProjectId"
          contracts-only
          :initial-quick-action="autoOpenTab === 'outside' ? 'contract' : undefined"
          :open-create-signal="createSignal.outside"
          @create-capability="(cap) => handleCreateCapability('outside', cap)"
          @changed="handlePanelChanged"
          @select-progress="handleSelectProgress"
        />
        <AffiliateCompanyContractPanel
          v-else-if="activeType === 'upward' && showAffiliateTabs"
          :key="`upward:${selectedProjectId}`"
          :project-id="selectedProjectId"
          :auto-open-create="autoOpenTab === 'upward'"
          :open-create-signal="createSignal.upward"
          @create-capability="(cap) => handleCreateCapability('upward', cap)"
          @changed="handlePanelChanged"
          @select-progress="handleSelectProgress"
        />
        <OwnerContractPanel
          v-else
          :key="`owner:${selectedProjectId}`"
          :project-id="selectedProjectId"
          :auto-open-create="autoOpenTab === 'owner'"
          :open-create-signal="createSignal.owner"
          @create-capability="(cap) => handleCreateCapability('owner', cap)"
          @changed="handlePanelChanged"
          @select-progress="handleSelectProgress"
        />
      </div>
      <div
        v-if="activeProgressTarget"
        ref="progressPanelWrapRef"
        class="signed-record-progress"
      >
        <div
          v-if="activeProgressTarget.title"
          class="signed-record-progress__bar"
        >
          <span>当前查看进度：<strong>{{ activeProgressTarget.title }}</strong></span>
          <t-button
            size="small"
            variant="text"
            @click="clearSelectedProgress"
          >
            收起进度
          </t-button>
        </div>
        <ApprovalProgressPanel
          :business-type="activeProgressTarget.businessType"
          :business-id="activeProgressTarget.businessId"
          :refresh-key="`${activeProgressTarget.businessType}:${activeProgressTarget.businessId}:${progressRefreshSeq}`"
        />
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, reactive, ref, watch } from "vue";
import {
  canPerform,
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  hasNavigationEntryAccess,
  PROJECT_OVERVIEW_READ_ROLE_KEYS
} from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import JgBusinessHelp from "../../components/JgBusinessHelp.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useRoute, useRouter } from "vue-router";
import { fetchProjects } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode
} from "../../api/project-operating-profile.api";
import { listSimpleContractProjects } from "../../api/simple-contract-workbench.api";

const AffiliateBusinessLedgerPanel = defineAsyncComponent(
  () => import("../projects/components/AffiliateBusinessLedgerPanel.vue")
);
const AffiliateCompanyContractPanel = defineAsyncComponent(
  () => import("../projects/components/AffiliateCompanyContractPanel.vue")
);
const OwnerContractPanel = defineAsyncComponent(
  () => import("../projects/components/OwnerContractPanel.vue")
);

type SignedRecordType = "outside" | "upward" | "owner";

function normalizeType(raw: unknown): SignedRecordType {
  if (raw === "upward" || raw === "owner" || raw === "outside") return raw;
  return "outside";
}

function queryText(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

const route = useRoute();
const router = useRouter();
const isCompact = useCompactViewport();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const AFFILIATE_SIGNED_RECORD_READ_ROLES = new Set<string>([
  ...PROJECT_OVERVIEW_READ_ROLE_KEYS,
  "contract_staff"
]);
const OPERATING_PROFILE_READ_ROLES = new Set<string>(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS);

const actorRoles = computed(() => [
  ...(auth?.user?.roleKeys ?? []),
  ...(auth?.user?.globalRoleKeys ?? [])
]);
const canAccessAffiliateTabs = computed(() =>
  !auth?.user ||
  actorRoles.value.some((role) => AFFILIATE_SIGNED_RECORD_READ_ROLES.has(role))
);
const canReadOperatingProfile = computed(() =>
  !auth?.user ||
  actorRoles.value.some((role) => OPERATING_PROFILE_READ_ROLES.has(role))
);
const canCreateContract = computed(() =>
  !auth?.user || canPerform("contract.create", actorRoles.value)
);
const canCreateSignedRecord = computed(() =>
  !auth?.user ||
  hasNavigationEntryAccess("signed_contract_record", auth.user.roleKeys, auth.user.globalRoleKeys)
);
const canAccessHistoricalTakeover = computed(() =>
  !auth?.user ||
  hasNavigationEntryAccess("historical_contract_takeover", auth.user.roleKeys, auth.user.globalRoleKeys)
);

type SignedRecordProgressBusinessType =
  | "affiliate_contract"
  | "affiliate_company_contract"
  | "owner_contract"
  | "owner_contract_supplement";

function resolveProgressBusinessType(
  type: SignedRecordType,
  rawBusinessType: string,
  rawRecordKind: string
): SignedRecordProgressBusinessType {
  if (
    rawBusinessType === "owner_contract_supplement" ||
    rawBusinessType === "project_owner_contract_supplement" ||
    (type === "owner" && rawRecordKind === "supplement")
  ) {
    return "owner_contract_supplement";
  }
  if (type === "upward" || rawBusinessType === "affiliate_company_contract") {
    return "affiliate_company_contract";
  }
  if (type === "owner" || rawBusinessType === "owner_contract") {
    return "owner_contract";
  }
  return "affiliate_contract";
}

const activeType = ref<SignedRecordType>(
  canAccessAffiliateTabs.value ? normalizeType(route.query.type) : "owner"
);
const selectedProjectId = ref(queryText(route.query.projectId));
const progressPanelWrapRef = ref<HTMLElement | null>(null);
const progressRefreshSeq = ref(0);
const createSignal = reactive<Record<SignedRecordType, number>>({
  outside: 0,
  upward: 0,
  owner: 0
});
const panelCreateCapability = reactive<
  Record<SignedRecordType, { canCreate: boolean; disabledReason: string }>
>({
  outside: { canCreate: false, disabledReason: "正在读取该项目表外合同补录权限，请稍候" },
  upward: { canCreate: false, disabledReason: "正在读取该项目对上合同补录权限，请稍候" },
  owner: { canCreate: false, disabledReason: "正在读取该项目业主主合同登记权限，请稍候" }
});
const isSelfOperatedProject = ref(false);
const showAffiliateTabs = computed(() =>
  canAccessAffiliateTabs.value && !isSelfOperatedProject.value
);
const effectiveActiveType = computed<SignedRecordType>(() =>
  showAffiliateTabs.value ? activeType.value : "owner"
);
const activeCreateCapability = computed(
  () => panelCreateCapability[effectiveActiveType.value]
);
const activePrimaryCreateLabel = computed(() => {
  if (effectiveActiveType.value === "upward") return "补录已签对上合同";
  if (effectiveActiveType.value === "outside") return "补录已签表外合同";
  return "登记业主主合同";
});
function handleCreateCapability(
  type: SignedRecordType,
  capability: { canCreate: boolean; disabledReason: string }
) {
  panelCreateCapability[type] = capability;
}
function handlePanelChanged() {
  progressRefreshSeq.value += 1;
}
function resetPanelCreateCapabilities() {
  panelCreateCapability.outside = { canCreate: false, disabledReason: "正在读取该项目表外合同补录权限，请稍候" };
  panelCreateCapability.upward = { canCreate: false, disabledReason: "正在读取该项目对上合同补录权限，请稍候" };
  panelCreateCapability.owner = { canCreate: false, disabledReason: "正在读取该项目业主主合同登记权限，请稍候" };
}
function triggerActiveRecordCreate() {
  if (!activeCreateCapability.value.canCreate) return;
  createSignal[effectiveActiveType.value] += 1;
}

const deepLinkRecord = ref<{
  type: SignedRecordType;
  id: string;
  businessType: SignedRecordProgressBusinessType;
} | null>(
  (() => {
    const id = queryText(route.query.recordId) || queryText(route.query.businessId) || queryText(route.query.factId);
    if (!id) return null;
    const type = normalizeType(route.query.type);
    const businessType = resolveProgressBusinessType(
      type,
      queryText(route.query.businessType),
      queryText(route.query.recordKind)
    );
    return { type, id, businessType };
  })()
);
const selectedProgress = ref<{
  businessType: SignedRecordProgressBusinessType;
  businessId: string;
  title?: string;
} | null>(null);

const activeProgressTarget = computed(() => {
  if (selectedProgress.value) {
    return selectedProgress.value;
  }
  if (deepLinkRecord.value && deepLinkRecord.value.type === activeType.value) {
    return {
      businessType: deepLinkRecord.value.businessType,
      businessId: deepLinkRecord.value.id,
      title: ""
    };
  }
  return null;
});

function handleSelectProgress(payload: {
  businessType: SignedRecordProgressBusinessType;
  businessId: string;
  title?: string;
}) {
  selectedProgress.value = payload;
  void nextTick(() => {
    progressPanelWrapRef.value?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}

function clearSelectedProgress() {
  selectedProgress.value = null;
  deepLinkRecord.value = null;
}
const autoOpenTab = ref<SignedRecordType | "">(
  route.query.autoOpen === "1"
    ? (canAccessAffiliateTabs.value ? normalizeType(route.query.type) : "owner")
    : ""
);
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const projectsLoading = ref(false);
const projectsError = ref("");
let projectProfileSeq = 0;

async function syncProjectContractingMode(projectId: string) {
  const seq = ++projectProfileSeq;
  if (!projectId || !canReadOperatingProfile.value) {
    isSelfOperatedProject.value = false;
    return;
  }
  try {
    const profile = await fetchProjectOperatingProfile(projectId);
    if (seq !== projectProfileSeq) return;
    const selfOperated = resolveProjectContractingMode(profile) === "self_operated";
    isSelfOperatedProject.value = selfOperated;
    if ((selfOperated || !canAccessAffiliateTabs.value) && activeType.value !== "owner") {
      activeType.value = "owner";
      if (deepLinkRecord.value && deepLinkRecord.value.type !== "owner") {
        deepLinkRecord.value = null;
      }
      autoOpenTab.value = "";
      syncQuery();
    }
  } catch {
    if (seq !== projectProfileSeq) return;
    isSelfOperatedProject.value = false;
  }
}

async function loadProjects() {
  projectsLoading.value = true;
  projectsError.value = "";
  try {
    let items: Array<{ id: string; code?: string | null; name: string }> = [];
    if (canCreateSignedRecord.value) {
      items = await listSimpleContractProjects();
    }
    if (!items.length) {
      items = await fetchProjects();
    }
    projectOptions.value = items.map((item) => ({
      label: item.code ? `${item.code} · ${item.name}` : item.name,
      value: item.id
    }));
    if (
      selectedProjectId.value &&
      !projectOptions.value.some((option) => option.value === selectedProjectId.value)
    ) {
      // 保留显式深链项目 ID（后端子接口会按项目可见性精确校验）
      projectOptions.value = [
        { label: `当前项目 (${selectedProjectId.value})`, value: selectedProjectId.value },
        ...projectOptions.value
      ];
    } else if (!selectedProjectId.value && projectOptions.value.length === 1) {
      selectedProjectId.value = projectOptions.value[0].value;
      syncQuery();
    }
  } catch (failure) {
    projectsError.value = formatUnknownApiError(failure, "读取可办理项目列表失败");
  } finally {
    projectsLoading.value = false;
  }
}

function syncQuery() {
  const nextQuery: Record<string, string> = { type: activeType.value };
  if (selectedProjectId.value) {
    nextQuery.projectId = selectedProjectId.value;
  }
  void router.replace({ path: "/合同工作台/已签补录", query: nextQuery });
}

function handleProjectChange() {
  deepLinkRecord.value = null;
  selectedProgress.value = null;
  autoOpenTab.value = "";
  syncQuery();
}

function handleTypeChange(value: string | number) {
  const next = normalizeType(String(value));
  const effective = showAffiliateTabs.value ? next : "owner";
  if (deepLinkRecord.value && deepLinkRecord.value.type !== effective) {
    deepLinkRecord.value = null;
  }
  selectedProgress.value = null;
  activeType.value = effective;
  autoOpenTab.value = "";
  syncQuery();
}

watch(
  canAccessAffiliateTabs,
  (allowed) => {
    if (!allowed && activeType.value !== "owner") {
      activeType.value = "owner";
      if (deepLinkRecord.value && deepLinkRecord.value.type !== "owner") {
        deepLinkRecord.value = null;
      }
      autoOpenTab.value = "";
    }
  },
  { immediate: true }
);

watch(
  selectedProjectId,
  (nextProjectId) => {
    resetPanelCreateCapabilities();
    void syncProjectContractingMode(nextProjectId);
  },
  { immediate: true }
);

watch(
  () => [
    route.query.type,
    route.query.projectId,
    route.query.recordId,
    route.query.businessId,
    route.query.factId,
    route.query.businessType,
    route.query.recordKind
  ] as const,
  ([nextType, nextProjectId, nextRecordId, nextBusinessId, nextFactId, nextBusinessType, nextRecordKind]) => {
    const normalized = normalizeType(nextType);
    const effective = showAffiliateTabs.value ? normalized : "owner";
    if (activeType.value !== effective) {
      activeType.value = effective;
    }
    const nextDeepLinkId = queryText(nextRecordId) || queryText(nextBusinessId) || queryText(nextFactId);
    deepLinkRecord.value = nextDeepLinkId
      ? {
          type: effective,
          id: nextDeepLinkId,
          businessType: resolveProgressBusinessType(
            effective,
            queryText(nextBusinessType),
            queryText(nextRecordKind)
          )
        }
      : null;
    const projectStr = queryText(nextProjectId);
    if (projectStr && selectedProjectId.value !== projectStr) {
      selectedProjectId.value = projectStr;
    }
  }
);

onMounted(() => {
  void loadProjects();
});
</script>

<style scoped>
.signed-record-page { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); max-width: var(--jg-layout-detail-max-width); margin-inline: auto; min-width: 0; }
.signed-record-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-md); padding: var(--jg-space-md-plus) var(--jg-space-lg); background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.signed-record-progress { display: grid; gap: var(--jg-space-sm); padding-top: var(--jg-space-sm); border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle); }
.signed-record-progress__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.signed-record-title, .signed-record-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.signed-record-title { flex: 1 1 320px; min-width: 0; }
.signed-record-title h1 { margin: 0; color: var(--jg-color-text-primary); font-size: var(--jg-font-size-page-title); font-weight: var(--jg-font-weight-semibold); line-height: var(--jg-line-height-title); }
.signed-record-subtitle { flex-basis: 100%; margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); line-height: var(--jg-line-height-body); }
.signed-record-project-card { border-color: var(--jg-color-border); border-radius: var(--jg-radius-panel); }
.project-selector-row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--jg-space-md); }
.project-selector-field { flex: 1 1 320px; display: grid; gap: var(--jg-space-xs); min-width: 0; }
.project-selector-label { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-weight: var(--jg-font-weight-medium); }
.required-mark { margin-inline-start: var(--jg-space-xs); color: var(--jg-color-danger); }
.project-error-alert { margin-top: var(--jg-space-sm); }
.signed-record-tabs-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-md); padding: var(--jg-space-md); background: var(--jg-color-bg-panel); border: 1px solid var(--jg-color-border); border-radius: var(--jg-radius-panel); min-width: 0; overflow: hidden; }
.signed-record-empty, .signed-record-content { min-width: 0; }
@media (max-width: 767px) {
  .signed-record-header { padding: var(--jg-space-md); gap: var(--jg-space-sm); }
  .signed-record-title { flex-basis: 100%; }
  .signed-record-title h1 { font-size: var(--jg-font-size-section-title); }
  .signed-record-actions { width: 100%; }
  .signed-record-tabs-panel { padding: var(--jg-space-sm); }
  .signed-record-tabs-panel :deep(.t-tabs__nav-item) { padding-inline: var(--jg-space-xs); font-size: var(--jg-font-size-meta); }
}
</style>
