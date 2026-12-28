import { Logger } from "@nestjs/common";
import type { AuditLog, ExpenseClaim, Prisma } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import {
  auditDutyNoticeId,
  dutyNodeDedupKey
} from "../approval/audit-duty-notification-delivery";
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
    expect.objectContaining({ metadata: { recipientId: "new-finance", approvalInstanceId: "round", approvalDutyIndex: 1, returnEpoch: 0 } }),
    expect.objectContaining({ metadata: { recipientId: "frozen-manager", approvalInstanceId: "round", approvalDutyIndex: 2, returnEpoch: 0 } })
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

  it("P1-11: serial ExpenseClaim Node 0 approve -> Node 1 return_to_previous -> Node 0 re-approve -> Node 1 generates distinct r1 dedup ID, dispatches SMS, and supports failed retry at returnEpoch=1", async () => {
    const approvalKind = "expense_claim_approval_duty_notification";
    let returnCount = 0;
    const nodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "serial", candidateUserIds: ["u-pm"], approvedRoleKeys: [] as string[] },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial", candidateUserIds: ["u-fin"], approvedRoleKeys: [] as string[] },
      { name: "董事长", mode: "any", roleKeys: ["chairman"], protocolVersion: 1, executionMode: "serial", candidateUserIds: ["u-chair"], approvedRoleKeys: [] as string[] }
    ];
    const round = {
      id: "round-exp-serial",
      businessId: "claim-serial-1",
      businessType: "expense_claim",
      flowType: "expense_claim.approve",
      status: "in_progress",
      applicantUserId: "u-applicant",
      currentNodeIndex: 1,
      frozenNodes: nodes
    };
    const claim = {
      id: "claim-serial-1",
      code: "BX-20261228-001",
      projectId: "proj-1",
      claimType: "reimbursement",
      status: "approval_pending",
      approvalInstanceId: round.id,
      actualPurchaseBatchId: null,
      generalProcurementId: null,
      linkedProcurementKind: null,
      applicantNameSnapshot: "经办人",
      requestedAmountCents: 10000n,
      voidedAt: null
    };
    const users: Record<string, { id: string; isActive: boolean; phone: string }> = {
      "u-pm": { id: "u-pm", isActive: true, phone: "13911110001" },
      "u-fin": { id: "u-fin", isActive: true, phone: "13911110002" },
      "u-chair": { id: "u-chair", isActive: true, phone: "13911110003" }
    };
    const rolesByUser: Record<string, { global: string[]; project: string[] }> = {
      "u-pm": { global: [], project: ["project_manager"] },
      "u-fin": { global: ["finance_director"], project: [] },
      "u-chair": { global: ["chairman"], project: [] }
    };
    const rows: AuditLog[] = [];
    let clock = 1_700_000_000_000;

    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: string[]; values?: unknown[] }) => {
        const sql = query?.strings?.join(" ") ?? "";
        if (sql.includes('FROM "AuditLog" queued') && sql.includes("recipientId")) {
          const recipientId = String(query.values?.[2] ?? "");
          const matching = rows
            .filter((row) => {
              const meta = (row.metadata ?? {}) as Record<string, unknown>;
              if (row.businessType !== approvalKind || row.businessId !== claim.id || row.action !== "queued") {
                return false;
              }
              if (meta.recipientId !== recipientId) return false;
              const superseded = rows.some(
                (retry) =>
                  retry.businessType === approvalKind &&
                  retry.businessId === claim.id &&
                  retry.action === "queued" &&
                  (retry.metadata as Record<string, unknown> | null)?.retryOf === row.id
              );
              return !superseded;
            })
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          return matching.slice(0, 1);
        }
        return [];
      }),
      approvalActionLog: {
        count: jest.fn(async () => returnCount)
      },
      expenseClaim: {
        findUnique: jest.fn(async (args?: { where?: { id?: string } }) => {
          void args;
          return {
            ...claim,
            lines: [{ expenseCategory: "差旅费", amountCents: 10000n }]
          };
        })
      },
      expenseClaimLine: {
        findMany: jest.fn(async () => [{ expenseCategory: "差旅费", amountCents: 10000n }])
      },
      approvalInstance: {
        findUnique: jest.fn(async (args?: { where?: { id?: string } }) => {
          void args;
          return { ...round };
        })
      },
      project: {
        findUnique: jest.fn(async () => ({ id: "proj-1", isActive: true, name: "测试项目" }))
      },
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
          const all = [
            { id: "pos-pm", key: "project_manager" },
            { id: "pos-fin", key: "finance_director" },
            { id: "pos-chair", key: "chairman" }
          ];
          return where?.id?.in ? all.filter((p) => where.id!.in!.includes(p.id)) : all;
        })
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string; projectId?: string | null; OR?: unknown[] } }) => {
          const uid = where?.userId;
          if (!uid || !rolesByUser[uid]) return [];
          const keyToPos: Record<string, string> = {
            project_manager: "pos-pm",
            finance_director: "pos-fin",
            chairman: "pos-chair"
          };
          const globalRows = rolesByUser[uid].global.map((k) => ({
            userId: uid,
            positionId: keyToPos[k],
            projectId: null
          }));
          const projectRows = rolesByUser[uid].project.map((k) => ({
            userId: uid,
            positionId: keyToPos[k],
            projectId: "proj-1"
          }));
          if (where?.OR) {
            return [...globalRows, ...projectRows];
          }
          if (where?.projectId === null) {
            return globalRows;
          }
          return projectRows;
        })
      },
      projectMember: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string } }) => {
          const uid = where?.userId;
          if (!uid || !rolesByUser[uid]) return [];
          return rolesByUser[uid].project.map((positionKey) => ({ positionKey }));
        })
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.filter((id) => Boolean(users[id])).map((id) => ({ id }))
        )
      },
      auditLog: {
        findFirst: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          rows.find((row) => where.id.in.includes(row.id)) ?? null
        ),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          rows.filter((row) => where.id.in.includes(row.id))
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          rows.find((row) => row.id === where.id) ?? null
        ),
        createMany: jest.fn(async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
          let count = 0;
          for (const item of data) {
            if (skipDuplicates && rows.some((r) => r.id === item.id)) continue;
            clock += 1000;
            rows.push({
              id: String(item.id),
              actorUserId: (item.actorUserId as string | null) ?? null,
              action: String(item.action),
              businessType: String(item.businessType),
              businessId: (item.businessId as string | null) ?? null,
              metadata: (item.metadata as AuditLog["metadata"]) ?? null,
              ipAddress: null,
              userAgent: null,
              createdAt: new Date(clock)
            });
            count += 1;
          }
          return { count };
        })
      }
    };
    const prisma = {
      ...tx,
      $queryRaw: jest.fn(async (query: { values?: unknown[] }) => {
        const noticeKind = query.values?.[0];
        return rows.filter(
          (queued) =>
            queued.businessType === noticeKind &&
            queued.action === "queued" &&
            !rows.some(
              (outcome) =>
                outcome.businessType === noticeKind &&
                (outcome.metadata as Record<string, unknown> | null)?.intentId === queued.id
            )
        );
      }),
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    } as unknown as PrismaService;

    const sendDutyIntent = jest.fn().mockResolvedValue({ status: "accepted" as const });
    const sms = {
      available: jest.fn().mockReturnValue(true),
      sendDutyIntent,
      sendForRoute: jest.fn().mockResolvedValue({ status: "accepted" as const })
    } as unknown as ApprovalSmsService;
    const service = new ExpenseClaimFundingNotificationService(prisma, sms);

    // Step 1: Node 0 approves -> Node 1 queued at epoch 0
    nodes[0]!.approvedRoleKeys = ["project_manager"];
    round.currentNodeIndex = 1;
    await expect(service.queueApprovalDuties(tx as never, claim, round, "u-pm")).resolves.toBe(true);
    await service.afterCommit();

    const firstNode1 = rows.find(
      (r) => r.action === "queued" && (r.metadata as Record<string, unknown>).approvalDutyIndex === 1
    );
    expect(firstNode1?.id).toBe(auditDutyNoticeId(approvalKind, claim.id, round.id, "1", "u-fin"));
    expect((firstNode1?.metadata as Record<string, unknown>).returnEpoch).toBe(0);
    expect(sendDutyIntent).toHaveBeenCalledTimes(1);
    expect(sendDutyIntent.mock.calls[0]?.[0]).toBe("13911110002");

    // Step 2: Node 1 executes return_to_previous -> returnCount=1, rolls back to Node 0
    returnCount = 1;
    nodes[0]!.approvedRoleKeys = [];
    nodes[1]!.approvedRoleKeys = [];
    round.currentNodeIndex = 0;
    await expect(service.queueApprovalDuties(tx as never, claim, round, "u-fin")).resolves.toBe(true);
    await service.afterCommit();

    const returnNode0 = rows.find(
      (r) => r.action === "queued" && (r.metadata as Record<string, unknown>).approvalDutyIndex === 0
    );
    expect(returnNode0?.id).toBe(
      auditDutyNoticeId(approvalKind, claim.id, round.id, dutyNodeDedupKey(0, 1), "u-pm")
    );
    expect((returnNode0?.metadata as Record<string, unknown>).returnEpoch).toBe(1);
    expect(sendDutyIntent).toHaveBeenCalledTimes(2);
    expect(sendDutyIntent.mock.calls[1]?.[0]).toBe("13911110001");

    // Step 3: Node 0 re-approves -> Node 1 queued at epoch 1 with distinct r1 dedup ID; first attempt fails, then retry succeeds!
    nodes[0]!.approvedRoleKeys = ["project_manager"];
    round.currentNodeIndex = 1;
    sendDutyIntent.mockResolvedValueOnce({ status: "failed" as const });
    await expect(service.queueApprovalDuties(tx as never, claim, round, "u-pm")).resolves.toBe(true);
    // Idempotent duplicate call (e.g. reconcile) at epoch 1 skips
    await expect(service.queueApprovalDuties(tx as never, claim, round, "u-pm")).resolves.toBe(false);
    await service.afterCommit();

    const node1Intents = rows.filter(
      (r) => r.action === "queued" && (r.metadata as Record<string, unknown>).approvalDutyIndex === 1
    );
    expect(node1Intents).toHaveLength(2);
    const secondNode1 = node1Intents[1]!;
    expect(secondNode1.id).toBe(
      auditDutyNoticeId(approvalKind, claim.id, round.id, dutyNodeDedupKey(1, 1), "u-fin")
    );
    expect(secondNode1.id).not.toBe(firstNode1!.id);
    expect((secondNode1.metadata as Record<string, unknown>).returnEpoch).toBe(1);
    expect(sendDutyIntent).toHaveBeenCalledTimes(3);
    expect(sendDutyIntent.mock.calls[2]?.[0]).toBe("13911110002");

    // Retry the failed epoch-1 intent -> must preserve returnEpoch=1 and dispatch cleanly (NOT auto-cancelled)
    const statusBeforeRetry = await service.approvalStatus(claim.id, "u-fin", 1, round.id);
    expect(statusBeforeRetry).toMatchObject({ attemptId: secondNode1.id, status: "failed", canRetry: true });
    const statusAfterRetry = await service.retryApproval(claim.id, "u-fin", secondNode1.id, 1, round.id);
    expect(statusAfterRetry).toMatchObject({ status: "accepted", canRetry: false });
    expect(sendDutyIntent).toHaveBeenCalledTimes(4);
    expect(sendDutyIntent.mock.calls[3]?.[0]).toBe("13911110002");

    // Step 4: An undispatched epoch-0 intent on Node 0 is cancelled once returnCount advances to 1 (zero duplicate SMS)
    returnCount = 0;
    round.currentNodeIndex = 0;
    nodes[0]!.approvedRoleKeys = [];
    nodes[1]!.approvedRoleKeys = [];
    const staleClaim = { ...claim, id: "claim-stale-e0", approvalInstanceId: "round-stale-e0" };
    const staleRound = { ...round, id: "round-stale-e0", businessId: staleClaim.id, currentNodeIndex: 0 };
    tx.expenseClaim.findUnique.mockImplementation(async (args?: { where?: { id?: string } }) => ({
      ...(args?.where?.id === staleClaim.id ? staleClaim : claim),
      lines: [{ expenseCategory: "差旅费", amountCents: 10000n }]
    }));
    tx.approvalInstance.findUnique.mockImplementation(async (args?: { where?: { id?: string } }) =>
      args?.where?.id === staleRound.id ? { ...staleRound } : { ...round }
    );
    await expect(service.queueApprovalDuties(tx as never, staleClaim, staleRound, "u-applicant")).resolves.toBe(true);
    const staleEpoch0 = rows.find(
      (r) => r.action === "queued" && r.businessId === staleClaim.id
    )!;
    expect((staleEpoch0.metadata as Record<string, unknown>).returnEpoch).toBe(0);

    // Before dispatch runs, Node 0 approves and Node 1 returns to Node 0 -> returnCount=1, queues epoch-1 ("0:r1")
    returnCount = 1;
    await expect(service.queueApprovalDuties(tx as never, staleClaim, staleRound, "u-fin")).resolves.toBe(true);
    await service.afterCommit();

    expect(
      rows.some(
        (r) =>
          r.action === "cancelled" &&
          (r.metadata as Record<string, unknown> | null)?.intentId === staleEpoch0.id
      )
    ).toBe(true);
    expect(sendDutyIntent).toHaveBeenCalledTimes(5);
    expect(sendDutyIntent.mock.calls[4]?.[0]).toBe("13911110001");
  });
});

// Legacy per-service direct dispatch protocol tests run with digest batching disabled.
const __origApprovalSmsDigestEnabled = process.env.APPROVAL_SMS_DIGEST_ENABLED;
beforeEach(() => { process.env.APPROVAL_SMS_DIGEST_ENABLED = "false"; });
afterAll(() => {
  if (__origApprovalSmsDigestEnabled === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
  else process.env.APPROVAL_SMS_DIGEST_ENABLED = __origApprovalSmsDigestEnabled;
});
