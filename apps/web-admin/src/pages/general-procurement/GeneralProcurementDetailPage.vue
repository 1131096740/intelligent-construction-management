<script setup lang="ts">
import { useAuthStore } from "../../auth/auth.store";
import MultiDutySmsStatusPanel from "../../components/MultiDutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "../../components/approval/ApprovalDocumentDownload.vue";
import ApprovalRejectionBanner from "../../components/ApprovalRejectionBanner.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { UploadFile } from "tdesign-vue-next";
import { abandonProcurement, deleteProcurementDraft, cancelProcurementPayment, archiveProcurement, fetchProcurementDetail, reviewProcurement, submitProcurement, uploadProcurementArchive, withdrawProcurement, type ProcurementDetail } from "../../api/general-procurement.api";
import { createExpenseClaim, type ExpensePaymentSubjectKind } from "../../api/expense-claim.api";
import { fetchActiveCompanyEntities, type CompanyEntityModel } from "../../api/company-entity.api";
import { downloadPrivateFileByTicket, getPrivateFileDownloadTicketCapability } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { centsTextToYuanText } from "../../lib/money";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgResultState from "../../components/JgResultState.vue";
import YuanMoneyInput from "../../components/YuanMoneyInput.vue";
import GeneralProcurementRequestGrid from "./components/GeneralProcurementRequestGrid.vue";
import ActualPurchaseBatchPanel from "../../components/ActualPurchaseBatchPanel.vue";
import ProcurementDraftDrawer from "./components/ProcurementDraftDrawer.vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../components/file-upload-policy.config";
const auth = useAuthStore();
const route = useRoute(); const router = useRouter(); const detail = ref<ProcurementDetail>(); const loading = ref(true); const loadError = ref(""); const error = ref(""); const busy = ref(false);
const editing = ref(false); const submitVisible = ref(false); const reviewVisible = ref(false); const withdrawVisible = ref(false); const abandonVisible = ref(false); const archiveVisible = ref(false); const paymentVisible = ref(false); const downloadVisible = ref(false);
const review = ref({ comment: "", selfReviewReason: "", confirmationPassword: "" }); const withdrawReason = ref(""); const abandonReason = ref(""); const archiveNote = ref(""); const archiveFiles = ref<UploadFile[]>([]); const uploadKey = ref(""); const uploadedArchive = ref<{ file: File; id: string }>();
const download = ref({ confirmationPassword: "", downloadReason: "核对综合采购归档资料" });
const payment = ref({ amountCents: "", paymentSubjectChoice: "public_cash", payeeName: "", paymentMethod: "银行转账", payeeAccountName: "", payeeBankName: "", payeeBankAccount: "", reason: "" }); const paymentKey = ref("");
const activeCompanies = ref<CompanyEntityModel[]>([]);
const paymentSubjectOptions = computed(() => [
  { label: "公共现金（现金账户）", value: "public_cash" },
  { label: "待付款时确定", value: "pending" },
  ...activeCompanies.value.map((company) => ({ label: company.name, value: `company:${company.id}` }))
]);
const canPayGeneralBatch = computed(() => Boolean(
  detail.value?.projectId && auth.user?.globalRoleKeys?.includes("comprehensive_director")
));
function openGeneralBatchPayment(batchId: string) {
  if (!detail.value) return;
  void router.push({
    path: "/费用与报销/新建",
    query: {
      ...(detail.value.projectId ? { projectId: detail.value.projectId } : {}),
      batchId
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
const nextStep = computed(() => !detail.value ? "" : detail.value.status === "abandoned" ? "本采购申请已放弃并移出主台账，历史记录保留在「已结束」视图中仅供查阅" : detail.value.status === "approved_pending_procurement" ? "已通过申请审批，等待综合部按实际需要采购；实际金额和付款另行办理" : detail.value.status === "archived" ? "综合部按实际采购情况发起付款审批" : detail.value.status === "approved_pending_archive" ? "综合部上传资料并归档" : detail.value.status === "approval_pending" ? `等待${detail.value.currentNodeName}审批` : "核对内容后提交审批");
const money = (value: string | null) => value == null ? "预计金额待明确" : `${centsTextToYuanText(value)} 元`;
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const actionLabel = (value: string) => ({ approve: "批准", return_to_applicant: "退回补充", withdraw: "撤回" } as Record<string, string>)[value] ?? "处理记录";
const paymentStatus = (value: string) => ({ draft: "付款草稿", approval_pending: "付款审批中", approved_pending_payment: "待财务付款", partially_paid: "部分已付", paid: "已付清", rejected: "已驳回或撤销" } as Record<string, string>)[value] ?? "处理中";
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
function openArchive() { archiveFiles.value = []; archiveNote.value = ""; uploadKey.value = crypto.randomUUID(); uploadedArchive.value = undefined; archiveVisible.value = true; }
async function archive() { await run(async () => {
  const file = archiveFiles.value[0]?.raw;
  if (!file || !archiveNote.value.trim()) throw new Error("请上传采购依据并填写归档说明");
  if (uploadedArchive.value?.file !== file) { if (uploadedArchive.value) uploadKey.value = crypto.randomUUID(); const uploaded = await uploadProcurementArchiveWithCapability(detail.value!.id, file, uploadKey.value); uploadedArchive.value = { file, id: uploaded.id }; }
  await archiveProcurementWithCapability(detail.value!.id, detail.value!.revision, uploadedArchive.value!.id, archiveNote.value.trim()); archiveVisible.value = false;
}); }
function openPayment() {
  const defaultChoice = detail.value?.companyEntityId ? `company:${detail.value.companyEntityId}` : "public_cash";
  payment.value = { amountCents: detail.value!.paymentSummary.availableAmountCents ?? "", paymentSubjectChoice: defaultChoice, payeeName: "", paymentMethod: "银行转账", payeeAccountName: "", payeeBankName: "", payeeBankAccount: "", reason: detail.value!.reason };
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
async function savePayment() { await run(async () => {
  const row = await fetchProcurementDetail(detail.value!.id); const form = payment.value;
  if (!row.canRequestPayment || !row.projectId) throw new Error("当前申请不能继续请款，请刷新后核对");
  if (!form.amountCents || BigInt(form.amountCents) <= 0n) throw new Error("请款金额须大于零");
  if (!form.payeeName.trim() || !form.reason.trim()) throw new Error("请填写收款对象和付款事由");
  const subject = parsePaymentSubjectChoice(form.paymentSubjectChoice);
  const saved = await createExpenseClaimWithCapability({ claimType: "incidental_expense", incidentalExpenseCategory: `procurement_${row.category}`, generalProcurementId: row.id, generalProcurementRequestKey: paymentKey.value,
    projectId: row.projectId, paymentSubjectKind: subject.paymentSubjectKind, companyEntityId: subject.companyEntityId, requestedAmountCents: form.amountCents, reason: form.reason.trim(), payeeName: form.payeeName.trim(), paymentMethod: form.paymentMethod.trim(),
    ...(form.payeeAccountName.trim() ? { payeeAccountName: form.payeeAccountName.trim() } : {}), ...(form.payeeBankName.trim() ? { payeeBankName: form.payeeBankName.trim() } : {}), ...(form.payeeBankAccount.trim() ? { payeeBankAccount: form.payeeBankAccount.trim() } : {}) });
  paymentVisible.value = false; await router.push(`/费用与报销/${encodeURIComponent(saved.id)}`);
}); }
async function downloadArchive() { await run(async () => { await downloadPrivateFileByTicketWithCapability(detail.value!.archive!.fileId, download.value); download.value.confirmationPassword = ""; downloadVisible.value = false; }); }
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
                v-if="detail.canRequestPayment && detail.paymentSummary.availableAmountCents != null && BigInt(detail.paymentSummary.availableAmountCents) > 0n"
                :disabled="busy"
                @click="openPayment"
              >
                发起付款申请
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
            预计内容供核对，未定项可留空。实际采购数量和金额通过采购批次登记。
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
            v-if="detail.canProcure"
            theme="info"
            message="该申请已进入综合部采购待办，请按实际需要采购；实际采购记录和付款另行办理。"
          />
        </t-card>
        <t-card
          v-if="detail.archive"
          class="procurement-panel"
        >
          <template #title>
            <h2>归档资料</h2>
          </template>
          <p>{{ detail.archive.note }}</p><p>{{ detail.archive.fileName }} · {{ date(detail.archive.archivedAt) }}</p><t-button
            theme="default"
            @click="downloadVisible = true"
          >
            下载归档资料
          </t-button>
        </t-card>
        <t-card
          v-if="detail.status === 'archived'"
          class="procurement-panel"
        >
          <template #title>
            <h2>付款进度</h2>
          </template>
          <dl class="procurement-facts procurement-facts--summary">
            <div><dt>已申请付款</dt><dd>{{ money(detail.paymentSummary.reservedAmountCents) }}</dd></div>
            <div><dt>还可申请</dt><dd>{{ money(detail.paymentSummary.availableAmountCents) }}</dd></div>
          </dl>
          <p>付款审批通过后，由财务付款并登记凭证。</p><div
            v-for="item in detail.payments"
            :key="item.id"
            class="procurement-payment-row"
          >
            <span>{{ item.code }} · {{ paymentStatus(item.status) }}</span><span>申请 {{ money(item.requestedAmountCents) }} · 已付 {{ money(item.fundedAmountCents) }}</span><router-link
              v-if="item.canOpen"
              :to="`/费用与报销/${encodeURIComponent(item.id)}`"
            >
              查看付款申请
            </router-link><t-button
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
        /><t-textarea
          v-model="archiveNote"
          placeholder="说明已核实的采购内容和凭证"
        />
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="paymentVisible"
      header="综合采购付款申请"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '保存付款草稿', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="savePayment"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        /><p>还可申请 {{ detail ? money(detail.paymentSummary.availableAmountCents) : '' }}。保存后在付款详情提交付款审批（综合部主管 → 项目经理 → 财务主管 → 董事长/总经理或签）。</p><label>本次付款金额（元）<YuanMoneyInput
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
      </div>
    </t-dialog>
    <t-dialog
      v-model:visible="downloadVisible"
      header="下载归档资料"
      width="min(92vw, 640px)"
      :confirm-btn="{ content: '确认下载', loading: busy }"
      :close-on-overlay-click="false"
      @confirm="downloadArchive"
    >
      <div class="procurement-form">
        <t-alert
          v-if="error"
          theme="error"
          :message="error"
        /><t-input
          v-model="download.confirmationPassword"
          type="password"
          autocomplete="current-password"
          placeholder="请输入当前密码"
        /><t-textarea
          v-model="download.downloadReason"
          placeholder="填写下载用途"
        />
      </div>
    </t-dialog>
    <ActualPurchaseBatchPanel
      v-if="detail && detail.requestProtocolVersion === 2"
      kind="general"
      :procurement-id="detail.id"
      :project-id="detail.projectId"
      :company-entity-id="detail.companyEntityId"
      :can-create="Boolean(detail.canProcure)"
      :can-pay="false"
    >
      <template #batch-actions="{ batch }">
        <t-button
          v-if="canPayGeneralBatch && !batch.capacity.suspended"
          theme="primary"
          @click="openGeneralBatchPayment(batch.id)"
        >
          发起本批付款 / 报销
        </t-button>
      </template>
    </ActualPurchaseBatchPanel>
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
