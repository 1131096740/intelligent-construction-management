import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { ApprovalProgressService } from "./approval-progress.service";
import { ApprovalSmsService } from "./approval-sms.service";
import {
  DUTY_DIGEST_SMS_WINDOW_KIND,
  DutyDigestSmsService
} from "./duty-digest-sms.service";
import {
  DutyNotificationOutboxDispatcher,
  resetDutyNotificationOutboxDispatcherForTest
} from "./duty-notification-outbox-dispatcher";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import {
  INDEPENDENT_REJECTION_NOTIFICATION_KIND,
  IndependentRejectionNotificationService
} from "./independent-rejection-notification.service";
import {
  OVERDUE_TIER_CONSUMED_KIND,
  OverdueDutySmsService
} from "./overdue-duty-sms.service";

const runtimeUrl = process.env.ISSUE715_PG16_DATABASE_URL?.trim();
const ownerUrl = process.env.ISSUE715_PG16_OWNER_DATABASE_URL?.trim() || runtimeUrl;
const pg = runtimeUrl ? test : test.skip;

function assertLocalDisposableUrl(raw: string) {
  const url = new URL(raw);
  expect(url.hostname).toBe("127.0.0.1");
  expect(url.pathname).toBe("/jiangkong_issue715_sms");
  expect(process.env.NODE_ENV).toBe("test");
}

function configure715SmsEnv() {
  Object.assign(process.env, {
    APPROVAL_SMS_ENABLED: "true",
    APPROVAL_SMS_DIGEST_ENABLED: "true",
    APPROVAL_SMS_DIGEST_WINDOWS: "09:30,14:30",
    APPROVAL_SMS_DIGEST_WEEKDAYS_ONLY: "true",
    APPROVAL_SMS_DIGEST_GRACE_MINUTES: "60",
    APPROVAL_SMS_OVERDUE_ENABLED: "true",
    APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS: "24,72,144",
    APPROVAL_SMS_SECRET_ID: "pg715-test-id",
    APPROVAL_SMS_SECRET_KEY: "pg715-test-key",
    APPROVAL_SMS_APP_ID: "pg715-app",
    APPROVAL_SMS_SIGN_NAME: "本地测试签名",
    APPROVAL_SMS_REGION: "ap-guangzhou",
    APPROVAL_SMS_GENERIC_TEMPLATE_ID: "tpl-generic-duty",
    APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "tpl-contract-duty",
    APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID: "tpl-settlement-duty",
    APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: "tpl-payment-duty",
    APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID: "tpl-procurement-duty",
    APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID: "tpl-expense-duty",
    APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID: "tpl-fund-duty",
    APPROVAL_SMS_TEMPLATE_PAYMENT_EXECUTION_DUTY_ID: "tpl-pay-exec-duty",
    APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_DUTY_ID: "tpl-seal-archive-duty",
    APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_DUTY_ID: "tpl-onboarding-duty",
    APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID: "tpl-contract-rej",
    APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID: "tpl-settlement-rej",
    APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID: "tpl-payment-rej",
    APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID: "tpl-procurement-rej",
    APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID: "tpl-expense-rej",
    APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID: "tpl-fund-rej",
    APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID: "tpl-generic-rej",
    APPROVAL_SMS_TEMPLATE_OVERDUE_ID: "tpl-overdue",
    APPROVAL_SMS_TEMPLATE_MORNING_DIGEST_ID: "tpl-morning-digest",
    APPROVAL_SMS_TEMPLATE_AFTERNOON_DIGEST_ID: "tpl-afternoon-digest",
    APPROVAL_SMS_TEMPLATE_OVERDUE_WITH_NEW_ID: "tpl-overdue-with-new",
    APPROVAL_SMS_TEMPLATE_CONTRACT_REMIND_ID: "tpl-contract-remind",
    APPROVAL_SMS_TEMPLATE_SETTLEMENT_REMIND_ID: "tpl-settlement-remind",
    APPROVAL_SMS_TEMPLATE_PAYMENT_REMIND_ID: "tpl-payment-remind",
    APPROVAL_SMS_TEMPLATE_PROCUREMENT_REMIND_ID: "tpl-procurement-remind",
    APPROVAL_SMS_TEMPLATE_EXPENSE_REMIND_ID: "tpl-expense-remind",
    APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REMIND_ID: "tpl-fund-remind",
    APPROVAL_SMS_TEMPLATE_SEAL_ARCHIVE_REMIND_ID: "tpl-seal-archive-remind",
    APPROVAL_SMS_TEMPLATE_EMPLOYEE_ONBOARDING_REMIND_ID: "tpl-onboarding-remind",
    APPROVAL_SMS_TEMPLATE_GENERIC_REMIND_ID: "tpl-generic-remind"
  });
}

describe("#715 真实 PostgreSQL 16 受限角色定时汇总、超期合流、咨询锁幂等与 Outbox 触发器验收", () => {
  const originalEnv = { ...process.env };
  let ownerDb: PrismaClient | undefined;
  let runtimeDb: PrismaClient | undefined;

  beforeAll(async () => {
    if (!runtimeUrl || !ownerUrl) return;
    assertLocalDisposableUrl(runtimeUrl);
    assertLocalDisposableUrl(ownerUrl);
    ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    runtimeDb = new PrismaClient({ datasources: { db: { url: runtimeUrl } } });
    await ownerDb.$connect();
    await runtimeDb.$connect();
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
    if (runtimeDb) {
      await resetDutyNotificationOutboxDispatcherForTest(runtimeDb);
    }
  });

  afterAll(async () => {
    await runtimeDb?.$disconnect();
    await ownerDb?.$disconnect();
  });

  pg("受限角色 jiangkong_runtime 验证事务入队/回滚、快慢双轨 Outbox 顺延与触发器联动、并发咨询锁幂等、unknown/failed 语义", async () => {
    configure715SmsEnv();
    const db = runtimeDb as unknown as PrismaService;
    const seed = ownerDb!;

    // 1. 校验运行时受限角色身份
    const [identity] = await runtimeDb!.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; is_db_owner: boolean }>
    >`
      SELECT
        current_user,
        r.rolsuper,
        (d.datdba = r.oid) AS is_db_owner
      FROM pg_roles r
      JOIN pg_database d ON d.datname = current_database()
      WHERE r.rolname = current_user
    `;
    expect(identity.rolsuper).toBe(false);
    expect(identity.is_db_owner).toBe(false);

    // 2. 拦截 global.fetch（零真实网络外发）
    const sentPayloads: Array<{ phone: string; templateId: string; params: unknown[] }> = [];
    const nextBehaviorByPhone = new Map<string, "ok" | "fail" | "timeout">();
    jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        PhoneNumberSet: string[];
        TemplateId: string;
        TemplateParamSet: unknown[];
      };
      const phone = body.PhoneNumberSet[0] ?? "";
      sentPayloads.push({ phone, templateId: body.TemplateId, params: body.TemplateParamSet });
      const mode = nextBehaviorByPhone.get(phone) ?? "ok";
      if (mode === "fail") {
        nextBehaviorByPhone.delete(phone);
        return new Response(
          JSON.stringify({ Response: { Error: { Code: "FailedOperation", Message: "sim-failed" } } })
        );
      }
      if (mode === "timeout") {
        nextBehaviorByPhone.delete(phone);
        throw new Error("simulated-timeout");
      }
      return new Response(
        JSON.stringify({
          Response: {
            SendStatusSet: [{ Code: "Ok", PhoneNumber: phone, SerialNo: `pg715-${sentPayloads.length}` }]
          }
        })
      );
    });

    const sms = new ApprovalSmsService();
    const notifier = new IndependentRejectionNotificationService(db, sms);
    const independentProgress = new IndependentApprovalProgressService(db, sms);
    const approvalProgress = new ApprovalProgressService(db, sms, independentProgress);
    const overdue = new OverdueDutySmsService(db, sms, approvalProgress, independentProgress);
    const digest = new DutyDigestSmsService(db, sms, overdue);

    // 3. 准备隔离虚构基础数据
    const project = await seed.project.create({
      data: { name: "合成715汇总项目", code: `P715-${randomUUID().slice(0, 8)}`, isActive: true }
    });
    const applicant = await seed.user.create({
      data: { name: "合成申请人", phone: "13900007151", isActive: true }
    });
    const director = await seed.user.create({
      data: { name: "合成合同主管", phone: "13900007152", isActive: true }
    });
    const compDirector = await seed.user.create({
      data: { name: "合成综合主管", phone: "13900007153", isActive: true }
    });
    const financeFailUser = await seed.user.create({
      data: { name: "合成财务失败用户", phone: "13900007154", isActive: true }
    });
    const financeUnknownUser = await seed.user.create({
      data: { name: "合成财务未知用户", phone: "13900007155", isActive: true }
    });

    const posContract = await seed.position.upsert({
      where: { key: "contract_director" },
      create: { key: "contract_director", name: "合同部主管" },
      update: {}
    });
    const posComp = await seed.position.upsert({
      where: { key: "comprehensive_director" },
      create: { key: "comprehensive_director", name: "综合部主管" },
      update: {}
    });
    const posFinance = await seed.position.upsert({
      where: { key: "finance_director" },
      create: { key: "finance_director", name: "财务主管" },
      update: {}
    });
    await seed.userPosition.createMany({
      data: [
        { userId: director.id, positionId: posContract.id, projectId: project.id },
        { userId: compDirector.id, positionId: posComp.id, projectId: null },
        { userId: financeFailUser.id, positionId: posFinance.id, projectId: null },
        { userId: financeUnknownUser.id, positionId: posFinance.id, projectId: null }
      ]
    });

    // 4. 验证事务回滚：AuditLog 与 DutyNotificationOutbox 均 0 残留
    const rbBizId = `rb715-${randomUUID()}`;
    await expect(
      db.$transaction(async tx => {
        await notifier.queueDuty(tx, {
          domain: "settlement",
          reviewKind: "signed_settlement",
          businessId: rbBizId,
          recipientUserIds: [director.id],
          actorUserId: applicant.id,
          eventKey: "rb"
        });
        throw new Error("FORCE_ROLLBACK_715");
      })
    ).rejects.toThrow("FORCE_ROLLBACK_715");
    expect(await db.auditLog.count({ where: { businessId: rbBizId } })).toBe(0);
    const rbOutbox = await runtimeDb!.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt FROM public."DutyNotificationOutbox" WHERE "businessId" = ${rbBizId}
    `;
    expect(Number(rbOutbox[0].cnt)).toBe(0);

    // 5. 快慢双轨分流 + DutyNotificationOutbox 触发器联动
    const signedPending = await seed.signedContractSettlement.create({
      data: {
        projectId: project.id,
        contractKind: "downstream",
        contractId: `c715-${randomUUID()}`,
        ownerUserId: applicant.id,
        number: "JS-715-001",
        state: "pending_review",
        revision: 1,
        submittedAt: new Date("2026-12-11T00:00:00.000Z") // 到 2026-12-14 周一 09:30 已超期 > 72h
      }
    });
    const onboardingApp = await seed.employeeRegistration.create({
      data: {
        name: "合成新员工715",
        phone: "13900007199",
        passwordHash: "synthetic-hash",
        status: "pending",
        revision: 1,
        createdAt: new Date("2026-12-13T12:00:00.000Z") // 周日晚提交，周一 09:30 未满 24h（仅新待办非超期）
      }
    });
    const rejBizId = `rej715-${randomUUID()}`;

    await db.$transaction(async tx => {
      // 实时退回意图 -> 必须立刻发送
      await notifier.queueRejection(tx, {
        domain: "payment",
        reviewKind: "payment_request",
        businessId: rejBizId,
        recipientUserId: applicant.id,
        actorUserId: director.id,
        eventKey: "reject-1"
      });
      // 新待办意图 1：合同主管的已签结算（同时还有超期！）
      await notifier.queueDuty(tx, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: signedPending.id,
        recipientUserIds: [director.id],
        actorUserId: applicant.id,
        eventKey: "submit:1"
      });
      // 新待办意图 2：综合主管的员工入职审核（单领域精准 employee_onboarding）
      await notifier.queueDuty(tx, {
        domain: "employee_onboarding",
        reviewKind: "employee_registration",
        businessId: onboardingApp.id,
        recipientUserIds: [compDirector.id],
        actorUserId: null,
        eventKey: "submit:rev:1",
        stage: "pending"
      });
    });

    // 通过统一 DutyNotificationOutboxDispatcher 在周六 10:00 触发一次：
    // - 退回意图立刻外发并标 dispatched
    // - 两条 duty 意图绝不外发，Outbox 顺延至周一 09:30 且 attempts=0
    const dispatcher = new DutyNotificationOutboxDispatcher(runtimeDb!, {
      enablePgListen: false,
      startupJitterMs: 0
    });
    const offHandler = dispatcher.register({
      id: "IndependentRejectionNotificationService",
      noticeKinds: [INDEPENDENT_REJECTION_NOTIFICATION_KIND],
      canDispatch: () => sms.available(),
      dispatchBatch: (k, ids) =>
        (notifier as unknown as {
          dispatchOutboxBatch(kind: string, intentIds: readonly string[]): Promise<{ deferredIntentIds?: readonly string[] }>;
        }).dispatchOutboxBatch(k, ids),
      collectDigestCandidates: () =>
        (notifier as unknown as {
          collectDigestCandidates(): Promise<readonly import("./duty-notification-outbox-dispatcher").DutyDigestCandidate[]>;
        }).collectDigestCandidates()
    });

    try {
      const satNow = new Date("2026-12-12T02:00:00.000Z"); // 2026-12-12 周六 10:00 北京时间
      const tickStats = await dispatcher.runOnce({ now: satNow });
      expect(tickStats.claimed).toBe(3);
      expect(tickStats.dispatched).toBe(1); // 仅退回 1 条即时派发
      expect(sentPayloads).toEqual([
        { phone: "+8613900007151", templateId: "tpl-payment-rej", params: [] }
      ]);

      // 核实两条 duty 的 Outbox 行被顺延至周一 09:30 (2026-12-14T01:30:00.000Z)，attempts=0，status='pending'
      const deferredOutbox = await runtimeDb!.$queryRaw<
        Array<{ businessId: string; status: string; attempts: number; nextAttemptAt: Date }>
      >`
        SELECT "businessId", "status", "attempts", "nextAttemptAt"
        FROM public."DutyNotificationOutbox"
        WHERE "businessId" IN (${signedPending.id}, ${onboardingApp.id})
        ORDER BY "businessId"
      `;
      expect(deferredOutbox).toHaveLength(2);
      for (const row of deferredOutbox) {
        expect(row.status).toBe("pending");
        expect(row.attempts).toBe(0);
        expect(row.nextAttemptAt.toISOString()).toBe("2026-12-14T01:30:00.000Z");
      }

      // 6. 周六 09:30 汇总窗口静音不发
      const satDigest = await digest.runDueWindow(new Date("2026-12-12T01:30:00.000Z"), {
        collectCandidates: now => dispatcher.collectDigestCandidates(now)
      });
      expect(satDigest.skipped).toBe(true);
      expect(sentPayloads).toHaveLength(1);

      // 7. 增加两名分别用于测试 failed 不消费超期档位 与 unknown 不重发 的超期审批实例
      const quotaFile = await seed.fileObject.create({
        data: {
          bucket: "issue715-synthetic",
          objectKey: `issue715-${randomUUID()}.pdf`,
          originalName: "合成715附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          contentSha256: "c".repeat(64),
          uploadedByUserId: applicant.id,
          storageStatus: "active"
        }
      });
      const quotaFail = await seed.projectFinancingQuota.create({
        data: {
          projectId: project.id,
          requestedByUserId: applicant.id,
          requestedByRoleKey: "project_manager",
          amountCents: 100000n,
          attachmentFileId: quotaFile.id,
          reason: "合成715失败超期",
          status: "approval_pending"
        }
      });
      const quotaFile2 = await seed.fileObject.create({
        data: {
          bucket: "issue715-synthetic",
          objectKey: `issue715-${randomUUID()}.pdf`,
          originalName: "合成715附件2.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128,
          contentSha256: "d".repeat(64),
          uploadedByUserId: applicant.id,
          storageStatus: "active"
        }
      });
      const quotaUnk = await seed.projectFinancingQuota.create({
        data: {
          projectId: project.id,
          requestedByUserId: applicant.id,
          requestedByRoleKey: "project_manager",
          amountCents: 100000n,
          attachmentFileId: quotaFile2.id,
          reason: "合成715未知超期",
          status: "approval_pending"
        }
      });
      await seed.approvalInstance.createMany({
        data: [
          {
            flowType: "project_financing_quota.approve",
            businessType: "project_financing_quota",
            businessId: quotaFail.id,
            applicantUserId: applicant.id,
            status: "in_progress",
            currentNodeIndex: 0,
            createdAt: new Date("2026-12-12T00:00:00.000Z"), // 到周一 09:30 已满 49.5h（tier 1）
            frozenNodes: [
              { name: "财务主管", mode: "any", roleKeys: ["finance_director"], candidateUserIds: [financeFailUser.id] }
            ] as Prisma.InputJsonValue
          },
          {
            flowType: "project_financing_quota.approve",
            businessType: "project_financing_quota",
            businessId: quotaUnk.id,
            applicantUserId: applicant.id,
            status: "in_progress",
            currentNodeIndex: 0,
            createdAt: new Date("2026-12-12T00:00:00.000Z"),
            frozenNodes: [
              { name: "财务主管", mode: "any", roleKeys: ["finance_director"], candidateUserIds: [financeUnknownUser.id] }
            ] as Prisma.InputJsonValue
          }
        ]
      });

      nextBehaviorByPhone.set("+8613900007154", "fail");
      nextBehaviorByPhone.set("+8613900007155", "timeout");

      // 8. 周一 09:30 并发触发 2 个独立实例（模拟多实例并发咨询锁幂等！）
      const digest2 = new DutyDigestSmsService(db, sms, overdue);
      const mon0930 = new Date("2026-12-14T01:30:00.000Z");
      const beforeMon = sentPayloads.length;
      await Promise.all([
        digest.runDueWindow(mon0930, { collectCandidates: now => dispatcher.collectDigestCandidates(now) }),
        digest2.runDueWindow(mon0930, { collectCandidates: now => dispatcher.collectDigestCandidates(now) })
      ]);

      const monSent = sentPayloads.slice(beforeMon);
      // 4 名用户每人严格只发送 1 次（绝无并发双发）
      expect(monSent).toHaveLength(4);
      const byPhone = new Map(monSent.map(item => [item.phone, item]));
      // director：既有超期(signedPending)又有新待办 -> overdue_with_new
      expect(byPhone.get("+8613900007152")).toEqual({
        phone: "+8613900007152",
        templateId: "tpl-overdue-with-new",
        params: []
      });
      // compDirector：仅单一新待办(employee_onboarding) -> tpl-onboarding-duty
      expect(byPhone.get("+8613900007153")).toEqual({
        phone: "+8613900007153",
        templateId: "tpl-onboarding-duty",
        params: []
      });
      // financeFailUser & financeUnknownUser：仅超期 -> tpl-overdue
      expect(byPhone.get("+8613900007154")?.templateId).toBe("tpl-overdue");
      expect(byPhone.get("+8613900007155")?.templateId).toBe("tpl-overdue");

      // 9. 验证既有数据库触发器自动把两条已消费的新待办 DutyNotificationOutbox 置为 dispatched！
      const outboxAfterDigest = await runtimeDb!.$queryRaw<Array<{ businessId: string; status: string }>>`
        SELECT "businessId", "status"
        FROM public."DutyNotificationOutbox"
        WHERE "businessId" IN (${signedPending.id}, ${onboardingApp.id})
      `;
      expect(outboxAfterDigest.every(row => row.status === "dispatched")).toBe(true);

      // 10. 验证 failed 不消费超期档位、unknown 消费超期档位且绝不自动重发
      const failConsumed = await db.auditLog.count({
        where: { businessType: OVERDUE_TIER_CONSUMED_KIND, actorUserId: financeFailUser.id }
      });
      const unkConsumed = await db.auditLog.count({
        where: { businessType: OVERDUE_TIER_CONSUMED_KIND, actorUserId: financeUnknownUser.id }
      });
      expect(failConsumed).toBe(0);
      expect(unkConsumed).toBe(1);

      // 次日周二 09:30（设 thresholds = 24, 100, 144 使周二 09:30 仍停留在 tier 1）：
      // - financeFailUser（昨天 failed 未消费 tier 1）重发
      // - compDirector（周日晚提交的入职申请到周二 09:30 首次满 24h 进 tier 1）发送
      // - financeUnknownUser（昨天 unknown 已消费 tier 1）绝不自动重发！
      process.env.APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS = "24,100,144";
      const beforeTue = sentPayloads.length;
      const tueRes = await digest.runDueWindow(new Date("2026-12-15T01:30:00.000Z"), {
        collectCandidates: now => dispatcher.collectDigestCandidates(now)
      });
      const tueSent = sentPayloads.slice(beforeTue);
      expect(tueRes.sentCount).toBe(2);
      expect(tueSent.map(item => item.phone).sort()).toEqual([
        "+8613900007153",
        "+8613900007154"
      ]);
      expect(tueSent.some(item => item.phone === "+8613900007155")).toBe(false);
      expect(tueSent.every(item => item.templateId === "tpl-overdue" && item.params.length === 0)).toBe(true);

      // 11. 验证所有 duty_digest_sms_window 审计日志零手机号泄露
      const windowLogs = await db.auditLog.findMany({
        where: { businessType: DUTY_DIGEST_SMS_WINDOW_KIND }
      });
      expect(windowLogs.length).toBeGreaterThanOrEqual(8);
      const serialized = JSON.stringify(windowLogs);
      for (const phone of ["13900007151", "13900007152", "13900007153", "13900007154", "13900007155"]) {
        expect(serialized).not.toContain(phone);
      }

      process.stdout.write(
        `ISSUE715_PG16_PROOF ${JSON.stringify({
          runtimeRole: identity.current_user,
          rolsuper: identity.rolsuper,
          isDbOwner: identity.is_db_owner,
          rollbackOutboxCount: Number(rbOutbox[0].cnt),
          saturdayImmediateDispatched: tickStats.dispatched,
          saturdayDeferredToMondayCount: deferredOutbox.length,
          mondayConcurrentSentCount: monSent.length,
          outboxTriggerDispatchedAll: outboxAfterDigest.every(r => r.status === "dispatched"),
          failedDidNotConsumeTier: failConsumed === 0,
          unknownConsumedAndNotResent: unkConsumed === 1 && !tueSent.some(item => item.phone === "+8613900007155"),
          totalSimulatedSmsCalls: sentPayloads.length,
          realExternalSends: 0
        })}\n`
      );
    } finally {
      offHandler();
      await dispatcher.stop();
    }
  }, 60_000);
});
