<template>
  <AuthPageShell area="员工入职" title="我的入职申请">
    <form class="account-form" @submit.prevent="application?.mustChangePassword ? savePassword() : resubmit()">
      <template v-if="application">
        <dl class="application-facts">
          <div>
            <dt>申请人</dt>
            <dd>
              {{ application.name }}
              <span>{{ application.phone }}</span>
            </dd>
          </div>
          <div role="status">
            <dt>审核结果</dt>
            <dd>{{ statusText[application.status] }}</dd>
          </div>
        </dl>
        <t-alert
          v-if="application.reason"
          theme="warning"
          :message="application.reason"
        />
        <template v-if="application.mustChangePassword">
          <p>请先把临时密码改为本人保管的密码。</p>
          <label class="account-field">
            <span>新密码</span>
            <t-input
              v-model="newPassword"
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
        <label v-else-if="application.status === 'returned'" class="account-field">
          <span>真实姓名</span>
          <t-input
            v-model="name"
            placeholder="请输入本人真实姓名"
            autocomplete="name"
            :maxlength="100"
            :disabled="busy"
          />
        </label>
        <p v-if="application.status === 'approved'">
          请返回登录，使用你注册时设置的手机号和密码进入系统。
        </p>
      </template>
      <t-alert
        v-if="missingSession"
        theme="info"
        message="未检测到入职申请查询会话，请先从登录页通过“查询入职申请进度”登录后查看。"
      />
      <t-alert
        v-if="message"
        theme="error"
        :message="message"
      />
      <div class="account-actions">
        <t-button
          v-if="application && (application.mustChangePassword || application.status === 'returned')"
          theme="primary"
          type="submit"
          block
          :loading="busy"
        >
          {{ application.mustChangePassword ? '保存本人密码' : '修改后重新提交' }}
        </t-button>
        <t-button
          v-if="missingSession"
          theme="primary"
          type="button"
          block
          @click="goToLogin"
        >
          返回登录页
        </t-button>
        <t-button
          v-else
          variant="outline"
          type="button"
          block
          :loading="busy"
          @click="load"
        >
          刷新审核结果
        </t-button>
      </div>
    </form>
  </AuthPageShell>
</template>
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { fetchMyApplication, resubmitApplication, changeApplicationPassword, saveApplicationSession, type EmployeeApplication } from "../../api/employee-onboarding.api";
import { formatUnknownApiError } from "../../api/error-message";
import { getApplicationSessionToken } from "../../lib/employee-application-session";
import AuthPageShell from "./AuthPageShell.vue";
const router = useRouter();
const application = ref<EmployeeApplication | null>(null); const busy = ref(false); const message = ref(""); const missingSession = ref(false);
const name = ref(""); const newPassword = ref(""); const confirmation = ref("");
const statusText = { pending: "等待综合部或董事长审核", chairman_review: "等待董事长审核", returned: "申请已退回，请按说明修改", approved: "审核通过，账号已开通" };
onMounted(load);
function goToLogin() { void router.push("/login"); }
async function load() {
  if (busy.value) return;
  if (!getApplicationSessionToken()) {
    application.value = null;
    missingSession.value = true;
    message.value = "";
    return;
  }
  missingSession.value = false;
  busy.value = true;
  try {
    application.value = await fetchMyApplication();
    name.value = application.value.name;
    message.value = "";
  } catch (error) {
    message.value = formatUnknownApiError(error, "请返回登录后查看申请");
  } finally {
    busy.value = false;
  }
}
async function resubmit() {
  if (busy.value || !application.value) return;
  if (!getApplicationSessionToken()) { missingSession.value = true; message.value = ""; return; }
  busy.value = true;
  try { application.value = await resubmitWithCapability(application.value.revision); message.value = ""; } catch (error) { message.value = formatUnknownApiError(error, "重新提交失败"); } finally { busy.value = false; }
}
async function savePassword() {
  if (busy.value) return;
  if (!getApplicationSessionToken()) { missingSession.value = true; message.value = ""; return; }
  if (newPassword.value.length < 8 || newPassword.value !== confirmation.value) { message.value = "密码至少8位，两次输入必须一致"; return; }
  busy.value = true;
  try { const session = await changePasswordWithCapability(); saveApplicationSession(session); application.value = session.application; newPassword.value = ""; confirmation.value = ""; message.value = ""; }
  catch (error) { message.value = formatUnknownApiError(error, "密码保存失败"); } finally { busy.value = false; }
}
async function resubmitWithCapability(revision: number) {
  const capability = await fetchMyApplication();
  const operationAllowed = capability.canResubmit;
  if (!operationAllowed) throw new Error("当前申请不能重新提交，请刷新查看最新结果");
  return resubmitApplication(name.value.trim(), revision);
}
async function changePasswordWithCapability() {
  const capability = await fetchMyApplication();
  const operationAllowed = capability.canChangePassword;
  if (!operationAllowed) throw new Error("当前申请无需修改临时密码，请刷新");
  return changeApplicationPassword(newPassword.value);
}
</script>

<style scoped>
.application-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-lg);
  margin: 0;
}

.application-facts > div {
  min-width: 0;
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  overflow-wrap: anywhere;
}

.application-facts dt,
.application-facts dd span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.application-facts dd {
  margin: var(--jg-space-xs) 0 0;
  font-weight: var(--jg-font-weight-semibold);
}

.application-facts dd span {
  display: block;
  font-weight: var(--jg-font-weight-regular);
}

@media (max-width: 767px) {
  .application-facts {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--jg-space-sm);
  }
}
</style>
