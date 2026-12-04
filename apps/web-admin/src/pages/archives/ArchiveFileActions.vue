<script setup lang="ts">
import { archiveDownloadActionDisabledReason, archiveFileCanPreview, type ArchiveLedgerRow } from "./archive-list.config";

defineProps<{ row: ArchiveLedgerRow; busy: boolean }>();
const emit = defineEmits<{ open: [mode: "preview" | "download"] }>();
</script>

<template>
  <div class="archive-file-actions">
    <t-button
      v-if="archiveFileCanPreview(row)"
      variant="text"
      theme="primary"
      :disabled="!row.canDownload || busy"
      @click="emit('open', 'preview')"
    >
      预览
    </t-button>
    <t-tooltip
      v-if="!row.canDownload"
      :content="archiveDownloadActionDisabledReason(row)"
    >
      <t-button
        variant="text"
        theme="primary"
        :aria-label="`下载：${archiveDownloadActionDisabledReason(row)}`"
        disabled
      >
        下载
      </t-button>
    </t-tooltip>
    <t-button
      v-else
      variant="text"
      theme="primary"
      :disabled="busy"
      @click="emit('open', 'download')"
    >
      下载
    </t-button>
  </div>
</template>

<style scoped>
.archive-file-actions { display: flex; gap: var(--jg-space-xs); }
</style>
