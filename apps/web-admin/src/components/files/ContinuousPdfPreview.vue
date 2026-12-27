<script setup lang="ts">
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import JgNavIcon from "../JgNavIcon.vue";
import { openBlobInNewTab } from "../../lib/new-tab-navigation";
import {
  PDF_AUTO_EXPAND_MAX_PAGES,
  resolveInlinePdfDisplayMode
} from "../../lib/inline-file-gallery";
import {
  buildPdfDocumentInit,
  classifyPdfPreviewError,
  isCompactPdfViewport,
  isMobileOrWeChatPdfFallback,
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
        module.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
          import.meta.url
        ).toString();
        return module;
      })
      .catch((cause) => {
        pdfjsPromise = undefined;
        throw cause;
      });
  }
  return pdfjsPromise;
}

const props = withDefaults(defineProps<{
  url: string;
  blob?: Blob | null;
  contextLabel?: string;
  autoExpandMaxPages?: number;
  allowDownload?: boolean;
  downloadLabel?: string;
  downloading?: boolean;
  showOpenInNewTab?: boolean;
  fullscreen?: boolean;
}>(), {
  blob: null,
  contextLabel: "PDF 文档",
  autoExpandMaxPages: PDF_AUTO_EXPAND_MAX_PAGES,
  allowDownload: false,
  downloadLabel: "下载",
  downloading: false,
  showOpenInNewTab: true,
  fullscreen: false
});

const emit = defineEmits<{
  loaded: [payload: { numPages: number }];
  error: [message: string];
  download: [];
}>();

const MIN_SCALE = 0.35;
const MAX_SCALE = 2.5;
const DEFAULT_FIT_MAX_SCALE = 1;
const EXPLICIT_FIT_WIDTH_MAX_SCALE = 1.6;

const trayRef = ref<HTMLDivElement | null>(null);
const canvasMap = new Map<number, HTMLCanvasElement>();
const pageCount = ref(0);
const currentPage = ref(1);
const expanded = ref(false);
const zoomMode = ref<"fit" | "fit-width" | "fit-page" | "manual">("fit");
const requestedScale = ref(1);
const renderedScale = ref(1);
const busy = ref(true);
const error = ref("");
const errorKind = ref<PdfPreviewErrorKind | "">("");
const renderedPages = ref<number[]>([]);
const pageAspectRatio = ref(841.89 / 595.28);

let loadingTask: PDFDocumentLoadingTask | undefined;
let pdfDoc: PDFDocumentProxy | undefined;
const activeRenderTasks = new Map<number, RenderTask>();
const pendingLazyPages = new Set<number>();
const renderedPageSet = new Set<number>();
const renderingPageGeneration = new Map<number, number>();
let loadGeneration = 0;
let renderGeneration = 0;
let isUnmounted = false;
let resizeObserver: ResizeObserver | undefined;
let intersectionObserver: IntersectionObserver | undefined;
let pageWrapMap = new Map<number, HTMLDivElement>();
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
let lastRenderedWidth = 0;

const injectedFullscreen = inject<boolean>("jg-pdf-preview-fullscreen", false);
const isFullscreen = computed(() => props.fullscreen || injectedFullscreen);
const viewportWidth = ref<number | undefined>(readPdfPreviewViewportWidth());
const isCompactViewport = computed(() => isCompactPdfViewport(viewportWidth.value));
const hideNewTabBlobButton = computed(() =>
  isMobileOrWeChatPdfFallback(undefined, viewportWidth.value)
);
const previewLabel = computed(() => props.contextLabel.trim() || "PDF 文档");
const pageNumbers = computed(() =>
  Array.from({ length: pageCount.value }, (_, index) => index + 1)
);
const displayMode = computed(() =>
  resolveInlinePdfDisplayMode(pageCount.value, expanded.value, props.autoExpandMaxPages)
);
const isLongDocument = computed(() => pageCount.value > props.autoExpandMaxPages);

const estimatedPageStyle = computed(() => {
  if (!isLongDocument.value || displayMode.value !== "scrollable-reader") return undefined;
  const width = Math.max(240, Math.min(720, (trayRef.value?.clientWidth ?? 640) - 48));
  return {
    minHeight: `${Math.round(width * pageAspectRatio.value)}px`
  };
});

function resetCanvasSurface(canvas: HTMLCanvasElement | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function clearRenderedCanvases() {
  for (const canvas of canvasMap.values()) {
    resetCanvasSurface(canvas);
  }
}

function setPageCanvas(pageNo: number, el: unknown) {
  if (typeof HTMLCanvasElement !== "undefined" && el instanceof HTMLCanvasElement) {
    canvasMap.set(pageNo, el);
  } else {
    resetCanvasSurface(canvasMap.get(pageNo));
    canvasMap.delete(pageNo);
  }
}

function setPageWrap(pageNo: number, el: unknown) {
  if (typeof HTMLDivElement !== "undefined" && el instanceof HTMLDivElement) {
    pageWrapMap.set(pageNo, el);
    intersectionObserver?.observe(el);
  } else {
    const previous = pageWrapMap.get(pageNo);
    if (previous) intersectionObserver?.unobserve(previous);
    pageWrapMap.delete(pageNo);
  }
}

function disconnectLazyObserver() {
  intersectionObserver?.disconnect();
  intersectionObserver = undefined;
  pendingLazyPages.clear();
}

async function cancelActiveRenders(): Promise<void> {
  renderGeneration += 1;
  const tasks = Array.from(activeRenderTasks.values());
  activeRenderTasks.clear();
  const pending: Array<Promise<unknown>> = [];
  for (const task of tasks) {
    try {
      pending.push(Promise.resolve(task.promise).catch(() => undefined));
    } catch {
      // Ignore inaccessible promise getter on already settled render tasks.
    }
    try {
      task.cancel();
    } catch {
      // Ignore already settled render tasks.
    }
  }
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

function disposePdfDocument(doc: PDFDocumentProxy | undefined) {
  if (!doc) return;
  try {
    void Promise.resolve(doc.cleanup?.(false)).catch(() => undefined);
  } catch {
    // Ignore synchronous cleanup errors on already destroyed documents.
  }
  const destroyable = doc as PDFDocumentProxy & { destroy?: () => Promise<void> };
  try {
    void Promise.resolve(destroyable.destroy?.()).catch(() => undefined);
  } catch {
    // Ignore synchronous destroy errors on already destroyed documents.
  }
}

function disposeLoadingTask(task: PDFDocumentLoadingTask | undefined) {
  if (!task) return;
  try {
    void Promise.resolve(task.destroy?.()).catch(() => undefined);
  } catch {
    // Ignore synchronous destroy errors on already destroyed loading tasks.
  }
}

function releaseDocument() {
  loadGeneration += 1;
  disconnectLazyObserver();
  const hasActiveRenders = activeRenderTasks.size > 0;
  const cancelPromise = cancelActiveRenders();
  const docToDestroy = pdfDoc;
  const taskToDestroy = loadingTask;
  const canvasesToReset = Array.from(canvasMap.values());
  pdfDoc = undefined;
  loadingTask = undefined;
  canvasMap.clear();
  pageWrapMap.clear();
  renderedPageSet.clear();
  renderingPageGeneration.clear();
  renderedPages.value = [];

  const finalizeDisposal = () => {
    disposePdfDocument(docToDestroy);
    disposeLoadingTask(taskToDestroy);
    for (const canvas of canvasesToReset) {
      resetCanvasSurface(canvas);
    }
  };
  if (hasActiveRenders) {
    void cancelPromise.finally(finalizeDisposal);
  } else {
    finalizeDisposal();
  }
}

function resolveRenderScale(base: { width: number; height: number }): number {
  if (zoomMode.value === "manual") return requestedScale.value;
  const containerWidth = Math.max(240, (trayRef.value?.clientWidth ?? base.width) - 48);
  const fitWidthMaxScale = zoomMode.value === "fit-width" ? EXPLICIT_FIT_WIDTH_MAX_SCALE : DEFAULT_FIT_MAX_SCALE;
  const fitWidthScale = Math.min(fitWidthMaxScale, Math.max(MIN_SCALE, containerWidth / base.width));
  if (zoomMode.value === "fit-page") {
    const maxViewportHeight =
      typeof window !== "undefined" && window.innerHeight > 0
        ? Math.max(360, window.innerHeight - 240)
        : 600;
    const containerHeight = Math.max(320, Math.min(trayRef.value?.clientHeight || maxViewportHeight, maxViewportHeight) - 32);
    const fitPageScale = Math.min(fitWidthScale, Math.max(MIN_SCALE, containerHeight / base.height));
    return Math.max(MIN_SCALE, Math.floor(fitPageScale * 100) / 100);
  }
  return Math.max(MIN_SCALE, Math.floor(fitWidthScale * 100) / 100);
}

async function renderPageToCanvas(
  pdf: PDFDocumentProxy,
  pageNo: number,
  generation: number
) {
  if (renderingPageGeneration.get(pageNo) === generation) return;
  const target = canvasMap.get(pageNo);
  if (!target || isUnmounted || generation !== renderGeneration || pdf !== pdfDoc) return;

  renderingPageGeneration.set(pageNo, generation);
  let page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
  try {
    page = await pdf.getPage(pageNo);
    if (isUnmounted || generation !== renderGeneration || pdf !== pdfDoc || canvasMap.get(pageNo) !== target) return;

    const base = page.getViewport({ scale: 1 });
    if (pageNo === 1 && base.width > 0 && base.height > 0) {
      pageAspectRatio.value = base.height / base.width;
    }
    const scale = resolveRenderScale(base);
    const viewport = page.getViewport({ scale });
    const rawRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    // 长文档限制 DPR 上限，降低移动端 Canvas 内存占用并避免 OOM 白屏。
    const ratio = pdf.numPages > 20 ? 1 : Math.min(rawRatio, 2);
    const context = target.getContext("2d");
    if (!context) throw new Error("无法初始化 PDF 预览画布");

    target.width = Math.ceil(viewport.width * ratio);
    target.height = Math.ceil(viewport.height * ratio);
    target.style.width = `${Math.ceil(viewport.width)}px`;
    target.style.height = `${Math.ceil(viewport.height)}px`;

    const task = page.render({
      canvas: target,
      canvasContext: context,
      viewport,
      transform: [ratio, 0, 0, ratio, 0, 0]
    });
    activeRenderTasks.set(pageNo, task);
    try {
      await task.promise;
    } finally {
      if (activeRenderTasks.get(pageNo) === task) {
        activeRenderTasks.delete(pageNo);
      }
    }
    if (generation !== renderGeneration || pdf !== pdfDoc) return;

    renderedScale.value = scale;
    lastRenderedWidth = trayRef.value?.clientWidth ?? lastRenderedWidth;
    renderedPageSet.add(pageNo);
    if (!renderedPages.value.includes(pageNo)) {
      renderedPages.value = [...renderedPages.value, pageNo];
    }
  } finally {
    if (renderingPageGeneration.get(pageNo) === generation) {
      renderingPageGeneration.delete(pageNo);
    }
    try {
      page?.cleanup?.();
    } catch {
      // Ignore cleanup errors on already destroyed documents.
    }
  }
}

let activeLazyFlushGeneration: number | null = null;
async function flushLazyQueue(pdf: PDFDocumentProxy, generation: number) {
  if (activeLazyFlushGeneration === generation) return;
  activeLazyFlushGeneration = generation;
  let failed = false;
  try {
    while (pendingLazyPages.size > 0 && generation === renderGeneration && pdf === pdfDoc) {
      const [nextPage] = pendingLazyPages;
      pendingLazyPages.delete(nextPage);
      if (
        renderedPageSet.has(nextPage) ||
        renderingPageGeneration.get(nextPage) === generation
      ) {
        continue;
      }
      await renderPageToCanvas(pdf, nextPage, generation);
    }
  } catch (cause) {
    if (generation !== renderGeneration || pdf !== pdfDoc) return;
    if (isRenderingCancelledError(cause)) return;
    failed = true;
    disconnectLazyObserver();
    const classified = classifyPdfPreviewError(cause, previewLabel.value, "render");
    logPdfPreviewError("render", classified, cause);
    errorKind.value = classified.kind;
    error.value = classified.message;
    emit("error", error.value);
  } finally {
    if (activeLazyFlushGeneration === generation) {
      activeLazyFlushGeneration = null;
    }
    if (!failed && pendingLazyPages.size > 0 && pdfDoc && generation === renderGeneration) {
      void flushLazyQueue(pdfDoc, renderGeneration);
    }
  }
}

function enqueueLazyPage(pageNo: number) {
  const pdf = pdfDoc;
  if (
    !pdf ||
    error.value ||
    renderedPageSet.has(pageNo) ||
    renderingPageGeneration.get(pageNo) === renderGeneration ||
    pageNo < 1 ||
    pageNo > pdf.numPages
  ) {
    return;
  }
  pendingLazyPages.add(pageNo);
  void flushLazyQueue(pdf, renderGeneration);
}

function setupLazyObserver(pdf: PDFDocumentProxy, generation: number) {
  disconnectLazyObserver();
  if (
    typeof IntersectionObserver === "undefined" ||
    !trayRef.value ||
    displayMode.value !== "scrollable-reader"
  ) {
    return false;
  }
  intersectionObserver = new IntersectionObserver(
    (entries) => {
      if (generation !== renderGeneration || pdf !== pdfDoc) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const pageAttr = (entry.target as HTMLElement).dataset?.pageWrap;
        const pageNo = Number(pageAttr);
        if (Number.isInteger(pageNo) && pageNo >= 1) {
          enqueueLazyPage(pageNo);
        }
      }
    },
    { root: trayRef.value, rootMargin: "400px 0px" }
  );
  for (const el of pageWrapMap.values()) {
    intersectionObserver.observe(el);
  }
  return true;
}

async function renderAllPages() {
  const pdf = pdfDoc;
  if (!pdf) return;
  disconnectLazyObserver();
  await cancelActiveRenders();
  if (pdf !== pdfDoc) return;
  const generation = renderGeneration;
  busy.value = true;
  error.value = "";
  errorKind.value = "";
  clearRenderedCanvases();
  renderedPageSet.clear();
  renderedPages.value = [];

  try {
    await nextTick();
    if (generation !== renderGeneration || pdf !== pdfDoc) return;

    const useLazy =
      isLongDocument.value &&
      displayMode.value === "scrollable-reader" &&
      typeof IntersectionObserver !== "undefined" &&
      Boolean(trayRef.value);
    if (useLazy) {
      const initialPage = Math.min(Math.max(1, currentPage.value), pdf.numPages);
      await renderPageToCanvas(pdf, initialPage, generation);
      if (generation !== renderGeneration || pdf !== pdfDoc) return;
      busy.value = false;
      if (displayMode.value === "scrollable-reader") {
        setupLazyObserver(pdf, generation);
      }
      if (initialPage !== 1) {
        enqueueLazyPage(1);
      }
      return;
    }

    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      if (generation !== renderGeneration || pdf !== pdfDoc) return;
      await renderPageToCanvas(pdf, pageNo, generation);
    }
    if (generation === renderGeneration) {
      busy.value = false;
    }
  } catch (cause) {
    if (generation !== renderGeneration || pdf !== pdfDoc) return;
    if (isRenderingCancelledError(cause)) return;
    const classified = classifyPdfPreviewError(cause, previewLabel.value, "render");
    logPdfPreviewError("render", classified, cause);
    errorKind.value = classified.kind;
    error.value = classified.message;
    busy.value = false;
    emit("error", error.value);
  }
}

async function loadDocument() {
  releaseDocument();
  const sourceBlob = props.blob;
  const sourceUrl = props.url;
  if (!sourceBlob && !sourceUrl) {
    busy.value = false;
    return;
  }
  const current = loadGeneration;
  pageCount.value = 0;
  currentPage.value = 1;
  expanded.value = false;
  zoomMode.value = "fit";
  requestedScale.value = 1;
  renderedScale.value = 1;
  busy.value = true;
  error.value = "";
  errorKind.value = "";

  try {
    const { getDocument } = await loadPdfjs();
    if (current !== loadGeneration || isUnmounted) return;
    let initOptions: PdfDocumentInitOptions;
    if (sourceBlob) {
      const buffer = await sourceBlob.arrayBuffer();
      if (current !== loadGeneration || isUnmounted) return;
      initOptions = buildPdfDocumentInit({ data: new Uint8Array(buffer) });
    } else {
      initOptions = buildPdfDocumentInit({ url: sourceUrl });
    }
    const task = getDocument(initOptions);
    loadingTask = task;
    const pdf = await task.promise;
    if (current !== loadGeneration || isUnmounted) {
      disposePdfDocument(pdf);
      void task.destroy?.().catch(() => undefined);
      return;
    }
    pdfDoc = pdf;
    pageCount.value = pdf.numPages;
    emit("loaded", { numPages: pdf.numPages });
    await nextTick();
    if (current !== loadGeneration || isUnmounted) return;
    await renderAllPages();
  } catch (cause) {
    if (current !== loadGeneration || isUnmounted) return;
    const classified = classifyPdfPreviewError(cause, previewLabel.value, "load");
    logPdfPreviewError("load", classified, cause);
    errorKind.value = classified.kind;
    error.value = classified.message;
    busy.value = false;
    emit("error", error.value);
  }
}

function retryLoad() {
  void loadDocument();
}

function jumpToPage(pageNo: number) {
  if (pageNo < 1 || pageNo > pageCount.value) return;
  currentPage.value = pageNo;
  if (!renderedPageSet.has(pageNo)) {
    enqueueLazyPage(pageNo);
  }
  const targetCanvas = canvasMap.get(pageNo);
  const tray = trayRef.value;
  if (targetCanvas && tray && typeof targetCanvas.scrollIntoView === "function") {
    targetCanvas.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function handleTrayScroll() {
  const tray = trayRef.value;
  if (!tray || pageCount.value <= 1) return;
  const trayRect = tray.getBoundingClientRect();
  let closestPage = currentPage.value;
  let minDistance = Infinity;
  for (const [pageNo, canvas] of canvasMap.entries()) {
    const rect = canvas.getBoundingClientRect();
    const distance = Math.abs(rect.top - trayRect.top);
    if (distance < minDistance) {
      minDistance = distance;
      closestPage = pageNo;
    }
  }
  currentPage.value = closestPage;
}

function changeZoom(delta: number) {
  if (busy.value || !pdfDoc) return;
  zoomMode.value = "manual";
  requestedScale.value = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((renderedScale.value + delta) * 100) / 100));
  void renderAllPages();
}

function resetFit() {
  if (busy.value || !pdfDoc) return;
  zoomMode.value = "fit-width";
  void renderAllPages();
}

function fitWholePage() {
  if (busy.value || !pdfDoc) return;
  zoomMode.value = "fit-page";
  void renderAllPages();
}

function toggleExpanded() {
  expanded.value = !expanded.value;
  const pdf = pdfDoc;
  if (!pdf) return;
  if (expanded.value) {
    disconnectLazyObserver();
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      if (!renderedPageSet.has(pageNo)) enqueueLazyPage(pageNo);
    }
    return;
  }
  pendingLazyPages.clear();
  const generation = renderGeneration;
  if (renderedPageSet.size < pdf.numPages && !error.value) {
    void nextTick(() => {
      if (
        isUnmounted ||
        expanded.value ||
        pdf !== pdfDoc ||
        generation !== renderGeneration ||
        error.value ||
        renderedPageSet.size >= pdf.numPages
      ) {
        return;
      }
      setupLazyObserver(pdf, generation);
    });
  }
}

function openFullTab() {
  if (!props.blob) return;
  openBlobInNewTab(props.blob);
}

watch(
  () => [props.blob, props.url] as const,
  () => {
    void loadDocument();
  },
  { immediate: true, flush: "post" }
);

function syncViewportWidth() {
  viewportWidth.value = readPdfPreviewViewportWidth();
}

onMounted(() => {
  syncViewportWidth();
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", syncViewportWidth);
  }
  if (typeof ResizeObserver === "undefined" || !trayRef.value) return;
  resizeObserver = new ResizeObserver(() => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      const width = trayRef.value?.clientWidth ?? 0;
      if (
        (zoomMode.value === "fit" || zoomMode.value === "fit-width") &&
        !busy.value &&
        pdfDoc &&
        width > 0 &&
        Math.abs(width - lastRenderedWidth) >= 24
      ) {
        void renderAllPages();
      }
    }, 180);
  });
  resizeObserver.observe(trayRef.value);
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
  resizeObserver?.disconnect();
  releaseDocument();
});
</script>

<template>
  <section
    class="jg-continuous-pdf"
    :class="{
      'jg-continuous-pdf--scrollable': displayMode === 'scrollable-reader',
      'jg-continuous-pdf--expanded': displayMode === 'inline-all',
      'jg-continuous-pdf--fullscreen': isFullscreen
    }"
    :data-pdf-mode="displayMode"
    :data-pdf-fullscreen="isFullscreen ? 'true' : undefined"
    :data-page-count="pageCount"
    :aria-label="`${previewLabel} 在线预览`"
  >
    <div class="jg-continuous-pdf__toolbar">
      <div class="jg-continuous-pdf__nav">
        <t-tag
          v-if="pageCount > 0"
          size="small"
          variant="light"
          theme="default"
          class="jg-continuous-pdf__page-badge"
        >
          <template v-if="isLongDocument">
            第 {{ currentPage }} / {{ pageCount }} 页
          </template>
          <template v-else>
            共 {{ pageCount }} 页
          </template>
        </t-tag>
        <template v-if="!isCompactViewport && isLongDocument && displayMode === 'scrollable-reader'">
          <t-button
            class="jg-continuous-pdf__desktop-only"
            size="small"
            variant="text"
            :disabled="busy || currentPage <= 1"
            @click="jumpToPage(currentPage - 1)"
          >
            上一页
          </t-button>
          <t-button
            class="jg-continuous-pdf__desktop-only"
            size="small"
            variant="text"
            :disabled="busy || currentPage >= pageCount"
            @click="jumpToPage(currentPage + 1)"
          >
            下一页
          </t-button>
        </template>
        <t-button
          v-if="!isCompactViewport && isLongDocument"
          class="jg-continuous-pdf__desktop-only"
          size="small"
          variant="text"
          theme="primary"
          @click="toggleExpanded"
        >
          {{ expanded ? "收起为滚动阅读" : `展开全部 ${pageCount} 页` }}
        </t-button>
      </div>

      <div class="jg-continuous-pdf__actions">
        <t-button
          size="small"
          variant="text"
          :disabled="busy || !pageCount || renderedScale <= MIN_SCALE"
          @click="changeZoom(-0.25)"
        >
          缩小
        </t-button>
        <span
          class="jg-continuous-pdf__zoom-label"
          role="status"
          aria-label="缩放比例"
        >
          {{ Math.round(renderedScale * 100) }}%
        </span>
        <t-button
          size="small"
          variant="text"
          :disabled="busy || !pageCount || renderedScale >= MAX_SCALE"
          @click="changeZoom(0.25)"
        >
          放大
        </t-button>
        <t-button
          v-if="!isCompactViewport"
          class="jg-continuous-pdf__desktop-only"
          size="small"
          variant="text"
          :disabled="busy || !pageCount"
          @click="resetFit"
        >
          适宽
        </t-button>
        <t-button
          v-if="!isCompactViewport"
          class="jg-continuous-pdf__desktop-only"
          size="small"
          variant="text"
          :disabled="busy || !pageCount"
          @click="fitWholePage"
        >
          适页
        </t-button>
        <t-button
          v-if="blob && showOpenInNewTab && !hideNewTabBlobButton"
          class="jg-continuous-pdf__desktop-only"
          size="small"
          variant="outline"
          @click="openFullTab"
        >
          新标签页全屏阅读
        </t-button>
        <t-button
          v-if="allowDownload"
          size="small"
          variant="outline"
          theme="primary"
          :loading="downloading"
          @click="emit('download')"
        >
          <template #icon>
            <JgNavIcon
              name="download"
              :size="14"
            />
          </template>
          {{ downloadLabel }}
        </t-button>
      </div>
    </div>

    <div
      v-if="busy && !renderedPages.length"
      class="jg-continuous-pdf__status"
      role="status"
    >
      <t-loading
        size="small"
        :delay="200"
        text="正在渲染 PDF 原件…"
      />
    </div>

    <div
      v-if="error"
      class="jg-continuous-pdf__error"
    >
      <t-alert
        :theme="errorKind === 'invalid' || errorKind === 'password' ? 'warning' : 'error'"
        :message="error"
      />
      <t-button
        v-if="errorKind !== 'invalid' && errorKind !== 'password'"
        size="small"
        variant="outline"
        @click="retryLoad"
      >
        重试
      </t-button>
    </div>

    <div
      ref="trayRef"
      class="jg-continuous-pdf__tray jg-paper-tray"
      :class="{ 'jg-continuous-pdf__tray--scrollable': displayMode === 'scrollable-reader' }"
      @scroll.passive="handleTrayScroll"
    >
      <div
        v-for="pageNo in pageNumbers"
        :key="pageNo"
        :ref="(el) => setPageWrap(pageNo, el)"
        :data-page-wrap="pageNo"
        :style="renderedPages.includes(pageNo) ? undefined : estimatedPageStyle"
        class="jg-continuous-pdf__page jg-paper-sheet"
      >
        <canvas
          :ref="(el) => setPageCanvas(pageNo, el)"
          role="img"
          :aria-label="`${previewLabel} 第 ${pageNo} 页`"
          :data-page="pageNo"
        />
        <span
          v-if="pageCount > 1"
          class="jg-continuous-pdf__page-num"
        >
          第 {{ pageNo }} / {{ pageCount }} 页
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.jg-continuous-pdf {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
}

.jg-continuous-pdf--fullscreen {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.jg-continuous-pdf--fullscreen .jg-continuous-pdf__toolbar,
.jg-continuous-pdf--fullscreen .jg-continuous-pdf__status,
.jg-continuous-pdf--fullscreen .jg-continuous-pdf__error {
  flex: 0 0 auto;
}

.jg-continuous-pdf__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-md);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
}

.jg-continuous-pdf__nav,
.jg-continuous-pdf__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.jg-continuous-pdf__page-badge,
.jg-continuous-pdf__zoom-label,
.jg-continuous-pdf__page-num {
  font-variant-numeric: tabular-nums;
}

.jg-continuous-pdf__zoom-label {
  min-width: 42px;
  text-align: center;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.jg-continuous-pdf__status {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  background: var(--jg-color-bg-document-tray);
  border-radius: var(--jg-radius-control);
}

.jg-continuous-pdf__error {
  display: grid;
  justify-items: start;
  gap: var(--jg-space-xs);
}

.jg-continuous-pdf__tray {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  min-width: 0;
  overflow-x: auto;
}

.jg-continuous-pdf__tray--scrollable {
  max-height: 620px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.jg-continuous-pdf--fullscreen .jg-continuous-pdf__tray,
.jg-continuous-pdf--fullscreen .jg-continuous-pdf__tray--scrollable {
  flex: 1 1 0%;
  min-height: 0;
  max-height: none;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.jg-continuous-pdf__page {
  display: grid;
  flex: 0 0 auto;
  justify-items: center;
  gap: var(--jg-space-xs);
  width: fit-content;
  max-width: none;
  margin-inline: auto;
  padding: var(--jg-space-xs);
}

.jg-continuous-pdf__page canvas {
  display: block;
  max-width: none;
  background: var(--jg-color-bg-surface);
}

.jg-continuous-pdf__page-num {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-mini);
}

@media (max-width: 767px) {
  .jg-continuous-pdf__desktop-only {
    display: none;
  }

  .jg-continuous-pdf__toolbar {
    gap: var(--jg-space-xs);
    padding: var(--jg-space-xs);
  }

  .jg-continuous-pdf__toolbar :deep(.t-button) {
    min-height: 44px;
  }

  .jg-continuous-pdf__tray--scrollable {
    max-height: 520px;
  }

  .jg-continuous-pdf--fullscreen .jg-continuous-pdf__tray,
  .jg-continuous-pdf--fullscreen .jg-continuous-pdf__tray--scrollable {
    max-height: none;
  }
}
</style>
