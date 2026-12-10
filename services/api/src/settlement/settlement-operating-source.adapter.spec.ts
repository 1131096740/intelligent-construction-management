import { SettlementOperatingSourceAdapter } from "./settlement-operating-source.adapter";

describe("SettlementOperatingSourceAdapter", () => {
  it.each([
    ["material_purchase", "material"],
    ["equipment_rental", "machinery_and_rental"],
    ["labor_subcontract", "crew_and_labor"],
    ["professional_subcontract", "professional_subcontract"]
  ] as const)(
    "maps effective %s settlement to one controlled %s cost",
    async (contractTypeKey, expectedCategory) => {
      const adapter = new SettlementOperatingSourceAdapter();
      const tx = settlementTx(contractTypeKey);
      const snapshot = await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "settlement-1"
      });

      const { entryKind, input } = adapter.toOperatingFactInput(snapshot!);
      expect(entryKind).toBe("original");
      expect(input).toEqual(
        expect.objectContaining({
          sourceType: "settlement",
          sourceBusinessId: "settlement-1",
          sourceBusinessCode: "SET-202608-001",
          sourceVersion: 4,
          factKind: "downstream_settlement",
          amountCents: 1_000_00n,
          subjects: {
            debtor: { kind: "participating_company", id: "company-version-1" },
            creditor: {
              kind: "downstream_counterparty",
              id: "counterparty-version-1"
            }
          }
        })
      );
      expect(input.impacts).toEqual([
        expect.objectContaining({
          sourceImpactKey: "confirmed_cost",
          impactKind: "confirmed_cost",
          amountCents: 1_000_00n,
          costCategoryCode: expectedCategory
        }),
        expect.objectContaining({
          sourceImpactKey: "payable_increase",
          impactKind: "payable_increase",
          amountCents: 900_00n
        })
      ]);
    }
  );

  it("uses the frozen construction enterprise as debtor for affiliate contracts", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const tx = settlementTx("professional_subcontract", {
      signingSubjectType: "affiliate",
      companyEntityVersionId: null
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-1"
    });

    expect(adapter.toOperatingFactInput(snapshot!).input.subjects.debtor).toEqual({
      kind: "construction_enterprise",
      id: "affiliate-version-1"
    });
  });

  it("requires an effective status and a formally confirmed archive", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const tx = settlementTx("material_purchase");
    (tx.settlement.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "draft-1"
      })
    ).resolves.toBeNull();
    expect(tx.settlement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["effective", "partially_paid", "paid"] }
        })
      })
    );
  });

  it("uses takeover activation and settlement evidence for the synthetic opening settlement", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const tx = Object.assign(settlementTx("material_purchase"), {
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          activatedAt: new Date("2026-08-13T08:00:00.000Z"),
          activatedByUserId: "finance-director-1",
          confirmedByUserId: "finance-director-1",
          takeoverLevel: "A",
          signedAt: new Date("2026-07-01T00:00:00.000Z")
        })
      },
      contractTakeoverContractFacts: {
        findUnique: jest.fn().mockResolvedValue({
          signedAt: new Date("2026-07-01T00:00:00.000Z"),
          contractFactsSnapshot: { settlementCutoffDate: "2026-07-31" }
        })
      },
      contractTakeoverSettlementEvidence: {
        findFirst: jest.fn().mockResolvedValue({ id: "takeover-evidence-1" })
      }
    });
    tx.settlement.findFirst.mockResolvedValue({
      id: "settlement-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "HT-OPEN-takeover-1",
      status: "effective",
      amountCents: 900_00n,
      payableAmountCents: 800_00n,
      periodEnd: null,
      calculationVersion: null,
      governanceVersion: null,
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-1",
      updatedAt: new Date("2026-08-13T08:00:00.000Z")
    });
    tx.contractTakeoverCorrection.findMany.mockResolvedValue([
      { deltaSnapshot: { amountCents: "-10000" } }
    ]);
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-1"
    });

    expect(snapshot).not.toBeNull();
    expect(snapshot?.sourceSnapshot).toEqual(
      expect.objectContaining({
        archiveEvidenceId: "takeover-evidence-1",
        occurredAt: "2026-07-31T00:00:00.000Z",
        amountCents: "100000",
        payableAmountCents: "90000"
      })
    );
  });

  it("emits internal upward receivable (no downstream cost/payable) for simple upward historical takeover initial settlement (#626)", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const tx = settlementTx("professional_subcontract", {
      signingSubjectType: "upward",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: {
          affiliate: {
            assignmentId: "affiliate-assignment-1",
            businessPartyVersionId: "affiliate-version-1",
            name: "施工企业甲",
            creditCode: "91310000000000000X"
          },
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyName: "我方参与公司A"
        }
      }
    });
    const confirmedAt = new Date("2026-08-15T00:00:00.000Z");
    tx.settlement.findFirst.mockResolvedValueOnce({
      id: "settlement-upward-open-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "HT-OPEN-takeover-upward-1",
      periodLabel: "历史期初",
      status: "effective",
      amountCents: 12_000_000n,
      payableAmountCents: 12_000_000n,
      periodEnd: null,
      calculationVersion: 1,
      governanceVersion: 1,
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-upward-1",
      updatedAt: confirmedAt
    });
    tx.contractPartySnapshot.findFirst.mockResolvedValueOnce({
      businessPartyVersionId: null,
      snapshot: { name: "我方参与公司A" }
    });
    tx.contractTakeover.findUnique.mockResolvedValueOnce({
      activatedAt: confirmedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      takeoverLevel: "A",
      signedAt: new Date("2024-06-01T00:00:00.000Z")
    });
    Object.assign(tx, {
      contractTakeoverContractFacts: { findUnique: jest.fn().mockResolvedValue(null) },
      contractTakeoverSettlementEvidence: {
        findFirst: jest.fn().mockResolvedValue({ id: "takeover-evidence-upward-1" })
      }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-upward-open-1"
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.sourceSnapshot).toEqual(
      expect.objectContaining({
        contractRelationship: "upward",
        companyEntityId: "company-1",
        occurredAt: confirmedAt.toISOString()
      })
    );

    const fact = adapter.toOperatingFactInput(snapshot!);
    expect(fact.entryKind).toBe("original");
    expect(fact.input.subjects).toEqual({
      debtor: { kind: "construction_enterprise", id: "affiliate-version-1" },
      creditor: { kind: "participating_company", id: "company-1" }
    });
    expect(fact.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_increase",
        amountCents: 12_000_000n,
        subjectRole: "creditor",
        impactSnapshot: { relationship: "upward", projectConsolidation: "exclude_internal" }
      })
    ]);
  });

  it("uses takeover activatedAt as occurredAt for downstream simple takeover initial settlement (#667)", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = settlementTx("labor_subcontract", {
      signingSubjectType: "affiliate",
      draftData: {
        historicalTakeover: true,
        relationship: "outside",
        simpleTakeover: { entry: "simple_takeover" }
      }
    });
    tx.settlement.findFirst.mockResolvedValueOnce({
      id: "settlement-simple-open-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "HT-OPEN-takeover-simple-1",
      periodLabel: "历史期初",
      status: "effective",
      amountCents: 141_017_588n,
      payableAmountCents: 141_017_588n,
      periodEnd: null,
      calculationVersion: 1,
      governanceVersion: 1,
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-simple-1",
      updatedAt: activatedAt
    });
    tx.contractTakeover.findUnique.mockResolvedValueOnce({
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      takeoverLevel: "A",
      signedAt: new Date("2025-03-12T00:00:00.000Z")
    });
    Object.assign(tx, {
      contractTakeoverContractFacts: { findUnique: jest.fn().mockResolvedValue(null) },
      contractTakeoverSettlementEvidence: {
        findFirst: jest.fn().mockResolvedValue({ id: "takeover-evidence-simple-1" })
      }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-simple-open-1"
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.sourceSnapshot).toEqual(
      expect.objectContaining({
        occurredAt: activatedAt.toISOString(),
        amountCents: "141017588",
        payableAmountCents: "141017588"
      })
    );
  });

  it("uses row.periodEnd (not confirmation.confirmedAt) for a subsequent normal settlement on a simple-takeover contract", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const periodEnd = new Date("2026-12-20T00:00:00.000Z");
    const confirmedAt = new Date("2026-12-25T08:00:00.000Z");
    const tx = settlementTx("labor_subcontract", {
      signingSubjectType: "affiliate",
      draftData: {
        historicalTakeover: true,
        relationship: "outside",
        simpleTakeover: { entry: "simple_takeover" }
      }
    });
    tx.settlement.findFirst.mockResolvedValueOnce({
      id: "settlement-subsequent-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "SET-202612-002",
      periodLabel: "2026年12月进度结算",
      status: "effective",
      amountCents: 50_000_00n,
      payableAmountCents: 45_000_00n,
      periodEnd,
      calculationVersion: 2,
      governanceVersion: 1,
      sourceType: "normal",
      sourceTakeoverId: null,
      updatedAt: confirmedAt
    });
    tx.settlementSignedDocument.findFirst.mockResolvedValueOnce({
      id: "signed-document-2",
      confirmedByUserId: "contract-director-1",
      confirmedAt
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-subsequent-1"
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.sourceSnapshot).toEqual(
      expect.objectContaining({
        occurredAt: periodEnd.toISOString(),
        confirmedAt: confirmedAt.toISOString()
      })
    );
  });

  it("emits internal upward receivable for Option A simple upward initial settlement with signingSubjectType=our_company (#682)", async () => {
    const adapter = new SettlementOperatingSourceAdapter();
    const confirmedAt = new Date("2026-12-10T08:00:00.000Z");
    const tx = settlementTx("material_purchase", {
      signingSubjectType: "our_company",
      affiliateAssignmentId: null,
      affiliateBusinessPartyVersionId: null,
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          affiliate: {
            assignmentId: "affiliate-assignment-1",
            businessPartyVersionId: "affiliate-version-1",
            name: "施工企业甲",
            creditCode: "91310000000000000X"
          },
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyName: "我方参与公司A"
        }
      }
    });
    tx.settlement.findFirst.mockResolvedValueOnce({
      id: "settlement-upward-opt-a",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "HT-OPEN-takeover-upward-opt-a",
      periodLabel: "历史期初",
      status: "effective",
      amountCents: 2_915_000n,
      payableAmountCents: 2_915_000n,
      periodEnd: null,
      calculationVersion: 1,
      governanceVersion: 1,
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-upward-opt-a",
      updatedAt: confirmedAt
    });
    tx.contractPartySnapshot.findFirst.mockResolvedValueOnce({
      businessPartyVersionId: null,
      snapshot: { name: "我方参与公司A" }
    });
    tx.contractTakeover.findUnique.mockResolvedValueOnce({
      activatedAt: confirmedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      takeoverLevel: "A",
      signedAt: new Date("2025-03-01T00:00:00.000Z")
    });
    Object.assign(tx, {
      contractTakeoverContractFacts: { findUnique: jest.fn().mockResolvedValue(null) },
      contractTakeoverSettlementEvidence: {
        findFirst: jest.fn().mockResolvedValue({ id: "takeover-evidence-opt-a" })
      }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-upward-opt-a"
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.sourceSnapshot).toEqual(
      expect.objectContaining({
        contractRelationship: "upward",
        companyEntityId: "company-1",
        occurredAt: confirmedAt.toISOString()
      })
    );

    const fact = adapter.toOperatingFactInput(snapshot!);
    expect(fact.input.operatingLevel).toBe("participating_company");
    expect(fact.input.subjects).toEqual({
      debtor: { kind: "construction_enterprise", id: "affiliate-version-1" },
      creditor: { kind: "participating_company", id: "company-1" }
    });
    expect(fact.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_increase",
        amountCents: 2_915_000n,
        subjectRole: "creditor",
        impactSnapshot: { relationship: "upward", projectConsolidation: "exclude_internal" }
      })
    ]);
  });
});

function settlementTx(
  contractTypeKey: string,
  versionOverrides: Record<string, unknown> = {}
) {
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    settlement: {
      findFirst: jest.fn().mockResolvedValue({
        id: "settlement-1",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        code: "SET-202608-001",
        status: "effective",
        amountCents: 1_000_00n,
        payableAmountCents: 900_00n,
        periodEnd: new Date("2026-08-12T00:00:00.000Z"),
        calculationVersion: 4,
        governanceVersion: 1,
        updatedAt: new Date("2026-08-13T08:00:00.000Z")
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    contractTakeover: {
      findUnique: jest.fn().mockResolvedValue(null)
    },
    contractTakeoverCorrection: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null)
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({ contractTypeKey })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        signingSubjectType: "our_company",
        companyEntityVersionId: "company-version-1",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X",
        ...versionOverrides
      })
    },
    contractPartySnapshot: {
      findFirst: jest.fn().mockResolvedValue({
        businessPartyVersionId: "counterparty-version-1",
        snapshot: { name: "供应商乙" }
      })
    },
    settlementSignedDocument: {
      findFirst: jest.fn().mockResolvedValue({
        id: "signed-document-1",
        confirmedByUserId: "contract-director-1",
        confirmedAt: new Date("2026-08-13T08:00:00.000Z")
      })
    },
    settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      })
    }
  };
}
