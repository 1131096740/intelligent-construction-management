<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import type { PrimaryTableCol } from "tdesign-vue-next";
import {
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  normalizeBusinessAmount
} from "@jiangkong/shared-domain";
import {
  fetchProjects,
  type CreatePrivateFileDownloadTicketPayload,
  type ProjectOptionReadModel
} from "../../api/core-flow-read.api";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/private-file.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchOwnerSettlementPayments,
  recordOwnerPaymentEntry,
  uploadOwnerPaymentVoucher,
  type OwnerPaymentLedgerItem,
  type OwnerSettlementLedgerItem,
  type OwnerSettlementPaymentOverview,
  type RecordOwnerPaymentPayload
} from "../../api/owner-ledger.api";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import {
  fetchProjectOperatingProfile,
  resolveProjectContractingMode,
  type ProjectOperatingProfileReadModel
} from "../../api/project-operating-profile.api";
import {
  recordProjectOwnerSettlement,
  uploadProjectOwnerSettlementFile,
  type RecordProjectOwnerSettlementPayload
} from "../../api/project-operating.api";
import { useAuthStore } from "../../auth/auth.store";
import JgFileUploader, {
  type JgFileUploadResult,
  type JgUploaderFileItem
} from "../../components/JgFileUploader.vue";
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "../../components/file-upload-policy.config";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import UpwardRemittanceFundLinkagePanel from "./components/UpwardRemittanceFundLinkagePanel.vue";
import { useUpwardRemittanceFundLinkage } from "./components/useUpwardRemittanceFundLinkage";
import {
  formatBeijingDate,
  formatBeijingDateTime,
  todayBeijingDate
} from "../../lib/date-display";
import { scrollDeepLinkTargetIntoView } from "../../lib/deep-link-focus";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatYuanDisplay } from "../../lib/money";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import {
  openBlobInNewTab,
  readSingleRouteQuery
} from "../../lib/new-tab-navigation";

const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?$/u;
const POSITIVE_YUAN_2DP_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/u;

const route = useRoute();
const router = useRouter();
const auth = getActiveStoreRegistry() ? useAuthStore() : null;
const isCompact = useCompactViewport();
const canViewProjectOverview = computed(() => {
  const user = auth?.user;
  if (!user) return false;
  const roles = new Set([...(user.globalRoleKeys ?? []), ...(user.roleKeys ?? [])]);
  return PROJECT_OVERVIEW_READ_ROLE_KEYS.some(
    (role) => role !== "super_admin" && roles.has(role)
  );
});

const projects = ref<ProjectOptionReadModel[]>([]);
const loadingProjects = ref(false);
const selectedProjectId = ref(readSingleRouteQuery(route.query, "projectId"));
const focusRecordId = computed(() => readSingleRouteQuery(route.query, "recordId"));

const overview = ref<OwnerSettlementPaymentOverview | null>(null);
const projectProfile = ref<ProjectOperatingProfileReadModel | null>(null);
const loadingOverview = ref(false);
const loadError = ref("");
const loadErrorIsPermission = ref(false);
const successMessage = ref("");
const voucherActionError = ref("");
const voucherBusyId = ref("");

const isSelfOperated = computed(
  () => resolveProjectContractingMode(projectProfile.value) === "self_operated"
);
const generalContractorCompany = computed(
  () => projectProfile.value?.generalContractorCompany ?? null
);

const activeTab = ref<"settlements" | "payments">("settlements");
let overviewRequestSeq = 0;

const projectSelectOptions = computed(() =>
  projects.value.map((project) => ({
    value: project.id,
    label: `${project.code ?? ""} ${project.name}`.trim()
  }))
);

const disableFutureDate = computed(() => ({
  after: todayBeijingDate()
}));

const isOperatingLedgerEnabled = computed(() =>
  !loadError.value && Boolean(overview.value?.operatingLedgerEffectiveDate)
);

const canRecordSettlement = computed(
  () =>
    Boolean(selectedProjectId.value) &&
    Boolean(overview.value?.actions.canRecordSettlement) &&
    isOperatingLedgerEnabled.value
);

const canRecordPayment = computed(
  () =>
    Boolean(selectedProjectId.value) &&
    Boolean(overview.value?.actions.canRecordPayment) &&
    isOperatingLedgerEnabled.value
);

function parseYuanToMicroUnits(value: string | null | undefined): bigint | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) return null;
  const [, rawSign, rawWhole, rawFrac = ""] = match;
  const whole = BigInt(rawWhole);
  const frac = BigInt(rawFrac.padEnd(4, "0").slice(0, 4));
  const magnitude = whole * 10_000n + frac;
  return rawSign === "-" && magnitude !== 0n ? -magnitude : magnitude;
}

function absYuanText(value: string | null | undefined): string {
  if (!value) return "0.00";
  const trimmed = value.trim();
  return trimmed.startsWith("-") ? trimmed.slice(1) : trimmed;
}

function isNegativeYuan(value: string | null | undefined): boolean {
  const micro = parseYuanToMicroUnits(value);
  return micro !== null && micro < 0n;
}

const settlementControlCard = computed(() => {
  const summary = overview.value?.summary;
  if (!summary) return null;
  const isOver = summary.isOverSettled;
  const varianceAbs = formatYuanDisplay(absYuanText(summary.settlementVarianceYuan));
  return {
    ownerTotal: formatYuanDisplay(summary.ownerSettledTotalYuan),
    downstreamTotal: formatYuanDisplay(summary.downstreamTotalSettledYuan),
    downstreamBreakdown: isSelfOperated.value
      ? `表内下游合同合计 ${formatYuanDisplay(summary.downstreamInBookSettledYuan)}`
      : `含表内 ${formatYuanDisplay(summary.downstreamInBookSettledYuan)} + 表外 ${formatYuanDisplay(summary.downstreamOffBookSettledYuan)}`,
    isOver,
    badgeTheme: isOver ? ("danger" as const) : ("success" as const),
    badgeVariant: isOver ? ("dark" as const) : ("light" as const),
    badgeText: isOver ? `已超结 ${varianceAbs}` : `未超结 · 结余 ${varianceAbs}`
  };
});

const paymentControlCard = computed(() => {
  const summary = overview.value?.summary;
  if (!summary) return null;
  const isOver = summary.isOverPaid;
  const varianceAbs = formatYuanDisplay(absYuanText(summary.paymentVarianceYuan));
  const nonContractPaidYuan = summary.downstreamNonContractPaidYuan ?? "0.0000";
  return {
    ownerTotal: formatYuanDisplay(summary.ownerPaidTotalYuan),
    downstreamTotal: formatYuanDisplay(summary.downstreamTotalPaidYuan),
    downstreamBreakdown: isSelfOperated.value
      ? `含表内合同 ${formatYuanDisplay(summary.downstreamInBookPaidYuan)} + 非合同费用 ${formatYuanDisplay(nonContractPaidYuan)}`
      : `含表内合同 ${formatYuanDisplay(summary.downstreamInBookPaidYuan)} + 表外合同 ${formatYuanDisplay(summary.downstreamOffBookPaidYuan)} + 非合同费用 ${formatYuanDisplay(nonContractPaidYuan)}`,
    isOver,
    badgeTheme: isOver ? ("danger" as const) : ("success" as const),
    badgeVariant: isOver ? ("dark" as const) : ("light" as const),
    badgeText: isOver ? `已超付 ${varianceAbs}` : `未超付 · 结余 ${varianceAbs}`
  };
});

const receivableProgressCard = computed(() => {
  const summary = overview.value?.summary;
  if (!summary) return null;
  const settledMicro = parseYuanToMicroUnits(summary.ownerSettledTotalYuan) ?? 0n;
  const paidMicro = parseYuanToMicroUnits(summary.ownerPaidTotalYuan) ?? 0n;
  const receivableMicro = parseYuanToMicroUnits(summary.ownerReceivableYuan) ?? 0n;
  const isPrepaid = receivableMicro < 0n;

  let collectionRateText = "暂无结算";
  let collectionRateTheme: "success" | "primary" | "warning" | "default" = "default";
  if (settledMicro > 0n) {
    const isNegative = paidMicro < 0n;
    const absPaid = isNegative ? -paidMicro : paidMicro;
    const absTenths = (absPaid * 1000n + settledMicro / 2n) / settledMicro;
    const sign = isNegative && absTenths > 0n ? "-" : "";
    const whole = absTenths / 10n;
    const dec = absTenths % 10n;
    const signedTenths = isNegative ? -absTenths : absTenths;
    collectionRateText = `已回款 ${sign}${whole.toString()}.${dec.toString()}%`;
    collectionRateTheme =
      signedTenths >= 1000n ? "success" : signedTenths > 0n ? "primary" : "warning";
  } else if (paidMicro > 0n) {
    collectionRateText = "已预收款";
    collectionRateTheme = "primary";
  }

  return {
    isPrepaid,
    balanceLabel: isPrepaid ? "业主预付/超付" : "业主未付余额",
    balanceValue: formatYuanDisplay(absYuanText(summary.ownerReceivableYuan)),
    formulaText: `业主累计结算 ${formatYuanDisplay(summary.ownerSettledTotalYuan)} − 业主累计付款 ${formatYuanDisplay(summary.ownerPaidTotalYuan)}`,
    collectionRateText,
    collectionRateTheme
  };
});

const settlements = computed<OwnerSettlementLedgerItem[]>(
  () => overview.value?.settlements ?? []
);

const payments = computed<OwnerPaymentLedgerItem[]>(
  () => overview.value?.payments ?? []
);

const settlementColumns: PrimaryTableCol<OwnerSettlementLedgerItem>[] = [
  { colKey: "periodLabel", title: "期次/说明", width: 180, ellipsis: true },
  { colKey: "settledAt", title: "结算日期", width: 148 },
  { colKey: "ownerName", title: "业主名称", width: 180, ellipsis: true },
  { colKey: "amountYuan", title: "结算金额", width: 156, align: "right" },
  { colKey: "voucher", title: "凭证附件", width: 200 },
  { colKey: "recordedByName", title: "登记人", width: 96, ellipsis: true },
  { colKey: "recordedAt", title: "登记时间", width: 152 }
];

const paymentColumns: PrimaryTableCol<OwnerPaymentLedgerItem>[] = [
  { colKey: "periodLabel", title: "期次/说明", width: 180, ellipsis: true },
  { colKey: "paidAt", title: "付款日期", width: 148 },
  { colKey: "ownerName", title: "付款业主", width: 180, ellipsis: true },
  { colKey: "amountYuan", title: "实付金额", width: 156, align: "right" },
  { colKey: "voucher", title: "凭证附件", width: 200 },
  { colKey: "recordedByName", title: "登记人", width: 96, ellipsis: true },
  { colKey: "recordedAt", title: "登记时间", width: 152 }
];

function mobileSettlementFacts(row: OwnerSettlementLedgerItem): JgMobileRecordFact[] {
  return [
    { key: "ownerName", label: "业主名称", value: row.ownerName || "—", fullWidth: true },
    { key: "settledAt", label: "结算日期", value: formatBeijingDate(row.settledAt), mono: true },
    { key: "recordedBy", label: "登记人", value: row.recordedByName || "—" },
    ...(row.remark ? [{ key: "remark", label: "说明", value: row.remark, fullWidth: true }] : []),
    { key: "recordedAt", label: "登记时间", value: formatBeijingDateTime(row.recordedAt), mono: true, fullWidth: true }
  ];
}

function mobilePaymentFacts(row: OwnerPaymentLedgerItem): JgMobileRecordFact[] {
  return [
    { key: "ownerName", label: "付款业主", value: row.ownerName || "—", fullWidth: true },
    { key: "paidAt", label: "付款日期", value: formatBeijingDate(row.paidAt), mono: true },
    { key: "recordedBy", label: "登记人", value: row.recordedByName || "—" },
    ...(row.remark ? [{ key: "remark", label: "说明", value: row.remark, fullWidth: true }] : []),
    { key: "recordedAt", label: "登记时间", value: formatBeijingDateTime(row.recordedAt), mono: true, fullWidth: true }
  ];
}

function isPermissionApiError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "status" in error) {
    return (error as { status?: unknown }).status === 403;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1-Step Dialog: Record Owner Settlement
// ---------------------------------------------------------------------------
const settlementDialogVisible = ref(false);
const settlementSubmitting = ref(false);
const settlementFileBusy = ref(false);
const settlementError = ref("");
const settlementVoucherItems = ref<JgUploaderFileItem[]>([]);
const settlementForm = reactive({
  ownerName: "",
  periodLabel: "",
  settledAt: "",
  amountYuan: "",
  remark: "",
  confirmationPassword: ""
});
const settlementUploadedVoucher = ref<{
  projectId: string;
  voucherFileId: string;
  idempotencyKey: string;
} | null>(null);

function discardSettlementUploadedVoucher() {
  const staleId = settlementUploadedVoucher.value?.voucherFileId;
  settlementUploadedVoucher.value = null;
  settlementVoucherItems.value = [];
  if (staleId) {
    void discardUnlinkedPrivateFileWithCapability(staleId);
  }
}

function openSettlementDialog() {
  discardSettlementUploadedVoucher();
  settlementError.value = "";
  settlementForm.ownerName = overview.value?.defaultOwnerName ?? "";
  settlementForm.periodLabel = "";
  settlementForm.settledAt = todayBeijingDate();
  settlementForm.amountYuan = "";
  settlementForm.remark = "";
  settlementForm.confirmationPassword = "";
  settlementDialogVisible.value = true;
}

function closeSettlementDialog() {
  discardSettlementUploadedVoucher();
  settlementDialogVisible.value = false;
  settlementError.value = "";
  settlementForm.confirmationPassword = "";
}

async function handleSettlementVoucherDirectUpload(
  file: File,
  options: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  const projectId = selectedProjectId.value;
  if (!projectId) {
    throw new Error("请先选择项目");
  }
  settlementFileBusy.value = true;
  settlementError.value = "";
  try {
    const uploaded = await uploadOwnerSettlementFileWithCapability(
      projectId,
      file,
      options.idempotencyKey
    );
    settlementUploadedVoucher.value = {
      projectId,
      voucherFileId: uploaded.id,
      idempotencyKey: options.idempotencyKey
    };
    return {
      fileId: uploaded.id,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } finally {
    settlementFileBusy.value = false;
  }
}

function handleSettlementVoucherRemoved() {
  settlementUploadedVoucher.value = null;
}

async function uploadOwnerSettlementFileWithCapability(
  projectId: string,
  file: File,
  idempotencyKey: string
) {
  const latest = await fetchOwnerSettlementPayments(projectId);
  const operationAllowed = latest.actions.canRecordSettlement;
  if (!operationAllowed) {
    throw new Error("当前岗位不能上传该项目的业主结算凭证");
  }
  return uploadProjectOwnerSettlementFile(projectId, file, idempotencyKey);
}

async function recordOwnerSettlementWithCapability(
  projectId: string,
  body: RecordProjectOwnerSettlementPayload
) {
  const latest = await fetchOwnerSettlementPayments(projectId);
  const operationAllowed = latest.actions.canRecordSettlement;
  if (!operationAllowed) {
    throw new Error("当前岗位不能登记该项目的业主结算");
  }
  return recordProjectOwnerSettlement(projectId, body);
}

async function submitSettlement() {
  if (settlementSubmitting.value) return;
  if (!overview.value?.actions.canRecordSettlement) return;
  const projectId = selectedProjectId.value;
  if (!projectId) {
    settlementError.value = "请先选择项目。";
    return;
  }

  settlementError.value = "";
  const ownerName = settlementForm.ownerName.trim();
  const periodLabel = settlementForm.periodLabel.trim();
  const settledAt = settlementForm.settledAt.trim();
  const remark = settlementForm.remark.trim();
  const password = settlementForm.confirmationPassword;

  if (!ownerName) {
    settlementError.value = "请填写业主名称。";
    return;
  }
  if (!settledAt) {
    settlementError.value = "请选择结算日期。";
    return;
  }
  if (settledAt > todayBeijingDate()) {
    settlementError.value = "结算日期不能晚于今天。";
    return;
  }

  let normalizedAmount: string | null = null;
  try {
    normalizedAmount = normalizeBusinessAmount(settlementForm.amountYuan.trim(), {
      allowNegative: true
    });
  } catch (error) {
    settlementError.value = formatUnknownApiError(error, "结算金额格式不正确。");
    return;
  }
  if (!normalizedAmount || normalizedAmount === "0.0000") {
    settlementError.value = "请填写非零结算金额（支持负数冲减原结算）。";
    return;
  }
  if (
    normalizedAmount.startsWith("-") &&
    overview.value &&
    !overview.value.actions.canReverseSettlement
  ) {
    settlementError.value = "当前账号没有负数冲减结算权限。";
    return;
  }
  const uploadedVoucher =
    settlementUploadedVoucher.value &&
    settlementUploadedVoucher.value.projectId === projectId
      ? settlementUploadedVoucher.value
      : null;
  if (!uploadedVoucher) {
    settlementError.value = "请上传业主结算凭证（PDF 或图片）。";
    return;
  }
  if (!password) {
    settlementError.value = "请输入本人当前登录密码以确认入账。";
    return;
  }

  settlementSubmitting.value = true;
  try {
    await recordOwnerSettlementWithCapability(projectId, {
      ownerName,
      settledAt,
      amountYuan: normalizedAmount,
      ...(periodLabel ? { periodLabel } : {}),
      ...(remark ? { remark } : {}),
      voucherFileId: uploadedVoucher.voucherFileId,
      confirmationPassword: password,
      idempotencyKey: uploadedVoucher.idempotencyKey
    });

    settlementVoucherItems.value = [];
    settlementUploadedVoucher.value = null;
    settlementForm.confirmationPassword = "";
    settlementDialogVisible.value = false;
    activeTab.value = "settlements";
    successMessage.value = "已登记并计入项目经营账";
    toastSuccess("已登记并计入项目经营账");
    await loadOverview(projectId);
  } catch (error) {
    settlementError.value = formatUnknownApiError(error, "登记业主结算失败");
  } finally {
    settlementSubmitting.value = false;
  }
}

// ---------------------------------------------------------------------------
// 1-Step Dialog: Record Owner Payment
// ---------------------------------------------------------------------------
const paymentDialogVisible = ref(false);
const paymentSubmitting = ref(false);
const paymentFileBusy = ref(false);
const paymentError = ref("");
const paymentVoucherItems = ref<JgUploaderFileItem[]>([]);
const paymentForm = reactive({
  ownerName: "",
  periodLabel: "",
  paidAt: "",
  amountYuan: "",
  remark: "",
  evidenceReference: "",
  fundOpeningTreatment: "post_opening_add" as FundReceiptOpeningTreatment,
  confirmationPassword: ""
});
const ownerDirectCompanyIdRef = computed(
  () => generalContractorCompany.value?.companyEntityId ?? ""
);
const ownerDirectPaidAtRef = computed(() => paymentForm.paidAt);
const ownerDirectOpeningTreatmentRef = computed({
  get: () => paymentForm.fundOpeningTreatment,
  set: (value: FundReceiptOpeningTreatment) => {
    paymentForm.fundOpeningTreatment = value;
  }
});
const ownerDirectLinkageActive = computed(
  () => paymentDialogVisible.value && isSelfOperated.value
);
const ownerDirectCanFetchContext = computed(
  () => isSelfOperated.value && Boolean(overview.value?.actions.canRecordPayment)
);
const ownerDirectLinkageMode = computed(() => "owner_direct" as const);
const ownerDirectFundLinkage = useUpwardRemittanceFundLinkage({
  companyEntityId: ownerDirectCompanyIdRef,
  occurredAt: ownerDirectPaidAtRef,
  openingTreatment: ownerDirectOpeningTreatmentRef,
  active: ownerDirectLinkageActive,
  canFetchContext: ownerDirectCanFetchContext,
  mode: ownerDirectLinkageMode
});
const paymentUploadedVoucher = ref<{
  projectId: string;
  voucherFileId: string;
  idempotencyKey: string;
} | null>(null);

function discardPaymentUploadedVoucher() {
  const staleId = paymentUploadedVoucher.value?.voucherFileId;
  paymentUploadedVoucher.value = null;
  paymentVoucherItems.value = [];
  if (staleId) {
    void discardUnlinkedPrivateFileWithCapability(staleId);
  }
}

function openPaymentDialog() {
  discardPaymentUploadedVoucher();
  paymentError.value = "";
  paymentForm.ownerName = overview.value?.defaultOwnerName ?? "";
  paymentForm.periodLabel = "";
  paymentForm.paidAt = todayBeijingDate();
  paymentForm.amountYuan = "";
  paymentForm.remark = "";
  paymentForm.evidenceReference = "";
  paymentForm.fundOpeningTreatment = "post_opening_add";
  paymentForm.confirmationPassword = "";
  paymentDialogVisible.value = true;
}

function closePaymentDialog() {
  discardPaymentUploadedVoucher();
  paymentDialogVisible.value = false;
  paymentError.value = "";
  paymentForm.confirmationPassword = "";
}

async function handlePaymentVoucherDirectUpload(
  file: File,
  options: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  const projectId = selectedProjectId.value;
  if (!projectId) {
    throw new Error("请先选择项目");
  }
  paymentFileBusy.value = true;
  paymentError.value = "";
  try {
    const uploaded = await uploadOwnerPaymentVoucherWithCapability(
      projectId,
      file,
      options.idempotencyKey
    );
    paymentUploadedVoucher.value = {
      projectId,
      voucherFileId: uploaded.id,
      idempotencyKey: options.idempotencyKey
    };
    return {
      fileId: uploaded.id,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size
    };
  } finally {
    paymentFileBusy.value = false;
  }
}

function handlePaymentVoucherRemoved() {
  paymentUploadedVoucher.value = null;
}

onBeforeUnmount(() => {
  discardSettlementUploadedVoucher();
  discardPaymentUploadedVoucher();
});

function normalizePositivePaymentYuan(raw: string): string | null {
  const cleaned = raw.replace(/,/gu, "").trim();
  if (!POSITIVE_YUAN_2DP_PATTERN.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
  if (cents <= 0n) return null;
  return `${BigInt(whole).toString()}.${frac.padEnd(2, "0")}`;
}

async function uploadOwnerPaymentVoucherWithCapability(
  projectId: string,
  file: File,
  idempotencyKey: string
) {
  const latest = await fetchOwnerSettlementPayments(projectId);
  const operationAllowed = latest.actions.canRecordPayment;
  if (!operationAllowed) {
    throw new Error("当前岗位不能上传该项目的业主付款凭证");
  }
  return uploadOwnerPaymentVoucher(projectId, file, idempotencyKey);
}

async function recordOwnerPaymentWithCapability(
  projectId: string,
  body: RecordOwnerPaymentPayload
) {
  const latest = await fetchOwnerSettlementPayments(projectId);
  const operationAllowed = latest.actions.canRecordPayment;
  if (!operationAllowed) {
    throw new Error("当前岗位不能登记该项目的业主付款");
  }
  return recordOwnerPaymentEntry(projectId, body);
}

async function submitPayment() {
  if (paymentSubmitting.value) return;
  if (!overview.value?.actions.canRecordPayment) return;
  const projectId = selectedProjectId.value;
  if (!projectId) {
    paymentError.value = "请先选择项目。";
    return;
  }

  paymentError.value = "";
  const ownerName = paymentForm.ownerName.trim();
  const periodLabel = paymentForm.periodLabel.trim();
  const paidAt = paymentForm.paidAt.trim();
  const remark = paymentForm.remark.trim();
  const password = paymentForm.confirmationPassword;

  if (!ownerName) {
    paymentError.value = "请填写付款业主名称。";
    return;
  }
  if (!paidAt) {
    paymentError.value = "请选择付款日期。";
    return;
  }
  if (paidAt > todayBeijingDate()) {
    paymentError.value = "付款日期不能晚于今天。";
    return;
  }

  const normalizedAmount = normalizePositivePaymentYuan(paymentForm.amountYuan);
  if (!normalizedAmount) {
    paymentError.value = "请填写大于 0 的实付金额（最多保留两位小数）。";
    return;
  }
  const uploadedVoucher =
    paymentUploadedVoucher.value &&
    paymentUploadedVoucher.value.projectId === projectId
      ? paymentUploadedVoucher.value
      : null;
  if (!uploadedVoucher) {
    paymentError.value = "请上传到账凭证（PDF 或图片）。";
    return;
  }
  const evidenceReference = paymentForm.evidenceReference.trim();
  if (isSelfOperated.value) {
    if (!ownerDirectFundLinkage.canSubmit.value) {
      paymentError.value =
        ownerDirectFundLinkage.blockingReason.value ||
        "请先核对我方总包收款公司资金账户期初及到账口径。";
      return;
    }
    if (!evidenceReference) {
      paymentError.value = "请填写实际到账核对文字依据（如银行回单号或网银流水摘要）。";
      return;
    }
  }
  if (!password) {
    paymentError.value = "请输入本人当前登录密码以确认入账。";
    return;
  }

  paymentSubmitting.value = true;
  try {
    await recordOwnerPaymentWithCapability(projectId, {
      ownerName,
      paidAt,
      amountYuan: normalizedAmount,
      ...(periodLabel ? { periodLabel } : {}),
      ...(remark ? { remark } : {}),
      voucherFileId: uploadedVoucher.voucherFileId,
      ...(isSelfOperated.value
        ? {
            evidenceReference,
            fundOpeningTreatment: paymentForm.fundOpeningTreatment
          }
        : {}),
      confirmationPassword: password,
      idempotencyKey: uploadedVoucher.idempotencyKey
    });

    paymentVoucherItems.value = [];
    paymentUploadedVoucher.value = null;
    paymentForm.evidenceReference = "";
    paymentForm.confirmationPassword = "";
    paymentDialogVisible.value = false;
    activeTab.value = "payments";
    if (isSelfOperated.value) {
      await ownerDirectFundLinkage.refreshContext();
      const msg =
        paymentForm.fundOpeningTreatment === "included_in_opening"
          ? "业主直接付款历史到账已登记并计入项目经营账（已含当前核对余额）"
          : "业主直接付款已登记入账，我方总包公司资金账户余额已同步增加";
      successMessage.value = msg;
      toastSuccess(msg);
    } else {
      successMessage.value = "已登记并计入项目经营账";
      toastSuccess("已登记并计入项目经营账");
    }
    await loadOverview(projectId);
  } catch (error) {
    paymentError.value = formatUnknownApiError(error, "登记业主付款失败");
  } finally {
    paymentSubmitting.value = false;
  }
}

// ---------------------------------------------------------------------------
// Voucher Preview & Download
// ---------------------------------------------------------------------------
async function downloadOwnerVoucherWithCapability(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload,
  delivery?: "preview-blob"
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) {
    throw new Error("当前账号无权查看或下载该凭证文件");
  }
  return downloadPrivateFileByTicket(fileId, body, delivery);
}

async function openVoucherFile(
  fileId: string,
  mode: "preview" | "download",
  label: string
) {
  if (voucherBusyId.value) return;
  voucherActionError.value = "";
  voucherBusyId.value = `${fileId}:${mode}`;
  try {
    if (mode === "preview") {
      const result = await downloadOwnerVoucherWithCapability(
        fileId,
        { accessMode: "preview", downloadReason: `${label}凭证在线预览` },
        "preview-blob"
      );
      if (result) {
        openBlobInNewTab(result.blob, { fileName: result.fileName });
      }
    } else {
      await downloadOwnerVoucherWithCapability(fileId, {
        accessMode: "download",
        downloadReason: `${label}凭证下载`
      });
    }
  } catch (error) {
    voucherActionError.value = formatUnknownApiError(
      error,
      mode === "preview" ? "凭证预览失败" : "凭证下载失败"
    );
  } finally {
    voucherBusyId.value = "";
  }
}

// ---------------------------------------------------------------------------
// Project Selection & Overview Loading
// ---------------------------------------------------------------------------
async function loadOverview(projectId = selectedProjectId.value) {
  if (!projectId) {
    overview.value = null;
    projectProfile.value = null;
    return;
  }
  const requestId = ++overviewRequestSeq;
  loadingOverview.value = true;
  loadError.value = "";
  loadErrorIsPermission.value = false;
  voucherActionError.value = "";
  try {
    const [data, profile] = await Promise.all([
      fetchOwnerSettlementPayments(projectId),
      fetchProjectOperatingProfile(projectId).catch(() => null)
    ]);
    if (requestId !== overviewRequestSeq) return;
    overview.value = data;
    projectProfile.value = profile;
  } catch (error) {
    if (requestId !== overviewRequestSeq) return;
    overview.value = null;
    projectProfile.value = null;
    loadErrorIsPermission.value = isPermissionApiError(error);
    loadError.value = loadErrorIsPermission.value
      ? formatUnknownApiError(error, "当前账号无权查看该项目的业主结算与收款")
      : formatUnknownApiError(error, "加载业主结算与收款失败");
  } finally {
    if (requestId === overviewRequestSeq) {
      loadingOverview.value = false;
    }
  }
}

function syncProjectQuery(projectId: string) {
  if (!projectId) return;
  const current = readSingleRouteQuery(route.query, "projectId");
  if (current === projectId) return;
  void router.replace({
    path: route.path,
    query: { ...route.query, projectId },
    hash: route.hash
  });
}

async function handleProjectChange(value: unknown) {
  const nextId = typeof value === "string" ? value.trim() : "";
  selectedProjectId.value = nextId;
  successMessage.value = "";
  syncProjectQuery(nextId);
  await loadOverview(nextId);
}

async function loadProjects() {
  loadingProjects.value = true;
  loadError.value = "";
  loadErrorIsPermission.value = false;
  try {
    const list = await fetchProjects();
    projects.value = list;
    const requestedProjectId = readSingleRouteQuery(route.query, "projectId");
    const matched = list.find((item) => item.id === requestedProjectId);
    const nextProjectId = matched?.id ?? list[0]?.id ?? "";
    selectedProjectId.value = nextProjectId;
    if (nextProjectId) {
      syncProjectQuery(nextProjectId);
      await loadOverview(nextProjectId);
    } else {
      overview.value = null;
    }
  } catch (error) {
    overview.value = null;
    loadErrorIsPermission.value = isPermissionApiError(error);
    loadError.value = loadErrorIsPermission.value
      ? formatUnknownApiError(error, "当前账号无权查看项目列表")
      : formatUnknownApiError(error, "加载项目列表失败");
  } finally {
    loadingProjects.value = false;
  }
}

watch(
  () => readSingleRouteQuery(route.query, "projectId"),
  (nextProjectId) => {
    if (!nextProjectId || nextProjectId === selectedProjectId.value) return;
    if (projects.value.length > 0 && !projects.value.some((p) => p.id === nextProjectId)) {
      return;
    }
    selectedProjectId.value = nextProjectId;
    successMessage.value = "";
    void loadOverview(nextProjectId);
  }
);

watch(
  [focusRecordId, settlements, payments],
  ([targetId, settlementRows, paymentRows]) => {
    if (!targetId) return;
    if (settlementRows.some((row) => row.id === targetId)) {
      activeTab.value = "settlements";
      void nextTick(() => {
        scrollDeepLinkTargetIntoView(targetId);
      });
      return;
    }
    if (paymentRows.some((row) => row.id === targetId)) {
      activeTab.value = "payments";
      void nextTick(() => {
        scrollDeepLinkTargetIntoView(targetId);
      });
    }
  },
  { immediate: true }
);

onMounted(() => {
  void loadProjects();
});

defineExpose({
  projects,
  selectedProjectId,
  overview,
  projectProfile,
  isSelfOperated,
  generalContractorCompany,
  ownerDirectFundLinkage,
  loadingProjects,
  loadingOverview,
  loadError,
  successMessage,
  voucherActionError,
  activeTab,
  settlementControlCard,
  paymentControlCard,
  receivableProgressCard,
  canRecordSettlement,
  canRecordPayment,
  settlementDialogVisible,
  settlementForm,
  settlementError,
  settlementSubmitting,
  paymentDialogVisible,
  paymentForm,
  paymentError,
  paymentSubmitting,
  loadProjects,
  loadOverview,
  handleProjectChange,
  openSettlementDialog,
  closeSettlementDialog,
  handleSettlementVoucherDirectUpload,
  submitSettlement,
  openPaymentDialog,
  closePaymentDialog,
  handlePaymentVoucherDirectUpload,
  submitPayment,
  openVoucherFile
});
</script>

<template>
  <section class="owner-ledger-page jg-responsive-ledger">
    <JgPageHeader
      title="业主结算与收款"
      subtitle="按期登记业主结算与实际付款，实时对照下游合同结算与实付，一眼看清是否超结、超付。"
    >
      <template #actions>
        <JgBusinessRecordLink
          v-if="selectedProjectId && canViewProjectOverview"
          :to="{ path: '/项目经营', query: { projectId: selectedProjectId } }"
          appearance="button-outline"
          label="查看项目经营"
        />
        <t-button
          v-if="overview?.actions.canRecordSettlement && selectedProjectId"
          theme="primary"
          size="medium"
          :disabled="!isOperatingLedgerEnabled"
          @click="openSettlementDialog"
        >
          登记业主结算
        </t-button>
        <t-button
          v-if="overview?.actions.canRecordPayment && selectedProjectId"
          theme="primary"
          variant="outline"
          size="medium"
          :disabled="!isOperatingLedgerEnabled"
          @click="openPaymentDialog"
        >
          {{ isSelfOperated ? "登记业主直接收款" : "登记业主付款" }}
        </t-button>
      </template>
    </JgPageHeader>

    <section
      class="owner-ledger-toolbar jg-surface-panel"
      aria-label="项目切换"
    >
      <div class="owner-ledger-toolbar__project">
        <span class="owner-ledger-toolbar__label">当前项目</span>
        <t-select
          v-model="selectedProjectId"
          class="owner-ledger-toolbar__select"
          filterable
          :loading="loadingProjects"
          :disabled="loadingProjects || projects.length === 0"
          :options="projectSelectOptions"
          placeholder="请选择项目"
          @change="handleProjectChange"
        />
        <t-tag
          v-if="isSelfOperated"
          size="small"
          variant="light"
          theme="primary"
        >
          我方自营总包 · {{ generalContractorCompany?.name || "总包公司" }}
        </t-tag>
        <t-tag
          v-if="overview?.operatingLedgerEffectiveDate"
          size="small"
          variant="light"
          theme="default"
        >
          经营账启用日：{{ overview.operatingLedgerEffectiveDate }}
        </t-tag>
        <t-tag
          v-else-if="overview && !loadError && !overview.operatingLedgerEffectiveDate"
          size="small"
          variant="light"
          theme="warning"
        >
          尚未启用经营账
        </t-tag>
      </div>
      <div
        v-if="overview?.defaultOwnerName"
        class="owner-ledger-toolbar__owner"
      >
        <span>默认业主：</span>
        <strong>{{ overview.defaultOwnerName }}</strong>
      </div>
    </section>

    <t-alert
      v-if="successMessage"
      theme="success"
      :message="successMessage"
      close
      @close="successMessage = ''"
    />

    <t-alert
      v-if="overview && !loadError && !isOperatingLedgerEnabled"
      theme="warning"
      message="该项目尚未启用项目经营账，请先在「项目经营 → 项目设置」启用项目经营账后再登记业主结算与付款。"
    />

    <t-alert
      v-if="voucherActionError"
      theme="error"
      :message="voucherActionError"
      close
      @close="voucherActionError = ''"
    />

    <JgResultState
      v-if="loadError || (loadingOverview && !overview) || (!loadingProjects && projects.length === 0)"
      :loading="loadingOverview && !overview"
      :has-results="Boolean(overview)"
      :error="loadErrorIsPermission ? '' : loadError"
      :permission-reason="loadErrorIsPermission ? loadError : ''"
      empty-title="暂无可查看的项目"
      empty-description="当前账号下暂无已分配项目，请联系项目负责人或综合部。"
      @retry="loadOverview"
    />

    <template v-if="overview && !loadError">
      <section
        class="owner-control-grid"
        aria-label="项目经营控制对照"
      >
        <t-card
          v-if="settlementControlCard"
          :bordered="true"
          :class="[
            'owner-control-card',
            { 'owner-control-card--alert': settlementControlCard.isOver }
          ]"
        >
          <div class="owner-control-card__head">
            <h2>结算经营控制</h2>
            <t-tag
              size="small"
              :theme="settlementControlCard.badgeTheme"
              :variant="settlementControlCard.badgeVariant"
            >
              {{ settlementControlCard.badgeText }}
            </t-tag>
          </div>
          <p class="owner-control-card__subtitle">
            业主累计结算与下游累计结算对比
          </p>
          <dl class="owner-control-card__metrics">
            <div class="owner-control-card__metric-row">
              <dt>业主累计结算</dt>
              <dd class="owner-control-card__hero jg-money">
                {{ settlementControlCard.ownerTotal }}
              </dd>
            </div>
            <div class="owner-control-card__metric-row">
              <dt>下游累计结算</dt>
              <dd
                class="owner-control-card__secondary jg-money"
                :class="{ 'jg-money--risk': settlementControlCard.isOver }"
              >
                {{ settlementControlCard.downstreamTotal }}
              </dd>
            </div>
          </dl>
          <p class="owner-control-card__breakdown jg-money">
            {{ settlementControlCard.downstreamBreakdown }}
          </p>
        </t-card>

        <t-card
          v-if="paymentControlCard"
          :bordered="true"
          :class="[
            'owner-control-card',
            { 'owner-control-card--alert': paymentControlCard.isOver }
          ]"
        >
          <div class="owner-control-card__head">
            <h2>付款经营控制</h2>
            <t-tag
              size="small"
              :theme="paymentControlCard.badgeTheme"
              :variant="paymentControlCard.badgeVariant"
            >
              {{ paymentControlCard.badgeText }}
            </t-tag>
          </div>
          <p class="owner-control-card__subtitle">
            业主累计付款与下游全周期累计实付对比
          </p>
          <dl class="owner-control-card__metrics">
            <div class="owner-control-card__metric-row">
              <dt>业主累计付款</dt>
              <dd class="owner-control-card__hero jg-money">
                {{ paymentControlCard.ownerTotal }}
              </dd>
            </div>
            <div class="owner-control-card__metric-row">
              <dt>下游累计实付</dt>
              <dd
                class="owner-control-card__secondary jg-money"
                :class="{ 'jg-money--risk': paymentControlCard.isOver }"
              >
                {{ paymentControlCard.downstreamTotal }}
              </dd>
            </div>
          </dl>
          <p class="owner-control-card__breakdown jg-money">
            {{ paymentControlCard.downstreamBreakdown }}
          </p>
        </t-card>

        <t-card
          v-if="receivableProgressCard"
          :bordered="true"
          class="owner-control-card"
        >
          <div class="owner-control-card__head">
            <h2>业主应收与回款进度</h2>
            <t-tag
              size="small"
              variant="light"
              :theme="receivableProgressCard.collectionRateTheme"
            >
              {{ receivableProgressCard.collectionRateText }}
            </t-tag>
          </div>
          <p class="owner-control-card__subtitle">
            业主累计结算 − 业主累计付款
          </p>
          <dl class="owner-control-card__metrics">
            <div class="owner-control-card__metric-row">
              <dt>{{ receivableProgressCard.balanceLabel }}</dt>
              <dd
                class="owner-control-card__hero jg-money"
                :class="receivableProgressCard.isPrepaid ? 'jg-money--inflow' : ''"
              >
                {{ receivableProgressCard.balanceValue }}
              </dd>
            </div>
          </dl>
          <p class="owner-control-card__breakdown jg-money">
            {{ receivableProgressCard.formulaText }}
          </p>
        </t-card>
      </section>

      <section class="jg-ledger-card owner-ledger-tables">
        <t-tabs v-model="activeTab">
          <t-tab-panel
            value="settlements"
            :label="`业主每期结算（${settlements.length} 条）`"
          >
            <div
              v-if="isCompact"
              class="owner-mobile-card-list"
            >
              <t-loading
                v-if="loadingOverview && !settlements.length"
                text="正在加载业主结算"
              />
              <template v-else-if="settlements.length">
                <JgMobileRecordCard
                  v-for="row in settlements"
                  :key="row.id"
                  :data-deep-link-id="row.id"
                  :data-deep-link-focus="focusRecordId === row.id ? 'true' : undefined"
                  :title="row.periodLabel || '业主结算'"
                  :amount="row.amountYuan"
                  amount-label="结算金额"
                  :amount-tone="isNegativeYuan(row.amountYuan) ? 'risk' : 'neutral'"
                  :facts="mobileSettlementFacts(row)"
                >
                  <template
                    v-if="focusRecordId === row.id || row.isHistorical || isNegativeYuan(row.amountYuan)"
                    #tags
                  >
                    <JgStatusTag
                      v-if="focusRecordId === row.id"
                      label="当前定位"
                      tone="primary"
                      size="small"
                      :dot="false"
                    />
                    <t-tag
                      v-if="row.isHistorical"
                      size="small"
                      variant="light"
                      theme="default"
                    >
                      历史期次
                    </t-tag>
                    <t-tag
                      v-if="isNegativeYuan(row.amountYuan)"
                      size="small"
                      variant="light"
                      theme="danger"
                    >
                      冲减
                    </t-tag>
                  </template>
                  <template
                    v-if="row.voucherFileId"
                    #actions
                  >
                    <t-button
                      size="small"
                      variant="outline"
                      theme="primary"
                      :loading="voucherBusyId === `${row.voucherFileId}:preview`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'preview', '业主结算')"
                    >
                      预览凭证
                    </t-button>
                    <t-button
                      size="small"
                      variant="outline"
                      theme="default"
                      :loading="voucherBusyId === `${row.voucherFileId}:download`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'download', '业主结算')"
                    >
                      下载凭证
                    </t-button>
                  </template>
                </JgMobileRecordCard>
              </template>
              <JgResultState
                v-else
                empty-title="暂无业主结算记录"
                empty-description="点击右上角「登记业主结算」即可按期补录或新增"
              />
            </div>
            <div
              v-show="!isCompact"
              class="jg-table-region jg-table-region--wide"
            >
              <JgLedgerTable
                :data="settlements"
              :columns="settlementColumns"
              row-key="id"
              :loading="loadingOverview"
              empty="暂无业主结算记录，点击右上角「登记业主结算」即可按期补录或新增"
              aria-label="业主每期结算台账"
            >
              <template #periodLabel="{ row }">
                <div
                  class="owner-ledger-cell-stack"
                  :data-deep-link-id="row.id"
                  :data-deep-link-focus="focusRecordId === row.id ? 'true' : undefined"
                >
                  <span>{{ row.periodLabel || "—" }}</span>
                  <JgStatusTag
                    v-if="focusRecordId === row.id"
                    label="当前定位"
                    tone="primary"
                    size="small"
                    :dot="false"
                  />
                  <small
                    v-if="row.remark"
                    class="owner-ledger-cell-remark"
                  >
                    {{ row.remark }}
                  </small>
                </div>
              </template>
              <template #settledAt="{ row }">
                <div class="owner-ledger-date-cell">
                  <span class="jg-money">{{ formatBeijingDate(row.settledAt) }}</span>
                  <t-tag
                    v-if="row.isHistorical"
                    size="small"
                    variant="light"
                    theme="default"
                  >
                    历史期次
                  </t-tag>
                </div>
              </template>
              <template #amountYuan="{ row }">
                <div class="owner-ledger-amount-cell">
                  <t-tag
                    v-if="isNegativeYuan(row.amountYuan)"
                    size="small"
                    variant="light"
                    theme="danger"
                  >
                    冲减
                  </t-tag>
                  <span
                    :class="
                      isNegativeYuan(row.amountYuan)
                        ? 'jg-money--risk'
                        : 'jg-money'
                    "
                  >
                    {{ formatYuanDisplay(row.amountYuan) }}
                  </span>
                </div>
              </template>
              <template #voucher="{ row }">
                <div
                  v-if="row.voucherFileId"
                  class="owner-ledger-voucher-cell"
                >
                  <span
                    class="owner-ledger-voucher-name"
                    :title="row.voucherFileName || '结算凭证'"
                  >
                    {{ row.voucherFileName || "结算凭证" }}
                  </span>
                  <div class="owner-ledger-voucher-actions">
                    <t-button
                      size="small"
                      variant="text"
                      theme="primary"
                      :loading="voucherBusyId === `${row.voucherFileId}:preview`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'preview', '业主结算')"
                    >
                      预览
                    </t-button>
                    <t-button
                      size="small"
                      variant="text"
                      theme="default"
                      :loading="voucherBusyId === `${row.voucherFileId}:download`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'download', '业主结算')"
                    >
                      下载
                    </t-button>
                  </div>
                </div>
                <span v-else>—</span>
              </template>
                <template #recordedAt="{ row }">
                  <span class="jg-money">{{ formatBeijingDateTime(row.recordedAt) }}</span>
                </template>
              </JgLedgerTable>
            </div>
          </t-tab-panel>

          <t-tab-panel
            value="payments"
            :label="`业主实际付款（${payments.length} 条）`"
          >
            <div
              v-if="isCompact"
              class="owner-mobile-card-list"
            >
              <t-loading
                v-if="loadingOverview && !payments.length"
                text="正在加载业主收款"
              />
              <template v-else-if="payments.length">
                <JgMobileRecordCard
                  v-for="row in payments"
                  :key="row.id"
                  :data-deep-link-id="row.id"
                  :data-deep-link-focus="focusRecordId === row.id ? 'true' : undefined"
                  :title="row.periodLabel || '业主付款'"
                  :status-label="row.status === 'pending_confirm' ? '待确认' : undefined"
                  :status-tone="row.status === 'pending_confirm' ? 'warning' : undefined"
                  :amount="row.amountYuan"
                  amount-label="实付金额"
                  amount-tone="inflow"
                  :facts="mobilePaymentFacts(row)"
                >
                  <template
                    v-if="focusRecordId === row.id || row.isHistorical"
                    #tags
                  >
                    <JgStatusTag
                      v-if="focusRecordId === row.id"
                      label="当前定位"
                      tone="primary"
                      size="small"
                      :dot="false"
                    />
                    <t-tag
                      v-if="row.isHistorical"
                      size="small"
                      variant="light"
                      theme="default"
                    >
                      历史期次
                    </t-tag>
                  </template>
                  <template
                    v-if="row.voucherFileId"
                    #actions
                  >
                    <t-button
                      size="small"
                      variant="outline"
                      theme="primary"
                      :loading="voucherBusyId === `${row.voucherFileId}:preview`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'preview', '业主付款')"
                    >
                      预览凭证
                    </t-button>
                    <t-button
                      size="small"
                      variant="outline"
                      theme="default"
                      :loading="voucherBusyId === `${row.voucherFileId}:download`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'download', '业主付款')"
                    >
                      下载凭证
                    </t-button>
                  </template>
                </JgMobileRecordCard>
              </template>
              <JgResultState
                v-else
                empty-title="暂无业主付款记录"
                empty-description="点击右上角「登记业主付款」即可按期补录或新增"
              />
            </div>
            <div
              v-show="!isCompact"
              class="jg-table-region jg-table-region--wide"
            >
              <JgLedgerTable
                :data="payments"
              :columns="paymentColumns"
              row-key="id"
              :loading="loadingOverview"
              empty="暂无业主付款记录，点击右上角「登记业主付款」即可按期补录或新增"
              aria-label="业主实际付款台账"
            >
              <template #periodLabel="{ row }">
                <div
                  class="owner-ledger-cell-stack"
                  :data-deep-link-id="row.id"
                  :data-deep-link-focus="focusRecordId === row.id ? 'true' : undefined"
                >
                  <span>{{ row.periodLabel || "—" }}</span>
                  <JgStatusTag
                    v-if="focusRecordId === row.id"
                    label="当前定位"
                    tone="primary"
                    size="small"
                    :dot="false"
                  />
                  <small
                    v-if="row.remark"
                    class="owner-ledger-cell-remark"
                  >
                    {{ row.remark }}
                  </small>
                </div>
              </template>
              <template #paidAt="{ row }">
                <div class="owner-ledger-date-cell">
                  <span class="jg-money">{{ formatBeijingDate(row.paidAt) }}</span>
                  <t-tag
                    v-if="row.isHistorical"
                    size="small"
                    variant="light"
                    theme="default"
                  >
                    历史期次
                  </t-tag>
                </div>
              </template>
              <template #amountYuan="{ row }">
                <div class="owner-ledger-amount-cell">
                  <t-tag
                    v-if="row.status === 'pending_confirm'"
                    size="small"
                    variant="light"
                    theme="warning"
                  >
                    待确认
                  </t-tag>
                  <span class="jg-money--inflow">
                    {{ formatYuanDisplay(row.amountYuan) }}
                  </span>
                </div>
              </template>
              <template #voucher="{ row }">
                <div
                  v-if="row.voucherFileId"
                  class="owner-ledger-voucher-cell"
                >
                  <span
                    class="owner-ledger-voucher-name"
                    :title="row.voucherFileName || '到账凭证'"
                  >
                    {{ row.voucherFileName || "到账凭证" }}
                  </span>
                  <div class="owner-ledger-voucher-actions">
                    <t-button
                      size="small"
                      variant="text"
                      theme="primary"
                      :loading="voucherBusyId === `${row.voucherFileId}:preview`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'preview', '业主付款')"
                    >
                      预览
                    </t-button>
                    <t-button
                      size="small"
                      variant="text"
                      theme="default"
                      :loading="voucherBusyId === `${row.voucherFileId}:download`"
                      :disabled="Boolean(voucherBusyId)"
                      @click="openVoucherFile(row.voucherFileId, 'download', '业主付款')"
                    >
                      下载
                    </t-button>
                  </div>
                </div>
                <span v-else>—</span>
              </template>
                <template #recordedAt="{ row }">
                  <span class="jg-money">{{ formatBeijingDateTime(row.recordedAt) }}</span>
                </template>
              </JgLedgerTable>
            </div>
          </t-tab-panel>
        </t-tabs>
      </section>
    </template>

    <t-dialog
      attach="body"
      v-if="overview?.actions.canRecordSettlement"
      v-model:visible="settlementDialogVisible"
      header="登记业主结算"
      width="min(640px, 94vw)"
      placement="center"
      :close-on-overlay-click="false"
      :close-btn="!settlementSubmitting"
      :close-on-esc-keydown="!settlementSubmitting"
      :confirm-btn="{
        content: '确认登记并入账',
        theme: 'primary',
        loading: settlementSubmitting,
        disabled: settlementSubmitting || settlementFileBusy
      }"
      :cancel-btn="{ content: '取消', disabled: settlementSubmitting }"
      @confirm="submitSettlement"
      @close="closeSettlementDialog"
    >
      <form
        class="owner-entry-form"
        @submit.prevent="submitSettlement"
      >
        <t-alert
          v-if="settlementError"
          theme="error"
          :message="settlementError"
        />

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            业主名称<span class="jg-required-mark">*</span>
          </span>
          <t-input
            v-model="settlementForm.ownerName"
            maxlength="200"
            placeholder="请输入业主单位名称"
            :disabled="settlementSubmitting"
          />
        </div>

        <div class="owner-entry-form__row">
          <div class="owner-entry-form__field">
            <span class="jg-field-label">期次/说明</span>
            <t-input
              v-model="settlementForm.periodLabel"
              maxlength="100"
              placeholder="例如：第5期进度款"
              :disabled="settlementSubmitting"
            />
          </div>

          <div class="owner-entry-form__field">
            <span class="jg-field-label">
              结算日期<span class="jg-required-mark">*</span>
            </span>
            <t-date-picker
              v-model="settlementForm.settledAt"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              :disable-date="disableFutureDate"
              placeholder="可选择历史日期"
              :disabled="settlementSubmitting"
            />
          </div>
        </div>

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            结算金额（元）<span class="jg-required-mark">*</span>
          </span>
          <JgMoneyInput
            v-model="settlementForm.amountYuan"
            unit="yuan"
            :max-decimals="4"
            :signed="true"
            required
            placeholder="请输入结算金额，支持负数冲减"
            :disabled="settlementSubmitting"
          />
          <small class="owner-entry-form__hint">
            支持负数冲减原结算；允许登记经营账启用日之前的历史期次，确认后直接计入项目经营账。
          </small>
        </div>

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            业主结算凭证<span class="jg-required-mark">*</span>
          </span>
          <JgFileUploader
            v-model="settlementVoucherItems"
            variant="dropzone"
            :max="1"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :max-bytes="PRIVATE_FILE_UPLOAD_MAX_BYTES"
            :disabled="settlementSubmitting || !selectedProjectId"
            :disabled-reason="!selectedProjectId ? '请先选择项目' : ''"
            :upload="handleSettlementVoucherDirectUpload"
            label="上传业主结算凭证"
            select-button-text="选择业主结算凭证"
            hint="支持 PDF、JPG、PNG、WEBP，支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
            preview-reason="业主结算凭证在线预览"
            download-reason="业主结算凭证下载"
            pdf-preview-mode="dialog"
            @remove="handleSettlementVoucherRemoved"
          />
        </div>

        <div class="owner-entry-form__field">
          <span class="jg-field-label">备注</span>
          <t-textarea
            v-model="settlementForm.remark"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="选填，可补充计价依据或冲减说明"
            :disabled="settlementSubmitting"
          />
        </div>

        <div class="owner-entry-form__password">
          <span class="jg-field-label">
            本人当前登录密码<span class="jg-required-mark">*</span>
          </span>
          <t-input
            v-model="settlementForm.confirmationPassword"
            type="password"
            autocomplete="current-password"
            placeholder="输入本人当前登录密码，一步确认入账"
            :disabled="settlementSubmitting"
          />
          <small class="owner-entry-form__hint">
            仅用于本次入账留痕核验，不会缓存在本地。
          </small>
        </div>
      </form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-if="overview?.actions.canRecordPayment"
      v-model:visible="paymentDialogVisible"
      :header="isSelfOperated ? '登记业主直接收款（入我方总包对公户）' : '登记业主付款'"
      width="min(640px, 94vw)"
      placement="center"
      :close-on-overlay-click="false"
      :close-btn="!paymentSubmitting"
      :close-on-esc-keydown="!paymentSubmitting"
      :confirm-btn="{
        content: '确认登记并入账',
        theme: 'primary',
        loading: paymentSubmitting,
        disabled: paymentSubmitting || paymentFileBusy || (isSelfOperated && !ownerDirectFundLinkage.canSubmit.value)
      }"
      :cancel-btn="{ content: '取消', disabled: paymentSubmitting }"
      @confirm="submitPayment"
      @close="closePaymentDialog"
    >
      <form
        class="owner-entry-form"
        @submit.prevent="submitPayment"
      >
        <t-alert
          v-if="paymentError"
          theme="error"
          :message="paymentError"
        />

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            付款业主<span class="jg-required-mark">*</span>
          </span>
          <t-input
            v-model="paymentForm.ownerName"
            maxlength="200"
            placeholder="请输入付款业主单位名称"
            :disabled="paymentSubmitting"
          />
        </div>

        <div class="owner-entry-form__row">
          <div class="owner-entry-form__field">
            <span class="jg-field-label">期次/说明</span>
            <t-input
              v-model="paymentForm.periodLabel"
              maxlength="100"
              placeholder="例如：第5期进度款到账"
              :disabled="paymentSubmitting"
            />
          </div>

          <div class="owner-entry-form__field">
            <span class="jg-field-label">
              付款日期<span class="jg-required-mark">*</span>
            </span>
            <t-date-picker
              v-model="paymentForm.paidAt"
              value-type="YYYY-MM-DD"
              format="YYYY-MM-DD"
              :disable-date="disableFutureDate"
              placeholder="可选择历史日期"
              :disabled="paymentSubmitting"
            />
          </div>
        </div>

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            实付金额（元）<span class="jg-required-mark">*</span>
          </span>
          <JgMoneyInput
            v-model="paymentForm.amountYuan"
            unit="yuan"
            :max-decimals="2"
            :signed="false"
            required
            placeholder="请输入实际到账金额"
            :disabled="paymentSubmitting"
          />
          <small class="owner-entry-form__hint">
            {{
              isSelfOperated
                ? "按业主直接付入我方总包公司对公账户的实际金额登记，确认后一步入账并联动资金账户；允许未结算先收预付款。"
                : "按业主实际到账金额登记；允许登记历史日期，确认后直接计入项目经营账。"
            }}
          </small>
        </div>

        <UpwardRemittanceFundLinkagePanel
          v-if="isSelfOperated"
          :company-entity-id="ownerDirectCompanyIdRef"
          :loading="ownerDirectFundLinkage.loading.value"
          :load-error="ownerDirectFundLinkage.loadError.value"
          :context="ownerDirectFundLinkage.companyContext.value"
          :opening-treatment="paymentForm.fundOpeningTreatment"
          :opening-treatment-options="ownerDirectFundLinkage.openingPolicy.openingTreatmentOptions.value"
          :post-opening-disabled-reason="ownerDirectFundLinkage.openingPolicy.postOpeningDisabledReason.value"
          :included-in-opening-disabled-reason="ownerDirectFundLinkage.openingPolicy.includedInOpeningDisabledReason.value"
          :same-day-reminder="ownerDirectFundLinkage.openingPolicy.sameDayReminder.value"
          :date-policy-error="ownerDirectFundLinkage.openingPolicy.datePolicyError.value"
          :evidence-reference="paymentForm.evidenceReference"
          :incoming-amount-yuan="paymentForm.amountYuan"
          receipt-mode="owner_direct"
          :show-password="false"
          :disabled="paymentSubmitting"
          @update:opening-treatment="paymentForm.fundOpeningTreatment = $event"
          @update:evidence-reference="paymentForm.evidenceReference = $event"
        />

        <div class="owner-entry-form__field">
          <span class="jg-field-label">
            到账凭证<span class="jg-required-mark">*</span>
          </span>
          <JgFileUploader
            v-model="paymentVoucherItems"
            variant="dropzone"
            :max="1"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            :max-bytes="PRIVATE_FILE_UPLOAD_MAX_BYTES"
            :disabled="paymentSubmitting || !selectedProjectId"
            :disabled-reason="!selectedProjectId ? '请先选择项目' : ''"
            :upload="handlePaymentVoucherDirectUpload"
            label="上传业主到账凭证"
            select-button-text="选择到账凭证"
            hint="支持 PDF、JPG、PNG、WEBP，支持拖拽、粘贴或移动端拍照，选完即上传并可预览"
            preview-reason="业主到账凭证在线预览"
            download-reason="业主到账凭证下载"
            pdf-preview-mode="dialog"
            @remove="handlePaymentVoucherRemoved"
          />
        </div>

        <div class="owner-entry-form__field">
          <span class="jg-field-label">备注</span>
          <t-textarea
            v-model="paymentForm.remark"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="选填，可补充银行回单号或款项说明"
            :disabled="paymentSubmitting"
          />
        </div>

        <div class="owner-entry-form__password">
          <span class="jg-field-label">
            本人当前登录密码<span class="jg-required-mark">*</span>
          </span>
          <t-input
            v-model="paymentForm.confirmationPassword"
            type="password"
            autocomplete="current-password"
            placeholder="输入本人当前登录密码，一步确认入账"
            :disabled="paymentSubmitting"
          />
          <small class="owner-entry-form__hint">
            仅用于本次入账留痕核验，不会缓存在本地。
          </small>
        </div>
      </form>
    </t-dialog>
  </section>
</template>

<style scoped>
.owner-ledger-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}

.owner-ledger-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.owner-ledger-toolbar__project {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm-plus);
  min-width: 0;
}

.owner-ledger-toolbar__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  white-space: nowrap;
}

.owner-ledger-toolbar__select {
  width: var(--jg-layout-filter-keyword-width);
  max-width: 100%;
}

.owner-ledger-toolbar__owner {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.owner-ledger-toolbar__owner strong {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-medium);
}

.owner-control-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  min-width: 0;
}

.owner-control-card {
  min-width: 0;
}

.owner-control-card--alert {
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.owner-control-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.owner-control-card__head h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
}

.owner-control-card__subtitle {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.owner-control-card__metrics {
  display: grid;
  gap: var(--jg-space-sm);
  margin: var(--jg-space-md) 0 0;
}

.owner-control-card__metric-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.owner-control-card__metric-row dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.owner-control-card__metric-row dd {
  margin: 0;
}

.owner-control-card__hero {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-hero-amount);
  font-weight: var(--jg-font-weight-bold);
  line-height: var(--jg-line-height-tight);
}

.owner-control-card__secondary {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-summary-value);
  font-weight: var(--jg-font-weight-semibold);
}

.owner-control-card__breakdown {
  margin: var(--jg-space-sm-plus) 0 0;
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: normal;
}

.owner-ledger-tables {
  padding: var(--jg-space-sm) var(--jg-space-lg) var(--jg-space-lg);
}

.owner-ledger-cell-stack {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.owner-ledger-cell-remark {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  white-space: normal;
  word-break: break-word;
}

.owner-ledger-date-cell,
.owner-ledger-amount-cell {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  flex-wrap: wrap;
}

.owner-ledger-amount-cell {
  justify-content: flex-end;
  width: 100%;
}

.owner-ledger-voucher-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.owner-ledger-voucher-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.owner-ledger-voucher-actions {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--jg-space-xs);
}

.owner-entry-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.owner-entry-form__row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-md);
}

.owner-entry-form__field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.owner-entry-form__password {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.owner-entry-form__hint {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.owner-mobile-card-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
}

@media (max-width: 1023px) {
  .owner-control-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .owner-ledger-toolbar__select {
    width: 100%;
  }

  .owner-entry-form__row {
    grid-template-columns: minmax(0, 1fr);
  }

  .owner-ledger-tables {
    padding: var(--jg-space-sm);
  }
}
</style>
