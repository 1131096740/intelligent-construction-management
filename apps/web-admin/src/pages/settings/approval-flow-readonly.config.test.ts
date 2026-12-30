import { describe, expect, it } from "vitest";
import { approvalFlowRules, modeLabel, roleNames } from "./approval-flow-readonly.config";

describe("approval flow readonly configuration", () => {
  it("lists current contract, payment, procurement, and expense approval flows without obsolete settlement approvals", () => {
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
      "expense_claim_no_project"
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

  it("shows the five confirmed new-contract routes serially with project_manager first and without mixing specialist nodes", () => {
    const routes = Object.fromEntries(
      approvalFlowRules
        .filter((rule) => rule.businessType === "新合同")
        .map((rule) => [rule.id, rule.nodes.map((node) => node.roleKeys)])
    );

    expect(routes).toEqual({
      contract_material_purchase: [
        ["project_manager"], ["material_director"], ["contract_director"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_equipment_rental: [
        ["project_manager"], ["material_director"], ["contract_director"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_labor_subcontract: [
        ["project_manager"], ["engineering_director"], ["contract_director"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_professional_subcontract: [
        ["project_manager"], ["engineering_director"], ["contract_director"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ],
      contract_generic_contract: [
        ["project_manager"], ["comprehensive_director"], ["contract_director"],
        ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
      ]
    });
    expect(JSON.stringify(routes.contract_generic_contract)).toContain("comprehensive_director");
    expect(JSON.stringify(Object.values(routes).slice(0, 4))).not.toContain("comprehensive_director");

    for (const ruleId of ["contract_labor_subcontract", "contract_professional_subcontract"] as const) {
      const rule = approvalFlowRules.find((item) => item.id === ruleId);
      expect(rule?.nodes[1]).toEqual({
        name: "项目技术总工",
        mode: "any",
        roleKeys: ["engineering_director"]
      });
      expect(rule?.guardrails.join(" ")).toContain("若该项目暂未配置启用中的项目技术总工，提交时自动跳过本环节直接流转合同部主管，后续配置启用后新提交合同自动恢复必审");
      expect(JSON.stringify(rule)).not.toContain("所属技术总工");
    }
  });

  it("distinguishes material/mechanical contract payments from other contract payments with project_manager first and contract before finance", () => {
    const materialPayment = approvalFlowRules.find((rule) => rule.id === "payment_material_mechanical");
    const payment = approvalFlowRules.find((rule) => rule.id === "payment");

    expect(materialPayment?.nodes.map((node) => node.roleKeys)).toEqual([
      ["project_manager"],
      ["material_director"],
      ["contract_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(payment?.nodes.map((node) => node.roleKeys)).toEqual([
      ["project_manager"],
      ["comprehensive_director"],
      ["contract_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
  });

  it("keeps project_manager first and retains the director node for contract change initiation", () => {
    const change = approvalFlowRules.find((rule) => rule.id === "contract_change_major");

    expect(change?.nodes.map((node) => node.roleKeys)).toEqual([
      ["project_manager"],
      ["contract_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
    expect(change?.title).toBe("合同变更审批");
    expect(change?.guardrails).toContain("发起人兼任审批岗位时保留节点，须本人逐节点审批并签名");
    expect(JSON.stringify(change)).not.toContain("budget_director");
  });

  it("distinguishes serial procurement, 5-node spot payment, and expense routes with project_manager first", () => {
    const roles = (id: string) => approvalFlowRules.find((rule) => rule.id === id)?.nodes.map((node) => node.roleKeys);
    expect(roles("general_procurement")).toEqual([
      ["project_manager"], ["comprehensive_director"]
    ]);
    expect(roles("general_procurement_payment")).toEqual([
      ["project_manager"], ["comprehensive_director"], ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("spot_procurement")).toEqual([["project_manager"], ["material_director"]]);
    expect(roles("spot_procurement_payment")).toEqual([
      ["project_manager"], ["material_director"], ["comprehensive_director"], ["finance_director"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_project")).toEqual([
      ["project_manager"], ["comprehensive_director"], ["finance_director"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_no_project")).toEqual([
      ["comprehensive_director"], ["finance_director"], ["chairman", "general_manager"]
    ]);
  });

  it("labels countersign and OR-sign nodes for operators", () => {
    expect(modeLabel("all")).toBe("全员审批");
    expect(modeLabel("any")).toBe("任一人审批");
    expect(roleNames(["contract_director", "budget_director"])).toBe("合同部主管、预算部主管");
    expect(roleNames(["deputy_general_manager"])).toBe("副总经理");
    expect(roleNames(["engineering_foreman"])).toBe("施工员");
    expect(roleNames(["engineering_director"])).toBe("项目技术总工");
  });
});
