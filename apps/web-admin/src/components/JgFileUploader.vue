<script lang="ts">
import type { InlineFileTag, InlineFileUploadState } from "../lib/inline-file-gallery";

export interface JgUploaderFileItem {
  id: string;
  fileId?: string;
  convertedPdfFileId?: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
  localFile?: File | Blob | null;
  uploadState?: InlineFileUploadState;
  uploadProgressText?: string;
  uploadError?: string;
  /** 仅标记当前会话内刚上传的文件，供单文件替换或移除时精准清理未绑定孤儿 */
  uploadedInSession?: boolean;
  tags?: InlineFileTag[];
  metaItems?: string[];
  canDownload?: boolean;
  disabledReason?: string | null;
  canRemove?: boolean;
  loadPreviewBlob?: (
    signal?: AbortSignal
  ) => Promise<{ blob: Blob; fileName?: string; mimeType?: string }>;
  onDownload?: () => Promise<void>;
}

export interface JgFileUploadResult {
  fileId: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { formatUnknownApiError } from "../api/error-message";
import { useCompactViewport } from "../composables/useCompactViewport";
import { registerPasteUploader, type PasteUploaderHandle } from "../lib/file-paste-router";
import { formatCompressionFeedback, smartCompressFiles } from "../lib/image-compression";
import { discardUnlinkedPrivateFileWithCapability } from "../lib/unlinked-file-cleanup";
import {
  isSafeInlineImage,
  type InlineFileGalleryItem
} from "../lib/inline-file-gallery";
import { PRIVATE_FILE_UPLOAD_MAX_BYTES } from "./file-upload-policy.config";
import { formatFileSize } from "./file-upload-summary.config";
import JgImageCompressToggle from "./JgImageCompressToggle.vue";
import JgInlineFileGallery from "./JgInlineFileGallery.vue";

const IMAGE_ACCEPT_PATTERN = /image\/|\.(?:jpe?g|png|webp|gif)\b/iu;
const IMAGE_EXTENSION_SET = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

let uploaderInstanceSeq = 0;

const props = withDefaults(
  defineProps<{
    modelValue: JgUploaderFileItem[];
    /** 业务方注入的实际上传执行函数（留空时仅作本地选中预览并通过 select-files 交由父组件处理） */
    upload?: (file: File, options: { idempotencyKey: string }) => Promise<JgFileUploadResult>;
    /** 形态：dropzone（独立拖拽上传区）或 compact（紧凑单行条，用于窄抽屉/表格行内） */
    variant?: "dropzone" | "compact";
    /** 允许的文件扩展名或 MIME，如 ".pdf,.jpg,.jpeg,.png,.webp" */
    accept?: string;
    /** 单文件大小上限（字节，默认与后端 100MB 一致） */
    maxBytes?: number;
    /** 是否允许多选 */
    multiple?: boolean;
    /** 最大文件数量；单文件模式默认 1 */
    max?: number;
    /** 禁用态 */
    disabled?: boolean;
    /** 禁用原因（有值时自动禁用并展示说明） */
    disabledReason?: string;
    /** 是否启用图片自动压缩（默认 true） */
    compressImages?: boolean;
    /** 是否启用智能 Ctrl+V / Cmd+V 粘贴上传（默认 true） */
    enablePaste?: boolean;
    /** 移动端是否显示后置摄像头拍照上传入口（默认 true） */
    enableMobileCamera?: boolean;
    /** 兼容存量自动化测试的移动端相机 input testid */
    cameraInputTestId?: string;
    /** 兼容存量自动化测试的移动端相机按钮 testid */
    cameraButtonTestId?: string;
    /** 自定义业务校验器（兼容空 MIME 扩展名回退等规则，返回中文错误提示或 null） */
    validateFile?: (file: File) => string | null;
    /** 是否显示附件排序按钮（上移/下移） */
    sortable?: boolean;
    /** 点击移除或单文件替换时是否后台静默清理未绑定私有文件（默认 true） */
    cleanupUnlinkedOnRemove?: boolean;
    /** 是否在上传区下方展示缩略图/文档预览画廊（默认 true） */
    showGallery?: boolean;
    /** 图片预览布局 */
    imageLayout?: "grid" | "stacked";
    /** PDF / 文档预览交互模式（默认弹窗预览，避免表单内联占高） */
    pdfPreviewMode?: "inline" | "dialog";
    /** 区域标题/主引导文案 */
    label?: string;
    /** 辅助格式或大小提示 */
    hint?: string;
    /** 自定义选择按钮文案 */
    selectButtonText?: string;
    /** 写入审计日志的默认在线预览上下文原因 */
    previewReason?: string;
    /** 写入审计日志的默认下载上下文原因 */
    downloadReason?: string;
    /** 单文件模式下再次拖入/选入/粘贴是否直接替换已有文件（默认 true） */
    allowReplace?: boolean;
    /** 延迟上传模式：仅选中并做 0ms 本地预览，不触发 upload（用于导入解析等场景） */
    deferUpload?: boolean;
    /** 外部上传忙碌态（用于由父组件接管上传队列时联动按钮加载态） */
    loading?: boolean;
  }>(),
  {
    upload: undefined,
    variant: "dropzone",
    accept: "",
    maxBytes: PRIVATE_FILE_UPLOAD_MAX_BYTES,
    multiple: false,
    max: undefined,
    disabled: false,
    disabledReason: "",
    compressImages: true,
    enablePaste: true,
    enableMobileCamera: true,
    cameraInputTestId: "",
    cameraButtonTestId: "",
    validateFile: undefined,
    sortable: false,
    cleanupUnlinkedOnRemove: true,
    showGallery: true,
    imageLayout: "grid",
    pdfPreviewMode: "dialog",
    label: "",
    hint: "",
    selectButtonText: "",
    previewReason: "单据附件在线预览",
    downloadReason: "单据附件下载",
    allowReplace: true,
    deferUpload: false,
    loading: false
  }
);

const emit = defineEmits<{
  "update:modelValue": [items: JgUploaderFileItem[]];
  uploaded: [item: JgUploaderFileItem];
  remove: [item: JgUploaderFileItem];
  error: [message: string];
  move: [itemId: string, delta: -1 | 1];
  "select-files": [files: File[]];
}>();

const instanceId = `jg-file-uploader-${++uploaderInstanceSeq}`;
const isCompactViewport = useCompactViewport();
const dropzoneRef = ref<HTMLElement | null>(null);
const cameraInputRef = ref<HTMLInputElement | null>(null);
const isDragOver = ref(false);
const validationError = ref("");
const compressionFeedback = ref("");
const activeUploadCount = ref(0);
let dragDepth = 0;
let itemSeq = 0;
let unmounted = false;
let pasteHandle: PasteUploaderHandle | null = null;
const removedInFlightIds = new Set<string>();

// Synchronous shadow snapshot prevents concurrent upload completions from overwriting each other
// before the parent re-renders props.modelValue.
let itemsSnapshot: JgUploaderFileItem[] = [...props.modelValue];

watch(
  () => props.modelValue,
  (next) => {
    itemsSnapshot = [...next];
  },
  { immediate: true }
);

const effectiveDisabled = computed(() => props.disabled || Boolean(props.disabledReason));
const effectiveMax = computed(() => {
  if (typeof props.max === "number" && props.max > 0) {
    return props.max;
  }
  return props.multiple ? Number.POSITIVE_INFINITY : 1;
});
const isSingleFileMode = computed(() => effectiveMax.value === 1);
const isUploading = computed(() => props.loading || activeUploadCount.value > 0);

const acceptAllowsImages = computed(() => {
  const raw = props.accept.trim();
  if (!raw) return true;
  return IMAGE_ACCEPT_PATTERN.test(raw);
});

const showMobileCameraButton = computed(
  () =>
    props.enableMobileCamera &&
    acceptAllowsImages.value &&
    (isCompactViewport.value || Boolean(props.cameraInputTestId || props.cameraButtonTestId))
);

const resolvedLabel = computed(() => {
  if (props.label) return props.label;
  if (props.variant === "compact") {
    return props.enablePaste ? "拖拽文件到此处，或粘贴截图" : "拖拽文件到此处";
  }
  return props.enablePaste
    ? "点击选择文件、拖拽文件到此处，或直接按 Ctrl+V / Cmd+V 粘贴截图"
    : "点击选择文件，或拖拽文件到此处自动上传";
});

const resolvedSelectButtonText = computed(() => {
  if (props.selectButtonText) return props.selectButtonText;
  if (isSingleFileMode.value && props.modelValue.length > 0) {
    return "替换文件";
  }
  return "选择文件";
});

const resolvedHint = computed(() => {
  if (props.hint) return props.hint;
  const parts: string[] = [];
  if (props.accept.trim()) {
    parts.push(`支持格式：${props.accept}`);
  }
  if (Number.isFinite(props.maxBytes) && props.maxBytes > 0) {
    parts.push(`单份不超过 ${formatFileSize(props.maxBytes)}`);
  }
  return parts.join(" · ");
});

const galleryItems = computed<InlineFileGalleryItem[]>(() =>
  props.modelValue.map((item) => ({
    id: item.id,
    fileId: item.fileId,
    convertedPdfFileId: item.convertedPdfFileId,
    localFile: item.localFile,
    loadPreviewBlob: item.loadPreviewBlob,
    onDownload: item.onDownload,
    fileName: item.fileName,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    uploadState: item.uploadState,
    uploadProgressText: item.uploadProgressText,
    uploadError: item.uploadError,
    tags: item.tags,
    metaItems: item.metaItems,
    canDownload: item.canDownload,
    disabledReason: item.disabledReason,
    canRemove: item.canRemove ?? !effectiveDisabled.value
  }))
);

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `jg-upload-${crypto.randomUUID()}`;
  }
  return `jg-upload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function commitItems(next: JgUploaderFileItem[]): void {
  itemsSnapshot = [...next];
  emit("update:modelValue", itemsSnapshot);
}

function triggerSilentCleanup(fileId: string | undefined): void {
  if (!props.cleanupUnlinkedOnRemove || !fileId?.trim()) return;
  void discardUnlinkedPrivateFileWithCapability(fileId.trim());
}

function normalizedExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
}

function normalizedMime(mimeType: string | null | undefined): string {
  return (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function matchesAcceptRule(file: File, accept: string): boolean {
  const tokens = accept
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return true;

  const ext = normalizedExtension(file.name);
  const mime = normalizedMime(file.type);
  const emptyOrGenericMime = !mime || mime === "application/octet-stream";

  for (const token of tokens) {
    if (token === "*" || token === "*/*") return true;
    if (token.startsWith(".")) {
      if (ext === token) {
        if (emptyOrGenericMime) return true;
        if (token === ".pdf") {
          if (mime === "application/pdf" || mime === "application/x-pdf") return true;
        } else if (IMAGE_EXTENSION_SET.has(token)) {
          if (mime.startsWith("image/")) return true;
        } else {
          return true;
        }
      }
      continue;
    }
    if (token.endsWith("/*")) {
      const prefix = token.slice(0, -1);
      if (mime.startsWith(prefix)) return true;
      if (prefix === "image/" && emptyOrGenericMime && IMAGE_EXTENSION_SET.has(ext)) {
        return true;
      }
      continue;
    }
    if (mime === token) return true;
    if (token === "application/pdf" && emptyOrGenericMime && ext === ".pdf") {
      return true;
    }
  }
  return false;
}

function validateSingleFile(file: File): string | null {
  if (props.validateFile) {
    return props.validateFile(file);
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `文件“${file.name || "未命名文件"}”内容为空，请重新选择有效文件`;
  }
  if (Number.isFinite(props.maxBytes) && props.maxBytes > 0 && file.size > props.maxBytes) {
    return `文件“${file.name || "未命名文件"}”超过大小限制（单份不超过 ${formatFileSize(props.maxBytes)}）`;
  }
  if (props.accept.trim() && !matchesAcceptRule(file, props.accept)) {
    return `文件“${file.name || "未命名文件"}”格式不支持，仅支持 ${props.accept}`;
  }
  return null;
}

function reportError(message: string): void {
  validationError.value = message;
  emit("error", message);
}

async function uploadSingleItem(itemId: string, sourceFile: File): Promise<void> {
  if (!props.upload) return;
  activeUploadCount.value += 1;
  try {
    let targetFile = sourceFile;
    if (props.compressImages) {
      const compressed = await smartCompressFiles([sourceFile]);
      if (unmounted || removedInFlightIds.has(itemId)) {
        return;
      }
      const feedback = formatCompressionFeedback(compressed);
      if (feedback) {
        compressionFeedback.value = feedback;
      }
      targetFile = compressed[0]?.file ?? sourceFile;
    }

    const result = await props.upload(targetFile, {
      idempotencyKey: createIdempotencyKey()
    });

    if (unmounted || removedInFlightIds.has(itemId)) {
      triggerSilentCleanup(result.fileId);
      removedInFlightIds.delete(itemId);
      return;
    }

    const index = itemsSnapshot.findIndex((entry) => entry.id === itemId);
    if (index < 0) {
      triggerSilentCleanup(result.fileId);
      return;
    }

    const current = itemsSnapshot[index];
    const nextItem: JgUploaderFileItem = {
      ...current,
      fileId: result.fileId,
      fileName: result.fileName || targetFile.name || current.fileName,
      mimeType: result.mimeType || targetFile.type || current.mimeType,
      sizeBytes: result.sizeBytes ?? targetFile.size,
      localFile: targetFile,
      uploadState: "uploaded",
      uploadProgressText: "",
      uploadError: "",
      uploadedInSession: true,
      canDownload: current.canDownload ?? true,
      canRemove: current.canRemove ?? !effectiveDisabled.value
    };
    const nextList = [...itemsSnapshot];
    nextList[index] = nextItem;
    commitItems(nextList);
    emit("uploaded", nextItem);
  } catch (cause) {
    if (unmounted || removedInFlightIds.has(itemId)) {
      removedInFlightIds.delete(itemId);
      return;
    }
    const message = formatUnknownApiError(cause, "文件上传失败，请点击重试");
    const index = itemsSnapshot.findIndex((entry) => entry.id === itemId);
    if (index >= 0) {
      const current = itemsSnapshot[index];
      const nextList = [...itemsSnapshot];
      nextList[index] = {
        ...current,
        uploadState: "failed",
        uploadProgressText: "",
        uploadError: message
      };
      commitItems(nextList);
    }
    reportError(message);
  } finally {
    activeUploadCount.value = Math.max(0, activeUploadCount.value - 1);
  }
}

async function ingestFiles(incoming: File[]): Promise<void> {
  if (effectiveDisabled.value || incoming.length === 0) return;

  validationError.value = "";
  const validFiles: File[] = [];
  const errors: string[] = [];

  for (const file of incoming) {
    const err = validateSingleFile(file);
    if (err) {
      errors.push(err);
    } else {
      validFiles.push(file);
    }
  }

  if (errors.length > 0) {
    reportError(errors[0]);
  }
  if (validFiles.length === 0) return;

  let filesToProcess = validFiles;
  let replacedItems: JgUploaderFileItem[] = [];

  if (isSingleFileMode.value) {
    if (!props.allowReplace && itemsSnapshot.length >= 1) {
      reportError("当前仅允许上传 1 份文件，请先移除已有文件");
      return;
    }
    filesToProcess = validFiles.slice(0, 1);
    replacedItems = [...itemsSnapshot];
  } else if (Number.isFinite(effectiveMax.value)) {
    const remaining = effectiveMax.value - itemsSnapshot.length;
    if (remaining <= 0) {
      reportError(`最多只能上传 ${effectiveMax.value} 份文件`);
      return;
    }
    if (filesToProcess.length > remaining) {
      filesToProcess = filesToProcess.slice(0, remaining);
      reportError(`最多只能上传 ${effectiveMax.value} 份文件，已自动保留前 ${remaining} 份`);
    }
  }

  emit("select-files", filesToProcess);

  const shouldUploadNow = Boolean(props.upload) && !props.deferUpload;

  // When parent manages its own upload queue & gallery (deferUpload + showGallery=false),
  // do not accumulate items in internal snapshot so subsequent batches remain unconstrained.
  if (!shouldUploadNow && !props.showGallery) {
    return;
  }

  // Clean up any replaced single-file item from the current session.
  for (const prev of replacedItems) {
    removedInFlightIds.add(prev.id);
    if (prev.fileId && prev.uploadedInSession) {
      triggerSilentCleanup(prev.fileId);
    }
  }

  const newItems: JgUploaderFileItem[] = filesToProcess.map((file) => {
    const id = `${instanceId}-item-${++itemSeq}`;
    return {
      id,
      fileName: file.name,
      mimeType: file.type || undefined,
      sizeBytes: file.size,
      localFile: file,
      uploadState: shouldUploadNow ? "uploading" : "pending",
      uploadProgressText: shouldUploadNow ? "上传中…" : "",
      uploadError: "",
      uploadedInSession: false,
      canDownload: true,
      canRemove: !effectiveDisabled.value
    };
  });

  const nextList = isSingleFileMode.value
    ? newItems
    : [...itemsSnapshot, ...newItems];
  commitItems(nextList);

  if (!shouldUploadNow) {
    return;
  }

  await Promise.all(
    newItems.map((item, idx) => uploadSingleItem(item.id, filesToProcess[idx]))
  );
}

function handleUploadChange(files: UploadFile[]): void {
  const rawFiles = files
    .map((entry) => entry.raw)
    .filter((file): file is File => file instanceof File);
  if (rawFiles.length > 0) {
    void ingestFiles(rawFiles);
  }
}

function triggerCameraInput(): void {
  if (effectiveDisabled.value) return;
  cameraInputRef.value?.click();
}

function handleCameraInputChange(event: Event): void {
  const inputEl = event.target as HTMLInputElement | null;
  const files = Array.from(inputEl?.files ?? []);
  if (inputEl) {
    inputEl.value = "";
  }
  if (files.length > 0) {
    void ingestFiles(files);
  }
}

function handleDragEnter(event: DragEvent): void {
  if (effectiveDisabled.value) return;
  event.preventDefault();
  dragDepth += 1;
  isDragOver.value = true;
}

function handleDragOver(event: DragEvent): void {
  if (effectiveDisabled.value) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
  isDragOver.value = true;
}

function handleDragLeave(event: DragEvent): void {
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    isDragOver.value = false;
  }
}

function handleDrop(event: DragEvent): void {
  event.preventDefault();
  dragDepth = 0;
  isDragOver.value = false;
  if (effectiveDisabled.value) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length > 0) {
    void ingestFiles(files);
  }
}

function handlePointerEnter(): void {
  pasteHandle?.setHovered(true);
}

function handlePointerLeave(): void {
  pasteHandle?.setHovered(false);
}

function handleFocusIn(): void {
  pasteHandle?.setFocused(true);
}

function handleFocusOut(event: FocusEvent): void {
  const related = event.relatedTarget as Node | null;
  if (related && dropzoneRef.value?.contains(related)) {
    return;
  }
  pasteHandle?.setFocused(false);
}

function handleRemove(itemId: string): void {
  const target = itemsSnapshot.find((entry) => entry.id === itemId);
  if (!target) return;
  removedInFlightIds.add(itemId);
  const nextList = itemsSnapshot.filter((entry) => entry.id !== itemId);
  commitItems(nextList);
  emit("remove", target);
  if (target.fileId && target.uploadedInSession) {
    triggerSilentCleanup(target.fileId);
  }
}

function handleRetry(itemId: string): void {
  if (effectiveDisabled.value || !props.upload) return;
  const index = itemsSnapshot.findIndex((entry) => entry.id === itemId);
  if (index < 0) return;
  const target = itemsSnapshot[index];
  if (!target.localFile) return;

  const retryFile =
    target.localFile instanceof File
      ? target.localFile
      : new File([target.localFile], target.fileName, {
          type: target.mimeType || target.localFile.type || "application/octet-stream"
        });

  const nextList = [...itemsSnapshot];
  nextList[index] = {
    ...target,
    uploadState: "uploading",
    uploadProgressText: "重试上传中…",
    uploadError: ""
  };
  commitItems(nextList);
  void uploadSingleItem(itemId, retryFile);
}

function handleMove(itemId: string, delta: -1 | 1): void {
  const currentIndex = itemsSnapshot.findIndex((entry) => entry.id === itemId);
  if (currentIndex < 0) return;
  const currentIsImage = isSafeInlineImage(
    itemsSnapshot[currentIndex].fileName,
    itemsSnapshot[currentIndex].mimeType
  );
  // Swap with the nearest neighbor in the same visual section (images vs documents)
  let swapIndex = -1;
  for (let i = currentIndex + delta; i >= 0 && i < itemsSnapshot.length; i += delta) {
    const candidateIsImage = isSafeInlineImage(
      itemsSnapshot[i].fileName,
      itemsSnapshot[i].mimeType
    );
    if (candidateIsImage === currentIsImage) {
      swapIndex = i;
      break;
    }
  }
  if (swapIndex < 0) return;
  const nextList = [...itemsSnapshot];
  const [moved] = nextList.splice(currentIndex, 1);
  nextList.splice(swapIndex, 0, moved);
  commitItems(nextList);
  emit("move", itemId, delta);
}

function syncPasteRegistration(): void {
  pasteHandle?.unregister();
  pasteHandle = null;
  if (!props.enablePaste || unmounted) return;
  pasteHandle = registerPasteUploader({
    id: instanceId,
    element: () => dropzoneRef.value,
    isActive: () => !effectiveDisabled.value && !unmounted,
    onFiles: (files) => {
      void ingestFiles(files);
    }
  });
}

watch(
  () => props.enablePaste,
  () => {
    syncPasteRegistration();
  }
);

onMounted(() => {
  syncPasteRegistration();
});

onBeforeUnmount(() => {
  unmounted = true;
  pasteHandle?.unregister();
  pasteHandle = null;
});
</script>

<template>
  <div
    ref="dropzoneRef"
    class="jg-file-uploader"
    :class="[
      `jg-file-uploader--${variant}`,
      {
        'jg-file-uploader--drag-over': isDragOver && !effectiveDisabled,
        'jg-file-uploader--disabled': effectiveDisabled
      }
    ]"
    tabindex="0"
    :aria-disabled="effectiveDisabled || undefined"
    @dragenter="handleDragEnter"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
    @pointerenter="handlePointerEnter"
    @pointerleave="handlePointerLeave"
    @focusin="handleFocusIn"
    @focusout="handleFocusOut"
  >
    <div
      v-if="$slots.toolbar"
      class="jg-file-uploader__toolbar"
    >
      <slot name="toolbar" />
    </div>

    <div class="jg-file-uploader__surface">
      <div class="jg-file-uploader__controls">
        <t-upload
          :model-value="[]"
          theme="custom"
          :auto-upload="false"
          :upload-pasted-files="false"
          :multiple="multiple"
          :accept="accept || undefined"
          :disabled="effectiveDisabled"
          @change="handleUploadChange"
        >
          <t-button
            :size="variant === 'compact' ? 'small' : 'medium'"
            theme="primary"
            variant="outline"
            :disabled="effectiveDisabled"
            :loading="isUploading"
          >
            {{ resolvedSelectButtonText }}
          </t-button>
        </t-upload>

        <t-button
          v-if="showMobileCameraButton"
          :size="variant === 'compact' ? 'small' : 'medium'"
          variant="outline"
          :disabled="effectiveDisabled"
          :data-testid="cameraButtonTestId || undefined"
          @click="triggerCameraInput"
        >
          拍照上传
        </t-button>
        <!-- ui-rules-ignore: native-file-input; 移动端调用后置摄像头拍照上传 -->
        <input
          v-if="showMobileCameraButton"
          ref="cameraInputRef"
          type="file"
          accept="image/*"
          capture="environment"
          :multiple="multiple"
          :disabled="effectiveDisabled"
          :data-testid="cameraInputTestId || undefined"
          class="jg-file-uploader__camera-input"
          @change="handleCameraInputChange"
        >
      </div>

      <div class="jg-file-uploader__copy">
        <p class="jg-file-uploader__label">
          {{ isDragOver && !effectiveDisabled ? "松开鼠标即可立即上传" : resolvedLabel }}
        </p>
        <p
          v-if="resolvedHint"
          class="jg-file-uploader__hint"
        >
          {{ resolvedHint }}
        </p>
        <p
          v-if="disabledReason"
          class="jg-file-uploader__disabled-reason"
        >
          {{ disabledReason }}
        </p>
      </div>
    </div>

    <JgImageCompressToggle
      v-if="compressionFeedback"
      :feedback="compressionFeedback"
    />

    <t-alert
      v-if="validationError"
      theme="error"
      :message="validationError"
      close
      @close="validationError = ''"
    />

    <JgInlineFileGallery
      v-if="showGallery && galleryItems.length > 0"
      :items="galleryItems"
      :image-layout="imageLayout"
      :preview-reason="previewReason"
      :download-reason="downloadReason"
      :busy="effectiveDisabled"
      :confirm-remove="false"
      :sortable="sortable"
      :pdf-preview-mode="pdfPreviewMode"
      @remove="handleRemove"
      @retry="handleRetry"
      @move="handleMove"
    />
  </div>
</template>

<style scoped>
.jg-file-uploader {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  min-width: 0;
  outline: none;
}

.jg-file-uploader__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-file-uploader__surface {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  padding: var(--jg-space-lg);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-control);
  border-radius: var(--jg-radius-panel);
  transition:
    border-color var(--jg-transition-fast),
    background-color var(--jg-transition-fast);
}

.jg-file-uploader--compact .jg-file-uploader__surface {
  padding: var(--jg-space-sm) var(--jg-space-md);
  gap: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
}

.jg-file-uploader:focus-visible .jg-file-uploader__surface {
  border-color: var(--jg-color-focus-outline);
}

.jg-file-uploader--drag-over .jg-file-uploader__surface {
  border-color: var(--jg-color-brand);
  border-style: solid;
  background: var(--jg-color-bg-brand-soft);
}

.jg-file-uploader--disabled .jg-file-uploader__surface {
  background: var(--jg-color-bg-inset);
  border-color: var(--jg-color-border);
  cursor: not-allowed;
}

.jg-file-uploader__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  flex-shrink: 0;
}

.jg-file-uploader__copy {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-file-uploader__label {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
  line-height: var(--jg-line-height-compact);
}

.jg-file-uploader--compact .jg-file-uploader__label {
  font-size: var(--jg-font-size-compact);
}

.jg-file-uploader--disabled .jg-file-uploader__label {
  color: var(--jg-color-text-disabled);
}

.jg-file-uploader__hint {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-file-uploader__disabled-reason {
  margin: 0;
  color: var(--jg-color-warning);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-file-uploader__camera-input {
  display: none;
}

@media (max-width: 767px) {
  .jg-file-uploader__surface {
    flex-direction: column;
    align-items: stretch;
    padding: var(--jg-space-md);
  }

  .jg-file-uploader__controls {
    width: 100%;
  }
}
</style>
