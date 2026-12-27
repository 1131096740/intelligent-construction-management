import { Prisma } from "@prisma/client";
import {
  ProjectAffiliateContractFactOperatingSourceAdapter,
  ProjectAffiliatePaymentFactOperatingSourceAdapter,
  ProjectAffiliateSettlementFactOperatingSourceAdapter,
  ProjectUpstreamFundFactOperatingSourceAdapter,
  ProjectProxyPaymentOperatingSourceAdapter,
  ProjectUpstreamSettlementOperatingSourceAdapter
} from "./project-operating-source.adapter";

describe("POL-08 construction-enterprise operating source adapters", () => {
  it("projects confirmed construction-enterprise contracts without turning them into cost or payable", async () => {
    const adapter = new ProjectAffiliateContractFactOperatingSourceAdapter();
    const tx = { contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "affiliate-assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000000000000X"
        })
      },
      projectAffiliateContractFact: {
        findMany:jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-fact-1",
          ledgerId: "contract-ledger-1",
          projectId: "project-1",
          entryKind: "original",
          adjustsFactId: null,
          effectDirection: "increase",
          contractType: "labor_subcontract",
          externalContractReference: "SUB-001",
          counterpartyName: "供应商乙",
          signedAt: new Date("2026-08-12T00:00:00.000Z"),
          amountNature: "fixed",
          amountCents: 2_000_00n,
          advanceAllowed: false,
          advanceLimitCents: null,
          advanceTermsSummary: null,
          affiliateAssignmentId: "affiliate-assignment-1",
          affiliateBusinessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业甲",
          description: "下游合同",
          evidenceFileId: "file-1",
          documentVersion: 1,
          recordedByUserId: "contract-1",
          confirmedByUserId: "contract-director-1",
          confirmedAt: new Date("2026-08-13T01:00:00.000Z"),
          createdAt: new Date("2026-08-12T01:00:00.000Z")
        })
      }
    };
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "contract-fact-1"
    });

    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.factKind).toBe("downstream_contract");
    expect(input.amountCents).toBe(2_000_00n);
    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "contract_commitment_reference",
        amountCents: 2_000_00n,
        direction: "increase"
      })
    ]);
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_cost")).toBe(false);
    expect(input.impacts.some((impact) => impact.impactKind === "payable_increase")).toBe(false);
  });

  it("maps an owner payment to construction-enterprise funds and reduces receivable even without upstreamSettlementId", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const snapshot = await adapter.readSourceSnapshot(
      upstreamFundTx() as never,
      {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "fund-fact-1"
      }
    );

    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.factKind).toBe("owner_payment");
    expect(input.subjects).toEqual({
      actualPayer: { kind: "owner", id: "owner:建设单位" },
      payee: { kind: "construction_enterprise", id: "affiliate-version-1" }
    });
    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 1_000_00n,
        direction: "increase"
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 1_000_00n,
        direction: "decrease"
      })
    ]);
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_income")).toBe(false);
    expect(input.impacts.some((impact) => impact.impactKind.startsWith("company_") || impact.impactKind === "company_project_funds_increase")).toBe(false);
  });

  it("uses an explicitly linked owner settlement to reduce the receivable with decrease direction and reverses cleanly", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const tx = upstreamFundTx();
    const base = await tx.projectUpstreamFundFact.findFirst();
    tx.projectUpstreamFundFact.findFirst.mockResolvedValue({
      ...base,
      upstreamSettlementId: "upstream-settlement-1"
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-1"
    });

    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 1_000_00n,
        direction: "increase"
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 1_000_00n,
        direction: "decrease"
      })
    ]);

    tx.projectUpstreamFundFact.findFirst.mockResolvedValue({
      ...base,
      entryKind: "reversal",
      adjustsFactId: "fund-fact-1",
      effectDirection: "decrease",
      upstreamSettlementId: null
    });
    const reversalSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-1"
    });
    const reversal = adapter.toOperatingFactInput(reversalSnapshot!);
    expect(reversal.entryKind).toBe("reversal");
    expect(reversal.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_increase",
        amountCents: 1_000_00n,
        direction: "decrease"
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 1_000_00n,
        direction: "increase"
      })
    ]);
  });

  it("maps a company remittance with immutable contract, settlement, invoice, and payable lineage", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const snapshot = await adapter.readSourceSnapshot(
      remittanceFundTx() as never,
      {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "fund-fact-remittance-1"
      }
    );

    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.factKind).toBe("fund_movement");
    expect(input.operatingLevel).toBe("participating_company");
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_cost")).toBe(false);
    expect(input.basisSnapshot).toEqual(
      expect.objectContaining({
        affiliateCompanyContractId: "company-contract-1",
        affiliateSettlementFactId: "settlement-fact-1",
        invoiceRecordId: "invoice-1",
        payableAmountCents: "10000",
        actualPaymentAmountCents: "10000",
        companyUnpaidAmountCents: "0",
        companyDifferenceAmountCents: "0"
      })
    );
  });

  it("reuses the remittance operating snapshot instead of guessing same-millisecond order", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const tx = remittanceFundTx();
    tx.projectAffiliateSettlementFact.findMany.mockResolvedValue([
      { effectDirection: "increase", amountCents: 12000n },
      { effectDirection: "decrease", amountCents: 2000n }
    ]);
    tx.operatingFact.findUnique.mockResolvedValue({
      sourceSnapshot: { payableAmountCents: "12000" }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(tx.operatingFact.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: "project_upstream_fund_fact",
            sourceBusinessId: "fund-fact-remittance-1"
          }
        }
      })
    );
    expect(input.basisSnapshot).toEqual(
      expect.objectContaining({
        payableAmountCents: "12000",
        companyUnpaidAmountCents: "2000"
      })
    );
  });

  it("snapshots, maps, and replays affiliate_remittance_to_company without settlement or invoice (prepayment / no-invoice receipt)", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const tx = remittanceFundTx();
    const baseRow = await tx.projectUpstreamFundFact.findFirst();
    tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
      ...baseRow,
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceSnapshot).toMatchObject({
      affiliateCompanyContractId: "company-contract-1",
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });
    expect(snapshot!.sourceSnapshot).not.toHaveProperty("payableAmountCents");

    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.factKind).toBe("fund_movement");
    expect(input.operatingLevel).toBe("participating_company");
    expect(input.impacts.map((imp) => imp.impactKind)).toEqual([
      "receivable_decrease",
      "construction_enterprise_funds_decrease",
      "company_project_funds_increase"
    ]);
    expect(input.basisSnapshot).toEqual(
      expect.objectContaining({
        authority: "confirmed_project_upstream_fund_fact",
        factType: "affiliate_remittance_to_company",
        affiliateCompanyContractId: "company-contract-1",
        affiliateSettlementFactId: null,
        invoiceRecordId: null,
        actualPaymentAmountCents: "10000"
      })
    );
    expect(input.basisSnapshot).not.toHaveProperty("payableAmountCents");
    expect(input.basisSnapshot).not.toHaveProperty("companyUnpaidAmountCents");
    expect(input.basisSnapshot).not.toHaveProperty("companyDifferenceAmountCents");

    // Replaying when an existing OperatingFact snapshot has no payableAmountCents must not throw
    tx.operatingFact.findUnique.mockResolvedValueOnce({
      sourceSnapshot: snapshot!.sourceSnapshot
    });
    const replayedSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    expect(replayedSnapshot).not.toBeNull();
    expect(adapter.toOperatingFactInput(replayedSnapshot!).input.impacts).toHaveLength(3);

    // Included in opening without settlement/invoice skips company_project_funds_increase
    tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
      ...baseRow,
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      fundOpeningTreatment: "included_in_opening"
    });
    const openingSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    expect(
      adapter.toOperatingFactInput(openingSnapshot!).input.impacts.map((imp) => imp.impactKind)
    ).toEqual([
      "receivable_decrease",
      "construction_enterprise_funds_decrease"
    ]);

    // Missing contract still rejected
    tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
      ...baseRow,
      affiliateCompanyContractId: null,
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });
    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "fund-fact-remittance-1"
      })
    ).rejects.toThrow("施工企业向我方公司拨款缺少对应对上合同");

    // Provided settlement that does not exist still rejected
    tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
      ...baseRow,
      affiliateSettlementFactId: "missing-settlement",
      invoiceRecordId: null
    });
    tx.projectAffiliateSettlementFact.findFirst = jest.fn().mockResolvedValue(null);
    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "fund-fact-remittance-1"
      })
    ).rejects.toThrow("施工企业向我方公司拨款关联的结算不存在或金额无效");
  });

  it("snapshots and replays remittances linked to historical takeover upward Contract + HT-OPEN Settlement and SignedContractSettlement", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const historicalUpwardDraft = {
      historicalTakeover: true,
      relationship: "upward",
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "affiliate-assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          name: "施工企业甲"
        }
      }
    };
    const baseTx = remittanceFundTx();
    const tx = {
      ...baseTx,
      projectUpstreamFundFact: {
        findFirst: jest.fn().mockResolvedValue({
          ...(await baseTx.projectUpstreamFundFact.findFirst()),
          affiliateCompanyContractId: "contract-hist-upward-1",
          affiliateSettlementFactId: "settlement-open-1",
          amountCents: 30000n
        })
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-hist-upward-1",
          code: "HT-UP-001",
          temporaryCode: null,
          name: "历史接管对上合同",
          counterparty: "施工企业甲",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-hist-1",
            contractId: "contract-hist-upward-1",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            draftData: historicalUpwardDraft
          }
        ])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-open-1",
          contractId: "contract-hist-upward-1",
          status: "effective",
          amountCents: 100000n
        })
      },
      signedContractSettlement: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.factKind).toBe("fund_movement");
    expect(input.operatingLevel).toBe("participating_company");
    expect(input.impacts.some((i) => i.impactKind === "confirmed_income")).toBe(false);
    expect(input.impacts.some((i) => i.impactKind === "confirmed_cost")).toBe(false);
    expect(input.basisSnapshot).toEqual(
      expect.objectContaining({
        affiliateCompanyContractId: "contract-hist-upward-1",
        affiliateSettlementFactId: "settlement-open-1",
        payableAmountCents: "100000",
        actualPaymentAmountCents: "30000",
        companyUnpaidAmountCents: "70000"
      })
    );

    // SignedContractSettlement replay
    tx.projectUpstreamFundFact.findFirst.mockResolvedValueOnce({
      ...(await baseTx.projectUpstreamFundFact.findFirst()),
      affiliateCompanyContractId: "contract-hist-upward-1",
      affiliateSettlementFactId: "signed-settlement-1",
      amountCents: 15000n
    });
    tx.settlement.findFirst.mockResolvedValueOnce(null);
    tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
      id: "signed-settlement-1",
      contractId: "contract-hist-upward-1",
      contractKind: "upward",
      state: "confirmed",
      amountYuan: new Prisma.Decimal("500.0000")
    });

    const signedSnapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    const signedResult = adapter.toOperatingFactInput(signedSnapshot!);
    expect(signedResult.input.basisSnapshot).toEqual(
      expect.objectContaining({
        affiliateSettlementFactId: "signed-settlement-1",
        payableAmountCents: "50000",
        actualPaymentAmountCents: "15000",
        companyUnpaidAmountCents: "35000"
      })
    );
  });

  it("keeps construction-enterprise deductions out of final cost impacts", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const tx = upstreamFundTx();
    tx.projectUpstreamFundFact.findFirst.mockResolvedValue({
      id: "fund-fact-1",
      projectId: "project-1",
      factType: "affiliate_deduction",
      entryKind: "original",
      adjustsFactId: null,
      effectDirection: "increase",
      occurredAt: new Date("2026-08-12T00:00:00.000Z"),
      amountCents: 10000n,
      counterpartyName: "施工企业甲",
      basisType: "written",
      deductionCategory: "management_fee",
      upstreamSettlementId: null,
      companyEntityId: null,
      affiliateAssignmentId: "affiliate-assignment-1",
      affiliateBusinessPartyVersionId: "affiliate-version-1",
      affiliateNameSnapshot: "施工企业甲",
      description: "施工企业扣款",
      evidenceFileId: "file-1",
      documentVersion: 1,
      recordedByUserId: "finance-1",
      confirmedByUserId: "finance-director-1",
      confirmedAt: new Date("2026-08-12T01:00:00.000Z")
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-1"
    });

    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.factKind).toBe("construction_enterprise_deduction");
    expect(input.impacts).toEqual([
      expect.objectContaining({ impactKind: "construction_enterprise_funds_decrease" })
    ]);
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_cost")).toBe(false);
  });

  it("maps construction-enterprise settlement and payment as cost then payable/funds settlement", async () => {
    const settlementAdapter = new ProjectAffiliateSettlementFactOperatingSourceAdapter();
    const settlementSnapshot = await settlementAdapter.readSourceSnapshot(
      affiliateFactTx() as never,
      {
        projectId: "project-1",
        sourceType: settlementAdapter.sourceType,
        sourceBusinessId: "settlement-fact-1"
      }
    );
    const settlement = settlementAdapter.toOperatingFactInput(settlementSnapshot!).input;
    expect(settlement.factKind).toBe("downstream_settlement");
    expect(settlement.impacts).toEqual([
      expect.objectContaining({ impactKind: "confirmed_cost", amountCents: 2_000_00n }),
      expect.objectContaining({ impactKind: "payable_increase", amountCents: 2_000_00n })
    ]);

    const paymentAdapter = new ProjectAffiliatePaymentFactOperatingSourceAdapter();
    const paymentSnapshot = await paymentAdapter.readSourceSnapshot(
      affiliateFactTx() as never,
      {
        projectId: "project-1",
        sourceType: paymentAdapter.sourceType,
        sourceBusinessId: "payment-fact-1"
      }
    );
    const payment = paymentAdapter.toOperatingFactInput(paymentSnapshot!).input;
    expect(payment.factKind).toBe("downstream_payment");
    expect(payment.impacts).toEqual([
      expect.objectContaining({ impactKind: "payable_decrease", amountCents: 500_00n }),
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_decrease",
        amountCents: 500_00n
      })
    ]);
    expect(payment.impacts.some((impact) => impact.impactKind === "confirmed_cost")).toBe(false);
  });

  it("keeps an internal construction-enterprise-to-company settlement out of project cost and payable", async () => {
    const adapter = new ProjectAffiliateSettlementFactOperatingSourceAdapter();
    const tx = affiliateFactTx();
    tx.projectAffiliateSettlementFact.findFirst.mockResolvedValue({
      ...(await tx.projectAffiliateSettlementFact.findFirst()),
      affiliateCompanyContractId: "company-contract-1",
      counterpartyName: "我方公司"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-fact-1"
    });
    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.sourceSnapshot).toEqual(
      expect.objectContaining({ affiliateCompanyContractId: "company-contract-1" })
    );
    expect(input.basisSnapshot).toEqual(
      expect.objectContaining({ affiliateCompanyContractId: "company-contract-1" })
    );
    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "receivable_increase",
        amountCents: 200000n,
        direction: "increase",
        subject: { kind: "participating_company", id: "company-1" }
      })
    ]);
    expect(
      input.impacts.some((impact) =>
        ["confirmed_cost", "payable_increase", "payable_decrease"].includes(
          impact.impactKind
        )
      )
    ).toBe(false);
  });

  it("keeps a settlement reversal impact in the original cost and payable categories", async () => {
    const adapter = new ProjectAffiliateSettlementFactOperatingSourceAdapter();
    const tx = affiliateFactTx();
    tx.projectAffiliateSettlementFact.findFirst.mockResolvedValue({
      ...(await tx.projectAffiliateSettlementFact.findFirst()),
      id: "settlement-reversal-1",
      entryKind: "reversal",
      adjustsFactId: "settlement-fact-1",
      effectDirection: "decrease"
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "settlement-reversal-1"
    });
    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "confirmed_cost",
        sourceImpactKey: "confirmed_cost",
        direction: "decrease"
      }),
      expect.objectContaining({
        impactKind: "payable_increase",
        sourceImpactKey: "payable_increase",
        direction: "decrease"
      })
    ]);
  });

  it.each(["advance", "direct_contract"])(
    "maps %s payment to the contract payable when no settlement is present",
    async (paymentKind) => {
      const adapter = new ProjectAffiliatePaymentFactOperatingSourceAdapter();
      const snapshot = await adapter.readSourceSnapshot(
        affiliateFactTx() as never,
        {
          projectId: "project-1",
          sourceType: adapter.sourceType,
          sourceBusinessId: "payment-fact-1"
        }
      );
      const contractPaymentSnapshot = {
        ...snapshot!,
        sourceSnapshot: {
          ...snapshot!.sourceSnapshot,
          settlementLedgerId: null,
          paymentKind
        }
      };

      const payment = adapter.toOperatingFactInput(contractPaymentSnapshot).input;

      expect(payment.impacts).toEqual([
        expect.objectContaining({
          impactKind: "payable_decrease",
          sourceImpactKey: "payable_decrease:contract-ledger-1"
        }),
        expect.objectContaining({
          impactKind: "construction_enterprise_funds_decrease"
        })
      ]);
    }
  );
});

describe("ProjectUpstreamSettlementOperatingSourceAdapter", () => {
  it("maps only a confirmed upstream settlement to income and receivable once", async () => {
    const adapter = new ProjectUpstreamSettlementOperatingSourceAdapter();
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectUpstreamSettlement: {
        findMany: jest.fn().mockResolvedValue([
          upstreamSettlement({ status: "confirmed" })
        ]),
        findFirst: jest.fn().mockResolvedValue(
          upstreamSettlement({ status: "confirmed" })
        )
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "affiliate-assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000000000000X"
        })
      }
    };

    const [snapshot] = await adapter.readProjectSnapshots(tx as never, "project-1");
    expect(tx.projectUpstreamSettlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          status: "confirmed",
          voidedAt: null
        })
      })
    );

    const { entryKind, input } = adapter.toOperatingFactInput(snapshot!);
    expect(entryKind).toBe("original");
    expect(input).toEqual(
      expect.objectContaining({
        projectId: "project-1",
        sourceType: "project_upstream_settlement",
        sourceBusinessId: "upstream-settlement-1",
        sourceVersion: 3,
        factKind: "owner_settlement",
        amountCents: 2_500_00n,
        direction: "inflow",
        confirmedByUserId: "contract-director-1",
        subjects: {
          debtor: { kind: "owner", id: "owner:建设单位" },
          creditor: {
            kind: "construction_enterprise",
            id: "affiliate-version-1"
          }
        }
      })
    );
    expect(input.impacts).toEqual([
      expect.objectContaining({
        sourceImpactKey: "confirmed_income",
        impactKind: "confirmed_income",
        amountCents: 2_500_00n
      }),
      expect.objectContaining({
        sourceImpactKey: "receivable_increase",
        impactKind: "receivable_increase",
        amountCents: 2_500_00n
      })
    ]);
  });

  it("does not expose a pending or voided upstream settlement as a formal source", async () => {
    const adapter = new ProjectUpstreamSettlementOperatingSourceAdapter();
    const tx = {
      project: { findUnique: jest.fn() },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectAffiliateAssignment: { findFirst: jest.fn() }
    };

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "pending-1"
      })
    ).resolves.toBeNull();
    expect(tx.projectUpstreamSettlement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "confirmed", voidedAt: null })
      })
    );
  });
});

describe("ProjectProxyPaymentOperatingSourceAdapter", () => {
  it("maps a construction-enterprise payment to payable and enterprise funds decreases without cost", async () => {
    const adapter = new ProjectProxyPaymentOperatingSourceAdapter();
    const tx = proxyPaymentTx();
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "proxy-payment-1"
    });
    const { entryKind, input } = adapter.toOperatingFactInput(snapshot!);
    expect(entryKind).toBe("original");

    expect(input.subjects).toEqual({
      debtor: { kind: "construction_enterprise", id: "affiliate-version-1" },
      approvedPayer: {
        kind: "construction_enterprise",
        id: "affiliate-version-1"
      },
      actualPayer: {
        kind: "construction_enterprise",
        id: "affiliate-version-1"
      },
      payee: {
        kind: "downstream_counterparty",
        id: "counterparty-version-1"
      }
    });
    expect(input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "payable_decrease",
        amountCents: 500_00n
      }),
      expect.objectContaining({
        impactKind: "construction_enterprise_funds_decrease",
        amountCents: 500_00n
      })
    ]);
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_cost"))
      .toBe(false);
  });

  it("fails closed when a construction-enterprise payment points at an own-company contract", async () => {
    const adapter = new ProjectProxyPaymentOperatingSourceAdapter();
    const tx = proxyPaymentTx();
    tx.contractVersion.findUnique.mockResolvedValue({
      id: "contract-version-1",
      signingSubjectType: "our_company",
      affiliateAssignmentId: null,
      affiliateBusinessPartyVersionId: null
    });

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "proxy-payment-1"
      })
    ).rejects.toThrow("签约主体");
  });
});

function proxyPaymentTx() {
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      })
    },
    projectProxyPayment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "proxy-payment-1",
        projectId: "project-1",
        paidAt: new Date("2026-08-14T00:00:00.000Z"),
        amountCents: 500_00n,
        generalContractorName: "施工企业甲",
        paidTargetName: "供应商乙",
        paymentType: "contract_due",
        paymentSubjectType: "affiliate",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        voucherFileId: "voucher-1",
        recordedByUserId: "finance-user-1",
        contractId: "contract-1",
        settlementId: "settlement-1",
        voidedAt: null,
        createdAt: new Date("2026-08-14T01:00:00.000Z")
      })
    },
    contract: { findUnique: jest.fn().mockResolvedValue({ code: "CON-001" }) },
    settlement: {
      findUnique: jest.fn().mockResolvedValue({
        contractVersionId: "contract-version-1"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-version-1",
        signingSubjectType: "affiliate",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1"
      }),
      findFirst: jest.fn()
    },
    contractPartySnapshot: {
      findFirst: jest.fn().mockResolvedValue({
        businessPartyVersionId: "counterparty-version-1"
      })
    }
  };
}

function upstreamSettlement(overrides: Record<string, unknown> = {}) {
  return {
    id: "upstream-settlement-1",
    projectId: "project-1",
    settledAt: new Date("2026-08-12T00:00:00.000Z"),
    reportedAmountCents: 2_600_00n,
    approvedAmountCents: 2_500_00n,
    approvingPartyName: "建设单位",
    periodLabel: "2026年8月",
    isFinal: false,
    affiliateAssignmentId: "affiliate-assignment-1",
    affiliateBusinessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业甲",
    description: "月度对上结算",
    voucherFileId: "file-1",
    documentVersion: 3,
    recordedByUserId: "contract-staff-1",
    status: "confirmed",
    confirmedByUserId: "contract-director-1",
    confirmedAt: new Date("2026-08-13T08:00:00.000Z"),
    voidedAt: null,
    ...overrides
  };
}

function upstreamFundTx() {
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    projectUpstreamFundFact: {
      findFirst: jest.fn().mockResolvedValue({
        id: "fund-fact-1",
        projectId: "project-1",
        factType: "owner_payment_to_affiliate",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-08-12T00:00:00.000Z"),
        amountCents: 1_000_00n,
        counterpartyName: "建设单位",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        description: "业主已付款",
        evidenceFileId: "file-1",
        documentVersion: 2,
        recordedByUserId: "finance-1",
        confirmedByUserId: "finance-director-1",
        confirmedAt: new Date("2026-08-12T01:00:00.000Z")
      })
    },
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

function remittanceFundTx() {
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    projectUpstreamFundFact: {
      findFirst: jest.fn().mockResolvedValue({
        id: "fund-fact-remittance-1",
        projectId: "project-1",
        factType: "affiliate_remittance_to_company",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-08-12T00:00:00.000Z"),
        amountCents: 10000n,
        counterpartyName: "我方公司",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        companyEntityId: "company-1",
        affiliateCompanyContractId: "company-contract-1",
        affiliateSettlementFactId: "settlement-fact-1",
        invoiceRecordId: "invoice-1",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        description: "施工企业向我方拨款",
        evidenceFileId: "file-1",
        documentVersion: 1,
        recordedByUserId: "finance-1",
        confirmedByUserId: "finance-director-1",
        confirmedAt: new Date("2026-08-12T01:00:00.000Z")
      })
    },
    projectAffiliateSettlementFact: {
      findFirst: jest.fn().mockResolvedValue({
        ledgerId: "settlement-ledger-1"
      }),
      findMany: jest.fn().mockResolvedValue([
        { effectDirection: "increase", amountCents: 12000n },
        { effectDirection: "decrease", amountCents: 2000n }
      ])
    },
    operatingFact: {
      findUnique: jest.fn().mockResolvedValue(null)
    },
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

function affiliateFactTx() {
  return {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      })
    },
    projectAffiliateContractFact: {
      findFirst: jest.fn().mockResolvedValue({ contractType: "labor_subcontract" })
    },
    projectAffiliateCompanyContract: {
      findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
    },
    projectAffiliateSettlementFact: {
      findFirst: jest.fn().mockResolvedValue({
        id: "settlement-fact-1",
        ledgerId: "settlement-ledger-1",
        projectId: "project-1",
        contractLedgerId: "contract-ledger-1",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        counterpartyName: "供应商乙",
        settledAt: new Date("2026-08-12T00:00:00.000Z"),
        periodLabel: "2026-08",
        amountCents: 2_000_00n,
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        basisType: "written",
        description: "下游结算",
        evidenceFileId: "file-2",
        documentVersion: 1,
        recordedByUserId: "finance-1",
        confirmedByUserId: "finance-director-1",
        confirmedAt: new Date("2026-08-12T01:00:00.000Z")
      })
    },
    projectAffiliatePaymentFact: {
      findFirst: jest.fn().mockResolvedValue({
        id: "payment-fact-1",
        ledgerId: "payment-ledger-1",
        projectId: "project-1",
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        paymentRequestId: "payment-request-1",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        counterpartyName: "供应商乙",
        paidAt: new Date("2026-08-13T00:00:00.000Z"),
        amountCents: 500_00n,
        paymentKind: "normal",
        externalPaymentReference: "BANK-1",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        basisType: "written",
        description: "下游实付",
        evidenceFileId: "file-3",
        documentVersion: 1,
        recordedByUserId: "finance-1",
        confirmedByUserId: "finance-director-1",
        confirmedAt: new Date("2026-08-13T01:00:00.000Z")
      })
    }
  };
}

describe("P0-7d: included_in_opening 对上收款与自营总包业主直收不虚增公司项目资金", () => {
  it("affiliate_remittance_to_company 标为 included_in_opening 时不发 company_project_funds_increase，保留应收冲减与施工企业资金减少", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const tx = remittanceFundTx();
    const baseRow = await tx.projectUpstreamFundFact.findFirst();
    tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
      ...baseRow,
      fundOpeningTreatment: "included_in_opening"
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "fund-fact-remittance-1"
    });
    expect(snapshot).not.toBeNull();
    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.impacts.map((imp) => imp.impactKind)).toEqual([
      "receivable_decrease",
      "construction_enterprise_funds_decrease"
    ]);
    expect(input.impacts.some((imp) => imp.impactKind === "company_project_funds_increase")).toBe(false);
  });

  it("owner_payment_to_company 标为 included_in_opening 时不发 company_project_funds_increase，保留业主应收冲减；post_opening_add 正常发资金增加", async () => {
    const adapter = new ProjectUpstreamFundFactOperatingSourceAdapter();
    const makeTx = (fundOpeningTreatment: "included_in_opening" | "post_opening_add") => {
      const tx = upstreamFundTx();
      tx.projectUpstreamFundFact.findFirst = jest.fn().mockResolvedValue({
        id: `owner-direct-${fundOpeningTreatment}`,
        projectId: "project-1",
        factType: "owner_payment_to_company",
        entryKind: "original",
        adjustsFactId: null,
        effectDirection: "increase",
        occurredAt: new Date("2026-08-05T00:00:00.000Z"),
        amountCents: 10_000_00n,
        counterpartyName: "建设单位",
        basisType: "written",
        deductionCategory: null,
        upstreamSettlementId: null,
        companyEntityId: "company-gc-1",
        fundOpeningTreatment,
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "自营总包锚点",
        description: "业主直付我方",
        evidenceFileId: "file-1",
        documentVersion: 1,
        recordedByUserId: "finance-1",
        confirmedByUserId: "finance-director-1",
        confirmedAt: new Date("2026-08-05T01:00:00.000Z")
      });
      return tx;
    };

    const openingSnapshot = await adapter.readSourceSnapshot(makeTx("included_in_opening") as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "owner-direct-included_in_opening"
    });
    const openingResult = adapter.toOperatingFactInput(openingSnapshot!);
    expect(openingResult.input.impacts.map((imp) => imp.impactKind)).toEqual(["receivable_decrease"]);

    const postSnapshot = await adapter.readSourceSnapshot(makeTx("post_opening_add") as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "owner-direct-post_opening_add"
    });
    const postResult = adapter.toOperatingFactInput(postSnapshot!);
    expect(postResult.input.impacts.map((imp) => imp.impactKind)).toEqual([
      "company_project_funds_increase",
      "receivable_decrease"
    ]);
  });
});
