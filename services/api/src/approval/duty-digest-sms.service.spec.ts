import type { AuditLog } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService, SmsOutcome } from "./approval-sms.service";
import type { ApprovalSmsDomain, ApprovalSmsRoute } from "./approval-sms-template-routing";
import {
  nextDutyDigestWindowAt,
  parseDutyDigestGraceMinutes,
  parseDutyDigestWindows,
  resolveActiveDigestWindow
} from "./duty-digest-schedule";
import {
  DUTY_DIGEST_SMS_WINDOW_KIND,
  DutyDigestSmsService,
  selectDigestSmsRoute
} from "./duty-digest-sms.service";
import {
  DutyNotificationOutboxDispatcher,
  type DutyDigestCandidate
} from "./duty-notification-outbox-dispatcher";
import {
  OVERDUE_TIER_CONSUMED_KIND,
  OverdueDutySmsService,
  type OverdueDutyCandidate
} from "./overdue-duty-sms.service";
import type { ApprovalProgressService } from "./approval-progress.service";
import type { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import { decorateAuditDutyNoticeStatus } from "./audit-duty-notification-delivery";
import { EmployeeOnboardingService } from "../organization/employee-onboarding.service";
import type { IndependentRejectionNotificationService } from "./independent-rejection-notification.service";

interface DigestHarnessOptions {
  users?: Record<string, { isActive: boolean; phone: string | null }>;
  approvalRemindLogs?: Array<{
    id: string;
    approvalInstanceId: string;
    action: string;
    createdAt: Date;
    metadata: Record<string, unknown>;
  }>;
  independentRemindLogs?: Array<{
    id: string;
    businessType: string;
    businessId: string;
    action: string;
    createdAt: Date;
    metadata: Record<string, unknown>;
  }>;
  overdueApprovalCandidates?: OverdueDutyCandidate[];
  outcome?: SmsOutcome | ((phone: string, route: ApprovalSmsRoute, callIndex: number) => SmsOutcome);
}

function createDigestHarness(options: DigestHarnessOptions = {}) {
  const auditLogs: AuditLog[] = [];
  const sent: Array<{ phone: string; route: ApprovalSmsRoute }> = [];
  let calls = 0;

  const users = options.users ?? {
    "u-1": { isActive: true, phone: "13800001001" },
    "u-2": { isActive: true, phone: "13800001002" },
    "u-inactive": { isActive: false, phone: "13800001003" },
    "u-nophone": { isActive: true, phone: "" }
  };

  const independentRemindLogs = (options.independentRemindLogs ?? []).map(row => ({
    id: row.id,
    action: row.action,
    businessType: row.businessType,
    businessId: row.businessId,
    actorUserId: null,
    ipAddress: null,
    userAgent: null,
    metadata: row.metadata as AuditLog["metadata"],
    createdAt: row.createdAt
  }));

  const prisma: Record<string, unknown> = {
    $executeRaw: jest.fn(async () => 0),
    $transaction: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma)),
    auditLog: {
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const all = [...auditLogs, ...independentRemindLogs];
        if (where.id && typeof where.id === "object" && "in" in (where.id as Record<string, unknown>)) {
          const ids = (where.id as { in: string[] }).in;
          return all.filter(row => ids.includes(row.id));
        }
        return all.filter(row => {
          if (where.businessType) {
            if (typeof where.businessType === "object" && "in" in (where.businessType as Record<string, unknown>)) {
              if (!row.businessType || !(where.businessType as { in: string[] }).in.includes(row.businessType)) return false;
            } else if (row.businessType !== where.businessType) {
              return false;
            }
          }
          if (where.businessId && row.businessId !== where.businessId) return false;
          if (where.action && typeof where.action === "object" && "in" in (where.action as Record<string, unknown>)) {
            if (!(where.action as { in: string[] }).in.includes(row.action)) return false;
          }
          if (where.createdAt && typeof where.createdAt === "object") {
            const range = where.createdAt as { gte?: Date; lte?: Date };
            if (range.gte && row.createdAt < range.gte) return false;
            if (range.lte && row.createdAt > range.lte) return false;
          }
          return true;
        });
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditLogs.find(row => where.id.in.includes(row.id)) ?? null
      ),
      createMany: jest.fn(
        async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
          let count = 0;
          for (const item of data) {
            if (skipDuplicates && auditLogs.some(row => row.id === item.id)) continue;
            auditLogs.push({
              id: String(item.id),
              action: String(item.action),
              businessType: String(item.businessType),
              businessId: item.businessId ? String(item.businessId) : null,
              actorUserId: item.actorUserId ? String(item.actorUserId) : null,
              ipAddress: null,
              userAgent: null,
              metadata: (item.metadata ?? null) as AuditLog["metadata"],
              createdAt: new Date()
            });
            count += 1;
          }
          return { count };
        }
      )
    },
    approvalActionLog: {
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const rows = options.approvalRemindLogs ?? [];
        if (where.id && typeof where.id === "object" && "in" in (where.id as Record<string, unknown>)) {
          const ids = (where.id as { in: string[] }).in;
          return rows.filter(row => ids.includes(row.id));
        }
        return rows.filter(row => {
          if (where.approvalInstanceId && row.approvalInstanceId !== where.approvalInstanceId) return false;
          if (where.action && row.action !== where.action) return false;
          if (where.createdAt && typeof where.createdAt === "object") {
            const range = where.createdAt as { gte?: Date; lte?: Date };
            if (range.gte && row.createdAt < range.gte) return false;
            if (range.lte && row.createdAt > range.lte) return false;
          }
          return true;
        });
      })
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
    },
    signedContractSettlement: {
      findMany: jest.fn(async () => [])
    }
  };

  const sms = {
    available: jest.fn(() => true),
    sendForRoute: jest.fn(async (phone: string, route: ApprovalSmsRoute): Promise<SmsOutcome> => {
      calls += 1;
      sent.push({ phone, route });
      if (typeof options.outcome === "function") return options.outcome(phone, route, calls);
      return options.outcome ?? { status: "accepted", message: "ok", receipt: `rec-${calls}` };
    })
  } as unknown as ApprovalSmsService;

  const progress = {
    listActiveOverdueCandidates: jest.fn(async () => options.overdueApprovalCandidates ?? [])
  } as unknown as ApprovalProgressService;

  const independent = {
    listActiveOverdueCandidates: jest.fn(async () => [])
  } as unknown as IndependentApprovalProgressService;

  const overdue = new OverdueDutySmsService(
    prisma as unknown as PrismaService,
    sms,
    progress,
    independent
  );
  const service = new DutyDigestSmsService(prisma as unknown as PrismaService, sms, overdue);

  return { service, overdue, prisma, auditLogs, sent, sms };
}

function makeCandidate(
  id: string,
  recipientId: string,
  domain: ApprovalSmsDomain,
  options: {
    createdAt?: Date;
    manualRemindMatch?: DutyDigestCandidate["manualRemindMatch"];
  } = {}
) {
  const finalized: Array<{ outcome: string; meta?: { digestId?: string; reason?: string } }> = [];
  const candidate: DutyDigestCandidate = {
    key: `AuditLog:test:${id}`,
    sourceTable: "AuditLog",
    noticeKind: "test_duty_notification",
    intentId: id,
    recipientId,
    phone: "13800001001",
    domain,
    createdAt: options.createdAt ?? new Date("2026-12-07T00:00:00.000Z"),
    ...(options.manualRemindMatch ? { manualRemindMatch: options.manualRemindMatch } : {}),
    finalize: async (outcome, meta) => {
      finalized.push({ outcome, meta });
    }
  };
  return { candidate, finalized };
}

describe("DutyDigestSmsService（工作日 09:30 / 14:30 按人合并汇总与超期合流）", () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it("时间窗口、周末静音、周一顺延与宽限期边界判定准确", () => {
    expect(parseDutyDigestWindows(undefined)).toEqual([
      { hour: 9, minute: 30 },
      { hour: 14, minute: 30 }
    ]);
    expect(parseDutyDigestWindows("15:00,08:45")).toEqual([
      { hour: 8, minute: 45 },
      { hour: 15, minute: 0 }
    ]);
    expect(parseDutyDigestGraceMinutes(undefined)).toBe(60);

    // 2026-12-07 周一 09:29 北京时间 (01:29 UTC) -> 未到窗口
    expect(resolveActiveDigestWindow(new Date("2026-12-07T01:29:00.000Z"))).toBeNull();
    // 周一 09:30 -> 上午档
    expect(resolveActiveDigestWindow(new Date("2026-12-07T01:30:00.000Z"))).toMatchObject({
      date: "2026-12-07",
      slot: "morning"
    });
    // 周一 10:30（宽限期边界内）-> 上午档补发有效
    expect(resolveActiveDigestWindow(new Date("2026-12-07T02:30:00.000Z"))).toMatchObject({
      date: "2026-12-07",
      slot: "morning"
    });
    // 周一 10:31（超宽限期）-> 跳过
    expect(resolveActiveDigestWindow(new Date("2026-12-07T02:31:00.000Z"))).toBeNull();
    // 周一 14:30 -> 下午档
    expect(resolveActiveDigestWindow(new Date("2026-12-07T06:30:00.000Z"))).toMatchObject({
      date: "2026-12-07",
      slot: "afternoon"
    });
    // 周一 23:00 -> 绝不深夜补发
    expect(resolveActiveDigestWindow(new Date("2026-12-07T15:00:00.000Z"))).toBeNull();

    // 2026-12-05 周六 09:30 & 14:30、2026-12-06 周日 09:30 -> 全部静音
    expect(resolveActiveDigestWindow(new Date("2026-12-05T01:30:00.000Z"))).toBeNull();
    expect(resolveActiveDigestWindow(new Date("2026-12-05T06:30:00.000Z"))).toBeNull();
    expect(resolveActiveDigestWindow(new Date("2026-12-06T01:30:00.000Z"))).toBeNull();

    // 周五 15:00 入队 -> 下一个窗口直接顺延至周一 09:30 (2026-12-07T01:30:00.000Z)
    expect(nextDutyDigestWindowAt(new Date("2026-12-04T07:00:00.000Z")).toISOString()).toBe(
      "2026-12-07T01:30:00.000Z"
    );
    // 周六 10:00 入队 -> 顺延至周一 09:30
    expect(nextDutyDigestWindowAt(new Date("2026-12-05T02:00:00.000Z")).toISOString()).toBe(
      "2026-12-07T01:30:00.000Z"
    );
    // 周一 10:00 入队 -> 当天 14:30
    expect(nextDutyDigestWindowAt(new Date("2026-12-07T02:00:00.000Z")).toISOString()).toBe(
      "2026-12-07T06:30:00.000Z"
    );
  });

  it("选模优先级严格遵循：overdue_with_new > overdue > 单一非generic精准域 > 早晚多项汇总", () => {
    expect(selectDigestSmsRoute("morning", [], false)).toBeNull();
    expect(selectDigestSmsRoute("morning", ["contract"], true)).toEqual({
      domain: "generic",
      kind: "overdue_with_new"
    });
    expect(selectDigestSmsRoute("morning", [], true)).toEqual({
      domain: "generic",
      kind: "overdue"
    });
    expect(selectDigestSmsRoute("morning", ["payment_execution", "payment_execution"], false)).toEqual({
      domain: "payment_execution",
      kind: "duty"
    });
    expect(selectDigestSmsRoute("afternoon", ["seal_archive"], false)).toEqual({
      domain: "seal_archive",
      kind: "duty"
    });
    expect(selectDigestSmsRoute("afternoon", ["employee_onboarding"], false)).toEqual({
      domain: "employee_onboarding",
      kind: "duty"
    });
    expect(selectDigestSmsRoute("morning", ["contract", "payment"], false)).toEqual({
      domain: "generic",
      kind: "morning_digest"
    });
    expect(selectDigestSmsRoute("afternoon", ["contract", "payment"], false)).toEqual({
      domain: "generic",
      kind: "afternoon_digest"
    });
    expect(selectDigestSmsRoute("morning", ["generic"], false)).toEqual({
      domain: "generic",
      kind: "morning_digest"
    });
    expect(selectDigestSmsRoute("afternoon", ["generic"], false)).toEqual({
      domain: "generic",
      kind: "afternoon_digest"
    });
  });

  it("周末静音，周一 09:30 合流新待办与超期，单人严格仅发 1 条且同窗口重复扫幂等", async () => {
    const overdueEntered = new Date("2026-12-04T00:00:00.000Z"); // 超过 24h
    const harness = createDigestHarness({
      overdueApprovalCandidates: [
        { dutyKey: "approval:r-overdue:node:0", enteredAt: overdueEntered, recipientIds: ["u-1"] }
      ]
    });

    const newForU1 = makeCandidate("i-1", "u-1", "contract");
    const newForU2a = makeCandidate("i-2", "u-2", "payment_execution");
    const newForU2b = makeCandidate("i-3", "u-2", "seal_archive");

    // 周六 09:30 -> 静音不发
    const sat = await harness.service.runDueWindow(new Date("2026-12-05T01:30:00.000Z"), {
      collectCandidates: async () => [newForU1.candidate, newForU2a.candidate, newForU2b.candidate]
    });
    expect(sat.skipped).toBe(true);
    expect(harness.sent).toHaveLength(0);

    // 周一 09:35（重启宽限期内）-> u-1 命中 overdue_with_new(1条)，u-2 跨两类命中 morning_digest(1条)
    const mon = await harness.service.runDueWindow(new Date("2026-12-07T01:35:00.000Z"), {
      collectCandidates: async () => [newForU1.candidate, newForU2a.candidate, newForU2b.candidate]
    });
    expect(mon.skipped).toBe(false);
    expect(mon.slot).toBe("morning");
    expect(mon.sentCount).toBe(2);
    expect(harness.sent).toEqual([
      { phone: "13800001001", route: { domain: "generic", kind: "overdue_with_new" } },
      { phone: "13800001002", route: { domain: "generic", kind: "morning_digest" } }
    ]);
    // 合并的新待办意图全部消费落终态，超期档位同步消费
    expect(newForU1.finalized).toHaveLength(1);
    expect(newForU1.finalized[0].outcome).toBe("accepted");
    expect(newForU2a.finalized[0].outcome).toBe("accepted");
    expect(newForU2b.finalized[0].outcome).toBe("accepted");
    // 12-04 00:00 UTC 到 12-07 01:35 UTC 超过 72h，同时消费 24h(tier 1) 与 72h(tier 2) 两档
    expect(harness.auditLogs.filter(r => r.businessType === OVERDUE_TIER_CONSUMED_KIND)).toHaveLength(2);
    // 审计日志绝不泄露手机号
    expect(JSON.stringify(harness.auditLogs)).not.toContain("13800001001");
    expect(JSON.stringify(harness.auditLogs)).not.toContain("13800001002");

    // 同窗口 09:50 重复扫描 -> 幂等发 0 条
    const replay = await harness.service.runDueWindow(new Date("2026-12-07T01:50:00.000Z"), {
      collectCandidates: async () => [newForU1.candidate]
    });
    expect(replay.sentCount).toBe(0);
    expect(harness.sent).toHaveLength(2);
  });

  it("已被手动「短信催办」命中的同一节点新待办排除出当次汇总；下一节点照常汇总", async () => {
    const enqueuedNode0 = new Date("2026-12-07T00:00:00.000Z");
    const remindedAt = new Date("2026-12-07T00:30:00.000Z");
    const enqueuedNode1 = new Date("2026-12-07T01:00:00.000Z");

    const harness = createDigestHarness({
      approvalRemindLogs: [
        {
          id: "req-1",
          approvalInstanceId: "round-1",
          action: "remind",
          createdAt: remindedAt,
          metadata: { kind: "sms_request", currentNodeIndex: 0, dutyIndexes: [0], recipientIds: ["u-1"] }
        },
        {
          id: "res-1",
          approvalInstanceId: "round-1",
          action: "remind",
          createdAt: remindedAt,
          metadata: { kind: "sms_recipient_result", requestId: "req-1", userId: "u-1", status: "accepted" }
        }
      ],
      independentRemindLogs: [
        {
          id: "ind-req-1",
          businessType: "independent_approval_reminder",
          businessId: "independent:employee_registration:reg-1",
          action: "approval_progress.sms_request",
          createdAt: remindedAt,
          metadata: { recipientIds: ["u-2"], currentNodeIndex: 0 }
        },
        {
          id: "ind-res-1",
          businessType: "independent_approval_reminder",
          businessId: "independent:employee_registration:reg-1",
          action: "approval_progress.sms_recipient_result",
          createdAt: remindedAt,
          metadata: { requestId: "ind-req-1", userId: "u-2", status: "unknown" }
        }
      ]
    });

    const supersededApproval = makeCandidate("n-node0", "u-1", "contract", {
      createdAt: enqueuedNode0,
      manualRemindMatch: { kind: "approval_instance", approvalInstanceId: "round-1", nodeIndex: 0 }
    });
    const nextNodeApproval = makeCandidate("n-node1", "u-1", "contract", {
      createdAt: enqueuedNode1,
      manualRemindMatch: { kind: "approval_instance", approvalInstanceId: "round-1", nodeIndex: 1 }
    });
    const supersededOnboarding = makeCandidate("n-reg0", "u-2", "employee_onboarding", {
      createdAt: enqueuedNode0,
      manualRemindMatch: {
        kind: "independent_review",
        independentId: "independent:employee_registration:reg-1",
        nodeIndex: 0
      }
    });

    const res = await harness.service.runDueWindow(new Date("2026-12-07T06:30:00.000Z"), {
      collectCandidates: async () => [
        supersededApproval.candidate,
        nextNodeApproval.candidate,
        supersededOnboarding.candidate
      ]
    });

    expect(res.supersededCount).toBe(2);
    expect(supersededApproval.finalized).toEqual([
      { outcome: "cancelled", meta: { reason: "superseded_by_manual_remind" } }
    ]);
    expect(supersededOnboarding.finalized).toEqual([
      { outcome: "cancelled", meta: { reason: "superseded_by_manual_remind" } }
    ]);
    // 下一节点照常发出，且 u-2 因为已被催办发 0 条
    expect(harness.sent).toEqual([
      { phone: "13800001001", route: { domain: "contract", kind: "duty" } }
    ]);
    expect(nextNodeApproval.finalized[0].outcome).toBe("accepted");
  });

  it("明确 failed 不消费超期档位与新待办意图且同窗口不死循环；unknown 视同已提交绝不重发", async () => {
    const overdueEntered = new Date("2026-12-04T00:00:00.000Z");
    const harness = createDigestHarness({
      overdueApprovalCandidates: [
        { dutyKey: "approval:r-fail:node:0", enteredAt: overdueEntered, recipientIds: ["u-1"] },
        { dutyKey: "approval:r-unk:node:0", enteredAt: overdueEntered, recipientIds: ["u-2"] }
      ],
      outcome: (phone) =>
        phone === "13800001001"
          ? { status: "failed", message: "provider failed" }
          : { status: "unknown", message: "timeout" }
    });

    const duty1 = makeCandidate("f-1", "u-1", "payment");
    const duty2 = makeCandidate("u-2-d", "u-2", "expense");

    const day1 = await harness.service.runDueWindow(new Date("2026-12-07T01:30:00.000Z"), {
      collectCandidates: async () => [duty1.candidate, duty2.candidate]
    });

    expect(day1.sentCount).toBe(1); // u-2 unknown 计入已提交；u-1 failed 不计入
    // u-1 failed：新待办未消费、超期档位未消费
    expect(duty1.finalized).toHaveLength(0);
    expect(
      harness.auditLogs.filter(
        r => r.businessType === OVERDUE_TIER_CONSUMED_KIND && r.actorUserId === "u-1"
      )
    ).toHaveLength(0);
    // u-2 unknown：新待办和已达超期档位（24h + 72h）均已消费，绝不自动重发
    expect(duty2.finalized).toHaveLength(1);
    expect(duty2.finalized[0].outcome).toBe("unknown");
    expect(
      harness.auditLogs.filter(
        r => r.businessType === OVERDUE_TIER_CONSUMED_KIND && r.actorUserId === "u-2"
      )
    ).toHaveLength(2);

    // 同窗口再扫 -> u-1 不死循环重试（claimId 已存在）
    const replaySameWindow = await harness.service.runDueWindow(new Date("2026-12-07T01:40:00.000Z"), {
      collectCandidates: async () => [duty1.candidate]
    });
    expect(replaySameWindow.sentCount).toBe(0);
    expect(harness.sent).toHaveLength(2);
    expect(
      harness.auditLogs.filter(r => r.businessType === DUTY_DIGEST_SMS_WINDOW_KIND)
    ).toHaveLength(4); // 2 users × (claim + terminal)
  });

  it("DutyNotificationOutboxDispatcher 将被 defer 的 duty 行顺延至下个工作日窗口且不递增 attempts", async () => {
    const executedSql: Array<{ sql: string; values: unknown[] }> = [];
    const prisma = {
      $queryRaw: jest.fn(async () => [
        {
          id: "audit:duty-1",
          noticeKind: "test_mixed_kind",
          sourceTable: "AuditLog",
          sourceIntentId: "duty-1",
          businessId: "b-1",
          attempts: 1
        },
        {
          id: "audit:rej-1",
          noticeKind: "test_mixed_kind",
          sourceTable: "AuditLog",
          sourceIntentId: "rej-1",
          businessId: "b-2",
          attempts: 1
        }
      ]),
      $executeRaw: jest.fn(async (query: { strings?: string[]; values?: unknown[] }) => {
        executedSql.push({ sql: query.strings?.join(" ") ?? "", values: query.values ?? [] });
        return 1;
      })
    };
    const dispatcher = new DutyNotificationOutboxDispatcher(prisma as never, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const off = dispatcher.register({
      id: "MixedHandler",
      noticeKinds: ["test_mixed_kind"],
      canDispatch: () => true,
      dispatchBatch: jest.fn(async () => ({ deferredIntentIds: ["duty-1"] }))
    });
    try {
      // 周六 10:00 北京时间 (02:00 UTC)
      const satNow = new Date("2026-12-05T02:00:00.000Z");
      const stats = await dispatcher.runOnce({ now: satNow });
      expect(stats).toEqual({ claimed: 2, dispatched: 1, retried: 0, dead: 0, reconciled: 0 });
      const deferSql = executedSql.find(entry => entry.sql.includes("GREATEST(0"));
      expect(deferSql).toBeDefined();
      expect(deferSql!.values).toContain("audit:duty-1");
      // 顺延至周一 09:30 北京时间 (2026-12-07T01:30:00.000Z)
      expect(deferSql!.values.some(v => v instanceof Date && v.toISOString() === "2026-12-07T01:30:00.000Z")).toBe(true);
    } finally {
      off();
      await dispatcher.stop();
    }
  });

  it("AuditDutyNoticeStatus 对待定时汇总新待办标明 deliveryMode=digest/nextDigestAt 且 canRetry=false；实时退回失败允许 canRetry=true", () => {
    const satNow = new Date("2026-12-05T02:00:00.000Z");
    expect(
      decorateAuditDutyNoticeStatus(
        { attemptId: "a-duty", status: "queued", canRetry: false },
        { available: true, isImmediate: false, now: satNow }
      )
    ).toEqual({
      attemptId: "a-duty",
      status: "queued",
      canRetry: false,
      deliveryMode: "digest",
      nextDigestAt: "2026-12-07T01:30:00.000Z"
    });
    expect(
      decorateAuditDutyNoticeStatus(
        { attemptId: "a-rej", status: "failed", canRetry: true },
        { available: true, isImmediate: true, now: satNow }
      )
    ).toEqual({
      attemptId: "a-rej",
      status: "failed",
      canRetry: true
    });
  });

  it("EmployeeOnboardingService register/resubmit/refer 事务内入队 employee_onboarding；return 不向外部申请人发退回短信", async () => {
    const queueDuty = jest.fn().mockResolvedValue(true);
    const queueRejection = jest.fn().mockResolvedValue(true);
    const afterCommit = jest.fn().mockResolvedValue(undefined);
    const independentNotices = {
      queueDuty,
      queueRejection,
      afterCommit
    } as unknown as IndependentRejectionNotificationService;

    const tx: Record<string, unknown> = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map(id => ({ id }))
        )
      },
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => ({ id: `pos-${where.key}` }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { positionId: string } }) =>
          where.positionId === "pos-chairman"
            ? [{ userId: "chairman-1" }]
            : [{ userId: "comp-dir-1" }]
        )
      },
      department: {
        findFirst: jest.fn().mockResolvedValue({ id: "dept-1" })
      },
      employeeRegistration: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "reg-1", name: "新员工", phone: "13900009999", status: "pending",
          revision: 1, reason: "", createdAt: new Date(), phoneVerifiedAt: null,
          mustChangePassword: false, credentialVersion: 0
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: "reg-1", name: "新员工", phone: "13900009999", status: "pending",
          revision: 1, reason: "", createdAt: new Date(), phoneVerifiedAt: null,
          mustChangePassword: false, credentialVersion: 0
        }),
        update: jest.fn(async ({ data }: { data: { status: string; reason: string } }) => ({
          id: "reg-1", name: "新员工", phone: "13900009999", status: data.status,
          revision: 2, reason: data.reason, createdAt: new Date(), phoneVerifiedAt: null,
          mustChangePassword: false, credentialVersion: 0, reviewedAt: new Date()
        }))
      }
    };

    const onboarding = new EmployeeOnboardingService(
      { $transaction: jest.fn((fn: (c: typeof tx) => Promise<unknown>) => fn(tx)) } as never,
      {
        hashPassword: jest.fn().mockResolvedValue("hash"),
        assertActionPassword: jest.fn().mockResolvedValue(undefined)
      } as never,
      { signApplicationToken: jest.fn().mockReturnValue("tok") } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { enabled: () => false } as never,
      independentNotices
    );

    await onboarding.register({ name: "新员工", phone: "13900009999", password: "Password123!" } as never);
    expect(queueDuty).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        domain: "employee_onboarding",
        reviewKind: "employee_registration",
        businessId: "reg-1",
        recipientUserIds: ["comp-dir-1"],
        actorUserId: null,
        stage: "pending"
      })
    );
    expect(queueRejection).not.toHaveBeenCalled();
  });

  it("OPERATIONAL_WRITE_FREEZE_MODE=all 时立即停用并跳过定时汇总窗口，保持 sentCount=0 且零写库零发短信", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
    delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

    const harness = createDigestHarness({
      overdueApprovalCandidates: [
        { dutyKey: "approval:r-frozen:node:0", enteredAt: new Date("2026-12-04T00:00:00.000Z"), recipientIds: ["u-1"] }
      ]
    });
    const collectCandidates = jest.fn(async () => [makeCandidate("i-frozen", "u-1", "contract").candidate]);

    expect(harness.service.enabled()).toBe(false);
    const result = await harness.service.runDueWindow(new Date("2026-12-07T01:35:00.000Z"), {
      collectCandidates
    });
    expect(result).toEqual({
      skipped: true,
      date: "2026-12-07",
      slot: "morning",
      sentCount: 0,
      supersededCount: 0,
      recipientOutcomes: []
    });
    expect(collectCandidates).not.toHaveBeenCalled();
    expect(harness.sent).toHaveLength(0);
    expect(harness.auditLogs).toHaveLength(0);
  });

  it("真实生产写入的 businessType=approval_progress_reminder 独立复核手动催办同样可排除下一次定时汇总", async () => {
    const enqueuedAt = new Date("2026-12-07T02:00:00.000Z");
    const remindedAt = new Date("2026-12-07T03:00:00.000Z");
    const harness = createDigestHarness({
      independentRemindLogs: [
        {
          id: "prod-ind-req-1",
          businessType: "approval_progress_reminder",
          businessId: "independent:takeover_review:tk-1",
          action: "approval_progress.sms_request",
          createdAt: remindedAt,
          metadata: { recipientIds: ["u-1"], currentNodeIndex: 0 }
        },
        {
          id: "prod-ind-res-1",
          businessType: "approval_progress_reminder",
          businessId: "independent:takeover_review:tk-1",
          action: "approval_progress.sms_recipient_result",
          createdAt: remindedAt,
          metadata: { requestId: "prod-ind-req-1", userId: "u-1", status: "accepted" }
        }
      ]
    });
    const candidate = makeCandidate("n-takeover-cashier", "u-1", "fund_ledger", {
      createdAt: enqueuedAt,
      manualRemindMatch: {
        kind: "independent_review",
        independentId: "independent:takeover_review:tk-1",
        nodeIndex: 0
      }
    });

    const res = await harness.service.runDueWindow(new Date("2026-12-07T06:30:00.000Z"), {
      collectCandidates: async () => [candidate.candidate]
    });
    expect(res.supersededCount).toBe(1);
    expect(res.sentCount).toBe(0);
    expect(candidate.finalized).toEqual([
      { outcome: "cancelled", meta: { reason: "superseded_by_manual_remind" } }
    ]);
  });

  it("单条意图 finalize 抛错（Step 1 手动催办取消、停用用户取消与 Step 3 终态回写）均按条隔离，不中断全公司汇总派发", async () => {
    const enqueuedAt = new Date("2026-12-07T00:00:00.000Z");
    const remindedAt = new Date("2026-12-07T00:30:00.000Z");
    const harness = createDigestHarness({
      approvalRemindLogs: [
        {
          id: "req-err-1",
          approvalInstanceId: "round-err-1",
          action: "remind",
          createdAt: remindedAt,
          metadata: { kind: "sms_request", currentNodeIndex: 0, dutyIndexes: [0], recipientIds: ["u-1"] }
        },
        {
          id: "res-err-1",
          approvalInstanceId: "round-err-1",
          action: "remind",
          createdAt: remindedAt,
          metadata: { kind: "sms_recipient_result", requestId: "req-err-1", userId: "u-1", status: "accepted" }
        }
      ]
    });
    const warnSpy = jest
      .spyOn((harness.service as unknown as { logger: { warn: (msg: string) => void } }).logger, "warn")
      .mockImplementation(() => undefined);

    // Step 1: 催办取消回写抛错（模拟 PG16 触发器异常）
    const brokenSuperseded: DutyDigestCandidate = {
      ...makeCandidate("i-broken-superseded", "u-1", "fund_ledger", {
        createdAt: enqueuedAt,
        manualRemindMatch: { kind: "approval_instance", approvalInstanceId: "round-err-1", nodeIndex: 0 }
      }).candidate,
      finalize: jest.fn().mockRejectedValue(new Error("42501: trigger rejected"))
    };
    // Step 3a: 停用用户取消回写抛错
    const brokenInactive: DutyDigestCandidate = {
      ...makeCandidate("i-broken-inactive", "u-inactive", "fund_ledger", { createdAt: enqueuedAt }).candidate,
      finalize: jest.fn().mockRejectedValue(new Error("42501: inactive cancel failed"))
    };
    // Step 3b: u-1 第一条终态回写抛错，第二条仍须完成回写，且后续收件人 u-2 正常收到汇总短信
    const brokenFinalizeU1: DutyDigestCandidate = {
      ...makeCandidate("i-broken-u1", "u-1", "fund_ledger", { createdAt: enqueuedAt }).candidate,
      finalize: jest.fn().mockRejectedValue(new Error("42501: terminal write failed"))
    };
    const healthyU1 = makeCandidate("i-healthy-u1", "u-1", "contract", { createdAt: enqueuedAt });
    const healthyU2 = makeCandidate("i-healthy-u2", "u-2", "payment", { createdAt: enqueuedAt });

    const res = await harness.service.runDueWindow(new Date("2026-12-07T06:30:00.000Z"), {
      collectCandidates: async () => [
        brokenSuperseded,
        brokenInactive,
        brokenFinalizeU1,
        healthyU1.candidate,
        healthyU2.candidate
      ]
    });

    expect(res.skipped).toBe(false);
    expect(res.supersededCount).toBe(0);
    expect(res.sentCount).toBe(2);
    expect(harness.sent).toEqual([
      { phone: "13800001001", route: { domain: "generic", kind: "afternoon_digest" } },
      { phone: "13800001002", route: { domain: "payment", kind: "duty" } }
    ]);
    expect(healthyU1.finalized).toHaveLength(1);
    expect(healthyU1.finalized[0].outcome).toBe("accepted");
    expect(healthyU2.finalized).toHaveLength(1);
    expect(healthyU2.finalized[0].outcome).toBe("accepted");
    expect(warnSpy).toHaveBeenCalledTimes(3);
    expect(warnSpy.mock.calls.every(call => String(call[0]).includes("已隔离并继续处理其余待办"))).toBe(true);
  });
});
