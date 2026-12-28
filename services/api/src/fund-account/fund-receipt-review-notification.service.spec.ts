import { Prisma, type AuditLog } from "@prisma/client";
import type { ApprovalSmsService } from "../approval/approval-sms.service";
import { DutyDigestSmsService } from "../approval/duty-digest-sms.service";
import type { DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import type { PrismaService } from "../database/prisma.service";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import {
  FUND_RECEIPT_REVIEW_NOTIFICATION_KIND,
  FundReceiptReviewNotificationService,
  type FundReceiptReviewKind
} from "./fund-receipt-review-notification.service";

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
  const findMany = jest.fn(
    async ({ where }: { where?: { businessType?: string; businessId?: string; action?: string } }) =>
      rows.filter(
        (row) =>
          (!where?.businessType || row.businessType === where.businessType) &&
          (!where?.businessId || row.businessId === where.businessId) &&
          (!where?.action || row.action === where.action)
      )
  );
  const pendingQueued = () =>
    rows.filter(
      (queued) =>
        queued.businessType === FUND_RECEIPT_REVIEW_NOTIFICATION_KIND &&
        queued.action === "queued" &&
        !rows.some(
          (outcome) =>
            outcome.businessType === FUND_RECEIPT_REVIEW_NOTIFICATION_KIND &&
            (outcome.metadata as Record<string, unknown> | null)?.intentId === queued.id
        )
    );
  return { rows, createMany, findFirst, findMany, pendingQueued };
}

describe("FundReceiptReviewNotificationService (4 historical receipt / offline backfill review types)", () => {
  const prevDigest = process.env.APPROVAL_SMS_DIGEST_ENABLED;

  beforeEach(() => {
    process.env.APPROVAL_SMS_DIGEST_ENABLED = "false";
  });

  afterAll(() => {
    if (prevDigest === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
    else process.env.APPROVAL_SMS_DIGEST_ENABLED = prevDigest;
  });

  function buildFixture(options?: {
    recordState?: Partial<
      Record<FundReceiptReviewKind, { status: string; revision: number; entryMode?: string }>
    >;
  }) {
    const store = createInMemoryAuditStore();
    const recordState: Record<
      FundReceiptReviewKind,
      { status: string; revision: number; entryMode?: string }
    > = {
      project_cash_return: { status: "pending_review", revision: 1 },
      fund_advance_receipt: { status: "pending_review", revision: 1 },
      non_operating_income: { status: "pending_review", revision: 1 },
      offline_paid_backfill: { status: "pending_review", revision: 1 },
      contract_legacy_debt_offset: { status: "pending_review", revision: 1 },
      company_pool_receipt: { status: "pending_review", revision: 1 },
      outbound_loan_backfill: { status: "pending_review", revision: 1, entryMode: "backfill" },
      outbound_loan_repayment: { status: "pending_review", revision: 1 },
      loan_bilateral_offset: { status: "pending_review", revision: 1 },
      payment_execution_correction: { status: "pending_confirm", revision: 1 },
      ...(options?.recordState ?? {})
    };
    const users: Record<string, { isActive: boolean; phone: string }> = {
      "fin-dir-1": { isActive: true, phone: "13700000001" },
      "fin-dir-2": { isActive: true, phone: "13700000002" },
      "fin-dir-inactive": { isActive: false, phone: "13700000003" },
      "staff-1": { isActive: true, phone: "13700000099" }
    };

    const tx = {
      auditLog: {
        createMany: store.createMany,
        findFirst: store.findFirst,
        findMany: store.findMany
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fin-dir" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "fin-dir-1" },
          { userId: "fin-dir-2" },
          { userId: "fin-dir-inactive" }
        ])
      },
      user: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] }; isActive?: boolean } }) =>
          where.id.in
            .filter((id) => Boolean(users[id]) && (!where.isActive || users[id].isActive))
            .map((id) => ({ id }))
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null)
      },
      projectCashReturnRegistration: {
        findUnique: jest.fn(async () => recordState.project_cash_return)
      },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn(async () => recordState.fund_advance_receipt)
      },
      nonOperatingIncomeRegistration: {
        findUnique: jest.fn(async () => recordState.non_operating_income)
      },
      offlinePaidBackfillRecord: {
        findUnique: jest.fn(async () => recordState.offline_paid_backfill)
      },
      contractLegacyDebtOffset: {
        findUnique: jest.fn(async () => recordState.contract_legacy_debt_offset)
      },
      companyPoolReceipt: {
        findUnique: jest.fn(async () => recordState.company_pool_receipt)
      },
      outboundLoan: {
        findUnique: jest.fn(async () => recordState.outbound_loan_backfill)
      },
      outboundLoanRepayment: {
        findUnique: jest.fn(async () => recordState.outbound_loan_repayment)
      },
      loanBilateralOffsetRecord: {
        findUnique: jest.fn(async () => recordState.loan_bilateral_offset)
      },
      paymentExecutionCorrection: {
        findUnique: jest.fn(async () => ({ status: recordState.payment_execution_correction.status }))
      },
      $executeRaw: jest.fn().mockResolvedValue(1)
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

    const service = new FundReceiptReviewNotificationService(
      prisma as unknown as PrismaService,
      sms
    );

    return { service, tx, prisma, store, sendForRoute, recordState };
  }

  it.each<FundReceiptReviewKind>([
    "project_cash_return",
    "fund_advance_receipt",
    "non_operating_income",
    "offline_paid_backfill"
  ])(
    "queues pending review duty SMS to active global finance_director users for %s and dispatches to fund_ledger domain",
    async (reviewKind) => {
      const { service, tx, store, sendForRoute } = buildFixture();

      const queued = await service.queuePendingReview(tx as never, {
        reviewKind,
        businessId: `${reviewKind}-1`,
        revision: 1,
        actorUserId: "staff-1"
      });
      expect(queued).toBe(true);

      // Duplicate for same revision is idempotent
      const duplicate = await service.queuePendingReview(tx as never, {
        reviewKind,
        businessId: `${reviewKind}-1`,
        revision: 1,
        actorUserId: "staff-1"
      });
      expect(duplicate).toBe(false);

      const queuedRows = store.rows.filter((row) => row.action === "queued");
      expect(queuedRows).toHaveLength(2);
      expect(
        queuedRows.map((row) => (row.metadata as Record<string, unknown>).recipientId).sort()
      ).toEqual(["fin-dir-1", "fin-dir-2"]);

      await service.afterCommit();
      expect(sendForRoute).toHaveBeenCalledTimes(2);
      expect(sendForRoute).toHaveBeenCalledWith("13700000001", {
        domain: "fund_ledger",
        kind: "duty"
      });
      expect(sendForRoute).toHaveBeenCalledWith("13700000002", {
        domain: "fund_ledger",
        kind: "duty"
      });
    }
  );

  it("respects excludeSelfSubmit when requested", async () => {
    const { service, tx, store } = buildFixture();

    await service.queuePendingReview(tx as never, {
      reviewKind: "offline_paid_backfill",
      businessId: "bf-1",
      revision: 1,
      actorUserId: "fin-dir-1",
      excludeSelfSubmit: true
    });

    const queuedRows = store.rows.filter((row) => row.action === "queued");
    expect(queuedRows).toHaveLength(1);
    expect((queuedRows[0].metadata as Record<string, unknown>).recipientId).toBe("fin-dir-2");
  });

  it("cancels stale pending review SMS when the record has already been confirmed or revised", async () => {
    const { service, tx, store, sendForRoute, recordState } = buildFixture();

    await service.queuePendingReview(tx as never, {
      reviewKind: "project_cash_return",
      businessId: "cr-1",
      revision: 1,
      actorUserId: "staff-1"
    });
    recordState.project_cash_return.status = "confirmed";

    await service.afterCommit();
    expect(sendForRoute).not.toHaveBeenCalled();
    expect(store.rows.filter((row) => row.action === "cancelled")).toHaveLength(2);
  });

  it("queues returned rejection SMS to submitter on fund_ledger/rejected route and skips self-return", async () => {
    const { service, tx, sendForRoute, recordState } = buildFixture();
    recordState.non_operating_income.status = "returned";

    const selfReturn = await service.queueReturned(tx as never, {
      reviewKind: "non_operating_income",
      businessId: "noi-self",
      revision: 1,
      recipientUserId: "fin-dir-1",
      actorUserId: "fin-dir-1"
    });
    expect(selfReturn).toBe(false);

    const queued = await service.queueReturned(tx as never, {
      reviewKind: "non_operating_income",
      businessId: "noi-1",
      revision: 1,
      recipientUserId: "staff-1",
      actorUserId: "fin-dir-1"
    });
    expect(queued).toBe(true);

    await service.afterCommit();
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13700000099", {
      domain: "fund_ledger",
      kind: "rejected"
    });
  });

  it("wires FundAccountAdvanceService pending_review create, returnRecord, and resubmit to reviewNotifications", async () => {
    const account = {
      id: "acc-co-1",
      scopeKey: "company:co-1",
      kind: "company",
      companyEntityId: "co-1",
      company: { isActive: true, name: "华建公司" },
      publicCashCustody: null
    };
    const balanceReg = {
      id: "reg-1",
      accountId: "acc-co-1",
      version: 1,
      status: "confirmed",
      asOfDate: "2026-12-08",
      balanceYuan: new Prisma.Decimal("100000.0000"),
      coveredExecutionIds: [],
      sources: []
    };
    const baseRow = {
      id: "adv-rec-1",
      code: "DZ-20261208-001",
      status: "pending_review",
      revision: 1,
      openingTreatment: "included_in_opening",
      anchorAsOfDate: "2026-12-08",
      contributorKind: "other",
      contributorCompanyId: null,
      contributorPartyId: null,
      contributorUserId: null,
      contributorName: "张总",
      accountId: "acc-co-1",
      registrationId: null,
      sourceBatchId: null,
      projectId: null,
      amountYuan: new Prisma.Decimal("50000.0000"),
      historicalRepaymentStatus: "unrepaid",
      historicalRepaidYuan: new Prisma.Decimal("0.0000"),
      receivedOn: "2026-12-05",
      evidenceReference: "借款协议#1",
      evidenceFileId: null,
      note: null,
      custodianUserId: null,
      createdByUserId: "u-fs",
      createdAt: new Date("2026-12-08T01:00:00.000Z"),
      confirmedAt: null,
      confirmedByUserId: null,
      reviewNote: null,
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null,
      reversalRegistrationId: null,
      companyOwned: null,
      account: { id: "acc-co-1", scopeKey: "company:co-1", kind: "company", companyEntityId: "co-1", company: { name: "华建公司" } },
      project: null,
      createdBy: { id: "u-fs", name: "出纳" },
      confirmedBy: null,
      returnedBy: null,
      cancelledBy: null,
      reversedBy: null
    };

    const roleByUser: Record<string, string[]> = {
      "u-fs": ["finance_staff"],
      "u-fd": ["finance_director"]
    };
    let currentExisting = { ...baseRow };

    const tx = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          isActive: true
        }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          (roleByUser[where.userId] ?? []).map((key) => ({ positionId: `pos-${key}`, projectId: null }))
        )
      },
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) =>
          (where?.id?.in ?? []).map((id) => ({ id, key: id.replace(/^pos-/u, "") }))
        )
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(account),
        findMany: jest.fn().mockResolvedValue([{ ...account, registrations: [balanceReg] }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue(balanceReg),
        findMany: jest.fn().mockResolvedValue([balanceReg]),
        count: jest.fn().mockResolvedValue(0)
      },
      fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
      registeredPrincipalReturnSource: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
          if (where.idempotencyKey) return null;
          return currentExisting;
        }),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseRow,
          ...data,
          id: "adv-rec-1",
          amountYuan: new Prisma.Decimal(String(data.amountYuan)),
          historicalRepaidYuan: new Prisma.Decimal(String(data.historicalRepaidYuan ?? "0"))
        })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          currentExisting = {
            ...currentExisting,
            ...data,
            ...(data.amountYuan !== undefined
              ? { amountYuan: new Prisma.Decimal(String(data.amountYuan)) }
              : {}),
            ...(data.historicalRepaidYuan !== undefined
              ? { historicalRepaidYuan: new Prisma.Decimal(String(data.historicalRepaidYuan)) }
              : {})
          };
          return currentExisting;
        }),
        findUniqueOrThrow: jest.fn(async () => currentExisting)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
    };
    const reviewNotifications = {
      queuePendingReview: jest.fn().mockResolvedValue(true),
      queueReturned: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const advanceService = new FundAccountAdvanceService(
      prisma as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never,
      undefined,
      reviewNotifications as never
    );

    // 1. Register pending_review -> queuePendingReview + afterCommit
    const created = await advanceService.register("u-fs", {
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      idempotencyKey: "adv-sms-1",
      amountYuan: "50000.00",
      contributorKind: "other",
      contributorName: "张总",
      receivedOn: "2026-12-05",
      evidenceReference: "借款协议#1"
    });
    expect(created.status).toBe("pending_review");
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "fund_advance_receipt",
      businessId: "adv-rec-1",
      revision: 1,
      actorUserId: "u-fs"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    // 2. Return by finance_director -> queueReturned + afterCommit
    reviewNotifications.afterCommit.mockClear();
    await advanceService.returnRecord("u-fd", "adv-rec-1", {
      expectedRevision: 1,
      returnReason: "补充借款说明"
    });
    expect(reviewNotifications.queueReturned).toHaveBeenCalledWith(tx, {
      reviewKind: "fund_advance_receipt",
      businessId: "adv-rec-1",
      revision: 1,
      recipientUserId: "u-fs",
      actorUserId: "u-fd"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    // 3. Resubmit by creator -> queuePendingReview(revision 2) + afterCommit
    reviewNotifications.queuePendingReview.mockClear();
    reviewNotifications.afterCommit.mockClear();
    await advanceService.resubmit("u-fs", "adv-rec-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      amountYuan: "50000.00",
      contributorKind: "other",
      contributorName: "张总",
      receivedOn: "2026-12-05",
      evidenceReference: "借款协议#1-补全"
    });
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "fund_advance_receipt",
      businessId: "adv-rec-1",
      revision: 2,
      actorUserId: "u-fs"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it.each<FundReceiptReviewKind>([
    "outbound_loan_backfill",
    "outbound_loan_repayment",
    "loan_bilateral_offset",
    "payment_execution_correction"
  ])(
    "routes %s through outbox digest with manualRemindMatch and suppresses redundant SMS when manually reminded",
    async (reviewKind) => {
      process.env.APPROVAL_SMS_DIGEST_ENABLED = "true";
      const { service, tx, store, sendForRoute } = buildFixture();
      const bizId = `${reviewKind}-biz-1`;
      const enqueuedAt = new Date("2026-12-28T01:00:00.000Z"); // 09:00 Shanghai (Monday)
      const remindAt = new Date("2026-12-28T01:15:00.000Z");
      const digestNow = new Date("2026-12-28T01:30:00.000Z"); // 09:30 Shanghai (Monday)

      await service.queuePendingReview(tx as never, {
        reviewKind,
        businessId: bizId,
        revision: 1,
        actorUserId: "staff-1"
      });
      for (const row of store.rows) row.createdAt = enqueuedAt;

      // Digest mode defers duty intents on afterCommit()
      await service.afterCommit();
      expect(sendForRoute).not.toHaveBeenCalled();

      const candidates = await (
        service as unknown as {
          collectDigestCandidates: () => Promise<readonly DutyDigestCandidate[]>;
        }
      ).collectDigestCandidates();

      expect(candidates).toHaveLength(2);
      expect(candidates.map((c) => c.manualRemindMatch)).toEqual([
        { kind: "independent_review", independentId: `independent:${reviewKind}:${bizId}`, nodeIndex: 0 },
        { kind: "independent_review", independentId: `independent:${reviewKind}:${bizId}`, nodeIndex: 0 }
      ]);

      // Manual remind sent to fin-dir-1 suppresses digest for fin-dir-1 while fin-dir-2 still receives digest
      const digestPrisma = {
        auditLog: {
          findMany: jest.fn(async () => [
            {
              id: "req-1",
              action: "approval_progress.sms_request",
              metadata: { currentNodeIndex: 0 },
              createdAt: remindAt
            },
            {
              id: "res-1",
              action: "approval_progress.sms_recipient_result",
              metadata: { requestId: "req-1", userId: "fin-dir-1", status: "accepted" },
              createdAt: remindAt
            }
          ]),
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) =>
          cb({
            $executeRaw: jest.fn().mockResolvedValue(1),
            auditLog: {
              findFirst: jest.fn().mockResolvedValue(null),
              createMany: jest.fn().mockResolvedValue({ count: 1 })
            },
            user: {
              findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
                isActive: true,
                phone: where.id === "fin-dir-2" ? "13700000002" : "13700000001"
              }))
            }
          })
        )
      };
      const digestSms = {
        available: () => true,
        sendForRoute: jest.fn().mockResolvedValue({ status: "accepted" as const })
      };
      const digestService = new DutyDigestSmsService(digestPrisma as never, digestSms as never);
      const run = await digestService.runDueWindow(digestNow, {
        collectCandidates: async () => candidates
      });
      expect(run.supersededCount).toBe(1);
      expect(run.sentCount).toBe(1);
      expect(digestSms.sendForRoute).toHaveBeenCalledTimes(1);
      expect(digestSms.sendForRoute).toHaveBeenCalledWith("13700000002", {
        domain: "fund_ledger",
        kind: "duty"
      });
      expect(
        store.rows.some(
          (row) =>
            row.action === "cancelled" &&
            (row.metadata as Record<string, unknown> | null)?.reason === "superseded_by_manual_remind"
        )
      ).toBe(true);
    }
  );

  it("cancels stale outbound-loan dual-track and payment_execution_correction intents on confirm, withdraw, cancel, entryMode mismatch, or resubmit", async () => {
    const { service, tx, store, sendForRoute, recordState } = buildFixture();

    // 1. outbound_loan_backfill: non-backfill entryMode or withdrawn draft -> cancelled
    await service.queuePendingReview(tx as never, {
      reviewKind: "outbound_loan_backfill",
      businessId: "bf-1",
      revision: 1,
      actorUserId: "staff-1"
    });
    recordState.outbound_loan_backfill.entryMode = "approval";
    await service.afterCommit();
    expect(sendForRoute).not.toHaveBeenCalled();
    expect(store.rows.filter((r) => r.businessId === "bf-1" && r.action === "cancelled")).toHaveLength(2);

    // 2. outbound_loan_repayment: withdrawn to draft -> cancelled
    await service.queuePendingReview(tx as never, {
      reviewKind: "outbound_loan_repayment",
      businessId: "rp-1",
      revision: 1,
      actorUserId: "staff-1"
    });
    recordState.outbound_loan_repayment.status = "draft";
    await service.afterCommit();
    expect(sendForRoute).not.toHaveBeenCalled();
    expect(store.rows.filter((r) => r.businessId === "rp-1" && r.action === "cancelled")).toHaveLength(2);

    // 3. loan_bilateral_offset: confirmed -> cancelled; returned -> immediate rejected SMS
    await service.queuePendingReview(tx as never, {
      reviewKind: "loan_bilateral_offset",
      businessId: "bo-1",
      revision: 1,
      actorUserId: "staff-1"
    });
    recordState.loan_bilateral_offset.status = "returned";
    await service.queueReturned(tx as never, {
      reviewKind: "loan_bilateral_offset",
      businessId: "bo-1",
      revision: 1,
      recipientUserId: "staff-1",
      actorUserId: "fin-dir-1"
    });
    await service.afterCommit();
    expect(store.rows.filter((r) => r.businessId === "bo-1" && r.action === "cancelled")).toHaveLength(2);
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13700000099", { domain: "fund_ledger", kind: "rejected" });

    // 4. payment_execution_correction: withdraw -> resubmit supersedes rev:1 while delivering rev:2, and reject dispatches immediate rejected SMS
    sendForRoute.mockClear();
    await service.queuePendingReview(tx as never, {
      reviewKind: "payment_execution_correction",
      businessId: "corr-1",
      revision: 1,
      actorUserId: "staff-1"
    });
    const nextRev = await service.nextPendingReviewRevision(tx as never, "payment_execution_correction", "corr-1");
    expect(nextRev).toBe(2);
    await service.queuePendingReview(tx as never, {
      reviewKind: "payment_execution_correction",
      businessId: "corr-1",
      revision: nextRev,
      actorUserId: "staff-1"
    });
    await service.afterCommit();
    // rev:1 intents (2) cancelled as superseded; rev:2 intents (2) dispatched
    expect(store.rows.filter((r) => r.businessId === "corr-1" && r.action === "cancelled")).toHaveLength(2);
    expect(sendForRoute).toHaveBeenCalledTimes(2);

    sendForRoute.mockClear();
    recordState.payment_execution_correction.status = "rejected";
    const curRev = await service.currentPendingReviewRevision(tx as never, "payment_execution_correction", "corr-1");
    expect(curRev).toBe(2);
    // Stale rev:1 rejected intent is cancelled when a newer rev:2 duty intent exists; rev:2 rejected intent dispatches
    await service.queueReturned(tx as never, {
      reviewKind: "payment_execution_correction",
      businessId: "corr-1",
      revision: 1,
      recipientUserId: "staff-1",
      actorUserId: "fin-dir-1"
    });
    await service.queueReturned(tx as never, {
      reviewKind: "payment_execution_correction",
      businessId: "corr-1",
      revision: curRev,
      recipientUserId: "staff-1",
      actorUserId: "fin-dir-1"
    });
    await service.afterCommit();
    expect(store.rows.filter((r) => r.businessId === "corr-1" && r.action === "cancelled")).toHaveLength(3);
    expect(sendForRoute).toHaveBeenCalledTimes(1);
    expect(sendForRoute).toHaveBeenCalledWith("13700000099", { domain: "fund_ledger", kind: "rejected" });
  });

  it("defers payment_execution_correction intents under payment module write freeze without cancelling them", async () => {
    const prevMode = process.env.OPERATIONAL_WRITE_FREEZE_MODE;
    const prevModules = process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
    try {
      process.env.OPERATIONAL_WRITE_FREEZE_MODE = "modules";
      process.env.OPERATIONAL_WRITE_FREEZE_MODULES = "payment";
      const { service, tx, store, sendForRoute } = buildFixture();
      await service.queuePendingReview(tx as never, {
        reviewKind: "payment_execution_correction",
        businessId: "corr-freeze-1",
        revision: 1,
        actorUserId: "staff-1"
      });
      await service.afterCommit();
      expect(sendForRoute).not.toHaveBeenCalled();
      expect(store.rows.filter((r) => r.action === "cancelled")).toHaveLength(0);
    } finally {
      if (prevMode === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODE;
      else process.env.OPERATIONAL_WRITE_FREEZE_MODE = prevMode;
      if (prevModules === undefined) delete process.env.OPERATIONAL_WRITE_FREEZE_MODULES;
      else process.env.OPERATIONAL_WRITE_FREEZE_MODULES = prevModules;
    }
  });
});
