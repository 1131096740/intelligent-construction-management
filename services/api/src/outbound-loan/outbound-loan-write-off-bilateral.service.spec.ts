import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import type { AuthService } from "../auth/auth.service";
import type { PrismaService } from "../database/prisma.service";
import { fundHistoricalReceiptWorkItems } from "../fund-account/fund-account-work-items";
import { loadInboundRollingDataWithBilateralOffsets } from "./inbound-bilateral-rolling-ledger";
import { LoanBilateralOffsetService } from "./loan-bilateral-offset.service";
import { loadAllOutboundLoanRollingData } from "./outbound-loan-rolling-ledger";
import { OutboundLoanWriteOffService } from "./outbound-loan-write-off.service";
import { OutboundLoanService } from "./outbound-loan.service";

function createTxPrisma(tx: Record<string, unknown>): PrismaService {
  return {
    $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    loanBilateralOffsetRecord: tx.loanBilateralOffsetRecord
  } as unknown as PrismaService;
}

function roleMocks(userId: string, roleKeys: string[]) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: userId, isActive: true }),
      findMany: jest.fn().mockResolvedValue([{ id: userId, name: "测试员", isActive: true }])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roleKeys.map((key) => ({ positionId: `pos-${key}`, position: { key } }))
      )
    },
    position: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest
        .fn()
        .mockResolvedValue(roleKeys.map((key) => ({ id: `pos-${key}`, key })))
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalDelegation: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

describe("Batch 2 outbound rolling projection, inbound bilateral linkage, reversal guards & work items", () => {
  it("loadAllOutboundLoanRollingData incorporates contract offsets, bilateral offsets, and approved/pending write-offs", async () => {
    const tx = {
      outboundLoanDisbursement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "disb-1",
            code: "DWJFK-001",
            outboundLoanId: "loan-1",
            paidOn: "2026-12-01",
            createdAt: new Date("2026-12-01T00:00:00Z"),
            amountYuan: new Prisma.Decimal("10000.0000"),
            fundingChannel: "company",
            companyEntityId: "co-a",
            accountId: "acc-a",
            accountNameSnapshot: "甲公司",
            companyEntity: { id: "co-a", name: "甲公司" },
            outboundLoan: {
              id: "loan-1",
              code: "DWJ-001",
              counterpartyKey: "person:老王",
              borrowerKind: "person",
              borrowerNameSnapshot: "老王",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: "proj-1",
              projectNameSnapshot: "项目一",
              expectedRepayOn: "2026-12-05"
            }
          }
        ])
      },
      outboundLoan: {
        findMany: jest.fn().mockResolvedValue([])
      },
      outboundLoanRepayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "rep-1",
            counterpartyKey: "person:老王",
            borrowerKind: "person",
            borrowerNameSnapshot: "老王",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            amountYuan: new Prisma.Decimal("1000.0000"),
            status: "confirmed",
            reversedAt: null,
            receivedOn: "2026-12-02",
            createdAt: new Date("2026-12-02T00:00:00Z")
          }
        ])
      },
      paymentExecutionOutboundLoanOffset: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "coff-1",
            counterpartyKey: "person:老王",
            borrowerKind: "person",
            borrowerNameSnapshot: "老王",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            offsetAmountYuan: new Prisma.Decimal("2000.0000"),
            status: "confirmed",
            reversedAt: null,
            confirmedAt: new Date("2026-12-03T00:00:00Z"),
            createdAt: new Date("2026-12-03T00:00:00Z")
          }
        ])
      },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "boff-1",
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("1500.0000"),
            offsetOn: "2026-12-04",
            status: "confirmed",
            reversedAt: null,
            createdAt: new Date("2026-12-04T00:00:00Z")
          }
        ])
      },
      outboundLoanWriteOff: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "wo-approved",
            outboundLoanId: "loan-1",
            originKind: "approved_disbursement",
            outboundLoanDisbursementId: "disb-1",
            counterpartyKey: "person:老王",
            amountYuan: new Prisma.Decimal("500.0000"),
            status: "approved"
          },
          {
            id: "wo-pending",
            outboundLoanId: "loan-1",
            originKind: "approved_disbursement",
            outboundLoanDisbursementId: "disb-1",
            counterpartyKey: "person:老王",
            amountYuan: new Prisma.Decimal("700.0000"),
            status: "approval_pending"
          }
        ])
      }
    };

    const data = await loadAllOutboundLoanRollingData(tx as never, {
      filterCounterpartyKey: "person:老王",
      asOf: "2026-12-10"
    });
    const ledger = data.ledgersByCounterpartyKey.get("person:老王")!;
    expect(ledger.summary.totalPrincipalYuan).toBe("10000.0000");
    expect(ledger.summary.totalConfirmedWriteOffYuan).toBe("500.0000");
    expect(ledger.summary.totalPendingWriteOffYuan).toBe("700.0000");
    expect(ledger.summary.totalCollectiblePrincipalYuan).toBe("9500.0000");
    expect(ledger.summary.totalConfirmedRepaymentYuan).toBe("1000.0000");
    expect(ledger.summary.totalConfirmedContractOffsetYuan).toBe("2000.0000");
    expect(ledger.summary.totalConfirmedBilateralOffsetYuan).toBe("1500.0000");
    expect(ledger.summary.totalReductionPoolYuan).toBe("4500.0000");
    expect(ledger.summary.netRemainingPrincipalYuan).toBe("5000.0000");
    expect(ledger.summary.totalAvailableForWriteOffYuan).toBe("4300.0000");
  });

  it("loadInboundRollingDataWithBilateralOffsets deducts confirmed bilateral offsets without crowding out pending formal applications", async () => {
    const tx = {
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "DZ-001",
            projectId: "proj-1",
            receivedOn: "2026-11-01",
            createdAt: new Date("2026-11-01T00:00:00Z"),
            amountYuan: new Prisma.Decimal("10000.0000"),
            historicalRepaidYuan: new Prisma.Decimal("0.0000"),
            openingTreatment: "included_in_opening",
            contributorKind: "person",
            contributorKey: "person:老王",
            contributorId: null,
            contributorNameSnapshot: "老王",
            project: { id: "proj-1", name: "项目一" },
            account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲公司" } }
          }
        ])
      },
      registeredPaymentProjectAdvance: {
        findMany: jest.fn().mockResolvedValue([])
      },
      principalRepaymentBackfillRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "formal-app-1",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "pending",
            requestedYuan: new Prisma.Decimal("4000.0000"),
            approvedYuan: null,
            paidYuan: new Prisma.Decimal("0.0000")
          }
        ])
      },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "boff-1",
            code: "JKHD-001",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("2500.0000"),
            offsetOn: "2026-12-04",
            reversedAt: null,
            createdAt: new Date("2026-12-04T00:00:00Z"),
            confirmedAt: new Date("2026-12-04T00:00:00Z")
          }
        ])
      }
    };

    const data = await loadInboundRollingDataWithBilateralOffsets(tx as never, {
      filterContributorKey: "person:老王"
    });
    const ledger = data.ledgersByContributorKey.get("person:老王")!;
    // Effective 10000 - formal pending 4000 - confirmed bilateral 2500 = 3500 available for formal apply / further bilateral offset
    expect(ledger.summary.totalPrincipalYuan).toBe("10000.0000");
    expect(ledger.summary.totalFormalOccupiedYuan).toBe("4000.0000");
    expect(ledger.summary.totalAvailableForFormalApplyYuan).toBe("3500.0000");
    expect(data.bilateralSummaryByContributorKey.get("person:老王")?.totalConfirmedYuan).toBe(
      "2500.0000"
    );
  });

  it("blocks OutboundLoanService.reverseBackfill when active contract offset slice or pending write-off exists", async () => {
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    const makeBaseTx = (overrides: Record<string, unknown>) => ({
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      $queryRaw: jest.fn().mockResolvedValue([]),
      ...roleMocks("fd-1", ["finance_director"]),
      outboundLoan: {
        findUnique: jest.fn(async (args: { where?: { reversalIdempotencyKey?: string; id?: string } }) => {
          if (args.where?.reversalIdempotencyKey) return null;
          return { id: "bf-1", entryMode: "backfill", counterpartyKey: "person:老王", accountId: null };
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "bf-1",
          code: "DWJBL-001",
          entryMode: "backfill",
          status: "confirmed",
          reversedAt: null,
          counterpartyKey: "person:老王",
          fundingChannel: "external_channel",
          openingTreatment: "included_in_opening",
          amountYuan: new Prisma.Decimal("5000.0000"),
          accountId: null,
          account: null,
          registration: null,
          backfillAllocations: []
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffsetSlice: { findFirst: jest.fn().mockResolvedValue(null) },
      outboundLoanWriteOff: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      ...overrides
    });

    // Case 1: Active contract offset slice
    const txWithSlice = makeBaseTx({
      paymentExecutionOutboundLoanOffsetSlice: {
        findFirst: jest.fn().mockResolvedValue({ id: "sl-1", offset: { code: "HTDK-001" } })
      }
    });
    const svc1 = new OutboundLoanService(createTxPrisma(txWithSlice), auth, audit);
    await expect(
      svc1.reverseBackfill("fd-1", "bf-1", {
        reason: "误录",
        confirmationPassword: "pwd",
        idempotencyKey: "rev-1"
      })
    ).rejects.toThrow(ConflictException);
    await expect(
      svc1.reverseBackfill("fd-1", "bf-1", {
        reason: "误录",
        confirmationPassword: "pwd",
        idempotencyKey: "rev-1"
      })
    ).rejects.toThrow("HTDK-001");

    // Case 2: Pending write-off
    const txWithWriteOff = makeBaseTx({
      outboundLoanWriteOff: {
        findFirst: jest.fn().mockResolvedValue({
          id: "wo-1",
          code: "DWJHX-001",
          status: "approval_pending"
        }),
        findMany: jest.fn().mockResolvedValue([])
      }
    });
    const svc2 = new OutboundLoanService(createTxPrisma(txWithWriteOff), auth, audit);
    await expect(
      svc2.reverseBackfill("fd-1", "bf-1", {
        reason: "误录",
        confirmationPassword: "pwd",
        idempotencyKey: "rev-2"
      })
    ).rejects.toThrow("DWJHX-001");
  });

  it("enforces role boundaries on OutboundLoanWriteOffService.create and LoanBilateralOffsetService.create", async () => {
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    const accountantTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      ...roleMocks("acct-1", ["finance_accountant"])
    };
    const writeOffSvc = new OutboundLoanWriteOffService(createTxPrisma(accountantTx), auth, audit);
    await expect(
      writeOffSvc.create("acct-1", {
        outboundLoanId: "loan-1",
        originKind: "backfill_loan",
        amountYuan: "100",
        reason: "失联核销",
        idempotencyKey: "wo-idem-1"
      })
    ).rejects.toThrow(ForbiddenException);

    const bilateralSvc = new LoanBilateralOffsetService(createTxPrisma(accountantTx), auth, audit);
    await expect(
      bilateralSvc.create("acct-1", {
        counterpartyKey: "person:老王",
        amountYuan: "100",
        basisText: "双方对账确认",
        idempotencyKey: "bo-idem-1"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("projects pending_review and returned loan_bilateral_offset items into fundHistoricalReceiptWorkItems", async () => {
    const rowPending = {
      id: "bo-pending",
      code: "JKHD-20261215-001",
      status: "pending_review",
      revision: 1,
      counterpartyNameSnapshot: "包工头老张",
      amountYuan: new Prisma.Decimal("3000.0000"),
      offsetOn: "2026-12-15",
      createdByUserId: "cashier-1",
      createdAt: new Date("2026-12-15T01:00:00Z"),
      returnedAt: null,
      updatedAt: new Date("2026-12-15T01:00:00Z"),
      createdBy: { name: "出纳甲" }
    };
    const rowReturned = {
      id: "bo-returned",
      code: "JKHD-20261215-002",
      status: "returned",
      revision: 1,
      counterpartyNameSnapshot: "包工头老李",
      amountYuan: new Prisma.Decimal("1200.0000"),
      offsetOn: "2026-12-15",
      createdByUserId: "cashier-1",
      createdAt: new Date("2026-12-15T01:00:00Z"),
      returnedAt: new Date("2026-12-15T02:00:00Z"),
      updatedAt: new Date("2026-12-15T02:00:00Z"),
      createdBy: { name: "出纳甲" }
    };

    const fdTx = {
      ...roleMocks("fd-1", ["finance_director"]),
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([rowPending]) }
    };
    const fdItems = await fundHistoricalReceiptWorkItems(createTxPrisma(fdTx), "fd-1");
    expect(fdItems).toHaveLength(1);
    expect(fdItems[0]).toMatchObject({
      businessType: "loan_bilateral_offset",
      actionGroup: "review",
      targetPath: "/借款总台账/双向互抵/bo-pending"
    });

    const staffTx = {
      ...roleMocks("cashier-1", ["finance_staff"]),
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([rowReturned]) }
    };
    const staffItems = await fundHistoricalReceiptWorkItems(createTxPrisma(staffTx), "cashier-1");
    expect(staffItems).toHaveLength(1);
    expect(staffItems[0]).toMatchObject({
      businessType: "loan_bilateral_offset",
      actionGroup: "supplement",
      targetPath: "/借款总台账/双向互抵/bo-returned"
    });
  });

  it("reports inboundFormalOccupiedYuan as totalFormalReservedYuan in options() and preserves inboundBilateralSummary in confirm() and reverse()", async () => {
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) } as unknown as AuthService;
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    // 1) options(): paid 3000 + pending reserved 1000 out of 10000 principal => inboundFormalOccupiedYuan must be 1000.0000 (NOT 4000.0000)
    const optionsTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      ...roleMocks("fd-1", ["finance_director"]),
      outboundLoanDisbursement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "disb-1",
            code: "DWJFK-001",
            outboundLoanId: "loan-1",
            paidOn: "2026-12-01",
            createdAt: new Date("2026-12-01T00:00:00Z"),
            amountYuan: new Prisma.Decimal("8000.0000"),
            fundingChannel: "company",
            companyEntityId: "co-a",
            accountId: "acc-a",
            accountNameSnapshot: "甲公司",
            companyEntity: { id: "co-a", name: "甲公司" },
            outboundLoan: {
              id: "loan-1",
              code: "DWJ-001",
              counterpartyKey: "person:老王",
              borrowerKind: "person",
              borrowerNameSnapshot: "老王",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: "proj-1",
              projectNameSnapshot: "项目一",
              expectedRepayOn: "2026-12-31"
            }
          }
        ])
      },
      outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "adv-1",
            code: "DZ-001",
            projectId: "proj-1",
            receivedOn: "2026-11-01",
            createdAt: new Date("2026-11-01T00:00:00Z"),
            amountYuan: new Prisma.Decimal("10000.0000"),
            historicalRepaidYuan: new Prisma.Decimal("0.0000"),
            openingTreatment: "included_in_opening",
            contributorKind: "person",
            contributorKey: "person:老王",
            contributorId: null,
            contributorNameSnapshot: "老王",
            project: { id: "proj-1", name: "项目一" },
            account: { kind: "company", scopeKey: "company:co-a", company: { name: "甲公司" } }
          }
        ])
      },
      registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      principalRepaymentBackfillRecord: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "formal-paid-1",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "paid",
            requestedYuan: new Prisma.Decimal("3000.0000"),
            approvedYuan: new Prisma.Decimal("3000.0000"),
            paidYuan: new Prisma.Decimal("3000.0000")
          },
          {
            id: "formal-pending-1",
            sourceKind: "advance_receipt",
            sourceId: "adv-1",
            status: "pending",
            requestedYuan: new Prisma.Decimal("1000.0000"),
            approvedYuan: null,
            paidYuan: new Prisma.Decimal("0.0000")
          }
        ])
      },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-hist-1",
            code: "JKHD-20261201-001",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("500.0000"),
            offsetOn: "2026-12-01",
            reversedAt: null,
            createdAt: new Date("2026-12-01T00:00:00Z"),
            confirmedAt: new Date("2026-12-01T00:00:00Z")
          }
        ])
      }
    };
    const svcOptions = new LoanBilateralOffsetService(createTxPrisma(optionsTx), auth, audit);
    const opts = await svcOptions.options("fd-1");
    expect(opts.candidates).toHaveLength(1);
    expect(opts.candidates[0]).toMatchObject({
      counterpartyKey: "person:老王",
      inboundFormalOccupiedYuan: "1000.0000",
      inboundNetRemainingYuan: "6500.0000",
      inboundAvailableForOffsetYuan: "5500.0000",
      inboundConfirmedBilateralOffsetYuan: "500.0000"
    });

    // 2) confirm() and reverse() both return inboundBilateralSummary so UI never resets history to 0
    const pendingOffset = {
      id: "bo-2",
      code: "JKHD-20261215-002",
      status: "pending_review",
      revision: 1,
      counterpartyKey: "person:老王",
      counterpartyKind: "person",
      counterpartyId: null,
      counterpartyNameSnapshot: "老王",
      amountYuan: new Prisma.Decimal("1500.0000"),
      offsetOn: "2026-12-15",
      basisText: "对账单确认",
      note: null,
      evidenceFileId: null,
      evidenceFile: null,
      createdByUserId: "cashier-1",
      createdBy: { id: "cashier-1", name: "出纳甲" },
      confirmedAt: null,
      confirmedBy: null,
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      createdAt: new Date("2026-12-15T00:00:00Z"),
      updatedAt: new Date("2026-12-15T00:00:00Z")
    };
    const confirmTx = {
      ...optionsTx,
      $queryRaw: jest.fn().mockResolvedValue([]),
      loanBilateralOffsetRecord: {
        findUnique: jest.fn().mockResolvedValue({ id: "bo-2", counterpartyKey: "person:老王" }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(pendingOffset),
        update: jest.fn().mockResolvedValue({
          ...pendingOffset,
          status: "confirmed",
          confirmedAt: new Date("2026-12-15T01:00:00Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-hist-1",
            code: "JKHD-20261201-001",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("500.0000"),
            offsetOn: "2026-12-01",
            reversedAt: null,
            createdAt: new Date("2026-12-01T00:00:00Z"),
            confirmedAt: new Date("2026-12-01T00:00:00Z")
          },
          {
            id: "bo-2",
            code: "JKHD-20261215-002",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("1500.0000"),
            offsetOn: "2026-12-15",
            reversedAt: null,
            createdAt: new Date("2026-12-15T00:00:00Z"),
            confirmedAt: new Date("2026-12-15T01:00:00Z")
          }
        ])
      }
    };
    const svcConfirm = new LoanBilateralOffsetService(createTxPrisma(confirmTx), auth, audit);
    const confirmed = await svcConfirm.confirm("fd-1", "bo-2", {
      expectedRevision: 1,
      confirmationPassword: "pwd"
    });
    expect(confirmed.inboundBilateralSummary?.totalConfirmedYuan).toBe("2000.0000");

    const reverseTx = {
      ...confirmTx,
      loanBilateralOffsetRecord: {
        findUnique: jest.fn(async (args: { where?: { reversalIdempotencyKey?: string; id?: string } }) => {
          if (args.where?.reversalIdempotencyKey) return null;
          return { id: "bo-2", counterpartyKey: "person:老王" };
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          ...pendingOffset,
          status: "confirmed",
          confirmedAt: new Date("2026-12-15T01:00:00Z")
        }),
        update: jest.fn().mockResolvedValue({
          ...pendingOffset,
          status: "reversed",
          reversedAt: new Date("2026-12-16T01:00:00Z"),
          reversalReason: "录入错误"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bo-hist-1",
            code: "JKHD-20261201-001",
            status: "confirmed",
            revision: 1,
            counterpartyKey: "person:老王",
            counterpartyKind: "person",
            counterpartyId: null,
            counterpartyNameSnapshot: "老王",
            amountYuan: new Prisma.Decimal("500.0000"),
            offsetOn: "2026-12-01",
            reversedAt: null,
            createdAt: new Date("2026-12-01T00:00:00Z"),
            confirmedAt: new Date("2026-12-01T00:00:00Z")
          }
        ])
      }
    };
    const svcReverse = new LoanBilateralOffsetService(createTxPrisma(reverseTx), auth, audit);
    const reversed = await svcReverse.reverse("fd-1", "bo-2", {
      expectedRevision: 1,
      confirmationPassword: "pwd",
      reason: "录入错误",
      idempotencyKey: "rev-bo-2"
    });
    expect(reversed.inboundBilateralSummary?.totalConfirmedYuan).toBe("500.0000");
  });
});
