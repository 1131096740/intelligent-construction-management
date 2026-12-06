<template>
  <AuthPageShell area="账号登录" title="建工智管" :show-back="false">
    <form class="account-form" @submit.prevent="submitLogin">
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
    <nav class="account-actions account-back" aria-label="账号帮助">
      <router-link class="account-link" to="/register">新员工注册</router-link>
      <router-link class="account-link" to="/forgot-password">找回密码</router-link>
    </nav>
  </AuthPageShell>
</template>

<script setup lang="ts">
import { reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { AuthRequestError, useAuthStore } from "../../auth/auth.store";
import { clearApplicationSession, fetchAccountOptions, loginApplication, saveApplicationSession } from "../../api/employee-onboarding.api";
import { formatUnknownApiError } from "../../api/error-message";
import AuthPageShell from "./AuthPageShell.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const submitting = ref(false);
const errorMessage = ref("");
const form = reactive({
  phone: "",
  password: ""
});

function redirectPath() {
  const redirect = route.query.redirect;
  return typeof redirect === "string" && redirect.startsWith("/") ? redirect : "/首页";
}

async function submitLogin() {
  errorMessage.value = "";
  submitting.value = true;

  try {
    const user = await auth.login(form.phone.trim(), form.password);
    clearApplicationSession();
    const target = redirectPath();
    await router.replace(
      user.mustChangePassword
        ? { path: "/change-password", query: { redirect: target } }
        : target
    );
  } catch (error) {
    if (error instanceof AuthRequestError && error.status === 401) {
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
async function loginApplicationWithCapability() {
  const capability = await fetchAccountOptions();
  const operationAllowed = capability.canLoginApplication;
  if (!operationAllowed) throw new Error("暂时无法查询入职申请，请联系综合部");
  return loginApplication(form.phone.trim(), form.password);
}
</script>
