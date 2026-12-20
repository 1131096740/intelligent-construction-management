<script setup lang="ts">
import JgActionButton from "./JgActionButton.vue";

withDefaults(
  defineProps<{
    visible?: boolean;
    summaryLabel?: string;
    primaryLabel?: string;
    secondaryLabel?: string;
    primaryTheme?: "primary" | "success" | "warning" | "danger";
    secondaryTheme?: "default" | "danger" | "warning";
    primaryLoading?: boolean;
    secondaryLoading?: boolean;
    primaryDisabled?: boolean;
    secondaryDisabled?: boolean;
    primaryDisabledReason?: string;
    secondaryDisabledReason?: string;
    showSecondary?: boolean;
    ariaLabel?: string;
  }>(),
  {
    visible: true,
    summaryLabel: "",
    primaryLabel: "通过",
    secondaryLabel: "驳回",
    primaryTheme: "primary",
    secondaryTheme: "danger",
    primaryLoading: false,
    secondaryLoading: false,
    primaryDisabled: false,
    secondaryDisabled: false,
    primaryDisabledReason: "",
    secondaryDisabledReason: "",
    showSecondary: true,
    ariaLabel: "移动端快捷审批操作栏"
  }
);

const emit = defineEmits<{
  primary: [event: MouseEvent];
  secondary: [event: MouseEvent];
}>();
</script>

<template>
  <template v-if="visible">
    <div
      class="jg-mobile-sticky-bar__spacer jg-no-print"
      aria-hidden="true"
    />
    <div
      class="jg-mobile-sticky-bar jg-no-print"
      role="region"
      :aria-label="ariaLabel"
    >
      <div
        v-if="summaryLabel"
        class="jg-mobile-sticky-bar__summary"
      >
        {{ summaryLabel }}
      </div>
      <div class="jg-mobile-sticky-bar__actions">
        <slot>
          <JgActionButton
            v-if="showSecondary && secondaryLabel"
            class="jg-mobile-sticky-bar__btn"
            :theme="secondaryTheme"
            variant="outline"
            :loading="secondaryLoading"
            :disabled="secondaryDisabled || primaryLoading"
            :disabled-reason="primaryLoading ? '正在提交操作，请稍候' : secondaryDisabledReason"
            @click="(event: MouseEvent) => emit('secondary', event)"
          >
            {{ secondaryLabel }}
          </JgActionButton>
          <JgActionButton
            class="jg-mobile-sticky-bar__btn"
            :theme="primaryTheme"
            :loading="primaryLoading"
            :disabled="primaryDisabled || secondaryLoading"
            :disabled-reason="secondaryLoading ? '正在提交操作，请稍候' : primaryDisabledReason"
            @click="(event: MouseEvent) => emit('primary', event)"
          >
            {{ primaryLabel }}
          </JgActionButton>
        </slot>
      </div>
    </div>
  </template>
</template>

<style scoped>
.jg-mobile-sticky-bar,
.jg-mobile-sticky-bar__spacer {
  display: none;
}

@media (max-width: 767px) {
  .jg-mobile-sticky-bar__spacer {
    display: block;
    height: 96px;
    flex-shrink: 0;
  }

  .jg-mobile-sticky-bar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(var(--jg-layout-mobile-bottom-nav-height, 60px) + env(safe-area-inset-bottom));
    z-index: var(--jg-z-sticky-bar);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-xs);
    padding: var(--jg-space-sm) var(--jg-space-md);
    background: var(--jg-color-bg-panel);
    border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  }

  .jg-mobile-sticky-bar__summary {
    color: var(--jg-color-text-secondary);
    font-size: var(--jg-font-size-meta);
    font-variant-numeric: tabular-nums;
    padding-bottom: var(--jg-space-xs);
    border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .jg-mobile-sticky-bar__actions {
    display: flex;
    align-items: center;
    gap: var(--jg-space-sm);
    min-width: 0;
  }

  .jg-mobile-sticky-bar__actions :deep(.jg-disabled-btn-wrap),
  .jg-mobile-sticky-bar__btn {
    flex: 1 1 0;
    min-height: 44px;
    height: 44px;
  }

  .jg-mobile-sticky-bar__actions :deep(.jg-disabled-btn-wrap .jg-action-button) {
    width: 100%;
    height: 44px;
  }

  :global(html[data-keyboard="open"]) .jg-mobile-sticky-bar,
  :global(html[data-keyboard="open"]) .jg-mobile-sticky-bar__spacer {
    display: none;
  }
}

@media print {
  .jg-mobile-sticky-bar,
  .jg-mobile-sticky-bar__spacer {
    display: none !important;
  }
}
</style>
