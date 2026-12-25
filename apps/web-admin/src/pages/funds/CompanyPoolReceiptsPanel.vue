<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import {
  cancelCompanyPoolReceipt,
  COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS,
  fetchCompanyPoolReceiptDetail,
  fetchCompanyPoolReceipts,
  resubmitCompanyPoolReceipt,
  withdrawCompanyPoolReceipt,
  type CompanyPoolReceiptCategory,
  type CompanyPoolReceiptRecord,
  type CompanyPoolReceiptStatus
} from "../../api/company-pool-receipt.api";
import { formatUnknownApiError } from "../../api/error-message";
import type { FundAccount } from "../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import {
  buildUserFormDraftRoutePath,
  type UserFormDraftSummary
} from "../../api/user-form-draft.api";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../components/ApprovalWithdrawDialog.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatLedgerMoney } from "./fund-account-ledger.helpers";

const props = defineProps<{
  accounts: FundAccount[];
  canOperate?: boolean;
}>();

const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();
const loading = ref(false);
const error = ref("");
const records = ref<CompanyPoolReceiptRecord[]>([]);
const actionBusy = ref(false);

const withdrawDialogVisible = ref(false);
const withdrawTarget = ref<CompanyPoolReceiptRecord | null>(null);
const withdrawError = ref("");

const cancelDialogVisible = ref(false);
const cancelTarget = ref<CompanyPoolReceiptRecord | null>(null);
const cancelReason = ref("");
const cancelError = ref("");

const filters = reactive({
  scopeKey: "",
  status: "" as CompanyPoolReceiptStatus | "",
  openingTreatment: "" as FundReceiptOpeningTreatment | "",
  receiptCategory: "" as CompanyPoolReceiptCategory | "",
  includeReversed: true
});

const canCreate = computed(() =>
  props.accounts.some((account) => account.canRegisterAdvance)
);

const accountOptions = computed(() => [
  { label: "全部资金账户", value: "" },
  ...props.accounts.map((acc) => ({ label: acc.name, value: acc.scopeKey }))
]);

const categoryOptions = [
  { label: "全部收款类别", value: "" },
  ...COMPANY_POOL_RECEIPT_CATEGORY_OPTIONS
];

const statusOptions = [
  { label: "全部状态", value: "" },
  { label: "草稿", value: "draft" },
  { label: "待财务主管复核", value: "pending_review" },
  { label: "已退回待修改", value: "returned" },
  { label: "已生效", value: "confirmed" },
  { label: "已冲销", value: "reversed" },
  { label: "已放弃", value: "cancelled" }
];

function statusTheme(status: CompanyPoolReceiptStatus) {
  if (status === "confirmed") return "success" as const;
  if (status === "pending_review") return "warning" as const;
  if (status === "returned" || status === "reversed") return "danger" as const;
  return "default" as const;
}

function statusDisplayLabel(row: CompanyPoolReceiptRecord): string {
  if (row.status === "draft") return row.statusLabel || "草稿";
  return row.statusLabel;
}

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTarget.value;
  if (!row) return [];
  return [
    { label: "单据编号", value: row.code },
    { label: "入账账户", value: row.accountName },
    { label: "收款类别", value: row.receiptCategoryLabel },
    { label: "入账金额", value: formatLedgerMoney(row.amountYuan), emphasis: true }
  ];
});

function formatCentsToPlainYuan(amountCents: string, fallbackYuan: string): string {
  if (/^\d+$/u.test(amountCents)) {
    const cents = BigInt(amountCents);
    return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
  }
  return fallbackYuan;
}

function openWithdrawDialog(row: CompanyPoolReceiptRecord) {
  withdrawTarget.value = row;
  withdrawError.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  withdrawDialogVisible.value = false;
  withdrawTarget.value = null;
  withdrawError.value = "";
}

async function withdrawCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof withdrawCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权撤回");
  return withdrawCompanyPoolReceipt(id, payload);
}

async function resubmitCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof resubmitCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权重新提交");
  return resubmitCompanyPoolReceipt(id, payload);
}

async function cancelCompanyPoolReceiptWithCapability(
  id: string,
  payload: Parameters<typeof cancelCompanyPoolReceipt>[1]
) {
  const capability = await fetchCompanyPoolReceiptDetail(id);
  const operationAllowed = capability.canCancel;
  if (!operationAllowed) throw new Error("当前单据状态或岗位无权放弃");
  return cancelCompanyPoolReceipt(id, payload);
}

async function submitWithdraw(reason: string) {
  const row = withdrawTarget.value;
  if (!row) return;
  actionBusy.value = true;
  withdrawError.value = "";
  try {
    await withdrawCompanyPoolReceiptWithCapability(row.id, {
      expectedRevision: row.revision,
      ...(reason ? { reason } : {})
    });
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${row.id}/withdraw`);
    toastSuccess("已撤回至草稿，可编辑后重新提交或放弃");
    await load();
  } catch (failure) {
    withdrawError.value = formatUnknownApiError(failure, "撤回失败");
  } finally {
    actionBusy.value = false;
  }
}

async function submitDraftResubmit(row: CompanyPoolReceiptRecord) {
  actionBusy.value = true;
  error.value = "";
  try {
    await resubmitCompanyPoolReceiptWithCapability(row.id, {
      expectedRevision: row.revision,
      scopeKey: row.scopeKey,
      openingTreatment: row.openingTreatment,
      receiptCategory: row.receiptCategory,
      sourceLabel: row.sourceLabel,
      payerName: row.payerName,
      amountYuan: formatCentsToPlainYuan(row.amountCents, row.amountYuan),
      receivedOn: row.receivedOn,
      evidenceReference: row.evidenceReference,
      evidenceFileId: row.evidenceFile?.id ?? null,
      note: row.note
    });
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${row.id}/resubmit`);
    toastSuccess("已重新提交财务主管复核");
    await load();
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "重新提交失败");
  } finally {
    actionBusy.value = false;
  }
}

function openCancelDialog(row: CompanyPoolReceiptRecord) {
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
    await cancelCompanyPoolReceiptWithCapability(row.id, {
      expectedRevision: row.revision,
      ...(trimmed ? { cancelReason: trimmed } : {})
    });
    cancelDialogVisible.value = false;
    cancelTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/company-pool-receipts/${row.id}/cancel`);
    toastSuccess(row.status === "draft" ? "已放弃该草稿单据" : "已放弃");
    await load();
  } catch (failure) {
    cancelError.value = formatUnknownApiError(failure, "放弃失败");
  } finally {
    actionBusy.value = false;
  }
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const res = await fetchCompanyPoolReceipts({
      scopeKey: filters.scopeKey || undefined,
      status: filters.status || undefined,
      openingTreatment: filters.openingTreatment || undefined,
      receiptCategory: filters.receiptCategory || undefined,
      includeReversed: filters.includeReversed
    });
    records.value = res.items;
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "统筹资金入账台账读取失败");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  void router.push("/资金账户/统筹资金入账/新建");
}

function resumeFormDraft(draft: UserFormDraftSummary) {
  void router.push(buildUserFormDraftRoutePath(draft.formKey, draft.id));
}

function openDetail(id: string) {
  void router.push(`/资金账户/统筹资金入账/${encodeURIComponent(id)}`);
}

function openEdit(id: string) {
  void router.push(`/资金账户/统筹资金入账/${encodeURIComponent(id)}/修改`);
}

defineExpose({ reload: load });

onMounted(() => {
  void load();
});
</script>

<template>
  <section class="pool-receipts-panel">
    <div class="panel-toolbar">
      <div class="panel-filters">
        <t-select
          v-model="filters.scopeKey"
          :options="accountOptions"
          aria-label="按收款账户筛选"
          class="filter-select"
          @change="load"
        />
        <t-select
          v-model="filters.receiptCategory"
          :options="categoryOptions"
          aria-label="按入账分类筛选"
          class="filter-select"
          @change="load"
        />
        <t-select
          v-model="filters.status"
          :options="statusOptions"
          aria-label="按单据状态筛选"
          class="filter-select"
          @change="load"
        />
        <t-checkbox v-model="filters.includeReversed" @change="load">
          包含已冲销
        </t-checkbox>
      </div>
      <div class="panel-actions">
        <t-button
          v-if="canCreate"
          theme="primary"
          data-testid="company-pool-panel-create-btn"
          @click="openCreate"
        >
          老项目回款 / 统筹资金入账
        </t-button>
        <t-tooltip
          v-else-if="props.canOperate"
          content="请先在「账户总览与期初」完成账户期初余额登记并核验后，再新建统筹资金入账"
        >
          <span tabindex="0">
            <t-button
              theme="primary"
              disabled
              data-testid="company-pool-panel-create-btn"
            >
              老项目回款 / 统筹资金入账
            </t-button>
          </span>
        </t-tooltip>
      </div>
    </div>

    <JgFormDraftListPanel
      v-if="canCreate"
      form-key="company_pool_receipt"
      title="我的统筹资金入账草稿"
      @resume="resumeFormDraft"
    />

    <t-alert
      v-if="props.canOperate && !canCreate"
      theme="info"
      message="当前账户尚未完成期初余额登记与核验，请先在「账户总览与期初」完成核验后，再新建统筹资金入账。"
      class="panel-alert"
    />

    <t-alert v-if="error" theme="error" :message="error" class="panel-alert" />

    <t-loading :loading="loading">
      <div
        v-if="!isCompact"
        class="jg-table-region"
      >
        <t-table
          :data="records"
          row-key="id"
          :bordered="true"
          :hover="true"
          :columns="[
            { colKey: 'code', title: '单号 / 到账日', width: 170 },
            { colKey: 'accountName', title: '入账账户 / 口径', minWidth: 180 },
            { colKey: 'receiptCategoryLabel', title: '类别 / 来源说明', minWidth: 210 },
            { colKey: 'payerName', title: '付款方', minWidth: 150 },
            { colKey: 'amountYuan', title: '金额（元）', width: 145, align: 'right' },
            { colKey: 'status', title: '状态', width: 130 },
            { colKey: 'actions', title: '操作', width: 230 }
          ]"
        >
          <template #code="{ row }">
            <div class="cell-primary">{{ row.code }}</div>
            <div class="cell-secondary">{{ row.receivedOn }}</div>
          </template>
          <template #accountName="{ row }">
            <div class="cell-primary">{{ row.accountName }}</div>
            <div class="cell-secondary">{{ row.openingTreatmentLabel }}</div>
          </template>
          <template #receiptCategoryLabel="{ row }">
            <div class="cell-primary">{{ row.receiptCategoryLabel }}</div>
            <div class="cell-secondary">{{ row.sourceLabel }}</div>
          </template>
          <template #amountYuan="{ row }">
            <span class="amount-cell">{{ formatLedgerMoney(row.amountYuan) }}</span>
          </template>
          <template #status="{ row }">
            <t-tag :theme="statusTheme(row.status)" variant="light">
              {{ statusDisplayLabel(row) }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <div class="row-actions">
              <t-button size="small" variant="text" theme="primary" @click="openDetail(row.id)">
                查看详情
              </t-button>
              <t-button
                v-if="row.canWithdraw"
                size="small"
                variant="text"
                theme="warning"
                :disabled="actionBusy"
                @click="openWithdrawDialog(row)"
              >
                撤回
              </t-button>
              <t-button
                v-if="row.canEditDraft"
                size="small"
                variant="text"
                theme="primary"
                :disabled="actionBusy"
                @click="openEdit(row.id)"
              >
                编辑草稿
              </t-button>
              <t-button
                v-if="row.status === 'draft' && row.canResubmit"
                size="small"
                variant="text"
                theme="primary"
                :disabled="actionBusy"
                @click="submitDraftResubmit(row)"
              >
                重新提交
              </t-button>
              <t-button
                v-else-if="row.canResubmit"
                size="small"
                variant="text"
                theme="warning"
                @click="openEdit(row.id)"
              >
                修改重提
              </t-button>
              <t-button
                v-if="row.status === 'draft' && row.canCancel"
                size="small"
                variant="text"
                theme="danger"
                :disabled="actionBusy"
                @click="openCancelDialog(row)"
              >
                放弃
              </t-button>
            </div>
          </template>
        </t-table>
      </div>
      <div
        v-else
        class="pool-receipts-panel__mobile"
      >
        <p
          v-if="records.length === 0"
          class="cell-secondary"
        >
          暂无统筹资金入账记录
        </p>
        <article
          v-for="row in records"
          :key="row.id"
          class="pool-receipts-panel__card"
        >
          <header class="pool-receipts-panel__card-head">
            <JgBusinessRecordLink
              :to="`/资金账户/统筹资金入账/${encodeURIComponent(row.id)}`"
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
          <div class="pool-receipts-panel__card-meta">
            <span>{{ row.accountName }} · {{ row.receivedOn }}</span>
            <strong class="amount-cell jg-money">{{ formatLedgerMoney(row.amountYuan) }}</strong>
          </div>
          <p class="pool-receipts-panel__card-sub">
            {{ row.receiptCategoryLabel }}{{ row.sourceLabel ? ` · ${row.sourceLabel}` : "" }}
          </p>
          <p class="pool-receipts-panel__card-sub">
            付款方：{{ row.payerName || "—" }} · {{ row.openingTreatmentLabel }}
          </p>
          <div class="row-actions">
            <t-button
              size="small"
              variant="outline"
              @click="openDetail(row.id)"
            >
              查看详情
            </t-button>
            <t-button
              v-if="row.canWithdraw"
              size="small"
              variant="outline"
              theme="warning"
              :disabled="actionBusy"
              @click="openWithdrawDialog(row)"
            >
              撤回
            </t-button>
            <t-button
              v-if="row.canEditDraft"
              size="small"
              variant="outline"
              theme="primary"
              :disabled="actionBusy"
              @click="openEdit(row.id)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="row.status === 'draft' && row.canResubmit"
              size="small"
              theme="primary"
              :disabled="actionBusy"
              @click="submitDraftResubmit(row)"
            >
              重新提交
            </t-button>
            <t-button
              v-else-if="row.canResubmit"
              size="small"
              variant="outline"
              theme="warning"
              @click="openEdit(row.id)"
            >
              修改重提
            </t-button>
            <t-button
              v-if="row.status === 'draft' && row.canCancel"
              size="small"
              variant="outline"
              theme="danger"
              :disabled="actionBusy"
              @click="openCancelDialog(row)"
            >
              放弃
            </t-button>
          </div>
        </article>
      </div>
    </t-loading>

    <ApprovalWithdrawDialog
      :visible="withdrawDialogVisible"
      title="确认撤回统筹资金入账复核申请"
      :facts="withdrawFacts"
      extra-hint="撤回后该单据回到草稿状态，可编辑后重新提交财务主管复核或放弃。"
      :loading="actionBusy"
      :error="withdrawError"
      @update:visible="(val) => { if (!val) closeWithdrawDialog(); }"
      @confirm="submitWithdraw"
      @cancel="closeWithdrawDialog"
    />

    <t-dialog
      v-model:visible="cancelDialogVisible"
      attach="body"
      header="放弃统筹资金入账草稿"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: actionBusy }"
      @confirm="submitCancel"
    >
      <div class="dialog-stack">
        <t-alert v-if="cancelError" theme="error" :message="cancelError" />
        <p class="cell-secondary">
          确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。
        </p>
        <t-textarea
          v-model="cancelReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="放弃原因（选填，不填则默认记为「发起人放弃草稿」）"
        />
      </div>
    </t-dialog>
  </section>
</template>

<style scoped>
.pool-receipts-panel {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.pool-receipts-panel :deep(.t-loading__parent) {
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.pool-receipts-panel .jg-table-region {
  min-width: 0;
  width: 100%;
  max-width: 100%;
}
.panel-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.panel-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.filter-select {
  flex: 0 1 190px;
  width: 190px;
  max-width: 100%;
}
.panel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.panel-alert {
  margin-bottom: var(--jg-space-sm);
}
.cell-primary {
  font-weight: 500;
  color: var(--jg-color-text-primary);
}
.cell-secondary {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.amount-cell {
  font-weight: 600;
  color: var(--jg-color-text-primary);
}
.row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
.dialog-stack {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}
.pool-receipts-panel__mobile {
  display: grid;
  gap: var(--jg-space-sm);
}
.pool-receipts-panel__card {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.pool-receipts-panel__card-head,
.pool-receipts-panel__card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}
.pool-receipts-panel__card-meta span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.pool-receipts-panel__card-sub {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .filter-select {
    flex: 1 1 100%;
    width: 100%;
  }
}
</style>
