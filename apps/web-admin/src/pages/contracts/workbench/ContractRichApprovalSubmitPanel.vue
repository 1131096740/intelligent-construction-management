<template>
  <t-card
    title="乙方盖章回传"
    size="small"
  >
    <ol
      class="readiness-list"
      aria-label="合同审批准备"
    >
      <li>合同关键信息{{ formSaved ? "已保存" : "待保存" }}</li>
      <li>合同正文 A4 PDF {{ pdfReady ? "已生成" : "待生成" }}</li>
      <li>乙方盖章扫描件{{ files.length ? `已添加 ${files.length} 份` : "待上传" }}</li>
    </ol>
    <t-button
      v-if="bodySaved && !pdfReady"
      variant="outline"
      :disabled="disabled || busy || submitting"
      @click="$emit('download-pdf')"
    >
      生成并下载正文 PDF
    </t-button>
    <t-upload
      v-model="selection"
      theme="file-input"
      accept=".pdf,.jpg,.jpeg,.png,.webp"
      multiple
      :max="20 - files.length"
      :auto-upload="false"
      :disabled="disabled || busy || submitting || !formSaved || !pdfReady || files.length >= 20"
      placeholder="选择乙方盖章扫描件"
      @change="uploadScans"
    />
    <ul
      v-if="files.length"
      class="scan-list"
    >
      <li
        v-for="file in files"
        :key="file.fileId"
      >
        <span>{{ file.originalName ?? "乙方盖章扫描件" }}<template v-if="file.sizeBytes"> · {{ Math.ceil(file.sizeBytes / 1024) }} KB</template></span>
        <t-button
          size="small"
          variant="text"
          :disabled="disabled || busy || submitting"
          :aria-label="`移除 ${file.originalName ?? '乙方盖章扫描件'}`"
          @click="saveScans(files.filter(item => item.fileId !== file.fileId))"
        >
          移除
        </t-button>
      </li>
    </ul>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <t-button
      v-if="submit"
      theme="primary"
      :disabled="!canSubmit"
      :loading="submitting"
      @click="confirmVisible = true"
    >
      发起合同审批
    </t-button>
    <p
      v-else
      class="readiness-hint"
    >
      {{ submissionGuidance ?? "当前签约关系请使用原版式文书办理审批归档。" }}
    </p>
    <t-button
      v-if="!submit && openSubmissionDocument"
      variant="outline"
      :disabled="busy || submitting"
      @click="openSubmissionDocument"
    >
      前往原版式文书
    </t-button>
    <SensitiveActionDialog
      v-if="submit"
      v-model="confirmVisible"
      title="确认提交合同审批？"
      description="提交后将锁定当前合同正文与乙方盖章件，自动发送短信提醒待办审批人，进入合同审批流程。"
      confirm-text="确认提交审批"
      :loading="submitting"
      :error="submissionError"
      @confirm="submitScans"
    />
  </t-card>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import {
  fetchContractDraftOperationCapabilities, uploadContractWorkbenchPrivateFile, type ContractDraftAttachmentModel
} from "../../../api/contract-workbench.api";
import SensitiveActionDialog from "../../../components/SensitiveActionDialog.vue";
import { formatUnknownApiError } from "../../../api/error-message";

const props = defineProps<{
  contractVersionId: string;
  attachments: ContractDraftAttachmentModel[];
  formSaved: boolean;
  bodySaved: boolean;
  pdfReady: boolean;
  disabled: boolean;
  persist: (scans: ContractDraftAttachmentModel[]) => Promise<boolean>;
  submit?: (fileIds: string[]) => Promise<void>;
  submissionGuidance?: string;
  openSubmissionDocument?: () => Promise<void>;
}>();
defineEmits<{ "download-pdf": [] }>();

const slotKey = "counterparty_signed";
const selection = ref<UploadFile[]>([]);
const busy = ref(false);
const error = ref("");
let active = true;
onBeforeUnmount(() => { active = false; });
const files = computed(() => props.attachments.filter(attachment => attachment.slotKey === slotKey));

const confirmVisible = ref(false);
const submitting = ref(false);
const submissionError = ref("");
const canSubmit = computed(() => !props.disabled && !busy.value && !submitting.value &&
  props.formSaved && props.bodySaved && props.pdfReady && files.value.length > 0);

async function submitScans() {
  if (!canSubmit.value || !props.submit) return;
  submitting.value = true;
  submissionError.value = "";
  try {
    await props.submit(files.value.map(file => file.fileId));
    confirmVisible.value = false;
  } catch (failure) {
    if (props.disabled) confirmVisible.value = false;
    submissionError.value = formatUnknownApiError(failure, "合同提交失败，请核对草稿后重试");
  } finally {
    submitting.value = false;
  }
}

async function persistScans(scans: ContractDraftAttachmentModel[]) {
  if (!await props.persist(scans.map((scan, displayOrder) => ({ ...scan, displayOrder })))) {
    error.value = "回传件变更尚未保存，请检查草稿保存状态";
  }
}

async function saveScans(scans: ContractDraftAttachmentModel[]) {
  if (props.disabled || busy.value || submitting.value) return;
  busy.value = true;
  error.value = "";
  try {
    await persistScans(scans);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "回传件变更未保存，请重试");
  } finally {
    busy.value = false;
  }
}

async function uploadScanWithCapability(contractVersionId: string, file: File) {
  const capability = await fetchContractDraftOperationCapabilities(contractVersionId);
  const matchesRequestedVersion = capability.version.id === contractVersionId;
  if (!matchesRequestedVersion) {
    throw new Error("当前草稿已变化，请刷新后核对");
  }
  const operationAllowed = capability.draftOperationAvailableActions.includes("upload_contract_workbench_private_file");
  if (!operationAllowed) throw new Error("当前草稿不可上传回传件，请刷新后核对");
  return uploadContractWorkbenchPrivateFile(contractVersionId, file, file.name, undefined, undefined, slotKey);
}

async function uploadScans(selected: UploadFile[]) {
  if (props.disabled || busy.value || submitting.value || !props.formSaved || !props.pdfReady || !selected.length) return;
  const scans = [...files.value];
  if (scans.length + selected.length > 20) {
    error.value = "最多上传 20 份乙方盖章扫描件";
    selection.value = [];
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    for (const item of selected) {
      if (!active || props.disabled) return;
      if (!item.raw) continue;
      try {
        const file = await uploadScanWithCapability(props.contractVersionId, item.raw);
        if (!active) return;
        scans.push({ slotKey, fileId: file.id, displayOrder: scans.length, originalName: file.originalName, sizeBytes: file.sizeBytes });
      } catch (failure) {
        error.value = formatUnknownApiError(failure, "部分回传件上传失败，请核对后重新选择");
      }
    }
    if (active && scans.length > files.value.length) await persistScans(scans);
  } catch (failure) {
    error.value = formatUnknownApiError(failure, "回传件未保存，请重试");
  } finally {
    selection.value = [];
    busy.value = false;
  }
}
</script>

<style scoped>
.readiness-list, .scan-list { padding-inline-start: var(--jg-space-lg); }
.scan-list li { overflow-wrap: anywhere; }
.readiness-hint { color: var(--jg-text-muted); }
</style>
