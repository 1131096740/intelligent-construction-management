import { ConflictException, ForbiddenException } from "@nestjs/common";
import { CompanyHistoryExpenseService } from "./company-history-expense.service";

function makeFixture(overrides: {
  createdByUserId?: string;
  confirmedAt?: Date | null;
  confirmedRevision?: number | null;
  activatedAt?: Date | null;
  rowReviewStatus?: string;
  latestAuditAction?: "company_history_expense.withdraw" | "company_history_expense.resubmit" | "company_history_expense.abandon" | null;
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
    confirmationKey: null,
    confirmedAt: overrides.confirmedAt ?? null,
    confirmedByUserId: overrides.confirmedAt ? "finance-dir-1" : null,
    activatedAt: overrides.activatedAt ?? null,
    createdByUserId: overrides.createdByUserId ?? "creator-1",
    createdAt: new Date("2026-12-20T08:00:00.000Z"),
    rows: [
      {
        id: "row-1",
        batchId: "batch-1",
        rowNo: 1,
        businessRef: "REF-001",
        occurredAt: new Date("2026-08-01T00:00:00.000Z"),
        amountCents: 100_000n,
        paidCents: 100_000n,
        paymentStatus: "paid",
        costCategoryCode: "project_daily_expense",
        valuesSnapshot: {
          businessRef: "REF-001",
          occurredAt: "2026-08-01",
          purpose: "办公采购",
          costCategoryCode: "project_daily_expense",
          amountYuan: "1000.00",
          paymentStatus: "paid",
          paidAmountYuan: "1000.00",
          costBearingCompanyName: "测试公司",
          payeeName: "供应商A",
          sourceDescription: "原始票据"
        },
        issues: [],
        duplicateStatus: "none",
        duplicateNote: null,
        reviewStatus: overrides.rowReviewStatus ?? "pending",
        reviewConclusion: null,
        revision: 1,
        correctedRowId: null
      }
    ]
  };

  let auditLogs: Array<{ businessId: string; action: string; metadata: unknown }> =
    overrides.latestAuditAction
      ? [{ businessId: "batch-1", action: overrides.latestAuditAction, metadata: { reason: "修改明细" } }]
      : [];

  const queryRaw = jest.fn().mockResolvedValue([{ id: "batch-1" }]);
  const batchUpdate = jest.fn().mockImplementation(async () => {
    batch.revision += 1;
    return batch;
  });
  const rowUpdate = jest.fn().mockImplementation(async ({ data }) => {
    Object.assign(batch.rows[0]!, data, { revision: batch.rows[0]!.revision + 1 });
    return batch.rows[0]!;
  });
  const auditRecord = jest.fn().mockImplementation(async (_tx, entry: { action: string; businessId: string; metadata: unknown }) => {
    if (
      entry.action === "company_history_expense.withdraw" ||
      entry.action === "company_history_expense.resubmit" ||
      entry.action === "company_history_expense.abandon"
    ) {
      auditLogs = [{ businessId: entry.businessId, action: entry.action, metadata: entry.metadata }, ...auditLogs];
    }
  });

  const tx = {
    $queryRaw: queryRaw,
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue(company)
    },
    companyHistoryExpenseBatch: {
      findFirst: jest.fn().mockImplementation(async () => ({ ...batch, rows: [...batch.rows] })),
      update: batchUpdate
    },
    companyHistoryExpenseRow: {
      update: rowUpdate
    },
    companyHistoryExpenseFact: {
      findMany: jest.fn().mockResolvedValue([])
    },
    auditLog: {
      findMany: jest.fn().mockImplementation(async () => auditLogs)
    }
  };

  const prisma = {
    $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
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

  return { service, tx, queryRaw, batchUpdate, rowUpdate, auditRecord };
}

describe("CompanyHistoryExpenseService withdraw -> edit/resubmit & abandon", () => {
  it("withdraws pending batch to draft, edits draft row, and resubmits back to under_review", async () => {
    const { service, queryRaw, auditRecord } = makeFixture();

    const withdrawn = await service.withdraw("company-1", "batch-1", "creator-1", {
      expectedRevision: 1,
      reason: "金额有误"
    });
    expect(queryRaw).toHaveBeenCalled();
    expect(withdrawn.status).toBe("draft");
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
    expect(resubmitted.canWithdraw).toBe(true);
  });

  it("blocks finance director verifyRow with 409 Conflict when batch is withdrawn to draft", async () => {
    const { service } = makeFixture({
      latestAuditAction: "company_history_expense.withdraw",
      roles: ["finance_director"]
    });
    await expect(
      service.verifyRow("company-1", "batch-1", "row-1", "finance-dir-1", {
        expectedRevision: 1,
        reviewOutcome: "verified"
      })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("rejects non-creator withdrawal with 403 Forbidden", async () => {
    const { service } = makeFixture({ createdByUserId: "creator-1" });
    await expect(service.withdraw("company-1", "batch-1", "other-staff")).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects withdrawal with 409 Conflict once finance director verified a row or confirmed batch", async () => {
    const { service: s1 } = makeFixture({ rowReviewStatus: "verified" });
    await expect(s1.withdraw("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);

    const { service: s2 } = makeFixture({ confirmedAt: new Date(), confirmedRevision: 1 });
    await expect(s2.withdraw("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(ConflictException);
  });

  it("allows creator to abandon withdrawn draft batch", async () => {
    const { service } = makeFixture({ latestAuditAction: "company_history_expense.withdraw" });
    const abandoned = await service.abandon("company-1", "batch-1", "creator-1", { reason: "作废重录" });
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.canVerify).toBe(false);
    expect(abandoned.canResubmit).toBe(false);
  });

  it("breaks same-millisecond AuditLog ties deterministically by previousRevision descending and action priority", async () => {
    const sameMs = new Date("2026-12-23T10:00:00.123Z");

    // Out-of-order DB return: withdraw (prevRev=1) appears BEFORE resubmit (prevRev=2) at identical createdAt
    const resubmittedFixture = makeFixture({ roles: ["finance_director"] });
    resubmittedFixture.tx.auditLog.findMany.mockResolvedValue([
      { businessId: "batch-1", action: "company_history_expense.withdraw", createdAt: sameMs, metadata: { previousRevision: 1, reason: "先撤回" } },
      { businessId: "batch-1", action: "company_history_expense.resubmit", createdAt: sameMs, metadata: { previousRevision: 2 } }
    ]);
    const verified = await resubmittedFixture.service.verifyRow("company-1", "batch-1", "row-1", "finance-dir-1", {
      expectedRevision: 1,
      reviewOutcome: "verified"
    });
    expect(verified.status).toBe("under_review");

    // Out-of-order DB return: withdraw (prevRev=1) appears BEFORE abandon (prevRev=2) at identical createdAt
    const abandonedFixture = makeFixture({ roles: ["finance_staff"] });
    abandonedFixture.tx.auditLog.findMany.mockResolvedValue([
      { businessId: "batch-1", action: "company_history_expense.withdraw", createdAt: sameMs, metadata: { previousRevision: 1, reason: "先撤回" } },
      { businessId: "batch-1", action: "company_history_expense.abandon", createdAt: sameMs, metadata: { previousRevision: 2, reason: "后放弃" } }
    ]);
    await expect(abandonedFixture.service.resubmit("company-1", "batch-1", "creator-1")).rejects.toBeInstanceOf(
      ConflictException
    );
  });
});
