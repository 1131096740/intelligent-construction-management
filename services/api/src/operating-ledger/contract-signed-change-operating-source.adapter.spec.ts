import { Prisma } from "@prisma/client";
import {
  CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
  ContractSignedChangeOperatingSourceAdapter
} from "./contract-signed-change-operating-source.adapter";
import { reduceOperatingProjection } from "../operating-projection/operating-projection.reducer";

describe("ContractSignedChangeOperatingSourceAdapter", () => {
  const effectiveDate = new Date("2026-08-01T00:00:00.000Z");
  const versionEffectiveAt = new Date("2026-08-05T00:00:00.000Z");
  const reviewedDay1 = new Date("2026-08-10T08:00:00.000Z");
  const reviewedDay2 = new Date("2026-08-20T08:00:00.000Z");

  function buildTx({
    contracts = [
      {
        id: "c-inside",
        projectId: "project-1",
        code: "HT-IN-001",
        temporaryCode: null,
        name: "表内材料合同",
        counterparty: "甲供应商",
        voidedAt: null
      },
      {
        id: "c-outside",
        projectId: "project-1",
        code: "HT-OUT-001",
        temporaryCode: null,
        name: "表外劳务合同",
        counterparty: "乙班组",
        voidedAt: null
      },
      {
        id: "c-voided",
        projectId: "project-1",
        code: "HT-VOID-001",
        temporaryCode: null,
        name: "已作废合同",
        counterparty: "丙供应商",
        voidedAt: new Date("2026-08-09T00:00:00.000Z")
      }
    ],
    versions = [
      {
        id: "v-inside",
        contractId: "c-inside",
        versionNo: 1,
        status: "effective",
        effectiveAt: versionEffectiveAt,
        signingSubjectType: "our_company",
        companyEntityVersionId: "company-v1",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "我方工程公司",
        affiliateAssignmentId: "assign-1",
        affiliateBusinessPartyVersionId: "aff-v1"
      },
      {
        id: "v-outside",
        contractId: "c-outside",
        versionNo: 1,
        status: "effective",
        effectiveAt: versionEffectiveAt,
        signingSubjectType: "affiliate",
        companyEntityVersionId: null,
        companyEntityIdSnapshot: null,
        companyEntityNameSnapshot: null,
        affiliateAssignmentId: "assign-1",
        affiliateBusinessPartyVersionId: "aff-v1"
      }
    ],
    changes = [] as Array<Record<string, unknown>>
  } = {}) {
    return {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: effectiveDate
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assign-1",
          businessPartyVersionId: "aff-v1",
          affiliateNameSnapshot: "联营施工企业",
          affiliateCreditCodeSnapshot: "91110000000000000A"
        })
      },
      contract: {
        findMany: jest.fn().mockResolvedValue(contracts),
        findFirst: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(contracts.find((c) => c.id === where.id && !c.voidedAt) ?? null)
        )
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue(versions),
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(versions.find((v) => v.id === where.id) ?? null)
        )
      },
      contractPartySnapshot: {
        findFirst: jest.fn(({ where }: { where: { contractVersionId: string } }) =>
          Promise.resolve(
            where.contractVersionId === "v-inside"
              ? { id: "party-b-in", businessPartyVersionId: "cp-v1" }
              : { id: "party-b-out", businessPartyVersionId: null }
          )
        )
      },
      contractFormalFile: {
        findUnique: jest.fn().mockResolvedValue({ confirmedByUserId: "director-1" }),
        findFirst: jest.fn().mockResolvedValue({ confirmedByUserId: "director-1" })
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue(changes),
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(changes.find((c) => c.id === where.id) ?? null)
        )
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
  }

  it("emits positive and negative verified signed changes, filters by cutoff, and excludes pending/rejected/voided/zero-delta changes", async () => {
    const adapter = new ContractSignedChangeOperatingSourceAdapter();
    const tx = buildTx({
      changes: [
        {
          id: "chg-pos-inside",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          appendixFormalFileId: "app-1",
          sequenceNo: 1,
          status: "approved",
          summary: "增加工程量补充协议",
          amountDeltaYuan: new Prisma.Decimal("2500.5000"),
          precedingAmountYuan: new Prisma.Decimal("10000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("12500.5000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        },
        {
          id: "chg-neg-outside",
          contractId: "c-outside",
          baseVersionId: "v-outside",
          appendixFormalFileId: "app-2",
          sequenceNo: 1,
          status: "approved",
          summary: "核减劳务工程量",
          amountDeltaYuan: new Prisma.Decimal("-400.1250"),
          precedingAmountYuan: new Prisma.Decimal("5000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("4599.8750"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        },
        {
          id: "chg-after-cutoff",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          appendixFormalFileId: "app-3",
          sequenceNo: 2,
          status: "approved",
          summary: "基准日之后的增补",
          amountDeltaYuan: new Prisma.Decimal("1000.0000"),
          precedingAmountYuan: new Prisma.Decimal("12500.5000"),
          effectiveAmountYuan: new Prisma.Decimal("13500.5000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay2
        },
        {
          id: "chg-pending",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          appendixFormalFileId: "app-4",
          sequenceNo: 3,
          status: "pending_review",
          summary: "待复核协议",
          amountDeltaYuan: new Prisma.Decimal("999.0000"),
          precedingAmountYuan: new Prisma.Decimal("13500.5000"),
          effectiveAmountYuan: new Prisma.Decimal("14499.5000"),
          reviewedByUserId: null,
          reviewedAt: null
        },
        {
          id: "chg-rejected",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          appendixFormalFileId: "app-5",
          sequenceNo: 4,
          status: "rejected",
          summary: "已驳回协议",
          amountDeltaYuan: new Prisma.Decimal("888.0000"),
          precedingAmountYuan: new Prisma.Decimal("13500.5000"),
          effectiveAmountYuan: new Prisma.Decimal("14388.5000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        },
        {
          id: "chg-zero",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          appendixFormalFileId: "app-6",
          sequenceNo: 5,
          status: "approved",
          summary: "仅变更付款约定零增减",
          amountDeltaYuan: new Prisma.Decimal("0.0000"),
          precedingAmountYuan: new Prisma.Decimal("12500.5000"),
          effectiveAmountYuan: new Prisma.Decimal("12500.5000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        },
        {
          id: "chg-voided-contract",
          contractId: "c-voided",
          baseVersionId: "v-voided",
          appendixFormalFileId: "app-7",
          sequenceNo: 1,
          status: "approved",
          summary: "作废合同补充协议",
          amountDeltaYuan: new Prisma.Decimal("500.0000"),
          precedingAmountYuan: new Prisma.Decimal("1000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("1500.0000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        }
      ]
    });

    const cutoff = new Date("2026-08-15T23:59:59.999+08:00");
    const snapshots = await adapter.readProjectSnapshots(tx as never, "project-1", cutoff);

    expect(snapshots.map((s) => s.sourceBusinessId)).toEqual([
      "chg-pos-inside",
      "chg-neg-outside"
    ]);

    const insideFact = adapter.toOperatingFactInput(snapshots[0]!);
    expect(insideFact.entryKind).toBe("original");
    expect(insideFact.input).toMatchObject({
      projectId: "project-1",
      sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
      sourceBusinessId: "chg-pos-inside",
      sourceBusinessCode: "HT-IN-001/补充协议#1",
      sourceVersion: 1,
      factKind: "downstream_contract",
      numericProtocolVersion: 2,
      amountCents: null,
      amountYuan: "2500.5000",
      direction: "neutral",
      evidenceLevel: "A",
      subjects: {
        debtor: { kind: "participating_company", id: "company-v1" },
        creditor: { kind: "downstream_counterparty", id: "cp-v1" }
      },
      impacts: [
        expect.objectContaining({
          impactKind: "contract_commitment_reference",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "2500.5000",
          direction: "increase",
          subjectRole: "debtor"
        })
      ]
    });

    const outsideFact = adapter.toOperatingFactInput(snapshots[1]!);
    expect(outsideFact.input).toMatchObject({
      sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
      sourceBusinessId: "chg-neg-outside",
      amountYuan: "400.1250",
      subjects: {
        debtor: { kind: "construction_enterprise", id: "aff-v1" },
        creditor: { kind: "downstream_counterparty", id: "contract_party_snapshot:party-b-out" }
      },
      impacts: [
        expect.objectContaining({
          impactKind: "contract_commitment_reference",
          amountYuan: "400.1250",
          direction: "decrease"
        })
      ]
    });

    // Without cutoff, the day-2 approved change is included as well
    const allSnapshots = await adapter.readProjectSnapshots(tx as never, "project-1");
    expect(allSnapshots.map((s) => s.sourceBusinessId)).toEqual([
      "chg-pos-inside",
      "chg-neg-outside",
      "chg-after-cutoff"
    ]);
  });

  it("returns empty array for empty baseline and returns null from readSourceSnapshot for unverified or zero-delta changes", async () => {
    const adapter = new ContractSignedChangeOperatingSourceAdapter();
    const emptyTx = buildTx({ changes: [] });
    expect(await adapter.readProjectSnapshots(emptyTx as never, "project-1")).toEqual([]);

    const tx = buildTx({
      changes: [
        {
          id: "chg-pending",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          sequenceNo: 1,
          status: "pending_review",
          summary: "待复核",
          amountDeltaYuan: new Prisma.Decimal("100.0000"),
          precedingAmountYuan: new Prisma.Decimal("1000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("1100.0000"),
          reviewedByUserId: null,
          reviewedAt: null
        },
        {
          id: "chg-zero",
          contractId: "c-inside",
          baseVersionId: "v-inside",
          sequenceNo: 2,
          status: "approved",
          summary: "零增减",
          amountDeltaYuan: new Prisma.Decimal("0.0000"),
          precedingAmountYuan: new Prisma.Decimal("1000.0000"),
          effectiveAmountYuan: new Prisma.Decimal("1000.0000"),
          reviewedByUserId: "director-1",
          reviewedAt: reviewedDay1
        }
      ]
    });

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
        sourceBusinessId: "chg-pending"
      })
    ).resolves.toBeNull();
    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
        sourceBusinessId: "chg-zero"
      })
    ).resolves.toBeNull();
  });

  it("falls back to jg_list_contract_signed_changes_v1 when direct table SELECT is denied (42501)", async () => {
    const adapter = new ContractSignedChangeOperatingSourceAdapter();
    const tx = buildTx({ changes: [] });
    tx.contractSignedChange.findMany.mockRejectedValue(
      new Error("permission denied for table ContractSignedChange (42501)")
    );
    tx.$queryRaw.mockImplementation((sql: TemplateStringsArray, _versionId: string, _projectId: string, contractId: string) => {
      if (sql.join("").includes("jg_list_contract_signed_changes_v1") && contractId === "c-inside") {
        return Promise.resolve([
          {
            id: "chg-secdef-1",
            baseVersionId: "v-inside",
            sequenceNo: 1,
            status: "approved",
            summary: "受限角色通过安全函数读取",
            amountDeltaYuan: new Prisma.Decimal("300.0000"),
            precedingAmountYuan: new Prisma.Decimal("1000.0000"),
            effectiveAmountYuan: new Prisma.Decimal("1300.0000"),
            reviewedAt: reviewedDay1,
            appendixFileId: "file-appendix-1"
          }
        ]);
      }
      return Promise.resolve([]);
    });

    const snapshots = await adapter.readProjectSnapshots(tx as never, "project-1");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
      sourceBusinessId: "chg-secdef-1",
      sourceBusinessCode: "HT-IN-001/补充协议#1"
    });
  });

  it("converges contract_signed_change facts cleanly in operating-projection reducer alongside contract_version", () => {
    const projection = reduceOperatingProjection({
      numericProtocolVersion: 2,
      scope: { kind: "project", projectIds: ["project-1"] },
      readAt: "2026-08-15T00:00:00.000Z",
      cutoffAt: "2026-08-15T23:59:59.999Z",
      riskByProject: [],
      facts: [
        {
          id: "fact-base",
          projectId: "project-1",
          projectCode: "P1",
          projectName: "测试项目",
          sourceType: "contract_version",
          sourceBusinessId: "v-inside",
          sourceBusinessCode: "HT-IN-001",
          factKind: "downstream_contract",
          evidenceLevel: "A",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "10000.0000",
          direction: "neutral",
          occurredAt: "2026-08-05T00:00:00.000Z",
          confirmedAt: "2026-08-05T00:00:00.000Z",
          isBeforeOperatingLedgerEffectiveDate: false,
          sourceSnapshot: { contractRelationship: "inside" },
          impacts: [
            {
              id: "imp-base",
              impactKind: "contract_commitment_reference",
              numericProtocolVersion: 2,
              amountCents: null,
              amountYuan: "10000.0000",
              direction: "increase",
              subjectRole: "debtor",
              subjectKind: "participating_company",
              subjectId: "company-v1"
            }
          ]
        } as never,
        {
          id: "fact-chg-inc",
          projectId: "project-1",
          projectCode: "P1",
          projectName: "测试项目",
          sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
          sourceBusinessId: "chg-1",
          sourceBusinessCode: "HT-IN-001/补充协议#1",
          factKind: "downstream_contract",
          evidenceLevel: "A",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "2500.5000",
          direction: "neutral",
          occurredAt: "2026-08-10T08:00:00.000Z",
          confirmedAt: "2026-08-10T08:00:00.000Z",
          isBeforeOperatingLedgerEffectiveDate: false,
          sourceSnapshot: { contractRelationship: "inside" },
          impacts: [
            {
              id: "imp-chg-inc",
              impactKind: "contract_commitment_reference",
              numericProtocolVersion: 2,
              amountCents: null,
              amountYuan: "2500.5000",
              direction: "increase",
              subjectRole: "debtor",
              subjectKind: "participating_company",
              subjectId: "company-v1"
            }
          ]
        } as never,
        {
          id: "fact-chg-dec",
          projectId: "project-1",
          projectCode: "P1",
          projectName: "测试项目",
          sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
          sourceBusinessId: "chg-2",
          sourceBusinessCode: "HT-IN-001/补充协议#2",
          factKind: "downstream_contract",
          evidenceLevel: "A",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "500.2500",
          direction: "neutral",
          occurredAt: "2026-08-12T08:00:00.000Z",
          confirmedAt: "2026-08-12T08:00:00.000Z",
          isBeforeOperatingLedgerEffectiveDate: false,
          sourceSnapshot: { contractRelationship: "inside" },
          impacts: [
            {
              id: "imp-chg-dec",
              impactKind: "contract_commitment_reference",
              numericProtocolVersion: 2,
              amountCents: null,
              amountYuan: "500.2500",
              direction: "decrease",
              subjectRole: "debtor",
              subjectKind: "participating_company",
              subjectId: "company-v1"
            }
          ]
        } as never
      ]
    });

    expect(projection.commitments.contractCommitmentYuan).toBe("12000.2500");
    expect(
      projection.relationshipTotals.find((row) => row.relationship === "inside")
        ?.contractCommitmentYuan
    ).toBe("12000.2500");
    expect(
      projection.sourceDrilldown.filter(
        (row) => row.sourceType === CONTRACT_SIGNED_CHANGE_SOURCE_TYPE
      )
    ).toEqual([
      expect.objectContaining({
        sourceTypeLabel: "合同补充协议",
        sourceBusinessId: "chg-1",
        amountYuan: "2500.5000"
      }),
      expect.objectContaining({
        sourceTypeLabel: "合同补充协议",
        sourceBusinessId: "chg-2",
        amountYuan: "-500.2500"
      })
    ]);
  });
});
