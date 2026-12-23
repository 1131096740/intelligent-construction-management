import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { OfflinePaidBackfillService } from "./offline-paid-backfill.service";

const dec = (v: string) => new Prisma.Decimal(v);

describe("OfflinePaidBackfillService — Wave 3 withdraw / draft edit / resubmit / cancel", () => {
  function createHarness() {
    const state = {
      rolesByUser: new Map<string, string[]>([
        ["u-cashier", ["finance_staff"]],
        ["u-other-cashier", ["finance_staff"]],
        ["u-fd", ["finance_director"]]
      ]),
      users: [
        { id: "u-cashier", name: "梁出纳", isActive: true },
        { id: "u-other-cashier", name: "周出纳", isActive: true },
        { id: "u-fd", name: "王主管", isActive: true }
      ],
      projects: [{ id: "proj-1", code: "P001", name: "一号标段", isActive: true }],
      accounts: [
        {
          id: "acc-co-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          writeRevision: 1,
          company: { id: "co-1", name: "甲公司", isActive: true },
          publicCashCustody: null
        }
      ],
      registrations: [
        {
          id: "reg-co-1",
          accountId: "acc-co-1",
          version: 1,
          kind: "opening",
          status: "confirmed",
          previousRegistrationId: null,
          balanceYuan: dec("50000.0000"),
          coveredExecutionIds: [],
          asOfDate: "2026-12-08",
          sources: [
            {
              id: "src-co-1",
              registrationId: "reg-co-1",
              lineNo: 1,
              previousSourceBatchId: null,
              sourceStatus: "known",
              sourceName: "基本户来源A",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: dec("30000.0000")
            },
            {
              id: "src-co-2",
              registrationId: "reg-co-1",
              lineNo: 2,
              previousSourceBatchId: null,
              sourceStatus: "known",
              sourceName: "基本户来源B",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: dec("20000.0000")
            }
          ]
        }
      ] as Array<Record<string, unknown>>,
      sourceBatches: [] as Array<Record<string, unknown>>,
      backfills: [] as Array<Record<string, unknown>>,
      allocations: [] as Array<Record<string, unknown>>,
      audits: [] as Array<Record<string, unknown>>,
      sqlLogs: [] as string[],
      updateCalls: [] as Array<{ id: string; data: Record<string, unknown> }>,
      allocOps: [] as Array<{ op: "deleteMany" | "createMany"; recordId?: string; count?: number }>
    };

    for (const reg of state.registrations) {
      for (const s of reg.sources as Array<Record<string, unknown>>) {
        state.sourceBatches.push(s);
      }
    }

    const tx = {
      $queryRaw: jest.fn(async (sqlObj: { strings: readonly string[] }) => {
        state.sqlLogs.push(sqlObj.strings.join(" "));
        return [];
      }),
      $executeRaw: jest.fn(async () => 0),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          state.users.find((u) => u.id === where.id) ?? null
        )
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          (state.rolesByUser.get(where.userId) ?? []).map((key) => ({
            positionId: `pos-${key}`,
            position: { key }
          }))
        )
      },
      position: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, key: id.replace(/^pos-/u, "") }))
        )
      },
      project: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          state.projects.find((p) => p.id === where.id) ?? null
        ),
        findMany: jest.fn(async () => state.projects)
      },
      registeredFundAccount: {
        findUnique: jest.fn(async ({ where }: { where: { scopeKey?: string; id?: string } }) =>
          state.accounts.find((a) =>
            where.scopeKey ? a.scopeKey === where.scopeKey : a.id === where.id
          ) ?? null
        )
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn(async ({ where }: { where: { accountId: string; status?: string } }) =>
          state.registrations
            .filter((r) => r.accountId === where.accountId && (!where.status || r.status === where.status))
            .sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null
        ),
        findMany: jest.fn(async ({ where }: { where: { accountId: string } }) =>
          state.registrations
            .filter((r) => r.accountId === where.accountId)
            .sort((a, b) => Number(b.version) - Number(a.version))
        )
      },
      fundAccountSourceBatch: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in: string[] } } }) =>
          where?.id?.in
            ? state.sourceBatches.filter((b) => where.id!.in.includes(b.id as string))
            : state.sourceBatches
        )
      },
      fileObject: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({
            id,
            originalName: `${id}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 1024n
          }))
        )
      },
      paymentExecution: { findMany: jest.fn(async () => []) },
      registeredFundPaymentAllocation: { findMany: jest.fn(async () => []) },
      registeredFundTransfer: { findMany: jest.fn(async () => []) },
      registeredFundTransferLine: { findMany: jest.fn(async () => []) },
      offlinePaidBackfillRecord: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => state.backfills.map((b) => ({ code: b.code }))),
        findUnique: jest.fn(async ({ where, include }: { where: { id?: string; idempotencyKey?: string }; include?: { allocations?: boolean } }) => {
          const hit = state.backfills.find((row) =>
            where.id ? row.id === where.id : row.idempotencyKey === where.idempotencyKey
          );
          if (!hit) return null;
          return include?.allocations
            ? { ...hit, allocations: state.allocations.filter((a) => a.recordId === hit.id) }
            : { ...hit };
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            ...data,
            createdAt: new Date("2026-12-10T01:00:00.000Z"),
            updatedAt: new Date("2026-12-10T01:00:00.000Z")
          };
          state.backfills.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          state.updateCalls.push({ id: where.id, data: { ...data } });
          const idx = state.backfills.findIndex((row) => row.id === where.id);
          state.backfills[idx] = {
            ...state.backfills[idx],
            ...data,
            updatedAt: new Date("2026-12-10T02:00:00.000Z")
          };
          return state.backfills[idx];
        })
      },
      offlinePaidBackfillAllocation: {
        deleteMany: jest.fn(async ({ where }: { where: { recordId: string } }) => {
          state.allocOps.push({ op: "deleteMany", recordId: where.recordId });
          state.allocations = state.allocations.filter((a) => a.recordId !== where.recordId);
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
    const service = new OfflinePaidBackfillService(
      prisma as never,
      auth as never,
      audit as never
    );

    return { state, tx, service, audit };
  }

  const baseCreateInput = {
    businessType: "incidental_expense" as const,
    scopeKey: "company:co-1",
    openingTreatment: "post_opening_deduct" as const,
    paidOn: "2026-12-09",
    paidAmountCents: "300000",
    projectId: "proj-1",
    payeeName: "甲建材店",
    summary: "零星维修补录",
    combinedApprovalAndPaymentProof: true,
    approvalProofFileId: "file-approval-1",
    sourceAllocations: [{ sourceBatchId: "src-co-1", amountCents: "300000" }],
    idempotencyKey: "d9-wave3-idem-1"
  };

  it("allows creator to withdraw pending_review -> draft with FOR UPDATE lock & audit, rejects non-creator (403) and confirmed (409)", async () => {
    const { service, state } = createHarness();
    const created = await service.create("u-cashier", baseCreateInput);
    expect(created.status).toBe("pending_review");
    expect(created.canWithdraw).toBe(true);
    expect(created.canEditDraft).toBe(false);

    // Non-creator gets 403
    await expect(
      service.withdraw("u-other-cashier", created.id, { reason: "越权撤回" })
    ).rejects.toThrow(ForbiddenException);

    // Creator withdraws -> draft (only status altered in update payload, matching trigger)
    const withdrawn = await service.withdraw("u-cashier", created.id, {
      reason: "需要修正来源分摊"
    });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.statusLabel).toBe("草稿");
    expect(withdrawn.canWithdraw).toBe(false);
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canCancel).toBe(true);

    // Row lock issued
    expect(
      state.sqlLogs.some(
        (sql) => sql.includes('public."OfflinePaidBackfillRecord"') && sql.includes("FOR UPDATE")
      )
    ).toBe(true);

    // Trigger compliance: pending_review -> draft only updates status
    const withdrawUpdate = state.updateCalls[state.updateCalls.length - 1];
    expect(Object.keys(withdrawUpdate.data)).toEqual(["status"]);

    // Audit recorded with reason
    expect(state.audits.some((e) => e.action === "offline_paid_backfill.withdraw" && (e.metadata as Record<string, unknown>).reason === "需要修正来源分摊")).toBe(true);

    // Already withdrawn (draft) cannot be withdrawn again -> 409
    await expect(service.withdraw("u-cashier", created.id, {})).rejects.toThrow(ConflictException);
  });

  it("supports draft edit with allocation rebuild (deleteMany + createMany), draft resubmit (revision+1), and draft cancel (cancelled without non-existent columns)", async () => {
    const { service, state } = createHarness();
    const created = await service.create("u-cashier", baseCreateInput);
    await service.withdraw("u-cashier", created.id, { reason: "修改分摊" });

    // Non-creator cannot edit draft -> 403
    await expect(
      service.updateDraft("u-other-cashier", created.id, {
        ...baseCreateInput,
        summary: "他人篡改"
      })
    ).rejects.toThrow(ForbiddenException);

    // Draft edit rebuilds OfflinePaidBackfillAllocation (deleteMany -> createMany)
    const edited = await service.updateDraft("u-cashier", created.id, {
      ...baseCreateInput,
      expectedRevision: 1,
      paidAmountCents: "350000",
      summary: "零星维修补录（草稿修订）",
      sourceAllocations: [
        { sourceBatchId: "src-co-1", amountCents: "200000" },
        { sourceBatchId: "src-co-2", amountCents: "150000" }
      ]
    });
    expect(edited.status).toBe("draft");
    expect(edited.revision).toBe(1);
    expect(edited.summary).toBe("零星维修补录（草稿修订）");
    expect(edited.allocations).toHaveLength(2);
    expect(state.allocOps).toEqual([
      { op: "deleteMany", recordId: created.id },
      { op: "createMany", count: 2 }
    ]);
    expect(state.audits.some((e) => e.action === "offline_paid_backfill.update_draft")).toBe(true);

    // Resubmit from draft -> pending_review with revision + 1
    const resubmitted = await service.resubmit("u-cashier", created.id, {
      ...baseCreateInput,
      expectedRevision: 1,
      paidAmountCents: "350000",
      summary: "零星维修补录（重提）",
      sourceAllocations: [
        { sourceBatchId: "src-co-1", amountCents: "200000" },
        { sourceBatchId: "src-co-2", amountCents: "150000" }
      ]
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(2);
    expect(resubmitted.canWithdraw).toBe(true);

    // Withdraw again and cancel -> cancelled (only touches status + note, NO cancelledAt/cancelReason columns!)
    await service.withdraw("u-cashier", created.id, {});
    const cancelled = await service.cancel("u-cashier", created.id, {
      expectedRevision: 2,
      cancelReason: "改走正式报销"
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.statusLabel).toBe("已放弃");
    expect(cancelled.canCancel).toBe(false);
    expect(cancelled.canEditDraft).toBe(false);

    const cancelUpdate = state.updateCalls[state.updateCalls.length - 1];
    expect(Object.keys(cancelUpdate.data).sort()).toEqual(["note", "status"]);
    expect(cancelUpdate.data).not.toHaveProperty("cancelledAt");
    expect(cancelUpdate.data).not.toHaveProperty("cancelledByUserId");
    expect(cancelUpdate.data).not.toHaveProperty("cancelReason");
    expect(state.audits.some((e) => e.action === "offline_paid_backfill.cancel")).toBe(true);

    // Cancelled record cannot be withdrawn / edited / cancelled again -> 409
    await expect(service.withdraw("u-cashier", created.id, {})).rejects.toThrow(ConflictException);
    await expect(
      service.updateDraft("u-cashier", created.id, { ...baseCreateInput })
    ).rejects.toThrow(ConflictException);
    await expect(service.cancel("u-cashier", created.id, {})).rejects.toThrow(ConflictException);
  });
});
