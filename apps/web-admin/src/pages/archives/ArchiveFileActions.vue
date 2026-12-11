<script setup lang="ts">
import JgActionButton from "../../components/JgActionButton.vue";
import {
  archiveDownloadActionDisabledReason,
  archiveFileCanPreview,
  type ArchiveLedgerRow
} from "./archive-list.config";

defineProps<{ row: ArchiveLedgerRow; busy: boolean }>();
const emit = defineEmits<{ open: [mode: "preview" | "download"] }>();
</script>

<template>
  <div class="archive-file-actions">
    <JgActionButton
      v-if="archiveFileCanPreview(row)"
      variant="text"
      theme="primary"
      size="small"
      :disabled="!row.canDownload || busy"
      :disabled-reason="busy ? '正在获取文件，请稍候' : !row.canDownload ? archiveDownloadActionDisabledReason(row) : ''"
      :aria-label="!row.canDownload ? `预览：${archiveDownloadActionDisabledReason(row)}` : '预览'"
      @click="emit('open', 'preview')"
    >
      预览
    </JgActionButton>
    <JgActionButton
      variant="text"
      theme="primary"
      size="small"
      :disabled="!row.canDownload || busy"
      :disabled-reason="busy ? '正在获取文件，请稍候' : !row.canDownload ? archiveDownloadActionDisabledReason(row) : ''"
      :aria-label="!row.canDownload ? `下载：${archiveDownloadActionDisabledReason(row)}` : '下载'"
      @click="emit('open', 'download')"
    >
      下载
    </JgActionButton>
  </div>
</template>

<style scoped>
.archive-file-actions { display: flex; gap: var(--jg-space-xs); }
</style>
