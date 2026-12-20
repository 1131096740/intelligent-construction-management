import { describe, expect, it } from "vitest";
import { ROLE_KEYS } from "@jiangkong/shared-domain";
import { visibleBusinessTasks } from "../../app/business-navigation";
import { resolveRolePersona, visibleAdminNavigationGroups } from "../../routes/route-records";
import { buildRoleHomeProfile } from "./home-role-profile";

describe("7-persona home profile and launcher ordering", () => {
  it("maps every real position key to one of the 7 personas", () => {
    const seen = new Set<string>();
    for (const role of ROLE_KEYS) {
      const profile = buildRoleHomeProfile([role], [role]);
      seen.add(profile.persona);
      expect(profile.title.length).toBeGreaterThan(0);
      expect(profile.subtitle.length).toBeGreaterThan(0);
      expect(profile.quickActions.length).toBeGreaterThan(0);
    }
    expect(seen).toEqual(
      new Set([
        "executive",
        "finance",
        "contract_budget",
        "project_site",
        "material_admin",
        "employee",
        "system_admin"
      ])
    );
  });

  it("puts finance reports and internal bank ahead of spot procurement for chairman and executives", () => {
    const groups = visibleAdminNavigationGroups(["chairman"], ["chairman"]);
    const tasks = visibleBusinessTasks(groups, ["chairman"], ["chairman"]);
    expect(tasks[0]?.path).toBe("/财务报表中心");
    expect(tasks[1]?.path).toBe("/资金账户/内部银行总表");
    expect(tasks[2]?.path).toBe("/项目经营");
    expect(tasks[0]?.path).not.toBe("/零星采购工作台");

    const profile = buildRoleHomeProfile(["chairman"], ["chairman"]);
    expect(profile.quickActions.map((item) => item.path)).toEqual([
      "/财务报表中心",
      "/资金账户/内部银行总表",
      "/审批中心",
      "/项目经营"
    ]);
  });

  it("surfaces expense claim, spot procurement, and my approvals for employees and foremen", () => {
    for (const role of ["employee", "engineering_foreman", "engineering_tech"] as const) {
      const profile = buildRoleHomeProfile([role], [role]);
      const paths = profile.quickActions.map((item) => item.path);
      expect(paths).toContain("/费用与报销工作台");
      expect(paths).toContain("/零星采购工作台");
      expect(paths).toContain("/审批中心");
      expect(paths).not.toContain("/项目经营");
    }
  });

  it("keeps super_admin on an isolated ops-only console with zero business shortcuts", () => {
    expect(resolveRolePersona(["super_admin"], ["super_admin"])).toBe("system_admin");
    const groups = visibleAdminNavigationGroups(["super_admin"], ["super_admin"]);
    expect(visibleBusinessTasks(groups, ["super_admin"], ["super_admin"])).toEqual([]);

    const profile = buildRoleHomeProfile(["super_admin"], ["super_admin"]);
    expect(profile.isOpsOnly).toBe(true);
    expect(profile.quickActions.map((item) => item.path)).toEqual([
      "/员工管理",
      "/组织权限",
      "/审计日志",
      "/系统配置"
    ]);
  });

  it("prioritizes fund workbench and accounts for finance roles and highlights readonly accountant mode", () => {
    const director = buildRoleHomeProfile(["finance_director"], ["finance_director"]);
    expect(director.badge).toBe("财务管理层");

    const cashier = buildRoleHomeProfile(["finance_staff"], ["finance_staff"]);
    expect(cashier.badge).toBe("财务出纳层");
    expect(cashier.quickActions[0]?.path).toBe("/统一资金办理工作台");
    expect(cashier.subtitle).toContain("出纳");

    const accountant = buildRoleHomeProfile(["finance_accountant"], ["finance_accountant"]);
    expect(accountant.badge).toBe("财务核算层");
    expect(accountant.quickActions[0]?.path).toBe("/资金账户");
    expect(accountant.subtitle).toContain("只读查账");

    expect(buildRoleHomeProfile(["comprehensive_director"], ["comprehensive_director"]).badge).toBe("综合管理层");
    expect(buildRoleHomeProfile(["engineering_department_director"], ["engineering_department_director"]).badge).toBe("工程技术层");
  });

  it("never exposes a quick action outside the role's formal visible navigation", () => {
    for (const role of ROLE_KEYS) {
      const visible = new Set(
        visibleAdminNavigationGroups([role], [role]).flatMap((group) => group.items.map((item) => item.path))
      );
      const profile = buildRoleHomeProfile([role], [role]);
      for (const action of profile.quickActions) {
        expect(visible.has(action.path), `${role} quick action ${action.path} 必须在可见导航内`).toBe(true);
      }
    }
  });
});
