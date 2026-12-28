<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { PrimaryTableCol } from "tdesign-vue-next";
import {
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
  type PaymentPlanDetailResponse,
  type PaymentPlanItemDetail
} from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import {
  approvePaymentPlan,
  deletePaymentPlan,
  fetchPaymentPlanDetail,
  rejectPaymentPlan,
  submitPaymentPlan,
  withdrawPaymentPlan
} from "../../api/payment-plan.api";
import { downloadApprovalForm } from "../../api/private-file.api";
import { useAuthStore } from "../../auth/auth.store";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import type { ApprovalProgress } from "../../api/approval-progress.api";
import ApprovalRejectionBanner, {
  type ApprovalRejectionNotice
} from "../../components/ApprovalRejectionBanner.vue";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import DutySmsStatusPanel from "../../components/DutySmsStatusPanel.vue";
import JgApprovalDetailShell from "../../components/JgApprovalDetailShell.vue";
import JgApprovalRiskSummaryCard from "../../components/JgApprovalRiskSummaryCard.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import JgDetailHeader from "../../components/JgDetailHeader.vue";
import JgInlineApprovalPanel, {
  type InlineApprovalDecisionOutcome,
  type JgInlineApprovalActionPayload
} from "../../components/JgInlineApprovalPanel.vue";
import JgMobileStickyActionBar from "../../components/JgMobileStickyActionBar.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { useElementInViewport } from "../../composables/useElementInViewport";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastError, toastSuccess } from "../../lib/feedback-toast";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import { printPdfBlob } from "../../lib/pdf-print";
import { buildRecordPageTitle, usePageTitle } from "../../lib/use-page-title";
import PaymentPlanBalanceOverview from "./components/PaymentPlanBalanceOverview.vue";
import PaymentPlanMobileItemCards from "./components/PaymentPlanMobileItemCards.vue";
import {
  formatPlanMoney,
  paymentPlanPeriodLabel,
  paymentPlanSourceLabel,
  paymentPlanStatusLabel,
  paymentPlanStatusTone,
  safeBigInt
} from "./payment-plan.helpers";

const LayoutPdfPreview = defineAsyncComponent(
  () => import("../../components/files/LayoutPdfPreview.vue")
);

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();

const planId = computed(() =>
  typeof route.params.planId === "string" ? route.params.planId.trim() : ""
);

const loading = ref(false);
const loadError = ref("");
const detail = ref<PaymentPlanDetailResponse | null>(null);
const actionBusy = ref<"" | "submit" | "withdraw" | "delete" | "approve" | "reject" | "pdf">("");
const headerApprovalDocAvailable = ref(false);
const approvalError = ref("");
const approvalErrorCode = ref<string | null>(null);
const latestApprovalFlow = ref<ApprovalProgress | null>(null);
const inlineApprovalSectionRef = ref<HTMLElement | null>(null);
const inlineApprovalPanelRef = ref<{
  completeDecision?: (outcome?: InlineApprovalDecisionOutcome) => void;
  reset?: () => void;
} | null>(null);
let loadRequestSeq = 0;
let lastProgressSyncKey = "";

function readStructuredErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

function clearApprovalError() {
  approvalError.value = "";
  approvalErrorCode.value = null;
}

function isApprovalFlowActive(flow: ApprovalProgress): boolean {
  return flow.status === "in_progress" || flow.status === "approval_pending";
}

function handleApprovalProgressLoaded(flow: ApprovalProgress | null) {
  latestApprovalFlow.value = flow;
  if (!flow || !canReviewNow.value || loading.value || Boolean(actionBusy.value)) {
    return;
  }
  const expectedApprovalInstanceId = plan.value?.currentApprovalInstanceId ?? "";
  if (expectedApprovalInstanceId && flow.id && flow.id !== expectedApprovalInstanceId) return;
  const flowStaleForReview = !isApprovalFlowActive(flow) || !flow.canHandle;
  if (!flowStaleForReview) return;
  const syncKey = `${plan.value?.id ?? planId.value}:${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.canHandle}:${flow.updatedAt ?? ""}`;
  if (lastProgressSyncKey === syncKey) return;
  lastProgressSyncKey = syncKey;
  void loadDetail();
}

function getContinuousApprovalStoreSafe() {
  try {
    return useContinuousApprovalStore();
  } catch {
    return null;
  }
}

async function notifyPaymentPlanContinuousApprovalCompleted(action: string, targetPlanId: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) return;
  await store.notifyActionCompleted(
    {
      action,
      businessType: "project_fund_plan",
      businessId: targetPlanId,
      routeFullPath: route.fullPath
    },
    { userId: auth.user?.id }
  );
}

async function checkPaymentPlanStolenError(error: unknown, fallbackMessage: string, action: string) {
  const store = getContinuousApprovalStoreSafe();
  if (!store) {
    return {
      handledAsStolen: false,
      errorMessage: formatUnknownApiError(error, fallbackMessage)
    };
  }
  return store.handleActionErrorAndCheckStolen(error, {
    action,
    businessType: "project_fund_plan",
    businessId: plan.value?.id || planId.value,
    routeFullPath: route.fullPath
  });
}
const refreshCounter = ref(0);

// Desktop inline expand keys (NO Drawer!)
const expandedOurRowIds = ref<Set<string>>(new Set());
const expandedAffRowIds = ref<Set<string>>(new Set());

// Delete / Void sensitive dialog
const deleteDialogVisible = ref(false);
const deleteDialogError = ref("");

// Withdraw confirmation dialog (reason optional, no password)
const withdrawDialogVisible = ref(false);
const withdrawReason = ref("");
const withdrawDialogError = ref("");

// PDF inline preview dialog
const pdfPreviewVisible = ref(false);
const pdfPreviewLoading = ref(false);
const pdfPreviewError = ref("");
const pdfPreviewUrl = ref("");
const pdfPreviewBlob = ref<Blob | null>(null);
let pdfAbortController: AbortController | null = null;

const plan = computed(() => detail.value?.plan ?? null);
const actions = computed(() => detail.value?.availableActions ?? null);

usePageTitle(
  () =>
    plan.value
      ? buildRecordPageTitle({
          code: plan.value.code,
          name: plan.value.title,
          fallback: "项目资金计划详情"
        })
      : "项目资金计划详情",
  { fallback: "项目资金计划详情" }
);

const rejectionNotice = computed<ApprovalRejectionNotice | null>(() => {
  const banner = detail.value?.rejectionBanner;
  if (!banner) return null;
  return {
    nodeName: "资金计划多人审批",
    actorName: banner.rejectedByUserName,
    comment: banner.reason,
    actedAt: banner.rejectedAt,
    canResubmit: Boolean(actions.value?.canEdit)
  };
});

const canReviewNow = computed(() =>
  Boolean(actions.value?.canApprove || actions.value?.canReject)
);

const inlineApprovalViewportResetKey = computed(
  () => `${planId.value}:${plan.value?.currentApprovalInstanceId ?? ""}:${refreshCounter.value}`
);
const { isInViewport: inlineApprovalInView } = useElementInViewport(inlineApprovalSectionRef, {
  enabled: canReviewNow,
  resetKey: inlineApprovalViewportResetKey
});

const inlineApprovalResetKey = computed(
  () =>
    `${planId.value}:${plan.value?.currentApprovalInstanceId ?? ""}:${headerCurrentNode.value}:${refreshCounter.value}`
);

const headerCurrentNode = computed(() => {
  if (!plan.value) return "—";
  if (plan.value.status === "in_approval") {
    const progress = detail.value?.approvalProgress as
      | { nodes?: Array<{ name?: string; completed?: boolean }> }
      | null
      | undefined;
    const pendingNode = progress?.nodes?.find((node) => !node.completed && node.name?.trim());
    if (pendingNode?.name) {
      return pendingNode.name.trim();
    }
    return "多人审批办理中";
  }
  if (plan.value.status === "draft") return "草稿编制";
  if (plan.value.status === "approved") return "审批已通过";
  if (plan.value.status === "rejected") return "已退回修改";
  if (plan.value.status === "withdrawn") return "已撤回";
  return "计划已作废";
});

const headerRequestedSummary = computed(() => {
  if (!plan.value) return "";
  if (plan.value.hideAffiliateSection) {
    return `表内 ${formatPlanMoney(plan.value.ourCompanyTotalCents, "¥0.00")}`;
  }
  return `表内 ${formatPlanMoney(plan.value.ourCompanyTotalCents, "¥0.00")} · 表外 ${formatPlanMoney(plan.value.affiliateTotalCents, "¥0.00")}`;
});

const headerNextStep = computed(() => {
  if (!plan.value || !actions.value) return "—";
  if (actions.value.canApprove || actions.value.canReject) return "待你办理多人审批";
  if (plan.value.status === "draft") return "待编制人提交多人审批";
  if (plan.value.status === "rejected") return "已退回，可修改明细后重提";
  if (plan.value.status === "withdrawn") return "已撤回，可修改后重新提交";
  if (plan.value.status === "in_approval") return "等待各审批岗位完成签批";
  if (plan.value.status === "approved") return "已通过，子付款单已分流进入实付链路";
  return "计划已作废";
});

const mobileStickySummary = computed(() => {
  if (!plan.value) return "";
  const ourText = `表内 ${detail.value?.ourCompanyItems.length ?? 0} 笔 ${formatPlanMoney(plan.value.ourCompanyTotalCents, "¥0.00")}`;
  if (plan.value.hideAffiliateSection) return ourText;
  return `${ourText}｜表外 ${detail.value?.affiliateItems.length ?? 0} 笔 ${formatPlanMoney(plan.value.affiliateTotalCents, "¥0.00")}`;
});

const ourCompanyColumns: PrimaryTableCol<PaymentPlanItemDetail>[] = [
  { colKey: "lineNo", title: "#", width: 52, align: "center" },
  { colKey: "payeeAndContract", title: "收款方 / 合同", minWidth: 210 },
  { colKey: "sourceType", title: "付款来源", width: 132 },
  { colKey: "plannedPayerAccountNameSnapshot", title: "拟出款账户", width: 170 },
  { colKey: "maxPayableCents", title: "实时可付参考", width: 140, align: "right" },
  { colKey: "requestedAmountCents", title: "本次申请", width: 144, align: "right" },
  { colKey: "execution", title: "批后子单 / 实付", width: 164 },
  { colKey: "detailToggle", title: "依据与原单", width: 112, align: "right" }
];

const affiliateColumns: PrimaryTableCol<PaymentPlanItemDetail>[] = [
  { colKey: "lineNo", title: "#", width: 52, align: "center" },
  { colKey: "payeeAndContract", title: "收款方 / 表外合同", minWidth: 220 },
  { colKey: "sourceType", title: "付款来源", width: 152 },
  { colKey: "maxPayableCents", title: "实时可付参考", width: 144, align: "right" },
  { colKey: "requestedAmountCents", title: "本次申请", width: 144, align: "right" },
  { colKey: "execution", title: "批后子单 / 登记", width: 168 },
  { colKey: "detailToggle", title: "依据与原单", width: 112, align: "right" }
];

function isOverMax(item: PaymentPlanItemDetail): boolean {
  if (item.maxPayableCents === null || item.maxPayableCents === undefined) return false;
  return safeBigInt(item.requestedAmountCents) > safeBigInt(item.maxPayableCents);
}

function toggleDesktopRow(subject: "our_company" | "affiliate", id: string) {
  const target = subject === "our_company" ? expandedOurRowIds : expandedAffRowIds;
  const next = new Set(target.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  target.value = next;
}

function childPaymentStatusLabel(status: string | null): string {
  switch (status) {
    case "approval_pending":
      return "审批中";
    case "approved_pending_payment":
      return "已批待付";
    case "partially_paid":
      return "部分实付";
    case "paid":
      return "已付清";
    case "rejected":
      return "已驳回";
    case "withdrawn":
      return "已撤回";
    default:
      return "未生成";
  }
}

async function loadDetail() {
  const targetPlanId = planId.value;
  if (!targetPlanId) return;
  const requestSeq = ++loadRequestSeq;
  const isCurrentRequest = () =>
    requestSeq === loadRequestSeq && planId.value === targetPlanId;
  loading.value = true;
  loadError.value = "";
  try {
    const loaded = await fetchPaymentPlanDetail(targetPlanId);
    if (!isCurrentRequest()) return;
    detail.value = loaded;
    refreshCounter.value += 1;
  } catch (error) {
    if (!isCurrentRequest()) return;
    loadError.value = formatUnknownApiError(error, "加载项目资金计划详情失败");
  } finally {
    if (isCurrentRequest()) {
      loading.value = false;
    }
  }
}

function goEdit() {
  if (!plan.value) return;
  void router.push(`/项目资金计划/${encodeURIComponent(plan.value.id)}/编辑`);
}

function scrollToApprovalPanel() {
  const target =
    inlineApprovalSectionRef.value ?? document.getElementById("plan-approval-panel");
  if (target) {
    target.scrollIntoView?.({ behavior: "smooth", block: "start" });
    target.focus?.({ preventScroll: true });
  }
}

function openDeleteDialog() {
  if (!plan.value || !actions.value?.canDeleteOrVoid || actionBusy.value) return;
  deleteDialogError.value = "";
  deleteDialogVisible.value = true;
}

async function submitPaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof submitPaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canSubmit;
  if (!operationAllowed) throw new Error("当前状态或岗位无权提交审批");
  return submitPaymentPlan(id, payload);
}

async function withdrawPaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof withdrawPaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canWithdraw;
  if (!operationAllowed) throw new Error("当前状态或岗位无权撤回审批");
  return withdrawPaymentPlan(id, payload);
}

async function deletePaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof deletePaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canDeleteOrVoid;
  if (!operationAllowed) throw new Error("当前状态或岗位无权删除或作废资金计划");
  return deletePaymentPlan(id, payload);
}

async function approvePaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof approvePaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canApprove;
  if (!operationAllowed) throw new Error("当前状态或岗位无权审批通过");
  return approvePaymentPlan(id, payload);
}

async function rejectPaymentPlanWithCapability(
  id: string,
  payload: Parameters<typeof rejectPaymentPlan>[1]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canReject;
  if (!operationAllowed) throw new Error("当前状态或岗位无权驳回该计划");
  return rejectPaymentPlan(id, payload);
}

async function previewPaymentPlanPdfWithCapability(
  id: string,
  body: Parameters<typeof downloadApprovalForm>[2],
  options: Parameters<typeof downloadApprovalForm>[3]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canPreviewPdf;
  if (!operationAllowed) throw new Error("当前状态或岗位无权预览审批单");
  return downloadApprovalForm(PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE, id, body, options);
}

async function downloadPaymentPlanPdfWithCapability(
  id: string,
  body: Parameters<typeof downloadApprovalForm>[2]
) {
  const capability = await fetchPaymentPlanDetail(id);
  const operationAllowed = capability.availableActions.canDownloadPdf;
  if (!operationAllowed) throw new Error("当前状态或岗位无权下载汇总审批单 PDF");
  return downloadApprovalForm(PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE, id, body);
}

async function handleSubmit() {
  if (!plan.value || !actions.value?.canSubmit || actionBusy.value) return;
  actionBusy.value = "submit";
  try {
    detail.value = await submitPaymentPlanWithCapability(plan.value.id, {
      expectedUpdatedAt: plan.value.updatedAt
    });
    refreshCounter.value += 1;
    toastSuccess("已提交项目资金计划多人审批");
  } catch (error) {
    toastError(formatUnknownApiError(error, "提交审批失败"));
  } finally {
    actionBusy.value = "";
  }
}

function openWithdrawDialog() {
  if (!plan.value || !actions.value?.canWithdraw || actionBusy.value) return;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  withdrawDialogVisible.value = true;
}

function closeWithdrawDialog() {
  if (actionBusy.value === "withdraw") return;
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
}

async function handleWithdraw() {
  if (!plan.value || !actions.value?.canWithdraw || actionBusy.value) return;
  actionBusy.value = "withdraw";
  withdrawDialogError.value = "";
  try {
    const payload = withdrawReason.value.trim()
      ? { reason: withdrawReason.value.trim() }
      : {};
    detail.value = await withdrawPaymentPlanWithCapability(plan.value.id, payload);
    withdrawDialogVisible.value = false;
    withdrawReason.value = "";
    clearApprovalError();
    inlineApprovalPanelRef.value?.reset?.();
    refreshCounter.value += 1;
    toastSuccess("已撤回至草稿状态，关联合同占额已释放，可点击「编辑计划」修改重提");
  } catch (error) {
    withdrawDialogError.value = formatUnknownApiError(error, "撤回失败");
  } finally {
    actionBusy.value = "";
  }
}

async function handleConfirmDeleteOrVoid(values: { reason: string }) {
  if (!plan.value || !actions.value?.canDeleteOrVoid || actionBusy.value) return;
  actionBusy.value = "delete";
  deleteDialogError.value = "";
  try {
    const result = await deletePaymentPlanWithCapability(plan.value.id, {
      reason: values.reason || undefined
    });
    deleteDialogVisible.value = false;
    if (result.deleted) {
      toastSuccess("草稿已删除");
      await router.push("/项目资金计划");
    } else {
      toastSuccess("资金计划已作废");
      await loadDetail();
    }
  } catch (error) {
    deleteDialogError.value = formatUnknownApiError(error, "删除或作废资金计划失败");
  } finally {
    actionBusy.value = "";
  }
}

async function handleApprove(payload: JgInlineApprovalActionPayload) {
  if (!plan.value || !actions.value?.canApprove || actionBusy.value) return;
  const targetPlanId = plan.value.id;
  actionBusy.value = "approve";
  clearApprovalError();
  let updated: PaymentPlanDetailResponse;
  try {
    updated = await approvePaymentPlanWithCapability(targetPlanId, {
      comment: payload.comment || undefined,
      selfReviewReason: payload.selfReviewReason || undefined,
      confirmationPassword: payload.confirmationPassword || undefined,
      expectedApprovalInstanceId: plan.value.currentApprovalInstanceId ?? undefined
    });
  } catch (error) {
    const stolenCheck = await checkPaymentPlanStolenError(error, "审批通过失败", "approve");
    if (stolenCheck.handledAsStolen) {
      clearApprovalError();
      inlineApprovalPanelRef.value?.completeDecision?.("stolen");
      return;
    }
    approvalError.value = stolenCheck.errorMessage;
    approvalErrorCode.value = readStructuredErrorCode(error);
    return;
  } finally {
    actionBusy.value = "";
  }

  detail.value = updated;
  refreshCounter.value += 1;
  clearApprovalError();
  inlineApprovalPanelRef.value?.completeDecision?.("succeeded");
  toastSuccess("审批已通过");
  try {
    await notifyPaymentPlanContinuousApprovalCompleted("approve", targetPlanId);
  } catch {
    // 审批已成功落库，连续审批队列通知失败不回显假失败报错
  }
}

async function handleReject(payload: JgInlineApprovalActionPayload) {
  if (!plan.value || !actions.value?.canReject || actionBusy.value) return;
  const targetPlanId = plan.value.id;
  actionBusy.value = "reject";
  clearApprovalError();
  const isPrevious = payload.returnTarget === "previous";
  const action = isPrevious ? "return_to_previous" : "reject";
  let updated: PaymentPlanDetailResponse;
  try {
    updated = await rejectPaymentPlanWithCapability(targetPlanId, {
      reason: payload.comment,
      expectedApprovalInstanceId: plan.value.currentApprovalInstanceId ?? undefined,
      ...(isPrevious ? { decision: "return_to_previous" } : {})
    });
  } catch (error) {
    const stolenCheck = await checkPaymentPlanStolenError(error, "驳回失败", action);
    if (stolenCheck.handledAsStolen) {
      clearApprovalError();
      inlineApprovalPanelRef.value?.completeDecision?.("stolen");
      return;
    }
    approvalError.value = stolenCheck.errorMessage;
    approvalErrorCode.value = readStructuredErrorCode(error);
    return;
  } finally {
    actionBusy.value = "";
  }

  detail.value = updated;
  refreshCounter.value += 1;
  clearApprovalError();
  inlineApprovalPanelRef.value?.completeDecision?.("succeeded");
  toastSuccess(isPrevious ? "已退回上一审批节点重审" : "已驳回并退回原制单人修改");
  try {
    await notifyPaymentPlanContinuousApprovalCompleted(action, targetPlanId);
  } catch {
    // 审批已成功落库，连续审批队列通知失败不回显假失败报错
  }
}

function revokePdfPreview() {
  pdfAbortController?.abort();
  pdfAbortController = null;
  if (pdfPreviewUrl.value) {
    URL.revokeObjectURL(pdfPreviewUrl.value);
    pdfPreviewUrl.value = "";
  }
  pdfPreviewBlob.value = null;
}

async function loadPdfPreview() {
  if (!plan.value) return;
  revokePdfPreview();
  const controller = new AbortController();
  pdfAbortController = controller;
  pdfPreviewLoading.value = true;
  pdfPreviewError.value = "";
  try {
    const { blob } = await previewPaymentPlanPdfWithCapability(
      plan.value.id,
      {
        disposition: "inline",
        ...(plan.value.currentApprovalInstanceId
          ? { expectedApprovalInstanceId: plan.value.currentApprovalInstanceId }
          : {})
      },
      { save: false, signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    pdfPreviewBlob.value = blob;
    pdfPreviewUrl.value = URL.createObjectURL(blob);
  } catch (error) {
    if (!controller.signal.aborted) {
      pdfPreviewError.value = formatUnknownApiError(error, "审批单预览读取失败，请重试");
    }
  } finally {
    if (pdfAbortController === controller) {
      pdfPreviewLoading.value = false;
    }
  }
}

function openPdfPreview() {
  if (!actions.value?.canPreviewPdf) return;
  pdfPreviewVisible.value = true;
  void loadPdfPreview();
}

function closePdfPreview() {
  pdfPreviewVisible.value = false;
  revokePdfPreview();
}

async function handleDownloadPdf() {
  if (!plan.value || !actions.value?.canDownloadPdf || actionBusy.value) return;
  actionBusy.value = "pdf";
  try {
    await downloadPaymentPlanPdfWithCapability(plan.value.id, {
      disposition: "attachment",
      ...(plan.value.currentApprovalInstanceId
        ? { expectedApprovalInstanceId: plan.value.currentApprovalInstanceId }
        : {})
    });
  } catch (error) {
    toastError(formatUnknownApiError(error, "下载汇总审批单 PDF 失败"));
  } finally {
    actionBusy.value = "";
  }
}

function printPdfPreview() {
  if (pdfPreviewBlob.value) {
    printPdfBlob(pdfPreviewBlob.value);
  }
}

function openPdfPreviewInNewTab() {
  if (pdfPreviewBlob.value) {
    openBlobInNewTab(pdfPreviewBlob.value);
  }
}

watch(planId, () => {
  loadRequestSeq += 1;
  lastProgressSyncKey = "";
  clearApprovalError();
  inlineApprovalPanelRef.value?.reset?.();
  latestApprovalFlow.value = null;
  deleteDialogVisible.value = false;
  deleteDialogError.value = "";
  withdrawDialogVisible.value = false;
  withdrawReason.value = "";
  withdrawDialogError.value = "";
  closePdfPreview();
  detail.value = null;
  void loadDetail();
});

onMounted(() => {
  void loadDetail();
});

onBeforeUnmount(() => {
  loadRequestSeq += 1;
  revokePdfPreview();
});
</script>

<template>
  <JgApprovalDetailShell
    class="plan-detail-page jg-responsive-detail"
    :loading="loading && !detail"
    loading-label="正在读取项目资金计划详情"
    loading-description="正在读取表内/表外明细、账户余额测算与多人审批进度，请稍候。"
    :skeleton-tab-count="3"
  >
    <template #header>
      <JgDetailHeader
        v-if="plan"
        :business-code="plan.code"
        :title="plan.title"
        :status="paymentPlanStatusLabel(plan.status)"
        :status-tone="paymentPlanStatusTone(plan.status)"
        :owner="plan.createdByUserName || '—'"
        :current-node="headerCurrentNode"
        :next-step="headerNextStep"
        :requested-amount="headerRequestedSummary"
        amount-label="本期分板块小计"
        :primary-action-label="canReviewNow ? '去办理审批' : ''"
        @primary-action="scrollToApprovalPanel"
      >
        <template #actions>
          <t-button
            variant="outline"
            @click="router.push('/项目资金计划')"
          >
            返回台账
          </t-button>

          <t-button
            v-if="actions?.canEdit"
            theme="primary"
            variant="outline"
            data-testid="plan-detail-edit-btn"
            @click="goEdit"
          >
            编辑计划
          </t-button>

          <t-popconfirm
            v-if="actions?.canSubmit"
            theme="default"
            content="提交后将锁定关联合同可付额度并启动多人审批，确认提交吗？"
            confirm-btn="确认提交"
            cancel-btn="取消"
            @confirm="handleSubmit"
          >
            <t-button
              theme="primary"
              :loading="actionBusy === 'submit'"
              data-testid="plan-detail-submit-btn"
            >
              提交审批
            </t-button>
          </t-popconfirm>

          <t-button
            v-if="actions?.canWithdraw"
            theme="warning"
            variant="outline"
            :loading="actionBusy === 'withdraw'"
            data-testid="plan-detail-withdraw-btn"
            @click="openWithdrawDialog"
          >
            撤回审批
          </t-button>

          <ApprovalDocumentDownload
            :business-type="PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE"
            :business-id="plan.id"
            :approval-instance-id="plan.currentApprovalInstanceId ?? undefined"
            :refresh-key="`${plan.status}:${refreshCounter}`"
            @availability-change="headerApprovalDocAvailable = $event.available"
          />

          <t-button
            v-if="!headerApprovalDocAvailable && actions?.canPreviewPdf"
            variant="outline"
            data-testid="plan-detail-preview-pdf-btn"
            @click="openPdfPreview"
          >
            {{ plan.status === "in_approval" ? "预览审批单（审批中水印）" : "预览汇总审批单" }}
          </t-button>

          <t-button
            v-if="!headerApprovalDocAvailable && actions?.canDownloadPdf"
            theme="primary"
            variant="outline"
            :loading="actionBusy === 'pdf'"
            data-testid="plan-detail-download-pdf-btn"
            @click="handleDownloadPdf"
          >
            下载汇总审批单 PDF
          </t-button>

          <t-button
            v-if="actions?.canDeleteOrVoid"
            theme="danger"
            variant="text"
            data-testid="plan-detail-delete-btn"
            @click="openDeleteDialog"
          >
            {{ plan.submissionCount === 0 ? "删除草稿" : "作废计划" }}
          </t-button>
        </template>
      </JgDetailHeader>
    </template>

    <BusinessFeedback
      v-if="loadError"
      state="error"
      title="项目资金计划读取失败"
      :description="loadError"
      action-label="重新加载"
      @action="loadDetail"
    />

    <template v-if="detail && plan">
      <JgApprovalRiskSummaryCard
        :business-type="PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE"
        :business-id="plan.id"
        :refresh-key="`${plan.status}:${refreshCounter}`"
      />

      <ApprovalRejectionBanner
        v-if="rejectionNotice"
        :active="plan.status === 'rejected'"
        :rejection="rejectionNotice"
      >
        <template
          v-if="actions?.canEdit"
          #actions
        >
          <t-button
            size="small"
            theme="primary"
            @click="goEdit"
          >
            一键修改并重提
          </t-button>
        </template>
      </ApprovalRejectionBanner>

      <DutySmsStatusPanel
        v-if="auth.user?.id && plan.currentApprovalInstanceId && plan.status === 'in_approval'"
        domain="approval-progress"
        label="资金计划审批待办短信"
        :business-id="plan.currentApprovalInstanceId"
      />

      <!-- 顶部余额测算与分板块小计（手机端默认折叠 1 张总览卡 + 手风琴展开） -->
      <PaymentPlanBalanceOverview
        :balance-preview="detail.balancePreview"
        :account-subtotals="detail.accountSubtotals"
        :our-company-total-cents="plan.ourCompanyTotalCents"
        :our-company-item-count="detail.ourCompanyItems.length"
        :affiliate-total-cents="plan.affiliateTotalCents"
        :affiliate-item-count="detail.affiliateItems.length"
        :hide-affiliate-section="plan.hideAffiliateSection"
        :collapsible-on-mobile="true"
      />

      <!-- 计划基本备注与元信息 -->
      <section
        class="plan-detail__meta-panel jg-surface-panel"
        aria-label="计划范围与补充说明"
      >
        <p class="plan-detail__remark">
          <strong>所属项目与周期：</strong>{{ plan.projectName }} · {{ paymentPlanPeriodLabel(plan.periodType) }}（{{ plan.periodStartDate }} 至 {{ plan.periodEndDate }}）
        </p>
        <p
          v-if="plan.remark"
          class="plan-detail__remark"
        >
          <strong>整体备注：</strong>{{ plan.remark }}
        </p>
        <p
          v-if="plan.voidReason"
          class="plan-detail__void-reason"
        >
          <strong>作废原因：</strong>{{ plan.voidReason }}
          <span v-if="plan.voidedAt">（{{ formatBeijingDateTime(plan.voidedAt) }}）</span>
        </p>
      </section>

      <!-- 板块一：我方公司付款（表内合同） -->
      <section
        class="plan-detail__section jg-surface-panel"
        aria-label="我方公司付款明细（表内）"
        data-testid="plan-detail-our-company-section"
      >
        <header class="jg-panel-header">
          <h2>板块一 · 我方公司付款（表内合同 · {{ detail.ourCompanyItems.length }} 笔）</h2>
          <strong class="jg-money--outflow">
            表内小计：{{ formatPlanMoney(plan.ourCompanyTotalCents, "¥0.00") }}
          </strong>
        </header>

        <div
          v-if="detail.ourCompanyItems.length === 0"
          class="plan-detail__empty"
        >
          本计划表无我方公司付款（表内）明细。
        </div>

        <template v-else>
          <!-- 桌面端精简表 + 行内展开详情 -->
          <div
            v-if="!isCompact"
            class="jg-table-region plan-detail__table-wrap"
          >
            <t-table
              row-key="id"
              size="small"
              :data="detail.ourCompanyItems"
              :columns="ourCompanyColumns"
              hover
            >
              <template #payeeAndContract="{ row }">
                <div class="plan-detail__cell-stack">
                  <strong>{{ row.payeeNameSnapshot }}</strong>
                  <span class="plan-detail__cell-sub">{{ row.contractNameSnapshot }}</span>
                </div>
              </template>
              <template #sourceType="{ row }">
                <t-tag
                  size="small"
                  variant="light"
                  :theme="row.sourceType === 'contract_advance' ? 'warning' : 'primary'"
                >
                  {{ paymentPlanSourceLabel(row.sourceType) }}
                </t-tag>
              </template>
              <template #plannedPayerAccountNameSnapshot="{ row }">
                {{ row.plannedPayerAccountNameSnapshot || "未指定" }}
              </template>
              <template #maxPayableCents="{ row }">
                <span :class="isOverMax(row) ? 'jg-money--risk' : 'jg-money--outflow'">
                  {{ formatPlanMoney(row.maxPayableCents) }}
                </span>
              </template>
              <template #requestedAmountCents="{ row }">
                <strong :class="isOverMax(row) ? 'jg-money--risk' : 'jg-money--outflow'">
                  {{ formatPlanMoney(row.requestedAmountCents) }}
                </strong>
              </template>
              <template #execution="{ row }">
                <div class="plan-detail__cell-stack">
                  <JgBusinessRecordLink
                    v-if="row.paymentRequestId"
                    :new-tab="true"
                    business-type="payment_request"
                    :record-id="row.paymentRequestId"
                    :label="row.paymentRequestCode || '查看子付款单'"
                    mono
                  />
                  <span class="plan-detail__cell-sub">
                    {{ childPaymentStatusLabel(row.paymentRequestStatus) }}
                    <template v-if="row.paidAmountCents && safeBigInt(row.paidAmountCents) > 0n">
                      · 已付 {{ formatPlanMoney(row.paidAmountCents) }}
                    </template>
                  </span>
                </div>
              </template>
              <template #detailToggle="{ row }">
                <t-button
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="toggleDesktopRow('our_company', row.id)"
                >
                  {{ expandedOurRowIds.has(row.id) ? "收起依据" : "展开依据" }}
                </t-button>
              </template>
            </t-table>

            <div
              v-for="item in detail.ourCompanyItems.filter((row) => expandedOurRowIds.has(row.id))"
              :key="`exp-our-${item.id}`"
              class="plan-detail__inline-expand"
            >
              <div class="plan-detail__inline-expand-head">
                <strong>#{{ item.lineNo }} {{ item.payeeNameSnapshot }} · 付款依据与原单穿透</strong>
                <div class="plan-detail__inline-links">
                  <JgBusinessRecordLink
                    v-if="item.contractId"
                    :new-tab="true"
                    business-type="contract"
                    :record-id="item.contractId"
                    :version-id="item.contractVersionId"
                    label="新标签查看已签合同与附件"
                  />
                  <JgBusinessRecordLink
                    v-if="item.settlementId"
                    :new-tab="true"
                    business-type="settlement"
                    :record-id="item.settlementId"
                    label="新标签查看关联结算"
                  />
                  <JgBusinessRecordLink
                    v-if="item.paymentRequestId"
                    :new-tab="true"
                    business-type="payment_request"
                    :record-id="item.paymentRequestId"
                    :label="`新标签查看子单 ${item.paymentRequestCode || ''}`"
                  />
                </div>
              </div>
              <p v-if="item.paymentMatter">
                <strong>付款事项：</strong>{{ item.paymentMatter }}
              </p>
              <p v-if="item.amountCalculationExplanation">
                <strong>金额计算说明：</strong>{{ item.amountCalculationExplanation }}
              </p>
              <p v-if="item.remark">
                <strong>行备注：</strong>{{ item.remark }}
              </p>
              <p v-if="item.remainingWithdrawnCents && safeBigInt(item.remainingWithdrawnCents) > 0n">
                <strong>已撤回未付余款：</strong>{{ formatPlanMoney(item.remainingWithdrawnCents) }}
              </p>
            </div>
          </div>

          <!-- 移动端 375px Tier A 紧凑 3 层卡片（单 DOM 切换，零横向滚动） -->
          <div
            v-else
            class="plan-detail__mobile-wrap"
          >
            <PaymentPlanMobileItemCards
              :items="detail.ourCompanyItems"
              subject-type="our_company"
              :project-id="plan.projectId"
            />
          </div>
        </template>
      </section>

      <!-- 板块二：施工企业付款（表外合同，自营项目隐藏） -->
      <section
        v-if="!plan.hideAffiliateSection"
        class="plan-detail__section jg-surface-panel"
        aria-label="施工企业付款明细（表外）"
        data-testid="plan-detail-affiliate-section"
      >
        <header class="jg-panel-header">
          <h2>板块二 · 施工企业付款（表外合同 · {{ detail.affiliateItems.length }} 笔）</h2>
          <strong class="jg-money--outflow">
            表外小计：{{ formatPlanMoney(plan.affiliateTotalCents, "¥0.00") }}
          </strong>
        </header>

        <div
          v-if="detail.affiliateItems.length === 0"
          class="plan-detail__empty"
        >
          本计划表无施工企业付款（表外）明细。
        </div>

        <template v-else>
          <div
            v-if="!isCompact"
            class="jg-table-region plan-detail__table-wrap"
          >
            <t-table
              row-key="id"
              size="small"
              :data="detail.affiliateItems"
              :columns="affiliateColumns"
              hover
            >
              <template #payeeAndContract="{ row }">
                <div class="plan-detail__cell-stack">
                  <strong>{{ row.payeeNameSnapshot }}</strong>
                  <span class="plan-detail__cell-sub">{{ row.contractNameSnapshot }}</span>
                </div>
              </template>
              <template #sourceType="{ row }">
                <t-tag
                  size="small"
                  variant="light"
                  theme="warning"
                >
                  {{ paymentPlanSourceLabel(row.sourceType) }}
                </t-tag>
              </template>
              <template #maxPayableCents="{ row }">
                <span :class="isOverMax(row) ? 'jg-money--risk' : 'jg-money--outflow'">
                  {{ formatPlanMoney(row.maxPayableCents) }}
                </span>
              </template>
              <template #requestedAmountCents="{ row }">
                <strong :class="isOverMax(row) ? 'jg-money--risk' : 'jg-money--outflow'">
                  {{ formatPlanMoney(row.requestedAmountCents) }}
                </strong>
              </template>
              <template #execution="{ row }">
                <div class="plan-detail__cell-stack">
                  <JgBusinessRecordLink
                    v-if="row.paymentRequestId"
                    :new-tab="true"
                    business-type="payment_request"
                    :record-id="row.paymentRequestId"
                    :label="row.paymentRequestCode || '查看表外子单'"
                    mono
                  />
                  <span class="plan-detail__cell-sub">
                    {{ childPaymentStatusLabel(row.paymentRequestStatus) }}
                    <template v-if="row.paidAmountCents && safeBigInt(row.paidAmountCents) > 0n">
                      · 已登记 {{ formatPlanMoney(row.paidAmountCents) }}
                    </template>
                  </span>
                </div>
              </template>
              <template #detailToggle="{ row }">
                <t-button
                  size="small"
                  variant="text"
                  theme="primary"
                  @click="toggleDesktopRow('affiliate', row.id)"
                >
                  {{ expandedAffRowIds.has(row.id) ? "收起依据" : "展开依据" }}
                </t-button>
              </template>
            </t-table>

            <div
              v-for="item in detail.affiliateItems.filter((row) => expandedAffRowIds.has(row.id))"
              :key="`exp-aff-${item.id}`"
              class="plan-detail__inline-expand"
            >
              <div class="plan-detail__inline-expand-head">
                <strong>#{{ item.lineNo }} {{ item.payeeNameSnapshot }} · 表外付款依据</strong>
                <div class="plan-detail__inline-links">
                  <JgBusinessRecordLink
                    v-if="item.contractId"
                    :new-tab="true"
                    business-type="contract"
                    :record-id="item.contractId"
                    :version-id="item.contractVersionId"
                    label="新标签查看已签合同与附件"
                  />
                  <JgBusinessRecordLink
                    v-if="item.settlementId"
                    :new-tab="true"
                    business-type="settlement"
                    :record-id="item.settlementId"
                    label="新标签查看关联结算"
                  />
                  <JgBusinessRecordLink
                    :new-tab="true"
                    business-type="project"
                    :record-id="plan.projectId"
                    label="新标签查看项目表外台账"
                  />
                  <JgBusinessRecordLink
                    v-if="item.paymentRequestId"
                    :new-tab="true"
                    business-type="payment_request"
                    :record-id="item.paymentRequestId"
                    :label="`新标签查看子单 ${item.paymentRequestCode || ''}`"
                  />
                </div>
              </div>
              <p v-if="item.paymentMatter">
                <strong>付款事项：</strong>{{ item.paymentMatter }}
              </p>
              <p v-if="item.amountCalculationExplanation">
                <strong>金额计算说明：</strong>{{ item.amountCalculationExplanation }}
              </p>
              <p v-if="item.remark">
                <strong>行备注：</strong>{{ item.remark }}
              </p>
            </div>
          </div>

          <div
            v-else
            class="plan-detail__mobile-wrap"
          >
            <PaymentPlanMobileItemCards
              :items="detail.affiliateItems"
              subject-type="affiliate"
              :project-id="plan.projectId"
            />
          </div>
        </template>
      </section>

      <!-- 行内多人审批区（支持本人发起密码自审） -->
      <div
        v-if="canReviewNow"
        id="plan-approval-panel"
        ref="inlineApprovalSectionRef"
        tabindex="-1"
        class="plan-detail__approval-anchor"
      >
        <JgInlineApprovalPanel
          ref="inlineApprovalPanelRef"
          :key="planId"
          :reset-key="inlineApprovalResetKey"
          title="项目资金计划多人审批"
          node-label="当前待办岗位"
          next-step-hint="表内与表外明细已核对；同意将留存您当前的手写签名，任意岗位驳回将整体退回制单人修改后重提。"
          :busy="actionBusy === 'approve' || actionBusy === 'reject'"
          :error="approvalError"
          :error-code="approvalErrorCode"
          :show-approve="Boolean(actions?.canApprove)"
          approve-label="同意通过"
          approve-confirm-text="确认同意通过本份项目资金计划？"
          :show-reject="Boolean(actions?.canReject)"
          reject-label="驳回修改"
          :reject-require-confirm="true"
          reject-confirm-text="驳回将终止本轮多人审批并退回原制单人修改明细，确认驳回吗？"
          :can-return-to-previous="Boolean(latestApprovalFlow?.canReturnToPrevious)"
          :requires-self-review="detail.requiresSelfPassword"
          test-id="plan-inline-approval-panel"
          @clear-error="clearApprovalError"
          @approve="handleApprove"
          @reject="handleReject"
        />
      </div>

      <!-- 多人审批进度与历史日志 -->
      <ApprovalProgressPanel
        :business-type="PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE"
        :business-id="plan.id"
        :instance-id="plan.currentApprovalInstanceId ?? undefined"
        :refresh-key="`${plan.status}:${refreshCounter}`"
        @loaded="handleApprovalProgressLoaded"
      />
    </template>

    <!-- 移动端吸底双大按钮直达签批区 -->
    <template
      v-if="canReviewNow"
      #mobile-sticky
    >
      <JgMobileStickyActionBar
        :visible="canReviewNow"
        :hidden-by-target="inlineApprovalInView"
        :summary-label="mobileStickySummary"
        primary-label="去审批通过"
        secondary-label="去驳回修改"
        :show-secondary="Boolean(actions?.canReject)"
        :primary-disabled="!actions?.canApprove"
        aria-label="资金计划移动端快捷签批栏"
        @primary="scrollToApprovalPanel"
        @secondary="scrollToApprovalPanel"
      />
    </template>

    <!-- 撤回审批确认弹窗（原因选填、免密码） -->
    <t-dialog
      v-model:visible="withdrawDialogVisible"
      attach="body"
      header="确认撤回项目资金计划审批？"
      width="min(92vw, 520px)"
      :confirm-btn="{ content: '确认撤回', theme: 'warning', loading: actionBusy === 'withdraw' }"
      :cancel-btn="{ content: '继续审批', disabled: actionBusy === 'withdraw' }"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="actionBusy !== 'withdraw'"
      data-testid="plan-detail-withdraw-dialog"
      @confirm="handleWithdraw"
      @cancel="closeWithdrawDialog"
      @close="closeWithdrawDialog"
    >
      <div class="plan-detail__withdraw-body">
        <p class="plan-detail__remark">
          撤回后计划将返回草稿状态并释放全部关联合同的在途占额，可修改后再重新提交（原因选填，免密码）。
        </p>
        <t-textarea
          v-model="withdrawReason"
          :autosize="{ minRows: 2, maxRows: 4 }"
          :maxlength="500"
          placeholder="填写撤回原因（选填，例如：拟付金额需调整）"
          aria-label="撤回原因"
        />
        <t-alert
          v-if="withdrawDialogError"
          theme="error"
          :message="withdrawDialogError"
        />
      </div>
    </t-dialog>

    <!-- 删除草稿 / 作废计划敏感确认弹窗 -->
    <SensitiveActionDialog
      v-model="deleteDialogVisible"
      :title="plan?.submissionCount === 0 ? '确认删除资金计划草稿？' : '确认作废项目资金计划？'"
      :description="
        plan?.submissionCount === 0
          ? '从未提交审批的纯草稿将直接删除，删除后不可恢复。'
          : '该计划曾提交过审批，作废后将永久保留审计记录且不可再次提交。'
      "
      :facts="
        plan
          ? [
              { label: '计划编号', value: plan.code },
              { label: '计划标题', value: plan.title },
              { label: '表内小计', value: formatPlanMoney(plan.ourCompanyTotalCents, '¥0.00') }
            ]
          : []
      "
      :confirm-text="plan?.submissionCount === 0 ? '确认删除' : '确认作废'"
      confirm-theme="danger"
      :require-reason="Boolean(plan && plan.submissionCount > 0)"
      reason-label="作废原因"
      :loading="actionBusy === 'delete'"
      :error="deleteDialogError"
      @clear-error="deleteDialogError = ''"
      @confirm="handleConfirmDeleteOrVoid"
    />

    <!-- 汇总审批单 PDF 在线预览弹窗（绝不印余额） -->
    <t-dialog
      :visible="pdfPreviewVisible"
      attach="body"
      mode="full-screen"
      class="plan-pdf-preview-dialog"
      dialog-class-name="plan-pdf-preview-viewer"
      :header="false"
      :footer="false"
      :close-btn="false"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="true"
      @close="closePdfPreview"
    >
      <div
        class="plan-pdf-preview"
        role="dialog"
        aria-modal="true"
        aria-label="项目资金计划审批单在线预览"
      >
        <header class="plan-pdf-preview__bar">
          <div class="plan-pdf-preview__title">
            <h2>
              {{
                plan?.status === "in_approval"
                  ? "项目资金计划审批单预览（审批中水印 · 不含账户余额）"
                  : "项目资金计划汇总审批单预览（不含账户余额）"
              }}
            </h2>
          </div>
          <div class="plan-pdf-preview__bar-actions">
            <t-button
              variant="outline"
              @click="closePdfPreview"
            >
              关闭预览
            </t-button>
          </div>
        </header>
        <div
          class="plan-pdf-preview__content"
          :aria-busy="pdfPreviewLoading"
        >
          <p
            v-if="pdfPreviewLoading"
            role="status"
            class="plan-pdf-preview__status"
          >
            正在生成审批单预览…
          </p>
          <div
            v-else-if="pdfPreviewError"
            class="plan-pdf-preview__status"
          >
            <t-alert
              theme="error"
              :message="pdfPreviewError"
            />
            <t-button
              variant="outline"
              @click="loadPdfPreview"
            >
              重试
            </t-button>
          </div>
          <LayoutPdfPreview
            v-else-if="pdfPreviewUrl"
            :url="pdfPreviewUrl"
            :blob="pdfPreviewBlob"
            context-label="项目资金计划审批单"
            allow-zoom
            full-height
          />
        </div>
        <footer class="plan-pdf-preview__footer">
          <div class="plan-pdf-preview__actions">
            <t-button
              variant="outline"
              @click="closePdfPreview"
            >
              关闭预览
            </t-button>
            <t-button
              variant="outline"
              :disabled="!pdfPreviewBlob || pdfPreviewLoading"
              @click="openPdfPreviewInNewTab"
            >
              新标签页阅读
            </t-button>
            <t-button
              variant="outline"
              :disabled="!pdfPreviewBlob || pdfPreviewLoading"
              @click="printPdfPreview"
            >
              打印
            </t-button>
            <t-button
              v-if="actions?.canDownloadPdf"
              theme="primary"
              :loading="actionBusy === 'pdf'"
              @click="handleDownloadPdf"
            >
              下载 PDF
            </t-button>
          </div>
        </footer>
      </div>
    </t-dialog>
  </JgApprovalDetailShell>
</template>

<style scoped>
.plan-detail-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
}

.plan-detail__meta-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md) var(--jg-space-lg);
  font-size: var(--jg-font-size-body);
}

.plan-detail__remark {
  margin: 0;
  color: var(--jg-color-text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.plan-detail__void-reason {
  margin: 0;
  color: var(--jg-color-danger);
}

.plan-detail__withdraw-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.plan-detail__section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
}

.plan-detail__section > .jg-panel-header {
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
}

.plan-detail__section > .jg-panel-header h2 {
  min-width: 0;
  overflow-wrap: anywhere;
}

.plan-detail__empty {
  padding: var(--jg-space-lg);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.plan-detail__table-wrap {
  min-width: 0;
}

.plan-detail__mobile-wrap {
  padding: var(--jg-space-md);
}

.plan-detail__cell-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}

.plan-detail__cell-sub {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.plan-detail__inline-expand {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  margin: var(--jg-space-sm) var(--jg-space-lg);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.plan-detail__inline-expand p {
  margin: 0;
  overflow-wrap: anywhere;
}

.plan-detail__inline-expand-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-primary);
}

.plan-detail__inline-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
}

.plan-detail__approval-anchor { outline: none; scroll-margin-top: calc(var(--jg-layout-continuous-bar-height) + var(--jg-space-lg)); }

:global(.t-dialog__ctx.plan-pdf-preview-dialog .t-dialog__wrap),
:global(.t-dialog__ctx.plan-pdf-preview-dialog .t-dialog__position) {
  padding: 0;
}

:global(.t-dialog__ctx .t-dialog.plan-pdf-preview-viewer) {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
}

:global(.t-dialog__ctx .plan-pdf-preview-viewer > .t-dialog__body) {
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  padding: 0;
  overflow: hidden;
}

.plan-pdf-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  box-sizing: border-box;
  width: 100%;
  height: var(--jg-visible-height, 100dvh);
  background: var(--jg-color-bg-document-tray);
  color: var(--jg-color-text-primary);
  overflow: hidden;
}

.plan-pdf-preview__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: calc(var(--jg-space-md) + env(safe-area-inset-top, 0px)) var(--jg-space-xl) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.plan-pdf-preview__title {
  flex: 1 1 auto;
  min-width: 0;
}

.plan-pdf-preview__bar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-shrink: 0;
}

.plan-pdf-preview__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-xl) calc(var(--jg-space-md) + env(safe-area-inset-bottom, 0px));
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.plan-pdf-preview__title h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
  overflow-wrap: anywhere;
}

.plan-pdf-preview__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.plan-pdf-preview__content {
  min-width: 0;
  min-height: 0;
  padding: var(--jg-space-md);
  overflow: hidden;
}

.plan-pdf-preview__status {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  justify-items: start;
  margin: 0;
}

@media (max-width: 767px) {
  .plan-detail-page {
    gap: var(--jg-space-md);
  }

  .plan-detail__meta-panel {
    padding: var(--jg-space-md);
  }

  .plan-detail__section > .jg-panel-header {
    flex-direction: column;
    align-items: flex-start;
  }

  .plan-pdf-preview__bar {
    padding: calc(var(--jg-space-sm) + env(safe-area-inset-top, 0px)) var(--jg-space-md) var(--jg-space-sm);
  }

  .plan-pdf-preview__bar-actions :deep(.t-button),
  .plan-pdf-preview__actions :deep(.t-button) {
    min-height: 44px;
  }

  .plan-pdf-preview__footer {
    padding: var(--jg-space-sm) var(--jg-space-md) calc(var(--jg-space-sm) + env(safe-area-inset-bottom, 0px));
  }

  .plan-pdf-preview__actions {
    width: 100%;
  }

  .plan-pdf-preview__actions :deep(.t-button) {
    flex: 1 1 auto;
  }

  .plan-pdf-preview__content {
    padding: var(--jg-space-sm);
  }
}
</style>
