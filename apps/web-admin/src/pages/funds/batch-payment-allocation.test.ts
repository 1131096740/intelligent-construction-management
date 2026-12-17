import { describe, expect, it } from "vitest";
import type { FundAccount } from "../../api/fund-account.api";
import {
  buildBatchPaymentItemsPayload,
  computeAutoBatchAllocations,
  fillClaimRemainingFromSource,
  validateBatchAllocations,
  yuanDecimalToCents,
  type BatchAllocationClaimInput
} from "./batch-payment-allocation";

function makeAccount(overrides: Partial<FundAccount> = {}): FundAccount {
  return {
    scopeKey: "company:co-1",
    name: "测试公司基本户",
    kind: "company",
    active: true,
    companyEntityId: "co-1",
    balanceYuan: "5000.0000",
    currentRegistrationId: "reg-1",
    asOfDate: "2026-12-10",
    custodianLabel: "出纳",
    sources: [
      {
        id: "src-pending",
        amountYuan: "1000.0000",
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectId: null
      },
      {
        id: "src-proj-a",
        amountYuan: "600.0000",
        sourceStatus: "known",
        sourceName: "项目A专款",
        projectStatus: "project",
        projectId: "proj-a"
      },
      {
        id: "src-daily",
        amountYuan: "500.0000",
        sourceStatus: "known",
        sourceName: "公司日常储备",
        projectStatus: "company_daily",
        projectId: null
      }
    ],
    projectBalances: [],
    history: [],
    canRegisterBalance: false,
    canRegisterOpening: false,
    canRequestCorrection: false,
    canReview: false,
    ...overrides
  };
}

const projectClaimA: BatchAllocationClaimInput = {
  id: "claim-a",
  code: "BX-001",
  projectId: "proj-a",
  originalDebtorCompanyId: "co-1",
  remainingPayableCents: "50000"
};

const dailyClaimB: BatchAllocationClaimInput = {
  id: "claim-b",
  code: "BX-002",
  projectId: null,
  originalDebtorCompanyId: "co-1",
  remainingPayableCents: "40000"
};

describe("batch-payment-allocation", () => {
  it("parses yuan decimal strings with 2 or 4 decimals into exact bigint cents", () => {
    expect(yuanDecimalToCents("4132.7800")).toBe(413278n);
    expect(yuanDecimalToCents("500.5")).toBe(50050n);
    expect(yuanDecimalToCents("0.0000")).toBe(0n);
    expect(yuanDecimalToCents(null)).toBe(0n);
  });

  it("allocates project-exclusive sources before shared pools and returns simple auto-balanced state", () => {
    const account = makeAccount();
    const result = computeAutoBatchAllocations({
      claims: [dailyClaimB, projectClaimA],
      account,
      openingTreatment: "not_included"
    });

    expect(result.isSimpleAutoBalanced).toBe(true);
    expect(result.totalDeficitCents).toBe("0");
    // projectClaimA uses its own project source src-proj-a first (50000), leaving 10000 in src-proj-a
    expect(result.sourceAllocationsByClaim["claim-a"]).toEqual({
      "src-proj-a": "50000"
    });
    expect(result.remainingPoolBySourceId["src-proj-a"]).toBe("10000");
    // dailyClaimB follows Phase 2 priority: pending pool before company_daily
    expect(result.sourceAllocationsByClaim["claim-b"]).toEqual({
      "src-pending": "40000"
    });
    expect(result.remainingPoolBySourceId["src-pending"]).toBe("60000");
    expect(result.remainingPoolBySourceId["src-daily"]).toBe("50000");
  });

  it("deducts shared pool across multiple claims and flags multi-source split when needed", () => {
    const account = makeAccount({
      sources: [
        {
          id: "src-proj-a",
          amountYuan: "300.0000",
          sourceStatus: "known",
          sourceName: "项目A专款",
          projectStatus: "project",
          projectId: "proj-a"
        },
        {
          id: "src-pending",
          amountYuan: "700.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });
    const claimA: BatchAllocationClaimInput = {
      ...projectClaimA,
      remainingPayableCents: "50000"
    };
    const claimB: BatchAllocationClaimInput = {
      ...dailyClaimB,
      remainingPayableCents: "60000"
    };

    const result = computeAutoBatchAllocations({
      claims: [claimA, claimB],
      account,
      openingTreatment: "not_included"
    });

    // claimA takes 30000 from src-proj-a + 20000 from src-pending; claimB needs 60000 but only 50000 left in src-pending
    expect(result.sourceAllocationsByClaim["claim-a"]).toEqual({
      "src-proj-a": "30000",
      "src-pending": "20000"
    });
    expect(result.sourceAllocationsByClaim["claim-b"]).toEqual({
      "src-pending": "50000"
    });
    expect(result.claimDeficits["claim-a"]).toBe("0");
    expect(result.claimDeficits["claim-b"]).toBe("10000");
    expect(result.totalDeficitCents).toBe("10000");
    expect(result.isSimpleAutoBalanced).toBe(false);
    expect(result.remainingPoolBySourceId["src-pending"]).toBe("0");
  });

  it("populates public_cash costAllocations only for project claims and omits for company-daily claims", () => {
    const cashAccount = makeAccount({
      scopeKey: "public_cash",
      name: "公共现金",
      kind: "public_cash",
      companyEntityId: null,
      sources: [
        {
          id: "cash-pool",
          amountYuan: "2000.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });

    const projectClaimWithOptions: BatchAllocationClaimInput = {
      ...projectClaimA,
      remainingPayableCents: "50000",
      cashCostAllocationOptions: [
        { costImpactId: "imp-1", lineNumber: "1", description: "材料费", availableAmountCents: "30000" },
        { costImpactId: "imp-2", lineNumber: "2", description: "运费", availableAmountCents: "40000" }
      ]
    };
    const dailyClaimWithNoise: BatchAllocationClaimInput = {
      ...dailyClaimB,
      remainingPayableCents: "40000",
      cashCostAllocationOptions: [
        { costImpactId: "imp-ignored", lineNumber: "1", description: "不应传入", availableAmountCents: "40000" }
      ]
    };

    const auto = computeAutoBatchAllocations({
      claims: [projectClaimWithOptions, dailyClaimWithNoise],
      account: cashAccount,
      openingTreatment: "not_included"
    });

    expect(auto.costAllocationsByClaim["claim-a"]).toEqual({
      "imp-1": "30000",
      "imp-2": "20000"
    });
    expect(auto.costAllocationsByClaim["claim-b"]).toEqual({});

    const payload = buildBatchPaymentItemsPayload({
      claims: [projectClaimWithOptions, dailyClaimWithNoise],
      accountKind: "public_cash",
      openingTreatment: "not_included",
      sourceAllocationsByClaim: auto.sourceAllocationsByClaim,
      costAllocationsByClaim: auto.costAllocationsByClaim
    });
    expect(payload[0]?.costAllocations).toEqual([
      { costImpactId: "imp-1", amountCents: "30000" },
      { costImpactId: "imp-2", amountCents: "20000" }
    ]);
    expect(payload[1]?.costAllocations).toBeUndefined();

    const invalidDailyCost = validateBatchAllocations({
      claims: [projectClaimWithOptions, dailyClaimWithNoise],
      account: cashAccount,
      openingTreatment: "not_included",
      sourceAllocationsByClaim: auto.sourceAllocationsByClaim,
      costAllocationsByClaim: {
        ...auto.costAllocationsByClaim,
        "claim-b": { "imp-ignored": "10000" }
      }
    });
    expect(invalidDailyCost.valid).toBe(false);
    expect(invalidDailyCost.errors.some((msg) => msg.includes("公司日常报销单"))).toBe(true);
  });

  it("skips source & cost allocations completely when openingTreatment is included_in_opening", () => {
    const cashAccount = makeAccount({
      scopeKey: "public_cash",
      kind: "public_cash",
      companyEntityId: null
    });
    const projectClaimWithOptions: BatchAllocationClaimInput = {
      ...projectClaimA,
      cashCostAllocationOptions: [
        { costImpactId: "imp-1", description: "材料费", availableAmountCents: "50000" }
      ]
    };

    const auto = computeAutoBatchAllocations({
      claims: [projectClaimWithOptions, dailyClaimB],
      account: cashAccount,
      openingTreatment: "included_in_opening"
    });
    expect(auto.sourceAllocationsByClaim["claim-a"]).toEqual({});
    expect(auto.costAllocationsByClaim["claim-a"]).toEqual({});
    expect(auto.isSimpleAutoBalanced).toBe(true);

    const payload = buildBatchPaymentItemsPayload({
      claims: [projectClaimWithOptions, dailyClaimB],
      accountKind: "public_cash",
      openingTreatment: "included_in_opening",
      sourceAllocationsByClaim: auto.sourceAllocationsByClaim,
      costAllocationsByClaim: auto.costAllocationsByClaim
    });
    expect(payload).toEqual([
      {
        expenseClaimId: "claim-a",
        amountCents: "50000",
        expectedRemainingCents: "50000",
        sourceAllocations: []
      },
      {
        expenseClaimId: "claim-b",
        amountCents: "40000",
        expectedRemainingCents: "40000",
        sourceAllocations: []
      }
    ]);

    const invalidOpening = validateBatchAllocations({
      claims: [projectClaimWithOptions, dailyClaimB],
      account: cashAccount,
      openingTreatment: "included_in_opening",
      sourceAllocationsByClaim: { "claim-a": { "src-pending": "100" } }
    });
    expect(invalidOpening.valid).toBe(false);
  });

  it("computes cross-claim shared pool fill and detects cross-claim over-allocation", () => {
    const account = makeAccount({
      sources: [
        {
          id: "src-pending",
          amountYuan: "800.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ]
    });
    const filled = fillClaimRemainingFromSource({
      claimTargetCents: 50000n,
      currentClaimAllocations: {},
      sourceId: "src-pending",
      totalSourcePoolCents: 80000n,
      otherClaimsUsedCents: 45000n
    });
    expect(filled).toBe("35000");

    const validation = validateBatchAllocations({
      claims: [projectClaimA, dailyClaimB],
      account,
      openingTreatment: "not_included",
      sourceAllocationsByClaim: {
        "claim-a": { "src-pending": "50000" },
        "claim-b": { "src-pending": "40000" }
      }
    });
    expect(validation.valid).toBe(false);
    expect(validation.sourcePoolUsage["src-pending"]?.overAllocated).toBe(true);
    expect(validation.errors.some((msg) => msg.includes("跨单合计使用金额超过可用余额"))).toBe(true);
  });
});
