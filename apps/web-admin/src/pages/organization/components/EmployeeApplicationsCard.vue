<template>
  <div
    v-if="visible"
    ref="rootEl"
  >
    <t-card
      :title="`入职申请（待处理 ${pendingCount}）`"
      bordered
    >
      <div class="applications-content">
        <p class="applications-hint">综合部审核普通员工；管理层、重要岗位和全部财务人员由董事长审核。董事长可直接审核所有申请。</p>
        <t-alert
          v-if="message"
          theme="error"
          :message="message"
        />
        <t-alert
          v-if="focusNotice"
          theme="info"
          :message="focusNotice"
        />
        <div
          v-if="mobile"
          class="application-cards"
          aria-label="入职申请"
        >
          <article
            v-for="row in sortedApplications"
            :key="row.id"
            class="application-card"
            :data-deep-link-id="row.id"
            :data-deep-link-focus="focusApplicationId === row.id ? 'true' : undefined"
          >
            <strong>{{ row.name }} · {{ row.phone }}</strong>
            <JgStatusTag
              v-if="focusApplicationId === row.id"
              label="当前定位"
              tone="primary"
              size="small"
              :dot="false"
            />
            <span>{{ statusText[row.status] }} · {{ row.phoneVerified ? '已通过短信验证' : '请核对本人手机号' }}</span>
            <span>提交时间 {{ formatApplicationTime(row.createdAt) }}</span>
            <ApprovalDocumentDownload
              business-type="employee_registration"
              :business-id="row.id"
              :refresh-key="row.status"
            />
            <div class="application-actions">
              <t-button
                v-if="canProcess(row) && ['pending', 'chairman_review'].includes(row.status)"
                variant="text"
                size="small"
                @click="open(row)"
              >
                审核申请
              </t-button>
              <t-button
                v-if="canProcess(row) && row.status !== 'approved'"
                variant="text"
                size="small"
                @click="resetTarget = row"
              >
                重置申请密码
              </t-button>
              <span v-if="row.status === 'chairman_review' && !capabilities.canApproveImportantEmployees">待董事长处理</span>
            </div>
          </article>
          <p v-if="!sortedApplications.length">
            暂无待处理入职申请
          </p>
        </div>
        <div
          v-else
          class="jg-table-region jg-table-region--standard"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            :preferences="tablePrefs"
            :data="sortedApplications"
            :loading="loading"
            empty="暂无待处理入职申请"
            @sort-change="onSortChange"
            @reset-preferences="onResetPreferences"
          >
            <template #phone="{ row }">
              <span class="jg-mono-code">{{ row.phone }}</span>
            </template>
            <template #status="{ row }">
              <span
                :data-deep-link-id="row.id"
                :data-deep-link-focus="focusApplicationId === row.id ? 'true' : undefined"
              >
                {{ statusText[row.status as EmployeeApplication['status']] }}
                <JgStatusTag
                  v-if="focusApplicationId === row.id"
                  label="当前定位"
                  tone="primary"
                  size="small"
                  :dot="false"
                />
              </span>
            </template>
            <template #phoneVerified="{ row }">
              {{ row.phoneVerified ? '已通过短信验证' : '请核对本人手机号' }}
            </template>
            <template #createdAt="{ row }">
              <span class="jg-mono-code">{{ formatApplicationTime(row.createdAt) }}</span>
            </template>
            <template #operation="{ row }">
              <ApprovalDocumentDownload
                business-type="employee_registration"
                :business-id="row.id"
                :refresh-key="row.status"
              />
              <div class="application-actions">
                <t-button
                  v-if="canProcess(row) && ['pending', 'chairman_review'].includes(row.status)"
                  variant="text"
                  size="small"
                  @click="open(row)"
                >
                  审核申请
                </t-button>
                <t-button
                  v-if="canProcess(row) && row.status !== 'approved'"
                  variant="text"
                  size="small"
                  @click="resetTarget = row"
                >
                  重置申请密码
                </t-button>
                <span v-if="row.status === 'chairman_review' && !capabilities.canApproveImportantEmployees">待董事长处理</span>
              </div>
            </template>
          </JgLedgerTable>
        </div>
    </div>
    <JgFullscreenActionPage
      :visible="Boolean(selected)"
      title="审核入职申请"
      back-label="返回入职申请列表"
      :busy="busy"
      @close="close"
    >
      <div
        v-if="selected"
        class="applications-content jg-surface-panel"
      >
        <h2>{{ selected.name }} · {{ selected.phone }}</h2>
        <t-alert
          v-if="selected.mustChangePassword"
          theme="warning"
          message="员工还在使用临时密码，请先让本人登录设置密码后再批准开通。"
        />
        <BusinessEntryForm
          v-model="departmentDraft"
          :definition="departmentDefinition"
          :readonly="busy"
          :options-by-field="{ departmentId: departmentOptions }"
        />
        <div
          v-for="(role, index) in roles"
          :key="index"
          class="role-row"
        >
          <BusinessEntryForm
            :model-value="roleDraft(role)"
            :definition="roleDefinition(role)"
            :readonly="busy"
            :options-by-field="{ initialRoleKey: roleOptions, projectId: projectOptions }"
            @update:model-value="changeRole(index, $event)"
          />
          <t-button
            v-if="roles.length > 1"
            variant="text"
            size="small"
            :disabled="busy"
            @click="roles.splice(index, 1)"
          >
            移除此岗位
          </t-button>
        </div>
        <t-button
          variant="outline"
          size="small"
          :disabled="busy || roles.length >= 20"
          @click="roles.push({ roleKey: '', scope: '', projectId: '' })"
        >
          再安排一个岗位
        </t-button>
        <t-alert
          v-if="needsChairman && !capabilities.canApproveImportantEmployees"
          theme="info"
          message="包含财务或重要岗位，请转交董事长审核。"
        />
        <t-checkbox
          v-model="identityVerified"
          :disabled="busy"
        >
          我已核对员工本人及手机号
        </t-checkbox>
        <label class="application-field">
          <span class="jg-field-label">处理说明</span>
          <t-textarea
            v-model="reason"
            placeholder="退回时请说明需要员工修改什么"
            :maxlength="500"
            :disabled="busy"
          />
        </label>
        <label class="application-field">
          <span class="jg-field-label">当前账号登录密码</span>
          <t-input
            v-model="password"
            type="password"
            placeholder="请输入本人当前登录密码"
            autocomplete="current-password"
            :disabled="busy"
          />
        </label>
        <t-alert
          v-if="reviewMessage"
          theme="error"
          :message="reviewMessage"
        />
        <div class="application-actions">
          <t-button
            theme="primary"
            :loading="busy"
            :disabled="!identityVerified || Boolean(selected.mustChangePassword) || (needsChairman && !capabilities.canApproveImportantEmployees)"
            @click="review('approve')"
          >
            批准开通
          </t-button>
          <t-button
            v-if="!capabilities.canApproveImportantEmployees"
            variant="outline"
            :disabled="busy || !identityVerified"
            @click="review('refer')"
          >
            转交董事长
          </t-button>
          <t-button
            variant="outline"
            :disabled="busy"
            @click="review('return')"
          >
            退回修改
          </t-button>
        </div>
      </div>
    </JgFullscreenActionPage>
      <AccountCredentialDialog
        v-if="resetTarget"
        :id="resetTarget.id"
        :name="resetTarget.name"
        kind="applications"
        @close="resetTarget = null"
        @saved="load"
      />
    </t-card>
  </div>
</template>
<script setup lang="ts">
import ApprovalDocumentDownload from "../../../components/approval/ApprovalDocumentDownload.vue";
import { computed, inject, nextTick, onMounted, ref, watch } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import type { TableSort } from "tdesign-vue-next";
import { ORGANIZATION_USER_ENTRY_DEFINITION, type BusinessEntryDraftPayload, type RoleKey } from "@jiangkong/shared-domain";
import { useAuthStore } from "../../../auth/auth.store";
import { useTablePreferences } from "../../../app/use-table-preferences";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import JgFullscreenActionPage from "../../../components/JgFullscreenActionPage.vue";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { formatBeijingDateTime } from "../../../lib/date-display";
import { scrollDeepLinkTargetIntoView } from "../../../lib/deep-link-focus";
import { clearRouteQueryKeys, readSingleRouteQuery } from "../../../lib/new-tab-navigation";
import { DUAL_SCOPE_ORGANIZATION_ROLE_KEYS, GLOBAL_ORGANIZATION_ROLE_KEYS, fetchOrganizationManagementCapabilities, type OrganizationDirectory, type OrganizationManagementCapabilities } from "../../../api/organization.api";
import { fetchEmployeeApplications, reviewEmployeeApplication, type EmployeeApplication, type EmployeeReview } from "../../../api/employee-onboarding.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { usePersonnelMobile } from "../use-personnel-mobile";
import { flattenDepartmentTree } from "../organization.config";
import {
  DEFAULT_EMPLOYEE_APPLICATION_SORT,
  EMPLOYEE_APPLICATION_COLUMNS,
  parseOrgTableSortContext,
  resolveNextEmployeeApplicationSort,
  sortEmployeeApplications
} from "../organization-ledger.config";
import AccountCredentialDialog from "../../../components/AccountCredentialDialog.vue";
const auth = useAuthStore();
const mobile = usePersonnelMobile();
const injectedRoute = inject(routeLocationKey, null);
const injectedRouter = inject(routerKey, null);
const rootEl = ref<HTMLElement | null>(null);
const props = defineProps<{ directory: OrganizationDirectory; capabilities: OrganizationManagementCapabilities; refreshKey: number }>();
const emit = defineEmits<{ approved: [] }>();
const applications = ref<EmployeeApplication[]>([]); const pendingCount = ref(0); const loading = ref(false); const message = ref("");
const selected = ref<EmployeeApplication | null>(null); const resetTarget = ref<EmployeeApplication | null>(null);
const focusNotice = ref("");
const handledFocusApplicationId = ref("");
const hasLoadedOnce = ref(false);
const focusApplicationId = computed(() =>
  injectedRoute
    ? readSingleRouteQuery(injectedRoute.query, "applicationId") ||
      readSingleRouteQuery(injectedRoute.query, "registrationId")
    : ""
);
const activeApplications = computed(() => applications.value.filter((row) => row.status !== "approved"));
const visible = computed(() => activeApplications.value.length > 0 || Boolean(message.value) || Boolean(focusNotice.value) || Boolean(selected.value) || Boolean(resetTarget.value));
type RoleArrangement = { roleKey: RoleKey | ""; scope: "global" | "project" | ""; projectId: string };
const departmentId = ref(""); const roles = ref<RoleArrangement[]>([]);
const identityVerified = ref(false); const reason = ref(""); const password = ref(""); const busy = ref(false); const reviewMessage = ref("");
const tablePrefs = useTablePreferences<EmployeeApplication>({
  pageId: "organization-employee-applications",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: EMPLOYEE_APPLICATION_COLUMNS,
  defaultSort: DEFAULT_EMPLOYEE_APPLICATION_SORT
});
let lastEffectiveSort: PersonalTableSort = tablePrefs.sort.value
  ? { ...tablePrefs.sort.value }
  : { ...DEFAULT_EMPLOYEE_APPLICATION_SORT };
const sortedApplications = computed(() =>
  sortEmployeeApplications(activeApplications.value, tablePrefs.sort.value)
);
function formatApplicationTime(value?: string | null) {
  return formatBeijingDateTime(value, { seconds: false, emptyText: "未记录" });
}
function onSortChange(context?: TableSort | { sortBy?: string; descending?: boolean } | null) {
  const nextSort = resolveNextEmployeeApplicationSort(
    parseOrgTableSortContext(context),
    lastEffectiveSort
  );
  tablePrefs.setSort(nextSort);
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_EMPLOYEE_APPLICATION_SORT };
}
function onResetPreferences() {
  lastEffectiveSort = tablePrefs.sort.value
    ? { ...tablePrefs.sort.value }
    : { ...DEFAULT_EMPLOYEE_APPLICATION_SORT };
}
const statusText = { pending: "待审核", chairman_review: "待董事长审核", returned: "已退回", approved: "已开通" };
const departmentOptions = computed(() => flattenDepartmentTree(props.directory.departments).filter((item) => item.isActive).map((item) => ({ label: item.path, value: item.id })));
const projectOptions = computed(() => props.directory.projects.filter((item) => item.isActive).map((item) => ({ label: item.name, value: item.id })));
const roleOptions = computed(() => props.directory.positions.filter((item) => item.key !== "super_admin").map((item) => ({ label: item.name, value: item.key })));
const departmentDefinition = { ...ORGANIZATION_USER_ENTRY_DEFINITION, fields: ORGANIZATION_USER_ENTRY_DEFINITION.fields.filter((field) => field.key === "departmentId") };
const departmentDraft = computed<BusinessEntryDraftPayload>({ get: () => ({ sceneKey: departmentDefinition.key, values: { departmentId: departmentId.value } }), set: ({ values }) => { departmentId.value = String(values.departmentId ?? ""); } });
const needsChairman = computed(() => roles.value.some((role) => role.roleKey && props.capabilities.importantEmployeeRoleKeys?.includes(role.roleKey)));
const isDualScope = (role: { roleKey: RoleKey | "" }) => DUAL_SCOPE_ORGANIZATION_ROLE_KEYS.includes(role.roleKey as RoleKey);
const requiresProject = (role: RoleArrangement) => Boolean(role.roleKey)
  && (isDualScope(role) ? role.scope === "project" : !GLOBAL_ORGANIZATION_ROLE_KEYS.includes(role.roleKey as RoleKey));
const roleDefinition = (role: RoleArrangement) => ({ ...ORGANIZATION_USER_ENTRY_DEFINITION, fields: ORGANIZATION_USER_ENTRY_DEFINITION.fields.filter((field) => field.key === "initialRoleKey"
  || (field.key === "initialRoleScope" && isDualScope(role)) || (field.key === "projectId" && requiresProject(role))) });
const roleDraft = (role: RoleArrangement): BusinessEntryDraftPayload => ({ sceneKey: ORGANIZATION_USER_ENTRY_DEFINITION.key,
  values: { initialRoleKey: role.roleKey, initialRoleScope: role.scope, projectId: role.projectId } });
function changeRole(index: number, draft: BusinessEntryDraftPayload) {
  const roleKey = String(draft.values.initialRoleKey ?? "") as RoleKey | "";
  const scope = roles.value[index]?.roleKey === roleKey && (draft.values.initialRoleScope === "global" || draft.values.initialRoleScope === "project") ? draft.values.initialRoleScope : "";
  const role: RoleArrangement = { roleKey, scope, projectId: "" };
  role.projectId = requiresProject(role) ? String(draft.values.projectId ?? "") : "";
  roles.value[index] = role;
}
function canProcess(row: EmployeeApplication) { return row.status !== "chairman_review" || props.capabilities.canApproveImportantEmployees; }
function clearFocusApplicationQuery() {
  if (injectedRouter && injectedRoute) {
    clearRouteQueryKeys(injectedRouter, injectedRoute, ["applicationId", "registrationId"]);
  }
}
function tryApplyFocusApplication() {
  const targetId = focusApplicationId.value;
  if (!targetId) {
    focusNotice.value = "";
    handledFocusApplicationId.value = "";
    return;
  }
  if (!hasLoadedOnce.value || loading.value) return;
  if (handledFocusApplicationId.value === targetId) return;
  const matched = activeApplications.value.find((row) => row.id === targetId);
  if (matched && canProcess(matched) && ["pending", "chairman_review"].includes(matched.status)) {
    focusNotice.value = "";
    handledFocusApplicationId.value = matched.id;
    open(matched);
    return;
  }
  handledFocusApplicationId.value = targetId;
  if (matched) {
    focusNotice.value = matched.status === "chairman_review"
      ? "该入职申请当前待董事长审核，请由董事长处理。"
      : "该入职申请已处理或当前无需审核。";
    void nextTick(() => {
      scrollDeepLinkTargetIntoView(matched.id, rootEl.value);
    });
    return;
  }
  focusNotice.value = "该入职申请已处理或当前账号无权审核。";
}
onMounted(load); watch(() => props.refreshKey, load);
watch(
  [focusApplicationId, activeApplications, () => props.capabilities.canApproveImportantEmployees],
  () => {
    tryApplyFocusApplication();
  }
);
async function load() { if (loading.value) return; loading.value = true; try { const result = await fetchEmployeeApplications(); applications.value = Array.isArray(result.applications) ? result.applications : []; pendingCount.value = typeof result.pendingCount === "number" ? result.pendingCount : applications.value.length; message.value = ""; hasLoadedOnce.value = true; } catch (error) { message.value = formatUnknownApiError(error, "读取入职申请失败"); } finally { loading.value = false; tryApplyFocusApplication(); } }
function open(row: EmployeeApplication) {
  selected.value = row; departmentId.value = row.departmentId ?? "";
  roles.value = row.proposedRoles?.length ? row.proposedRoles.map((role) => ({ roleKey: role.roleKey,
    scope: role.scope ?? (role.projectId ? "project" as const : "global" as const), projectId: role.projectId ?? "" })) : [{ roleKey: "", scope: "", projectId: "" }];
  identityVerified.value = false; reason.value = ""; password.value = ""; reviewMessage.value = "";
}
function close() { if (busy.value) return; selected.value = null; password.value = ""; clearFocusApplicationQuery(); }
async function review(decision: EmployeeReview["decision"]) {
  if (!selected.value || busy.value) return;
  if (!password.value || (decision === "return" && !reason.value.trim())) { reviewMessage.value = decision === "return" ? "请填写退回原因和本人当前密码" : "请输入本人当前密码"; return; }
  if (decision !== "return" && (!departmentId.value || roles.value.some((role) => !role.roleKey || (isDualScope(role) && !role.scope) || (requiresProject(role) && !role.projectId)))) { reviewMessage.value = "请安排部门、岗位范围及对应项目"; return; }
  busy.value = true;
  try {
    await reviewWithCapability(selected.value.id, { revision: selected.value.revision, decision,
      ...(decision !== "return" ? { departmentId: departmentId.value, roles: roles.value.map((role) => ({ roleKey: role.roleKey as RoleKey,
        ...(isDualScope(role) ? { scope: role.scope as "global" | "project" } : {}), ...(requiresProject(role) ? { projectId: role.projectId } : {}) })), identityVerified: identityVerified.value } : {}),
      reason: reason.value.trim(), confirmationPassword: password.value });
    selected.value = null; reviewMessage.value = ""; clearFocusApplicationQuery(); await load(); emit("approved");
  } catch (error) { reviewMessage.value = formatUnknownApiError(error, "审核未完成，请刷新申请后重试"); } finally { busy.value = false; password.value = ""; }
}
async function reviewWithCapability(id: string, input: EmployeeReview) {
  const capability = await fetchOrganizationManagementCapabilities();
  const operationAllowed = capability.canReviewApplications;
  if (!operationAllowed) throw new Error("当前账号没有入职审核权限");
  return reviewEmployeeApplication(id, input);
}
</script>
<style scoped>
.application-cards, .application-card { display: grid; min-width: 0; gap: var(--jg-space-md); }
.application-card { padding: var(--jg-space-md); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); overflow-wrap: anywhere; }
.applications-content { display: grid; gap: var(--jg-space-md); min-width: 0; }
.application-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-sm); }
.application-field { display: grid; gap: var(--jg-space-xs); min-width: 0; }
.role-row { padding: var(--jg-space-sm); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); }
h2 { font-size: var(--jg-font-size-section-title, 18px); overflow-wrap: anywhere; }
</style>
