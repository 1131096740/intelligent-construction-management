import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { InternalBankLedgerResponse } from "../fund-account/internal-bank-ledger.service";
import type { OperatingProjectionV2AggregateView } from "../operating-projection/operating-projection.reducer";
import {
  decimalOrStringToCents,
  FINANCE_REPORTS_READ_ROLE_KEYS,
  FinanceReportsService
} from "./finance-reports.service";

type MockTx = Record<string, Record<string, jest.Mock> | jest.Mock>;

function makeBaseTx(actorRoles: readonly string[]): MockTx {
  return {
    $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "u-actor", name: "测试人", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        actorRoles.map((_, i) => ({
          positionId: `pos-${i}`,
          projectId: null,
          position: { key: actorRoles[i] }
        }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        actorRoles.map((key, i) => ({ id: `pos-${i}`, key }))
      )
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
    $transaction: jest.fn(async (work: (client: MockTx) => Promise<unknown>) => work(tx)),
    ...tx
  };
}

function makeProjectionView(overrides: {
  confirmedIncomeYuan?: string;
  nonOperatingIncomeYuan?: string;
  confirmedCostYuan?: string | null;
  currentOperatingProfitYuan?: string | null;
  confirmedProjectInflowsCents?: string;
  constructionEnterpriseFundsCents?: string;
  projectExternalPaidCents?: string;
  payableCents?: string | null;
  necessaryExpenseReserveCents?: string;
  projectDisputedFundsCents?: string;
  constructionEnterpriseFrozenFundsCents?: string;
  moneyComplete?: boolean;
}): OperatingProjectionV2AggregateView {
  return {
    schema: "operating_projection/V2",
    numericProtocolVersion: 2,
    integrity: {
      statusLabel: overrides.moneyComplete === false ? "存在未明口径" : "完整",
      moneyComplete: overrides.moneyComplete ?? true,
      notices: []
    },
    operating: {
      confirmedIncomeYuan: overrides.confirmedIncomeYuan ?? "0.0000",
      nonOperatingIncomeYuan: overrides.nonOperatingIncomeYuan ?? "0.0000",
      confirmedCostYuan:
        overrides.confirmedCostYuan === undefined ? "0.0000" : overrides.confirmedCostYuan,
      payableCents: overrides.payableCents === undefined ? "0" : overrides.payableCents
    },
    profitAndLoss: {
      currentOperatingProfitYuan:
        overrides.currentOperatingProfitYuan === undefined
          ? "0.0000"
          : overrides.currentOperatingProfitYuan
    },
    actualFunds: {
      confirmedProjectInflowsCents: overrides.confirmedProjectInflowsCents ?? "0",
      constructionEnterpriseFundsCents: overrides.constructionEnterpriseFundsCents ?? "0",
      projectExternalPaidCents: overrides.projectExternalPaidCents ?? "0"
    },
    restrictions: {
      necessaryExpenseReserveCents: overrides.necessaryExpenseReserveCents ?? "0",
      projectDisputedFundsCents: overrides.projectDisputedFundsCents ?? "0",
      constructionEnterpriseFrozenFundsCents:
        overrides.constructionEnterpriseFrozenFundsCents ?? "0"
    }
  } as unknown as OperatingProjectionV2AggregateView;
}

describe("FinanceReportsService", () => {
  const fixedNow = new Date("2026-12-18T02:00:00.000Z");
  const prevWatermarkFlag = process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED;

  beforeEach(() => {
    process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED = "false";
  });

  afterAll(() => {
    if (prevWatermarkFlag === undefined) {
      delete process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED;
    } else {
      process.env.EXCEL_DYNAMIC_WATERMARK_ENABLED = prevWatermarkFlag;
    }
  });

  describe("RBAC authorization", () => {
    it.each([
      "project_manager",
      "contract_staff",
      "contract_director",
      "budget_director",
      "material_director",
      "employee"
    ])("rejects unauthorized role %s with 403 across all 4 reports", async (role) => {
      const tx = makeBaseTx([role]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      await expect(service.getCounterpartiesReport("u-denied")).rejects.toThrow(
        ForbiddenException
      );
      await expect(
        service.getCounterpartyDetail("u-denied", { counterpartyKey: "party:bp-1" })
      ).rejects.toThrow(ForbiddenException);
      await expect(service.getProjectsOverviewReport("u-denied")).rejects.toThrow(
        ForbiddenException
      );
      await expect(service.getCompaniesMatrixReport("u-denied")).rejects.toThrow(
        ForbiddenException
      );
      await expect(service.getCompanyOverheadReport("u-denied")).rejects.toThrow(
        ForbiddenException
      );
    });

    it.each([...FINANCE_REPORTS_READ_ROLE_KEYS])(
      "allows authorized role %s to read reports",
      async (role) => {
        const tx = makeBaseTx([role]);
        const service = new FinanceReportsService(
          makePrisma(tx) as never,
          { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
          {
            getSummary: jest.fn().mockResolvedValue({
              physicalAccounts: [],
              projects: []
            })
          } as never
        );
        const res = await service.getCompanyOverheadReport("u-ok", { year: "2026" }, fixedNow);
        expect(res.year).toBe(2026);
        expect(res.monthlyRows).toHaveLength(12);
      }
    );
  });

  describe("1. Counterparties global reconciliation report", () => {
    it("accurately aggregates contracts, signed changes, takeover, corrections, loan offsets, refunds, legacy offsets, spot balances, outbound loans, and inbound advances", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", code: "XM-01", name: "一号路桥项目" },
        { id: "p-2", code: "XM-02", name: "二号管网项目" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-huaxin", name: "华新水泥有限公司" },
        { id: "bp-zero", name: "已结清零余额供应商" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-1",
          projectId: "p-1",
          code: "HT-001",
          temporaryCode: null,
          name: "水泥采购合同",
          counterparty: "华新水泥有限公司",
          companyEntityId: "co-a",
          companyEntityName: "甲建工公司",
          contractTypeKey: "material_purchase",
          voidedAt: null
        },
        {
          id: "c-2",
          projectId: "p-2",
          code: "HT-002",
          temporaryCode: null,
          name: "管网水泥合同",
          counterparty: "华新水泥有限公司",
          companyEntityId: "co-b",
          companyEntityName: "乙装饰公司",
          contractTypeKey: "material_purchase",
          voidedAt: null
        },
        {
          id: "c-zero",
          projectId: "p-1",
          code: "HT-003",
          temporaryCode: null,
          name: "已结清合同",
          counterparty: "已结清零余额供应商",
          companyEntityId: "co-a",
          companyEntityName: "甲建工公司",
          contractTypeKey: "other",
          voidedAt: null
        }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-1",
          contractId: "c-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100000_00n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工公司",
          draftData: {}
        },
        {
          id: "cv-2",
          contractId: "c-2",
          versionNo: 1,
          status: "effective",
          amountCents: 50000_00n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-b",
          companyEntityNameSnapshot: "乙装饰公司",
          draftData: {}
        },
        {
          id: "cv-zero",
          contractId: "c-zero",
          versionNo: 1,
          status: "effective",
          amountCents: 10000_00n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工公司",
          draftData: {}
        }
      ]);
      // +10,000.50 supplemental agreement on c-1 => c-1 effective amount = 110,000.50
      (tx.contractSignedChange as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "chg-1",
          contractId: "c-1",
          baseVersionId: "cv-1",
          status: "approved",
          sequenceNo: 1,
          amountDeltaYuan: new Prisma.Decimal("10000.5000")
        }
      ]);
      // Takeover on c-1 (takeoverLevel = NONE => historicalAdvancePaidCents is NOT added again)
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tk-1",
          contractId: "c-1",
          takeoverLevel: "NONE",
          historicalInitialSettlementId: "st-init-1",
          historicalSettledCents: 20000_00n,
          historicalPaidCents: 15000_00n,
          historicalAdvancePaidCents: 5000_00n,
          historicalProxyPaidCents: 1000_00n
        }
      ]);
      // System settlements: c-1 += 60,000.00; c-2 += 30,000.00; c-zero += 10,000.00
      (tx.settlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "st-1", contractId: "c-1", code: "JS-001", amountCents: 60000_00n, sourceType: "system", sourceTakeoverId: null },
        { id: "st-2", contractId: "c-2", code: "JS-002", amountCents: 30000_00n, sourceType: "system", sourceTakeoverId: null },
        { id: "st-zero", contractId: "c-zero", code: "JS-003", amountCents: 10000_00n, sourceType: "system", sourceTakeoverId: null }
      ]);
      // Signed contract settlement: JS-001 duplicated (must dedup!), JS-SIGNED-2 adds 5,000.25 to c-1
      (tx.signedContractSettlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ss-dup", contractId: "c-1", number: "JS-001", confirmationNo: 1, amountYuan: new Prisma.Decimal("60000.0000") },
        { id: "ss-2", contractId: "c-1", number: "JS-SIGNED-2", confirmationNo: 2, amountYuan: new Prisma.Decimal("5000.2500") }
      ]);
      (tx.paymentRequest as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "pr-1", contractId: "c-1", code: "FK-001" },
        { id: "pr-2", contractId: "c-2", code: "FK-002" },
        { id: "pr-zero", contractId: "c-zero", code: "FK-003" }
      ]);
      (tx.paymentExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // exec-1: original 40,000, corrected to 42,000, loan offset 12,000 => cash 30,000, offset 12,000; minus refund 2,000 => net cash 28,000
        { id: "exec-1", paymentRequestId: "pr-1", amountCents: 40000_00n, paidAt: new Date("2026-06-01T00:00:00Z") },
        // exec-2 on c-2: 35,000 (overpaid c-2 by 5,000!)
        { id: "exec-2", paymentRequestId: "pr-2", amountCents: 35000_00n, paidAt: new Date("2026-06-05T00:00:00Z") },
        // exec-zero on c-zero: 10,000 exact
        { id: "exec-zero", paymentRequestId: "pr-zero", amountCents: 10000_00n, paidAt: new Date("2026-06-06T00:00:00Z") }
      ]);
      (tx.paymentExecutionCorrection as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "corr-1",
          paymentExecutionId: "exec-1",
          status: "confirmed",
          originalAmountCents: 40000_00n,
          originalPaidAt: new Date("2026-06-01T00:00:00Z"),
          correctedAmountCents: 42000_00n,
          correctedPaidAt: new Date("2026-06-02T00:00:00Z"),
          amountDeltaCents: 2000_00n,
          confirmedAt: new Date("2026-06-03T00:00:00Z"),
          createdAt: new Date("2026-06-03T00:00:00Z")
        }
      ]);
      (tx.paymentExecutionOutboundLoanOffset as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "off-1",
          paymentExecutionId: "exec-1",
          counterpartyKey: "construction_enterprise:bp-huaxin",
          status: "confirmed",
          reversedAt: null,
          confirmedAt: new Date("2026-06-02T01:00:00Z"),
          createdAt: new Date("2026-06-02T01:00:00Z"),
          cashPaidCents: 30000_00n,
          offsetAmountCents: 12000_00n,
          offsetAmountYuan: new Prisma.Decimal("12000.0000")
        }
      ]);
      (tx.paymentExecutionRefund as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ref-1", paymentExecutionId: "exec-1", amountCents: 2000_00n }
      ]);
      (tx.projectProxyPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "px-1", settlementId: "st-1", amountCents: 3000_00n }
      ]);
      // Invoices: 50,000 on c-1, 10,000 on c-zero
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "inv-1", sourceBusinessId: "c-1", totalAmountCents: 50000_00n },
        { id: "inv-zero", sourceBusinessId: "c-zero", totalAmountCents: 10000_00n }
      ]);
      // Legacy debt offset: 8,000 linked to c-1
      (tx.contractLegacyDebtOffset as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ldo-1",
          code: "LDO-001",
          projectId: "p-1",
          contractId: "c-1",
          supplierName: "华新水泥有限公司",
          legacyProjectName: "2023老高速项目",
          amountCents: 8000_00n,
          occurredOn: "2026-07-01"
        }
      ]);
      // Spot supplier balance: 1,234.56
      (tx.supplierBalanceAccount as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "sba-1",
          projectId: "p-1",
          supplierPartyId: "bp-huaxin",
          supplierKey: "party:bp-huaxin",
          supplierNameSnapshot: "华新水泥有限公司",
          availableAmountCents: 1234_56n,
          reservedAmountCents: 200_00n,
          updatedAt: new Date("2026-08-01T00:00:00Z")
        }
      ]);
      (tx.supplierBalanceEntry as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "sbe-1",
          accountId: "sba-1",
          sequenceNo: 1n,
          entryType: "prepayment",
          availableDeltaCents: 1234_56n,
          reason: "预存零星水泥款",
          createdAt: new Date("2026-08-01T02:00:00Z")
        }
      ]);
      // Outbound loan backfill 20,000 minus confirmed repayment 5,000 => 15,000 remaining
      (tx.outboundLoan as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ol-1",
          code: "DWJ-001",
          entryMode: "backfill",
          status: "confirmed",
          reversedAt: null,
          counterpartyKey: "construction_enterprise:bp-huaxin",
          borrowerKind: "construction_enterprise",
          borrowerNameSnapshot: "华新水泥有限公司",
          borrowerBusinessPartyId: "bp-huaxin",
          borrowerUserId: null,
          projectId: "p-1",
          projectNameSnapshot: "一号路桥项目",
          disbursedOn: "2026-05-01",
          createdAt: new Date("2026-05-01T00:00:00Z"),
          amountYuan: new Prisma.Decimal("20000.0000"),
          fundingChannel: "company",
          companyEntityId: "co-a",
          companyEntity: { id: "co-a", name: "甲建工公司" },
          accountId: "acc-a",
          accountNameSnapshot: "甲公司基本户",
          expectedRepayOn: "2026-12-31"
        }
      ]);
      (tx.outboundLoanRepayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "olr-1",
          counterpartyKey: "construction_enterprise:bp-huaxin",
          status: "confirmed",
          reversedAt: null,
          amountYuan: new Prisma.Decimal("5000.0000"),
          receivedOn: "2026-06-15",
          createdAt: new Date("2026-06-15T00:00:00Z")
        }
      ]);
      // Inbound advance receipt 9,000 minus bilateral offset 2,000 => 7,000 remaining
      (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "adv-1",
          code: "DZ-001",
          status: "confirmed",
          reversedAt: null,
          contributorKind: "construction_enterprise",
          contributorKey: "construction_enterprise:bp-huaxin",
          contributorNameSnapshot: "华新水泥有限公司",
          contributorId: "bp-huaxin",
          projectId: "p-2",
          project: { id: "p-2", name: "二号管网项目" },
          account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲建工公司" } },
          amountYuan: new Prisma.Decimal("9000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          openingTreatment: "post_opening_add",
          receivedOn: "2026-04-01",
          createdAt: new Date("2026-04-01T00:00:00Z")
        }
      ]);
      (tx.loanBilateralOffsetRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bo-1",
          code: "SBD-001",
          status: "confirmed",
          revision: 1,
          reversedAt: null,
          counterpartyKey: "construction_enterprise:bp-huaxin",
          counterpartyKind: "construction_enterprise",
          counterpartyId: "bp-huaxin",
          counterpartyNameSnapshot: "华新水泥有限公司",
          amountYuan: new Prisma.Decimal("2000.0000"),
          offsetOn: "2026-07-10",
          createdAt: new Date("2026-07-10T00:00:00Z"),
          confirmedAt: new Date("2026-07-10T01:00:00Z")
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      // With onlyWithBalance=true, c-zero (fully settled, fully paid, fully invoiced) is filtered out
      const res = await service.getCounterpartiesReport(
        "u-boss",
        { onlyWithBalance: "true" },
        fixedNow
      );

      expect(res.summary.counterpartyCount).toBe(1);
      expect(res.rows).toHaveLength(1);
      const row = res.rows[0]!;
      expect(row.counterpartyKey).toBe("party:bp-huaxin");
      expect(row.counterpartyName).toBe("华新水泥有限公司");
      expect(row.projectCount).toBe(2);
      expect(row.contractCount).toBe(2);
      // Contract amount: (100,000 + 10,000.50) + 50,000 = 160,000.50
      expect(row.contractAmountYuan).toBe("160000.50");
      // Settled: c-1 (20,000 + 60,000 + 5,000.25 = 85,000.25) + c-2 (30,000) = 115,000.25
      expect(row.settledYuan).toBe("115000.25");
      // Paid cash: c-1 (takeover 15,000 + proxy 1,000 + exec cash 30,000 - refund 2,000 + proxy 3,000 = 47,000) + c-2 (35,000) = 82,000.00
      expect(row.paidCashYuan).toBe("82000.00");
      // Paid loan offset: 12,000.00
      expect(row.paidLoanOffsetYuan).toBe("12000.00");
      // Paid total: 94,000.00
      expect(row.paidTotalYuan).toBe("94000.00");
      // Unpaid payable: 115,000.25 - 94,000.00 = 21,000.25
      expect(row.unpaidPayableYuan).toBe("21000.25");
      expect(row.legacyDebtOffsetYuan).toBe("8000.00");
      // Supplier pre-deposit balance = max(0, available 1,234.56 - reserved 200.00) = 1,034.56
      expect(row.spotSupplierBalanceYuan).toBe("1034.56");
      // Outbound loan: 20,000 - 5,000 (repay) - 12,000 (contract offset) - 2,000 (bilateral offset) = 1,000.00
      expect(row.outboundLoanReceivableYuan).toBe("1000.00");
      // Inbound advance: 9,000 - 2,000 (bilateral offset) = 7,000.00
      expect(row.inboundAdvancePayableYuan).toBe("7000.00");
      // Invoiced: 50,000.00, uninvoiced = 94,000 - 50,000 = 44,000.00
      expect(row.invoicedYuan).toBe("50000.00");
      expect(row.uninvoicedYuan).toBe("44000.00");
      expect(row.hasBilateralActivity).toBe(true);

      // Summary matches row totals
      expect(res.summary).toMatchObject({
        counterpartyCount: 1,
        totalProjectCount: 2,
        totalContractAmountYuan: "160000.50",
        totalSettledYuan: "115000.25",
        totalPaidCashYuan: "82000.00",
        totalPaidLoanOffsetYuan: "12000.00",
        totalPaidYuan: "94000.00",
        totalUnpaidPayableYuan: "21000.25",
        totalTempAdvanceOpenYuan: "0.00",
        totalProcurementUnpaidYuan: "0.00",
        totalLegacyDebtOffsetYuan: "8000.00",
        totalSpotBalanceYuan: "1034.56",
        totalOutboundLoanReceivableYuan: "1000.00",
        totalInboundAdvancePayableYuan: "7000.00",
        totalInvoicedYuan: "50000.00",
        totalUninvoicedYuan: "44000.00"
      });

      // Detail drilldown
      const detail = await service.getCounterpartyDetail("u-boss", {
        counterpartyKey: "party:bp-huaxin"
      });
      expect(detail.contracts).toHaveLength(2);
      // c-2 is overpaid by 5,000 => negative unpaidPayableYuan
      const c2Detail = detail.contracts.find((c) => c.contractId === "c-2")!;
      expect(c2Detail.unpaidPayableYuan).toBe("-5000.00");
      expect(detail.legacyDebtOffsets).toHaveLength(1);
      expect(detail.spotBalances).toHaveLength(1);
      expect(detail.outboundLoans).toHaveLength(1);
      expect(detail.outboundLoans[0]!.remainingPrincipalYuan).toBe("1000.00");
      expect(detail.outboundLoans[0]!.entryMode).toBe("backfill");
      expect(detail.inboundAdvances).toHaveLength(1);
      expect(detail.inboundAdvances[0]!.remainingPrincipalYuan).toBe("7000.00");

      // Missing / unknown counterpartyKey errors
      await expect(service.getCounterpartyDetail("u-boss", {})).rejects.toThrow(
        BadRequestException
      );
      await expect(
        service.getCounterpartyDetail("u-boss", { counterpartyKey: "party:missing" })
      ).rejects.toThrow(NotFoundException);

      // Keyword search filters rows & updates summary
      const filteredMiss = await service.getCounterpartiesReport(
        "u-boss",
        { keyword: "不存在供应商" },
        fixedNow
      );
      expect(filteredMiss.rows).toHaveLength(0);
      expect(filteredMiss.summary.counterpartyCount).toBe(0);
      expect(filteredMiss.summary.totalUnpaidPayableYuan).toBe("0.00");
    });

    it("excludes active own company advances but includes deactivated own company advances (aligned with loan-ledger activeOwnCompanyIdSet)", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", isActive: true }
      ]);
      (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "adv-internal",
          code: "DZ-INT",
          status: "confirmed",
          reversedAt: null,
          contributorKind: "company",
          contributorKey: "company:co-a",
          contributorNameSnapshot: "甲建工公司",
          contributorId: "co-a",
          projectId: "p-1",
          project: { id: "p-1", name: "项目一" },
          account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲建工公司" } },
          amountYuan: new Prisma.Decimal("50000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          openingTreatment: "post_opening_add",
          receivedOn: "2026-04-01",
          createdAt: new Date("2026-04-01T00:00:00Z")
        },
        {
          id: "adv-inactive-co",
          code: "DZ-OLDCO",
          status: "confirmed",
          reversedAt: null,
          contributorKind: "company",
          contributorKey: "company:co-inactive",
          contributorNameSnapshot: "停用关联公司",
          contributorId: "co-inactive",
          projectId: "p-1",
          project: { id: "p-1", name: "项目一" },
          account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲建工公司" } },
          amountYuan: new Prisma.Decimal("12000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          openingTreatment: "post_opening_add",
          receivedOn: "2026-04-02",
          createdAt: new Date("2026-04-02T00:00:00Z")
        }
      ]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );
      const res = await service.getCounterpartiesReport("u-fd", {}, fixedNow);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]!.counterpartyName).toBe("停用关联公司");
      expect(res.summary.totalInboundAdvancePayableYuan).toBe("12000.00");
    });

    it("implements Owner Decision 4 and Tab1 P0/P1 fixes (converted & open temp advances, procurement unpaid, takeover advance/retention, negative settlement, direct proxy, incomplete upward, red invoice, projectId filter)", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", code: "XM-01", name: "一号项目" },
        { id: "p-2", code: "XM-02", name: "二号项目" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-1", name: "宏达建材有限公司" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-1",
          projectId: "p-1",
          code: "HT-1",
          name: "主材合同",
          counterparty: "宏达建材有限公司",
          companyEntityName: "甲建工",
          contractTypeKey: "material_purchase",
          voidedAt: null
        },
        {
          id: "c-up-incomplete",
          projectId: "p-1",
          code: "HT-UP-BAD",
          name: "残缺对上合同",
          counterparty: "业主单位",
          companyEntityName: "甲建工",
          contractTypeKey: "other",
          voidedAt: null
        }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-1",
          contractId: "c-1",
          versionNo: 1,
          status: "effective",
          amountCents: 200_000_00n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工",
          draftData: {}
        },
        {
          id: "cv-up-bad",
          contractId: "c-up-incomplete",
          versionNo: 1,
          status: "effective",
          amountCents: 999_000_00n,
          signingSubjectType: "upward",
          draftData: {}
        }
      ]);
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tk-1",
          contractId: "c-1",
          takeoverLevel: "FULL",
          historicalInitialSettlementId: null,
          historicalSettledCents: 100_000_00n,
          historicalPaidCents: 30_000_00n,
          historicalAdvancePaidCents: 15_000_00n,
          historicalAdvanceDeductedCents: 10_000_00n, // net outside advance = 5,000
          historicalRetentionWithheldCents: 8_000_00n,
          historicalRetentionReleasedCents: 2_000_00n, // net retention = 6,000
          historicalProxyPaidCents: 0n
        }
      ]);
      (tx.settlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "st-neg",
          contractId: "c-1",
          code: "JS-NEG",
          amountCents: -10_000_00n,
          payableAmountCents: 0n, // legacy negative settlement stored 0n
          sourceType: "system",
          sourceTakeoverId: null
        }
      ]);
      // Direct contract proxy payment without settlementId
      (tx.projectProxyPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "px-direct", contractId: "c-1", settlementId: null, amountCents: 4_000_00n }
      ]);
      // Converted temporary advance attached to c-1: 11,000
      (tx.temporaryContractAdvanceContractConversion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "conv-1",
          temporaryAdvanceId: "tca-conv",
          contractId: "c-1",
          amountCents: 11_000_00n,
          note: "补签转挂预付款",
          convertedAt: new Date("2026-08-10T00:00:00Z"),
          advance: { id: "tca-conv", code: "ZFK-001", projectId: "p-1", payeeNameSnapshot: "宏达建材有限公司" }
        }
      ]);
      // Open temporary contract advance (unconverted): paid 20,000 - converted 5,000 - refunded 3,000 = 12,000 open
      (tx.temporaryContractAdvance as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tca-open",
          code: "ZFK-002",
          projectId: "p-1",
          status: "paid_open",
          payeeBusinessPartyId: "bp-1",
          payeeNameSnapshot: "宏达建材有限公司",
          expectedContractSummary: "二期管材采购合同",
          expectedSignDate: new Date("2026-12-30T00:00:00Z"),
          paidAmountCents: 20_000_00n,
          convertedAmountCents: 5_000_00n,
          refundedAmountCents: 3_000_00n,
          expenseConvertedAmountCents: 0n
        }
      ]);
      // Procurement unpaid:
      // 1) Cost-confirmed batch 10,000 - direct paid 3,000 - reimbursed claim 2,000 = 5,000 unpaid
      // 2) Standalone approved direct spot payment 6,000 - paid 1,500 = 4,500 unpaid
      // Total procurement unpaid = 9,500
      (tx.actualPurchaseBatch as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "apb-spot-1",
          kind: "spot_material",
          procurementId: "sp-1",
          projectId: "p-1",
          supplierName: "宏达建材有限公司",
          effectiveTotalAmountCents: 10_000_00n,
          status: "cost_confirmed",
          note: "零星水泥实采"
        }
      ]);
      (tx.spotProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "sp-1", code: "LXCG-001", status: "approved_in_progress", supplierPartyId: "bp-1", supplierNameSnapshot: "宏达建材有限公司", voidedAt: null, abandonedAt: null },
        { id: "sp-2", code: "LXCG-002", status: "approved_in_progress", supplierPartyId: "bp-1", supplierNameSnapshot: "宏达建材有限公司", voidedAt: null, abandonedAt: null }
      ]);
      (tx.spotProcurementPayment as Record<string, jest.Mock>).findMany
        .mockResolvedValueOnce([
          // standalone spot payments call
          {
            id: "spp-standalone",
            code: "LXFK-002",
            projectId: "p-1",
            procurementId: "sp-2",
            status: "partially_paid",
            companyPaymentAmountCents: 6_000_00n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 1_500_00n,
            payeePartyId: "bp-1",
            merchantNameSnapshot: "宏达建材有限公司",
            payeeNameSnapshot: "宏达建材有限公司",
            paymentNote: "直付零星砂石"
          }
        ])
        .mockResolvedValueOnce([
          // batch spot payments call
          {
            id: "spp-batch-1",
            actualPurchaseBatchId: "apb-spot-1",
            paidAmountCents: 3_000_00n,
            executedSupplierBalanceAmountCents: 0n,
            payeePartyId: "bp-1"
          }
        ]);
      (tx.expenseClaim as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ec-batch-1",
          actualPurchaseBatchId: "apb-spot-1",
          claimType: "reimbursement",
          status: "paid",
          requestedAmountCents: 2_000_00n,
          requestedAmountYuan: null,
          fundedAmountCents: 2_000_00n
        }
      ]);
      // Invoices: 40,000 blue - 10,000 red = 30,000 net (50,000 outbound ignored)
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "inv-b", sourceBusinessId: "c-1", sourceBusinessType: "global_clearing_invoice", direction: "inbound", totalAmountCents: 40_000_00n },
        { id: "inv-r", sourceBusinessId: "c-1", sourceBusinessType: "global_clearing_invoice_red", direction: "inbound", totalAmountCents: 10_000_00n },
        { id: "inv-o", sourceBusinessId: "c-1", sourceBusinessType: "global_clearing_invoice", direction: "outbound", totalAmountCents: 50_000_00n }
      ]);
      // Supplier pre-deposit account where reserved > available => clamped to 0.00
      (tx.supplierBalanceAccount as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "sba-clamped",
          projectId: "p-1",
          supplierPartyId: "bp-1",
          supplierKey: "party:bp-1",
          supplierNameSnapshot: "宏达建材有限公司",
          availableAmountCents: 500_00n,
          reservedAmountCents: 800_00n,
          updatedAt: new Date("2026-08-01T00:00:00Z")
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", { projectId: "p-1" }, fixedNow);
      expect(report.rows).toHaveLength(1);
      const row = report.rows[0]!;
      expect(row.counterpartyName).toBe("宏达建材有限公司"); // upward contract excluded!
      // Settled = 100,000 - 10,000 = 90,000; Retention = 6,000; Payable = 84,000
      expect(row.settledYuan).toBe("90000.00");
      expect(row.retentionWithheldYuan).toBe("6000.00");
      expect(row.payableYuan).toBe("84000.00");
      // Paid = historical(30,000 + 5,000 net adv) + direct proxy(4,000) + converted temp adv(11,000) = 50,000
      expect(row.paidCashYuan).toBe("50000.00");
      expect(row.paidTotalYuan).toBe("50000.00");
      // Unpaid payable = 84,000 - 50,000 = 34,000
      expect(row.unpaidPayableYuan).toBe("34000.00");
      // Open temp advance = 12,000; Procurement unpaid = 5,000 + 4,500 = 9,500; Pre-deposit clamped to 0.00
      expect(row.tempAdvanceOpenYuan).toBe("12000.00");
      expect(row.procurementUnpaidYuan).toBe("9500.00");
      expect(row.spotSupplierBalanceYuan).toBe("0.00");
      // Invoiced = 40,000 - 10,000 = 30,000; Uninvoiced = 50,000 - 30,000 = 20,000
      expect(row.invoicedYuan).toBe("30000.00");
      expect(row.uninvoicedYuan).toBe("20000.00");
      expect(report.summary.totalInvoicedYuan).toBe("30000.00");
      expect(report.summary.totalTempAdvanceOpenYuan).toBe("12000.00");
      expect(report.summary.totalProcurementUnpaidYuan).toBe("9500.00");

      // Reset mock for detail call
      (tx.spotProcurementPayment as Record<string, jest.Mock>).findMany
        .mockResolvedValueOnce([
          {
            id: "spp-standalone",
            code: "LXFK-002",
            projectId: "p-1",
            procurementId: "sp-2",
            status: "partially_paid",
            companyPaymentAmountCents: 6_000_00n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 1_500_00n,
            payeePartyId: "bp-1",
            merchantNameSnapshot: "宏达建材有限公司",
            payeeNameSnapshot: "宏达建材有限公司",
            paymentNote: "直付零星砂石"
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "spp-batch-1",
            actualPurchaseBatchId: "apb-spot-1",
            paidAmountCents: 3_000_00n,
            executedSupplierBalanceAmountCents: 0n,
            payeePartyId: "bp-1"
          }
        ]);
      const detail = await service.getCounterpartyDetail("u-boss", {
        counterpartyKey: "party:bp-1",
        projectId: "p-1"
      });
      expect(detail.convertedTempAdvances).toHaveLength(1);
      expect(detail.convertedTempAdvances[0]!.amountYuan).toBe("11000.00");
      expect(detail.openTempAdvances).toHaveLength(1);
      expect(detail.openTempAdvances[0]!.openBalanceYuan).toBe("12000.00");
      expect(detail.procurementUnpaids).toHaveLength(2);
    });

    it("P1-8 defense-in-depth: excludes abnormally_terminated spot procurements from unpaid standalone spot-payment totals", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", code: "XM-01", name: "示范项目一" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-1", name: "宏达建材有限公司" }
      ]);
      (tx.spotProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "sp-active",
          code: "LXCG-ACTIVE",
          status: "approved_in_progress",
          supplierPartyId: "bp-1",
          supplierNameSnapshot: "宏达建材有限公司",
          voidedAt: null,
          abandonedAt: null
        },
        {
          id: "sp-terminated",
          code: "LXCG-TERM",
          status: "abnormally_terminated",
          supplierPartyId: "bp-1",
          supplierNameSnapshot: "宏达建材有限公司",
          voidedAt: null,
          abandonedAt: null
        }
      ]);
      (tx.spotProcurementPayment as Record<string, jest.Mock>).findMany.mockResolvedValueOnce([
        {
          id: "spp-active",
          code: "LXFK-ACTIVE",
          projectId: "p-1",
          procurementId: "sp-active",
          status: "approved_pending_payment",
          companyPaymentAmountCents: 4_000_00n,
          canceledCompanyPaymentAmountCents: 0n,
          paidAmountCents: 0n,
          payeePartyId: "bp-1",
          merchantNameSnapshot: "宏达建材有限公司",
          payeeNameSnapshot: "宏达建材有限公司",
          paymentNote: "正常零采待付"
        },
        {
          id: "spp-terminated",
          code: "LXFK-TERM",
          projectId: "p-1",
          procurementId: "sp-terminated",
          status: "partially_paid",
          companyPaymentAmountCents: 10_000_00n,
          canceledCompanyPaymentAmountCents: 0n,
          paidAmountCents: 3_000_00n,
          payeePartyId: "bp-1",
          merchantNameSnapshot: "宏达建材有限公司",
          payeeNameSnapshot: "宏达建材有限公司",
          paymentNote: "已异常终止零采残留部分实付"
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", { projectId: "p-1" }, fixedNow);
      expect(report.rows).toHaveLength(1);
      expect(report.rows[0]!.procurementUnpaidYuan).toBe("4000.00");
      expect(report.summary.totalProcurementUnpaidYuan).toBe("4000.00");
    });

    it("integrates Wave 2 contract invoice receipts, opening historicalInvoicedCents, and SignedContractSettlement retention/payable in Tab1 & detail drawer", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", code: "XM-01", name: "示范项目一" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-1", name: "蜀建钢材有限公司" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-w2",
          projectId: "p-1",
          code: "HT-W2-001",
          temporaryCode: null,
          name: "钢材采购主合同",
          counterparty: "蜀建钢材有限公司",
          companyEntityId: "co-a",
          companyEntityName: "甲建工公司",
          contractTypeKey: "material_purchase",
          voidedAt: null
        }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-w2",
          contractId: "c-w2",
          versionNo: 1,
          status: "effective",
          amountCents: 200_000_00n,
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工公司",
          draftData: {}
        }
      ]);
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tk-w2",
          contractId: "c-w2",
          takeoverLevel: "NONE",
          historicalInitialSettlementId: null,
          historicalSettledCents: 50_000_00n,
          historicalPaidCents: 40_000_00n,
          historicalAdvancePaidCents: 0n,
          historicalAdvanceDeductedCents: 0n,
          historicalRetentionWithheldCents: 2_000_00n,
          historicalRetentionReleasedCents: 500_00n, // net historical retention = 1,500
          historicalProxyPaidCents: 0n,
          historicalInvoicedCents: 25_000_00n // opening invoiced = 25,000
        }
      ]);
      (tx.signedContractSettlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ss-w2-1",
          contractId: "c-w2",
          number: "YSJS-W2-01",
          confirmationNo: 1n,
          amountYuan: new Prisma.Decimal("60000.0000"),
          retentionWithheldYuan: new Prisma.Decimal("3000.0000"),
          retentionReleasedYuan: new Prisma.Decimal("0.0000"),
          payableAmountYuan: new Prisma.Decimal("57000.0000")
        },
        {
          // Fallback calculation when payableAmountYuan is null
          id: "ss-w2-2",
          contractId: "c-w2",
          number: "YSJS-W2-02",
          confirmationNo: 2n,
          amountYuan: new Prisma.Decimal("10000.0000"),
          retentionWithheldYuan: new Prisma.Decimal("500.0000"),
          retentionReleasedYuan: new Prisma.Decimal("0.0000"),
          payableAmountYuan: null
        }
      ]);
      (tx.paymentRequest as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "pr-w2", contractId: "c-w2", code: "FK-W2-01" }
      ]);
      (tx.paymentExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "exec-w2",
          paymentRequestId: "pr-w2",
          amountCents: 50_000_00n,
          paidAt: new Date("2026-10-10T00:00:00Z")
        }
      ]);
      // Active receipts: +45,000 - 5,000 red offset = +40,000 net
      (tx.contractInvoiceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { contractId: "c-w2", entryKind: "receipt", amountCents: 45_000_00n },
        { contractId: "c-w2", entryKind: "red_offset", amountCents: -5_000_00n }
      ]);
      // Legacy InvoiceRecord: +10,000
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "inv-leg-w2",
          sourceBusinessId: "c-w2",
          sourceBusinessType: "global_clearing_invoice",
          direction: "inbound",
          totalAmountCents: 10_000_00n
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-fd", {}, fixedNow);
      expect(report.rows).toHaveLength(1);
      const row = report.rows[0]!;
      // Settled = 50,000 (takeover) + 60,000 + 10,000 = 120,000.00
      expect(row.settledYuan).toBe("120000.00");
      // Retention = 1,500 (takeover) + 3,000 + 500 = 5,000.00; Payable = 115,000.00
      expect(row.retentionWithheldYuan).toBe("5000.00");
      expect(row.payableYuan).toBe("115000.00");
      // Paid = 40,000 + 50,000 = 90,000.00; Unpaid payable = 115,000 - 90,000 = 25,000.00
      expect(row.paidTotalYuan).toBe("90000.00");
      expect(row.unpaidPayableYuan).toBe("25000.00");
      // Invoiced = 25,000 (opening) + 40,000 (active receipts net) + 10,000 (legacy) = 75,000.00
      expect(row.invoicedYuan).toBe("75000.00");
      // Uninvoiced = 90,000 - 75,000 = 15,000.00
      expect(row.uninvoicedYuan).toBe("15000.00");
      expect(report.summary.totalInvoicedYuan).toBe("75000.00");
      expect(report.summary.totalUninvoicedYuan).toBe("15000.00");
      expect(report.summary.totalRetentionWithheldYuan).toBe("5000.00");

      const detail = await service.getCounterpartyDetail("u-fd", {
        counterpartyKey: "party:bp-1"
      });
      expect(detail.contracts).toHaveLength(1);
      expect(detail.contracts[0]).toMatchObject({
        contractId: "c-w2",
        settledYuan: "120000.00",
        retentionWithheldYuan: "5000.00",
        payableYuan: "115000.00",
        invoicedYuan: "75000.00",
        uninvoicedYuan: "15000.00"
      });
    });
  });

  describe("2. Projects overview report", () => {
    it("reuses OperatingProjectionService and InternalBankLedgerService, supports mode filtering, owner contract supplements, and dataIncomplete", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-ext", code: "XM-01", name: "挂靠公路项目", contractingMode: "external_construction_enterprise", isActive: true },
        { id: "p-self", code: "XM-02", name: "自营市政项目", contractingMode: "self_operated", isActive: true },
        { id: "p-inactive-pos", code: "XM-03", name: "停用但有头寸项目", contractingMode: "self_operated", isActive: false },
        { id: "p-inactive-zero", code: "XM-04", name: "停用零头寸项目", contractingMode: "self_operated", isActive: false }
      ]);
      (tx.projectOwnerContract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "oc-1", projectId: "p-ext", amountNature: "fixed", amountCents: 1000000_00n, estimatedAmountCents: null },
        // p-self has a null-amount contract followed by a fixed contract => MUST remain null!
        { id: "oc-2", projectId: "p-self", amountNature: "estimated", amountCents: null, estimatedAmountCents: null },
        { id: "oc-2b", projectId: "p-self", amountNature: "fixed", amountCents: 500000_00n, estimatedAmountCents: null }
      ]);
      (tx.projectOwnerContractSupplement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { ownerContractId: "oc-1", changeDirection: "increase", amountDeltaCents: 50000_00n },
        { ownerContractId: "oc-1", changeDirection: "decrease", amountDeltaCents: 10000_00n }
      ]);
      (tx.contractLegacyDebtOffset as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { projectId: "p-ext", amountCents: 12000_00n }
      ]);
      // Real owner payments (factKind="owner_payment") ONLY — refunds/non-op inflows are NOT counted!
      (tx.operatingFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "fact-op-1",
          projectId: "p-ext",
          factKind: "owner_payment",
          actualPayerSubjectKind: "owner",
          impacts: [
            {
              impactKind: "construction_enterprise_funds_increase",
              direction: "increase",
              numericProtocolVersion: 2,
              amountCents: null,
              amountYuan: new Prisma.Decimal("460000.0000")
            }
          ]
        },
        {
          id: "fact-op-2",
          projectId: "p-self",
          factKind: "owner_payment",
          actualPayerSubjectKind: "owner",
          impacts: [
            {
              impactKind: "company_project_funds_increase",
              direction: "increase",
              numericProtocolVersion: 1,
              amountCents: 80000_00n,
              amountYuan: null
            }
          ]
        }
      ]);

      const operatingProjectionMock = {
        getProjectView: jest.fn().mockImplementation((_uid: string, input: { projectId: string }) => {
          if (input.projectId === "p-ext") {
            return Promise.resolve(
              makeProjectionView({
                confirmedIncomeYuan: "500000.0000",
                nonOperatingIncomeYuan: "2500.0000",
                confirmedCostYuan: "410000.0000",
                currentOperatingProfitYuan: "92500.0000",
                confirmedProjectInflowsCents: "48000000",
                constructionEnterpriseFundsCents: "3000000",
                projectExternalPaidCents: "39000000",
                payableCents: "2000000",
                necessaryExpenseReserveCents: "500000",
                projectDisputedFundsCents: "200000",
                constructionEnterpriseFrozenFundsCents: "300000",
                moneyComplete: true
              })
            );
          }
          if (input.projectId === "p-self") {
            return Promise.resolve(
              makeProjectionView({
                confirmedIncomeYuan: "0.0000",
                nonOperatingIncomeYuan: "0.0000",
                confirmedCostYuan: null,
                currentOperatingProfitYuan: null,
                confirmedProjectInflowsCents: "10000000",
                constructionEnterpriseFundsCents: "0",
                projectExternalPaidCents: "12000000",
                payableCents: null,
                moneyComplete: false
              })
            );
          }
          return Promise.resolve(makeProjectionView({}));
        }),
        getCompanyView: jest.fn()
      };

      const internalBankMock = {
        getSummary: jest.fn().mockResolvedValue({
          physicalAccounts: [],
          projects: [
            {
              projectId: "p-ext",
              openingAttributedYuan: "15000.00",
              inflowYuan: "450000.00",
              outflowYuan: "390000.00",
              netPositionYuan: "60000.00",
              comprehensivePositionYuan: "75000.00"
            },
            {
              projectId: "p-self",
              openingAttributedYuan: "0.00",
              inflowYuan: "100000.00",
              outflowYuan: "120000.00",
              netPositionYuan: "-20000.00",
              comprehensivePositionYuan: "-20000.00"
            },
            {
              projectId: "p-inactive-pos",
              openingAttributedYuan: "5000.00",
              inflowYuan: "0.00",
              outflowYuan: "0.00",
              netPositionYuan: "0.00",
              comprehensivePositionYuan: "5000.00"
            }
          ]
        } as unknown as InternalBankLedgerResponse)
      };

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        operatingProjectionMock as never,
        internalBankMock as never
      );

      const all = await service.getProjectsOverviewReport("u-fd", {}, fixedNow);
      // B11: includes both effective and legacy confirmed owner contracts & supplements
      expect((tx.projectOwnerContract as Record<string, jest.Mock>).findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { in: ["effective", "confirmed"] } })
        })
      );
      expect(
        (tx.projectOwnerContractSupplement as Record<string, jest.Mock>).findMany
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { in: ["effective", "confirmed"] } })
        })
      );
      // Includes p-ext, p-self, and p-inactive-pos (excludes p-inactive-zero)
      expect(all.summary.projectCount).toBe(3);
      expect(all.summary.incompleteProjectCount).toBe(1);
      expect(all.summary.costIncompleteCount).toBe(1);
      expect(all.rows[0]).toMatchObject({
        projectId: "p-ext",
        executionMode: "external_construction_enterprise",
        executionModeLabel: "外部施工企业总包",
        ownerContractAmountYuan: "1040000.00",
        ownerSettledIncomeYuan: "500000.00",
        nonOperatingIncomeYuan: "2500.00",
        confirmedCostYuan: "410000.00",
        legacyDebtOffsetYuan: "12000.00",
        operatingProfitYuan: "92500.00",
        // Same-caliber gross margin = (500,000 - 410,000) / 500,000 = 18.00% (excludes 2,500 non-op!)
        grossMarginPercent: "18.00%",
        // Real owner_payment = 460,000 (NOT 480,000 confirmedProjectInflowsCents!)
        ownerReceivedYuan: "460000.00",
        affiliateRetainedYuan: "30000.00",
        externalPaidYuan: "390000.00",
        unpaidPayableYuan: "20000.00",
        internalBankOpeningAttributedYuan: "15000.00",
        internalBankInflowYuan: "450000.00",
        internalBankOutflowYuan: "390000.00",
        internalBankNetPositionYuan: "75000.00",
        necessaryExpenseReserveYuan: "5000.00",
        projectDisputedFundsYuan: "2000.00",
        constructionEnterpriseFrozenYuan: "3000.00",
        totalLockedFundsYuan: "10000.00",
        dataIncomplete: false
      });
      // OPS-13/14: null values preserved (NOT coerced to 0.00), and null owner contract not overwritten
      expect(all.rows[1]).toMatchObject({
        projectId: "p-self",
        executionMode: "self_operated_general_contractor",
        executionModeLabel: "我方公司自营总包",
        ownerContractAmountYuan: null,
        confirmedCostYuan: null,
        operatingProfitYuan: null,
        unpaidPayableYuan: null,
        ownerReceivedYuan: "80000.00",
        grossMarginPercent: null,
        internalBankNetPositionYuan: "-20000.00",
        dataIncomplete: true
      });
      expect(all.rows[2]).toMatchObject({
        projectId: "p-inactive-pos",
        isActive: false,
        internalBankOpeningAttributedYuan: "5000.00",
        internalBankNetPositionYuan: "5000.00"
      });
      expect(all.summary.totalInternalBankOpeningAttributedYuan).toBe("20000.00");
      expect(all.summary.totalInternalBankNetPositionYuan).toBe("60000.00");
      expect(all.summary.totalLockedFundsYuan).toBe("10000.00");

      // Filter by mode=self_operated_general_contractor
      const selfOnly = await service.getProjectsOverviewReport(
        "u-fd",
        { mode: "self_operated_general_contractor" },
        fixedNow
      );
      expect(selfOnly.rows.map((r) => r.projectId)).toEqual(["p-self", "p-inactive-pos"]);
    });
  });

  describe("3. Companies subledger & N×N inter-company matrix report", () => {
    it("computes company subledgers, V2 transfer loans, proxy payments, outbound loan offsets with reversals, and balanced netPairs", async () => {
      const tx = makeBaseTx(["general_manager"]);
      const companies = [
        { id: "co-a", name: "甲建工" },
        { id: "co-b", name: "乙劳务" },
        { id: "co-c", name: "丙建材" }
      ];
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue(companies);

      // Transfer V2 loan: A lends 50,000 to B, B repays 10,000 => B owes A 40,000
      (tx.companyTransfer as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tr-loan-1",
          kind: "loan",
          status: "approved",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-b",
          originalTransferId: null,
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: null
        },
        {
          id: "tr-rep-1",
          kind: "repayment",
          status: "approved",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          originalTransferId: "tr-loan-1",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: "co-b"
        }
      ]);
      (tx.registeredCompanyTransferExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { transferId: "tr-loan-1", status: "confirmed", amountCents: 50000_00n },
        { transferId: "tr-rep-1", status: "confirmed", amountCents: 10000_00n }
      ]);

      // InterEntity:
      // 1) proxy_payment: A owes B 15,000, reversal decrease 5,000 => A owes B 10,000
      // 2) outbound_loan_offset: B owes A 8,000, reversal decrease 2,000 => B owes A 6,000
      // 3) outbound_loan_offset: C owes A 4,000, fully reversed 4,000 => 0
      (tx.interEntityRelationshipEntry as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ie-px-1",
          entryKind: "proxy_payment",
          direction: "increase",
          adjustsEntryId: null,
          originalDebtorCompanyId: "co-a",
          creditorCompanyId: "co-b",
          amountCents: 15000_00n
        },
        {
          id: "ie-px-1-rev",
          entryKind: "proxy_payment_reversal",
          direction: "decrease",
          adjustsEntryId: "ie-px-1",
          originalDebtorCompanyId: "co-a",
          creditorCompanyId: "co-b",
          amountCents: 5000_00n
        },
        {
          id: "ie-off-1",
          entryKind: "outbound_loan_offset",
          direction: "increase",
          adjustsEntryId: null,
          originalDebtorCompanyId: "co-b",
          creditorCompanyId: "co-a",
          amountCents: 8000_00n
        },
        {
          id: "ie-off-1-rev",
          entryKind: "outbound_loan_offset_reversal",
          direction: "decrease",
          adjustsEntryId: "ie-off-1",
          originalDebtorCompanyId: "co-b",
          creditorCompanyId: "co-a",
          amountCents: 2000_00n
        },
        {
          id: "ie-off-2",
          entryKind: "outbound_loan_offset",
          direction: "increase",
          adjustsEntryId: null,
          originalDebtorCompanyId: "co-c",
          creditorCompanyId: "co-a",
          amountCents: 4000_00n
        },
        {
          id: "ie-off-2-rev",
          entryKind: "outbound_loan_offset_reversal",
          direction: "decrease",
          adjustsEntryId: "ie-off-2",
          originalDebtorCompanyId: "co-c",
          creditorCompanyId: "co-a",
          amountCents: 4000_00n
        }
      ]);

      // Inbound project invoices for co-a = 80,000 - 10,000 (red) = 70,000
      // (non-project daily invoice 5,000 and outbound invoice 99,999 both ignored!)
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { owningCompanyEntityId: "co-a", projectId: "p-1", direction: "inbound", sourceBusinessType: "global_clearing_invoice", totalAmountCents: 80000_00n },
        { owningCompanyEntityId: "co-a", projectId: "p-1", direction: "inbound", sourceBusinessType: "global_clearing_invoice_red", totalAmountCents: 10000_00n },
        { owningCompanyEntityId: "co-a", projectId: null, direction: "inbound", sourceBusinessType: "global_clearing_invoice", totalAmountCents: 5000_00n },
        { owningCompanyEntityId: "co-a", projectId: "p-1", direction: "outbound", sourceBusinessType: "global_clearing_invoice", totalAmountCents: 99999_00n }
      ]);

      const operatingProjectionMock = {
        getProjectView: jest.fn(),
        getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
          if (input.companyEntityId === "co-a") {
            return Promise.resolve(
              makeProjectionView({
                confirmedIncomeYuan: "200000.0000",
                confirmedCostYuan: "100000.0000",
                currentOperatingProfitYuan: "100000.0000",
                payableCents: "2500000"
              })
            );
          }
          return Promise.resolve(makeProjectionView({}));
        })
      };

      const internalBankMock = {
        getSummary: jest.fn().mockResolvedValue({
          physicalAccounts: [
            {
              scopeKey: "company:co-a",
              accountKind: "company",
              companyEntityId: "co-a",
              confirmedBalanceYuan: "300000.50",
              asOfDate: "2026-12-17"
            }
          ],
          projects: []
        })
      };

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        operatingProjectionMock as never,
        internalBankMock as never
      );

      const res = await service.getCompaniesMatrixReport("u-gm", fixedNow);
      expect(res.companies).toHaveLength(3);

      // Matrix edges:
      // B owes A: transferLoan 40,000 + outboundLoanOffset 6,000 = 46,000
      // A owes B: proxyPayment 10,000 = 10,000
      // C -> A was fully reversed => absent from matrix
      expect(res.matrix).toHaveLength(2);
      const bToA = res.matrix.find(
        (m) => m.debtorCompanyId === "co-b" && m.creditorCompanyId === "co-a"
      )!;
      expect(bToA).toMatchObject({
        transferLoanYuan: "40000.00",
        proxyPaymentYuan: "0.00",
        outboundLoanOffsetYuan: "6000.00",
        totalDebtYuan: "46000.00"
      });
      const aToB = res.matrix.find(
        (m) => m.debtorCompanyId === "co-a" && m.creditorCompanyId === "co-b"
      )!;
      expect(aToB).toMatchObject({
        transferLoanYuan: "0.00",
        proxyPaymentYuan: "10000.00",
        outboundLoanOffsetYuan: "0.00",
        totalDebtYuan: "10000.00"
      });

      // Net pairs (3 companies => 3 pairs)
      expect(res.netPairs).toHaveLength(3);
      const abPair = res.netPairs.find(
        (p) => p.companyAId === "co-a" && p.companyBId === "co-b"
      )!;
      expect(abPair).toMatchObject({
        aOwesBYuan: "10000.00",
        bOwesAYuan: "46000.00",
        netDebtorCompanyId: "co-b",
        netCreditorCompanyId: "co-a",
        netAmountYuan: "36000.00"
      });
      const acPair = res.netPairs.find(
        (p) => p.companyAId === "co-a" && p.companyBId === "co-c"
      )!;
      expect(acPair).toMatchObject({
        netDebtorCompanyId: null,
        netCreditorCompanyId: null,
        netAmountYuan: "0.00"
      });

      // Conservation: sum of netInterCompanyReceivableYuan across all companies === 0
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      const coC = res.companies.find((c) => c.companyId === "co-c")!;
      expect(coA).toMatchObject({
        registeredBalanceYuan: "300000.50",
        asOfDate: "2026-12-17",
        confirmedRevenueYuan: "200000.00",
        confirmedCostYuan: "100000.00",
        operatingProfitYuan: "100000.00",
        unpaidPayableYuan: "25000.00",
        invoicedYuan: "70000.00",
        uninvoicedYuan: "30000.00",
        netInterCompanyReceivableYuan: "36000.00"
      });
      expect(coB.netInterCompanyReceivableYuan).toBe("-36000.00");
      expect(coC.netInterCompanyReceivableYuan).toBe("0.00");
      const netSum = res.companies.reduce(
        (acc, c) => acc + decimalOrStringToCents(c.netInterCompanyReceivableYuan),
        0n
      );
      expect(netSum).toBe(0n);
    });

    it("merges Wave 2 company-entity ContractInvoiceReceipt and takeover historicalInvoicedCents into Tab3 invoiced/uninvoiced without double-counting legacy invoices", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲建工公司", isActive: true },
        { id: "co-b", name: "乙装饰公司", isActive: true }
      ]);
      // Legacy InvoiceRecord: co-a has 20,000 inbound project invoice
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          owningCompanyEntityId: "co-a",
          projectId: "p-1",
          direction: "inbound",
          sourceBusinessType: "global_clearing_invoice",
          totalAmountCents: 20_000_00n
        }
      ]);
      // New ContractInvoiceReceipt: co-a +35,000 and -5,000 red offset = +30,000; co-b +15,000
      (tx.contractInvoiceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { companyEntityId: "co-a", amountCents: 35_000_00n },
        { companyEntityId: "co-a", amountCents: -5_000_00n },
        { companyEntityId: "co-b", amountCents: 15_000_00n }
      ]);
      // Confirmed takeover opening invoiced: c-our (co-a, our_company) +10,000; c-aff (affiliate) ignored!
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { contractId: "c-our", contractVersionId: "cv-our", historicalInvoicedCents: 10_000_00n },
        { contractId: "c-aff", contractVersionId: "cv-aff", historicalInvoicedCents: 99_000_00n }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-our",
          contractId: "c-our",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a"
        },
        {
          id: "cv-aff",
          contractId: "c-aff",
          status: "effective",
          signingSubjectType: "affiliate",
          companyEntityIdSnapshot: null
        }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "c-our", companyEntityId: "co-a" },
        { id: "c-aff", companyEntityId: null }
      ]);

      const operatingProjectionMock = {
        getProjectView: jest.fn(),
        getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
          if (input.companyEntityId === "co-a") {
            return Promise.resolve(
              makeProjectionView({
                confirmedIncomeYuan: "150000.0000",
                confirmedCostYuan: "100000.0000",
                currentOperatingProfitYuan: "50000.0000",
                payableCents: "1000000"
              })
            );
          }
          return Promise.resolve(
            makeProjectionView({
              confirmedIncomeYuan: "40000.0000",
              confirmedCostYuan: "20000.0000",
              currentOperatingProfitYuan: "20000.0000",
              payableCents: "0"
            })
          );
        })
      };
      const internalBankMock = {
        getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] })
      };

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        operatingProjectionMock as never,
        internalBankMock as never
      );
      const res = await service.getCompaniesMatrixReport("u-fd", fixedNow);
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      // co-a invoiced = 20,000 (legacy) + 30,000 (receipts net) + 10,000 (opening) = 60,000; uninvoiced = 100,000 - 60,000 = 40,000
      expect(coA.invoicedYuan).toBe("60000.00");
      expect(coA.uninvoicedYuan).toBe("40000.00");
      // co-b invoiced = 15,000; uninvoiced = 20,000 - 15,000 = 5,000
      expect(coB.invoicedYuan).toBe("15000.00");
      expect(coB.uninvoicedYuan).toBe("5000.00");
    });

    it("includes company-to-company advances, principal returns, CompanyTransferOriginalDebtCorrection, deactivated company with open debt, nonOperatingIncomeYuan, and null dataIncomplete", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲公司", isActive: true },
        { id: "co-b", name: "乙公司", isActive: true },
        { id: "co-old", name: "停用丙公司", isActive: false },
        { id: "co-dead", name: "停用零往来丁公司", isActive: false }
      ]);
      // Company A transferred 10,000 loan to B, and B also had op-1 10,000 owed to A.
      // Repayment tr-rep-1 paid 6,000 targeting loan:tr-loan-1, THEN confirmed debt correction moved it to operational:op-1!
      (tx.companyTransfer as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tr-loan-1",
          kind: "loan",
          status: "approved",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-b",
          originalTransferId: null,
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: null
        },
        {
          id: "tr-rep-1",
          kind: "repayment",
          status: "approved",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          originalTransferId: "tr-loan-1",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: "co-b"
        }
      ]);
      (tx.companyTransferEvent as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ev-loan-in", transferId: "tr-loan-1", kind: "incoming", amountCents: 10_000_00n, outgoingEventId: "ev-loan-out", returnedIncomingEventId: null },
        { id: "ev-rep-out", transferId: "tr-rep-1", kind: "outgoing", amountCents: 6_000_00n, outgoingEventId: null, returnedIncomingEventId: null },
        { id: "ev-rep-in", transferId: "tr-rep-1", kind: "incoming", amountCents: 6_000_00n, outgoingEventId: "ev-rep-out", returnedIncomingEventId: null }
      ]);
      (tx.companyTransferOriginalDebtCorrection as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "corr-debt-1",
          outgoingEventId: "ev-rep-out",
          originalSource: "loan:tr-loan-1",
          targetOriginalSource: "operational:op-1"
        }
      ]);
      (tx.registeredOperationalPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "op-1", originalDebtorCompanyId: "co-b", actualPayerCompanyId: "co-a", amountCents: 10_000_00n }
      ]);
      // Deactivated co-old advanced 20,000 into co-a's account; formal return 5,000 + backfill return 3,000 => co-a owes co-old 12,000!
      (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "adv-co-1",
          contributorKind: "company",
          contributorKey: "company:co-old",
          contributorId: "co-old",
          amountYuan: new Prisma.Decimal("20000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          receivedOn: "2026-05-01",
          createdAt: new Date("2026-05-01T00:00:00Z"),
          account: { kind: "company", companyEntityId: "co-a" }
        }
      ]);
      (tx.registeredPrincipalReturnPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ret-1",
          amountYuan: new Prisma.Decimal("5000.0000"),
          application: { sourceKind: "advance_receipt", sourceId: "adv-co-1" }
        }
      ]);
      (tx.principalRepaymentBackfillRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-ret-1",
          contributorKind: "company",
          contributorKey: "company:co-old",
          contributorId: "co-old",
          companyEntityId: "co-a",
          amountYuan: new Prisma.Decimal("3000.0000"),
          paidOn: "2026-06-01",
          createdAt: new Date("2026-06-01T00:00:00Z"),
          account: null
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        {
          getProjectView: jest.fn(),
          getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
            if (input.companyEntityId === "co-a") {
              return Promise.resolve(
                makeProjectionView({
                  confirmedIncomeYuan: "100000.0000",
                  nonOperatingIncomeYuan: "3000.0000",
                  confirmedCostYuan: "60000.0000",
                  currentOperatingProfitYuan: "43000.0000",
                  payableCents: "500000"
                })
              );
            }
            if (input.companyEntityId === "co-b") {
              return Promise.resolve(
                makeProjectionView({
                  confirmedCostYuan: null,
                  currentOperatingProfitYuan: null,
                  payableCents: null,
                  moneyComplete: false
                })
              );
            }
            return Promise.resolve(makeProjectionView({}));
          })
        } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never
      );

      const res = await service.getCompaniesMatrixReport("u-boss", fixedNow);
      // Includes co-a, co-b, and deactivated co-old (has open debt); excludes co-dead
      expect(res.companies.map((c) => c.companyId)).toEqual(["co-a", "co-b", "co-old"]);
      // After debt correction moved 6,000 repayment from loan:tr-loan-1 to operational:op-1:
      // B owes A transferLoan 10,000 + proxyPayment (10,000 - 6,000 = 4,000) = 14,000
      const bToA = res.matrix.find((m) => m.debtorCompanyId === "co-b" && m.creditorCompanyId === "co-a")!;
      expect(bToA).toMatchObject({
        transferLoanYuan: "10000.00",
        proxyPaymentYuan: "4000.00",
        companyAdvanceYuan: "0.00",
        totalDebtYuan: "14000.00"
      });
      // A owes deactivated co-old companyAdvance 20,000 - 5,000 - 3,000 = 12,000
      const aToOld = res.matrix.find((m) => m.debtorCompanyId === "co-a" && m.creditorCompanyId === "co-old")!;
      expect(aToOld).toMatchObject({
        companyAdvanceYuan: "12000.00",
        totalDebtYuan: "12000.00"
      });
      // Non-operating income & null preservation
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      expect(coA.nonOperatingIncomeYuan).toBe("3000.00");
      expect(coA.dataIncomplete).toBe(false);
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      expect(coB.confirmedCostYuan).toBeNull();
      expect(coB.operatingProfitYuan).toBeNull();
      expect(coB.unpaidPayableYuan).toBeNull();
      expect(coB.uninvoicedYuan).toBeNull();
      expect(coB.dataIncomplete).toBe(true);
      const coOld = res.companies.find((c) => c.companyId === "co-old")!;
      expect(coOld.isActive).toBe(false);
    });

    it("includes RegisteredOperationalPayment, ContractProxyExecution, FundMovementRelationshipEntry, and third-party on-behalf repayments", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲公司" },
        { id: "co-b", name: "乙公司" },
        { id: "co-c", name: "丙公司" }
      ]);
      // Third-party repayment: C pays B 5,000 on behalf of A for operational payment op-1 (original 12,000)
      // => A still owes B 7,000 (proxyPayment) AND A now owes C 5,000 (transferLoan)!
      (tx.registeredOperationalPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "op-1", originalDebtorCompanyId: "co-a", actualPayerCompanyId: "co-b", amountCents: 12000_00n }
      ]);
      (tx.companyTransfer as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tr-ob-1",
          kind: "repayment",
          status: "approved",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          originalTransferId: null,
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: "op-1",
          repaymentDebtorCompanyId: "co-a"
        }
      ]);
      (tx.registeredCompanyTransferExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { transferId: "tr-ob-1", status: "confirmed", amountCents: 5000_00n }
      ]);
      (tx.contractProxyExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cpx-1",
          entryKind: "payment",
          originalId: null,
          amountCents: 3000_00n,
          frozenSource: {
            debtor: { kind: "participating_company", id: "co-b" },
            actualPayer: { kind: "participating_company", id: "co-c" }
          }
        }
      ]);
      (tx.fundMovementRelationshipEntry as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "fm-1",
          direction: "increase",
          adjustsEntryId: null,
          debtorCompanyEntityId: "co-b",
          creditorCompanyEntityId: "co-c",
          amountCents: 4000_00n
        },
        {
          id: "fm-1-dec",
          direction: "decrease",
          adjustsEntryId: "fm-1",
          debtorCompanyEntityId: "co-b",
          creditorCompanyEntityId: "co-c",
          amountCents: 1000_00n
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        {
          getProjectView: jest.fn(),
          getCompanyView: jest.fn().mockResolvedValue(makeProjectionView({}))
        } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never
      );

      const res = await service.getCompaniesMatrixReport("u-boss", fixedNow);
      expect(
        res.matrix.find((m) => m.debtorCompanyId === "co-a" && m.creditorCompanyId === "co-b")
      ).toMatchObject({ proxyPaymentYuan: "7000.00", totalDebtYuan: "7000.00" });
      expect(
        res.matrix.find((m) => m.debtorCompanyId === "co-a" && m.creditorCompanyId === "co-c")
      ).toMatchObject({ transferLoanYuan: "5000.00", totalDebtYuan: "5000.00" });
      expect(
        res.matrix.find((m) => m.debtorCompanyId === "co-b" && m.creditorCompanyId === "co-c")
      ).toMatchObject({ proxyPaymentYuan: "6000.00", totalDebtYuan: "6000.00" });

      const netSum = res.companies.reduce(
        (acc, c) => acc + decimalOrStringToCents(c.netInterCompanyReceivableYuan),
        0n
      );
      expect(netSum).toBe(0n);
    });

    it("merges Wave 2 company-entity ContractInvoiceReceipt and takeover historicalInvoicedCents into Tab3 invoiced/uninvoiced without double-counting legacy invoices", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲建工公司", isActive: true },
        { id: "co-b", name: "乙装饰公司", isActive: true }
      ]);
      // Legacy InvoiceRecord: co-a has 20,000 inbound project invoice
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          owningCompanyEntityId: "co-a",
          projectId: "p-1",
          direction: "inbound",
          sourceBusinessType: "global_clearing_invoice",
          totalAmountCents: 20_000_00n
        }
      ]);
      // New ContractInvoiceReceipt: co-a +35,000 and -5,000 red offset = +30,000; co-b +15,000
      (tx.contractInvoiceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { companyEntityId: "co-a", amountCents: 35_000_00n },
        { companyEntityId: "co-a", amountCents: -5_000_00n },
        { companyEntityId: "co-b", amountCents: 15_000_00n }
      ]);
      // Confirmed takeover opening invoiced: c-our (co-a, our_company) +10,000; c-aff (affiliate) ignored!
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { contractId: "c-our", contractVersionId: "cv-our", historicalInvoicedCents: 10_000_00n },
        { contractId: "c-aff", contractVersionId: "cv-aff", historicalInvoicedCents: 99_000_00n }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-our",
          contractId: "c-our",
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a"
        },
        {
          id: "cv-aff",
          contractId: "c-aff",
          status: "effective",
          signingSubjectType: "affiliate",
          companyEntityIdSnapshot: null
        }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "c-our", companyEntityId: "co-a" },
        { id: "c-aff", companyEntityId: null }
      ]);

      const operatingProjectionMock = {
        getProjectView: jest.fn(),
        getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
          if (input.companyEntityId === "co-a") {
            return Promise.resolve(
              makeProjectionView({
                confirmedIncomeYuan: "150000.0000",
                confirmedCostYuan: "100000.0000",
                currentOperatingProfitYuan: "50000.0000",
                payableCents: "1000000"
              })
            );
          }
          return Promise.resolve(
            makeProjectionView({
              confirmedIncomeYuan: "40000.0000",
              confirmedCostYuan: "20000.0000",
              currentOperatingProfitYuan: "20000.0000",
              payableCents: "0"
            })
          );
        })
      };
      const internalBankMock = {
        getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] })
      };

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        operatingProjectionMock as never,
        internalBankMock as never
      );
      const res = await service.getCompaniesMatrixReport("u-fd", fixedNow);
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      // co-a invoiced = 20,000 (legacy) + 30,000 (receipts net) + 10,000 (opening) = 60,000; uninvoiced = 100,000 - 60,000 = 40,000
      expect(coA.invoicedYuan).toBe("60000.00");
      expect(coA.uninvoicedYuan).toBe("40000.00");
      // co-b invoiced = 15,000; uninvoiced = 20,000 - 15,000 = 5,000
      expect(coB.invoicedYuan).toBe("15000.00");
      expect(coB.uninvoicedYuan).toBe("5000.00");
    });

    it("includes company-to-company advances, principal returns, CompanyTransferOriginalDebtCorrection, deactivated company with open debt, nonOperatingIncomeYuan, and null dataIncomplete", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲公司", isActive: true },
        { id: "co-b", name: "乙公司", isActive: true },
        { id: "co-old", name: "停用丙公司", isActive: false },
        { id: "co-dead", name: "停用零往来丁公司", isActive: false }
      ]);
      // Company A transferred 10,000 loan to B, and B also had op-1 10,000 owed to A.
      // Repayment tr-rep-1 paid 6,000 targeting loan:tr-loan-1, THEN confirmed debt correction moved it to operational:op-1!
      (tx.companyTransfer as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "tr-loan-1",
          kind: "loan",
          status: "approved",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-b",
          originalTransferId: null,
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: null
        },
        {
          id: "tr-rep-1",
          kind: "repayment",
          status: "approved",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          originalTransferId: "tr-loan-1",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          repaymentDebtorCompanyId: "co-b"
        }
      ]);
      (tx.companyTransferEvent as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ev-loan-in", transferId: "tr-loan-1", kind: "incoming", amountCents: 10_000_00n, outgoingEventId: "ev-loan-out", returnedIncomingEventId: null },
        { id: "ev-rep-out", transferId: "tr-rep-1", kind: "outgoing", amountCents: 6_000_00n, outgoingEventId: null, returnedIncomingEventId: null },
        { id: "ev-rep-in", transferId: "tr-rep-1", kind: "incoming", amountCents: 6_000_00n, outgoingEventId: "ev-rep-out", returnedIncomingEventId: null }
      ]);
      (tx.companyTransferOriginalDebtCorrection as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "corr-debt-1",
          outgoingEventId: "ev-rep-out",
          originalSource: "loan:tr-loan-1",
          targetOriginalSource: "operational:op-1"
        }
      ]);
      (tx.registeredOperationalPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "op-1", originalDebtorCompanyId: "co-b", actualPayerCompanyId: "co-a", amountCents: 10_000_00n }
      ]);
      // Deactivated co-old advanced 20,000 into co-a's account; formal return 5,000 + backfill return 3,000 => co-a owes co-old 12,000!
      (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "adv-co-1",
          contributorKind: "company",
          contributorKey: "company:co-old",
          contributorId: "co-old",
          amountYuan: new Prisma.Decimal("20000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          receivedOn: "2026-05-01",
          createdAt: new Date("2026-05-01T00:00:00Z"),
          account: { kind: "company", companyEntityId: "co-a" }
        }
      ]);
      (tx.registeredPrincipalReturnPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ret-1",
          amountYuan: new Prisma.Decimal("5000.0000"),
          application: { sourceKind: "advance_receipt", sourceId: "adv-co-1" }
        }
      ]);
      (tx.principalRepaymentBackfillRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-ret-1",
          contributorKind: "company",
          contributorKey: "company:co-old",
          contributorId: "co-old",
          companyEntityId: "co-a",
          amountYuan: new Prisma.Decimal("3000.0000"),
          paidOn: "2026-06-01",
          createdAt: new Date("2026-06-01T00:00:00Z"),
          account: null
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        {
          getProjectView: jest.fn(),
          getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
            if (input.companyEntityId === "co-a") {
              return Promise.resolve(
                makeProjectionView({
                  confirmedIncomeYuan: "100000.0000",
                  nonOperatingIncomeYuan: "3000.0000",
                  confirmedCostYuan: "60000.0000",
                  currentOperatingProfitYuan: "43000.0000",
                  payableCents: "500000"
                })
              );
            }
            if (input.companyEntityId === "co-b") {
              return Promise.resolve(
                makeProjectionView({
                  confirmedCostYuan: null,
                  currentOperatingProfitYuan: null,
                  payableCents: null,
                  moneyComplete: false
                })
              );
            }
            return Promise.resolve(makeProjectionView({}));
          })
        } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never
      );

      const res = await service.getCompaniesMatrixReport("u-boss", fixedNow);
      // Includes co-a, co-b, and deactivated co-old (has open debt); excludes co-dead
      expect(res.companies.map((c) => c.companyId)).toEqual(["co-a", "co-b", "co-old"]);
      // After debt correction moved 6,000 repayment from loan:tr-loan-1 to operational:op-1:
      // B owes A transferLoan 10,000 + proxyPayment (10,000 - 6,000 = 4,000) = 14,000
      const bToA = res.matrix.find((m) => m.debtorCompanyId === "co-b" && m.creditorCompanyId === "co-a")!;
      expect(bToA).toMatchObject({
        transferLoanYuan: "10000.00",
        proxyPaymentYuan: "4000.00",
        companyAdvanceYuan: "0.00",
        totalDebtYuan: "14000.00"
      });
      // A owes deactivated co-old companyAdvance 20,000 - 5,000 - 3,000 = 12,000
      const aToOld = res.matrix.find((m) => m.debtorCompanyId === "co-a" && m.creditorCompanyId === "co-old")!;
      expect(aToOld).toMatchObject({
        companyAdvanceYuan: "12000.00",
        totalDebtYuan: "12000.00"
      });
      // Non-operating income & null preservation
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      expect(coA.nonOperatingIncomeYuan).toBe("3000.00");
      expect(coA.dataIncomplete).toBe(false);
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      expect(coB.confirmedCostYuan).toBeNull();
      expect(coB.operatingProfitYuan).toBeNull();
      expect(coB.unpaidPayableYuan).toBeNull();
      expect(coB.uninvoicedYuan).toBeNull();
      expect(coB.dataIncomplete).toBe(true);
      const coOld = res.companies.find((c) => c.companyId === "co-old")!;
      expect(coOld.isActive).toBe(false);
    });
  });

  describe("4. Company overhead & financial expense P&L report", () => {
    it("aggregates all 6 non-project streams without double counting general procurement claims and computes exact monthly & annual totals", async () => {
      const tx = makeBaseTx(["finance_accountant"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲建工公司" }
      ]);

      // 2 expense claims:
      // - ec-1: standalone office reimbursement 3,000.00 minus refund 500.00 => 2,500.00 in 2026-03
      // - ec-gp: linked to gp-1 (must NOT be double-counted in reimbursementExpense!)
      (tx.expenseClaim as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ec-1",
          code: "BX-001",
          claimType: "reimbursement",
          generalProcurementId: null,
          linkedProcurementKind: null,
          companyEntityId: "co-a",
          companyEntityNameSnapshot: "甲建工公司",
          paymentSubjectNameSnapshot: "甲建工公司",
          applicantNameSnapshot: "张三",
          reason: "办公水电费",
          requestedAmountCents: 3000_00n,
          requestedAmountYuan: null,
          approvedAt: new Date("2026-03-10T04:00:00Z"),
          updatedAt: new Date("2026-03-10T04:00:00Z"),
          createdAt: new Date("2026-03-09T04:00:00Z")
        },
        {
          id: "ec-gp",
          code: "BX-002",
          claimType: "reimbursement",
          generalProcurementId: "gp-1",
          linkedProcurementKind: "general",
          companyEntityId: "co-a",
          companyEntityNameSnapshot: "甲建工公司",
          paymentSubjectNameSnapshot: "甲建工公司",
          applicantNameSnapshot: "李四",
          reason: "打印纸采购报销",
          requestedAmountCents: 1800_00n,
          requestedAmountYuan: null,
          approvedAt: new Date("2026-03-15T04:00:00Z"),
          updatedAt: new Date("2026-03-15T04:00:00Z"),
          createdAt: new Date("2026-03-14T04:00:00Z")
        }
      ]);
      (tx.expenseClaimPaymentExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ece-1", expenseClaimId: "ec-1" }
      ]);
      (tx.paymentExecutionRefund as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { expenseClaimPaymentExecutionId: "ece-1", amountCents: 500_00n }
      ]);

      // General procurement gp-1 has an ActualPurchaseBatch of 1,800.00 => counted ONCE in generalProcurementYuan
      (tx.generalProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "gp-1",
          code: "ZHCG-001",
          status: "closed",
          category: "office_supplies",
          reason: "总部打印纸采购",
          companyEntityId: "co-a",
          companyNameSnapshot: "甲建工公司",
          requestedAmountCents: 1800_00n,
          estimatedAmount: null,
          archivedAt: new Date("2026-03-16T04:00:00Z"),
          closedAt: new Date("2026-03-16T04:00:00Z"),
          updatedAt: new Date("2026-03-16T04:00:00Z"),
          createdAt: new Date("2026-03-12T04:00:00Z")
        }
      ]);
      (tx.actualPurchaseBatch as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "apb-1",
          procurementId: "gp-1",
          supplierName: "得力办公",
          effectiveTotalAmountCents: 1800_00n,
          costConfirmedAt: new Date("2026-03-15T06:00:00Z"),
          createdAt: new Date("2026-03-15T06:00:00Z")
        }
      ]);

      // Bank fees: attached 12.50 in March + standalone 30.00 in April (another year 2025 excluded!)
      (tx.bankFeeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-1",
          code: "SXF-001",
          entryMode: "attached_to_payment",
          feeCategory: "wire_transfer_fee",
          accountNameSnapshot: "甲建工基本户",
          sourceBusinessCodeSnapshot: "FK-001",
          amountCents: 12_50n,
          occurredOn: "2026-03-20",
          note: null
        },
        {
          id: "bf-2",
          code: "SXF-002",
          entryMode: "standalone",
          feeCategory: "account_management_fee",
          accountNameSnapshot: "甲建工基本户",
          sourceBusinessCodeSnapshot: null,
          amountCents: 30_00n,
          occurredOn: "2026-04-05",
          note: "账户年费"
        },
        {
          id: "bf-old",
          code: "SXF-OLD",
          entryMode: "standalone",
          feeCategory: "account_management_fee",
          accountNameSnapshot: "甲建工基本户",
          sourceBusinessCodeSnapshot: null,
          amountCents: 999_00n,
          occurredOn: "2025-12-20",
          note: "去年费用"
        }
      ]);

      // Company pool cash return handling fee: 200.00 in March
      (tx.projectCashReturnRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cr-1",
          code: "XJHL-001",
          linkedCompanyNameSnapshot: "甲建工公司",
          counterpartyName: "混池回流",
          handlingFeeAmountCents: 200_00n,
          receivedOn: "2026-03-22",
          note: "回流手续费"
        }
      ]);

      // Non-project bad debt write-off: 1,000.00 in March
      (tx.outboundLoanWriteOff as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "wo-1",
          code: "HZHX-001",
          outboundLoanId: "ol-99",
          borrowerNameSnapshot: "失信借款人",
          sourceCompanyEntityId: "co-a",
          amountYuan: new Prisma.Decimal("1000.0000"),
          reason: "法院终本执行无法收回",
          approvedAt: new Date("2026-03-25T02:00:00Z"),
          createdAt: new Date("2026-03-24T02:00:00Z")
        }
      ]);

      // Non-project non-operating income: 600.00 in March
      (tx.nonOperatingIncomeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "noi-1",
          code: "YYW-001",
          incomeCategory: "bank_interest",
          accountNameSnapshot: "甲建工基本户",
          payerName: "招商银行",
          amountCents: 600_00n,
          receivedOn: "2026-03-28",
          note: "季度结息"
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      // Full year 2026
      const yearly = await service.getCompanyOverheadReport("u-acc", { year: "2026" }, fixedNow);
      expect(yearly.year).toBe(2026);
      expect(yearly.month).toBeNull();
      expect(yearly.monthlyRows).toHaveLength(12);
      expect(yearly.summary).toMatchObject({
        reimbursementExpenseYuan: "2500.00",
        employeeReimbursementOnlyYuan: "2500.00",
        companyHistoryAndBackfillYuan: "0.00",
        generalProcurementYuan: "1800.00",
        bankFeeYuan: "42.50",
        cashReturnFeeYuan: "200.00",
        badDebtLossYuan: "1000.00",
        totalOverheadExpenseYuan: "5542.50",
        nonOperatingIncomeYuan: "600.00",
        netCompanyOverheadYuan: "4942.50"
      });
      expect(yearly.recentItems).toHaveLength(7);
      expect(yearly.totalItemCount).toBe(7);
      expect(yearly.recentItemsTruncated).toBe(false);
      // Sorted by occurredOn desc => 2026-04-05 bank fee first
      expect(yearly.recentItems[0]!.occurredOn).toBe("2026-04-05");
      expect(yearly.recentItems[0]!.direction).toBe("expense");

      // Filtered to month=3
      const march = await service.getCompanyOverheadReport(
        "u-acc",
        { year: "2026", month: "3" },
        fixedNow
      );
      expect(march.month).toBe(3);
      expect(march.monthlyRows).toHaveLength(1);
      expect(march.monthlyRows[0]!.month).toBe("2026-03");
      expect(march.summary).toMatchObject({
        reimbursementExpenseYuan: "2500.00",
        generalProcurementYuan: "1800.00",
        bankFeeYuan: "12.50",
        cashReturnFeeYuan: "200.00",
        badDebtLossYuan: "1000.00",
        totalOverheadExpenseYuan: "5512.50",
        nonOperatingIncomeYuan: "600.00",
        netCompanyOverheadYuan: "4912.50"
      });

      // Invalid year/month validation
      await expect(
        service.getCompanyOverheadReport("u-acc", { year: "1999" }, fixedNow)
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.getCompanyOverheadReport("u-acc", { year: "2026", month: "13" }, fixedNow)
      ).rejects.toThrow(BadRequestException);
    });

    it("supports legacy V1 archived general procurement and negative netCompanyOverheadYuan when income exceeds expenses", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.generalProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "gp-v1",
          code: "ZHCG-V1",
          status: "archived",
          category: "office",
          reason: "旧版办公设备采购",
          companyEntityId: null,
          companyNameSnapshot: "总部",
          requestedAmountCents: null,
          estimatedAmount: new Prisma.Decimal("500.2500"),
          archivedAt: new Date("2026-05-05T02:00:00Z"),
          closedAt: null,
          updatedAt: new Date("2026-05-05T02:00:00Z"),
          createdAt: new Date("2026-05-01T02:00:00Z")
        }
      ]);
      (tx.nonOperatingIncomeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "noi-big",
          code: "YYW-BIG",
          incomeCategory: "government_subsidy",
          accountNameSnapshot: "甲基本户",
          payerName: "财政局",
          amountCents: 2000_00n,
          receivedOn: "2026-05-10",
          note: "稳岗补贴"
        }
      ]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );
      const res = await service.getCompanyOverheadReport(
        "u-admin",
        { year: "2026", month: "5" },
        fixedNow
      );
      expect(res.summary).toMatchObject({
        reimbursementExpenseYuan: "0.00",
        generalProcurementYuan: "500.25",
        bankFeeYuan: "0.00",
        cashReturnFeeYuan: "0.00",
        badDebtLossYuan: "0.00",
        totalOverheadExpenseYuan: "500.25",
        nonOperatingIncomeYuan: "2000.00",
        netCompanyOverheadYuan: "-1499.75"
      });
    });

    it("includes net CompanyHistoryExpenseFact and non-project non-loan OfflinePaidBackfillRecord while excluding employee_loan", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-ss", name: "云南署舜建筑有限公司" },
        { id: "co-gx", name: "云南亘旭商贸有限责任公司" }
      ]);

      // Company history expenses:
      // - f-keep: original 1000.00 in March (kept)
      // - f-old: original 500.00 in March, reversed by f-rev, replaced by f-new 620.50 in April (only f-new kept!)
      // - f-prev-year: 2025-12-31 (excluded by year filter)
      (tx.companyHistoryExpenseFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "f-keep",
          entryKind: "original",
          adjustsFactId: null,
          businessRef: "GSFY-001",
          companyEntityId: "co-ss",
          companyNameSnapshot: "云南署舜建筑有限公司",
          occurredAt: new Date("2026-03-10T00:00:00.000Z"),
          costCategoryCode: "office_expense",
          costCents: 100_000n,
          valuesSnapshot: { sourceDescription: "房租物业费" }
        },
        {
          id: "f-old",
          entryKind: "original",
          adjustsFactId: null,
          businessRef: "GSFY-002",
          companyEntityId: "co-gx",
          companyNameSnapshot: "云南亘旭商贸有限责任公司",
          occurredAt: new Date("2026-03-15T00:00:00.000Z"),
          costCategoryCode: "office_expense",
          costCents: 50_000n,
          valuesSnapshot: { sourceDescription: "差旅费（待更正原值）" }
        },
        {
          id: "f-rev",
          entryKind: "reversal",
          adjustsFactId: "f-old",
          businessRef: "GSFY-002",
          companyEntityId: "co-gx",
          companyNameSnapshot: "云南亘旭商贸有限责任公司",
          occurredAt: new Date("2026-03-15T00:00:00.000Z"),
          costCategoryCode: "office_expense",
          costCents: -50_000n,
          valuesSnapshot: { sourceDescription: "差旅费（冲销）" }
        },
        {
          id: "f-new",
          entryKind: "replacement",
          adjustsFactId: "f-old",
          businessRef: "GSFY-002",
          companyEntityId: "co-gx",
          companyNameSnapshot: "云南亘旭商贸有限责任公司",
          occurredAt: new Date("2026-04-02T00:00:00.000Z"),
          costCategoryCode: "office_expense",
          costCents: 62_050n,
          valuesSnapshot: { sourceDescription: "差旅费（更正后）" }
        },
        {
          id: "f-prev-year",
          entryKind: "original",
          adjustsFactId: null,
          businessRef: "GSFY-OLD",
          companyEntityId: "co-ss",
          companyNameSnapshot: "云南署舜建筑有限公司",
          occurredAt: new Date("2025-12-31T00:00:00.000Z"),
          costCategoryCode: "office_expense",
          costCents: 999_900n,
          valuesSnapshot: { sourceDescription: "跨年费用" }
        }
      ]);

      // Non-project offline paid backfills:
      // - bf-reimb (included_in_opening, expense_reimbursement): 200.00 in March -> INCLUDED
      // - bf-inc (post_opening_deduct, incidental_expense): 300.25 in April -> INCLUDED
      // - bf-loan (employee_loan): 50000.00 in March -> STRICTLY EXCLUDED (even if mock ignores where clause!)
      // - bf-project (projectId !== null): 800.00 -> STRICTLY EXCLUDED
      // - bf-reversed (reversedAt !== null): 400.00 -> STRICTLY EXCLUDED
      (tx.offlinePaidBackfillRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-reimb",
          code: "BL-20260320-001",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "expense_reimbursement",
          accountNameSnapshot: "署舜建行1095",
          companyEntityId: "co-ss",
          payeeName: "张三",
          summary: "办公耗材报销",
          paidOn: "2026-03-20",
          paidAmountCents: 20_000n
        },
        {
          id: "bf-inc",
          code: "BL-20260405-002",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "incidental_expense",
          accountNameSnapshot: "亘旭建行",
          companyEntityId: "co-gx",
          payeeName: "税务局",
          summary: "税费直接缴纳",
          paidOn: "2026-04-05",
          paidAmountCents: 30_025n
        },
        {
          id: "bf-loan",
          code: "BL-20260325-003",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "employee_loan",
          accountNameSnapshot: "署舜建行1095",
          companyEntityId: "co-ss",
          payeeName: "李四",
          summary: "员工暂支备用金",
          paidOn: "2026-03-25",
          paidAmountCents: 5_000_000n
        },
        {
          id: "bf-project",
          code: "BL-20260326-004",
          status: "confirmed",
          reversedAt: null,
          projectId: "proj-1",
          businessType: "incidental_expense",
          accountNameSnapshot: "署舜建行1095",
          companyEntityId: "co-ss",
          payeeName: "供应商",
          summary: "项目成本不应入公司费用",
          paidOn: "2026-03-26",
          paidAmountCents: 80_000n
        },
        {
          id: "bf-reversed",
          code: "BL-20260327-005",
          status: "confirmed",
          reversedAt: new Date("2026-03-28T00:00:00.000Z"),
          projectId: null,
          businessType: "incidental_expense",
          accountNameSnapshot: "署舜建行1095",
          companyEntityId: "co-ss",
          payeeName: "已冲销对象",
          summary: "已冲销补录不应计入",
          paidOn: "2026-03-27",
          paidAmountCents: 40_000n
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      // Verify Prisma query includes non-loan backfills AND invoice-offset employee_loan backfills while excluding un-offset loans
      const yearly = await service.getCompanyOverheadReport("u-boss", { year: "2026" }, fixedNow);
      expect(
        (tx.offlinePaidBackfillRecord as Record<string, jest.Mock>).findMany
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            projectId: null,
            status: "confirmed",
            reversedAt: null,
            OR: [
              { businessType: { not: "employee_loan" } },
              { businessType: "employee_loan", loanOffsetAmountCents: { gt: 0n } }
            ]
          }
        })
      );

      // Yearly total = 1000.00 (f-keep) + 620.50 (f-new) + 200.00 (bf-reimb) + 300.25 (bf-inc) = 2120.75
      expect(yearly.summary).toMatchObject({
        reimbursementExpenseYuan: "2120.75",
        employeeReimbursementOnlyYuan: "0.00",
        companyHistoryAndBackfillYuan: "2120.75",
        generalProcurementYuan: "0.00",
        bankFeeYuan: "0.00",
        cashReturnFeeYuan: "0.00",
        badDebtLossYuan: "0.00",
        totalOverheadExpenseYuan: "2120.75",
        nonOperatingIncomeYuan: "0.00",
        netCompanyOverheadYuan: "2120.75"
      });
      expect(yearly.recentItems.map((item) => item.id)).toEqual([
        "bf-inc",
        "f-new",
        "bf-reimb",
        "f-keep"
      ]);
      expect(yearly.recentItems.find((item) => item.id === "bf-loan")).toBeUndefined();
      expect(yearly.recentItems.find((item) => item.id === "f-old")).toBeUndefined();
      expect(yearly.recentItems.find((item) => item.id === "f-rev")).toBeUndefined();
      expect(yearly.recentItems.find((item) => item.id === "bf-reimb")?.categoryLabel).toBe(
        "线下补录员工报销"
      );
      expect(yearly.recentItems.find((item) => item.id === "bf-inc")?.categoryLabel).toBe(
        "线下补录公司费用"
      );
      expect(yearly.recentItems.find((item) => item.id === "f-keep")?.categoryLabel).toBe(
        "公司历史日常费用"
      );

      // March total = 1000.00 (f-keep) + 200.00 (bf-reimb) = 1200.00
      const march = await service.getCompanyOverheadReport(
        "u-boss",
        { year: "2026", month: "3" },
        fixedNow
      );
      expect(march.summary.reimbursementExpenseYuan).toBe("1200.00");
      expect(march.summary.totalOverheadExpenseYuan).toBe("1200.00");
    });
  });

  describe("Excel export audit & monitor hooks", () => {
    it("exports all 4 reports and records audit logs", async () => {
      const tx = makeBaseTx(["chairman"]);
      const auditMock = { record: jest.fn().mockResolvedValue(undefined) };
      const monitorMock = { recordDownloadAndInspect: jest.fn().mockResolvedValue(undefined) };
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never,
        auditMock as never,
        monitorMock as never
      );

      const e1 = await service.exportCounterpartiesExcel("u-boss", {}, { now: fixedNow });
      const e2 = await service.exportProjectsOverviewExcel("u-boss", {}, { now: fixedNow });
      const e3 = await service.exportCompaniesMatrixExcel("u-boss", { now: fixedNow });
      const e4 = await service.exportCompanyOverheadExcel("u-boss", { year: "2026" }, { now: fixedNow });

      expect(e1.buffer.length).toBeGreaterThan(0);
      expect(e2.buffer.length).toBeGreaterThan(0);
      expect(e3.buffer.length).toBeGreaterThan(0);
      expect(e4.buffer.length).toBeGreaterThan(0);
      expect(auditMock.record).toHaveBeenCalledTimes(4);
      expect(monitorMock.recordDownloadAndInspect).toHaveBeenCalledTimes(4);
    });
  });

  describe("P0-03 payable basis & super_admin isolation", () => {
    it("computes unpaidPayableYuan from payableAmountCents minus paidTotalCents and exposes retentionWithheldYuan separately", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-jgxm", code: "JGXM-001", name: "测试项目" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "c-1", projectId: "p-jgxm", code: "HT-2026-001", name: "钢材采购", counterparty: "供应商甲", contractTypeKey: "material_purchase", companyEntityName: "建工智管" }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "cv-1", contractId: "c-1", versionNo: 1, status: "effective", amountCents: 1_290_000_00n, signingSubjectType: "our_company", companyEntityIdSnapshot: "co-a", companyEntityNameSnapshot: "建工智管", draftData: {} }
      ]);
      (tx.settlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "st-1", contractId: "c-1", code: "JS-2026-018", amountCents: 320_000_00n, payableAmountCents: 256_000_00n, sourceType: "system", sourceTakeoverId: null }
      ]);
      (tx.signedContractSettlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "ss-1", contractId: "c-1", number: "JS-001", confirmationNo: 1, amountYuan: new Prisma.Decimal("20000.1234") },
        { id: "ss-2", contractId: "c-1", number: "JS-002-NEG", confirmationNo: 2, amountYuan: new Prisma.Decimal("-5000.1234") },
        { id: "ss-3", contractId: "c-1", number: "HT2-JS-001", confirmationNo: 3, amountYuan: new Prisma.Decimal("20000.0000") }
      ]);
      (tx.paymentRequest as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "pr-1", contractId: "c-1", code: "FK-2026-006" },
        { id: "pr-2", contractId: "c-1", code: "FK-2026-0393" }
      ]);
      (tx.paymentExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "exec-1", paymentRequestId: "pr-1", amountCents: 128_000_00n, paidAt: new Date("2026-12-01T00:00:00Z") },
        { id: "exec-2", paymentRequestId: "pr-2", amountCents: 10_000_00n, paidAt: new Date("2026-12-02T00:00:00Z") }
      ]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );
      const report = await service.getCounterpartiesReport("u-boss", {}, fixedNow);
      expect(report.rows[0]).toMatchObject({
        settledYuan: "355000.00",
        payableYuan: "291000.00",
        retentionWithheldYuan: "64000.00",
        paidTotalYuan: "138000.00",
        unpaidPayableYuan: "153000.00"
      });
      expect(report.summary).toMatchObject({
        totalSettledYuan: "355000.00",
        totalPayableYuan: "291000.00",
        totalRetentionWithheldYuan: "64000.00",
        totalPaidYuan: "138000.00",
        totalUnpaidPayableYuan: "153000.00"
      });
    });

    it("denies super_admin from reading finance reports", async () => {
      const tx = makeBaseTx(["super_admin"]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );
      await expect(service.getCounterpartiesReport("u-sa")).rejects.toBeInstanceOf(ForbiddenException);
      expect(FINANCE_REPORTS_READ_ROLE_KEYS).not.toContain("super_admin");
    });

    it("deduplicates merged general-procurement reimbursement claims in company overhead report (4B)", async () => {
      const tx = makeBaseTx(["finance_director"]);
      const approvedAt = new Date("2026-12-10T04:00:00.000Z");
      (tx.generalProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "gp-1",
          code: "ZHCG-20261201-001",
          companyEntityId: null,
          companyNameSnapshot: "公司统筹",
          reason: "办公采购1",
          status: "closed",
          requestedAmountCents: null,
          estimatedAmount: new Prisma.Decimal("500.00"),
          archivedAt: null,
          closedAt: approvedAt,
          createdAt: approvedAt,
          updatedAt: approvedAt
        },
        {
          id: "gp-2",
          code: "ZHCG-20261201-002",
          companyEntityId: null,
          companyNameSnapshot: "公司统筹",
          reason: "办公采购2",
          status: "closed",
          requestedAmountCents: null,
          estimatedAmount: new Prisma.Decimal("500.00"),
          archivedAt: null,
          closedAt: approvedAt,
          createdAt: approvedAt,
          updatedAt: approvedAt
        }
      ]);
      (tx.expenseClaim as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "claim-merged-1",
          code: "BX-20261210-001",
          claimType: "reimbursement",
          generalProcurementId: null,
          linkedProcurementKind: "general",
          applicantNameSnapshot: "综合员",
          reason: "合并报销两笔办公采购",
          requestedAmountCents: 98_000n,
          requestedAmountYuan: new Prisma.Decimal("980.0000"),
          companyEntityId: null,
          companyEntityNameSnapshot: null,
          paymentSubjectNameSnapshot: "公共现金",
          approvedAt,
          createdAt: approvedAt,
          updatedAt: approvedAt
        }
      ]);
      (tx.expenseClaimProcurementLink as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { expenseClaimId: "claim-merged-1", generalProcurementId: "gp-1" },
        { expenseClaimId: "claim-merged-1", generalProcurementId: "gp-2" }
      ]);
      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );
      const report = await service.getCompanyOverheadReport("u-actor", { year: "2026", month: "12" }, new Date("2026-12-23T08:00:00.000Z"));
      expect(report.summary.generalProcurementYuan).toBe("980.00");
      expect(report.recentItems.filter((item) => item.category === "general_procurement")).toHaveLength(1);
    });

    it("Tab4 P0/P1: prevents actualPurchaseBatchId claim double counting, excludes unconfirmed recorded batches, excludes empty closed V2 GP, blocks project/unconfirmed orphan GP claims, and exports >200 full items to Excel", async () => {
      const tx = makeBaseTx(["finance_director"]);
      const dt = new Date("2026-06-15T04:00:00.000Z");
      (tx.generalProcurement as Record<string, jest.Mock>).findMany
        .mockResolvedValueOnce([
          // gp-confirmed: has 1 cost_confirmed batch (1,000) and 1 recorded batch (9,999 -> MUST IGNORE!)
          {
            id: "gp-confirmed",
            code: "ZHCG-OK",
            status: "closed",
            requestProtocolVersion: 2,
            category: "office",
            reason: "已确认批次采购",
            companyEntityId: null,
            companyNameSnapshot: "公司统筹",
            requestedAmountCents: null,
            estimatedAmount: new Prisma.Decimal("5000.00"),
            archivedAt: null,
            closedAt: dt,
            createdAt: dt,
            updatedAt: dt
          },
          // gp-empty-v2: closed V2 with NO batch & NO linked claim => MUST NOT fabricate 3,000 from estimatedAmount!
          {
            id: "gp-empty-v2",
            code: "ZHCG-EMPTY-V2",
            status: "closed",
            requestProtocolVersion: 2,
            category: "office",
            reason: "空办结不采购",
            companyEntityId: null,
            companyNameSnapshot: "公司统筹",
            requestedAmountCents: null,
            estimatedAmount: new Prisma.Decimal("3000.00"),
            archivedAt: null,
            closedAt: dt,
            createdAt: dt,
            updatedAt: dt
          }
        ])
        .mockResolvedValueOnce([
          // orphan GP lookup: gp-proj belongs to a project; gp-draft is unconfirmed
          { id: "gp-proj", projectId: "proj-1", status: "closed" },
          { id: "gp-draft", projectId: null, status: "draft" }
        ]);
      (tx.actualPurchaseBatch as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "apb-ok",
          procurementId: "gp-confirmed",
          status: "cost_confirmed",
          supplierName: "办公供应商",
          effectiveTotalAmountCents: 1000_00n,
          costConfirmedAt: dt,
          createdAt: dt
        },
        {
          id: "apb-recorded",
          procurementId: "gp-confirmed",
          status: "recorded",
          supplierName: "未确认供应商",
          effectiveTotalAmountCents: 9999_00n,
          costConfirmedAt: null,
          createdAt: dt
        }
      ]);
      (tx.expenseClaim as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Claim bound to actualPurchaseBatchId -> MUST NOT double count in 4A!
        {
          id: "ec-batch",
          code: "BX-BATCH",
          claimType: "reimbursement",
          actualPurchaseBatchId: "apb-ok",
          generalProcurementId: null,
          linkedProcurementKind: null,
          applicantNameSnapshot: "员工A",
          reason: "垫付批次报销",
          requestedAmountCents: 1000_00n,
          requestedAmountYuan: null,
          approvedAt: dt,
          createdAt: dt,
          updatedAt: dt
        },
        // Orphan claim pointing to a project GP -> MUST NOT count into company daily GP!
        {
          id: "ec-orphan-proj",
          code: "BX-ORPHAN-PROJ",
          claimType: "reimbursement",
          actualPurchaseBatchId: null,
          generalProcurementId: "gp-proj",
          linkedProcurementKind: "general",
          applicantNameSnapshot: "员工B",
          reason: "跨项目综采报销",
          requestedAmountCents: 700_00n,
          requestedAmountYuan: null,
          approvedAt: dt,
          createdAt: dt,
          updatedAt: dt
        },
        // Orphan claim pointing to a draft GP -> MUST NOT count!
        {
          id: "ec-orphan-draft",
          code: "BX-ORPHAN-DRAFT",
          claimType: "reimbursement",
          actualPurchaseBatchId: null,
          generalProcurementId: "gp-draft",
          linkedProcurementKind: "general",
          applicantNameSnapshot: "员工C",
          reason: "未确认综采报销",
          requestedAmountCents: 400_00n,
          requestedAmountYuan: null,
          approvedAt: dt,
          createdAt: dt,
          updatedAt: dt
        }
      ]);

      // Add 205 bank fees to verify 200-item UI cap vs full Excel export!
      const manyBankFees = Array.from({ length: 205 }, (_, i) => ({
        id: `bf-${String(i).padStart(3, "0")}`,
        code: `SXF-${i + 1}`,
        entryMode: "standalone",
        feeCategory: "wire_transfer_fee",
        accountNameSnapshot: "甲基本户",
        sourceBusinessCodeSnapshot: null,
        amountCents: 10_00n,
        occurredOn: "2026-06-15",
        note: null
      }));
      (tx.bankFeeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue(manyBankFees);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCompanyOverheadReport("u-fd", { year: "2026", month: "6" }, fixedNow);
      // Only 1,000.00 from cost_confirmed batch + 2,050.00 from 205 bank fees = 3,050.00!
      expect(report.summary.reimbursementExpenseYuan).toBe("0.00");
      expect(report.summary.generalProcurementYuan).toBe("1000.00");
      expect(report.summary.bankFeeYuan).toBe("2050.00");
      expect(report.summary.totalOverheadExpenseYuan).toBe("3050.00");
      expect(report.recentItems).toHaveLength(200);
      expect(report.totalItemCount).toBe(206);
      expect(report.recentItemsTruncated).toBe(true);

      // Reset second GP mock for Excel export call
      (tx.generalProcurement as Record<string, jest.Mock>).findMany
        .mockResolvedValueOnce([
          {
            id: "gp-confirmed",
            code: "ZHCG-OK",
            status: "closed",
            requestProtocolVersion: 2,
            category: "office",
            reason: "已确认批次采购",
            companyEntityId: null,
            companyNameSnapshot: "公司统筹",
            requestedAmountCents: null,
            estimatedAmount: new Prisma.Decimal("5000.00"),
            archivedAt: null,
            closedAt: dt,
            createdAt: dt,
            updatedAt: dt
          },
          {
            id: "gp-empty-v2",
            code: "ZHCG-EMPTY-V2",
            status: "closed",
            requestProtocolVersion: 2,
            category: "office",
            reason: "空办结不采购",
            companyEntityId: null,
            companyNameSnapshot: "公司统筹",
            requestedAmountCents: null,
            estimatedAmount: new Prisma.Decimal("3000.00"),
            archivedAt: null,
            closedAt: dt,
            createdAt: dt,
            updatedAt: dt
          }
        ])
        .mockResolvedValueOnce([
          { id: "gp-proj", projectId: "proj-1", status: "closed" },
          { id: "gp-draft", projectId: null, status: "draft" }
        ]);

      const exported = await service.exportCompanyOverheadExcel("u-fd", { year: "2026", month: "6" }, { now: fixedNow });
      expect(exported.exportedRows).toBe(206);
    });
  });

  describe("Upward contract & bridged supplement carrier isolation (Tab 2 & Tab 3)", () => {
    it("excludes #682 Option A upward, v2 changed historical upward (via takeover root), and bridged change_supplement carrier from Tab 2 counterparty ledger", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", name: "成都示范项目", code: "XM-001" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-1", name: "宏达建材有限公司" },
        { id: "bp-up", name: "某施工总包企业" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-down",
          projectId: "p-1",
          code: "HT-DOWN-1",
          name: "正常下游材料合同",
          counterparty: "宏达建材有限公司",
          contractTypeKey: "material_purchase",
          companyEntityName: "甲建工公司",
          voidedAt: null
        },
        {
          id: "c-up-opt-a",
          projectId: "p-1",
          code: "HT-UP-OPT-A",
          name: "历史对上总包合同",
          counterparty: "某施工总包企业",
          contractTypeKey: "construction_general",
          companyEntityName: "甲建工公司",
          voidedAt: null
        },
        {
          id: "c-up-v2",
          projectId: "p-1",
          code: "HT-UP-V2",
          name: "变更后历史对上合同",
          counterparty: "某施工总包企业",
          contractTypeKey: "construction_general",
          companyEntityName: "甲建工公司",
          voidedAt: null
        },
        {
          id: "c-bridged",
          projectId: "p-1",
          code: "HT-BRIDGED-1",
          name: "已并入补充协议载体",
          counterparty: "宏达建材有限公司",
          contractTypeKey: "change_supplement",
          companyEntityName: "甲建工公司",
          voidedAt: null
        }
      ]);

      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockImplementation(
        async (args?: { where?: { id?: { in?: string[] } } }) => {
          if (args?.where?.id?.in) {
            return [
              {
                id: "cv-up-v1-root",
                draftData: {
                  historicalTakeover: true,
                  relationship: "upward",
                  historicalUpwardAuthority: { companyEntityId: "co-a" }
                }
              }
            ];
          }
          return [
            {
              id: "cv-down",
              contractId: "c-down",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-a",
              companyEntityNameSnapshot: "甲建工公司",
              amountCents: 100_000_00n,
              draftData: {}
            },
            {
              id: "cv-up-opt-a",
              contractId: "c-up-opt-a",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-a",
              companyEntityNameSnapshot: "甲建工公司",
              amountCents: 800_000_00n,
              draftData: {
                historicalTakeover: true,
                relationship: "upward",
                historicalUpwardAuthority: { companyEntityId: "co-a" }
              }
            },
            {
              id: "cv-up-v2",
              contractId: "c-up-v2",
              versionNo: 2,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-a",
              companyEntityNameSnapshot: "甲建工公司",
              amountCents: 900_000_00n,
              draftData: {}
            },
            {
              id: "cv-bridged",
              contractId: "c-bridged",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "co-a",
              companyEntityNameSnapshot: "甲建工公司",
              amountCents: 25_000_00n,
              draftData: {
                simpleOriginalContractConvergence: {
                  originalContractId: "c-down",
                  originalVersionId: "cv-down",
                  signedChangeId: "chg-1"
                }
              }
            }
          ];
        }
      );

      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockImplementation(
        async (args?: { select?: Record<string, unknown> }) => {
          if (args?.select && "contractVersionId" in args.select) {
            return [{ contractId: "c-up-v2", contractVersionId: "cv-up-v1-root" }];
          }
          return [];
        }
      );

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", {}, fixedNow);
      expect(report.rows).toHaveLength(1);
      expect(report.rows[0]!.counterpartyName).toBe("宏达建材有限公司");
      expect(report.rows[0]!.contractCount).toBe(1);
      expect(report.rows[0]!.contractAmountYuan).toBe("100000.00");
    });

    it("excludes #682 Option A and v2 historical upward takeover opening invoices from Tab 3 company-entity invoiced summary", async () => {
      const tx = makeBaseTx(["finance_director"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲建工公司", isActive: true }
      ]);
      (tx.contractTakeover as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { contractId: "c-down", contractVersionId: "cv-down", historicalInvoicedCents: 15_000_00n },
        { contractId: "c-up-a", contractVersionId: "cv-up-a", historicalInvoicedCents: 88_000_00n },
        { contractId: "c-up-v2", contractVersionId: "cv-up-v1", historicalInvoicedCents: 99_000_00n }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockImplementation(
        async (args?: { where?: { id?: { in?: string[] } } }) => {
          const all = [
            {
              id: "cv-down",
              contractId: "c-down",
              status: "effective",
              signingSubjectType: "our_company",
              draftData: { historicalTakeover: true },
              companyEntityIdSnapshot: "co-a"
            },
            {
              id: "cv-up-a",
              contractId: "c-up-a",
              status: "effective",
              signingSubjectType: "our_company",
              draftData: {
                historicalTakeover: true,
                relationship: "upward",
                historicalUpwardAuthority: { companyEntityId: "co-a" }
              },
              companyEntityIdSnapshot: "co-a"
            },
            {
              id: "cv-up-v2",
              contractId: "c-up-v2",
              status: "effective",
              signingSubjectType: "our_company",
              draftData: {},
              companyEntityIdSnapshot: "co-a"
            },
            {
              id: "cv-up-v1",
              contractId: "c-up-v2",
              status: "superseded",
              signingSubjectType: "our_company",
              draftData: {
                historicalTakeover: true,
                relationship: "upward",
                historicalUpwardAuthority: { companyEntityId: "co-a" }
              },
              companyEntityIdSnapshot: "co-a"
            }
          ];
          if (args?.where?.id?.in) {
            const set = new Set(args.where.id.in);
            return all.filter((v) => set.has(v.id));
          }
          return all;
        }
      );
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "c-down", companyEntityId: "co-a", contractTypeKey: "labor_subcontract" },
        { id: "c-up-a", companyEntityId: "co-a", contractTypeKey: "construction_general" },
        { id: "c-up-v2", companyEntityId: "co-a", contractTypeKey: "construction_general" }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        {
          getProjectView: jest.fn(),
          getCompanyView: jest.fn().mockResolvedValue(
            makeProjectionView({
              confirmedIncomeYuan: "100000.0000",
              confirmedCostYuan: "50000.0000",
              currentOperatingProfitYuan: "50000.0000"
            })
          )
        } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never
      );

      const report = await service.getCompaniesMatrixReport("u-fd", fixedNow);
      const coA = report.companies.find((row) => row.companyId === "co-a");
      expect(coA).toBeDefined();
      expect(coA?.invoicedYuan).toBe("15000.00");
    });
  });

  describe("Wave 3B: Boss Reports 1-4 cross-table caliber & root-cause fixes", () => {
    it("Tab 1: reads V2 contract amountYuan (and amountCents=0n fallback) while keeping unlimited contracts at 0.00", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-1", code: "XM-01", name: "道路工程" }
      ]);
      (tx.businessParty as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "bp-v2", name: "鑫源材料有限公司" }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-v2",
          code: "HT-V2-01",
          name: "V2材料采购合同",
          contractTypeKey: "material_procurement",
          projectId: "p-1",
          companyEntityId: "co-a",
          companyEntityName: "甲建工",
          counterparty: "鑫源材料有限公司"
        },
        {
          id: "c-fallback",
          code: "HT-V1-FB",
          name: "兼容金额合同",
          contractTypeKey: "material_procurement",
          projectId: "p-1",
          companyEntityId: "co-a",
          companyEntityName: "甲建工",
          counterparty: "鑫源材料有限公司"
        },
        {
          id: "c-unlimited",
          code: "HT-UNL",
          name: "单价不封顶合同",
          contractTypeKey: "labor_subcontract",
          projectId: "p-1",
          companyEntityId: "co-a",
          companyEntityName: "甲建工",
          counterparty: "鑫源材料有限公司"
        }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-v2",
          contractId: "c-v2",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工",
          numericProtocolVersion: 2,
          amountCents: 0n,
          amountYuan: new Prisma.Decimal("123456.7800"),
          amountLimitType: "capped",
          draftData: {}
        },
        {
          id: "cv-fallback",
          contractId: "c-fallback",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工",
          numericProtocolVersion: 1,
          amountCents: 0n,
          amountYuan: new Prisma.Decimal("88000.0000"),
          amountLimitType: "capped",
          draftData: {}
        },
        {
          id: "cv-unlimited",
          contractId: "c-unlimited",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-a",
          companyEntityNameSnapshot: "甲建工",
          numericProtocolVersion: 2,
          amountCents: 0n,
          amountYuan: new Prisma.Decimal("999999.0000"),
          amountLimitType: "unlimited",
          draftData: {}
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", {}, fixedNow);
      expect(report.rows).toHaveLength(1);
      // 123456.78 + 88000.00 + 0.00 (unlimited) = 211456.78
      expect(report.rows[0]).toMatchObject({
        counterpartyName: "鑫源材料有限公司",
        contractCount: 3,
        contractAmountYuan: "211456.78"
      });
      expect(report.summary.totalContractAmountYuan).toBe("211456.78");
    });

    it("Tab 1: includes off-book construction enterprise affiliate contracts, settlements (with dedup), and payments while excluding reversed & upward internal records", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-aff", code: "XM-AFF", name: "挂靠市政项目" }
      ]);
      (tx.projectAffiliateContractFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Active off-book contract (original 300,000 + change increase 50,000 = 350,000)
        {
          id: "af-c-1",
          ledgerId: "led-1",
          projectId: "p-aff",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          voidedAt: null,
          contractType: "labor_subcontract",
          counterpartyName: "宏图劳务分包队",
          amountNature: "fixed",
          amountCents: 300_000_00n,
          externalContractReference: "BW-HT-01",
          description: "路基表外分包合同",
          affiliateNameSnapshot: "中建外部施工企业"
        },
        {
          id: "af-c-1-chg",
          ledgerId: "led-1",
          projectId: "p-aff",
          entryKind: "supplement",
          effectDirection: "increase",
          status: "confirmed",
          voidedAt: null,
          contractType: "labor_subcontract",
          counterpartyName: "宏图劳务分包队",
          amountNature: "fixed",
          amountCents: 50_000_00n,
          externalContractReference: "BW-HT-01",
          description: "变更增补",
          affiliateNameSnapshot: "中建外部施工企业"
        },
        // Fully reversed off-book contract -> MUST NOT appear
        {
          id: "af-c-rev-orig",
          ledgerId: "led-rev",
          projectId: "p-aff",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          voidedAt: null,
          contractType: "labor_subcontract",
          counterpartyName: "已撤销分包队",
          amountNature: "fixed",
          amountCents: 90_000_00n,
          externalContractReference: "BW-REV",
          description: "误录合同",
          affiliateNameSnapshot: "中建外部施工企业"
        },
        {
          id: "af-c-rev-1",
          ledgerId: "led-rev",
          projectId: "p-aff",
          entryKind: "reversal",
          effectDirection: "decrease",
          status: "confirmed",
          voidedAt: null,
          contractType: "labor_subcontract",
          counterpartyName: "已撤销分包队",
          amountNature: "fixed",
          amountCents: 90_000_00n,
          externalContractReference: "BW-REV",
          description: "冲销",
          affiliateNameSnapshot: "中建外部施工企业"
        },
        // Upward internal ledger -> MUST be excluded from downstream supplier report
        {
          id: "af-c-up",
          ledgerId: "led-up",
          projectId: "p-aff",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          voidedAt: null,
          contractType: "construction_general",
          counterpartyName: "我方甲公司",
          amountNature: "fixed",
          amountCents: 500_000_00n,
          externalContractReference: "UP-01",
          description: "对上挂靠协议",
          affiliateNameSnapshot: "中建外部施工企业"
        }
      ]);
      (tx.projectAffiliateSettlementFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Period 1 via legacy affiliate settlement fact: 120,000
        {
          id: "af-s-1",
          projectId: "p-aff",
          contractLedgerId: "led-1",
          affiliateCompanyContractId: null,
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          amountCents: 120_000_00n,
          periodLabel: "第1期"
        },
        // Upward settlement marking led-up as internal upward
        {
          id: "af-s-up",
          projectId: "p-aff",
          contractLedgerId: "led-up",
          affiliateCompanyContractId: "acc-up-1",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          amountCents: 400_000_00n,
          periodLabel: "对上第1期"
        }
      ]);
      (tx.signedContractSettlement as Record<string, jest.Mock>).findMany.mockImplementation(
        async (args?: { where?: { contractKind?: unknown } }) => {
          if (args?.where?.contractKind === "outside_fact") {
            return [
              // Duplicate of Period 1 -> deduped!
              {
                id: "ss-out-dup",
                projectId: "p-aff",
                contractId: "led-1",
                contractKind: "outside_fact",
                number: "第 1 期",
                confirmationNo: 1,
                amountYuan: new Prisma.Decimal("120000.0000"),
                retentionWithheldYuan: new Prisma.Decimal("0.0000"),
                retentionReleasedYuan: new Prisma.Decimal("0.0000"),
                payableAmountYuan: new Prisma.Decimal("120000.0000")
              },
              // Period 2: 80,000 settled, 5,000 retention withheld => 75,000 payable
              {
                id: "ss-out-2",
                projectId: "p-aff",
                contractId: "led-1",
                contractKind: "outside_fact",
                number: "第2期",
                confirmationNo: 2,
                amountYuan: new Prisma.Decimal("80000.0000"),
                retentionWithheldYuan: new Prisma.Decimal("5000.0000"),
                retentionReleasedYuan: new Prisma.Decimal("0.0000"),
                payableAmountYuan: new Prisma.Decimal("75000.0000")
              }
            ];
          }
          return [];
        }
      );
      (tx.projectAffiliatePaymentFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "af-p-1",
          projectId: "p-aff",
          contractLedgerId: "led-1",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          amountCents: 110_000_00n
        },
        {
          id: "af-p-1-rev",
          projectId: "p-aff",
          contractLedgerId: "led-1",
          entryKind: "reversal",
          effectDirection: "decrease",
          status: "confirmed",
          amountCents: 10_000_00n
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", {}, fixedNow);
      expect(report.rows).toHaveLength(1);
      // Contract: 350,000; Settled: 120,000 + 80,000 = 200,000; Payable: 120,000 + 75,000 = 195,000;
      // Paid: 110,000 - 10,000 = 100,000; Unpaid: 195,000 - 100,000 = 95,000
      // Off-book construction enterprise contract invoices go to affiliate, so our uninvoicedYuan is 0.00
      expect(report.rows[0]).toMatchObject({
        counterpartyName: "宏图劳务分包队",
        projectCount: 1,
        contractCount: 1,
        contractAmountYuan: "350000.00",
        settledYuan: "200000.00",
        retentionWithheldYuan: "5000.00",
        payableYuan: "195000.00",
        paidCashYuan: "100000.00",
        paidTotalYuan: "100000.00",
        unpaidPayableYuan: "95000.00",
        uninvoicedYuan: "0.00"
      });
    });

    it("R1 Audit Item 6: Boss Report 1 computes uninvoicedYuan strictly from on-book company payments and sets off-book affiliate contract rows to 0.00", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "p-mix", code: "XM-MIX", name: "混合口径项目", contractingMode: "affiliate", isActive: true }
      ]);
      (tx.contract as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "c-onbook",
          projectId: "p-mix",
          code: "HT-IN-1",
          temporaryCode: null,
          name: "我方签约材料合同",
          contractTypeKey: "material_purchase",
          counterparty: "混签供应商",
          companyEntityId: "co-1",
          companyEntityName: "我方公司",
          voidedAt: null
        },
        {
          id: "c-sys-aff",
          projectId: "p-mix",
          code: "HT-AFF-1",
          temporaryCode: null,
          name: "系统表外施工企业合同",
          contractTypeKey: "labor_subcontract",
          counterparty: "混签供应商",
          companyEntityId: null,
          companyEntityName: null,
          voidedAt: null
        }
      ]);
      (tx.contractVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cv-onbook",
          contractId: "c-onbook",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          amountCents: 100_000_00n,
          amountYuan: null,
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "我方公司",
          affiliateNameSnapshot: null,
          draftData: {}
        },
        {
          id: "cv-sys-aff",
          contractId: "c-sys-aff",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "affiliate",
          amountCents: 50_000_00n,
          amountYuan: null,
          companyEntityIdSnapshot: null,
          companyEntityNameSnapshot: null,
          affiliateAssignmentId: "aa-1",
          affiliateBusinessPartyVersionId: "bpv-aff-1",
          affiliateNameSnapshot: "中建表外施工企业",
          draftData: {}
        }
      ]);
      (tx.settlement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "s-onbook", contractId: "c-onbook", code: "JS-1", amountCents: 100_000_00n, payableAmountCents: 100_000_00n },
        { id: "s-sys-aff", contractId: "c-sys-aff", code: "JS-2", amountCents: 50_000_00n, payableAmountCents: 50_000_00n }
      ]);
      (tx.paymentRequest as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "pr-onbook", contractId: "c-onbook", status: "paid" },
        { id: "pr-sys-aff", contractId: "c-sys-aff", status: "paid" }
      ]);
      (tx.paymentExecution as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "pe-onbook", paymentRequestId: "pr-onbook", amountCents: 100_000_00n, paidAt: fixedNow },
        { id: "pe-sys-aff", paymentRequestId: "pr-sys-aff", amountCents: 50_000_00n, paidAt: fixedNow }
      ]);
      // Only our on-book contract received 40,000 input invoice
      (tx.invoiceRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "inv-onbook", sourceBusinessId: "c-onbook", totalAmountCents: 40_000_00n }
      ]);
      // Plus an off-book ProjectAffiliateContractFact paid 80,000 by construction enterprise
      (tx.projectAffiliateContractFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "af-c-mix",
          projectId: "p-mix",
          ledgerId: "led-mix",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          voidedAt: null,
          contractType: "labor_subcontract",
          externalContractReference: "BW-MIX-01",
          counterpartyName: "混签供应商",
          affiliateNameSnapshot: "中建表外施工企业",
          amountNature: "fixed",
          amountCents: 80_000_00n,
          description: "表外补充劳务合同"
        }
      ]);
      (tx.projectAffiliateSettlementFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "af-s-mix",
          projectId: "p-mix",
          contractLedgerId: "led-mix",
          affiliateCompanyContractId: null,
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          periodLabel: "第1期",
          amountCents: 80_000_00n
        }
      ]);
      (tx.projectAffiliatePaymentFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "af-p-mix",
          projectId: "p-mix",
          contractLedgerId: "led-mix",
          entryKind: "original",
          effectDirection: "increase",
          status: "confirmed",
          amountCents: 80_000_00n
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCounterpartiesReport("u-boss", {}, fixedNow);
      expect(report.rows).toHaveLength(1);
      // Total paid across all 3 contracts = 100k + 50k + 80k = 230k;
      // On-book paid = 100k; invoiced = 40k => uninvoiced = 60k (strictly excludes 50k + 80k off-book!)
      expect(report.rows[0]).toMatchObject({
        counterpartyName: "混签供应商",
        contractCount: 3,
        paidTotalYuan: "230000.00",
        invoicedYuan: "40000.00",
        uninvoicedYuan: "60000.00"
      });
      expect(report.summary.totalUninvoicedYuan).toBe("60000.00");

      const detail = await service.getCounterpartyDetail("u-boss", {
        counterpartyKey: report.rows[0]!.counterpartyKey
      });
      const onBookRow = detail.contracts.find((c) => c.contractId === "c-onbook");
      const sysAffRow = detail.contracts.find((c) => c.contractId === "c-sys-aff");
      const factAffRow = detail.contracts.find((c) => c.contractId === "af-c-mix");
      expect(onBookRow?.uninvoicedYuan).toBe("60000.00");
      expect(sysAffRow?.uninvoicedYuan).toBe("0.00");
      expect(factAffRow?.uninvoicedYuan).toBe("0.00");
    });

    it("Tab 2: supports ?projectId= drilldown with visibility check, Wave 3A opening owner receipt, and strict pending-cost summary reconciliation", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.project as Record<string, jest.Mock>).findMany.mockImplementation(
        async (args?: { where?: { id?: string } }) => {
          const all = [
            {
              id: "p-done",
              code: "XM-01",
              name: "自营已核定项目",
              contractingMode: "self_operated_general_contractor",
              isActive: true
            },
            {
              id: "p-pending",
              code: "XM-02",
              name: "自营待核定项目",
              contractingMode: "self_operated_general_contractor",
              isActive: true
            }
          ];
          if (args?.where?.id) return all.filter((p) => p.id === args.where!.id);
          return all;
        }
      );
      (tx.operatingFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Wave 3A: self-operated opening owner_payment_to_company(included_in_opening) receipt + reversal
        {
          id: "of-open-1",
          projectId: "p-done",
          factKind: "owner_payment",
          actualPayerSubjectKind: "owner",
          sourceType: "project_upstream_fund_fact",
          sourceSnapshot: {
            factType: "owner_payment_to_company",
            fundOpeningTreatment: "included_in_opening"
          },
          impacts: [
            {
              impactKind: "receivable_decrease",
              direction: "decrease",
              numericProtocolVersion: 1,
              amountCents: 100_000_00n,
              amountYuan: null
            }
          ]
        },
        {
          id: "of-open-rev",
          projectId: "p-done",
          factKind: "owner_payment",
          actualPayerSubjectKind: "owner",
          sourceType: "project_upstream_fund_fact",
          sourceSnapshot: {
            factType: "owner_payment_to_company",
            fundOpeningTreatment: "included_in_opening"
          },
          impacts: [
            {
              impactKind: "receivable_decrease",
              direction: "increase",
              numericProtocolVersion: 1,
              amountCents: 20_000_00n,
              amountYuan: null
            }
          ]
        },
        // Post-opening regular owner receipt: 50,000 -> total ownerReceived = 100k - 20k + 50k = 130k
        {
          id: "of-post-1",
          projectId: "p-done",
          factKind: "owner_payment",
          actualPayerSubjectKind: "owner",
          sourceType: "project_upstream_fund_fact",
          sourceSnapshot: {
            factType: "owner_payment_to_company",
            fundOpeningTreatment: "post_opening_add"
          },
          impacts: [
            {
              impactKind: "company_project_funds_increase",
              direction: "increase",
              numericProtocolVersion: 1,
              amountCents: 50_000_00n,
              amountYuan: null
            }
          ]
        }
      ]);

      const operatingProjectionMock = {
        getProjectView: jest.fn().mockImplementation((_uid: string, input: { projectId: string }) => {
          if (input.projectId === "p-done") {
            const view = makeProjectionView({
              confirmedIncomeYuan: "500000.0000",
              nonOperatingIncomeYuan: "2000.0000",
              confirmedCostYuan: "400000.0000",
              currentOperatingProfitYuan: "102000.0000",
              projectExternalPaidCents: "35000000",
              payableCents: "5000000"
            });
            (view.actualFunds as Record<string, unknown>).historicalOpeningPaidCents = "12000000";
            (view.actualFunds as Record<string, unknown>).cumulativePaidCents = "35000000";
            return Promise.resolve(view);
          }
          return Promise.resolve(
            makeProjectionView({
              confirmedIncomeYuan: "300000.0000",
              nonOperatingIncomeYuan: "0.0000",
              confirmedCostYuan: null,
              currentOperatingProfitYuan: null,
              projectExternalPaidCents: "1000000",
              payableCents: null,
              moneyComplete: false
            })
          );
        }),
        getCompanyView: jest.fn()
      };
      const internalBankMock = {
        getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] })
      };
      const projectVisibilityMock = {
        visibleRequestedProjectIdsInTransaction: jest
          .fn()
          .mockImplementation(async (_tx: unknown, userId: string, ids: string[]) =>
            userId === "u-denied" ? [] : ids
          )
      };

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        operatingProjectionMock as never,
        internalBankMock as never,
        undefined,
        undefined,
        projectVisibilityMock as never
      );

      // 1) All projects: p-pending has null cost => top summary MUST set BOTH totalConfirmedCostYuan and totalOperatingProfitYuan to null,
      // while confirmedProjects* subtotals reconcile 100%: 500,000 + 2,000 - 400,000 = 102,000
      const all = await service.getProjectsOverviewReport("u-boss", {}, fixedNow);
      expect(all.summary.projectCount).toBe(2);
      expect(all.summary.confirmedPnlProjectCount).toBe(1);
      expect(all.summary.totalOwnerIncomeYuan).toBe("800000.00");
      expect(all.summary.totalConfirmedCostYuan).toBeNull();
      expect(all.summary.totalOperatingProfitYuan).toBeNull();
      expect(all.summary.confirmedProjectsOwnerIncomeYuan).toBe("500000.00");
      expect(all.summary.confirmedProjectsNonOperatingIncomeYuan).toBe("2000.00");
      expect(all.summary.confirmedProjectsCostYuan).toBe("400000.00");
      expect(all.summary.confirmedProjectsOperatingProfitYuan).toBe("102000.00");

      // Wave 3A fields on p-done
      expect(all.rows[0]).toMatchObject({
        projectId: "p-done",
        ownerReceivedYuan: "130000.00",
        externalPaidYuan: "350000.00",
        historicalOpeningPaidYuan: "120000.00",
        cumulativePaidYuan: "350000.00"
      });

      // 2) ?projectId=p-done single-project drilldown returns ONLY p-done with exact reconciled totals
      const single = await service.getProjectsOverviewReport(
        "u-boss",
        { projectId: "p-done" },
        fixedNow
      );
      expect(single.rows.map((r) => r.projectId)).toEqual(["p-done"]);
      expect(single.summary.totalConfirmedCostYuan).toBe("400000.00");
      expect(single.summary.totalOperatingProfitYuan).toBe("102000.00");
      expect(projectVisibilityMock.visibleRequestedProjectIdsInTransaction).toHaveBeenCalledWith(
        tx,
        "u-boss",
        ["p-done"]
      );

      // 3) Unauthorized project drilldown throws ForbiddenException
      await expect(
        service.getProjectsOverviewReport("u-denied", { projectId: "p-done" }, fixedNow)
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("Tab 3: fixes affiliated-project 0-revenue false loss, eliminates Pass 4 ghost debts, and settles Pass 3/7 principal returns", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a", name: "甲公司", isActive: true },
        { id: "co-b", name: "乙公司", isActive: true }
      ]);
      (tx.companyEntityVersion as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-a-ver-1", companyEntityId: "co-a" }
      ]);
      // Affiliated project upward settlement facts for co-a (even though internalReceivable=0 because remitted!)
      (tx.operatingFact as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Signed upward settlement: +500,000 via companyEntityVersionId
        {
          id: "of-up-signed",
          projectId: "p-aff",
          sourceType: "signed_contract_settlement",
          entryKind: "original",
          sourceSnapshot: {
            contractKind: "upward",
            contractVersionId: "cv-up-1",
            settlementNumber: "对上第1期"
          },
          creditorSubjectKind: "participating_company",
          creditorSubjectId: "co-a-ver-1",
          impacts: [
            {
              impactKind: "receivable_increase",
              direction: "increase",
              subjectKind: "participating_company",
              subjectId: "co-a-ver-1",
              impactSnapshot: { relationship: "upward" },
              numericProtocolVersion: 2,
              amountCents: null,
              amountYuan: new Prisma.Decimal("500000.0000")
            }
          ]
        },
        // Duplicate legacy upward settlement for same contractVersionId + period -> DEDUPED!
        {
          id: "of-up-legacy-dup",
          projectId: "p-aff",
          sourceType: "project_affiliate_settlement_fact",
          entryKind: "original",
          sourceSnapshot: {
            affiliateCompanyContractId: "cv-up-1",
            periodLabel: "对上第 1 期"
          },
          creditorSubjectKind: "participating_company",
          creditorSubjectId: "co-a",
          impacts: [
            {
              impactKind: "receivable_increase",
              direction: "increase",
              subjectKind: "participating_company",
              subjectId: "co-a",
              impactSnapshot: { relationship: "upward" },
              numericProtocolVersion: 1,
              amountCents: 500_000_00n,
              amountYuan: null
            }
          ]
        },
        // Upward settlement reversal (-20,000) -> net upward settled revenue = 480,000
        {
          id: "of-up-rev",
          projectId: "p-aff",
          sourceType: "project_affiliate_settlement_fact",
          entryKind: "reversal",
          sourceSnapshot: {
            affiliateCompanyContractId: "cv-up-2",
            periodLabel: "调减"
          },
          creditorSubjectKind: "participating_company",
          creditorSubjectId: "co-a",
          impacts: [
            {
              impactKind: "receivable_increase",
              direction: "decrease",
              subjectKind: "participating_company",
              subjectId: "co-a",
              impactSnapshot: { relationship: "upward" },
              numericProtocolVersion: 1,
              amountCents: 20_000_00n,
              amountYuan: null
            }
          ]
        },
        // Owner settlement fact -> MUST be ignored (already in confirmedIncomeYuan)
        {
          id: "of-owner-ignore",
          projectId: "p-self",
          sourceType: "project_owner_settlement_entry",
          entryKind: "original",
          sourceSnapshot: { contractRelationship: "owner" },
          creditorSubjectKind: "participating_company",
          creditorSubjectId: "co-a",
          impacts: [
            {
              impactKind: "receivable_increase",
              direction: "increase",
              subjectKind: "participating_company",
              subjectId: "co-a",
              impactSnapshot: {},
              numericProtocolVersion: 1,
              amountCents: 999_000_00n,
              amountYuan: null
            }
          ]
        }
      ]);

      // Pass 4 ghost debts & payer refund deduction:
      (tx.registeredOperationalPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        // Ghost 1: reversed expenseExecution -> EXCLUDED
        {
          id: "op-ghost-exp",
          accountId: "acc-b",
          expenseExecutionId: "exp-rev-1",
          spotExecutionId: null,
          originalDebtorCompanyId: "co-a",
          actualPayerCompanyId: "co-b",
          amountCents: 50_000_00n,
          expenseExecution: {
            id: "exp-rev-1",
            status: "reversed",
            reversedAt: new Date("2026-12-05T00:00:00.000Z"),
            refunds: []
          },
          spotExecution: null
        },
        // Ghost 2: voided spotExecution -> EXCLUDED
        {
          id: "op-ghost-spot",
          accountId: "acc-b",
          expenseExecutionId: null,
          spotExecutionId: "spot-void-1",
          originalDebtorCompanyId: "co-a",
          actualPayerCompanyId: "co-b",
          amountCents: 30_000_00n,
          expenseExecution: null,
          spotExecution: {
            id: "spot-void-1",
            voidedAt: new Date("2026-12-06T00:00:00.000Z"),
            refunds: []
          }
        },
        // Active op: 10,000 paid by co-b for co-a, 4,000 refunded to acc-b (payer) + 1,500 refunded to acc-a (debtor)
        // => ONLY 4,000 reduces A->B debt => 6,000 remaining!
        {
          id: "op-active-refund",
          accountId: "acc-b",
          expenseExecutionId: "exp-ok-1",
          spotExecutionId: null,
          originalDebtorCompanyId: "co-a",
          actualPayerCompanyId: "co-b",
          amountCents: 10_000_00n,
          expenseExecution: {
            id: "exp-ok-1",
            status: "confirmed",
            reversedAt: null,
            refunds: [
              { amountCents: 4_000_00n, accountId: "acc-b" },
              { amountCents: 1_500_00n, accountId: "acc-a" }
            ]
          },
          spotExecution: null
        }
      ]);
      (tx.registeredFundAccount as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "acc-a", companyEntityId: "co-a" },
        { id: "acc-b", companyEntityId: "co-b" }
      ]);

      // Pass 3 InterEntity entries settled via RegisteredPrincipalReturnPayment (proxy_payment & payment_advance)
      (tx.interEntityRelationshipEntry as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ie-proxy-returned",
          entryKind: "proxy_payment",
          direction: "increase",
          adjustsEntryId: null,
          originalDebtorCompanyId: "co-a",
          creditorCompanyId: "co-b",
          amountCents: 25_000_00n,
          paymentExecutionId: null,
          sourceType: null,
          sourceAggregateId: null,
          createdAt: new Date("2026-12-01T00:00:00.000Z")
        },
        {
          id: "ie-padv-returned",
          entryKind: "proxy_payment",
          direction: "increase",
          adjustsEntryId: null,
          originalDebtorCompanyId: "co-a",
          creditorCompanyId: "co-b",
          amountCents: 15_000_00n,
          paymentExecutionId: "exec-padv-1",
          sourceType: "registered_payment_execution",
          sourceAggregateId: "exec-padv-1",
          createdAt: new Date("2026-12-02T00:00:00.000Z")
        }
      ]);
      (tx.registeredPrincipalReturnPayment as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "ret-proxy-1",
          status: "confirmed",
          reversedAt: null,
          amountYuan: new Prisma.Decimal("25000.0000"),
          application: { sourceKind: "proxy_payment", sourceId: "ie-proxy-returned" }
        },
        {
          id: "ret-padv-1",
          status: "confirmed",
          reversedAt: null,
          amountYuan: new Prisma.Decimal("15000.0000"),
          application: { sourceKind: "payment_advance", sourceId: "exec-padv-1" }
        },
        // Reversed principal return -> MUST NOT settle debt!
        {
          id: "ret-reversed",
          status: "reversed",
          reversedAt: new Date("2026-12-10T00:00:00.000Z"),
          amountYuan: new Prisma.Decimal("99999.0000"),
          application: { sourceKind: "advance_receipt", sourceId: "adv-full-hist" }
        }
      ]);
      // Pass 7: historicalRepaymentStatus === "full" MUST be excluded even if mock ignores SQL where
      (tx.registeredFundAdvanceReceipt as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "adv-full-hist",
          status: "confirmed",
          reversedAt: null,
          historicalRepaymentStatus: "full",
          companyOwned: null,
          contributorKind: "company",
          contributorKey: "company:co-b",
          contributorId: "co-b",
          amountYuan: new Prisma.Decimal("80000.0000"),
          historicalRepaidYuan: new Prisma.Decimal("0.0000"),
          receivedOn: "2026-10-01",
          createdAt: new Date("2026-10-01T00:00:00.000Z"),
          account: { kind: "company", companyEntityId: "co-a" }
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        {
          getProjectView: jest.fn(),
          getCompanyView: jest.fn().mockImplementation((_uid: string, input: { companyEntityId: string }) => {
            if (input.companyEntityId === "co-a") {
              return Promise.resolve(
                makeProjectionView({
                  confirmedIncomeYuan: "0.0000",
                  confirmedCostYuan: "420000.0000",
                  currentOperatingProfitYuan: "-420000.0000"
                })
              );
            }
            // co-b uses fallback internalReceivableYuan when no OperatingFact upward rows exist
            const viewB = makeProjectionView({
              confirmedIncomeYuan: "0.0000",
              confirmedCostYuan: "100000.0000",
              currentOperatingProfitYuan: "-100000.0000"
            });
            (viewB.operating as Record<string, unknown>).internalReceivableYuan = "120000.0000";
            return Promise.resolve(viewB);
          })
        } as never,
        { getSummary: jest.fn().mockResolvedValue({ physicalAccounts: [], projects: [] }) } as never
      );

      const res = await service.getCompaniesMatrixReport("u-boss", fixedNow);
      const coA = res.companies.find((c) => c.companyId === "co-a")!;
      const coB = res.companies.find((c) => c.companyId === "co-b")!;
      // co-a: 480,000 upward revenue - 420,000 cost = +60,000 real profit (NOT -420,000 false loss!)
      expect(coA.confirmedRevenueYuan).toBe("480000.00");
      expect(coA.operatingProfitYuan).toBe("60000.00");
      // co-b: fallback 120,000 internalReceivable - 100,000 cost = +20,000
      expect(coB.confirmedRevenueYuan).toBe("120000.00");
      expect(coB.operatingProfitYuan).toBe("20000.00");

      // Matrix: ONLY 6,000 remaining from op-active-refund (all ghost debts & principal returns completely cleared!)
      expect(res.matrix).toHaveLength(1);
      expect(res.matrix[0]).toMatchObject({
        debtorCompanyId: "co-a",
        creditorCompanyId: "co-b",
        proxyPaymentYuan: "6000.00",
        companyAdvanceYuan: "0.00",
        totalDebtYuan: "6000.00"
      });
    });

    it("Tab 4: unifies opening P&L caliber, includes invoice-offset employee_loan backfills without double-counting, and emits real /综合采购申请/:id links", async () => {
      const tx = makeBaseTx(["chairman"]);
      (tx.companyEntity as Record<string, jest.Mock>).findMany.mockResolvedValue([
        { id: "co-ss", name: "署舜建筑" }
      ]);
      // Included-in-opening bank fee, cash return fee, and non-operating income are ALL included in period P&L
      (tx.bankFeeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-open-1",
          code: "SXF-001",
          status: "confirmed",
          reversedAt: null,
          entryMode: "standalone",
          feeCategory: "wire_transfer_fee",
          accountNameSnapshot: "署舜建行",
          sourceBusinessCodeSnapshot: null,
          amountCents: 3_500n,
          occurredOn: "2026-03-10",
          note: "核对日前历史手续费"
        }
      ]);
      (tx.projectCashReturnRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "cr-open-1",
          code: "HL-001",
          status: "confirmed",
          reversedAt: null,
          linkedCompanyNameSnapshot: "署舜建筑",
          counterpartyName: "现金池",
          handlingFeeAmountCents: 2_000n,
          receivedOn: "2026-03-11",
          note: "核对日前回流手续费"
        }
      ]);
      (tx.nonOperatingIncomeRegistration as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "noi-open-1",
          code: "YYW-001",
          status: "confirmed",
          reversedAt: null,
          incomeCategory: "bank_interest",
          accountNameSnapshot: "署舜建行",
          payerName: "建设银行",
          amountCents: 10_000n,
          receivedOn: "2026-03-12",
          note: "核对日前存款利息"
        }
      ]);
      // Non-project employee_loan offline backfills:
      // 1) full offset (500.00) -> INCLUDED
      // 2) partial offset (paid 1000.00, invoice offset 600.00, remaining 300.00) -> ONLY 600.00 included
      // 3) none offset (0.00) -> EXCLUDED
      (tx.offlinePaidBackfillRecord as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "bf-loan-full",
          code: "BL-LOAN-1",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "employee_loan",
          loanOffsetStatus: "full",
          loanOffsetAmountCents: 50_000n,
          accountNameSnapshot: "署舜建行",
          companyEntityId: "co-ss",
          payeeName: "王五",
          summary: "出差借款全额凭票冲抵",
          paidOn: "2026-03-15",
          paidAmountCents: 50_000n
        },
        {
          id: "bf-loan-partial",
          code: "BL-LOAN-2",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "employee_loan",
          loanOffsetStatus: "partial",
          loanOffsetAmountCents: 60_000n,
          accountNameSnapshot: "署舜建行",
          companyEntityId: "co-ss",
          payeeName: "赵六",
          summary: "备用金部分凭票冲抵",
          paidOn: "2026-03-16",
          paidAmountCents: 100_000n
        },
        {
          id: "bf-loan-none",
          code: "BL-LOAN-3",
          status: "confirmed",
          reversedAt: null,
          projectId: null,
          businessType: "employee_loan",
          loanOffsetStatus: "none",
          loanOffsetAmountCents: 0n,
          accountNameSnapshot: "署舜建行",
          companyEntityId: "co-ss",
          payeeName: "钱七",
          summary: "未冲抵暂支",
          paidOn: "2026-03-17",
          paidAmountCents: 80_000n
        }
      ]);
      // Online follow-up ExpenseClaim for the remaining 300.00 -> total with partial offset = 900.00 (no double count!)
      (tx.expenseClaim as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "claim-rem-1",
          code: "BX-REM-1",
          claimType: "reimbursement",
          actualPurchaseBatchId: null,
          generalProcurementId: null,
          spotProcurementId: null,
          linkedProcurementKind: null,
          companyEntityId: "co-ss",
          companyEntityNameSnapshot: "署舜建筑",
          paymentSubjectNameSnapshot: "署舜建筑",
          applicantNameSnapshot: "赵六",
          reason: "剩余暂支线上报销冲抵",
          requestedAmountCents: 30_000n,
          requestedAmountYuan: null,
          approvedAt: new Date("2026-03-20T00:00:00.000Z"),
          updatedAt: new Date("2026-03-20T00:00:00.000Z"),
          createdAt: new Date("2026-03-20T00:00:00.000Z")
        }
      ]);
      // General procurements: 1 with cost_confirmed batch + 1 legacy V1 archived
      (tx.generalProcurement as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "gp-batch-1",
          code: "ZCG-001",
          status: "closed",
          requestProtocolVersion: 2,
          category: "office",
          reason: "办公电脑采购",
          companyEntityId: "co-ss",
          companyNameSnapshot: "署舜建筑",
          requestedAmountCents: null,
          estimatedAmount: new Prisma.Decimal("5000.00"),
          archivedAt: null,
          closedAt: new Date("2026-03-21T00:00:00.000Z"),
          updatedAt: new Date("2026-03-21T00:00:00.000Z"),
          createdAt: new Date("2026-03-21T00:00:00.000Z")
        },
        {
          id: "gp-v1-arch",
          code: "ZCG-V1",
          status: "archived",
          requestProtocolVersion: 1,
          category: "office",
          reason: "历史归档办公家具",
          companyEntityId: "co-ss",
          companyNameSnapshot: "署舜建筑",
          requestedAmountCents: 200_000n,
          estimatedAmount: null,
          archivedAt: new Date("2026-03-22T00:00:00.000Z"),
          closedAt: null,
          updatedAt: new Date("2026-03-22T00:00:00.000Z"),
          createdAt: new Date("2026-03-22T00:00:00.000Z")
        }
      ]);
      (tx.actualPurchaseBatch as Record<string, jest.Mock>).findMany.mockResolvedValue([
        {
          id: "batch-gp-1",
          procurementId: "gp-batch-1",
          status: "cost_confirmed",
          supplierName: "联想专卖",
          effectiveTotalAmountCents: 480_000n,
          costConfirmedAt: new Date("2026-03-21T02:00:00.000Z"),
          createdAt: new Date("2026-03-21T01:00:00.000Z")
        }
      ]);

      const service = new FinanceReportsService(
        makePrisma(tx) as never,
        { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
        { getSummary: jest.fn() } as never
      );

      const report = await service.getCompanyOverheadReport("u-boss", { year: "2026" }, fixedNow);

      // Verify openingTreatment exclusion was removed on all 3 P&L tables
      for (const modelName of [
        "bankFeeRegistration",
        "projectCashReturnRegistration",
        "nonOperatingIncomeRegistration"
      ]) {
        const callWhere = (tx[modelName] as Record<string, jest.Mock>).findMany.mock.calls[0]?.[0]
          ?.where;
        expect(callWhere).not.toHaveProperty("openingTreatment");
      }

      expect(report.summary).toMatchObject({
        // 500 (full loan offset) + 600 (partial loan offset) + 300 (online claim) = 1400.00
        reimbursementExpenseYuan: "1400.00",
        employeeReimbursementOnlyYuan: "300.00",
        companyHistoryAndBackfillYuan: "1100.00",
        // 4800 (batch) + 2000 (v1 archived) = 6800.00
        generalProcurementYuan: "6800.00",
        bankFeeYuan: "35.00",
        cashReturnFeeYuan: "20.00",
        nonOperatingIncomeYuan: "100.00",
        totalOverheadExpenseYuan: "8255.00",
        netCompanyOverheadYuan: "8155.00"
      });

      expect(report.recentItems.find((i) => i.id === "bf-loan-none")).toBeUndefined();
      expect(report.recentItems.find((i) => i.id === "bf-loan-full")).toMatchObject({
        categoryLabel: "线下补录暂支凭票冲抵",
        amountYuan: "500.00"
      });
      expect(report.recentItems.find((i) => i.id === "bf-loan-partial")).toMatchObject({
        categoryLabel: "线下补录暂支凭票冲抵",
        amountYuan: "600.00"
      });
      // Both general procurement paths MUST point to /综合采购申请/:id (zero dead /综合采购 404 paths!)
      expect(report.recentItems.find((i) => i.id === "batch-gp-1")?.detailPath).toBe(
        "/综合采购申请/gp-batch-1"
      );
      expect(report.recentItems.find((i) => i.id === "gp-v1-arch")?.detailPath).toBe(
        "/综合采购申请/gp-v1-arch"
      );
      expect(report.recentItems.some((i) => i.detailPath === "/综合采购")).toBe(false);
    });
  });
});
