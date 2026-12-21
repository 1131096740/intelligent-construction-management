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
});
