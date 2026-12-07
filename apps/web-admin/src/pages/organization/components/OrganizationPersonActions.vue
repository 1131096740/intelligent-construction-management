<script setup lang="ts">
import type { OrganizationDirectoryUser } from "../../../api/organization.api";

defineProps<{
  user: OrganizationDirectoryUser;
  canManage: boolean;
  canManageRoles: boolean;
  canManagePersonnel: boolean;
  currentUserId?: string;
}>();
const emit = defineEmits<{ details: []; security: []; add: []; remove: []; reset: []; phone: [] }>();
</script>

<template>
  <div
    v-if="canManage || canManageRoles"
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
    <t-button
      v-if="canManage"
      size="small"
      variant="text"
      @click="emit('security')"
    >
      {{ user.status === 'active' ? '部门 / 停用' : '重新启用' }}
    </t-button>
    <t-button
      v-if="canManageRoles && user.status === 'active'"
      size="small"
      variant="text"
      @click="emit('add')"
    >
      新增岗位
    </t-button>
    <t-button
      v-if="canManageRoles"
      size="small"
      variant="text"
      @click="emit('remove')"
    >
      撤销岗位
    </t-button>
    <t-button
      v-if="canManage && user.status === 'active'"
      size="small"
      variant="text"
      @click="emit('reset')"
    >
      重置密码
    </t-button>
    <t-button
      v-if="canManage && user.status === 'active'"
      size="small"
      variant="text"
      @click="emit('phone')"
    >
      更换手机号
    </t-button>
  </div>
  <span
    v-else
    class="person-actions__muted"
  >{{ user.id === currentUserId ? '当前账号' : '无管理权限' }}</span>
</template>

<style scoped>
.person-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 4px;
}

.person-actions :deep(.t-button) {
  padding-inline: 4px;
  font-size: 13px;
}

.person-actions__muted {
  color: var(--jg-color-text-secondary);
  font-size: 12px;
}
</style>
