import {
  offlinePaidBackfillProjectionFacts,
  type ActiveOfflinePaidBackfillRow
} from "./offline-paid-backfill-projection";
import { reduceOperatingProjection } from "./operating-projection.reducer";

describe("offlinePaidBackfillProjectionFacts", () => {
  const project = { id: "proj-1", code: "JG-001", name: "示范标段" };

  it("费用/零星支出全额计入项目确认成本；员工暂支仅将「已发票冲抵部分」计入项目成本，未冲抵借款不计成本", () => {
    const expenseRow: ActiveOfflinePaidBackfillRow = {
      id: "bf-1",
      code: "BL-20261209-001",
      projectId: "proj-1",
      businessType: "spot_procurement_payment",
      accountKind: "public_cash",
      accountNameSnapshot: "公共现金",
      companyEntityId: null,
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: 120000n,
      loanOffsetAmountCents: 0n,
      costCategoryCode: "material",
      payeeName: "盛泰建材",
      summary: "工地零星沙石",
      confirmedAt: new Date("2026-12-09T08:00:00.000Z")
    };

    const loanUnOffset: ActiveOfflinePaidBackfillRow = {
      ...expenseRow,
      id: "bf-2",
      code: "BL-20261209-002",
      businessType: "employee_loan",
      paidAmountCents: 500000n,
      loanOffsetAmountCents: 0n,
      summary: "未冲抵暂支"
    };

    const loanPartialOffset: ActiveOfflinePaidBackfillRow = {
      ...expenseRow,
      id: "bf-3",
      code: "BL-20261209-003",
      businessType: "employee_loan",
      paidAmountCents: 500000n,
      loanOffsetAmountCents: 300000n,
      costCategoryCode: "project_daily_expense",
      summary: "部分发票冲抵暂支"
    };

    const facts = [
      ...offlinePaidBackfillProjectionFacts(expenseRow, project),
      ...offlinePaidBackfillProjectionFacts(loanUnOffset, project),
      ...offlinePaidBackfillProjectionFacts(loanPartialOffset, project)
    ];

    expect(facts).toHaveLength(2);
    const view = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["proj-1"], projectId: "proj-1" },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    // 1200 + 3000 = 4200 元 = 420000 分
    expect(view.operating.confirmedCostCents).toBe("420000");
  });
});
