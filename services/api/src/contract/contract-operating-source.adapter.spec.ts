import { ContractOperatingSourceAdapter } from "./contract-operating-source.adapter";
import { reduceOperatingProjection } from "../operating-projection/operating-projection.reducer";
import type { OperatingSourceSnapshot } from "../operating-ledger/operating-source-adapter";
const adapter = new ContractOperatingSourceAdapter();
function snapshot(delta: string, id: string): OperatingSourceSnapshot {
  return { projectId: "p", sourceType: "contract_version", sourceBusinessId: id, sourceBusinessCode: "合同一", sourceVersion: 1, status: "confirmed", sourceSnapshot: {
    signingSubjectType: "our_company", companyEntityVersionId: "company", contractRelationship: "inside",
    counterpartyName: "供应商", counterpartyVersionId: "supplier-v1", commitmentDeltaCents: delta, amountNature: "fixed", occurredAt: "2026-10-01T00:00:00.000Z",
    confirmedAt: "2026-10-01T00:00:00.000Z", confirmedByUserId: "confirmer", operatingLedgerEffectiveDate: "2026-09-01T00:00:00.000Z",
    affiliate: { assignmentId: "a", businessPartyVersionId: "av", name: "施工企业" }
  } };
}
describe("合同承诺与成本分离", () => {
  it("四位新版净增减同时承接前版已投影排除及后续复核，不重复或漏抵减",async()=>{
    const prior={id:"prior-v2",contractId:"c",versionNo:1,effectiveAt:new Date("2026-09-01"),numericProtocolVersion:2,amountYuan:"1.5340",amountCents:153n,amountLimitType:"capped",documentContentRevision:1};
    const version={...prior,id:"next-v2",versionNo:2,effectiveAt:new Date("2026-10-01"),amountYuan:"2.0000",amountCents:200n,supersedesVersionId:prior.id,signingSubjectType:"our_company",companyEntityVersionId:"company-v1"};
    const later={leftSourceRef:"contract:c",rightSourceRef:"affiliate:x",confirmedAt:new Date("2026-09-15"),frozenSources:[{ref:"contract:c",version:"prior-v2:1",formal:true,coverageNumericProtocolVersion:2,excludedDeltaYuan:"0.0020"}]};
    const current={leftSourceRef:"contract:c",rightSourceRef:"affiliate:x",confirmedAt:new Date("2026-10-01"),frozenSources:[{ref:"contract:c",version:"next-v2:1"}],coverage:[{scope:"已验批次",numericProtocolVersion:2,leftAmountCents:null,rightAmountCents:null,leftAmountYuan:"0.0040",rightAmountYuan:"0.0040",owner:"right"}]};
    const tx={contractEconomicReview:{findMany:jest.fn(async({where}:{where:{confirmedAt:{gt?:Date}}})=>where.confirmedAt.gt?[later]:[current])},operatingFact:{findFirst:jest.fn(async()=>({sourceSnapshot:{numericProtocolVersion:2,economicExcludedYuan:"0.0010"}}))},contractVersion:{findUnique:jest.fn(async()=>version),findUniqueOrThrow:jest.fn(async({where}:{where:{id:string}})=>where.id===prior.id?prior:version)},contract:{findFirst:jest.fn(async()=>({id:"c"})),findUniqueOrThrow:jest.fn(async()=>({id:"c",projectId:"p",code:"HT1",counterparty:"供应商"}))},contractArchiveFile:{findFirst:jest.fn(async()=>({confirmedByUserId:"reviewer"}))},contractFormalFile:{findFirst:jest.fn(async()=>null)},contractTakeover:{findFirst:jest.fn(async()=>null)},project:{findUnique:jest.fn(async()=>({operatingLedgerEffectiveDate:new Date("2026-09-01")}))},projectAffiliateAssignment:{findFirst:jest.fn(async()=>({id:"a",businessPartyVersionId:"av",affiliateNameSnapshot:"施工企业"}))},contractPartySnapshot:{findFirst:jest.fn(async()=>({businessPartyVersionId:"supplier-v1"}))}};
    const source=await adapter.readSourceSnapshot(tx as never,{projectId:"p",sourceType:"contract_version",sourceBusinessId:version.id});
    expect(source!.sourceSnapshot).toMatchObject({economicExcludedYuan:"0.0040",commitmentDeltaYuan:"0.4650"});
    expect(adapter.toOperatingFactInput(source!).input).toMatchObject({numericProtocolVersion:2,amountCents:null,amountYuan:"0.4650"});
  });
  it.each([["capped", 600000000n, "100000000"], ["capped", 480000000n, "-20000000"], ["uncapped", 0n, "-500000000"]])("从正式版本推导%s金额%s的差额为%s", async (amountLimitType, amountCents, expected) => {
    const first = { id: "v1", contractId: "c", effectiveAt: new Date("2026-09-01"), amountLimitType: "capped", amountCents: 500000000n };
    const second = { id: "v2", contractId: "c", versionNo: 2, effectiveAt: new Date("2026-10-01"), amountLimitType, amountCents, supersedesVersionId: "v1", signingSubjectType: "our_company", companyEntityVersionId: "company-v1" };
    const tx = { contractEconomicReview:{findMany:jest.fn().mockResolvedValue([])}, operatingFact:{findFirst:jest.fn().mockResolvedValue(null)}, contractVersion: { findUnique: jest.fn().mockResolvedValue(second), findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => where.id === "v1" ? first : second) },
      contract: { findFirst: jest.fn().mockResolvedValue({ id: "c" }), findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "c", projectId: "p", code: "HT1", counterparty: "供应商" }) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue({ confirmedByUserId: "reviewer" }) }, contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) }, contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      project: { findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date("2026-09-01") }) },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "a", businessPartyVersionId: "av", affiliateNameSnapshot: "施工企业" }) },
      contractPartySnapshot: { findFirst: jest.fn().mockResolvedValue({ businessPartyVersionId: "supplier-v1" }) }
    };
    const result = await adapter.readSourceSnapshot(tx as never, { projectId: "p", sourceType: "contract_version", sourceBusinessId: "v2" });
    expect(tx.contractFormalFile.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: "active", purpose: "mutually_signed_final", confirmedAt: { not: null }, confirmedByUserId: { not: null } }) }));
    expect(result?.sourceSnapshot.commitmentDeltaCents).toBe(expected);
    expect(result?.sourceSnapshot.counterpartyVersionId).toBe("supplier-v1");
  });
  it("从正式四位版本读取1.5340元并生成同精度承诺，不采用旧分兼容值", async () => {
    const version = { id: "precise-v1", contractId: "c", versionNo: 1, effectiveAt: new Date("2026-10-01"), numericProtocolVersion: 2, amountYuan: "1.5340", amountCents: 153n, amountLimitType: "capped", supersedesVersionId: null, signingSubjectType: "our_company", companyEntityVersionId: "company-v1" };
    const tx = { contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) }, operatingFact: { findFirst: jest.fn().mockResolvedValue(null) }, contractVersion: { findUnique: jest.fn().mockResolvedValue(version), findUniqueOrThrow: jest.fn().mockResolvedValue(version) },
      contract: { findFirst: jest.fn().mockResolvedValue({ id: "c" }), findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "c", projectId: "p", code: "HT1", counterparty: "供应商" }) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue({ confirmedByUserId: "reviewer" }) }, contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) }, contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      project: { findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date("2026-09-01") }) }, projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "a", businessPartyVersionId: "av", affiliateNameSnapshot: "施工企业" }) }, contractPartySnapshot: { findFirst: jest.fn().mockResolvedValue({ businessPartyVersionId: "supplier-v1" }) }
    };
    const source = await adapter.readSourceSnapshot(tx as never, { projectId: "p", sourceType: "contract_version", sourceBusinessId: "precise-v1" });
    expect(source).not.toBeNull();
    const { input } = adapter.toOperatingFactInput(source!);
    expect(input).toMatchObject({ numericProtocolVersion: 2, amountCents: null, amountYuan: "1.5340" });
    expect(input.impacts).toEqual([expect.objectContaining({ numericProtocolVersion: 2, amountCents: null, amountYuan: "1.5340", direction: "increase" })]);
  });

  it.each([["capped", "known", "2.0000"], ["uncapped", "unknown", null]])("前版%s的新版本总价待定时冻结双方金额状态并保留未知差额提示", async (priorStatus, priorState, priorYuan) => {
    const prior = { id: "prior-v1", contractId: "c", versionNo: 1, effectiveAt: new Date("2026-09-01"), numericProtocolVersion: 1, amountCents: priorStatus === "uncapped" ? 0n : 200n, amountLimitType: priorStatus };
    const version = { id: "unknown-v2", contractId: "c", versionNo: 2, effectiveAt: new Date("2026-10-01"), numericProtocolVersion: 2, amountYuan: null, amountCents: 0n, amountLimitType: "uncapped", supersedesVersionId: "prior-v1", signingSubjectType: "our_company", companyEntityVersionId: "company-v1" };
    const tx = { contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) }, operatingFact: { findFirst: jest.fn().mockResolvedValue(null) }, contractVersion: { findUnique: jest.fn().mockResolvedValue(version), findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => where.id === prior.id ? prior : version) }, contract: { findFirst: jest.fn().mockResolvedValue({ id: "c" }), findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "c", projectId: "p", code: "HT1", counterparty: "供应商" }) }, contractArchiveFile: { findFirst: jest.fn().mockResolvedValue({ confirmedByUserId: "reviewer" }) }, contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) }, contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) }, project: { findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date("2026-09-01") }) }, projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue({ id: "a", businessPartyVersionId: "av", affiliateNameSnapshot: "施工企业" }) }, contractPartySnapshot: { findFirst: jest.fn().mockResolvedValue({ businessPartyVersionId: "supplier-v1" }) } };
    const source = await adapter.readSourceSnapshot(tx as never, { projectId: "p", sourceType: "contract_version", sourceBusinessId: version.id });
    const { input } = adapter.toOperatingFactInput(source!);
    expect(input).toMatchObject({ numericProtocolVersion: 2, amountCents: null, amountYuan: null });
    expect(input.impacts[0]).toMatchObject({ amountYuan: null, direction: "notice" });
    expect(source!.sourceSnapshot).toMatchObject({ supersedesVersionId: prior.id, currentAmount: { protocolVersion: 2, amountState: "unknown", amountYuan: null, sourceAmountStatus: "uncapped" }, priorAmount: { versionId: prior.id, protocolVersion: 1, amountState: priorState, amountYuan: priorYuan, sourceAmountStatus: priorStatus } });
  });

  it("500万元合同增加100万元再减少20万元，承诺580万元、成本仍零", () => {
    const facts = ["500000000", "100000000", "-20000000"].map((delta, index) => {
      const source = snapshot(delta, String(index)); const { input } = adapter.toOperatingFactInput(source);
      if (input.numericProtocolVersion === 2) throw new Error("此原分测试要求V1");
      expect(input.impacts.map((i) => i.impactKind)).toEqual(["contract_commitment_reference"]);
      return { id: String(index), projectId: "p", projectCode: "项目一", projectName: "项目一", sourceType: input.sourceType,
        sourceBusinessId: input.sourceBusinessId, sourceVersion: 1, sourceBusinessCode: "合同一",
        occurredAt: input.occurredAt.toISOString(), confirmedAt: input.confirmedAt.toISOString(),
        affiliateBusinessPartyVersionId: "av", affiliateNameSnapshot: "施工企业", factKind: input.factKind,
        operatingLevel: input.operatingLevel, evidenceLevel: input.evidenceLevel, amountCents: input.amountCents,
        direction: input.direction, sourceSnapshot: input.sourceSnapshot, entryKind: "original",
        impacts: input.impacts.map((impact) => { if (impact.numericProtocolVersion === 2) throw new Error("此原分测试要求V1"); return { ...impact, id: String(index) }; }) };
    });
    const result = reduceOperatingProjection({ scope: { kind: "project", projectId: "p", projectIds: ["p"] },
      readAt: "2026-10-19T00:00:00.000Z", cutoffAt: "2026-10-19T00:00:00.000Z", facts, riskByProject: [] });
    expect(result.commitments.contractCommitmentCents).toBe("580000000");
    expect(result.operating.confirmedCostCents).toBe("0");
    expect(result.operating.payableCents).toBe("0");
    expect(result.relationshipTotals?.find((r) => r.relationship === "inside")?.contractCommitmentCents).toBe("580000000");
  });
  it("拒绝缺少真实签约公司", () => {
    const source = snapshot("100", "1"); source.sourceSnapshot = { ...source.sourceSnapshot, companyEntityVersionId: null };
    expect(() => adapter.toOperatingFactInput(source)).toThrow("签约主体");
  });
  it("明确未定合同不会伪造成本或应付", () => {
    const source = snapshot("0", "1"); source.sourceSnapshot = { ...source.sourceSnapshot, amountNature: "uncapped" };
    const { input } = adapter.toOperatingFactInput(source);
    expect(input.amountCents).toBe(0n);
    expect(input.basisSnapshot).toMatchObject({ amountNature: "uncapped" });
  });
  it("极简对上历史合同接管只形成内部合同承诺依据且不报错缺下游受控单位 (#626)", async () => {
    const effectiveAt = new Date("2026-10-01T00:00:00.000Z");
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-upward-1",
          contractId: "c-upward-1",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "upward",
          numericProtocolVersion: 2,
          amountCents: 50_000_000n,
          amountLimitType: "capped",
          effectiveAt,
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            historicalUpwardAuthority: {
              affiliate: {
                assignmentId: "aff-1",
                businessPartyVersionId: "aff-ver-1",
                name: "施工企业甲",
                creditCode: "91530100CE0001"
              },
              companyEntityId: "comp-1",
              companyEntityVersionId: "comp-ver-1",
              companyName: "我方参与公司A"
            }
          }
        }),
        findUniqueOrThrow: jest.fn()
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "c-upward-1",
          projectId: "p",
          code: "DS-2026-001",
          temporaryCode: "DS-2026-001",
          name: "对上历史分包合同",
          source: "historical_takeover"
        }),
        findUniqueOrThrow: jest.fn()
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-up-1",
          takeoverLevel: "A",
          signedAt: new Date("2024-03-01T00:00:00.000Z"),
          activatedAt: effectiveAt,
          activatedByUserId: "director-1"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          businessPartyVersionId: "aff-ver-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91530100CE0001"
        })
      }
    };
    tx.contractVersion.findUniqueOrThrow.mockResolvedValue(await tx.contractVersion.findUnique());
    tx.contract.findUniqueOrThrow.mockResolvedValue(await tx.contract.findFirst());

    const read = await adapter.readSourceSnapshot(tx as never, {
      projectId: "p",
      sourceType: "contract_version",
      sourceBusinessId: "v-upward-1"
    });
    expect(read).not.toBeNull();
    expect(read?.sourceSnapshot).toMatchObject({
      contractRelationship: "upward",
      historicalTakeoverId: "takeover-up-1",
      occurredAt: effectiveAt.toISOString(),
      companyEntityIdSnapshot: "comp-1"
    });

    const fact = adapter.toOperatingFactInput(read!);
    expect(fact.input.subjects).toEqual({
      debtor: { kind: "construction_enterprise", id: "aff-ver-1" },
      creditor: { kind: "participating_company", id: "comp-1" }
    });
    expect(fact.input.impacts[0]).toMatchObject({
      impactKind: "contract_commitment_reference",
      description: "对上历史合同仅作为内部合同承诺依据"
    });
  });
  it("极简对上历史合同接管在 Option A（signingSubjectType=our_company + simpleTakeover + isHistoricalUpwardDraft）下仍走内部对上路径 (#682)", async () => {
    const effectiveAt = new Date("2026-10-01T00:00:00.000Z");
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-upward-opt-a",
          contractId: "c-upward-opt-a",
          versionNo: 1,
          changeType: "original",
          status: "effective",
          signingSubjectType: "our_company",
          numericProtocolVersion: 2,
          amountCents: 100_466_009n,
          amountLimitType: "capped",
          effectiveAt,
          companyEntityIdSnapshot: "comp-1",
          companyEntityVersionId: "comp-ver-1",
          affiliateAssignmentId: null,
          affiliateBusinessPartyVersionId: null,
          draftData: {
            historicalTakeover: true,
            relationship: "upward",
            simpleTakeover: { entry: "simple_takeover" },
            historicalUpwardAuthority: {
              affiliate: {
                assignmentId: "aff-1",
                businessPartyVersionId: "aff-ver-1",
                name: "施工企业甲",
                creditCode: "91530100CE0001"
              },
              companyEntityId: "comp-1",
              companyEntityVersionId: "comp-ver-1",
              companyName: "我方参与公司A"
            }
          }
        }),
        findUniqueOrThrow: jest.fn()
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "c-upward-opt-a",
          projectId: "p",
          code: "DS-2026-002",
          temporaryCode: "DS-2026-002",
          name: "管材购销对上历史合同",
          source: "historical_takeover"
        }),
        findUniqueOrThrow: jest.fn()
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-up-opt-a",
          takeoverLevel: "A",
          signedAt: new Date("2025-03-01T00:00:00.000Z"),
          activatedAt: effectiveAt,
          activatedByUserId: "director-1"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          businessPartyVersionId: "aff-ver-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91530100CE0001"
        })
      }
    };
    tx.contractVersion.findUniqueOrThrow.mockResolvedValue(await tx.contractVersion.findUnique());
    tx.contract.findUniqueOrThrow.mockResolvedValue(await tx.contract.findFirst());

    const read = await adapter.readSourceSnapshot(tx as never, {
      projectId: "p",
      sourceType: "contract_version",
      sourceBusinessId: "v-upward-opt-a"
    });
    expect(read).not.toBeNull();
    expect(read?.sourceSnapshot).toMatchObject({
      contractRelationship: "upward",
      historicalTakeoverId: "takeover-up-opt-a",
      occurredAt: effectiveAt.toISOString(),
      companyEntityIdSnapshot: "comp-1"
    });

    const fact = adapter.toOperatingFactInput(read!);
    expect(fact.input.subjects).toEqual({
      debtor: { kind: "construction_enterprise", id: "aff-ver-1" },
      creditor: { kind: "participating_company", id: "comp-1" }
    });
    expect(fact.input.impacts[0]).toMatchObject({
      impactKind: "contract_commitment_reference",
      amountCents: 100_466_009n,
      description: "对上历史合同仅作为内部合同承诺依据"
    });
  });
});

function inlineArchiveSource(): OperatingSourceSnapshot {
  const party = { id: "paper-party", contractVersionId: "archive-v1", roleKey: "party_b", displayOrder: 0,
    businessPartyVersionId: null, snapshot: { name: "本单供货单位", unifiedSocialCreditCode: "" } };
  return { ...snapshot("0", "archive-v1"), sourceSnapshot: {
    ...snapshot("0", "archive-v1").sourceSnapshot,
    numericProtocolVersion: 2, commitmentDeltaYuan: null, archiveProtocolVersion: 2, archiveBusinessDay: "2026-10-01",
    contractId: "contract", contractVersionId: "archive-v1", companyEntityIdSnapshot: "company-id",
    counterpartyVersionId: null, counterpartySnapshotId: party.id, counterpartySubjectId: "contract_party_snapshot:paper-party",
    sourceBasis: { sourceLocator: { contractId: "contract", contractVersionId: "archive-v1" }, subjects: { parties: [party] } }
  } };
}
describe("表内当单相对方的已归档经营身份", () => {
  it("复用本单冻结相对方身份，未知金额仍只形成承诺且不建全局单位", () => {
    expect(adapter.toOperatingFactInput(inlineArchiveSource()).input).toMatchObject({
      numericProtocolVersion: 2, amountYuan: null, amountCents: null,
      subjects: { creditor: { kind: "downstream_counterparty", id: "contract_party_snapshot:paper-party" } },
      impacts: [{ impactKind: "contract_commitment_reference", direction: "notice", amountYuan: null }]
    });
  });
  it.each([
    { counterpartySnapshotId: "unrelated-row" },
    { counterpartySubjectId: "contract_party_snapshot:unrelated-row" },
    { counterpartyVersionId: "invented-global-version" },
    { contractId: "another-contract" }
  ])("拒绝改变已冻结相对方locator或伪造受控版本 %p", changed => {
    const source = inlineArchiveSource();source.sourceSnapshot = { ...source.sourceSnapshot, ...changed };
    expect(() => adapter.toOperatingFactInput(source)).toThrow("相对方");
  });
  it.each(["contractVersionId", "roleKey"])("拒绝纸面相对方的%s跨版本或换角色", field => {
    const source = inlineArchiveSource();
    source.sourceSnapshot = { ...source.sourceSnapshot, sourceBasis: {
      sourceLocator: { contractId: "contract", contractVersionId: "archive-v1" }, subjects: { parties: [{
        id: "paper-party", contractVersionId: "archive-v1", roleKey: "party_b", displayOrder: 0,
        businessPartyVersionId: null, snapshot: { name: "本单供货单位" }, [field]: "another"
      }] }
    } };
    expect(() => adapter.toOperatingFactInput(source)).toThrow("相对方");
  });
});
