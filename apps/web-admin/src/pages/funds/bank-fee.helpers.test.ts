import { describe, expect, it } from "vitest";
import type { BankFeeAccountOption } from "../../api/bank-fee.api";
import {
  bankFeeAllocationTierLabel,
  buildManualInputsFromPlan,
  computeStandaloneBankFeePreview,
  eligibleManualBankFeeSources,
  formatBankFeeSourceBatchLabel,
  resolveBankFeeOriginLink
} from "./bank-fee.helpers";

function sampleAccount(overrides: Partial<BankFeeAccountOption> = {}): BankFeeAccountOption {
  return {
    accountId: "acc-1",
    scopeKey: "company:co-1",
    companyEntityId: "co-1",
    companyName: "建工一公司",
    unifiedSocialCreditCode: null,
    currentRegistrationId: "reg-10",
    currentVersion: 10,
    anchorAsOfDate: "2026-12-07",
    currentBalanceKnown: true,
    currentBalanceYuan: "500.0000",
    availableBalanceYuan: "500.0000",
    hasPendingCorrection: false,
    hasAmbiguousTransferHold: false,
    governance: {
      allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
      canRegisterPostOpening: true,
      canRegisterHistorical: true,
      directConfirmForPostOpening: true,
      directConfirmForHistorical: true,
      requiresPasswordForHistorical: true
    },
    sources: [
      {
        id: "batch-proj",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "业主进度款",
        projectStatus: "project",
        projectId: "proj-1",
        projectName: "城东医院项目",
        availableYuan: "300.0000",
        pendingAllocation: false
      },
      {
        id: "batch-pending",
        lineNo: 2,
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectId: null,
        projectName: null,
        availableYuan: "150.0000",
        pendingAllocation: false
      },
      {
        id: "batch-daily",
        lineNo: 3,
        sourceStatus: "known",
        sourceName: "基本户日常结余",
        projectStatus: "company_daily",
        projectId: null,
        projectName: null,
        availableYuan: "50.0000",
        pendingAllocation: false
      }
    ],
    ...overrides
  };
}

describe("bank-fee.helpers", () => {
  it("computes auto priority deduction preview: company_daily -> pending -> project", () => {
    const { plan, error } = computeStandaloneBankFeePreview({
      account: sampleAccount(),
      amountYuan: "220.00",
      manualMode: false,
      manualInputs: {}
    });

    expect(error).toBe("");
    expect(plan).not.toBeNull();
    expect(plan?.mode).toBe("auto");
    expect(plan?.remainingAccountBalanceYuan).toBe("280.0000");
    expect(
      plan?.allocations.map((line) => ({
        id: line.sourceBatchId,
        tier: line.tier,
        amountYuan: line.amountYuan
      }))
    ).toEqual([
      { id: "batch-daily", tier: "company_daily", amountYuan: "50.0000" },
      { id: "batch-pending", tier: "pending", amountYuan: "150.0000" },
      { id: "batch-proj", tier: "project", amountYuan: "20.0000" }
    ]);

    expect(buildManualInputsFromPlan(plan!.allocations)).toEqual({
      "batch-daily": "50.00",
      "batch-pending": "150.00",
      "batch-proj": "20.00"
    });
  });

  it("validates manual adjustment inputs and reports sum mismatch clearly", () => {
    const ok = computeStandaloneBankFeePreview({
      account: sampleAccount(),
      amountYuan: "80.00",
      manualMode: true,
      manualInputs: { "batch-proj": "80.00" }
    });
    expect(ok.error).toBe("");
    expect(ok.plan?.mode).toBe("manual");
    expect(ok.plan?.allocations).toHaveLength(1);
    expect(ok.plan?.allocations[0]?.sourceBatchId).toBe("batch-proj");

    const mismatch = computeStandaloneBankFeePreview({
      account: sampleAccount(),
      amountYuan: "80.00",
      manualMode: true,
      manualInputs: { "batch-daily": "30.00" }
    });
    expect(mismatch.plan).toBeNull();
    expect(mismatch.error).toContain("严格等于银行手续费金额");
  });

  it("filters out pending-allocation and zero-balance batches from manual candidates", () => {
    const acc = sampleAccount({
      sources: [
        ...sampleAccount().sources,
        {
          id: "batch-locked",
          lineNo: 4,
          sourceStatus: "known",
          sourceName: "待核对占用",
          projectStatus: "company_daily",
          projectId: null,
          projectName: null,
          availableYuan: "100.0000",
          pendingAllocation: true
        },
        {
          id: "batch-zero",
          lineNo: 5,
          sourceStatus: "known",
          sourceName: "已用尽",
          projectStatus: "company_daily",
          projectId: null,
          projectName: null,
          availableYuan: "0.0000",
          pendingAllocation: false
        }
      ]
    });

    expect(eligibleManualBankFeeSources(acc).map((s) => s.id)).toEqual([
      "batch-proj",
      "batch-pending",
      "batch-daily"
    ]);
  });

  it("formats batch labels, tier labels, and attached origin links accurately", () => {
    expect(
      formatBankFeeSourceBatchLabel({
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectName: null
      })
    ).toBe("来源待核对 · 统筹待归属");
    expect(bankFeeAllocationTierLabel("company_daily")).toContain("公司日常");
    expect(
      resolveBankFeeOriginLink({
        entryMode: "standalone",
        sourceBusinessType: null,
        sourceBusinessId: null,
        sourceBusinessCodeSnapshot: null
      })
    ).toBeNull();
    expect(
      resolveBankFeeOriginLink({
        entryMode: "attached_to_payment",
        sourceBusinessType: "offline_paid_backfill",
        sourceBusinessId: "bf-src-1",
        sourceBusinessCodeSnapshot: "XXBL-20261214-001"
      })
    ).toEqual({
      path: "/线下已付补录/bf-src-1",
      label: "查看线下已付补录单（XXBL-20261214-001）"
    });
  });
});
