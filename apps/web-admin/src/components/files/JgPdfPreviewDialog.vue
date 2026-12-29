<script setup lang="ts">
import { computed, defineAsyncComponent, getCurrentInstance, onBeforeUnmount, onMounted, provide, ref } from "vue";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import { printPdfBlob } from "../../lib/pdf-print";
import {
  isCompactPdfViewport,
  isMobileOrWeChatPdfFallback,
  readPdfPreviewViewportWidth
} from "./pdf-preview-helpers";

const ContinuousPdfPreview = defineAsyncComponent(() => import("./ContinuousPdfPreview.vue"));
provide("jg-pdf-preview-fullscreen", true);

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title?: string;
    url?: string;
    blob?: Blob | null;
    contextLabel?: string;
    loading?: boolean;
    loadingText?: string;
    error?: string;
    showRetry?: boolean;
    showOpenInNewTab?: boolean;
    openInNewTabLabel?: string;
    showPrint?: boolean;
    printLabel?: string;
    showDownload?: boolean;
    downloadLabel?: string;
    downloading?: boolean;
    downloadDisabled?: boolean;
    closeLabel?: string;
    destroyOnClose?: boolean;
    ariaLabel?: string;
  }>(),
  {
    title: "PDF 在线预览",
    url: "",
    blob: null,
    contextLabel: "PDF 文档",
    loading: false,
    loadingText: "正在生成 PDF 预览…",
    error: "",
    showRetry: false,
    showOpenInNewTab: true,
    openInNewTabLabel: "新标签页阅读",
    showPrint: true,
    printLabel: "打印",
    showDownload: true,
    downloadLabel: "下载 PDF",
    downloading: false,
    downloadDisabled: false,
    closeLabel: "关闭预览",
    destroyOnClose: false,
    ariaLabel: ""
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  close: [];
  retry: [];
  "open-new-tab": [];
  print: [];
  download: [];
}>();

const instance = getCurrentInstance();
const viewportWidth = ref<number | undefined>(readPdfPreviewViewportWidth());
const isCompactViewport = computed(() => isCompactPdfViewport(viewportWidth.value));
const hideNewTabBlobButton = computed(() =>
  isMobileOrWeChatPdfFallback(undefined, viewportWidth.value)
);
const canUseBlob = computed(() => Boolean(props.blob) && !props.loading);
const effectiveAriaLabel = computed(() => props.ariaLabel || props.title);

function syncViewportWidth() {
  viewportWidth.value = readPdfPreviewViewportWidth();
}

onMounted(() => {
  syncViewportWidth();
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", syncViewportWidth);
  }
});

onBeforeUnmount(() => {
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("resize", syncViewportWidth);
  }
});

function closePreview() {
  emit("update:visible", false);
  emit("close");
}

function handleOpenInNewTab() {
  if (!canUseBlob.value) return;
  if (instance?.vnode.props?.onOpenNewTab) {
    emit("open-new-tab");
    return;
  }
  if (props.blob) {
    openBlobInNewTab(props.blob);
  }
}

function handlePrint() {
  if (!canUseBlob.value) return;
  if (instance?.vnode.props?.onPrint) {
    emit("print");
    return;
  }
  if (props.blob) {
    printPdfBlob(props.blob);
  }
}

function handleDownload() {
  if (props.downloadDisabled || props.downloading) return;
  emit("download");
}
</script>

<template>
  <t-dialog
    :visible="visible"
    mode="full-screen"
    attach="body"
    :z-index="2550"
    class="jg-pdf-preview-dialog"
    dialog-class-name="jg-pdf-preview-viewer"
    :header="false"
    :footer="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="true"
    :destroy-on-close="destroyOnClose"
    @close="closePreview"
  >
    <div
      class="jg-pdf-preview"
      role="dialog"
      aria-modal="true"
      :aria-label="effectiveAriaLabel"
    >
      <header class="jg-pdf-preview__bar">
        <div class="jg-pdf-preview__title">
          <h2>{{ title }}</h2>
        </div>
        <div class="jg-pdf-preview__actions">
          <t-button
            theme="default"
            variant="outline"
            @click="closePreview"
          >
            {{ closeLabel }}
          </t-button>
          <t-button
            v-if="showOpenInNewTab && !hideNewTabBlobButton"
            class="jg-pdf-preview__desktop-only"
            theme="default"
            variant="outline"
            :disabled="!canUseBlob"
            @click="handleOpenInNewTab"
          >
            {{ openInNewTabLabel }}
          </t-button>
          <t-button
            v-if="showPrint && !isCompactViewport"
            class="jg-pdf-preview__desktop-only"
            theme="default"
            variant="outline"
            :disabled="!canUseBlob"
            @click="handlePrint"
          >
            {{ printLabel }}
          </t-button>
          <t-button
            v-if="showDownload"
            theme="primary"
            variant="base"
            :loading="downloading"
            :disabled="downloadDisabled"
            @click="handleDownload"
          >
            {{ downloadLabel }}
          </t-button>
        </div>
      </header>
      <div
        class="jg-pdf-preview__content"
        :aria-busy="loading"
      >
        <p
          v-if="loading"
          role="status"
          class="jg-pdf-preview__feedback"
        >
          {{ loadingText }}
        </p>
        <div
          v-else-if="error"
          class="jg-pdf-preview__feedback"
        >
          <t-alert
            theme="error"
            :message="error"
          />
          <t-button
            v-if="showRetry"
            variant="outline"
            @click="emit('retry')"
          >
            重试
          </t-button>
        </div>
        <slot v-else-if="visible && ($slots.default || url)">
          <ContinuousPdfPreview
            v-if="url"
            :url="url"
            :blob="blob"
            :fullscreen="true"
            :show-open-in-new-tab="!showOpenInNewTab"
            :context-label="contextLabel"
            :allow-download="false"
            @download="handleDownload"
          />
        </slot>
      </div>
    </div>
  </t-dialog>
</template>

<style scoped>
:global(.t-dialog__ctx.jg-pdf-preview-dialog .t-dialog__wrap) {
  top: var(--jg-visible-top, 0px);
  bottom: auto;
  height: var(--jg-visible-height, 100dvh);
  padding: 0;
}

:global(.t-dialog__ctx.jg-pdf-preview-dialog .t-dialog__position),
:global(.t-dialog__ctx.jg-pdf-preview-dialog .t-dialog__position_fullscreen) {
  padding: 0;
  height: var(--jg-visible-height, 100dvh);
}

:global(.t-dialog__ctx .t-dialog.jg-pdf-preview-viewer) {
  box-sizing: border-box;
  width: 100%;
  max-width: 100vw;
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
}

:global(.t-dialog__ctx .jg-pdf-preview-viewer > .t-dialog__body) {
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  padding: 0;
  overflow: hidden;
}

.jg-pdf-preview {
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

.jg-pdf-preview__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
  padding:
    max(var(--jg-space-md), env(safe-area-inset-top))
    max(var(--jg-space-lg), env(safe-area-inset-right))
    var(--jg-space-md)
    max(var(--jg-space-lg), env(safe-area-inset-left));
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
  background: var(--jg-color-bg-surface);
}

.jg-pdf-preview__title {
  min-width: 0;
  flex: 1 1 auto;
}

.jg-pdf-preview__title h2 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  overflow-wrap: anywhere;
}

.jg-pdf-preview__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-pdf-preview__content {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding:
    var(--jg-space-md)
    max(var(--jg-space-md), env(safe-area-inset-right))
    max(var(--jg-space-md), env(safe-area-inset-bottom))
    max(var(--jg-space-md), env(safe-area-inset-left));
}

.jg-pdf-preview__content:has(.jg-continuous-pdf--fullscreen) {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.jg-pdf-preview__content:has(.jg-continuous-pdf--fullscreen) :deep(.jg-continuous-pdf--fullscreen) {
  flex: 1 1 0%;
  min-height: 0;
}

.jg-pdf-preview__feedback {
  display: grid;
  gap: var(--jg-space-sm);
  justify-items: start;
  margin: 0 auto;
}

@media (max-width: 767px) {
  .jg-pdf-preview__desktop-only {
    display: none;
  }

  .jg-pdf-preview__bar {
    padding:
      max(var(--jg-space-sm), env(safe-area-inset-top))
      max(var(--jg-space-md), env(safe-area-inset-right))
      var(--jg-space-sm)
      max(var(--jg-space-md), env(safe-area-inset-left));
  }

  .jg-pdf-preview__actions {
    width: 100%;
  }

  .jg-pdf-preview__actions :deep(.t-button) {
    flex: 1 1 auto;
    min-height: 44px;
  }

  .jg-pdf-preview__content {
    padding:
      var(--jg-space-sm)
      max(var(--jg-space-sm), env(safe-area-inset-right))
      max(var(--jg-space-sm), env(safe-area-inset-bottom))
      max(var(--jg-space-sm), env(safe-area-inset-left));
  }
}
</style>
