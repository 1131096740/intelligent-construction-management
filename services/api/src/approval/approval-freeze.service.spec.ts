import { ApprovalFreezeService } from "./approval-freeze.service";

describe("ApprovalFreezeService", () => {
  const service = new ApprovalFreezeService();

  it("freezes only amount-matched nodes", () => {
    const nodes = service.freeze(
      [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        {
          name: "项目技术总工",
          mode: "any",
          roleKeys: ["engineering_director"],
          minAmountCents: 100_000_000n
        }
      ],
      99_999_999n
    );

    expect(nodes.map((node) => node.name)).toEqual(["项目经理"]);
  });

  it("keeps OR-sign node mode", () => {
    const nodes = service.freeze(
      [
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["chairman", "general_manager"]
        }
      ],
      1n
    );

    expect(nodes[0]).toEqual({
      name: "董事长/总经理",
      mode: "any",
      roleKeys: ["chairman", "general_manager"]
    });
  });

  it("returns cloned role arrays so frozen nodes cannot mutate the source flow", () => {
    const source = [{ name: "合同部", mode: "all" as const, roleKeys: ["contract_director" as const] }];
    const frozen = service.freeze(source, 1n);

    frozen[0].roleKeys.push("contract_staff");

    expect(source[0].roleKeys).toEqual(["contract_director"]);
  });
});
