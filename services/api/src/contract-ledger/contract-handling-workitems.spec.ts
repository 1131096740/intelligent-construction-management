import { contractHandlingWorkItems } from "./contract-handling-workitems";

const row = {
  id: "r",
  projectId: "p",
  createdAt: new Date("2026-10-19"),
  status: "pending_finance",
  preparedByUserId: "staff-1"
};
const db = () => ({
  contractEconomicReview: { findMany: jest.fn().mockResolvedValue([row]) }
});

describe("新增办理待办保持项目和独立复核权限", () => {
  it("普通员工没有新增复核待办且不查询敏感业务", async () => {
    const tx = db();
    expect(
      await contractHandlingWorkItems(tx as never, "actor", [{ projectId: "p", roleKeys: ["employee"] }], new Map())
    ).toEqual([]);
    expect(tx.contractEconomicReview.findMany).not.toHaveBeenCalled();
  });

  it("财务主管收到关联文书履约财务复核待办，路径带回来源项目和对应台账", async () => {
    const tx = db();
    const items = await contractHandlingWorkItems(
      tx as never,
      "actor",
      [{ projectId: "p", roleKeys: ["finance_director"] }],
      new Map([["p", "项目一"]])
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      businessType: "contract_economic_review",
      projectId: "p",
      title: "履约重复财务复核",
      targetPath: "/合同工作台?projectId=p&ledgerSection=contracts&reviewId=r"
    });
  });
});
