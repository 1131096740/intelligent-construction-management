<template>
  <section
    v-if="context?.state !== 'archived' || locked || message"
    class="contract-v2-signing"
    aria-label="盖章与签章归档"
  >
    <header class="contract-v2-signing__header">
      <div>
        <h2>盖章与签章归档</h2>
        <p class="contract-v2-signing__subtitle">
          {{ stageSubtitle }}
        </p>
      </div>
      <div class="signed-main-actions">
        <t-button
          v-if="canSeal"
          theme="primary"
          :loading="busy"
          @click="openSealDialog"
        >
          确认已盖章
        </t-button>
        <t-button
          v-if="canSelectFiles && context?.state === 'pending_archive'"
          theme="primary"
          :loading="busy"
          @click="openArchiveModal"
        >
          上传双方签章原件
        </t-button>
      </div>
    </header>

    <t-alert
      v-if="detail.v2Lifecycle?.status === 'unavailable'"
      theme="warning"
      title="当前合同暂不可在线办理签章归档"
      :message="detail.v2Lifecycle.reason"
      class="contract-v2-signing__alert"
    />
    <t-alert
      v-else-if="context && context.state !== 'archived' && !context.webWriteReleased"
      theme="info"
      message="新版合同办理入口尚未开放，当前资料仅供核对。"
      class="contract-v2-signing__alert"
    />
    <t-alert
      v-else-if="context?.state === 'pending_seal' && !canSeal && !sealIntent"
      theme="info"
      title="当前阶段：待盖章"
      :message="context.sealAction?.reason || '当前等待综合部主管确认我方线下盖章完成，盖章完成后即可由项目合同员上传双方签章原件。'"
      class="contract-v2-signing__alert"
    />
    <t-alert
      v-else-if="context?.state === 'pending_archive' && !context.archiveAction.enabled && !archiveIntent"
      theme="info"
      title="当前阶段：待上传双签件"
      :message="context.archiveAction.reason || '待本项目合同员上传双方签章原件，请将双签扫描件（PDF 或图片）交由项目合同员上传。'"
      class="contract-v2-signing__alert"
    />
    <t-alert
      v-if="message"
      theme="info"
      :message="message"
      role="status"
      class="contract-v2-signing__alert"
    />

    <div
      v-if="sealIntent || canContinueSeal"
      class="signed-main-actions"
    >
      <t-button
        v-if="sealIntent"
        :loading="busy"
        variant="outline"
        @click="querySeal"
      >
        查询本次盖章结果
      </t-button>
      <t-button
        v-if="canContinueSeal"
        :loading="busy"
        variant="outline"
        @click="sealContinueDialog = true"
      >
        按原盖章信息继续
      </t-button>
    </div>

    <template v-if="context?.state === 'pending_archive' || archiveIntent">
      <p class="contract-v2-signing__hint">
        支持上传 1 至 20 份 {{ signedScanPolicy.formatHint }}，按顺序保存；合同部主管自办合同人工核对后可直接归档生效。
      </p>
      <JgFileUploader
        :model-value="uploaderItems"
        variant="dropzone"
        multiple
        :max="20"
        sortable
        :accept="signedScanPolicy.accept"
        :validate-file="validateSignedFile"
        :upload="uploadScanFile"
        :disabled="!canSelectFiles"
        :cleanup-unlinked-on-remove="canSelectFiles"
        :enable-paste="canSelectFiles && !archiveDialog"
        :select-button-text="`选择双方签章原件（${signedScanPolicy.allowsImages ? 'PDF / 图片' : 'PDF'}）`"
        :hint="`支持 1 至 20 份 ${signedScanPolicy.formatHint}，支持拖拽或粘贴截图自动上传，可上下调整页序`"
        preview-reason="合同双方签章原件在线预览"
        download-reason="合同双方签章原件下载"
        @update:model-value="handleUploaderItemsUpdate"
        @error="handleUploaderError"
      />
      <div class="signed-main-actions">
        <t-button
          v-if="canArchive"
          theme="primary"
          :loading="busy"
          :disabled="hasPendingUploads"
          @click="openArchiveDialog"
        >
          归档双方签章原件
        </t-button>
        <t-button
          v-if="archiveIntent"
          :loading="busy"
          variant="outline"
          @click="queryArchive"
        >
          查询本次归档结果
        </t-button>
        <t-button
          v-if="canContinueArchive"
          :loading="busy"
          variant="outline"
          @click="continueDialog = true"
        >
          按原请求继续
        </t-button>
        <t-button
          v-if="canClearArchiveIntent"
          :loading="busy"
          variant="outline"
          theme="danger"
          @click="clearArchiveIntent"
        >
          重新选择双方签章原件
        </t-button>
      </div>
    </template>

    <t-dialog
      v-model:visible="sealDialog"
      header="确认线下盖章"
      confirm-btn="确认已盖章"
      cancel-btn="取消"
      attach="body"
      :confirm-loading="busy"
      :close-on-overlay-click="false"
      @confirm="submitSeal"
    >
      <div class="signed-modal-body">
        <t-alert
          v-if="message"
          theme="warning"
          :message="message"
          role="status"
        />
        <p>请确认我方线下盖章已经完成；确认后将自动通知本项目合同员上传双方签章原件。</p>
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="sealContinueDialog"
      header="继续核对原盖章信息"
      confirm-btn="确认按原盖章信息继续"
      cancel-btn="取消"
      attach="body"
      :confirm-loading="busy"
      :close-on-overlay-click="false"
      @confirm="submitSealContinue"
    >
      <p>将先读取原盖章任务；若仍未确认完成，仅按相同合同、轮次和盖章任务继续确认。</p>
    </t-dialog>

    <t-dialog
      v-model:visible="archiveDialog"
      header="上传并归档双方签章原件"
      width="min(640px, 94vw)"
      :confirm-btn="{ content: '确认归档并生效', theme: 'primary', disabled: !matching || !canArchive || hasPendingUploads }"
      cancel-btn="取消"
      attach="body"
      :confirm-loading="busy"
      :close-on-overlay-click="false"
      @confirm="submitArchive"
    >
      <div class="signed-modal-body">
        <div
          v-if="contractCategoryLabel || settlementBadge"
          class="archive-contract-mode-strip"
          data-testid="archive-contract-mode-strip"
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
          v-if="message"
          theme="warning"
          :message="message"
          role="status"
        />
        <p class="contract-v2-signing__hint">
          支持上传 1 至 20 份 {{ signedScanPolicy.formatHint }}，可调整页序；归档后原件不能替换，合同将正式生效。
        </p>
        <JgFileUploader
          :model-value="uploaderItems"
          variant="dropzone"
          multiple
          :max="20"
          sortable
          :accept="signedScanPolicy.accept"
          :validate-file="validateSignedFile"
          :upload="uploadScanFile"
          :disabled="!canSelectFiles"
          :cleanup-unlinked-on-remove="canSelectFiles"
          :enable-paste="canSelectFiles && archiveDialog"
          :select-button-text="`选择双方签章原件（${signedScanPolicy.allowsImages ? 'PDF / 图片' : 'PDF'}）`"
          :hint="`支持 1 至 20 份 ${signedScanPolicy.formatHint}，支持拖拽或粘贴截图自动上传，可上下调整页序`"
          preview-reason="合同双方签章原件在线预览"
          download-reason="合同双方签章原件下载"
          @update:model-value="handleUploaderItemsUpdate"
          @error="handleUploaderError"
        />
        <t-checkbox v-model="matching">
          我已人工核对双方签章原件清晰完整，且与本轮审批合同内容一致
        </t-checkbox>
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="continueDialog"
      header="继续核对原归档请求"
      confirm-btn="确认按原请求继续"
      cancel-btn="取消"
      attach="body"
      :confirm-loading="busy"
      :close-on-overlay-click="false"
      @confirm="submitContinue"
    >
      <p>将先查询原结果，再核对当前轮次和权限。若仍待核对，仅继续完全相同的原请求，不重新上传或更换文件。</p>
    </t-dialog>
  </section>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ContractDetailReadModel } from "@jiangkong/shared-domain";
import JgFileUploader, { type JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { ContractSettlementBadgeView } from "../../components/contract-type-picker.config";
import {
  inferContractFileMimeType,
  validateContractSignedScanFile
} from "../../components/file-upload-policy.config";
import { toastWarning } from "../../lib/feedback-toast";
import { discardUnlinkedPrivateFileWithCapability } from "../../lib/unlinked-file-cleanup";
import { useContractSignedArchive, type ContractSigningCompletion } from "./use-contract-signed-archive";

const props = defineProps<{
  detail: ContractDetailReadModel;
  actorUserId?: string;
  routeContractId: string;
  externalBusy: boolean;
  contractCategoryLabel?: string;
  settlementBadge?: Pick<ContractSettlementBadgeView, "label" | "tone"> | null;
}>();
const emit = defineEmits<{
  completed: [completion: ContractSigningCompletion];
  lock: [value: boolean];
  "attention-required": [payload: { kind: "seal" | "archive"; message: string }];
}>();
const sealDialog = ref(false);
const sealContinueDialog = ref(false);
const archiveDialog = ref(false);
const continueDialog = ref(false);
const matching = ref(false);
const uploaderItems = ref<JgUploaderFileItem[]>([]);

const {
  context,
  signedScanPolicy,
  busy,
  storageBlocked,
  message,
  sealIntent,
  archiveIntent,
  files,
  canSeal,
  canSelectFiles,
  canArchive,
  canContinueSeal,
  canContinueArchive,
  canClearArchiveIntent,
  locked,
  confirmSeal,
  querySeal,
  continueSeal,
  uploadScanFile,
  syncUploadedFiles,
  confirmArchive,
  queryArchive,
  continueArchive,
  clearArchiveIntent
} = useContractSignedArchive({
  detail: computed(() => props.detail),
  actor: computed(() => props.actorUserId),
  routeContractId: computed(() => props.routeContractId),
  externalBusy: computed(() => props.externalBusy),
  refresh: (completion) => emit("completed", completion)
});

const hasPendingUploads = computed(() =>
  uploaderItems.value.some(
    (item) => item.uploadState === "uploading" || item.uploadState === "failed" || !item.fileId
  )
);

function cleanupUncommittedUploads() {
  const lockedFileIds = new Set(archiveIntent.value?.files.map((item) => item.fileId) ?? []);
  for (const item of uploaderItems.value) {
    if (item.uploadedInSession && item.fileId && !lockedFileIds.has(item.fileId)) {
      void discardUnlinkedPrivateFileWithCapability(item.fileId);
    }
  }
}

function validateSignedFile(file: File): string | null {
  return validateContractSignedScanFile(file, {
    allowsImages: signedScanPolicy.value.allowsImages
  });
}

function handleUploaderItemsUpdate(nextItems: JgUploaderFileItem[]) {
  uploaderItems.value = nextItems;
  const readyEntries = nextItems
    .filter((item): item is JgUploaderFileItem & { fileId: string } =>
      Boolean(item.fileId) && item.uploadState !== "uploading" && item.uploadState !== "failed"
    )
    .map((item) => ({
      localId: item.id,
      name: item.fileName,
      file: item.localFile instanceof File ? item.localFile : undefined,
      fileId: item.fileId
    }));
  syncUploadedFiles(readyEntries);
}

function handleUploaderError(errMessage: string) {
  if (errMessage) {
    message.value = errMessage;
  }
}

const stageSubtitle = computed(() => {
  if (context.value?.state === "pending_seal") {
    return "步骤 1 / 3 · 综合部确认我方线下盖章";
  }
  if (context.value?.state === "pending_archive") {
    return "步骤 2 / 3 · 上传双方签章原件并归档生效";
  }
  return "盖章、上传双方签章原件与归档确认办理区";
});

watch(
  () => props.detail.contractVersionId,
  () => {
    cleanupUncommittedUploads();
    uploaderItems.value = [];
    sealDialog.value = false;
    sealContinueDialog.value = false;
    archiveDialog.value = false;
    continueDialog.value = false;
    matching.value = false;
  }
);
watch(
  () => [archiveIntent.value, files.value.length] as const,
  ([intent, fileCount]) => {
    if (intent) {
      const existingById = new Map(
        uploaderItems.value.filter((item) => item.fileId).map((item) => [item.fileId!, item])
      );
      uploaderItems.value = intent.files.map((entry) => {
        const existing = existingById.get(entry.fileId);
        return {
          id: existing?.id ?? entry.fileId,
          fileId: entry.fileId,
          fileName: entry.name,
          mimeType: existing?.mimeType ?? inferContractFileMimeType(entry.name) ?? "application/pdf",
          sizeBytes: existing?.sizeBytes,
          localFile: existing?.localFile,
          uploadState: "uploaded",
          uploadedInSession: false,
          canRemove: false
        };
      });
      return;
    }
    if (fileCount === 0 && !hasPendingUploads.value && uploaderItems.value.length > 0) {
      uploaderItems.value = [];
    }
  },
  { immediate: true }
);
watch(locked, (value) => emit("lock", value), { immediate: true });
onBeforeUnmount(() => {
  cleanupUncommittedUploads();
  emit("lock", false);
});

function openSealDialog() {
  if (!canSeal.value) return;
  sealDialog.value = true;
}

function openArchiveDialog() {
  matching.value = false;
  archiveDialog.value = true;
}

function openArchiveModal() {
  if (canSelectFiles.value || archiveIntent.value) {
    openArchiveDialog();
  }
}

async function submitSeal() {
  const completed = await confirmSeal();
  if (completed) {
    sealDialog.value = false;
    return;
  }
  if (message.value) {
    toastWarning(message.value);
  }
  if (sealIntent.value || storageBlocked.value) {
    sealDialog.value = false;
    emit("attention-required", {
      kind: "seal",
      message: message.value || "盖章结果待核对，请前往凭证资料区核对"
    });
  }
}

async function submitSealContinue() {
  const completed = await continueSeal();
  if (completed) {
    sealContinueDialog.value = false;
    return;
  }
  if (message.value) {
    toastWarning(message.value);
  }
}

async function submitArchive() {
  if (!matching.value || !canArchive.value || hasPendingUploads.value) return;
  const completed = await confirmArchive();
  if (completed) {
    uploaderItems.value = [];
    archiveDialog.value = false;
    return;
  }
  if (message.value) {
    toastWarning(message.value);
  }
  if (archiveIntent.value || storageBlocked.value) {
    archiveDialog.value = false;
    emit("attention-required", {
      kind: "archive",
      message: message.value || "归档结果待核对，请前往凭证资料区查看恢复操作"
    });
  }
}

async function submitContinue() {
  const completed = await continueArchive();
  if (completed) {
    continueDialog.value = false;
    return;
  }
  if (message.value) {
    toastWarning(message.value);
  }
}

defineExpose({
  openSealDialog,
  openArchiveModal
});
</script>
<style scoped>
.contract-v2-signing {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.contract-v2-signing__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md);
}
.contract-v2-signing h2 {
  font-size: var(--jg-font-size-section-title);
  margin: 0;
}
.contract-v2-signing__subtitle,
.contract-v2-signing__hint {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.contract-v2-signing__alert {
  margin: 0;
}
.signed-main-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
.signed-modal-body {
  display: grid;
  gap: var(--jg-space-md);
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
