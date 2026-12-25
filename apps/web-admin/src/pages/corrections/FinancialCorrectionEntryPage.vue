<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchFinancialCorrectionCapability,
  fetchPendingPaymentCorrections,
  type FinancialCorrectionCapability,
  type FinancialCorrectionDocType,
  type PendingPaymentCorrectionItem
} from "../../api/payment-financial.api";
import {
  formatCentsDisplay,
  formatSignedCentsDelta
} from "../../lib/payment-financial.helpers";
import { formatLedgerStatusToken } from "../../lib/ledger-plain-text";

const auth = useAuthStore();
const isFinanceDirector = computed(() =>
  Boolean(auth.user?.globalRoleKeys?.includes("finance_director"))
);

const pendingItems = ref<PendingPaymentCorrectionItem[]>([]);
const pendingLoading = ref(false);
const pendingError = ref("");

async function loadPendingCorrections() {
  if (!isFinanceDirector.value) {
    pendingItems.value = [];
    return;
  }
  pendingLoading.value = true;
  pendingError.value = "";
  try {
    const result = await fetchPendingPaymentCorrections();
    pendingItems.value = result.items;
  } catch (cause) {
    pendingError.value = formatUnknownApiError(cause, "读取待复核实付更正清单失败，请稍后重试");
  } finally {
    pendingLoading.value = false;
  }
}

onMounted(() => {
  void loadPendingCorrections();
});

watch(isFinanceDirector, (next) => {
  if (next) void loadPendingCorrections();
  else pendingItems.value = [];
});

const type = ref<FinancialCorrectionDocType>("payment_request");
const businessId = ref("");
const loading = ref(false);
const error = ref("");
const capability = ref<FinancialCorrectionCapability | null>(null);

const types = [
  { label: "付款申请", value: "payment_request" },
  { label: "已确认实付", value: "payment_execution" },
  { label: "已签结算", value: "settlement" },
  { label: "已签合同", value: "contract" }
];

const businessIdPlaceholder = computed(() =>
  type.value === "payment_execution"
    ? "输入付款执行记录编号（可在付款详情「实付与入账」区查看）"
    : "输入原业务单号，例如 FK-202612-019"
);

function formatCorrectionStatus(status: string | null | undefined): string {
  return formatLedgerStatusToken(status, status?.trim() || "状态待核对");
}

function formatPendingAmountDelta(value: string | null | undefined): string {
  if (typeof value !== "string") return "—";
  const trimmed = value.trim();
  if (!/^-?\d+$/u.test(trimmed)) return "—";
  return formatSignedCentsDelta(BigInt(trimmed));
}

function isBrokenCorrectionTargetPath(path: string | null | undefined): boolean {
  if (typeof path !== "string") return true;
  const trimmed = path.trim();
  if (!trimmed) return true;
  // /实际采购批次/:id 在前端路由表中不存在，禁止渲染死链
  return trimmed.startsWith("/实际采购批次/");
}

function isPrimaryCorrectionAction(index: number): boolean {
  const actions = capability.value?.actions ?? [];
  const firstEnabledIndex = actions.findIndex(
    (item) => item.enabled && !isBrokenCorrectionTargetPath(item.path)
  );
  return firstEnabledIndex === index;
}

let request = 0;
watch([type, businessId], () => {
  request += 1;
  capability.value = null;
  loading.value = false;
  error.value = "";
});

async function search() {
  if (loading.value) return;
  const queriedType = type.value;
  const queriedId = businessId.value.trim();
  if (!queriedId) {
    error.value = "请填写业务单号";
    return;
  }
  const current = ++request;
  loading.value = true;
  error.value = "";
  capability.value = null;
  try {
    const result = await fetchFinancialCorrectionCapability(queriedType, queriedId);
    if (current === request) capability.value = result;
  } catch (cause) {
    if (current === request) error.value = formatUnknownApiError(cause, "读取统一更正入口失败，请稍后重试");
  } finally {
    if (current === request) loading.value = false;
  }
}
</script>

<template>
  <section class="correction-entry jg-responsive-ledger">
    <JgPageHeader title="统一财务更正" />

    <section
      v-if="isFinanceDirector"
      class="jg-ledger-card correction-entry__card"
      aria-label="待财务主管复核的实付更正"
    >
      <div class="jg-ledger-card__tabs correction-entry__head">
        <div>
          <h2>待我复核的实付更正（{{ pendingItems.length }}）</h2>
          <span class="correction-entry__head-note">点击「前往原单复核」直达付款详情页「实付与入账」区进行密码确认或驳回</span>
        </div>
        <t-button
          size="small"
          variant="outline"
          :loading="pendingLoading"
          @click="loadPendingCorrections"
        >
          刷新待复核
        </t-button>
      </div>

      <div class="correction-entry__body">
        <t-alert
          v-if="pendingError"
          theme="error"
          :message="pendingError"
        />
        <p
          v-else-if="!pendingLoading && !pendingItems.length"
          class="correction-entry__muted"
        >
          当前暂无待财务主管复核的实付更正申请。
        </p>
        <div
          v-else
          class="correction-entry__pending-list"
        >
          <article
            v-for="item in pendingItems"
            :key="item.correctionId"
            class="correction-entry__pending-item"
          >
            <div class="correction-entry__pending-main">
              <div class="correction-entry__title">
                <JgBusinessRecordLink
                  :to="item.targetPath"
                  :label="item.code"
                  mono
                />
                <span>{{ item.projectName }}</span>
                <span v-if="item.counterpartyName">· {{ item.counterpartyName }}</span>
                <t-tag
                  size="small"
                  theme="warning"
                  variant="light"
                >
                  待复核
                </t-tag>
                <t-tag
                  v-if="item.requiresSelfReview"
                  size="small"
                  theme="danger"
                  variant="light"
                >
                  本人自审
                </t-tag>
                <t-tag
                  v-if="item.openingTreatment === 'included'"
                  size="small"
                  theme="default"
                  variant="light"
                >
                  期初已含
                </t-tag>
                <t-tag
                  v-if="item.hasOutboundLoanOffset"
                  size="small"
                  theme="warning"
                  variant="light"
                >
                  关联对外出借抵扣
                </t-tag>
              </div>
              <div class="correction-entry__pending-meta">
                <span>原实付：{{ formatCentsDisplay(item.originalAmountCents) }}（{{ item.originalPaidAt }}）</span>
                <span>更正为：<strong>{{ formatCentsDisplay(item.correctedAmountCents) }}</strong>（{{ item.correctedPaidAt }}）</span>
                <span>差额：<strong>{{ formatPendingAmountDelta(item.amountDeltaCents) }}</strong></span>
                <span>发起人：{{ item.requestedByName }}</span>
                <span v-if="item.fundingAccountName">资金账户：{{ item.fundingAccountName }}</span>
              </div>
              <p class="correction-entry__guidance">更正原因：{{ item.correctionReason }}</p>
            </div>
            <div class="correction-entry__pending-action">
              <JgBusinessRecordLink
                :to="item.targetPath"
                appearance="button-primary"
                size="small"
                label="前往原单复核"
              />
            </div>
          </article>
        </div>
      </div>
    </section>

    <section class="jg-ledger-card correction-entry__card">
      <div class="jg-ledger-card__tabs correction-entry__head">
        <h2>查询原单与办理路径</h2>
        <span class="correction-entry__head-note">按原单类型、状态和岗位定位对应的更正入口；正式更正保留原单和历史事实</span>
      </div>

      <t-form
        class="jg-ledger-card__toolbar correction-entry__toolbar"
        label-align="top"
        :colon="false"
        @submit="search"
      >
        <div class="correction-entry__query-row">
          <t-form-item
            class="correction-entry__type-field"
            label="单据类型"
          >
            <t-select
              v-model="type"
              :options="types"
            />
          </t-form-item>
          <t-form-item
            class="correction-entry__id-field"
            label="业务单号"
          >
            <t-input
              v-model="businessId"
              :placeholder="businessIdPlaceholder"
              clearable
            />
          </t-form-item>
          <div class="correction-entry__submit-wrap">
            <t-button
              type="submit"
              theme="primary"
              size="medium"
              :loading="loading"
            >
              查询原单
            </t-button>
          </div>
        </div>
      </t-form>

      <div class="correction-entry__body">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />

        <div
          v-if="capability"
          class="correction-entry__result"
        >
          <div class="correction-entry__title">
            <strong>{{ capability.title }}</strong>
            <t-tag
              size="small"
              variant="light-outline"
              theme="primary"
            >
              {{ formatCorrectionStatus(capability.status) }}
            </t-tag>
          </div>
          <p class="correction-entry__guidance">{{ capability.guidance }}</p>
          <ul
            v-if="capability.actions.length"
            class="correction-entry__actions"
          >
            <li
              v-for="(action, index) in capability.actions"
              :key="action.key"
            >
              <JgBusinessRecordLink
                v-if="action.enabled && !isBrokenCorrectionTargetPath(action.path)"
                :to="action.path"
                :appearance="isPrimaryCorrectionAction(index) ? 'button-primary' : 'button-outline'"
                size="small"
                :label="action.label"
              />
              <t-button
                v-else
                size="small"
                theme="default"
                variant="outline"
                disabled
              >
                {{ action.label }}
              </t-button>
              <span v-if="isBrokenCorrectionTargetPath(action.path)">
                原独立批次详情页已下线，请前往对应采购工作台查看处理
              </span>
              <span v-else-if="action.reason">{{ action.reason }}</span>
            </li>
          </ul>
          <p
            v-else
            class="correction-entry__muted"
          >
            当前单据状态或您的账号岗位暂无可执行的更正动作，请前往原单据查看处理进度。
          </p>
        </div>

        <div
          v-else
          class="correction-entry__guide"
        >
          <p class="correction-entry__muted">
            查询后显示当前单据可办理的补偿或更正入口。正式更正保留原单和历史事实，以下为常见纠错场景：
          </p>
          <div class="correction-entry__guide-grid">
            <article class="correction-entry__guide-item">
              <strong>付款申请</strong>
              <p>未付款前可退回或作废重提；已批待付调整需按原单状态走补偿路径。</p>
            </article>
            <article class="correction-entry__guide-item">
              <strong>已确认实付</strong>
              <p>已出款事实不可直接覆盖，可在此发起退款登记、红冲或重归类补录。</p>
            </article>
            <article class="correction-entry__guide-item">
              <strong>已签结算</strong>
              <p>已确认结算单保留原定稿记录，差额调整通过补充结算或更正审批入账。</p>
            </article>
            <article class="correction-entry__guide-item">
              <strong>已签合同</strong>
              <p>归档合同不可直接覆写，金额、条款或相对方调整通过补充变更协议办理。</p>
            </article>
          </div>
        </div>
      </div>
    </section>
  </section>
</template>

<style scoped>
.correction-entry {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.correction-entry__card {
  display: grid;
  min-width: 0;
}

.correction-entry__head {
  justify-content: space-between;
  flex-wrap: wrap;
  min-height: 44px;
  padding-block: var(--jg-space-sm);
  gap: var(--jg-space-sm);
}

.correction-entry__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.correction-entry__head-note,
.correction-entry__muted {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.correction-entry__toolbar {
  padding: var(--jg-space-md);
}

.correction-entry__query-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--jg-space-md);
  width: 100%;
}

.correction-entry__type-field {
  width: 220px;
  margin-bottom: 0;
}

.correction-entry__id-field {
  flex: 1 1 280px;
  max-width: 440px;
  margin-bottom: 0;
}

.correction-entry__submit-wrap {
  padding-bottom: 1px;
}

.correction-entry__body {
  padding: var(--jg-space-md);
  display: grid;
  gap: var(--jg-space-md);
}

.correction-entry__pending-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.correction-entry__pending-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  flex-wrap: wrap;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.correction-entry__pending-main {
  display: grid;
  gap: var(--jg-space-xs);
  flex: 1 1 320px;
  min-width: 0;
}

.correction-entry__pending-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.correction-entry__pending-action {
  flex-shrink: 0;
}

.correction-entry__result {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.correction-entry__guidance {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.correction-entry__title,
.correction-entry__actions li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.correction-entry__title strong {
  overflow-wrap: anywhere;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.correction-entry__actions {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.correction-entry__actions span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.correction-entry__guide {
  display: grid;
  gap: var(--jg-space-md);
}

.correction-entry__guide-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.correction-entry__guide-item {
  display: grid;
  gap: 6px;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.correction-entry__guide-item strong {
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.correction-entry__guide-item p {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  line-height: 1.5;
}

@media (max-width: 1023px) {
  .correction-entry__guide-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .correction-entry__type-field,
  .correction-entry__id-field,
  .correction-entry__submit-wrap {
    width: 100%;
    max-width: none;
  }

  .correction-entry__guide-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
