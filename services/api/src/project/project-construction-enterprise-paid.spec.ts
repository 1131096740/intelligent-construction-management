import { Prisma } from "@prisma/client";
import {
  readConstructionEnterprisePaid,
  summarizeConstructionEnterprisePaid,
  type ConstructionEnterprisePaidFact
} from "./project-construction-enterprise-paid";

function fact(
  overrides: Partial<ConstructionEnterprisePaidFact> = {}
): ConstructionEnterprisePaidFact {
  return {
    id: "fact-1",
    kind: "downstream_payment",
    counterpartyName: "下游供应商",
    occurredAt: new Date("2026-11-01T00:00:00.000Z"),
    amountCents: 100_000n,
    effectDirection: "increase",
    settlementLedgerId: "ledger-1",
    ...overrides
  };
}

describe("施工企业已付聚合口径", () => {
  it("把付下游与转我方合并为同一已付金额，并按结算账本提示超付", () => {
    const summary = summarizeConstructionEnterprisePaid(
      [
        fact({ id: "downstream", amountCents: 120_000n }),
        fact({
          id: "remittance",
          kind: "affiliate_remittance_to_company",
          counterpartyName: "我方公司",
          amountCents: 50_000n,
          settlementLedgerId: "ledger-2"
        })
      ],
      [
        {
          id: "settlement-1",
          ledgerId: "ledger-1",
          effectDirection: "increase",
          amountCents: 100_000n
        },
        {
          id: "settlement-2",
          ledgerId: "ledger-2",
          effectDirection: "increase",
          amountCents: 200_000n
        }
      ]
    );

    expect(summary).toEqual({
      downstreamCents: 120_000n,
      remittanceCents: 50_000n,
      paidCents: 170_000n,
      overpaidCents: 20_000n
    });
  });

  it("按净额累计反转与重登，不重写原始事实", () => {
    const summary = summarizeConstructionEnterprisePaid(
      [
        fact({ id: "original", amountCents: 120_000n }),
        fact({
          id: "reversal",
          amountCents: 120_000n,
          effectDirection: "decrease"
        }),
        fact({ id: "correction", amountCents: 110_000n })
      ],
      [
        {
          id: "settlement-1",
          ledgerId: "ledger-1",
          effectDirection: "increase",
          amountCents: 100_000n
        }
      ]
    );

    expect(summary.paidCents).toBe(110_000n);
    expect(summary.overpaidCents).toBe(10_000n);
  });

  it("转我方未关联结算账本时只计入已付、不虚构超付", () => {
    const summary = summarizeConstructionEnterprisePaid(
      [
        fact({
          id: "remittance",
          kind: "affiliate_remittance_to_company",
          counterpartyName: "我方公司",
          amountCents: 50_000n,
          settlementLedgerId: null
        })
      ],
      []
    );

    expect(summary.downstreamCents).toBe(0n);
    expect(summary.remittanceCents).toBe(50_000n);
    expect(summary.paidCents).toBe(50_000n);
    expect(summary.overpaidCents).toBe(0n);
  });

  it("readConstructionEnterprisePaid 兼容历史接管期初 Settlement 与已签结算，避免误报全额超付并准确识别超付", async () => {
    const tx = {
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "remit-open-1",
            counterpartyName: "我方一公司",
            occurredAt: new Date("2026-09-01T00:00:00.000Z"),
            amountCents: 50_000n,
            effectDirection: "increase",
            affiliateSettlementFactId: "set-open-1"
          },
          {
            id: "remit-signed-1",
            counterpartyName: "我方一公司",
            occurredAt: new Date("2026-09-02T00:00:00.000Z"),
            amountCents: 25_000n,
            effectDirection: "increase",
            affiliateSettlementFactId: "signed-1"
          }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-open-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 40_000n,
            sourceType: "historical_takeover"
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "signed-1",
            state: "confirmed",
            contractKind: "upward",
            amountYuan: new Prisma.Decimal("200.0000")
          }
        ])
      }
    };

    const result = await readConstructionEnterprisePaid(tx as never, "project-1");

    // set-open-1: effective=100_000, historicalPaid=40_000 + remittance=50_000 = 90_000 <= 100_000 -> overpaid=0
    // signed-1: effective=20_000, remittance=25_000 -> overpaid=5_000
    // summary.paidCents 只统计真实已付事实 (50_000 + 25_000 = 75_000)，不重复计入 historicalPaidBase
    expect(result.summary).toEqual({
      downstreamCents: 0n,
      remittanceCents: 75_000n,
      paidCents: 75_000n,
      overpaidCents: 5_000n
    });
    expect(result.entries.find((e) => e.id === "remit-open-1")).toMatchObject({
      settlementLedgerId: "set-open-1",
      ledgerOverpaidCents: 0n
    });
    expect(result.entries.find((e) => e.id === "remit-signed-1")).toMatchObject({
      settlementLedgerId: "signed-1",
      ledgerOverpaidCents: 5_000n
    });
  });
});
