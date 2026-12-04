<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import { useAuthStore } from "../../auth/auth.store";
import { organizationAdminRoleKeys } from "../../routes/route-records";
import BusinessPageHeader from "../../components/BusinessPageHeader.vue";
import OrganizationManagementPage from "./OrganizationManagementPage.vue";
import ProjectRosterPage from "../projects/ProjectRosterPage.vue";

const auth = useAuthStore();
const route = useRoute();
const canReadDirectory = computed(() => organizationAdminRoleKeys.some((role) => auth.user?.globalRoleKeys.includes(role)));
const view = ref(route.query.view === "projects" ? "projects" : "people");
const entries = [
  { view: "people", name: "员工目录", description: "查看员工和入职申请，办理人员调整。" },
  { view: "projects", name: "项目花名册", description: "查看可访问项目的人员及岗位。" }
] as const;
</script>

<template>
  <section class="employee-management jg-responsive-workspace">
    <BusinessPageHeader title="员工管理" />
    <template v-if="canReadDirectory">
      <nav class="employee-entries" aria-label="员工管理入口">
        <div v-for="entry in entries" :key="entry.view" class="employee-entry">
          <div>
            <strong>{{ entry.name }}</strong>
            <p>{{ entry.description }}</p>
          </div>
          <t-button
            :theme="view === entry.view ? 'primary' : 'default'"
            :variant="view === entry.view ? 'light' : 'outline'"
            :aria-pressed="view === entry.view"
            :aria-label="(view === entry.view ? '当前查看' : '进入') + entry.name"
            aria-controls="employee-management-content"
            @click="view = entry.view"
          >
            {{ view === entry.view ? '当前查看' : '进入' }}
          </t-button>
        </div>
      </nav>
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
.employee-management,
.employee-entries {
  display: grid;
  min-width: 0;
  gap: var(--jg-space-lg);
}

.employee-entries {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.employee-entry {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-md);
  background: var(--jg-bg-panel);
}

.employee-entry p {
  margin: var(--jg-space-xs) 0 0;
  color: var(--jg-text-secondary);
  font-size: var(--jg-font-size-meta);
}

@container jg-page (max-width: 720px) {
  .employee-entries { grid-template-columns: 1fr; }
}
</style>
