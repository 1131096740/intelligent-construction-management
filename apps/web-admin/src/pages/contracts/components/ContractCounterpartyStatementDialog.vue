<template>
  <t-dialog
    :visible="visible"
    header="工程款对账单"
    width="min(980px, 96vw)"
    :footer="false"
    :close-on-overlay-click="false"
    attach="body"
    :class="['jg-statement-dialog', { 'jg-statement-dialog--visible': visible }]"
    @update:visible="(val: boolean) => emit('update:visible', val)"
  >
    <div class="jg-statement-toolbar">
      <div class="jg-statement-toolbar__date">
        <span class="jg-statement-toolbar__label">对账基准日</span>
        <t-date-picker
          v-model="selectedAsOfDate"
          value-type="YYYY-MM-DD"
          format="YYYY-MM-DD"
          aria-label="选择对账基准日"
          :clearable="false"
          :disabled="loading || pdfBusy"
          @change="loadStatement"
        />
      </div>
      <div class="jg-statement-toolbar__actions">
        <t-button
          variant="outline"
          size="small"
          :disabled="!statement || loading || pdfBusy"
          @click="printStatement"
        >
          打印对账单
        </t-button>
        <t-button
          theme="primary"
          size="small"
          :loading="pdfBusy"
          :disabled="!statement || loading"
          @click="exportPdf"
        >
          导出正式 PDF
        </t-button>
      </div>
    </div>

    <t-alert
      v-if="errorMessage"
      theme="error"
      :message="errorMessage"
      class="jg-statement-alert"
    >
      <template #operation>
        <t-button variant="text" size="small" @click="loadStatement">重试</t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="pdfError"
      theme="error"
      :message="pdfError"
      class="jg-statement-alert"
    />

    <t-skeleton
      v-if="loading && !statement"
      :loading="true"
      theme="paragraph"
    />

    <article
      v-else-if="statement"
      class="jg-statement-sheet"
    >
      <header class="jg-statement-sheet__head">
        <h2>工 程 款 对 账 单</h2>
        <div class="jg-statement-sheet__meta">
          <span class="jg-statement-mono">对账单编号：{{ statement.statementNo }}</span>
          <span class="jg-statement-num">基准日：{{ statement.asOfDate }}</span>
          <span>单位：人民币（元）</span>
        </div>
      </header>

      <dl class="jg-statement-facts">
        <div class="jg-statement-fact">
          <dt>项目名称</dt>
          <dd>{{ statement.projectName }}<span v-if="statement.projectCode" class="jg-statement-mono">（{{ statement.projectCode }}）</span></dd>
        </div>
        <div class="jg-statement-fact">
          <dt>合同编号</dt>
          <dd class="jg-statement-mono">{{ statement.contractCode }}</dd>
        </div>
        <div class="jg-statement-fact jg-statement-fact--wide">
          <dt>合同名称</dt>
          <dd>{{ statement.contractName }}</dd>
        </div>
        <div class="jg-statement-fact">
          <dt>甲方（发包/付款方）</dt>
          <dd>{{ statement.partyA }}</dd>
        </div>
        <div class="jg-statement-fact">
          <dt>乙方（承包/收款方）</dt>
          <dd>{{ statement.partyB }}</dd>
        </div>
      </dl>

      <section class="jg-statement-section">
        <h3>一、款项与发票对账汇总</h3>
        <div class="jg-statement-kpi-grid">
          <div class="jg-statement-kpi">
            <span>合同有效总金额（含补协）</span>
            <strong class="jg-statement-num">{{ statement.summary.effectiveContractAmountDisplay }}</strong>
          </div>
          <div class="jg-statement-kpi">
            <span>累计已生效结算金额</span>
            <strong class="jg-statement-num">{{ statement.summary.cumulativeEffectiveSettlementDisplay }}</strong>
          </div>
          <div
            v-if="statement.summary.cumulativePayableDisplay"
            class="jg-statement-kpi"
          >
            <span>累计可付金额（扣除质保金）</span>
            <strong class="jg-statement-num">{{ statement.summary.cumulativePayableDisplay }}</strong>
          </div>
          <div
            v-if="statement.summary.retentionWithheldDisplay"
            class="jg-statement-kpi"
          >
            <span>扣留质保金（未到期）</span>
            <strong class="jg-statement-num">{{ statement.summary.retentionWithheldDisplay }}</strong>
          </div>
          <div class="jg-statement-kpi">
            <span>累计已付工程款总额</span>
            <strong class="jg-statement-num">{{ statement.summary.cumulativePaidDisplay }}</strong>
          </div>
          <div class="jg-statement-kpi">
            <span>累计已收发票金额</span>
            <strong class="jg-statement-num">{{ statement.summary.receivedInvoiceDisplay }}</strong>
          </div>
          <div class="jg-statement-kpi">
            <span>欠票金额（已付未收票）</span>
            <strong class="jg-statement-num">{{ statement.summary.missingInvoiceDisplay }}</strong>
          </div>
          <div class="jg-statement-kpi jg-statement-kpi--accent">
            <span>应付未付余额</span>
            <strong class="jg-statement-num">{{ statement.summary.payableUnpaidDisplay }}</strong>
            <em class="jg-statement-uppercase">{{ statement.summary.payableUnpaidUppercase }}</em>
          </div>
        </div>
      </section>

      <section v-if="statement.supplementalAgreements.length" class="jg-statement-section">
        <h3>二、已生效补充协议明细</h3>
        <div class="jg-table-region">
          <t-table
            row-key="sequenceNo"
            size="small"
            bordered
            :columns="supplementalColumns"
            :data="statement.supplementalAgreements"
          >
            <template #sequenceNo="{ row }">
              <span class="jg-statement-mono">补协 #{{ row.sequenceNo }}</span>
            </template>
            <template #amountDeltaDisplay="{ row }">
              <span class="jg-statement-num">{{ row.amountDeltaDisplay }}</span>
            </template>
          </t-table>
        </div>
      </section>

      <section class="jg-statement-section">
        <h3>{{ statement.supplementalAgreements.length ? "三" : "二" }}、累计已生效结算明细</h3>
        <div class="jg-table-region">
          <t-table
            row-key="id"
            size="small"
            bordered
            :columns="settlementColumns"
            :data="statement.settlements"
            empty="截至基准日暂无已生效结算记录"
          >
            <template #code="{ row }">
              <span class="jg-statement-mono">{{ row.code }}</span>
            </template>
            <template #amountDisplay="{ row }">
              <span class="jg-statement-num">{{ row.amountDisplay }}</span>
            </template>
          </t-table>
        </div>
      </section>

      <section class="jg-statement-section">
        <h3>{{ statement.supplementalAgreements.length ? "四" : "三" }}、累计已付工程款明细</h3>
        <div class="jg-table-region">
          <t-table
            row-key="id"
            size="small"
            bordered
            :columns="paymentColumns"
            :data="statement.payments"
            empty="截至基准日暂无已付工程款明细"
          >
            <template #paidDate="{ row }">
              <span class="jg-statement-mono">{{ row.paidDate }}</span>
            </template>
            <template #paymentRequestCode="{ row }">
              <span class="jg-statement-mono">{{ row.paymentRequestCode }}</span>
            </template>
            <template #amountDisplay="{ row }">
              <span class="jg-statement-num">{{ row.amountDisplay }}</span>
            </template>
            <template #voucherStatus="{ row }">
              <t-tag
                :theme="row.voucherStatus === '已上传凭证' ? 'success' : 'warning'"
                variant="light"
                size="small"
              >
                {{ row.voucherStatus }}
              </t-tag>
            </template>
          </t-table>
        </div>
      </section>

      <p class="jg-statement-basis">{{ statement.basisNote }}</p>

      <section class="jg-statement-seals">
        <div class="jg-statement-seal-box">
          <h4>甲方核对确认（盖章）</h4>
          <p>单位名称：{{ statement.partyA }}</p>
          <p>经办人签字：________________  日期：____年__月__日</p>
        </div>
        <div class="jg-statement-seal-box">
          <h4>乙方核对确认（盖章）</h4>
          <p>单位名称：{{ statement.partyB }}</p>
          <p>经办人签字：________________  日期：____年__月__日</p>
        </div>
      </section>
    </article>
  </t-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import {
  downloadContractCounterpartyStatementPdf,
  fetchContractCounterpartyStatement,
  type CounterpartyStatementReadModel
} from "../../../api/counterparty-statement.api";
import { formatUnknownApiError } from "../../../api/error-message";

const props = defineProps<{
  visible: boolean;
  contractKey: string;
  preloaded?: CounterpartyStatementReadModel | null;
}>();

const emit = defineEmits<{
  (event: "update:visible", value: boolean): void;
}>();

function todayShanghaiDate(): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

const selectedAsOfDate = ref(todayShanghaiDate());
const statement = ref<CounterpartyStatementReadModel | null>(props.preloaded ?? null);
const loading = ref(false);
const errorMessage = ref("");
const pdfBusy = ref(false);
const pdfError = ref("");

const supplementalColumns = [
  { colKey: "sequenceNo", title: "序号", width: 110 },
  { colKey: "summary", title: "变更说明", minWidth: 220 },
  { colKey: "confirmedAt", title: "确认日期", width: 120 },
  { colKey: "amountDeltaDisplay", title: "增减金额（元）", width: 150, align: "right" as const }
];

const settlementColumns = [
  { colKey: "code", title: "结算编号", width: 170 },
  { colKey: "periodLabel", title: "结算期次 / 说明", minWidth: 200 },
  { colKey: "effectiveDate", title: "生效日期", width: 120 },
  { colKey: "amountDisplay", title: "结算金额（元）", width: 150, align: "right" as const }
];

const paymentColumns = [
  { colKey: "paidDate", title: "实付日期", width: 120 },
  { colKey: "paymentRequestCode", title: "付款单号", width: 165 },
  { colKey: "payerCompanyName", title: "付款主体", minWidth: 180 },
  { colKey: "amountDisplay", title: "实付金额（元）", width: 145, align: "right" as const },
  { colKey: "voucherStatus", title: "凭证状态", width: 110, align: "center" as const }
];

async function loadStatement() {
  if (!props.contractKey) return;
  loading.value = true;
  errorMessage.value = "";
  pdfError.value = "";
  try {
    statement.value = await fetchContractCounterpartyStatement(
      props.contractKey,
      selectedAsOfDate.value
    );
  } catch (error) {
    statement.value = null;
    errorMessage.value = formatUnknownApiError(error, "生成《工程款对账单》失败，请确认权限后重试");
  } finally {
    loading.value = false;
  }
}

async function exportPdf() {
  if (!props.contractKey || pdfBusy.value) return;
  pdfBusy.value = true;
  pdfError.value = "";
  try {
    const { blob, filename } = await downloadContractCounterpartyStatementPdf(
      props.contractKey,
      selectedAsOfDate.value
    );
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    pdfError.value = formatUnknownApiError(error, "导出《工程款对账单》PDF 失败，请稍后重试");
  } finally {
    pdfBusy.value = false;
  }
}

function printStatement() {
  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.print();
  }
}

watch(
  () => [props.visible, props.contractKey] as const,
  ([isOpen]) => {
    if (isOpen && !props.preloaded) {
      void loadStatement();
    }
  },
  { immediate: true }
);
</script>

<style scoped>
.jg-statement-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding-bottom: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-statement-toolbar__date,
.jg-statement-toolbar__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.jg-statement-toolbar__label {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.jg-statement-alert {
  margin-bottom: var(--jg-space-md);
}

.jg-statement-sheet {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-statement-sheet__head {
  text-align: center;
  padding-bottom: var(--jg-space-md);
  border-bottom: var(--jg-border-width-accent) solid var(--jg-color-text-primary);
}

.jg-statement-sheet__head h2 {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-page-title);
  color: var(--jg-color-text-primary);
  letter-spacing: 3px;
}

.jg-statement-sheet__meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-facts {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-statement-fact {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.jg-statement-fact--wide {
  grid-column: 1 / -1;
}

.jg-statement-fact dt {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-fact dd {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.jg-statement-section {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.jg-statement-section h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
  padding-left: var(--jg-space-sm);
  border-left: var(--jg-border-width-accent) solid var(--jg-color-brand);
}

.jg-statement-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-sm);
}

.jg-statement-kpi {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-statement-kpi--accent {
  background: var(--jg-color-bg-brand-soft);
  border-color: var(--jg-color-brand);
}

.jg-statement-kpi span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-kpi strong {
  font-size: var(--jg-font-size-summary-value);
  color: var(--jg-color-text-primary);
}

.jg-statement-uppercase {
  font-style: normal;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-mono {
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums;
}

.jg-statement-num {
  font-variant-numeric: tabular-nums;
}

.jg-statement-basis {
  margin: 0;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}

.jg-statement-seals {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.jg-statement-seal-box {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.jg-statement-seal-box h4 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.jg-statement-seal-box p {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .jg-statement-facts,
  .jg-statement-seals {
    grid-template-columns: 1fr;
  }

  .jg-statement-toolbar__actions :deep(.t-button) {
    min-height: 44px;
  }
}

@media print {
  .jg-statement-toolbar,
  .jg-statement-alert {
    display: none;
  }

  .jg-statement-sheet {
    border: none;
    padding: 0;
  }
}
</style>
