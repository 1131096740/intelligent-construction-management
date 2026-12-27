import {
  ACTION_REQUIRED_ROLES,
  FINAL_APPROVAL_ROLES,
  OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES,
  type BusinessAction
} from "./permissions";
import {
  COMPANY_ENTITY_READER_ROLES
} from "./company-entity";
import { JXC_INTEGRATION_ALLOWED_ROLE_KEYS } from "./jxc-integration";
import {
  GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  ROLE_KEYS,
  type RoleKey
} from "./roles";

/**
 * 后端只读接口真正使用的岗位集合。
 *
 * 这些常量同时被 Nest Guard 的 `@RequirePositions(...)` 与 Web 导航矩阵引用，
 * 保证「导航里能看到」与「后端允许读」是同一条真相。任何一处新增岗位只需改这里。
 */
export const CONTRACT_LEDGER_READ_ROLE_KEYS = [
  ...GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  "project_manager",
  "budget_staff",
  "material_staff",
  "engineering_department_member",
  "engineering_director",
  "engineering_foreman",
  "engineering_tech",
  "employee"
] as const satisfies readonly RoleKey[];

/** 项目经营总览（`GET /projects/:projectId/operating-funds-overview`）的只读岗位。 */
export const PROJECT_OVERVIEW_READ_ROLE_KEYS = [
  ...GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS.filter(
    (role) => role !== "contract_staff" && role !== "comprehensive_staff"
  ),
  "project_manager"
] as const satisfies readonly RoleKey[];

/**
 * 业主结算与收款（`GET /projects/:projectId/owner-settlement-payments`）只读及导航入口岗位：
 * 覆盖项目经营可读业务岗位与四部门九个登记岗位，严禁包含 `super_admin`。
 */
export const OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS = [
  ...new Set<RoleKey>([
    ...PROJECT_OVERVIEW_READ_ROLE_KEYS.filter((role) => role !== "super_admin"),
    ...OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES
  ])
] as const satisfies readonly RoleKey[];

/**
 * 敏感业务台账（结算/付款/付款档案下载）的 10 岗只读集合。
 * 与后端 `services/api/src/auth/sensitive-business-read.ts` 完全对齐：
 * 三高管、财务三岗、综合部主管与成员、项目经理（项目范围）、合同部主管。
 */
export const SENSITIVE_LEDGER_READ_ROLE_KEYS = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager",
  "contract_director"
] as const satisfies readonly RoleKey[];

/**
 * 合同归档/正文/扫描件等合同文件下载岗位（敏感 10 岗 + `contract_staff`）。
 * 与后端 `CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES` 对齐。
 */
export const CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS = [
  ...SENSITIVE_LEDGER_READ_ROLE_KEYS,
  "contract_staff"
] as const satisfies readonly RoleKey[];

/**
 * 表外/对上合同申请附件读取岗位（合同归档 11 岗 + 物资/工程/预算主管）。
 * 与后端 `externalAppReadRoles` 对齐。
 */
export const EXTERNAL_CONTRACT_FILE_READ_ROLE_KEYS = [
  ...CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLE_KEYS,
  "material_director",
  "engineering_director",
  "budget_director"
] as const satisfies readonly RoleKey[];

/** 档案资料库（`GET /archives`）的只读岗位（含综合部主管/成员与项目经理，项目经理受项目范围约束）。 */
export const ARCHIVE_READ_ROLE_KEYS = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "contract_director",
  "contract_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
] as const satisfies readonly RoleKey[];

/** 审计日志（`GET /audit-logs`）的只读岗位。 */
export const AUDIT_READ_ROLE_KEYS = [
  "chairman",
  "finance_director",
  "super_admin"
] as const satisfies readonly RoleKey[];

/** 资金账户（`GET /fund-accounts`）的只读岗位（含会计与三高管只读查账）。 */
export const FUND_ACCOUNT_READ_ROLE_KEYS = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
] as const satisfies readonly RoleKey[];

/** 统一借款总台账（`GET /loan-ledgers/*`）的只读岗位（D11 7 角色门禁，会计与高管全量只读）。 */
export const LOAN_LEDGER_READ_ROLE_KEYS = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director"
] as const satisfies readonly RoleKey[];

/** 资金办理工作台及资金账户写入口的办理岗位（不含只读会计与董事长）。 */
export const FUND_HANDLING_WORKBENCH_ROLE_KEYS = [
  "finance_staff",
  "finance_director",
  "comprehensive_director"
] as const satisfies readonly RoleKey[];

/** 资金办理工作台只读查阅岗位（含董事长全站只读查看）。 */
export const FUND_HANDLING_WORKBENCH_READ_ROLE_KEYS = [
  ...FUND_HANDLING_WORKBENCH_ROLE_KEYS,
  "chairman"
] as const satisfies readonly RoleKey[];

/** 资金执行能力（`GET /fund-executions/capabilities`）的只读岗位（含会计只读查账，保持制单复核分离）。 */
export const FUND_EXECUTION_READ_ROLE_KEYS = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman"
] as const satisfies readonly RoleKey[];

/** 资金移动历史归档只读查阅岗位（含出纳、会计、财务主管与董事长只读）。 */
export const FUND_MOVEMENT_READ_ROLE_KEYS = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman"
] as const satisfies readonly RoleKey[];

/** 统一财务更正中心只读查阅岗位。 */
export const CORRECTION_CENTER_READ_ROLE_KEYS = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "contract_staff",
  "contract_director",
  "chairman"
] as const satisfies readonly RoleKey[];

/**
 * 组织目录与人员管理（`GET /organization/directory`、`GET /organization/management-capabilities`）
 * 的只读岗位。员工管理的组织维护规则仍由 API 侧 `canManageRole` 等函数约束。
 */
export const ORGANIZATION_DIRECTORY_READ_ROLE_KEYS = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "engineering_department_director",
  "finance_director",
  "contract_director",
  "budget_director",
  "material_director",
  "comprehensive_director",
  "super_admin"
] as const satisfies readonly RoleKey[];

/** 结算模板治理（`/结算模板工作台`）的全局维护岗位。 */
export const SETTLEMENT_TEMPLATE_ADMIN_ROLE_KEYS = [
  "contract_director"
] as const satisfies readonly RoleKey[];

/** 结算模板治理台账只读查阅岗位（含董事长全局只读查看）。 */
export const SETTLEMENT_TEMPLATE_READ_ROLE_KEYS = [
  ...SETTLEMENT_TEMPLATE_ADMIN_ROLE_KEYS,
  "chairman"
] as const satisfies readonly RoleKey[];

/** 合同模板库入口只读查阅岗位（含董事长全局只读查看）。 */
export const CONTRACT_TEMPLATE_LIBRARY_READ_ROLE_KEYS = [
  "contract_staff",
  "contract_director",
  "chairman"
] as const satisfies readonly RoleKey[];

/** 非技术管理员的业务岗位集合（避免 `super_admin` 混入业务审批与日常办理侧栏）。 */
const BUSINESS_SIDEBAR_ROLE_KEYS = ROLE_KEYS.filter(
  (role) => role !== "super_admin"
) as readonly RoleKey[];

/** 需在侧栏展示业务留存/台账的非员工业务岗位集合。 */
const NON_EMPLOYEE_BUSINESS_SIDEBAR_ROLE_KEYS = BUSINESS_SIDEBAR_ROLE_KEYS.filter(
  (role) => role !== "employee"
) as readonly RoleKey[];

/** 具备合同/结算/付款台账侧栏入口的业务岗位（不含普通员工与技术管理员）。 */
const CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS = CONTRACT_LEDGER_READ_ROLE_KEYS.filter(
  (role) => role !== "super_admin" && role !== "employee"
) as readonly RoleKey[];

/** 具备项目经营看板侧栏入口的业务岗位（排除无接口权限的 `super_admin`）。 */
const PROJECT_OVERVIEW_SIDEBAR_ROLE_KEYS = PROJECT_OVERVIEW_READ_ROLE_KEYS.filter(
  (role) => role !== "super_admin"
) as readonly RoleKey[];

/** 具备审批委托侧栏入口的审批岗位集合（排除无审批委托职责的普通员工与技术管理员）。 */
const APPROVAL_DELEGATION_SIDEBAR_ROLE_KEYS = Array.from(
  new Set<RoleKey>([
    ...ACTION_REQUIRED_ROLES["contract.approve"],
    ...ACTION_REQUIRED_ROLES["settlement.approve"],
    ...ACTION_REQUIRED_ROLES["payment.approve"],
    ...ACTION_REQUIRED_ROLES["payment_plan.approve"],
    ...ACTION_REQUIRED_ROLES["spot_procurement.approve"],
    ...ACTION_REQUIRED_ROLES["general_procurement.approve"],
    ...ACTION_REQUIRED_ROLES["expense_claim.approve"],
    ...ACTION_REQUIRED_ROLES["project_expense.approve"]
  ])
).filter((role) => role !== "super_admin" && role !== "employee") as readonly RoleKey[];

/** 具备合作单位档案侧栏入口的岗位（排除无权读取的 `super_admin` 及一线普通员工/施工技术岗）。 */
const BUSINESS_PARTY_SIDEBAR_ROLE_KEYS = BUSINESS_SIDEBAR_ROLE_KEYS.filter(
  (role) =>
    role !== "employee" &&
    role !== "engineering_foreman" &&
    role !== "engineering_tech" &&
    role !== "engineering_department_member"
) as readonly RoleKey[];

/** 具备全局搜索侧栏入口的岗位（全角色含普通员工均可按自身数据范围检索）。 */
const GLOBAL_SEARCH_SIDEBAR_ROLE_KEYS = ROLE_KEYS;

/**
 * 固定业务入口 → 所需岗位/能力。
 *
 * 约束（Issue #423）：入口矩阵不得在 Web 手写 role 列表。
 * - `actions`：岗位由 `ACTION_REQUIRED_ROLES` 展开，与后端 `canPerform` 同一张表；
 * - `positions`：岗位来自后端只读 Guard 使用的常量（本文件顶部）或 shared-domain 既有读取授权；
 * - `authenticated`：后端对应列表接口就是登录即可读，导航不再额外裁剪。
 *
 * 新增入口时只允许引用上述三类来源，不能写死岗位数组。
 */
export type NavigationAccessRule =
  | { kind: "authenticated" }
  | { kind: "actions"; actions: readonly BusinessAction[]; globalOnly?: boolean }
  | { kind: "positions"; roles: readonly RoleKey[]; globalOnly?: boolean };

export const NAVIGATION_ENTRY_ACCESS = {
  home: { kind: "authenticated" },
  global_search: { kind: "positions", roles: GLOBAL_SEARCH_SIDEBAR_ROLE_KEYS },
  approval_center: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  approval_archive: { kind: "positions", roles: NON_EMPLOYEE_BUSINESS_SIDEBAR_ROLE_KEYS },
  approval_delegation: { kind: "positions", roles: APPROVAL_DELEGATION_SIDEBAR_ROLE_KEYS },

  project_workbench: { kind: "positions", roles: PROJECT_OVERVIEW_SIDEBAR_ROLE_KEYS },
  owner_settlement_payments: {
    kind: "positions",
    roles: OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS
  },
  historical_operating_takeover: {
    kind: "actions",
    actions: [
      "operating_takeover.read",
      "operating_takeover.manage",
      "operating_takeover.confirm",
      "operating_takeover.activate",
      "operating_takeover.file.upload"
    ]
  },
  historical_expense: {
    kind: "actions",
    actions: [
      "history_expense.read",
      "history_expense.manage",
      "history_expense.verify",
      "history_expense.confirm",
      "history_expense.activate",
      "history_expense.correct"
    ]
  },
  clearing_workbench: { kind: "actions", actions: ["clearing.read"], globalOnly: true },
  necessary_expense_reserve: { kind: "actions", actions: ["necessary_expense_reserve.read"] },
  project_fund_dispute: { kind: "actions", actions: ["project_fund_dispute.read"] },
  global_invoice_allocation: { kind: "actions", actions: ["clearing.read"], globalOnly: true },
  employee_management: { kind: "positions", roles: ORGANIZATION_DIRECTORY_READ_ROLE_KEYS, globalOnly: true },
  organization_governance: {
    kind: "positions",
    roles: ORGANIZATION_DIRECTORY_READ_ROLE_KEYS,
    globalOnly: true
  },

  // 合同/结算工作台同时是只读台账入口：普通员工与技术管理员不展示侧栏噪音，写动作仍由接口单独校验。
  contract_workbench: { kind: "positions", roles: CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS },
  signed_contract_record: {
    kind: "actions",
    actions: [
      "project.affiliate_contract_fact.record",
      "project.affiliate_contract_fact.confirm",
      "project.affiliate_company_contract.record",
      "project.affiliate_company_contract.confirm",
      "project.owner_contract.record",
      "project.owner_contract.confirm"
    ]
  },
  historical_contract_takeover: {
    kind: "positions",
    roles: HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS
  },
  contract_template_library: {
    kind: "positions",
    roles: CONTRACT_TEMPLATE_LIBRARY_READ_ROLE_KEYS
  },
  settlement_template_workbench: {
    kind: "positions",
    roles: SETTLEMENT_TEMPLATE_READ_ROLE_KEYS,
    globalOnly: true
  },
  settlement_workbench: { kind: "positions", roles: CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS },
  project_fund_plan: {
    kind: "actions",
    actions: ["payment_plan.read"]
  },
  payment_workbench: {
    kind: "actions",
    actions: [
      "payment.create",
      "payment.execution",
      "payment.finance_record",
      "payment.pdf_archive"
    ]
  },
  temporary_contract_advance: {
    kind: "actions",
    actions: [
      "temporary_contract_advance.read",
      "temporary_contract_advance.create",
      "temporary_contract_advance.approve",
      "temporary_contract_advance.execute",
      "temporary_contract_advance.bind_contract",
      "temporary_contract_advance.refund",
      "temporary_contract_advance.convert_expense"
    ]
  },

  spot_procurement_workbench: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  spot_material_payment_workbench: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  receipt_confirmation_workbench: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  general_procurement_request: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  expense_claim_workbench: { kind: "positions", roles: BUSINESS_SIDEBAR_ROLE_KEYS },
  other_project_payment: {
    kind: "actions",
    actions: [
      "project_expense.execution",
      "project_expense.finance_record",
      "project.owner_settlement.record"
    ]
  },

  fund_account: { kind: "positions", roles: FUND_ACCOUNT_READ_ROLE_KEYS, globalOnly: true },
  loan_ledger: { kind: "positions", roles: LOAN_LEDGER_READ_ROLE_KEYS, globalOnly: true },
  contract_legacy_debt_offset: {
    kind: "positions",
    roles: [
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "contract_staff",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ],
    globalOnly: true
  },
  correction_center: {
    kind: "positions",
    roles: CORRECTION_CENTER_READ_ROLE_KEYS
  },
  fund_handling_workbench: { kind: "positions", roles: FUND_HANDLING_WORKBENCH_READ_ROLE_KEYS },
  fund_execution_cases: {
    kind: "positions",
    roles: [...new Set<RoleKey>([...FUND_EXECUTION_READ_ROLE_KEYS, ...FINAL_APPROVAL_ROLES, "deputy_general_manager"])],
    globalOnly: true
  },
  company_transfer_ledger: {
    kind: "actions",
    actions: ["fund_flow.read", "contract.create"]
  },
  fund_flow: { kind: "actions", actions: ["fund_flow.read"] },
  fund_movement_workbench: { kind: "positions", roles: FUND_MOVEMENT_READ_ROLE_KEYS, globalOnly: true },

  ledger_contract: { kind: "positions", roles: CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS },
  ledger_settlement: { kind: "positions", roles: SENSITIVE_LEDGER_READ_ROLE_KEYS },
  ledger_payment: { kind: "positions", roles: SENSITIVE_LEDGER_READ_ROLE_KEYS },
  /** @deprecated 侧栏「独立台账」已收口为合同/结算/付款三项，保留 key 仅作兼容。 */
  ledger_spot_procurement: { kind: "authenticated" },
  /** @deprecated 侧栏「独立台账」已收口为合同/结算/付款三项，保留 key 仅作兼容。 */
  ledger_general_procurement: { kind: "authenticated" },
  /** @deprecated 侧栏「独立台账」已收口为合同/结算/付款三项，保留 key 仅作兼容。 */
  ledger_expense_claim: { kind: "authenticated" },

  archives: { kind: "positions", roles: ARCHIVE_READ_ROLE_KEYS },
  audit_logs: { kind: "positions", roles: AUDIT_READ_ROLE_KEYS, globalOnly: true },

  company_entity: { kind: "positions", roles: COMPANY_ENTITY_READER_ROLES, globalOnly: true },
  business_parties: { kind: "positions", roles: BUSINESS_PARTY_SIDEBAR_ROLE_KEYS },
  system_settings: { kind: "positions", roles: ORGANIZATION_DIRECTORY_READ_ROLE_KEYS },
  jxc_integration: { kind: "positions", roles: JXC_INTEGRATION_ALLOWED_ROLE_KEYS }
} as const satisfies Record<string, NavigationAccessRule>;

export type NavigationEntryKey = keyof typeof NAVIGATION_ENTRY_ACCESS;
export const NAVIGATION_ENTRY_KEYS = Object.keys(
  NAVIGATION_ENTRY_ACCESS
) as NavigationEntryKey[];

/**
 * 把入口能力展开成岗位集合。`authenticated` 返回 `null`（不裁剪）。
 * 这是矩阵的唯一展开点：Web 只引用入口 key，不再自行维护岗位。
 */
export function navigationEntryRoleKeys(entry: NavigationEntryKey): readonly RoleKey[] | null {
  const rule: NavigationAccessRule = NAVIGATION_ENTRY_ACCESS[entry];
  if (rule.kind === "authenticated") return null;
  if (rule.kind === "positions") return rule.roles;
  return Array.from(
    new Set(rule.actions.flatMap((action) => ACTION_REQUIRED_ROLES[action]))
  );
}

export function hasNavigationEntryAccess(
  entry: NavigationEntryKey,
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = roleKeys ?? []
): boolean {
  const rule: NavigationAccessRule = NAVIGATION_ENTRY_ACCESS[entry];
  if (rule.kind === "authenticated") return true;
  const roles = navigationEntryRoleKeys(entry) ?? [];
  if (rule.globalOnly) {
    return roles.some((role) => globalRoleKeys.includes(role));
  }
  return roles.some((role) => roleKeys?.includes(role));
}

/** 当前账号可见的固定入口集合；兼岗自然取并集，顺序稳定且不重复。 */
export function visibleNavigationEntryKeys(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = roleKeys ?? []
): NavigationEntryKey[] {
  return NAVIGATION_ENTRY_KEYS.filter((entry) =>
    hasNavigationEntryAccess(entry, roleKeys, globalRoleKeys)
  );
}
