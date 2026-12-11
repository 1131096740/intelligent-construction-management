<template>
  <div class="settings-page jg-responsive-flow">
    <BusinessPageHeader title="系统配置" />

    <section class="jg-ledger-card settings-shell">
      <aside class="settings-rail" aria-label="系统配置导航">
        <t-tabs
          v-model="activeTab"
          scroll-position="center"
          class="settings-mobile-tabs"
        >
          <t-tab-panel value="account" label="账号与安全" />
          <t-tab-panel value="signature" label="个人签名" />
          <t-tab-panel value="governance" label="审批流与字典" />
          <t-tab-panel value="policy" label="运行参数" />
          <t-tab-panel v-if="canViewSystemHealth" value="health" label="系统健康" />
          <t-tab-panel v-if="isSuperAdmin" value="retention" label="临时数据保留" />
        </t-tabs>

        <nav class="settings-desktop-nav" aria-label="设置分类">
          <t-button
            v-for="item in navItems"
            :key="item.value"
            variant="text"
            :class="['settings-nav-item', { active: activeTab === item.value }]"
            @click="activeTab = item.value"
          >
            {{ item.label }}
          </t-button>
        </nav>
      </aside>

      <div class="settings-body">
        <div v-show="activeTab === 'account'" class="settings-pane">
          <t-card
            title="我的账号"
            :bordered="false"
            class="settings-inner-card"
          >
            <div v-if="auth.user" class="account-identity-bar">
              <div class="account-identity-main">
                <span class="account-avatar" aria-hidden="true">{{ auth.user.name.slice(0, 1) }}</span>
                <div class="account-identity-meta">
                  <strong>{{ auth.user.name }}</strong>
                  <span class="jg-mono-code">{{ auth.user.phone }}</span>
                </div>
              </div>
              <div v-if="auth.user.globalRoleKeys.length" class="account-role-tags">
                <t-tag
                  v-for="role in roleNames(auth.user.globalRoleKeys).split('、')"
                  :key="role"
                  size="small"
                  variant="light"
                >
                  {{ role }}
                </t-tag>
              </div>
            </div>

            <p class="hint">
              维护本人真实姓名和登录手机号。保存资料、修改密码都需要当前密码确认，并会记录安全审计。
            </p>

            <div class="account-grid">
              <div class="account-form">
                <h2>基本资料</h2>
                <t-skeleton
                  v-if="profileDefinitionLoading"
                  :loading="true"
                  theme="paragraph"
                />
                <t-alert
                  v-else-if="loadedDefinition?.key !== 'user_self_profile'"
                  theme="error"
                  title="基本资料加载失败"
                  :message="profileDefinitionError || profileMessage || '读取本人资料字段失败，请重试'"
                >
                  <template #operation>
                    <t-button
                      variant="text"
                      size="small"
                      @click="loadProfileDefinition"
                    >
                      重试
                    </t-button>
                  </template>
                </t-alert>
                <form
                  v-else
                  class="account-form"
                  @submit.prevent="submitProfile"
                >
                  <BusinessEntryForm
                    v-model="profileDraft"
                    class="settings-entry-form"
                    :definition="loadedDefinition"
                    :errors="profileErrors"
                    :readonly="profileBusy"
                  />
                  <label class="settings-field">
                    <span>当前密码</span>
                    <t-input
                      v-model="profileForm.currentPassword"
                      type="password"
                      placeholder="用于确认是本人操作"
                      autocomplete="current-password"
                    />
                  </label>
                  <SmsCodeField
                    v-if="phoneVerificationRequired"
                    v-model="profileForm.code"
                    :phone="String(profileDraft.values.phone ?? '')"
                    purpose="change_phone"
                    :disabled="profileBusy || !smsAvailable"
                  />
                  <t-alert
                    v-if="phoneVerificationRequired && !smsAvailable"
                    theme="warning"
                    message="短信验证暂不可用，无法更换手机号。请保留原号码以修改其他资料，或待短信恢复后重试。"
                  />
                  <t-alert
                    v-if="profileMessage"
                    :theme="profileTone"
                    :message="profileMessage"
                  />
                  <t-button
                    theme="primary"
                    size="small"
                    type="submit"
                    :loading="profileBusy"
                    :disabled="loadedDefinition?.key !== 'user_self_profile' || (phoneVerificationRequired && !smsAvailable)"
                  >
                    保存基本资料
                  </t-button>
                </form>
              </div>

              <form
                class="account-form"
                @submit.prevent="submitPassword"
              >
                <h2>修改登录密码</h2>
                <label class="settings-field">
                  <span>当前密码</span>
                  <t-input
                    v-model="passwordForm.currentPassword"
                    type="password"
                    placeholder="请输入当前密码"
                    autocomplete="current-password"
                  />
                </label>
                <label class="settings-field">
                  <span>新密码</span>
                  <t-input
                    v-model="passwordForm.newPassword"
                    type="password"
                    placeholder="至少 8 位"
                    autocomplete="new-password"
                  />
                </label>
                <label class="settings-field">
                  <span>确认新密码</span>
                  <t-input
                    v-model="passwordForm.confirmPassword"
                    type="password"
                    placeholder="请再次输入新密码"
                    autocomplete="new-password"
                  />
                </label>
                <t-alert
                  v-if="passwordMessage"
                  :theme="passwordTone"
                  :message="passwordMessage"
                />
                <t-button
                  theme="primary"
                  size="small"
                  type="submit"
                  :loading="passwordBusy"
                >
                  保存新密码
                </t-button>
              </form>
            </div>

            <div class="account-security-footer">
              <div v-if="canGenerateRecoveryCode" class="account-session-actions">
                <div>
                  <strong>董事长一次性恢复码</strong>
                  <span class="muted">忘记密码时可凭离线保存的恢复码自助找回账号。</span>
                </div>
                <t-button variant="outline" size="small" @click="recoveryDialogOpen = true">生成恢复码</t-button>
              </div>
              <div class="account-session-actions">
                <div>
                  <strong>退出当前会话</strong>
                  <span class="muted">退出后需使用登录手机号和密码重新验证身份。</span>
                </div>
                <t-popconfirm
                  content="确认退出当前登录会话？"
                  theme="warning"
                  @confirm="submitLogout"
                >
                  <t-button
                    theme="danger"
                    variant="outline"
                    size="small"
                    :loading="logoutBusy"
                  >
                    退出登录
                  </t-button>
                </t-popconfirm>
              </div>
            </div>
          </t-card>

          <JgActiveSessionsPanel />
        </div>

        <div v-show="activeTab === 'signature'" class="settings-pane">
          <t-card
            title="个人签名"
            :bordered="false"
            class="settings-inner-card"
          >
            <JgSignaturePanel
              v-if="signatureActionEnabled('upload_canvas_signature')"
              :preview-url="signaturePreviewUrl"
              :preview-source="signatureSource"
              :busy="signatureBusy"
              :saved-version="signatureSavedVersion"
              :save-error="signatureTone === 'danger' ? signatureMessage : ''"
              @save="submitCanvasSignature"
            />
            <details class="signature-handoff-option">
              <summary>使用其他手机扫码签名</summary>
              <JgSignatureHandoff @completed="loadSignature" />
            </details>
            <div
              v-if="signatureMessage"
              role="status"
              aria-live="polite"
              :class="['msg', signatureTone]"
            >
              {{ signatureMessage }}
            </div>
          </t-card>
        </div>

        <div v-show="activeTab === 'governance'" class="settings-pane settings-pane--stack">
          <ApprovalFlowReadonlyPanel />
          <t-card
            title="业务字典对照"
            :bordered="true"
            class="settings-readonly-card"
          >
            <p class="hint">
              业务状态、岗位、支出类型和文件用途由代码与后端校验共同保护。此处仅用于查阅，不开放在线编辑。
            </p>
            <div class="dictionary-grid">
              <section
                v-for="group in readonlyDictionaryGroups"
                :key="group.id"
                class="dictionary-group"
              >
                <header>
                  <strong>{{ group.title }}</strong>
                  <span>{{ group.description }}</span>
                </header>
                <dl>
                  <template
                    v-for="entry in group.entries"
                    :key="`${group.id}-${entry.key}`"
                  >
                    <dt>
                      {{ entry.label }}
                      <code>{{ entry.key }}</code>
                    </dt>
                    <dd>{{ entry.description }}</dd>
                  </template>
                </dl>
              </section>
            </div>
          </t-card>
        </div>

        <div v-show="activeTab === 'policy'" class="settings-pane">
          <t-card
            title="系统运行参数"
            :bordered="false"
            class="settings-inner-card"
          >
            <p class="hint">
              登录、下载、上传和通知配置遵循生产内控口径。普通管理员暂不在页面内修改这些开关。
            </p>
            <div class="config-grid">
              <section
                v-for="group in readonlyConfigGroups"
                :key="group.id"
                class="config-group"
              >
                <header>
                  <strong>{{ group.title }}</strong>
                  <span>{{ group.summary }}</span>
                </header>
                <ul>
                  <li
                    v-for="item in group.items"
                    :key="`${group.id}-${item.name}`"
                  >
                    <div>
                      <strong>{{ item.name }}</strong>
                      <span>{{ item.description }}</span>
                    </div>
                    <em>{{ item.value }}</em>
                  </li>
                </ul>
              </section>
            </div>
          </t-card>
        </div>

        <div v-if="canViewSystemHealth" v-show="activeTab === 'health'" class="settings-pane">
          <JgSystemHealthCard v-if="healthTabLoaded" />
        </div>

        <div v-if="isSuperAdmin" v-show="activeTab === 'retention'" class="settings-pane">
          <t-card
            title="技术临时数据保留预览"
            :bordered="false"
            class="settings-inner-card"
          >
            <p class="hint">
              仅盘点超过保留期的候选记录，不自动删除。物理清理入口默认拒绝，必须另行授权并在执行时重新扫描全部文件引用。
            </p>
            <t-alert
              v-if="retentionError"
              theme="error"
              :message="retentionError"
            />
            <BusinessStatusSummary
              v-if="retentionPreview"
              :items="[
                { label: '候选总数', value: String(retentionPreview.totalCandidateCount), tone: 'warning' },
                { label: '清理规则编号', value: retentionPreview.policyVersion, tone: 'default' },
                { label: '执行权限', value: retentionPreview.executionAllowed ? '允许' : '默认拒绝', tone: 'danger' }
              ]"
              appearance="metrics"
            />
            <t-skeleton
              v-if="retentionLoading && !retentionPreview"
              :loading="true"
              theme="paragraph"
            />
            <div
              v-if="retentionPreview"
              class="jg-table-region"
            >
              <t-table
                row-key="key"
                size="small"
                hover
                :loading="retentionLoading"
                :horizontal-scroll-affixed-bottom="true"
                :columns="retentionColumns"
                :data="retentionPreview.categories"
              />
            </div>
            <p v-if="retentionPreview?.notice" class="muted retention-notice">
              {{ retentionPreview.notice }}
            </p>
          </t-card>
        </div>
      </div>
    </section>

    <AccountCredentialDialog v-if="recoveryDialogOpen" recovery @close="recoveryDialogOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../api/business-entry.api";
import { updateProfile } from "../../lib/user-self-profile";
import { formatUnknownApiError } from "../../api/error-message";
import {
  fetchDraftRetentionPreview,
  getCanvasSignatureCapabilities,
  getSignatureTicket,
  uploadCanvasSignature,
  type DraftRetentionPreviewReadModel
} from "../../api/core-flow-read.api";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import SmsCodeField from "../../components/SmsCodeField.vue";
import AccountCredentialDialog from "../../components/AccountCredentialDialog.vue";
import { fetchAccountOptions } from "../../api/employee-onboarding.api";
import JgSignaturePanel from "../../components/JgSignaturePanel.vue";
import JgSystemHealthCard from "../../components/JgSystemHealthCard.vue";
const JgSignatureHandoff = defineAsyncComponent(() => import("../../components/JgSignatureHandoff.vue"));
import JgActiveSessionsPanel from "./components/JgActiveSessionsPanel.vue";
import ApprovalFlowReadonlyPanel from "./ApprovalFlowReadonlyPanel.vue";
import { roleNames } from "./approval-flow-readonly.config";
import {
  readonlyConfigGroups,
  readonlyDictionaryGroups
} from "./system-governance-readonly.config";

const router = useRouter();
const auth = useAuthStore();
const activeTab = ref<"account" | "signature" | "governance" | "policy" | "health" | "retention">("account");
const SYSTEM_HEALTH_ROLES = new Set(["chairman", "general_manager", "super_admin"]);
const canViewSystemHealth = computed(() => {
  const roles = [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])];
  return roles.some((role) => SYSTEM_HEALTH_ROLES.has(role));
});
const healthTabLoaded = ref(false);
const navItems = computed(() => {
  const base: Array<{ value: "account" | "signature" | "governance" | "policy" | "health" | "retention"; label: string }> = [
    { value: "account", label: "账号与安全" },
    { value: "signature", label: "个人签名" },
    { value: "governance", label: "审批流与业务字典" },
    { value: "policy", label: "系统运行参数" }
  ];
  if (canViewSystemHealth.value) base.push({ value: "health", label: "系统健康体检" });
  if (isSuperAdmin.value) base.push({ value: "retention", label: "临时数据保留预览" });
  return base;
});
const recoveryDialogOpen = ref(false);
const smsAvailable = ref(false);
const canGenerateRecoveryCode = computed(() => auth.user?.globalRoleKeys?.includes("chairman") === true);
const phoneVerificationRequired = computed(() => String(profileDraft.value.values.phone ?? "") !== auth.user?.phone);
const isSuperAdmin = computed(() => auth.user?.roleKeys.includes("super_admin") === true);
const retentionPreview = ref<DraftRetentionPreviewReadModel | null>(null);
const retentionLoading = ref(false);
const retentionError = ref("");
const retentionColumns = [
  { colKey: "label", title: "候选类别", minWidth: 160 },
  { colKey: "retentionDays", title: "保留天数", width: 100 },
  { colKey: "candidateCount", title: "候选数量", width: 100 },
  { colKey: "oldestCandidateAt", title: "最早候选时间", width: 180 },
  { colKey: "rule", title: "清理条件说明", minWidth: 260 }
];

async function loadRetentionPreview() {
  if (!isSuperAdmin.value) return;
  retentionLoading.value = true;
  retentionError.value = "";
  try {
    retentionPreview.value = await fetchDraftRetentionPreview();
  } catch (error) {
    retentionError.value = `技术临时数据预览失败：${formatUnknownApiError(
      error,
      "请稍后重试"
    )}`;
  } finally {
    retentionLoading.value = false;
  }
}
const signaturePreviewUrl = ref("");
const signatureSource = ref<"canvas" | "legacy" | undefined>();
const signatureSavedVersion = ref(0);
const signatureBusy = ref(false);
const signatureMessage = ref("");
const signatureTone = ref<"success" | "danger">("success");
const signatureAvailableActions = shallowRef<Array<
  "upload_canvas_signature" | "create_canvas_signature_handoff"
> | null>(null);
let canvasSignaturePromise: Promise<void> | null = null;

const profileForm = reactive({
  currentPassword: "",
  code: ""
});
const loadedDefinition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const profileDefinitionLoading = ref(true);
const profileDefinitionError = ref("");
const profileErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const profileDraft = ref<BusinessEntryDraftPayload>({
  sceneKey: "user_self_profile",
  target: { entityType: "user_self_profile", entityId: auth.user?.id ?? "" },
  values: { name: auth.user?.name ?? "", phone: auth.user?.phone ?? "" }
});
const profileBusy = ref(false);
const profileMessage = ref("");
const profileTone = ref<"success" | "error">("success");
const passwordForm = reactive({ currentPassword: "", newPassword: "", confirmPassword: "" });
const passwordBusy = ref(false);
const passwordMessage = ref("");
const passwordTone = ref<"success" | "error">("success");
const logoutBusy = ref(false);

function apiDownloadUrl(url: string) {
  return url.startsWith("/files/") ? `/api${url}` : url;
}

async function loadSignature() {
  try {
    const ticket = await getSignatureTicket();
    signaturePreviewUrl.value = ticket ? apiDownloadUrl(ticket.downloadUrl) : "";
    signatureSource.value = ticket?.signatureSource;
  } catch {
    signaturePreviewUrl.value = "";
    signatureSource.value = undefined;
  }
}

async function loadSignatureCapabilities() {
  try {
    const capability = await getCanvasSignatureCapabilities();
    signatureAvailableActions.value = capability.availableActions;
  } catch (error) {
    signatureAvailableActions.value = null;
    signatureTone.value = "danger";
    signatureMessage.value = formatUnknownApiError(error, "读取手写签名权限失败");
  }
}

function signatureActionEnabled(
  key: "upload_canvas_signature" | "create_canvas_signature_handoff"
) {
  return signatureAvailableActions.value !== null
    && signatureAvailableActions.value.includes(key);
}

let signatureTabLoaded = false;
let retentionTabLoaded = false;

watch(activeTab, (tab) => {
  if (tab === "signature" && !signatureTabLoaded) {
    signatureTabLoaded = true;
    void Promise.all([loadSignature(), loadSignatureCapabilities()]);
  } else if (tab === "health" && !healthTabLoaded.value) {
    healthTabLoaded.value = true;
  } else if (tab === "retention" && !retentionTabLoaded) {
    retentionTabLoaded = true;
    void loadRetentionPreview();
  }
});

onMounted(async () => {
  await Promise.all([
    loadProfileDefinition(),
    fetchAccountOptions().then((options) => { smsAvailable.value = options.smsEnabled; }).catch(() => { /* 服务端仍会强制核验已开启的短信。 */ })
  ]);
});
function clearProfilePassword() {
  profileForm.currentPassword = "";
  profileForm.code = "";
}

async function loadProfileDefinition() {
  profileDefinitionLoading.value = true;
  profileDefinitionError.value = "";
  try {
    const loadedProfileDefinition = await fetchBusinessEntryDefinition(
      "user_self_profile", { scope: "global" }, profileDraft.value.target!, "edit"
    );
    if (loadedProfileDefinition.key !== "user_self_profile") throw new Error("本人资料字段暂不可用，请刷新后重试");
    loadedDefinition.value = loadedProfileDefinition;
    profileDraft.value = { ...profileDraft.value, definitionVersion: loadedProfileDefinition.version };
    if (profileTone.value === "error") profileMessage.value = "";
    return loadedProfileDefinition;
  } catch (error) {
    loadedDefinition.value = null;
    const errorText = formatUnknownApiError(error, "读取本人资料字段失败，请重试");
    profileDefinitionError.value = errorText;
    profileTone.value = "error";
    profileMessage.value = errorText;
    return null;
  } finally {
    profileDefinitionLoading.value = false;
  }
}

function clearPasswordForm() {
  passwordForm.currentPassword = "";
  passwordForm.newPassword = "";
  passwordForm.confirmPassword = "";
}

async function readFreshUserSelfProfileDefinition() {
  return fetchBusinessEntryDefinition(
    "user_self_profile",
    { scope: "global" },
    profileDraft.value.target!,
    "edit"
  );
}

function assertFreshUserSelfProfileDefinition(
  candidate: BusinessEntrySceneDefinition & { entityId?: string; revision?: number },
  expectedRevision: number
) {
  if (
    candidate.key !== "user_self_profile" ||
    (candidate.entityId ?? candidate.entityType) !== "user_self_profile" ||
    (candidate.revision ?? candidate.version) !== expectedRevision
  ) {
    throw new Error("本人资料填写规则已变化，请刷新后重试");
  }
}

async function validateUserSelfProfileWithDefinition(payload: BusinessEntryDraftPayload, expectedRevision: number) {
  const definition = await readFreshUserSelfProfileDefinition();
  assertFreshUserSelfProfileDefinition(definition, expectedRevision);
  return validateBusinessEntryDraft({ scope: "global" }, {
    ...payload,
    definitionVersion: definition.version
  }, "edit");
}

async function commitUserSelfProfileWithDefinition(
  name: string,
  phone: string,
  currentPassword: string,
  expectedRevision: number,
  code?: string
) {
  const definition = await readFreshUserSelfProfileDefinition();
  assertFreshUserSelfProfileDefinition(definition, expectedRevision);
  return updateProfile(name, phone, currentPassword, code);
}

async function submitProfile() {
  if (profileBusy.value) return;
  profileMessage.value = "";
  profileErrors.value = [];
  if (!profileForm.currentPassword) {
    profileTone.value = "error";
    profileMessage.value = "请输入当前密码";
    return;
  }

  profileBusy.value = true;
  try {
    if (!loadedDefinition.value) throw new Error("本人资料填写规则尚未加载");
    const expectedRevision = loadedDefinition.value.version;
    const payload = {
      ...profileDraft.value,
      definitionVersion: expectedRevision,
      values: {
        name: String(profileDraft.value.values.name ?? "").trim(),
        phone: String(profileDraft.value.values.phone ?? "").trim()
      }
    };
    const validation = await validateUserSelfProfileWithDefinition(payload, expectedRevision);
    profileErrors.value = validation.errors;
    if (!validation.valid) {
      profileTone.value = "error";
      profileMessage.value = validation.errors
        .map((validationError) => validationError.message)
        .join("；");
      return;
    }
    const phoneChanged = phoneVerificationRequired.value;
    await commitUserSelfProfileWithDefinition(
      String(payload.values.name ?? ""),
      String(payload.values.phone ?? ""),
      profileForm.currentPassword,
      expectedRevision,
      phoneChanged ? profileForm.code : undefined
    );
    profileDraft.value = { ...payload, values: { name: auth.user?.name ?? payload.values.name, phone: auth.user?.phone ?? payload.values.phone } };
    profileTone.value = "success";
    profileMessage.value = phoneChanged
      ? "基本资料已更新，下次请使用新手机号登录。"
      : "基本资料已更新。";
  } catch (error) {
    profileTone.value = "error";
    profileMessage.value = formatUnknownApiError(error, "修改账号资料失败，请稍后重试");
  } finally {
    clearProfilePassword();
    profileBusy.value = false;
  }
}

async function submitPassword() {
  passwordMessage.value = "";
  if (!passwordForm.currentPassword) {
    passwordTone.value = "error";
    passwordMessage.value = "请输入当前密码";
    return;
  }
  if (passwordForm.newPassword !== passwordForm.confirmPassword) {
    passwordTone.value = "error";
    passwordMessage.value = "两次输入的新密码不一致";
    return;
  }
  if (passwordForm.newPassword.length < 8) {
    passwordTone.value = "error";
    passwordMessage.value = "新密码至少需要 8 个字符";
    return;
  }

  passwordBusy.value = true;
  try {
    await auth.changePassword(passwordForm.currentPassword, passwordForm.newPassword);
    passwordTone.value = "success";
    passwordMessage.value = "登录密码已更新。";
  } catch (error) {
    passwordTone.value = "error";
    passwordMessage.value = formatUnknownApiError(error, "修改密码失败");
  } finally {
    clearPasswordForm();
    passwordBusy.value = false;
  }
}

async function submitLogout() {
  logoutBusy.value = true;
  await auth.logout();
  await router.replace("/login");
}

function submitCanvasSignature(signature: File) {
  if (canvasSignaturePromise) return canvasSignaturePromise;
  signatureBusy.value = true;
  signatureMessage.value = "";
  let signatureSaved = false;
  const request = uploadCanvasSignature(signature);
  canvasSignaturePromise = request
    .then(async () => {
      signatureTone.value = "success";
      signatureMessage.value = "手写签名已保存，将用于之后的审批。";
      signatureSaved = true;
      await loadSignature();
    })
    .catch((error: unknown) => {
      signatureTone.value = "danger";
      signatureMessage.value = `签名未保存，笔迹已保留。${formatUnknownApiError(error, "保存手写签名失败，请重试。")}`;
    })
    .finally(() => {
      signatureBusy.value = false;
      if (signatureSaved) signatureSavedVersion.value += 1;
      canvasSignaturePromise = null;
    });
  return canvasSignaturePromise;
}

</script>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  gap: var(--jg-space-md);
}

.settings-shell {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  min-height: 560px;
  overflow: hidden;
}

.settings-rail {
  border-inline-end: 1px solid var(--jg-border);
  background: var(--jg-bg-muted);
  padding: 12px 8px;
  min-width: 0;
}

.settings-mobile-tabs { display: none; }

.settings-desktop-nav {
  display: grid;
  gap: 4px;
}

.settings-nav-item {
  justify-content: flex-start;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--jg-radius-control);
  color: var(--jg-text-main);
  font-weight: 400;
}

.settings-nav-item.active {
  background: var(--jg-bg-panel);
  color: var(--jg-brand);
  font-weight: 600;
}

.settings-body {
  padding: 24px 32px;
  min-width: 0;
}

.settings-pane {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
  max-width: 920px;
}

.settings-pane > * {
  min-width: 0;
}

.settings-pane--stack { gap: 16px; max-width: 1120px; }
.settings-inner-card { min-inline-size: 0; max-inline-size: 100%; }
.settings-inner-card :deep(.t-card__header) { padding: 0 0 14px; border-bottom: 1px solid var(--jg-border); }
.settings-inner-card :deep(.t-card__body) { padding: 18px 0 0; min-inline-size: 0; max-inline-size: 100%; }
.retention-notice { margin: 12px 0 0; font-size: 12px; }

.account-identity-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px 16px;
  margin-bottom: 16px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-muted);
}

.account-identity-main {
  display: flex;
  align-items: center;
  gap: 12px;
}

.account-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--jg-brand);
  color: var(--jg-bg-panel);
  font-size: 16px;
  font-weight: 600;
  flex-shrink: 0;
}

.account-identity-meta {
  display: grid;
  gap: 2px;
}

.account-identity-meta strong {
  font-size: 15px;
  font-weight: 600;
  color: var(--jg-text-strong);
}

.account-identity-meta span {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.account-role-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.account-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: stretch;
}

.account-form {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 14px;
  padding: 18px 20px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-panel);
}

.account-form h2 {
  margin: 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--jg-border);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--jg-text-strong);
}

.account-form > .t-button {
  justify-self: start;
}

.settings-field {
  display: grid;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--jg-text-strong);
}

.account-form :deep(.business-entry-form) {
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.account-security-footer {
  margin-top: 20px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-panel);
  padding: 0 16px;
}

.account-session-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 0;
  border-top: 1px solid var(--jg-border);
}

.account-session-actions:first-child {
  border-top: 0;
}

.account-session-actions > div {
  display: grid;
  gap: 2px;
}

.account-session-actions strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--jg-text-strong);
}

.account-session-actions .muted {
  font-size: 12px;
}

.approval-settings-card {
  max-width: 1120px;
}

.governance-settings-card {
  max-width: 1120px;
}

.hint {
  margin: 0 0 14px;
  font-size: 13px;
  color: var(--jg-color-text-secondary);
}

.signature-row {
  margin-bottom: 12px;
}

.signature-handoff-option { margin-top: var(--jg-space-lg); }
.signature-handoff-option summary { cursor: pointer; color: var(--jg-color-text-secondary); margin-bottom: var(--jg-space-md); }

.signature-preview {
  max-height: 80px;
  border: 1px solid var(--jg-border);
  padding: 4px;
}

.actions {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}

.muted {
  color: var(--jg-color-text-secondary);
}

.msg {
  margin-top: 10px;
}

.msg.success {
  color: var(--jg-color-success);
}

.msg.danger {
  color: var(--jg-color-danger);
}

.approval-flow-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.approval-flow {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-panel);
}

.approval-flow header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.approval-flow header div {
  display: grid;
  gap: 4px;
}

.approval-flow header span,
.approval-flow header small {
  color: var(--jg-color-text-secondary);
}

.approval-flow ol,
.guardrail-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.approval-flow ol li {
  display: grid;
  grid-template-columns: 28px 1fr;
  gap: 8px;
  align-items: start;
}

.node-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  color: var(--jg-bg-panel);
  background: var(--jg-brand);
  font-size: 12px;
  font-weight: 700;
}

.approval-flow ol p {
  margin: 4px 0 0;
  color: var(--jg-color-text-secondary);
}

.guardrail-list {
  padding-top: 8px;
  border-top: 1px solid var(--jg-border);
  color: var(--jg-color-text-secondary);
}

.dictionary-grid,
.config-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.dictionary-group,
.config-group {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-panel);
}

.dictionary-group header,
.config-group header {
  display: grid;
  gap: 4px;
}

.dictionary-group header span,
.config-group header span,
.config-group li span {
  color: var(--jg-color-text-secondary);
}

.dictionary-group dl {
  display: grid;
  grid-template-columns: minmax(130px, 0.42fr) 1fr;
  gap: 8px 12px;
  margin: 0;
}

.dictionary-group dt {
  min-width: 0;
  font-weight: 600;
}

.dictionary-group dt code {
  display: block;
  margin-top: 2px;
  color: var(--jg-text-muted);
  font-size: 12px;
  white-space: normal;
  word-break: break-word;
}

.dictionary-group dd {
  margin: 0;
  color: var(--jg-color-text-secondary);
}

.config-group ul {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.config-group li {
  display: grid;
  grid-template-columns: 1fr minmax(120px, 0.34fr);
  gap: 12px;
  align-items: start;
  padding-top: 10px;
  border-top: 1px solid var(--jg-border);
}

.config-group li:first-child {
  padding-top: 0;
  border-top: 0;
}

.config-group li div {
  display: grid;
  gap: 4px;
}

.config-group li em {
  font-style: normal;
  font-weight: 700;
  text-align: right;
}

@container jg-page (max-width: 900px) {
  .settings-shell {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }

  .settings-rail {
    border-inline-end: 0;
    border-bottom: 1px solid var(--jg-border);
    background: var(--jg-bg-panel);
    padding: 0;
  }

  .settings-desktop-nav { display: none; }
  .settings-mobile-tabs { display: block; }
  .settings-body { padding: 16px; }
}

@container jg-page (max-width: 840px) {
  .account-grid {
    grid-template-columns: 1fr;
  }

  .account-session-actions {
    align-items: flex-start;
    flex-direction: column;
  }

  .approval-flow-grid,
  .dictionary-grid,
  .config-grid {
    grid-template-columns: 1fr;
  }

  .dictionary-group dl,
  .config-group li {
    grid-template-columns: 1fr;
  }

  .config-group li em {
    text-align: left;
  }
}
</style>
