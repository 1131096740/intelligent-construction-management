import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  assertAffiliateDirectPaymentCapacity,
  assertAffiliateSettlementPaymentCapacity,
  loadAffiliateContractPaymentCapacity,
  paymentRequestOutstandingCents,
  serializeAffiliateContractPaymentPreview
} from "./affiliate-contract-payment-capacity";

function createMockTx(overrides?: Partial<{
  contractFacts: Array<Record<string, unknown>>;
  settlementFacts: Array<Record<string, unknown>>;
  signedSettlements: Array<Record<string, unknown>>;
  paymentFacts: Array<Record<string, unknown>>;
  activeRequests: Array<Record<string, unknown>>;
  proxyExecutions: Array<Record<string, unknown>>;
}>) {
  return {
    projectAffiliateContractFact: {
      findMany: jest.fn(async () => overrides?.contractFacts ?? [])
    },
    projectAffiliateSettlementFact: {
      findMany: jest.fn(async () => overrides?.settlementFacts ?? [])
    },
    signedContractSettlement: {
      findMany: jest.fn(async () => overrides?.signedSettlements ?? [])
    },
    projectAffiliatePaymentFact: {
      findMany: jest.fn(async () => overrides?.paymentFacts ?? [])
    },
    paymentRequest: {
      findMany: jest.fn(async () => overrides?.activeRequests ?? [])
    },
    contractProxyExecution: {
      findMany: jest.fn(async () => overrides?.proxyExecutions ?? [])
    }
  } as unknown as Prisma.TransactionClient;
}

describe("affiliate-contract-payment-capacity", () => {
  it("computes remaining settlement payable across ProjectAffiliateSettlementFact + outside_fact SignedContractSettlement minus paid and in-flight requests", async () => {
    const tx = createMockTx({
      contractFacts: [
        {
          id: "fact-1",
          ledgerId: "ledger-1",
          projectId: "proj-1",
          entryKind: "original",
          effectDirection: "increase",
          contractType: "material_purchase",
          externalContractReference: "BW-2026-001",
          counterpartyName: "华东钢材有限公司",
          affiliateNameSnapshot: "中建施工有限公司",
          sourceMode: "approved_new_contract",
          approvalApplicationId: "app-1",
          amountNature: "fixed",
          amountCents: 100_000_00n
        }
      ],
      settlementFacts: [
        {
          id: "sf-1",
          ledgerId: "sl-1",
          entryKind: "original",
          effectDirection: "increase",
          periodLabel: "第1期结算",
          settledAt: new Date("2026-12-01T00:00:00Z"),
          amountCents: 40_000_00n
        }
      ],
      signedSettlements: [
        {
          id: "ss-1",
          number: "JS-OUT-001",
          amountYuan: new Prisma.Decimal("20000.0000"),
          confirmationNo: 1n,
          reviewedAt: new Date("2026-12-05T00:00:00Z")
        }
      ],
      paymentFacts: [
        { amountCents: 15_000_00n, effectDirection: "increase" }
      ],
      activeRequests: [
        {
          status: "approved_pending_payment",
          requestedAmountCents: 10_000_00n,
          approvedAmountCents: 10_000_00n,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null
        }
      ]
    });

    const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-1"
    });

    // Total settled = 40,000 + 20,000 = 60,000; paid = 15,000; in-flight = 10,000 -> remaining = 35,000
    expect(snapshot.totalConfirmedSettledCents).toBe(60_000_00n);
    expect(snapshot.actualPaidCents).toBe(15_000_00n);
    expect(snapshot.outstandingPaymentRequestCents).toBe(10_000_00n);
    expect(snapshot.remainingSettlementPayableCents).toBe(35_000_00n);

    expect(() => assertAffiliateSettlementPaymentCapacity(snapshot, 35_000_00n)).not.toThrow();
    expect(() => assertAffiliateSettlementPaymentCapacity(snapshot, 35_000_01n)).toThrow(BadRequestException);
    expect(() => assertAffiliateDirectPaymentCapacity(snapshot, 1_000_00n)).toThrow(BadRequestException);

    const preview = serializeAffiliateContractPaymentPreview(snapshot);
    expect(preview.paymentSubjectType).toBe("affiliate");
    expect(preview.executionNotice).toContain("施工企业直接付款需求");
    expect(preview.remainingSettlementPayableCents).toBe("3500000");
  });

  it("enforces fixed cap on general_direct_payment off-book contracts and allows uncapped when amountNature=uncapped", async () => {
    const fixedTx = createMockTx({
      contractFacts: [
        {
          id: "fact-dir-1",
          ledgerId: "ledger-dir-1",
          projectId: "proj-1",
          entryKind: "original",
          effectDirection: "increase",
          contractType: "general_direct_payment",
          externalContractReference: "BW-2026-002",
          counterpartyName: "检测中心",
          affiliateNameSnapshot: "中建施工有限公司",
          sourceMode: "post_sign_record",
          approvalApplicationId: null,
          amountNature: "fixed",
          amountCents: 50_000_00n
        }
      ],
      paymentFacts: [{ amountCents: 20_000_00n, effectDirection: "increase" }]
    });

    const fixedSnapshot = await loadAffiliateContractPaymentCapacity(fixedTx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-dir-1"
    });
    expect(fixedSnapshot.isDirectPaymentContract).toBe(true);
    expect(fixedSnapshot.remainingDirectPaymentCents).toBe(30_000_00n);
    expect(() => assertAffiliateDirectPaymentCapacity(fixedSnapshot, 30_000_00n)).not.toThrow();
    expect(() => assertAffiliateDirectPaymentCapacity(fixedSnapshot, 30_000_01n)).toThrow(BadRequestException);

    const uncappedTx = createMockTx({
      contractFacts: [
        {
          id: "fact-dir-2",
          ledgerId: "ledger-dir-2",
          projectId: "proj-1",
          entryKind: "original",
          effectDirection: "increase",
          contractType: "general_direct_payment",
          externalContractReference: "BW-2026-003",
          counterpartyName: "水电代缴",
          affiliateNameSnapshot: "中建施工有限公司",
          sourceMode: "post_sign_record",
          approvalApplicationId: null,
          amountNature: "uncapped",
          amountCents: null
        }
      ]
    });

    const uncappedSnapshot = await loadAffiliateContractPaymentCapacity(uncappedTx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-dir-2"
    });
    expect(uncappedSnapshot.remainingDirectPaymentCents).toBeNull();
    expect(() => assertAffiliateDirectPaymentCapacity(uncappedSnapshot, 999_999_00n)).not.toThrow();
  });

  it("selects the latest confirmed outside_fact signed settlement when multiple periods exist in arbitrary order", async () => {
    const baseContractFact = {
      id: "fact-multi-1",
      ledgerId: "ledger-multi-1",
      projectId: "proj-1",
      entryKind: "original",
      effectDirection: "increase",
      contractType: "material_purchase",
      externalContractReference: "BW-2026-010",
      counterpartyName: "华东钢材有限公司",
      affiliateNameSnapshot: "中建施工有限公司",
      sourceMode: "approved_new_contract",
      approvalApplicationId: "app-multi-1",
      amountNature: "fixed",
      amountCents: 200_000_00n
    };

    const byConfirmationNoTx = createMockTx({
      contractFacts: [baseContractFact],
      signedSettlements: [
        {
          id: "ss-period-1",
          number: "JS-OUT-001",
          amountYuan: new Prisma.Decimal("30000.0000"),
          confirmationNo: 1n,
          reviewedAt: new Date("2026-12-01T10:00:00Z")
        },
        {
          id: "ss-period-3",
          number: "JS-OUT-003",
          amountYuan: new Prisma.Decimal("50000.0000"),
          confirmationNo: 3n,
          reviewedAt: new Date("2026-12-10T10:00:00Z")
        },
        {
          id: "ss-period-2",
          number: "JS-OUT-002",
          amountYuan: new Prisma.Decimal("20000.0000"),
          confirmationNo: 2n,
          reviewedAt: new Date("2026-12-12T10:00:00Z")
        }
      ]
    });

    const snapshotByNo = await loadAffiliateContractPaymentCapacity(byConfirmationNoTx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-multi-1"
    });
    expect(snapshotByNo.totalConfirmedSettledCents).toBe(100_000_00n);
    expect(snapshotByNo.latestConfirmedSignedSettlement?.id).toBe("ss-period-3");
    expect(snapshotByNo.latestConfirmedSignedSettlement?.number).toBe("JS-OUT-003");
    expect(snapshotByNo.latestConfirmedSignedSettlement?.confirmationNo).toBe(3n);

    const byReviewedAtTx = createMockTx({
      contractFacts: [baseContractFact],
      signedSettlements: [
        {
          id: "ss-null-old",
          number: "JS-OUT-A",
          amountYuan: new Prisma.Decimal("10000.0000"),
          confirmationNo: null,
          reviewedAt: new Date("2026-12-01T00:00:00Z")
        },
        {
          id: "ss-null-new",
          number: "JS-OUT-B",
          amountYuan: new Prisma.Decimal("15000.0000"),
          confirmationNo: null,
          reviewedAt: new Date("2026-12-15T00:00:00Z")
        },
        {
          id: "ss-null-mid",
          number: "JS-OUT-C",
          amountYuan: new Prisma.Decimal("5000.0000"),
          confirmationNo: null,
          reviewedAt: new Date("2026-12-08T00:00:00Z")
        }
      ],
      activeRequests: [
        {
          status: "partially_paid",
          requestedAmountCents: 12_000_00n,
          approvedAmountCents: 12_000_00n,
          paidAmountCents: 4_000_00n,
          remainingWithdrawnCents: 8_000_00n
        }
      ]
    });

    const snapshotByReviewedAt = await loadAffiliateContractPaymentCapacity(byReviewedAtTx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-multi-1"
    });
    expect(snapshotByReviewedAt.latestConfirmedSignedSettlement?.id).toBe("ss-null-new");
    expect(snapshotByReviewedAt.latestConfirmedSignedSettlement?.number).toBe("JS-OUT-B");
    expect(snapshotByReviewedAt.outstandingPaymentRequestCents).toBe(0n);
    expect(snapshotByReviewedAt.remainingSettlementPayableCents).toBe(30_000_00n);
  });

  it("throws NotFoundException when no confirmed original off-book contract fact exists", async () => {
    const emptyTx = createMockTx();
    await expect(
      loadAffiliateContractPaymentCapacity(emptyTx, {
        projectId: "proj-1",
        affiliateContractLedgerId: "missing-ledger"
      })
    ).rejects.toThrow(NotFoundException);
  });

  it("deducts unreleased retention on outside_fact signed settlements from affiliate payment capacity", async () => {
    const tx = createMockTx({
      contractFacts: [
        {
          id: "fact-ret-1",
          ledgerId: "ledger-ret-1",
          projectId: "proj-1",
          entryKind: "original",
          effectDirection: "increase",
          contractType: "material_purchase",
          externalContractReference: "BW-RET-001",
          counterpartyName: "建材供应商",
          affiliateNameSnapshot: "施工企业甲",
          sourceMode: "approved_new_contract",
          approvalApplicationId: "app-1",
          amountNature: "fixed",
          amountCents: 100_000_00n
        }
      ],
      signedSettlements: [
        {
          id: "ss-ret-1",
          number: "JS-OUT-RET-01",
          amountYuan: new Prisma.Decimal("50000.0000"),
          retentionWithheldYuan: new Prisma.Decimal("2500.0000"),
          retentionReleasedYuan: new Prisma.Decimal("500.0000"),
          payableAmountYuan: null,
          confirmationNo: 1n,
          reviewedAt: new Date("2026-12-20T00:00:00Z")
        }
      ],
      paymentFacts: [{ amountCents: 10_000_00n, effectDirection: "increase" }]
    });

    const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
      projectId: "proj-1",
      affiliateContractLedgerId: "ledger-ret-1"
    });
    // Gross settled = 50,000; net retention = 2,000; payable = 48,000; paid = 10,000 => remaining = 38,000
    expect(snapshot.totalConfirmedSettledCents).toBe(50_000_00n);
    expect(snapshot.confirmedSignedRetentionWithheldCents).toBe(2_000_00n);
    expect(snapshot.totalConfirmedPayableCents).toBe(48_000_00n);
    expect(snapshot.remainingSettlementPayableCents).toBe(38_000_00n);
    expect(() => assertAffiliateSettlementPaymentCapacity(snapshot, 38_000_00n)).not.toThrow();
    expect(() => assertAffiliateSettlementPaymentCapacity(snapshot, 38_000_01n)).toThrow("已扣留质保金");
  });

  it("returns 0 outstanding for all inactive or terminal statuses including abandoned, draft, and rejected", () => {
    for (const status of [
      "draft",
      "rejected",
      "approval_rejected",
      "withdrawn",
      "voided",
      "abandoned",
      "paid"
    ]) {
      expect(
        paymentRequestOutstandingCents({
          status,
          requestedAmountCents: 10_000_00n,
          approvedAmountCents: status === "paid" ? 10_000_00n : null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null
        })
      ).toBe(0n);
    }

    // Active statuses compute remaining occupancy accurately
    expect(
      paymentRequestOutstandingCents({
        status: "approval_pending",
        requestedAmountCents: 10_000_00n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null
      })
    ).toBe(10_000_00n);
    expect(
      paymentRequestOutstandingCents({
        status: "in_approval",
        requestedAmountCents: 10_000_00n,
        approvedAmountCents: 8_000_00n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null
      })
    ).toBe(10_000_00n);
    expect(
      paymentRequestOutstandingCents({
        status: "approved_pending_payment",
        requestedAmountCents: 10_000_00n,
        approvedAmountCents: 9_000_00n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null
      })
    ).toBe(9_000_00n);
    expect(
      paymentRequestOutstandingCents({
        status: "partially_paid",
        requestedAmountCents: 10_000_00n,
        approvedAmountCents: 9_000_00n,
        paidAmountCents: 4_000_00n,
        remainingWithdrawnCents: null
      })
    ).toBe(5_000_00n);

    // Withdrawn remainder strictly releases all remaining occupancy even if paidAmountCents later decreases
    expect(
      paymentRequestOutstandingCents({
        status: "partially_paid",
        requestedAmountCents: 10_000_00n,
        approvedAmountCents: 10_000_00n,
        paidAmountCents: 3_000_00n,
        remainingWithdrawnCents: 6_000_00n
      })
    ).toBe(0n);
  });
});
