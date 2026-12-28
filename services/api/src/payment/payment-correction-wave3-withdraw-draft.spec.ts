import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PaymentCorrectionService } from "./payment-correction.service";

const CORR_ID = "60000000-0000-4000-8000-000000000001";
const PAY_ID = "60000000-0000-4000-8000-000000000002";
const EXEC_ID = "60000000-0000-4000-8000-000000000003";

function createF10bHarness(options?: { status?: string; requestedByUserId?: string }) {
  const status = options?.status ?? "pending_confirm";
  const requestedByUserId = options?.requestedByUserId ?? "finance-1";
  let correction: Record<string, unknown> = {
    id: CORR_ID,
    idempotencyKey: "corr-idem-1",
    paymentExecutionId: EXEC_ID,
    paymentRequestId: PAY_ID,
    projectId: "proj-1",
    status,
    correctionReason: "银行流水日期有误",
    originalAmountCents: 100000n,
    correctedAmountCents: 90000n,
    amountDeltaCents: -10000n,
    originalPaidAt: new Date("2026-10-05T00:00:00.000Z"),
    correctedPaidAt: new Date("2026-10-06T00:00:00.000Z"),
    originalSnapshot: {
      entryKind: "original",
      executionId: EXEC_ID,
      paymentRequestId: PAY_ID,
      projectId: "proj-1",
      amountCents: "100000",
      paidAt: "2026-10-05",
      executedByUserId: "finance-1",
      companyEntityIdSnapshot: "co-1",
      fundingAccountId: null,
      correctionOf: null
    },
    reversalSnapshot: {
      entryKind: "reversal",
      executionId: EXEC_ID,
      paymentRequestId: PAY_ID,
      amountCents: "100000",
      paidAt: "2026-10-05",
      reason: "银行流水日期有误",
      adjusts: "original"
    },
    correctionSnapshot: {
      entryKind: "correction",
      executionId: EXEC_ID,
      paymentRequestId: PAY_ID,
      amountCents: "90000",
      paidAt: "2026-10-06",
      reason: "银行流水日期有误",
      adjusts: "original"
    },
    requestedByUserId,
    confirmedByUserId: status === "confirmed" ? "director-1" : null,
    confirmedAt: status === "confirmed" ? new Date("2026-10-07T00:00:00.000Z") : null,
    confirmationKey: status === "confirmed" ? "confirm-1" : null,
    rejectedByUserId: null,
    rejectedAt: null,
    rejectionReason: null,
    rejectionKey: null,
    selfReviewReason: null,
    reviewNote: null,
    fundRegistrationId: null,
    payloadFingerprint: "fp-1",
    createdAt: new Date("2026-10-06T00:00:00.000Z")
  };

  const execution = {
    id: EXEC_ID,
    paymentRequestId: PAY_ID,
    amountCents: 100000n,
    paidAt: new Date("2026-10-05T00:00:00.000Z"),
    executedByUserId: "finance-1",
    companyEntityIdSnapshot: "co-1"
  };

  const payment = {
    id: PAY_ID,
    code: "FK-2026-001",
    projectId: "proj-1",
    contractId: "contract-1",
    contractVersionId: "cv-1",
    settlementId: null,
    signedSettlementId: null,
    sourceType: "settlement",
    contractDueBasis: null,
    status: "partially_paid",
    requestedAmountCents: 200000n,
    approvedAmountCents: 200000n,
    paidAmountCents: 100000n,
    remainingWithdrawnCents: 0n
  };

  const auditLogs: Array<Record<string, unknown>> = [];
  const rawQueries: string[] = [];

  const tx = {
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      const text = Array.isArray(sql) ? sql.join("?") : sql.sql;
      rawQueries.push(text);
      if (text.includes('SELECT p."key" FROM "UserPosition"')) {
        const actor = (sql as Prisma.Sql).values?.[0];
        if (actor === "director-1") return [{ key: "finance_director" }];
        if (actor === "outsider-1") return [{ key: "employee" }];
        return [{ key: "finance_staff" }];
      }
      if (text.includes("jg_read_payment_refund_capacity_v1")) {
        return [{ first_refund_day: null }];
      }
      if (text.includes("clock_timestamp()")) {
        return [{ rejectedAt: new Date("2026-10-08T00:00:00.000Z") }];
      }
      return [{ id: CORR_ID }];
    }),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      })),
      findMany: jest.fn(async () => [
        { id: "finance-1", name: "出纳甲" },
        { id: "director-1", name: "财务主管" }
      ])
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) => {
        if (where.userId === "director-1") return [{ positionId: "pos-dir" }];
        if (where.userId === "outsider-1") return [{ positionId: "pos-emp" }];
        return [{ positionId: "pos-fin" }];
      })
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
        const all = [
          { id: "pos-fin", key: "finance_staff" },
          { id: "pos-dir", key: "finance_director" },
          { id: "pos-emp", key: "employee" }
        ];
        const ids = where?.id?.in ?? [];
        return ids.length ? all.filter(p => ids.includes(p.id)) : all;
      })
    },
    paymentExecutionCorrection: {
      findUnique: jest.fn(async ({ where }: { where?: { id?: string; idempotencyKey?: string } }) =>
        where?.idempotencyKey ? null : { ...correction }
      ),
      findFirst: jest.fn(async ({ where }: { where: { status?: string } }) =>
        where?.status === correction.status ? { ...correction } : null
      ),
      findMany: jest.fn(async () => []),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        correction = { ...correction, ...data, id: CORR_ID };
        return { ...correction };
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        correction = { ...correction, ...data };
        return { ...correction };
      })
    },
    paymentRequest: {
      findFirst: jest.fn(async () => ({ ...payment })),
      findUniqueOrThrow: jest.fn(async () => ({ ...payment }))
    },
    paymentExecution: {
      findFirst: jest.fn(async () => ({ ...execution })),
      findUniqueOrThrow: jest.fn(async () => ({ ...execution }))
    },
    paymentExecutionRefund: {
      aggregate: jest.fn(async () => ({ _sum: { amountCents: 0n } }))
    },
    registeredPaymentFunding: {
      findUnique: jest.fn(async () => null)
    },
    registeredPaymentProjectAdvance: {
      findFirst: jest.fn(async () => null)
    },
    interEntityRelationshipEntry: {
      findMany: jest.fn(async () => [])
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };
  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    currentPendingReviewRevision: jest.fn().mockResolvedValue(2),
    nextPendingReviewRevision: jest.fn().mockResolvedValue(2),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  const service = new PaymentCorrectionService(
    prisma as never,
    audit as never,
    { confirmPassword: jest.fn() } as never,
    reviewNotifications as never
  );

  return { service, tx, reviewNotifications, getCorrection: () => correction, auditLogs, rawQueries };
}

describe("Wave 3 F10b: PaymentExecutionCorrection withdraw -> draft -> edit -> resubmit -> abandon", () => {
  it("withdraws pending_confirm to draft with row lock and audit, edits draft, resubmits, re-withdraws, and abandons", async () => {
    const h = createF10bHarness();

    const withdrawn = await h.service.withdraw(CORR_ID, "finance-1", { reason: "重新核对回单" });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canAbandon).toBe(true);
    expect(withdrawn.canWithdraw).toBe(false);
    expect(h.rawQueries.some(q => q.includes('FROM "PaymentExecutionCorrection"') && q.includes("FOR UPDATE"))).toBe(true);
    expect(h.auditLogs.some(l => l.action === "payment.execution.correction.withdraw")).toBe(true);

    // Director cannot confirm or reject a draft correction (409)
    await expect(
      h.service.confirm(CORR_ID, "director-1", {
        confirmationPassword: "Password123!",
        idempotencyKey: "confirm-draft-1"
      })
    ).rejects.toThrow(ConflictException);
    await expect(
      h.service.reject(CORR_ID, "director-1", {
        rejectionReason: "测试驳回",
        idempotencyKey: "reject-draft-1"
      })
    ).rejects.toThrow(ConflictException);

    // Edit draft
    const edited = await h.service.updateDraft(CORR_ID, "finance-1", {
      correctedAmountCents: "95000",
      correctedPaidAt: "2026-10-08",
      correctionReason: "按修订回单更正金额与日期"
    });
    expect(edited.status).toBe("draft");
    expect(edited.correctedAmountCents).toBe("95000");
    expect(edited.correctedPaidAt).toBe("2026-10-08");
    expect(h.auditLogs.some(l => l.action === "payment.execution.correction.draft.update")).toBe(true);

    // Resubmit draft -> pending_confirm
    const resubmitted = await h.service.resubmit(CORR_ID, "finance-1", {});
    expect(resubmitted.status).toBe("pending_confirm");
    expect(resubmitted.canWithdraw).toBe(true);
    expect(h.auditLogs.some(l => l.action === "payment.execution.correction.resubmit")).toBe(true);

    // Withdraw again and abandon
    await h.service.withdraw(CORR_ID, "finance-1", {});
    const abandoned = await h.service.abandon(CORR_ID, "finance-1", { reason: "核对无误无需更正" });
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.reviewNote).toBe("核对无误无需更正");
    expect(h.auditLogs.some(l => l.action === "payment.execution.correction.abandon")).toBe(true);
  });

  it("blocks non-requester with 403 and already-confirmed correction with 409", async () => {
    const h = createF10bHarness({ requestedByUserId: "finance-1" });
    await expect(h.service.withdraw(CORR_ID, "director-1", {})).rejects.toThrow(ForbiddenException);

    const confirmed = createF10bHarness({ status: "confirmed" });
    await expect(confirmed.service.withdraw(CORR_ID, "finance-1", {})).rejects.toThrow(ConflictException);
  });

  it("wires request, resubmit, and reject transitions into FundReceiptReviewNotificationService outbox", async () => {
    const hReq = createF10bHarness({ status: "draft" });
    await hReq.service.request(PAY_ID, EXEC_ID, "finance-1", {
      correctedAmountCents: "95000",
      correctedPaidAt: "2026-10-06",
      correctionReason: "银行回单金额核对差异",
      idempotencyKey: "req-outbox-1"
    });
    expect(hReq.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(hReq.tx, {
      reviewKind: "payment_execution_correction",
      businessId: CORR_ID,
      revision: 1,
      actorUserId: "finance-1"
    });
    expect(hReq.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    const h = createF10bHarness({ status: "draft" });

    await h.service.resubmit(CORR_ID, "finance-1", {});
    expect(h.reviewNotifications.nextPendingReviewRevision).toHaveBeenCalledWith(
      h.tx,
      "payment_execution_correction",
      CORR_ID
    );
    expect(h.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(h.tx, {
      reviewKind: "payment_execution_correction",
      businessId: CORR_ID,
      revision: 2,
      actorUserId: "finance-1"
    });
    expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    h.reviewNotifications.afterCommit.mockClear();
    await h.service.reject(CORR_ID, "director-1", {
      rejectionReason: "更正依据不足",
      idempotencyKey: "rej-outbox-1"
    });
    expect(h.reviewNotifications.currentPendingReviewRevision).toHaveBeenCalledWith(
      h.tx,
      "payment_execution_correction",
      CORR_ID
    );
    expect(h.reviewNotifications.queueReturned).toHaveBeenCalledWith(h.tx, {
      reviewKind: "payment_execution_correction",
      businessId: CORR_ID,
      revision: 2,
      recipientUserId: "finance-1",
      actorUserId: "director-1"
    });
    expect(h.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });
});
