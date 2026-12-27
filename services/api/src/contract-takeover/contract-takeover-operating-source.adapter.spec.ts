import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  ContractTakeoverHistoricalPaymentOperatingSourceAdapter,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "./contract-takeover-operating-source.adapter";
import { buildContractTakeoverOperatingCorrectionSnapshot } from "./contract-takeover-operating-correction";

describe("ContractTakeoverHistoricalPaymentOperatingSourceAdapter", () => {
  it("maps an activated A-level payment to funds, payable and advance impacts without confirmed cost", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: "historical-payment-1"
    });

    const mapped = adapter.toOperatingFactInput(snapshot!);

    expect(mapped.entryKind).toBe("original");
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "downstream_payment",
        evidenceLevel: "A",
        amountCents: 150_000n,
        sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
        subjects: {
          debtor: { kind: "participating_company", id: "company-1" },
          approvedPayer: { kind: "participating_company", id: "company-1" },
          actualPayer: { kind: "participating_company", id: "company-1" },
          payee: {
            kind: "downstream_counterparty",
            id: "counterparty-version-1"
          }
        }
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        sourceImpactKey: "payable:initial-settlement-1",
        impactKind: "payable_decrease",
        amountCents: 100_000n
      }),
      expect.objectContaining({
        sourceImpactKey: "company_project_funds_decrease",
        impactKind: "company_project_funds_decrease",
        amountCents: 150_000n
      }),
      expect.objectContaining({
        sourceImpactKey: "historical_advance",
        impactKind: "company_advance_for_project_increase",
        amountCents: 50_000n
      })
    ]);
    expect(mapped.input.impacts).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ impactKind: "confirmed_cost" })
      ])
    );
    expect(mapped.input.isBeforeOperatingLedgerEffectiveDate).toBe(true);
  });

  it("maps simple takeover downstream settlement opening paid to payable_decrease without deducting current cash (#667)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-simple-1",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: "initial-settlement-1",
      historicalSettledCents: 141_017_588n,
      historicalPaidCents: 118_000_000n,
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "YNJT1-2025-001",
      name: "土石方工程",
      counterparty: "供应商",
      contractTypeKey: "labor_subcontract"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "affiliate",
      draftData: { historicalTakeover: true, relationship: "outside", simpleTakeover: { entry: "simple_takeover" } },
      companyEntityIdSnapshot: null,
      companyEntityVersionId: null,
      companyEntityNameSnapshot: null,
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-simple-1")
    });
    expect(snapshot).not.toBeNull();
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.entryKind).toBe("original");
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "downstream_payment",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: 118_000_000n,
        occurredAt: activatedAt
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        amountCents: 118_000_000n,
        direction: "decrease"
      })
    ]);
    expect(mapped.input.impacts.some(i => i.impactKind.includes("funds_decrease"))).toBe(false);
  });

  it("includes historicalAdvancePaidCents in fact.amountCents without over-reducing payable when paid > settled (T-02)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-simple-overpaid",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: "initial-settlement-1",
      historicalSettledCents: 2_000_000n,
      historicalPaidCents: 2_000_000n,
      historicalAdvancePaidCents: 3_000_000n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-ADV-001",
      name: "超结预付材料合同",
      counterparty: "供应商",
      contractTypeKey: "material_purchase"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      settlementMode: "settlement_required",
      draftData: { historicalTakeover: true, relationship: "inside", simpleTakeover: { entry: "simple_takeover" } },
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-simple-overpaid")
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceSnapshot).toMatchObject({
      simpleOpeningPaidMode: "settlement_payable_offset",
      amountCents: "5000000",
      normalPaidCents: "2000000",
      advancePaidCents: "3000000",
      totalHistoricalPaidCents: "5000000",
      historicalAdvancePaidCents: "3000000"
    });
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.entryKind).toBe("original");
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "downstream_payment",
        amountCents: 5_000_000n
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        amountCents: 2_000_000n,
        direction: "decrease"
      })
    ]);
    expect(mapped.input.impacts.some((i) => i.impactKind.includes("funds_decrease"))).toBe(false);
  });

  it("emits advance_opening_paid downstream_payment fact when normalPaidCents is 0 and historicalAdvancePaidCents > 0 (T-02)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-simple-pure-advance",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: null,
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      historicalAdvancePaidCents: 3_000_000n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-ADV-002",
      name: "零结算纯预付合同",
      counterparty: "供应商",
      contractTypeKey: "material_purchase"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      settlementMode: "settlement_required",
      draftData: { historicalTakeover: true, relationship: "inside", simpleTakeover: { entry: "simple_takeover" } },
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-simple-pure-advance")
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceSnapshot).toMatchObject({
      simpleOpeningPaidMode: "advance_opening_paid",
      amountCents: "3000000",
      normalPaidCents: "0",
      advancePaidCents: "3000000"
    });
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.entryKind).toBe("original");
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "downstream_payment",
        operatingLevel: "project",
        direction: "outflow",
        evidenceLevel: "A",
        amountCents: 3_000_000n
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "evidence_gap_notice",
        direction: "notice",
        amountCents: 3_000_000n
      })
    ]);
    expect(mapped.input.impacts.some((i) => i.impactKind === "payable_decrease")).toBe(false);
    expect(mapped.input.impacts.some((i) => i.impactKind.includes("funds_decrease"))).toBe(false);
  });

  it("maps simple takeover downstream generic contract opening paid directly to confirmed_cost without cash deduction (#667)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-generic-1",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-2",
      contractVersionId: "version-2",
      paymentTermsVersionId: "terms-2",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: null,
      historicalSettledCents: 0n,
      historicalPaidCents: 5_000_000n,
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-GEN-001",
      name: "设计咨询历史合同",
      counterparty: "设计院",
      contractTypeKey: "other"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      settlementMode: "direct_payment",
      draftData: { historicalTakeover: true, relationship: "inside", simpleTakeover: { entry: "simple_takeover" } },
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: null,
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-generic-1")
    });
    expect(snapshot).not.toBeNull();
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "expense",
        operatingLevel: "project",
        direction: "neutral",
        amountCents: 5_000_000n,
        subjects: {
          debtor: { kind: "participating_company", id: "company-1" },
          costBearingCompany: { kind: "participating_company", id: "company-1" },
          creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" }
        }
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "confirmed_cost",
        costCategoryCode: "other_project_cost",
        amountCents: 5_000_000n,
        direction: "increase"
      })
    ]);
  });

  it("maps simple takeover upward opening received to receivable_decrease with internal consolidation exclusion (#667)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-09T10:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-upward-1",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-3",
      contractVersionId: "version-3",
      paymentTermsVersionId: "terms-3",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: "initial-settlement-upward-1",
      historicalSettledCents: 12_000_000n,
      historicalPaidCents: 10_000_000n,
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "DS-2026-001",
      name: "对上专业分包",
      counterparty: "我方公司",
      contractTypeKey: "professional_subcontract"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "upward",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          affiliate: {
            assignmentId: "affiliate-assignment-1",
            businessPartyVersionId: "affiliate-version-1",
            name: "施工企业甲"
          },
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyName: "我方公司"
        }
      },
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-upward-1")
    });
    expect(snapshot).not.toBeNull();
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "fund_movement",
        operatingLevel: "participating_company",
        direction: "inflow",
        amountCents: 10_000_000n
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 10_000_000n,
        direction: "decrease",
        impactSnapshot: { relationship: "upward", projectConsolidation: "exclude_internal" }
      })
    ]);
  });

  it("maps Option A simple upward opening received (signingSubjectType=our_company + isHistoricalUpwardDraft) to receivable_decrease (#682)", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const activatedAt = new Date("2026-12-10T08:00:00.000Z");
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      id: "takeover-upward-opt-a",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-3",
      contractVersionId: "version-3",
      paymentTermsVersionId: "terms-3",
      takeoverLevel: "A",
      activatedAt,
      activatedByUserId: "director-1",
      confirmedByUserId: "director-1",
      historicalInitialSettlementId: "initial-settlement-upward-opt-a",
      historicalSettledCents: 2_915_000n,
      historicalPaidCents: 2_915_000n,
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedAt: activatedAt
    });
    tx.contractTakeoverHistoricalPayment.findFirst = jest.fn().mockResolvedValue(null);
    tx.contract.findUnique.mockResolvedValue({
      code: "DS-2026-002",
      name: "管材购销对上合同",
      counterparty: "我方公司",
      contractTypeKey: "material_purchase"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          affiliate: {
            assignmentId: "affiliate-assignment-1",
            businessPartyVersionId: "affiliate-version-1",
            name: "施工企业甲"
          },
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyName: "我方公司"
        }
      },
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: null,
      affiliateBusinessPartyVersionId: null,
      affiliateNameSnapshot: null
    });
    tx.contractPartySnapshot.findFirst.mockResolvedValue({
      businessPartyVersionId: null,
      snapshot: { name: "我方公司" }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId("takeover-upward-opt-a")
    });
    expect(snapshot).not.toBeNull();
    const mapped = adapter.toOperatingFactInput(snapshot!);
    expect(mapped.input).toEqual(
      expect.objectContaining({
        factKind: "fund_movement",
        operatingLevel: "participating_company",
        direction: "inflow",
        amountCents: 2_915_000n
      })
    );
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 2_915_000n,
        direction: "decrease",
        impactSnapshot: { relationship: "upward", projectConsolidation: "exclude_internal" }
      })
    ]);
  });

  it.each(["NONE", "C"])(
    "maps an activated %s-level historical payment into the formal operating ledger",
    async (level) => {
      const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
      const tx = historicalPaymentTx();
      tx.contractTakeover.findFirst.mockResolvedValue({
        ...(await tx.contractTakeover.findFirst()),
        takeoverLevel: level
      });

      const snapshot = await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "historical-payment-1"
      });

      const mapped = adapter.toOperatingFactInput(snapshot!);
      expect(mapped.entryKind).toBe("original");
      expect(mapped.input).toEqual(
        expect.objectContaining({
          factKind: "downstream_payment",
          evidenceLevel: level === "NONE" ? "C" : level,
          amountCents: 150_000n
        })
      );
      expect(mapped.input.impacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceImpactKey: "payable:initial-settlement-1",
            impactKind: "payable_decrease"
          })
        ])
      );
    }
  );

  it.each([true, false])("only treats a verified and vouched inside payment as opening history (voucher: %s)", async (withVoucher) => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      ...(await tx.contractTakeover.findFirst()), takeoverLevel: "NONE"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      ...(await tx.contractVersion.findUnique()),
      draftData: {
        historicalTakeover: true, relationship: "inside",
        historicalSettlementAuthority: {
          status: "verified", relationship: "inside", payerKind: "participating_company",
          companyEntityId: "company-1", payerVersionId: "company-version-1", signingParty: "我方公司",
          counterpartyKind: "downstream_counterparty", counterpartyVersionId: "counterparty-version-1",
          counterparty: "供应商"
        }
      }
    });
    tx.contractTakeoverHistoricalPaymentAllocation.findMany.mockResolvedValue([
      { allocationType: "settlement", amountCents: 150_000n, allocationOrder: 1 }
    ]);
    if (!withVoucher) tx.contractTakeoverHistoricalPaymentVoucher.findMany.mockResolvedValue([]);

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "historical-payment-1"
    });
    if (!withVoucher) {
      expect(snapshot?.sourceSnapshot).not.toHaveProperty("historicalOpeningPayment");
      expect(() => adapter.toOperatingFactInput(snapshot!)).toThrow("历史接管实付快照voucherFileIds不能为空");
      return;
    }
    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input).toMatchObject({
      factKind: "downstream_payment", evidenceLevel: "A", amountCents: 150_000n,
      occurredAt: historicalPaymentRow().paidAt, isBeforeOperatingLedgerEffectiveDate: true,
      sourceSnapshot: { contractRelationship: "inside", historicalOpeningPayment: true }
    });
    expect(input.impacts).toEqual([
      expect.objectContaining({ impactKind: "payable_decrease", amountCents: 150_000n })
    ]);
  });

  it.each([6_000n, 0n])("records a frozen upward receipt with %s cents matched", async (matched) => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue({
      ...(await tx.contractTakeover.findFirst()),
      takeoverLevel: "NONE",
      historicalInitialSettlementId: matched > 0n ? "initial-settlement-1" : null
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      ...(await tx.contractVersion.findUnique()),
      draftData: {
        historicalTakeover: true, relationship: "upward",
        historicalUpwardAuthority: {
          companyEntityId: "company-1", companyEntityVersionId: "company-version-1", companyName: "我方公司",
          affiliate: { assignmentId: "affiliate-assignment-1", businessPartyVersionId: "affiliate-version-1", name: "施工企业甲" }
        }
      }
    });
    tx.contractPartySnapshot.findFirst.mockResolvedValue({
      businessPartyVersionId: null,
      snapshot: { name: "我方公司", companyEntityId: "company-1" }
    });
    tx.contractTakeoverHistoricalPayment.findUnique.mockResolvedValue({
      ...historicalPaymentRow(), amountCents: 7_000n,
      payerName: "施工企业甲", payeeName: "我方公司"
    });
    tx.contractTakeoverHistoricalPaymentAllocation.findMany.mockResolvedValue([
      ...(matched > 0n ? [{ allocationType: "settlement", amountCents: matched, allocationOrder: 1 }] : []),
      { allocationType: "abnormal_overpay", amountCents: 7_000n - matched, allocationOrder: 2 }
    ]);

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "historical-payment-1"
    });
    expect(snapshot).not.toBeNull();
    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input).toMatchObject({
      factKind: "fund_movement",
      direction: "inflow",
      evidenceLevel: "A",
      amountCents: 7_000n,
      isBeforeOperatingLedgerEffectiveDate: true,
      sourceSnapshot: { contractRelationship: "upward", unmatchedReceiptCents: (7_000n - matched).toString() },
      subjects: {
        actualPayer: { kind: "construction_enterprise", id: "affiliate-version-1" },
        payee: { kind: "participating_company", id: "company-1" }
      }
    });
    expect(input.impacts).toEqual([
      matched > 0n ? expect.objectContaining({
        impactKind: "receivable_decrease", amountCents: matched, direction: "decrease"
      }) : expect.objectContaining({
        impactKind: "evidence_gap_notice", amountCents: 7_000n, direction: "notice",
        description: "对上历史实收已核实，尚无可核销结算，超收待核对"
      })
    ]);
  });

  it("filters only confirmed and activated takeovers regardless of legacy level", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeover.findFirst.mockResolvedValue(null);

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "historical-payment-1"
      })
    ).resolves.toBeNull();

    tx.contractTakeover.findMany.mockResolvedValue([]);
    await expect(
      adapter.readProjectSnapshots(tx as never, "project-1")
    ).resolves.toEqual([]);
    expect(tx.contractTakeover.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          activatedAt: { not: null }
        })
      })
    );
    expect((tx.contractTakeover.findMany.mock.calls[0][0] as { where: Record<string, unknown> }).where)
      .not.toHaveProperty("takeoverLevel");
  });

  it("projects abnormal overpay as a returnable company balance", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeoverHistoricalPaymentAllocation.findMany.mockResolvedValue([
      {
        allocationType: "abnormal_overpay",
        amountCents: 50_000n,
        allocationOrder: 1
      }
    ]);

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "historical-payment-1"
    });

    expect(adapter.toOperatingFactInput(snapshot!).input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceImpactKey: "abnormal_overpay",
          impactKind: "company_returnable_to_project_increase",
          amountCents: 50_000n
        })
      ])
    );
  });

  it("rejects a historical payment dated on or after the operating-ledger effective date", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.project.findUnique.mockResolvedValue({
      operatingLedgerEffectiveDate: new Date("2026-07-01T00:00:00.000Z")
    });

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "historical-payment-1"
      })
    ).rejects.toThrow("生效日后的我方付款必须走正式付款流程");
  });

  it("keeps a different frozen project subject as the actual payer and maps the inter-subject balance", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeoverHistoricalPayment.findUnique.mockResolvedValue({
      ...historicalPaymentRow(),
      payerName: "代付公司"
    });
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      {
        companyEntityId: "company-2",
        companyNameSnapshot: "代付公司"
      }
    ]);
    tx.projectAffiliateAssignment.findFirst
      .mockResolvedValueOnce({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      })
      .mockResolvedValueOnce(null);

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "historical-payment-1"
    });
    const mapped = adapter.toOperatingFactInput(snapshot!);

    expect(mapped.input.operatingLevel).toBe("inter_subject");
    expect(mapped.input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "company-2"
    });
    expect(mapped.input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceImpactKey: "inter_subject_balance:initial-settlement-1",
          impactKind: "inter_subject_balance_increase",
          amountCents: 100_000n
        }),
        expect.objectContaining({
          sourceImpactKey: "historical_advance",
          impactKind: "inter_subject_balance_increase"
        })
      ])
    );
  });

  it("rejects an ambiguous payer name that matches both frozen subject types", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    tx.contractTakeoverHistoricalPayment.findUnique.mockResolvedValue({
      ...historicalPaymentRow(),
      payerName: "我方公司"
    });
    tx.projectAffiliateAssignment.findMany.mockResolvedValue([
      {
        businessPartyVersionId: "affiliate-version-2",
        affiliateNameSnapshot: "我方公司"
      }
    ]);
    tx.projectParticipatingCompany.findMany.mockResolvedValue([
      {
        companyEntityId: "company-2",
        companyNameSnapshot: "我方公司"
      }
    ]);

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "historical-payment-1"
      })
    ).rejects.toThrow("匹配多个冻结主体");
  });

  it("replays an append-only correction against the original operating fact id", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    const original = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "historical-payment-1"
    });
    const correction = buildContractTakeoverOperatingCorrectionSnapshot(
      original!,
      {
        id: "correction-1",
        originalFactId: "operating-fact-1",
        correctionOperation: "correction",
        correctionScope: "historical_payment",
        targetHistoricalPaymentId: "historical-payment-1",
        beforeSnapshot: { allocationType: "historical_advance" },
        deltaSnapshot: { amountCents: "-10000" },
        applicationIdempotencyKey: "correction-key",
        appliedByUserId: "finance-director-1",
        appliedAt: new Date("2026-08-15T08:00:00.000Z")
      },
      "correction"
    );

    const mapped = adapter.toOperatingFactInput(correction);

    expect(mapped.entryKind).toBe("correction");
    expect(mapped.input.adjustsFactId).toBe("operating-fact-1");
    expect(mapped.input.sourceBusinessId).toBe("correction-1");
  });

  it("keeps settlement-allocation corrections out of cash and gives each correction impact a unique key", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = historicalPaymentTx();
    const original = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
      sourceBusinessId: "historical-payment-1"
    });
    const makeCorrection = (id: string) =>
      buildContractTakeoverOperatingCorrectionSnapshot(
        original!,
        {
          id,
          originalFactId: "operating-fact-1",
          correctionOperation: "correction",
          correctionScope: "historical_payment",
          targetHistoricalPaymentId: "historical-payment-1",
          beforeSnapshot: { allocationType: "settlement" },
          deltaSnapshot: { amountCents: "-10000" },
          applicationIdempotencyKey: `${id}-key`,
          appliedByUserId: "finance-director-1",
          appliedAt: new Date("2026-08-15T08:00:00.000Z")
        },
        "correction"
      );

    const first = adapter.toOperatingFactInput(makeCorrection("correction-1"));
    const second = adapter.toOperatingFactInput(makeCorrection("correction-2"));

    expect(first.input.impacts).toEqual([
      expect.objectContaining({
        sourceImpactKey: "correction:payable:initial-settlement-1",
        amountCents: 10_000n
      })
    ]);
    expect(first.input.impacts[0].idempotencyKey).not.toBe(
      second.input.impacts[0].idempotencyKey
    );
  });

  it("reconstructs original simple-opening-paid amount by deducting confirmed simple_opening_paid deltas and replays all 3 correction modes", async () => {
    const adapter = new ContractTakeoverHistoricalPaymentOperatingSourceAdapter();
    const tx = {
      ...historicalPaymentTx(),
      operatingFact: {
        findUnique: jest.fn().mockResolvedValue({
          id: "root-fact-1",
          projectId: "project-1",
          entryKind: "original"
        })
      }
    };
    const settlementTakeover = {
      id: "takeover-simple-1",
      projectId: "project-1",
      takeoverBatchId: null,
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      paymentTermsVersionId: "terms-1",
      takeoverLevel: "A",
      historicalPaidCents: 10_000_000n,
      historicalSettledCents: 10_000_000n,
      historicalAdvancePaidCents: 3_000_000n,
      historicalInitialSettlementId: "initial-settlement-1",
      confirmedAt: new Date("2026-08-02T00:00:00.000Z"),
      activatedAt: new Date("2026-08-02T00:00:00.000Z"),
      activatedByUserId: "finance-director-1",
      confirmedByUserId: "finance-director-1"
    };
    const confirmedCorrection = {
      id: "corr-simple-1",
      projectId: "project-1",
      takeoverId: "takeover-simple-1",
      schemaVersion: 1,
      correctionType: "simple_opening_paid",
      correctionScope: "historical_payment",
      correctionOperation: "correction",
      status: "confirmed",
      reason: "补录遗漏历史付款",
      attachmentFileId: "file-corr-1",
      createdByUserId: "finance-staff-1",
      confirmedByUserId: "finance-director-1",
      confirmedAt: new Date("2026-08-03T00:00:00.000Z"),
      appliedByUserId: "finance-director-1",
      appliedAt: new Date("2026-08-03T00:00:00.000Z"),
      createdAt: new Date("2026-08-03T00:00:00.000Z"),
      deltaSnapshot: {
        kind: "simple_opening_paid",
        previousNormalPaidCents: "6000000",
        correctedNormalPaidCents: "10000000",
        normalDeltaCents: "4000000",
        previousAdvancePaidCents: "0",
        correctedAdvancePaidCents: "3000000",
        advanceDeltaCents: "3000000",
        bookingDeltaCents: "4000000",
        operatingMode: "settlement_payable_offset"
      }
    };
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-001",
      name: "历史材料合同",
      counterparty: "供应商",
      contractTypeKey: "material_purchase"
    } as never);
    tx.contractTakeover.findFirst.mockResolvedValue(settlementTakeover as never);
    tx.contractTakeoverHistoricalPayment.findMany.mockResolvedValue([]);
    tx.contractTakeoverHistoricalPayment.findFirst.mockResolvedValue(null);
    tx.contractTakeoverCorrection.findMany.mockResolvedValue([confirmedCorrection] as never);
    tx.contractTakeoverCorrection.findUnique.mockResolvedValue(confirmedCorrection as never);
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲",
      draftData: {
        simpleTakeover: {
          entry: "simple_takeover",
          contractRelationship: "in_ledger",
          historicalPaidYuan: "130000.00"
        }
      }
    } as never);

    // 1. Original opening-paid fact reconstructs normal 60,000 (100,000 - 40,000)
    const originalSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "simple-opening-paid:takeover-simple-1"
    });
    expect(originalSnapshot).not.toBeNull();
    const originalMapped = adapter.toOperatingFactInput(originalSnapshot!);
    expect(originalMapped.input.amountCents).toBe(6_000_000n);
    expect(originalMapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        direction: "decrease",
        amountCents: 6_000_000n
      })
    ]);

    // 2. Settlement correction fact emits payable_decrease(decrease, 40,000 normal delta)
    const corrSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "simple-opening-paid-correction:corr-simple-1"
    });
    expect(corrSnapshot).not.toBeNull();
    const corrMapped = adapter.toOperatingFactInput(corrSnapshot!);
    expect(corrMapped.entryKind).toBe("correction");
    expect(corrMapped.input.amountCents).toBe(4_000_000n);
    expect(corrMapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        direction: "decrease",
        amountCents: 4_000_000n
      })
    ]);

    // 3. Generic contract with original=0 -> first-positive (entryKind="original") -> decrease (entryKind="correction")
    const genericFirstCorr = {
      ...confirmedCorrection,
      id: "corr-generic-1",
      deltaSnapshot: {
        kind: "simple_opening_paid",
        normalDeltaCents: "2500000",
        advanceDeltaCents: "0",
        bookingDeltaCents: "2500000",
        operatingMode: "generic_historical_cost"
      }
    };
    const genericSecondCorr = {
      ...confirmedCorrection,
      id: "corr-generic-2",
      deltaSnapshot: {
        kind: "simple_opening_paid",
        normalDeltaCents: "-1500000",
        advanceDeltaCents: "0",
        bookingDeltaCents: "-1500000",
        operatingMode: "generic_historical_cost"
      }
    };
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-002",
      name: "通用服务合同",
      counterparty: "供应商",
      contractTypeKey: "other_service"
    } as never);
    tx.contractTakeover.findFirst.mockResolvedValue({
      ...settlementTakeover,
      historicalPaidCents: 1_000_000n,
      historicalSettledCents: 0n,
      historicalAdvancePaidCents: 0n,
      historicalInitialSettlementId: null
    } as never);
    tx.contractTakeoverCorrection.findMany.mockResolvedValue([genericFirstCorr, genericSecondCorr] as never);
    const zeroOrig = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "simple-opening-paid:takeover-simple-1"
    });
    expect(zeroOrig).toBeNull();

    tx.contractTakeoverCorrection.findUnique.mockResolvedValueOnce(genericFirstCorr as never);
    const g1 = adapter.toOperatingFactInput(
      (await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "simple-opening-paid-correction:corr-generic-1"
      }))!
    );
    expect(g1.entryKind).toBe("original");
    expect(g1.input.impacts[0]).toMatchObject({
      impactKind: "confirmed_cost",
      direction: "increase",
      amountCents: 2_500_000n
    });

    tx.contractTakeoverCorrection.findUnique.mockResolvedValueOnce(genericSecondCorr as never);
    const g2 = adapter.toOperatingFactInput(
      (await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "simple-opening-paid-correction:corr-generic-2"
      }))!
    );
    expect(g2.entryKind).toBe("correction");
    expect(g2.input.impacts[0]).toMatchObject({
      impactKind: "confirmed_cost",
      direction: "decrease",
      amountCents: 1_500_000n
    });

    // 4. Upward contract decrease: receivable_increase(increase, 20,000)
    const upwardCorr = {
      ...confirmedCorrection,
      id: "corr-upward-1",
      deltaSnapshot: {
        kind: "simple_opening_paid",
        normalDeltaCents: "-2000000",
        advanceDeltaCents: "0",
        bookingDeltaCents: "-2000000",
        operatingMode: "upward_receivable_offset"
      }
    };
    tx.contract.findUnique.mockResolvedValue({
      code: "HT-003",
      name: "对上总包合同",
      counterparty: "施工企业甲",
      contractTypeKey: "material_purchase"
    } as never);
    tx.contractTakeover.findFirst.mockResolvedValue({
      ...settlementTakeover,
      historicalPaidCents: 3_000_000n,
      historicalSettledCents: 10_000_000n,
      historicalAdvancePaidCents: 0n
    } as never);
    tx.contractTakeoverCorrection.findMany.mockResolvedValue([upwardCorr] as never);
    tx.contractVersion.findUnique.mockResolvedValue({
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "company-1",
      companyEntityVersionId: "company-version-1",
      companyEntityNameSnapshot: "我方公司",
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: {
          entry: "simple_takeover",
          contractRelationship: "upward",
          historicalPaidYuan: "30000.00"
        },
        historicalUpwardAuthority: {
          companyEntityId: "company-1",
          companyEntityVersionId: "company-version-1",
          companyName: "我方公司",
          affiliate: {
            assignmentId: "affiliate-assignment-1",
            businessPartyVersionId: "affiliate-version-1",
            name: "施工企业甲",
            creditCode: "91310000000000000X"
          }
        }
      }
    } as never);
    tx.contractTakeoverCorrection.findUnique.mockResolvedValueOnce(upwardCorr as never);
    const up = adapter.toOperatingFactInput(
      (await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "simple-opening-paid-correction:corr-upward-1"
      }))!
    );
    expect(up.entryKind).toBe("correction");
    expect(up.input.direction).toBe("outflow");
    expect(up.input.impacts[0]).toMatchObject({
      impactKind: "receivable_increase",
      direction: "increase",
      amountCents: 2_000_000n
    });
  });
});

function historicalPaymentRow() {
  return {
    id: "historical-payment-1",
    takeoverId: "takeover-1",
    rowKey: "row-1",
    sequenceNo: 1,
    amountCents: 150_000n,
    paidAt: new Date("2026-07-30T00:00:00.000Z"),
    payerName: "我方公司",
    payeeName: "供应商",
    bankReference: "BANK-1",
    paymentMethod: "bank",
    note: "历史付款",
    status: "activated"
  };
}

function historicalPaymentTx() {
  const payment = historicalPaymentRow();
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    contractTakeover: {
      findMany: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      findFirst: jest.fn().mockResolvedValue({
        id: "takeover-1",
        projectId: "project-1",
        takeoverBatchId: "batch-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        paymentTermsVersionId: "terms-1",
        takeoverLevel: "A",
        activatedAt: new Date("2026-08-02T00:00:00.000Z"),
        activatedByUserId: "finance-director-1",
        confirmedByUserId: "finance-director-1",
        historicalInitialSettlementId: "initial-settlement-1"
      })
    },
    contractTakeoverHistoricalPayment: {
      findMany: jest.fn().mockResolvedValue([
        {
          ...payment
        }
      ]),
      findUnique: jest.fn().mockResolvedValue({
        ...payment
      }),
      findFirst: jest.fn().mockResolvedValue(null)
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        code: "HT-001",
        name: "历史材料合同",
        counterparty: "供应商"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityVersionId: "company-version-1",
        companyEntityNameSnapshot: "我方公司",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲"
      })
    },
    contractPartySnapshot: {
      findFirst: jest.fn().mockResolvedValue({
        businessPartyVersionId: "counterparty-version-1",
        snapshot: { name: "供应商" }
      })
    },
    contractTakeoverHistoricalPaymentAllocation: {
      findMany: jest.fn().mockResolvedValue([
        {
          allocationType: "settlement",
          amountCents: 100_000n,
          allocationOrder: 1
        },
        {
          allocationType: "historical_advance",
          amountCents: 50_000n,
          allocationOrder: 2
        }
      ])
    },
    contractTakeoverHistoricalPaymentVoucher: {
      findMany: jest.fn().mockResolvedValue([{ fileId: "voucher-1" }])
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    contractTakeoverCorrection: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null)
    }
  };
}
