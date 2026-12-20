import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { EmployeeApplication } from "../../api/employee-onboarding.api";
import type { OrganizationDirectoryUser } from "../../api/organization.api";
import {
  DEFAULT_EMPLOYEE_APPLICATION_SORT,
  EMPLOYEE_APPLICATION_COLUMNS,
  ORGANIZATION_DEPARTMENT_COLUMNS,
  ORGANIZATION_INTEGRITY_COLUMNS,
  ORGANIZATION_USER_COLUMNS,
  parseOrgTableSortContext,
  resolveNextEmployeeApplicationSort,
  sortEmployeeApplications,
  sortOrganizationDepartments,
  sortOrganizationUsers,
  sortPermissionIntegrityRows
} from "./organization-ledger.config";

const orgPageSource = readFileSync(new URL("./OrganizationManagementPage.vue", import.meta.url), "utf8");
const appCardSource = readFileSync(new URL("./components/EmployeeApplicationsCard.vue", import.meta.url), "utf8");

describe("organization ledger tables & sorting", () => {
  it("switches all 4 tables to JgLedgerTable + useTablePreferences and tunes column widths", () => {
    expect(orgPageSource.match(/<JgLedgerTable/g)?.length).toBe(3);
    expect(orgPageSource).not.toContain("<t-table");
    expect(appCardSource).toContain("<JgLedgerTable");
    expect(appCardSource).toContain('pageId: "organization-employee-applications"');
    expect(appCardSource).toContain('template #createdAt="{ row }"');
    expect(appCardSource).not.toContain("<t-table");

    const nameCol = ORGANIZATION_USER_COLUMNS.find((c) => c.key === "name");
    const statusCol = ORGANIZATION_USER_COLUMNS.find((c) => c.key === "status");
    const opCol = ORGANIZATION_USER_COLUMNS.find((c) => c.key === "operation");
    expect(nameCol?.defaultWidth).toBeGreaterThanOrEqual(120);
    expect(statusCol?.defaultWidth).toBeGreaterThanOrEqual(96);
    expect(opCol?.defaultWidth).toBeLessThanOrEqual(160);
    expect(opCol?.fixed).toBe("right");

    expect(ORGANIZATION_DEPARTMENT_COLUMNS.every((c) => c.ellipsis !== true)).toBe(true);
    expect(ORGANIZATION_INTEGRITY_COLUMNS.every((c) => c.ellipsis !== true)).toBe(true);
    expect(EMPLOYEE_APPLICATION_COLUMNS.find((c) => c.key === "createdAt")).toMatchObject({
      label: "提交时间",
      sortable: true
    });
    expect(orgPageSource).toContain("hasAnyManageableUser");
    expect(orgPageSource).toContain("userTableMinWidth");
    expect(orgPageSource).toContain('class="integrity-cards"');
  });

  it("cycles employee application default createdAt DESC sort smoothly and sorts rows", () => {
    const first = resolveNextEmployeeApplicationSort(
      parseOrgTableSortContext(undefined),
      DEFAULT_EMPLOYEE_APPLICATION_SORT
    );
    expect(first).toEqual({ key: "createdAt", direction: "asc" });
    expect(resolveNextEmployeeApplicationSort(parseOrgTableSortContext(undefined), first)).toEqual(
      DEFAULT_EMPLOYEE_APPLICATION_SORT
    );

    const apps: EmployeeApplication[] = [
      {
        id: "a1",
        name: "张三",
        phone: "13900000001",
        status: "pending",
        revision: 1,
        reason: "",
        createdAt: "2026-01-01T08:00:00.000Z",
        phoneVerified: true,
        mustChangePassword: false
      },
      {
        id: "a2",
        name: "李四",
        phone: "13900000002",
        status: "chairman_review",
        revision: 1,
        reason: "",
        createdAt: "2026-02-01T08:00:00.000Z",
        phoneVerified: false,
        mustChangePassword: false
      }
    ];
    expect(sortEmployeeApplications(apps, null).map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(sortEmployeeApplications(apps, { key: "createdAt", direction: "asc" }).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(sortEmployeeApplications(apps, { key: "phoneVerified", direction: "desc" }).map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  it("sorts users, departments, and permission integrity rows", () => {
    const users = [
      { id: "u1", name: "赵六", phone: "13800000002", departmentId: "d1", departmentName: "财务部", status: "inactive", mustChangePassword: true, globalPositions: [], projectPositions: [] },
      { id: "u2", name: "钱七", phone: "13800000001", departmentId: "d2", departmentName: "工程部", status: "active", mustChangePassword: false, globalPositions: [], projectPositions: [] }
    ] as unknown as OrganizationDirectoryUser[];
    expect(sortOrganizationUsers(users, { key: "status", direction: "desc" }).map((u) => u.id)).toEqual(["u2", "u1"]);
    expect(sortOrganizationUsers(users, { key: "phone", direction: "asc" }).map((u) => u.id)).toEqual(["u2", "u1"]);

    const depts = [
      { id: "d1", name: "综合部", parentId: null, isActive: false, depth: 0, parentName: "—", path: "综合部" },
      { id: "d2", name: "工程部", parentId: null, isActive: true, depth: 0, parentName: "—", path: "工程部" }
    ];
    expect(sortOrganizationDepartments(depts, { key: "isActive", direction: "desc" }).map((d) => d.id)).toEqual(["d2", "d1"]);

    const issues = [
      { key: "k1", severityLabel: "警告" as const, severityTone: "warning" as const, issueLabel: "B", message: "", sourceLabel: "用户岗位记录", userId: "u1", projectId: "p1", roleKey: "r1", assignmentIds: "1" },
      { key: "k2", severityLabel: "阻断" as const, severityTone: "danger" as const, issueLabel: "A", message: "", sourceLabel: "项目成员记录", userId: "u2", projectId: "p2", roleKey: "r2", assignmentIds: "2" }
    ];
    expect(sortPermissionIntegrityRows(issues, { key: "severity", direction: "desc" }).map((i) => i.key)).toEqual(["k2", "k1"]);
  });
});
