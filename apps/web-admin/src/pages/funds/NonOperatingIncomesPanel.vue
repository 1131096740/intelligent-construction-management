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
import type {
  FundReceiptEvidenceFile,
  FundReceiptOpeningTreatment
} from "../../api/fund-account-advance.api";
import {
  cancelNonOperatingIncome,
  fetchNonOperatingIncomeDetail,
  fetchNonOperatingIncomes,
  NON_OPERATING_INCOME_CATEGORY_OPTIONS,
  resubmitNonOperatingIncome,
  withdrawNonOperatingIncome,
  type NonOperatingIncomeCategory,
  type NonOperatingIncomeRecord,
  type NonOperatingIncomeStatus
} from "../../api/non-operating-income.api";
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
  canOperate?: boolean;
}>();

const router = useRouter();
const isCompact = useCompactViewport();

const loading = ref(false);
const error = ref("");
const records = ref<NonOperatingIncomeRecord[]>([]);
const previewDialogVisible = ref(false);
const previewRecord = ref<NonOperatingIncomeRecord | null>(null);
const expandedEvidenceIds = ref<Record<string, boolean>>({});
const actionBusy = ref(false);

const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<NonOperatingIncomeRecord | null>(null);
const withdrawError = ref("");

const cancelDialogVisible = ref(false);
const cancelTarget = ref<NonOperatingIncomeRecord | null>(null);
const cancelReason = ref("");
const cancelError = ref("");

const filters = reactive({
  scopeKey: "",
  projectId: "",
  status: "" as NonOperatingIncomeStatus | "",
  openingTreatment: "" as FundReceiptOpeningTreatment | "",
  incomeCategory: "" as NonOperatingIncomeCategory | "",
  includeReversed: true
});

const canCreateIncome = computed(() =>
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
  { label: "全部归属", value: "" },
  { label: "公司日常", value: "company_daily" },
  ...props.projects.map(project => ({ label: project.name, value: project.id }))
]);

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

const categoryOptions = [
  { label: "全部分类", value: "" },
  ...NON_OPERATING_INCOME_CATEGORY_OPTIONS
];

const DEFAULT_INCOME_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const INCOME_COLUMNS: JgLedgerColumnDefinition<NonOperatingIncomeRecord>[] = [
  { key: "code", label: "单号 / 到账日期", required: true, defaultWidth: 170, cellRole: "code", sortable: true },
  { key: "account", label: "收款账户 / 归属", defaultWidth: 200, cellRole: "full-name" },
  { key: "category", label: "分类 / 付款方", defaultWidth: 190, cellRole: "full-name" },
  { key: "summary", label: "事由 / 备注", defaultWidth: 240, cellRole: "summary" },
  { key: "amount", label: "实收金额", defaultWidth: 145, cellRole: "money", align: "right", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "status", label: "状态与口径", defaultWidth: 175, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 195, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<NonOperatingIncomeRecord>({
  pageId: "non-operating-incomes",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: INCOME_COLUMNS,
  defaultSort: DEFAULT_INCOME_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_INCOME_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_INCOME_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_INCOME_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_INCOME_SORT };
}

function detailPath(id: string) {
  return `/资金账户/营业外收入/${encodeURIComponent(id)}`;
}

function handlerText(row: NonOperatingIncomeRecord) {
  return row.handlerName?.trim() || row.createdByName?.trim() || "—";
}

function summaryText(row: NonOperatingIncomeRecord) {
  return row.summary?.trim() || row.note?.trim() || "—";
}

const sortedRecords = computed(() => {
  const activeSort = tablePrefs.sort.value ?? DEFAULT_INCOME_SORT;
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
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_INCOME_SORT };
});

function statusTheme(status: NonOperatingIncomeStatus): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "confirmed") return "success";
  if (status === "pending_review") return "warning";
  if (status === "returned" || status === "reversed") return "danger";
  return "default";
}

function statusDisplayLabel(row: NonOperatingIncomeRecord): string {
  if (row.status === "draft") return row.statusLabel || "草稿";
  return row.statusLabel;
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTarget.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "收款账户", value: row.accountName },
    { label: "收入分类", value: row.incomeCategoryLabel },
    { label: "实收金额", value: formatLedgerMoney(row.amountYuan), emphasis: true }
  ];
});

function formatCentsToPlainYuan(amountCents: string, fallbackYuan: string): string {
  if (/^\d+$/u.test(amountCents)) {
    const cents = BigInt(amountCents);
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
  }
  return fallbackYuan;
}

function openWithdrawDialog(row: NonOperatingIncomeRecord) {
  withdrawTarget.value = row;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  withdrawDialogVisible.value = false;
  withdrawTarget.value = null;
  withdrawError.value = "";
}

async function withdrawNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof withdrawNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawNonOperatingIncome(id, payload);
}

async function resubmitNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof resubmitNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitNonOperatingIncome(id, payload);
}

async function cancelNonOperatingIncomeWithCapability(
  id: string,
  payload: Parameters<typeof cancelNonOperatingIncome>[1]
) {
  const capability = await fetchNonOperatingIncomeDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelNonOperatingIncome(id, payload);
}

async function submitWithdraw(reason: string) {
  const row = withdrawTarget.value;
  if (!row) return;
  actionBusy.value = true;
  withdrawError.value = "";
  try {
    await withdrawNonOperatingIncomeWithCapability(row.id, {
      expectedRevision: row.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${row.id}/withdraw`);
    toastSuccess("已撤回至草稿，可编辑后重新提交或放弃");
    await load();
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败");
  } finally {
    actionBusy.value = false;
  }
}

async function submitDraftResubmit(row: NonOperatingIncomeRecord) {
  actionBusy.value = true;
  error.value = "";
  try {
    await resubmitNonOperatingIncomeWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: row.openingTreatment,
      projectId: row.projectId,
      incomeCategory: row.incomeCategory,
      payerName: row.payerName,
      amountYuan: formatCentsToPlainYuan(row.amountCents, row.amountYuan),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFile?.id ?? null,
      note: row.note
    });
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${row.id}/resubmit`);
    toastSuccess("已重新提交财务主管复核");
    await load();
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "重新提交失败");
  } finally {
    actionBusy.value = false;
  }
}

function openCancelDialog(row: NonOperatingIncomeRecord) {
  cancelTarget.value = row;
  cancelReason.value = "";
  cancelError.value = "";
  cancelDialogVisible.value = true;
}

async function submitCancel() {
  const row = cancelTarget.value;
  if (!row) return;
  const trimmed = cancelReason.value.trim();
  if (row.status !== "draft" && !trimmed) {
    cancelError.value = "请填写放弃原因";
    return;
  }
  actionBusy.value = true;
  cancelError.value = "";
  try {
    await cancelNonOperatingIncomeWithCapability(row.id, {
      expectedRevision: row.revision,
      ...(trimmed ? { cancelReason: trimmed } : {})
    });
    cancelDialogVisible.value = false;
    cancelTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/non-operating-incomes/${row.id}/cancel`);
    toastSuccess(row.status === "draft" ? "已放弃该草稿单据" : "已放弃");
    await load();
  } catch (failure) {
    cancelError.value = formatUnknownApiError(failure, "放弃失败");
  } finally {
    actionBusy.value = false;
  }
}

async function downloadNonOperatingIncomeEvidenceWithCapability(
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
    await downloadNonOperatingIncomeEvidenceWithCapability(file.id, {});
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

function toEvidenceGalleryItems(record: NonOperatingIncomeRecord): InlineFileGalleryItem[] {
  const file = record.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadFundEvidence.value;
  return [
    {
      id: `non-operating-income-evidence-${record.id}-${file.id}`,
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

function openEvidencePreview(record: NonOperatingIncomeRecord) {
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
    const res = await fetchNonOperatingIncomes({
      scopeKey: filters.scopeKey || undefined,
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      openingTreatment: filters.openingTreatment || undefined,
      incomeCategory: filters.incomeCategory || undefined,
      includeReversed: filters.includeReversed
    });
    records.value = res.items;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "营业外收入列表读取失败");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  void router.push("/资金账户/营业外收入/新建");
}

function openDetail(id: string) {
  void router.push(`/资金账户/营业外收入/${encodeURIComponent(id)}`);
}

function openResubmit(id: string) {
  void router.push(`/资金账户/营业外收入/${encodeURIComponent(id)}/修改`);
}

function resumeDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath("non_operating_income", draft.id));
}

watch(
  () => [
    filters.scopeKey,
    filters.projectId,
    filters.status,
    filters.openingTreatment,
    filters.incomeCategory,
    filters.includeReversed
  ],
  () => {
    void load();
  }
);

onMounted(load);
</script>

<template>
  <section
    class="fund-receipt-panel"
    aria-label="营业外收入记录"
  >
    <p class="fund-receipt-panel__sub">
      营业外收入（含历史收款补录）：支持核对日后实时入账与历史已含期初收入补录；未填完的单据可保存至草稿箱稍后继续。
    </p>

    <t-alert
      v-if="props.canOperate && !canCreateIncome"
      theme="info"
      message="当前账户尚未完成期初余额登记与核验，请先在「账户总览与期初」完成核验后，再新建营业外收入。"
    />

    <JgFormDraftListPanel
      v-if="canCreateIncome"
      form-key="non_operating_income"
      title="我的营业外收入草稿"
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
          placeholder="收入归属"
          aria-label="按收入归属筛选"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.incomeCategory"
          :options="categoryOptions"
          placeholder="收入分类"
          aria-label="按收入分类筛选"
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
          v-if="canCreateIncome"
          theme="primary"
          size="small"
          @click="openCreate"
        >
          登记营业外收入（含历史收款补录）
        </t-button>
        <t-tooltip
          v-else-if="props.canOperate"
          content="请先在「账户总览与期初」完成账户期初余额登记并核验后，再新建营业外收入"
        >
          <span tabindex="0">
            <t-button
              theme="primary"
              size="small"
              disabled
            >
              登记营业外收入（含历史收款补录）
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
      description="当前筛选条件下暂无营业外收入记录。"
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
        <span class="fund-receipt-panel__sub">共 {{ sortedRecords.length }} 条营业外收入记录</span>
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
          <span class="fund-receipt-panel__sub">{{ row.project?.name || row.projectName || '公司日常' }}</span>
        </div>
      </template>
      <template #category="{ row }">
        <div class="fund-receipt-panel__cell">
          <span>{{ row.incomeCategoryLabel }}</span>
          <span class="fund-receipt-panel__sub">{{ row.payerName }}</span>
        </div>
      </template>
      <template #summary="{ row }">
        <JgLedgerSummaryCell :text="summaryText(row)" />
      </template>
      <template #amount="{ row }">
        <strong class="jg-money">{{ formatLedgerMoney(row.amountYuan) }}</strong>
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
            {{ statusDisplayLabel(row) }}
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
            :disabled="actionBusy"
            @click="openWithdrawDialog(row)"
          >
            撤回
          </t-button>
          <t-button
            v-if="row.canEditDraft"
            variant="text"
            theme="primary"
            size="small"
            :disabled="actionBusy"
            @click="openResubmit(row.id)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canResubmit"
            variant="text"
            theme="primary"
            size="small"
            :disabled="actionBusy"
            @click="submitDraftResubmit(row)"
          >
            重新提交
          </t-button>
          <t-button
            v-else-if="row.canResubmit"
            variant="text"
            theme="warning"
            size="small"
            @click="openResubmit(row.id)"
          >
            修改重提
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canCancel"
            variant="text"
            theme="danger"
            size="small"
            :disabled="actionBusy"
            @click="openCancelDialog(row)"
          >
            放弃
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
            {{ statusDisplayLabel(row) }}
          </t-tag>
        </header>
        <div class="fund-receipt-panel__card-meta">
          <span>{{ row.accountName }} · {{ row.receivedOn }}</span>
          <strong class="jg-money">{{ formatLedgerMoney(row.amountYuan) }}</strong>
        </div>
        <p class="fund-receipt-panel__sub">
          {{ row.incomeCategoryLabel }} · {{ row.payerName }} · {{ row.project?.name || row.projectName || '公司日常' }} · {{ row.openingTreatment === 'included_in_opening' ? '已含期初（不动余额）' : '核对后实收' }}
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
            :disabled="actionBusy"
            @click="openWithdrawDialog(row)"
          >
            撤回
          </t-button>
          <t-button
            v-if="row.canEditDraft"
            theme="primary"
            variant="outline"
            size="small"
            :disabled="actionBusy"
            @click="openResubmit(row.id)"
          >
            编辑草稿
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canResubmit"
            theme="primary"
            size="small"
            :disabled="actionBusy"
            @click="submitDraftResubmit(row)"
          >
            重新提交
          </t-button>
          <t-button
            v-else-if="row.canResubmit"
            theme="warning"
            variant="outline"
            size="small"
            @click="openResubmit(row.id)"
          >
            修改重提
          </t-button>
          <t-button
            v-if="row.status === 'draft' && row.canCancel"
            theme="danger"
            variant="outline"
            size="small"
            :disabled="actionBusy"
            @click="openCancelDialog(row)"
          >
            放弃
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
            preview-reason="营业外收入凭证在线预览"
            download-reason="营业外收入凭证下载"
          />
        </div>
      </article>
    </div>

    <ApprovalWithdrawDialog
      :visible="withdrawDialogVisible"
      title="确认撤回营业外收入复核申请"
      :facts="withdrawFacts"
      extra-hint="撤回后该单据回到草稿状态，可编辑后重新提交财务主管复核或放弃。"
      :loading="actionBusy"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdrawDialog(); }"
      @confirm="submitWithdraw"
      @cancel="closeWithdrawDialog"
    />

    <t-dialog
      attach="body"
      v-model:visible="cancelDialogVisible"
      header="放弃草稿单据"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: actionBusy }"
      @confirm="submitCancel"
    >
      <div class="fund-receipt-panel__dialog-body">
        <t-alert
          v-if="cancelError"
          theme="error"
          :message="cancelError"
        />
        <p class="fund-receipt-panel__sub">
          确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。
        </p>
        <t-textarea
          v-model="cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填，不填则默认记为「发起人放弃草稿」）"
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
        preview-reason="营业外收入凭证在线预览"
        download-reason="营业外收入凭证下载"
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
