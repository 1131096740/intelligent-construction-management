import { ConflictException, ForbiddenException } from "@nestjs/common";
import {
  assertCompanyHistoryExpenseBatchTransition,
  CompanyHistoryExpenseService,
  type CompanyHistoryExpenseBatchStatus
} from "./company-history-expense.service";

interface RowFixture {
  id: string;
  batchId: string;
  rowNo: number;
  businessRef: string;
  occurredAt: Date;
  amountCents: bigint;
  paidCents: bigint | null;
  paymentStatus: string;
  costCategoryCode: string;
  valuesSnapshot: Record<string, unknown>;
  issues: unknown[];
  duplicateStatus: string;
  duplicateNote: string | null;
  reviewStatus: string;
  reviewConclusion: string | null;
  revision: number;
  correctedRowId: string | null;
}

function makeRow(overrides: Partial<RowFixture> = {}): RowFixture {
  const rowNo = overrides.rowNo ?? 1;
  const businessRef = overrides.businessRef ?? `REF-00${rowNo}`;
  const amountCents = overrides.amountCents ?? 100_000n;
  const paidCents = overrides.paidCents !== undefined ? overrides.paidCents : amountCents;
  const amountYuan = (Number(amountCents) / 100).toFixed(2);
  const paidAmountYuan = paidCents === null ? undefined : (Number(paidCents) / 100).toFixed(2);
  return {
    id: overrides.id ?? `row-${rowNo}`,
    batchId: overrides.batchId ?? "batch-1",
    rowNo,
    businessRef,
    occurredAt: overrides.occurredAt ?? new Date("2026-08-01T00:00:00.000Z"),
    amountCents,
    paidCents,
    paymentStatus: overrides.paymentStatus ?? "paid",
    costCategoryCode: overrides.costCategoryCode ?? "project_daily_expense",
    valuesSnapshot: overrides.valuesSnapshot ?? {
      businessRef,
      occurredAt: "2026-08-01",
      purpose: "办公采购",
      costCategoryCode: "project_daily_expense",
      amountYuan,
      paymentStatus: overrides.paymentStatus ?? "paid",
      ...(paidAmountYuan !== undefined ? { paidAmountYuan } : {}),
      costBearingCompanyName: "测试公司",
      payeeName: "供应商A",
      sourceDescription: "原始票据"
    },
    issues: overrides.issues ?? [],
    duplicateStatus: overrides.duplicateStatus ?? "none",
    duplicateNote: overrides.duplicateNote ?? null,
    reviewStatus: overrides.reviewStatus ?? "pending",
    reviewConclusion: overrides.reviewConclusion ?? null,
    revision: overrides.revision ?? 1,
    correctedRowId: overrides.correctedRowId ?? null
  };
}

function makeFixture(overrides: {
  createdByUserId?: string;
  status?: CompanyHistoryExpenseBatchStatus;
  withdrawnAt?: Date | null;
  withdrawnByUserId?: string | null;
  withdrawReason?: string | null;
  abandonedAt?: Date | null;
  abandonedByUserId?: string | null;
  abandonReason?: string | null;
  confirmedAt?: Date | null;
  confirmedRevision?: number | null;
  activatedAt?: Date | null;
  rowReviewStatus?: string;
  rows?: RowFixture[];
  roles?: string[];
} = {}) {
  const company = {
    id: "company-1",
    name: "测试公司",
    isActive: true,
    currentVersionNo: 1,
    unifiedSocialCreditCode: "91310000123456789X"
  };
  const batch = {
    id: "batch-1",
    companyEntityId: "company-1",
    batchNo: "GSFY-001",
    importFingerprint: "f".repeat(64),
    revision: 1,
    confirmedRevision: overrides.confirmedRevision ?? null,
    confirmationKey: null as string | null,
    confirmedAt: overrides.confirmedAt ?? null,
    confirmedByUserId: overrides.confirmedAt ? "finance-dir-1" : null,
    activatedAt: overrides.activatedAt ?? null,
    status: overrides.status ?? "under_review",
    withdrawnAt: overrides.withdrawnAt ?? null,
    withdrawnByUserId: overrides.withdrawnByUserId ?? null,
    withdrawReason: overrides.withdrawReason ?? null,
    abandonedAt: overrides.abandonedAt ?? null,
    abandonedByUserId: overrides.abandonedByUserId ?? null,
    abandonReason: overrides.abandonReason ?? null,
    createdByUserId: overrides.createdByUserId ?? "creator-1",
    createdAt: new Date("2026-12-20T08:00:00.000Z"),
    rows: overrides.rows ?? [makeRow({ reviewStatus: overrides.rowReviewStatus ?? "pending" })]
  };

  const queryRaw = jest.fn().mockResolvedValue([{ id: "batch-1" }]);
  const batchCreate = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(batch, {
      id: data.id,
      batchNo: data.batchNo,
      importFingerprint: data.importFingerprint,
      status: data.status ?? "under_review",
      createdByUserId: data.createdByUserId
    });
    return batch;
  });
  const batchUpdate = jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    for (const [key, value] of Object.entries(data)) {
      if (key === "revision" && value && typeof value === "object" && "increment" in value) {
        batch.revision += Number((value as { increment: number }).increment);
      } else {
        (batch as Record<string, unknown>)[key] = value;
      }
    }
    return batch;
  });
  const rowUpdate = jest.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const target = batch.rows.find(row => row.id === where.id)!;
    for (const [key, value] of Object.entries(data)) {
      if (key === "revision" && value && typeof value === "object" && "increment" in value) {
        target.revision += Number((value as { increment: number }).increment);
      } else {
        (target as unknown as Record<string, unknown>)[key] = value;
      }
    }
    return target;
  });
  const rowUpdateMany = jest.fn().mockImplementation(
    async ({ where, data }: { where: { id: { in: string[] } }; data: { reviewStatus: string } }) => {
      for (const row of batch.rows) {
        if (where.id.in.includes(row.id)) {
          row.reviewStatus = data.reviewStatus;
        }
      }
      return { count: where.id.in.length };
    }
  );
  const factCreate = jest.fn().mockResolvedValue({ id: "fact-1" });
  const auditRecord = jest.fn().mockResolvedValue(undefined);
  const auditFindMany = jest.fn().mockResolvedValue([]);

  const tx = {
    $queryRaw: queryRaw,
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue(company)
    },
    companyHistoryExpenseBatch: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockImplementation(async () => ({ ...batch, rows: batch.rows.map(r => ({ ...r })) })),
      findMany: jest.fn().mockImplementation(async () => [{ ...batch, rows: batch.rows.map(r => ({ ...r })) }]),
      create: batchCreate,
      update: batchUpdate
    },
    companyHistoryExpenseRow: {
      findMany: jest.fn().mockResolvedValue([]),
      update: rowUpdate,
      updateMany: rowUpdateMany
    },
    companyHistoryExpenseFact: {
      findMany: jest.fn().mockResolvedValue([]),
      create: factCreate
    },
    auditLog: {
      findMany: auditFindMany
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
    companyEntity: tx.companyEntity,
    companyHistoryExpenseBatch: tx.companyHistoryExpenseBatch,
    auditLog: tx.auditLog
  };
  const roles = {
    resolveActiveRoleScopes: jest.fn().mockResolvedValue(overrides.roles ?? ["finance_staff"]),
    resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(overrides.roles ?? ["finance_staff"])
  };
  const companyAccess = {
    assertCanRead: jest.fn().mockResolvedValue(undefined)
  };

  const service = new CompanyHistoryExpenseService(
    prisma as never,
    roles as never,
    companyAccess as never,
    { record: auditRecord } as never
  );

  return {
    service,
    batch,
    tx,
    queryRaw,
    batchCreate,
    batchUpdate,
    rowUpdate,
    rowUpdateMany,
    factCreate,
    auditRecord,
    auditFindMany
  };
}

describe("CompanyHistoryExpenseService explicit status machine", () => {
  it("persists explicit status on createBatch -> under_review without reading AuditLog", async () => {
    const { service, batchCreate, auditFindMany } = makeFixture();
    const created = await service.createBatch("company-1", "creator-1", {
      rows: [
        {
          values: {
            businessRef: "REF-NEW-1",
            occurredAt: "2026-08-01",
            purpose: "办公采购",
            costCategoryCode: "project_daily_expense",
            amountYuan: "1000.00",
            paymentStatus: "paid",
            paidAmountYuan: "1000.00",
            costBearingCompanyName: "测试公司",
            payeeName: "供应商A",
            sourceDescription: "原始票据"
          }
        }
      ]
    });

    expect(batchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "under_review" })
      })
    );
    expect(created.status).toBe("under_review");
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("withdraws pending batch to draft, edits draft row, and resubmits back to under_review while persisting explicit status columns", async () => {
    const { service, batch, queryRaw, batchUpdate, auditRecord, auditFindMany } = makeFixture();

    const withdrawn = await service.withdraw("company-1", "batch-1", "creator-1", {
      expectedRevision: 1,
      reason: "金额有误"
    });
    expect(queryRaw).toHaveBeenCalled();
    expect(batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "batch-1" },
        data: expect.objectContaining({
          status: "draft",
          withdrawnAt: expect.any(Date),
          withdrawnByUserId: "creator-1",
          withdrawReason: "金额有误"
        })
      })
    );
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.withdrawReason).toBe("金额有误");
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canAbandon).toBe(true);
    expect(withdrawn.canVerify).toBe(false);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "company_history_expense.withdraw",
        businessId: "batch-1"
      })
    );

    const edited = await service.updateDraftRow("company-1", "batch-1", "row-1", "creator-1", {
      expectedRevision: 1,
      values: { amountYuan: "1200.00", paidAmountYuan: "1200.00" }
    });
    expect(edited.status).toBe("draft");

    const resubmitted = await service.resubmit("company-1", "batch-1", "creator-1");
    expect(resubmitted.status).toBe("under_review");
    expect(resubmitted.withdrawReason).toBeNull();
    expect(resubmitted.canWithdraw).toBe(true);
    expect(batch.status).toBe("under_review");
    expect(batch.withdrawReason).toBeNull();
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("preserves exact draft/abandoned status even when AuditLog is completely empty", async () => {
    const draftFixture = makeFixture({
      status: "draft",
      withdrawnAt: new Date("2026-12-21T08:00:00.000Z"),
      withdrawnByUserId: "creator-1",
      withdrawReason: "修改金额",
      roles: ["finance_staff"]
    });
    const detail = await draftFixture.service.detail("company-1", "batch-1", "creator-1");
    expect(detail.status).toBe("draft");
    expect(detail.withdrawReason).toBe("修改金额");
    expect(draftFixture.auditFindMany).not.toHaveBeenCalled();

    // Non-creator cannot see draft in list() or detail(), without reading AuditLog
    const otherRoleFixture = makeFixture({
      status: "draft",
      withdrawnAt: new Date("2026-12-21T08:00:00.000Z"),
      withdrawnByUserId: "creator-1",
      withdrawReason: "修改金额",
      roles: ["finance_director"]
    });
    expect(await otherRoleFixture.service.list("company-1", "finance-dir-1")).toEqual([]);
    await expect(
      otherRoleFixture.service.detail("company-1", "batch-1", "finance-dir-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(otherRoleFixture.auditFindMany).not.toHaveBeenCalled();

    const abandonedFixture = makeFixture({
      status: "abandoned",
      abandonedAt: new Date("2026-12-22T08:00:00.000Z"),
      abandonedByUserId: "creator-1",
      abandonReason: "作废重录",
      roles: ["finance_director"]
    });
    const abandonedDetail = await abandonedFixture.service.detail("company-1", "batch-1", "finance-dir-1");
    expect(abandonedDetail.status).toBe("abandoned");
    expect(abandonedDetail.canVerify).toBe(false);
    expect(abandonedFixture.auditFindMany).not.toHaveBeenCalled();
  });

  it("blocks finance director verifyRow, confirm, and activate with 409 Conflict when batch is draft or abandoned", async () => {
    for (const status of ["draft", "abandoned"] as const) {
      const { service, auditFindMany } = makeFixture({
        status,
        roles: ["finance_director"]
      });
      await expect(
        service.verifyRow("company-1", "batch-1", "row-1", "finance-dir-1", {
          expectedRevision: 1,
          reviewOutcome: "verified"
        })
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.confirm("company-1", "batch-1", "finance-dir-1", {
          expectedRevision: 1,
          idempotencyKey: "11111111-1111-4111-8111-111111111111"
        })
      ).rejects.toBeInstanceOf(ConflictException);

      await expect(
        service.activate("company-1", "batch-1", "finance-dir-1", {
          expectedRevision: 1
        })
      ).rejects.toBeInstanceOf(ConflictException);

      expect(auditFindMany).not.toHaveBeenCalled();
    }
  });

  it("rejects non-creator withdrawal with 403 Forbidden", async () => {
    const { service } = makeFixture({ createdByUserId: "creator-1" });
    await expect(service.withdraw("company-1", "batch-1", "other-staff")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects duplicate withdrawal, abandoned withdrawal, or withdrawal after review/confirm with 409 Conflict", async () => {
    const { service: sDraft } = makeFixture({ status: "draft" });
    await expect(sDraft.withdraw("company-1", "batch-1", "creator-1")).rejects.toThrow(
      "该批次已在草稿状态，请勿重复撤回"
    );

    const { service: sAbandoned } = makeFixture({ status: "abandoned" });
    await expect(sAbandoned.withdraw("company-1", "batch-1", "creator-1")).rejects.toThrow(
      "该批次已放弃，不可撤回"
    );

    const { service: sVerified } = makeFixture({ rowReviewStatus: "verified" });
    await expect(sVerified.withdraw("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);

    const { service: sConfirmed } = makeFixture({ confirmedAt: new Date(), confirmedRevision: 1 });
    await expect(sConfirmed.withdraw("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);
  });

  it("allows creator to abandon withdrawn draft batch and rejects invalid abandon/resubmit transitions", async () => {
    const { service, batchUpdate, auditFindMany } = makeFixture({
      status: "draft",
      withdrawnAt: new Date("2026-12-21T08:00:00.000Z"),
      withdrawnByUserId: "creator-1",
      withdrawReason: "先撤回"
    });
    const abandoned = await service.abandon("company-1", "batch-1", "creator-1", { reason: "作废重录" });
    expect(batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "batch-1" },
        data: expect.objectContaining({
          status: "abandoned",
          abandonedAt: expect.any(Date),
          abandonedByUserId: "creator-1",
          abandonReason: "作废重录",
          withdrawReason: null
        })
      })
    );
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.withdrawReason).toBeNull();
    expect(abandoned.canVerify).toBe(false);
    expect(abandoned.canResubmit).toBe(false);
    expect(abandoned.canAbandon).toBe(false);

    // Terminal abandoned batch rejects duplicate abandon, resubmit, and draft row edits
    await expect(service.abandon("company-1", "batch-1", "creator-1")).rejects.toThrow(
      "该批次已放弃，请勿重复操作"
    );
    await expect(service.resubmit("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.updateDraftRow("company-1", "batch-1", "row-1", "creator-1", {
        expectedRevision: 1,
        values: { amountYuan: "900.00", paidAmountYuan: "900.00" }
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // Direct abandon from under_review without withdrawing first is rejected
    const { service: sUnderReview } = makeFixture({ status: "under_review" });
    await expect(sUnderReview.abandon("company-1", "batch-1", "creator-1")).rejects.toThrow(
      "请先将待复核批次撤回至草稿后再放弃"
    );
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("persists partially_activated and activated on activate() and syncs status on verifyRow() for already-activated batches", async () => {
    const row1 = makeRow({ id: "row-1", rowNo: 1, businessRef: "REF-001", reviewStatus: "verified" });
    const row2 = makeRow({ id: "row-2", rowNo: 2, businessRef: "REF-002", reviewStatus: "pending" });
    const { service, batch, batchUpdate, auditFindMany } = makeFixture({
      status: "under_review",
      confirmedAt: new Date("2026-12-20T09:00:00.000Z"),
      confirmedRevision: 1,
      rows: [row1, row2],
      roles: ["finance_director"]
    });

    // Activate row 1 while row 2 is still pending -> partially_activated
    const partial = await service.activate("company-1", "batch-1", "finance-dir-1", {
      expectedRevision: 1
    });
    expect(partial.status).toBe("partially_activated");
    expect(batch.status).toBe("partially_activated");
    expect(batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "partially_activated" })
      })
    );

    // Mark remaining pending row 2 as not_occurred (0 yuan) -> syncs status to activated
    const completed = await service.verifyRow("company-1", "batch-1", "row-2", "finance-dir-1", {
      expectedRevision: 1,
      reviewOutcome: "not_occurred",
      note: "经核实未实际发生",
      values: { amountYuan: "0.00", paidAmountYuan: "0.00" }
    });
    expect(completed.status).toBe("activated");
    expect(batch.status).toBe("activated");

    // Re-open row 2 as verified on an already-activated batch -> syncs status back to partially_activated
    const reopened = await service.verifyRow("company-1", "batch-1", "row-2", "finance-dir-1", {
      expectedRevision: 2,
      reviewOutcome: "verified",
      note: "补充找到原票据",
      values: { amountYuan: "500.00", paidAmountYuan: "500.00" }
    });
    expect(reopened.status).toBe("partially_activated");
    expect(batch.status).toBe("partially_activated");

    // Confirm and activate row 2 -> status transitions cleanly to activated
    await service.confirm("company-1", "batch-1", "finance-dir-1", {
      expectedRevision: batch.revision,
      idempotencyKey: "22222222-2222-4222-8222-222222222222"
    });
    const finalActivated = await service.activate("company-1", "batch-1", "finance-dir-1", {
      expectedRevision: batch.revision
    });
    expect(finalActivated.status).toBe("activated");
    expect(batch.status).toBe("activated");
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("enforces explicit transition table via assertCompanyHistoryExpenseBatchTransition", () => {
    expect(() => assertCompanyHistoryExpenseBatchTransition("draft", "under_review")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("draft", "abandoned")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("under_review", "draft")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("under_review", "partially_activated")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("under_review", "activated")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("partially_activated", "activated")).not.toThrow();
    expect(() => assertCompanyHistoryExpenseBatchTransition("activated", "partially_activated")).not.toThrow();

    // Disallowed transitions
    expect(() => assertCompanyHistoryExpenseBatchTransition("draft", "activated")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("draft", "partially_activated")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("under_review", "abandoned")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("partially_activated", "draft")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("activated", "draft")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("activated", "abandoned")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("abandoned", "draft")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("abandoned", "under_review")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("abandoned", "activated")).toThrow(ConflictException);
    expect(() => assertCompanyHistoryExpenseBatchTransition("unknown_status", "under_review")).toThrow(ConflictException);
  });
});
