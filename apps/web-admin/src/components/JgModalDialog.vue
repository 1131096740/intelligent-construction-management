<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useFocusTrap } from "../lib/use-focus-trap";

export type JgModalDialogSize = "sm" | "md" | "lg" | "small" | "medium" | "large";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title: string;
    subtitle?: string;
    size?: JgModalDialogSize;
    dirty?: boolean;
    busy?: boolean;
    closeOnEsc?: boolean;
    closeOnOverlayClick?: boolean;
    destroyOnClose?: boolean;
    confirmDiscardTitle?: string;
    confirmDiscardMessage?: string;
    dialogClass?: string;
    ariaLabel?: string;
  }>(),
  {
    subtitle: "",
    size: "md",
    dirty: false,
    busy: false,
    closeOnEsc: true,
    closeOnOverlayClick: false,
    destroyOnClose: false,
    confirmDiscardTitle: "放弃当前填写？",
    confirmDiscardMessage: "当前窗口中有尚未保存的修改，关闭后已填写内容将丢失，确定要关闭吗？",
    dialogClass: "",
    ariaLabel: ""
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  close: [];
  open: [];
}>();

const bodyAnchorRef = ref<HTMLElement | null>(null);
const trapContainerRef = ref<HTMLElement | null>(null);
const confirmDiscardVisible = ref(false);
let lastBodyFocusedEl: HTMLElement | null = null;

const dialogWidth = computed(() => {
  if (props.size === "sm" || props.size === "small") {
    return "min(var(--jg-dialog-width-sm), 94vw)";
  }
  if (props.size === "lg" || props.size === "large") {
    return "min(var(--jg-dialog-width-lg), 94vw)";
  }
  return "min(var(--jg-dialog-width-md), 94vw)";
});

// Keep the outer trap alive while discard confirm is visible so previouslyFocused
// (the page trigger) is preserved until the dialog actually closes.
// Higher-overlay handling in useFocusTrap defers Esc/Tab to the body-attached confirm dialog.
const trapActive = computed(() => props.visible);

useFocusTrap({
  active: trapActive,
  containerRef: trapContainerRef,
  closeOnEscape: true,
  onEscape: () => {
    if (!props.closeOnEsc) return;
    requestClose();
  }
});

function syncTrapContainer() {
  const anchor = bodyAnchorRef.value;
  if (!anchor) {
    trapContainerRef.value = null;
    return;
  }
  trapContainerRef.value =
    typeof anchor.closest === "function"
      ? anchor.closest<HTMLElement>(".t-dialog") ?? anchor
      : anchor;
}

watch(
  () => props.visible,
  async (open, wasOpen) => {
    if (open) {
      if (!wasOpen) emit("open");
      await nextTick();
      syncTrapContainer();
      return;
    }
    confirmDiscardVisible.value = false;
    lastBodyFocusedEl = null;
    trapContainerRef.value = null;
  },
  { immediate: true }
);

function finishClose() {
  confirmDiscardVisible.value = false;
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

let closeEventHandledInTick = false;

function markCloseEventHandledInTick() {
  closeEventHandledInTick = true;
  queueMicrotask(() => {
    closeEventHandledInTick = false;
  });
}

function handleCloseBtnClick() {
  markCloseEventHandledInTick();
  requestClose();
}

function handleOverlayClick() {
  if (!props.closeOnOverlayClick || props.busy) return;
  markCloseEventHandledInTick();
  requestClose();
}

function handleEscKeydown() {
  if (!props.closeOnEsc || props.busy) return;
  markCloseEventHandledInTick();
  requestClose();
}

function handleDialogClose(context?: { trigger?: string }) {
  if (closeEventHandledInTick) return;
  if (context?.trigger === "close-btn") return;
  if (context?.trigger === "overlay" && !props.closeOnOverlayClick) return;
  if (context?.trigger === "esc" && !props.closeOnEsc) return;
  requestClose();
}

defineExpose({ requestClose });

function handleBodyFocusIn(event: FocusEvent) {
  const target = event.target;
  if (target && typeof target === "object" && typeof (target as HTMLElement).focus === "function") {
    lastBodyFocusedEl = target as HTMLElement;
  }
}

function restoreBodyFocusAfterDiscard() {
  const candidate = lastBodyFocusedEl;
  if (!candidate || !candidate.isConnected || typeof candidate.focus !== "function") return;
  void nextTick(() => {
    if (props.visible && !confirmDiscardVisible.value && candidate.isConnected) {
      candidate.focus({ preventScroll: true });
    }
  });
}

function confirmDiscardAndClose() {
  confirmDiscardVisible.value = false;
  lastBodyFocusedEl = null;
  finishClose();
}

function cancelDiscard() {
  confirmDiscardVisible.value = false;
  restoreBodyFocusAfterDiscard();
}

function handleDiscardDialogClose() {
  if (!confirmDiscardVisible.value) return;
  confirmDiscardVisible.value = false;
  restoreBodyFocusAfterDiscard();
}
</script>

<template>
  <t-dialog
    :visible="visible"
    placement="center"
    :width="dialogWidth"
    :class="['jg-modal-dialog-ctx', dialogClass]"
    dialog-class-name="jg-modal-dialog"
    :close-btn="!busy"
    :close-on-overlay-click="closeOnOverlayClick && !busy"
    :close-on-esc-keydown="false"
    :footer="Boolean($slots.footer)"
    :destroy-on-close="destroyOnClose"
    :aria-label="ariaLabel || title"
    attach="body"
    @close-btn-click="handleCloseBtnClick"
    @overlay-click="handleOverlayClick"
    @esc-keydown="handleEscKeydown"
    @close="handleDialogClose"
  >
    <template #header>
      <div class="jg-modal-dialog__header">
        <div class="jg-modal-dialog__heading">
          <h2 class="jg-modal-dialog__title">
            {{ title }}
          </h2>
          <p
            v-if="subtitle"
            class="jg-modal-dialog__subtitle"
          >
            {{ subtitle }}
          </p>
        </div>
        <div
          v-if="$slots['header-extra']"
          class="jg-modal-dialog__header-extra"
        >
          <slot name="header-extra" />
        </div>
      </div>
    </template>

    <div
      ref="bodyAnchorRef"
      class="jg-modal-dialog__body"
      @focusin="handleBodyFocusIn"
    >
      <slot />
    </div>

    <template
      v-if="$slots.footer"
      #footer
    >
      <div class="jg-modal-dialog__footer">
        <slot name="footer" />
      </div>
    </template>
  </t-dialog>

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
.jg-modal-dialog__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  width: 100%;
  min-width: 0;
  padding-right: var(--jg-space-xl);
}

.jg-modal-dialog__heading {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-modal-dialog__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-card-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  overflow-wrap: anywhere;
}

.jg-modal-dialog__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-modal-dialog__header-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  flex: 0 0 auto;
}

.jg-modal-dialog__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}

.jg-modal-dialog__footer {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  width: 100%;
  background: var(--jg-color-bg-surface);
}

:global(.t-dialog__ctx.jg-modal-dialog-ctx .t-dialog__body) {
  min-height: 0;
  overflow-y: auto;
}

@media (max-width: 767px) {
  .jg-modal-dialog__header {
    padding-right: var(--jg-space-lg);
  }

  :global(.t-dialog__ctx.jg-modal-dialog-ctx .t-dialog__position) {
    align-items: flex-end;
    padding: 0;
  }

  :global(.t-dialog__ctx.jg-modal-dialog-ctx .t-dialog.jg-modal-dialog) {
    width: 100% !important;
    max-width: 100vw;
    max-height: var(--jg-visible-height, 100dvh);
    margin: 0;
    padding: var(--jg-space-md) var(--jg-space-lg) max(var(--jg-space-md), env(safe-area-inset-bottom));
    border-radius: var(--jg-radius-overlay) var(--jg-radius-overlay) 0 0;
  }

  :global(.t-dialog__ctx.jg-modal-dialog-ctx .t-dialog.jg-modal-dialog .t-dialog__body) {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  :global(.t-dialog__ctx.jg-modal-dialog-ctx .t-dialog.jg-modal-dialog .t-dialog__footer) {
    position: sticky;
    bottom: 0;
    background: var(--jg-color-bg-surface);
    padding-bottom: 0;
  }

  :global(html[data-keyboard="open"] .t-dialog__ctx.jg-modal-dialog-ctx .t-dialog.jg-modal-dialog) {
    padding-bottom: var(--jg-space-md);
  }
}
</style>
