import type { AuditLog } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import type { ApprovalSmsService, SmsOutcome } from "./approval-sms.service";
import type { ApprovalSmsRoute } from "./approval-sms-template-routing";
import {
  INDEPENDENT_REJECTION_NOTIFICATION_KIND,
  IndependentRejectionNotificationService
} from "./independent-rejection-notification.service";

function createSyntheticStore(options?: {
  users?: Record<string, { isActive: boolean; phone: string }>;
  signedSettlements?: Record<string, { state: string }>;
}) {
  const auditLogs: AuditLog[] = [];
  const users = options?.users ?? {
    "user-applicant": { isActive: true, phone: "13800000001" },
    "user-director-1": { isActive: true, phone: "13800000002" },
    "user-director-2": { isActive: true, phone: "13800000003" },
    "user-inactive": { isActive: false, phone: "13800000004" }
  };
  const signedSettlements = options?.signedSettlements ?? {
    "ss-1": { state: "pending_review" },
    "ss-done": { state: "confirmed" }
  };

  const client: Record<string, unknown> = {
    $executeRaw: jest.fn(async () => 0),
    $queryRaw: jest.fn(async () =>
      auditLogs.filter(
        row =>
          row.businessType === INDEPENDENT_REJECTION_NOTIFICATION_KIND &&
          row.action === "queued" &&
          !auditLogs.some(
            outcome =>
              outcome.businessType === INDEPENDENT_REJECTION_NOTIFICATION_KIND &&
              (outcome.metadata as Record<string, unknown> | null)?.intentId === row.id
          )
      )
    ),
    $transaction: jest.fn(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client)),
    auditLog: {
      createMany: jest.fn(async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const item of data) {
          const exists = auditLogs.some(row => row.id === item.id);
          if (exists && skipDuplicates) continue;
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
          count++;
        }
        return { count };
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditLogs.find(row => where.id.in.includes(row.id)) ?? null
      ),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditLogs.filter(row => where.id.in.includes(row.id))
      ),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        auditLogs.find(row => row.id === where.id) ?? null
      )
    },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
    },
    signedContractSettlement: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => signedSettlements[where.id] ?? null)
    }
  };

  return { client, auditLogs, users, signedSettlements };
}

describe("IndependentRejectionNotificationService（独立审核退回与已签结算通知）", () => {
  it("退回通知按确定性键去重、跳过自我退回，并按业务大类路由到对应退回模板", async () => {
    const store = createSyntheticStore();
    const sent: Array<{ phone: string; route: ApprovalSmsRoute }> = [];
    const sms = {
      available: () => true,
      sendForRoute: jest.fn(async (phone: string, route: ApprovalSmsRoute): Promise<SmsOutcome> => {
        sent.push({ phone, route });
        return { status: "accepted", message: "ok", receipt: "serial-1" };
      })
    } as unknown as ApprovalSmsService;
    const service = new IndependentRejectionNotificationService(store.client as unknown as PrismaService, sms);

    // 自我退回不入队
    expect(
      await service.queueRejection(store.client as never, {
        domain: "payment",
        reviewKind: "spot_procurement_payment",
        businessId: "sp-1",
        recipientUserId: "actor-1",
        actorUserId: "actor-1",
        eventKey: "round-1:reject"
      })
    ).toBe(false);

    // 正常入队 + 同键重复调用幂等
    expect(
      await service.queueRejection(store.client as never, {
        domain: "payment",
        reviewKind: "spot_procurement_payment",
        businessId: "sp-1",
        recipientUserId: "user-applicant",
        actorUserId: "actor-1",
        eventKey: "round-1:reject"
      })
    ).toBe(true);
    expect(
      await service.queueRejection(store.client as never, {
        domain: "payment",
        reviewKind: "spot_procurement_payment",
        businessId: "sp-1",
        recipientUserId: "user-applicant",
        actorUserId: "actor-1",
        eventKey: "round-1:reject"
      })
    ).toBe(false);

    await service.afterCommit();
    expect(sent).toEqual([{ phone: "13800000001", route: { domain: "payment", kind: "rejected" } }]);
    // 再次派发不会重复发送
    await service.afterCommit();
    expect(sent).toHaveLength(1);
  });

  it("默认汇总模式下新待办 afterCommit 不立即外发，由定时汇总核验有效候选并自动取消已办结/停用；关闭汇总时可回退即时发送", async () => {
    const originalDigest = process.env.APPROVAL_SMS_DIGEST_ENABLED;
    try {
      delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
      const store = createSyntheticStore();
      const sent: Array<{ phone: string; route: ApprovalSmsRoute }> = [];
      const sms = {
        available: () => true,
        sendForRoute: jest.fn(async (phone: string, route: ApprovalSmsRoute): Promise<SmsOutcome> => {
          sent.push({ phone, route });
          return { status: "accepted", message: "ok", receipt: "serial-2" };
        })
      } as unknown as ApprovalSmsService;
      const service = new IndependentRejectionNotificationService(store.client as unknown as PrismaService, sms);

      await service.queueDuty(store.client as never, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: "ss-1",
        recipientUserIds: ["user-director-1", "user-director-1", "user-inactive"],
        actorUserId: "user-applicant",
        eventKey: "submit:1"
      });
      await service.queueDuty(store.client as never, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: "ss-done",
        recipientUserIds: ["user-director-2"],
        actorUserId: "user-applicant",
        eventKey: "submit:1"
      });

      // 默认开启工作日汇总：afterCommit 绝不立即外发 duty 新待办
      await service.afterCommit();
      expect(sent).toEqual([]);

      // 汇总窗口实时核验：有效待办返回候选（domain=settlement），停用/已办结标 cancelled
      const candidates = await (service as unknown as { collectDigestCandidates(): Promise<Array<{ recipientId: string; domain: string }>> }).collectDigestCandidates();
      expect(candidates).toHaveLength(1);
      expect(candidates[0]).toMatchObject({ recipientId: "user-director-1", domain: "settlement" });
      const cancelled = store.auditLogs.filter(row => row.action === "cancelled");
      expect(cancelled).toHaveLength(2);

      // 显式关闭汇总模式（APPROVAL_SMS_DIGEST_ENABLED=false）：恢复即时发送兼容
      process.env.APPROVAL_SMS_DIGEST_ENABLED = "false";
      await service.afterCommit();
      expect(sent).toEqual([{ phone: "13800000002", route: { domain: "settlement", kind: "duty" } }]);
    } finally {
      if (originalDigest === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
      else process.env.APPROVAL_SMS_DIGEST_ENABLED = originalDigest;
    }
  });

  it("兼容接管出纳待填 reviewKind 与旧 stage=cashier，并补齐 signed_settlement 与 takeover_correction 的去重匹配", async () => {
    const store = createSyntheticStore();
    (store.client as Record<string, unknown>).contractTakeover = {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "tk-cashier" ? { takeoverStatus: "pending_cashier" } : null
      )
    };
    (store.client as Record<string, unknown>).contractTakeoverCorrection = {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "tk-corr-live" ? { status: "submitted" } : { status: "applied" }
      )
    };
    const sms = {
      available: () => true,
      sendForRoute: jest.fn(async () => ({ status: "accepted", message: "ok" }))
    } as unknown as ApprovalSmsService;
    const service = new IndependentRejectionNotificationService(store.client as unknown as PrismaService, sms);

    await service.queueDuty(store.client as never, {
      domain: "fund_ledger",
      reviewKind: "contract_simple_takeover_cashier",
      businessId: "tk-cashier",
      recipientUserIds: ["user-director-1"],
      actorUserId: "user-applicant",
      eventKey: "submit:cashier",
      stage: "cashier"
    });
    await service.queueDuty(store.client as never, {
      domain: "fund_ledger",
      reviewKind: "contract_simple_takeover_finance",
      businessId: "tk-cashier",
      recipientUserIds: ["user-director-2"],
      actorUserId: "user-applicant",
      eventKey: "legacy:cashier",
      stage: "cashier"
    });
    await service.queueDuty(store.client as never, {
      domain: "settlement",
      reviewKind: "signed_settlement",
      businessId: "ss-1",
      recipientUserIds: ["user-director-1"],
      actorUserId: "user-applicant",
      eventKey: "submit:ss"
    });
    await service.queueDuty(store.client as never, {
      domain: "fund_ledger",
      reviewKind: "takeover_correction",
      businessId: "tk-corr-live",
      recipientUserIds: ["user-director-1"],
      actorUserId: "user-applicant",
      eventKey: "submit:corr-live"
    });
    await service.queueDuty(store.client as never, {
      domain: "fund_ledger",
      reviewKind: "takeover_correction",
      businessId: "tk-corr-done",
      recipientUserIds: ["user-director-1"],
      actorUserId: "user-applicant",
      eventKey: "submit:corr-done"
    });

    const candidates = await (
      service as unknown as {
        collectDigestCandidates(): Promise<
          Array<{ recipientId: string; manualRemindMatch?: { kind: string; independentId?: string; nodeIndex?: number } }>
        >;
      }
    ).collectDigestCandidates();

    expect(candidates).toHaveLength(4);
    expect(candidates.map((c) => c.manualRemindMatch)).toEqual(
      expect.arrayContaining([
        { kind: "independent_review", independentId: "independent:takeover_review:tk-cashier", nodeIndex: 0 },
        { kind: "independent_review", independentId: "independent:signed_contract_settlement:ss-1", nodeIndex: 0 },
        { kind: "independent_review", independentId: "independent:takeover_correction:tk-corr-live", nodeIndex: 0 }
      ])
    );
    expect(store.auditLogs.some((row) => row.businessId === "tk-corr-done" && row.action === "cancelled")).toBe(true);
  });
});
