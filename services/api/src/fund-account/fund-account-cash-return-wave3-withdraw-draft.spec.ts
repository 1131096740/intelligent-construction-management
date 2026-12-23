import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundAccountCashReturnService } from "./fund-account-cash-return.service";

const D = (value: string) => new Prisma.Decimal(value);

function makeCashReturnFixture(options?: {
  roles?: string[];
  rowOverrides?: Record<string, unknown>;
  asOfDate?: string;
}) {
  const roles = options?.roles ?? ["finance_staff"];
  const asOfDate = options?.asOfDate ?? "2026-12-10";

  let storedRow: Record<string, unknown> = {
    id: "cr-1",
    code: "XJHL-20261205-001",
    status: "pending_review",
    openingTreatment: "included_in_opening",
    anchorAsOfDate: asOfDate,
    revision: 1,
    attributionScope: "project",
    projectId: "proj-1",
    accountId: "acc-cash",
    registrationId: null,
    sourceBatchId: null,
    sourceKind: "other",
    contractId: null,
    affiliateContractFactId: null,
    linkedCompanyEntityId: null,
    linkedCompanyNameSnapshot: null,
    contractCodeSnapshot: null,
    contractNameSnapshot: null,
    counterpartyName: "甲班组",
    grossReturnedAmountCents: 1000000n,
    handlingFeeAmountCents: 20000n,
    netCashReceivedCents: 980000n,
    receivedOn: "2026-12-05",
    reduceOriginalCost: true,
    evidenceReference: "历史回流签收单 001",
    evidenceFileId: "file-cr-1",
    note: "初始备注",
    createdByUserId: "u-staff",
    createdAt: new Date("2026-12-05T08:00:00.000Z"),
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
    idempotencyKey: "idem-cr-1",
    payloadFingerprint: "fp-cr-1",
    project: { id: "proj-1", code: "P-01", name: "测试项目" },
    evidenceFile: {
      id: "file-cr-1",
      originalName: "cash.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048
    },
    registration: null,
    createdBy: { id: "u-staff", name: "出纳小王" },
    confirmedBy: null,
    returnedBy: null,
    cancelledBy: null,
    reversedBy: null,
    ...options?.rowOverrides
  };

  const updateCalls: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: storedRow.id }]),
    user: { findUnique: jest.fn().mockResolvedValue({ id: "u-staff", isActive: true }) },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key, idx) => ({ positionId: `pos-${idx}`, projectId: null, position: { key } }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(roles.map((key, idx) => ({ id: `pos-${idx}`, key })))
    },
    registeredFundAccount: {
      findUnique: jest.fn().mockResolvedValue({
        id: "acc-cash",
        scopeKey: "public_cash",
        kind: "public_cash",
        publicCashCustody: { currentCustodianId: "u-custodian" },
        registrations: [
          {
            id: "reg-1",
            accountId: "acc-cash",
            version: 1,
            status: "confirmed",
            asOfDate,
            balanceYuan: D("50000.0000"),
            coveredExecutionIds: [],
            sources: []
          }
        ]
      })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue({
        id: "reg-1",
        accountId: "acc-cash",
        version: 1,
        status: "confirmed",
        asOfDate,
        balanceYuan: D("50000.0000"),
        coveredExecutionIds: [],
        sources: []
      }),
      findMany: jest.fn().mockResolvedValue([{ id: "reg-1" }]),
      count: jest.fn().mockResolvedValue(0)
    },
    fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPrincipalReturnSource: { findMany: jest.fn().mockResolvedValue([]) },
    registeredPaymentFunding: { findMany: jest.fn().mockResolvedValue([]) },
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: "proj-1", code: "P-01", name: "测试项目" })
    },
    fileObject: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        uploadedByUserId: "u-staff",
        storageStatus: "active"
      }))
    },
    projectCashReturnRegistration: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === storedRow.id ? storedRow : null
      ),
      findUniqueOrThrow: jest.fn().mockImplementation(async () => storedRow),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updateCalls.push(data);
        storedRow = {
          ...storedRow,
          ...data,
          ...(data.cancelledByUserId ? { cancelledBy: { id: String(data.cancelledByUserId), name: "出纳小王" } } : {})
        };
        return storedRow;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx))
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };

  const service = new FundAccountCashReturnService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return { service, tx, audit, reviewNotifications, updateCalls };
}

describe("Wave 3 D5: FundAccountCashReturnService withdraw & draft lifecycle", () => {
  it("allows creator to withdraw pending_review -> draft with FOR UPDATE lock, minimal column update, and audit log", async () => {
    const { service, tx, audit, updateCalls } = makeCashReturnFixture();

    const result = await service.withdraw("u-staff", "cr-1", {
      expectedRevision: 1,
      reason: "手续费需重新核对"
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(updateCalls).toEqual([{ status: "draft" }]);
    expect(result.status).toBe("draft");
    expect(result.statusLabel).toBe("草稿");
    expect(result.canWithdraw).toBe(false);
    expect(result.canEditDraft).toBe(true);
    expect(result.canResubmit).toBe(true);
    expect(result.canCancel).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "u-staff",
        action: "fund_account.project_cash_return.withdraw",
        businessType: "project_cash_return",
        businessId: "cr-1",
        metadata: expect.objectContaining({
          code: "XJHL-20261205-001",
          revision: 1,
          reason: "手续费需重新核对"
        })
      })
    );
  });

  it("allows creator to withdraw with optional note/empty payload without password", async () => {
    const { service, audit, tx } = makeCashReturnFixture();
    const result = await service.withdraw("u-staff", "cr-1", { note: "补充附件" });
    expect(result.status).toBe("draft");
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.project_cash_return.withdraw",
        metadata: expect.objectContaining({ reason: "补充附件" })
      })
    );
  });

  it("rejects non-creator withdraw with 403 ForbiddenException", async () => {
    const { service, tx } = makeCashReturnFixture({ roles: ["finance_director"] });
    await expect(service.withdraw("u-other", "cr-1", {})).rejects.toThrow(ForbiddenException);
    expect(tx.projectCashReturnRegistration.update).not.toHaveBeenCalled();
  });

  it("rejects withdraw when already confirmed or not pending_review with 409 ConflictException", async () => {
    for (const status of ["confirmed", "returned", "draft", "cancelled", "reversed"]) {
      const { service, tx } = makeCashReturnFixture({ rowOverrides: { status } });
      await expect(service.withdraw("u-staff", "cr-1", {})).rejects.toThrow(ConflictException);
      expect(tx.projectCashReturnRegistration.update).not.toHaveBeenCalled();
    }
  });

  it("allows creator to edit draft -> draft keeping revision, accountId, and openingTreatment immutable", async () => {
    const { service, tx, audit, updateCalls } = makeCashReturnFixture({
      rowOverrides: { status: "draft", revision: 2 }
    });

    await expect(
      service.updateDraft("u-staff", "cr-1", {
        expectedRevision: 2,
        openingTreatment: "post_opening_add",
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "8000",
        netCashReceivedYuan: "7900",
        handlingFeeYuan: "100",
        receivedOn: "2026-12-05",
        reduceOriginalCost: false,
        evidenceReference: "草稿编辑"
      })
    ).rejects.toThrow(BadRequestException);

    const updated = await service.updateDraft("u-staff", "cr-1", {
      expectedRevision: 2,
      openingTreatment: "included_in_opening",
      attributionScope: "project",
      projectId: "proj-1",
      sourceKind: "other",
      counterpartyName: "乙班组",
      grossReturnedAmountYuan: "8000",
      netCashReceivedYuan: "7900",
      handlingFeeYuan: "100",
      receivedOn: "2026-12-06",
      reduceOriginalCost: false,
      evidenceReference: "更新后的现金回流签收单",
      evidenceFileId: "file-cr-1",
      note: "已核对"
    });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(updateCalls[0]).toMatchObject({
      status: "draft",
      revision: 2,
      openingTreatment: "included_in_opening",
      grossReturnedAmountCents: 800000n,
      netCashReceivedCents: 790000n,
      handlingFeeAmountCents: 10000n,
      evidenceReference: "更新后的现金回流签收单"
    });
    expect(updateCalls[0]).not.toHaveProperty("accountId");
    expect(updated.status).toBe("draft");
    expect(updated.revision).toBe(2);
    expect(updated.canEditDraft).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.project_cash_return.update_draft",
        businessId: "cr-1",
        metadata: expect.objectContaining({ revision: 2 })
      })
    );
  });

  it("enforces 403 for non-creator and 409 for non-draft on updateDraft", async () => {
    const { service: nonCreatorSvc } = makeCashReturnFixture({
      rowOverrides: { status: "draft" }
    });
    await expect(
      nonCreatorSvc.updateDraft("u-other", "cr-1", {
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "5000",
        netCashReceivedYuan: "5000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        evidenceReference: "依据"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: wrongStateSvc } = makeCashReturnFixture({
      rowOverrides: { status: "confirmed" }
    });
    await expect(
      wrongStateSvc.updateDraft("u-staff", "cr-1", {
        projectId: "proj-1",
        sourceKind: "other",
        grossReturnedAmountYuan: "5000",
        netCashReceivedYuan: "5000",
        handlingFeeYuan: "0",
        receivedOn: "2026-12-05",
        evidenceReference: "依据"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("allows creator to resubmit draft -> pending_review incrementing revision + 1 and queueing notification", async () => {
    const { service, tx, audit, reviewNotifications, updateCalls } = makeCashReturnFixture({
      rowOverrides: { status: "draft", revision: 2 }
    });

    const resubmitted = await service.resubmit("u-staff", "cr-1", {
      expectedRevision: 2,
      openingTreatment: "included_in_opening",
      attributionScope: "project",
      projectId: "proj-1",
      sourceKind: "other",
      grossReturnedAmountYuan: "12000",
      netCashReceivedYuan: "11800",
      handlingFeeYuan: "200",
      receivedOn: "2026-12-05",
      reduceOriginalCost: true,
      evidenceReference: "重新提交签收单"
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(updateCalls[0]).toMatchObject({
      status: "pending_review",
      revision: 3,
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(3);
    expect(resubmitted.canWithdraw).toBe(true);
    expect(resubmitted.canEditDraft).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.project_cash_return.resubmit",
        metadata: expect.objectContaining({ revision: 3, previousStatus: "draft" })
      })
    );
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "project_cash_return",
      businessId: "cr-1",
      revision: 3,
      actorUserId: "u-staff"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("allows creator to cancel draft -> cancelled with default non-empty cancelReason when omitted", async () => {
    const { service, tx, audit, updateCalls } = makeCashReturnFixture({
      rowOverrides: { status: "draft", revision: 1 }
    });

    const cancelled = await service.cancel("u-staff", "cr-1", { expectedRevision: 1 });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(updateCalls[0]).toMatchObject({
      status: "cancelled",
      cancelledByUserId: "u-staff",
      cancelReason: "发起人放弃草稿"
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBe("发起人放弃草稿");
    expect(cancelled.canCancel).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.project_cash_return.cancel",
        metadata: expect.objectContaining({
          previousStatus: "draft",
          cancelReason: "发起人放弃草稿"
        })
      })
    );
  });

  it("rejects cancel by non-creator with 403 and cancel on pending_review/confirmed with 409", async () => {
    const { service: nonCreatorSvc } = makeCashReturnFixture({
      rowOverrides: { status: "draft" }
    });
    await expect(nonCreatorSvc.cancel("u-other", "cr-1", {})).rejects.toThrow(ForbiddenException);

    const { service: confirmedSvc } = makeCashReturnFixture({
      rowOverrides: { status: "confirmed" }
    });
    await expect(confirmedSvc.cancel("u-staff", "cr-1", {})).rejects.toThrow(ConflictException);
  });
});
