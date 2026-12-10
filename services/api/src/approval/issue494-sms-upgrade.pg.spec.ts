import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { ApprovalProgressService } from "./approval-progress.service";
import { ApprovalSmsService } from "./approval-sms.service";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import {
  INDEPENDENT_REJECTION_NOTIFICATION_KIND,
  IndependentRejectionNotificationService
} from "./independent-rejection-notification.service";
import {
  OVERDUE_DAILY_DIGEST_KIND,
  OVERDUE_TIER_CONSUMED_KIND,
  OverdueDutySmsService
} from "./overdue-duty-sms.service";

const runtimeUrl = process.env.ISSUE494_PG16_DATABASE_URL?.trim();
const ownerUrl = process.env.ISSUE494_PG16_OWNER_DATABASE_URL?.trim() || runtimeUrl;
const pg = runtimeUrl ? test : test.skip;

function assertLocalDisposableUrl(raw: string) {
  const url = new URL(raw);
  expect(url.hostname).toBe("127.0.0.1");
  expect(url.pathname).toBe("/jiangkong_issue494_sms");
  expect(process.env.NODE_ENV).toBe("test");
}

function configureTestSmsEnv() {
  Object.assign(process.env, {
    APPROVAL_SMS_ENABLED: "true",
    APPROVAL_SMS_SECRET_ID: "pg-test-secret-id",
    APPROVAL_SMS_SECRET_KEY: "pg-test-secret-key",
    APPROVAL_SMS_APP_ID: "pg-test-app-id",
    APPROVAL_SMS_SIGN_NAME: "本地测试签名",
    APPROVAL_SMS_REGION: "ap-guangzhou",
    APPROVAL_SMS_GENERIC_TEMPLATE_ID: "tpl-generic-duty",
    APPROVAL_SMS_TEMPLATE_CONTRACT_DUTY_ID: "tpl-contract-duty",
    APPROVAL_SMS_TEMPLATE_SETTLEMENT_DUTY_ID: "tpl-settlement-duty",
    APPROVAL_SMS_TEMPLATE_PAYMENT_DUTY_ID: "tpl-payment-duty",
    APPROVAL_SMS_TEMPLATE_PROCUREMENT_DUTY_ID: "tpl-procurement-duty",
    APPROVAL_SMS_TEMPLATE_EXPENSE_DUTY_ID: "tpl-expense-duty",
    APPROVAL_SMS_TEMPLATE_FUND_LEDGER_DUTY_ID: "tpl-fund-duty",
    APPROVAL_SMS_TEMPLATE_CONTRACT_REJECTED_ID: "tpl-contract-rej",
    APPROVAL_SMS_TEMPLATE_SETTLEMENT_REJECTED_ID: "tpl-settlement-rej",
    APPROVAL_SMS_TEMPLATE_PAYMENT_REJECTED_ID: "tpl-payment-rej",
    APPROVAL_SMS_TEMPLATE_PROCUREMENT_REJECTED_ID: "tpl-procurement-rej",
    APPROVAL_SMS_TEMPLATE_EXPENSE_REJECTED_ID: "tpl-expense-rej",
    APPROVAL_SMS_TEMPLATE_FUND_LEDGER_REJECTED_ID: "tpl-fund-rej",
    APPROVAL_SMS_TEMPLATE_GENERIC_REJECTED_ID: "tpl-generic-rej",
    APPROVAL_SMS_TEMPLATE_OVERDUE_ID: "tpl-overdue",
    APPROVAL_SMS_DIGEST_ENABLED: "false",
    APPROVAL_SMS_OVERDUE_ENABLED: "true",
    APPROVAL_SMS_OVERDUE_SEND_HOUR_MINUTE: "09:30",
    APPROVAL_SMS_OVERDUE_THRESHOLDS_HOURS: "24,72,144"
  });
}

describe("#494 真实 PostgreSQL 16 受限角色事务与短信路由/退回/超期验证（零真实外发）", () => {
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

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await runtimeDb?.$disconnect();
    await ownerDb?.$disconnect();
  });

  pg("受限非属主角色下验证退回/已签结算 outbox 回滚、幂等、失败重试、模板路由与超期三档封顶", async () => {
    configureTestSmsEnv();
    const db = runtimeDb as unknown as PrismaService;
    const seed = ownerDb!;

    // 1. 核实运行时连接确实是非超级用户、非库属主受限角色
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

    // 2. 使用真实 ApprovalSmsService，但拦截 global.fetch（零真实网络外发）
    const sentPayloads: Array<{ phone: string; templateId: string; params: unknown[] }> = [];
    let failNextCall = false;
    jest.spyOn(global, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        PhoneNumberSet: string[];
        TemplateId: string;
        TemplateParamSet: unknown[];
      };
      const phone = body.PhoneNumberSet[0] ?? "";
      sentPayloads.push({ phone, templateId: body.TemplateId, params: body.TemplateParamSet });
      if (failNextCall) {
        failNextCall = false;
        return new Response(JSON.stringify({ Response: { Error: { Code: "FailedOperation", Message: "simulated-fail" } } }));
      }
      return new Response(
        JSON.stringify({
          Response: {
            SendStatusSet: [{ Code: "Ok", PhoneNumber: phone, SerialNo: `sim-${sentPayloads.length}` }]
          }
        })
      );
    });

    const sms = new ApprovalSmsService();
    const rejectionNotifier = new IndependentRejectionNotificationService(db, sms);
    const independentProgress = new IndependentApprovalProgressService(db, sms);
    const approvalProgress = new ApprovalProgressService(db, sms, independentProgress);
    const overdueService = new OverdueDutySmsService(db, sms, approvalProgress, independentProgress);

    // 3. 用 owner 准备隔离虚构基础数据（项目、岗位、合同员、合同部主管、财务主管、待审流程与已签结算）
    const project = await seed.project.create({
      data: { name: "合成494短信项目", code: `P494-${randomUUID().slice(0, 8)}`, isActive: true }
    });
    const applicant = await seed.user.create({
      data: { name: "合成申请人", phone: "13900000491", isActive: true }
    });
    const director = await seed.user.create({
      data: { name: "合成合同主管", phone: "13900000492", isActive: true }
    });
    const financeDirector = await seed.user.create({
      data: { name: "合成财务主管", phone: "13900000493", isActive: true }
    });

    const posContractDirector = await seed.position.upsert({
      where: { key: "contract_director" },
      create: { key: "contract_director", name: "合同部主管" },
      update: {}
    });
    const posFinanceDirector = await seed.position.upsert({
      where: { key: "finance_director" },
      create: { key: "finance_director", name: "财务主管" },
      update: {}
    });
    await seed.userPosition.create({
      data: { userId: director.id, positionId: posContractDirector.id, projectId: project.id }
    });
    await seed.userPosition.create({
      data: { userId: financeDirector.id, positionId: posFinanceDirector.id, projectId: null }
    });

    // 4. 验证事务回滚不留痕
    const rollbackBusinessId = `rb-${randomUUID()}`;
    await expect(
      db.$transaction(async tx => {
        await rejectionNotifier.queueRejection(tx, {
          domain: "payment",
          reviewKind: "spot_procurement_payment",
          businessId: rollbackBusinessId,
          recipientUserId: applicant.id,
          actorUserId: financeDirector.id,
          eventKey: "rb-1"
        });
        throw new Error("FORCE_ROLLBACK_494");
      })
    ).rejects.toThrow("FORCE_ROLLBACK_494");
    const afterRollbackCount = await db.auditLog.count({
      where: { businessType: INDEPENDENT_REJECTION_NOTIFICATION_KIND, businessId: rollbackBusinessId }
    });
    expect(afterRollbackCount).toBe(0);

    // 5. 验证退回通知入队幂等、失败可重试、模板路由精确到对应退回模板且 TemplateParamSet=[]
    const transferId = `tr-${randomUUID()}`;
    await db.$transaction(async tx => {
      const first = await rejectionNotifier.queueRejection(tx, {
        domain: "fund_ledger",
        reviewKind: "company_transfer",
        businessId: transferId,
        recipientUserId: applicant.id,
        actorUserId: financeDirector.id,
        eventKey: "round-1"
      });
      const dup = await rejectionNotifier.queueRejection(tx, {
        domain: "fund_ledger",
        reviewKind: "company_transfer",
        businessId: transferId,
        recipientUserId: applicant.id,
        actorUserId: financeDirector.id,
        eventKey: "round-1"
      });
      expect(first).toBe(true);
      expect(dup).toBe(false);
    });

    failNextCall = true;
    await rejectionNotifier.afterCommit();
    const failedStatus = await rejectionNotifier.status(transferId, applicant.id);
    expect(failedStatus?.status).toBe("failed");
    expect(failedStatus?.canRetry).toBe(true);

    const retriedStatus = await rejectionNotifier.retry(transferId, applicant.id, failedStatus!.attemptId);
    expect(retriedStatus.status).toBe("accepted");
    expect(retriedStatus.canRetry).toBe(false);
    expect(sentPayloads.slice(0, 2)).toEqual([
      { phone: "+8613900000491", templateId: "tpl-fund-rej", params: [] },
      { phone: "+8613900000491", templateId: "tpl-fund-rej", params: [] }
    ]);

    // 6. 验证新已签结算：提交待复核发结算待办模板；已确认的结算不发送（自动取消）
    const signedPending = await seed.signedContractSettlement.create({
      data: {
        projectId: project.id,
        contractKind: "downstream",
        contractId: `c-${randomUUID()}`,
        ownerUserId: applicant.id,
        number: "JS-494-001",
        state: "pending_review",
        revision: 2,
        submittedAt: new Date("2026-12-01T00:00:00.000Z")
      }
    });
    const signedConfirmed = await seed.signedContractSettlement.create({
      data: {
        projectId: project.id,
        contractKind: "downstream",
        contractId: `c-${randomUUID()}`,
        ownerUserId: applicant.id,
        number: "JS-494-002",
        state: "confirmed",
        revision: 2,
        submittedAt: new Date("2026-12-01T00:00:00.000Z")
      }
    });
    await db.$transaction(async tx => {
      await rejectionNotifier.queueDuty(tx, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: signedPending.id,
        recipientUserIds: [director.id, director.id],
        actorUserId: applicant.id,
        eventKey: "submit:2"
      });
      await rejectionNotifier.queueDuty(tx, {
        domain: "settlement",
        reviewKind: "signed_settlement",
        businessId: signedConfirmed.id,
        recipientUserIds: [director.id],
        actorUserId: applicant.id,
        eventKey: "submit:2"
      });
    });
    const beforeSettlementCount = sentPayloads.length;
    await rejectionNotifier.afterCommit();
    expect(sentPayloads.slice(beforeSettlementCount)).toEqual([
      { phone: "+8613900000492", templateId: "tpl-settlement-duty", params: [] }
    ]);

    // 7. 验证真实 PG16 超期自动催办：包含已签结算 + 审批实例，按人每日合并 1 条，24h/72h/144h 三档封顶，周末 09:30 照常执行
    // 同时再造一条在途的垫资额度审批（已停留超过 24h，待财务主管处理）与一条已驳回的审批（验证不催被驳回发起人）
    const quotaFile = await seed.fileObject.create({
      data: {
        bucket: "issue494-synthetic",
        objectKey: `issue494-${randomUUID()}.pdf`,
        originalName: "合成垫资附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 256,
        contentSha256: "b".repeat(64),
        uploadedByUserId: applicant.id,
        storageStatus: "active"
      }
    });
    const quota = await seed.projectFinancingQuota.create({
      data: {
        projectId: project.id,
        requestedByUserId: applicant.id,
        requestedByRoleKey: "project_manager",
        amountCents: 100000n,
        attachmentFileId: quotaFile.id,
        reason: "合成494超期垫资额度",
        status: "approval_pending"
      }
    });
    await seed.approvalInstance.create({
      data: {
        flowType: "project_financing_quota.approve",
        businessType: "project_financing_quota",
        businessId: quota.id,
        applicantUserId: applicant.id,
        status: "in_progress",
        currentNodeIndex: 0,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        frozenNodes: [
          {
            name: "财务主管",
            mode: "any",
            roleKeys: ["finance_director"],
            candidateUserIds: [financeDirector.id]
          }
        ] as Prisma.InputJsonValue
      }
    });
    // 同时插入一条已驳回的审批实例，验证超期催办只催当前待办人、绝不催被驳回发起人
    await seed.approvalInstance.create({
      data: {
        flowType: "project_financing_quota.approve",
        businessType: "project_financing_quota",
        businessId: `rejected-${randomUUID()}`,
        applicantUserId: applicant.id,
        status: "rejected",
        currentNodeIndex: 0,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        frozenNodes: [
          {
            name: "财务主管",
            mode: "any",
            roleKeys: ["finance_director"],
            candidateUserIds: [financeDirector.id]
          }
        ] as Prisma.InputJsonValue
      }
    });

    // 周二 09:29 北京时间（01:29 UTC）-> 窗口前不发送
    const beforeWindow = await overdueService.runDueSweep(new Date("2026-12-02T01:29:00.000Z"));
    expect(beforeWindow.skipped).toBe(true);

    // 第 1 天（12-02 09:30，已满 25.5h）：director（已签结算）和 financeDirector（垫资额度）各收 1 条超期模板，applicant 不收到
    const beforeOverdue = sentPayloads.length;
    const day1 = await overdueService.runDueSweep(new Date("2026-12-02T01:30:00.000Z"));
    expect(day1.skipped).toBe(false);
    expect(day1.sentCount).toBe(2);
    const day1Sent = sentPayloads.slice(beforeOverdue);
    expect(day1Sent.map(item => item.phone).sort()).toEqual(["+8613900000492", "+8613900000493"]);
    expect(day1Sent.every(item => item.templateId === "tpl-overdue" && item.params.length === 0)).toBe(true);

    // 同日重复扫描 -> 0 条
    const day1Replay = await overdueService.runDueSweep(new Date("2026-12-02T03:00:00.000Z"));
    expect(day1Replay.sentCount).toBe(0);

    // 第 2 天（49.5h 未满 72h）-> 0 条
    expect((await overdueService.runDueSweep(new Date("2026-12-03T01:30:00.000Z"))).sentCount).toBe(0);
    // 第 3 天（73.5h 满 72h）-> 第 2 档（2 人各 1 条）
    expect((await overdueService.runDueSweep(new Date("2026-12-04T01:30:00.000Z"))).sentCount).toBe(2);
    // 第 6 天（12-07 周一 09:30，145.5h 满 144h）-> 第 3 档封顶（2 人各 1 条）
    expect((await overdueService.runDueSweep(new Date("2026-12-07T01:30:00.000Z"))).sentCount).toBe(2);
    // 第 8 天（193.5h）-> 已封顶不再发送
    expect((await overdueService.runDueSweep(new Date("2026-12-09T01:30:00.000Z"))).sentCount).toBe(0);

    // 核验持久化审计账本
    const digestCount = await db.auditLog.count({
      where: { businessType: OVERDUE_DAILY_DIGEST_KIND, action: "accepted" }
    });
    const tierCount = await db.auditLog.count({
      where: { businessType: OVERDUE_TIER_CONSUMED_KIND, action: "accepted" }
    });
    expect(digestCount).toBe(6); // 2 人 × 3 天
    expect(tierCount).toBe(6); // 2 项待办 × 3 档

    // 输出脱敏验证摘要供主回执引用
    process.stdout.write(
      `ISSUE494_PG16_PROOF ${JSON.stringify({
        runtimeRole: identity.current_user,
        rolsuper: identity.rolsuper,
        isDbOwner: identity.is_db_owner,
        afterRollbackCount,
        rejectionFailedThenRetried: retriedStatus.status,
        signedSettlementDispatched: 1,
        overdueDigestAccepted: digestCount,
        overdueTiersConsumed: tierCount,
        totalSimulatedSmsCalls: sentPayloads.length,
        realExternalSends: 0
      })}\n`
    );
  }, 60_000);
});
