<template>
  <AuthPageShell
    area="安全设置"
    title="修改初始密码"
    description="首次登录或管理员重置后，请设置与当前密码不同的本人密码。"
    :show-back="false"
  >
    <form class="account-form" @submit.prevent="submitChangePassword">
      <label class="account-field">
        <span>真实姓名</span>
        <t-input
          v-model="form.name"
          placeholder="请输入你的真实姓名"
          autocomplete="name"
        />
      </label>
      <label class="account-field">
        <span>当前密码</span>
        <t-input
          v-model="form.oldPassword"
          type="password"
          placeholder="请输入当前密码"
          autocomplete="current-password"
        />
      </label>
      <label class="account-field">
        <span>新密码</span>
        <t-input
          v-model="form.newPassword"
          type="password"
          placeholder="至少 8 位"
          autocomplete="new-password"
        />
      </label>
      <label class="account-field">
        <span>确认新密码</span>
        <t-input
          v-model="form.confirmPassword"
          type="password"
          placeholder="请再次输入新密码"
          autocomplete="new-password"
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
          :loading="submitting"
        >
          保存新密码
        </t-button>
        <t-button
          variant="outline"
          type="button"
          :disabled="submitting"
          @click="switchAccount"
        >
          退出并切换账号
        </t-button>
      </div>
    </form>
  </AuthPageShell>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import AuthPageShell from "./AuthPageShell.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const submitting = ref(false);
const errorMessage = ref("");
const form = reactive({
  name: "",
  oldPassword: "",
  newPassword: "",
  confirmPassword: ""
});

function redirectPath() {
  const redirect = route.query.redirect;
  return typeof redirect === "string" && redirect.startsWith("/") ? redirect : "/首页";
}

function clearPasswordFields() {
  form.oldPassword = "";
  form.newPassword = "";
  form.confirmPassword = "";
}

async function switchAccount() {
  clearPasswordFields();
  await auth.logout();
  await router.replace("/login");
}

async function submitChangePassword() {
  errorMessage.value = "";
  const name = form.name.trim();

  if (!name) {
    errorMessage.value = "请输入真实姓名";
    clearPasswordFields();
    return;
  }

  if (form.newPassword !== form.confirmPassword) {
    errorMessage.value = "两次输入的新密码不一致";
    clearPasswordFields();
    return;
  }

  submitting.value = true;

  try {
    await auth.changePassword(form.oldPassword, form.newPassword, name);
    await router.replace(redirectPath());
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "修改密码失败");
  } finally {
    clearPasswordFields();
    submitting.value = false;
  }
}
</script>
