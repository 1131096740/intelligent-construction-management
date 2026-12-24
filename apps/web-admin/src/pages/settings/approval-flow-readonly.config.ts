import type { RoleKey } from "@jiangkong/shared-domain";

export type ApprovalFlowMode = "any" | "all";

export interface ApprovalFlowNode {
  name: string;
  mode: ApprovalFlowMode;
  roleKeys: RoleKey[];
  participantLabel?: string;
}

export interface ApprovalFlowRule {
  id: string;
  title: string;
  businessType: string;
  status: "readonly";
  mechanismLabel?: string;
  nodes: ApprovalFlowNode[];
  guardrails: string[];
}

export const roleLabels: Record<RoleKey, string> = {
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理",
  project_manager: "项目经理",
  contract_director: "合同部主管",
  contract_staff: "合同员",
  budget_director: "预算部主管",
  budget_staff: "预算员",
  finance_director: "财务主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  material_director: "物资部主管",
  material_staff: "物资员",
  engineering_department_member: "公司工程技术部成员",
  engineering_department_director: "公司工程技术部部长",
  engineering_director: "项目总工",
  engineering_foreman: "工长",
  engineering_tech: "技术负责人",
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  employee: "员工",
  super_admin: "系统管理员"
};

export const approvalFlowRules: ApprovalFlowRule[] = [
  {
    id: "contract_material_purchase",
    title: "新合同审批（材料采购）",
    businessType: "新合同",
    status: "readonly",
    nodes: [
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "物资部主管、项目经理及其他审批人按提交时的当时在岗人员处理",
      "合同审批通过后进入用章与归档链路",
      "董事长/总经理为任一人审批节点，任一角色通过即可进入下一阶段"
    ]
  },
  {
    id: "contract_equipment_rental",
    title: "新合同审批（机械租赁）",
    businessType: "新合同",
    status: "readonly",
    nodes: [
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "所有机械类合同统一由物资部主管审批",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_labor_subcontract",
    title: "新合同审批（劳务分包）",
    businessType: "新合同",
    status: "readonly",
    nodes: [
      { name: "所属项目总工", mode: "any", roleKeys: ["engineering_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "项目总工只从合同所属项目的启用成员中唯一确定",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_professional_subcontract",
    title: "新合同审批（专业分包）",
    businessType: "新合同",
    status: "readonly",
    nodes: [
      { name: "所属项目总工", mode: "any", roleKeys: ["engineering_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "项目总工只从合同所属项目的启用成员中唯一确定",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_generic_contract",
    title: "新合同审批（其他合同/直接付款合同）",
    businessType: "新合同",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "其他合同与直接付款合同经过综合部主管审批",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_change_major",
    title: "合同变更审批",
    businessType: "合同变更",
    status: "readonly",
    nodes: [
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "合同员或合同部主管作为合同经办人发起",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "项目经理只能处理冻结实例中的项目经理节点",
      "累计正向增项严格超过原始签约含税金额 10% 时必须新签合同",
      "预算部主管不是强制节点，董事长/总经理为任一人审批终审节点"
    ]
  },
  {
    id: "payment_material_mechanical",
    title: "合同付款审批（材料采购/机械租赁）",
    businessType: "付款",
    status: "readonly",
    nodes: [
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "材料采购与机械租赁合同付款由物资部主管替代综合部主管审批",
      "付款审批通过只进入已批待付，不代表实际付款",
      "董事长/总经理为任一人审批终审节点"
    ]
  },
  {
    id: "payment",
    title: "合同付款审批（劳务/专业分包/其他/直接付款合同）",
    businessType: "付款",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "付款申请可来自已签结算、合同预付款或合同约定付款",
      "付款审批通过只进入已批待付，不代表实际付款",
      "董事长/总经理为任一人审批终审节点"
    ]
  },
  {
    id: "general_procurement",
    title: "综合采购申请审批",
    businessType: "综合采购",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "任何启用角色均可为本人发起申请",
      "董事长/总经理为任一人审批终审，任一人审批通过即可",
      "审批通过后进入待采购阶段，可直接发起对公付款或员工垫付报销，流程结束后标记采购完成。"
    ]
  },
  {
    id: "general_procurement_payment",
    title: "综合采购付款审批",
    businessType: "综合采购",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "综合采购发起对公付款时保留副总经理审批节点",
      "有项目单据按所属项目确定项目经理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "spot_procurement",
    title: "零星材料采购申请审批",
    businessType: "零星材料采购",
    status: "readonly",
    mechanismLabel: "当前版本多人审批",
    nodes: [
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] }
    ],
    guardrails: [
      "由同项目物资员发起申请",
      "物资部主管、项目经理同时待办；每项职责分别办理，全部通过后仅生成一份付款草稿；缺岗待配置，不跳过"
    ]
  },
  {
    id: "spot_procurement_payment",
    title: "零星材料付款申请审批",
    businessType: "零星材料付款",
    status: "readonly",
    nodes: [
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "物资部主管为首级审批人，不经过副总经理",
      "董事长/总经理为任一人审批终审，审批通过后进入已批待付"
    ]
  },
  {
    id: "expense_claim_project",
    title: "费用报销/借款/零星费用审批（有项目）",
    businessType: "费用申请",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "适用于费用报销、借款、申请备用金和零星费用，不经过副总经理",
      "费用报销允许任何启用角色为本人发起；代办仍按原权限",
      "按单据所属项目确定项目经理，董事长/总经理任一人审批"
    ]
  },
  {
    id: "expense_claim_no_project",
    title: "费用报销/借款审批（无项目）",
    businessType: "费用申请",
    status: "readonly",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "事实证明人", mode: "any", roleKeys: ["employee"], participantLabel: "申请时选定的有效用户" },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "无项目费用由申请时选定的事实证明人复核，不经过副总经理",
      "事实证明人为选定的有效用户，不限定其必须具有员工岗位",
      "综合部主管节点保留，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "fund_execution_case",
    title: "银行流水认领审批",
    businessType: "资金执行",
    status: "readonly",
    mechanismLabel: "并签审批",
    nodes: [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "财务主管、董事长/总经理两方独立并签，不限签批顺序，全部通过后方可确认入账",
      "副总经理保留查看权，不参与银行流水认领审批",
      "董事长/总经理为任一人审批节点，任一人签批即可完成该职责"
    ]
  }
];

export function modeLabel(mode: ApprovalFlowMode): string {
  return mode === "all" ? "全员审批" : "任一人审批";
}

export function roleNames(roleKeys: RoleKey[]): string {
  return roleKeys.map((role) => roleLabels[role]).join("、");
}
