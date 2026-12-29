<template>
  <t-card
    :title="isUpward ? '接管前历史已收金额更正与留痕' : '接管前历史已付金额更正与留痕'"
    :bordered="true"
    class="opening-paid-correction-card"
  >
    <template #actions>
      <t-button
        v-if="state?.canSubmit"
        theme="primary"
        variant="outline"
        size="small"
        :disabled="loading || submitting || reviewing"
        @click="openSubmitDialog"
      >
        {{ isUpward ? "更正历史已收金额" : "更正历史已付金额" }}
      </t-button>
    </template>

    <t-alert
      theme="info"
      class="opening-paid-alert"
      :message="isUpward
        ? '历史已收属于系统开账前的历史事实：更正经财务主管复核通过后，仅重算对上期初应收与项目经营总账，不触碰当前系统银行账户余额；原更正记录永久留痕。'
        : '历史已付属于系统开账前的历史事实：更正经财务主管复核通过后，仅同步更新合同可付余额、期初结算/历史预付余额及项目经营总账，不影响当前系统银行账户余额；原更正记录永久留痕。'"
    />

    <t-alert
      v-if="error"
      theme="error"
      class="opening-paid-alert"
      :message="error"
      role="alert"
    />

    <t-loading
      v-if="loading && !state"
      :delay="150"
      text="正在读取历史期初已付更正记录"
    />

    <template v-else-if="state">
      <dl class="opening-paid-metrics">
        <div>
          <dt>{{ isUpward ? "当前历史已收总额" : "当前历史已付总额" }}</dt>
          <dd class="amount-num">{{ formatCentsAmount(state.currentHistoricalPaidTotalCents) }}</dd>
        </div>
        <div v-if="state.isSettlementContract">
          <dt>{{ isUpward ? "其中：核销期初结算" : "其中：核销期初结算" }}</dt>
          <dd class="amount-num">{{ formatCentsAmount(state.currentHistoricalPaidCents) }}</dd>
        </div>
        <div v-if="state.isSettlementContract && BigInt(state.currentHistoricalAdvancePaidCents) > 0n">
          <dt>{{ isUpward ? "其中：超结历史已收" : "其中：历史预付余额（已抵扣）" }}</dt>
          <dd class="amount-num">
            {{ formatCentsAmount(state.currentHistoricalAdvancePaidCents) }}
            <span
              v-if="!isUpward && BigInt(state.currentHistoricalAdvanceDeductedCents) > 0n"
              class="metric-sub"
            >（已抵扣 {{ formatCentsAmount(state.currentHistoricalAdvanceDeductedCents) }}）</span>
          </dd>
        </div>
        <div v-if="state.maxAllowedHistoricalPaidCents !== null">
          <dt>当前允许更正上限</dt>
          <dd class="amount-num">{{ formatCentsAmount(state.maxAllowedHistoricalPaidCents) }}</dd>
        </div>
      </dl>

      <section
        v-if="pendingItem"
        class="pending-correction-box"
        aria-label="待财务主管复核的历史已付更正"
      >
        <div class="pending-correction-head">
          <div class="pending-correction-title">
            <t-tag
              size="small"
              variant="light"
              theme="warning"
            >
              待财务主管复核
            </t-tag>
            <strong>第 {{ pendingItem.targetRevision }} 次更正申请</strong>
          </div>
          <span class="meta-text">
            {{ pendingItem.createdByName || "财务经办" }} 提交于 {{ formatTime(pendingItem.submittedAt || pendingItem.createdAt) }}
          </span>
        </div>

        <dl class="correction-diff-grid">
          <div>
            <dt>更正前</dt>
            <dd class="amount-num">{{ formatCentsAmount(pendingItem.beforeTotalPaidCents) }}</dd>
          </div>
          <div>
            <dt>更正后</dt>
            <dd class="amount-num">{{ formatCentsAmount(pendingItem.afterTotalPaidCents) }}</dd>
          </div>
          <div>
            <dt>差额</dt>
            <dd class="amount-num">{{ formatSignedDelta(pendingItem.deltaTotalCents) }}</dd>
          </div>
          <div>
            <dt>更正依据附件</dt>
            <dd>
              <t-button
                size="small"
                variant="text"
                theme="primary"
                @click="openAttachmentPreview(pendingItem)"
              >
                查看：{{ pendingItem.attachmentFileName || "更正依据附件" }}
              </t-button>
            </dd>
          </div>
        </dl>

        <p class="correction-reason">
          更正原因：{{ pendingItem.reason }}
        </p>

        <div
          v-if="pendingItem.canReview"
          class="pending-correction-actions"
        >
          <t-button
            theme="primary"
            size="small"
            :loading="reviewing"
            @click="openApproveDialog(pendingItem)"
          >
            复核通过并入账
          </t-button>
          <t-button
            theme="danger"
            variant="outline"
            size="small"
            :disabled="reviewing"
            @click="openRejectDialog(pendingItem)"
          >
            驳回退回
          </t-button>
        </div>
        <p
          v-else
          class="meta-text"
        >
          已提交并推送至财务主管待办，财务主管复核通过后立即生效。
        </p>
      </section>

      <section
        v-if="historyItems.length"
        class="correction-history"
        aria-label="历史更正留痕记录"
      >
        <h3 class="history-title">更正留痕记录（{{ historyItems.length }} 条）</h3>
        <ul class="history-list">
          <li
            v-for="item in historyItems"
            :key="item.id"
            class="history-item"
          >
            <div class="history-item-head">
              <div class="history-item-title">
                <t-tag
                  size="small"
                  variant="light"
                  :theme="item.status === 'confirmed' ? 'success' : 'danger'"
                >
                  {{ item.status === "confirmed" ? "已复核生效" : "已驳回" }}
                </t-tag>
                <span class="amount-num">
                  {{ formatCentsAmount(item.beforeTotalPaidCents) }} → {{ formatCentsAmount(item.afterTotalPaidCents) }}
                  （{{ formatSignedDelta(item.deltaTotalCents) }}）
                </span>
              </div>
              <t-button
                size="small"
                variant="text"
                theme="primary"
                @click="openAttachmentPreview(item)"
              >
                查看依据：{{ item.attachmentFileName || "附件" }}
              </t-button>
            </div>
            <p class="history-item-reason">更正原因：{{ item.reason }}</p>
            <p class="meta-text">
              发起：{{ item.createdByName || "财务经办" }}（{{ formatTime(item.submittedAt || item.createdAt) }}）
              · 复核：{{ item.reviewedByName || "财务主管" }}（{{ formatTime(item.reviewedAt) }}）
              <template v-if="item.reviewComment"> · 意见：{{ item.reviewComment }}</template>
            </p>
          </li>
        </ul>
      </section>

      <p
        v-else-if="!pendingItem"
        class="meta-text"
      >
        暂无历史{{ isUpward ? "已收" : "已付" }}金额更正记录。
      </p>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="submitDialogVisible"
      :header="isUpward ? '发起接管前历史已收金额更正' : '发起接管前历史已付金额更正'"
      width="min(640px, 94vw)"
      :confirm-btn="{
        content: '提交财务主管复核',
        theme: 'primary',
        loading: submitting,
        disabled: !canConfirmSubmit
      }"
      :cancel-btn="{ content: '取消', disabled: submitting }"
      @confirm="handleSubmit"
    >
      <t-form
        label-align="top"
        :colon="false"
        class="submit-form"
      >
        <t-alert
          v-if="submitError"
          theme="error"
          :message="submitError"
          role="alert"
        />

        <div class="submit-current-row">
          <span>当前{{ isUpward ? "历史已收" : "历史已付" }}总额：</span>
          <strong class="amount-num">{{ formatCentsAmount(state?.currentHistoricalPaidTotalCents ?? "0") }}</strong>
          <span
            v-if="state && BigInt(state.minAllowedHistoricalPaidCents) > 0n"
            class="meta-text"
          >
            （下限 {{ formatCentsAmount(state.minAllowedHistoricalPaidCents) }}）
          </span>
          <span
            v-if="state && state.maxAllowedHistoricalPaidCents !== null"
            class="meta-text"
          >
            （上限 {{ formatCentsAmount(state.maxAllowedHistoricalPaidCents) }}）
          </span>
        </div>

        <t-form-item :label="isUpward ? '更正后的接管前历史已收金额（元）' : '更正后的接管前历史已付金额（元）'">
          <JgMoneyInput
            v-model="draftAmountYuan"
            unit="yuan"
            required
            :disabled="submitting"
            :aria-label="isUpward ? '更正后的接管前历史已收金额（元）' : '更正后的接管前历史已付金额（元）'"
          />
          <p
            v-if="draftDeltaSummary"
            class="meta-text"
          >
            {{ draftDeltaSummary }}
          </p>
        </t-form-item>

        <t-form-item label="更正原因（必填）">
          <t-textarea
            v-model="draftReason"
            :maxlength="500"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="请说明漏记、多记或核账发现的具体差异原因"
            :disabled="submitting"
          />
        </t-form-item>

        <t-form-item label="更正依据附件（必填，支持 PDF、JPG、PNG、WebP）">
          <JgFileUploader
            v-model="uploadFileList"
            variant="compact"
            :max="1"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            :upload="uploadOpeningPaidAttachment"
            :disabled="submitting"
            :enable-paste="submitDialogVisible"
            select-button-text="上传银行流水 / 对账单依据"
            hint="支持 PDF / JPG / PNG / WebP，支持拖拽或粘贴截图自动上传预览"
            preview-reason="历史已付更正依据附件在线预览"
            download-reason="历史已付更正依据附件下载"
            @remove="handleAttachmentRemove"
          />
        </t-form-item>
      </t-form>
    </t-dialog>

    <SensitiveActionDialog
      v-model="approveDialogVisible"
      :title="isUpward ? '复核通过历史已收更正' : '复核通过历史已付更正'"
      :description="approveDescription"
      confirm-text="确认复核通过"
      confirm-theme="primary"
      require-password
      :require-reason="Boolean(reviewTarget?.requiresSelfReview)"
      reason-label="自审原因"
      :loading="reviewing"
      :error="approveError"
      @confirm="handleApprove"
    />

    <SensitiveActionDialog
      v-model="rejectDialogVisible"
      :title="isUpward ? '驳回历史已收更正申请' : '驳回历史已付更正申请'"
      description="驳回后原历史期初金额保持不变，经办财务可根据驳回原因补充依据后重新发起更正。"
      confirm-text="确认驳回"
      confirm-theme="danger"
      require-reason
      reason-label="驳回原因"
      :loading="reviewing"
      :error="rejectError"
      @confirm="handleReject"
    />

    <t-dialog
      attach="body"
      :z-index="2550"
      :visible="Boolean(previewItem)"
      :header="previewItem?.attachmentFileName || '更正依据附件'"
      :footer="false"
      width="min(960px, 94vw)"
      @close="closeAttachmentPreview"
    >
      <t-alert
        v-if="previewError"
        theme="error"
        :message="previewError"
      />
      <t-loading
        v-else-if="!previewUrl"
        :delay="150"
        text="正在读取更正依据附件"
      />
      <div
        v-else-if="previewIsImage"
        class="preview-body"
      >
        <div class="preview-toolbar">
          <t-button
            size="small"
            variant="outline"
            :disabled="!previewBlob"
            @click="openCurrentAttachmentInNewTab"
          >
            新标签页打开
          </t-button>
          <t-button
            size="small"
            variant="outline"
            theme="primary"
            @click="downloadCurrentAttachment"
          >
            下载原件
          </t-button>
        </div>
        <img
          class="preview-image"
          :src="previewUrl"
          :alt="previewItem?.attachmentFileName || '更正依据附件'"
        >
      </div>
      <ContinuousPdfPreview
        v-else
        :url="previewUrl"
        :blob="previewBlob"
        :context-label="previewItem?.attachmentFileName || '更正依据附件'"
        allow-download
        download-label="下载原件"
        @download="downloadCurrentAttachment"
      />
    </t-dialog>
  </t-card>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { saveBlob } from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";
import {
  fetchSimpleTakeoverOpeningPaidCorrectionAttachmentBlob,
  fetchSimpleTakeoverOpeningPaidCorrections,
  reviewSimpleTakeoverOpeningPaidCorrection,
  submitSimpleTakeoverOpeningPaidCorrection,
  uploadSimpleTakeoverOpeningPaidCorrectionFile,
  type SimpleOpeningPaidCorrectionListResult,
  type SimpleOpeningPaidCorrectionView
} from "../../../api/simple-contract-takeover.api";
import ContinuousPdfPreview from "../../../components/files/ContinuousPdfPreview.vue";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../../components/JgFileUploader.vue";
import JgMoneyInput from "../../../components/JgMoneyInput.vue";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { toastSuccess } from "../../../lib/feedback-toast";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../../lib/money";
import { openBlobInNewTab } from "../../../lib/new-tab-navigation";
import { discardUnlinkedPrivateFileWithCapability } from "../../../lib/unlinked-file-cleanup";

const props = defineProps<{
  takeoverId: string;
  isUpward?: boolean;
}>();

const emit = defineEmits<{
  updated: [];
}>();

const loading = ref(false);
const error = ref("");
const state = ref<SimpleOpeningPaidCorrectionListResult | null>(null);
let loadSeq = 0;

const submitDialogVisible = ref(false);
const submitting = ref(false);
const submitError = ref("");
const draftAmountYuan = ref("0");
const draftReason = ref("");
const uploadedFileId = ref("");
const uploadingFile = ref(false);
const uploadFileList = ref<JgUploaderFileItem[]>([]);
const draftIdempotencyKey = ref("");

const reviewTarget = ref<SimpleOpeningPaidCorrectionView | null>(null);
const approveDialogVisible = ref(false);
const rejectDialogVisible = ref(false);
const reviewing = ref(false);

const previewItem = ref<SimpleOpeningPaidCorrectionView | null>(null);
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
const previewIsImage = ref(false);
const previewError = ref("");

const pendingItem = computed(
  () => state.value?.items.find((item) => item.status === "submitted") ?? null
);
const historyItems = computed(
  () => state.value?.items.filter((item) => item.status !== "submitted") ?? []
);

function formatCentsAmount(cents: string | bigint): string {
  return formatCentsDisplay(cents || "0", { emptyText: "¥0.00" });
}

function formatSignedDelta(deltaCentsText: string): string {
  const value = BigInt(deltaCentsText || "0");
  if (value === 0n) return "¥0.00";
  if (value > 0n) return `+${formatCentsDisplay(value)}`;
  return formatCentsDisplay(value);
}

function formatTime(iso: string | null | undefined): string {
  return iso ? formatBeijingDateTime(iso) : "—";
}

const draftTargetCents = computed<bigint | null>(() => {
  const trimmed = draftAmountYuan.value.trim();
  if (!trimmed) return null;
  try {
    const cents = BigInt(yuanTextToCentsText(trimmed));
    return cents >= 0n ? cents : null;
  } catch {
    return null;
  }
});

const draftDeltaSummary = computed(() => {
  if (!state.value || draftTargetCents.value === null) return "";
  const current = BigInt(state.value.currentHistoricalPaidTotalCents);
  const delta = draftTargetCents.value - current;
  if (delta === 0n) return "金额与当前一致，请填写需要调整后的新金额";
  const direction = delta > 0n ? "调增" : "调减";
  const absDelta = delta > 0n ? delta : -delta;
  const settled = BigInt(state.value.currentHistoricalSettledCents);
  if (state.value.isSettlementContract) {
    const nextNormal = draftTargetCents.value < settled ? draftTargetCents.value : settled;
    const nextAdvance = draftTargetCents.value - nextNormal;
    const splitText =
      nextAdvance > 0n
        ? `（核销期初结算 ${formatCentsAmount(nextNormal)}，${props.isUpward ? "超结已收" : "历史预付"} ${formatCentsAmount(nextAdvance)}）`
        : `（核销期初结算 ${formatCentsAmount(nextNormal)}）`;
    return `预计${direction} ${formatCentsAmount(absDelta)}${splitText}`;
  }
  return `预计${direction} ${formatCentsAmount(absDelta)}`;
});

const canConfirmSubmit = computed(() => {
  if (!state.value || submitting.value || uploadingFile.value) return false;
  if (draftTargetCents.value === null) return false;
  const current = BigInt(state.value.currentHistoricalPaidTotalCents);
  if (draftTargetCents.value === current) return false;
  return Boolean(draftReason.value.trim() && uploadedFileId.value);
});

const approveDescription = computed(() => {
  if (!reviewTarget.value) return "";
  const label = props.isUpward ? "历史已收" : "历史已付";
  return `确认将接管前${label}从 ${formatCentsAmount(reviewTarget.value.beforeTotalPaidCents)} 更正为 ${formatCentsAmount(reviewTarget.value.afterTotalPaidCents)}（${formatSignedDelta(reviewTarget.value.deltaTotalCents)}）？复核通过后将立即联动合同额度与项目经营总账，不会修改当前银行账户余额。`;
});

async function loadData() {
  if (!props.takeoverId) return;
  const seq = ++loadSeq;
  loading.value = true;
  error.value = "";
  try {
    const result = await fetchSimpleTakeoverOpeningPaidCorrections(props.takeoverId);
    if (seq === loadSeq) state.value = result;
  } catch (cause) {
    if (seq === loadSeq) {
      error.value = formatUnknownApiError(cause, "读取历史期初已付更正记录失败");
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function cleanupUncommittedUpload() {
  const uncommittedId = uploadedFileId.value.trim();
  if (uncommittedId) {
    void discardUnlinkedPrivateFileWithCapability(uncommittedId);
  }
  uploadedFileId.value = "";
  uploadFileList.value = [];
}

watch(
  () => props.takeoverId,
  () => {
    cleanupUncommittedUpload();
    submitDialogVisible.value = false;
    void loadData();
  },
  { immediate: true }
);

watch(submitDialogVisible, (visible) => {
  if (!visible) {
    cleanupUncommittedUpload();
  }
});

function openSubmitDialog() {
  if (!state.value) return;
  submitError.value = "";
  draftAmountYuan.value = centsTextToInputYuanText(
    state.value.currentHistoricalPaidTotalCents || "0"
  );
  draftReason.value = "";
  cleanupUncommittedUpload();
  draftIdempotencyKey.value = `simple-opening-paid-${crypto.randomUUID()}`;
  submitDialogVisible.value = true;
}

async function uploadEvidenceWithCapability(takeoverId: string, file: File) {
  const latest = await fetchSimpleTakeoverOpeningPaidCorrections(takeoverId);
  const sameTakeover = latest.takeoverId === takeoverId;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canSubmit;
  if (!operationAllowed) throw new Error("当前账号无权上传历史已付更正依据附件");
  return uploadSimpleTakeoverOpeningPaidCorrectionFile(takeoverId, file);
}

async function submitCorrectionWithCapability(
  takeoverId: string,
  payload: Parameters<typeof submitSimpleTakeoverOpeningPaidCorrection>[1]
) {
  const latest = await fetchSimpleTakeoverOpeningPaidCorrections(takeoverId);
  const sameTakeover = latest.takeoverId === takeoverId;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canSubmit;
  if (!operationAllowed) throw new Error("当前账号无权发起历史已付更正申请");
  return submitSimpleTakeoverOpeningPaidCorrection(takeoverId, payload);
}

async function reviewCorrectionWithCapability(
  takeoverId: string,
  correctionId: string,
  payload: Parameters<typeof reviewSimpleTakeoverOpeningPaidCorrection>[2]
) {
  const latest = await fetchSimpleTakeoverOpeningPaidCorrections(takeoverId);
  const sameTakeover = latest.takeoverId === takeoverId;
  if (!sameTakeover) throw new Error("读取的历史合同接管记录与当前记录不一致");
  const operationAllowed = latest.canReview;
  if (!operationAllowed) throw new Error("当前账号无权复核该历史已付更正申请");
  return reviewSimpleTakeoverOpeningPaidCorrection(takeoverId, correctionId, payload);
}

async function uploadOpeningPaidAttachment(file: File): Promise<JgFileUploadResult> {
  uploadingFile.value = true;
  submitError.value = "";
  try {
    const uploaded = await uploadEvidenceWithCapability(props.takeoverId, file);
    uploadedFileId.value = uploaded.fileId;
    return {
      fileId: uploaded.fileId,
      fileName: uploaded.originalName || file.name,
      mimeType: uploaded.mimeType || file.type || undefined,
      sizeBytes: uploaded.sizeBytes ?? file.size
    };
  } catch (cause) {
    const message = formatUnknownApiError(cause, "上传更正依据附件失败");
    submitError.value = message;
    uploadedFileId.value = "";
    throw cause;
  } finally {
    uploadingFile.value = false;
  }
}

async function handleAttachmentUpload(
  file: { raw?: File } | Array<{ raw?: File }>
): Promise<{ status: "success" | "fail"; error?: string; response: Record<string, unknown> }> {
  const target = Array.isArray(file) ? file[0] : file;
  const raw = target?.raw;
  if (!raw) {
    return { status: "fail", error: "请选择有效的附件文件", response: {} };
  }
  try {
    const uploaded = await uploadOpeningPaidAttachment(raw);
    return {
      status: "success",
      response: { url: uploaded.fileId, fileId: uploaded.fileId }
    };
  } catch (cause) {
    const message = formatUnknownApiError(cause, "上传更正依据附件失败");
    return { status: "fail", error: message, response: {} };
  }
}

function handleAttachmentRemove() {
  uploadedFileId.value = "";
}

async function handleSubmit() {
  if (!state.value || !canConfirmSubmit.value || draftTargetCents.value === null) return;
  submitting.value = true;
  submitError.value = "";
  try {
    await submitCorrectionWithCapability(props.takeoverId, {
      correctedHistoricalPaidCents: draftTargetCents.value.toString(),
      reason: draftReason.value.trim(),
      attachmentFileId: uploadedFileId.value,
      applicationIdempotencyKey:
        draftIdempotencyKey.value || `simple-opening-paid-${crypto.randomUUID()}`
    });
    uploadedFileId.value = "";
    uploadFileList.value = [];
    submitDialogVisible.value = false;
    toastSuccess("历史期初已付更正已提交，已推送财务主管复核");
    await loadData();
    emit("updated");
  } catch (cause) {
    submitError.value = formatUnknownApiError(cause, "提交历史期初已付更正失败");
  } finally {
    submitting.value = false;
  }
}

const approveError = ref("");
const rejectError = ref("");

function openApproveDialog(item: SimpleOpeningPaidCorrectionView) {
  reviewTarget.value = item;
  approveError.value = "";
  approveDialogVisible.value = true;
}

function openRejectDialog(item: SimpleOpeningPaidCorrectionView) {
  reviewTarget.value = item;
  rejectError.value = "";
  rejectDialogVisible.value = true;
}

async function handleApprove(payload: { reason: string; password: string }) {
  if (!reviewTarget.value) return;
  reviewing.value = true;
  approveError.value = "";
  try {
    await reviewCorrectionWithCapability(props.takeoverId, reviewTarget.value.id, {
      decision: "approve",
      confirmationPassword: payload.password,
      ...(payload.reason ? { selfReviewReason: payload.reason } : {})
    });
    approveDialogVisible.value = false;
    toastSuccess("已复核通过，历史期初金额与经营总账已同步更新");
    await loadData();
    emit("updated");
  } catch (cause) {
    approveError.value = formatUnknownApiError(cause, "复核通过历史期初已付更正失败");
  } finally {
    reviewing.value = false;
  }
}

async function handleReject(payload: { reason: string }) {
  const reason = payload.reason.trim();
  if (!reviewTarget.value || !reason) return;
  reviewing.value = true;
  rejectError.value = "";
  try {
    await reviewCorrectionWithCapability(props.takeoverId, reviewTarget.value.id, {
      decision: "reject",
      reviewComment: reason
    });
    rejectDialogVisible.value = false;
    toastSuccess("已驳回该历史期初更正申请");
    await loadData();
    emit("updated");
  } catch (cause) {
    rejectError.value = formatUnknownApiError(cause, "驳回历史期初已付更正失败");
  } finally {
    reviewing.value = false;
  }
}

async function openAttachmentPreview(item: SimpleOpeningPaidCorrectionView) {
  closeAttachmentPreview();
  previewItem.value = item;
  previewError.value = "";
  try {
    const fileBlob = await fetchSimpleTakeoverOpeningPaidCorrectionAttachmentBlob(
      props.takeoverId,
      item.id
    );
    previewIsImage.value = fileBlob.type.startsWith("image/");
    previewBlob.value = fileBlob;
    previewUrl.value = URL.createObjectURL(fileBlob);
  } catch (cause) {
    previewError.value = formatUnknownApiError(cause, "读取更正依据附件失败");
  }
}

function openCurrentAttachmentInNewTab() {
  if (!previewBlob.value) return;
  openBlobInNewTab(previewBlob.value);
}

async function downloadCurrentAttachment() {
  if (!previewItem.value) return;
  try {
    const fileBlob = await fetchSimpleTakeoverOpeningPaidCorrectionAttachmentBlob(
      props.takeoverId,
      previewItem.value.id,
      true
    );
    saveBlob(fileBlob, previewItem.value.attachmentFileName || "更正依据附件");
    toastSuccess("文件已开始下载");
  } catch (cause) {
    previewError.value = formatUnknownApiError(cause, "下载更正依据附件失败");
  }
}

function closeAttachmentPreview() {
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = "";
  }
  previewBlob.value = null;
  previewIsImage.value = false;
  previewError.value = "";
  previewItem.value = null;
}

onBeforeUnmount(() => {
  cleanupUncommittedUpload();
  closeAttachmentPreview();
});

defineExpose({
  handleAttachmentUpload
});
</script>

<style scoped>
.opening-paid-correction-card {
  min-width: 0;
}

.opening-paid-alert {
  margin-bottom: var(--jg-space-md);
}

.opening-paid-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--jg-space-md);
  margin: 0 0 var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
}

.opening-paid-metrics dt,
.correction-diff-grid dt {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  margin-bottom: var(--jg-space-xs);
}

.opening-paid-metrics dd,
.correction-diff-grid dd {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.metric-sub {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  color: var(--jg-color-text-secondary);
}

.pending-correction-box {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  margin-bottom: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.pending-correction-head,
.history-item-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.pending-correction-title,
.history-item-title,
.pending-correction-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.correction-diff-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--jg-space-sm);
  margin: 0;
}

.correction-reason,
.history-item-reason {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.correction-history {
  display: grid;
  gap: var(--jg-space-sm);
}

.history-title {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.history-list {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
  padding: 0;
  list-style: none;
}

.history-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: 1px solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.meta-text {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.amount-num {
  font-variant-numeric: tabular-nums;
}

.submit-form {
  display: grid;
  gap: var(--jg-space-sm);
}

.submit-current-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm);
  background: var(--jg-color-bg-muted);
  border-radius: var(--jg-radius-control);
  font-size: var(--jg-font-size-body);
}

.preview-body {
  display: grid;
  gap: var(--jg-space-sm);
}

.preview-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-xs);
}

.preview-image {
  max-width: 100%;
  max-height: 70vh;
  object-fit: contain;
  margin-inline: auto;
}

@media (max-width: 767px) {
  .opening-paid-correction-card :deep(.t-card__header) {
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--jg-space-sm);
  }

  .opening-paid-correction-card :deep(.t-card__header-wrapper) {
    flex: 1 1 100%;
    min-width: 0;
  }

  .opening-paid-correction-card :deep(.t-card__title) {
    margin-right: 0;
    word-break: normal;
    overflow-wrap: anywhere;
  }

  .opening-paid-correction-card :deep(.t-card__actions) {
    width: 100%;
  }

  .opening-paid-metrics,
  .correction-diff-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
