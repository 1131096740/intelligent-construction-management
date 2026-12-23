import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundAccountAdvanceService } from "./fund-account-advance.service";

const D = (value: string) => new Prisma.Decimal(value);

function makeAdvanceFixture(options?: {
  roles?: string[];
  rowOverrides?: Record<string, unknown>;
  asOfDate?: string;
}) {
  const roles = options?.roles ?? ["finance_staff"];
  const asOfDate = options?.asOfDate ?? "2026-12-10";

  let storedRow: Record<string, unknown> = {
    id: "adv-1",
    code: "DZJK-20261205-001",
    status: "pending_review",
    openingTreatment: "included_in_opening",
    anchorAsOfDate: asOfDate,
    revision: 1,
    accountId: "acc-co-1",
    registrationId: null,
    sourceBatchId: null,
    contributorKind: "person",
    contributorId: "contrib-1",
    contributorKey: "person:张三",
    contributorNameSnapshot: "张三",
    projectId: "proj-1",
    amountYuan: D("10000.0000"),
    historicalRepaymentStatus: "unrepaid",
    historicalRepaidYuan: D("0.0000"),
    receivedOn: "2026-12-05",
    evidenceReference: "收据编号 001",
    evidenceFileId: "file-old",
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
    idempotencyKey: "idem-adv-1",
    payloadFingerprint: "fp-1",
    companyOwned: null,
    account: {
      id: "acc-co-1",
      scopeKey: "company:co-1",
      kind: "company",
      companyEntityId: "co-1",
      company: { id: "co-1", name: "测试甲公司", isActive: true },
      publicCashCustody: null
    },
    project: { id: "proj-1", code: "P-01", name: "测试项目" },
    evidenceFile: {
      id: "file-old",
      originalName: "old.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024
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
        id: "acc-co-1",
        scopeKey: "company:co-1",
        kind: "company",
        companyEntityId: "co-1",
        company: { id: "co-1", name: "测试甲公司", isActive: true },
        publicCashCustody: null
      }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "acc-co-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          publicCashCustody: null,
          registrations: [
            {
              id: "reg-1",
              accountId: "acc-co-1",
              version: 1,
              status: "confirmed",
              asOfDate,
              balanceYuan: D("50000.0000"),
              coveredExecutionIds: [],
              sources: []
            }
          ]
        }
      ])
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockResolvedValue({
        id: "reg-1",
        accountId: "acc-co-1",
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
    registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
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
    registeredFundAdvanceReceipt: {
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
          ...(data.amountYuan !== undefined ? { amountYuan: D(String(data.amountYuan)) } : {}),
          ...(data.historicalRepaidYuan !== undefined
            ? { historicalRepaidYuan: D(String(data.historicalRepaidYuan)) }
            : {}),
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

  const service = new FundAccountAdvanceService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return { service, tx, audit, reviewNotifications, updateCalls };
}

describe("Wave 3 D4: FundAccountAdvanceService withdraw & draft lifecycle", () => {
  it("allows creator to withdraw pending_review -> draft with FOR UPDATE lock, minimal column update, and audit log", async () => {
    const { service, tx, audit, updateCalls } = makeAdvanceFixture();

    const result = await service.withdraw("u-staff", "adv-1", {
      expectedRevision: 1,
      reason: "金额录错需修改"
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
        action: "fund_account.advance.withdraw",
        businessType: "registered_fund_advance_receipt",
        businessId: "adv-1",
        metadata: expect.objectContaining({
          code: "DZJK-20261205-001",
          revision: 1,
          reason: "金额录错需修改"
        })
      })
    );
  });

  it("allows creator to withdraw without reason/note (optional reason, no password)", async () => {
    const { service, audit, tx } = makeAdvanceFixture();
    const result = await service.withdraw("u-staff", "adv-1", {});
    expect(result.status).toBe("draft");
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.advance.withdraw",
        metadata: expect.objectContaining({ reason: null })
      })
    );
  });

  it("rejects non-creator withdraw with 403 ForbiddenException", async () => {
    const { service, tx } = makeAdvanceFixture({ roles: ["finance_director"] });
    await expect(service.withdraw("u-other", "adv-1", { reason: "他人代撤" })).rejects.toThrow(
      ForbiddenException
    );
    expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("rejects withdraw when status is already confirmed or not pending_review with 409 ConflictException", async () => {
    for (const status of ["confirmed", "returned", "draft", "cancelled", "reversed"]) {
      const { service, tx } = makeAdvanceFixture({ rowOverrides: { status } });
      await expect(service.withdraw("u-staff", "adv-1", {})).rejects.toThrow(ConflictException);
      expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
    }
  });

  it("rejects withdraw for company-owned advance receipt with 409 ConflictException", async () => {
    const { service, tx } = makeAdvanceFixture({
      rowOverrides: { companyOwned: { receiptId: "adv-1" } }
    });
    await expect(service.withdraw("u-staff", "adv-1", {})).rejects.toThrow(ConflictException);
    expect(tx.registeredFundAdvanceReceipt.update).not.toHaveBeenCalled();
  });

  it("allows creator to edit draft -> draft keeping revision and openingTreatment, rejecting unknown contributor or post_opening_add", async () => {
    const { service, tx, audit, updateCalls } = makeAdvanceFixture({
      rowOverrides: { status: "draft", revision: 2 }
    });

    await expect(
      service.updateDraft("u-staff", "adv-1", {
        expectedRevision: 2,
        scopeKey: "company:co-1",
        openingTreatment: "included_in_opening",
        contributorKind: "unknown",
        amountYuan: "12000.00",
        receivedOn: "2026-12-05",
        evidenceReference: "新核对依据"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateDraft("u-staff", "adv-1", {
        expectedRevision: 2,
        scopeKey: "company:co-1",
        openingTreatment: "post_opening_add",
        contributorKind: "person",
        contributorName: "李四",
        amountYuan: "12000.00",
        receivedOn: "2026-12-05",
        evidenceReference: "新核对依据"
      })
    ).rejects.toThrow(BadRequestException);

    const updated = await service.updateDraft("u-staff", "adv-1", {
      expectedRevision: 2,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      contributorKind: "person",
      contributorName: "李四",
      projectId: "proj-1",
      amountYuan: "12500.50",
      receivedOn: "2026-12-06",
      evidenceReference: "更新后的银行回单",
      evidenceFileId: "file-old",
      note: "草稿已补充"
    });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(updateCalls[0]).toMatchObject({
      status: "draft",
      revision: 2,
      openingTreatment: "included_in_opening",
      contributorKind: "person",
      contributorNameSnapshot: "李四",
      amountYuan: "12500.5000",
      evidenceReference: "更新后的银行回单"
    });
    expect(updated.status).toBe("draft");
    expect(updated.revision).toBe(2);
    expect(updated.canEditDraft).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.advance.update_draft",
        businessId: "adv-1",
        metadata: expect.objectContaining({ revision: 2 })
      })
    );
  });

  it("enforces 403 for non-creator and 409 for non-draft on updateDraft", async () => {
    const { service: nonCreatorSvc } = makeAdvanceFixture({
      roles: ["finance_staff"],
      rowOverrides: { status: "draft" }
    });
    await expect(
      nonCreatorSvc.updateDraft("u-other", "adv-1", {
        scopeKey: "company:co-1",
        contributorKind: "person",
        contributorName: "李四",
        amountYuan: "1000.00",
        receivedOn: "2026-12-05",
        evidenceReference: "依据"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: wrongStateSvc } = makeAdvanceFixture({
      rowOverrides: { status: "pending_review" }
    });
    await expect(
      wrongStateSvc.updateDraft("u-staff", "adv-1", {
        scopeKey: "company:co-1",
        contributorKind: "person",
        contributorName: "李四",
        amountYuan: "1000.00",
        receivedOn: "2026-12-05",
        evidenceReference: "依据"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("allows creator to resubmit draft -> pending_review incrementing revision + 1 and queueing notification", async () => {
    const { service, tx, audit, reviewNotifications, updateCalls } = makeAdvanceFixture({
      rowOverrides: { status: "draft", revision: 2 }
    });

    const resubmitted = await service.resubmit("u-staff", "adv-1", {
      expectedRevision: 2,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      contributorKind: "person",
      contributorName: "张三",
      projectId: "proj-1",
      amountYuan: "15000.00",
      receivedOn: "2026-12-05",
      evidenceReference: "修正后的收据"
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
        action: "fund_account.advance.resubmit",
        metadata: expect.objectContaining({ revision: 3, previousStatus: "draft" })
      })
    );
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(tx, {
      reviewKind: "fund_advance_receipt",
      businessId: "adv-1",
      revision: 3,
      actorUserId: "u-staff"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("allows creator to cancel draft -> cancelled with default non-empty cancelReason when omitted", async () => {
    const { service, tx, audit, updateCalls } = makeAdvanceFixture({
      rowOverrides: { status: "draft", revision: 1 }
    });

    const cancelled = await service.cancel("u-staff", "adv-1", { expectedRevision: 1 });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(updateCalls[0]).toMatchObject({
      status: "cancelled",
      cancelledByUserId: "u-staff",
      cancelReason: "发起人放弃草稿"
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBe("发起人放弃草稿");
    expect(cancelled.canCancel).toBe(false);
    expect(cancelled.canEditDraft).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "fund_account.advance.cancel",
        metadata: expect.objectContaining({
          previousStatus: "draft",
          cancelReason: "发起人放弃草稿"
        })
      })
    );
  });

  it("rejects cancel by non-creator with 403 and cancel on pending_review/confirmed with 409", async () => {
    const { service: nonCreatorSvc } = makeAdvanceFixture({
      rowOverrides: { status: "draft" }
    });
    await expect(nonCreatorSvc.cancel("u-other", "adv-1", {})).rejects.toThrow(ForbiddenException);

    const { service: pendingSvc } = makeAdvanceFixture({
      rowOverrides: { status: "pending_review" }
    });
    await expect(pendingSvc.cancel("u-staff", "adv-1", {})).rejects.toThrow(ConflictException);
  });
});
