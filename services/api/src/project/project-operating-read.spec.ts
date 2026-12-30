import { getOperatingFundsOverview } from "./project-operating-read";

describe("project-operating-read contract takeover drilldown seam", () => {
  it("selects takeoverLevel and historicalProxyPaidCents and forwards all confirmedTakeover fields into mergeContractDrilldown", async () => {
    const contractTakeoverFindMany = jest.fn().mockResolvedValue([
      {
        id: "tk-generic-none",
        contractId: "contract-generic",
        contractVersionId: "ver-generic",
        takeoverLevel: "NONE",
        historicalSettledCents: 0n,
        historicalPaidCents: 100000n,
        historicalProxyPaidCents: 20000n,
        historicalAdvancePaidCents: 30000n,
        historicalAdvanceDeductedCents: 0n
      },
      {
        id: "tk-settlement-a",
        contractId: "contract-settlement",
        contractVersionId: "ver-settlement",
        takeoverLevel: "A",
        historicalSettledCents: 500000n,
        historicalPaidCents: 200000n,
        historicalProxyPaidCents: 50000n,
        historicalAdvancePaidCents: 100000n,
        historicalAdvanceDeductedCents: 40000n
      }
    ]);

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-1",
          code: "XM-001",
          name: "测试项目",
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "co-1",
          generalContractorCompanyEntityVersionId: "co-ver-1",
          constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectUpstreamFundFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-generic",
            code: "HT-GEN-001",
            name: "通用采购合同",
            counterparty: "甲供应商",
            source: "historical_takeover",
            contractTypeKey: "purchase_standard"
          },
          {
            id: "contract-settlement",
            code: "HT-SET-001",
            name: "劳务分包合同",
            counterparty: "乙分包商",
            source: "historical_takeover",
            contractTypeKey: "labor_subcontract"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ver-generic",
            contractId: "contract-generic",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "fixed_total",
            numericProtocolVersion: 2,
            amountCents: 300000n,
            amountYuan: "3000.0000",
            draftData: null
          },
          {
            id: "ver-settlement",
            contractId: "contract-settlement",
            versionNo: 1,
            status: "effective",
            settlementMode: "settlement_required",
            signingSubjectType: "our_company",
            amountLimitType: "fixed_total",
            numericProtocolVersion: 2,
            amountCents: 800000n,
            amountYuan: "8000.0000",
            draftData: null
          }
        ])
      },
      contractTakeover: {
        findMany: contractTakeoverFindMany
      },
      contractAdvanceAccount: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        count: jest.fn().mockResolvedValue(0)
      },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateCompanyContract: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const operatingProjection = {
      readProjectCompatibilitySnapshot: jest.fn(
        async (
          _actor: string,
          _filter: unknown,
          reader: (
            client: unknown,
            ids: string[],
            ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }
          ) => Promise<unknown>
        ) => {
          const additional = await reader(tx, ["project-1"], {
            moneyComplete: true,
            cutoffAt: new Date("2026-08-31T00:00:00.000Z"),
            readAt: new Date("2026-08-31T00:00:00.000Z")
          });
          return {
            projection: {
              asOf: "2026-08-31T00:00:00.000Z",
              integrity: { notices: [] },
              commitments: {},
              distribution: { cashCeilingCents: "0" },
              actualFunds: {
                confirmedProjectOutflowsCents: "0",
                constructionEnterprisePaidCents: "0",
                projectExternalPaidCents: "0"
              },
              operating: {
                confirmedIncomeCents: "0",
                confirmedIncomeYuan: "0.0000",
                nonOperatingIncomeCents: "0",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostCents: "0",
                confirmedCostYuan: "0.0000"
              },
              profitAndLoss: {
                currentOperatingProfitCents: "0",
                currentOperatingProfitYuan: "0.0000"
              },
              restrictions: { openUncoveredReconciliationCents: "0" },
              evidence: { gapFactCount: 0 },
              contractDrilldown: [
                {
                  contractKey: "contract-generic",
                  settledCents: "0",
                  paidCents: "0",
                  unpaidCents: "0"
                },
                {
                  contractKey: "contract-settlement",
                  settledCents: "500000",
                  paidCents: "200000",
                  unpaidCents: "300000"
                }
              ]
            },
            additional,
            canExportDetail: true
          };
        }
      )
    };

    const overview = await getOperatingFundsOverview(
      { operatingProjection: operatingProjection as never },
      "project-1",
      "actor-1"
    );

    expect(contractTakeoverFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          takeoverLevel: true,
          historicalProxyPaidCents: true,
          historicalAdvanceDeductedCents: true
        })
      })
    );

    const genericRow = overview.contractDrilldown.find(
      (row) => row.contractKey === "contract-generic"
    );
    expect(genericRow).toBeDefined();
    // NONE 级通用合同：historicalPaidCents(100000) + historicalProxyPaidCents(20000) = 120000，不双计 historicalAdvancePaidCents(30000)
    expect(genericRow?.paidCents).toBe("120000");

    const settlementRow = overview.contractDrilldown.find(
      (row) => row.contractKey === "contract-settlement"
    );
    expect(settlementRow).toBeDefined();
    // 结算类合同：projection paid(200000) + netAdvance(100000 - 40000 = 60000) + historicalProxyPaid(50000) = 310000
    expect(settlementRow?.paidCents).toBe("310000");
    expect(settlementRow?.unpaidCents).toBe("190000");
  });

  it("Wave 3A: maps cash.actualPaidCents to cumulativePaidCents, exposes historicalOpeningPaidCents, and binds affiliateDeductionCents to confirmed deductions instead of estimatedClearingExpenseCents", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-1",
          code: "JGXM-001",
          name: "测试项目",
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null,
          generalContractorCompanyEntityVersionId: null,
          constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockImplementation(async (args?: { where?: { factType?: string } }) => {
          if (args?.where?.factType === "affiliate_deduction") {
            return [
              { amountCents: 350000n, effectDirection: "increase" },
              { amountCents: 50000n, effectDirection: "decrease" }
            ];
          }
          return [];
        })
      },
      contract: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const operatingProjection = {
      readProjectCompatibilitySnapshot: jest.fn(
        async (
          _actor: string,
          _filter: unknown,
          reader: (
            client: unknown,
            ids: string[],
            ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }
          ) => Promise<unknown>
        ) => {
          const additional = await reader(tx, ["project-1"], {
            moneyComplete: true,
            cutoffAt: new Date("2026-12-27T00:00:00.000Z"),
            readAt: new Date("2026-12-27T00:00:00.000Z")
          });
          return {
            projection: {
              asOf: "2026-12-27T00:00:00.000Z",
              integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
              commitments: {},
              distribution: { cashCeilingCents: "2324305100" },
              actualFunds: {
                confirmedProjectInflowsCents: "5328241408",
                confirmedProjectOutflowsCents: "10402300",
                historicalOpeningPaidCents: "2069464101",
                cumulativePaidCents: "2079866401",
                constructionEnterprisePaidCents: "0",
                projectExternalPaidCents: "2079866401"
              },
              operating: {
                confirmedIncomeCents: "5983487452",
                confirmedIncomeYuan: "59834874.5200",
                nonOperatingIncomeCents: "0",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostCents: "3003936308",
                confirmedCostYuan: "30039363.0800",
                payableCents: "924069907"
              },
              profitAndLoss: {
                currentOperatingProfitCents: "2979551144",
                currentOperatingProfitYuan: "29795511.4400"
              },
              restrictions: {
                estimatedClearingExpenseCents: "99999999",
                openUncoveredReconciliationCents: "0"
              },
              evidence: { gapFactCount: 0 },
              contractDrilldown: []
            },
            additional,
            canExportDetail: true
          };
        }
      )
    };

    const overview = await getOperatingFundsOverview(
      { operatingProjection: operatingProjection as never },
      "project-1",
      "actor-1"
    );

    expect(overview.cash).toMatchObject({
      actualPaidCents: "2079866401",
      historicalOpeningPaidCents: "2069464101",
      financeRecordedOutflowCents: "10402300",
      availableFundsCents: "2324305100"
    });
    // Real confirmed affiliate deductions (350000 - 50000 = 300000), NOT estimatedClearingExpenseCents (99999999)!
    expect(overview.upstreamFunds.affiliateDeductionCents).toBe("300000");
    expect(overview.projectionIntegrity.moneyComplete).toBe(true);
  });

  it("P1-A & P1-B: excludes #1009 short-closed/voided payment requests from approvedPendingPaymentCents and unifies constructionEnterprisePaid with historical affiliate opening paid + ProjectProxyPayment", async () => {
    const paymentRequestFindMany = jest.fn().mockResolvedValue([
      // Normal approved pending request: 100k approved - 40k paid = 60k pending
      {
        contractId: "c-aff-1",
        affiliateContractLedgerId: null,
        status: "partially_paid",
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: 40_000n,
        remainingWithdrawnCents: null,
        remainingVoidedAt: null
      },
      // Short-closed (voided remainder) request, even after refund lowered paidAmountCents: MUST contribute 0
      {
        contractId: "c-aff-1",
        affiliateContractLedgerId: null,
        status: "partially_paid",
        requestedAmountCents: 200_000n,
        approvedAmountCents: 200_000n,
        paidAmountCents: 50_000n,
        remainingWithdrawnCents: 120_000n,
        remainingVoidedAt: new Date("2026-12-20T00:00:00.000Z")
      },
      // Full-voided (0 paid) request: MUST contribute 0
      {
        contractId: "c-aff-1",
        affiliateContractLedgerId: null,
        status: "approved_pending_payment",
        requestedAmountCents: 80_000n,
        approvedAmountCents: 80_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: 80_000n,
        remainingVoidedAt: new Date("2026-12-21T00:00:00.000Z")
      }
    ]);

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-jgxm-001",
          code: "JGXM-001",
          name: "挂靠项目",
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null,
          generalContractorCompanyEntityVersionId: null,
          constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "proxy-1",
            paidTargetName: "下游钢材商",
            paidAt: new Date("2026-11-01T00:00:00.000Z"),
            amountCents: 50_000n,
            paymentType: "material"
          }
        ])
      },
      contract: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-aff-1",
            code: "BW-001",
            name: "表外劳务合同",
            counterparty: "劳务分包队",
            source: "historical_takeover",
            contractTypeKey: "labor_subcontract"
          },
          {
            id: "c-up-1",
            code: "DS-001",
            name: "对上分包协议",
            counterparty: "我方总公司",
            source: "historical_takeover",
            contractTypeKey: "professional_subcontract"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-aff-1",
            contractId: "c-aff-1",
            versionNo: 1,
            status: "effective",
            settlementMode: "settlement_required",
            signingSubjectType: "affiliate",
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: "挂靠施工企业",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: "3000.0000",
            draftData: { simpleTakeover: { entry: "simple_takeover" } }
          },
          {
            id: "cv-up-1",
            contractId: "c-up-1",
            versionNo: 1,
            status: "effective",
            settlementMode: "settlement_required",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方总公司",
            affiliateNameSnapshot: "挂靠施工企业",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: "1000.0000",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" },
              historicalUpwardAuthority: {
                contractRelationship: "upward",
                affiliate: { assignmentId: "as-1", businessPartyVersionId: "bpv-1", name: "挂靠施工企业" },
                companyEntityId: "co-1",
                companyEntityVersionId: "cov-1"
              }
            }
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-aff-1",
            contractId: "c-aff-1",
            contractVersionId: "cv-aff-1",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-10T00:00:00.000Z"),
            confirmedAt: new Date("2026-08-10T00:00:00.000Z"),
            historicalSettledCents: 200_000n,
            historicalPaidCents: 200_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 30_000n,
            historicalAdvanceDeductedCents: 0n
          },
          {
            id: "tk-up-1",
            contractId: "c-up-1",
            contractVersionId: "cv-up-1",
            takeoverLevel: "A",
            activatedAt: new Date("2026-08-11T00:00:00.000Z"),
            confirmedAt: new Date("2026-08-11T00:00:00.000Z"),
            historicalSettledCents: 70_000n,
            historicalPaidCents: 70_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n
          }
        ])
      },
      settlement: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(3),
        findMany: paymentRequestFindMany
      }
    };

    const operatingProjection = {
      readProjectCompatibilitySnapshot: jest.fn(
        async (
          _actor: string,
          _filter: unknown,
          reader: (
            client: unknown,
            ids: string[],
            ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }
          ) => Promise<unknown>
        ) => {
          const additional = await reader(tx, ["project-jgxm-001"], {
            moneyComplete: true,
            cutoffAt: new Date("2026-12-27T00:00:00.000Z"),
            readAt: new Date("2026-12-27T00:00:00.000Z")
          });
          return {
            projection: {
              asOf: "2026-12-27T00:00:00.000Z",
              integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
              commitments: {},
              distribution: { cashCeilingCents: "0" },
              actualFunds: {
                confirmedProjectInflowsCents: "0",
                confirmedProjectOutflowsCents: "0",
                constructionEnterprisePaidCents: "50000", // stale projection missing opening paid
                projectExternalPaidCents: "0"
              },
              operating: {
                confirmedIncomeCents: "0",
                confirmedIncomeYuan: "0.0000",
                nonOperatingIncomeCents: "0",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostCents: "0",
                confirmedCostYuan: "0.0000",
                payableCents: "0"
              },
              profitAndLoss: {
                currentOperatingProfitCents: "0",
                currentOperatingProfitYuan: "0.0000"
              },
              restrictions: { openUncoveredReconciliationCents: "0" },
              evidence: { gapFactCount: 0 },
              contractDrilldown: []
            },
            additional,
            canExportDetail: true
          };
        }
      )
    };

    const overview = await getOperatingFundsOverview(
      { operatingProjection: operatingProjection as never },
      "project-jgxm-001",
      "actor-1"
    );

    expect(paymentRequestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          remainingWithdrawnCents: true,
          remainingVoidedAt: true
        })
      })
    );
    // Only the normal request's remaining 60_000n is pending; short-closed & voided requests contribute 0!
    expect(overview.cash.approvedPendingPaymentCents).toBe("60000");
    expect(
      overview.contractDrilldown.find((r) => r.contractKey === "c-aff-1")
        ?.approvedPendingPaymentCents
    ).toBe("60000");

    // Construction enterprise paid = proxy(50k) + affiliate opening(200k+30k) + upward opening(70k) = 350k
    expect(overview.constructionEnterprisePaid).toMatchObject({
      downstreamCents: "280000",
      remittanceCents: "70000",
      paidCents: "350000"
    });
    // Unified in business.constructionEnterprisePaidCents — zero conflict!
    expect(overview.business.constructionEnterprisePaidCents).toBe("350000");
    expect(overview.business.constructionEnterprisePaidCents).toBe(
      overview.constructionEnterprisePaid.paidCents
    );
  });

  it("summarizes directPaymentUnconfirmedCostSummary accurately, deducts refunds/corrections/confirmed completions, and excludes pre-takeover historical paid (zero false positives)", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-dp",
          code: "XM-DP",
          name: "直付提醒测试项目",
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "co-1",
          generalContractorCompanyEntityVersionId: "co-ver-1",
          constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        count: jest.fn().mockResolvedValue(3),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-sys-unconfirmed",
            code: "HT-DIR-01",
            name: "系统直付未完全确认合同",
            counterparty: "甲服务商",
            source: "system",
            contractTypeKey: "general_direct_payment"
          },
          {
            id: "c-tk-preonly",
            code: "HT-TK-01",
            name: "历史接管仅期初已付直付合同",
            counterparty: "乙老服务商",
            source: "historical_takeover",
            contractTypeKey: "general_direct_payment"
          },
          {
            id: "c-sys-confirmed",
            code: "HT-DIR-02",
            name: "系统直付已完工确认合同",
            counterparty: "丙服务商",
            source: "system",
            contractTypeKey: "other"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-sys-unconfirmed",
            contractId: "c-sys-unconfirmed",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 1_000_000n,
            amountYuan: "10000.0000",
            draftData: null
          },
          {
            id: "v-tk-preonly",
            contractId: "c-tk-preonly",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 500_000n,
            amountYuan: "5000.0000",
            draftData: null
          },
          {
            id: "v-sys-confirmed",
            contractId: "c-sys-confirmed",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 500_000n,
            amountYuan: "5000.0000",
            draftData: null
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-preonly",
            contractId: "c-tk-preonly",
            contractVersionId: "v-tk-preonly",
            takeoverLevel: "NONE",
            historicalSettledCents: 0n,
            historicalPaidCents: 400_000n,
            historicalProxyPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n
          }
        ])
      },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-1",
            contractId: "c-sys-unconfirmed",
            affiliateContractLedgerId: null,
            status: "paid",
            requestedAmountCents: 500_000n,
            approvedAmountCents: 500_000n,
            paidAmountCents: 500_000n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null
          },
          {
            id: "pr-2",
            contractId: "c-sys-confirmed",
            affiliateContractLedgerId: null,
            status: "paid",
            requestedAmountCents: 300_000n,
            approvedAmountCents: 300_000n,
            paidAmountCents: 300_000n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pe-1", paymentRequestId: "pr-1", amountCents: 500_000n },
          { id: "pe-2", paymentRequestId: "pr-2", amountCents: 300_000n }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "pe-1", amountCents: 50_000n }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "pe-1", amountDeltaCents: -20_000n }
        ])
      },
      contractWorkCompletion: {
        findMany: jest.fn().mockResolvedValue([
          { contractVersionId: "v-sys-unconfirmed", amountYuan: "1000.0000" },
          { contractVersionId: "v-sys-confirmed", amountYuan: "3000.0000" }
        ])
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const operatingProjection = {
      readProjectCompatibilitySnapshot: jest.fn(
        async (
          _actor: string,
          _filter: unknown,
          reader: (
            client: unknown,
            ids: string[],
            ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }
          ) => Promise<unknown>
        ) => {
          const additional = await reader(tx, ["project-dp"], {
            moneyComplete: true,
            cutoffAt: new Date("2026-09-01T00:00:00.000Z"),
            readAt: new Date("2026-09-01T00:00:00.000Z")
          });
          return {
            projection: {
              asOf: "2026-09-01T00:00:00.000Z",
              integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
              commitments: { contractCommitmentCents: "0" },
              distribution: { cashCeilingCents: "0" },
              actualFunds: {
                confirmedProjectInflowsCents: "0",
                confirmedProjectOutflowsCents: "0",
                constructionEnterprisePaidCents: "0",
                projectExternalPaidCents: "0"
              },
              operating: {
                confirmedIncomeCents: "0",
                confirmedIncomeYuan: "0.0000",
                nonOperatingIncomeCents: "0",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostCents: "0",
                confirmedCostYuan: "0.0000",
                payableCents: "0"
              },
              profitAndLoss: {
                currentOperatingProfitCents: "0",
                currentOperatingProfitYuan: "0.0000"
              },
              restrictions: { openUncoveredReconciliationCents: "0" },
              evidence: { gapFactCount: 0 },
              contractDrilldown: []
            },
            additional,
            canExportDetail: true
          };
        }
      )
    };

    const overview = await getOperatingFundsOverview(
      { operatingProjection: operatingProjection as never },
      "project-dp",
      "actor-1"
    );

    // c-sys-unconfirmed: net paid = 500,000 - 50,000 refund - 20,000 correction = 430,000; confirmed completion = 100,000 -> unconfirmed = 330,000
    // c-tk-preonly: pre-takeover 400,000 excluded, post-takeover 0 -> excluded (zero false positive!)
    // c-sys-confirmed: paid 300,000 == confirmed completion 300,000 -> excluded!
    expect(overview.directPaymentUnconfirmedCostSummary).toEqual({
      count: 1,
      totalUnconfirmedPaidCents: "330000",
      items: [
        {
          contractId: "c-sys-unconfirmed",
          contractVersionId: "v-sys-unconfirmed",
          contractCode: "HT-DIR-01",
          contractName: "系统直付未完全确认合同",
          counterpartyName: "甲服务商",
          paidCents: "430000",
          confirmedWorkCompletionCents: "100000",
          unconfirmedPaidCents: "330000",
          detailPath: `/合同管理/${encodeURIComponent("c-sys-unconfirmed")}`
        }
      ]
    });
  });

  it("aggregates confirmed ContractWorkCompletion across v1 and v2 versions of a changed direct-payment contract in directPaymentUnconfirmedCostSummary", async () => {
    const findManyWorkCompletions = jest.fn().mockImplementation(
      async (args: { where?: { contractVersionId?: { in?: string[] }; status?: string } }) => {
        const ids = args?.where?.contractVersionId?.in ?? [];
        const allRows = [
          { contractVersionId: "v-chg-v1", amountYuan: "2000.0000" },
          { contractVersionId: "v-chg-v2", amountYuan: "1000.0000" },
          { contractVersionId: "v-full-v1", amountYuan: "4000.0000" }
        ];
        return allRows.filter((row) => ids.includes(row.contractVersionId));
      }
    );

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-mv",
          code: "XM-MV",
          name: "直付跨版本汇总测试项目",
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "co-1",
          generalContractorCompanyEntityVersionId: "co-ver-1",
          constructionEnterpriseLockedAt: new Date("2026-08-01T00:00:00.000Z"),
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-chg-partial",
            code: "HT-MV-01",
            name: "变更升版直付部分已确认合同",
            counterparty: "甲服务商",
            source: "system",
            contractTypeKey: "general_direct_payment"
          },
          {
            id: "c-chg-full",
            code: "HT-MV-02",
            name: "变更升版直付v1全额已确认合同",
            counterparty: "乙服务商",
            source: "system",
            contractTypeKey: "general_direct_payment"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          // Ordered versionNo desc (v2 before v1) just like the real query
          {
            id: "v-chg-v2",
            contractId: "c-chg-partial",
            versionNo: 2,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 1_000_000n,
            amountYuan: "10000.0000",
            draftData: null
          },
          {
            id: "v-chg-v1",
            contractId: "c-chg-partial",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 600_000n,
            amountYuan: "6000.0000",
            draftData: null
          },
          {
            id: "v-full-v2",
            contractId: "c-chg-full",
            versionNo: 2,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 600_000n,
            amountYuan: "6000.0000",
            draftData: null
          },
          {
            id: "v-full-v1",
            contractId: "c-chg-full",
            versionNo: 1,
            status: "effective",
            settlementMode: "direct_payment",
            signingSubjectType: "our_company",
            amountLimitType: "capped",
            numericProtocolVersion: 2,
            amountCents: 400_000n,
            amountYuan: "4000.0000",
            draftData: null
          }
        ])
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: {
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-mv-1",
            contractId: "c-chg-partial",
            affiliateContractLedgerId: null,
            status: "paid",
            requestedAmountCents: 500_000n,
            approvedAmountCents: 500_000n,
            paidAmountCents: 500_000n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null
          },
          {
            id: "pr-mv-2",
            contractId: "c-chg-full",
            affiliateContractLedgerId: null,
            status: "paid",
            requestedAmountCents: 400_000n,
            approvedAmountCents: 400_000n,
            paidAmountCents: 400_000n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pe-mv-1", paymentRequestId: "pr-mv-1", amountCents: 500_000n },
          { id: "pe-mv-2", paymentRequestId: "pr-mv-2", amountCents: 400_000n }
        ])
      },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      contractWorkCompletion: { findMany: findManyWorkCompletions },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const operatingProjection = {
      readProjectCompatibilitySnapshot: jest.fn(
        async (
          _actor: string,
          _filter: unknown,
          reader: (
            client: unknown,
            ids: string[],
            ctx: { moneyComplete: boolean; cutoffAt: Date; readAt: Date }
          ) => Promise<unknown>
        ) => {
          const additional = await reader(tx, ["project-mv"], {
            moneyComplete: true,
            cutoffAt: new Date("2026-09-01T00:00:00.000Z"),
            readAt: new Date("2026-09-01T00:00:00.000Z")
          });
          return {
            projection: {
              asOf: "2026-09-01T00:00:00.000Z",
              integrity: { statusLabel: "完整", moneyComplete: true, notices: [] },
              commitments: { contractCommitmentCents: "0" },
              distribution: { cashCeilingCents: "0" },
              actualFunds: {
                confirmedProjectInflowsCents: "0",
                confirmedProjectOutflowsCents: "0",
                constructionEnterprisePaidCents: "0",
                projectExternalPaidCents: "0"
              },
              operating: {
                confirmedIncomeCents: "0",
                confirmedIncomeYuan: "0.0000",
                nonOperatingIncomeCents: "0",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostCents: "0",
                confirmedCostYuan: "0.0000",
                payableCents: "0"
              },
              profitAndLoss: {
                currentOperatingProfitCents: "0",
                currentOperatingProfitYuan: "0.0000"
              },
              restrictions: { openUncoveredReconciliationCents: "0" },
              evidence: { gapFactCount: 0 },
              contractDrilldown: []
            },
            additional,
            canExportDetail: true
          };
        }
      )
    };

    const overview = await getOperatingFundsOverview(
      { operatingProjection: operatingProjection as never },
      "project-mv",
      "actor-1"
    );

    // Must query all v1+v2 versions for both direct-payment contracts
    expect(findManyWorkCompletions).toHaveBeenCalledWith({
      where: {
        contractVersionId: {
          in: expect.arrayContaining(["v-chg-v2", "v-chg-v1", "v-full-v2", "v-full-v1"])
        },
        status: "confirmed"
      },
      select: { contractVersionId: true, amountYuan: true }
    });

    // c-chg-partial: paid 500,000 - (v1 200,000 + v2 100,000) = 200,000 unconfirmed
    // c-chg-full: paid 400,000 - (v1 400,000 + v2 0) = 0 -> excluded (no false alert after v2 change!)
    expect(overview.directPaymentUnconfirmedCostSummary).toEqual({
      count: 1,
      totalUnconfirmedPaidCents: "200000",
      items: [
        {
          contractId: "c-chg-partial",
          contractVersionId: "v-chg-v2",
          contractCode: "HT-MV-01",
          contractName: "变更升版直付部分已确认合同",
          counterpartyName: "甲服务商",
          paidCents: "500000",
          confirmedWorkCompletionCents: "300000",
          unconfirmedPaidCents: "200000",
          detailPath: `/合同管理/${encodeURIComponent("c-chg-partial")}`
        }
      ]
    });
  });
});
