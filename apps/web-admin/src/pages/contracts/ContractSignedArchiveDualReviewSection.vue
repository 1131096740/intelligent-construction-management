<template>
  <section
    v-if="showSection"
    class="contract-v2-dual-review"
    aria-label="双方签章归档双人复核"
  >
    <header class="dual-review-header">
      <div>
        <h2>双方签章原件与归档确认</h2>
        <p class="dual-review-subtitle">
          {{ stageSubtitle }}
        </p>
      </div>
      <div class="dual-review-main-actions">
        <t-button
          v-if="lifecycle?.state === 'pending_archive' && canSubmitArchive"
          theme="primary"
          :loading="busy"
          :disabled="externalBusy"
          @click="openUploadModal"
        >
          上传双方签章原件
        </t-button>
        <t-button
          v-if="lifecycle?.state === 'pending_archive_confirm' && canDirectorConfirm"
          theme="primary"
          :loading="busy"
          :disabled="externalBusy"
          @click="openDirectorConfirmDialog"
        >
          确认归档并生效
        </t-button>
      </div>
    </header>

    <t-alert
      v-if="loadError"
      theme="error"
      title="归档复核状态加载失败"
      :message="loadError"
      class="dual-review-alert"
    >
      <template #operation>
        <t-button
          size="small"
          variant="outline"
          :loading="reloading"
          @click="retryReload"
        >
          重试加载
        </t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="lastReturnedArchiveReview && lifecycle?.state === 'pending_archive'"
      theme="warning"
      :title="`上次归档提交已由 ${lastReturnedArchiveReview.reviewedByName} 退回补正`"
      :message="lastReturnedArchiveReview.returnReason || '请核对双方签章扫描件后重新上传'"
      class="dual-review-alert"
    />

    <t-alert
      v-if="error"
      theme="error"
      :message="error"
      class="dual-review-alert"
    />
    <t-alert
      v-if="notice"
      theme="success"
      :message="notice"
      role="status"
      class="dual-review-alert"
    />

    <template v-if="lifecycle?.state === 'pending_archive_confirm' && pendingArchiveReview">
      <t-alert
        theme="info"
        title="双方签章原件已提交，等待合同部主管确认归档"
        :message="`由 ${pendingArchiveReview.submittedByName} 上传（共 ${pendingFiles.length} 份原件），经合同部主管确认归档后合同正式生效。`"
        class="dual-review-alert"
      />
      <JgInlineFileGallery
        v-if="pendingGalleryItems.length"
        :items="pendingGalleryItems"
        pdf-preview-mode="dialog"
        preview-reason="待归档确认双方签章原件在线预览"
        download-reason="待归档确认双方签章原件下载"
      />
      <t-alert
        v-if="!canDirectorConfirm && !canWithdrawArchive"
        theme="info"
        :message="lifecycle.confirmArchiveAction?.reason || '当前等待合同部主管核对双方签章原件并确认归档生效。'"
        class="dual-review-alert"
      />
      <div
        v-if="canDirectorConfirm || canDirectorReturn || canWithdrawArchive"
        class="dual-review-main-actions"
      >
        <t-button
          v-if="canDirectorConfirm"
          theme="primary"
          :loading="busy"
          :disabled="externalBusy"
          @click="openDirectorConfirmDialog"
        >
          确认归档并生效
        </t-button>
        <t-button
          v-if="canDirectorReturn"
          :loading="busy"
          :disabled="externalBusy"
          variant="outline"
          theme="danger"
          @click="openDirectorReturnDialog"
        >
          退回补正
        </t-button>
        <t-button
          v-if="canWithdrawArchive"
          :loading="busy"
          :disabled="externalBusy"
          variant="outline"
          theme="warning"
          @click="openWithdrawDialog"
        >
          撤回归档提交
        </t-button>
      </div>
    </template>

    <template v-else-if="lifecycle?.state === 'pending_archive'">
      <t-alert
        v-if="!canSubmitArchive"
        theme="info"
        title="当前阶段：待上传双签件"
        :message="unauthorizedUploadGuidance"
        class="dual-review-alert"
      />
      <template v-else>
        <p class="dual-review-hint">
          请上传双方签章原件并提交合同部主管确认归档；支持 1 至 20 份 {{ signedScanPolicy.formatHint }}，并保留文件顺序。
        </p>
        <JgFileUploader
          v-model="uploaderItems"
          variant="dropzone"
          multiple
          :max="20"
          sortable
          :accept="signedScanPolicy.accept"
          :validate-file="validateDualSignedFile"
          :upload="uploadDualArchiveFileWithCapability"
          :disabled="!canSubmitArchive || busy || externalBusy"
          :enable-paste="canSubmitArchive && !submitDialog"
          :select-button-text="`选择双方签章原件（${signedScanPolicy.allowsImages ? 'PDF / 图片' : 'PDF'}）`"
          :hint="`支持 1 至 20 份 ${signedScanPolicy.formatHint}，支持拖拽或粘贴截图自动上传，可上下调整页序`"
          preview-reason="合同双方签章原件在线预览"
          download-reason="合同双方签章原件下载"
          @remove="handleUploaderRemove"
          @error="handleUploaderError"
        />
        <div
          v-if="readyFileIds.length >= 1 && readyFileIds.length <= 20"
          class="dual-review-main-actions"
        >
          <t-button
            theme="primary"
            :loading="busy"
            :disabled="externalBusy || hasPendingUploads"
            @click="openUploadModal"
          >
            核对并提交主管确认
          </t-button>
        </div>
      </template>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="submitDialog"
      header="上传并提交双方签章原件"
      width="min(640px, 94vw)"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <form
        v-if="canSubmitArchive"
        class="dual-review-dialog-form"
        @submit.prevent="confirmSubmitForDirector"
      >
        <div
          v-if="contractCategoryLabel || settlementBadge"
          class="archive-contract-mode-strip"
          data-testid="dual-archive-submit-mode-strip"
        >
          <span class="archive-contract-mode-strip__label">合同归档口径核对</span>
          <div class="archive-contract-mode-strip__badges">
            <strong v-if="contractCategoryLabel">{{ contractCategoryLabel }}</strong>
            <JgStatusTag
              v-if="settlementBadge"
              :label="settlementBadge.label"
              :tone="settlementBadge.tone"
              size="small"
            />
          </div>
        </div>
        <t-alert
          v-if="lastReturnedArchiveReview && lifecycle?.state === 'pending_archive'"
          theme="warning"
          :title="`上次提交已由 ${lastReturnedArchiveReview.reviewedByName} 退回补正`"
          :message="lastReturnedArchiveReview.returnReason || '请核对双方签章扫描件后重新上传'"
        />
        <t-alert
          v-if="submitDialogError"
          theme="error"
          :message="submitDialogError"
        />
        <p class="dual-review-hint">
          支持上传 1 至 20 份 {{ signedScanPolicy.formatHint }}，可上下调整页序；提交后将通知合同部主管确认归档生效。
        </p>
        <JgFileUploader
          v-model="uploaderItems"
          variant="dropzone"
          multiple
          :max="20"
          sortable
          :accept="signedScanPolicy.accept"
          :validate-file="validateDualSignedFile"
          :upload="uploadDualArchiveFileWithCapability"
          :disabled="!canSubmitArchive || busy || externalBusy"
          :enable-paste="canSubmitArchive && submitDialog"
          :select-button-text="`选择双方签章原件（${signedScanPolicy.allowsImages ? 'PDF / 图片' : 'PDF'}）`"
          :hint="`支持 1 至 20 份 ${signedScanPolicy.formatHint}，支持拖拽或粘贴截图自动上传，可上下调整页序`"
          preview-reason="合同双方签章原件在线预览"
          download-reason="合同双方签章原件下载"
          @remove="handleUploaderRemove"
          @error="handleUploaderError"
        />
        <t-checkbox v-model="submitMatching">
          我已人工核对双方签章原件清晰完整，且与本轮审批合同内容一致
        </t-checkbox>
        <div class="dual-review-dialog-footer">
          <t-button
            type="button"
            variant="outline"
            :disabled="busy"
            @click="submitDialog = false"
          >
            取消
          </t-button>
          <t-button
            theme="primary"
            type="submit"
            :loading="busy"
            :disabled="!submitMatching || !canSubmitReady"
          >
            提交待主管确认
          </t-button>
        </div>
      </form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="directorConfirmDialog"
      header="核对并确认双方签章归档"
      width="min(640px, 94vw)"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <form
        v-if="canDirectorConfirm"
        class="dual-review-dialog-form"
        @submit.prevent="submitDirectorConfirm"
      >
        <div
          v-if="contractCategoryLabel || settlementBadge"
          class="archive-contract-mode-strip"
          data-testid="dual-archive-confirm-mode-strip"
        >
          <span class="archive-contract-mode-strip__label">合同归档口径核对</span>
          <div class="archive-contract-mode-strip__badges">
            <strong v-if="contractCategoryLabel">{{ contractCategoryLabel }}</strong>
            <JgStatusTag
              v-if="settlementBadge"
              :label="settlementBadge.label"
              :tone="settlementBadge.tone"
              size="small"
            />
          </div>
        </div>
        <t-alert
          v-if="directorConfirmError"
          theme="error"
          :message="directorConfirmError"
        />
        <t-alert
          v-if="pendingArchiveReview"
          theme="info"
          :message="`由 ${pendingArchiveReview.submittedByName} 上传（共 ${pendingFiles.length} 份原件），确认归档后原件不可替换，合同版本将正式生效。`"
        />
        <JgInlineFileGallery
          v-if="directorConfirmDialog && pendingGalleryItems.length"
          :items="pendingGalleryItems"
          pdf-preview-mode="dialog"
          preview-reason="合同部主管归档复核在线预览双方签章原件"
          download-reason="合同部主管归档复核下载双方签章原件"
        />
        <t-checkbox v-model="directorMatching">
          我已核对双方签章原件清晰完整且与本轮审批合同一致
        </t-checkbox>
        <div class="dual-review-dialog-footer">
          <t-button
            type="button"
            variant="outline"
            :disabled="busy"
            @click="directorConfirmDialog = false"
          >
            取消
          </t-button>
          <t-button
            v-if="canDirectorReturn"
            type="button"
            variant="outline"
            theme="danger"
            :disabled="busy"
            @click="switchToDirectorReturnDialog"
          >
            退回补正
          </t-button>
          <t-button
            theme="primary"
            type="submit"
            :loading="busy"
            :disabled="!directorMatching"
          >
            确认归档并生效
          </t-button>
        </div>
      </form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="directorReturnDialog"
      header="退回双方签章原件补正"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <form
        v-if="canDirectorReturn"
        class="dual-review-dialog-form"
        @submit.prevent="submitDirectorReturn"
      >
        <t-alert
          v-if="directorReturnError"
          theme="error"
          :message="directorReturnError"
        />
        <p class="dual-review-hint">
          退回后将立即短信通知提交人按原因补正并重新上传双方签章原件。
        </p>
        <t-textarea
          v-model="returnReason"
          placeholder="请填写退回补正原因（例如：签章漏页、扫描不清、与审批正文不一致等）"
          :maxlength="500"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
        <div class="dual-review-dialog-footer">
          <t-button
            type="button"
            variant="outline"
            :disabled="busy"
            @click="directorReturnDialog = false"
          >
            取消
          </t-button>
          <t-button
            type="submit"
            theme="danger"
            :loading="busy"
            :disabled="!returnReason.trim()"
          >
            确认退回
          </t-button>
        </div>
      </form>
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialog"
      title="确认撤回归档提交"
      :facts="withdrawFacts"
      extra-hint="撤回后将解锁本次归档提交，您可直接重新上传双方签章原件（PDF 或图片）并再次提交合同部主管确认。"
      :loading="busy"
      :error="withdrawDialogError"
      @confirm="submitWithdrawArchive"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
import JgFileUploader, { type JgFileUploadResult, type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { ContractSettlementBadgeView } from "../../components/contract-type-picker.config";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { broadcastWorkItemsMutated } from "../../app/work-item-sync";
import type {
  ContractDetailReadModel,
  ContractV2LifecycleReadModel,
  ContractV2PendingArchiveReviewReadModel,
  ContractV2ReturnedArchiveReviewReadModel
} from "@jiangkong/shared-domain";
import {
  confirmSignedContractArchiveV2Review,
  fetchContractDetail,
  returnSignedContractArchiveV2Review,
  submitSignedContractArchiveV2,
  uploadPrivateFile,
  withdrawSignedContractArchiveV2Review
} from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import {
  inferContractFileMimeType,
  resolveSignedScanUploadPolicy,
  validateContractSignedScanFile
} from "../../components/file-upload-policy.config";

interface ContractV2DualArchiveCompletion {
  actor: string;
  versionId: string;
  kind: "archive_submitted" | "archive_confirmed" | "archive_returned" | "archive_withdrawn";
}

type ReadyLifecycle = Extract<ContractV2LifecycleReadModel, { status: "ready" }>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const props = defineProps<{
  detail: ContractDetailReadModel;
  actorUserId?: string;
  contractId: string;
  externalBusy: boolean;
  downloadingFileId?: string | null;
  contractCategoryLabel?: string;
  settlementBadge?: Pick<ContractSettlementBadgeView, "label" | "tone"> | null;
}>();

const emit = defineEmits<{
  completed: [completion: ContractV2DualArchiveCompletion];
  downloadPendingFile: [fileId: string];
}>();

const busy = ref(false);
const reloading = ref(false);
const loadError = ref("");
const error = ref("");
const notice = ref("");
const uploaderItems = ref<JgUploaderFileItem[]>([]);
const uploadedFileHashes = new Map<string, string>();
const lifecycle = ref<ReadyLifecycle | null>(null);
const pendingArchiveReview = ref<ContractV2PendingArchiveReviewReadModel | null>(null);
const pendingFiles = ref<ContractV2PendingArchiveReviewReadModel["files"]>([]);
const lastReturnedArchiveReview = ref<ContractV2ReturnedArchiveReviewReadModel | null>(null);
const canSubmitArchive = ref(false);
const canDirectorConfirm = ref(false);
const canDirectorReturn = ref(false);

const submitDialog = ref(false);
const submitDialogError = ref("");
const submitMatching = ref(false);
const directorConfirmDialog = ref(false);
const directorConfirmError = ref("");
const directorMatching = ref(false);
const directorReturnDialog = ref(false);
const directorReturnError = ref("");
const returnReason = ref("");
const withdrawDialog = ref(false);
const withdrawDialogError = ref("");

const showSection = computed(() =>
  Boolean(
    loadError.value ||
    (lifecycle.value &&
      (lifecycle.value.state === "pending_archive" ||
        lifecycle.value.state === "pending_archive_confirm"))
  )
);

const signedScanPolicy = computed(() =>
  resolveSignedScanUploadPolicy(lifecycle.value?.signedFilePolicy)
);

const pendingGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  pendingFiles.value.map((file, index) => ({
    id: `v2-pending-${file.fileId}-${index}`,
    fileId: file.fileId,
    fileName: file.fileName,
    mimeType: inferContractFileMimeType(file.fileName) ?? "application/pdf",
    canDownload: Boolean(file.canDownload),
    disabledReason: file.canDownload ? undefined : "当前账号无权预览或下载该待确认归档件",
    metaItems: [`第 ${index + 1} 份`, "待合同部主管核对确认"],
    onDownload: file.canDownload
      ? async () => {
          emit("downloadPendingFile", file.fileId);
        }
      : undefined
  }))
);

const stageSubtitle = computed(() => {
  if (lifecycle.value?.state === "pending_archive_confirm") {
    return "步骤 3 / 3 · 合同部主管核对双方签章原件并确认归档";
  }
  if (lifecycle.value?.state === "pending_archive") {
    return `步骤 2 / 3 · 上传双方签章原件（${signedScanPolicy.value.allowsImages ? "PDF 或图片" : "PDF"}）`;
  }
  return "双方签章原件上传与归档复核";
});

const unauthorizedUploadGuidance = computed(() => {
  const backendReason = lifecycle.value?.submitArchiveAction?.reason?.trim();
  const baseGuide = "待本项目合同员上传双方签章原件，请将双签扫描件（PDF 或清晰图片）交由项目合同员上传。";
  if (!backendReason) return baseGuide;
  if (/合同员/.test(backendReason)) return `${backendReason}。${baseGuide}`;
  return baseGuide;
});

const canWithdrawArchive = computed(() =>
  Boolean(
    lifecycle.value &&
      lifecycle.value.state === "pending_archive_confirm" &&
      pendingArchiveReview.value &&
      pendingArchiveReview.value.submittedByUserId === lifecycle.value.actorUserId
  )
);

const withdrawFacts = computed<ApprovalWithdrawFact[]>(() => {
  const review = pendingArchiveReview.value;
  if (!review) return [];
  return [
    { label: "提交经办人", value: review.submittedByName },
    { label: "已上传原件数", value: `${pendingFiles.value.length} 份原件`, emphasis: true }
  ];
});

const hasPendingUploads = computed(() =>
  uploaderItems.value.some(
    (item) => item.uploadState === "uploading" || item.uploadState === "failed" || !item.fileId
  )
);

const readyFileIds = computed(() =>
  uploaderItems.value
    .filter((item): item is JgUploaderFileItem & { fileId: string } =>
      Boolean(item.fileId) && item.uploadState !== "uploading" && item.uploadState !== "failed"
    )
    .map((item) => item.fileId)
);

const canSubmitReady = computed(
  () =>
    canSubmitArchive.value &&
    !hasPendingUploads.value &&
    readyFileIds.value.length >= 1 &&
    readyFileIds.value.length <= 20
);

function cleanupUncommittedUploads() {
  for (const item of uploaderItems.value) {
    if (item.uploadedInSession && item.fileId) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

let disposed = false;
let scopeEpoch = 0;

onBeforeUnmount(() => {
  disposed = true;
  scopeEpoch++;
  cleanupUncommittedUploads();
});

function applyLifecycleFromReadModel(v2: ContractV2LifecycleReadModel | undefined | null) {
  if (!v2 || v2.status !== "ready") {
    lifecycle.value = null;
    pendingArchiveReview.value = null;
    pendingFiles.value = [];
    lastReturnedArchiveReview.value = null;
    canSubmitArchive.value = false;
    canDirectorConfirm.value = false;
    canDirectorReturn.value = false;
    return;
  }
  lifecycle.value = v2;
  pendingArchiveReview.value = v2.pendingArchiveReview ?? null;
  pendingFiles.value = v2.pendingArchiveReview ? v2.pendingArchiveReview.files : [];
  lastReturnedArchiveReview.value = v2.lastReturnedArchiveReview ?? null;
  canSubmitArchive.value = v2.submitArchiveAction ? v2.submitArchiveAction.enabled : false;
  canDirectorConfirm.value = v2.confirmArchiveAction ? v2.confirmArchiveAction.enabled : false;
  canDirectorReturn.value = v2.returnArchiveAction ? v2.returnArchiveAction.enabled : false;
}

async function reload(contractId = props.contractId, versionId = props.detail.contractVersionId) {
  if (!contractId || !versionId) return;
  reloading.value = true;
  try {
    const fresh = await fetchContractDetail(contractId, { versionId });
    if (disposed || contractId !== props.contractId || versionId !== props.detail.contractVersionId) return;
    loadError.value = "";
    applyLifecycleFromReadModel(fresh.v2Lifecycle);
  } finally {
    if (!disposed) {
      reloading.value = false;
    }
  }
}

function retryReload() {
  loadError.value = "";
  void reload(props.contractId, props.detail.contractVersionId).catch((cause) => {
    loadError.value = formatUnknownApiError(cause, "归档复核状态加载失败，请点击重试或刷新合同详情");
  });
}

watch(
  () => [props.actorUserId, props.contractId, props.detail.contractVersionId, props.detail.v2Lifecycle] as const,
  ([actor, contractId, versionId, nextLifecycle], oldValue) => {
    const scopeChanged = !oldValue || oldValue[0] !== actor || oldValue[1] !== contractId || oldValue[2] !== versionId;
    if (scopeChanged) {
      cleanupUncommittedUploads();
      scopeEpoch++;
      busy.value = false;
      uploaderItems.value = [];
      uploadedFileHashes.clear();
      error.value = "";
      loadError.value = "";
      notice.value = "";
      submitDialog.value = false;
      submitDialogError.value = "";
      submitMatching.value = false;
      directorConfirmDialog.value = false;
      directorConfirmError.value = "";
      directorMatching.value = false;
      directorReturnDialog.value = false;
      directorReturnError.value = "";
      returnReason.value = "";
      withdrawDialog.value = false;
      withdrawDialogError.value = "";
    }
    // 优先使用父级详情已读取的 v2Lifecycle 同步初始化；仅当父级未下发 v2Lifecycle 时才补拉，避免挂载重复请求 fetchContractDetail。
    applyLifecycleFromReadModel(nextLifecycle);
    if (!nextLifecycle && contractId && versionId) {
      void reload(contractId, versionId).catch((cause) => {
        if (!disposed && contractId === props.contractId && versionId === props.detail.contractVersionId) {
          loadError.value = formatUnknownApiError(cause, "归档复核状态刷新失败，请点击重试或刷新合同详情");
        }
      });
    }
  },
  { immediate: true }
);

async function run(action: () => Promise<void>, targetError = error) {
  if (busy.value || props.externalBusy) return;
  busy.value = true;
  targetError.value = "";
  notice.value = "";
  try {
    await action();
  } catch (cause) {
    targetError.value = formatUnknownApiError(cause, "归档复核操作未完成，请刷新合同详情后重试");
  } finally {
    busy.value = false;
  }
}

async function digestSha256(bytes: ArrayBuffer): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");
}

function validateDualSignedFile(file: File): string | null {
  return validateContractSignedScanFile(file, {
    allowsImages: signedScanPolicy.value.allowsImages
  });
}

function handleUploaderRemove(item: JgUploaderFileItem) {
  if (item.fileId) {
    uploadedFileHashes.delete(item.fileId);
  }
}

function handleUploaderError(errMessage: string) {
  if (!errMessage) return;
  if (submitDialog.value) {
    submitDialogError.value = errMessage;
  } else {
    error.value = errMessage;
  }
}

async function uploadDualArchiveFileWithCapability(
  file: File,
  options: { idempotencyKey: string }
): Promise<JgFileUploadResult> {
  if (!canSubmitArchive.value || props.externalBusy) {
    throw new Error("当前不可上传双方签章原件");
  }
  const policy = signedScanPolicy.value;
  const formatError = validateContractSignedScanFile(file, { allowsImages: policy.allowsImages });
  if (formatError) {
    throw new Error(formatError);
  }
  const epoch = scopeEpoch;
  const bytes = await file.arrayBuffer();
  if (disposed || epoch !== scopeEpoch) {
    throw new Error("当前合同已切换，上传已取消");
  }
  const contentSha256 = await digestSha256(bytes);
  if (disposed || epoch !== scopeEpoch) {
    throw new Error("当前合同已切换，上传已取消");
  }
  const duplicated = uploaderItems.value.some((entry) => {
    const existingHash = entry.fileId ? uploadedFileHashes.get(entry.fileId) : undefined;
    return entry.fileName === file.name && existingHash === contentSha256;
  });
  if (duplicated) {
    throw new Error("请勿重复选择同一份双方签章原件");
  }
  const uploaded = await uploadPrivateFile(
    file,
    file.name,
    options.idempotencyKey,
    () => !disposed && epoch === scopeEpoch
  );
  if (disposed || epoch !== scopeEpoch) {
    throw new Error("当前合同已切换，上传已取消");
  }
  if (!uploaded || !UUID_PATTERN.test(uploaded.id)) {
    throw new Error("上传未完成，请点击重试");
  }
  uploadedFileHashes.set(uploaded.id, contentSha256);
  error.value = "";
  submitDialogError.value = "";
  return {
    fileId: uploaded.id,
    fileName: file.name,
    mimeType: file.type || inferContractFileMimeType(file.name) || undefined,
    sizeBytes: file.size
  };
}

function openUploadModal() {
  if (!canSubmitArchive.value) return;
  submitMatching.value = false;
  submitDialogError.value = "";
  submitDialog.value = true;
}

async function confirmSubmitForDirector() {
  const current = lifecycle.value;
  if (!submitMatching.value || !canSubmitArchive.value || !current || !props.actorUserId) return;
  if (hasPendingUploads.value || readyFileIds.value.length < 1 || readyFileIds.value.length > 20) return;
  const epoch = scopeEpoch;
  const versionId = current.contractVersionId;
  const actor = props.actorUserId;
  const captured = {
    expectedApprovalInstanceId: current.approvalInstanceId,
    expectedSealTaskId: current.sealTaskId,
    documentContentRevision: current.documentContentRevision,
    documentContentFingerprint: current.documentContentFingerprint
  };
  await run(async () => {
    const fileIds = [...readyFileIds.value];
    if (new Set(fileIds).size !== fileIds.length) throw new Error("原件引用重复，已停止提交，请核对上传文件");
    await submitSignedContractArchiveV2(
      versionId,
      {
        ...captured,
        fileIds,
        confirmedMatchingSignedDocument: true
      },
      () => !disposed && epoch === scopeEpoch
    );
    if (disposed || epoch !== scopeEpoch) return;
    submitDialog.value = false;
    uploaderItems.value = [];
    uploadedFileHashes.clear();
    notice.value = "双方签章原件已提交，等待合同部主管确认归档";
    emit("completed", { actor, versionId, kind: "archive_submitted" });
  }, submitDialogError);
}

function openDirectorConfirmDialog() {
  if (!canDirectorConfirm.value) return;
  directorMatching.value = false;
  directorConfirmError.value = "";
  directorConfirmDialog.value = true;
}

function switchToDirectorReturnDialog() {
  directorConfirmDialog.value = false;
  openDirectorReturnDialog();
}

async function submitDirectorConfirm() {
  const current = lifecycle.value;
  const review = pendingArchiveReview.value;
  if (!directorMatching.value || !canDirectorConfirm.value || !current || !review || !props.actorUserId) return;
  const epoch = scopeEpoch;
  const versionId = current.contractVersionId;
  const reviewId = review.reviewId;
  const actor = props.actorUserId;
  await run(async () => {
    await confirmSignedContractArchiveV2Review(
      versionId,
      reviewId,
      {
        idempotencyKey: crypto.randomUUID(),
        confirmedMatchingSignedDocument: true
      },
      () => !disposed && epoch === scopeEpoch
    );
    if (disposed || epoch !== scopeEpoch) return;
    directorConfirmDialog.value = false;
    notice.value = "合同部主管已确认双方签章原件归档，合同已正式生效";
    emit("completed", { actor, versionId, kind: "archive_confirmed" });
  }, directorConfirmError);
}

function openDirectorReturnDialog() {
  if (!canDirectorReturn.value) return;
  returnReason.value = "";
  directorReturnError.value = "";
  directorReturnDialog.value = true;
}

async function submitDirectorReturn() {
  const current = lifecycle.value;
  const review = pendingArchiveReview.value;
  const trimmed = returnReason.value.trim();
  if (!trimmed) {
    directorReturnError.value = "请填写退回补正原因";
    return;
  }
  if (!canDirectorReturn.value || !current || !review || !props.actorUserId) return;
  const epoch = scopeEpoch;
  const versionId = current.contractVersionId;
  const reviewId = review.reviewId;
  const actor = props.actorUserId;
  await run(async () => {
    await returnSignedContractArchiveV2Review(
      versionId,
      reviewId,
      { reason: trimmed },
      () => !disposed && epoch === scopeEpoch
    );
    if (disposed || epoch !== scopeEpoch) return;
    directorReturnDialog.value = false;
    notice.value = "已退回双方签章原件，待合同员补正后重新上传";
    emit("completed", { actor, versionId, kind: "archive_returned" });
  }, directorReturnError);
}

function openWithdrawDialog() {
  withdrawDialogError.value = "";
  withdrawDialog.value = true;
}

async function submitWithdrawArchive(reason: string) {
  const current = lifecycle.value;
  const review = pendingArchiveReview.value;
  if (!canWithdrawArchive.value || !current || !review || !props.actorUserId) return;
  const epoch = scopeEpoch;
  const versionId = current.contractVersionId;
  const reviewId = review.reviewId;
  const actor = props.actorUserId;
  await run(async () => {
    await withdrawSignedContractArchiveV2Review(
      versionId,
      reviewId,
      reason ? { reason } : {},
      () => !disposed && epoch === scopeEpoch
    );
    if (disposed || epoch !== scopeEpoch) return;
    withdrawDialog.value = false;
    broadcastWorkItemsMutated(actor, `/contracts/${versionId}/signed-archive-submissions/${reviewId}/withdraw`);
    notice.value = "已撤回归档提交，可直接重新上传双方签章原件并再次提交";
    emit("completed", { actor, versionId, kind: "archive_withdrawn" });
    await reload(props.contractId, versionId);
  }, withdrawDialogError);
}

defineExpose({
  openUploadModal,
  openDirectorReviewModal: openDirectorConfirmDialog
});
</script>

<style scoped>
.contract-v2-dual-review {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.dual-review-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
}
.contract-v2-dual-review h2 {
  font-size: var(--jg-font-size-section-title);
  margin: 0;
}
.dual-review-subtitle,
.dual-review-hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.dual-review-alert {
  margin: 0;
}
.dual-review-dialog-form {
  display: grid;
  gap: var(--jg-space-md);
}
.dual-review-main-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.dual-review-dialog-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.archive-contract-mode-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.archive-contract-mode-strip__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.archive-contract-mode-strip__badges {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}
</style>
