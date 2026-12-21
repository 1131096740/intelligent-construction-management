<template>
  <span
    v-if="available"
    class="approval-document-actions"
  >
    <t-button
      class="approval-document-preview-trigger"
      theme="default"
      variant="outline"
      :loading="previewLoading"
      @click="openPreview"
    >
      {{ incomplete ? "预览当前审批单（审批中）" : "预览审批单" }}
    </t-button>
    <t-button
      class="approval-document-download"
      theme="primary"
      variant="outline"
      :loading="downloading"
      @click="download"
    >
      <template #icon>
        <JgNavIcon
          name="download"
          :size="15"
        />
      </template>
      {{ incomplete ? "下载当前审批单 PDF（审批中）" : "下载审批单 PDF" }}
    </t-button>
  </span>
  <JgPdfPreviewDialog
    :visible="previewVisible"
    :title="incomplete ? '审批单在线预览（审批中 · 仅供查看）' : '审批单在线预览'"
    aria-label="审批单在线预览"
    :url="previewUrl"
    :blob="previewBlob"
    context-label="审批单"
    :loading="previewLoading"
    loading-text="正在生成审批单预览…"
    :error="previewError"
    :show-retry="true"
    :show-open-in-new-tab="true"
    open-in-new-tab-label="新标签页阅读"
    :show-print="true"
    :show-download="true"
    download-label="下载 PDF"
    :downloading="downloading"
    @close="closePreview"
    @retry="loadPreview"
    @open-new-tab="openPreviewInNewTab"
    @print="printPreview"
    @download="download"
  />
</template>

<script setup lang="ts">
import { toastError } from "../../lib/feedback-toast";
import { onBeforeUnmount, ref, watch } from "vue";
import JgNavIcon from "../JgNavIcon.vue";
import JgPdfPreviewDialog from "../files/JgPdfPreviewDialog.vue";
import { approvalDocumentCapability } from "../../api/approval-forms.api";
import { downloadApprovalForm } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import { printPdfBlob } from "../../lib/pdf-print";

const props = defineProps<{ businessType: string; businessId: string; approvalInstanceId?: string | null; refreshKey?: unknown }>();
const emit = defineEmits<{
  "availability-change": [state: { available: boolean; incomplete: boolean }];
}>();
const available = ref(false);
const incomplete = ref(false);
const downloading = ref(false);
const previewVisible = ref(false);
const previewLoading = ref(false);
const previewError = ref("");
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
let request = 0;
let lastTargetKey = "";
let previewController: AbortController | null = null;

function setAvailability(nextAvailable: boolean, nextIncomplete: boolean) {
  available.value = nextAvailable;
  incomplete.value = nextIncomplete;
  emit("availability-change", { available: nextAvailable, incomplete: nextIncomplete });
}

function revokePreview() {
  previewController?.abort();
  previewController = null;
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = "";
  }
  previewBlob.value = null;
}

watch(() => [props.businessType, props.businessId, props.approvalInstanceId, props.refreshKey], async () => {
  const token = ++request;
  const targetKey = `${props.businessType}:${props.businessId}:${props.approvalInstanceId ?? ""}`;
  const targetChanged = targetKey !== lastTargetKey;
  lastTargetKey = targetKey;
  if (targetChanged || !props.businessId) {
    setAvailability(false, false);
    previewVisible.value = false;
    previewError.value = "";
    revokePreview();
  }
  if (!props.businessId) return;
  try {
    const capability = await approvalDocumentCapability(props.businessType, props.businessId, props.approvalInstanceId ?? undefined);
    if (request === token) {
      setAvailability(capability.available, capability.incomplete === true);
    }
  } catch {
    if (request === token) {
      setAvailability(false, false);
    }
  }
}, { immediate: true });

async function loadPreview() {
  revokePreview();
  const controller = new AbortController();
  previewController = controller;
  previewLoading.value = true;
  previewError.value = "";
  try {
    const { blob } = await downloadApprovalForm(
      props.businessType,
      props.businessId,
      {
        disposition: "inline",
        expectedApprovalInstanceId: props.approvalInstanceId ?? undefined
      },
      { save: false, signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    previewBlob.value = blob;
    previewUrl.value = URL.createObjectURL(blob);
  } catch (cause) {
    if (!controller.signal.aborted) {
      previewError.value = formatUnknownApiError(cause, "审批单预览读取失败，请重试");
    }
  } finally {
    if (previewController === controller) {
      previewLoading.value = false;
    }
  }
}

function openPreview() {
  previewVisible.value = true;
  void loadPreview();
}

function closePreview() {
  previewVisible.value = false;
  revokePreview();
}

function printPreview() {
  if (!previewBlob.value) return;
  printPdfBlob(previewBlob.value);
}

function openPreviewInNewTab() {
  if (!previewBlob.value) return;
  openBlobInNewTab(previewBlob.value);
}

async function download() {
  if (downloading.value) return;
  downloading.value = true;
  try {
    await downloadApprovalForm(props.businessType, props.businessId, {
      expectedApprovalInstanceId: props.approvalInstanceId ?? undefined
    });
  } catch (cause) {
    toastError(formatUnknownApiError(cause, "审批单下载失败，请重试"));
  } finally {
    downloading.value = false;
  }
}

onBeforeUnmount(() => {
  revokePreview();
});
</script>

<style scoped>
.approval-document-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}
</style>
