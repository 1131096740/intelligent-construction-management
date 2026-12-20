import { describe, expect, it } from "vitest";
import { adminNavigationGroups, visibleAdminNavigationGroups } from "../routes/route-records";
import { resolveBreadcrumbGroupLabel, visibleBusinessTasks } from "./business-navigation";

describe("core business entry visibility", () => {
  it("merges spot purchasing and payment under one workbench and removes receipt for ordinary employees", () => {
    const groups = visibleAdminNavigationGroups(["employee"]);
    const paths = visibleBusinessTasks(groups).map((task) => task.path);
    expect(paths).toEqual(expect.arrayContaining([
      "/零星采购工作台", "/费用与报销工作台"
    ]));
    expect(paths).not.toContain("/零星材料付款工作台");
    expect(paths).not.toContain("/收货确认工作台");
  });
  it("never grants shortcuts outside formal role visibility", () => {
    for (const role of ["employee", "project_manager", "finance_staff", "material_director", "contract_staff", "comprehensive_director", "chairman", "super_admin"] as const) {
      const groups = visibleAdminNavigationGroups([role]);
      const visible = new Set(groups.flatMap((group) => group.items.map((item) => item.path)));
      expect(visibleBusinessTasks(groups).every((task) => visible.has(task.path))).toBe(true);
      expect(new Set(visibleBusinessTasks(groups).map((task) => task.path)).size).toBe(visibleBusinessTasks(groups).length);
    }
    expect(visibleBusinessTasks([])).toEqual([]);
  });

  it("resolves 模板与资料 breadcrumb parent consistently for 合同模板库, 结算模板库, and 结算模板工作台 across roles", () => {
    const directorGroups = visibleAdminNavigationGroups(["contract_director"], ["contract_director"]);
    const superAdminGroups = visibleAdminNavigationGroups(["super_admin"], ["super_admin"]);

    expect(
      resolveBreadcrumbGroupLabel({
        visibleGroups: directorGroups,
        allGroups: adminNavigationGroups,
        activePath: "/合同模板库",
        routePath: "/合同模板库"
      })
    ).toBe("模板与资料");

    expect(
      resolveBreadcrumbGroupLabel({
        visibleGroups: directorGroups,
        allGroups: adminNavigationGroups,
        activePath: "/结算模板工作台",
        explicitNavigationPath: "/结算模板工作台",
        routePath: "/结算模板库"
      })
    ).toBe("模板与资料");

    expect(
      resolveBreadcrumbGroupLabel({
        visibleGroups: superAdminGroups,
        allGroups: adminNavigationGroups,
        activePath: "/结算模板库",
        explicitNavigationPath: "/结算模板工作台",
        routePath: "/结算模板库"
      })
    ).toBe("模板与资料");

    expect(
      resolveBreadcrumbGroupLabel({
        visibleGroups: superAdminGroups,
        allGroups: adminNavigationGroups,
        activePath: "/结算模板工作台",
        routePath: "/结算模板工作台"
      })
    ).toBe("模板与资料");
  });
});
