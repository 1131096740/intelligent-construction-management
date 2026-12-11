import { describe, expect, it } from "vitest";
import type { ProjectOperatingOverviewReadModel } from "../../api/core-flow-read.api";
import {
  buildBusinessItems,
  buildCashWaterfall,
  buildEvidenceItems,
  buildExecutiveSummaryItems,
  buildExpenseSubmitConfirmFacts,
  buildProfitAndLossItems,
  buildReceivablePayableItems,
  createProjectExpenseForm,
  isProfitIncomplete,
  parseYuanToCents,
  upstreamFundStatusLabel
} from "./project-operating-metrics";

describe("project-operating-metrics pure calculations", () => {
  it.each([
    {
      currentYuan: "40.0000",
      label: "当前经营盈亏（已知数，资料待补充）",
      value: "¥40.0000（已知数，不作为最终利润）"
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
        settlementAmountCents: null,
        payableAmountCents: null,
        actualReceiptsCents: null,
        supplierRefundsCents: null,
        actualPaidCents: "25000",
        approvedPendingPaymentCents: null,
        availableFundsCents: "75000",
        dataGapCount: 1
      }
    });
    expect(execItems).toContainEqual({ label: "项目数", value: "4" });
    expect(execItems).toContainEqual({ label: "数据缺口", value: "1 项" });
  });

  it("validates yuan parsing, upstream status labels, and expense confirm facts", () => {
    expect(parseYuanToCents("123.45", "金额")).toBe("12345");
    expect(() => parseYuanToCents("0", "金额")).toThrow("金额必须大于 0");
    expect(upstreamFundStatusLabel("confirmed")).toBe("已确认");
    expect(upstreamFundStatusLabel("pending_reconciliation")).toBe("待核对");
    expect(upstreamFundStatusLabel("pending_confirm")).toBe("待确认");

    const form = createProjectExpenseForm("sporadic_payment");
    form.code = "ZC-001";
    form.paymentSubject = "现场零星机械";
    form.amountYuan = "1200.00";
    form.reason = "现场清理";
    const facts = buildExpenseSubmitConfirmFacts({
      form,
      typeLabel: "零星付款",
      projectLabel: "测试项目"
    });
    expect(facts).toContainEqual({ label: "申请金额", value: "¥1200.00", emphasis: true });
  });
});
