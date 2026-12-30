<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  PAYMENT_PLAN_PERIOD_TYPES,
  isPaymentPlanEditableStatus,
  type PaymentPlanAffiliateCandidate,
  type PaymentPlanDetailResponse,
  type PaymentPlanOurCompanyCandidate,
  type PaymentPlanPeriodType,
  type PaymentPlanProjectCandidatesResponse,
  type PaymentPlanSourceType
} from "@jiangkong/shared-domain";
import { fetchProjects, type ProjectOptionReadModel } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  createPaymentPlan,
  fetchPaymentPlanBalancePreview,
  fetchPaymentPlanCreateCapability,
  fetchPaymentPlanDetail,
  fetchPaymentPlanProjectCandidates,
  submitPaymentPlan,
  updatePaymentPlan
} from "../../api/payment-plan.api";
import type { UserFormDraftDetail, UserFormDraftSummary } from "../../api/user-form-draft.api";
import ApprovalRejectionBanner, {
  type ApprovalRejectionNotice
} from "../../components/ApprovalRejectionBanner.vue";
import JgActionPageShell from "../../components/JgActionPageShell.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgFormActionBar from "../../components/JgFormActionBar.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import JgSubmitResult, { resolveApprovalSmsTimingHint } from "../../components/JgSubmitResult.vue";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import PaymentPlanBalanceOverview from "./components/PaymentPlanBalanceOverview.vue";
import PaymentPlanCandidateDialog from "./components/PaymentPlanCandidateDialog.vue";
import {
  MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON,
  buildDefaultPaymentPlanTitle,
  buildLiveApprovalRoleLabels,
  computeOurCompanyAccountSubtotals,
  computePeriodDates,
  createEditableLineFromAffiliateCandidate,
  createEditableLineFromDetailItem,
  createEditableLineFromOurCompanyCandidate,
  evaluateEditableLineCapacity,
  formatPlanMoney,
  paymentPlanSourceOptionsForSubject,
  paymentPlanStatusLabel,
  paymentPlanStatusTone,
  requiresMatterAndExplanationForSource,
  resolveAffiliateCandidateKey,
  resolveOurCompanyLineMaxPayableCents,
  safeBigInt,
  sumSubjectAmountCents,
  toPaymentPlanItemInput,
  type PaymentPlanEditableLine
} from "./payment-plan.helpers";

const route = useRoute();
const router = useRouter();

const planId = computed(() =>
  typeof route.params.planId === "string" ? route.params.planId.trim() : ""
);
const isEditMode = computed(() => Boolean(planId.value));

const loading = ref(false);
const loadingCandidates = ref(false);
const refreshingBalance = ref(false);
const saving = ref(false);
const submitting = ref(false);
const loadError = ref("");
const formError = ref("");
const blockedCreateReason = ref("");

const projects = ref<ProjectOptionReadModel[]>([]);
const existingDetail = ref<PaymentPlanDetailResponse | null>(null);
const candidates = ref<PaymentPlanProjectCandidatesResponse | null>(null);

const initialPeriod = computePeriodDates("weekly");
const projectId = ref("");
const periodType = ref<PaymentPlanPeriodType>("weekly");
const periodStartDate = ref(initialPeriod.periodStartDate);
const periodEndDate = ref(initialPeriod.periodEndDate);
const title = ref("");
const titleManuallyEdited = ref(false);
const remark = ref("");
const lines = ref<PaymentPlanEditableLine[]>([]);

const candidateDialogVisible = ref(false);
const projectSwitchDialogVisible = ref(false);
const submitConfirmVisible = ref(false);
const pendingProjectId = ref("");
const batchPayerAccountScopeKey = ref("");
const expandedLineKeys = ref<Set<string>>(new Set());
const editBaselineSignature = ref("");
const submittedResult = ref<{
  code: string;
  title: string;
  subtitle: string;
  amountCents: string;
  scopeLabel: string;
  approvalRoute: string[];
  smsTimingHint: string;
  detailPath: string;
} | null>(null);
let hydrating = false;

const periodTypeOptions = PAYMENT_PLAN_PERIOD_TYPES.map((value) => ({
  value,
  label: PAYMENT_PLAN_PERIOD_TYPE_LABELS[value]
}));

const projectOptions = computed(() =>
  projects.value.map((project) => ({
    value: project.id,
    label: `${project.code} · ${project.name}`
  }))
);

const selectedProjectName = computed(() => {
  if (candidates.value?.project.name) return candidates.value.project.name;
  if (existingDetail.value?.plan.projectName) return existingDetail.value.plan.projectName;
  return projects.value.find((p) => p.id === projectId.value)?.name ?? "";
});

const hideAffiliateSection = computed(() =>
  Boolean(
    candidates.value?.project.hideAffiliateSection ??
      existingDetail.value?.plan.hideAffiliateSection ??
      false
  )
);

const activePayerAccountOptions = computed(() =>
  (candidates.value?.payerAccounts ?? [])
    .filter((account) => account.active)
    .map((account) => ({
      value: account.scopeKey,
      label: `${account.name}（${account.kind === "public_cash" ? "公共现金" : "公司对公户"}）`
    }))
);

const ourCompanyLines = computed(() =>
  lines.value.filter((line) => line.paymentSubjectType === "our_company")
);

const affiliateLines = computed(() =>
  hideAffiliateSection.value
    ? []
    : lines.value.filter((line) => line.paymentSubjectType === "affiliate")
);

const ourCompanyTotalCents = computed(() => sumSubjectAmountCents(lines.value, "our_company"));
const affiliateTotalCents = computed(() =>
  hideAffiliateSection.value ? "0" : sumSubjectAmountCents(lines.value, "affiliate")
);

const accountSubtotals = computed(() =>
  computeOurCompanyAccountSubtotals(ourCompanyLines.value, candidates.value?.payerAccounts ?? [])
);

const effectiveBalancePreview = computed(
  () => candidates.value?.balancePreview ?? existingDetail.value?.balancePreview ?? null
);

const rejectionNotice = computed<ApprovalRejectionNotice | null>(() => {
  const banner = existingDetail.value?.rejectionBanner;
  if (!banner) return null;
  return {
    nodeName: "资金计划多人审批",
    actorName: banner.rejectedByUserName,
    comment: banner.reason,
    actedAt: banner.rejectedAt,
    canResubmit: true
  };
});

const lineCapacityChecks = computed(() => {
  const map = new Map<string, ReturnType<typeof evaluateEditableLineCapacity>>();
  for (const line of lines.value) {
    map.set(line.localKey, evaluateEditableLineCapacity(line));
  }
  return map;
});

const capacityHealthSummary = computed(() => {
  let zeroOrIneligibleCount = 0;
  let exceedsMaxCount = 0;
  let increasedCount = 0;
  for (const line of lines.value) {
    const check = lineCapacityChecks.value.get(line.localKey);
    if (!check) continue;
    if (check.status === "ineligible_or_zero") zeroOrIneligibleCount += 1;
    else if (check.status === "exceeds_max") exceedsMaxCount += 1;
    else if (check.status === "capacity_increased") increasedCount += 1;
  }
  return {
    zeroOrIneligibleCount,
    exceedsMaxCount,
    increasedCount,
    hasAnyIssue: zeroOrIneligibleCount > 0 || exceedsMaxCount > 0 || increasedCount > 0
  };
});

const liveApprovalRoles = computed(() => buildLiveApprovalRoleLabels(lines.value));

const missingRequiredItems = computed(() => {
  const items: string[] = [];
  if (!projectId.value) items.push("所属项目");
  if (!periodStartDate.value || !periodEndDate.value) items.push("计划起止日期");
  if (lines.value.length === 0) items.push("至少 1 笔可付款合同");
  if (capacityHealthSummary.value.zeroOrIneligibleCount > 0) items.push("移出失效/可付归零行");
  if (capacityHealthSummary.value.exceedsMaxCount > 0) items.push("调整超限申请金额");
  return items;
});

function requestSubmitConfirm() {
  formError.value = "";
  const validationError = validateBeforeSave();
  if (validationError) {
    formError.value = validationError;
    return;
  }
  submitConfirmVisible.value = true;
}

async function confirmSaveAndSubmit() {
  submitConfirmVisible.value = false;
  await handleSaveAndSubmit();
}

function handleCreateAnother() {
  submittedResult.value = null;
  projectId.value = "";
  const nextPeriod = computePeriodDates("weekly");
  periodType.value = "weekly";
  periodStartDate.value = nextPeriod.periodStartDate;
  periodEndDate.value = nextPeriod.periodEndDate;
  title.value = "";
  titleManuallyEdited.value = false;
  remark.value = "";
  lines.value = [];
  candidates.value = null;
  batchPayerAccountScopeKey.value = "";
  expandedLineKeys.value = new Set();
  formError.value = "";
}

const formStateSignature = computed(() =>
  JSON.stringify({
    projectId: projectId.value,
    periodType: periodType.value,
    periodStartDate: periodStartDate.value,
    periodEndDate: periodEndDate.value,
    title: title.value,
    remark: remark.value,
    lines: lines.value.map((line) => ({
      paymentSubjectType: line.paymentSubjectType,
      sourceType: line.sourceType,
      contractId: line.contractId,
      affiliateContractLedgerId: line.affiliateContractLedgerId,
      plannedPayerAccountScopeKey: line.plannedPayerAccountScopeKey,
      requestedAmountCents: line.requestedAmountCents,
      paymentMatter: line.paymentMatter,
      amountCalculationExplanation: line.amountCalculationExplanation,
      remark: line.remark
    }))
  })
);

const draftListPanelRef = ref<InstanceType<typeof JgFormDraftListPanel> | null>(null);

const serverDraft = useServerFormDraft({
  formKey: "project_fund_plan",
  schemaVersion: 1,
  enabled: computed(() => !isEditMode.value),
  getSnapshot: () => ({
    title: title.value.trim() || selectedProjectName.value || "未命名项目资金计划草稿",
    amountText: `表内 ${formatPlanMoney(ourCompanyTotalCents.value, "¥0.00")}`,
    projectId: projectId.value || null,
    payload: {
      projectId: projectId.value,
      periodType: periodType.value,
      periodStartDate: periodStartDate.value,
      periodEndDate: periodEndDate.value,
      title: title.value,
      titleManuallyEdited: titleManuallyEdited.value,
      remark: remark.value,
      lines: lines.value
    }
  }),
  applyDraft: async (draft: UserFormDraftDetail) => {
    const payload = draft.payload as Partial<{
      projectId: string;
      periodType: PaymentPlanPeriodType;
      periodStartDate: string;
      periodEndDate: string;
      title: string;
      titleManuallyEdited: boolean;
      remark: string;
      lines: PaymentPlanEditableLine[];
    }>;
    hydrating = true;
    try {
      projectId.value = typeof payload.projectId === "string" ? payload.projectId : "";
      periodType.value = payload.periodType ?? "weekly";
      periodStartDate.value = payload.periodStartDate ?? initialPeriod.periodStartDate;
      periodEndDate.value = payload.periodEndDate ?? initialPeriod.periodEndDate;
      title.value = typeof payload.title === "string" ? payload.title : "";
      titleManuallyEdited.value = Boolean(payload.titleManuallyEdited);
      remark.value = typeof payload.remark === "string" ? payload.remark : "";
      lines.value = Array.isArray(payload.lines) ? payload.lines : [];
    } finally {
      hydrating = false;
    }
    if (projectId.value) {
      await loadCandidatesForProject(projectId.value);
    }
  },
  hasUnsavedChanges: () => Boolean(projectId.value || lines.value.length > 0 || remark.value.trim())
});

const editModeUnsavedGuard = useUnsavedChangesGuard({
  isDirty: () =>
    isEditMode.value &&
    Boolean(editBaselineSignature.value) &&
    formStateSignature.value !== editBaselineSignature.value,
  title: "确认离开资金计划编辑？",
  message: "当前资金计划有尚未保存的修改，离开后修改内容将丢失。"
});

function refreshDefaultTitleIfNeeded() {
  if (hydrating || titleManuallyEdited.value) return;
  if (!selectedProjectName.value) return;
  title.value = buildDefaultPaymentPlanTitle(
    selectedProjectName.value,
    periodType.value,
    periodStartDate.value,
    periodEndDate.value
  );
}

watch(periodType, (nextType) => {
  if (hydrating) return;
  if (nextType !== "custom") {
    const dates = computePeriodDates(nextType);
    periodStartDate.value = dates.periodStartDate;
    periodEndDate.value = dates.periodEndDate;
  }
  refreshDefaultTitleIfNeeded();
});

watch([periodStartDate, periodEndDate], () => {
  refreshDefaultTitleIfNeeded();
});

watch(projectId, async (nextId, prevId) => {
  if (hydrating) return;
  if (nextId !== prevId) {
    lines.value = [];
    expandedLineKeys.value = new Set();
    batchPayerAccountScopeKey.value = "";
  }
  if (!nextId) {
    candidates.value = null;
    return;
  }
  await loadCandidatesForProject(nextId);
  refreshDefaultTitleIfNeeded();
});

function handleProjectSelectChange(rawNextId: unknown) {
  const nextId = typeof rawNextId === "string" ? rawNextId : "";
  if (nextId === projectId.value) return;
  if (projectId.value && nextId && (isEditMode.value || lines.value.length > 0)) {
    pendingProjectId.value = nextId;
    projectSwitchDialogVisible.value = true;
    return;
  }
  projectId.value = nextId;
}

function cancelProjectSwitch() {
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
}

function confirmProjectSwitch() {
  const nextId = pendingProjectId.value;
  projectSwitchDialogVisible.value = false;
  pendingProjectId.value = "";
  if (!nextId || nextId === projectId.value) return;
  titleManuallyEdited.value = false;
  projectId.value = nextId;
}

async function loadCandidatesForProject(targetProjectId: string) {
  if (!targetProjectId) return;
  loadingCandidates.value = true;
  try {
    candidates.value = await fetchPaymentPlanProjectCandidates(
      targetProjectId,
      isEditMode.value ? planId.value : undefined
    );
    if (candidates.value.project.hideAffiliateSection) {
      lines.value = lines.value.filter((line) => line.paymentSubjectType !== "affiliate");
    }
    if (lines.value.length > 0) {
      const ourByContractId = new Map(
        candidates.value.ourCompanyCandidates.map((c) => [c.contractId, c])
      );
      const affByKey = new Map(
        candidates.value.affiliateCandidates.map((c) => [resolveAffiliateCandidateKey(c), c])
      );
      lines.value = lines.value.map((line) => {
        if (line.paymentSubjectType === "our_company") {
          if (!line.contractId?.trim()) return line;
          const matched = ourByContractId.get(line.contractId);
          return matched
            ? {
                ...line,
                maxPayableBySourceType: matched.maxPayableBySourceType
                  ? { ...matched.maxPayableBySourceType }
                  : line.maxPayableBySourceType,
                maxPayableCents: resolveOurCompanyLineMaxPayableCents(matched, line.sourceType),
                ineligibleReason: matched.ineligibleReason
              }
            : {
                ...line,
                ineligibleReason: MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON
              };
        }
        const affKey = resolveAffiliateCandidateKey(line);
        if (!affKey) return line;
        const matched = affByKey.get(affKey);
        return matched
          ? {
              ...line,
              maxPayableCents: matched.maxPayableCents,
              ineligibleReason: matched.ineligibleReason
            }
          : {
              ...line,
              ineligibleReason: MISSING_CANDIDATE_CONTRACT_INELIGIBLE_REASON
            };
      });
    }
  } catch (error) {
    toastError(formatUnknownApiError(error, "加载项目可付款合同候选失败"));
  } finally {
    loadingCandidates.value = false;
  }
}

async function handleRefreshBalancePreview() {
  if (!projectId.value || refreshingBalance.value) return;
  refreshingBalance.value = true;
  try {
    const latestBalance = await fetchPaymentPlanBalancePreview(
      projectId.value,
      isEditMode.value ? planId.value : undefined
    );
    if (candidates.value) {
      candidates.value = {
        ...candidates.value,
        balancePreview: latestBalance
      };
    } else if (existingDetail.value) {
      existingDetail.value = {
        ...existingDetail.value,
        balancePreview: latestBalance
      };
    }
    toastSuccess("已刷新实时资金账户余额测算");
  } catch (error) {
    toastError(formatUnknownApiError(error, "刷新资金账户余额测算失败"));
  } finally {
    refreshingBalance.value = false;
  }
}

function handleAddCandidates(payload: {
  ourCompany: PaymentPlanOurCompanyCandidate[];
  affiliate: PaymentPlanAffiliateCandidate[];
}) {
  const fallbackAccount = activePayerAccountOptions.value[0]?.value ?? null;
  const existingOurIds = new Set(
    lines.value
      .filter((line) => line.paymentSubjectType === "our_company" && line.contractId)
      .map((line) => line.contractId as string)
  );
  const existingAffKeys = new Set(
    lines.value
      .filter((line) => line.paymentSubjectType === "affiliate")
      .map((line) => resolveAffiliateCandidateKey(line))
      .filter((key): key is string => Boolean(key))
  );

  const nextLines = [...lines.value];
  for (const item of payload.ourCompany) {
    if (existingOurIds.has(item.contractId)) continue;
    nextLines.push(createEditableLineFromOurCompanyCandidate(item, fallbackAccount));
  }
  if (!hideAffiliateSection.value) {
    for (const item of payload.affiliate) {
      const affKey = resolveAffiliateCandidateKey(item);
      if (!affKey || existingAffKeys.has(affKey)) continue;
      nextLines.push(createEditableLineFromAffiliateCandidate(item));
    }
  }
  lines.value = nextLines;
}

function applyBatchPayerAccount() {
  if (!batchPayerAccountScopeKey.value) return;
  lines.value = lines.value.map((line) =>
    line.paymentSubjectType === "our_company"
      ? { ...line, plannedPayerAccountScopeKey: batchPayerAccountScopeKey.value }
      : line
  );
  toastSuccess("已为全部表内明细批量指定拟出款账户");
}

function fillMaxPayable(line: PaymentPlanEditableLine) {
  if (!line.maxPayableCents || safeBigInt(line.maxPayableCents) <= 0n) return;
  line.requestedAmountCents = line.maxPayableCents;
}

function removeLine(localKey: string) {
  lines.value = lines.value.filter((line) => line.localKey !== localKey);
  const nextExpanded = new Set(expandedLineKeys.value);
  nextExpanded.delete(localKey);
  expandedLineKeys.value = nextExpanded;
}

function removeAllZeroOrIneligibleLines() {
  lines.value = lines.value.filter(
    (line) => lineCapacityChecks.value.get(line.localKey)?.status !== "ineligible_or_zero"
  );
  toastSuccess("已移出全部失效或可付归零明细行");
}

function clampAllExceedingLines() {
  lines.value = lines.value.map((line) => {
    const check = lineCapacityChecks.value.get(line.localKey);
    if (check?.status === "exceeds_max" && check.maxPayableCents && safeBigInt(check.maxPayableCents) > 0n) {
      return { ...line, requestedAmountCents: check.maxPayableCents };
    }
    return line;
  });
  toastSuccess("已将全部超限明细行调整为实时最大可付余额");
}

function toggleLineDetails(localKey: string) {
  const next = new Set(expandedLineKeys.value);
  if (next.has(localKey)) next.delete(localKey);
  else next.add(localKey);
  expandedLineKeys.value = next;
}

function handleSourceTypeChange(line: PaymentPlanEditableLine, nextSource: PaymentPlanSourceType) {
  line.sourceType = nextSource;
  if (line.paymentSubjectType === "our_company" && line.contractId) {
    const matched = candidates.value?.ourCompanyCandidates.find(
      (c) => c.contractId === line.contractId
    );
    line.settlementId =
      nextSource === "settlement" ? (matched?.latestSettlementSummary?.id ?? line.settlementId) : null;
    line.signedSettlementId =
      nextSource === "signed_settlement"
        ? (matched?.latestSettlementSummary?.id ?? line.signedSettlementId)
        : null;
    const nextMaxPayable = resolveOurCompanyLineMaxPayableCents(matched ?? line, nextSource);
    line.maxPayableCents = nextMaxPayable;
    line.originalMaxPayableCents = nextMaxPayable;
  } else if (line.paymentSubjectType === "affiliate") {
    const affKey = resolveAffiliateCandidateKey(line);
    const matched = candidates.value?.affiliateCandidates.find(
      (c) => resolveAffiliateCandidateKey(c) === affKey
    );
    line.settlementId =
      nextSource === "settlement"
        ? (matched?.settlementId ?? matched?.latestSettlementSummary?.id ?? line.settlementId)
        : null;
    line.signedSettlementId =
      nextSource === "signed_settlement"
        ? (matched?.signedSettlementId ?? line.signedSettlementId)
        : null;
    line.affiliateSettlementFactId =
      nextSource === "affiliate_settlement_fact"
        ? (matched?.affiliateSettlementFactId ?? line.affiliateSettlementFactId)
        : null;
  }
}

function validateBeforeSave(): string | null {
  if (!projectId.value) return "请先选择所属项目";
  if (!periodStartDate.value || !periodEndDate.value) return "请填写完整的计划起止日期";
  if (periodStartDate.value > periodEndDate.value) return "计划开始日期不能晚于结束日期";
  if (lines.value.length === 0) return "请至少选择 1 笔可付款合同加入计划表";

  for (let idx = 0; idx < lines.value.length; idx += 1) {
    const line = lines.value[idx];
    const check = lineCapacityChecks.value.get(line.localKey);
    if (check?.status === "ineligible_or_zero") {
      return `第 ${idx + 1} 行（${line.payeeName}）：${check.message}`;
    }
    if (check?.status === "exceeds_max") {
      return `第 ${idx + 1} 行（${line.payeeName}）：${check.message}`;
    }
    if (!line.requestedAmountCents || safeBigInt(line.requestedAmountCents) <= 0n) {
      return `第 ${idx + 1} 行（${line.payeeName}）请填写大于 0 的本次申请金额`;
    }
    if (line.paymentSubjectType === "our_company" && !line.plannedPayerAccountScopeKey) {
      return `第 ${idx + 1} 行（${line.payeeName}）请选择拟出款账户`;
    }
    if (line.paymentSubjectType === "affiliate" && line.sourceType === "contract_advance") {
      return `第 ${idx + 1} 行（${line.payeeName}）表外施工企业付款严禁选择预付款`;
    }
    if (requiresMatterAndExplanationForSource(line.sourceType)) {
      if (!line.paymentMatter.trim()) {
        return `第 ${idx + 1} 行（${line.payeeName}）请填写付款事项`;
      }
      if (!line.amountCalculationExplanation.trim()) {
        return `第 ${idx + 1} 行（${line.payeeName}）请填写金额计算说明`;
      }
    }
  }
  return null;
}

async function createPaymentPlanWithCapability(
  payload: Parameters<typeof createPaymentPlan>[0]
) {
  const capability = await fetchPaymentPlanCreateCapability(payload.projectId);
  const operationAllowed = capability.canCreate;
  if (!operationAllowed) throw new Error("当前账号无权新建项目资金计划");
  return createPaymentPlan(payload);
}

async function updatePaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof updatePaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canEdit;
  if (!operationAllowed) throw new Error("当前状态或岗位无权修改该项目资金计划");
  return updatePaymentPlan(id, payload);
}

async function submitPaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof submitPaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canSubmit;
  if (!operationAllowed) throw new Error("当前状态或岗位无权提交项目资金计划审批");
  return submitPaymentPlan(id, payload);
}

async function persistPlan(): Promise<PaymentPlanDetailResponse | null> {
  formError.value = "";
  const validationError = validateBeforeSave();
  if (validationError) {
    formError.value = validationError;
    return null;
  }

  const itemInputs = lines.value.map(toPaymentPlanItemInput);
  if (isEditMode.value) {
    return updatePaymentPlanWithCapability(planId.value, {
      projectId: projectId.value,
      title: title.value.trim() || undefined,
      periodType: periodType.value,
      periodStartDate: periodStartDate.value,
      periodEndDate: periodEndDate.value,
      remark: remark.value.trim() || null,
      items: itemInputs
    });
  }

  return createPaymentPlanWithCapability({
    projectId: projectId.value,
    title: title.value.trim() || undefined,
    periodType: periodType.value,
    periodStartDate: periodStartDate.value,
    periodEndDate: periodEndDate.value,
    remark: remark.value.trim() || null,
    items: itemInputs
  });
}

async function handleSaveDraftPlan() {
  if (saving.value || submitting.value) return;
  saving.value = true;
  try {
    const saved = await persistPlan();
    if (!saved) return;
    if (!isEditMode.value) {
      await serverDraft.consumeDraft();
    }
    editModeUnsavedGuard.markSubmitted();
    toastSuccess("资金计划草稿已保存");
    await router.push(`/项目资金计划/${encodeURIComponent(saved.plan.id)}`);
  } catch (error) {
    formError.value = formatUnknownApiError(error, "保存项目资金计划失败");
  } finally {
    saving.value = false;
  }
}

async function handleSaveAndSubmit() {
  if (saving.value || submitting.value) return;
  submitting.value = true;
  try {
    const saved = await persistPlan();
    if (!saved) return;
    const submitted = await submitPaymentPlanWithCapability(saved.plan.id, {
      expectedUpdatedAt: saved.plan.updatedAt
    });
    if (!isEditMode.value) {
      await serverDraft.consumeDraft();
    }
    editModeUnsavedGuard.markSubmitted();
    toastSuccess("项目资金计划已提交多人审批");
    const affiliateSummary =
      !hideAffiliateSection.value && affiliateLines.value.length > 0
        ? `（另含表外施工企业付款 ${affiliateLines.value.length} 笔，合计 ${formatPlanMoney(affiliateTotalCents.value, "¥0.00")}，表内与表外独立核算）`
        : "";
    submittedResult.value = {
      code: submitted.plan.code,
      title: isEditMode.value ? "项目资金计划已重新提交审批" : "项目资金计划已提交多人审批",
      subtitle: `已锁定关联合同可付额度并启动多人审批${affiliateSummary}，审批通过后将自动按明细进入后续付款办理。`,
      amountCents: ourCompanyTotalCents.value,
      scopeLabel: selectedProjectName.value,
      approvalRoute: liveApprovalRoles.value.map((role) => role.label),
      smsTimingHint: resolveApprovalSmsTimingHint(),
      detailPath: `/项目资金计划/${encodeURIComponent(submitted.plan.id)}`
    };
  } catch (error) {
    formError.value = formatUnknownApiError(error, "提交项目资金计划审批失败");
  } finally {
    submitting.value = false;
  }
}

async function handleResumeDraft(summary: UserFormDraftSummary) {
  await serverDraft.restoreFromDraftId(summary.id);
}

function handleBack() {
  if (isEditMode.value) {
    void router.push(`/项目资金计划/${encodeURIComponent(planId.value)}`);
  } else {
    void router.push("/项目资金计划");
  }
}

async function initializePage() {
  loading.value = true;
  loadError.value = "";
  try {
    projects.value = await fetchProjects();
    if (isEditMode.value) {
      const detail = await fetchPaymentPlanDetail(planId.value);
      existingDetail.value = detail;
      if (!detail.availableActions?.canEdit) {
        blockedCreateReason.value = isPaymentPlanEditableStatus(detail.plan.status)
          ? "当前账号无权编辑该项目资金计划"
          : `当前资金计划处于「${paymentPlanStatusLabel(detail.plan.status)}」状态，不可继续编辑`;
        return;
      }
      const cand = await fetchPaymentPlanProjectCandidates(detail.plan.projectId, detail.plan.id);
      candidates.value = cand;
      const ourByContractId = new Map(cand.ourCompanyCandidates.map((c) => [c.contractId, c]));
      const affByKey = new Map(
        cand.affiliateCandidates.map((c) => [resolveAffiliateCandidateKey(c), c])
      );

      hydrating = true;
      try {
        projectId.value = detail.plan.projectId;
        periodType.value = detail.plan.periodType;
        periodStartDate.value = detail.plan.periodStartDate;
        periodEndDate.value = detail.plan.periodEndDate;
        title.value = detail.plan.title;
        titleManuallyEdited.value = true;
        remark.value = detail.plan.remark ?? "";
        const merged = [
          ...detail.ourCompanyItems.map((item) =>
            createEditableLineFromDetailItem(
              item,
              item.contractId ? ourByContractId.get(item.contractId) : undefined,
              undefined
            )
          ),
          ...(detail.plan.hideAffiliateSection
            ? []
            : detail.affiliateItems.map((item) => {
                const affKey = resolveAffiliateCandidateKey(item);
                return createEditableLineFromDetailItem(
                  item,
                  undefined,
                  affKey ? affByKey.get(affKey) : undefined
                );
              }))
        ];
        lines.value = merged;
      } finally {
        hydrating = false;
      }
      editBaselineSignature.value = formStateSignature.value;
    } else {
      const capability = await fetchPaymentPlanCreateCapability();
      if (!capability.canCreate) {
        blockedCreateReason.value =
          capability.blockedReason ?? "当前账号无权新建项目资金计划";
      } else {
        periodType.value = capability.defaultPeriod.periodType;
        periodStartDate.value = capability.defaultPeriod.periodStartDate;
        periodEndDate.value = capability.defaultPeriod.periodEndDate;
      }
      const queryProjectId = readSingleRouteQuery(route.query, "projectId");
      if (queryProjectId && !readSingleRouteQuery(route.query, "draftId")) {
        projectId.value = queryProjectId;
      }
    }
  } catch (error) {
    loadError.value = formatUnknownApiError(error, "加载项目资金计划编制页面失败");
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void initializePage();
});
</script>

<template>
  <JgActionPageShell
    :title="isEditMode ? '编辑项目资金计划' : '新建项目资金计划'"
    :subtitle="
      isEditMode
        ? '可一键调整超限行、移出失效行或增补本项目合同后重新提交多人审批。'
        : '选择项目与周期后批量勾选本项目合同，表内与表外独立小计、绝不混算。'
    "
    :business-code="submittedResult ? submittedResult.code : existingDetail?.plan.code"
    :status-label="submittedResult ? '审批中' : (existingDetail ? paymentPlanStatusLabel(existingDetail.plan.status) : '')"
    :status-tone="submittedResult ? 'primary' : (existingDetail ? paymentPlanStatusTone(existingDetail.plan.status) : 'default')"
    :back-label="isEditMode ? '返回计划详情' : '返回资金计划台账'"
    :busy="saving || submitting"
    :sticky-footer="!submittedResult && !blockedCreateReason && !loadError"
    wide
    @back="handleBack"
  >
    <JgSubmitResult
      v-if="submittedResult"
      :title="submittedResult.title"
      :subtitle="submittedResult.subtitle"
      :business-code="submittedResult.code"
      :amount-cents="submittedResult.amountCents"
      amount-label="表内计划合计"
      business-type-label="项目资金计划"
      :scope-label="submittedResult.scopeLabel"
      :approval-route="submittedResult.approvalRoute"
      :sms-timing-hint="submittedResult.smsTimingHint"
      primary-action-label="查看单据详情"
      :primary-action-to="submittedResult.detailPath"
      create-another-label="继续新建"
      :show-create-another="!isEditMode"
      secondary-action-label="返回资金计划台账"
      secondary-action-to="/项目资金计划"
      @create-another="handleCreateAnother"
    />

    <template v-else>
    <t-alert
      v-if="blockedCreateReason"
      theme="error"
      :title="isEditMode ? '当前不可编辑该资金计划' : '暂无编制权限'"
      :message="blockedCreateReason"
    />

    <t-alert
      v-if="loadError"
      theme="error"
      title="页面加载失败"
      :message="loadError"
    />

    <template v-if="!blockedCreateReason && !loadError">
      <JgFormDraftBar
        v-if="!isEditMode"
        :draft="serverDraft"
        save-button-text="暂存填写进度"
        @saved="() => draftListPanelRef?.refresh()"
      />

      <JgFormDraftListPanel
        v-if="!isEditMode"
        ref="draftListPanelRef"
        form-key="project_fund_plan"
        title="我的项目资金计划草稿"
        :active-draft-id="serverDraft.draftId.value"
        @resume="handleResumeDraft"
      />

      <ApprovalRejectionBanner
        v-if="isEditMode && rejectionNotice"
        :active="true"
        :rejection="rejectionNotice"
      />

      <!-- 驳回/草稿修改逐行实时额度体检汇总条 -->
      <section
        v-if="capacityHealthSummary.hasAnyIssue"
        class="plan-form__health-bar jg-surface-panel"
        role="region"
        aria-label="逐行实时可付额度体检"
        data-testid="plan-capacity-health-bar"
      >
        <div class="plan-form__health-copy">
          <strong>实时可付额度核验提醒：</strong>
          <span v-if="capacityHealthSummary.zeroOrIneligibleCount > 0">
            {{ capacityHealthSummary.zeroOrIneligibleCount }} 行合同失效或可付归零；
          </span>
          <span v-if="capacityHealthSummary.exceedsMaxCount > 0">
            {{ capacityHealthSummary.exceedsMaxCount }} 行申请金额超出实时最大可付；
          </span>
          <span v-if="capacityHealthSummary.increasedCount > 0">
            {{ capacityHealthSummary.increasedCount }} 行新增已确认结算使可付额度增大。
          </span>
        </div>
        <div class="plan-form__health-actions">
          <t-button
            v-if="capacityHealthSummary.zeroOrIneligibleCount > 0"
            size="small"
            theme="danger"
            variant="outline"
            data-testid="plan-remove-zero-lines-btn"
            @click="removeAllZeroOrIneligibleLines"
          >
            一键移出失效/归零行
          </t-button>
          <t-button
            v-if="capacityHealthSummary.exceedsMaxCount > 0"
            size="small"
            theme="default"
            variant="outline"
            data-testid="plan-clamp-exceed-lines-btn"
            @click="clampAllExceedingLines"
          >
            一键调至最大可付
          </t-button>
        </div>
      </section>

      <t-alert
        v-if="formError"
        theme="error"
        title="请完善计划表内容"
        :message="formError"
        data-testid="plan-form-error"
      />

      <!-- 步骤一：项目与计划周期 -->
      <section
        class="plan-form__section jg-surface-panel"
        aria-label="计划基本信息"
      >
        <header class="jg-panel-header">
          <h2>一、项目与计划周期</h2>
        </header>
        <div class="plan-form__header-grid">
          <div class="plan-form__field">
            <label class="jg-field-label">
              所属项目<span class="jg-required-mark" aria-hidden="true">*</span>
            </label>
            <t-select
              :model-value="projectId"
              :options="projectOptions"
              filterable
              :disabled="loading"
              placeholder="请选择所属项目"
              aria-label="所属项目"
              data-testid="plan-project-select"
              @update:model-value="handleProjectSelectChange"
            />
          </div>
          <div class="plan-form__field">
            <label class="jg-field-label">
              计划周期<span class="jg-required-mark" aria-hidden="true">*</span>
            </label>
            <t-select
              v-model="periodType"
              :options="periodTypeOptions"
              aria-label="计划周期"
            />
          </div>
          <div class="plan-form__field">
            <label class="jg-field-label">
              开始日期<span class="jg-required-mark" aria-hidden="true">*</span>
            </label>
            <t-date-picker
              v-model="periodStartDate"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
              aria-label="计划开始日期"
            />
          </div>
          <div class="plan-form__field">
            <label class="jg-field-label">
              结束日期<span class="jg-required-mark" aria-hidden="true">*</span>
            </label>
            <t-date-picker
              v-model="periodEndDate"
              format="YYYY-MM-DD"
              value-type="YYYY-MM-DD"
              aria-label="计划结束日期"
            />
          </div>
          <div class="plan-form__field plan-form__field--wide">
            <label class="jg-field-label">计划标题</label>
            <t-input
              v-model="title"
              placeholder="默认按项目名与周期自动生成，可按需微调"
              aria-label="计划标题"
              @change="titleManuallyEdited = true"
            />
          </div>
          <div class="plan-form__field plan-form__field--wide">
            <label class="jg-field-label">整体备注（选填）</label>
            <t-textarea
              v-model="remark"
              :autosize="{ minRows: 2, maxRows: 4 }"
              placeholder="可补充本周期紧急付款说明或资金筹措安排"
              aria-label="整体备注"
            />
          </div>
        </div>
      </section>

      <!-- 实时分板块小计与分层双口径余额测算 -->
      <PaymentPlanBalanceOverview
        v-if="projectId"
        :balance-preview="effectiveBalancePreview"
        :account-subtotals="accountSubtotals"
        :our-company-total-cents="ourCompanyTotalCents"
        :our-company-item-count="ourCompanyLines.length"
        :affiliate-total-cents="affiliateTotalCents"
        :affiliate-item-count="affiliateLines.length"
        :hide-affiliate-section="hideAffiliateSection"
        :collapsible-on-mobile="false"
      />

      <!-- 批量挑合同工具条 -->
      <section
        class="plan-form__picker-bar jg-surface-panel"
        aria-label="批量选择本项目合同"
      >
        <div class="plan-form__picker-left">
          <t-button
            theme="primary"
            variant="outline"
            :disabled="!projectId || loadingCandidates"
            :loading="loadingCandidates"
            data-testid="plan-open-candidates-btn"
            @click="candidateDialogVisible = true"
          >
            批量选择本项目合同
          </t-button>
          <t-button
            variant="outline"
            size="small"
            :disabled="!projectId || refreshingBalance"
            :loading="refreshingBalance"
            data-testid="plan-refresh-balance-btn"
            @click="handleRefreshBalancePreview"
          >
            刷新余额测算
          </t-button>
          <span class="plan-form__picker-hint">
            {{
              projectId
                ? `已加载表内候选 ${candidates?.ourCompanyCandidates.length ?? 0} 份${
                    hideAffiliateSection
                      ? "（自营项目已自动隐藏表外板块）"
                      : ` · 表外候选 ${candidates?.affiliateCandidates.length ?? 0} 份`
                  }`
                : "请先选择所属项目"
            }}
          </span>
        </div>

        <div
          v-if="ourCompanyLines.length > 0 && activePayerAccountOptions.length > 0"
          class="plan-form__batch-account"
        >
          <t-select
            v-model="batchPayerAccountScopeKey"
            :options="activePayerAccountOptions"
            size="small"
            placeholder="选择统一拟出款账户"
            aria-label="一键批量指定拟出款账户"
          />
          <t-button
            size="small"
            variant="outline"
            :disabled="!batchPayerAccountScopeKey"
            data-testid="plan-batch-payer-btn"
            @click="applyBatchPayerAccount"
          >
            一键批量指定表内账户
          </t-button>
        </div>
      </section>

      <!-- 板块一：我方公司付款（表内合同） -->
      <section
        class="plan-form__section jg-surface-panel"
        aria-label="我方公司付款（表内合同）"
        data-testid="plan-form-our-company-section"
      >
        <header class="jg-panel-header">
          <h2>二、我方公司付款（表内合同 · {{ ourCompanyLines.length }} 笔）</h2>
          <strong class="jg-money--outflow">
            板块小计：{{ formatPlanMoney(ourCompanyTotalCents, "¥0.00") }}
          </strong>
        </header>

        <div
          v-if="ourCompanyLines.length === 0"
          class="plan-form__empty"
        >
          尚未加入表内合同，请点击上方「批量选择本项目合同」添加。
        </div>

        <div
          v-else
          class="plan-form__lines"
        >
          <article
            v-for="(line, index) in ourCompanyLines"
            :key="line.localKey"
            class="plan-line-card"
            :class="{
              'plan-line-card--danger': lineCapacityChecks.get(line.localKey)?.blocking
            }"
          >
            <header class="plan-line-card__head">
              <div class="plan-line-card__identity">
                <span class="plan-line-card__index">#{{ index + 1 }}</span>
                <strong class="plan-line-card__payee">{{ line.payeeName }}</strong>
                <span
                  v-if="line.contractCode"
                  class="jg-mono-code plan-line-card__code"
                >
                  {{ line.contractCode }}
                </span>
                <span class="plan-line-card__contract">{{ line.contractName }}</span>
              </div>
              <div class="plan-line-card__head-actions">
                <t-button
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="toggleLineDetails(line.localKey)"
                >
                  {{ expandedLineKeys.has(line.localKey) ? "收起合同约定/结算" : "查看合同约定/结算" }}
                </t-button>
                <t-popconfirm
                  theme="danger"
                  content="确定从本资金计划中移出该明细行吗？"
                  confirm-btn="确认移出"
                  cancel-btn="取消"
                  @confirm="removeLine(line.localKey)"
                >
                  <t-button
                    size="small"
                    variant="text"
                    theme="danger"
                    data-testid="plan-line-delete-btn"
                  >
                    移出
                  </t-button>
                </t-popconfirm>
              </div>
            </header>

            <t-alert
              v-if="lineCapacityChecks.get(line.localKey)?.message"
              :theme="
                lineCapacityChecks.get(line.localKey)?.blocking
                  ? 'error'
                  : lineCapacityChecks.get(line.localKey)?.status === 'advance_over_30'
                    ? 'warning'
                    : 'info'
              "
              :message="lineCapacityChecks.get(line.localKey)?.message"
            />

            <div class="plan-line-card__controls">
              <div class="plan-form__field">
                <label class="jg-field-label">付款来源</label>
                <t-select
                  :model-value="line.sourceType"
                  :options="paymentPlanSourceOptionsForSubject('our_company', line.allowedSourceTypes)"
                  size="medium"
                  aria-label="表内付款来源"
                  @update:model-value="(val: PaymentPlanSourceType) => handleSourceTypeChange(line, val)"
                />
              </div>

              <div class="plan-form__field">
                <label class="jg-field-label">
                  拟出款账户<span class="jg-required-mark" aria-hidden="true">*</span>
                </label>
                <t-select
                  v-model="line.plannedPayerAccountScopeKey"
                  :options="activePayerAccountOptions"
                  size="medium"
                  placeholder="请选择拟出款账户"
                  aria-label="拟出款账户"
                />
              </div>

              <div class="plan-form__field">
                <div class="plan-line-card__amount-label-row">
                  <label class="jg-field-label">
                    本次申请金额<span class="jg-required-mark" aria-hidden="true">*</span>
                  </label>
                  <t-button
                    v-if="line.maxPayableCents && safeBigInt(line.maxPayableCents) > 0n"
                    size="small"
                    variant="text"
                    theme="primary"
                    data-testid="plan-fill-max-btn"
                    @click="fillMaxPayable(line)"
                  >
                    填满可付（{{ formatPlanMoney(line.maxPayableCents) }}）
                  </t-button>
                </div>
                <JgMoneyInput
                  v-model="line.requestedAmountCents"
                  unit="cents"
                  required
                  :show-rmb-hint="false"
                  aria-label="本次申请金额"
                />
              </div>

              <div class="plan-form__field">
                <label class="jg-field-label">行备注（选填）</label>
                <t-input
                  v-model="line.remark"
                  placeholder="选填付款备注"
                  aria-label="行备注"
                />
              </div>
            </div>

            <!-- 预付款/直付展开必填付款事项与计算说明 -->
            <div
              v-if="requiresMatterAndExplanationForSource(line.sourceType)"
              class="plan-line-card__matter-grid"
              data-testid="plan-line-matter-fields"
            >
              <div class="plan-form__field">
                <label class="jg-field-label">
                  付款事项<span class="jg-required-mark" aria-hidden="true">*</span>
                </label>
                <t-input
                  v-model="line.paymentMatter"
                  placeholder="请简述本笔预付款或直接付款事项"
                  aria-label="付款事项"
                />
              </div>
              <div class="plan-form__field">
                <label class="jg-field-label">
                  金额计算说明<span class="jg-required-mark" aria-hidden="true">*</span>
                </label>
                <t-input
                  v-model="line.amountCalculationExplanation"
                  placeholder="请说明本次申请金额的计算依据与比例"
                  aria-label="金额计算说明"
                />
              </div>
            </div>

            <!-- 行内展开查看合同原文约定与结算摘要（禁用 Drawer） -->
            <div
              v-if="expandedLineKeys.has(line.localKey)"
              class="plan-line-card__expand"
            >
              <div class="plan-line-card__facts">
                <span>合同额：<strong class="jg-money">{{ formatPlanMoney(line.contractAmountCents) }}</strong></span>
                <span>累计结算：<strong class="jg-money">{{ formatPlanMoney(line.settledAmountCents) }}</strong></span>
                <span>累计已付：<strong class="jg-money">{{ formatPlanMoney(line.paidAmountCents) }}</strong></span>
                <span>在途占额：<strong class="jg-money">{{ formatPlanMoney(line.inTransitAmountCents) }}</strong></span>
                <span v-if="line.latestSettlementCode">
                  最新结算：<strong class="jg-mono-code">{{ line.latestSettlementCode }}</strong>
                </span>
              </div>
              <p
                v-if="line.paymentAgreementText"
                class="plan-line-card__agreement"
              >
                <strong>合同付款约定原文：</strong>{{ line.paymentAgreementText }}
              </p>
              <div class="plan-line-card__links">
                <JgBusinessRecordLink
                  v-if="line.contractId"
                  :new-tab="true"
                  business-type="contract"
                  :record-id="line.contractId"
                  :version-id="line.contractVersionId"
                  label="新标签查看原合同"
                />
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 板块二：施工企业付款（表外合同，自营项目自动隐藏） -->
      <section
        v-if="!hideAffiliateSection"
        class="plan-form__section jg-surface-panel"
        aria-label="施工企业付款（表外合同）"
        data-testid="plan-form-affiliate-section"
      >
        <header class="jg-panel-header">
          <h2>三、施工企业付款（表外合同 · {{ affiliateLines.length }} 笔）</h2>
          <strong class="jg-money--outflow">
            板块小计：{{ formatPlanMoney(affiliateTotalCents, "¥0.00") }}
          </strong>
        </header>

        <div
          v-if="affiliateLines.length === 0"
          class="plan-form__empty"
        >
          暂无表外施工企业付款明细；表外仅支持已签结算、表外结算事实与直接付款（严禁预付款）。
        </div>

        <div
          v-else
          class="plan-form__lines"
        >
          <article
            v-for="(line, index) in affiliateLines"
            :key="line.localKey"
            class="plan-line-card"
            :class="{
              'plan-line-card--danger': lineCapacityChecks.get(line.localKey)?.blocking
            }"
          >
            <header class="plan-line-card__head">
              <div class="plan-line-card__identity">
                <span class="plan-line-card__index">#{{ index + 1 }}</span>
                <strong class="plan-line-card__payee">{{ line.payeeName }}</strong>
                <span
                  v-if="line.contractCode"
                  class="jg-mono-code plan-line-card__code"
                >
                  {{ line.contractCode }}
                </span>
                <span class="plan-line-card__contract">{{ line.contractName }}</span>
                <JgStatusTag
                  label="施工企业对外支付"
                  tone="warning"
                  :dot="false"
                />
              </div>
              <div class="plan-line-card__head-actions">
                <t-button
                  v-if="line.contractId"
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="toggleLineDetails(line.localKey)"
                >
                  {{ expandedLineKeys.has(line.localKey) ? "收起合同约定/结算" : "查看合同约定/结算" }}
                </t-button>
                <t-popconfirm
                  theme="danger"
                  content="确定从本资金计划中移出该表外明细行吗？"
                  confirm-btn="确认移出"
                  cancel-btn="取消"
                  @confirm="removeLine(line.localKey)"
                >
                  <t-button
                    size="small"
                    variant="text"
                    theme="danger"
                  >
                    移出
                  </t-button>
                </t-popconfirm>
              </div>
            </header>

            <t-alert
              v-if="lineCapacityChecks.get(line.localKey)?.message"
              :theme="lineCapacityChecks.get(line.localKey)?.blocking ? 'error' : 'info'"
              :message="lineCapacityChecks.get(line.localKey)?.message"
            />

            <div class="plan-line-card__controls">
              <div class="plan-form__field">
                <label class="jg-field-label">表外付款来源（不含预付款）</label>
                <t-select
                  :model-value="line.sourceType"
                  :options="paymentPlanSourceOptionsForSubject('affiliate', line.allowedSourceTypes)"
                  size="medium"
                  aria-label="表外付款来源"
                  data-testid="affiliate-source-select"
                  @update:model-value="(val: PaymentPlanSourceType) => handleSourceTypeChange(line, val)"
                />
              </div>

              <div class="plan-form__field">
                <div class="plan-line-card__amount-label-row">
                  <label class="jg-field-label">
                    本次申请金额<span class="jg-required-mark" aria-hidden="true">*</span>
                  </label>
                  <t-button
                    v-if="line.maxPayableCents && safeBigInt(line.maxPayableCents) > 0n"
                    size="small"
                    variant="text"
                    theme="primary"
                    @click="fillMaxPayable(line)"
                  >
                    填满可付（{{ formatPlanMoney(line.maxPayableCents) }}）
                  </t-button>
                </div>
                <JgMoneyInput
                  v-model="line.requestedAmountCents"
                  unit="cents"
                  required
                  :show-rmb-hint="false"
                  aria-label="表外本次申请金额"
                />
              </div>

              <div class="plan-form__field">
                <label class="jg-field-label">行备注（选填）</label>
                <t-input
                  v-model="line.remark"
                  placeholder="选填付款备注"
                  aria-label="表外行备注"
                />
              </div>
            </div>

            <div
              v-if="requiresMatterAndExplanationForSource(line.sourceType)"
              class="plan-line-card__matter-grid"
            >
              <div class="plan-form__field">
                <label class="jg-field-label">
                  付款事项<span class="jg-required-mark" aria-hidden="true">*</span>
                </label>
                <t-input
                  v-model="line.paymentMatter"
                  placeholder="请简述本笔表外直接付款事项"
                  aria-label="表外付款事项"
                />
              </div>
              <div class="plan-form__field">
                <label class="jg-field-label">
                  金额计算说明<span class="jg-required-mark" aria-hidden="true">*</span>
                </label>
                <t-input
                  v-model="line.amountCalculationExplanation"
                  placeholder="请说明金额计算依据"
                  aria-label="表外金额计算说明"
                />
              </div>
            </div>
            <div
              v-if="expandedLineKeys.has(line.localKey)"
              class="plan-line-card__expand"
            >
              <div class="plan-line-card__facts">
                <span>合同额：<strong class="jg-money">{{ formatPlanMoney(line.contractAmountCents) }}</strong></span>
                <span>累计结算：<strong class="jg-money">{{ formatPlanMoney(line.settledAmountCents) }}</strong></span>
                <span>累计已付：<strong class="jg-money">{{ formatPlanMoney(line.paidAmountCents) }}</strong></span>
                <span>在途占额：<strong class="jg-money">{{ formatPlanMoney(line.inTransitAmountCents) }}</strong></span>
                <span v-if="line.latestSettlementCode">
                  最新结算：<strong class="jg-mono-code">{{ line.latestSettlementCode }}</strong>
                </span>
              </div>
              <p
                v-if="line.paymentAgreementText"
                class="plan-line-card__agreement"
              >
                <strong>合同付款约定原文：</strong>{{ line.paymentAgreementText }}
              </p>
              <div class="plan-line-card__links">
                <JgBusinessRecordLink
                  v-if="line.contractId"
                  :new-tab="true"
                  business-type="contract"
                  :record-id="line.contractId"
                  :version-id="line.contractVersionId"
                  label="新标签查看原合同"
                />
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 多人审批岗位实时预览 -->
      <section
        v-if="lines.length > 0"
        class="plan-form__roles jg-surface-panel"
        aria-label="预计多人审批岗位预览"
      >
        <div class="plan-form__roles-head">
          <strong>预计本轮多人审批岗位（自动按合同类型合并并集，每人仅签 1 次）</strong>
        </div>
        <div class="plan-form__roles-list">
          <JgStatusTag
            v-for="role in liveApprovalRoles"
            :key="role.roleKey"
            :label="role.label"
            :tone="role.conditional ? 'primary' : 'default'"
            :dot="false"
          />
        </div>
      </section>

      <PaymentPlanCandidateDialog
        v-model:visible="candidateDialogVisible"
        :our-company-candidates="candidates?.ourCompanyCandidates ?? []"
        :affiliate-candidates="candidates?.affiliateCandidates ?? []"
        :hide-affiliate-section="hideAffiliateSection"
        :existing-our-company-ids="
          ourCompanyLines.map((l) => l.contractId).filter((id): id is string => Boolean(id))
        "
        :existing-affiliate-ledger-ids="
          affiliateLines
            .map((l) => resolveAffiliateCandidateKey(l))
            .filter((id): id is string => Boolean(id))
        "
        @confirm="handleAddCandidates"
      />
    </template>
    </template>

    <template
      v-if="!submittedResult && !blockedCreateReason && !loadError"
      #footer
    >
      <JgFormActionBar
        :missing-count="missingRequiredItems.length"
        :missing-items="missingRequiredItems"
        :amount-cents="ourCompanyTotalCents"
        amount-label="表内计划合计"
        :draft-hint="!isEditMode ? '「暂存填写进度」保存在个人草稿箱；「保存计划草稿」将生成正式计划草稿单进入台账。' : ''"
        cancel-label="取消"
        draft-label="保存计划草稿"
        :show-draft="true"
        primary-label="保存并提交审批"
        :busy="saving || submitting"
        :draft-loading="saving"
        :primary-loading="submitting"
        :disabled="lines.length === 0"
        @cancel="handleBack"
        @save-draft="handleSaveDraftPlan"
        @submit="requestSubmitConfirm"
      />
    </template>

    <t-dialog
      attach="body"
      v-model:visible="submitConfirmVisible"
      header="确认提交审批"
      width="min(92vw, 440px)"
      :confirm-btn="{ content: '确认提交审批', theme: 'primary', loading: submitting }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      @confirm="confirmSaveAndSubmit"
    >
      <p>提交后将立即锁定关联合同可付额度并启动全体多人审批，确认提交吗？</p>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="projectSwitchDialogVisible"
      header="确认切换所属项目"
      width="min(92vw, 480px)"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      data-testid="plan-project-switch-dialog"
      @confirm="confirmProjectSwitch"
      @cancel="cancelProjectSwitch"
      @close="cancelProjectSwitch"
    >
      <p>切换项目将自动清空原项目下的资金计划明细并重新拉取目标项目可付合同，确认切换？</p>
    </t-dialog>
  </JgActionPageShell>
</template>

<style scoped>
.plan-form__section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
}

.plan-form__section > .jg-panel-header {
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.plan-form__section > .jg-panel-header h2 {
  min-width: 0;
  overflow-wrap: anywhere;
}

.plan-form__header-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
}

.plan-form__field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.plan-form__field--wide {
  grid-column: 1 / -1;
}

.plan-form__health-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  border-color: var(--jg-color-danger);
  background: var(--jg-color-bg-danger-soft);
}

.plan-form__health-copy {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.plan-form__health-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.plan-form__picker-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.plan-form__picker-left,
.plan-form__batch-account {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.plan-form__batch-account :deep(.t-select__wrap) {
  flex: 0 1 220px;
  width: 220px;
  max-width: 100%;
  min-width: 0;
}

.plan-form__picker-hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.plan-form__empty {
  padding: var(--jg-space-xl);
  text-align: center;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.plan-form__lines {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
}

.plan-line-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
}

.plan-line-card--danger {
  border-color: var(--jg-color-danger);
}

.plan-line-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.plan-line-card__identity,
.plan-line-card__head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}

.plan-line-card__index {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.plan-line-card__payee {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.plan-line-card__code,
.plan-line-card__contract {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.plan-line-card__controls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: var(--jg-space-md);
}

.plan-line-card__amount-label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}

.plan-line-card__matter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--jg-space-md);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.plan-line-card__expand {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.plan-line-card__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.plan-line-card__agreement {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.plan-line-card__links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.plan-form__roles {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-lg);
}

.plan-form__roles-head {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}

.plan-form__roles-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .plan-form__header-grid,
  .plan-form__lines {
    padding: var(--jg-space-md);
  }

  .plan-form__batch-account :deep(.t-select__wrap) {
    flex: 1 1 100%;
    width: 100%;
  }

  .plan-form__section > .jg-panel-header {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
