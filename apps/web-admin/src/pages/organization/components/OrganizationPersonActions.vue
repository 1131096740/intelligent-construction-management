<script setup lang="ts">
import { computed } from "vue";
import type { OrganizationDirectoryUser } from "../../../api/organization.api";

const props = defineProps<{
  user: OrganizationDirectoryUser;
  canManage: boolean;
  canManageRoles: boolean;
  canManagePersonnel: boolean;
  currentUserId?: string;
}>();
const emit = defineEmits<{ details: []; security: []; add: []; remove: []; reset: []; phone: [] }>();

const hasMore = computed(() =>
  props.canManageRoles || (props.canManage && props.user.status === "active")
);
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
      {{ user.status === 'active' ? '部门/停用' : '重新启用' }}
    </t-button>
    <details
      v-if="hasMore"
      class="person-actions__more"
    >
      <summary>更多</summary>
      <div class="person-actions__menu">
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
          @click="emit('phone')"
        >
          更换手机号
        </t-button>
        <t-button
          v-if="canManage && user.status === 'active'"
          size="small"
          variant="text"
          @click="emit('reset')"
        >
          重置密码
        </t-button>
      </div>
    </details>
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
  flex-wrap: nowrap;
  gap: 2px;
}

.person-actions__more {
  position: relative;
}

.person-actions__more summary {
  cursor: pointer;
  list-style: none;
  padding: 2px 6px;
  font-size: 13px;
  color: var(--jg-text-secondary);
  border-radius: var(--jg-radius-control);
  white-space: nowrap;
}

.person-actions__more summary:hover {
  color: var(--jg-brand);
  background: var(--jg-bg-muted);
}

.person-actions__menu {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 30;
  min-width: 112px;
  display: grid;
  padding: 4px;
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-control);
  background: var(--jg-bg-panel);
}

.person-actions__menu :deep(.t-button) {
  justify-content: flex-start;
  width: 100%;
}

.person-actions__muted {
  color: var(--jg-text-secondary);
  font-size: 12px;
}
</style>
