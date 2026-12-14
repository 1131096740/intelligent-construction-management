import type { AuditLog } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import type { PrismaService } from "../database/prisma.service";
import {
  TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE
} from "./temporary-contract-advance.domain";
import {
  TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND,
  TemporaryContractAdvanceNotificationService
} from "./temporary-contract-advance-notification.service";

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
        queued.businessType === TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND &&
        queued.action === "queued" &&
        !rows.some(
          (outcome) =>
            outcome.businessType === TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND &&
            (outcome.metadata as Record<string, unknown> | null)?.intentId === queued.id
        )
    );
  return { rows, createMany, findFirst, pendingQueued };
}

describe("TemporaryContractAdvanceNotificationService", () => {
  const prevDigest = process.env.APPROVAL_SMS_DIGEST_ENABLED;

  beforeEach(() => {
    process.env.APPROVAL_SMS_DIGEST_ENABLED = "false";
  });

  afterAll(() => {
    if (prevDigest === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
    else process.env.APPROVAL_SMS_DIGEST_ENABLED = prevDigest;
  });

  function buildFixture(options?: {
    round?: {
      id: string;
      businessType: string;
      businessId: string;
      status: string;
      applicantUserId: string;
      currentNodeIndex: number;
      frozenNodes: unknown;
    };
    advanceStatus?: string;
    conversionStatus?: string;
    delegations?: Array<{ fromUserId: string; toUserId: string }>;
  }) {
    const store = createInMemoryAuditStore();
    const round = options?.round ?? {
      id: "round-1",
      businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
      businessId: "adv-1",
      status: "in_progress",
      applicantUserId: "maker-1",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: ["finance_director"] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] }
      ]
    };
    const users: Record<string, { isActive: boolean; phone: string }> = {
      "pm-1": { isActive: true, phone: "13900000001" },
      "fin-1": { isActive: true, phone: "13900000002" },
      "chair-1": { isActive: true, phone: "13900000003" },
      "delegate-1": { isActive: true, phone: "13900000004" },
      "maker-1": { isActive: true, phone: "13900000099" }
    };
    const assignmentsByRole: Record<string, Array<{ projectId: string; userId: string; roleKey: string; userIsActive: boolean }>> = {
      project_manager: [{ projectId: "proj-1", userId: "pm-1", roleKey: "project_manager", userIsActive: true }],
      finance_director: [{ projectId: "proj-1", userId: "fin-1", roleKey: "finance_director", userIsActive: true }],
      chairman: [{ projectId: "proj-1", userId: "chair-1", roleKey: "chairman", userIsActive: true }]
    };
    const delegations = options?.delegations ?? [];

    const tx = {
      auditLog: {
        createMany: store.createMany,
        findFirst: store.findFirst
      },
      approvalInstance: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === round.id ? round : null
        )
      },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "adv-1",
          projectId: "proj-1",
          status: options?.advanceStatus ?? "approval_pending"
        })
      },
      temporaryContractAdvanceExpenseConversion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "conv-1",
          status: options?.conversionStatus ?? "approval_pending",
          advance: { projectId: "proj-1" }
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      },
      approvalDelegation: {
        findMany: jest.fn(async ({ where }: { where: { fromUserId: { in: string[] } } }) =>
          delegations
            .filter((item) => where.fromUserId.in.includes(item.fromUserId))
            .map((item) => ({ toUserId: item.toUserId }))
        )
      },
      user: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] }; isActive?: boolean } }) =>
          where.id.in
            .filter((id) => Boolean(users[id]) && (!where.isActive || users[id].isActive))
            .map((id) => ({ id }))
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
      },
      $queryRaw: jest.fn(async (sqlObj: unknown) => {
        const values = (sqlObj as { values?: unknown[] })?.values ?? [];
        const matched: Array<{ projectId: string; userId: string; roleKey: string; userIsActive: boolean }> = [];
        for (const roleKey of Object.keys(assignmentsByRole)) {
          if (values.includes(roleKey)) {
            matched.push(...assignmentsByRole[roleKey]);
          }
        }
        return matched;
      })
    };

    const prisma = {
      auditLog: tx.auditLog,
      $queryRaw: jest.fn(async (sqlObj: unknown) => {
        const text = Array.isArray((sqlObj as { strings?: string[] })?.strings)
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

    const service = new TemporaryContractAdvanceNotificationService(
      prisma as unknown as PrismaService,
      sms
    );

    return { service, tx, prisma, store, sendForRoute, round };
  }

  it("queues parallel temporary_contract_advance duties for uncompleted nodes + active delegates and dispatches to payment domain", async () => {
    const { service, tx, store, sendForRoute } = buildFixture({
      delegations: [{ fromUserId: "chair-1", toUserId: "delegate-1" }]
    });

    const queued = await service.queueDuty(tx as never, {
      roundId: "round-1",
      actorUserId: "maker-1"
    });
    expect(queued).toBe(true);

    // Idempotent second call for the same active nodes inserts 0 duplicates
    const queuedAgain = await service.queueDuty(tx as never, {
      roundId: "round-1",
      actorUserId: "maker-1"
    });
    expect(queuedAgain).toBe(false);

    const queuedRows = store.rows.filter((row) => row.action === "queued");
    // Node 0 (pm-1) + Node 2 (chair-1, delegate-1); Node 1 (finance_director) already completed!
    expect(queuedRows).toHaveLength(3);
    expect(
      queuedRows.map((row) => (row.metadata as Record<string, unknown>).recipientId).sort()
    ).toEqual(["chair-1", "delegate-1", "pm-1"]);

    await service.afterCommit();
    expect(sendForRoute).toHaveBeenCalledTimes(3);
    expect(sendForRoute).toHaveBeenCalledWith("13900000001", { domain: "payment", kind: "duty" });
    expect(sendForRoute).toHaveBeenCalledWith("13900000003", { domain: "payment", kind: "duty" });
    expect(sendForRoute).toHaveBeenCalledWith("13900000004", { domain: "payment", kind: "duty" });
  });

  it("supports temporary_contract_advance_expense_conversion and cancels stale duties after approval", async () => {
    const { service, tx, store, sendForRoute, round } = buildFixture({
      round: {
        id: "round-conv",
        businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
        businessId: "conv-1",
        status: "in_progress",
        applicantUserId: "maker-1",
        currentNodeIndex: 0,
        frozenNodes: [
          { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], protocolVersion: 1, executionMode: "parallel", approvedRoleKeys: [] }
        ]
      }
    });

    const queued = await service.queueDuty(tx as never, {
      roundId: "round-conv",
      actorUserId: "maker-1"
    });
    expect(queued).toBe(true);
    expect(store.rows.filter((row) => row.action === "queued")).toHaveLength(2);

    // Suppose the round completes before dispatch runs
    round.status = "approved";
    await service.afterCommit();
    expect(sendForRoute).not.toHaveBeenCalled();
    expect(store.rows.filter((row) => row.action === "cancelled")).toHaveLength(2);
  });

  it("queues rejection SMS for applicant using payment/rejected route", async () => {
    const { service, tx, sendForRoute } = buildFixture({
      round: {
        id: "round-rej",
        businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
        businessId: "adv-1",
        status: "returned",
        applicantUserId: "maker-1",
        currentNodeIndex: 0,
        frozenNodes: []
      }
    });

    const queued = await service.queueRejection(tx as never, {
      roundId: "round-rej",
      actorUserId: "pm-1"
    });
    expect(queued).toBe(true);

    await service.afterCommit();
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13900000099", {
      domain: "payment",
      kind: "rejected"
    });
  });
});
