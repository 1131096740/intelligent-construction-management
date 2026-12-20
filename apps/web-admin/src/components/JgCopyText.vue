<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { copyTextToClipboard, isCopyableBusinessText } from "../lib/clipboard";
import { toastSuccess, toastWarning } from "../lib/feedback-toast";
import JgNavIcon from "./JgNavIcon.vue";

const props = withDefaults(defineProps<{
  text?: string | null;
  displayText?: string | null;
  label?: string;
  mono?: boolean;
  emptyText?: string;
  stopPropagation?: boolean;
  showToast?: boolean;
}>(), {
  text: "",
  displayText: undefined,
  label: "",
  mono: true,
  emptyText: "—",
  stopPropagation: true,
  showToast: false
});

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const normalizedText = computed(() => (typeof props.text === "string" ? props.text.trim() : ""));
const canCopy = computed(() => isCopyableBusinessText(normalizedText.value));
const visibleText = computed(() => {
  const custom = typeof props.displayText === "string" ? props.displayText.trim() : "";
  if (custom) return custom;
  return normalizedText.value || props.emptyText;
});
const copyAriaLabel = computed(() => {
  const target = props.label ? `${props.label}：${normalizedText.value}` : normalizedText.value;
  return copied.value ? `已复制${target}` : `复制${target}`;
});
const tooltipContent = computed(() =>
  copied.value ? "已复制" : props.label ? `复制${props.label}` : "点击复制"
);

async function handleCopy(event: MouseEvent) {
  if (props.stopPropagation) {
    event.stopPropagation();
  }
  if (!canCopy.value) return;
  const ok = await copyTextToClipboard(normalizedText.value);
  if (!ok) {
    toastWarning("当前浏览器暂不支持自动复制，请手动选中复制");
    return;
  }
  copied.value = true;
  if (resetTimer) clearTimeout(resetTimer);
  resetTimer = setTimeout(() => {
    copied.value = false;
  }, 1500);
  if (props.showToast) {
    toastSuccess(props.label ? `已复制${props.label}` : "已复制");
  }
}

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer);
});
</script>

<template>
  <span class="jg-copy-text">
    <span
      class="jg-copy-text__value"
      :class="{ 'jg-mono-code': mono }"
    >{{ visibleText }}</span>
    <t-tooltip
      v-if="canCopy"
      :content="tooltipContent"
      placement="top"
    >
      <t-button
        class="jg-copy-text__trigger"
        :class="{ 'jg-copy-text__trigger--copied': copied }"
        variant="text"
        size="small"
        :title="tooltipContent"
        :aria-label="copyAriaLabel"
        @click="handleCopy"
      >
        <span class="jg-copy-text__trigger-inner">
          <JgNavIcon
            :name="copied ? 'check' : 'copy'"
            :size="13"
          />
        </span>
      </t-button>
    </t-tooltip>
  </span>
</template>

<style scoped>
.jg-copy-text {
  display: inline-flex;
  align-items: center;
  gap: var(--jg-space-xs);
  max-width: 100%;
  min-width: 0;
  vertical-align: middle;
}

.jg-copy-text__value {
  min-width: 0;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.jg-copy-text__trigger {
  position: relative;
  flex: 0 0 auto;
  height: auto;
  min-height: 24px;
  min-width: 24px;
  padding: 2px var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  border-radius: var(--jg-radius-control);
  overflow: visible;
  transition: color var(--jg-transition-fast), background-color var(--jg-transition-fast);
}

.jg-copy-text__trigger:hover,
.jg-copy-text__trigger:focus-visible {
  color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}

.jg-copy-text__trigger--copied,
.jg-copy-text__trigger--copied:hover {
  color: var(--jg-color-success);
  background: var(--jg-color-bg-success-soft);
}

.jg-copy-text__trigger-inner {
  display: inline-flex;
  align-items: center;
}

@media (max-width: 767px), (pointer: coarse) {
  .jg-copy-text__trigger {
    min-width: 36px;
    min-height: 36px;
    padding: var(--jg-space-xs);
    margin-block: calc(var(--jg-space-xs) * -1);
  }

  .jg-copy-text__trigger::before {
    content: "";
    position: absolute;
    inset: 50% auto auto 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
}
</style>
