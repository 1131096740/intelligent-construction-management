<script setup lang="ts">
import { useAuthStore } from "../../auth/auth.store";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { abandonProcurement, closeProcurement, deleteProcurementDraft, cancelProcurementPayment, archiveProcurement, fetchProcurementDetail, reviewProcurement, submitProcurement, uploadProcurementArchive, withdrawProcurement, type ProcurementDetail } from "../../api/general-procurement.api";
import { createExpenseClaim, fetchExpenseClaimActionCapability, submitExpenseClaim, type ExpensePaymentSubjectKind } from "../../api/expense-claim.api";
import { fetchActiveCompanyEntities, type CompanyEntityModel } from "../../api/company-entity.api";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";
import { openRouteInNewTab } from "../../lib/new-tab-navigation";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgImageCompressToggle from "../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import YuanMoneyInput from "../../components/YuanMoneyInput.vue";
import GeneralProcurementRequestGrid from "./components/GeneralProcurementRequestGrid.vue";
import ProcurementDraftDrawer from "./components/ProcurementDraftDrawer.vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
import { smartCompressImage } from "../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
const auth = useAuthStore();
const route = useRoute(); const router = useRouter(); const detail = ref<ProcurementDetail>(); const loading = ref(true); const loadError = ref(""); const error = ref(""); const busy = ref(false);
const editing = ref(false); const submitVisible = ref(false); const reviewVisible = ref(false); const withdrawVisible = ref(false); const abandonVisible = ref(false); const closeVisible = ref(false); const archiveVisible = ref(false); const paymentVisible = ref(false);
const review = ref({ comment: "", selfReviewReason: "", confirmationPassword: "" }); const withdrawReason = ref(""); const abandonReason = ref(""); const closeReason = ref(""); const archiveNote = ref(""); const archiveFiles = ref<UploadFile[]>([]); const archiveKeepOriginal = ref(false); const archiveCompressionFeedback = ref(""); const uploadKey = ref(""); const uploadedArchive = ref<{ file: File; id: string }>();
const archiveGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  detail.value?.archive
    ? [{
        id: `procurement-archive-${detail.value.archive.fileId}`,
        fileId: detail.value.archive.fileId,
        fileName: detail.value.archive.fileName,
        metaItems: [detail.value.archive.note, date(detail.value.archive.archivedAt)].filter(Boolean),
        canDownload: true,
        onDownload: downloadArchive
      }]
    : []
);
const pendingArchivePreviewItems = computed<InlineFileGalleryItem[]>(() => {
  const raw = archiveFiles.value[0]?.raw;
  if (!(raw instanceof File)) return [];
  return [{
    id: `local-procurement-archive-${raw.name}-${raw.size}`,
    fileName: raw.name,
    mimeType: raw.type,
    sizeBytes: raw.size,
    localFile: raw,
    uploadState: "pending",
    uploadProgressText: archiveCompressionFeedback.value || "待归档上传",
    canDownload: false
  }];
});
const payment = ref({ amountCents: "", paymentSubjectChoice: "public_cash", payeeName: "", paymentMethod: "银行转账", payeeAccountName: "", payeeBankName: "", payeeBankAccount: "", reason: "" }); const paymentKey = ref("");
const activeCompanies = ref<CompanyEntityModel[]>([]);
const paymentSubjectOptions = computed(() => [
  { label: "公共现金（现金账户）", value: "public_cash" },
  ...(detail.value?.projectId ? [{ label: "待付款时确定", value: "pending" }] : []),
  ...activeCompanies.value.map((company) => ({ label: company.name, value: `company:${company.id}` }))
]);
function openEmployeeAdvanceReimbursement() {
  if (!detail.value) return;
  openRouteInNewTab(router, {
    path: "/费用与报销工作台/新建",
    query: {
      generalProcurementId: detail.value.id,
      ...(detail.value.projectId ? { projectId: detail.value.projectId } : {})
    }
  });
}
const cancelVisible = ref(false); const cancelClaimId = ref(""); const cancelReason = ref("");
const reviewDutyIndex = ref<number>();
const statusTone = computed<"default" | "primary" | "warning" | "danger" | "success">(() => {
  const status = detail.value?.status;
  if (!status) return "default";
  if (status === "archived" || status === "closed" || status === "paid") return "success";
  if (status === "approval_pending") return "warning";
  if (status === "approved_pending_procurement" || status === "approved_pending_archive") return "primary";
  if (status === "returned" || status === "rejected") return "danger";
  if (status === "voided" || status === "abandoned") return "default";
  return "default";
});
const nextStep = computed(() => !detail.value ? "" : detail.value.status === "abandoned" ? "本采购申请已放弃并移出主台账，历史记录保留在「已结束」视图中仅供查阅" : detail.value.status === "closed" ? "本综合采购已办结，关联付款与报销记录仍可查阅" : detail.value.status === "approved_pending_procurement" ? "已通过申请审批，可直接发起付款审批或由垫付员工关联报销；采购全部完成后可标记办结" : detail.value.status === "archived" ? "综合部按实际采购情况发起付款审批" : detail.value.status === "approved_pending_archive" ? "综合部上传资料并归档" : detail.value.status === "approval_pending" ? `等待${detail.value.currentNodeName}审批` : "核对内容后提交审批");
const money = (value: string | null) => value == null ? "预计金额待明确" : `${centsTextToYuanText(value)} 元`;
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const actionLabel = (value: string) => ({ approve: "批准", return_to_applicant: "退回补充", withdraw: "撤回" } as Record<string, string>)[value] ?? "处理记录";
const paymentStatus = (value: string) => ({ draft: "付款草稿", approval_pending: "付款审批中", approved_pending_payment: "待财务付款", partially_paid: "部分已付", paid: "已付清", offset_completed: "已冲账结清", rejected: "已驳回或撤销", voided: "已作废" } as Record<string, string>)[value] ?? "处理中";
const canShowRequestPaymentButton = computed(() => {
  const row = detail.value;
  if (!row?.canRequestPayment) return false;
  if (row.requestProtocolVersion === 2) return true;
  return row.paymentSummary.availableAmountCents != null && BigInt(row.paymentSummary.availableAmountCents) > 0n;
});
async function load() {
  loading.value = true; loadError.value = "";
  try { detail.value = await fetchProcurementDetail(String(route.params.procurementId)); }
  catch (cause) { loadError.value = formatUnknownApiError(cause, "采购申请读取失败"); }
  finally { loading.value = false; }
}
async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true; error.value = "";
  try { const procurementId = route.params.procurementId; await action(); if (route.params.procurementId === procurementId) await load(); } catch (cause) { error.value = formatUnknownApiError(cause, "操作未完成，请核对后重试"); }
  finally { busy.value = false; }
}
async function deleteProcurementDraftWithCapability(procurementId: string, revision: number) {
  const capability = await fetchProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.id === procurementId;
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedProcurement || !matchesRequestedRevision) throw new Error("当前草稿已变化，请刷新后核对");
  const operationAllowed = capability.canDeleteDraft;
  if (!operationAllowed) throw new Error("当前草稿不能删除，请刷新后核对");
  return deleteProcurementDraft(procurementId, revision);
}
async function deleteDraft() {
  if (!detail.value || busy.value) return;
  busy.value = true; error.value = "";
  try {
    const row = detail.value;
    await deleteProcurementDraftWithCapability(row.id, row.revision);
    await router.replace("/综合采购申请");
  } catch (cause) { error.value = formatUnknownApiError(cause, "删除草稿失败，请刷新后重试"); }
  finally { busy.value = false; }
}
async function abandonProcurementWithCapability(procurementId: string, revision: number, reason: string) {
  const capability = await fetchProcurementDetail(procurementId);
  const matchesRequestedProcurement = capability.id === procurementId;
  const matchesRequestedRevision = capability.revision === revision;
  if (!matchesRequestedProcurement || !matchesRequestedRevision) throw new Error("当前申请已变化，请刷新后核对");
  const operationAllowed = capability.canAbandon;
  if (!operationAllowed) throw new Error("当前采购申请不可放弃，请刷新后核对");
  return abandonProcurement(procurementId, revision, reason);
}
async function confirmAbandon() {
  if (!detail.value || busy.value) return;
  const reason = abandonReason.value.trim();
  if (!reason) {
    error.value = "请填写放弃原因";
    return;
  }
  busy.value = true; error.value = "";
  try {
    const row = detail.value;
    await abandonProcurementWithCapability(row.id, row.revision, reason);
    abandonVisible.value = false;
    await router.replace("/综合采购申请");
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "放弃采购申请失败，请刷新后重试");
  } finally {
    busy.value = false;
  }
}
async function submit() { await run(async () => { await submitProcurementWithCapability(detail.value!.id, detail.value!.revision); submitVisible.value = false; }); }
async function decide(decision: "approve" | "return") {
  await run(async () => {
    if (decision === "return" && !review.value.comment.trim()) throw new Error("请填写退回原因");
    await reviewProcurementWithCapability(detail.value!.id, { revision: detail.value!.revision, ...(detail.value!.requestProtocolVersion === 2 ? { expectedNodeIndex: reviewDutyIndex.value } : {}), decision, ...(review.value.comment.trim() ? { comment: review.value.comment.trim() } : {}),
      ...(detail.value!.requiresSelfReviewConfirmation ? { selfReviewReason: review.value.selfReviewReason.trim(), confirmationPassword: review.value.confirmationPassword } : {}) });
    reviewVisible.value = false; review.value = { comment: "", selfReviewReason: "", confirmationPassword: "" };
  });
}
async function withdraw() { await run(async () => { if (!withdrawReason.value.trim()) throw new Error("请填写撤回原因"); await withdrawProcurementWithCapability(detail.value!.id, detail.value!.revision, withdrawReason.value.trim()); withdrawVisible.value = false; }); }
function openArchive() { archiveFiles.value = []; archiveNote.value = ""; archiveCompressionFeedback.value = ""; uploadKey.value = crypto.randomUUID(); uploadedArchive.value = undefined; archiveVisible.value = true; }
async function archive() { await run(async () => {
  const selectedFile = archiveFiles.value[0]?.raw;
  if (!selectedFile || !archiveNote.value.trim()) throw new Error("请上传采购依据并填写归档说明");
  const compressed = await smartCompressImage(selectedFile, { keepOriginal: archiveKeepOriginal.value });
  archiveCompressionFeedback.value = compressed.summaryText;
  const file = compressed.file;
  if (uploadedArchive.value?.file !== selectedFile) { if (uploadedArchive.value) uploadKey.value = crypto.randomUUID(); const uploaded = await uploadProcurementArchiveWithCapability(detail.value!.id, file, uploadKey.value); uploadedArchive.value = { file: selectedFile, id: uploaded.id }; }
  await archiveProcurementWithCapability(detail.value!.id, detail.value!.revision, uploadedArchive.value!.id, archiveNote.value.trim()); archiveVisible.value = false;
}); }
function openPayment() {
  const defaultChoice = detail.value?.companyEntityId
    ? `company:${detail.value.companyEntityId}`
    : detail.value?.projectId
      ? "pending"
      : "public_cash";
  payment.value = {
    amountCents: detail.value?.requestProtocolVersion === 2 ? "" : (detail.value!.paymentSummary.availableAmountCents ?? ""),
    paymentSubjectChoice: defaultChoice,
    payeeName: "",
    paymentMethod: "银行转账",
    payeeAccountName: "",
    payeeBankName: "",
    payeeBankAccount: "",
    reason: detail.value!.reason
  };
  paymentKey.value = crypto.randomUUID(); paymentVisible.value = true;
  if (!activeCompanies.value.length) {
    void fetchActiveCompanyEntities().then((rows) => { activeCompanies.value = rows; }).catch(() => { /* keep public_cash & pending options available */ });
  }
}
function parsePaymentSubjectChoice(choice: string): { paymentSubjectKind: ExpensePaymentSubjectKind; companyEntityId: string | null } {
  if (choice === "public_cash") return { paymentSubjectKind: "public_cash", companyEntityId: null };
  if (choice === "pending") return { paymentSubjectKind: "pending", companyEntityId: null };
  if (choice.startsWith("company:")) {
    const id = choice.slice("company:".length);
    if (id) return { paymentSubjectKind: "company", companyEntityId: id };
  }
  throw new Error("请选择拟付款主体");
}
async function savePayment(submitImmediately = false) { await run(async () => {
  const row = await fetchProcurementDetail(detail.value!.id); const form = payment.value;
  if (!row.canRequestPayment) throw new Error("当前申请不能继续请款，请刷新后核对");
  if (row.requestProtocolVersion !== 2 && !row.projectId) throw new Error("历史综合采购申请缺少项目，不能请款");
  if (!form.amountCents || BigInt(form.amountCents) <= 0n) throw new Error("请款金额须大于零");
  if (!form.payeeName.trim() || !form.reason.trim()) throw new Error("请填写收款对象和付款事由");
  const subject = parsePaymentSubjectChoice(form.paymentSubjectChoice);
  if (!row.projectId && subject.paymentSubjectKind === "pending") {
    throw new Error("公司日常综合采购请明确我方付款公司或公共现金");
  }
  const saved = await createExpenseClaimWithCapability({
    claimType: "incidental_expense",
    incidentalExpenseCategory: `procurement_${row.category}`,
    generalProcurementId: row.id,
    generalProcurementRequestKey: paymentKey.value,
    ...(row.projectId ? { projectId: row.projectId } : {}),
    paymentSubjectKind: subject.paymentSubjectKind,
    companyEntityId: subject.companyEntityId,
    requestedAmountCents: form.amountCents,
    reason: form.reason.trim(),
    payeeName: form.payeeName.trim(),
    paymentMethod: form.paymentMethod.trim(),
    ...(form.payeeAccountName.trim() ? { payeeAccountName: form.payeeAccountName.trim() } : {}),
    ...(form.payeeBankName.trim() ? { payeeBankName: form.payeeBankName.trim() } : {}),
    ...(form.payeeBankAccount.trim() ? { payeeBankAccount: form.payeeBankAccount.trim() } : {})
  });
  if (submitImmediately) {
    await submitExpenseClaimWithCapability(saved.id);
  }
  paymentVisible.value = false;
  await router.push(`/费用与报销/${encodeURIComponent(saved.id)}`);
}); }
async function confirmClose() {
  await run(async () => {
    await closeProcurementWithCapability(detail.value!.id, detail.value!.revision, closeReason.value);
    closeVisible.value = false;
    closeReason.value = "";
  });
}
async function downloadArchive() { await run(async () => { await downloadPrivateFileByTicketWithCapability(detail.value!.archive!.fileId, { downloadReason: "核对综合采购归档资料" }); }); }
async function cancelPayment() { await run(async () => { if (!cancelReason.value.trim()) throw new Error("请填写撤销原因"); await cancelProcurementPaymentWithCapability(detail.value!.id, cancelClaimId.value, cancelReason.value.trim()); cancelVisible.value = false; }); }
async function submitProcurementWithCapability(id: string, revision: number) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return submitProcurement(id, revision);
}
async function reviewProcurementWithCapability(id: string, body: Parameters<typeof reviewProcurement>[1]) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canReview;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return reviewProcurement(id, body);
}
async function withdrawProcurementWithCapability(id: string, revision: number, reason: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canWithdraw;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return withdrawProcurement(id, revision, reason);
}
async function archiveProcurementWithCapability(id: string, revision: number, fileId: string, note: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canArchive;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return archiveProcurement(id, revision, fileId, note);
}
async function uploadProcurementArchiveWithCapability(id: string, file: File, key: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canArchive;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return uploadProcurementArchive(id, file, key);
}
async function cancelProcurementPaymentWithCapability(id: string, claimId: string, reason: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canCancelPayment;
  if (!operationAllowed) throw new Error("当前账号不能办理该操作");
  return cancelProcurementPayment(id, claimId, reason);
}
async function createExpenseClaimWithCapability(body: Parameters<typeof createExpenseClaim>[0]) {
  const capability = await fetchProcurementDetail(body.generalProcurementId!);
  const operationAllowed = capability.canRequestPayment;
  if (!operationAllowed) throw new Error("当前申请不能继续请款，请刷新后重试");
  return createExpenseClaim(body);
}
async function submitExpenseClaimWithCapability(claimId: string) {
  const capability = await fetchExpenseClaimActionCapability(claimId);
  const operationAllowed = capability.availableActions.includes("submit_expense_claim");
  if (!operationAllowed) throw new Error("当前付款申请不可提交审批，请刷新后重试");
  return submitExpenseClaim(claimId);
}
async function closeProcurementWithCapability(id: string, revision: number, reason?: string) {
  const capability = await fetchProcurementDetail(id);
  const operationAllowed = capability.canClose;
  if (!operationAllowed) throw new Error("当前综合采购单不可标记办结，请刷新后重试");
  return closeProcurement(id, revision, reason);
}
async function downloadPrivateFileByTicketWithCapability(fileId: string, body: Parameters<typeof downloadPrivateFileByTicket>[1]) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes("create_private_file_download_ticket");
  if (!operationAllowed) throw new Error("当前账号不能下载该文件");
  return downloadPrivateFileByTicket(fileId, body);
}
onMounted(load);
</script>
<template>
  <section class="procurement-detail jg-responsive-detail">
    <JgResultState
      :loading="loading"
      :error="loadError"
      :has-results="Boolean(detail)"
      @retry="load"
    >
      <template v-if="detail">
        <JgPageHeader
          :business-code="detail.code"
          title="综合采购申请"
          :status="detail.statusLabel"
          :status-tone="statusTone"
          :owner="detail.applicantName"
          :current-node="detail.currentNodeName ?? detail.statusLabel"
          :next-step="nextStep"
          :requested-amount="detail.requestProtocolVersion === 2 ? (detail.estimatedAmount == null ? '预计金额待明确' : `${detail.estimatedAmount} 元`) : money(detail.requestedAmountCents)"
          :amount-label="detail.requestProtocolVersion === 2 ? '整单独立预计金额' : '申请金额'"
        >
          <template #actions>
            <t-button
              variant="outline"
              size="small"
              @click="router.push('/综合采购申请')"
            >
              返回综合采购申请
            </t-button>
            <ApprovalDocumentDownload
              business-type="general_procurement"
              :business-id="detail.id"
              :refresh-key="detail.status"
            />
            <t-space break-line>
              <t-popconfirm
                v-if="detail.canDeleteDraft"
                content="彻底删除此未提交的采购草稿？删除后无法恢复。"
                confirm-btn="确认删除"
                cancel-btn="保留草稿"
                @confirm="deleteDraft"
              >
                <t-button
                  theme="danger"
                  variant="outline"
                  :disabled="busy"
                >
                  删除草稿
                </t-button>
              </t-popconfirm>
              <t-button
                v-if="detail.canAbandon"
                theme="danger"
                variant="outline"
                :disabled="busy"
                @click="error = ''; abandonReason = ''; abandonVisible = true"
              >
                放弃申请
              </t-button>
              <t-button
                v-if="detail.canEdit"
                theme="default"
                :disabled="busy"
                @click="editing = true"
              >
                修改申请
              </t-button><t-button
                v-if="detail.canSubmit"
                :disabled="busy"
                @click="error = ''; submitVisible = true"
              >
                提交审批
              </t-button><t-button
                v-if="detail.canReview"
                :disabled="busy"
                @click="error = ''; reviewDutyIndex = detail.reviewDuties?.[0]?.nodeIndex; reviewVisible = true"
              >
                审批
              </t-button><t-button
                v-if="detail.canWithdraw"
                theme="default"
                :disabled="busy"
                @click="error = ''; withdrawVisible = true"
              >
                撤回申请
              </t-button><t-button
                v-if="detail.canArchive"
                :disabled="busy"
                @click="openArchive"
              >
                综合部归档
              </t-button><t-button
                v-if="canShowRequestPaymentButton"
                theme="primary"
                :disabled="busy"
                @click="openPayment"
              >
                发起付款审批
              </t-button><t-button
                v-if="detail.requestProtocolVersion === 2 && detail.canAdvanceReimburse"
                variant="outline"
                :disabled="busy"
                @click="openEmployeeAdvanceReimbursement"
              >
                员工垫付报销
              </t-button><t-button
                v-if="detail.requestProtocolVersion === 2 && detail.canClose"
                variant="outline"
                :disabled="busy"
                @click="error = ''; closeReason = ''; closeVisible = true"
              >
                标记采购办结
              </t-button>
            </t-space>
          </template>
        </JgPageHeader>
        <MultiDutySmsStatusPanel
          v-if="auth.user?.id && detail.id === route.params.procurementId && detail.requestProtocolVersion === 2 && (detail.canReview || detail.canProcure || (detail.status === 'returned' && detail.canEdit))"
          :key="`${auth.user.id}:${detail.id}:${detail.revision}`"
          domain="general-procurements"
          :business-id="detail.id"
        />
        <t-alert
          v-if="detail.status === 'abandoned'"
          theme="info"
          message="本综合采购申请已放弃并移出主台账，历史填写与审批记录仅作留痕查看。"
        />
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <ApprovalRejectionBanner
          business-type="general_procurement"
          :business-id="detail.id"
          :active="['draft', 'rejected', 'returned'].includes(detail.status)"
          :refresh-key="`${detail.id}:${detail.status}`"
        />
        <t-card class="procurement-panel">
          <template #title>
            <h2>申请内容</h2>
          </template>
          <dl class="procurement-facts">
            <div><dt>所属项目</dt><dd>{{ detail.projectName }}</dd></div>
            <div><dt>成本归属</dt><dd>{{ detail.projectId ? "归属本项目" : (detail.companyName ?? "待明确") }}</dd></div>
            <div><dt>类别</dt><dd>{{ detail.categoryLabel }}</dd></div>
            <div v-if="detail.currentNodeName">
              <dt>当前办理</dt><dd>{{ detail.currentNodeName }}</dd>
            </div>
            <div class="procurement-facts__wide">
              <dt>用途</dt><dd>{{ detail.reason || "未填写" }}</dd>
            </div>
          </dl>
        </t-card>
        <t-card
          v-if="detail.requestProtocolVersion === 2"
          class="procurement-panel"
        >
          <template #title>
            <h2>采购需求清单</h2>
          </template>
          <p class="procurement-panel__description">
            预计内容供核对，未定项可留空。审批通过后可直接发起 1 笔或多笔对公付款审批，或由垫付员工关联本采购单报销。
          </p>
          <dl class="procurement-facts procurement-facts--summary">
            <div><dt>已知行预计小计</dt><dd>{{ detail.lineSummary?.knownLineEstimatedSubtotal == null ? "待明确" : `${detail.lineSummary.knownLineEstimatedSubtotal} 元` }}</dd></div>
            <div><dt>未定行数</dt><dd>{{ detail.lineSummary?.unknownLineCount ?? "待核对" }}</dd></div>
          </dl>
          <GeneralProcurementRequestGrid
            :definition="detail.entryDefinition"
            :lines="detail.lines ?? []"
            readonly
          />
          <t-alert
            v-if="detail.status === 'approved_pending_procurement'"
            theme="info"
            message="审批已通过：综合部或原发起人可直接点击右上角「发起付款审批」，员工本人垫付可点击「员工垫付报销」（均含副总经理审批节点）；全部买完后可点击「标记采购办结」。"
          />
          <t-alert
            v-else-if="detail.status === 'closed'"
            theme="success"
            :message="`本综合采购已办结${detail.closedByName ? `（办理人：${detail.closedByName}）` : ''}；历史关联付款和发票资料仍可查阅。`"
          />
        </t-card>
        <t-card
          v-if="detail.archive"
          class="procurement-panel"
        >
          <template #title>
            <h2>归档资料</h2>
          </template>
          <JgInlineFileGallery
            :items="archiveGalleryItems"
            :busy="busy"
            preview-reason="综合采购归档资料在线预览"
            download-reason="核对综合采购归档资料"
          />
        </t-card>
        <t-card
          v-if="detail.status === 'archived' || (detail.requestProtocolVersion === 2 && ['approved_pending_procurement', 'closed'].includes(detail.status))"
          class="procurement-panel"
        >
          <template #title>
            <h2>关联付款与报销（{{ detail.payments.length }} 笔）</h2>
          </template>
          <dl class="procurement-facts procurement-facts--summary">
            <div><dt>已发起申请合计</dt><dd>{{ money(detail.paymentSummary.totalRequestedAmountCents ?? detail.paymentSummary.reservedAmountCents) }}</dd></div>
            <div v-if="detail.requestProtocolVersion === 2"><dt>累计已实付</dt><dd>{{ money(detail.paymentSummary.totalPaidAmountCents ?? "0") }}</dd></div>
            <div v-else><dt>还可申请</dt><dd>{{ money(detail.paymentSummary.availableAmountCents) }}</dd></div>
          </dl>
          <p>付款或报销审批通过后（含副总经理节点），由财务登记实付与凭证，后续可在对应单据页补传发票。</p>
          <p v-if="!detail.payments.length">暂无关联付款或报销记录。</p>
          <div
            v-for="item in detail.payments"
            :key="item.id"
            class="procurement-payment-row"
          >
            <span>{{ item.code }} · {{ item.claimType === 'reimbursement' ? '员工垫付报销' : '综合采购付款' }}{{ item.payeeName ? ` · ${item.payeeName}` : '' }} · {{ paymentStatus(item.status) }}</span>
            <span>申请 {{ money(item.requestedAmountCents) }} · 已付 {{ money(item.fundedAmountCents) }}</span>
            <JgBusinessRecordLink
              v-if="item.canOpen"
              business-type="expense_claim"
              :record-id="item.id"
              label="查看单据"
            /><t-button
              v-if="item.canCancel"
              theme="default"
              variant="text"
              @click="cancelClaimId = item.id; cancelReason = ''; cancelVisible = true"
            >
              撤销付款草稿
            </t-button>
          </div>
        </t-card>
        <t-card class="procurement-panel">
          <template #title>
            <h2>审批与提交记录</h2>
          </template>
          <p v-if="!detail.approvals.length">
            尚未提交审批。
          </p><section
            v-for="(approval, index) in detail.approvals"
            :key="approval.id"
            class="procurement-round"
          >
            <h3>第 {{ index + 1 }} 次提交</h3><p v-if="detail.submissions[index]">
              {{ detail.submissions[index]!.reason || "用途待明确" }} · {{ detail.submissions[index]!.requestProtocolVersion === 2 ? (detail.submissions[index]!.estimatedAmount == null ? "预计金额待明确" : `${detail.submissions[index]!.estimatedAmount} 元`) : money(detail.submissions[index]!.requestedAmountCents) }} · {{ detail.submissions[index]!.companyNameSnapshot ?? detail.submissions[index]!.companyName ?? "承担公司待明确" }}
            </p><p>{{ approval.nodes.map(node => `${node.name}${node.approved ? '（已批准）' : ''}`).join(' → ') }}</p><p
              v-for="(action, actionIndex) in approval.actions"
              :key="actionIndex"
            >
              {{ date(action.createdAt) }} {{ action.actorName }}：{{ actionLabel(action.action) }}{{ action.comment ? `；${action.comment}` : '' }}
            </p>
          </section>
        </t-card>
        <ProcurementDraftDrawer
          v-model:visible="editing"
          :detail="detail"
          @saved="load"
        />
      </template>
    </JgResultState>
    <t-dialog
      v-model:visible="cancelVisible"
      header="撤销付款草稿"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认撤销', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="cancelPayment"
    >
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      /><p>撤销后恢复可申请额度，保留本次草稿记录。</p><t-textarea
        v-model="cancelReason"
        placeholder="填写撤销原因"
      />
    </t-dialog>
    <t-dialog
      v-model:visible="submitVisible"
      header="提交采购申请"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认提交', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="submit"
    >
      <p>{{ detail?.requestProtocolVersion === 2 ? (detail.scope === "company_daily" ? "将交公司综合部主管审批，通过后交综合部采购。" : "将同时交综合主管、项目经理审批，两项均通过后交综合部采购。") : "将按此历史申请的审批流程办理，通过后由综合部归档。" }}发起人兼任审批岗位时，须填写自审原因、验证当前密码并使用当前签名。</p><t-alert
        v-if="error"
        theme="error"
        :message="error"
      />
    </t-dialog>
    <t-dialog
      v-model:visible="reviewVisible"
      header="审批综合采购申请"
      width="min(92vw, 640px)"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        /><t-select
          v-if="detail?.requestProtocolVersion === 2"
          v-model="reviewDutyIndex"
          :options="detail.reviewDuties?.map(duty => ({ value: duty.nodeIndex, label: duty.name })) ?? []"
          aria-label="本次办理职责"
          placeholder="请选择本次办理职责"
        /><t-textarea
          v-model="review.comment"
          placeholder="审批意见；退回时必填"
        /><template v-if="detail?.requiresSelfReviewConfirmation">
          <t-alert
            theme="info"
            message="这是您本人发起的申请，请填写自审原因并输入当前密码。"
          /><t-textarea
            v-model="review.selfReviewReason"
            placeholder="填写自审原因"
          /><t-input
            v-model="review.confirmationPassword"
            type="password"
            autocomplete="current-password"
            placeholder="请输入当前密码"
          />
        </template><t-space>
          <t-button
            theme="danger"
            variant="outline"
            :loading="busy"
            @click="decide('return')"
          >
            驳回（退回修改）
          </t-button><t-button
            :loading="busy"
            @click="decide('approve')"
          >
            批准
          </t-button>
        </t-space>
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="withdrawVisible"
      header="撤回采购申请"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认撤回', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="withdraw"
    >
      <t-alert
        v-if="error"
        theme="error"
        :message="error"
      /><t-textarea
        v-model="withdrawReason"
        placeholder="填写撤回原因"
      />
    </t-dialog>
    <t-dialog
      v-model:visible="abandonVisible"
      header="放弃综合采购申请（移出主台账）"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认放弃', theme: 'danger', loading: busy }"
      :cancel-btn="{ content: '暂不放弃', disabled: busy }"
      :close-on-overlay-click="false"
      @confirm="confirmAbandon"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>放弃后，本单据将移出主台账和首页待办，原审批留痕仍可在「已结束」视图按权限查看。</p>
        <t-textarea
          v-model="abandonReason"
          placeholder="请填写放弃原因（必填）"
          :maxlength="500"
        />
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="archiveVisible"
      header="归档采购资料"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认归档', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="archive"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        /><p>上传报价、采购清单或费用凭证。归档后保留审批内容，综合部可继续请款。</p><t-upload
          v-model="archiveFiles"
          :auto-upload="false"
          :multiple="false"
          :max="1"
          :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
        /><JgImageCompressToggle
          v-model="archiveKeepOriginal"
          :disabled="busy"
          :feedback="archiveCompressionFeedback"
        /><JgInlineFileGallery
          v-if="pendingArchivePreviewItems.length"
          :items="pendingArchivePreviewItems"
          :busy="busy"
        /><t-textarea
          v-model="archiveNote"
          placeholder="说明已核实的采购内容和凭证"
        />
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="paymentVisible"
      header="发起综合采购付款审批"
      width="min(92vw, 640px)"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>
          {{
            detail?.requestProtocolVersion === 2
              ? detail.scope === "company_daily"
                ? "公司日常综合采购直付：提交后由综合部主管、财务主管、副总经理、董事长/总经理 4 岗并联审批。"
                : "项目综合采购直付：提交后由综合部主管、项目经理、财务主管、副总经理、董事长/总经理 5 岗并联审批。"
              : `还可申请 ${detail ? money(detail.paymentSummary.availableAmountCents) : ""}。`
          }}
        </p>
        <label>本次付款金额（元）<YuanMoneyInput
          v-model="payment.amountCents"
          placeholder="填写本次付款金额（元）"
        /></label><label>拟付款主体<t-select
          v-model="payment.paymentSubjectChoice"
          :options="paymentSubjectOptions"
          placeholder="选择我方主体公司、公共现金或待付款时确定"
        /></label><label>收款对象<t-input
          v-model="payment.payeeName"
          placeholder="填写供应商或收款人名称"
        /></label><label>收款方式<t-input v-model="payment.paymentMethod" /></label><label>收款账户名称<t-input v-model="payment.payeeAccountName" /></label><label>开户银行<t-input v-model="payment.payeeBankName" /></label><label>收款账号<t-input v-model="payment.payeeBankAccount" /></label><label>付款事由<t-textarea v-model="payment.reason" /></label>
        <t-space>
          <t-button
            variant="outline"
            :disabled="busy"
            @click="paymentVisible = false"
          >
            取消
          </t-button>
          <t-button
            variant="outline"
            :loading="busy"
            @click="savePayment(false)"
          >
            保存为草稿
          </t-button>
          <t-button
            theme="primary"
            :loading="busy"
            @click="savePayment(true)"
          >
            直接提交付款审批
          </t-button>
        </t-space>
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="closeVisible"
      header="标记综合采购办结"
      width="min(92vw, 560px)"
      :confirm-btn="{ content: '确认办结', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="confirmClose"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        />
        <p>标记办结后，本综合采购将退出「待综合部采购」待办列表；已生成的关联付款和报销记录继续正常办理与查阅。</p>
        <t-textarea
          v-model="closeReason"
          placeholder="填写办结说明（可选）"
          :maxlength="500"
        />
      </div>
    </t-dialog>
  </section>
</template>
<style scoped>
.procurement-detail, .procurement-form { display: grid; min-width: 0; gap: 16px; }
.procurement-detail { grid-template-columns: minmax(0, 1fr); max-width: 1320px; }
.procurement-detail > * { min-width: 0; max-width: 100%; }
.procurement-detail :deep(.business-detail-header__title-row) { flex-wrap: wrap; }
.procurement-detail :deep(.business-detail-header dd) { overflow-wrap: anywhere; }
.procurement-detail :deep(.jg-result-state) { grid-template-columns: minmax(0, 1fr); width: 100%; max-width: 100%; }
.procurement-detail :deep(.jg-result-state > *) { min-width: 0; max-width: 100%; }
.procurement-detail p { overflow-wrap: anywhere; }
.procurement-panel :deep(.t-card__header) {
  padding: 16px 24px 12px;
  border-bottom: 1px solid var(--jg-border);
}
.procurement-panel :deep(.t-card__body) {
  padding: 18px 24px 20px;
}
.procurement-panel h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--jg-text-strong);
}
.procurement-panel__description {
  margin: 0 0 14px;
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}
.procurement-facts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px 24px;
  margin: 0;
}
.procurement-facts--summary { margin-bottom: 16px; }
.procurement-facts > div {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  padding: 0;
}
.procurement-facts__wide {
  grid-column: 1 / -1;
  padding-top: 14px;
  border-top: 1px solid var(--jg-border);
}
.procurement-facts dt { color: var(--jg-text-muted); font-size: 12px; }
.procurement-facts dd { margin: 0; color: var(--jg-text-strong); font-size: 14px; font-weight: 500; overflow-wrap: anywhere; white-space: pre-wrap; line-height: 1.5; }
.procurement-form label { display: grid; gap: var(--jg-space-xs); }
.procurement-round, .procurement-payment-row { padding-block: 10px; border-bottom: 1px solid var(--jg-border); overflow-wrap: anywhere; }
.procurement-round:last-child, .procurement-payment-row:last-child { border-bottom: 0; }
.procurement-round h3 { margin: 0 0 6px; font-size: 14px; font-weight: 600; color: var(--jg-text-strong); }
.procurement-payment-row { display: flex; justify-content: space-between; gap: var(--jg-space-sm); flex-wrap: wrap; }
@container jg-page (max-width: 840px) {
  .procurement-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container jg-page (max-width: 560px) {
  .procurement-facts { grid-template-columns: minmax(0, 1fr); }
  .procurement-panel :deep(.t-card__header),
  .procurement-panel :deep(.t-card__body) { padding-inline: 16px; }
}
</style>
