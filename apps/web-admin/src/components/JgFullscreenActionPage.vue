<script lang="ts">
let openFullscreenPageCount = 0;
const openFullscreenStack: symbol[] = [];
let previousBodyOverflow = "";
let lockedContentEl: HTMLElement | null = null;
let previousContentOverflow = "";

const HIGHER_OVERLAY_SELECTOR = [
  ".t-dialog__ctx",
  ".t-image-viewer",
  ".jg-touch-image-viewer",
  ".t-popup",
  ".t-select__dropdown",
  ".t-date-picker__panel",
  ".t-cascader__panel",
  ".t-time-picker__panel"
].join(",");

function isOverlayVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  if (el.style?.display === "none" || el.style?.visibility === "hidden") return false;
  if (typeof getComputedStyle === "function") {
    try {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
    } catch {
      // Ignore non-DOM stubs in unit tests.
    }
  }
  return true;
}

function hasVisibleHigherOverlay(): boolean {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
  const overlays = document.querySelectorAll<HTMLElement>(HIGHER_OVERLAY_SELECTOR);
  for (const overlay of overlays) {
    if (isOverlayVisible(overlay)) return true;
  }
  return false;
}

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
  dirty?: boolean;
  closeOnEsc?: boolean;
  confirmDiscardTitle?: string;
  confirmDiscardMessage?: string;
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
  dirty: false,
  closeOnEsc: true,
  confirmDiscardTitle: "放弃当前填写？",
  confirmDiscardMessage: "当前页面中有尚未保存的修改，关闭后已填写内容将丢失，确定要关闭吗？",
  pageClass: "",
  ariaLabel: ""
});

const emit = defineEmits<{
  "update:visible": [value: boolean];
  close: [];
  open: [];
}>();

const overlayRef = ref<HTMLElement | null>(null);
const confirmDiscardVisible = ref(false);
const instanceId = Symbol("jg-fullscreen-action-page");
let locked = false;
let listeningEsc = false;
let returnFocusTarget: HTMLElement | null = null;
let lastInnerFocusedEl: HTMLElement | null = null;

function pushFullscreenStack() {
  const idx = openFullscreenStack.indexOf(instanceId);
  if (idx >= 0) openFullscreenStack.splice(idx, 1);
  openFullscreenStack.push(instanceId);
}

function popFullscreenStack() {
  const idx = openFullscreenStack.indexOf(instanceId);
  if (idx >= 0) openFullscreenStack.splice(idx, 1);
}

function isTopFullscreenPage(): boolean {
  return openFullscreenStack.length === 0 || openFullscreenStack[openFullscreenStack.length - 1] === instanceId;
}

function finishClose() {
  confirmDiscardVisible.value = false;
  lastInnerFocusedEl = null;
  emit("update:visible", false);
  emit("close");
}

function requestClose() {
  if (props.busy || confirmDiscardVisible.value) return;
  if (props.dirty) {
    confirmDiscardVisible.value = true;
    return;
  }
  finishClose();
}

function handleInnerFocusIn(event: FocusEvent) {
  const target = event.target;
  if (target && typeof target === "object" && typeof (target as HTMLElement).focus === "function") {
    lastInnerFocusedEl = target as HTMLElement;
  }
}

function restoreInnerFocusAfterDiscard() {
  const candidate = lastInnerFocusedEl;
  if (!candidate || !candidate.isConnected || typeof candidate.focus !== "function") return;
  void nextTick(() => {
    if (props.visible && !confirmDiscardVisible.value && candidate.isConnected) {
      candidate.focus({ preventScroll: true });
    }
  });
}

function confirmDiscardAndClose() {
  confirmDiscardVisible.value = false;
  finishClose();
}

function cancelDiscard() {
  confirmDiscardVisible.value = false;
  restoreInnerFocusAfterDiscard();
}

function handleDiscardDialogClose() {
  if (!confirmDiscardVisible.value) return;
  confirmDiscardVisible.value = false;
  restoreInnerFocusAfterDiscard();
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (!props.visible || !props.closeOnEsc || props.busy || confirmDiscardVisible.value) return;
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
  if (!isTopFullscreenPage() || hasVisibleHigherOverlay()) return;
  event.preventDefault();
  event.stopPropagation();
  requestClose();
}

function attachEscListener() {
  if (listeningEsc || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  document.addEventListener("keydown", handleDocumentKeydown, true);
  listeningEsc = true;
}

function detachEscListener() {
  if (!listeningEsc || typeof document === "undefined" || typeof document.removeEventListener !== "function") return;
  document.removeEventListener("keydown", handleDocumentKeydown, true);
  listeningEsc = false;
}

defineExpose({ requestClose });

watch(() => props.visible, async (open) => {
  if (open) {
    if (!locked) {
      returnFocusTarget = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      acquireBodyScrollLock();
      pushFullscreenStack();
      attachEscListener();
      locked = true;
    }
    emit("open");
    await nextTick();
    if (overlayRef.value && !overlayRef.value.contains(document.activeElement)) {
      const heading = overlayRef.value.querySelector<HTMLElement>("h1");
      (heading ?? overlayRef.value).focus({ preventScroll: true });
    }
  } else if (locked) {
    confirmDiscardVisible.value = false;
    lastInnerFocusedEl = null;
    detachEscListener();
    popFullscreenStack();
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
  detachEscListener();
  popFullscreenStack();
  if (locked) {
    releaseBodyScrollLock();
    locked = false;
  }
  confirmDiscardVisible.value = false;
  lastInnerFocusedEl = null;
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
      @focusin="handleInnerFocusIn"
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

  <t-dialog
    v-model:visible="confirmDiscardVisible"
    placement="center"
    :header="confirmDiscardTitle"
    :body="confirmDiscardMessage"
    cancel-btn="继续填写"
    :confirm-btn="{ content: '放弃当前填写', theme: 'danger' }"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="true"
    destroy-on-close
    attach="body"
    :z-index="2560"
    @confirm="confirmDiscardAndClose"
    @cancel="cancelDiscard"
    @close="handleDiscardDialogClose"
  />
</template>

<style scoped>
.jg-fullscreen-page {
  position: fixed;
  inset: 0;
  z-index: var(--jg-z-fullscreen-page);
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
  padding:
    max(var(--jg-layout-content-padding), env(safe-area-inset-top))
    max(var(--jg-layout-content-padding), env(safe-area-inset-right))
    max(var(--jg-layout-content-padding), env(safe-area-inset-bottom))
    max(var(--jg-layout-content-padding), env(safe-area-inset-left));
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
    padding:
      max(var(--jg-space-section), env(safe-area-inset-top))
      max(var(--jg-layout-content-padding-compact), env(safe-area-inset-right))
      max(var(--jg-space-xl), env(safe-area-inset-bottom))
      max(var(--jg-layout-content-padding-compact), env(safe-area-inset-left));
  }
}
</style>
