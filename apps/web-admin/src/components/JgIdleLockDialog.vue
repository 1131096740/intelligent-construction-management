<template>
  <t-dialog
    :visible="visible"
    attach="body"
    :header="dialogHeader"
    placement="center"
    :z-index="2700"
    :closable="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="false"
    :footer="false"
    :destroy-on-close="true"
    width="420px"
    class="jg-idle-lock-dialog"
  >
    <div class="jg-idle-lock-body">
      <div class="jg-idle-lock-user">
        <span class="jg-idle-lock-avatar" aria-hidden="true">{{ userInitial }}</span>
        <div class="jg-idle-lock-meta">
          <strong>{{ userName }}</strong>
          <span class="jg-idle-lock-phone">{{ maskedPhone }}</span>
        </div>
      </div>

      <p class="jg-idle-lock-notice">
        {{ noticeText }}
      </p>

      <form
        v-if="!twoFactorState"
        class="jg-idle-lock-form"
        @submit.prevent="submitUnlock"
      >
        <label class="jg-idle-lock-field">
          <span>当前登录密码</span>
          <t-input
            :key="passwordInputKey"
            v-model="password"
            type="password"
            placeholder="请输入当前账号密码"
            autocomplete="current-password"
            :disabled="busy"
            @compositionstart="imeGuard.onCompositionStart"
            @compositionend="imeGuard.onCompositionEnd"
            @keydown="handleImeEnterKeydown"
            @enter="handlePasswordEnter"
          />
        </label>

        <t-alert
          v-if="errorMessage"
          theme="error"
          :message="errorMessage"
        />

        <div class="jg-idle-lock-actions">
          <t-button
            theme="primary"
            type="submit"
            block
            :loading="busy"
          >
            {{ submitLabel }}
          </t-button>
          <t-button
            theme="danger"
            variant="outline"
            block
            :disabled="busy"
            @click="$emit('logout')"
          >
            {{ logoutLabel }}
          </t-button>
        </div>
      </form>

      <form
        v-else
        class="jg-idle-lock-form"
        @submit.prevent="submitTwoFactor"
      >
        <p class="jg-idle-lock-2fa-hint">
          已向 {{ twoFactorState.maskedPhone }} 发送 6 位短信验证码，请输入验证码完成原位恢复。
        </p>

        <label class="jg-idle-lock-field">
          <span>短信验证码</span>
          <div class="jg-idle-lock-2fa-row">
            <t-input
              v-model="twoFactorCode"
              placeholder="请输入 6 位数字验证码"
              autocomplete="one-time-code"
              inputmode="numeric"
              :maxlength="6"
              :disabled="busy"
              @compositionstart="imeGuard.onCompositionStart"
              @compositionend="imeGuard.onCompositionEnd"
              @keydown="handleImeEnterKeydown"
              @enter="handleTwoFactorEnter"
            />
            <t-button
              variant="outline"
              :disabled="busy || resending || resendCooldown > 0"
              :loading="resending"
              @click="handleResendCode"
            >
              {{ resendCooldown > 0 ? `${resendCooldown}秒后重发` : "重新发送" }}
            </t-button>
          </div>
        </label>

        <t-alert
          v-if="errorMessage"
          theme="error"
          :message="errorMessage"
        />

        <div class="jg-idle-lock-actions">
          <t-button
            theme="primary"
            type="submit"
            block
            :loading="busy"
          >
            验证并恢复工作
          </t-button>
          <t-button
            variant="outline"
            block
            :disabled="busy"
            @click="cancelTwoFactor"
          >
            返回重新输入密码
          </t-button>
          <t-button
            theme="danger"
            variant="text"
            block
            :disabled="busy"
            @click="$emit('logout')"
          >
            切换账号 / 退出登录
          </t-button>
        </div>
      </form>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { AuthRequestError, TwoFactorChallengeError, useAuthStore } from "../auth/auth.store";
import { formatUnknownApiError } from "../api/error-message";
import { createImeCompositionGuard } from "../lib/ime";

export type LockDialogMode = "idle" | "manual" | "session_expired";

interface TwoFactorChallengeState {
  challengeToken: string;
  maskedPhone: string;
}

const props = withDefaults(defineProps<{
  visible: boolean;
  mode?: LockDialogMode;
  userName: string;
  userPhone?: string | null;
}>(), {
  mode: "idle"
});

const emit = defineEmits<{
  (event: "unlocked"): void;
  (event: "logout"): void;
}>();

const auth = useAuthStore();
const password = ref("");
const passwordInputKey = ref(0);
const twoFactorState = ref<TwoFactorChallengeState | null>(null);
const twoFactorCode = ref("");
const resendCooldown = ref(0);
const resending = ref(false);
const busy = ref(false);
const errorMessage = ref("");
const imeGuard = createImeCompositionGuard();
let cooldownTimer: ReturnType<typeof setInterval> | undefined;

const isSessionExpiredMode = computed(() => props.mode === "session_expired");
const isManualMode = computed(() => props.mode === "manual");
const dialogHeader = computed(() => {
  if (isSessionExpiredMode.value) return "登录状态已过期，请验证密码继续";
  if (isManualMode.value) return "屏幕已手动锁定";
  return "屏幕已自动锁定";
});
const noticeText = computed(() => {
  if (isSessionExpiredMode.value) {
    return "为保护业务数据安全，当前页面业务视图已隐藏。请输入登录密码重新验证，解锁后将重新加载当前页面（已保存的草稿不受影响，未保存的页面输入需重新填写）；如需更换账号，可点击下方按钮退出重新登录。";
  }
  if (isManualMode.value) {
    return "为防止办公电脑无人值守导致财务资料泄露，屏幕已锁定并保护隐藏当前页面。请输入当前登录密码，解锁后将重新加载当前页面继续工作。";
  }
  return "为防止办公电脑无人值守导致财务资料泄露，系统已自动锁屏并保护隐藏当前页面。请输入登录密码，解锁后将重新加载当前页面继续工作。";
});
const submitLabel = computed(() =>
  isSessionExpiredMode.value ? "重新验证并继续" : "解锁继续工作"
);
const logoutLabel = computed(() =>
  isSessionExpiredMode.value ? "切换账号 / 退出登录" : "安全退出登录"
);

const userInitial = computed(() => (props.userName?.trim() || "用").slice(0, 1));
const maskedPhone = computed(() => {
  const digits = (props.userPhone ?? "").replace(/\D/gu, "");
  if (digits.length >= 7) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  return props.userPhone || "当前账号";
});

function clearCooldownTimer() {
  if (cooldownTimer !== undefined) {
    clearInterval(cooldownTimer);
    cooldownTimer = undefined;
  }
}

function startResendCooldown(seconds: number) {
  clearCooldownTimer();
  resendCooldown.value = Math.max(0, Math.floor(seconds));
  if (resendCooldown.value <= 0) return;
  cooldownTimer = setInterval(() => {
    if (resendCooldown.value <= 1) {
      resendCooldown.value = 0;
      clearCooldownTimer();
    } else {
      resendCooldown.value -= 1;
    }
  }, 1000);
}

function resetDialogState() {
  clearCooldownTimer();
  password.value = "";
  twoFactorState.value = null;
  twoFactorCode.value = "";
  resendCooldown.value = 0;
  errorMessage.value = "";
  imeGuard.reset();
}

watch(
  () => [props.visible, props.mode] as const,
  ([isOpen, nextMode], prev) => {
    const wasOpen = prev?.[0] ?? false;
    const prevMode = prev?.[1];
    if (!isOpen || !wasOpen) {
      resetDialogState();
      if (isOpen) {
        passwordInputKey.value += 1;
      }
      return;
    }
    if (nextMode !== prevMode && !twoFactorState.value) {
      errorMessage.value = "";
    }
  }
);

onBeforeUnmount(() => {
  clearCooldownTimer();
});

function handleImeEnterKeydown(_value: string | number, context?: { e?: KeyboardEvent }) {
  const event = context?.e;
  if (event && event.key === "Enter" && imeGuard.shouldIgnoreEnter(event)) {
    event.preventDefault();
  }
}

function handlePasswordEnter(_value?: string | number, context?: { e?: KeyboardEvent }) {
  if (imeGuard.shouldIgnoreEnter(context?.e)) {
    context?.e?.preventDefault?.();
    return;
  }
  context?.e?.preventDefault?.();
  void submitUnlock();
}

function handleTwoFactorEnter(_value?: string | number, context?: { e?: KeyboardEvent }) {
  if (imeGuard.shouldIgnoreEnter(context?.e)) {
    context?.e?.preventDefault?.();
    return;
  }
  context?.e?.preventDefault?.();
  void submitTwoFactor();
}

async function submitUnlock() {
  if (busy.value || imeGuard.isComposingOrRecent()) return;
  if (!password.value) {
    errorMessage.value = "请输入当前登录密码";
    return;
  }
  const sessionExpiredMode = isSessionExpiredMode.value;
  busy.value = true;
  errorMessage.value = "";
  try {
    if (sessionExpiredMode) {
      const loginPhone = (props.userPhone ?? auth.user?.phone ?? "").trim();
      if (!loginPhone) {
        errorMessage.value = "当前账号缺少绑定手机号，请点击下方「切换账号 / 退出登录」重新登录";
        return;
      }
      await auth.login(loginPhone, password.value);
      resetDialogState();
      emit("unlocked");
      return;
    }

    await auth.verifyUnlockPassword(password.value);
    resetDialogState();
    emit("unlocked");
  } catch (error) {
    if (sessionExpiredMode && error instanceof TwoFactorChallengeError) {
      twoFactorState.value = {
        challengeToken: error.challengeToken,
        maskedPhone: error.maskedPhone
      };
      twoFactorCode.value = "";
      startResendCooldown(error.retryAfterSeconds);
      return;
    }
    if (!sessionExpiredMode && error instanceof AuthRequestError && error.status === 401) {
      if (auth.sessionExpired && auth.user) {
        errorMessage.value = formatUnknownApiError(error, "登录状态已过期，请重新验证密码后继续");
        return;
      }
      emit("logout");
      return;
    }
    errorMessage.value = formatUnknownApiError(error, "密码不正确，请重新输入");
  } finally {
    busy.value = false;
  }
}

async function submitTwoFactor() {
  if (!twoFactorState.value || busy.value || imeGuard.isComposingOrRecent()) return;
  const code = twoFactorCode.value.trim();
  if (!/^\d{6}$/u.test(code)) {
    errorMessage.value = "请输入 6 位数字短信验证码";
    return;
  }
  busy.value = true;
  errorMessage.value = "";
  try {
    await auth.verifyTwoFactorLogin(twoFactorState.value.challengeToken, code);
    resetDialogState();
    emit("unlocked");
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "短信验证失败，请核对验证码后重试");
  } finally {
    busy.value = false;
  }
}

async function handleResendCode() {
  if (!twoFactorState.value || resendCooldown.value > 0 || resending.value || busy.value) return;
  errorMessage.value = "";
  resending.value = true;
  try {
    const result = await auth.resendTwoFactorLogin(twoFactorState.value.challengeToken);
    startResendCooldown(result.retryAfterSeconds);
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "重新发送验证码失败，请稍后再试");
  } finally {
    resending.value = false;
  }
}

function cancelTwoFactor() {
  clearCooldownTimer();
  twoFactorState.value = null;
  twoFactorCode.value = "";
  resendCooldown.value = 0;
  errorMessage.value = "";
}
</script>

<style scoped>
.jg-idle-lock-body {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.jg-idle-lock-user {
  display: flex;
  align-items: center;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-color-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
}

.jg-idle-lock-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand);
  font-weight: var(--jg-font-weight-semibold);
  font-size: var(--jg-font-size-section-title);
  flex-shrink: 0;
}

.jg-idle-lock-meta {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
}

.jg-idle-lock-meta strong {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.jg-idle-lock-phone {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-family: var(--jg-font-family-mono);
  font-variant-numeric: tabular-nums;
}

.jg-idle-lock-notice,
.jg-idle-lock-2fa-hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}

.jg-idle-lock-form {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.jg-idle-lock-field {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
  color: var(--jg-color-text-primary);
}

.jg-idle-lock-2fa-row {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

.jg-idle-lock-2fa-row :deep(.t-input__wrap) {
  flex: 1 1 auto;
  min-width: 0;
}

.jg-idle-lock-actions {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

@media (max-width: 767px) {
  .jg-idle-lock-actions :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
