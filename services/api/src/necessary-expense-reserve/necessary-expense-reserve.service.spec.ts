import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { translateOperatingLedgerWriteConstraint } from "../operating-ledger/operating-ledger.service";
import { NecessaryExpenseReserveService } from "./necessary-expense-reserve.service";

describe("NecessaryExpenseReserveService public business seam", () => {
  const actorRole = new Map([
    ["finance-staff-1", "finance_accountant"],
    ["project-manager-1", "project_manager"],
    ["finance-director-1", "finance_director"]
  ]);
  const evidenceSha256 = "a".repeat(64);
  const draftIdempotencyKey = "9d7d5846-e391-4e14-8d7d-2d1d9227d164";
  const submitIdempotencyKey = "5cc9a7ee-6d23-4493-890c-84a395bceaad";
  const attestIdempotencyKey = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  const confirmIdempotencyKey = "b026a506-84a5-4cfc-9cb4-d6f6bc7c5c72";

  function createHarness() {
    let reserve: Record<string, unknown> | null = null;
    let entry: Record<string, unknown> | null = null;
    const receipts = new Map<string, Record<string, unknown>>();
    const persistedAudit: Array<Record<string, unknown>> = [];
    const transactionalEffects: string[] = [];
    const transactionStartStatuses: Array<unknown> = [];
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
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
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
        })
      },
      projectNecessaryExpenseReserveEntry: {
        aggregate: jest.fn(async () => ({
          _max: { sequenceNo: entry ? Number(entry.sequenceNo) : null }
        })),
        findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
          if (
            entry &&
            entry.reserveId === args.where.reserveId &&
            entry.entryKind === args.where.entryKind &&
            entry.status === args.where.status
          ) {
            return { id: entry.id };
          }
          return null;
        }),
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
          entry = { ...entry, ...args.data, updatedAt: new Date() };
          return { ...entry, reserve, replacements: [] };
        })
      },
      projectNecessaryExpenseReserveCommandReceipt: {
        findUnique: jest.fn(async (args: { where: { idempotencyKey: string } }) =>
          receipts.get(args.where.idempotencyKey) ?? null),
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
      projectNecessaryExpenseReserveEntry:
        tx.projectNecessaryExpenseReserveEntry,
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => {
        const reserveBefore = reserve ? { ...reserve } : null;
        const entryBefore = entry ? { ...entry } : null;
        const receiptsBefore = new Map(receipts);
        const persistedAuditCount = persistedAudit.length;
        const transactionalEffectCount = transactionalEffects.length;
        transactionStartStatuses.push(entry?.status ?? null);
        try {
          return await work(tx);
        } catch (error) {
          reserve = reserveBefore;
          entry = entryBefore;
          receipts.clear();
          for (const [key, value] of receiptsBefore) receipts.set(key, value);
          persistedAudit.splice(persistedAuditCount);
          transactionalEffects.splice(transactionalEffectCount);
          throw error;
        }
      })
    };
    return {
      service: new NecessaryExpenseReserveService(
        prisma as never,
        replay as never,
        audit as never
      ),
      prisma,
      tx,
      replay,
      receipts,
      persistedAudit,
      transactionalEffects,
      transactionStartStatuses,
      currentEntry: () => entry
    };
  }

  async function prepareAttestedEntry(harness: ReturnType<typeof createHarness>) {
    const created = await harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "必要准备-嵌套序列化冲突",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout",
      title: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "经确认仍需完成的法定收尾资料",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "B",
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "首次建立必要准备",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });
    await harness.service.transition({
      entryId: String(created.id),
      action: "submit",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: submitIdempotencyKey
    }, { userId: "finance-staff-1" });
    await harness.service.transition({
      entryId: String(created.id),
      action: "attest",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: attestIdempotencyKey
    }, { userId: "project-manager-1" });
    return created;
  }

  it.each([
    { code: "P2010", meta: { code: "23514" } },
    { message: "Unknown query error: SQLSTATE 23514 POL-279 capacity guard" }
  ])("maps shared-lock capacity conflicts to HTTP 409 without retry", async (error) => {
    const harness = createHarness();
    harness.prisma.$transaction.mockRejectedValueOnce(error);
    const service = harness.service as unknown as {
      serializable(work: () => Promise<unknown>): Promise<unknown>;
    };
    const result = service.serializable(async () => undefined);
    await expect(result).rejects.toBeInstanceOf(ConflictException);
    await expect(result).rejects.toMatchObject({ status: 409 });
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("preserves the trusted remaining-capacity reason while mapping it to HTTP 409", async () => {
    const harness = createHarness();
    harness.prisma.$transaction.mockRejectedValueOnce({
      code: "P2010",
      meta: {
        code: "23514",
        message:
          "POL-279 release or reversal exceeds remaining reserve capacity"
      }
    });
    const service = harness.service as unknown as {
      serializable(work: () => Promise<unknown>): Promise<unknown>;
    };
    const result = service.serializable(async () => undefined);
    await expect(result).rejects.toBeInstanceOf(ConflictException);
    await expect(result).rejects.toMatchObject({
      status: 409,
      message: "释放或技术冲销金额超过当前剩余预留额度，请刷新核对"
    });
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    { code: "P2034" },
    { code: "P2010", meta: { code: "40001", message: "could not serialize access" } },
    { code: "P2010", meta: { code: "40P01", message: "deadlock detected" } },
    { code: "40P01", message: "deadlock detected" }
  ])("retries a shared-lock serialization failure once with a fresh transaction", async (error) => {
    const harness = createHarness();
    harness.prisma.$transaction.mockRejectedValueOnce(error);
    const service = harness.service as unknown as {
      serializable(work: () => Promise<string>): Promise<string>;
    };
    await expect(service.serializable(async () => "retried"))
      .resolves.toBe("retried");
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    { code: "40001" },
    new Prisma.PrismaClientKnownRequestError("Raw query failed", {
      code: "P2010",
      clientVersion: "5.22.0",
      meta: { code: "40001", database_error: "SQLSTATE 40001" }
    })
  ])("retries the public confirmation once and rolls back its first nested 40001", async (databaseError) => {
    const harness = createHarness();
    const created = await prepareAttestedEntry(harness);
    const transactionStartIndex = harness.transactionStartStatuses.length;
    harness.replay.appendConfirmedSourceIfEnabledInTransaction
      .mockImplementationOnce(async () => {
        harness.transactionalEffects.push("rolled-back-ledger-write");
        await translateOperatingLedgerWriteConstraint(Promise.reject(databaseError));
      })
      .mockImplementationOnce(async () => {
        harness.transactionalEffects.push("committed-ledger-write");
        return { id: "fact-1" };
      });

    const command = {
      entryId: String(created.id),
      action: "confirm" as const,
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: confirmIdempotencyKey
    };
    const confirmed = await harness.service.transition(
      command,
      { userId: "finance-director-1" }
    );

    expect(confirmed.status).toBe("confirmed");
    expect(harness.transactionStartStatuses.slice(transactionStartIndex)).toEqual([
      "attested",
      "attested"
    ]);
    expect(harness.transactionalEffects).toEqual(["committed-ledger-write"]);
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.receipts.size).toBe(4);
    expect(harness.persistedAudit.filter(({ action }) =>
      action === "necessary_expense_reserve.confirm")).toHaveLength(1);
    expect(harness.tx.projectNecessaryExpenseReserveReplacement.create).not.toHaveBeenCalled();

    await expect(harness.service.transition(
      command,
      { userId: "finance-director-1" }
    )).resolves.toEqual(confirmed);
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.receipts.size).toBe(4);
    expect(harness.persistedAudit.filter(({ action }) =>
      action === "necessary_expense_reserve.confirm")).toHaveLength(1);
  });

  it("rolls back both public confirmation attempts after repeated nested 40001 errors", async () => {
    const harness = createHarness();
    const created = await prepareAttestedEntry(harness);
    const transactionStartIndex = harness.transactionStartStatuses.length;
    harness.replay.appendConfirmedSourceIfEnabledInTransaction.mockImplementation(async () => {
      harness.transactionalEffects.push("rolled-back-ledger-write");
      await translateOperatingLedgerWriteConstraint(Promise.reject({ code: "40001" }));
    });

    const result = harness.service.transition({
      entryId: String(created.id),
      action: "confirm",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: confirmIdempotencyKey
    }, { userId: "finance-director-1" });

    await expect(result).rejects.toMatchObject({
      status: 409,
      message: "必要准备并发或容量校验冲突，请刷新后重试"
    });
    expect(harness.transactionStartStatuses.slice(transactionStartIndex)).toEqual([
      "attested",
      "attested"
    ]);
    expect(harness.currentEntry()?.status).toBe("attested");
    expect(harness.transactionalEffects).toEqual([]);
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.receipts.size).toBe(3);
    expect(harness.persistedAudit.filter(({ action }) =>
      action === "necessary_expense_reserve.confirm")).toHaveLength(0);
    expect(harness.tx.projectNecessaryExpenseReserveReplacement.create).not.toHaveBeenCalled();
  });

  it("maps a repeated shared-lock deadlock to HTTP 409 after the single retry", async () => {
    const harness = createHarness();
    const error = { code: "40P01", message: "deadlock detected" };
    harness.prisma.$transaction
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error);
    const service = harness.service as unknown as {
      serializable(work: () => Promise<unknown>): Promise<unknown>;
    };
    const result = service.serializable(async () => undefined);
    await expect(result).rejects.toBeInstanceOf(ConflictException);
    await expect(result).rejects.toMatchObject({ status: 409 });
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("creates, reads, submits, independently attests and confirms in one transaction seam", async () => {
    const harness = createHarness();
    const draft = {
      projectId: "project-1",
      businessCode: "必要准备-001",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout" as const,
      title: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "经确认仍需完成的法定收尾资料",
      entryKind: "establish" as const,
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "B" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "首次建立必要准备",
      idempotencyKey: draftIdempotencyKey
    };

    const created = await harness.service.saveDraft(draft, { userId: "finance-staff-1" });
    const repeatedCreate = await harness.service.saveDraft(draft, { userId: "finance-staff-1" });
    expect(repeatedCreate).toEqual(created);
    expect(harness.tx.projectNecessaryExpenseReserveEntry.create).toHaveBeenCalledTimes(1);

    const capabilities = await harness.service.getCapabilities(
      "project-1",
      { userId: "finance-staff-1" }
    );
    expect(capabilities).toEqual(expect.objectContaining({
      read: true,
      prepare: true,
      submit: true,
      attest: false,
      confirm: false
    }));

    const workbench = await harness.service.getWorkbench(
      { projectId: "project-1" },
      { userId: "finance-staff-1" }
    );
    expect(workbench.reserves[0]).toEqual(expect.objectContaining({
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256
    }));

    const submitted = await harness.service.transition({
      entryId: String(created.id),
      action: "submit",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: submitIdempotencyKey
    }, { userId: "finance-staff-1" });
    expect(submitted.status).toBe("submitted");
    expect(harness.currentEntry()?.payloadSnapshot).toEqual(expect.objectContaining({
      schema: "project_necessary_expense_reserve_entry/V1",
      evidenceSha256
    }));

    const attested = await harness.service.transition({
      entryId: String(created.id),
      action: "attest",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: attestIdempotencyKey
    }, { userId: "project-manager-1" });
    expect(attested.status).toBe("attested");

    const confirmed = await harness.service.transition({
      entryId: String(created.id),
      action: "confirm",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: confirmIdempotencyKey
    }, { userId: "finance-director-1" });
    expect(confirmed.status).toBe("confirmed");
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
      harness.tx,
      expect.objectContaining({
        projectId: "project-1",
        sourceType: "project_necessary_expense_reserve_entry",
        sourceBusinessId: created.id
      }),
      "finance-director-1"
    );

    const repeatedConfirm = await harness.service.transition({
      entryId: String(created.id),
      action: "confirm",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: confirmIdempotencyKey
    }, { userId: "finance-director-1" });
    expect(repeatedConfirm).toEqual(confirmed);
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
    expect(harness.receipts.size).toBe(4);
  });

  it("fails closed when a transition idempotency key is replayed with another action", async () => {
    const harness = createHarness();
    const created = await harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "必要准备-002",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout",
      title: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "经确认仍需完成的法定收尾资料",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "首次建立必要准备",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });
    await harness.service.transition({
      entryId: String(created.id),
      action: "submit",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: submitIdempotencyKey
    }, { userId: "finance-staff-1" });

    await expect(harness.service.transition({
      entryId: String(created.id),
      action: "return",
      expectedRevision: 1,
      expectedFingerprint: String(created.fingerprint),
      idempotencyKey: submitIdempotencyKey,
      reason: "恶意复用幂等键"
    }, { userId: "finance-director-1" })).rejects.toBeInstanceOf(ConflictException);
  });

  it("does not apply positive-entry duplicate guards to append-only releases", async () => {
    const harness = createHarness();
    const service = harness.service as unknown as {
      assertConfirmableSource(tx: unknown, entry: unknown): Promise<void>;
    };
    await expect(service.assertConfirmableSource(harness.tx, {
      reserve: {
        id: "c39f87da-8015-4241-8bbe-025903a11bb3",
        projectId: "project-1",
        businessCode: "必要准备-释放-001",
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        reasonKind: "mandatory_closeout",
        title: "项目收尾资料整理",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: evidenceSha256,
        basisSummary: "正式扣减已经替代原必要准备"
      },
      id: "a81b1c41-6d8d-42c5-8574-5b55b92822de",
      entryKind: "release",
      adjustsEntryId: "2a98a151-3ed3-47dd-85d7-af3681d5e19c",
      amountCents: 120000n,
      occurredAt: new Date("2026-09-01T00:00:00.000Z"),
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "正式影响已替代必要准备",
      idempotencyKey: "ca5af90d-05e5-43cc-85f5-222f10557969",
      draftRevision: 1,
      payloadSnapshot: { replacementImpacts: [] },
      replacements: []
    })).resolves.toBeUndefined();
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(harness.tx.$queryRaw.mock.calls[0]?.[0].strings?.join("?")).toContain('FROM "Project"');
  });

  it("blocks a positive entry when a confirmed necessary reserve already uses the evidence", async () => {
    const harness = createHarness();
    harness.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "project-1" }])
      .mockResolvedValueOnce([{ duplicateExists: false }])
      .mockResolvedValueOnce([{ id: "existing-impact" }]);
    const service = harness.service as unknown as {
      assertConfirmableSource(tx: unknown, entry: unknown): Promise<void>;
    };
    await expect(service.assertConfirmableSource(harness.tx, {
      reserve: {
        id: "c39f87da-8015-4241-8bbe-025903a11bb3",
        projectId: "project-1",
        businessCode: "必要准备-证据去重-001",
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        reasonKind: "mandatory_closeout",
        title: "项目收尾资料整理",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: "b".repeat(64),
        basisSummary: "同证据不得重复形成限制",
        economicIdentityKey: "c".repeat(64)
      },
      id: "a81b1c41-6d8d-42c5-8574-5b55b92822de",
      entryKind: "establish",
      adjustsEntryId: null,
      amountCents: 120000n,
      occurredAt: new Date("2026-09-01T00:00:00.000Z"),
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "建立必要准备",
      idempotencyKey: "ca5af90d-05e5-43cc-85f5-222f10557969",
      draftRevision: 1,
      payloadSnapshot: { replacementImpacts: [] },
      replacements: []
    })).rejects.toThrow(/重复入账已拦截/u);
    const duplicateQuery = harness.tx.$queryRaw.mock.calls[2]?.[0] as { strings?: readonly string[] };
    const duplicateSql = duplicateQuery.strings?.join("?") ?? "";
    expect(duplicateSql).toContain(
      "fact.\"basisSnapshot\" ->> 'evidenceSha256'"
    );
    expect(duplicateSql).toMatch(
      /impact\."impactSnapshot" ->> 'economicIdentityKey' = \?\s+AND NOT \([\s\S]*?impact\."impactSnapshot" ->> 'reserveId' = \?[\s\S]*?OR \(\s+fact\."sourceType" = \?[\s\S]*?fact\."basisSnapshot" ->> 'evidenceSha256' = \?/u
    );
  });

  it("rejects a draft update that tries to rewrite entry kind", async () => {
    const harness = createHarness();
    const baseDraft = {
      projectId: "project-1",
      businessCode: "必要准备-003",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout" as const,
      title: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "经确认仍需完成的法定收尾资料",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "首次建立必要准备"
    };
    const created = await harness.service.saveDraft({
      ...baseDraft,
      entryKind: "establish",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    await expect(harness.service.saveDraft({
      ...baseDraft,
      reserveId: String(created.reserveId),
      entryId: String(created.id),
      entryKind: "increase",
      expectedRevision: 1,
      idempotencyKey: "3bde4be6-d966-424f-9b8d-0e608a0412e3"
    }, { userId: "finance-staff-1" })).rejects.toThrow(
      "必要准备分录类型与精确调整目标创建后不可改写"
    );
  });

  it("rejects an increase until the reserve establishment is confirmed", async () => {
    const harness = createHarness();
    const baseDraft = {
      projectId: "project-1",
      businessCode: "必要准备-004",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout" as const,
      title: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "经确认仍需完成的法定收尾资料",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      reason: "必要准备变化"
    };
    const established = await harness.service.saveDraft({
      ...baseDraft,
      entryKind: "establish",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    await expect(harness.service.saveDraft({
      ...baseDraft,
      reserveId: String(established.reserveId),
      entryKind: "increase",
      idempotencyKey: "ae20fda4-06c9-4c9c-a84e-d3d958620eab"
    }, { userId: "finance-staff-1" })).rejects.toThrow(
      "必要准备建立分录确认后才能追加增加"
    );
  });

  it("pre-resolves self_operated_anchor before SERIALIZABLE tx so lockEconomicIdentity stays first and blocks construction_enterprise holder", async () => {
    const harness = createHarness();
    const txOrder: string[] = [];
    const preTxProjectFindUnique = jest.fn().mockResolvedValue({ contractingMode: "self_operated" });
    const preTxAnchorFindFirst = jest.fn().mockResolvedValue({ id: "anchor-self-1" });
    const prismaWithPre = harness.prisma as unknown as Record<string, unknown>;
    prismaWithPre.project = { findUnique: preTxProjectFindUnique };
    prismaWithPre.projectAffiliateAssignment = { findFirst: preTxAnchorFindFirst };

    harness.tx.$executeRaw.mockImplementation(async () => {
      txOrder.push("lockEconomicIdentity");
      return 1;
    });
    harness.tx.project.findUnique.mockImplementation(async () => {
      txOrder.push("tx.project.findUnique");
      return {
        isActive: true,
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
        contractingMode: "self_operated"
      };
    });
    harness.tx.projectAffiliateAssignment.findFirst.mockResolvedValue({
      id: "anchor-self-1",
      assignmentKind: "self_operated_anchor",
      businessPartyVersionId: "company-gc-v1",
      affiliateNameSnapshot: "我方总包公司",
      affiliateCreditCodeSnapshot: "91310000GC"
    });
    harness.tx.projectParticipatingCompany.findFirst.mockResolvedValue({ id: "ppc-1" });

    const created = await harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "必要准备-自营-001",
      fundHolderKind: "participating_company",
      fundHolderId: "company-gc-1",
      reasonKind: "mandatory_closeout",
      title: "自营项目必要费用准备",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "自营项目法定收尾资料",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-evidence-1",
      evidenceSha256,
      reason: "自营建立必要准备",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    expect(created.reserveId).toBeTruthy();
    expect(preTxProjectFindUnique).toHaveBeenCalledTimes(1);
    expect(preTxAnchorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: "project-1", assignmentKind: "self_operated_anchor", endedAt: null }
      })
    );
    expect(txOrder[0]).toBe("lockEconomicIdentity");

    await expect(harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "必要准备-自营-002",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      reasonKind: "mandatory_closeout",
      title: "非法施工企业持有人",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      basisSummary: "非法测试",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-evidence-1",
      evidenceSha256,
      reason: "非法测试",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    }, { userId: "finance-staff-1" })).rejects.toThrow("自营总包项目无外部施工企业");
  });

  it("enforces authoritative shared-domain workflow guards for edit, withdraw, and abandon (#920)", async () => {
    const { assertNecessaryExpenseReserveWorkflowAction } = await import("./necessary-expense-reserve.domain");

    expect(
      assertNecessaryExpenseReserveWorkflowAction({
        action: "withdraw",
        status: "submitted",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["finance_accountant"]
      })
    ).toBe("draft");
    expect(() =>
      assertNecessaryExpenseReserveWorkflowAction({
        action: "withdraw",
        status: "attested",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["finance_accountant"]
      })
    ).toThrow("该必要准备分录已进入复核或确认状态，不可撤回");
    expect(() =>
      assertNecessaryExpenseReserveWorkflowAction({
        action: "abandon",
        status: "submitted",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["finance_accountant"]
      })
    ).toThrow("仅草稿或已退回状态的必要准备分录可以放弃");
    expect(() =>
      assertNecessaryExpenseReserveWorkflowAction({
        action: "edit",
        status: "draft",
        preparedByUserId: "u-prep",
        actorUserId: "u-other",
        actorRoles: ["finance_accountant"]
      })
    ).toThrow("必要准备草稿只能由原准备人继续修改");
    expect(() =>
      assertNecessaryExpenseReserveWorkflowAction({
        action: "abandon",
        status: "draft",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["project_manager"]
      })
    ).toThrow("当前岗位不能执行该必要准备动作");
  });
});
