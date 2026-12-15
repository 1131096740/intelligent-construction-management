<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { PrimaryTableCol } from "tdesign-vue-next";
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
  fetchNonOperatingIncomes,
  NON_OPERATING_INCOME_CATEGORY_OPTIONS,
  type NonOperatingIncomeCategory,
  type NonOperatingIncomeRecord
} from "../../api/non-operating-income.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const props = defineProps<{
  accounts: FundAccount[];
  projects: Array<{ id: string; name: string }>;
}>();

const router = useRouter();
const isCompact = useCompactViewport();

const loading = ref(false);
const error = ref("");
const records = ref<NonOperatingIncomeRecord[]>([]);
const previewDialogVisible = ref(false);
const previewRecord = ref<NonOperatingIncomeRecord | null>(null);
const expandedEvidenceIds = ref<Record<string, boolean>>({});

const filters = reactive({
  scopeKey: "",
  projectId: "",
  status: "" as FundReceiptStatus | "",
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

const categoryOptions = [
  { label: "全部分类", value: "" },
  ...NON_OPERATING_INCOME_CATEGORY_OPTIONS
];

const columns: PrimaryTableCol<NonOperatingIncomeRecord>[] = [
  { colKey: "code", title: "单号 / 日期", width: 158 },
  { colKey: "account", title: "收款账户 / 归属", minWidth: 180 },
  { colKey: "category", title: "分类 / 付款方", width: 180 },
  { colKey: "amount", title: "实收金额", width: 136, align: "right" },
  { colKey: "status", title: "状态与口径", width: 170 },
  { colKey: "actions", title: "操作", width: 190 }
];

function statusTheme(status: FundReceiptStatus): "default" | "primary" | "success" | "warning" | "danger" {
  if (status === "confirmed") return "success";
  if (status === "pending_review") return "warning";
  if (status === "returned" || status === "reversed") return "danger";
  return "default";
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

function toEvidenceGalleryItems(record: NonOperatingIncomeRecord): InlineFileGalleryItem[] {
  const file = record.evidenceFile;
  if (!file) return [];
  return [
    {
      id: `non-operating-income-evidence-${record.id}-${file.id}`,
      fileId: file.id,
      fileName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      canDownload: true,
      onDownload: () => downloadFile(file)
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
  openRouteInNewTab(router, "/资金账户/营业外收入/新建");
}

function openDetail(id: string) {
  openRouteInNewTab(router, `/资金账户/营业外收入/${encodeURIComponent(id)}`);
}

function openResubmit(id: string) {
  openRouteInNewTab(router, `/资金账户/营业外收入/${encodeURIComponent(id)}/修改`);
}

function resumeDraft(draft: UserFormDraftSummary) {
  openRouteInNewTab(router, buildUserFormDraftRoutePath("non_operating_income", draft.id));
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
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.projectId"
          :options="projectOptions"
          filterable
          placeholder="收入归属"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.incomeCategory"
          :options="categoryOptions"
          placeholder="收入分类"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          placeholder="单据状态"
          class="fund-receipt-panel__filter"
        />
        <t-select
          v-model="filters.openingTreatment"
          :options="treatmentOptions"
          placeholder="余额口径"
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

    <div
      v-else-if="!isCompact"
      class="jg-table-region"
    >
      <t-table
        row-key="id"
        :data="records"
        :columns="columns"
        :loading="loading"
        :max-height="560"
        :scroll="{ type: 'virtual', rowHeight: 60, bufferSize: 10 }"
        size="medium"
        bordered
        hover
      >
        <template #code="{ row }">
          <div class="fund-receipt-panel__cell">
            <strong class="jg-mono-code">{{ row.code }}</strong>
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
        <template #amount="{ row }">
          <strong class="jg-amount">{{ formatLedgerMoney(row.amountYuan) }}</strong>
        </template>
        <template #status="{ row }">
          <div class="fund-receipt-panel__tags">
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
      </t-table>
    </div>

    <div
      v-else
      class="fund-receipt-panel__mobile"
    >
      <article
        v-for="row in records"
        :key="row.id"
        class="fund-receipt-panel__card"
      >
        <header class="fund-receipt-panel__card-head">
          <strong class="jg-mono-code">{{ row.code }}</strong>
          <t-tag
            :theme="statusTheme(row.status)"
            variant="light"
            size="small"
          >
            {{ row.statusLabel }}
          </t-tag>
        </header>
        <div class="fund-receipt-panel__card-meta">
          <span>{{ row.accountName }} · {{ row.receivedOn }}</span>
          <strong class="jg-amount">{{ formatLedgerMoney(row.amountYuan) }}</strong>
        </div>
        <p class="fund-receipt-panel__sub">
          {{ row.incomeCategoryLabel }} · {{ row.payerName }} · {{ row.project?.name || row.projectName || '公司日常' }} · {{ row.openingTreatment === 'included_in_opening' ? '已含期初（不动余额）' : '核对后实收' }}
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

    <t-dialog
      v-model:visible="previewDialogVisible"
      :header="previewRecord ? `凭证附件预览 · ${previewRecord.code}` : '凭证附件预览'"
      width="800px"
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
  width: 165px;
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
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.fund-receipt-panel__card-gallery {
  margin-top: var(--jg-space-xs);
}
</style>
