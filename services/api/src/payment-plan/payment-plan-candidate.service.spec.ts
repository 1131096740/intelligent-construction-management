import { Prisma } from "@prisma/client";
import { PaymentPlanCandidateService } from "./payment-plan-candidate.service";

describe("PaymentPlanCandidateService (P0-04)", () => {
  it("unions legacy system settlements and signed settlements without dropping legacy, excludes HT-OPEN-*, deduplicates by code, and separates gross settled from payable maxPayable", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "JGXM-001",
          contractingMode: "self_operated"
        })
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            code: "HT-2026-001",
            name: "钢材采购合同",
            contractTypeKey: "material_purchase",
            counterparty: "供应商甲"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            contractId: "c-1",
            versionNo: 1,
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 129_000_000n,
            amountYuan: new Prisma.Decimal("1290000.0000"),
            amountLimitType: "fixed",
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          // Duplicate of legacy JS-2026-018 must not double-count
          {
            id: "ss-dup",
            contractId: "c-1",
            number: "JS-2026-018",
            amountYuan: new Prisma.Decimal("320000.0000"),
            confirmationNo: 1,
            reviewedAt: new Date("2026-06-01T00:00:00Z")
          },
          {
            id: "ss-1",
            contractId: "c-1",
            number: "JS-001",
            amountYuan: new Prisma.Decimal("20000.1234"),
            confirmationNo: 2,
            reviewedAt: new Date("2026-06-02T00:00:00Z")
          },
          {
            id: "ss-2",
            contractId: "c-1",
            number: "JS-002-NEG",
            amountYuan: new Prisma.Decimal("-5000.1234"),
            confirmationNo: 3,
            reviewedAt: new Date("2026-06-03T00:00:00Z")
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          // Legacy system settlement: gross 320,000, payable 256,000 (80% terms, 64,000 retention)
          {
            id: "s-1",
            code: "JS-2026-018",
            contractId: "c-1",
            amountCents: 32_000_000n,
            payableAmountCents: 25_600_000n,
            paidAmountCents: 12_800_000n,
            sourceType: "system",
            sourceTakeoverId: null,
            updatedAt: new Date("2026-05-01T00:00:00Z")
          },
          // Synthetic opening settlement must be excluded (already counted via historicalSettledCents)
          {
            id: "s-open",
            code: "HT-OPEN-tk-1",
            contractId: "c-1",
            amountCents: 10_000_000n,
            payableAmountCents: 10_000_000n,
            paidAmountCents: 0n,
            sourceType: "system",
            sourceTakeoverId: null,
            updatedAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-1",
            status: "partially_paid",
            sourceType: "settlement",
            requestedAmountCents: 25_600_000n,
            approvedAmountCents: 25_600_000n,
            paidAmountCents: 12_800_000n,
            remainingWithdrawnCents: 0n
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-1",
            contractVersionId: "cv-1",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 10_000_000n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n
          }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (client: unknown) => unknown) => fn(tx))
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"])
    };
    const balanceService = {
      listActivePayerAccounts: jest.fn().mockResolvedValue([]),
      computeBalancePreviewInTx: jest.fn().mockResolvedValue({
        visibility: "full",
        accountBalances: [],
        pendingPaidTotalCents: "0",
        existingApprovedPendingCents: "0"
      })
    };

    const service = new PaymentPlanCandidateService(
      prisma as never,
      projectVisibility as never,
      balanceService as never
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-1",
      actorUserId: "u-fd"
    });
    expect(res.ourCompanyCandidates).toHaveLength(1);
    const candidate = res.ourCompanyCandidates[0]!;
    // Gross settled = historical 100,000 + legacy 320,000 + signed (20,000.12 - 5,000.12 = 15,000) = 435,000
    expect(candidate.settledAmountCents).toBe("43500000");
    // Payable basis = historical 100,000 + legacy payable 256,000 + signed 15,000 = 371,000
    expect(candidate.payableAmountCents).toBe("37100000");
    // Paid = 128,000; inTransit = 128,000 => maxPayable = 371,000 - 128,000 - 128,000 = 115,000
    expect(candidate.paidAmountCents).toBe("12800000");
    expect(candidate.inTransitAmountCents).toBe("12800000");
    expect(candidate.maxPayableCents).toBe("11500000");
    expect(tx.signedContractSettlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contractKind: "downstream"
        })
      })
    );
  });

  it("includes formal affiliate contracts in Contract table, confirmed opening settlements (HT-OPEN-*), and unlimited amountLimitType without double-counting", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-ch2",
          name: "草海二标",
          contractingMode: "external_construction_enterprise"
        })
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-aff-1",
            code: "HT-2026-008",
            name: "施工企业钢材合同",
            contractTypeKey: "material_purchase",
            counterparty: "钢材供应商"
          },
          {
            id: "c-aff-unlimited",
            code: "HT-2026-012",
            name: "无固定总价表外合同",
            contractTypeKey: "material_purchase",
            counterparty: "商混供应商"
          },
          {
            id: "c-our-open",
            code: "HT-2026-014",
            name: "我方正式接管合同",
            contractTypeKey: "material_purchase",
            counterparty: "管材供应商"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-aff-1",
            contractId: "c-aff-1",
            versionNo: 1,
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            amountCents: 200_000_000n,
            amountYuan: new Prisma.Decimal("2000000.0000"),
            amountLimitType: "capped",
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "cv-aff-unlimited",
            contractId: "c-aff-unlimited",
            versionNo: 1,
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            amountCents: 0n,
            amountYuan: null,
            amountLimitType: "unlimited",
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "cv-our-open",
            contractId: "c-our-open",
            versionNo: 1,
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 5_000_000n,
            amountYuan: new Prisma.Decimal("50000.0000"),
            amountLimitType: "capped",
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-aff-open-1",
            code: "HT-OPEN-aff-1",
            contractId: "c-aff-1",
            status: "effective",
            amountCents: 193_569_590n,
            payableAmountCents: 193_569_590n,
            paidAmountCents: 133_307_116n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-aff-1",
            updatedAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "s-aff-open-2",
            code: "HT-OPEN-aff-2",
            contractId: "c-aff-unlimited",
            status: "effective",
            amountCents: 47_027_000n,
            payableAmountCents: 47_027_000n,
            paidAmountCents: 37_582_500n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-aff-2",
            updatedAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "s-our-open",
            code: "HT-OPEN-our-1",
            contractId: "c-our-open",
            status: "effective",
            amountCents: 3_600_000n,
            payableAmountCents: 3_600_000n,
            paidAmountCents: 2_500_000n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-our-1",
            updatedAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-aff-1",
            contractVersionId: "cv-aff-1",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 193_569_590n,
            historicalPaidCents: 133_307_116n,
            historicalProxyPaidCents: 0n
          },
          {
            contractId: "c-aff-unlimited",
            contractVersionId: "cv-aff-unlimited",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 47_027_000n,
            historicalPaidCents: 37_582_500n,
            historicalProxyPaidCents: 0n
          },
          {
            contractId: "c-our-open",
            contractVersionId: "cv-our-open",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 3_600_000n,
            historicalPaidCents: 2_500_000n,
            historicalProxyPaidCents: 0n
          }
        ])
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new PaymentPlanCandidateService(
      { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      {
        listActivePayerAccounts: jest.fn().mockResolvedValue([]),
        computeBalancePreviewInTx: jest.fn().mockResolvedValue({
          balanceVisibility: "full",
          accountBalances: [],
          affiliateFunds: null
        })
      } as never
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-ch2",
      actorUserId: "u-fd"
    });

    // Our-company formal contract with confirmed opening settlement resolves to `settlement` (not `contract_advance`)
    expect(res.ourCompanyCandidates).toHaveLength(1);
    expect(res.ourCompanyCandidates[0]).toMatchObject({
      contractId: "c-our-open",
      defaultSourceType: "settlement",
      settledAmountCents: "3600000",
      paidAmountCents: "2500000",
      maxPayableCents: "1100000",
      isUncapped: false,
      ineligibleReason: null
    });
    expect(res.ourCompanyCandidates[0]?.latestSettlementSummary?.id).toBe("s-our-open");

    // Both formal affiliate contracts stored in Contract table appear in affiliateCandidates
    expect(res.affiliateCandidates).toHaveLength(2);
    expect(res.affiliateCandidates[0]).toMatchObject({
      contractSourceKind: "system_contract",
      candidateKey: "contract:c-aff-1",
      contractId: "c-aff-1",
      contractVersionId: "cv-aff-1",
      settlementId: "s-aff-open-1",
      affiliateContractLedgerId: null,
      lockedSourceType: "settlement",
      settledAmountCents: "193569590",
      paidAmountCents: "133307116",
      maxPayableCents: "60262474",
      isUncapped: false,
      ineligibleReason: null
    });
    expect(res.affiliateCandidates[1]).toMatchObject({
      contractSourceKind: "system_contract",
      candidateKey: "contract:c-aff-unlimited",
      contractId: "c-aff-unlimited",
      settlementId: "s-aff-open-2",
      lockedSourceType: "settlement",
      maxPayableCents: "9444500",
      isUncapped: true,
      ineligibleReason: null
    });
  });

  it("applies sequential signed changes, deducts historicalAdvancePaymentBasis and settlement proxy/due allocations, and includes non-contract pending items + incomplete projection fallback in balance preview", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-seq",
          name: "顺序增补项目",
          contractingMode: "cooperation"
        })
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "总公司", isActive: true }])
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "acc-1",
            scopeKey: "company:co-1",
            registrations: []
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentPlanItem: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            payerAccountKind: "company",
            payerCompanyEntityId: "co-1",
            companyPaymentAmountCents: 120_000n,
            canceledCompanyPaymentAmountCents: 20_000n,
            paidAmountCents: 30_000n
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            claimType: "reimbursement",
            paymentSubject: "company",
            loanFundingChannel: null,
            paymentSubjectCompanyEntityId: "co-1",
            companyEntityId: "co-1",
            requestedAmountCents: 50_000n,
            companyPayableAmountCents: 40_000n,
            fundedAmountCents: 10_000n
          },
          {
            claimType: "loan",
            paymentSubject: null,
            loanFundingChannel: "company",
            paymentSubjectCompanyEntityId: null,
            companyEntityId: "co-1",
            requestedAmountCents: 20_000n,
            companyPayableAmountCents: 0n,
            fundedAmountCents: 5_000n
          }
        ])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            requestedYuan: new Prisma.Decimal("100.00"),
            approvedYuan: new Prisma.Decimal("100.00"),
            paidYuan: new Prisma.Decimal("40.00"),
            payments: [{ scopeKey: "company:co-1" }]
          }
        ])
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([
          {
            scopeKey: "company:co-1",
            fundingChannel: "company",
            preferredFundingChannel: "company",
            companyEntityId: "co-1",
            amountYuan: new Prisma.Decimal("200.00"),
            disbursedYuan: new Prisma.Decimal("50.00")
          }
        ])
      },
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceCompanyId: "co-1",
            amountCents: 30_000n,
            registeredExecutions: [{ amountCents: 10_000n }]
          }
        ])
      },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-seq",
            code: "HT-SEQ",
            name: "顺序增补合同",
            contractTypeKey: "material_purchase",
            counterparty: "供应商A"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-seq",
            contractId: "c-seq",
            versionNo: 1,
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 1_000_000n,
            amountYuan: new Prisma.Decimal("10000.00"),
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            draftData: {},
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: null,
            effectiveAt: new Date("2026-01-01T00:00:00.000Z")
          }
        ]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-seq-1",
            code: "JS-SEQ-1",
            contractId: "c-seq",
            status: "effective",
            amountCents: 500_000n,
            payableAmountCents: 500_000n,
            paidAmountCents: 100_000n,
            sourceType: "normal",
            sourceTakeoverId: null,
            updatedAt: new Date("2026-12-10T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ settlementId: "s-seq-1", amountCents: 60_000n }])
      },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([{ settlementId: "s-seq-1", amountCents: 40_000n }])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          // Ordered desc like Prisma query: seq 2 is delta-only (+1500), seq 1 sets effectiveAmountYuan (12000)
          {
            contractId: "c-seq",
            sequenceNo: 2,
            paymentAgreementText: null,
            effectiveAmountYuan: null,
            amountDeltaYuan: new Prisma.Decimal("1500.00")
          },
          {
            contractId: "c-seq",
            sequenceNo: 1,
            paymentAgreementText: null,
            effectiveAmountYuan: new Prisma.Decimal("12000.00"),
            amountDeltaYuan: new Prisma.Decimal("2000.00")
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-seq",
            contractVersionId: "cv-seq",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            lifecycleStatus: "active",
            historicalSettledCents: 0n,
            historicalPaidCents: 50_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 40_000n,
            historicalAdvanceDeductedCents: 25_000n
          }
        ])
      }
    };

    const prisma = { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) };
    const failingProjection = {
      readProjectInTransaction: jest.fn().mockRejectedValue(new Error("projection unavailable"))
    };
    const { PaymentPlanBalanceService } = await import("./payment-plan-balance.service");
    const balanceService = new PaymentPlanBalanceService(prisma as never, failingProjection as never);
    const service = new PaymentPlanCandidateService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      balanceService
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-seq",
      actorUserId: "u-fin"
    });

    const candidate = res.ourCompanyCandidates[0];
    // Effective contract amount: seq1=12000 + seq2(+1500) = 13500 yuan = 1,350,000 cents
    expect(candidate.contractAmountCents).toBe("1350000");
    // Historical paid: 50,000 + (40,000 - 25,000) = 65,000
    expect(candidate.paidAmountCents).toBe("65000");
    // Settlement remaining: 500,000 - 100,000(paid) - 60,000(proxy) - 40,000(dueAllocated) = 300,000
    expect(candidate.maxPayableCents).toBe("300000");

    // Account existingApprovedPendingCents = spot(70,000) + reimb(30,000) + loan(15,000) + principal(6,000) + outbound(15,000) + transfer(20,000) = 156,000
    const coAccount = res.balancePreview.accountBalances?.find((a) => a.scopeKey === "company:co-1");
    expect(coAccount?.existingApprovedPendingCents).toBe("156000");
    expect(coAccount?.caliberNote).toContain("零采/报销/员工借款/还本/出借/互转");

    // Failed projection sets isDataIncomplete=true and retainedFundsCents=null with notice
    expect(res.balancePreview.affiliateFunds?.isDataIncomplete).toBe(true);
    expect(res.balancePreview.affiliateFunds?.retainedFundsCents).toBeNull();
    expect(res.balancePreview.affiliateFunds?.incompleteNotice).toContain("待核实");
  });

  it("deducts unreleased signed-settlement retention from payableAmountCents and maxPayableCents for both system contracts and affiliate facts", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-ret",
          name: "质保金项目",
          contractingMode: "external_construction_enterprise"
        })
      },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-1" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-ret",
            code: "HT-RET-1",
            name: "幕墙合同",
            contractTypeKey: "professional_subcontract",
            counterparty: "幕墙公司"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-ret",
            contractId: "c-ret",
            versionNo: 1,
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 100_000_00n,
            amountYuan: new Prisma.Decimal("100000.0000"),
            amountLimitType: "capped",
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockImplementation(async (args: { where?: { contractKind?: string } }) => {
          if (args?.where?.contractKind === "outside_fact") {
            return [
              // Affiliate fact signed settlement: 30,000 settled, 1,500 retention (payableAmountYuan=null fallback) -> 28,500 payable
              {
                id: "ss-aff-1",
                contractId: "ledger-aff-ret",
                number: "JS-AFF-01",
                amountYuan: new Prisma.Decimal("30000.0000"),
                retentionWithheldYuan: new Prisma.Decimal("1500.0000"),
                retentionReleasedYuan: new Prisma.Decimal("0.0000"),
                payableAmountYuan: null,
                confirmationNo: 1n,
                reviewedAt: new Date("2026-12-20T00:00:00Z")
              }
            ];
          }
          return [
            // System contract signed settlement: 50,000 settled, 2,500 retention -> 47,500 payable
            {
              id: "ss-sys-1",
              contractId: "c-ret",
              number: "JS-SYS-01",
              amountYuan: new Prisma.Decimal("50000.0000"),
              retentionWithheldYuan: new Prisma.Decimal("2500.0000"),
              retentionReleasedYuan: new Prisma.Decimal("0.0000"),
              payableAmountYuan: new Prisma.Decimal("47500.0000"),
              confirmationNo: 1n,
              reviewedAt: new Date("2026-12-20T00:00:00Z")
            }
          ];
        })
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "af-1",
            ledgerId: "ledger-aff-ret",
            projectId: "proj-ret",
            entryKind: "original",
            effectDirection: "increase",
            contractType: "material_purchase",
            externalContractReference: "BW-RET-01",
            counterpartyName: "供应商乙",
            amountNature: "fixed",
            amountCents: 60_000_00n
          }
        ])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { contractLedgerId: "ledger-aff-ret", amountCents: 10_000_00n, effectDirection: "increase" }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new PaymentPlanCandidateService(
      { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      {
        listActivePayerAccounts: jest.fn().mockResolvedValue([]),
        computeBalancePreviewInTx: jest.fn().mockResolvedValue({
          balanceVisibility: "full",
          accountBalances: [],
          affiliateFunds: null
        })
      } as never
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-ret",
      actorUserId: "u-fd"
    });

    expect(res.ourCompanyCandidates[0]).toMatchObject({
      contractId: "c-ret",
      settledAmountCents: "5000000",
      payableAmountCents: "4750000",
      maxPayableCents: "4750000"
    });
    expect(res.affiliateCandidates[0]).toMatchObject({
      affiliateContractLedgerId: "ledger-aff-ret",
      settledAmountCents: "3000000",
      payableAmountCents: "2850000",
      paidAmountCents: "1000000",
      maxPayableCents: "1850000"
    });
  });

  it("excludes V2 upward, #682 Option A historical upward, v2-changed historical upward, bridged supplement carriers, and voided/reversed affiliate facts while preserving valid inside/affiliate contracts", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-iso",
          name: "隔离测试项目",
          contractingMode: "external_construction_enterprise"
        })
      },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-1" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-upward-v2",
            code: "HT-UP-V2",
            name: "V2原生对上总包合同",
            contractTypeKey: "general_contract",
            counterparty: "业主单位"
          },
          {
            id: "c-upward-682",
            code: "HT-UP-682",
            name: "历史接管对上总包合同",
            contractTypeKey: "general_contract",
            counterparty: "施工总包单位"
          },
          {
            id: "c-upward-v2-change",
            code: "HT-UP-CHG",
            name: "历史对上变更v2合同",
            contractTypeKey: "general_contract",
            counterparty: "施工总包单位"
          },
          {
            id: "c-bridged",
            code: "HT-SUP-01",
            name: "已并入补充协议载体",
            contractTypeKey: "change_supplement",
            counterparty: "供应商A"
          },
          {
            id: "c-inside-ok",
            code: "HT-IN-OK",
            name: "真表内钢材合同",
            contractTypeKey: "material_purchase",
            counterparty: "钢材供应商"
          },
          {
            id: "c-aff-ok",
            code: "HT-AFF-OK",
            name: "真表外商混合同",
            contractTypeKey: "material_purchase",
            counterparty: "商混供应商"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockImplementation(async (args: { where?: { id?: { in?: string[] } } }) => {
          if (args?.where?.id?.in) {
            return [
              {
                id: "cv-upward-682-root",
                draftData: { historicalTakeover: true, relationship: "upward" }
              },
              {
                id: "cv-upward-v2-change-root",
                draftData: { historicalTakeover: true, relationship: "upward" }
              },
              {
                id: "cv-inside-ok-root",
                draftData: { historicalTakeover: true, relationship: "downstream" }
              }
            ];
          }
          return [
            {
              id: "cv-upward-v2",
              contractId: "c-upward-v2",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "upward",
              companyEntityIdSnapshot: "co-1",
              amountCents: 10_000_000n,
              amountYuan: new Prisma.Decimal("100000.0000"),
              amountLimitType: "capped",
              draftData: {},
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
              effectiveAt: new Date("2026-01-01T00:00:00Z")
            },
            {
              id: "cv-upward-682-root",
              contractId: "c-upward-682",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-1",
              amountCents: 20_000_000n,
              amountYuan: new Prisma.Decimal("200000.0000"),
              amountLimitType: "capped",
              draftData: { historicalTakeover: true, relationship: "upward" },
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
              effectiveAt: new Date("2026-01-01T00:00:00Z")
            },
            {
              id: "cv-upward-v2-change-v2",
              contractId: "c-upward-v2-change",
              versionNo: 2,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-1",
              amountCents: 25_000_000n,
              amountYuan: new Prisma.Decimal("250000.0000"),
              amountLimitType: "capped",
              // v2 draftData stripped relationship; must be detected via takeover root version
              draftData: { historicalTakeover: true },
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-02-01T00:00:00Z"),
              effectiveAt: new Date("2026-02-01T00:00:00Z")
            },
            {
              id: "cv-bridged",
              contractId: "c-bridged",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-1",
              amountCents: 5_000_000n,
              amountYuan: new Prisma.Decimal("50000.0000"),
              amountLimitType: "capped",
              draftData: {
                simpleOriginalContractConvergence: {
                  originalContractId: "c-inside-ok",
                  signedChangeId: "sc-1"
                }
              },
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
              effectiveAt: new Date("2026-01-01T00:00:00Z")
            },
            {
              id: "cv-inside-ok",
              contractId: "c-inside-ok",
              versionNo: 2,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-1",
              amountCents: 12_000_000n,
              amountYuan: new Prisma.Decimal("120000.0000"),
              amountLimitType: "capped",
              draftData: { historicalTakeover: true },
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
              effectiveAt: new Date("2026-01-01T00:00:00Z")
            },
            {
              id: "cv-aff-ok",
              contractId: "c-aff-ok",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "affiliate",
              companyEntityIdSnapshot: null,
              amountCents: 8_000_000n,
              amountYuan: new Prisma.Decimal("80000.0000"),
              amountLimitType: "capped",
              draftData: {},
              settlementMode: "settlement_required",
              settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
              effectiveAt: new Date("2026-01-01T00:00:00Z")
            }
          ];
        })
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-upward-682",
            contractVersionId: "cv-upward-682-root",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n
          },
          {
            contractId: "c-upward-v2-change",
            contractVersionId: "cv-upward-v2-change-root",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n
          },
          {
            contractId: "c-inside-ok",
            contractVersionId: "cv-inside-ok-root",
            takeoverStatus: "confirmed",
            lifecycleStatus: "active",
            historicalSettledCents: 0n,
            historicalPaidCents: 0n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n
          }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "af-ok",
            ledgerId: "ledger-ok",
            projectId: "proj-iso",
            entryKind: "original",
            effectDirection: "increase",
            contractType: "material_purchase",
            externalContractReference: "BW-OK",
            counterpartyName: "正常表外供应商",
            amountNature: "fixed",
            amountCents: 500_000n,
            voidedAt: null
          },
          {
            id: "af-voided",
            ledgerId: "ledger-voided",
            projectId: "proj-iso",
            entryKind: "original",
            effectDirection: "increase",
            contractType: "material_purchase",
            externalContractReference: "BW-VOID",
            counterpartyName: "作废表外供应商",
            amountNature: "fixed",
            amountCents: 500_000n,
            voidedAt: new Date("2026-12-20T00:00:00Z")
          },
          {
            id: "af-rev-orig",
            ledgerId: "ledger-reversed",
            projectId: "proj-iso",
            entryKind: "original",
            effectDirection: "increase",
            contractType: "material_purchase",
            externalContractReference: "BW-REV",
            counterpartyName: "反向关闭供应商",
            amountNature: "fixed",
            amountCents: 500_000n,
            voidedAt: null
          },
          {
            id: "af-rev-close",
            ledgerId: "ledger-reversed",
            projectId: "proj-iso",
            entryKind: "reversal",
            adjustsFactId: "af-rev-orig",
            effectDirection: "decrease",
            contractType: "material_purchase",
            externalContractReference: "BW-REV",
            counterpartyName: "反向关闭供应商",
            amountNature: "fixed",
            amountCents: 500_000n,
            voidedAt: null
          }
        ])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new PaymentPlanCandidateService(
      { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      {
        listActivePayerAccounts: jest.fn().mockResolvedValue([]),
        computeBalancePreviewInTx: jest.fn().mockResolvedValue({
          balanceVisibility: "full",
          accountBalances: [],
          affiliateFunds: null
        })
      } as never
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-iso",
      actorUserId: "u-fd"
    });

    expect(res.ourCompanyCandidates.map((c) => c.contractId)).toEqual(["c-inside-ok"]);
    expect(res.affiliateCandidates.map((c) => c.candidateKey)).toEqual([
      "contract:c-aff-ok",
      "ledger-ok"
    ]);
    expect(tx.projectAffiliateContractFact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "confirmed",
          voidedAt: null
        })
      })
    );
  });

  it("P1-A & P1-B: deducts advanceOutsidePaidTotalCents + historicalProxyPaidCents when opening takeover has no signed settlements, aligns convertedTempAdvance/proxy/historicalOutstanding/maxPayableBySourceType, and zeroes short-closed after refund", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-jgxm-001",
          name: "JGXM-001",
          contractingMode: "external_construction_enterprise"
        })
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "我方公司", isActive: true }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-lao-005",
            code: "劳-005",
            name: "劳务期初超结算预付合同",
            contractTypeKey: "labor_subcontract",
            counterparty: "劳务班组"
          },
          {
            id: "c-v2-align",
            code: "HT-ALIGN-V2",
            name: "升版对齐合同",
            contractTypeKey: "material_purchase",
            counterparty: "材料商"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-lao-1",
            contractId: "c-lao-005",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("500000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            draftData: { simpleTakeover: { entry: "simple_takeover" } },
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "cv-align-v2",
            contractId: "c-v2-align",
            versionNo: 2,
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("10000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            draftData: {},
            settlementMode: "settlement_required",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ss-align-1",
            contractId: "c-v2-align",
            number: "JS-ALIGN-1",
            amountYuan: new Prisma.Decimal("3000.0000"),
            retentionWithheldYuan: new Prisma.Decimal("0.0000"),
            retentionReleasedYuan: new Prisma.Decimal("0.0000"),
            payableAmountYuan: new Prisma.Decimal("3000.0000"),
            confirmationNo: 1n,
            reviewedAt: new Date("2026-10-01T00:00:00Z")
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          // c-lao-005 opening settlement: 200,000 settled, 200,000 paid; excess advance 52,740.15 + historicalProxy 10,000.00!
          {
            id: "s-lao-open",
            code: "HT-OPEN-lao-005",
            contractId: "c-lao-005",
            status: "paid",
            amountCents: 20_000_000n,
            payableAmountCents: 20_000_000n,
            paidAmountCents: 20_000_000n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-lao-005",
            updatedAt: new Date("2026-08-01T00:00:00Z")
          },
          {
            id: "s-align-ord",
            code: "JS-ORD-ALIGN",
            contractId: "c-v2-align",
            status: "effective",
            amountCents: 100_000n,
            payableAmountCents: 100_000n,
            paidAmountCents: 0n,
            sourceType: "system",
            sourceTakeoverId: null,
            updatedAt: new Date("2026-09-01T00:00:00Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          // Short-closed request AFTER refund on c-lao-005 (approved 100k, withdrawn 60k, then refunded from 40k -> 30k): MUST occupy 0n!
          {
            contractId: "c-lao-005",
            settlementId: null,
            paymentSubjectType: "our_company",
            status: "partially_paid",
            sourceType: "contract_advance",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 30_000n,
            remainingWithdrawnCents: 60_000n,
            remainingVoidedAt: new Date("2026-12-10T00:00:00Z")
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-lao-005",
            contractVersionId: "cv-lao-1",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            lifecycleStatus: "active",
            historicalSettledCents: 20_000_000n,
            historicalPaidCents: 20_000_000n,
            historicalProxyPaidCents: 1_000_000n,
            historicalAdvancePaidCents: 5_274_015n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            otherConfirmedOccupancyCents: 0n
          },
          {
            contractId: "c-v2-align",
            contractVersionId: "cv-align-v1", // v1 takeover while effective version is v2!
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            lifecycleStatus: "active",
            historicalSettledCents: 500_000n,
            historicalPaidCents: 200_000n,
            historicalProxyPaidCents: 10_000n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 40_000n,
            historicalRetentionReleasedCents: 10_000n,
            historicalApprovalPendingPaymentCents: 15_000n,
            historicalApprovedPendingPaymentCents: 5_000n,
            otherConfirmedOccupancyCents: 10_000n
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn(async ({ where }: { where: { contractId?: unknown } }) => {
          if (where.contractId) {
            return [{ contractId: "c-v2-align", settlementId: null, amountCents: 25_000n }];
          }
          return [];
        })
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            entryKind: "payment",
            amountCents: 35_000n,
            sourceRef: "settlement:s-align-ord",
            frozenSource: {},
            paymentRequestId: null
          }
        ])
      },
      paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ contractId: "c-v2-align", amountCents: 60_000n }])
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new PaymentPlanCandidateService(
      { $transaction: jest.fn(async (fn: (c: unknown) => unknown) => fn(tx)) } as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      {
        listActivePayerAccounts: jest.fn().mockResolvedValue([]),
        computeBalancePreviewInTx: jest.fn().mockResolvedValue({
          balanceVisibility: "full",
          accountBalances: [],
          affiliateFunds: null
        })
      } as never
    );

    const res = await service.getProjectCandidates({
      projectId: "proj-jgxm-001",
      actorUserId: "u-fd"
    });

    const lao = res.ourCompanyCandidates.find((c) => c.contractId === "c-lao-005")!;
    // paid = opening(20,000,000) + nonSettlementPaid(30,000) + historicalProxy(1,000,000) + advanceOutside(5,274,015) = 26,304,015
    expect(lao.paidAmountCents).toBe("26304015");
    // Short-closed request after refund occupies 0!
    expect(lao.inTransitAmountCents).toBe("0");
    // Settlement remaining is 0, while contract_advance has 50,000,000 - 26,304,015 = 23,695,985!
    expect(lao.defaultSourceType).toBe("settlement");
    expect(lao.maxPayableCents).toBe("0");
    expect(lao.maxPayableBySourceType).toEqual({
      settlement: "0",
      contract_advance: "23695985"
    });

    // c-v2-align aligns 100% with computePaymentPlanDetailMaxPayableMap:
    // payable = 500k + 100k + 300k = 900k; paid = 210k + 60k(tempAdv) + 25k(legacyProxy) + 35k(unlinkedProxy) = 330k;
    // historicalOutstanding = 30k(retention) + 30k(in-transit) = 60k => maxPayable = 510k!
    const aligned = res.ourCompanyCandidates.find((c) => c.contractId === "c-v2-align")!;
    expect(aligned.paidAmountCents).toBe("330000");
    expect(aligned.maxPayableCents).toBe("510000");
    expect(aligned.maxPayableBySourceType).toEqual({
      signed_settlement: "510000",
      contract_advance: "640000" // 1,000k - 330k - 30k(historicalInTransit) = 640k
    });
  });

  it("P1-B: PaymentPlanBalanceService includes approved pending TemporaryContractAdvance and deducts simple-takeover historical affiliate opening paid from retainedFundsCents", async () => {
    const { PaymentPlanBalanceService } = await import("./payment-plan-balance.service");
    const tx = {
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "总公司", isActive: true }])
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlanItem: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([
          // Short-closed portion (voidedRemainingYuan = 40) deducted from remaining
          {
            scopeKey: "company:co-1",
            fundingChannel: "company",
            preferredFundingChannel: "company",
            companyEntityId: "co-1",
            amountYuan: new Prisma.Decimal("100.00"),
            disbursedYuan: new Prisma.Decimal("30.00"),
            voidedRemainingYuan: new Prisma.Decimal("40.00")
          }
        ])
      },
      companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([
          {
            payerCompanyEntityId: "co-1",
            requestedAmountCents: 200_000n,
            approvedAmountCents: 180_000n,
            paidAmountCents: 50_000n,
            voidedRemainingAmountCents: 30_000n
          }
        ])
      },
      projectAffiliateContractFact: {
        findFirst: jest.fn().mockResolvedValue({ affiliateNameSnapshot: "挂靠施工企业" })
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-aff-open", code: "BW-1", name: "表外接管", counterparty: "分包甲" },
          { id: "c-up-open", code: "DS-1", name: "对上接管", counterparty: "总公司" }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-aff",
            contractId: "c-aff-open",
            contractVersionId: "cv-aff",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-01T00:00:00Z"),
            confirmedAt: new Date("2026-08-01T00:00:00Z"),
            historicalPaidCents: 2_036_000_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n
          },
          {
            id: "tk-up",
            contractId: "c-up-open",
            contractVersionId: "cv-up",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-02T00:00:00Z"),
            confirmedAt: new Date("2026-08-02T00:00:00Z"),
            historicalPaidCents: 269_000_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-aff",
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: "挂靠施工企业",
            draftData: { simpleTakeover: { entry: "simple_takeover" } }
          },
          {
            id: "cv-up",
            status: "effective",
            signingSubjectType: "upward",
            companyEntityNameSnapshot: "总公司",
            affiliateNameSnapshot: "挂靠施工企业",
            draftData: { simpleTakeover: { entry: "simple_takeover", relationship: "upward" } }
          }
        ])
      }
    };
    const operatingProjection = {
      readProjectInTransaction: jest.fn().mockResolvedValue({
        aggregate: {
          actualFunds: { constructionEnterpriseFundsCents: "5328000000" },
          restrictions: {
            constructionEnterpriseFrozenFundsCents: "0",
            necessaryExpenseReserveCents: "0",
            projectDisputedFundsCents: "0"
          },
          evidence: { gapFactCount: 0 },
          integrity: { notices: [] }
        }
      })
    };

    const balanceService = new PaymentPlanBalanceService({} as never, operatingProjection as never);
    const preview = await balanceService.computeBalancePreviewInTx(tx as never, {
      projectId: "proj-jgxm-001",
      actorUserId: "u-fd",
      visibility: "full",
      contractingMode: "external_construction_enterprise"
    });

    // Pending for co-1 = outboundLoan(100 - 30 - 40 = 3,000 cents) + tempAdvance(180,000 - 50,000 - 30,000 = 100,000 cents) = 103,000 cents
    const co1 = preview.accountBalances?.find((a) => a.scopeKey === "company:co-1");
    expect(co1?.existingApprovedPendingCents).toBe("103000");
    expect(co1?.caliberNote).toContain("暂付款");

    // Affiliate retainedFunds = 5,328,000,000 - (2,036,000,000 + 269,000,000) = 3,023,000,000
    expect(preview.affiliateFunds?.retainedFundsCents).toBe("3023000000");
  });

  it("emits real settlementMode on both ourCompanyCandidates and affiliateCandidates (including legacy other+direct_payment)", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-sm",
          name: "项目SM",
          contractingMode: "external_construction_enterprise"
        })
      },
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-1" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-our-leg",
            code: "HT-OUR-LEG",
            name: "我方历史其他直付",
            contractTypeKey: "other",
            counterparty: "甲供应商"
          },
          {
            id: "c-aff-dir",
            code: "HT-AFF-DIR",
            name: "表外直付系统合同",
            contractTypeKey: "general_direct_payment",
            counterparty: "乙供应商"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-our-leg",
            contractId: "c-our-leg",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            amountCents: 100_000n,
            amountYuan: new Prisma.Decimal("1000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            draftData: {},
            settlementMode: "direct_payment",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          },
          {
            id: "cv-aff-dir",
            contractId: "c-aff-dir",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            amountCents: 200_000n,
            amountYuan: new Prisma.Decimal("2000.0000"),
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            draftData: {},
            settlementMode: "direct_payment",
            settlementModeConfirmedAt: new Date("2026-01-01T00:00:00Z"),
            effectiveAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "af-1",
            ledgerId: "led-1",
            entryKind: "original",
            contractType: "general_direct_payment",
            externalContractReference: "BW-DIR-001",
            counterpartyName: "丙服务商",
            amountNature: "fixed",
            amountCents: 300_000n,
            effectDirection: "increase",
            voidedAt: null
          }
        ])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRawUnsafe: jest.fn().mockResolvedValue(0)
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"])
    };
    const balanceService = {
      listActivePayerAccounts: jest.fn().mockResolvedValue([]),
      computeBalancePreviewInTx: jest.fn().mockResolvedValue({
        visibility: "full",
        accountBalances: [],
        affiliateFunds: null
      })
    };

    const service = new PaymentPlanCandidateService(
      prisma as never,
      visibility as never,
      balanceService as never
    );
    const res = await service.getProjectCandidates({
      projectId: "proj-sm",
      actorUserId: "u-dir"
    });
    expect(res.ourCompanyCandidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contractId: "c-our-leg",
          contractTypeKey: "other",
          settlementMode: "direct_payment"
        })
      ])
    );
    expect(res.affiliateCandidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contractId: "c-aff-dir",
          contractTypeKey: "general_direct_payment",
          settlementMode: "direct_payment"
        }),
        expect.objectContaining({
          affiliateContractLedgerId: "led-1",
          contractTypeKey: "general_direct_payment",
          settlementMode: "direct_payment"
        })
      ])
    );
  });
});
