import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyBankFeeDeductionsToReconciledBatches,
  BANK_FEE_CATEGORIES,
  BANK_FEE_COST_ATTRIBUTION_LABEL,
  BANK_FEE_ENTRY_MODES,
  BANK_FEE_OPENING_TREATMENTS,
  BANK_FEE_SOURCE_BUSINESS_TYPES,
  BANK_FEE_STATUSES,
  BankFeeAllocationError,
  bankFeeCategoryLabel,
  bankFeeCentsToPlainYuan,
  bankFeeCentsToYuan4,
  bankFeeSourceBusinessTypeLabel,
  buildAttachedBankFeeEvidenceReference,
  parseBankFeeAmountYuanToCents,
  parseOptionalBankFeeAmountYuanToCents,
  planBankFeeSourceAllocations,
  type BankFeeSourceBatchInput
} from "./bank-fee";

function makeBatch(
  overrides: Partial<BankFeeSourceBatchInput> & { id: string; lineNo: number }
): BankFeeSourceBatchInput {
  return {
    sourceStatus: "known",
    sourceName: `来源-${overrides.id}`,
    projectStatus: "company_daily",
    projectId: null,
    amountYuan: "100.0000",
    ...overrides
  };
}

function to4dpUnits(yuan: string): bigint {
  const [whole, frac = ""] = yuan.split(".");
  return BigInt(whole) * 10_000n + BigInt(frac.padEnd(4, "0"));
}

describe("bank-fee shared domain metadata & money helpers", () => {
  it("exposes authoritative status, category, treatment, and business-type catalogs", () => {
    expect(BANK_FEE_STATUSES).toEqual([
      "pending_review",
      "returned",
      "confirmed",
      "reversed",
      "cancelled"
    ]);
    expect(BANK_FEE_ENTRY_MODES).toEqual(["attached_to_payment", "standalone"]);
    expect(BANK_FEE_OPENING_TREATMENTS).toEqual([
      "post_opening_deduct",
      "included_in_opening"
    ]);
    expect(BANK_FEE_CATEGORIES).toHaveLength(6);
    expect(BANK_FEE_SOURCE_BUSINESS_TYPES).toHaveLength(10);
    expect(BANK_FEE_COST_ATTRIBUTION_LABEL).toBe("公司日常 / 财务费用");
    expect(bankFeeCategoryLabel("account_management_fee")).toBe("账户管理月费");
    expect(bankFeeCategoryLabel("unknown_cat")).toBe("其他银行费用");
    expect(bankFeeSourceBusinessTypeLabel("unknown_type")).toBe("其他业务单据");
    expect(bankFeeSourceBusinessTypeLabel("offline_paid_backfill")).toBe(
      "线下已付补录"
    );
    expect(bankFeeSourceBusinessTypeLabel("outbound_loan_disbursement")).toBe(
      "对外出借放款"
    );
    expect(bankFeeSourceBusinessTypeLabel("outbound_loan_backfill")).toBe(
      "对外出借补录"
    );
    expect(buildAttachedBankFeeEvidenceReference("contract_payment_execution", "FK-001")).toBe(
      "随单合同实付手续费 · 关联单据 FK-001"
    );
    expect(buildAttachedBankFeeEvidenceReference("fund_account_transfer")).toBe(
      "随单账户资金转款手续费"
    );
  });

  it("parses and formats yuan/cents amounts accurately", () => {
    expect(parseBankFeeAmountYuanToCents("15")).toBe(1500n);
    expect(parseBankFeeAmountYuanToCents("15.2")).toBe(1520n);
    expect(parseBankFeeAmountYuanToCents("15.25")).toBe(1525n);
    expect(parseBankFeeAmountYuanToCents(" 0.01 ")).toBe(1n);
    expect(() => parseBankFeeAmountYuanToCents("0")).toThrow(BankFeeAllocationError);
    expect(() => parseBankFeeAmountYuanToCents("-1.00")).toThrow(BankFeeAllocationError);
    expect(() => parseBankFeeAmountYuanToCents("1.234")).toThrow(BankFeeAllocationError);
    expect(() => parseBankFeeAmountYuanToCents("")).toThrow(BankFeeAllocationError);

    expect(parseOptionalBankFeeAmountYuanToCents(undefined)).toBe(0n);
    expect(parseOptionalBankFeeAmountYuanToCents(null)).toBe(0n);
    expect(parseOptionalBankFeeAmountYuanToCents("  ")).toBe(0n);
    expect(parseOptionalBankFeeAmountYuanToCents("0")).toBe(0n);
    expect(parseOptionalBankFeeAmountYuanToCents("0.00")).toBe(0n);
    expect(parseOptionalBankFeeAmountYuanToCents("12.34")).toBe(1234n);
    expect(() => parseOptionalBankFeeAmountYuanToCents("1.234")).toThrow(
      BankFeeAllocationError
    );

    expect(bankFeeCentsToYuan4(1525n)).toBe("15.2500");
    expect(bankFeeCentsToYuan4("0")).toBe("0.0000");
    expect(bankFeeCentsToPlainYuan(1505n)).toBe("15.05");
  });
});

describe("planBankFeeSourceAllocations", () => {
  it("deducts standalone fees strictly in priority order: company_daily -> pending -> project (lineNo ASC)", () => {
    const sources: BankFeeSourceBatchInput[] = [
      makeBatch({
        id: "proj-1",
        lineNo: 1,
        projectStatus: "project",
        projectId: "p1",
        amountYuan: "100.0000"
      }),
      makeBatch({
        id: "pending-2",
        lineNo: 5,
        projectStatus: "pending",
        amountYuan: "20.0000"
      }),
      makeBatch({
        id: "daily-2",
        lineNo: 4,
        projectStatus: "company_daily",
        amountYuan: "10.0000"
      }),
      makeBatch({
        id: "pending-1",
        lineNo: 2,
        projectStatus: "pending",
        amountYuan: "15.0000"
      }),
      makeBatch({
        id: "daily-1",
        lineNo: 3,
        projectStatus: "company_daily",
        amountYuan: "5.0000"
      }),
      makeBatch({
        id: "proj-2",
        lineNo: 6,
        projectStatus: "project",
        projectId: "p2",
        amountYuan: "50.0000"
      })
    ];

    const plan = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 6000n,
      accountKind: "company",
      availableBalanceYuan: "200.0000",
      sources
    });

    expect(plan.mode).toBe("auto");
    expect(plan.feeCents).toBe("6000");
    expect(plan.feeYuan).toBe("60.0000");
    expect(plan.availableBalanceBeforeFeeYuan).toBe("200.0000");
    expect(plan.remainingAccountBalanceYuan).toBe("140.0000");
    expect(plan.allocations).toEqual([
      expect.objectContaining({
        sourceBatchId: "daily-1",
        amountYuan: "5.0000",
        tier: "company_daily",
        availableBeforeYuan: "5.0000",
        remainingAfterYuan: "0.0000"
      }),
      expect.objectContaining({
        sourceBatchId: "daily-2",
        amountYuan: "10.0000",
        tier: "company_daily",
        availableBeforeYuan: "10.0000",
        remainingAfterYuan: "0.0000"
      }),
      expect.objectContaining({
        sourceBatchId: "pending-1",
        amountYuan: "15.0000",
        tier: "pending",
        availableBeforeYuan: "15.0000",
        remainingAfterYuan: "0.0000"
      }),
      expect.objectContaining({
        sourceBatchId: "pending-2",
        amountYuan: "20.0000",
        tier: "pending",
        availableBeforeYuan: "20.0000",
        remainingAfterYuan: "0.0000"
      }),
      expect.objectContaining({
        sourceBatchId: "proj-1",
        amountYuan: "10.0000",
        tier: "project",
        availableBeforeYuan: "100.0000",
        remainingAfterYuan: "90.0000"
      })
    ]);
  });

  it("ignores preferredSourceBatchIds in standalone mode", () => {
    const plan = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 1000n,
      availableBalanceYuan: "100.0000",
      preferredSourceBatchIds: ["proj-2"],
      sources: [
        makeBatch({
          id: "proj-1",
          lineNo: 1,
          projectStatus: "project",
          projectId: "p1",
          amountYuan: "50.0000"
        }),
        makeBatch({
          id: "proj-2",
          lineNo: 2,
          projectStatus: "project",
          projectId: "p2",
          amountYuan: "50.0000"
        })
      ]
    });

    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]?.sourceBatchId).toBe("proj-1");
    expect(plan.allocations[0]?.tier).toBe("project");
  });

  it("for attached_to_payment, prioritizes primary payment source batches before other project batches (after company_daily and pending)", () => {
    const sources: BankFeeSourceBatchInput[] = [
      makeBatch({
        id: "daily-1",
        lineNo: 1,
        projectStatus: "company_daily",
        amountYuan: "2.0000"
      }),
      makeBatch({
        id: "pending-1",
        lineNo: 2,
        projectStatus: "pending",
        amountYuan: "3.0000"
      }),
      makeBatch({
        id: "proj-other",
        lineNo: 3,
        projectStatus: "project",
        projectId: "p1",
        amountYuan: "100.0000"
      }),
      makeBatch({
        id: "proj-used-a",
        lineNo: 4,
        projectStatus: "project",
        projectId: "p2",
        amountYuan: "200.0000"
      }),
      makeBatch({
        id: "proj-used-b",
        lineNo: 5,
        projectStatus: "project",
        projectId: "p3",
        amountYuan: "50.0000"
      })
    ];

    const plan = planBankFeeSourceAllocations({
      entryMode: "attached_to_payment",
      feeCents: 4000n,
      availableBalanceYuan: "355.0000",
      primaryPaymentAllocations: [
        { sourceBatchId: "proj-used-a", amountCents: 18000n },
        { sourceBatchId: "proj-used-b", amountYuan: "40.0000" }
      ],
      sources
    });

    expect(plan.availableBalanceBeforeFeeYuan).toBe("135.0000");
    expect(plan.remainingAccountBalanceYuan).toBe("95.0000");
    expect(plan.allocations.map((a) => [a.sourceBatchId, a.amountYuan, a.tier])).toEqual([
      ["daily-1", "2.0000", "company_daily"],
      ["pending-1", "3.0000", "pending"],
      ["proj-used-a", "20.0000", "attached_payment_source"],
      ["proj-used-b", "10.0000", "attached_payment_source"],
      ["proj-other", "5.0000", "project"]
    ]);
  });

  it("supports preferredSourceBatchIds when primary payment was already subtracted from sources", () => {
    const plan = planBankFeeSourceAllocations({
      entryMode: "attached_to_payment",
      feeCents: 1200n,
      availableBalanceYuan: "120.0000",
      preferredSourceBatchIds: ["proj-used"],
      sources: [
        makeBatch({
          id: "proj-other",
          lineNo: 1,
          projectStatus: "project",
          projectId: "p1",
          amountYuan: "100.0000"
        }),
        makeBatch({
          id: "proj-used",
          lineNo: 2,
          projectStatus: "project",
          projectId: "p2",
          amountYuan: "20.0000"
        })
      ]
    });

    expect(plan.allocations.map((a) => [a.sourceBatchId, a.amountYuan, a.tier])).toEqual([
      ["proj-used", "12.0000", "attached_payment_source"]
    ]);
  });

  it("does not double-visit a preferred batch that was already in company_daily or pending", () => {
    const plan = planBankFeeSourceAllocations({
      entryMode: "attached_to_payment",
      feeCents: 1500n,
      availableBalanceYuan: "30.0000",
      preferredSourceBatchIds: ["pending-2"],
      sources: [
        makeBatch({
          id: "pending-1",
          lineNo: 1,
          projectStatus: "pending",
          amountYuan: "10.0000"
        }),
        makeBatch({
          id: "pending-2",
          lineNo: 2,
          projectStatus: "pending",
          amountYuan: "20.0000"
        })
      ]
    });

    expect(plan.allocations.map((a) => [a.sourceBatchId, a.amountYuan, a.tier])).toEqual([
      ["pending-1", "10.0000", "pending"],
      ["pending-2", "5.0000", "pending"]
    ]);
  });

  it("handles 4-decimal fractional source batches cleanly without rounding drift", () => {
    const plan = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 1500n,
      availableBalanceYuan: "30.0050",
      sources: [
        makeBatch({
          id: "daily-frac",
          lineNo: 1,
          projectStatus: "company_daily",
          amountYuan: "10.0050"
        }),
        makeBatch({
          id: "pending-whole",
          lineNo: 2,
          projectStatus: "pending",
          amountYuan: "20.0000"
        })
      ]
    });

    expect(plan.allocations.map((a) => [a.sourceBatchId, a.amountYuan])).toEqual([
      ["daily-frac", "10.0050"],
      ["pending-whole", "4.9950"]
    ]);
    expect(plan.remainingAccountBalanceYuan).toBe("15.0050");
  });

  it("skips pendingAllocation batches (via flag, list, or null amountYuan) and zero-balance batches", () => {
    const plan = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 1000n,
      availableBalanceYuan: "60.0000",
      pendingAllocationSourceIds: ["daily-pending-id"],
      sources: [
        makeBatch({
          id: "daily-zero",
          lineNo: 1,
          projectStatus: "company_daily",
          amountYuan: "0.0000"
        }),
        makeBatch({
          id: "daily-flag",
          lineNo: 2,
          projectStatus: "company_daily",
          amountYuan: "50.0000",
          pendingAllocation: true
        }),
        makeBatch({
          id: "daily-pending-id",
          lineNo: 3,
          projectStatus: "company_daily",
          amountYuan: "50.0000"
        }),
        makeBatch({
          id: "daily-null",
          lineNo: 4,
          projectStatus: "company_daily",
          amountYuan: null
        }),
        makeBatch({
          id: "pending-ok",
          lineNo: 5,
          projectStatus: "pending",
          amountYuan: "10.0000"
        })
      ]
    });

    expect(plan.allocations.map((a) => [a.sourceBatchId, a.amountYuan])).toEqual([
      ["pending-ok", "10.0000"]
    ]);
  });

  it("validates manual allocations strictly (exact sum, bounds, uniqueness, no pending conflicts)", () => {
    const sources: BankFeeSourceBatchInput[] = [
      makeBatch({
        id: "b1",
        lineNo: 2,
        projectStatus: "company_daily",
        amountYuan: "10.0050"
      }),
      makeBatch({
        id: "b2",
        lineNo: 1,
        projectStatus: "project",
        projectId: "p1",
        amountYuan: "50.0000"
      }),
      makeBatch({
        id: "b3-pending",
        lineNo: 3,
        projectStatus: "pending",
        amountYuan: "30.0000",
        pendingAllocation: true
      })
    ];

    const manualOk = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: 2000n,
      availableBalanceYuan: "60.0050",
      sources,
      manualAllocations: [
        { sourceBatchId: "b1", amountYuan: "10.0050" },
        { sourceBatchId: "b2", amountYuan: "9.9950" }
      ]
    });
    expect(manualOk.mode).toBe("manual");
    expect(manualOk.allocations.map((a) => [a.sourceBatchId, a.amountYuan, a.tier])).toEqual([
      ["b2", "9.9950", "manual"],
      ["b1", "10.0050", "manual"]
    ]);

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: []
      })
    ).toThrow(BankFeeAllocationError);

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [
          { sourceBatchId: "b2", amountYuan: "10.0000" },
          { sourceBatchId: "b2", amountYuan: "10.0000" }
        ]
      })
    ).toThrow("不能重复选择");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [{ sourceBatchId: "b2", amountYuan: "19.0000" }]
      })
    ).toThrow("合计必须严格等于");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [{ sourceBatchId: "b1", amountYuan: "20.0000" }]
      })
    ).toThrow("可用余额不足");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [{ sourceBatchId: "b3-pending", amountYuan: "20.0000" }]
      })
    ).toThrow("待核对实付占用");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [{ sourceBatchId: "missing", amountYuan: "20.0000" }]
      })
    ).toThrow("不存在");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 2000n,
        availableBalanceYuan: "60.0050",
        sources,
        manualAllocations: [
          { sourceBatchId: "b2", amountYuan: "20.0000", amountCents: "1900" }
        ]
      })
    ).toThrow("不一致");

    const manualCents = planBankFeeSourceAllocations({
      entryMode: "standalone",
      feeCents: "2000",
      availableBalanceYuan: "60.0050",
      sources,
      manualAllocations: [
        { sourceBatchId: "b2", amountCents: 2000n, amountYuan: "20.0000" }
      ]
    });
    expect(manualCents.allocations[0]?.amountYuan).toBe("20.0000");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 0n,
        availableBalanceYuan: "60.0050",
        sources
      })
    ).toThrow("必须大于 0");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        availableBalanceYuan: "60.0050",
        sources: [
          makeBatch({ id: "dup", lineNo: 1 }),
          makeBatch({ id: "dup", lineNo: 2 })
        ]
      })
    ).toThrow("重复编号");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        availableBalanceYuan: "60.0050",
        sources: [
          makeBatch({ id: "bad-status", lineNo: 1, projectStatus: "invalid_status" })
        ]
      })
    ).toThrow("归属状态无效");
  });

  it("enforces hard guards: public_cash, unknown balance, ambiguous hold, insufficient balance, and pending lock deficit", () => {
    const sources = [
      makeBatch({ id: "b1", lineNo: 1, projectStatus: "company_daily", amountYuan: "50.0000" })
    ];

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        accountKind: "public_cash",
        availableBalanceYuan: "50.0000",
        sources
      })
    ).toThrow("公共现金账户不支持");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        availableBalanceYuan: null,
        sources
      })
    ).toThrow("未知");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        availableBalanceYuan: "50.0000",
        hasAmbiguousTransferHold: true,
        sources
      })
    ).toThrow("待核对转款占用");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "attached_to_payment",
        feeCents: 500n,
        availableBalanceYuan: "50.0000",
        primaryPaymentAllocations: [{ sourceBatchId: "b1", amountYuan: "48.0000" }],
        sources
      })
    ).toThrow("扣减本次出款后，账户剩余可用余额不足以支付银行手续费");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 100n,
        availableBalanceYuan: "50.0000",
        primaryPaymentAllocations: [{ sourceBatchId: "b1", amountYuan: "10.0000" }],
        sources
      })
    ).toThrow("独立登记银行扣费不能包含原出款分摊");

    expect(() =>
      planBankFeeSourceAllocations({
        entryMode: "standalone",
        feeCents: 3000n,
        availableBalanceYuan: "40.0000",
        sources: [
          makeBatch({
            id: "b-ok",
            lineNo: 1,
            projectStatus: "company_daily",
            amountYuan: "20.0000"
          }),
          makeBatch({
            id: "b-locked",
            lineNo: 2,
            projectStatus: "pending",
            amountYuan: "50.0000",
            pendingAllocation: true
          })
        ]
      })
    ).toThrow("可能存在待核对实付占用");
  });

  it("clones reconciled batches and verifies exact conservation via applyBankFeeDeductionsToReconciledBatches", () => {
    const result = applyBankFeeDeductionsToReconciledBatches({
      reconciledBalanceYuan: "100.0050",
      reconciledSources: [
        {
          id: "s1",
          lineNo: 1,
          amountYuan: "10.0050",
          sourceStatus: "known",
          sourceName: "基本户",
          projectStatus: "company_daily",
          projectId: null
        },
        {
          id: "s2",
          lineNo: 2,
          amountYuan: "90.0000",
          sourceStatus: "pending",
          sourceName: null,
          projectStatus: "pending",
          projectId: null
        }
      ],
      allocations: [
        { sourceBatchId: "s1", amountYuan: "10.0050" },
        { sourceBatchId: "s2", amountYuan: "4.9950" }
      ],
      expectedFeeYuan: "15.0000"
    });

    expect(result.nextBalanceYuan).toBe("85.0050");
    expect(result.clonedSources).toEqual([
      expect.objectContaining({
        previousSourceBatchId: "s1",
        lineNo: 1,
        amountYuan: "0.0000"
      }),
      expect.objectContaining({
        previousSourceBatchId: "s2",
        lineNo: 2,
        amountYuan: "85.0050"
      })
    ]);

    expect(() =>
      applyBankFeeDeductionsToReconciledBatches({
        reconciledBalanceYuan: "100.0000",
        reconciledSources: [
          {
            id: "s1",
            lineNo: 1,
            amountYuan: "90.0000",
            sourceStatus: "known",
            sourceName: "基本户",
            projectStatus: "company_daily",
            projectId: null
          }
        ],
        allocations: [{ sourceBatchId: "s1", amountYuan: "15.0000" }],
        expectedFeeYuan: "15.0000"
      })
    ).toThrow("不守恒");
  });

  it("satisfies priority monotonicity and exact conservation under randomized source distributions", () => {
    const batchArb = fc.record({
      projectStatus: fc.constantFrom("company_daily", "pending", "project"),
      units: fc.integer({ min: 0, max: 200_000 })
    });

    fc.assert(
      fc.property(
        fc.array(batchArb, { minLength: 1, maxLength: 12 }),
        fc.constantFrom("standalone" as const, "attached_to_payment" as const),
        fc.integer({ min: 1, max: 5000 }),
        (rawBatches, entryMode, rawFeeCents) => {
          const sources: BankFeeSourceBatchInput[] = rawBatches.map((b, idx) => ({
            id: `batch-${idx}`,
            lineNo: idx + 1,
            amountYuan: `${Math.floor(b.units / 10_000)}.${String(b.units % 10_000).padStart(4, "0")}`,
            sourceStatus: b.projectStatus === "pending" ? "pending" : "known",
            sourceName: b.projectStatus === "pending" ? null : `来源${idx}`,
            projectStatus: b.projectStatus,
            projectId: b.projectStatus === "project" ? `proj-${idx}` : null
          }));
          const totalUnits = rawBatches.reduce((sum, b) => sum + BigInt(b.units), 0n);
          const feeCents = BigInt(rawFeeCents);
          const feeUnits = feeCents * 100n;
          const totalYuan = `${totalUnits / 10_000n}.${(totalUnits % 10_000n).toString().padStart(4, "0")}`;

          if (totalUnits < feeUnits) {
            expect(() =>
              planBankFeeSourceAllocations({
                entryMode,
                feeCents,
                availableBalanceYuan: totalYuan,
                sources
              })
            ).toThrow(BankFeeAllocationError);
            return;
          }

          const preferredIds =
            entryMode === "attached_to_payment"
              ? sources
                  .filter((s, idx) => s.projectStatus === "project" && idx % 2 === 1)
                  .map((s) => s.id)
              : [];

          const plan = planBankFeeSourceAllocations({
            entryMode,
            feeCents,
            availableBalanceYuan: totalYuan,
            preferredSourceBatchIds: preferredIds,
            sources
          });

          const allocatedSum = plan.allocations.reduce(
            (sum, a) => sum + to4dpUnits(a.amountYuan),
            0n
          );
          expect(allocatedSum).toBe(feeUnits);

          const tierRank = {
            company_daily: 1,
            pending: 2,
            attached_payment_source: 3,
            project: 4,
            manual: 5
          };
          for (let i = 1; i < plan.allocations.length; i += 1) {
            expect(tierRank[plan.allocations[i]!.tier]).toBeGreaterThanOrEqual(
              tierRank[plan.allocations[i - 1]!.tier]
            );
          }

          const usedPendingOrLater = plan.allocations.some((a) => a.tier !== "company_daily");
          if (usedPendingOrLater) {
            const dailyAllocatedIds = new Set(
              plan.allocations.filter((a) => a.tier === "company_daily").map((a) => a.sourceBatchId)
            );
            for (const s of sources) {
              if (s.projectStatus === "company_daily" && to4dpUnits(s.amountYuan!) > 0n) {
                expect(dailyAllocatedIds.has(s.id)).toBe(true);
                const alloc = plan.allocations.find((a) => a.sourceBatchId === s.id)!;
                expect(alloc.remainingAfterYuan).toBe("0.0000");
              }
            }
          }
        }
      ),
      { numRuns: 150 }
    );
  });
});
