<template>
  <t-button
    variant="outline"
    :disabled="disabled"
    @click="open"
  >
    补录已签补充协议（线下补录）
  </t-button>
  <t-dialog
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
            驳回原因：{{ row.reviewReason }}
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
            v-if="detail.canReview && row.status === 'pending_review'"
            class="signed-change-actions"
          >
            <t-button
              size="small"
              variant="outline"
              @click="chooseReview(row)"
            >
              复核
            </t-button>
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
        v-else-if="detail.canSubmit && !detail.changes.some(row => row.status === 'pending_review')"
        id="signed-change-submit-form"
        class="signed-change-form"
        @submit.prevent="submit"
      >
        <label>
          双方已签补充协议（PDF）
          <t-upload
            v-model="files"
            theme="file-input"
            accept=".pdf,application/pdf"
            :auto-upload="false"
            :max="1"
            :disabled="busy"
            placeholder="选择双方已签署的 PDF"
          />
        </label>
        <label>变更说明<t-textarea
          v-model="summary"
          :maxlength="1000"
        /></label>
        <label>增减金额（元）<t-input
          v-model="delta"
          placeholder="增项填正数，减项填负数，无变更填 0"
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
        :business-id="reviewTarget?.id || detail.changes[detail.changes.length - 1]?.id"
        :refresh-key="`${detail.changes.length}:${reviewTarget?.id ?? ''}:${detail.changes[detail.changes.length - 1]?.status ?? ''}`"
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
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import ApprovalProgressPanel from "../../components/ApprovalProgressPanel.vue";
import { normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { formatUnknownApiError } from "../../api/error-message";
import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";
import { toastSuccess } from "../../lib/feedback-toast";
import { formatYuanDisplay } from "../../lib/money";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  downloadPrivateFileByTicket,
  fetchSignedContractChanges,
  reviewSignedContractChange,
  submitSignedContractChange,
  uploadPrivateFile,
  type SignedContractChange,
  type SignedContractChanges
} from "../../api/core-flow-read.api";
import { signedChangeBalanceWarning } from "./signed-change-balance";

const props = defineProps<{ versionId: string; disabled?: boolean; openRequested?: boolean }>();
const visible = ref(false);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const detail = ref<SignedContractChanges>();
const summary = ref("");
const agreement = ref("");
const delta = ref("0");
const files = ref<UploadFile[]>([]);
const uploadedFile = ref<{ source: File; id: string }>();
const reviewTarget = ref<SignedContractChange>();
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
    map[row.id] = [
      {
        id: row.id,
        fileId: row.appendixFileId,
        fileName: `第${row.sequenceNo}次补充协议签署原件.pdf`,
        mimeType: "application/pdf",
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
      files.value.length > 0 ||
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
const statusLabels = { pending_review: "待复核", approved: "已生效", rejected: "已驳回" };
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
    if (generation === token) detail.value = data;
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

watch(() => props.versionId, () => {
  visible.value = false;
  detail.value = undefined;
}, { flush: "sync" });
watch(visible, value => {
  if (!value) {
    generation++;
    password.value = "";
    loading.value = false;
    busy.value = false;
    reviewTarget.value = undefined;
    files.value = [];
    uploadedFile.value = undefined;
    summary.value = "";
    agreement.value = "";
    delta.value = "0";
  }
}, { flush: "sync" });
watch(() => [props.versionId, props.openRequested, props.disabled], () => {
  if (props.openRequested && !visible.value) open();
}, { immediate: true });

function chooseReview(row: SignedContractChange) {
  reviewTarget.value = row;
  decision.value = "approve";
  reviewReason.value = "";
  reviewReasonSelf.value = "";
  password.value = "";
}

async function submit() {
  if (busy.value) return;
  const source = files.value[0]?.raw;
  const details = detail.value;
  const changeSummary = summary.value.trim();
  const paymentAgreementText = agreement.value.trim();
  if (!details?.canSubmit || !source || !changeSummary) {
    error.value = "请上传双方已签补充协议并填写变更说明";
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
    const id = uploadedFile.value?.source === source
      ? uploadedFile.value.id
      : (await uploadPrivateFile(source, source.name)).id;
    if (token !== generation) return;
    uploadedFile.value = { source, id };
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
    files.value = [];
    uploadedFile.value = undefined;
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
    toastSuccess(decision.value === "approve" ? "已复核通过，补充/变更已生效" : "已驳回该补充/变更申请");
    await reload(token, versionId);
  } catch (cause) {
    if (token === generation) error.value = formatUnknownApiError(cause, "复核补充协议失败");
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
