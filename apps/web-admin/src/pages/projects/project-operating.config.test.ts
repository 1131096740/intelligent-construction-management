import type { ContractBusinessOptionReadModel } from "@jiangkong/shared-domain";
import { describe, expect, it } from "vitest";
import type { OperatingProjectionAggregateReadModel } from "../../api/core-flow-read.api";
import {
  buildExecutiveProjectOverview,
  buildProjectBusinessEntries,
  buildProxyPaymentLinkPayload,
  contractDrilldownCategoryBadge,
  contractDrilldownPaidHints,
  contractDrilldownSourceLabel,
  contractDrilldownTableColumns,
  findProjectProxyContract,
  findProjectProxySettlement,
  formatContractDrilldownAmount,
  formatContractDrilldownMoneyCents,
  formatExecutiveMoneyCents,
  formatOperatingEvidenceSummary,
  formatV2ContractAmount,
  hasUpwardContractCommitment,
  isContractDrilldownUpward
} from "./project-operating.config";

describe("project-operating proxy payment helpers", () => {
  it("keeps unknown executive money distinct from a proven zero", () => {
    expect(formatExecutiveMoneyCents(null)).toBe("—");
    expect(formatExecutiveMoneyCents("0")).toBe("¥0.00");
    expect(formatExecutiveMoneyCents("12345")).toBe("¥123.45");
  });

  it("builds proxy payment links from selected business options instead of typed ids", () => {
    const contract = contractOption();

    expect(findProjectProxyContract([contract], "version-1")).toEqual(contract);
    expect(findProjectProxySettlement(contract, "settlement-1")).toEqual(contract.settlements[0]);
    expect(buildProxyPaymentLinkPayload(contract, contract.settlements[0])).toEqual({
      contractId: "contract-1",
      settlementId: "settlement-1"
    });
  });

  it("omits links when no business option is selected", () => {
    expect(buildProxyPaymentLinkPayload(null, null)).toEqual({});
  });

  it("builds project container entries across business modules", () => {
    const encodedProject = "%E5%BB%BA%E5%B7%A5%E4%B8%80%E5%8F%B7%20%E9%A1%B9%E7%9B%AE";

    expect(
      buildProjectBusinessEntries("建工一号 项目", {
        contracts: 2,
        settlements: 3,
        payments: 4
      }).map((entry) => ({ label: entry.label, path: entry.path, count: entry.count }))
    ).toEqual([
      { label: "合同", path: `/合同管理?project=${encodedProject}`, count: 2 },
      { label: "结算", path: `/结算管理?project=${encodedProject}`, count: 3 },
      { label: "付款", path: `/付款管理?project=${encodedProject}`, count: 4 },
      { label: "资料", path: `/资料库?project=${encodedProject}`, count: undefined },
      { label: "审批", path: `/审批中心?project=${encodedProject}`, count: undefined },
      { label: "审计", path: `/审计日志?project=${encodedProject}`, count: undefined }
    ]);
  });

  it("uses one server-side project-set projection for the executive overview", () => {
    const projection = projectOverview({
      id: "project-a",
      code: "P-A",
      name: "一号项目",
      contractAmountCents: "30000000",
      settlementAmountCents: "0",
      payableAmountCents: "0",
      actualReceiptsCents: "0",
      supplierRefundsCents: "0",
      actualPaidCents: "5000000",
      approvedPendingPaymentCents: "0",
      availableFundsCents: null,
      dataGaps: []
    }).operatingProjection as OperatingProjectionAggregateReadModel;
    projection.scope.projectCount = 2;
    projection.integrity.notices = ["存在待核验关系"];
    projection.evidence.gapFactCount = 1;

    const overview = buildExecutiveProjectOverview(projection, [
      { id: "project-b", code: "P-B", name: "二号项目" },
      { id: "project-a", code: "P-A", name: "一号项目" }
    ]);

    expect(overview.rows.map((row) => row.id)).toEqual(["project-a", "project-b"]);
    expect(overview.summary).toEqual({
      projectCount: 2,
      contractAmountCents: "30000000",
      confirmedIncomeCents: "0",
      confirmedCostCents: "0",
      currentOperatingProfitCents: "0",
      netProjectCashPositionCents: "0",
      settlementAmountCents: null,
      payableAmountCents: "0",
      actualReceiptsCents: "0",
      supplierRefundsCents: null,
      actualPaidCents: "5000000",
      approvedPendingPaymentCents: null,
      availableFundsCents: null,
      dataGapCount: 2,
      asOfDate: "2026-09-11",
      integrityStatusLabel: "金额完整"
    });
  });

  it("summarizes downstream inside+outside V2 commitments while excluding upward internal contracts", () => {
    const projection = projectOverview({
      id: "project-a",
      code: "P-A",
      name: "一号项目",
      contractAmountCents: "0",
      settlementAmountCents: "0",
      payableAmountCents: "0",
      actualReceiptsCents: "0",
      supplierRefundsCents: "0",
      actualPaidCents: "100000",
      approvedPendingPaymentCents: "0",
      availableFundsCents: "500000",
      dataGaps: []
    }).operatingProjection as OperatingProjectionAggregateReadModel;
    projection.commitments = {
      contractCommitmentCents: null,
      contractCommitmentYuan: null,
      knownContractCommitmentYuan: "7888950.2900",
      unknownContractCommitmentCount: 2
    };
    projection.relationshipTotals = [
      {
        relationship: "inside",
        label: "表内合同",
        contractCommitmentCents: null,
        contractCommitmentYuan: null,
        knownContractCommitmentYuan: "2000000.0000",
        unknownContractCommitmentCount: 1,
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0",
        interSubjectBalanceCents: "0",
        interSubjectReceivableCents: "0",
        interSubjectPayableCents: "0"
      },
      {
        relationship: "outside",
        label: "表外合同",
        contractCommitmentCents: null,
        contractCommitmentYuan: null,
        knownContractCommitmentYuan: "888950.2900",
        unknownContractCommitmentCount: 1,
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0",
        interSubjectBalanceCents: "0",
        interSubjectReceivableCents: "0",
        interSubjectPayableCents: "0"
      },
      {
        relationship: "upward",
        label: "对上合同",
        contractCommitmentCents: "500000000",
        contractCommitmentYuan: "5000000.0000",
        knownContractCommitmentYuan: "5000000.0000",
        unknownContractCommitmentCount: 0,
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0",
        interSubjectBalanceCents: "0",
        interSubjectReceivableCents: "0",
        interSubjectPayableCents: "0"
      }
    ];

    const overview = buildExecutiveProjectOverview(projection, [
      { id: "project-a", code: "P-A", name: "一号项目" }
    ]);

    expect(overview.summary.contractAmountCents).toBeNull();
    expect(overview.summary.contractAmountYuan).toBeNull();
    expect(overview.summary.knownContractAmountYuan).toBe("2888950.2900");
    expect(overview.summary.unknownContractCount).toBe(2);
    expect(
      formatV2ContractAmount({
        amountYuan: overview.summary.contractAmountYuan,
        knownAmountYuan: overview.summary.knownContractAmountYuan,
        unknownCount: overview.summary.unknownContractCount,
        fallbackCents: overview.summary.contractAmountCents,
        emptyText: "—"
      })
    ).toBe("¥2,888,950.29（另含 2 份无固定总价合同）");
  });

  it("computes exact cents when all downstream V2 commitments are fixed whole cents", () => {
    const projection = projectOverview({
      id: "project-a",
      code: "P-A",
      name: "一号项目",
      contractAmountCents: "0",
      settlementAmountCents: "0",
      payableAmountCents: "0",
      actualReceiptsCents: "0",
      supplierRefundsCents: "0",
      actualPaidCents: "0",
      approvedPendingPaymentCents: "0",
      availableFundsCents: "0",
      dataGaps: []
    }).operatingProjection as OperatingProjectionAggregateReadModel;
    projection.relationshipTotals = [
      {
        relationship: "inside",
        label: "表内合同",
        contractCommitmentCents: "15000000",
        contractCommitmentYuan: "150000.0000",
        knownContractCommitmentYuan: "150000.0000",
        unknownContractCommitmentCount: 0,
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0",
        interSubjectBalanceCents: "0",
        interSubjectReceivableCents: "0",
        interSubjectPayableCents: "0"
      },
      {
        relationship: "upward",
        label: "对上合同",
        contractCommitmentCents: "90000000",
        contractCommitmentYuan: "900000.0000",
        knownContractCommitmentYuan: "900000.0000",
        unknownContractCommitmentCount: 0,
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: "0",
        interSubjectBalanceCents: "0",
        interSubjectReceivableCents: "0",
        interSubjectPayableCents: "0"
      }
    ];

    const overview = buildExecutiveProjectOverview(projection, [
      { id: "project-a", code: "P-A", name: "一号项目" }
    ]);

    expect(overview.summary.contractAmountCents).toBe("15000000");
    expect(overview.summary.contractAmountYuan).toBe("150000.0000");
    expect(overview.summary.knownContractAmountYuan).toBe("150000.0000");
    expect(overview.summary.unknownContractCount).toBe(0);
  });

  it("preserves V2 *Yuan fields on executive overview when *Cents are null for 4-decimal projects", () => {
    const v2Projection = {
      schema: "operating_projection/V2",
      numericProtocolVersion: 2,
      scope: { kind: "projects", projectCount: 2, projectIds: ["p1", "p2"] },
      asOf: { businessDate: "2026-12-20" },
      integrity: { statusLabel: "完整", notices: [] },
      commitments: {
        contractCommitmentCents: null,
        contractCommitmentYuan: "500000.1234",
        knownContractCommitmentYuan: "500000.1234",
        unknownContractCommitmentCount: 0
      },
      operating: {
        confirmedIncomeCents: null,
        confirmedIncomeYuan: "123456.7890",
        confirmedCostCents: null,
        confirmedCostYuan: "80000.2500",
        payableCents: "1500000"
      },
      profitAndLoss: {
        currentOperatingProfitCents: null,
        currentOperatingProfitYuan: "43456.5390"
      },
      actualFunds: {
        confirmedProjectInflowsCents: "10000000",
        confirmedProjectOutflowsCents: "6000000",
        netProjectCashPositionCents: "4000000"
      },
      distribution: { cashCeilingCents: "2500000" },
      evidence: { gapFactCount: 0 }
    } as unknown as Parameters<typeof buildExecutiveProjectOverview>[0];

    const overview = buildExecutiveProjectOverview(v2Projection, [
      { id: "p1", code: "P-1", name: "项目一" }
    ]);
    expect(overview.summary.confirmedIncomeCents).toBeNull();
    expect(overview.summary.confirmedIncomeYuan).toBe("123456.7890");
    expect(overview.summary.confirmedCostCents).toBeNull();
    expect(overview.summary.confirmedCostYuan).toBe("80000.2500");
    expect(overview.summary.currentOperatingProfitCents).toBeNull();
    expect(overview.summary.currentOperatingProfitYuan).toBe("43456.5390");
    expect(overview.summary.actualPaidCents).toBe("6000000");

    const v2WithCumulative = {
      ...v2Projection,
      actualFunds: {
        ...v2Projection.actualFunds,
        cumulativePaidCents: "9500000"
      }
    } as unknown as Parameters<typeof buildExecutiveProjectOverview>[0];
    const overviewWithCumulative = buildExecutiveProjectOverview(v2WithCumulative, [
      { id: "p1", code: "P-1", name: "项目一" }
    ]);
    expect(overviewWithCumulative.summary.actualPaidCents).toBe("9500000");
  });
});

describe("project-operating V2 dashboard formatters and drilldown helpers", () => {
  it("formats fixed, mixed uncapped, uncapped-only, 4-decimal, and legacy contract amounts", () => {
    expect(
      formatV2ContractAmount({
        amountYuan: "2888950.2900",
        knownAmountYuan: "2888950.2900",
        unknownCount: 0,
        fallbackCents: "288895029"
      })
    ).toBe("¥2,888,950.29");

    expect(
      formatV2ContractAmount({
        amountYuan: null,
        knownAmountYuan: "2888950.2900",
        unknownCount: 2,
        fallbackCents: null
      })
    ).toBe("¥2,888,950.29（另含 2 份无固定总价合同）");

    expect(
      formatV2ContractAmount({
        amountYuan: null,
        knownAmountYuan: "0.0000",
        unknownCount: 2,
        fallbackCents: null
      })
    ).toBe("无固定总价（2 份）");

    expect(
      formatV2ContractAmount({
        amountYuan: "1234.5678",
        knownAmountYuan: "1234.5678",
        unknownCount: 0,
        fallbackCents: null
      })
    ).toBe("¥1,234.5678");

    expect(
      formatV2ContractAmount({
        fallbackCents: "35000000"
      })
    ).toBe("¥350,000.00");

    expect(formatV2ContractAmount({ fallbackCents: null, emptyText: "—" })).toBe("—");
  });

  it("detects upward contract commitment presence cleanly", () => {
    const baseBusiness = projectOverview({
      id: "project-a",
      code: "P-A",
      name: "一号项目",
      contractAmountCents: "0",
      settlementAmountCents: "0",
      payableAmountCents: "0",
      actualReceiptsCents: null,
      supplierRefundsCents: null,
      actualPaidCents: "0",
      approvedPendingPaymentCents: "0",
      availableFundsCents: null,
      dataGaps: []
    }).business;

    expect(hasUpwardContractCommitment(baseBusiness)).toBe(false);
    expect(
      hasUpwardContractCommitment({
        ...baseBusiness,
        upwardKnownContractAmountYuan: "0.0000",
        upwardUnknownContractCount: 0
      })
    ).toBe(false);
    expect(
      hasUpwardContractCommitment({
        ...baseBusiness,
        upwardKnownContractAmountYuan: "500000.0000",
        upwardUnknownContractCount: 0
      })
    ).toBe(true);
    expect(
      hasUpwardContractCommitment({
        ...baseBusiness,
        upwardKnownContractAmountYuan: "0.0000",
        upwardUnknownContractCount: 1
      })
    ).toBe(true);
  });

  it("sums V2 evidence knownSubtotalYuan and unknownCount instead of falling back to zero when amountCents is null", () => {
    expect(
      formatOperatingEvidenceSummary([
        {
          factCount: 3,
          amountCents: null,
          amountYuan: null,
          knownSubtotalYuan: "2888950.2900",
          unknownCount: 1
        },
        {
          factCount: 2,
          amountCents: null,
          amountYuan: "100000.0000",
          knownSubtotalYuan: "100000.0000",
          unknownCount: 0
        }
      ])
    ).toBe("5 笔 · ¥2,988,950.29（另含 1 项无固定总价）");

    expect(
      formatOperatingEvidenceSummary([
        {
          factCount: 2,
          amountCents: null,
          amountYuan: "450000.0000",
          knownSubtotalYuan: "450000.0000",
          unknownCount: 0
        },
        {
          factCount: 0,
          amountCents: "0",
          amountYuan: "0.0000",
          knownSubtotalYuan: "0.0000",
          unknownCount: 0
        }
      ])
    ).toBe("2 笔 · ¥450,000.00");

    expect(
      formatOperatingEvidenceSummary([
        { factCount: 1, amountCents: "150000" },
        { factCount: 1, amountCents: "50000" }
      ])
    ).toBe("2 笔 · ¥2,000.00");
  });

  it("formats drilldown categories, zero-settlement active contracts, historical advances, generic direct costs, and upward contracts", () => {
    expect(contractDrilldownTableColumns.map((col) => col.colKey)).toEqual([
      "contract",
      "category",
      "contractAmount",
      "settled",
      "paid",
      "unpaid",
      "approvalPending",
      "approvedPending",
      "actions"
    ]);

    const zeroSettledInside = {
      contractKey: "c-1",
      contractCode: "HT-001",
      contractName: "钢筋采购合同",
      counterpartyName: "华南钢材有限公司",
      contractKindLabel: "表内合同" as const,
      contractRelationship: "inside" as const,
      isInternalUpward: false,
      amountNature: "fixed" as const,
      contractAmountYuan: "1200000.0000",
      sourceMode: "historical_takeover" as const,
      settledCents: "0",
      paidCents: "0",
      unpaidCents: "0",
      historicalAdvanceBalanceCents: "0",
      historicalDirectCostCents: "0",
      approvalPendingRequestCents: "0",
      approvedPendingPaymentCents: "0",
      detailPath: "/合同管理/c-1"
    };
    expect(isContractDrilldownUpward(zeroSettledInside)).toBe(false);
    expect(contractDrilldownCategoryBadge(zeroSettledInside)).toEqual({
      label: "表内合同",
      theme: "primary"
    });
    expect(contractDrilldownSourceLabel(zeroSettledInside.sourceMode)).toBe("历史接管");
    expect(formatContractDrilldownAmount(zeroSettledInside)).toBe("¥1,200,000.00");
    expect(formatContractDrilldownMoneyCents(zeroSettledInside.settledCents)).toBe("¥0.00");
    expect(contractDrilldownPaidHints(zeroSettledInside)).toEqual([]);

    const advanceAndGeneric = {
      ...zeroSettledInside,
      contractKey: "c-2",
      contractRelationship: "outside" as const,
      contractKindLabel: "表外合同" as const,
      amountNature: "uncapped" as const,
      contractAmountYuan: null,
      sourceMode: "post_sign_record" as const,
      paidCents: "3500000",
      historicalAdvanceBalanceCents: "2000000",
      historicalDirectCostCents: "1500000"
    };
    expect(contractDrilldownCategoryBadge(advanceAndGeneric)).toEqual({
      label: "表外合同",
      theme: "default"
    });
    expect(contractDrilldownSourceLabel(advanceAndGeneric.sourceMode)).toBe("已签补录");
    expect(formatContractDrilldownAmount(advanceAndGeneric)).toBe("无固定总价");
    expect(contractDrilldownPaidHints(advanceAndGeneric)).toEqual([
      "含预付余额 ¥20,000.00",
      "直付期初入成本 ¥15,000.00"
    ]);

    const upwardRow = {
      ...zeroSettledInside,
      contractKey: "u-1",
      contractCode: "UP-001",
      contractName: "施工企业对上分包协议",
      contractKindLabel: "对上合同" as const,
      contractRelationship: "upward" as const,
      isInternalUpward: true,
      settledCents: "50000000",
      paidCents: "30000000",
      unpaidCents: "20000000",
      detailPath: "/合同工作台/已签补录?type=upward&projectId=proj-1"
    };
    expect(isContractDrilldownUpward(upwardRow)).toBe(true);
    expect(contractDrilldownCategoryBadge(upwardRow)).toEqual({
      label: "对上·内部往来",
      theme: "warning",
      note: "对上·内部往来（已结/已收/未收），项目合并自动抵销"
    });
  });
});

function contractOption(): ContractBusinessOptionReadModel {
  return {
    contractId: "contract-1",
    contractVersionId: "version-1",
    contractNo: "HT-001",
    contractName: "材料采购合同",
    contractTypeKey: "material_purchase",
    counterparty: "供应商",
    amountCents: "1000000",
    versionLabel: "合同 v1",
    contractStatus: "effective",
    contractStatusLabel: "已生效",
    source: "system",
    sourceLabel: "系统合同",
    takeoverLevel: null,
    takeoverStatus: null,
    takeoverStatusLabel: null,
    historicalBalanceConfirmedAt: null,
    canCreateSettlement: false,
    settlementUnavailableReason: null,
    canCreatePayment: true,
    paymentUnavailableReason: null,
    settlements: [
      {
        settlementId: "settlement-1",
        settlementNo: "JS-001",
        periodLabel: "2026-06",
        amountCents: "500000",
        payableAmountCents: "400000",
        paidAmountCents: "100000",
        status: "effective",
        statusLabel: "已生效",
        canCreatePayment: true,
        unavailableReason: null
      }
    ]
  };
}

function projectOverview(overrides: {
  id: string;
  code: string;
  name: string;
  contractAmountCents: string;
  settlementAmountCents: string;
  payableAmountCents: string;
  actualReceiptsCents: string | null;
  supplierRefundsCents: string | null;
  actualPaidCents: string;
  approvedPendingPaymentCents: string;
  availableFundsCents: string | null;
  dataGaps: string[];
}) {
  return {
    project: {
      id: overrides.id,
      code: overrides.code,
      name: overrides.name
    },
    cash: {
      actualReceiptsCents: overrides.actualReceiptsCents,
      legacyReceiptsCents: "0",
      affiliateRemittanceCents: overrides.actualReceiptsCents ?? "0",
      supplierRefundsCents: overrides.supplierRefundsCents,
      availableFundsCents: overrides.availableFundsCents,
      actualPaidCents: overrides.actualPaidCents,
      approvalPendingOccupancyCents: "0",
      approvedPendingPaymentCents: overrides.approvedPendingPaymentCents,
      financeRecordedOutflowCents: "0"
    },
    business: {
      effectiveContractAmountCents: overrides.contractAmountCents,
      effectiveSettlementAmountCents: overrides.settlementAmountCents,
      payableSettlementAmountCents: overrides.payableAmountCents,
      operatingIncomeCents: null,
      affiliateDownstreamPaymentCents: "0",
      operatingCostCents: null,
      grossProfitCents: null
    },
    upstreamFunds: {
      ownerPaymentCents: "0",
      affiliateRemittanceCents: overrides.actualReceiptsCents ?? "0",
      affiliateDeductionCents: "0",
      unreconciledReceiptDifferenceCents: "0",
      writtenCount: 0,
      oralCount: 0
    },
    counts: {
      contracts: 0,
      settlements: 0,
      payments: 0
    },
    dataGaps: overrides.dataGaps,
    operatingProjection: {
      scope: { label: "单项目口径", projectCount: 1 },
      asOf: {
        businessDate: "2026-09-11",
        readAt: "2026-09-11T00:00:00.000Z",
        retroactiveFactCount: 0
      },
      integrity: {
        statusLabel: "金额完整",
        moneyComplete: true,
        notices: []
      },
      commitments: { contractCommitmentCents: overrides.contractAmountCents },
      operating: {
        confirmedIncomeCents: "0",
        confirmedCostCents: "0",
        receivableCents: "0",
        payableCents: overrides.payableAmountCents
      },
      actualFunds: {
        constructionEnterpriseFundsCents: overrides.availableFundsCents ?? "0",
        companyProjectFundsCents: "0",
        netProjectCashPositionCents: overrides.availableFundsCents ?? "0",
        nonNegativeUsableCashStartCents: overrides.availableFundsCents ?? "0",
        confirmedProjectInflowsCents: overrides.actualReceiptsCents ?? "0",
        confirmedProjectOutflowsCents: overrides.actualPaidCents,
        companyAdvanceForProjectCents: "0",
        companyReturnableToProjectCents: "0",
        interSubjectBalanceCents: "0"
      },
      restrictions: {
        estimatedClearingExpenseCents: "0",
        necessaryExpenseReserveCents: "0",
        projectDisputedFundsCents: "0",
        constructionEnterpriseFrozenFundsCents: "0",
        openPendingReconciliationGrossCents: "0",
        openCoveredReconciliationCents: "0",
        openUncoveredReconciliationCents: "0",
        continuedWithheldRetainedCents: "0",
        temporaryProfitDistributionCents: "0",
        relationshipCompletenessLabel: "完整"
      },
      profitAndLoss: {
        currentOperatingProfitCents: "0",
        estimatedClearingExpenseCents: "0",
        currentEstimatedProfitCents: "0",
        finalConfirmedProfitCents: "0",
        finalConfirmable: true
      },
      distribution: {
        cashCeilingCents: overrides.availableFundsCents,
        projectedProfitCeilingCents: "0",
        currentDistributableProfitCents: "0"
      },
      evidence: {
        A: { factCount: 0, amountCents: "0" },
        B: { factCount: 0, amountCents: "0" },
        C: { factCount: 0, amountCents: "0" },
        gapFactCount: 0,
        gapAmountCents: "0"
      },
      sources: []
    }
  };
}
