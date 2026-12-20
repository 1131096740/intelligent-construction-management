<template>
  <section
    class="attachments"
    :aria-label="label"
  >
    <div
      v-if="!readonly"
      class="upload-zone"
      :class="{ 'drag-over': dragging }"
      @dragover.prevent="dragging = !disabled"
      @dragleave="dragging = false"
      @drop.prevent="dropFiles"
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
      <span>或拖入多份 PDF、JPG、PNG 附件</span>
      <!-- ui-rules-ignore: native-file-input -->
      <input
        ref="picker"
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp"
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
        >{{ /\.pdf$/iu.test(file.originalName) ? "PDF" : "图片" }}</span>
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
        <t-popconfirm
          v-if="!readonly"
          content="确定删除该附件吗？"
          confirm-btn="确认删除"
          cancel-btn="取消"
          theme="danger"
          @confirm="$emit('remove', file.id)"
        >
          <t-button
            size="small"
            variant="text"
            theme="danger"
            :disabled="disabled"
            :aria-label="`删除 ${file.originalName}`"
          >
            删除
          </t-button>
        </t-popconfirm>
      </li>
    </ul>
    <p
      v-else-if="readonly"
      class="file-info"
    >
      {{ emptyText ?? "暂无资质与参考附件" }}
    </p>
    <t-dialog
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
      />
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
        download-label="下载原件"
        @download="downloadCurrent"
      />
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { saveBlob } from "../../../api/core-flow-read.api";
import { fetchSimpleContractFileBlob, type SimpleContractFile } from "../../../api/simple-contract-workbench.api";
import { formatUnknownApiError } from "../../../api/error-message";
import ContinuousPdfPreview from "../../../components/files/ContinuousPdfPreview.vue";
import { toastSuccess } from "../../../lib/feedback-toast";
import { openBlobInNewTab } from "../../../lib/new-tab-navigation";

type PendingFile = { id: string; file: File };
type Item = Pick<SimpleContractFile, "id" | "originalName" | "mimeType" | "sizeBytes"> & { local?: File };

const props = defineProps<{
  versionId: string;
  label: string;
  files: SimpleContractFile[];
  pending?: PendingFile[];
  disabled?: boolean;
  readonly?: boolean;
  fetchBlob?: (fileId: string) => Promise<Blob>;
  emptyText?: string;
}>();
const emit = defineEmits<{ upload: [files: File[]]; remove: [id: string] }>();
const picker = ref<HTMLInputElement>();
const dragging = ref(false);
const current = ref<Item>();
const previewError = ref("");
const previewUrl = ref("");
const previewBlob = ref<Blob | null>(null);
const previewImage = ref(false);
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

function sizeText(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function preview(file: Item) {
  closePreview();
  current.value = file;
  try {
    const blob = file.local
      ?? await (props.fetchBlob ? props.fetchBlob(file.id) : fetchSimpleContractFileBlob(props.versionId, file.id));
    if (current.value?.id !== file.id) return;
    previewImage.value = /^image\/(jpeg|png|webp)$/iu.test(blob.type);
    if (!previewImage.value && blob.type !== "application/pdf") throw new Error("附件格式不支持预览");
    previewBlob.value = blob;
    previewUrl.value = URL.createObjectURL(blob);
  } catch (failure) {
    if (current.value?.id === file.id) previewError.value = formatUnknownApiError(failure, "读取附件失败");
  }
}

function downloadCurrent() {
  if (!previewBlob.value || !current.value) return;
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

onBeforeUnmount(closePreview);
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
</style>
