import type { RoleKey } from "@jiangkong/shared-domain";
import type { JgNavIconName } from "../../components/JgNavIcon.vue";
import type { JgResultStateAction } from "../../components/jg-result-state.config";
import { visibleBusinessTasks } from "../../app/business-navigation";
import {
  resolveRolePersona,
  visibleAdminNavigationItems,
  type AdminNavigationGroup,
  type RolePersonaId
} from "../../routes/navigation-menu";

export interface RoleHomeQuickAction {
  path: string;
  label: string;
  description: string;
  icon: JgNavIconName;
}

export interface RoleHomeProfile {
  persona: RolePersonaId;
  badge: string;
  title: string;
  subtitle: string;
  isOpsOnly: boolean;
  isDeputyExecutive: boolean;
  quickActions: RoleHomeQuickAction[];
}

export interface HomeLauncherTask {
  path: string;
  label: string;
  description: string;
}

export interface HomePendingEmptyState {
  title: string;
  description: string;
  actions: JgResultStateAction[];
}

const ACTION_CANDIDATES: Record<RolePersonaId, readonly RoleHomeQuickAction[]> = {
  executive: [
    {
      path: "/财务报表中心",
      label: "财务报表中心",
      description: "供应商对账、多项目经营对比与公司日常费用",
      icon: "flow"
    },
    {
      path: "/资金账户/内部银行总表",
      label: "内部银行总表",
      description: "集团资金实盘余额与各项目净头寸",
      icon: "fund"
    },
    {
      path: "/审批中心",
      label: "审批中心",
      description: "集中处理待你终审拍板的合同、变更与付款",
      icon: "approval"
    },
    {
      path: "/项目经营",
      label: "项目经营",
      description: "审阅各项目收支进度、风险与台账",
      icon: "project"
    }
  ],
  finance: [
    {
      path: "/统一资金办理工作台",
      label: "资金办理工作台",
      description: "集中办理已批待付、实付登记与凭证上传",
      icon: "payment"
    },
    {
      path: "/资金账户",
      label: "资金账户",
      description: "核对公司账户余额、公共现金与核对记录",
      icon: "fund"
    },
    {
      path: "/资金账户/内部银行总表",
      label: "内部银行总表",
      description: "总分一致核验与各项目存池结余",
      icon: "flow"
    },
    {
      path: "/付款管理",
      label: "合同付款台账",
      description: "按项目、审批状态与实付进度检索合同付款单",
      icon: "ledger"
    },
    {
      path: "/资金流水",
      label: "资金流水明细账",
      description: "对账收款、付款、互转与退款明细",
      icon: "flow"
    },
    {
      path: "/财务报表中心",
      label: "财务报表中心",
      description: "跨项目经营对比与公司日常费用总表",
      icon: "flow"
    }
  ],
  contract_budget: [
    {
      path: "/合同工作台",
      label: "合同工作台",
      description: "起草合同、跟踪审批用印与归档生效",
      icon: "contract"
    },
    {
      path: "/结算工作台",
      label: "结算工作台",
      description: "办理工程量核对、结算审批与归档",
      icon: "settlement"
    },
    {
      path: "/合同工作台/已签补录",
      label: "已签合同补录",
      description: "录入线下已签署主合同与补充协议",
      icon: "contract"
    },
    {
      path: "/历史合同接管",
      label: "历史合同接管",
      description: "核对历史合同期初已结、已付与扫描件",
      icon: "archive"
    },
    {
      path: "/合同模板库",
      label: "合同模板库",
      description: "查阅标准合同范本与编号规则",
      icon: "template"
    }
  ],
  project_site: [
    {
      path: "/项目经营",
      label: "项目经营",
      description: "查看负责项目经营状态与合同收支",
      icon: "project"
    },
    {
      path: "/项目资金计划",
      label: "项目资金计划",
      description: "按周期统筹提报项目资金计划",
      icon: "payment"
    },
    {
      path: "/费用与报销工作台",
      label: "费用与报销",
      description: "快捷发起现场报销、零星支出与暂支申请",
      icon: "expense"
    },
    {
      path: "/零星采购工作台",
      label: "零星材料采购",
      description: "申请材料采购、付款审批与补传发票",
      icon: "procurement"
    },
    {
      path: "/综合采购申请",
      label: "综合采购申请",
      description: "提交办公与设备类采购申请",
      icon: "procurement"
    },
    {
      path: "/审批中心",
      label: "我的审批",
      description: "查看待我审批或我发起的流程进度",
      icon: "approval"
    }
  ],
  material_admin: [
    {
      path: "/零星采购工作台",
      label: "零星材料采购",
      description: "发起材料采购、跟进审批与补传发票",
      icon: "procurement"
    },
    {
      path: "/综合采购申请",
      label: "综合采购申请",
      description: "统一受理办公与通用物资采购",
      icon: "procurement"
    },
    {
      path: "/费用与报销工作台",
      label: "费用与报销",
      description: "员工报销、日常费用与借款申请",
      icon: "expense"
    },
    {
      path: "/审批中心",
      label: "审批中心",
      description: "及时处理采购与报销待审批事项",
      icon: "approval"
    }
  ],
  employee: [
    {
      path: "/费用与报销工作台",
      label: "费用与报销",
      description: "发起报销、暂支备用金或查看办理进度",
      icon: "expense"
    },
    {
      path: "/零星采购工作台",
      label: "零星材料采购",
      description: "查看零星采购进度与申请记录",
      icon: "procurement"
    },
    {
      path: "/综合采购申请",
      label: "综合采购申请",
      description: "申请办公、设备等日常采购事项",
      icon: "procurement"
    },
    {
      path: "/审批中心",
      label: "我的审批",
      description: "追踪我发起的流程与待处理事项",
      icon: "approval"
    }
  ],
  system_admin: [
    {
      path: "/员工管理",
      label: "员工管理",
      description: "管理账号启用停用、岗位任命与入职审核",
      icon: "users"
    },
    {
      path: "/组织权限",
      label: "组织权限",
      description: "维护部门架构与岗位权限边界",
      icon: "users"
    },
    {
      path: "/审计日志",
      label: "审计日志",
      description: "检索登录、审批、文件下载与权限变更轨迹",
      icon: "audit"
    },
    {
      path: "/系统配置",
      label: "系统配置",
      description: "查看运行健康状态、安全策略与系统参数",
      icon: "settings"
    }
  ]
};

const ACCOUNTANT_ACTIONS: readonly RoleHomeQuickAction[] = [
  {
    path: "/资金账户",
    label: "资金账户（只读查账）",
    description: "查看账户余额核对、公共现金与来源记录",
    icon: "fund"
  },
  {
    path: "/资金账户/内部银行总表",
    label: "内部银行总表",
    description: "核验集团资金池与项目内部银行总分一致性",
    icon: "flow"
  },
  {
    path: "/资金流水",
    label: "资金流水明细账",
    description: "核对到账、付款、互转与退款对账记录",
    icon: "flow"
  },
  {
    path: "/财务报表中心",
    label: "财务报表中心",
    description: "汇总供应商对账与公司日常费用报表",
    icon: "flow"
  }
];

const EXECUTIVE_LAUNCHER_COPY: Record<string, { label?: string; description: string }> = {
  "/合同工作台": { label: "合同与用章", description: "审阅合同审批进度、签署状态与归档台账" },
  "/结算工作台": { label: "结算台账", description: "审阅工程结算核对、审批与归档情况" },
  "/费用与报销工作台": { label: "费用与报销", description: "审阅费用报销、无合同付款与暂支台账" },
  "/综合采购申请": { label: "综合采购", description: "审阅办公、设备等综合采购台账" },
  "/零星采购工作台": { label: "零星材料采购", description: "审阅零星材料采购审批与付款台账" },
  "/公司互转台账": { label: "公司资金互转", description: "审阅公司资金调剂、审批与往来归还" },
  "/清分工作台": { label: "施工企业扣款对账", description: "审阅施工企业扣款、分配与资金对账" },
  "/统一资金办理工作台": { label: "资金办理台账", description: "查看已批待付、实付执行与回单进度" },
  "/财务报表中心": {
    label: "财务报表中心",
    description: "供应商全局对账、多项目经营对比、各公司分账矩阵与公司日常费用总表"
  }
};

const PERSONA_COPY: Record<
  RolePersonaId,
  { badge: string; title: string; subtitle: string; isOpsOnly?: boolean }
> = {
  executive: {
    badge: "老板决策层",
    title: "经营决策驾驶舱",
    subtitle: "优先关注财务总表、资金实盘与待你终审拍板的事项。"
  },
  finance: {
    badge: "财务与资金",
    title: "财务与资金工作台",
    subtitle: "优先直达待付办理、账户核对、内部银行总表与流水对账。"
  },
  contract_budget: {
    badge: "合约预算层",
    title: "合约与结算工作台",
    subtitle: "聚焦合同起草、审批用印、归档生效与结算核对。"
  },
  project_site: {
    badge: "项目现场层",
    title: "项目现场工作台",
    subtitle: "快速处理本工地报销、采购申请与负责项目审批。"
  },
  material_admin: {
    badge: "材料综合层",
    title: "物资与综合协同",
    subtitle: "集中跟进零星材料采购、综合采购与费用报销。"
  },
  employee: {
    badge: "员工自助",
    title: "我的报销与采购",
    subtitle: "快捷发起费用报销、零星或综合采购，随时查看审批进度。"
  },
  system_admin: {
    badge: "技术运维",
    title: "平台运维控制台",
    subtitle: "技术管理员仅负责账号、权限矩阵、审计与系统配置，严格隔离业务审批与资金操作。",
    isOpsOnly: true
  }
};

export function normalizeHomeBusinessText(text: string): string {
  return text
    .replaceAll("三家公司分账矩阵", "各公司分账矩阵")
    .replaceAll("老板财务报表中心", "财务报表中心")
    .replaceAll("收货确认", "采购进度");
}

export function buildRoleHomeProfile(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = []
): RoleHomeProfile {
  const persona = resolveRolePersona(roleKeys, globalRoleKeys);
  const copy = PERSONA_COPY[persona];
  const visiblePaths = new Set(
    visibleAdminNavigationItems(roleKeys, globalRoleKeys).map((item) => item.path)
  );
  const allRoles = new Set<RoleKey>([...(roleKeys ?? []), ...globalRoleKeys]);

  let candidates: readonly RoleHomeQuickAction[] = ACTION_CANDIDATES[persona];
  let badge = copy.badge;
  let title = copy.title;
  let subtitle = copy.subtitle;
  let isDeputyExecutive = false;

  if (
    persona === "executive" &&
    allRoles.has("deputy_general_manager") &&
    !allRoles.has("chairman") &&
    !allRoles.has("general_manager")
  ) {
    isDeputyExecutive = true;
    badge = "分管领导层";
    title = "分管经营工作台";
    subtitle = "优先关注分管复核与审批推进、项目经营态势与财务资金总览。";
    candidates = ACTION_CANDIDATES.executive.map((item) =>
      item.path === "/审批中心"
        ? {
            ...item,
            description: "集中处理待你分管复核与审批推进的合同、变更与付款"
          }
        : item
    );
  } else if (
    persona === "finance" &&
    allRoles.has("finance_accountant") &&
    !allRoles.has("finance_director") &&
    !allRoles.has("finance_staff")
  ) {
    badge = "财务核算层";
    candidates = ACCOUNTANT_ACTIONS;
    subtitle = "当前为会计只读查账视图，优先直达资金账户核对、内部银行总表与流水明细。";
  } else if (persona === "finance" && allRoles.has("finance_director")) {
    badge = "财务管理层";
  } else if (
    persona === "finance" &&
    allRoles.has("finance_staff") &&
    !allRoles.has("finance_director")
  ) {
    badge = "财务出纳层";
    subtitle = "出纳优先办理已批待付、登记实付回单与核对资金账户余额。";
  } else if (
    persona === "material_admin" &&
    (allRoles.has("comprehensive_director") || allRoles.has("comprehensive_staff")) &&
    !allRoles.has("material_director") &&
    !allRoles.has("material_staff")
  ) {
    badge = "综合管理层";
    candidates = [
      ACTION_CANDIDATES.material_admin[2],
      ACTION_CANDIDATES.material_admin[1],
      ACTION_CANDIDATES.material_admin[3],
      {
        path: "/员工管理",
        label: "员工管理",
        description: "管理入职审核与员工在岗状态",
        icon: "users"
      }
    ];
  } else if (
    persona === "project_site" &&
    (allRoles.has("engineering_department_director") || allRoles.has("engineering_department_member")) &&
    !allRoles.has("project_manager") &&
    !allRoles.has("engineering_director") &&
    !allRoles.has("engineering_foreman") &&
    !allRoles.has("engineering_tech")
  ) {
    badge = "工程技术层";
  } else if (persona === "project_site" && !visiblePaths.has("/项目经营")) {
    subtitle = "快捷发起现场费用报销、零星或综合采购申请，并跟踪我的审批进度。";
  }

  return {
    persona,
    badge,
    title,
    subtitle,
    isOpsOnly: Boolean(copy.isOpsOnly),
    isDeputyExecutive,
    quickActions: candidates.filter((item) => visiblePaths.has(item.path)).slice(0, 4)
  };
}

export function buildHomeLauncherTasks(
  groups: readonly AdminNavigationGroup[],
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = [],
  excludePaths: readonly string[] = []
): HomeLauncherTask[] {
  const persona = resolveRolePersona(roleKeys, globalRoleKeys);
  const excluded = new Set(excludePaths);
  const raw = visibleBusinessTasks(groups, roleKeys, globalRoleKeys);

  return raw
    .filter((task) => !excluded.has(task.path))
    .map((task) => {
      const execOverride = persona === "executive" ? EXECUTIVE_LAUNCHER_COPY[task.path] : undefined;
      return {
        path: task.path,
        label: normalizeHomeBusinessText(execOverride?.label ?? task.label),
        description: normalizeHomeBusinessText(execOverride?.description ?? task.description)
      };
    });
}

export function buildHomePendingEmptyState(
  profile: RoleHomeProfile,
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = []
): HomePendingEmptyState {
  const visiblePaths = new Set(
    visibleAdminNavigationItems(roleKeys, globalRoleKeys).map((item) => item.path)
  );
  const allRoles = new Set<RoleKey>([...(roleKeys ?? []), ...globalRoleKeys]);
  const isReadonlyAccountant =
    profile.persona === "finance" &&
    allRoles.has("finance_accountant") &&
    !allRoles.has("finance_director") &&
    !allRoles.has("finance_staff");

  if (profile.persona === "executive" || isReadonlyAccountant) {
    const actions: JgResultStateAction[] = [];
    if (visiblePaths.has("/审批中心")) {
      actions.push({ label: "查看审批中心", to: "/审批中心" });
    }
    if (visiblePaths.has("/财务报表中心")) {
      actions.push({ label: "财务报表中心", to: "/财务报表中心" });
    }
    return {
      title: "当前没有待你处理的事项",
      description:
        profile.persona === "executive"
          ? "所有待审批事项均已处理完毕，可前往审批中心查阅记录或查看财务报表中心。"
          : "当前无待你处理的事项，可前往资金账户或财务报表中心查账核对。",
      actions
    };
  }

  const actions: JgResultStateAction[] = [];
  if (visiblePaths.has("/费用与报销工作台")) {
    actions.push({ label: "发起报销", to: "/费用与报销工作台/新建", primary: true });
  }
  if (visiblePaths.has("/综合采购申请")) {
    actions.push({
      label: "发起综合采购",
      to: "/综合采购申请",
      primary: actions.length === 0
    });
  }
  if (!actions.length && visiblePaths.has("/审批中心")) {
    actions.push({ label: "查看审批中心", to: "/审批中心" });
  }

  return {
    title: "当前没有待你处理的事项",
    description: actions.length
      ? "待办已清空，你可以直接发起新业务申请，或切换上方标签查看进行中事项。"
      : "当前暂无待处理事项，可切换上方标签查看其他事项。",
    actions
  };
}
