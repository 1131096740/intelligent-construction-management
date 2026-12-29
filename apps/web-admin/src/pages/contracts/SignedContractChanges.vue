<template>
  <t-button
    theme="primary"
    variant="outline"
    :disabled="disabled"
    @click="open"
  >
    补录已签补充协议（线下补录）
  </t-button>
  <t-dialog
    attach="body"
    :visible="visible"
    header="合同补充/变更"
    width="min(800px, 94vw)"
    placement="center"
    :close-on-overlay-click="false"
    @close="handleDialogClose"
    @update:visible="handleDialogVisibleChange"
  >
    <div class="signed-change-dialog-body">
    <p v-if="loading">
      正在读取补充协议
    </p>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <template v-if="detail">
      <p>原合同金额 {{ amount(detail.originalAmountYuan) }} · 当前合同金额 {{ amount(detail.effectiveAmountYuan) }}</p>
      <p
        v-if="detail.currentPaymentAgreementText"
        class="agreement-text"
      >
        当前补充付款约定：{{ detail.currentPaymentAgreementText }}
      </p>
      <ul
        v-if="detail.changes.length"
        class="signed-change-list"
      >
        <li
          v-for="row in detail.changes"
          :key="row.id"
          class="signed-change-item"
        >
          <div>第 {{ row.sequenceNo }} 次 · {{ statusLabels[row.status] }} · {{ row.summary }}</div>
          <div>变更 {{ formatDeltaAmount(row.amountDeltaYuan) }} · 变更后金额 {{ amount(row.effectiveAmountYuan) }}</div>
          <p
            v-if="row.paymentAgreementText"
            class="agreement-text"
          >
            补充付款约定：{{ row.paymentAgreementText }}
          </p>
          <p v-if="row.reviewReason">
            {{ row.status === 'draft' ? '撤回原因' : row.status === 'abandoned' ? '放弃原因' : '驳回原因' }}：{{ row.reviewReason }}
          </p>
          <JgInlineFileGallery
            v-if="detail.canDownloadOriginals && row.appendixFileId"
            :items="changeGalleryItemsById[row.id] ?? []"
            :busy="busy"
            use-download-event
            preview-reason="合同补充/变更签署原件在线预览"
            download-reason="合同补充/变更签署原件下载"
            @download="downloadOriginal"
          />
          <div
            v-if="(detail.canReview && row.status === 'pending_review') || (row.canWithdraw && row.status === 'pending_review') || (row.status === 'draft' && (row.canEditDraft || row.canResubmit || row.canAbandon))"
            class="signed-change-actions"
          >
            <t-button
              v-if="detail.canReview && row.status === 'pending_review'"
              size="small"
              theme="primary"
              :variant="reviewTarget?.id === row.id ? 'base' : 'outline'"
              @click="chooseReview(row)"
            >
              {{ reviewTarget?.id === row.id ? "正在复核" : "去复核" }}
            </t-button>
            <t-button
              v-if="row.canWithdraw && row.status === 'pending_review'"
              size="small"
              variant="outline"
              theme="warning"
              :disabled="busy"
              @click="openWithdrawDialog(row)"
            >
              撤回申请
            </t-button>
            <t-button
              v-if="row.canEditDraft && row.status === 'draft'"
              size="small"
              variant="outline"
              :disabled="busy"
              @click="chooseEditDraft(row)"
            >
              编辑草稿
            </t-button>
            <t-button
              v-if="row.canResubmit && row.status === 'draft'"
              size="small"
              theme="primary"
              :disabled="busy"
              @click="resubmitDraftDirect(row)"
            >
              重新提交
            </t-button>
            <t-popconfirm
              v-if="row.canAbandon && row.status === 'draft'"
              content="确认放弃该补充协议草稿？放弃后记录将保留为历史且不可再提交。"
              :confirm-btn="{ content: '确认放弃', theme: 'danger' }"
              cancel-btn="取消"
              @confirm="abandonDraft(row)"
            >
              <t-button
                size="small"
                variant="outline"
                theme="danger"
                :disabled="busy"
              >
                放弃草稿
              </t-button>
            </t-popconfirm>
          </div>
        </li>
      </ul>

      <form
        v-if="reviewTarget && detail.canReview"
        id="signed-change-review-form"
        class="signed-change-form"
        @submit.prevent="review"
      >
        <p>复核第 {{ reviewTarget.sequenceNo }} 次补充/变更</p>
        <label>
          复核结论
          <t-select
            v-model="decision"
            :options="reviewOptions"
          />
        </label>
        <label v-if="decision === 'reject'">驳回原因<t-textarea v-model="reviewReason" /></label>
        <template v-if="reviewTarget.requiresSelfReview">
          <label>自审原因<t-textarea v-model="reviewReasonSelf" /></label>
          <label>当前密码<t-input
            v-model="password"
            type="password"
          /></label>
        </template>
      </form>

      <form
        v-else-if="editingDraftTarget"
        id="signed-change-draft-form"
        class="signed-change-form"
        @submit.prevent="saveDraftChanges(true)"
      >
        <p>编辑第 {{ editingDraftTarget.sequenceNo }} 次补充协议草稿（可保留原签署附件或重新上传替换）</p>
        <div class="signed-change-form">
          <span>替换双方已签补充协议（PDF 或图片，选填）</span>
          <JgFileUploader
            v-model="uploaderItems"
            variant="compact"
            :max="1"
            :accept="CONTRACT_SIGNED_SCAN_ACCEPT"
            :validate-file="validateContractSignedScanFile"
            :upload="uploadSignedChangeFileWithCapability"
            :disabled="busy"
            select-button-text="选择替换原件"
            hint="留空则沿用原已上传扫描件（支持 PDF / JPG / PNG / WEBP，支持拖拽或粘贴自动上传）"
            preview-reason="合同补充/变更签署原件在线预览"
            download-reason="合同补充/变更签署原件下载"
            @error="handleUploaderError"
          />
        </div>
        <label>变更说明<t-textarea
          v-model="summary"
          :maxlength="1000"
        /></label>
        <label>增减金额（元）<JgMoneyInput
          v-model="delta"
          unit="yuan"
          :max-decimals="4"
          signed
          required
          :disabled="busy"
          placeholder="增项填正数，减项填负数，无变更填 0"
          aria-label="增减金额（元）"
        /></label>
        <label>
          新付款约定（选填）
          <t-textarea
            v-model="agreement"
            :maxlength="5000"
            placeholder="仅约定变化时填写，合同部主管复核通过后生效"
          />
        </label>
        <t-alert
          v-if="balanceWarning"
          theme="warning"
          :message="balanceWarning.message"
        />
      </form>

      <form
        v-else-if="detail.canSubmit && !detail.changes.some(row => row.status === 'pending_review')"
        id="signed-change-submit-form"
        class="signed-change-form"
        @submit.prevent="submit"
      >
        <div class="signed-change-form">
          <span>双方已签补充协议（PDF 或图片）</span>
          <JgFileUploader
            v-model="uploaderItems"
            variant="compact"
            :max="1"
            :accept="CONTRACT_SIGNED_SCAN_ACCEPT"
            :validate-file="validateContractSignedScanFile"
            :upload="uploadSignedChangeFileWithCapability"
            :disabled="busy"
            select-button-text="选择已签补充协议"
            hint="支持 PDF / JPG / PNG / WEBP，支持拖拽或粘贴截图自动上传预览"
            preview-reason="合同补充/变更签署原件在线预览"
            download-reason="合同补充/变更签署原件下载"
            @error="handleUploaderError"
          />
        </div>
        <label>变更说明<t-textarea
          v-model="summary"
          :maxlength="1000"
        /></label>
        <label>增减金额（元）<JgMoneyInput
          v-model="delta"
          unit="yuan"
          :max-decimals="4"
          signed
          required
          :disabled="busy"
          placeholder="增项填正数，减项填负数，无变更填 0"
          aria-label="增减金额（元）"
        /></label>
        <label>
          新付款约定（选填）
          <t-textarea
            v-model="agreement"
            :maxlength="5000"
            placeholder="仅约定变化时填写，合同部主管复核通过后生效"
          />
        </label>
        <t-alert
          v-if="balanceWarning"
          theme="warning"
          :message="balanceWarning.message"
        />
      </form>
      <ApprovalProgressPanel
        v-if="reviewTarget?.id || detail.changes.length"
        business-type="contract_signed_change"
        :business-id="reviewTarget?.id || detail.changes[0]?.id"
        :refresh-key="`${detail.changes.length}:${reviewTarget?.id ?? ''}:${detail.changes[0]?.id ?? ''}:${detail.changes[0]?.status ?? ''}`"
      />
    </template>
    </div>
    <template #footer>
      <div class="signed-change-footer">
        <t-button
          variant="outline"
          :disabled="busy"
          @click="handleDialogClose"
        >
          取消
        </t-button>
        <t-button
          v-if="reviewTarget && detail?.canReview"
          :theme="decision === 'reject' ? 'danger' : 'primary'"
          type="submit"
          form="signed-change-review-form"
          :loading="busy"
        >
          确认复核
        </t-button>
        <template v-else-if="editingDraftTarget">
          <t-button
            variant="outline"
            :disabled="busy"
            @click="cancelEditDraft"
          >
            退出草稿编辑
          </t-button>
          <t-button
            variant="outline"
            :loading="busy"
            @click="saveDraftChanges(false)"
          >
            保存草稿
          </t-button>
          <t-button
            theme="primary"
            type="submit"
            form="signed-change-draft-form"
            :loading="busy"
          >
            保存并重新提交复核
          </t-button>
        </template>
        <t-button
          v-else-if="detail?.canSubmit && !detail.changes.some(row => row.status === 'pending_review')"
          form="signed-change-submit-form"
          type="submit"
          theme="primary"
          :loading="busy"
        >
          提交合同部主管复核
        </t-button>
      </div>
    </template>
  </t-dialog>
  <ApprovalWithdrawDialog
    v-model:visible="withdrawDialogVisible"
    title="确认撤回补充协议复核"
    :facts="withdrawFacts"
    extra-hint="撤回后该补充协议将转为草稿状态，可修改摘要、变更金额、付款约定或附件后重新提交，也可放弃草稿。"
    :loading="withdrawBusy"
    :error="withdrawError"
    @confirm="confirmWithdraw"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import { useAuthStore } from "../../auth/auth.store";
import { useContinuousApprovalStore } from "../../stores/continuous-approval.store";
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import {
  CONTRACT_SIGNED_SCAN_ACCEPT,
  inferContractFileMimeType,
  validateContractSignedScanFile
} from "../../components/file-upload-policy.config";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatYuanDisplay } from "../../lib/money";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  abandonSignedContractChangeDraft,
  downloadPrivateFileByTicket,
  fetchSignedContractChanges,
  resubmitSignedContractChangeDraft,
  reviewSignedContractChange,
  submitSignedContractChange,
  updateSignedContractChangeDraft,
  uploadPrivateFile,
  withdrawSignedContractChange,
  type SignedContractChange,
  type SignedContractChanges
} from "../../api/core-flow-read.api";
import { signedChangeBalanceWarning } from "./signed-change-balance";

const props = defineProps<{ versionId: string; disabled?: boolean; openRequested?: boolean }>();
const emit = defineEmits<{
  reviewed: [payload: { decision: "approve" | "reject"; changeId: string }];
}>();
const auth = useAuthStore();
const visible = ref(false);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const detail = ref<SignedContractChanges>();
const summary = ref("");
const agreement = ref("");
const delta = ref("0");
const uploaderItems = ref<JgUploaderFileItem[]>([]);
const reviewTarget = ref<SignedContractChange>();
const editingDraftTarget = ref<SignedContractChange>();
const withdrawTarget = ref<SignedContractChange | null>(null);
const withdrawDialogVisible = ref(false);
const withdrawBusy = ref(false);
const withdrawError = ref<string | null>(null);
const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const row = withdrawTarget.value;
  if (!row) return [];
  return [
    { label: "补充协议序号", value: `第 ${row.sequenceNo} 次` },
    { label: "变更说明", value: row.summary },
    { label: "增减金额", value: formatDeltaAmount(row.amountDeltaYuan), emphasis: true }
  ];
});
const decision = ref<"approve" | "reject">("approve");
const reviewReason = ref("");
const reviewReasonSelf = ref("");
const password = ref("");
const reviewOptions = [{ label: "通过", value: "approve" }, { label: "驳回", value: "reject" }];
const balanceWarning = computed(() => detail.value
  ? signedChangeBalanceWarning(detail.value, delta.value)
  : null);
const changeGalleryItemsById = computed<Record<string, InlineFileGalleryItem[]>>(() => {
  const canDownload = Boolean(detail.value?.canDownloadOriginals);
  const map: Record<string, InlineFileGalleryItem[]> = {};
  for (const row of detail.value?.changes ?? []) {
    if (!row.appendixFileId) continue;
    const fileName = row.appendixFileName?.trim() || `第${row.sequenceNo}次补充协议签署原件.pdf`;
    map[row.id] = [
      {
        id: row.id,
        fileId: row.appendixFileId,
        fileName,
        mimeType: inferContractFileMimeType(fileName, row.appendixMimeType) ?? "application/pdf",
        canDownload,
        metaItems: [`第 ${row.sequenceNo} 次`, statusLabels[row.status]]
      }
    ];
  }
  return map;
});
const hasUnsavedChanges = computed(
  () =>
    visible.value &&
    !busy.value &&
    (Boolean(summary.value.trim()) ||
      Boolean(agreement.value.trim()) ||
      (delta.value.trim() !== "" && delta.value.trim() !== "0") ||
      uploaderItems.value.length > 0 ||
      Boolean(reviewReason.value.trim()) ||
      Boolean(reviewReasonSelf.value.trim()))
);
const unsavedGuard = useUnsavedChangesGuard({
  isDirty: hasUnsavedChanges,
  message: "合同补充/变更表单有未保存的填写内容，关闭后将丢失，确定要离开吗？"
});
async function handleDialogClose() {
  if (busy.value) return;
  const allow = await unsavedGuard.requestClose();
  if (!allow) return;
  visible.value = false;
}
function handleDialogVisibleChange(nextVisible: boolean) {
  if (!nextVisible) {
    void handleDialogClose();
    return;
  }
  visible.value = true;
}
const statusLabels: Record<string, string> = {
  draft: "草稿（已撤回）",
  pending_review: "待复核",
  approved: "已生效",
  rejected: "已驳回",
  abandoned: "已放弃",
  cancelled: "已取消"
};
let generation = 0;

function amount(value: string | null) {
  return value === null ? "未约定" : formatYuanDisplay(value);
}

function formatDeltaAmount(value: string | null | undefined) {
  if (value === null || value === undefined || value.trim() === "") return "—";
  return formatYuanDisplay(value);
}

async function downloadOriginal(fileId: string) {
  if (!detail.value?.canDownloadOriginals || busy.value) return;
  error.value = "";
  try {
    await downloadPrivateFileByTicket(fileId, { downloadReason: "合同补充/变更签署原件下载" });
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "下载补充协议原件失败");
  }
}

async function reload(token: number, versionId: string) {
  loading.value = true;
  try {
    const data = await fetchSignedContractChanges(versionId);
    if (generation === token) {
      detail.value = data;
      if (props.openRequested && data.canReview && !reviewTarget.value && !editingDraftTarget.value) {
        const pendingRow = data.changes.find((row) => row.status === "pending_review");
        if (pendingRow) {
          chooseReview(pendingRow);
        }
      }
    }
  } catch (cause) {
    if (generation === token) error.value = formatUnknownApiError(cause, "读取补充协议失败");
  } finally {
    if (generation === token) loading.value = false;
  }
}

function open() {
  if (props.disabled || !props.versionId) return;
  visible.value = true;
  error.value = "";
  void reload(++generation, props.versionId);
}

function cleanupUncommittedUploads() {
  for (const item of uploaderItems.value) {
    if (item.uploadedInSession && item.fileId) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

function handleUploaderError(errMessage: string) {
  if (errMessage) {
    error.value = errMessage;
  }
}

async function uploadSignedChangeFileWithCapability(
  file: File,
  options: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  if (!detail.value?.canSubmit) {
    throw new Error("当前岗位无权上传已签补充协议");
  }
  const formatError = validateContractSignedScanFile(file);
  if (formatError) {
    throw new Error(formatError);
  }
  const token = generation;
  const uploaded = await uploadPrivateFile(file, file.name, options.idempotencyKey);
  if (token !== generation) {
    void discardUnlinkedPrivateFileWithCapability(uploaded.id);
    throw new Error("弹窗已关闭，本次上传已取消");
  }
  error.value = "";
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type || inferContractFileMimeType(file.name) || undefined,
    sizeBytes: file.size
  };
}

watch(() => props.versionId, () => {
  cleanupUncommittedUploads();
  visible.value = false;
  detail.value = undefined;
}, { flush: "sync" });
watch(visible, value => {
  if (!value) {
    cleanupUncommittedUploads();
    generation++;
    password.value = "";
    loading.value = false;
    busy.value = false;
    reviewTarget.value = undefined;
    editingDraftTarget.value = undefined;
    withdrawTarget.value = null;
    withdrawDialogVisible.value = false;
    withdrawError.value = null;
    uploaderItems.value = [];
    summary.value = "";
    agreement.value = "";
    delta.value = "0";
  }
}, { flush: "sync" });
onBeforeUnmount(() => {
  cleanupUncommittedUploads();
});
watch(() => [props.versionId, props.openRequested, props.disabled], () => {
  if (props.openRequested && !visible.value) open();
}, { immediate: true });

function chooseReview(row: SignedContractChange) {
  editingDraftTarget.value = undefined;
  reviewTarget.value = row;
  decision.value = "approve";
  reviewReason.value = "";
  reviewReasonSelf.value = "";
  password.value = "";
}

function openWithdrawDialog(row: SignedContractChange) {
  withdrawTarget.value = row;
  withdrawError.value = null;
  withdrawDialogVisible.value = true;
}

async function withdrawSignedContractChangeWithCapability(
  versionId: string,
  changeId: string,
  payload: Parameters<typeof withdrawSignedContractChange>[2]
) {
  const capability = await fetchSignedContractChanges(versionId);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前岗位无权撤回已签补充协议");
  return withdrawSignedContractChange(versionId, changeId, payload);
}

async function updateSignedContractChangeDraftWithCapability(
  versionId: string,
  changeId: string,
  payload: Parameters<typeof updateSignedContractChangeDraft>[2]
) {
  const capability = await fetchSignedContractChanges(versionId);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前岗位无权编辑已签补充协议草稿");
  return updateSignedContractChangeDraft(versionId, changeId, payload);
}

async function resubmitSignedContractChangeDraftWithCapability(
  versionId: string,
  changeId: string,
  payload: Parameters<typeof resubmitSignedContractChangeDraft>[2]
) {
  const capability = await fetchSignedContractChanges(versionId);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前岗位无权重新提交已签补充协议");
  return resubmitSignedContractChangeDraft(versionId, changeId, payload);
}

async function abandonSignedContractChangeDraftWithCapability(
  versionId: string,
  changeId: string,
  payload: Parameters<typeof abandonSignedContractChangeDraft>[2]
) {
  const capability = await fetchSignedContractChanges(versionId);
  const operationAllowed = capability.canSubmit;
  if (!operationAllowed) throw new Error("当前岗位无权放弃已签补充协议草稿");
  return abandonSignedContractChangeDraft(versionId, changeId, payload);
}

async function confirmWithdraw(reason: string) {
  const row = withdrawTarget.value;
  if (!row || withdrawBusy.value) return;
  withdrawBusy.value = true;
  withdrawError.value = null;
  const token = generation;
  const versionId = props.versionId;
  try {
    await withdrawSignedContractChangeWithCapability(row.baseVersionId, row.id, reason ? { reason } : {});
    if (token !== generation) return;
    withdrawDialogVisible.value = false;
    withdrawTarget.value = null;
    broadcastWorkItemsMutated(auth.user?.id, `/contracts/${row.baseVersionId}/signed-changes/${row.id}/withdraw`);
    toastSuccess("已撤回补充协议，转为草稿可修改后重提或放弃");
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) withdrawError.value = formatUnknownApiError(cause, "撤回补充协议失败");
  } finally {
    if (token === generation) withdrawBusy.value = false;
  }
}

function chooseEditDraft(row: SignedContractChange) {
  cleanupUncommittedUploads();
  reviewTarget.value = undefined;
  editingDraftTarget.value = row;
  summary.value = row.summary;
  delta.value = row.amountDeltaYuan;
  agreement.value = row.paymentAgreementText ?? "";
  uploaderItems.value = [];
  error.value = "";
}

function cancelEditDraft(options?: { keepUploaded?: boolean }) {
  if (!options?.keepUploaded) {
    cleanupUncommittedUploads();
  }
  editingDraftTarget.value = undefined;
  summary.value = "";
  delta.value = "0";
  agreement.value = "";
  uploaderItems.value = [];
  error.value = "";
}

async function saveDraftChanges(resubmitAfterSave: boolean) {
  const row = editingDraftTarget.value;
  if (!row || busy.value) return;
  const changeSummary = summary.value.trim();
  const paymentAgreementText = agreement.value.trim();
  if (!changeSummary) {
    error.value = "请填写补充协议变更说明";
    return;
  }
  let amountDeltaYuan: string | null;
  try {
    amountDeltaYuan = normalizeBusinessAmount(delta.value.trim(), { allowNegative: true });
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "请输入有效的增减金额");
    return;
  }
  if (amountDeltaYuan === null) {
    error.value = "请输入增减金额";
    return;
  }
  const uploadedItem = uploaderItems.value[0];
  if (uploadedItem?.uploadState === "uploading") {
    error.value = "补充协议附件正在上传，请等待上传完成后保存";
    return;
  }
  if (uploadedItem?.uploadState === "failed") {
    error.value = "补充协议附件上传失败，请重试或重新选择文件";
    return;
  }
  const nextFileId = uploadedItem?.fileId || undefined;
  busy.value = true;
  error.value = "";
  const token = generation;
  const versionId = props.versionId;
  try {
    const payload = {
      ...(nextFileId ? { fileId: nextFileId } : {}),
      summary: changeSummary,
      amountDeltaYuan,
      paymentAgreementText: paymentAgreementText || null
    };
    if (resubmitAfterSave) {
      await resubmitSignedContractChangeDraftWithCapability(row.baseVersionId, row.id, payload);
      broadcastWorkItemsMutated(auth.user?.id, `/contracts/${row.baseVersionId}/signed-changes/${row.id}/resubmit`);
      toastSuccess("补充协议草稿已重新提交合同部主管复核");
    } else {
      await updateSignedContractChangeDraftWithCapability(row.baseVersionId, row.id, payload);
      toastSuccess("补充协议草稿已保存");
    }
    if (token !== generation) return;
    cancelEditDraft({ keepUploaded: true });
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) {
      error.value = formatUnknownApiError(cause, resubmitAfterSave ? "重新提交补充协议失败" : "保存补充协议草稿失败");
    }
  } finally {
    if (token === generation) busy.value = false;
  }
}

async function resubmitDraftDirect(row: SignedContractChange) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  const token = generation;
  const versionId = props.versionId;
  try {
    await resubmitSignedContractChangeDraftWithCapability(row.baseVersionId, row.id, {});
    if (token !== generation) return;
    broadcastWorkItemsMutated(auth.user?.id, `/contracts/${row.baseVersionId}/signed-changes/${row.id}/resubmit`);
    toastSuccess("补充协议草稿已重新提交合同部主管复核");
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) error.value = formatUnknownApiError(cause, "重新提交补充协议失败");
  } finally {
    if (token === generation) busy.value = false;
  }
}

async function abandonDraft(row: SignedContractChange) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  const token = generation;
  const versionId = props.versionId;
  try {
    await abandonSignedContractChangeDraftWithCapability(row.baseVersionId, row.id, {});
    if (token !== generation) return;
    if (editingDraftTarget.value?.id === row.id) cancelEditDraft();
    toastSuccess("补充协议草稿已放弃");
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) error.value = formatUnknownApiError(cause, "放弃补充协议草稿失败");
  } finally {
    if (token === generation) busy.value = false;
  }
}

async function submit() {
  if (busy.value) return;
  const uploadedItem = uploaderItems.value[0];
  const details = detail.value;
  const changeSummary = summary.value.trim();
  const paymentAgreementText = agreement.value.trim();
  if (uploadedItem?.uploadState === "uploading") {
    error.value = "双方已签补充协议正在上传，请等待上传完成后提交";
    return;
  }
  if (uploadedItem?.uploadState === "failed") {
    error.value = "双方已签补充协议上传失败，请重试或重新选择文件";
    return;
  }
  const id = uploadedItem?.fileId;
  if (!details?.canSubmit || !id || !changeSummary) {
    error.value = "请上传双方已签补充协议（PDF 或图片）并填写变更说明";
    return;
  }
  let amountDeltaYuan: string | null;
  try {
    amountDeltaYuan = normalizeBusinessAmount(delta.value.trim(), { allowNegative: true });
  } catch (cause) {
    error.value = formatUnknownApiError(cause, "请输入有效的增减金额");
    return;
  }
  if (amountDeltaYuan === null) {
    error.value = "请输入增减金额";
    return;
  }
  busy.value = true;
  error.value = "";
  const token = generation;
  const versionId = props.versionId;
  try {
    await submitSignedContractChange(details.baseVersionId, {
      fileId: id,
      summary: changeSummary,
      amountDeltaYuan,
      ...(paymentAgreementText ? { paymentAgreementText } : {})
    });
    if (token !== generation) return;
    summary.value = "";
    agreement.value = "";
    delta.value = "0";
    uploaderItems.value = [];
    toastSuccess("补充/变更协议已提交合同部主管复核");
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) error.value = formatUnknownApiError(cause, "提交补充协议失败");
  } finally {
    if (token === generation) busy.value = false;
  }
}

async function review() {
  const row = reviewTarget.value;
  if (busy.value || !row || !detail.value?.canReview) return;
  const trimmedRejectReason = reviewReason.value.trim();
  if (decision.value === "reject" && !trimmedRejectReason) {
    error.value = "请填写驳回原因";
    return;
  }
  const trimmedSelfReviewReason = reviewReasonSelf.value.trim();
  if (row.requiresSelfReview) {
    if (!trimmedSelfReviewReason) {
      error.value = "请填写自审原因";
      return;
    }
    if (!password.value.trim()) {
      error.value = "请输入当前登录密码";
      return;
    }
  }
  busy.value = true;
  error.value = "";
  const token = generation;
  const versionId = props.versionId;
  try {
    await reviewSignedContractChange(row.baseVersionId, row.id, {
      decision: decision.value,
      ...(decision.value === "reject" ? { reason: trimmedRejectReason } : {}),
      ...(row.requiresSelfReview
        ? { selfReviewReason: trimmedSelfReviewReason, confirmationPassword: password.value }
        : {})
    });
    if (token !== generation) return;
    reviewTarget.value = undefined;
    reviewReason.value = "";
    reviewReasonSelf.value = "";
    password.value = "";
    const reviewedDecision = decision.value;
    toastSuccess(reviewedDecision === "approve" ? "已复核通过，补充/变更已生效" : "已驳回该补充/变更申请");
    await reload(token, versionId);
    if (token !== generation) return;
    emit("reviewed", { decision: reviewedDecision, changeId: row.id });
  } catch (cause) {
    if (token === generation) {
      let stolenHandled = false;
      try {
        const result = await useContinuousApprovalStore().handleActionErrorAndCheckStolen(cause, {
          businessType: "contract_signed_change",
          businessId: row.id
        });
        if (result.handledAsStolen) {
          stolenHandled = true;
          reviewTarget.value = undefined;
          visible.value = false;
          error.value = "";
        }
      } catch {
        // Ignore when continuous approval store is unavailable in isolated unit tests.
      }
      if (!stolenHandled) {
        error.value = formatUnknownApiError(cause, "复核补充协议失败");
      }
    }
  } finally {
    if (token === generation) busy.value = false;
  }
}
</script>

<style scoped>
.signed-change-dialog-body {
  display: grid;
  gap: var(--jg-space-sm);
  max-height: min(62dvh, 520px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.signed-change-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}
.signed-change-form,
.signed-change-form label,
.signed-change-list {
  display: grid;
  gap: var(--jg-space-sm);
}
.signed-change-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.signed-change-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.signed-change-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.agreement-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
