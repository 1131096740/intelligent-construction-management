import {
  CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_TYPE,
  contractLegacyDebtOffsetProjectionFacts,
  loadActiveContractLegacyDebtOffsets,
  type ActiveContractLegacyDebtOffsetRow
} from "./contract-legacy-debt-offset-projection";
import { reduceOperatingProjection } from "./operating-projection.reducer";

describe("contractLegacyDebtOffsetProjectionFacts & OperatingProjection integration", () => {
  const project = { id: "proj-1", code: "JGXM-002", name: "一标段" };
  const xiongchengId = "co-xiongcheng";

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
    costBearingCompanySubject: {
      kind: "participating_company",
      id: companyId,
      name: "云南雄程商贸有限公司"
    },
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

  it("reduces new project confirmed_cost and inside company subledger cost without altering contract settled/payable or bank/cash balances", () => {
    const offsetRow: ActiveContractLegacyDebtOffsetRow = {
      id: "ld-1",
      code: "LD-20261218-001",
      projectId: project.id,
      sourceKind: "inside_contract",
      contractId: "contract-1",
      affiliateContractFactId: null,
      linkedCompanyEntityId: xiongchengId,
      linkedCompanyNameSnapshot: "云南雄程商贸有限公司",
      contractCodeSnapshot: "HT-001",
      contractNameSnapshot: "钢筋采购合同",
      supplierName: "昆明钢铁贸易",
      legacyProjectName: "2021年老国道改造工程",
      amountCents: 120_000_000n, // 120万
      occurredOn: "2026-12-18",
      confirmedAt: new Date("2026-12-18T05:00:00.000Z")
    };

    const offsetFacts = contractLegacyDebtOffsetProjectionFacts(offsetRow, project);
    expect(offsetFacts).toHaveLength(1);
    expect(offsetFacts[0]!.sourceType).toBe(CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_TYPE);
    expect(offsetFacts[0]!.impacts[0]!.description).toContain("抵扣老项目旧欠冲减原成本");
    expect(offsetFacts[0]!.impacts[0]!.description).toContain("2021年老国道改造工程");

    // Original paper settlement is 300万; 120万 is legacy debt offset -> true new project cost is 180万
    const facts = [baseSettlementFact(300_000_000n), ...offsetFacts];
    const projectView = reduceOperatingProjection({
      scope: { kind: "project", projectIds: [project.id], projectId: project.id },
      readAt: "2026-12-18T08:00:00.000Z",
      cutoffAt: "2026-12-18T08:00:00.000Z",
      facts,
      riskByProject: []
    });

    // Confirmed cost drops accurately from 300万 to 180万
    expect(projectView.operating.confirmedCostCents).toBe("180000000");
    // Revenue untouched
    expect(projectView.operating.confirmedIncomeCents).toBe("0");
    // Contract paper settled & payable completely untouched (300万, no fake overpayment!)
    expect(projectView.operating.payableCents).toBe("300000000");
    expect(projectView.contractDrilldown).toEqual([
      {
        contractKey: "HT-001",
        settledCents: "300000000",
        paidCents: "0",
        unpaidCents: "300000000"
      }
    ]);
    // Bank / cash actual funds completely untouched
    expect(projectView.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(projectView.actualFunds.confirmedProjectOutflowsCents).toBe("0");
    // Participating company cost attribution drops 120万 cleanly
    expect(
      projectView.costAttribution.byBearingCompany.find(row => row.id === xiongchengId)?.costCents
    ).toBe("180000000");

    // Company subledger view also sees 180万 net cost
    const companyView = reduceOperatingProjection({
      scope: {
        kind: "company",
        projectIds: [project.id],
        companyEntityId: xiongchengId,
        filters: { companyEntityId: xiongchengId }
      },
      readAt: "2026-12-18T08:00:00.000Z",
      cutoffAt: "2026-12-18T08:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(companyView.operating.confirmedCostCents).toBe("180000000");
    expect(companyView.actualFunds.confirmedProjectInflowsCents).toBe("0");
    expect(companyView.actualFunds.confirmedProjectOutflowsCents).toBe("0");
  });

  it("projects outside_contract offset at project level without attributing to any company subledger", () => {
    const offsetRow: ActiveContractLegacyDebtOffsetRow = {
      id: "ld-outside-1",
      code: "LD-20261218-002",
      projectId: project.id,
      sourceKind: "outside_contract",
      contractId: null,
      affiliateContractFactId: "aff-contract-1",
      linkedCompanyEntityId: xiongchengId, // even if passed, outside_contract must not attribute to inside company
      linkedCompanyNameSnapshot: null,
      contractCodeSnapshot: "BW-009",
      contractNameSnapshot: "表外土方合同",
      supplierName: "李氏土石方班组",
      legacyProjectName: "2020年旧城改造",
      amountCents: 50_000_000n,
      occurredOn: "2026-12-18",
      confirmedAt: new Date("2026-12-18T05:00:00.000Z")
    };

    const facts = contractLegacyDebtOffsetProjectionFacts(offsetRow, project);
    expect(facts).toHaveLength(1);
    expect(facts[0]!.operatingLevel).toBe("project");
    expect(facts[0]!.costBearingCompanySubject).toBeNull();
    expect(facts[0]!.impacts[0]!.subjectId).toBeNull();
  });

  it("loads only point-in-time active rows (confirmedAt <= readAt, occurredOn <= cutoffDate, reversedAt null or > readAt)", async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: "ld-ok",
        code: "LD-20261218-001",
        projectId: project.id,
        sourceKind: "inside_contract",
        contractId: "c-1",
        affiliateContractFactId: null,
        linkedCompanyEntityId: xiongchengId,
        linkedCompanyNameSnapshot: "雄程商贸",
        contractCodeSnapshot: "HT-001",
        contractNameSnapshot: "钢材合同",
        supplierName: "钢贸商",
        legacyProjectName: "老项目A",
        amountCents: 10_000_000n,
        occurredOn: "2026-12-18",
        confirmedAt: new Date("2026-12-18T04:00:00.000Z")
      },
      {
        id: "ld-unconfirmed",
        confirmedAt: null
      }
    ]);
    const tx = { contractLegacyDebtOffset: { findMany } } as never;
    const cutoffAt = new Date("2026-12-18T10:00:00.000Z");
    const readAt = new Date("2026-12-18T12:00:00.000Z");

    const loaded = await loadActiveContractLegacyDebtOffsets(tx, [project.id], cutoffAt, readAt);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.id).toBe("ld-ok");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: { in: [project.id] },
          status: { in: ["confirmed", "reversed"] },
          occurredOn: { lte: "2026-12-18" },
          confirmedAt: { lte: readAt },
          OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
        })
      })
    );
  });
});
