import { Logger } from "@nestjs/common";
import type { ExpenseClaim, Prisma } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import {
  getDutyNotificationOutboxDispatcher,
  resetDutyNotificationOutboxDispatcherForTest
} from "../approval/duty-notification-outbox-dispatcher";
import { DUTY_NOTIFICATION_POLL_INTERVAL_MS } from "../approval/duty-notification-polling.base";
import type { PrismaService } from "../database/prisma.service";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { ExpenseClaimFundingNotificationService } from "./expense-claim-funding-notification.service";

jest.mock("../approval/project-approval-assignments");

it("普通费用及暂支备用金终审后按放款渠道分别入队对应放款岗位", async () => {
  jest.mocked(loadEffectiveProjectApprovalAssignments).mockResolvedValue(["one", "one", "two"].map(userId => ({
    projectId: "project", userId, roleKey: "finance_staff", userIsActive: true
  })));
  const createMany = jest.fn().mockResolvedValue({ count: 2 });
  const tx = {
    project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    registeredFundAccount: { findUnique: jest.fn().mockResolvedValue({ publicCashCustody: { currentCustodianId: "comp-dir" } }) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fin" }]) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "global-cashier" }]) },
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true }),
      findMany: jest.fn().mockResolvedValue([{ id: "global-cashier" }])
    },
    auditLog: { createMany }
  };
  const sms = { available: () => true, sendDutyIntent: jest.fn() } as unknown as ApprovalSmsService;
  const service = new ExpenseClaimFundingNotificationService({} as PrismaService, sms);
  const companyLoan = {
    id: "loan-company", status: "approved_pending_disbursement", claimType: "loan", loanFundingChannel: "company",
    projectId: "project", requestedAmountCents: 100n, companyPayableAmountCents: 0n, fundedAmountCents: 0n
  } as unknown as ExpenseClaim;
  const cashLoan = {
    id: "loan-cash", status: "approved_pending_disbursement", claimType: "loan", loanFundingChannel: "public_cash",
    projectId: null, requestedAmountCents: 100n, companyPayableAmountCents: 0n, fundedAmountCents: 0n
  } as unknown as ExpenseClaim;
  const reimbursement = { ...companyLoan, id: "expense", status: "approved_pending_payment", claimType: "reimbursement", companyPayableAmountCents: 100n };
  const queue = (claim: ExpenseClaim) => service.queue(tx as unknown as Prisma.TransactionClient, claim, "approver");
  await expect(queue(companyLoan)).resolves.toBe(true);
  await expect(queue(cashLoan)).resolves.toBe(true);
  await queue(reimbursement);
  await queue({ ...reimbursement, status: "offset_completed" });
  await expect(queue({ ...reimbursement, id: "company-daily-expense", projectId: null })).resolves.toBe(true);
  await queue({ ...reimbursement, status: "partially_paid" });
  expect(createMany).toHaveBeenCalledTimes(4);
  expect(createMany.mock.calls[0][0]).toMatchObject({ skipDuplicates: true, data: [
    { businessId: "loan-company", metadata: { recipientId: "one", duty: "loan_disbursement" } },
    { businessId: "loan-company", metadata: { recipientId: "two", duty: "loan_disbursement" } }
  ] });
  expect(createMany.mock.calls[1][0]).toMatchObject({ skipDuplicates: true, data: [
    { businessId: "loan-cash", metadata: { recipientId: "comp-dir", duty: "loan_public_cash_disbursement" } }
  ] });
  expect(createMany.mock.calls[2][0]).toMatchObject({ skipDuplicates: true, data: [
    { businessId: "expense", metadata: { recipientId: "one", duty: "payment" } },
    { businessId: "expense", metadata: { recipientId: "two", duty: "payment" } }
  ] });
  expect(createMany.mock.calls[3][0]).toMatchObject({ skipDuplicates: true, data: [
    { businessId: "company-daily-expense", metadata: { recipientId: "global-cashier", duty: "payment" } }
  ] });
  expect(loadEffectiveProjectApprovalAssignments).toHaveBeenCalledWith(tx, "project", ["finance_staff"]);
  expect(sms.sendDutyIntent).not.toHaveBeenCalled();
});

it("保留普通费用的当前短信与重试边界，已入队员工借款停止发送", async () => {
  const assignment = (userId: string) => ({ projectId: "project", userId, roleKey: "finance_staff", userIsActive: true });
  jest.mocked(loadEffectiveProjectApprovalAssignments).mockImplementation(async (_tx, _project, _roles, userId) =>
    userId === "former" ? [] : userId ? [assignment(userId)] : [assignment("current"), assignment("former")]);
  const claim = { id: "expense", code: "LX-01", applicantNameSnapshot: "费用经办人", companyEntityNameSnapshot: "费用承担公司", status: "approved_pending_payment", claimType: "incidental_expense", projectId: "project", requestedAmountCents: 100n, companyPayableAmountCents: 100n, fundedAmountCents: 0n } as ExpenseClaim;
  type Row = { id: string; action: string; businessType: string; businessId?: string; metadata: { intentId?: string; recipientId?: string; duty?: string } };
  const records: Row[] = [{
    id: "historical-queue", action: "queued", businessType: "expense_claim_funding_duty_notification",
    businessId: "loan", metadata: { recipientId: "current", duty: "disbursement" }
  }];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    expenseClaim: { findUnique: jest.fn(async ({ where }) => where.id === "loan" ? { ...claim, id: "loan", claimType: "loan", status: "partially_disbursed" } : claim) },
    project: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "费用项目" }) },
    user: { findUnique: jest.fn().mockResolvedValue({ phone: "13800000019", isActive: true }) },
    auditLog: {
      findFirst: jest.fn().mockImplementation(async ({ where }) => records.find(row => where.id.in.includes(row.id))),
      createMany: jest.fn().mockImplementation(async ({ data }) => {
        const added = data.filter((row: Row) => !records.some(current => current.id === row.id));
        records.push(...added);
        return { count: added.length };
      })
    }
  };
  const prisma = { ...tx, $queryRaw: jest.fn(async (query: Prisma.Sql) =>
    records.filter(row => row.action === "queued" && row.businessType === query.values[0])),
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  const send = jest.fn().mockRejectedValue(new Error("合成供应商超时"));
  const service = new ExpenseClaimFundingNotificationService(prisma as unknown as PrismaService,
    { available: () => true, sendDutyIntent: send } as unknown as ApprovalSmsService);
  await service.queue(tx as unknown as Prisma.TransactionClient, claim, "approver");
  claim.status = "partially_paid";
  await service.afterCommit();
  await service.afterCommit();
  expect(send.mock.calls).toEqual([["13800000019", expect.objectContaining({
    businessLabel: "费用待办", dutyName: "登记实际付款", businessCode: "LX-01", scopeName: "费用项目", initiatorName: "费用经办人",
    subject: "零星费用", participants: ["费用承担公司", "费用经办人"], amountText: "1.00 元", totalText: "1.00 元", targetPath: "/费用与报销/expense"
  })]]);
  const current = records.find(row => row.metadata.recipientId === "current" && row.id !== "historical-queue");
  expect(records.filter(row => row.metadata.intentId === "historical-queue").map(row => row.action)).toEqual(["cancelled"]);
  const former = records.find(row => row.metadata.recipientId === "former");
  expect(records.filter(row => row.metadata.intentId === current?.id).map(row => row.action)).toEqual(["dispatch_claimed", "unknown"]);
  expect(records.filter(row => row.metadata.intentId === former?.id).map(row => row.action)).toEqual(["cancelled"]);
});

it("uses newly configured current-scope recipients and omits completed historical duties", async () => {
  const auditLog = { createMany: jest.fn().mockResolvedValue({ count: 2 }) };
  const tx = {
    position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-role", key: "finance_director" }]) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "new-finance", positionId: "finance-role", projectId: null }]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: "new-finance" }]) },
    auditLog
  };
  const service = new ExpenseClaimFundingNotificationService({} as PrismaService, {} as ApprovalSmsService);
  const claim = { id: "expense", status: "approval_pending", approvalInstanceId: "round", projectId: "project" };
  const round = { id: "round", frozenNodes: [
    { roleKeys: ["comprehensive_director"], approvedRoleKeys: ["comprehensive_director"], candidateUserIds: ["already-signed"] },
    { roleKeys: ["finance_director"], candidatePolicy: "current_role_scope", roleScopesByRole: { finance_director: "global" }, candidateUserIds: [] },
    { roleKeys: ["project_manager"], candidateUserIds: ["frozen-manager"] }
  ].map(node => ({ ...node, protocolVersion: 1, executionMode: "parallel", mode: "any" })) };
  const client = tx as unknown as Prisma.TransactionClient;
  await expect(service.queueApprovalDuties(client, claim, round, "submitter")).resolves.toBe(true);
  await service.queueApprovalDuties(client, claim, round, "submitter");
  expect(auditLog.createMany.mock.calls[0]).toEqual(auditLog.createMany.mock.calls[1]);
  expect(auditLog.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [
    expect.objectContaining({ metadata: { recipientId: "new-finance", approvalInstanceId: "round", approvalDutyIndex: 1 } }),
    expect.objectContaining({ metadata: { recipientId: "frozen-manager", approvalInstanceId: "round", approvalDutyIndex: 2 } })
  ] });
});

describe("ExpenseClaimFundingNotificationService 轮询生命周期与异常兜底", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSkipDb = process.env.SKIP_DATABASE_CONNECT;

  const restoreEnv = () => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalSkipDb === undefined) {
      delete process.env.SKIP_DATABASE_CONNECT;
    } else {
      process.env.SKIP_DATABASE_CONNECT = originalSkipDb;
    }
  };

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    restoreEnv();
  });

  it("does not schedule polling when NODE_ENV=test, SKIP_DATABASE_CONNECT=true, or sms is unavailable", () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, "setInterval");
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      expenseClaim: { findMany },
      $queryRaw: jest.fn().mockResolvedValue([])
    } as unknown as PrismaService;

    process.env.NODE_ENV = "test";
    delete process.env.SKIP_DATABASE_CONNECT;
    const inTest = new ExpenseClaimFundingNotificationService(prisma, sms);
    const inTestTick = jest.spyOn(inTest, "reconcilePendingApprovalDuties");
    inTest.onModuleInit();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(inTestTick).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();

    process.env.NODE_ENV = "production";
    process.env.SKIP_DATABASE_CONNECT = "true";
    const skipDb = new ExpenseClaimFundingNotificationService(prisma, sms);
    const skipDbTick = jest.spyOn(skipDb, "reconcilePendingApprovalDuties");
    skipDb.onModuleInit();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(skipDbTick).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();

    delete process.env.SKIP_DATABASE_CONNECT;
    (sms.available as jest.Mock).mockReturnValue(false);
    const unavailable = new ExpenseClaimFundingNotificationService(prisma, sms);
    const unavailableTick = jest.spyOn(unavailable, "reconcilePendingApprovalDuties");
    unavailable.onModuleInit();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(unavailableTick).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("registers into unified DutyNotificationOutboxDispatcher in production without per-service setInterval, gates off on BACKGROUND_WORKERS_ENABLED=false, and cleans up on destroy", async () => {
    jest.useFakeTimers();
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;

    const setIntervalSpy = jest.spyOn(global, "setInterval");
    const findMany = jest.fn().mockResolvedValue([]);
    const queryRaw = jest.fn().mockResolvedValue([]);
    const executeRaw = jest.fn().mockResolvedValue(0);
    const prisma = {
      expenseClaim: { findMany },
      $queryRaw: queryRaw,
      $executeRaw: executeRaw
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;

    const originalWorkersEnabled = process.env.BACKGROUND_WORKERS_ENABLED;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);

    try {
      // BACKGROUND_WORKERS_ENABLED=false starts 0 timers and registers 0 handlers
      process.env.BACKGROUND_WORKERS_ENABLED = "false";
      service.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);
      expect(setIntervalSpy).not.toHaveBeenCalled();

      // Enabled in production: registers onto unified dispatcher with zero setInterval and zero idle AuditLog scans
      delete process.env.BACKGROUND_WORKERS_ENABLED;
      service.onModuleInit();
      const dispatcher = getDutyNotificationOutboxDispatcher(prisma);
      expect(dispatcher.handlerCount()).toBe(1);
      expect(dispatcher.isRunning()).toBe(true);
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(DUTY_NOTIFICATION_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(60_000);

      // Idle outbox tick scans ONLY DutyNotificationOutbox (zero AuditLog scans!)
      await dispatcher.runOnce({ now: new Date("2026-12-10T01:00:00.000Z") });
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(String(queryRaw.mock.calls[0][0].strings.join(" "))).toContain("DutyNotificationOutbox");
      expect(findMany).not.toHaveBeenCalled();

      // Low-frequency reconcile tick checks active expense claims only, without unconditional AuditLog scan
      await dispatcher.runOnce({ now: new Date("2026-12-10T01:06:00.000Z"), forceReconcile: true });
      expect(findMany).toHaveBeenCalledTimes(1);
      expect(
        queryRaw.mock.calls.every((call) => !String(call[0].strings.join(" ")).includes('"AuditLog"'))
      ).toBe(true);

      service.onModuleDestroy();
      service.onModuleDestroy();
      expect(dispatcher.handlerCount()).toBe(0);
      expect(dispatcher.isRunning()).toBe(false);
    } finally {
      service.onModuleDestroy();
      if (originalWorkersEnabled === undefined) delete process.env.BACKGROUND_WORKERS_ENABLED;
      else process.env.BACKGROUND_WORKERS_ENABLED = originalWorkersEnabled;
      setIntervalSpy.mockRestore();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("logs warning, still runs afterCommit, and resets busy flag when findMany rejects", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const findMany = jest.fn()
      .mockRejectedValueOnce(new Error("db offline"))
      .mockResolvedValueOnce([]);
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = {
      expenseClaim: { findMany },
      $queryRaw: queryRaw
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);
    const afterCommitSpy = jest.spyOn(service, "afterCommit");

    await expect(service.reconcilePendingApprovalDuties()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith("费用审批待办通知同步暂未完成，保留记录以供核对");
    expect(afterCommitSpy).toHaveBeenCalledTimes(1);
    expect(queryRaw).toHaveBeenCalledTimes(2);

    await expect(service.reconcilePendingApprovalDuties()).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(afterCommitSpy).toHaveBeenCalledTimes(2);
    expect(queryRaw).toHaveBeenCalledTimes(4);
  });

  it("isolates funding and approval dispatch failures in afterCommit and resolves undefined", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const queryRaw = jest.fn(async (query: Prisma.Sql) => {
      const noticeKind = query.values[0];
      if (noticeKind === "expense_claim_funding_duty_notification") {
        throw new Error("funding query failed");
      }
      throw new Error("approval query failed");
    });
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);

    await expect(service.afterCommit()).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(queryRaw.mock.calls.map(call => call[0].values[0])).toEqual([
      "expense_claim_funding_duty_notification",
      "expense_claim_approval_duty_notification"
    ]);
    expect(warnSpy.mock.calls).toEqual([
      ["费用资金办理通知暂未完成，保留记录以供核对"],
      ["费用审批通知暂未完成，保留记录以供核对"]
    ]);
  });

  it("continues to dispatch approval notices in afterCommit when funding dispatch fails", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const sendForRoute = jest.fn().mockResolvedValue({ status: "accepted", message: "ok", receipt: "r-1" });
    const createMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "claim-1",
          projectId: null,
          claimType: "loan",
          generalProcurementId: null,
          actualPurchaseBatchId: null,
          approvalInstanceId: "round-1",
          status: "rejected",
          voidedAt: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "round-1",
          status: "rejected",
          applicantUserId: "user-1"
        })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ phone: "13800000088", isActive: true })
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        createMany
      }
    };
    const queryRaw = jest.fn(async (query: Prisma.Sql) => {
      if (query.values[0] === "expense_claim_funding_duty_notification") {
        throw new Error("funding query failed");
      }
      return [{
        id: "approval-intent-1",
        action: "queued",
        businessType: "expense_claim_approval_duty_notification",
        businessId: "claim-1",
        actorUserId: "approver-1",
        metadata: { recipientId: "user-1", approvalInstanceId: "round-1", duty: "correction" }
      }];
    });
    const prisma = {
      ...tx,
      $queryRaw: queryRaw,
      $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx)
    } as unknown as PrismaService;
    const sms = {
      available: jest.fn().mockReturnValue(true),
      sendForRoute
    } as unknown as ApprovalSmsService;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);

    await expect(service.afterCommit()).resolves.toBeUndefined();
    expect(warnSpy.mock.calls).toEqual([["费用资金办理通知暂未完成，保留记录以供核对"]]);
    expect(sendForRoute).toHaveBeenCalledWith("13800000088", { domain: "expense", kind: "rejected" });
    expect(createMany).toHaveBeenCalledTimes(2);
  });

  it("guards reconcilePendingApprovalDuties against concurrent re-entrancy until in-flight run settles", async () => {
    let resolveFirstFindMany!: (rows: Array<{ id: string }>) => void;
    const firstPending = new Promise<Array<{ id: string }>>(resolve => {
      resolveFirstFindMany = resolve;
    });
    const findMany = jest.fn()
      .mockReturnValueOnce(firstPending)
      .mockResolvedValueOnce([]);
    const queryRaw = jest.fn().mockResolvedValue([]);
    const prisma = {
      expenseClaim: { findMany },
      $queryRaw: queryRaw
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);

    const firstCall = service.reconcilePendingApprovalDuties();
    expect(findMany).toHaveBeenCalledTimes(1);

    const concurrentCall = service.reconcilePendingApprovalDuties();
    await expect(concurrentCall).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(queryRaw).not.toHaveBeenCalled();

    resolveFirstFindMany([]);
    await expect(firstCall).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(2);

    await expect(service.reconcilePendingApprovalDuties()).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(queryRaw).toHaveBeenCalledTimes(4);
  });
});

// Legacy per-service direct dispatch protocol tests run with digest batching disabled.
const __origApprovalSmsDigestEnabled = process.env.APPROVAL_SMS_DIGEST_ENABLED;
beforeEach(() => { process.env.APPROVAL_SMS_DIGEST_ENABLED = "false"; });
afterAll(() => {
  if (__origApprovalSmsDigestEnabled === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
  else process.env.APPROVAL_SMS_DIGEST_ENABLED = __origApprovalSmsDigestEnabled;
});
