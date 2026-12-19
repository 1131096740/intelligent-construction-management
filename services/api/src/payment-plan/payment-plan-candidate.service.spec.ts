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
    expect(tx.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceTakeoverId: null,
          NOT: { sourceType: "historical_takeover" }
        })
      })
    );
  });
});
