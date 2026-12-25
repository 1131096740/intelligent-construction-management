<template>
  <section
    class="organization-page jg-responsive-workspace"
    data-jg-scroll-owner="child"
  >
    <JgPageHeader
      v-if="!embedded"
      title="组织权限"
    >
      <template #actions>
        <details class="org-rules-toggle">
          <summary>入职与安全说明</summary>
          <p>新增人员后，系统会生成 24 小时有效的一次性随机临时密码，请用手机号和该临时密码登录，首次登录填写姓名并修改密码。调动与离职先核对办理影响；账号停用保留全部历史记录。</p>
        </details>
        <t-tooltip
          v-if="capabilities?.canCreateUser"
          :disabled="!isZeroDepartmentState"
          content="尚未创建任何启用部门，请先新建部门后再新增人员和账号"
        >
          <t-button
            theme="primary"
            size="medium"
            :disabled="refreshing || isZeroDepartmentState"
            @click="createUserVisible = true"
          >
            新增人员和账号
          </t-button>
        </t-tooltip>
      </template>
    </JgPageHeader>

    <t-alert
      v-if="directoryMessage"
      theme="error"
      :title="directoryMessage"
      :close="false"
    >
      <template #operation>
        <t-button
          variant="outline"
          size="small"
          :loading="directoryLoading"
          @click="loadDirectory"
        >
          重试
        </t-button>
      </template>
    </t-alert>

    <t-alert
      v-if="savedMessage"
      theme="success"
      :title="savedMessage"
    />

    <section class="jg-ledger-card org-workspace-card">
      <div class="jg-ledger-card__tabs org-tabs-header">
        <t-tabs v-model="activeSection">
          <t-tab-panel value="users" :label="`人员目录 ${filteredUsers.length}`" />
          <t-tab-panel value="structure" :label="`部门与岗位 ${directory.summary.departments}`" />
          <t-tab-panel
            v-if="isTechnicalAdmin"
            value="integrity"
            label="岗位权限检查"
          />
        </t-tabs>

        <div class="org-tabs-right">
          <dl class="org-inline-stats">
            <div v-for="item in summaryItems" :key="item.label">
              <dt>{{ item.label }}</dt>
              <dd>{{ item.value }}</dd>
            </div>
          </dl>
          <details v-if="embedded" class="org-rules-toggle">
            <summary>入职与安全说明</summary>
            <p>新增人员后，系统会生成 24 小时有效的一次性随机临时密码，请用手机号和该临时密码登录，首次登录填写姓名并修改密码。调动与离职先核对办理影响；账号停用保留全部历史记录。</p>
          </details>
          <t-tooltip
            v-if="embedded && capabilities?.canCreateUser"
            :disabled="!isZeroDepartmentState"
            content="尚未创建任何启用部门，请先新建部门后再新增人员和账号"
          >
            <t-button
              theme="primary"
              size="small"
              :disabled="refreshing || isZeroDepartmentState"
              @click="createUserVisible = true"
            >
              新增人员和账号
            </t-button>
          </t-tooltip>
        </div>
      </div>

      <div v-show="activeSection === 'users'" class="org-tab-pane">
        <t-alert
          v-if="isZeroDepartmentState && capabilities?.canManageDepartments"
          theme="info"
          class="org-empty-dept-guide"
          title="尚未创建任何部门"
          message="新建人员账号前需先创建至少一个启用部门，完成建部门后即可直接分配人员与岗位。"
          :close="false"
        >
          <template #operation>
            <t-button
              theme="primary"
              size="small"
              variant="outline"
              @click="openDepartment()"
            >
              立即新增部门
            </t-button>
          </template>
        </t-alert>
        <EmployeeApplicationsCard
          v-if="capabilities?.canReviewApplications"
          class="org-applications-inline"
          :directory="directory"
          :capabilities="capabilities"
          :refresh-key="applicationRefreshKey"
          @approved="loadDirectory"
        />
        <div class="jg-ledger-card__toolbar filter-bar">
          <t-input
            v-model="filters.keyword"
            class="org-filter-keyword"
            size="small"
            clearable
            aria-label="关键词"
            placeholder="姓名、电话、部门或岗位关键词"
          />
          <t-select
            v-model="filters.departmentId"
            class="org-filter-select"
            size="small"
            aria-label="部门"
            clearable
            :options="filterDepartmentOptions"
            placeholder="全部部门"
          />
          <t-select
            v-model="filters.status"
            class="org-filter-select"
            size="small"
            aria-label="状态"
            clearable
            :options="userStatusOptions"
            placeholder="全部状态"
          />
        </div>
        <div
          v-if="mobile"
          class="employee-cards"
          aria-label="人员目录"
          :aria-busy="directoryLoading"
        >
          <article
            v-for="row in filteredUsers"
            :key="row.id"
            class="employee-card"
          >
            <header>
              <h3>{{ row.name }}</h3>
              <t-tag :theme="row.status === 'active' ? 'success' : 'default'" size="small" variant="light">
                {{ userStatusText(row.status) }}
              </t-tag>
            </header>
            <p>
              <span>{{ row.departmentName }}</span>
              <span aria-hidden="true"> · </span>
              <span class="jg-mono-code">{{ row.phone }}</span>
            </p>
            <dl>
              <div><dt>首次改密</dt><dd>{{ mustChangePasswordText(row.mustChangePassword) }}</dd></div>
              <div><dt>公司岗位</dt><dd>{{ globalPositionsText(row) }}</dd></div>
              <div><dt>项目归属</dt><dd>{{ rosterProjectsText(row) }}</dd></div>
              <div><dt>项目岗位</dt><dd>{{ projectPositionsText(row) }}</dd></div>
            </dl>
            <OrganizationPersonActions
              v-if="hasAnyManageableUser"
              :user="row"
              :can-manage="canManagePerson(row.id)"
              :can-manage-roles="canManagePersonRoles(row.id)"
              :can-manage-personnel="canManagePersonnel(row.id)"
              :current-user-id="auth.user?.id"
              @details="openPersonnel(row)"
              @security="openUser(row)"
              @add="openRole(row, 'add')"
              @remove="openRole(row, 'remove')"
              @reset="passwordResetUser = row"
              @phone="phoneChangeUser = row"
            />
          </article>
          <p v-if="!filteredUsers.length">
            {{ directoryLoading ? '正在读取人员' : '暂无人员' }}
          </p>
        </div>
        <div
          v-else
          class="jg-table-region org-users-table"
          :style="{ '--org-users-table-min-width': userTableMinWidth }"
        >
          <JgLedgerTable
            row-key="id"
            size="small"
            table-width-mode="auto"
            scroll-mode="viewport"
            :table-content-width="userTableMinWidth"
            :preferences="userTablePrefs"
            :data="sortedUsers"
            :loading="directoryLoading"
            empty="暂无人员"
          >
            <template #toolbar-left>
              <span class="org-muted">共 {{ sortedUsers.length }} 人</span>
            </template>
            <template #phone="{ row }">
              <span class="jg-mono-code">{{ row.phone }}</span>
            </template>
            <template #operation="{ row }">
              <OrganizationPersonActions
                :user="row"
                :can-manage="canManagePerson(row.id)"
                :can-manage-roles="canManagePersonRoles(row.id)"
                :can-manage-personnel="canManagePersonnel(row.id)"
                :current-user-id="auth.user?.id"
                @details="openPersonnel(row)"
                @security="openUser(row)"
                @add="openRole(row, 'add')"
                @remove="openRole(row, 'remove')"
                @reset="passwordResetUser = row"
                @phone="phoneChangeUser = row"
              />
            </template>
            <template #status="{ row }">
              <t-tag
                size="small"
                :theme="row.status === 'active' ? 'success' : 'default'"
                variant="light"
              >
                {{ userStatusText(row.status) }}
              </t-tag>
            </template>
            <template #mustChangePassword="{ row }">
              <t-tag
                size="small"
                :theme="row.mustChangePassword ? 'warning' : 'success'"
                variant="light"
              >
                {{ mustChangePasswordText(row.mustChangePassword) }}
              </t-tag>
            </template>
            <template #globalPositions="{ row }">
              <span class="org-positions-cell">{{ globalPositionsText(row) }}</span>
            </template>
            <template #projectPositions="{ row }">
              <span class="org-positions-cell">{{ projectPositionsText(row) }}</span>
            </template>
            <template #rosterProjects="{ row }">
              <span class="org-positions-cell">{{ rosterProjectsText(row) }}</span>
            </template>
          </JgLedgerTable>
        </div>
      </div>

      <div v-show="activeSection === 'structure'" class="org-tab-pane org-tab-pane--padded">
        <div class="organization-grid">
          <div class="org-subpanel">
            <div class="org-subpanel__head">
              <h3>部门层级</h3>
              <t-button
                v-if="capabilities?.canManageDepartments"
                variant="outline"
                size="small"
                :disabled="refreshing"
                @click="openDepartment()"
              >
                新增部门
              </t-button>
            </div>
            <div v-if="mobile" class="department-cards" :aria-busy="directoryLoading">
              <p v-if="!flatDepartments.length">{{ directoryLoading ? '正在读取部门' : '暂无部门' }}</p>
              <article v-for="row in flatDepartments" :key="row.id" class="department-card">
                <div>
                  <h4>{{ row.path }}</h4>
                  <p>{{ departmentStatusText(row.isActive) }}</p>
                </div>
                <t-button
                  v-if="capabilities?.canManageDepartments"
                  variant="text"
                  size="small"
                  @click="openDepartment(row)"
                >
                  调整部门
                </t-button>
              </article>
            </div>
            <div v-else class="jg-table-region org-departments-table">
              <JgLedgerTable
                row-key="id"
                size="small"
                table-width-mode="auto"
                scroll-mode="viewport"
                :preferences="departmentTablePrefs"
                :data="sortedDepartments"
                :loading="directoryLoading"
                empty="暂无部门"
              >
                <template #operation="{ row }">
                  <t-button
                    v-if="capabilities?.canManageDepartments"
                    variant="text"
                    size="small"
                    @click="openDepartment(row)"
                  >
                    调整部门
                  </t-button>
                </template>
                <template #name="{ row }">
                  <span class="department-name">{{ row.path }}</span>
                </template>
                <template #isActive="{ row }">
                  <t-tag
                    size="small"
                    :theme="row.isActive ? 'success' : 'default'"
                    variant="light"
                  >
                    {{ departmentStatusText(row.isActive) }}
                  </t-tag>
                </template>
              </JgLedgerTable>
            </div>
          </div>

          <div class="org-subpanel">
            <div class="org-subpanel__head">
              <h3>系统预设岗位</h3>
            </div>
            <div class="position-tags">
              <t-tag
                v-for="position in directory.positions"
                :key="position.id"
                variant="light"
              >
                {{ position.name }}
              </t-tag>
              <span v-if="!directory.positions.length" class="org-muted">暂无岗位</span>
            </div>
          </div>
        </div>
      </div>

      <div
        v-if="isTechnicalAdmin"
        v-show="activeSection === 'integrity'"
        class="org-tab-pane org-tab-pane--padded"
      >
        <div class="integrity-card-content">
          <p class="integrity-policy-note">{{ integrityPolicyText }}</p>
          <t-alert
            v-if="integrityMessage"
            theme="error"
            :title="integrityMessage"
            :close="false"
          />
          <template v-if="permissionIntegrity">
            <div class="readiness-tags">
              <t-tag
                v-for="tag in integrityReadinessTags"
                :key="tag.label"
                size="small"
                :theme="tag.tone"
                variant="light"
              >
                {{ tag.label }}
              </t-tag>
            </div>
            <BusinessStatusSummary :items="integritySummaryItems" />
            <div
              v-if="mobile"
              class="integrity-cards"
              aria-label="岗位权限检查结果"
              :aria-busy="integrityLoading"
            >
              <p v-if="!sortedIntegrityIssueRows.length" class="org-muted">
                {{ integrityLoading ? '正在检查岗位权限数据…' : '未发现权限数据问题' }}
              </p>
              <article
                v-for="row in sortedIntegrityIssueRows"
                :key="row.key"
                class="integrity-card"
              >
                <header class="integrity-card__header">
                  <h3>{{ row.issueLabel }}</h3>
                  <t-tag
                    size="small"
                    :theme="row.severityTone"
                    variant="light"
                  >
                    {{ row.severityLabel }}
                  </t-tag>
                </header>
                <p class="integrity-card__message">{{ row.message }}</p>
                <dl class="integrity-card__meta">
                  <div><dt>来源</dt><dd>{{ row.sourceLabel }}</dd></div>
                  <div><dt>人员</dt><dd>{{ row.userId }}</dd></div>
                  <div><dt>项目</dt><dd>{{ row.projectId }}</dd></div>
                  <div><dt>岗位</dt><dd>{{ row.roleKey }}</dd></div>
                  <div><dt>相关记录</dt><dd class="jg-mono-code">{{ row.assignmentIds }}</dd></div>
                </dl>
              </article>
            </div>
            <div v-else class="jg-table-region jg-table-region--wide">
              <JgLedgerTable
                row-key="key"
                size="small"
                table-width-mode="wide"
                scroll-mode="viewport"
                :preferences="integrityTablePrefs"
                :data="sortedIntegrityIssueRows"
                :loading="integrityLoading"
                empty="未发现权限数据问题"
              >
                <template #severity="{ row }">
                  <t-tag
                    size="small"
                    :theme="row.severityTone"
                    variant="light"
                  >
                    {{ row.severityLabel }}
                  </t-tag>
                </template>
                <template #issue="{ row }">
                  <div class="integrity-issue">
                    <span class="integrity-issue__title">{{ row.issueLabel }}</span>
                    <span class="integrity-issue__message">{{ row.message }}</span>
                  </div>
                </template>
              </JgLedgerTable>
            </div>
          </template>
        </div>
      </div>
    </section>

    <OrganizationUserCreationDrawer
      v-if="createUserVisible && capabilities?.canCreateUser"
      visible
      :department-options="manageableDepartmentOptions"
      :role-options="initialRoleOptions"
      :project-options="activeProjectOptions"
      :can-manage-departments="Boolean(capabilities?.canManageDepartments)"
      @close="createUserVisible = false"
      @created="finishManagement"
      @create-department="openDepartmentFromUserCreation"
    />
    <PersonnelDetailsDrawer
      v-if="personnelUser && capabilities"
      :visible="personnelVisible"
      :user="personnelUser"
      :directory="directory"
      :capabilities="capabilities"
      @close="personnelVisible = false"
      @pending="pendingPersonnel = $event"
      @saved="finishPersonnel"
    />
    <AccountCredentialDialog
      v-if="passwordResetUser"
      :id="passwordResetUser.id"
      :name="passwordResetUser.name"
      kind="users"
      @close="passwordResetUser = undefined"
      @saved="loadDirectory"
    />
    <AccountPhoneChangeDialog
      v-if="phoneChangeUser"
      :id="phoneChangeUser.id"
      :name="phoneChangeUser.name"
      @close="phoneChangeUser = undefined"
      @saved="loadDirectory"
    />
    <OrganizationDetailsDrawer
      v-if="detailsVisible"
      :directory="directory"
      :department="selectedDepartment"
      :user="selectedUser"
      @close="detailsVisible = false"
      @saved="finishManagement"
    />
    <OrganizationRoleAdditionDrawer
      v-if="roleMode === 'add'"
      visible
      :user="selectedUser ?? null"
      :projects="directory.projects"
      :positions="manageablePositions"
      @close="roleMode = null"
      @applied="finishManagement"
    />
    <OrganizationRoleRemovalDrawer
      v-if="roleMode === 'remove'"
      visible
      :user="selectedUser ?? null"
      :projects="directory.projects"
      :positions="manageablePositions"
      @close="roleMode = null"
      @applied="finishManagement"
    />
  </section>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../api/error-message";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useAuthStore } from "../../auth/auth.store";
import { useTablePreferences } from "../../app/use-table-preferences";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgLedgerTable from "../../components/JgLedgerTable.vue";
import { loadPendingPersonnel } from "./personnel-pending";
import { usePersonnelMobile } from "./use-personnel-mobile";
import OrganizationPersonActions from "./components/OrganizationPersonActions.vue";
import PersonnelDetailsDrawer from "./components/PersonnelDetailsDrawer.vue";
import OrganizationUserCreationDrawer from "./components/OrganizationUserCreationDrawer.vue";
import OrganizationDetailsDrawer from "./components/OrganizationDetailsDrawer.vue";
import OrganizationRoleAdditionDrawer from "./components/OrganizationRoleAdditionDrawer.vue";
import OrganizationRoleRemovalDrawer from "./components/OrganizationRoleRemovalDrawer.vue";
import EmployeeApplicationsCard from "./components/EmployeeApplicationsCard.vue";
import AccountPhoneChangeDialog from "../../components/AccountPhoneChangeDialog.vue";
import AccountCredentialDialog from "../../components/AccountCredentialDialog.vue";
import BusinessStatusSummary from "../../components/BusinessStatusSummary.vue";
import type { BusinessStatusSummaryItem } from "../../components/business-status-summary.config";
import {
  fetchOrganizationDirectory,
  fetchEmploymentHistory,
  fetchOrganizationManagementCapabilities,
  type OrganizationManagementCapabilities,
  type OrganizationDirectoryUser,
  fetchPermissionIntegrity,
  type OrganizationDirectory,
  type PermissionIntegrityReadModel
} from "../../api/organization.api";
import {
  departmentStatusText,
  activeOrganizationProjectOptions,
  type FlatOrganizationDepartment,
  type PermissionIntegrityIssueRow,
  filterOrganizationUsers,
  flattenDepartmentTree,
  globalPositionsText,
  mustChangePasswordText,
  permissionIntegrityIssueRows as buildPermissionIntegrityIssueRows,
  permissionIntegrityPolicyText,
  permissionIntegrityReadinessTag,
  permissionIntegritySummaryItems,
  projectPositionsText,
  rosterProjectsText,
  userStatusText
} from "./organization.config";
import {
  ORGANIZATION_DEPARTMENT_COLUMNS,
  ORGANIZATION_INTEGRITY_COLUMNS,
  ORGANIZATION_USER_COLUMNS,
  sortOrganizationDepartments,
  sortOrganizationUsers,
  sortPermissionIntegrityRows
} from "./organization-ledger.config";

const emptyDirectory = (): OrganizationDirectory => ({
  summary: { departments: 0, activeUsers: 0, inactiveUsers: 0, positions: 0 },
  departments: [],
  users: [],
  projects: [],
  positions: []
});

defineProps<{ embedded?: boolean }>();

const mobile = usePersonnelMobile();
const personnelUser = ref<OrganizationDirectoryUser>();
const personnelVisible = ref(false);
const pendingPersonnel = ref(false);
const savedMessage = ref("");
const directory = reactive<OrganizationDirectory>(emptyDirectory());
const auth = useAuthStore();
const isTechnicalAdmin = computed(
  () => auth.user?.globalRoleKeys.includes("super_admin") ?? false
);
const capabilities = ref<OrganizationManagementCapabilities | null>(null);
const applicationRefreshKey = ref(0);
const passwordResetUser = ref<OrganizationDirectoryUser>();
const phoneChangeUser = ref<OrganizationDirectoryUser>();
const createUserVisible = ref(false);
const detailsVisible = ref(false);
const selectedDepartment = ref<FlatOrganizationDepartment>();
const selectedUser = ref<OrganizationDirectoryUser>();
const roleMode = ref<"add" | "remove" | null>(null);
const manageablePositions = computed(() => directory.positions.filter((position) => capabilities.value?.manageableRoleKeys.includes(position.key)));
const initialRoleOptions = computed(() => manageablePositions.value.filter((position) => position.key !== "super_admin").map((position) => ({ label: position.name, value: position.key })));
const activeProjectOptions = computed(() => activeOrganizationProjectOptions(directory.projects));
const manageableDepartmentOptions = computed(() => flatDepartments.value.filter((department) => department.isActive && capabilities.value?.manageableDepartmentIds.includes(department.id)).map((department) => ({ label: department.path, value: department.id })));
const directoryLoaded = ref(false);
const isZeroDepartmentState = computed(
  () => !directoryLoading.value && !directoryMessage.value && directoryLoaded.value && directory.summary.departments === 0
);
function openDepartment(department?: FlatOrganizationDepartment) { selectedUser.value = undefined; selectedDepartment.value = department; detailsVisible.value = true; }
function openDepartmentFromUserCreation() { createUserVisible.value = false; openDepartment(); }
async function openUser(user: OrganizationDirectoryUser) {
  if (user.status === "inactive" && canManagePersonnel(user.id)) {
    try {
      const history = await fetchEmploymentHistory(user.id);
      if (history.periods.length && history.periods.every((period) => period.endedAt !== null)) { openPersonnel(user); return; }
    } catch (error) { directoryMessage.value = formatUnknownApiError(error, "请先核对任职履历，已离职人员须办理返聘"); return; }
  }
  selectedDepartment.value = undefined; selectedUser.value = user; detailsVisible.value = true;
}
function canManagePersonnel(id: string) { return canManagePerson(id) && auth.user?.globalRoleKeys.some((role) => role === "chairman" || role === "comprehensive_director") === true; }
function openPersonnel(user: OrganizationDirectoryUser) { if (!pendingPersonnel.value) personnelUser.value = user; personnelVisible.value = true; }
async function finishPersonnel() { personnelVisible.value = false; savedMessage.value = "人事办理已保存"; await refreshPage(); }
function openRole(user: OrganizationDirectoryUser, mode: "add" | "remove") { selectedUser.value = user; roleMode.value = mode; }
function canManagePerson(id: string) { return capabilities.value?.manageableUserIds.includes(id) === true; }
function canManagePersonRoles(id: string) { return (capabilities.value?.manageableRoleUserIds ?? capabilities.value?.manageableUserIds)?.includes(id) === true; }
async function finishManagement() { createUserVisible.value = false; detailsVisible.value = false; roleMode.value = null; await refreshPage(); }
const permissionIntegrity = ref<PermissionIntegrityReadModel | null>(null);
const directoryLoading = ref(false);
const activeSection = ref<"users" | "structure" | "integrity">("users");
const integrityLoading = ref(false);
const refreshing = ref(false);
const directoryMessage = ref("");
const integrityMessage = ref("");
const filters = reactive<{
  keyword: string;
  departmentId: string | undefined;
  status: "active" | "inactive" | undefined;
}>({ keyword: "", departmentId: undefined, status: undefined });

const filteredUsers = computed(() => filterOrganizationUsers(directory.users, filters));
const hasAnyManageableUser = computed(() =>
  filteredUsers.value.some(
    (row) =>
      canManagePerson(row.id) ||
      canManagePersonRoles(row.id) ||
      canManagePersonnel(row.id)
  )
);
const userTableColumns = computed(() =>
  hasAnyManageableUser.value
    ? ORGANIZATION_USER_COLUMNS
    : ORGANIZATION_USER_COLUMNS.filter((column) => column.key !== "operation")
);
const userTablePrefs = useTablePreferences<OrganizationDirectoryUser>({
  pageId: "organization-users",
  schemaVersion: 4,
  userId: () => auth.user?.id,
  columns: userTableColumns
});
const userTableMinWidth = computed(() => {
  const total = userTablePrefs.resolvedColumns.value.reduce((sum, col) => {
    const raw = Number(col.width ?? col.minWidth ?? 120);
    return sum + (Number.isFinite(raw) && raw > 0 ? raw : 120);
  }, 0);
  return `${total}px`;
});
const departmentTablePrefs = useTablePreferences<FlatOrganizationDepartment>({
  pageId: "organization-departments",
  schemaVersion: 3,
  userId: () => auth.user?.id,
  columns: ORGANIZATION_DEPARTMENT_COLUMNS
});
const integrityTablePrefs = useTablePreferences<PermissionIntegrityIssueRow>({
  pageId: "organization-permission-integrity",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: ORGANIZATION_INTEGRITY_COLUMNS
});
const userStatusOptions = [
  { label: "启用", value: "active" },
  { label: "停用", value: "inactive" }
];

const flatDepartments = computed(() => flattenDepartmentTree(directory.departments));
const sortedDepartments = computed(() =>
  sortOrganizationDepartments(flatDepartments.value, departmentTablePrefs.sort.value)
);
const filterDepartmentOptions = computed(() =>
  flatDepartments.value.map((department) => ({ label: department.path, value: department.id }))
);
const sortedUsers = computed(() =>
  sortOrganizationUsers(filteredUsers.value, userTablePrefs.sort.value)
);
const summaryItems = computed<BusinessStatusSummaryItem[]>(() => [
  { label: "部门数", value: String(directory.summary.departments), tone: "primary" },
  { label: "启用人员", value: String(directory.summary.activeUsers), tone: "success" },
  { label: "停用人员", value: String(directory.summary.inactiveUsers), tone: "warning" },
  { label: "岗位数", value: String(directory.summary.positions), tone: "default" }
]);
const integrityPolicyText = computed(() =>
  permissionIntegrity.value
    ? permissionIntegrityPolicyText(permissionIntegrity.value.policy)
    : "正在读取全局与项目岗位规范源及兼容读取策略。"
);
const integrityReadinessTags = computed(() =>
  permissionIntegrity.value
    ? [
        permissionIntegrityReadinessTag("canonical", permissionIntegrity.value.readiness),
        permissionIntegrityReadinessTag("migration", permissionIntegrity.value.readiness)
      ]
    : []
);
const integritySummaryItems = computed<BusinessStatusSummaryItem[]>(() =>
  permissionIntegrity.value ? permissionIntegritySummaryItems(permissionIntegrity.value.summary) : []
);
const integrityIssueRows = computed(() =>
  permissionIntegrity.value
    ? buildPermissionIntegrityIssueRows(permissionIntegrity.value.issues, directory)
    : []
);
const sortedIntegrityIssueRows = computed(() =>
  sortPermissionIntegrityRows(integrityIssueRows.value, integrityTablePrefs.sort.value)
);

let permissionIntegrityLoaded = false;

watch(activeSection, (section) => {
  if (section === "integrity" && !permissionIntegrityLoaded) {
    permissionIntegrityLoaded = true;
    void loadPermissionIntegrity();
  }
});

onMounted(() => {
  void loadDirectory();
});

async function loadDirectory() {
  directoryLoading.value = true;
  try {
    const [result, access] = await Promise.all([fetchOrganizationDirectory(), fetchOrganizationManagementCapabilities()]);
    capabilities.value = access;
    Object.assign(directory, result);
    const pending = loadPendingPersonnel(auth.user?.id ?? "");
    if (pending && !personnelUser.value) {
      const user = result.users.find((row) => row.id === pending.userId);
      if (user && canManagePersonnel(user.id)) { personnelUser.value = user; pendingPersonnel.value = true; personnelVisible.value = true; }
    }
    applicationRefreshKey.value += 1;
    directoryLoaded.value = true;
    directoryMessage.value = "";
  } catch (error) {
    capabilities.value = null;
    directoryMessage.value = formatUnknownApiError(error, "读取组织目录失败，请稍后重试。");
  } finally {
    directoryLoading.value = false;
  }
}

async function loadPermissionIntegrity() {
  if (!isTechnicalAdmin.value) {
    permissionIntegrity.value = null;
    integrityMessage.value = "";
    return;
  }
  integrityLoading.value = true;
  try {
    permissionIntegrity.value = await fetchPermissionIntegrity();
    integrityMessage.value = "";
  } catch (error) {
    integrityMessage.value =
      formatUnknownApiError(error, "读取权限完整性预检失败，请稍后重试。");
  } finally {
    integrityLoading.value = false;
  }
}

async function refreshPage() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const tasks: Array<Promise<void>> = [loadDirectory()];
    if (activeSection.value === "integrity" || permissionIntegrityLoaded) {
      permissionIntegrityLoaded = true;
      tasks.push(loadPermissionIntegrity());
    }
    await Promise.all(tasks);
  } finally {
    refreshing.value = false;
  }
}
</script>

<style scoped>
.employee-cards,
.department-cards,
.integrity-cards {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-sm);
}

.employee-card,
.department-card,
.integrity-card {
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  overflow-wrap: anywhere;
}

.employee-card,
.integrity-card {
  display: grid;
  gap: var(--jg-space-sm);
}

.employee-card header,
.department-card,
.integrity-card__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.employee-card h3,
.department-card h3,
.integrity-card h3 {
  margin: 0;
  font-size: var(--jg-font-size-section-title);
}

.employee-card p,
.department-card p,
.employee-card dl,
.integrity-card__message,
.integrity-card__meta {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.employee-card dl,
.integrity-card__meta {
  display: grid;
  gap: var(--jg-space-xs);
}

.employee-card dt,
.employee-card dd,
.integrity-card__meta dt,
.integrity-card__meta dd {
  display: inline;
  margin: 0;
}

.employee-card dt,
.integrity-card__meta dt {
  margin-right: var(--jg-space-sm);
}

.employee-card dd,
.integrity-card__meta dd {
  color: var(--jg-color-text-secondary);
}

.org-users-table :deep(.t-table__content > table) {
  min-width: var(--org-users-table-min-width, var(--jg-layout-ledger-table-min-width));
}

.org-departments-table :deep(.t-table__content > table) {
  min-width: 100%;
}

.organization-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  gap: var(--jg-space-md);
}

.org-empty-dept-guide {
  margin: var(--jg-space-sm) var(--jg-space-md) 0;
}

.org-positions-cell {
  display: block;
  white-space: normal;
  word-break: keep-all;
  overflow-wrap: break-word;
  line-height: var(--jg-line-height-body);
}

.position-tags,
.readiness-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}

.org-rules-toggle {
  position: relative;
  font-size: 12px;
}

.org-rules-toggle summary {
  cursor: pointer;
  color: var(--jg-color-text-secondary);
  list-style: none;
  padding: 4px 10px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
}

.org-rules-toggle summary::-webkit-details-marker {
  display: none;
}

.org-rules-toggle p {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: var(--jg-z-summary-bar);
  width: min(360px, 86vw);
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--jg-color-border);
  border-radius: 4px;
  background: var(--jg-color-bg-panel);
  color: var(--jg-color-text-secondary);
  line-height: 1.5;
}

.org-workspace-card { overflow: hidden; }

.org-tabs-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding-inline-end: 16px;
}

.org-tabs-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

.org-inline-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  margin: 0;
  padding-inline-end: 6px;
}

.org-inline-stats > div {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.org-inline-stats dt {
  font-size: 12px;
  color: var(--jg-color-text-secondary);
}

.org-inline-stats dd {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
  font-variant-numeric: tabular-nums;
}

.org-tab-pane { display: grid; min-width: 0; }
.org-tab-pane--padded { padding: 16px; }
.org-applications-inline {
  padding: 12px 16px;
  border-bottom: 1px solid var(--jg-color-border);
}

.organization-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 0.65fr);
  gap: 16px;
  align-items: start;
}

.org-subpanel {
  display: grid;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-panel);
}

.org-subpanel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.org-subpanel__head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--jg-color-text-primary);
}

.org-muted { font-size: 13px; color: var(--jg-color-text-secondary); }

.integrity-policy-note {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--jg-color-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: 13px;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.org-filter-keyword { flex: 1 1 240px; max-width: 320px; }
.org-filter-select { flex: 0 1 168px; min-width: 140px; }

.employee-cards { padding: 12px; }

.department-name {
  white-space: normal;
  overflow-wrap: anywhere;
}

.position-tags {
  flex-wrap: wrap;
}

.integrity-card-content,
.integrity-issue {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
}

.integrity-issue {
  gap: var(--jg-space-xs);
}

.integrity-issue__title {
  color: var(--jg-color-text-primary);
}

.integrity-issue__message {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 840px) {
  .organization-grid {
    grid-template-columns: 1fr;
  }

  .org-rules-toggle p {
    left: 0;
    right: auto;
  }

  .filter-bar {
    flex-direction: column;
    align-items: stretch;
  }

  .org-filter-keyword,
  .org-filter-select {
    flex: 1 1 auto;
    width: 100%;
    max-width: none;
  }
}

@media (max-width: 767px) {
  .organization-grid {
    grid-template-columns: 1fr;
  }

  .org-rules-toggle p {
    left: 0;
    right: auto;
  }

  .filter-bar {
    flex-direction: column;
    align-items: stretch;
  }

  .org-filter-keyword,
  .org-filter-select {
    flex: 1 1 auto;
    width: 100%;
    max-width: none;
  }
}
</style>
