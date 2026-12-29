<template>
  <section
    class="attachments"
    :aria-label="label"
  >
    <div
      v-if="!readonly"
      ref="uploadZoneRef"
      class="upload-zone"
      :class="{ 'drag-over': dragging }"
      :tabindex="disabled ? -1 : 0"
      @dragover.prevent="dragging = !disabled"
      @dragleave="dragging = false"
      @drop.prevent="dropFiles"
      @mouseenter="handlePointerEnter"
      @mouseleave="handlePointerLeave"
      @focusin="handleFocusIn"
      @focusout="handleFocusOut"
    >
      <t-button
        size="small"
        theme="primary"
        variant="outline"
        :disabled="disabled"
        @click="picker?.click()"
      >
        {{ label }}
      </t-button>
      <span>{{ allowExcel ? "或拖入 / 粘贴多份 PDF、Excel（.xls / .xlsx）、JPG、PNG 附件（WPS 的 .et 请先另存为 .xlsx 或 .xls）" : "或拖入 / 粘贴多份 PDF、JPG、PNG 附件" }}</span>
      <!-- ui-rules-ignore: native-file-input -->
      <input
        ref="picker"
        type="file"
        :accept="allowExcel ? '.pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx' : '.pdf,.jpg,.jpeg,.png,.webp'"
        multiple
        hidden
        @change="selectFiles"
      >
    </div>
    <ul
      v-if="items.length"
      class="file-list"
    >
      <li
        v-for="file in items"
        :key="file.id"
      >
        <img
          v-if="thumbnails[file.id]"
          :src="thumbnails[file.id]"
          alt=""
        >
        <span
          v-else
          class="file-mark"
        >{{ fileMark(file) }}</span>
        <div class="file-info">
          <strong>{{ file.originalName }}</strong>
          <span>{{ sizeText(file.sizeBytes) }}<template v-if="file.local"> · 待上传</template></span>
        </div>
        <t-button
          size="small"
          variant="text"
          :aria-label="`预览 ${file.originalName}`"
          @click="preview(file)"
        >
          预览
        </t-button>
        <t-button
          v-if="isExcelFile(file)"
          size="small"
          variant="text"
          :loading="downloadingFileId === file.id"
          :aria-label="`下载 ${file.originalName}`"
          @click="downloadFile(file)"
        >
          下载
        </t-button>
        <t-button
          v-if="!readonly"
          size="small"
          variant="text"
          theme="danger"
          :disabled="disabled"
          :aria-label="`删除 ${file.originalName}`"
          @click="$emit('remove', file.id)"
        >
          删除
        </t-button>
      </li>
    </ul>
    <p
      v-else-if="readonly"
      class="file-info"
    >
      {{ emptyText ?? "暂无资质与参考附件" }}
    </p>
    <t-dialog
      attach="body"
      :z-index="2550"
      :visible="Boolean(current)"
      :header="current?.originalName"
      :footer="false"
      width="min(960px, 94vw)"
      @close="closePreview"
    >
      <t-alert
        v-if="previewError"
        theme="error"
        :message="previewError"
      >
        <template
          v-if="current && isExcelFile(current)"
          #operation
        >
          <t-button
            size="small"
            variant="outline"
            theme="primary"
            :loading="downloadingFileId === current.id"
            @click="downloadCurrent"
          >
            下载原版 Excel
          </t-button>
        </template>
      </t-alert>
      <t-loading
        v-else-if="!previewUrl"
        :delay="200"
        text="正在读取附件"
      />
      <div
        v-else-if="previewImage"
        class="preview-body"
      >
        <div class="preview-toolbar">
          <t-button
            size="small"
            variant="outline"
            :disabled="!previewBlob"
            @click="openCurrentInNewTab"
          >
            新标签页打开
          </t-button>
          <t-button
            size="small"
            variant="outline"
            theme="primary"
            :disabled="!previewBlob"
            @click="downloadCurrent"
          >
            下载原件
          </t-button>
        </div>
        <img
          class="preview-image"
          :src="previewUrl"
          :alt="current?.originalName"
        >
      </div>
      <ContinuousPdfPreview
        v-else
        :url="previewUrl"
        :blob="previewBlob"
        :context-label="current?.originalName || 'PDF 附件'"
        allow-download
        :download-label="current && isExcelFile(current) ? '下载原版 Excel' : '下载原件'"
        @download="downloadCurrent"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { saveBlob } from "../../../api/core-flow-read.api";
import { fetchSimpleContractFileBlob, type SimpleContractFile } from "../../../api/simple-contract-workbench.api";
import { formatUnknownApiError } from "../../../api/error-message";
import ContinuousPdfPreview from "../../../components/files/ContinuousPdfPreview.vue";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import { registerPasteUploader, type PasteUploaderHandle } from "../../../lib/file-paste-router";
import { openBlobInNewTab } from "../../../lib/new-tab-navigation";

let attachmentZoneSeq = 0;

type PendingFile = { id: string; file: File };
type Item = Pick<SimpleContractFile, "id" | "originalName" | "mimeType" | "sizeBytes"> & { local?: File };

const props = defineProps<{
  versionId: string;
  label: string;
  files: SimpleContractFile[];
  pending?: PendingFile[];
  disabled?: boolean;
  readonly?: boolean;
  allowExcel?: boolean;
  fetchBlob?: (fileId: string, download?: boolean) => Promise<Blob>;
  emptyText?: string;
}>();
const emit = defineEmits<{ upload: [files: File[]]; remove: [id: string] }>();
const picker = ref<HTMLInputElement>();
const uploadZoneRef = ref<HTMLElement | null>(null);
const pasteInstanceId = `simple-contract-attachments-${++attachmentZoneSeq}`;
let pasteHandle: PasteUploaderHandle | null = null;
const dragging = ref(false);
const current = ref<Item>();
const previewError = ref("");
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
const previewImage = ref(false);
const downloadingFileId = ref("");
const thumbnails = ref<Record<string, string>>({});
const items = computed<Item[]>(() => [
  ...props.files,
  ...(props.pending ?? []).map(({ id, file }) => ({
    id, originalName: file.name, mimeType: file.type, sizeBytes: file.size, local: file
  }))
]);

watch(items, (files, _, onCleanup) => {
  let cancelled = false;
  const urls: string[] = [];
  thumbnails.value = {};
  onCleanup(() => { cancelled = true; urls.forEach(url => URL.revokeObjectURL(url)); });
  for (const file of files.filter(item => item.mimeType?.startsWith("image/"))) {
    const promise = file.local
      ? Promise.resolve(file.local)
      : (props.fetchBlob ? props.fetchBlob(file.id) : fetchSimpleContractFileBlob(props.versionId, file.id));
    void promise.then(blob => {
      if (cancelled) return;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      thumbnails.value[file.id] = url;
    }).catch(() => {
      // The filename and explicit preview remain usable if a thumbnail cannot load.
    });
  }
}, { immediate: true });

function selectFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) emit("upload", Array.from(input.files));
  input.value = "";
}

function dropFiles(event: DragEvent) {
  dragging.value = false;
  if (!props.disabled && event.dataTransfer?.files.length) emit("upload", Array.from(event.dataTransfer.files));
}

function handlePointerEnter() {
  pasteHandle?.setHovered(true);
}

function handlePointerLeave() {
  pasteHandle?.setHovered(false);
}

function handleFocusIn() {
  pasteHandle?.setFocused(true);
}

function handleFocusOut(event: FocusEvent) {
  const related = event.relatedTarget as Node | null;
  if (related && uploadZoneRef.value?.contains(related)) return;
  pasteHandle?.setFocused(false);
}

function syncPasteRegistration() {
  pasteHandle?.unregister();
  pasteHandle = null;
  if (props.readonly || props.disabled) return;
  pasteHandle = registerPasteUploader({
    id: pasteInstanceId,
    element: () => uploadZoneRef.value,
    isActive: () => !props.readonly && !props.disabled,
    onFiles: (pastedFiles) => {
      if (!props.readonly && !props.disabled && pastedFiles.length) {
        emit("upload", pastedFiles);
      }
    }
  });
}

onMounted(syncPasteRegistration);
watch(() => [props.readonly, props.disabled], syncPasteRegistration);

function isExcelFile(file: Pick<Item, "originalName" | "mimeType">) {
  return /\.xlsx?$/iu.test(file.originalName) ||
    /^application\/(vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)$/iu.test(file.mimeType || "");
}

function fileMark(file: Pick<Item, "originalName" | "mimeType">) {
  if (/\.pdf$/iu.test(file.originalName) || file.mimeType === "application/pdf") return "PDF";
  if (/\.xlsx$/iu.test(file.originalName) || file.mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "XLSX";
  if (/\.xls$/iu.test(file.originalName) || file.mimeType === "application/vnd.ms-excel") return "XLS";
  return "图片";
}

function sizeText(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function preview(file: Item) {
  closePreview();
  current.value = file;
  try {
    if (file.local && isExcelFile(file)) {
      previewError.value = "Excel 表格请先点击「保存草稿」后再在线预览，或直接下载原版 Excel 查看";
      return;
    }
    const blob = file.local
      ?? await (props.fetchBlob ? props.fetchBlob(file.id) : fetchSimpleContractFileBlob(props.versionId, file.id));
    if (current.value?.id !== file.id) return;
    const normalizedType = blob.type.split(";", 1)[0].trim().toLowerCase();
    const fallbackMime = /\.pdf$/iu.test(file.originalName)
      ? "application/pdf"
      : /\.png$/iu.test(file.originalName)
        ? "image/png"
        : /\.webp$/iu.test(file.originalName)
          ? "image/webp"
          : /\.gif$/iu.test(file.originalName)
            ? "image/gif"
            : /\.jpe?g$/iu.test(file.originalName)
              ? "image/jpeg"
              : "";
    const effectiveType =
      normalizedType === "application/octet-stream" || !normalizedType
        ? (file.mimeType?.split(";", 1)[0].trim().toLowerCase() || fallbackMime)
        : normalizedType;
    const finalType =
      effectiveType === "application/octet-stream" || !effectiveType
        ? fallbackMime
        : effectiveType;
    previewImage.value = /^image\/(jpeg|png|webp|gif)$/iu.test(finalType);
    if (!previewImage.value && finalType !== "application/pdf") throw new Error("附件格式不支持预览");
    const resolvedBlob = normalizedType === finalType ? blob : new Blob([blob], { type: finalType });
    previewBlob.value = resolvedBlob;
    previewUrl.value = URL.createObjectURL(resolvedBlob);
  } catch (failure) {
    if (current.value?.id === file.id) previewError.value = formatUnknownApiError(failure, "读取附件失败");
  }
}

async function downloadFile(file: Item) {
  if (downloadingFileId.value) return;
  if (file.local) {
    saveBlob(file.local, file.originalName || "附件原件");
    toastSuccess("文件已开始下载");
    return;
  }
  downloadingFileId.value = file.id;
  try {
    const blob = props.fetchBlob
      ? await props.fetchBlob(file.id, true)
      : await fetchSimpleContractFileBlob(props.versionId, file.id, true);
    saveBlob(blob, file.originalName || "附件原件");
    toastSuccess("文件已开始下载");
  } catch (failure) {
    toastError(formatUnknownApiError(failure, "下载附件失败"));
  } finally {
    downloadingFileId.value = "";
  }
}

async function downloadCurrent() {
  if (!current.value) return;
  if (isExcelFile(current.value)) {
    await downloadFile(current.value);
    return;
  }
  if (!previewBlob.value) return;
  saveBlob(previewBlob.value, current.value.originalName || "附件原件");
  toastSuccess("文件已开始下载");
}

function openCurrentInNewTab() {
  if (!previewBlob.value) return;
  openBlobInNewTab(previewBlob.value);
}

function closePreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  current.value = undefined;
  previewBlob.value = null;
  previewUrl.value = "";
  previewError.value = "";
}

onBeforeUnmount(() => {
  pasteHandle?.unregister();
  pasteHandle = null;
  closePreview();
});
</script>

<style scoped>
.attachments { display: grid; gap: var(--jg-space-md); min-width: 0; }
.upload-zone { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); padding: var(--jg-space-lg);
  border: 1px dashed var(--jg-color-border-strong); border-radius: var(--jg-radius-panel);
  color: var(--jg-color-text-secondary); background: var(--jg-color-bg-subtle); }
.drag-over { border-color: var(--jg-color-brand); background: var(--jg-color-bg-brand-soft); }
.file-list { list-style: none; padding: 0; margin: 0; display: grid; gap: var(--jg-space-xs); }
.file-list li { display: flex; align-items: center; gap: var(--jg-space-sm); padding-block: var(--jg-space-xs);
  border-bottom: 1px solid var(--jg-color-border); }
.file-list img, .file-mark { width: var(--jg-layout-table-row-height); height: var(--jg-layout-table-row-height);
  flex: none; object-fit: cover; border-radius: var(--jg-radius-control); }
.file-mark { display: grid; place-items: center; background: var(--jg-color-bg-brand-soft); color: var(--jg-color-brand); }
.file-info { flex: 1; min-width: 0; display: grid; gap: var(--jg-space-xs); color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta); overflow-wrap: anywhere; }
.preview-body { display: grid; gap: var(--jg-space-sm); }
.preview-toolbar { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--jg-space-xs); }
.preview-image { display: block; max-width: 100%; max-height: 70vh; margin-inline: auto; }
@media (max-width: 767px) {
  .file-list li {
    flex-wrap: wrap;
    align-items: flex-start;
    row-gap: var(--jg-space-xs);
  }

  .file-info {
    flex: 1 1 calc(100% - var(--jg-layout-table-row-height) - var(--jg-space-sm));
    min-width: 0;
  }
}
</style>
