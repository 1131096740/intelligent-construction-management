<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { RouterLink, useRouter, type RouteLocationRaw } from "vue-router";
import { type PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  exportCompaniesMatrixExcel,
  fetchCompaniesMatrixReport,
  type CompaniesMatrixResponse,
  type CompanySubledgerSummaryRow,
  type InterCompanyMatrixRow
} from "../../../api/finance-reports.api";
import JgLedgerCard from "../../../components/JgLedgerCard.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgResultState from "../../../components/JgResultState.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  buildCompanyMatrixGridRows,
  findPairDirectedBreakdown,
  formatNetPairHeadline,
  formatReportYuan,
  formatReportYuanTitle,
  hasReportAmountValue,
  isNegativeYuan,
  isNonZeroYuan,
  reportAmountToneClass,
  reportPayableToneClass,
  resolveReportDrilldownTarget,
  sumReportYuanStrings,
  summarizeRegisteredBalances,
  type CompanyMatrixGridRow
} from "../finance-reports.helpers";

const compactRecords = useCompactViewport();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;

function mobileCompanyFacts(row: CompanySubledgerSummaryRow): JgMobileRecordFact[] {
  return [
    {
      key: "registeredBalance",
      label: "银行实盘余额",
      value:
        hasReportAmountValue(row.registeredBalanceYuan)
          ? formatReportYuan(row.registeredBalanceYuan)
          : "待核对"
    },
    { key: "confirmedRevenue", label: "已确认收入", amount: row.confirmedRevenueYuan },
    { key: "nonOperatingIncome", label: "营业外收入", amount: row.nonOperatingIncomeYuan ?? "0.00" },
    {
      key: "confirmedCost",
      label: "已确认成本",
      value: row.confirmedCostYuan !== null ? formatReportYuan(row.confirmedCostYuan) : "待核定"
    },
    {
      key: "operatingProfit",
      label: "经营毛利",
      value:
        row.operatingProfitYuan !== null
          ? formatReportYuan(row.operatingProfitYuan, { signed: true })
          : "待核定"
    },
    {
      key: "unpaidPayable",
      label: "应付未付",
      value: row.unpaidPayableYuan !== null ? formatReportYuan(row.unpaidPayableYuan) : "待核定"
    },
    { key: "invoiced", label: "已收项目进项票", amount: row.invoicedYuan },
    {
      key: "uninvoiced",
      label: "欠票金额",
      value: row.uninvoicedYuan !== null ? formatReportYuan(row.uninvoicedYuan) : "待核定"
    }
  ];
}

function mobileMatrixRowFacts(row: CompanyMatrixGridRow): JgMobileRecordFact[] {
  const companies = report.value?.companies ?? [];
  return companies
    .filter((company) => row.cells[company.companyId])
    .map((company) => {
      const cell = row.cells[company.companyId]!;
      return {
        key: company.companyId,
        label: `欠 ${company.companyName}`,
        value: `${formatReportYuan(cell.totalDebtYuan)}（互转 ${formatReportYuan(cell.transferLoanYuan)} / 代付 ${formatReportYuan(cell.proxyPaymentYuan)} / 抵扣 ${formatReportYuan(cell.outboundLoanOffsetYuan)} / 垫资 ${formatReportYuan(cell.companyAdvanceYuan ?? "0.00")}）`,
        fullWidth: true
      };
    });
}

function mobileMatrixDetailFacts(row: InterCompanyMatrixDetailRow): JgMobileRecordFact[] {
  return [
    { key: "transferLoan", label: "互转未还本金", amount: row.transferLoanYuan },
    { key: "proxyPayment", label: "跨公司代付净额", amount: row.proxyPaymentYuan },
    { key: "outboundLoanOffset", label: "抵扣出借净额", amount: row.outboundLoanOffsetYuan },
    { key: "companyAdvance", label: "公司间垫资未还", amount: row.companyAdvanceYuan ?? "0.00" }
  ];
}

const router = useRouter();

const loading = ref(false);
const exporting = ref(false);
const loadError = ref("");
const report = ref<CompaniesMatrixResponse | null>(null);

interface CompanyKpiCard {
  label: string;
  value: string;
  meta?: string;
  tone: string;
  hint: string;
  to: RouteLocationRaw | null;
}

const summaryCards = computed<CompanyKpiCard[]>(() => {
  if (!report.value) return [];
  const companies = report.value.companies;
  const balanceSummary = summarizeRegisteredBalances(
    companies.map((item) => item.registeredBalanceYuan)
  );
  const profitSummary = summarizeRegisteredBalances(
    companies.map((item) => item.operatingProfitYuan)
  );
  const unpaidSummary = summarizeRegisteredBalances(
    companies.map((item) => item.unpaidPayableYuan)
  );
  const totalNetDebt = sumReportYuanStrings(report.value.netPairs.map((pair) => pair.netAmountYuan));
  const companyBalanceCard = (() => {
    if (balanceSummary.pendingCount > 0) {
      const verifiedPart =
        balanceSummary.verifiedCount > 0 && balanceSummary.totalYuan !== null
          ? `（已核账户实盘合计 ${formatReportYuan(balanceSummary.totalYuan)}）`
          : "";
      return {
        label: "银行实盘余额合计（不含公共现金）",
        value: `待核对（已核 ${balanceSummary.verifiedCount}/${balanceSummary.totalCount} 户）`,
        meta: `仅统计公司对公户，另有 ${balanceSummary.pendingCount} 户待核对${verifiedPart}`,
        tone: "fr-amount--muted",
        hint: "查看内部银行",
        to: { path: "/资金账户/内部银行总表" } as RouteLocationRaw
      };
    }
    return {
      label: "银行实盘余额合计（不含公共现金）",
      value: balanceSummary.displayValue,
      meta: "仅统计我方公司对公户（不含公共现金）",
      tone: balanceSummary.totalYuan === null ? "fr-amount--muted" : "fr-amount--brand",
      hint: "查看内部银行",
      to: { path: "/资金账户/内部银行总表" } as RouteLocationRaw
    };
  })();
  const rawCards: Array<{
    label: string;
    value: string;
    meta?: string;
    tone: string;
    hint: string;
    to: RouteLocationRaw;
  }> = [
    companyBalanceCard,
    {
      label: "各公司经营毛利合计",
      value:
        profitSummary.totalYuan === null
          ? "待核定"
          : formatReportYuan(profitSummary.totalYuan, { signed: true }),
      meta:
        profitSummary.pendingCount > 0
          ? `含 ${profitSummary.pendingCount} 家待核定公司`
          : undefined,
      tone:
        profitSummary.totalYuan === null
          ? "fr-amount--muted"
          : reportAmountToneClass(profitSummary.totalYuan),
      hint: "多项目经营对比",
      to: { path: "/财务报表中心", query: { tab: "projects" } }
    },
    {
      label: "应付未付合计",
      value:
        unpaidSummary.totalYuan === null
          ? "待核定"
          : formatReportYuan(unpaidSummary.totalYuan),
      meta:
        unpaidSummary.pendingCount > 0
          ? `含 ${unpaidSummary.pendingCount} 家待核定公司`
          : undefined,
      tone:
        unpaidSummary.totalYuan === null
          ? "fr-amount--muted"
          : reportPayableToneClass(unpaidSummary.totalYuan),
      hint: "钻取付款台账",
      to: { path: "/付款管理" }
    },
    {
      label: "法人间待轧差总额",
      value: formatReportYuan(totalNetDebt),
      tone: "fr-amount--neutral",
      hint: "查看公司互转",
      to: { path: "/公司互转台账" }
    }
  ];
  return rawCards.map((card) => {
    const resolved = resolveReportDrilldownTarget({
      router,
      userRoles: auth?.user,
      to: card.to,
      hint: card.hint
    });
    return {
      label: card.label,
      value: card.value,
      meta: card.meta,
      tone: card.tone,
      hint: resolved.hint,
      to: resolved.to
    };
  });
});

const companyColumns: PrimaryTableCol<CompanySubledgerSummaryRow>[] = [
  { colKey: "companyName", title: "我方公司主体", minWidth: 210, fixed: "left" },
  { colKey: "registeredBalanceYuan", title: "银行实盘余额", width: 176, align: "right" },
  { colKey: "confirmedRevenueYuan", title: "已确认收入", width: 164, align: "right" },
  { colKey: "nonOperatingIncomeYuan", title: "营业外收入", width: 164, align: "right" },
  { colKey: "confirmedCostYuan", title: "已确认成本", width: 164, align: "right" },
  { colKey: "operatingProfitYuan", title: "经营毛利", width: 164, align: "right" },
  { colKey: "unpaidPayableYuan", title: "应付未付", width: 164, align: "right" },
  { colKey: "invoicedYuan", title: "已收项目进项票", width: 164, align: "right" },
  { colKey: "uninvoicedYuan", title: "欠票金额", width: 164, align: "right" },
  { colKey: "netInterCompanyReceivableYuan", title: "净内部应收 / 应付", width: 200, align: "right" }
];

const matrixGridRows = computed<CompanyMatrixGridRow[]>(() =>
  report.value
    ? buildCompanyMatrixGridRows(report.value.companies, report.value.matrix)
    : []
);

const matrixGridColumns = computed<PrimaryTableCol<CompanyMatrixGridRow>[]>(() => {
  const companies = report.value?.companies ?? [];
  return [
    {
      colKey: "debtorCompanyName",
      title: "欠款方（行）/ 债权方（列）",
      minWidth: 210,
      fixed: "left"
    },
    ...companies.map((company) => ({
      colKey: `creditor_${company.companyId}`,
      title: company.companyName,
      minWidth: 210,
      align: "right" as const
    }))
  ];
});

interface InterCompanyMatrixDetailRow extends InterCompanyMatrixRow {
  pairKey: string;
}

const activeMatrixRows = computed<InterCompanyMatrixDetailRow[]>(() =>
  (report.value?.matrix ?? [])
    .filter(
      (row) =>
        isNonZeroYuan(row.totalDebtYuan) ||
        isNonZeroYuan(row.transferLoanYuan) ||
        isNonZeroYuan(row.proxyPaymentYuan) ||
        isNonZeroYuan(row.outboundLoanOffsetYuan) ||
        isNonZeroYuan(row.companyAdvanceYuan)
    )
    .map((row) => ({
      ...row,
      pairKey: `${row.debtorCompanyId}::${row.creditorCompanyId}`
    }))
);

const matrixDetailColumns: PrimaryTableCol<InterCompanyMatrixDetailRow>[] = [
  { colKey: "debtorCompanyName", title: "欠款方公司", minWidth: 170 },
  { colKey: "creditorCompanyName", title: "债权方公司", minWidth: 170 },
  { colKey: "transferLoanYuan", title: "公司互转未还本金", width: 168, align: "right" },
  { colKey: "proxyPaymentYuan", title: "跨公司代付净额", width: 164, align: "right" },
  { colKey: "outboundLoanOffsetYuan", title: "跨公司抵扣出借净额", width: 176, align: "right" },
  { colKey: "companyAdvanceYuan", title: "公司间垫资未还", width: 164, align: "right" },
  { colKey: "totalDebtYuan", title: "欠款合计", width: 164, align: "right" }
];

async function loadReport() {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await fetchCompaniesMatrixReport();
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载公司主体分账与法人往来矩阵表失败");
  } finally {
    loading.value = false;
  }
}

async function handleExportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const result = await exportCompaniesMatrixExcel();
    toastSuccess(`已导出公司分账与往来矩阵表：${result.fileName}`);
  } catch (error) {
    toastError(formatUnknownApiError(error, "导出公司分账与往来矩阵表失败"));
  } finally {
    exporting.value = false;
  }
}

onMounted(() => {
  void loadReport();
});
</script>

<template>
  <div class="fr-tab-panel">
    <div class="fr-action-strip">
      <p class="fr-action-strip__note">
        自动汇总全部启用中我方公司及仍有未结往来的停用公司独立分账经营情况，以及公司互转未还本金、跨公司代付、跨公司抵扣对外出借、公司间垫资四项法人往来。
      </p>
      <t-button
        theme="primary"
        :loading="exporting"
        @click="handleExportExcel"
      >
        一键导出 Excel（双工作表）
      </t-button>
    </div>

    <JgResultState
      v-if="loadError"
      type="error"
      title="公司分账与法人往来矩阵加载失败"
      :description="loadError"
      action-label="重新加载"
      @action="loadReport"
    />

    <template v-else>
      <section
        v-if="report"
        class="fr-kpi-grid fr-kpi-grid--four"
        aria-label="公司分账汇总指标"
      >
        <template
          v-for="item in summaryCards"
          :key="item.label"
        >
          <RouterLink
            v-if="item.to"
            :to="item.to"
            class="fr-kpi-link"
            :aria-label="`${item.label} ${item.value}，${item.hint}`"
          >
            <t-card
              class="fr-kpi-card fr-kpi-card--interactive"
              :bordered="true"
            >
              <div class="fr-kpi-card__head">
                <span class="fr-kpi-card__label">{{ item.label }}</span>
                <span
                  class="fr-kpi-card__arrow"
                  aria-hidden="true"
                >→</span>
              </div>
              <div
                class="fr-kpi-card__value fr-mono"
                :class="item.tone"
              >
                {{ item.value }}
              </div>
              <div
                v-if="item.meta"
                class="fr-kpi-card__meta"
              >
                {{ item.meta }}
              </div>
              <div class="fr-kpi-card__hint">{{ item.hint }}</div>
            </t-card>
          </RouterLink>
          <div
            v-else
            class="fr-kpi-link fr-kpi-link--readonly"
            :aria-label="`${item.label} ${item.value}，${item.hint}`"
          >
            <t-card
              class="fr-kpi-card"
              :bordered="true"
            >
              <div class="fr-kpi-card__head">
                <span class="fr-kpi-card__label">{{ item.label }}</span>
              </div>
              <div
                class="fr-kpi-card__value fr-mono"
                :class="item.tone"
              >
                {{ item.value }}
              </div>
              <div
                v-if="item.meta"
                class="fr-kpi-card__meta"
              >
                {{ item.meta }}
              </div>
              <div class="fr-kpi-card__hint">{{ item.hint }}</div>
            </t-card>
          </div>
        </template>
      </section>

      <JgLedgerCard
        title="一、各公司主体独立分账汇总"
        description="净内部应收 / 应付为正表示其他我方公司净欠本公司，为负表示本公司净欠其他我方公司；已收项目进项票已合并期初已收票、合同收票登记及历史项目进项票（已扣红冲）。"
      >
        <div
          v-if="compactRecords"
          class="fr-mobile-card-list"
        >
          <template v-if="report?.companies.length">
            <JgMobileRecordCard
              v-for="row in report.companies"
              :key="row.companyId"
              :title="row.companyName"
              :subtitle="row.asOfDate ? `核对日 ${row.asOfDate}` : undefined"
              :amount="row.netInterCompanyReceivableYuan"
              amount-label="净内部应收 / 应付"
              amount-tone="auto"
              :facts="mobileCompanyFacts(row)"
            />
          </template>
          <JgResultState
            v-else
            empty-title="暂无启用中的我方公司主体"
          />
        </div>
        <div
          v-else
          class="jg-table-region jg-table-region--wide"
        >
          <JgLedgerTable
            row-key="companyId"
            :data="report?.companies ?? []"
            :columns="companyColumns"
            :loading="loading"
            :show-toolbar="false"
            scroll-mode="natural"
            empty="暂无启用中的我方公司主体"
          >
          <template #companyName="{ row }">
            <div class="fr-company-name-cell">
              <span class="fr-company-name">{{ row.companyName }}</span>
              <t-tag
                v-if="row.isActive === false"
                size="small"
                variant="light"
                theme="default"
              >
                已停用
              </t-tag>
              <t-tag
                v-if="row.dataIncomplete"
                size="small"
                variant="light"
                theme="warning"
              >
                数据待补充
              </t-tag>
            </div>
          </template>
          <template #registeredBalanceYuan="{ row }">
            <div class="fr-balance-cell">
              <span class="fr-mono fr-amount-strong">
                {{
                  hasReportAmountValue(row.registeredBalanceYuan)
                    ? formatReportYuan(row.registeredBalanceYuan)
                    : "待核对"
                }}
              </span>
              <span
                v-if="row.asOfDate"
                class="fr-balance-cell__date"
              >
                核对日 {{ row.asOfDate }}
              </span>
            </div>
          </template>
          <template #confirmedRevenueYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.confirmedRevenueYuan) }}</span>
          </template>
          <template #nonOperatingIncomeYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.nonOperatingIncomeYuan ?? "0.00") }}</span>
          </template>
          <template #confirmedCostYuan="{ row }">
            <span
              class="fr-mono"
              :class="row.confirmedCostYuan === null ? 'fr-muted' : ''"
            >
              {{ row.confirmedCostYuan !== null ? formatReportYuan(row.confirmedCostYuan) : "待核定" }}
            </span>
          </template>
          <template #operatingProfitYuan="{ row }">
            <span
              class="fr-mono fr-amount-strong"
              :class="
                row.operatingProfitYuan === null
                  ? 'fr-muted'
                  : reportAmountToneClass(row.operatingProfitYuan)
              "
            >
              {{
                row.operatingProfitYuan !== null
                  ? formatReportYuan(row.operatingProfitYuan, { signed: true })
                  : "待核定"
              }}
            </span>
          </template>
          <template #unpaidPayableYuan="{ row }">
            <span
              class="fr-mono"
              :class="
                row.unpaidPayableYuan === null
                  ? 'fr-muted'
                  : reportPayableToneClass(row.unpaidPayableYuan)
              "
              :title="formatReportYuanTitle(row.unpaidPayableYuan)"
            >
              {{ row.unpaidPayableYuan !== null ? formatReportYuan(row.unpaidPayableYuan) : "待核定" }}
            </span>
          </template>
          <template #invoicedYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.invoicedYuan) }}</span>
          </template>
          <template #uninvoicedYuan="{ row }">
            <span
              class="fr-mono"
              :class="row.uninvoicedYuan === null ? 'fr-muted' : ''"
            >
              {{ row.uninvoicedYuan !== null ? formatReportYuan(row.uninvoicedYuan) : "待核定" }}
            </span>
          </template>
          <template #netInterCompanyReceivableYuan="{ row }">
            <span
              class="fr-mono fr-amount-strong"
              :class="reportAmountToneClass(row.netInterCompanyReceivableYuan)"
            >
              {{ formatReportYuan(row.netInterCompanyReceivableYuan, { signed: true }) }}
            </span>
          </template>
          </JgLedgerTable>
        </div>
      </JgLedgerCard>

      <JgLedgerCard
        title="二、法人间净欠款结算建议"
        description="按两两公司对冲互欠后的净额自动给出结算方向，并列示互转本金、跨公司代付、跨公司抵扣、公司间垫资四项构成。"
      >
        <div
          v-if="(report?.netPairs.length ?? 0) > 0"
          class="fr-pair-grid"
        >
          <t-card
            v-for="pair in report?.netPairs ?? []"
            :key="`${pair.companyAId}-${pair.companyBId}`"
            class="fr-pair-card"
            :bordered="true"
          >
            <div class="fr-pair-card__head">
              <strong class="fr-pair-card__headline">{{ formatNetPairHeadline(pair) }}</strong>
              <t-tag
                size="small"
                variant="light"
                :theme="isNonZeroYuan(pair.netAmountYuan) ? 'warning' : 'success'"
              >
                {{ isNonZeroYuan(pair.netAmountYuan) ? "待轧差结算" : "已结清" }}
              </t-tag>
            </div>
            <div class="fr-pair-card__directions">
              <div class="fr-pair-card__line">
                <span>{{ pair.companyAName }} 欠 {{ pair.companyBName }}</span>
                <span class="fr-mono">{{ formatReportYuan(pair.aOwesBYuan) }}</span>
              </div>
              <div
                v-if="findPairDirectedBreakdown(pair, report?.matrix ?? []).aToB"
                class="fr-pair-card__breakdown"
              >
                互转 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).aToB?.transferLoanYuan) }}
                · 代付 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).aToB?.proxyPaymentYuan) }}
                · 抵扣 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).aToB?.outboundLoanOffsetYuan) }}
                · 垫资 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).aToB?.companyAdvanceYuan ?? "0.00") }}
              </div>
              <div class="fr-pair-card__line">
                <span>{{ pair.companyBName }} 欠 {{ pair.companyAName }}</span>
                <span class="fr-mono">{{ formatReportYuan(pair.bOwesAYuan) }}</span>
              </div>
              <div
                v-if="findPairDirectedBreakdown(pair, report?.matrix ?? []).bToA"
                class="fr-pair-card__breakdown"
              >
                互转 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).bToA?.transferLoanYuan) }}
                · 代付 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).bToA?.proxyPaymentYuan) }}
                · 抵扣 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).bToA?.outboundLoanOffsetYuan) }}
                · 垫资 {{ formatReportYuan(findPairDirectedBreakdown(pair, report?.matrix ?? []).bToA?.companyAdvanceYuan ?? "0.00") }}
              </div>
            </div>
          </t-card>
        </div>
        <p
          v-else
          class="fr-empty-note"
        >
          当前少于两家启用公司，暂无两两法人净欠款对冲建议。
        </p>
      </JgLedgerCard>

      <JgLedgerCard
        title="三、法人间往来矩阵表（行欠列金额）"
        description="表格按「行公司欠列公司」展示，每个单元格同时拆解互转、代付、抵扣、垫资四项来源。"
      >
        <div
          v-if="compactRecords"
          class="fr-mobile-card-list"
        >
          <template v-if="matrixGridRows.length">
            <JgMobileRecordCard
              v-for="row in matrixGridRows"
              :key="row.debtorCompanyId"
              :title="`${row.debtorCompanyName}（欠款方）`"
              :facts="mobileMatrixRowFacts(row)"
            />
          </template>
          <JgResultState
            v-else
            empty-title="暂无公司往来矩阵数据"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="debtorCompanyId"
          :data="matrixGridRows"
          :columns="matrixGridColumns"
          :loading="loading"
          :show-toolbar="false"
          scroll-mode="natural"
          empty="暂无公司往来矩阵数据"
        >
          <template #debtorCompanyName="{ row }">
            <span class="fr-company-name">{{ row.debtorCompanyName }}</span>
          </template>
          <template
            v-for="company in report?.companies ?? []"
            :key="company.companyId"
            #[`creditor_${company.companyId}`]="{ row }"
          >
            <div
              v-if="row.cells[company.companyId]"
              class="fr-matrix-cell"
            >
              <span
                class="fr-mono fr-amount-strong"
                :class="reportPayableToneClass(row.cells[company.companyId]?.totalDebtYuan)"
                :title="formatReportYuanTitle(row.cells[company.companyId]?.totalDebtYuan)"
              >
                {{ formatReportYuan(row.cells[company.companyId]?.totalDebtYuan) }}
              </span>
              <span
                v-if="isNonZeroYuan(row.cells[company.companyId]?.totalDebtYuan)"
                class="fr-matrix-cell__sub"
              >
                互转 {{ formatReportYuan(row.cells[company.companyId]?.transferLoanYuan) }}
                / 代付 {{ formatReportYuan(row.cells[company.companyId]?.proxyPaymentYuan) }}
                / 抵扣 {{ formatReportYuan(row.cells[company.companyId]?.outboundLoanOffsetYuan) }}
                / 垫资 {{ formatReportYuan(row.cells[company.companyId]?.companyAdvanceYuan ?? "0.00") }}
              </span>
            </div>
            <span
              v-else
              class="fr-muted"
            >
              —
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>

      <JgLedgerCard
        v-if="activeMatrixRows.length > 0"
        title="四、法人间往来四项来源明细"
        description="仅列出存在往来余额的定向欠款记录，涵盖互转、代付、抵扣出借与公司间垫资，便于财务逐项核对。"
      >
        <div
          v-if="compactRecords"
          class="fr-mobile-card-list"
        >
          <JgMobileRecordCard
            v-for="row in activeMatrixRows"
            :key="row.pairKey"
            :title="`${row.debtorCompanyName} 欠 ${row.creditorCompanyName}`"
            :amount="row.totalDebtYuan"
            amount-label="欠款合计"
            :amount-tone="isNegativeYuan(row.totalDebtYuan) ? 'risk' : 'outflow'"
            :facts="mobileMatrixDetailFacts(row)"
          />
        </div>
        <JgLedgerTable
          v-else
          row-key="pairKey"
          :data="activeMatrixRows"
          :columns="matrixDetailColumns"
          :loading="loading"
          :show-toolbar="false"
          scroll-mode="natural"
          empty="暂无非零往来明细"
        >
          <template #transferLoanYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.transferLoanYuan) }}</span>
          </template>
          <template #proxyPaymentYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.proxyPaymentYuan) }}</span>
          </template>
          <template #outboundLoanOffsetYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.outboundLoanOffsetYuan) }}</span>
          </template>
          <template #companyAdvanceYuan="{ row }">
            <span class="fr-mono">{{ formatReportYuan(row.companyAdvanceYuan ?? "0.00") }}</span>
          </template>
          <template #totalDebtYuan="{ row }">
            <span
              class="fr-mono fr-amount-strong"
              :class="reportPayableToneClass(row.totalDebtYuan)"
              :title="formatReportYuanTitle(row.totalDebtYuan)"
            >
              {{ formatReportYuan(row.totalDebtYuan) }}
            </span>
          </template>
        </JgLedgerTable>
      </JgLedgerCard>
    </template>
  </div>
</template>

<style scoped>
.fr-tab-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.fr-kpi-grid {
  display: grid;
  gap: var(--jg-space-md);
}

.fr-kpi-grid--four {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.fr-kpi-link {
  display: block;
  min-width: 0;
  color: inherit;
  text-decoration: none;
  border-radius: var(--jg-radius-panel);
}

.fr-kpi-card--interactive {
  height: 100%;
  cursor: pointer;
  transition:
    border-color var(--jg-duration-fast) var(--jg-ease-standard),
    background-color var(--jg-duration-fast) var(--jg-ease-standard),
    transform var(--jg-duration-fast) var(--jg-ease-standard);
}

.fr-kpi-link:hover .fr-kpi-card--interactive,
.fr-kpi-link:focus-visible .fr-kpi-card--interactive {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-subtle);
  transform: translateY(-1px);
}

.fr-kpi-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  margin-bottom: var(--jg-space-xs);
}

.fr-kpi-card__label {
  font-size: var(--jg-font-size-summary-label);
  color: var(--jg-color-text-secondary);
}

.fr-kpi-card__arrow {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  transition:
    transform var(--jg-duration-fast) var(--jg-ease-standard),
    color var(--jg-duration-fast) var(--jg-ease-standard);
}

.fr-kpi-link:hover .fr-kpi-card__arrow,
.fr-kpi-link:focus-visible .fr-kpi-card__arrow {
  color: var(--jg-color-brand);
  transform: translateX(2px);
}

.fr-kpi-card__value {
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--jg-color-text-primary);
}

.fr-kpi-card__meta {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-warning);
}

.fr-kpi-card__hint {
  margin-top: var(--jg-space-xs);
  font-size: var(--jg-font-size-mini);
  color: var(--jg-color-text-tertiary);
}

.fr-kpi-link:hover .fr-kpi-card__hint,
.fr-kpi-link:focus-visible .fr-kpi-card__hint {
  color: var(--jg-color-brand);
}

.fr-amount--brand {
  color: var(--jg-color-brand);
}

.fr-action-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.fr-action-strip__note {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.fr-company-name-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.fr-company-name {
  font-weight: var(--jg-font-weight-medium);
  color: var(--jg-color-text-primary);
}

.fr-balance-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--jg-space-xs);
}

.fr-balance-cell__date {
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--jg-color-text-tertiary);
}

.fr-pair-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.fr-pair-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  margin-bottom: var(--jg-space-sm);
}

.fr-pair-card__headline {
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.fr-pair-card__directions {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.fr-pair-card__line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-secondary);
}

.fr-pair-card__line > span:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}

.fr-pair-card__breakdown {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  padding-bottom: var(--jg-space-xs);
}

.fr-matrix-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--jg-space-xs);
}

.fr-matrix-cell__sub {
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  color: var(--jg-color-text-tertiary);
}

.fr-empty-note {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.fr-mono {
  font-family: var(--jg-font-family-sans);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

.fr-amount-strong {
  font-weight: var(--jg-font-weight-semibold);
}

.fr-amount--positive {
  color: var(--jg-status-success-ink);
}

.fr-amount--negative {
  color: var(--jg-color-danger);
}

.fr-amount--neutral {
  color: var(--jg-color-text-primary);
}

.fr-amount--muted {
  color: var(--jg-color-text-tertiary);
}

.fr-muted {
  color: var(--jg-color-text-tertiary);
}

@media (max-width: 1280px) {
  .fr-pair-grid,
  .fr-kpi-grid--four {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .fr-pair-grid,
  .fr-kpi-grid--four {
    grid-template-columns: minmax(0, 1fr);
  }

  .fr-kpi-grid--four .fr-kpi-card__value {
    font-size: clamp(17px, 4.6vw, 20px);
  }
}

.fr-mobile-card-list {
  display: grid;
  gap: var(--jg-space-sm);
}
</style>
