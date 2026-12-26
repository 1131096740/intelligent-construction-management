<script setup lang="ts">
import { computed } from "vue";
import BusinessFeedback from "./BusinessFeedback.vue";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
import {
  normalizeJgResultStateActions,
  resolveJgResultState,
  type JgResultStateAction
} from "./jg-result-state.config";

const props = withDefaults(defineProps<{
  loading?: boolean;
  hasResults?: boolean;
  error?: string;
  permissionReason?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyActions?: readonly JgResultStateAction[];
  retryLabel?: string;
  skeletonVariant?: "table" | "cards" | "paragraph";
  skeletonRows?: number;
}>(), {
  loading: false,
  hasResults: false,
  error: "",
  permissionReason: "",
  emptyTitle: "暂无结果",
  emptyDescription: "",
  emptyActions: () => [],
  retryLabel: "重新加载",
  skeletonVariant: "table",
  skeletonRows: 5
});

const emit = defineEmits<{
  retry: [];
}>();

const state = computed(() => resolveJgResultState(props));
const normalizedEmptyTitle = computed(() => props.emptyTitle.trim().replace(/。+$/u, ""));
const visibleEmptyActions = computed(() => normalizeJgResultStateActions(props.emptyActions));
const skeletonRowCount = computed(() => Math.max(2, Math.min(10, Math.round(props.skeletonRows))));
const tableSkeletonRowCol = computed(() => [
  [
    { width: "18%", height: "16px" },
    { width: "26%", height: "16px" },
    { width: "20%", height: "16px" },
    { width: "16%", height: "16px" },
    { width: "12%", height: "16px" }
  ],
  ...Array.from({ length: skeletonRowCount.value }, () => [
    { width: "18%", height: "14px" },
    { width: "28%", height: "14px" },
    { width: "18%", height: "14px" },
    { width: "14%", height: "14px" },
    { width: "12%", height: "14px" }
  ])
]);
const cardSkeletonRowCol = [
  { width: "42%", height: "18px" },
  { width: "68%", height: "28px" },
  { width: "100%", height: "14px" },
  { width: "76%", height: "14px" }
];
</script>

<template>
  <section
    class="jg-result-state"
    :aria-busy="loading"
    aria-live="polite"
  >
    <BusinessFeedback
      v-if="state === 'error'"
      state="error"
      title="读取结果失败"
      :description="error"
      :action-label="retryLabel"
      @action="emit('retry')"
    />

    <BusinessFeedback
      v-else-if="state === 'permission'"
      state="permission"
      title="暂无查看权限"
      :description="permissionReason"
    />

    <div
      v-else-if="state === 'loading'"
      class="jg-result-state__loading"
      role="status"
      aria-label="正在读取结果"
    >
      <div
        v-if="skeletonVariant === 'cards'"
        class="jg-result-state__skeleton-cards"
      >
        <div
          v-for="idx in 3"
          :key="idx"
          class="jg-result-state__skeleton-card"
        >
          <t-skeleton
            animation="gradient"
            :loading="true"
            :row-col="cardSkeletonRowCol"
          />
        </div>
      </div>
      <t-skeleton
        v-else-if="skeletonVariant === 'paragraph'"
        animation="gradient"
        :loading="true"
        theme="paragraph"
      />
      <t-skeleton
        v-else
        animation="gradient"
        :loading="true"
        :row-col="tableSkeletonRowCol"
      />
      <span class="sr-only">正在读取结果…</span>
    </div>

    <t-empty
      v-else-if="state === 'empty'"
      :title="normalizedEmptyTitle"
      :description="emptyDescription"
    >
      <template #action>
        <t-space
          v-if="visibleEmptyActions.length"
          break-line
        >
          <template
            v-for="action in visibleEmptyActions"
            :key="action.label"
          >
            <t-button
              v-if="action.onClick"
              :theme="action.primary ? 'primary' : 'default'"
              :variant="action.primary ? 'base' : 'outline'"
              size="medium"
              @click="action.onClick()"
            >
              {{ action.label }}
            </t-button>
            <JgBusinessRecordLink
              v-else-if="action.to"
              :to="action.to"
              :appearance="action.primary ? 'button-primary' : 'button-outline'"
              :label="action.label"
            />
          </template>
        </t-space>
      </template>
    </t-empty>

    <template v-else>
      <BusinessFeedback
        v-if="error"
        class="jg-result-state__inline-feedback"
        state="error"
        title="刷新结果失败"
        :description="error"
        :action-label="retryLabel"
        @action="emit('retry')"
      />
      <slot />
      <div
        v-if="loading"
        class="jg-result-state__refreshing"
      >
        <t-loading size="small" :delay="200" />
        <span>正在刷新结果…</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.jg-result-state {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.jg-result-state :deep(.t-empty__description) {
  max-inline-size: var(--jg-layout-readable-line);
  margin-inline: auto;
  line-height: var(--jg-line-height-relaxed);
  hanging-punctuation: first allow-end;
}

.jg-result-state__loading {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.jg-result-state__skeleton-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: var(--jg-space-md);
}

.jg-result-state__skeleton-card {
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-subtle);
}

.jg-result-state__refreshing {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--jg-space-sm);
  justify-self: start;
  min-height: auto;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border: var(--jg-border-width-base) solid transparent;
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
