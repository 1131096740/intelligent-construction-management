import { ConflictException, ForbiddenException } from "@nestjs/common";
import { FundMovementService } from "./fund-movement.service";

function makeFixture(overrides: {
  status?: string;
  revision?: number;
  createdByUserId?: string;
  submittedByUserId?: string | null;
  abandonedAudit?: boolean;
  lastWithdrawActorId?: string | null;
} = {}) {
  const movement = {
    id: "movement-1",
    kind: "temporary_project_fund_use",
    status: overrides.status ?? "submitted",
    revision: overrides.revision ?? 2,
    paymentExecutionId: null,
    sourceProjectId: "project-a",
    beneficiaryProjectId: "project-b",
    sourceCompanyEntityId: "company-a",
    beneficiaryCompanyEntityId: "company-b",
    paymentAmountCents: 100_000n,
    projectFundUsedCents: 100_000n,
    companyAdvanceCents: 0n,
    profitAuthorizationId: null,
    createdByUserId: overrides.createdByUserId ?? "creator-1",
    submittedByUserId: overrides.submittedByUserId !== undefined ? overrides.submittedByUserId : "submitter-1",
    confirmedByUserId: null,
    createdAt: new Date("2026-12-20T08:00:00.000Z"),
    submittedAt: new Date("2026-12-20T09:00:00.000Z"),
    confirmedAt: null
  };

  const queryRaw = jest.fn().mockResolvedValue([{ id: "movement-1" }]);
  const update = jest.fn()
    .mockResolvedValueOnce({ ...movement, status: "review_returned" })
    .mockResolvedValueOnce({ id: "movement-1", status: "draft", revision: movement.revision + 1 });
  const receiptCreate = jest.fn().mockResolvedValue({ id: "receipt-1" });
  const auditRecord = jest.fn().mockResolvedValue(undefined);

  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "submitter-1", isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_staff" }])
    },
    fundMovementCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: receiptCreate
    },
    fundMovement: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(movement),
      update
    },
    auditLog: {
      findFirst: jest.fn().mockImplementation(async ({ where }) => {
        if (where.action === "fund_movement.abandon") {
          return overrides.abandonedAudit ? { id: "audit-abandon-1" } : null;
        }
        if (where.action === "fund_movement.withdraw") {
          return overrides.lastWithdrawActorId ? { actorUserId: overrides.lastWithdrawActorId } : null;
        }
        return null;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };
  const roles = {
    resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_staff"]),
    resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_staff"])
  };

  const service = new FundMovementService(
    prisma as never,
    roles as never,
    { record: auditRecord } as never,
    {} as never
  );

  return { service, tx, queryRaw, update, receiptCreate, auditRecord };
}

describe("FundMovementService.withdraw & abandon", () => {
  const originalSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  beforeAll(() => {
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "test-fund-movement-secret";
  });
  afterAll(() => {
    if (originalSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = originalSecret;
  });
  it("transitions submitted -> review_returned -> draft atomically with row lock and audit log", async () => {
    const { service, queryRaw, update, receiptCreate, auditRecord } = makeFixture();

    const result = await service.withdraw("submitter-1", {
      movementId: "movement-1",
      expectedRevision: 2,
      reason: "需调整调拨金额"
    });

    expect(queryRaw).toHaveBeenCalled();
    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: "movement-1" },
      data: { status: "review_returned" }
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: "movement-1" },
      data: {
        status: "draft",
        revision: { increment: 1 },
        submittedByUserId: null,
        submittedAt: null
      },
      select: { id: true, status: true, revision: true }
    });
    expect(receiptCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "return", movementId: "movement-1" })
      })
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "submitter-1",
        action: "fund_movement.withdraw",
        businessType: "fund_movement",
        businessId: "movement-1"
      })
    );
    expect(result).toEqual({ movementId: "movement-1", status: "draft", revision: 3 });
  });

  it("rejects non-submitter with 403 Forbidden", async () => {
    const { service } = makeFixture({ submittedByUserId: "submitter-1" });
    await expect(
      service.withdraw("other-finance", { movementId: "movement-1", expectedRevision: 2 })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects confirmed fund movement with 409 Conflict", async () => {
    const { service } = makeFixture({ status: "confirmed" });
    await expect(
      service.withdraw("submitter-1", { movementId: "movement-1", expectedRevision: 2 })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("allows withdrawer to abandon draft and blocks non-owner", async () => {
    const { service, tx, auditRecord } = makeFixture({
      status: "draft",
      revision: 3,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      lastWithdrawActorId: "submitter-1"
    });
    tx.fundMovement.update.mockReset().mockResolvedValue({ id: "movement-1", status: "draft", revision: 4 });

    const abandoned = await service.abandon("submitter-1", {
      movementId: "movement-1",
      expectedRevision: 3,
      reason: "取消该调拨"
    });
    expect(abandoned).toEqual({ movementId: "movement-1", status: "abandoned", revision: 4 });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "fund_movement.abandon",
        businessId: "movement-1"
      })
    );

    const { service: svc2 } = makeFixture({
      status: "draft",
      revision: 3,
      createdByUserId: "creator-1",
      lastWithdrawActorId: "submitter-1"
    });
    await expect(
      svc2.abandon("stranger-1", { movementId: "movement-1", expectedRevision: 3 })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
