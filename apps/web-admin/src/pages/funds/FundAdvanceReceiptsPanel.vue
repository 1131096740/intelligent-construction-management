<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { LOAN_LEDGER_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../auth/auth.store";
import { useRouter } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import type { FundAccount } from "../../api/fund-account.api";
import {
  cancelFundAdvance,
  fetchFundAdvanceDetail,
  fetchFundAdvances,
  resubmitFundAdvance,
  withdrawFundAdvance,
  type FundAdvanceRecord,
  type FundReceiptEvidenceFile,
  type FundReceiptOpeningTreatment,
  type FundReceiptStatus
} from "../../api/fund-account-advance.api";
import { formatUnknownApiError } from "../../api/error-message";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastSuccess } from "../../lib/feedback-toast";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";
import {
  compareIsoTimestamp,
  compareYuanText,
  parseTableSortContext,
  resolveNextDefaultDescSort,
  resolveOptionalAuthUserId
} from "./fund-table-sort.helpers";

const props = defineProps<{
  accounts: FundAccount[];
  projects: Array<{ id: string; name: string }>;
  initialProjectId?: string;
  canOperate?: boolean;
}>();

const router = useRouter();
const isCompact = useCompactViewport();

const loading = ref(false);
const error = ref("");
const records = ref<FundAdvanceRecord[]>([]);
const previewDialogVisible = ref(false);
const previewRecord = ref<FundAdvanceRecord | null>(null);
const expandedEvidenceIds = ref<Record<string, boolean>>({});
const rowActionBusyId = ref<string | null>(null);

const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<FundAdvanceRecord | null>(null);
const withdrawSubmitting = ref(false);
const withdrawError = ref("");

const cancelDialogVisible = ref(false);
const cancelTarget = ref<FundAdvanceRecord | null>(null);
const cancelReason = ref("");
const cancelSubmitting = ref(false);
const cancelError = ref("");

const filters = reactive({
  scopeKey: "",
  projectId: props.initialProjectId?.trim() ?? "",
  status: "" as FundReceiptStatus | "",
  openingTreatment: "" as FundReceiptOpeningTreatment | "",
  includeReversed: true
});

watch(
  () => props.initialProjectId,
  (nextProjectId) => {
    const normalized = nextProjectId?.trim() ?? "";
    if (normalized !== filters.projectId) {
      filters.projectId = normalized;
    }
  }
);

const canCreateAdvance = computed(() =>
  props.accounts.some(account => account.canRegisterAdvance)
);

const pendingCount = computed(() =>
  records.value.filter(row => row.status === "pending_review").length
);

const accountOptions = computed(() => [
  { label: "全部资金账户", value: "" },
  ...props.accounts.map(account => ({ label: account.name, value: account.scopeKey }))
]);

const projectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...props.projects.map(project => ({ label: project.name, value: project.id }))
]);

const STATUS_LABELS: Record<FundReceiptStatus, string> = {
  draft: "草稿",
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销",
  cancelled: "已放弃"
};

function statusLabelText(row: FundAdvanceRecord): string {
  return row.statusLabel || STATUS_LABELS[row.status] || row.status;
}

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "待财务主管复核", value: "pending_review" },
  { label: "已退回待修改", value: "returned" },
  { label: "已生效", value: "confirmed" },
  { label: "已冲销", value: "reversed" },
  { label: "已放弃", value: "cancelled" }
];

const treatmentOptions = [
  { label: "全部口径", value: "" },
  { label: "已含当前核对余额（不动余额）", value: "included_in_opening" },
  { label: "核对后实收（增加余额）", value: "post_opening_add" }
];

const DEFAULT_ADVANCE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const ADVANCE_COLUMNS: JgLedgerColumnDefinition<FundAdvanceRecord>[] = [
  { key: "code", label: "单号 / 到账日期", required: true, defaultWidth: 170, cellRole: "code", sortable: true },
  { key: "account", label: "收款账户 / 项目", defaultWidth: 210, cellRole: "full-name" },
  { key: "contributor", label: "出资方", defaultWidth: 165, cellRole: "full-name" },
  { key: "summary", label: "事由 / 备注", defaultWidth: 240, cellRole: "summary" },
  { key: "amount", label: "原额 / 剩余待还", defaultWidth: 165, cellRole: "money", align: "right", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "status", label: "状态与口径", defaultWidth: 175, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 195, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<FundAdvanceRecord>({
  pageId: "fund-advance-receipts",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: ADVANCE_COLUMNS,
  defaultSort: DEFAULT_ADVANCE_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_ADVANCE_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_ADVANCE_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_ADVANCE_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_ADVANCE_SORT };
}

function detailPath(id: string) {
  return `/资金账户/垫资借款/${encodeURIComponent(id)}`;
}

function handlerText(row: FundAdvanceRecord) {
  return row.handlerName?.trim() || row.createdByName?.trim() || "—";
}

function summaryText(row: FundAdvanceRecord) {
  return row.summary?.trim() || row.note?.trim() || "—";
}

const sortedRecords = computed(() => {
  const activeSort = tablePrefs.sort.value ?? DEFAULT_ADVANCE_SORT;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...records.value].sort((left, right) => {
    if (activeSort.key === "amount") {
      return compareYuanText(left.amountYuan, right.amountYuan) * factor;
    }
    if (activeSort.key === "code") {
      return (left.receivedOn || "").localeCompare(right.receivedOn || "") * factor
        || (left.code || "").localeCompare(right.code || "") * factor;
    }
    return compareIsoTimestamp(left.createdAt, right.createdAt) * factor;
  });
});

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_ADVANCE_SORT };
});

function statusTheme(status: FundReceiptStatus): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "confirmed") return "success";
  if (status === "pending_review") return "warning";
  if (status === "returned" || status === "reversed") return "danger";
  return "default";
}

async function downloadAdvanceEvidenceWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该凭证附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function downloadFile(file: FundReceiptEvidenceFile) {
  error.value = "";
  try {
    await downloadAdvanceEvidenceWithCapability(file.id, {});
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "凭证下载失败");
  }
}

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadFundEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);

function toEvidenceGalleryItems(record: FundAdvanceRecord): InlineFileGalleryItem[] {
  const file = record.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadFundEvidence.value;
  return [
    {
      id: `advance-evidence-${record.id}-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload,
      disabledReason: canDownload ? undefined : "当前岗位无权预览或下载该凭证",
      onDownload: canDownload ? () => downloadFile(file) : undefined
    }
  ];
}

const previewGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  previewRecord.value ? toEvidenceGalleryItems(previewRecord.value) : []
);

function openEvidencePreview(record: FundAdvanceRecord) {
  if (!record.evidenceFile) return;
  previewRecord.value = record;
  previewDialogVisible.value = true;
}

function toggleMobileEvidence(recordId: string) {
  expandedEvidenceIds.value = {
    ...expandedEvidenceIds.value,
    [recordId]: !expandedEvidenceIds.value[recordId]
  };
}

async function load() {
  loading.value = true;
  error.value = "";
  expandedEvidenceIds.value = {};
  try {
    const res = await fetchFundAdvances({
      scopeKey: filters.scopeKey || undefined,
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      openingTreatment: filters.openingTreatment || undefined,
      includeReversed: filters.includeReversed
    });
    records.value = res.items;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "垫资与借款列表读取失败");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  void router.push("/资金账户/垫资借款/新建");
}

function openDetail(id: string) {
  void router.push(`/资金账户/垫资借款/${encodeURIComponent(id)}`);
}

function openResubmit(id: string) {
  void router.push(`/资金账户/垫资借款/${encodeURIComponent(id)}/修改`);
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTarget.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "收款账户", value: row.accountName },
    { label: "实际出资方", value: row.contributorNameSnapshot || "出资方待核对" },
    { label: "借入本金金额", value: formatLedgerMoney(row.amountYuan), emphasis: true },
    { label: "实际到账日期", value: row.receivedOn }
  ];
});

function openWithdrawDialog(row: FundAdvanceRecord) {
  withdrawTarget.value = row;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

async function withdrawFundAdvanceWithCapability(
  id: string,
  payload: Parameters<typeof withdrawFundAdvance>[1]
) {
  const capability = await fetchFundAdvanceDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawFundAdvance(id, payload);
}

async function resubmitFundAdvanceWithCapability(
  id: string,
  payload: Parameters<typeof resubmitFundAdvance>[1]
) {
  const capability = await fetchFundAdvanceDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitFundAdvance(id, payload);
}

async function cancelFundAdvanceWithCapability(
  id: string,
  payload: Parameters<typeof cancelFundAdvance>[1]
) {
  const capability = await fetchFundAdvanceDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelFundAdvance(id, payload);
}

async function confirmWithdraw(reason: string) {
  const target = withdrawTarget.value;
  if (!target) return;
  withdrawSubmitting.value = true;
  withdrawError.value = "";
  try {
    await withdrawFundAdvanceWithCapability(target.id, {
      expectedRevision: target.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/fund-account-advance-receipts/${target.id}/withdraw`);
    toastSuccess("已撤回至草稿，可继续编辑、重新提交或放弃");
    await load();
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败，请刷新后重试");
  } finally {
    withdrawSubmitting.value = false;
  }
}

async function resubmitDraftRow(row: FundAdvanceRecord) {
  rowActionBusyId.value = row.id;
  error.value = "";
  try {
    await resubmitFundAdvanceWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: "included_in_opening",
      contributorKind: row.contributorKind,
      contributorId: ["company", "construction_enterprise"].includes(row.contributorKind) ? row.contributorId : null,
      contributorName: ["person", "other"].includes(row.contributorKind) ? row.contributorNameSnapshot : null,
      projectId: row.projectId,
      amountYuan: row.amountYuan,
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFile?.id ?? null,
      note: row.note
    });
    broadcastWorkItemsMutated(auth.user?.id, `/fund-account-advance-receipts/${row.id}/resubmit`);
    toastSuccess("已重新提交财务主管复核");
    await load();
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "重新提交失败，请先点击编辑草稿核对内容");
  } finally {
    rowActionBusyId.value = null;
  }
}

function openCancelDialog(row: FundAdvanceRecord) {
  cancelTarget.value = row;
  cancelReason.value = "";
  cancelError.value = "";
  cancelDialogVisible.value = true;
}

async function confirmCancel() {
  const target = cancelTarget.value;
  if (!target) return;
  cancelSubmitting.value = true;
  cancelError.value = "";
  try {
    const trimmed = cancelReason.value.trim();
    await cancelFundAdvanceWithCapability(target.id, {
      expectedRevision: target.revision,
      ...(trimmed ? { cancelReason: trimmed } : {})
    });
    cancelDialogVisible.value = false;
    cancelTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/fund-account-advance-receipts/${target.id}/cancel`);
    toastSuccess("已放弃该草稿");
    await load();
  } catch (failure) {
    cancelError.value = formatUnknownApiError(failure, "放弃草稿失败，请刷新后重试");
  } finally {
    cancelSubmitting.value = false;
  }
}

function resumeDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath("fund_advance", draft.id));
}

watch(
  () => [filters.scopeKey, filters.projectId, filters.status, filters.openingTreatment, filters.includeReversed],
  () => {
    void load();
  }
);

onMounted(load);
</script>

<template>
  <section
    class="fund-receipt-panel"
    aria-label="垫资与借款记录"
  >
    <p class="fund-receipt-panel__sub">
      垫资与借款（含历史收款补录）：支持核对日后实时入账与历史已含期初垫资补录；未填完的单据可保存至草稿箱稍后继续。
    </p>

    <t-alert
      v-if="props.canOperate && !canCreateAdvance"
      theme="info"
      message="当前账户尚未完成期初余额登记与核验，请先在「账户总览与期初」完成核验后，再新建垫资与借款。"
    />

    <JgFormDraftListPanel
      v-if="canCreateAdvance"
      form-key="fund_advance"
      title="我的垫资与借款草稿"
      @resume="resumeDraft"
    />
    <div class="fund-receipt-panel__toolbar">
      <div class="fund-receipt-panel__filters">
        <t-select
          v-model="filters.scopeKey"
          :options="accountOptions"
          placeholder="收款账户"
          aria-label="按收款账户筛选"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.projectId"
          :options="projectOptions"
          filterable
          placeholder="关联项目"
          aria-label="按关联项目筛选"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          placeholder="单据状态"
          aria-label="按单据状态筛选"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.openingTreatment"
          :options="treatmentOptions"
          placeholder="余额口径"
          aria-label="按余额口径筛选"
          class="fund-receipt-panel__filter"
        />
        <t-checkbox v-model="filters.includeReversed">
          含已冲销
        </t-checkbox>
      </div>
      <div class="fund-receipt-panel__actions">
        <t-tag
          v-if="pendingCount > 0"
          theme="warning"
          variant="light"
          size="small"
        >
          待复核 {{ pendingCount }}
        </t-tag>
        <t-button
          v-if="canCreateAdvance"
          theme="primary"
          size="small"
          @click="openCreate"
        >
          登记项目垫资（含历史收款补录）
        </t-button>
        <t-tooltip
          v-else-if="props.canOperate"
          content="请先在「账户总览与期初」完成账户期初余额登记并核验后，再新建垫资与借款"
        >
          <span tabindex="0">
            <t-button
              theme="primary"
              size="small"
              disabled
            >
              登记项目垫资（含历史收款补录）
            </t-button>
          </span>
        </t-tooltip>
      </div>
    </div>

    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />

    <t-empty
      v-if="!loading && records.length === 0"
      description="当前筛选条件下暂无垫资与借款记录。"
    />

    <JgLedgerTable
      v-else-if="!isCompact"
      row-key="id"
      scroll-mode="viewport"
      :data="sortedRecords"
      :preferences="tablePrefs"
      :loading="loading"
      size="medium"
      bordered
      hover
      @sort-change="handleSortChange"
      @reset-preferences="handleResetPreferences"
    >
      <template #toolbar-left>
        <span class="fund-receipt-panel__sub">共 {{ sortedRecords.length }} 条垫资与借款记录</span>
      </template>
      <template #code="{ row }">
        <div class="fund-receipt-panel__cell">
          <JgBusinessRecordLink
            :to="detailPath(row.id)"
            :label="row.code"
            mono
            :new-tab="false"
          />
          <span class="fund-receipt-panel__sub jg-mono-code">{{ row.receivedOn }}</span>
        </div>
      </template>
      <template #account="{ row }">
        <div class="fund-receipt-panel__cell">
          <strong>{{ row.accountName }}</strong>
          <span class="fund-receipt-panel__sub">{{ row.project?.name || '公司日常 / 未指定项目' }}</span>
        </div>
      </template>
      <template #contributor="{ row }">
        <div class="fund-receipt-panel__cell">
          <span>{{ row.contributorNameSnapshot || '出资方待核对' }}</span>
          <t-tag
            v-if="row.isCompanyOwned"
            theme="primary"
            variant="light"
            size="small"
          >
            公司自有本金
          </t-tag>
        </div>
      </template>
      <template #summary="{ row }">
        <JgLedgerSummaryCell :text="summaryText(row)" />
      </template>
      <template #amount="{ row }">
        <div class="fund-receipt-panel__cell fund-receipt-panel__cell--right">
          <strong class="jg-money">{{ formatLedgerMoney(row.amountYuan) }}</strong>
          <span class="fund-receipt-panel__sub">待还 {{ formatLedgerMoney(row.remainingPrincipalYuan) }}</span>
        </div>
      </template>
      <template #handlerName="{ row }">
        <span>{{ handlerText(row) }}</span>
      </template>
      <template #status="{ row }">
        <div class="fund-receipt-panel__tags">
          <t-tag
            :theme="statusTheme(row.status)"
            variant="light"
            size="small"
          >
            {{ statusLabelText(row) }}
          </t-tag>
          <t-tag
            :theme="row.openingTreatment === 'included_in_opening' ? 'default' : 'primary'"
            variant="outline"
            size="small"
          >
            {{ row.openingTreatment === 'included_in_opening' ? '已含期初' : '核对后实收' }}
          </t-tag>
        </div>
      </template>
      <template #createdAt="{ row }">
        <span class="jg-mono-code">{{ formatBeijingDateTime(row.createdAt) }}</span>
      </template>
      <template #actions="{ row }">
        <div class="fund-receipt-panel__row-actions">
          <t-button
            variant="text"
            theme="primary"
            size="small"
            @click="openDetail(row.id)"
          >
            {{ row.canConfirm ? '去复核' : '详情' }}
          </t-button>
          <t-button
            v-if="row.canWithdraw"
            variant="text"
            theme="warning"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openWithdrawDialog(row)"
          >
            撤回
          </t-button>
          <t-button
            v-if="row.canEditDraft"
            variant="text"
            theme="primary"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openResubmit(row.id)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canResubmit"
            variant="text"
            theme="primary"
            size="small"
            :loading="rowActionBusyId === row.id"
            @click="resubmitDraftRow(row)"
          >
            重新提交
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canCancel"
            variant="text"
            theme="danger"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openCancelDialog(row)"
          >
            放弃
          </t-button>
          <t-button
            v-if="row.status !== 'draft' && row.canResubmit"
            variant="text"
            theme="warning"
            size="small"
            @click="openResubmit(row.id)"
          >
            修改重提
          </t-button>
          <t-button
            v-if="row.evidenceFile"
            variant="text"
            size="small"
            @click="openEvidencePreview(row)"
          >
            预览附件
          </t-button>
        </div>
      </template>
    </JgLedgerTable>

    <div
      v-else
      class="fund-receipt-panel__mobile"
    >
      <article
        v-for="row in sortedRecords"
        :key="row.id"
        class="fund-receipt-panel__card"
      >
        <header class="fund-receipt-panel__card-head">
          <JgBusinessRecordLink
            :to="detailPath(row.id)"
            :label="row.code"
            mono
            :new-tab="false"
          />
          <t-tag
            :theme="statusTheme(row.status)"
            variant="light"
            size="small"
          >
            {{ statusLabelText(row) }}
          </t-tag>
        </header>
        <div class="fund-receipt-panel__card-meta">
          <span>{{ row.accountName }} · {{ row.receivedOn }}</span>
          <strong class="jg-money">{{ formatLedgerMoney(row.amountYuan) }}</strong>
        </div>
        <p class="fund-receipt-panel__sub">
          出资方：{{ row.contributorNameSnapshot || '出资方待核对' }} · 待还 {{ formatLedgerMoney(row.remainingPrincipalYuan) }} · {{ row.openingTreatment === 'included_in_opening' ? '已含期初（不动余额）' : '核对后实收' }}
        </p>
        <p class="fund-receipt-panel__sub">
          经办人：{{ handlerText(row) }} · 提交时间：{{ formatBeijingDateTime(row.createdAt) }}{{ summaryText(row) !== '—' ? ` · 备注：${summaryText(row)}` : '' }}
        </p>
        <div class="fund-receipt-panel__row-actions">
          <t-button
            variant="outline"
            size="small"
            @click="openDetail(row.id)"
          >
            {{ row.canConfirm ? '去复核' : '查看详情' }}
          </t-button>
          <t-button
            v-if="row.canWithdraw"
            theme="warning"
            variant="outline"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openWithdrawDialog(row)"
          >
            撤回
          </t-button>
          <t-button
            v-if="row.canEditDraft"
            theme="primary"
            variant="outline"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openResubmit(row.id)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canResubmit"
            theme="primary"
            size="small"
            :loading="rowActionBusyId === row.id"
            @click="resubmitDraftRow(row)"
          >
            重新提交
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canCancel"
            theme="danger"
            variant="outline"
            size="small"
            :disabled="rowActionBusyId === row.id"
            @click="openCancelDialog(row)"
          >
            放弃
          </t-button>
          <t-button
            v-if="row.status !== 'draft' && row.canResubmit"
            theme="warning"
            variant="outline"
            size="small"
            @click="openResubmit(row.id)"
          >
            修改重提
          </t-button>
          <t-button
            v-if="row.evidenceFile"
            variant="text"
            size="small"
            @click="toggleMobileEvidence(row.id)"
          >
            {{ expandedEvidenceIds[row.id] ? '收起凭证' : '预览凭证' }}
          </t-button>
        </div>
        <div
          v-if="row.evidenceFile && expandedEvidenceIds[row.id]"
          class="fund-receipt-panel__card-gallery"
        >
          <JgInlineFileGallery
            :items="toEvidenceGalleryItems(row)"
            preview-reason="垫资与借款凭证在线预览"
            download-reason="垫资与借款凭证下载"
          />
        </div>
      </article>
    </div>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialogVisible"
      title="确认撤回垫资/借款复核"
      :facts="withdrawFacts"
      extra-hint="撤回后该单据将回到草稿状态，可继续编辑草稿、重新提交复核或放弃。"
      :loading="withdrawSubmitting"
      :error="withdrawError || null"
      @confirm="confirmWithdraw"
    />

    <t-dialog
      attach="body"
      v-model:visible="cancelDialogVisible"
      header="放弃垫资/借款草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: cancelSubmitting }"
      @confirm="confirmCancel"
    >
      <div class="fund-receipt-panel__dialog-body">
        <t-alert
          v-if="cancelError"
          theme="error"
          :message="cancelError"
        />
        <p>确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。</p>
        <t-textarea
          v-model="cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填，留空将自动记为「发起人放弃草稿」）"
        />
      </div>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="previewDialogVisible"
      :header="previewRecord ? `凭证附件预览 · ${previewRecord.code}` : '凭证附件预览'"
      width="min(800px, 94vw)"
      :footer="false"
      destroy-on-close
    >
      <JgInlineFileGallery
        v-if="previewDialogVisible && previewGalleryItems.length"
        :items="previewGalleryItems"
        preview-reason="垫资与借款凭证在线预览"
        download-reason="垫资与借款凭证下载"
      />
    </t-dialog>
  </section>
</template>

<style scoped>
.fund-receipt-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.fund-receipt-panel__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.fund-receipt-panel__filters,
.fund-receipt-panel__actions,
.fund-receipt-panel__tags,
.fund-receipt-panel__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fund-receipt-panel__filter {
  flex: 0 1 172px;
  width: 172px;
  max-width: 100%;
}

.fund-receipt-panel__cell {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.fund-receipt-panel__cell--right {
  align-items: flex-end;
}

.fund-receipt-panel__sub {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.fund-receipt-panel__mobile {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.fund-receipt-panel__card {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.fund-receipt-panel__card-head,
.fund-receipt-panel__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.fund-receipt-panel__card-gallery {
  margin-top: var(--jg-space-xs);
}

.fund-receipt-panel__dialog-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

@media (max-width: 767px) {
  .fund-receipt-panel__filter {
    flex: 1 1 100%;
    width: 100%;
  }
}
</style>
