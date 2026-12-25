<script setup lang="ts">
import {exportCompanyTransfers} from "../api/company-transfer.api";
import { onBeforeUnmount, ref, watch } from "vue";
import { fetchContractFinancialBalances, type OperatingProjectionAggregateReadModel } from "../api/core-flow-read.api";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import { centsTextToYuanText, formatYuanDisplay } from "../lib/money";
import { formatUnknownApiError } from "../api/error-message";
const props = defineProps<{ projectId?: string; companyEntityId?: string; asOf?: string }>();
const data = ref<OperatingProjectionAggregateReadModel | null>(null);
const error = ref("");
const busy = ref(false);
let generation = 0;
async function load() {
 const request = ++generation; data.value = null; error.value = "";
 busy.value = true;
 try { const result = await fetchContractFinancialBalances(props); if(request === generation) data.value = result; }
 catch(cause) { if(request === generation) error.value = formatUnknownApiError(cause,"财务余额读取失败，请重试"); }
 finally { if(request === generation) busy.value = false; }
}
defineExpose({ refresh: load });
watch(() => [props.projectId,props.companyEntityId,props.asOf],load,{immediate:true});
onBeforeUnmount(() => { generation++; });
async function exportTransfers(){try{await exportCompanyTransfers({projectsOnly:"true",...props.projectId?{projectId:props.projectId}:{},...props.companyEntityId?{companyId:props.companyEntityId}:{},...props.asOf?{asOf:props.asOf}:{}});}catch(e){error.value=formatUnknownApiError(e,"互转余额导出失败");}}
function amount(value: string) { return centsTextToYuanText(value); }
function isNonZeroCents(value: string | null | undefined): boolean {
  if (value == null) return false;
  const trimmed = value.trim();
  if (!/^-?\d+$/u.test(trimmed)) return false;
  return BigInt(trimmed) !== 0n;
}
function hasLegacyTransferBalance(item: { legacyReceivableCents?: string | null; legacyPayableCents?: string | null }): boolean {
  return isNonZeroCents(item.legacyReceivableCents) || isNonZeroCents(item.legacyPayableCents);
}
function checkedAmount(cents: string | null, yuan?: string | null) {
  if (yuan !== undefined) {
    return yuan === null ? "待核对" : `${formatYuanDisplay(yuan, { currencyPrefix: "" })} 元`;
  }
  return cents === null ? "待核对" : `${amount(cents)} 元`;
}
</script>
<template>
  <section
    aria-label="分类财务余额"
    class="financial-balances"
  >
    <div class="financial-balances__head">
      <div class="financial-balances__title-group">
        <h3>{{ companyEntityId ? (projectId ? '所选公司在本项目的余额' : '所选公司在授权项目的余额') : (projectId ? '项目应收应付与内部往来' : '授权项目应收应付与内部往来') }}</h3>
        <p class="financial-balances__desc">
          已确认债务减有效核销形成余额；付款申请、批准额度和合同承诺不作为已付款。对上往来不重复计入项目收入或成本。
        </p>
      </div>
      <div class="financial-balances__links">
        <JgBusinessRecordLink
          class="financial-balances__link"
          :to="{ path: '/公司互转台账', query: { projectId, companyId: companyEntityId, asOf } }"
          label="查看公司互转、在途及往来台账"
          :new-tab="true"
        />
        <JgBusinessRecordLink
          :new-tab="true"
          :to="{ path: '/资金执行案件', query: { projectId } }"
          label="收付款匹配与核销"
        />
      </div>
    </div>

    <t-loading :loading="busy" :delay="200">
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      />
      <template v-if="data && data.asOf && data.integrity && data.operating && data.actualFunds">
        <div class="financial-balances__meta-bar">
          <span>业务基准日：{{ data.asOf.businessDate }} · {{ data.integrity.statusLabel }} · 金额单位：元</span>
          <span v-if="companyEntityId">此处为公司主体余额；项目整体利润不重复归属于各参与公司。</span>
        </div>

        <t-alert
          v-if="!data.integrity.moneyComplete"
          theme="warning"
          message="当前资料不完整，以下为已纳入事实的余额，不能当作全部余额。"
        />
        <p
          v-for="notice in data.integrity.notices"
          :key="notice"
          class="financial-balances__notice"
        >
          {{ notice }}
        </p>

        <div class="financial-balances__summary-strip">
          <p class="financial-balances__kpi">
            <span>{{ companyEntityId ? "应收余额：" : "对外应收：" }}</span><strong>{{ checkedAmount(data.operating.receivableCents, data.operating.receivableYuan) }}</strong>
          </p>
          <p class="financial-balances__kpi">
            <span>应付余额：</span><strong>{{ checkedAmount(data.operating.payableCents) }}</strong>
          </p>
          <p
            v-if="!companyEntityId"
            class="financial-balances__kpi"
          >
            <span>对上内部应收：</span><strong>{{ checkedAmount(data.operating.internalReceivableCents ?? null, data.operating.internalReceivableYuan) }}</strong><small>（项目合并单列）</small>
          </p>
          <p class="financial-balances__kpi">
            <span>{{ companyEntityId ? '该公司项目资金：' : '我方公司项目资金合计：' }}</span><strong class="financial-balances__amount">{{ amount(data.actualFunds.companyProjectFundsCents) }} 元</strong><small>；代垫：<span class="financial-balances__amount">{{ amount(data.actualFunds.companyAdvanceForProjectCents) }} 元</span></small>
          </p>
        </div>

        <div
          v-if="(data.relationshipTotals ?? []).length"
          class="financial-balances__rows"
        >
          <article
            v-for="row in data.relationshipTotals ?? []"
            :key="row.relationship"
            class="financial-balances__card"
          >
            <strong class="financial-balances__card-title">{{ row.label }}</strong>
            <div class="financial-balances__kv">
              <p class="financial-balances__kv-line">
                <span>确认成本：</span><strong class="financial-balances__amount">{{ row.confirmedCostYuan == null ? checkedAmount(row.confirmedCostCents) : `${formatYuanDisplay(row.confirmedCostYuan, { currencyPrefix: "" })} 元` }}</strong>
              </p>
              <p class="financial-balances__kv-line">
                <span>应收余额：</span><strong class="financial-balances__amount">{{ checkedAmount(row.receivableCents, row.receivableYuan) }}</strong>
              </p>
              <p class="financial-balances__kv-line">
                <span>应付余额：</span><strong class="financial-balances__amount">{{ checkedAmount(row.payableCents) }}</strong>
              </p>
              <p class="financial-balances__kv-line">
                <span>代付往来应收：</span><strong class="financial-balances__amount">{{ amount(row.interSubjectReceivableCents) }} 元</strong><span>；应还代付款：</span><strong class="financial-balances__amount">{{ amount(row.interSubjectPayableCents) }} 元</strong>
              </p>
            </div>
          </article>
        </div>

        <section
          v-if="data.companyTransferBalances?.length"
          aria-label="公司借款往来分项"
          class="financial-balances__transfers"
        >
          <div class="financial-balances__transfers-head">
            <h4>公司借款往来与在途（元）</h4>
            <t-button
              variant="outline"
              size="small"
              @click="exportTransfers"
            >
              导出互转和余额分项
            </t-button>
          </div>
          <p class="financial-balances__desc">
            按当前项目、公司和基准日列示；借款应收与应还分别核对，资金转存不计入合同收入或成本。公司自有资金另见互转台账。
          </p>
          <div class="financial-balances__transfer-list">
            <div
              v-for="b in data.companyTransferBalances"
              :key="`${b.companyId}:${b.projectId}`"
              class="financial-balances__transfer-item"
            >
              <strong>{{ b.companyName }} · {{ b.projectName ?? "项目资金" }}</strong>
              <span>借款应收 {{ amount(b.receivableCents) }} 元 · 借款应还 {{ amount(b.payableCents) }} 元<template v-if="hasLegacyTransferBalance(b)"> · 旧代付应收 {{ amount(b.legacyReceivableCents ?? "0") }} 元 · 旧代付应还 {{ amount(b.legacyPayableCents ?? "0") }} 元</template> · 在途 {{ amount(b.inTransitCents) }} 元</span>
            </div>
          </div>
        </section>
      </template>
    </t-loading>
  </section>
</template>
<style scoped>
.financial-balances {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}
.financial-balances__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.financial-balances__title-group {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.financial-balances__title-group h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}
.financial-balances__desc {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}
.financial-balances__links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}
.financial-balances__link {
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  text-decoration: none;
}
.financial-balances__link:hover {
  text-decoration: underline;
}
.financial-balances__meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.financial-balances__notice {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-warning);
}
.financial-balances__summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  overflow: hidden;
  margin-top: var(--jg-space-xs);
}
.financial-balances__kpi {
  margin: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border-right: var(--jg-border-width-base) solid var(--jg-color-border);
  font-variant-numeric: tabular-nums;
  line-height: 1.6;
  min-width: 0;
}
.financial-balances__kpi:last-child {
  border-right: 0;
}
.financial-balances__kpi span {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.financial-balances__kpi strong {
  display: inline-block;
  font-size: 15px;
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  white-space: nowrap;
}
.financial-balances__amount {
  display: inline-block;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.financial-balances__kpi small {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-tertiary);
}
.financial-balances__rows {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-sm);
}
.financial-balances__card {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  min-width: 0;
  overflow-wrap: anywhere;
}
.financial-balances__card-title {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
  padding-bottom: 6px;
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}
.financial-balances__kv {
  display: grid;
  gap: 6px;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.financial-balances__kv-line {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  line-height: 1.5;
}
.financial-balances__kv-line span {
  color: var(--jg-color-text-secondary);
}
.financial-balances__kv-line strong {
  display: inline-block;
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
  white-space: nowrap;
}
.financial-balances__transfers {
  display: grid;
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  margin-top: var(--jg-space-sm);
}
.financial-balances__transfers-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.financial-balances__transfers-head h4 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}
.financial-balances__transfer-list {
  display: grid;
  gap: 6px;
}
.financial-balances__transfer-item {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  padding: 6px var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 1023px) {
  .financial-balances__rows {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 767px) {
  .financial-balances__rows {
    grid-template-columns: 1fr;
  }
  .financial-balances__summary-strip {
    grid-template-columns: 1fr;
  }
  .financial-balances__kpi {
    border-right: 0;
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  }
  .financial-balances__kpi:last-child {
    border-bottom: 0;
  }
}
</style>
