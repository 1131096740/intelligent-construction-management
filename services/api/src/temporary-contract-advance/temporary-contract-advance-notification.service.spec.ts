import type { AuditLog } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import {
  auditDutyNoticeId,
  dutyNodeDedupKey
} from "../approval/audit-duty-notification-delivery";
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

  it("P1-11: serial Node 0 approve -> Node 1 return_to_previous -> Node 0 re-approve -> Node 1 generates distinct r1 dedup ID and dispatches SMS to Node 1", async () => {
    let returnCount = 0;
    const serialNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] as string[] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] as string[] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] as string[] }
    ];
    const { service, tx, store, sendForRoute, round } = buildFixture({
      round: {
        id: "round-serial-1",
        businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
        businessId: "adv-1",
        status: "in_progress",
        applicantUserId: "maker-1",
        currentNodeIndex: 1,
        frozenNodes: serialNodes
      }
    });
    Object.assign(tx, {
      approvalActionLog: {
        count: jest.fn(async () => returnCount)
      }
    });

    // Step 1: Node 0 approved -> Node 1 queued at epoch 0
    serialNodes[0]!.approvedRoleKeys = ["project_manager"];
    round.currentNodeIndex = 1;
    const queuedFirstNode1 = await service.queueDuty(tx as never, {
      roundId: round.id,
      actorUserId: "pm-1"
    });
    expect(queuedFirstNode1).toBe(true);
    await service.afterCommit();

    const firstNode1Intent = store.rows.find(
      (row) => row.action === "queued" && (row.metadata as Record<string, unknown>).nodeIndex === 1
    );
    expect(firstNode1Intent?.id).toBe(
      auditDutyNoticeId(TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND, round.id, "duty", "1", "fin-1")
    );
    expect((firstNode1Intent?.metadata as Record<string, unknown>).returnEpoch).toBe(0);
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenLastCalledWith("13900000002", { domain: "payment", kind: "duty" });

    // Step 2: Node 1 executes return_to_previous -> action log recorded (returnCount=1), rolls back to Node 0
    returnCount = 1;
    serialNodes[0]!.approvedRoleKeys = [];
    serialNodes[1]!.approvedRoleKeys = [];
    round.currentNodeIndex = 0;
    const queuedReturnNode0 = await service.queueDuty(tx as never, {
      roundId: round.id,
      actorUserId: "fin-1"
    });
    expect(queuedReturnNode0).toBe(true);
    await service.afterCommit();

    const returnNode0Intent = store.rows.find(
      (row) => row.action === "queued" && (row.metadata as Record<string, unknown>).nodeIndex === 0
    );
    expect(returnNode0Intent?.id).toBe(
      auditDutyNoticeId(
        TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND,
        round.id,
        "duty",
        dutyNodeDedupKey(0, 1),
        "pm-1"
      )
    );
    expect((returnNode0Intent?.metadata as Record<string, unknown>).returnEpoch).toBe(1);
    expect(sendForRoute).toHaveBeenCalledTimes(2);
    expect(sendForRoute).toHaveBeenLastCalledWith("13900000001", { domain: "payment", kind: "duty" });

    // Step 3: Node 0 re-approves -> moves forward to Node 1 at epoch 1 (must NOT collide with Step 1!)
    serialNodes[0]!.approvedRoleKeys = ["project_manager"];
    round.currentNodeIndex = 1;
    const queuedSecondNode1 = await service.queueDuty(tx as never, {
      roundId: round.id,
      actorUserId: "pm-1"
    });
    expect(queuedSecondNode1).toBe(true);

    // Idempotent duplicate call at epoch 1 inserts 0 rows
    const dupAtEpoch1 = await service.queueDuty(tx as never, {
      roundId: round.id,
      actorUserId: "pm-1"
    });
    expect(dupAtEpoch1).toBe(false);

    await service.afterCommit();
    const secondNode1Intents = store.rows.filter(
      (row) => row.action === "queued" && (row.metadata as Record<string, unknown>).nodeIndex === 1
    );
    expect(secondNode1Intents).toHaveLength(2);
    expect(secondNode1Intents[1]!.id).toBe(
      auditDutyNoticeId(
        TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND,
        round.id,
        "duty",
        dutyNodeDedupKey(1, 1),
        "fin-1"
      )
    );
    expect(secondNode1Intents[1]!.id).not.toBe(firstNode1Intent!.id);
    expect((secondNode1Intents[1]!.metadata as Record<string, unknown>).returnEpoch).toBe(1);
    expect(sendForRoute).toHaveBeenCalledTimes(3);
    expect(sendForRoute).toHaveBeenLastCalledWith("13900000002", { domain: "payment", kind: "duty" });

    // Step 4: An undispatched epoch-1 intent becomes stale once round advances to epoch 2 and is cancelled
    round.currentNodeIndex = 2;
    const queuedEpoch1Node2 = await service.queueDuty(tx as never, {
      roundId: round.id,
      actorUserId: "fin-1"
    });
    expect(queuedEpoch1Node2).toBe(true);
    returnCount = 2;
    await service.afterCommit();
    const epoch1Node2Intent = store.rows.find(
      (row) => row.action === "queued" && (row.metadata as Record<string, unknown>).nodeIndex === 2
    );
    expect(
      store.rows.some(
        (row) =>
          row.action === "cancelled" &&
          (row.metadata as Record<string, unknown> | null)?.intentId === epoch1Node2Intent?.id
      )
    ).toBe(true);
    expect(sendForRoute).toHaveBeenCalledTimes(3);
  });

  it("P1-11 (P2 hardening): cancels an undispatched returnEpoch=0 intent once return_to_previous advances returnEpoch to 1", async () => {
    let returnCount = 0;
    const serialNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] as string[] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] as string[] }
    ];
    const { service, tx, store, sendForRoute, round } = buildFixture({
      round: {
        id: "round-stale-epoch0",
        businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
        businessId: "adv-1",
        status: "in_progress",
        applicantUserId: "maker-1",
        currentNodeIndex: 0,
        frozenNodes: serialNodes
      }
    });
    Object.assign(tx, {
      approvalActionLog: {
        count: jest.fn(async () => returnCount)
      }
    });

    // Queue Node 0 at epoch 0, DO NOT dispatch yet
    await expect(
      service.queueDuty(tx as never, { roundId: round.id, actorUserId: "maker-1" })
    ).resolves.toBe(true);
    const epoch0Intent = store.rows.find((row) => row.action === "queued")!;
    expect(epoch0Intent.id).toBe(
      auditDutyNoticeId(TEMPORARY_CONTRACT_ADVANCE_NOTIFICATION_KIND, round.id, "duty", "0", "pm-1")
    );
    expect((epoch0Intent.metadata as Record<string, unknown>).returnEpoch).toBe(0);

    // Node 0 approves and Node 1 returns to Node 0 -> returnCount=1, queues epoch-1 intent ("0:r1")
    returnCount = 1;
    round.currentNodeIndex = 0;
    await expect(
      service.queueDuty(tx as never, { roundId: round.id, actorUserId: "fin-1" })
    ).resolves.toBe(true);

    // Dispatch now: stale epoch-0 intent must cancel cleanly, and ONLY the epoch-1 intent sends (1 SMS total!)
    await service.afterCommit();
    expect(
      store.rows.some(
        (row) =>
          row.action === "cancelled" &&
          (row.metadata as Record<string, unknown> | null)?.intentId === epoch0Intent.id
      )
    ).toBe(true);
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13900000001", { domain: "payment", kind: "duty" });
  });
});
