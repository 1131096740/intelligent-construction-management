import { Prisma } from "@prisma/client";
import { computePaymentPlanDetailMaxPayableMap } from "./payment-plan-detail-capacity";

describe("computePaymentPlanDetailMaxPayableMap (R1 Audit Item 8)", () => {
  const projectId = "proj-cap-1";
  const planId = "plan-cap-1";
  const now = new Date("2026-12-20T00:00:00.000Z");

  it("(a) computes affiliate remaining capacity from raw unclamped fields so overpaid ledgers never inflate by ownExcluded", async () => {
    const prisma = {
      projectAffiliateContractFact: {
        findMany: jest.fn(async ({ where }: { where: { ledgerId: string } }) => [
          {
            id: `af-${where.ledgerId}`,
            projectId,
            ledgerId: where.ledgerId,
            entryKind: "original",
            effectDirection: "increase",
            status: "confirmed",
            contractType: where.ledgerId === "led-direct" ? "general_direct_payment" : "labor_subcontract",
            externalContractReference: `REF-${where.ledgerId}`,
            counterpartyName: "分包队",
            affiliateNameSnapshot: "施工企业甲",
            sourceMode: "manual",
            approvalApplicationId: null,
            amountNature: "fixed",
            amountCents: 100_000n
          }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn(async ({ where }: { where: { contractLedgerId: string } }) => {
          if (where.contractLedgerId === "led-direct") return [];
          return [
            {
              id: `as-${where.contractLedgerId}`,
              ledgerId: `s-led-${where.contractLedgerId}`,
              projectId,
              contractLedgerId: where.contractLedgerId,
              entryKind: "original",
              effectDirection: "increase",
              status: "confirmed",
              periodLabel: "第1期",
              settledAt: now,
              amountCents: 100_000n
            }
          ];
        })
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: {
        findMany: jest.fn(async ({ where }: { where: { contractLedgerId: string } }) => {
          if (where.contractLedgerId === "led-overpaid") {
            // Paid 120,000 > payable 100,000 (overpaid by 20,000)
            return [{ amountCents: 120_000n, effectDirection: "increase" }];
          }
          if (where.contractLedgerId === "led-partial") {
            // Paid 70,000 + other in-transit 20,000 + own in-transit 30,000 => raw remaining excluding own = 10,000
            return [{ amountCents: 70_000n, effectDirection: "increase" }];
          }
          // Direct contract paid 110,000 > contract amount 100,000
          return [{ amountCents: 110_000n, effectDirection: "increase" }];
        })
      },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn(async ({ where }: { where: { paymentPlanId?: string; affiliateContractLedgerId?: string | { in: string[] } } }) => {
          if (where.paymentPlanId === planId) {
            return [
              { affiliateContractLedgerId: "led-overpaid", status: "approval_pending", requestedAmountCents: 30_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null },
              { affiliateContractLedgerId: "led-partial", status: "approval_pending", requestedAmountCents: 30_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null },
              { affiliateContractLedgerId: "led-direct", status: "approval_pending", requestedAmountCents: 25_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null }
            ];
          }
          if (where.affiliateContractLedgerId === "led-overpaid") {
            return [{ status: "approval_pending", requestedAmountCents: 30_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null }];
          }
          if (where.affiliateContractLedgerId === "led-partial") {
            return [
              { status: "approval_pending", requestedAmountCents: 30_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null },
              { status: "approved_pending_payment", requestedAmountCents: 20_000n, approvedAmountCents: 20_000n, paidAmountCents: 0n, remainingWithdrawnCents: null }
            ];
          }
          return [{ status: "approval_pending", requestedAmountCents: 25_000n, approvedAmountCents: null, paidAmountCents: 0n, remainingWithdrawnCents: null }];
        })
      }
    };

    const result = await computePaymentPlanDetailMaxPayableMap(
      prisma as never,
      {
        id: planId,
        projectId,
        items: [
          { id: "item-overpaid", paymentSubjectType: "affiliate", sourceType: "affiliate_settlement", contractId: null, contractVersionId: null, affiliateContractLedgerId: "led-overpaid", settlementId: null, signedSettlementId: null, affiliateSettlementFactId: null, paymentRequestId: null },
          { id: "item-partial", paymentSubjectType: "affiliate", sourceType: "affiliate_settlement", contractId: null, contractVersionId: null, affiliateContractLedgerId: "led-partial", settlementId: null, signedSettlementId: null, affiliateSettlementFactId: null, paymentRequestId: null },
          { id: "item-direct", paymentSubjectType: "affiliate", sourceType: "affiliate_direct_payment", contractId: null, contractVersionId: null, affiliateContractLedgerId: "led-direct", settlementId: null, signedSettlementId: null, affiliateSettlementFactId: null, paymentRequestId: null }
        ]
      },
      new Set()
    );

    // Overpaid must clamp to "0", NOT "30000" / "25000"
    expect(result.get("item-overpaid")).toBe("0");
    // Partial must be 100,000 - 70,000 - 20,000 = "10000", NOT 0 + 30,000 = "30000"
    expect(result.get("item-partial")).toBe("10000");
    // Direct overpaid must clamp to "0", NOT "25000"
    expect(result.get("item-direct")).toBe("0");
  });

  it("(b) & (c) indexes contractTakeover by contractId across v1->v2 changes and deducts contract-level proxy, converted temp advance, and historical retention/in-transit occupancy", async () => {
    const prisma = {
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-v2",
            contractId: "c-1",
            versionNo: 2,
            signingSubjectType: "our_company",
            amountCents: 1_000_000n,
            amountYuan: new Prisma.Decimal("10000.00"),
            amountLimitType: "fixed",
            draftData: {}
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ss-1",
            contractId: "c-1",
            number: "JS-NEW-1",
            amountYuan: new Prisma.Decimal("3000.00"),
            retentionWithheldYuan: new Prisma.Decimal("0.00"),
            retentionReleasedYuan: new Prisma.Decimal("0.00"),
            payableAmountYuan: new Prisma.Decimal("3000.00"),
            confirmationNo: 1n,
            reviewedAt: now
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-ord-1",
            code: "JS-ORD-1",
            contractId: "c-1",
            status: "effective",
            amountCents: 100_000n,
            payableAmountCents: 100_000n,
            paidAmountCents: 0n,
            sourceType: "formal",
            sourceTakeoverId: null,
            updatedAt: now
          }
        ])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "c-1",
            // Takeover still points to v1 while active contractVersion is v2!
            contractVersionId: "cv-v1",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            historicalBalanceConfirmedAt: now,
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
            return [{ contractId: "c-1", settlementId: null, amountCents: 25_000n }];
          }
          return [];
        })
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          // Unlinked proxy payment on settlement: MUST be deducted (+35,000)
          {
            entryKind: "payment",
            amountCents: 35_000n,
            sourceRef: "settlement:s-ord-1",
            frozenSource: {},
            paymentRequestId: null
          },
          // Linked proxy payment (already reflected via PaymentRequest.paidAmountCents): MUST NOT be double-counted
          {
            entryKind: "payment",
            amountCents: 99_000n,
            sourceRef: "settlement:s-ord-1",
            frozenSource: {},
            paymentRequestId: "pr-linked-1"
          }
        ])
      },
      paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ contractId: "c-1", amountCents: 60_000n }])
      }
    };

    const result = await computePaymentPlanDetailMaxPayableMap(
      prisma as never,
      {
        id: planId,
        projectId,
        items: [
          {
            id: "item-signed-v2",
            paymentSubjectType: "our_company",
            sourceType: "signed_settlement",
            contractId: "c-1",
            contractVersionId: "cv-v2",
            affiliateContractLedgerId: null,
            settlementId: null,
            signedSettlementId: "ss-1",
            affiliateSettlementFactId: null,
            paymentRequestId: null
          }
        ]
      },
      new Set()
    );

    // Payable = historicalSettled 500,000 + ordinary 100,000 + signed 300,000 = 900,000
    // Paid = historicalPaid (200,000 + 10,000) + convertedTempAdvance 60,000 + legacyProxy 25,000 + unlinkedContractProxy 35,000 = 330,000
    // Historical outstanding = unreleased retention (40,000 - 10,000 = 30,000) + approvalPending 15,000 + approvedPending 5,000 + otherOccupancy 10,000 = 60,000
    // Max payable = 900,000 - 330,000 - 60,000 = 510,000
    expect(result.get("item-signed-v2")).toBe("510000");
  });

  it("P1-A & P1-B: deducts advanceOutsidePaidTotalCents + historicalProxyPaidCents when opening takeover has no signed settlements and zeroes short-closed requests after refund", async () => {
    const prisma = {
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-lao-1",
            contractId: "c-lao-005",
            versionNo: 1,
            signingSubjectType: "our_company",
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("500000.0000"),
            amountLimitType: "capped",
            draftData: { simpleTakeover: { entry: "simple_takeover" } }
          }
        ])
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-lao-open",
            code: "HT-OPEN-lao-005",
            contractId: "c-lao-005",
            status: "partially_paid",
            amountCents: 20_000_000n,
            payableAmountCents: 20_000_000n,
            paidAmountCents: 15_000_000n,
            sourceType: "historical_takeover",
            sourceTakeoverId: "tk-lao-005",
            updatedAt: now
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          // Short-closed request on another plan after refund: approved 100k, withdrawn 60k, refunded to 20k -> MUST occupy 0n!
          {
            id: "pr-short-refunded",
            paymentPlanId: "other-plan",
            contractId: "c-lao-005",
            settlementId: null,
            paymentSubjectType: "our_company",
            status: "partially_paid",
            sourceType: "contract_advance",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 20_000n,
            remainingWithdrawnCents: 60_000n,
            remainingVoidedAt: now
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
            historicalBalanceConfirmedAt: now,
            historicalSettledCents: 20_000_000n,
            historicalApprovalPendingPaymentCents: 0n,
            historicalApprovedPendingPaymentCents: 0n,
            historicalPaidCents: 15_000_000n,
            historicalProxyPaidCents: 2_000_000n,
            historicalAdvancePaidCents: 5_274_015n,
            historicalAdvanceDeductedCents: 0n,
            historicalRetentionWithheldCents: 0n,
            historicalRetentionReleasedCents: 0n,
            otherConfirmedOccupancyCents: 0n
          }
        ])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const result = await computePaymentPlanDetailMaxPayableMap(
      prisma as never,
      {
        id: planId,
        projectId,
        items: [
          {
            id: "item-advance",
            paymentSubjectType: "our_company",
            sourceType: "contract_advance",
            contractId: "c-lao-005",
            contractVersionId: "cv-lao-1",
            affiliateContractLedgerId: null,
            settlementId: null,
            signedSettlementId: null,
            affiliateSettlementFactId: null,
            paymentRequestId: null
          },
          {
            id: "item-settlement",
            paymentSubjectType: "our_company",
            sourceType: "settlement",
            contractId: "c-lao-005",
            contractVersionId: "cv-lao-1",
            affiliateContractLedgerId: null,
            settlementId: "s-lao-open",
            signedSettlementId: null,
            affiliateSettlementFactId: null,
            paymentRequestId: null
          }
        ]
      },
      new Set()
    );

    // contract_advance max = 50,000,000 - (15,000,000 + 20,000 + 2,000,000 + 5,274,015) - 0 = 27,705,985
    expect(result.get("item-advance")).toBe("27705985");
    // opening settlement remaining = 20,000,000 - 15,000,000 - 2,000,000 (historicalProxyPaid) = 3,000,000
    expect(result.get("item-settlement")).toBe("3000000");
  });
});
