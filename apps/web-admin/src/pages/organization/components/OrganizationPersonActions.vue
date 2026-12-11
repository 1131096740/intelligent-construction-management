<script setup lang="ts">
import { computed } from "vue";
import type { DropdownOption } from "tdesign-vue-next";
import type { OrganizationDirectoryUser } from "../../../api/organization.api";

type ActionEvent = "details" | "security" | "add" | "remove" | "reset" | "phone";

const props = defineProps<{
  user: OrganizationDirectoryUser;
  canManage: boolean;
  canManageRoles: boolean;
  canManagePersonnel: boolean;
  currentUserId?: string;
}>();

const emit = defineEmits<{
  details: [];
  security: [];
  add: [];
  remove: [];
  reset: [];
  phone: [];
}>();

const moreOptions = computed<DropdownOption[]>(() => {
  const normal: DropdownOption[] = [];
  const destructive: DropdownOption[] = [];
  const isActive = props.user.status === "active";

  if (props.canManageRoles && isActive) {
    normal.push({ content: "新增岗位", value: "add" });
  }
  if (props.canManage && isActive) {
    normal.push({ content: "重置密码", value: "reset" });
    normal.push({ content: "更换手机号", value: "phone" });
  }
  if (props.canManage && !isActive) {
    normal.push({ content: "重新启用", value: "security" });
  }
  if (props.canManage && isActive) {
    destructive.push({ content: "部门 / 停用", value: "security", theme: "error" });
  }
  if (props.canManageRoles) {
    destructive.push({ content: "撤销岗位", value: "remove", theme: "error" });
  }

  if (normal.length > 0 && destructive.length > 0) {
    normal[normal.length - 1] = { ...normal[normal.length - 1], divider: true };
  }
  return [...normal, ...destructive];
});

function onMoreAction(option: DropdownOption) {
  const value = option.value as ActionEvent | undefined;
  if (value === "security") emit("security");
  else if (value === "add") emit("add");
  else if (value === "remove") emit("remove");
  else if (value === "reset") emit("reset");
  else if (value === "phone") emit("phone");
}
</script>

<template>
  <div
    v-if="canManage || canManageRoles || canManagePersonnel"
    class="person-actions"
  >
    <t-button
      v-if="canManagePersonnel"
      size="small"
      variant="text"
      theme="primary"
      @click="emit('details')"
    >
      员工详情
    </t-button>
    <t-dropdown
      v-if="moreOptions.length"
      :options="moreOptions"
      trigger="click"
      @click="onMoreAction"
    >
      <t-button
        size="small"
        variant="text"
        :theme="canManagePersonnel ? 'default' : 'primary'"
      >
        {{ canManagePersonnel ? "更多" : "操作" }}
      </t-button>
    </t-dropdown>
  </div>
  <span
    v-else
    class="person-actions__muted"
  >{{ user.id === currentUserId ? "当前账号" : "无管理权限" }}</span>
</template>

<style scoped>
.person-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: var(--jg-space-xs);
}

.person-actions :deep(.t-button) {
  padding-inline: var(--jg-space-xs);
  font-size: var(--jg-font-size-body);
}

.person-actions__muted {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
</style>
