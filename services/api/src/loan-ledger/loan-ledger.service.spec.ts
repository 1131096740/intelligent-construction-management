import { ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RoleKey } from "@jiangkong/shared-domain";
import {
  INTERNAL_TRANSFER_ISOLATION_NOTICE,
  LoanLedgerService
} from "./loan-ledger.service";

const D = (value: string) => new Prisma.Decimal(value);

interface MockFixture {
  actorRoles?: RoleKey[];
  actorActive?: boolean;
  outboundLoans?: Array<Record<string, unknown>>;
  outboundLoanDisbursements?: Array<Record<string, unknown>>;
  outboundLoanRepayments?: Array<Record<string, unknown>>;
  paymentExecutionOutboundLoanOffsets?: Array<Record<string, unknown>>;
  loanBilateralOffsetRecords?: Array<Record<string, unknown>>;
  outboundLoanWriteOffs?: Array<Record<string, unknown>>;
  registeredFundAdvanceReceipts?: Array<Record<string, unknown>>;
  registeredPaymentProjectAdvances?: Array<Record<string, unknown>>;
  registeredPaymentProjectAdvanceAdjustments?: Array<Record<string, unknown>>;
  registeredPrincipalReturnApplications?: Array<Record<string, unknown>>;
  principalRepaymentBackfillRecords?: Array<Record<string, unknown>>;
  employeeProjectLoanAccounts?: Array<Record<string, unknown>>;
  expenseClaims?: Array<Record<string, unknown>>;
  companyTransfers?: Array<Record<string, unknown>>;
  companyTransferEvents?: Array<Record<string, unknown>>;
  registeredCompanyTransferExecutions?: Array<Record<string, unknown>>;
  users?: Array<{ id: string; name: string }>;
  projects?: Array<{ id: string; name: string }>;
  companyEntities?: Array<{ id: string; name: string }>;
}

function buildMockPrisma(fixture: MockFixture = {}) {
  const actorRoles = fixture.actorRoles ?? ["finance_director"];
  const actorActive = fixture.actorActive ?? true;

  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: actorActive }),
      findMany: jest.fn().mockResolvedValue(fixture.users ?? [])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        actorRoles.map((role, index) => ({ positionId: `pos-${index}`, roleKey: role }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        actorRoles.map((role, index) => ({ id: `pos-${index}`, key: role }))
      )
    },
    project: {
      findMany: jest.fn().mockResolvedValue(fixture.projects ?? [])
    },
    companyEntity: {
      findMany: jest.fn().mockResolvedValue(fixture.companyEntities ?? [])
    },
    outboundLoan: {
      findMany: jest.fn().mockImplementation(({ where }: { where?: Record<string, unknown> }) => {
        const all = fixture.outboundLoans ?? [];
        if (where?.entryMode === "backfill" && where?.status === "confirmed") {
          return Promise.resolve(
            all.filter(
              (r) => r.entryMode === "backfill" && r.status === "confirmed" && r.reversedAt === null
            )
          );
        }
        return Promise.resolve(
          all.filter((r) => r.status !== "reversed" && r.status !== "cancelled")
        );
      })
    },
    outboundLoanDisbursement: {
      findMany: jest.fn().mockResolvedValue(fixture.outboundLoanDisbursements ?? [])
    },
    outboundLoanRepayment: {
      findMany: jest.fn().mockResolvedValue(fixture.outboundLoanRepayments ?? [])
    },
    paymentExecutionOutboundLoanOffset: {
      findMany: jest.fn().mockResolvedValue(fixture.paymentExecutionOutboundLoanOffsets ?? [])
    },
    loanBilateralOffsetRecord: {
      findMany: jest.fn().mockResolvedValue(fixture.loanBilateralOffsetRecords ?? [])
    },
    outboundLoanWriteOff: {
      findMany: jest.fn().mockResolvedValue(fixture.outboundLoanWriteOffs ?? [])
    },
    registeredFundAdvanceReceipt: {
      findMany: jest.fn().mockResolvedValue(fixture.registeredFundAdvanceReceipts ?? [])
    },
    registeredPaymentProjectAdvance: {
      findMany: jest.fn().mockResolvedValue(fixture.registeredPaymentProjectAdvances ?? [])
    },
    registeredPaymentProjectAdvanceAdjustment: {
      findMany: jest.fn().mockResolvedValue(fixture.registeredPaymentProjectAdvanceAdjustments ?? [])
    },
    registeredPrincipalReturnApplication: {
      findMany: jest.fn().mockResolvedValue(fixture.registeredPrincipalReturnApplications ?? [])
    },
    principalRepaymentBackfillRecord: {
      findMany: jest.fn().mockResolvedValue(fixture.principalRepaymentBackfillRecords ?? [])
    },
    employeeProjectLoanAccount: {
      findMany: jest.fn().mockResolvedValue(fixture.employeeProjectLoanAccounts ?? [])
    },
    expenseClaim: {
      findMany: jest.fn().mockResolvedValue(fixture.expenseClaims ?? [])
    },
    companyTransfer: {
      findMany: jest.fn().mockResolvedValue(
        (fixture.companyTransfers ?? []).filter(
          (t) => t.kind === "loan" || t.kind === "repayment"
        )
      )
    },
    companyTransferEvent: {
      findMany: jest.fn().mockResolvedValue(fixture.companyTransferEvents ?? [])
    },
    registeredCompanyTransferExecution: {
      findMany: jest.fn().mockResolvedValue(fixture.registeredCompanyTransferExecutions ?? [])
    }
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
  };

  return { prisma, tx };
}

describe("LoanLedgerService", () => {
  describe("D11 service-layer defense-in-depth access control", () => {
    it.each<RoleKey>([
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ])("allows global D11 role '%s'", async (role) => {
      const { prisma } = buildMockPrisma({ actorRoles: [role] });
      const service = new LoanLedgerService(prisma as never);
      const result = await service.summary("actor-1", { asOf: "2026-12-15" });
      expect(result.receivableTotalYuan).toBe("0.0000");
      expect(result.payableTotalYuan).toBe("0.0000");
    });

    it.each<RoleKey>(["project_manager", "comprehensive_staff", "employee", "super_admin"])(
      "rejects non-D11 role '%s' across all 5 service methods",
      async (role) => {
        const { prisma } = buildMockPrisma({ actorRoles: [role] });
        const service = new LoanLedgerService(prisma as never);
        await expect(service.summary("actor-1")).rejects.toThrow(ForbiddenException);
        await expect(service.outbound("actor-1")).rejects.toThrow(ForbiddenException);
        await expect(service.employeeLoans("actor-1")).rejects.toThrow(ForbiddenException);
        await expect(service.inbound("actor-1")).rejects.toThrow(ForbiddenException);
        await expect(service.companyTransfers("actor-1")).rejects.toThrow(ForbiddenException);
      }
    );

    it("rejects inactive user even with finance_director role", async () => {
      const { prisma } = buildMockPrisma({
        actorRoles: ["finance_director"],
        actorActive: false
      });
      const service = new LoanLedgerService(prisma as never);
      await expect(service.summary("actor-1")).rejects.toThrow(ForbiddenException);
    });
  });

  describe("GET /loan-ledgers/summary conservation, internal isolation & bilateral matching", () => {
    it("computes exact receivable/payable totals, isolates company internal transfer loans, and identifies bilateral matches with in-transit formal reservation deducted", async () => {
      const { prisma } = buildMockPrisma({
        // Outbound side:
        // 1) person:张三 (bilateral candidate):
        //    - Approved loan L1 (expectedRepayOn 2026-12-01, overdue 14 days on 2026-12-15):
        //      disbursement D1 = 10000.0000 (2026-11-01)
        //    - Backfill loan L2 (expectedRepayOn 2026-12-30, not overdue):
        //      principal = 5000.0000 (2026-11-10)
        //    - Approved write-off W1 on D1 = 1000.0000 -> D1 collectible = 9000.0000
        //    - Pending write-off W2 on L2 = 500.0000 (does NOT reduce netRemainingPrincipalYuan, only availableForWriteOff)
        //    - Confirmed repayment R1 = 2000.0000
        //    - Confirmed contract offset CO1 = 1500.0000
        //    - Confirmed bilateral offset BO1 = 500.0000
        //    -> Total reduction pool = 4000.0000, FIFO allocated to D1:
        //       D1 remaining = 9000 - 4000 = 5000.0000 (overdue 14 days!)
        //       L2 remaining = 5000.0000 (not overdue)
        //       person:张三 outboundNetRemaining = 10000.0000
        // 2) person:李四 (over-repaid borrower, excessReceived):
        //    - Backfill loan L3 = 3000.0000 (expectedRepayOn 2026-11-01, fully paid -> NOT overdue!)
        //    - Confirmed repayment R2 = 3400.0000
        //    -> netRemaining = 0.0000, excessReceived = 400.0000
        // 3) other:宏达机械 (bilateral candidate where ALL inbound remaining is reserved by formal application):
        //    - Backfill loan L4 = 4000.0000 (expectedRepayOn 2026-12-10, overdue 5 days!)
        //    -> outboundNetRemaining = 4000.0000
        // Total outbound net remaining = 10000 + 0 + 4000 = 14000.0000
        // Total overdueCount = 2 (L1 and L4), overdueAmountYuan = 5000 + 4000 = 9000.0000
        // Total outboundExcessReceivedYuan = 400.0000
        outboundLoans: [
          {
            id: "loan-1",
            code: "OL-2026-0001",
            entryMode: "approval",
            status: "disbursed",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("10000.0000"),
            disbursedYuan: D("10000.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-01",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "施工周转借款",
            reversedAt: null,
            createdAt: new Date("2026-11-01T02:00:00Z")
          },
          {
            id: "loan-2",
            code: "OL-2026-0002",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: D("5000.0000"),
            disbursedYuan: D("5000.0000"),
            disbursedOn: "2026-11-10",
            expectedRepayOn: "2026-12-30",
            fundingChannel: "public_cash",
            companyEntityId: null,
            companyEntity: null,
            accountId: "acc-cash",
            accountNameSnapshot: "公共现金",
            reason: "历史补录借款",
            reversedAt: null,
            createdAt: new Date("2026-11-10T02:00:00Z")
          },
          {
            id: "loan-3",
            code: "OL-2026-0003",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "person:李四",
            borrowerKind: "person",
            borrowerNameSnapshot: "李四",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: D("3000.0000"),
            disbursedYuan: D("3000.0000"),
            disbursedOn: "2026-10-01",
            expectedRepayOn: "2026-11-01",
            fundingChannel: "external_channel",
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "旧账补录",
            reversedAt: null,
            createdAt: new Date("2026-10-01T02:00:00Z")
          },
          {
            id: "loan-4",
            code: "OL-2026-0004",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "other:宏达机械",
            borrowerKind: "other",
            borrowerNameSnapshot: "宏达机械",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("4000.0000"),
            disbursedYuan: D("4000.0000"),
            disbursedOn: "2026-11-15",
            expectedRepayOn: "2026-12-10",
            fundingChannel: "company",
            companyEntityId: "co-a",
            companyEntity: { id: "co-a", name: "甲建工公司" },
            accountId: "acc-a",
            accountNameSnapshot: "甲建工公司",
            reason: "设备租赁方临时借款",
            reversedAt: null,
            createdAt: new Date("2026-11-15T02:00:00Z")
          }
        ],
        outboundLoanDisbursements: [
          {
            id: "disb-1",
            code: "OLD-2026-0001",
            outboundLoanId: "loan-1",
            status: "confirmed",
            fundingChannel: "company",
            companyEntityId: "co-a",
            companyEntity: { id: "co-a", name: "甲建工公司" },
            accountId: "acc-a",
            accountNameSnapshot: "甲建工公司",
            amountYuan: D("10000.0000"),
            paidOn: "2026-11-01",
            reversedAt: null,
            createdAt: new Date("2026-11-01T03:00:00Z"),
            outboundLoan: {
              id: "loan-1",
              code: "OL-2026-0001",
              counterpartyKey: "person:张三",
              borrowerKind: "person",
              borrowerNameSnapshot: "张三",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: "proj-1",
              projectNameSnapshot: "一号楼工程",
              expectedRepayOn: "2026-12-01"
            }
          }
        ],
        outboundLoanRepayments: [
          {
            id: "rep-1",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            amountYuan: D("2000.0000"),
            status: "confirmed",
            reversedAt: null,
            receivedOn: "2026-11-20",
            createdAt: new Date("2026-11-20T03:00:00Z")
          },
          {
            id: "rep-2",
            counterpartyKey: "person:李四",
            borrowerKind: "person",
            borrowerNameSnapshot: "李四",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            amountYuan: D("3400.0000"),
            status: "confirmed",
            reversedAt: null,
            receivedOn: "2026-10-20",
            createdAt: new Date("2026-10-20T03:00:00Z")
          }
        ],
        paymentExecutionOutboundLoanOffsets: [
          {
            id: "co-offset-1",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            offsetAmountYuan: D("1500.0000"),
            status: "confirmed",
            reversedAt: null,
            confirmedAt: new Date("2026-11-25T04:00:00Z"),
            createdAt: new Date("2026-11-25T04:00:00Z")
          }
        ],
        loanBilateralOffsetRecords: [
          {
            id: "bo-1",
            counterpartyKey: "person:张三",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "张三",
            amountYuan: D("500.0000"),
            status: "confirmed",
            reversedAt: null,
            offsetOn: "2026-11-28",
            createdAt: new Date("2026-11-28T04:00:00Z")
          }
        ],
        outboundLoanWriteOffs: [
          {
            id: "wo-1",
            outboundLoanId: "loan-1",
            originKind: "approved_disbursement",
            outboundLoanDisbursementId: "disb-1",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            amountYuan: D("1000.0000"),
            status: "approved",
            createdAt: new Date("2026-11-18T02:00:00Z")
          },
          {
            id: "wo-2",
            outboundLoanId: "loan-2",
            originKind: "backfill_loan",
            outboundLoanDisbursementId: null,
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            amountYuan: D("500.0000"),
            status: "approval_pending",
            createdAt: new Date("2026-12-02T02:00:00Z")
          }
        ],

        // Employee loans:
        // - Account 1 (u-emp1, proj-1): balance = 2500.0000 (250000 cents), reserved = 300.0000
        // - Account 2 (u-emp2, general): balance = 0.0000 (cleared)
        employeeProjectLoanAccounts: [
          {
            id: "ela-1",
            userId: "u-emp1",
            projectId: "proj-1",
            companyEntityId: null,
            scopeKey: "project:proj-1",
            fundedAmountCents: 500000n,
            offsetAmountCents: 200000n,
            repaidAmountCents: 50000n,
            reservedOffsetAmountCents: 30000n,
            balanceAmountCents: 250000n,
            updatedAt: new Date("2026-12-10T01:00:00Z")
          },
          {
            id: "ela-2",
            userId: "u-emp2",
            projectId: null,
            companyEntityId: null,
            scopeKey: "general",
            fundedAmountCents: 100000n,
            offsetAmountCents: 100000n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 0n,
            updatedAt: new Date("2026-12-01T01:00:00Z")
          }
        ],
        expenseClaims: [
          {
            id: "ec-1",
            code: "JK-2026-0001",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-emp1",
            applicantNameSnapshot: "赵六",
            reason: "现场采购备用金",
            requestedAmountCents: 500000n,
            fundedAmountCents: 500000n,
            loanExpectedClearanceAt: new Date("2026-12-20T00:00:00+08:00"),
            updatedAt: new Date("2026-12-10T01:00:00Z")
          }
        ],

        // Inbound advances:
        // 1) person:张三:
        //    - Advance receipt AR-1 = 12000.0000
        //    - Pending formal return application APP-1 = 4000.0000 (formalReserved = 4000.0000, paid = 0)
        //    - Confirmed backfill repayment BF-1 = 1000.0000
        //    - Confirmed bilateral offset BO-1 = 500.0000 (same record injected into inbound pool!)
        //    -> maxBackfillOffset = 12000 - 4000 = 8000; pool = 1500 -> allocated = 1500
        //    -> inboundNetRemaining = 12000 - 0 - 1500 = 10500.0000
        //    -> inboundAvailableForOffset = 12000 - 4000 - 1500 = 6500.0000
        //    -> Bilateral match with outbound (10000.0000):
        //       maxBilateralOffsetYuan = min(10000, 6500) = 6500.0000!
        //       signedNetDiff = 10000 - 10500 = -500.0000 -> referenceNetDiff = 500.0000, direction = "payable"
        // 2) other:宏达机械:
        //    - Advance receipt AR-2 = 4000.0000
        //    - Approved unpaid formal return application APP-2 = 4000.0000 (formalReserved = 4000.0000)
        //    -> inboundNetRemaining = 4000.0000, inboundAvailableForOffset = 0.0000
        //    -> Bilateral match with outbound (4000.0000):
        //       maxBilateralOffsetYuan = 0.0000, canCreateBilateralOffset = false
        //       referenceNetDiff = 0.0000, direction = "balanced"
        // 3) person:陈七 (over-repaid inbound contributor):
        //    - Advance receipt AR-3 = 2000.0000
        //    - Confirmed backfill BF-2 = 2300.0000
        //    -> inboundNetRemaining = 0.0000, excessRepaid = 300.0000
        // Total inbound net remaining = 10500 + 4000 + 0 = 14500.0000
        // Total inbound formal reserved = 4000 + 4000 = 8000.0000
        // Total inbound excess repaid = 300.0000
        registeredFundAdvanceReceipts: [
          {
            id: "ar-1",
            code: "DZ-2026-0001",
            contributorKey: "person:张三",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "张三",
            amountYuan: D("12000.0000"),
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "post_opening_add",
            receivedOn: "2026-10-05",
            projectId: "proj-1",
            project: { id: "proj-1", name: "一号楼工程" },
            account: { kind: "public_cash", scopeKey: "public_cash", company: null },
            createdAt: new Date("2026-10-05T02:00:00Z")
          },
          {
            id: "ar-2",
            code: "DZ-2026-0002",
            contributorKey: "other:宏达机械",
            contributorKind: "other",
            contributorId: null,
            contributorNameSnapshot: "宏达机械",
            amountYuan: D("4000.0000"),
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "post_opening_add",
            receivedOn: "2026-10-12",
            projectId: "proj-1",
            project: { id: "proj-1", name: "一号楼工程" },
            account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲建工公司" } },
            createdAt: new Date("2026-10-12T02:00:00Z")
          },
          {
            id: "ar-3",
            code: "DZ-2026-0003",
            contributorKey: "person:陈七",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "陈七",
            amountYuan: D("2000.0000"),
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "included_in_opening",
            receivedOn: "2026-09-01",
            projectId: null,
            project: null,
            account: { kind: "public_cash", scopeKey: "public_cash", company: null },
            createdAt: new Date("2026-09-01T02:00:00Z")
          }
        ],
        registeredPrincipalReturnApplications: [
          {
            id: "app-1",
            sourceKind: "advance_receipt",
            sourceId: "ar-1",
            status: "pending",
            requestedYuan: D("4000.0000"),
            approvedYuan: null,
            paidYuan: D("0.0000")
          },
          {
            id: "app-2",
            sourceKind: "advance_receipt",
            sourceId: "ar-2",
            status: "approved",
            requestedYuan: D("4000.0000"),
            approvedYuan: D("4000.0000"),
            paidYuan: D("0.0000")
          }
        ],
        principalRepaymentBackfillRecords: [
          {
            id: "bf-1",
            contributorKey: "person:张三",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "张三",
            amountYuan: D("1000.0000"),
            status: "confirmed",
            reversedAt: null,
            paidOn: "2026-11-05"
          },
          {
            id: "bf-2",
            contributorKey: "person:陈七",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "陈七",
            amountYuan: D("2300.0000"),
            status: "confirmed",
            reversedAt: null,
            paidOn: "2026-09-20"
          }
        ],

        // Company internal transfer loans (HUGE 500,000 yuan internal loan — MUST NEVER leak into external totals!)
        companyTransfers: [
          {
            id: "ct-loan-1",
            code: "HZ-2026-0001",
            kind: "loan",
            protocolVersion: 2,
            status: "approved",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            sourceProjectId: null,
            destinationProjectId: "proj-1",
            originalTransferId: null,
            repaymentDebtorCompanyId: null,
            requiresParallelRepaymentApproval: false,
            amountCents: 50000000n, // 500,000.0000 yuan
            reason: "集团内部临时资金调剂",
            frozenParties: {
              source: { name: "甲建工公司" },
              destination: { name: "乙劳务公司" }
            },
            createdAt: new Date("2026-11-01T00:00:00Z")
          },
          {
            id: "ct-rep-1",
            code: "HZ-2026-0002",
            kind: "repayment",
            protocolVersion: 2,
            status: "approved",
            sourceCompanyId: "co-b",
            destinationCompanyId: "co-a",
            sourceProjectId: "proj-1",
            destinationProjectId: null,
            originalTransferId: "ct-loan-1",
            repaymentDebtorCompanyId: null,
            requiresParallelRepaymentApproval: false,
            amountCents: 20000000n, // 200,000.0000 yuan repaid
            reason: "归还内部借款",
            frozenParties: {
              source: { name: "乙劳务公司" },
              destination: { name: "甲建工公司" }
            },
            createdAt: new Date("2026-12-01T00:00:00Z")
          }
        ],
        registeredCompanyTransferExecutions: [
          { transferId: "ct-loan-1", status: "confirmed", amountCents: 50000000n },
          { transferId: "ct-rep-1", status: "confirmed", amountCents: 20000000n }
        ],
        users: [
          { id: "u-emp1", name: "赵六" },
          { id: "u-emp2", name: "周八" }
        ],
        projects: [{ id: "proj-1", name: "一号楼工程" }],
        companyEntities: [
          { id: "co-a", name: "甲建工公司" },
          { id: "co-b", name: "乙劳务公司" }
        ]
      });

      const service = new LoanLedgerService(prisma as never);
      const summary = await service.summary("u-finance", { asOf: "2026-12-15" });

      // 1. Headline external receivable/payable conservation (300,000 internal loan strictly excluded!)
      expect(summary.outboundLoanNetRemainingYuan).toBe("14000.0000");
      expect(summary.employeeLoanBalanceYuan).toBe("2500.0000");
      expect(summary.employeeLoanOutstandingCount).toBe(1);
      expect(summary.receivableTotalYuan).toBe("16500.0000"); // 14000 + 2500
      expect(summary.overdueCount).toBe(2);
      expect(summary.overdueAmountYuan).toBe("9000.0000"); // 5000 + 4000
      expect(summary.outboundExcessReceivedYuan).toBe("400.0000");
      expect(summary.outboundConfirmedWriteOffYuan).toBe("1000.0000");
      expect(summary.outboundPendingWriteOffYuan).toBe("500.0000");
      expect(summary.outboundConfirmedContractOffsetYuan).toBe("1500.0000");
      expect(summary.outboundConfirmedBilateralOffsetYuan).toBe("500.0000");

      expect(summary.inboundAdvanceNetRemainingYuan).toBe("14500.0000");
      expect(summary.payableTotalYuan).toBe("14500.0000");
      expect(summary.inboundFormalReservedYuan).toBe("8000.0000");
      expect(summary.inboundExcessRepaidYuan).toBe("300.0000");
      expect(summary.inboundBackfillRepaidYuan).toBe("3300.0000");
      expect(summary.inboundBilateralOffsetYuan).toBe("500.0000");

      // 2. Company internal transfer loan summary strictly isolated
      expect(summary.companyInternalTransferLoanSummary).toEqual({
        excludedFromExternalTotals: true,
        isolationNotice: INTERNAL_TRANSFER_ISOLATION_NOTICE,
        netOutstandingBalanceYuan: "300000.0000",
        totalLoanedYuan: "500000.0000",
        totalRepaidYuan: "200000.0000",
        inTransitYuan: "0.0000",
        loanRecordCount: 1,
        repaymentRecordCount: 1,
        totalRecordCount: 2,
        outstandingLoanCount: 1
      });

      // 3. Bilateral matches (deducts in-transit formal return reservation!)
      expect(summary.bilateralMatchCount).toBe(2);
      expect(summary.bilateralMatches).toEqual([
        {
          counterpartyKey: "person:张三",
          counterpartyKind: "person",
          counterpartyName: "张三",
          outboundNetRemainingYuan: "10000.0000",
          inboundNetRemainingYuan: "10500.0000",
          inboundFormalReservedYuan: "4000.0000",
          inboundAvailableForOffsetYuan: "6500.0000",
          maxBilateralOffsetYuan: "6500.0000",
          referenceNetDiffYuan: "500.0000",
          signedNetDiffYuan: "-500.0000",
          netDiffDirection: "payable",
          netDiffDirectionLabel: "净应付（我们多欠对方）",
          canCreateBilateralOffset: true
        },
        {
          counterpartyKey: "other:宏达机械",
          counterpartyKind: "other",
          counterpartyName: "宏达机械",
          outboundNetRemainingYuan: "4000.0000",
          inboundNetRemainingYuan: "4000.0000",
          inboundFormalReservedYuan: "4000.0000",
          inboundAvailableForOffsetYuan: "0.0000",
          maxBilateralOffsetYuan: "0.0000",
          referenceNetDiffYuan: "0.0000",
          signedNetDiffYuan: "0.0000",
          netDiffDirection: "balanced",
          netDiffDirectionLabel: "双边持平",
          canCreateBilateralOffset: false
        }
      ]);
    });

    it("marks netDiffDirection as 'receivable' when outbound exceeds inbound and excludes single-sided counterparties", async () => {
      const { prisma } = buildMockPrisma({
        outboundLoans: [
          {
            id: "loan-a",
            code: "OL-1",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "person:双向甲",
            borrowerKind: "person",
            borrowerNameSnapshot: "双向甲",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: D("9000.0000"),
            disbursedYuan: D("9000.0000"),
            disbursedOn: "2026-11-01",
            expectedRepayOn: null,
            fundingChannel: "external_channel",
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "借款",
            reversedAt: null,
            createdAt: new Date("2026-11-01T00:00:00Z")
          },
          {
            id: "loan-b",
            code: "OL-2",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "person:单向乙",
            borrowerKind: "person",
            borrowerNameSnapshot: "单向乙",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: D("5000.0000"),
            disbursedYuan: D("5000.0000"),
            disbursedOn: "2026-11-02",
            expectedRepayOn: null,
            fundingChannel: "external_channel",
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "单向借款",
            reversedAt: null,
            createdAt: new Date("2026-11-02T00:00:00Z")
          }
        ],
        registeredFundAdvanceReceipts: [
          {
            id: "ar-a",
            code: "DZ-1",
            contributorKey: "person:双向甲",
            contributorKind: "person",
            contributorId: null,
            contributorNameSnapshot: "双向甲",
            amountYuan: D("3000.0000"),
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "post_opening_add",
            receivedOn: "2026-10-01",
            projectId: null,
            project: null,
            account: null,
            createdAt: new Date("2026-10-01T00:00:00Z")
          }
        ]
      });

      const service = new LoanLedgerService(prisma as never);
      const summary = await service.summary("u-finance", { asOf: "2026-12-15" });
      expect(summary.bilateralMatches).toHaveLength(1);
      expect(summary.bilateralMatches[0]).toMatchObject({
        counterpartyKey: "person:双向甲",
        outboundNetRemainingYuan: "9000.0000",
        inboundNetRemainingYuan: "3000.0000",
        inboundAvailableForOffsetYuan: "3000.0000",
        maxBilateralOffsetYuan: "3000.0000",
        referenceNetDiffYuan: "6000.0000",
        signedNetDiffYuan: "6000.0000",
        netDiffDirection: "receivable",
        canCreateBilateralOffset: true
      });
    });
  });

  describe("GET /loan-ledgers/outbound (by_borrower & by_loan)", () => {
    it("supports by_borrower and by_loan views, overdueOnly filter, keyword search, and Batch-2 reductions/write-offs", async () => {
      const { prisma } = buildMockPrisma({
        outboundLoans: [
          {
            id: "loan-overdue",
            code: "OL-2026-0010",
            entryMode: "approval",
            status: "disbursed",
            counterpartyKey: "person:陈逾期",
            borrowerKind: "person",
            borrowerNameSnapshot: "陈逾期",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("8000.0000"),
            disbursedYuan: D("8000.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-05",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "工程周转",
            reversedAt: null,
            createdAt: new Date("2026-11-01T00:00:00Z")
          },
          {
            id: "loan-ok",
            code: "OL-2026-0011",
            entryMode: "backfill",
            status: "confirmed",
            counterpartyKey: "other:顺风建材",
            borrowerKind: "other",
            borrowerNameSnapshot: "顺风建材",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: D("6000.0000"),
            disbursedYuan: D("6000.0000"),
            disbursedOn: "2026-11-15",
            expectedRepayOn: "2027-01-15",
            fundingChannel: "public_cash",
            companyEntityId: null,
            companyEntity: null,
            accountId: "acc-cash",
            accountNameSnapshot: "公共现金",
            reason: "材料款垫借",
            reversedAt: null,
            createdAt: new Date("2026-11-15T00:00:00Z")
          }
        ],
        outboundLoanDisbursements: [
          {
            id: "disb-10",
            code: "OLD-10",
            outboundLoanId: "loan-overdue",
            status: "confirmed",
            fundingChannel: "public_cash",
            companyEntityId: null,
            companyEntity: null,
            accountId: "acc-cash",
            accountNameSnapshot: "公共现金",
            amountYuan: D("8000.0000"),
            paidOn: "2026-11-02",
            reversedAt: null,
            createdAt: new Date("2026-11-02T00:00:00Z"),
            outboundLoan: {
              id: "loan-overdue",
              code: "OL-2026-0010",
              counterpartyKey: "person:陈逾期",
              borrowerKind: "person",
              borrowerNameSnapshot: "陈逾期",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: "proj-1",
              projectNameSnapshot: "一号楼工程",
              expectedRepayOn: "2026-12-05"
            }
          }
        ],
        paymentExecutionOutboundLoanOffsets: [
          {
            id: "offset-10",
            counterpartyKey: "person:陈逾期",
            borrowerKind: "person",
            borrowerNameSnapshot: "陈逾期",
            offsetAmountYuan: D("2000.0000"),
            status: "confirmed",
            reversedAt: null,
            confirmedAt: new Date("2026-11-20T00:00:00Z"),
            createdAt: new Date("2026-11-20T00:00:00Z")
          }
        ],
        outboundLoanWriteOffs: [
          {
            id: "wo-10",
            outboundLoanId: "loan-overdue",
            originKind: "approved_disbursement",
            outboundLoanDisbursementId: "disb-10",
            counterpartyKey: "person:陈逾期",
            borrowerKind: "person",
            borrowerNameSnapshot: "陈逾期",
            amountYuan: D("1000.0000"),
            status: "approved",
            createdAt: new Date("2026-11-25T00:00:00Z")
          }
        ]
      });

      const service = new LoanLedgerService(prisma as never);

      // by_borrower unfiltered
      const byBorrower = await service.outbound("u-finance", { view: "by_borrower" }, { asOf: "2026-12-15" });
      expect(byBorrower.view).toBe("by_borrower");
      expect(byBorrower.items).toHaveLength(2);
      expect(byBorrower.items[0]).toMatchObject({
        counterpartyKey: "person:陈逾期",
        totalPrincipalYuan: "8000.0000",
        totalConfirmedWriteOffYuan: "1000.0000",
        totalConfirmedContractOffsetYuan: "2000.0000",
        netRemainingPrincipalYuan: "5000.0000",
        isOverdue: true,
        overdueCount: 1,
        maxOverdueDays: 10,
        overdueAmountYuan: "5000.0000"
      });

      // by_loan + overdueOnly=true
      const overdueLoans = await service.outbound(
        "u-finance",
        { view: "by_loan", overdueOnly: "true" },
        { asOf: "2026-12-15" }
      );
      expect(overdueLoans.view).toBe("by_loan");
      expect(overdueLoans.items).toHaveLength(1);
      expect(overdueLoans.items[0]).toMatchObject({
        id: "loan-overdue",
        code: "OL-2026-0010",
        confirmedPrincipalYuan: "8000.0000",
        confirmedWriteOffYuan: "1000.0000",
        allocatedReductionYuan: "2000.0000",
        remainingPrincipalYuan: "5000.0000",
        isOverdue: true,
        overdueDays: 10,
        detailRoute: "/借款总台账/对外出借/loan-overdue"
      });

      // by_loan + keyword="顺风"
      const keywordLoans = await service.outbound(
        "u-finance",
        { view: "by_loan", keyword: "顺风" },
        { asOf: "2026-12-15" }
      );
      expect(keywordLoans.items).toHaveLength(1);
      expect(keywordLoans.items[0]).toMatchObject({
        id: "loan-ok",
        projectName: "公司层面",
        remainingPrincipalYuan: "6000.0000",
        isOverdue: false,
        detailRoute: "/借款总台账/补录已出借/loan-ok"
      });
    });
  });

  describe("GET /loan-ledgers/employee-loans", () => {
    it("aggregates multiple loan claims under one EmployeeProjectLoanAccount without double-counting balance and links to /费用与报销/<claimId>", async () => {
      const { prisma } = buildMockPrisma({
        employeeProjectLoanAccounts: [
          {
            id: "ela-proj",
            userId: "u-1",
            projectId: "proj-1",
            companyEntityId: null,
            scopeKey: "project:proj-1",
            fundedAmountCents: 800000n, // 8000 yuan from 2 claims
            offsetAmountCents: 300000n,
            repaidAmountCents: 100000n,
            reservedOffsetAmountCents: 50000n,
            balanceAmountCents: 400000n, // 4000 yuan total outstanding
            updatedAt: new Date("2026-12-12T00:00:00Z")
          },
          {
            id: "ela-gen",
            userId: "u-2",
            projectId: null,
            companyEntityId: "co-a",
            scopeKey: "company:co-a",
            fundedAmountCents: 200000n,
            offsetAmountCents: 200000n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 0n,
            updatedAt: new Date("2026-12-01T00:00:00Z")
          }
        ],
        expenseClaims: [
          {
            id: "claim-2",
            code: "JK-2026-0002",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-1",
            applicantNameSnapshot: "王员工",
            reason: "第二次差旅暂支",
            requestedAmountCents: 300000n,
            fundedAmountCents: 300000n,
            loanExpectedClearanceAt: new Date("2026-12-25T00:00:00+08:00"),
            updatedAt: new Date("2026-12-12T00:00:00Z")
          },
          {
            id: "claim-1",
            code: "JK-2026-0001",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: "u-1",
            applicantNameSnapshot: "王员工",
            reason: "第一次材料暂支",
            requestedAmountCents: 500000n,
            fundedAmountCents: 500000n,
            loanExpectedClearanceAt: new Date("2026-12-10T00:00:00+08:00"),
            updatedAt: new Date("2026-12-01T00:00:00Z")
          },
          {
            id: "claim-3",
            code: "JK-2026-0003",
            status: "disbursed",
            projectId: null,
            companyEntityId: "co-a",
            applicantUserId: "u-2",
            applicantNameSnapshot: "李员工",
            reason: "日常办公暂支",
            requestedAmountCents: 200000n,
            fundedAmountCents: 200000n,
            loanExpectedClearanceAt: null,
            updatedAt: new Date("2026-12-01T00:00:00Z")
          }
        ],
        users: [
          { id: "u-1", name: "王员工" },
          { id: "u-2", name: "李员工" }
        ],
        projects: [{ id: "proj-1", name: "二号厂房" }],
        companyEntities: [{ id: "co-a", name: "甲建工公司" }]
      });

      const service = new LoanLedgerService(prisma as never);
      const res = await service.employeeLoans("u-finance", {}, { asOf: "2026-12-15" });

      expect(res.totals).toEqual({
        accountCount: 2,
        outstandingCount: 1,
        totalFundedYuan: "10000.0000",
        totalOffsetYuan: "5000.0000",
        totalRepaidYuan: "1000.0000",
        totalReservedOffsetYuan: "500.0000",
        totalBalanceYuan: "4000.0000"
      });
      expect(res.items[0]).toMatchObject({
        loanAccountId: "ela-proj",
        employeeName: "王员工",
        projectName: "二号厂房",
        fundedAmountYuan: "8000.0000",
        offsetAmountYuan: "3000.0000",
        repaidAmountYuan: "1000.0000",
        reservedOffsetAmountYuan: "500.0000",
        balanceAmountYuan: "4000.0000",
        expectedClearanceOn: "2026-12-10",
        isOverdue: true,
        overdueDays: 5,
        claimCount: 2,
        latestClaimId: "claim-2",
        detailRoute: "/费用与报销/claim-2"
      });
      expect(res.items[1]).toMatchObject({
        loanAccountId: "ela-gen",
        employeeName: "李员工",
        projectName: "公司日常",
        companyEntityName: "甲建工公司",
        balanceAmountYuan: "0.0000",
        detailRoute: "/费用与报销/claim-3"
      });

      const outstandingOnly = await service.employeeLoans(
        "u-finance",
        { onlyOutstanding: "true" },
        { asOf: "2026-12-15" }
      );
      expect(outstandingOnly.items).toHaveLength(1);
      expect(outstandingOnly.items[0]!.loanAccountId).toBe("ela-proj");
    });

    it("aggregates external petty-cash borrower accounts and claims by (borrowerKey, scopeKey) with nullable userId, phone, and name fallbacks", async () => {
      const { prisma } = buildMockPrisma({
        employeeProjectLoanAccounts: [
          {
            id: "ela-ext-proj",
            userId: null,
            borrowerKind: "external_person",
            borrowerKey: "external:张师傅",
            borrowerNameSnapshot: "张师傅",
            borrowerPhoneSnapshot: "13800008888",
            projectId: "proj-1",
            companyEntityId: null,
            scopeKey: "project:proj-1",
            fundedAmountCents: 600000n,
            offsetAmountCents: 150000n,
            repaidAmountCents: 50000n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 400000n,
            updatedAt: new Date("2026-12-14T00:00:00Z")
          },
          {
            id: "ela-ext-fallback",
            userId: null,
            borrowerKind: "external_person",
            borrowerKey: "external:李班组",
            borrowerNameSnapshot: null,
            borrowerPhoneSnapshot: null,
            projectId: null,
            companyEntityId: "co-a",
            scopeKey: "general",
            fundedAmountCents: 200000n,
            offsetAmountCents: 0n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 200000n,
            updatedAt: new Date("2026-12-13T00:00:00Z")
          },
          {
            id: "ela-ext-no-claim",
            userId: null,
            borrowerKind: "external_person",
            borrowerKey: "external:无单据外部人",
            borrowerNameSnapshot: "",
            borrowerPhoneSnapshot: null,
            projectId: "proj-1",
            companyEntityId: null,
            scopeKey: "project:proj-1",
            fundedAmountCents: 100000n,
            offsetAmountCents: 0n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 100000n,
            updatedAt: new Date("2026-12-12T00:00:00Z")
          }
        ],
        expenseClaims: [
          {
            id: "claim-ext-2",
            code: "JK-2026-0102",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: null,
            applicantNameSnapshot: "  张师傅\u3000",
            applicantPhoneSnapshot: "13800008888",
            reason: "现场零工备用金追加",
            requestedAmountCents: 200000n,
            fundedAmountCents: 200000n,
            loanExpectedClearanceAt: new Date("2026-12-20T00:00:00+08:00"),
            updatedAt: new Date("2026-12-14T00:00:00Z")
          },
          {
            id: "claim-ext-1",
            code: "JK-2026-0101",
            status: "disbursed",
            projectId: "proj-1",
            companyEntityId: null,
            applicantUserId: null,
            applicantNameSnapshot: "张师傅",
            applicantPhoneSnapshot: null,
            reason: "现场零工首次备用金",
            requestedAmountCents: 400000n,
            fundedAmountCents: 400000n,
            loanExpectedClearanceAt: new Date("2026-12-10T00:00:00+08:00"),
            updatedAt: new Date("2026-12-05T00:00:00Z")
          },
          {
            id: "claim-ext-3",
            code: "JK-2026-0103",
            status: "disbursed",
            projectId: null,
            companyEntityId: "co-a",
            applicantUserId: null,
            applicantNameSnapshot: "李班组",
            applicantPhoneSnapshot: "13911112222",
            reason: "公司日常外部暂支",
            requestedAmountCents: 200000n,
            fundedAmountCents: 200000n,
            loanExpectedClearanceAt: null,
            updatedAt: new Date("2026-12-13T00:00:00Z")
          }
        ],
        projects: [{ id: "proj-1", name: "二号厂房" }],
        companyEntities: [{ id: "co-a", name: "甲建工公司" }]
      });

      const service = new LoanLedgerService(prisma as never);
      const res = await service.employeeLoans("u-finance", {}, { asOf: "2026-12-15" });

      expect(res.totals).toEqual({
        accountCount: 3,
        outstandingCount: 3,
        totalFundedYuan: "9000.0000",
        totalOffsetYuan: "1500.0000",
        totalRepaidYuan: "500.0000",
        totalReservedOffsetYuan: "0.0000",
        totalBalanceYuan: "7000.0000"
      });

      expect(res.items[0]).toMatchObject({
        loanAccountId: "ela-ext-proj",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:张师傅",
        borrowerPhone: "13800008888",
        employeeName: "张师傅",
        projectName: "二号厂房",
        fundedAmountYuan: "6000.0000",
        balanceAmountYuan: "4000.0000",
        expectedClearanceOn: "2026-12-10",
        isOverdue: true,
        overdueDays: 5,
        claimCount: 2,
        latestClaimId: "claim-ext-2",
        detailRoute: "/费用与报销/claim-ext-2"
      });

      expect(res.items[1]).toMatchObject({
        loanAccountId: "ela-ext-fallback",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:李班组",
        borrowerPhone: "13911112222",
        employeeName: "李班组",
        projectName: "公司日常",
        companyEntityName: "甲建工公司",
        claimCount: 1,
        detailRoute: "/费用与报销/claim-ext-3"
      });

      expect(res.items[2]).toMatchObject({
        loanAccountId: "ela-ext-no-claim",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:无单据外部人",
        borrowerPhone: null,
        employeeName: "非系统内人员",
        claimCount: 0,
        latestClaimId: null,
        detailRoute: "/费用与报销工作台"
      });

      const byPhone = await service.employeeLoans(
        "u-finance",
        { keyword: "13800008888" },
        { asOf: "2026-12-15" }
      );
      expect(byPhone.items.map((item) => item.loanAccountId)).toEqual(["ela-ext-proj"]);
    });
  });

  describe("GET /loan-ledgers/inbound", () => {
    it("strictly excludes internal company advances (active CompanyEntity & RegisteredPaymentProjectAdvance) from external inbound payable totals while surfacing them losslessly in internal companyTransfers", async () => {
      const { prisma } = buildMockPrisma({
        companyEntities: [
          { id: "co-a", name: "甲建工公司" },
          { id: "co-b", name: "乙劳务公司" }
        ],
        registeredFundAdvanceReceipts: [
          {
            id: "ar-10",
            code: "DZ-010",
            contributorKey: "construction_enterprise:bp-1",
            contributorKind: "construction_enterprise",
            contributorId: "bp-1",
            contributorNameSnapshot: "华建施工集团",
            amountYuan: D("20000.0000"),
            historicalRepaidYuan: D("2000.0000"), // effective = 18000
            openingTreatment: "included_in_opening",
            receivedOn: "2026-08-01",
            projectId: "proj-1",
            project: { id: "proj-1", name: "一号楼工程" },
            account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲建工公司" } },
            createdAt: new Date("2026-08-01T00:00:00Z")
          },
          {
            id: "ar-internal-co-a",
            code: "DZ-011",
            contributorKey: "company:co-a",
            contributorKind: "company",
            contributorId: "co-a",
            contributorNameSnapshot: "甲建工公司",
            amountYuan: D("9000.0000"),
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "post_opening_add",
            receivedOn: "2026-10-05",
            projectId: "proj-1",
            project: { id: "proj-1", name: "一号楼工程" },
            account: { kind: "public_cash", scopeKey: "public_cash", company: null },
            createdAt: new Date("2026-10-05T00:00:00Z")
          }
        ],
        registeredPaymentProjectAdvances: [
          {
            executionId: "exec-1",
            creditorCompanyId: "co-b",
            creditorCompany: { id: "co-b", name: "乙劳务公司" },
            amountCents: 600000n, // 6000.0000
            projectId: "proj-1",
            project: { id: "proj-1", name: "一号楼工程" },
            account: { kind: "company", scopeKey: "company:co-b", company: { name: "乙劳务公司" } },
            execution: { paidAt: new Date("2026-10-10T00:00:00Z"), registeredFunding: null },
            createdAt: new Date("2026-10-10T00:00:00Z")
          }
        ],
        registeredPrincipalReturnApplications: [
          {
            id: "app-10",
            sourceKind: "advance_receipt",
            sourceId: "ar-10",
            status: "partially_paid",
            requestedYuan: D("5000.0000"),
            approvedYuan: D("5000.0000"),
            paidYuan: D("2000.0000") // formalPaid=2000, formalReserved=3000
          }
        ],
        principalRepaymentBackfillRecords: [
          {
            id: "bf-10",
            contributorKey: "construction_enterprise:bp-1",
            contributorKind: "construction_enterprise",
            contributorId: "bp-1",
            contributorNameSnapshot: "华建施工集团",
            amountYuan: D("4000.0000"),
            status: "confirmed",
            reversedAt: null,
            paidOn: "2026-09-01"
          }
        ],
        loanBilateralOffsetRecords: [
          {
            id: "bo-10",
            counterpartyKey: "construction_enterprise:bp-1",
            counterpartyKind: "construction_enterprise",
            counterpartyId: "bp-1",
            counterpartyNameSnapshot: "华建施工集团",
            amountYuan: D("1500.0000"),
            status: "confirmed",
            reversedAt: null,
            offsetOn: "2026-11-01",
            createdAt: new Date("2026-11-01T00:00:00Z")
          },
          {
            id: "bo-11",
            counterpartyKey: "construction_enterprise:bp-1",
            counterpartyKind: "construction_enterprise",
            counterpartyId: "bp-1",
            counterpartyNameSnapshot: "华建施工集团",
            amountYuan: D("700.0000"),
            status: "pending_review",
            reversedAt: null,
            offsetOn: "2026-12-01",
            createdAt: new Date("2026-12-01T00:00:00Z")
          }
        ]
      });

      const service = new LoanLedgerService(prisma as never);
      const [res, summary, internal] = await Promise.all([
        service.inbound("u-finance"),
        service.summary("u-finance", { asOf: "2026-12-15" }),
        service.companyTransfers("u-finance")
      ]);

      // External inbound contains ONLY construction_enterprise:bp-1 (internal co-a & co-b strictly excluded!)
      expect(res.items).toHaveLength(1);
      const bp1 = res.items.find((i) => i.contributorKey === "construction_enterprise:bp-1");
      expect(bp1).toMatchObject({
        contributorName: "华建施工集团",
        totalPrincipalYuan: "18000.0000",
        totalFormalPaidYuan: "2000.0000",
        totalFormalReservedYuan: "3000.0000",
        totalBackfillRepaidYuan: "4000.0000",
        totalBilateralOffsetYuan: "1500.0000",
        pendingBilateralOffsetYuan: "700.0000",
        pendingBackfillYuan: "0.0000",
        netRemainingPrincipalYuan: "10500.0000",
        availableForOffsetYuan: "7500.0000",
        confirmedBackfillCount: 1,
        confirmedBilateralOffsetCount: 1,
        pendingBilateralOffsetCount: 1
      });
      expect(bp1!.origins[0]!.detailRoute).toBe("/资金账户/垫资借款/ar-10");
      expect(res.totals.netRemainingPrincipalYuan).toBe("10500.0000");
      expect(res.totals.totalBilateralOffsetYuan).toBe("1500.0000");

      // Top summary payableTotalYuan matches external inbound 100% (10500), never polluted by internal 9000 + 6000!
      expect(summary.payableTotalYuan).toBe("10500.0000");
      expect(summary.inboundAdvanceNetRemainingYuan).toBe("10500.0000");
      expect(summary.inboundContributorCount).toBe(1);
      expect(summary.internalCompanyAdvanceSummary).toMatchObject({
        excludedFromExternalTotals: true,
        contributorCount: 2,
        outstandingContributorCount: 2,
        totalPrincipalYuan: "15000.0000",
        netRemainingPrincipalYuan: "15000.0000"
      });

      // Internal companyTransfers surfaces both co-a (9000) and co-b (6000) losslessly
      expect(internal.internalCompanyAdvanceSummary).toMatchObject({
        excludedFromExternalTotals: true,
        contributorCount: 2,
        netRemainingPrincipalYuan: "15000.0000"
      });
      expect(internal.internalCompanyAdvances).toHaveLength(2);
      expect(internal.internalCompanyAdvances.find((i) => i.contributorKey === "company:co-a")).toMatchObject({
        contributorKind: "company",
        contributorName: "甲建工公司",
        netRemainingPrincipalYuan: "9000.0000"
      });
      expect(internal.internalCompanyAdvances.find((i) => i.contributorKey === "company:co-b")).toMatchObject({
        contributorKind: "company",
        contributorName: "乙劳务公司",
        netRemainingPrincipalYuan: "6000.0000"
      });
    });
  });

  describe("GET /loan-ledgers/company-transfers", () => {
    it("aggregates internal loan & repayment transfers (V1 + V2), isolates from external totals, ignores non-loan repayments in balance, and links to /公司互转台账?recordId=<id>", async () => {
      const { prisma } = buildMockPrisma({
        companyTransfers: [
          {
            id: "tr-v1-loan",
            code: "HZ-V1-001",
            kind: "loan",
            protocolVersion: 1,
            status: "approved",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-b",
            sourceProjectId: null,
            destinationProjectId: "proj-1",
            originalTransferId: null,
            repaymentDebtorCompanyId: null,
            requiresParallelRepaymentApproval: false,
            amountCents: 1000000n, // 10,000
            reason: "V1 临时借款",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "乙公司" } },
            createdAt: new Date("2026-10-01T00:00:00Z")
          },
          {
            id: "tr-v1-rep",
            code: "HZ-V1-002",
            kind: "repayment",
            protocolVersion: 1,
            status: "approved",
            sourceCompanyId: "co-b",
            destinationCompanyId: "co-a",
            sourceProjectId: "proj-1",
            destinationProjectId: null,
            originalTransferId: "tr-v1-loan",
            repaymentDebtorCompanyId: null,
            requiresParallelRepaymentApproval: false,
            amountCents: 400000n, // 4,000
            reason: "归还 V1 借款",
            frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } },
            createdAt: new Date("2026-10-15T00:00:00Z")
          },
          {
            id: "tr-proxy-rep",
            code: "HZ-V2-003",
            kind: "repayment",
            protocolVersion: 2,
            status: "approved",
            sourceCompanyId: "co-b",
            destinationCompanyId: "co-a",
            sourceProjectId: "proj-1",
            destinationProjectId: "proj-1",
            originalTransferId: null, // repays contract proxy debt, NOT a company loan
            repaymentDebtorCompanyId: null,
            requiresParallelRepaymentApproval: false,
            amountCents: 900000n,
            reason: "归还合同代付往来",
            frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } },
            createdAt: new Date("2026-11-01T00:00:00Z")
          }
        ],
        companyTransferEvents: [
          { transferId: "tr-v1-loan", kind: "outgoing", amountCents: 1000000n, returnedIncomingEventId: null },
          { transferId: "tr-v1-loan", kind: "incoming", amountCents: 1000000n, returnedIncomingEventId: null },
          { transferId: "tr-v1-rep", kind: "outgoing", amountCents: 400000n, returnedIncomingEventId: null },
          { transferId: "tr-v1-rep", kind: "incoming", amountCents: 400000n, returnedIncomingEventId: null }
        ],
        registeredCompanyTransferExecutions: [
          { transferId: "tr-proxy-rep", status: "confirmed", amountCents: 900000n }
        ],
        projects: [{ id: "proj-1", name: "一号楼" }]
      });

      const service = new LoanLedgerService(prisma as never);
      const res = await service.companyTransfers("u-finance");

      expect(res.excludedFromExternalTotals).toBe(true);
      expect(res.summary).toMatchObject({
        excludedFromExternalTotals: true,
        totalLoanedYuan: "10000.0000",
        totalRepaidYuan: "4000.0000", // excludes non-loan proxy repayment!
        netOutstandingBalanceYuan: "6000.0000",
        loanRecordCount: 1,
        repaymentRecordCount: 2,
        outstandingLoanCount: 1
      });
      expect(res.items.find((i) => i.id === "tr-v1-loan")).toMatchObject({
        remainingLoanYuan: "6000.0000",
        repaidAgainstLoanYuan: "4000.0000",
        excludedFromExternalTotals: true,
        detailRoute: "/公司互转台账?recordId=tr-v1-loan"
      });
      expect(res.items.find((i) => i.id === "tr-proxy-rep")).toMatchObject({
        isLoanRepayment: false,
        detailRoute: "/公司互转台账?recordId=tr-proxy-rep"
      });

      const loansOnly = await service.companyTransfers("u-finance", {
        kind: "loan",
        onlyOutstanding: "true"
      });
      expect(loansOnly.items).toHaveLength(1);
      expect(loansOnly.items[0]!.id).toBe("tr-v1-loan");
    });

    it("deducts RegisteredPaymentProjectAdvanceAdjustment from internal company advance balances", async () => {
      const { prisma } = buildMockPrisma({
        companyEntities: [{ id: "co-b", name: "乙公司" }],
        registeredPaymentProjectAdvances: [
          {
            executionId: "exec-adv-1",
            projectId: "proj-1",
            creditorCompanyId: "co-b",
            amountCents: 1_000_000n,
            createdAt: new Date("2026-10-01T00:00:00Z"),
            project: { id: "proj-1", name: "一号楼" },
            account: { kind: "company", scopeKey: "company:co-b", company: { name: "乙公司" } },
            creditorCompany: { id: "co-b", name: "乙公司" },
            execution: { paidAt: new Date("2026-10-01T00:00:00Z"), registeredFunding: { actualPayerSnapshot: { name: "乙公司" } } }
          },
          {
            executionId: "exec-adv-2",
            projectId: "proj-1",
            creditorCompanyId: "co-b",
            amountCents: 500_000n,
            createdAt: new Date("2026-10-02T00:00:00Z"),
            project: { id: "proj-1", name: "一号楼" },
            account: { kind: "company", scopeKey: "company:co-b", company: { name: "乙公司" } },
            creditorCompany: { id: "co-b", name: "乙公司" },
            execution: { paidAt: new Date("2026-10-02T00:00:00Z"), registeredFunding: { actualPayerSnapshot: { name: "乙公司" } } }
          }
        ],
        registeredPaymentProjectAdvanceAdjustments: [
          { executionId: "exec-adv-1", amountCents: 400_000n },
          { executionId: "exec-adv-2", amountCents: 500_000n }
        ]
      });

      const service = new LoanLedgerService(prisma as never);
      const internal = await service.companyTransfers("u-finance");
      expect(internal.internalCompanyAdvanceSummary).toMatchObject({
        excludedFromExternalTotals: true,
        totalPrincipalYuan: "6000.0000",
        netRemainingPrincipalYuan: "6000.0000"
      });
      expect(internal.internalCompanyAdvances).toHaveLength(1);
      expect(internal.internalCompanyAdvances[0]!.origins).toHaveLength(1);
      expect(internal.internalCompanyAdvances[0]!.origins[0]!.sourceId).toBe("exec-adv-1");
    });

    it("filters out other users' drafts in outbound by_loan view and excludes draft/voided/rejected statuses from totalLoanAmountYuan", async () => {
      const { prisma } = buildMockPrisma({
        outboundLoans: [
          {
            id: "loan-active-1",
            code: "OL-2026-1001",
            entryMode: "approval",
            status: "disbursed",
            counterpartyKey: "person:张三",
            borrowerKind: "person",
            borrowerNameSnapshot: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("10000.0000"),
            disbursedYuan: D("10000.0000"),
            disbursedOn: "2026-11-01",
            expectedRepayOn: "2026-12-31",
            fundingChannel: "company",
            companyEntityId: "co-a",
            companyEntity: { id: "co-a", name: "甲建工公司" },
            accountId: "acc-a",
            accountNameSnapshot: "甲建工公司",
            reason: "正常出借",
            createdByUserId: "u-other",
            reversedAt: null,
            createdAt: new Date("2026-11-01T02:00:00Z")
          },
          {
            id: "loan-own-draft",
            code: "OL-2026-1002",
            entryMode: "approval",
            status: "draft",
            counterpartyKey: "person:王五",
            borrowerKind: "person",
            borrowerNameSnapshot: "王五",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("5000.0000"),
            disbursedYuan: D("0.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-31",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "本人草稿",
            createdByUserId: "u-finance",
            reversedAt: null,
            createdAt: new Date("2026-11-02T02:00:00Z")
          },
          {
            id: "loan-other-draft",
            code: "OL-2026-1003",
            entryMode: "approval",
            status: "draft",
            counterpartyKey: "person:赵六",
            borrowerKind: "person",
            borrowerNameSnapshot: "赵六",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("8000.0000"),
            disbursedYuan: D("0.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-31",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "他人未提交草稿",
            createdByUserId: "u-other",
            reversedAt: null,
            createdAt: new Date("2026-11-03T02:00:00Z")
          },
          {
            id: "loan-rejected-1",
            code: "OL-2026-1004",
            entryMode: "approval",
            status: "rejected",
            counterpartyKey: "person:钱七",
            borrowerKind: "person",
            borrowerNameSnapshot: "钱七",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("3000.0000"),
            disbursedYuan: D("0.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-31",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "已驳回申请",
            createdByUserId: "u-other",
            reversedAt: null,
            createdAt: new Date("2026-11-04T02:00:00Z")
          },
          {
            id: "loan-returned-backfill-1",
            code: "OL-2026-1005",
            entryMode: "backfill",
            status: "returned",
            counterpartyKey: "person:孙八",
            borrowerKind: "person",
            borrowerNameSnapshot: "孙八",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: "proj-1",
            projectNameSnapshot: "一号楼工程",
            amountYuan: D("4000.0000"),
            disbursedYuan: D("0.0000"),
            disbursedOn: null,
            expectedRepayOn: "2026-12-31",
            fundingChannel: null,
            companyEntityId: null,
            companyEntity: null,
            accountId: null,
            accountNameSnapshot: null,
            reason: "财务主管退回补录",
            createdByUserId: "u-other",
            reversedAt: null,
            createdAt: new Date("2026-11-05T02:00:00Z")
          }
        ],
        outboundLoanDisbursements: [],
        outboundLoanRepayments: [],
        paymentExecutionOutboundLoanOffsets: [],
        loanBilateralOffsetRecords: [],
        outboundLoanWriteOffs: []
      });

      const service = new LoanLedgerService(prisma as never);
      const result = await service.outbound("u-finance", { view: "by_loan" });
      if (result.view !== "by_loan") throw new Error("expected by_loan view");
      const ids = result.items.map((item) => item.id);
      expect(ids).toContain("loan-active-1");
      expect(ids).toContain("loan-own-draft");
      expect(ids).toContain("loan-returned-backfill-1");
      expect(ids).not.toContain("loan-other-draft");
      // Summary total strictly excludes draft (5000), rejected (3000), and returned (4000), counting only 10000
      expect(result.totals.totalLoanAmountYuan).toBe("10000.0000");
    });
  });
});
