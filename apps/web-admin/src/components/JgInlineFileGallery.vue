<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch
} from "vue";
import {
  downloadPrivateFileByTicket
} from "../api/core-flow-read.api";
import { formatUnknownApiError } from "../api/error-message";
import { openBlobInNewTab } from "../lib/new-tab-navigation";
import {
  INLINE_GALLERY_DEFAULT_CONCURRENCY,
  PDF_AUTO_EXPAND_MAX_PAGES,
  classifyInlineFileKind,
  createBoundedConcurrencyQueue,
  fileFormatBadge,
  formatInlineFileSize,
  isInlineDocumentPreviewKind,
  isOfficeDocumentFile,
  isOfficeInlinePreviewKind,
  resolveInlineDownloadLabel,
  sharedInlineGalleryQueue,
  type InlineFileGalleryItem,
  type InlineFileKind
} from "../lib/inline-file-gallery";
import JgNavIcon from "./JgNavIcon.vue";
import JgTouchImageViewer from "./JgTouchImageViewer.vue";
import {
  isMobileOrWeChatPdfFallback,
  readPdfPreviewViewportWidth
} from "./files/pdf-preview-helpers";

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("./files/ContinuousPdfPreview.vue")
);
const JgPdfPreviewDialog = defineAsyncComponent(
  () => import("./files/JgPdfPreviewDialog.vue")
);

interface PreviewEntry {
  status: "idle" | "loading" | "ready" | "error";
  objectUrl: string;
  blob: Blob | null;
  error: string;
  errorStatus: number | null;
  sourceKind: "local" | "remote" | "none";
}

const props = withDefaults(defineProps<{
  items: InlineFileGalleryItem[];
  /** 图片区排布：grid（网格缩略图铺开）或 stacked（大卡片纵向直出） */
  imageLayout?: "grid" | "stacked";
  /** 空状态提示；传空字符串时不渲染空态条 */
  emptyMessage?: string;
  /** 写入审计日志的默认在线预览上下文原因 */
  previewReason?: string;
  /** 写入审计日志的默认下载上下文原因 */
  downloadReason?: string;
  /** 自动展开全部页面的 PDF 页数上限（默认 3 页，4 页及以上进滚动阅读卡） */
  pdfAutoExpandMaxPages?: number;
  /** 最大并发拉取数（默认 3） */
  maxConcurrency?: number;
  /** 是否允许移除项 */
  busy?: boolean;
  /** 移除前是否弹出二次确认（默认 true 保持存量页面兼容；JgFileUploader 传 false 实现一键直接移除） */
  confirmRemove?: boolean;
  /** 是否显示顺序调整按钮（上移/下移） */
  sortable?: boolean;
  /** PDF / 文档预览模式：inline（页内展开）或 dialog（弹窗全屏预览） */
  pdfPreviewMode?: "inline" | "dialog";
  /** 下载时向父组件派发 download 事件（供页面级显式能力门控复用） */
  useDownloadEvent?: boolean;
}>(), {
  imageLayout: "grid",
  emptyMessage: "",
  previewReason: "单据附件在线预览",
  downloadReason: "单据附件下载",
  pdfAutoExpandMaxPages: PDF_AUTO_EXPAND_MAX_PAGES,
  maxConcurrency: INLINE_GALLERY_DEFAULT_CONCURRENCY,
  busy: false,
  confirmRemove: true,
  sortable: false,
  pdfPreviewMode: "inline",
  useDownloadEvent: false
});

const emit = defineEmits<{
  remove: [itemId: string];
  retry: [itemId: string];
  download: [itemId: string];
  move: [itemId: string, delta: -1 | 1];
}>();

const previews = reactive<Record<string, PreviewEntry>>({});
const visibleItemIds = reactive<Record<string, boolean>>({});
const collapsedItemIds = reactive<Record<string, boolean>>({});
const downloadingId = ref("");
const actionError = ref("");
const viewerVisible = ref(false);
const viewerIndex = ref(0);
const activeDocPreviewId = ref("");
const viewportWidth = ref<number | undefined>(readPdfPreviewViewportWidth());
const hideNewTabBlobButton = computed(() =>
  isMobileOrWeChatPdfFallback(undefined, viewportWidth.value)
);

function syncViewportWidth() {
  viewportWidth.value = readPdfPreviewViewportWidth();
}

const elementMap = new Map<string, Element>();
const localUrlByItemId = new Map<string, { blob: File | Blob; url: string }>();
const itemSourceKeys = new Map<string, string>();
const itemLoadTokens = new Map<string, number>();
const itemAbortControllers = new Map<string, AbortController>();
const queue =
  props.maxConcurrency === INLINE_GALLERY_DEFAULT_CONCURRENCY
    ? sharedInlineGalleryQueue
    : createBoundedConcurrencyQueue(props.maxConcurrency);
let observer: IntersectionObserver | null = null;
let unmounted = false;

interface ClassifiedItem {
  item: InlineFileGalleryItem;
  kind: InlineFileKind;
  badge: ReturnType<typeof fileFormatBadge>;
  sizeText: string;
  isDocPreviewKind: boolean;
  isOfficePreview: boolean;
  isLocalUnsavedOffice: boolean;
  targetPreviewFileId: string;
  downloadLabel: string;
  hasLocalVisual: boolean;
  previewable: boolean;
  sourceKey: string;
}

const classifiedItems = computed<ClassifiedItem[]>(() =>
  props.items.map((item) => {
    const kind = classifyInlineFileKind(item);
    const isDocPreviewKind = isInlineDocumentPreviewKind(kind);
    const isOfficePreview = isOfficeInlinePreviewKind(kind);
    const targetPreviewFileId = isOfficePreview
      ? item.convertedPdfFileId?.trim() || item.fileId?.trim() || ""
      : item.fileId?.trim() || "";
    const hasLocalVisual = Boolean(item.localFile) && (kind === "image" || kind === "pdf");
    const hasRemoteSource = Boolean(item.loadPreviewBlob || targetPreviewFileId);
    const previewable =
      kind !== "other" &&
      (hasLocalVisual || (item.canDownload !== false && hasRemoteSource));
    const isLocalUnsavedOffice =
      !previewable &&
      Boolean(item.localFile) &&
      !item.fileId?.trim() &&
      !item.convertedPdfFileId?.trim() &&
      isOfficeDocumentFile(item.fileName, item.mimeType);
    const sourceKey = hasLocalVisual
      ? `local:${kind}:${item.localFile?.size ?? 0}:${item.localFile && "lastModified" in item.localFile ? item.localFile.lastModified : 0}:${item.fileName}`
      : previewable
        ? `remote:${kind}:${item.convertedPdfFileId ?? ""}:${item.fileId ?? ""}:${Boolean(item.loadPreviewBlob)}`
        : `none:${kind}`;
    return {
      item,
      kind,
      badge: fileFormatBadge(item.fileName, item.mimeType),
      sizeText: formatInlineFileSize(item.sizeBytes ?? item.localFile?.size),
      isDocPreviewKind,
      isOfficePreview,
      isLocalUnsavedOffice,
      targetPreviewFileId,
      downloadLabel: resolveInlineDownloadLabel(item.fileName, item.mimeType),
      hasLocalVisual,
      previewable,
      sourceKey
    };
  })
);

const imageItems = computed(() =>
  classifiedItems.value.filter((entry) => entry.kind === "image")
);
const nonImageItems = computed(() =>
  classifiedItems.value.filter((entry) => entry.kind !== "image")
);

const readyViewerImages = computed(() =>
  imageItems.value
    .map((entry) => ({
      id: entry.item.id,
      url: previews[entry.item.id]?.objectUrl ?? "",
      title: entry.item.fileName
    }))
    .filter((entry) => Boolean(entry.url))
);

const viewerImageUrls = computed(() =>
  readyViewerImages.value.map((entry) => entry.url)
);

const viewerImageTitles = computed(() =>
  readyViewerImages.value.map((entry) => entry.title)
);

const activeDocPreviewEntry = computed(() =>
  activeDocPreviewId.value
    ? classifiedItems.value.find((entry) => entry.item.id === activeDocPreviewId.value) ?? null
    : null
);

const activeDocPreviewState = computed(() =>
  activeDocPreviewEntry.value ? previews[activeDocPreviewEntry.value.item.id] ?? null : null
);

function shouldAutoFetchRemotePreview(entry: ClassifiedItem): boolean {
  if (props.pdfPreviewMode === "dialog" && entry.isDocPreviewKind && !entry.hasLocalVisual) {
    return activeDocPreviewId.value === entry.item.id;
  }
  return true;
}

watch(classifiedItems, (list) => {
  if (
    activeDocPreviewId.value &&
    !list.some((entry) => entry.item.id === activeDocPreviewId.value)
  ) {
    activeDocPreviewId.value = "";
  }
});

watch(readyViewerImages, (list) => {
  if (list.length === 0) {
    viewerVisible.value = false;
    viewerIndex.value = 0;
  } else if (viewerIndex.value >= list.length) {
    viewerIndex.value = list.length - 1;
  }
});

function isAbortError(cause: unknown): boolean {
  return cause instanceof Error && cause.name === "AbortError";
}

function extractPreviewErrorStatus(cause: unknown): number | null {
  if (cause && typeof cause === "object" && "status" in cause) {
    const status = (cause as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  if (cause instanceof Error && cause.message.includes("当前用户不能访问该文件")) {
    return 403;
  }
  return null;
}

function classifyPreviewFetchError(cause: unknown): { status: number | null; message: string } {
  const status = extractPreviewErrorStatus(cause);
  if (status === 403) {
    return { status: 403, message: "当前账号暂无权预览该文件" };
  }
  if (status === 404) {
    return { status: 404, message: "文件不存在或已被移除" };
  }
  return {
    status,
    message: formatUnknownApiError(cause, "预览加载失败，可重试或直接下载原件查看")
  };
}

function isPreviewDownloadBlocked(itemId: string): boolean {
  const status = previews[itemId]?.errorStatus;
  return status === 403 || status === 404;
}

function canOfferDownload(entry: ClassifiedItem): boolean {
  if (entry.item.canDownload === false) return false;
  return !isPreviewDownloadBlocked(entry.item.id);
}

function showsHeaderDisabledReason(entry: ClassifiedItem): boolean {
  return (
    !entry.item.uploadError &&
    !entry.isLocalUnsavedOffice &&
    entry.item.canDownload === false &&
    Boolean(entry.item.disabledReason)
  );
}

function bumpItemToken(itemId: string): number {
  const next = (itemLoadTokens.get(itemId) ?? 0) + 1;
  itemLoadTokens.set(itemId, next);
  return next;
}

function abortItemRequest(itemId: string) {
  const existing = itemAbortControllers.get(itemId);
  if (existing) {
    existing.abort();
    itemAbortControllers.delete(itemId);
  }
}

function revokePreview(itemId: string) {
  const existing = previews[itemId];
  if (existing?.objectUrl) {
    URL.revokeObjectURL(existing.objectUrl);
  }
  delete previews[itemId];
  localUrlByItemId.delete(itemId);
}

function cancelAndRevokeItem(itemId: string) {
  bumpItemToken(itemId);
  abortItemRequest(itemId);
  revokePreview(itemId);
  itemSourceKeys.delete(itemId);
}

function ensureObserver(): IntersectionObserver | null {
  if (observer) return observer;
  if (typeof IntersectionObserver === "undefined") return null;
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const itemId = (entry.target as HTMLElement).dataset?.jgFileId;
        if (!itemId) continue;
        if (entry.isIntersecting) {
          visibleItemIds[itemId] = true;
          observer?.unobserve(entry.target);
          const matched = classifiedItems.value.find((candidate) => candidate.item.id === itemId);
          if (matched && shouldAutoFetchRemotePreview(matched)) {
            void ensureItemPreview(matched);
          }
        }
      }
    },
    { rootMargin: "240px 0px", threshold: 0.01 }
  );
  return observer;
}

function bindCardElement(itemId: string, el: unknown) {
  const previous = elementMap.get(itemId);
  if (previous && previous !== el) {
    observer?.unobserve(previous);
    elementMap.delete(itemId);
  }
  if (el instanceof Element) {
    elementMap.set(itemId, el);
    if (visibleItemIds[itemId]) return;
    const matched = classifiedItems.value.find((candidate) => candidate.item.id === itemId);
    if (!matched || !matched.previewable || matched.hasLocalVisual || !shouldAutoFetchRemotePreview(matched)) return;
    const obs = ensureObserver();
    if (obs) {
      obs.observe(el);
    } else {
      visibleItemIds[itemId] = true;
      void ensureItemPreview(matched);
    }
  }
}

function attachLocalPreview(entry: ClassifiedItem) {
  const { item, hasLocalVisual, sourceKey } = entry;
  if (!hasLocalVisual || !item.localFile) return false;
  const cached = localUrlByItemId.get(item.id);
  if (
    cached &&
    cached.blob === item.localFile &&
    itemSourceKeys.get(item.id) === sourceKey &&
    previews[item.id]?.status === "ready"
  ) {
    return true;
  }
  cancelAndRevokeItem(item.id);
  const objectUrl = URL.createObjectURL(item.localFile);
  localUrlByItemId.set(item.id, { blob: item.localFile, url: objectUrl });
  itemSourceKeys.set(item.id, sourceKey);
  previews[item.id] = {
    status: "ready",
    objectUrl,
    blob: item.localFile,
    error: "",
    errorStatus: null,
    sourceKind: "local"
  };
  return true;
}

async function fetchPrivatePreviewBlob(
  fileId: string,
  signal: AbortSignal
): Promise<{ blob: Blob; fileName: string; mimeType?: string }> {
  const result = await downloadPrivateFileByTicket(
    fileId,
    { downloadReason: props.previewReason, accessMode: "preview" },
    "preview-blob",
    { signal }
  );
  if (!result) throw new Error("读取预览内容失败");
  return result;
}

async function ensureItemPreview(entry: ClassifiedItem) {
  const { item, hasLocalVisual, previewable, sourceKey, targetPreviewFileId } = entry;
  if (unmounted || !previewable) return;

  // 0ms immediate local preview when user just picked/uploaded an image or PDF
  if (hasLocalVisual) {
    attachLocalPreview(entry);
    return;
  }

  // Wait until card enters viewport (IntersectionObserver) when supported
  if (typeof IntersectionObserver !== "undefined" && !visibleItemIds[item.id]) {
    return;
  }

  const current = previews[item.id];
  if (
    current &&
    itemSourceKeys.get(item.id) === sourceKey &&
    (current.status === "loading" || current.status === "ready")
  ) {
    return;
  }

  cancelAndRevokeItem(item.id);
  const token = bumpItemToken(item.id);
  const controller = new AbortController();
  itemAbortControllers.set(item.id, controller);
  itemSourceKeys.set(item.id, sourceKey);
  previews[item.id] = {
    status: "loading",
    objectUrl: "",
    blob: null,
    error: "",
    errorStatus: null,
    sourceKind: "remote"
  };

  const isStale = () =>
    unmounted ||
    controller.signal.aborted ||
    itemLoadTokens.get(item.id) !== token ||
    itemSourceKeys.get(item.id) !== sourceKey;

  try {
    const result = await queue.run(async () => {
      if (isStale()) return null;
      if (item.loadPreviewBlob) {
        return item.loadPreviewBlob(controller.signal);
      }
      const targetFileId = targetPreviewFileId;
      if (!targetFileId) return null;
      return fetchPrivatePreviewBlob(targetFileId, controller.signal);
    }, controller.signal);
    if (!result || isStale()) return;
    const objectUrl = URL.createObjectURL(result.blob);
    if (isStale()) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    const previousUrl = previews[item.id]?.objectUrl;
    if (previousUrl) {
      URL.revokeObjectURL(previousUrl);
    }
    previews[item.id] = {
      status: "ready",
      objectUrl,
      blob: result.blob,
      error: "",
      errorStatus: null,
      sourceKind: "remote"
    };
  } catch (cause) {
    if (isStale() || isAbortError(cause)) return;
    const classified = classifyPreviewFetchError(cause);
    previews[item.id] = {
      status: "error",
      objectUrl: "",
      blob: null,
      error: classified.message,
      errorStatus: classified.status,
      sourceKind: "remote"
    };
  } finally {
    if (itemAbortControllers.get(item.id) === controller) {
      itemAbortControllers.delete(item.id);
    }
  }
}

function retryItemPreview(entry: ClassifiedItem) {
  actionError.value = "";
  visibleItemIds[entry.item.id] = true;
  cancelAndRevokeItem(entry.item.id);
  void ensureItemPreview(entry);
}

function isDocCollapsed(itemId: string): boolean {
  return Boolean(collapsedItemIds[itemId]);
}

function openDocPreviewDialog(entry: ClassifiedItem) {
  if (!entry.previewable) return;
  activeDocPreviewId.value = entry.item.id;
  visibleItemIds[entry.item.id] = true;
  void ensureItemPreview(entry);
}

function closeDocPreviewDialog() {
  activeDocPreviewId.value = "";
}

function toggleDocCollapsed(entry: ClassifiedItem) {
  const nextCollapsed = !collapsedItemIds[entry.item.id];
  collapsedItemIds[entry.item.id] = nextCollapsed;
  if (!nextCollapsed && entry.previewable) {
    visibleItemIds[entry.item.id] = true;
    void ensureItemPreview(entry);
  }
}

function docLoadingText(entry: ClassifiedItem): string {
  return entry.isOfficePreview ? "正在转换并加载文档预览…" : "正在加载 PDF 原件…";
}

function syncItems() {
  if (unmounted) return;
  const activeIds = new Set(classifiedItems.value.map((entry) => entry.item.id));
  const trackedIds = new Set([
    ...Object.keys(previews),
    ...Object.keys(collapsedItemIds),
    ...itemSourceKeys.keys(),
    ...itemAbortControllers.keys()
  ]);
  for (const existingId of trackedIds) {
    if (!activeIds.has(existingId)) {
      cancelAndRevokeItem(existingId);
      const el = elementMap.get(existingId);
      if (el) {
        observer?.unobserve(el);
        elementMap.delete(existingId);
      }
      delete visibleItemIds[existingId];
      delete collapsedItemIds[existingId];
    }
  }

  for (const entry of classifiedItems.value) {
    const id = entry.item.id;
    const previousSourceKey = itemSourceKeys.get(id);
    const cachedLocal = localUrlByItemId.get(id);
    const localBlobChanged =
      entry.hasLocalVisual
        ? cachedLocal?.blob !== entry.item.localFile
        : Boolean(cachedLocal);

    if (
      (previousSourceKey !== undefined && previousSourceKey !== entry.sourceKey) ||
      localBlobChanged
    ) {
      cancelAndRevokeItem(id);
    }

    if (!entry.previewable) {
      if (previews[id] || itemAbortControllers.has(id)) {
        cancelAndRevokeItem(id);
      }
      continue;
    }

    if (entry.hasLocalVisual) {
      visibleItemIds[id] = true;
      attachLocalPreview(entry);
    } else if (!shouldAutoFetchRemotePreview(entry)) {
      continue;
    } else if (visibleItemIds[id] || typeof IntersectionObserver === "undefined") {
      visibleItemIds[id] = true;
      void ensureItemPreview(entry);
    } else {
      const mountedEl = elementMap.get(id);
      if (mountedEl) {
        ensureObserver()?.observe(mountedEl);
      }
    }
  }
}

watch(
  classifiedItems,
  () => {
    syncItems();
  },
  { immediate: true }
);

function openImageLightbox(itemId: string) {
  const idx = readyViewerImages.value.findIndex((entry) => entry.id === itemId);
  if (idx < 0) return;
  viewerIndex.value = idx;
  viewerVisible.value = true;
}

function openItemInNewTab(itemId: string) {
  const preview = previews[itemId];
  if (!preview?.blob) return;
  openBlobInNewTab(preview.blob);
}

async function handleDownload(item: InlineFileGalleryItem) {
  if (downloadingId.value || item.canDownload === false) return;
  actionError.value = "";
  downloadingId.value = item.id;
  try {
    if (props.useDownloadEvent) {
      emit("download", item.fileId || item.id);
      return;
    }
    if (item.onDownload) {
      await item.onDownload();
      return;
    }
    if (item.fileId) {
      await downloadPrivateFileByTicket(item.fileId, {
        downloadReason: props.downloadReason,
        accessMode: "download"
      });
      return;
    }
    if (item.localFile) {
      const url = URL.createObjectURL(item.localFile);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    }
  } catch (cause) {
    actionError.value = formatUnknownApiError(cause, "文件下载失败，请稍后重试");
  } finally {
    downloadingId.value = "";
  }
}

function uploadStateTag(state: InlineFileGalleryItem["uploadState"]) {
  if (state === "uploading") return { label: "上传中", theme: "primary" as const };
  if (state === "pending") return { label: "待上传", theme: "warning" as const };
  if (state === "failed") return { label: "上传失败", theme: "danger" as const };
  if (state === "uploaded") return { label: "已上传", theme: "success" as const };
  return null;
}

onMounted(() => {
  syncViewportWidth();
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", syncViewportWidth);
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("resize", syncViewportWidth);
  }
  observer?.disconnect();
  observer = null;
  elementMap.clear();
  const trackedIds = new Set([
    ...Object.keys(previews),
    ...itemSourceKeys.keys(),
    ...itemAbortControllers.keys()
  ]);
  for (const itemId of trackedIds) {
    cancelAndRevokeItem(itemId);
  }
  itemLoadTokens.clear();
});
</script>

<template>
  <section
    class="jg-inline-gallery"
    aria-label="内联文件画廊"
  >
    <t-alert
      v-if="actionError"
      theme="error"
      :message="actionError"
      close
      @close="actionError = ''"
    />

    <p
      v-if="!classifiedItems.length && emptyMessage"
      class="jg-inline-gallery__empty"
    >
      {{ emptyMessage }}
    </p>

    <template v-if="classifiedItems.length">
      <!-- 1. 图片响应式直显区（网格 / 大图堆叠） -->
      <div
        v-if="imageItems.length"
        class="jg-inline-gallery__image-grid"
        :class="{ 'jg-inline-gallery__image-grid--stacked': imageLayout === 'stacked' }"
      >
        <article
          v-for="(entry, imageIndex) in imageItems"
          :key="entry.item.id"
          :ref="(el) => bindCardElement(entry.item.id, el)"
          :data-jg-file-id="entry.item.id"
          class="jg-inline-gallery__image-card"
        >
          <div class="jg-inline-gallery__image-stage">
            <template v-if="!entry.previewable">
              <div class="jg-inline-gallery__placeholder">
                <JgNavIcon
                  name="archive"
                  :size="20"
                />
                <span>{{ entry.item.disabledReason || "暂不可在线预览" }}</span>
              </div>
            </template>
            <template v-else-if="!previews[entry.item.id] || previews[entry.item.id].status === 'loading'">
              <div class="jg-inline-gallery__placeholder">
                <t-loading
                  size="small"
                  :delay="200"
                  text="正在加载图片…"
                />
              </div>
            </template>
            <template v-else-if="previews[entry.item.id].status === 'error'">
              <div class="jg-inline-gallery__placeholder jg-inline-gallery__placeholder--error">
                <span>{{ previews[entry.item.id].error }}</span>
                <t-button
                  v-if="!isPreviewDownloadBlocked(entry.item.id)"
                  size="small"
                  variant="outline"
                  @click="retryItemPreview(entry)"
                >
                  重试
                </t-button>
              </div>
            </template>
            <template v-else>
              <t-image
                class="jg-inline-gallery__image"
                :class="{ 'jg-inline-gallery__image--stacked': imageLayout === 'stacked' }"
                :src="previews[entry.item.id].objectUrl"
                :alt="entry.item.fileName"
                fit="contain"
                @click="openImageLightbox(entry.item.id)"
              />
            </template>
          </div>

          <div class="jg-inline-gallery__image-footer">
            <div class="jg-inline-gallery__title-row">
              <strong
                class="jg-inline-gallery__file-name"
                :title="entry.item.fileName"
              >
                {{ entry.item.fileName }}
              </strong>
              <t-tag
                size="small"
                variant="light"
                :theme="entry.badge.theme"
              >
                {{ entry.badge.label }}
              </t-tag>
              <t-tag
                v-if="uploadStateTag(entry.item.uploadState)"
                size="small"
                variant="light"
                :theme="uploadStateTag(entry.item.uploadState)!.theme"
              >
                {{ entry.item.uploadProgressText || uploadStateTag(entry.item.uploadState)!.label }}
              </t-tag>
              <t-tag
                v-for="(tag, idx) in entry.item.tags ?? []"
                :key="idx"
                size="small"
                variant="light"
                :theme="tag.theme ?? 'default'"
              >
                {{ tag.label }}
              </t-tag>
            </div>

            <div
              v-if="entry.sizeText || entry.item.metaItems?.length"
              class="jg-inline-gallery__meta"
            >
              <span v-if="entry.sizeText">{{ entry.sizeText }}</span>
              <span
                v-for="(meta, idx) in entry.item.metaItems ?? []"
                :key="idx"
              >
                {{ meta }}
              </span>
            </div>

            <p
              v-if="entry.item.uploadError"
              class="jg-inline-gallery__error-text"
              role="alert"
            >
              {{ entry.item.uploadError }}
            </p>

            <div class="jg-inline-gallery__actions">
              <t-button
                v-if="previews[entry.item.id]?.status === 'ready'"
                size="small"
                variant="text"
                theme="primary"
                @click="openImageLightbox(entry.item.id)"
              >
                大图查看
              </t-button>
              <t-button
                v-if="previews[entry.item.id]?.status === 'ready' && previews[entry.item.id]?.blob && !hideNewTabBlobButton"
                size="small"
                variant="text"
                @click="openItemInNewTab(entry.item.id)"
              >
                新标签页查看
              </t-button>
              <t-button
                v-if="canOfferDownload(entry) && (entry.item.fileId || entry.item.onDownload || entry.item.localFile)"
                size="small"
                variant="text"
                theme="primary"
                :loading="downloadingId === entry.item.id"
                @click="handleDownload(entry.item)"
              >
                下载
              </t-button>
              <t-button
                v-if="entry.item.uploadState === 'failed'"
                size="small"
                variant="text"
                theme="primary"
                :disabled="busy"
                @click="emit('retry', entry.item.id)"
              >
                重试上传
              </t-button>
              <t-button
                v-if="sortable && imageItems.length > 1"
                size="small"
                variant="text"
                :disabled="busy || imageIndex === 0"
                @click="emit('move', entry.item.id, -1)"
              >
                上移
              </t-button>
              <t-button
                v-if="sortable && imageItems.length > 1"
                size="small"
                variant="text"
                :disabled="busy || imageIndex === imageItems.length - 1"
                @click="emit('move', entry.item.id, 1)"
              >
                下移
              </t-button>
              <t-popconfirm
                v-if="entry.item.canRemove && confirmRemove"
                content="确认移除这份附件？"
                confirm-btn="确认移除"
                @confirm="emit('remove', entry.item.id)"
              >
                <t-button
                  size="small"
                  variant="text"
                  theme="danger"
                  :disabled="busy"
                >
                  移除
                </t-button>
              </t-popconfirm>
              <t-button
                v-else-if="entry.item.canRemove"
                size="small"
                variant="text"
                theme="danger"
                :disabled="busy"
                @click="emit('remove', entry.item.id)"
              >
                移除
              </t-button>
            </div>
          </div>
        </article>
      </div>

      <!-- 2. PDF / Word / Excel / 其他格式卡片区 -->
      <div
        v-if="nonImageItems.length"
        class="jg-inline-gallery__doc-list"
      >
        <article
          v-for="(entry, docIndex) in nonImageItems"
          :key="entry.item.id"
          :ref="(el) => bindCardElement(entry.item.id, el)"
          :data-jg-file-id="entry.item.id"
          class="jg-inline-gallery__doc-card"
        >
          <header class="jg-inline-gallery__doc-header">
            <div class="jg-inline-gallery__doc-info">
              <div class="jg-inline-gallery__title-row">
                <JgNavIcon
                  :name="entry.badge.icon"
                  :size="16"
                />
                <strong
                  class="jg-inline-gallery__file-name"
                  :title="entry.item.fileName"
                >
                  {{ entry.item.fileName }}
                </strong>
                <t-tag
                  size="small"
                  variant="light"
                  :theme="entry.badge.theme"
                >
                  {{ entry.badge.label }}
                </t-tag>
                <t-tag
                  v-if="entry.isOfficePreview && entry.previewable"
                  size="small"
                  variant="light"
                  :theme="previews[entry.item.id]?.status === 'ready' ? 'success' : 'primary'"
                >
                  {{ previews[entry.item.id]?.status === "ready" ? "已转 PDF 内联阅读" : "在线文档预览" }}
                </t-tag>
                <t-tag
                  v-if="uploadStateTag(entry.item.uploadState)"
                  size="small"
                  variant="light"
                  :theme="uploadStateTag(entry.item.uploadState)!.theme"
                >
                  {{ entry.item.uploadProgressText || uploadStateTag(entry.item.uploadState)!.label }}
                </t-tag>
                <t-tag
                  v-for="(tag, idx) in entry.item.tags ?? []"
                  :key="idx"
                  size="small"
                  variant="light"
                  :theme="tag.theme ?? 'default'"
                >
                  {{ tag.label }}
                </t-tag>
              </div>
              <div
                v-if="entry.sizeText || entry.item.metaItems?.length"
                class="jg-inline-gallery__meta"
              >
                <span v-if="entry.sizeText">{{ entry.sizeText }}</span>
                <span
                  v-for="(meta, idx) in entry.item.metaItems ?? []"
                  :key="idx"
                >
                  {{ meta }}
                </span>
              </div>
              <p
                v-if="entry.item.uploadError"
                class="jg-inline-gallery__error-text"
                role="alert"
              >
                {{ entry.item.uploadError }}
              </p>
              <p
                v-else-if="entry.isLocalUnsavedOffice"
                class="jg-inline-gallery__hint-text"
              >
                上传保存后自动生成在线预览
              </p>
              <p
                v-else-if="entry.item.canDownload === false && entry.item.disabledReason"
                class="jg-inline-gallery__disabled-text"
              >
                {{ entry.item.disabledReason }}
              </p>
            </div>

            <div class="jg-inline-gallery__actions">
              <t-button
                v-if="pdfPreviewMode === 'inline' && entry.isDocPreviewKind && entry.previewable"
                size="small"
                variant="outline"
                :aria-expanded="!isDocCollapsed(entry.item.id)"
                @click="toggleDocCollapsed(entry)"
              >
                {{ isDocCollapsed(entry.item.id) ? "展开预览" : "收起预览" }}
              </t-button>
              <t-button
                v-else-if="pdfPreviewMode === 'dialog' && entry.isDocPreviewKind && entry.previewable"
                size="small"
                variant="outline"
                theme="primary"
                @click="openDocPreviewDialog(entry)"
              >
                在线预览
              </t-button>
              <t-button
                v-if="canOfferDownload(entry) && (entry.item.fileId || entry.item.onDownload || entry.item.localFile)"
                size="small"
                variant="outline"
                theme="primary"
                :loading="downloadingId === entry.item.id"
                @click="handleDownload(entry.item)"
              >
                <template #icon>
                  <JgNavIcon
                    name="download"
                    :size="14"
                  />
                </template>
                {{ entry.downloadLabel }}
              </t-button>
              <t-button
                v-if="entry.item.uploadState === 'failed'"
                size="small"
                variant="outline"
                theme="primary"
                :disabled="busy"
                @click="emit('retry', entry.item.id)"
              >
                重试上传
              </t-button>
              <t-button
                v-if="sortable && nonImageItems.length > 1"
                size="small"
                variant="text"
                :disabled="busy || docIndex === 0"
                @click="emit('move', entry.item.id, -1)"
              >
                上移
              </t-button>
              <t-button
                v-if="sortable && nonImageItems.length > 1"
                size="small"
                variant="text"
                :disabled="busy || docIndex === nonImageItems.length - 1"
                @click="emit('move', entry.item.id, 1)"
              >
                下移
              </t-button>
              <t-popconfirm
                v-if="entry.item.canRemove && confirmRemove"
                content="确认移除这份附件？"
                confirm-btn="确认移除"
                @confirm="emit('remove', entry.item.id)"
              >
                <t-button
                  size="small"
                  variant="text"
                  theme="danger"
                  :disabled="busy"
                >
                  移除
                </t-button>
              </t-popconfirm>
              <t-button
                v-else-if="entry.item.canRemove"
                size="small"
                variant="text"
                theme="danger"
                :disabled="busy"
                @click="emit('remove', entry.item.id)"
              >
                移除
              </t-button>
            </div>
          </header>

          <!-- PDF / Word / Excel 内联渲染区 -->
          <div
            v-if="
              pdfPreviewMode === 'inline' &&
              entry.isDocPreviewKind &&
              !isDocCollapsed(entry.item.id) &&
              (entry.previewable || !showsHeaderDisabledReason(entry))
            "
            class="jg-inline-gallery__doc-body"
          >
            <template v-if="!entry.previewable">
              <p class="jg-inline-gallery__disabled-text">
                {{ entry.item.disabledReason || "当前状态暂不支持在线预览。" }}
              </p>
            </template>
            <div
              v-else-if="!previews[entry.item.id] || previews[entry.item.id].status === 'loading'"
              class="jg-inline-gallery__doc-loading"
            >
              <t-loading
                size="small"
                :delay="200"
                :text="docLoadingText(entry)"
              />
            </div>
            <div
              v-else-if="previews[entry.item.id].status === 'error'"
              class="jg-inline-gallery__doc-error"
            >
              <t-alert
                theme="warning"
                :message="previews[entry.item.id].error"
              />
              <div
                v-if="!isPreviewDownloadBlocked(entry.item.id) || canOfferDownload(entry)"
                class="jg-inline-gallery__actions"
              >
                <t-button
                  v-if="!isPreviewDownloadBlocked(entry.item.id)"
                  size="small"
                  variant="outline"
                  @click="retryItemPreview(entry)"
                >
                  重新加载预览
                </t-button>
                <t-button
                  v-if="canOfferDownload(entry)"
                  size="small"
                  variant="outline"
                  theme="primary"
                  :loading="downloadingId === entry.item.id"
                  @click="handleDownload(entry.item)"
                >
                  下载原件查看
                </t-button>
              </div>
            </div>
            <ContinuousPdfPreview
              v-else
              :url="previews[entry.item.id].objectUrl"
              :blob="previews[entry.item.id].blob"
              :context-label="entry.item.fileName"
              :auto-expand-max-pages="pdfAutoExpandMaxPages"
            />
          </div>
        </article>
      </div>
    </template>

    <JgTouchImageViewer
      v-if="viewerImageUrls.length"
      v-model:visible="viewerVisible"
      v-model:index="viewerIndex"
      :images="viewerImageUrls"
      :titles="viewerImageTitles"
      :z-index="2550"
      close-on-esc-keydown
    />

    <JgPdfPreviewDialog
      v-if="pdfPreviewMode === 'dialog' && activeDocPreviewEntry"
      :visible="Boolean(activeDocPreviewEntry)"
      :title="activeDocPreviewEntry.item.fileName"
      :url="activeDocPreviewState?.objectUrl ?? ''"
      :blob="activeDocPreviewState?.blob ?? null"
      :context-label="activeDocPreviewEntry.item.fileName"
      :loading="!activeDocPreviewState || activeDocPreviewState.status === 'loading'"
      :loading-text="docLoadingText(activeDocPreviewEntry)"
      :error="activeDocPreviewState?.status === 'error' ? activeDocPreviewState.error : ''"
      :show-retry="Boolean(activeDocPreviewState?.status === 'error' && !isPreviewDownloadBlocked(activeDocPreviewEntry.item.id))"
      :show-download="canOfferDownload(activeDocPreviewEntry)"
      :download-label="activeDocPreviewEntry.downloadLabel"
      :downloading="downloadingId === activeDocPreviewEntry.item.id"
      @update:visible="(val) => { if (!val) closeDocPreviewDialog(); }"
      @close="closeDocPreviewDialog"
      @retry="retryItemPreview(activeDocPreviewEntry)"
      @download="handleDownload(activeDocPreviewEntry.item)"
    />
  </section>
</template>

<style scoped>
.jg-inline-gallery {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-inline-gallery__empty {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
}

.jg-inline-gallery__image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-inline-gallery__image-grid--stacked {
  grid-template-columns: minmax(0, 1fr);
}

.jg-inline-gallery__image-card,
.jg-inline-gallery__doc-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  background: var(--jg-color-bg-surface);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow: hidden;
  min-width: 0;
}

.jg-inline-gallery__image-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 168px;
  padding: var(--jg-space-sm);
  background: var(--jg-color-bg-document-tray);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-inline-gallery__image {
  width: 100%;
  height: 180px;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-control);
  cursor: zoom-in;
}

.jg-inline-gallery__image--stacked {
  height: auto;
  max-height: 520px;
}

.jg-inline-gallery__placeholder {
  display: grid;
  justify-items: center;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-md);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  text-align: center;
}

.jg-inline-gallery__placeholder--error {
  color: var(--jg-color-danger);
}

.jg-inline-gallery__image-footer {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  min-width: 0;
}

.jg-inline-gallery__doc-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-inline-gallery__doc-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
}

.jg-inline-gallery__doc-card:has(.jg-inline-gallery__doc-body) .jg-inline-gallery__doc-header {
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.jg-inline-gallery__doc-info {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 240px;
}

.jg-inline-gallery__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  min-width: 0;
}

.jg-inline-gallery__file-name {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  overflow-wrap: anywhere;
}

.jg-inline-gallery__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
}

.jg-inline-gallery__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.jg-inline-gallery__doc-body {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.jg-inline-gallery__doc-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
}

.jg-inline-gallery__doc-error {
  display: grid;
  gap: var(--jg-space-sm);
}

.jg-inline-gallery__error-text {
  margin: 0;
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
}

.jg-inline-gallery__hint-text {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.jg-inline-gallery__disabled-text {
  margin: 0;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 767px) {
  .jg-inline-gallery__actions :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
