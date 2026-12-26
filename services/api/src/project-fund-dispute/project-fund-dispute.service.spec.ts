import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { translateOperatingLedgerWriteConstraint } from "../operating-ledger/operating-ledger.service";
import { ProjectFundDisputeService } from "./project-fund-dispute.service";

describe("ProjectFundDisputeService public business seam", () => {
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
    let dispute: Record<string, unknown> | null = null;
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
    const clearingReconciliation = {
      readProjectFundDisputeDuplicateInTransaction: jest.fn().mockResolvedValue("none")
    };
    const files = {
      assertCanDownloadFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("duplicateExists")) return [{ duplicateExists: false }];
        if (sql.includes("OperatingImpactEntry")) return [];
        return [{ id: "locked" }];
      }),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn(async (args: { where: { userId: string } }): Promise<Array<{ positionId: string; projectId: string | null }>> => [{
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
          contentSha256: evidenceSha256,
          storageStatus: "active"
        })
      },
      projectFundDispute: {
        findUnique: jest.fn(async () => dispute),
        findMany: jest.fn(async () => dispute ? [{
          ...dispute,
          entries: entry ? [{ ...entry, replacements: [] }] : []
        }] : []),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          dispute = {
            ...args.data,
            createdAt: new Date("2026-09-10T00:00:00.000Z"),
            updatedAt: new Date("2026-09-10T00:00:00.000Z")
          };
          return dispute;
        })
      },
      projectFundDisputeEntry: {
        aggregate: jest.fn(async () => ({
          _max: { sequenceNo: entry ? Number(entry.sequenceNo) : null }
        })),
        findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
          if (
            entry &&
            entry.disputeId === args.where.disputeId &&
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
          return { ...entry, dispute, replacements: [] };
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
          return { ...entry, dispute, replacements: [] };
        })
      },
      projectFundDisputeCommandReceipt: {
        findUnique: jest.fn(async (args: { where: { idempotencyKey: string } }) =>
          receipts.get(args.where.idempotencyKey) ?? null),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          receipts.set(String(args.data.idempotencyKey), args.data);
          return args.data;
        })
      },
      operatingFact: { findUnique: jest.fn() },
      operatingImpactEntry: { findMany: jest.fn().mockResolvedValue([]) },
      projectFundDisputeReplacement: { create: jest.fn() }
    };
    const prisma = {
      projectFundDisputeEntry: tx.projectFundDisputeEntry,
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => {
        const disputeBefore = dispute ? { ...dispute } : null;
        const entryBefore = entry ? { ...entry } : null;
        const receiptsBefore = new Map(receipts);
        const persistedAuditCount = persistedAudit.length;
        const transactionalEffectCount = transactionalEffects.length;
        transactionStartStatuses.push(entry?.status ?? null);
        try {
          return await work(tx);
        } catch (error) {
          dispute = disputeBefore;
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
      service: new ProjectFundDisputeService(
        prisma as never,
        replay as never,
        audit as never,
        clearingReconciliation as never,
        files as never
      ),
      tx,
      replay,
      clearingReconciliation,
      files,
      prisma,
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
      businessCode: "争议资金-嵌套序列化冲突",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream",
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "经确认仍需完成的法定收尾资料",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "B",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "首次建立争议资金",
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

  it("creates, reads, submits, independently attests and confirms in one transaction seam", async () => {
    const harness = createHarness();
    const draft = {
      projectId: "project-1",
      businessCode: "争议资金-001",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream" as const,
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "经确认仍需完成的法定收尾资料",
      entryKind: "establish" as const,
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "B" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "首次建立争议资金",
      idempotencyKey: draftIdempotencyKey
    };

    const created = await harness.service.saveDraft(draft, { userId: "finance-staff-1" });
    expect(harness.files.assertCanDownloadFile).toHaveBeenCalledWith(
      harness.tx,
      "file-1",
      "finance-staff-1"
    );
    const repeatedCreate = await harness.service.saveDraft(draft, { userId: "finance-staff-1" });
    expect(repeatedCreate).toEqual(created);
    expect(harness.tx.projectFundDisputeEntry.create).toHaveBeenCalledTimes(1);

    const workbench = await harness.service.getWorkbench(
      { projectId: "project-1" },
      { userId: "finance-staff-1" }
    );
    expect(workbench.disputes[0]).toEqual(expect.objectContaining({
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256
    }));
    expect(workbench.capabilities).toEqual(expect.objectContaining({
      read: true,
      prepare: true,
      submit: true,
      attest: false,
      confirm: false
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
      schema: "project_fund_dispute_entry/V1",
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
        sourceType: "project_fund_dispute_entry",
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
      businessCode: "争议资金-002",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream",
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "经确认仍需完成的法定收尾资料",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "首次建立争议资金",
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

  it("rejects a private evidence file before binding when the canonical ACL denies it", async () => {
    const harness = createHarness();
    harness.files.assertCanDownloadFile.mockRejectedValueOnce(
      new ForbiddenException("当前账号无权下载该资料")
    );

    await expect(harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "争议资金-跨项目文件",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream",
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "禁止跨项目证据绑定",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-foreign-project",
      evidenceSha256,
      disputeSummary: "跨项目读取尝试",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" })).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(harness.tx.projectFundDisputeEntry.create).not.toHaveBeenCalled();
  });

  it("returns a 400 for an unknown action before permission lookup", async () => {
    const harness = createHarness();
    await expect(harness.service.transition({
      entryId: "entry-1",
      action: "unknown" as never,
      expectedRevision: 1,
      expectedFingerprint: "a".repeat(64),
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" })).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { code: "P2010", meta: { code: "23514" } },
    { message: "Unknown query error: SQLSTATE 23514 POL-280 capacity guard" }
  ])("maps database capacity conflicts to HTTP 409 without retry", async (error) => {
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

  it.each([
    { code: "P2034" },
    { code: "P2010", meta: { code: "40001", message: "could not serialize access" } },
    { code: "P2010", meta: { code: "40P01", message: "deadlock detected" } },
    { code: "40P01", message: "deadlock detected" }
  ])("retries a serialization failure once with a fresh transaction", async (error) => {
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
      action === "project_fund_dispute.confirm")).toHaveLength(1);
    expect(harness.tx.projectFundDisputeReplacement.create).not.toHaveBeenCalled();

    await expect(harness.service.transition(
      command,
      { userId: "finance-director-1" }
    )).resolves.toEqual(confirmed);
    expect(harness.replay.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.receipts.size).toBe(4);
    expect(harness.persistedAudit.filter(({ action }) =>
      action === "project_fund_dispute.confirm")).toHaveLength(1);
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
      message: "争议资金并发或容量校验冲突，请刷新后重试"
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
      action === "project_fund_dispute.confirm")).toHaveLength(0);
    expect(harness.tx.projectFundDisputeReplacement.create).not.toHaveBeenCalled();
  });

  it("maps a repeated deadlock to HTTP 409 after the single retry", async () => {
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

  it("does not apply positive-entry duplicate guards to append-only releases", async () => {
    const harness = createHarness();
    const service = harness.service as unknown as {
      assertConfirmableSource(
        tx: unknown,
        entry: unknown,
        actorUserId: string
      ): Promise<void>;
    };
    await expect(service.assertConfirmableSource(harness.tx, {
      dispute: {
        id: "c39f87da-8015-4241-8bbe-025903a11bb3",
        projectId: "project-1",
        businessCode: "争议资金-释放-001",
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        disputeKind: "upstream",
        counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: evidenceSha256,
        referenceCode: "正式扣减已经替代原争议资金"
      },
      id: "a81b1c41-6d8d-42c5-8574-5b55b92822de",
      entryKind: "release",
      adjustsEntryId: "2a98a151-3ed3-47dd-85d7-af3681d5e19c",
      amountCents: 120000n,
      occurredAt: new Date("2026-09-01T00:00:00.000Z"),
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "正式影响已替代争议资金",
      resolutionBasisSummary: "争议已由正式结果解决",
      idempotencyKey: "ca5af90d-05e5-43cc-85f5-222f10557969",
      draftRevision: 1,
      payloadSnapshot: { replacementImpacts: [] },
      replacements: []
    }, "finance-director-1")).resolves.toBeUndefined();
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(harness.tx.$queryRaw.mock.calls[0]?.[0].strings?.join("?")).toContain('FROM "Project"');
  });

  it("blocks a positive entry when an active formal source already uses the evidence", async () => {
    const harness = createHarness();
    harness.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "project-1" }])
      .mockResolvedValueOnce([{ duplicateExists: false }])
      .mockResolvedValueOnce([{ duplicateExists: true }]);
    const service = harness.service as unknown as {
      assertConfirmableSource(
        tx: unknown,
        entry: unknown,
        actorUserId: string
      ): Promise<void>;
    };
    await expect(service.assertConfirmableSource(harness.tx, {
      dispute: {
        id: "c39f87da-8015-4241-8bbe-025903a11bb3",
        projectId: "project-1",
        businessCode: "争议资金-证据去重-001",
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        disputeKind: "upstream",
        counterpartyKind: "owner",
        counterpartyId: "owner-1",
        counterpartyNameSnapshot: "项目收尾资料整理",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: "b".repeat(64),
        referenceCode: "同证据不得重复形成限制",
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
      disputeSummary: "建立争议资金",
      idempotencyKey: "ca5af90d-05e5-43cc-85f5-222f10557969",
      draftRevision: 1,
      payloadSnapshot: { replacementImpacts: [] },
      replacements: []
    }, "finance-director-1")).rejects.toThrow(/重复入账已拦截/u);
    const duplicateQuery = harness.tx.$queryRaw.mock.calls[2]?.[0] as { strings?: readonly string[] };
    const duplicateSql = duplicateQuery.strings?.join("?") ?? "";
    expect(duplicateSql).toContain(
      "fact.\"basisSnapshot\" ->> 'evidenceSha256'"
    );
    expect(duplicateSql).toContain("jsonb_path_exists");
    expect(duplicateSql).toContain("construction_enterprise_funds_freeze");
  });

  it("blocks a positive entry through the formal #275 reconciliation reader seam", async () => {
    const harness = createHarness();
    harness.clearingReconciliation.readProjectFundDisputeDuplicateInTransaction
      .mockResolvedValueOnce("active");
    const service = harness.service as unknown as {
      assertConfirmableSource(
        tx: unknown,
        entry: unknown,
        actorUserId: string
      ): Promise<void>;
    };
    await expect(service.assertConfirmableSource(harness.tx, {
      dispute: {
        id: "c39f87da-8015-4241-8bbe-025903a11bb3",
        projectId: "project-1",
        businessCode: "争议资金-清分去重-001",
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        disputeKind: "upstream",
        counterpartyKind: "owner",
        counterpartyId: "owner-1",
        counterpartyNameSnapshot: "项目收尾资料整理",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: "b".repeat(64),
        referenceCode: "正式待核对事项",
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
      disputeSummary: "建立争议资金",
      idempotencyKey: "ca5af90d-05e5-43cc-85f5-222f10557969",
      draftRevision: 1,
      payloadSnapshot: { replacementImpacts: [] },
      replacements: []
    }, "finance-director-1")).rejects.toThrow(/重复入账已拦截/u);
    expect(
      harness.clearingReconciliation
        .readProjectFundDisputeDuplicateInTransaction
    ).toHaveBeenCalledWith(harness.tx, {
      projectId: "project-1",
      constructionEnterpriseAssignmentId: "assignment-1",
      basisBusinessIdOrEvidenceSha256: "b".repeat(64),
      evidenceSha256
    });
  });

  it("rejects a draft update that tries to rewrite entry kind", async () => {
    const harness = createHarness();
    const baseDraft = {
      projectId: "project-1",
      businessCode: "争议资金-003",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream" as const,
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "经确认仍需完成的法定收尾资料",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "首次建立争议资金"
    };
    const created = await harness.service.saveDraft({
      ...baseDraft,
      entryKind: "establish",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    await expect(harness.service.saveDraft({
      ...baseDraft,
      disputeId: String(created.disputeId),
      entryId: String(created.id),
      entryKind: "increase",
      expectedRevision: 1,
      idempotencyKey: "3bde4be6-d966-424f-9b8d-0e608a0412e3"
    }, { userId: "finance-staff-1" })).rejects.toThrow(
      "争议资金分录类型与精确调整目标创建后不可改写"
    );
  });

  it("rejects an increase until the dispute establishment is confirmed", async () => {
    const harness = createHarness();
    const baseDraft = {
      projectId: "project-1",
      businessCode: "争议资金-004",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise" as const,
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream" as const,
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "项目收尾资料整理",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "经确认仍需完成的法定收尾资料",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A" as const,
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "争议资金变化"
    };
    const established = await harness.service.saveDraft({
      ...baseDraft,
      entryKind: "establish",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    await expect(harness.service.saveDraft({
      ...baseDraft,
      disputeId: String(established.disputeId),
      entryKind: "increase",
      idempotencyKey: "ae20fda4-06c9-4c9c-a84e-d3d958620eab"
    }, { userId: "finance-staff-1" })).rejects.toThrow(
      "争议资金建立分录确认后才能追加增加"
    );
  });

  it("blocks confirm when a finance_director is also the preparer, submitter, or attestor, and blocks super_admin dual-role writes", async () => {
    for (const conflictCase of ["preparer", "submitter", "attestor"] as const) {
      const harness = createHarness();
      harness.tx.userPosition.findMany.mockImplementation(async (args: { where: { userId: string } }) => {
        if (args.where.userId === "director-dual") {
          return [{ positionId: "pos-fin-dir", projectId: "project-1" }, { positionId: "pos-pm", projectId: "project-1" }];
        }
        return [{ positionId: args.where.userId, projectId: "project-1" }];
      });
      harness.tx.position.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.map((id) => ({
          id,
          key: id === "pos-fin-dir" ? "finance_director" : id === "pos-pm" ? "project_manager" : actorRole.get(id)
        }))
      );
      const created = await harness.service.saveDraft({
        projectId: "project-1",
        businessCode: `争议资金-SOD-${conflictCase}`,
        affiliateAssignmentId: "assignment-1",
        fundHolderKind: "construction_enterprise",
        fundHolderId: "affiliate-version-1",
        disputeKind: "upstream",
        counterpartyKind: "owner",
        counterpartyId: "owner-1",
        counterpartyNameSnapshot: "收尾方",
        basisKind: "written_evidence",
        basisBusinessIdOrEvidenceSha256: evidenceSha256,
        referenceCode: "依据编号",
        entryKind: "establish",
        amountCents: "120000",
        occurredAt: "2026-09-01",
        evidenceLevel: "B",
        evidenceFileId: "file-1",
        evidenceSha256,
        disputeSummary: "SoD 测试",
        idempotencyKey: draftIdempotencyKey
      }, { userId: conflictCase === "preparer" ? "director-dual" : "finance-staff-1" });
      await harness.service.transition({
        entryId: String(created.id),
        action: "submit",
        expectedRevision: 1,
        expectedFingerprint: String(created.fingerprint),
        idempotencyKey: submitIdempotencyKey
      }, { userId: conflictCase === "submitter" ? "director-dual" : "finance-staff-1" });
      await harness.service.transition({
        entryId: String(created.id),
        action: "attest",
        expectedRevision: 1,
        expectedFingerprint: String(created.fingerprint),
        idempotencyKey: attestIdempotencyKey
      }, { userId: conflictCase === "attestor" ? "director-dual" : "project-manager-1" });

      await expect(harness.service.transition({
        entryId: String(created.id),
        action: "confirm",
        expectedRevision: 1,
        expectedFingerprint: String(created.fingerprint),
        idempotencyKey: confirmIdempotencyKey
      }, { userId: "director-dual" })).rejects.toThrow("争议资金确认人不能与准备人、提交人或见证人为同一人");
    }

    const adminHarness = createHarness();
    adminHarness.tx.userPosition.findMany.mockResolvedValue([
      { positionId: "pos-sa", projectId: null },
      { positionId: "pos-fd", projectId: "project-1" }
    ]);
    adminHarness.tx.position.findMany.mockResolvedValue([
      { id: "pos-sa", key: "super_admin" },
      { id: "pos-fd", key: "finance_director" }
    ]);
    await expect(adminHarness.service.saveDraft({
      projectId: "project-1",
      businessCode: "争议资金-SA",
      affiliateAssignmentId: "assignment-1",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      disputeKind: "upstream",
      counterpartyKind: "owner",
      counterpartyId: "owner-1",
      counterpartyNameSnapshot: "收尾方",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      referenceCode: "依据编号",
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "B",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "SA 拦截",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "sa-dual" })).rejects.toThrow(ForbiddenException);
  });

  it("enriches workbench disputes with custodianCompanyName, handlerName, createdAt, and updatedAt", async () => {
    const harness = createHarness();
    const tx = harness.tx as Record<string, unknown>;
    harness.tx.userPosition.findMany.mockResolvedValue([{ positionId: "pos-fd", projectId: "project-1" }]);
    harness.tx.position.findMany.mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]);
    tx.projectFundDispute = {
      ...(tx.projectFundDispute as Record<string, unknown>),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "disp-1",
          projectId: "project-1",
          businessCode: "ZY-2026-001",
          affiliateNameSnapshot: "施工企业A",
          fundHolderKind: "participating_company",
          fundHolderId: "co-1",
          disputeKind: "downstream",
          counterpartyKind: "downstream_counterparty",
          counterpartyId: "cp-1",
          counterpartyNameSnapshot: "成都劳务分包公司",
          basisKind: "written_evidence",
          basisBusinessIdOrEvidenceSha256: evidenceSha256,
          referenceCode: "REF-001",
          createdByUserId: "u-creator",
          createdAt: new Date("2026-12-14T01:00:00.000Z"),
          updatedAt: new Date("2026-12-15T01:00:00.000Z"),
          entries: [
            {
              id: "entry-1",
              disputeId: "disp-1",
              sequenceNo: 1,
              draftRevision: 1,
              entryKind: "establish",
              adjustsEntryId: null,
              amountCents: 120_000n,
              occurredAt: new Date("2026-12-14T00:00:00.000Z"),
              disputeSummary: "质量扣款争议暂冻结",
              resolutionBasisSummary: null,
              evidenceLevel: "B",
              evidenceFileId: "file-1",
              evidenceSha256,
              status: "confirmed",
              fingerprint: "f".repeat(64),
              preparedByUserId: "u-prep",
              submittedByUserId: "u-prep",
              attestedByUserId: null,
              confirmedByUserId: "u-conf",
              confirmedAt: new Date("2026-12-15T00:00:00.000Z"),
              returnReason: null,
              createdAt: new Date("2026-12-14T02:00:00.000Z"),
              replacements: []
            }
          ]
        }
      ])
    };
    tx.user = {
      ...(tx.user as Record<string, unknown>),
      findMany: jest.fn().mockResolvedValue([
        { id: "u-creator", name: "创建人甲" },
        { id: "u-prep", name: "经办人乙" }
      ])
    };
    tx.companyEntity = {
      findMany: jest.fn().mockResolvedValue([
        { id: "co-1", name: "四川建工一公司" }
      ])
    };

    const wb = await harness.service.getWorkbench({ projectId: "project-1" }, { userId: "finance-1" });
    expect(wb.disputes).toHaveLength(1);
    expect(wb.disputes[0]).toMatchObject({
      id: "disp-1",
      custodianCompanyName: "四川建工一公司",
      handlerName: "经办人乙",
      createdAt: "2026-12-14T01:00:00.000Z",
      updatedAt: "2026-12-15T01:00:00.000Z",
      entries: [
        expect.objectContaining({
          id: "entry-1",
          handlerName: "经办人乙",
          createdAt: "2026-12-14T02:00:00.000Z"
        })
      ]
    });
  });

  it("pre-resolves self_operated_anchor before SERIALIZABLE tx and blocks construction_enterprise holder and inter_subject dispute", async () => {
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
      businessCode: "争议-自营-001",
      fundHolderKind: "participating_company",
      fundHolderId: "company-gc-1",
      disputeKind: "downstream",
      counterpartyKind: "downstream_counterparty",
      counterpartyId: "cp-1",
      counterpartyNameSnapshot: "分包单位甲",
      referenceCode: "REF-SELF-001",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "自营项目下游结算争议",
      idempotencyKey: draftIdempotencyKey
    }, { userId: "finance-staff-1" });

    expect(created.disputeId).toBeTruthy();
    expect(preTxAnchorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: "project-1", assignmentKind: "self_operated_anchor", endedAt: null }
      })
    );
    expect(txOrder[0]).toBe("lockEconomicIdentity");

    await expect(harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "争议-自营-002",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "affiliate-version-1",
      disputeKind: "downstream",
      counterpartyKind: "downstream_counterparty",
      counterpartyId: "cp-1",
      counterpartyNameSnapshot: "分包单位甲",
      referenceCode: "REF-SELF-002",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "非法施工企业持有人",
      idempotencyKey: "22222222-2222-4222-8222-222222222222"
    }, { userId: "finance-staff-1" })).rejects.toThrow("自营总包项目无外部施工企业");

    await expect(harness.service.saveDraft({
      projectId: "project-1",
      businessCode: "争议-自营-003",
      fundHolderKind: "participating_company",
      fundHolderId: "company-gc-1",
      disputeKind: "inter_subject",
      counterpartyKind: "participating_company",
      counterpartyId: "company-gc-1",
      counterpartyNameSnapshot: "我方总包公司",
      referenceCode: "REF-SELF-003",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: evidenceSha256,
      entryKind: "establish",
      amountCents: "120000",
      occurredAt: "2026-09-01",
      evidenceLevel: "A",
      evidenceFileId: "file-1",
      evidenceSha256,
      disputeSummary: "非法主体归属争议",
      idempotencyKey: "33333333-3333-4333-8333-333333333333"
    }, { userId: "finance-staff-1" })).rejects.toThrow("不支持施工企业与参与公司资金归属争议");
  });

  it("enforces authoritative shared-domain workflow guards for edit, withdraw, and abandon (#920)", async () => {
    const { assertProjectFundDisputeWorkflowAction } = await import("./project-fund-dispute.domain");

    expect(
      assertProjectFundDisputeWorkflowAction({
        action: "withdraw",
        status: "submitted",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["contract_staff"]
      })
    ).toBe("draft");
    expect(() =>
      assertProjectFundDisputeWorkflowAction({
        action: "withdraw",
        status: "attested",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["contract_staff"]
      })
    ).toThrow("该争议资金分录已进入复核或确认状态，不可撤回");
    expect(() =>
      assertProjectFundDisputeWorkflowAction({
        action: "abandon",
        status: "submitted",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["contract_staff"]
      })
    ).toThrow("仅草稿或已退回状态的争议资金分录可以放弃");
    expect(() =>
      assertProjectFundDisputeWorkflowAction({
        action: "edit",
        status: "draft",
        preparedByUserId: "u-prep",
        actorUserId: "u-other",
        actorRoles: ["contract_staff"]
      })
    ).toThrow("争议资金草稿只能由原准备人继续修改");
    expect(() =>
      assertProjectFundDisputeWorkflowAction({
        action: "withdraw",
        status: "submitted",
        preparedByUserId: "u-prep",
        actorUserId: "u-prep",
        actorRoles: ["project_manager"]
      })
    ).toThrow("当前岗位不能执行该争议资金动作");
  });
});
