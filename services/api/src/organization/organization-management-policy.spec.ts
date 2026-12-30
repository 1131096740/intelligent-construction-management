import { canManageRole, requiresDepartmentBoundary, roleScope } from "./organization-management-policy";

describe("organization management policy", () => {
  it("人事办理统一收敛至综合部普通岗位及董事长重要岗位", () => {
    expect(canManageRole(["finance_director"], "finance_staff")).toBe(false);
    expect(canManageRole(["finance_director"], "contract_staff")).toBe(false);
    expect(canManageRole(["engineering_department_director"], "engineering_director")).toBe(false);
    expect(canManageRole(["engineering_department_director"], "project_manager")).toBe(false);
    expect(canManageRole(["comprehensive_director"], "employee")).toBe(true);
    expect(canManageRole(["comprehensive_director"], "comprehensive_staff")).toBe(true);
    expect(canManageRole(["comprehensive_director"], "finance_staff")).toBe(false);
    expect(canManageRole(["chairman"], "comprehensive_staff")).toBe(true);
    expect(canManageRole(["chairman"], "finance_staff")).toBe(true);
    expect(canManageRole(["super_admin"], "employee")).toBe(false);
    expect(canManageRole(["super_admin"], "super_admin")).toBe(true);
  });

  it("工程技术部部长由董事长治理，综合部可以办理普通成员", () => {
    expect(canManageRole(["chairman"], "engineering_department_member")).toBe(true);
    expect(canManageRole(["general_manager"], "engineering_department_member")).toBe(false);
    expect(canManageRole(["general_manager"], "engineering_department_director")).toBe(false);
    expect(canManageRole(["super_admin"], "engineering_department_director")).toBe(false);
    expect(canManageRole(["comprehensive_director"], "engineering_department_director")).toBe(false);
    expect(canManageRole(["comprehensive_director"], "engineering_department_member")).toBe(true);
  });

  it("固定全局与项目岗位范围", () => {
    expect(roleScope("finance_staff")).toBe("global");
    expect(roleScope("contract_staff")).toBe("global");
    expect(roleScope("engineering_department_director")).toBe("global");
    expect(roleScope("engineering_department_member")).toBe("project");
    expect(roleScope("engineering_director")).toBe("project");
    expect(requiresDepartmentBoundary(["contract_director"])).toBe(true);
    expect(requiresDepartmentBoundary(["chairman"])).toBe(false);
  });

  it("已停用岗位 engineering_tech 允许董事长和综合部主管撤销清理，禁止普通主管与技术管理员操作", () => {
    expect(canManageRole(["chairman"], "engineering_tech")).toBe(true);
    expect(canManageRole(["comprehensive_director"], "engineering_tech")).toBe(true);
    expect(canManageRole(["finance_director"], "engineering_tech")).toBe(false);
    expect(canManageRole(["super_admin"], "engineering_tech")).toBe(false);
  });
});
