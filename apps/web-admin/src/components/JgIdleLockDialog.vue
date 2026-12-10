<template>
  <t-dialog
    :visible="visible"
    header="屏幕已自动锁定"
    :closable="false"
    :close-btn="false"
    :close-on-overlay-click="false"
    :close-on-esc-keydown="false"
    :footer="false"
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
        为防止办公电脑无人值守导致财务资料泄露，系统已自动锁屏。当前页面内容已保留，请输入登录密码解锁继续工作。
      </p>

      <form class="jg-idle-lock-form" @submit.prevent="submitUnlock">
        <label class="jg-idle-lock-field">
          <span>当前登录密码</span>
          <t-input
            v-model="password"
            type="password"
            placeholder="请输入当前账号密码"
            autocomplete="current-password"
            :disabled="busy"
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
            解锁继续工作
          </t-button>
          <t-button
            theme="danger"
            variant="outline"
            block
            :disabled="busy"
            @click="$emit('logout')"
          >
            安全退出登录
          </t-button>
        </div>
      </form>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AuthRequestError, useAuthStore } from "../auth/auth.store";
import { formatUnknownApiError } from "../api/error-message";

const props = defineProps<{
  visible: boolean;
  userName: string;
  userPhone?: string | null;
}>();

const emit = defineEmits<{
  (event: "unlocked"): void;
  (event: "logout"): void;
}>();

const auth = useAuthStore();
const password = ref("");
const busy = ref(false);
const errorMessage = ref("");

const userInitial = computed(() => (props.userName?.trim() || "用").slice(0, 1));
const maskedPhone = computed(() => {
  const digits = (props.userPhone ?? "").replace(/\D/gu, "");
  if (digits.length >= 7) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  return props.userPhone || "当前账号";
});

watch(
  () => props.visible,
  (isOpen) => {
    if (isOpen) {
      password.value = "";
      errorMessage.value = "";
    }
  }
);

async function submitUnlock() {
  if (busy.value) return;
  if (!password.value) {
    errorMessage.value = "请输入当前登录密码";
    return;
  }
  busy.value = true;
  errorMessage.value = "";
  try {
    await auth.verifyUnlockPassword(password.value);
    password.value = "";
    emit("unlocked");
  } catch (error) {
    if (error instanceof AuthRequestError && error.status === 401) {
      emit("logout");
      return;
    }
    errorMessage.value = formatUnknownApiError(error, "密码不正确，请重新输入");
  } finally {
    busy.value = false;
  }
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

.jg-idle-lock-notice {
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

.jg-idle-lock-actions {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-sm);
}

@media (max-width: 720px) {
  .jg-idle-lock-actions :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
