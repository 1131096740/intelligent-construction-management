import { Prisma } from "@prisma/client";
import { FinanceReportsService } from "./finance-reports.service";

type MockTx = Record<string, Record<string, jest.Mock> | jest.Mock>;

function makeBaseTx(): MockTx {
  return {
    $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u-actor", name: "财务主管", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([
        { positionId: "pos-fd", projectId: null, position: { key: "finance_director" } }
      ])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
    },
    project: { findMany: jest.fn().mockResolvedValue([]) },
    businessParty: { findMany: jest.fn().mockResolvedValue([]) },
    contract: { findMany: jest.fn().mockResolvedValue([]) },
    contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
    contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
    settlement: { findMany: jest.fn().mockResolvedValue([]) },
    signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
    contractInvoiceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    temporaryContractAdvance: { findMany: jest.fn().mockResolvedValue([]) },
    temporaryContractAdvanceContractConversion: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
    invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
    contractLegacyDebtOffset: { findMany: jest.fn().mockResolvedValue([]) },
    supplierBalanceAccount: { findMany: jest.fn().mockResolvedValue([]) },
    supplierBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
    loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
    outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundAdvanceReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnPayment: { findMany: jest.fn().mockResolvedValue([]) },
    principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
    projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
    projectOwnerContractSupplement: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
    operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntityVersion: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransferOriginalDebtCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
    registeredCompanyTransferExecution: { findMany: jest.fn().mockResolvedValue([]) },
    interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
    registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) },
    contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
    fundMovementRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    generalProcurement: { findMany: jest.fn().mockResolvedValue([]) },
    actualPurchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
    bankFeeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
    projectCashReturnRegistration: { findMany: jest.fn().mockResolvedValue([]) },
    nonOperatingIncomeRegistration: { findMany: jest.fn().mockResolvedValue([]) },
    companyHistoryExpenseFact: { findMany: jest.fn().mockResolvedValue([]) },
    offlinePaidBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

function makePrisma(tx: MockTx) {
  return {
    $transaction: jest.fn(async (fn: (client: MockTx) => Promise<unknown>) => fn(tx))
  };
}

describe("PR-2B Finance Reports regression guards", () => {
  it("Table 3 Pass 7 never lets public_cash/external_channel backfill (debtorCompanyId=null) offset another company's advance debt", async () => {
    const tx = makeBaseTx();
    (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
      { id: "co-a", name: "甲公司", isActive: true },
      { id: "co-b", name: "乙公司", isActive: true }
    ]);
    // Company B received a 50,000 yuan advance from Company A (B owes A 50,000)
    (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "adv-b-owes-a",
        status: "confirmed",
        reversedAt: null,
        historicalRepaymentStatus: "unrepaid",
        companyOwned: null,
        contributorKind: "company",
        contributorKey: "company:co-a",
        contributorId: "co-a",
        amountYuan: new Prisma.Decimal("50000.0000"),
        historicalRepaidYuan: new Prisma.Decimal("0.0000"),
        receivedOn: "2026-10-01",
        createdAt: new Date("2026-10-01T00:00:00Z"),
        account: { kind: "company", companyEntityId: "co-b" }
      }
    ]);
    // Public cash / external channel backfill repaid Company A 30,000 (debtorCompanyId = null!)
    // plus a real Company B backfill of 10,000
    (tx.principalRepaymentBackfillRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "bf-public-cash",
        status: "confirmed",
        reversedAt: null,
        contributorKind: "company",
        contributorKey: "company:co-a",
        contributorId: "co-a",
        companyEntityId: null,
        amountYuan: new Prisma.Decimal("30000.0000"),
        paidOn: "2026-10-05",
        createdAt: new Date("2026-10-05T00:00:00Z"),
        account: { companyEntityId: null }
      },
      {
        id: "bf-co-b",
        status: "confirmed",
        reversedAt: null,
        contributorKind: "company",
        contributorKey: "company:co-a",
        contributorId: "co-a",
        companyEntityId: "co-b",
        amountYuan: new Prisma.Decimal("10000.0000"),
        paidOn: "2026-10-06",
        createdAt: new Date("2026-10-06T00:00:00Z"),
        account: { companyEntityId: "co-b" }
      }
    ]);

    const service = new FinanceReportsService(
      makePrisma(tx) as never,
      {
        getProjectView: jest.fn(),
        getCompanyView: jest.fn().mockResolvedValue({
          operating: {
            confirmedIncomeYuan: "0.0000",
            nonOperatingIncomeYuan: "0.0000",
            confirmedCostYuan: "0.0000",
            payableCents: "0"
          },
          profitAndLoss: { currentOperatingProfitYuan: "0.0000" },
          integrity: { moneyComplete: true }
        })
      } as never,
      { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [] }) } as never
    );

    const report = await service.getCompaniesMatrixReport("u-actor");
    const edge = report.matrix.find(
      (row) => row.debtorCompanyId === "co-b" && row.creditorCompanyId === "co-a"
    );
    // Remaining must be 50000 - 10000 = 40000 (NOT 50000 - 30000 - 10000 = 10000!)
    expect(edge?.companyAdvanceYuan).toBe("40000.00");
    expect(edge?.totalDebtYuan).toBe("40000.00");
  });

  it("Table 3 Pass 2 deducts repayments made against third-party on-behalf repayment debt", async () => {
    const tx = makeBaseTx();
    (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
      { id: "co-a", name: "甲公司", isActive: true },
      { id: "co-b", name: "乙公司", isActive: true },
      { id: "co-c", name: "丙公司", isActive: true }
    ]);
    (tx.companyTransfer as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "t-loan",
        kind: "loan",
        sourceCompanyId: "co-b",
        destinationCompanyId: "co-a",
        repaymentDebtorCompanyId: null,
        originalTransferId: null,
        originalInterEntityRelationshipId: null,
        originalOperationalPaymentId: null,
        originalProxyId: null,
        originalFundMovementRelationshipId: null
      },
      {
        id: "t-third",
        kind: "repayment",
        sourceCompanyId: "co-c",
        destinationCompanyId: "co-b",
        repaymentDebtorCompanyId: "co-a",
        originalTransferId: "t-loan",
        originalInterEntityRelationshipId: null,
        originalOperationalPaymentId: null,
        originalProxyId: null,
        originalFundMovementRelationshipId: null
      },
      {
        id: "t-repay-third",
        kind: "repayment",
        sourceCompanyId: "co-a",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a",
        originalTransferId: "t-third",
        originalInterEntityRelationshipId: null,
        originalOperationalPaymentId: null,
        originalProxyId: null,
        originalFundMovementRelationshipId: null
      }
    ]);
    (tx.registeredCompanyTransferExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
      { id: "e-1", transferId: "t-loan", status: "confirmed", amountCents: 1000000n },
      { id: "e-2", transferId: "t-third", status: "confirmed", amountCents: 1000000n },
      { id: "e-3", transferId: "t-repay-third", status: "confirmed", amountCents: 400000n }
    ]);

    const service = new FinanceReportsService(
      makePrisma(tx) as never,
      {
        getProjectView: jest.fn(),
        getCompanyView: jest.fn().mockResolvedValue({
          operating: {
            confirmedIncomeYuan: "0.0000",
            nonOperatingIncomeYuan: "0.0000",
            confirmedCostYuan: "0.0000",
            payableCents: "0"
          },
          profitAndLoss: { currentOperatingProfitYuan: "0.0000" },
          integrity: { moneyComplete: true }
        })
      } as never,
      { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [] }) } as never
    );

    const report = await service.getCompaniesMatrixReport("u-actor");
    const edgeAC = report.matrix.find(
      (row) => row.debtorCompanyId === "co-a" && row.creditorCompanyId === "co-c"
    );
    expect(edgeAC?.transferLoanYuan).toBe("6000.00"); // 10000 - 4000
    expect(
      report.matrix.find(
        (row) => row.debtorCompanyId === "co-a" && row.creditorCompanyId === "co-b"
      )
    ).toBeUndefined();
  });

  it("Counterparty ledger deduplicates legacy Settlement by normalized periodLabel against SignedContractSettlement while retaining same-number red reversals", async () => {
    const tx = makeBaseTx();
    (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
      { id: "proj-1", name: "一号项目" }
    ]);
    (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "con-1",
        projectId: "proj-1",
        code: "HT-2026-001",
        temporaryCode: null,
        name: "劳务分包合同",
        counterparty: "测试劳务公司",
        status: "effective"
      }
    ]);
    (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "cv-1",
        contractId: "con-1",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "company",
        companyEntityIdSnapshot: "co-a",
        amountCents: 10000000n,
        amountYuan: null,
        numericProtocolVersion: 1,
        draftData: {}
      }
    ]);
    // Legacy Settlement has code "JS-2026-001" and periodLabel "第 1 期" (with spaces)
    (tx.settlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "set-legacy-1",
        contractId: "con-1",
        code: "JS-2026-001",
        periodLabel: "第 1 期",
        status: "effective",
        sourceType: "normal",
        sourceTakeoverId: null,
        amountCents: 1000000n, // 10,000 yuan
        payableAmountCents: 1000000n
      }
    ]);
    // SignedContractSettlement has:
    // 1. "第1期" (duplicate of legacy periodLabel "第 1 期" -> must be deduped!)
    // 2. "第2期" +20,000 yuan AND same-number "第2期" -5,000 yuan red reversal -> BOTH must be counted (+15,000 net)!
    (tx.signedContractSettlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
      {
        id: "ss-dup",
        contractId: "con-1",
        contractKind: "downstream",
        number: "第1期",
        confirmationNo: 1,
        amountYuan: new Prisma.Decimal("10000.0000"),
        retentionWithheldYuan: new Prisma.Decimal("0.0000"),
        retentionReleasedYuan: new Prisma.Decimal("0.0000"),
        payableAmountYuan: new Prisma.Decimal("10000.0000")
      },
      {
        id: "ss-p2-pos",
        contractId: "con-1",
        contractKind: "downstream",
        number: "第2期",
        confirmationNo: 2,
        amountYuan: new Prisma.Decimal("20000.0000"),
        retentionWithheldYuan: new Prisma.Decimal("0.0000"),
        retentionReleasedYuan: new Prisma.Decimal("0.0000"),
        payableAmountYuan: new Prisma.Decimal("20000.0000")
      },
      {
        id: "ss-p2-red",
        contractId: "con-1",
        contractKind: "downstream",
        number: "第2期",
        confirmationNo: 3,
        amountYuan: new Prisma.Decimal("-5000.0000"),
        retentionWithheldYuan: new Prisma.Decimal("0.0000"),
        retentionReleasedYuan: new Prisma.Decimal("0.0000"),
        payableAmountYuan: new Prisma.Decimal("-5000.0000")
      }
    ]);

    const service = new FinanceReportsService(
      makePrisma(tx) as never,
      { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
      { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [] }) } as never
    );

    const ledger = await service.getCounterpartiesReport("u-actor", {});
    const item = ledger.rows.find((row) => row.counterpartyName === "测试劳务公司");
    // Expected settled = 10,000 (legacy p1) + 20,000 (ss p2 pos) - 5,000 (ss p2 red) = 25,000 (ss-dup deduped!)
    expect(item?.settledYuan).toBe("25000.00");
    expect(item?.payableYuan).toBe("25000.00");
  });
});
