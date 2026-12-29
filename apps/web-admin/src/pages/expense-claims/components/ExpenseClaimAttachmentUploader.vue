<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";
import JgFileUploader from "../../../components/JgFileUploader.vue";
import JgImageCompressToggle from "../../../components/JgImageCompressToggle.vue";
import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";
import {
  formatCompressionFeedback,
  smartCompressFiles
} from "../../../lib/image-compression";
import type { InlineFileGalleryItem } from "../../../lib/inline-file-gallery";

const props = defineProps<{
  claimId?: string;
  category: "invoice" | "receipt_or_other" | "other";
  expenseCategory: string;
  uploading: boolean;
  uploadProgress: string;
  failedFiles: File[];
  isDraft: boolean;
}>();

const emit = defineEmits<{
  "update:category": [value: "invoice" | "receipt_or_other" | "other"];
  "update:expenseCategory": [value: string];
  "update:compressing": [value: boolean];
  selectFiles: [files: File[]];
  retryFailed: [];
  clearFailed: [];
}>();

const compressionFeedback = ref("");
const compressing = ref(false);
const localUploadingItems = ref<InlineFileGalleryItem[]>([]);
let batchSeq = 0;
let unmounted = false;

const isBusy = computed(() => props.uploading || compressing.value);

function setCompressing(next: boolean) {
  if (compressing.value === next) return;
  compressing.value = next;
  emit("update:compressing", next);
}

watch(
  () => props.claimId,
  (nextClaimId, prevClaimId) => {
    if (nextClaimId === prevClaimId) return;
    batchSeq += 1;
    localUploadingItems.value = [];
    compressionFeedback.value = "";
    setCompressing(false);
  }
);

watch(
  () => props.uploading,
  (isUploading) => {
    if (!isUploading && !compressing.value) {
      localUploadingItems.value = [];
    }
  }
);

onBeforeUnmount(() => {
  unmounted = true;
  batchSeq += 1;
  setCompressing(false);
});

function handleCategoryChange(value: unknown) {
  if (value === "invoice" || value === "receipt_or_other" || value === "other") {
    emit("update:category", value);
  }
}

function handleExpenseCategoryChange(value: unknown) {
  emit("update:expenseCategory", String(value ?? ""));
}

async function handleSelectedFiles(selectedFiles: File[]) {
  if (isBusy.value || !selectedFiles.length) return;

  const seq = ++batchSeq;
  const snapshotClaimId = props.claimId;
  // 0ms immediate local preview as soon as user chooses files
  localUploadingItems.value = selectedFiles.map((file, index) => ({
    id: `local-upload-${seq}-${index}`,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    localFile: file,
    uploadState: "uploading",
    uploadProgressText: "压缩处理中…",
    canDownload: false
  }));
  compressionFeedback.value = "";
  setCompressing(true);

  let rawFiles: File[] = [];
  let summaryTexts: Array<string | undefined> = [];
  let feedback = "";
  try {
    const results = await smartCompressFiles(selectedFiles);
    feedback = formatCompressionFeedback(results);
    rawFiles = results.map((item) => item.file);
    summaryTexts = results.map((item) => item.summaryText);
  } finally {
    if (seq === batchSeq) {
      setCompressing(false);
    }
  }

  if (
    unmounted ||
    seq !== batchSeq ||
    (snapshotClaimId !== undefined && snapshotClaimId !== props.claimId)
  ) {
    return;
  }

  compressionFeedback.value = feedback;
  localUploadingItems.value = rawFiles.map((file, index) => ({
    id: `local-upload-${seq}-${index}`,
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    localFile: file,
    uploadState: "uploading",
    uploadProgressText: summaryTexts[index] || "上传中…",
    canDownload: false
  }));
  emit("selectFiles", rawFiles);
}
</script>

<template>
  <div class="expense-uploader">
    <JgFileUploader
      :model-value="[]"
      variant="compact"
      multiple
      :defer-upload="true"
      :show-gallery="false"
      :compress-images="false"
      :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
      :max-bytes="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitBytes"
      :disabled="isBusy"
      :loading="isBusy"
      :select-button-text="props.isDraft ? '选择文件并自动上传附件' : '选择文件并自动追加资料'"
      :hint="`选完、拖入或粘贴截图后将自动上传并直接展示在下方，无需再次确认；支持常见图片（JPG、PNG、WEBP、GIF）、PDF 及 Word/Excel 文档，${SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText}。`"
      @select-files="handleSelectedFiles"
    >
      <template #toolbar>
        <div class="expense-uploader__controls">
          <t-select
            :value="props.category"
            label="资料类别"
            :disabled="isBusy"
            :options="[
              { label: '发票', value: 'invoice' },
              { label: '收据或其他凭证', value: 'receipt_or_other' },
              { label: '其他说明', value: 'other' }
            ]"
            @change="handleCategoryChange"
          />
          <t-input
            :value="props.expenseCategory"
            label="关联费用类别（可选）"
            placeholder="例如：交通费"
            :disabled="isBusy"
            @change="handleExpenseCategoryChange"
          />
        </div>
      </template>
    </JgFileUploader>

    <JgImageCompressToggle
      :disabled="isBusy"
      :feedback="compressionFeedback"
    />

    <t-alert
      v-if="compressing"
      theme="info"
      message="正在压缩处理图片附件，请稍候…"
    />
    <t-alert
      v-else-if="props.uploading && props.uploadProgress"
      theme="info"
      :message="props.uploadProgress"
    />

    <JgInlineFileGallery
      v-if="localUploadingItems.length"
      :items="localUploadingItems"
      :busy="isBusy"
      :confirm-remove="false"
    />

    <div
      v-if="props.failedFiles.length"
      class="expense-uploader__failed"
    >
      <t-alert
        theme="error"
        :message="`有 ${props.failedFiles.length} 份附件尚未上传成功（${props.failedFiles.map((file) => file.name).join('、')}），请点击重试或清除后再提交审批。`"
      />
      <div class="expense-uploader__failed-actions">
        <t-button
          size="small"
          theme="primary"
          :loading="isBusy"
          @click="emit('retryFailed')"
        >
          重试上传失败附件
        </t-button>
        <t-button
          size="small"
          variant="outline"
          :disabled="isBusy"
          @click="emit('clearFailed')"
        >
          清除失败记录
        </t-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.expense-uploader {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-uploader__controls {
  display: grid;
  grid-template-columns: minmax(0, 220px) minmax(0, 1fr);
  gap: var(--jg-space-sm);
  align-items: center;
  width: 100%;
}

.expense-uploader__controls :deep(.t-select__wrap),
.expense-uploader__controls :deep(.t-input__wrap) {
  min-width: 0;
  width: 100%;
}

.expense-uploader__hint {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.expense-uploader__failed {
  display: grid;
  gap: var(--jg-space-sm);
}

.expense-uploader__failed-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .expense-uploader__controls {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
