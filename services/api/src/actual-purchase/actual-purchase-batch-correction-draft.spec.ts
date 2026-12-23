import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ActualPurchaseBatchService } from "./actual-purchase-batch.service";

function makeFixture(options: {
  correctionStatus?: string;
  hasApproveLog?: boolean;
} = {}) {
  const now = new Date("2026-12-23T08:00:00.000Z");
  const batch = {
    id: "batch-1",
    idempotencyKey: "k-1",
    payloadFingerprint: "fp-1",
    kind: "general",
    procurementId: "gp-1",
    procurementVersionId: null,
    projectId: "proj-1",
    companyEntityId: "comp-1",
    supplierName: "某材料供应商",
    totalAmountCents: 100000n,
    effectiveTotalAmountCents: 100000n,
    costVersion: 1,
    costFactId: "fact-1",
    costConfirmedAt: now,
    costConfirmedByUserId: "fin-dir",
    status: "recorded",
    note: null,
    createdByUserId: "applicant-1",
    createdAt: now,
    updatedAt: now
  };
  const correction = {
    id: "corr-1",
    batchId: batch.id,
    idempotencyKey: "ck-1",
    status: options.correctionStatus ?? "pending_confirm",
    originalTotalAmountCents: 100000n,
    correctedTotalAmountCents: 80000n,
    correctionDeltaCents: -20000n,
    reason: "少发两件材料",
    requestedByUserId: "applicant-1",
    confirmedByUserId: null,
    confirmedAt: null,
    confirmationKey: null,
    payloadFingerprint: "cfp-1",
    createdAt: now,
    updatedAt: now
  };
  const round = {
    id: "round-1",
    businessType: "actual_purchase_batch_correction",
    businessId: correction.id,
    status: "in_progress",
    currentNodeIndex: 0,
    frozenNodes: [
      { name: "财务主管确认实际采购更正", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ]
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: batch.id }]),
    actualPurchaseBatch: {
      findUnique: jest.fn().mockResolvedValue(batch)
    },
    actualPurchaseBatchLine: { findMany: jest.fn().mockResolvedValue([]) },
    spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
    expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
    actualPurchaseBatchCorrection: {
      findUnique: jest.fn().mockResolvedValue(correction),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([correction]),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...correction, ...data }))
    },
    generalProcurement: {
      findUnique: jest.fn().mockResolvedValue({ id: "gp-1", estimatedAmountCents: 200000n, approvedAmountCents: 200000n })
    },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(round),
      findMany: jest.fn().mockResolvedValue([round]),
      update: jest.fn().mockResolvedValue({ ...round, status: "withdrawn" }),
      create: jest.fn().mockResolvedValue({ id: "round-2", status: "in_progress" })
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue(options.hasApproveLog ? { id: "app-log", action: "approve" } : null),
      findMany: jest.fn().mockResolvedValue(
        options.hasApproveLog ? [{ approvalInstanceId: round.id, action: "approve" }] : []
      ),
      create: jest.fn().mockResolvedValue({ id: "withdraw-log" })
    },
    position: {
      findUnique: jest.fn().mockResolvedValue({ id: "pos-fin-dir" }),
      findMany: jest.fn().mockResolvedValue([{ id: "pos-fin-staff", key: "finance_staff" }])
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ userId: "applicant-1", positionId: "pos-fin-staff", projectId: null }])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "applicant-1", isActive: true, isSuperAdmin: false }),
      findMany: jest.fn().mockResolvedValue([{ id: "fin-dir", isActive: true }])
    }
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    actualPurchaseBatchCorrection: {
      findUnique: jest.fn().mockResolvedValue({ batchId: batch.id })
    }
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ActualPurchaseBatchService(
    prisma as never,
    audit as never,
    {} as never,
    {} as never
  );
  return { service, tx, batch, correction, audit };
}

describe("ActualPurchaseBatchCorrection Wave 2 withdraw & draft lifecycle", () => {
  it("withdraws pending_confirm correction to draft (updating only status), edits draft, resubmits new round, and abandons", async () => {
    const { service, tx, batch, correction } = makeFixture();

    const detailBefore = await service.detail("applicant-1", batch.id);
    expect(detailBefore.corrections[0]).toMatchObject({
      canWithdrawApproval: true,
      canEditDraft: false,
      canResubmit: false,
      canAbandonDraft: false
    });

    const withdrawn = await service.withdrawCorrectionById("applicant-1", correction.id, {
      reason: "单价核对有误"
    });
    expect(withdrawn.status).toBe("draft");
    expect(tx.actualPurchaseBatchCorrection.update).toHaveBeenCalledWith({
      where: { id: correction.id },
      data: { status: "draft" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "withdraw", actorUserId: "applicant-1" })
      })
    );

    correction.status = "draft";
    const edited = await service.updateCorrectionDraft("applicant-1", batch.id, correction.id, {
      correctedTotalAmountCents: "90000",
      reason: "重新核对后少发一件"
    });
    expect(edited.correctedTotalAmountCents).toBe("90000");

    const resubmitted = await service.resubmitCorrection("applicant-1", batch.id, correction.id);
    expect(resubmitted.status).toBe("pending_confirm");
    expect(resubmitted.approvalInstanceId).toBe("round-2");

    const abandoned = await service.abandonCorrection("applicant-1", batch.id, correction.id, {
      reason: "无需更正"
    });
    expect(abandoned.status).toBe("abandoned");
  });

  it("blocks withdrawal after approval (409) and by non-applicant (403)", async () => {
    const approved = makeFixture({ hasApproveLog: true });
    await expect(
      approved.service.withdrawCorrection("applicant-1", "batch-1", "corr-1")
    ).rejects.toBeInstanceOf(ConflictException);

    const other = makeFixture();
    await expect(
      other.service.withdrawCorrection("other-user", "batch-1", "corr-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
