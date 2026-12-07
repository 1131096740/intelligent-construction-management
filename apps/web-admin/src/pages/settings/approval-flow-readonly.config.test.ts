import { describe, expect, it } from "vitest";
import { approvalFlowRules, modeLabel, roleNames } from "./approval-flow-readonly.config";

describe("approval flow readonly configuration", () => {
  it("lists core contract, settlement, and payment approval flows", () => {
    expect(approvalFlowRules.map((rule) => rule.id)).toEqual([
      "contract_material_purchase",
      "contract_equipment_rental",
      "contract_labor_subcontract",
      "contract_professional_subcontract",
      "contract_generic_contract",
      "contract_change_major",
      "settlement_material_mechanical",
      "settlement_labor_professional",
      "payment",
      "general_procurement",
      "spot_procurement",
      "spot_procurement_payment",
      "expense_claim_project",
      "expense_claim_no_project",
      "fund_execution_case"
    ]);
  });

  it("keeps chairman and general manager as OR-sign nodes for contract and payment", () => {
    const contractRules = approvalFlowRules.filter((rule) => rule.id.startsWith("contract_") && rule.businessType === "新合同");
    const paymentFinal = approvalFlowRules.find((rule) => rule.id === "payment")?.nodes.at(-1);

    expect(contractRules).toHaveLength(5);
    for (const rule of contractRules) {
      expect(rule.nodes.at(-1)).toMatchObject({
        mode: "any",
        roleKeys: ["chairman", "general_manager"]
      });
    }
    expect(paymentFinal).toMatchObject({
      mode: "any",
      roleKeys: ["chairman", "general_manager"]
    });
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

  it("keeps settlement approval away from chairman and general manager", () => {
    const settlementRoleKeys = approvalFlowRules
      .filter((rule) => rule.businessType === "结算")
      .flatMap((rule) => rule.nodes.flatMap((node) => node.roleKeys));

    expect(settlementRoleKeys).not.toContain("chairman");
    expect(settlementRoleKeys).not.toContain("general_manager");
    expect(settlementRoleKeys).not.toContain("deputy_general_manager");
  });

  it("keeps contract director as the sole cost-control checkpoint for settlements", () => {
    const settlementRules = approvalFlowRules.filter((rule) => rule.businessType === "结算");

    for (const rule of settlementRules) {
      expect(rule.nodes).toEqual(
        expect.arrayContaining([
          { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] }
        ])
      );
      expect(rule.nodes.flatMap((node) => node.roleKeys)).not.toContain("budget_director");
    }
  });

  it("shows the two governed settlement routes without the company engineering director", () => {
    const material = approvalFlowRules.find((rule) => rule.id === "settlement_material_mechanical");
    const labor = approvalFlowRules.find((rule) => rule.id === "settlement_labor_professional");

    expect(material?.nodes.map((node) => node.roleKeys)).toEqual([
      ["material_staff"], ["material_director"], ["contract_director"],
      ["project_manager"], ["finance_director"]
    ]);
    expect(labor?.nodes.map((node) => node.roleKeys)).toEqual([
      ["engineering_foreman", "engineering_tech"], ["engineering_director"],
      ["contract_director"], ["project_manager"], ["finance_director"]
    ]);
    expect(JSON.stringify(labor)).not.toContain("engineering_department_director");
    expect(JSON.stringify([material, labor])).not.toContain("budget_director");
    expect(material?.guardrails).toContain("过程结算与最终结算使用完全相同的审批路线");
    expect(labor?.guardrails).toContain("过程结算与最终结算使用完全相同的审批路线");
  });

  it("shows the confirmed ordinary payment approval route", () => {
    const payment = approvalFlowRules.find((rule) => rule.id === "payment");

    expect(payment?.nodes.map((node) => node.roleKeys)).toEqual([
      ["comprehensive_director"],
      ["project_manager"],
      ["finance_director"],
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

  it("distinguishes procurement, spot payment, and project/no-project expense routes", () => {
    const roles = (id: string) => approvalFlowRules.find((rule) => rule.id === id)?.nodes.map((node) => node.roleKeys);
    expect(roles("general_procurement")).toEqual([
      ["comprehensive_director"], ["project_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("spot_procurement")).toEqual([["material_director"], ["project_manager"]]);
    expect(roles("spot_procurement_payment")).toEqual([
      ["material_director"], ["project_manager"], ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_project")).toEqual([
      ["comprehensive_director"], ["project_manager"], ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
    expect(roles("expense_claim_no_project")).toEqual([
      ["comprehensive_director"], ["employee"], ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
    const fundExecution = approvalFlowRules.find((rule) => rule.id === "fund_execution_case");
    expect(fundExecution?.mechanismLabel).toBe("并签审批");
    expect(fundExecution?.nodes.map((node) => node.roleKeys)).toEqual([
      ["finance_director"], ["deputy_general_manager"], ["chairman", "general_manager"]
    ]);
  });

  it("labels countersign and OR-sign nodes for operators", () => {
    expect(modeLabel("all")).toBe("会签");
    expect(modeLabel("any")).toBe("或签");
    expect(roleNames(["contract_director", "budget_director"])).toBe("合同部主管、预算部主管");
    expect(roleNames(["deputy_general_manager"])).toBe("副总经理");
  });
});
