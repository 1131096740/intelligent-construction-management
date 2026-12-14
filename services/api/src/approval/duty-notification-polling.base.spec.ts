import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import type { PrismaService } from "../database/prisma.service";
import { OPERATIONAL_WRITE_MODULES } from "../operational-write-freeze/operational-write-freeze.registry";
import type { ApprovalSmsService } from "./approval-sms.service";
import { ApprovalTransitionNotificationService } from "./approval-transition-notification.service";
import { IndependentRejectionNotificationService } from "./independent-rejection-notification.service";
import { ActualPurchaseBatchNotificationService } from "../actual-purchase/actual-purchase-batch-notification.service";
import { CompanyTransferNotificationService } from "../company-transfer/company-transfer-notification.service";
import { ContractBankVerificationNotificationService } from "../contract-ledger/contract-bank-verification-notification.service";
import { ContractProxyNotificationService } from "../contract-ledger/contract-proxy-notification.service";
import { EconomicFinanceNotificationService } from "../contract-ledger/economic-finance-notification.service";
import { UpwardAmountNotificationService } from "../contract-ledger/upward-amount-notification.service";
import { UpwardReceiptMatchNotificationService } from "../contract-ledger/upward-receipt-match-notification.service";
import { ContractDutyNotificationService } from "../contract/contract-duty-notification.service";
import { ContractSignedChangeNotificationService } from "../contract/contract-signed-change-notification.service";
import { ContractWorkCompletionNotificationService } from "../contract/contract-work-completion-notification.service";
import { ExpenseClaimFundingNotificationService } from "../expense-claim/expense-claim-funding-notification.service";
import { FundAccountTransferNotificationService } from "../fund-account/fund-account-transfer-notification.service";
import { FundBalanceReviewNotificationService } from "../fund-account/fund-balance-review-notification.service";
import { FundPrincipalReturnNotificationService } from "../fund-account/fund-principal-return-notification.service";
import { FundReceiptReviewNotificationService } from "../fund-account/fund-receipt-review-notification.service";
import { GeneralProcurementRequestNotificationService } from "../general-procurement/general-procurement-request-notification.service";
import { PaymentApprovalNotificationService } from "../payment/payment-approval-notification.service";
import { RegisteredPaymentNotificationService } from "../payment/registered-payment-notification.service";
import { SettlementArchiveNotificationService } from "../settlement/settlement-archive-notification.service";
import { SpotPaymentExecutionNotificationService } from "../spot-procurement/spot-payment-execution-notification.service";
import { SpotProcurementApprovalNotificationService } from "../spot-procurement/spot-procurement-approval-notification.service";
import { SpotProcurementReceiptReviewNotificationService } from "../spot-procurement/spot-procurement-receipt-review-notification.service";
import { TemporaryContractAdvanceNotificationService } from "../temporary-contract-advance/temporary-contract-advance-notification.service";
import {
  getDutyNotificationOutboxDispatcher,
  resetDutyNotificationOutboxDispatcherForTest
} from "./duty-notification-outbox-dispatcher";
import {
  AuditDutyNotificationServiceBase,
  DutyNotificationPollingBase
} from "./duty-notification-polling.base";

function discoverPollingSubclasses(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".spec.ts")) {
        files.push(fullPath);
      }
    }
  };
  walk(root);
  const found: string[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    source.forEachChild((node) => {
      if (!ts.isClassDeclaration(node) || !node.name || !node.heritageClauses) return;
      if (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)) return;
      for (const clause of node.heritageClauses) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const type of clause.types) {
          const text = type.expression.getText(source);
          if (
            text === "DutyNotificationPollingBase" ||
            text === "AuditDutyNotificationServiceBase"
          ) {
            found.push(node.name.text);
          }
        }
      }
    });
  }
  return found.sort();
}

class DummyPollingService extends DutyNotificationPollingBase {
  readonly ticks = jest.fn().mockResolvedValue(undefined);
  readonly batchCalls = jest.fn().mockResolvedValue(undefined);
  private readonly extraReady: () => boolean;
  private readonly dispatchReady: () => boolean;
  private readonly kinds: readonly string[];

  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService,
    extraReady: () => boolean = () => true,
    kinds: readonly string[] = ["dummy_polling_notice"],
    dispatchReady: () => boolean = () => true
  ) {
    super(prisma, sms);
    this.extraReady = extraReady;
    this.kinds = kinds;
    this.dispatchReady = dispatchReady;
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return this.kinds;
  }

  protected override canStartPolling(): boolean {
    return super.canStartPolling() && this.extraReady();
  }

  protected override canDispatchOutbox(): boolean {
    return super.canDispatchOutbox() && this.dispatchReady();
  }

  protected runPollingTick(): Promise<void> {
    return this.ticks();
  }

  protected override dispatchOutboxBatch(kind: string, intentIds: readonly string[]): Promise<void> {
    return this.batchCalls(kind, intentIds);
  }
}

class DummyAuditDutyService extends AuditDutyNotificationServiceBase {
  protected readonly noticeKind = "dummy_duty_notice";
  protected readonly afterCommitWarnMessage = "测试通知暂未完成，保留记录以供核对";
  readonly warnSpy = jest.fn();

  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
    jest.spyOn(this.logger, "warn").mockImplementation(this.warnSpy);
  }

  protected async lockNoticeDuty() {
    // no-op for unit test
  }

  protected async buildNoticeMessage() {
    return null;
  }
}

describe("DutyNotificationPollingBase (unified DutyNotificationOutbox)", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSkipDb = process.env.SKIP_DATABASE_CONNECT;
  const originalWorkersEnabled = process.env.BACKGROUND_WORKERS_ENABLED;
  const originalFreezeMode = process.env.OPERATIONAL_WRITE_FREEZE_MODE;
  const originalFreezeModules = process.env.OPERATIONAL_WRITE_FREEZE_MODULES;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env.NODE_ENV = originalNodeEnv;
    if (originalSkipDb === undefined) delete process.env.SKIP_DATABASE_CONNECT;
    else process.env.SKIP_DATABASE_CONNECT = originalSkipDb;
    if (originalWorkersEnabled === undefined) delete process.env.BACKGROUND_WORKERS_ENABLED;
    else process.env.BACKGROUND_WORKERS_ENABLED = originalWorkersEnabled;
    if (originalFreezeMode === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODE;
    else process.env.OPERATIONAL_WRITE_FREEZE_MODE = originalFreezeMode;
    if (originalFreezeModules === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    else process.env.OPERATIONAL_WRITE_FREEZE_MODULES = originalFreezeModules;
  });

  it("does not register or start timers when NODE_ENV=test, SKIP_DATABASE_CONNECT=true, BACKGROUND_WORKERS_ENABLED=false, or sms is unavailable", async () => {
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0)
    } as unknown as PrismaService;
    const setIntervalSpy = jest.spyOn(global, "setInterval");

    try {
      process.env.NODE_ENV = "test";
      delete process.env.SKIP_DATABASE_CONNECT;
      delete process.env.BACKGROUND_WORKERS_ENABLED;
      const inTest = new DummyPollingService(prisma, sms);
      inTest.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      process.env.NODE_ENV = "production";
      process.env.SKIP_DATABASE_CONNECT = "true";
      const skipDb = new DummyPollingService(prisma, sms);
      skipDb.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      delete process.env.SKIP_DATABASE_CONNECT;
      process.env.BACKGROUND_WORKERS_ENABLED = "false";
      const workersDisabled = new DummyPollingService(prisma, sms);
      workersDisabled.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      delete process.env.BACKGROUND_WORKERS_ENABLED;
      (sms.available as jest.Mock).mockReturnValue(false);
      const unavailable = new DummyPollingService(prisma, sms);
      unavailable.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      (sms.available as jest.Mock).mockReturnValue(true);
      const customBlocked = new DummyPollingService(prisma, sms, () => false);
      customBlocked.onModuleInit();
      expect(getDutyNotificationOutboxDispatcher(prisma).handlerCount()).toBe(0);

      expect(setIntervalSpy).not.toHaveBeenCalled();
    } finally {
      setIntervalSpy.mockRestore();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("merges multiple subclasses onto ONE unified DutyNotificationOutboxDispatcher without per-service setInterval and cleans up on destroy", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;
    delete process.env.BACKGROUND_WORKERS_ENABLED;

    const setIntervalSpy = jest.spyOn(global, "setInterval");
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0)
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const serviceA = new DummyPollingService(prisma, sms, () => true, ["kind_a"]);
    const serviceB = new DummyPollingService(prisma, sms, () => true, ["kind_b"]);

    try {
      serviceA.onModuleInit();
      serviceB.onModuleInit();
      const dispatcher = getDutyNotificationOutboxDispatcher(prisma);
      expect(dispatcher.handlerCount()).toBe(2);
      expect(dispatcher.isRunning()).toBe(true);
      // Zero legacy per-service setInterval timers!
      expect(setIntervalSpy).not.toHaveBeenCalled();

      serviceA.onModuleDestroy();
      expect(dispatcher.handlerCount()).toBe(1);
      expect(dispatcher.isRunning()).toBe(true);

      serviceB.onModuleDestroy();
      expect(dispatcher.handlerCount()).toBe(0);
      expect(dispatcher.isRunning()).toBe(false);
    } finally {
      serviceA.onModuleDestroy();
      serviceB.onModuleDestroy();
      setIntervalSpy.mockRestore();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("catches dispatch errors in AuditDutyNotificationServiceBase.afterCommit and logs warning", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error("db offline"))
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new DummyAuditDutyService(prisma, sms);

    await expect(service.afterCommit()).resolves.toBeUndefined();
    expect(service.warnSpy).toHaveBeenCalledWith("测试通知暂未完成，保留记录以供核对");
  });

  it("defers claiming outbox rows while canDispatchOutbox() is dynamically frozen and resumes once unfrozen", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.SKIP_DATABASE_CONNECT;
    delete process.env.BACKGROUND_WORKERS_ENABLED;

    let frozen = true;
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "action:intent-1",
          noticeKind: "payment_approval_notice",
          sourceTable: "ApprovalActionLog",
          sourceIntentId: "intent-1",
          businessId: "round-1",
          attempts: 1
        }
      ]),
      $executeRaw: jest.fn().mockResolvedValue(1)
    } as unknown as PrismaService;
    const sms = { available: jest.fn().mockReturnValue(true) } as unknown as ApprovalSmsService;
    const service = new DummyPollingService(
      prisma,
      sms,
      () => true,
      ["payment_approval_notice"],
      () => !frozen
    );

    try {
      service.onModuleInit();
      const dispatcher = getDutyNotificationOutboxDispatcher(prisma);
      expect(dispatcher.handlerCount()).toBe(1);

      const frozenStats = await dispatcher.runOnce();
      expect(frozenStats.claimed).toBe(0);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();

      frozen = false;
      const resumedStats = await dispatcher.runOnce();
      expect(resumedStats.dispatched).toBe(1);
      expect(service.batchCalls).toHaveBeenCalledWith("payment_approval_notice", ["intent-1"]);
    } finally {
      service.onModuleDestroy();
      await resetDutyNotificationOutboxDispatcherForTest(prisma);
    }
  });

  it("enforces OperationalWriteFreeze (all and module-specific) across all 22 real notification subclasses with zero DB/SMS activity", async () => {
    const discovered = discoverPollingSubclasses(join(__dirname, ".."));
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn(),
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      generalProcurement: { findMany: jest.fn().mockResolvedValue([]) }
    } as unknown as PrismaService;
    const sms = {
      available: jest.fn().mockReturnValue(true),
      send: jest.fn(),
      sendForRoute: jest.fn(),
      sendDutyIntent: jest.fn()
    } as unknown as ApprovalSmsService;
    const visibility = {} as never;
    const progress = {} as never;
    const pilot = {} as never;
    const worker = { client: prisma } as never;

    const services: Array<{
      name: string;
      instance: DutyNotificationPollingBase;
    }> = [
      { name: "ApprovalTransitionNotificationService", instance: new ApprovalTransitionNotificationService(prisma, sms, progress) },
      { name: "IndependentRejectionNotificationService", instance: new IndependentRejectionNotificationService(prisma, sms) },
      { name: "ContractBankVerificationNotificationService", instance: new ContractBankVerificationNotificationService(prisma, sms, visibility) },
      { name: "UpwardReceiptMatchNotificationService", instance: new UpwardReceiptMatchNotificationService(prisma, sms, visibility) },
      { name: "EconomicFinanceNotificationService", instance: new EconomicFinanceNotificationService(prisma, sms, visibility) },
      { name: "UpwardAmountNotificationService", instance: new UpwardAmountNotificationService(prisma, sms, visibility) },
      { name: "ContractProxyNotificationService", instance: new ContractProxyNotificationService(prisma, sms, visibility) },
      { name: "RegisteredPaymentNotificationService", instance: new RegisteredPaymentNotificationService(prisma, sms) },
      { name: "CompanyTransferNotificationService", instance: new CompanyTransferNotificationService(prisma, sms, visibility) },
      { name: "PaymentApprovalNotificationService", instance: new PaymentApprovalNotificationService(prisma, sms, visibility) },
      { name: "ExpenseClaimFundingNotificationService", instance: new ExpenseClaimFundingNotificationService(prisma, sms) },
      { name: "SpotPaymentExecutionNotificationService", instance: new SpotPaymentExecutionNotificationService(prisma, sms, pilot) },
      { name: "SettlementArchiveNotificationService", instance: new SettlementArchiveNotificationService(prisma, sms) },
      { name: "GeneralProcurementRequestNotificationService", instance: new GeneralProcurementRequestNotificationService(prisma, sms, visibility) },
      { name: "FundPrincipalReturnNotificationService", instance: new FundPrincipalReturnNotificationService(prisma, sms) },
      { name: "FundAccountTransferNotificationService", instance: new FundAccountTransferNotificationService(prisma, sms) },
      { name: "FundBalanceReviewNotificationService", instance: new FundBalanceReviewNotificationService(prisma, sms, worker) },
      { name: "SpotProcurementApprovalNotificationService", instance: new SpotProcurementApprovalNotificationService(prisma, sms, pilot) },
      { name: "SpotProcurementReceiptReviewNotificationService", instance: new SpotProcurementReceiptReviewNotificationService(prisma, sms, pilot) },
      { name: "ActualPurchaseBatchNotificationService", instance: new ActualPurchaseBatchNotificationService(prisma, sms) },
      { name: "ContractDutyNotificationService", instance: new ContractDutyNotificationService(prisma, sms) },
      { name: "ContractSignedChangeNotificationService", instance: new ContractSignedChangeNotificationService(prisma, sms) },
      { name: "ContractWorkCompletionNotificationService", instance: new ContractWorkCompletionNotificationService(prisma, sms) },
      { name: "FundReceiptReviewNotificationService", instance: new FundReceiptReviewNotificationService(prisma, sms) },
      { name: "TemporaryContractAdvanceNotificationService", instance: new TemporaryContractAdvanceNotificationService(prisma, sms) }
    ];

    expect(discovered).toEqual(services.map((entry) => entry.name).sort());

    const unrelatedModule = (modules: readonly string[]) =>
      OPERATIONAL_WRITE_MODULES.find((candidate) => !modules.includes(candidate))!;

    for (const { name, instance } of services) {
      const protectedAccess = instance as unknown as {
        writeFreezeModules: readonly string[];
        canDispatchOutbox: () => boolean;
        dispatchOutboxBatch: (kind: string, intentIds: readonly string[]) => Promise<unknown>;
        collectDigestCandidates: () => Promise<readonly unknown[]>;
        reconcilePendingDuties?: () => Promise<boolean | void>;
        afterCommit?: () => Promise<void>;
        dispatchQueued?: (arg?: string | string[]) => Promise<unknown>;
        reconcilePending?: () => Promise<boolean>;
      };
      const modules = protectedAccess.writeFreezeModules;
      expect(modules.length).toBeGreaterThan(0);

      // 1. Mode = all -> every single entry point is paused with zero DB or SMS calls.
      process.env.OPERATIONAL_WRITE_FREEZE_MODE = "all";
      delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
      expect(protectedAccess.canDispatchOutbox()).toBe(false);
      expect(await protectedAccess.dispatchOutboxBatch("any_kind", ["i-1"])).toEqual({
        deferredIntentIds: ["i-1"]
      });
      expect(await protectedAccess.collectDigestCandidates()).toEqual([]);
      if (protectedAccess.reconcilePendingDuties) {
        expect(await protectedAccess.reconcilePendingDuties()).toBe(false);
      }
      if (protectedAccess.afterCommit) {
        await protectedAccess.afterCommit();
      }
      if (protectedAccess.dispatchQueued) {
        await protectedAccess.dispatchQueued(
          name === "RegisteredPaymentNotificationService"
            ? "biz-1"
            : name === "ActualPurchaseBatchNotificationService"
              ? ["i-1"]
              : undefined
        );
      }
      if (protectedAccess.reconcilePending) {
        expect(await protectedAccess.reconcilePending()).toBe(false);
      }

      // 2. Module freeze on owned module -> paused; unrelated module -> remains dispatchable.
      process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
      process.env.OPERATIONAL_WRITE_FREEZE_MODULES = modules[0];
      expect(protectedAccess.canDispatchOutbox()).toBe(false);
      expect(await protectedAccess.dispatchOutboxBatch("any_kind", ["i-2"])).toEqual({
        deferredIntentIds: ["i-2"]
      });
      expect(await protectedAccess.collectDigestCandidates()).toEqual([]);

      process.env.OPERATIONAL_WRITE_FREEZE_MODULES = unrelatedModule(modules);
      expect(protectedAccess.canDispatchOutbox()).toBe(true);
    }

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(sms.send).not.toHaveBeenCalled();
    expect(sms.sendForRoute).not.toHaveBeenCalled();
    expect(sms.sendDutyIntent).not.toHaveBeenCalled();
  });

  it("IndependentRejectionNotificationService pauses organization employee_registration intents during organization freeze without cancelling them", async () => {
    process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
    process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "organization";
    delete process.env.APPROVAL_SMS_DIGEST_ENABLED;

    const createMany = jest.fn();
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "intent-org-1",
          businessType: "independent_rejection_duty_notification",
          businessId: "reg-1",
          action: "queued",
          actorUserId: null,
          createdAt: new Date("2026-12-13T00:00:00.000Z"),
          metadata: {
            domain: "employee_onboarding",
            kind: "duty",
            reviewKind: "employee_registration",
            recipientId: "dir-1",
            eventKey: "submit:1"
          }
        }
      ]),
      $transaction: jest.fn(),
      auditLog: { createMany }
    } as unknown as PrismaService;
    const sms = {
      available: () => true,
      sendForRoute: jest.fn()
    } as unknown as ApprovalSmsService;

    const service = new IndependentRejectionNotificationService(prisma, sms);
    expect((service as unknown as { canDispatchOutbox: () => boolean }).canDispatchOutbox()).toBe(true);
    expect(await (service as unknown as { collectDigestCandidates: () => Promise<unknown[]> }).collectDigestCandidates()).toEqual([]);
    const batchResult = await (service as unknown as {
      dispatchOutboxBatch: (kind: string, ids: readonly string[]) => Promise<{ deferredIntentIds?: string[] }>;
    }).dispatchOutboxBatch("independent_rejection_duty_notification", ["intent-org-1"]);
    expect(batchResult.deferredIntentIds).toEqual(["intent-org-1"]);
    await service.afterCommit();

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
    expect(sms.sendForRoute).not.toHaveBeenCalled();
  });
});
