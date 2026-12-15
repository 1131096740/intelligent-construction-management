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
});
