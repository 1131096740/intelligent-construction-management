import type { RoleKey } from "@jiangkong/shared-domain";
import {
  resolveRolePersona,
  type AdminNavigationGroup,
  type RolePersonaId
} from "../routes/navigation-menu";

const tasks = [
  { path: "/零星采购工作台", label: "零星材料采购", description: "申请材料、发起付款审批与补传发票" },
  { path: "/费用与报销工作台", label: "费用与报销", description: "员工报销、无合同直接付款与暂支备用金" },
  { path: "/综合采购申请", label: "综合采购", description: "办公、设备等采购申请" },
  { path: "/合同工作台", label: "合同与用章", description: "起草、审批、签署与归档" },
  { path: "/结算工作台", label: "办理结算", description: "核对工程量、金额和依据" },
  { path: "/财务报表中心", label: "财务报表中心", description: "供应商全局对账、多项目经营对比、三家公司分账矩阵与公司日常费用总表" },
  { path: "/资金账户/内部银行总表", label: "内部银行总表", description: "核对集团物理资金实盘余额与各项目存池结余/占用净头寸" },
  { path: "/资金账户", label: "资金账户", description: "核对公司登记余额与公共现金、查看来源和核对记录" },
  { path: "/借款总台账", label: "借款总台账", description: "统一汇总对外出借、员工暂支、外部垫资借入与公司内部互转借款" },
  { path: "/统一资金办理工作台", label: "办理付款", description: "登记实付、凭证与核对" },
  { path: "/资金流水", label: "资金流水", description: "按项目/公司/日期/类型查看到账、付款、转入、转出、退款与余额" },
  { path: "/公司互转台账", label: "公司资金互转", description: "申请调剂、领导审批、到账核对与往来归还" },
  { path: "/项目经营", label: "项目经营", description: "查看项目账、资金和接管状态" },
  { path: "/历史费用核实入账", label: "历史费用核实入账", description: "批量登记历史无合同费用，逐行核实后入账" },
  { path: "/清分工作台", label: "施工企业扣款对账", description: "核对资金、分配与差异" }
] as const;

const PERSONA_TASK_PRIORITY: Record<RolePersonaId, readonly string[]> = {
  executive: [
    "/财务报表中心",
    "/资金账户/内部银行总表",
    "/项目经营",
    "/借款总台账",
    "/资金流水",
    "/合同工作台",
    "/结算工作台",
    "/公司互转台账",
    "/清分工作台",
    "/费用与报销工作台",
    "/综合采购申请",
    "/零星采购工作台"
  ],
  finance: [
    "/统一资金办理工作台",
    "/资金账户",
    "/资金账户/内部银行总表",
    "/财务报表中心",
    "/资金流水",
    "/借款总台账",
    "/公司互转台账",
    "/清分工作台",
    "/历史费用核实入账",
    "/项目经营",
    "/合同工作台",
    "/结算工作台"
  ],
  contract_budget: [
    "/合同工作台",
    "/结算工作台",
    "/项目经营",
    "/公司互转台账",
    "/费用与报销工作台",
    "/综合采购申请",
    "/零星采购工作台"
  ],
  project_site: [
    "/项目经营",
    "/费用与报销工作台",
    "/零星采购工作台",
    "/综合采购申请",
    "/合同工作台",
    "/结算工作台"
  ],
  material_admin: [
    "/零星采购工作台",
    "/综合采购申请",
    "/费用与报销工作台",
    "/项目经营",
    "/资金账户",
    "/合同工作台",
    "/结算工作台"
  ],
  employee: [
    "/费用与报销工作台",
    "/零星采购工作台",
    "/综合采购申请"
  ],
  system_admin: []
};

export function resolveBreadcrumbGroupLabel(options: {
  visibleGroups: readonly AdminNavigationGroup[];
  allGroups: readonly AdminNavigationGroup[];
  activePath: string;
  explicitNavigationPath?: string;
  routePath: string;
}): string {
  const matchInGroups = (groups: readonly AdminNavigationGroup[], targetPath: string): string => {
    if (!targetPath) return "";
    const exact = groups.find((group) => group.items.some((item) => item.path === targetPath));
    if (exact) return exact.label;
    let bestGroupLabel = "";
    let bestLength = -1;
    for (const group of groups) {
      for (const item of group.items) {
        if (targetPath.startsWith(`${item.path}/`) && item.path.length > bestLength) {
          bestGroupLabel = group.label;
          bestLength = item.path.length;
        }
      }
    }
    return bestGroupLabel;
  };

  return (
    matchInGroups(options.visibleGroups, options.activePath) ||
    matchInGroups(options.allGroups, options.explicitNavigationPath ?? "") ||
    matchInGroups(options.allGroups, options.activePath) ||
    matchInGroups(options.allGroups, options.routePath)
  );
}

// Reuse the formal route visibility contract; shortcuts never grant capabilities.
export function visibleBusinessTasks(
  groups: readonly AdminNavigationGroup[],
  roleKeys?: readonly RoleKey[],
  globalRoleKeys: readonly RoleKey[] = []
) {
  const paths = new Set(groups.flatMap((group) => group.items.map((item) => item.path)));
  const visible = tasks.filter((task) => paths.has(task.path));
  if (!roleKeys) return visible;
  const persona = resolveRolePersona(roleKeys, globalRoleKeys);
  const priority = PERSONA_TASK_PRIORITY[persona];
  const rank = (path: string) => {
    const idx = priority.indexOf(path);
    return idx >= 0 ? idx : priority.length;
  };
  return [...visible].sort((left, right) => rank(left.path) - rank(right.path));
}
