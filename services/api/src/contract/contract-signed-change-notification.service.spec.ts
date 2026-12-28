import type { AuditLog } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import type { PrismaService } from "../database/prisma.service";
import {
  CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND,
  ContractSignedChangeNotificationService
} from "./contract-signed-change-notification.service";

function createInMemoryAuditStore() {
  const rows: AuditLog[] = [];
  const createMany = jest.fn(
    async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
      let count = 0;
      for (const item of data) {
        if (skipDuplicates && rows.some((row) => row.id === item.id)) continue;
        rows.push({
          id: String(item.id),
          actorUserId: (item.actorUserId as string | null) ?? null,
          action: String(item.action),
          businessType: String(item.businessType),
          businessId: (item.businessId as string | null) ?? null,
          metadata: (item.metadata as AuditLog["metadata"]) ?? null,
          ipAddress: null,
          userAgent: null,
          createdAt: new Date()
        });
        count += 1;
      }
      return { count };
    }
  );
  const findFirst = jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
    rows.find((row) => where.id.in.includes(row.id)) ?? null
  );
  const pendingQueued = () =>
    rows.filter(
      (queued) =>
        queued.businessType === CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND &&
        queued.action === "queued" &&
        !rows.some(
          (outcome) =>
            outcome.businessType === CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND &&
            (outcome.metadata as Record<string, unknown> | null)?.intentId === queued.id
        )
    );
  return { rows, createMany, findFirst, pendingQueued };
}

describe("ContractSignedChangeNotificationService", () => {
  const prevDigest = process.env.APPROVAL_SMS_DIGEST_ENABLED;

  beforeEach(() => {
    process.env.APPROVAL_SMS_DIGEST_ENABLED = "false";
  });

  afterAll(() => {
    if (prevDigest === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
    else process.env.APPROVAL_SMS_DIGEST_ENABLED = prevDigest;
  });

  function buildFixture(options?: {
    changeStatus?: string;
    directorIds?: string[];
    superAdminIds?: string[];
    activeUsers?: Record<string, { isActive: boolean; phone: string }>;
  }) {
    const store = createInMemoryAuditStore();
    const changeStatus = options?.changeStatus ?? "pending_review";
    const directorIds = options?.directorIds ?? ["dir-1", "dir-inactive", "dir-admin"];
    const superAdminIds = new Set(options?.superAdminIds ?? ["dir-admin"]);
    const users: Record<string, { isActive: boolean; phone: string }> = options?.activeUsers ?? {
      "dir-1": { isActive: true, phone: "13800000001" },
      "dir-inactive": { isActive: false, phone: "13800000002" },
      "dir-admin": { isActive: true, phone: "13800000003" },
      "staff-1": { isActive: true, phone: "13800000099" }
    };

    const tx = {
      auditLog: {
        createMany: store.createMany,
        findFirst: store.findFirst
      },
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
          if (where.key === "contract_director") return { id: "pos-director", key: "contract_director" };
          if (where.key === "super_admin") return { id: "pos-super-admin", key: "super_admin" };
          return null;
        }),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
          const all = [
            { id: "pos-director", key: "contract_director" },
            { id: "pos-super-admin", key: "super_admin" }
          ];
          const ids = where?.id?.in;
          return ids ? all.filter((item) => ids.includes(item.id)) : all;
        })
      },
      userPosition: {
        findMany: jest.fn(
          async ({
            where
          }: {
            where: { positionId?: string; userId?: string | { in: string[] }; projectId?: null };
          }) => {
            if (where.positionId === "pos-director") {
              return directorIds.map((userId) => ({ userId, positionId: "pos-director" }));
            }
            if (where.positionId === "pos-super-admin") {
              const candidates =
                typeof where.userId === "object" && "in" in where.userId
                  ? where.userId.in
                  : [...superAdminIds];
              return candidates
                .filter((id) => superAdminIds.has(id))
                .map((userId) => ({ userId, positionId: "pos-super-admin" }));
            }
            if (typeof where.userId === "string") {
              const out: Array<{ positionId: string }> = [];
              if (directorIds.includes(where.userId)) out.push({ positionId: "pos-director" });
              if (superAdminIds.has(where.userId)) out.push({ positionId: "pos-super-admin" });
              return out;
            }
            return [];
          }
        ),
        findFirst: jest.fn(
          async ({ where }: { where: { userId: string; positionId: string; projectId: null } }) => {
            if (where.positionId === "pos-director" && directorIds.includes(where.userId)) {
              return { id: `grant-${where.userId}` };
            }
            return null;
          }
        )
      },
      projectMember: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      user: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] }; isActive?: boolean } }) =>
          where.id.in
            .filter((id) => Boolean(users[id]) && (!where.isActive || users[id].isActive))
            .map((id) => ({ id }))
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ id: "c-1", projectId: "p-1", voidedAt: null })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ");
        if (sql.includes("jg_list_contract_signed_changes_v1")) {
          return [{ id: "chg-1", status: changeStatus }];
        }
        return [];
      })
    };

    const prisma = {
      auditLog: tx.auditLog,
      $queryRaw: jest.fn(async (sqlObj: unknown) => {
        const text = Array.isArray(sqlObj)
          ? sqlObj.join(" ")
          : Array.isArray((sqlObj as { strings?: string[] })?.strings)
            ? (sqlObj as { strings: string[] }).strings.join(" ")
            : "";
        if (text.includes('FROM "AuditLog" queued')) {
          return store.pendingQueued();
        }
        return [];
      }),
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };

    const sendForRoute = jest.fn().mockResolvedValue({ status: "accepted" as const });
    const sms = {
      available: jest.fn().mockReturnValue(true),
      sendForRoute,
      send: jest.fn(),
      sendDutyIntent: jest.fn()
    } as unknown as ApprovalSmsService;

    const service = new ContractSignedChangeNotificationService(
      prisma as unknown as PrismaService,
      sms
    );

    return { service, tx, prisma, store, sendForRoute };
  }

  it("queues pending duty SMS only for active non-super_admin global contract_director reviewers and dispatches to domain contract", async () => {
    const { service, tx, store, sendForRoute } = buildFixture();

    const queued = await service.queueDuty(tx as never, {
      changeId: "chg-1",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      actorUserId: "staff-1"
    });
    expect(queued).toBe(true);

    // Duplicate call is idempotent
    const queuedAgain = await service.queueDuty(tx as never, {
      changeId: "chg-1",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      actorUserId: "staff-1"
    });
    expect(queuedAgain).toBe(false);

    const queuedRows = store.rows.filter((row) => row.action === "queued");
    expect(queuedRows).toHaveLength(1);
    expect(queuedRows[0].businessType).toBe(CONTRACT_SIGNED_CHANGE_NOTIFICATION_KIND);
    expect(queuedRows[0].metadata).toMatchObject({
      kind: "duty",
      stage: "duty",
      recipientId: "dir-1",
      changeId: "chg-1"
    });

    await service.afterCommit();
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13800000001", {
      domain: "contract",
      kind: "duty"
    });
  });

  it("cancels stale pending duty SMS when the signed change is no longer pending_review", async () => {
    const { service, tx, store, sendForRoute } = buildFixture({ changeStatus: "approved" });

    await service.queueDuty(tx as never, {
      changeId: "chg-1",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      actorUserId: "staff-1"
    });

    await service.afterCommit();
    expect(sendForRoute).not.toHaveBeenCalled();
    expect(store.rows.some((row) => row.action === "cancelled")).toBe(true);
  });

  it("queues rejection SMS for submitter using contract/rejected route and skips self-rejection", async () => {
    const { service, tx, sendForRoute } = buildFixture({ changeStatus: "rejected" });

    const selfRejected = await service.queueRejection(tx as never, {
      changeId: "chg-self",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      recipientUserId: "dir-1",
      actorUserId: "dir-1"
    });
    expect(selfRejected).toBe(false);

    const queued = await service.queueRejection(tx as never, {
      changeId: "chg-1",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      recipientUserId: "staff-1",
      actorUserId: "dir-1"
    });
    expect(queued).toBe(true);

    await service.afterCommit();
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13800000099", {
      domain: "contract",
      kind: "rejected"
    });
  });

  it("P2-16: cancels stale delayed rejection SMS when the signed change is no longer rejected or contract/project is inactive", async () => {
    for (const staleStatus of ["pending_review", "approved"] as const) {
      const { service, tx, store, sendForRoute } = buildFixture({ changeStatus: staleStatus });
      const queued = await service.queueRejection(tx as never, {
        changeId: "chg-1",
        contractId: "c-1",
        projectId: "p-1",
        baseVersionId: "v-1",
        sequenceNo: 1,
        recipientUserId: "staff-1",
        actorUserId: "dir-1"
      });
      expect(queued).toBe(true);
      await service.afterCommit();
      expect(sendForRoute).not.toHaveBeenCalled();
      expect(store.rows.some((row) => row.action === "cancelled")).toBe(true);
    }

    // Inactive project cancels rejection SMS
    const inactiveProj = buildFixture({ changeStatus: "rejected" });
    inactiveProj.tx.project.findUnique.mockResolvedValue({ isActive: false });
    await inactiveProj.service.queueRejection(inactiveProj.tx as never, {
      changeId: "chg-1",
      contractId: "c-1",
      projectId: "p-1",
      baseVersionId: "v-1",
      sequenceNo: 1,
      recipientUserId: "staff-1",
      actorUserId: "dir-1"
    });
    await inactiveProj.service.afterCommit();
    expect(inactiveProj.sendForRoute).not.toHaveBeenCalled();
    expect(inactiveProj.store.rows.some((row) => row.action === "cancelled")).toBe(true);
  });
});
