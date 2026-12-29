<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  downloadPrivateFileByTicket,
  getPrivateFileDownloadTicketCapability,
  type CreatePrivateFileDownloadTicketPayload
} from "../../../api/core-flow-read.api";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { openBlobInNewTab } from "../../../lib/new-tab-navigation";

const ContinuousPdfPreview = defineAsyncComponent(
  () => import("../../../components/files/ContinuousPdfPreview.vue")
);
const LayoutPdfPreview = defineAsyncComponent(
  () => import("../../../components/files/LayoutPdfPreview.vue")
);
import {
  createBoundedConcurrencyQueue,
  fileFormatBadge,
  isOfficeDocumentFile,
  isPdfFile,
  isSafeInlineImage,
  resolveInlineDownloadLabel
} from "../../../lib/inline-file-gallery";

type AttachmentItem = ExpenseClaimDetailReadModel["attachments"][number];

interface PreviewEntry {
  status: "idle" | "loading" | "ready" | "error";
  objectUrl: string;
  blob: Blob | null;
  error: string;
}

const props = withDefaults(defineProps<{
  attachments: AttachmentItem[];
  canRemoveDraft?: boolean;
  removableAttachmentIds?: readonly string[];
  busy?: boolean;
  emptyMessage?: string;
  previewReason?: string;
}>(), {
  canRemoveDraft: false,
  removableAttachmentIds: () => [],
  busy: false,
  emptyMessage: "暂未上传附件凭证。",
  previewReason: "费用附件查看"
});

function canRemoveAttachment(item: AttachmentItem): boolean {
  if (props.canRemoveDraft) return true;
  return props.removableAttachmentIds.includes(item.id);
}

const emit = defineEmits<{
  remove: [attachmentId: string];
}>();

const previews = reactive<Record<string, PreviewEntry>>({});
const collapsedIds = reactive<Record<string, boolean>>({});
const downloadingId = ref("");
const downloadError = ref("");
const fullscreenId = ref("");
const fullscreenZoom = ref(100);
const fullscreenRotation = ref(0);
const previewQueue = createBoundedConcurrencyQueue(3);
let loadGeneration = 0;

const activeAttachments = computed(() =>
  props.attachments.filter((item) => !item.removedAt)
);
const removedAttachments = computed(() =>
  props.attachments.filter((item) => Boolean(item.removedAt))
);

const previewableIds = computed(() =>
  activeAttachments.value
    .filter((item) => isInlinePreviewable(item))
    .map((item) => item.id)
);

const fullscreenAttachment = computed(() =>
  activeAttachments.value.find((item) => item.id === fullscreenId.value) ?? null
);
const fullscreenVisible = computed({
  get: () => Boolean(fullscreenAttachment.value),
  set: (value: boolean) => {
    if (!value) closeFullscreen();
  }
});
const fullscreenIndex = computed(() =>
  fullscreenAttachment.value ? previewableIds.value.indexOf(fullscreenAttachment.value.id) : -1
);
const fullscreenPreview = computed(() =>
  fullscreenAttachment.value ? previews[fullscreenAttachment.value.fileId] : undefined
);

function isImageAttachment(item: AttachmentItem) {
  return isSafeInlineImage(item.fileName, item.mimeType);
}

function isPdfAttachment(item: AttachmentItem) {
  return isPdfFile(item.fileName, item.mimeType);
}

function isOfficeAttachment(item: AttachmentItem) {
  return isOfficeDocumentFile(item.fileName, item.mimeType);
}

function isDocumentAttachment(item: AttachmentItem) {
  return isPdfAttachment(item) || isOfficeAttachment(item);
}

function isInlinePreviewable(item: AttachmentItem) {
  return item.fileStatus === "active" && (isImageAttachment(item) || isDocumentAttachment(item));
}

function attachmentFormatBadge(item: AttachmentItem) {
  return fileFormatBadge(item.fileName, item.mimeType);
}

function attachmentDownloadLabel(item: AttachmentItem) {
  return resolveInlineDownloadLabel(item.fileName, item.mimeType);
}

function isDocCollapsed(attachmentId: string): boolean {
  return Boolean(collapsedIds[attachmentId]);
}

function toggleDocCollapsed(item: AttachmentItem) {
  const nextCollapsed = !collapsedIds[item.id];
  collapsedIds[item.id] = nextCollapsed;
  if (!nextCollapsed && isInlinePreviewable(item) && previews[item.fileId]?.status !== "ready") {
    void loadPreviewForItem(item, loadGeneration);
  }
}

function categoryLabel(category: AttachmentItem["category"]) {
  if (category === "invoice") return "发票";
  if (category === "receipt_or_other") return "收据或其他凭证";
  return "其他说明";
}

function stageLabel(item: AttachmentItem) {
  if (item.removedAt) return "已从草稿移除";
  if (item.stage === "approval_frozen") return "提交时已存档（不可改）";
  if (item.stage === "post_submit_append") return "后续追加资料";
  return "草稿附件";
}

function formatBytes(sizeBytes: number) {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value: string) {
  return formatBeijingDateTime(value, { seconds: false, emptyText: "未记录" });
}

function revokePreview(fileId: string) {
  const existing = previews[fileId];
  if (existing?.objectUrl) {
    URL.revokeObjectURL(existing.objectUrl);
  }
  delete previews[fileId];
}

async function readExpenseAttachmentWithCapability(
  fileId: string,
  body: CreatePrivateFileDownloadTicketPayload,
  delivery?: "preview-blob"
) {
  const capability = await getPrivateFileDownloadTicketCapability(fileId);
  const operationAllowed = capability.availableActions.includes(
    "create_private_file_download_ticket"
  );
  if (!operationAllowed) throw new Error("当前账号无权查看该费用附件");
  return downloadPrivateFileByTicket(fileId, body, delivery);
}

async function loadPreviewForItem(item: AttachmentItem, generation: number) {
  if (!isInlinePreviewable(item)) return;
  const current = previews[item.fileId];
  if (current && (current.status === "loading" || current.status === "ready")) return;

  previews[item.fileId] = { status: "loading", objectUrl: "", blob: null, error: "" };
  try {
    const result = await previewQueue.run(async () => {
      if (generation !== loadGeneration) return null;
      return readExpenseAttachmentWithCapability(
        item.fileId,
        { downloadReason: props.previewReason, accessMode: "preview" },
        "preview-blob"
      );
    });
    if (generation !== loadGeneration) return;
    if (!result) throw new Error("读取附件内容失败");
    const objectUrl = URL.createObjectURL(result.blob);
    if (generation !== loadGeneration) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    previews[item.fileId] = {
      status: "ready",
      objectUrl,
      blob: result.blob,
      error: ""
    };
  } catch (failure) {
    if (generation !== loadGeneration) return;
    previews[item.fileId] = {
      status: "error",
      objectUrl: "",
      blob: null,
      error: formatUnknownApiError(failure, "附件加载失败，请点击重试或下载原件查看")
    };
  }
}

function retryPreview(item: AttachmentItem) {
  revokePreview(item.fileId);
  void loadPreviewForItem(item, loadGeneration);
}

function syncPreviews() {
  const activeFileIds = new Set(activeAttachments.value.map((item) => item.fileId));
  const activeAttachmentIds = new Set(activeAttachments.value.map((item) => item.id));
  for (const fileId of Object.keys(previews)) {
    if (!activeFileIds.has(fileId)) {
      revokePreview(fileId);
    }
  }
  for (const attachmentId of Object.keys(collapsedIds)) {
    if (!activeAttachmentIds.has(attachmentId)) {
      delete collapsedIds[attachmentId];
    }
  }
  const generation = loadGeneration;
  for (const item of activeAttachments.value) {
    if (isInlinePreviewable(item) && !previews[item.fileId]) {
      void loadPreviewForItem(item, generation);
    }
  }
}

watch(
  () => activeAttachments.value.map((item) => `${item.id}:${item.fileId}:${item.fileStatus}`).join("|"),
  () => {
    syncPreviews();
    if (fullscreenId.value && !activeAttachments.value.some((item) => item.id === fullscreenId.value)) {
      closeFullscreen();
    }
  },
  { immediate: true }
);

async function handleDownload(item: AttachmentItem) {
  if (downloadingId.value) return;
  downloadingId.value = item.id;
  downloadError.value = "";
  try {
    await readExpenseAttachmentWithCapability(item.fileId, {
      downloadReason: props.previewReason,
      accessMode: "download"
    });
  } catch (failure) {
    downloadError.value = formatUnknownApiError(failure, "下载附件失败，请稍后重试");
  } finally {
    downloadingId.value = "";
  }
}

function openFullscreen(attachmentId: string) {
  fullscreenId.value = attachmentId;
  fullscreenZoom.value = 100;
  fullscreenRotation.value = 0;
  const target = activeAttachments.value.find((item) => item.id === attachmentId);
  if (target && isInlinePreviewable(target) && previews[target.fileId]?.status !== "ready") {
    void loadPreviewForItem(target, loadGeneration);
  }
}

function closeFullscreen() {
  fullscreenId.value = "";
  fullscreenZoom.value = 100;
  fullscreenRotation.value = 0;
}

function stepFullscreen(delta: -1 | 1) {
  if (previewableIds.value.length <= 1 || fullscreenIndex.value < 0) return;
  const nextIndex = (fullscreenIndex.value + delta + previewableIds.value.length) % previewableIds.value.length;
  openFullscreen(previewableIds.value[nextIndex]);
}

function adjustZoom(delta: number) {
  fullscreenZoom.value = Math.min(300, Math.max(50, fullscreenZoom.value + delta));
}

function resetTransform() {
  fullscreenZoom.value = 100;
  fullscreenRotation.value = 0;
}

function openFullscreenInNewTab() {
  if (fullscreenPreview.value?.status !== "ready" || !fullscreenPreview.value.blob) return;
  openBlobInNewTab(fullscreenPreview.value.blob);
}

function rotateImage() {
  fullscreenRotation.value = (fullscreenRotation.value + 90) % 360;
}

function handleKeydown(event: KeyboardEvent) {
  if (!fullscreenVisible.value) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    stepFullscreen(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    stepFullscreen(1);
  } else if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    adjustZoom(25);
  } else if (event.key === "-") {
    event.preventDefault();
    adjustZoom(-25);
  }
}

onMounted(() => {
  window.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  loadGeneration += 1;
  previewQueue.clearPending();
  window.removeEventListener("keydown", handleKeydown);
  for (const fileId of Object.keys(previews)) {
    revokePreview(fileId);
  }
});
</script>

<template>
  <section
    class="expense-gallery"
    aria-label="费用附件直显画廊"
  >
    <t-alert
      v-if="downloadError"
      theme="error"
      :message="downloadError"
      close
      @close="downloadError = ''"
    />

    <t-alert
      v-if="!activeAttachments.length"
      theme="warning"
      :message="emptyMessage"
    />

    <div
      v-else
      class="expense-gallery__list"
    >
      <article
        v-for="(item, index) in activeAttachments"
        :key="item.id"
        class="expense-gallery__card"
      >
        <header class="expense-gallery__card-header">
          <div class="expense-gallery__meta">
            <div class="expense-gallery__title-row">
              <strong class="expense-gallery__file-name">
                附件 {{ index + 1 }}：{{ item.fileName }}
              </strong>
              <t-tag
                size="small"
                variant="light"
                :theme="attachmentFormatBadge(item).theme"
              >
                {{ attachmentFormatBadge(item).label }}
              </t-tag>
              <t-tag
                v-if="item.fileStatus === 'active' && isOfficeAttachment(item)"
                size="small"
                variant="light"
                :theme="previews[item.fileId]?.status === 'ready' ? 'success' : 'primary'"
              >
                {{ previews[item.fileId]?.status === "ready" ? "已转 PDF 内联阅读" : "在线文档预览" }}
              </t-tag>
              <t-tag
                size="small"
                variant="light"
                theme="primary"
              >
                {{ categoryLabel(item.category) }}
              </t-tag>
              <t-tag
                v-if="item.expenseCategory"
                size="small"
                variant="outline"
              >
                {{ item.expenseCategory }}
              </t-tag>
              <t-tag
                size="small"
                variant="light"
                :theme="item.stage === 'approval_frozen' ? 'success' : 'default'"
              >
                {{ stageLabel(item) }}
              </t-tag>
            </div>
            <div class="expense-gallery__submeta">
              <span>大小：{{ formatBytes(item.sizeBytes) }}</span>
              <span>上传人：{{ item.attachedByName }}</span>
              <span>上传时间：{{ formatTime(item.createdAt) }}</span>
            </div>
          </div>

          <div class="expense-gallery__actions">
            <t-button
              v-if="item.fileStatus === 'active' && isDocumentAttachment(item)"
              size="small"
              variant="outline"
              :aria-expanded="!isDocCollapsed(item.id)"
              @click="toggleDocCollapsed(item)"
            >
              {{ isDocCollapsed(item.id) ? "展开预览" : "收起预览" }}
            </t-button>
            <t-button
              v-if="isInlinePreviewable(item)"
              size="small"
              theme="primary"
              variant="outline"
              @click="openFullscreen(item.id)"
            >
              全屏查看
            </t-button>
            <t-button
              v-if="item.fileStatus === 'active'"
              size="small"
              variant="outline"
              :loading="downloadingId === item.id"
              @click="handleDownload(item)"
            >
              {{ attachmentDownloadLabel(item) }}
            </t-button>
            <t-button
              v-if="canRemoveAttachment(item)"
              size="small"
              theme="danger"
              variant="text"
              :loading="busy"
              @click="emit('remove', item.id)"
            >
              移除
            </t-button>
          </div>
        </header>

        <div
          v-if="!isDocCollapsed(item.id)"
          class="expense-gallery__viewport"
        >
          <template v-if="item.fileStatus !== 'active'">
            <t-alert
              theme="warning"
              message="该文件当前不可用，请重新上传或联系管理员核对。"
            />
          </template>
          <template v-else-if="isInlinePreviewable(item)">
            <div
              v-if="!previews[item.fileId] || previews[item.fileId].status === 'loading'"
              class="expense-gallery__loading"
            >
              <t-loading
                size="small"
                :delay="200"
                :text="isOfficeAttachment(item) ? '正在转换并加载文档预览…' : '正在加载附件高清内容...'"
              />
            </div>
            <div
              v-else-if="previews[item.fileId].status === 'error'"
              class="expense-gallery__error"
            >
              <t-alert
                theme="warning"
                :message="previews[item.fileId].error"
              />
              <div class="expense-gallery__error-actions">
                <t-button
                  size="small"
                  variant="outline"
                  @click="retryPreview(item)"
                >
                  重新加载展示
                </t-button>
                <t-button
                  size="small"
                  theme="primary"
                  variant="outline"
                  :loading="downloadingId === item.id"
                  @click="handleDownload(item)"
                >
                  下载原件查看
                </t-button>
              </div>
            </div>
            <template v-else>
              <div
                v-if="isImageAttachment(item)"
                class="expense-gallery__image-stage"
                @click="openFullscreen(item.id)"
              >
                <img
                  :src="previews[item.fileId].objectUrl"
                  :alt="item.fileName"
                  class="expense-gallery__image"
                >
              </div>
              <div
                v-else
                class="expense-gallery__pdf-stage"
              >
                <ContinuousPdfPreview
                  :url="previews[item.fileId].objectUrl"
                  :blob="previews[item.fileId].blob"
                  :context-label="item.fileName"
                />
              </div>
            </template>
          </template>
          <div
            v-else
            class="expense-gallery__non-visual"
          >
            <p>当前文件格式不支持页面内直接预览，请点击下方按钮下载原件查看。</p>
            <t-button
              size="small"
              theme="primary"
              variant="outline"
              :loading="downloadingId === item.id"
              @click="handleDownload(item)"
            >
              下载原件（{{ item.fileName }}）
            </t-button>
          </div>
        </div>
      </article>
    </div>

    <details
      v-if="removedAttachments.length"
      class="expense-gallery__removed"
    >
      <summary>已从草稿移除的历史绑定记录（{{ removedAttachments.length }} 份）</summary>
      <div class="expense-gallery__removed-list">
        <div
          v-for="item in removedAttachments"
          :key="item.id"
          class="expense-gallery__removed-row"
        >
          <span>{{ item.fileName }}</span>
          <span>{{ categoryLabel(item.category) }}</span>
          <span>上传人：{{ item.attachedByName }}</span>
          <span>已移除</span>
        </div>
      </div>
    </details>

    <t-dialog
      v-model:visible="fullscreenVisible"
      attach="body"
      :z-index="2550"
      mode="full-screen"
      :header="fullscreenAttachment ? `全屏查看：${fullscreenAttachment.fileName}` : '全屏查看附件'"
      :footer="false"
      class="expense-gallery__fullscreen-dialog"
      dialog-class-name="expense-gallery__fullscreen-viewer"
      @close="closeFullscreen"
    >
      <div
        v-if="fullscreenAttachment"
        class="expense-gallery__fullscreen"
      >
        <div class="expense-gallery__fullscreen-toolbar">
          <div class="expense-gallery__fullscreen-nav">
            <t-tag
              v-if="previewableIds.length > 1"
              size="small"
              variant="light"
              theme="primary"
            >
              第 {{ fullscreenIndex + 1 }} / {{ previewableIds.length }} 份
            </t-tag>
            <t-button
              v-if="previewableIds.length > 1"
              size="small"
              variant="outline"
              @click="stepFullscreen(-1)"
            >
              上一份
            </t-button>
            <t-button
              v-if="previewableIds.length > 1"
              size="small"
              variant="outline"
              @click="stepFullscreen(1)"
            >
              下一份
            </t-button>
          </div>

          <div class="expense-gallery__fullscreen-controls">
            <template v-if="isImageAttachment(fullscreenAttachment)">
              <t-button
                size="small"
                variant="outline"
                :disabled="fullscreenZoom <= 50"
                @click="adjustZoom(-25)"
              >
                缩小
              </t-button>
              <span class="expense-gallery__zoom-label">{{ fullscreenZoom }}%</span>
              <t-button
                size="small"
                variant="outline"
                :disabled="fullscreenZoom >= 300"
                @click="adjustZoom(25)"
              >
                放大
              </t-button>
              <t-button
                size="small"
                variant="outline"
                @click="rotateImage"
              >
                旋转 90°
              </t-button>
              <t-button
                size="small"
                variant="outline"
                @click="resetTransform"
              >
                还原
              </t-button>
            </template>
            <t-button
              v-if="fullscreenPreview?.status === 'ready' && fullscreenPreview.blob"
              size="small"
              variant="outline"
              @click="openFullscreenInNewTab"
            >
              新标签页阅读
            </t-button>
            <t-button
              size="small"
              theme="primary"
              variant="outline"
              :loading="downloadingId === fullscreenAttachment.id"
              @click="handleDownload(fullscreenAttachment)"
            >
              下载原件
            </t-button>
            <t-button
              size="small"
              theme="default"
              @click="closeFullscreen"
            >
              退出全屏
            </t-button>
          </div>
        </div>

        <div class="expense-gallery__fullscreen-body">
          <div
            v-if="!fullscreenPreview || fullscreenPreview.status === 'loading'"
            class="expense-gallery__loading"
          >
            <t-loading
              size="medium"
              :delay="200"
              :text="isOfficeAttachment(fullscreenAttachment) ? '正在转换并加载文档预览…' : '正在加载高清原件...'"
            />
          </div>
          <div
            v-else-if="fullscreenPreview.status === 'error'"
            class="expense-gallery__error"
          >
            <t-alert
              theme="warning"
              :message="fullscreenPreview.error"
            />
            <t-button
              size="small"
              variant="outline"
              @click="retryPreview(fullscreenAttachment)"
            >
              重新加载
            </t-button>
          </div>
          <div
            v-else-if="isImageAttachment(fullscreenAttachment)"
            class="expense-gallery__fullscreen-image-wrap"
          >
            <img
              :src="fullscreenPreview.objectUrl"
              :alt="fullscreenAttachment.fileName"
              class="expense-gallery__fullscreen-image"
              :style="{ transform: `scale(${fullscreenZoom / 100}) rotate(${fullscreenRotation}deg)` }"
            >
          </div>
          <div
            v-else
            class="expense-gallery__fullscreen-pdf"
          >
            <LayoutPdfPreview
              :url="fullscreenPreview.objectUrl"
              :blob="fullscreenPreview.blob"
              :context-label="fullscreenAttachment.fileName"
              allow-zoom
              full-height
            />
          </div>
        </div>
      </div>
    </t-dialog>
  </section>
</template>

<style scoped>
.expense-gallery {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.expense-gallery__list {
  display: grid;
  gap: var(--jg-space-lg);
  min-width: 0;
}

.expense-gallery__card {
  display: grid;
  gap: var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  overflow: hidden;
  min-width: 0;
}

.expense-gallery__card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-md) var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
}

.expense-gallery__card:has(.expense-gallery__viewport) .expense-gallery__card-header {
  border-bottom: 1px solid var(--jg-color-border);
}

.expense-gallery__meta {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.expense-gallery__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
}

.expense-gallery__file-name {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  overflow-wrap: anywhere;
}

.expense-gallery__submeta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs) var(--jg-space-md);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-gallery__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-gallery__viewport {
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-page);
  min-width: 0;
}

.expense-gallery__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
}

.expense-gallery__error {
  display: grid;
  gap: var(--jg-space-sm);
}

.expense-gallery__error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.expense-gallery__image-stage {
  display: flex;
  justify-content: center;
  align-items: center;
  background: var(--jg-color-bg-surface);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  padding: var(--jg-space-sm);
  cursor: zoom-in;
}

.expense-gallery__image {
  display: block;
  width: 100%;
  height: auto;
  object-fit: contain;
}

.expense-gallery__pdf-stage {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  padding: var(--jg-space-sm);
}

.expense-gallery__non-visual {
  display: grid;
  gap: var(--jg-space-sm);
  justify-items: start;
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-surface);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.expense-gallery__non-visual p {
  margin: 0;
}

.expense-gallery__removed {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-gallery__removed summary {
  cursor: pointer;
}

.expense-gallery__removed-list {
  display: grid;
  gap: var(--jg-space-xs);
  margin-top: var(--jg-space-xs);
}

.expense-gallery__removed-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

:global(.t-dialog__ctx.expense-gallery__fullscreen-dialog .t-dialog__wrap),
:global(.t-dialog__ctx.expense-gallery__fullscreen-dialog .t-dialog__position) {
  padding: 0;
}

:global(.t-dialog__ctx .t-dialog.expense-gallery__fullscreen-viewer) {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: var(--jg-visible-height, 100dvh);
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
}

:global(.t-dialog__ctx .expense-gallery__fullscreen-viewer > .t-dialog__header) {
  flex: 0 0 auto;
  padding: calc(var(--jg-space-md) + env(safe-area-inset-top, 0px)) var(--jg-space-lg) var(--jg-space-sm);
}

:global(.t-dialog__ctx .expense-gallery__fullscreen-viewer > .t-dialog__body) {
  flex: 1 1 0%;
  min-height: 0;
  max-height: none;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: var(--jg-space-sm) var(--jg-space-md) calc(var(--jg-space-md) + env(safe-area-inset-bottom, 0px));
}

.expense-gallery__fullscreen {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-height: 0;
  height: 100%;
  gap: var(--jg-space-sm);
}

.expense-gallery__fullscreen-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}

.expense-gallery__fullscreen-nav,
.expense-gallery__fullscreen-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs);
}

.expense-gallery__zoom-label {
  min-width: 44px;
  text-align: center;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}

.expense-gallery__fullscreen-body {
  flex: 1 1 0%;
  min-height: 0;
  overflow: auto;
  -webkit-overflow-scrolling: touch;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-page);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: var(--jg-space-md);
}

.expense-gallery__fullscreen-image-wrap {
  width: 100%;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

.expense-gallery__fullscreen-image {
  display: block;
  max-width: 100%;
  height: auto;
  transform-origin: top center;
}

.expense-gallery__fullscreen-pdf {
  width: 100%;
  min-width: 0;
  min-height: 100%;
  background: var(--jg-color-bg-surface);
  border-radius: var(--jg-radius-control);
  padding: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .expense-gallery__card-header {
    padding: var(--jg-space-sm) var(--jg-space-md);
  }
  .expense-gallery__viewport {
    padding: var(--jg-space-sm);
  }
  .expense-gallery__fullscreen-body {
    padding: var(--jg-space-sm);
  }
  .expense-gallery__fullscreen-toolbar {
    padding: var(--jg-space-xs) var(--jg-space-sm);
  }
}
</style>
