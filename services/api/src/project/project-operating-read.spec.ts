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
});
