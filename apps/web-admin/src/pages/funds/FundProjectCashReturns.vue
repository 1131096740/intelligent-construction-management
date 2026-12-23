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
  FundReceiptOpeningTreatment,
  FundReceiptStatus
} from "../../api/fund-account-advance.api";
import {
  fetchProjectCashReturns,
  type ProjectCashReturnRecord
} from "../../api/fund-account-cash-return.api";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../app/use-table-preferences";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { JgLedgerSummaryCell } from "../../components/jg-ledger-table.config";
import PublicCashCustodianSetupAlert from "../../components/PublicCashCustodianSetupAlert.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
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
  showList?: boolean;
  canOperate?: boolean;
}>();

const router = useRouter();
const isCompact = useCompactViewport();

const publicCashAccount = computed(() =>
  props.accounts.find(account => account.kind === "public_cash") ?? null
);
const canRegister = computed(() => Boolean(publicCashAccount.value?.canRegisterCashReturn));

const loadingList = ref(false);
const listError = ref("");
const records = ref<ProjectCashReturnRecord[]>([]);
const listNeedsCustodianSetup = ref(false);
const previewDialogVisible = ref(false);
const previewRecord = ref<ProjectCashReturnRecord | null>(null);
const expandedEvidenceIds = ref<Record<string, boolean>>({});

const filters = reactive({
  projectId: "",
  status: "" as FundReceiptStatus | "",
  openingTreatment: "" as FundReceiptOpeningTreatment | "",
  includeReversed: true
});

const pendingCount = computed(() =>
  records.value.filter(row => row.status === "pending_review").length
);

const projectOptions = computed(() => [
  { label: "全部项目", value: "" },
  ...props.projects.map(project => ({ label: project.name, value: project.id }))
]);

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "待财务主管复核", value: "pending_review" },
  { label: "已退回待修改", value: "returned" },
  { label: "已生效", value: "confirmed" },
  { label: "已冲销", value: "reversed" },
  { label: "已作废放弃", value: "cancelled" }
];

const treatmentOptions = [
  { label: "全部口径", value: "" },
  { label: "已含当前核对余额（不动余额）", value: "included_in_opening" },
  { label: "核对后实收（增加余额）", value: "post_opening_add" }
];

const DEFAULT_CASH_RETURN_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const CASH_RETURN_COLUMNS: JgLedgerColumnDefinition<ProjectCashReturnRecord>[] = [
  { key: "code", label: "单号 / 到账日期", required: true, defaultWidth: 170, cellRole: "code", sortable: true },
  { key: "project", label: "所属项目 / 来源", defaultWidth: 230, cellRole: "full-name" },
  { key: "summary", label: "事由 / 备注", defaultWidth: 240, cellRole: "summary" },
  { key: "amounts", label: "实收现金 / 回流对应", defaultWidth: 175, cellRole: "money", align: "right", sortable: true },
  { key: "handlerName", label: "经办人", defaultWidth: 120, cellRole: "short" },
  { key: "status", label: "状态与口径", defaultWidth: 175, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 165, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 195, cellRole: "actions", resizable: false }
];

const tablePrefs = useTablePreferences<ProjectCashReturnRecord>({
  pageId: "fund-project-cash-returns",
  schemaVersion: 2,
  userId: () => resolveOptionalAuthUserId(),
  columns: CASH_RETURN_COLUMNS,
  defaultSort: DEFAULT_CASH_RETURN_SORT
});

let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_CASH_RETURN_SORT };

function handleSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextDefaultDescSort(
    parseTableSortContext(context),
    lastEffectiveSort,
    DEFAULT_CASH_RETURN_SORT
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_CASH_RETURN_SORT };
}

function handleResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_CASH_RETURN_SORT };
}

function detailPath(id: string) {
  return `/资金账户/项目现金回流/${encodeURIComponent(id)}`;
}

function handlerText(row: ProjectCashReturnRecord) {
  return row.handlerName?.trim() || row.createdByName?.trim() || "—";
}

function summaryText(row: ProjectCashReturnRecord) {
  return row.summary?.trim() || row.note?.trim() || "—";
}

const sortedRecords = computed(() => {
  const activeSort = tablePrefs.sort.value ?? DEFAULT_CASH_RETURN_SORT;
  const factor = activeSort.direction === "asc" ? 1 : -1;
  return [...records.value].sort((left, right) => {
    if (activeSort.key === "amounts") {
      return compareYuanText(left.netCashReceivedYuan, right.netCashReceivedYuan) * factor;
    }
    if (activeSort.key === "code") {
      return (left.receivedOn || "").localeCompare(right.receivedOn || "") * factor
        || (left.code || "").localeCompare(right.code || "") * factor;
    }
    return compareIsoTimestamp(left.createdAt, right.createdAt) * factor;
  });
});

watch(tablePrefs.storageKey, () => {
  lastEffectiveSort = tablePrefs.sort.value ? { ...tablePrefs.sort.value } : { ...DEFAULT_CASH_RETURN_SORT };
});

function statusTheme(status: FundReceiptStatus): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "confirmed") return "success";
  if (status === "pending_review") return "warning";
  if (status === "returned" || status === "reversed") return "danger";
  return "default";
}

async function downloadCashReturnEvidenceWithCapability(
  fileId: string,
  body: Parameters<typeof downloadPrivateFileByTicket>[1]
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号无权下载该凭证附件");
  return downloadPrivateFileByTicket(fileId, body);
}

async function downloadFile(file: FundReceiptEvidenceFile) {
  listError.value = "";
  try {
    await downloadCashReturnEvidenceWithCapability(file.id, {});
  } catch (failure) {
    listError.value = formatUnknownApiError(failure, "凭证下载失败");
  }
}

const auth = useAuthStore();
const LOAN_LEDGER_READ_ROLE_SET = new Set<string>(LOAN_LEDGER_READ_ROLE_KEYS);
const canReadFundEvidence = computed(() =>
  [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])].some((role) =>
    LOAN_LEDGER_READ_ROLE_SET.has(role)
  )
);

function toEvidenceGalleryItems(record: ProjectCashReturnRecord): InlineFileGalleryItem[] {
  const file = record.evidenceFile;
  if (!file) return [];
  const serverCanDownload = (file as { canDownload?: boolean }).canDownload;
  const canDownload = typeof serverCanDownload === "boolean" ? serverCanDownload : canReadFundEvidence.value;
  return [
    {
      id: `cash-return-evidence-${record.id}-${file.id}`,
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

function openEvidencePreview(record: ProjectCashReturnRecord) {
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

async function loadList() {
  if (!props.showList) return;
  loadingList.value = true;
  listError.value = "";
  expandedEvidenceIds.value = {};
  try {
    const response = await fetchProjectCashReturns({
      projectId: filters.projectId || undefined,
      status: filters.status || undefined,
      openingTreatment: filters.openingTreatment || undefined,
      includeReversed: filters.includeReversed
    });
    records.value = response.items;
    listNeedsCustodianSetup.value = Boolean(response.publicCash.needsCustodianSetup);
  } catch (failure) {
    listError.value = formatUnknownApiError(failure, "项目现金回流列表读取失败");
  } finally {
    loadingList.value = false;
  }
}

function openCreate() {
  void router.push("/资金账户/项目现金回流/新建");
}

function openDetail(id: string) {
  void router.push(`/资金账户/项目现金回流/${encodeURIComponent(id)}`);
}

function openResubmit(id: string) {
  void router.push(`/资金账户/项目现金回流/${encodeURIComponent(id)}/修改`);
}

function resumeDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath("fund_cash_return", draft.id));
}

watch(
  () => [props.showList, filters.projectId, filters.status, filters.openingTreatment, filters.includeReversed],
  () => {
    if (props.showList) void loadList();
  }
);

onMounted(() => {
  if (props.showList) void loadList();
});
</script>

<template>
  <div
    v-if="!showList && canRegister"
    class="fund-cash-return-trigger"
  >
    <t-button
      variant="outline"
      @click="openCreate"
    >
      登记项目现金回流（含历史收款补录）
    </t-button>
  </div>

  <section
    v-else-if="showList"
    class="fund-cash-return-list"
    aria-label="项目现金回流记录"
  >
    <PublicCashCustodianSetupAlert
      :visible="listNeedsCustodianSetup"
      action-context="登记核对日后增加余额的项目现金回流"
      inline-action
      @action="router.push('/资金账户?tab=handover')"
    />

    <p class="fund-cash-return-list__sub">
      项目现金回流（含历史收款补录）：支持核对日后实时入账与历史已含期初收款补录；未填完的单据可保存至下方草稿箱稍后继续。
    </p>

    <t-alert
      v-if="props.canOperate && !canRegister"
      theme="info"
      message="当前账户尚未完成期初余额登记与核验，请先在「账户总览与期初」完成核验后，再新建项目现金回流。"
    />

    <JgFormDraftListPanel
      v-if="canRegister"
      form-key="fund_cash_return"
      title="我的项目现金回流草稿"
      @resume="resumeDraft"
    />

    <div class="fund-cash-return-list__toolbar">
      <div class="fund-cash-return-list__filters">
        <t-select
          v-model="filters.projectId"
          :options="projectOptions"
          filterable
          placeholder="所属项目"
          aria-label="按所属项目筛选"
          class="fund-cash-return-list__filter"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          placeholder="单据状态"
          aria-label="按单据状态筛选"
          class="fund-cash-return-list__filter"
        />
        <t-select
          v-model="filters.openingTreatment"
          :options="treatmentOptions"
          placeholder="余额口径"
          aria-label="按余额口径筛选"
          class="fund-cash-return-list__filter"
        />
        <t-checkbox v-model="filters.includeReversed">
          含已冲销
        </t-checkbox>
      </div>
      <div class="fund-cash-return-list__actions">
        <t-tag
          v-if="pendingCount > 0"
          theme="warning"
          variant="light"
          size="small"
        >
          待复核 {{ pendingCount }}
        </t-tag>
        <t-button
          v-if="canRegister"
          theme="primary"
          size="small"
          @click="openCreate"
        >
          登记项目现金回流（含历史收款补录）
        </t-button>
        <t-tooltip
          v-else-if="props.canOperate"
          content="请先在「账户总览与期初」完成账户期初余额登记并核验后，再新建项目现金回流"
        >
          <span tabindex="0">
            <t-button
              theme="primary"
              size="small"
              disabled
            >
              登记项目现金回流（含历史收款补录）
            </t-button>
          </span>
        </t-tooltip>
      </div>
    </div>

    <t-alert
      v-if="listError"
      theme="error"
      :message="listError"
    />

    <t-empty
      v-if="!loadingList && records.length === 0"
      description="当前筛选条件下暂无项目现金回流记录。"
    />

    <JgLedgerTable
      v-else-if="!isCompact"
      row-key="id"
      scroll-mode="viewport"
      :data="sortedRecords"
      :preferences="tablePrefs"
      :loading="loadingList"
      size="medium"
      bordered
      hover
      @sort-change="handleSortChange"
      @reset-preferences="handleResetPreferences"
    >
      <template #toolbar-left>
        <span class="fund-cash-return-list__sub">共 {{ sortedRecords.length }} 条项目现金回流记录</span>
      </template>
      <template #code="{ row }">
        <div class="fund-cash-return-list__cell">
          <JgBusinessRecordLink
            :to="detailPath(row.id)"
            :label="row.code"
            mono
            :new-tab="false"
          />
          <span class="fund-cash-return-list__sub jg-mono-code">{{ row.receivedOn }}</span>
        </div>
      </template>
      <template #project="{ row }">
        <div class="fund-cash-return-list__cell">
          <strong>{{ row.project?.name || '多项目混池（公司统筹）' }}</strong>
          <span class="fund-cash-return-list__sub">
            {{ row.sourceKindLabel }}{{ row.counterpartyName ? ` · ${row.counterpartyName}` : '' }}{{ row.contractCodeSnapshot ? ` · ${row.contractCodeSnapshot}` : '' }}
          </span>
        </div>
      </template>
      <template #summary="{ row }">
        <JgLedgerSummaryCell :text="summaryText(row)" />
      </template>
      <template #amounts="{ row }">
        <div class="fund-cash-return-list__cell fund-cash-return-list__cell--right">
          <strong class="jg-money">{{ formatLedgerMoney(row.netCashReceivedYuan) }}</strong>
          <span class="fund-cash-return-list__sub">
            回流 {{ formatLedgerMoney(row.grossReturnedAmountYuan) }} · 费 {{ formatLedgerMoney(row.handlingFeeAmountYuan) }}
          </span>
        </div>
      </template>
      <template #handlerName="{ row }">
        <span>{{ handlerText(row) }}</span>
      </template>
      <template #status="{ row }">
        <div class="fund-cash-return-list__tags">
          <t-tag
            :theme="statusTheme(row.status)"
            variant="light"
            size="small"
          >
            {{ row.statusLabel }}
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
        <div class="fund-cash-return-list__row-actions">
          <t-button
            variant="text"
            theme="primary"
            size="small"
            @click="openDetail(row.id)"
          >
            {{ row.canConfirm ? '去复核' : '详情' }}
          </t-button>
          <t-button
            v-if="row.canResubmit"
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
      class="fund-cash-return-list__mobile"
    >
      <article
        v-for="row in sortedRecords"
        :key="row.id"
        class="fund-cash-return-list__card"
      >
        <header class="fund-cash-return-list__card-head">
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
            {{ row.statusLabel }}
          </t-tag>
        </header>
        <div class="fund-cash-return-list__card-meta">
          <span>{{ row.project?.name || '多项目混池（公司统筹）' }} · {{ row.receivedOn }}</span>
          <strong class="jg-money">{{ formatLedgerMoney(row.netCashReceivedYuan) }}</strong>
        </div>
        <p class="fund-cash-return-list__sub">
          {{ row.sourceKindLabel }}{{ row.counterpartyName ? ` · ${row.counterpartyName}` : '' }} · {{ row.openingTreatment === 'included_in_opening' ? '已含期初（不动余额）' : '核对后实收' }}
        </p>
        <p class="fund-cash-return-list__sub">
          经办人：{{ handlerText(row) }} · 提交时间：{{ formatBeijingDateTime(row.createdAt) }}{{ summaryText(row) !== '—' ? ` · 备注：${summaryText(row)}` : '' }}
        </p>
        <div class="fund-cash-return-list__row-actions">
          <t-button
            variant="outline"
            size="small"
            @click="openDetail(row.id)"
          >
            {{ row.canConfirm ? '去复核' : '查看详情' }}
          </t-button>
          <t-button
            v-if="row.canResubmit"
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
          class="fund-cash-return-list__card-gallery"
        >
          <JgInlineFileGallery
            :items="toEvidenceGalleryItems(row)"
            preview-reason="项目现金回流凭证在线预览"
            download-reason="项目现金回流凭证下载"
          />
        </div>
      </article>
    </div>

    <t-dialog
      v-model:visible="previewDialogVisible"
      :header="previewRecord ? `凭证附件预览 · ${previewRecord.code}` : '凭证附件预览'"
      width="min(800px, 94vw)"
      :footer="false"
      destroy-on-close
    >
      <JgInlineFileGallery
        v-if="previewDialogVisible && previewGalleryItems.length"
        :items="previewGalleryItems"
        preview-reason="项目现金回流凭证在线预览"
        download-reason="项目现金回流凭证下载"
      />
    </t-dialog>
  </section>
</template>

<style scoped>
.fund-cash-return-trigger {
  display: inline-flex;
  align-items: center;
}

.fund-cash-return-list {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.fund-cash-return-list__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.fund-cash-return-list__filters,
.fund-cash-return-list__actions,
.fund-cash-return-list__tags,
.fund-cash-return-list__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fund-cash-return-list__filter {
  width: 170px;
}

.fund-cash-return-list__cell {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.fund-cash-return-list__cell--right {
  align-items: flex-end;
}

.fund-cash-return-list__sub {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-muted);
}

.fund-cash-return-list__mobile {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.fund-cash-return-list__card {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.fund-cash-return-list__card-head,
.fund-receipt-panel__card-head,
.fund-cash-return-list__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.fund-cash-return-list__card-gallery {
  margin-top: var(--jg-space-xs);
}
</style>
