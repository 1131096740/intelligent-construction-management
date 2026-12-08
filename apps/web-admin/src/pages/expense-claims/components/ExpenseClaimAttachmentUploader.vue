<script setup lang="ts">
import type { UploadFile } from "tdesign-vue-next";
import { SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY } from "../../../components/file-upload-policy.config";

const props = defineProps<{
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
  selectFiles: [files: File[]];
  retryFailed: [];
  clearFailed: [];
}>();

function handleCategoryChange(value: unknown) {
  if (value === "invoice" || value === "receipt_or_other" || value === "other") {
    emit("update:category", value);
  }
}

function handleExpenseCategoryChange(value: unknown) {
  emit("update:expenseCategory", String(value ?? ""));
}

function handleUploadChange(files: UploadFile[]) {
  const rawFiles = files
    .map((item) => item.raw)
    .filter((file): file is File => file instanceof File);
  if (rawFiles.length) {
    emit("selectFiles", rawFiles);
  }
}
</script>

<template>
  <div class="expense-uploader">
    <div class="expense-uploader__controls">
      <t-select
        :value="props.category"
        label="资料类别"
        :disabled="props.uploading"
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
        :disabled="props.uploading"
        @change="handleExpenseCategoryChange"
      />
      <t-upload
        :model-value="[]"
        theme="custom"
        :auto-upload="false"
        multiple
        :disabled="props.uploading"
        :accept="SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.acceptAttribute"
        @change="handleUploadChange"
      >
        <t-button
          theme="primary"
          :loading="props.uploading"
        >
          {{ props.isDraft ? "选择文件并自动上传附件" : "选择文件并自动追加资料" }}
        </t-button>
      </t-upload>
    </div>

    <p class="expense-uploader__hint">
      选完文件将自动上传并直接展示在下方，无需再次确认；支持常见图片（JPG、PNG、WEBP、GIF）、PDF 及 Word/Excel 文档，{{ SPOT_PROCUREMENT_QUOTATION_UPLOAD_POLICY.limitText }}。
    </p>

    <t-alert
      v-if="props.uploading && props.uploadProgress"
      theme="info"
      :message="props.uploadProgress"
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
          :loading="props.uploading"
          @click="emit('retryFailed')"
        >
          重试上传失败附件
        </t-button>
        <t-button
          size="small"
          variant="outline"
          :disabled="props.uploading"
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
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: 1px dashed var(--jg-color-border-strong);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.expense-uploader__controls {
  display: grid;
  grid-template-columns: minmax(180px, 240px) minmax(180px, 1fr) auto;
  gap: var(--jg-space-sm);
  align-items: center;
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

@media (max-width: 768px) {
  .expense-uploader__controls {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
