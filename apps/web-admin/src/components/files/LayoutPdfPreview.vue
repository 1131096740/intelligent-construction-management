<template>
  <section
    class="pdf-preview"
    :class="{ 'pdf-preview--zoomable': allowZoom, 'pdf-preview--full-height': fullHeight }"
    :data-pdf-source="url"
    :aria-label="`${previewLabel} PDF 预览`"
  >
    <div class="pdf-controls">
      <div class="pdf-pagination">
        <t-button
          size="small"
          :theme="fullHeight ? 'default' : 'primary'"
          :variant="fullHeight ? 'outline' : 'base'"
          :disabled="busy || pageNumber <= 1"
          @click="showPage(pageNumber - 1)"
        >
          上一页
        </t-button>
        <span>第 {{ pageNumber }} 页 / 共 {{ pageCount }} 页</span>
        <t-button
          size="small"
          :theme="fullHeight ? 'default' : 'primary'"
          :variant="fullHeight ? 'outline' : 'base'"
          :disabled="busy || pageNumber >= pageCount"
          @click="showPage(pageNumber + 1)"
        >
          下一页
        </t-button>
      </div>
      <div
        v-if="allowZoom"
        class="pdf-zoom"
      >
        <t-button
          size="small"
          :theme="fullHeight ? 'default' : 'primary'"
          :variant="fullHeight ? 'outline' : 'base'"
          :disabled="busy || !renderedPage || renderedScale <= 0.2"
          @click="changeZoom(-0.25)"
        >
          缩小
        </t-button>
        <span
          role="status"
          aria-label="纸面缩放"
        >
          {{ Math.round(renderedScale * 100) }}%
        </span>
        <t-button
          size="small"
          :theme="fullHeight ? 'default' : 'primary'"
          :variant="fullHeight ? 'outline' : 'base'"
          :disabled="busy || !renderedPage || renderedScale >= 3"
          @click="changeZoom(0.25)"
        >
          放大
        </t-button>
        <t-button
          v-if="!isCompactViewport"
          class="pdf-controls__desktop-only"
          size="small"
          :theme="fullHeight ? 'default' : 'primary'"
          :variant="fullHeight ? 'outline' : 'base'"
          :disabled="busy || !renderedPage"
          @click="fitPage"
        >
          适宽
        </t-button>
      </div>
    </div>
    <p
      v-if="busy"
      role="status"
    >
      正在读取 PDF…
    </p>
    <div
      v-if="error"
      class="pdf-preview__error"
    >
      <t-alert
        :theme="errorKind === 'invalid' || errorKind === 'password' ? 'warning' : 'error'"
        :message="error"
      />
      <t-button
        v-if="errorKind !== 'invalid' && errorKind !== 'password'"
        size="small"
        variant="outline"
        @click="load"
      >
        重试
      </t-button>
    </div>
    <div
      ref="shell"
      class="pdf-canvas-shell"
      :tabindex="fullHeight ? 0 : undefined"
      :aria-label="fullHeight ? 'PDF 页面' : undefined"
    >
      <canvas
        ref="canvas"
        role="img"
        :aria-label="`${previewLabel}第 ${renderedPage} 页`"
        :data-page="renderedPage"
      />
    </div>
    <details v-if="pageText">
      <summary>查看本页文字</summary>
      <p class="pdf-page-text">
        {{ pageText }}
      </p>
    </details>
  </section>
</template>

<script setup lang="ts">
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  buildPdfDocumentInit,
  classifyPdfPreviewError,
  isCompactPdfViewport,
  isRenderingCancelledError,
  logPdfPreviewError,
  readPdfPreviewViewportWidth,
  type PdfDocumentInitOptions,
  type PdfPreviewErrorKind
} from "./pdf-preview-helpers";

type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsPromise: Promise<PdfjsModule> | undefined;

function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs")
      .then((module) => {
        module.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
        return module;
      })
      .catch((cause) => {
        pdfjsPromise = undefined;
        throw cause;
      });
  }
  return pdfjsPromise;
}
const props = withDefaults(defineProps<{ url: string; blob?: Blob | null; contextLabel?: string; allowZoom?: boolean; fullHeight?: boolean }>(), {
  blob: null, contextLabel: "版式样张", allowZoom: false, fullHeight: false
});
const previewLabel = computed(() => props.contextLabel.trim() || "版式样张");
const viewportWidth = ref<number | undefined>(readPdfPreviewViewportWidth());
const isCompactViewport = computed(() => isCompactPdfViewport(viewportWidth.value));
const zoomMode = ref<"fit" | "manual">("fit");
const requestedScale = ref(1);
const renderedScale = ref(1);
const shell = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const pageNumber = ref(1);
const renderedPage = ref(0);
const pageCount = ref(0);
const pageText = ref("");
const busy = ref(true);
const error = ref("");
const errorKind = ref<PdfPreviewErrorKind | "">("");
let loadingTask: PDFDocumentLoadingTask | undefined;
let document: PDFDocumentProxy | undefined;
let renderTask: RenderTask | undefined;
let generation = 0;
let renderGeneration = 0;
let isUnmounted = false;
let observer: ResizeObserver | undefined;
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
let renderedWidth = 0;

function disposePdfDocument(doc: PDFDocumentProxy | undefined) {
  if (!doc) return;
  void doc.cleanup?.(false).catch(() => undefined);
  const destroyable = doc as PDFDocumentProxy & { destroy?: () => Promise<void> };
  void destroyable.destroy?.().catch(() => undefined);
}

function release() {
  generation += 1;
  renderGeneration += 1;
  renderTask?.cancel();
  renderTask = undefined;
  const docToDestroy = document;
  document = undefined;
  disposePdfDocument(docToDestroy);
  void loadingTask?.destroy().catch(() => undefined);
  loadingTask = undefined;
  if (canvas.value) {
    canvas.value.width = 0;
    canvas.value.height = 0;
  }
}

async function load() {
  release();
  const sourceBlob = props.blob;
  const sourceUrl = props.url;
  if (!sourceBlob && !sourceUrl) {
    busy.value = false;
    return;
  }
  const current = generation;
  zoomMode.value = "fit";
  requestedScale.value = 1;
  renderedScale.value = 1;
  pageNumber.value = 1;
  pageCount.value = 0;
  renderedPage.value = 0;
  pageText.value = "";
  busy.value = true;
  error.value = "";
  errorKind.value = "";
  try {
    const { getDocument } = await loadPdfjs();
    if (current !== generation || isUnmounted) return;
    let initOptions: PdfDocumentInitOptions;
    if (sourceBlob) {
      const buffer = await sourceBlob.arrayBuffer();
      if (current !== generation || isUnmounted) return;
      initOptions = buildPdfDocumentInit({ data: new Uint8Array(buffer) });
    } else {
      initOptions = buildPdfDocumentInit({ url: sourceUrl });
    }
    const task = getDocument(initOptions);
    loadingTask = task;
    const pdf = await task.promise;
    if (current !== generation || isUnmounted) {
      disposePdfDocument(pdf);
      void task.destroy?.().catch(() => undefined);
      return;
    }
    document = pdf;
    pageCount.value = pdf.numPages;
    await nextTick();
    if (current !== generation || isUnmounted) return;
    await showPage(1);
  } catch (cause) {
    if (current !== generation || isUnmounted) return;
    const classified = classifyPdfPreviewError(cause, previewLabel.value, "load");
    logPdfPreviewError("load", classified, cause);
    errorKind.value = classified.kind;
    error.value = classified.message;
    busy.value = false;
  }
}

async function showPage(number: number) {
  const pdf = document;
  const target = canvas.value;
  if (!pdf || !target || number < 1 || number > pdf.numPages) return;
  const current = ++renderGeneration;
  const previous = renderTask;
  previous?.cancel();
  busy.value = true;
  error.value = "";
  errorKind.value = "";
  try {
    await previous?.promise.catch(() => undefined);
    const page = await pdf.getPage(number);
    if (current !== renderGeneration || pdf !== document) return;
    const base = page.getViewport({ scale: 1 });
    const width = shell.value?.clientWidth ?? base.width;
    const fittedScale = Math.min(1.6, Math.max(0.2, (width - 2) / base.width));
    const scale = !props.allowZoom ? fittedScale : zoomMode.value === "manual"
      ? requestedScale.value : Math.max(0.2, Math.floor(fittedScale * 100) / 100);
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const context = target.getContext("2d");
    if (!context) throw new Error("无法显示样张");
    target.width = Math.ceil(viewport.width * ratio);
    target.height = Math.ceil(viewport.height * ratio);
    target.style.width = `${Math.ceil(viewport.width)}px`;
    target.style.height = `${Math.ceil(viewport.height)}px`;
    const task = page.render({ canvas: target, canvasContext: context, viewport,
      transform: [ratio, 0, 0, ratio, 0, 0] });
    renderTask = task;
    const [, text] = await Promise.all([task.promise, page.getTextContent()]);
    if (current !== renderGeneration || pdf !== document) return;
    pageText.value = text.items.flatMap((item) => "str" in item ? [item.str] : []).join(" ");
    if (pageNumber.value !== number) shell.value?.scrollTo(0, 0);
    pageNumber.value = number;
    renderedPage.value = number;
    renderedScale.value = scale;
    renderedWidth = width;
    busy.value = false;
  } catch (cause) {
    if (current !== renderGeneration || pdf !== document) return;
    if (isRenderingCancelledError(cause)) return;
    const classified = classifyPdfPreviewError(cause, previewLabel.value, "page");
    logPdfPreviewError("page", classified, cause);
    errorKind.value = classified.kind;
    error.value = classified.message;
    busy.value = false;
  }
}
function changeZoom(delta: number) {
  if (!props.allowZoom || busy.value || !document || !renderedPage.value) return;
  zoomMode.value = "manual";
  requestedScale.value = Math.min(3, Math.max(0.2, Math.round((renderedScale.value + delta) * 100) / 100));
  void showPage(renderedPage.value);
}
function fitPage() {
  if (!props.allowZoom || busy.value || !document || !renderedPage.value) return;
  zoomMode.value = "fit";
  void showPage(renderedPage.value);
}
function syncViewportWidth() {
  viewportWidth.value = readPdfPreviewViewportWidth();
}

watch(() => [props.blob, props.url] as const, () => void load(), { immediate: true, flush: "post" });
onMounted(() => {
  syncViewportWidth();
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", syncViewportWidth);
  }
  if (!props.fullHeight || !shell.value) return;
  observer = new ResizeObserver(() => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      if (zoomMode.value === "fit" && !busy.value && shell.value?.clientWidth !== renderedWidth) {
        void showPage(pageNumber.value);
      }
    }, 150);
  });
  observer.observe(shell.value);
});
onBeforeUnmount(() => {
  isUnmounted = true;
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("resize", syncViewportWidth);
  }
  if (resizeTimer) {
    clearTimeout(resizeTimer);
    resizeTimer = undefined;
  }
  observer?.disconnect();
  release();
});
</script>

<style scoped>
.pdf-preview { min-width: 0; }
.pdf-preview__error { display: grid; justify-items: start; gap: var(--jg-space-xs); margin-bottom: var(--jg-space-sm); }
.pdf-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); margin-bottom: var(--jg-space-sm); }
.pdf-pagination, .pdf-zoom { display: flex; align-items: center; gap: var(--jg-space-sm); }
.pdf-canvas-shell { max-height: 65vh; overflow: auto; background: var(--jg-color-bg-document-tray); padding: var(--jg-space-md); border-radius: var(--jg-radius-panel); }
.pdf-canvas-shell canvas { display: block; margin: auto; max-width: 100%; background: var(--jg-color-bg-surface); }
.pdf-preview--zoomable .pdf-canvas-shell canvas { max-width: none; }
.pdf-preview--full-height { display: flex; flex-direction: column; height: 100%; }
.pdf-preview--full-height .pdf-controls { justify-content: center; }
.pdf-preview--full-height .pdf-canvas-shell { flex: 1; min-width: 0; min-height: 0; max-height: none; overscroll-behavior: contain; }
.pdf-preview--full-height .pdf-canvas-shell canvas { background: var(--jg-color-bg-surface); }
.pdf-preview--full-height details[open] { max-height: 25%; overflow: auto; }
@media (max-width: 767px) {
  .pdf-controls__desktop-only {
    display: none;
  }

  .pdf-controls {
    gap: var(--jg-space-xs);
    justify-content: space-between;
  }

  .pdf-controls :deep(.t-button) {
    min-height: 44px;
  }

  .pdf-preview--full-height .pdf-controls {
    justify-content: space-between;
  }
}
.pdf-page-text { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
