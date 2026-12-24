import {
  loadActiveProjectCashReturns,
  projectCashReturnProjectionFacts,
  summarizeProjectCashReturnExternalPaidOffset,
  summarizeProjectCashReturnPublicCashInflow,
  type ActiveProjectCashReturnRow
} from "./project-cash-return-projection";
import {
  OperatingProjectionStreamAccumulator,
  reduceOperatingProjection
} from "./operating-projection.reducer";

describe("projectCashReturnProjectionFacts & OperatingProjection integration", () => {
  const project = { id: "proj-1", code: "JGXM-002", name: "一标段" };
  const xiongchengId = "co-xiongcheng";
  const shengtaiId = "co-shengtai";

  const baseSettlementFact = (amountCents: bigint, companyId = xiongchengId) => ({
    id: "fact-settlement-1",
    projectId: project.id,
    projectCode: project.code,
    projectName: project.name,
    sourceType: "settlement",
    sourceBusinessId: "settle-1",
    sourceVersion: 1,
    sourceBusinessCode: "JS-001",
    occurredAt: "2026-11-01T04:00:00.000Z",
    confirmedAt: "2026-11-01T04:00:00.000Z",
    affiliateBusinessPartyVersionId: "aff-1",
    affiliateNameSnapshot: "施工企业甲",
    factKind: "downstream_settlement",
    operatingLevel: "participating_company",
    evidenceLevel: "A",
    amountCents,
    direction: "outflow",
    entryKind: "original",
    sourceSnapshot: { contractRelationship: "inside", contractId: "HT-001" },
    debtorSubject: { kind: "participating_company", id: companyId },
    creditorSubject: null,
    costBearingCompanySubject: { kind: "participating_company", id: companyId, name: "云南雄程商贸有限公司" },
    actualPayerSubject: null,
    subjectReferences: [{ kind: "participating_company", id: companyId }],
    impacts: [
      {
        id: "impact-settlement-cost",
        impactKind: "confirmed_cost",
        amountCents,
        direction: "increase",
        subjectRole: "cost_bearing_company",
        subjectKind: "participating_company",
        subjectId: companyId
      },
      {
        id: "impact-settlement-payable",
        impactKind: "payable_increase",
        amountCents,
        direction: "increase",
        subjectRole: "payee",
        subjectKind: "downstream_counterparty",
        subjectId: "supplier-1"
      }
    ]
  });

  it("handles full inside-contract cash return (100万 -> 98万 cash + 2万 project fee, company subledger drops 100万, contract settled/payable untouched)", () => {
    const cashReturn: ActiveProjectCashReturnRow = {
      id: "cr-1",
      code: "XJHL-20261110-001",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "昆明建材商行",
      grossReturnedAmountCents: 100_000_000n,
      handlingFeeAmountCents: 2_000_000n,
      netCashReceivedCents: 98_000_000n,
      receivedOn: "2026-11-10",
      reduceOriginalCost: true,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-11-10T06:00:00.000Z")
    };
    const facts = [baseSettlementFact(100_000_000n), ...projectCashReturnProjectionFacts(cashReturn, project)];

    // 1. Project merged operating ledger
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: [],
      publicCashRefundInflowCents: summarizeProjectCashReturnPublicCashInflow([cashReturn], undefined)
    });
    // 100万 original - 100万 offset + 2万 fee = 2万 net project cost
    expect(projectView.operating.confirmedCostCents).toBe("2000000");
    // Revenue NEVER inflated
    expect(projectView.operating.confirmedIncomeCents).toBe("0");
    // Contract settlement / payable stays intact (100万 settled, 0 fake reduction)
    expect(projectView.operating.payableCents).toBe("100000000");
    expect(projectView.contractDrilldown).toEqual([
      { contractKey: "HT-001", settledCents: "100000000", paidCents: "0", unpaidCents: "100000000" }
    ]);
    // Public cash inflow reflected (+98万)
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("98000000");
    // Company cost attribution nets to 0 for 雄程商贸
    expect(projectView.costAttribution.byBearingCompany.find(row => row.id === xiongchengId)?.costCents).toBe("0");

    // 2. 雄程商贸 Company subledger: drops 100万 phantom cost, does NOT inherit 2万 project fee, zero internal debt
    const xiongchengView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: xiongchengId,
        filters: { companyEntityId: xiongchengId }
      },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: [],
      publicCashRefundInflowCents: summarizeProjectCashReturnPublicCashInflow([cashReturn], { companyEntityId: xiongchengId })
    });
    expect(xiongchengView.operating.confirmedCostCents).toBe("0");
    expect(xiongchengView.actualFunds.interSubjectBalanceCents).toBe("0");
    expect(xiongchengView.actualFunds.confirmedProjectInflowsCents).toBe("0");

    // 3. Unrelated company subledger (盛泰) stays 0
    const shengtaiView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: shengtaiId,
        filters: { companyEntityId: shengtaiId }
      },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(shengtaiView.operating.confirmedCostCents).toBe("0");
  });

  it("handles mixed 100万 payment = 60万 real settlement + 40万 cash return (0.8万 fee, 39.2万 cash)", () => {
    const partialReturn: ActiveProjectCashReturnRow = {
      id: "cr-2",
      code: "XJHL-20261110-002",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "昆明建材商行",
      grossReturnedAmountCents: 40_000_000n,
      handlingFeeAmountCents: 800_000n,
      netCashReceivedCents: 39_200_000n,
      receivedOn: "2026-11-10",
      reduceOriginalCost: true,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-11-10T06:00:00.000Z")
    };
    const facts = [baseSettlementFact(100_000_000n), ...projectCashReturnProjectionFacts(partialReturn, project)];
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    // 100万 - 40万 + 0.8万 = 60.8万 project cost
    expect(projectView.operating.confirmedCostCents).toBe("60800000");

    const xiongchengView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: xiongchengId,
        filters: { companyEntityId: xiongchengId }
      },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    // 雄程商贸 retains only the real 60万 settlement cost
    expect(xiongchengView.operating.confirmedCostCents).toBe("60000000");
  });

  it("handles unsettled special case (reduceOriginalCost=false): books only handling fee, no negative cost deduction", () => {
    const noOffsetReturn: ActiveProjectCashReturnRow = {
      id: "cr-3",
      code: "XJHL-20261110-003",
      projectId: project.id,
      sourceKind: "other",
      linkedCompanyEntityId: null,
      linkedCompanyNameSnapshot: null,
      contractCodeSnapshot: null,
      counterpartyName: "临时走账单位",
      grossReturnedAmountCents: 20_000_000n,
      handlingFeeAmountCents: 400_000n,
      netCashReceivedCents: 19_600_000n,
      receivedOn: "2026-11-10",
      reduceOriginalCost: false,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-11-10T06:00:00.000Z")
    };
    const facts = projectCashReturnProjectionFacts(noOffsetReturn, project);
    expect(facts).toHaveLength(1);
    expect(facts[0].id).toBe("cash-return:fee:cr-3");

    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts,
      riskByProject: [],
      publicCashRefundInflowCents: summarizeProjectCashReturnPublicCashInflow([noOffsetReturn], undefined)
    });
    expect(projectView.operating.confirmedCostCents).toBe("400000");
    expect(projectView.operating.confirmedIncomeCents).toBe("0");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("19600000");
  });

  it("loadActiveProjectCashReturns filters strictly by confirmed/reversed status, receivedOn <= cutoff, confirmedAt <= readAt, and reversedAt > readAt", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "cr-confirmed",
        code: "XJHL-20261110-001",
        projectId: project.id,
        sourceKind: "inside_contract",
        linkedCompanyEntityId: xiongchengId,
        linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
        contractCodeSnapshot: "HT-001",
        counterpartyName: "供应商甲",
        grossReturnedAmountCents: 10_000_000n,
        handlingFeeAmountCents: 200_000n,
        netCashReceivedCents: 9_800_000n,
        receivedOn: "2026-11-10",
        reduceOriginalCost: true,
        openingTreatment: "included_in_opening",
        confirmedAt: new Date("2026-11-10T08:00:00.000Z")
      },
      {
        id: "cr-null-confirmed",
        code: "XJHL-20261110-002",
        projectId: project.id,
        sourceKind: "other",
        linkedCompanyEntityId: null,
        linkedCompanyNameSnapshot: null,
        contractCodeSnapshot: null,
        counterpartyName: "未确认记录",
        grossReturnedAmountCents: 1_000_000n,
        handlingFeeAmountCents: 0n,
        netCashReceivedCents: 1_000_000n,
        receivedOn: "2026-11-10",
        reduceOriginalCost: false,
        openingTreatment: "post_opening_add",
        confirmedAt: null
      }
    ]);
    const cutoffAt = new Date("2026-11-12T15:59:59.000Z");
    const readAt = new Date("2026-11-12T16:00:00.000Z");

    const rows = await loadActiveProjectCashReturns(
      { projectCashReturnRegistration: { findMany } } as never,
      [project.id],
      cutoffAt,
      readAt
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId: { in: [project.id] },
          status: { in: ["confirmed", "reversed"] },
          receivedOn: { lte: "2026-11-12" },
          confirmedAt: { lte: readAt },
          OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
        },
        orderBy: [{ receivedOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
      })
    );
    expect(rows.map((row) => row.id)).toEqual(["cr-confirmed"]);
  });

  it("excludes included_in_opening cash returns from actualFunds public cash inflows while preserving cost & fee accounting", () => {
    const historicalReturn: ActiveProjectCashReturnRow = {
      id: "cr-hist-1",
      code: "XJHL-20261101-001",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "昆明建材商行",
      grossReturnedAmountCents: 100_000_000n,
      handlingFeeAmountCents: 2_000_000n,
      netCashReceivedCents: 98_000_000n,
      receivedOn: "2026-11-01",
      reduceOriginalCost: true,
      openingTreatment: "included_in_opening",
      confirmedAt: new Date("2026-12-08T06:00:00.000Z")
    };
    const postOpeningReturn: ActiveProjectCashReturnRow = {
      id: "cr-post-1",
      code: "XJHL-20261209-001",
      projectId: project.id,
      sourceKind: "other",
      linkedCompanyEntityId: null,
      linkedCompanyNameSnapshot: null,
      contractCodeSnapshot: null,
      counterpartyName: "现期回流方",
      grossReturnedAmountCents: 10_000_000n,
      handlingFeeAmountCents: 100_000n,
      netCashReceivedCents: 9_900_000n,
      receivedOn: "2026-12-09",
      reduceOriginalCost: false,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-12-09T06:00:00.000Z")
    };

    // Only post_opening_add contributes to actualFunds public cash inflow (9.9万, NOT 98万 + 9.9万)
    expect(
      summarizeProjectCashReturnPublicCashInflow([historicalReturn, postOpeningReturn], undefined)
    ).toBe(9_900_000n);
    // costCategoryCode or counterpartyId filter suppresses bypass inflow
    expect(
      summarizeProjectCashReturnPublicCashInflow([postOpeningReturn], { costCategoryCode: "material" })
    ).toBe(0n);
    expect(
      summarizeProjectCashReturnPublicCashInflow([postOpeningReturn], { counterpartyId: "cp-1" })
    ).toBe(0n);

    // Cost and fee accounting still uses confirmedAt timestamp and applies to operating cost
    const facts = [
      baseSettlementFact(100_000_000n),
      ...projectCashReturnProjectionFacts(historicalReturn, project)
    ];
    expect(facts[1].confirmedAt).toBe("2026-12-08T06:00:00.000Z");
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: [],
      publicCashRefundInflowCents: summarizeProjectCashReturnPublicCashInflow([historicalReturn], undefined)
    });
    expect(projectView.operating.confirmedCostCents).toBe("2000000");
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("0");
  });

  it("normalizes companyEntityVersionId -> companyEntityId in foldCostBearing to eliminate #665 fake negative company cost", () => {
    const versionId = "co-xiongcheng-v1";
    const versionedSettlement = baseSettlementFact(100_000_000n, versionId);
    const cashReturn: ActiveProjectCashReturnRow = {
      id: "cr-665",
      code: "XJHL-20261115-001",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "昆明建材商行",
      grossReturnedAmountCents: 100_000_000n,
      handlingFeeAmountCents: 2_000_000n,
      netCashReceivedCents: 98_000_000n,
      receivedOn: "2026-11-15",
      reduceOriginalCost: true,
      openingTreatment: "included_in_opening",
      confirmedAt: new Date("2026-12-08T08:00:00.000Z")
    };
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts: [versionedSettlement, ...projectCashReturnProjectionFacts(cashReturn, project)],
      riskByProject: [],
      holderAliases: [
        {
          projectId: project.id,
          kind: "participating_company",
          id: versionId,
          canonicalId: xiongchengId
        }
      ]
    });

    // Must collapse into ONE row keyed by canonical companyEntityId with net cost 0 (NOT +100万 and -100万 split!)
    expect(projectView.costAttribution.byBearingCompany).toEqual([
      {
        kind: "participating_company",
        id: xiongchengId,
        name: "云南雄程商贸有限公司",
        costCents: "0"
      }
    ]);
    expect(projectView.costAttribution.unattributedCostCents).toBe("2000000");
    expect(projectView.operating.confirmedCostCents).toBe("2000000");
  });

  it("P0-7b: keeps public cash inflows/outflows/net position/cashCeiling symmetric and avoids double-counting projectExternalPaidCents", () => {
    const ownerInflow = {
      ...baseSettlementFact(100_000_000n),
      id: "fact-owner-in",
      sourceType: "project_receipt",
      sourceBusinessId: "rec-1",
      sourceBusinessCode: "SK-001",
      factKind: "owner_payment",
      direction: "inflow",
      sourceSnapshot: { contractRelationship: "upward" },
      impacts: [{
        id: "imp-owner-in",
        impactKind: "company_project_funds_increase",
        amountCents: 100_000_000n,
        direction: "increase",
        subjectRole: "fund_holder",
        subjectKind: "participating_company",
        subjectId: xiongchengId
      }]
    };
    const companyPayment = {
      ...baseSettlementFact(100_000_000n),
      id: "fact-company-pay",
      sourceType: "payment_execution",
      sourceBusinessId: "exec-1",
      sourceBusinessCode: "FK-001",
      factKind: "downstream_payment",
      direction: "outflow",
      impacts: [{
        id: "imp-company-pay",
        impactKind: "company_project_funds_decrease",
        amountCents: 100_000_000n,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "participating_company",
        subjectId: xiongchengId
      }]
    };
    const publicCashSpend = {
      ...baseSettlementFact(39_200_000n),
      id: "fact-public-spend",
      sourceType: "payment_execution",
      sourceBusinessId: "exec-2",
      sourceBusinessCode: "FK-002",
      factKind: "downstream_payment",
      direction: "outflow",
      actualPayerSubject: { kind: "public_cash", id: "public_cash" },
      impacts: [{
        id: "imp-public-spend",
        impactKind: "public_cash_funds_decrease",
        amountCents: 39_200_000n,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: null,
        subjectId: null
      }]
    };
    const cashReturn: ActiveProjectCashReturnRow = {
      id: "cr-7b",
      code: "XJHL-20261110-7B",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "昆明建材商行",
      grossReturnedAmountCents: 40_000_000n,
      handlingFeeAmountCents: 800_000n,
      netCashReceivedCents: 39_200_000n,
      receivedOn: "2026-11-10",
      reduceOriginalCost: true,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-11-10T06:00:00.000Z")
    };

    const scope = { kind: "project" as const, projectIds: [project.id], projectId: project.id };
    const publicInflow = summarizeProjectCashReturnPublicCashInflow([cashReturn], undefined);
    const paidOffset = summarizeProjectCashReturnExternalPaidOffset([cashReturn], undefined);

    // Before public cash is re-spent: 39.2万 sits in public cash -> counted in net position & cashCeiling
    const beforeRespendFacts = [ownerInflow, companyPayment, ...projectCashReturnProjectionFacts(cashReturn, project)];
    const beforeRespend = reduceOperatingProjection({
      scope,
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts: beforeRespendFacts,
      riskByProject: [],
      publicCashRefundInflowCents: publicInflow,
      cashReturnExternalPaidOffsetCents: paidOffset
    });
    expect(beforeRespend.actualFunds.confirmedProjectInflowsCents).toBe("139200000");
    expect(beforeRespend.actualFunds.confirmedProjectOutflowsCents).toBe("100000000");
    expect(beforeRespend.actualFunds.netProjectCashPositionCents).toBe("39200000");
    expect(beforeRespend.actualFunds.nonNegativeUsableCashStartCents).toBe("39200000");
    expect(beforeRespend.distribution.cashCeilingCents).toBe("39200000");
    expect(beforeRespend.actualFunds.projectExternalPaidCents).toBe("60800000");

    // After public cash spends 39.2万: inflows === outflows === 139.2万, net === 0, externalPaid === 100万 (no double count)
    const afterRespendFacts = [...beforeRespendFacts, publicCashSpend];
    const afterDirect = reduceOperatingProjection({
      scope,
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts: afterRespendFacts,
      riskByProject: [],
      publicCashRefundInflowCents: publicInflow,
      cashReturnExternalPaidOffsetCents: paidOffset
    });
    expect(afterDirect.actualFunds.confirmedProjectInflowsCents).toBe("139200000");
    expect(afterDirect.actualFunds.confirmedProjectOutflowsCents).toBe("139200000");
    expect(afterDirect.actualFunds.netProjectCashPositionCents).toBe("0");
    expect(afterDirect.actualFunds.nonNegativeUsableCashStartCents).toBe("0");
    expect(afterDirect.distribution.cashCeilingCents).toBe("0");
    expect(afterDirect.actualFunds.projectExternalPaidCents).toBe("100000000");

    // Streaming accumulator parity
    const stream = new OperatingProjectionStreamAccumulator({
      scope,
      cutoffAt: "2026-11-12T00:00:00.000Z"
    });
    for (const row of afterRespendFacts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map((imp) => ({ ...imp, factId: row.id })));
      stream.finishFacts();
    }
    const afterStream = reduceOperatingProjection({
      scope,
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts: [],
      riskByProject: [],
      aggregateSeed: stream.result().aggregateSeed,
      publicCashRefundInflowCents: publicInflow,
      cashReturnExternalPaidOffsetCents: paidOffset
    });
    expect(afterStream.actualFunds).toEqual(afterDirect.actualFunds);
    expect(afterStream.distribution.cashCeilingCents).toBe("0");

    // Company subledger excludes public_cash_funds_decrease even when impact.subjectKind is null
    const companyOnly = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: xiongchengId,
        filters: { companyEntityId: xiongchengId }
      },
      readAt: "2026-11-12T00:00:00.000Z",
      cutoffAt: "2026-11-12T00:00:00.000Z",
      facts: afterRespendFacts,
      riskByProject: [],
      publicCashRefundInflowCents: summarizeProjectCashReturnPublicCashInflow([cashReturn], { companyEntityId: xiongchengId }),
      cashReturnExternalPaidOffsetCents: summarizeProjectCashReturnExternalPaidOffset([cashReturn], { companyEntityId: xiongchengId })
    });
    expect(companyOnly.actualFunds.confirmedProjectOutflowsCents).toBe("100000000");
    expect(companyOnly.actualFunds.netProjectCashPositionCents).toBe("0");
  });

  it("excludes company_pool (projectId=null) cash returns from single-project operating ledger and keeps handling fee out of project costs", () => {
    const poolReturn: ActiveProjectCashReturnRow = {
      id: "cr-pool-1",
      code: "XJHL-20261215-009",
      projectId: null,
      attributionScope: "company_pool",
      sourceKind: "other",
      linkedCompanyEntityId: null,
      linkedCompanyNameSnapshot: null,
      contractCodeSnapshot: null,
      counterpartyName: "混池回流方",
      grossReturnedAmountCents: 10_000_000n,
      handlingFeeAmountCents: 300_000n,
      netCashReceivedCents: 9_700_000n,
      receivedOn: "2026-12-15",
      reduceOriginalCost: false,
      openingTreatment: "post_opening_add",
      confirmedAt: new Date("2026-12-15T06:00:00.000Z")
    };

    expect(projectCashReturnProjectionFacts(poolReturn, project)).toEqual([]);
    expect(summarizeProjectCashReturnPublicCashInflow([poolReturn], undefined)).toBe(0n);
    expect(summarizeProjectCashReturnExternalPaidOffset([poolReturn], undefined)).toBe(0n);
  });

  it("skips included_in_opening cash returns in summarizeProjectCashReturnExternalPaidOffset symmetrically with publicCashInflow", () => {
    const openingReturn: ActiveProjectCashReturnRow = {
      id: "cr-opening-1",
      code: "XJHL-20261215-OPEN",
      projectId: project.id,
      sourceKind: "inside_contract",
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      counterpartyName: "历史回流单位",
      grossReturnedAmountCents: 10_000_000n,
      handlingFeeAmountCents: 200_000n,
      netCashReceivedCents: 9_800_000n,
      receivedOn: "2026-10-01",
      reduceOriginalCost: true,
      openingTreatment: "included_in_opening",
      confirmedAt: new Date("2026-10-02T06:00:00.000Z")
    };
    expect(summarizeProjectCashReturnPublicCashInflow([openingReturn], undefined)).toBe(0n);
    expect(summarizeProjectCashReturnExternalPaidOffset([openingReturn], undefined)).toBe(0n);
  });
});
