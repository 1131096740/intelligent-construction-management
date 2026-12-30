import { Prisma } from "@prisma/client";
import {
  listConstructionEnterprisePaid,
  readConstructionEnterprisePaid,
  readHistoricalAffiliateOpeningPaid,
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

  it("P1-B: readConstructionEnterprisePaid 与 listConstructionEnterprisePaid 纳入 ProjectProxyPayment 及历史挂靠期初已付（下游+对上），且 simpleTakeoverOnly 精准过滤简易接管", async () => {
    const tx = {
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "af-pay-1",
            entryKind: "original",
            counterpartyName: "现期分包商",
            paidAt: new Date("2026-12-01T00:00:00.000Z"),
            amountCents: 10_000n,
            effectDirection: "increase",
            settlementLedgerId: null,
            paymentKind: "direct",
            status: "confirmed"
          }
        ])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "proxy-1",
            paidTargetName: "总包代付供应商",
            paidAt: new Date("2026-11-20T00:00:00.000Z"),
            amountCents: 25_000n,
            paymentType: "material"
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-simple-aff", code: "BW-01", name: "表外简易接管", counterparty: "材料甲" },
          { id: "c-simple-up", code: "DS-01", name: "对上简易接管", counterparty: "我方公司" },
          { id: "c-legacy-aff", code: "BW-OLD", name: "表外旧逐笔接管", counterparty: "机械乙" },
          { id: "c-our", code: "HT-OUR", name: "表内我方合同", counterparty: "供应商丙" }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-simple-aff",
            contractId: "c-simple-aff",
            contractVersionId: "cv-simple-aff",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-01T00:00:00.000Z"),
            confirmedAt: new Date("2026-08-01T00:00:00.000Z"),
            historicalPaidCents: 200_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 36_000n
          },
          {
            id: "tk-simple-up",
            contractId: "c-simple-up",
            contractVersionId: "cv-simple-up",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-02T00:00:00.000Z"),
            confirmedAt: new Date("2026-08-02T00:00:00.000Z"),
            historicalPaidCents: 69_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n
          },
          {
            id: "tk-legacy-aff",
            contractId: "c-legacy-aff",
            contractVersionId: "cv-legacy-aff",
            takeoverLevel: "NONE",
            activatedAt: new Date("2026-07-01T00:00:00.000Z"),
            confirmedAt: new Date("2026-07-01T00:00:00.000Z"),
            historicalPaidCents: 40_000n,
            historicalProxyPaidCents: 5_000n,
            historicalAdvancePaidCents: 10_000n // NONE 级已包含在 historicalPaidCents 中，不双算
          },
          {
            id: "tk-our",
            contractId: "c-our",
            contractVersionId: "cv-our",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-03T00:00:00.000Z"),
            confirmedAt: new Date("2026-08-03T00:00:00.000Z"),
            historicalPaidCents: 999_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-simple-aff",
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: "挂靠施工企业",
            draftData: { simpleTakeover: { entry: "simple_takeover" } }
          },
          {
            id: "cv-simple-up",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方总公司",
            affiliateNameSnapshot: "挂靠施工企业",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" },
              historicalUpwardAuthority: {
                contractRelationship: "upward",
                affiliate: { assignmentId: "a1", businessPartyVersionId: "v1", name: "挂靠施工企业" },
                companyEntityId: "co-1",
                companyEntityVersionId: "cov-1"
              }
            }
          },
          {
            id: "cv-legacy-aff",
            status: "effective",
            signingSubjectType: "affiliate",
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: "挂靠施工企业",
            draftData: {}
          },
          {
            id: "cv-our",
            status: "effective",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方总公司",
            affiliateNameSnapshot: null,
            draftData: { simpleTakeover: { entry: "simple_takeover" } }
          }
        ])
      }
    };

    const full = await readConstructionEnterprisePaid(tx as never, "project-1");
    // downstream = 10k(fact) + 25k(proxy) + 236k(simple aff) + 45k(legacy NONE: 40k+5k, no double advance) = 316k
    // remittance = 69k(simple upward)
    // our_company 999k excluded!
    expect(full.summary).toEqual({
      downstreamCents: 316_000n,
      remittanceCents: 69_000n,
      paidCents: 385_000n,
      overpaidCents: 0n
    });

    const simpleOnly = await readHistoricalAffiliateOpeningPaid(tx as never, "project-1", {
      simpleTakeoverOnly: true
    });
    expect(simpleOnly.downstreamCents).toBe(236_000n);
    expect(simpleOnly.remittanceCents).toBe(69_000n);
    expect(simpleOnly.totalCents).toBe(305_000n);

    // Drawer list items also include proxy & opening rows with correctable: false
    const listed = await listConstructionEnterprisePaid(tx as never, "project-1");
    expect(listed.summary.paidCents).toBe(385_000n);
    const proxyRow = listed.items.find((row) => row.sourceType === "project_proxy_payment");
    expect(proxyRow).toMatchObject({ id: "proxy-1", amountCents: 25_000n, correctable: false });
    const openingAffRow = listed.items.find((row) => row.id === "opening-paid:tk-simple-aff");
    expect(openingAffRow).toMatchObject({
      sourceType: "contract_takeover_opening_paid",
      kind: "downstream_payment",
      amountCents: 236_000n,
      correctable: false
    });
  });
});
