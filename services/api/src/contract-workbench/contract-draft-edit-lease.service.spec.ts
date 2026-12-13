import {
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  CONTRACT_DRAFT_LEASE_TTL_MS,
  ContractDraftEditLeaseService
} from "./contract-draft-edit-lease.service";

describe("ContractDraftEditLeaseService", () => {
  let lease: Record<string, unknown> | null;
  let now: Date;
  let ownerUserId: string;
  let voidedAt: Date | null;
  let director: boolean;
  let versionChangeType = "original";
  let versionStatus = "draft";
  let hasHistoricalTakeoverRelation = false;
  let formalEvidence = false;

  const audit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
  const auth = { confirmPassword: jest.fn().mockResolvedValue({ ok: true }) };
  const tx = {
    $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes("FOR UPDATE OF cv")) {
        return [{
          id: "cv-1",
          contractId: "contract-1",
          status: versionStatus,
          changeType: versionChangeType,
          draftData: {},
          hasHistoricalTakeoverRelation
        }];
      }
      if (sql.includes('FROM "ContractFormalFile"')) {
        return [{
          hasSignedFormalFile: false,
          hasActiveSealTask: formalEvidence,
          hasArchiveFile: false,
          hasSettlement: false,
          hasPaymentRequest: false
        }];
      }
      return [{ id: "contract-1", contractId: "contract-1", ownerUserId, voidedAt }];
    }),
    contractVersion: {
      findUnique: jest.fn().mockImplementation(async () => ({
        id: "cv-1",
        contractId: "contract-1",
        status: versionStatus,
        changeType: versionChangeType
      }))
    },
    contract: {
      findUnique: jest.fn().mockImplementation(async () => ({
        id: "contract-1",
        ownerUserId,
        voidedAt
      }))
    },
    contractDraftEditLease: {
      findUnique: jest.fn().mockImplementation(async () => lease),
      upsert: jest.fn().mockImplementation(async ({ create, update }: {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        lease = lease ? { ...lease, ...update } : { ...create };
        return lease;
      }),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: {
        where: { tokenHash: string; expiresAt: { gt: Date } };
        data: Record<string, unknown>;
      }) => {
        if (
          !lease ||
          lease.tokenHash !== where.tokenHash ||
          (lease.expiresAt as Date).getTime() <= where.expiresAt.gt.getTime()
        ) {
          return { count: 0 };
        }
        lease = { ...lease, ...data };
        return { count: 1 };
      }),
      deleteMany: jest.fn().mockImplementation(async ({ where }: {
        where: { tokenHash: string };
      }) => {
        const matched = lease?.tokenHash === where.tokenHash;
        if (matched) lease = null;
        return { count: matched ? 1 : 0 };
      })
    },
    userPosition: {
      findMany: jest.fn().mockImplementation(async () =>
        director ? [{ positionId: "contract-director" }] : []
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue([
        { id: "contract-director", key: "contract_director" }
      ])
    },
    auditLog: {
      create: jest.fn()
    }
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
    )
  };

  function service() {
    return new ContractDraftEditLeaseService(
      prisma as never,
      auth as never,
      audit as never,
      () => new Date(now)
    );
  }

  function expectDraftBoundaryLockOrder() {
    const statements = tx.$queryRaw.mock.calls
      .slice(0, 3)
      .map(([sql]) => (sql?.strings as string[] | undefined)?.join(" ") ?? "");
    expect(statements[0]).toContain('FROM "Contract" c');
    expect(statements[0]).toContain("FOR UPDATE OF c");
    expect(statements[1]).toContain('FROM "ContractVersion" cv');
    expect(statements[1]).toContain("FOR UPDATE OF cv");
    expect(statements[2]).toContain('FROM "ContractFormalFile"');
  }

  beforeEach(() => {
    lease = null;
    now = new Date("2026-07-28T10:00:00.000Z");
    ownerUserId = "owner-1";
    voidedAt = null;
    director = false;
    versionChangeType = "original";
    versionStatus = "draft";
    hasHistoricalTakeoverRelation = false;
    formalEvidence = false;
    jest.clearAllMocks();
  });

  it("returns a raw token once but stores only its SHA-256 hash", async () => {
    const result = await service().acquire("cv-1", "owner-1");
    const storedHash = lease?.tokenHash as string;

    expect(result.token).toBeTruthy();
    expect(storedHash).toBe(
      createHash("sha256").update(result.token).digest("hex")
    );
    expect(JSON.stringify(lease)).not.toContain(result.token);
    expect((lease?.expiresAt as Date).getTime() - now.getTime()).toBe(
      CONTRACT_DRAFT_LEASE_TTL_MS
    );
  });

  it("heartbeats the same token without increasing leaseRevision", async () => {
    const acquired = await service().acquire("cv-1", "owner-1");
    const revision = lease?.leaseRevision;
    now = new Date("2026-07-28T10:00:30.000Z");

    await service().heartbeat("cv-1", acquired.token);

    expect(lease?.leaseRevision).toBe(revision);
    expect(lease?.heartbeatAt).toEqual(now);
  });

  it("renews a valid ordinary lease with at most six database operations", async () => {
    const acquired = await service().acquire("cv-1", "owner-1");
    jest.clearAllMocks();
    now = new Date("2026-07-28T10:00:30.000Z");

    const renewed = await service().heartbeat("cv-1", acquired.token);

    expect(renewed.leaseRevision).toBe(1);
    const operations = tx.$queryRaw.mock.calls.length +
      tx.contractVersion.findUnique.mock.calls.length + tx.contract.findUnique.mock.calls.length +
      tx.contractDraftEditLease.updateMany.mock.calls.length + tx.contractDraftEditLease.findUnique.mock.calls.length;
    expect(operations).toBeLessThanOrEqual(6);
  });

  it("rejects a heartbeat when the lease expires while waiting for the draft lock", async () => {
    const acquired = await service().acquire("cv-1", "owner-1");
    const originalLease = { ...lease };
    now = new Date("2026-07-28T10:01:59.999Z");
    const originalQuery = tx.$queryRaw.getMockImplementation()!;
    tx.$queryRaw.mockImplementationOnce(async (query) => {
      now = new Date("2026-07-28T10:02:00.000Z");
      return originalQuery(query);
    });

    await expect(service().heartbeat("cv-1", acquired.token)).rejects.toMatchObject({
      response: { code: "EDIT_LEASE_LOST" }
    });
    expect(lease).toEqual(originalLease);
  });

  it("rejects a heartbeat when the lease expires while waiting for the lease lock", async () => {
    const acquired = await service().acquire("cv-1", "owner-1");
    const originalLease = { ...lease };
    now = new Date("2026-07-28T10:01:59.999Z");
    const originalQuery = tx.$queryRaw.getMockImplementation()!;
    tx.$queryRaw.mockImplementation(async (query) => {
      if ((query.strings?.join(" ") ?? "").includes('FROM "ContractDraftEditLease"')) {
        now = new Date("2026-07-28T10:02:00.000Z");
      }
      return originalQuery(query);
    });
    try {
      await expect(service().heartbeat("cv-1", acquired.token)).rejects.toMatchObject({
        response: { code: "EDIT_LEASE_LOST" }
      });
      expect(lease).toEqual(originalLease);
    } finally {
      tx.$queryRaw.mockImplementation(originalQuery);
    }
  });

  it("does not acquire or continue a generic lease for a historical takeover", async () => {
    versionChangeType = "historical_takeover";
    await expect(
      service().acquire("cv-1", "owner-1")
    ).rejects.toThrow("历史接管工作台");

    versionChangeType = "original";
    const acquired = await service().acquire("cv-1", "owner-1");
    versionChangeType = "historical_takeover";
    await expect(
      service().heartbeat("cv-1", acquired.token)
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("blocks a relation-only takeover before creating a generic lease", async () => {
    hasHistoricalTakeoverRelation = true;

    await expect(
      service().acquire("cv-1", "owner-1")
    ).rejects.toMatchObject({
      response: {
        code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
        projectId: null,
        takeoverId: null
      }
    });
    expect(tx.contractDraftEditLease.upsert).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("blocks acquire, takeover and heartbeat once hard formal evidence exists", async () => {
    formalEvidence = true;
    await expect(
      service().acquire("cv-1", "owner-1")
    ).rejects.toThrow("正式业务事实");
    expectDraftBoundaryLockOrder();
    director = true;
    await expect(
      service().takeOver("cv-1", "director-1", {
        currentPassword: "current-password"
      })
    ).rejects.toThrow("正式业务事实");

    formalEvidence = false;
    director = false;
    const acquired = await service().acquire("cv-1", "owner-1");
    formalEvidence = true;
    await expect(
      service().heartbeat("cv-1", acquired.token)
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("does not issue an edit lease to a final-rejected retained application", async () => {
    versionStatus = "approval_rejected";

    await expect(
      service().acquire("cv-1", "owner-1")
    ).rejects.toThrow("已结束的合同申请仅可查看历史");
    expect(tx.contractDraftEditLease.upsert).not.toHaveBeenCalled();
  });

  it("does not let another user silently acquire the active owner lease", async () => {
    await service().acquire("cv-1", "owner-1");
    ownerUserId = "owner-1";

    await expect(service().acquire("cv-1", "other-1")).rejects.toBeInstanceOf(
      ForbiddenException
    );
  });

  it("rejects a heartbeat after the locked contract is voided", async () => {
    const acquired = await service().acquire("cv-1", "owner-1");
    voidedAt = new Date("2026-07-28T10:00:10.000Z");
    await expect(service().heartbeat("cv-1", acquired.token)).rejects.toMatchObject({
      response: { code: "EDIT_LEASE_LOST" }
    });
  });

  it("lets a contract director take over and invalidates the old token", async () => {
    const oldLease = await service().acquire("cv-1", "owner-1");
    director = true;

    const replacement = await service().takeOver("cv-1", "director-1", {
      currentPassword: "current-password"
    });

    expect(replacement.token).not.toBe(oldLease.token);
    await expect(
      service().heartbeat("cv-1", oldLease.token)
    ).rejects.toBeInstanceOf(ConflictException);
    expect(auth.confirmPassword).toHaveBeenCalledWith(
      "director-1",
      "current-password"
    );
  });

  it("lets the owner acquire again after natural expiry", async () => {
    const first = await service().acquire("cv-1", "owner-1");
    now = new Date("2026-07-28T10:02:01.000Z");

    const second = await service().acquire("cv-1", "owner-1");

    expect(second.token).not.toBe(first.token);
    expect(second.leaseRevision).toBe(2);
  });

  it("never writes the raw token or token hash into takeover audit metadata", async () => {
    await service().acquire("cv-1", "owner-1");
    director = true;
    const replacement = await service().takeOver("cv-1", "director-1", {
      currentPassword: "current-password"
    });

    const auditInput = audit.record.mock.calls.at(-1)?.[1];
    expect(JSON.stringify(auditInput)).not.toContain(replacement.token);
    expect(JSON.stringify(auditInput)).not.toContain(lease?.tokenHash);
  });

  it("rejects non-director or non-editable draft on takeOver before calling password verification", async () => {
    director = false;
    await expect(
      service().takeOver("cv-1", "staff-1", { currentPassword: "wrong" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    director = true;
    versionStatus = "effective";
    await expect(
      service().takeOver("cv-1", "director-1", { currentPassword: "wrong" })
    ).rejects.toThrow("合同版本当前不可按草稿办理");

    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
