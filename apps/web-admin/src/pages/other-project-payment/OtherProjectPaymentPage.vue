<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { MessagePlugin } from "tdesign-vue-next";
import { useRouter } from "vue-router";
import BusinessMobileCards, { type BusinessMobileCard } from "../../components/BusinessMobileCards.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgWorkbenchShell from "../../components/JgWorkbenchShell.vue";
import {
  type ExpenseClaimListItemReadModel
} from "../../api/expense-claim.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchOtherProjectPaymentDetail,
  fetchOtherProjectPaymentEntry,
  fetchOtherProjectPayments,
  type OtherProjectPaymentDetailReadModel,
  type OtherProjectPaymentEntryReadModel
} from "../../api/other-project-payment.api";
import { centsTextToYuanText } from "../../lib/money";

const router = useRouter();
const isCompact = useCompactViewport(720);
const loading = ref(false);
const loadError = ref("");
type OtherProjectPaymentRow = ExpenseClaimListItemReadModel & {
  payeeNameSnapshot?: string | null;
  payerName?: string | null;
  paymentSubjectNameSnapshot?: string | null;
  companyEntityNameSnapshot?: string | null;
};
const rows = ref<OtherProjectPaymentRow[]>([]);
const entry = ref<OtherProjectPaymentEntryReadModel | null>(null);
const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<OtherProjectPaymentDetailReadModel | null>(null);
let detailRequest = 0;
let detailTrigger: HTMLElement | null = null;

const entryDescription = computed(() =>
  entry.value?.description ?? "为真实无合同项目支出登记费用并申请标准项目付款，不补造合同或结算。"
);
const dutyText = computed(() => entry.value?.approvalDutyLabels.join("、") ?? "综合部主管、项目经理、财务主管、董事长/总经理");

const paymentAmounts = computed(() => {
  const capacity = detail.value?.paymentCapacity;
  return capacity ? [
    { label: "确认金额", value: amount(capacity.payableCents) },
    { label: "已付金额", value: amount(capacity.fundedAmountCents) },
    { label: "退款金额", value: amount(capacity.refundedCents) },
    { label: "净付金额", value: amount(capacity.netPaidCents), tone: "primary" as const },
    { label: "当前可付", value: amount(capacity.remainingPayableCents) },
    { label: "超付金额", value: amount(capacity.overpaidCents) }
  ] : [];
});

function payerLabel(row: Pick<OtherProjectPaymentRow, "payerName" | "paymentSubjectNameSnapshot" | "companyEntityNameSnapshot">) {
  return row.payerName?.trim() || row.paymentSubjectNameSnapshot?.trim() || row.companyEntityNameSnapshot?.trim() || "待确定";
}

const columns = [
  { colKey: "code", title: "正式编号", width: 165, fixed: "left" as const },
  { colKey: "project", title: "项目", minWidth: 160 },
  { colKey: "payer", title: "甲方（付款方）", minWidth: 160 },
  { colKey: "payee", title: "乙方（收款方）", minWidth: 150 },
  { colKey: "category", title: "类别", width: 130 },
  { colKey: "reason", title: "付款事由", minWidth: 170 },
  { colKey: "amount", title: "确认金额", width: 130, align: "right" as const },
  { colKey: "funded", title: "已付", width: 120, align: "right" as const },
  { colKey: "status", title: "状态", width: 110 },
  { colKey: "actions", title: "操作", width: 100, fixed: "right" as const }
];

const executionColumns = [
  { colKey: "paidAt", title: "付款日期", width: 120 },
  { colKey: "amountCents", title: "实付金额", width: 130, align: "right" as const },
  { colKey: "paymentMethod", title: "付款方式", width: 130 },
  { colKey: "note", title: "备注", minWidth: 160 }
];

const mobileRows = computed<BusinessMobileCard[]>(() => rows.value.map((row) => ({
  id: row.id,
  title: row.reason || "其他项目付款",
  code: row.code,
  meta: row.project ? `${row.project.code} · ${row.project.name}` : "未关联项目",
  status: statusLabel(row.status),
  tone: row.status === "paid" ? "success" : row.status === "draft" ? "default" : "warning",
  amount: `确认 ${amount(row.companyPayableAmountCents)}`,
  facts: [
    { label: "甲方（付款方）", value: payerLabel(row) },
    { label: "乙方（收款方）", value: row.payeeNameSnapshot || "未填写" },
    { label: "类别", value: categoryLabel(row.incidentalExpenseCategory) },
    { label: "已付", value: amount(row.fundedAmountCents) }
  ],
  nextAction: "查看详情"
})));

function statusLabel(value: string) {
  return ({
    draft: "草稿",
    approval_pending: "审批中",
    approved_pending_payment: "待付款",
    partially_paid: "部分已付",
    paid: "已付清",
    rejected: "已驳回"
  } as Record<string, string>)[value] ?? value;
}

function statusTone(value: string): "default" | "primary" | "warning" | "danger" | "success" {
  if (value === "paid") return "success";
  if (value === "rejected") return "danger";
  if (value === "draft") return "default";
  if (value === "approval_pending") return "primary";
  return "warning";
}

function categoryLabel(value: string | null) {
  return entry.value?.categories.find((item) => item.key === value)?.label ?? "未填写";
}

function amount(cents: string | undefined) {
  if (!cents) return "¥0.00";
  try {
    return `¥${centsTextToYuanText(cents)}`;
  } catch {
    return cents;
  }
}

async function load() {
  loading.value = true;
  loadError.value = "";
  try {
    const [entryResult, rowsResult] = await Promise.all([
      fetchOtherProjectPaymentEntry(),
      fetchOtherProjectPayments()
    ]);
    entry.value = entryResult;
    rows.value = rowsResult;
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "读取其他项目付款失败");
  } finally {
    loading.value = false;
  }
}

async function openPaymentDetail(id: string) {
  const request = ++detailRequest;
  detailTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    const result = await fetchOtherProjectPaymentDetail(id);
    if (request === detailRequest) detail.value = result;
  } catch (error) {
    if (request !== detailRequest) return;
    MessagePlugin.error(formatUnknownApiError(error, "读取其他项目付款详情失败"));
    detailVisible.value = false;
  } finally {
    if (request === detailRequest) detailLoading.value = false;
  }
}

function restoreDetailTrigger() {
  if (!detailVisible.value) detailTrigger?.focus();
}

function openCreateInExpenseClaims() {
  void router.push("/费用与报销工作台");
}

onMounted(() => void load());
</script>

<template>
  <JgWorkbenchShell
    class="other-project-payment"
    title="其他项目付款"
  >
    <template #actions>
      <t-button
        theme="primary"
        size="small"
        @click="openCreateInExpenseClaims"
      >
        前往费用与报销工作台
      </t-button>
    </template>

    <section class="jg-ledger-card other-payment-ledger">
      <div class="jg-ledger-card__tabs other-payment-ledger__head">
        <div class="other-payment-ledger__title-group">
          <h2 class="other-project-payment__ledger-title">
            其他项目付款台账
          </h2>
          <span class="other-payment-ledger__count">共 {{ rows.length }} 条</span>
        </div>
        <details class="other-payment-rules-toggle">
          <summary>办理说明</summary>
          <div class="other-payment-rules-body">
            <p>{{ entryDescription }} 从费用与报销工作台选择“零星费用”办理。</p>
            <dl class="other-project-payment__rules">
              <div>
                <dt>并联审批岗位</dt><dd>{{ dutyText }}</dd>
              </div>
              <div>
                <dt>成本口径</dt><dd>{{ entry?.costCountingRule ?? "费用确认后计成本一次；分次实付不重复计成本。" }}</dd>
              </div>
            </dl>
          </div>
        </details>
      </div>

      <JgResultState
        :loading="loading"
        :has-results="rows.length > 0"
        :error="loadError"
        empty-title="暂无其他项目付款"
        empty-description="登记无合同特殊项目支出后，将在这里看到审批、实付、退款和更正进度。"
        @retry="load"
      >
        <div v-if="!isCompact" class="jg-table-region jg-table-region--wide jg-desktop-record-list">
          <t-table
            row-key="id"
            size="small"
            table-layout="fixed"
            :columns="columns"
            :data="rows"
            :loading="loading"
            :scroll="{ x: 1300 }"
            horizontal-scroll-affixed-bottom
          >
            <template #code="{ row }">
              <t-link
                class="jg-mono-code"
                theme="primary"
                @click="openPaymentDetail(row.id)"
              >
                {{ row.code }}
              </t-link>
            </template>
            <template #project="{ row }">
              {{ row.project ? `${row.project.code} · ${row.project.name}` : "未关联项目" }}
            </template>
            <template #payer="{ row }">
              {{ payerLabel(row) }}
            </template>
            <template #category="{ row }">
              {{ categoryLabel(row.incidentalExpenseCategory) }}
            </template>
            <template #payee="{ row }">
              {{ row.payeeNameSnapshot || "未填写" }}
            </template>
            <template #amount="{ row }">
              <span class="other-payment-amount other-payment-amount--strong">{{ amount(row.companyPayableAmountCents) }}</span>
            </template>
            <template #funded="{ row }">
              <span class="other-payment-amount">{{ amount(row.fundedAmountCents) }}</span>
            </template>
            <template #status="{ row }">
              <JgStatusTag
                :label="statusLabel(row.status)"
                :tone="statusTone(row.status)"
              />
            </template>
            <template #actions="{ row }">
              <t-space size="small">
                <t-link
                  theme="primary"
                  @click="openPaymentDetail(row.id)"
                >
                  查看详情
                </t-link>
                <JgBusinessRecordLink
                  business-type="expense_claim"
                  :record-id="row.id"
                  label="查看原单"
                />
              </t-space>
            </template>
          </t-table>
        </div>
        <div v-else class="other-payment-mobile-wrap">
          <BusinessMobileCards
            :items="mobileRows"
            :loading="loading"
            @open="openPaymentDetail"
          />
        </div>
      </JgResultState>

      <footer
        v-if="rows.length"
        class="jg-ledger-card__footer"
      >
        <span>共 {{ rows.length }} 条其他项目付款记录</span>
      </footer>
    </section>

    <t-dialog
      v-model:visible="detailVisible"
      header="其他项目付款详情"
      role="dialog"
      aria-modal="true"
      aria-label="其他项目付款详情"
      width="720px"
      :footer="false"
      @closed="restoreDetailTrigger"
    >
      <p
        v-if="detailLoading"
        role="status"
      >
        正在读取详情，请稍候…
      </p>
      <div
        v-else-if="detail"
        class="other-project-payment__detail"
      >
        <div class="other-project-payment__detail-heading">
          <strong>{{ detail.code }}</strong>
          <JgStatusTag :label="statusLabel(detail.status)" />
        </div>
        <p class="other-project-payment__reason">{{ detail.reason }}</p>
        <dl class="other-project-payment__detail-fields">
          <div>
            <dt>项目</dt>
            <dd>{{ detail.project ? `${detail.project.code} · ${detail.project.name}` : "未关联项目" }}</dd>
          </div>
          <div><dt>甲方（付款方）</dt><dd>{{ payerLabel(detail) }}</dd></div>
          <div><dt>乙方（收款方）</dt><dd>{{ detail.payeeNameSnapshot || "未填写" }}</dd></div>
          <div><dt>类别</dt><dd>{{ categoryLabel(detail.incidentalExpenseCategory) }}</dd></div>
        </dl>
        <BusinessStatusSummary
          v-if="paymentAmounts.length"
          class="other-project-payment__amounts"
          :items="paymentAmounts"
          appearance="metrics"
        />
        <h3>分次实付</h3>
        <p
          v-if="!detail.paymentExecutions.length"
          class="other-project-payment__hint"
        >
          审批全部通过后，财务可按实际付款分次登记实付。
        </p>
        <template v-else>
          <div class="jg-table-region jg-desktop-record-list">
            <t-table
              row-key="id"
              size="small"
              :columns="executionColumns"
              :data="detail.paymentExecutions"
            >
              <template #amountCents="{ row }">
                {{ amount(row.amountCents) }}
              </template>
            </t-table>
          </div>
          <div
            class="jg-mobile-record-list"
            aria-label="分次实付记录"
          >
            <t-card
              v-for="payment in detail.paymentExecutions"
              :key="payment.id"
              class="other-project-payment__execution-card"
              size="small"
              :bordered="true"
            >
              <div class="other-project-payment__detail-heading">
                <strong>{{ payment.paidAt }}</strong>
                <strong>{{ amount(payment.amountCents) }}</strong>
              </div>
              <dl class="other-project-payment__detail-fields">
                <div><dt>付款方式</dt><dd>{{ payment.paymentMethod }}</dd></div>
                <div v-if="payment.note"><dt>备注</dt><dd>{{ payment.note }}</dd></div>
              </dl>
            </t-card>
          </div>
        </template>
        <p class="other-project-payment__hint">审批、分次实付、退款和费用金额更正在原费用单办理。</p>
        <div class="jg-responsive-actions">
          <JgBusinessRecordLink
            business-type="expense_claim"
            :record-id="detail.id"
            appearance="button-primary"
            label="打开原费用单办理"
          />
          <t-button
            variant="outline"
            @click="detailVisible = false"
          >
            返回其他项目付款台账
          </t-button>
        </div>
      </div>
    </t-dialog>
  </JgWorkbenchShell>
</template>

<style scoped>
.other-payment-ledger__head {
  justify-content: space-between;
  flex-wrap: wrap;
  min-height: 44px;
  gap: var(--jg-space-sm) var(--jg-space-md);
}

.other-payment-ledger__title-group {
  display: flex;
  align-items: baseline;
  gap: var(--jg-space-sm);
}

.other-payment-ledger__count {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.other-payment-rules-toggle {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.other-payment-rules-toggle summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  user-select: none;
}

.other-payment-rules-body {
  margin-top: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.other-payment-rules-body p {
  margin: 0 0 var(--jg-space-sm);
}

.other-payment-ledger :deep(.t-table th) {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.other-payment-ledger :deep(.t-table td) {
  font-size: var(--jg-font-size-body);
}

.other-payment-amount {
  font-variant-numeric: tabular-nums;
  color: var(--jg-color-text-secondary);
}

.other-payment-amount--strong {
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.other-payment-mobile-wrap {
  display: none;
}

.other-project-payment__rules,
.other-project-payment__detail-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--jg-layout-form-field-min-width-wide)), 1fr));
  gap: var(--jg-space-md);
  margin: 0;
}

.other-project-payment__rules dt,
.other-project-payment__detail-fields dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.other-project-payment__rules dd,
.other-project-payment__detail-fields dd {
  margin: var(--jg-space-xs) 0 0;
  overflow-wrap: anywhere;
}

.other-project-payment__ledger-title,
.other-project-payment__detail h3 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.other-project-payment__ledger-title {
  margin: 0;
  font-weight: var(--jg-font-weight-semibold);
}

@media (max-width: 720px) {
  .other-payment-mobile-wrap {
    display: block;
    padding: var(--jg-space-sm);
  }
}

.other-project-payment__detail h3 {
  margin: var(--jg-space-lg) 0 var(--jg-space-sm);
}

.other-project-payment__detail {
  min-width: 0;
  overflow-wrap: anywhere;
}

.other-project-payment__detail-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  font-variant-numeric: tabular-nums;
}

.other-project-payment__reason {
  margin: var(--jg-space-sm) 0 var(--jg-space-md);
  white-space: pre-wrap;
}

.other-project-payment__amounts {
  margin-top: var(--jg-space-lg);
}

.other-project-payment__amounts :deep(.business-status-summary__value) {
  overflow-wrap: anywhere;
}

.other-project-payment__hint {
  margin: var(--jg-space-md) 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.other-project-payment__execution-card + .other-project-payment__execution-card {
  margin-top: var(--jg-space-sm);
}
</style>
