<template>
  <section ref="pageRef" class="delegation-page jg-responsive-ledger">
    <JgPageHeader title="审批委托台账">
      <template #actions>
        <JgActionButton
          theme="primary"
          size="medium"
          :disabled="!duties.length"
          :disabled-reason="!duties.length ? '当前没有可委托的待审批职责' : ''"
          @click="openCreate"
        >
          新建临时委托
        </JgActionButton>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="message"
      :theme="messageTheme"
      :message="message"
      class="readonly-alert"
    />

    <t-alert
      v-if="!loading && !duties.length"
      theme="info"
      message="当前暂无可委托的待审批职责（仅本人当前待办的零星采购、综合采购、资金余额复核、垫资本金归还审批支持临时委托；其他流程请直接在审批中心办理）。"
      class="readonly-alert"
    />

    <section
      class="jg-ledger-card delegation-ledger"
      aria-labelledby="delegation-records-title"
      :aria-busy="loading"
    >
      <div class="jg-ledger-card__tabs delegation-head">
        <t-tabs v-model="statusFilter" aria-label="委托状态筛选">
          <t-tab-panel value="all" :label="`全部委托 ${rows.length}`" />
          <t-tab-panel value="active" :label="`生效中 ${activeCount}`" />
          <t-tab-panel value="upcoming" :label="`未生效 ${upcomingCount}`" />
          <t-tab-panel value="expired" :label="`已过期 ${expiredCount}`" />
          <t-tab-panel value="revoked" :label="`已撤销 ${revokedCount}`" />
        </t-tabs>
        <h2 id="delegation-records-title" class="sr-only">
          我的委托
        </h2>
        <span class="delegation-head__hint">本人与受托人均可办理，任一人完成后待办同步结束</span>
      </div>

      <div class="jg-ledger-card__toolbar delegation-filter-bar" role="group" aria-label="委托台账筛选">
        <t-select
          v-model="filters.person"
          size="small"
          clearable
          aria-label="按人员筛选"
          placeholder="全部委托人 / 受托人"
          :options="personOptions"
        />
        <t-input
          v-model="filters.keyword"
          size="small"
          clearable
          aria-label="搜索委托记录"
          placeholder="搜索单号 / 项目名 / 事由 / 委托人 / 受托人"
        />
        <div class="delegation-filter-actions">
          <t-button
            v-if="hasActiveFilters"
            variant="outline"
            size="small"
            @click="resetFilters"
          >
            重置
          </t-button>
        </div>
      </div>

      <p
        v-if="loading && isCompact"
        class="delegation-state"
        role="status"
      >
        正在读取委托记录…
      </p>
      <div v-else-if="isCompact && !sortedRows.length && !message" class="delegation-empty">
        <t-empty title="暂无委托记录" />
      </div>
      <div v-else-if="isCompact" class="delegation-table-wrap">
        <BusinessRecordCard
          v-for="row in sortedRows"
          :key="row.id"
          class="delegation-record-row"
          :title="row.summary || row.scopeLabel"
          :context="[row.projectName, row.businessCode, row.actingLabel, `${formatDelegationUserName(row.fromUserName)} → ${formatDelegationUserName(row.toUserName)}`].filter(Boolean).join(' · ')"
        >
          <template #status>
            <t-tag
              size="small"
              :theme="row.statusTone"
              variant="light"
            >
              {{ row.statusLabel }}
            </t-tag>
            <t-tag
              v-if="row.lifecycleStatus === 'active'"
              size="small"
              :theme="row.deadlineTone"
              variant="light"
            >
              {{ row.deadlineLabel }}
            </t-tag>
          </template>
          <template #details>
            <dl>
              <dt>委托单号</dt><dd>{{ row.businessCode || "—" }}</dd>
              <dt>项目名称</dt><dd>{{ row.projectName || "—" }}</dd>
              <dt>委托范围</dt><dd>{{ row.scopeLabel }}</dd>
              <dt>委托人</dt><dd>{{ formatDelegationUserName(row.fromUserName) }}</dd>
              <dt>受托人</dt><dd>{{ formatDelegationUserName(row.toUserName) }}</dd>
              <dt>生效时间</dt><dd>{{ formatDelegationTime(row.startsAt) }}</dd>
              <dt>失效时间</dt><dd>{{ formatDelegationTime(row.endsAt) }}</dd>
              <dt>创建时间</dt><dd>{{ formatDelegationTime(row.createdAt) }}</dd>
            </dl>
          </template>
          <template
            v-if="row.resolvedTargetPath || (row.fromUserId === auth.user?.id && row.enabled)"
            #actions
          >
            <JgBusinessRecordLink
              v-if="row.resolvedTargetPath"
              :to="row.resolvedTargetPath"
              size="small"
              :label="row.targetActionLabel"
              :new-tab="true"
            />
            <JgActionButton
              v-if="row.fromUserId === auth.user?.id && row.enabled"
              variant="text"
              size="small"
              theme="danger"
              :disabled="saving"
              :disabled-reason="saving ? '正在提交委托变更，请稍候' : ''"
              @click="openRevokeDialog(row)"
            >
              撤销委托
            </JgActionButton>
          </template>
        </BusinessRecordCard>
      </div>
      <div v-else class="delegation-ledger-panel">
        <JgLedgerTable
          row-key="id"
          size="small"
          table-width-mode="auto"
          scroll-mode="viewport"
          :table-content-width="delegationTableContentWidth"
          :preferences="delegationTablePrefs"
          :data="sortedRows"
          :loading="loading"
          empty="暂无委托记录"
          empty-cell-text="—"
          @sort-change="handleDelegationSortChange"
          @reset-preferences="handleDelegationResetPreferences"
        >
          <template #toolbar-left>
            <span class="delegation-table-count">共 {{ sortedRows.length }} 条委托</span>
          </template>
          <template #businessCode="{ row }">
            <JgBusinessRecordLink
              v-if="row.resolvedTargetPath"
              :to="row.resolvedTargetPath"
              :label="row.businessCode || '查看原单'"
              :new-tab="true"
              mono
            />
            <template v-else>{{ row.businessCode || "—" }}</template>
          </template>
          <template #projectName="{ row }">
            {{ row.projectName || "—" }}
          </template>
          <template #summary="{ row }">
            <JgLedgerSummaryCell :text="row.summary || row.scopeLabel" />
          </template>
          <template #fromUserName="{ row }">
            {{ formatDelegationUserName(row.fromUserName) }}
          </template>
          <template #toUserName="{ row }">
            {{ formatDelegationUserName(row.toUserName) }}
          </template>
          <template #startsAt="{ row }">
            {{ formatDelegationTime(row.startsAt) }}
          </template>
          <template #endsAt="{ row }">
            {{ formatDelegationTime(row.endsAt) }}
          </template>
          <template #createdAt="{ row }">
            {{ formatDelegationTime(row.createdAt) }}
          </template>
          <template #deadlineLabel="{ row }">
            <t-tag
              size="small"
              :theme="row.deadlineTone"
              variant="light"
            >
              {{ row.deadlineLabel }}
            </t-tag>
          </template>
          <template #enabled="{ row }">
            <t-tag
              size="small"
              :theme="row.statusTone"
              variant="light"
            >
              {{ row.statusLabel }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <div class="delegation-row-actions">
              <JgBusinessRecordLink
                v-if="row.resolvedTargetPath"
                :to="row.resolvedTargetPath"
                size="small"
                :label="row.targetActionLabel"
                :new-tab="true"
              />
              <JgActionButton
                v-if="row.fromUserId === auth.user?.id && row.enabled"
                variant="text"
                size="small"
                theme="danger"
                :disabled="saving"
                :disabled-reason="saving ? '正在提交委托变更，请稍候' : ''"
                @click="openRevokeDialog(row)"
              >
                撤销委托
              </JgActionButton>
            </div>
          </template>
        </JgLedgerTable>
      </div>
    </section>
    <t-dialog
      v-if="createVisible"
      :visible="createVisible"
      attach="body"
      role="dialog"
      aria-modal="true"
      aria-label="新建临时委托"
      header="新建临时委托"
      :close-on-esc-keydown="!saving"
      :close-on-overlay-click="false"
      destroy-on-close
      :close-btn="!saving"
      width="min(640px, 94vw)"
      placement="center"
      @close="requestCloseCreateDialog"
    >
      <div class="delegation-form">
        <label>
          <span>待审批职责</span>
          <t-select
            v-model="draft.resourceId"
            :options="duties"
            placeholder="选择待审批职责"
            :disabled="saving"
            @change="loadRecipients"
          />
        </label>
        <label>
          <span>受托人</span>
          <t-select
            v-model="draft.toUserId"
            :options="recipients"
            placeholder="选择受托人"
            :disabled="saving || !draft.resourceId"
          />
        </label>
        <label>
          <span>生效时间（北京时间）</span>
          <t-date-picker
            v-model="draft.startsAt"
            enable-time-picker
            format="YYYY-MM-DD HH:mm"
            value-type="YYYY-MM-DD HH:mm"
            placeholder="选择生效时间"
            :disabled="saving"
          />
        </label>
        <label>
          <span>失效时间（北京时间）</span>
          <t-date-picker
            v-model="draft.endsAt"
            enable-time-picker
            format="YYYY-MM-DD HH:mm"
            value-type="YYYY-MM-DD HH:mm"
            placeholder="选择失效时间"
            :disabled="saving"
          />
        </label>
        <t-alert
          v-if="createError"
          theme="error"
          :message="createError"
        />
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="saving"
          @click="requestCloseCreateDialog"
        >
          取消
        </t-button>
        <JgActionButton
          theme="primary"
          :loading="saving"
          :disabled="saving"
          :disabled-reason="saving ? '正在提交委托，请稍候' : ''"
          @click="saveDelegation"
        >
          确认委托
        </JgActionButton>
      </template>
    </t-dialog>

    <SensitiveActionDialog
      :model-value="Boolean(revokeTarget)"
      title="确认撤销临时委托"
      description="撤销后，受托人将立即失去该职责的代办审批权限；已完成的审批记录不受影响。"
      :facts="revokeFacts"
      confirm-text="确认撤销委托"
      confirm-theme="danger"
      require-reason
      reason-label="撤销原因"
      :loading="saving"
      :error="revokeDialogError"
      @update:model-value="(visible) => { if (!visible) closeRevokeDialog(); }"
      @cancel="closeRevokeDialog"
      @confirm="confirmRevoke"
    />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { formatBeijingDateTime } from "../../lib/date-display";
import { useUnsavedChangesGuard } from "../../lib/unsaved-changes-guard";
import { computed, onMounted, reactive, ref } from "vue";
import {
  listApprovalDelegations,
  fetchApprovalDelegationDutyOptions,
  fetchApprovalDelegationDutyCapability,
  fetchApprovalDelegationRevokeCapability,
  fetchApprovalDelegationUserOptions,
  createApprovalDelegation,
  revokeApprovalDelegation
} from "../../api/core-flow-read.api";
import { useAuthStore } from "../../auth/auth.store";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { useTablePreferences } from "../../app/use-table-preferences";
import { useCompactContainer } from "../../composables/useCompactViewport";
import JgPageHeader from "../../components/JgPageHeader.vue";
import BusinessRecordCard from "../../components/BusinessRecordCard.vue";
import JgActionButton from "../../components/JgActionButton.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import type { SensitiveActionFact } from "../../components/sensitive-action-dialog.config";
import {
  buildDelegationPersonOptions,
  DELEGATION_LEDGER_COLUMN_DEFINITIONS,
  DELEGATION_LEDGER_DEFAULT_SORT,
  emptyDelegationLedgerFilters,
  filterDelegationLedgerRows,
  formatDelegationUserName,
  mapDelegationLedgerRows,
  resolveNextDelegationTableSort,
  sortDelegationLedgerRows,
  type ApprovalDelegationExtendedReadModel,
  type DelegationLifecycleStatus,
  type DelegationLedgerRow
} from "./delegation-list.config";

const auth = useAuthStore();
const pageRef = ref<HTMLElement | null>(null);
const isCompact = useCompactContainer(pageRef, 840);
const rawRows = ref<ApprovalDelegationExtendedReadModel[]>([]);
const rows = computed(() => mapDelegationLedgerRows(rawRows.value, auth.user?.id));
const filters = reactive(emptyDelegationLedgerFilters());
const statusFilter = computed<"all" | DelegationLifecycleStatus>({
  get: () => filters.status,
  set: (value) => {
    filters.status = value;
  }
});
const activeCount = computed(() => rows.value.filter((row) => row.lifecycleStatus === "active").length);
const upcomingCount = computed(() => rows.value.filter((row) => row.lifecycleStatus === "upcoming").length);
const expiredCount = computed(() => rows.value.filter((row) => row.lifecycleStatus === "expired").length);
const revokedCount = computed(() => rows.value.filter((row) => row.lifecycleStatus === "revoked").length);
const personOptions = computed(() => buildDelegationPersonOptions(rows.value));
const hasActiveFilters = computed(() =>
  Boolean(filters.person.trim() || filters.keyword.trim() || filters.status !== "all")
);
const delegationTablePrefs = useTablePreferences<DelegationLedgerRow>({
  pageId: "delegation-ledger",
  schemaVersion: 4,
  userId: () => auth.user?.id,
  columns: DELEGATION_LEDGER_COLUMN_DEFINITIONS,
  defaultSort: DELEGATION_LEDGER_DEFAULT_SORT
});
const delegationTableContentWidth = computed(() => {
  const total = delegationTablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});
let lastAppliedDelegationSort: PersonalTableSort | null = delegationTablePrefs.sort.value
  ? { ...delegationTablePrefs.sort.value }
  : { ...DELEGATION_LEDGER_DEFAULT_SORT };

const visibleRows = computed(() => filterDelegationLedgerRows(rows.value, filters));
const sortedRows = computed(() =>
  sortDelegationLedgerRows(
    visibleRows.value,
    delegationTablePrefs.sort.value ?? DELEGATION_LEDGER_DEFAULT_SORT
  )
);

function resetFilters() {
  Object.assign(filters, emptyDelegationLedgerFilters());
}

function handleDelegationSortChange() {
  const nextSort = resolveNextDelegationTableSort(
    delegationTablePrefs.sort.value,
    lastAppliedDelegationSort,
    DELEGATION_LEDGER_DEFAULT_SORT
  );
  if (
    delegationTablePrefs.sort.value?.key !== nextSort.key ||
    delegationTablePrefs.sort.value?.direction !== nextSort.direction
  ) {
    delegationTablePrefs.setSort(nextSort);
  }
  lastAppliedDelegationSort = { ...nextSort };
}

function handleDelegationResetPreferences() {
  lastAppliedDelegationSort = { ...DELEGATION_LEDGER_DEFAULT_SORT };
}
const loading = ref(false);
const message = ref("");

const duties = ref<Awaited<ReturnType<typeof fetchApprovalDelegationDutyOptions>>>([]);
const recipients = ref<Array<{value: string; label: string}>>([]);
const draft = reactive({resourceId: "", toUserId: "", startsAt: "", endsAt: ""});
const createVisible = ref(false);
const saving = ref(false);
const createError = ref("");
const messageTheme = ref<"success" | "error">("error");
const recipientGeneration = ref(0);
const revokeTarget = ref<(typeof rows.value)[number] | null>(null);
const revokeDialogError = ref("");
const revokeFacts = computed<SensitiveActionFact[]>(() => {
  const target = revokeTarget.value;
  if (!target) return [];
  return [
    { label: "委托职责", value: target.scopeLabel || "临时审批委托" },
    { label: "受托人", value: formatDelegationUserName(target.toUserName), emphasis: true },
    { label: "生效期限", value: `${formatDelegationTime(target.startsAt)} 至 ${formatDelegationTime(target.endsAt)}` }
  ];
});
function openRevokeDialog(row: (typeof rows.value)[number]) {
  if (saving.value) return;
  revokeDialogError.value = "";
  revokeTarget.value = row;
}
function closeRevokeDialog() {
  if (saving.value) return;
  revokeDialogError.value = "";
  revokeTarget.value = null;
}
function openCreate() {delegationLeaveGuard.resetSubmitted();recipientGeneration.value++;Object.assign(draft, {resourceId: "", toUserId: "", startsAt: "", endsAt: ""}); recipients.value=[]; createError.value=""; createVisible.value=true;}

async function requestCloseCreateDialog() {
  if (saving.value) return;
  const confirmed = await delegationLeaveGuard.requestClose();
  if (!confirmed) return;
  createVisible.value = false;
}

const delegationLeaveGuard = useUnsavedChangesGuard({
  isDirty: computed(
    () =>
      createVisible.value &&
      Boolean(draft.resourceId || draft.toUserId || draft.startsAt || draft.endsAt)
  ),
  message: "当前审批委托申请尚未保存，离开后已填写的信息将丢失，确定要离开吗？"
});
async function loadRecipients() {
  const own = ++recipientGeneration.value; const dutyId = draft.resourceId; draft.toUserId=""; recipients.value=[];
  try {const rows = await fetchApprovalDelegationUserOptions(dutyId); if (own === recipientGeneration.value && dutyId === draft.resourceId) recipients.value=rows.map(row=>({value:row.id,label:row.name}));}
  catch(error) {if(own===recipientGeneration.value) createError.value=formatUnknownApiError(error, "受托人读取失败，请重试");}
}
async function createDelegationWithCapability(input: Parameters<typeof createApprovalDelegation>[0] & {resourceId: string}) {
  const selectionGeneration = recipientGeneration.value;
  const optionReceipt = duties.value;
  const startsAtReceipt = draft.startsAt;
  const endsAtReceipt = draft.endsAt;
  const capability = await fetchApprovalDelegationDutyCapability(input.resourceId);
  const operationAllowed = capability.canDelegate;
  if (!operationAllowed) throw new Error("当前职责已不能委托，请刷新后重试");
  const dialogOpen = createVisible.value;
  const currentGeneration = recipientGeneration.value;
  const currentOptions = duties.value;
  const selectedResource = input.resourceId; const currentResource = draft.resourceId;
  const selectedRecipient = input.toUserId; const currentRecipient = draft.toUserId;
  const currentStarts = draft.startsAt; const currentEnds = draft.endsAt;
  const authorizedResource = capability.resourceId;
  const authorizedAction = capability.actionKey; const selectedAction = input.actionKey;
  const authorizedType = capability.resourceType; const selectedType = input.resourceType;
  if (!dialogOpen) throw new Error("本次委托窗口已关闭，请重新确认");
  if (selectionGeneration !== currentGeneration) throw new Error("职责选择已变化，请重新确认");
  if (optionReceipt !== currentOptions) throw new Error("职责清单已变化，请刷新后重选");
  if (selectedResource !== currentResource) throw new Error("职责选择已变化，请重新确认");
  if (selectedRecipient !== currentRecipient) throw new Error("受托人已变化，请重新确认");
  if (startsAtReceipt !== currentStarts) throw new Error("生效时间已变化，请重新确认");
  if (endsAtReceipt !== currentEnds) throw new Error("失效时间已变化，请重新确认");
  if (authorizedResource !== selectedResource) throw new Error("职责范围已变化，请刷新后重选");
  if (authorizedAction !== selectedAction) throw new Error("职责范围已变化，请刷新后重选");
  if (authorizedType !== selectedType) throw new Error("职责范围已变化，请刷新后重选");
  return createApprovalDelegation(input);
}
async function revokeDelegationWithCapability(id: string, reason?: string) {
  const capability = await fetchApprovalDelegationRevokeCapability(id);
  const operationAllowed = capability.canRevoke;
  if (!operationAllowed) throw new Error("当前无权撤销该委托，请刷新后重试");
  return revokeApprovalDelegation(id, reason);
}
const delegationInput = computed(() => {
  if(!draft.resourceId||!draft.toUserId)throw new Error("请选择明确职责和受托人");
  const chinaTime=(value:string)=> {if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value))throw new Error("请填写正确的起止时间"); const time=new Date(`${value.replace(" ","T")}:00+08:00`);if(!Number.isFinite(time.getTime()))throw new Error("请填写正确的起止时间");return time.toISOString();};
  const startsAt=chinaTime(draft.startsAt);const endsAt=chinaTime(draft.endsAt);if(endsAt<=startsAt)throw new Error("失效时间必须晚于生效时间");
  const selected = duties.value.find(option => option.value === draft.resourceId);
  if (!selected) throw new Error("所选职责已不在当前可委托清单，请刷新后重选");
  const { actionKey, resourceType } = selected;
  const supportedScopes = {
    "spot_procurement.approve:spot_procurement_approval_duty": { actionKey: "spot_procurement.approve" as const, resourceType: "spot_procurement_approval_duty" as const },
    "general_procurement.approve:general_procurement_approval_duty": { actionKey: "general_procurement.approve" as const, resourceType: "general_procurement_approval_duty" as const },
    "fund_account.balance.review:fund_account_balance_review_duty": { actionKey: "fund_account.balance.review" as const, resourceType: "fund_account_balance_review_duty" as const },
    "fund_account.principal_return.review:registered_principal_return": { actionKey: "fund_account.principal_return.review" as const, resourceType: "registered_principal_return" as const }
  };
  const scope = supportedScopes[`${actionKey}:${resourceType}` as keyof typeof supportedScopes];
  if (!scope) throw new Error("所选职责范围不完整或不受支持，请刷新后重选");
  return { ...scope, toUserId: draft.toUserId, startsAt, endsAt, resourceId: selected.value };
});
async function saveDelegation() {
  if(saving.value)return; createError.value="";
  try {
    const input = delegationInput.value;
    saving.value=true;
    await createDelegationWithCapability(input);
    delegationLeaveGuard.markSubmitted();
    createVisible.value=false;messageTheme.value="success";message.value="委托已保存，本人与受托人均可办理当前职责。";await loadDelegations();
    delegationLeaveGuard.resetSubmitted();
  } catch(error){createError.value=formatUnknownApiError(error, "委托保存失败，请重试");}finally{saving.value=false;}
}
async function confirmRevoke(payload?: { reason?: string }) {
  const target = revokeTarget.value;
  if (!target) return;
  await revoke(target.id, payload?.reason);
}
async function revoke(id: string, reason?: string) {
  if(saving.value)return;saving.value=true;revokeDialogError.value="";
  try{await revokeDelegationWithCapability(id, reason);revokeTarget.value=null;messageTheme.value="success";message.value="委托已撤销，受托人不能再办理该职责。";await loadDelegations();}
  catch(error){const errorText=formatUnknownApiError(error, "撤销失败，请重试");revokeDialogError.value=errorText;messageTheme.value="error";message.value=errorText;}finally{saving.value=false;}
}

async function loadDelegations() {
  loading.value = true;
  try {
    const [records, options] = await Promise.all([listApprovalDelegations(), fetchApprovalDelegationDutyOptions()]);
    rawRows.value = records as ApprovalDelegationExtendedReadModel[]; duties.value = options;
  } catch (error) {
    message.value = formatUnknownApiError(error, "加载委托失败");
  } finally {
    loading.value = false;
  }
}

function formatDelegationTime(value: string) {
  if (!value || !value.includes("T")) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return formatBeijingDateTime(date, { seconds: false, emptyText: value });
}

onMounted(() => void loadDelegations());
</script>

<style scoped>
.delegation-page,
.delegation-form { display: grid; gap: var(--jg-space-md); min-width: 0; }

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.delegation-ledger { overflow: hidden; }
.delegation-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 0 16px;
  min-height: 44px;
}

.delegation-head__hint {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.delegation-filter-bar {
  display: grid;
  grid-template-columns: minmax(160px, 240px) minmax(180px, 1fr) auto;
  gap: var(--jg-space-sm);
  align-items: center;
}

.delegation-filter-actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.delegation-ledger-panel {
  min-width: 0;
}

.delegation-table-count {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.delegation-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.delegation-state,
.delegation-empty {
  padding: 28px 16px;
  margin: 0;
  text-align: center;
  color: var(--jg-color-text-secondary);
}

.delegation-table-wrap {
  display: grid;
  gap: 0;
}

.delegation-record-row {
  border: 0 !important;
  border-radius: 0 !important;
  border-bottom: 1px solid var(--jg-color-border) !important;
  padding: 14px 16px !important;
  background: var(--jg-color-bg-panel);
}

.delegation-record-row:last-child {
  border-bottom: 0 !important;
}

.delegation-record-row:hover {
  background: var(--jg-color-bg-muted);
}

.delegation-record-row :deep(dl) {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 24px;
  font-variant-numeric: tabular-nums;
}

.delegation-form label { display: grid; min-width: 0; gap: var(--jg-space-xs); }
.delegation-form label > span { font-size: var(--jg-font-size-meta); color: var(--jg-color-text-secondary); }
.delegation-form :deep(.t-date-picker) { width: 100%; }

@container jg-page (max-width: 820px) {
  .delegation-head__hint { display: none; }
  .delegation-filter-bar { grid-template-columns: minmax(0, 1fr); }
  .delegation-record-row { padding: 12px !important; }
  .delegation-record-row :deep(dl) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px 12px;
  }
}

@media (max-width: 767px) {
  .delegation-head__hint { display: none; }
  .delegation-filter-bar { grid-template-columns: minmax(0, 1fr); }
  .delegation-record-row { padding: var(--jg-space-md) !important; }
  .delegation-record-row :deep(dl) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-xs) var(--jg-space-md);
  }
}
</style>
