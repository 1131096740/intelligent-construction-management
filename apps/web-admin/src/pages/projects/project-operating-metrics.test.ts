import { describe, expect, it } from "vitest";
import type { ProjectOperatingOverviewReadModel } from "../../api/core-flow-read.api";
import {
  buildBusinessItems,
  buildCashItems,
  buildCashWaterfall,
  buildCockpitHeroKpis,
  buildEvidenceItems,
  buildExecutiveSummaryItems,
  buildOperatingProjectionExportOptions,
  buildProfitAndLossItems,
  buildReceivablePayableItems,
  buildSubjectFundsItems,
  buildSummaryItems,
  computeCashCeilingLockedBreakdown,
  filterOperatingMetricItems,
  glossaryTermForOperatingLabel,
  isCollapsibleZeroOperatingMetricItem,
  isHistoricalPaidSuspectIncomplete,
  isProfitIncomplete,
  isSelfOperatedOverview,
  isZeroOperatingMetricValue,
  parseYuanToCents,
  upstreamFundStatusLabel
} from "./project-operating-metrics";

describe("project-operating-metrics pure calculations", () => {
  it.each([
    {
      currentYuan: "40.0000",
      label: "当前经营盈亏（已知数，资料待补充）",
      value: "¥40.00（已知数，不作为最终利润）"
    },
    {
      currentYuan: null,
      label: "当前经营盈亏",
      value: "暂不可确认（资料待核对）"
    }
  ])(
    "shows V2 current profit only when the amount is known and never marks incomplete data as final profit ($currentYuan)",
    ({ currentYuan, label, value }) => {
      const v2Overview = {
        operatingProjection: {
          integrity: { moneyComplete: false },
          profitAndLoss: {
            currentOperatingProfitCents: null,
            currentOperatingProfitYuan: currentYuan,
            finalConfirmedProfitCents: null,
            finalConfirmable: false
          }
        }
      };

      expect(isProfitIncomplete(v2Overview)).toBe(true);
      const items = buildProfitAndLossItems(v2Overview);
      expect(items).toContainEqual({ label, value });
      expect(items).toContainEqual({
        label: "最终确认盈亏",
        value: "暂不可确认（资料待补充）"
      });
    }
  );

  it("shows final confirmed profit when data is complete and finalConfirmable is true", () => {
    const completeOverview = {
      operatingProjection: {
        integrity: { moneyComplete: true },
        profitAndLoss: {
          currentOperatingProfitCents: "150000",
          estimatedClearingExpenseCents: "0",
          currentEstimatedProfitCents: "150000",
          finalConfirmedProfitCents: "150000",
          finalConfirmable: true
        },
        distribution: {
          currentDistributableProfitCents: "120000"
        }
      }
    };

    expect(isProfitIncomplete(completeOverview)).toBe(false);
    const items = buildProfitAndLossItems(completeOverview);
    expect(items).toContainEqual({ label: "当前经营盈亏", value: "¥1,500.00" });
    expect(items).toContainEqual({ label: "最终确认盈亏", value: "¥1,500.00" });
    expect(items).toContainEqual({ label: "当前可分配利润", value: "¥1,200.00" });
  });

  it("keeps construction-enterprise paid and project external paid as a non-additive pair and includes conditional upward contracts", () => {
    const overview = {
      business: {
        effectiveContractAmountYuan: "500000.00",
        knownEffectiveContractAmountYuan: "500000.00",
        unknownContractCount: 0,
        effectiveContractAmountCents: "50000000",
        upwardContractAmountYuan: "800000.00",
        upwardKnownContractAmountYuan: "800000.00",
        upwardUnknownContractCount: 0,
        effectiveSettlementAmountCents: "20000000",
        payableSettlementAmountCents: "18000000",
        operatingIncomeYuan: "200000.00",
        operatingIncomeCents: "20000000",
        nonOperatingIncomeYuan: "5000.00",
        projectExternalPaidCents: "12000000",
        operatingCostYuan: "100000.00",
        operatingCostCents: "10000000",
        grossProfitYuan: "100000.00",
        grossProfitCents: "10000000"
      },
      constructionEnterprisePaid: {
        paidCents: "8000000",
        overpaidCents: "0"
      },
      upstreamFunds: {
        ownerPaymentCents: "15000000",
        affiliateDeductionCents: "1000000",
        unreconciledReceiptDifferenceCents: "0"
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const items = buildBusinessItems(overview);
    expect(items).toContainEqual({
      label: "对上合同额（内部往来，不并入下游合同额）",
      value: "¥800,000.00"
    });
    expect(items).toContainEqual({
      label: "施工企业已付金额（与项目对外支付不可相加）",
      value: "¥80,000.00"
    });
    expect(items).toContainEqual({
      label: "项目对外支付（施工企业直接付下游 + 我方付下游）",
      value: "¥120,000.00"
    });
    expect(items).toContainEqual({
      label: "营业外收入（其他收入）",
      value: "¥5,000.00"
    });
  });

  it("includes confirmed cost by bearing company, unattributed cost, and public cash cost", () => {
    const overview = {
      operatingProjection: {
        operating: {
          confirmedIncomeCents: "100000",
          nonOperatingIncomeCents: "2000",
          confirmedCostCents: "60000",
          receivableCents: "40000",
          payableCents: "10000",
          internalReceivableCents: "0"
        },
        relationshipTotals: [
          { relationship: "inside", label: "表内", confirmedCostCents: "50000" }
        ],
        costAttribution: {
          byBearingCompany: [{ name: "甲公司", costCents: "35000" }],
          unattributedCostCents: "15000",
          publicCashCostCents: "20000"
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const items = buildReceivablePayableItems(overview);
    expect(items).toContainEqual({ label: "甲公司确认成本", value: "¥350.00" });
    expect(items).toContainEqual({ label: "待归属成本（承担公司未明）", value: "¥150.00" });
    expect(items).toContainEqual({ label: "公共现金支付成本", value: "¥200.00" });
    expect(items).toContainEqual({ label: "营业外收入（其他收入）", value: "¥20.00" });
  });

  it("builds cash waterfall percentages summing to 100%", () => {
    const overview = {
      cash: {
        actualPaidCents: "50000",
        availableFundsCents: "30000",
        actualReceiptsCents: "100000"
      },
      operatingProjection: {
        restrictions: {
          necessaryExpenseReserveCents: "10000",
          projectDisputedFundsCents: "5000",
          estimatedClearingExpenseCents: "5000"
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const waterfall = buildCashWaterfall(overview);
    expect(waterfall.total).toBe(100000);
    expect(waterfall.paidPct).toBe(50);
    expect(waterfall.lockedPct).toBe(20);
    expect(waterfall.freePct).toBe(30);
    expect(waterfall.paidPct + waterfall.lockedPct + waterfall.freePct).toBe(100);
  });

  it("includes all 8 cash-ceiling locked deductions in buildCashWaterfall and buildCockpitHeroKpis", () => {
    const overview = {
      cash: {
        actualPaidCents: "20000",
        availableFundsCents: "10000",
        actualReceiptsCents: "100000"
      },
      business: {
        grossProfitCents: "50000",
        operatingIncomeCents: "100000",
        operatingCostCents: "50000"
      },
      operatingProjection: {
        operating: {
          payableCents: "15000",
          nonOperatingIncomeCents: "0"
        },
        actualFunds: {
          companyAdvanceForProjectCents: "10000"
        },
        restrictions: {
          necessaryExpenseReserveCents: "10000",
          projectDisputedFundsCents: "5000",
          estimatedClearingExpenseCents: "5000",
          constructionEnterpriseFrozenFundsCents: "12000",
          openUncoveredReconciliationCents: "8000",
          temporaryProfitDistributionCents: "5000"
        },
        distribution: {
          currentDistributableProfitCents: "10000"
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    // Locked = 10000 + 5000 + 5000 + 12000 + 8000 + 10000 + 15000 + 5000 = 70000 (¥700.00)
    const waterfall = buildCashWaterfall(overview);
    expect(waterfall.lockedLabel).toBe("¥700.00");
    expect(waterfall.lockedTitle).toBe("下游应付及预留锁定");
    expect(waterfall.lockedBreakdownText).toBe("含应付 ¥150.00 · 预留与争议 ¥550.00");
    expect(waterfall.total).toBe(100000);
    expect(waterfall.paidPct).toBe(20);
    expect(waterfall.lockedPct).toBe(70);
    expect(waterfall.freePct).toBe(10);

    const kpis = buildCockpitHeroKpis(overview);
    expect(kpis[2]?.meta).toBe("下游应付及预留锁定 ¥700.00（含应付 ¥150.00 · 预留与争议 ¥550.00）");
  });

  it("builds evidence and executive summary items cleanly", () => {
    const overview = {
      operatingProjection: {
        asOf: { businessDate: "2026-12-11" },
        integrity: { statusLabel: "完整" },
        restrictions: { relationshipCompletenessLabel: "已对齐" },
        evidence: {
          A: { factCount: 3, amountCents: "10000" },
          B: { factCount: 1, amountCents: "5000" },
          C: { factCount: 2, amountCents: "2000" }
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const evidenceItems = buildEvidenceItems(overview);
    expect(evidenceItems.some((item) => item.label === "历史待补齐事项")).toBe(true);

    const execItems = buildExecutiveSummaryItems({
      rows: [],
      summary: {
        projectCount: 4,
        contractAmountCents: "100000",
        confirmedIncomeCents: "200000",
        confirmedCostCents: "120000",
        currentOperatingProfitCents: "80000",
        netProjectCashPositionCents: "55000",
        settlementAmountCents: null,
        payableAmountCents: "10000",
        actualReceiptsCents: "80000",
        supplierRefundsCents: null,
        actualPaidCents: "25000",
        approvedPendingPaymentCents: null,
        availableFundsCents: "75000",
        dataGapCount: 1
      }
    });
    expect(execItems).toContainEqual({ label: "项目数", value: "4" });
    expect(execItems).toContainEqual({ label: "已确认收入", value: "¥2,000.00" });
    expect(execItems).toContainEqual({ label: "当前经营盈亏", value: "¥800.00" });
    expect(execItems).toContainEqual({ label: "项目净现金头寸", value: "¥550.00" });
    expect(execItems).toContainEqual({ label: "数据缺口", value: "1 项" });

    // V2 decimal project: *Cents are null, *Yuan carry exact values -> must NOT render "—"
    const v2ExecItems = buildExecutiveSummaryItems({
      rows: [],
      summary: {
        projectCount: 1,
        contractAmountCents: null,
        contractAmountYuan: "500000.1234",
        knownContractAmountYuan: "500000.1234",
        unknownContractCount: 0,
        confirmedIncomeCents: null,
        confirmedIncomeYuan: "123456.7890",
        confirmedCostCents: null,
        confirmedCostYuan: "80000.2500",
        currentOperatingProfitCents: null,
        currentOperatingProfitYuan: "43456.5390",
        netProjectCashPositionCents: "4000000",
        settlementAmountCents: null,
        payableAmountCents: "1500000",
        actualReceiptsCents: "10000000",
        supplierRefundsCents: null,
        actualPaidCents: "6000000",
        approvedPendingPaymentCents: null,
        availableFundsCents: "2500000",
        dataGapCount: 0
      }
    });
    expect(v2ExecItems).toContainEqual({ label: "已确认收入", value: "¥123,456.7890" });
    expect(v2ExecItems).toContainEqual({ label: "已确认成本", value: "¥80,000.25" });
    expect(v2ExecItems).toContainEqual({ label: "当前经营盈亏", value: "¥43,456.5390" });
  });

  it("validates yuan parsing and upstream status labels", () => {
    expect(parseYuanToCents("123.45", "金额")).toBe("12345");
    expect(() => parseYuanToCents("0", "金额")).toThrow("金额必须大于 0");
    expect(upstreamFundStatusLabel("confirmed")).toBe("已确认");
    expect(upstreamFundStatusLabel("pending_reconciliation")).toBe("待核对");
    expect(upstreamFundStatusLabel("pending_confirm")).toBe("待确认");
  });

  it("simplifies cash, business, receivable/payable, subject funds, and exports for self-operated general contractor projects while preserving external projects", () => {
    const baseOverview = {
      counts: { contracts: 3, settlements: 2, payments: 1 },
      cash: {
        actualReceiptsCents: "30000000",
        legacyReceiptsCents: "0",
        affiliateRemittanceCents: "0",
        supplierRefundsCents: "0",
        availableFundsCents: "18000000",
        actualPaidCents: "12000000",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0",
        financeRecordedOutflowCents: "12000000"
      },
      business: {
        effectiveContractAmountYuan: "500000.00",
        knownEffectiveContractAmountYuan: "500000.00",
        unknownContractCount: 0,
        effectiveContractAmountCents: "50000000",
        upwardContractAmountYuan: "100000.00",
        upwardKnownContractAmountYuan: "100000.00",
        upwardUnknownContractCount: 0,
        effectiveSettlementAmountCents: "20000000",
        payableSettlementAmountCents: "8000000",
        operatingIncomeYuan: "300000.00",
        operatingIncomeCents: "30000000",
        nonOperatingIncomeYuan: "0.00",
        projectExternalPaidCents: "12000000",
        operatingCostYuan: "200000.00",
        operatingCostCents: "20000000",
        grossProfitYuan: "100000.00",
        grossProfitCents: "10000000"
      },
      ownerBalance: {
        settlementYuan: "300000.00",
        receivedYuan: "300000.00",
        outstandingYuan: "0.00",
        advanceYuan: "0.00"
      },
      constructionEnterprisePaid: {
        paidCents: "0",
        downstreamCents: "0",
        remittanceCents: "0",
        overpaidCents: "0"
      },
      upstreamFunds: {
        ownerPaymentCents: "30000000",
        affiliateRemittanceCents: "0",
        affiliateDeductionCents: "0",
        unreconciledReceiptDifferenceCents: "0",
        writtenCount: 1,
        oralCount: 0
      },
      operatingProjection: {
        operating: {
          confirmedIncomeCents: "30000000",
          nonOperatingIncomeCents: "0",
          confirmedCostCents: "20000000",
          receivableCents: "0",
          payableCents: "8000000",
          internalReceivableCents: "0"
        },
        relationshipTotals: [
          { relationship: "inside", label: "表内", confirmedCostCents: "20000000" },
          { relationship: "outside", label: "表外", confirmedCostCents: "0" }
        ],
        costAttribution: {
          byBearingCompany: [{ name: "云南自营总包有限公司", costCents: "20000000" }],
          unattributedCostCents: "0",
          publicCashCostCents: "0"
        },
        actualFunds: {
          constructionEnterpriseFundsCents: "0",
          companyProjectFundsCents: "18000000",
          companyAdvanceForProjectCents: "0"
        },
        restrictions: {
          constructionEnterpriseFrozenFundsCents: "0",
          necessaryExpenseReserveCents: "1000000",
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0"
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const selfOperated = {
      ...baseOverview,
      contractingMode: "self_operated" as const,
      generalContractorCompany: {
        companyEntityId: "co-gc",
        companyEntityVersionId: "co-gc-v1",
        name: "云南自营总包有限公司",
        creditCode: null,
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: true
      }
    };

    expect(isSelfOperatedOverview(selfOperated)).toBe(true);
    expect(isSelfOperatedOverview(baseOverview)).toBe(false);

    const selfCashLabels = buildCashItems(selfOperated).map((i) => i.label);
    expect(selfCashLabels).not.toContain("施工企业已转我方");
    expect(selfCashLabels).not.toContain("项目累计实收（含业主付施工企业）");
    expect(selfCashLabels).toContain("我方实际到账");
    expect(selfCashLabels).toContain("按现金算最多可分");
    expect(selfCashLabels).toContain("已实付（全周期累计）");

    const selfBusinessLabels = buildBusinessItems(selfOperated).map((i) => i.label);
    expect(selfBusinessLabels).not.toContain("对上合同额（内部往来，不并入下游合同额）");
    expect(selfBusinessLabels).not.toContain("施工企业扣款");
    expect(selfBusinessLabels).not.toContain("待核对到账差额");
    expect(selfBusinessLabels).not.toContain("施工企业已付金额（与项目对外支付不可相加）");
    expect(selfBusinessLabels).not.toContain("施工企业超付提示");
    expect(selfBusinessLabels).toContain("项目对外支付（我方直接付下游）");
    expect(selfBusinessLabels).toContain("业主已结算");
    expect(selfBusinessLabels).toContain("业主已付");
    expect(selfBusinessLabels).toContain("毛利");

    const selfRpLabels = buildReceivablePayableItems(selfOperated).map((i) => i.label);
    expect(selfRpLabels).not.toContain("对上内部应收（项目合并抵销）");
    expect(selfRpLabels).not.toContain("表外确认成本");
    expect(selfRpLabels).toContain("表内确认成本");
    expect(selfRpLabels).toContain("云南自营总包有限公司确认成本");

    const selfFundLabels = buildSubjectFundsItems(selfOperated).map((i) => i.label);
    expect(selfFundLabels).not.toContain("施工企业账上项目资金");
    expect(selfFundLabels).not.toContain("施工企业冻结资金");
    expect(selfFundLabels).toContain("我方公司持有项目资金");
    expect(selfFundLabels).toContain("我方公司为项目垫资");

    const selfExports = buildOperatingProjectionExportOptions(true).map((o) => o.value);
    expect(selfExports).not.toContain("construction_enterprise_funds_reconciliation");
    expect(selfExports).toContain("project_operating_ledger_detail");

    // Legacy / external mode preserves honest affiliate items and never mislabels owner payments as 我方实际到账
    const extCashLabels = buildCashItems(baseOverview).map((i) => i.label);
    expect(extCashLabels).toContain("项目累计实收（含业主付施工企业）");
    expect(extCashLabels).toContain("施工企业已转我方");
    expect(extCashLabels).not.toContain("我方实际到账");
    expect(buildSubjectFundsItems(baseOverview).map((i) => i.label)).toContain("施工企业账上项目资金");
    expect(buildOperatingProjectionExportOptions(false).map((o) => o.value)).toContain(
      "construction_enterprise_funds_reconciliation"
    );
  });

  it("P1-12: labels cashCeilingCents accurately as 按现金算最多可分 and reads V2 Yuan metrics without showing 暂无数据", () => {
    const v2Overview = {
      counts: { contracts: 1, settlements: 1, payments: 1 },
      cash: {
        actualReceiptsCents: "500000",
        legacyReceiptsCents: null,
        affiliateRemittanceCents: "0",
        supplierRefundsCents: null,
        availableFundsCents: "200000",
        actualPaidCents: "300000",
        approvalPendingOccupancyCents: "50000",
        approvedPendingPaymentCents: "25000",
        financeRecordedOutflowCents: "300000"
      },
      business: {
        operatingIncomeCents: null,
        operatingIncomeYuan: "12345.6789",
        operatingCostCents: null,
        operatingCostYuan: "2345.6789",
        grossProfitCents: null,
        grossProfitYuan: "10000.0000"
      },
      operatingProjection: {
        integrity: { moneyComplete: true },
        operating: {
          confirmedIncomeCents: null,
          confirmedIncomeYuan: "12345.6789",
          nonOperatingIncomeCents: "0",
          confirmedCostCents: null,
          confirmedCostYuan: "2345.6789",
          receivableCents: "0",
          payableCents: "100000",
          internalReceivableCents: "0"
        },
        profitAndLoss: {
          currentOperatingProfitCents: null,
          currentOperatingProfitYuan: "10000.0000",
          estimatedClearingExpenseCents: "0",
          currentEstimatedProfitCents: null,
          currentEstimatedProfitYuan: "9500.5000",
          finalConfirmedProfitCents: null,
          finalConfirmable: false
        },
        restrictions: {
          necessaryExpenseReserveCents: "0",
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0"
        },
        distribution: {
          currentDistributableProfitCents: "200000",
          cashCeilingCents: "200000"
        },
        costAttribution: {
          byBearingCompany: [],
          unattributedCostCents: "0",
          publicCashCostCents: "0"
        },
        relationshipTotals: []
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const kpis = buildCockpitHeroKpis(v2Overview);
    expect(kpis[0]?.label).toBe("按现金算最多可分");
    expect(kpis[0]?.value).toBe("¥2,000.00");
    expect(kpis[0]?.tone).toBe("");
    expect(kpis[2]?.label).toBe("按利润算最多可分");
    expect(buildSummaryItems(v2Overview)).toContainEqual({
      label: "按现金算最多可分",
      value: "¥2,000.00"
    });
    expect(glossaryTermForOperatingLabel("按现金算最多可分")).toBe("经营净现金流");

    const rpItems = buildReceivablePayableItems(v2Overview);
    expect(rpItems).toContainEqual({ label: "已确认收入", value: "¥12,345.6789" });

    const pnlItems = buildProfitAndLossItems(v2Overview);
    expect(pnlItems).toContainEqual({ label: "当前预计盈亏", value: "¥9,500.50" });
  });

  it("identifies and filters zero-yuan operating metric rows while keeping non-zero and text metadata visible", () => {
    expect(isZeroOperatingMetricValue("¥0.00")).toBe(true);
    expect(isZeroOperatingMetricValue("-¥0.00")).toBe(true);
    expect(isZeroOperatingMetricValue("¥0.0000")).toBe(true);
    expect(isZeroOperatingMetricValue("-¥0.0000")).toBe(true);
    expect(isZeroOperatingMetricValue("+¥0.0000")).toBe(true);
    expect(isZeroOperatingMetricValue("¥0.0000（已知数，不作为最终利润）")).toBe(true);
    expect(isZeroOperatingMetricValue("¥0.0001")).toBe(false);
    expect(isZeroOperatingMetricValue("¥0.00（已知数，不作为最终利润）")).toBe(true);
    expect(isZeroOperatingMetricValue("¥1,200.00")).toBe(false);
    expect(isZeroOperatingMetricValue("暂不可确认（资料待补充）")).toBe(false);
    expect(isZeroOperatingMetricValue("2026-12-20")).toBe(false);

    const items = [
      { label: "已确认收入", value: "¥0.00" },
      { label: "已确认成本", value: "¥1,500.00" },
      { label: "预计待清算费用", value: "¥0.00" },
      { label: "完整性", value: "完整" }
    ];
    const collapsed = filterOperatingMetricItems(items, false);
    expect(collapsed.hiddenZeroCount).toBe(2);
    expect(collapsed.visibleItems).toEqual([
      { label: "已确认成本", value: "¥1,500.00" },
      { label: "完整性", value: "完整" }
    ]);

    const expanded = filterOperatingMetricItems(items, true);
    expect(expanded.hiddenZeroCount).toBe(0);
    expect(expanded.visibleItems).toHaveLength(4);
  });

  it("detects suspect incomplete historical paid records and mutes Card 1 without brand highlight", () => {
    // 3,004 万经营成本，仅 10.4 万已实付，即使后端 moneyComplete=true 也必须识别异常
    const suspectOverview = {
      counts: { contracts: 5, settlements: 3, payments: 1 },
      cash: {
        actualReceiptsCents: "4424000000",
        availableFundsCents: "4404000000",
        actualPaidCents: "10400000",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0"
      },
      business: {
        operatingIncomeCents: "4424000000",
        operatingCostCents: "3004000000",
        grossProfitCents: "1420000000"
      },
      operatingProjection: {
        integrity: { moneyComplete: true, statusLabel: "已确认收支及资金金额完整" },
        operating: { payableCents: "916000000", nonOperatingIncomeCents: "0" },
        actualFunds: { companyAdvanceForProjectCents: "0" },
        restrictions: {
          necessaryExpenseReserveCents: "0",
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0",
          constructionEnterpriseFrozenFundsCents: "0",
          openUncoveredReconciliationCents: "0",
          temporaryProfitDistributionCents: "0"
        },
        distribution: { currentDistributableProfitCents: "504000000" }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    expect(isHistoricalPaidSuspectIncomplete(suspectOverview)).toBe(true);
    const kpis = buildCockpitHeroKpis(suspectOverview);
    expect(kpis[0]?.label).toBe("按现金算最多可分");
    expect(kpis[0]?.tone).toBe("muted");
    expect(kpis[0]?.warningHint).toBe("口径核对修复中，请勿据此分配（已录已实付偏低，仅供参考）");
    expect(kpis[2]?.label).toBe("按利润算最多可分");
    expect(kpis.every((kpi) => (kpi.tone as string) !== "brand")).toBe(true);

    // 正常在建项目（成本 100 万，已付 30 万 + 下游应付 70 万 = 100 万）不应误报历史已付缺失
    const healthyInProgress = {
      cash: { actualPaidCents: "30000000" },
      business: { operatingCostCents: "100000000" },
      operatingProjection: {
        integrity: { moneyComplete: true },
        operating: { payableCents: "70000000" }
      }
    } as unknown as ProjectOperatingOverviewReadModel;
    expect(isHistoricalPaidSuspectIncomplete(healthyInProgress)).toBe(false);

    // 后端 moneyComplete=false 与历史已付疑未补录解耦，不吞掉后端原生 statusLabel
    const v2Incomplete = {
      cash: { actualPaidCents: "100000" },
      business: { operatingCostCents: null, operatingCostYuan: "1000.00" },
      operatingProjection: {
        integrity: { moneyComplete: false },
        operating: { payableCents: "0" }
      }
    } as unknown as ProjectOperatingOverviewReadModel;
    expect(isHistoricalPaidSuspectIncomplete(v2Incomplete)).toBe(false);

    // 零成本新项目且 moneyComplete=true 不误报
    const emptyComplete = {
      cash: { actualPaidCents: "0" },
      business: { operatingCostCents: "0" },
      operatingProjection: { integrity: { moneyComplete: true } }
    } as unknown as ProjectOperatingOverviewReadModel;
    expect(isHistoricalPaidSuspectIncomplete(emptyComplete)).toBe(false);
  });

  it("formats 1-decimal and <0.1% waterfall percentages without truncating 0.195% to 0% and flags unreconciled totals", () => {
    // 195 / 100000 = 0.195% -> 0.2%; 50 / 100000 = 0.05% -> <0.1%; sum matches actualReceipts
    const tinyBalanced = {
      cash: {
        actualPaidCents: "195",
        availableFundsCents: "99755",
        actualReceiptsCents: "100000"
      },
      operatingProjection: {
        restrictions: {
          necessaryExpenseReserveCents: "50"
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const balanced = buildCashWaterfall(tinyBalanced);
    expect(balanced.paidPctText).toBe("0.2%");
    expect(balanced.lockedPctText).toBe("<0.1%");
    expect(balanced.freePctText).toBe("99.8%");
    expect(balanced.reconciled).toBe(true);
    expect(balanced.reconcileWarning).toBeNull();

    // 真实零值显示 0%，误差 > 100 分输出差额预警
    const unreconciled = {
      cash: {
        actualPaidCents: "10400000",
        availableFundsCents: "4404000000",
        actualReceiptsCents: "4424000000"
      },
      operatingProjection: {
        operating: { payableCents: "916000000" },
        restrictions: {}
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const mismatch = buildCashWaterfall(unreconciled);
    expect(mismatch.paidPctText).toBe("0.2%");
    expect(mismatch.lockedPctText).toBe("17.2%");
    expect(mismatch.freePctText).toBe("82.6%");
    expect(mismatch.reconciled).toBe(false);
    expect(mismatch.reconcileWarning).toBe("三项合计与到账参考存在差额（口径核对修复中）");

    // 误差在 100 分（1 元）以内允许对平；0 值项文案为 "0%"
    const withinTolerance = {
      cash: {
        actualPaidCents: "0",
        availableFundsCents: "100000",
        actualReceiptsCents: "100100"
      },
      operatingProjection: { restrictions: {} }
    } as unknown as ProjectOperatingOverviewReadModel;
    const tol = buildCashWaterfall(withinTolerance);
    expect(tol.paidPctText).toBe("0%");
    expect(tol.lockedPctText).toBe("0%");
    expect(tol.freePctText).toBe("100.0%");
    expect(tol.reconciled).toBe(true);
    expect(tol.reconcileWarning).toBeNull();

    // 起步期/公司垫资场景（可分配现金合法归零，且已付+锁定大于到账）不误报口径差额
    const legitimateDeficit = {
      cash: {
        actualPaidCents: "200000",
        availableFundsCents: "0",
        actualReceiptsCents: "0"
      },
      operatingProjection: {
        operating: { payableCents: "500000" },
        restrictions: {}
      }
    } as unknown as ProjectOperatingOverviewReadModel;
    const deficit = buildCashWaterfall(legitimateDeficit);
    expect(deficit.reconciled).toBe(true);
    expect(deficit.reconcileWarning).toBeNull();

    // 当 free === 0 时，不会因整数向下取整给 freePct 凭空分配 1%
    const zeroFree = buildCashWaterfall({
      cash: { actualPaidCents: "1", availableFundsCents: "0", actualReceiptsCents: "3" },
      operatingProjection: { operating: { payableCents: "2" }, restrictions: {} }
    } as unknown as ProjectOperatingOverviewReadModel);
    expect(zeroFree.freePct).toBe(0);
    expect(zeroFree.paidPct + zeroFree.lockedPct + zeroFree.freePct).toBe(100);
  });

  it("distinguishes affiliate vs self-operated receipt labels and keeps ¥0.00 施工企业已转我方 visible without collapsing", () => {
    const base = {
      counts: { contracts: 1, settlements: 1, payments: 1 },
      cash: {
        actualReceiptsCents: "5328241408",
        legacyReceiptsCents: "0",
        affiliateRemittanceCents: "0",
        supplierRefundsCents: "0",
        availableFundsCents: "2324305100",
        actualPaidCents: "2079866401",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0",
        financeRecordedOutflowCents: "10402300"
      },
      business: {
        operatingIncomeCents: "5983487452",
        operatingCostCents: "3003936308",
        grossProfitCents: "2979551144"
      },
      operatingProjection: {
        integrity: { moneyComplete: true },
        operating: { payableCents: "924069907", nonOperatingIncomeCents: "0" },
        actualFunds: { companyAdvanceForProjectCents: "0" },
        restrictions: {
          necessaryExpenseReserveCents: "0",
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0",
          constructionEnterpriseFrozenFundsCents: "0",
          openUncoveredReconciliationCents: "0",
          temporaryProfitDistributionCents: "0"
        },
        distribution: { currentDistributableProfitCents: "2324305100" }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const affiliateOverview = {
      ...base,
      contractingMode: "external_construction_enterprise" as const
    };
    const affiliateCash = buildCashItems(affiliateOverview);
    expect(affiliateCash[0]).toEqual({
      label: "项目累计实收（含业主付施工企业）",
      value: "¥53,282,414.08"
    });
    expect(affiliateCash[1]).toEqual({
      label: "施工企业已转我方",
      value: "¥0.00"
    });

    // Even when showZeroItems = false, 施工企业已转我方 (¥0.00) must stay visible and not be counted as hidden
    expect(isCollapsibleZeroOperatingMetricItem({ label: "施工企业已转我方", value: "¥0.00" })).toBe(false);
    const filteredAffiliateCash = filterOperatingMetricItems(affiliateCash, false);
    expect(filteredAffiliateCash.visibleItems).toContainEqual({
      label: "施工企业已转我方",
      value: "¥0.00"
    });
    expect(filteredAffiliateCash.hiddenZeroCount).toBe(4); // 历史收款口径 / 供应商退款 / 审批中预占 / 已批待付款

    const affiliateKpis = buildCockpitHeroKpis(affiliateOverview);
    expect(affiliateKpis[0]?.meta).toBe("项目累计实收 ¥53,282,414.08 · 已实付 ¥20,798,664.01");
    expect(buildCashWaterfall(affiliateOverview).baseTitle).toBe("项目累计实收");

    const selfOverview = {
      ...base,
      contractingMode: "self_operated" as const
    };
    const selfCash = buildCashItems(selfOverview);
    expect(selfCash[0]).toEqual({
      label: "我方实际到账",
      value: "¥53,282,414.08"
    });
    expect(selfCash.some((item) => item.label === "施工企业已转我方")).toBe(false);
    expect(buildCockpitHeroKpis(selfOverview)[0]?.meta).toBe(
      "我方实际到账 ¥53,282,414.08 · 已实付 ¥20,798,664.01"
    );
    expect(buildCashWaterfall(selfOverview).baseTitle).toBe("我方实际到账");
  });

  it("splits historicalOpeningPaidCents and post-go-live finance outflow under 已实付（全周期累计） and degrades cleanly when omitted", () => {
    const withHistorical = {
      contractingMode: "external_construction_enterprise" as const,
      cash: {
        actualReceiptsCents: "5328241408",
        legacyReceiptsCents: "0",
        affiliateRemittanceCents: "0",
        supplierRefundsCents: "0",
        availableFundsCents: "2324305100",
        actualPaidCents: "2079866401",
        historicalOpeningPaidCents: "2069464101",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0",
        financeRecordedOutflowCents: "10402300"
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    const splitItems = buildCashItems(withHistorical);
    const paidIdx = splitItems.findIndex((item) => item.label === "已实付（全周期累计）");
    expect(paidIdx).toBeGreaterThan(-1);
    expect(splitItems[paidIdx]).toEqual({
      label: "已实付（全周期累计）",
      value: "¥20,798,664.01"
    });
    expect(splitItems[paidIdx + 1]).toEqual({
      label: "其中：历史接管期初已付",
      value: "¥20,694,641.01"
    });
    expect(splitItems[paidIdx + 2]).toEqual({
      label: "其中：财务已记出账（上线后）",
      value: "¥104,023.00"
    });
    // Does not duplicate standalone 财务已记出账 when already expanded inline
    expect(splitItems.some((item) => item.label === "财务已记出账")).toBe(false);
    expect(glossaryTermForOperatingLabel("已实付（全周期累计）")).toBe("实付净额");

    // When historicalOpeningPaidCents > 0 and post-go-live outflow is ¥0.00, keep post-go-live line visible for clear math
    const zeroPostGoLive = {
      ...withHistorical,
      cash: {
        ...withHistorical.cash,
        actualPaidCents: "2069464101",
        financeRecordedOutflowCents: "0"
      }
    } as unknown as ProjectOperatingOverviewReadModel;
    const filteredZeroPost = filterOperatingMetricItems(buildCashItems(zeroPostGoLive), false);
    expect(filteredZeroPost.visibleItems).toContainEqual({
      label: "其中：财务已记出账（上线后）",
      value: "¥0.00"
    });

    // Legacy API response without historicalOpeningPaidCents (or 0 / null) degrades without error
    for (const omittedValue of [undefined, null, "0"] as const) {
      const legacy = {
        ...withHistorical,
        cash: {
          ...withHistorical.cash,
          historicalOpeningPaidCents: omittedValue
        }
      } as unknown as ProjectOperatingOverviewReadModel;
      const legacyItems = buildCashItems(legacy);
      expect(legacyItems).toContainEqual({
        label: "已实付（全周期累计）",
        value: "¥20,798,664.01"
      });
      expect(legacyItems).toContainEqual({
        label: "财务已记出账",
        value: "¥104,023.00"
      });
      expect(legacyItems.some((item) => item.label === "其中：历史接管期初已付")).toBe(false);
      expect(legacyItems.some((item) => item.label === "其中：财务已记出账（上线后）")).toBe(false);
    }
  });

  it("dynamically labels locked funds as 下游应付占用, 预留与争议锁定, or 下游应付及预留锁定", () => {
    const makeProj = (payable: string, reserve: string) =>
      ({
        operating: { payableCents: payable, nonOperatingIncomeCents: "0" },
        actualFunds: { companyAdvanceForProjectCents: "0" },
        restrictions: {
          necessaryExpenseReserveCents: reserve,
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0",
          constructionEnterpriseFrozenFundsCents: "0",
          openUncoveredReconciliationCents: "0",
          temporaryProfitDistributionCents: "0"
        },
        distribution: { currentDistributableProfitCents: "100000" }
      }) as unknown as ProjectOperatingOverviewReadModel["operatingProjection"];

    // 1. Only payable > 0 -> 下游应付占用 (never 预留与争议锁定)
    const onlyPayable = computeCashCeilingLockedBreakdown(makeProj("924069907", "0"));
    expect(onlyPayable.segmentLabel).toBe("下游应付占用");
    expect(onlyPayable.detailSummary).toBeNull();
    expect(onlyPayable.totalLockedCents).toBe(924069907n);

    // 2. Only otherLocked > 0 -> 预留与争议锁定
    const onlyReserve = computeCashCeilingLockedBreakdown(makeProj("0", "500000"));
    expect(onlyReserve.segmentLabel).toBe("预留与争议锁定");
    expect(onlyReserve.detailSummary).toBeNull();
    expect(onlyReserve.totalLockedCents).toBe(500000n);

    // 3. Both > 0 -> 下游应付及预留锁定 + breakdown detail
    const both = computeCashCeilingLockedBreakdown(makeProj("300000", "200000"));
    expect(both.segmentLabel).toBe("下游应付及预留锁定");
    expect(both.detailSummary).toBe("含应付 ¥3,000.00 · 预留与争议 ¥2,000.00");
    expect(both.totalLockedCents).toBe(500000n);

    // 4. Both === 0 -> 预留与争议锁定 (¥0.00)
    const neither = computeCashCeilingLockedBreakdown(makeProj("0", "0"));
    expect(neither.segmentLabel).toBe("预留与争议锁定");
    expect(neither.detailSummary).toBeNull();
    expect(neither.totalLockedCents).toBe(0n);

    // Verify Hero KPI card 3 meta for payable-only case
    const payableOnlyOverview = {
      contractingMode: "external_construction_enterprise" as const,
      cash: {
        actualReceiptsCents: "1000000",
        availableFundsCents: "500000",
        actualPaidCents: "200000",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0"
      },
      business: {
        operatingIncomeCents: "1000000",
        operatingCostCents: "500000",
        grossProfitCents: "500000"
      },
      operatingProjection: makeProj("300000", "0")
    } as unknown as ProjectOperatingOverviewReadModel;
    const kpis = buildCockpitHeroKpis(payableOnlyOverview);
    expect(kpis[2]?.meta).toBe("下游应付占用 ¥3,000.00");
    expect(kpis[2]?.meta).not.toContain("预留与争议锁定");
    expect(buildCashWaterfall(payableOnlyOverview).lockedTitle).toBe("下游应付占用");
  });

  it("reconciles JGXM-001 real Wave 3A data with 39.0% / 17.3% / 43.6% waterfall, reconciled=true, and isHistoricalPaidSuspectIncomplete=false", () => {
    const jgxm001 = {
      contractingMode: "external_construction_enterprise" as const,
      counts: { contracts: 12, settlements: 10, payments: 4 },
      cash: {
        actualReceiptsCents: "5328241408",
        legacyReceiptsCents: "0",
        affiliateRemittanceCents: "0",
        supplierRefundsCents: "0",
        availableFundsCents: "2324305100",
        actualPaidCents: "2079866401",
        historicalOpeningPaidCents: "2069464101",
        approvalPendingOccupancyCents: "0",
        approvedPendingPaymentCents: "0",
        financeRecordedOutflowCents: "10402300"
      },
      business: {
        operatingIncomeCents: "5983487452",
        operatingCostCents: "3003936308",
        grossProfitCents: "2979551144"
      },
      operatingProjection: {
        integrity: { moneyComplete: true, statusLabel: "已确认收支及资金金额完整" },
        operating: { payableCents: "924069907", nonOperatingIncomeCents: "0" },
        actualFunds: {
          companyAdvanceForProjectCents: "0",
          historicalOpeningPaidCents: "2069464101",
          cumulativePaidCents: "2079866401"
        },
        restrictions: {
          necessaryExpenseReserveCents: "0",
          projectDisputedFundsCents: "0",
          estimatedClearingExpenseCents: "0",
          constructionEnterpriseFrozenFundsCents: "0",
          openUncoveredReconciliationCents: "0",
          temporaryProfitDistributionCents: "0"
        },
        distribution: { currentDistributableProfitCents: "2324305100" }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    expect(isHistoricalPaidSuspectIncomplete(jgxm001)).toBe(false);

    const waterfall = buildCashWaterfall(jgxm001);
    expect(waterfall.reconciled).toBe(true);
    expect(waterfall.reconcileWarning).toBeNull();
    expect(waterfall.baseTitle).toBe("项目累计实收");
    expect(waterfall.baseLabel).toBe("¥53,282,414.08");
    expect(waterfall.paidLabel).toBe("¥20,798,664.01");
    expect(waterfall.lockedTitle).toBe("下游应付占用");
    expect(waterfall.lockedBreakdownText).toBeNull();
    expect(waterfall.lockedLabel).toBe("¥9,240,699.07");
    expect(waterfall.freeLabel).toBe("¥23,243,051.00");
    expect(waterfall.paidPctText).toBe("39.0%");
    expect(waterfall.lockedPctText).toBe("17.3%");
    expect(waterfall.freePctText).toBe("43.6%");
    expect(waterfall.paidPct + waterfall.lockedPct + waterfall.freePct).toBe(100);

    const kpis = buildCockpitHeroKpis(jgxm001);
    expect(kpis[0]?.tone).toBe("");
    expect(kpis[0]?.warningHint).toBeUndefined();
    expect(kpis[0]?.value).toBe("¥23,243,051.00");
    expect(kpis[0]?.meta).toBe("项目累计实收 ¥53,282,414.08 · 已实付 ¥20,798,664.01");
    expect(kpis[2]?.meta).toBe("下游应付占用 ¥9,240,699.07");

    const visibleCash = filterOperatingMetricItems(buildCashItems(jgxm001), false).visibleItems;
    expect(visibleCash).toEqual([
      { label: "项目累计实收（含业主付施工企业）", value: "¥53,282,414.08" },
      { label: "施工企业已转我方", value: "¥0.00" },
      { label: "按现金算最多可分", value: "¥23,243,051.00" },
      { label: "已实付（全周期累计）", value: "¥20,798,664.01" },
      { label: "其中：历史接管期初已付", value: "¥20,694,641.01" },
      { label: "其中：财务已记出账（上线后）", value: "¥104,023.00" }
    ]);
  });

  it("P0-2: prefers business.projectExternalPaidCents in isHistoricalPaidSuspectIncomplete and 4-decimal currentOperatingProfitYuan in buildProfitAndLossItems", () => {
    const overviewWithExternalPaid = {
      cash: {
        actualReceiptsCents: "10000000",
        actualPaidCents: "0",
        availableFundsCents: "5000000"
      },
      business: {
        operatingCostCents: "8000000",
        projectExternalPaidCents: "4000000"
      },
      operatingProjection: {
        integrity: { moneyComplete: true },
        operating: { payableCents: "4000000" },
        profitAndLoss: {
          currentOperatingProfitCents: null,
          currentOperatingProfitYuan: "12345.6700",
          finalConfirmedProfitCents: null,
          finalConfirmable: false
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;

    // projectExternalPaidCents (4,000,000) > 0, so it must NOT false-trigger suspect-incomplete even if cash.actualPaidCents is 0
    expect(isHistoricalPaidSuspectIncomplete(overviewWithExternalPaid)).toBe(false);
    const pnl = buildProfitAndLossItems(overviewWithExternalPaid);
    expect(pnl).toContainEqual({
      label: "当前经营盈亏（已知数，资料待补充）",
      value: "¥12,345.67（已知数，不作为最终利润）"
    });
    const completeOverviewWithYuan = {
      operatingProjection: {
        integrity: { moneyComplete: true },
        profitAndLoss: {
          currentOperatingProfitCents: "100",
          currentOperatingProfitYuan: "12345.6700",
          finalConfirmedProfitCents: "1234567",
          finalConfirmable: true
        }
      }
    } as unknown as ProjectOperatingOverviewReadModel;
    expect(buildProfitAndLossItems(completeOverviewWithYuan)).toContainEqual({
      label: "当前经营盈亏",
      value: "¥12,345.67"
    });
  });
});
