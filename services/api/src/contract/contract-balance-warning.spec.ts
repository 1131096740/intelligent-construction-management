import { assessContractBalance, formatContractBalanceYuan, readContractBalancePosition } from "./contract-balance-warning";

function fixture() {
  const tx = {
    settlement: { findMany: jest.fn().mockResolvedValue([{ id: "settlement", amountCents: 100_000n }]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "payment" }]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([{ amountCents: 30_000n }, { amountCents: 20_000n }]) },
    projectProxyPayment: { findMany: jest.fn().mockResolvedValue([{ amountCents: 5_000n }]) },
    contractTakeover: { findFirst: jest.fn().mockResolvedValue({
      historicalSettledCents: 10_000n, historicalPaidCents: 3_000n, historicalProxyPaidCents: 2_000n
    }) }
  };
  return { tx, client: tx as never };
}

describe("contract balance warning", () => {
  it("sums effective settlements, executions, proxy payments and confirmed takeover balances", async () => {
    const { tx, client } = fixture();
    await expect(readContractBalancePosition(client, "contract")).resolves.toEqual({
      totalEffectiveSettlementCents: 110_000n,
      settledPaidCents: 60_000n,
      historicalAdvancePaidCents: 0n,
      cumulativePaidCents: 60_000n
    });
    expect(tx.settlement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { contractId: "contract", status: { in: ["effective", "partially_paid", "paid"] } }
    }));
    expect(tx.paymentExecution.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { paymentRequestId: { in: ["payment"] } }
    }));
    expect(tx.projectProxyPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { settlementId: { in: ["settlement"] }, voidedAt: null }
    }));
  });

  it("excludes synthetic HT-OPEN-* / historical_takeover settlements from totalEffectiveSettlementCents while keeping proxy payment lookups and adding un-deducted historicalAdvancePaidCents", async () => {
    const { tx, client } = fixture();
    tx.settlement.findMany.mockResolvedValue([
      { id: "open-1", code: "HT-OPEN-tk-1", sourceType: "historical_takeover", sourceTakeoverId: "tk-1", amountCents: 15_000_000n },
      { id: "open-code-only", code: "HT-OPEN-legacy", sourceType: "system", sourceTakeoverId: null, amountCents: 2_000_000n },
      { id: "sys-1", code: "JS-2026-001", sourceType: "system", sourceTakeoverId: null, amountCents: 5_000_000n }
    ]);
    tx.paymentExecution.findMany.mockResolvedValue([{ amountCents: 1_000_000n }]);
    tx.projectProxyPayment.findMany.mockResolvedValue([{ amountCents: 500_000n }]);
    tx.contractTakeover.findFirst.mockResolvedValue({
      takeoverLevel: "SUMMARY_ONLY",
      historicalInitialSettlementId: "open-init-extra",
      historicalSettledCents: 15_000_000n,
      historicalPaidCents: 10_000_000n,
      historicalAdvancePaidCents: 4_000_000n,
      historicalAdvanceDeductedCents: 1_000_000n,
      historicalProxyPaidCents: 2_000_000n
    });

    await expect(readContractBalancePosition(client, "contract")).resolves.toEqual({
      totalEffectiveSettlementCents: 20_000_000n,
      settledPaidCents: 13_500_000n,
      historicalAdvancePaidCents: 3_000_000n,
      cumulativePaidCents: 16_500_000n
    });
    expect(tx.projectProxyPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        settlementId: { in: ["open-1", "open-code-only", "sys-1", "open-init-extra"] },
        voidedAt: null
      }
    }));

    // takeoverLevel === "NONE" already includes advance paid inside historicalPaidCents
    tx.contractTakeover.findFirst.mockResolvedValue({
      takeoverLevel: "NONE",
      historicalInitialSettlementId: null,
      historicalSettledCents: 15_000_000n,
      historicalPaidCents: 14_000_000n,
      historicalAdvancePaidCents: 4_000_000n,
      historicalAdvanceDeductedCents: 0n,
      historicalProxyPaidCents: 0n
    });
    await expect(readContractBalancePosition(client, "contract")).resolves.toEqual({
      totalEffectiveSettlementCents: 20_000_000n,
      settledPaidCents: 15_500_000n,
      historicalAdvancePaidCents: 0n,
      cumulativePaidCents: 15_500_000n
    });
  });

  it("does not invent a settlement or payment warning for an unlimited framework total", async () => {
    const { tx, client } = fixture();
    tx.contractTakeover.findFirst.mockResolvedValue(null);
    const position = await readContractBalancePosition(client, "contract");
    expect(assessContractBalance(null, position)).toEqual({ belowSettled: false, belowPaid: false, labels: [] });
  });

  it("marks exactly the balances that exceed the prospective contract amount", async () => {
    expect(assessContractBalance("100.0123", {
      totalEffectiveSettlementCents: 10_000n, cumulativePaidCents: 10_000n
    })).toEqual({ belowSettled: false, belowPaid: false, labels: [] });
    expect(assessContractBalance("100.0123", {
      totalEffectiveSettlementCents: 10_002n, cumulativePaidCents: 9_000n
    })).toEqual({ belowSettled: true, belowPaid: false, labels: ["累计生效结算"] });
    expect(assessContractBalance("100.0123", {
      totalEffectiveSettlementCents: 9_000n, cumulativePaidCents: 10_002n
    })).toEqual({ belowSettled: false, belowPaid: true, labels: ["累计实付"] });
    expect(assessContractBalance("100.0123", {
      totalEffectiveSettlementCents: 10_002n, cumulativePaidCents: 10_002n
    })).toEqual({ belowSettled: true, belowPaid: true, labels: ["累计生效结算", "累计实付"] });
  });

  it("formats integer cents as four-decimal business yuan", () => {
    expect(formatContractBalanceYuan(100_012n)).toBe("1000.1200");
    expect(formatContractBalanceYuan(0n)).toBe("0.0000");
  });

  it("includes confirmed SignedContractSettlement, converted temporary advances, and nets execution refunds/corrections", async () => {
    const tx = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "set-1", code: "JS-001", sourceType: "system", sourceTakeoverId: null, amountCents: 100_000n }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "scs-1", number: "YSJS-001", amountYuan: "250.5000" },
          { id: "scs-dup", number: "JS-001", amountYuan: "1000.0000" }
        ])
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "pr-1" }]) },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-1", amountCents: 50_000n },
          { id: "exec-2", amountCents: 30_000n }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-1", amountCents: 10_000n }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-2", amountDeltaCents: -5_000n }
        ])
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 12_000n }])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) }
    };

    const position = await readContractBalancePosition(tx as never, "contract-1");
    // totalEffectiveSettlementCents = 100_000 + 25_050 (deduped JS-001) = 125_050
    // systemPaid = (50_000 - 10_000) + (30_000 - 5_000) = 65_000
    // convertedTempAdvance = 12_000 => settledPaidCents = 77_000
    expect(position).toEqual({
      totalEffectiveSettlementCents: 125_050n,
      settledPaidCents: 77_000n,
      historicalAdvancePaidCents: 0n,
      cumulativePaidCents: 77_000n
    });
  });
});
