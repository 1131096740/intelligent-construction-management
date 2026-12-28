<template>
  <div class="evidence-list">
    <div
      v-if="!files.length"
      class="evidence-empty"
    >
      暂无业务文件
    </div>
    <template v-else>
      <article
        v-for="file in files"
        :key="file.recordId"
        class="evidence-card"
      >
        <div class="evidence-main">
          <strong>{{ file.fileName }}</strong>
          <span>{{ file.purpose }} · {{ formatFileSize(file.sizeBytes) }}</span>
        </div>
        <div class="evidence-meta">
          <span v-if="file.businessRef">业务归属：{{ file.businessRef }}</span>
          <span class="evidence-tag-item">
            状态：
            <t-tag
              size="small"
              variant="light"
              :theme="toEvidenceFileCardView(file).statusTheme"
            >
              {{ file.statusLabel }}
            </t-tag>
          </span>
          <span>上传：{{ file.uploadedByName }} · {{ formatTime(file.uploadedAt) }}</span>
          <span v-if="file.confirmedAt">
            确认：{{ file.confirmedByName ?? "—" }} · {{ formatTime(file.confirmedAt) }}
          </span>
          <span class="evidence-tag-item">
            下载：
            <t-tag
              size="small"
              variant="light"
              :theme="toEvidenceFileCardView(file).downloadTheme"
            >
              {{ toEvidenceFileCardView(file).downloadText }}
            </t-tag>
          </span>
          <span v-if="toEvidenceFileCardView(file).auditHint">{{ toEvidenceFileCardView(file).auditHint }}</span>
          <span
            v-if="toEvidenceFileCardView(file).disabledReason"
            class="evidence-blocked-reason"
          >
            {{ toEvidenceFileCardView(file).disabledReason }}
          </span>
        </div>
        <JgInlineFileGallery
          v-if="file.fileId && file.canDownload"
          :items="[toGalleryItem(file)]"
          :preview-reason="`${file.purpose || '业务资料'}在线预览`"
          :download-reason="`${file.purpose || '业务资料'}下载`"
        />
        <slot
          name="actions"
          :file="file"
        />
      </article>
    </template>
  </div>
</template>

<script setup lang="ts">
import JgInlineFileGallery from "./JgInlineFileGallery.vue";
import { toEvidenceFileCardView } from "./evidence-file-cards.config";
import type { InlineFileGalleryItem } from "../lib/inline-file-gallery";
import { formatBeijingDateTime } from "../lib/date-display";

interface EvidenceFileCardItem {
  recordId: string;
  fileId?: string;
  convertedPdfFileId?: string;
  mimeType?: string;
  fileName: string;
  businessRef?: string;
  purpose: string;
  sizeBytes: number;
  statusLabel: string;
  uploadedByName: string;
  uploadedAt: string;
  confirmedByName?: string | null;
  confirmedAt?: string | null;
  canDownload: boolean;
  disabledReason?: string | null;
  auditHint?: string;
}

defineProps<{
  files: EvidenceFileCardItem[];
}>();

function toGalleryItem(file: EvidenceFileCardItem): InlineFileGalleryItem {
  return {
    id: file.recordId,
    fileId: file.fileId,
    convertedPdfFileId: file.convertedPdfFileId,
    fileName: file.fileName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    canDownload: file.canDownload,
    disabledReason: file.disabledReason
  };
}

function formatFileSize(sizeBytes: number) {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(value: string) {
  return formatBeijingDateTime(value, { seconds: true });
}
</script>

<style scoped>
.evidence-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm-plus);
  padding: var(--jg-space-lg);
}

.evidence-empty {
  color: var(--jg-color-text-muted);
  font-size: var(--jg-font-size-body);
}

.evidence-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  min-width: 0;
}

.evidence-main {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  overflow-wrap: anywhere;
}

.evidence-main strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.evidence-main span,
.evidence-meta {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.evidence-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-md-plus);
}

.evidence-tag-item {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
}

.evidence-blocked-reason {
  color: var(--jg-color-warning);
}

@media (max-width: 767px) {
  .evidence-list {
    padding: var(--jg-space-md);
  }
}
</style>
