import {
  hasNavigationEntryAccess,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";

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
      { label: "已签合同补录", path: "/合同工作台/已签补录", access: "signed_contract_record", lowFrequency: true },
      { label: "历史合同接管", path: "/历史合同接管", access: "historical_contract_takeover", lowFrequency: true },
      { label: "合同台账", path: "/合同台账", access: "ledger_contract", lowFrequency: true },
      { label: "结算台账", path: "/结算台账", access: "ledger_settlement", lowFrequency: true }
    ]
  },
  {
    label: "资金与财务",
    items: [
      { label: "财务报表中心", path: "/财务报表中心", access: "loan_ledger" },
      { label: "内部银行总表", path: "/资金账户/内部银行总表", access: "loan_ledger" },
      { label: "资金办理工作台", path: "/统一资金办理工作台", access: "fund_handling_workbench" },
      { label: "资金账户", path: "/资金账户", access: "fund_account" },
      { label: "付款台账", path: "/付款管理", access: "ledger_payment" },
      { label: "付款工作台", path: "/付款工作台", access: "payment_workbench" },
      { label: "项目资金计划", path: "/项目资金计划", access: "project_fund_plan" },
      { label: "统一借款总台账", path: "/借款总台账", access: "loan_ledger" },
      { label: "资金流水明细账", path: "/资金流水", access: "fund_flow", lowFrequency: true },
      { label: "公司互转台账", path: "/公司互转台账", access: "company_transfer_ledger", lowFrequency: true },
      { label: "待补合同暂付款", path: "/待补合同暂付款", access: "temporary_contract_advance", lowFrequency: true },
      { label: "施工企业扣款对账", path: "/清分工作台", access: "clearing_workbench", lowFrequency: true },
      { label: "收尾与质保预留金", path: "/必要费用准备", access: "necessary_expense_reserve", lowFrequency: true },
      { label: "争议冻结资金", path: "/一般争议资金", access: "project_fund_dispute", lowFrequency: true },
      { label: "统一财务更正", path: "/更正中心", access: "correction_center", lowFrequency: true },
      { label: "银行流水认领", path: "/资金执行案件", access: "fund_execution_cases", lowFrequency: true },
      { label: "老项目旧欠抵扣台账", path: "/合同管理/老项目旧欠抵扣", access: "contract_legacy_debt_offset", lowFrequency: true },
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
      { label: "费用与报销工作台", path: "/费用与报销工作台", access: "expense_claim_workbench" },
      { label: "综合采购申请", path: "/综合采购申请", access: "general_procurement_request" },
      { label: "零星材料采购", path: "/零星采购工作台", access: "spot_procurement_workbench" },
      {
        label: "建材进销存",
        path: "#external/jxc-sso",
        access: "jxc_integration",
        externalAction: "jxc_sso"
      },
      { label: "历史经营接管", path: "/历史经营接管", access: "historical_operating_takeover", lowFrequency: true }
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
