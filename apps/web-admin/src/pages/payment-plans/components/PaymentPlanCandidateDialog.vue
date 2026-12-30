<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  PaymentPlanAffiliateCandidate,
  PaymentPlanOurCompanyCandidate
} from "@jiangkong/shared-domain";
import {
  formatPlanMoney,
  isUncappedDirectPaymentSource,
  paymentPlanContractTypeLabel,
  paymentPlanSourceLabel,
  resolveAffiliateCandidateKey,
  safeBigInt
} from "../payment-plan.helpers";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    ourCompanyCandidates: readonly PaymentPlanOurCompanyCandidate[];
    affiliateCandidates: readonly PaymentPlanAffiliateCandidate[];
    hideAffiliateSection?: boolean;
    existingOurCompanyIds?: readonly string[];
    existingAffiliateLedgerIds?: readonly string[];
  }>(),
  {
    hideAffiliateSection: false,
    existingOurCompanyIds: () => [],
    existingAffiliateLedgerIds: () => []
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  confirm: [payload: {
    ourCompany: PaymentPlanOurCompanyCandidate[];
    affiliate: PaymentPlanAffiliateCandidate[];
  }];
}>();

const activeTab = ref<"our_company" | "affiliate">("our_company");
const onlyPositivePayable = ref(true);
const keyword = ref("");
const selectedOurIds = ref<string[]>([]);
const selectedAffiliateIds = ref<string[]>([]);

function isOurCandidatePayable(item: PaymentPlanOurCompanyCandidate): boolean {
  if (item.ineligibleReason) return false;
  return (
    safeBigInt(item.maxPayableCents) > 0n ||
    isUncappedDirectPaymentSource(item.isUncapped, item.defaultSourceType)
  );
}

function isAffiliateCandidatePayable(item: PaymentPlanAffiliateCandidate): boolean {
  if (item.ineligibleReason) return false;
  return (
    safeBigInt(item.maxPayableCents) > 0n ||
    isUncappedDirectPaymentSource(item.isUncapped, item.lockedSourceType)
  );
}

function resolveInitialTab(): "our_company" | "affiliate" {
  if (props.hideAffiliateSection) return "our_company";
  const ourPayableCount = props.ourCompanyCandidates.filter(isOurCandidatePayable).length;
  const affPayableCount = props.affiliateCandidates.filter(isAffiliateCandidatePayable).length;
  if (ourPayableCount === 0 && affPayableCount > 0) return "affiliate";
  if (props.ourCompanyCandidates.length === 0 && props.affiliateCandidates.length > 0) {
    return "affiliate";
  }
  return "our_company";
}

watch(
  () => props.visible,
  (isVisible) => {
    if (!isVisible) return;
    activeTab.value = resolveInitialTab();
    onlyPositivePayable.value = true;
    keyword.value = "";
    selectedOurIds.value = [];
    selectedAffiliateIds.value = [];
  },
  { immediate: true }
);

watch(
  () => props.hideAffiliateSection,
  (hidden) => {
    if (hidden && activeTab.value === "affiliate") {
      activeTab.value = "our_company";
    }
  }
);

const existingOurSet = computed(() => new Set(props.existingOurCompanyIds));
const existingAffSet = computed(() => new Set(props.existingAffiliateLedgerIds));

const filteredOurCandidates = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return props.ourCompanyCandidates.filter((item) => {
    if (onlyPositivePayable.value && !isOurCandidatePayable(item)) {
      return false;
    }
    if (!kw) return true;
    const text = [
      item.code,
      item.name,
      item.payeeName,
      item.contractTypeKey,
      paymentPlanContractTypeLabel(item.contractTypeKey, item.settlementMode)
    ].join(" ").toLowerCase();
    return text.includes(kw);
  });
});

const filteredAffiliateCandidates = computed(() => {
  if (props.hideAffiliateSection) return [];
  const kw = keyword.value.trim().toLowerCase();
  return props.affiliateCandidates.filter((item) => {
    if (onlyPositivePayable.value && !isAffiliateCandidatePayable(item)) {
      return false;
    }
    if (!kw) return true;
    const text = [
      item.code,
      item.name,
      item.payeeName,
      item.contractTypeKey,
      paymentPlanContractTypeLabel(item.contractTypeKey, item.settlementMode)
    ].join(" ").toLowerCase();
    return text.includes(kw);
  });
});

const selectableOurCount = computed(
  () =>
    filteredOurCandidates.value.filter(
      (item) => isOurCandidatePayable(item) && !existingOurSet.value.has(item.contractId)
    ).length
);

const selectableAffiliateCount = computed(
  () =>
    filteredAffiliateCandidates.value.filter((item) => {
      const key = resolveAffiliateCandidateKey(item);
      return Boolean(key) && isAffiliateCandidatePayable(item) && !existingAffSet.value.has(key);
    }).length
);

const totalSelectedCount = computed(
  () => selectedOurIds.value.length + selectedAffiliateIds.value.length
);

function toggleOurSelection(contractId: string, checked: boolean) {
  if (checked) {
    if (!selectedOurIds.value.includes(contractId)) {
      selectedOurIds.value = [...selectedOurIds.value, contractId];
    }
  } else {
    selectedOurIds.value = selectedOurIds.value.filter((id) => id !== contractId);
  }
}

function toggleAffiliateSelection(candidateKey: string, checked: boolean) {
  if (!candidateKey) return;
  if (checked) {
    if (!selectedAffiliateIds.value.includes(candidateKey)) {
      selectedAffiliateIds.value = [...selectedAffiliateIds.value, candidateKey];
    }
  } else {
    selectedAffiliateIds.value = selectedAffiliateIds.value.filter((id) => id !== candidateKey);
  }
}

function selectAllPositiveCurrentTab() {
  if (activeTab.value === "our_company") {
    const ids = filteredOurCandidates.value
      .filter((item) => isOurCandidatePayable(item) && !existingOurSet.value.has(item.contractId))
      .map((item) => item.contractId);
    selectedOurIds.value = Array.from(new Set([...selectedOurIds.value, ...ids]));
  } else {
    const ids = filteredAffiliateCandidates.value
      .filter((item) => {
        const key = resolveAffiliateCandidateKey(item);
        return Boolean(key) && isAffiliateCandidatePayable(item) && !existingAffSet.value.has(key);
      })
      .map((item) => resolveAffiliateCandidateKey(item));
    selectedAffiliateIds.value = Array.from(new Set([...selectedAffiliateIds.value, ...ids]));
  }
}

function clearSelection() {
  selectedOurIds.value = [];
  selectedAffiliateIds.value = [];
}

function handleClose() {
  emit("update:visible", false);
}

function handleConfirm() {
  const ourSet = new Set(selectedOurIds.value);
  const affSet = new Set(selectedAffiliateIds.value);
  emit("confirm", {
    ourCompany: props.ourCompanyCandidates.filter((item) => ourSet.has(item.contractId)),
    affiliate: props.hideAffiliateSection
      ? []
      : props.affiliateCandidates.filter((item) => affSet.has(resolveAffiliateCandidateKey(item)))
  });
  emit("update:visible", false);
}
</script>

<template>
  <t-dialog
    attach="body"
    :visible="visible"
    header="批量选择本项目可付款合同"
    width="min(800px, 94vw)"
    :close-on-overlay-click="false"
    @close="handleClose"
  >
    <div class="candidate-dialog">
      <div class="candidate-dialog__toolbar">
        <t-tabs
          v-model="activeTab"
          class="candidate-dialog__tabs"
        >
          <t-tab-panel
            value="our_company"
            :label="`我方公司合同（表内 ${ourCompanyCandidates.length}）`"
          />
          <t-tab-panel
            v-if="!hideAffiliateSection"
            value="affiliate"
            :label="`施工企业合同（表外 ${affiliateCandidates.length}）`"
          />
        </t-tabs>

        <div class="candidate-dialog__filters">
          <div class="candidate-dialog__keyword">
            <t-input
              v-model="keyword"
              clearable
              placeholder="按合同编号、名称或收款方筛选"
              aria-label="筛选候选合同"
            />
          </div>
          <t-checkbox v-model="onlyPositivePayable">
            仅看可付余额大于 0
          </t-checkbox>
          <t-button
            size="small"
            theme="primary"
            variant="outline"
            :disabled="
              activeTab === 'our_company'
                ? selectableOurCount === 0
                : selectableAffiliateCount === 0
            "
            data-testid="candidate-select-all-positive"
            @click="selectAllPositiveCurrentTab"
          >
            一键全选有余额合同（{{
              activeTab === "our_company" ? selectableOurCount : selectableAffiliateCount
            }}）
          </t-button>
          <t-button
            v-if="totalSelectedCount > 0"
            size="small"
            variant="text"
            @click="clearSelection"
          >
            清空已选
          </t-button>
        </div>
      </div>

      <div
        v-if="activeTab === 'our_company'"
        class="candidate-dialog__list"
        data-testid="candidate-our-company-list"
      >
        <p
          v-if="filteredOurCandidates.length === 0"
          class="candidate-dialog__empty"
        >
          当前条件下暂无可选择的我方公司合同。
        </p>
        <article
          v-for="item in filteredOurCandidates"
          :key="item.contractId"
          class="candidate-row"
          :class="{
            'candidate-row--selected': selectedOurIds.includes(item.contractId),
            'candidate-row--disabled': Boolean(item.ineligibleReason) || existingOurSet.has(item.contractId)
          }"
        >
          <div class="candidate-row__check">
            <t-checkbox
              :checked="selectedOurIds.includes(item.contractId)"
              :disabled="Boolean(item.ineligibleReason) || existingOurSet.has(item.contractId)"
              @change="(checked: boolean) => toggleOurSelection(item.contractId, checked)"
            />
          </div>
          <div class="candidate-row__body">
            <div class="candidate-row__head">
              <strong class="candidate-row__payee">{{ item.payeeName }}</strong>
              <span class="jg-mono-code candidate-row__code">{{ item.code }}</span>
              <t-tag
                size="small"
                variant="light"
                theme="primary"
              >
                {{ paymentPlanSourceLabel(item.defaultSourceType) }}
              </t-tag>
              <t-tag
                v-if="existingOurSet.has(item.contractId)"
                size="small"
                variant="light"
                theme="success"
              >
                已在计划表内
              </t-tag>
            </div>
            <div class="candidate-row__name">
              {{ item.name }}
            </div>
            <div class="candidate-row__facts">
              <span>合同额：<strong class="jg-money">{{ formatPlanMoney(item.contractAmountCents) }}</strong></span>
              <span>累计结算：<strong class="jg-money">{{ formatPlanMoney(item.settledAmountCents) }}</strong></span>
              <span>已付/在途：<strong class="jg-money">{{ formatPlanMoney(item.paidAmountCents) }} / {{ formatPlanMoney(item.inTransitAmountCents) }}</strong></span>
              <span>
                最大可付：
                <strong
                  :class="isOurCandidatePayable(item) ? 'jg-money--outflow' : 'jg-money--risk'"
                >
                  {{
                    safeBigInt(item.maxPayableCents) > 0n
                      ? formatPlanMoney(item.maxPayableCents)
                      : isUncappedDirectPaymentSource(item.isUncapped, item.defaultSourceType)
                        ? "不限总额"
                        : formatPlanMoney(item.maxPayableCents)
                  }}
                </strong>
              </span>
            </div>
            <p
              v-if="item.ineligibleReason"
              class="candidate-row__reason"
            >
              不可加入原因：{{ item.ineligibleReason }}
            </p>
          </div>
        </article>
      </div>

      <div
        v-else-if="!hideAffiliateSection"
        class="candidate-dialog__list"
        data-testid="candidate-affiliate-list"
      >
        <p
          v-if="filteredAffiliateCandidates.length === 0"
          class="candidate-dialog__empty"
        >
          当前条件下暂无可选择的施工企业（表外）合同。
        </p>
        <article
          v-for="item in filteredAffiliateCandidates"
          :key="resolveAffiliateCandidateKey(item)"
          class="candidate-row"
          :class="{
            'candidate-row--selected': selectedAffiliateIds.includes(resolveAffiliateCandidateKey(item)),
            'candidate-row--disabled':
              Boolean(item.ineligibleReason) || existingAffSet.has(resolveAffiliateCandidateKey(item))
          }"
        >
          <div class="candidate-row__check">
            <t-checkbox
              :checked="selectedAffiliateIds.includes(resolveAffiliateCandidateKey(item))"
              :disabled="
                Boolean(item.ineligibleReason) || existingAffSet.has(resolveAffiliateCandidateKey(item))
              "
              @change="(checked: boolean) => toggleAffiliateSelection(resolveAffiliateCandidateKey(item), checked)"
            />
          </div>
          <div class="candidate-row__body">
            <div class="candidate-row__head">
              <strong class="candidate-row__payee">{{ item.payeeName }}</strong>
              <span class="jg-mono-code candidate-row__code">{{ item.code }}</span>
              <t-tag
                size="small"
                variant="light"
                theme="warning"
              >
                {{ paymentPlanSourceLabel(item.lockedSourceType) }}
              </t-tag>
              <t-tag
                v-if="existingAffSet.has(resolveAffiliateCandidateKey(item))"
                size="small"
                variant="light"
                theme="success"
              >
                已在计划表内
              </t-tag>
            </div>
            <div class="candidate-row__name">
              {{ item.name }}
            </div>
            <div class="candidate-row__facts">
              <span>合同额：<strong class="jg-money">{{ formatPlanMoney(item.contractAmountCents) }}</strong></span>
              <span>累计结算：<strong class="jg-money">{{ formatPlanMoney(item.settledAmountCents) }}</strong></span>
              <span>已付/在途：<strong class="jg-money">{{ formatPlanMoney(item.paidAmountCents) }} / {{ formatPlanMoney(item.inTransitAmountCents) }}</strong></span>
              <span>
                最大可付：
                <strong
                  :class="isAffiliateCandidatePayable(item) ? 'jg-money--outflow' : 'jg-money--risk'"
                >
                  {{
                    safeBigInt(item.maxPayableCents) > 0n
                      ? formatPlanMoney(item.maxPayableCents)
                      : isUncappedDirectPaymentSource(item.isUncapped, item.lockedSourceType)
                        ? "不限总额"
                        : formatPlanMoney(item.maxPayableCents)
                  }}
                </strong>
              </span>
            </div>
            <p
              v-if="item.ineligibleReason"
              class="candidate-row__reason"
            >
              不可加入原因：{{ item.ineligibleReason }}
            </p>
          </div>
        </article>
      </div>
    </div>

    <template #footer>
      <div class="candidate-dialog__footer">
        <span class="candidate-dialog__footer-meta">
          已选表内 {{ selectedOurIds.length }} 笔
          <template v-if="!hideAffiliateSection">
            · 表外 {{ selectedAffiliateIds.length }} 笔
          </template>
        </span>
        <div class="candidate-dialog__footer-actions">
          <t-button
            variant="outline"
            @click="handleClose"
          >
            取消
          </t-button>
          <t-button
            theme="primary"
            :disabled="totalSelectedCount === 0"
            data-testid="candidate-confirm-btn"
            @click="handleConfirm"
          >
            加入计划表（{{ totalSelectedCount }}）
          </t-button>
        </div>
      </div>
    </template>
  </t-dialog>
</template>

<style scoped>
.candidate-dialog {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.candidate-dialog__toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.candidate-dialog__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.candidate-dialog__keyword {
  flex: 1 1 220px;
  max-width: var(--jg-layout-filter-keyword-width);
  min-width: 0;
}

.candidate-dialog__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  max-height: 52vh;
  overflow-y: auto;
}

.candidate-dialog__empty {
  margin: 0;
  padding: var(--jg-space-lg);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.candidate-row {
  display: flex;
  align-items: flex-start;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.candidate-row--selected {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.candidate-row--disabled {
  background: var(--jg-color-bg-muted);
}

.candidate-row__check {
  padding-top: var(--jg-space-xs);
  flex-shrink: 0;
}

.candidate-row__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.candidate-row__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.candidate-row__payee {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.candidate-row__code {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.candidate-row__name {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.candidate-row__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.candidate-row__reason {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.candidate-dialog__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.candidate-dialog__footer-meta {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.candidate-dialog__footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
</style>
