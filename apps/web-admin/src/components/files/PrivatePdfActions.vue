<template>
  <span class="pdf-actions">
    <t-button
      size="small"
      variant="text"
      :disabled="busy"
      @click="open('preview')"
    >
      预览样张
    </t-button>
    <t-button
      size="small"
      variant="text"
      :disabled="busy"
      @click="open('download')"
    >
      下载样张
    </t-button>
  </span>
  <JgPdfPreviewDialog
    v-model:visible="previewVisible"
    title="版式样张预览"
    :url="previewUrl"
    :blob="previewBlob"
    context-label="版式样张"
    :show-open-in-new-tab="false"
    :show-print="true"
    :show-download="false"
    download-label="下载 PDF"
    :destroy-on-close="true"
    @close="releasePreview"
    @download="downloadCurrentPreview"
  >
    <ContinuousPdfPreview
      v-if="previewVisible && previewUrl"
      :url="previewUrl"
      :blob="previewBlob"
      :fullscreen="true"
      context-label="版式样张"
      :allow-download="true"
      download-label="下载 PDF"
      @download="downloadCurrentPreview"
    />
  </JgPdfPreviewDialog>
  <span
    v-if="message"
    role="alert"
  >{{ message }}</span>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { defineAsyncComponent, onUnmounted, ref } from "vue";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
} from "../../api/core-flow-read.api";
import JgPdfPreviewDialog from "./JgPdfPreviewDialog.vue";

const ContinuousPdfPreview = defineAsyncComponent(() => import("./ContinuousPdfPreview.vue"));

const props = defineProps<{ fileId: string }>();
const previewVisible = ref(false);
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
const previewFileName = ref("版式样张.pdf");
function releasePreview() {
  previewVisible.value = false;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
  previewBlob.value = null;
  previewFileName.value = "版式样张.pdf";
}
function downloadCurrentPreview() {
  if (!previewUrl.value) return;
  const anchor = document.createElement("a");
  anchor.href = previewUrl.value;
  anchor.download = previewFileName.value || "版式样张.pdf";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
const busy = ref(false);
const message = ref("");

async function downloadSampleWithCapability(fileId: string, accessMode: "preview" | "download") {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权查看该版式样张");
  return downloadPrivateFileByTicket(fileId, { accessMode }, "pdf-blob");
}

async function open(accessMode: "preview" | "download") {
  if (busy.value) return;
  const fileId = props.fileId;
  const fallbackError =
    accessMode === "download"
      ? "下载版式样张失败，请稍后重试"
      : "预览版式样张失败，请稍后重试";
  message.value = "";
  busy.value = true;
  try {
    const result = await downloadSampleWithCapability(fileId, accessMode);
    if (!result) throw new Error(fallbackError);
    const resolvedFileName = result.fileName?.trim() || "版式样张.pdf";
    if (accessMode === "preview") {
      releasePreview();
      previewBlob.value = result.blob;
      previewFileName.value = resolvedFileName;
      previewUrl.value = URL.createObjectURL(result.blob);
      previewVisible.value = true;
    } else {
      const downloadUrl = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = resolvedFileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, fallbackError);
  } finally {
    busy.value = false;
  }
}

onUnmounted(releasePreview);
</script>

<style scoped>
.pdf-actions {
  display: inline-flex;
  gap: var(--jg-space-xs);
}
</style>
