import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { OutboundLoanService } from "./outbound-loan.service";
import { OutboundLoanWriteOffService } from "./outbound-loan-write-off.service";

const D = (v: string) => new Prisma.Decimal(v);

describe("PR-2B Outbound Loan & Write-Off regression guards", () => {
  it("assertOutboundOriginReversible includes totalConfirmedRepaymentYuan to protect LoanBilateralOffset_cap_check", async () => {
    const disb1 = {
      id: "disb-1",
      code: "CJFK-1",
      outboundLoanId: "loan-1",
      status: "confirmed",
      reversedAt: null,
      openingTreatment: "included_in_opening",
      fundingChannel: "company",
      companyEntityId: "co-a",
      companyEntity: { name: "甲公司" },
      accountId: "acc-a",
      accountNameSnapshot: "甲公司",
      amountYuan: D("60.0000"),
      paidOn: "2026-10-01",
      createdAt: new Date("2026-10-01T00:00:00Z"),
      registrationId: null,
      registration: null,
      outboundLoan: {
        id: "loan-1",
        code: "DWCJ-1",
        entryMode: "approval",
        counterpartyKey: "person:张三",
        borrowerKind: "person",
        borrowerNameSnapshot: "张三",
        status: "disbursed",
        amountYuan: D("100.0000"),
        disbursedYuan: D("100.0000"),
        voidedRemainingYuan: D("0.0000"),
        closedShortAt: null
      },
      account: { id: "acc-a", kind: "company", companyEntityId: "co-a", publicCashCustody: null },
      allocations: []
    };
    const disb2 = { ...disb1, id: "disb-2", code: "CJFK-2", amountYuan: D("40.0000"), paidOn: "2026-10-02" };

    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      outboundLoanDisbursement: {
        findUnique: jest.fn().mockImplementation(async ({ where }) =>
          where.reversalIdempotencyKey ? null : disb1
        ),
        findUniqueOrThrow: jest.fn().mockResolvedValue(disb1),
        findMany: jest.fn().mockResolvedValue([
          {
            ...disb1,
            outboundLoan: {
              id: "loan-1",
              code: "DWCJ-1",
              entryMode: "approval",
              counterpartyKey: "person:张三",
              borrowerKind: "person",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              borrowerNameSnapshot: "张三",
              projectId: null,
              projectNameSnapshot: null,
              expectedRepayOn: null,
              createdAt: new Date("2026-10-01T00:00:00Z")
            }
          },
          {
            ...disb2,
            outboundLoan: {
              id: "loan-1",
              code: "DWCJ-1",
              entryMode: "approval",
              counterpartyKey: "person:张三",
              borrowerKind: "person",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              borrowerNameSnapshot: "张三",
              projectId: null,
              projectNameSnapshot: null,
              expectedRepayOn: null,
              createdAt: new Date("2026-10-01T00:00:00Z")
            }
          }
        ]),
        update: jest.fn()
      },
      outboundLoan: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "rep-1",
            code: "SH-1",
            counterpartyKey: "person:张三",
            status: "confirmed",
            reversedAt: null,
            amountYuan: D("50.0000"),
            receivedOn: "2026-10-10",
            createdAt: new Date("2026-10-10T00:00:00Z")
          }
        ])
      },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffsetSlice: { findFirst: jest.fn().mockResolvedValue(null) },
      loanBilateralOffsetRecord: {
        findMany: jest.fn().mockImplementation(async ({ where }) => {
          if (where?.status === "pending_review") return [];
          return [
            {
              id: "bo-1",
              code: "JKHD-1",
              counterpartyKey: "person:张三",
              status: "confirmed",
              reversedAt: null,
              amountYuan: D("40.0000"),
              offsetOn: "2026-10-15",
              createdAt: new Date("2026-10-15T00:00:00Z")
            }
          ];
        })
      },
      outboundLoanWriteOff: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "disb-1" }])
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new OutboundLoanService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn() } as never
    );

    // Collectible = 100; reversing 60 leaves 40 < confirmedRepaid(50) + bilateralOffset(40) = 90 -> MUST throw 409!
    await expect(
      service.reverseDisbursement("u-fd", "loan-1", "disb-1", {
        reason: "冲销测试",
        confirmationPassword: "ok",
        idempotencyKey: "idem-rev-cap-1"
      })
    ).rejects.toThrow(ConflictException);
    expect(tx.outboundLoanDisbursement.update).not.toHaveBeenCalled();
  });

  it("disburse(voidRemainingAfterPayment: true) enforces channel authority isolation", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-comp", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-comp" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-comp", key: "comprehensive_director" }]) },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-co",
          entryMode: "approval",
          counterpartyKey: "person:张三"
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "loan-co",
          code: "DWCJ-CO-1",
          entryMode: "approval",
          status: "approved_pending_disbursement",
          preferredFundingChannel: "company",
          amountYuan: D("1000.0000"),
          disbursedYuan: D("0.0000"),
          approvedAt: new Date("2026-12-01T00:00:00Z"),
          counterpartyKey: "person:张三",
          borrowerNameSnapshot: "张三",
          projectId: null,
          createdByUserId: "u-comp"
        })
      },
      outboundLoanDisbursement: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          company: null,
          publicCashCustody: { currentCustodianId: "u-comp" }
        })
      },
      publicCashCustody: {
        findUnique: jest.fn().mockResolvedValue({ currentCustodianId: "u-comp" }),
        findFirst: jest.fn().mockResolvedValue({ currentCustodianId: "u-comp" })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "loan-co" }])
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new OutboundLoanService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn() } as never
    );

    // comprehensive_director pays via public_cash on a preferredFundingChannel="company" loan and tries to short-close -> 403!
    await expect(
      service.disburse("u-comp", "loan-co", {
        scopeKey: "public_cash",
        openingTreatment: "included_in_opening",
        amountYuan: "200.0000",
        paidOn: "2026-12-10",
        paymentMethod: "现金支付",
        evidenceReference: "收据-1",
        voidRemainingAfterPayment: true,
        voidRemainingReason: "余款不再发放",
        confirmationPassword: "ok",
        idempotencyKey: "idem-disb-void-channel-1"
      })
    ).rejects.toThrow(ForbiddenException);
    expect(tx.outboundLoanDisbursement.create).not.toHaveBeenCalled();
  });

  it("OutboundLoanWriteOffService rejects stale expectedUpdatedAt, concurrent origin mutation, and stale approval round", async () => {
    const initialUpdatedAt = new Date("2026-12-10T08:00:00.000Z");
    const mutatedUpdatedAt = new Date("2026-12-10T08:05:00.000Z");
    const txConcurrent = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      outboundLoanWriteOff: {
        findUnique: jest.fn().mockResolvedValue({
          id: "wo-1",
          counterpartyKey: "person:张三",
          outboundLoanId: "loan-1",
          originKind: "backfill_loan",
          outboundLoanDisbursementId: null,
          updatedAt: initialUpdatedAt
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "wo-1",
          code: "HX-1",
          status: "draft",
          requestedByUserId: "u-fd",
          counterpartyKey: "person:李四",
          outboundLoanId: "loan-2", // concurrently mutated before FOR UPDATE!
          originKind: "backfill_loan",
          outboundLoanDisbursementId: null,
          amountYuan: D("100.0000"),
          reason: "旧原因",
          note: null,
          evidenceFileId: null,
          updatedAt: mutatedUpdatedAt
        }),
        update: jest.fn()
      },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-1",
          entryMode: "backfill",
          counterpartyKey: "person:张三"
        })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "wo-1" }])
    };

    const writeOffService = new OutboundLoanWriteOffService(
      { $transaction: jest.fn(async (fn: (client: typeof txConcurrent) => unknown) => fn(txConcurrent)) } as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn() } as never
    );

    await expect(
      writeOffService.updateDraft("u-fd", "wo-1", { reason: "修改说明" })
    ).rejects.toThrow(ConflictException);
    expect(txConcurrent.outboundLoanWriteOff.update).not.toHaveBeenCalled();

    // Test actApproval expectedApprovalUpdatedAt mismatch
    const txApproval = {
      outboundLoanWriteOff: {
        findUnique: jest.fn().mockResolvedValue({
          id: "wo-2",
          counterpartyKey: "person:张三",
          outboundLoanId: "loan-1",
          outboundLoanDisbursementId: null
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "wo-2",
          code: "HX-2",
          status: "approval_pending",
          counterpartyKey: "person:张三",
          outboundLoanId: "loan-1",
          outboundLoanDisbursementId: null,
          approvalInstanceId: "apr-wo-2",
          requestedByUserId: "u-staff",
          projectId: null
        })
      },
      approvalInstance: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "apr-wo-2",
          businessId: "wo-2",
          businessType: "outbound_loan_write_off",
          status: "in_progress",
          currentNodeIndex: 1,
          frozenNodes: [],
          updatedAt: new Date("2026-12-10T09:00:00.000Z")
        }),
        update: jest.fn()
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "wo-2" }])
    };

    const approvalWriteOffService = new OutboundLoanWriteOffService(
      { $transaction: jest.fn(async (fn: (client: typeof txApproval) => unknown) => fn(txApproval)) } as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn() } as never
    );

    await expect(
      approvalWriteOffService.actApproval("u-gm", "wo-2", {
        action: "approve",
        reason: "同意",
        expectedApprovalUpdatedAt: "2026-12-10T08:00:00.000Z"
      })
    ).rejects.toThrow(ConflictException);
    expect(txApproval.approvalInstance.update).not.toHaveBeenCalled();
  });
});
