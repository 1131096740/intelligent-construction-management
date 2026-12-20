<script lang="ts">
let openFullscreenPageCount = 0;
let previousBodyOverflow = "";
let lockedContentEl: HTMLElement | null = null;
let previousContentOverflow = "";

function acquireBodyScrollLock() {
  if (typeof document === "undefined") return;
  if (openFullscreenPageCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const contentEl = document.querySelector<HTMLElement>(".content");
    if (contentEl) {
      lockedContentEl = contentEl;
      previousContentOverflow = contentEl.style.overflow;
      contentEl.style.overflow = "hidden";
    }
  }
  openFullscreenPageCount += 1;
}

function releaseBodyScrollLock() {
  if (typeof document === "undefined") return;
  if (openFullscreenPageCount <= 0) return;
  openFullscreenPageCount -= 1;
  if (openFullscreenPageCount === 0) {
    document.body.style.overflow = previousBodyOverflow;
    previousBodyOverflow = "";
    if (lockedContentEl) {
      lockedContentEl.style.overflow = previousContentOverflow;
      lockedContentEl = null;
      previousContentOverflow = "";
    }
  }
}
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { BusinessSummaryTone } from "./business-status-summary.config";
import JgActionPageShell from "./JgActionPageShell.vue";

const props = withDefaults(defineProps<{
  visible: boolean;
  title: string;
  subtitle?: string;
  businessCode?: string;
  statusLabel?: string;
  statusTone?: BusinessSummaryTone;
  backLabel?: string;
  busy?: boolean;
  wide?: boolean;
  closeOnEsc?: boolean;
  pageClass?: string;
  ariaLabel?: string;
}>(), {
  subtitle: "",
  businessCode: "",
  statusLabel: "",
  statusTone: "default",
  backLabel: "返回",
  busy: false,
  wide: false,
  closeOnEsc: true,
  pageClass: "",
  ariaLabel: ""
});

const emit = defineEmits<{
  "update:visible": [value: boolean];
  close: [];
  open: [];
}>();

const overlayRef = ref<HTMLElement | null>(null);
let locked = false;
let returnFocusTarget: HTMLElement | null = null;

function requestClose() {
  if (props.busy) return;
  emit("update:visible", false);
  emit("close");
}

function handleEscape(event: KeyboardEvent) {
  if (!props.closeOnEsc || props.busy) return;
  event.preventDefault();
  event.stopPropagation();
  requestClose();
}

watch(() => props.visible, async (open) => {
  if (open) {
    if (!locked) {
      returnFocusTarget = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      acquireBodyScrollLock();
      locked = true;
    }
    emit("open");
    await nextTick();
    if (overlayRef.value && !overlayRef.value.contains(document.activeElement)) {
      const heading = overlayRef.value.querySelector<HTMLElement>("h1");
      (heading ?? overlayRef.value).focus({ preventScroll: true });
    }
  } else if (locked) {
    releaseBodyScrollLock();
    locked = false;
    const target = returnFocusTarget;
    returnFocusTarget = null;
    if (target?.isConnected) {
      await nextTick();
      target.focus({ preventScroll: true });
    }
  }
}, { immediate: true });

onBeforeUnmount(() => {
  if (locked) {
    releaseBodyScrollLock();
    locked = false;
  }
  returnFocusTarget = null;
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      ref="overlayRef"
      :class="['jg-fullscreen-page', 'jg-fullscreen-page--open', pageClass]"
      role="dialog"
      aria-modal="true"
      :aria-label="ariaLabel || title"
      tabindex="-1"
      @keydown.esc="handleEscape"
    >
      <div class="jg-fullscreen-page__scroll">
        <div class="jg-fullscreen-page__inner">
          <JgActionPageShell
            :title="title"
            :subtitle="subtitle"
            :business-code="businessCode"
            :status-label="statusLabel"
            :status-tone="statusTone"
            :back-label="backLabel"
            :busy="busy"
            :wide="wide"
            @back="requestClose"
          >
            <template
              v-if="$slots['header-extra']"
              #header-extra
            >
              <slot name="header-extra" />
            </template>
            <template
              v-if="$slots['header-actions']"
              #header-actions
            >
              <slot name="header-actions" />
            </template>

            <slot />

            <template
              v-if="$slots.footer"
              #footer
            >
              <slot name="footer" />
            </template>
          </JgActionPageShell>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.jg-fullscreen-page {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--jg-color-bg-page);
  outline: none;
}

.jg-fullscreen-page__scroll {
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  -webkit-overflow-scrolling: touch;
  padding: var(--jg-layout-content-padding);
  container-name: jg-content;
  container-type: inline-size;
}

.jg-fullscreen-page__inner {
  width: 100%;
  max-width: var(--jg-layout-detail-max-width);
  margin-inline: auto;
  min-width: 0;
}

@media (max-width: 1280px) {
  .jg-fullscreen-page__scroll {
    padding-inline: var(--jg-layout-content-padding-compact);
  }
}

@media (max-width: 767px) {
  .jg-fullscreen-page {
    top: var(--jg-visible-top, 0px);
    height: var(--jg-visible-height, 100dvh);
    bottom: auto;
  }

  .jg-fullscreen-page__scroll {
    padding: var(--jg-space-section) var(--jg-layout-content-padding-compact);
  }
}
</style>
