import { Prisma } from "@prisma/client";
import { offlinePaidBackfillProjectionFacts, type ActiveOfflinePaidBackfillRow } from "./offline-paid-backfill-projection";
import { reduceOperatingProjection } from "./operating-projection.reducer";
import { summarizeContractInvoiceReceiptsByContractIds } from "../contract-invoice-receipt/contract-invoice-receipt.summary";
import { CounterpartyStatementService } from "../statements/counterparty-statement.service";
import { contractProxyPaidForContract } from "../contract-ledger/contract-proxy-capacity";
import { FinanceReportsService } from "../finance-reports/finance-reports.service";
import { sumContractDueAllocatedCentsForSettlement } from "../payment/payment-request-capacity";
import { PaymentReadService } from "../payment/payment-read.service";
import { SettlementReadService } from "../settlement/settlement-read.service";
import { ContractRelationshipLedgerService } from "../contract-ledger/contract-relationship-ledger.service";
import { HistoryExpenseService } from "../history-expense/history-expense.service";
import {
  buildExpenseClaimVoidRemainingOperatingSnapshot,
  ExpenseClaimApprovalOperatingSourceAdapter
} from "../expense-claim/expense-claim-operating-source.adapter";
import { rejectedApprovalCorrectionWorkItems } from "../me/rejected-approval-work-items";
import { startedAdditionalIndependentWorkItems } from "../me/started-independent-work-items";
import { MeService } from "../me/me.service";
import { buildFundAccountHistoryDetails } from "../fund-account/fund-account-history-details";
import { projectInternalBankLedger } from "../fund-account/internal-bank-ledger.service";
import { readProjectionLedgerWatermark } from "./projection-snapshot-cache";

describe("Audit PR-3A: Backend Money P2 fixes", () => {
  it("M-3: non-participating company post_opening_deduct offline backfill does not leak into historicalOpeningPaidCents", () => {
    const project = { id: "proj-1", code: "JG-001", name: "测试项目" };
    const memberships = [
      {
        projectId: "proj-1",
        companyEntityId: "co-part",
        companyNameSnapshot: "参与公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        endedAt: null
      }
    ];
    const nonPartPostOpening: ActiveOfflinePaidBackfillRow = {
      id: "bf-nonpart-1",
      code: "BL-001",
      projectId: "proj-1",
      businessType: "expense_reimbursement",
      accountKind: "company",
      accountNameSnapshot: "非参与公司户",
      companyEntityId: "co-other",
      companyNameSnapshot: "非参与公司",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: 180_000n,
      loanOffsetAmountCents: 0n,
      costCategoryCode: "project_daily_expense",
      payeeName: "李四",
      summary: "非参与公司垫付补录",
      confirmedAt: new Date("2026-12-09T08:00:00.000Z")
    };
    const includedOpening: ActiveOfflinePaidBackfillRow = {
      ...nonPartPostOpening,
      id: "bf-inc-1",
      code: "BL-002",
      openingTreatment: "included_in_opening",
      paidAmountCents: 50_000n
    };
    const facts = [
      ...offlinePaidBackfillProjectionFacts(nonPartPostOpening, project, memberships),
      ...offlinePaidBackfillProjectionFacts(includedOpening, project, memberships)
    ];
    const view = reduceOperatingProjection({
      scope: { kind: "project", projectIds: ["proj-1"], projectId: "proj-1" },
      readAt: "2026-12-10T00:00:00.000Z",
      cutoffAt: "2026-12-10T00:00:00.000Z",
      facts,
      riskByProject: []
    });
    expect(view.operating.confirmedCostCents).toBe("230000");
    expect(view.actualFunds.historicalOpeningPaidCents).toBe("50000");
  });

  it("M-4: invoice summary excludes historicalInvoicedCents when cutoffEnd < historicalBalanceConfirmedAt", async () => {
    const client = {
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-1",
            contractId: "c-1",
            historicalInvoicedCents: 500_000n,
            historicalBalanceConfirmedAt: new Date("2026-06-15T00:00:00.000Z")
          }
        ])
      },
      contractInvoiceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const beforeCutoff = await summarizeContractInvoiceReceiptsByContractIds(client as never, ["c-1"], {
      cutoffEnd: new Date("2026-05-31T15:59:59.999Z")
    });
    expect(beforeCutoff.get("c-1")?.historicalInvoicedCents).toBe(0n);
    expect(beforeCutoff.get("c-1")?.totalInvoicedCents).toBe(0n);

    const afterCutoff = await summarizeContractInvoiceReceiptsByContractIds(client as never, ["c-1"], {
      cutoffEnd: new Date("2026-06-30T15:59:59.999Z")
    });
    expect(afterCutoff.get("c-1")?.historicalInvoicedCents).toBe(500_000n);
    expect(afterCutoff.get("c-1")?.totalInvoicedCents).toBe(500_000n);
  });

  it("M-4 & M-6: counterparty statement keeps legacy settlement without periodEnd even after updatedAt changes, and includes ContractProxyExecution", async () => {
    const prisma = {
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "p-1",
          code: "HT-001",
          temporaryCode: null,
          name: "劳务分包合同",
          counterparty: "乙方劳务",
          companyEntityName: "我方公司",
          voidedAt: null,
          ownerUserId: "u-1"
        })
      },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "cv-1",
          contractId: "c-1",
          versionNo: 1,
          status: "effective",
          amountCents: 1_000_000n,
          amountYuan: null,
          numericProtocolVersion: 1,
          amountLimitType: "fixed",
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "我方公司",
          effectiveAt: new Date("2026-01-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            contractId: "c-1",
            versionNo: 1,
            status: "effective",
            amountCents: 1_000_000n,
            amountYuan: null,
            numericProtocolVersion: 1,
            amountLimitType: "fixed",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方公司",
            effectiveAt: new Date("2026-01-01T00:00:00.000Z")
          }
        ])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "p-1", name: "测试项目", code: "XM-001" })
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-1",
            code: "JS-001",
            periodLabel: "第1期",
            status: "effective",
            amountCents: 500_000n,
            payableAmountCents: 500_000n,
            periodStart: null,
            periodEnd: null,
            sourceType: "system",
            sourceTakeoverId: null,
            preparedByUserId: "u-1",
            createdAt: new Date("2026-03-10T00:00:00.000Z"),
            updatedAt: new Date("2026-12-20T00:00:00.000Z")
          }
        ])
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cpe-1",
            entryKind: "payment",
            amountCents: 120_000n,
            sourceRef: "settlement:set-1",
            occurredAt: new Date("2026-04-01T00:00:00.000Z"),
            createdAt: new Date("2026-04-01T00:00:00.000Z"),
            reason: "跨主体受控代付",
            frozenSource: { actualPayer: { name: "代付公司" }, reference: "JS-001" }
          },
          {
            id: "cpe-ref-1",
            entryKind: "refund",
            amountCents: 20_000n,
            sourceRef: "settlement:set-1",
            occurredAt: new Date("2026-04-10T00:00:00.000Z"),
            createdAt: new Date("2026-04-10T00:00:00.000Z"),
            reason: "代付多付退回",
            frozenSource: { actualPayer: { name: "代付公司" }, reference: "JS-001" }
          }
        ])
      },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      contractInvoiceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fin", projectId: null, userId: "u-fin", position: { key: "finance_director" } }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
      assertProjectAccess: jest.fn().mockResolvedValue(undefined)
    };
    const service = new CounterpartyStatementService(
      prisma as never,
      visibility as never,
      { record: jest.fn() } as never
    );

    const model = await service.getStatement(
      "c-1",
      { id: "u-fin", name: "财务主管", phone: "13800000001", sessionVersion: 1 },
      { asOfDate: "2026-05-01" }
    );
    expect(model.summary.cumulativeEffectiveSettlementCents).toBe("500000");
    expect(model.summary.cumulativePaidCents).toBe("100000");
    expect(model.summary.refundedCents).toBe("20000");
    expect(model.summary.payableUnpaidCents).toBe("400000");
    expect(model.payments.map((p) => p.amountCents)).toEqual(
      expect.arrayContaining(["120000", "-20000"])
    );
  });

  it("M-16: contractProxyPaidForContract covers contract-level and signed_settlement sourceRefs", async () => {
    const tx = {
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "s-1" }]) },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([{ id: "ss-1" }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([{ id: "cv-1" }]) },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          { entryKind: "payment", amountCents: 10_000n, sourceRef: "contract:c-1", frozenSource: {} },
          { entryKind: "payment", amountCents: 25_000n, sourceRef: "signed_settlement:ss-1", frozenSource: {} },
          { entryKind: "refund", amountCents: 5_000n, sourceRef: "signed_settlement:ss-1", frozenSource: {} }
        ])
      }
    };
    const total = await contractProxyPaidForContract(tx as never, "c-1");
    expect(total).toBe(30_000n);
  });

  it("M-6: FinanceReportsService Table 1 includes confirmed unlinked ContractProxyExecution", async () => {
    const tx = {
      $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fin", name: "财务主管", isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "pos-1", projectId: null, position: { key: "finance_director" } }
        ])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "项目一", isActive: true }]) },
      businessParty: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", projectId: "p-1", code: "HT-1", temporaryCode: null, name: "合同1", counterparty: "供应商甲", companyEntityName: "我方", voidedAt: null }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            contractId: "c-1",
            versionNo: 1,
            status: "effective",
            amountCents: 200_000n,
            amountYuan: null,
            numericProtocolVersion: 1,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方",
            effectiveAt: new Date("2026-01-01T00:00:00.000Z")
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "s-1", contractId: "c-1", code: "JS-1", periodLabel: "1期", status: "effective", amountCents: 200_000n, payableAmountCents: 200_000n, sourceType: "system", sourceTakeoverId: null }
        ])
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cpe-1", entryKind: "payment", amountCents: 80_000n, sourceRef: "settlement:s-1", frozenSource: {} }
        ])
      },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      contractInvoiceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractLegacyDebtOffset: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceAccount: { findMany: jest.fn().mockResolvedValue([]) },
      supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnPayment: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: async <T>(fn: (client: unknown) => Promise<T>) => fn(tx)
    };
    const service = new FinanceReportsService(
      prisma as never,
      {} as never,
      {} as never,
      { record: jest.fn() } as never
    );

    const report = await service.getCounterpartiesReport("u-fin", { projectId: "p-1" } as never);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]?.paidCashYuan).toBe("800.00");
    expect(report.rows[0]?.unpaidPayableYuan).toBe("1200.00");
  });

  it("M-8: V2 contract amounts read amountYuan instead of amountCents=0n in rejected, started, and MeService work items", async () => {
    const now = new Date("2026-12-20T00:00:00.000Z");
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ai-v2",
            businessType: "contract_version",
            businessId: "cv-v2",
            status: "rejected",
            applicantUserId: "u-1",
            updatedAt: now,
            createdAt: now
          }
        ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { approvalInstanceId: "ai-v2", action: "reject", comment: "修改金额", actorUserId: "u-gm", createdAt: now }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-v2",
            contractId: "c-v2",
            status: "draft",
            numericProtocolVersion: 2,
            contractGovernanceVersion: 1,
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("12345.6700"),
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方",
            updatedAt: now
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-v2", projectId: "p-1", code: "HT-V2", temporaryCode: null, name: "V2合同", counterparty: "乙方", companyEntityName: "我方", ownerUserId: "u-1", voidedAt: null }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-gm", name: "总经理" }]) }
    };
    const rejected = await rejectedApprovalCorrectionWorkItems(
      prisma as never,
      "u-1",
      new Map([["p-1", "项目一"]]),
      now
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.amountText).toBe("12345.67 元");

    const startedPrisma = {
      contract: prisma.contract,
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-v2-arch",
            contractId: "c-v2",
            status: "pending_archive_confirm",
            numericProtocolVersion: 2,
            contractGovernanceVersion: 1,
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("8888.5000"),
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方",
            updatedAt: now
          }
        ])
      },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractV2ArchiveReview: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const started = await startedAdditionalIndependentWorkItems({
      prisma: startedPrisma as never,
      userId: "u-1",
      projectNameById: new Map([["p-1", "项目一"]]),
      evaluatedAt: now,
      projectOverviewProjectSet: new Set(["p-1"])
    });
    expect(started.find((i) => i.businessId === "cv-v2-arch")?.amountText).toBe("¥8,888.50");

    const meSvc = new MeService({} as never, {} as never) as unknown as {
      contractVersionAmountText(v: Record<string, unknown>): string;
    };
    expect(
      meSvc.contractVersionAmountText({
        numericProtocolVersion: 2,
        amountCents: 0n,
        amountYuan: new Prisma.Decimal("54321.1000")
      })
    ).toBe("¥54,321.10");
    expect(
      meSvc.contractVersionAmountText({
        numericProtocolVersion: 2,
        amountCents: 0n,
        amountYuan: null
      })
    ).toBe("预计金额待明确");
  });

  it("M-9: known -> unknown -> known balance correction preserves delta and reconciles internal bank ledger with zero drift", async () => {
    const regBase = {
      accountId: "acc-1",
      status: "confirmed",
      previousRegistrationId: null,
      approvalInstanceId: null,
      coveredExecutionIds: [],
      transferId: null,
      evidenceReference: "凭证",
      reconciliationNote: "核对",
      reason: "更正",
      idempotencyKey: "k-1",
      payloadFingerprint: "fp-1",
      createdByUserId: "u-1",
      confirmedByUserId: "u-1",
      reviewNote: null,
      closedByUserId: null,
      closedAt: null,
      closeReason: null,
      sources: []
    };
    const reg1 = {
      ...regBase,
      id: "reg-1",
      kind: "opening",
      version: 1,
      balanceYuan: new Prisma.Decimal("1000.0000"),
      asOfDate: "2026-01-01",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      confirmedAt: new Date("2026-01-01T00:00:00Z")
    };
    const reg2 = {
      ...regBase,
      id: "reg-2",
      kind: "correction",
      version: 2,
      balanceYuan: null,
      asOfDate: "2026-01-05",
      createdAt: new Date("2026-01-05T00:00:00Z"),
      confirmedAt: new Date("2026-01-05T00:00:00Z")
    };
    const reg3 = {
      ...regBase,
      id: "reg-3",
      kind: "correction",
      version: 3,
      balanceYuan: new Prisma.Decimal("1500.0000"),
      asOfDate: "2026-01-10",
      createdAt: new Date("2026-01-10T00:00:00Z"),
      confirmedAt: new Date("2026-01-10T00:00:00Z")
    };
    const emptyFind = { findMany: jest.fn().mockResolvedValue([]) };
    const tx = {
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "财务主管" }]) },
      project: emptyFind,
      companyEntity: { findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "测试公司" }]) },
      registeredPaymentFunding: emptyFind,
      registeredOperationalPayment: emptyFind,
      employeeProjectLoanEntry: emptyFind,
      fundAccountTransfer: emptyFind,
      registeredFundAdvanceReceipt: emptyFind,
      registeredPrincipalReturnPayment: emptyFind,
      principalRepaymentBackfillRecord: emptyFind,
      outboundLoan: emptyFind,
      outboundLoanDisbursement: emptyFind,
      outboundLoanRepayment: emptyFind,
      registeredCompanyTransferExecution: emptyFind,
      companyBankFeeRecord: emptyFind,
      projectCashReturnRegistration: emptyFind,
      nonOperatingIncomeRegistration: emptyFind,
      offlinePaidBackfillRecord: emptyFind,
      companyPoolReceipt: emptyFind,
      paymentExecutionRefund: emptyFind,
      approvalActionLog: emptyFind
    };

    const result = await buildFundAccountHistoryDetails({
      tx: tx as never,
      persisted: [
        {
          id: "acc-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          registrations: [reg1, reg2, reg3]
        } as never
      ],
      allAccountNames: undefined,
      scopes: [
        {
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          name: "测试公司",
          active: true,
          custodianLabel: "财务主管"
        }
      ] as never,
      companies: [{ id: "co-1", name: "测试公司", isActive: true }] as never,
      availableByAccount: new Map([
        ["acc-1", { availableYuan: new Prisma.Decimal("1500.0000"), heldTransferYuan: new Prisma.Decimal("0.0000") }]
      ]) as never,
      approvalLogs: [],
      actorName: () => "财务主管",
      validPending: new Set<string>(),
      reviewable: new Set<string>(),
      reviewerAvailable: true,
      roles: ["finance_director"],
      actorUserId: "u-1"
    });

    const ledgerEntries = result.ledgerEntriesByScope.get("company:co-1") ?? [];
    const reg3Entry = ledgerEntries.find((e) => e.registrationId === "reg-3");
    expect(reg3Entry?.changeYuan).toBe("+500.0000");
    expect(reg3Entry?.balanceAfterYuan).toBe("1500.0000");

    const snapshot = projectInternalBankLedger({
      accounts: [
        {
          scopeKey: "company:co-1",
          accountName: "测试公司",
          accountKind: "company",
          companyEntityId: "co-1",
          active: true,
          custodianLabel: "财务主管",
          liveAvailableBalanceYuan: "1500.0000",
          heldTransferAmountYuan: "0.0000",
          registrations: [reg1, reg2, reg3].map((r) => ({
            id: r.id,
            kind: r.kind,
            status: r.status,
            version: r.version,
            asOfDate: r.asOfDate,
            balanceYuan: r.balanceYuan === null ? null : r.balanceYuan.toFixed(4),
            sources: []
          })),
          ledgerEntries: ledgerEntries.map((e) =>
            e.registrationId === "reg-3" ? { ...e, changeYuan: null } : e
          )
        }
      ],
      projects: [],
      asOfDate: null
    });
    expect(snapshot.response.physicalTotalBalanceYuan).toBe("1500.00");
    expect(snapshot.response.poolComponents.balanceCorrectionDeltaYuan).toBe("500.00");
    expect(snapshot.response.reconciliation.reconciliationDiffYuan).toBe("0.00");
  });

  it("M-10: SettlementReadService counts projectProxyPayment + ContractProxyExecution in legacy settlement occupancy", async () => {
    const prisma = {
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ settlementId: "set-1", amountCents: 30_000n }])
      },
      contractProxyExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cpe-1", entryKind: "payment", amountCents: 20_000n, sourceRef: "settlement:set-1", frozenSource: {} }
        ])
      }
    };
    const svc = new SettlementReadService(prisma as never) as unknown as {
      paymentActivityForSettlement(id: string): Promise<{ requestedAmountCents: bigint; paidAmountCents: bigint }>;
      requestedAmountBySettlementIds(ids: string[]): Promise<Map<string, bigint>>;
    };
    const activity = await svc.paymentActivityForSettlement("set-1");
    expect(activity.requestedAmountCents).toBe(50_000n);
    expect(activity.paidAmountCents).toBe(50_000n);

    const map = await svc.requestedAmountBySettlementIds(["set-1"]);
    expect(map.get("set-1")).toBe(50_000n);
  });

  it("M-12: sumContractDueAllocatedCentsForSettlement deducts linked refunds and downward corrections proportionally", async () => {
    const tx = {
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-1", allocationType: "contract_due_payment", amountCents: 60_000n }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", amountCents: 100_000n }])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountCents: 20_000n }])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([{ paymentExecutionId: "exec-1", amountDeltaCents: -10_000n }])
      }
    };
    const allocated = await sumContractDueAllocatedCentsForSettlement(tx as never, "set-1");
    expect(allocated).toBe(42_000n);
  });

  it("M-13 & M-14: PaymentReadService executionCoverages deducts refunds", () => {
    const svc = new PaymentReadService({} as never) as unknown as {
      executionCoverages: (
        code: string,
        executions: Array<{ id: string; amountCents: bigint; paidAt: Date }>,
        financeRecords: Array<{ amountCents: bigint }>,
        evidenceFiles: unknown[],
        corrections: unknown[],
        refunds: Array<{ paymentExecutionId: string; amountCents: bigint }>
      ) => Array<{ paidAmount: string; unrecordedAmount: string }>;
    };
    const coverages = svc.executionCoverages(
      "FK-001",
      [{ id: "ex-1", amountCents: 100_000n, paidAt: new Date("2026-06-01T00:00:00Z") }],
      [{ amountCents: 70_000n }],
      [],
      [],
      [{ paymentExecutionId: "ex-1", amountCents: 30_000n }]
    );
    expect(coverages[0]?.paidAmount).toContain("¥700.00");
    expect(coverages[0]?.paidAmount).toContain("已退 ¥300.00");
    expect(coverages[0]?.unrecordedAmount).toBe("¥0.00");
  });

  it("M-15: ContractRelationshipLedgerService preserves V2 4-decimal documentAmountCents with supplement and filters receipts reversal by confirmed+impactKind", async () => {
    const reversalFindMany = jest.fn().mockResolvedValue([
      {
        id: "rev-1",
        impacts: [
          { impactKind: "company_project_funds_decrease", direction: "decrease", amountCents: 10_000n },
          { impactKind: "payable_decrease", direction: "decrease", amountCents: 99_999n }
        ]
      }
    ]);
    const tx = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", code: "XM-1", name: "项目一" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-v2", projectId: "p-1", code: "HT-V2", temporaryCode: null, name: "四位直签", counterparty: "乙方", companyEntityName: "我方", voidedAt: null, ownerUserId: "u-1", createdAt: new Date("2026-01-01T00:00:00Z") }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-v2",
            contractId: "c-v2",
            versionNo: 1,
            status: "effective",
            numericProtocolVersion: 2,
            amountCents: 0n,
            amountYuan: new Prisma.Decimal("100.0054"),
            amountLimitType: "fixed",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityNameSnapshot: "我方",
            effectiveAt: new Date("2026-01-02T00:00:00Z"),
            createdAt: new Date("2026-01-01T00:00:00Z")
          }
        ])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "chg-1",
            contractId: "c-v2",
            baseVersionId: "cv-v2",
            status: "approved",
            amountDeltaYuan: new Prisma.Decimal("50.0000"),
            reviewedAt: new Date("2026-02-01T00:00:00Z")
          }
        ])
      },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) },
      upwardContractAmountRevision: { findMany: jest.fn().mockResolvedValue([]) },
      projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectOwnerContractSupplement: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办" }]) },
      operatingFact: {
        findMany: jest.fn().mockImplementation((args: { where?: { direction?: string } }) => {
          if (args.where?.direction === "inflow") {
            return Promise.resolve([
              {
                id: "bank-1",
                projectId: "p-1",
                amountCents: 50_000n,
                occurredAt: new Date("2026-03-01T00:00:00Z"),
                recordedAt: new Date("2026-03-01T00:00:00Z"),
                affiliateNameSnapshot: "业主",
                payeeSubjectId: "co-1",
                impacts: [{ id: "imp-in-1", impactKind: "company_project_funds_increase", direction: "increase", amountCents: 50_000n }]
              }
            ]);
          }
          return reversalFindMany(args);
        })
      },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: async <T>(fn: (c: unknown) => Promise<T>) => fn(tx) };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p-1"]),
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p-1", ["finance_director"]]])),
      effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["p-1", ["finance_director"]]]))
    };
    const svc = new ContractRelationshipLedgerService(prisma as never, visibility as never);

    const contractsRes = await svc.list("u-1", { section: "contracts", projectId: "p-1", asOf: "2026-12-31" });
    expect(contractsRes.rows[0]?.documentAmountCents).toBe("10001");
    expect(contractsRes.rows[0]?.documentAmountYuan).toBe("100.0054");

    const receiptsRes = await svc.list("u-1", { section: "receipts", projectId: "p-1", asOf: "2026-12-31" });
    expect(reversalFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "confirmed" })
      })
    );
    expect(receiptsRes.rows[0]?.amountCents).toBe("40000");
  });

  it("M-17: HistoryExpenseService includes paid row with null paidAmountYuan in summary.paidAmountCents", async () => {
    const batch = {
      id: "batch-paid-null",
      projectId: "p-1",
      batchNo: "LSFY-001",
      sourceFileId: null,
      sourceFileName: null,
      status: "under_review",
      revision: 1,
      importFingerprint: "fp-paid-null",
      totalRows: 1,
      createdByUserId: "u-1",
      createdAt: new Date("2026-06-01T00:00:00Z"),
      activatedAt: null,
      rows: [
        {
          id: "row-1",
          rowNo: 1,
          businessRef: "REF-1",
          occurredAt: new Date("2026-05-01T00:00:00Z"),
          amountCents: 88_000n,
          valuesSnapshot: { paymentStatus: "paid", costCategoryCode: "material", paidAmountYuan: "" },
          reviewStatus: "verified",
          reviewConclusion: null,
          duplicateStatus: "none",
          duplicateNote: null,
          revision: 1,
          generatedFactId: null,
          issues: []
        }
      ],
      confirmations: [],
      activation: null
    };
    const prisma = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "p-1", operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00Z") }) },
      operatingTakeoverBatch: { findFirst: jest.fn().mockResolvedValue(batch) }
    };
    const svc = new HistoryExpenseService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      { record: jest.fn() } as never,
      {} as never
    );
    const detail = await svc.detail("p-1", "batch-paid-null", "u-1");
    expect(detail.rows[0]?.paidAmountCents).toBe("88000");
    expect(detail.summary.paidAmountCents).toBe("88000");
  });

  it("M-18: expense-claim voidRemaining preserves original line procurement cost categories proportionally while conserving total cost", () => {
    const adapter = new ExpenseClaimApprovalOperatingSourceAdapter();
    const snapshot = buildExpenseClaimVoidRemainingOperatingSnapshot({
      claim: {
        id: "claim-1",
        code: "BX-001",
        claimType: "reimbursement",
        projectId: "p-1",
        companyEntityId: "co-1",
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null,
        actualPurchaseBatchId: null,
        incidentalExpenseCategory: null,
        applicantUserId: "u-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: null,
        payeeNameSnapshot: "张三"
      },
      originalFact: {
        id: "of-1",
        operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "施工方",
        affiliateCreditCodeSnapshot: null
      },
      voidedCents: 30_000n,
      actorUserId: "u-fin",
      reason: "短结清",
      confirmedAt: new Date("2026-06-10T00:00:00Z"),
      reimbursementLines: [
        { expenseCategory: "零星材料", amountCents: 60_000n },
        { expenseCategory: "零星机械", amountCents: 40_000n }
      ]
    });
    const mapped = adapter.toOperatingFactInput(snapshot);
    const costImpacts = mapped.input.impacts.filter((i) => i.impactKind === "confirmed_cost");
    expect(costImpacts).toHaveLength(2);
    expect(costImpacts.find((i) => i.costCategoryCode === "material")?.amountCents).toBe(18_000n);
    expect(costImpacts.find((i) => i.costCategoryCode === "machinery_and_rental")?.amountCents).toBe(12_000n);
    expect(costImpacts.reduce((s, i) => s + (i.amountCents ?? 0n), 0n)).toBe(30_000n);
  });

  it("S-17: readProjectionLedgerWatermark changes digest when ContractLegacyDebtOffset watermark changes", async () => {
    const readAt = new Date("2026-12-10T10:00:00Z");
    const makeTx = (legacyDebtOffsetWm: string) => ({
      $queryRaw: jest.fn(async (query: Prisma.Sql) => {
        if (query.strings.join(" ").includes('AS "watermarkSchema"')) {
          return [{ watermarkSchema: "jg_proj_wm_v1", legacyDebtOffsetWm }];
        }
        return [];
      })
    });
    const before = await readProjectionLedgerWatermark(makeTx("0:0::::") as never, {
      projectIds: ["p-1"],
      cutoffAt: readAt,
      readAt,
      includeDetailTables: false
    });
    const after = await readProjectionLedgerWatermark(
      makeTx("1:1:2026-12-10T09:00:00Z:2026-12-10T09:00:00Z:2026-12-10T09:00:00Z:") as never,
      {
        projectIds: ["p-1"],
        cutoffAt: readAt,
        readAt,
        includeDetailTables: false
      }
    );
    expect(before).not.toBeNull();
    expect(after).not.toBe(before);
  });
});
