<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { TableSort, UploadFile } from "tdesign-vue-next";
import type {
  BusinessEntryDraftPayload,
  BusinessEntrySceneDefinition
} from "@jiangkong/shared-domain";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import type { UpwardRemittanceCompanyContext } from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import type { ProjectUpstreamFundFactReadModel } from "../../../api/core-flow-read.api";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import DurableFilePicker from "../../../components/DurableFilePicker.vue";
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "../../../components/file-upload-policy.config";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { scrollDeepLinkTargetIntoView } from "../../../lib/deep-link-focus";
import UpwardRemittanceFundLinkagePanel from "./UpwardRemittanceFundLinkagePanel.vue";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import {
  formatOperatingCents,
  formatOperatingDate,
  upstreamFundStatusLabel,
  type ReceiptFormState
} from "../project-operating-metrics";

const props = withDefaults(defineProps<{
  projectId: string;
  ownerId: string;
  isSelfOperated?: boolean;
  generalContractorCompanyName?: string;
  canRecordUpstreamFunds: boolean;
  canWriteUpstreamFunds?: boolean;
  isAccountantReadonly?: boolean;
  receiptSubmitting: boolean;
  pendingReceiptAttempt: boolean;
  directUpstreamReceipt: boolean;
  receiptEntryDefinition: BusinessEntrySceneDefinition | null;
  receiptEntryDefinitionError: string;
  receiptEntryPayload: BusinessEntryDraftPayload;
  receiptEntryErrors: Array<{ fieldKey?: string; message: string }>;
  receiptEntryOptionsByField: Record<string, Array<{ label: string; value: string }>>;
  receiptForm: ReceiptFormState;
  receiptVoucherFiles: UploadFile[];
  upwardRemittanceLoading?: boolean;
  upwardRemittanceError?: string;
  upwardRemittanceContext?: UpwardRemittanceCompanyContext | null;
  upwardRemittanceOpeningOptions?: Array<{
    value: FundReceiptOpeningTreatment;
    label: string;
    disabled: boolean;
    disabledReason: string | null;
  }>;
  upwardRemittancePostOpeningDisabledReason?: string | null;
  upwardRemittanceIncludedDisabledReason?: string | null;
  upwardRemittanceSameDayReminder?: string | null;
  upwardRemittanceDatePolicyError?: string | null;
  upwardRemittanceBlocked?: boolean;
  receiptOpeningRequiredError?: boolean;
  participatingCompanyError: string;
  upstreamFundReferenceOptionsError: string;
  upstreamFundFactsError: string;
  receiptMessage: string;
  receiptMessageTone: "success" | "danger";
  upstreamFundRows: ProjectUpstreamFundFactReadModel[];
  upstreamFundFactsNextCursor: string | null;
  upstreamFundFactsLoadingMore: boolean;
  upstreamFundConfirmationBusy: boolean;
  canConfirmUpstreamFundFact: (fact: ProjectUpstreamFundFactReadModel) => boolean;
  focusRecordId?: string;
}>(), {
  isSelfOperated: false,
  generalContractorCompanyName: "",
  canWriteUpstreamFunds: true,
  isAccountantReadonly: false,
  upwardRemittanceLoading: false,
  upwardRemittanceError: "",
  upwardRemittanceContext: null,
  upwardRemittanceOpeningOptions: () => [],
  upwardRemittancePostOpeningDisabledReason: null,
  upwardRemittanceIncludedDisabledReason: null,
  upwardRemittanceSameDayReminder: null,
  upwardRemittanceDatePolicyError: null,
  upwardRemittanceBlocked: false,
  receiptOpeningRequiredError: false,
  focusRecordId: ""
});

const emit = defineEmits<{
  "submit-receipt": [];
  "update:receiptEntryPayload": [payload: BusinessEntryDraftPayload];
  "update:receiptBankObservationReference": [value: string];
  "update:receiptEvidenceReference": [value: string];
  "update:receiptFundOpeningTreatment": [value: FundReceiptOpeningTreatment];
  "update:receiptVoucherFiles": [files: UploadFile[]];
  "open-upstream-fund-confirmation": [fact: ProjectUpstreamFundFactReadModel];
  "load-more-upstream-fund-facts": [];
}>();

const isCompact = useCompactViewport();
const receiptVoucherPickerRef = ref<InstanceType<typeof DurableFilePicker> | null>(null);

const runPickerMutation = async (task: () => Promise<void>) => {
  await task();
};

const receiptVoucherScope = computed(() =>
  props.projectId ? `project-operating:${props.projectId}:receipt-voucher` : ""
);
const isOwnerDirectReceiptSelected = computed(
  () => props.isSelfOperated || props.receiptForm.factType === "owner_payment_to_company"
);
const isUpwardRemittanceSelected = computed(
  () =>
    props.receiptForm.factType === "affiliate_remittance_to_company" ||
    props.receiptForm.factType === "owner_payment_to_company"
);
const receiptSubmitButtonLabel = computed(() => {
  if (props.receiptSubmitting) return "提交中";
  if (props.pendingReceiptAttempt) return "重试原登记";
  if (isUpwardRemittanceSelected.value) return "核实到账并一步确认";
  return props.directUpstreamReceipt ? "登记实际到账" : "保存待确认";
});
const receiptSubmitDisabled = computed(
  () =>
    props.receiptSubmitting ||
    (isUpwardRemittanceSelected.value &&
      !props.pendingReceiptAttempt &&
      props.upwardRemittanceBlocked)
);
const receiptPanelTitle = computed(() =>
  props.isSelfOperated ? "业主直接收款" : "上游资金事实"
);
const receiptPanelDescription = computed(() =>
  props.isSelfOperated
    ? `业主直接付款到我方总包公司${props.generalContractorCompanyName ? `（${props.generalContractorCompanyName}）` : ""}对公账户，由出纳或财务主管核实到账后密码二次确认一步生效并联动资金账户；允许未结算先收预付款。`
    : "业主付款不进入我方现金；施工企业转我方由出纳或财务主管核实到账后密码二次确认一步生效并联动收款公司资金账户。"
);
const receiptReadonlyAlertMessage = computed(() => {
  if (props.isAccountantReadonly) {
    return props.isSelfOperated
      ? "当前为会计只读查账视图：可查阅项目业主直接收款与资金账户联动状态，不能新增、确认或修改到账记录。"
      : "当前为会计只读查账视图：可查阅项目上游资金事实与联动状态，不能新增、确认或修改到账记录。";
  }
  if (props.isSelfOperated) {
    return "自营总包项目业主直接收款须由出纳或财务主管核实到账并密码确认入账；当前岗位仅可查阅收款明细。";
  }
  return "当前为只读查账视图：可查阅项目上游资金事实与联动状态，不能新增、确认或修改到账记录。";
});

const DEFAULT_UPSTREAM_FUND_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};

const upstreamFundColumns: readonly JgLedgerColumnDefinition<ProjectUpstreamFundFactReadModel>[] = [
  { key: "factTypeLabel", label: "类型", required: true, fixed: "left", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "counterpartyName", label: "相对方", defaultVisible: false, defaultWidth: 180, minWidth: 140, cellRole: "full-name" },
  { key: "basisType", label: "依据", defaultWidth: 100, minWidth: 88, cellRole: "short" },
  { key: "occurredAt", label: "日期", defaultWidth: 118, minWidth: 104, cellRole: "time", sortable: true },
  { key: "signedAmountCents", label: "金额", defaultWidth: 138, minWidth: 120, align: "right", cellRole: "money", sortable: true },
  { key: "cashEffectCents", label: "我方现金影响", defaultWidth: 140, minWidth: 120, align: "right", cellRole: "money", sortable: true },
  { key: "payableAmountCents", label: "结算应付", defaultWidth: 138, minWidth: 120, align: "right", cellRole: "money", sortable: true },
  { key: "companyUnpaidAmountCents", label: "未付金额", defaultWidth: 138, minWidth: 120, align: "right", cellRole: "money", sortable: true },
  { key: "companyDifferenceAmountCents", label: "差额", defaultWidth: 138, minWidth: 120, align: "right", cellRole: "money", sortable: true },
  { key: "description", label: "说明", defaultVisible: false, defaultWidth: 240, minWidth: 160, cellRole: "summary" },
  { key: "status", label: "状态", defaultWidth: 100, minWidth: 88, cellRole: "short" },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 152, minWidth: 116, cellRole: "actions", resizable: false }
];

const upstreamFundTablePrefs = useTablePreferences<ProjectUpstreamFundFactReadModel>({
  pageId: "project-upstream-fund-ledger",
  schemaVersion: 2,
  userId: () => props.ownerId,
  columns: upstreamFundColumns,
  defaultSort: DEFAULT_UPSTREAM_FUND_SORT
});
const lastUpstreamFundSort = ref(
  upstreamFundTablePrefs.sort.value ?? { ...DEFAULT_UPSTREAM_FUND_SORT }
);

watch(
  () => upstreamFundTablePrefs.storageKey.value,
  () => {
    lastUpstreamFundSort.value =
      upstreamFundTablePrefs.sort.value ?? { ...DEFAULT_UPSTREAM_FUND_SORT };
  }
);

function handleUpstreamFundSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(
    nextSort,
    lastUpstreamFundSort.value,
    DEFAULT_UPSTREAM_FUND_SORT
  );
  lastUpstreamFundSort.value = resolved;
  upstreamFundTablePrefs.setSort(resolved);
}
function handleResetUpstreamFundPreferences() {
  lastUpstreamFundSort.value = { ...DEFAULT_UPSTREAM_FUND_SORT };
}

const sortedUpstreamFundRows = computed(() => {
  const effective = upstreamFundTablePrefs.sort.value ?? DEFAULT_UPSTREAM_FUND_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...props.upstreamFundRows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "signedAmountCents") {
      const left = parseSortableBigInt(a.signedAmountCents);
      const right = parseSortableBigInt(b.signedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "cashEffectCents") {
      const left = parseSortableBigInt(a.cashEffectCents);
      const right = parseSortableBigInt(b.cashEffectCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "payableAmountCents") {
      const left = parseSortableBigInt(a.payableAmountCents);
      const right = parseSortableBigInt(b.payableAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "companyUnpaidAmountCents") {
      const left = parseSortableBigInt(a.companyUnpaidAmountCents);
      const right = parseSortableBigInt(b.companyUnpaidAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "companyDifferenceAmountCents") {
      const left = parseSortableBigInt(a.companyDifferenceAmountCents);
      const right = parseSortableBigInt(b.companyDifferenceAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.occurredAt) - parseSortableTimestamp(b.occurredAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.occurredAt) - parseSortableTimestamp(a.occurredAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

const normalizedFocusRecordId = computed(() => props.focusRecordId?.trim() ?? "");

watch(
  [normalizedFocusRecordId, sortedUpstreamFundRows],
  ([targetId, rows]) => {
    if (!targetId || !rows.some((row) => row.id === targetId)) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId);
    });
  },
  { immediate: true }
);

function upstreamFundMobileFacts(row: ProjectUpstreamFundFactReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "occurredAt", label: "日期", value: formatOperatingDate(row.occurredAt), mono: true },
    { key: "basisType", label: "依据", value: row.basisType === "written" ? "书面依据" : "口头通知" },
    { key: "cashEffectCents", label: "我方现金影响", value: formatOperatingCents(row.cashEffectCents), mono: true },
    {
      key: "payableAmountCents",
      label: "结算应付",
      value: row.payableAmountCents === null ? "—" : formatOperatingCents(row.payableAmountCents),
      mono: true
    },
    {
      key: "companyUnpaidAmountCents",
      label: "未付金额",
      value: row.companyUnpaidAmountCents === null ? "—" : formatOperatingCents(row.companyUnpaidAmountCents),
      mono: true
    },
    {
      key: "companyDifferenceAmountCents",
      label: "差额",
      value: row.companyDifferenceAmountCents === null ? "—" : formatOperatingCents(row.companyDifferenceAmountCents),
      mono: true
    }
  ];
  if (row.description?.trim()) {
    facts.push({ key: "description", label: "说明", value: row.description.trim(), fullWidth: true });
  }
  return facts;
}

function handleReceiptEntryUpdate(payload: BusinessEntryDraftPayload) {
  emit("update:receiptEntryPayload", payload);
}

async function clearReceiptVoucherPicker(ids: readonly string[]) {
  if (!ids.length) return;
  await receiptVoucherPickerRef.value?.removeConfirmed(ids);
}

defineExpose({ clearReceiptVoucherPicker });
</script>

<template>
  <div class="operations-tab-stack">
    <slot name="cost-attribution" />

    <section
      v-if="canRecordUpstreamFunds"
      class="operations-panel receipt-panel"
    >
      <div class="operations-panel__head">
        <div>
          <h2>{{ receiptPanelTitle }}</h2>
          <p>{{ receiptPanelDescription }}</p>
        </div>
      </div>

      <t-alert
        v-if="isAccountantReadonly || !canWriteUpstreamFunds"
        theme="info"
        :message="receiptReadonlyAlertMessage"
      />

      <t-alert
        v-else-if="!receiptEntryDefinition"
        theme="error"
        :title="isSelfOperated ? '业主直接收款字段读取失败' : '施工企业资金事实字段读取失败'"
        :message="receiptEntryDefinitionError || '请稍后重试'"
      />

      <form
        v-else
        class="receipt-form"
        @submit.prevent="emit('submit-receipt')"
      >
        <BusinessEntryForm
          :model-value="receiptEntryPayload"
          :definition="receiptEntryDefinition"
          :errors="receiptEntryErrors"
          :options-by-field="receiptEntryOptionsByField"
          @update:model-value="handleReceiptEntryUpdate"
        />

        <UpwardRemittanceFundLinkagePanel
          v-if="isUpwardRemittanceSelected"
          :company-entity-id="receiptForm.companyEntityId"
          :loading="upwardRemittanceLoading"
          :load-error="upwardRemittanceError"
          :context="upwardRemittanceContext"
          :opening-treatment="receiptForm.fundOpeningTreatment"
          :opening-treatment-options="upwardRemittanceOpeningOptions"
          :post-opening-disabled-reason="upwardRemittancePostOpeningDisabledReason"
          :included-in-opening-disabled-reason="upwardRemittanceIncludedDisabledReason"
          :same-day-reminder="upwardRemittanceSameDayReminder"
          :date-policy-error="upwardRemittanceDatePolicyError"
          :evidence-reference="receiptForm.evidenceReference"
          :receipt-mode="isOwnerDirectReceiptSelected ? 'owner_direct' : 'affiliate_remittance'"
          :incoming-amount-yuan="receiptForm.amountYuan"
          :show-password="false"
          :disabled="receiptSubmitting"
          @update:opening-treatment="emit('update:receiptFundOpeningTreatment', $event)"
          @update:evidence-reference="emit('update:receiptEvidenceReference', $event)"
        />

        <slot name="receipt-confirm" />

        <div class="receipt-form__voucher">
          <span class="jg-field-label">
            {{
              isOwnerDirectReceiptSelected
                ? "银行回单附件（选填）"
                : receiptForm.factType === "affiliate_remittance_to_company"
                  ? "回单附件（选填）"
                  : receiptForm.basisType === "written"
                    ? "书面依据"
                    : "补充文件（选填）"
            }}
          </span>
          <DurableFilePicker
            ref="receiptVoucherPickerRef"
            :model-value="receiptVoucherFiles"
            :owner="ownerId"
            :scope="receiptVoucherScope"
            accept=".pdf,.png,.jpg,.jpeg,.xlsx,.docx"
            :limit-bytes="PRIVATE_FILE_UPLOAD_MAX_BYTES"
            :disabled="receiptSubmitting"
            :run-mutation="runPickerMutation"
            @update:model-value="emit('update:receiptVoucherFiles', $event)"
          />
        </div>

        <div class="operations-panel__actions">
          <t-button
            theme="primary"
            size="medium"
            :loading="receiptSubmitting"
            :disabled="receiptSubmitDisabled"
            @click="emit('submit-receipt')"
          >
            {{ receiptSubmitButtonLabel }}
          </t-button>
        </div>
      </form>

      <t-alert
        v-if="participatingCompanyError"
        theme="error"
        title="我方参与公司读取失败"
        :message="participatingCompanyError"
      />
      <t-alert
        v-if="upstreamFundReferenceOptionsError"
        theme="error"
        title="业务关联选项读取失败"
        :message="upstreamFundReferenceOptionsError"
      />
      <t-alert
        v-if="upstreamFundFactsError"
        theme="error"
        title="上游资金明细读取失败"
        :message="upstreamFundFactsError"
      />
      <t-alert
        v-if="receiptMessage"
        :theme="receiptMessageTone === 'danger' ? 'error' : 'success'"
        :message="receiptMessage"
      />
      <div
        v-if="receiptOpeningRequiredError"
        class="operations-panel__actions"
      >
        <JgBusinessRecordLink
          :new-tab="true"
          :to="{ path: '/资金账户', query: { tab: 'company', ...(receiptForm.companyEntityId ? { account: `company:${receiptForm.companyEntityId}` } : {}) } }"
          appearance="button-outline"
          size="small"
          label="去「资金账户 → 各公司资金」登记期初"
        />
      </div>

      <div
        v-if="isCompact"
        class="operations-mobile-cards"
        :aria-label="isSelfOperated ? '业主直接收款记录列表' : '上游资金事实列表'"
      >
        <t-empty
          v-if="!sortedUpstreamFundRows.length"
          :title="isSelfOperated ? '暂无业主直接收款记录' : '暂无上游资金事实'"
        />
        <JgMobileRecordCard
          v-for="row in sortedUpstreamFundRows"
          :key="row.id"
          :data-deep-link-id="row.id"
          :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
          :title="row.factTypeLabel"
          :subtitle="row.counterpartyName || undefined"
          :status-label="upstreamFundStatusLabel(row.status)"
          :status-tone="row.status === 'confirmed' ? 'success' : 'warning'"
          amount-label="金额"
          :amount="formatOperatingCents(row.signedAmountCents)"
          :facts="upstreamFundMobileFacts(row)"
        >
          <template
            v-if="normalizedFocusRecordId === row.id || row.fundOpeningTreatment === 'post_opening_add' || row.fundOpeningTreatment === 'included_in_opening'"
            #tags
          >
            <JgStatusTag
              v-if="normalizedFocusRecordId === row.id"
              label="当前定位"
              tone="primary"
              size="small"
              :dot="false"
            />
            <t-tag
              v-if="row.fundOpeningTreatment === 'post_opening_add'"
              size="small"
              variant="light"
              theme="success"
            >
              核对后实收
            </t-tag>
            <t-tag
              v-else-if="row.fundOpeningTreatment === 'included_in_opening'"
              size="small"
              variant="light"
              theme="default"
            >
              已含期初
            </t-tag>
          </template>
          <template
            v-if="canConfirmUpstreamFundFact(row)"
            #actions
          >
            <t-button
              variant="outline"
              theme="primary"
              size="small"
              :disabled="upstreamFundConfirmationBusy"
              @click="emit('open-upstream-fund-confirmation', row)"
            >
              {{ row.basisType === "oral" ? "主管确认口头通知" : "确认书面事实" }}
            </t-button>
          </template>
        </JgMobileRecordCard>
      </div>
      <div
        v-else
        class="jg-table-region jg-table-region--wide"
      >
        <JgLedgerTable
          row-key="id"
          size="small"
          :preferences="upstreamFundTablePrefs"
          :data="sortedUpstreamFundRows"
          :empty="isSelfOperated ? '暂无业主直接收款记录' : '暂无上游资金事实'"
          @sort-change="handleUpstreamFundSortChange"
          @reset-preferences="handleResetUpstreamFundPreferences"
        >
          <template #factTypeLabel="{ row }">
            <div
              class="upstream-fact-type-cell"
              :data-deep-link-id="row.id"
              :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
            >
              <span>{{ row.factTypeLabel }}</span>
              <JgStatusTag
                v-if="normalizedFocusRecordId === row.id"
                label="当前定位"
                tone="primary"
                size="small"
                :dot="false"
              />
              <t-tag
                v-if="row.fundOpeningTreatment === 'post_opening_add'"
                size="small"
                variant="light"
                theme="success"
              >
                核对后实收
              </t-tag>
              <t-tag
                v-else-if="row.fundOpeningTreatment === 'included_in_opening'"
                size="small"
                variant="light"
                theme="default"
              >
                已含期初
              </t-tag>
            </div>
          </template>
          <template #basisType="{ row }">
            {{ row.basisType === "written" ? "书面依据" : "口头通知" }}
          </template>
          <template #occurredAt="{ row }">
            {{ formatOperatingDate(row.occurredAt) }}
          </template>
          <template #signedAmountCents="{ row }">
            <span class="jg-money">{{ formatOperatingCents(row.signedAmountCents) }}</span>
          </template>
          <template #cashEffectCents="{ row }">
            <span class="jg-money">{{ formatOperatingCents(row.cashEffectCents) }}</span>
          </template>
          <template #payableAmountCents="{ row }">
            <span class="jg-money">{{ row.payableAmountCents === null ? "—" : formatOperatingCents(row.payableAmountCents) }}</span>
          </template>
          <template #companyUnpaidAmountCents="{ row }">
            <span class="jg-money">{{ row.companyUnpaidAmountCents === null ? "—" : formatOperatingCents(row.companyUnpaidAmountCents) }}</span>
          </template>
          <template #companyDifferenceAmountCents="{ row }">
            <span class="jg-money">{{ row.companyDifferenceAmountCents === null ? "—" : formatOperatingCents(row.companyDifferenceAmountCents) }}</span>
          </template>
          <template #description="{ row }">
            <JgLedgerSummaryCell :text="row.description" />
          </template>
          <template #status="{ row }">
            <t-tag
              size="small"
              variant="light"
              :theme="row.status === 'confirmed' ? 'success' : 'warning'"
            >
              {{ upstreamFundStatusLabel(row.status) }}
            </t-tag>
          </template>
          <template #actions="{ row }">
            <t-button
              v-if="canConfirmUpstreamFundFact(row)"
              variant="text"
              theme="primary"
              size="small"
              :disabled="upstreamFundConfirmationBusy"
              @click="emit('open-upstream-fund-confirmation', row)"
            >
              {{ row.basisType === "oral" ? "主管确认口头通知" : "确认书面事实" }}
            </t-button>
            <span v-else>—</span>
          </template>
        </JgLedgerTable>
      </div>

      <div
        v-if="upstreamFundFactsNextCursor"
        class="operations-panel__actions"
      >
        <t-button
          variant="outline"
          size="medium"
          :loading="upstreamFundFactsLoadingMore"
          :disabled="upstreamFundFactsLoadingMore"
          @click="emit('load-more-upstream-fund-facts')"
        >
          {{ isSelfOperated ? "加载更多业主收款明细" : "加载更多上游资金明细" }}
        </t-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.operations-tab-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  padding-top: var(--jg-space-md);
}

.operations-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  padding: var(--jg-space-md);
}

.operations-panel__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.operations-panel__head h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.operations-panel__head p {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.operations-panel__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.receipt-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.receipt-form__voucher {
  display: grid;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.receipt-form__optional-bank {
  display: grid;
  gap: var(--jg-space-xs);
  justify-items: start;
  min-width: 0;
}

.upstream-fact-type-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.operations-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

@container jg-page (max-width: 620px) {
  .operations-panel__actions {
    align-items: stretch;
    flex-direction: column;
  }
}

@media (max-width: 767px) {
  .operations-panel__actions {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
