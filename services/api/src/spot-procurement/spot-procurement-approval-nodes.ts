import type { RoleKey } from "@jiangkong/shared-domain";

export interface SpotProcurementApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  protocolVersion?: 1;
  executionMode?: "parallel" | "serial";
}

export const SPOT_PAYMENT_APPROVAL_SIGNATURE_SLOTS = [
  { key: "handler", label: "经办人" },
  { key: "project_manager", label: "项目经理" },
  { key: "material_director", label: "物资部主管" },
  { key: "comprehensive_director", label: "综合部主管" },
  { key: "finance_director", label: "财务部" },
  { key: "final_approver", label: "董事长/总经理" }
] as const;

export function procurementApprovalNodes(
  _applicantRoleKeys: readonly string[]
): SpotProcurementApprovalNode[] {
  void _applicantRoleKeys;
  const nodes: SpotProcurementApprovalNode[] = [
    {
      name: "项目经理审批",
      mode: "any",
      roleKeys: ["project_manager"]
    },
    {
      name: "物资部主管审批",
      mode: "any",
      roleKeys: ["material_director"]
    }
  ];
  return nodes.map(node => ({ ...node, approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }));
}

/**
 * 零采付款统一 5 岗串联路线（项目经理第 1 棒）：
 * 项目经理 → 物资部主管 → 综合部主管 → 财务主管 → 董事长/总经理（OR 签）；
 * 仅作用于新建实例，历史在途并联/老串联实例继续按各自冻结的 frozenNodes 办理。
 */
export function batchPaymentApprovalNodes(): SpotProcurementApprovalNode[] {
  const nodes: SpotProcurementApprovalNode[] = [
    { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"] },
    { name: "物资部主管审批", mode: "any", roleKeys: ["material_director"] },
    { name: "综合部主管审批", mode: "any", roleKeys: ["comprehensive_director"] },
    { name: "财务主管审批", mode: "any", roleKeys: ["finance_director"] },
    { name: "董事长或总经理审批", mode: "any", roleKeys: ["chairman", "general_manager"] }
  ];
  return nodes.map(node => ({ ...node, approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }));
}

export function paymentApprovalNodes(): SpotProcurementApprovalNode[] {
  return batchPaymentApprovalNodes();
}
