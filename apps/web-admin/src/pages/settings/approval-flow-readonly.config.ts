import { ROLE_LABELS, type RoleKey } from "@jiangkong/shared-domain";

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
  ...ROLE_LABELS
};

export const approvalFlowRules: ApprovalFlowRule[] = [
  {
    id: "contract_material_purchase",
    title: "新合同审批（材料采购）",
    businessType: "新合同",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "挂项目业务一律由项目经理第 1 棒先审，依次经物资部主管、合同部主管、财务主管、副总经理串行审批",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "合同审批通过后进入用章与归档链路",
      "董事长/总经理为任一人审批节点，任一角色通过即可进入下一阶段"
    ]
  },
  {
    id: "contract_equipment_rental",
    title: "新合同审批（机械租赁）",
    businessType: "新合同",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，所有机械类合同随后由物资部主管、合同部主管、财务主管、副总经理依次串行审批",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_labor_subcontract",
    title: "新合同审批（劳务分包）",
    businessType: "新合同",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "所属技术总工", mode: "any", roleKeys: ["engineering_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，随后依次经所属技术总工、合同部主管、财务主管、副总经理串行审批",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "技术总工只从合同所属项目的启用成员中唯一确定",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_professional_subcontract",
    title: "新合同审批（专业分包）",
    businessType: "新合同",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "所属技术总工", mode: "any", roleKeys: ["engineering_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，随后依次经所属技术总工、合同部主管、财务主管、副总经理串行审批",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "技术总工只从合同所属项目的启用成员中唯一确定",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_generic_contract",
    title: "新合同审批（其他合同/直接付款合同）",
    businessType: "新合同",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，其他合同与直接付款合同随后依次经综合部主管、合同部主管、财务主管、副总经理串行审批",
      "发起人兼任审批岗位时保留节点，须本人逐节点审批并签名",
      "审批人按提交时的当时在岗人员处理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "contract_change_major",
    title: "合同变更审批",
    businessType: "合同变更",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "合同员或合同部主管作为合同经办人发起，项目经理第 1 棒先审后依次串行推进",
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
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，先合同部主管后财务主管依次串行审批；材料采购与机械租赁合同由物资部主管审批",
      "付款审批通过只进入已批待付，不代表实际付款",
      "董事长/总经理为任一人审批终审节点"
    ]
  },
  {
    id: "payment",
    title: "合同付款审批（劳务/专业分包/其他/直接付款合同）",
    businessType: "付款",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "项目经理第 1 棒先审，先合同部主管后财务主管依次串行审批",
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
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] }
    ],
    guardrails: [
      "任何启用角色均可为本人发起申请",
      "项目级综合采购由项目经理第 1 棒先审、通过后推送综合部主管依次串行审批；公司日常综合采购不经项目经理，直接由综合部主管审批",
      "审批通过后进入待采购阶段，可直接发起对公付款或员工垫付报销，流程结束后标记采购完成。"
    ]
  },
  {
    id: "general_procurement_payment",
    title: "综合采购付款审批",
    businessType: "综合采购",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "综合采购发起对公付款时保留副总经理审批节点，依次串行审批",
      "有项目单据由项目经理第 1 棒先审，公司日常单据跳过项目经理，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "spot_procurement",
    title: "零星材料采购申请审批",
    businessType: "零星材料采购",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] }
    ],
    guardrails: [
      "由同项目物资员发起申请",
      "项目经理第 1 棒先审，通过后再推送物资部主管依次串行审批；全部通过后仅生成一份付款草稿；缺岗待配置，不跳过"
    ]
  },
  {
    id: "spot_procurement_payment",
    title: "零星材料付款申请审批",
    businessType: "零星材料付款",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "5 岗依次串行审批，项目经理为第 1 棒审批人，不经过副总经理",
      "依次经项目经理、物资部主管、综合部主管、财务主管审批，董事长/总经理为任一人审批终审，通过后进入已批待付"
    ]
  },
  {
    id: "expense_claim_project",
    title: "费用报销/借款/零星费用审批（有项目）",
    businessType: "费用申请",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "适用于费用报销、借款、申请备用金和零星费用，不经过副总经理",
      "费用报销允许任何启用角色为本人发起；代办仍按原权限",
      "项目经理第 1 棒先审，依次经综合部主管、财务主管串行审批，董事长/总经理任一人终审"
    ]
  },
  {
    id: "expense_claim_no_project",
    title: "费用报销/借款审批（无项目）",
    businessType: "费用申请",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "适用于公司日常等无项目费用报销、借款与备用金，不经过项目经理与副总经理",
      "依次经综合部主管、财务主管串行审批，董事长/总经理为任一人审批终审"
    ]
  },
  {
    id: "fund_execution_case",
    title: "银行流水认领审批",
    businessType: "资金执行",
    status: "readonly",
    mechanismLabel: "串行审批",
    nodes: [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ],
    guardrails: [
      "财务主管初审通过后再推送董事长/总经理终审，全部通过后方可确认入账（在途历史并签单按原冻结流程办结）",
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
