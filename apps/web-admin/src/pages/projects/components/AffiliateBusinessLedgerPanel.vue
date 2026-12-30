<script setup lang="ts">
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { isDirectPaymentContract } from "@jiangkong/shared-domain";
import { formatBeijingDate, todayBeijingDate } from "../../../lib/date-display";
import { useAuthStore } from "../../../auth/auth.store";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import { fetchContractCounterparties } from "../../../api/contract-economic-review.api";
import JgContractTypeSettlementPicker from "../../../components/JgContractTypeSettlementPicker.vue";
import {
  contractTypeSelectionIncompleteMessage,
  resolveContractTypeDisplayBadges,
  type ContractPrimaryCategoryKey
} from "../../../components/contract-type-picker.config";
import JgFileUploader, { type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgFullscreenActionPage from "../../../components/JgFullscreenActionPage.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import {
  normalizeAffiliateBusinessSubTab,
  scrollDeepLinkTargetIntoView
} from "../../../lib/deep-link-focus";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { TableSort } from "tdesign-vue-next";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import {
  confirmProjectAffiliateContractFact,
  confirmProjectAffiliatePaymentFact,
  confirmProjectAffiliateSettlementFact,
  fetchProjectAffiliateBusinessFacts,
  fetchProjectAffiliateCompanyContracts,
  fetchProjectAffiliateFactCapability,
  fetchProjectAffiliateRecordCapability,
  recordProjectAffiliateContractFact,
  recordProjectAffiliatePaymentFact,
  recordProjectAffiliateSettlementFact,
  supplementProjectAffiliateBusinessEvidence,
  uploadProjectAffiliateBusinessPrivateFile,
  uploadProjectAffiliateContractPrivateFile,
  uploadProjectAffiliatePaymentPrivateFile,
  uploadProjectAffiliateSettlementPrivateFile,
  voidProjectAffiliateContractFact,
  type ProjectAffiliateBusinessFactType,
  type ProjectAffiliateBusinessFactsReadModel,
  type ProjectAffiliateCompanyContractsReadModel,
  type ProjectAffiliateContractFactReadModel,
  type ProjectAffiliateContractType,
  type ProjectAffiliateEntryKind,
  type ProjectAffiliatePaymentFactReadModel,
  type ProjectAffiliatePaymentKind,
  type ProjectAffiliateSettlementFactReadModel
} from "../../../api/core-flow-read.api";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import {
  CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT,
  validateContractDocumentFile
} from "../../../components/file-upload-policy.config";
import { formatUnknownApiError } from "../../../api/error-message";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  pricingModeToAmountNature,
  resolvePricingModeValue
} from "../../../lib/contract-pricing-mode";

const props = defineProps<{
  projectId: string;
  startWithUpwardSettlement?: boolean;
  initialPaymentRequestId?: string;
  initialQuickAction?: "contract" | "settlement" | "payment";
  initialSubTab?: string;
  focusRecordId?: string;
  contractsOnly?: boolean;
  openCreateSignal?: number;
}>();

const emit = defineEmits<{
  changed: [];
  "create-capability": [payload: { canCreate: boolean; disabledReason: string }];
  "select-progress": [payload: {
    businessType: "affiliate_contract";
    businessId: string;
    title: string;
  }];
}>();

type RecordType = ProjectAffiliateBusinessFactType;
type AdjustmentMode = ProjectAffiliateEntryKind;
type ConfirmTarget =
  | { businessType: "contract"; fact: ProjectAffiliateContractFactReadModel }
  | { businessType: "settlement"; fact: ProjectAffiliateSettlementFactReadModel }
  | { businessType: "payment"; fact: ProjectAffiliatePaymentFactReadModel };

const data = ref<ProjectAffiliateBusinessFactsReadModel | null>(null);
const referenceOptions = ref<ProjectAffiliateCompanyContractsReadModel | null>(null);
const loading = ref(false);
const loadError = ref("");
const notice = ref("");
const noticeTheme = ref<"success" | "error">("success");
const normalizedInitialSubTab = computed(() =>
  normalizeAffiliateBusinessSubTab(props.initialSubTab)
);
const normalizedFocusRecordId = computed(() => props.focusRecordId?.trim() ?? "");
const activeTab = ref<RecordType>(
  normalizedInitialSubTab.value && (!props.contractsOnly || normalizedInitialSubTab.value === "contract")
    ? normalizedInitialSubTab.value
    : "contract"
);
const recordVisible = ref(false);
const recordType = ref<RecordType>("contract");
const recordMode = ref<AdjustmentMode>("original");
const recordBusy = ref(false);
const recordError = ref("");
const evidenceFiles = ref<JgUploaderFileItem[]>([]);
const confirmTarget = ref<ConfirmTarget | null>(null);
const confirmVisible = ref(false);
const confirmBusy = ref(false);
const confirmError = ref("");
const voidTarget = ref<ProjectAffiliateContractFactReadModel | null>(null);
const voidVisible = ref(false);
const voidBusy = ref(false);
const voidError = ref("");
const supplementTarget = ref<ConfirmTarget | null>(null);
const supplementVisible = ref(false);
const supplementBusy = ref(false);
const supplementError = ref("");
const supplementDescription = ref("");
const supplementFiles = ref<JgUploaderFileItem[]>([]);

const counterparties=ref<Array<{value:string;label:string}>>([]);
const counterpartyVersionId=ref("");
watch(counterpartyVersionId,id=>{
  const matched = counterparties.value.find(p=>p.value===id);
  if (matched) contractForm.value.counterpartyName = matched.label;
});
function onManualCounterpartyInput(val: unknown) {
  const next = String(val ?? "");
  const matched = counterparties.value.find((p) => p.value === counterpartyVersionId.value);
  if (matched && matched.label !== next) {
    counterpartyVersionId.value = "";
  }
}
const isContractSelfConfirm = computed(() => {
  const target = confirmTarget.value;
  if (
    !target ||
    (target.businessType !== "contract" && target.businessType !== "settlement")
  ) {
    return false;
  }
  const uid = getActiveStoreRegistry() ? useAuthStore().user?.id ?? null : null;
  return Boolean(uid && target.fact.recordedByUserId === uid);
});
const selfConfirmDialogDescription = computed(() => {
  if (!isContractSelfConfirm.value) {
    return "确认后业务字段不可覆盖；系统留存当前签名并写审计，但不会创建我方审批流程。";
  }
  if (confirmTarget.value?.businessType === "settlement") {
    return "您正在对本人登记的外部结算进行「主管自录自认」，须输入登录密码并填写自确认说明，系统将记入审计日志。";
  }
  return "您正在对本人登记的表外合同进行「主管自录自认」，须输入登录密码并填写自确认说明，系统将记入审计日志。";
});
const voidDialogFacts = computed(() => {
  const target = voidTarget.value;
  if (!target) return [];
  return [
    { label: "外部合同编号", value: target.externalContractReference },
    { label: "合同相对方", value: target.counterpartyName },
    { label: "合同金额", value: formatMoney(target.amountCents) }
  ];
});
const contractForm = ref(createContractForm());
const contractTypePickerResetKey = ref(0);
const contractTypePickerRef = ref<{
  primaryCategory: ContractPrimaryCategoryKey | "";
  reset?: () => void;
} | null>(null);
const settlementForm = ref(createSettlementForm());
const settlementRelationship = ref<"outside" | "upward">("outside");
const paymentForm = ref(createPaymentForm());

function onContractTypeChange(value: string) {
  contractForm.value.contractType = value as ProjectAffiliateContractType | "";
}

const basisOptions = [
  { label: "书面依据", value: "written" },
  { label: "口头通知", value: "oral" }
];
const pricingModeOptions = CONTRACT_PRICING_MODE_OPTIONS;
const paymentKindOptions = [
  { label: "正常结算付款", value: "normal" },
  { label: "合同预付款", value: "advance" },
  { label: "直接付款", value: "direct_contract" }
] satisfies Array<{ label: string; value: ProjectAffiliatePaymentKind }>;
const newPaymentKindOptions = paymentKindOptions.filter(({ value }) => value !== "advance");
const effectDirectionOptions = [
  { label: "增加", value: "increase" },
  { label: "减少", value: "decrease" }
];

const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();
const DEFAULT_AFFILIATE_CONTRACT_SORT: PersonalTableSort = {
  key: "signedAt",
  direction: "desc"
};
const DEFAULT_AFFILIATE_SETTLEMENT_SORT: PersonalTableSort = {
  key: "settledAt",
  direction: "desc"
};
const DEFAULT_AFFILIATE_PAYMENT_SORT: PersonalTableSort = {
  key: "paidAt",
  direction: "desc"
};

const contractColumns: readonly JgLedgerColumnDefinition<ProjectAffiliateContractFactReadModel>[] = [
  { key: "externalContractReference", label: "外部合同编号", required: true, fixed: "left", defaultWidth: 184, minWidth: 150, cellRole: "code" },
  { key: "contractType", label: "合同类型", defaultWidth: 210, minWidth: 168, cellRole: "short" },
  { key: "counterpartyName", label: "相对方", defaultWidth: 196, minWidth: 150, cellRole: "full-name" },
  { key: "amountCents", label: "金额", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "signedAt", label: "签订日期", defaultWidth: 120, minWidth: 108, cellRole: "time", sortable: true },
  { key: "description", label: "说明", defaultVisible: false, defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "basisType", label: "依据", defaultWidth: 92, minWidth: 80, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 100, minWidth: 88, cellRole: "short" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 280, minWidth: 140, cellRole: "actions", resizable: false }
];
const settlementColumns: readonly JgLedgerColumnDefinition<ProjectAffiliateSettlementFactReadModel>[] = [
  { key: "relationship", label: "合同分类", required: true, fixed: "left", defaultWidth: 196, minWidth: 156, cellRole: "short", cell: (_h, { row }) => row.affiliateCompanyContractId ? "对上（施工企业—我方）" : "表外（施工企业签约）" },
  { key: "periodLabel", label: "结算期间", defaultWidth: 136, minWidth: 112, cellRole: "short" },
  { key: "counterpartyName", label: "相对方", defaultWidth: 196, minWidth: 150, cellRole: "full-name" },
  { key: "amountCents", label: "金额", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "settledAt", label: "结算日期", defaultWidth: 124, minWidth: 110, cellRole: "time", sortable: true },
  { key: "description", label: "说明", defaultVisible: false, defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "basisType", label: "依据", defaultWidth: 92, minWidth: 80, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 100, minWidth: 88, cellRole: "short" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 280, minWidth: 140, cellRole: "actions", resizable: false }
];
const paymentColumns: readonly JgLedgerColumnDefinition<ProjectAffiliatePaymentFactReadModel>[] = [
  { key: "externalPaymentReference", label: "外部付款流水", required: true, fixed: "left", defaultWidth: 204, minWidth: 160, cellRole: "code" },
  { key: "paymentKind", label: "付款类型", defaultWidth: 136, minWidth: 112, cellRole: "short" },
  { key: "counterpartyName", label: "付款对象", defaultWidth: 196, minWidth: 150, cellRole: "full-name" },
  { key: "amountCents", label: "金额", defaultWidth: 136, minWidth: 118, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "paidAt", label: "付款日期", defaultWidth: 124, minWidth: 110, cellRole: "time", sortable: true },
  { key: "description", label: "说明", defaultVisible: false, defaultWidth: 220, minWidth: 160, cellRole: "summary" },
  { key: "basisType", label: "依据", defaultWidth: 92, minWidth: 80, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 100, minWidth: 88, cellRole: "short" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 280, minWidth: 140, cellRole: "actions", resizable: false }
];

const contractTablePrefs = useTablePreferences<ProjectAffiliateContractFactReadModel>({
  pageId: "affiliate-contract-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: contractColumns,
  defaultSort: DEFAULT_AFFILIATE_CONTRACT_SORT
});
const settlementTablePrefs = useTablePreferences<ProjectAffiliateSettlementFactReadModel>({
  pageId: "affiliate-settlement-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: settlementColumns,
  defaultSort: DEFAULT_AFFILIATE_SETTLEMENT_SORT
});
const paymentTablePrefs = useTablePreferences<ProjectAffiliatePaymentFactReadModel>({
  pageId: "affiliate-payment-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: paymentColumns,
  defaultSort: DEFAULT_AFFILIATE_PAYMENT_SORT
});
const lastContractSort = ref(contractTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_CONTRACT_SORT });
const lastSettlementSort = ref(settlementTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_SETTLEMENT_SORT });
const lastPaymentSort = ref(paymentTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_PAYMENT_SORT });

watch(
  () => contractTablePrefs.storageKey.value,
  () => {
    lastContractSort.value = contractTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_CONTRACT_SORT };
    lastSettlementSort.value = settlementTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_SETTLEMENT_SORT };
    lastPaymentSort.value = paymentTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_PAYMENT_SORT };
  }
);

function handleContractSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastContractSort.value, DEFAULT_AFFILIATE_CONTRACT_SORT);
  lastContractSort.value = resolved;
  contractTablePrefs.setSort(resolved);
}
function handleResetContractPreferences() {
  lastContractSort.value = { ...DEFAULT_AFFILIATE_CONTRACT_SORT };
}
function handleSettlementSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastSettlementSort.value, DEFAULT_AFFILIATE_SETTLEMENT_SORT);
  lastSettlementSort.value = resolved;
  settlementTablePrefs.setSort(resolved);
}
function handleResetSettlementPreferences() {
  lastSettlementSort.value = { ...DEFAULT_AFFILIATE_SETTLEMENT_SORT };
}
function handlePaymentSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(nextSort, lastPaymentSort.value, DEFAULT_AFFILIATE_PAYMENT_SORT);
  lastPaymentSort.value = resolved;
  paymentTablePrefs.setSort(resolved);
}
function handleResetPaymentPreferences() {
  lastPaymentSort.value = { ...DEFAULT_AFFILIATE_PAYMENT_SORT };
}

const sortedContracts = computed(() => {
  const effective = contractTablePrefs.sort.value ?? DEFAULT_AFFILIATE_CONTRACT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(data.value?.contracts ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.signedAt || a.createdAt) - parseSortableTimestamp(b.signedAt || b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const sortedSettlements = computed(() => {
  const effective = settlementTablePrefs.sort.value ?? DEFAULT_AFFILIATE_SETTLEMENT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(data.value?.settlements ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.settledAt || a.createdAt) - parseSortableTimestamp(b.settledAt || b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const sortedPayments = computed(() => {
  const effective = paymentTablePrefs.sort.value ?? DEFAULT_AFFILIATE_PAYMENT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(data.value?.payments ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.paidAt || a.createdAt) - parseSortableTimestamp(b.paidAt || b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

const contractOptions = computed(() =>
  (data.value?.contracts ?? [])
    .filter((fact) => fact.entryKind === "original" && fact.status === "confirmed")
    .map((fact) => ({
      label: `${fact.externalContractReference} · ${fact.counterpartyName}`,
      value: fact.ledgerId
    }))
);
const settlementContractOptions = computed(() =>
  (data.value?.contracts ?? [])
    .filter(
      (fact) =>
        fact.entryKind === "original" &&
        fact.status === "confirmed" &&
        !isDirectPaymentContract(fact.contractType)
    )
    .map((fact) => ({
      label: `${fact.externalContractReference} · ${fact.counterpartyName}`,
      value: fact.ledgerId
    }))
);
const paymentSettlementOptions = computed(() =>
  (data.value?.settlements ?? [])
    .filter(
      (fact) =>
        fact.entryKind === "original" &&
        fact.status === "confirmed" &&
        fact.contractLedgerId === paymentForm.value.contractLedgerId
    )
    .map((fact) => ({
      label: `${fact.periodLabel} · ${formatMoney(fact.amountCents)}`,
      value: fact.ledgerId
    }))
);
const affiliateCompanyContractOptions = computed(() =>
  (referenceOptions.value?.contracts ?? [])
    .filter((contract) => contract.status === "confirmed")
    .map((contract) => ({
      label: `${contract.contractReference} · ${contract.contractName} · ${contract.companyEntityNameSnapshot}`,
      value: contract.id
    }))
);
const drawerTitle = computed(() => {
  const typeLabel = { contract: "合同", settlement: "结算", payment: "付款" }[recordType.value];
  const modeLabel = {
    original: "登记",
    correction: "追加更正",
    reversal: "追加反向"
  }[recordMode.value];
  const directionLabel =
    recordType.value === "settlement" && settlementRelationship.value === "upward"
      ? "对上"
      : "对下";
  return `施工企业${directionLabel}${typeLabel}${modeLabel}`;
});
const canSubmitRecord = computed(() => !recordBusy.value);

onMounted(async () => {
  await load();
  if (props.startWithUpwardSettlement) {
    openRecord("settlement");
    settlementRelationship.value = "upward";
    activeTab.value = "settlement";
  } else if (props.initialPaymentRequestId?.trim()) {
    activeTab.value = "payment";
    openRecord("payment");
    paymentForm.value.paymentRequestCode = props.initialPaymentRequestId.trim();
  } else if (props.initialQuickAction) {
    activeTab.value = props.initialQuickAction;
    openRecord(props.initialQuickAction);
  }
});
watch(
  () => props.initialPaymentRequestId,
  (nextId) => {
    if (!nextId?.trim()) return;
    activeTab.value = "payment";
    openRecord("payment");
    paymentForm.value.paymentRequestCode = nextId.trim();
  }
);
watch(
  normalizedInitialSubTab,
  (nextSubTab) => {
    if (!nextSubTab) return;
    if (props.contractsOnly && nextSubTab !== "contract") return;
    activeTab.value = nextSubTab;
  },
  { immediate: true }
);
watch(
  [normalizedFocusRecordId, () => data.value, activeTab],
  ([targetId, ledger, currentTab]) => {
    if (!targetId || !ledger) return;
    if (!normalizedInitialSubTab.value && !props.contractsOnly) {
      if (ledger.settlements.some((row) => row.id === targetId) && currentTab !== "settlement") {
        activeTab.value = "settlement";
        return;
      }
      if (ledger.payments.some((row) => row.id === targetId) && currentTab !== "payment") {
        activeTab.value = "payment";
        return;
      }
    }
    const activeRows =
      currentTab === "settlement"
        ? ledger.settlements
        : currentTab === "payment"
          ? ledger.payments
          : ledger.contracts;
    if (!activeRows.some((row) => row.id === targetId)) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId);
    });
  },
  { immediate: true }
);
watch(
  [loading, data],
  () => {
    if (typeof emit !== "function") return;
    if (loading.value || !data.value) {
      emit("create-capability", { canCreate: false, disabledReason: "正在读取该项目表外合同补录权限，请稍候" });
      return;
    }
    const allowed = data.value.availableActions.includes("record_contract");
    emit("create-capability", {
      canCreate: allowed,
      disabledReason: allowed ? "" : "当前角色或项目状态暂不可补录表外合同"
    });
  },
  { immediate: true }
);
watch(
  () => props.openCreateSignal,
  (next, prev) => {
    if (next && next !== prev && data.value?.availableActions.includes("record_contract")) {
      activeTab.value = "contract";
      openRecord("contract");
    }
  }
);
watch(
  () => props.projectId,
  () => {
    data.value = null;
    referenceOptions.value = null;
    void load();
  }
);

const ECONOMIC_COUNTERPARTY_READER_ROLES = new Set([
  "contract_staff",
  "contract_director",
  "budget_staff",
  "budget_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
]);

async function load() {
  if (!props.projectId) return;
  loading.value = true;
  loadError.value = "";
  const activeUser = getActiveStoreRegistry() ? useAuthStore().user : null;
  const userRoles = [...(activeUser?.roleKeys ?? []), ...(activeUser?.globalRoleKeys ?? [])];
  const shouldLoadCounterparties =
    !activeUser || userRoles.some((role) => ECONOMIC_COUNTERPARTY_READER_ROLES.has(role));
  try {
    const [facts, options, parties] = await Promise.all([
      fetchProjectAffiliateBusinessFacts(props.projectId),
      fetchProjectAffiliateCompanyContracts(props.projectId),
      shouldLoadCounterparties
        ? fetchContractCounterparties(props.projectId)
        : Promise.resolve([])
    ]);
    data.value = facts;
    counterparties.value = parties;
    referenceOptions.value = options;
  } catch (error) {
    loadError.value = errorMessage(error, "施工企业业务持续接管台账读取失败");
  } finally {
    loading.value = false;
  }
}

function openRecord(type: RecordType) {
  counterpartyVersionId.value="";
  recordType.value = type;
  recordMode.value = "original";
  recordError.value = "";
  evidenceFiles.value = [];
  if (type === "contract") {
    contractForm.value = createContractForm();
    contractTypePickerResetKey.value += 1;
  }
  if (type === "settlement") { settlementForm.value = createSettlementForm(); settlementRelationship.value = "outside"; }
  if (type === "payment") paymentForm.value = createPaymentForm();
  recordVisible.value = true;
}

function openAdjustment(target: ConfirmTarget, mode: "correction" | "reversal") {
  recordType.value = target.businessType;
  recordMode.value = mode;
  recordError.value = "";
  evidenceFiles.value = [];
  if (target.businessType === "contract") {
    const fact = target.fact;
    contractForm.value = {
      contractType: fact.contractType,
      externalContractReference: fact.externalContractReference,
      counterpartyName: fact.counterpartyName,
      signedAt: dateText(fact.signedAt),
      pricingMode: resolvePricingModeValue(undefined, fact.amountNature, "固定总价"),
      amountYuan: fact.amountCents ? centsTextToInputYuanText(fact.amountCents) : "",
      basisType: fact.basisType,
      advanceAllowed: fact.advanceAllowed,
      advanceLimitYuan: fact.advanceLimitCents
        ? centsTextToInputYuanText(fact.advanceLimitCents)
        : "",
      advanceTermsSummary: fact.advanceTermsSummary ?? "",
      effectDirection: mode === "reversal" ? "decrease" : "increase",
      description: "",
      adjustsFactId: fact.id
    };
  } else if (target.businessType === "settlement") {
    const fact = target.fact;
    settlementRelationship.value = fact.affiliateCompanyContractId ? "upward" : "outside";
    settlementForm.value = {
      contractLedgerId: fact.contractLedgerId,
      affiliateCompanyContractId: fact.affiliateCompanyContractId ?? "",
      counterpartyName: fact.counterpartyName,
      settledAt: dateText(fact.settledAt),
      periodLabel: fact.periodLabel,
      amountYuan: centsTextToInputYuanText(fact.amountCents),
      basisType: fact.basisType,
      effectDirection: mode === "reversal" ? "decrease" : "increase",
      description: "",
      adjustsFactId: fact.id
    };
  } else {
    const fact = target.fact;
    paymentForm.value = {
      contractLedgerId: fact.contractLedgerId,
      settlementLedgerId: fact.settlementLedgerId ?? "",
      paymentRequestId: fact.paymentRequestId ?? "",
      paymentRequestCode: fact.paymentRequestCode ?? "",
      counterpartyName: fact.counterpartyName,
      paidAt: dateText(fact.paidAt),
      amountYuan: centsTextToInputYuanText(fact.amountCents),
      paymentKind: fact.paymentKind,
      externalPaymentReference: "",
      basisType: fact.basisType,
      effectDirection: mode === "reversal" ? "decrease" : "increase",
      description: "",
      adjustsFactId: fact.id
    };
  }
  recordVisible.value = true;
}

function setEffectDirection(value: unknown) {
  const direction = value as "increase" | "decrease";
  if (recordType.value === "contract") contractForm.value.effectDirection = direction;
  else if (recordType.value === "settlement") settlementForm.value.effectDirection = direction;
  else paymentForm.value.effectDirection = direction;
}

function setBasisType(value: unknown) {
  const basisType = value as "written" | "oral";
  if (recordType.value === "contract") contractForm.value.basisType = basisType;
  else if (recordType.value === "settlement") settlementForm.value.basisType = basisType;
  else paymentForm.value.basisType = basisType;
}

function setDescription(value: unknown) {
  const description = String(value);
  if (recordType.value === "contract") contractForm.value.description = description;
  else if (recordType.value === "settlement") settlementForm.value.description = description;
  else paymentForm.value.description = description;
}

async function submitRecord() {
  recordBusy.value = true;
  recordError.value = "";
  try {
    const evidenceFile = selectedEvidenceFile(evidenceFiles.value);
    if (evidenceFile) {
      const formatError = validateContractDocumentFile(evidenceFile);
      if (formatError) {
        recordError.value = formatError;
        return;
      }
    }
    if (recordType.value === "contract") {
      const form = contractForm.value;
      const contractType = form.contractType.trim() as ProjectAffiliateContractType | "";
      if (!contractType) {
        recordError.value = contractTypeSelectionIncompleteMessage(
          contractTypePickerRef.value?.primaryCategory ?? "",
          form.contractType,
          "outside"
        );
        return;
      }
      const evidenceFileId = evidenceFile
        ? (
            await uploadProjectAffiliateContractEvidenceWithCapability(
              props.projectId,
              recordMode.value,
              form.adjustsFactId || undefined,
              evidenceFile
            )
          ).id
        : undefined;
      const derivedAmountNature = pricingModeToAmountNature(form.pricingMode);
      const allowAdvance =
        !isDirectPaymentContract(contractType) && form.advanceAllowed;
      await recordProjectAffiliateContractFactWithCapability(props.projectId, {
        contractType,
        externalContractReference: required(form.externalContractReference, "外部合同编号"),
        counterpartyName: required(form.counterpartyName, "合同相对方"),
        ...(recordMode.value === "original" && counterpartyVersionId.value.trim()
          ? { counterpartyVersionId: counterpartyVersionId.value.trim() }
          : {}),
        signedAt: required(form.signedAt, "合同签订日期"),
        amountNature: derivedAmountNature,
        ...(derivedAmountNature === "fixed"
          ? { amountCents: positiveCents(form.amountYuan, "合同金额") }
          : {}),
        basisType: form.basisType,
        evidenceFileId,
        advanceAllowed: allowAdvance,
        ...(allowAdvance
          ? {
              advanceLimitCents: positiveCents(form.advanceLimitYuan, "预付款上限"),
              advanceTermsSummary: required(
                form.advanceTermsSummary,
                "预付款约定摘要"
              )
            }
          : {}),
        idempotencyKey: crypto.randomUUID(),
        entryKind: recordMode.value,
        ...(form.adjustsFactId ? { adjustsFactId: form.adjustsFactId } : {}),
        ...(recordMode.value === "correction"
          ? { effectDirection: form.effectDirection }
          : {}),
        description: form.description.trim() || undefined
      });
    } else if (recordType.value === "settlement") {
      const form = settlementForm.value;
      const evidenceFileId = evidenceFile
        ? (
            await uploadProjectAffiliateSettlementEvidenceWithCapability(
              props.projectId,
              recordMode.value,
              form.adjustsFactId || undefined,
              evidenceFile
            )
          ).id
        : undefined;
      await recordProjectAffiliateSettlementFactWithCapability(props.projectId, {
        contractLedgerId: required(form.contractLedgerId, "关联施工企业合同"),
        ...(form.affiliateCompanyContractId.trim()
          ? { affiliateCompanyContractId: form.affiliateCompanyContractId.trim() }
          : {}),
        counterpartyName: required(form.counterpartyName, "结算相对方"),
        settledAt: required(form.settledAt, "外部结算日期"),
        periodLabel: required(form.periodLabel, "结算期间"),
        amountCents: positiveCents(form.amountYuan, "结算金额"),
        basisType: form.basisType,
        evidenceFileId,
        idempotencyKey: crypto.randomUUID(),
        entryKind: recordMode.value,
        ...(form.adjustsFactId ? { adjustsFactId: form.adjustsFactId } : {}),
        ...(recordMode.value === "correction"
          ? { effectDirection: form.effectDirection }
          : {}),
        description: form.description.trim() || undefined
      });
    } else {
      const form = paymentForm.value;
      const evidenceFileId = evidenceFile
        ? (
            await uploadProjectAffiliatePaymentEvidenceWithCapability(
              props.projectId,
              recordMode.value,
              form.adjustsFactId || undefined,
              evidenceFile
            )
          ).id
        : undefined;
      await recordProjectAffiliatePaymentFactWithCapability(props.projectId, {
        contractLedgerId: required(form.contractLedgerId, "关联施工企业合同"),
        ...(form.settlementLedgerId
          ? { settlementLedgerId: form.settlementLedgerId }
          : {}),
        ...((recordMode.value === "original"
          ? form.paymentRequestCode
          : form.paymentRequestId)
          ? {
              paymentRequestId:
                recordMode.value === "original"
                  ? form.paymentRequestCode
                  : form.paymentRequestId
            }
          : {}),
        counterpartyName: required(form.counterpartyName, "付款相对方"),
        paidAt: required(form.paidAt, "外部付款日期"),
        amountCents: positiveCents(form.amountYuan, "付款金额"),
        paymentKind: form.paymentKind,
        ...(recordMode.value === "original"
          ? {
              externalPaymentReference: required(
                form.externalPaymentReference,
                "外部付款唯一流水号"
              )
            }
          : {}),
        basisType: form.basisType,
        evidenceFileId,
        idempotencyKey: crypto.randomUUID(),
        entryKind: recordMode.value,
        ...(form.adjustsFactId ? { adjustsFactId: form.adjustsFactId } : {}),
        ...(recordMode.value === "correction"
          ? { effectDirection: form.effectDirection }
          : {}),
        description: form.description.trim() || undefined
      });
    }
    recordVisible.value = false;
    showNotice("外部信息已追加到不可变台账，未创建我方审批流程。");
    await load();
    emit("changed");
  } catch (error) {
    recordError.value = errorMessage(error, "外部事实登记失败");
  } finally {
    recordBusy.value = false;
  }
}

async function recordProjectAffiliateContractFactWithCapability(
  projectId: string,
  body: Parameters<typeof recordProjectAffiliateContractFact>[1] & {
    entryKind: ProjectAffiliateEntryKind;
  }
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "contract",
    body.entryKind,
    body.adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "contract";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业合同登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_contract_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能登记该施工企业合同事实");
  return recordProjectAffiliateContractFact(projectId, body);
}

async function recordProjectAffiliateSettlementFactWithCapability(
  projectId: string,
  body: Parameters<typeof recordProjectAffiliateSettlementFact>[1] & {
    entryKind: ProjectAffiliateEntryKind;
  }
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "settlement",
    body.entryKind,
    body.adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "settlement";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业结算登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_settlement_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能登记该施工企业结算事实");
  return recordProjectAffiliateSettlementFact(projectId, body);
}

async function recordProjectAffiliatePaymentFactWithCapability(
  projectId: string,
  body: Parameters<typeof recordProjectAffiliatePaymentFact>[1] & {
    entryKind: ProjectAffiliateEntryKind;
  }
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "payment",
    body.entryKind,
    body.adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "payment";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业付款登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_payment_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能登记该施工企业付款事实");
  return recordProjectAffiliatePaymentFact(projectId, body);
}

async function uploadProjectAffiliateContractEvidenceWithCapability(
  projectId: string,
  entryKind: ProjectAffiliateEntryKind,
  adjustsFactId: string | undefined,
  file: File
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "contract",
    entryKind,
    adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "contract";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业合同登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_contract_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能上传该施工企业合同依据");
  return uploadProjectAffiliateContractPrivateFile(projectId, file, file.name);
}

async function uploadProjectAffiliateSettlementEvidenceWithCapability(
  projectId: string,
  entryKind: ProjectAffiliateEntryKind,
  adjustsFactId: string | undefined,
  file: File
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "settlement",
    entryKind,
    adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "settlement";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业结算登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_settlement_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能上传该施工企业结算依据");
  return uploadProjectAffiliateSettlementPrivateFile(projectId, file, file.name);
}

async function uploadProjectAffiliatePaymentEvidenceWithCapability(
  projectId: string,
  entryKind: ProjectAffiliateEntryKind,
  adjustsFactId: string | undefined,
  file: File
) {
  const capability = await fetchProjectAffiliateRecordCapability(
    projectId,
    "payment",
    entryKind,
    adjustsFactId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedBusinessType = capability.businessType === "payment";
  if (!matchesRequestedBusinessType) {
    throw new Error("施工企业付款登记上下文已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "record_affiliate_payment_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能上传该施工企业付款依据");
  return uploadProjectAffiliatePaymentPrivateFile(projectId, file, file.name);
}

function openConfirmation(target: ConfirmTarget) {
  confirmTarget.value = target;
  confirmError.value = "";
  confirmVisible.value = true;
}

function openVoidContract(fact: ProjectAffiliateContractFactReadModel) {
  voidTarget.value = fact;
  voidError.value = "";
  voidVisible.value = true;
}

async function submitVoidContract(values: { password: string; reason: string }) {
  const target = voidTarget.value;
  if (!target) return;
  voidBusy.value = true;
  voidError.value = "";
  try {
    await voidProjectAffiliateContractFactWithCapability(
      props.projectId,
      target.id,
      {
        confirmationPassword: required(values.password, "当前登录密码"),
        voidReason: required(values.reason, "作废原因")
      }
    );
    voidVisible.value = false;
    voidTarget.value = null;
    showNotice("待确认的表外合同已作废撤回，原记录保留在不可变台账中留痕。");
    await load();
    emit("changed");
  } catch (error) {
    voidError.value = errorMessage(error, "作废撤回表外合同失败");
  } finally {
    voidBusy.value = false;
  }
}

async function voidProjectAffiliateContractFactWithCapability(
  projectId: string,
  factId: string,
  body: Parameters<typeof voidProjectAffiliateContractFact>[2]
) {
  const capability = await fetchProjectAffiliateFactCapability(
    projectId,
    "contract",
    factId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedFact = capability.factId === factId;
  if (!matchesRequestedFact) throw new Error("施工企业合同事实已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "void_affiliate_contract_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能作废撤回该施工企业合同事实");
  return voidProjectAffiliateContractFact(projectId, factId, body);
}

async function submitConfirmation(values: { password: string; reason?: string }) {
  const target = confirmTarget.value;
  if (!target) return;
  confirmBusy.value = true;
  confirmError.value = "";
  try {
    const body = {
      confirmationPassword: required(values.password, "当前登录密码"),
      confirmationActionId: crypto.randomUUID(),
      ...(values.reason?.trim() ? { selfConfirmReason: values.reason.trim() } : {})
    };
    if (target.businessType === "contract") {
      await confirmProjectAffiliateContractFactWithCapability(
        props.projectId,
        target.fact.id,
        body
      );
    } else if (target.businessType === "settlement") {
      await confirmProjectAffiliateSettlementFactWithCapability(
        props.projectId,
        target.fact.id,
        body
      );
    } else {
      await confirmProjectAffiliatePaymentFactWithCapability(
        props.projectId,
        target.fact.id,
        body
      );
    }
    confirmVisible.value = false;
    confirmTarget.value = null;
    showNotice("外部信息已确认并留存当前签名；该动作不是我方审批。");
    await load();
    emit("changed");
  } catch (error) {
    confirmError.value = errorMessage(error, "外部信息确认失败");
  } finally {
    confirmBusy.value = false;
  }
}

async function confirmProjectAffiliateContractFactWithCapability(
  projectId: string,
  factId: string,
  body: Parameters<typeof confirmProjectAffiliateContractFact>[2]
) {
  const capability = await fetchProjectAffiliateFactCapability(
    projectId,
    "contract",
    factId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedFact = capability.factId === factId;
  if (!matchesRequestedFact) throw new Error("施工企业合同事实已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "confirm_affiliate_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能确认该施工企业外部事实");
  return confirmProjectAffiliateContractFact(projectId, factId, body);
}

async function confirmProjectAffiliateSettlementFactWithCapability(
  projectId: string,
  factId: string,
  body: Parameters<typeof confirmProjectAffiliateSettlementFact>[2]
) {
  const capability = await fetchProjectAffiliateFactCapability(
    projectId,
    "settlement",
    factId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedFact = capability.factId === factId;
  if (!matchesRequestedFact) throw new Error("施工企业结算事实已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "confirm_affiliate_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能确认该施工企业外部事实");
  return confirmProjectAffiliateSettlementFact(projectId, factId, body);
}

async function confirmProjectAffiliatePaymentFactWithCapability(
  projectId: string,
  factId: string,
  body: Parameters<typeof confirmProjectAffiliatePaymentFact>[2]
) {
  const capability = await fetchProjectAffiliateFactCapability(
    projectId,
    "payment",
    factId
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedFact = capability.factId === factId;
  if (!matchesRequestedFact) throw new Error("施工企业付款事实已变化，请刷新后重试");
  const operationAllowed = capability.availableActions.includes(
    "confirm_affiliate_fact"
  );
  if (!operationAllowed) throw new Error("当前用户不能确认该施工企业外部事实");
  return confirmProjectAffiliatePaymentFact(projectId, factId, body);
}

function openSupplement(target: ConfirmTarget) {
  supplementTarget.value = target;
  supplementFiles.value = [];
  supplementDescription.value = "";
  supplementError.value = "";
  supplementVisible.value = true;
}

async function submitSupplement() {
  const target = supplementTarget.value;
  if (!target) return;
  supplementBusy.value = true;
  supplementError.value = "";
  try {
    const file = selectedEvidenceFile(supplementFiles.value, true);
    if (!file) throw new Error("请选择补充外部依据文件");
    await supplementProjectAffiliateBusinessEvidenceWithCapability(
      props.projectId,
      target,
      file,
      required(supplementDescription.value, "补充依据说明")
    );
    supplementVisible.value = false;
    supplementTarget.value = null;
    showNotice("外部依据已作为新版本追加，原确认事实未被覆盖。");
    await load();
    emit("changed");
  } catch (error) {
    supplementError.value = errorMessage(error, "补充外部依据失败");
  } finally {
    supplementBusy.value = false;
  }
}

async function supplementProjectAffiliateBusinessEvidenceWithCapability(
  projectId: string,
  target: ConfirmTarget,
  file: File,
  description: string
) {
  const capability = await fetchProjectAffiliateFactCapability(
    projectId,
    target.businessType,
    target.fact.id
  );
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("项目已变化，请刷新后重试");
  const matchesRequestedFact = capability.factId === target.fact.id;
  if (!matchesRequestedFact) {
    throw new Error("施工企业外部事实已变化，请刷新后重试");
  }
  const operationAllowed = capability.availableActions.includes(
    "supplement_affiliate_evidence"
  );
  if (!operationAllowed) throw new Error("当前用户不能为该施工企业外部事实补充依据");
  const fileFormatError = validateContractDocumentFile(file);
  if (fileFormatError) {
    throw new Error(fileFormatError);
  }
  const uploaded = await uploadProjectAffiliateBusinessPrivateFile(
    projectId,
    target.businessType,
    target.fact.id,
    file,
    file.name
  );
  return supplementProjectAffiliateBusinessEvidence(
    projectId,
    target.fact.id,
    {
      businessType: target.businessType,
      fileId: uploaded.id,
      idempotencyKey: crypto.randomUUID(),
      description
    }
  );
}

function targetOf(
  businessType: RecordType,
  fact:
    | ProjectAffiliateContractFactReadModel
    | ProjectAffiliateSettlementFactReadModel
    | ProjectAffiliatePaymentFactReadModel
): ConfirmTarget {
  return { businessType, fact } as ConfirmTarget;
}

function changeSettlementRelationship() {
  settlementForm.value.contractLedgerId = "";
  settlementForm.value.affiliateCompanyContractId = "";
  settlementForm.value.counterpartyName = "";
}
function syncUpwardContract() {
  const contract = referenceOptions.value?.contracts.find((c) => c.id === settlementForm.value.affiliateCompanyContractId);
  settlementForm.value.contractLedgerId = contract?.id ?? "";
  settlementForm.value.counterpartyName = contract?.companyEntityNameSnapshot ?? "";
}
function syncSettlementContract() {
  const fact = data.value?.contracts.find(
    (item) => item.ledgerId === settlementForm.value.contractLedgerId
  );
  settlementForm.value.counterpartyName = fact?.counterpartyName ?? "";
}

function syncPaymentContract() {
  const fact = data.value?.contracts.find(
    (item) => item.ledgerId === paymentForm.value.contractLedgerId
  );
  paymentForm.value.counterpartyName = fact?.counterpartyName ?? "";
  paymentForm.value.settlementLedgerId = "";
  paymentForm.value.paymentRequestId = "";
  paymentForm.value.paymentRequestCode = "";
  paymentForm.value.paymentKind = isDirectPaymentContract(fact?.contractType)
    ? "direct_contract"
    : "normal";
}

function actionAvailable(
  fact: { availableActions: string[] },
  action: string
) {
  return fact.availableActions.includes(action);
}

function createContractForm() {
  return {
    contractType: "" as ProjectAffiliateContractType | "",
    externalContractReference: "",
    counterpartyName: "",
    signedAt: todayText(),
    pricingMode: "固定总价",
    amountYuan: "",
    basisType: "written" as "written" | "oral",
    advanceAllowed: false,
    advanceLimitYuan: "",
    advanceTermsSummary: "",
    effectDirection: "increase" as "increase" | "decrease",
    description: "",
    adjustsFactId: ""
  };
}

function createSettlementForm() {
  return {
    contractLedgerId: "",
    affiliateCompanyContractId: "",
    counterpartyName: "",
    settledAt: todayText(),
    periodLabel: "",
    amountYuan: "",
    basisType: "written" as "written" | "oral",
    effectDirection: "increase" as "increase" | "decrease",
    description: "",
    adjustsFactId: ""
  };
}

function createPaymentForm() {
  return {
    contractLedgerId: "",
    settlementLedgerId: "",
    paymentRequestId: "",
    paymentRequestCode: "",
    counterpartyName: "",
    paidAt: todayText(),
    amountYuan: "",
    paymentKind: "normal" as ProjectAffiliatePaymentKind,
    externalPaymentReference: "",
    basisType: "written" as "written" | "oral",
    effectDirection: "increase" as "increase" | "decrease",
    description: "",
    adjustsFactId: ""
  };
}

function selectedEvidenceFile(files: JgUploaderFileItem[], requiredFile = false) {
  const raw = files[0]?.localFile;
  if (!(raw instanceof File)) {
    if (requiredFile) throw new Error("请选择外部依据文件");
    const basis =
      recordType.value === "contract"
        ? contractForm.value.basisType
        : recordType.value === "settlement"
          ? settlementForm.value.basisType
          : paymentForm.value.basisType;
    if (basis === "written") throw new Error("书面依据必须上传外部文件");
    return undefined;
  }
  return raw;
}

function positiveCents(value: string, label: string) {
  let cents: string;
  try {
    cents = yuanTextToCentsText(value.trim());
  } catch {
    throw new Error(`${label}必须填写合法金额`);
  }
  if (cents === "0") throw new Error(`${label}必须大于零`);
  return cents;
}

function required(value: string, label: string) {
  const normalized = value.trim();
  if (!normalized) throw new Error(`请填写${label}`);
  return normalized;
}

function formatMoney(value: string | null) {
  return formatCentsDisplay(value, { emptyText: "无固定总价" });
}

function formatDate(value: string) {
  return dateText(value) || "-";
}

function dateText(value: string) {
  return value ? formatBeijingDate(value, "") : "";
}

function todayText() {
  return todayBeijingDate();
}

function contractTypeBadges(value: string) {
  return resolveContractTypeDisplayBadges(value, { relationship: "outside" });
}

watch(
  () => contractForm.value.contractType,
  (nextType) => {
    if (isDirectPaymentContract(nextType)) {
      contractForm.value.advanceAllowed = false;
      contractForm.value.advanceLimitYuan = "";
      contractForm.value.advanceTermsSummary = "";
    }
  }
);

function paymentKindLabel(value: string) {
  return paymentKindOptions.find((option) => option.value === value)?.label ?? "其他付款类型";
}

function basisLabel(value: string) {
  return value === "written" ? "书面" : "口头";
}

function statusLabel(value: string) {
  if (value === "confirmed") return "已确认";
  if (value === "voided") return "已作废";
  return "待确认";
}

function statusTheme(value: string): "success" | "warning" | "default" {
  if (value === "confirmed") return "success";
  if (value === "voided") return "default";
  return "warning";
}

function affiliateContractMobileFacts(row: ProjectAffiliateContractFactReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "signedAt", label: "签订日期", value: formatDate(row.signedAt), mono: true },
    { key: "basisType", label: "依据", value: basisLabel(row.basisType) }
  ];
  if (row.amountCents === null) {
    facts.push({ key: "amountNature", label: "合同金额", value: "无固定总价", fullWidth: true });
  }
  if (row.description?.trim()) {
    facts.push({ key: "description", label: "说明", value: row.description.trim(), fullWidth: true });
  }
  return facts;
}

function affiliateSettlementMobileFacts(row: ProjectAffiliateSettlementFactReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "settledAt", label: "结算日期", value: formatDate(row.settledAt), mono: true },
    { key: "basisType", label: "依据", value: basisLabel(row.basisType) }
  ];
  if (row.description?.trim()) {
    facts.push({ key: "description", label: "说明", value: row.description.trim(), fullWidth: true });
  }
  return facts;
}

function affiliatePaymentMobileFacts(row: ProjectAffiliatePaymentFactReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "paidAt", label: "付款日期", value: formatDate(row.paidAt), mono: true },
    { key: "basisType", label: "依据", value: basisLabel(row.basisType) }
  ];
  if (row.description?.trim()) {
    facts.push({ key: "description", label: "说明", value: row.description.trim(), fullWidth: true });
  }
  return facts;
}

function showNotice(message: string) {
  noticeTheme.value = "success";
  notice.value = message;
}

function errorMessage(error: unknown, fallback: string) {
  return formatUnknownApiError(error, fallback);
}
</script>

<template>
  <t-card
    class="affiliate-ledger"
    :bordered="true"
  >
    <header class="affiliate-ledger__header">
      <div>
        <h2>{{ contractsOnly ? "表外合同补录（施工企业 ↔ 下游单位）" : "施工企业业务持续接管" }}</h2>
        <p>
          {{ contractsOnly
            ? "登记施工企业与下游单位已在线下签完且系统外无历史结/付款的表外合同，经合同部主管确认生效后入账（不补造我方用章审批）。"
            : "外部合同、结算和付款只形成可复核不可变账本，不补造我方审批、用章或资金执行。" }}
        </p>
      </div>
      <t-space break-line>
        <t-button
          v-if="data?.availableActions.includes('record_contract')"
          :theme="contractsOnly ? 'primary' : 'default'"
          :variant="contractsOnly ? 'base' : 'outline'"
          @click="openRecord('contract')"
        >
          {{ contractsOnly ? "补录已签表外合同" : "登记外部合同" }}
        </t-button>
        <t-button
          v-if="!contractsOnly && data?.availableActions.includes('record_settlement')"
          variant="outline"
          @click="openRecord('settlement')"
        >
          登记外部结算
        </t-button>
        <t-button
          v-if="!contractsOnly && data?.availableActions.includes('record_payment')"
          theme="primary"
          @click="openRecord('payment')"
        >
          登记外部付款
        </t-button>
      </t-space>
    </header>

    <t-alert
      theme="warning"
      title="主体与资金边界"
      message="签约主体与实际付款方分别记录；真实代付保留原债务并形成主体间往来；本台账不会创建我方付款申请、实付记录或审批流程。"
    />
    <t-alert
      v-if="notice"
      :theme="noticeTheme"
      :message="notice"
    />
    <t-alert
      v-if="loadError"
      theme="error"
      title="台账读取失败"
      :message="loadError"
    />

    <t-loading
      :loading="loading"
      :delay="200"
      show-overlay
    >
      <t-tabs v-model="activeTab">
        <t-tab-panel
          value="contract"
          :label="`外部合同 (${data?.contracts.length ?? 0})`"
        >
          <div
            v-if="isCompact"
            class="affiliate-mobile-cards"
            aria-label="外部合同记录列表"
          >
            <t-empty
              v-if="!sortedContracts.length"
              title="暂无外部合同记录"
            />
            <JgMobileRecordCard
              v-for="row in sortedContracts"
              :key="row.id"
              :data-deep-link-id="row.id"
              :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              :title="row.counterpartyName || row.externalContractReference"
              :code="row.externalContractReference"
              :status-label="statusLabel(row.status)"
              :status-tone="statusTheme(row.status)"
              :amount-label="row.amountCents !== null ? '合同金额' : undefined"
              :amount="row.amountCents !== null ? formatMoney(row.amountCents) : undefined"
              :facts="affiliateContractMobileFacts(row)"
            >
              <template #subtitle>
                <span class="affiliate-ledger__type-badges">
                  <span>{{ contractTypeBadges(row.contractType).categoryLabel }}</span>
                  <JgStatusTag
                    v-if="contractTypeBadges(row.contractType).settlementBadge"
                    :label="contractTypeBadges(row.contractType).settlementBadge!.shortLabel"
                    :tone="contractTypeBadges(row.contractType).settlementBadge!.tone"
                    size="small"
                  />
                </span>
              </template>
              <template
                v-if="normalizedFocusRecordId === row.id"
                #tags
              >
                <JgStatusTag
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </template>
              <template #actions>
                <t-button
                  v-if="actionAvailable(row, 'confirm')"
                  theme="primary"
                  size="small"
                  @click="openConfirmation(targetOf('contract', row))"
                >
                  确认归档
                </t-button>
                <t-button
                  size="small"
                  variant="text"
                  @click="emit('select-progress', { businessType: 'affiliate_contract', businessId: row.id, title: row.counterpartyName || row.externalContractReference })"
                >
                  查看进度
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'void')"
                  theme="danger"
                  variant="outline"
                  size="small"
                  @click="openVoidContract(row)"
                >
                  作废撤回
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  variant="outline"
                  size="small"
                  @click="openSupplement(targetOf('contract', row))"
                >
                  补充文件
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_correction')"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('contract', row), 'correction')"
                >
                  追加更正
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('contract', row), 'reversal')"
                >
                  追加反向
                </t-button>
              </template>
            </JgMobileRecordCard>
          </div>
          <JgLedgerTable
            v-else
            row-key="id"
            size="small"
            :preferences="contractTablePrefs"
            :data="sortedContracts"
            empty="暂无外部合同记录"
            @sort-change="handleContractSortChange"
            @reset-preferences="handleResetContractPreferences"
          >
            <template #contractType="{ row }">
              <div class="affiliate-ledger__type-badges">
                <span>{{ contractTypeBadges(row.contractType).categoryLabel }}</span>
                <JgStatusTag
                  v-if="contractTypeBadges(row.contractType).settlementBadge"
                  :label="contractTypeBadges(row.contractType).settlementBadge!.shortLabel"
                  :tone="contractTypeBadges(row.contractType).settlementBadge!.tone"
                  size="small"
                />
              </div>
            </template>
            <template #amountCents="{ row }">
              <span class="jg-money">{{ formatMoney(row.amountCents) }}</span>
            </template>
            <template #signedAt="{ row }">
              {{ formatDate(row.signedAt) }}
            </template>
            <template #description="{ row }">
              <JgLedgerSummaryCell :text="row.description" />
            </template>
            <template #basisType="{ row }">
              <t-tag
                variant="light"
                :theme="row.basisType === 'written' ? 'primary' : 'warning'"
              >
                {{ basisLabel(row.basisType) }}
              </t-tag>
            </template>
            <template #status="{ row }">
              <t-space
                size="small"
                align="center"
                :data-deep-link-id="row.id"
                :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              >
                <t-tag
                  variant="light"
                  :theme="statusTheme(row.status)"
                >
                  {{ statusLabel(row.status) }}
                </t-tag>
                <JgStatusTag
                  v-if="normalizedFocusRecordId === row.id"
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </t-space>
            </template>
            <template #operation="{ row }">
              <t-space size="small" break-line>
                <t-button
                  v-if="actionAvailable(row, 'confirm')"
                  size="small"
                  theme="primary"
                  @click="openConfirmation(targetOf('contract', row))"
                >
                  确认归档
                </t-button>
                <t-link
                  theme="default"
                  @click="emit('select-progress', { businessType: 'affiliate_contract', businessId: row.id, title: row.counterpartyName || row.externalContractReference })"
                >
                  查看进度
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'void')"
                  theme="danger"
                  @click="openVoidContract(row)"
                >
                  作废撤回
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  @click="openSupplement(targetOf('contract', row))"
                >
                  补充文件
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_correction')"
                  @click="openAdjustment(targetOf('contract', row), 'correction')"
                >
                  追加更正
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  @click="openAdjustment(targetOf('contract', row), 'reversal')"
                >
                  追加反向
                </t-link>
              </t-space>
            </template>
          </JgLedgerTable>
        </t-tab-panel>

        <t-tab-panel
          v-if="!contractsOnly"
          value="settlement"
          :label="`外部结算 (${data?.settlements.length ?? 0})`"
        >
          <div
            v-if="isCompact"
            class="affiliate-mobile-cards"
            aria-label="外部结算记录列表"
          >
            <t-empty
              v-if="!sortedSettlements.length"
              title="暂无外部结算记录"
            />
            <JgMobileRecordCard
              v-for="row in sortedSettlements"
              :key="row.id"
              :data-deep-link-id="row.id"
              :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              :title="row.counterpartyName"
              :code="row.periodLabel"
              :subtitle="row.affiliateCompanyContractId ? '对上（施工企业—我方）' : '表外（施工企业签约）'"
              :status-label="statusLabel(row.status)"
              :status-tone="row.status === 'confirmed' ? 'success' : 'warning'"
              amount-label="结算金额"
              :amount="formatMoney(row.amountCents)"
              :facts="affiliateSettlementMobileFacts(row)"
            >
              <template
                v-if="normalizedFocusRecordId === row.id"
                #tags
              >
                <JgStatusTag
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </template>
              <template #actions>
                <t-button
                  v-if="actionAvailable(row, 'confirm')"
                  theme="primary"
                  variant="outline"
                  size="small"
                  @click="openConfirmation(targetOf('settlement', row))"
                >
                  确认
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  variant="outline"
                  size="small"
                  @click="openSupplement(targetOf('settlement', row))"
                >
                  补充文件
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_correction')"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('settlement', row), 'correction')"
                >
                  追加更正
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('settlement', row), 'reversal')"
                >
                  追加反向
                </t-button>
              </template>
            </JgMobileRecordCard>
          </div>
          <JgLedgerTable
            v-else
            row-key="id"
            size="small"
            :preferences="settlementTablePrefs"
            :data="sortedSettlements"
            empty="暂无外部结算记录"
            @sort-change="handleSettlementSortChange"
            @reset-preferences="handleResetSettlementPreferences"
          >
            <template #amountCents="{ row }">
              <span class="jg-money">{{ formatMoney(row.amountCents) }}</span>
            </template>
            <template #settledAt="{ row }">
              {{ formatDate(row.settledAt) }}
            </template>
            <template #description="{ row }">
              <JgLedgerSummaryCell :text="row.description" />
            </template>
            <template #basisType="{ row }">
              <t-tag
                variant="light"
                :theme="row.basisType === 'written' ? 'primary' : 'warning'"
              >
                {{ basisLabel(row.basisType) }}
              </t-tag>
            </template>
            <template #status="{ row }">
              <t-space
                size="small"
                align="center"
                :data-deep-link-id="row.id"
                :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              >
                <t-tag
                  variant="light"
                  :theme="row.status === 'confirmed' ? 'success' : 'warning'"
                >
                  {{ statusLabel(row.status) }}
                </t-tag>
                <JgStatusTag
                  v-if="normalizedFocusRecordId === row.id"
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </t-space>
            </template>
            <template #operation="{ row }">
              <t-space size="small" break-line>
                <t-link
                  v-if="actionAvailable(row, 'confirm')"
                  theme="primary"
                  @click="openConfirmation(targetOf('settlement', row))"
                >
                  确认
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  @click="openSupplement(targetOf('settlement', row))"
                >
                  补充文件
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_correction')"
                  @click="openAdjustment(targetOf('settlement', row), 'correction')"
                >
                  追加更正
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  @click="openAdjustment(targetOf('settlement', row), 'reversal')"
                >
                  追加反向
                </t-link>
              </t-space>
            </template>
          </JgLedgerTable>
        </t-tab-panel>

        <t-tab-panel
          v-if="!contractsOnly"
          value="payment"
          :label="`外部付款 (${data?.payments.length ?? 0})`"
        >
          <div
            v-if="isCompact"
            class="affiliate-mobile-cards"
            aria-label="外部付款记录列表"
          >
            <t-empty
              v-if="!sortedPayments.length"
              title="暂无外部付款记录"
            />
            <JgMobileRecordCard
              v-for="row in sortedPayments"
              :key="row.id"
              :data-deep-link-id="row.id"
              :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              :title="row.counterpartyName"
              :code="row.externalPaymentReference || undefined"
              :subtitle="paymentKindLabel(row.paymentKind)"
              :status-label="statusLabel(row.status)"
              :status-tone="row.status === 'confirmed' ? 'success' : 'warning'"
              amount-label="付款金额"
              :amount="formatMoney(row.amountCents)"
              :facts="affiliatePaymentMobileFacts(row)"
            >
              <template
                v-if="normalizedFocusRecordId === row.id"
                #tags
              >
                <JgStatusTag
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </template>
              <template #actions>
                <t-button
                  v-if="actionAvailable(row, 'confirm')"
                  theme="primary"
                  variant="outline"
                  size="small"
                  @click="openConfirmation(targetOf('payment', row))"
                >
                  确认
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  variant="outline"
                  size="small"
                  @click="openSupplement(targetOf('payment', row))"
                >
                  补充文件
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_correction')"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('payment', row), 'correction')"
                >
                  追加更正
                </t-button>
                <t-button
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  variant="outline"
                  size="small"
                  @click="openAdjustment(targetOf('payment', row), 'reversal')"
                >
                  追加反向
                </t-button>
              </template>
            </JgMobileRecordCard>
          </div>
          <JgLedgerTable
            v-else
            row-key="id"
            size="small"
            :preferences="paymentTablePrefs"
            :data="sortedPayments"
            empty="暂无外部付款记录"
            @sort-change="handlePaymentSortChange"
            @reset-preferences="handleResetPaymentPreferences"
          >
            <template #paymentKind="{ row }">
              {{ paymentKindLabel(row.paymentKind) }}
            </template>
            <template #amountCents="{ row }">
              <span class="jg-money">{{ formatMoney(row.amountCents) }}</span>
            </template>
            <template #paidAt="{ row }">
              {{ formatDate(row.paidAt) }}
            </template>
            <template #description="{ row }">
              <JgLedgerSummaryCell :text="row.description" />
            </template>
            <template #basisType="{ row }">
              <t-tag
                variant="light"
                :theme="row.basisType === 'written' ? 'primary' : 'warning'"
              >
                {{ basisLabel(row.basisType) }}
              </t-tag>
            </template>
            <template #status="{ row }">
              <t-space
                size="small"
                align="center"
                :data-deep-link-id="row.id"
                :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
              >
                <t-tag
                  variant="light"
                  :theme="row.status === 'confirmed' ? 'success' : 'warning'"
                >
                  {{ statusLabel(row.status) }}
                </t-tag>
                <JgStatusTag
                  v-if="normalizedFocusRecordId === row.id"
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </t-space>
            </template>
            <template #operation="{ row }">
              <t-space size="small" break-line>
                <t-link
                  v-if="actionAvailable(row, 'confirm')"
                  theme="primary"
                  @click="openConfirmation(targetOf('payment', row))"
                >
                  确认
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'supplement_evidence')"
                  @click="openSupplement(targetOf('payment', row))"
                >
                  补充文件
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_correction')"
                  @click="openAdjustment(targetOf('payment', row), 'correction')"
                >
                  追加更正
                </t-link>
                <t-link
                  v-if="actionAvailable(row, 'record_reversal')"
                  theme="danger"
                  @click="openAdjustment(targetOf('payment', row), 'reversal')"
                >
                  追加反向
                </t-link>
              </t-space>
            </template>
          </JgLedgerTable>
        </t-tab-panel>
      </t-tabs>
    </t-loading>

    <JgFullscreenActionPage
      v-model:visible="recordVisible"
      :title="drawerTitle"
      back-label="返回外部业务台账"
      :busy="recordBusy"
    >
      <div class="affiliate-ledger__form jg-surface-panel">
        <t-alert
          v-if="recordMode !== 'original'"
          theme="warning"
          message="更正和反向将追加新事实，不会覆盖或删除已确认原记录。反向金额必须等于当前有效金额。"
        />

        <template v-if="recordType === 'contract'">
          <div class="affiliate-ledger__field">
            <span class="jg-field-label">合同类型与结算方式</span>
            <JgContractTypeSettlementPicker
              ref="contractTypePickerRef"
              :model-value="contractForm.contractType"
              relationship="outside"
              :disabled="recordMode !== 'original'"
              :reset-key="contractTypePickerResetKey"
              test-id-prefix="affiliate-contract-type-picker"
              @update:model-value="onContractTypeChange"
            />
          </div>
          <t-input
            v-model="contractForm.externalContractReference"
            label="外部合同编号"
            :disabled="recordMode !== 'original'"
          />
          <t-select
            v-if="recordMode==='original'"
            v-model="counterpartyVersionId"
            :options="counterparties"
            filterable
            clearable
            placeholder="可选：从已有合作单位档案选择（也可直接在下方输入新单位名称）"
            aria-label="合同相对方档案"
          />
          <t-input
            v-model="contractForm.counterpartyName"
            label="合同相对方（选填档案或直接输入新下游单位名称，保存入台账时自动建档并分类）"
            placeholder="例如：福建某建材有限公司"
            :readonly="recordMode !== 'original'"
            @change="onManualCounterpartyInput"
          />
          <t-date-picker
            v-model="contractForm.signedAt"
            label="签订日期"
            value-type="YYYY-MM-DD"
            :disabled="recordMode !== 'original'"
          />
          <t-select
            v-model="contractForm.pricingMode"
            label="计价方式"
            :options="pricingModeOptions"
            :disabled="recordMode !== 'original'"
          />
          <label
            v-if="pricingModeToAmountNature(contractForm.pricingMode) === 'fixed'"
            class="affiliate-ledger__field"
          >
            <span class="jg-field-label">合同金额（元）</span>
            <JgMoneyInput
              v-model="contractForm.amountYuan"
              unit="yuan"
              required
            />
          </label>
          <label
            v-if="!isDirectPaymentContract(contractForm.contractType)"
            class="affiliate-ledger__switch-field"
          >
            <span class="jg-field-label">冻结预付款约定</span>
            <t-switch
              v-model="contractForm.advanceAllowed"
              :disabled="recordMode !== 'original'"
            />
          </label>
          <template v-if="!isDirectPaymentContract(contractForm.contractType) && contractForm.advanceAllowed">
            <label class="affiliate-ledger__field">
              <span class="jg-field-label">预付款上限（元）</span>
              <JgMoneyInput
                v-model="contractForm.advanceLimitYuan"
                unit="yuan"
                required
                :disabled="recordMode !== 'original'"
              />
            </label>
            <label class="affiliate-ledger__field">
              <span class="jg-field-label">预付款约定摘要</span>
              <t-textarea
                v-model="contractForm.advanceTermsSummary"
                :disabled="recordMode !== 'original'"
              />
            </label>
          </template>
        </template>

        <template v-else-if="recordType === 'settlement'">
          <t-select
            v-model="settlementRelationship"
            label="结算签约关系"
            :disabled="recordMode !== 'original'"
            :options="[{ label: '表外下游结算（确认项目成本）', value: 'outside' }, { label: '对上结算（仅主体往来）', value: 'upward' }]"
            @change="changeSettlementRelationship"
          />
          <t-select
            v-if="settlementRelationship === 'outside'"
            v-model="settlementForm.contractLedgerId"
            label="已确认外部合同"
            :options="settlementContractOptions"
            :disabled="recordMode !== 'original'"
            @change="syncSettlementContract"
          />
          <t-select
            v-if="settlementRelationship === 'upward'"
            v-model="settlementForm.affiliateCompanyContractId"
            label="对上合同（必填）"
            placeholder="请按合同编号或名称选择"
            :options="affiliateCompanyContractOptions"
            :disabled="recordMode !== 'original'"
            clearable
            filterable
            @change="syncUpwardContract"
          />
          <t-input
            v-model="settlementForm.counterpartyName"
            label="结算相对方"
            disabled
          />
          <t-date-picker
            v-model="settlementForm.settledAt"
            label="结算日期"
            value-type="YYYY-MM-DD"
          />
          <t-input
            v-model="settlementForm.periodLabel"
            label="结算期间"
          />
          <label class="affiliate-ledger__field">
            <span class="jg-field-label">结算金额（元）</span>
            <JgMoneyInput
              v-model="settlementForm.amountYuan"
              unit="yuan"
              required
            />
          </label>
        </template>

        <template v-else>
          <t-select
            v-model="paymentForm.contractLedgerId"
            label="已确认外部合同"
            :options="contractOptions"
            :disabled="recordMode !== 'original'"
            @change="syncPaymentContract"
          />
          <t-select
            v-model="paymentForm.paymentKind"
            label="付款类型"
            :options="recordMode === 'original' ? newPaymentKindOptions : paymentKindOptions"
            :disabled="recordMode !== 'original'"
          />
          <t-select
            v-if="paymentForm.paymentKind === 'normal'"
            v-model="paymentForm.settlementLedgerId"
            label="已确认外部结算"
            :options="paymentSettlementOptions"
            :disabled="recordMode !== 'original'"
          />
          <t-input
            v-model="paymentForm.paymentRequestCode"
            label="已审批付款申请业务单号"
            placeholder="正常付款请输入业务单号"
            :disabled="recordMode !== 'original'"
          />
          <t-alert
            v-if="recordMode === 'original'"
            theme="info"
            message="已发生的紧急或漏录付款不得补造审批；留空业务单号并在说明中填写事后补录原因，提交后进入付款事实复核。"
          />
          <t-input
            v-model="paymentForm.counterpartyName"
            label="付款相对方"
            disabled
          />
          <t-date-picker
            v-model="paymentForm.paidAt"
            label="付款日期"
            value-type="YYYY-MM-DD"
          />
          <label class="affiliate-ledger__field">
            <span class="jg-field-label">付款金额（元）</span>
            <JgMoneyInput
              v-model="paymentForm.amountYuan"
              unit="yuan"
              required
            />
          </label>
          <t-input
            v-if="recordMode === 'original'"
            v-model="paymentForm.externalPaymentReference"
            label="外部付款唯一流水号"
          />
        </template>

        <t-select
          v-if="recordMode === 'correction'"
          :model-value="
            recordType === 'contract'
              ? contractForm.effectDirection
              : recordType === 'settlement'
                ? settlementForm.effectDirection
                : paymentForm.effectDirection
          "
          label="金额调整方向"
          :options="effectDirectionOptions"
          @change="setEffectDirection"
        />
        <t-select
          :model-value="
            recordType === 'contract'
              ? contractForm.basisType
              : recordType === 'settlement'
                ? settlementForm.basisType
                : paymentForm.basisType
          "
          label="事实依据"
          :options="basisOptions"
          @change="setBasisType"
        />
        <JgFileUploader
          v-model="evidenceFiles"
          variant="dropzone"
          :max="1"
          :defer-upload="true"
          :disabled="recordBusy"
          :accept="CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT"
          :validate-file="validateContractDocumentFile"
          label="上传外部合同、结算或付款依据"
          select-button-text="选择外部依据文件"
          hint="支持 PDF、Word、Excel 与常见图片，支持拖拽、粘贴或移动端拍照，选完即支持在线预览"
          preview-reason="外部业务依据在线预览"
          pdf-preview-mode="dialog"
        />
        <label class="affiliate-ledger__field">
          <span class="jg-field-label">说明</span>
          <t-textarea
            :model-value="
              recordType === 'contract'
                ? contractForm.description
                : recordType === 'settlement'
                  ? settlementForm.description
                  : paymentForm.description
            "
            @change="setDescription"
          />
        </label>
        <t-alert
          v-if="recordError"
          theme="error"
          :message="recordError"
        />
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="recordBusy"
          @click="recordVisible = false"
        >
          取消
        </t-button>
        <t-button
          theme="primary"
          :loading="recordBusy"
          :disabled="!canSubmitRecord"
          @click="submitRecord"
        >
          追加到台账
        </t-button>
      </template>
    </JgFullscreenActionPage>

    <SensitiveActionDialog
      v-model="confirmVisible"
      title="确认施工企业外部业务事实"
      :description="selfConfirmDialogDescription"
      confirm-text="确认并冻结"
      confirm-theme="primary"
      :require-password="true"
      :require-reason="isContractSelfConfirm"
      reason-label="主管自确认说明"
      :loading="confirmBusy"
      :error="confirmError"
      @confirm="submitConfirmation"
      @cancel="confirmTarget = null"
    />

    <SensitiveActionDialog
      v-model="voidVisible"
      title="作废撤回待确认表外合同"
      description="作废后该待确认记录将转为「已作废」终态，原记录保留在不可变台账中留痕且不可恢复，同时从待办列表移除。"
      :facts="voidDialogFacts"
      confirm-text="确认作废撤回"
      confirm-theme="danger"
      :require-password="true"
      :require-reason="true"
      reason-label="作废原因"
      :loading="voidBusy"
      :error="voidError"
      @confirm="submitVoidContract"
      @cancel="voidTarget = null"
    />

    <JgFullscreenActionPage
      v-model:visible="supplementVisible"
      title="补充外部依据"
      subtitle="补充文件将作为独占的新证据版本追加，不修改已确认事实。"
      back-label="返回外部业务台账"
      :busy="supplementBusy"
    >
      <div class="affiliate-ledger__form jg-surface-panel">
        <t-alert
          theme="info"
          message="补充文件将作为独占的新证据版本追加，不修改已确认事实。"
        />
        <JgFileUploader
          v-model="supplementFiles"
          variant="dropzone"
          :max="1"
          :defer-upload="true"
          :disabled="supplementBusy"
          :accept="CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT"
          :validate-file="validateContractDocumentFile"
          label="上传补充外部依据文件"
          select-button-text="选择补充依据文件"
          hint="支持 PDF、Word、Excel 与常见图片，支持拖拽、粘贴或移动端拍照，选完即支持在线预览"
          preview-reason="补充外部依据在线预览"
          pdf-preview-mode="dialog"
        />
        <label class="affiliate-ledger__field">
          <span class="jg-field-label">补充依据说明</span>
          <t-textarea
            v-model="supplementDescription"
          />
        </label>
        <t-alert
          v-if="supplementError"
          theme="error"
          :message="supplementError"
        />
      </div>
      <template #footer>
        <t-button
          variant="outline"
          :disabled="supplementBusy"
          @click="supplementVisible = false"
        >
          取消
        </t-button>
        <t-button
          theme="primary"
          :loading="supplementBusy"
          @click="submitSupplement"
        >
          追加依据
        </t-button>
      </template>
    </JgFullscreenActionPage>
  </t-card>
</template>

<style scoped>
.affiliate-ledger {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-lg);
}

.affiliate-ledger > * {
  min-width: 0;
}

.affiliate-ledger__header {
  align-items: flex-start;
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md) var(--jg-space-lg);
  justify-content: space-between;
  min-width: 0;
}

.affiliate-ledger__header h2,
.affiliate-ledger__header p {
  margin: 0;
}

.affiliate-ledger__header p {
  color: var(--jg-color-text-secondary);
  margin-top: var(--jg-space-xs);
}

.affiliate-ledger__form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  padding-bottom: var(--jg-space-xl);
}

.affiliate-ledger__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.affiliate-ledger__type-badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.affiliate-ledger__switch-field {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-sm);
  justify-self: start;
}

.affiliate-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-md);
  min-width: 0;
}

@container jg-page (max-width: 1100px) {
  .affiliate-ledger__header {
    align-items: stretch;
    flex-direction: column;
  }
}

@media (max-width: 767px) {
  .affiliate-ledger__header {
    align-items: stretch;
    flex-direction: column;
  }

  .affiliate-ledger__form {
    padding: var(--jg-space-md);
    padding-bottom: var(--jg-space-xl);
  }

  .affiliate-ledger__form :deep(.t-input.t-input--prefix) {
    flex-wrap: wrap;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    align-items: center;
  }

  .affiliate-ledger__form :deep(.t-input.t-input--prefix > .t-input__prefix:not(.t-input__prefix-icon)) {
    flex: 1 0 100%;
    width: 100%;
    height: auto;
    margin-right: 0;
    margin-bottom: var(--jg-space-xs);
    text-align: left;
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: var(--jg-line-height-tight);
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
  }

  .affiliate-ledger__form :deep(.t-input.t-input--prefix > .t-input__inner) {
    flex: 1 1 0%;
    min-width: 0;
  }
}
</style>
