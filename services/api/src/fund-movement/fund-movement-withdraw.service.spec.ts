import { ConflictException, ForbiddenException } from "@nestjs/common";
import { FundMovementService } from "./fund-movement.service";

function makeFixture(overrides: {
  status?: string;
  revision?: number;
  createdByUserId?: string;
  submittedByUserId?: string | null;
  lastWithdrawnByUserId?: string | null;
  lastWithdrawnAt?: Date | null;
  withdrawReason?: string | null;
  abandonedByUserId?: string | null;
  abandonedAt?: Date | null;
  abandonReason?: string | null;
  roles?: string[];
} = {}) {
  const movement = {
    id: "movement-1",
    kind: "temporary_project_fund_use",
    status: overrides.status ?? "submitted",
    revision: overrides.revision ?? 2,
    paymentExecutionId: null,
    sourceProjectId: "project-a",
    beneficiaryProjectId: "project-a",
    sourceCompanyEntityId: "company-a",
    beneficiaryCompanyEntityId: "company-b",
    paymentAmountCents: 100_000n,
    projectFundUsedCents: 100_000n,
    companyAdvanceCents: 0n,
    profitAuthorizationId: null,
    createdByUserId: overrides.createdByUserId ?? "creator-1",
    submittedByUserId: overrides.submittedByUserId !== undefined ? overrides.submittedByUserId : "submitter-1",
    confirmedByUserId: null,
    lastWithdrawnByUserId: overrides.lastWithdrawnByUserId ?? null,
    lastWithdrawnAt: overrides.lastWithdrawnAt ?? null,
    withdrawReason: overrides.withdrawReason ?? null,
    abandonedByUserId: overrides.abandonedByUserId ?? null,
    abandonedAt: overrides.abandonedAt ?? null,
    abandonReason: overrides.abandonReason ?? null,
    createdAt: new Date("2026-12-20T08:00:00.000Z"),
    submittedAt: overrides.status === "draft" || overrides.status === "abandoned" ? null : new Date("2026-12-20T09:00:00.000Z"),
    confirmedAt: null,
    legs: [],
    relationshipEntries: []
  };

  const queryRaw = jest.fn().mockResolvedValue([{ id: "movement-1" }]);
  const update = jest.fn().mockImplementation(async ({ data }: { data: { status?: string } }) => ({
    id: "movement-1",
    status: data.status ?? movement.status,
    revision: movement.revision + 1
  }));
  const receiptCreate = jest.fn().mockResolvedValue({ id: "receipt-1" });
  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const auditLogFindFirst = jest.fn().mockResolvedValue(null);
  const auditLogFindMany = jest.fn().mockResolvedValue([]);

  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "submitter-1", isActive: true }),
      findMany: jest.fn().mockResolvedValue([])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        (overrides.roles ?? ["finance_staff"]).map((_key, index) => ({
          positionId: `pos-${index + 1}`,
          projectId: null
        }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        (overrides.roles ?? ["finance_staff"]).map((key, index) => ({ id: `pos-${index + 1}`, key }))
      )
    },
    approvalDelegation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    fundMovementCommandReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: receiptCreate
    },
    fundMovement: {
      findUnique: jest.fn().mockResolvedValue(movement),
      findUniqueOrThrow: jest.fn().mockResolvedValue(movement),
      findMany: jest.fn().mockResolvedValue([movement]),
      update
    },
    project: { findMany: jest.fn().mockResolvedValue([]) },
    companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    contract: { findMany: jest.fn().mockResolvedValue([]) },
    operatingFact: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: {
      findFirst: auditLogFindFirst,
      findMany: auditLogFindMany
    }
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
  };
  const roleList = overrides.roles ?? ["finance_staff"];
  const roles = {
    resolveActiveRoleScopes: jest.fn().mockResolvedValue(roleList),
    resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(roleList)
  };

  const service = new FundMovementService(
    prisma as never,
    roles as never,
    { record: auditRecord } as never,
    {} as never
  );

  return {
    service,
    tx,
    queryRaw,
    update,
    receiptCreate,
    auditRecord,
    auditLogFindFirst,
    auditLogFindMany
  };
}

describe("FundMovementService explicit status machine (withdraw, abandon, submit, list, get)", () => {
  const originalSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
  beforeAll(() => {
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "test-fund-movement-secret";
  });
  afterAll(() => {
    if (originalSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = originalSecret;
  });

  it("withdraws via a single direct submitted -> draft UPDATE and persists withdraw columns without AuditLog reads", async () => {
    const { service, queryRaw, update, receiptCreate, auditRecord, auditLogFindFirst, auditLogFindMany } = makeFixture();

    const result = await service.withdraw("submitter-1", {
      movementId: "movement-1",
      expectedRevision: 2,
      reason: "需调整调拨金额"
    });

    expect(queryRaw).toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "movement-1" },
      data: {
        status: "draft",
        revision: { increment: 1 },
        submittedByUserId: null,
        submittedAt: null,
        lastWithdrawnByUserId: "submitter-1",
        lastWithdrawnAt: expect.any(Date),
        withdrawReason: "需调整调拨金额"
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
    expect(auditLogFindFirst).not.toHaveBeenCalled();
    expect(auditLogFindMany).not.toHaveBeenCalled();
    expect(result).toEqual({ movementId: "movement-1", status: "draft", revision: 3 });
  });

  it("rejects non-submitter withdraw with 403 Forbidden", async () => {
    const { service, update } = makeFixture({ submittedByUserId: "submitter-1" });
    await expect(
      service.withdraw("other-finance", { movementId: "movement-1", expectedRevision: 2 })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects withdrawing confirmed or abandoned movements with 409 Conflict", async () => {
    const confirmed = makeFixture({ status: "confirmed" });
    await expect(
      confirmed.service.withdraw("submitter-1", { movementId: "movement-1", expectedRevision: 2 })
    ).rejects.toBeInstanceOf(ConflictException);
    expect(confirmed.update).not.toHaveBeenCalled();

    const abandoned = makeFixture({
      status: "abandoned",
      abandonedByUserId: "creator-1",
      abandonedAt: new Date("2026-12-20T10:00:00.000Z")
    });
    await expect(
      abandoned.service.withdraw("submitter-1", { movementId: "movement-1", expectedRevision: 2 })
    ).rejects.toThrow("该资金移动草稿已放弃，不可撤回");
    expect(abandoned.update).not.toHaveBeenCalled();
  });

  it("persists status='abandoned' directly on FundMovement, authorizes via lastWithdrawnByUserId without AuditLog reads, and blocks non-owner", async () => {
    const { service, update, auditRecord, auditLogFindFirst, auditLogFindMany } = makeFixture({
      status: "draft",
      revision: 3,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      lastWithdrawnByUserId: "submitter-1",
      lastWithdrawnAt: new Date("2026-12-20T09:30:00.000Z"),
      withdrawReason: "原提交有误"
    });

    const abandoned = await service.abandon("submitter-1", {
      movementId: "movement-1",
      expectedRevision: 3,
      reason: "取消该调拨"
    });
    expect(abandoned).toEqual({ movementId: "movement-1", status: "abandoned", revision: 4 });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "movement-1" },
      data: {
        status: "abandoned",
        revision: { increment: 1 },
        abandonedByUserId: "submitter-1",
        abandonedAt: expect.any(Date),
        abandonReason: "取消该调拨"
      },
      select: { id: true, status: true, revision: true }
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "fund_movement.abandon",
        businessId: "movement-1"
      })
    );
    expect(auditLogFindFirst).not.toHaveBeenCalled();
    expect(auditLogFindMany).not.toHaveBeenCalled();

    const stranger = makeFixture({
      status: "draft",
      revision: 3,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      lastWithdrawnByUserId: "submitter-1"
    });
    await expect(
      stranger.service.abandon("stranger-1", { movementId: "movement-1", expectedRevision: 3 })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(stranger.update).not.toHaveBeenCalled();
    expect(stranger.auditLogFindFirst).not.toHaveBeenCalled();
  });

  it("blocks re-abandoning, submitting, or confirming an abandoned movement even when AuditLog is completely empty", async () => {
    const abandonedBase = {
      status: "abandoned",
      revision: 4,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      abandonedByUserId: "creator-1",
      abandonedAt: new Date("2026-12-20T10:00:00.000Z"),
      abandonReason: "取消"
    };

    const reAbandon = makeFixture(abandonedBase);
    await expect(
      reAbandon.service.abandon("creator-1", { movementId: "movement-1", expectedRevision: 4 })
    ).rejects.toThrow("该资金移动草稿已放弃，请勿重复操作");
    expect(reAbandon.update).not.toHaveBeenCalled();
    expect(reAbandon.auditLogFindFirst).not.toHaveBeenCalled();

    const submitAbandoned = makeFixture(abandonedBase);
    await expect(
      submitAbandoned.service.submit("submitter-2", {
        movementId: "movement-1",
        expectedRevision: 4,
        idempotencyKey: "11111111-1111-4111-8111-111111111111"
      })
    ).rejects.toThrow("该资金移动草稿已放弃，不可重新提交");
    expect(submitAbandoned.update).not.toHaveBeenCalled();
    expect(submitAbandoned.auditLogFindFirst).not.toHaveBeenCalled();

    const confirmAbandoned = makeFixture({ ...abandonedBase, roles: ["finance_director"] });
    await expect(
      confirmAbandoned.service.confirm("director-1", {
        movementId: "movement-1",
        expectedRevision: 4,
        idempotencyKey: "22222222-2222-4222-8222-222222222222"
      })
    ).rejects.toThrow("该资金移动草稿已放弃，不可确认");
    expect(confirmAbandoned.update).not.toHaveBeenCalled();
  });

  it("derives list() and get() abandoned/withdrawn state solely from persisted columns when AuditLog is empty", async () => {
    const abandonedAt = new Date("2026-12-20T10:00:00.000Z");
    const lastWithdrawnAt = new Date("2026-12-20T09:30:00.000Z");
    const abandonedFix = makeFixture({
      status: "abandoned",
      revision: 4,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      lastWithdrawnByUserId: "submitter-1",
      lastWithdrawnAt,
      withdrawReason: "先撤回修改",
      abandonedByUserId: "submitter-1",
      abandonedAt,
      abandonReason: "不再办理"
    });

    const listRows = await abandonedFix.service.list("submitter-1");
    expect(listRows).toHaveLength(1);
    expect(listRows[0]).toMatchObject({
      id: "movement-1",
      status: "abandoned",
      isAbandoned: true,
      withdrawReason: "先撤回修改",
      abandonReason: "不再办理",
      lastWithdrawnAt: lastWithdrawnAt.toISOString(),
      abandonedAt: abandonedAt.toISOString(),
      canWithdraw: false,
      canResubmit: false,
      canAbandon: false
    });

    const detail = await abandonedFix.service.get("submitter-1", "movement-1");
    expect(detail).toMatchObject({
      id: "movement-1",
      status: "abandoned",
      isAbandoned: true,
      withdrawReason: "先撤回修改",
      abandonReason: "不再办理",
      lastWithdrawnAt: lastWithdrawnAt.toISOString(),
      abandonedAt: abandonedAt.toISOString(),
      canWithdraw: false,
      canResubmit: false,
      canAbandon: false
    });
    expect(abandonedFix.auditLogFindMany).not.toHaveBeenCalled();
    expect(abandonedFix.auditLogFindFirst).not.toHaveBeenCalled();

    const withdrawnDraftFix = makeFixture({
      status: "draft",
      revision: 3,
      createdByUserId: "creator-1",
      submittedByUserId: null,
      lastWithdrawnByUserId: "submitter-1",
      lastWithdrawnAt,
      withdrawReason: "金额需复核"
    });
    const draftList = await withdrawnDraftFix.service.list("submitter-1");
    expect(draftList[0]).toMatchObject({
      status: "draft",
      isAbandoned: false,
      withdrawReason: "金额需复核",
      canAbandon: true,
      canResubmit: true
    });
    expect(withdrawnDraftFix.auditLogFindMany).not.toHaveBeenCalled();
  });
});
