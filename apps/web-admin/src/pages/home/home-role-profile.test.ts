import { describe, expect, it } from "vitest";
import { ROLE_KEYS } from "@jiangkong/shared-domain";
import { visibleBusinessTasks } from "../../app/business-navigation";
import { resolveRolePersona, visibleAdminNavigationGroups } from "../../routes/route-records";
import {
  buildHomeLauncherTasks,
  buildHomePendingEmptyState,
  buildRoleHomeProfile
} from "./home-role-profile";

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

  it("distinguishes deputy_general_manager from chairman/general_manager final approval copy and removes retired/jargon wording", () => {
    const chairman = buildRoleHomeProfile(["chairman"], ["chairman"]);
    expect(chairman.subtitle).toContain("终审拍板");
    expect(chairman.isDeputyExecutive).toBe(false);

    const dgm = buildRoleHomeProfile(["deputy_general_manager"], ["deputy_general_manager"]);
    expect(dgm.isDeputyExecutive).toBe(true);
    expect(dgm.subtitle).toContain("分管复核与审批推进");
    expect(dgm.subtitle).not.toContain("终审拍板");
    expect(dgm.quickActions.find((item) => item.path === "/审批中心")?.description).not.toContain("终审");

    for (const role of ROLE_KEYS) {
      const profile = buildRoleHomeProfile([role], [role]);
      for (const action of profile.quickActions) {
        expect(action.description).not.toContain("收货确认");
        expect(action.label).not.toContain("老板财务报表中心");
      }
    }
  });

  it("deduplicates lower launcher cards against top quick actions, removes hardcoded three-company copy, and uses executive review wording", () => {
    const empProfile = buildRoleHomeProfile(["employee"], ["employee"]);
    const empGroups = visibleAdminNavigationGroups(["employee"], ["employee"]);
    const empLauncher = buildHomeLauncherTasks(
      empGroups,
      ["employee"],
      ["employee"],
      empProfile.quickActions.map((a) => a.path)
    );
    expect(empLauncher).toEqual([]);

    const chairProfile = buildRoleHomeProfile(["chairman"], ["chairman"]);
    const chairGroups = visibleAdminNavigationGroups(["chairman"], ["chairman"]);
    const chairExcluded = chairProfile.quickActions.map((a) => a.path);
    const chairLauncher = buildHomeLauncherTasks(chairGroups, ["chairman"], ["chairman"], chairExcluded);
    for (const task of chairLauncher) {
      expect(chairExcluded).not.toContain(task.path);
      expect(task.description).not.toContain("三家公司分账矩阵");
      expect(task.description).not.toMatch(/起草|填报/);
    }

    const unexcludedChairLauncher = buildHomeLauncherTasks(chairGroups, ["chairman"], ["chairman"], []);
    const financeHub = unexcludedChairLauncher.find((item) => item.path === "/财务报表中心");
    expect(financeHub?.label).toBe("财务报表中心");
    expect(financeHub?.description).toContain("各公司分账矩阵");
    expect(financeHub?.description).not.toContain("三家公司分账矩阵");
  });

  it("builds role-aware empty-state CTAs when pending work items are zero", () => {
    const empProfile = buildRoleHomeProfile(["employee"], ["employee"]);
    const empEmpty = buildHomePendingEmptyState(empProfile, ["employee"], ["employee"]);
    expect(empEmpty.actions.map((a) => a.label)).toEqual(["发起报销", "发起综合采购"]);
    expect(empEmpty.actions[0]?.primary).toBe(true);

    const chairProfile = buildRoleHomeProfile(["chairman"], ["chairman"]);
    const chairEmpty = buildHomePendingEmptyState(chairProfile, ["chairman"], ["chairman"]);
    expect(chairEmpty.actions.map((a) => a.label)).toEqual(["查看审批中心", "财务报表中心"]);
    expect(chairEmpty.actions.every((a) => !a.primary)).toBe(true);
  });
});
