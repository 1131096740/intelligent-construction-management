<script setup lang="ts">
import { computed, getCurrentInstance, inject, useSlots } from "vue";
import { routerKey, type RouteLocationRaw } from "vue-router";
import { useMobileShellHeader } from "../lib/mobile-shell-header";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import JgStatusTag from "./JgStatusTag.vue";

const props = withDefaults(defineProps<{
  title: string;
  subtitle?: string;
  businessCode?: string;
  statusLabel?: string;
  statusTone?: BusinessSummaryTone;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
  busy?: boolean;
  wide?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  stickyFooter?: boolean;
}>(), {
  subtitle: "",
  businessCode: "",
  statusLabel: "",
  statusTone: "default",
  backTo: null,
  backLabel: "返回",
  busy: false,
  wide: false,
  loading: false,
  loadingLabel: "正在准备表单…",
  stickyFooter: false
});

const formSkeletonSections = [
  [
    { width: "26%", height: "20px" },
    [
      { width: "32%", height: "56px" },
      { width: "32%", height: "56px" },
      { width: "32%", height: "56px" }
    ],
    [
      { width: "48%", height: "36px" },
      { width: "48%", height: "36px" }
    ]
  ],
  [
    { width: "22%", height: "20px" },
    { width: "100%", height: "68px" },
    [
      { width: "22%", height: "32px" },
      { width: "34%", height: "32px" },
      { width: "22%", height: "32px" },
      { width: "18%", height: "32px" }
    ]
  ],
  [
    { width: "18%", height: "20px" },
    [
      { width: "48%", height: "36px" },
      { width: "48%", height: "36px" }
    ]
  ]
];

const emit = defineEmits<{
  back: [];
}>();

const instance = getCurrentInstance();
const router = inject(routerKey, null);
const slots = useSlots();

const hasCustomBackListener = computed(() => Boolean(instance?.vnode.props?.onBack));
const isMobileHeaderTitleOnly = computed(
  () => !props.businessCode && !props.statusLabel && !slots["header-actions"]
);

function handleBack() {
  if (hasCustomBackListener.value) {
    emit("back");
    return;
  }
  if (props.backTo && router) {
    void router.push(props.backTo);
    return;
  }
  emit("back");
}

useMobileShellHeader(() => ({
  title: props.title,
  backTo: props.backTo,
  backLabel: props.backLabel,
  hasBack: true,
  onBack: hasCustomBackListener.value ? handleBack : null,
  priority: 20
}));
</script>

<template>
  <section
    class="jg-action-page jg-responsive-flow"
    :class="{ 'jg-action-page--sticky-footer': stickyFooter }"
  >
    <div :class="['jg-action-page__container', { 'jg-responsive-flow__content': !wide }]">
      <div
        class="jg-action-page__nav"
        :class="{ 'jg-action-page__nav--back-only': !$slots['header-extra'] }"
      >
        <t-button
          class="jg-action-page__back-btn"
          theme="primary"
          variant="text"
          :disabled="busy"
          @click="handleBack"
        >
          ← {{ backLabel }}
        </t-button>
        <div
          v-if="$slots['header-extra']"
          class="jg-action-page__nav-extra"
        >
          <slot name="header-extra" />
        </div>
      </div>

      <header
        class="jg-action-page__header jg-surface-panel"
        :class="{ 'jg-action-page__header--title-only': isMobileHeaderTitleOnly }"
      >
        <div class="jg-action-page__title-block">
          <div
            v-if="businessCode || statusLabel"
            class="jg-action-page__meta"
          >
            <span
              v-if="businessCode"
              class="jg-mono-code jg-action-page__code"
            >
              {{ businessCode }}
            </span>
            <JgStatusTag
              v-if="statusLabel"
              :label="statusLabel"
              :tone="statusTone"
            />
          </div>
          <h1 tabindex="-1">
            {{ title }}
          </h1>
          <p
            v-if="subtitle"
            class="jg-action-page__subtitle jg-readable-prose"
          >
            {{ subtitle }}
          </p>
        </div>
        <div
          v-if="$slots['header-actions']"
          class="jg-action-page__header-actions"
        >
          <slot name="header-actions" />
        </div>
      </header>

      <div
        class="jg-action-page__body"
        :aria-busy="loading || undefined"
      >
        <section
          v-if="loading"
          class="jg-action-page__skeleton jg-surface-panel"
          role="status"
          :aria-label="loadingLabel"
        >
          <p class="jg-action-page__skeleton-label">
            {{ loadingLabel }}
          </p>
          <div
            v-for="(sectionRows, sectionIdx) in formSkeletonSections"
            :key="sectionIdx"
            class="jg-action-page__skeleton-card"
          >
            <t-skeleton
              animation="gradient"
              :loading="true"
              :row-col="sectionRows"
            />
          </div>
        </section>
        <slot v-else />
      </div>

      <template v-if="$slots.footer && stickyFooter">
        <slot name="footer" />
      </template>
      <footer
        v-else-if="$slots.footer"
        class="jg-action-page__footer jg-surface-panel"
      >
        <slot name="footer" />
      </footer>
    </div>
  </section>
</template>

<style scoped>
.jg-action-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  padding-bottom: var(--jg-space-xxl);
}

.jg-action-page--sticky-footer {
  padding-bottom: 0;
}

.jg-action-page__container {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  width: 100%;
  min-width: 0;
}

.jg-action-page__nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.jg-action-page__nav-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-action-page__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-md) var(--jg-space-lg);
  padding: var(--jg-space-lg) var(--jg-space-xl);
}

.jg-action-page__title-block {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-action-page__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-action-page__code {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.jg-action-page__title-block h1 {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  text-wrap: balance;
}

.jg-action-page__subtitle {
  max-inline-size: var(--jg-layout-readable-line);
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-relaxed);
}

.jg-action-page__header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-action-page__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
}

.jg-action-page__skeleton {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  min-width: 0;
  padding: var(--jg-space-xl);
}

.jg-action-page__skeleton-label {
  margin: 0;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}

.jg-action-page__skeleton-card {
  padding: var(--jg-space-lg);
  border: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.jg-action-page__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) var(--jg-space-xl);
}

@media (max-width: 767px) {
  .jg-action-page__back-btn,
  .jg-action-page__nav--back-only,
  .jg-action-page__subtitle {
    display: none;
  }

  .jg-action-page__header {
    padding: var(--jg-space-md);
  }

  .jg-action-page__title-block h1,
  .jg-action-page__header--title-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .jg-action-page__skeleton {
    padding: var(--jg-space-md);
  }

  .jg-action-page__skeleton-card {
    padding: var(--jg-space-md);
  }

  .jg-action-page__footer {
    padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom));
  }
}
</style>
