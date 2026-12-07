<template>
  <AuthPageShell
    area="账号签名"
    title="手机手写签名"
    :show-back="false"
    :show-filing="false"
    :show-background="false"
  >
    <div class="handwritten-signature-content">
      <p v-if="loading" role="status">正在验证签名二维码</p>
      <JgSignaturePanel
        v-if="ready && !completed && handoffActionEnabled('complete_canvas_signature_handoff')"
        preview-url=""
        :busy="busy"
        :save-error="messageTone === 'error' ? message : ''"
        @save="complete"
      />
      <t-alert
        v-if="message"
        :theme="messageTone"
        :message="message"
      />
    </div>
  </AuthPageShell>
</template>

<script setup lang="ts">
import { onMounted, ref, shallowRef } from "vue";
import { useRoute } from "vue-router";
import { completeCanvasSignatureHandoff, getCanvasSignatureHandoff } from "../../api/core-flow-read.api";
import { formatUnknownApiError } from "../../api/error-message";
import JgSignaturePanel from "../../components/JgSignaturePanel.vue";
import AuthPageShell from "../login/AuthPageShell.vue";

const route = useRoute();
const token = typeof route.query.handoff === "string" ? route.query.handoff : "";
const busy = ref(false);
const loading = ref(true);
const ready = ref(false);
const completed = ref(false);
const handoffAvailableActions = shallowRef<Array<"complete_canvas_signature_handoff"> | null>(null);
const message = ref("");
const messageTone = ref<"error" | "success">("error");
let handoffCompletionPromise: Promise<void> | null = null;

function handoffActionEnabled(key: "complete_canvas_signature_handoff") {
  return handoffAvailableActions.value !== null
    && handoffAvailableActions.value.includes(key);
}

onMounted(async () => {
  try {
    if (!token) {
      message.value = "签名二维码无效或已失效，请在电脑端重新生成。";
      return;
    }
    const handoff = await getCanvasSignatureHandoff(token);
    handoffAvailableActions.value = handoff.availableActions;
    if (handoff.completedAt) {
      completed.value = true;
      messageTone.value = "success";
      message.value = "该二维码已完成手写签名，请回到电脑端继续。";
    } else {
      ready.value = handoffActionEnabled("complete_canvas_signature_handoff");
      if (!ready.value) message.value = "当前二维码无法签名，请在电脑端重新生成。";
    }
  } catch (error) {
    message.value = formatUnknownApiError(error, "签名二维码已失效，请在电脑端重新生成。");
  } finally {
    loading.value = false;
  }
});

function complete(file: File) {
  if (handoffCompletionPromise) return handoffCompletionPromise;
  busy.value = true;
  const request = completeCanvasSignatureHandoff(token, file);
  handoffCompletionPromise = request
    .then(() => {
      completed.value = true;
      handoffAvailableActions.value = null;
      messageTone.value = "success";
      message.value = "手写签名已完成，请回到电脑端继续。";
    })
    .catch((error: unknown) => {
      message.value = `签名未保存，笔迹已保留。${formatUnknownApiError(error, "保存手写签名失败，请重试。")}`;
    })
    .finally(() => {
      busy.value = false;
      handoffCompletionPromise = null;
    });
  return handoffCompletionPromise;
}
</script>

<style scoped>
.handwritten-signature-content {
  display: grid;
  gap: var(--jg-space-md);
  min-width: 0;
}

.handwritten-signature-content > p {
  margin: 0;
  color: var(--jg-color-text-secondary);
}

.handwritten-signature-content :deep(.jg-signature-panel__hint:first-child) {
  box-sizing: border-box;
  width: 100%;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-muted);
}
</style>
