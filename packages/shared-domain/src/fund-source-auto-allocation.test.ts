import { describe, expect, it } from "vitest";
import {
  FundSourceAutoAllocationError,
  isFundSourceBatchEligibleForContext,
  planFundSourceAllocations,
  planFundSourceAllocationsBatch,
  resolveIsCrossCompanyProxy,
  summarizeFundAccountPool,
  type FundSourceBatchCandidate
} from "./fund-source-auto-allocation";

function makeBatch(
  overrides: Partial<FundSourceBatchCandidate> & { id: string; lineNo: number }
): FundSourceBatchCandidate {
  return {
    amountYuan: "100.0000",
    sourceStatus: "known",
    sourceName: `批次-${overrides.id}`,
    projectStatus: "pending",
    projectId: null,
    pendingAllocation: false,
    ...overrides
  };
}

describe("fund-source-auto-allocation", () => {
  it("resolves cross-company proxy accurately", () => {
    expect(
      resolveIsCrossCompanyProxy({
        accountKind: "public_cash",
        payerCompanyId: null,
        originalDebtorCompanyId: "co-a"
      })
    ).toBe(false);

    expect(
      resolveIsCrossCompanyProxy({
        accountKind: "company",
        payerCompanyId: "co-a",
        originalDebtorCompanyId: "co-a"
      })
    ).toBe(false);

    expect(
      resolveIsCrossCompanyProxy({
        accountKind: "company",
        payerCompanyId: "co-a",
        originalDebtorCompanyId: null
      })
    ).toBe(false);

    expect(
      resolveIsCrossCompanyProxy({
        accountKind: "company",
        payerCompanyId: "co-b",
        originalDebtorCompanyId: "co-a"
      })
    ).toBe(true);
  });

  it("allocates deterministically in 4-tier priority order for public_cash (project -> pending -> company_daily -> other_project FIFO)", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "other-p2-late", lineNo: 6, amountYuan: "200.0000", projectStatus: "project", projectId: "proj-2" }),
      makeBatch({ id: "daily-2", lineNo: 5, amountYuan: "50.0000", projectStatus: "company_daily" }),
      makeBatch({ id: "daily-1", lineNo: 4, amountYuan: "40.0000", projectStatus: "company_daily" }),
      makeBatch({ id: "pending-2", lineNo: 3, amountYuan: "60.0000", projectStatus: "pending" }),
      makeBatch({ id: "pending-1", lineNo: 2, amountYuan: "30.0000", projectStatus: "pending" }),
      makeBatch({ id: "proj-1-a", lineNo: 1, amountYuan: "100.0000", projectStatus: "project", projectId: "proj-1" }),
      makeBatch({ id: "other-p3-early", lineNo: 0, amountYuan: "80.0000", projectStatus: "project", projectId: "proj-3" })
    ];

    // Need 350.00 yuan = 35000 cents:
    // Tier 1 (current_project proj-1): proj-1-a (100) -> rem 250
    // Tier 2 (pending FIFO): pending-1 (30), pending-2 (60) -> rem 160
    // Tier 3 (company_daily FIFO): daily-1 (40), daily-2 (50) -> rem 70
    // Tier 4 (other_project FIFO): other-p3-early (lineNo 0 -> takes 70 out of 80) -> rem 0
    const res = planFundSourceAllocations({
      amountCents: "35000",
      availableBalanceYuan: "560.0000",
      sources,
      context: {
        accountKind: "public_cash",
        projectId: "proj-1"
      }
    });

    expect(res.mode).toBe("auto");
    expect(res.isCrossCompanyProxy).toBe(false);
    expect(res.usedCrossProjectPool).toBe(true);
    expect(res.totalAmountCents).toBe("35000");
    expect(res.totalAmountYuan).toBe("350.0000");
    expect(res.allocations.map((a) => [a.sourceBatchId, a.tier, a.amountCents])).toEqual([
      ["proj-1-a", "current_project", "10000"],
      ["pending-1", "pending_pool", "3000"],
      ["pending-2", "pending_pool", "6000"],
      ["daily-1", "company_daily", "4000"],
      ["daily-2", "company_daily", "5000"],
      ["other-p3-early", "other_project", "7000"]
    ]);
    expect(res.allocations[5]?.remainingAfterYuan).toBe("10.0000");
  });

  it("allows same-company corporate account to overflow into company_daily and other project batches", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "p1", lineNo: 1, amountYuan: "100.0000", projectStatus: "project", projectId: "proj-1" }),
      makeBatch({ id: "daily", lineNo: 2, amountYuan: "50.0000", projectStatus: "company_daily" }),
      makeBatch({ id: "p2", lineNo: 3, amountYuan: "300.0000", projectStatus: "project", projectId: "proj-2" })
    ];

    const res = planFundSourceAllocations({
      amountCents: "25000",
      availableBalanceYuan: "450.0000",
      sources,
      context: {
        accountKind: "company",
        payerCompanyId: "co-a",
        originalDebtorCompanyId: "co-a",
        projectId: "proj-1"
      }
    });

    expect(res.isCrossCompanyProxy).toBe(false);
    expect(res.usedCrossProjectPool).toBe(true);
    expect(res.allocations.map((a) => [a.sourceBatchId, a.tier, a.amountCents])).toEqual([
      ["p1", "current_project", "10000"],
      ["daily", "company_daily", "5000"],
      ["p2", "other_project", "10000"]
    ]);
  });

  it("allows non-project (company_daily) payments in public_cash/same-company to draw pending -> company_daily -> other_project", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "p2", lineNo: 1, amountYuan: "500.0000", projectStatus: "project", projectId: "proj-2" }),
      makeBatch({ id: "daily", lineNo: 2, amountYuan: "100.0000", projectStatus: "company_daily" }),
      makeBatch({ id: "pending", lineNo: 3, amountYuan: "50.0000", projectStatus: "pending" })
    ];

    const res = planFundSourceAllocations({
      amountCents: "20000",
      sources,
      context: {
        accountKind: "public_cash",
        projectId: null
      }
    });

    expect(res.usedCrossProjectPool).toBe(true);
    expect(res.allocations.map((a) => [a.sourceBatchId, a.tier, a.amountCents])).toEqual([
      ["pending", "pending_pool", "5000"],
      ["daily", "company_daily", "10000"],
      ["p2", "other_project", "5000"]
    ]);
  });

  it("strictly enforces cross-company proxy compliance redline (never touches other projects' batches)", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "p-other", lineNo: 1, amountYuan: "900.0000", projectStatus: "project", projectId: "proj-other" }),
      makeBatch({
        id: "owned-pending",
        lineNo: 2,
        amountYuan: "100.0000",
        projectStatus: "pending",
        ownedByCompanyId: "co-b"
      }),
      makeBatch({
        id: "unowned-pending",
        lineNo: 3,
        amountYuan: "500.0000",
        projectStatus: "pending",
        ownedByCompanyId: null
      })
    ];

    // Operational cross-company proxy: can ONLY use owned-pending (100), cannot touch p-other or unowned-pending
    expect(() =>
      planFundSourceAllocations({
        amountCents: "15000",
        sources,
        context: {
          accountKind: "company",
          payerCompanyId: "co-b",
          originalDebtorCompanyId: "co-a",
          projectId: "proj-1",
          crossCompanyPolicy: "operational"
        }
      })
    ).toThrowError(FundSourceAutoAllocationError);

    // Succeeds when within verified company-owned pool (100)
    const okOp = planFundSourceAllocations({
      amountCents: "10000",
      sources,
      context: {
        accountKind: "company",
        payerCompanyId: "co-b",
        originalDebtorCompanyId: "co-a",
        projectId: "proj-1",
        crossCompanyPolicy: "operational"
      }
    });
    expect(okOp.isCrossCompanyProxy).toBe(true);
    expect(okOp.usedCrossProjectPool).toBe(false);
    expect(okOp.allocations.map((a) => [a.sourceBatchId, a.tier])).toEqual([
      ["owned-pending", "cross_company_owned"]
    ]);

    // Manual override selecting other project batch under cross-company proxy is rejected
    expect(() =>
      planFundSourceAllocations({
        amountCents: "10000",
        sources,
        context: {
          accountKind: "company",
          payerCompanyId: "co-b",
          originalDebtorCompanyId: "co-a",
          projectId: "proj-1",
          crossCompanyPolicy: "contract"
        },
        manualAllocations: [{ sourceBatchId: "p-other", amountCents: "10000" }]
      })
    ).toThrow(/跨我方公司代付/);
  });

  it("skips zero-balance and pending-reconciliation batches and rejects ambiguous holds", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "zero", lineNo: 1, amountYuan: "0.0000", projectStatus: "pending" }),
      makeBatch({ id: "frozen", lineNo: 2, amountYuan: "500.0000", projectStatus: "pending", pendingAllocation: true }),
      makeBatch({ id: "conflict-id", lineNo: 3, amountYuan: "500.0000", projectStatus: "pending" }),
      makeBatch({ id: "good", lineNo: 4, amountYuan: "200.0000", projectStatus: "company_daily" })
    ];

    const ok = planFundSourceAllocations({
      amountCents: "15000",
      sources,
      pendingAllocationSourceIds: ["conflict-id"],
      context: { accountKind: "public_cash", projectId: null }
    });
    expect(ok.allocations.map((a) => a.sourceBatchId)).toEqual(["good"]);

    expect(() =>
      planFundSourceAllocations({
        amountCents: "10000",
        sources,
        hasAmbiguousTransferHold: true,
        context: { accountKind: "public_cash", projectId: null }
      })
    ).toThrow(/待核对转款占用/);
  });

  it("supports 4-decimal yuan mode for outbound loans and floors sub-cent balances in cents mode", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "b1", lineNo: 1, amountYuan: "10.0050", projectStatus: "pending" }),
      makeBatch({ id: "b2", lineNo: 2, amountYuan: "20.0000", projectStatus: "company_daily" })
    ];

    const centsRes = planFundSourceAllocations({
      amountCents: "1500",
      sources,
      context: { accountKind: "public_cash", projectId: null }
    });
    expect(centsRes.allocations.map((a) => [a.sourceBatchId, a.amountCents, a.amountYuan])).toEqual([
      ["b1", "1000", "10.0000"],
      ["b2", "500", "5.0000"]
    ]);

    const yuanRes = planFundSourceAllocations({
      amountYuan: "10.0050",
      sources,
      context: { accountKind: "company", payerCompanyId: "co-a" }
    });
    expect(yuanRes.allocations.map((a) => [a.sourceBatchId, a.amountCents, a.amountYuan])).toEqual([
      ["b1", null, "10.0050"]
    ]);
  });

  it("plans sequential batch allocations without over-allocating shared batches", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "p1", lineNo: 1, amountYuan: "100.0000", projectStatus: "project", projectId: "proj-1" }),
      makeBatch({ id: "pool", lineNo: 2, amountYuan: "120.0000", projectStatus: "pending" }),
      makeBatch({ id: "p2", lineNo: 3, amountYuan: "200.0000", projectStatus: "project", projectId: "proj-2" })
    ];

    const batchRes = planFundSourceAllocationsBatch({
      accountKind: "public_cash",
      availableBalanceYuan: "420.0000",
      sources,
      items: [
        { itemKey: "claim-1", amountCents: "15000", projectId: "proj-1", originalDebtorCompanyId: "co-a" },
        { itemKey: "claim-2", amountCents: "15000", projectId: null, originalDebtorCompanyId: "co-a" }
      ]
    });

    expect(batchRes.totalAmountCents).toBe("30000");
    // claim-1: p1 (100) + pool (50)
    expect(batchRes.items[0]?.allocations.map((a) => [a.sourceBatchId, a.amountCents])).toEqual([
      ["p1", "10000"],
      ["pool", "5000"]
    ]);
    // claim-2: remaining pool (70) + p2 (80)
    expect(batchRes.items[1]?.allocations.map((a) => [a.sourceBatchId, a.amountCents])).toEqual([
      ["pool", "7000"],
      ["p2", "8000"]
    ]);
  });

  it("summarizes unified account pool correctly", () => {
    const sources: FundSourceBatchCandidate[] = [
      makeBatch({ id: "p1", lineNo: 1, amountYuan: "100.0000", projectStatus: "project", projectId: "proj-1" }),
      makeBatch({ id: "p2", lineNo: 2, amountYuan: "250.5000", projectStatus: "project", projectId: "proj-2" }),
      makeBatch({ id: "pending", lineNo: 3, amountYuan: "50.0000", projectStatus: "pending", pendingAllocation: true })
    ];

    const summary = summarizeFundAccountPool({
      sources,
      context: { accountKind: "public_cash", projectId: "proj-1" }
    });
    expect(summary.isCrossCompanyProxy).toBe(false);
    expect(summary.eligibleSources.map((s) => s.id)).toEqual(["p1", "p2"]);
    expect(summary.eligibleTotalYuan).toBe("350.5000");
    expect(summary.eligibleTotalCents).toBe("35050");
    expect(summary.hasCrossProjectSources).toBe(true);
    expect(summary.hasPendingConflictSources).toBe(true);

    expect(
      isFundSourceBatchEligibleForContext(sources[1]!, {
        accountKind: "company",
        payerCompanyId: "co-b",
        originalDebtorCompanyId: "co-a",
        projectId: "proj-1"
      })
    ).toBe(false);
  });
});
