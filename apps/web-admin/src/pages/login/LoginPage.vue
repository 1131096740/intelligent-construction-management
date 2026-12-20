<template>
  <AuthPageShell
    :area="twoFactorState ? '安全验证' : '账号登录'"
    title="建工智管"
    :show-back="false"
  >
    <form
      v-if="!twoFactorState"
      class="account-form"
      @submit.prevent="submitLogin"
    >
      <label class="account-field">
        <span>手机号</span>
        <t-input
          v-model="form.phone"
          type="tel"
          placeholder="请输入手机号"
          autocomplete="username"
        />
      </label>
      <label class="account-field">
        <span>密码</span>
        <t-input
          v-model="form.password"
          type="password"
          placeholder="请输入密码"
          autocomplete="current-password"
        />
      </label>
      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />
      <div
        v-if="showTwoFactorEscapeHint"
        class="two-factor-escape"
      >
        <router-link class="account-link" to="/forgot-password">
          短信验证不可用？董事长可前往使用恢复码应急逃生
        </router-link>
      </div>
      <div class="account-actions">
        <t-button
          theme="primary"
          type="submit"
          block
          :loading="submitting"
        >
          登录
        </t-button>
      </div>
    </form>

    <form
      v-else
      class="account-form"
      @submit.prevent="submitTwoFactor"
    >
      <t-alert
        theme="info"
        :message="`新设备登录安全验证：验证码已发送至 ${twoFactorState.maskedPhone}，验证通过后本设备 30 天内免重复验证。`"
      />
      <label class="account-field">
        <span>6 位短信验证码</span>
        <div class="two-factor-code-row">
          <t-input
            v-model="twoFactorCode"
            type="text"
            inputmode="numeric"
            :maxlength="6"
            placeholder="请输入 6 位数字验证码"
            autocomplete="one-time-code"
          />
          <t-button
            variant="outline"
            :disabled="resendCooldown > 0 || resending"
            :loading="resending"
            @click="handleResendCode"
          >
            {{ resendCooldown > 0 ? `重新发送 (${resendCooldown}s)` : "重新发送" }}
          </t-button>
        </div>
      </label>
      <t-alert
        v-if="errorMessage"
        theme="error"
        :message="errorMessage"
      />
      <div class="account-actions">
        <t-button
          theme="primary"
          type="submit"
          block
          :loading="submitting"
        >
          验证并登录
        </t-button>
        <t-button
          variant="text"
          block
          :disabled="submitting"
          @click="cancelTwoFactor"
        >
          返回账号登录
        </t-button>
      </div>
      <div class="two-factor-escape">
        <router-link class="account-link" to="/forgot-password">
          短信收不到或验证不可用？董事长前往使用恢复码应急逃生
        </router-link>
      </div>
    </form>

    <nav
      v-if="!twoFactorState"
      class="account-actions account-back"
      aria-label="账号帮助"
    >
      <router-link class="account-link" to="/register">新员工注册</router-link>
      <router-link class="account-link" to="/forgot-password">找回密码</router-link>
    </nav>
  </AuthPageShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { AuthRequestError, TwoFactorChallengeError, useAuthStore } from "../../auth/auth.store";
import { clearApplicationSession, fetchAccountOptions, loginApplication, saveApplicationSession } from "../../api/employee-onboarding.api";
import { formatUnknownApiError } from "../../api/error-message";
import { resolveSafeInternalRedirect } from "../../lib/new-tab-navigation";
import AuthPageShell from "./AuthPageShell.vue";

interface TwoFactorChallengeState {
  challengeToken: string;
  maskedPhone: string;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const submitting = ref(false);
const resending = ref(false);
const errorMessage = ref("");
const twoFactorState = ref<TwoFactorChallengeState | null>(null);
const twoFactorCode = ref("");
const resendCooldown = ref(0);
let cooldownTimer: ReturnType<typeof setInterval> | undefined;

const showTwoFactorEscapeHint = computed(() =>
  /短信|验证码|二次验证|2fa|不可用/iu.test(errorMessage.value)
);

const form = reactive({
  phone: "",
  password: ""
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

onBeforeUnmount(() => {
  clearCooldownTimer();
});

function redirectPath() {
  return resolveSafeInternalRedirect(route.query.redirect);
}

async function completeLoginNavigation(mustChangePassword: boolean) {
  clearApplicationSession();
  const target = redirectPath();
  await router.replace(
    mustChangePassword
      ? { path: "/change-password", query: { redirect: target } }
      : target
  );
}

async function submitLogin() {
  if (submitting.value) return;
  const phone = form.phone.trim();
  const password = form.password;
  if (!phone && !password.trim()) {
    errorMessage.value = "请输入手机号和密码";
    return;
  }
  if (!phone) {
    errorMessage.value = "请输入手机号";
    return;
  }
  if (!password.trim()) {
    errorMessage.value = "请输入密码";
    return;
  }
  errorMessage.value = "";
  submitting.value = true;

  try {
    const user = await auth.login(phone, password);
    await completeLoginNavigation(user.mustChangePassword);
  } catch (error) {
    if (error instanceof TwoFactorChallengeError) {
      twoFactorState.value = {
        challengeToken: error.challengeToken,
        maskedPhone: error.maskedPhone
      };
      twoFactorCode.value = "";
      startResendCooldown(error.retryAfterSeconds);
    } else if (error instanceof AuthRequestError && error.status === 401) {
      try {
        const session = await loginApplicationWithCapability();
        auth.clearSession(); saveApplicationSession(session); form.password = "";
        await router.replace("/registration-status");
      } catch (applicationError) { errorMessage.value = formatUnknownApiError(applicationError, "登录失败，请核对手机号和密码后重试"); }
    } else errorMessage.value = formatUnknownApiError(error, "登录失败，请核对手机号和密码后重试");
  } finally {
    submitting.value = false;
  }
}

async function submitTwoFactor() {
  if (!twoFactorState.value || submitting.value) return;
  const code = twoFactorCode.value.trim();
  if (!/^\d{6}$/u.test(code)) {
    errorMessage.value = "请输入 6 位数字短信验证码";
    return;
  }
  errorMessage.value = "";
  submitting.value = true;
  try {
    const user = await auth.verifyTwoFactorLogin(twoFactorState.value.challengeToken, code);
    clearCooldownTimer();
    twoFactorState.value = null;
    twoFactorCode.value = "";
    form.password = "";
    await completeLoginNavigation(user.mustChangePassword);
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "短信验证失败，请核对验证码后重试");
  } finally {
    submitting.value = false;
  }
}

async function handleResendCode() {
  if (!twoFactorState.value || resendCooldown.value > 0 || resending.value) return;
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

async function loginApplicationWithCapability() {
  const capability = await fetchAccountOptions();
  const operationAllowed = capability.canLoginApplication;
  if (!operationAllowed) throw new Error("暂时无法查询入职申请，请联系综合部");
  return loginApplication(form.phone.trim(), form.password);
}
</script>

<style scoped>
.two-factor-code-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--jg-space-sm);
  align-items: center;
}

.two-factor-escape {
  margin-top: var(--jg-space-xs);
  text-align: center;
}

@media (max-width: 767px) {
  .two-factor-code-row {
    grid-template-columns: 1fr;
  }

  .two-factor-code-row :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
