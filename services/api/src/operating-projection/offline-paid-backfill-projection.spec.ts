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
      openingTreatment: "included_in_opening",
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
    // 公共现金补录实际付款主体为 public_cash，正确计入 publicCashCostCents、confirmedProjectOutflowsCents 与 projectExternalPaidCents
    expect(view.costAttribution.publicCashCostCents).toBe("420000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("620000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("620000");
  });

  it("P0-7c: post_opening_deduct 发出资金扣减且公司补录使用真实公司名称而非银行账户名", () => {
    const companyBackfill: ActiveOfflinePaidBackfillRow = {
      id: "bf-co-1",
      code: "BL-20261209-010",
      projectId: "proj-1",
      businessType: "expense_reimbursement",
      accountKind: "company",
      accountNameSnapshot: "雄程建行基本户",
      companyEntityId: "co-1",
      companyNameSnapshot: "云南雄程商贸有限公司",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: 250000n,
      loanOffsetAmountCents: 0n,
      costCategoryCode: "project_daily_expense",
      payeeName: "张三",
      summary: "线下差旅报销",
      confirmedAt: new Date("2026-12-09T08:00:00.000Z")
    };
    const historicalCompanyBackfill: ActiveOfflinePaidBackfillRow = {
      ...companyBackfill,
      id: "bf-co-2",
      code: "BL-20261209-011",
      openingTreatment: "included_in_opening",
      paidAmountCents: 100000n
    };
    const ownerCashIn = {
      id: "owner-in",
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: "project_receipt",
      sourceBusinessId: "rec-1",
      sourceVersion: 1,
      sourceBusinessCode: "SK-001",
      occurredAt: "2026-12-01T04:00:00.000Z",
      confirmedAt: "2026-12-01T04:00:00.000Z",
      affiliateBusinessPartyVersionId: "",
      affiliateNameSnapshot: "",
      factKind: "owner_payment",
      operatingLevel: "participating_company",
      evidenceLevel: "A",
      amountCents: 1000000n,
      direction: "inflow",
      entryKind: "original",
      sourceSnapshot: { contractRelationship: "upward" },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: null,
      actualPayerSubject: null,
      subjectReferences: [{ kind: "participating_company", id: "co-1" }],
      impacts: [{
        id: "imp-owner-in",
        impactKind: "company_project_funds_increase",
        amountCents: 1000000n,
        direction: "increase",
        subjectRole: "fund_holder",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    };
    const memberships = [{
      projectId: "proj-1",
      companyEntityId: "co-1",
      companyNameSnapshot: "云南雄程商贸有限公司",
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      endedAt: null
    }];
    const facts = [
      ownerCashIn,
      ...offlinePaidBackfillProjectionFacts(companyBackfill, project, memberships),
      ...offlinePaidBackfillProjectionFacts(historicalCompanyBackfill, project, memberships)
    ];

    const view = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["proj-1"], projectId: "proj-1" },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases: [{ projectId: "proj-1", kind: "participating_company", id: "co-1", canonicalId: "co-1" }]
    });
    expect(view.integrity.moneyComplete).toBe(true);
    expect(view.operating.confirmedCostCents).toBe("350000");
    // Only post_opening_deduct (250000) reduces company project funds and enters projectExternalPaidCents; included_in_opening (100000) does not!
    expect(view.actualFunds.companyProjectFundsCents).toBe("750000");
    expect(view.actualFunds.confirmedProjectOutflowsCents).toBe("250000");
    expect(view.actualFunds.projectExternalPaidCents).toBe("250000");
    expect(view.distribution.cashCeilingCents).toBe("750000");
    expect(view.costAttribution.byBearingCompany).toEqual([
      expect.objectContaining({
        id: "co-1",
        name: "云南雄程商贸有限公司",
        costCents: "350000"
      })
    ]);
  });
});
