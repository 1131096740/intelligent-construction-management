import { ConflictException, ForbiddenException } from "@nestjs/common";
import { OperatingTakeoverService } from "./operating-takeover.service";

function makeFixture(overrides: {
  status?: string;
  revision?: number;
  createdByUserId?: string;
  confirmations?: Array<{ id: string; profession: string; revision: number; confirmedByUserId: string; confirmedAt: Date; snapshot: unknown }>;
  activatedAt?: Date | null;
  activation?: { id: string } | null;
  roles?: string[];
} = {}) {
  const batch = {
    id: "batch-1",
    projectId: "project-1",
    batchNo: "OT-001",
    sourceFileId: null,
    sourceFileName: null,
    sceneKeys: ["owner_settlement"],
    status: overrides.status ?? "under_review",
    revision: overrides.revision ?? 1,
    importFingerprint: "a".repeat(64),
    totalRows: 1,
    readyRows: 1,
    blockedRows: 0,
    warningRows: 0,
    createdByUserId: overrides.createdByUserId ?? "creator-1",
    activatedAt: overrides.activatedAt ?? null,
    activatedByUserId: null,
    createdAt: new Date("2026-12-20T08:00:00.000Z"),
    updatedAt: new Date("2026-12-20T08:00:00.000Z"),
    rows: [
      {
        id: "row-1",
        batchId: "batch-1",
        rowNo: 1,
        sceneKey: "owner_settlement",
        definitionVersion: 1,
        businessRef: "REF-1",
        occurredAt: new Date("2026-08-01T00:00:00.000Z"),
        periodLabel: null,
        amountCents: 100_000n,
        valuesSnapshot: {},
        evidenceLevel: "A",
        reviewStatus: "pending",
        duplicateStatus: "none",
        duplicateNote: null,
        reviewConclusion: null,
        revision: 1,
        generatedFactId: null,
        issues: [],
        attachmentGroups: []
      }
    ],
    attachmentGroups: [],
    issues: [],
    confirmations: overrides.confirmations ?? [],
    activation: overrides.activation ?? null
  };

  const queryRaw = jest.fn().mockResolvedValue([{ id: "batch-1" }]);
  const batchUpdate = jest.fn().mockImplementation(async ({ data }) => {
    if (data.status) batch.status = data.status;
    if (data.revision?.increment) batch.revision += data.revision.increment;
    return batch;
  });
  const auditRecord = jest.fn().mockResolvedValue(undefined);

  const tx = {
    $queryRaw: queryRaw,
    operatingTakeoverBatch: {
      findFirst: jest.fn().mockImplementation(async () => ({ ...batch })),
      update: batchUpdate
    },
    operatingTakeoverConfirmation: {
      findUnique: jest.fn().mockResolvedValue(null)
    },
    operatingTakeoverActivation: {
      findUnique: jest.fn().mockResolvedValue(null)
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    operatingTakeoverBatch: tx.operatingTakeoverBatch,
    project: {
      findUnique: jest.fn().mockResolvedValue({
        id: "project-1",
        isActive: true,
        operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z"),
        contractingMode: "self_operated"
      })
    },
    user: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };

  const visibility = {
    effectiveRoleKeys: jest.fn().mockResolvedValue(overrides.roles ?? ["contract_director", "finance_director"])
  };

  const service = new OperatingTakeoverService(
    prisma as never,
    {} as never,
    visibility as never,
    {} as never,
    {} as never,
    { record: auditRecord } as never
  );

  return { service, tx, queryRaw, batchUpdate, auditRecord };
}

describe("OperatingTakeoverService.withdraw & submit", () => {
  it("withdraws under_review batch to draft with row lock and audit, then allows resubmission", async () => {
    const { service, queryRaw, batchUpdate, auditRecord } = makeFixture();

    const withdrawn = await service.withdraw("project-1", "batch-1", "creator-1", {
      expectedRevision: 1,
      reason: "需调整行金额"
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(batchUpdate).toHaveBeenCalledWith({
      where: { id: "batch-1" },
      data: { status: "draft", revision: { increment: 1 } }
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "operating_takeover.batch.withdraw",
        businessType: "operating_takeover_batch",
        businessId: "batch-1"
      })
    );
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.canWithdraw).toBe(false);
    expect(withdrawn.canResubmit).toBe(true);

    const resubmitted = await service.submit("project-1", "batch-1", "creator-1", {
      expectedRevision: 2
    });
    expect(resubmitted.status).toBe("under_review");
    expect(resubmitted.canWithdraw).toBe(true);
  });

  it("blocks professional confirmation and activation while batch is in draft (409)", async () => {
    const { service } = makeFixture({ status: "draft", revision: 2 });
    await expect(
      service.confirm("project-1", "batch-1", "finance-dir-1", {
        profession: "finance",
        expectedRevision: 2,
        idempotencyKey: "00000000-0000-4000-8000-000000000010"
      })
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.activate("project-1", "batch-1", "finance-dir-1", "00000000-0000-4000-8000-000000000011")
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects non-creator withdrawal with 403 Forbidden", async () => {
    const { service } = makeFixture({ createdByUserId: "creator-1" });
    await expect(service.withdraw("project-1", "batch-1", "other-director")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects withdrawal with 409 Conflict once any confirmation exists or batch is activated", async () => {
    const { service: s1 } = makeFixture({
      confirmations: [
        {
          id: "c-1",
          profession: "finance",
          revision: 1,
          confirmedByUserId: "fin-1",
          confirmedAt: new Date(),
          snapshot: {}
        }
      ]
    });
    await expect(s1.withdraw("project-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);

    const { service: s2 } = makeFixture({ status: "activated", activatedAt: new Date() });
    await expect(s2.withdraw("project-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);
  });
});
