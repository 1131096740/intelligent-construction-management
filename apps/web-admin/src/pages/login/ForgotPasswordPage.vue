<template>
  <AuthPageShell area="账号登录" title="找回密码">
    <div class="account-form">
      <template v-if="complete">
        <t-alert
          theme="success"
          :message="emergencyEscape ? '新密码已保存。若当前短信服务不可用，董事长可使用下方免短信紧急登录通道直接进入系统。' : '新密码已保存，请返回登录。'"
        />
        <t-button
          v-if="emergencyEscape"
          theme="primary"
          block
          :loading="escapeBusy"
          @click="loginWithEmergencyEscape"
        >
          立即免短信紧急登录（5 分钟内一次性有效）
        </t-button>
        <t-alert
          v-if="message"
          theme="error"
          :message="message"
        />
      </template>
      <form
        v-else
        class="account-form"
        @submit.prevent="submit"
      >
        <template v-if="options?.smsEnabled || recovery">
          <label class="account-field">
            <span>手机号</span>
            <t-input
              v-model="phone"
              type="tel"
              placeholder="请输入本人手机号"
              autocomplete="tel"
              :maxlength="11"
            />
          </label>
          <SmsCodeField
            v-if="options?.smsEnabled"
            v-show="!recovery"
            v-model="code"
            :phone="phone"
            purpose="reset"
            :disabled="busy"
          />
          <label v-if="recovery" class="account-field">
            <span>恢复码</span>
            <t-input
              v-model="recoveryCode"
              type="password"
              placeholder="请输入本人保管的恢复码"
              autocomplete="off"
            />
          </label>
          <label class="account-field">
            <span>新密码</span>
            <t-input
              v-model="password"
              type="password"
              placeholder="请设置至少8位密码"
              autocomplete="new-password"
            />
          </label>
          <label class="account-field">
            <span>确认密码</span>
            <t-input
              v-model="confirmation"
              type="password"
              placeholder="请再输入一次密码"
              autocomplete="new-password"
            />
          </label>
        </template>
        <template v-else>
          <t-alert
            theme="info"
            message="请联系综合部负责人；管理层和财务人员请联系董事长。"
          />
          <p>负责人核对本人身份后会重置为临时初始密码，请按既定安全方式获取；请在24小时内登录并完成首次改密。</p>
        </template>
        <div class="account-actions">
          <t-button
            v-if="options?.smsEnabled || recovery"
            theme="primary"
            type="submit"
            :loading="busy"
          >
            保存新密码
          </t-button>
          <t-button
            variant="outline"
            :disabled="busy"
            @click="recovery = !recovery"
          >
            {{ recovery ? '返回其他找回方式' : '使用董事长恢复码' }}
          </t-button>
        </div>
        <t-alert
          v-if="message"
          theme="error"
          :message="message"
        />
      </form>
    </div>
  </AuthPageShell>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { fetchAccountOptions, resetPasswordWithSms, recoverWithCode, clearApplicationSession } from "../../api/employee-onboarding.api";
import { formatUnknownApiError } from "../../api/error-message";
import { AuthRequestError, useAuthStore } from "../../auth/auth.store";
import AuthPageShell from "./AuthPageShell.vue";
import SmsCodeField from "../../components/SmsCodeField.vue";
interface EmergencyEscapeState { phone: string; newPassword: string; token: string }
const options = ref<{ smsEnabled: boolean } | null>(null); const phone = ref(""); const code = ref(""); const recoveryCode = ref("");
const password = ref(""); const confirmation = ref(""); const busy = ref(false); const escapeBusy = ref(false); const recovery = ref(false); const complete = ref(false); const message = ref("");
const emergencyEscape = ref<EmergencyEscapeState | null>(null);
const auth = useAuthStore();
const router = useRouter();
onMounted(async () => { try { options.value = await fetchAccountOptions(); } catch (error) { message.value = formatUnknownApiError(error, "暂时无法读取短信状态，请联系负责人"); } });
onBeforeUnmount(() => {
  emergencyEscape.value = null;
  password.value = "";
  confirmation.value = "";
  recoveryCode.value = "";
  code.value = "";
});
async function submit() {
  if (busy.value || (!options.value?.smsEnabled && !recovery.value)) return;
  if (password.value.length < 8 || password.value !== confirmation.value) { message.value = "密码至少8位，两次输入必须一致"; return; }
  busy.value = true;
  const submittedPhone = phone.value.trim();
  const submittedPassword = password.value;
  try {
    let escapeToken = "";
    if (recovery.value) {
      const result = await recoverWithCapability();
      escapeToken = typeof result?.emergencyEscapeToken === "string" ? result.emergencyEscapeToken.trim() : "";
    } else {
      await resetWithCapability();
    }
    auth.clearSession(); clearApplicationSession();
    emergencyEscape.value = escapeToken
      ? { phone: submittedPhone, newPassword: submittedPassword, token: escapeToken }
      : null;
    complete.value = true; message.value = "";
    password.value = ""; confirmation.value = ""; code.value = ""; recoveryCode.value = "";
  } catch (error) { message.value = formatUnknownApiError(error, "密码找回失败"); } finally { busy.value = false; }
}
async function loginWithEmergencyEscape() {
  const payload = emergencyEscape.value;
  if (!payload || escapeBusy.value) return;
  escapeBusy.value = true;
  message.value = "";
  try {
    await auth.login(payload.phone, payload.newPassword, payload.token);
    emergencyEscape.value = null;
    clearApplicationSession();
    await router.replace("/首页");
  } catch (error) {
    if (error instanceof AuthRequestError) {
      emergencyEscape.value = null;
    }
    message.value = formatUnknownApiError(error, "免短信紧急登录失败，请返回登录页重试");
  } finally {
    escapeBusy.value = false;
  }
}
async function recoverWithCapability() {
  const capability = await fetchAccountOptions();
  const operationAllowed = capability.canUseRecoveryCode;
  if (!operationAllowed) throw new Error("恢复码找回暂不可用，请联系董事长");
  return recoverWithCode({ phone: phone.value.trim(), recoveryCode: recoveryCode.value.trim(), newPassword: password.value });
}
async function resetWithCapability() {
  const capability = await fetchAccountOptions();
  const operationAllowed = capability.smsEnabled;
  if (!operationAllowed) throw new Error("短信找回尚未开通，请联系综合部或董事长");
  return resetPasswordWithSms({ phone: phone.value.trim(), code: code.value, newPassword: password.value });
}
</script>
