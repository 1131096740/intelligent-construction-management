<template>
  <section
    class="jg-signature-handoff"
    aria-label="扫码手写签名"
  >
    <p>请使用手机扫描二维码，并以当前同一账号完成手写签名。二维码五分钟内有效，仅可完成一次。</p>
    <t-alert
      v-if="isLocalOrigin"
      theme="info"
      message="当前页面为本地地址，手机需通过可访问的域名或局域网地址扫码打开。"
    />
    <div class="jg-signature-handoff__controls">
      <t-button
        v-if="signatureActionEnabled('create_canvas_signature_handoff')"
        :theme="qrCodeUrl && !expired ? 'default' : 'primary'"
        :variant="qrCodeUrl && !expired ? 'outline' : 'base'"
        :loading="creatingHandoff"
        @click="createAuthorizedCanvasSignatureHandoff"
      >
        {{ qrCodeUrl ? "重新生成二维码" : "生成手写签名二维码" }}
      </t-button>
      <t-button
        v-if="handoffUrl && !expired && !completed"
        variant="outline"
        @click="copyHandoffLink"
      >
        复制签名链接
      </t-button>
    </div>
    <div
      v-if="qrCodeUrl"
      class="jg-signature-handoff__qr-card"
    >
      <img
        :src="qrCodeUrl"
        alt="手机手写签名二维码"
        :class="{ 'jg-signature-handoff__qr-expired': expired }"
      >
      <div
        v-if="!completed"
        class="jg-signature-handoff__meta"
        role="status"
        aria-live="polite"
      >
        <span
          v-if="expired"
          class="jg-signature-handoff__expired-text"
        >二维码已过期，请点击「重新生成二维码」获取新码</span>
        <span
          v-else
          class="jg-signature-handoff__countdown"
        >有效倒计时：{{ countdownLabel }}</span>
      </div>
    </div>
    <t-alert
      v-if="copyNotice"
      :theme="copyNoticeTone"
      :message="copyNotice"
    />
    <t-alert
      v-if="message"
      :theme="completed ? 'success' : 'warning'"
      :message="message"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { toDataURL } from "qrcode";
import {
  createCanvasSignatureHandoff,
  getCanvasSignatureCapabilities,
  getCanvasSignatureHandoff
} from "../api/core-flow-read.api";

const emit = defineEmits<{ completed: [] }>();
const qrCodeUrl = ref("");
const handoffUrl = ref("");
const message = ref("");
const copyNotice = ref("");
const copyNoticeTone = ref<"success" | "warning">("success");
const completed = ref(false);
const creatingHandoff = ref(false);
const expiresAtMs = ref(0);
const nowMs = ref(Date.now());
const signatureAvailableActions = shallowRef<Array<
  "upload_canvas_signature" | "create_canvas_signature_handoff"
> | null>(null);
let timer: number | undefined;
let countdownTimer: number | undefined;
let token = "";
let createHandoffPromise: Promise<void> | null = null;
let handoffGeneration = 0;
let refreshInFlightGeneration: number | null = null;
let disposed = false;

function isCurrentHandoff(generation: number, activeToken: string) {
  return !disposed && generation === handoffGeneration && activeToken === token;
}

const remainingSeconds = computed(() => {
  if (!expiresAtMs.value) return 0;
  return Math.max(0, Math.ceil((expiresAtMs.value - nowMs.value) / 1000));
});
const expired = computed(() => Boolean(qrCodeUrl.value) && !completed.value && remainingSeconds.value <= 0);
const countdownLabel = computed(() => {
  const mins = Math.floor(remainingSeconds.value / 60);
  const secs = remainingSeconds.value % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
});
const isLocalOrigin = computed(() => {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
});

function signatureActionEnabled(key: "create_canvas_signature_handoff") {
  return signatureAvailableActions.value !== null
    && signatureAvailableActions.value.includes(key);
}

function stopTimers() {
  window.clearInterval(timer);
  timer = undefined;
  window.clearInterval(countdownTimer);
  countdownTimer = undefined;
}

async function refresh() {
  if (disposed || !token || completed.value || expired.value) return;
  const generation = handoffGeneration;
  const activeToken = token;
  if (refreshInFlightGeneration === generation) return;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  refreshInFlightGeneration = generation;
  try {
    const handoff = await getCanvasSignatureHandoff(activeToken);
    if (!isCurrentHandoff(generation, activeToken)) return;
    if (!handoff.completedAt) return;
    completed.value = true;
    message.value = "手机端已完成手写签名，现在起可用于之后的审批。";
    stopTimers();
    emit("completed");
  } catch (error) {
    if (!isCurrentHandoff(generation, activeToken)) return;
    message.value = error instanceof Error ? error.message : "签名二维码已失效，请点击「重新生成二维码」。";
    stopTimers();
  } finally {
    if (refreshInFlightGeneration === generation) {
      refreshInFlightGeneration = null;
    }
  }
}

async function copyHandoffLink() {
  if (!handoffUrl.value) return;
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      throw new Error("当前浏览器不支持自动复制");
    }
    await navigator.clipboard.writeText(handoffUrl.value);
    copyNoticeTone.value = "success";
    copyNotice.value = "签名链接已复制，可在手机浏览器中打开。";
  } catch {
    copyNoticeTone.value = "warning";
    copyNotice.value = "复制失败，请直接使用手机扫描二维码。";
  }
}

function handleVisibilityChange() {
  if (disposed) return;
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    nowMs.value = Date.now();
    void refresh();
  }
}

async function loadCanvasSignatureCapabilities() {
  try {
    const capability = await getCanvasSignatureCapabilities();
    if (disposed) return;
    signatureAvailableActions.value = capability.availableActions;
  } catch (error) {
    if (disposed) return;
    message.value = error instanceof Error ? error.message : "签名二维码生成失败，请重试。";
  }
}

function createAuthorizedCanvasSignatureHandoff() {
  if (createHandoffPromise) return createHandoffPromise;
  creatingHandoff.value = true;
  message.value = "";
  copyNotice.value = "";
  const request = createCanvasSignatureHandoff();
  createHandoffPromise = request
    .then(async (handoff) => {
      if (disposed) return;
      stopTimers();
      const generation = ++handoffGeneration;
      refreshInFlightGeneration = null;
      token = handoff.token;
      completed.value = false;
      message.value = "";
      const targetUrl = new URL(`/手写签名?handoff=${encodeURIComponent(token)}`, window.location.origin).toString();
      handoffUrl.value = targetUrl;
      const nextQrCodeUrl = await toDataURL(targetUrl, { margin: 1, width: 240 });
      if (!isCurrentHandoff(generation, handoff.token)) return;
      qrCodeUrl.value = nextQrCodeUrl;
      const parsedExpires = Date.parse(handoff.expiresAt);
      expiresAtMs.value = Number.isFinite(parsedExpires) ? parsedExpires : Date.now() + 5 * 60_000;
      nowMs.value = Date.now();
      countdownTimer = window.setInterval(() => {
        if (!isCurrentHandoff(generation, handoff.token)) return;
        nowMs.value = Date.now();
        if (remainingSeconds.value <= 0 && !completed.value) {
          stopTimers();
        }
      }, 1_000);
      timer = window.setInterval(refresh, 5_000);
    })
    .catch((error: unknown) => {
      if (disposed) return;
      message.value = error instanceof Error ? error.message : "签名二维码生成失败，请重试。";
    })
    .finally(() => {
      creatingHandoff.value = false;
      createHandoffPromise = null;
    });
  return createHandoffPromise;
}

onMounted(() => {
  void loadCanvasSignatureCapabilities();
  document.addEventListener("visibilitychange", handleVisibilityChange);
});
onBeforeUnmount(() => {
  disposed = true;
  handoffGeneration += 1;
  refreshInFlightGeneration = null;
  stopTimers();
  document.removeEventListener("visibilitychange", handleVisibilityChange);
});
</script>

<style scoped>
.jg-signature-handoff { display: grid; gap: var(--jg-space-md); justify-items: start; }
.jg-signature-handoff p { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.jg-signature-handoff__controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.jg-signature-handoff__qr-card { display: grid; gap: var(--jg-space-xs); justify-items: start; }
.jg-signature-handoff img { width: 220px; max-width: 100%; border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); background: var(--jg-color-bg-surface); }
.jg-signature-handoff__qr-expired { opacity: 0.28; filter: grayscale(1); }
.jg-signature-handoff__meta { font-size: var(--jg-font-size-meta); font-variant-numeric: tabular-nums; }
.jg-signature-handoff__countdown { color: var(--jg-color-text-secondary); }
.jg-signature-handoff__expired-text { color: var(--jg-color-danger); }
</style>
