<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { organizationAdminRoleKeys } from "../../routes/route-records";
import JgPageHeader from "../../components/JgPageHeader.vue";
import OrganizationManagementPage from "./OrganizationManagementPage.vue";
import ProjectRosterPage from "../projects/ProjectRosterPage.vue";

const auth = useAuthStore();
const route = useRoute();
const canReadDirectory = computed(() => organizationAdminRoleKeys.some((role) => auth.user?.globalRoleKeys.includes(role)));
const view = ref(route.query.view === "projects" ? "projects" : "people");
watch(
  () => route.query.view,
  (next) => {
    view.value = next === "projects" ? "projects" : "people";
  }
);
const entries = [
  { view: "people", name: "员工目录", description: "查看员工和入职申请，办理人员调整。" },
  { view: "projects", name: "项目花名册", description: "查看可访问项目的人员及岗位。" }
] as const;
</script>

<template>
  <section class="employee-management jg-responsive-workspace">
    <JgPageHeader title="员工管理">
      <template v-if="canReadDirectory" #actions>
        <nav class="employee-switcher" aria-label="员工管理入口">
          <t-button
            v-for="entry in entries"
            :key="entry.view"
            size="small"
            :theme="view === entry.view ? 'primary' : 'default'"
            :variant="view === entry.view ? 'base' : 'outline'"
            :aria-pressed="view === entry.view"
            :aria-label="(view === entry.view ? '当前查看' : '进入') + entry.name"
            aria-controls="employee-management-content"
            @click="view = entry.view"
          >
            {{ entry.name }}
          </t-button>
        </nav>
      </template>
    </JgPageHeader>

    <template v-if="canReadDirectory">
      <div id="employee-management-content">
        <OrganizationManagementPage v-if="view === 'people'" embedded />
        <ProjectRosterPage
          v-else
          :initial-project-id="typeof route.query.projectId === 'string' ? route.query.projectId : undefined"
        />
      </div>
    </template>
    <ProjectRosterPage
      v-else
      :initial-project-id="typeof route.query.projectId === 'string' ? route.query.projectId : undefined"
    />
  </section>
</template>

<style scoped>
.employee-management {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-md);
}

.employee-switcher {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
