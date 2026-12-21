import {
  applyProjectOverviewIntegritySignals,
  readProjectOverviewIntegritySignals,
  reconcileProjectOverviewIntegrity
} from "./project-overview-integrity";

describe("project-overview-integrity", () => {
  it("detects positive effective settlements past the first 20 rows and queries amountCents > 0 without take: 20", async () => {
    const settlements = Array.from({ length: 21 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      amountCents: idx === 20 ? 500n : 0n
    }));
    const settlementFindMany = jest.fn().mockResolvedValue(settlements);
    const tx = {
      settlement: { findMany: settlementFindMany }
    };

    const signals = await readProjectOverviewIntegritySignals(tx, "proj-1");
    expect(signals.hasEffectiveSettlementFacts).toBe(true);
    expect(settlementFindMany).toHaveBeenCalledWith({
      where: {
        projectId: "proj-1",
        status: { in: ["effective", "partially_paid", "paid"] },
        amountCents: { gt: 0n }
      },
      select: { id: true, amountCents: true },
      take: 1
    });
  });

  it("does not randomly overwrite multiple physical fund accounts under the same company regardless of order", async () => {
    const accountsOrderA = [
      { id: "acc-confirmed", companyEntityId: "co-1" },
      { id: "acc-unverified", companyEntityId: "co-1" }
    ];
    const accountsOrderB = [...accountsOrderA].reverse();

    for (const accounts of [accountsOrderA, accountsOrderB]) {
      const tx = {
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([{ companyEntityId: "co-1" }])
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue(accounts)
        },
        fundAccountBalanceRegistration: {
          findMany: jest.fn().mockResolvedValue([{ accountId: "acc-confirmed" }])
        }
      };

      const signals = await readProjectOverviewIntegritySignals(tx, "proj-1");
      expect(signals.hasUnverifiedPhysicalOpening).toBe(true);
    }
  });

  it("propagates asOf cutoff and company filter scope across integrity queries", async () => {
    const settlementFindMany = jest.fn().mockResolvedValue([]);
    const paymentRequestFindMany = jest.fn().mockResolvedValue([]);
    const participantFindMany = jest.fn().mockResolvedValue([
      { companyEntityId: "co-1" },
      { companyEntityId: "co-2" }
    ]);
    const accountFindMany = jest.fn().mockResolvedValue([{ id: "acc-1", companyEntityId: "co-1" }]);
    const balanceRegFindMany = jest.fn().mockResolvedValue([
      { accountId: "acc-1", asOfDate: "2026-09-30" }
    ]);

    const tx = {
      settlement: { findMany: settlementFindMany },
      paymentRequest: { findMany: paymentRequestFindMany },
      projectParticipatingCompany: { findMany: participantFindMany },
      registeredFundAccount: { findMany: accountFindMany },
      fundAccountBalanceRegistration: { findMany: balanceRegFindMany }
    };

    const signals = await readProjectOverviewIntegritySignals(tx, "proj-1", {
      asOf: "2026-09-30",
      filterCompanyEntityId: "co-1"
    });

    expect(signals.hasUnverifiedPhysicalOpening).toBe(false);
    expect(settlementFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { lte: new Date("2026-09-30T23:59:59.999Z") }
        })
      })
    );
    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { lte: new Date("2026-09-30T23:59:59.999Z") }
        })
      })
    );
    expect(participantFindMany).toHaveBeenCalledWith({
      where: {
        projectId: "proj-1",
        effectiveFrom: { lte: new Date("2026-09-30T23:59:59.999Z") },
        OR: [{ endedAt: null }, { endedAt: { gt: new Date("2026-09-30T23:59:59.999Z") } }]
      },
      select: { companyEntityId: true }
    });
    expect(accountFindMany).toHaveBeenCalledWith({
      where: { companyEntityId: { in: ["co-1"] } },
      select: { id: true, companyEntityId: true }
    });
    expect(balanceRegFindMany).toHaveBeenCalledWith({
      where: {
        accountId: { in: ["acc-1"] },
        status: "confirmed",
        asOfDate: { lte: "2026-09-30" }
      },
      select: { accountId: true }
    });
  });

  it("ignores preloaded payment facts created after asOf and deduplicates notices", async () => {
    const signals = await readProjectOverviewIntegritySignals(
      {},
      "proj-1",
      {
        asOf: "2026-09-30",
        paymentRequestRows: [
          { paidAmountCents: 1000n, createdAt: "2026-10-05T00:00:00.000Z" }
        ]
      }
    );
    expect(signals.hasPaidPaymentFacts).toBe(false);

    const notice = "项目关联的物理资金账户尚未完成期初余额核验，当前收支与资金汇总待核对。";
    const result = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "完整", moneyComplete: true, notices: [notice] },
        operating: { confirmedCostCents: "100", payableCents: "0" },
        actualFunds: { confirmedProjectOutflowsCents: "100", projectExternalPaidCents: "0" }
      },
      {
        hasEffectiveSettlementFacts: false,
        hasPaidPaymentFacts: false,
        hasUnverifiedPhysicalOpening: true
      }
    );
    expect(result.moneyComplete).toBe(true);

    const reconciled = await reconcileProjectOverviewIntegrity(
      {
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([{ companyEntityId: "co-1" }])
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([{ id: "acc-1", companyEntityId: "co-1" }])
        },
        fundAccountBalanceRegistration: {
          findMany: jest.fn().mockResolvedValue([])
        }
      },
      "proj-1",
      {
        integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: "100", payableCents: "0" },
        actualFunds: { confirmedProjectOutflowsCents: "100", projectExternalPaidCents: "0" }
      },
      { filterCompanyEntityIds: ["co-1"] }
    );
    expect(reconciled.moneyComplete).toBe(false);
    expect(reconciled.notices).toEqual([notice]);
  });
});
