<template>
  <t-dialog
    :visible="visible"
    header="工程款对账单"
    width="min(1040px, 96vw)"
    :footer="false"
    :close-on-overlay-click="false"
    attach="body"
    :class="['jg-statement-dialog', { 'jg-statement-dialog--visible': visible }]"
    @update:visible="(val: boolean) => emit('update:visible', val)"
  >
    <div class="jg-statement-toolbar">
      <div class="jg-statement-toolbar__left">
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
          <div class="jg-statement-toolbar__presets">
            <t-button
              v-for="preset in datePresets"
              :key="preset.key"
              size="small"
              :variant="selectedAsOfDate === preset.date ? 'base' : 'outline'"
              :theme="selectedAsOfDate === preset.date ? 'primary' : 'default'"
              :disabled="loading || pdfBusy"
              @click="applyDatePreset(preset.date)"
            >
              {{ preset.label }}
            </t-button>
          </div>
        </div>
        <t-checkbox
          v-model="includeInvoices"
          :disabled="loading || pdfBusy"
          class="jg-statement-toolbar__toggle"
        >
          附已收发票明细
        </t-checkbox>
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

    <div v-else-if="statement" class="jg-statement-canvas">
      <article class="jg-statement-sheet">
        <header class="jg-statement-sheet__head">
          <h2 class="jg-statement-sheet__title">工程款对账单</h2>
          <div class="jg-statement-sheet__meta">
            <span class="jg-statement-mono">
              对账单编号：<strong>{{ statement.statementNo }}</strong>
            </span>
            <span class="jg-statement-num">
              对账基准日：<strong><JgDateText :value="statement.asOfDate" /></strong>
            </span>
            <span>金额单位：<strong>人民币（元）</strong></span>
          </div>
        </header>

        <dl class="jg-statement-grid jg-statement-info-grid">
          <div class="jg-statement-cell">
            <dt>项目名称</dt>
            <dd>
              {{ statement.projectName }}
              <span v-if="statement.projectCode" class="jg-statement-mono">（{{ statement.projectCode }}）</span>
            </dd>
          </div>
          <div class="jg-statement-cell">
            <dt>合同编号</dt>
            <dd class="jg-statement-mono">{{ statement.contractCode }}</dd>
          </div>
          <div class="jg-statement-cell jg-statement-cell--full">
            <dt>合同名称</dt>
            <dd>{{ statement.contractName }}</dd>
          </div>
          <div class="jg-statement-cell">
            <dt>甲方（发包/付款方）</dt>
            <dd>{{ statement.partyA }}</dd>
          </div>
          <div class="jg-statement-cell">
            <dt>乙方（承包/收款方）</dt>
            <dd>{{ statement.partyB }}</dd>
          </div>
        </dl>

        <section class="jg-statement-section">
          <h3>{{ sectionTitles.summary }}</h3>
          <div class="jg-statement-summary-box">
            <dl class="jg-statement-summary-grid">
              <div class="jg-statement-summary-cell">
                <dt>原合同有效金额</dt>
                <dd class="jg-statement-num">{{ statement.summary.baseContractAmountDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>已生效补充协议净增减</dt>
                <dd class="jg-statement-num">{{ statement.summary.supplementalTotalDeltaDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>合同有效总金额（含补协）</dt>
                <dd class="jg-statement-num">{{ statement.summary.effectiveContractAmountDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>合同未付余款（合同总额减已付）</dt>
                <dd class="jg-statement-num">{{ statement.summary.remainingContractAmountDisplay }}</dd>
              </div>
            </dl>

            <dl class="jg-statement-summary-grid jg-statement-summary-grid--divided">
              <div class="jg-statement-summary-cell">
                <dt>累计已生效结算金额</dt>
                <dd class="jg-statement-num">{{ statement.summary.cumulativeEffectiveSettlementDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>质保金扣留（未到期）</dt>
                <dd class="jg-statement-num">{{ statement.summary.retentionWithheldDisplay ?? "0.00" }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>应付款总额（扣除质保金）</dt>
                <dd class="jg-statement-num">
                  {{ statement.summary.cumulativePayableDisplay ?? statement.summary.cumulativeEffectiveSettlementDisplay }}
                </dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>累计已付工程款总额</dt>
                <dd class="jg-statement-num">
                  <span>{{ statement.summary.cumulativePaidDisplay }}</span>
                  <small v-if="hasRefunded" class="jg-statement-subnote">
                    已扣减退回款 {{ statement.summary.refundedDisplay ?? "0.00" }}
                  </small>
                </dd>
              </div>
            </dl>

            <dl class="jg-statement-summary-grid jg-statement-summary-grid--divided">
              <div class="jg-statement-summary-cell">
                <dt>累计已收合规发票金额</dt>
                <dd class="jg-statement-num">{{ statement.summary.receivedInvoiceDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>已付欠票金额（已付未收票）</dt>
                <dd class="jg-statement-num">{{ statement.summary.missingInvoiceDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>已结算未收票金额（结算减收票）</dt>
                <dd class="jg-statement-num">{{ statement.summary.unbilledSettledDisplay }}</dd>
              </div>
              <div class="jg-statement-summary-cell">
                <dt>已收合规发票张数</dt>
                <dd class="jg-statement-num">共 {{ invoiceRows.length }} 张</dd>
              </div>
            </dl>

            <div class="jg-statement-conclusion">
              <div class="jg-statement-conclusion__row jg-statement-conclusion__row--primary">
                <span class="jg-statement-conclusion__label">当期应付未付余额（应付款总额减已付）</span>
                <strong class="jg-statement-conclusion__value jg-statement-num">
                  {{ statement.summary.payableUnpaidDisplay }}
                  <span v-if="isOverpaid" class="jg-statement-overpaid-badge">多付/预付余额</span>
                </strong>
              </div>
              <div class="jg-statement-conclusion__row">
                <span class="jg-statement-conclusion__label">当期应付未付余额（人民币大写）</span>
                <strong class="jg-statement-conclusion__uppercase">
                  {{ statement.summary.payableUnpaidUppercase }}
                </strong>
              </div>
            </div>
          </div>
        </section>

        <section v-if="statement.supplementalAgreements.length" class="jg-statement-section">
          <h3>{{ sectionTitles.supplemental }}</h3>
          <div class="jg-table-region jg-statement-table-wrap">
            <t-table
              row-key="rowKey"
              size="small"
              bordered
              :columns="supplementalColumns"
              :data="supplementalTableRows"
              :row-class-name="statementRowClassName"
            >
              <template #sequenceLabel="{ row }">
                <span :class="row.isTotal ? 'jg-statement-total-label' : 'jg-statement-mono'">
                  {{ row.sequenceLabel }}
                </span>
              </template>
              <template #confirmedAt="{ row }">
                <JgDateText
                  v-if="!row.isTotal"
                  :value="row.confirmedAt"
                />
              </template>
              <template #amountDeltaDisplay="{ row }">
                <span class="jg-statement-num jg-statement-amount">{{ row.amountDeltaDisplay }}</span>
              </template>
            </t-table>
          </div>
        </section>

        <section class="jg-statement-section">
          <h3>{{ sectionTitles.settlement }}</h3>
          <div class="jg-table-region jg-statement-table-wrap">
            <t-table
              row-key="rowKey"
              size="small"
              bordered
              :columns="settlementColumns"
              :data="settlementTableRows"
              :row-class-name="statementRowClassName"
              empty="截至基准日暂无已生效结算记录"
            >
              <template #indexLabel="{ row }">
                <span :class="row.isTotal ? 'jg-statement-total-label' : 'jg-statement-num'">
                  {{ row.indexLabel }}
                </span>
              </template>
              <template #effectiveDate="{ row }">
                <JgDateText
                  v-if="!row.isTotal"
                  :value="row.effectiveDate"
                />
              </template>
              <template #code="{ row }">
                <span :class="row.isTotal ? 'jg-statement-total-label' : 'jg-statement-mono'">
                  {{ row.code }}
                </span>
              </template>
              <template #amountDisplay="{ row }">
                <span class="jg-statement-num jg-statement-amount">{{ row.amountDisplay }}</span>
              </template>
              <template #retentionWithheldDisplay="{ row }">
                <span class="jg-statement-num jg-statement-amount">{{ row.retentionWithheldDisplay }}</span>
              </template>
              <template #payableAmountDisplay="{ row }">
                <span class="jg-statement-num jg-statement-amount">{{ row.payableAmountDisplay }}</span>
              </template>
            </t-table>
          </div>
        </section>

        <section class="jg-statement-section">
          <h3>{{ sectionTitles.payment }}</h3>
          <div class="jg-table-region jg-statement-table-wrap">
            <t-table
              row-key="rowKey"
              size="small"
              bordered
              :columns="paymentColumns"
              :data="paymentTableRows"
              :row-class-name="statementRowClassName"
              empty="截至基准日暂无已付工程款往来记录"
            >
              <template #indexLabel="{ row }">
                <span :class="row.isTotal ? 'jg-statement-total-label' : 'jg-statement-num'">
                  {{ row.indexLabel }}
                </span>
              </template>
              <template #paidDate="{ row }">
                <JgDateText
                  v-if="!row.isTotal"
                  :value="row.paidDate"
                />
              </template>
              <template #amountDisplay="{ row }">
                <span
                  :class="[
                    'jg-statement-num',
                    'jg-statement-amount',
                    { 'jg-statement-amount--negative': row.isRefund }
                  ]"
                >
                  {{ row.amountDisplay }}
                </span>
              </template>
            </t-table>
          </div>
        </section>

        <section v-if="includeInvoices" class="jg-statement-section">
          <h3>{{ sectionTitles.invoice }}</h3>
          <div class="jg-table-region jg-statement-table-wrap">
            <t-table
              row-key="rowKey"
              size="small"
              bordered
              :columns="invoiceColumns"
              :data="invoiceTableRows"
              :row-class-name="statementRowClassName"
              empty="截至基准日暂无已收合规发票记录"
            >
              <template #indexLabel="{ row }">
                <span :class="row.isTotal ? 'jg-statement-total-label' : 'jg-statement-num'">
                  {{ row.indexLabel }}
                </span>
              </template>
              <template #issueDate="{ row }">
                <JgDateText
                  v-if="!row.isTotal"
                  :value="row.issueDate"
                />
              </template>
              <template #invoiceNumber="{ row }">
                <span class="jg-statement-mono">{{ row.invoiceNumber }}</span>
              </template>
              <template #amountDisplay="{ row }">
                <span class="jg-statement-num jg-statement-amount">{{ row.amountDisplay }}</span>
              </template>
            </t-table>
          </div>
        </section>

        <section class="jg-statement-terms">
          <h4>对账口径与双方确认声明</h4>
          <div class="jg-statement-terms__body">
            <p class="jg-statement-terms__basis">{{ statement.basisNote }}</p>
            <ol class="jg-statement-terms__list">
              <li v-for="(clause, idx) in legalDeclarations" :key="idx">
                {{ clause }}
              </li>
            </ol>
          </div>
        </section>

        <section class="jg-statement-seals">
          <div class="jg-statement-seal-box">
            <h4>甲方核对确认（盖章）</h4>
            <div class="jg-statement-seal-body">
              <div class="jg-statement-seal-top">
                <p class="jg-statement-seal-party">单位名称：{{ statement.partyA }}</p>
                <div class="jg-statement-seal-opinion">
                  <span>核对结论：</span>
                  <div class="jg-statement-seal-opinion__choices">
                    <span>□ 核对无误，予以确认</span>
                    <span>□ 存在差异（另附书面说明）</span>
                  </div>
                </div>
              </div>
              <div class="jg-statement-seal-sign">
                <div class="jg-statement-seal-sign-row">
                  <span>经办人 / 授权代表签字：</span>
                  <span class="jg-statement-seal-sign-blank" />
                </div>
                <div class="jg-statement-seal-footer">
                  <span>（加盖公章或财务专用章）</span>
                  <span class="jg-statement-seal-date">
                    日期：<span
                      class="jg-statement-seal-date__blank jg-statement-seal-date__blank--year"
                      aria-hidden="true"
                    />年<span
                      class="jg-statement-seal-date__blank"
                      aria-hidden="true"
                    />月<span
                      class="jg-statement-seal-date__blank"
                      aria-hidden="true"
                    />日
                  </span>
                </div>
              </div>
            </div>
          </div>
          <div class="jg-statement-seal-box">
            <h4>乙方核对确认（盖章）</h4>
            <div class="jg-statement-seal-body">
              <div class="jg-statement-seal-top">
                <p class="jg-statement-seal-party">单位名称：{{ statement.partyB }}</p>
                <div class="jg-statement-seal-opinion">
                  <span>核对结论：</span>
                  <div class="jg-statement-seal-opinion__choices">
                    <span>□ 核对无误，予以确认</span>
                    <span>□ 存在差异（另附书面说明）</span>
                  </div>
                </div>
              </div>
              <div class="jg-statement-seal-sign">
                <div class="jg-statement-seal-sign-row">
                  <span>经办人 / 授权代表签字：</span>
                  <span class="jg-statement-seal-sign-blank" />
                </div>
                <div class="jg-statement-seal-footer">
                  <span>（加盖公章或财务专用章）</span>
                  <span class="jg-statement-seal-date">
                    日期：<span
                      class="jg-statement-seal-date__blank jg-statement-seal-date__blank--year"
                      aria-hidden="true"
                    />年<span
                      class="jg-statement-seal-date__blank"
                      aria-hidden="true"
                    />月<span
                      class="jg-statement-seal-date__blank"
                      aria-hidden="true"
                    />日
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>
      </article>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  downloadContractCounterpartyStatementPdf,
  fetchContractCounterpartyStatement,
  type CounterpartyStatementReadModel
} from "../../../api/counterparty-statement.api";
import { formatUnknownApiError } from "../../../api/error-message";
import JgDateText from "../../../components/JgDateText.vue";

const props = defineProps<{
  visible: boolean;
  contractKey: string;
  preloaded?: CounterpartyStatementReadModel | null;
}>();

const emit = defineEmits<{
  (event: "update:visible", value: boolean): void;
}>();

const FALLBACK_LEGAL_DECLARATIONS = [
  "双方经核对确认，本对账单所列截至对账基准日的合同金额、已生效结算、已付工程款（含实际付款、项目代付、借款抵扣及已退回款项）、当期应付未付余额及已收发票金额均属实无误；",
  "如存在已付欠票金额或已结算未收票金额，乙方应按原合同约定及国家税收管理规定及时向甲方补开合法合规的增值税发票；",
  "未到期扣留质保金按原合同约定，待质保期届满且无质量保修扣款情形后另行办理返还手续，不计入本次当期应付未付余额；",
  "本对账单仅作为截至对账基准日双方工程款项及发票往来的对账确认依据，不替代工程竣工结算/决算，亦不影响双方依据原合同享有的质量保修、违约索赔及其他合法权利义务；",
  "本对账单一式两份，甲乙双方各执一份，自双方授权代表签字并加盖公章（或财务专用章）之日起生效；正文超过一页时，双方须加盖骑缝章。"
] as const;

const SECTION_NUMERALS = ["一", "二", "三", "四", "五", "六"] as const;

function shanghaiYmdParts(date = new Date()): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day")
  };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function todayShanghaiDate(): string {
  const { year, month, day } = shanghaiYmdParts();
  return formatYmd(year, month, day);
}

function previousMonthEndDate(): string {
  const { year, month } = shanghaiYmdParts();
  const lastDay = new Date(Date.UTC(year, month - 1, 0));
  return formatYmd(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 1, lastDay.getUTCDate());
}

function previousYearEndDate(): string {
  const { year } = shanghaiYmdParts();
  return formatYmd(year - 1, 12, 31);
}

const datePresets = computed(() => [
  { key: "today", label: "今日", date: todayShanghaiDate() },
  { key: "prevMonthEnd", label: "上月末", date: previousMonthEndDate() },
  { key: "prevYearEnd", label: "上年末", date: previousYearEndDate() }
]);

const selectedAsOfDate = ref(props.preloaded?.asOfDate ?? todayShanghaiDate());
const includeInvoices = ref(true);
const statement = ref<CounterpartyStatementReadModel | null>(props.preloaded ?? null);
const loading = ref(false);
const errorMessage = ref("");
const pdfBusy = ref(false);
const pdfError = ref("");

const hasRetentionColumns = computed(() => {
  const doc = statement.value;
  if (!doc) return false;
  if (doc.hasRetentionWithheld) return true;
  if (BigInt(doc.summary.retentionWithheldCents || "0") > 0n) return true;
  return doc.settlements.some((item) => BigInt(item.retentionWithheldCents ?? "0") > 0n);
});

const hasRefunded = computed(() => {
  const cents = statement.value?.summary.refundedCents;
  return Boolean(cents && BigInt(cents) > 0n);
});

const isOverpaid = computed(() => {
  const doc = statement.value;
  if (!doc) return false;
  return doc.summary.isOverpaid ?? BigInt(doc.summary.payableUnpaidCents || "0") < 0n;
});

const invoiceRows = computed(() => statement.value?.invoices ?? []);

const legalDeclarations = computed(() =>
  statement.value?.legalDeclarations?.length
    ? statement.value.legalDeclarations
    : FALLBACK_LEGAL_DECLARATIONS
);

const sectionTitles = computed(() => {
  let cursor = 0;
  const next = (label: string) => `${SECTION_NUMERALS[cursor++] ?? cursor}、${label}`;
  const summary = next("款项与发票对账汇总");
  const supplemental = statement.value?.supplementalAgreements.length
    ? next("已生效补充协议明细")
    : "";
  const settlement = next("累计已生效结算明细");
  const payment = next("累计已付工程款明细");
  const invoice = includeInvoices.value ? next("已收合规发票明细") : "";
  return { summary, supplemental, settlement, payment, invoice };
});

const supplementalColumns = [
  { colKey: "sequenceLabel", title: "序号", width: 64, align: "center" as const },
  { colKey: "confirmedAt", title: "生效日期", width: 116, align: "center" as const },
  { colKey: "summary", title: "变更事项说明", minWidth: 260 },
  { colKey: "amountDeltaDisplay", title: "增减金额（元）", width: 142, align: "right" as const }
];

const settlementColumns = computed(() => {
  const base = [
    { colKey: "indexLabel", title: "序号", width: 64, align: "center" as const },
    { colKey: "effectiveDate", title: "生效日期", width: 116, align: "center" as const },
    { colKey: "code", title: "结算编号", width: 148 },
    { colKey: "periodLabel", title: "结算期次 / 说明", minWidth: 168 },
    { colKey: "amountDisplay", title: "结算金额（元）", width: 142, align: "right" as const }
  ];
  if (hasRetentionColumns.value) {
    base.push(
      { colKey: "retentionWithheldDisplay", title: "扣留质保金（元）", width: 136, align: "right" as const },
      { colKey: "payableAmountDisplay", title: "当期可付（元）", width: 132, align: "right" as const }
    );
  }
  return base;
});

const paymentColumns = [
  { colKey: "indexLabel", title: "序号", width: 64, align: "center" as const },
  { colKey: "paidDate", title: "付款日期", width: 116, align: "center" as const },
  { colKey: "payerCompanyName", title: "付款主体", minWidth: 185 },
  { colKey: "paymentMethodSummary", title: "付款方式与说明", minWidth: 210 },
  { colKey: "amountDisplay", title: "实付金额（元）", width: 142, align: "right" as const }
];

const invoiceColumns = [
  { colKey: "indexLabel", title: "序号", width: 64, align: "center" as const },
  { colKey: "issueDate", title: "开票日期", width: 116, align: "center" as const },
  { colKey: "invoiceNumber", title: "发票号码", minWidth: 185 },
  { colKey: "typeAndRate", title: "发票类型 / 税率", minWidth: 195 },
  { colKey: "amountDisplay", title: "价税合计（元）", width: 142, align: "right" as const }
];

const supplementalTableRows = computed(() => {
  const doc = statement.value;
  if (!doc?.supplementalAgreements.length) return [];
  return [
    ...doc.supplementalAgreements.map((item) => ({
      rowKey: `sup-${item.sequenceNo}`,
      sequenceLabel: `补协 #${item.sequenceNo}`,
      summary: item.summary,
      confirmedAt: item.confirmedAt ?? null,
      amountDeltaDisplay: item.amountDeltaDisplay,
      isTotal: false
    })),
    {
      rowKey: "sup-total",
      sequenceLabel: "合计",
      summary: `共 ${doc.supplementalAgreements.length} 份补充协议`,
      confirmedAt: "",
      amountDeltaDisplay: doc.summary.supplementalTotalDeltaDisplay,
      isTotal: true
    }
  ];
});

const settlementTableRows = computed(() => {
  const doc = statement.value;
  if (!doc?.settlements.length) return [];
  return [
    ...doc.settlements.map((item, idx) => ({
      rowKey: item.id,
      indexLabel: String(idx + 1),
      code: item.code,
      periodLabel: item.periodLabel,
      effectiveDate: item.effectiveDate ?? null,
      amountDisplay: item.amountDisplay,
      retentionWithheldDisplay: item.retentionWithheldDisplay ?? "0.00",
      payableAmountDisplay: item.payableAmountDisplay ?? item.amountDisplay,
      isTotal: false
    })),
    {
      rowKey: "set-total",
      indexLabel: "合计",
      code: `共 ${doc.settlements.length} 笔结算`,
      periodLabel: "",
      effectiveDate: "",
      amountDisplay: doc.summary.cumulativeEffectiveSettlementDisplay,
      retentionWithheldDisplay: doc.summary.retentionWithheldDisplay ?? "0.00",
      payableAmountDisplay:
        doc.summary.cumulativePayableDisplay ?? doc.summary.cumulativeEffectiveSettlementDisplay,
      isTotal: true
    }
  ];
});

const paymentTableRows = computed(() => {
  const doc = statement.value;
  if (!doc?.payments.length) return [];
  return [
    ...doc.payments.map((item, idx) => ({
      rowKey: item.id,
      indexLabel: String(idx + 1),
      paidDate: item.paidDate,
      payerCompanyName: item.payerCompanyName,
      paymentMethodSummary: item.paymentMethodSummary,
      amountDisplay: item.amountDisplay,
      isRefund: Boolean(item.isRefund),
      isTotal: false
    })),
    {
      rowKey: "pay-total",
      indexLabel: "净合计",
      paidDate: "",
      payerCompanyName: `共 ${doc.payments.length} 笔资金往来`,
      paymentMethodSummary: "",
      amountDisplay: doc.summary.cumulativePaidDisplay,
      isRefund: false,
      isTotal: true
    }
  ];
});

const invoiceTableRows = computed(() => {
  const doc = statement.value;
  const rows = doc?.invoices ?? [];
  if (!doc || !rows.length) return [];
  return [
    ...rows.map((item, idx) => ({
      rowKey: item.id,
      indexLabel: String(idx + 1),
      issueDate: item.issueDate,
      invoiceNumber: item.invoiceNumber,
      typeAndRate:
        item.taxRateDisplay && item.taxRateDisplay !== "—"
          ? `${item.invoiceTypeLabel}（${item.taxRateDisplay}）`
          : item.invoiceTypeLabel,
      amountDisplay: item.amountDisplay,
      isTotal: false
    })),
    {
      rowKey: "inv-total",
      indexLabel: "合计",
      issueDate: "",
      invoiceNumber: `共 ${rows.length} 张合规发票`,
      typeAndRate: "",
      amountDisplay: doc.summary.receivedInvoiceDisplay,
      isTotal: true
    }
  ];
});

function statementRowClassName({ row }: { row: { isTotal?: boolean; isRefund?: boolean } }) {
  if (row.isTotal) return "jg-statement-row--total";
  if (row.isRefund) return "jg-statement-row--refund";
  return "";
}

function applyDatePreset(date: string) {
  if (selectedAsOfDate.value === date && statement.value) return;
  selectedAsOfDate.value = date;
  void loadStatement();
}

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
      selectedAsOfDate.value,
      { includeInvoices: includeInvoices.value }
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

.jg-statement-toolbar__left,
.jg-statement-toolbar__date,
.jg-statement-toolbar__presets,
.jg-statement-toolbar__actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-wrap: wrap;
}

.jg-statement-toolbar__left {
  gap: var(--jg-space-md);
}

.jg-statement-toolbar__label {
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.jg-statement-toolbar__toggle {
  font-size: var(--jg-font-size-body);
}

.jg-statement-alert {
  margin-bottom: var(--jg-space-md);
}

.jg-statement-canvas {
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-statement-sheet {
  max-width: 840px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-xl);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  box-shadow: var(--jg-shadow-paper);
  color: var(--jg-color-text-primary);
}

.jg-statement-sheet__head {
  text-align: center;
}

.jg-statement-sheet__title {
  margin: 0;
  display: inline-block;
  padding: 0 var(--jg-space-lg) var(--jg-space-xs);
  font-family: "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif;
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  letter-spacing: 0.35em;
  text-indent: 0.35em;
  border-bottom: 3px double var(--jg-color-text-primary);
  line-height: var(--jg-line-height-tight);
}

.jg-statement-sheet__meta {
  margin-top: var(--jg-space-md);
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-sheet__meta > :first-child {
  text-align: left;
}

.jg-statement-sheet__meta > :nth-child(2) {
  text-align: center;
}

.jg-statement-sheet__meta > :last-child {
  text-align: right;
}

.jg-statement-sheet__meta strong {
  color: var(--jg-color-text-primary);
}

.jg-statement-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-top: 2px solid var(--jg-color-text-primary);
  border-left: 2px solid var(--jg-color-text-primary);
  border-right: 2px solid var(--jg-color-text-primary);
  border-bottom: 2px solid var(--jg-color-text-primary);
}

.jg-statement-cell {
  display: grid;
  grid-template-columns: 40% 60%;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
}

.jg-statement-cell:nth-child(2n),
.jg-statement-cell--full {
  border-right: none;
}

.jg-statement-cell--full {
  grid-column: 1 / -1;
  grid-template-columns: 20% 80%;
}

.jg-statement-cell dt {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  background: var(--jg-color-bg-muted);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-secondary);
  display: flex;
  align-items: center;
  justify-content: flex-start;
  text-align: left;
}

.jg-statement-cell dd {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
  overflow-wrap: break-word;
}

.jg-statement-section {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

.jg-statement-section h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  padding-left: var(--jg-space-sm);
  border-left: 3px solid var(--jg-color-text-primary);
}

.jg-statement-summary-box {
  border: 2px solid var(--jg-color-text-primary);
}

.jg-statement-summary-grid--divided {
  border-top: var(--jg-border-width-base) solid var(--jg-color-text-primary);
}

.jg-statement-summary-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.jg-statement-summary-cell {
  display: grid;
  grid-template-columns: 60% 40%;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
}

.jg-statement-summary-cell:nth-child(2n) {
  border-right: none;
}

.jg-statement-summary-cell dt {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  background: var(--jg-color-bg-muted);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  display: flex;
  align-items: center;
}

.jg-statement-summary-cell dd {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
}

.jg-statement-subnote {
  font-size: var(--jg-font-size-mini);
  font-weight: var(--jg-font-weight-regular);
  color: var(--jg-color-text-secondary);
}

.jg-statement-conclusion__row {
  display: grid;
  grid-template-columns: 30% 70%;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-strong);
}

.jg-statement-conclusion__row--primary {
  border-top: 2px solid var(--jg-color-text-primary);
  background: var(--jg-color-bg-subtle);
}

.jg-statement-conclusion__label {
  padding: var(--jg-space-sm-plus);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  background: var(--jg-color-bg-muted);
  display: flex;
  align-items: center;
}

.jg-statement-conclusion__row--primary .jg-statement-conclusion__label {
  background: var(--jg-color-bg-subtle);
}

.jg-statement-conclusion__value {
  padding: var(--jg-space-sm-plus);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  text-align: right;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.jg-statement-conclusion__uppercase {
  padding: var(--jg-space-sm-plus);
  font-size: var(--jg-font-size-stat);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
  letter-spacing: 1px;
}

.jg-statement-overpaid-badge {
  font-size: var(--jg-font-size-mini);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-danger);
  border: var(--jg-border-width-base) solid var(--jg-color-danger);
  padding: 0 var(--jg-space-xs);
}

.jg-statement-table-wrap {
  overflow-x: auto;
  border: 2px solid var(--jg-color-text-primary);
}

.jg-statement-table-wrap :deep(.t-table) {
  border: none;
}

.jg-statement-table-wrap :deep(.t-table__header th) {
  background: var(--jg-color-bg-subtle);
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}

.jg-statement-table-wrap :deep(.jg-statement-row--total td) {
  background: var(--jg-color-bg-subtle);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}

.jg-statement-table-wrap :deep(.jg-statement-row--refund td) {
  background: var(--jg-color-bg-danger-soft);
}

.jg-statement-total-label {
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}

.jg-statement-mono {
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-statement-num {
  font-variant-numeric: tabular-nums lining-nums;
}

.jg-statement-amount {
  font-weight: var(--jg-font-weight-semibold);
  white-space: nowrap;
}

.jg-statement-amount--negative {
  color: var(--jg-color-danger);
}

.jg-statement-terms {
  background: var(--jg-color-bg-surface);
  border: 2px solid var(--jg-color-text-primary);
}

.jg-statement-terms h4 {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}

.jg-statement-terms__body {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.jg-statement-terms__basis {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}

.jg-statement-terms__list {
  margin: 0;
  padding-left: var(--jg-space-lg-plus);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
  line-height: var(--jg-line-height-body);
}

.jg-statement-terms__list li + li {
  margin-top: var(--jg-space-xs);
}

.jg-statement-seals {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border: 2px solid var(--jg-color-text-primary);
}

.jg-statement-seal-box {
  display: flex;
  flex-direction: column;
}

.jg-statement-seal-box + .jg-statement-seal-box {
  border-left: var(--jg-border-width-base) solid var(--jg-color-border-strong);
}

.jg-statement-seal-box h4 {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-color-bg-subtle);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-bold);
  color: var(--jg-color-text-primary);
}

.jg-statement-seal-body {
  padding: var(--jg-space-md);
  min-height: 176px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--jg-space-lg);
}

.jg-statement-seal-party {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.jg-statement-seal-opinion {
  display: flex;
  align-items: flex-start;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: var(--jg-line-height-body);
}

.jg-statement-seal-opinion__choices {
  display: flex;
  flex-direction: column;
}

.jg-statement-seal-sign-row {
  display: flex;
  align-items: flex-end;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-md);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-primary);
}

.jg-statement-seal-sign-blank {
  flex: 1;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  height: 14px;
}

.jg-statement-seal-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.jg-statement-seal-date {
  display: inline-flex;
  align-items: baseline;
  white-space: nowrap;
}

.jg-statement-seal-date__blank {
  display: inline-block;
  width: 2em;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-strong);
  margin-inline: 0.15em;
}

.jg-statement-seal-date__blank--year {
  width: 3.2em;
}

@media (max-width: 767px) {
  .jg-statement-canvas {
    padding: var(--jg-space-sm);
  }

  .jg-statement-sheet {
    padding: var(--jg-space-md);
  }

  .jg-statement-sheet__meta {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
  }

  .jg-statement-sheet__meta > :first-child,
  .jg-statement-sheet__meta > :nth-child(2),
  .jg-statement-sheet__meta > :last-child {
    text-align: left;
  }

  .jg-statement-grid,
  .jg-statement-summary-grid,
  .jg-statement-seals,
  .jg-statement-conclusion__row {
    grid-template-columns: 1fr;
  }

  .jg-statement-cell,
  .jg-statement-summary-cell {
    grid-template-columns: 1fr;
    border-right: none;
  }

  .jg-statement-cell dt,
  .jg-statement-summary-cell dt,
  .jg-statement-conclusion__label {
    border-right: none;
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
    justify-content: flex-start;
    text-align: left;
  }

  .jg-statement-summary-cell dd {
    align-items: flex-start;
  }

  .jg-statement-conclusion__value {
    justify-content: flex-start;
    text-align: left;
    flex-wrap: wrap;
  }

  .jg-statement-seal-box + .jg-statement-seal-box {
    border-left: none;
    border-top: var(--jg-border-width-base) solid var(--jg-color-border-strong);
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

  .jg-statement-canvas {
    padding: 0;
    background: var(--jg-color-bg-surface);
    border: none;
  }

  .jg-statement-sheet {
    max-width: none;
    border: none;
    box-shadow: none;
    padding: 0;
  }

  .jg-statement-terms,
  .jg-statement-seals {
    break-inside: avoid;
    page-break-inside: avoid;
  }
}
</style>
