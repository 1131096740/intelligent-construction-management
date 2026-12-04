<script setup lang="ts">
import { defineAsyncComponent, nextTick, onBeforeUnmount, ref } from "vue";
import { downloadPrivateFileByTicket } from "../../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../../api/error-message";

const LayoutPdfPreview = defineAsyncComponent(() => import("../../../components/files/LayoutPdfPreview.vue"));
const props = defineProps<{ fileId: string; fileName: string }>();
const visible = ref(false);
const loading = ref(false);
const error = ref("");
const url = ref("");
const reader = ref<HTMLElement | null>(null);
let request = 0;
let opener: HTMLElement | null = null;

function release() {
  request += 1;
  visible.value = false;
  if (url.value) URL.revokeObjectURL(url.value);
  url.value = "";
}

async function close() {
  release();
  await nextTick();
  opener?.focus();
}

async function readOriginal(event: MouseEvent) {
  opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const attempt = ++request;
  visible.value = true;
  loading.value = true;
  error.value = "";
  await nextTick();
  if (request !== attempt) return;
  reader.value?.querySelector("button")?.focus();
  try {
    const result = await downloadPrivateFileByTicket(
      props.fileId, { accessMode: "preview" }, "pdf-blob"
    );
    if (request === attempt && result) url.value = URL.createObjectURL(result.blob);
  } catch (cause) {
    if (request === attempt) error.value = formatUnknownApiError(cause, "原件读取失败，请关闭后重试。");
  } finally {
    if (request === attempt) loading.value = false;
  }
}

onBeforeUnmount(release);
</script>

<template>
  <t-button
    variant="outline"
    size="small"
    @click="readOriginal"
  >
    查看原件
  </t-button>
  <t-dialog
    :visible="visible"
    header="阅读原件"
    width="min(94vw, 900px)"
    :footer="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    @close="close"
  >
    <div
      ref="reader"
      class="original-reader"
      role="dialog"
      aria-label="阅读原件"
      aria-modal="true"
    >
      <div class="original-reader-head">
        <strong>{{ fileName }}</strong>
        <t-button
          variant="text"
          size="small"
          @click="close"
        >
          关闭原件阅读
        </t-button>
      </div>
      <p
        v-if="loading"
        role="status"
      >
        正在读取原件…
      </p>
      <t-alert
        v-else-if="error"
        role="alert"
        theme="error"
        :message="error"
      />
      <LayoutPdfPreview
        v-else-if="url"
        :url="url"
        :context-label="fileName"
        allow-zoom
      />
    </div>
  </t-dialog>
</template>

<style scoped>
.original-reader {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.original-reader-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  overflow-wrap: anywhere;
}

</style>
