<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useFocusTrap } from "../lib/use-focus-trap";

export type JgSlideDrawerSize = "medium" | "large";

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title: string;
    subtitle?: string;
    size?: JgSlideDrawerSize;
    dirty?: boolean;
    busy?: boolean;
    closeOnOverlayClick?: boolean;
    closeOnEsc?: boolean;
    confirmLeaveTitle?: string;
    confirmLeaveMessage?: string;
    drawerClass?: string;
    ariaLabel?: string;
    destroyOnClose?: boolean;
  }>(),
  {
    subtitle: "",
    size: "medium",
    dirty: false,
    busy: false,
    closeOnOverlayClick: true,
    closeOnEsc: true,
    confirmLeaveTitle: "放弃未保存的内容？",
    confirmLeaveMessage: "当前抽屉中有尚未保存的修改，关闭后已填写内容将丢失，确定要关闭吗？",
    drawerClass: "",
    ariaLabel: "",
    destroyOnClose: false
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  close: [];
  open: [];
}>();

const bodyAnchorRef = ref<HTMLElement | null>(null);
const trapContainerRef = ref<HTMLElement | null>(null);
const confirmLeaveVisible = ref(false);
const isMobile = ref(false);

let mobileMediaQuery: MediaQueryList | null = null;
let mobileListener: ((event: MediaQueryListEvent) => void) | null = null;

function syncIsMobile() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    isMobile.value = false;
    return;
  }
  mobileMediaQuery = window.matchMedia("(max-width: 767px)");
  isMobile.value = mobileMediaQuery.matches;
  mobileListener = (event: MediaQueryListEvent) => {
    isMobile.value = event.matches;
  };
  if (typeof mobileMediaQuery.addEventListener === "function") {
    mobileMediaQuery.addEventListener("change", mobileListener);
  }
}

onMounted(() => {
  syncIsMobile();
});

onBeforeUnmount(() => {
  if (mobileMediaQuery && mobileListener && typeof mobileMediaQuery.removeEventListener === "function") {
    mobileMediaQuery.removeEventListener("change", mobileListener);
  }
  mobileMediaQuery = null;
  mobileListener = null;
});

const drawerSize = computed(() => {
  if (isMobile.value) return "100%";
  return props.size === "large" ? "800px" : "640px";
});

const trapActive = computed(() => props.visible && !confirmLeaveVisible.value);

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
      ? anchor.closest<HTMLElement>(".t-drawer__content-wrapper") ?? anchor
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
    confirmLeaveVisible.value = false;
    trapContainerRef.value = null;
  },
  { immediate: true }
);

function finishClose() {
  confirmLeaveVisible.value = false;
  emit("update:visible", false);
  emit("close");
}

function requestClose() {
  if (props.busy || confirmLeaveVisible.value) return;
  if (props.dirty) {
    confirmLeaveVisible.value = true;
    return;
  }
  finishClose();
}

function handleOverlayClick() {
  if (!props.closeOnOverlayClick) return;
  requestClose();
}

function handleEscKeydown() {
  if (!props.closeOnEsc) return;
  requestClose();
}

function handleDrawerClose(context?: { trigger?: string }) {
  if (context?.trigger === "overlay" && !props.closeOnOverlayClick) return;
  if (context?.trigger === "esc" && !props.closeOnEsc) return;
  requestClose();
}

function confirmDiscardAndClose() {
  confirmLeaveVisible.value = false;
  finishClose();
}

function cancelDiscard() {
  confirmLeaveVisible.value = false;
}
</script>

<template>
  <t-drawer
    :visible="visible"
    placement="right"
    :size="drawerSize"
    :class="['jg-slide-drawer', drawerClass]"
    :close-btn="!busy"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="false"
    :footer="Boolean($slots.footer)"
    :destroy-on-close="destroyOnClose"
    :aria-label="ariaLabel || title"
    attach="body"
    @close-btn-click="requestClose"
    @overlay-click="handleOverlayClick"
    @esc-keydown="handleEscKeydown"
    @close="handleDrawerClose"
  >
    <template #header>
      <div class="jg-slide-drawer__header">
        <div class="jg-slide-drawer__heading">
          <h2 class="jg-slide-drawer__title">
            {{ title }}
          </h2>
          <p
            v-if="subtitle"
            class="jg-slide-drawer__subtitle"
          >
            {{ subtitle }}
          </p>
        </div>
        <div
          v-if="$slots['header-extra']"
          class="jg-slide-drawer__header-extra"
        >
          <slot name="header-extra" />
        </div>
      </div>
    </template>

    <div
      ref="bodyAnchorRef"
      class="jg-slide-drawer__body"
    >
      <slot />
    </div>

    <template
      v-if="$slots.footer"
      #footer
    >
      <div class="jg-slide-drawer__footer">
        <slot name="footer" />
      </div>
    </template>
  </t-drawer>

  <t-dialog
    v-model:visible="confirmLeaveVisible"
    :header="confirmLeaveTitle"
    :body="confirmLeaveMessage"
    :confirm-btn="{ content: '放弃修改并关闭', theme: 'danger' }"
    cancel-btn="继续填写"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="true"
    destroy-on-close
    @confirm="confirmDiscardAndClose"
    @cancel="cancelDiscard"
  />
</template>

<style scoped>
.jg-slide-drawer__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  width: 100%;
  min-width: 0;
  padding-right: var(--jg-space-xl);
}

.jg-slide-drawer__heading {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.jg-slide-drawer__title {
  margin: 0;
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  overflow-wrap: anywhere;
}

.jg-slide-drawer__subtitle {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-body);
  overflow-wrap: anywhere;
}

.jg-slide-drawer__header-extra {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  flex: 0 0 auto;
}

.jg-slide-drawer__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  min-width: 0;
  container-name: jg-slide-drawer;
  container-type: inline-size;
}

.jg-slide-drawer__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  width: 100%;
}

@media (max-width: 767px) {
  .jg-slide-drawer__header {
    padding-right: var(--jg-space-lg);
  }
}
</style>
