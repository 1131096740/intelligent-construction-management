import {
  batchPaymentApprovalNodes,
  paymentApprovalNodes,
  procurementApprovalNodes,
  SPOT_PAYMENT_APPROVAL_SIGNATURE_SLOTS
} from "./spot-procurement-approval-nodes";

describe("spot procurement payment approval nodes", () => {
  it("keeps the unified 5-step serial payment route and its signature slots in one contract", () => {
    expect(paymentApprovalNodes()).toEqual([
      { name: "项目经理审批", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "物资部主管审批", mode: "any", roleKeys: ["material_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "综合部主管审批", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "财务主管审批", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      {
        name: "董事长或总经理审批",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: "serial"
      }
    ]);
    expect(SPOT_PAYMENT_APPROVAL_SIGNATURE_SLOTS).toEqual([
      { key: "handler", label: "经办人" },
      { key: "project_manager", label: "项目经理" },
      { key: "material_director", label: "物资部主管" },
      { key: "comprehensive_director", label: "综合部主管" },
      { key: "finance_director", label: "财务部" },
      { key: "final_approver", label: "董事长/总经理" }
    ]);
  });

  it("keeps material_director and comprehensive_director in serial batch-payment duties with project_manager first", () => {
    const nodes = batchPaymentApprovalNodes();
    expect(nodes.map(node => node.roleKeys)).toEqual([
      ["project_manager"],
      ["material_director"],
      ["comprehensive_director"],
      ["finance_director"],
      ["chairman", "general_manager"]
    ]);
    expect(nodes.every(node => node.executionMode === "serial")).toBe(true);
    expect(nodes.every(node => node.protocolVersion === 1)).toBe(true);
  });

  it("returns a fresh frozen-node snapshot for each payment submission", () => {
    const first = paymentApprovalNodes();
    first[0].approvedRoleKeys = ["project_manager"];

    expect(paymentApprovalNodes()[0].approvedRoleKeys).toEqual([]);
  });
});

it("retains both procurement nodes in serial order with project_manager first", () => {
  expect(procurementApprovalNodes(["material_staff", "material_director"]).map(node => node.roleKeys)).toEqual([["project_manager"], ["material_director"]]);
});
