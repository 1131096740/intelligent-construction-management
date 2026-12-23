import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrincipalRepaymentBackfillService } from "./principal-repayment-backfill.service";

const D = (v: string) => new Prisma.Decimal(v);

describe("PrincipalRepaymentBackfillService — Wave 3 withdraw / draft edit / resubmit / cancel", () => {
  function createHarness(initialStatus = "pending_review", openingTreatment = "post_opening_deduct") {
    const state = {
      record: {
        id: "prb-1",
        code: "HKBL-20261215-001",
        status: initialStatus,
        revision: 1,
        contributorKey: "person:张三",
        contributorKind: "person",
        contributorId: null,
        contributorNameSnapshot: "张三",
        amountYuan: D("5000.0000"),
        paidOn: "2026-12-12",
        paymentChannel: openingTreatment === "post_opening_deduct" ? "company" : "external_channel",
        openingTreatment,
        anchorAsOfDate: openingTreatment === "post_opening_deduct" ? "2026-12-01" : null,
        accountId: openingTreatment === "post_opening_deduct" ? "acc-co-1" : null,
        scopeKey: openingTreatment === "post_opening_deduct" ? "company:co-1" : null,
        accountNameSnapshot: openingTreatment === "post_opening_deduct" ? "甲公司" : null,
        companyEntityId: openingTreatment === "post_opening_deduct" ? "co-1" : null,
        externalChannelLabel: openingTreatment === "post_opening_deduct" ? null : "原手工账",
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        thirdPartyPayeeBasis: null,
        evidenceReference: "回单001",
        evidenceFileId: null,
        note: null,
        custodianUserId: null,
        registrationId: null,
        createdByUserId: "u-staff",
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
        reversalIdempotencyKey: null,
        idempotencyKey: "idem-prb-1",
        payloadFingerprint: "fp-1",
        createdAt: new Date("2026-12-12T00:00:00Z"),
        updatedAt: new Date("2026-12-12T00:00:00Z")
      } as Record<string, unknown>,
      allocations: [] as Array<Record<string, unknown>>,
      audits: [] as Array<Record<string, unknown>>,
      sqlLogs: [] as string[],
      updateCalls: [] as Array<Record<string, unknown>>,
      allocOps: [] as Array<{ op: "deleteMany" | "createMany"; count?: number }>
    };

    const currentReg = {
      id: "reg-co-1",
      accountId: "acc-co-1",
      version: 1,
      kind: "opening",
      status: "confirmed",
      balanceYuan: D("50000.0000"),
      coveredExecutionIds: [],
      asOfDate: "2026-12-01",
      sources: [
        {
          id: "sb-1",
          registrationId: "reg-co-1",
          lineNo: 1,
          previousSourceBatchId: null,
          sourceStatus: "known",
          sourceName: "来源A",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: D("30000.0000")
        },
        {
          id: "sb-2",
          registrationId: "reg-co-1",
          lineNo: 2,
          previousSourceBatchId: null,
          sourceStatus: "known",
          sourceName: "来源B",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: D("20000.0000")
        }
      ]
    };

    const makeDetail = () => ({
      ...state.record,
      account:
        state.record.accountId
          ? {
              id: "acc-co-1",
              scopeKey: "company:co-1",
              kind: "company",
              companyEntityId: "co-1",
              company: { name: "甲公司" },
              publicCashCustody: null
            }
          : null,
      companyEntity: state.record.companyEntityId ? { id: "co-1", name: "甲公司" } : null,
      evidenceFile: null,
      registration: null,
      reversalRegistration: null,
      sourceAllocations: state.allocations.map((a) => ({
        ...a,
        amountYuan: D(String(a.amountYuan)),
        sourceBatch: currentReg.sources.find((s) => s.id === a.sourceBatchId) ?? null
      })),
      createdBy: { id: "u-staff", name: "出纳甲" },
      confirmedBy: null,
      returnedBy: null,
      cancelledBy: state.record.cancelledByUserId ? { id: "u-staff", name: "出纳甲" } : null,
      reversedBy: null
    });

    const rolesByUser = new Map<string, string[]>([
      ["u-staff", ["finance_staff"]],
      ["u-other", ["finance_staff"]],
      ["u-fd", ["finance_director"]]
    ]);

    const tx = {
      $queryRaw: jest.fn(async (sqlObj: { strings?: readonly string[] }) => {
        if (sqlObj?.strings) state.sqlLogs.push(sqlObj.strings.join(" "));
        return [];
      }),
      $executeRaw: jest.fn(async () => 0),
      user: {
        findUnique: jest.fn(async () => ({ isActive: true }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          (rolesByUser.get(where.userId) ?? []).map((key) => ({ positionId: `pos-${key}` }))
        )
      },
      position: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, key: id.replace(/^pos-/u, "") }))
        )
      },
      registeredFundAccount: {
        findUnique: jest.fn(async () => ({
          id: "acc-co-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          company: { id: "co-1", isActive: true, name: "甲公司" },
          publicCashCustody: null
        })),
        findMany: jest.fn(async () => [
          {
            id: "acc-co-1",
            scopeKey: "company:co-1",
            kind: "company",
            publicCashCustody: null,
            registrations: [currentReg]
          }
        ])
      },
      fundAccountBalanceRegistration: {
        findMany: jest.fn(async () => [currentReg]),
        findFirst: jest.fn(async () => null),
        count: jest.fn(async () => 0)
      },
      fundAccountSourceBatch: {
        findMany: jest.fn(async () => [])
      },
      paymentExecution: { findMany: jest.fn(async () => []) },
      registeredFundPaymentAllocation: { findMany: jest.fn(async () => []) },
      registeredFundTransfer: { findMany: jest.fn(async () => []) },
      registeredFundTransferLine: { findMany: jest.fn(async () => []) },
      registeredFundAdvanceReceipt: { findMany: jest.fn(async () => []) },
      registeredPaymentProjectAdvance: { findMany: jest.fn(async () => []) },
      registeredPrincipalReturnApplication: { findMany: jest.fn(async () => []) },
      loanBilateralOffsetRecord: { findMany: jest.fn(async () => []) },
      registeredPrincipalContributorLock: {
        upsert: jest.fn(async () => ({ contributorKey: "person:张三" }))
      },
      principalRepaymentBackfillRecord: {
        findUnique: jest.fn(async () => makeDetail()),
        findUniqueOrThrow: jest.fn(async () => makeDetail()),
        findMany: jest.fn(async () => []),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          state.updateCalls.push({ ...data });
          state.record = {
            ...state.record,
            ...data,
            ...(data.amountYuan !== undefined ? { amountYuan: D(String(data.amountYuan)) } : {})
          };
          return makeDetail();
        })
      },
      principalRepaymentBackfillSourceAllocation: {
        deleteMany: jest.fn(async () => {
          state.allocOps.push({ op: "deleteMany" });
          state.allocations = [];
          return { count: 1 };
        }),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          state.allocOps.push({ op: "createMany", count: data.length });
          state.allocations.push(...data);
          return { count: data.length };
        })
      }
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const auth = { confirmPassword: jest.fn(async () => true) };
    const audit = {
      record: jest.fn(async (_tx: unknown, event: Record<string, unknown>) => {
        state.audits.push(event);
      })
    };
    const service = new PrincipalRepaymentBackfillService(
      prisma as never,
      auth as never,
      audit as never
    );

    return { state, service };
  }

  it("withdraws pending_review -> draft for creator with FOR UPDATE lock, rejects others (403) and non-pending (409)", async () => {
    const { service, state } = createHarness("pending_review");

    await expect(
      service.withdraw("u-other", "prb-1", { reason: "他人撤回" })
    ).rejects.toThrow(ForbiddenException);

    const withdrawn = await service.withdraw("u-staff", "prb-1", { reason: "补充来源分摊" });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.statusLabel).toBe("草稿");
    expect(withdrawn.canWithdraw).toBe(false);
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canCancel).toBe(true);

    expect(
      state.sqlLogs.some(
        (sql) => sql.includes('public."PrincipalRepaymentBackfillRecord"') && sql.includes("FOR UPDATE")
      )
    ).toBe(true);
    expect(Object.keys(state.updateCalls[0]!)).toEqual(["status"]);
    expect(
      state.audits.some((e) => e.action === "fund_account.principal_repayment_backfill.withdraw")
    ).toBe(true);

    // Already confirmed / draft cannot be withdrawn -> 409
    await expect(service.withdraw("u-staff", "prb-1", {})).rejects.toThrow(ConflictException);
  });

  it("edits draft with PrincipalRepaymentBackfillSourceAllocation rebuild (deleteMany + createMany), enforces immutable openingTreatment, resubmits with revision+1, and cancels with default reason", async () => {
    const { service, state } = createHarness("draft", "post_opening_deduct");

    // Non-creator blocked -> 403
    await expect(
      service.updateDraft("u-other", "prb-1", {
        contributorKind: "person",
        contributorName: "张三",
        amountYuan: "6000.0000",
        paidOn: "2026-12-12",
        paymentChannel: "company",
        openingTreatment: "post_opening_deduct",
        scopeKey: "company:co-1",
        expectedRegistrationId: "reg-co-1",
        sourceAllocations: [{ sourceBatchId: "sb-1", amountYuan: "6000.0000" }],
        thirdPartyPayeeEnabled: false,
        evidenceReference: "回单002"
      })
    ).rejects.toThrow(ForbiddenException);

    // Switching openingTreatment is rejected
    await expect(
      service.updateDraft("u-staff", "prb-1", {
        contributorKind: "person",
        contributorName: "张三",
        amountYuan: "6000.0000",
        paidOn: "2026-11-20",
        paymentChannel: "company",
        openingTreatment: "included_in_opening",
        scopeKey: "company:co-1",
        thirdPartyPayeeEnabled: false,
        evidenceReference: "回单002"
      })
    ).rejects.toThrow();

    // Draft edit rebuilds allocations (deleteMany -> createMany)
    const edited = await service.updateDraft("u-staff", "prb-1", {
      expectedRevision: 1,
      contributorKind: "person",
      contributorName: "张三",
      amountYuan: "6000.0000",
      paidOn: "2026-12-12",
      paymentChannel: "company",
      openingTreatment: "post_opening_deduct",
      scopeKey: "company:co-1",
      expectedRegistrationId: "reg-co-1",
      sourceAllocations: [
        { sourceBatchId: "sb-1", amountYuan: "4000.0000" },
        { sourceBatchId: "sb-2", amountYuan: "2000.0000" }
      ],
      thirdPartyPayeeEnabled: false,
      evidenceReference: "回单002"
    });
    expect(edited.status).toBe("draft");
    expect(edited.revision).toBe(1);
    expect(edited.sourceAllocations).toHaveLength(2);
    expect(state.allocOps).toEqual([
      { op: "deleteMany" },
      { op: "createMany", count: 2 }
    ]);
    expect(
      state.audits.some((e) => e.action === "fund_account.principal_repayment_backfill.update_draft")
    ).toBe(true);

    // Resubmit from draft increments revision and clears draft allocations before entering pending_review
    const resubmitted = await service.resubmit("u-staff", "prb-1", {
      expectedRevision: 1,
      contributorKind: "person",
      contributorName: "张三",
      amountYuan: "6000.0000",
      paidOn: "2026-12-12",
      paymentChannel: "company",
      openingTreatment: "post_opening_deduct",
      scopeKey: "company:co-1",
      expectedRegistrationId: "reg-co-1",
      sourceAllocations: [
        { sourceBatchId: "sb-1", amountYuan: "4000.0000" },
        { sourceBatchId: "sb-2", amountYuan: "2000.0000" }
      ],
      thirdPartyPayeeEnabled: false,
      evidenceReference: "回单002"
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(2);

    // Withdraw again and cancel with optional empty reason -> defaults to non-empty reason for DB constraint
    await service.withdraw("u-staff", "prb-1", {});
    const cancelled = await service.cancel("u-staff", "prb-1", { expectedRevision: 2 });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBeTruthy();
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(cancelled.cancelledByUserId).toBe("u-staff");
    expect(
      state.audits.some((e) => e.action === "fund_account.principal_repayment_backfill.cancel")
    ).toBe(true);
  });
});
