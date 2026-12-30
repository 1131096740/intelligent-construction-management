import { describe, expect, it } from "vitest";
import {
  BUSINESS_APPROVAL_ROLES,
  CONTRACT_DRAFT_PRIVATE_READ_ROLES,
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  CONTRACT_SUMMARY_VIEW_ROLE_KEYS,
  GLOBAL_BUSINESS_ROLE_KEYS,
  GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  GLOBAL_USER_POSITION_ROLE_KEYS,
  DUAL_SCOPE_ROLE_KEYS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  ROLE_KEYS,
  ROLE_LABELS,
  roleLabel
} from "./roles";

describe("role constants", () => {
  it("includes leadership and department roles required by the approval loop", () => {
    expect(ROLE_KEYS).toEqual(
      expect.arrayContaining([
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "contract_director",
        "contract_staff",
        "finance_director",
        "finance_staff",
        "finance_accountant",
        "budget_director",
        "project_manager",
        "engineering_department_member",
        "engineering_department_director",
        "comprehensive_director",
        "comprehensive_staff",
        "super_admin"
      ])
    );
  });

  it("excludes super admin from business approval roles", () => {
    expect(BUSINESS_APPROVAL_ROLES).toContain("chairman");
    expect(BUSINESS_APPROVAL_ROLES).toContain("deputy_general_manager");
    expect(BUSINESS_APPROVAL_ROLES).not.toContain("super_admin");
  });

  it("keeps company engineering membership project-scoped", () => {
    expect(GLOBAL_BUSINESS_ROLE_KEYS).toContain("deputy_general_manager");
    expect(GLOBAL_USER_POSITION_ROLE_KEYS).toContain("deputy_general_manager");
    expect(GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS).toContain("deputy_general_manager");
    expect(GLOBAL_BUSINESS_ROLE_KEYS).toContain("engineering_department_director");
    expect(GLOBAL_USER_POSITION_ROLE_KEYS).toContain("contract_staff");
    expect(DUAL_SCOPE_ROLE_KEYS).toEqual([
      "contract_staff",
      "finance_staff",
      "finance_accountant",
      "comprehensive_staff"
    ]);
    expect(GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS).toContain("contract_staff");
    expect(GLOBAL_BUSINESS_ROLE_KEYS).not.toContain("engineering_department_member");
    expect(GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS).toContain("super_admin");
  });

  it("keeps historical contract reads and ledger exports on the exact approved positions", () => {
    expect(HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS).toEqual([
      "contract_staff",
      "contract_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "comprehensive_director",
      "chairman"
    ]);
    expect(CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS).toEqual([
      "contract_staff",
      "contract_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "comprehensive_director",
      "chairman"
    ]);
    expect(GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS).toEqual(
      expect.arrayContaining([
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "comprehensive_director"
      ])
    );
  });

  it("permits a dual-scope role in both contract read groups without granting global scope to project-only roles", () => {
    const global = new Set(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS);
    const project = new Set(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS);
    for (const role of ROLE_KEYS) {
      const hits = [global.has(role), project.has(role)].filter(Boolean).length;
      expect(
        hits,
        `role ${role} needs an explicit dual-scope declaration for both groups`
      ).toBeLessThanOrEqual(DUAL_SCOPE_ROLE_KEYS.includes(role) ? 2 : 1);
    }
    expect(global.size).toBe(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.length);
    expect(project.size).toBe(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS.length);
  });

  it("places employee only in the summary group, never in full-view groups", () => {
    const global = new Set(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS);
    const project = new Set(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS);
    expect(global.has("employee")).toBe(false);
    expect(project.has("employee")).toBe(false);
    expect(CONTRACT_SUMMARY_VIEW_ROLE_KEYS).toEqual(["employee"]);
    expect(new Set(CONTRACT_SUMMARY_VIEW_ROLE_KEYS).size).toBe(1);
  });

  it("keeps summary roles disjoint from every full-view group", () => {
    const summary = new Set(CONTRACT_SUMMARY_VIEW_ROLE_KEYS);
    expect(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.some((role) => summary.has(role))).toBe(false);
    expect(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS.some((role) => summary.has(role))).toBe(false);
    expect([...CONTRACT_DRAFT_PRIVATE_READ_ROLES].some((role) => summary.has(role))).toBe(false);
  });

  it("keeps the draft-private read set to contract_director only (excludes super_admin and employee)", () => {
    expect([...CONTRACT_DRAFT_PRIVATE_READ_ROLES].sort()).toEqual([
      "contract_director"
    ]);
    expect(CONTRACT_DRAFT_PRIVATE_READ_ROLES).not.toContain("super_admin");
    expect(CONTRACT_DRAFT_PRIVATE_READ_ROLES).not.toContain("employee");
  });

  it("covers the spec global full-view positions exactly", () => {
    expect(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS).toEqual(
      expect.arrayContaining([
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "contract_director",
        "contract_staff",
        "material_director",
        "finance_director",
        "finance_staff",
        "finance_accountant",
        "comprehensive_director",
        "comprehensive_staff",
        "budget_director",
        "engineering_department_director",
        "super_admin"
      ])
    );
    expect(new Set(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS).size).toBe(14);
  });

  it("covers the spec project full-view positions exactly", () => {
    expect(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS).toEqual(
      expect.arrayContaining([
        "contract_staff",
        "comprehensive_staff",
        "material_staff",
        "budget_staff",
        "project_manager",
        "engineering_department_member",
        "engineering_director",
        "engineering_foreman",
        "engineering_tech"
      ])
    );
    expect(new Set(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS).size).toBe(9);
  });

  it("exports unique Chinese ROLE_LABELS for all 22 roles with canonical engineering labels", () => {
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...ROLE_KEYS].sort());
    expect(ROLE_LABELS.engineering_director).toBe("技术总工");
    expect(ROLE_LABELS.engineering_department_director).toBe("工程技术部主管");
    expect(ROLE_LABELS.engineering_department_member).toBe("工程技术部成员");
    expect(ROLE_LABELS.engineering_foreman).toBe("施工员");
    expect(ROLE_LABELS.engineering_tech).toBe("技术负责人");
    expect(ROLE_LABELS.engineering_director).not.toBe(ROLE_LABELS.engineering_department_director);

    const values = Object.values(ROLE_LABELS);
    for (const label of values) {
      expect(label).toBeTruthy();
      expect(label).not.toMatch(/[a-z_]/u);
    }
    expect(new Set(values).size).toBe(ROLE_KEYS.length);

    expect(roleLabel("engineering_director")).toBe("技术总工");
    expect(roleLabel("engineering_department_director")).toBe("工程技术部主管");
    expect(roleLabel("engineering_department_member")).toBe("工程技术部成员");
    expect(roleLabel("engineering_foreman")).toBe("施工员");
    expect(roleLabel(" engineering_tech ")).toBe("技术负责人");
    expect(roleLabel("unknown_role")).toBe("其他岗位");
    expect(roleLabel("toString")).toBe("其他岗位");
    expect(roleLabel("", "未知")).toBe("未知");
  });
});
