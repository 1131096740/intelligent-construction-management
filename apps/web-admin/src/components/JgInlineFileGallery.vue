<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  reactive,
  ref,
  watch
} from "vue";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability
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
  type InlineFileGalleryItem,
  type InlineFileKind
} from "../lib/inline-file-gallery";
import JgNavIcon from "./JgNavIcon.vue";

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("./files/ContinuousPdfPreview.vue")
);

interface PreviewEntry {
  status: "idle" | "loading" | "ready" | "error";
  objectUrl: string;
  blob: Blob | null;
  error: string;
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
  useDownloadEvent: false
});

const emit = defineEmits<{
  remove: [itemId: string];
  retry: [itemId: string];
  download: [itemId: string];
}>();

const previews = reactive<Record<string, PreviewEntry>>({});
const visibleItemIds = reactive<Record<string, boolean>>({});
const downloadingId = ref("");
const actionError = ref("");
const viewerVisible = ref(false);
const viewerIndex = ref(0);

const elementMap = new Map<string, Element>();
const localUrlByItemId = new Map<string, { blob: Blob; url: string }>();
const queue = createBoundedConcurrencyQueue(props.maxConcurrency);
let observer: IntersectionObserver | null = null;
let lifecycleGeneration = 0;

interface ClassifiedItem {
  item: InlineFileGalleryItem;
  kind: InlineFileKind;
  badge: ReturnType<typeof fileFormatBadge>;
  sizeText: string;
  previewable: boolean;
}

const classifiedItems = computed<ClassifiedItem[]>(() =>
  props.items.map((item) => {
    const kind = classifyInlineFileKind(item);
    const allowed = item.canDownload !== false;
    const hasSource = Boolean(
      item.localFile ||
      item.loadPreviewBlob ||
      (kind === "docx_with_pdf" ? item.convertedPdfFileId : item.fileId)
    );
    return {
      item,
      kind,
      badge: fileFormatBadge(item.fileName, item.mimeType),
      sizeText: formatInlineFileSize(item.sizeBytes ?? item.localFile?.size),
      previewable: allowed && hasSource && kind !== "other"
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
      url: previews[entry.item.id]?.objectUrl ?? ""
    }))
    .filter((entry) => Boolean(entry.url))
);

const viewerImageUrls = computed(() =>
  readyViewerImages.value.map((entry) => entry.url)
);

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
          if (matched) {
            void ensureItemPreview(matched, lifecycleGeneration);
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
    const obs = ensureObserver();
    if (obs) {
      obs.observe(el);
    } else {
      visibleItemIds[itemId] = true;
      const matched = classifiedItems.value.find((candidate) => candidate.item.id === itemId);
      if (matched) {
        void ensureItemPreview(matched, lifecycleGeneration);
      }
    }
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

function attachLocalPreview(item: InlineFileGalleryItem) {
  if (!item.localFile) return false;
  const cached = localUrlByItemId.get(item.id);
  if (cached && cached.blob === item.localFile && previews[item.id]?.status === "ready") {
    return true;
  }
  revokePreview(item.id);
  const objectUrl = URL.createObjectURL(item.localFile);
  localUrlByItemId.set(item.id, { blob: item.localFile, url: objectUrl });
  previews[item.id] = {
    status: "ready",
    objectUrl,
    blob: item.localFile,
    error: "",
    sourceKind: "local"
  };
  return true;
}

async function fetchPrivatePreviewBlob(fileId: string): Promise<{ blob: Blob; fileName: string; mimeType?: string }> {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  if (!capability.availableActions.includes("create_private_file_download_ticket")) {
    throw new Error("当前账号无权预览该文件");
  }
  const result = await downloadPrivateFileByTicket(
    fileId,
    { downloadReason: props.previewReason, accessMode: "preview" },
    "preview-blob"
  );
  if (!result) throw new Error("读取预览内容失败");
  return result;
}

async function ensureItemPreview(entry: ClassifiedItem, generation: number) {
  const { item, kind, previewable } = entry;
  if (!previewable) return;

  // 0ms immediate local preview when user just picked/uploaded a local File
  if (item.localFile) {
    attachLocalPreview(item);
    return;
  }

  // Wait until card enters viewport (IntersectionObserver) when supported
  if (typeof IntersectionObserver !== "undefined" && !visibleItemIds[item.id]) {
    return;
  }

  const current = previews[item.id];
  if (current && (current.status === "loading" || current.status === "ready")) {
    return;
  }

  previews[item.id] = {
    status: "loading",
    objectUrl: "",
    blob: null,
    error: "",
    sourceKind: "remote"
  };

  try {
    const result = await queue.run(async () => {
      if (generation !== lifecycleGeneration) return null;
      if (item.loadPreviewBlob) {
        return item.loadPreviewBlob();
      }
      const targetFileId = kind === "docx_with_pdf" ? item.convertedPdfFileId : item.fileId;
      if (!targetFileId) return null;
      return fetchPrivatePreviewBlob(targetFileId);
    });
    if (!result || generation !== lifecycleGeneration) return;
    const objectUrl = URL.createObjectURL(result.blob);
    if (generation !== lifecycleGeneration) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    previews[item.id] = {
      status: "ready",
      objectUrl,
      blob: result.blob,
      error: "",
      sourceKind: "remote"
    };
  } catch (cause) {
    if (generation !== lifecycleGeneration) return;
    previews[item.id] = {
      status: "error",
      objectUrl: "",
      blob: null,
      error: formatUnknownApiError(cause, "预览加载失败，可重试或直接下载原件查看"),
      sourceKind: "remote"
    };
  }
}

function retryItemPreview(entry: ClassifiedItem) {
  visibleItemIds[entry.item.id] = true;
  revokePreview(entry.item.id);
  void ensureItemPreview(entry, lifecycleGeneration);
}

function syncItems() {
  const activeIds = new Set(props.items.map((item) => item.id));
  for (const existingId of Object.keys(previews)) {
    if (!activeIds.has(existingId)) {
      revokePreview(existingId);
      delete visibleItemIds[existingId];
    }
  }
  const generation = lifecycleGeneration;
  for (const entry of classifiedItems.value) {
    if (entry.item.localFile) {
      visibleItemIds[entry.item.id] = true;
      attachLocalPreview(entry.item);
    } else if (
      entry.previewable &&
      (visibleItemIds[entry.item.id] || typeof IntersectionObserver === "undefined")
    ) {
      visibleItemIds[entry.item.id] = true;
      void ensureItemPreview(entry, generation);
    }
  }
}

watch(
  () =>
    props.items
      .map(
        (item) =>
          `${item.id}:${item.fileId ?? ""}:${item.convertedPdfFileId ?? ""}:${item.canDownload !== false}:${item.localFile ? item.localFile.size : ""}:${item.uploadState ?? ""}`
      )
      .join("|"),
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
      const capability = await getPrivateFileDownloadTicketCapability(item.fileId);
      if (!capability.availableActions.includes("create_private_file_download_ticket")) {
        throw new Error("当前账号无权下载该文件");
      }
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

onBeforeUnmount(() => {
  lifecycleGeneration += 1;
  queue.clearPending();
  observer?.disconnect();
  observer = null;
  elementMap.clear();
  for (const itemId of Object.keys(previews)) {
    revokePreview(itemId);
  }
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
          v-for="entry in imageItems"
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
                  text="正在加载图片…"
                />
              </div>
            </template>
            <template v-else-if="previews[entry.item.id].status === 'error'">
              <div class="jg-inline-gallery__placeholder jg-inline-gallery__placeholder--error">
                <span>{{ previews[entry.item.id].error }}</span>
                <t-button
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
                v-if="previews[entry.item.id]?.status === 'ready' && previews[entry.item.id]?.blob"
                size="small"
                variant="text"
                @click="openItemInNewTab(entry.item.id)"
              >
                新标签页查看
              </t-button>
              <t-button
                v-if="entry.item.canDownload !== false && (entry.item.fileId || entry.item.onDownload || entry.item.localFile)"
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
              <t-popconfirm
                v-if="entry.item.canRemove"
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
            </div>
          </div>
        </article>
      </div>

      <!-- 2. PDF / DOCX(已转PDF) / 其他格式卡片区 -->
      <div
        v-if="nonImageItems.length"
        class="jg-inline-gallery__doc-list"
      >
        <article
          v-for="entry in nonImageItems"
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
                  v-if="entry.kind === 'docx_with_pdf'"
                  size="small"
                  variant="light"
                  theme="success"
                >
                  已转 PDF 内联阅读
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
                v-else-if="entry.item.canDownload === false && entry.item.disabledReason"
                class="jg-inline-gallery__disabled-text"
              >
                {{ entry.item.disabledReason }}
              </p>
            </div>

            <div class="jg-inline-gallery__actions">
              <t-button
                v-if="entry.item.canDownload !== false && (entry.item.fileId || entry.item.onDownload || entry.item.localFile)"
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
                {{ entry.kind === "docx_with_pdf" ? "下载原版 Word (.docx)" : "一键下载" }}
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
              <t-popconfirm
                v-if="entry.item.canRemove"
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
            </div>
          </header>

          <!-- PDF / DOCX(已转PDF) 内联渲染区 -->
          <div
            v-if="entry.kind === 'pdf' || entry.kind === 'docx_with_pdf'"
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
                text="正在加载 PDF 原件…"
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
              <div class="jg-inline-gallery__actions">
                <t-button
                  size="small"
                  variant="outline"
                  @click="retryItemPreview(entry)"
                >
                  重新加载预览
                </t-button>
                <t-button
                  v-if="entry.item.canDownload !== false"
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

    <t-image-viewer
      v-if="viewerImageUrls.length"
      v-model:visible="viewerVisible"
      v-model:index="viewerIndex"
      :images="viewerImageUrls"
      close-on-esc-keydown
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

.jg-inline-gallery__disabled-text {
  margin: 0;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
}

@media (max-width: 720px) {
  .jg-inline-gallery__actions :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
