<template>
  <t-dialog
    :visible="visible"
    attach="body"
    mode="full-screen"
    class="retained-approval-dialog"
    dialog-class-name="retained-approval-viewer"
    :header="false"
    :footer="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="true"
    @opened="focusViewer"
    @close="$emit('close')"
  >
    <div
      ref="viewer"
      class="approval-preview"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-preview-title"
      @keydown.tab.prevent="cycleFocus"
    >
      <header class="preview-bar">
        <div>
          <h2 id="approval-preview-title">
            审批单预览
          </h2>
          <p>{{ item.code }}</p>
        </div>
        <div class="preview-bar__actions">
          <t-button
            theme="default"
            variant="outline"
            @click="$emit('close')"
          >
            关闭预览
          </t-button>
          <t-button
            theme="default"
            variant="outline"
            :disabled="!pdfBlob || loading"
            @click="openInNewTab"
          >
            新标签页阅读
          </t-button>
          <t-button
            theme="default"
            variant="outline"
            :disabled="!pdfBlob || loading"
            @click="printDocument"
          >
            打印
          </t-button>
          <t-button
            theme="primary"
            variant="base"
            :loading="downloading"
            @click="$emit('download', item)"
          >
            下载 PDF
          </t-button>
        </div>
      </header>
      <div
        class="preview-content"
        :aria-busy="loading"
      >
        <p
          v-if="loading"
          role="status"
          class="preview-feedback"
        >
          正在读取审批单…
        </p>
        <div
          v-else-if="error"
          class="preview-feedback"
        >
          <t-alert
            theme="error"
            :message="error"
          />
          <t-button
            variant="outline"
            @click="load"
          >
            重试
          </t-button>
        </div>
        <LayoutPdfPreview
          v-else-if="url"
          :url="url"
          :blob="pdfBlob"
          :context-label="item.title"
          allow-zoom
          full-height
        />
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from "vue";
import { previewApprovalDocument, type ApprovalDocumentItem } from "../../api/approval-forms.api";
import { formatUnknownApiError } from "../../api/error-message";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import { printPdfBlob } from "../../lib/pdf-print";

const LayoutPdfPreview = defineAsyncComponent(() => import("../../components/files/LayoutPdfPreview.vue"));

const props = withDefaults(defineProps<{ item: ApprovalDocumentItem; downloading?: boolean }>(), {
  downloading: false
});
defineEmits<{ close: []; download: [item: ApprovalDocumentItem] }>();
const viewer = ref<HTMLElement | null>(null);
const visible = ref(false);
const url = ref("");
const pdfBlob = ref<Blob | null>(null);
const loading = ref(true);
const error = ref("");
const request = new AbortController();

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const blob = await previewApprovalDocument(props.item, request.signal);
    if (!request.signal.aborted) {
      pdfBlob.value = blob;
      url.value = URL.createObjectURL(blob);
    }
  } catch (cause) {
    if (!request.signal.aborted) error.value = formatUnknownApiError(cause, "审批单预览读取失败");
  } finally {
    loading.value = false;
  }
}

function printDocument() {
  if (!pdfBlob.value) return;
  printPdfBlob(pdfBlob.value);
}

function openInNewTab() {
  if (!pdfBlob.value) return;
  openBlobInNewTab(pdfBlob.value);
}

function focusViewer() {
  if (!viewer.value?.contains(window.document.activeElement)) {
    viewer.value?.querySelector("button")?.focus({ preventScroll: true });
  }
}
function cycleFocus(event: KeyboardEvent) {
  const controls = Array.from(viewer.value?.querySelectorAll<HTMLElement>("button:not([disabled]), [tabindex='0'], summary") ?? []);
  const index = controls.indexOf(window.document.activeElement as HTMLElement);
  const step = event.shiftKey ? -1 : 1;
  controls[(index + step + controls.length) % controls.length]?.focus({ preventScroll: true });
}

onMounted(() => {
  visible.value = true;
  void load();
});
onBeforeUnmount(() => {
  request.abort();
  if (url.value) URL.revokeObjectURL(url.value);
});
</script>

<style scoped>
:global(.t-dialog__ctx.retained-approval-dialog .t-dialog__wrap) {
  padding: 0;
}
:global(.t-dialog__ctx .t-dialog.retained-approval-viewer) {
  box-sizing: border-box;
  width: 100%;
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
}
:global(.t-dialog__ctx .retained-approval-viewer > .t-dialog__body) {
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  padding: 0;
  overflow: hidden;
}
.approval-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  box-sizing: border-box;
  width: 100%;
  height: var(--jg-visible-height, 100dvh);
  background: var(--jg-color-bg-document-tray);
  color: var(--jg-color-text-primary);
  overflow: hidden;
}
.preview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  padding: calc(var(--jg-space-md) + env(safe-area-inset-top, 0px)) clamp(16px, 3vw, 40px) var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}
.preview-bar__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.preview-bar h2, .preview-bar p { margin: 0; }
.preview-bar h2 { font-size: var(--jg-font-size-section-title); }
.preview-bar p { color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); font-family: var(--jg-font-family-mono); }
.preview-bar .t-button { flex-shrink: 0; min-height: 44px; }
.preview-content { min-width: 0; min-height: 0; overflow: hidden; padding: var(--jg-space-md) var(--jg-space-md) calc(var(--jg-space-md) + env(safe-area-inset-bottom, 0px)); }
.preview-feedback { display: grid; gap: var(--jg-space-sm); justify-items: start; margin: 0 auto; }
@media (max-width: 767px) {
  .preview-bar { padding: calc(var(--jg-space-sm) + env(safe-area-inset-top, 0px)) var(--jg-space-md) var(--jg-space-sm); }
  .preview-content { padding: var(--jg-space-sm) var(--jg-space-sm) calc(var(--jg-space-sm) + env(safe-area-inset-bottom, 0px)); }
}
</style>
