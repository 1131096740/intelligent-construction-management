import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  assertAffiliateDirectPaymentCapacity,
  assertAffiliateSettlementPaymentCapacity,
  loadAffiliateContractPaymentCapacity,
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

  it("throws NotFoundException when no confirmed original off-book contract fact exists", async () => {
    const emptyTx = createMockTx();
    await expect(
      loadAffiliateContractPaymentCapacity(emptyTx, {
        projectId: "proj-1",
        affiliateContractLedgerId: "missing-ledger"
      })
    ).rejects.toThrow(NotFoundException);
  });
});
