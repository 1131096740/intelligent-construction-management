import { companyRefundCashFact } from "./payment-refund-projection";
import {
  OperatingProjectionStreamAccumulator,
  SettlementProjectionCandidates,
  ProjectionResourceBudgetExceededError,
  reduceOperatingProjection,
  toOperatingProjectionAggregate,
  toOperatingProjectionDetailedView,
  toOperatingProjectionPublicDetail,
  type ProjectionFactInput,
  type ProjectionV2FactInput,
  type ProjectionRestrictionSourceInput
} from "./operating-projection.reducer";

const fact = (
  overrides: Partial<ProjectionFactInput> = {}
): ProjectionFactInput => ({
  id: "fact-1",
  projectId: "project-1",
  projectCode: "XM-001",
  projectName: "一号项目",
  sourceType: "owner_settlement",
  sourceBusinessId: "source-1",
  sourceVersion: 1,
  sourceBusinessCode: "YS-001",
  occurredAt: "2026-01-10T00:00:00.000Z",
  confirmedAt: "2026-01-11T00:00:00.000Z",
  affiliateBusinessPartyVersionId: "enterprise-v1",
  affiliateNameSnapshot: "施工企业甲",
  factKind: "owner_settlement",
  operatingLevel: "project",
  evidenceLevel: "A",
  amountCents: 0n,
  direction: "neutral",
  sourceSnapshot: {},
  entryKind: "original",
  impacts: [],
  ...overrides
});

describe("经营金额双协议", () => {
  it("历史收入与四位新业主正负结算同口径，流式和直读不改变银行资金或合同承诺", () => {
    const legacy = fact({ id: "historical", amountCents: 6000n, impacts: [
      { id: "legacy-income", impactKind: "confirmed_income", direction: "increase", amountCents: 6000n },
      { id: "legacy-receivable", impactKind: "receivable_increase", direction: "increase", amountCents: 6000n }
    ] });
    const settlement = (id: string, amountYuan: string, direction: "increase" | "decrease"): ProjectionV2FactInput => ({
      ...fact({ id, sourceType: "project_owner_settlement_entry", direction: direction === "increase" ? "inflow" : "outflow" }),
      numericProtocolVersion: 2,
      amountCents: null,
      amountYuan,
      impacts: (["confirmed_income", direction === "increase" ? "receivable_increase" : "receivable_decrease"] as const)
        .map(impactKind => ({ id: `${id}-${impactKind}`, impactKind, direction, numericProtocolVersion: 2, amountCents: null, amountYuan }))
    });
    const rows = [legacy, settlement("positive", "10.0001", "increase"), settlement("negative", "0.0001", "decrease")];
    const context = { numericProtocolVersion: 2 as const, scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] },
      readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", riskByProject: [] };
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of rows) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const direct = reduceOperatingProjection({ ...context, facts: rows });
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    expect(paged.operating).toEqual(direct.operating);
    expect(paged.operating).toMatchObject({
      confirmedIncomeCents: null, confirmedIncomeYuan: "70.0000",
      receivableCents: null, receivableYuan: "70.0000"
    });
    expect(paged.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(paged.commitments.contractCommitmentYuan).toBe("0.0000");
  });

  it("preserves signed settlement cost and internal receivable while folding whole-cent payable separately", () => {
    const company = { kind: "participating_company", id: "company-v1" };
    const legacy = fact({
      id: "baseline", amountCents: 101n, factKind: "downstream_settlement", costBearingCompanySubject: company,
      sourceSnapshot: { contractId: "contract-1", contractRelationship: "inside" },
      impacts: [
        { id: "baseline-cost", impactKind: "confirmed_cost", direction: "increase", amountCents: 101n },
        { id: "baseline-payable", impactKind: "payable_increase", direction: "increase", amountCents: 101n }
      ]
    });
    const signed = (id: string, signedAmountYuan: string, relationship: "inside" | "outside" | "upward",
      cumulativeBeforeYuan: string, cumulativeAfterYuan: string, payableDeltaCents = "0"): ProjectionV2FactInput => {
      const amountYuan = signedAmountYuan.replace(/^-/, "");
      const direction = signedAmountYuan.startsWith("-") ? "decrease" : "increase";
      return {
        ...fact({ id, sourceType: "signed_contract_settlement", factKind: "downstream_settlement",
          ...(relationship === "upward" ? { operatingLevel: "participating_company", creditorSubject: company,
            debtorSubject: { kind: "construction_enterprise", id: "enterprise-v1" } } : { costBearingCompanySubject: company }),
          sourceSnapshot: { formalStatus: "confirmed",
            contractKind: relationship === "inside" ? "downstream" : relationship === "outside" ? "outside_fact" : "upward",
            relationship, contractId: relationship === "inside" ? "contract-1" : relationship, signedAmountYuan,
            operatingNumericFacts: { protocolVersion: 2, cumulativeBeforeYuan, cumulativeAfterYuan, payableDeltaCents }
          }
        }),
        numericProtocolVersion: 2, amountCents: null, amountYuan,
        impacts: [
          { id: `${id}-primary`, numericProtocolVersion: 2, amountCents: null, amountYuan, direction,
            impactKind: relationship === "upward" ? "receivable_increase" : "confirmed_cost",
            ...(relationship === "upward" ? { subjectKind: company.kind, subjectId: company.id, subjectRole: "creditor",
              impactSnapshot: { relationship, projectConsolidation: "exclude_internal" } } : {}) },
          ...(payableDeltaCents === "0" ? [] : [{
            id: `${id}-payable`, numericProtocolVersion: 2 as const, amountCents: null, amountYuan: "0.0100",
            direction: "decrease", impactKind: "payable_decrease"
          }])
        ]
      };
    };
    const facts = [legacy,
      signed("first-half", "-0.0050", "inside", "1.0100", "1.0050"),
      signed("second-half", "-0.0050", "inside", "1.0050", "1.0000", "-1"),
      signed("sub-cent", "-0.0001", "inside", "1.0000", "0.9999"),
      signed("outside", "0.0020", "outside", "0.0000", "0.0020"),
      signed("upward", "-0.0001", "upward", "1.0000", "0.9999")];
    const context = { numericProtocolVersion: 2 as const, scope: { kind: "project" as const, projectIds: ["project-1"] },
      cutoffAt: "2026-10-19T00:00:00.000Z", readAt: "2026-10-19T00:00:00.000Z", riskByProject: [] };
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of facts) {
      stream.startFacts([row]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const direct = reduceOperatingProjection({ ...context, facts });
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    for (const result of [direct, paged]) {
      expect(result.operating).toMatchObject({ confirmedCostCents: null, confirmedCostYuan: "1.0019",
        payableCents: "100", confirmedIncomeYuan: "0.0000", receivableYuan: "0.0000",
        internalReceivableCents: null, internalReceivableYuan: "-0.0001" });
      expect(result.relationshipTotals).toEqual(expect.arrayContaining([
        expect.objectContaining({ relationship: "inside", confirmedCostYuan: "0.9999", payableCents: "100" }),
        expect.objectContaining({ relationship: "outside", confirmedCostYuan: "0.0020", payableCents: "0" }),
        expect.objectContaining({ relationship: "upward", confirmedCostYuan: "0.0000", receivableYuan: "-0.0001" })
      ]));
      expect(result.contractDrilldown).toContainEqual({ contractKey: "contract-1", settledCents: "100", paidCents: "0", unpaidCents: "100" });
      expect(result.profitAndLoss.currentOperatingProfitYuan).toBe("-1.0019");
      expect(result.distribution.cashCeilingCents).toBe("0");
      expect(result.actualFunds.confirmedProjectInflowsCents).toBe("0");
      expect(result.costAttribution.byBearingCompany).toContainEqual(expect.objectContaining({ id: "company-v1", costYuan: "1.0019" }));
    }
    expect(direct.details).toEqual(expect.arrayContaining([
      expect.objectContaining({ impactId: "second-half-primary", signedImpactYuan: "-0.0050" }),
      expect.objectContaining({ impactId: "second-half-payable", signedImpactYuan: "-0.0100" }),
      expect.objectContaining({ impactId: "upward-primary", signedImpactYuan: "-0.0001", subjectId: "company-v1" })
    ]));
    const companyView = reduceOperatingProjection({ ...context, facts,
      scope: { ...context.scope, kind: "company", filters: { companyEntityId: "company-v1", contractRelationship: "upward" } } });
    expect(companyView.operating).toMatchObject({ receivableYuan: "-0.0001", confirmedCostYuan: "0.0000", payableCents: "0" });
  });

  it.each(["inside", "upward"] as const)("reads totals larger than one stored signed settlement (%s)", relationship => {
    const amountYuan = "60000000000000000000.0001";
    const totalYuan = "120000000000000000000.0002";
    const upward = relationship === "upward";
    const creditor = { kind: "participating_company", id: "company-v1" };
    const facts: ProjectionV2FactInput[] = ["first", "second"].map((id, index) => ({
      ...fact({
        id, sourceType: "signed_contract_settlement", factKind: "downstream_settlement",
        sourceBusinessId: id, operatingLevel: upward ? "participating_company" : "project",
        ...(upward ? { creditorSubject: creditor, debtorSubject: { kind: "construction_enterprise", id: "enterprise-v1" } }
          : { costBearingCompanySubject: creditor }),
        sourceSnapshot: {
          formalStatus: "confirmed", relationship, contractId: "contract-1",
          contractKind: upward ? "upward" : "downstream", signedAmountYuan: amountYuan,
          operatingNumericFacts: {
            protocolVersion: 2, cumulativeBeforeYuan: index === 0 ? "0.0000" : amountYuan,
            cumulativeAfterYuan: index === 0 ? amountYuan : totalYuan,
            payableDeltaCents: upward ? "0" : "6000000000000000000000"
          }
        }
      }),
      numericProtocolVersion: 2, amountCents: null, amountYuan,
      impacts: [
        { id: `${id}-primary`, numericProtocolVersion: 2, amountCents: null, amountYuan, direction: "increase",
          impactKind: upward ? "receivable_increase" : "confirmed_cost",
          ...(upward ? { subjectKind: creditor.kind, subjectId: creditor.id,
            impactSnapshot: { relationship: "upward", projectConsolidation: "exclude_internal" } } : {}) },
        ...(!upward ? [
          { id: `${id}-payable`, numericProtocolVersion: 2 as const, amountCents: null, amountYuan: "60000000000000000000.0000",
            direction: "increase", impactKind: "payable_increase" }
        ] : [])
      ]
    }));
    const context = { numericProtocolVersion: 2 as const, scope: { kind: "project" as const, projectIds: ["project-1"] },
      cutoffAt: "2026-10-19T00:00:00.000Z", readAt: "2026-10-19T00:00:00.000Z", riskByProject: [] };
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of facts) {
      stream.startFacts([row]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const direct = reduceOperatingProjection({ ...context, facts });
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    for (const projection of [direct, paged]) {
      const aggregate = toOperatingProjectionAggregate(projection);
      expect(aggregate.integrity.moneyComplete).toBe(true);
      expect(aggregate.evidence.A).toMatchObject({ factCount: 2, amountYuan: totalYuan });
      expect(aggregate.sources).toContainEqual(expect.objectContaining({
        sourceTypeLabel: "已签结算", factCount: 2, impactCount: upward ? 2 : 4,
        amountYuan: upward ? totalYuan : "240000000000000000000.0002"
      }));
      if (upward) {
        expect(aggregate.operating).toMatchObject({ internalReceivableCents: null, internalReceivableYuan: totalYuan,
          receivableYuan: "0.0000", confirmedCostYuan: "0.0000", payableCents: "0" });
        expect(aggregate.relationshipTotals).toContainEqual(expect.objectContaining({ relationship, receivableYuan: totalYuan }));
      } else {
        expect(aggregate.operating).toMatchObject({ confirmedCostCents: null, confirmedCostYuan: totalYuan,
          payableCents: "12000000000000000000000" });
        expect(aggregate.relationshipTotals).toContainEqual(expect.objectContaining({ relationship, confirmedCostYuan: totalYuan }));
        expect(aggregate.costAttribution.byBearingCompany).toContainEqual(expect.objectContaining({ id: creditor.id, costYuan: totalYuan }));
        expect(aggregate.profitAndLoss).toMatchObject({
          currentOperatingProfitYuan: "-120000000000000000000.0002",
          currentEstimatedProfitYuan: "-120000000000000000000.0002"
        });
        expect(aggregate.distribution).toMatchObject({
          cashCeilingCents: "0", projectedProfitCeilingCents: "-12000000000000000000001"
        });
        expect(aggregate.contractDrilldown).toContainEqual({ contractKey: "contract-1",
          settledCents: "12000000000000000000000", paidCents: "0", unpaidCents: "12000000000000000000000" });
      }
    }
    expect(direct.details.filter(row => row.impactId.endsWith("-primary")).map(row => row.signedImpactYuan))
      .toEqual([amountYuan, amountYuan]);
  });

  it.each(["decimal","legacy-uncapped"] as const)("%s所选追溯事实在直读与分页只累计一次",kind=>{
    const selected=kind==="decimal"?fact({id:"after-cutoff",sourceType:"contract_version",factKind:"downstream_contract",numericProtocolVersion:2,amountCents:null,amountYuan:"0.0050",confirmedAt:"2026-02-01T00:00:00.000Z",sourceSnapshot:{contractRelationship:"inside"},impacts:[{id:"selected-impact",impactKind:"contract_commitment_reference",numericProtocolVersion:2,amountCents:null,amountYuan:"0.0050",direction:"increase"}]} as never):fact({id:"after-cutoff",sourceType:"contract_version",factKind:"downstream_contract",amountCents:500n,confirmedAt:"2026-02-01T00:00:00.000Z",sourceSnapshot:{amountNature:"uncapped",contractRelationship:"inside"},impacts:[{id:"selected-impact",impactKind:"contract_commitment_reference",amountCents:500n,direction:"decrease"}]});
    const before=fact({id:"before-cutoff",sourceType:"contract_version",factKind:"downstream_contract",amountCents:0n,sourceSnapshot:{amountNature:"fixed"},impacts:[{id:"known-zero",impactKind:"contract_commitment_reference",amountCents:0n,direction:"increase"}]});
    const excluded=fact({id:"filtered-out",sourceType:"contract_economic_review",factKind:"downstream_contract",numericProtocolVersion:2,amountCents:null,amountYuan:"0.0010",confirmedAt:"2026-02-02T00:00:00.000Z",impacts:[{id:"excluded-impact",impactKind:"contract_commitment_reference",numericProtocolVersion:2,amountCents:null,amountYuan:"0.0010",direction:"decrease"}]} as never);
    const facts=[selected,before,excluded];
    for(const cutoffAt of ["2026-01-31T00:00:00.000Z","2026-03-01T00:00:00.000Z"]){
      const context={numericProtocolVersion:2 as const,scope:{kind:"project" as const,projectId:"project-1",projectIds:["project-1"],filters:{sourceType:"contract_version"}},readAt:"2026-03-01T00:00:00.000Z",cutoffAt,riskByProject:[]};
      const direct=reduceOperatingProjection({...context,facts});
      const stream=new OperatingProjectionStreamAccumulator(context);
      for(const row of facts){stream.startFacts([{...row,impacts:[]}]);stream.addImpacts(row.impacts.map(impact=>({...impact,factId:row.id})));stream.finishFacts();}
      const bounded=reduceOperatingProjection({...context,facts:[],...stream.result()});
      expect(bounded.asOf.retroactiveFactCount).toBe(cutoffAt.startsWith("2026-01")?1:0);
      expect(direct.asOf.retroactiveFactCount).toBe(bounded.asOf.retroactiveFactCount);
      expect(direct.details.filter(row=>row.confirmedAfterAsOf)).toHaveLength(cutoffAt.startsWith("2026-01")?1:0);
    }
  });
  it("V2直读与分页同样尊重旧uncapped状态及原非零差额，普通旧零仍已知",()=>{
    const facts=[fact({id:"uncapped",sourceType:"contract_version",factKind:"downstream_contract",amountCents:500n,sourceSnapshot:{amountNature:"uncapped",contractRelationship:"inside"},impacts:[{id:"old-impact",impactKind:"contract_commitment_reference",amountCents:500n,direction:"decrease"}]}),fact({id:"known-zero",sourceType:"contract_version",factKind:"downstream_contract",amountCents:0n,sourceSnapshot:{amountNature:"fixed",contractRelationship:"inside"},impacts:[{id:"zero-impact",impactKind:"contract_commitment_reference",amountCents:0n,direction:"increase"}]})];
    const context={scope:{kind:"project" as const,projectId:"project-1",projectIds:["project-1"]},readAt:"2026-10-19T00:00:00.000Z",cutoffAt:"2026-10-19T00:00:00.000Z",riskByProject:[]};
    const direct=reduceOperatingProjection({...context,numericProtocolVersion:2,facts});
    expect(direct.commitments).toMatchObject({contractCommitmentCents:null,contractCommitmentYuan:null,knownContractCommitmentYuan:"0.0000",unknownContractCommitmentCount:1});
    expect(direct.details.find(row=>row.factId==="uncapped")).toMatchObject({numericProtocolVersion:1,sourceAmountCents:"500",amountState:"unknown",signedImpactCents:null,signedImpactYuan:null});
    expect(direct.details.find(row=>row.factId==="known-zero")).toMatchObject({amountState:"known",signedImpactYuan:"0.0000"});
    expect(direct.relationshipTotals.find(row=>row.relationship==="inside")).toMatchObject({contractCommitmentCents:null,contractCommitmentYuan:null,unknownContractCommitmentCount:1});
    expect(direct.evidence.A.unknownCount).toBe(1);
    const stream=new OperatingProjectionStreamAccumulator({...context,numericProtocolVersion:2});
    for(const row of facts){stream.startFacts([{...row,impacts:[]}]);stream.addImpacts(row.impacts.map(impact=>({...impact,factId:row.id})));stream.finishFacts();}
    const bounded=reduceOperatingProjection({...context,numericProtocolVersion:2,facts:[],...stream.result()});
    expect(bounded.commitments).toEqual(direct.commitments);
    expect(reduceOperatingProjection({...context,facts}).commitments.contractCommitmentCents).toBe("-500");
  });
  it("原分2元与两笔0.0050元承诺精确聚合为2.0100元且不冒充分合计", () => {
    const facts = [fact({ id: "legacy-contract", sourceType: "contract_version", factKind: "downstream_contract", amountCents: 200n, sourceSnapshot: { contractRelationship: "inside" }, impacts: [{ id: "legacy-commitment", impactKind: "contract_commitment_reference", amountCents: 200n, direction: "increase" }] }), ...["one", "two"].map(id => fact({ id, sourceType: "contract_version", factKind: "downstream_contract", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0050", sourceSnapshot: { contractRelationship: "inside" }, impacts: [{ id: `impact-${id}`, impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0050", direction: "increase" }] } as never))];
    const result = reduceOperatingProjection({ numericProtocolVersion: 2, scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts, riskByProject: [] }) as unknown as { commitments: { contractCommitmentCents: string | null; contractCommitmentYuan: string | null; knownContractCommitmentYuan: string; unknownContractCommitmentCount: number }; operating: { confirmedCostCents: string } };
    expect(result).toMatchObject({ schema: "operating_projection/V2", numericProtocolVersion: 2 });
    expect(result.commitments).toMatchObject({ contractCommitmentCents: null, contractCommitmentYuan: "2.0100", knownContractCommitmentYuan: "2.0100", unknownContractCommitmentCount: 0 });
    expect(result.operating.confirmedCostCents).toBe("0");
  });
  it("分页经营聚合保留两笔四位合同承诺，不在页间丢失精度", () => {
    const accumulator = new OperatingProjectionStreamAccumulator({ scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"] }, cutoffAt: "2026-10-19T00:00:00.000Z", numericProtocolVersion: 2 } as never);
    for (const id of ["page-one", "page-two"]) {
      accumulator.startFacts([fact({ id, sourceType: "contract_version", factKind: "downstream_contract", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0050", sourceSnapshot: { contractRelationship: "inside" } } as never)]);
      accumulator.addImpacts([{ factId: id, id: `impact-${id}`, impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0050", direction: "increase" } as never]);
      accumulator.finishFacts();
    }
    const result = reduceOperatingProjection({ numericProtocolVersion: 2, scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts: [], riskByProject: [], ...accumulator.result() });
    expect(result.schema).toBe("operating_projection/V2");
    expect(result.commitments.contractCommitmentYuan).toBe("0.0100");
    expect(result.commitments.contractCommitmentCents).toBeNull();
    expect(result.evidence.A).toMatchObject({ factCount: 2, amountCents: null, amountYuan: "0.0100" });
  });

  it("按同一精度合并一次履约成本，付款不影响成本或利润", () => {
    const basis = { scope: { kind: "project" as const, projectIds: ["project-1"] },
      readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", riskByProject: [] };
    const completion = fact({ id: "completion", sourceType: "contract_work_completion", factKind: "expense",
      numericProtocolVersion: 2, amountCents: null, amountYuan: "100.0123",
      impacts: [{ id: "cost", impactKind: "confirmed_cost", numericProtocolVersion: 2, amountCents: null,
        amountYuan: "100.0123", direction: "increase", costCategoryCode: "other_project_cost" }] } as never);
    const payment = fact({ id: "payment", sourceType: "payment_execution", factKind: "downstream_payment",
      impacts: [{ id: "payable", impactKind: "payable_decrease", amountCents: 2500n, direction: "decrease" }] });
    const direct = reduceOperatingProjection({ ...basis, numericProtocolVersion: 2, facts: [completion, payment] });
    const stream = new OperatingProjectionStreamAccumulator({ ...basis, numericProtocolVersion: 2 });
    stream.startFacts([completion, payment]);
    stream.addImpacts([{ ...completion.impacts[0], factId: completion.id }, { ...payment.impacts[0], factId: payment.id }]);
    stream.finishFacts();
    const paged = reduceOperatingProjection({ ...basis, numericProtocolVersion: 2, facts: [], ...stream.result() });
    for (const result of [direct, paged]) {
      expect(result.operating).toMatchObject({ confirmedCostCents: null, confirmedCostYuan: "100.0123" });
      expect(result.profitAndLoss.currentOperatingProfitYuan).toBe("-100.0123");
      expect(result.sourceDrilldown).toContainEqual(expect.objectContaining({
        sourceType: "contract_work_completion", impactCount: 1, amountYuan: "100.0123"
      }));
    }
  });

  const reimbursement = (
    id: string,
    requestedAmountYuan: string,
    lineAmounts: string[],
    companyPayableAmountCents: string,
    payableYuan?: string
  ): ProjectionV2FactInput => {
    const lines = lineAmounts.map((amountYuan, index) => ({ id: `${id}-line-${index}`, amountYuan }));
    const money = { numericProtocolVersion: 2 as const, amountCents: null, direction: "increase" };
    return {
      ...fact({
        id, sourceType: "expense_claim_approval", sourceBusinessId: id, factKind: "expense",
        direction: "outflow",
        sourceSnapshot: { claimType: "reimbursement", requestedAmountYuan, companyPayableAmountCents, reimbursementLines: lines },
        ...(payableYuan ? { costBearingCompanySubject: { kind: "participating_company", id: "company-1", name: "承担公司" } } : {})
      }),
      numericProtocolVersion: 2, amountCents: null, amountYuan: requestedAmountYuan,
      impacts: [
        ...lines.map(line => ({
          ...money, id: line.id, impactKind: "confirmed_cost", costCategoryCode: "project_daily_expense",
          amountYuan: line.amountYuan, impactSnapshot: { lineId: line.id }
        })),
        ...(payableYuan ? [{
          ...money, id: `${id}-payable`, impactKind: "payable_increase", subjectRole: "payee", amountYuan: payableYuan
        }] : [])
      ]
    };
  };
  const reimbursementContext = {
    numericProtocolVersion: 2 as const,
    scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] },
    readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", riskByProject: []
  };

  it("保留报销原始四位成本、归属和逐行明细，按分清偿应付且零应付仍确认成本", () => {
    const approved = reimbursement("approval", "100.0050", ["100.0000", "0.0050"], "10001", "100.0100");
    const noPayment = reimbursement("subcent", "0.0001", ["0.0001"], "0");
    const paid = fact({ id: "paid", sourceType: "expense_claim_payment_execution", factKind: "expense",
      impacts: [{ id: "paid-payable", impactKind: "payable_decrease", amountCents: 10001n, direction: "decrease" }] });
    const rows = [approved, noPayment, paid];
    const direct = reduceOperatingProjection({ ...reimbursementContext, facts: rows });
    const stream = new OperatingProjectionStreamAccumulator(reimbursementContext);
    for (const row of rows) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({ ...reimbursementContext, facts: [], ...stream.result() });
    for (const result of [direct, paged]) {
      expect(result.operating).toMatchObject({ confirmedCostCents: null, confirmedCostYuan: "100.0051", payableCents: "0" });
      expect(result.profitAndLoss.currentOperatingProfitYuan).toBe("-100.0051");
      expect(result.distribution.projectedProfitCeilingCents).toBe("-10001");
      expect(result.relationshipTotals.find(row => row.relationship === "non_contract"))
        .toMatchObject({ confirmedCostCents: null, confirmedCostYuan: "100.0051", payableCents: "0" });
      expect(result.costAttribution).toMatchObject({
        byBearingCompany: [{ id: "company-1", costCents: null, costYuan: "100.0050" }],
        unattributedCostCents: null, unattributedCostYuan: "0.0001"
      });
    }
    expect(direct.details.filter(row => row.sourceType === "expense_claim_approval").map(row => row.signedImpactYuan))
      .toEqual(["100.0000", "0.0050", "100.0100", "0.0001"]);
    expect(toOperatingProjectionPublicDetail(approved, approved.impacts[1], reimbursementContext.cutoffAt))
      .toMatchObject({ amountYuan: "0.0050", signedImpactYuan: "0.0050" });
  });

  it("利润可分配上限扣减新报销实付口径和四位成本", () => {
    const approved = reimbursement("new-payable", "1.0050", ["1.0050"], "101", "1.0100");
    const opening = fact({ id: "opening", impacts: [
      { id: "income", impactKind: "confirmed_income", amountCents: 1000n, direction: "increase" },
      { id: "cash", impactKind: "construction_enterprise_funds_increase", amountCents: 800n,
        direction: "increase", subjectKind: "construction_enterprise", subjectId: "enterprise-v1" }
    ] });
    const result = reduceOperatingProjection({ ...reimbursementContext, facts: [approved, opening] });
    expect(result.operating.payableCents).toBe("101");
    expect(result.distribution).toEqual({
      cashCeilingCents: "699", projectedProfitCeilingCents: "899", currentDistributableProfitCents: "699"
    });
  });

  it("公司视图只计已确认现金切片，全项目原费用和待归属差额保持四位", () => {
    const row = reimbursement("allocated", "8.0050", ["8.0050"], "801", "8.0100");
    row.costBearingCompanySubject = null;
    const [cost, payable] = row.impacts;
    const slices = [{ companyEntityVersionId: "company-version", companyName: "归属公司", amountCents: 300n }];
    const allocated = { ...cost, costBearingSlices: slices, publicCashCostAmountCents: 300n };
    const project = reduceOperatingProjection({
      ...reimbursementContext, facts: [{ ...row, impacts: [allocated, payable] }]
    });
    expect(project.operating.confirmedCostYuan).toBe("8.0050");
    expect(project.costAttribution).toMatchObject({
      byBearingCompany: [{ id: "company-version", costYuan: "3.0000" }],
      unattributedCostYuan: "5.0050", publicCashCostCents: "300"
    });

    const scope = { ...reimbursementContext.scope, filters: { companyEntityId: "company" } };
    const companyContext = { ...reimbursementContext, scope, companyEntityVersionIds: ["company-version"] };
    const selected = { ...allocated, projectedCostYuan: "3.0000" };
    const stream = new OperatingProjectionStreamAccumulator(companyContext);
    stream.startFacts([{ ...row, impacts: [] }]);
    stream.addImpacts([selected, payable].map(impact => ({ ...impact, factId: row.id })));
    stream.finishFacts();
    const company = reduceOperatingProjection({ ...companyContext, facts: [], ...stream.result() });
    expect(company.operating.confirmedCostYuan).toBe("3.0000");
    expect(company.costAttribution.unattributedCostYuan).toBe("0.0000");
    expect(toOperatingProjectionPublicDetail(row, selected, companyContext.cutoffAt).signedImpactYuan).toBe("3.0000");
  });

  it("即使分录数量正确也拒绝重复报销明细", () => {
    const row = reimbursement("duplicate", "0.0100", ["0.0050", "0.0050"], "1", "0.0100");
    const [first, , payable] = row.impacts;
    row.impacts = [first, { ...first, id: "another-row-for-same-line" }, payable];
    expect(() => reduceOperatingProjection({ ...reimbursementContext, facts: [row] })).toThrow(/重复/);
    const stream = new OperatingProjectionStreamAccumulator(reimbursementContext);
    stream.startFacts([{ ...row, impacts: [] }]);
    expect(() => stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })))).toThrow(/重复/);
  });

  it("V1读取不得误消费V2分页摘要后返回零承诺", () => {
    const accumulator = new OperatingProjectionStreamAccumulator({ scope: { kind: "project", projectIds: ["project-1"] }, cutoffAt: "2026-10-19T00:00:00.000Z", numericProtocolVersion: 2 });
    accumulator.startFacts([fact({ id: "unknown", sourceType: "contract_version", factKind: "downstream_contract", numericProtocolVersion: 2, amountCents: null, amountYuan: null } as never)]);
    accumulator.addImpacts([{ factId: "unknown", id: "unknown-impact", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: null, direction: "notice" }]);
    accumulator.finishFacts();
    expect(() => reduceOperatingProjection({ scope: { kind: "project", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts: [], riskByProject: [], ...accumulator.result() })).toThrow("新版经营读取入口");
  });

  it("未知合同承诺展示已知数与未知计数，仍按已确认收入减成本计算当前盈亏", () => {
    const result = reduceOperatingProjection({ numericProtocolVersion: 2, scope: { kind: "project", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts: [fact({ id: "income-cost", amountCents: 10000n, impacts: [{ id: "income", impactKind: "confirmed_income", amountCents: 10000n, direction: "increase" }, { id: "cost", impactKind: "confirmed_cost", amountCents: 3000n, direction: "increase", costCategoryCode: "material" }] }), fact({ id: "unknown", sourceType: "contract_version", factKind: "downstream_contract", numericProtocolVersion: 2, amountCents: null, amountYuan: null, impacts: [{ id: "unknown-impact", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: null, direction: "notice" }] } as never)], riskByProject: [] });
    expect(result.commitments).toMatchObject({ contractCommitmentCents: null, contractCommitmentYuan: null, knownContractCommitmentYuan: "0.0000", unknownContractCommitmentCount: 1 });
    expect(result.evidence.A.amountYuan).toBeNull();
    expect(result.evidence.A.knownSubtotalYuan).toBe("100.0000");
    expect(result.evidence.A.unknownCount).toBe(1);
    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("7000");
    expect(result.operating.confirmedCostCents).toBe("3000");
  });

  it("V2公开汇总限定收支完整性并中性提示未知合同参考金额", () => {
    const projection = reduceOperatingProjection({ numericProtocolVersion: 2, scope: { kind: "project", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts: [fact({ id: "income-cost", amountCents: 10000n, impacts: [{ id: "income", impactKind: "confirmed_income", amountCents: 10000n, direction: "increase" }, { id: "cost", impactKind: "confirmed_cost", amountCents: 3000n, direction: "increase", costCategoryCode: "material" }] }), fact({ id: "unknown", sourceType: "contract_version", factKind: "downstream_contract", numericProtocolVersion: 2, amountCents: null, amountYuan: null, impacts: [{ id: "unknown-impact", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: null, direction: "notice" }] } as never)], riskByProject: [] });
    const result = toOperatingProjectionAggregate(projection);
    expect(result.integrity).toMatchObject({ statusLabel: "已确认收支及资金金额完整", moneyComplete: true });
    expect(result.integrity.notices).toContain("合同参考金额含未知项（1项）；已知小计为0.0000元。");
    expect(result.commitments).toMatchObject({ contractCommitmentYuan: null, knownContractCommitmentYuan: "0.0000", unknownContractCommitmentCount: 1 });
    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("7000");
    expect(result.operating.confirmedIncomeCents).toBe("10000");
    expect(result.operating.confirmedCostCents).toBe("3000");
    expect(result.actualFunds.netProjectCashPositionCents).toBe("0");
  });

});

const reserveFact = (input: {
  id: string;
  entryId: string;
  impactId: string;
  amountCents: bigint;
  entryKind?: "establish" | "release";
  adjustsEntryId?: string;
  replacementImpacts?: Array<{
    operatingImpactEntryId: string;
    amountCents: string;
  }>;
  impactFingerprint?: string;
}): ProjectionFactInput => {
  const entryKind = input.entryKind ?? "establish";
  const fingerprint = `${input.entryId}-fingerprint`;
  return fact({
    id: input.id,
    sourceType: "project_necessary_expense_reserve_entry",
    sourceBusinessId: input.entryId,
    sourceBusinessCode: "BYFY-001",
    evidenceLevel: "A",
    amountCents: input.amountCents,
    operatingLevel: "construction_enterprise",
    sourceSnapshot: {
      schema: "project_necessary_expense_reserve_entry/V1",
      reserveId: "reserve-1",
      entryId: input.entryId,
      entryKind,
      ...(input.adjustsEntryId ? { adjustsEntryId: input.adjustsEntryId } : {}),
      amountCents: input.amountCents.toString(),
      evidenceLevel: "A",
      fingerprint,
      confirmedAt: "2026-01-11T00:00:00.000Z",
      economicIdentityKey: "economic-reserve-1",
      sourceIdentityKey: "source-reserve-1",
      sourceVersion: "1",
      businessCode: "BYFY-001",
      fundHolder: { kind: "construction_enterprise", id: "enterprise-v1" },
      replacementImpacts: input.replacementImpacts ?? []
    },
    impacts: [{
      id: input.impactId,
      impactKind: entryKind === "release"
        ? "necessary_expense_reserve_decrease"
        : "necessary_expense_reserve_increase",
      amountCents: input.amountCents,
      direction: entryKind === "release" ? "decrease" : "increase",
      subjectRole: "fund_holder",
      subjectKind: "construction_enterprise",
      subjectId: "enterprise-v1",
      impactSnapshot: {
        reserveId: "reserve-1",
        entryId: input.entryId,
        fingerprint: input.impactFingerprint ?? fingerprint,
        economicIdentityKey: "economic-reserve-1",
        sourceIdentityKey: "source-reserve-1"
      }
    }]
  });
};

const reserveSource = (input: {
  entryId: string;
  amountCents: bigint;
  entryKind?: "establish" | "release";
  adjustsEntryId?: string;
  replacementImpacts?: Array<{
    operatingImpactEntryId: string;
    amountCents: string;
  }>;
  fingerprint?: string;
}): ProjectionRestrictionSourceInput => ({
  sourceType: "project_necessary_expense_reserve_entry",
  entryId: input.entryId,
  projectId: "project-1",
  status: "confirmed",
  sourceVersion: 1,
  entryKind: input.entryKind ?? "establish",
  adjustsEntryId: input.adjustsEntryId,
  amountCents: input.amountCents,
  evidenceLevel: "A",
  fingerprint: input.fingerprint ?? `${input.entryId}-fingerprint`,
  confirmedAt: "2026-01-11T00:00:00.000Z",
  rootId: "reserve-1",
  businessCode: "BYFY-001",
  economicIdentityKey: "economic-reserve-1",
  sourceIdentityKey: "source-reserve-1",
  fundHolderKind: "construction_enterprise",
  fundHolderId: "enterprise-v1",
  replacements: (input.replacementImpacts ?? []).map((replacement) => ({
    operatingImpactEntryId: replacement.operatingImpactEntryId,
    amountCents: BigInt(replacement.amountCents)
  }))
});

describe("reduceOperatingProjection", () => {
  it("900收入、400表内、150表外、30其他成本；600对上结算不再计成本", () => {
    const facts = [
      fact({ id: "owner", sourceSnapshot: { contractRelationship: "owner" }, impacts: [{ id: "income", impactKind: "confirmed_income", amountCents: 900000000n, direction: "increase" }] }),
      fact({ id: "inside", sourceType: "settlement", sourceSnapshot: { signingSubjectType: "our_company", companyEntityVersionId: "company-v1" }, impacts: [{ id: "inside-cost", impactKind: "confirmed_cost", amountCents: 400000000n, direction: "increase" }] }),
      fact({ id: "outside", sourceType: "project_affiliate_settlement_fact", impacts: [{ id: "outside-cost", impactKind: "confirmed_cost", amountCents: 150000000n, direction: "increase" }] }),
      fact({ id: "upper", sourceType: "project_affiliate_settlement_fact", amountCents: 600000000n, sourceSnapshot: { affiliateCompanyContractId: "upper-contract" }, impacts: [{ id: "internal", impactKind: "contract_commitment_reference", amountCents: 0n, direction: "notice" }] }),
      fact({ id: "expense", sourceType: "expense_claim_approval", impacts: [{ id: "expense-cost", impactKind: "confirmed_cost", amountCents: 30000000n, direction: "increase" }] })
    ];
    const input = { scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] }, readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts, riskByProject: [] };
    const result = reduceOperatingProjection(input);
    expect(result.operating.confirmedCostCents).toBe("580000000");
    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("320000000");
    expect(result.relationshipTotals?.find((r) => r.relationship === "inside")?.confirmedCostCents).toBe("400000000");
    expect(result.relationshipTotals?.find((r) => r.relationship === "outside")?.confirmedCostCents).toBe("150000000");
    expect(result.relationshipTotals?.find((r) => r.relationship === "upward")?.confirmedCostCents).toBe("0");
  });

  it("recomputes project layers from signed impacts and eliminates internal carriers", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        impacts: [
          { id: "i-1", impactKind: "confirmed_income", amountCents: 1_000n, direction: "increase" },
          { id: "i-2", impactKind: "confirmed_cost", amountCents: 300n, direction: "increase" },
          { id: "i-3", impactKind: "construction_enterprise_funds_increase", amountCents: 800n, direction: "increase", subjectKind: "construction_enterprise", subjectId: "enterprise-v1" },
          { id: "i-4", impactKind: "company_project_funds_decrease", amountCents: 50n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-1" },
          { id: "i-5", impactKind: "payable_increase", amountCents: 200n, direction: "increase" },
          { id: "i-6", impactKind: "estimated_clearing_expense", amountCents: 40n, direction: "increase" },
          { id: "i-7", impactKind: "necessary_expense_reserve_increase", amountCents: 30n, direction: "increase" },
          { id: "i-8", impactKind: "project_disputed_funds_increase", amountCents: 20n, direction: "increase" },
          { id: "i-9", impactKind: "construction_enterprise_funds_freeze", amountCents: 10n, direction: "increase" },
          { id: "i-10", impactKind: "company_advance_for_project_increase", amountCents: 50n, direction: "increase" },
          { id: "i-11", impactKind: "temporary_profit_distribution", amountCents: 50n, direction: "increase" }
        ]
      }), fact({
        id: "internal-fact",
        sourceType: "fund_movement",
        sourceBusinessId: "movement-1",
        sourceBusinessCode: "ZJDD-001",
        factKind: "fund_movement",
        impacts: [
          { id: "internal-1", impactKind: "construction_enterprise_funds_decrease", amountCents: 100n, direction: "decrease" },
          { id: "internal-2", impactKind: "company_project_funds_increase", amountCents: 100n, direction: "increase", subjectKind: "participating_company", subjectId: "company-1" },
          { id: "internal-3", impactKind: "inter_subject_balance_increase", amountCents: 100n, direction: "increase" }
        ]
      })],
      riskByProject: [{
        projectId: "project-1",
        relationshipCompleteness: "coverage_incomplete",
        openPendingGrossCents: 100n,
        openCoveredCents: 75n,
        openUncoveredCents: 25n,
        continuedWithheldRetainedCents: 10n,
        coveredWithheldSources: [{
          openCoveredCents: 75n,
          continuedRetainedCents: 10n
        }],
        items: [{
          openAmountCents: 100n,
          openCoveredCents: 75n,
          openUncoveredCents: 25n,
          status: "open"
        }]
      }]
    });

    expect(result.profitAndLoss).toEqual({
      currentOperatingProfitCents: "700",
      estimatedClearingExpenseCents: "40",
      currentEstimatedProfitCents: "660",
      finalConfirmedProfitCents: null,
      finalConfirmable: false
    });
    expect(result.actualFunds).toEqual(expect.objectContaining({
      constructionEnterpriseFundsCents: "700",
      companyProjectFundsCents: "50",
      netProjectCashPositionCents: "750",
      nonNegativeUsableCashStartCents: "750"
    }));
    expect(result.restrictions).toEqual(expect.objectContaining({
      openCoveredReconciliationCents: "75",
      openUncoveredReconciliationCents: "25",
      continuedWithheldRetainedCents: "10"
    }));
    // 750 - (200 + 40 + 30 + 20 + 10 + 25 + 50 + 50) = 325.
    expect(result.distribution).toEqual({
      cashCeilingCents: "325",
      projectedProfitCeilingCents: "610",
      currentDistributableProfitCents: "325"
    });
    expect(result.impactTotalsByKind.confirmed_income).toBe("1000");
    expect(result.impactTotalsByKind.inter_subject_balance_increase).toBe("100");
  });

  it("counts A/B/C evidence, keeps C gaps non-financial, and marks retroactive facts", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-03-10T00:00:00.000Z",
      cutoffAt: "2026-02-01T15:59:59.999Z",
      facts: [
        fact({ evidenceLevel: "A", amountCents: 100n }),
        fact({ id: "fact-b", sourceBusinessId: "source-b", evidenceLevel: "B", amountCents: 200n }),
        fact({
          id: "fact-c",
          sourceBusinessId: "source-c",
          evidenceLevel: "C",
          amountCents: 999n,
          confirmedAt: "2026-03-01T00:00:00.000Z",
          factKind: "historical_gap",
          impacts: [{ id: "gap-cost", impactKind: "confirmed_cost", amountCents: 999n, direction: "increase" }]
        })
      ],
      riskByProject: []
    });

    expect(result.evidence).toEqual(expect.objectContaining({
      A: { factCount: 1, amountCents: "100" },
      B: { factCount: 1, amountCents: "200" },
      C: { factCount: 1, amountCents: "999" },
      gapFactCount: 1,
      gapAmountCents: "999"
    }));
    expect(result.asOf.retroactiveFactCount).toBe(1);
    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("0");
    expect(result.integrity.moneyComplete).toBe(true);
  });

  it.each(["legacy_unmodeled", "integrity_conflict"] as const)(
    "fails closed for risk-sensitive money on %s reconciliation",
    (relationshipCompleteness) => {
      const result = reduceOperatingProjection({
        scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
        readAt: "2026-09-11T00:00:00.000Z",
        cutoffAt: "2026-09-11T00:00:00.000Z",
        facts: [fact({ impacts: [{ id: "cash", impactKind: "construction_enterprise_funds_increase", amountCents: 500n, direction: "increase" }] })],
        riskByProject: [{
          projectId: "project-1",
          relationshipCompleteness,
          openPendingGrossCents: null,
          openCoveredCents: null,
          openUncoveredCents: null,
          continuedWithheldRetainedCents: null,
          coveredWithheldSources: [],
          items: []
        }]
      });

      expect(result.restrictions.openUncoveredReconciliationCents).toBeNull();
      expect(result.distribution).toEqual({
        cashCeilingCents: null,
        projectedProfitCeilingCents: "0",
        currentDistributableProfitCents: null
      });
      expect(result.integrity.moneyComplete).toBe(false);
    }
  );

  it("fails closed when #275 aggregate risk cannot be reconciled to its public breakdown", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [{
        projectId: "project-1",
        relationshipCompleteness: "coverage_incomplete",
        openPendingGrossCents: 100n,
        openCoveredCents: 75n,
        openUncoveredCents: 25n,
        continuedWithheldRetainedCents: 10n,
        coveredWithheldSources: [{
          openCoveredCents: 75n,
          continuedRetainedCents: 10n
        }],
        items: [{
          openAmountCents: 99n,
          openCoveredCents: 75n,
          openUncoveredCents: 24n,
          status: "open"
        }]
      }]
    });

    expect(result.integrity.moneyComplete).toBe(false);
    expect(result.integrity.notices).toContain(
      "待核对风险汇总与逐项明细不一致，风险敏感金额不得展示。"
    );
    expect(result.restrictions.openPendingReconciliationGrossCents).toBeNull();
    expect(result.restrictions.relationshipCompleteness).toBe("integrity_conflict");
    expect(result.clearingRiskDetails).toEqual([]);
    expect(result.clearingRiskSourceDrilldown).toEqual([]);
    expect(toOperatingProjectionAggregate(result).sources).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceTypeLabel: "施工企业清分" })
      ])
    );
    expect(result.distribution.cashCeilingCents).toBeNull();
  });

  it("fails closed when #275 covered-source totals disagree with the aggregate", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [{
        projectId: "project-1",
        relationshipCompleteness: "coverage_incomplete",
        openPendingGrossCents: 100n,
        openCoveredCents: 75n,
        openUncoveredCents: 25n,
        continuedWithheldRetainedCents: 10n,
        coveredWithheldSources: [{
          openCoveredCents: 74n,
          continuedRetainedCents: 10n
        }],
        items: [{
          openAmountCents: 100n,
          openCoveredCents: 75n,
          openUncoveredCents: 25n,
          status: "open"
        }]
      }]
    });

    expect(result.integrity.moneyComplete).toBe(false);
    expect(result.restrictions.relationshipCompleteness).toBe("integrity_conflict");
    expect(result.restrictions.openCoveredReconciliationCents).toBeNull();
    expect(result.clearingRiskDetails).toEqual([]);
    expect(result.clearingRiskSourceDrilldown).toEqual([]);
  });

  it("fails closed on unknown impact metadata instead of treating it as zero", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        evidenceLevel: "Z",
        impacts: [{ id: "unknown", impactKind: "unknown_impact", amountCents: 10n, direction: "sideways" }]
      })],
      riskByProject: []
    });

    expect(result.integrity.moneyComplete).toBe(false);
    expect(result.integrity.notices).toEqual(expect.arrayContaining([
      expect.stringContaining("未识别的凭证等级"),
      expect.stringContaining("未识别的经营记录")
    ]));
    expect(result.distribution.currentDistributableProfitCents).toBeNull();
  });

  it("applies source and cost-category filters to detail, summary, and drill-down together", () => {
    const result = reduceOperatingProjection({
      scope: {
        kind: "project",
        projectIds: ["project-1"],
        projectId: "project-1",
        filters: { sourceType: "expense_claim", costCategoryCode: "project_management" }
      },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        sourceType: "expense_claim",
        sourceBusinessId: "expense-1",
        sourceBusinessCode: "BX-001",
        factKind: "expense",
        impacts: [
          { id: "management", impactKind: "confirmed_cost", amountCents: 80n, direction: "increase", costCategoryCode: "project_management" },
          { id: "material", impactKind: "confirmed_cost", amountCents: 20n, direction: "increase", costCategoryCode: "material" }
        ]
      }), fact({ sourceType: "other_source", sourceBusinessId: "other", sourceBusinessCode: "QT-001" })],
      riskByProject: []
    });

    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("-80");
    expect(result.details).toHaveLength(1);
    expect(result.sourceDrilldown).toEqual([expect.objectContaining({
      sourceType: "expense_claim",
      sourceBusinessId: "expense-1",
      signedImpactCents: "80"
    })]);
  });

  it("publishes execution totals by public source reference for compatibility readers", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        sourceType: "payment_execution",
        sourceBusinessId: "execution-1",
        sourceSnapshot: { paymentRequestId: "payment-1" },
        impacts: [{
          id: "cash-out",
          impactKind: "company_project_funds_decrease",
          amountCents: 120n,
          direction: "decrease"
        }]
      })],
      riskByProject: []
    });

    expect(result.sourceReferenceTotals).toEqual([{
      sourceReferenceId: "payment-1",
      confirmedProjectOutflowCents: "120"
    }]);
  });

  it("keeps notice-only contract commitments monetary without treating invoice references as cash", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        factKind: "downstream_contract",
        amountCents: 500n,
        impacts: [
          {
            id: "commitment",
            impactKind: "contract_commitment_reference",
            amountCents: 500n,
            direction: "notice"
          },
          {
            id: "invoice",
            impactKind: "invoice_reference",
            amountCents: 300n,
            direction: "notice"
          }
        ]
      })],
      riskByProject: []
    });

    expect(result.integrity.moneyComplete).toBe(true);
    expect(result.commitments.contractCommitmentCents).toBe("500");
    expect(result.details.map((detail) => detail.signedImpactCents)).toEqual(["500", null]);
    expect(result.actualFunds.netProjectCashPositionCents).toBe("0");
  });

  it("matches company-version aliases per impact without widening the whole fact", () => {
    const result = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: ["project-1"],
        companyEntityId: "company-entity-1",
        filters: { companyEntityId: "company-entity-1" }
      },
      companyEntityVersionIds: ["company-version-1"],
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        sourceType: "project_cash_restriction",
        subjectReferences: [
          { kind: "participating_company", id: "company-version-1" },
          { kind: "construction_enterprise", id: "enterprise-v1" }
        ],
        impacts: [
          {
            id: "company-impact",
            impactKind: "company_advance_for_project_increase",
            amountCents: 50n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "company-version-1"
          },
          {
            id: "enterprise-impact",
            impactKind: "construction_enterprise_funds_freeze",
            amountCents: 20n,
            direction: "increase",
            subjectKind: "construction_enterprise",
            subjectId: "enterprise-v1"
          }
        ]
      })],
      riskByProject: []
    });

    expect(result.details).toEqual([
      expect.objectContaining({
        impactId: "company-impact",
        subjectId: "company-version-1"
      })
    ]);
    expect(result.actualFunds.companyAdvanceForProjectCents).toBe("50");
    expect(result.restrictions.constructionEnterpriseFrozenFundsCents).toBe("0");
  });

  it("computes usable cash only from holders selected by the company filter", () => {
    const result = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: ["project-1"],
        companyEntityId: "company-a",
        filters: { companyEntityId: "company-a" }
      },
      companyEntityVersionIds: ["company-a-v1"],
      holderAliases: [
        { projectId: "project-1", kind: "participating_company", id: "company-a-v1", canonicalId: "company-a" },
        { projectId: "project-1", kind: "participating_company", id: "company-b-v1", canonicalId: "company-b" }
      ],
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        impacts: [
          { id: "company-a-cash", impactKind: "company_project_funds_increase", amountCents: 80n, direction: "increase", subjectKind: "participating_company", subjectId: "company-a-v1" },
          { id: "company-b-cash", impactKind: "company_project_funds_increase", amountCents: 120n, direction: "increase", subjectKind: "participating_company", subjectId: "company-b-v1" }
        ]
      })],
      riskByProject: []
    });

    expect(result.actualFunds.companyProjectFundsCents).toBe("80");
    expect(result.actualFunds.nonNegativeUsableCashStartCents).toBe("80");
  });

  it("deduplicates holder aliases deterministically and rejects conflicting canonical mappings", () => {
    const duplicate = {
      projectId: "project-1",
      kind: "participating_company" as const,
      id: "company-version-1",
      canonicalId: "company-1"
    };
    expect(() => reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [],
      holderAliases: [duplicate, duplicate]
    })).not.toThrow();

    const conflicting = [
      duplicate,
      { ...duplicate, canonicalId: "company-2" }
    ];
    expect(() => reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [],
      holderAliases: conflicting
    })).toThrow(ProjectionResourceBudgetExceededError);
    expect(() => new OperatingProjectionStreamAccumulator({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      cutoffAt: "2026-09-11T00:00:00.000Z",
      holderAliases: conflicting,
      maxHolderAliases: 10
    })).toThrow(ProjectionResourceBudgetExceededError);
  });

  it("keeps C-level cash outside holder balances and distribution", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      holderAliases: [{
        projectId: "project-1",
        kind: "construction_enterprise",
        id: "enterprise-v1",
        canonicalId: "enterprise-v1"
      }],
      facts: [fact({
        evidenceLevel: "C",
        amountCents: 500n,
        impacts: [{
          id: "c-level-cash",
          impactKind: "construction_enterprise_funds_increase",
          amountCents: 500n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      })],
      riskByProject: []
    });

    expect(result.actualFunds.constructionEnterpriseFundsCents).toBe("0");
    expect(result.actualFunds.nonNegativeUsableCashStartCents).toBe("0");
    expect(result.distribution.cashCeilingCents).toBe("0");
  });

  it("derives the default business date in China Standard Time", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-10T17:00:00.000Z",
      cutoffAt: "2026-09-10T17:00:00.000Z",
      facts: [],
      riskByProject: []
    });

    expect(result.asOf.businessDate).toBe("2026-09-11");
  });

  it("keeps distinct source types separate even when their display labels fall back", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [
        fact({
          id: "source-a-fact",
          sourceType: "future_source_a",
          sourceBusinessId: "source-a",
          impacts: [{ id: "source-a-impact", impactKind: "confirmed_income", amountCents: 10n, direction: "increase" }]
        }),
        fact({
          id: "source-b-fact",
          sourceType: "future_source_b",
          sourceBusinessId: "source-b",
          impacts: [{ id: "source-b-impact", impactKind: "confirmed_income", amountCents: 20n, direction: "increase" }]
        })
      ],
      riskByProject: []
    });

    const fallbackSources = result.sourceDrilldown.filter(
      (row) => row.sourceTypeLabel === "其他正式来源"
    );
    expect(fallbackSources).toHaveLength(2);
    expect(toOperatingProjectionAggregate(result).sources).toHaveLength(2);
    expect(result.operating.confirmedIncomeCents).toBe("30");
  });

  it("does not double-deduct one holder's negative cash from another holder's usable cash", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [fact({
        amountCents: 1_000n,
        impacts: [
          { id: "income", impactKind: "confirmed_income", amountCents: 1_000n, direction: "increase" },
          { id: "enterprise-cash", impactKind: "construction_enterprise_funds_increase", amountCents: 100n, direction: "increase", subjectKind: "construction_enterprise", subjectId: "enterprise-v1" },
          { id: "company-a-cash", impactKind: "company_project_funds_increase", amountCents: 80n, direction: "increase", subjectKind: "participating_company", subjectId: "company-a" },
          { id: "company-b-cash", impactKind: "company_project_funds_decrease", amountCents: 60n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-b" },
          { id: "company-b-advance", impactKind: "company_advance_for_project_increase", amountCents: 60n, direction: "increase", subjectKind: "participating_company", subjectId: "company-b" }
        ]
      })],
      riskByProject: []
    });

    expect(result.actualFunds).toEqual(expect.objectContaining({
      companyProjectFundsCents: "20",
      netProjectCashPositionCents: "120",
      nonNegativeUsableCashStartCents: "180",
      companyAdvanceForProjectCents: "60"
    }));
    expect(result.distribution.cashCeilingCents).toBe("120");
    expect(result.distribution.currentDistributableProfitCents).toBe("120");
  });

  it("validates #279 restriction source contracts and fails closed on drift, replacement overage, or holder overdraw", () => {
    const cashFact = fact({
      id: "cash-fact",
      sourceBusinessId: "cash-source",
      amountCents: 200n,
      impacts: [
        { id: "income", impactKind: "confirmed_income", amountCents: 200n, direction: "increase" },
        { id: "cash", impactKind: "construction_enterprise_funds_increase", amountCents: 100n, direction: "increase", subjectKind: "construction_enterprise", subjectId: "enterprise-v1" }
      ]
    });
    const holderAliases = [{
      projectId: "project-1",
      kind: "construction_enterprise" as const,
      id: "enterprise-v1",
      canonicalId: "enterprise-v1"
    }];
    const project = (
      facts: ProjectionFactInput[],
      restrictionSources: ProjectionRestrictionSourceInput[]
    ) => reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [cashFact, ...facts],
      riskByProject: [],
      holderAliases,
      restrictionSources
    });

    const validEntry = reserveFact({
      id: "reserve-fact",
      entryId: "reserve-entry-1",
      impactId: "reserve-impact-1",
      amountCents: 30n
    });
    const valid = project([validEntry], [reserveSource({
      entryId: "reserve-entry-1",
      amountCents: 30n
    })]);
    expect(valid.integrity.moneyComplete).toBe(true);
    expect(valid.restrictions.necessaryExpenseReserveCents).toBe("30");
    expect(valid.distribution.currentDistributableProfitCents).toBe("70");

    const driftEntry = reserveFact({
      id: "reserve-drift-fact",
      entryId: "reserve-drift-entry",
      impactId: "reserve-drift-impact",
      amountCents: 30n
    });
    const fingerprintDrift = project([driftEntry], [reserveSource({
      entryId: "reserve-drift-entry",
      amountCents: 30n,
      fingerprint: "authoritative-source-drift"
    })]);
    expect(fingerprintDrift.integrity.moneyComplete).toBe(false);
    expect(fingerprintDrift.restrictions.relationshipCompleteness).toBe("integrity_conflict");
    expect(fingerprintDrift.distribution.currentDistributableProfitCents).toBeNull();

    const targetFact = fact({
      id: "target-fact",
      sourceBusinessId: "target-source",
      sourceType: "expense_claim",
      impacts: [{
        id: "target-cost",
        impactKind: "confirmed_cost",
        amountCents: 20n,
        direction: "increase"
      }]
    });
    const originalEntry = reserveFact({
        id: "reserve-original-fact",
        entryId: "reserve-original-entry",
        impactId: "reserve-original-impact",
        amountCents: 30n
      });
    const replacementImpacts = [{
      operatingImpactEntryId: "target-cost",
      amountCents: "31"
    }];
    const releaseEntry = reserveFact({
        id: "reserve-release-fact",
        entryId: "reserve-release-entry",
        impactId: "reserve-release-impact",
        amountCents: 30n,
        entryKind: "release",
        adjustsEntryId: "reserve-original-entry",
        replacementImpacts
      });
    const replacementOverage = project(
      [targetFact, originalEntry, releaseEntry],
      [
        reserveSource({
          entryId: "reserve-original-entry",
          amountCents: 30n
        }),
        reserveSource({
          entryId: "reserve-release-entry",
          amountCents: 30n,
          entryKind: "release",
          adjustsEntryId: "reserve-original-entry",
          replacementImpacts
        })
      ]
    );
    expect(replacementOverage.integrity.moneyComplete).toBe(false);
    expect(replacementOverage.integrity.notices).toEqual(expect.arrayContaining([
      expect.stringContaining("替代金额超过释放金额")
    ]));

    const overdrawEntry = reserveFact({
      id: "reserve-overdraw-fact",
      entryId: "reserve-overdraw-entry",
      impactId: "reserve-overdraw-impact",
      amountCents: 120n
    });
    const holderOverdraw = project([overdrawEntry], [reserveSource({
      entryId: "reserve-overdraw-entry",
      amountCents: 120n
    })]);
    expect(holderOverdraw.integrity.moneyComplete).toBe(false);
    expect(holderOverdraw.integrity.notices).toEqual(expect.arrayContaining([
      expect.stringContaining("超过同一持有主体")
    ]));
  });

  it("keeps another holder's invalid restriction outside a filtered company view", () => {
    const result = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: ["project-1"],
        companyEntityId: "company-a",
        filters: { companyEntityId: "company-a" }
      },
      companyEntityVersionIds: ["company-a-v1"],
      holderAliases: [
        {
          projectId: "project-1",
          kind: "participating_company",
          id: "company-a-v1",
          canonicalId: "company-a"
        },
        {
          projectId: "project-1",
          kind: "construction_enterprise",
          id: "enterprise-b-v1",
          canonicalId: "enterprise-b-v1"
        }
      ],
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [
        fact({
          id: "company-a-cash-fact",
          sourceBusinessId: "company-a-cash",
          impacts: [{
            id: "company-a-cash-impact",
            impactKind: "company_project_funds_increase",
            amountCents: 80n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "company-a-v1"
          }]
        }),
        reserveFact({
          id: "enterprise-b-invalid-reserve-fact",
          entryId: "enterprise-b-invalid-reserve",
          impactId: "enterprise-b-invalid-reserve-impact",
          amountCents: 120n
        })
      ],
      riskByProject: []
    });

    expect(result.integrity).toEqual(expect.objectContaining({
      moneyComplete: true,
      status: "complete"
    }));
    expect(result.actualFunds.companyProjectFundsCents).toBe("80");
    expect(result.restrictions.necessaryExpenseReserveCents).toBe("0");
  });

  it("uses unfiltered holder cash when a #279 source filter selects the restriction", () => {
    const cashFact = fact({
      id: "cash-support-fact",
      sourceBusinessId: "cash-support-source",
      amountCents: 100n,
      impacts: [{
        id: "cash-support-impact",
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 100n,
        direction: "increase",
        subjectKind: "construction_enterprise",
        subjectId: "enterprise-v1"
      }]
    });
    const restriction = reserveFact({
      id: "reserve-filtered-fact",
      entryId: "reserve-filtered-entry",
      impactId: "reserve-filtered-impact",
      amountCents: 30n
    });
    const result = reduceOperatingProjection({
      scope: {
        kind: "project",
        projectIds: ["project-1"],
        projectId: "project-1",
        filters: { sourceType: "project_necessary_expense_reserve_entry" }
      },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [cashFact, restriction],
      riskByProject: [],
      holderAliases: [{
        projectId: "project-1",
        kind: "construction_enterprise",
        id: "enterprise-v1",
        canonicalId: "enterprise-v1"
      }],
      restrictionSources: [reserveSource({
        entryId: "reserve-filtered-entry",
        amountCents: 30n
      })]
    });

    expect(result.integrity.moneyComplete).toBe(true);
    expect(result.restrictions.relationshipCompleteness).toBe("complete");
    expect(result.restrictions.necessaryExpenseReserveCents).toBe("30");
    expect(result.actualFunds.constructionEnterpriseFundsCents).toBe("0");
    expect(result.sourceDrilldown).toEqual([
      expect.objectContaining({
        sourceType: "project_necessary_expense_reserve_entry",
        signedImpactCents: "30"
      })
    ]);
  });

  it("uses same-holder cash support without disclosing it through a subject filter", () => {
    const cashFact = fact({
      id: "subject-filter-cash-fact",
      sourceBusinessId: "subject-filter-cash-source",
      amountCents: 100n,
      impacts: [{
        id: "subject-filter-cash-impact",
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 100n,
        direction: "increase",
        subjectKind: "construction_enterprise",
        subjectId: "enterprise-v1"
      }]
    });
    const restriction = {
      ...reserveFact({
        id: "subject-filter-reserve-fact",
        entryId: "subject-filter-reserve-entry",
        impactId: "subject-filter-reserve-impact",
        amountCents: 30n
      }),
      subjectReferences: [
        { kind: "construction_enterprise", id: "enterprise-v1" },
        { kind: "counterparty", id: "counterparty-1" }
      ]
    };
    const result = reduceOperatingProjection({
      scope: {
        kind: "project",
        projectIds: ["project-1"],
        projectId: "project-1",
        filters: { counterpartyId: "counterparty-1" }
      },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [cashFact, restriction],
      riskByProject: [],
      holderAliases: [{
        projectId: "project-1",
        kind: "construction_enterprise",
        id: "enterprise-v1",
        canonicalId: "enterprise-v1"
      }],
      restrictionSources: [reserveSource({
        entryId: "subject-filter-reserve-entry",
        amountCents: 30n
      })]
    });

    expect(result.integrity.moneyComplete).toBe(true);
    expect(result.restrictions.relationshipCompleteness).toBe("complete");
    expect(result.restrictions.necessaryExpenseReserveCents).toBe("30");
    expect(result.actualFunds.constructionEnterpriseFundsCents).toBe("0");
    expect(result.sourceDrilldown).toEqual([
      expect.objectContaining({
        sourceType: "project_necessary_expense_reserve_entry",
        signedImpactCents: "30"
      })
    ]);
  });

  it("fails before retaining restriction coordinates beyond the configured hard budget", () => {
    const restriction = reserveFact({
      id: "budget-fact",
      entryId: "budget-entry",
      impactId: "budget-impact",
      amountCents: 1n
    });
    const accumulator = new OperatingProjectionStreamAccumulator({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      cutoffAt: "2026-09-11T00:00:00.000Z",
      maxIntegrityFacts: 0,
      maxIntegrityImpacts: 1
    });

    accumulator.startFacts([restriction]);
    accumulator.addImpacts(restriction.impacts.map((impact) => ({
      ...impact,
      factId: restriction.id
    })));
    expect(() => accumulator.finishFacts()).toThrow(
      ProjectionResourceBudgetExceededError
    );
  });

  it("fails before retaining unbounded holder aliases or source-reference totals", () => {
    expect(() => new OperatingProjectionStreamAccumulator({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      cutoffAt: "2026-09-11T00:00:00.000Z",
      maxHolderAliases: 0,
      holderAliases: [{
        projectId: "project-1",
        kind: "construction_enterprise",
        id: "enterprise-v1",
        canonicalId: "enterprise-v1"
      }]
    })).toThrow(ProjectionResourceBudgetExceededError);

    const holderAccumulator = new OperatingProjectionStreamAccumulator({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      cutoffAt: "2026-09-11T00:00:00.000Z",
      maxHolderCoordinates: 1
    });
    const holderFacts = ["enterprise-1", "enterprise-2"].map((holder, index) => fact({
      id: `holder-fact-${index}`,
      affiliateBusinessPartyVersionId: holder,
      impacts: [{
        id: `holder-impact-${index}`,
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 1n,
        direction: "increase",
        subjectKind: "construction_enterprise",
        subjectId: holder
      }]
    }));
    holderAccumulator.startFacts(holderFacts);
    expect(() => holderAccumulator.addImpacts(holderFacts.flatMap((value) =>
      value.impacts.map((impact) => ({ ...impact, factId: value.id }))
    ))).toThrow(ProjectionResourceBudgetExceededError);

    const accumulator = new OperatingProjectionStreamAccumulator({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      cutoffAt: "2026-09-11T00:00:00.000Z",
      collectSourceReferenceTotals: true,
      maxSourceReferenceTotals: 1
    });
    accumulator.startFacts([
      fact({ id: "source-reference-1", sourceSnapshot: { paymentRequestId: "payment-1" } }),
      fact({ id: "source-reference-2", sourceSnapshot: { paymentRequestId: "payment-2" } })
    ]);
    expect(() => accumulator.finishFacts()).toThrow(
      ProjectionResourceBudgetExceededError
    );
  });

  it("retains every authoritative coordinate required after compact streaming", () => {
    const cash = fact({
      id: "stream-cash-fact",
      impacts: [{
        id: "stream-cash-impact",
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 100n,
        direction: "increase",
        subjectKind: "construction_enterprise",
        subjectId: "enterprise-v1"
      }]
    });
    const restriction = reserveFact({
      id: "stream-reserve-fact",
      entryId: "stream-reserve-entry",
      impactId: "stream-reserve-impact",
      amountCents: 30n
    });
    const scope = {
      kind: "project" as const,
      projectIds: ["project-1"],
      projectId: "project-1"
    };
    const holderAliases = [{
      projectId: "project-1",
      kind: "construction_enterprise" as const,
      id: "enterprise-v1",
      canonicalId: "enterprise-v1"
    }];
    const accumulator = new OperatingProjectionStreamAccumulator({
      scope,
      cutoffAt: "2026-09-11T00:00:00.000Z",
      holderAliases,
      maxIntegrityFacts: 10,
      maxIntegrityImpacts: 10
    });
    for (const value of [cash, restriction]) {
      accumulator.startFacts([value]);
      accumulator.addImpacts(value.impacts.map((impact) => ({
        ...impact,
        factId: value.id
      })));
      accumulator.finishFacts();
    }
    const streamed = accumulator.result();
    const result = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      aggregateSeed: streamed.aggregateSeed,
      integrityFacts: streamed.integrityFacts,
      restrictionCashContext: streamed.restrictionCashContext,
      riskByProject: [],
      holderAliases,
      restrictionSources: [reserveSource({
        entryId: "stream-reserve-entry",
        amountCents: 30n
      })]
    });

    expect(result.integrity.moneyComplete).toBe(true);
    expect(result.restrictions.relationshipCompleteness).toBe("complete");
    expect(result.restrictions.necessaryExpenseReserveCents).toBe("30");
  });
});

describe("合同分类公司余额与项目合并",()=>{
 const make=(id:string,relationship:string,kind:string,amount:bigint,direction:string,debtor:string,subjectKind:string,subjectId:string)=>fact({id,sourceType:"payment_execution",sourceSnapshot:{contractRelationship:relationship},debtorSubject:{kind:debtor==="enterprise"?"construction_enterprise":"participating_company",id:debtor},subjectReferences:[{kind:"participating_company",id:"company-a"},{kind:"participating_company",id:"company-b"}],impacts:[{id:`${id}-impact`,impactKind:kind,amountCents:amount,direction,subjectKind,subjectId}]} as Partial<ProjectionFactInput>);
 const facts=[
  make("up-settle","upward","receivable_increase",600n,"increase","enterprise","participating_company","company-a"),
  make("up-receipt","upward","receivable_decrease",300n,"decrease","enterprise","participating_company","company-a"),
  make("inside-settle","inside","payable_increase",400n,"increase","company-a","downstream_counterparty","supplier"),
  make("inside-paid","inside","payable_decrease",250n,"decrease","company-a","downstream_counterparty","supplier"),
  make("outside-settle","outside","payable_increase",150n,"increase","enterprise","downstream_counterparty","supplier"),
  make("outside-paid","outside","payable_decrease",100n,"decrease","enterprise","downstream_counterparty","supplier")
 ];
 const view=(company?:string)=>reduceOperatingProjection({scope:{kind:"project",projectIds:["project-1"],projectId:"project-1",...(company?{filters:{companyEntityId:company}}:{})},readAt:"2026-10-19T00:00:00Z",cutoffAt:"2026-10-19T00:00:00Z",facts,riskByProject:[]});
 it("项目下游余额200，对上300单列，既不追加成本也不冒充对外应收",()=>{
  const result=view();expect(result.operating).toMatchObject({receivableCents:"0",internalReceivableCents:"300",payableCents:"200",confirmedCostCents:"0",confirmedIncomeCents:"0"});
 });
 it("公司A保留应收300和自身应付150，公司B不能复制A的债务",()=>{
  expect(view("company-a").operating).toMatchObject({receivableCents:"300",payableCents:"150"});
  expect(view("company-b").operating).toMatchObject({receivableCents:"0",payableCents:"0"});
 });
});

describe("OPS-12 施工企业已付与项目对外支付成对口径", () => {
  const context = {
    scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] },
    readAt: "2026-11-30T00:00:00.000Z",
    cutoffAt: "2026-11-30T00:00:00.000Z",
    riskByProject: []
  };
  const facts = [
    fact({
      id: "owner-settlement",
      sourceType: "owner_settlement",
      sourceBusinessId: "owner-1",
      amountCents: 10000n,
      impacts: [
        { id: "owner-income", impactKind: "confirmed_income", amountCents: 10000n, direction: "increase" },
        { id: "owner-receivable", impactKind: "receivable_increase", amountCents: 10000n, direction: "increase" }
      ]
    }),
    fact({
      id: "affiliate-downstream-30",
      sourceType: "project_affiliate_payment_fact",
      sourceBusinessId: "affiliate-payment-30",
      factKind: "downstream_payment",
      amountCents: 3000n,
      impacts: [
        { id: "affiliate-payable", impactKind: "payable_decrease", amountCents: 3000n, direction: "decrease" },
        { id: "affiliate-funds", impactKind: "construction_enterprise_funds_decrease", amountCents: 3000n, direction: "decrease" }
      ]
    }),
    fact({
      id: "affiliate-remit-50",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "affiliate-remit-50",
      factKind: "fund_movement",
      amountCents: 5000n,
      impacts: [
        { id: "remit-enterprise-funds", impactKind: "construction_enterprise_funds_decrease", amountCents: 5000n, direction: "decrease" },
        { id: "remit-company-funds", impactKind: "company_project_funds_increase", amountCents: 5000n, direction: "increase" }
      ]
    }),
    fact({
      id: "our-downstream-40",
      sourceType: "payment_execution",
      sourceBusinessId: "our-payment-40",
      factKind: "downstream_payment",
      amountCents: 4000n,
      impacts: [
        { id: "our-payable", impactKind: "payable_decrease", amountCents: 4000n, direction: "decrease" },
        { id: "our-funds", impactKind: "company_project_funds_decrease", amountCents: 4000n, direction: "decrease" }
      ]
    })
  ];

  it("业主结算与到账100、施工企业转入我方80、确认成本60，各自按原口径累计", () => {
    const result = reduceOperatingProjection({
      ...context,
      facts: [
        facts[0],
        fact({
          id: "owner-receipt-100",
          sourceType: "project_upstream_fund_fact",
          factKind: "fund_movement",
          amountCents: 10000n,
          impacts: [
            { id: "owner-receivable-paid", impactKind: "receivable_decrease", amountCents: 10000n, direction: "decrease" },
            { id: "owner-receipt-funds", impactKind: "construction_enterprise_funds_increase", amountCents: 10000n, direction: "increase" }
          ]
        }),
        fact({
          id: "affiliate-remit-80",
          sourceType: "project_upstream_fund_fact",
          factKind: "fund_movement",
          amountCents: 8000n,
          impacts: [
            { id: "affiliate-transfer-out", impactKind: "construction_enterprise_funds_decrease", amountCents: 8000n, direction: "decrease" },
            { id: "affiliate-transfer-in", impactKind: "company_project_funds_increase", amountCents: 8000n, direction: "increase" }
          ]
        }),
        fact({
          id: "downstream-cost-60",
          sourceType: "signed_contract_settlement",
          factKind: "downstream_settlement",
          amountCents: 6000n,
          impacts: [
            { id: "confirmed-cost", impactKind: "confirmed_cost", amountCents: 6000n, direction: "increase" }
          ]
        })
      ]
    });

    expect(result.operating).toMatchObject({ confirmedIncomeCents: "10000", confirmedCostCents: "6000", receivableCents: "0" });
    expect(result.profitAndLoss.currentOperatingProfitCents).toBe("4000");
    expect(result.actualFunds).toMatchObject({
      constructionEnterpriseFundsCents: "2000",
      companyProjectFundsCents: "8000",
      netProjectCashPositionCents: "10000",
      constructionEnterprisePaidCents: "8000",
      projectExternalPaidCents: "0"
    });
  });

  it("施工企业已付80、项目对外支付70，内部转款50不重复计入对外支付", () => {
    const result = reduceOperatingProjection({ ...context, facts });
    expect(result.operating.confirmedIncomeCents).toBe("10000");
    expect(result.actualFunds.constructionEnterprisePaidCents).toBe("8000");
    expect(result.actualFunds.projectExternalPaidCents).toBe("7000");
  });

  it("分页聚合与直读给出相同的成对指标", () => {
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    expect(paged.actualFunds.constructionEnterprisePaidCents).toBe("8000");
    expect(paged.actualFunds.projectExternalPaidCents).toBe("7000");
  });

  it("施工企业扣费不进入施工企业已付或项目对外支付", () => {
    const result = reduceOperatingProjection({
      ...context,
      facts: [...facts, fact({
        id: "affiliate-deduction",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "affiliate-deduction-1",
        factKind: "construction_enterprise_deduction",
        amountCents: 1000n,
        impacts: [
          { id: "deduction-funds", impactKind: "construction_enterprise_funds_decrease", amountCents: 1000n, direction: "decrease" }
        ]
      })]
    });
    expect(result.actualFunds.constructionEnterprisePaidCents).toBe("8000");
    expect(result.actualFunds.projectExternalPaidCents).toBe("7000");
  });
});

describe("跨来源结算去重：同一合同版本同一期次只计一次成本", () => {
  const context = {
    scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] },
    readAt: "2026-11-30T00:00:00.000Z",
    cutoffAt: "2026-11-30T00:00:00.000Z",
    riskByProject: []
  };
  const legacy = fact({
    id: "legacy-settlement",
    sourceType: "settlement",
    sourceBusinessId: "legacy-settlement-1",
    factKind: "downstream_settlement",
    amountCents: 6000n,
    sourceSnapshot: { contractId: "contract-1", contractVersionId: "version-1", periodLabel: "第1期", signingSubjectType: "our_company", companyEntityVersionId: "company-v1" },
    impacts: [
      { id: "legacy-cost", impactKind: "confirmed_cost", amountCents: 6000n, direction: "increase" },
      { id: "legacy-payable", impactKind: "payable_increase", amountCents: 6000n, direction: "increase" }
    ]
  });
  const signed = fact({
    id: "signed-settlement",
    sourceType: "signed_contract_settlement",
    sourceBusinessId: "signed-settlement-1",
    factKind: "downstream_settlement",
    amountCents: 6000n,
    sourceSnapshot: {
      contractKind: "downstream",
      contractId: "contract-1",
      contractVersionId: "version-1",
      settlementNumber: "第1期",
      relationship: "inside"
    },
    impacts: [
      { id: "signed-cost", impactKind: "confirmed_cost", amountCents: 6000n, direction: "increase" },
      { id: "signed-payable", impactKind: "payable_increase", amountCents: 6000n, direction: "increase" }
    ]
  });

  it("旧结算与新已签结算同合同同编号只计一次成本并保留去重提示", () => {
    const result = reduceOperatingProjection({ ...context, facts: [legacy, signed] });
    expect(result.operating.confirmedCostCents).toBe("6000");
    expect(result.asOf.crossSourceDedupedFactCount).toBe(1);
    expect(result.integrity.moneyComplete).toBe(true);
    expect(result.integrity.notices.join("\n")).toContain("同一合同期次「第1期」存在多来源结算");
  });

  const repeated = {
    ...signed,
    id: "signed-settlement-repeat",
    sourceBusinessId: "signed-settlement-repeat",
    impacts: signed.impacts.map(impact => ({ ...impact, id: `${impact.id}-repeat` }))
  };

  it.each([
    { scenario: "两来源各一笔", rows: [legacy, signed], cost: "6000", suppressed: 1, complete: true },
    { scenario: "多笔跨来源", rows: [legacy, signed, repeated], cost: null, suppressed: 0, complete: false },
    { scenario: "多笔跨来源顺序调换", rows: [repeated, signed, legacy], cost: null, suppressed: 0, complete: false }
  ])("直读与分页去重结果一致：$scenario", ({ rows, cost, suppressed, complete }) => {
    const direct = reduceOperatingProjection({ ...context, facts: rows });
    const candidates = new SettlementProjectionCandidates();
    for (const row of rows) candidates.add(row);
    const stream = new OperatingProjectionStreamAccumulator({
      ...context, settlementDeduplication: candidates.resolve()
    });
    for (const row of rows) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    for (const result of [direct, paged]) {
      expect(result.operating.confirmedCostCents).toBe(cost);
      expect(result.operating.payableCents).toBe(cost);
      expect(result.profitAndLoss.currentOperatingProfitCents).toBe(complete ? "-6000" : null);
      expect(result.profitAndLoss.currentEstimatedProfitCents).toBe(complete ? "-6000" : null);
      expect(result.asOf.crossSourceDedupedFactCount).toBe(suppressed);
      expect(result.integrity.moneyComplete).toBe(complete);
      expect(result.integrity.notices.join("\n")).toContain("多来源");
    }
  });

  it("keeps a same-period V2 amount with a fractional difference pending reconciliation", () => {
    const company = { kind: "participating_company", id: "cost-v2-only" };
    const precise: ProjectionV2FactInput = {
      ...signed,
      numericProtocolVersion: 2, amountCents: null, amountYuan: "60.0001",
      sourceSnapshot: {
        ...(signed.sourceSnapshot as Record<string, unknown>), formalStatus: "confirmed", signedAmountYuan: "60.0001",
        operatingNumericFacts: { protocolVersion: 2, cumulativeBeforeYuan: "0.0000", cumulativeAfterYuan: "60.0001", payableDeltaCents: "6000" }
      },
      costBearingCompanySubject: company,
      impacts: signed.impacts.map(impact => ({
        ...impact, numericProtocolVersion: 2, amountCents: null,
        amountYuan: impact.impactKind === "confirmed_cost" ? "60.0001" : "60.0000"
      }))
    };
    const facts = [legacy, precise];
    const settings = { ...context, numericProtocolVersion: 2 as const };
    const candidates = new SettlementProjectionCandidates();
    for (const row of facts) candidates.add(row);
    const stream = new OperatingProjectionStreamAccumulator({ ...settings, settlementDeduplication: candidates.resolve() });
    for (const row of facts) {
      stream.startFacts([row]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const direct = reduceOperatingProjection({ ...settings, facts });
    const bounded = reduceOperatingProjection({ ...settings, facts: [], ...stream.result() });
    for (const result of [direct, bounded]) {
      expect(result.integrity.moneyComplete).toBe(false);
      expect(result.asOf.crossSourceDedupedFactCount).toBe(0);
      expect(result.operating).toMatchObject({ confirmedCostYuan: null, payableCents: null });
      expect(result.costAttribution.byBearingCompany).toContainEqual(expect.objectContaining({
        id: company.id, costCents: null, costYuan: null
      }));
      expect(result.contractDrilldown).toContainEqual({ contractKey: "contract-1", settledCents: null, paidCents: "0", unpaidCents: null });
    }
    expect(direct.details.filter(row => row.impactKind === "confirmed_cost").map(row => row.signedImpactYuan))
      .toEqual(["60.0000", "60.0001"]);
  });

  it("V2 直读和分页保留四位收入，且待核对成本不转换为零元", () => {
    const income: ProjectionV2FactInput = {
      ...fact({ id: "recognized-income", sourceType: "project_owner_settlement_entry", direction: "inflow" }),
      numericProtocolVersion: 2, amountCents: null, amountYuan: "100.0001",
      impacts: (["confirmed_income", "receivable_increase"] as const).map(impactKind => ({
        id: impactKind, impactKind, numericProtocolVersion: 2, amountCents: null,
        amountYuan: "100.0001", direction: "increase"
      }))
    };
    const cash = fact({ id: "actual-cash", impacts: [
      { id: "cash-impact", impactKind: "company_project_funds_increase", amountCents: 5000n, direction: "increase" }
    ] });
    const payment = fact({
      id: "payment", sourceType: "payment_execution", factKind: "downstream_payment",
      sourceSnapshot: { contractId: "contract-1" }, impacts: [
        { id: "payment-impact", impactKind: "payable_decrease", amountCents: 900n, direction: "decrease" }
      ]
    });
    const other = {
      ...legacy, id: "other-contract-settlement", sourceBusinessId: "settlement-other",
      sourceSnapshot: { contractId: "contract-other", contractVersionId: "version-other", periodLabel: "第1期", signingSubjectType: "affiliate", affiliate: { assignmentId: "assignment-1", businessPartyVersionId: "enterprise-v1" } },
      impacts: legacy.impacts.map(impact => ({ ...impact, id: `other-${impact.id}` }))
    };
    const settings = { ...context, numericProtocolVersion: 2 as const };
    const candidates = new SettlementProjectionCandidates();
    const legacyRows = [legacy, signed, repeated, cash, payment, other];
    legacyRows.forEach(row => candidates.add(row));
    const rows = [...legacyRows, income];
    const stream = new OperatingProjectionStreamAccumulator({ ...settings, settlementDeduplication: candidates.resolve() });
    for (const row of rows) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const direct = reduceOperatingProjection({ ...settings, facts: rows });
    const paged = reduceOperatingProjection({ ...settings, facts: [], ...stream.result() });

    for (const result of [direct, paged]) {
      expect(result.operating).toMatchObject({
        confirmedIncomeYuan: "100.0001", receivableYuan: "100.0001",
        confirmedCostCents: null, confirmedCostYuan: null, payableCents: null
      });
      expect(result.profitAndLoss).toMatchObject({
        currentOperatingProfitCents: null, currentOperatingProfitYuan: null,
        currentEstimatedProfitCents: null, currentEstimatedProfitYuan: null
      });
      expect(result.distribution.projectedProfitCeilingCents).toBeNull();
      expect(result.actualFunds.companyProjectFundsCents).toBe("5000");
      expect(result.contractDrilldown).toEqual([
        { contractKey: "contract-1", settledCents: null, paidCents: "900", unpaidCents: null },
        { contractKey: "contract-other", settledCents: "6000", paidCents: "0", unpaidCents: "6000" }
      ]);
      expect(result.impactTotalsByKind).toMatchObject({ confirmed_cost: null, payable_increase: null, payable_decrease: "-900" });
      expect(result.relationshipTotals).toEqual(expect.arrayContaining([
        expect.objectContaining({ relationship: "inside", confirmedCostCents: null, payableCents: null }),
        expect.objectContaining({ relationship: "outside", confirmedCostCents: "6000", payableCents: "6000" })
      ]));
      expect(result.costAttribution).toMatchObject({ unattributedCostCents: null, publicCashCostCents: "0" });
    }
    expect(direct.details.filter(row => row.impactKind === "confirmed_cost")).toHaveLength(4);
  });

  it("对上多来源结算待核对只影响内部应收及公司视角应收", () => {
    const oldUpward = fact({
      id: "upward-old", amountCents: 800n, sourceType: "project_affiliate_settlement_fact",
      sourceSnapshot: { affiliateCompanyContractId: "upward-1", periodLabel: "第1期" },
      impacts: [{ id: "upward-old-receivable", impactKind: "receivable_increase", direction: "increase", amountCents: 800n }]
    });
    const signedUpward = fact({
      id: "upward-signed", amountCents: 700n, sourceType: "signed_contract_settlement",
      sourceSnapshot: { contractKind: "upward", relationship: "upward", contractVersionId: "upward-1", settlementNumber: "第1期" },
      impacts: [{ id: "upward-signed-receivable", impactKind: "receivable_increase", direction: "increase", amountCents: 700n }]
    });
    const external = fact({ id: "outside-income", impacts: [
      { id: "external-receivable", impactKind: "receivable_increase", direction: "increase", amountCents: 2000n },
      { id: "external-income", impactKind: "confirmed_income", direction: "increase", amountCents: 2000n }
    ] });
    const facts = [oldUpward, signedUpward, external];
    const project = reduceOperatingProjection({ ...context, facts });
    const company = reduceOperatingProjection({ ...context, facts, scope: { kind: "company", projectIds: ["project-1"] } });

    expect(project.operating).toMatchObject({ internalReceivableCents: null, receivableCents: "2000", confirmedCostCents: "0", payableCents: "0" });
    expect(company.operating.receivableCents).toBeNull();
    expect(project.profitAndLoss.currentOperatingProfitCents).toBe("2000");
    expect(project.details).toHaveLength(4);
    expect(project.asOf.crossSourceDedupedFactCount).toBe(0);
  });

  it("等额的跨来源冲减保留反向分录，不当成正向结算的副本", () => {
    const correction = {
      ...signed,
      sourceSnapshot: { ...(signed.sourceSnapshot as Record<string, unknown>), amountCents: "-6000" },
      impacts: signed.impacts.map(impact => ({ ...impact, direction: "decrease" }))
    };
    const result = reduceOperatingProjection({ ...context, facts: [legacy, correction] });
    expect(result.operating.confirmedCostCents).toBeNull();
    expect(result.asOf.crossSourceDedupedFactCount).toBe(0);
    expect(result.details.map(row => row.signedImpactCents).sort()).toEqual(["-6000", "-6000", "6000", "6000"]);
  });

  it("同一来源允许同合同同编号确认两笔同金额结算", () => {
    const result = reduceOperatingProjection({ ...context, facts: [signed, repeated] });
    expect(result.operating.confirmedCostCents).toBe("12000");
    expect(result.asOf.crossSourceDedupedFactCount).toBe(0);
    expect(result.integrity.moneyComplete).toBe(true);
  });

  it("不同期次不去重", () => {
    const second = {
      ...signed,
      id: "signed-settlement-2",
      sourceBusinessId: "signed-settlement-2",
      sourceSnapshot: { ...(signed.sourceSnapshot as Record<string, unknown>), settlementNumber: "第2期" },
      impacts: signed.impacts.map(impact => ({ ...impact, id: `${impact.id}-2` }))
    };
    const result = reduceOperatingProjection({ ...context, facts: [legacy, second] });
    expect(result.operating.confirmedCostCents).toBe("12000");
    expect(result.asOf.crossSourceDedupedFactCount).toBe(0);
  });

  it("同期次金额不一致时关闭金额投影，不输出伪完整成本", () => {
    const mismatch = {
      ...signed,
      amountCents: 5000n,
      impacts: [
        { id: "mismatch-cost", impactKind: "confirmed_cost", amountCents: 5000n, direction: "increase" },
        { id: "mismatch-payable", impactKind: "payable_increase", amountCents: 5000n, direction: "increase" }
      ]
    };
    const result = reduceOperatingProjection({ ...context, facts: [legacy, mismatch] });
    expect(result.integrity.moneyComplete).toBe(false);
    expect(result.integrity.notices.join("\n")).toContain("金额不一致");
  });
});

describe("G8 成本来源可追溯", () => {
  it("授权明细返回事实、影响、来源类型与源业务 ID，可直达原记录", () => {
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"] },
      readAt: "2026-11-30T00:00:00.000Z",
      cutoffAt: "2026-11-30T00:00:00.000Z",
      riskByProject: [],
      facts: [fact({
        id: "trace-fact",
        sourceType: "signed_contract_settlement",
        sourceBusinessId: "signed-settlement-9",
        sourceBusinessCode: "JS-009",
        factKind: "downstream_settlement",
        amountCents: 100n,
        impacts: [{ id: "trace-impact", impactKind: "confirmed_cost", amountCents: 100n, direction: "increase" }]
      })]
    });
    const detailed = toOperatingProjectionDetailedView(result);
    expect(detailed.details[0]).toEqual(expect.objectContaining({
      factId: "trace-fact",
      impactId: "trace-impact",
      sourceType: "signed_contract_settlement",
      sourceBusinessId: "signed-settlement-9",
      sourceBusinessCode: "JS-009"
    }));
    expect(detailed.sourceDrilldown[0]).toEqual(expect.objectContaining({
      sourceType: "signed_contract_settlement",
      sourceBusinessId: "signed-settlement-9"
    }));
  });
});

describe("G3/FND-22 成本主体归属读侧", () => {
  const context = {
    scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] },
    readAt: "2026-11-30T00:00:00.000Z",
    cutoffAt: "2026-11-30T00:00:00.000Z",
    riskByProject: []
  };
  const facts = [
    fact({
      id: "bearing-company",
      sourceType: "settlement",
      sourceBusinessId: "settlement-company",
      factKind: "downstream_settlement",
      amountCents: 6000n,
      costBearingCompanySubject: { kind: "participating_company", id: "company-1", name: "甲公司" },
      impacts: [{ id: "cost-company", impactKind: "confirmed_cost", amountCents: 6000n, direction: "increase" }]
    }),
    fact({
      id: "bearing-pending",
      sourceType: "history_expense",
      sourceBusinessId: "expense-pending",
      factKind: "expense",
      amountCents: 2000n,
      costBearingCompanySubject: null,
      impacts: [{ id: "cost-pending", impactKind: "confirmed_cost", amountCents: 2000n, direction: "increase" }]
    }),
    fact({
      id: "public-cash-cost",
      sourceType: "payment_execution",
      sourceBusinessId: "payment-cash",
      factKind: "downstream_payment",
      amountCents: 1000n,
      actualPayerSubject: { kind: "public_cash", id: "public_cash" },
      costBearingCompanySubject: { kind: "participating_company", id: "company-2", name: "乙公司" },
      impacts: [
        { id: "cost-cash", impactKind: "confirmed_cost", amountCents: 1000n, direction: "increase" },
        { id: "cash-out", impactKind: "public_cash_funds_decrease", amountCents: 1000n, direction: "decrease" }
      ]
    })
  ];

  it("按承担公司汇总已确认成本，未明公司单列待归属，公共现金来源单独标识", () => {
    const result = reduceOperatingProjection({ ...context, facts });
    expect(result.costAttribution.byBearingCompany).toEqual([
      expect.objectContaining({ kind: "participating_company", id: "company-1", name: "甲公司", costCents: "6000" }),
      expect.objectContaining({ kind: "participating_company", id: "company-2", name: "乙公司", costCents: "1000" })
    ]);
    expect(result.costAttribution.unattributedCostCents).toBe("2000");
    expect(result.costAttribution.publicCashCostCents).toBe("1000");
    expect(result.operating.confirmedCostCents).toBe("9000");
  });

  it("分页聚合保留同一归属汇总", () => {
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({ ...context, facts: [], ...stream.result() });
    expect(paged.costAttribution).toEqual({
      byBearingCompany: [
        expect.objectContaining({ id: "company-1", costCents: "6000" }),
        expect.objectContaining({ id: "company-2", costCents: "1000" })
      ],
      unattributedCostCents: "2000",
      publicCashCostCents: "1000"
    });
  });
});

describe("退款原付款选择", () => {
  it("只记录纳入投影的实付款，不把历史期初或其他来源当作实付款", () => {
    const payment = fact({ id: "payment", projectId: "project-1", sourceType: "payment_execution", sourceBusinessId: "exec-1",
      factKind: "downstream_payment", amountCents: 6000n,
      impacts: [{ id: "payment-cash", impactKind: "company_project_funds_decrease", amountCents: 6000n, direction: "decrease" }] });
    const opening = fact({ ...payment, id: "opening", sourceType: "historical_takeover", sourceBusinessId: "exec-1",
      impacts: [{ id: "opening-cash", impactKind: "company_project_funds_decrease", amountCents: 3000n, direction: "decrease" }] });
    const context = { scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"] }, cutoffAt: "2026-11-30T00:00:00Z" };
    const read = (sourceType?: string) => {
      const stream = new OperatingProjectionStreamAccumulator({ ...context, collectPaymentExecutionOutflows: true, scope: { ...context.scope, filters: { sourceType } } });
      for (const row of [opening, payment]) {
        stream.startFacts([{ ...row, impacts: [] }]);
        stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id })));
        stream.finishFacts();
      }
      return stream.result();
    };
    expect(read().paymentExecutionOutflows.get("exec-1")).toEqual({ projectId: "project-1", amountCents: 6000n });
    expect(read("historical_takeover").paymentExecutionOutflows.size).toBe(0);
    const refund = { id: "refund", projectId: "project-1", paymentExecutionId: "exec-1", amountCents: 2000n,
      receivedAt: new Date("2026-11-20T00:00:00Z"), createdAt: new Date("2026-11-20T00:00:00Z") };
    const reduction = { ...context, readAt: context.cutoffAt, facts: [payment], riskByProject: [], paymentRefunds: [refund] };
    const direct = reduceOperatingProjection(reduction);
    const stream = new OperatingProjectionStreamAccumulator({ ...context, collectPaymentExecutionOutflows: true });
    stream.startFacts([{ ...payment, impacts: [] }]);
    stream.addImpacts(payment.impacts.map(impact => ({ ...impact, factId: payment.id })));
    stream.finishFacts();
    const paged = reduceOperatingProjection({ ...reduction, facts: [], aggregateSeed: stream.result().aggregateSeed });
    expect(direct.actualFunds.projectExternalPaidCents).toBe("4000");
    expect(paged.actualFunds.projectExternalPaidCents).toBe("4000");
    expect(direct.integrity.notices).toEqual(paged.integrity.notices);
    expect(() => reduceOperatingProjection({ ...reduction, paymentRefunds: [{ ...refund, amountCents: 6001n }] })).toThrow("退款超出纳入的原付款");
    expect(() => reduceOperatingProjection({ ...reduction, facts: [opening] })).toThrow("退款关联的原付款不一致");
    expect(() => reduceOperatingProjection({ ...reduction, paymentRefunds: [refund, refund] })).toThrow("退款关联的原付款不一致");
    expect(() => reduceOperatingProjection({ ...reduction, paymentRefunds: [{ ...refund, receivedAt: new Date("2026-12-01T00:00:00Z") }] })).toThrow("退款超出投影读取时间");
    expect(() => reduceOperatingProjection({ ...reduction, paymentRefunds: [{ ...refund, createdAt: new Date("2026-12-01T00:00:00Z") }] })).toThrow("退款超出投影读取时间");
    expect(() => reduceOperatingProjection({ ...reduction, paymentRefunds: [{ ...refund, projectId: "project-2" }] })).toThrow("退款关联的原付款不一致");
    expect(() => reduceOperatingProjection({ ...reduction, scope: { ...context.scope, filters: { sourceType: "historical_takeover" } } })).toThrow("退款关联的原付款不一致");
    const inactive = new OperatingProjectionStreamAccumulator({ ...context, maxSourceReferenceTotals: 0 });
    inactive.startFacts([{ ...payment, impacts: [] }]);
    inactive.addImpacts(payment.impacts.map(impact => ({ ...impact, factId: payment.id })));
    inactive.finishFacts();
    expect(inactive.result().paymentExecutionOutflows.size).toBe(0);
  });
});

describe("跨公司退款实际收付", () => {
  it("付款公司保留实付，实际收款公司显示退款，项目对外支付按净额", () => {
    const payment = fact({ id: "payment-cross", projectId: "project-1", sourceType: "payment_execution", sourceBusinessId: "exec-cross",
      factKind: "downstream_payment", amountCents: 12000n,
      subjectReferences: [{ kind: "participating_company", id: "company-a" }],
      impacts: [{ id: "cash-cross", impactKind: "company_project_funds_decrease", amountCents: 12000n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-a" }] });
    const refund = { id: "refund-cross", projectId: "project-1", paymentExecutionId: "exec-cross", amountCents: 2000n,
      accountId: "account-b", owner: { kind: "company" as const, companyEntityId: "company-b", participates: true }, receivedAt: new Date("2026-11-20T00:00:00Z"), createdAt: new Date("2026-11-20T00:00:00Z") };
    const returned = companyRefundCashFact(refund, payment)!;
    const view = (companyEntityId?: string) => reduceOperatingProjection({
      scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"], ...(companyEntityId ? { filters: { companyEntityId } } : {}) },
      cutoffAt: "2026-11-30T00:00:00Z", readAt: "2026-11-30T00:00:00Z", facts: [payment, returned], riskByProject: [],
      paymentRefunds: companyEntityId ? [] : [refund], refundOriginalExecutions: [["exec-cross", { projectId: "project-1", amountCents: 12000n }]]
    });
    expect(view().actualFunds.projectExternalPaidCents).toBe("10000");
    expect(view("company-a").actualFunds.confirmedProjectOutflowsCents).toBe("12000");
    expect(view("company-b").actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
});

describe("期初已含的真实付款与后续退款", () => {
  it("原付款仍属对外支付，到账退款减少对外净付但不再次扣期初资金", () => {
    const payment = fact({ id: "opening-included-payment", projectId: "project-1", sourceType: "payment_execution", sourceBusinessId: "opening-exec",
      factKind: "downstream_payment", amountCents: 12000n,
      sourceSnapshot: { registeredFunding: { openingTreatment: "included" } },
      impacts: [{ id: "opening-payable", impactKind: "payable_decrease", amountCents: 12000n, direction: "decrease" }] });
    const refund = { id: "opening-refund", projectId: "project-1", paymentExecutionId: "opening-exec", accountId: "account-b", amountCents: 2000n,
      owner: { kind: "company" as const, companyEntityId: "company-b", participates: true },
      receivedAt: new Date("2026-11-20T00:00:00Z"), createdAt: new Date("2026-11-20T00:00:00Z") };
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectId: "project-1", projectIds: ["project-1"] },
      cutoffAt: "2026-11-30T00:00:00Z", readAt: "2026-11-30T00:00:00Z", facts: [payment, companyRefundCashFact(refund, payment)!], riskByProject: [], paymentRefunds: [refund],
      refundOriginalExecutions: [["opening-exec", { projectId: "project-1", amountCents: 12000n }]]
    });
    expect(result.actualFunds.historicalOpeningPaidCents).toBe("12000");
    expect(result.actualFunds.cumulativePaidCents).toBe("12000");
    expect(result.actualFunds.projectExternalPaidCents).toBe("10000");
    expect(result.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(result.actualFunds.confirmedProjectInflowsCents).toBe("2000");
  });
});


describe("退款实际收款公司的现金投影", () => {
  it("乙公司收到退款不让甲公司出现收入，直读与流式汇总一致", () => {
    const payment = fact({ id: "original", sourceType: "payment_execution", sourceBusinessId: "execution", factKind: "downstream_payment", amountCents: 12000n,
      subjectReferences: [{ kind: "participating_company", id: "company-a" }],
      impacts: [{ id: "paid", impactKind: "company_project_funds_decrease", amountCents: 12000n, direction: "decrease", subjectKind: "participating_company", subjectId: "company-a" }] });
    const date = new Date("2026-11-20T00:00:00Z");
    const refund = { id: "refund", projectId: "project-1", paymentExecutionId: "execution", accountId: "account-b", amountCents: 2000n, receivedAt: date, createdAt: date, owner: { kind: "company" as const, companyEntityId: "company-b", participates: true } };
    const returned = companyRefundCashFact(refund, payment)!;
    const context = { scope: { kind: "project" as const, projectId: "project-1", projectIds: ["project-1"], filters: { companyEntityId: "company-b" } }, readAt: "2026-11-30T00:00:00.000Z", cutoffAt: "2026-11-30T00:00:00.000Z" };
    const direct = reduceOperatingProjection({ ...context, facts: [payment, returned], riskByProject: [] });
    expect(direct.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    const sourceFiltered = reduceOperatingProjection({ ...context, scope: { ...context.scope, filters: { companyEntityId: "company-b", sourceType: "payment_execution" } }, facts: [payment, returned], riskByProject: [] });
    expect(sourceFiltered.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    expect(toOperatingProjectionDetailedView(sourceFiltered).sources).toContainEqual(expect.objectContaining({ sourceTypeLabel: "付款退款" }));
    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of [payment, returned]) { stream.startFacts([{ ...row, impacts: [] }]); stream.addImpacts(row.impacts.map(impact => ({ ...impact, factId: row.id }))); stream.finishFacts(); }
    const paged = reduceOperatingProjection({ ...context, facts: [], riskByProject: [], aggregateSeed: stream.result().aggregateSeed });
    expect(paged.actualFunds.confirmedProjectInflowsCents).toBe("2000");
    const companyA = reduceOperatingProjection({ ...context, scope: { ...context.scope, filters: { companyEntityId: "company-a" } }, facts: [payment, returned], riskByProject: [] });
    expect(companyA.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(companyA.actualFunds.confirmedProjectOutflowsCents).toBe("12000");
  });
});

describe("P0-7a 施工企业冻结资金跨模块统一与争议/预留替代校验", () => {
  it("统一累加 #275 清分暂扣（decrease）、新版历史接管暂扣（decrease）与旧历史接管暂扣（increase），且正确从可分配上限扣减", () => {
    const facts = [
      fact({
        id: "cash-in",
        sourceType: "project_receipt",
        sourceBusinessId: "receipt-1",
        impacts: [{
          id: "cash-in-1",
          impactKind: "construction_enterprise_funds_increase",
          amountCents: 1_000n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "clearing-withheld",
        sourceType: "clearing_event_version",
        sourceBusinessId: "ev-withheld",
        impacts: [{
          id: "freeze-clearing",
          impactKind: "construction_enterprise_funds_freeze",
          amountCents: 300n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "clearing-release",
        sourceType: "clearing_event_version",
        sourceBusinessId: "ev-release",
        impacts: [{
          id: "release-clearing",
          impactKind: "construction_enterprise_funds_release",
          amountCents: 100n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "clearing-tech-rev",
        sourceType: "clearing_event_version",
        sourceBusinessId: "ev-tech-rev",
        impacts: [{
          id: "release-clearing-rev",
          impactKind: "construction_enterprise_funds_release",
          amountCents: 40n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "takeover-legacy-hold",
        sourceType: "operating_takeover_row",
        sourceBusinessId: "takeover-old",
        impacts: [{
          id: "freeze-takeover-old",
          impactKind: "construction_enterprise_funds_freeze",
          amountCents: 120n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "takeover-new-hold",
        sourceType: "operating_takeover_row",
        sourceBusinessId: "takeover-new",
        impacts: [{
          id: "freeze-takeover-new",
          impactKind: "construction_enterprise_funds_freeze",
          amountCents: 80n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "takeover-return",
        sourceType: "operating_takeover_row",
        sourceBusinessId: "takeover-return",
        impacts: [{
          id: "release-takeover",
          impactKind: "construction_enterprise_funds_release",
          amountCents: 50n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      })
    ];
    // Frozen = 300 - 100 + 40 (clearing) + 120 (legacy takeover) + 80 (new takeover) - 50 (return) = 390
    const context = {
      scope: { kind: "project" as const, projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z"
    };
    const direct = reduceOperatingProjection({ ...context, facts, riskByProject: [] });
    expect(direct.restrictions.constructionEnterpriseFrozenFundsCents).toBe("390");
    expect(direct.distribution.cashCeilingCents).toBe("610");

    const stream = new OperatingProjectionStreamAccumulator(context);
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map((impact) => ({ ...impact, factId: row.id })));
      stream.finishFacts();
    }
    const streamed = reduceOperatingProjection({
      ...context,
      facts: [],
      riskByProject: [],
      aggregateSeed: stream.result().aggregateSeed
    });
    expect(streamed.restrictions.constructionEnterpriseFrozenFundsCents).toBe("390");
    expect(streamed.distribution.cashCeilingCents).toBe("610");
  });

  it("#280 争议释放引用 #275 暂扣（freeze:decrease）及公司项目流出（company_project_funds_decrease:decrease）不再触发 integrity_conflict", () => {
    const facts = [
      fact({
        id: "cash-in",
        sourceType: "project_receipt",
        sourceBusinessId: "receipt-1",
        impacts: [
          {
            id: "ce-cash",
            impactKind: "construction_enterprise_funds_increase",
            amountCents: 1_000n,
            direction: "increase",
            subjectKind: "construction_enterprise",
            subjectId: "enterprise-v1"
          },
          {
            id: "co-cash",
            impactKind: "company_project_funds_increase",
            amountCents: 500n,
            direction: "increase",
            subjectKind: "participating_company",
            subjectId: "company-1"
          }
        ]
      }),
      fact({
        id: "clearing-freeze",
        sourceType: "clearing_event_version",
        sourceBusinessId: "ev-1",
        impacts: [{
          id: "imp-freeze",
          impactKind: "construction_enterprise_funds_freeze",
          amountCents: 200n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1"
        }]
      }),
      fact({
        id: "company-outflow",
        sourceType: "payment_execution",
        sourceBusinessId: "pay-1",
        factKind: "downstream_payment",
        impacts: [{
          id: "imp-co-out",
          impactKind: "company_project_funds_decrease",
          amountCents: 100n,
          direction: "decrease",
          subjectKind: "participating_company",
          subjectId: "company-1"
        }]
      }),
      fact({
        id: "dispute-est",
        sourceType: "project_fund_dispute_entry",
        sourceBusinessId: "disp-entry-1",
        sourceBusinessCode: "ZY-001",
        sourceVersion: 1,
        entryKind: "original",
        evidenceLevel: "A",
        amountCents: 300n,
        sourceSnapshot: {
          schema: "project_fund_dispute_entry/V1",
          disputeId: "disp-1",
          entryId: "disp-entry-1",
          businessCode: "ZY-001",
          sourceVersion: "1",
          entryKind: "establish",
          amountCents: "300",
          evidenceLevel: "A",
          fingerprint: "fp-est",
          economicIdentityKey: "econ-1",
          sourceIdentityKey: "src-1",
          fundHolder: { kind: "construction_enterprise", id: "enterprise-v1" },
          replacementImpacts: []
        },
        impacts: [{
          id: "imp-disp-est",
          impactKind: "project_disputed_funds_increase",
          amountCents: 300n,
          direction: "increase",
          subjectRole: "fund_holder",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1",
          impactSnapshot: {
            entryId: "disp-entry-1",
            fingerprint: "fp-est",
            economicIdentityKey: "econ-1",
            sourceIdentityKey: "src-1"
          }
        }]
      }),
      fact({
        id: "dispute-rel",
        sourceType: "project_fund_dispute_entry",
        sourceBusinessId: "disp-entry-2",
        sourceBusinessCode: "ZY-002",
        sourceVersion: 1,
        entryKind: "original",
        evidenceLevel: "A",
        amountCents: 300n,
        sourceSnapshot: {
          schema: "project_fund_dispute_entry/V1",
          disputeId: "disp-1",
          entryId: "disp-entry-2",
          businessCode: "ZY-002",
          sourceVersion: "1",
          entryKind: "release",
          amountCents: "300",
          evidenceLevel: "A",
          adjustsEntryId: "disp-entry-1",
          adjustsEntryFingerprint: "fp-est",
          fingerprint: "fp-rel",
          economicIdentityKey: "econ-1",
          sourceIdentityKey: "src-2",
          fundHolder: { kind: "construction_enterprise", id: "enterprise-v1" },
          replacementImpacts: [
            { operatingImpactEntryId: "imp-freeze", amountCents: "200" },
            { operatingImpactEntryId: "imp-co-out", amountCents: "100" }
          ]
        },
        impacts: [{
          id: "imp-disp-rel",
          impactKind: "project_disputed_funds_decrease",
          amountCents: 300n,
          direction: "decrease",
          subjectRole: "fund_holder",
          subjectKind: "construction_enterprise",
          subjectId: "enterprise-v1",
          impactSnapshot: {
            entryId: "disp-entry-2",
            fingerprint: "fp-rel",
            economicIdentityKey: "econ-1",
            sourceIdentityKey: "src-2"
          }
        }]
      })
    ];
    const result = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(result.restrictions.relationshipCompleteness).toBe("complete");
    expect(result.restrictions.projectDisputedFundsCents).toBe("0");
    expect(result.restrictions.constructionEnterpriseFrozenFundsCents).toBe("200");
    expect(result.distribution.cashCeilingCents).toBe("1200");
  });
});

describe("P0 修复：V2 cashCeilingCents 负值不截断虚增 + 零采/暂付款退款扣回 externalPaid + 公共现金冲销", () => {
  it("V2 存在负现金缺口且应付变动时不得将截断后的 0 作为基数虚增可分配利润上限", () => {
    const receipt = fact({
      id: "v2-neg-receipt",
      sourceType: "project_receipt",
      sourceBusinessId: "rec-neg-1",
      factKind: "owner_payment",
      amountCents: 1000n,
      direction: "inflow",
      impacts: [{
        id: "imp-v2-neg-rec",
        impactKind: "company_project_funds_increase",
        amountCents: 1000n,
        direction: "increase",
        subjectRole: "fund_holder",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const legacyPayable = fact({
      id: "v2-neg-payable",
      sourceType: "settlement",
      sourceBusinessId: "set-neg-1",
      factKind: "downstream_settlement",
      amountCents: 5000n,
      direction: "outflow",
      impacts: [
        {
          id: "imp-v2-neg-cost",
          impactKind: "confirmed_cost",
          amountCents: 5000n,
          direction: "increase"
        },
        {
          id: "imp-v2-neg-pay",
          impactKind: "payable_increase",
          amountCents: 5000n,
          direction: "increase"
        }
      ]
    });
    // V2 signed settlement reduces payable by 2000 (from 5000 -> 3000), while usable cash is only 1000.
    // Real raw cash ceiling is 1000 - 3000 = -2000 -> clamped to 0!
    // Old buggy formula computed nonNegative(0 - 3000 + 5000) = 2000!
    const v2NegativeSignedSettlement = {
      id: "v2-neg-signed-set",
      numericProtocolVersion: 2 as const,
      projectId: "project-1",
      projectCode: "XM-001",
      projectName: "测试项目",
      sourceType: "signed_contract_settlement",
      sourceBusinessId: "signed-set-neg-1",
      sourceVersion: 1,
      sourceBusinessCode: "JS-NEG-01",
      occurredAt: "2026-09-10T00:00:00.000Z",
      confirmedAt: "2026-09-10T00:00:00.000Z",
      affiliateBusinessPartyVersionId: "aff-1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "downstream_settlement",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: null,
      amountYuan: "20.0000",
      direction: "neutral",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "outside",
        formalStatus: "confirmed",
        signedAmountYuan: "-20.0000",
        operatingNumericFacts: { protocolVersion: 2, payableDeltaCents: "-2000" }
      },
      impacts: [
        {
          id: "imp-v2-neg-signed-cost",
          numericProtocolVersion: 2 as const,
          impactKind: "confirmed_cost",
          amountCents: null,
          amountYuan: "20.0000",
          direction: "decrease"
        },
        {
          id: "imp-v2-neg-signed-pay",
          numericProtocolVersion: 2 as const,
          impactKind: "payable_decrease",
          amountCents: null,
          amountYuan: "20.0000",
          direction: "decrease"
        }
      ]
    };
    // Also include a V2 exact reimbursement with negative-gap cash so reimbursementPayableCents shifts payable
    const v2Reimbursement = {
      id: "v2-neg-reimb",
      numericProtocolVersion: 2 as const,
      projectId: "project-1",
      projectCode: "XM-001",
      projectName: "测试项目",
      sourceType: "expense_claim_approval",
      sourceBusinessId: "claim-neg-1",
      sourceVersion: 1,
      sourceBusinessCode: "BX-NEG-01",
      occurredAt: "2026-09-10T01:00:00.000Z",
      confirmedAt: "2026-09-10T01:00:00.000Z",
      affiliateBusinessPartyVersionId: "aff-1",
      affiliateNameSnapshot: "施工企业甲",
      factKind: "expense",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: null,
      amountYuan: "1.0000",
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        claimType: "reimbursement",
        requestedAmountYuan: "1.0000",
        companyPayableAmountCents: "100",
        reimbursementLines: [{ id: "line-1", amountYuan: "1.0000" }]
      },
      impacts: [
        {
          id: "imp-v2-reimb-cost",
          numericProtocolVersion: 2 as const,
          impactKind: "confirmed_cost",
          amountCents: null,
          amountYuan: "1.0000",
          direction: "increase",
          costCategoryCode: "project_daily_expense",
          impactSnapshot: { lineId: "line-1" }
        },
        {
          id: "imp-v2-reimb-pay",
          numericProtocolVersion: 2 as const,
          impactKind: "payable_increase",
          amountCents: null,
          amountYuan: "1.0000",
          direction: "increase",
          subjectRole: "payee"
        }
      ]
    };

    const view = reduceOperatingProjection({
      numericProtocolVersion: 2,
      scope: { kind: "project", projectIds: ["project-1"], projectId: "project-1" },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [receipt, legacyPayable, v2NegativeSignedSettlement, v2Reimbursement],
      riskByProject: []
    });
    expect(view.operating.payableCents).toBe("3100");
    expect(view.distribution.cashCeilingCents).toBe("0");
    expect(view.distribution.currentDistributableProfitCents).toBe("0");
  });

  it("零采退款、待补合同暂付款退款与报销公共现金冲销正确扣回 projectExternalPaidCents 且流式与直读一致", () => {
    const spotPay = fact({
      id: "spot-pay-1",
      sourceType: "spot_procurement_payment_execution",
      sourceBusinessId: "spot-exec-1",
      factKind: "downstream_payment",
      amountCents: 10000n,
      direction: "outflow",
      impacts: [{
        id: "imp-spot-pay",
        impactKind: "company_project_funds_decrease",
        amountCents: 10000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const spotRefund = fact({
      id: "spot-refund-1",
      sourceType: "spot_procurement_refund",
      sourceBusinessId: "spot-ref-1",
      factKind: "fund_movement",
      amountCents: 2500n,
      direction: "inflow",
      impacts: [{
        id: "imp-spot-ref",
        impactKind: "company_project_funds_increase",
        amountCents: 2500n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const tempAdvanceExec = fact({
      id: "tca-exec-1",
      sourceType: "temporary_contract_advance_event",
      sourceBusinessId: "tca-e-1",
      factKind: "downstream_payment",
      amountCents: 6000n,
      direction: "outflow",
      sourceSnapshot: { contractRelationship: "non_contract", eventKind: "execution" },
      impacts: [{
        id: "imp-tca-exec",
        impactKind: "company_project_funds_decrease",
        amountCents: 6000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const tempAdvanceRefund = fact({
      id: "tca-ref-1",
      sourceType: "temporary_contract_advance_event",
      sourceBusinessId: "tca-r-1",
      factKind: "fund_movement",
      amountCents: 1500n,
      direction: "inflow",
      sourceSnapshot: { contractRelationship: "non_contract", eventKind: "refund" },
      impacts: [{
        id: "imp-tca-ref",
        impactKind: "company_project_funds_increase",
        amountCents: 1500n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const publicCashClaimPay = fact({
      id: "claim-pub-pay",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-1",
      factKind: "downstream_payment",
      amountCents: 4000n,
      direction: "outflow",
      impacts: [{
        id: "imp-claim-pub-pay",
        impactKind: "public_cash_funds_decrease",
        amountCents: 4000n,
        direction: "decrease",
        subjectKind: "public_cash",
        subjectId: "public_cash"
      }]
    });
    const publicCashClaimReversal = fact({
      id: "claim-pub-rev",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-1:reversal",
      factKind: "downstream_payment",
      amountCents: 4000n,
      direction: "inflow",
      impacts: [{
        id: "imp-claim-pub-rev",
        impactKind: "public_cash_funds_increase",
        amountCents: 4000n,
        direction: "increase",
        subjectKind: "public_cash",
        subjectId: "public_cash"
      }]
    });

    const facts = [spotPay, spotRefund, tempAdvanceExec, tempAdvanceRefund, publicCashClaimPay, publicCashClaimReversal];
    const scope = { kind: "project" as const, projectIds: ["project-1"], projectId: "project-1" };
    const direct = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    // 10000 - 2500 + 6000 - 1500 + 4000 - 4000 = 12000
    expect(direct.integrity.moneyComplete).toBe(true);
    expect(direct.actualFunds.projectExternalPaidCents).toBe("12000");
    // public_cash net = -4000 + 4000 = 0; company net = -10000 + 2500 - 6000 + 1500 = -12000
    expect(direct.actualFunds.netProjectCashPositionCents).toBe("-12000");

    const stream = new OperatingProjectionStreamAccumulator({
      scope,
      cutoffAt: "2026-09-11T00:00:00.000Z"
    });
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map((imp) => ({ ...imp, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [],
      aggregateSeed: stream.result().aggregateSeed
    });
    expect(paged.actualFunds).toEqual(direct.actualFunds);

    // Company subledger excludes public_cash_funds_increase too
    const companyView = reduceOperatingProjection({
      scope: { kind: "company", projectIds: ["project-1"], companyEntityId: "company-a", filters: { companyEntityId: "company-a" } },
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(companyView.actualFunds.confirmedProjectInflowsCents).toBe("4000"); // 2500 + 1500 (NOT +4000 public cash)
    expect(companyView.actualFunds.projectExternalPaidCents).toBe("12000");
  });

  it("reduces confirmedProjectOutflowsCents (not inflating inflows) when expense_claim_payment_execution reversals invert public_cash_funds_decrease and company_project_funds_decrease", () => {
    const publicCashPay = fact({
      id: "claim-pub-orig",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-pub-1",
      entryKind: "original",
      factKind: "downstream_payment",
      amountCents: 4000n,
      direction: "outflow",
      impacts: [{
        id: "imp-claim-pub-orig",
        impactKind: "public_cash_funds_decrease",
        amountCents: 4000n,
        direction: "decrease",
        subjectKind: "public_cash",
        subjectId: "public_cash"
      }]
    });
    const publicCashReversal = fact({
      id: "claim-pub-reversal",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-pub-1:reversal",
      entryKind: "reversal",
      factKind: "downstream_payment",
      amountCents: 4000n,
      direction: "inflow",
      impacts: [{
        id: "imp-claim-pub-reversal",
        impactKind: "public_cash_funds_decrease",
        amountCents: 4000n,
        direction: "increase",
        subjectKind: "public_cash",
        subjectId: "public_cash"
      }]
    });
    const companyPay = fact({
      id: "claim-co-orig",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-co-1",
      entryKind: "original",
      factKind: "downstream_payment",
      amountCents: 7500n,
      direction: "outflow",
      impacts: [{
        id: "imp-claim-co-orig",
        impactKind: "company_project_funds_decrease",
        amountCents: 7500n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const companyReversal = fact({
      id: "claim-co-reversal",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "claim-exec-co-1:reversal",
      entryKind: "reversal",
      factKind: "downstream_payment",
      amountCents: 7500n,
      direction: "inflow",
      impacts: [{
        id: "imp-claim-co-reversal",
        impactKind: "company_project_funds_decrease",
        amountCents: 7500n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });

    const facts = [publicCashPay, publicCashReversal, companyPay, companyReversal];
    const scope = { kind: "project" as const, projectIds: ["project-1"], projectId: "project-1" };
    const direct = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(direct.integrity.moneyComplete).toBe(true);
    expect(direct.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(direct.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("0");
    expect(direct.actualFunds.netProjectCashPositionCents).toBe("0");

    const stream = new OperatingProjectionStreamAccumulator({
      scope,
      cutoffAt: "2026-09-11T00:00:00.000Z"
    });
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map((imp) => ({ ...imp, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [],
      riskByProject: [],
      aggregateSeed: stream.result().aggregateSeed
    });
    expect(paged.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(paged.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(paged.actualFunds).toEqual(direct.actualFunds);

    // Also verify inflow reversal deducts confirmedProjectInflowsCents rather than inflating outflows
    const inflowOrig = fact({
      id: "inflow-orig",
      sourceType: "owner_payment",
      sourceBusinessId: "op-1",
      entryKind: "original",
      factKind: "owner_payment",
      amountCents: 9000n,
      direction: "inflow",
      impacts: [{
        id: "imp-inflow-orig",
        impactKind: "company_project_funds_increase",
        amountCents: 9000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const inflowRev = fact({
      id: "inflow-rev",
      sourceType: "owner_payment",
      sourceBusinessId: "op-1:reversal",
      entryKind: "reversal",
      factKind: "owner_payment",
      amountCents: 9000n,
      direction: "outflow",
      impacts: [{
        id: "imp-inflow-rev",
        impactKind: "company_project_funds_increase",
        amountCents: 9000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "company-a"
      }]
    });
    const directInflowRev = reduceOperatingProjection({
      scope,
      readAt: "2026-09-11T00:00:00.000Z",
      cutoffAt: "2026-09-11T00:00:00.000Z",
      facts: [inflowOrig, inflowRev],
      riskByProject: []
    });
    expect(directInflowRev.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(directInflowRev.actualFunds.confirmedProjectOutflowsCents).toBe("0");
  });
});

describe("Wave 3A：全周期历史期初已付、负余额不吞没、期初对称归集与存量反向收款纠偏", () => {
  const scope = { kind: "project" as const, projectId: "jgxm-001", projectIds: ["jgxm-001"] };
  const readAt = "2026-12-27T08:00:00.000Z";
  const cutoffAt = "2026-12-27T08:00:00.000Z";

  function streamAndDirect(facts: ProjectionFactInput[], customScope = scope) {
    const direct = reduceOperatingProjection({
      scope: customScope,
      readAt,
      cutoffAt,
      facts,
      riskByProject: []
    });
    const stream = new OperatingProjectionStreamAccumulator({
      scope: customScope,
      cutoffAt,
      collectSourceReferenceTotals: true
    });
    for (const row of facts) {
      stream.startFacts([{ ...row, impacts: [] }]);
      stream.addImpacts(row.impacts.map((imp) => ({ ...imp, factId: row.id })));
      stream.finishFacts();
    }
    const paged = reduceOperatingProjection({
      scope: customScope,
      readAt,
      cutoffAt,
      facts: [],
      riskByProject: [],
      aggregateSeed: stream.result().aggregateSeed
    });
    expect(paged.actualFunds).toEqual(direct.actualFunds);
    expect(paged.operating).toEqual(direct.operating);
    expect(paged.profitAndLoss).toEqual(direct.profitAndLoss);
    expect(paged.distribution).toEqual(direct.distribution);
    return { direct, paged };
  }

  it.each(["legacy_wrong_direction", "fixed_direction"] as const)(
    "JGXM-001 真实口径零误差恒等式（%s，流式与直读 100% 一致）",
    (ownerPaymentMode) => {
      const ownerSettlement = fact({
        id: "jgxm-owner-settle",
        projectId: "jgxm-001",
        sourceType: "owner_settlement",
        sourceBusinessId: "os-1",
        factKind: "owner_settlement",
        amountCents: 5_983_487_452n, // 59,834,874.52
        direction: "inflow",
        impacts: [
          { id: "imp-os-inc", impactKind: "confirmed_income", amountCents: 5_983_487_452n, direction: "increase" },
          { id: "imp-os-rec", impactKind: "receivable_increase", amountCents: 5_983_487_452n, direction: "increase" }
        ]
      });
      const ownerReceipt = fact({
        id: "jgxm-owner-paid",
        projectId: "jgxm-001",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "uf-owner-1",
        factKind: "owner_payment",
        amountCents: 5_328_241_408n, // 53,282,414.08
        direction: "inflow",
        sourceSnapshot: {
          factType: "owner_payment_to_affiliate",
          effectDirection: "increase",
          upstreamSettlementId: "os-1"
        },
        impacts: [
          {
            id: "imp-op-ce",
            impactKind: "construction_enterprise_funds_increase",
            amountCents: 5_328_241_408n,
            direction: "increase",
            subjectKind: "construction_enterprise",
            subjectId: "ce-1"
          },
          {
            id: "imp-op-rec",
            impactKind: "receivable_decrease",
            amountCents: 5_328_241_408n,
            direction: ownerPaymentMode === "legacy_wrong_direction" ? "increase" : "decrease",
            subjectKind: "construction_enterprise",
            subjectId: "ce-1"
          }
        ]
      });
      const contractSettlement = fact({
        id: "jgxm-contract-settle",
        projectId: "jgxm-001",
        sourceType: "settlement",
        sourceBusinessId: "set-1",
        factKind: "downstream_settlement",
        amountCents: 2_993_534_008n, // 29,935,340.08
        direction: "outflow",
        sourceSnapshot: { contractId: "ht-1", contractRelationship: "inside" },
        impacts: [
          { id: "imp-cs-cost", impactKind: "confirmed_cost", amountCents: 2_993_534_008n, direction: "increase" },
          { id: "imp-cs-pay", impactKind: "payable_increase", amountCents: 2_993_534_008n, direction: "increase" }
        ]
      });
      const historicalContractPaid = fact({
        id: "jgxm-hist-paid",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:tk-1",
        factKind: "downstream_payment",
        amountCents: 2_069_464_101n, // 20,694,641.01
        direction: "outflow",
        sourceSnapshot: {
          simpleOpeningPaidMode: "settlement_payable_offset",
          contractId: "ht-1",
          contractRelationship: "inside"
        },
        impacts: [
          { id: "imp-hp-pay", impactKind: "payable_decrease", amountCents: 2_069_464_101n, direction: "decrease" }
        ]
      });
      const postGoLiveExpenseApproval = fact({
        id: "jgxm-exp-app",
        projectId: "jgxm-001",
        sourceType: "expense_claim_approval",
        sourceBusinessId: "exp-1",
        factKind: "expense",
        amountCents: 10_402_300n, // 104,023.00
        direction: "outflow",
        impacts: [
          { id: "imp-ea-cost", impactKind: "confirmed_cost", amountCents: 10_402_300n, direction: "increase" },
          { id: "imp-ea-pay", impactKind: "payable_increase", amountCents: 10_402_300n, direction: "increase" }
        ]
      });
      const postGoLiveExpensePaid = fact({
        id: "jgxm-exp-paid",
        projectId: "jgxm-001",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-pay-1",
        factKind: "downstream_payment",
        amountCents: 10_402_300n, // 104,023.00 (no companyAdvance impact -> company holder balance is -10,402,300)
        direction: "outflow",
        impacts: [
          { id: "imp-ep-pay", impactKind: "payable_decrease", amountCents: 10_402_300n, direction: "decrease" },
          {
            id: "imp-ep-cash",
            impactKind: "company_project_funds_decrease",
            amountCents: 10_402_300n,
            direction: "decrease",
            subjectKind: "participating_company",
            subjectId: "co-1"
          }
        ]
      });

      const { direct } = streamAndDirect([
        ownerSettlement,
        ownerReceipt,
        contractSettlement,
        historicalContractPaid,
        postGoLiveExpenseApproval,
        postGoLiveExpensePaid
      ]);

      expect(direct.operating).toMatchObject({
        confirmedIncomeCents: "5983487452",
        confirmedCostCents: "3003936308",
        receivableCents: "655246044",
        payableCents: "924069907"
      });
      expect(direct.profitAndLoss.currentOperatingProfitCents).toBe("2979551144");
      expect(direct.actualFunds).toMatchObject({
        confirmedProjectInflowsCents: "5328241408",
        confirmedProjectOutflowsCents: "10402300",
        historicalOpeningPaidCents: "2069464101",
        cumulativePaidCents: "2079866401",
        projectExternalPaidCents: "2079866401"
      });
      // 核心恒等式：毛利 29,795,511.44 - 业主未付 6,552,460.44 = 23,243,051.00，误差 0 分
      expect(direct.distribution.cashCeilingCents).toBe("2324305100");
      expect(direct.distribution.currentDistributableProfitCents).toBe("2324305100");
    }
  );

  it("归集全部 7 类无现金分录历史期初已付并严格排除对上收款、员工暂支、未付/未知历史费用与 C 级缺口", () => {
    const ownerCash = fact({
      id: "seed-cash",
      projectId: "jgxm-001",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "uf-seed",
      factKind: "owner_payment",
      amountCents: 1_000_000n,
      direction: "inflow",
      impacts: [{
        id: "imp-seed-cash",
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 1_000_000n,
        direction: "increase",
        subjectKind: "construction_enterprise",
        subjectId: "ce-1"
      }]
    });
    const facts: ProjectionFactInput[] = [
      ownerCash,
      // ①a settlement_payable_offset 含超结算预付（normal=100000, advance=50000 -> total=150000）
      fact({
        id: "src-1a",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:tk-a",
        factKind: "downstream_payment",
        amountCents: 150_000n,
        direction: "outflow",
        sourceSnapshot: {
          simpleOpeningPaidMode: "settlement_payable_offset",
          normalPaidCents: "100000",
          advancePaidCents: "50000",
          totalHistoricalPaidCents: "150000"
        },
        impacts: [{ id: "imp-1a", impactKind: "payable_decrease", amountCents: 100_000n, direction: "decrease" }]
      }),
      // ①b advance_opening_paid（仅带 notice 分录）-> +40000
      fact({
        id: "src-1b",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:tk-b",
        factKind: "downstream_payment",
        amountCents: 40_000n,
        direction: "outflow",
        sourceSnapshot: { simpleOpeningPaidMode: "advance_opening_paid" },
        impacts: [{ id: "imp-1b", impactKind: "evidence_gap_notice", amountCents: 40_000n, direction: "notice" }]
      }),
      // ①c generic_historical_cost -> +60000
      fact({
        id: "src-1c",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:tk-c",
        factKind: "expense",
        amountCents: 60_000n,
        direction: "neutral",
        sourceSnapshot: { simpleOpeningPaidMode: "generic_historical_cost" },
        impacts: [{ id: "imp-1c", impactKind: "confirmed_cost", amountCents: 60_000n, direction: "increase" }]
      }),
      // ①d upward_receivable_offset -> 严格排除 (0)
      fact({
        id: "src-1d-excluded",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:tk-up",
        factKind: "fund_movement",
        amountCents: 99_999n,
        direction: "inflow",
        sourceSnapshot: { simpleOpeningPaidMode: "upward_receivable_offset", contractRelationship: "upward" },
        impacts: [{ id: "imp-1d", impactKind: "receivable_decrease", amountCents: 99_999n, direction: "decrease" }]
      }),
      // ①e C 级证据 -> 严格排除 (0)
      fact({
        id: "src-1e-gap",
        projectId: "jgxm-001",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "tk-gap",
        factKind: "downstream_payment",
        evidenceLevel: "C",
        amountCents: 88_888n,
        direction: "outflow",
        impacts: [{ id: "imp-1e", impactKind: "evidence_gap_notice", amountCents: 88_888n, direction: "notice" }]
      }),
      // ② expense_claim_payment_execution (included_in_opening) -> +20000
      fact({
        id: "src-2",
        projectId: "jgxm-001",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exp-open-1",
        factKind: "downstream_payment",
        amountCents: 20_000n,
        direction: "outflow",
        sourceSnapshot: { openingTreatment: "included_in_opening" },
        impacts: [{ id: "imp-2", impactKind: "payable_decrease", amountCents: 20_000n, direction: "decrease" }]
      }),
      // ③ spot_procurement_payment_execution (included_in_opening, notice only) -> +15000
      fact({
        id: "src-3",
        projectId: "jgxm-001",
        sourceType: "spot_procurement_payment_execution",
        sourceBusinessId: "spot-open-1",
        factKind: "downstream_payment",
        amountCents: 15_000n,
        direction: "outflow",
        sourceSnapshot: { openingTreatment: "included_in_opening" },
        impacts: [{ id: "imp-3", impactKind: "evidence_gap_notice", amountCents: 15_000n, direction: "notice" }]
      }),
      // ④a offline_paid_backfill (expense, included_in_opening) -> +25000
      fact({
        id: "src-4a",
        projectId: "jgxm-001",
        sourceType: "offline_paid_backfill",
        sourceBusinessId: "bf-open-1",
        factKind: "expense",
        amountCents: 25_000n,
        direction: "outflow",
        sourceSnapshot: { openingTreatment: "included_in_opening", businessType: "expense_reimbursement" },
        impacts: [{ id: "imp-4a", impactKind: "confirmed_cost", amountCents: 25_000n, direction: "increase" }]
      }),
      // ④b offline_paid_backfill (employee_loan, included_in_opening) -> 严格排除 (0)
      fact({
        id: "src-4b-loan",
        projectId: "jgxm-001",
        sourceType: "offline_paid_backfill",
        sourceBusinessId: "bf-open-loan",
        factKind: "employee_loan",
        amountCents: 77_777n,
        direction: "outflow",
        sourceSnapshot: { openingTreatment: "included_in_opening", businessType: "employee_loan" },
        impacts: [{ id: "imp-4b", impactKind: "receivable_increase", amountCents: 77_777n, direction: "increase" }]
      }),
      // ⑤a history_expense_batch (paid) -> +30000
      fact({
        id: "src-5a",
        projectId: "jgxm-001",
        sourceType: "history_expense_batch",
        sourceBusinessId: "he-row-1",
        factKind: "expense",
        evidenceLevel: "B",
        amountCents: 30_000n,
        direction: "outflow",
        sourceSnapshot: { fact: { paymentStatus: "paid", paidAmountCents: "30000" } },
        impacts: [{ id: "imp-5a", impactKind: "confirmed_cost", amountCents: 30_000n, direction: "increase" }]
      }),
      // ⑤b history_expense_batch (partially_paid: 10000 of 25000) -> +10000
      fact({
        id: "src-5b",
        projectId: "jgxm-001",
        sourceType: "history_expense_batch",
        sourceBusinessId: "he-row-2",
        factKind: "expense",
        evidenceLevel: "B",
        amountCents: 25_000n,
        direction: "outflow",
        sourceSnapshot: { fact: { paymentStatus: "partially_paid", paidAmountCents: "10000" } },
        impacts: [
          { id: "imp-5b-cost", impactKind: "confirmed_cost", amountCents: 25_000n, direction: "increase" },
          { id: "imp-5b-pay", impactKind: "payable_increase", amountCents: 15_000n, direction: "increase" }
        ]
      }),
      // ⑤c history_expense_batch (unpaid & unknown) -> 严格排除 (0)
      fact({
        id: "src-5c-unpaid",
        projectId: "jgxm-001",
        sourceType: "history_expense_batch",
        sourceBusinessId: "he-row-3",
        factKind: "expense",
        evidenceLevel: "B",
        amountCents: 12_000n,
        direction: "outflow",
        sourceSnapshot: { fact: { paymentStatus: "unpaid", paidAmountCents: null } },
        impacts: [
          { id: "imp-5c-cost", impactKind: "confirmed_cost", amountCents: 12_000n, direction: "increase" },
          { id: "imp-5c-pay", impactKind: "payable_increase", amountCents: 12_000n, direction: "increase" }
        ]
      }),
      fact({
        id: "src-5d-unknown",
        projectId: "jgxm-001",
        sourceType: "history_expense_batch",
        sourceBusinessId: "he-row-4",
        factKind: "expense",
        evidenceLevel: "B",
        amountCents: 8_000n,
        direction: "outflow",
        sourceSnapshot: { fact: { paymentStatus: "unknown", paidAmountCents: null } },
        impacts: [{ id: "imp-5d-cost", impactKind: "confirmed_cost", amountCents: 8_000n, direction: "increase" }]
      }),
      // ⑤e history_expense_correction reversal of partially_paid (5000 paid of 15000) -> -5000
      fact({
        id: "src-5e-rev",
        projectId: "jgxm-001",
        sourceType: "history_expense_correction",
        sourceBusinessId: "he-row-5:rev",
        factKind: "expense",
        entryKind: "reversal",
        evidenceLevel: "B",
        amountCents: 15_000n,
        direction: "inflow",
        sourceSnapshot: { originalValues: { paymentStatus: "partially_paid", paidAmountYuan: "50.00" } },
        impacts: [
          { id: "imp-5e-cost", impactKind: "confirmed_cost", amountCents: 15_000n, direction: "decrease" },
          { id: "imp-5e-pay", impactKind: "payable_increase", amountCents: 10_000n, direction: "decrease" }
        ]
      }),
      // ⑥ operating_takeover (downstream_payment, no cash impact) -> +18000
      fact({
        id: "src-6",
        projectId: "jgxm-001",
        sourceType: "operating_takeover",
        sourceBusinessId: "ot-paid-1",
        factKind: "downstream_payment",
        amountCents: 18_000n,
        direction: "outflow",
        impacts: [{ id: "imp-6", impactKind: "payable_decrease", amountCents: 18_000n, direction: "decrease" }]
      }),
      // ⑦ payment_execution (registeredFunding.openingTreatment === "included", no cash impact) -> +22000
      fact({
        id: "src-7",
        projectId: "jgxm-001",
        sourceType: "payment_execution",
        sourceBusinessId: "pe-open-1",
        factKind: "downstream_payment",
        amountCents: 22_000n,
        direction: "outflow",
        sourceSnapshot: { registeredFunding: { openingTreatment: "included" } },
        impacts: [{ id: "imp-7", impactKind: "payable_decrease", amountCents: 22_000n, direction: "decrease" }]
      })
    ];

    // Expected opening paid = 150000 + 40000 + 60000 + 20000 + 15000 + 25000 + 30000 + 10000 - 5000 + 18000 + 22000 = 385000
    const { direct } = streamAndDirect(facts);
    expect(direct.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(direct.actualFunds.historicalOpeningPaidCents).toBe("385000");
    expect(direct.actualFunds.cumulativePaidCents).toBe("385000");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("385000");
    // cashCeiling = 1,000,000 - 385,000 = 615,000 (payable net is negative -> nonNegative(payable)=0)
    expect(direct.distribution.cashCeilingCents).toBe("615000");
  });

  it("自营期初业主直收对称计入累计实收与现金上限；挂靠期初转款不虚增出账且抵消单边蒸发；业主收款红冲不计施工企业已付", () => {
    const ownerSettlement = fact({
      id: "self-os",
      projectId: "jgxm-001",
      sourceType: "owner_settlement",
      sourceBusinessId: "os-self",
      factKind: "owner_settlement",
      amountCents: 500_000n,
      direction: "inflow",
      impacts: [
        { id: "imp-self-os-inc", impactKind: "confirmed_income", amountCents: 500_000n, direction: "increase" },
        { id: "imp-self-os-rec", impactKind: "receivable_increase", amountCents: 500_000n, direction: "increase" }
      ]
    });
    const openingOwnerDirectReceipt = fact({
      id: "self-open-owner-pay",
      projectId: "jgxm-001",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "uf-self-open-1",
      factKind: "owner_payment",
      amountCents: 300_000n,
      direction: "inflow",
      sourceSnapshot: {
        factType: "owner_payment_to_company",
        fundOpeningTreatment: "included_in_opening",
        effectDirection: "increase",
        contractRelationship: "owner"
      },
      impacts: [{
        id: "imp-self-open-rec",
        impactKind: "receivable_decrease",
        amountCents: 300_000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "co-gc"
      }]
    });
    const { direct: selfView } = streamAndDirect([ownerSettlement, openingOwnerDirectReceipt]);
    expect(selfView.actualFunds.companyProjectFundsCents).toBe("0");
    expect(selfView.actualFunds.confirmedProjectInflowsCents).toBe("300000");
    expect(selfView.operating.receivableCents).toBe("200000");
    expect(selfView.distribution.cashCeilingCents).toBe("300000");

    // 挂靠项目：业主付施工企业 400,000 + 业主收款红冲 50,000 + 期初已含施工企业转我方 100,000
    const affiliateFacts: ProjectionFactInput[] = [
      fact({
        id: "aff-owner-in",
        projectId: "jgxm-001",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "uf-aff-1",
        factKind: "owner_payment",
        amountCents: 400_000n,
        direction: "inflow",
        sourceSnapshot: { factType: "owner_payment_to_affiliate", effectDirection: "increase" },
        impacts: [{
          id: "imp-aff-in",
          impactKind: "construction_enterprise_funds_increase",
          amountCents: 400_000n,
          direction: "increase",
          subjectKind: "construction_enterprise",
          subjectId: "ce-1"
        }]
      }),
      fact({
        id: "aff-owner-rev",
        projectId: "jgxm-001",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "uf-aff-1-rev",
        factKind: "owner_payment",
        entryKind: "reversal",
        amountCents: 50_000n,
        direction: "inflow",
        sourceSnapshot: { factType: "owner_payment_to_affiliate", effectDirection: "decrease" },
        impacts: [{
          id: "imp-aff-rev",
          impactKind: "construction_enterprise_funds_increase",
          amountCents: 50_000n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "ce-1"
        }]
      }),
      fact({
        id: "aff-remit-open",
        projectId: "jgxm-001",
        sourceType: "project_upstream_fund_fact",
        sourceBusinessId: "uf-remit-open",
        factKind: "fund_movement",
        amountCents: 100_000n,
        direction: "outflow",
        sourceSnapshot: {
          factType: "affiliate_remittance_to_company",
          fundOpeningTreatment: "included_in_opening",
          effectDirection: "increase"
        },
        impacts: [{
          id: "imp-remit-ce",
          impactKind: "construction_enterprise_funds_decrease",
          amountCents: 100_000n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "ce-1"
        }]
      })
    ];
    const { direct: affView } = streamAndDirect(affiliateFacts);
    // 业主收款红冲绝不算施工企业已付，只有转我方 100,000 算施工企业已付
    expect(affView.actualFunds.constructionEnterprisePaidCents).toBe("100000");
    // 项目汇总视角下，期初已含施工企业转我方绝不虚增 confirmedProjectOutflowsCents
    expect(affView.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(affView.actualFunds.confirmedProjectInflowsCents).toBe("350000");
    // 现金上限抵消 100,000 单边扣减，仍保持 350,000（400,000 - 50,000）不蒸发！
    expect(affView.distribution.cashCeilingCents).toBe("350000");
  });

  it("R1 Audit Item 2: includes temporary_contract_advance_event (execution, included_in_opening) in historicalOpeningPaid, cumulativePaid, projectExternalPaid, and cashCeiling with reversal support", () => {
    const ownerCash = fact({
      id: "r1-2-owner",
      projectId: "jgxm-001",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "uf-owner-r1-2",
      factKind: "owner_payment",
      amountCents: 1_000_000n,
      direction: "inflow",
      impacts: [{
        id: "imp-r1-2-owner",
        impactKind: "company_project_funds_increase",
        amountCents: 1_000_000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    });
    const openingAdvanceExec = fact({
      id: "r1-2-tca-exec",
      projectId: "jgxm-001",
      sourceType: "temporary_contract_advance_event",
      sourceBusinessId: "exec:tca-1",
      factKind: "downstream_payment",
      amountCents: 250_000n,
      direction: "outflow",
      sourceSnapshot: {
        eventKind: "execution",
        openingTreatment: "included_in_opening",
        contractRelationship: "non_contract"
      },
      impacts: [{
        id: "imp-r1-2-tca-rec",
        impactKind: "receivable_increase",
        amountCents: 250_000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    });
    const openingAdvanceReversal = fact({
      id: "r1-2-tca-rev",
      projectId: "jgxm-001",
      sourceType: "temporary_contract_advance_event",
      sourceBusinessId: "exec:tca-1:rev",
      factKind: "downstream_payment",
      entryKind: "reversal",
      amountCents: 50_000n,
      direction: "inflow",
      sourceSnapshot: {
        eventKind: "execution",
        openingTreatment: "included_in_opening",
        contractRelationship: "non_contract"
      },
      impacts: [{
        id: "imp-r1-2-tca-rev-rec",
        impactKind: "receivable_decrease",
        amountCents: 50_000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    });
    // Non-execution contract_bind must NOT be double-counted as opening paid
    const contractBind = fact({
      id: "r1-2-tca-bind",
      projectId: "jgxm-001",
      sourceType: "temporary_contract_advance_event",
      sourceBusinessId: "bind:conv-1",
      factKind: "fund_movement",
      amountCents: 100_000n,
      direction: "neutral",
      sourceSnapshot: {
        eventKind: "contract_bind",
        openingTreatment: "included_in_opening"
      },
      impacts: [{
        id: "imp-r1-2-bind-rec",
        impactKind: "receivable_decrease",
        amountCents: 100_000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    });

    const { direct } = streamAndDirect([
      ownerCash,
      openingAdvanceExec,
      openingAdvanceReversal,
      contractBind
    ]);
    // Net opening advance paid = 250,000 - 50,000 = 200,000
    expect(direct.actualFunds.historicalOpeningPaidCents).toBe("200000");
    expect(direct.actualFunds.cumulativePaidCents).toBe("200000");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("200000");
    // cashStartForCeiling = 1,000,000 - 200,000 = 800,000
    expect(direct.distribution.cashCeilingCents).toBe("800000");
  });

  it("R1 Audit Item 3: uses simpleMode (including simpleOpeningPaidCorrectionMode) for settlement_payable_offset positive and negative corrections", () => {
    const ownerCash = fact({
      id: "r1-3-owner",
      projectId: "jgxm-001",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "uf-owner-r1-3",
      factKind: "owner_payment",
      amountCents: 1_000_000n,
      direction: "inflow",
      impacts: [{
        id: "imp-r1-3-owner",
        impactKind: "company_project_funds_increase",
        amountCents: 1_000_000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-1"
      }]
    });
    // Positive correction with normal 100,000 (payable_decrease) + advance 50,000 -> total 150,000
    const posCorr = fact({
      id: "r1-3-corr-pos",
      projectId: "jgxm-001",
      sourceType: "contract_takeover_historical_payment",
      sourceBusinessId: "simple-opening-paid-correction:corr-1",
      factKind: "downstream_payment",
      entryKind: "correction",
      amountCents: 150_000n,
      direction: "outflow",
      sourceSnapshot: {
        simpleOpeningPaidCorrectionMode: "settlement_payable_offset",
        contractRelationship: "inside"
      },
      impacts: [{
        id: "imp-r1-3-pos-pay",
        impactKind: "payable_decrease",
        amountCents: 100_000n,
        direction: "decrease"
      }]
    });
    // Negative correction reducing normal 40,000 (payable_increase) + advance 20,000 -> total -60,000
    const negCorr = fact({
      id: "r1-3-corr-neg",
      projectId: "jgxm-001",
      sourceType: "contract_takeover_historical_payment",
      sourceBusinessId: "simple-opening-paid-correction:corr-2",
      factKind: "downstream_payment",
      entryKind: "correction",
      amountCents: 60_000n,
      direction: "inflow",
      sourceSnapshot: {
        simpleOpeningPaidCorrectionMode: "settlement_payable_offset",
        contractRelationship: "inside"
      },
      impacts: [{
        id: "imp-r1-3-neg-pay",
        impactKind: "payable_increase",
        amountCents: 40_000n,
        direction: "increase"
      }]
    });

    const { direct } = streamAndDirect([ownerCash, posCorr, negCorr]);
    // Net = +150,000 - 60,000 = +90,000 (previously fell back to payableSignedCents: +100,000 - 40,000 = +60,000)
    expect(direct.actualFunds.historicalOpeningPaidCents).toBe("90000");
    expect(direct.actualFunds.cumulativePaidCents).toBe("90000");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("90000");
    expect(direct.distribution.cashCeilingCents).toBe("910000");
  });

  it("R1 Audit Item 4: retains legacy operating_takeover construction_enterprise_company_payment facts even when persisted with factKind='owner_payment'", () => {
    const legacyTakeoverRemit = fact({
      id: "r1-4-legacy-remit",
      projectId: "jgxm-001",
      sourceType: "operating_takeover",
      sourceBusinessId: "ot-row-remit-1",
      factKind: "owner_payment",
      amountCents: 80_000n,
      direction: "inflow",
      sourceSnapshot: {
        sceneKey: "construction_enterprise_company_payment"
      },
      impacts: [
        {
          id: "imp-r1-4-ce-dec",
          impactKind: "construction_enterprise_funds_decrease",
          amountCents: 80_000n,
          direction: "decrease",
          subjectKind: "construction_enterprise",
          subjectId: "ce-1"
        },
        {
          id: "imp-r1-4-co-inc",
          impactKind: "company_project_funds_increase",
          amountCents: 80_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co-1"
        }
      ]
    });
    const ownerPaymentReversal = fact({
      id: "r1-4-owner-rev",
      projectId: "jgxm-001",
      sourceType: "operating_takeover",
      sourceBusinessId: "ot-row-owner-rev",
      factKind: "owner_payment",
      entryKind: "reversal",
      amountCents: 30_000n,
      direction: "inflow",
      sourceSnapshot: {
        sceneKey: "owner_payment"
      },
      impacts: [{
        id: "imp-r1-4-owner-rev",
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 30_000n,
        direction: "decrease",
        subjectKind: "construction_enterprise",
        subjectId: "ce-1"
      }]
    });

    const { direct } = streamAndDirect([legacyTakeoverRemit, ownerPaymentReversal]);
    // Legacy construction_enterprise_company_payment (80,000) is kept; owner_payment reversal (30,000) stays excluded
    expect(direct.actualFunds.constructionEnterprisePaidCents).toBe("80000");
  });

  it("P0-2: excludes paired same-project company_transfer_event internal transfers from project inflows/outflows/cumulativePaid while keeping cash balances and company subledgers conserved", () => {
    const ownerReceipt = fact({
      id: "p0-2-owner-in",
      projectId: "jgxm-002",
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "upf-1",
      factKind: "owner_payment",
      amountCents: 2_000_000n,
      direction: "inflow",
      impacts: [{
        id: "imp-p0-2-owner-in",
        impactKind: "company_project_funds_increase",
        amountCents: 2_000_000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-a"
      }]
    });
    const transferOut = fact({
      id: "p0-2-tr-out",
      projectId: "jgxm-002",
      sourceType: "company_transfer_event",
      sourceBusinessId: "v2:exec-1:out",
      factKind: "fund_movement",
      amountCents: 84_550_000n,
      direction: "outflow",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        transferId: "tr-jgxm-002-1",
        eventKind: "outgoing"
      },
      impacts: [{
        id: "imp-p0-2-tr-out",
        impactKind: "company_project_funds_decrease",
        amountCents: 84_550_000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "co-a",
        impactSnapshot: { internalTransfer: true }
      }]
    });
    const transferIn = fact({
      id: "p0-2-tr-in",
      projectId: "jgxm-002",
      sourceType: "company_transfer_event",
      sourceBusinessId: "v2:exec-1:in",
      factKind: "fund_movement",
      amountCents: 84_550_000n,
      direction: "inflow",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        transferId: "tr-jgxm-002-1",
        eventKind: "incoming"
      },
      impacts: [{
        id: "imp-p0-2-tr-in",
        impactKind: "company_project_funds_increase",
        amountCents: 84_550_000n,
        direction: "increase",
        subjectKind: "participating_company",
        subjectId: "co-b",
        impactSnapshot: { internalTransfer: true }
      }]
    });
    const realPay = fact({
      id: "p0-2-real-pay",
      projectId: "jgxm-002",
      sourceType: "payment_execution",
      sourceBusinessId: "pay-exec-1",
      factKind: "downstream_payment",
      amountCents: 500_000n,
      direction: "outflow",
      sourceSnapshot: { contractRelationship: "inside" },
      impacts: [{
        id: "imp-p0-2-real-pay",
        impactKind: "company_project_funds_decrease",
        amountCents: 500_000n,
        direction: "decrease",
        subjectKind: "participating_company",
        subjectId: "co-b"
      }]
    });

    const jgxm002Scope = { kind: "project" as const, projectId: "jgxm-002", projectIds: ["jgxm-002"] };
    const { direct, paged: streamed } = streamAndDirect([ownerReceipt, transferOut, transferIn, realPay], jgxm002Scope);
    expect(streamed.actualFunds).toEqual(direct.actualFunds);
    // Same-project ¥845,500 transfer MUST NOT inflate inflows/outflows/cumulativePaid
    expect(direct.actualFunds.confirmedProjectInflowsCents).toBe("2000000");
    expect(direct.actualFunds.confirmedProjectOutflowsCents).toBe("500000");
    expect(direct.actualFunds.cumulativePaidCents).toBe("500000");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("500000");
    // Cash balance conserved: 2,000,000 - 84,550,000 + 84,550,000 - 500,000 = 1,500,000
    expect(direct.actualFunds.companyProjectFundsCents).toBe("1500000");
    expect(direct.actualFunds.netProjectCashPositionCents).toBe("1500000");

    // Company A subledger still sees its real transfer outflow
    const companyA = reduceOperatingProjection({
      scope: { kind: "project", projectId: "jgxm-002", projectIds: ["jgxm-002"], filters: { companyEntityId: "co-a" } },
      readAt: "2026-12-30T00:00:00.000Z",
      cutoffAt: "2026-12-30T00:00:00.000Z",
      facts: [ownerReceipt, transferOut, transferIn, realPay],
      riskByProject: []
    });
    expect(companyA.actualFunds.confirmedProjectOutflowsCents).toBe("84550000");
    expect(companyA.actualFunds.confirmedProjectInflowsCents).toBe("2000000");
  });

  it("P0-2: excludes employee_project_loan_entry disbursement/repayment from project inflows/outflows/cumulativePaid while keeping cash and receivable conserved", () => {
    const loanOut = fact({
      id: "p0-2-loan-out",
      projectId: "jgxm-002",
      sourceType: "employee_project_loan_entry",
      sourceBusinessId: "loan-1",
      factKind: "employee_loan",
      amountCents: 600_000n,
      direction: "outflow",
      sourceSnapshot: { entryType: "disbursement", expenseClaimId: "claim-loan-1" },
      impacts: [
        {
          id: "imp-loan-out-cash",
          impactKind: "company_project_funds_decrease",
          amountCents: 600_000n,
          direction: "decrease",
          subjectKind: "participating_company",
          subjectId: "co-a"
        },
        {
          id: "imp-loan-out-rec",
          impactKind: "receivable_increase",
          amountCents: 600_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co-a"
        }
      ]
    });
    const loanRepay = fact({
      id: "p0-2-loan-repay",
      projectId: "jgxm-002",
      sourceType: "employee_project_loan_entry",
      sourceBusinessId: "loan-1-repay",
      factKind: "employee_loan",
      amountCents: 200_000n,
      direction: "inflow",
      sourceSnapshot: { entryType: "repayment", expenseClaimId: "claim-loan-1" },
      impacts: [
        {
          id: "imp-loan-repay-cash",
          impactKind: "company_project_funds_increase",
          amountCents: 200_000n,
          direction: "increase",
          subjectKind: "participating_company",
          subjectId: "co-a"
        },
        {
          id: "imp-loan-repay-rec",
          impactKind: "receivable_decrease",
          amountCents: 200_000n,
          direction: "decrease",
          subjectKind: "participating_company",
          subjectId: "co-a"
        }
      ]
    });

    const jgxm002Scope = { kind: "project" as const, projectId: "jgxm-002", projectIds: ["jgxm-002"] };
    const { direct, paged: streamed } = streamAndDirect([loanOut, loanRepay], jgxm002Scope);
    expect(streamed.actualFunds).toEqual(direct.actualFunds);
    expect(direct.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(direct.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    expect(direct.actualFunds.cumulativePaidCents).toBe("0");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("0");
    // Cash & receivable strictly conserved: -600,000 + 200,000 = -400,000 cash, +400,000 receivable
    expect(direct.actualFunds.companyProjectFundsCents).toBe("-400000");
    expect(direct.operating.receivableCents).toBe("400000");
    expect(direct.sourceReferenceTotals.find((row) => row.sourceReferenceId === "claim-loan-1")?.confirmedProjectOutflowCents).toBe("600000");
  });

  it("P0-2 + P1 #2: aligns Pre-Wave-3A totalHistoricalPaidCents, outboundLoanOffset paid, and included_in_opening sourceReferenceTotals identically across direct and streaming", () => {
    const preWave3aOverSettled = fact({
      id: "pre-w3a-1",
      projectId: "jgxm-001",
      sourceType: "contract_takeover_historical_payment",
      sourceBusinessId: "simple-opening-paid:tk-1",
      factKind: "downstream_payment",
      entryKind: "original",
      amountCents: 100_000n,
      direction: "outflow",
      sourceSnapshot: {
        simpleOpeningPaidMode: "settlement_payable_offset",
        totalHistoricalPaidCents: "152740",
        contractRelationship: "inside"
      },
      impacts: [{
        id: "imp-pre-w3a-pay",
        impactKind: "payable_decrease",
        amountCents: 100_000n,
        direction: "decrease"
      }]
    });
    const fullOffsetPay = fact({
      id: "full-offset-1",
      projectId: "jgxm-001",
      sourceType: "payment_execution",
      sourceBusinessId: "pe-full-1",
      factKind: "downstream_payment",
      entryKind: "original",
      amountCents: 30_000n,
      direction: "outflow",
      sourceSnapshot: {
        paymentRequestId: "pr-full-1",
        contractRelationship: "inside",
        outboundLoanOffset: {
          id: "olo-1",
          offsetAmountCents: "30000",
          cashPaidCents: "0",
          status: "confirmed"
        }
      },
      impacts: [{
        id: "imp-full-offset-pay",
        impactKind: "payable_decrease",
        amountCents: 30_000n,
        direction: "decrease"
      }]
    });
    const spotOpening = fact({
      id: "spot-opening-1",
      projectId: "jgxm-001",
      sourceType: "spot_procurement_payment_execution",
      sourceBusinessId: "spe-open-1",
      factKind: "downstream_payment",
      entryKind: "original",
      amountCents: 8_000n,
      direction: "outflow",
      sourceSnapshot: {
        paymentId: "sp-open-1",
        openingTreatment: "included_in_opening"
      },
      impacts: [{
        id: "imp-spot-opening",
        impactKind: "evidence_gap_notice",
        amountCents: 8_000n,
        direction: "notice"
      }]
    });

    const { direct, paged: streamed } = streamAndDirect([preWave3aOverSettled, fullOffsetPay, spotOpening]);
    expect(streamed.actualFunds).toEqual(direct.actualFunds);
    expect(streamed.sourceReferenceTotals).toEqual(direct.sourceReferenceTotals);
    // historicalOpeningPaid = 152,740 + 8,000 = 160,740
    expect(direct.actualFunds.historicalOpeningPaidCents).toBe("160740");
    // confirmedProjectOutflows stays cash-only = 0
    expect(direct.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    // cumulativePaid & projectExternalPaid include outboundLoanOffset (+30,000) -> 190,740
    expect(direct.actualFunds.cumulativePaidCents).toBe("190740");
    expect(direct.actualFunds.projectExternalPaidCents).toBe("190740");
    // sourceReferenceTotals covers both outboundLoanOffset and included_in_opening spot procurement
    expect(direct.sourceReferenceTotals.find((r) => r.sourceReferenceId === "pr-full-1")?.confirmedProjectOutflowCents).toBe("30000");
    expect(direct.sourceReferenceTotals.find((r) => r.sourceReferenceId === "sp-open-1")?.confirmedProjectOutflowCents).toBe("8000");
  });
});
