<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import type { TableSort } from "tdesign-vue-next";
import type { RouteLocationRaw } from "vue-router";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import { useAuthStore } from "../../../auth/auth.store";
import {
  abandonCostAttribution,
  fetchCostAttributions,
  resubmitCostAttribution,
  updateCostAttributionDraft,
  withdrawCostAttribution,
  type CostAttributionCandidate,
  type CostAttributionConfirmation,
  type CostAttributionPage
} from "../../../api/cost-attribution.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  fetchProjectOperatingProfile,
  type ProjectParticipatingCompanyReadModel
} from "../../../api/project-operating-profile.api";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../../components/ApprovalWithdrawDialog.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { scrollDeepLinkTargetIntoView } from "../../../lib/deep-link-focus";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { formatOperatingCents, formatOperatingDate } from "../project-operating-metrics";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveCostAttributionRecordTarget,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";

const props = defineProps<{
  costAttribution: CostAttributionPage | null;
  needsReview: boolean;
  error: string;
  projectId?: string;
  focusRecordId?: string;
}>();

const normalizedFocusRecordId = computed(() => props.focusRecordId?.trim() ?? "");

const emit = defineEmits<{
  changed: [page: CostAttributionPage | null];
}>();

const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();

const localCostAttribution = ref<CostAttributionPage | null>(null);
const localError = ref("");
const actionBusy = ref(false);

const withdrawVisible = ref(false);
const withdrawTarget = ref<CostAttributionConfirmation | null>(null);
const withdrawError = ref("");

const draftDialogVisible = ref(false);
const draftTarget = ref<CostAttributionConfirmation | null>(null);
const draftError = ref("");
const participatingCompanies = ref<ProjectParticipatingCompanyReadModel[]>([]);
const draftForm = reactive({
  companyEntityId: "",
  reason: ""
});

watch(
  () => props.costAttribution,
  () => {
    localCostAttribution.value = null;
  }
);

watch(
  () => props.projectId,
  () => {
    participatingCompanies.value = [];
    localCostAttribution.value = null;
    localError.value = "";
  }
);

const effectiveCostAttribution = computed(
  () => localCostAttribution.value ?? props.costAttribution
);

const effectiveError = computed(() => localError.value || props.error);

interface CostAttributionCandidateRow extends CostAttributionCandidate {
  _rowKey: string;
  _raw: CostAttributionCandidate;
  _target: RouteLocationRaw | null;
}

interface CostAttributionConfirmationRow extends CostAttributionConfirmation {
  _target: RouteLocationRaw | null;
}

const DEFAULT_CANDIDATE_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};
const DEFAULT_CONFIRMATION_SORT: PersonalTableSort = {
  key: "requestedAt",
  direction: "desc"
};

const candidateRows = computed<CostAttributionCandidateRow[]>(() =>
  (effectiveCostAttribution.value?.candidates ?? []).map((candidate) => ({
    ...candidate,
    _rowKey: candidate.expenseCashCostLinkId ?? candidate.factId,
    _raw: candidate,
    _target: resolveCostAttributionRecordTarget(candidate, props.projectId)
  }))
);

const confirmationRows = computed<CostAttributionConfirmationRow[]>(() =>
  (effectiveCostAttribution.value?.confirmations ?? []).map((confirmation) => ({
    ...confirmation,
    _target: resolveCostAttributionRecordTarget(confirmation, props.projectId)
  }))
);

const candidateColumns: readonly JgLedgerColumnDefinition<CostAttributionCandidateRow>[] = [
  { key: "sourceBusinessCode", label: "业务编号", required: true, fixed: "left", defaultWidth: 180, minWidth: 150, cellRole: "code" },
  { key: "occurredAt", label: "发生日期", defaultWidth: 124, minWidth: 110, cellRole: "time", sortable: true },
  { key: "amountCents", label: "成本金额", defaultWidth: 148, minWidth: 124, align: "right", cellRole: "money", sortable: true },
  { key: "description", label: "说明", defaultWidth: 240, minWidth: 180, cellRole: "summary" },
  { key: "status", label: "归属状态", defaultWidth: 144, minWidth: 120, cellRole: "short" },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 176, minWidth: 120, cellRole: "actions", resizable: false }
];

const confirmationColumns: readonly JgLedgerColumnDefinition<CostAttributionConfirmationRow>[] = [
  { key: "factCode", label: "业务编号", required: true, fixed: "left", defaultWidth: 176, minWidth: 144, cellRole: "code" },
  { key: "companyName", label: "承担公司", defaultWidth: 200, minWidth: 150, cellRole: "full-name" },
  { key: "attributedAmountCents", label: "确认范围金额", defaultWidth: 152, minWidth: 128, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "状态与操作", defaultWidth: 260, minWidth: 180, cellRole: "actions" },
  { key: "reason", label: "发起原因", defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "reviewReason", label: "复核原因", defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "requestedAt", label: "发起时间", defaultVisible: false, defaultWidth: 148, minWidth: 124, cellRole: "time", sortable: true }
];

const candidateTablePrefs = useTablePreferences<CostAttributionCandidateRow>({
  pageId: "project-cost-attribution-candidates",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: candidateColumns,
  defaultSort: DEFAULT_CANDIDATE_SORT
});
const confirmationTablePrefs = useTablePreferences<CostAttributionConfirmationRow>({
  pageId: "project-cost-attribution-confirmations",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: confirmationColumns,
  defaultSort: DEFAULT_CONFIRMATION_SORT
});
const lastCandidateSort = ref(candidateTablePrefs.sort.value ?? { ...DEFAULT_CANDIDATE_SORT });
const lastConfirmationSort = ref(confirmationTablePrefs.sort.value ?? { ...DEFAULT_CONFIRMATION_SORT });

watch(
  () => candidateTablePrefs.storageKey.value,
  () => {
    lastCandidateSort.value = candidateTablePrefs.sort.value ?? { ...DEFAULT_CANDIDATE_SORT };
    lastConfirmationSort.value = confirmationTablePrefs.sort.value ?? { ...DEFAULT_CONFIRMATION_SORT };
  }
);

function handleCandidateSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastCandidateSort.value, DEFAULT_CANDIDATE_SORT);
  lastCandidateSort.value = resolved;
  candidateTablePrefs.setSort(resolved);
}
function handleResetCandidatePreferences() {
  lastCandidateSort.value = { ...DEFAULT_CANDIDATE_SORT };
}
function handleConfirmationSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastConfirmationSort.value, DEFAULT_CONFIRMATION_SORT);
  lastConfirmationSort.value = resolved;
  confirmationTablePrefs.setSort(resolved);
}
function handleResetConfirmationPreferences() {
  lastConfirmationSort.value = { ...DEFAULT_CONFIRMATION_SORT };
}

const sortedCandidateRows = computed(() => {
  const effective = candidateTablePrefs.sort.value ?? DEFAULT_CANDIDATE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...candidateRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.occurredAt) - parseSortableTimestamp(a.occurredAt);
    if (fallback !== 0) return fallback;
    return b._rowKey.localeCompare(a._rowKey);
  });
});

const sortedConfirmationRows = computed(() => {
  const effective = confirmationTablePrefs.sort.value ?? DEFAULT_CONFIRMATION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...confirmationRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "attributedAmountCents") {
      const left = parseSortableBigInt(a.attributedAmountCents);
      const right = parseSortableBigInt(b.attributedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.requestedAt) - parseSortableTimestamp(b.requestedAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.requestedAt) - parseSortableTimestamp(a.requestedAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

watch(
  [normalizedFocusRecordId, sortedCandidateRows, sortedConfirmationRows],
  ([targetId, candidates, confirmations]) => {
    if (!targetId) return;
    const matched =
      candidates.some((row) => row.activeConfirmationId === targetId) ||
      confirmations.some((row) => row.id === targetId);
    if (!matched) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId);
    });
  },
  { immediate: true }
);

function candidateStatusLabel(candidate: CostAttributionCandidate): string {
  if (candidate.cashEvidenceChanged) return "实付证据已变化";
  if (candidate.activeStatus === "pending_review") return "待财务主管确认";
  if (candidate.activeStatus === "confirmed") return "已确认归属";
  return "待归属";
}

function candidateStatusTheme(
  candidate: CostAttributionCandidate
): "danger" | "warning" | "success" | "default" {
  if (candidate.cashEvidenceChanged) return "danger";
  if (candidate.activeStatus === "pending_review") return "warning";
  if (candidate.activeStatus === "confirmed") return "success";
  return "default";
}

function confirmationStatusTheme(
  status: string
): "danger" | "warning" | "success" | "primary" | "default" {
  if (status === "confirmed") return "success";
  if (status === "returned") return "danger";
  if (status === "pending_review") return "warning";
  if (status === "draft") return "primary";
  return "default";
}

function canWithdrawRow(row: CostAttributionConfirmation): boolean {
  if (!props.projectId || row.status !== "pending_review") return false;
  return Boolean(row.canWithdraw);
}

function canEditDraftRow(row: CostAttributionConfirmation): boolean {
  if (!props.projectId || row.status !== "draft") return false;
  return Boolean(row.canEditDraft);
}

function canResubmitRow(row: CostAttributionConfirmation): boolean {
  if (!props.projectId || row.status !== "draft") return false;
  return Boolean(row.canResubmit);
}

function canAbandonRow(row: CostAttributionConfirmation): boolean {
  if (!props.projectId || row.status !== "draft") return false;
  return Boolean(row.canAbandon);
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTarget.value;
  if (!row) return [];
  const facts: ApprovalWithdrawFact[] = [
    { label: "业务编号", value: row.factCode || "—" },
    { label: "承担公司", value: row.companyName }
  ];
  if (row.attributedAmountCents) {
    facts.push({
      label: "确认范围金额",
      value: formatOperatingCents(row.attributedAmountCents),
      emphasis: true
    });
  }
  return facts;
});

const draftCompanyOptions = computed(() => {
  const options = participatingCompanies.value.map((company) => ({
    value: company.companyEntityId,
    label: company.companyName
  }));
  const current = draftTarget.value;
  if (
    current &&
    !options.some((item) => item.value === current.companyEntityId)
  ) {
    options.unshift({
      value: current.companyEntityId,
      label: current.companyName
    });
  }
  return options;
});

function broadcastWorkItemsSync() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("jg-work-items-sync"));
  }
}

async function refreshCostAttributions(updated?: CostAttributionConfirmation) {
  if (!props.projectId) return;
  try {
    const refreshed = await fetchCostAttributions(props.projectId);
    localCostAttribution.value = refreshed;
    emit("changed", refreshed);
  } catch {
    if (updated && effectiveCostAttribution.value) {
      const nextPage: CostAttributionPage = {
        candidates: effectiveCostAttribution.value.candidates,
        confirmations: effectiveCostAttribution.value.confirmations.map((item) =>
          item.id === updated.id ? updated : item
        )
      };
      localCostAttribution.value = nextPage;
      emit("changed", nextPage);
    }
  }
  broadcastWorkItemsSync();
}

function openWithdrawDialog(row: CostAttributionConfirmation) {
  withdrawError.value = "";
  withdrawTarget.value = row;
  withdrawVisible.value = true;
}

async function withdrawCostAttributionWithCapability(
  projectId: string,
  confirmationId: string,
  payload: Parameters<typeof withdrawCostAttribution>[2]
) {
  const capability = await fetchCostAttributions(projectId);
  const target = capability.confirmations.find((item) => item.id === confirmationId);
  const operationAllowed = Boolean(target?.canWithdraw);
  if (!operationAllowed) throw new Error("当前成本归属确认状态或岗位无权撤回");
  return withdrawCostAttribution(projectId, confirmationId, payload);
}

async function updateCostAttributionDraftWithCapability(
  projectId: string,
  confirmationId: string,
  payload: Parameters<typeof updateCostAttributionDraft>[2]
) {
  const capability = await fetchCostAttributions(projectId);
  const target = capability.confirmations.find((item) => item.id === confirmationId);
  const operationAllowed = Boolean(target?.canEditDraft);
  if (!operationAllowed) throw new Error("当前成本归属草稿状态或岗位不允许编辑");
  return updateCostAttributionDraft(projectId, confirmationId, payload);
}

async function resubmitCostAttributionWithCapability(
  projectId: string,
  confirmationId: string,
  payload: Parameters<typeof resubmitCostAttribution>[2]
) {
  const capability = await fetchCostAttributions(projectId);
  const target = capability.confirmations.find((item) => item.id === confirmationId);
  const operationAllowed = Boolean(target?.canResubmit);
  if (!operationAllowed) throw new Error("当前成本归属草稿状态或岗位不允许重新提交");
  return resubmitCostAttribution(projectId, confirmationId, payload);
}

async function abandonCostAttributionWithCapability(
  projectId: string,
  confirmationId: string,
  payload: Parameters<typeof abandonCostAttribution>[2]
) {
  const capability = await fetchCostAttributions(projectId);
  const target = capability.confirmations.find((item) => item.id === confirmationId);
  const operationAllowed = Boolean(target?.canAbandon);
  if (!operationAllowed) throw new Error("当前成本归属草稿状态或岗位不允许放弃");
  return abandonCostAttribution(projectId, confirmationId, payload);
}

async function handleConfirmWithdraw(reason: string) {
  const row = withdrawTarget.value;
  if (!row || !props.projectId || actionBusy.value) return;
  withdrawError.value = "";
  actionBusy.value = true;
  try {
    const updated = await withdrawCostAttributionWithCapability(props.projectId, row.id, {
      revision: row.revision,
      ...(reason ? { reason } : {})
    });
    withdrawVisible.value = false;
    withdrawTarget.value = null;
    await refreshCostAttributions(updated);
    await toastSuccess("成本归属确认已撤回至草稿，可修改后重新提交或放弃");
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回成本归属确认失败");
  } finally {
    actionBusy.value = false;
  }
}

async function openEditDraftDialog(row: CostAttributionConfirmation) {
  draftError.value = "";
  draftTarget.value = row;
  draftForm.companyEntityId = row.companyEntityId;
  draftForm.reason = row.reason;
  draftDialogVisible.value = true;
  if (props.projectId && participatingCompanies.value.length === 0) {
    try {
      const profile = await fetchProjectOperatingProfile(props.projectId);
      participatingCompanies.value = profile.participatingCompanies ?? [];
    } catch {
      // Keep current company fallback option if profile read is unavailable.
    }
  }
}

async function handleSaveDraft() {
  const row = draftTarget.value;
  if (!row || !props.projectId || actionBusy.value) return;
  const companyEntityId = draftForm.companyEntityId.trim();
  const reason = draftForm.reason.trim();
  if (!companyEntityId) {
    draftError.value = "请选择成本承担公司";
    return;
  }
  if (!reason) {
    draftError.value = "请填写归属确认原因";
    return;
  }
  draftError.value = "";
  actionBusy.value = true;
  try {
    const updated = await updateCostAttributionDraftWithCapability(props.projectId, row.id, {
      companyEntityId,
      reason,
      revision: row.revision
    });
    draftDialogVisible.value = false;
    draftTarget.value = null;
    await refreshCostAttributions(updated);
    await toastSuccess("成本归属草稿已保存");
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "保存成本归属草稿失败");
  } finally {
    actionBusy.value = false;
  }
}

async function handleSaveAndResubmit() {
  const row = draftTarget.value;
  if (!row || !props.projectId || actionBusy.value) return;
  const companyEntityId = draftForm.companyEntityId.trim();
  const reason = draftForm.reason.trim();
  if (!companyEntityId) {
    draftError.value = "请选择成本承担公司";
    return;
  }
  if (!reason) {
    draftError.value = "请填写归属确认原因";
    return;
  }
  draftError.value = "";
  actionBusy.value = true;
  try {
    const updated = await resubmitCostAttributionWithCapability(props.projectId, row.id, {
      companyEntityId,
      reason,
      revision: row.revision
    });
    draftDialogVisible.value = false;
    draftTarget.value = null;
    await refreshCostAttributions(updated);
    await toastSuccess("成本归属确认已重新提交财务复核");
  } catch (failure) {
    draftError.value = formatUnknownApiError(failure, "重新提交成本归属确认失败");
  } finally {
    actionBusy.value = false;
  }
}

async function handleDirectResubmit(row: CostAttributionConfirmation) {
  if (!props.projectId || actionBusy.value) return;
  localError.value = "";
  actionBusy.value = true;
  try {
    const updated = await resubmitCostAttributionWithCapability(props.projectId, row.id, {
      revision: row.revision
    });
    await refreshCostAttributions(updated);
    await toastSuccess("成本归属确认已重新提交财务复核");
  } catch (failure) {
    const message = formatUnknownApiError(failure, "重新提交成本归属确认失败");
    localError.value = message;
    await toastError(message);
  } finally {
    actionBusy.value = false;
  }
}

async function handleAbandonDraft(row: CostAttributionConfirmation) {
  if (!props.projectId || actionBusy.value) return;
  localError.value = "";
  actionBusy.value = true;
  try {
    const updated = await abandonCostAttributionWithCapability(props.projectId, row.id, {
      revision: row.revision
    });
    await refreshCostAttributions(updated);
    await toastSuccess("成本归属草稿已放弃");
  } catch (failure) {
    const message = formatUnknownApiError(failure, "放弃成本归属草稿失败");
    localError.value = message;
    await toastError(message);
  } finally {
    actionBusy.value = false;
  }
}
</script>

<template>
  <section class="cost-attribution-panel">
    <div class="cost-attribution-panel__head">
      <h2>公共现金成本待归属</h2>
      <p
        v-if="needsReview"
        class="cost-attribution-panel__hint"
      >
        已确认的归属记录仍保留。后续退款或费用更正涉及的承担金额待核对。
      </p>
    </div>

    <t-alert
      v-if="effectiveError"
      theme="error"
      title="公共现金成本归属提示"
      :message="effectiveError"
    />

    <p
      v-if="(effectiveCostAttribution?.candidates ?? []).length === 0"
      class="cost-attribution-panel__hint"
    >
      当前没有待归属的公共现金成本。
    </p>

    <div
      v-else-if="!isCompact"
      class="jg-table-region"
    >
      <JgLedgerTable
        row-key="_rowKey"
        size="small"
        :preferences="candidateTablePrefs"
        :data="sortedCandidateRows"
        @sort-change="handleCandidateSortChange"
        @reset-preferences="handleResetCandidatePreferences"
      >
        <template #sourceBusinessCode="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row._target"
            :label="row.sourceBusinessCode || '—'"
            mono
          />
        </template>
        <template #occurredAt="{ row }">
          {{ formatOperatingDate(row.occurredAt) }}
        </template>
        <template #amountCents="{ row }">
          <span class="jg-money">{{ formatOperatingCents(row.amountCents) }}</span>
        </template>
        <template #description="{ row }">
          <JgLedgerSummaryCell :text="row.description ?? '公共现金支出'" />
        </template>
        <template #status="{ row }">
          <div
            class="cost-attribution-panel__status-cell"
            :data-deep-link-id="row.activeConfirmationId || undefined"
            :data-deep-link-focus="normalizedFocusRecordId && row.activeConfirmationId === normalizedFocusRecordId ? 'true' : undefined"
          >
            <t-tag
              size="small"
              variant="light"
              :theme="candidateStatusTheme(row)"
            >
              {{ candidateStatusLabel(row) }}
            </t-tag>
            <JgStatusTag
              v-if="normalizedFocusRecordId && row.activeConfirmationId === normalizedFocusRecordId"
              label="当前定位"
              tone="primary"
              size="small"
              :dot="false"
            />
          </div>
        </template>
        <template #actions="{ row }">
          <div class="cost-attribution-panel__actions">
            <slot
              name="candidate-actions"
              :candidate="row._raw"
            />
          </div>
        </template>
      </JgLedgerTable>
    </div>
    <div
      v-else
      class="cost-attribution-panel__mobile"
    >
      <article
        v-for="row in sortedCandidateRows"
        :key="row._rowKey"
        class="cost-attribution-panel__card"
        :data-deep-link-id="row.activeConfirmationId || undefined"
        :data-deep-link-focus="normalizedFocusRecordId && row.activeConfirmationId === normalizedFocusRecordId ? 'true' : undefined"
      >
        <div class="cost-attribution-panel__card-head">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row._target"
            :label="row.sourceBusinessCode || '—'"
            mono
          />
          <t-space size="small" align="center">
            <t-tag
              size="small"
              variant="light"
              :theme="candidateStatusTheme(row)"
            >
              {{ candidateStatusLabel(row) }}
            </t-tag>
            <JgStatusTag
              v-if="normalizedFocusRecordId && row.activeConfirmationId === normalizedFocusRecordId"
              label="当前定位"
              tone="primary"
              size="small"
              :dot="false"
            />
          </t-space>
        </div>
        <div class="cost-attribution-panel__card-meta">
          <span>{{ formatOperatingDate(row.occurredAt) }}</span>
          <strong class="jg-money">{{ formatOperatingCents(row.amountCents) }}</strong>
        </div>
        <p class="cost-attribution-panel__card-sub">
          {{ row.description ?? "公共现金支出" }}
        </p>
        <div class="cost-attribution-panel__actions">
          <slot
            name="candidate-actions"
            :candidate="row._raw"
          />
        </div>
      </article>
    </div>

    <div
      v-if="(effectiveCostAttribution?.confirmations ?? []).length > 0"
      class="cost-attribution-panel__confirmations"
    >
      <h3>归属确认记录</h3>
      <div
        v-if="!isCompact"
        class="jg-table-region"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="confirmationTablePrefs"
          :data="sortedConfirmationRows"
          @sort-change="handleConfirmationSortChange"
          @reset-preferences="handleResetConfirmationPreferences"
        >
          <template #factCode="{ row }">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row._target"
              :label="row.factCode || '—'"
              mono
            />
          </template>
          <template #attributedAmountCents="{ row }">
            <span class="jg-money">{{ row.attributedAmountCents ? formatOperatingCents(row.attributedAmountCents) : "—" }}</span>
          </template>
          <template #statusLabel="{ row }">
            <div
              class="cost-attribution-panel__status-cell"
              :data-deep-link-id="row.id"
              :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
            >
              <t-tag
                size="small"
                variant="light"
                :theme="confirmationStatusTheme(row.status)"
              >
                {{ row.statusLabel }}
              </t-tag>
              <JgStatusTag
                v-if="normalizedFocusRecordId === row.id"
                label="当前定位"
                tone="primary"
                size="small"
                :dot="false"
              />
              <t-button
                v-if="canWithdrawRow(row)"
                variant="text"
                theme="warning"
                size="small"
                :disabled="actionBusy"
                @click="openWithdrawDialog(row)"
              >
                撤回
              </t-button>
              <t-button
                v-if="canEditDraftRow(row)"
                variant="text"
                theme="primary"
                size="small"
                :disabled="actionBusy"
                @click="openEditDraftDialog(row)"
              >
                编辑草稿
              </t-button>
              <t-button
                v-if="canResubmitRow(row)"
                variant="text"
                theme="primary"
                size="small"
                :disabled="actionBusy"
                @click="handleDirectResubmit(row)"
              >
                重新提交
              </t-button>
              <t-popconfirm
                v-if="canAbandonRow(row)"
                theme="warning"
                content="确认放弃此成本归属草稿？放弃后记录将不再进入复核。"
                @confirm="handleAbandonDraft(row)"
              >
                <t-button
                  variant="text"
                  theme="danger"
                  size="small"
                  :disabled="actionBusy"
                >
                  放弃
                </t-button>
              </t-popconfirm>
              <slot
                name="confirmation-status-actions"
                :row="row"
              />
            </div>
          </template>
          <template #reason="{ row }">
            <JgLedgerSummaryCell :text="row.reason" />
          </template>
          <template #reviewReason="{ row }">
            <JgLedgerSummaryCell :text="row.reviewReason" />
          </template>
          <template #requestedAt="{ row }">
            {{ formatOperatingDate(row.requestedAt) }}
          </template>
        </JgLedgerTable>
      </div>
      <div
        v-else
        class="cost-attribution-panel__mobile"
      >
        <article
          v-for="row in sortedConfirmationRows"
          :key="row.id"
          class="cost-attribution-panel__card"
          :data-deep-link-id="row.id"
          :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
        >
          <div class="cost-attribution-panel__card-head">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row._target"
              :label="row.factCode || '—'"
              mono
            />
            <t-space size="small" align="center">
              <t-tag
                size="small"
                variant="light"
                :theme="confirmationStatusTheme(row.status)"
              >
                {{ row.statusLabel }}
              </t-tag>
              <JgStatusTag
                v-if="normalizedFocusRecordId === row.id"
                label="当前定位"
                tone="primary"
                size="small"
                :dot="false"
              />
            </t-space>
          </div>
          <div class="cost-attribution-panel__card-meta">
            <span>{{ formatOperatingDate(row.requestedAt) }}</span>
            <strong class="jg-money">{{ row.attributedAmountCents ? formatOperatingCents(row.attributedAmountCents) : "—" }}</strong>
          </div>
          <p
            v-if="row.reason"
            class="cost-attribution-panel__card-sub"
          >
            归属原因：{{ row.reason }}
          </p>
          <p
            v-if="row.reviewReason"
            class="cost-attribution-panel__card-sub"
          >
            复核说明：{{ row.reviewReason }}
          </p>
          <div class="cost-attribution-panel__status-cell">
            <t-button
              v-if="canWithdrawRow(row)"
              variant="outline"
              theme="warning"
              size="small"
              :disabled="actionBusy"
              @click="openWithdrawDialog(row)"
            >
              撤回
            </t-button>
            <t-button
              v-if="canEditDraftRow(row)"
              variant="outline"
              theme="primary"
              size="small"
              :disabled="actionBusy"
              @click="openEditDraftDialog(row)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="canResubmitRow(row)"
              theme="primary"
              size="small"
              :disabled="actionBusy"
              @click="handleDirectResubmit(row)"
            >
              重新提交
            </t-button>
            <t-popconfirm
              v-if="canAbandonRow(row)"
              theme="warning"
              content="确认放弃此成本归属草稿？放弃后记录将不再进入复核。"
              @confirm="handleAbandonDraft(row)"
            >
              <t-button
                variant="outline"
                theme="danger"
                size="small"
                :disabled="actionBusy"
              >
                放弃
              </t-button>
            </t-popconfirm>
            <slot
              name="confirmation-status-actions"
              :row="row"
            />
          </div>
        </article>
      </div>
    </div>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      title="撤回成本归属确认"
      :facts="withdrawFacts"
      extra-hint="撤回后记录将落回草稿态，可修改承担公司或归属原因后重新提交，或直接放弃。"
      :loading="actionBusy"
      :error="withdrawError"
      confirm-text="确认撤回"
      cancel-text="暂不撤回"
      @confirm="handleConfirmWithdraw"
      @cancel="withdrawError = ''"
    />

    <t-dialog
      v-model:visible="draftDialogVisible"
      attach="body"
      header="编辑成本归属草稿"
      width="min(520px, 94vw)"
      placement="center"
      :close-btn="!actionBusy"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="!actionBusy"
    >
      <div class="cost-attribution-panel__draft-form">
        <t-alert
          v-if="draftError"
          theme="error"
          :message="draftError"
        />
        <t-form label-align="top">
          <t-form-item
            label="成本承担公司"
            required-mark
          >
            <t-select
              v-model="draftForm.companyEntityId"
              :options="draftCompanyOptions"
              :disabled="actionBusy"
              placeholder="请选择成本承担公司"
            />
          </t-form-item>
          <t-form-item
            label="归属确认原因"
            required-mark
          >
            <t-textarea
              v-model="draftForm.reason"
              :maxlength="500"
              :disabled="actionBusy"
              :autosize="{ minRows: 3, maxRows: 5 }"
              placeholder="请填写归属确认原因"
            />
          </t-form-item>
        </t-form>
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="actionBusy"
          @click="draftDialogVisible = false"
        >
          取消
        </t-button>
        <t-button
          variant="outline"
          theme="primary"
          :loading="actionBusy"
          :disabled="actionBusy"
          @click="handleSaveDraft"
        >
          保存草稿
        </t-button>
        <t-button
          theme="primary"
          :loading="actionBusy"
          :disabled="actionBusy"
          @click="handleSaveAndResubmit"
        >
          保存并重新提交
        </t-button>
      </template>
    </t-dialog>
  </section>
</template>

<style scoped>
.cost-attribution-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md-plus);
  background: var(--jg-color-bg-surface);
}

.cost-attribution-panel__head {
  display: grid;
  gap: var(--jg-space-xs);
}

.cost-attribution-panel h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.cost-attribution-panel h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
}

.cost-attribution-panel__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.cost-attribution-panel__confirmations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-sm);
}

.cost-attribution-panel__actions,
.cost-attribution-panel__status-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.cost-attribution-panel__draft-form {
  display: grid;
  gap: var(--jg-space-md);
}

.cost-attribution-panel__mobile {
  display: grid;
  gap: var(--jg-space-sm);
}

.cost-attribution-panel__card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}

.cost-attribution-panel__card-head,
.cost-attribution-panel__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.cost-attribution-panel__card-meta span,
.cost-attribution-panel__card-sub {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}
</style>
