import {
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { CompanyPoolReceiptService } from "./company-pool-receipt.service";

const dec = (value: string) => new Prisma.Decimal(value);

function makePoolHarness(options?: {
  status?: string;
  revision?: number;
  openingTreatment?: "included_in_opening" | "post_opening_add";
  createdByUserId?: string;
}) {
  const companyAccount = {
    id: "acc-co-1",
    scopeKey: "company:co-1",
    kind: "company",
    companyEntityId: "co-1",
    company: { id: "co-1", name: "建工甲公司", isActive: true },
    publicCashCustody: null
  };
  const currentReg = {
    id: "reg-co-1",
    accountId: "acc-co-1",
    version: 1,
    kind: "opening",
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: dec("100000.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "src-init-1",
        registrationId: "reg-co-1",
        lineNo: 1,
        previousSourceBatchId: null,
        receivedTransferLineId: null,
        sourceStatus: "known",
        sourceName: "期初资金",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: dec("100000.0000")
      }
    ]
  };

  const state: Record<string, unknown> = {
    id: "cpr-w3-1",
    code: "TCRZ-20261212-001",
    status: options?.status ?? "pending_review",
    revision: options?.revision ?? 1,
    openingTreatment: options?.openingTreatment ?? "post_opening_add",
    anchorAsOfDate: "2026-12-10",
    accountId: "acc-co-1",
    scopeKey: "company:co-1",
    accountKind: "company",
    accountNameSnapshot: "建工甲公司",
    companyEntityId: "co-1",
    receiptCategory: "legacy_project_collection",
    sourceLabel: "2020年老公路项目尾款",
    payerName: "老甲方建设局",
    amountCents: 12500000n,
    receivedOn: "2026-12-12",
    evidenceReference: "回单号 POOL-W3-1",
    evidenceFileId: null,
    note: "初始备注",
    custodianUserId: null,
    registrationId: null,
    sourceBatchId: null,
    createdByUserId: options?.createdByUserId ?? "u-staff",
    createdAt: new Date("2026-12-12T02:00:00Z"),
    confirmedAt: options?.status === "confirmed" ? new Date("2026-12-12T03:00:00Z") : null,
    confirmedByUserId: options?.status === "confirmed" ? "u-fd" : null,
    reviewNote: options?.status === "confirmed" ? "已核对" : null,
    returnedAt: options?.status === "returned" ? new Date("2026-12-12T04:00:00Z") : null,
    returnedByUserId: options?.status === "returned" ? "u-fd" : null,
    returnReason: options?.status === "returned" ? "回单说明不完整" : null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversalReason: null,
    idempotencyKey: "idem-cpr-w3-1",
    payloadFingerprint: "c".repeat(64)
  };

  const actorRoles: Record<string, string[]> = {
    "u-staff": ["finance_staff"],
    "u-other": ["finance_staff"],
    "u-fd": ["finance_director"]
  };

  const rawQueries: string[] = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];

  const withRelations = () => ({
    ...state,
    account: companyAccount,
    evidenceFile: null,
    registration: null,
    createdBy: { id: state.createdByUserId as string, name: "出纳" },
    confirmedBy: state.confirmedByUserId ? { id: state.confirmedByUserId as string, name: "财务主管" } : null,
    returnedBy: state.returnedByUserId ? { id: state.returnedByUserId as string, name: "财务主管" } : null,
    cancelledBy: state.cancelledByUserId ? { id: state.cancelledByUserId as string, name: "出纳" } : null,
    reversedBy: null
  });

  const tx = {
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql);
      rawQueries.push(text);
      return [{ id: state.id }];
    }),
    $executeRaw: jest.fn(async () => 1),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
        (actorRoles[where.userId] ?? []).map((key) => ({
          positionId: `pos-${key}`,
          projectId: null,
          position: { key }
        }))
      )
    },
    position: {
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) =>
        [...new Set(Object.values(actorRoles).flat())]
          .map((key) => ({
            id: `pos-${key}`,
            key
          }))
          .filter((row) => !where?.id?.in || where.id.in.includes(row.id))
      )
    },
    registeredFundAccount: {
      findUnique: jest.fn(async () => companyAccount),
      findMany: jest.fn(async () => [{ ...companyAccount, registrations: [currentReg] }])
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn(async ({ where }: { where?: { kind?: string } }) =>
        where?.kind === "correction" ? null : currentReg
      ),
      findMany: jest.fn(async () => [{ id: "reg-co-1" }]),
      count: jest.fn(async () => 0)
    },
    fundAccountSourceBatch: {
      findMany: jest.fn(async () => [{ id: "src-init-1", previousSourceBatchId: null }])
    },
    registeredFundPaymentAllocation: { findMany: jest.fn(async () => []) },
    registeredFundTransferLine: { findMany: jest.fn(async () => []) },
    registeredPrincipalReturnSource: { findMany: jest.fn(async () => []) },
    registeredPaymentFunding: { findMany: jest.fn(async () => []) },
    companyPoolReceipt: {
      findUnique: jest.fn(async () => ({ ...state })),
      findUniqueOrThrow: jest.fn(async () => withRelations()),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updateCalls.push(data);
        Object.assign(state, data);
        return { ...state };
      })
    }
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditEvents.push(entry);
    })
  };
  const auth = { confirmPassword: jest.fn() };
  const reviewNotifications = {
    queuePendingReview: jest.fn(async () => true),
    queueReturned: jest.fn(async () => true),
    afterCommit: jest.fn(async () => undefined)
  };

  const service = new CompanyPoolReceiptService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return { service, state, rawQueries, updateCalls, auditEvents, reviewNotifications };
}

describe("CompanyPoolReceiptService Wave 3 withdraw & draft lifecycle (D3)", () => {
  it("allows original submitter to withdraw pending_review -> draft with FOR UPDATE lock and audit log", async () => {
    const h = makePoolHarness({ status: "pending_review", revision: 1 });

    const res = await h.service.withdraw("u-staff", "cpr-w3-1", {
      note: "来源说明需补充"
    });

    expect(res.status).toBe("draft");
    expect(res.statusLabel).toBe("草稿");
    expect(res.revision).toBe(1);
    expect(res.canWithdraw).toBe(false);
    expect(res.canEditDraft).toBe(true);
    expect(res.canResubmit).toBe(true);
    expect(res.canCancel).toBe(true);
    expect(h.rawQueries.some((q) => q.includes("FOR UPDATE"))).toBe(true);
    expect(h.updateCalls[0]).toEqual({ status: "draft" });
    expect(h.auditEvents[0]).toMatchObject({
      actorUserId: "u-staff",
      action: "fund_account.company_pool_receipt.withdraw",
      businessType: "company_pool_receipt",
      businessId: "cpr-w3-1",
      metadata: expect.objectContaining({ reason: "来源说明需补充" })
    });
  });

  it("rejects withdraw by non-creator (403) and on confirmed record (409)", async () => {
    const h1 = makePoolHarness({ status: "pending_review" });
    await expect(
      h1.service.withdraw("u-other", "cpr-w3-1", {})
    ).rejects.toThrow(ForbiddenException);

    const h2 = makePoolHarness({ status: "confirmed" });
    await expect(
      h2.service.withdraw("u-staff", "cpr-w3-1", {})
    ).rejects.toThrow(ConflictException);
  });

  it("supports draft edit (draft -> draft) with revision unchanged and audit log", async () => {
    const h = makePoolHarness({ status: "draft", revision: 1 });

    const updated = await h.service.updateDraft("u-staff", "cpr-w3-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "post_opening_add",
      receiptCategory: "company_pool_injection",
      sourceLabel: "公司统筹注入（修订）",
      payerName: "公司股东",
      amountYuan: "150000.00",
      receivedOn: "2026-12-12",
      evidenceReference: "回单号 POOL-W3-2",
      note: "草稿更新"
    });

    expect(updated.status).toBe("draft");
    expect(updated.revision).toBe(1);
    expect(updated.sourceLabel).toBe("公司统筹注入（修订）");
    expect(updated.amountCents).toBe("15000000");
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.company_pool_receipt.update_draft",
      businessId: "cpr-w3-1"
    });

    // Rejects non-creator (403) and non-draft (409)
    await expect(
      h.service.updateDraft("u-other", "cpr-w3-1", {
        scopeKey: "company:co-1",
        receiptCategory: "other_pool_receipt",
        sourceLabel: "越权修改",
        payerName: "他人",
        amountYuan: "100.00",
        receivedOn: "2026-12-12",
        evidenceReference: "回单"
      })
    ).rejects.toThrow(ForbiddenException);

    const hPending = makePoolHarness({ status: "pending_review" });
    await expect(
      hPending.service.updateDraft("u-staff", "cpr-w3-1", {
        scopeKey: "company:co-1",
        receiptCategory: "other_pool_receipt",
        sourceLabel: "非草稿",
        payerName: "老甲方",
        amountYuan: "100.00",
        receivedOn: "2026-12-12",
        evidenceReference: "回单"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("supports draft -> pending_review resubmit (revision + 1) and queues review notification", async () => {
    const h = makePoolHarness({ status: "draft", revision: 2 });

    const res = await h.service.resubmit("u-staff", "cpr-w3-1", {
      expectedRevision: 2,
      scopeKey: "company:co-1",
      openingTreatment: "post_opening_add",
      receiptCategory: "legacy_project_collection",
      sourceLabel: "2020年老公路项目尾款（终版）",
      payerName: "老甲方建设局",
      amountYuan: "130000.00",
      receivedOn: "2026-12-12",
      evidenceReference: "回单号 POOL-W3-3"
    });

    expect(res.status).toBe("pending_review");
    expect(res.revision).toBe(3);
    expect(res.canWithdraw).toBe(true);
    expect(res.canEditDraft).toBe(false);
    expect(h.updateCalls[0]).toMatchObject({
      status: "pending_review",
      revision: 3,
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null
    });
    expect(h.reviewNotifications.queuePendingReview).toHaveBeenCalledTimes(1);
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.company_pool_receipt.resubmit",
      metadata: expect.objectContaining({ revision: 3 })
    });
  });

  it("supports cancelling draft with optional reason defaulting to non-empty DB-safe text", async () => {
    const h = makePoolHarness({ status: "draft", revision: 1 });

    await expect(h.service.cancel("u-other", "cpr-w3-1", {})).rejects.toThrow(
      ForbiddenException
    );

    const cancelled = await h.service.cancel("u-staff", "cpr-w3-1", {
      expectedRevision: 1
    });

    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBe("发起人放弃草稿");
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.company_pool_receipt.cancel",
      metadata: expect.objectContaining({
        fromStatus: "draft",
        cancelReason: "发起人放弃草稿"
      })
    });

    const hConfirmed = makePoolHarness({ status: "confirmed" });
    await expect(hConfirmed.service.cancel("u-staff", "cpr-w3-1", {})).rejects.toThrow(
      ConflictException
    );
  });
});
