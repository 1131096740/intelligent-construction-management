<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { TableSort, UploadFile } from "tdesign-vue-next";
import type {
  BusinessEntryDraftPayload,
  BusinessEntrySceneDefinition,
  DraftLedgerView
} from "@jiangkong/shared-domain";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import type { UpwardRemittanceCompanyContext } from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import type { ProjectExpenseRequestListReadModel, ProjectExpenseType, ProjectUpstreamFundFactReadModel } from "../../../api/core-flow-read.api";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import CompanyBankEventSelect from "../../../components/CompanyBankEventSelect.vue";
import DurableFilePicker from "../../../components/DurableFilePicker.vue";
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "../../../components/file-upload-policy.config";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../../components/JgFilterBar.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import UpwardRemittanceFundLinkagePanel from "./UpwardRemittanceFundLinkagePanel.vue";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import {
  expensePaymentMethodLabel,
  expenseSubtypeLabel,
  expenseTypeLabel,
  expenseTypeOptions,
  projectExpenseApprovalDetailPath
} from "../project-expense.config";
import {
  formatOperatingCents,
  formatOperatingDate,
  formatOperatingDateTime,
  upstreamFundStatusLabel,
  type OperatingMetricItem,
  type ProjectExpenseActionFormState,
  type ReceiptFormState
} from "../project-operating-metrics";

type ProjectExpenseRow = ProjectExpenseRequestListReadModel["rows"][number];

const props = withDefaults(defineProps<{
  projectId: string;
  ownerId: string;
  isSelfOperated?: boolean;
  generalContractorCompanyName?: string;
  canRecordUpstreamFunds: boolean;
  canWriteUpstreamFunds?: boolean;
  isAccountantReadonly?: boolean;
  canReadProjectExpenseLedger: boolean;
  canCreateProjectExpense: boolean;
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
  expenseMessage: string;
  expenseMessageTone: "success" | "danger";
  expenseLedgerView: DraftLedgerView;
  expenseLedgerLoading: boolean;
  formalViewCount: number;
  endedViewCount: number;
  projectExpenseSummaryItems: OperatingMetricItem[];
  projectExpenseRows: ProjectExpenseRow[];
  projectExpensePagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  selectedExpenseRow: ProjectExpenseRow | null;
  expenseActionForm: ProjectExpenseActionFormState;
  expenseActionBusy: string;
  expenseActionMessage: string;
  expenseActionMessageTone: "success" | "danger";
  canRecordPurchaseExecution: (row: ProjectExpenseRow) => boolean;
  expenseStatusLabel: (status: string) => string;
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
  receiptOpeningRequiredError: false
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
  "update:expenseLedgerView": [view: DraftLedgerView];
  "change-expense-ledger-page": [page: number];
  "select-expense-row": [row: ProjectExpenseRow];
  "clear-selected-expense-row": [];
  "update:purchaseExecutedAt": [value: string];
  "update:purchaseExecutionNote": [value: string];
  "open-expense-approval-detail": [row: ProjectExpenseRow];
  "open-purchase-execution-confirm": [];
  "download-expense-attachment": [];
  "download-expense-approval-pdf": [];
}>();

const isCompact = useCompactViewport();
const receiptVoucherPickerRef = ref<InstanceType<typeof DurableFilePicker> | null>(null);
const showBankEventSelect = ref(false);
const expenseKeyword = ref("");
const expenseTypeFilter = ref<ProjectExpenseType | "">("");
const expenseStatusFilter = ref("");

watch(
  [() => props.projectId, () => props.receiptForm.factType],
  () => {
    if (!props.receiptForm.bankObservationReference) {
      showBankEventSelect.value = false;
    }
  }
);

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

const expenseStatusFilterOptions = [
  { value: "approval_pending", label: "审批中" },
  { value: "approved_pending_payment", label: "已批待付款" },
  { value: "partially_paid", label: "部分付款" },
  { value: "paid", label: "已付款" },
  { value: "payment_blocked", label: "付款阻断" },
  { value: "withdrawn", label: "已撤回" },
  { value: "rejected", label: "已驳回" },
  { value: "voided", label: "已作废" }
];

const filteredExpenseRows = computed(() => {
  const kw = expenseKeyword.value.trim().toLowerCase();
  return props.projectExpenseRows.filter((row) => {
    if (expenseTypeFilter.value && row.expenseType !== expenseTypeFilter.value) {
      return false;
    }
    if (expenseStatusFilter.value && row.status !== expenseStatusFilter.value) {
      return false;
    }
    if (!kw) return true;
    const haystack = [
      row.code,
      row.paymentSubject,
      row.reason ?? "",
      row.counterpartyName ?? "",
      resolveExpenseHandlerName(row),
      expenseTypeLabel(row.expenseType),
      expenseSubtypeLabel(row.expenseSubtype),
      props.expenseStatusLabel(row.status)
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(kw);
  });
});

function resolveExpenseHandlerName(row: ProjectExpenseRow): string {
  const extended = row as ProjectExpenseRow & {
    handlerName?: string | null;
    applicantName?: string | null;
    createdByName?: string | null;
  };
  const name =
    (typeof extended.handlerName === "string" && extended.handlerName.trim()) ||
    (typeof extended.applicantName === "string" && extended.applicantName.trim()) ||
    (typeof extended.createdByName === "string" && extended.createdByName.trim()) ||
    "";
  return name || "—";
}

const activeExpenseFilterChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (expenseTypeFilter.value) {
    chips.push({
      key: "expenseType",
      label: "一级类型",
      valueLabel: expenseTypeLabel(expenseTypeFilter.value)
    });
  }
  if (expenseStatusFilter.value) {
    chips.push({
      key: "status",
      label: "状态",
      valueLabel: props.expenseStatusLabel(expenseStatusFilter.value)
    });
  }
  return chips;
});

function resetExpenseFilters() {
  expenseKeyword.value = "";
  expenseTypeFilter.value = "";
  expenseStatusFilter.value = "";
}

function removeExpenseFilterChip(key: string) {
  if (key === "expenseType") expenseTypeFilter.value = "";
  if (key === "status") expenseStatusFilter.value = "";
}

const DEFAULT_UPSTREAM_FUND_SORT: PersonalTableSort = {
  key: "occurredAt",
  direction: "desc"
};
const DEFAULT_EXPENSE_LEDGER_SORT: PersonalTableSort = {
  key: "createdAt",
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

const expenseLedgerColumns: readonly JgLedgerColumnDefinition<ProjectExpenseRow>[] = [
  { key: "code", label: "支出单号", required: true, fixed: "left", defaultWidth: 156, minWidth: 140, cellRole: "code" },
  { key: "type", label: "类型", defaultWidth: 176, minWidth: 148, cellRole: "full-name" },
  { key: "reason", label: "事由", defaultWidth: 240, minWidth: 176, cellRole: "summary" },
  { key: "paymentSubject", label: "付款主体", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "counterpartyName", label: "收款/往来方", defaultVisible: false, defaultWidth: 176, minWidth: 140, cellRole: "full-name" },
  { key: "requestedAmountCents", label: "申请金额", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", sortable: true },
  { key: "approvedAmountCents", label: "已批金额", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", sortable: true },
  { key: "paidAmountCents", label: "已实付", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", sortable: true },
  { key: "paymentMethod", label: "付款方式", defaultWidth: 108, minWidth: 92, cellRole: "short" },
  { key: "handlerName", label: "经办人", defaultWidth: 108, minWidth: 88, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 116, minWidth: 96, cellRole: "short" },
  { key: "hasAttachment", label: "附件", defaultVisible: false, defaultWidth: 88, minWidth: 76, cellRole: "short" },
  { key: "hasApprovalPdf", label: "审批单", defaultVisible: false, defaultWidth: 88, minWidth: 76, cellRole: "short" },
  { key: "purchaseExecuted", label: "采购执行", defaultVisible: false, defaultWidth: 96, minWidth: 80, cellRole: "short" },
  { key: "receiptConfirmed", label: "收货确认", defaultVisible: false, defaultWidth: 96, minWidth: 80, cellRole: "short" },
  { key: "createdAt", label: "提交时间", defaultWidth: 164, minWidth: 140, cellRole: "time", sortable: true },
  { key: "actions", label: "操作", required: true, fixed: "right", defaultWidth: 96, minWidth: 84, cellRole: "actions", resizable: false }
];

const upstreamFundTablePrefs = useTablePreferences<ProjectUpstreamFundFactReadModel>({
  pageId: "project-upstream-fund-ledger",
  schemaVersion: 2,
  userId: () => props.ownerId,
  columns: upstreamFundColumns,
  defaultSort: DEFAULT_UPSTREAM_FUND_SORT
});
const expenseLedgerTablePrefs = useTablePreferences<ProjectExpenseRow>({
  pageId: "project-expense-ledger",
  schemaVersion: 2,
  userId: () => props.ownerId,
  columns: expenseLedgerColumns,
  defaultSort: DEFAULT_EXPENSE_LEDGER_SORT
});
const lastUpstreamFundSort = ref(
  upstreamFundTablePrefs.sort.value ?? { ...DEFAULT_UPSTREAM_FUND_SORT }
);
const lastExpenseLedgerSort = ref(
  expenseLedgerTablePrefs.sort.value ?? { ...DEFAULT_EXPENSE_LEDGER_SORT }
);

watch(
  () => upstreamFundTablePrefs.storageKey.value,
  () => {
    lastUpstreamFundSort.value =
      upstreamFundTablePrefs.sort.value ?? { ...DEFAULT_UPSTREAM_FUND_SORT };
    lastExpenseLedgerSort.value =
      expenseLedgerTablePrefs.sort.value ?? { ...DEFAULT_EXPENSE_LEDGER_SORT };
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
function handleExpenseLedgerSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(
    nextSort,
    lastExpenseLedgerSort.value,
    DEFAULT_EXPENSE_LEDGER_SORT
  );
  lastExpenseLedgerSort.value = resolved;
  expenseLedgerTablePrefs.setSort(resolved);
}
function handleResetExpenseLedgerPreferences() {
  lastExpenseLedgerSort.value = { ...DEFAULT_EXPENSE_LEDGER_SORT };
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

const sortedExpenseRows = computed(() => {
  const effective = expenseLedgerTablePrefs.sort.value ?? DEFAULT_EXPENSE_LEDGER_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...filteredExpenseRows.value].sort((a, b) => {
    let diff = 0;
    if (effective.key === "requestedAmountCents") {
      const left = parseSortableBigInt(a.requestedAmountCents);
      const right = parseSortableBigInt(b.requestedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "approvedAmountCents") {
      const left = parseSortableBigInt(a.approvedAmountCents);
      const right = parseSortableBigInt(b.approvedAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else if (effective.key === "paidAmountCents") {
      const left = parseSortableBigInt(a.paidAmountCents);
      const right = parseSortableBigInt(b.paidAmountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.createdAt) - parseSortableTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = parseSortableTimestamp(b.createdAt) - parseSortableTimestamp(a.createdAt);
    if (fallback !== 0) return fallback;
    return b.id.localeCompare(a.id);
  });
});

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

function expenseMobileFacts(row: ProjectExpenseRow): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "paymentSubject", label: "付款主体", value: row.paymentSubject || "—", fullWidth: true },
    { key: "approvedAmountCents", label: "已批金额", value: formatOperatingCents(row.approvedAmountCents), mono: true },
    { key: "paidAmountCents", label: "已实付", value: formatOperatingCents(row.paidAmountCents), mono: true },
    { key: "paymentMethod", label: "付款方式", value: expensePaymentMethodLabel(row.paymentMethod) },
    { key: "handlerName", label: "经办人", value: resolveExpenseHandlerName(row) },
    { key: "createdAt", label: "提交时间", value: formatOperatingDateTime(row.createdAt), mono: true, fullWidth: true }
  ];
  if (row.counterpartyName?.trim()) {
    facts.splice(1, 0, {
      key: "counterpartyName",
      label: "收款/往来方",
      value: row.counterpartyName.trim(),
      fullWidth: true
    });
  }
  return facts;
}

function handleReceiptEntryUpdate(payload: BusinessEntryDraftPayload) {
  emit("update:receiptEntryPayload", payload);
}

function handleExpenseLedgerViewChange(value: string | number | boolean) {
  emit("update:expenseLedgerView", value as DraftLedgerView);
}

function handlePurchaseExecutedAtChange(value: unknown) {
  emit("update:purchaseExecutedAt", typeof value === "string" ? value : String(value ?? ""));
}

function handlePurchaseExecutionNoteChange(value: unknown) {
  emit("update:purchaseExecutionNote", typeof value === "string" ? value : String(value ?? ""));
}

async function clearReceiptVoucherPicker(ids: readonly string[]) {
  if (!ids.length) return;
  await receiptVoucherPickerRef.value?.removeConfirmed(ids);
}

defineExpose({ clearReceiptVoucherPicker });
</script>

<template>
  <div class="operations-tab-stack">
    <slot name="financing-quota" />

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
          <div
            v-if="isUpwardRemittanceSelected"
            class="receipt-form__optional-bank"
          >
            <t-button
              variant="text"
              size="small"
              @click="showBankEventSelect = !showBankEventSelect"
            >
              {{ showBankEventSelect ? "收起已核验银行流水关联" : "展开关联已核验银行流水（选填）" }}
            </t-button>
            <CompanyBankEventSelect
              v-if="showBankEventSelect"
              :model-value="receiptForm.bankObservationReference"
              :project-id="projectId"
              @update:model-value="emit('update:receiptBankObservationReference', $event)"
            />
          </div>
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
          :title="row.factTypeLabel"
          :subtitle="row.counterpartyName || undefined"
          :status-label="upstreamFundStatusLabel(row.status)"
          :status-tone="row.status === 'confirmed' ? 'success' : 'warning'"
          amount-label="金额"
          :amount="formatOperatingCents(row.signedAmountCents)"
          :facts="upstreamFundMobileFacts(row)"
        >
          <template
            v-if="row.fundOpeningTreatment === 'post_opening_add' || row.fundOpeningTreatment === 'included_in_opening'"
            #tags
          >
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
            <div class="upstream-fact-type-cell">
              <span>{{ row.factTypeLabel }}</span>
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

    <section
      v-if="canReadProjectExpenseLedger || canCreateProjectExpense"
      class="operations-panel receipt-panel"
    >
      <div class="operations-panel__head">
        <h2>支出明细</h2>
        <div
          v-if="canCreateProjectExpense"
          class="operations-panel__actions"
        >
          <slot name="expense-header-actions" />
        </div>
      </div>

      <div
        v-if="canReadProjectExpenseLedger"
        class="expense-ledger-switcher"
      >
        <t-radio-group
          :model-value="expenseLedgerView"
          variant="default-filled"
          :disabled="expenseLedgerLoading"
          @change="handleExpenseLedgerViewChange"
        >
          <t-radio-button value="formal_ledger">
            正式台账（{{ formalViewCount }}）
          </t-radio-button>
          <t-radio-button value="ended">
            已结束（{{ endedViewCount }}）
          </t-radio-button>
        </t-radio-group>
        <span>项目支出提交即进入审批，不会产生可删除的系统草稿。</span>
      </div>

      <div
        v-if="canReadProjectExpenseLedger"
        class="expense-summary"
      >
        <span
          v-for="item in projectExpenseSummaryItems"
          :key="item.label"
        >
          {{ item.label }}：<strong class="jg-money">{{ item.value }}</strong>
        </span>
      </div>

      <slot name="expense-create-form" />

      <t-alert
        v-if="expenseMessage"
        :theme="expenseMessageTone === 'danger' ? 'error' : 'success'"
        :message="expenseMessage"
      />

      <template v-if="canReadProjectExpenseLedger">
        <JgFilterBar
          filter-mode="client-all"
          v-model:keyword="expenseKeyword"
          keyword-placeholder="搜索支出单号、付款主体或类型"
          :active-chips="activeExpenseFilterChips"
          @reset="resetExpenseFilters"
          @remove-chip="removeExpenseFilterChip"
        >
          <t-select
            v-model="expenseTypeFilter"
            class="expense-filter-select"
            size="medium"
            clearable
            placeholder="全部一级类型"
            aria-label="筛选支出类型"
            :options="expenseTypeOptions"
          />
          <t-select
            v-model="expenseStatusFilter"
            class="expense-filter-select"
            size="medium"
            clearable
            placeholder="全部状态"
            aria-label="筛选支出状态"
            :options="expenseStatusFilterOptions"
          />
        </JgFilterBar>

        <div
          v-if="isCompact"
          class="operations-mobile-cards"
          aria-label="项目支出明细列表"
        >
          <t-empty
            v-if="!sortedExpenseRows.length"
            title="暂无支出明细"
          />
          <JgMobileRecordCard
            v-for="row in sortedExpenseRows"
            :key="row.id"
            :title="`${expenseTypeLabel(row.expenseType)} · ${expenseSubtypeLabel(row.expenseSubtype)}`"
            :code="row.code"
            :subtitle="row.reason || undefined"
            :status-label="expenseStatusLabel(row.status)"
            amount-label="申请金额"
            :amount="formatOperatingCents(row.requestedAmountCents)"
            :facts="expenseMobileFacts(row)"
          >
            <template #actions>
              <JgBusinessRecordLink
                :new-tab="true"
                :to="projectExpenseApprovalDetailPath(projectId, row.id)"
                label="审批详情"
                appearance="button-outline"
                size="small"
              />
              <t-button
                variant="outline"
                theme="primary"
                size="small"
                @click="emit('select-expense-row', row)"
              >
                处理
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
            :loading="expenseLedgerLoading"
            :preferences="expenseLedgerTablePrefs"
            :data="sortedExpenseRows"
            empty="暂无支出明细"
            @sort-change="handleExpenseLedgerSortChange"
            @reset-preferences="handleResetExpenseLedgerPreferences"
          >
            <template #code="{ row }">
              <JgBusinessRecordLink
                :new-tab="true"
                :to="projectExpenseApprovalDetailPath(projectId, row.id)"
                :label="row.code"
                mono
              />
            </template>
            <template #type="{ row }">
              {{ expenseTypeLabel(row.expenseType) }} · {{ expenseSubtypeLabel(row.expenseSubtype) }}
            </template>
            <template #reason="{ row }">
              <JgLedgerSummaryCell :text="row.reason" />
            </template>
            <template #counterpartyName="{ row }">
              {{ row.counterpartyName?.trim() || "—" }}
            </template>
            <template #requestedAmountCents="{ row }">
              <span class="jg-money">{{ formatOperatingCents(row.requestedAmountCents) }}</span>
            </template>
            <template #approvedAmountCents="{ row }">
              <span class="jg-money">{{ formatOperatingCents(row.approvedAmountCents) }}</span>
            </template>
            <template #paidAmountCents="{ row }">
              <span class="jg-money">{{ formatOperatingCents(row.paidAmountCents) }}</span>
            </template>
            <template #paymentMethod="{ row }">
              {{ expensePaymentMethodLabel(row.paymentMethod) }}
            </template>
            <template #handlerName="{ row }">
              {{ resolveExpenseHandlerName(row) }}
            </template>
            <template #status="{ row }">
              {{ expenseStatusLabel(row.status) }}
            </template>
            <template #hasAttachment="{ row }">
              {{ row.hasAttachment ? "已上传" : "未上传" }}
            </template>
            <template #hasApprovalPdf="{ row }">
              {{ row.hasApprovalPdf ? "已生成" : "未生成" }}
            </template>
            <template #purchaseExecuted="{ row }">
              {{ row.expenseType === "spot_purchase" ? (row.isPurchaseExecuted ? "已执行" : "待执行") : "—" }}
            </template>
            <template #receiptConfirmed="{ row }">
              {{ row.expenseType === "spot_purchase" ? (row.isReceiptConfirmed ? "已确认" : "待确认") : "—" }}
            </template>
            <template #createdAt="{ row }">
              {{ formatOperatingDateTime(row.createdAt) }}
            </template>
            <template #actions="{ row }">
              <t-button
                variant="text"
                theme="primary"
                size="small"
                @click="emit('select-expense-row', row)"
              >
                处理
              </t-button>
            </template>
          </JgLedgerTable>
        </div>

        <t-pagination
          v-if="projectExpensePagination.total > projectExpensePagination.pageSize"
          :current="projectExpensePagination.page"
          :page-size="projectExpensePagination.pageSize"
          :total="projectExpensePagination.total"
          @current-change="emit('change-expense-ledger-page', $event)"
        />

        <section
          v-if="selectedExpenseRow"
          class="expense-action-panel"
        >
          <div class="expense-action-head">
            <div>
              <h3>处理支出单：{{ selectedExpenseRow.code }}</h3>
              <p>
                {{ expenseTypeLabel(selectedExpenseRow.expenseType) }} ·
                {{ expenseSubtypeLabel(selectedExpenseRow.expenseSubtype) }} ·
                {{ expenseStatusLabel(selectedExpenseRow.status) }}
              </p>
            </div>
            <t-button
              variant="outline"
              size="medium"
              @click="emit('clear-selected-expense-row')"
            >
              取消选择
            </t-button>
          </div>

          <div
            v-if="canRecordPurchaseExecution(selectedExpenseRow)"
            class="expense-action-fields"
          >
            <div class="expense-action-field">
              <span class="jg-field-label">采购执行日期</span>
              <t-date-picker
                :model-value="expenseActionForm.purchaseExecutedAt"
                value-type="YYYY-MM-DD"
                format="YYYY-MM-DD"
                :disabled="expenseActionBusy !== ''"
                @change="handlePurchaseExecutedAtChange"
              />
            </div>
            <div class="expense-action-field">
              <span class="jg-field-label">采购执行备注</span>
              <t-input
                :model-value="expenseActionForm.purchaseExecutionNote"
                placeholder="填写采购执行情况（选填）"
                :disabled="expenseActionBusy !== ''"
                @update:model-value="handlePurchaseExecutionNoteChange"
              />
            </div>
          </div>

          <div class="expense-action-buttons">
            <t-button
              v-if="['approval_pending', 'approved_pending_payment', 'partially_paid', 'paid', 'payment_blocked'].includes(selectedExpenseRow.status)"
              variant="outline"
              size="medium"
              @click="emit('open-expense-approval-detail', selectedExpenseRow)"
            >
              打开审批详情
            </t-button>
            <t-button
              v-if="canRecordPurchaseExecution(selectedExpenseRow)"
              theme="primary"
              size="medium"
              :loading="expenseActionBusy === 'purchase-execution'"
              :disabled="expenseActionBusy !== ''"
              @click="emit('open-purchase-execution-confirm')"
            >
              登记采购执行
            </t-button>
            <t-button
              v-if="selectedExpenseRow.hasAttachment"
              variant="outline"
              size="medium"
              :loading="expenseActionBusy === 'download'"
              :disabled="expenseActionBusy !== ''"
              @click="emit('download-expense-attachment')"
            >
              下载申请附件
            </t-button>
            <t-button
              v-if="selectedExpenseRow.hasApprovalPdf"
              variant="outline"
              size="medium"
              :loading="expenseActionBusy === 'approval-pdf'"
              :disabled="expenseActionBusy !== ''"
              @click="emit('download-expense-approval-pdf')"
            >
              下载审批单
            </t-button>
          </div>

          <t-alert
            v-if="expenseActionMessage"
            :theme="expenseActionMessageTone === 'danger' ? 'error' : 'success'"
            :message="expenseActionMessage"
          />
        </section>
      </template>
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

.expense-ledger-switcher {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.expense-summary strong {
  color: var(--jg-color-text-primary);
}

.expense-filter-select {
  flex: 0 1 176px;
  min-width: 152px;
  width: auto;
}

.expense-action-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md-plus);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-action-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.expense-action-head h3 {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.expense-action-head p {
  margin: var(--jg-space-xs) 0 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.expense-action-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.expense-action-field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.operations-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

@container jg-page (max-width: 620px) {
  .expense-filter-select {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }

  .expense-action-fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .operations-panel__actions,
  .expense-ledger-switcher {
    align-items: stretch;
    flex-direction: column;
  }
}

@media (max-width: 767px) {
  .expense-filter-select {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }

  .expense-action-fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .operations-panel__actions,
  .expense-ledger-switcher {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
