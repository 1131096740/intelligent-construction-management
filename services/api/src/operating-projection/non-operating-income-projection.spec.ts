import {
  isNonOperatingIncomeReceivingCompanyParticipating,
  loadActiveNonOperatingIncomes,
  nonOperatingIncomeProjectionFacts,
  summarizeNonOperatingIncomeBypassInflow,
  type ActiveNonOperatingIncomeRow,
  type NonOperatingIncomeParticipatingMembership
} from "./non-operating-income-projection";
import {
  reduceOperatingProjection,
  type ProjectionFactInput,
  type ProjectionV2FactInput
} from "./operating-projection.reducer";
import { OperatingProjectionService } from "./operating-projection.service";

describe("nonOperatingIncomeProjectionFacts & OperatingProjection integration (记法 B, #689)", () => {
  const project = { id: "proj-1", code: "JGXM-001", name: "示范项目" };
  const companyA = "co-a";
  const companyAVersion = "co-a-v1";
  const companyB = "co-b";
  const companyBVersion = "co-b-v1";
  const nonParticipatingCompany = "co-non-part";

  const memberships: NonOperatingIncomeParticipatingMembership[] = [
    {
      projectId: project.id,
      companyEntityId: companyA,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      endedAt: null
    },
    {
      projectId: project.id,
      companyEntityId: companyB,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      endedAt: new Date("2026-06-01T00:00:00.000Z")
    }
  ];

  const holderAliases = [
    {
      projectId: project.id,
      kind: "participating_company" as const,
      id: companyA,
      canonicalId: companyA
    },
    {
      projectId: project.id,
      kind: "participating_company" as const,
      id: companyAVersion,
      canonicalId: companyA
    },
    {
      projectId: project.id,
      kind: "participating_company" as const,
      id: companyB,
      canonicalId: companyB
    },
    {
      projectId: project.id,
      kind: "participating_company" as const,
      id: companyBVersion,
      canonicalId: companyB
    }
  ];

  const ownerIncomeFact: ProjectionFactInput = {
    id: "fact-owner-income-1",
    projectId: project.id,
    projectCode: project.code,
    projectName: project.name,
    sourceType: "owner_settlement",
    sourceBusinessId: "owner-settle-1",
    sourceVersion: 1,
    sourceBusinessCode: "YZJS-001",
    occurredAt: "2026-11-01T04:00:00.000Z",
    confirmedAt: "2026-11-01T04:00:00.000Z",
    affiliateBusinessPartyVersionId: "aff-1",
    affiliateNameSnapshot: "施工企业甲",
    factKind: "owner_settlement",
    operatingLevel: "project",
    evidenceLevel: "A",
    amountCents: 100_000_000n,
    direction: "inflow",
    entryKind: "original",
    sourceSnapshot: { contractRelationship: "owner" },
    debtorSubject: null,
    creditorSubject: null,
    costBearingCompanySubject: null,
    actualPayerSubject: null,
    subjectReferences: [],
    impacts: [
      {
        id: "impact-owner-income",
        impactKind: "confirmed_income",
        amountCents: 100_000_000n,
        direction: "increase",
        subjectRole: null,
        subjectKind: null,
        subjectId: null
      },
      {
        id: "impact-owner-receivable",
        impactKind: "receivable_increase",
        amountCents: 100_000_000n,
        direction: "increase",
        subjectRole: null,
        subjectKind: null,
        subjectId: null
      }
    ]
  };

  const costFact: ProjectionFactInput = {
    id: "fact-settlement-1",
    projectId: project.id,
    projectCode: project.code,
    projectName: project.name,
    sourceType: "settlement",
    sourceBusinessId: "settle-1",
    sourceVersion: 1,
    sourceBusinessCode: "JS-001",
    occurredAt: "2026-11-05T04:00:00.000Z",
    confirmedAt: "2026-11-05T04:00:00.000Z",
    affiliateBusinessPartyVersionId: "aff-1",
    affiliateNameSnapshot: "施工企业甲",
    factKind: "downstream_settlement",
    operatingLevel: "participating_company",
    evidenceLevel: "A",
    amountCents: 60_000_000n,
    direction: "outflow",
    entryKind: "original",
    sourceSnapshot: { contractRelationship: "inside", contractId: "HT-001" },
    debtorSubject: { kind: "participating_company", id: companyA },
    creditorSubject: null,
    costBearingCompanySubject: { kind: "participating_company", id: companyA, name: "甲公司" },
    actualPayerSubject: null,
    subjectReferences: [{ kind: "participating_company", id: companyA }],
    impacts: [
      {
        id: "impact-cost",
        impactKind: "confirmed_cost",
        amountCents: 60_000_000n,
        direction: "increase",
        subjectRole: "cost_bearing_company",
        subjectKind: "participating_company",
        subjectId: companyA
      },
      {
        id: "impact-payable",
        impactKind: "payable_increase",
        amountCents: 60_000_000n,
        direction: "increase",
        subjectRole: "payee",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ]
  };

  const makeRow = (
    overrides: Partial<ActiveNonOperatingIncomeRow> = {}
  ): ActiveNonOperatingIncomeRow => ({
    id: "noi-1",
    code: "YYW-20261209-001",
    projectId: project.id,
    accountId: "acc-co-a",
    accountKind: "company",
    accountNameSnapshot: "甲公司对公户",
    companyEntityId: companyA,
    openingTreatment: "post_opening_add",
    incomeCategory: "scrap_sale",
    payerName: "废品回收站",
    amountCents: 5_000_000n, // 5万元
    receivedOn: "2026-12-09",
    evidenceReference: "回单-001",
    note: null,
    confirmedAt: new Date("2026-12-09T06:00:00.000Z"),
    ...overrides
  });

  it("loadActiveNonOperatingIncomes filters strictly by projectIds, status, receivedOn <= cutoff, confirmedAt <= readAt, and reversedAt > readAt", async () => {
    const findMany = jest.fn().mockResolvedValue([
      makeRow({ id: "noi-ok" }),
      { ...makeRow({ id: "noi-company-daily" }), projectId: null },
      { ...makeRow({ id: "noi-unconfirmed" }), confirmedAt: null }
    ]);
    const cutoffAt = new Date("2026-12-10T15:59:59.000Z");
    const readAt = new Date("2026-12-10T16:00:00.000Z");

    const rows = await loadActiveNonOperatingIncomes(
      { nonOperatingIncomeRegistration: { findMany } } as never,
      [project.id],
      cutoffAt,
      readAt
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: { in: [project.id] },
          status: { in: ["confirmed", "reversed"] },
          receivedOn: { lte: "2026-12-10" },
          confirmedAt: { lte: readAt },
          OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
        }
      })
    );
    expect(rows.map((r) => r.id)).toEqual(["noi-ok"]);
  });

  it("applies 记法 B for company-account post_opening_add: enters BOTH project merged overview and receiving company subledger, 0 for other companies, zero internal debt, and real actualFunds", () => {
    const companyIncome = makeRow({
      id: "noi-co-a",
      accountKind: "company",
      companyEntityId: companyA,
      openingTreatment: "post_opening_add",
      amountCents: 5_000_000n
    });
    const publicCashIncome = makeRow({
      id: "noi-cash",
      code: "YYW-20261209-002",
      accountId: "acc-cash",
      accountKind: "public_cash",
      accountNameSnapshot: "公账现金",
      companyEntityId: null,
      openingTreatment: "post_opening_add",
      incomeCategory: "penalty_income",
      payerName: "违约施工队",
      amountCents: 3_000_000n
    });

    const rows = [companyIncome, publicCashIncome];
    const facts = [
      ownerIncomeFact,
      costFact,
      ...rows.flatMap((row) =>
        nonOperatingIncomeProjectionFacts(row, project, memberships)
      )
    ];

    // 1) Project merged overview: confirmedIncome=100万, nonOperatingIncome=8万 (5+3), confirmedCost=60万 -> profit=48万
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases,
      publicCashRefundInflowCents: summarizeNonOperatingIncomeBypassInflow(
        rows,
        memberships,
        undefined
      )
    });
    expect(projectView.integrity.moneyComplete).toBe(true);
    expect(projectView.operating.confirmedIncomeCents).toBe("100000000");
    expect(projectView.operating.receivableCents).toBe("100000000");
    expect(projectView.operating.confirmedCostCents).toBe("60000000");
    expect(projectView.operating.nonOperatingIncomeCents).toBe("8000000");
    expect(projectView.profitAndLoss.currentOperatingProfitCents).toBe("48000000");
    expect(projectView.profitAndLoss.currentEstimatedProfitCents).toBe("48000000");
    // Contract drilldown untouched
    expect(projectView.contractDrilldown).toEqual([
      { contractKey: "HT-001", settledCents: "60000000", paidCents: "0", unpaidCents: "60000000" }
    ]);
    // Actual funds: 5万 via company_project_funds_increase + 3万 via public_cash bypass = 8万 total inflow; company funds = 5万
    expect(projectView.actualFunds.companyProjectFundsCents).toBe("5000000");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("8000000");
    expect(projectView.actualFunds.interSubjectBalanceCents).toBe("0");

    // 2) Receiving company (Company A) subledger: sees ONLY its 5万 non-operating income (NOT public_cash 3万!)
    const companyAView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: companyA,
        filters: { companyEntityId: companyA }
      },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases,
      companyEntityVersionIds: [companyA, companyAVersion],
      publicCashRefundInflowCents: summarizeNonOperatingIncomeBypassInflow(
        rows,
        memberships,
        { companyEntityId: companyA }
      )
    });
    expect(companyAView.integrity.moneyComplete).toBe(true);
    expect(companyAView.operating.confirmedIncomeCents).toBe("0");
    expect(companyAView.operating.nonOperatingIncomeCents).toBe("5000000");
    expect(companyAView.operating.confirmedCostCents).toBe("60000000");
    // Profit for Company A = 0 + 5万 - 60万 = -55万
    expect(companyAView.profitAndLoss.currentOperatingProfitCents).toBe("-55000000");
    expect(companyAView.actualFunds.companyProjectFundsCents).toBe("5000000");
    expect(companyAView.actualFunds.interSubjectBalanceCents).toBe("0");

    // 3) Other company (Company B) subledger: 0 non-operating income, 0 actualFunds, 0 internal debt
    const companyBView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: companyB,
        filters: { companyEntityId: companyB }
      },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases,
      companyEntityVersionIds: [companyB, companyBVersion]
    });
    expect(companyBView.integrity.moneyComplete).toBe(true);
    expect(companyBView.operating.nonOperatingIncomeCents).toBe("0");
    expect(companyBView.actualFunds.companyProjectFundsCents).toBe("0");
    expect(companyBView.actualFunds.interSubjectBalanceCents).toBe("0");
  });

  it("never double-counts included_in_opening into actualFunds, and routes non-participating company post_opening_add via bypass without breaking moneyComplete", () => {
    const historicalCompanyIncome = makeRow({
      id: "noi-hist-co",
      accountKind: "company",
      companyEntityId: companyA,
      openingTreatment: "included_in_opening",
      receivedOn: "2026-11-01",
      amountCents: 4_000_000n
    });
    const historicalPublicCashIncome = makeRow({
      id: "noi-hist-cash",
      accountKind: "public_cash",
      companyEntityId: null,
      openingTreatment: "included_in_opening",
      receivedOn: "2026-11-02",
      amountCents: 2_000_000n
    });
    const nonPartCompanyIncome = makeRow({
      id: "noi-non-part",
      accountKind: "company",
      accountNameSnapshot: "非参与代收公司户",
      companyEntityId: nonParticipatingCompany,
      openingTreatment: "post_opening_add",
      receivedOn: "2026-12-09",
      amountCents: 1_500_000n
    });
    const endedMemberIncome = makeRow({
      id: "noi-ended-member",
      accountKind: "company",
      accountNameSnapshot: "已退出乙公司户",
      companyEntityId: companyB, // endedAt 2026-06-01
      openingTreatment: "post_opening_add",
      receivedOn: "2026-12-09",
      amountCents: 1_000_000n
    });

    expect(
      isNonOperatingIncomeReceivingCompanyParticipating(nonPartCompanyIncome, memberships)
    ).toBe(false);
    expect(
      isNonOperatingIncomeReceivingCompanyParticipating(endedMemberIncome, memberships)
    ).toBe(false);

    const rows = [
      historicalCompanyIncome,
      historicalPublicCashIncome,
      nonPartCompanyIncome,
      endedMemberIncome
    ];
    const facts = rows.flatMap((row) =>
      nonOperatingIncomeProjectionFacts(row, project, memberships)
    );

    // None of these 4 should emit company_project_funds_increase!
    for (const fact of facts) {
      expect(
        fact.impacts.some((imp) => imp.impactKind === "company_project_funds_increase")
      ).toBe(false);
    }

    const bypassInflow = summarizeNonOperatingIncomeBypassInflow(rows, memberships, undefined);
    // Only the two post_opening_add non-participating receipts (1.5万 + 1万 = 2.5万), NOT included_in_opening (4万 + 2万)!
    expect(bypassInflow).toBe(2_500_000n);

    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases,
      publicCashRefundInflowCents: bypassInflow
    });

    // CRITICAL: moneyComplete MUST stay true even when a non-participating company collects!
    expect(projectView.integrity.moneyComplete).toBe(true);
    expect(projectView.integrity.notices).toEqual([]);
    // All 4 count toward project nonOperatingIncome (4 + 2 + 1.5 + 1 = 8.5万)
    expect(projectView.operating.nonOperatingIncomeCents).toBe("8500000");
    expect(projectView.profitAndLoss.currentOperatingProfitCents).toBe("8500000");
    // actualFunds only counts post_opening_add bypass (2.5万), never included_in_opening!
    expect(projectView.actualFunds.companyProjectFundsCents).toBe("0");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("2500000");

    // Non-participating receiving company's own subledger still sees its 1.5万 under 记法 B without breaking moneyComplete
    const nonPartView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: nonParticipatingCompany,
        filters: { companyEntityId: nonParticipatingCompany }
      },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases
    });
    expect(nonPartView.integrity.moneyComplete).toBe(true);
    expect(nonPartView.operating.nonOperatingIncomeCents).toBe("1500000");
  });

  it("upgrades V2 decimal projection operating.nonOperatingIncomeYuan and profit formulas alongside 4-decimal ownerSettlement", () => {
    const v2OwnerFact: ProjectionV2FactInput = {
      numericProtocolVersion: 2,
      id: "fact-v2-owner-1",
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: "project_owner_settlement_entry",
      sourceBusinessId: "v2-owner-1",
      sourceVersion: 1,
      sourceBusinessCode: "YZJS-V2-001",
      occurredAt: "2026-11-01T04:00:00.000Z",
      confirmedAt: "2026-11-01T04:00:00.000Z",
      affiliateBusinessPartyVersionId: "aff-1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "owner_settlement",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: null,
      amountYuan: "1000.1234",
      direction: "inflow",
      entryKind: "original",
      sourceSnapshot: { contractRelationship: "owner" },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: null,
      actualPayerSubject: null,
      subjectReferences: [],
      impacts: [
        {
          numericProtocolVersion: 2,
          id: "imp-v2-owner-inc",
          impactKind: "confirmed_income",
          amountCents: null,
          amountYuan: "1000.1234",
          direction: "increase",
          subjectRole: null,
          subjectKind: null,
          subjectId: null
        },
        {
          numericProtocolVersion: 2,
          id: "imp-v2-owner-rec",
          impactKind: "receivable_increase",
          amountCents: null,
          amountYuan: "1000.1234",
          direction: "increase",
          subjectRole: null,
          subjectKind: null,
          subjectId: null
        }
      ]
    };

    const noiRow = makeRow({
      id: "noi-v2",
      amountCents: 25005n, // 250.05 元
      openingTreatment: "post_opening_add"
    });
    const noiFacts = nonOperatingIncomeProjectionFacts(noiRow, project, memberships);

    const v2 = reduceOperatingProjection({
      numericProtocolVersion: 2,
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts: [v2OwnerFact, ...noiFacts],
      riskByProject: [],
      holderAliases
    });

    expect(v2.schema).toBe("operating_projection/V2");
    expect(v2.integrity.moneyComplete).toBe(true);
    expect(v2.operating.confirmedIncomeYuan).toBe("1000.1234");
    expect(v2.operating.nonOperatingIncomeYuan).toBe("250.0500");
    expect(v2.operating.confirmedCostYuan).toBe("0.0000");
    // 1000.1234 + 250.0500 - 0 = 1250.1734
    expect(v2.profitAndLoss.currentOperatingProfitYuan).toBe("1250.1734");
    expect(v2.profitAndLoss.currentEstimatedProfitYuan).toBe("1250.1734");
    // Floor to whole cents: 125017 cents
    expect(v2.distribution.projectedProfitCeilingCents).toBe("125017");
  });

  it("respects filter isolation: contractRelationship=non_contract & sourceType=non_operating_income match; contract relationships and constructionEnterpriseId exclude it", () => {
    const row = makeRow({ id: "noi-filter", amountCents: 1_000_000n });
    const facts = nonOperatingIncomeProjectionFacts(row, project, memberships);

    const matchedNonContract = reduceOperatingProjection({
      scope: {
        kind: "project",
        projectIds: [project.id],
        projectId: project.id,
        filters: { contractRelationship: "non_contract" }
      },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases
    });
    expect(matchedNonContract.operating.nonOperatingIncomeCents).toBe("1000000");

    for (const rel of ["inside", "outside", "upward", "owner"] as const) {
      const excluded = reduceOperatingProjection({
        scope: {
          kind: "project",
          projectIds: [project.id],
          projectId: project.id,
          filters: { contractRelationship: rel }
        },
        readAt: "2026-12-10T00:00:00.000Z",
        cutoffAt: "2026-12-10T00:00:00.000Z",
        facts,
        riskByProject: [],
        holderAliases
      });
      expect(excluded.operating.nonOperatingIncomeCents).toBe("0");
    }

    const excludedEnterprise = reduceOperatingProjection({
      scope: {
        kind: "project",
        projectIds: [project.id],
        projectId: project.id,
        filters: { constructionEnterpriseId: "ce-1" }
      },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      holderAliases,
      constructionEnterpriseSubjectIds: ["ce-1"]
    });
    expect(excludedEnterprise.operating.nonOperatingIncomeCents).toBe("0");
  });

  it("includes cash returns and non-operating incomes in OperatingProjectionService merged detail pagination and CSV export without 409 consistency failure", async () => {
    const readAt = new Date("2026-12-10T10:00:00.000Z");
    const cashReturnRow = {
      id: "cr-page-1",
      code: "XJHL-20261208-001",
      projectId: project.id,
      openingTreatment: "post_opening_add",
      sourceKind: "other",
      linkedCompanyEntityId: null,
      linkedCompanyNameSnapshot: null,
      contractCodeSnapshot: null,
      counterpartyName: "回流供应商",
      grossReturnedAmountCents: 10_000_000n,
      handlingFeeAmountCents: 200_000n,
      netCashReceivedCents: 9_800_000n,
      receivedOn: "2026-12-08",
      reduceOriginalCost: false,
      confirmedAt: new Date("2026-12-08T08:00:00.000Z"),
      createdAt: new Date("2026-12-08T08:00:00.000Z")
    };
    const noiRow = makeRow({
      id: "noi-page-1",
      code: "YYW-20261209-001",
      accountKind: "company",
      companyEntityId: companyA,
      openingTreatment: "post_opening_add",
      amountCents: 5_000_000n,
      receivedOn: "2026-12-09",
      confirmedAt: new Date("2026-12-09T08:00:00.000Z")
    });

    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join(" ") ?? "";
        if (sql.includes("CURRENT_TIMESTAMP")) return [{ readAt }];
        if (sql.includes('AS "watermarkSchema"')) return [];
        if (
          sql.includes('FROM "PaymentExecutionRefund" refund') ||
          sql.includes("jg_find_payment_projection_correction_executions_v1") ||
          sql.includes('"sourceSnapshot" #>>')
        ) {
          return [];
        }
        return [
          {
            workFactCount: 0n,
            workImpactCount: 0n,
            workBytes: 0n,
            targetCount: 0n,
            factCount: 0n,
            snapshotBytes: 0n
          }
        ];
      }),
      project: { findMany: jest.fn().mockResolvedValue([project]) },
      projectAffiliateAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ppc-1",
            projectId: project.id,
            companyEntityId: companyA,
            companyEntityVersionId: companyAVersion,
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            endedAt: null
          }
        ])
      },
      companyEntityVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: companyAVersion, name: "甲公司" }])
      },
      operatingFact: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      operatingImpactEntry: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
      registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
      clearingCase: { findMany: jest.fn().mockResolvedValue([]) },
      projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([cashReturnRow]) },
      nonOperatingIncomeRegistration: { findMany: jest.fn().mockResolvedValue([noiRow]) }
    };

    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
      visibleProjectIdsWithinBudgetInTransaction: jest.fn().mockResolvedValue([project.id]),
      visibleRequestedProjectIdsInTransaction: jest.fn().mockResolvedValue([project.id]),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(
        new Map([[project.id, ["finance_director"]]])
      )
    };
    const clearing = {
      readClearingReconciliationRiskInTransaction: jest.fn().mockResolvedValue({
        projectId: project.id,
        asOf: readAt.toISOString(),
        relationshipCompleteness: "complete",
        openPendingGrossCents: 0n,
        openCoveredCents: 0n,
        openUncoveredCents: 0n,
        continuedWithheldRetainedCents: 0n,
        coveredWithheldSources: [],
        items: []
      })
    };
    const service = new OperatingProjectionService(
      { $transaction: jest.fn((work) => work(tx)) } as never,
      visibility as never,
      clearing as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );

    // 1) Detail page 1 with pageSize=2, then page 2 — verifies cursor pagination across cash_return + non_operating_income
    const page1 = await service.getProjectDetailPage("finance-user", {
      projectId: project.id,
      pageSize: 2
    });
    expect(page1.items).toHaveLength(2);
    expect(page1.page.nextCursor).toBeTruthy();

    const page2 = await service.getProjectDetailPage("finance-user", {
      projectId: project.id,
      pageSize: 2,
      cursor: page1.page.nextCursor!
    });
    expect(page2.items).toHaveLength(1);
    const tailItems = page2.page.nextCursor
      ? (
          await service.getProjectDetailPage("finance-user", {
            projectId: project.id,
            pageSize: 2,
            cursor: page2.page.nextCursor
          })
        )
      : { items: [], page: { nextCursor: null } };
    expect(tailItems.items).toHaveLength(0);
    expect(tailItems.page.nextCursor).toBeNull();

    const allItems = [...page1.items, ...page2.items, ...tailItems.items];
    expect(allItems.map((item) => item.sourceBusinessCode).sort()).toEqual([
      "XJHL-20261208-001",
      "YYW-20261209-001",
      "YYW-20261209-001"
    ]);
    expect(allItems.map((item) => item.impactKindLabel)).toEqual(
      expect.arrayContaining(["营业外收入", "我方公司项目资金增加", "已确认成本"])
    );

    // 2) CSV export succeeds with Fail-Closed consistency check passing (no 409!)
    const exported = await service.exportView(
      "finance-user",
      { scopeKind: "project", projectId: project.id },
      "secret",
      "project_operating_ledger_detail"
    );
    const chunks: Buffer[] = [];
    for await (const chunk of exported.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const csv = Buffer.concat(chunks).toString("utf8");
    expect(csv).toContain("YYW-20261209-001");
    expect(csv).toContain("XJHL-20261208-001");
    expect(csv).toContain("营业外收入");
  });
});
