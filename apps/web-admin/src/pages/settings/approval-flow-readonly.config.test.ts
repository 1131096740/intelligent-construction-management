import { describe, expect, it } from "vitest";
import { approvalFlowRules, modeLabel, roleNames } from "./approval-flow-readonly.config";

describe("approval flow readonly configuration", () => {
  it("lists current contract, payment, procurement, expense, and fund execution approval flows without obsolete settlement approvals", () => {
    expect(approvalFlowRules.map((rule) => rule.id)).toEqual([
      "contract_material_purchase",
      "contract_equipment_rental",
      "contract_labor_subcontract",
      "contract_professional_subcontract",
      "contract_generic_contract",
      "contract_change_major",
      "payment_material_mechanical",
      "payment",
      "general_procurement",
      "general_procurement_payment",
      "spot_procurement",
      "spot_procurement_payment",
      "expense_claim_project",
      "expense_claim_no_project",
      "fund_execution_case"
    ]);
  });

  it("keeps chairman and general manager as OR-sign nodes for contract and payment", () => {
    const contractRules = approvalFlowRules.filter((rule) => rule.id.startsWith("contract_") && rule.businessType === "新合同");
    const paymentRules = approvalFlowRules.filter((rule) => rule.businessType === "付款");

    expect(contractRules).toHaveLength(5);
    expect(paymentRules).toHaveLength(2);
    for (const rule of [...contractRules, ...paymentRules]) {
      expect(rule.nodes.at(-1)).toMatchObject({
        mode: "any",
        roleKeys: ["chairman", "general_manager"]
      });
    }
  });

  it("shows the five confirmed new-contract routes without mixing their specialist nodes", () => {
    const routes = Object.fromEntries(
      approvalFlowRules
        .filter((rule) => rule.businessType === "新合同")
        .map((rule) => [rule.id, rule.nodes.map((node) => node.roleKeys)])
    );

    expect(routes).toEqual({
      contract_material_purchase: [
        ["material_director"], ["contract_director"], ["project_manager"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_equipment_rental: [
        ["material_director"], ["contract_director"], ["project_manager"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_labor_subcontract: [
        ["engineering_director"], ["contract_director"], ["project_manager"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_professional_subcontract: [
        ["engineering_director"], ["contract_director"], ["project_manager"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_generic_contract: [
        ["comprehensive_director"], ["contract_director"], ["project_manager"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ]
    });
    expect(JSON.stringify(routes.contract_generic_contract)).toContain("comprehensive_director");
    expect(JSON.stringify(Object.values(routes).slice(0, 4))).not.toContain("comprehensive_director");
  });

  it("distinguishes material/mechanical contract payments from other contract payments", () => {
    const materialPayment = approvalFlowRules.find((rule) => rule.id === "payment_material_mechanical");
    const payment = approvalFlowRules.find((rule) => rule.id === "payment");

    expect(materialPayment?.nodes.map((node) => node.roleKeys)).toEqual([
      ["material_director"],
      ["project_manager"],
      ["finance_director"],
      ["contract_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(payment?.nodes.map((node) => node.roleKeys)).toEqual([
      ["comprehensive_director"],
      ["project_manager"],
      ["finance_director"],
      ["contract_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
  });

  it("keeps the director node for their own contract change initiation", () => {
    const change = approvalFlowRules.find((rule) => rule.id === "contract_change_major");

    expect(change?.nodes.map((node) => node.roleKeys)).toEqual([
      ["contract_director"],
      ["project_manager"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(change?.title).toBe("合同变更审批");
    expect(change?.guardrails).toContain("发起人兼任审批岗位时保留节点，须本人逐节点审批并签名");
    expect(JSON.stringify(change)).not.toContain("budget_director");
  });

  it("distinguishes procurement, spot payment, expense, and fund execution routes with updated deputy GM scope", () => {
    const roles = (id: string) => approvalFlowRules.find((rule) => rule.id === id)?.nodes.map((node) => node.roleKeys);
    expect(roles("general_procurement")).toEqual([
      ["comprehensive_director"], ["project_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("general_procurement_payment")).toEqual([
      ["comprehensive_director"], ["project_manager"], ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("spot_procurement")).toEqual([["material_director"], ["project_manager"]]);
    expect(roles("spot_procurement_payment")).toEqual([
      ["material_director"], ["project_manager"], ["finance_director"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_project")).toEqual([
      ["comprehensive_director"], ["project_manager"], ["finance_director"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_no_project")).toEqual([
      ["comprehensive_director"], ["employee"], ["finance_director"], ["chairman", "general_manager"]
    ]);
    const fundExecution = approvalFlowRules.find((rule) => rule.id === "fund_execution_case");
    expect(fundExecution?.mechanismLabel).toBe("并签审批");
    expect(fundExecution?.nodes.map((node) => node.roleKeys)).toEqual([
      ["finance_director"], ["chairman", "general_manager"]
    ]);
  });

  it("labels countersign and OR-sign nodes for operators", () => {
    expect(modeLabel("all")).toBe("全员审批");
    expect(modeLabel("any")).toBe("任一人审批");
    expect(roleNames(["contract_director", "budget_director"])).toBe("合同部主管、预算部主管");
    expect(roleNames(["deputy_general_manager"])).toBe("副总经理");
    expect(roleNames(["engineering_tech"])).toBe("技术负责人");
  });
});
