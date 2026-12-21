<script setup lang="ts">
import { computed, ref } from "vue";
import JgModalDialog from "./JgModalDialog.vue";

export type JgSlideDrawerSize = "medium" | "large" | "wide" | "xl";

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
    confirmLeaveMessage: "当前表单中有尚未保存的修改，关闭后已填写内容将丢失，确定要关闭吗？",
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

const modalRef = ref<{ requestClose?: () => void }>();
const modalSize = computed(() =>
  props.size === "wide" || props.size === "xl" ? "large" : props.size
);
const sizeClass = computed(() => {
  if (props.size === "wide") return "jg-slide-drawer--wide";
  if (props.size === "xl") return "jg-slide-drawer--xl";
  return "";
});
const mergedDialogClass = computed(() =>
  ["jg-slide-drawer", sizeClass.value, props.drawerClass].filter(Boolean).join(" ")
);
defineExpose({
  requestClose: () => modalRef.value?.requestClose?.()
});
</script>

<template>
  <JgModalDialog
    ref="modalRef"
    :visible="visible"
    :title="title"
    :subtitle="subtitle"
    :size="modalSize"
    :dirty="dirty"
    :busy="busy"
    :close-on-overlay-click="closeOnOverlayClick"
    :close-on-esc="closeOnEsc"
    :confirm-discard-title="confirmLeaveTitle"
    :confirm-discard-message="confirmLeaveMessage"
    :dialog-class="mergedDialogClass"
    :aria-label="ariaLabel"
    :destroy-on-close="destroyOnClose"
    @update:visible="(value) => emit('update:visible', value)"
    @close="emit('close')"
    @open="emit('open')"
  >
    <template
      v-if="$slots['header-extra']"
      #header-extra
    >
      <div class="jg-slide-drawer__header-extra">
        <slot name="header-extra" />
      </div>
    </template>

    <div class="jg-slide-drawer__body">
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
  </JgModalDialog>
</template>

<style scoped>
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

@media (min-width: 768px) {
  :global(.t-dialog__ctx.jg-modal-dialog-ctx.jg-slide-drawer--wide .t-dialog.jg-modal-dialog) {
    width: min(1280px, 96vw) !important;
    max-width: 96vw;
  }

  :global(.t-dialog__ctx.jg-modal-dialog-ctx.jg-slide-drawer--xl .t-dialog.jg-modal-dialog) {
    width: min(1440px, 96vw) !important;
    max-width: 96vw;
  }
}
</style>
