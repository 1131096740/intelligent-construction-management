import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import type { AuthService } from "../auth/auth.service";
import type { AuditService } from "../audit/audit.service";
import { OutboundLoanService } from "./outbound-loan.service";

function createReadOnlyPrismaMock(tx: Record<string, unknown>): PrismaService {
  return {
    $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
  } as unknown as PrismaService;
}

function createProjectManagerAuthMocks(projectId: string) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "pm-user-1", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-pm", key: "project_manager" }])
    },
    userPosition: {
      findMany: jest.fn(async (args: { where?: { projectId?: unknown } }) => {
        if (args?.where?.projectId === null) {
          return [{ position: { key: "project_manager" } }];
        }
        return [{ projectId }];
      })
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalDelegation: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
}

describe("OutboundLoanService visibility & D11 privacy guards", () => {
  const dummyAuth = {} as AuthService;
  const dummyAudit = {} as AuditService;

  it("intersects visibilityWhere with ?keyword and ?entryMode=backfill via AND for project_manager", async () => {
    const findManyLoans = jest.fn().mockResolvedValue([]);
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      ...createProjectManagerAuthMocks("proj-a"),
      outboundLoan: {
        findMany: findManyLoans
      },
      outboundLoanRepayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      bankFeeRegistration: {
        findMany: jest.fn().mockResolvedValue([])
      },
      principalContribution: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const service = new OutboundLoanService(
      createReadOnlyPrismaMock(tx),
      dummyAuth,
      dummyAudit
    );

    const result = await service.list("pm-user-1", {
      keyword: "敏感借款人",
      entryMode: "backfill"
    });

    expect(result.items).toEqual([]);
    expect(findManyLoans).toHaveBeenCalledTimes(1);
    const callArg = findManyLoans.mock.calls[0][0] as { where: Prisma.OutboundLoanWhereInput };
    expect(callArg.where).toHaveProperty("AND");
    const andClauses = callArg.where.AND as Prisma.OutboundLoanWhereInput[];
    expect(andClauses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entryMode: "approval",
          OR: expect.arrayContaining([
            { createdByUserId: "pm-user-1" },
            { projectId: { in: ["proj-a"] } }
          ])
        }),
        { entryMode: "backfill" },
        expect.objectContaining({
          OR: expect.arrayContaining([
            { borrowerNameSnapshot: { contains: "敏感借款人", mode: "insensitive" } }
          ])
        })
      ])
    );
    // Must not load global rolling ledger data for non-global roles
    expect(tx.outboundLoanRepayment.findMany).not.toHaveBeenCalled();
  });

  it("returns existingBorrowers=[] without querying company counterparty history for project_manager", async () => {
    const principalContributionFindMany = jest.fn().mockResolvedValue([]);
    const outboundLoanFindMany = jest.fn().mockResolvedValue([]);
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      ...createProjectManagerAuthMocks("proj-a"),
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-a", name: "项目A", code: "P-A" }])
      },
      businessParty: {
        findMany: jest.fn().mockResolvedValue([])
      },
      principalContribution: {
        findMany: principalContributionFindMany
      },
      outboundLoan: {
        findMany: outboundLoanFindMany
      }
    };

    const service = new OutboundLoanService(
      createReadOnlyPrismaMock(tx),
      dummyAuth,
      dummyAudit
    );

    const options = await service.options("pm-user-1");

    expect(options.existingBorrowers).toEqual([]);
    expect(options.canApplyApproval).toBe(true);
    expect(options.canApplyCompanyLevel).toBe(false);
    expect(principalContributionFindMany).not.toHaveBeenCalled();
    expect(outboundLoanFindMany).not.toHaveBeenCalled();
  });

  it("returns borrowerRollingSummary=null in detail() for project_manager without loading global ledger", async () => {
    const loanRow = {
      id: "loan-1",
      code: "OL-20261215-001",
      entryMode: "approval",
      status: "approved_pending_disbursement",
      revision: 1,
      counterpartyKey: "person:包工头老张",
      borrowerKind: "person",
      borrowerNameSnapshot: "包工头老张",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: "proj-a",
      projectNameSnapshot: "项目A",
      amountYuan: new Prisma.Decimal("10000.0000"),
      disbursedYuan: new Prisma.Decimal("0.0000"),
      expectedRepayOn: "2026-12-31",
      preferredFundingChannel: "company",
      reason: "项目周转",
      interestNote: null,
      note: null,
      evidenceFileId: null,
      evidenceFile: null,
      approvalInstanceId: "appr-1",
      approvalInstance: null,
      approvedAt: new Date("2026-12-15T00:00:00Z"),
      rejectedAt: null,
      withdrawnAt: null,
      disbursedOn: null,
      fundingChannel: null,
      openingTreatment: null,
      anchorAsOfDate: null,
      accountId: null,
      scopeKey: null,
      accountNameSnapshot: null,
      companyEntityId: null,
      externalChannelLabel: null,
      evidenceReference: null,
      registrationId: null,
      registration: null,
      reversalRegistrationId: null,
      createdByUserId: "pm-user-1",
      createdBy: { id: "pm-user-1", name: "项目经理A" },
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
      updatedAt: new Date("2026-12-15T00:00:00Z"),
      backfillAllocations: [],
      disbursements: []
    };

    const outboundLoanFindMany = jest.fn().mockResolvedValue([]);
    const repaymentFindMany = jest.fn().mockResolvedValue([]);
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      ...createProjectManagerAuthMocks("proj-a"),
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue(loanRow),
        findMany: outboundLoanFindMany
      },
      outboundLoanRepayment: {
        findMany: repaymentFindMany
      },
      bankFeeRegistration: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const service = new OutboundLoanService(
      createReadOnlyPrismaMock(tx),
      dummyAuth,
      dummyAudit
    );

    const detail = await service.detail("pm-user-1", "loan-1");

    expect(detail.id).toBe("loan-1");
    expect(detail.borrowerRollingSummary).toBeNull();
    expect(outboundLoanFindMany).not.toHaveBeenCalled();
    expect(repaymentFindMany).not.toHaveBeenCalled();
  });

  it("attachEvidenceFile rejects inactive creators and unauthorized callers before locking and preserves disbursement reversal capability", async () => {
    const audit = { record: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    // 1) Deactivated original creator is rejected before acquiring locks
    const inactiveQueryRaw = jest.fn();
    const inactiveTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      $queryRaw: inactiveQueryRaw,
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "creator-1", isActive: false })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-1",
          entryMode: "approval",
          counterpartyKey: "person:老张",
          createdByUserId: "creator-1"
        })
      }
    };
    const svcInactive = new OutboundLoanService(createReadOnlyPrismaMock(inactiveTx), dummyAuth, audit);
    await expect(
      svcInactive.attachEvidenceFile("creator-1", "loan-1", { evidenceFileId: "file-1" })
    ).rejects.toThrow("仅原申请人、综合部主管或财务人员可补传对外出借协议附件");
    expect(inactiveQueryRaw).not.toHaveBeenCalled();

    // 2) Unauthorized actor on backfill loan gets 403 Forbidden (not 409 entryMode leak) before locking
    const unauthQueryRaw = jest.fn();
    const unauthTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      $queryRaw: unauthQueryRaw,
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "outsider-1", isActive: true })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ position: { key: "employee" } }]) },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-bf-1",
          entryMode: "backfill",
          counterpartyKey: "person:老张",
          createdByUserId: "creator-1"
        })
      }
    };
    const svcUnauth = new OutboundLoanService(createReadOnlyPrismaMock(unauthTx), dummyAuth, audit);
    await expect(
      svcUnauth.attachEvidenceFile("outsider-1", "loan-bf-1", { evidenceFileId: "file-1" })
    ).rejects.toThrow("仅原申请人、综合部主管或财务人员可补传对外出借协议附件");
    expect(unauthQueryRaw).not.toHaveBeenCalled();

    // 3) Valid finance_director attaches evidence after disbursement: loadAccountReversalContexts keeps canReverse=true & currentAccountRegistrationId populated
    const loanRow = {
      id: "loan-disb-1",
      code: "OL-20261215-009",
      entryMode: "approval",
      status: "disbursed",
      revision: 1,
      counterpartyKey: "person:老张",
      borrowerKind: "person",
      borrowerNameSnapshot: "老张",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: "proj-a",
      projectNameSnapshot: "项目A",
      amountYuan: new Prisma.Decimal("10000.0000"),
      disbursedYuan: new Prisma.Decimal("10000.0000"),
      expectedRepayOn: "2026-12-31",
      preferredFundingChannel: "company",
      reason: "项目周转",
      interestNote: null,
      note: null,
      evidenceFileId: null,
      evidenceFile: null,
      approvalInstanceId: "appr-1",
      approvalInstance: null,
      approvedAt: new Date("2026-12-15T00:00:00Z"),
      rejectedAt: null,
      withdrawnAt: null,
      disbursedOn: "2026-12-15",
      fundingChannel: null,
      openingTreatment: null,
      anchorAsOfDate: null,
      accountId: null,
      scopeKey: null,
      accountNameSnapshot: null,
      companyEntityId: null,
      externalChannelLabel: null,
      evidenceReference: null,
      registrationId: null,
      registration: null,
      reversalRegistrationId: null,
      createdByUserId: "creator-1",
      createdBy: { id: "creator-1", name: "申请人" },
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
      updatedAt: new Date("2026-12-15T00:00:00Z"),
      backfillAllocations: [],
      disbursements: [
        {
          id: "disb-1",
          code: "DWJFK-001",
          status: "confirmed",
          fundingChannel: "company",
          openingTreatment: "included_in_opening",
          anchorAsOfDate: "2026-12-01",
          accountId: "acc-co-1",
          scopeKey: "company:co-1",
          accountNameSnapshot: "甲公司对公户",
          companyEntityId: "co-1",
          amountYuan: new Prisma.Decimal("10000.0000"),
          paidOn: "2026-12-15",
          paymentMethod: "bank_transfer",
          directorProxyReason: null,
          evidenceReference: null,
          voucherFileId: null,
          voucherFile: null,
          voucherUploadedAt: null,
          note: null,
          registrationId: null,
          registration: null,
          reversalRegistrationId: null,
          executedBy: { id: "fd-1", name: "财务主管" },
          executedAt: new Date("2026-12-15T01:00:00Z"),
          reversedAt: null,
          reversedBy: null,
          reversalReason: null,
          sourceAllocations: []
        }
      ]
    };
    const validTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "fd-1", isActive: true })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
      },
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ positionId: "pos-fd", position: { key: "finance_director" } }])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-agree-1",
          uploadedByUserId: "fd-1",
          storageStatus: "active"
        })
      },
      outboundLoan: {
        findUnique: jest.fn().mockResolvedValue({
          id: "loan-disb-1",
          entryMode: "approval",
          counterpartyKey: "person:老张",
          createdByUserId: "creator-1"
        }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValueOnce(loanRow)
          .mockResolvedValueOnce({
            ...loanRow,
            evidenceFileId: "file-agree-1",
            evidenceFile: {
              id: "file-agree-1",
              originalName: "借款协议.pdf",
              mimeType: "application/pdf",
              sizeBytes: 1024n
            }
          }),
        update: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      outboundLoanDisbursement: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      outboundLoanRepayment: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionOutboundLoanOffset: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      outboundLoanWriteOff: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      loanBilateralOffsetRecord: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          { id: "acc-co-1", kind: "company", publicCashCustody: null }
        ])
      },
      registeredFundPaymentAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      registeredFundTransferLine: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn(async (args: { where?: { status?: string; kind?: string } }) => {
          if (args.where?.status === "pending_review") return null;
          if (args.where?.kind === "correction") return null;
          return {
            id: "reg-confirmed-1",
            version: 3,
            asOfDate: "2026-12-01",
            balanceYuan: new Prisma.Decimal("50000.0000"),
            sources: []
          };
        }),
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _max: { version: null } })
      },
      bankFeeRegistration: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const svcValid = new OutboundLoanService(createReadOnlyPrismaMock(validTx), dummyAuth, audit);
    const updated = await svcValid.attachEvidenceFile("fd-1", "loan-disb-1", {
      evidenceFileId: "file-agree-1"
    });
    expect(updated.disbursements).toHaveLength(1);
    expect(updated.disbursements[0]).toMatchObject({
      id: "disb-1",
      canReverse: true,
      currentAccountRegistrationId: "reg-confirmed-1"
    });
  });
});
