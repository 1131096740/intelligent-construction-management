<template>
  <section
    v-if="lifecycle && (lifecycle.state === 'pending_archive' || lifecycle.state === 'pending_archive_confirm')"
    class="contract-v2-dual-review"
    aria-label="双方签章归档双人复核"
  >
    <h2>盖章与签章归档</h2>

    <t-alert
      v-if="lastReturnedArchiveReview && lifecycle.state === 'pending_archive'"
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
    <p v-if="notice" role="status">{{ notice }}</p>

    <template v-if="lifecycle.state === 'pending_archive_confirm' && pendingArchiveReview">
      <t-alert
        theme="info"
        title="双方签章原件已提交，等待合同部主管二次确认"
        :message="`由 ${pendingArchiveReview.submittedByName} 上传（共 ${pendingFiles.length} 份PDF），经合同部主管确认归档后合同正式生效。`"
        class="dual-review-alert"
      />
      <ol class="dual-review-file-list">
        <li v-for="file in pendingFiles" :key="file.fileId">
          <div class="dual-review-file-desc">
            <strong>{{ file.fileName }}</strong>
            <span>待合同部主管核对确认</span>
          </div>
          <div class="dual-review-actions">
            <t-button
              v-if="file.canDownload"
              size="small"
              theme="primary"
              variant="text"
              :loading="downloadingFileId === file.fileId"
              :disabled="busy || externalBusy"
              @click="emit('downloadPendingFile', file.fileId)"
            >
              下载核对
            </t-button>
          </div>
        </li>
      </ol>
      <p v-if="!canDirectorConfirm && !canWithdrawArchive && lifecycle.confirmArchiveAction?.reason">
        {{ lifecycle.confirmArchiveAction.reason }}
      </p>
      <div v-if="canDirectorConfirm || canDirectorReturn || canWithdrawArchive" class="dual-review-main-actions">
        <t-button v-if="canDirectorConfirm" theme="primary" :loading="busy" :disabled="externalBusy" @click="openDirectorConfirmDialog">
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

    <template v-else-if="lifecycle.state === 'pending_archive'">
      <p v-if="!canSubmitArchive && lifecycle.submitArchiveAction?.reason">
        {{ lifecycle.submitArchiveAction.reason }}
      </p>
      <p v-else>
        请上传双方签章原件并提交合同部主管二次确认归档；支持1至20份PDF，并保留文件顺序。
      </p>
      <div v-if="canSubmitArchive" class="dual-review-picker jg-file-trigger">
        <!-- ui-rules-ignore: native-file-input; private PDF selection only, upload follows explicit confirmation. -->
        <input
          ref="dualSignedPdfInput"
          aria-label="选择双方签章PDF"
          type="file"
          hidden
          accept="application/pdf"
          multiple
          :disabled="busy || externalBusy"
          @change="onFilesSelected"
        >
        <t-button variant="outline" size="small" :disabled="busy || externalBusy" @click="dualSignedPdfInput?.click()">
          选择双方签章 PDF
        </t-button>
      </div>
      <ol v-if="files.length" class="dual-review-file-list">
        <li v-for="(file, index) in files" :key="file.localId">
          <div class="dual-review-file-desc">
            <strong>{{ file.name }}</strong>
            <span>{{ file.fileId ? '已上传，待提交主管确认' : '待上传' }}</span>
          </div>
          <div class="dual-review-actions">
            <t-button
              size="small"
              variant="text"
              :disabled="!canSubmitArchive || busy || externalBusy || index === 0"
              :aria-label="`上移：${file.name}`"
              @click="moveFile(index, -1)"
            >
              上移
            </t-button>
            <t-button
              size="small"
              variant="text"
              :disabled="!canSubmitArchive || busy || externalBusy || index === files.length - 1"
              :aria-label="`下移：${file.name}`"
              @click="moveFile(index, 1)"
            >
              下移
            </t-button>
            <t-popconfirm
              content="确认移除该附件？"
              :confirm-btn="{ content: '确认移除', theme: 'danger' }"
              cancel-btn="取消"
              @confirm="removeFile(index)"
            >
              <t-button
                size="small"
                theme="danger"
                variant="text"
                :disabled="!canSubmitArchive || busy || externalBusy"
                :aria-label="`移除：${file.name}`"
              >
                移除
              </t-button>
            </t-popconfirm>
          </div>
        </li>
      </ol>
      <div v-if="canSubmitArchive && files.length >= 1 && files.length <= 20" class="dual-review-main-actions">
        <t-button theme="primary" :loading="busy" :disabled="externalBusy" @click="openSubmitDialog">
          提交双方签章原件待主管确认
        </t-button>
      </div>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="submitDialog"
      header="核对并提交双方签章原件"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <form
        v-if="canSubmitArchive"
        class="dual-review-dialog-form"
        @submit.prevent="confirmSubmitForDirector"
      >
        <t-alert
          v-if="submitDialogError"
          theme="error"
          :message="submitDialogError"
          class="dual-review-alert"
        />
        <p>提交后将由合同部主管二次核对并确认归档生效；请先核对文件顺序及本轮签章内容。</p>
        <t-checkbox v-model="submitMatching">我已人工核对原件与本轮合同内容一致</t-checkbox>
        <div class="dual-review-main-actions">
          <t-button type="button" variant="outline" :disabled="busy" @click="submitDialog = false">
            取消
          </t-button>
          <t-button theme="primary" type="submit" :loading="busy" :disabled="!submitMatching">
            提交待主管确认
          </t-button>
        </div>
      </form>
    </t-dialog>

    <t-dialog
      attach="body"
      v-model:visible="directorConfirmDialog"
      header="合同部主管二次确认归档"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <form
        v-if="canDirectorConfirm"
        class="dual-review-dialog-form"
        @submit.prevent="submitDirectorConfirm"
      >
        <t-alert
          v-if="directorConfirmError"
          theme="error"
          :message="directorConfirmError"
          class="dual-review-alert"
        />
        <p>确认归档后双方签章原件不可替换，合同版本将正式生效。</p>
        <t-checkbox v-model="directorMatching">我已核对双方签章原件清晰完整且与本轮审批合同一致</t-checkbox>
        <div class="dual-review-main-actions">
          <t-button type="button" variant="outline" :disabled="busy" @click="directorConfirmDialog = false">
            取消
          </t-button>
          <t-button theme="primary" type="submit" :loading="busy" :disabled="!directorMatching">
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
          class="dual-review-alert"
        />
        <p>退回后合同经办人需按原因补正并重新上传双方签章扫描件。</p>
        <t-textarea
          v-model="returnReason"
          placeholder="请填写退回补正原因（例如：签章漏页、扫描不清、与审批正文不一致等）"
          :maxlength="500"
          :autosize="{ minRows: 3, maxRows: 5 }"
        />
        <div class="dual-review-main-actions">
          <t-button type="button" variant="outline" :disabled="busy" @click="directorReturnDialog = false">
            取消
          </t-button>
          <t-button type="submit" theme="danger" :loading="busy" :disabled="!returnReason.trim()">
            确认退回
          </t-button>
        </div>
      </form>
    </t-dialog>

    <ApprovalWithdrawDialog
      v-model:visible="withdrawDialog"
      title="确认撤回归档提交"
      :facts="withdrawFacts"
      extra-hint="撤回后将解锁本次归档提交，您可直接重新上传双方签章 PDF 原件并再次提交合同部主管确认。"
      :loading="busy"
      :error="withdrawDialogError"
      @confirm="submitWithdrawArchive"
    />

    <ApprovalProgressPanel
      v-if="detail.contractVersionId"
      business-type="contract_archive"
      :business-id="detail.contractVersionId"
      :refresh-key="`${detail.contractVersionId}:${lifecycle?.state ?? ''}:${pendingArchiveReview?.submittedAt ?? ''}`"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import ApprovalWithdrawDialog, { type ApprovalWithdrawFact } from "../../components/ApprovalWithdrawDialog.vue";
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
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "../../components/file-upload-policy.config";

interface ContractV2DualArchiveCompletion {
  actor: string;
  versionId: string;
  kind: "archive_submitted" | "archive_confirmed" | "archive_returned" | "archive_withdrawn";
}

type ReadyLifecycle = Extract<ContractV2LifecycleReadModel, { status: "ready" }>;

interface SelectedSignedPdf {
  localId: string;
  name: string;
  file?: File;
  fileId: string | null;
  contentSha256: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const props = defineProps<{
  detail: ContractDetailReadModel;
  actorUserId?: string;
  contractId: string;
  externalBusy: boolean;
  downloadingFileId?: string | null;
}>();

const emit = defineEmits<{
  completed: [completion: ContractV2DualArchiveCompletion];
  downloadPendingFile: [fileId: string];
}>();

const dualSignedPdfInput = ref<HTMLInputElement>();
const busy = ref(false);
const error = ref("");
const notice = ref("");
const files = ref<SelectedSignedPdf[]>([]);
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
    { label: "已上传原件数", value: `${pendingFiles.value.length} 份 PDF`, emphasis: true }
  ];
});

let disposed = false;
let scopeEpoch = 0;

onBeforeUnmount(() => {
  disposed = true;
  scopeEpoch++;
});

async function reload(contractId = props.contractId, versionId = props.detail.contractVersionId) {
  if (!contractId || !versionId) return;
  const fresh = await fetchContractDetail(contractId, { versionId });
  if (disposed || contractId !== props.contractId || versionId !== props.detail.contractVersionId) return;
  const v2 = fresh.v2Lifecycle;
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

watch(
  () => [props.actorUserId, props.contractId, props.detail.contractVersionId, props.detail.v2Lifecycle] as const,
  ([actor, contractId, versionId], oldValue) => {
    const scopeChanged = !oldValue || oldValue[0] !== actor || oldValue[1] !== contractId || oldValue[2] !== versionId;
    if (scopeChanged) {
      scopeEpoch++;
      busy.value = false;
      files.value = [];
      error.value = "";
      notice.value = "";
      lifecycle.value = null;
      pendingArchiveReview.value = null;
      pendingFiles.value = [];
      lastReturnedArchiveReview.value = null;
      canSubmitArchive.value = false;
      canDirectorConfirm.value = false;
      canDirectorReturn.value = false;
    }
    void reload(contractId, versionId).catch(() => {
      error.value = "归档复核状态加载失败，请刷新合同详情后重试";
    });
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

async function onFilesSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const selected = Array.from(input.files ?? []);
  input.value = "";
  if (!canSubmitArchive.value || busy.value || props.externalBusy) return;
  if (files.value.length + selected.length > 20) {
    error.value = "一次最多提交20份PDF，请减少文件后核对";
    return;
  }
  const epoch = scopeEpoch;
  await run(async () => {
    const additions: SelectedSignedPdf[] = [];
    for (const file of selected) {
      if (
        file.type !== "application/pdf" ||
        !file.name.toLowerCase().endsWith(".pdf") ||
        file.size <= 0 ||
        file.size > PRIVATE_FILE_UPLOAD_MAX_BYTES
      ) {
        throw new Error("请选择非空且不超过100MB的PDF文件");
      }
      const bytes = await file.arrayBuffer();
      if (disposed || epoch !== scopeEpoch) return;
      const contentSha256 = await digestSha256(bytes);
      if (disposed || epoch !== scopeEpoch) return;
      if ([...files.value, ...additions].some((item) => item.name === file.name && item.contentSha256 === contentSha256)) {
        throw new Error("请勿重复选择同一份签章PDF");
      }
      additions.push({
        localId: crypto.randomUUID(),
        name: file.name,
        file,
        fileId: null,
        contentSha256
      });
    }
    files.value.push(...additions);
  });
}

function removeFile(index: number) {
  if (canSubmitArchive.value && !busy.value && !props.externalBusy) {
    files.value.splice(index, 1);
  }
}

function moveFile(index: number, delta: number) {
  if (!canSubmitArchive.value || busy.value || props.externalBusy) return;
  if (index + delta < 0 || index + delta >= files.value.length) return;
  const [item] = files.value.splice(index, 1);
  files.value.splice(index + delta, 0, item);
}

function openSubmitDialog() {
  submitMatching.value = false;
  submitDialogError.value = "";
  submitDialog.value = true;
}

async function confirmSubmitForDirector() {
  const current = lifecycle.value;
  if (!submitMatching.value || !canSubmitArchive.value || !current || !props.actorUserId) return;
  if (files.value.length < 1 || files.value.length > 20) return;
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
    for (const item of files.value) {
      if (!item.fileId) {
        if (!item.file) throw new Error("请重新选择尚未上传的PDF文件");
        const uploaded = await uploadPrivateFile(item.file, item.name, item.localId, () => !disposed && epoch === scopeEpoch);
        if (disposed || epoch !== scopeEpoch) return;
        if (!uploaded || !UUID_PATTERN.test(uploaded.id)) throw new Error("上传未完成，重试将保留已成功的原件");
        item.fileId = uploaded.id;
      }
    }
    const fileIds = files.value.map((item) => item.fileId!);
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
    files.value = [];
    notice.value = "双方签章原件已提交，等待合同部主管二次确认归档";
    emit("completed", { actor, versionId, kind: "archive_submitted" });
  }, submitDialogError);
}

function openDirectorConfirmDialog() {
  directorMatching.value = false;
  directorConfirmError.value = "";
  directorConfirmDialog.value = true;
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
    notice.value = "已退回双方签章原件，待经办人补正后重新上传";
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
</script>

<style scoped>
.contract-v2-dual-review {
  padding: var(--jg-space-md);
  margin-block: var(--jg-space-lg);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-panel);
}
.contract-v2-dual-review h2 {
  font-size: var(--jg-font-size-section-title);
  margin-top: 0;
}
.dual-review-alert {
  margin-bottom: var(--jg-space-md);
}
.dual-review-picker,
.dual-review-dialog-form {
  display: grid;
  gap: var(--jg-space-sm);
}
.dual-review-file-list {
  padding-left: var(--jg-space-lg);
}
.dual-review-file-list li {
  padding-block: var(--jg-space-sm);
  border-bottom: 1px solid var(--jg-color-border);
}
.dual-review-file-desc {
  display: grid;
  gap: var(--jg-space-xs);
  overflow-wrap: anywhere;
}
.dual-review-file-desc span {
  color: var(--jg-color-text-muted);
}
.dual-review-actions,
.dual-review-main-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}
</style>
