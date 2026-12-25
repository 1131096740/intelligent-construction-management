<template>
  <div class="settings-page jg-responsive-flow">
    <JgPageHeader title="系统配置" />

    <section class="jg-ledger-card settings-shell">
      <aside class="settings-rail" aria-label="系统配置导航">
        <nav
          class="settings-mobile-tabs"
          role="tablist"
          aria-label="设置分类"
        >
          <t-button
            v-for="item in navItems"
            :key="item.value"
            size="small"
            role="tab"
            :aria-selected="activeTab === item.value"
            :theme="activeTab === item.value ? 'primary' : 'default'"
            :variant="activeTab === item.value ? 'base' : 'outline'"
            class="settings-mobile-tab"
            @click="activeTab = item.value"
          >
            {{ item.label }}
          </t-button>
        </nav>

        <nav class="settings-desktop-nav" aria-label="设置分类">
          <div
            v-for="group in navGroups"
            :key="group.id"
            class="settings-nav-group"
          >
            <span class="settings-nav-group-label">{{ group.label }}</span>
            <t-button
              v-for="item in group.items"
              :key="item.value"
              variant="text"
              :class="['settings-nav-item', { active: activeTab === item.value }]"
              @click="activeTab = item.value"
            >
              {{ item.label }}
            </t-button>
          </div>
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
                  class="account-form__body"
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
                    size="medium"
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
                  size="medium"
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
                <t-button variant="outline" size="medium" @click="recoveryDialogOpen = true">生成恢复码</t-button>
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
                    size="medium"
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
              :save-error="signatureSaveError"
              @save="submitCanvasSignature"
            />
            <section
              class="signature-handoff-option"
              aria-label="手机扫码签名"
            >
              <h3 class="signature-handoff-option__title">
                手机扫码签名
              </h3>
              <JgSignatureHandoff @completed="loadSignature" />
            </section>
            <t-alert
              v-if="signatureMessage"
              :theme="signatureTone === 'danger' ? 'error' : 'success'"
              :message="signatureMessage"
              class="signature-alert"
            />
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
              仅盘点超过保留期的候选记录，不会自动删除。正式清理操作默认关闭，须经专门授权并在执行前重新核对全部文件引用。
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
                { label: '当前保留策略', value: '系统默认保留规则', tone: 'default' },
                { label: '清理执行状态', value: retentionPreview.executionAllowed ? '已授权执行' : '仅盘点不自动清理', tone: retentionPreview.executionAllowed ? 'warning' : 'default' }
              ]"
              appearance="metrics"
            />
            <t-skeleton
              v-if="retentionLoading && !retentionPreview"
              :loading="true"
              theme="paragraph"
            />
            <div
              v-if="retentionPreview && isCompact"
              class="retention-mobile-cards"
              aria-label="技术临时数据保留预览列表"
            >
              <t-empty
                v-if="!sortedRetentionCategories.length"
                title="暂无候选记录"
              />
              <JgMobileRecordCard
                v-for="row in sortedRetentionCategories"
                :key="row.key"
                :title="row.label"
                :status-label="`候选 ${row.candidateCount} 条`"
                :status-tone="row.candidateCount > 0 ? 'warning' : 'default'"
                :facts="retentionMobileFacts(row)"
              />
            </div>
            <div
              v-else-if="retentionPreview"
              class="jg-table-region"
            >
              <JgLedgerTable
                row-key="key"
                size="small"
                :preferences="retentionTablePrefs"
                :loading="retentionLoading"
                :data="sortedRetentionCategories"
                empty="暂无候选记录"
                empty-cell-text="—"
                @sort-change="onRetentionSortChange"
                @reset-preferences="onResetRetentionPreferences"
              >
                <template #retentionDays="{ row }">
                  <span>{{ formatRetentionDays(row.retentionDays) }}</span>
                </template>
                <template #oldestCandidateAt="{ row }">
                  <span class="jg-mono-code">{{ formatRetentionTime(row.oldestCandidateAt) }}</span>
                </template>
              </JgLedgerTable>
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
import type { TableSort } from "tdesign-vue-next";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import { formatBeijingDateTime } from "../../lib/date-display";
import { toastSuccess } from "../../lib/feedback-toast";
import type { BusinessEntryDraftPayload, BusinessEntrySceneDefinition } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../components/BusinessEntryForm.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import JgMobileRecordCard, { type JgMobileRecordFact } from "../../components/JgMobileRecordCard.vue";
import { useCompactViewport } from "../../composables/useCompactViewport";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../api/business-entry.api";
import { updateProfile } from "../../lib/user-self-profile";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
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
import {
  DEFAULT_RETENTION_PREVIEW_SORT,
  SETTINGS_RETENTION_COLUMNS,
  formatRetentionDays,
  parseSettingsTableSortContext,
  resolveNextSettingsTableSort,
  sortDraftRetentionCategories,
  type DraftRetentionCategoryRow
} from "./settings-ledger.config";

const router = useRouter();
const auth = useAuthStore();
const isCompact = useCompactViewport();
const activeTab = ref<"account" | "signature" | "governance" | "policy" | "health" | "retention">("account");
type SettingsTabKey = "account" | "signature" | "governance" | "policy" | "health" | "retention";
interface SettingsNavItem {
  value: SettingsTabKey;
  label: string;
}
interface SettingsNavGroup {
  id: "personal" | "reference" | "operations";
  label: string;
  items: SettingsNavItem[];
}
const SYSTEM_HEALTH_ROLES = new Set(["chairman", "general_manager", "super_admin"]);
const isSuperAdmin = computed(() => auth.user?.globalRoleKeys?.includes("super_admin") === true);
const canViewSystemHealth = computed(() =>
  (auth.user?.globalRoleKeys ?? []).some((role) => SYSTEM_HEALTH_ROLES.has(role))
);
const healthTabLoaded = ref(false);
const navGroups = computed<SettingsNavGroup[]>(() => {
  const groups: SettingsNavGroup[] = [
    {
      id: "personal",
      label: "个人设置",
      items: [
        { value: "account", label: "账号与安全" },
        { value: "signature", label: "个人签名" }
      ]
    },
    {
      id: "reference",
      label: "业务查阅",
      items: [
        { value: "governance", label: "审批流与业务字典" },
        { value: "policy", label: "系统运行参数" }
      ]
    }
  ];
  if (canViewSystemHealth.value || isSuperAdmin.value) {
    const operationItems: SettingsNavItem[] = [];
    if (canViewSystemHealth.value) {
      operationItems.push({ value: "health", label: "系统健康体检" });
    }
    if (isSuperAdmin.value) {
      operationItems.push({ value: "retention", label: "临时数据保留预览" });
    }
    groups.push({
      id: "operations",
      label: "系统运维",
      items: operationItems
    });
  }
  return groups;
});
const navItems = computed<SettingsNavItem[]>(() =>
  navGroups.value.flatMap((group) => group.items)
);
const recoveryDialogOpen = ref(false);
const smsAvailable = ref(false);
const canGenerateRecoveryCode = computed(() => auth.user?.globalRoleKeys?.includes("chairman") === true);
const phoneVerificationRequired = computed(() => String(profileDraft.value.values.phone ?? "") !== auth.user?.phone);
watch([canViewSystemHealth, isSuperAdmin], ([canHealth, superAdmin]) => {
  if (!canHealth && activeTab.value === "health") {
    activeTab.value = "account";
    healthTabLoaded.value = false;
  }
  if (!superAdmin && activeTab.value === "retention") {
    activeTab.value = "account";
  }
});
const retentionPreview = ref<DraftRetentionPreviewReadModel | null>(null);
const retentionLoading = ref(false);
const retentionError = ref("");
const retentionTablePrefs = useTablePreferences<DraftRetentionCategoryRow>({
  pageId: "settings-draft-retention-preview",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: SETTINGS_RETENTION_COLUMNS,
  defaultSort: DEFAULT_RETENTION_PREVIEW_SORT
});
let lastRetentionSort: PersonalTableSort = retentionTablePrefs.sort.value
  ? { ...retentionTablePrefs.sort.value }
  : { ...DEFAULT_RETENTION_PREVIEW_SORT };
const sortedRetentionCategories = computed(() =>
  sortDraftRetentionCategories(
    retentionPreview.value?.categories ?? [],
    retentionTablePrefs.sort.value
  )
);

function formatRetentionTime(value: string | null) {
  return formatBeijingDateTime(value, { seconds: false, emptyText: "—" });
}

function retentionMobileFacts(row: DraftRetentionCategoryRow): JgMobileRecordFact[] {
  return [
    { key: "retentionDays", label: "保留天数", value: formatRetentionDays(row.retentionDays), mono: true },
    { key: "candidateCount", label: "候选数量", value: String(row.candidateCount), mono: true },
    { key: "oldestCandidateAt", label: "最早候选时间", value: formatRetentionTime(row.oldestCandidateAt), mono: true, fullWidth: true },
    { key: "rule", label: "清理条件说明", value: row.rule || "—", fullWidth: true }
  ];
}

function onRetentionSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextSettingsTableSort(
    parseSettingsTableSortContext(context),
    lastRetentionSort,
    DEFAULT_RETENTION_PREVIEW_SORT
  );
  retentionTablePrefs.setSort(nextSort);
  lastRetentionSort = retentionTablePrefs.sort.value
    ? { ...retentionTablePrefs.sort.value }
    : { ...DEFAULT_RETENTION_PREVIEW_SORT };
}

function onResetRetentionPreferences() {
  lastRetentionSort = retentionTablePrefs.sort.value
    ? { ...retentionTablePrefs.sort.value }
    : { ...DEFAULT_RETENTION_PREVIEW_SORT };
}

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
const signatureSaveError = ref("");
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

const hasUnsavedSettingsChanges = computed(() => {
  const nameChanged = String(profileDraft.value.values.name ?? "") !== (auth.user?.name ?? "");
  const phoneChanged = String(profileDraft.value.values.phone ?? "") !== (auth.user?.phone ?? "");
  const hasProfileExtra = Boolean(profileForm.code.trim());
  const hasPasswordInput = Boolean(
    passwordForm.currentPassword || passwordForm.newPassword || passwordForm.confirmPassword
  );
  return !logoutBusy.value && (nameChanged || phoneChanged || hasProfileExtra || hasPasswordInput);
});
useUnsavedChangesGuard({
  isDirty: hasUnsavedSettingsChanges,
  message: "账号资料或修改密码表单中有未保存的内容，离开后已填写内容将丢失，确定要离开吗？"
});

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
  } else if (tab === "health" && canViewSystemHealth.value && !healthTabLoaded.value) {
    healthTabLoaded.value = true;
  } else if (tab === "retention" && isSuperAdmin.value && !retentionTabLoaded) {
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
  signatureSaveError.value = "";
  let signatureSaved = false;
  const request = uploadCanvasSignature(signature);
  canvasSignaturePromise = request
    .then(async () => {
      signatureTone.value = "success";
      signatureMessage.value = "手写签名已保存，将用于之后的审批。";
      toastSuccess("手写签名已保存，将用于之后的审批。");
      signatureSaved = true;
      await loadSignature();
    })
    .catch((error: unknown) => {
      signatureTone.value = "danger";
      signatureSaveError.value = `签名未保存，笔迹已保留。${formatUnknownApiError(error, "保存手写签名失败，请重试。")}`;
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
  border-inline-end: 1px solid var(--jg-color-border);
  background: var(--jg-color-bg-muted);
  padding: 12px 8px;
  min-width: 0;
}

.settings-mobile-tabs { display: none; }

.settings-desktop-nav {
  display: grid;
  gap: var(--jg-space-md);
}

.settings-nav-group {
  display: grid;
  gap: var(--jg-space-xs);
}

.settings-nav-group-label {
  padding: 0 var(--jg-space-md);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
}

.settings-nav-item {
  justify-content: flex-start;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--jg-radius-control);
  color: var(--jg-color-text-secondary);
  font-weight: 400;
}

.settings-nav-item.active {
  background: var(--jg-color-bg-panel);
  color: var(--jg-color-brand);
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
.settings-inner-card :deep(.t-card__header) { padding: 0 0 14px; border-bottom: 1px solid var(--jg-color-border); }
.settings-inner-card :deep(.t-card__body) { padding: 18px 0 0; min-inline-size: 0; max-inline-size: 100%; }
.retention-notice { margin: 12px 0 0; font-size: 12px; }

.retention-mobile-cards {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
  min-width: 0;
}

.account-identity-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px 16px;
  margin-bottom: 16px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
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
  background: var(--jg-color-brand);
  color: var(--jg-color-bg-panel);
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
  color: var(--jg-color-text-primary);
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
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.account-form h2 {
  margin: 0;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--jg-color-border);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--jg-color-text-primary);
}

.account-form__body {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: var(--jg-space-md-plus);
}

.account-form > .t-button,
.account-form__body > .t-button {
  justify-self: start;
}

.settings-field {
  display: grid;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--jg-color-text-primary);
}

.account-form :deep(.business-entry-form) {
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

.account-security-footer {
  margin-top: 20px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
  padding: 0 16px;
}

.account-session-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 0;
  border-top: 1px solid var(--jg-color-border);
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
  color: var(--jg-color-text-primary);
}

.account-session-actions .muted {
  font-size: 12px;
}

.hint {
  margin: 0 0 14px;
  font-size: 13px;
  color: var(--jg-color-text-secondary);
}

.signature-handoff-option {
  margin-top: var(--jg-space-lg);
  padding-top: var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  display: grid;
  gap: var(--jg-space-sm);
}
.signature-handoff-option__title {
  margin: 0;
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  color: var(--jg-color-text-primary);
}

.signature-alert {
  margin-top: var(--jg-space-md);
}

.muted {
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
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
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
  color: var(--jg-color-text-muted);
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
  border-top: 1px solid var(--jg-color-border);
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

@container jg-page (max-width: 1080px) {
  .settings-shell {
    grid-template-columns: 176px minmax(0, 1fr);
  }

  .settings-body {
    padding: var(--jg-space-lg) var(--jg-space-xl);
  }

  .account-grid,
  .dictionary-grid,
  .config-grid {
    grid-template-columns: 1fr;
  }
}

@container jg-page (max-width: 900px) {
  .settings-shell {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }

  .settings-rail {
    border-inline-end: 0;
    border-bottom: 1px solid var(--jg-color-border);
    background: var(--jg-color-bg-panel);
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  .settings-desktop-nav { display: none; }
  .settings-mobile-tabs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--jg-space-xs);
  }
  .settings-mobile-tab {
    flex: 0 0 auto;
    min-height: 36px;
  }
  .settings-body { padding: 16px; }
}

@container jg-page (max-width: 840px) {
  .account-session-actions {
    align-items: flex-start;
    flex-direction: column;
  }

  .dictionary-group dl,
  .config-group li {
    grid-template-columns: 1fr;
  }

  .config-group li em {
    text-align: left;
  }
}

@media (max-width: 767px) {
  .settings-shell {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }

  .settings-rail {
    border-inline-end: 0;
    border-bottom: 1px solid var(--jg-color-border);
    background: var(--jg-color-bg-panel);
    padding: var(--jg-space-sm) var(--jg-space-md);
  }

  .settings-desktop-nav { display: none; }
  .settings-mobile-tabs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--jg-space-xs);
  }
  .settings-mobile-tab {
    flex: 0 0 auto;
    min-height: 36px;
  }
  .settings-body { padding: var(--jg-space-lg); }

  .account-grid,
  .dictionary-grid,
  .config-grid,
  .dictionary-group dl,
  .config-group li {
    grid-template-columns: 1fr;
  }

  .account-session-actions {
    align-items: flex-start;
    flex-direction: column;
  }

  .config-group li em {
    text-align: left;
  }
}
</style>
