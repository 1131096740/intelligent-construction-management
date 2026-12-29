import { describe, expect, it } from "vitest";
import {
  ARCHIVE_READ_ROLE_KEYS,
  CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS,
  EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS,
  NAVIGATION_ENTRY_ACCESS,
  PAYMENT_WORKBENCH_READ_ROLE_KEYS,
  SENSITIVE_LEDGER_READ_ROLE_KEYS,
  SETTLEMENT_LEDGER_READ_ROLE_KEYS,
  navigationEntryRoleKeys,
  visibleNavigationEntryKeys,
  type NavigationEntryKey
} from "./navigation-access";
import { ROLE_KEYS, type RoleKey } from "./roles";

const visible = (...roles: RoleKey[]) => new Set(visibleNavigationEntryKeys(roles));

describe("navigation entry access matrix", () => {
  it("每一条固定入口都有可解析的岗位集合，且岗位均来自后端岗位表", () => {
    for (const entry of Object.keys(NAVIGATION_ENTRY_ACCESS) as NavigationEntryKey[]) {
      const roles = navigationEntryRoleKeys(entry);
      if (roles === null) continue;
      expect(roles.length).toBeGreaterThan(0);
      for (const role of roles) expect(ROLE_KEYS).toContain(role);
    }
  });

  it("普通员工仅见首页、审批中心与报销/采购入口，不获得管理、台账、审计、档案、资金与项目经营入口", () => {
    const employee = visible("employee");
    for (const denied of [
      "approval_archive",
      "approval_delegation",
      "archives",
      "audit_logs",
      "employee_management",
      "organization_governance",
      "fund_account",
      "project_workbench",
      "contract_workbench",
      "settlement_workbench",
      "signed_contract_record",
      "company_entity",
      "business_parties",
      "system_settings",
      "correction_center",
      "company_transfer_ledger",
      "ledger_contract",
      "ledger_settlement",
      "ledger_payment"
    ] as NavigationEntryKey[]) {
      expect(employee.has(denied), `employee 不应可见 ${denied}`).toBe(false);
    }
    for (const allowed of [
      "home",
      "global_search",
      "approval_center",
      "spot_procurement_workbench",
      "general_procurement_request",
      "receipt_confirmation_workbench",
      "expense_claim_workbench"
    ] as NavigationEntryKey[]) {
      expect(employee.has(allowed), `employee 应可见 ${allowed}`).toBe(true);
    }
  });

  it("合同岗看到合同、用章与合同台账，但不获得财务、审计与组织管理入口", () => {
    const contractStaff = visible("contract_staff");
    for (const allowed of [
      "contract_workbench",
      "signed_contract_record",
      "historical_contract_takeover",
      "contract_template_library",
      "correction_center",
      "company_transfer_ledger",
      "ledger_contract",
      "archives"
    ] as NavigationEntryKey[]) {
      expect(contractStaff.has(allowed)).toBe(true);
    }
    for (const denied of [
      "fund_account",
      "audit_logs",
      "employee_management",
      "project_workbench"
    ] as NavigationEntryKey[]) {
      expect(contractStaff.has(denied)).toBe(false);
    }
  });

  it("出纳看到资金账户、资金办理与台账，会计看到清账与历史经营接管，均不获得审计与组织管理入口", () => {
    const cashier = visible("finance_staff");
    for (const allowed of [
      "fund_account",
      "fund_handling_workbench",
      "correction_center",
      "project_workbench",
      "archives",
      "ledger_payment",
      "company_entity"
    ] as NavigationEntryKey[]) {
      expect(cashier.has(allowed)).toBe(true);
    }
    for (const denied of [
      "audit_logs",
      "employee_management"
    ] as NavigationEntryKey[]) {
      expect(cashier.has(denied)).toBe(false);
    }

    const accountant = visible("finance_accountant");
    for (const allowed of [
      "historical_expense",
      "fund_account",
      "fund_flow",
      "company_transfer_ledger",
      "correction_center",
      "project_workbench",
      "archives",
      "ledger_payment",
      "company_entity"
    ] as NavigationEntryKey[]) {
      expect(accountant.has(allowed)).toBe(true);
    }
    for (const denied of [
      "fund_handling_workbench",
      "audit_logs",
      "employee_management"
    ] as NavigationEntryKey[]) {
      expect(accountant.has(denied)).toBe(false);
    }
  });

  it("对齐敏感 10 岗（含 comprehensive_staff）、合同文件 11 岗、表外合同 14 岗与资料库 11 岗", () => {
    expect([...SENSITIVE_LEDGER_READ_ROLE_KEYS].sort()).toEqual([
      "chairman",
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "deputy_general_manager",
      "finance_accountant",
      "finance_director",
      "finance_staff",
      "general_manager",
      "project_manager"
    ]);
    expect(CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS).toHaveLength(11);
    expect(CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS).toContain("contract_staff");
    expect(CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS).toContain("comprehensive_staff");
    expect(EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS).toHaveLength(14);
    expect(EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS).toEqual(
      expect.arrayContaining(["material_director", "engineering_director", "budget_director"])
    );
    expect([...ARCHIVE_READ_ROLE_KEYS].sort()).toEqual([
      "chairman",
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "contract_staff",
      "deputy_general_manager",
      "finance_accountant",
      "finance_director",
      "finance_staff",
      "general_manager",
      "project_manager"
    ]);

    for (const allowed of SENSITIVE_LEDGER_READ_ROLE_KEYS) {
      const entries = visible(allowed);
      expect(entries.has("ledger_settlement"), `${allowed} 应可见 ledger_settlement`).toBe(true);
      expect(entries.has("ledger_payment"), `${allowed} 应可见 ledger_payment`).toBe(true);
      expect(entries.has("archives"), `${allowed} 应可见 archives`).toBe(true);
    }

    const deniedSensitiveRoles = ROLE_KEYS.filter(
      (role) => !(SENSITIVE_LEDGER_READ_ROLE_KEYS as readonly RoleKey[]).includes(role)
    );
    for (const denied of deniedSensitiveRoles) {
      const entries = visible(denied);
      expect(entries.has("ledger_payment"), `${denied} 不应可见 ledger_payment`).toBe(false);
    }

    expect(SETTLEMENT_LEDGER_READ_ROLE_KEYS).toHaveLength(14);
    expect([...SETTLEMENT_LEDGER_READ_ROLE_KEYS].sort()).toEqual([
      "budget_director",
      "budget_staff",
      "chairman",
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "contract_staff",
      "deputy_general_manager",
      "finance_accountant",
      "finance_director",
      "finance_staff",
      "general_manager",
      "material_director",
      "project_manager"
    ]);
    for (const allowed of SETTLEMENT_LEDGER_READ_ROLE_KEYS) {
      expect(
        visible(allowed).has("ledger_settlement"),
        `${allowed} 应可见结算台账 ledger_settlement`
      ).toBe(true);
    }
    const settlementOnlyAddedRoles: readonly RoleKey[] = [
      "contract_staff",
      "budget_staff",
      "material_director",
      "budget_director"
    ];
    for (const role of settlementOnlyAddedRoles) {
      expect(visible(role).has("ledger_settlement"), `${role} 应可见 ledger_settlement`).toBe(true);
      expect(visible(role).has("ledger_payment"), `${role} 严禁获得 ledger_payment`).toBe(false);
    }
    const deniedSettlementRoles = ROLE_KEYS.filter(
      (role) => !(SETTLEMENT_LEDGER_READ_ROLE_KEYS as readonly RoleKey[]).includes(role)
    );
    for (const denied of deniedSettlementRoles) {
      expect(
        visible(denied).has("ledger_settlement"),
        `${denied} 不应可见 ledger_settlement`
      ).toBe(false);
    }
  });

  it("董事长看到审计、档案与组织管理，但技术管理员回归运维视角且不获得业务动作与业务审批入口", () => {
    const chairman = visible("chairman");
    for (const allowed of [
      "audit_logs",
      "archives",
      "employee_management",
      "organization_governance",
      "company_entity",
      "approval_center",
      "approval_delegation",
      "project_workbench",
      "historical_contract_takeover",
      "historical_expense",
      "contract_template_library",
      "fund_account",
      "fund_handling_workbench",
      "correction_center"
    ] as NavigationEntryKey[]) {
      expect(chairman.has(allowed), `chairman 应可见 ${allowed}`).toBe(true);
    }
    expect(chairman.has("ledger_payment"), "chairman 应可见 ledger_payment").toBe(true);
    expect(chairman.has("payment_workbench"), "chairman 应可见付款工作台（方案 B 第 2 期）").toBe(true);
    const superAdmin = visible("super_admin");
    for (const allowed of [
      "home",
      "global_search",
      "audit_logs",
      "employee_management",
      "organization_governance",
      "system_settings",
      "jxc_integration"
    ] as NavigationEntryKey[]) {
      expect(superAdmin.has(allowed), `super_admin 应可见 ${allowed}`).toBe(true);
    }
    for (const denied of [
      "approval_center",
      "approval_archive",
      "approval_delegation",
      "project_workbench",
      "contract_workbench",
      "settlement_workbench",
      "archives",
      "ledger_contract",
      "ledger_settlement",
      "ledger_payment",
      "spot_procurement_workbench",
      "general_procurement_request",
      "expense_claim_workbench",
      "business_parties",
      "fund_handling_workbench",
      "signed_contract_record",
      "historical_contract_takeover"
    ] as NavigationEntryKey[]) {
      expect(superAdmin.has(denied), `super_admin 不应可见 ${denied}`).toBe(false);
    }
    expect(Object.keys(NAVIGATION_ENTRY_ACCESS)).not.toContain("wage_assumption");
    expect(Object.keys(NAVIGATION_ENTRY_ACCESS)).not.toContain("payable_settlement_workbench");
  });

  it("兼岗取并集，不重复，也不越过任一单岗的边界", () => {
    const union = visibleNavigationEntryKeys(["finance_staff", "contract_staff"]);
    expect(new Set(union).size).toBe(union.length);
    const finance = visible("finance_staff");
    const contract = visible("contract_staff");
    for (const key of union) expect(finance.has(key) || contract.has(key)).toBe(true);
    for (const key of [...finance, ...contract]) expect(union).toContain(key);
    expect(union).toContain("fund_account");
    expect(union).toContain("contract_workbench");
    expect(union).not.toContain("audit_logs");
  });

  it("未登录或空岗位不获得任何受限入口，仅保留首页入口", () => {
    const anonymous = new Set(visibleNavigationEntryKeys([]));
    expect(anonymous.has("home")).toBe(true);
    expect(anonymous.has("approval_center")).toBe(false);
    expect(anonymous.has("contract_workbench")).toBe(false);
    expect(anonymous.has("business_parties")).toBe(false);
    expect(anonymous.has("system_settings")).toBe(false);
    expect(anonymous.has("audit_logs")).toBe(false);
  });

  it("副总经理与总经理拥有相同的全局入口可见性", () => {
    expect(visibleNavigationEntryKeys(["deputy_general_manager"])).toEqual(
      visibleNavigationEntryKeys(["general_manager"])
    );
  });

  it("综合部综合员可以看到合同台账和付款工作台，但不获得合同模板、历史接管、资金、经营、审计与组织管理入口", () => {
    const staff = visible("comprehensive_staff");
    for (const allowed of ["ledger_contract", "ledger_payment", "payment_workbench"] as NavigationEntryKey[]) {
      expect(staff.has(allowed)).toBe(true);
    }
    for (const denied of [
      "contract_template_library",
      "signed_contract_record",
      "historical_contract_takeover",
      "project_workbench",
      "fund_account",
      "loan_ledger",
      "fund_handling_workbench",
      "audit_logs",
      "employee_management"
    ] as NavigationEntryKey[]) {
      expect(staff.has(denied)).toBe(false);
    }
  });

  it("借款总台账严格遵守 D11 七角色门禁，项目经理、普通员工、综合员、合同岗与技术管理员均不可见", () => {
    const allowedRoles: readonly RoleKey[] = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ];
    for (const role of allowedRoles) {
      expect(visible(role).has("loan_ledger"), `${role} 应可见借款总台账`).toBe(true);
    }
    const deniedRoles: readonly RoleKey[] = [
      "project_manager",
      "employee",
      "comprehensive_staff",
      "contract_staff",
      "contract_director",
      "budget_director",
      "material_director",
      "super_admin"
    ];
    for (const role of deniedRoles) {
      expect(visible(role).has("loan_ledger"), `${role} 不应可见借款总台账`).toBe(false);
    }
  });

  it("财务报表中心严格收口至 7 个全局岗位，不含 super_admin、项目经理与非财务业务岗", () => {
    const allowedRoles: readonly RoleKey[] = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ];
    for (const role of allowedRoles) {
      expect(visible(role).has("finance_reports"), `${role} 应可见财务报表中心`).toBe(true);
    }
    const deniedRoles: readonly RoleKey[] = [
      "project_manager",
      "employee",
      "comprehensive_staff",
      "contract_staff",
      "contract_director",
      "budget_director",
      "material_director",
      "super_admin"
    ];
    for (const role of deniedRoles) {
      expect(visible(role).has("finance_reports"), `${role} 不应可见财务报表中心`).toBe(false);
    }
  });

  it("业主结算与收款入口覆盖四部门九岗位及管理只读岗位，严禁 super_admin 与普通员工", () => {
    const nineRecordRoles: readonly RoleKey[] = [
      "contract_director",
      "contract_staff",
      "budget_director",
      "budget_staff",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_accountant",
      "finance_staff"
    ];
    for (const role of [
      ...nineRecordRoles,
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "project_manager"
    ] as const) {
      expect(
        visible(role).has("owner_settlement_payments"),
        `${role} 应可见业主结算与收款`
      ).toBe(true);
    }
    for (const denied of ["super_admin", "employee", "engineering_tech"] as const) {
      expect(
        visible(denied).has("owner_settlement_payments"),
        `${denied} 不应可见业主结算与收款`
      ).toBe(false);
    }
    expect(NAVIGATION_ENTRY_ACCESS.historical_expense).toBeDefined();
  });

  it("项目资金计划入口由 payment_plan.read 单真相驱动，覆盖编报/审批/财务只读岗，严禁普通员工与技术管理员", () => {
    const allowedRoles: readonly RoleKey[] = [
      "project_manager",
      "contract_director",
      "contract_staff",
      "comprehensive_director",
      "comprehensive_staff",
      "finance_director",
      "finance_accountant",
      "finance_staff",
      "material_director",
      "deputy_general_manager",
      "chairman",
      "general_manager"
    ];
    for (const role of allowedRoles) {
      expect(visible(role).has("project_fund_plan"), `${role} 应可见项目资金计划`).toBe(true);
    }
    for (const denied of [
      "employee",
      "super_admin",
      "budget_staff",
      "budget_director",
      "engineering_tech",
      "engineering_foreman",
      "engineering_director",
      "material_staff"
    ] as const) {
      expect(visible(denied).has("project_fund_plan"), `${denied} 不应可见项目资金计划`).toBe(false);
    }
  });

  it("付款工作台向全部 8 个发起岗 + 敏感 10 岗（共 14 岗）开放，且无台账权的 4 个发起岗严守 ledger_payment 隔离红线", () => {
    expect(PAYMENT_WORKBENCH_READ_ROLE_KEYS).toHaveLength(14);
    expect([...PAYMENT_WORKBENCH_READ_ROLE_KEYS].sort()).toEqual([
      "chairman",
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "contract_staff",
      "deputy_general_manager",
      "engineering_director",
      "finance_accountant",
      "finance_director",
      "finance_staff",
      "general_manager",
      "material_director",
      "material_staff",
      "project_manager"
    ]);
    for (const role of PAYMENT_WORKBENCH_READ_ROLE_KEYS) {
      expect(visible(role).has("payment_workbench"), `${role} 应可见 payment_workbench`).toBe(true);
    }
    for (const nonLedgerCreator of [
      "contract_staff",
      "material_staff",
      "material_director",
      "engineering_director"
    ] as const) {
      expect(
        visible(nonLedgerCreator).has("ledger_payment"),
        `${nonLedgerCreator} 不应获得敏感付款台账 ledger_payment`
      ).toBe(false);
    }
    for (const deniedSettlementCreator of ["material_staff", "engineering_director"] as const) {
      expect(
        visible(deniedSettlementCreator).has("ledger_settlement"),
        `${deniedSettlementCreator} 不应获得结算台账 ledger_settlement`
      ).toBe(false);
    }
    for (const denied of [
      "employee",
      "budget_staff",
      "budget_director",
      "engineering_department_director",
      "engineering_department_member",
      "engineering_tech",
      "engineering_foreman",
      "super_admin"
    ] as const) {
      expect(visible(denied).has("payment_workbench"), `${denied} 不应可见 payment_workbench`).toBe(false);
    }
  });

  it("所有全局级菜单均声明 globalOnly，项目级兼岗（globalRoleKeys 为空）不会看到会被踢回首页的全局入口", () => {
    const globalOnlyEntries: readonly NavigationEntryKey[] = [
      "employee_management",
      "organization_governance",
      "fund_account",
      "loan_ledger",
      "finance_reports",
      "contract_legacy_debt_offset",
      "audit_logs",
      "company_entity"
    ];
    for (const entry of globalOnlyEntries) {
      const roles = navigationEntryRoleKeys(entry) ?? [];
      expect(roles.length, `${entry} 应具备岗位集合`).toBeGreaterThan(0);
      const sampleRole = roles[0]!;
      expect(
        visibleNavigationEntryKeys([sampleRole], []),
        `仅项目级 ${sampleRole} 不应看到全局菜单 ${entry}`
      ).not.toContain(entry);
      expect(
        visibleNavigationEntryKeys([sampleRole], [sampleRole]),
        `全局 ${sampleRole} 应看到全局菜单 ${entry}`
      ).toContain(entry);
    }
  });
});
