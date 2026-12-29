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
          createdAt: { lte: new Date("2026-09-30T23:59:59.999+08:00") }
        })
      })
    );
    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { lte: new Date("2026-09-30T23:59:59.999+08:00") }
        })
      })
    );
    expect(participantFindMany).toHaveBeenCalledWith({
      where: {
        projectId: "proj-1",
        effectiveFrom: { lte: new Date("2026-09-30T23:59:59.999+08:00") },
        OR: [{ endedAt: null }, { endedAt: { gt: new Date("2026-09-30T23:59:59.999+08:00") } }]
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
          { paidAmountCents: 1000n, createdAt: "2026-10-05T00:00:00.000Z" },
          // B20: 北京时间 2026-10-01 01:00:00 (= UTC 2026-09-30T17:00:00Z) 不得计入 2026-09-30！
          { paidAmountCents: 2000n, createdAt: "2026-09-30T17:00:00.000Z" }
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

  it("Wave 3A: flags moneyComplete=false when confirmedCost > 10000 and (cumulativePaid + payable) trails confirmedCost by > 20%, unless explained by non-payable costs", () => {
    const emptySignals = {
      hasEffectiveSettlementFacts: false,
      hasPaidPaymentFacts: false,
      hasUnverifiedPhysicalOpening: false
    };

    // 1) Broken JGXM-001 style gap: confirmedCost 30,039,363.08 vs paid 104,023.00 + payable 9,240,699.07 (68.9% unexplained gap) -> MUST NOT return green!
    const broken = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: "3003936308", payableCents: "924069907" },
        actualFunds: {
          confirmedProjectOutflowsCents: "10402300",
          cumulativePaidCents: "10402300",
          projectExternalPaidCents: "10402300"
        }
      },
      emptySignals
    );
    expect(broken.moneyComplete).toBe(false);
    expect(broken.notices).toEqual([
      expect.stringContaining("显著高于「累计已实付 + 剩余应付」")
    ]);

    // 2) Fixed JGXM-001: cumulativePaid 20,798,664.01 + payable 9,240,699.07 = 30,039,363.08 (0% gap) -> green!
    const fixed = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: null, confirmedCostYuan: "30039363.0800", payableCents: "924069907" },
        actualFunds: {
          confirmedProjectOutflowsCents: "10402300",
          cumulativePaidCents: "2079866401",
          projectExternalPaidCents: "2079866401"
        }
      },
      emptySignals
    );
    expect(fixed.moneyComplete).toBe(true);
    expect(fixed.notices).toEqual([]);

    // 3) Explained by bad debt write-off & construction enterprise fee (non-payable costs) -> green!
    const explained = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: "800000", payableCents: "0" },
        actualFunds: { confirmedProjectOutflowsCents: "0", cumulativePaidCents: "0" },
        sources: [
          { sourceTypeLabel: "对外出借坏账核销", signedImpactCents: "500000" },
          { sourceTypeLabel: "施工企业扣费", signedImpactCents: "300000" }
        ]
      },
      emptySignals
    );
    expect(explained.moneyComplete).toBe(true);

    // 4) Evidence C gap -> moneyComplete=false by default, can be bypassed only when checkEvidenceGap=false
    const withGap = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: "50000", payableCents: "50000" },
        actualFunds: { cumulativePaidCents: "0" },
        evidence: { gapFactCount: 2, C: { factCount: 2, amountCents: "100000" } }
      },
      emptySignals
    );
    expect(withGap.moneyComplete).toBe(false);
    expect(withGap.notices).toEqual([expect.stringContaining("2 条 C 级历史资料缺口")]);

    const bypassGap = applyProjectOverviewIntegritySignals(
      {
        integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
        operating: { confirmedCostCents: "50000", payableCents: "50000" },
        actualFunds: { cumulativePaidCents: "0" },
        evidence: { gapFactCount: 2, C: { factCount: 2, amountCents: "100000" } }
      },
      emptySignals,
      { checkEvidenceGap: false }
    );
    expect(bypassGap.moneyComplete).toBe(true);
  });
});
