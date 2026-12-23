import { ConflictException, ForbiddenException } from "@nestjs/common";
import { NecessaryExpenseReserveService } from "./necessary-expense-reserve.service";

describe("NecessaryExpenseReserveService Wave 3 withdraw & abandon lifecycle", () => {
  const actorRole = new Map([
    ["finance-staff-1", "finance_accountant"],
    ["finance-staff-2", "finance_accountant"],
    ["project-manager-1", "project_manager"],
    ["finance-director-1", "finance_director"]
  ]);
  const evidenceSha256 = "a".repeat(64);
  const draftIdempotencyKey = "22222222-2222-4222-8222-222222222201";
  const editIdempotencyKey = "22222222-2222-4222-8222-222222222202";
  const submitIdempotencyKey = "22222222-2222-4222-8222-222222222203";
  const resubmitIdempotencyKey = "22222222-2222-4222-8222-222222222204";
  const withdrawIdempotencyKey = "22222222-2222-4222-8222-222222222205";
  const abandonIdempotencyKey = "22222222-2222-4222-8222-222222222206";
  const attestIdempotencyKey = "22222222-2222-4222-8222-222222222207";
  const returnIdempotencyKey = "22222222-2222-4222-8222-222222222208";

  function createHarness() {
    let reserve: Record<string, unknown> | null = null;
    let entry: Record<string, unknown> | null = null;
    const receipts = new Map<string, Record<string, unknown>>();
    const persistedAudit: Array<Record<string, unknown>> = [];
    const audit = {
      record: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
        persistedAudit.push(payload);
      })
    };
    const replay = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue({ id: "fact-1" })
    };
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
        if (sql.includes("receipt_non_receipt_file_binding")) return [];
        if (sql.includes("duplicateExists")) return [{ duplicateExists: false }];
        if (sql.includes("OperatingImpactEntry")) return [];
        return [{ id: "locked" }];
      }),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }), findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn(async (args: { where: { userId: string } }) => [{
          positionId: args.where.userId,
          projectId: "project-1"
        }])
      },
      position: {
        findMany: jest.fn(async (args: { where: { id: { in: string[] } } }) =>
          args.where.id.in.map((id) => ({ id, key: actorRole.get(id) })))
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          name: "测试项目",
          isActive: true,
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000TEST"
        })
      },
      projectParticipatingCompany: { findFirst: jest.fn() },
      companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-evidence-1",
          contentSha256: evidenceSha256,
          storageStatus: "active",
          uploadedByUserId: "finance-staff-1"
        })
      },
      projectNecessaryExpenseReserve: {
        findUnique: jest.fn(async () => reserve),
        findMany: jest.fn(async () => reserve ? [{
          ...reserve,
          entries: entry ? [{ ...entry, replacements: [] }] : []
        }] : []),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          reserve = {
            ...args.data,
            createdAt: new Date("2026-09-10T00:00:00.000Z"),
            updatedAt: new Date("2026-09-10T00:00:00.000Z")
          };
          return reserve;
        }),
        update: jest.fn(async (args: { data: Record<string, unknown> }) => {
          reserve = { ...reserve, ...args.data };
          return reserve;
        })
      },
      projectNecessaryExpenseReserveEntry: {
        aggregate: jest.fn(async () => ({
          _max: { sequenceNo: entry ? Number(entry.sequenceNo) : null }
        })),
        count: jest.fn(async () => (entry ? 1 : 0)),
        findFirst: jest.fn(async () => null),
        findUnique: jest.fn(async (args: { where: Record<string, string> }) => {
          if (!entry) return null;
          if (args.where.idempotencyKey && entry.idempotencyKey !== args.where.idempotencyKey) {
            return null;
          }
          if (args.where.id && entry.id !== args.where.id) return null;
          return { ...entry, reserve, replacements: [] };
        }),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          entry = {
            ...args.data,
            adjustsEntryId: args.data.adjustsEntryId ?? null,
            status: "draft",
            submittedByUserId: null,
            submittedAt: null,
            attestedByUserId: null,
            attestedAt: null,
            confirmedByUserId: null,
            confirmedAt: null,
            returnedByUserId: null,
            returnedAt: null,
            returnReason: null,
            createdAt: new Date("2026-09-10T00:00:00.000Z"),
            updatedAt: new Date("2026-09-10T00:00:00.000Z")
          };
          return entry;
        }),
        update: jest.fn(async (args: { data: Record<string, unknown> }) => {
          const nextRev =
            typeof args.data.draftRevision === "object" &&
            args.data.draftRevision !== null &&
            "increment" in args.data.draftRevision
              ? Number(entry?.draftRevision ?? 1) + Number((args.data.draftRevision as { increment: number }).increment)
              : (args.data.draftRevision ?? entry?.draftRevision);
          entry = { ...entry, ...args.data, draftRevision: nextRev, updatedAt: new Date() };
          return { ...entry, reserve, replacements: [] };
        })
      },
      projectNecessaryExpenseReserveCommandReceipt: {
        findUnique: jest.fn(async (args: { where: { idempotencyKey: string } }) =>
          receipts.get(args.where.idempotencyKey) ?? null),
        findMany: jest.fn(async (args: { where: { entryId: { in: string[] }; action: { in: string[] } } }) =>
          [...receipts.values()]
            .filter((r) => args.where.entryId.in.includes(String(r.entryId)) && args.where.action.in.includes(String(r.action)))
            .map((r) => ({ entryId: String(r.entryId) }))
        ),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          receipts.set(String(args.data.idempotencyKey), args.data);
          return args.data;
        })
      },
      operatingFact: { findUnique: jest.fn() },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectNecessaryExpenseReserveReplacement: { create: jest.fn() }
    };
    const prisma = {
      project: tx.project,
      projectAffiliateAssignment: tx.projectAffiliateAssignment,
      projectNecessaryExpenseReserveEntry: tx.projectNecessaryExpenseReserveEntry,
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx))
    };
    const service = new NecessaryExpenseReserveService(
      prisma as never,
      replay as never,
      audit as never
    );
    return { service, tx, receipts, persistedAudit };
  }

  function baseDraft() {
    return {
      projectId: "project-1",
      businessCode: "NER-2026-001",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout" as const,
      title: "收尾整改预留",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "整改通知单",
      entryKind: "establish" as const,
      amountCents: "500000",
      occurredAt: "2026-09-10",
      evidenceFileId: "file-evidence-1",
      evidenceSha256,
      reason: "初次准备",
      idempotencyKey: draftIdempotencyKey
    };
  }

  it("withdraws submitted entry back to draft without mutating frozen payload columns, supports edit + resubmit, and writes receipt + audit", async () => {
    const { service, tx, receipts, persistedAudit } = createHarness();
    const draft = await service.saveDraft(baseDraft(), { userId: "finance-staff-1" });
    const submitted = await service.transition(
      {
        entryId: draft.id,
        action: "submit",
        expectedRevision: draft.revision,
        expectedFingerprint: draft.fingerprint,
        idempotencyKey: submitIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );
    expect(submitted.status).toBe("submitted");

    const withdrawn = await service.withdrawEntry(
      {
        entryId: submitted.id,
        expectedRevision: submitted.revision,
        expectedFingerprint: submitted.fingerprint,
        idempotencyKey: withdrawIdempotencyKey,
        reason: "金额需要核对"
      },
      { userId: "finance-staff-1" }
    );
    expect(withdrawn).toMatchObject({
      status: "draft",
      revision: 1,
      submittedByUserId: null,
      canDeleteDraft: false,
      canWithdraw: false,
      canAbandon: true
    });
    // pol279_entry_guard check: update data MUST ONLY touch status, submittedByUserId, submittedAt
    const withdrawUpdateCall = tx.projectNecessaryExpenseReserveEntry.update.mock.calls[1]![0];
    expect(withdrawUpdateCall.data).toEqual({
      status: "draft",
      submittedByUserId: null,
      submittedAt: null
    });
    expect(receipts.get(withdrawIdempotencyKey)?.action).toBe("withdraw");
    expect(persistedAudit.at(-1)).toMatchObject({
      action: "necessary_expense_reserve.withdraw",
      actorUserId: "finance-staff-1",
      metadata: expect.objectContaining({
        previousStatus: "submitted",
        nextStatus: "draft",
        reason: "金额需要核对"
      })
    });

    // Idempotent replay
    const replayed = await service.withdrawEntry(
      {
        entryId: submitted.id,
        expectedRevision: submitted.revision,
        expectedFingerprint: submitted.fingerprint,
        idempotencyKey: withdrawIdempotencyKey,
        reason: "金额需要核对"
      },
      { userId: "finance-staff-1" }
    );
    expect(replayed).toEqual(withdrawn);

    // Edit withdrawn draft (amount + reason) preserving economic identity key, then resubmit
    const edited = await service.saveDraft(
      {
        ...baseDraft(),
        reserveId: draft.reserveId,
        entryId: draft.id,
        expectedRevision: withdrawn.revision,
        amountCents: "600000",
        reason: "核对后调整金额",
        idempotencyKey: editIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );
    expect(edited).toMatchObject({
      status: "draft",
      revision: 2,
      amountCents: "600000",
      reason: "核对后调整金额"
    });

    const resubmitted = await service.transition(
      {
        entryId: edited.id,
        action: "submit",
        expectedRevision: edited.revision,
        expectedFingerprint: edited.fingerprint,
        idempotencyKey: resubmitIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );
    expect(resubmitted.status).toBe("submitted");
  });

  it("enforces preparer-only 403 and attested/confirmed 409 on withdrawEntry", async () => {
    const { service } = createHarness();
    const draft = await service.saveDraft(baseDraft(), { userId: "finance-staff-1" });
    const submitted = await service.transition(
      {
        entryId: draft.id,
        action: "submit",
        expectedRevision: draft.revision,
        expectedFingerprint: draft.fingerprint,
        idempotencyKey: submitIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );

    // Different finance_accountant or finance_director -> 403
    await expect(
      service.withdrawEntry({ entryId: submitted.id }, { userId: "finance-staff-2" })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.withdrawEntry({ entryId: submitted.id }, { userId: "finance-director-1" })
    ).rejects.toThrow(ForbiddenException);

    // Once attested -> 409
    await service.transition(
      {
        entryId: submitted.id,
        action: "attest",
        expectedRevision: submitted.revision,
        expectedFingerprint: submitted.fingerprint,
        idempotencyKey: attestIdempotencyKey
      },
      { userId: "project-manager-1" }
    );
    await expect(
      service.withdrawEntry({ entryId: submitted.id }, { userId: "finance-staff-1" })
    ).rejects.toThrow(ConflictException);
  });

  it("abandons withdrawn draft or returned-after-attest entry, clearing attested columns and recording receipt + audit", async () => {
    const { service, tx, receipts, persistedAudit } = createHarness();
    const draft = await service.saveDraft(baseDraft(), { userId: "finance-staff-1" });
    const submitted = await service.transition(
      {
        entryId: draft.id,
        action: "submit",
        expectedRevision: draft.revision,
        expectedFingerprint: draft.fingerprint,
        idempotencyKey: submitIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );
    // Cannot abandon while submitted -> 409
    await expect(
      service.abandonEntry({ entryId: submitted.id }, { userId: "finance-staff-1" })
    ).rejects.toThrow(ConflictException);

    // Attest then return -> returned entry has attestedByUserId set; abandoning must clear attested/confirmed fields
    const attested = await service.transition(
      {
        entryId: submitted.id,
        action: "attest",
        expectedRevision: submitted.revision,
        expectedFingerprint: submitted.fingerprint,
        idempotencyKey: attestIdempotencyKey
      },
      { userId: "project-manager-1" }
    );
    const returned = await service.transition(
      {
        entryId: attested.id,
        action: "return",
        expectedRevision: attested.revision,
        expectedFingerprint: attested.fingerprint,
        idempotencyKey: returnIdempotencyKey,
        reason: "资料不全"
      },
      { userId: "finance-director-1" }
    );
    expect(returned.status).toBe("returned");

    // Non-preparer cannot abandon -> 403
    await expect(
      service.abandonEntry({ entryId: returned.id }, { userId: "finance-staff-2" })
    ).rejects.toThrow(ForbiddenException);

    const abandoned = await service.abandonEntry(
      {
        entryId: returned.id,
        expectedRevision: returned.revision,
        expectedFingerprint: returned.fingerprint,
        idempotencyKey: abandonIdempotencyKey,
        reason: "事项取消"
      },
      { userId: "finance-staff-1" }
    );
    expect(abandoned).toMatchObject({
      status: "abandoned",
      attestedByUserId: null,
      confirmedByUserId: null,
      canWithdraw: false,
      canAbandon: false
    });
    const abandonUpdate = tx.projectNecessaryExpenseReserveEntry.update.mock.calls.at(-1)![0];
    expect(abandonUpdate.data).toEqual({
      status: "abandoned",
      attestedByUserId: null,
      attestedAt: null,
      confirmedByUserId: null,
      confirmedAt: null
    });
    expect(receipts.get(abandonIdempotencyKey)?.action).toBe("abandon");
    expect(persistedAudit.at(-1)).toMatchObject({
      action: "necessary_expense_reserve.abandon",
      metadata: expect.objectContaining({
        previousStatus: "returned",
        nextStatus: "abandoned",
        reason: "事项取消"
      })
    });
  });

  it("exposes canWithdraw and canAbandon accurately in getWorkbench", async () => {
    const { service } = createHarness();
    const draft = await service.saveDraft(baseDraft(), { userId: "finance-staff-1" });
    await service.transition(
      {
        entryId: draft.id,
        action: "submit",
        expectedRevision: draft.revision,
        expectedFingerprint: draft.fingerprint,
        idempotencyKey: submitIdempotencyKey
      },
      { userId: "finance-staff-1" }
    );

    const ownerWorkbench = await service.getWorkbench(
      { projectId: "project-1" },
      { userId: "finance-staff-1" }
    );
    expect(ownerWorkbench.reserves[0]?.entries[0]).toMatchObject({
      status: "submitted",
      canWithdraw: true,
      canAbandon: false,
      canDeleteDraft: false
    });

    const otherWorkbench = await service.getWorkbench(
      { projectId: "project-1" },
      { userId: "finance-director-1" }
    );
    expect(otherWorkbench.reserves[0]?.entries[0]).toMatchObject({
      status: "submitted",
      canWithdraw: false,
      canAbandon: false
    });

    await service.withdrawEntry({ entryId: draft.id }, { userId: "finance-staff-1" });
    const afterWithdraw = await service.getWorkbench(
      { projectId: "project-1" },
      { userId: "finance-staff-1" }
    );
    expect(afterWithdraw.reserves[0]?.entries[0]).toMatchObject({
      status: "draft",
      canWithdraw: false,
      canAbandon: true,
      canDeleteDraft: false
    });
  });
});
