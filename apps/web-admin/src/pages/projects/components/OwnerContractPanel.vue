<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { getActiveStoreRegistry } from "../../../stores/reactive-store";
import type { PrimaryTableCol } from "tdesign-vue-next";
import { useAuthStore } from "../../../auth/auth.store";
import {
  abandonProjectOwnerContract,
  abandonProjectOwnerContractSupplement,
  confirmProjectOwnerContract,
  confirmProjectOwnerContractSupplement,
  fetchProjectOwnerContractDetail,
  fetchProjectOwnerContracts,
  recordProjectOwnerContract,
  recordProjectOwnerContractSupplement,
  resubmitProjectOwnerContract,
  resubmitProjectOwnerContractSupplement,
  returnProjectOwnerContract,
  returnProjectOwnerContractSupplement,
  updateProjectOwnerContractDraft,
  updateProjectOwnerContractSupplementDraft,
  uploadProjectOwnerContractFile,
  voidProjectOwnerContract,
  voidProjectOwnerContractSupplement,
  withdrawProjectOwnerContract,
  withdrawProjectOwnerContractSupplement,
  type ProjectOwnerContractItemReadModel,
  type ProjectOwnerContractsListResponse,
  type ProjectOwnerContractSupplementReadModel,
  type UpdateProjectOwnerContractDraftPayload,
  type UpdateProjectOwnerContractSupplementDraftPayload
} from "../../../api/project-owner-contract.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../../api/private-file.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { centsTextToYuanText, yuanTextToCentsText } from "../../../lib/money";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import { formatBeijingDate, todayBeijingDate } from "../../../lib/date-display";
import {
  CONTRACT_PRICING_MODE_OPTIONS,
  pricingModeToAmountNature
} from "../../../lib/contract-pricing-mode";
import ApprovalWithdrawDialog, {
  type ApprovalWithdrawFact
} from "../../../components/ApprovalWithdrawDialog.vue";
import JgFileUploader, {
  type JgFileUploadResult,
  type JgUploaderFileItem
} from "../../../components/JgFileUploader.vue";
import JgFullscreenActionPage from "../../../components/JgFullscreenActionPage.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../../components/JgMobileRecordCard.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import {
  CONTRACT_SIGNED_SCAN_ACCEPT,
  inferContractFileMimeType,
  validateContractSignedScanFile
} from "../../../components/file-upload-policy.config";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { scrollDeepLinkTargetIntoView } from "../../../lib/deep-link-focus";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";
import { discardUnlinkedPrivateFileWithCapability } from "../../../lib/unlinked-file-cleanup";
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
    businessType: "owner_contract" | "owner_contract_supplement";
    businessId: string;
    title: string;
  }];
}>();

const isCompact = useCompactViewport();
const OWNER_CONTRACT_FILE_READ_ROLES = new Set([
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "project_manager",
  "budget_director",
  "budget_staff",
  "material_director",
  "material_staff",
  "comprehensive_director",
  "comprehensive_staff"
]);
const canReadOwnerContractFiles = computed(() => {
  const activeUser = getActiveStoreRegistry() ? useAuthStore().user : null;
  if (!activeUser) return true;
  const roles = [...(activeUser.roleKeys ?? []), ...(activeUser.globalRoleKeys ?? [])];
  return roles.some((role) => OWNER_CONTRACT_FILE_READ_ROLES.has(role));
});

const data = ref<ProjectOwnerContractsListResponse | null>(null);
const loading = ref(false);
const loadError = ref("");
const notice = ref("");

const recordVisible = ref(false);
const recordBusy = ref(false);
const recordError = ref("");
const uploadedFiles = ref<JgUploaderFileItem[]>([]);
const contractForm = ref(createContractForm());
const editingContract = ref<ProjectOwnerContractItemReadModel | null>(null);
const contractFormInitialSnapshot = ref(JSON.stringify(createContractForm()));

const supplementVisible = ref(false);
const supplementBusy = ref(false);
const supplementError = ref("");
const supplementTarget = ref<ProjectOwnerContractItemReadModel | null>(null);
const editingSupplement = ref<ProjectOwnerContractSupplementReadModel | null>(null);
const supplementFiles = ref<JgUploaderFileItem[]>([]);
const supplementForm = ref(createSupplementForm());
const supplementFormInitialSnapshot = ref(JSON.stringify(createSupplementForm()));

function discardUnsubmittedOwnerUploadItems(items: readonly JgUploaderFileItem[]) {
  for (const item of items) {
    if (item.fileId && item.uploadedInSession) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

async function uploadOwnerContractScanFileWithCapability(
  file: File
): Promise<JgFileUploadResult> {
  const allowed = Boolean(
    data.value?.availableActions.includes("record_owner_contract")
  );
  if (!allowed) {
    throw new Error("当前账号暂无权上传业主主合同或补充协议扫描件");
  }
  const formatError = validateContractSignedScanFile(file);
  if (formatError) {
    throw new Error(formatError);
  }
  const uploaded = await uploadProjectOwnerContractFile(props.projectId, file);
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: inferContractFileMimeType(file.name, file.type) || file.type || undefined,
    sizeBytes: file.size
  };
}

const hasUnsavedRecordChanges = computed(
  () =>
    recordVisible.value &&
    !recordBusy.value &&
    (uploadedFiles.value.length > 0 ||
      JSON.stringify(contractForm.value) !== contractFormInitialSnapshot.value)
);
const hasUnsavedSupplementChanges = computed(
  () =>
    supplementVisible.value &&
    !supplementBusy.value &&
    (supplementFiles.value.length > 0 ||
      JSON.stringify(supplementForm.value) !== supplementFormInitialSnapshot.value)
);
const recordUnsavedGuard = useUnsavedChangesGuard({
  isDirty: () => hasUnsavedRecordChanges.value || hasUnsavedSupplementChanges.value,
  message: "业主主合同/补充协议登记表单中有未保存的内容，关闭后将丢失，确定要离开吗？"
});
async function closeRecordModal() {
  if (recordBusy.value) return;
  const allow = await recordUnsavedGuard.requestClose();
  if (!allow) return;
  discardUnsubmittedOwnerUploadItems(uploadedFiles.value);
  uploadedFiles.value = [];
  recordVisible.value = false;
  editingContract.value = null;
}
function handleRecordVisibleChange(nextVisible: boolean) {
  if (!nextVisible) {
    void closeRecordModal();
    return;
  }
  recordVisible.value = true;
}
async function closeSupplementModal() {
  if (supplementBusy.value) return;
  const allow = await recordUnsavedGuard.requestClose();
  if (!allow) return;
  discardUnsubmittedOwnerUploadItems(supplementFiles.value);
  supplementFiles.value = [];
  supplementVisible.value = false;
  editingSupplement.value = null;
}
function handleSupplementVisibleChange(nextVisible: boolean) {
  if (!nextVisible) {
    void closeSupplementModal();
    return;
  }
  supplementVisible.value = true;
}

type ActionModalState =
  | { kind: "confirm_contract"; contract: ProjectOwnerContractItemReadModel }
  | { kind: "return_contract"; contract: ProjectOwnerContractItemReadModel }
  | { kind: "abandon_contract"; contract: ProjectOwnerContractItemReadModel }
  | { kind: "void_contract"; contract: ProjectOwnerContractItemReadModel }
  | { kind: "confirm_supplement"; contract: ProjectOwnerContractItemReadModel; supplement: ProjectOwnerContractSupplementReadModel }
  | { kind: "return_supplement"; contract: ProjectOwnerContractItemReadModel; supplement: ProjectOwnerContractSupplementReadModel }
  | { kind: "abandon_supplement"; contract: ProjectOwnerContractItemReadModel; supplement: ProjectOwnerContractSupplementReadModel }
  | { kind: "void_supplement"; contract: ProjectOwnerContractItemReadModel; supplement: ProjectOwnerContractSupplementReadModel };

type WithdrawModalState =
  | { kind: "withdraw_contract"; contract: ProjectOwnerContractItemReadModel }
  | { kind: "withdraw_supplement"; contract: ProjectOwnerContractItemReadModel; supplement: ProjectOwnerContractSupplementReadModel };

const actionModal = ref<ActionModalState | null>(null);
const actionVisible = ref(false);
const actionBusy = ref(false);
const actionError = ref("");

const withdrawModal = ref<WithdrawModalState | null>(null);
const withdrawVisible = ref(false);
const withdrawBusy = ref(false);
const withdrawError = ref("");

const resolvedFileMeta = ref<Record<string, { fileName?: string; mimeType?: string }>>({});
const previewCache = new Map<string, { blob: Blob; fileName: string; mimeType?: string }>();
const previewDialogTarget = ref<{
  title: string;
  fileId: string;
  label: string;
  fallbackFileName: string;
  fileName?: string | null;
  fileMimeType?: string | null;
  metaItems: string[];
} | null>(null);

const canRecord = computed(() =>
  Boolean(data.value?.availableActions.includes("record_owner_contract"))
);
const canSelfConfirm = computed(() => Boolean(data.value?.canSelfConfirm));
const isSelfOperated = computed(
  () =>
    data.value?.contractingMode === "self_operated" ||
    data.value?.project?.contractingMode === "self_operated" ||
    Boolean(!data.value?.constructionEnterprise && data.value?.generalContractorCompany)
);
const hasContractor = computed(() =>
  Boolean(data.value?.constructionEnterprise || data.value?.generalContractorCompany)
);
const contractorPartyDisplayName = computed(
  () =>
    (isSelfOperated.value
      ? data.value?.generalContractorCompany?.name
      : data.value?.constructionEnterprise?.name) || ""
);

function resolveContractContractorName(row: ProjectOwnerContractItemReadModel): string {
  return (
    row.contractorPartyName ||
    row.generalContractorNameSnapshot ||
    row.affiliateNameSnapshot ||
    contractorPartyDisplayName.value ||
    "—"
  );
}

const pricingMethodOptions = CONTRACT_PRICING_MODE_OPTIONS;

const columns = computed<PrimaryTableCol[]>(() => [
  { colKey: "contractCode", title: "业主主合同编号", width: 148 },
  { colKey: "contractName", title: "合同名称", minWidth: 168 },
  { colKey: "ownerName", title: "业主单位（甲方）", minWidth: 144 },
  {
    colKey: "contractorParty",
    title: isSelfOperated.value ? "我方总包公司（乙方）" : "施工企业（乙方）",
    minWidth: 144
  },
  { colKey: "effectiveAmount", title: "当前有效总额（元）", width: 170, align: "right", className: "jg-money" },
  { colKey: "signedAt", title: "签订日期", width: 112 },
  { colKey: "status", title: "状态", width: 112 },
  { colKey: "operation", title: "操作", width: 196 }
]);

function mobileContractFacts(row: ProjectOwnerContractItemReadModel): JgMobileRecordFact[] {
  const facts: JgMobileRecordFact[] = [
    { key: "ownerName", label: "业主单位（甲方）", value: row.ownerName || "—", fullWidth: true },
    {
      key: "contractorParty",
      label: isSelfOperated.value ? "我方总包公司" : "施工企业",
      value: resolveContractContractorName(row),
      fullWidth: true
    },
    { key: "signedAt", label: "签订日期", value: formatBeijingDate(row.signedAt), mono: true }
  ];
  if (row.amountNature === "uncapped" && row.estimatedAmountCents) {
    facts.push({
      key: "estimated",
      label: "预估参考",
      value: `${centsTextToYuanText(row.estimatedAmountCents)} 元`,
      mono: true
    });
  }
  if (row.supplementDeltaCents && row.supplementDeltaCents !== "0") {
    facts.push({
      key: "supplementDelta",
      label: "补充协议调整",
      value: `${centsTextToYuanText(row.supplementDeltaCents)} 元`,
      mono: true
    });
  }
  return facts;
}

const actionDialogMeta = computed(() => {
  const modal = actionModal.value;
  if (!modal) {
    return {
      title: "",
      description: "",
      confirmText: "确认",
      confirmTheme: "primary" as const,
      requirePassword: false,
      requireReason: false,
      reasonLabel: "原因说明"
    };
  }
  switch (modal.kind) {
    case "confirm_contract":
      return {
        title: "确认业主主合同生效",
        description: modal.contract.requiresSelfConfirmReason
          ? "您正在对本人登记的业主主合同进行「主管自录自认」，须输入登录密码并填写自确认说明，系统将记入审计日志。"
          : "确认后业主主合同将正式生效，并作为项目下游合同总额超额风险校核依据。",
        confirmText: "确认生效",
        confirmTheme: "primary" as const,
        requirePassword: true,
        requireReason: modal.contract.requiresSelfConfirmReason,
        reasonLabel: "主管自确认说明"
      };
    case "return_contract":
      return {
        title: "退回业主主合同",
        description: "退回后将释放当前编号和文件占用，合同专员可修正后重新登记。",
        confirmText: "确认退回",
        confirmTheme: "danger" as const,
        requirePassword: false,
        requireReason: true,
        reasonLabel: "退回原因"
      };
    case "abandon_contract":
      return {
        title: "放弃业主主合同草稿",
        description: "确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。",
        confirmText: "确认放弃",
        confirmTheme: "danger" as const,
        requirePassword: false,
        requireReason: false,
        reasonLabel: "放弃原因（选填）"
      };
    case "void_contract":
      return {
        title: "受控作废业主主合同",
        description: "作废后该业主主合同不再计入项目有效业主合同总额，操作不可恢复且完整留痕。",
        confirmText: "确认作废",
        confirmTheme: "danger" as const,
        requirePassword: true,
        requireReason: true,
        reasonLabel: "作废原因"
      };
    case "confirm_supplement":
      return {
        title: "确认业主主合同补充协议生效",
        description: modal.supplement.requiresSelfConfirmReason
          ? "您正在对本人登记的补充协议进行「主管自录自认」，须输入登录密码并填写自确认说明。"
          : "确认后将按增项/减项调整主合同有效总额，并同步用于下游合同超额风险校核。",
        confirmText: "确认生效",
        confirmTheme: "primary" as const,
        requirePassword: true,
        requireReason: Boolean(modal.supplement.requiresSelfConfirmReason),
        reasonLabel: "主管自确认说明"
      };
    case "return_supplement":
      return {
        title: "退回业主主合同补充协议",
        description: "退回后不计入主合同有效总额，可核对后重新登记。",
        confirmText: "确认退回",
        confirmTheme: "danger" as const,
        requirePassword: false,
        requireReason: true,
        reasonLabel: "退回原因"
      };
    case "abandon_supplement":
      return {
        title: "放弃补充协议草稿",
        description: "确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。",
        confirmText: "确认放弃",
        confirmTheme: "danger" as const,
        requirePassword: false,
        requireReason: false,
        reasonLabel: "放弃原因（选填）"
      };
    case "void_supplement":
      return {
        title: "受控作废业主主合同补充协议",
        description: "作废后该补充协议金额变动将从主合同有效总额中扣除，操作完整留痕。",
        confirmText: "确认作废",
        confirmTheme: "danger" as const,
        requirePassword: true,
        requireReason: true,
        reasonLabel: "作废原因"
      };
    default:
      return {
        title: "",
        description: "",
        confirmText: "确认",
        confirmTheme: "primary" as const,
        requirePassword: false,
        requireReason: false,
        reasonLabel: "原因说明"
      };
  }
});

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  discardUnsubmittedOwnerUploadItems(uploadedFiles.value);
  discardUnsubmittedOwnerUploadItems(supplementFiles.value);
  previewCache.clear();
});

watch(
  () => props.projectId,
  () => {
    discardUnsubmittedOwnerUploadItems(uploadedFiles.value);
    discardUnsubmittedOwnerUploadItems(supplementFiles.value);
    uploadedFiles.value = [];
    supplementFiles.value = [];
    data.value = null;
    notice.value = "";
    loadError.value = "";
    previewDialogTarget.value = null;
    resolvedFileMeta.value = {};
    previewCache.clear();
    void load();
  }
);

async function load() {
  if (!props.projectId) return;
  loading.value = true;
  loadError.value = "";
  try {
    data.value = await fetchProjectOwnerContracts(props.projectId);
    if (props.autoOpenCreate && canRecord.value && hasContractor.value) {
      openRecord();
    }
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "读取项目业主主合同失败");
  } finally {
    loading.value = false;
  }
}

const withdrawDialogMeta = computed<{
  title: string;
  facts: ApprovalWithdrawFact[];
  extraHint: string;
  confirmText: string;
  cancelText: string;
}>(() => {
  const modal = withdrawModal.value;
  if (!modal) {
    return {
      title: "确认撤回",
      facts: [],
      extraHint: "",
      confirmText: "确认撤回至草稿",
      cancelText: "暂不撤回"
    };
  }
  if (modal.kind === "withdraw_contract") {
    return {
      title: "撤回待确认业主主合同",
      facts: [
        { label: "业主主合同编号", value: modal.contract.contractCode, emphasis: true },
        { label: "合同名称", value: modal.contract.contractName },
        { label: "业主单位（甲方）", value: modal.contract.ownerName },
        { label: "合同金额", value: formatMoney(modal.contract.effectiveAmountCents ?? modal.contract.amountCents) }
      ],
      extraHint: "撤回后将释放编号与原件占用，单据回到草稿态，可编辑后重新提交或放弃。",
      confirmText: "确认撤回至草稿",
      cancelText: "暂不撤回"
    };
  }
  return {
    title: "撤回待确认补充协议",
    facts: [
      { label: "所属主合同", value: `${modal.contract.contractName}（${modal.contract.contractCode}）` },
      { label: "补充协议编号", value: modal.supplement.supplementCode, emphasis: true },
      { label: "补充协议名称", value: modal.supplement.supplementName },
      {
        label: "调整金额",
        value:
          modal.supplement.changeDirection === "unchanged"
            ? "金额不变"
            : `${directionLabel(modal.supplement.changeDirection)} ${centsTextToYuanText(modal.supplement.amountDeltaCents)} 元`
      }
    ],
    extraHint: "撤回后将释放补充协议编号与原件占用，单据回到草稿态，可编辑后重新提交或放弃。",
    confirmText: "确认撤回至草稿",
    cancelText: "暂不撤回"
  };
});

function openRecord() {
  discardUnsubmittedOwnerUploadItems(uploadedFiles.value);
  editingContract.value = null;
  const fresh = createContractForm();
  contractForm.value = fresh;
  contractFormInitialSnapshot.value = JSON.stringify(fresh);
  uploadedFiles.value = [];
  recordError.value = "";
  recordVisible.value = true;
}

function openEditContractDraft(contract: ProjectOwnerContractItemReadModel) {
  discardUnsubmittedOwnerUploadItems(uploadedFiles.value);
  editingContract.value = contract;
  const nextForm = {
    ownerName: contract.ownerName,
    contractName: contract.contractName,
    contractCode: contract.contractCode,
    signedAt: formatBeijingDate(contract.signedAt),
    amountNature: contract.amountNature,
    amountYuan: contract.amountCents ? centsToPlainYuan(contract.amountCents) : "",
    estimatedAmountYuan: contract.estimatedAmountCents ? centsToPlainYuan(contract.estimatedAmountCents) : "",
    taxRatePercent: String((contract.taxRateBps ?? 0) / 100),
    pricingMethod: contract.pricingMethod || "固定总价",
    paymentTermsSummary: contract.paymentTermsSummary || "",
    retentionSummary: contract.retentionSummary || "",
    confirmImmediately: false,
    confirmationPassword: "",
    selfConfirmReason: ""
  };
  contractForm.value = nextForm;
  contractFormInitialSnapshot.value = JSON.stringify(nextForm);
  uploadedFiles.value = [];
  recordError.value = "";
  recordVisible.value = true;
}

async function openSupplement(contract: ProjectOwnerContractItemReadModel) {
  discardUnsubmittedOwnerUploadItems(supplementFiles.value);
  editingSupplement.value = null;
  supplementTarget.value = contract;
  const fresh = createSupplementForm();
  supplementForm.value = fresh;
  supplementFormInitialSnapshot.value = JSON.stringify(fresh);
  supplementFiles.value = [];
  supplementError.value = "";
  supplementVisible.value = true;
  try {
    supplementTarget.value = await fetchProjectOwnerContractDetail(props.projectId, contract.id);
  } catch {
    // 保留列表项快照，不阻断补充协议录入窗口
  }
}

function openEditSupplementDraft(
  contract: ProjectOwnerContractItemReadModel,
  supplement: ProjectOwnerContractSupplementReadModel
) {
  discardUnsubmittedOwnerUploadItems(supplementFiles.value);
  supplementTarget.value = contract;
  editingSupplement.value = supplement;
  const nextForm = {
    supplementCode: supplement.supplementCode,
    supplementName: supplement.supplementName,
    signedAt: formatBeijingDate(supplement.signedAt),
    changeDirection: supplement.changeDirection,
    amountDeltaYuan:
      supplement.changeDirection === "unchanged" || !supplement.amountDeltaCents
        ? ""
        : centsToPlainYuan(supplement.amountDeltaCents),
    summary: supplement.summary,
    confirmImmediately: false,
    confirmationPassword: "",
    selfConfirmReason: ""
  };
  supplementForm.value = nextForm;
  supplementFormInitialSnapshot.value = JSON.stringify(nextForm);
  supplementFiles.value = [];
  supplementError.value = "";
  supplementVisible.value = true;
}

function openAction(modal: ActionModalState) {
  actionModal.value = modal;
  actionError.value = "";
  actionVisible.value = true;
}

function openWithdraw(modal: WithdrawModalState) {
  withdrawModal.value = modal;
  withdrawError.value = "";
  withdrawVisible.value = true;
}

async function buildContractMutationPayload(requireFile: boolean): Promise<{
  ownerName: string;
  contractName: string;
  contractCode: string;
  signedAt: string;
  amountNature: "fixed" | "uncapped";
  amountCents?: string;
  estimatedAmountCents?: string | null;
  taxRateBps: number;
  pricingMethod: string;
  paymentTermsSummary: string;
  retentionSummary: string;
  fileId?: string;
} | null> {
  const f = contractForm.value;
  if (!f.ownerName.trim() || !f.contractName.trim() || !f.contractCode.trim()) {
    recordError.value = "请完整填写业主单位名称、合同名称与合同编号";
    return null;
  }
  const uploadedItem = uploadedFiles.value.find(
    (item) => item.uploadState === "uploaded" && Boolean(item.fileId)
  );
  const fileId = uploadedItem?.fileId;
  if (requireFile && !fileId) {
    recordError.value = "请先上传已签业主主合同扫描件（PDF 或图片）";
    return null;
  }
  const derivedAmountNature = pricingModeToAmountNature(f.pricingMethod);
  let amountCents: string | undefined;
  let estimatedAmountCents: string | null | undefined;
  try {
    if (derivedAmountNature === "fixed") {
      amountCents = yuanTextToCentsText(f.amountYuan);
      if (BigInt(amountCents) <= 0n) throw new Error("固定总价合同金额必须大于零");
    } else if (f.estimatedAmountYuan.trim()) {
      estimatedAmountCents = yuanTextToCentsText(f.estimatedAmountYuan);
      if (BigInt(estimatedAmountCents) <= 0n) throw new Error("预估参考金额必须大于零");
    } else if (!requireFile) {
      estimatedAmountCents = null;
    }
  } catch (error) {
    recordError.value = formatUnknownApiError(error, "请填写正确的金额数字");
    return null;
  }
  const taxPercent = Number(f.taxRatePercent);
  if (!Number.isFinite(taxPercent) || taxPercent < 0 || taxPercent > 100) {
    recordError.value = "税率须填写 0 到 100 之间的数字";
    return null;
  }
  return {
    ownerName: f.ownerName.trim(),
    contractName: f.contractName.trim(),
    contractCode: f.contractCode.trim(),
    signedAt: f.signedAt,
    amountNature: derivedAmountNature,
    ...(amountCents !== undefined ? { amountCents } : {}),
    ...(estimatedAmountCents !== undefined ? { estimatedAmountCents } : {}),
    taxRateBps: Math.round(taxPercent * 100),
    pricingMethod: f.pricingMethod.trim() || "固定总价",
    paymentTermsSummary: f.paymentTermsSummary.trim() || "按业主主合同约定进度付款",
    retentionSummary: f.retentionSummary.trim() || "按业主主合同约定质保金条款执行",
    ...(fileId ? { fileId } : {})
  };
}

async function submitRecord() {
  if (recordBusy.value) return;
  recordError.value = "";
  const f = contractForm.value;
  if (f.confirmImmediately) {
    if (!f.confirmationPassword.trim()) {
      recordError.value = "勾选「保存并立即自确认」时必须输入当前登录密码";
      return;
    }
    if (!f.selfConfirmReason.trim()) {
      recordError.value = "勾选「保存并立即自确认」时必须填写主管自确认说明";
      return;
    }
  }

  recordBusy.value = true;
  try {
    const payload = await buildContractMutationPayload(true);
    if (!payload || !payload.fileId) return;
    await recordProjectOwnerContract(props.projectId, {
      ...payload,
      ...(payload.estimatedAmountCents ? { estimatedAmountCents: payload.estimatedAmountCents } : { estimatedAmountCents: undefined }),
      fileId: payload.fileId,
      ...(f.confirmImmediately
        ? {
            confirmImmediately: true,
            confirmationPassword: f.confirmationPassword,
            selfConfirmReason: f.selfConfirmReason.trim()
          }
        : {})
    });
    uploadedFiles.value = [];
    recordVisible.value = false;
    editingContract.value = null;
    notice.value = f.confirmImmediately
      ? "业主主合同已登记并由合同部主管自确认生效。"
      : "业主主合同已登记，待合同部主管密码确认后生效。";
    await load();
    emit("changed");
  } catch (error) {
    recordError.value = formatUnknownApiError(error, "登记业主主合同失败");
  } finally {
    recordBusy.value = false;
  }
}

async function saveContractDraft() {
  if (recordBusy.value || !editingContract.value) return;
  recordError.value = "";
  recordBusy.value = true;
  try {
    const payload = await buildContractMutationPayload(false);
    if (!payload) return;
    await updateProjectOwnerContractDraft(
      props.projectId,
      editingContract.value.id,
      payload as UpdateProjectOwnerContractDraftPayload
    );
    uploadedFiles.value = [];
    recordVisible.value = false;
    editingContract.value = null;
    notice.value = "业主主合同草稿已保存。";
    await load();
    emit("changed");
  } catch (error) {
    recordError.value = formatUnknownApiError(error, "保存业主主合同草稿失败");
  } finally {
    recordBusy.value = false;
  }
}

async function submitContractResubmit() {
  if (recordBusy.value || !editingContract.value) return;
  recordError.value = "";
  recordBusy.value = true;
  try {
    const payload = await buildContractMutationPayload(false);
    if (!payload) return;
    await resubmitProjectOwnerContract(
      props.projectId,
      editingContract.value.id,
      payload as UpdateProjectOwnerContractDraftPayload
    );
    uploadedFiles.value = [];
    recordVisible.value = false;
    editingContract.value = null;
    notice.value = "业主主合同已重新提交，待合同部主管确认后生效。";
    await load();
    emit("changed");
  } catch (error) {
    recordError.value = formatUnknownApiError(error, "重新提交业主主合同失败");
  } finally {
    recordBusy.value = false;
  }
}

async function buildSupplementMutationPayload(requireFile: boolean): Promise<{
  supplementCode: string;
  supplementName: string;
  signedAt: string;
  changeDirection: "increase" | "decrease" | "unchanged";
  amountDeltaCents?: string;
  summary: string;
  fileId?: string;
} | null> {
  const f = supplementForm.value;
  if (!f.supplementCode.trim() || !f.supplementName.trim() || !f.summary.trim()) {
    supplementError.value = "请完整填写补充协议编号、名称与变更说明";
    return null;
  }
  const uploadedItem = supplementFiles.value.find(
    (item) => item.uploadState === "uploaded" && Boolean(item.fileId)
  );
  const fileId = uploadedItem?.fileId;
  if (requireFile && !fileId) {
    supplementError.value = "请先上传已签补充协议扫描件";
    return null;
  }
  let amountDeltaCents: string | undefined;
  try {
    if (f.changeDirection !== "unchanged") {
      amountDeltaCents = yuanTextToCentsText(f.amountDeltaYuan);
      if (BigInt(amountDeltaCents) <= 0n) throw new Error("调整金额必须大于零");
    }
  } catch (error) {
    supplementError.value = formatUnknownApiError(error, "请填写正确的调整金额");
    return null;
  }
  return {
    supplementCode: f.supplementCode.trim(),
    supplementName: f.supplementName.trim(),
    signedAt: f.signedAt,
    changeDirection: f.changeDirection,
    ...(amountDeltaCents !== undefined ? { amountDeltaCents } : {}),
    summary: f.summary.trim(),
    ...(fileId ? { fileId } : {})
  };
}

async function submitSupplement() {
  if (supplementBusy.value || !supplementTarget.value) return;
  supplementError.value = "";
  const f = supplementForm.value;
  if (f.confirmImmediately && (!f.confirmationPassword.trim() || !f.selfConfirmReason.trim())) {
    supplementError.value = "主管立即自确认时必须填写登录密码和自确认说明";
    return;
  }

  supplementBusy.value = true;
  try {
    const payload = await buildSupplementMutationPayload(true);
    if (!payload || !payload.fileId) return;
    await recordProjectOwnerContractSupplement(props.projectId, supplementTarget.value.id, {
      ...payload,
      fileId: payload.fileId,
      ...(f.confirmImmediately
        ? {
            confirmImmediately: true,
            confirmationPassword: f.confirmationPassword,
            selfConfirmReason: f.selfConfirmReason.trim()
          }
        : {})
    });
    supplementFiles.value = [];
    supplementVisible.value = false;
    editingSupplement.value = null;
    notice.value = f.confirmImmediately
      ? "业主主合同补充协议已登记并生效。"
      : "业主主合同补充协议已登记，待合同部主管确认后生效。";
    await load();
    emit("changed");
  } catch (error) {
    supplementError.value = formatUnknownApiError(error, "登记补充协议失败");
  } finally {
    supplementBusy.value = false;
  }
}

async function saveSupplementDraft() {
  if (supplementBusy.value || !supplementTarget.value || !editingSupplement.value) return;
  supplementError.value = "";
  supplementBusy.value = true;
  try {
    const payload = await buildSupplementMutationPayload(false);
    if (!payload) return;
    await updateProjectOwnerContractSupplementDraft(
      props.projectId,
      supplementTarget.value.id,
      editingSupplement.value.id,
      payload as UpdateProjectOwnerContractSupplementDraftPayload
    );
    supplementFiles.value = [];
    supplementVisible.value = false;
    editingSupplement.value = null;
    notice.value = "补充协议草稿已保存。";
    await load();
    emit("changed");
  } catch (error) {
    supplementError.value = formatUnknownApiError(error, "保存补充协议草稿失败");
  } finally {
    supplementBusy.value = false;
  }
}

async function submitSupplementResubmit() {
  if (supplementBusy.value || !supplementTarget.value || !editingSupplement.value) return;
  supplementError.value = "";
  supplementBusy.value = true;
  try {
    const payload = await buildSupplementMutationPayload(false);
    if (!payload) return;
    await resubmitProjectOwnerContractSupplement(
      props.projectId,
      supplementTarget.value.id,
      editingSupplement.value.id,
      payload as UpdateProjectOwnerContractSupplementDraftPayload
    );
    supplementFiles.value = [];
    supplementVisible.value = false;
    editingSupplement.value = null;
    notice.value = "业主主合同补充协议已重新提交，待合同部主管确认后生效。";
    await load();
    emit("changed");
  } catch (error) {
    supplementError.value = formatUnknownApiError(error, "重新提交补充协议失败");
  } finally {
    supplementBusy.value = false;
  }
}

async function submitWithdraw(reason: string) {
  const modal = withdrawModal.value;
  if (!modal || withdrawBusy.value) return;
  withdrawBusy.value = true;
  withdrawError.value = "";
  try {
    if (modal.kind === "withdraw_contract") {
      await withdrawProjectOwnerContract(props.projectId, modal.contract.id, reason || undefined);
      notice.value = "待确认业主主合同已撤回至草稿，可编辑后重新提交或放弃。";
    } else {
      await withdrawProjectOwnerContractSupplement(
        props.projectId,
        modal.contract.id,
        modal.supplement.id,
        reason || undefined
      );
      notice.value = "待确认补充协议已撤回至草稿，可编辑后重新提交或放弃。";
    }
    withdrawVisible.value = false;
    withdrawModal.value = null;
    await load();
    emit("changed");
  } catch (error) {
    withdrawError.value = formatUnknownApiError(error, "撤回失败，请核对后重试");
  } finally {
    withdrawBusy.value = false;
  }
}

async function submitAction(values: { reason: string; password: string }) {
  const modal = actionModal.value;
  if (!modal || actionBusy.value) return;
  actionBusy.value = true;
  actionError.value = "";
  try {
    switch (modal.kind) {
      case "confirm_contract":
        await confirmProjectOwnerContract(props.projectId, modal.contract.id, {
          confirmationPassword: values.password,
          ...(values.reason ? { selfConfirmReason: values.reason } : {})
        });
        notice.value = "业主主合同已确认生效。";
        break;
      case "return_contract":
        await returnProjectOwnerContract(props.projectId, modal.contract.id, values.reason);
        notice.value = "业主主合同已退回。";
        break;
      case "abandon_contract":
        await abandonProjectOwnerContract(
          props.projectId,
          modal.contract.id,
          values.reason || undefined
        );
        notice.value = "业主主合同草稿已放弃。";
        break;
      case "void_contract":
        await voidProjectOwnerContract(props.projectId, modal.contract.id, {
          confirmationPassword: values.password,
          reason: values.reason
        });
        notice.value = "业主主合同已受控作废。";
        break;
      case "confirm_supplement":
        await confirmProjectOwnerContractSupplement(
          props.projectId,
          modal.contract.id,
          modal.supplement.id,
          {
            confirmationPassword: values.password,
            ...(values.reason ? { selfConfirmReason: values.reason } : {})
          }
        );
        notice.value = "业主主合同补充协议已确认生效。";
        break;
      case "return_supplement":
        await returnProjectOwnerContractSupplement(
          props.projectId,
          modal.contract.id,
          modal.supplement.id,
          values.reason
        );
        notice.value = "业主主合同补充协议已退回。";
        break;
      case "abandon_supplement":
        await abandonProjectOwnerContractSupplement(
          props.projectId,
          modal.contract.id,
          modal.supplement.id,
          values.reason || undefined
        );
        notice.value = "补充协议草稿已放弃。";
        break;
      case "void_supplement":
        await voidProjectOwnerContractSupplement(
          props.projectId,
          modal.contract.id,
          modal.supplement.id,
          {
            confirmationPassword: values.password,
            reason: values.reason
          }
        );
        notice.value = "业主主合同补充协议已受控作废。";
        break;
    }
    actionVisible.value = false;
    actionModal.value = null;
    await load();
    emit("changed");
  } catch (error) {
    actionError.value = formatUnknownApiError(error, "操作失败，请核对后重试");
  } finally {
    actionBusy.value = false;
  }
}

async function openProtectedFile(
  fileId: string,
  label: string,
  accessMode: "preview" | "download" = "preview",
  signal?: AbortSignal
): Promise<{ blob: Blob; fileName: string; mimeType?: string } | undefined> {
  if (accessMode === "preview") {
    const cached = previewCache.get(fileId);
    if (cached) return cached;
  }
  const capability = await getPrivateFileDownloadTicketCapability(fileId, { signal });
  if (!capability.availableActions.includes("create_private_file_download_ticket")) {
    throw new Error(
      accessMode === "preview"
        ? "当前账号无权查看该业主主合同文件"
        : "当前账号无权下载该业主主合同文件"
    );
  }
  if (accessMode === "download") {
    await downloadPrivateFileByTicket(fileId, {
      downloadReason: `下载${label}`,
      accessMode: "download"
    });
    return undefined;
  }
  const result = await downloadPrivateFileByTicket(
    fileId,
    { downloadReason: `查看${label}`, accessMode: "preview" },
    "preview-blob",
    { signal }
  );
  if (!result || !("blob" in result)) {
    throw new Error(`读取${label}预览失败`);
  }
  previewCache.set(fileId, result);
  const prev = resolvedFileMeta.value[fileId];
  if (prev?.fileName !== result.fileName || prev?.mimeType !== result.mimeType) {
    resolvedFileMeta.value = {
      ...resolvedFileMeta.value,
      [fileId]: { fileName: result.fileName, mimeType: result.mimeType }
    };
  }
  return result;
}

function openProtectedFilePreview(
  fileId: string,
  label: string,
  title: string,
  fallbackFileName: string,
  metaItems: string[] = [],
  initialMeta?: { fileName?: string | null; fileMimeType?: string | null }
) {
  previewDialogTarget.value = {
    title,
    fileId,
    label,
    fallbackFileName,
    fileName: initialMeta?.fileName ?? null,
    fileMimeType: initialMeta?.fileMimeType ?? null,
    metaItems
  };
}

function buildProtectedGalleryItem(
  id: string,
  fileId: string,
  label: string,
  fallbackFileName: string,
  metaItems: string[],
  tags?: InlineFileGalleryItem["tags"],
  initialMeta?: { fileName?: string | null; fileMimeType?: string | null }
): InlineFileGalleryItem {
  const meta = resolvedFileMeta.value[fileId];
  const resolvedName = meta?.fileName || initialMeta?.fileName || fallbackFileName;
  // 首屏若后端未带文件名/MIME，兜底按 application/pdf 触发 loadPreviewBlob，加载后再按真实 MIME 切换 PDF/图片渲染
  const resolvedMime =
    inferContractFileMimeType(resolvedName, meta?.mimeType || initialMeta?.fileMimeType) ??
    "application/pdf";
  return {
    id,
    fileId,
    fileName: resolvedName,
    mimeType: resolvedMime,
    metaItems,
    tags,
    loadPreviewBlob: async (signal) => {
      const result = await openProtectedFile(fileId, label, "preview", signal);
      if (!result) throw new Error(`读取${label}预览失败`);
      return result;
    },
    onDownload: async () => {
      await openProtectedFile(fileId, label, "download");
    }
  };
}

const contractOriginalGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  (data.value?.contracts ?? [])
    .filter((contract) => Boolean(contract.fileId))
    .map((contract) =>
      buildProtectedGalleryItem(
        `owner-contract-${contract.id}`,
        contract.fileId,
        "业主主合同原件",
        `${contract.contractCode || contract.contractName}-业主主合同原件`,
        [
          contract.contractCode,
          `业主：${contract.ownerName}`,
          `签订日期：${formatBeijingDate(contract.signedAt)}`
        ],
        [{ label: statusLabel(contract.status), theme: statusTheme(contract.status) }],
        { fileName: contract.fileName, fileMimeType: contract.fileMimeType }
      )
    )
);

const supplementGalleryItemsById = computed<Record<string, InlineFileGalleryItem[]>>(() => {
  const map: Record<string, InlineFileGalleryItem[]> = {};
  for (const contract of data.value?.contracts ?? []) {
    for (const supp of contract.supplements) {
      if (!supp.fileId) continue;
      map[supp.id] = [
        buildProtectedGalleryItem(
          `owner-supp-${supp.id}`,
          supp.fileId,
          "业主主合同补充协议原件",
          `${supp.supplementCode || supp.supplementName}-补充协议原件`,
          [
            supp.supplementCode,
            `签订日期：${formatBeijingDate(supp.signedAt)}`,
            directionLabel(supp.changeDirection)
          ],
          [{ label: statusLabel(supp.status), theme: statusTheme(supp.status) }],
          { fileName: supp.fileName, fileMimeType: supp.fileMimeType }
        )
      ];
    }
  }
  return map;
});

const previewDialogGalleryItems = computed<InlineFileGalleryItem[]>(() => {
  const target = previewDialogTarget.value;
  if (!target) return [];
  return [
    buildProtectedGalleryItem(
      `dialog-${target.fileId}`,
      target.fileId,
      target.label,
      target.fallbackFileName,
      target.metaItems,
      undefined,
      { fileName: target.fileName, fileMimeType: target.fileMimeType }
    )
  ];
});

function statusLabel(status: string) {
  return (
    {
      draft: "草稿",
      pending_confirm: "待确认",
      effective: "已生效",
      returned: "已退回",
      withdrawn: "已撤回",
      abandoned: "已放弃",
      voided: "已作废"
    }[status] ?? "其他状态"
  );
}

function statusTheme(status: string) {
  if (status === "effective") return "success";
  if (status === "pending_confirm") return "warning";
  if (status === "draft") return "primary";
  if (status === "voided" || status === "returned") return "danger";
  return "default";
}

function centsToPlainYuan(centsText: string): string {
  try {
    const raw = BigInt(centsText);
    const negative = raw < 0n;
    const abs = negative ? -raw : raw;
    const yuan = abs / 100n;
    const frac = (abs % 100n).toString().padStart(2, "0");
    return `${negative ? "-" : ""}${yuan.toString()}.${frac}`;
  } catch {
    return "";
  }
}

function directionLabel(direction: string) {
  return { increase: "增项", decrease: "减项", unchanged: "金额不变" }[direction] ?? "其他变动";
}

function formatMoney(cents: string | null) {
  return cents === null ? "无固定总价" : `${centsTextToYuanText(cents)} 元`;
}

function createContractForm() {
  return {
    ownerName: "",
    contractName: "",
    contractCode: "",
    signedAt: todayText(),
    amountNature: "fixed" as "fixed" | "uncapped",
    amountYuan: "",
    estimatedAmountYuan: "",
    taxRatePercent: "9",
    pricingMethod: "固定总价",
    paymentTermsSummary: "",
    retentionSummary: "",
    confirmImmediately: false,
    confirmationPassword: "",
    selfConfirmReason: ""
  };
}

function createSupplementForm() {
  return {
    supplementCode: "",
    supplementName: "",
    signedAt: todayText(),
    changeDirection: "increase" as "increase" | "decrease" | "unchanged",
    amountDeltaYuan: "",
    summary: "",
    confirmImmediately: false,
    confirmationPassword: "",
    selfConfirmReason: ""
  };
}

function todayText() {
  return todayBeijingDate();
}

watch(
  [loading, data, canRecord, hasContractor, isSelfOperated],
  () => {
    if (typeof emit !== "function") return;
    if (loading.value || !data.value) {
      emit("create-capability", { canCreate: false, disabledReason: "正在读取该项目业主主合同登记权限，请稍候" });
      return;
    }
    if (!canRecord.value) {
      emit("create-capability", { canCreate: false, disabledReason: "当前角色无权登记该项目的业主主合同" });
      return;
    }
    if (!hasContractor.value) {
      emit("create-capability", {
        canCreate: false,
        disabledReason: isSelfOperated.value
          ? "请先在项目档案绑定我方总包公司后再登记业主主合同"
          : "请先在项目档案绑定施工企业后再登记业主主合同"
      });
      return;
    }
    emit("create-capability", { canCreate: true, disabledReason: "" });
  },
  { immediate: true }
);

watch(
  () => props.openCreateSignal,
  (next, prev) => {
    if (next && next !== prev && canRecord.value && hasContractor.value) {
      openRecord();
    }
  }
);

watch(
  [normalizedFocusRecordId, () => data.value?.contracts],
  ([targetId, contracts]) => {
    if (!targetId || !contracts?.length) return;
    const matched = contracts.some(
      (contract) =>
        contract.id === targetId ||
        contract.supplements.some((supp) => supp.id === targetId)
    );
    if (!matched) return;
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(targetId);
    });
  },
  { immediate: true }
);

defineExpose({ openRecord, reload: load });
</script>

<template>
  <t-card class="owner-contract-panel" :bordered="true">
    <header class="owner-contract-panel__header">
      <div>
        <h2>
          {{
            isSelfOperated
              ? "业主主合同（业主 — 我方总包公司主合同）"
              : "业主主合同（业主 — 施工企业总包主合同）"
          }}
        </h2>
        <p>
          {{
            isSelfOperated
              ? "登记建设单位与我方自营总包公司已签总包主合同及补充协议，作为项目收入来源依据与下游合同累计超额风控基线。"
              : "登记建设单位与本项目施工企业已签总包主合同及补充协议，作为项目收入来源依据与下游合同累计超额风控基线（不走我方审批或用章）。"
          }}
        </p>
      </div>
      <t-button
        v-if="canRecord"
        theme="primary"
        :disabled="!hasContractor"
        @click="openRecord"
      >
        登记业主主合同
      </t-button>
    </header>

    <t-alert
      v-if="data && !hasContractor"
      theme="warning"
      title="当前项目尚未配置总包方"
      message="登记业主主合同前，请先在「项目设置」中绑定本项目的唯一施工企业或我方自营总包公司。"
    />
    <t-alert v-if="notice" theme="success" :message="notice" />
    <t-alert v-if="loadError" theme="error" title="读取业主主合同失败" :message="loadError" />

    <div v-if="data" class="owner-contract-panel__summary">
      <div class="owner-contract-panel__metric">
        <span>{{ isSelfOperated ? "当前我方总包公司" : "当前施工企业" }}</span>
        <strong>{{ contractorPartyDisplayName || "未绑定" }}</strong>
      </div>
      <div class="owner-contract-panel__metric">
        <span>生效主合同数</span>
        <strong>{{ data.summary.effectiveCount }} 份</strong>
      </div>
      <div class="owner-contract-panel__metric">
        <span>待确认</span>
        <strong>{{ data.summary.pendingConfirmCount }} 份</strong>
      </div>
      <div class="owner-contract-panel__metric">
        <span>有效主合同总额（含补充协议）</span>
        <strong>
          {{ centsTextToYuanText(data.summary.effectiveFixedTotalCents) }} 元
          <small v-if="data.summary.hasUncappedEffective">（另有无固定总价合同）</small>
        </strong>
      </div>
    </div>

    <t-loading :loading="loading" :delay="200" show-overlay>
      <div
        v-if="isCompact"
        class="owner-contract-panel__mobile-list"
      >
        <template v-if="data?.contracts.length">
          <JgMobileRecordCard
            v-for="row in data.contracts"
            :key="row.id"
            :data-deep-link-id="row.id"
            :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
            :title="row.contractName"
            :code="row.contractCode"
            :status-label="statusLabel(row.status)"
            :status-tone="statusTheme(row.status)"
            :amount-cents="row.effectiveAmountCents"
            amount-empty-text="无固定总价"
            amount-label="当前有效总额"
            :facts="mobileContractFacts(row)"
          >
            <template
              v-if="row.selfConfirmed || normalizedFocusRecordId === row.id"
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
                v-if="row.selfConfirmed"
                size="small"
                variant="outline"
              >
                主管自认
              </t-tag>
            </template>
            <template #actions>
              <t-link
                theme="primary"
                @click="
                  openProtectedFilePreview(
                    row.fileId,
                    '业主主合同原件',
                    `${row.contractName}（${row.contractCode}）原件`,
                    `${row.contractCode || row.contractName}-业主主合同原件`,
                    [`业主：${row.ownerName}`, `签订日期：${formatBeijingDate(row.signedAt)}`],
                    { fileName: row.fileName, fileMimeType: row.fileMimeType }
                  )
                "
              >
                查看原件
              </t-link>
              <t-link
                v-if="row.availableActions.includes('confirm')"
                theme="primary"
                @click="openAction({ kind: 'confirm_contract', contract: row })"
              >
                确认生效
              </t-link>
              <t-link
                v-if="row.availableActions.includes('return')"
                theme="danger"
                @click="openAction({ kind: 'return_contract', contract: row })"
              >
                退回
              </t-link>
              <t-link
                v-if="row.availableActions.includes('withdraw')"
                theme="warning"
                @click="openWithdraw({ kind: 'withdraw_contract', contract: row })"
              >
                撤回
              </t-link>
              <t-link
                v-if="row.availableActions.includes('edit_draft')"
                theme="primary"
                @click="openEditContractDraft(row)"
              >
                编辑草稿
              </t-link>
              <t-link
                v-if="row.availableActions.includes('resubmit')"
                theme="primary"
                @click="openEditContractDraft(row)"
              >
                重新提交
              </t-link>
              <t-link
                v-if="row.availableActions.includes('abandon')"
                theme="danger"
                @click="openAction({ kind: 'abandon_contract', contract: row })"
              >
                放弃
              </t-link>
              <t-link
                v-if="row.availableActions.includes('record_supplement')"
                theme="primary"
                @click="openSupplement(row)"
              >
                登记补充协议
              </t-link>
              <t-link
                theme="default"
                @click="emit('select-progress', { businessType: 'owner_contract', businessId: row.id, title: row.contractName || row.contractCode })"
              >
                查看进度
              </t-link>
              <t-link
                v-if="row.availableActions.includes('void')"
                theme="danger"
                @click="openAction({ kind: 'void_contract', contract: row })"
              >
                作废
              </t-link>
            </template>
          </JgMobileRecordCard>
        </template>
        <t-empty
          v-else
          description="当前项目暂未登记业主主合同"
        />
      </div>
      <div
        v-else
        class="jg-table-region jg-table-region--wide"
      >
        <div class="owner-contract-panel__table-wrap">
          <t-table
        row-key="id"
        size="small"
        :columns="columns"
        :data="data?.contracts ?? []"
        :scroll="{ x: 1180 }"
        empty="当前项目暂未登记业主主合同"
      >
        <template #contractorParty="{ row }">
          {{ resolveContractContractorName(row) }}
        </template>
        <template #effectiveAmount="{ row }">
          <div>
            <strong>{{ formatMoney(row.effectiveAmountCents) }}</strong>
            <div v-if="row.amountNature === 'uncapped' && row.estimatedAmountCents" class="owner-contract-panel__sub">
              预估参考 {{ centsTextToYuanText(row.estimatedAmountCents) }} 元
            </div>
            <div v-if="row.supplementDeltaCents && row.supplementDeltaCents !== '0'" class="owner-contract-panel__sub">
              含补充协议调整 {{ centsTextToYuanText(row.supplementDeltaCents) }} 元
            </div>
          </div>
        </template>
        <template #signedAt="{ row }">
          {{ formatBeijingDate(row.signedAt) }}
        </template>
        <template #status="{ row }">
          <t-space
            size="small"
            align="center"
            :data-deep-link-id="row.id"
            :data-deep-link-focus="normalizedFocusRecordId === row.id ? 'true' : undefined"
          >
            <t-tag :theme="statusTheme(row.status)" size="small" variant="light">
              {{ statusLabel(row.status) }}
            </t-tag>
            <JgStatusTag
              v-if="normalizedFocusRecordId === row.id"
              label="当前定位"
              tone="primary"
              size="small"
              :dot="false"
            />
            <t-tag v-if="row.selfConfirmed" size="small" variant="outline">
              主管自认
            </t-tag>
          </t-space>
        </template>
        <template #operation="{ row }">
          <t-space size="small" break-line>
            <t-link
              theme="primary"
              @click="
                openProtectedFilePreview(
                  row.fileId,
                  '业主主合同原件',
                  `${row.contractName}（${row.contractCode}）原件`,
                  `${row.contractCode || row.contractName}-业主主合同原件`,
                  [`业主：${row.ownerName}`, `签订日期：${formatBeijingDate(row.signedAt)}`],
                  { fileName: row.fileName, fileMimeType: row.fileMimeType }
                )
              "
            >
              查看原件
            </t-link>
            <t-link
              v-if="row.availableActions.includes('confirm')"
              theme="primary"
              @click="openAction({ kind: 'confirm_contract', contract: row })"
            >
              确认生效
            </t-link>
            <t-link
              v-if="row.availableActions.includes('return')"
              theme="danger"
              @click="openAction({ kind: 'return_contract', contract: row })"
            >
              退回
            </t-link>
            <t-link
              v-if="row.availableActions.includes('withdraw')"
              theme="warning"
              @click="openWithdraw({ kind: 'withdraw_contract', contract: row })"
            >
              撤回
            </t-link>
            <t-link
              v-if="row.availableActions.includes('edit_draft')"
              theme="primary"
              @click="openEditContractDraft(row)"
            >
              编辑草稿
            </t-link>
            <t-link
              v-if="row.availableActions.includes('resubmit')"
              theme="primary"
              @click="openEditContractDraft(row)"
            >
              重新提交
            </t-link>
            <t-link
              v-if="row.availableActions.includes('abandon')"
              theme="danger"
              @click="openAction({ kind: 'abandon_contract', contract: row })"
            >
              放弃
            </t-link>
            <t-link
              v-if="row.availableActions.includes('record_supplement')"
              theme="primary"
              @click="openSupplement(row)"
            >
              登记补充协议
            </t-link>
            <t-link
              theme="default"
              @click="emit('select-progress', { businessType: 'owner_contract', businessId: row.id, title: row.contractName || row.contractCode })"
            >
              查看进度
            </t-link>
            <t-link
              v-if="row.availableActions.includes('void')"
              theme="danger"
              @click="openAction({ kind: 'void_contract', contract: row })"
            >
              作废
            </t-link>
          </t-space>
        </template>
      </t-table>
        </div>
      </div>

      <div
        v-if="contractOriginalGalleryItems.length && canReadOwnerContractFiles"
        class="owner-contract-panel__originals"
      >
        <h3>业主主合同原件在线预览（{{ contractOriginalGalleryItems.length }} 份）</h3>
        <JgInlineFileGallery
          :items="contractOriginalGalleryItems"
          preview-reason="查看业主主合同原件"
          download-reason="下载业主主合同原件"
        />
      </div>

      <div
        v-for="contract in (data?.contracts ?? []).filter((c) => c.supplements.length > 0)"
        :key="`supp-${contract.id}`"
        class="owner-contract-panel__supplements"
      >
        <h3>{{ contract.contractName }}（{{ contract.contractCode }}）— 补充协议 / 金额调整</h3>
        <div
          v-for="supp in contract.supplements"
          :key="supp.id"
          class="owner-contract-panel__supplement-card"
          :data-deep-link-id="supp.id"
          :data-deep-link-focus="normalizedFocusRecordId === supp.id ? 'true' : undefined"
        >
          <div class="owner-contract-panel__supplement-row">
            <div>
              <strong>{{ supp.supplementCode }} · {{ supp.supplementName }}</strong>
              <span class="owner-contract-panel__sub">
                {{ formatBeijingDate(supp.signedAt) }} · {{ directionLabel(supp.changeDirection) }}
                <template v-if="supp.changeDirection !== 'unchanged'">
                  {{ centsTextToYuanText(supp.amountDeltaCents) }} 元
                </template>
                · {{ supp.summary }}
              </span>
            </div>
            <t-space size="small" align="center">
              <t-tag :theme="statusTheme(supp.status)" size="small" variant="light">
                {{ statusLabel(supp.status) }}
              </t-tag>
              <JgStatusTag
                v-if="normalizedFocusRecordId === supp.id"
                label="当前定位"
                tone="primary"
                size="small"
                :dot="false"
              />
              <t-link
                v-if="supp.availableActions?.includes('confirm')"
                theme="primary"
                @click="openAction({ kind: 'confirm_supplement', contract, supplement: supp })"
              >
                确认生效
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('return')"
                theme="danger"
                @click="openAction({ kind: 'return_supplement', contract, supplement: supp })"
              >
                退回
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('withdraw')"
                theme="warning"
                @click="openWithdraw({ kind: 'withdraw_supplement', contract, supplement: supp })"
              >
                撤回
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('edit_draft')"
                theme="primary"
                @click="openEditSupplementDraft(contract, supp)"
              >
                编辑草稿
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('resubmit')"
                theme="primary"
                @click="openEditSupplementDraft(contract, supp)"
              >
                重新提交
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('abandon')"
                theme="danger"
                @click="openAction({ kind: 'abandon_supplement', contract, supplement: supp })"
              >
                放弃
              </t-link>
              <t-link
                theme="default"
                @click="emit('select-progress', { businessType: 'owner_contract_supplement', businessId: supp.id, title: supp.supplementName || supp.supplementCode })"
              >
                查看进度
              </t-link>
              <t-link
                v-if="supp.availableActions?.includes('void')"
                theme="danger"
                @click="openAction({ kind: 'void_supplement', contract, supplement: supp })"
              >
                作废
              </t-link>
            </t-space>
          </div>
          <JgInlineFileGallery
            v-if="supp.fileId"
            :items="supplementGalleryItemsById[supp.id] ?? []"
            preview-reason="查看业主主合同补充协议原件"
            download-reason="下载业主主合同补充协议原件"
          />
        </div>
      </div>
    </t-loading>

    <JgFullscreenActionPage
      :visible="recordVisible"
      :title="
        editingContract
          ? editingContract.status === 'draft'
            ? '编辑业主主合同草稿'
            : '重新提交业主主合同'
          : '登记业主主合同'
      "
      :subtitle="
        editingContract
          ? `主合同编号：${editingContract.contractCode} · 状态：${statusLabel(editingContract.status)}（可直接保存草稿或修改后重新提交待确认）`
          : isSelfOperated
            ? '登记业主与我方自营总包公司已签总包主合同；保存后需合同部主管密码确认生效（主管本人登记可直接自认并留痕）。'
            : '登记业主与施工企业已签总包主合同；保存后需合同部主管密码确认生效（主管本人登记可直接自认并留痕）。'
      "
      back-label="返回业主主合同"
      :busy="recordBusy"
      @update:visible="handleRecordVisibleChange"
    >
      <div class="owner-contract-panel__form jg-surface-panel">
        <t-input
          :model-value="contractorPartyDisplayName || (isSelfOperated ? '未绑定我方总包公司' : '未绑定施工企业')"
          :label="isSelfOperated ? '我方总包公司（乙方，系统自动带出）' : '乙方（本项目施工企业，系统自动带出）'"
          readonly
        />
        <t-input v-model="contractForm.ownerName" label="业主单位名称（甲方）" placeholder="请填写建设单位全称" />
        <t-input v-model="contractForm.contractName" label="业主主合同名称" placeholder="例如：XX项目施工总承包合同" />
        <t-input v-model="contractForm.contractCode" label="业主主合同编号" placeholder="填写纸面主合同编号" />
        <t-date-picker v-model="contractForm.signedAt" label="签订日期" value-type="YYYY-MM-DD" />
        <t-select
          v-model="contractForm.pricingMethod"
          label="计价方式"
          :options="pricingMethodOptions"
        />
        <label
          v-if="pricingModeToAmountNature(contractForm.pricingMethod) === 'fixed'"
          class="owner-contract-panel__field"
        >
          <span class="jg-field-label">主合同总额（元）</span>
          <JgMoneyInput
            v-model="contractForm.amountYuan"
            unit="yuan"
            required
            placeholder="填写含税合同总金额（元）"
          />
        </label>
        <label
          v-else
          class="owner-contract-panel__field"
        >
          <span class="jg-field-label">预估参考总额（元，选填）</span>
          <JgMoneyInput
            v-model="contractForm.estimatedAmountYuan"
            unit="yuan"
            placeholder="如已有概算或暂估金额可填写，留空则显示无固定总价"
          />
        </label>
        <t-input v-model="contractForm.taxRatePercent" label="约定税率（%）" placeholder="例如 9" />
        <label class="owner-contract-panel__field">
          <span class="jg-field-label">付款条款摘要</span>
          <t-textarea
            v-model="contractForm.paymentTermsSummary"
            placeholder="例如：按月进度产值 80% 支付，竣工验收付至 85%，结算审定付至 97%"
            :autosize="{ minRows: 2, maxRows: 5 }"
          />
        </label>
        <label class="owner-contract-panel__field">
          <span class="jg-field-label">质保金条款摘要</span>
          <t-textarea
            v-model="contractForm.retentionSummary"
            placeholder="例如：结算审定价 3%，缺陷责任期 2 年满无息退还"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </label>
        <div>
          <p class="owner-contract-panel__upload-label">
            {{
              editingContract
                ? "已签业主主合同扫描件（默认沿用原件；如需更换请重新上传）"
                : "已签业主主合同扫描件（必填，存入私有桶）"
            }}
          </p>
          <JgFileUploader
            v-model="uploadedFiles"
            variant="dropzone"
            :max="1"
            :accept="CONTRACT_SIGNED_SCAN_ACCEPT"
            :validate-file="validateContractSignedScanFile"
            :upload="uploadOwnerContractScanFileWithCapability"
            :disabled="recordBusy"
            :label="editingContract ? '更换已签业主主合同扫描件（留空沿用原件）' : '上传已签业主主合同扫描件'"
            select-button-text="选择扫描件"
            hint="支持 PDF 或图片（JPG / PNG / WEBP），支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
            preview-reason="业主主合同扫描件在线预览"
            download-reason="业主主合同扫描件下载"
            pdf-preview-mode="dialog"
          />
        </div>
        <template v-if="!editingContract && canSelfConfirm">
          <t-checkbox v-model="contractForm.confirmImmediately">
            保存并由合同部主管立即自确认生效（记入「主管自录自认」审计）
          </t-checkbox>
          <template v-if="contractForm.confirmImmediately">
            <t-input
              v-model="contractForm.confirmationPassword"
              type="password"
              label="当前登录密码"
              placeholder="请输入当前账号登录密码"
            />
            <label class="owner-contract-panel__field">
              <span class="jg-field-label">主管自确认说明（必填）</span>
              <t-textarea
                v-model="contractForm.selfConfirmReason"
                :placeholder="
                  isSelfOperated
                    ? '请说明原件核对情况（例如：已核对业主与我方总包公司双签盖章原件）'
                    : '请说明原件核对情况（例如：已核对业主与施工企业双签盖章原件）'
                "
                :autosize="{ minRows: 2, maxRows: 4 }"
              />
            </label>
          </template>
        </template>
        <t-alert v-if="recordError" theme="error" :message="recordError" />
      </div>
      <template #footer>
        <t-button variant="outline" :disabled="recordBusy" @click="closeRecordModal">
          取消
        </t-button>
        <template v-if="editingContract">
          <t-button
            v-if="editingContract.status === 'draft'"
            variant="outline"
            :loading="recordBusy"
            @click="saveContractDraft"
          >
            保存草稿
          </t-button>
          <t-button theme="primary" :loading="recordBusy" @click="submitContractResubmit">
            重新提交待确认
          </t-button>
        </template>
        <t-button v-else theme="primary" :loading="recordBusy" @click="submitRecord">
          {{ contractForm.confirmImmediately ? "保存并确认生效" : "保存提交待确认" }}
        </t-button>
      </template>
    </JgFullscreenActionPage>

    <JgFullscreenActionPage
      :visible="supplementVisible"
      :title="
        editingSupplement
          ? editingSupplement.status === 'draft'
            ? '编辑业主主合同补充协议草稿'
            : '重新提交业主主合同补充协议'
          : '登记业主主合同补充协议'
      "
      :subtitle="supplementTarget ? `主合同：${supplementTarget.contractName}（${supplementTarget.contractCode}）` : ''"
      back-label="返回业主主合同"
      :busy="supplementBusy"
      @update:visible="handleSupplementVisibleChange"
    >
      <div class="owner-contract-panel__form jg-surface-panel">
        <t-input v-model="supplementForm.supplementCode" label="补充协议编号" placeholder="例如 YZ-2026-001-B1" />
        <t-input v-model="supplementForm.supplementName" label="补充协议名称" placeholder="填写补充协议或调价协议名称" />
        <t-date-picker v-model="supplementForm.signedAt" label="签订日期" value-type="YYYY-MM-DD" />
        <t-radio-group v-model="supplementForm.changeDirection" variant="default-filled">
          <t-radio-button value="increase">增项</t-radio-button>
          <t-radio-button value="decrease">减项</t-radio-button>
          <t-radio-button value="unchanged">金额不变</t-radio-button>
        </t-radio-group>
        <label
          v-if="supplementForm.changeDirection !== 'unchanged'"
          class="owner-contract-panel__field"
        >
          <span class="jg-field-label">调整金额（元）</span>
          <JgMoneyInput
            v-model="supplementForm.amountDeltaYuan"
            unit="yuan"
            required
            placeholder="填写本次增项或减项金额（元）"
          />
        </label>
        <label class="owner-contract-panel__field">
          <span class="jg-field-label">变更内容说明</span>
          <t-textarea
            v-model="supplementForm.summary"
            placeholder="说明调整原因与主要条款变更"
            :autosize="{ minRows: 2, maxRows: 5 }"
          />
        </label>
        <div>
          <p class="owner-contract-panel__upload-label">
            {{
              editingSupplement
                ? "已签补充协议扫描件（默认沿用原件；如需更换请重新上传）"
                : "已签补充协议扫描件（必填，存入私有桶）"
            }}
          </p>
          <JgFileUploader
            v-model="supplementFiles"
            variant="dropzone"
            :max="1"
            :accept="CONTRACT_SIGNED_SCAN_ACCEPT"
            :validate-file="validateContractSignedScanFile"
            :upload="uploadOwnerContractScanFileWithCapability"
            :disabled="supplementBusy"
            :label="editingSupplement ? '更换已签补充协议扫描件（留空沿用原件）' : '上传已签补充协议扫描件'"
            select-button-text="选择扫描件"
            hint="支持 PDF 或图片（JPG / PNG / WEBP），支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
            preview-reason="业主补充协议扫描件在线预览"
            download-reason="业主补充协议扫描件下载"
            pdf-preview-mode="dialog"
          />
        </div>
        <template v-if="!editingSupplement && canSelfConfirm">
          <t-checkbox v-model="supplementForm.confirmImmediately">
            保存并由合同部主管立即自确认生效
          </t-checkbox>
          <template v-if="supplementForm.confirmImmediately">
            <t-input
              v-model="supplementForm.confirmationPassword"
              type="password"
              label="当前登录密码"
              placeholder="请输入当前账号登录密码"
            />
            <label class="owner-contract-panel__field">
              <span class="jg-field-label">主管自确认说明（必填）</span>
              <t-textarea
                v-model="supplementForm.selfConfirmReason"
                placeholder="请说明原件核对情况"
                :autosize="{ minRows: 2, maxRows: 4 }"
              />
            </label>
          </template>
        </template>
        <t-alert v-if="supplementError" theme="error" :message="supplementError" />
      </div>
      <template #footer>
        <t-button variant="outline" :disabled="supplementBusy" @click="closeSupplementModal">
          取消
        </t-button>
        <template v-if="editingSupplement">
          <t-button
            v-if="editingSupplement.status === 'draft'"
            variant="outline"
            :loading="supplementBusy"
            @click="saveSupplementDraft"
          >
            保存草稿
          </t-button>
          <t-button theme="primary" :loading="supplementBusy" @click="submitSupplementResubmit">
            重新提交待确认
          </t-button>
        </template>
        <t-button v-else theme="primary" :loading="supplementBusy" @click="submitSupplement">
          {{ supplementForm.confirmImmediately ? "保存并确认生效" : "保存提交待确认" }}
        </t-button>
      </template>
    </JgFullscreenActionPage>

    <t-dialog
      attach="body"
      :visible="previewDialogTarget !== null"
      :header="previewDialogTarget?.title || '业主主合同原件预览'"
      width="min(860px, 92vw)"
      :footer="false"
      @close="previewDialogTarget = null"
      @update:visible="(val: boolean) => { if (!val) previewDialogTarget = null; }"
    >
      <JgInlineFileGallery
        v-if="previewDialogGalleryItems.length"
        :items="previewDialogGalleryItems"
        :preview-reason="`查看${previewDialogTarget?.label || '业主主合同原件'}`"
        :download-reason="`下载${previewDialogTarget?.label || '业主主合同原件'}`"
      />
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawVisible"
      :title="withdrawDialogMeta.title"
      :facts="withdrawDialogMeta.facts"
      :extra-hint="withdrawDialogMeta.extraHint"
      :confirm-text="withdrawDialogMeta.confirmText"
      :cancel-text="withdrawDialogMeta.cancelText"
      :loading="withdrawBusy"
      :error="withdrawError || null"
      @confirm="submitWithdraw"
      @cancel="withdrawModal = null"
    />

    <SensitiveActionDialog
      v-model="actionVisible"
      :title="actionDialogMeta.title"
      :description="actionDialogMeta.description"
      :confirm-text="actionDialogMeta.confirmText"
      :confirm-theme="actionDialogMeta.confirmTheme"
      :require-password="actionDialogMeta.requirePassword"
      :require-reason="actionDialogMeta.requireReason"
      :reason-label="actionDialogMeta.reasonLabel"
      :loading="actionBusy"
      :error="actionError"
      @confirm="submitAction"
      @cancel="actionModal = null"
    />
  </t-card>
</template>

<style scoped>
.owner-contract-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
}

.owner-contract-panel :deep(.t-card__body) {
  min-width: 0;
}

.owner-contract-panel__table-wrap {
  min-width: 0;
  width: 100%;
  overflow-x: auto;
}

.owner-contract-panel__mobile-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.owner-contract-panel__header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--jg-space-md);
  flex-wrap: wrap;
  margin-block-end: var(--jg-space-md);
}

.owner-contract-panel__header h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  color: var(--jg-color-text-primary);
}

.owner-contract-panel__header p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
}

.owner-contract-panel__summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--jg-space-sm);
  margin-block: var(--jg-space-md);
  min-width: 0;
}

.owner-contract-panel__metric {
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
  display: grid;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.owner-contract-panel__metric span {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.owner-contract-panel__metric strong {
  font-size: 15px;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums lining-nums;
}

.owner-contract-panel__sub {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
  display: block;
  margin-top: 2px;
}

.owner-contract-panel__originals,
.owner-contract-panel__supplements {
  margin-top: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
}

.owner-contract-panel__originals h3,
.owner-contract-panel__supplements h3 {
  margin: 0;
  font-size: var(--jg-font-size-subtitle);
  color: var(--jg-color-text-primary);
}

.owner-contract-panel__supplement-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-xs);
  border-top: 1px dashed var(--jg-color-border);
}

.owner-contract-panel__supplement-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.owner-contract-panel__form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
}

.owner-contract-panel__field {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.owner-contract-panel__upload-label {
  margin: 0 0 6px;
  font-size: 13px;
  color: var(--jg-color-text-secondary);
}

@media (max-width: 767px) {
  .owner-contract-panel__form {
    padding: var(--jg-space-md);
  }

  .owner-contract-panel__form :deep(.t-input.t-input--prefix) {
    flex-wrap: wrap;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    align-items: center;
  }

  .owner-contract-panel__form :deep(.t-input.t-input--prefix > .t-input__prefix:not(.t-input__prefix-icon)) {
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

  .owner-contract-panel__form :deep(.t-input.t-input--prefix > .t-input__inner) {
    flex: 1 1 0%;
    min-width: 0;
  }

  .owner-contract-panel__form :deep(.t-radio-group--filled) {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
    gap: var(--jg-space-xs);
  }

  .owner-contract-panel__form :deep(.t-radio-group--filled .t-radio-group__bg-block) {
    display: none;
  }

  .owner-contract-panel__form :deep(.t-radio-group--filled .t-radio-button) {
    flex: 1 1 auto;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    white-space: normal;
    text-align: center;
  }

  .owner-contract-panel__form :deep(.t-radio-group--filled .t-radio-button::before) {
    display: none;
  }

  .owner-contract-panel__form :deep(.t-radio-group--filled .t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-surface);
    border-radius: var(--jg-radius-control);
    color: var(--jg-color-text-primary);
  }
}
</style>
