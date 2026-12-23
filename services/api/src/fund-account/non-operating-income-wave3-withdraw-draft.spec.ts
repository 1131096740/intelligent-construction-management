import {
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { NonOperatingIncomeService } from "./non-operating-income.service";

const dec = (value: string) => new Prisma.Decimal(value);

function makeNonOperatingHarness(options?: {
  status?: string;
  revision?: number;
  createdByUserId?: string;
}) {
  const project = { id: "proj-1", code: "JGXM-001", name: "一标段工程", isActive: true };
  const company = { id: "co-1", name: "建工甲公司", isActive: true };
  const companyAccount = {
    id: "acc-co-1",
    scopeKey: "company:co-1",
    kind: "company",
    companyEntityId: "co-1",
    company,
    publicCashCustody: null
  };
  const currentReg = {
    id: "reg-co-1",
    accountId: "acc-co-1",
    version: 1,
    kind: "opening",
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: dec("10000.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "batch-co-1",
        registrationId: "reg-co-1",
        lineNo: 1,
        previousSourceBatchId: null,
        sourceStatus: "known",
        sourceName: "期初基本户",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: dec("10000.0000")
      }
    ]
  };

  const state: Record<string, unknown> = {
    id: "noi-w3-1",
    code: "YYW-20261205-001",
    status: options?.status ?? "pending_review",
    revision: options?.revision ?? 1,
    openingTreatment: "included_in_opening",
    anchorAsOfDate: "2026-12-10",
    accountId: "acc-co-1",
    scopeKey: "company:co-1",
    accountKind: "company",
    accountNameSnapshot: "建工甲公司",
    companyEntityId: "co-1",
    projectId: "proj-1",
    projectNameSnapshot: "一标段工程",
    incomeCategory: "insurance_claim",
    payerName: "人保财险",
    amountCents: 250000n,
    receivedOn: "2026-12-05",
    evidenceReference: "理赔单#W3-1",
    evidenceFileId: null,
    note: "初始备注",
    custodianUserId: null,
    registrationId: null,
    sourceBatchId: null,
    createdByUserId: options?.createdByUserId ?? "u-fs",
    createdAt: new Date("2026-12-10T02:00:00Z"),
    confirmedAt: options?.status === "confirmed" ? new Date("2026-12-10T03:00:00Z") : null,
    confirmedByUserId: options?.status === "confirmed" ? "u-fd" : null,
    reviewNote: options?.status === "confirmed" ? "已核对" : null,
    returnedAt: options?.status === "returned" ? new Date("2026-12-10T04:00:00Z") : null,
    returnedByUserId: options?.status === "returned" ? "u-fd" : null,
    returnReason: options?.status === "returned" ? "补齐单据编号" : null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversalReason: null,
    idempotencyKey: "idem-noi-w3-1",
    payloadFingerprint: "b".repeat(64)
  };

  const actorRoles: Record<string, string[]> = {
    "u-fs": ["finance_staff"],
    "u-other": ["finance_staff"],
    "u-fd": ["finance_director"]
  };

  const rawQueries: string[] = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];

  const withRelations = () => ({
    ...state,
    account: companyAccount,
    project,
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
    $executeRaw: jest.fn(async () => 0),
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
    project: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === project.id ? project : null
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
      findMany: jest.fn(async () => [{ id: "batch-co-1", previousSourceBatchId: null }])
    },
    registeredFundPaymentAllocation: { findMany: jest.fn(async () => []) },
    registeredFundTransferLine: { findMany: jest.fn(async () => []) },
    registeredPrincipalReturnSource: { findMany: jest.fn(async () => []) },
    registeredPaymentFunding: { findMany: jest.fn(async () => []) },
    projectLedgerWatermark: { upsert: jest.fn(async () => ({})) },
    nonOperatingIncomeRegistration: {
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

  const service = new NonOperatingIncomeService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return { service, state, rawQueries, updateCalls, auditEvents, reviewNotifications };
}

describe("NonOperatingIncomeService Wave 3 withdraw & draft lifecycle (D2)", () => {
  it("allows original submitter to withdraw pending_review -> draft with FOR UPDATE lock and audit log", async () => {
    const h = makeNonOperatingHarness({ status: "pending_review", revision: 1 });

    const res = await h.service.withdraw("u-fs", "noi-w3-1", {
      reason: "付款方名称需修改"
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
      actorUserId: "u-fs",
      action: "fund_account.non_operating_income.withdraw",
      businessType: "non_operating_income",
      businessId: "noi-w3-1",
      metadata: expect.objectContaining({ reason: "付款方名称需修改" })
    });
  });

  it("rejects withdraw by non-creator with 403 and confirmed record with 409", async () => {
    const h1 = makeNonOperatingHarness({ status: "pending_review" });
    await expect(
      h1.service.withdraw("u-other", "noi-w3-1", {})
    ).rejects.toThrow(ForbiddenException);

    const h2 = makeNonOperatingHarness({ status: "confirmed" });
    await expect(
      h2.service.withdraw("u-fs", "noi-w3-1", {})
    ).rejects.toThrow(ConflictException);
  });

  it("supports draft edit (draft -> draft) with revision unchanged and audit log", async () => {
    const h = makeNonOperatingHarness({ status: "draft", revision: 1 });

    const updated = await h.service.updateDraft("u-fs", "noi-w3-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      projectId: "proj-1",
      incomeCategory: "scrap_sale",
      payerName: "废钢回收公司",
      amountYuan: "3200.50",
      receivedOn: "2026-12-06",
      evidenceReference: "过磅单#2026-12",
      note: "已修改草稿"
    });

    expect(updated.status).toBe("draft");
    expect(updated.revision).toBe(1);
    expect(updated.payerName).toBe("废钢回收公司");
    expect(updated.amountCents).toBe("320050");
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.non_operating_income.update_draft",
      businessId: "noi-w3-1"
    });

    // Rejects non-creator (403) and non-draft (409)
    await expect(
      h.service.updateDraft("u-other", "noi-w3-1", {
        scopeKey: "company:co-1",
        incomeCategory: "scrap_sale",
        payerName: "他人",
        amountYuan: "100.00",
        receivedOn: "2026-12-06",
        evidenceReference: "过磅单"
      })
    ).rejects.toThrow(ForbiddenException);

    const hPending = makeNonOperatingHarness({ status: "pending_review" });
    await expect(
      hPending.service.updateDraft("u-fs", "noi-w3-1", {
        scopeKey: "company:co-1",
        incomeCategory: "scrap_sale",
        payerName: "废钢回收公司",
        amountYuan: "100.00",
        receivedOn: "2026-12-06",
        evidenceReference: "过磅单"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("supports draft -> pending_review resubmit (revision + 1) and review notification", async () => {
    const h = makeNonOperatingHarness({ status: "draft", revision: 2 });

    const res = await h.service.resubmit("u-fs", "noi-w3-1", {
      expectedRevision: 2,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      projectId: "proj-1",
      incomeCategory: "insurance_claim",
      payerName: "人保财险（修订）",
      amountYuan: "2800.00",
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#W3-2"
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
      action: "fund_account.non_operating_income.resubmit",
      metadata: expect.objectContaining({ revision: 3 })
    });
  });

  it("supports cancelling draft with default non-empty cancelReason and rejects non-creator/confirmed", async () => {
    const h = makeNonOperatingHarness({ status: "draft", revision: 1 });

    await expect(h.service.cancel("u-other", "noi-w3-1", {})).rejects.toThrow(
      ForbiddenException
    );

    const cancelled = await h.service.cancel("u-fs", "noi-w3-1", {
      expectedRevision: 1
    });

    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBe("发起人放弃草稿");
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.non_operating_income.cancel",
      metadata: expect.objectContaining({
        fromStatus: "draft",
        cancelReason: "发起人放弃草稿"
      })
    });

    const hConfirmed = makeNonOperatingHarness({ status: "confirmed" });
    await expect(hConfirmed.service.cancel("u-fs", "noi-w3-1", {})).rejects.toThrow(
      ConflictException
    );
  });
});
