import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const pageSource = readFileSync(fileURLToPath(new URL("./OrganizationManagementPage.vue", import.meta.url)), "utf8");
describe("组织管理入口", () => {
  it("以服务端能力显示新增人员、部门和逐人管理入口", () => {
    expect(pageSource).toContain("fetchOrganizationManagementCapabilities");
    expect(pageSource).toContain("capabilities?.canCreateUser");
    expect(pageSource).toContain("capabilities?.canManageDepartments");
    expect(pageSource).toContain("capabilities.value?.manageableUserIds.includes(id)");
    expect(pageSource).toContain("capabilities.value?.manageableRoleUserIds");
    expect(pageSource).toContain("新增人员和账号");
    expect(readFileSync(fileURLToPath(new URL("./components/OrganizationPersonActions.vue", import.meta.url)), "utf8")).toContain("重新启用");
    expect(pageSource).not.toContain("首次上线只读");
  });
  it("复用既有逐条授岗撤岗和人员编辑，保留批量撤岗关闭", () => {
    for (const component of ["OrganizationUserCreationDrawer", "OrganizationRoleAdditionDrawer", "OrganizationRoleRemovalDrawer", "OrganizationDetailsDrawer"]) expect(pageSource).toContain(component);
    expect(pageSource).not.toContain("OrganizationBatchRoleRemovalDrawer");
    expect(pageSource).toContain("fetchPermissionIntegrity");
    expect(pageSource).toContain("{{ position.name }}");
    expect(pageSource).not.toContain("{{ position.key }}");
  });
  it("guides admins to create a department when zero departments exist and widens position columns", () => {
    expect(pageSource).toContain("尚未创建任何部门");
    expect(pageSource).toContain("立即新增部门");
    expect(pageSource).toContain("org-positions-cell");
    const drawerSource = readFileSync(fileURLToPath(new URL("./components/OrganizationUserCreationDrawer.vue", import.meta.url)), "utf8");
    expect(drawerSource).toContain("hasNoDepartments");
    expect(drawerSource).toContain("立即新建部门");
  });
  it("excludes directory error state from zero-department guard and provides retry on directory failure", () => {
    expect(pageSource).toContain("!directoryMessage.value");
    expect(pageSource).toContain("directoryLoaded.value");
    expect(pageSource).toContain('v-if="isZeroDepartmentState && capabilities?.canManageDepartments"');
    expect(pageSource).toContain('@click="loadDirectory"');
  });
  it("deduplicates repeated headcount and department summary indicators (PR 6B)", () => {
    expect(pageSource).toContain("`人员目录 ${filteredUsers.length}`");
    expect(pageSource).toContain("`部门与岗位 ${directory.summary.departments}`");
    expect(pageSource).not.toContain('{ label: "部门数"');
    expect(pageSource).not.toContain("共 {{ sortedUsers.length }} 人");
  });
});
