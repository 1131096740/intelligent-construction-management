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
  <t-dialog
    :visible="previewVisible"
    mode="full-screen"
    class="approval-inline-preview-dialog"
    dialog-class-name="approval-inline-preview-viewer"
    :header="false"
    :footer="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="true"
    @close="closePreview"
  >
    <div
      class="approval-inline-preview"
      role="dialog"
      aria-modal="true"
      aria-label="审批单在线预览"
    >
      <header class="approval-inline-preview__bar">
        <div class="approval-inline-preview__title">
          <h2>{{ incomplete ? "审批单在线预览（审批中 · 仅供查看）" : "审批单在线预览" }}</h2>
        </div>
        <div class="approval-inline-preview__actions">
          <t-button
            theme="default"
            variant="outline"
            :disabled="!previewBlob || previewLoading"
            @click="openPreviewInNewTab"
          >
            新标签页阅读
          </t-button>
          <t-button
            theme="primary"
            variant="base"
            :disabled="!previewBlob || previewLoading"
            @click="printPreview"
          >
            打印
          </t-button>
          <t-button
            theme="primary"
            variant="outline"
            :loading="downloading"
            @click="download"
          >
            下载 PDF
          </t-button>
          <t-button
            theme="default"
            variant="outline"
            @click="closePreview"
          >
            关闭预览
          </t-button>
        </div>
      </header>
      <div
        class="approval-inline-preview__content"
        :aria-busy="previewLoading"
      >
        <p
          v-if="previewLoading"
          role="status"
          class="approval-inline-preview__feedback"
        >
          正在生成审批单预览…
        </p>
        <div
          v-else-if="previewError"
          class="approval-inline-preview__feedback"
        >
          <t-alert
            theme="error"
            :message="previewError"
          />
          <t-button
            variant="outline"
            @click="loadPreview"
          >
            重试
          </t-button>
        </div>
        <LayoutPdfPreview
          v-else-if="previewUrl"
          :url="previewUrl"
          context-label="审批单"
          allow-zoom
          full-height
        />
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { toastError } from "../../lib/feedback-toast";
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from "vue";
import JgNavIcon from "../JgNavIcon.vue";
import { approvalDocumentCapability } from "../../api/approval-forms.api";
import { downloadApprovalForm } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import { printPdfBlob } from "../../lib/pdf-print";

const LayoutPdfPreview = defineAsyncComponent(() => import("../files/LayoutPdfPreview.vue"));

const props = defineProps<{ businessType: string; businessId: string; approvalInstanceId?: string | null; refreshKey?: unknown }>();
const available = ref(false);
const incomplete = ref(false);
const downloading = ref(false);
const previewVisible = ref(false);
const previewLoading = ref(false);
const previewError = ref("");
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
let request = 0;
let previewController: AbortController | null = null;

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
  available.value = false;
  incomplete.value = false;
  previewVisible.value = false;
  previewError.value = "";
  revokePreview();
  if (!props.businessId) return;
  try {
    const capability = await approvalDocumentCapability(props.businessType, props.businessId, props.approvalInstanceId ?? undefined);
    if (request === token) {
      available.value = capability.available;
      incomplete.value = capability.incomplete === true;
    }
  } catch {
    if (request === token) {
      available.value = false;
      incomplete.value = false;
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
:global(.t-dialog__ctx.approval-inline-preview-dialog .t-dialog__wrap) {
  padding: 0;
}
:global(.t-dialog__ctx.approval-inline-preview-dialog .t-dialog__position) {
  padding: 0;
}
:global(.t-dialog__ctx .t-dialog.approval-inline-preview-viewer) {
  box-sizing: border-box;
  width: 100%;
  max-width: 100vw;
  height: 100dvh;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
}
:global(.t-dialog__ctx .approval-inline-preview-viewer > .t-dialog__body) {
  height: 100dvh;
  max-height: none;
  padding: 0;
  overflow: hidden;
}
.approval-inline-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  box-sizing: border-box;
  width: 100%;
  height: 100dvh;
  background: var(--jg-color-bg-document-tray);
  color: var(--jg-color-text-primary);
  overflow: hidden;
}
.approval-inline-preview__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md) clamp(16px, 3vw, 40px);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}
.approval-inline-preview__title h2 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
}
.approval-inline-preview__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.approval-inline-preview__content {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: var(--jg-space-md);
}
.approval-inline-preview__feedback {
  display: grid;
  gap: var(--jg-space-sm);
  justify-items: start;
  margin: 0 auto;
}
</style>
