<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { UploadFile } from "tdesign-vue-next";
import { pendingAttachmentStore, type PendingAttachment } from "../lib/pending-attachment-store";
import { formatFileSize } from "./file-upload-summary.config";
import { formatUnknownApiError } from "../api/error-message";
import {
  formatCompressionFeedback,
  markImageBlobProcessed,
  smartCompressFiles
} from "../lib/image-compression";
import type { InlineFileGalleryItem } from "../lib/inline-file-gallery";
import JgImageCompressToggle from "./JgImageCompressToggle.vue";
import JgInlineFileGallery from "./JgInlineFileGallery.vue";

const props = defineProps<{ modelValue: UploadFile[]; owner: string; scope: string; accept: string; limitBytes: number; disabled?: boolean; runMutation: (task: () => Promise<void>) => Promise<void> }>();
const emit = defineEmits<{ "update:modelValue": [files: UploadFile[]]; busy: [busy: boolean] }>();
const store = pendingAttachmentStore();
const input = ref<HTMLInputElement>();
const files = ref<PendingAttachment[]>([]);
const busy = ref(false);
const hydrating = ref(false);
const restoreFailed = ref(false);
const error = ref("");
const message = ref("");
const keepOriginal = ref(false);
const compressionFeedback = ref("");
const pending = computed(() => files.value.some((file) => !file.bytes));
const unavailable = computed(() => props.disabled || busy.value || hydrating.value || restoreFailed.value || !props.owner || !props.scope);
const acceptsImages = computed(() =>
  /\bimage\/|\.(?:jpe?g|png|webp)\b/iu.test(props.accept)
);
const localBlobCache = new Map<string, { bytes: ArrayBuffer; blob: Blob }>();

const stagedGalleryItems = computed<InlineFileGalleryItem[]>(() =>
  files.value.map((file) => {
    let localFile: Blob | null = null;
    if (file.bytes) {
      const cached = localBlobCache.get(file.id);
      if (cached && cached.bytes === file.bytes) {
        localFile = cached.blob;
      } else {
        const blob = new Blob([file.bytes], { type: file.type });
        localBlobCache.set(file.id, { bytes: file.bytes, blob });
        localFile = blob;
      }
    }
    return {
      id: file.id,
      fileName: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      localFile,
      uploadState: file.bytes ? "pending" : "uploading",
      uploadProgressText: file.bytes ? "待上传" : "已暂存本机，待处理",
      canDownload: Boolean(file.bytes),
      canRemove: !props.disabled && !busy.value
    };
  })
);
let generation = 0;
let disposed = false;

function publish() {
  emit("update:modelValue", files.value.filter((file) => file.bytes).map((file) => {
    const rawFile = Object.assign(
      new File([file.bytes!], file.name, { type: file.type, lastModified: file.modified }),
      { uploadRequestKey: file.id }
    );
    markImageBlobProcessed(rawFile);
    return {
      name: file.name, size: file.size, type: file.type, status: "waiting",
      raw: rawFile
    };
  }));
  emit("busy", busy.value || hydrating.value || restoreFailed.value || pending.value);
}
async function refresh(owner: string, scope: string, request: number) {
  const next = await store.list(owner, scope);
  if (disposed || request !== generation) return;
  const activeIds = new Set(next.map((item) => item.id));
  for (const id of localBlobCache.keys()) {
    if (!activeIds.has(id)) localBlobCache.delete(id);
  }
  files.value = next;
  publish();
}
async function restoreFiles() {
  const request = ++generation;
  hydrating.value = Boolean(props.owner && props.scope);
  restoreFailed.value = false;
  files.value = []; error.value = ""; message.value = ""; compressionFeedback.value = ""; localBlobCache.clear(); publish();
  if (!props.owner || !props.scope) return;
  try { await refresh(props.owner, props.scope, request); }
  catch (cause) { if (request === generation) { error.value = formatUnknownApiError(cause, "本机附件读取失败，请保留原文件并重新读取。"); restoreFailed.value = true; } }
  finally { if (request === generation) { hydrating.value = false; publish(); } }
}
watch(() => [props.owner, props.scope], restoreFiles, { immediate: true });

async function selectFiles(event: Event) {
  const element = event.target as HTMLInputElement;
  const selected = Array.from(element.files ?? []);
  element.value = "";
  if (!selected.length || unavailable.value) return;
  const extensions = props.accept.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const unsupported = selected.find((file) => !extensions.some((extension) => file.name.toLowerCase().endsWith(extension)));
  if (unsupported) {
    error.value = `${unsupported.name}：请使用支持的格式（${extensions.join(" / ")}）。本批未添加。`;
    return;
  }
  const owner = props.owner, scope = props.scope, request = generation;
  busy.value = true; error.value = ""; compressionFeedback.value = "";
  message.value = keepOriginal.value ? "正在处理并保留原文件，请稍候再关闭页面。" : "正在处理附件，请稍候再关闭页面。";
  publish();
  try {
    const compressedResults = await smartCompressFiles(selected, {
      keepOriginal: keepOriginal.value
    });
    if (request !== generation) return;
    compressionFeedback.value = formatCompressionFeedback(compressedResults);
    const hasCompressed = compressedResults.some((item) => item.compressed);
    const prepared = compressedResults.map((item) => item.file);
    const oversized = prepared.find((file) => file.size > props.limitBytes);
    if (oversized) { error.value = `${oversized.name}：单份不超过 ${formatFileSize(props.limitBytes)}。本批未添加。`; return; }
    await props.runMutation(() => store.stage(owner, scope, prepared));
    await refresh(owner, scope, request);
    if (request === generation) message.value = hasCompressed ? "已暂存处理后的附件，正在检查重复附件。" : "原文件已保留，正在检查重复附件。";
  } catch (cause) {
    if (request === generation) { error.value = formatUnknownApiError(cause, "附件读取或暂存失败，请检查文件仍可访问后重新选择。"); message.value = "本批附件尚未添加，请重新选择并重试。"; }
    return;
  }
  finally { busy.value = false; publish(); }
  if (request === generation) await processFiles();
}
async function processFiles() {
  if (unavailable.value) return;
  const owner = props.owner, scope = props.scope, request = generation;
  busy.value = true; error.value = ""; publish();
  let duplicates = 0;
  try {
    await props.runMutation(async () => {
      for (const file of files.value.filter((file) => !file.bytes)) {
        if (document.hidden || disposed || generation !== request) break;
        if (await store.finish(file)) duplicates++;
        await refresh(owner, scope, request);
      }
    });
    if (request === generation) {
      const stagedLabel = compressionFeedback.value ? "已在本机暂存" : "已在本机保留";
      message.value = pending.value
        ? `${stagedLabel}待处理附件，返回后点“继续添加”。`
        : `${stagedLabel} ${files.value.length} 份附件，保存草稿时上传。${duplicates ? `已跳过 ${duplicates} 份重复文件。` : ""}`;
    }
  } catch (cause) { if (request === generation) error.value = formatUnknownApiError(cause, "附件检查未完成，请稍后继续添加。"); }
  finally { busy.value = false; publish(); }
}
async function remove(file: PendingAttachment) {
  if (unavailable.value) return;
  const owner = props.owner, scope = props.scope, request = generation;
  busy.value = true; publish();
  try { await props.runMutation(() => store.remove(owner, scope, file.id)); await refresh(owner, scope, request); }
  catch (cause) { if (request === generation) error.value = formatUnknownApiError(cause, "附件尚未移除，请核对原页面后重试。"); }
  finally { busy.value = false; publish(); }
}
function removeById(id: string) {
  const target = files.value.find((file) => file.id === id);
  if (target) void remove(target);
}
async function removeConfirmed(ids: readonly string[]) {
  const owner = props.owner, scope = props.scope, request = generation;
  await store.removeConfirmed(owner, scope, ids);
  await refresh(owner, scope, request);
}
async function synchronize() {
  await refresh(props.owner, props.scope, generation);
  if (pending.value) throw new Error("已找到另一页面保留的附件，请先点“继续添加”，核对完成后再保存草稿。");
}
defineExpose({ removeConfirmed, synchronize });
onBeforeUnmount(() => { disposed = true; localBlobCache.clear(); });
</script>

<template>
  <section class="durable-file-picker">
    <!-- ui-rules-ignore: native-file-input; iPhone camera and multi-select picker. -->
    <input
      ref="input"
      class="durable-file-picker__input"
      type="file"
      hidden
      :accept="accept"
      multiple
      :disabled="unavailable"
      aria-label="选择照片或文件"
      @change="selectFiles"
    >
    <div class="durable-file-picker__actions">
      <t-button
        variant="outline"
        :disabled="unavailable"
        @click="input?.click()"
      >
        选择照片或文件
      </t-button>
      <t-button
        v-if="pending"
        variant="outline"
        :loading="busy"
        :disabled="unavailable"
        @click="processFiles"
      >
        继续添加
      </t-button>
    </div>
    <JgImageCompressToggle
      v-if="acceptsImages"
      v-model="keepOriginal"
      :disabled="unavailable"
      :feedback="compressionFeedback"
    />
    <t-button
      v-if="restoreFailed"
      variant="outline"
      :disabled="disabled || hydrating"
      @click="restoreFiles"
    >
      重新读取本机附件
    </t-button>
    <p role="status">
      {{ message || (files.length ? `已恢复 ${files.length} 份本机附件，保存前请核对。` : '支持批量选择；请等附件暂存完成后再退出。') }}
    </p>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <JgInlineFileGallery
      v-if="stagedGalleryItems.length"
      :items="stagedGalleryItems"
      :busy="disabled || busy"
      @remove="removeById"
    />
  </section>
</template>

<style scoped>
.durable-file-picker { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--jg-space-sm); min-width: 0; }
.durable-file-picker__input { position: absolute; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
.durable-file-picker__actions { display: flex; flex-wrap: wrap; gap: var(--jg-space-sm); }
p { margin: 0; padding: 0; font-size: var(--jg-font-size-meta); color: var(--jg-color-text-tertiary); }
</style>
