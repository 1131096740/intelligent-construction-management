<script setup lang="ts">
import {
  isUpwardContractTypeKey,
  type UpwardContractTypeKey
} from "@jiangkong/shared-domain";
import { formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import { formatBeijingDate, todayBeijingDate } from "../../../lib/date-display";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  pricingModeToAmountNature
} from "../../../lib/contract-pricing-mode";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch
} from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import { useAuthStore } from "../../../auth/auth.store";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition
} from "../../../app/use-table-preferences";
import type { TableSort, UploadFile } from "tdesign-vue-next";
import {
  parseSortableBigInt,
  parseSortableTimestamp,
  resolveNextProjectTableSort
} from "../project-ledger-table.helpers";
import {
  confirmProjectAffiliateCompanyContract,
  createProjectAffiliateCompanyContractRecordAttemptState,
  fetchProjectAffiliateCompanyContracts,
  recordProjectAffiliateCompanyContractWithUpload,
  type ProjectAffiliateCompanyContractRecordAttemptState,
  type ProjectAffiliateCompanyContractReadModel,
  type ProjectAffiliateCompanyContractsReadModel
} from "../../../api/core-flow-read.api";
import {
  CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT,
  validateContractDocumentFile
} from "../../../components/file-upload-policy.config";
import {
  fetchActiveCompanyEntities,
  type CompanyEntityModel
} from "../../../api/company-entity.api";
import JgContractTypeSettlementPicker from "../../../components/JgContractTypeSettlementPicker.vue";
import { resolveContractTypeDisplayBadges } from "../../../components/contract-type-picker.config";
import JgFileUploader, { type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgFullscreenActionPage from "../../../components/JgFullscreenActionPage.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { JgLedgerSummaryCell } from "../../../components/jg-ledger-table.config";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { formatUnknownApiError } from "../../../api/error-message";
import { scrollDeepLinkTargetIntoView } from "../../../lib/deep-link-focus";
import { useUnsavedChangesGuard } from "../../../lib/use-unsaved-changes-guard";

const props = defineProps<{
  projectId: string;
  autoOpenCreate?: boolean;
  openCreateSignal?: number;
  focusRecordId?: string;
}>();

const normalizedFocusRecordId = computed(() => props.focusRecordId?.trim() ?? "");

const emit = defineEmits<{
  changed: [];
  "create-capability": [payload: { canCreate: boolean; disabledReason: string }];
  "select-progress": [payload: {
    businessType: "affiliate_company_contract";
    businessId: string;
    title: string;
  }];
}>();

type ConfirmContext = {
  projectId: string;
  contractId: string;
  projectGeneration: number;
  confirmationActionId: string;
};

type ConfirmOperationContext = ConfirmContext & {
  operationId: number;
};

type RecordContext = {
  projectId: string;
  projectGeneration: number;
  idempotencyKey: string;
};

type RecordOperationContext = RecordContext & {
  operationId: number;
};

const EMPTY_CONFIRM_CONTEXT: ConfirmContext = {
  projectId: "",
  contractId: "",
  projectGeneration: -1,
  confirmationActionId: ""
};

const EMPTY_RECORD_CONTEXT: RecordContext = {
  projectId: "",
  projectGeneration: -1,
  idempotencyKey: ""
};

const data = ref<ProjectAffiliateCompanyContractsReadModel | null>(null);
const companies = ref<CompanyEntityModel[]>([]);
const loading = ref(false);
const loadError = ref("");
const notice = ref("");
const recordVisible = ref(false);
const recordBusy = ref(false);
const recordError = ref("");
const signedUploaderItems = ref<JgUploaderFileItem[]>([]);
const signedFiles = computed<UploadFile[]>({
  get: () =>
    signedUploaderItems.value
      .filter((item) => item.localFile instanceof File)
      .map((item) => ({ raw: item.localFile as File })),
  set: (nextFiles) => {
    signedUploaderItems.value = (nextFiles ?? [])
      .filter((entry) => entry.raw instanceof File)
      .map((entry, idx) => {
        const raw = entry.raw as File;
        return {
          id: `signed-${idx}-${raw.name}`,
          fileName: entry.name || raw.name,
          mimeType: raw.type || undefined,
          sizeBytes: raw.size,
          localFile: raw,
          uploadState: "pending" as const,
          canDownload: false,
          canRemove: true
        };
      });
  }
});
const pricingMode = ref("固定总价");
const form = ref(createForm());
const initialRecordSnapshot = JSON.stringify(createForm());
const hasUnsavedRecordChanges = computed(
  () =>
    recordVisible.value &&
    !recordBusy.value &&
    (signedFiles.value.length > 0 || JSON.stringify(form.value) !== initialRecordSnapshot)
);
const recordUnsavedGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedRecordChanges,
  message: "对上合同补录表单中有未保存的内容，关闭后将丢失，确定要离开吗？"
});
watch(() => [form.value.amountYuan, form.value.amountNature], () => {
  try { form.value.amountCents = form.value.amountNature === "fixed" ? yuanTextToCentsText(form.value.amountYuan) : undefined; }
  catch { form.value.amountCents = undefined; }
}, { flush: "sync" });
function onPricingModeChange(value: unknown) {
  const next = typeof value === "string" ? value : "固定总价";
  pricingMode.value = next;
  const nextNature = pricingModeToAmountNature(next);
  form.value.amountNature = nextNature;
  if (nextNature === "uncapped") {
    form.value.amountYuan = "";
    form.value.amountCents = undefined;
  }
}
let affiliateCompanyContractCapability: ProjectAffiliateCompanyContractsReadModel | null =
  null;
const affiliateCompanyContractRootActions = shallowRef<
  ProjectAffiliateCompanyContractsReadModel["availableActions"] | null
>(null);
const selectedAffiliateCompanyContractActions = shallowRef<
  Array<"confirm"> | null
>(null);
const recordContext = ref<RecordContext>({ ...EMPTY_RECORD_CONTEXT });
const recordArmed = ref(false);
const recordAttempted = ref(false);
const confirmTarget = ref<ProjectAffiliateCompanyContractReadModel | null>(null);
const confirmContext = ref<ConfirmContext>({ ...EMPTY_CONFIRM_CONTEXT });
const confirmArmed = ref(false);
const confirmVisible = ref(false);
const confirmBusy = ref(false);
const confirmError = ref("");
const isSelfConfirmTarget = computed(() => {
  const target = confirmTarget.value;
  if (!target) return false;
  const uid = getActiveStoreRegistry() ? useAuthStore().user?.id ?? null : null;
  return Boolean(uid && target.recordedByUserId === uid);
});
let projectGeneration = 0;
let loadRequestId = 0;
let confirmOperationSequence = 0;
let activeConfirmOperationId = 0;
let recordOperationSequence = 0;
let activeRecordOperationId = 0;
let recordAttemptState: ProjectAffiliateCompanyContractRecordAttemptState =
  createProjectAffiliateCompanyContractRecordAttemptState();
let componentAlive = true;

const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();

const DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT: PersonalTableSort = {
  key: "signedAt",
  direction: "desc"
};

function contractTypeBadges(value: string | null | undefined) {
  return resolveContractTypeDisplayBadges(value, {
    relationship: "upward"
  });
}

function onUpwardContractTypeChange(value: string) {
  if (isUpwardContractTypeKey(value)) {
    form.value.contractType = value;
  }
}

const contractColumns: readonly JgLedgerColumnDefinition<ProjectAffiliateCompanyContractReadModel>[] = [
  { key: "contractReference", label: "线下合同编号", required: true, fixed: "left", defaultWidth: 164, minWidth: 140, cellRole: "code" },
  { key: "contractType", label: "合同类型", defaultWidth: 196, minWidth: 160, cellRole: "short" },
  { key: "contractName", label: "合同名称", defaultWidth: 188, minWidth: 150, cellRole: "full-name" },
  { key: "affiliateNameSnapshot", label: "施工企业", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "companyEntityNameSnapshot", label: "我方主体", defaultWidth: 168, minWidth: 140, cellRole: "full-name" },
  { key: "amountCents", label: "对上合同额（元）", defaultWidth: 152, minWidth: 132, align: "right", cellRole: "money", className: "jg-money", sortable: true },
  { key: "signedAt", label: "签订日期", defaultWidth: 118, minWidth: 108, cellRole: "time", sortable: true },
  { key: "rightsObligationsSummary", label: "权利义务摘要", defaultVisible: false, defaultWidth: 260, minWidth: 180, cellRole: "summary" },
  { key: "status", label: "状态", defaultWidth: 96, minWidth: 84, cellRole: "short" },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 96, minWidth: 84, cellRole: "actions", resizable: false }
];

const contractTablePrefs = useTablePreferences<ProjectAffiliateCompanyContractReadModel>({
  pageId: "affiliate-company-contract-ledger",
  schemaVersion: 2,
  userId: () => auth?.user?.id,
  columns: contractColumns,
  defaultSort: DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT
});
const lastContractSort = ref(
  contractTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT }
);

watch(
  () => contractTablePrefs.storageKey.value,
  () => {
    lastContractSort.value =
      contractTablePrefs.sort.value ?? { ...DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT };
  }
);

function handleContractSortChange(nextSort: TableSort) {
  const resolved = resolveNextProjectTableSort(
    nextSort,
    lastContractSort.value,
    DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT
  );
  lastContractSort.value = resolved;
  contractTablePrefs.setSort(resolved);
}

function handleResetContractPreferences() {
  lastContractSort.value = { ...DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT };
}

const sortedContracts = computed(() => {
  const effective = contractTablePrefs.sort.value ?? DEFAULT_AFFILIATE_COMPANY_CONTRACT_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...(data.value?.contracts ?? [])].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const left = parseSortableBigInt(a.amountCents);
      const right = parseSortableBigInt(b.amountCents);
      diff = left === right ? 0 : left > right ? 1 : -1;
    } else {
      diff = parseSortableTimestamp(a.signedAt) - parseSortableTimestamp(b.signedAt);
    }
    if (diff !== 0) return diff * factor;
    return b.id.localeCompare(a.id);
  });
});

function formatContractAmount(row: ProjectAffiliateCompanyContractReadModel): string {
  if (row.amountCents != null) {
    return formatCentsDisplay(row.amountCents);
  }
  return row.amountNature === "uncapped" ? "无固定总价" : "待确认金额";
}

function mobileContractFacts(row: ProjectAffiliateCompanyContractReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "contractType", label: "合同类型", value: contractTypeBadges(row.contractType).combinedLabel },
    { key: "affiliateNameSnapshot", label: "施工企业", value: row.affiliateNameSnapshot || "—", fullWidth: true },
    { key: "companyEntityNameSnapshot", label: "我方主体", value: row.companyEntityNameSnapshot || "—", fullWidth: true },
    { key: "signedAt", label: "签订日期", value: formatBeijingDate(row.signedAt), mono: true }
  ];
  if (row.amountCents == null) {
    facts.push({ key: "amountNature", label: "对上合同额", value: formatContractAmount(row) });
  }
  if (row.rightsObligationsSummary?.trim()) {
    facts.push({
      key: "rightsObligationsSummary",
      label: "权利义务摘要",
      value: row.rightsObligationsSummary.trim(),
      fullWidth: true
    });
  }
  return facts;
}

onMounted(async () => {
  await load();
  if (props.autoOpenCreate && recordActionEnabled("record_affiliate_company_contract")) {
    openRecord();
  }
});
onBeforeUnmount(() => {
  componentAlive = false;
  projectGeneration += 1;
  loadRequestId += 1;
  activeConfirmOperationId = 0;
  activeRecordOperationId = 0;
});
watch(
  () => props.projectId,
  () => {
    projectGeneration += 1;
    loadRequestId += 1;
    activeConfirmOperationId = 0;
    activeRecordOperationId = 0;
    confirmBusy.value = false;
    recordBusy.value = false;
    loading.value = false;
    data.value = null;
    affiliateCompanyContractCapability = null;
    affiliateCompanyContractRootActions.value = null;
    selectedAffiliateCompanyContractActions.value = null;
    companies.value = [];
    notice.value = "";
    loadError.value = "";
    clearRecordSelection();
    clearConfirmSelection();
    void load();
  }
);

async function load() {
  const expectedProjectId = props.projectId;
  if (!expectedProjectId) {
    loading.value = false;
    return;
  }
  const expectedProjectGeneration = projectGeneration;
  const requestId = ++loadRequestId;
  loading.value = true;
  loadError.value = "";
  data.value = null;
  affiliateCompanyContractCapability = null;
  affiliateCompanyContractRootActions.value = null;
  selectedAffiliateCompanyContractActions.value = null;
  companies.value = [];
  clearRecordSelection();
  clearConfirmSelection();
  let contractsPublished = false;
  try {
    const contracts =
      await fetchProjectAffiliateCompanyContracts(expectedProjectId);
    if (
      !loadContextIsCurrent(
        expectedProjectId,
        expectedProjectGeneration,
        requestId
      )
    ) {
      return;
    }
    affiliateCompanyContractCapability = contracts;
    affiliateCompanyContractRootActions.value =
      contracts.availableActions;
    data.value = structuredClone(contracts);
    contractsPublished = true;
    if (
      !contracts.availableActions.includes(
        "record_affiliate_company_contract"
      )
    ) {
      return;
    }
    const nextCompanies = await fetchActiveCompanyEntities();
    if (
      !loadContextIsCurrent(
        expectedProjectId,
        expectedProjectGeneration,
        requestId
      )
    ) {
      return;
    }
    companies.value = nextCompanies;
  } catch (error) {
    if (
      loadContextIsCurrent(
        expectedProjectId,
        expectedProjectGeneration,
        requestId
      )
    ) {
      loadError.value = errorMessage(
        error,
        contractsPublished
          ? "我方签约主体读取失败，合同确认仍可继续"
          : "施工企业与我方线下合同读取失败"
      );
    }
  } finally {
    if (
      loadContextIsCurrent(
        expectedProjectId,
        expectedProjectGeneration,
        requestId
      )
    ) {
      loading.value = false;
    }
  }
}

function loadContextIsCurrent(
  expectedProjectId: string,
  expectedProjectGeneration: number,
  requestId: number
) {
  return (
    componentAlive &&
    props.projectId === expectedProjectId &&
    projectGeneration === expectedProjectGeneration &&
    loadRequestId === requestId
  );
}

function openRecord() {
  if (
    recordBusy.value ||
    !recordActionEnabled("record_affiliate_company_contract")
  ) {
    clearRecordSelection();
    return;
  }
  form.value = createForm();
  signedUploaderItems.value = [];
  recordError.value = "";
  recordContext.value = {
    projectId: props.projectId,
    projectGeneration,
    idempotencyKey: crypto.randomUUID()
  };
  recordAttemptState =
    createProjectAffiliateCompanyContractRecordAttemptState();
  pricingMode.value = "固定总价";
  recordAttempted.value = false;
  recordArmed.value = true;
  recordVisible.value = true;
}

watch(
  [loading, data],
  () => {
    if (typeof emit !== "function") return;
    if (loading.value || !data.value) {
      emit("create-capability", { canCreate: false, disabledReason: "正在读取该项目对上合同补录权限，请稍候" });
      return;
    }
    const allowed = data.value.availableActions.includes("record_affiliate_company_contract");
    emit("create-capability", {
      canCreate: allowed,
      disabledReason: allowed ? "" : "当前角色或项目状态暂不可补录对上合同"
    });
  },
  { immediate: true }
);

watch(
  () => props.openCreateSignal,
  (next, prev) => {
    if (next && next !== prev && recordActionEnabled("record_affiliate_company_contract")) {
      openRecord();
    }
  }
);

function handleSignedUploaderError(message: string) {
  recordError.value = message;
}

function submitRecord() {
  const context = captureRecordOperation();
  const request = recordProjectAffiliateCompanyContractWithUpload(
    context.projectId,
    {
      form: form.value,
      files: signedFiles.value,
      idempotencyKey: context.idempotencyKey,
      context,
      isCurrent: recordContextIsCurrent
    },
    recordAttemptState
  );
  recordOperationSequence = context.operationId;
  activeRecordOperationId = context.operationId;
  recordAttempted.value = recordAttemptState.submission !== null;
  recordBusy.value = true;
  recordError.value = "";
  return request
    .then(() => completeRecord(context))
    .catch((error) => failRecord(error, context))
    .finally(() => finishRecord(context));
}

function recordActionEnabled(
  key: "record_affiliate_company_contract"
) {
  return (
    affiliateCompanyContractRootActions.value !== null &&
    affiliateCompanyContractRootActions.value.includes(key)
  );
}

function captureRecordOperation(): RecordOperationContext {
  return {
    ...recordContext.value,
    operationId: recordOperationSequence + 1
  };
}

function recordContextIsCurrent(context: RecordContext) {
  const selected = recordContext.value;
  return Boolean(
    componentAlive &&
      recordArmed.value &&
      recordVisible.value &&
      selected.projectId === context.projectId &&
      selected.projectGeneration === context.projectGeneration &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration &&
      recordActionEnabled("record_affiliate_company_contract")
  );
}

function recordOperationIsCurrent(context: RecordOperationContext) {
  return (
    componentAlive &&
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    activeRecordOperationId === context.operationId
  );
}

function recordResultCanWrite(context: RecordOperationContext) {
  return (
    recordOperationIsCurrent(context) &&
    recordContextIsCurrent(context)
  );
}

function completeRecord(context: RecordOperationContext) {
  if (!recordResultCanWrite(context)) return;
  clearRecordSelection();
  notice.value =
    "已签线下合同已登记并冻结双方主体与文件摘要；未创建我方审批、用章或业主回款。";
  return load().finally(() => {
    if (typeof emit === "function") emit("changed");
  });
}

function failRecord(error: unknown, context: RecordOperationContext) {
  if (!recordResultCanWrite(context)) return;
  recordError.value = errorMessage(error, "线下合同登记失败");
}

function finishRecord(context: RecordOperationContext) {
  if (activeRecordOperationId !== context.operationId) return;
  recordBusy.value = false;
}

async function cancelRecord() {
  if (recordBusy.value) return;
  const allow = await recordUnsavedGuard.requestClose();
  if (!allow) return;
  activeRecordOperationId = 0;
  clearRecordSelection();
}

function handleRecordVisibleChange(visible: boolean) {
  if (visible || recordBusy.value) return;
  void cancelRecord();
}

function clearRecordSelection() {
  recordVisible.value = false;
  recordContext.value = { ...EMPTY_RECORD_CONTEXT };
  recordArmed.value = false;
  recordAttemptState =
    createProjectAffiliateCompanyContractRecordAttemptState();
  pricingMode.value = "固定总价";
  recordAttempted.value = false;
  signedUploaderItems.value = [];
  form.value = createForm();
  recordError.value = "";
}

function confirmActionEnabled(
  contractId: string,
  key: "confirm"
) {
  return (
    affiliateCompanyContractCapability !== null &&
    affiliateCompanyContractCapability.contracts.some(
      (contract) =>
        contract.id === contractId &&
        contract.projectId === props.projectId &&
        contract.status === "pending_confirm" &&
        contract.availableActions.includes(key)
    )
  );
}

function findConfirmCapabilityIndex(contractId: string) {
  return (
    affiliateCompanyContractCapability?.contracts.findIndex(
      (contract) =>
        contract.id === contractId &&
        contract.projectId === props.projectId &&
        contract.status === "pending_confirm" &&
        contract.availableActions.includes("confirm")
    ) ?? -1
  );
}

function openConfirm(contract: ProjectAffiliateCompanyContractReadModel) {
  if (confirmBusy.value) return;
  const capabilityIndex = findConfirmCapabilityIndex(contract.id);
  if (
    capabilityIndex < 0 ||
    affiliateCompanyContractCapability === null
  ) {
    clearConfirmSelection();
    return;
  }
  const capability =
    affiliateCompanyContractCapability.contracts[capabilityIndex]!;
  selectedAffiliateCompanyContractActions.value =
    affiliateCompanyContractCapability.contracts[
      capabilityIndex
    ]!.availableActions;
  activeConfirmOperationId = 0;
  confirmContext.value = {
    projectId: props.projectId,
    contractId: capability.id,
    projectGeneration,
    confirmationActionId: crypto.randomUUID()
  };
  confirmArmed.value = true;
  confirmTarget.value = structuredClone(capability);
  confirmError.value = "";
  confirmVisible.value = true;
}

function confirmContextIsCurrent(context: ConfirmContext) {
  const selected = confirmContext.value;
  return Boolean(
    confirmArmed.value &&
      selected.projectId === context.projectId &&
      selected.contractId === context.contractId &&
      selected.projectGeneration === context.projectGeneration &&
      selected.confirmationActionId === context.confirmationActionId &&
      props.projectId === context.projectId &&
      projectGeneration === context.projectGeneration &&
      confirmVisible.value &&
      confirmActionEnabled(context.contractId, "confirm") &&
      selectedAffiliateCompanyContractActions.value !== null &&
      selectedAffiliateCompanyContractActions.value.includes("confirm")
  );
}

function requireCurrentConfirmContractId(context: ConfirmContext) {
  const selected = confirmContext.value;
  if (
    confirmBusy.value ||
    !confirmArmed.value ||
    selected.projectId !== context.projectId ||
    selected.contractId !== context.contractId ||
    selected.projectGeneration !== context.projectGeneration ||
    selected.confirmationActionId !== context.confirmationActionId ||
    props.projectId !== context.projectId ||
    projectGeneration !== context.projectGeneration ||
    !confirmVisible.value ||
    !confirmActionEnabled(context.contractId, "confirm") ||
    selectedAffiliateCompanyContractActions.value === null ||
    !selectedAffiliateCompanyContractActions.value.includes("confirm")
  ) {
    throw new Error("线下合同确认上下文已失效，请重新读取当前合同");
  }
  return context.contractId;
}

function captureConfirmOperation(): ConfirmOperationContext {
  const selected = confirmContext.value;
  return {
    ...selected,
    operationId: confirmOperationSequence + 1
  };
}

function confirmOperationIsCurrent(context: ConfirmOperationContext) {
  return (
    props.projectId === context.projectId &&
    projectGeneration === context.projectGeneration &&
    activeConfirmOperationId === context.operationId
  );
}

function confirmResultCanWrite(context: ConfirmOperationContext) {
  return (
    confirmOperationIsCurrent(context) &&
    confirmContextIsCurrent(context)
  );
}

function completeConfirm(context: ConfirmOperationContext) {
  if (!confirmResultCanWrite(context)) return;
  clearConfirmSelection();
  notice.value =
    "合同主管已确认并冻结当前手写签名版本；该确认不是我方合同审批。";
  return load().finally(() => {
    if (typeof emit === "function") emit("changed");
  });
}

function failConfirm(error: unknown, context: ConfirmOperationContext) {
  if (!confirmResultCanWrite(context)) return;
  confirmError.value = errorMessage(error, "线下合同确认失败");
}

function finishConfirm(context: ConfirmOperationContext) {
  if (!confirmOperationIsCurrent(context)) return;
  confirmBusy.value = false;
}

function submitConfirm(values: { password: string; reason?: string }) {
  const context = captureConfirmOperation();
  const request = confirmProjectAffiliateCompanyContract(
    context.projectId,
    requireCurrentConfirmContractId(context),
    {
      confirmationPassword: requireConfirmationPassword(values.password),
      confirmationActionId: context.confirmationActionId,
      selfConfirmReason: values.reason
    }
  );
  confirmOperationSequence = context.operationId;
  activeConfirmOperationId = context.operationId;
  confirmBusy.value = true;
  confirmError.value = "";
  return request
    .then(() => completeConfirm(context))
    .catch((error) => failConfirm(error, context))
    .finally(() => finishConfirm(context));
}

function cancelConfirm() {
  if (confirmBusy.value) return;
  activeConfirmOperationId = 0;
  clearConfirmSelection();
}

function clearConfirmSelection() {
  confirmVisible.value = false;
  confirmTarget.value = null;
  selectedAffiliateCompanyContractActions.value = null;
  confirmContext.value = { ...EMPTY_CONFIRM_CONTEXT };
  confirmArmed.value = false;
  confirmError.value = "";
}

function requireConfirmationPassword(value: string) {
  if (!value) {
    throw new Error("请填写当前登录密码");
  }
  return value;
}

function selectedConfirmActionEnabled(key: "confirm") {
  return (
    selectedAffiliateCompanyContractActions.value !== null &&
    selectedAffiliateCompanyContractActions.value.includes(key)
  );
}

watch(
  [normalizedFocusRecordId, sortedContracts],
  ([targetId, contracts]) => {
    if (!targetId || !contracts.some((row) => row.id === targetId)) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId);
    });
  },
  { immediate: true }
);

function createForm() {
  return {
    contractType: "other" as UpwardContractTypeKey,
    contractReference: "",
    contractName: "",
    signedAt: todayText(),
    amountNature: "fixed" as "fixed" | "uncapped",
    amountYuan: "",
    amountCents: undefined as string | undefined,
    rightsObligationsSummary: "",
    companyEntityId: ""
  };
}

function todayText() {
  return todayBeijingDate();
}

function statusLabel(value: string) {
  return value === "confirmed" ? "已确认" : "待确认";
}

function errorMessage(error: unknown, fallback: string) {
  return formatUnknownApiError(error, fallback);
}
</script>

<template>
  <t-card
    class="affiliate-company-contract"
    :bordered="true"
  >
    <header class="affiliate-company-contract__header">
      <div>
        <h2>施工企业与我方线下合同</h2>
        <p>
          只登记双方已经线下签署的权利义务文件；它不替代业主主合同，也不会生成业主回款或我方对下付款链。
        </p>
      </div>
      <t-button
        v-if="recordActionEnabled('record_affiliate_company_contract')"
        theme="primary"
        @click="openRecord"
      >
        登记已签线下合同
      </t-button>
    </header>

    <t-alert
      theme="warning"
      title="资金与核对边界"
      message="施工企业向我方拨款可以先到账、后核对，不以该合同结算完成为前提；后续关联不得覆盖银行到账事实。"
    />
    <t-alert
      v-if="notice"
      theme="success"
      :message="notice"
    />
    <t-alert
      v-if="loadError"
      theme="error"
      title="线下合同读取失败"
      :message="loadError"
    />

    <t-loading
      :loading="loading"
      :delay="200"
      show-overlay
    >
      <div
        v-if="isCompact"
        class="affiliate-company-contract__mobile-cards"
        aria-label="施工企业与我方线下合同列表"
      >
        <t-empty
          v-if="!sortedContracts.length"
          title="暂无线下合同记录"
        />
        <JgMobileRecordCard
          v-for="row in sortedContracts"
          :key="row.id"
          :data-deep-link-id="row.id"
          :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
          :title="row.contractName || row.contractReference"
          :code="row.contractReference"
          :status-label="statusLabel(row.status)"
          :status-tone="row.status === 'confirmed' ? 'success' : 'warning'"
          :amount-label="row.amountCents != null ? '对上合同额' : undefined"
          :amount="row.amountCents != null ? formatContractAmount(row) : undefined"
          :facts="mobileContractFacts(row)"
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
              v-if="confirmActionEnabled(row.id, 'confirm')"
              theme="primary"
              size="small"
              @click="openConfirm(row)"
            >
              确认归档
            </t-button>
            <t-button
              size="small"
              variant="text"
              @click="emit('select-progress', { businessType: 'affiliate_company_contract', businessId: row.id, title: row.contractName || row.contractReference })"
            >
              查看进度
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
        empty="暂无线下合同记录"
        @sort-change="handleContractSortChange"
        @reset-preferences="handleResetContractPreferences"
      >
        <template #contractType="{ row }">
          <div class="affiliate-company-contract__type-badges">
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
          <span class="jg-money">{{ formatContractAmount(row) }}</span>
        </template>
        <template #signedAt="{ row }">
          {{ formatBeijingDate(row.signedAt) }}
        </template>
        <template #rightsObligationsSummary="{ row }">
          <JgLedgerSummaryCell :text="row.rightsObligationsSummary" />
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
            <t-button
              v-if="confirmActionEnabled(row.id, 'confirm')"
              size="small"
              theme="primary"
              @click="openConfirm(row)"
            >
              确认归档
            </t-button>
            <t-link
              theme="default"
              @click="emit('select-progress', { businessType: 'affiliate_company_contract', businessId: row.id, title: row.contractName || row.contractReference })"
            >
              查看进度
            </t-link>
          </t-space>
        </template>
      </JgLedgerTable>
    </t-loading>

    <JgFullscreenActionPage
      :visible="recordVisible"
      title="登记施工企业与我方已签线下合同"
      subtitle="这里只登记双方已经线下签完的正式文件，不发起我方审批、用章、结算或付款。"
      back-label="返回线下合同"
      :busy="recordBusy"
      @update:visible="handleRecordVisibleChange"
    >
      <div class="affiliate-company-contract__form jg-surface-panel">
        <t-alert
          theme="warning"
          message="这里只登记双方已经线下签完的正式文件，不发起我方审批、用章、结算或付款。"
        />
        <div class="affiliate-company-contract__field">
          <span class="jg-field-label">合同类型</span>
          <JgContractTypeSettlementPicker
            :model-value="form.contractType"
            relationship="upward"
            :disabled="recordAttempted"
            test-id-prefix="affiliate-company-contract-type-picker"
            @update:model-value="onUpwardContractTypeChange"
          />
        </div>
        <t-input
          v-model="form.contractReference"
          label="线下合同编号"
          :disabled="recordAttempted"
        />
        <t-input
          v-model="form.contractName"
          label="线下合同名称"
          :disabled="recordAttempted"
        />
        <t-date-picker
          v-model="form.signedAt"
          label="签订日期"
          value-type="YYYY-MM-DD"
          :disabled="recordAttempted"
        />
        <t-select
          v-model="form.companyEntityId"
          label="我方签约主体"
          :disabled="recordAttempted"
          :options="companies.map((company) => ({
            label: `${company.name} · ${company.unifiedSocialCreditCode ?? '信用代码待治理'}`,
            value: company.id
          }))"
        />
        <t-select
          :model-value="pricingMode"
          label="计价方式"
          :options="CONTRACT_PRICING_MODE_OPTIONS"
          @change="onPricingModeChange"
        />
        <label
          v-if="form.amountNature === 'fixed'"
          class="affiliate-company-contract__field"
        >
          <span class="jg-field-label">对上合同额（元）</span>
          <JgMoneyInput
            v-model="form.amountYuan"
            unit="yuan"
            required
            placeholder="填写对上合同额（元）"
          />
        </label>
        <label class="affiliate-company-contract__field">
          <span class="jg-field-label">双方权利义务摘要</span>
          <t-textarea
            v-model="form.rightsObligationsSummary"
            :autosize="{ minRows: 4, maxRows: 8 }"
            maxlength="2000"
            :disabled="recordAttempted"
          />
        </label>
        <JgFileUploader
          v-model="signedUploaderItems"
          variant="dropzone"
          :max="1"
          :defer-upload="true"
          :disabled="recordAttempted"
          :accept="CONTRACT_DOCUMENT_WITH_OFFICE_ACCEPT"
          :validate-file="validateContractDocumentFile"
          label="上传已签对上合同文件"
          select-button-text="选择对上合同文件"
          hint="支持 PDF、Word、Excel 与常见图片，支持拖拽、粘贴或移动端拍照，选完即支持在线预览"
          preview-reason="对上合同文件在线预览"
          pdf-preview-mode="dialog"
          @error="handleSignedUploaderError"
        />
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
          @click="cancelRecord"
        >
          取消
        </t-button>
        <t-button
          v-if="recordArmed && recordActionEnabled('record_affiliate_company_contract')"
          theme="primary"
          :loading="recordBusy"
          @click="submitRecord"
        >
          登记并冻结文件
        </t-button>
      </template>
    </JgFullscreenActionPage>

    <SensitiveActionDialog
      v-if="confirmArmed && selectedConfirmActionEnabled('confirm')"
      v-model="confirmVisible"
      title="确认施工企业与我方线下合同"
      :description="isSelfConfirmTarget
        ? '您正在对本人登记的对上合同进行「主管自录自认」，须输入登录密码并填写自确认说明，系统将记入审计日志。'
        : '确认后合同正文、双方主体快照和文件摘要均不可覆盖或删除；此动作不是我方合同审批。'"
      confirm-text="确认并冻结签名"
      confirm-theme="primary"
      :require-password="true"
      :require-reason="isSelfConfirmTarget"
      reason-label="主管自确认说明"
      :loading="confirmBusy"
      :error="confirmError"
      @confirm="submitConfirm"
      @cancel="cancelConfirm"
    />
  </t-card>
</template>

<style scoped>
.affiliate-company-contract {
  margin-block-end: var(--jg-space-lg);
}

.affiliate-company-contract__header {
  display: flex;
  gap: var(--jg-space-lg);
  align-items: flex-start;
  justify-content: space-between;
  margin-block-end: var(--jg-space-lg);
}

.affiliate-company-contract__header h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
}

.affiliate-company-contract__header p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
}

.affiliate-company-contract__form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-lg);
  padding: var(--jg-space-lg);
}

.affiliate-company-contract__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.affiliate-company-contract__type-badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.affiliate-company-contract__mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

@media (max-width: 767px) {
  .affiliate-company-contract__header {
    flex-direction: column;
  }

  .affiliate-company-contract__form {
    padding: var(--jg-space-md);
  }

  .affiliate-company-contract__form :deep(.t-input.t-input--prefix) {
    flex-wrap: wrap;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    align-items: center;
  }

  .affiliate-company-contract__form :deep(.t-input.t-input--prefix > .t-input__prefix:not(.t-input__prefix-icon)) {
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

  .affiliate-company-contract__form :deep(.t-input.t-input--prefix > .t-input__inner) {
    flex: 1 1 0%;
    min-width: 0;
  }
}
</style>
