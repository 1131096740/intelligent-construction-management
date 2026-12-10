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
  <t-dialog
    v-model:visible="previewVisible"
    header="版式样张预览"
    width="90vw"
    :footer="false"
    @close="releasePreview"
  >
    <div
      v-if="previewVisible && previewBlob"
      class="pdf-preview-bar"
    >
      <t-button
        size="small"
        variant="outline"
        @click="openPreviewInNewTab"
      >
        新标签页阅读
      </t-button>
    </div>
    <ContinuousPdfPreview
      v-if="previewVisible && previewUrl"
      :url="previewUrl"
      :blob="previewBlob"
      context-label="版式样张"
    />
  </t-dialog>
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
import { openBlobInNewTab } from "../../lib/new-tab-navigation";

const ContinuousPdfPreview = defineAsyncComponent(() => import("./ContinuousPdfPreview.vue"));

const props = defineProps<{ fileId: string }>();
const previewVisible = ref(false);
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
function releasePreview() {
  previewVisible.value = false;
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = "";
  previewBlob.value = null;
}
function openPreviewInNewTab() {
  if (!previewBlob.value) return;
  openBlobInNewTab(previewBlob.value);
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
  message.value = "";
  busy.value = true;
  try {
    const result = await downloadSampleWithCapability(fileId, accessMode);
    if (!result) throw new Error("读取版式样张失败");
    releasePreview();
    previewBlob.value = result.blob;
    previewUrl.value = URL.createObjectURL(result.blob);
    if (accessMode === "preview") {
      previewVisible.value = true;
    } else {
      const anchor = document.createElement("a");
      anchor.href = previewUrl.value;
      anchor.download = result.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      releasePreview();
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取样张失败");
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

.pdf-preview-bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: var(--jg-space-sm);
}
</style>
