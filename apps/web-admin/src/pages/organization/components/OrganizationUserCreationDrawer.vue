<template>
  <JgSlideDrawer
    :visible="visible"
    title="新增人员和账号"
    size="medium"
    :dirty="isDirty"
    :busy="submitting"
    :close-on-esc="false"
    @close="requestClose"
  >
    <div class="user-creation-drawer jg-surface-panel">
      <template v-if="createdResult">
        <t-alert
          theme="success"
          :title="createdResult.temporaryPassword ? '账号已创建，临时密码 24 小时内有效、仅展示这一次，首次登录必须修改。' : '人员和账号已创建成功，首次登录必须修改密码。'"
          :close="false"
        />
        <label
          v-if="createdResult.temporaryPassword"
          class="creation-credential-field"
        >
          <span>一次性随机临时密码（24 小时内有效，仅展示这一次）</span>
          <t-input
            :model-value="createdResult.temporaryPassword"
            readonly
          />
        </label>
        <p class="creation-credential-hint">
          {{ createdResult.temporaryPassword ? '请通过线下安全渠道将该一次性随机初始密码告知本人，并提醒其 24 小时内首次登录立即修改。' : '请通过线下安全渠道提醒本人使用初始密码在 24 小时内首次登录并完成改密。' }}
        </p>
        <div class="drawer-actions">
          <t-button
            theme="primary"
            @click="acknowledgeAndClose"
          >
            {{ createdResult.temporaryPassword ? '我已知晓，关闭' : '完成并关闭' }}
          </t-button>
        </div>
      </template>

      <template v-else>
        <t-alert
          theme="info"
          title="人员创建后姓名固定为“待本人确认”，并获得所选初始岗位；首次登录时由本人填写真实姓名并强制改密。"
          :close="false"
        />
        <t-alert
          theme="warning"
          title="账号创建后将生成 24 小时有效的一次性随机临时密码。请通过线下安全渠道转交本人，并提醒其首次登录必须修改。"
          :close="false"
        />
        <t-alert
          v-if="hasNoDepartments"
          theme="warning"
          title="当前暂无可用部门，暂时无法创建人员"
          :message="canManageDepartments ? '请先创建一个启用部门，完成后即可继续新建人员和账号。' : '请联系公司管理员先创建并启用部门后再新建人员和账号。'"
          :close="false"
        >
          <template
            v-if="canManageDepartments"
            #operation
          >
            <t-button
              theme="primary"
              size="small"
              :disabled="submitting"
              @click="goToCreateDepartment"
            >
              立即新建部门
            </t-button>
          </template>
        </t-alert>
        <t-alert
          v-if="message"
          theme="error"
          :title="message"
          :close="false"
        />

        <t-form label-align="top">
          <BusinessEntryForm
            v-model="entryDraft"
            :definition="entryDefinition"
            :readonly="submitting"
            :options-by-field="{ departmentId: departmentOptions, initialRoleKey: roleOptions, projectId: projectOptions }"
          />
          <t-form-item label="管理员当前密码">
            <t-input
              v-model="form.confirmationPassword"
              type="password"
              autocomplete="current-password"
              :disabled="submitting"
              placeholder="请验证管理员当前密码"
            />
          </t-form-item>
        </t-form>

        <div class="drawer-actions">
          <t-button
            variant="outline"
            :disabled="submitting"
            @click="requestClose"
          >
            取消
          </t-button>
          <t-button
            theme="primary"
            :loading="submitting"
            :disabled="hasNoDepartments"
            @click="submitCreation"
          >
            创建人员和账号
          </t-button>
        </div>
      </template>
    </div>
  </JgSlideDrawer>
</template>

<script setup lang="ts">
import { formatUnknownApiError } from "../../../api/error-message";
import { ORGANIZATION_USER_ENTRY_DEFINITION, type BusinessEntryDraftPayload, type RoleKey } from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import JgSlideDrawer from "../../../components/JgSlideDrawer.vue";
import { computed, reactive, ref, watch } from "vue";
import {
  createOrganizationUser,
  fetchOrganizationManagementCapabilities,
  GLOBAL_ORGANIZATION_ROLE_KEYS,
  DUAL_SCOPE_ORGANIZATION_ROLE_KEYS,
  type CreateOrganizationUserResult
} from "../../../api/organization.api";
import {
  buildOrganizationUserCreatePayload,
  emptyOrganizationUserCreationForm
} from "../organization-user-creation";

const props = defineProps<{
  visible: boolean;
  departmentOptions: Array<{ label: string; value: string }>;
  roleOptions: Array<{ label: string; value: RoleKey }>;
  projectOptions: Array<{ label: string; value: string }>;
  canManageDepartments?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  created: [];
  "create-department": [];
  "busy-change": [busy: boolean];
}>();

const hasNoDepartments = computed(() => props.departmentOptions.length === 0);

function goToCreateDepartment() {
  if (submitting.value) return;
  resetDrawer();
  emit("create-department");
}

const form = reactive(emptyOrganizationUserCreationForm());
const submitting = ref(false);
const message = ref("");
const createdResult = ref<CreateOrganizationUserResult | null>(null);
const isDirty = computed(
  () =>
    props.visible &&
    !submitting.value &&
    !createdResult.value &&
    Boolean(form.phone.trim() || form.departmentId || form.initialRoleKey || form.projectId)
);
const dualScopeRole = computed(() => DUAL_SCOPE_ORGANIZATION_ROLE_KEYS.includes(form.initialRoleKey as RoleKey));
const requiresProject = computed(
  () =>
    Boolean(form.initialRoleKey) &&
    (dualScopeRole.value ? form.initialRoleScope === "project" : !GLOBAL_ORGANIZATION_ROLE_KEYS.includes(form.initialRoleKey as RoleKey))
);

const entryDefinition = computed(() => ({
  ...ORGANIZATION_USER_ENTRY_DEFINITION,
  fields: ORGANIZATION_USER_ENTRY_DEFINITION.fields.filter((field) => ["phone", "departmentId", "initialRoleKey", ...(dualScopeRole.value ? ["initialRoleScope"] : []), ...(requiresProject.value ? ["projectId"] : [])].includes(field.key))
}));
const entryDraft = computed<BusinessEntryDraftPayload>({
  get: () => ({ sceneKey: entryDefinition.value.key, values: { phone: form.phone, departmentId: form.departmentId, initialRoleKey: form.initialRoleKey, initialRoleScope: form.initialRoleScope, projectId: form.projectId } }),
  set: ({ values }) => {
    form.phone = String(values.phone ?? ""); form.departmentId = String(values.departmentId ?? "");
    form.initialRoleKey = String(values.initialRoleKey ?? "") as RoleKey | "";
    form.initialRoleScope = values.initialRoleScope === "global" || values.initialRoleScope === "project" ? values.initialRoleScope : "";
    form.projectId = String(values.projectId ?? "");
  }
});

watch(() => form.initialRoleKey, () => { form.initialRoleScope = ""; form.projectId = ""; });
watch(requiresProject, (required) => {
  if (!required) form.projectId = "";
});

watch(submitting, (busy) => emit("busy-change", busy), { immediate: true });
watch(
  () => props.visible,
  () => {
    resetDrawer();
  }
);

function resetSensitiveFields() {
  form.confirmationPassword = "";
}

function resetDrawer() {
  Object.assign(form, emptyOrganizationUserCreationForm());
  submitting.value = false;
  message.value = "";
  createdResult.value = null;
}

function acknowledgeAndClose() {
  resetDrawer();
  emit("created");
}

function requestClose() {
  if (submitting.value) return;
  if (createdResult.value) {
    acknowledgeAndClose();
    return;
  }
  resetDrawer();
  emit("close");
}

async function submitCreation() {
  if (submitting.value) return;
  submitting.value = true;
  message.value = "";
  try {
    const result = await createOrganizationUserWithCapability(buildOrganizationUserCreatePayload(form));
    resetSensitiveFields();
    createdResult.value = result;
  } catch (error) {
    resetSensitiveFields();
    message.value = formatUnknownApiError(error, "创建人员失败，请稍后重试。");
  } finally {
    submitting.value = false;
  }
}

async function createOrganizationUserWithCapability(body: Parameters<typeof createOrganizationUser>[0]) {
  const capability = await fetchOrganizationManagementCapabilities();
  const operationAllowed = capability.canCreateUser;
  if (!operationAllowed) throw new Error("当前账号不能执行此组织管理操作");
  return createOrganizationUser(body);
}
</script>

<style scoped>
.user-creation-drawer {
  container-name: organization-drawer;
  container-type: inline-size;
  display: grid;
  gap: var(--jg-space-md);
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
}

.drawer-actions {
  justify-content: flex-end;
}

.creation-credential-field {
  display: grid;
  gap: var(--jg-space-xs);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
}

.creation-credential-hint {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-body);
}
</style>
