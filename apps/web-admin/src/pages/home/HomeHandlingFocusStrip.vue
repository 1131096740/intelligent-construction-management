<script setup lang="ts">
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import type { HomeActionGroupCard } from "./home.config";

defineProps<{
  handlingCount: number;
  signedUploadCount: number;
  singleSignedUploadTargetPath: string;
  isMobile: boolean;
  activeStatusFilter: string;
  activeGroupFilter: string;
  chips: readonly HomeActionGroupCard[];
}>();

const emit = defineEmits<{
  toggleSignedUpload: [];
  toggleGroup: [groupKey: string];
}>();
</script>

<template>
  <div
    class="home-handling-strip"
    data-testid="home-handling-focus-strip"
    role="region"
    aria-label="待我办理快捷聚焦"
  >
    <div class="home-handling-strip__summary">
      <strong class="home-handling-strip__title">
        待我办理 {{ handlingCount }} 项
      </strong>
      <JgStatusTag
        v-if="signedUploadCount > 0"
        :label="`待上传双签件 ${signedUploadCount} 份`"
        tone="warning"
        size="small"
        :dot="false"
        data-testid="home-handling-upload-summary"
      />
      <span
        v-else
        class="home-handling-strip__hint"
      >
        包含审批通过后的落地执行与资料补充事项，可直接筛选或点击直达原单。
      </span>
    </div>
    <div class="home-handling-strip__actions">
      <JgBusinessRecordLink
        v-if="signedUploadCount === 1 && singleSignedUploadTargetPath"
        :new-tab="!isMobile"
        :to="singleSignedUploadTargetPath"
        appearance="button-primary"
        size="small"
        label="去上传双签件"
        data-testid="home-handling-direct-upload-link"
      />
      <t-button
        v-if="signedUploadCount > 0"
        size="small"
        :theme="activeStatusFilter === '待上传双签件' ? 'primary' : 'default'"
        :variant="activeStatusFilter === '待上传双签件' ? 'base' : 'outline'"
        data-testid="home-handling-upload-filter-btn"
        @click="emit('toggleSignedUpload')"
      >
        仅看待上传双签件（{{ signedUploadCount }}）
      </t-button>
      <t-button
        v-for="chip in chips"
        :key="chip.key"
        size="small"
        :theme="activeGroupFilter === chip.key ? 'primary' : 'default'"
        :variant="activeGroupFilter === chip.key ? 'base' : 'outline'"
        @click="emit('toggleGroup', chip.key)"
      >
        {{ chip.title }}（{{ chip.count }}）
      </t-button>
    </div>
  </div>
</template>

<style scoped>
.home-handling-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin: var(--jg-space-md) var(--jg-space-lg) 0;
  padding: var(--jg-space-sm-plus) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-warning-soft);
}
.home-handling-strip__summary,
.home-handling-strip__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.home-handling-strip__title {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}
.home-handling-strip__hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
@media (max-width: 767px) {
  .home-handling-strip {
    margin: var(--jg-space-sm) var(--jg-space-sm-plus) 0;
  }
}
</style>
