import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { BankFeeService } from "./bank-fee.service";

const D = (v: string) => new Prisma.Decimal(v);

function makeRoleLookup(roleMap: Record<string, string[]>) {
  return {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
        (roleMap[where.userId] ?? []).map((key, idx) => ({
          positionId: `pos-${idx}-${key}`
        }))
      )
    },
    position: {
      findMany: jest.fn(async () => {
        const all = [...new Set(Object.values(roleMap).flat())];
        return all.flatMap((key) =>
          [0, 1, 2].map((idx) => ({ id: `pos-${idx}-${key}`, key }))
        );
      })
    }
  };
}

function makeBankFeeHarness(options?: {
  status?: string;
  revision?: number;
  entryMode?: "standalone" | "attached_to_payment";
  openingTreatment?: "included_in_opening" | "post_opening_deduct";
  createdByUserId?: string;
  occurredOn?: string;
  amountCents?: bigint;
}) {
  const state = {
    id: "fee-w3-1",
    code: "SXF20261214-001",
    status: options?.status ?? "pending_review",
    revision: options?.revision ?? 1,
    entryMode: options?.entryMode ?? "standalone",
    feeCategory: "account_management_fee",
    accountId: "acc-comp-a",
    scopeKey: "company:comp-a",
    companyEntityId: "comp-a",
    accountNameSnapshot: "建工甲公司",
    openingTreatment: options?.openingTreatment ?? "included_in_opening",
    anchorAsOfDate: "2026-12-10",
    amountCents: options?.amountCents ?? 2500n,
    occurredOn: options?.occurredOn ?? "2026-12-05",
    sourceBusinessType:
      options?.entryMode === "attached_to_payment" ? "operational_payment" : null,
    sourceBusinessId:
      options?.entryMode === "attached_to_payment" ? "op-1" : null,
    sourceBusinessCodeSnapshot:
      options?.entryMode === "attached_to_payment" ? "OP-001" : null,
    evidenceReference: "12月基本户管理费回单",
    evidenceFileId: null as string | null,
    note: "初始备注" as string | null,
    registrationId: null as string | null,
    reversalRegistrationId: null as string | null,
    createdByUserId: options?.createdByUserId ?? "user-cashier",
    confirmedAt: options?.status === "confirmed" ? new Date("2026-12-14T08:00:00Z") : null,
    confirmedByUserId: options?.status === "confirmed" ? "user-fd" : null,
    reviewNote: options?.status === "confirmed" ? "已复核" : null,
    returnedAt: options?.status === "returned" ? new Date("2026-12-14T09:00:00Z") : null,
    returnedByUserId: options?.status === "returned" ? "user-fd" : null,
    returnReason: options?.status === "returned" ? "需补全回单号" : null,
    cancelledAt: null as Date | null,
    cancelledByUserId: null as string | null,
    cancelReason: null as string | null,
    reversedAt: null as Date | null,
    reversedByUserId: null as string | null,
    reversalReason: null as string | null,
    idempotencyKey: "idem-w3-1",
    reversalIdempotencyKey: null as string | null,
    payloadFingerprint: "a".repeat(64),
    createdAt: new Date("2026-12-14T08:00:00Z"),
    updatedAt: new Date("2026-12-14T08:00:00Z")
  };

  let allocations: Array<{
    id: string;
    bankFeeId: string;
    sourceBatchId: string;
    amountYuan: Prisma.Decimal;
  }> = [
    {
      id: "alloc-old-1",
      bankFeeId: state.id,
      sourceBatchId: "batch-daily",
      amountYuan: D("25.0000")
    }
  ];

  const batchCatalog = new Map([
    [
      "batch-daily",
      {
        id: "batch-daily",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "公司日常",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: D("5000.0000")
      }
    ],
    [
      "batch-pending",
      {
        id: "batch-pending",
        lineNo: 2,
        sourceStatus: "known",
        sourceName: "统筹待归属",
        projectStatus: "pending",
        projectId: null,
        amountYuan: D("3000.0000")
      }
    ]
  ]);

  const currentReg = {
    id: "reg-v1",
    accountId: "acc-comp-a",
    version: 1,
    kind: "opening",
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: D("8000.0000"),
    coveredExecutionIds: [],
    sources: [...batchCatalog.values()].map((b) => ({
      ...b,
      registrationId: "reg-v1",
      previousSourceBatchId: null
    }))
  };

  const roleMap: Record<string, string[]> = {
    "user-cashier": ["finance_staff"],
    "user-other-staff": ["finance_staff"],
    "user-fd": ["finance_director"]
  };
  const roleLookup = makeRoleLookup(roleMap);

  const rawQueries: string[] = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const allocDeleteCalls: Array<Record<string, unknown>> = [];
  const allocCreateCalls: Array<Array<Record<string, unknown>>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];

  const tx = {
    ...roleLookup,
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql);
      rawQueries.push(text);
      if (text.includes('"BankFeeRegistration"')) {
        return [{ ...state }];
      }
      if (text.includes('"RegisteredFundAccount"')) {
        return [
          {
            id: "acc-comp-a",
            scopeKey: "company:comp-a",
            kind: "company",
            companyEntityId: "comp-a"
          }
        ];
      }
      return [];
    }),
    registeredFundAccount: {
      findUnique: jest.fn(async () => ({ id: "acc-comp-a" })),
      update: jest.fn(async () => ({ id: "acc-comp-a" }))
    },
    companyEntity: {
      findUnique: jest.fn(async () => ({
        id: "comp-a",
        name: "建工甲公司",
        unifiedSocialCreditCode: null,
        isActive: true
      }))
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn(async ({ where }: { where?: { status?: string; kind?: string } }) => {
        if (where?.status === "pending_review") return null;
        if (where?.kind === "correction") return null;
        return currentReg;
      }),
      findMany: jest.fn(async () => [{ id: "reg-v1", version: 1 }])
    },
    fundAccountSourceBatch: {
      findMany: jest.fn(async () =>
        currentReg.sources.map((s) => ({ id: s.id, previousSourceBatchId: null }))
      )
    },
    project: {
      findMany: jest.fn(async () => [])
    },
    bankFeeSourceAllocation: {
      deleteMany: jest.fn(async (args: { where: Record<string, unknown> }) => {
        allocDeleteCalls.push(args.where);
        allocations = [];
        return { count: 1 };
      }),
      createMany: jest.fn(
        async (args: { data: Array<{ id: string; bankFeeId: string; sourceBatchId: string; amountYuan: string }> }) => {
          allocCreateCalls.push(args.data);
          allocations = args.data.map((row) => ({
            id: row.id,
            bankFeeId: row.bankFeeId,
            sourceBatchId: row.sourceBatchId,
            amountYuan: D(row.amountYuan)
          }));
          return { count: args.data.length };
        }
      )
    },
    bankFeeRegistration: {
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updateCalls.push(data);
        Object.assign(state, data, { updatedAt: new Date("2026-12-14T10:00:00Z") });
        return { ...state };
      }),
      findUnique: jest.fn(async () => ({
        ...state,
        account: {
          id: "acc-comp-a",
          scopeKey: "company:comp-a",
          kind: "company",
          companyEntityId: "comp-a",
          company: { id: "comp-a", name: "建工甲公司", isActive: true }
        },
        companyEntity: {
          id: "comp-a",
          name: "建工甲公司",
          unifiedSocialCreditCode: null,
          isActive: true
        },
        evidenceFile: null,
        registration: null,
        reversalRegistration: null,
        createdBy: { id: state.createdByUserId, name: "出纳", phone: "13800000001" },
        confirmedBy: state.confirmedByUserId
          ? { id: state.confirmedByUserId, name: "财务主管", phone: "13800000002" }
          : null,
        returnedBy: state.returnedByUserId
          ? { id: state.returnedByUserId, name: "财务主管", phone: "13800000002" }
          : null,
        cancelledBy: state.cancelledByUserId
          ? { id: state.cancelledByUserId, name: "出纳", phone: "13800000001" }
          : null,
        reversedBy: null,
        sourceAllocations: allocations.map((alloc) => ({
          ...alloc,
          sourceBatch: batchCatalog.get(alloc.sourceBatchId) ?? {
            id: alloc.sourceBatchId,
            lineNo: 99,
            sourceStatus: "known",
            sourceName: "其他批次",
            projectStatus: "company_daily",
            projectId: null
          }
        }))
      }))
    }
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const auth = { confirmPassword: jest.fn() };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditEvents.push(entry);
    })
  };
  const companyRoles = {
    resolveActiveRoleScopesInTransaction: jest.fn(async (_tx: unknown, userId: string) => {
      return roleMap[userId] ?? [];
    })
  };

  const service = new BankFeeService(
    prisma as never,
    auth as never,
    audit as never,
    companyRoles as never
  );

  return {
    service,
    state,
    rawQueries,
    updateCalls,
    allocDeleteCalls,
    allocCreateCalls,
    auditEvents
  };
}

describe("BankFeeService Wave 3 withdraw & draft lifecycle (D1)", () => {
  it("allows original submitter to withdraw pending_review -> draft with FOR UPDATE lock and audit log", async () => {
    const h = makeBankFeeHarness({ status: "pending_review", revision: 1 });

    const res = await h.service.withdraw("user-cashier", "fee-w3-1", {
      reason: "扣费金额需要重新核对"
    });

    expect(res.status).toBe("draft");
    expect(res.statusLabel).toBe("草稿");
    expect(res.revision).toBe(1);
    expect(res.availableActions).toMatchObject({
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canCancel: true
    });
    expect(h.rawQueries.some((q) => q.includes("FOR UPDATE"))).toBe(true);
    // Only status updated (respecting jg_bank_fee_immutable trigger)
    expect(h.updateCalls[0]).toEqual({ status: "draft" });
    expect(h.auditEvents).toEqual([
      expect.objectContaining({
        actorUserId: "user-cashier",
        action: "fund_account.bank_fee.withdraw",
        businessType: "bank_fee_registration",
        businessId: "fee-w3-1",
        metadata: expect.objectContaining({
          code: "SXF20261214-001",
          revision: 1,
          reason: "扣费金额需要重新核对"
        })
      })
    ]);
  });

  it("rejects withdraw by non-creator with 403 ForbiddenException", async () => {
    const h = makeBankFeeHarness({ status: "pending_review" });

    await expect(
      h.service.withdraw("user-other-staff", "fee-w3-1", { reason: "他人越权" })
    ).rejects.toThrow(ForbiddenException);
    expect(h.updateCalls).toHaveLength(0);
  });

  it("rejects withdraw when already confirmed (non-pending_review) with 409 ConflictException", async () => {
    const h = makeBankFeeHarness({ status: "confirmed" });

    await expect(
      h.service.withdraw("user-cashier", "fee-w3-1", {})
    ).rejects.toThrow(ConflictException);
    expect(h.updateCalls).toHaveLength(0);
  });

  it("supports draft edit (draft -> draft) with BankFeeSourceAllocation rebuild, revision unchanged, and audit log", async () => {
    const h = makeBankFeeHarness({
      status: "draft",
      revision: 1,
      entryMode: "attached_to_payment",
      openingTreatment: "post_opening_deduct",
      occurredOn: "2026-12-12"
    });

    const updated = await h.service.updateDraft("user-cashier", "fee-w3-1", {
      expectedRevision: 1,
      scopeKey: "company:comp-a",
      openingTreatment: "post_opening_deduct",
      feeCategory: "transfer_fee",
      amountYuan: "30.00",
      occurredOn: "2026-12-12",
      evidenceReference: "修订后的跨行手续费说明",
      note: "草稿更新",
      feeSourceAllocations: [
        { sourceBatchId: "batch-daily", amountYuan: "10.00" },
        { sourceBatchId: "batch-pending", amountYuan: "20.00" }
      ]
    });

    expect(updated.status).toBe("draft");
    expect(updated.revision).toBe(1);
    expect(updated.amountYuan).toBe("30.00");
    expect(updated.sourceAllocations).toHaveLength(2);
    expect(h.allocDeleteCalls).toEqual([{ bankFeeId: "fee-w3-1" }]);
    expect(h.allocCreateCalls).toHaveLength(1);
    expect(h.allocCreateCalls[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceBatchId: "batch-daily", amountYuan: "10.0000" }),
        expect.objectContaining({ sourceBatchId: "batch-pending", amountYuan: "20.0000" })
      ])
    );
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.bank_fee.update_draft",
      businessId: "fee-w3-1",
      metadata: expect.objectContaining({ rebuiltAllocations: true })
    });
  });

  it("rejects draft edit by non-creator (403), on non-draft status (409), or when changing openingTreatment (400)", async () => {
    const h1 = makeBankFeeHarness({ status: "draft" });
    await expect(
      h1.service.updateDraft("user-other-staff", "fee-w3-1", {
        scopeKey: "company:comp-a",
        feeCategory: "sms_fee",
        amountYuan: "10.00",
        occurredOn: "2026-12-05",
        evidenceReference: "短信费"
      })
    ).rejects.toThrow(ForbiddenException);

    await expect(
      h1.service.updateDraft("user-cashier", "fee-w3-1", {
        scopeKey: "company:comp-a",
        openingTreatment: "post_opening_deduct",
        feeCategory: "sms_fee",
        amountYuan: "10.00",
        occurredOn: "2026-12-12",
        evidenceReference: "短信费"
      })
    ).rejects.toThrow(BadRequestException);

    const h2 = makeBankFeeHarness({ status: "pending_review" });
    await expect(
      h2.service.updateDraft("user-cashier", "fee-w3-1", {
        scopeKey: "company:comp-a",
        feeCategory: "sms_fee",
        amountYuan: "10.00",
        occurredOn: "2026-12-05",
        evidenceReference: "短信费"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("supports draft -> pending_review resubmit with revision+1, clearing return fields, and allocation rebuild", async () => {
    const h = makeBankFeeHarness({
      status: "draft",
      revision: 2,
      entryMode: "attached_to_payment",
      openingTreatment: "post_opening_deduct",
      occurredOn: "2026-12-12"
    });

    const resubmitted = await h.service.resubmit("user-cashier", "fee-w3-1", {
      expectedRevision: 2,
      scopeKey: "company:comp-a",
      openingTreatment: "post_opening_deduct",
      feeCategory: "transfer_fee",
      amountYuan: "40.00",
      occurredOn: "2026-12-12",
      evidenceReference: "重新提交手续费",
      feeSourceAllocations: [{ sourceBatchId: "batch-pending", amountYuan: "40.00" }]
    });

    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(3);
    expect(resubmitted.availableActions.canWithdraw).toBe(true);
    expect(resubmitted.availableActions.canEditDraft).toBe(false);
    expect(h.allocDeleteCalls).toHaveLength(1);
    expect(h.allocCreateCalls).toHaveLength(1);
    expect(h.updateCalls[0]).toMatchObject({
      status: "pending_review",
      revision: 3,
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null
    });
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.bank_fee.resubmit",
      metadata: expect.objectContaining({ fromStatus: "draft", revision: 3 })
    });
  });

  it("supports cancelling draft with optional reason defaulting to non-empty DB-safe text", async () => {
    const h = makeBankFeeHarness({ status: "draft", revision: 1 });

    await expect(
      h.service.cancel("user-other-staff", "fee-w3-1", {})
    ).rejects.toThrow(ForbiddenException);

    const cancelled = await h.service.cancel("user-cashier", "fee-w3-1", {
      expectedRevision: 1
    });

    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBe("发起人放弃草稿");
    expect(h.updateCalls[0]).toMatchObject({
      status: "cancelled",
      cancelledByUserId: "user-cashier",
      cancelReason: "发起人放弃草稿"
    });
    expect(h.auditEvents[0]).toMatchObject({
      action: "fund_account.bank_fee.cancel",
      metadata: expect.objectContaining({
        fromStatus: "draft",
        cancelReason: "发起人放弃草稿"
      })
    });

    // Cannot cancel confirmed record
    const hConfirmed = makeBankFeeHarness({ status: "confirmed" });
    await expect(
      hConfirmed.service.cancel("user-cashier", "fee-w3-1", {})
    ).rejects.toThrow(ConflictException);
  });
});
