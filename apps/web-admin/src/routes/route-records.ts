import type { LocationQuery, RouteRecordRaw } from "vue-router";
import {
  ACTION_REQUIRED_ROLES,
  COMPANY_ENTITY_READER_ROLES,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  ORGANIZATION_DIRECTORY_READ_ROLE_KEYS,
  hasNavigationEntryAccess,
  navigationEntryRoleKeys,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";

/**
 * 固定入口的岗位可见性不再在 Web 手写 role 列表（Issue #423）。
 *
 * 每个入口只声明 shared-domain 的 `NavigationEntryKey`；岗位集合由
 * `NAVIGATION_ENTRY_ACCESS` 从后端动作表（`ACTION_REQUIRED_ROLES`）或后端只读
 * Guard 使用的岗位常量展开。下列别名仅用于保留既有路由 meta 的引用，
 * 本身同样是派生值，不再新增岗位清单。
 */
export const fundFlowRoleKeys = navigationEntryRoleKeys("fund_flow") ?? [];
export const fundAccountRoleKeys = navigationEntryRoleKeys("fund_account") ?? [];
export const loanLedgerRoleKeys = navigationEntryRoleKeys("loan_ledger") ?? [];
export const fundsWorkbenchRoleKeys = navigationEntryRoleKeys("fund_handling_workbench") ?? [];
export const otherProjectPaymentRoleKeys = navigationEntryRoleKeys("other_project_payment") ?? [];
export const fundMovementRoleKeys = navigationEntryRoleKeys("fund_movement_workbench") ?? [];
export const fundExecutionRoleKeys = navigationEntryRoleKeys("fund_execution_cases") ?? [];
export const projectOperationsRoleKeys = navigationEntryRoleKeys("project_workbench") ?? [];
export const ownerSettlementPaymentsRoleKeys =
  navigationEntryRoleKeys("owner_settlement_payments") ?? [];
export const historicalTakeoverRoleKeys =
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS;
export const companyEntityReaderRoleKeys = COMPANY_ENTITY_READER_ROLES;
export const organizationAdminRoleKeys = ORGANIZATION_DIRECTORY_READ_ROLE_KEYS;
export const contractMaintenanceRoleKeys =
  ACTION_REQUIRED_ROLES["contract.create"];
export const settlementMaintenanceRoleKeys =
  ACTION_REQUIRED_ROLES["settlement.create"];
export const operatingTakeoverRoleKeys =
  ACTION_REQUIRED_ROLES["operating_takeover.manage"];
export const historyExpenseRoleKeys = navigationEntryRoleKeys("historical_expense") ?? [];
export const clearingRoleKeys = ACTION_REQUIRED_ROLES["clearing.read"];
export const necessaryExpenseReserveRoleKeys =
  ACTION_REQUIRED_ROLES["necessary_expense_reserve.read"];
export const projectFundDisputeRoleKeys =
  ACTION_REQUIRED_ROLES["project_fund_dispute.read"];
export const businessPartyCreateRoleKeys =
  ACTION_REQUIRED_ROLES["business_party.create"];
export const settlementTemplateAdminRoleKeys = [
  "contract_director",
  "super_admin"
] as const satisfies readonly RoleKey[];
export const contractScenarioAdminRoleKeys = [
  "contract_director",
  "super_admin"
] as const satisfies readonly RoleKey[];
export type RouteAccessMode = "public" | "authenticated_any" | "role_scoped";

export const financeReportsRoleKeys = [
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director"
] as const satisfies readonly RoleKey[];

export interface AdminNavigationItem {
  label: string;
  path: string;
  /** 入口能力 key；岗位可见性全部由 shared-domain 矩阵展开。 */
  access: NavigationEntryKey;
  /** 外部独立系统免登动作（点击后在新窗口打开，不走站内路由）。 */
  externalAction?: "jxc_sso";
  /** 低频专项或历史只读入口，在分组内默认折叠进「更多专项与历史」。 */
  lowFrequency?: boolean;
}

export interface AdminNavigationGroup {
  label: string;
  items: AdminNavigationItem[];
  /** 由当前主岗位画像计算出的默认折叠态；当前路由所在分组会自动展开。 */
  defaultCollapsed?: boolean;
}

export type RolePersonaId =
  | "executive"
  | "finance"
  | "contract_budget"
  | "project_site"
  | "material_admin"
  | "employee"
  | "system_admin";

/**
 * 建工智管 2.0：收敛为 6 个清晰业务域分组（消灭 14 组平铺与单条目碎片组），
 * 同时将 /结算模板工作台、/历史经营接管、/组织权限 挂入正式导航发现点。
 * 可见性全部由 shared-domain 的 `access` 决定，不在本文件手写岗位列表。
 */
export const adminNavigationGroups: AdminNavigationGroup[] = [
  {
    label: "工作台与协同",
    items: [
      { label: "首页", path: "/首页", access: "home" },
      { label: "审批中心", path: "/审批中心", access: "approval_center" },
      { label: "全局搜索", path: "/全局搜索", access: "global_search" },
      { label: "审批单留存", path: "/审批单留存", access: "approval_archive" },
      { label: "审批委托", path: "/委托台账", access: "approval_delegation" }
    ]
  },
  {
    label: "合同与结算",
    items: [
      { label: "合同工作台", path: "/合同工作台", access: "contract_workbench" },
      { label: "结算工作台", path: "/结算工作台", access: "settlement_workbench" },
      { label: "已签合同补录", path: "/合同工作台/已签补录", access: "signed_contract_record" },
      { label: "历史合同接管", path: "/历史合同接管", access: "historical_contract_takeover" },
      { label: "合同台账", path: "/合同台账", access: "ledger_contract" },
      { label: "结算台账", path: "/结算台账", access: "ledger_settlement" }
    ]
  },
  {
    label: "资金与财务",
    items: [
      { label: "老板财务报表中心", path: "/财务报表中心", access: "loan_ledger" },
      { label: "内部银行总表", path: "/资金账户/内部银行总表", access: "loan_ledger" },
      { label: "资金办理工作台", path: "/统一资金办理工作台", access: "fund_handling_workbench" },
      { label: "资金账户", path: "/资金账户", access: "fund_account" },
      { label: "付款台账", path: "/付款管理", access: "ledger_payment" },
      { label: "付款工作台", path: "/付款工作台", access: "payment_workbench" },
      { label: "项目资金计划", path: "/项目资金计划", access: "project_fund_plan" },
      { label: "资金流水明细账", path: "/资金流水", access: "fund_flow" },
      { label: "公司互转台账", path: "/公司互转台账", access: "company_transfer_ledger" },
      { label: "统一借款总台账", path: "/借款总台账", access: "loan_ledger" },
      { label: "待补合同暂付款", path: "/待补合同暂付款", access: "temporary_contract_advance" },
      { label: "清分工作台", path: "/清分工作台", access: "clearing_workbench", lowFrequency: true },
      { label: "必要费用准备", path: "/必要费用准备", access: "necessary_expense_reserve", lowFrequency: true },
      { label: "一般争议资金", path: "/一般争议资金", access: "project_fund_dispute", lowFrequency: true },
      { label: "统一财务更正", path: "/更正中心", access: "correction_center", lowFrequency: true },
      { label: "资金执行案件", path: "/资金执行案件", access: "fund_execution_cases", lowFrequency: true },
      { label: "老项目旧欠抵扣台账", path: "/合同管理/老项目旧欠抵扣", access: "loan_ledger", lowFrequency: true },
      { label: "历史费用核实入账", path: "/历史费用核实入账", access: "historical_expense", lowFrequency: true },
      { label: "历史全局发票记录", path: "/全局发票与清分分配", access: "global_invoice_allocation", lowFrequency: true },
      { label: "资金移动（历史只读归档）", path: "/资金移动工作台", access: "fund_movement_workbench", lowFrequency: true }
    ]
  },
  {
    label: "项目与采购",
    items: [
      { label: "项目经营", path: "/项目经营", access: "project_workbench" },
      { label: "业主结算与收款", path: "/业主结算与收款", access: "owner_settlement_payments" },
      { label: "历史经营接管", path: "/历史经营接管", access: "historical_operating_takeover" },
      { label: "费用与报销工作台", path: "/费用与报销工作台", access: "expense_claim_workbench" },
      { label: "综合采购申请", path: "/综合采购申请", access: "general_procurement_request" },
      { label: "零星材料采购", path: "/零星采购工作台", access: "spot_procurement_workbench" },
      {
        label: "建材进销存",
        path: "#external/jxc-sso",
        access: "jxc_integration",
        externalAction: "jxc_sso"
      }
    ]
  },
  {
    label: "模板与资料",
    items: [
      { label: "合同模板库", path: "/合同模板库", access: "contract_template_library" },
      { label: "结算模板工作台", path: "/结算模板工作台", access: "settlement_template_workbench" },
      { label: "资料库", path: "/资料库", access: "archives" }
    ]
  },
  {
    label: "组织与运维",
    items: [
      { label: "员工管理", path: "/员工管理", access: "employee_management" },
      { label: "组织权限", path: "/组织权限", access: "organization_governance" },
      { label: "审计日志", path: "/审计日志", access: "audit_logs" },
      { label: "我方公司主体", path: "/我方公司主体", access: "company_entity" },
      { label: "合作单位档案", path: "/合作单位档案", access: "business_parties" },
      { label: "系统配置", path: "/系统配置", access: "system_settings" }
    ]
  }
];

const ROLE_PERSONA_GROUP_ORDER: Record<RolePersonaId, readonly string[]> = {
  executive: ["工作台与协同", "资金与财务", "项目与采购", "合同与结算", "模板与资料", "组织与运维"],
  finance: ["资金与财务", "工作台与协同", "项目与采购", "合同与结算", "模板与资料", "组织与运维"],
  contract_budget: ["合同与结算", "工作台与协同", "模板与资料", "项目与采购", "资金与财务", "组织与运维"],
  project_site: ["项目与采购", "工作台与协同", "资金与财务", "合同与结算", "模板与资料", "组织与运维"],
  material_admin: ["项目与采购", "工作台与协同", "资金与财务", "合同与结算", "模板与资料", "组织与运维"],
  employee: ["工作台与协同", "项目与采购", "合同与结算", "资金与财务", "模板与资料", "组织与运维"],
  system_admin: ["组织与运维", "工作台与协同", "模板与资料", "项目与采购", "合同与结算", "资金与财务"]
};

const ROLE_PERSONA_DEFAULT_EXPANDED: Record<RolePersonaId, ReadonlySet<string>> = {
  executive: new Set(["工作台与协同", "资金与财务"]),
  finance: new Set(["资金与财务", "工作台与协同"]),
  contract_budget: new Set(["合同与结算", "工作台与协同"]),
  project_site: new Set(["项目与采购", "工作台与协同"]),
  material_admin: new Set(["项目与采购", "工作台与协同"]),
  employee: new Set(["工作台与协同", "项目与采购"]),
  system_admin: new Set(["组织与运维", "工作台与协同"])
};

export function resolveRolePersona(
  userRoleKeys: readonly RoleKey[] | undefined,
  userGlobalRoleKeys: readonly RoleKey[] = []
): RolePersonaId {
  const combined = new Set<RoleKey>([...(userRoleKeys ?? []), ...userGlobalRoleKeys]);
  const hasNonAdminBusinessRole = [...combined].some((role) => role !== "super_admin");
  if (combined.has("super_admin") && !hasNonAdminBusinessRole) {
    return "system_admin";
  }
  if (
    combined.has("chairman") ||
    combined.has("general_manager") ||
    combined.has("deputy_general_manager")
  ) {
    return "executive";
  }
  if (
    combined.has("finance_director") ||
    combined.has("finance_accountant") ||
    combined.has("finance_staff")
  ) {
    return "finance";
  }
  if (
    combined.has("contract_director") ||
    combined.has("contract_staff") ||
    combined.has("budget_director") ||
    combined.has("budget_staff")
  ) {
    return "contract_budget";
  }
  if (
    combined.has("project_manager") ||
    combined.has("engineering_department_director") ||
    combined.has("engineering_department_member") ||
    combined.has("engineering_director") ||
    combined.has("engineering_foreman") ||
    combined.has("engineering_tech")
  ) {
    return "project_site";
  }
  if (
    combined.has("material_director") ||
    combined.has("material_staff") ||
    combined.has("comprehensive_director") ||
    combined.has("comprehensive_staff")
  ) {
    return "material_admin";
  }
  return "employee";
}

export const adminNavigationItems: AdminNavigationItem[] = adminNavigationGroups.flatMap(
  (group) => group.items
);

export function hasAnyRole(userRoleKeys: readonly RoleKey[] | undefined, requiredRoleKeys?: readonly RoleKey[]) {
  return !requiredRoleKeys?.length || requiredRoleKeys.some((role) => userRoleKeys?.includes(role));
}

export function visibleAdminNavigationItems(
  userRoleKeys: readonly RoleKey[] | undefined,
  userGlobalRoleKeys: readonly RoleKey[] = []
) {
  return visibleAdminNavigationGroups(userRoleKeys, userGlobalRoleKeys).flatMap(
    (group) => group.items
  );
}

export function visibleAdminNavigationGroups(
  userRoleKeys: readonly RoleKey[] | undefined,
  userGlobalRoleKeys: readonly RoleKey[] = []
): AdminNavigationGroup[] {
  const persona = resolveRolePersona(userRoleKeys, userGlobalRoleKeys);
  const order = ROLE_PERSONA_GROUP_ORDER[persona];
  const expanded = ROLE_PERSONA_DEFAULT_EXPANDED[persona];
  const rank = (label: string) => {
    const index = order.indexOf(label);
    return index >= 0 ? index : order.length;
  };
  return adminNavigationGroups
    .map((group) => ({
      ...group,
      defaultCollapsed: !expanded.has(group.label),
      items: group.items.filter((item) =>
        hasNavigationEntryAccess(item.access, userRoleKeys, userGlobalRoleKeys)
      )
    }))
    .filter((group) => group.items.length > 0)
    .sort((left, right) => rank(left.label) - rank(right.label));
}

interface RedirectTarget {
  params: Record<string, unknown>;
  query?: LocationQuery;
}

const settlementNewRedirect = (to: RedirectTarget) =>
  typeof to.query?.draftId === "string" && to.query.draftId.trim()
    ? { path: "/结算工作台/新建", query: to.query }
    : "/结算工作台/已签登记";

const contractDetailRedirect = (to: RedirectTarget) => `/合同管理/${String(to.params.contractId)}`;
const contractWorkbenchRedirect = (to: RedirectTarget) => `/合同工作台/${String(to.params.contractId)}`;
const templateRedirect = (to: RedirectTarget) => `/合同模板库/${String(to.params.templateId)}`;
const layoutTemplateRedirect = (to: RedirectTarget) => `/合同模板库/版式/${String(to.params.layoutTemplateId)}`;
const settlementRedirect = (to: RedirectTarget) => `/结算管理/${String(to.params.settlementId)}`;
const settlementTemplateRedirect = (to: RedirectTarget) =>
  `/结算模板库/${String(to.params.templateId)}`;
const paymentRedirect = (to: RedirectTarget) => `/付款管理/${String(to.params.paymentId)}`;
const spotProcurementRedirect = (to: RedirectTarget) =>
  `/零星采购/${String(to.params.procurementId)}`;
const spotProcurementPaymentRedirect = (to: RedirectTarget) =>
  `/零星材料付款/${String(to.params.paymentId)}`;
const businessPartyDetailRedirect = (to: RedirectTarget) =>
  `/合作单位档案/${String(to.params.partyId)}`;

export const webAdminRoutes: RouteRecordRaw[] = [
  { path: "/register", component: () => import("../pages/login/EmployeeRegisterPage.vue"), meta: { public: true, accessMode: "public", title: "员工注册" } },
  { path: "/registration-status", component: () => import("../pages/login/EmployeeApplicationPage.vue"), meta: { public: true, accessMode: "public", title: "注册进度查询" } },
  { path: "/forgot-password", component: () => import("../pages/login/ForgotPasswordPage.vue"), meta: { public: true, accessMode: "public", title: "找回密码" } },
  {
    path: "/login",
    component: () => import("../pages/login/LoginPage.vue"),
    meta: { public: true, accessMode: "public", title: "登录" }
  },
  {
    path: "/change-password",
    component: () => import("../pages/login/ChangePasswordPage.vue"),
    meta: { passwordChange: true, accessMode: "authenticated_any", title: "修改密码" }
  },
  {
    path: "/手写签名",
    component: () => import("../pages/settings/HandwrittenSignaturePage.vue"),
    meta: { requiresAuth: true, accessMode: "authenticated_any", title: "手机手写签名" }
  },
  {
    path: "/",
    component: () => import("../app/AdminLayout.vue"),
    redirect: "/首页",
    meta: { requiresAuth: true, accessMode: "authenticated_any" },
    children: [
      {
        path: "首页",
        component: () => import("../pages/home/HomePage.vue"),
        meta: { accessMode: "authenticated_any", title: "首页" }
      },
      {
        path: "全局搜索",
        component: () => import("../pages/search/GlobalSearchPage.vue"),
        meta: { accessMode: "authenticated_any", title: "全局搜索" }
      },
      {
        path: "合同管理",
        redirect: "/合同工作台"
      },
      {
        path: "合同工作台",
        component: () => import("../pages/contracts/ContractListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同工作台" }
      },
      {
        path: "合同台账",
        component: () => import("../pages/contracts/ContractListPage.vue"),
        props: { formalLedgerOnly: true },
        meta: { accessMode: "role_scoped", requiredRoleKeys: navigationEntryRoleKeys("ledger_contract"), title: "合同台账" }
      },
      {
        path: "合同工作台/新建",
        component: () => import("../pages/contracts/ContractWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: contractMaintenanceRoleKeys, title: "合同工作台" }
      },
      {
        path: "合同工作台/表外对上新建",
        component: () => import("../pages/contracts/ExternalContractCreatePage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: contractMaintenanceRoleKeys,
          title: "新建表外/对上合同",
          activeNavigationPath: "/合同工作台"
        }
      },
      {
        path: "合同工作台/表外对上/:applicationId",
        component: () => import("../pages/contracts/ExternalContractDetailPage.vue"),
        meta: { accessMode: "authenticated_any",
          title: "表外/对上合同审批详情",
          activeNavigationPath: "/合同工作台"
        }
      },
      {
        path: "合同工作台/已签补录",
        component: () => import("../pages/contracts/SignedContractRecordPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: navigationEntryRoleKeys("signed_contract_record"),
          title: "已签合同补录"
        }
      },
      {
        path: "合同工作台/:contractId",
        component: () => import("../pages/contracts/ContractWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: contractMaintenanceRoleKeys, title: "合同工作台" }
      },
      {
        path: "合同管理/:contractId",
        component: () => import("../pages/contracts/ContractDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同详情", activeNavigationPath: "/合同工作台" }
      },
      {
        path: "历史合同接管",
        component: () => import("../pages/contracts/ContractTakeoverPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: historicalTakeoverRoleKeys, title: "历史合同接管" }
      },
      {
        path: "合同模板库",
        component: () => import("../pages/contract-templates/ContractTemplateReadonlyListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同模板库" }
      },
      {
        path: "合同业务场景",
        component: () => import("../pages/contract-templates/ContractScenarioReadonlyPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: contractScenarioAdminRoleKeys,
          title: "合同业务场景"
        }
      },
      {
        path: "合同模板库/主管维护",
        component: () => import("../pages/contract-templates/LayoutTemplateManagementPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: ["contract_director"], title: "维护合同模板" }
      },
      {
        path: "合同模板库/版式/:layoutTemplateId/维护",
        component: () => import("../pages/contract-templates/LayoutTemplateEditorPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: ["contract_director"], title: "维护 Word 模板" }
      },
      {
        path: "合同模板库/:templateId",
        component: () => import("../pages/contract-templates/ContractTemplateReadonlyDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同模板版本", activeNavigationPath: "/合同模板库" }
      },
      {
        path: "合同模板库/版式/:layoutTemplateId",
        component: () => import("../pages/contract-templates/LayoutTemplateReadonlyPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同版式模板", activeNavigationPath: "/合同模板库" }
      },
      {
        path: "合同模板库/标准条款",
        component: () => import("../pages/contract-templates/StandardClauseReadonlyPage.vue"),
        meta: { accessMode: "authenticated_any", title: "标准条款库", activeNavigationPath: "/合同模板库" }
      },
      {
        path: "合同模板库/编号规则",
        component: () => import("../pages/contract-templates/ContractNumberRuleReadonlyPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合同编号规则", activeNavigationPath: "/合同模板库" }
      },
      {
        path: "合作单位档案",
        component: () => import("../pages/business-parties/BusinessPartyListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合作单位档案" }
      },
      {
        path: "合作单位档案/新建",
        component: () => import("../pages/business-parties/BusinessPartyCreatePage.vue"),
        meta: { accessMode: "role_scoped",
          requiredServerAction: "business_party.create",
          requiredGlobalRoleKeys: businessPartyCreateRoleKeys,
          title: "新建合作单位",
          activeNavigationPath: "/合作单位档案"
        }
      },
      {
        path: "合作单位档案/:partyId",
        component: () => import("../pages/business-parties/BusinessPartyEditorPage.vue"),
        meta: { accessMode: "authenticated_any", title: "合作单位详情", activeNavigationPath: "/合作单位档案" }
      },
      {
        path: "项目经营",
        component: () => import("../pages/projects/ProjectOperatingOverviewPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: projectOperationsRoleKeys, title: "项目经营" }
      },
      {
        path: "业主结算与收款",
        component: () => import("../pages/projects/OwnerSettlementPaymentPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: ownerSettlementPaymentsRoleKeys, title: "业主结算与收款" }
      },
      {
        path: "历史经营接管",
        component: () => import("../pages/projects/ProjectOperatingTakeoverPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: operatingTakeoverRoleKeys, title: "历史经营接管" }
      },
      {
        path: "历史费用核实入账",
        component: () => import("../pages/projects/HistoryExpensePage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: historyExpenseRoleKeys, title: "历史费用核实入账" }
      },
      {
        path: "清分工作台",
        component: () => import("../pages/clearing/ClearingWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: clearingRoleKeys,
          title: "清分工作台"
        }
      },
      {
        path: "必要费用准备",
        component: () => import("../pages/necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: necessaryExpenseReserveRoleKeys,
          title: "必要费用准备"
        }
      },
      {
        path: "一般争议资金",
        component: () => import("../pages/project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: projectFundDisputeRoleKeys,
          title: "一般争议资金"
        }
      },
      {
        path: "全局发票与清分分配",
        component: () => import("../pages/clearing/GlobalInvoiceWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: clearingRoleKeys,
          title: "历史全局发票记录"
        }
      },
      {
        path: "项目支出/:projectId/:expenseRequestId",
        component: () => import("../pages/projects/ProjectExpenseApprovalDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "项目支出审批详情" }
      },
      {
        path: "项目花名册",
        component: () => import("../pages/projects/ProjectRosterPage.vue"),
        meta: { accessMode: "authenticated_any", title: "项目花名册" }
      },
      {
        path: "结算模板工作台",
        component: () => import("../pages/settlement-templates/SettlementTemplateListPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys, title: "结算模板工作台" }
      },
      {
        path: "结算模板工作台/新建",
        component: () => import("../pages/settlement-templates/SettlementTemplateEditorPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys, title: "新建结算模板" }
      },
      {
        path: "结算模板工作台/:templateId",
        component: () => import("../pages/settlement-templates/SettlementTemplateEditorPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys, title: "结算模板治理" }
      },
      {
        path: "结算模板库",
        component: () => import("../pages/settlement-templates/SettlementTemplateListPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys, title: "结算模板库" }
      },
      {
        path: "结算模板库/新建",
        redirect: "/结算模板工作台/新建"
      },
      {
        path: "结算模板库/:templateId",
        component: () => import("../pages/settlement-templates/SettlementTemplateReadonlyPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: settlementTemplateAdminRoleKeys, title: "结算模板治理" }
      },
      {
        path: "结算工作台",
        component: () => import("../pages/settlements/SettlementListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "结算工作台" }
      },
      {
        path: "结算台账",
        component: () => import("../pages/settlements/SignedSettlementLedgerPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: navigationEntryRoleKeys("ledger_settlement"), title: "结算台账" }
      },
      {
        path: "结算工作台/已签登记",
        component: () => import("../pages/settlements/SignedContractSettlementPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: ["contract_staff", "contract_director"], title: "已签结算登记" }
      },
      {
        path: "结算工作台/新建",
        beforeEnter: (to) => typeof to.query.draftId === "string" && to.query.draftId.trim()
          ? true
          : { path: "/结算工作台/已签登记", replace: true },
        component: () => import("../pages/settlements/HistoricalSettlementDraftPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: settlementMaintenanceRoleKeys, title: "历史结算草稿" }
      },
      {
        path: "结算管理",
        redirect: "/结算工作台"
      },
      {
        path: "结算管理/新建",
        redirect: settlementNewRedirect
      },
      {
        path: "结算管理/:settlementId",
        component: () => import("../pages/settlements/SettlementDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "结算详情", activeNavigationPath: "/结算工作台" }
      },
      {
        path: "资金余额复核/:registrationId",
        component: () => import("../pages/funds/FundAccountsPage.vue"),
        meta: { accessMode: "authenticated_any", title: "本次余额核对复核" }
      },
      {
        path: "垫资本金归还/:applicationId",
        component: () => import("../pages/funds/FundPrincipalReturnDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "垫资本金归还" }
      },
      {
        path: "资金账户",
        component: () => import("../pages/funds/FundAccountsPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: fundAccountRoleKeys, title: "资金账户" }
      },
      {
        path: "财务报表中心",
        component: () => import("../pages/finance-reports/FinanceReportsHubPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: financeReportsRoleKeys,
          title: "老板财务报表中心"
        }
      },
      {
        path: "资金账户/内部银行总表",
        component: () => import("../pages/funds/InternalBankLedgerPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: financeReportsRoleKeys,
          title: "集团资金池与项目内部银行总表",
          activeNavigationPath: "/资金账户/内部银行总表"
        }
      },
      {
        path: "借款总台账",
        component: () => import("../pages/loan-ledger/LoanLedgerPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: loanLedgerRoleKeys, title: "借款总台账" }
      },
      {
        path: "借款总台账/对外出借/新建",
        component: () => import("../pages/loan-ledger/OutboundLoanFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: [
            "project_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_director",
            "finance_staff"
          ],
          title: "发起对外出借",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/对外出借/:id/修改",
        component: () => import("../pages/loan-ledger/OutboundLoanFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: [
            "project_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_director",
            "finance_staff"
          ],
          title: "修改对外出借申请",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/对外出借/:id",
        component: () => import("../pages/loan-ledger/OutboundLoanDetailPage.vue"),
        meta: { accessMode: "authenticated_any",
          title: "对外出借详情",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/补录已出借/新建",
        component: () => import("../pages/loan-ledger/OutboundLoanBackfillFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "补录已出借",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/补录已出借/:id/修改",
        component: () => import("../pages/loan-ledger/OutboundLoanBackfillFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改补录已出借",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/补录已出借/:id",
        component: () => import("../pages/loan-ledger/OutboundLoanBackfillDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: loanLedgerRoleKeys,
          title: "补录已出借详情",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/收回本金/新建",
        component: () => import("../pages/loan-ledger/OutboundLoanRepaymentFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "登记收回本金",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/收回本金/:id/修改",
        component: () => import("../pages/loan-ledger/OutboundLoanRepaymentFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改收回本金",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/收回本金/:id",
        component: () => import("../pages/loan-ledger/OutboundLoanRepaymentDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: loanLedgerRoleKeys,
          title: "收回本金详情",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/坏账核销/:id",
        component: () => import("../pages/loan-ledger/OutboundLoanWriteOffDetailPage.vue"),
        meta: { accessMode: "authenticated_any",
          title: "对外出借坏账核销详情",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/双向互抵/新建",
        component: () => import("../pages/loan-ledger/LoanBilateralOffsetFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["finance_staff", "finance_director"],
          title: "发起双向互抵",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/双向互抵/:id/修改",
        component: () => import("../pages/loan-ledger/LoanBilateralOffsetFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["finance_staff", "finance_director"],
          title: "修改双向互抵",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "借款总台账/双向互抵/:id",
        component: () => import("../pages/loan-ledger/LoanBilateralOffsetDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: loanLedgerRoleKeys,
          title: "双向互抵详情",
          activeNavigationPath: "/借款总台账"
        }
      },
      {
        path: "资金账户/项目现金回流/新建",
        component: () => import("../pages/funds/FundCashReturnFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "登记项目现金回流",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/项目现金回流/:id/修改",
        component: () => import("../pages/funds/FundCashReturnFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改项目现金回流",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/项目现金回流/:id",
        component: () => import("../pages/funds/FundCashReturnDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "项目现金回流详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/垫资借款/新建",
        component: () => import("../pages/funds/FundAdvanceFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "登记项目垫资与借款",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/垫资借款/:id/修改",
        component: () => import("../pages/funds/FundAdvanceFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改垫资与借款",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/垫资借款/:id",
        component: () => import("../pages/funds/FundAdvanceDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "垫资与借款详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/营业外收入/新建",
        component: () => import("../pages/funds/NonOperatingIncomeFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "登记营业外收入",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/营业外收入/:id/修改",
        component: () => import("../pages/funds/NonOperatingIncomeFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改营业外收入",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/营业外收入/:id",
        component: () => import("../pages/funds/NonOperatingIncomeDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "营业外收入详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/统筹资金入账/新建",
        component: () => import("../pages/funds/CompanyPoolReceiptFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "老项目回款 / 统筹资金入账",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/统筹资金入账/:id/修改",
        component: () => import("../pages/funds/CompanyPoolReceiptFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改统筹资金入账",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/统筹资金入账/:id",
        component: () => import("../pages/funds/CompanyPoolReceiptDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "统筹资金入账详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "合同台账/老项目旧欠抵扣",
        redirect: "/合同管理/老项目旧欠抵扣"
      },
      {
        path: "合同管理/老项目旧欠抵扣",
        component: () => import("../pages/contracts/ContractLegacyDebtOffsetListPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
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
          title: "老项目旧欠抵扣台账",
          activeNavigationPath: "/合同管理/老项目旧欠抵扣"
        }
      },
      {
        path: "合同管理/老项目旧欠抵扣/新建",
        component: () => import("../pages/contracts/ContractLegacyDebtOffsetFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "comprehensive_staff",
            "contract_director",
            "contract_staff",
            "finance_staff",
            "finance_director"
          ],
          title: "发起老项目旧欠抵扣核销",
          activeNavigationPath: "/合同管理/老项目旧欠抵扣"
        }
      },
      {
        path: "合同管理/老项目旧欠抵扣/:id/修改",
        component: () => import("../pages/contracts/ContractLegacyDebtOffsetFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "comprehensive_staff",
            "contract_director",
            "contract_staff",
            "finance_staff",
            "finance_director"
          ],
          title: "修改老项目旧欠抵扣核销",
          activeNavigationPath: "/合同管理/老项目旧欠抵扣"
        }
      },
      {
        path: "合同管理/老项目旧欠抵扣/:id",
        component: () => import("../pages/contracts/ContractLegacyDebtOffsetDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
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
          title: "老项目旧欠抵扣核销详情",
          activeNavigationPath: "/合同管理/老项目旧欠抵扣"
        }
      },
      {
        path: "资金账户/已归还本金补录/新建",
        component: () => import("../pages/funds/PrincipalRepaymentBackfillFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "补录已归还本金",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/已归还本金补录/:id/修改",
        component: () => import("../pages/funds/PrincipalRepaymentBackfillFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改已归还本金补录",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/已归还本金补录/:id",
        component: () => import("../pages/funds/PrincipalRepaymentBackfillDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "已归还本金补录详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/银行扣费/新建",
        component: () => import("../pages/funds/BankFeeFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["finance_staff", "finance_director"],
          title: "登记银行扣费",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/银行扣费/:id/修改",
        component: () => import("../pages/funds/BankFeeFormPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: ["finance_staff", "finance_director"],
          title: "修改银行扣费",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "资金账户/银行扣费/:id",
        component: () => import("../pages/funds/BankFeeDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "银行扣费详情",
          activeNavigationPath: "/资金账户"
        }
      },
      {
        path: "统一资金办理工作台",
        component: () => import("../pages/funds/FundsWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: fundsWorkbenchRoleKeys, title: "统一资金办理工作台" }
      },
      {
        path: "资金流水",
        component: () => import("../pages/fund-flow/FundFlowPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: fundFlowRoleKeys, title: "资金流水" }
      },
      {
        path: "公司互转台账",
        component: () => import("../pages/fund-movements/CompanyTransferPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager", "project_manager", "contract_staff", "contract_director", "comprehensive_director"], title: "公司互转台账" }
      },
      {
        path: "资金移动工作台",
        component: () => import("../pages/fund-movements/FundMovementPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: fundMovementRoleKeys, title: "资金移动（历史只读归档）" }
      },
      {
        path: "资金执行案件",
        component: () => import("../pages/fund-executions/FundExecutionWorkbenchPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: fundExecutionRoleKeys, title: "资金执行案件" }
      },
      {
        path: "项目资金计划",
        component: () => import("../pages/payment-plans/PaymentPlanListPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "项目资金计划",
          requiredRoleKeys: navigationEntryRoleKeys("project_fund_plan")
        }
      },
      {
        path: "项目资金计划/新建",
        component: () => import("../pages/payment-plans/PaymentPlanFormPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "新建项目资金计划",
          activeNavigationPath: "/项目资金计划",
          requiredRoleKeys: ACTION_REQUIRED_ROLES["payment_plan.create"]
        }
      },
      {
        path: "项目资金计划/:planId/编辑",
        component: () => import("../pages/payment-plans/PaymentPlanFormPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "编辑项目资金计划",
          activeNavigationPath: "/项目资金计划",
          requiredRoleKeys: ACTION_REQUIRED_ROLES["payment_plan.create"]
        }
      },
      {
        path: "项目资金计划/:planId",
        component: () => import("../pages/payment-plans/PaymentPlanDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "项目资金计划详情",
          activeNavigationPath: "/项目资金计划",
          requiredRoleKeys: navigationEntryRoleKeys("project_fund_plan")
        }
      },
      {
        path: "付款工作台",
        component: () => import("../pages/payments/PaymentWorkbenchPage.vue"),
        meta: { accessMode: "authenticated_any", title: "付款工作台" }
      },
      {
        path: "付款工作台/新建",
        redirect: (to) => ({ path: "/付款工作台", query: to.query })
      },
      {
        path: "更正中心",
        component: () => import("../pages/corrections/FinancialCorrectionEntryPage.vue"),
        meta: { accessMode: "role_scoped", requiredRoleKeys: ["finance_staff", "finance_accountant", "finance_director", "comprehensive_director", "contract_staff", "contract_director"], title: "统一财务更正" }
      },
      {
        path: "付款管理",
        component: () => import("../pages/payments/PaymentListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "付款台账" }
      },
      {
        path: "付款管理/新建",
        redirect: "/付款工作台"
      },
      {
        path: "付款管理/:paymentId",
        component: () => import("../pages/payments/PaymentDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "付款详情", activeNavigationPath: "/付款工作台" }
      },
      {
        path: "待补合同暂付款",
        component: () =>
          import("../pages/temporary-contract-advances/TemporaryContractAdvanceListPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "待补合同暂付款",
          requiredRoleKeys: navigationEntryRoleKeys("temporary_contract_advance")
        }
      },
      {
        path: "待补合同暂付款/:advanceId",
        component: () =>
          import("../pages/temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          title: "待补合同暂付款详情",
          activeNavigationPath: "/待补合同暂付款",
          requiredRoleKeys: navigationEntryRoleKeys("temporary_contract_advance")
        }
      },
      {
        path: "零星采购工作台",
        component: () =>
          import(
            "../pages/spot-procurement/SpotProcurementWorkbenchPage.vue"
          ),
        meta: { accessMode: "authenticated_any", title: "零星采购工作台" }
      },
      {
        path: "零星采购/:procurementId",
        component: () =>
          import("../pages/spot-procurement/SpotProcurementDetailPage.vue"),
        meta: { accessMode: "authenticated_any",
          title: "零星采购详情",
          activeNavigationPath: "/零星采购工作台"
        }
      },
      {
        path: "零星材料付款工作台",
        redirect: "/零星采购工作台?tab=payments"
      },
      {
        path: "零星材料付款/:paymentId",
        component: () =>
          import(
            "../pages/spot-procurement/SpotProcurementPaymentDetailPage.vue"
          ),
        meta: { accessMode: "authenticated_any",
          title: "零星材料付款详情",
          activeNavigationPath: "/零星采购工作台"
        }
      },
      {
        path: "收货确认工作台",
        redirect: "/零星采购工作台"
      },
      { path: "综合采购申请", component: () => import("../pages/general-procurement/GeneralProcurementWorkbenchPage.vue"), meta: { accessMode: "authenticated_any", title: "综合采购申请" } },
      { path: "综合采购申请/:procurementId", component: () => import("../pages/general-procurement/GeneralProcurementDetailPage.vue"), meta: { accessMode: "authenticated_any", title: "综合采购申请详情", activeNavigationPath: "/综合采购申请" } },
      {
        path: "费用与报销工作台",
        component: () => import("../pages/expense-claims/ExpenseClaimWorkbenchPage.vue"),
        meta: { accessMode: "authenticated_any", title: "费用与报销工作台" }
      },
      {
        path: "费用与报销工作台/新建",
        component: () => import("../pages/expense-claims/ExpenseClaimCreatePage.vue"),
        meta: { accessMode: "authenticated_any", title: "新建费用申请", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "费用与报销/合并登记实付",
        component: () => import("../pages/funds/ExpenseClaimBatchPaymentPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: ["finance_staff", "comprehensive_director"],
          title: "合并登记报销实付",
          activeNavigationPath: "/统一资金办理工作台"
        }
      },
      {
        path: "费用与报销/:claimId",
        component: () => import("../pages/expense-claims/ExpenseClaimDetailPage.vue"),
        meta: { accessMode: "authenticated_any", title: "费用与报销详情", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "费用与报销/:claimId/修改草稿",
        component: () => import("../pages/expense-claims/ExpenseClaimDetailPage.vue"),
        props: { actionPage: "edit-draft" },
        meta: { accessMode: "authenticated_any", title: "修改费用草稿", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "费用与报销/:claimId/办理审批",
        component: () => import("../pages/expense-claims/ExpenseClaimDetailPage.vue"),
        props: { actionPage: "review" },
        meta: { accessMode: "authenticated_any", title: "办理费用审批", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "费用与报销/:claimId/调整付款主体",
        component: () => import("../pages/expense-claims/ExpenseClaimDetailPage.vue"),
        props: { actionPage: "adjust-payment-subject" },
        meta: { accessMode: "authenticated_any", title: "调整实际付款主体", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "费用与报销/:claimId/登记付款",
        component: () => import("../pages/expense-claims/ExpenseClaimDetailPage.vue"),
        props: { actionPage: "record-payment" },
        meta: { accessMode: "authenticated_any", title: "登记实际付款", activeNavigationPath: "/费用与报销工作台" }
      },
      {
        path: "线下已付补录/新建",
        component: () => import("../pages/funds/OfflinePaidBackfillCreatePage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "补录线下已审批已付款单据",
          activeNavigationPath: "/费用与报销工作台"
        }
      },
      {
        path: "线下已付补录/:id/修改",
        component: () => import("../pages/funds/OfflinePaidBackfillCreatePage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: ["comprehensive_director", "finance_staff", "finance_director"],
          title: "修改线下已付补录单",
          activeNavigationPath: "/费用与报销工作台"
        }
      },
      {
        path: "线下已付补录/:id",
        component: () => import("../pages/funds/OfflinePaidBackfillDetailPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredRoleKeys: [
            "comprehensive_director",
            "finance_staff",
            "finance_accountant",
            "finance_director",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ],
          title: "线下已付补录详情",
          activeNavigationPath: "/费用与报销工作台"
        }
      },
      {
        path: "其他项目付款",
        redirect: "/费用与报销工作台?type=incidental_expense"
      },
      {
        path: "零星采购收货/:procurementId",
        redirect: "/零星采购工作台"
      },
      {
        path: "资料库",
        component: () => import("../pages/archives/ArchiveListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "资料库" }
      },
      {
        path: "审批中心",
        component: () => import("../pages/approval-center/ApprovalCenterPage.vue"),
        meta: { accessMode: "authenticated_any", title: "审批中心" }
      },
      {
        path: "审批单留存",
        component: () => import("../pages/approval-center/ApprovalDocumentsPage.vue"),
        meta: { accessMode: "authenticated_any", title: "审批单留存" }
      },
      {
        path: "委托台账",
        component: () => import("../pages/delegations/DelegationListPage.vue"),
        meta: { accessMode: "authenticated_any", title: "审批委托台账", activeNavigationPath: "/委托台账" }
      },
      {
        path: "审计日志",
        component: () => import("../pages/audit/AuditLogPage.vue"),
        meta: {
          accessMode: "role_scoped",
          requiredGlobalRoleKeys: navigationEntryRoleKeys("audit_logs"),
          title: "审计日志"
        }
      },
      {
        path: "我方公司主体",
        component: () => import("../pages/company-entities/CompanyEntityListPage.vue"),
        meta: { accessMode: "role_scoped",
          requiredGlobalRoleKeys: companyEntityReaderRoleKeys,
          title: "我方公司主体"
        }
      },
      {
        path: "员工管理",
        component: () => import("../pages/organization/EmployeeManagementPage.vue"),
        meta: { accessMode: "authenticated_any", title: "员工管理" }
      },
      {
        path: "组织权限",
        component: () => import("../pages/organization/OrganizationManagementPage.vue"),
        meta: { accessMode: "role_scoped", requiredGlobalRoleKeys: organizationAdminRoleKeys, title: "组织权限" }
      },
      {
        path: "系统配置",
        component: () => import("../pages/settings/SettingsPage.vue"),
        meta: { accessMode: "authenticated_any", title: "系统配置" }
      },
      { path: "contracts", redirect: "/合同工作台" },
      { path: "contracts/new", redirect: "/合同工作台/新建" },
      { path: "contract-takeovers", redirect: "/历史合同接管" },
      { path: "contracts/:contractId/workbench", redirect: contractWorkbenchRedirect },
      { path: "contracts/:contractId", redirect: contractDetailRedirect },
      { path: "contract-templates", redirect: "/合同模板库" },
      { path: "contract-business-scenarios", redirect: "/合同业务场景" },
      { path: "contract-templates/:templateId", redirect: templateRedirect },
      { path: "contract-layout-templates/:layoutTemplateId", redirect: layoutTemplateRedirect },
      { path: "standard-clauses", redirect: "/合同模板库/标准条款" },
      { path: "contract-number-rules", redirect: "/合同模板库/编号规则" },
      { path: "business-parties", redirect: "/合作单位档案" },
      { path: "business-parties/new", redirect: "/合作单位档案/新建" },
      { path: "business-parties/:partyId", redirect: businessPartyDetailRedirect },
      { path: "settlement-templates", redirect: "/结算模板库" },
      { path: "settlement-templates/new", redirect: "/结算模板工作台/新建" },
      { path: "settlement-templates/:templateId", redirect: settlementTemplateRedirect },
      { path: "settlements", redirect: "/结算工作台" },
      { path: "settlements/new", redirect: settlementNewRedirect },
      { path: "settlements/:settlementId", redirect: settlementRedirect },
      { path: "project-fund-plans", redirect: "/项目资金计划" },
      { path: "payments", redirect: "/付款管理" },
      { path: "payments/new", redirect: "/付款工作台" },
      { path: "payments/:paymentId", redirect: paymentRedirect },
      { path: "temporary-contract-advances", redirect: "/待补合同暂付款" },
      { path: "spot-procurements", redirect: "/零星采购工作台" },
      {
        path: "spot-procurements/:procurementId",
        redirect: spotProcurementRedirect
      },
      {
        path: "spot-procurement-payments",
        redirect: "/零星采购工作台?tab=payments"
      },
      {
        path: "spot-procurement-payments/:paymentId",
        redirect: spotProcurementPaymentRedirect
      },
      {
        path: "spot-procurement-receipts",
        redirect: "/零星采购工作台"
      },
      { path: "archives", redirect: "/资料库" },
      { path: "project-roster", redirect: "/项目花名册" },
      { path: "search", redirect: "/全局搜索" },
      { path: "approval-center", redirect: "/审批中心" },
      { path: "delegations", redirect: "/委托台账" },
      { path: "audit", redirect: "/审计日志" },
      { path: "organization", redirect: "/组织权限" },
      { path: "settings", redirect: "/系统配置" }
    ]
  }
];
