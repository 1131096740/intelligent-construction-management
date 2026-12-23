import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractSignedChangeService } from "./contract-signed-change.service";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";

describe("Wave 3 E1 ContractSignedChange withdraw & draft lifecycle", () => {
  function createE1Fixture(initialStatus: "pending_review" | "draft" | "approved" | "rejected" = "pending_review") {
    const version = {
      id: "ver-1",
      contractId: "con-1",
      status: "effective",
      versionNo: 1,
      numericProtocolVersion: 2,
      draftRevision: 1,
      amountCents: 100000n,
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      amountYuan: new Prisma.Decimal("1000.0000")
    };
    const appendix = {
      id: "app-1",
      contractVersionId: "ver-1",
      purpose: "signed_change_appendix",
      status: "active",
      uploadedByUserId: "staff-1",
      fileId: "file-1",
      contentSha256: "a".repeat(64),
      pageCount: 2
    };
    let currentRow = {
      id: "chg-1",
      contractId: "con-1",
      baseVersionId: "ver-1",
      appendixFormalFileId: "app-1",
      sequenceNo: 1,
      status: initialStatus,
      summary: "原补充说明",
      paymentAgreementText: "原付款约定",
      amountDeltaYuan: new Prisma.Decimal("100.0000"),
      precedingAmountYuan: new Prisma.Decimal("1000.0000"),
      effectiveAmountYuan: new Prisma.Decimal("1100.0000"),
      submittedByUserId: "staff-1",
      reviewedByUserId: null as string | null,
      reviewReason: null as string | null,
      reviewedAt: null as Date | null,
      createdAt: new Date("2026-12-20T00:00:00.000Z")
    };
    let pendingExists = initialStatus === "pending_review";
    const auditLogs: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
        const sqlText = Array.isArray(query) ? query.join(" ") : String((query as { sql?: string })?.sql ?? query);
        if (sqlText.includes("jg_list_contract_signed_changes_v1")) {
          return [{ ...currentRow, appendixFileId: appendix.fileId }];
        }
        return [{ id: "locked" }];
      }),
      $executeRaw: jest.fn().mockResolvedValue(1),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: "pos-dir" }) },
      projectMember: { findFirst: jest.fn().mockResolvedValue({ id: "pm-1" }) },
      userPosition: { findFirst: jest.fn().mockResolvedValue(null) },
      project: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "con-1", projectId: "proj-1", voidedAt: null }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        findFirst: jest.fn().mockResolvedValue(version)
      },
      contractFormalFile: {
        findUnique: jest.fn().mockResolvedValue(appendix),
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "app-2",
          ...data
        }))
      },
      contractSignedChange: {
        findUnique: jest.fn().mockImplementation(async () => currentRow),
        findFirst: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.status === "pending_review") return pendingExists ? currentRow : null;
          return null;
        }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          currentRow = { ...currentRow, ...data } as typeof currentRow;
          pendingExists = currentRow.status === "pending_review";
          return currentRow;
        })
      },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          auditLogs.push(data);
          return data;
        })
      }
    };
    const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
    const formalFiles = {
      inspectOwnedStoredPdf: jest.fn().mockResolvedValue({
        sha256: "b".repeat(64),
        pageCount: 3,
        fileSnapshot: { sizeBytes: 1024 }
      }),
      inspectLinkedStoredPdf: jest.fn()
    };
    const notifications = {
      queueDuty: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn()
    };
    const service = new ContractSignedChangeService(
      prisma as never,
      formalFiles as never,
      { confirmPassword: jest.fn() } as never,
      undefined,
      notifications as never
    );
    return { service, tx, auditLogs, notifications, formalFiles };
  }

  it("allows original submitter to withdraw pending_review to draft, edit, resubmit, and abandon", async () => {
    const { service, tx, auditLogs, notifications } = createE1Fixture("pending_review");

    const listedBefore = await service.list("ver-1", "staff-1");
    expect(listedBefore.changes[0]).toMatchObject({
      canWithdraw: true,
      canEditDraft: false,
      canResubmit: false,
      canAbandon: false
    });

    const withdrawn = await service.withdraw("ver-1", "chg-1", "staff-1", { reason: "金额填写有误" });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.reviewReason).toBe("金额填写有误");
    expect(auditLogs.some(l => l.action === "contract.signed_change.withdraw")).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalled();

    const listedDraft = await service.list("ver-1", "staff-1");
    expect(listedDraft.changes[0]).toMatchObject({
      status: "draft",
      canWithdraw: false,
      canEditDraft: true,
      canResubmit: true,
      canAbandon: true
    });

    const edited = await service.updateDraft("ver-1", "chg-1", "staff-1", {
      summary: "更正后的补充说明",
      amountDeltaYuan: "250.5000",
      paymentAgreementText: "新付款约定"
    });
    expect(edited).toMatchObject({
      status: "draft",
      summary: "更正后的补充说明",
      amountDeltaYuan: "250.5000",
      effectiveAmountYuan: "1250.5000",
      paymentAgreementText: "新付款约定"
    });

    const resubmitted = await service.resubmitDraft("ver-1", "chg-1", "staff-1", {});
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.reviewReason).toBeNull();
    expect(notifications.queueDuty).toHaveBeenCalled();
    expect(auditLogs.some(l => l.action === "contract.signed_change.resubmit")).toBe(true);

    // Withdraw again and abandon
    await service.withdraw("ver-1", "chg-1", "staff-1", {});
    const abandoned = await service.abandonDraft("ver-1", "chg-1", "staff-1", { reason: "不再办理" });
    expect(abandoned.status).toBe("abandoned");
    expect(auditLogs.some(l => l.action === "contract.signed_change.abandon_draft")).toBe(true);
  });

  it("rejects withdraw by non-submitter with 403 and already approved/rejected with 409", async () => {
    const f1 = createE1Fixture("pending_review");
    await expect(f1.service.withdraw("ver-1", "chg-1", "other-staff", {})).rejects.toBeInstanceOf(ForbiddenException);

    const f2 = createE1Fixture("approved");
    await expect(f2.service.withdraw("ver-1", "chg-1", "staff-1", {})).rejects.toBeInstanceOf(ConflictException);

    const f3 = createE1Fixture("rejected");
    await expect(f3.service.withdraw("ver-1", "chg-1", "staff-1", {})).rejects.toBeInstanceOf(ConflictException);
  });
});

describe("Wave 3 E2 ContractV2ArchiveReview withdraw & unlock resubmission", () => {
  function createE2Fixture(reviewStatus: "pending_confirm" | "confirmed" | "returned" = "pending_confirm", versionStatus = "seal_approved_pending_archive") {
    let reviewRow = {
      id: "rev-1",
      contractVersionId: "ver-2",
      approvalInstanceId: "apr-1",
      sealTaskId: "seal-1",
      documentContentRevision: 1,
      documentContentFingerprint: "f".repeat(64),
      fileIds: ["file-a"],
      submittedByUserId: "staff-1",
      status: reviewStatus,
      reviewedByUserId: null as string | null,
      reviewedAt: null as Date | null,
      returnReason: null as string | null
    };
    const auditRecords: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "ver-2", contractId: "con-2", status: versionStatus }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "ver-2", contractId: "con-2", status: versionStatus })
      },
      contract: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "con-2",
          projectId: "proj-1",
          ownerUserId: "staff-1",
          voidedAt: null
        })
      },
      contractV2ArchiveReview: {
        findUnique: jest.fn().mockImplementation(async () => reviewRow),
        findFirst: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
          where.status === "pending_confirm" && reviewRow.status === "pending_confirm" ? reviewRow : null
        ),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          reviewRow = { ...reviewRow, ...data } as typeof reviewRow;
          return reviewRow;
        })
      },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      position: { findUnique: jest.fn().mockResolvedValue({ id: "pos-dir" }) },
      projectMember: { findFirst: jest.fn().mockResolvedValue({ id: "pm-1" }) },
      userPosition: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = { $transaction: jest.fn().mockImplementation(cb => cb(tx)) };
    const audit = {
      record: jest.fn().mockImplementation(async (_tx: unknown, payload: Record<string, unknown>) => {
        auditRecords.push(payload);
      })
    };
    const service = new ContractV2ArchiveService(
      prisma as never,
      {} as never,
      audit as never,
      new ContractVersionActivationService()
    );
    return { service, tx, auditRecords };
  }

  it("allows original submitter to withdraw pending_confirm submission, releasing pending uniqueness and writing audit log", async () => {
    const { service, tx, auditRecords } = createE2Fixture("pending_confirm");
    const result = await service.withdrawSubmission("ver-2", "rev-1", "staff-1", { reason: "扫描件漏盖骑缝章" });
    expect(result).toEqual({
      reviewId: "rev-1",
      contractVersionId: "ver-2",
      status: "withdrawn",
      reason: "扫描件漏盖骑缝章"
    });
    // Pending lookup after withdraw returns null -> ContractVersion unlocked for resubmission!
    expect(await tx.contractV2ArchiveReview.findFirst({ where: { contractVersionId: "ver-2", status: "pending_confirm" } })).toBeNull();
    expect(auditRecords[0]).toMatchObject({
      actorUserId: "staff-1",
      action: "contract.archive.v2.withdraw",
      businessType: "contract_version",
      businessId: "ver-2"
    });
  });

  it("blocks non-submitter with 403 and confirmed/returned/effective with 409", async () => {
    const f1 = createE2Fixture("pending_confirm");
    await expect(f1.service.withdrawSubmission("ver-2", "rev-1", "other-user", {})).rejects.toBeInstanceOf(ForbiddenException);

    const f2 = createE2Fixture("confirmed", "effective");
    await expect(f2.service.withdrawSubmission("ver-2", "rev-1", "staff-1", {})).rejects.toBeInstanceOf(ConflictException);

    const f3 = createE2Fixture("returned");
    await expect(f3.service.withdrawSubmission("ver-2", "rev-1", "staff-1", {})).rejects.toBeInstanceOf(ConflictException);
  });
});
