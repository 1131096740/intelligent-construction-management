import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  Logger
} from "@nestjs/common";
import { createHash, createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { FileService, PrivateFileStorage } from "./file.service";
import { signedSettlementUploadPrefix } from "./signed-settlement-file";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import {
  OFFICE_PREVIEW_MAX_BYTES,
  OfficeAttachmentValidationError
} from "../contract-document/libreoffice-converter";
import { OoxmlSecurityError } from "../contract-document/ooxml-security-validator";
import {
  UNSUPPORTED_PREVIEW_FILE_MESSAGE,
  buildOfficePreviewCacheKey,
  replaceExtWithPdf
} from "./office-preview-pdf";
import { OfficePreviewMemoryCache } from "./office-preview-memory-cache";
import { FileCleanupSeamService } from "./file-cleanup-seam.service";
import { InMemoryVersionedObjectStorage } from "./versioned-object-storage";

const STORAGE_ENV_KEYS = [
  "FILE_STORAGE_DRIVER",
  "FILE_STORAGE_ROOT",
  "FILE_UPLOAD_MAX_BYTES",
  "COS_SECRET_ID",
  "COS_SECRET_KEY",
  "COS_SESSION_TOKEN",
  "COS_BUCKET",
  "COS_REGION"
] as const;

function snapshotStorageEnv() {
  return Object.fromEntries(STORAGE_ENV_KEYS.map((key) => [key, process.env[key]])) as Record<
    (typeof STORAGE_ENV_KEYS)[number],
    string | undefined
  >;
}

function restoreStorageEnv(snapshot: ReturnType<typeof snapshotStorageEnv>) {
  STORAGE_ENV_KEYS.forEach((key) => {
    const value = snapshot[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
}

function configureCosStorage() {
  process.env.FILE_STORAGE_DRIVER = "cos";
  process.env.COS_SECRET_ID = "secret-id";
  process.env.COS_SECRET_KEY = "secret-key";
  delete process.env.COS_SESSION_TOKEN;
  process.env.COS_BUCKET = "private-bucket";
  process.env.COS_REGION = "ap-guangzhou";
}

/** Legacy file fixtures do not have the supplemental payment installation. */
const adaptedLegacyFileTransactions = new WeakSet<object>();

function legacyFileTransaction<T extends object>(transaction: T): T {
  if (adaptedLegacyFileTransactions.has(transaction)) return transaction;
  const proxy = new Proxy(transaction, {
    get(target, property, receiver) {
      if (property === "contractArchiveEvidenceFile" && Reflect.get(target, property, target) == null) {
        return { findFirst: async (query: unknown) => {
          const input = query && typeof query === "object" ? query as { where?: unknown } : null;
          const where = input?.where && typeof input.where === "object" ? input.where as { fileId?: unknown } : null;
          if (!input || Object.keys(input).join(",") !== "where" || !where || Object.keys(where).join(",") !== "fileId" || typeof where.fileId !== "string" || !where.fileId.trim()) throw new Error("Unsupported empty legacy contract archive evidence lookup");
          return null;
        } };
      }

      if (property !== "$queryRaw") return Reflect.get(target, property, receiver);
      return async (query: unknown, ...args: unknown[]) => {
        const input = query && typeof query === "object"
          ? query as {sql?: unknown; values?: unknown}
          : null;
        const sql = typeof input?.sql === "string" ? input.sql.replace(/\s+/g," ").trim() : null;
        if (sql?.includes("contract_economic_review_file_reference_catalog")) return [{ state: "legacy" }];
        if (sql?.includes("contract_economic_review_file_reference_migration")) return [{ applied: false }];
        if (sql?.includes("contract_economic_review_legacy_cleanup_key")) {
          if (args.length || !Array.isArray(input?.values) || input.values.length !== 2 ||
            input.values.some(value => typeof value !== "string" || !value)) throw new Error("Unsupported legacy cleanup key lookup");
          return [{ exact: true }];
        }
        if (sql?.includes("registered_payment_voucher_catalog")) {
          if (args.length || !Array.isArray(input?.values) || input.values.length) {
            throw new Error("Unexpected registered voucher catalog inputs");
          }
          return [{ state: "absent" }];
        }
        if (sql?.startsWith("/* private_file_offline_revision_binding */")) {
          if (args.length || !Array.isArray(input?.values) || input.values.length !== 2 ||
            typeof input.values[0] !== "string" || input.values[0] !== input.values[1] ||
            sql !== '/* private_file_offline_revision_binding */ SELECT "contractVersionId" FROM public."ContractOfflineRevision" WHERE "fileId" = ? OR "previewPdfFileId" = ? LIMIT 1') {
            throw new Error("Unsupported offline revision binding projection");
          }
          const lookup = Reflect.get(target, "offlineRevisionBinding", target);
          return typeof lookup === "function" ? lookup(input.values[0]) : [];
        }
        if (sql?.startsWith("/* private_file_expense_attachment_binding */")) {
          if (args.length || !Array.isArray(input?.values) || input.values.length !== 1 ||
            typeof input.values[0] !== "string" ||
            sql !== '/* private_file_expense_attachment_binding */ SELECT "expenseClaimId", "attachedByUserId", "removedAt" FROM public."ExpenseClaimAttachment" WHERE "fileId" = ? LIMIT 1') {
            throw new Error("Unsupported expense attachment binding projection");
          }
          const lookup = Reflect.get(target, "expenseAttachmentBinding", target);
          return typeof lookup === "function" ? lookup(input.values[0]) : [];
        }
        if (sql?.startsWith("/* private_file_project_binding */")) {
          const shape = /SELECT "projectId"(, "businessType")? FROM public\."([A-Za-z]+)" WHERE "([A-Za-z]+)" = \?(?: OR "([A-Za-z]+)" = \?)? LIMIT 1$/u.exec(sql);
          const joined = /SELECT (reserve|dispute)\."projectId" FROM public\."(ProjectNecessaryExpenseReserveEntry|ProjectFundDisputeEntry)" entry JOIN public\."(?:ProjectNecessaryExpenseReserve|ProjectFundDispute)" \1 ON \1\.id = entry\."(?:reserveId|disputeId)" WHERE entry\."evidenceFileId" = \? LIMIT 1$/u.exec(sql);
          const table = shape?.[2] ?? joined?.[2];
          const values = input?.values;
          if (args.length || !table || !Array.isArray(values) ||
            values.length !== (shape?.[4] ? 2 : 1) ||
            typeof values[0] !== "string" || values.some(value => value !== values[0])) {
            throw new Error("Unsupported project binding projection");
          }
          const lookup = Reflect.get(target, "projectFileBinding", target);
          return typeof lookup === "function" ? lookup(table, values[0]) : [];
        }
        if (sql?.startsWith("/* private_file_entry_draft_privacy */")) {
          const entryShape = /SELECT entry\."status", entry\."preparedByUserId", entry\."submittedAt", entry\."returnedAt" FROM public\."(ProjectNecessaryExpenseReserveEntry|ProjectFundDisputeEntry)" entry WHERE entry\."evidenceFileId" = \? LIMIT 1$/u.exec(sql);
          const values = input?.values;
          if (args.length || !entryShape || !Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
            throw new Error("Unsupported entry draft privacy projection");
          }
          return [{ status: "submitted", preparedByUserId: null, submittedAt: new Date("2026-12-01T00:00:00.000Z"), returnedAt: null }];
        }
        const original = Reflect.get(target, property, target);
        if (typeof original !== "function") throw new Error("Legacy file fixture has no adapter for this SQL query");
        return Reflect.apply(original,target,[query,...args]);
      };
    }
  });
  adaptedLegacyFileTransactions.add(proxy);
  return proxy;
}

const VALID_MINIMAL_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
);

describe("FileService", () => {
  const audit = {
    record: jest.fn()
  };
  const storage = {
    write: jest.fn(),
    read: jest.fn(),
    delete: jest.fn(),
    bucketName: jest.fn()
  };

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    audit.record.mockReset();
    storage.write.mockReset();
    storage.read.mockReset();
    storage.delete.mockReset();
    storage.bucketName.mockReset();
    storage.bucketName.mockReturnValue("private-local");
    jest
      .spyOn(SpotProcurementAccessService.prototype, "resolveFileDownloadAccess")
      .mockResolvedValue("not_spot");
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["generated", "legacy", "parallel", "changed"] as const)(
    "keeps transfer evidence precedence and scopes flag reads to %s",
    async scenario => {
      const authority = { assertCanReadVersionFile: jest.fn().mockResolvedValue(undefined) };
      const service = new FileService({} as PrismaService, audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage, undefined, undefined, { get: () => authority } as never);
      const visibility = jest.spyOn(ProjectVisibilityService.prototype, "visibleProjectIdsInTransaction")
        .mockResolvedValue(["project-1"]);
      const transfer = {
        id: "transfer-1", sourceProjectId: "project-1", destinationProjectId: "project-1",
        status: "approved", applicantUserId: "applicant", approvalInstanceId: "approval-1"
      };
      const lookup = jest.fn()
        .mockResolvedValueOnce(scenario === "generated" ? null : transfer)
        .mockResolvedValueOnce(scenario === "changed" ? null : { requiresParallelRepaymentApproval: true });
      const tx = {
        $queryRaw: jest.fn(async (query: { sql: string }) =>
          query.sql.includes('SELECT p."key" FROM "UserPosition"') ?
            [{ key: scenario === "legacy" ? "finance_director" : "comprehensive_director" }] : []),
        companyTransfer: { findFirst: lookup },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([{
          status: "success", contractVersionId: "version-1", docxFileId: "word-1", pdfFileId: "pdf-1"
        }]) }
      };
      const checked = (service as unknown as {
        assertCanDownloadFileObject(transaction: unknown, file: unknown, actor: string): Promise<void>;
      }).assertCanDownloadFileObject(legacyFileTransaction(tx), {
        id: "word-1", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      }, "actor-1");
      try {
        if (scenario === "changed") await expect(checked).rejects.toThrow("无权查看互转申请依据");
        else await expect(checked).resolves.toBeUndefined();
        expect(lookup.mock.calls[0][0].select).not.toHaveProperty("requiresParallelRepaymentApproval");
        if (scenario === "parallel" || scenario === "changed") {
          expect(lookup).toHaveBeenCalledTimes(2);
          expect(lookup.mock.calls[1][0]).toEqual({
            where: { ...transfer, evidenceFileId: "word-1" },
            select: { requiresParallelRepaymentApproval: true }
          });
        } else expect(lookup).toHaveBeenCalledTimes(1);
        if (scenario === "generated") expect(authority.assertCanReadVersionFile).toHaveBeenCalledWith(
          expect.anything(), "version-1", "actor-1"
        );
        else expect(authority.assertCanReadVersionFile).not.toHaveBeenCalled();
      } finally {
        visibility.mockRestore();
      }
    }
  );

  it.each(["finance_director", "finance_accountant", "chairman", "outsider"] as const)(
    "authorizes V2 company transfer execution voucher download strictly by transfer viewing roles (%s)",
    async (role) => {
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );
      const tx = {
        $queryRaw: jest.fn(async (query: { sql: string }) =>
          query.sql.includes('SELECT p."key" FROM "UserPosition"')
            ? (role === "outsider" ? [] : [{ key: role }])
            : []
        ),
        companyTransfer: { findFirst: jest.fn().mockResolvedValue(null) },
        registeredCompanyTransferExecution: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ct-exec-v2-1",
            transfer: { id: "ct-v2-1", sourceProjectId: null, destinationProjectId: null }
          })
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const check = (service as unknown as {
        assertCanDownloadFileObject(transaction: unknown, file: unknown, actor: string): Promise<void>;
      }).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "voucher-v2-1", mimeType: "application/pdf", uploadedByUserId: "u-cashier" },
        "actor-1"
      );
      if (role === "outsider") {
        await expect(check).rejects.toThrow("无权查看公司互转实付回单");
      } else {
        await expect(check).resolves.toBeUndefined();
      }
    }
  );

  it("denies a generated upload that is still owned by an incomplete settlement claim", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocumentGenerationClaim: {
        findFirst: jest.fn().mockResolvedValue({ status: "uploaded" })
      },
      settlementSignedDocument: { findFirst: jest.fn() }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(tx: unknown, file: { id: string; uploadedByUserId: string }, actor: string): Promise<void>;
    }).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "generated-1", uploadedByUserId: "actor-1" }, "actor-1"))
      .rejects.toThrow("当前账号无权下载该结算签章资料");
    expect(tx.settlementSignedDocument.findFirst).not.toHaveBeenCalled();
  });

  it("authorizes an active final settlement document only through its project ACL", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocumentGenerationClaim: { findFirst: jest.fn().mockResolvedValue({ status: "completed" }) },
      settlementSignedDocument: { findFirst: jest.fn().mockResolvedValue({
        status: "active", purpose: "final_internal_signed_copy", settlementId: "settlement-1", settlementDraftId: null
      }) },
      settlement: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(tx: unknown, file: { id: string; uploadedByUserId: string }, actor: string): Promise<void>;
    }).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "generated-1", uploadedByUserId: "other" }, "finance-1"))
      .resolves.toBeUndefined();
  });

  it.each(["frozen_counterparty_copy", "counterparty_signed_original"])("allows only the owning preparer to download active %s before submission", async purpose => {
    const service = new FileService({} as PrismaService, audit as unknown as AuditService, storage as unknown as PrivateFileStorage);
    const document = { status: "active", purpose, settlementId: null, settlementDraftId: "draft-1" };
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocument: { findFirst: jest.fn().mockResolvedValue(document) },
      settlementDraft: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-1", ownerUserId: "engineer-owner" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const access = service as unknown as { governedSettlementSignedDocumentAccess(tx: unknown, id: string, actor: string): Promise<boolean | null> };
    await expect(access.governedSettlementSignedDocumentAccess(tx, "file-1", "engineer-owner")).resolves.toBe(true);
    await expect(access.governedSettlementSignedDocumentAccess(tx, "file-1", "other-engineer")).resolves.toBe(false);
    document.status = "superseded";
    await expect(access.governedSettlementSignedDocumentAccess(tx, "file-1", "engineer-owner")).resolves.toBe(false);
  });

  it("registers a generated file and advances its settlement claim in one transaction", async () => {
    const claimUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { create: jest.fn().mockResolvedValue({
        id: "generated-file-1", bucket: "private-local", objectKey: "object-1",
        originalName: "final.pdf", sizeBytes: 3
      }) },
      settlementSignedDocumentGenerationClaim: { updateMany: claimUpdate }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.uploadPrivateFile({
      originalName: "final.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-director-1",
      buffer: VALID_MINIMAL_PDF,
      settlementSignedDocumentGenerationClaim: {
        settlementId: "settlement-1", claimToken: "123e4567-e89b-42d3-a456-426614174000"
      }
    });

    expect(claimUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        settlementId: "settlement-1", claimToken: "123e4567-e89b-42d3-a456-426614174000", status: "pending"
      }),
      data: expect.objectContaining({ status: "uploaded", uploadedFileId: "generated-file-1" })
    }));
    expect(storage.write).toHaveBeenCalledWith(
      "uploads/settlement-signed-generation/123e4567-e89b-42d3-a456-426614174000.pdf",
      VALID_MINIMAL_PDF
    );
  });

  it("deletes only the stale claim token deterministic object during takeover cleanup", async () => {
    const service = new FileService(
      {} as PrismaService, audit as unknown as AuditService, storage as unknown as PrivateFileStorage
    );
    await service.discardSettlementClaimObject("123e4567-e89b-42d3-a456-426614174000");
    expect(storage.delete).toHaveBeenCalledWith(
      "uploads/settlement-signed-generation/123e4567-e89b-42d3-a456-426614174000.pdf"
    );
  });

  it("keeps an already-linked generated file when cleanup observes the committed reference", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: true }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-linked", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local",
          objectKey: "uploads/file-linked.pdf"
        }),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.discardUnlinkedGeneratedFile("file-linked", "actor-1");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("accepts only the actor's active unlinked file as a new correction attachment", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: false }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "fresh-file",
          uploadedByUserId: "contract-user",
          storageStatus: "active"
        })
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanAttachUnlinkedFile(
      legacyFileTransaction(tx) as never,
      "fresh-file",
      "contract-user"
    )).resolves.toMatchObject({ id: "fresh-file" });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("keeps the NORMAL original check in the current transaction (installed %s)", async (installed) => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ state: "installed", ownerSettlementVoucher: true }])
        .mockResolvedValueOnce([{ installed }])
        .mockResolvedValueOnce([{ referenced: true }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "signed-original", uploadedByUserId: "contract-user", storageStatus: "active" })
      }
    };
    const service = new FileService({} as PrismaService, audit as unknown as AuditService, storage as unknown as PrivateFileStorage);

    await expect(service.assertCanAttachUnlinkedFile(tx as never, "signed-original", "contract-user", "sealed-version"))
      .rejects.toThrow("该文件已用于其他业务");
    const bindingQuery = tx.$queryRaw.mock.calls[3][0];
    expect(bindingQuery.sql).toContain(installed ? "jg_check_normal_archive_voucher_v1" : "jg_project_owner_settlement_voucher_bound");
    if (installed) expect(bindingQuery.values).toContain("sealed-version");
  });

  it("rejects a correction attachment already bound to another business", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: true }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "bound-file",
          uploadedByUserId: "contract-user",
          storageStatus: "active"
        })
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanAttachUnlinkedFile(
      legacyFileTransaction(tx) as never,
      "bound-file",
      "contract-user"
    )).rejects.toThrow("该文件已用于其他业务，请重新上传专用的更正依据附件");
  });

  it("locks and accepts an active private historical-takeover file with no binding", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: false }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-voucher-1",
          uploadedByUserId: "finance-user",
          storageStatus: "active"
        })
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertCanUseHistoricalTakeoverFile(
        legacyFileTransaction(tx) as never,
        "takeover-voucher-1",
        "finance-user",
        false
      )
    ).resolves.toMatchObject({ id: "takeover-voucher-1" });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("allows a locked historical-takeover file already bound to this draft", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValueOnce([]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "existing-takeover-voucher",
          uploadedByUserId: "finance-user",
          storageStatus: "active"
        })
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertCanUseHistoricalTakeoverFile(
        legacyFileTransaction(tx) as never,
        "existing-takeover-voucher",
        "finance-user",
        true
      )
    ).resolves.toMatchObject({ id: "existing-takeover-voucher" });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("rejects a historical-takeover file already bound to another business", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: true }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cross-bound-file",
          uploadedByUserId: "finance-user",
          storageStatus: "active"
        })
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertCanUseHistoricalTakeoverFile(
        legacyFileTransaction(tx) as never,
        "cross-bound-file",
        "finance-user",
        false
      )
    ).rejects.toThrow("该文件已绑定其他业务记录，不能用于历史接管");
  });

  it("discards and deletes a generated file only after the locked reference check stays empty", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: false }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-orphan", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local",
          objectKey: "uploads/file-orphan.pdf"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.discardUnlinkedGeneratedFile("file-orphan", "actor-1");

    expect(tx.fileObject.updateMany).toHaveBeenCalledWith({
      where: { id: "file-orphan", uploadedByUserId: "actor-1", storageStatus: "active" },
      data: { storageStatus: "discarded" }
    });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "file.generated_orphan.discard", businessId: "file-orphan"
    }));
    expect(storage.delete).toHaveBeenCalledWith("uploads/file-orphan.pdf");
  });

  it.each(["retained-file", "alias-file"])(
    "keeps historic Review evidence when cleanup is asked to discard %s",
    async fileId => {
      const original = { id: "retained-file", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local", objectKey: "uploads/retained.pdf", purgeReceiptId: null };
      const alias = { ...original, id: "alias-file" };
      const tx = {
        $queryRaw: jest.fn(async (query: { sql: string }) => {
          if (query.sql.includes("contract_economic_review_file_reference_catalog")) return [{ state: "ready" }];
          if (query.sql.includes("contract_economic_review_file_reference_completed_206")) return [{ completed: true }];
          if (query.sql.includes("contract_economic_review_cleanup_retention")) return [{ fileId: original.id, objectKey: original.objectKey }];
          if (query.sql.includes("contract_economic_review_cleanup_cohort_recheck")) return [{ ids: [original.id] }];
          if (query.sql.includes("contract_economic_review_cleanup_cohort")) return fileId === original.id ? [original] : [alias, original];
          if (query.sql.includes("contract_economic_review_cleanup_key")) return [{ locked: true }];
          if (query.sql.includes("SELECT EXISTS")) return [{ referenced: false }];
          if (query.sql.includes("FOR UPDATE")) return [{ id: fileId }];
          throw new Error("Unexpected cleanup query");
        }),
        fileObject: {
          findUnique: jest.fn().mockResolvedValue(fileId === original.id ? original : alias),
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        }
      };
      const service = new FileService(
        { $transaction: (operation: (value: typeof tx) => unknown) => operation(tx) } as unknown as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await service.discardUnlinkedGeneratedFile(fileId, "actor-1");

      expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
    }
  );

  it("keeps a legacy cleanup alias whose object key is also used by a selected direct original", async () => {
    const file = { id: "legacy-alias", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local", objectKey: "uploads/selected-original.pdf", purgeReceiptId: null };
    const tx = {
      $queryRaw: jest.fn(async (query: { sql: string }) => {
        if (query.sql.includes("contract_economic_review_file_reference_catalog")) return [{ state: "legacy" }];
        if (query.sql.includes("contract_economic_review_file_reference_migration")) return [{ applied: false }];
        if (query.sql.includes("contract_economic_review_legacy_cleanup_key")) return [{ exact: false }];
        if (query.sql.includes("SELECT EXISTS")) return [{ referenced: false }];
        if (query.sql.includes("FOR UPDATE")) return [{ id: file.id }];
        throw new Error("Unexpected legacy cleanup query");
      }),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(file),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const service = new FileService(
      { $transaction: (operation: (value: typeof tx) => unknown) => operation(tx) } as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    await service.discardUnlinkedGeneratedFile(file.id, "actor-1");
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("keeps a legacy orphan in a different bucket from the configured storage", async () => {
    const file = {
      id: "different-bucket-orphan", uploadedByUserId: "actor-1", storageStatus: "active",
      bucket: "old-private-bucket", objectKey: "uploads/common.pdf", purgeReceiptId: null
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([{ id: file.id }]).mockResolvedValueOnce([{ referenced: false }]),
      fileObject: { findUnique: jest.fn().mockResolvedValue(file), updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
    };
    const service = new FileService(
      { $transaction: (operation: (value: typeof tx) => unknown) => operation(legacyFileTransaction(tx)) } as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.discardUnlinkedGeneratedFile(file.id, "actor-1");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("deduplicates generated-file cleanup and processes it in a stable order", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const discard = jest
      .spyOn(service, "discardUnlinkedGeneratedFile")
      .mockResolvedValue(undefined);

    await service.discardUnlinkedGeneratedFiles(
      ["pdf-file", "docx-file", "pdf-file"],
      "actor-1"
    );

    expect(discard).toHaveBeenNthCalledWith(1, "docx-file", "actor-1");
    expect(discard).toHaveBeenNthCalledWith(2, "pdf-file", "actor-1");
  });

  it("keeps the discarded state when orphan storage deletion fails", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: false }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-cleanup-failed", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local",
          objectKey: "uploads/file-cleanup-failed.pdf"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.delete.mockRejectedValue(new Error("cleanup failed"));

    await expect(service.discardUnlinkedGeneratedFile("file-cleanup-failed", "actor-1"))
      .resolves.toBeUndefined();

    expect(tx.fileObject.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.fileObject.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageStatus: "discarded" }
    }));
  });

  it("does not delete after a concurrent cleanup loses the active-state CAS", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ referenced: false }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-raced", uploadedByUserId: "actor-1", storageStatus: "active", bucket: "private-local",
          objectKey: "uploads/file-raced.pdf"
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.discardUnlinkedGeneratedFile("file-raced", "actor-1");

    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("does not let super_admin bypass a governed contract formal-file ACL", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findFirst: jest.fn().mockResolvedValue({
        contractVersionId: "version-1",
        status: "active",
        uploadedByUserId: "handler-1",
        confirmedByUserId: null
      }) },
      contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      contractSealTask: { findFirst: jest.fn().mockResolvedValue({ handlerUserId: "handler-1" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        contractId: "contract-1",
        status: "approved_pending_seal"
      }) },
      contract: { findUnique: jest.fn().mockResolvedValue({
        projectId: "project-1",
        ownerUserId: "owner-1",
        voidedAt: null
      }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      approvalActionLog: { findFirst: jest.fn() },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "super" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "super", key: "super_admin" }]) }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(tx: unknown, file: { id: string }, actor: string): Promise<void>;
    }).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "formal-file-1" }, "admin-1"))
      .rejects.toThrow("当前账号无权下载该合同签署资料");
  });

  it("拒绝真实冻结审批人通过通用文件票据下载无水印合同审批单", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
      contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue({
        businessType: "contract_version",
        templateKey: "approval_form",
        businessId: "version-1",
        approvalInstanceId: "instance-1"
      }) },
      contractSealTask: { findFirst: jest.fn().mockResolvedValue(null) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        contractId: "contract-1",
        status: "approved_pending_seal"
      }) },
      contract: { findUnique: jest.fn().mockResolvedValue({
        projectId: "project-1",
        ownerUserId: "owner-1",
        voidedAt: null
      }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({
        id: "instance-1",
        applicantUserId: "applicant-1",
        status: "approved"
      }) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "action-1" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(tx: unknown, file: { id: string }, actor: string): Promise<void>;
    }).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "approval-form-1" }, "approver-1"))
      .rejects.toThrow("审批单必须通过专用下载入口下载");
    expect(tx.approvalActionLog.findFirst).not.toHaveBeenCalled();
  });

  it("仅有催办或转审日志的人不能绕过合同审批单票据 ACL", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const approvalActionLookup = jest.fn().mockImplementation(({ where }) =>
      Promise.resolve(where.action === "remind" ? { id: "remind-1" } : null)
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
      contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue({
        businessType: "contract_version",
        templateKey: "approval_form",
        businessId: "version-1",
        approvalInstanceId: "instance-1"
      }) },
      contractSealTask: { findFirst: jest.fn().mockResolvedValue(null) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        contractId: "contract-1",
        status: "approved_pending_seal"
      }) },
      contract: { findUnique: jest.fn().mockResolvedValue({
        projectId: "project-1",
        ownerUserId: "owner-1",
        voidedAt: null
      }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue({
        id: "instance-1",
        applicantUserId: "applicant-1",
        status: "approved"
      }) },
      approvalActionLog: { findFirst: approvalActionLookup },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(tx: unknown, file: { id: string }, actor: string): Promise<void>;
    }).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "approval-form-1" }, "reminder-1"))
      .rejects.toThrow("审批单必须通过专用下载入口下载");
    expect(approvalActionLookup).not.toHaveBeenCalled();
  });

  it.each([
    {
      caseName: "合同退回草稿后",
      versionStatus: "draft",
      latestApprovalId: "instance-old-approved",
      latestApprovalStatus: "approved"
    },
    {
      caseName: "合同重新发起审批后",
      versionStatus: "in_approval",
      latestApprovalId: "instance-new-in-progress",
      latestApprovalStatus: "in_progress"
    },
    {
      caseName: "新一轮审批通过但旧审批单仍被引用时",
      versionStatus: "approved_pending_seal",
      latestApprovalId: "instance-new-approved",
      latestApprovalStatus: "approved"
    },
    {
      caseName: "当前审批已通过且审批单实例绑定正确时",
      versionStatus: "approved_pending_seal",
      latestApprovalId: "instance-old-approved",
      latestApprovalStatus: "approved"
    }
  ])(
    "$caseName不能通过通用文件票据下载旧合同审批单",
    async ({ versionStatus, latestApprovalId, latestApprovalStatus }) => {
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "approval-form-file-1",
            bucket: "private-local",
            objectKey: "generated/approval-form-file-1.pdf",
            originalName: "合同审批单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12,
            uploadedByUserId: "system-1"
          })
        },
        contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
        contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
        pdfDocument: {
          findFirst: jest.fn().mockResolvedValue({
            businessType: "contract_version",
            businessId: "version-1",
            templateKey: "approval_form",
            approvalInstanceId: "instance-old-approved"
          })
        },
        contractSealTask: { findFirst: jest.fn().mockResolvedValue(null) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "version-1",
            contractId: "contract-1",
            status: versionStatus
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            ownerUserId: "owner-1",
            voidedAt: null
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: latestApprovalId,
            applicantUserId: "owner-1",
            status: latestApprovalStatus
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(
        service.createDownloadTicket("approval-form-file-1", {
          actorUserId: "owner-1",
          downloadReason: "合同审批单复核"
        })
      ).rejects.toThrow("审批单必须通过专用下载入口下载");
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
    }
  );

  it.each(["uploaded", "failed"])(
    "拒绝上传者通过通用文件票据下载 %s 的合同审批单生成中间文件",
    async (claimStatus) => {
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "approval-form-claim-file-1",
            bucket: "private-local",
            objectKey: "generated/approval-form-claim-file-1.pdf",
            originalName: "合同审批单中间文件.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12,
            uploadedByUserId: "contract-director-1"
          })
        },
        contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
        contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
        pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
        contractSealTask: { findFirst: jest.fn().mockResolvedValue(null) },
        approvalFormGenerationClaim: {
          findFirst: jest.fn().mockResolvedValue({
            approvalInstanceId: "instance-old-approved",
            status: claimStatus,
            pdfDocumentId: null
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(
        service.createDownloadTicket("approval-form-claim-file-1", {
          actorUserId: "contract-director-1",
          downloadReason: "合同审批单复核"
        })
      ).rejects.toThrow("审批单必须通过专用下载入口下载");
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
    }
  );

  it.each(["spot_procurement_version", "spot_procurement_payment"])(
    "拒绝通过通用文件票据下载 %s 的零采无水印原始审批单",
    async (businessType) => {
      const spotAccess = {
        resolveFileDownloadAccess: jest.fn()
      };
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage,
        spotAccess as unknown as SpotProcurementAccessService
      );
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        pdfDocument: {
          findFirst: jest.fn().mockResolvedValue({
            id: "spot-pdf-1",
            businessType,
            businessId: "spot-business-1",
            templateKey: "spot_procurement_approval_original_v1"
          })
        },
        approvalFormGenerationClaim: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      };

      await expect((service as unknown as {
        assertCanDownloadFileObject(
          client: unknown,
          file: { id: string },
          actorUserId: string
        ): Promise<void>;
      }).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "spot-raw-approval-file-1" },
        "spot-applicant-1"
      )).rejects.toThrow("审批单必须通过专用下载入口下载");

      expect(spotAccess.resolveFileDownloadAccess).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["缺失 claim", null],
    ["claim 尚未完成", {
      status: "uploaded",
      uploadedFileId: "file-1",
      pdfDocumentId: "pdf-1"
    }],
    ["claim 文件坐标漂移", {
      status: "completed",
      uploadedFileId: "file-other",
      pdfDocumentId: "pdf-1"
    }],
    ["claim 文档坐标漂移", {
      status: "completed",
      uploadedFileId: "file-1",
      pdfDocumentId: "pdf-other"
    }]
  ])("拒绝%s的新式审批单归档锚点", async (_caseName, generationClaim) => {
    const archivedBuffer = Buffer.from("%PDF-approval-form");
    const prisma = {
      pdfDocument: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pdf-1",
          fileId: "file-1",
          templateKey: "approval_form",
          businessType: "contract_version",
          businessId: "version-1",
          approvalInstanceId: "approval-1"
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          objectKey: "generated/file-1.pdf",
          storageStatus: "active",
          contentSha256: createHash("sha256").update(archivedBuffer).digest("hex")
        })
      },
      approvalFormGenerationClaim: {
        findUnique: jest.fn().mockResolvedValue(generationClaim)
      }
    };
    const privateStorage = {
      read: jest.fn().mockResolvedValue(archivedBuffer)
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      privateStorage as unknown as PrivateFileStorage
    );

    await expect(service.assertApprovalFormArchiveAnchor({
      pdfDocumentId: "pdf-1",
      fileId: "file-1",
      businessType: "contract_version",
      businessId: "version-1",
      approvalInstanceId: "approval-1"
    })).rejects.toThrow("审批单归档文件已更新，请刷新后重新下载");

    expect(privateStorage.read).not.toHaveBeenCalled();
  });

  it("公开票据读取缺少下载人时明确拒绝，不读私有正文", async () => {
    const service = new FileService({} as PrismaService, audit as never, storage as never);
    await expect(service.readPrivateFile("file", {} as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it("按已发布版式样张资源授权非上传人，不开放无关文件", async () => {
    const file = { id: "layout-preview", uploadedByUserId: "uploader", mimeType: "application/pdf" };
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractLayoutTemplate: { findMany: jest.fn().mockResolvedValue([{ id: "layout" }]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      contractLayoutTemplateVersion: { findMany: jest.fn().mockResolvedValue([
        { id: "layout-v1", layoutTemplateId: "layout", status: "published", docxFileId: "source", previewPdfFileId: file.id }
      ]) },
      contractLayoutPreviewJob: { findMany: jest.fn().mockResolvedValue([]) },
      projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new FileService({} as PrismaService, audit as never, storage as never);
    await expect(service.assertCanDownloadFile(legacyFileTransaction(tx) as never, file.id, "reader"))
      .resolves.toEqual(file);
    tx.contractLayoutTemplateVersion.findMany.mockResolvedValue([]);
    await expect(service.assertCanDownloadFile(legacyFileTransaction(tx) as never, file.id, "reader"))
      .rejects.toThrow("当前账号无权下载该资料");
  });

  it("拒绝全局岗位下载无关私有文件", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const businessLookup = jest.fn().mockResolvedValue(null);
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "global-finance", positionId: "position-finance", projectId: null }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance", key: "finance_staff" }
        ])
      },
      projectOwnerContract: { findFirst: businessLookup },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "file-other-project" }, "global-finance")
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(businessLookup).toHaveBeenCalled();
  });

  it("保留全局财务岗位对已确认合同归档件的跨项目下载", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(where.projectId === null ? [{ positionId: "position-finance" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance", key: "finance_staff" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          status: "confirmed",
          contractVersionId: "version-1"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-other" })
      },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };

    await expect((service as unknown as {
      assertCanDownloadFileObject(
        client: unknown,
        file: { id: string; uploadedByUserId: string },
        actorUserId: string
      ): Promise<void>;
    }).assertCanDownloadFileObject(
      legacyFileTransaction(tx),
      { id: "confirmed-archive", uploadedByUserId: "other-user" },
      "global-finance"
    )).resolves.toBeUndefined();
  });

  it("非合同审批单生成前仅允许申请人、已处理人或明确的归档读取岗位", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1", status: "approved",
          applicantUserId: "applicant-1"
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-other" })
      },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(where.projectId === null ? [{ positionId: "position-finance" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance", key: "finance_staff" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanDownloadApprovalFormByBusiness(
      "payment_request",
      "payment-1",
      "global-finance"
    )).resolves.toBeUndefined();

    tx.userPosition.findMany.mockResolvedValue([]);
    tx.position.findMany.mockResolvedValue([]);
    await expect(service.assertCanDownloadApprovalFormByBusiness(
      "payment_request",
      "payment-1",
      "unrelated-user"
    )).rejects.toThrow("当前账号无权下载该付款审批单");
  });

  it("审批中的非合同流程对申请人、已处理人和管理读取岗位可查看，但不对无关人员开放", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-1", status: "in_progress",
          applicantUserId: "applicant-1"
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-other" })
      },
      userPosition: {
        findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(where.projectId === null ? [{ positionId: "position-finance" }] : [])
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance", key: "finance_staff" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.canViewApprovalFlow("payment_request", "payment-1", "applicant-1"))
      .resolves.toBe(true);
    await expect(service.canViewApprovalFlow("payment_request", "payment-1", "global-finance"))
      .resolves.toBe(true);

    tx.userPosition.findMany.mockResolvedValue([]);
    tx.position.findMany.mockResolvedValue([]);
    await expect(service.canViewApprovalFlow("payment_request", "payment-1", "unrelated-user"))
      .resolves.toBe(false);
    await expect(service.assertCanDownloadApprovalFormByBusiness(
      "payment_request",
      "payment-1",
      "global-finance"
    )).rejects.toThrow("当前业务尚未完成审批，暂不能下载审批单");
  });

  it("在审批单生成前拒绝未支持的业务类型", async () => {
    const prisma = { $transaction: jest.fn() } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanDownloadApprovalFormByBusiness(
      "unknown_business",
      "business-1",
      "user-1"
    )).rejects.toThrow("当前业务类型不支持下载审批单");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["退回草稿", "draft", "approved"],
    ["新一轮审批中", "in_approval", "in_progress"]
  ])("合同%s时拒绝当前审批单下载授权", async (
    _label,
    versionStatus,
    latestApprovalStatus
  ) => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: versionStatus
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "latest-approval",
          applicantUserId: "owner-1",
          status: latestApprovalStatus
        })
      },
      approvalActionLog: { findFirst: jest.fn() },
      userPosition: { findMany: jest.fn() },
      projectMember: { findMany: jest.fn() },
      position: { findMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanDownloadContractApprovalForm(
      "version-1",
      "owner-1"
    )).rejects.toThrow("当前合同尚未完成审批，暂不能下载审批单");
    expect(tx.approvalActionLog.findFirst).not.toHaveBeenCalled();
  });

  it("合同新一轮审批通过后按最新实例开放当前审批单", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          status: "approved_pending_seal"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          ownerUserId: "owner-1",
          voidedAt: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "new-approved",
          applicantUserId: "owner-1",
          status: "approved"
        })
      },
      approvalActionLog: { findFirst: jest.fn() },
      userPosition: { findMany: jest.fn() },
      projectMember: { findMany: jest.fn() },
      position: { findMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.assertCanDownloadContractApprovalForm(
      "version-1",
      "owner-1"
    )).resolves.toBeUndefined();
    expect(tx.approvalInstance.findFirst).toHaveBeenCalledWith({
      where: { businessType: "contract_version", businessId: "version-1" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
  });

  it("checks spot ownership before global-role and uploader shortcuts", async () => {
    const access = {
      resolveFileDownloadAccess: jest.fn().mockResolvedValue("denied")
    };
    const globalLookup = jest.fn();
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      access as unknown as SpotProcurementAccessService
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: globalLookup },
      position: { findMany: jest.fn() }
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string; uploadedByUserId: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "spot-pending-pdf", uploadedByUserId: "global-uploader" },
        "global-uploader"
      )
    ).rejects.toThrow("当前账号无权下载该零星采购资料");
    expect(access.resolveFileDownloadAccess).toHaveBeenCalledWith(
      "spot-pending-pdf",
      "global-uploader",
      tx
    );
    expect(globalLookup).not.toHaveBeenCalled();
  });

  it("allows only an expense claim participant to download a new-domain expense attachment", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      expenseAttachmentBinding: jest.fn().mockResolvedValue([{
        expenseClaimId: "claim-1",
        attachedByUserId: "handler-1",
        removedAt: null
      }]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          applicantUserId: "applicant-1",
          handledByUserId: "handler-1",
          approvalInstanceId: null
        })
      }
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string; uploadedByUserId: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "expense-file-1", uploadedByUserId: "uploader-1" }, "handler-1")
    ).resolves.toBeUndefined();
    expect(tx.expenseAttachmentBinding).toHaveBeenCalledWith("expense-file-1");
  });

  it("fails closed for a nonparticipant requesting a new-domain expense attachment", async () => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      expenseAttachmentBinding: jest.fn().mockResolvedValue([{
        expenseClaimId: "claim-1",
        attachedByUserId: "handler-1",
        removedAt: null
      }]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          applicantUserId: "applicant-1",
          handledByUserId: "handler-1",
          approvalInstanceId: null
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string; uploadedByUserId: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(legacyFileTransaction(tx), { id: "expense-file-1", uploadedByUserId: "uploader-1" }, "stranger-1")
    ).rejects.toThrow("当前账号无权下载该费用附件");
  });

  it.each([
    ["ContractBankVerificationRequest", "当前账号无权访问银行核验依据"]
  ])("enforces the project role for %s even when the requester uploaded the evidence", async (table, message) => {
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const projectFileBinding = jest.fn(async (source: string) =>
      source === table ? [{ projectId: "project-1" }] : []
    );
    const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      projectFileBinding,
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    });

    await expect(service["assertCanDownloadFileObject"](
      tx as never,
      { id: "project-evidence-1", uploadedByUserId: "uploader-1" } as never,
      "uploader-1"
    )).rejects.toThrow(message);
    expect(projectFileBinding).toHaveBeenLastCalledWith(table, "project-evidence-1");
  });

  it("allows a receipt-only file after checking that no other business binding exists", async () => {
    const access = {
      resolveFileDownloadAccess: jest
        .fn()
        .mockResolvedValue("allowed")
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      access as unknown as SpotProcurementAccessService
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue({ id: "photo-1" })
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "receipt-only-file" },
        "receipt-viewer"
      )
    ).resolves.toBeUndefined();
  });

  it("fails closed when an otherwise accessible receipt file has another business binding", async () => {
    const access = {
      resolveFileDownloadAccess: jest
        .fn()
        .mockResolvedValue("allowed")
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      access as unknown as SpotProcurementAccessService
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue({ id: "photo-1" })
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([])
      },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ fileId: "mixed-binding-file" }])
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "mixed-binding-file" },
        "receipt-viewer"
      )
    ).rejects.toThrow(
      "资料文件存在跨业务绑定冲突，暂不能下载"
    );
  });

  it("allows an accessible refund voucher when its refund is the only business binding", async () => {
    const access = {
      resolveFileDownloadAccess: jest.fn().mockResolvedValue("allowed")
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      access as unknown as SpotProcurementAccessService
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([{ id: "refund-1" }])
      },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "refund-only-voucher" },
        "refund-viewer"
      )
    ).resolves.toBeUndefined();
  });

  it("fails closed when an accessible refund voucher has another business binding", async () => {
    const access = {
      resolveFileDownloadAccess: jest.fn().mockResolvedValue("allowed")
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      access as unknown as SpotProcurementAccessService
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementRefund: {
        findMany: jest.fn().mockResolvedValue([{ id: "refund-1" }])
      },
      spotProcurementPaymentInvoice: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ fileId: "mixed-refund-voucher" }])
    };

    await expect(
      (
        service as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string },
            actorUserId: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(
        legacyFileTransaction(tx),
        { id: "mixed-refund-voucher" },
        "refund-viewer"
      )
    ).rejects.toThrow(
      "资料文件存在跨业务绑定冲突，暂不能下载"
    );
  });

  it.each([
    ["invoice_record", "InvoiceRecord.fileId"],
    ["no_invoice", "NoInvoiceConfirmation.proofFileId"],
    [
      "invoice_exception",
      "InvoiceExceptionConfirmation.proofFileId"
    ]
  ])(
    "allows an accessible %s evidence file when its exact binding is the only binding",
    async (kind) => {
      const access = {
        resolveFileDownloadAccess: jest.fn().mockResolvedValue("allowed")
      };
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage,
        access as unknown as SpotProcurementAccessService
      );
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceiptPhoto: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        spotProcurementRefund: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPaymentInvoice: {
          findMany: jest.fn().mockResolvedValue([])
        },
        invoiceRecord: {
          findMany: jest
            .fn()
            .mockResolvedValue(kind === "invoice_record" ? [{ id: "invoice-1" }] : [])
        },
        noInvoiceConfirmation: {
          findMany: jest
            .fn()
            .mockResolvedValue(kind === "no_invoice" ? [{ id: "no-invoice-1" }] : [])
        },
        invoiceExceptionConfirmation: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              kind === "invoice_exception"
                ? [{ id: "invoice-exception-1" }]
                : []
            )
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };

      await expect(
        (
          service as unknown as {
            assertCanDownloadFileObject(
              client: unknown,
              file: { id: string },
              actorUserId: string
            ): Promise<void>;
          }
        ).assertCanDownloadFileObject(
          legacyFileTransaction(tx),
          { id: "invoice-evidence-file" },
          "invoice-viewer"
        )
      ).resolves.toBeUndefined();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["second_evidence_binding", "other_business_binding"])(
    "fails closed when accessible invoice evidence has %s",
    async (conflict) => {
      const access = {
        resolveFileDownloadAccess: jest.fn().mockResolvedValue("allowed")
      };
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage,
        access as unknown as SpotProcurementAccessService
      );
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceiptPhoto: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        spotProcurementRefund: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPaymentInvoice: {
          findMany: jest.fn().mockResolvedValue([])
        },
        invoiceRecord: {
          findMany: jest.fn().mockResolvedValue([{ id: "invoice-1" }])
        },
        noInvoiceConfirmation: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              conflict === "second_evidence_binding"
                ? [{ id: "no-invoice-1" }]
                : []
            )
        },
        invoiceExceptionConfirmation: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest
          .fn()
          .mockResolvedValue(
            conflict === "other_business_binding"
              ? [{ fileId: "invoice-evidence-file" }]
              : []
          )
      };

      await expect(
        (
          service as unknown as {
            assertCanDownloadFileObject(
              client: unknown,
              file: { id: string },
              actorUserId: string
            ): Promise<void>;
          }
        ).assertCanDownloadFileObject(
          legacyFileTransaction(tx),
          { id: "invoice-evidence-file" },
          "invoice-viewer"
        )
      ).rejects.toThrow("资料文件存在跨业务绑定冲突，暂不能下载");
    }
  );

  it("allows a global invoice file when its repair resolution is the exact same invoice-and-file pair", async () => {
    const file = {
      id: "global-invoice-repair-file-1",
      bucket: "private-local",
      objectKey: "uploads/global-invoice-repair-file-1.pdf",
      originalName: "全局发票修复附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      uploadedByUserId: "uploader-1",
      storageStatus: "active",
      contentSha256: null
    };
    const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([{
          id: "global-invoice-replacement-1",
          projectId: null,
          sourceBusinessType: "global_clearing_invoice_reissue"
        }])
      },
      invoiceEvidenceRepairResolution: {
        findMany: jest.fn().mockResolvedValue([{
          replacementInvoiceRecordId: "global-invoice-replacement-1",
          replacementFileId: file.id
        }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "uploader-1", isActive: true })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
        const sql = (query as { strings?: readonly string[] }).strings?.join("") ?? "";
        return sql.includes('"InvoiceEvidenceRepairResolution"')
          ? [{ fileId: file.id }]
          : [];
      })
    });
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as never, storage as never);

    await expect(service.createDownloadTicket(file.id, {
      actorUserId: "uploader-1",
      downloadReason: "全局发票证据修复复核"
    })).resolves.toEqual(expect.objectContaining({ fileId: file.id }));
    expect(tx.invoiceEvidenceRepairResolution.findMany).toHaveBeenCalledWith({
      where: { replacementFileId: file.id },
      select: {
        replacementInvoiceRecordId: true,
        replacementFileId: true
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "file.download.ticket",
      metadata: expect.objectContaining({
        actualActorUserId: "uploader-1",
        delegatorUserId: null,
        invoiceRecordId: "global-invoice-replacement-1"
      })
    }));
  });

  it.each([
    "resolution_for_another_invoice",
    "another_business_binding",
    "resolution_client_unavailable"
  ])(
    "fails closed for a global-invoice repair file with %s",
    async (conflict) => {
      const file = {
        id: `global-invoice-repair-conflict-${conflict}`,
        bucket: "private-local",
        objectKey: `uploads/global-invoice-repair-conflict-${conflict}.pdf`,
        originalName: "全局发票修复附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
        uploadedByUserId: "uploader-1",
        storageStatus: "active",
        contentSha256: null
      };
      const resolutionClient = conflict === "resolution_client_unavailable"
        ? undefined
        : {
            findMany: jest.fn().mockResolvedValue([{
              replacementInvoiceRecordId:
                conflict === "resolution_for_another_invoice"
                  ? "global-invoice-other"
                  : "global-invoice-replacement-1",
              replacementFileId: file.id
            }])
          };
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        invoiceRecord: {
          findMany: jest.fn().mockResolvedValue([{
            id: "global-invoice-replacement-1",
            projectId: null,
            sourceBusinessType: "global_clearing_invoice_reissue"
          }])
        },
        invoiceEvidenceRepairResolution: resolutionClient,
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "uploader-1", isActive: true })
        },
        $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
          const sql = (query as { strings?: readonly string[] }).strings?.join("") ?? "";
          if (conflict === "another_business_binding") {
            return [{ fileId: file.id }];
          }
          if (
            conflict === "resolution_client_unavailable" &&
            sql.includes('"InvoiceEvidenceRepairResolution"')
          ) {
            return [{ fileId: file.id }];
          }
          return [];
        })
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
      } as unknown as PrismaService;
      const service = new FileService(prisma, audit as never, storage as never);

      await expect(service.createDownloadTicket(file.id, {
        actorUserId: "uploader-1",
        downloadReason: "全局发票证据修复复核"
      })).rejects.toThrow("资料文件存在跨业务绑定冲突，暂不能下载");
      expect(storage.read).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("issues a short-lived ticket to the current active uploader of an exactly bound global invoice file", async () => {
    const file = {
      id: "global-invoice-file-1",
      bucket: "private-local",
      objectKey: "uploads/global-invoice-file-1.pdf",
      originalName: "全局发票.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      uploadedByUserId: "uploader-1",
      storageStatus: "active",
      contentSha256: null
    };
    const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([{
          id: "global-invoice-1",
          projectId: null,
          sourceBusinessType: "global_clearing_invoice"
        }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "uploader-1", isActive: true })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const spotAccess = {
      resolveFileDownloadAccess: jest.fn().mockResolvedValue("denied")
    };
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      spotAccess as unknown as SpotProcurementAccessService
    );

    const ticket = await service.createDownloadTicket(file.id, {
      actorUserId: "uploader-1",
      downloadReason: "全局发票复核"
    });

    expect(ticket.downloadUrl).toContain("expiresAt=");
    expect(spotAccess.resolveFileDownloadAccess).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      actorUserId: "uploader-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: file.id,
      metadata: expect.objectContaining({
        actualActorUserId: "uploader-1",
        delegatorUserId: null,
        invoiceRecordId: "global-invoice-1"
      })
    }));
  });

  it.each(["finance_accountant", "finance_director"])(
    "allows a current active global %s to download an exactly bound global invoice file",
    async (roleKey) => {
      const file = {
        id: `global-${roleKey}-file`,
        bucket: "private-local",
        objectKey: `uploads/global-${roleKey}-file.pdf`,
        originalName: "全局发票.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
        uploadedByUserId: "other-uploader",
        storageStatus: "active",
        contentSha256: null
      };
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        invoiceRecord: {
          findMany: jest.fn().mockResolvedValue([{
            id: `global-${roleKey}-invoice`,
            projectId: null,
            sourceBusinessType: "global_clearing_invoice"
          }])
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: `${roleKey}-1`, isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: `position-${roleKey}` }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: `position-${roleKey}`, key: roleKey }])
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
      } as unknown as PrismaService;
      const spotAccess = { resolveFileDownloadAccess: jest.fn().mockResolvedValue("denied") };
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage,
        spotAccess as unknown as SpotProcurementAccessService
      );

      await expect(service.createDownloadTicket(file.id, {
        actorUserId: `${roleKey}-1`,
        downloadReason: "全局发票复核"
      })).resolves.toEqual(expect.objectContaining({ fileId: file.id }));
      expect(spotAccess.resolveFileDownloadAccess).not.toHaveBeenCalled();
    }
  );

  it.each(["project_manager", "super_admin"])(
    "denies and audits a current active global-invoice requester with only %s",
    async (roleKey) => {
      const file = {
        id: `global-denied-${roleKey}-file`,
        bucket: "private-local",
        objectKey: `uploads/global-denied-${roleKey}-file.pdf`,
        originalName: "全局发票.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
        uploadedByUserId: "other-uploader",
        storageStatus: "active",
        contentSha256: null
      };
      const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        invoiceRecord: {
          findMany: jest.fn().mockResolvedValue([{
            id: `global-denied-${roleKey}-invoice`,
            projectId: null,
            sourceBusinessType: "global_clearing_invoice"
          }])
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "requester-1", isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: `position-${roleKey}` }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: `position-${roleKey}`, key: roleKey }])
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      });
      const prisma = {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
      } as unknown as PrismaService;
      const service = new FileService(prisma, audit as never, storage as never);

      await expect(service.createDownloadTicket(file.id, {
        actorUserId: "requester-1",
        downloadReason: "全局发票复核"
      })).rejects.toThrow("当前账号无权下载该全局发票附件");
      expect(audit.record).toHaveBeenCalledWith(tx, {
        actorUserId: "requester-1",
        action: "file.download.denied",
        businessType: "file_object",
        businessId: file.id,
        metadata: {
          reasonCode: "global_invoice_file_not_authorized",
          actualActorUserId: "requester-1",
          delegatorUserId: null,
          resourceType: "invoice_record",
          resourceId: `global-denied-${roleKey}-invoice`,
          invoiceRecordId: `global-denied-${roleKey}-invoice`
        }
      });
    }
  );

  it("rejects and audits an inactive global-invoice uploader", async () => {
    const file = {
      id: "global-inactive-uploader-file",
      bucket: "private-local",
      objectKey: "uploads/global-inactive-uploader-file.pdf",
      originalName: "全局发票.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      uploadedByUserId: "inactive-uploader",
      storageStatus: "active",
      contentSha256: null
    };
    const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([{
          id: "global-inactive-uploader-invoice",
          projectId: null,
          sourceBusinessType: "global_clearing_invoice"
        }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "inactive-uploader", isActive: false })
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as never, storage as never);

    await expect(service.createDownloadTicket(file.id, {
      actorUserId: "inactive-uploader",
      downloadReason: "全局发票复核"
    })).rejects.toThrow("当前账号无权下载该全局发票附件");
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      metadata: expect.objectContaining({ reasonCode: "actual_actor_inactive" })
    }));
  });

  it("binds a delegated global-invoice ticket to the exact actor, delegator and invoice and revalidates it at read time", async () => {
    let delegationEnabled = true;
    const file = {
      id: "global-delegated-file",
      bucket: "private-local",
      objectKey: "uploads/global-delegated-file.pdf",
      originalName: "全局发票.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      uploadedByUserId: "other-uploader",
      storageStatus: "active",
      contentSha256: null
    };
    const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([{
          id: "global-delegated-invoice",
          projectId: null,
          sourceBusinessType: "global_clearing_invoice_reissue"
        }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "actual-actor", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "actual-actor", isActive: true },
          { id: "finance-director-1", isActive: true }
        ])
      },
      approvalDelegation: {
        findMany: jest.fn().mockImplementation(async () =>
          delegationEnabled ? [{ fromUserId: "finance-director-1" }] : []
        )
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: { userId: string } }) =>
          where.userId === "finance-director-1"
            ? [{ positionId: "position-finance-director" }]
            : []
        )
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{
          id: "position-finance-director",
          key: "finance_director"
        }])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    });
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx))),
      wageApprovedSourceVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as never, storage as never);

    const ticket = await service.createDownloadTicket(file.id, {
      actorUserId: "actual-actor",
      delegatorUserId: "finance-director-1",
      downloadReason: "全局发票复核"
    });
    const ticketQuery = new URL(`http://local.test${ticket.downloadUrl}`).searchParams;
    expect(ticketQuery.get("delegatorUserId")).toBe("finance-director-1");
    expect(tx.approvalDelegation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        toUserId: "actual-actor",
        actionKey: "clearing.confirm",
        resourceType: "invoice_record",
        resourceId: "global-delegated-invoice",
        enabled: true
      })
    }));
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      metadata: expect.objectContaining({
        actualActorUserId: "actual-actor",
        delegatorUserId: "finance-director-1",
        resourceId: "global-delegated-invoice"
      })
    }));

    delegationEnabled = false;
    await expect(service.readPrivateFile(file.id, {
      actorUserId: "actual-actor",
      delegatorUserId: "finance-director-1",
      expiresAt: ticketQuery.get("expiresAt")!,
      downloadReason: ticketQuery.get("downloadReason")!,
      accessMode: "download",
      jti: ticketQuery.get("jti")!,
      token: ticketQuery.get("token")!
    })).rejects.toThrow("当前账号无权下载该全局发票附件");
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenLastCalledWith(tx, expect.objectContaining({
      action: "file.download.denied",
      metadata: expect.objectContaining({
        reasonCode: "invalid_delegation",
        actualActorUserId: "actual-actor",
        delegatorUserId: "finance-director-1",
        resourceId: "global-delegated-invoice"
      })
    }));
  });

  it.each(["disabled", "expired", "cross_scope"])(
    "rejects an explicitly supplied %s global-invoice delegation",
    async () => {
      const file = {
        id: "global-invalid-delegation-file",
        bucket: "private-local",
        objectKey: "uploads/global-invalid-delegation-file.pdf",
        originalName: "全局发票.pdf",
        mimeType: "application/pdf",
        sizeBytes: 12,
        uploadedByUserId: "other-uploader",
        storageStatus: "active",
        contentSha256: null
      };
      const tx = legacyFileTransaction({
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        invoiceRecord: {
          findMany: jest.fn().mockResolvedValue([{
            id: "global-invalid-delegation-invoice",
            projectId: null,
            sourceBusinessType: "global_clearing_invoice_red"
          }])
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "actual-actor", isActive: true }),
          findMany: jest.fn().mockResolvedValue([
            { id: "actual-actor", isActive: true },
            { id: "finance-director-1", isActive: true }
          ])
        },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      });
      const prisma = {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
      } as unknown as PrismaService;
      const service = new FileService(prisma, audit as never, storage as never);

      await expect(service.createDownloadTicket(file.id, {
        actorUserId: "actual-actor",
        delegatorUserId: "finance-director-1",
        downloadReason: "全局发票复核"
      })).rejects.toThrow("当前账号无权下载该全局发票附件");
      expect(audit.record).toHaveBeenLastCalledWith(tx, expect.objectContaining({
        action: "file.download.denied",
        metadata: expect.objectContaining({ reasonCode: "invalid_delegation" })
      }));
    }
  );

  it("fails closed outside test when file download secret is missing", () => {
    const previous = {
      nodeEnv: process.env.NODE_ENV,
      secret: process.env.FILE_DOWNLOAD_SECRET
    };
    process.env.NODE_ENV = "development";
    delete process.env.FILE_DOWNLOAD_SECRET;

    try {
      expect(
        () =>
          new FileService(
            {} as PrismaService,
            audit as unknown as AuditService,
            storage as unknown as PrivateFileStorage
          )
      ).toThrow("FILE_DOWNLOAD_SECRET");
    } finally {
      process.env.NODE_ENV = previous.nodeEnv;
      if (previous.secret === undefined) delete process.env.FILE_DOWNLOAD_SECRET;
      else process.env.FILE_DOWNLOAD_SECRET = previous.secret;
    }
  });

  it("rejects private storage object keys outside the configured root", async () => {
    const previousRoot = process.env.FILE_STORAGE_ROOT;
    process.env.FILE_STORAGE_ROOT = "/private/tmp/private-root";

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.read("../private-root-evil/file.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
    } finally {
      if (previousRoot === undefined) {
        delete process.env.FILE_STORAGE_ROOT;
      } else {
        process.env.FILE_STORAGE_ROOT = previousRoot;
      }
    }
  });

  it("deletes local private files and treats a missing object as success", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = join(temporaryRoot, "private");

    try {
      const privateStorage = new PrivateFileStorage();
      expect(() => privateStorage.onModuleInit()).not.toThrow();
      await privateStorage.write("uploads/file.pdf", Buffer.from("%PDF-1.4\nabc"));
      await expect(privateStorage.read("uploads/file.pdf")).resolves.toEqual(
        Buffer.from("%PDF-1.4\nabc")
      );

      await privateStorage.write("uploads/file.pdf", Buffer.from("updated-private-file"));
      await expect(privateStorage.read("uploads/file.pdf")).resolves.toEqual(
        Buffer.from("updated-private-file")
      );

      await expect(privateStorage.delete("uploads/file.pdf")).resolves.toBeUndefined();
      await expect(readFile(join(temporaryRoot, "private/uploads/file.pdf"))).rejects.toMatchObject({
        code: "ENOENT"
      });
      await expect(privateStorage.delete("uploads/file.pdf")).resolves.toBeUndefined();
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects a local read through an intermediate symlink outside the root", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideRoot = join(temporaryRoot, "outside");
    const outsideFile = join(outsideRoot, "file.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(privateRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await writeFile(outsideFile, "outside-file");
    await symlink(outsideRoot, join(privateRoot, "uploads"), "dir");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.read("uploads/file.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects reading a target symlink that points outside the root", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideFile = join(temporaryRoot, "outside.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(join(privateRoot, "uploads"), { recursive: true });
    await writeFile(outsideFile, "outside-file");
    await symlink(outsideFile, join(privateRoot, "uploads/file.pdf"), "file");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.read("uploads/file.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects a local write through an intermediate symlink without creating outside files", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideRoot = join(temporaryRoot, "outside");
    const outsideTarget = join(outsideRoot, "nested/file.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(privateRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await symlink(outsideRoot, join(privateRoot, "uploads"), "dir");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(
        privateStorage.write("uploads/nested/file.pdf", Buffer.from("%PDF-1.4\nabc"))
      ).rejects.toThrow("私有文件路径无效，系统已阻止本次文件读取。");
      await expect(readFile(outsideTarget)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects writing a target symlink without modifying its outside target", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideFile = join(temporaryRoot, "outside.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(join(privateRoot, "uploads"), { recursive: true });
    await writeFile(outsideFile, "outside-file");
    await symlink(outsideFile, join(privateRoot, "uploads/file.pdf"), "file");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(
        privateStorage.write("uploads/file.pdf", Buffer.from("%PDF-1.4\nabc"))
      ).rejects.toThrow("私有文件路径无效，系统已阻止本次文件读取。");
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("uses fixed messages for missing reads and local filesystem write failures", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(join(privateRoot, "uploads/folder.pdf"), { recursive: true });

    try {
      const privateStorage = new PrivateFileStorage();
      const readError = await privateStorage.read("uploads/missing.pdf").catch((reason) => reason);
      const writeError = await privateStorage
        .write("uploads/folder.pdf", Buffer.from("%PDF-1.4\nabc"))
        .catch((reason) => reason);

      expect(readError).toBeInstanceOf(NotFoundException);
      expect(readError).toEqual(
        expect.objectContaining({
          status: 404,
          message: "凭证文件暂缺失或未上传完成，请核对后重新上传"
        })
      );
      expect(writeError).toEqual(expect.objectContaining({ message: "本地文件写入失败" }));
      expect(String((readError as { message?: unknown }).message)).not.toContain(temporaryRoot);
      expect(String((writeError as { message?: unknown }).message)).not.toContain(temporaryRoot);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects an unsafe COS delete key before making a network request", async () => {
    const previous = snapshotStorageEnv();
    process.env.FILE_STORAGE_DRIVER = "cos";
    const fetchMock = jest.spyOn(globalThis, "fetch");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.delete("../outside.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("rejects an out-of-root delete without touching the outside file", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const outsideFile = join(temporaryRoot, "outside.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = join(temporaryRoot, "private");
    await writeFile(outsideFile, "outside-file");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.delete("../outside.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects a local delete through an intermediate symlink outside the root", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideRoot = join(temporaryRoot, "outside");
    const outsideFile = join(outsideRoot, "file.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(privateRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });
    await writeFile(outsideFile, "outside-file");
    await symlink(outsideRoot, join(privateRoot, "uploads"), "dir");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.delete("uploads/file.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("rejects deleting a target symlink that points outside the root", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    const outsideFile = join(temporaryRoot, "outside.pdf");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(join(privateRoot, "uploads"), { recursive: true });
    await writeFile(outsideFile, "outside-file");
    await symlink(outsideFile, join(privateRoot, "uploads/file.pdf"), "file");

    try {
      const privateStorage = new PrivateFileStorage();

      await expect(privateStorage.delete("uploads/file.pdf")).rejects.toThrow(
        "私有文件路径无效，系统已阻止本次文件读取。"
      );
      await expect(readFile(outsideFile, "utf8")).resolves.toBe("outside-file");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("hides local paths when canonical path validation fails", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(privateRoot, { recursive: true });
    await symlink("loop-b", join(privateRoot, "loop-a"));
    await symlink("loop-a", join(privateRoot, "loop-b"));

    try {
      const privateStorage = new PrivateFileStorage();
      const error = await privateStorage.delete("loop-a/file.pdf").catch((reason) => reason);

      expect(error).toEqual(
        expect.objectContaining({ message: "本地文件存储路径校验失败" })
      );
      expect(String((error as { message?: unknown }).message)).not.toContain(temporaryRoot);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it("hides local paths when deleting an existing directory fails", async () => {
    const previous = snapshotStorageEnv();
    const temporaryRoot = await mkdtemp(join(tmpdir(), "jiangkong-private-storage-"));
    const privateRoot = join(temporaryRoot, "private");
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = privateRoot;
    await mkdir(join(privateRoot, "uploads/folder"), { recursive: true });

    try {
      const privateStorage = new PrivateFileStorage();
      const error = await privateStorage.delete("uploads/folder").catch((reason) => reason);

      expect(error).toEqual(expect.objectContaining({ message: "本地文件删除失败" }));
      expect(String((error as { message?: unknown }).message)).not.toContain(temporaryRoot);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
      restoreStorageEnv(previous);
    }
  });

  it.each([204, 299, 404])(
    "deletes a private COS object idempotently when COS returns %s",
    async (status) => {
      const previous = snapshotStorageEnv();
      configureCosStorage();
      const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: status >= 200 && status < 300,
        status,
        arrayBuffer: async () => new ArrayBuffer(0)
      } as Response);
      const dateNowMock = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

      try {
        const privateStorage = new PrivateFileStorage();

        await expect(privateStorage.delete("uploads/合同.pdf")).resolves.toBeUndefined();
        expect(fetchMock).toHaveBeenCalledWith(
          "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E5%90%88%E5%90%8C.pdf",
          expect.objectContaining({
            method: "DELETE",
            headers: expect.objectContaining({
              Host: "private-bucket.cos.ap-guangzhou.myqcloud.com",
              Authorization:
                "q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1700000000;1700000600" +
                "&q-key-time=1700000000;1700000600&q-header-list=host&q-url-param-list=" +
                "&q-signature=02badb510ed63c81d6977c447ee4631fdf0a2e00"
            })
          })
        );
      } finally {
        dateNowMock.mockRestore();
        fetchMock.mockRestore();
        restoreStorageEnv(previous);
      }
    }
  );

  it("uses a safe business message when COS delete fails", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 500,
      arrayBuffer: async () => new ArrayBuffer(0)
    } as Response);

    try {
      const privateStorage = new PrivateFileStorage();
      const action = privateStorage.delete("uploads/file.pdf");

      await expect(action).rejects.toThrow("私有文件从对象存储删除失败，请稍后重试或联系管理员");
      await expect(action).rejects.not.toThrow("secret-key");
    } finally {
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it.each(["COS_BUCKET", "COS_REGION", "COS_SECRET_ID", "COS_SECRET_KEY"] as const)(
    "fails storage startup when %s is missing without exposing configured values",
    (missingKey) => {
      const previous = snapshotStorageEnv();
      configureCosStorage();
      process.env.COS_SECRET_ID = "configured-secret-id";
      process.env.COS_SECRET_KEY = "configured-secret-key";
      process.env.COS_BUCKET = "configured-private-bucket";
      delete process.env[missingKey];

      try {
        const privateStorage = new PrivateFileStorage();
        expect(() => privateStorage.onModuleInit()).toThrow(missingKey);
        let errorMessage = "";
        try {
          privateStorage.assertConfigured();
        } catch (error) {
          errorMessage = String(error);
        }
        expect(errorMessage).toContain(missingKey);
        expect(errorMessage).not.toContain("configured-secret-id");
        expect(errorMessage).not.toContain("configured-secret-key");
        expect(errorMessage).not.toContain("configured-private-bucket");
      } finally {
        restoreStorageEnv(previous);
      }
    }
  );

  it("validates complete COS configuration at startup without contacting COS", () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const fetchMock = jest.spyOn(globalThis, "fetch");

    try {
      const privateStorage = new PrivateFileStorage();

      expect(() => privateStorage.onModuleInit()).not.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it.each(["", "   ", "/", "."])(
    "rejects an unsafe local storage root %j without touching the filesystem",
    (root) => {
      const previous = snapshotStorageEnv();
      process.env.FILE_STORAGE_DRIVER = "local";
      process.env.FILE_STORAGE_ROOT = root;

      try {
        const privateStorage = new PrivateFileStorage();

        expect(() => privateStorage.onModuleInit()).toThrow("FILE_STORAGE_ROOT");
      } finally {
        restoreStorageEnv(previous);
      }
    }
  );

  it("accepts the default local storage root without creating it during startup", () => {
    const previous = snapshotStorageEnv();
    process.env.FILE_STORAGE_DRIVER = "local";
    delete process.env.FILE_STORAGE_ROOT;

    try {
      const privateStorage = new PrivateFileStorage();

      expect(() => privateStorage.onModuleInit()).not.toThrow();
    } finally {
      restoreStorageEnv(previous);
    }
  });

  it("strictly reads the COS generation and matching bytes from one whole GET", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const file = Buffer.from("verified original");
    const remote = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(file.toString(), {
      headers: { "x-cos-version-id": "object+generation/1=" }
    }));
    try {
      const storage = new PrivateFileStorage();
      const result = await storage.readVerifiedVersion({
        bucket: "private-bucket", objectKey: "uploads/签章.pdf", sizeBytes: file.length,
        contentSha256: createHash("sha256").update(file).digest("hex")
      });
      expect(result).toEqual({ buffer: file, objectGeneration: "object+generation/1=" });
      expect(remote).toHaveBeenCalledTimes(1);
      expect(remote).toHaveBeenCalledWith(
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E7%AD%BE%E7%AB%A0.pdf",
        expect.objectContaining({ method: "GET", redirect: "error" })
      );
    } finally {
      remote.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("uses the temporary COS token only on signed upload and fixed generation reads", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    process.env.COS_SESSION_TOKEN = "synthetic+temporary/token=";
    const file = Buffer.from("verified original");
    const generation = "first+version";
    const remote = jest.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(new Response(file.toString(), { headers: { "x-cos-version-id": generation } }));
    try {
      const storage = new PrivateFileStorage();
      await storage.write("uploads/signed.pdf", file);
      await expect(storage.readVerifiedVersion({
        bucket: "private-bucket", objectKey: "uploads/signed.pdf", sizeBytes: file.length,
        contentSha256: createHash("sha256").update(file).digest("hex"), expectedGeneration: generation
      })).resolves.toEqual({ buffer: file, objectGeneration: generation });

      const signedHeaders = expect.objectContaining({
        Authorization: expect.stringContaining("q-ak=secret-id"),
        "x-cos-security-token": "synthetic+temporary/token="
      });
      expect(remote).toHaveBeenNthCalledWith(1,
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/signed.pdf",
        expect.objectContaining({ method: "PUT", redirect: "error", headers: signedHeaders })
      );
      expect(remote).toHaveBeenNthCalledWith(2,
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/signed.pdf?versionId=first%2Bversion",
        expect.objectContaining({ method: "GET", redirect: "error", headers: signedHeaders })
      );
    } finally {
      remote.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("rejects an invalid temporary COS token or origin before transport", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const remote = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      const storage = new PrivateFileStorage();
      process.env.COS_SESSION_TOKEN = "synthetic\r\ninvalid";
      expect(() => storage.assertConfigured()).toThrow("临时凭证格式无效");
      await expect(storage.write("uploads/signed.pdf", Buffer.from("signed"))).rejects.toThrow("临时凭证格式无效");
      process.env.COS_SESSION_TOKEN = "synthetic-valid-token";
      process.env.COS_BUCKET = "bucket@another-host";
      await expect(storage.write("uploads/signed.pdf", Buffer.from("signed"))).rejects.toThrow("私有文件上传");
      expect(remote).not.toHaveBeenCalled();
    } finally {
      remote.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  describe("strict COS version reads", () => {
    const file = Buffer.from("verified original");
    const expected = {
      bucket: "private-bucket", objectKey: "uploads/签章.pdf", sizeBytes: file.length,
      contentSha256: createHash("sha256").update(file).digest("hex")
    };
    const generation = "A/+==?!";
    let previous: ReturnType<typeof snapshotStorageEnv>;
    let remote: jest.SpyInstance;

    beforeEach(() => {
      previous = snapshotStorageEnv();
      configureCosStorage();
      process.env.FILE_UPLOAD_MAX_BYTES = "104857600";
      remote = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("synthetic COS transport failure"));
    });
    afterEach(() => {
      remote.mockRestore();
      restoreStorageEnv(previous);
    });

    it("signs and reads the exact generation without treating URL punctuation as a different object", async () => {
      const clock = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
      remote.mockResolvedValue(new Response(file.toString(), {
        headers: { "x-cos-version-id": generation, "content-length": String(file.length) }
      }));
      try {
        const result = await new PrivateFileStorage().readVerifiedVersion({
          ...expected, objectKey: "uploads/签章?#%! .pdf", expectedGeneration: generation
        });
        expect(result).toEqual({ buffer: file, objectGeneration: generation });
        expect(remote).toHaveBeenCalledTimes(1);
        expect(remote).toHaveBeenCalledWith(
          "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E7%AD%BE%E7%AB%A0%3F%23%25%21%20.pdf?versionId=A%2F%2B%3D%3D%3F%21",
          expect.objectContaining({
            method: "GET", redirect: "error", signal: expect.any(AbortSignal),
            headers: expect.objectContaining({
              "Accept-Encoding": "identity",
              Authorization: "q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1700000000;1700000600" +
                "&q-key-time=1700000000;1700000600&q-header-list=host&q-url-param-list=versionid" +
                "&q-signature=b45dbf92e8d2cfc382b9455e9b253c493f4ddb6a"
            })
          })
        );
      } finally {
        clock.mockRestore();
      }
    });

    it.each([
      ["missing generation", {}],
      ["legacy null generation", { "x-cos-version-id": "null" }],
      ["duplicate generation", { "x-cos-version-id": "old, new" }],
      ["wrong pinned generation", { "x-cos-version-id": "wrong" }],
      ["range metadata on a whole response", { "x-cos-version-id": generation, "content-range": "bytes 0-16/17" }],
      ["declared length mismatch", { "x-cos-version-id": generation, "content-length": "1" }],
      ["nonidentity transfer encoding", { "x-cos-version-id": generation, "content-encoding": "gzip" }]
    ])("rejects %s without a fallback read", async (_case, headers) => {
      remote.mockResolvedValue(new Response(file.toString(), { headers: headers as Record<string, string> }));
      await expect(new PrivateFileStorage().readVerifiedVersion({ ...expected, expectedGeneration: generation }))
        .rejects.toThrow("资料文件版本或完整性暂无法核对");
      expect(remote).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["redirect", 302, "temporary redirect"],
      ["partial body", 206, file.toString()],
      ["unavailable version", 404, "private provider diagnostics"],
      ["short body", 200, file.toString().slice(1)],
      ["oversized body", 200, file.toString() + "!"],
      ["wrong hash at same size", 200, "x".repeat(file.length)]
    ] as const)("rejects %s without a fallback read", async (_case, status, body) => {
      remote.mockResolvedValue(new Response(body, { status, headers: { "x-cos-version-id": generation } }));
      await expect(new PrivateFileStorage().readVerifiedVersion(expected))
        .rejects.toThrow("资料文件版本或完整性暂无法核对");
      expect(remote).toHaveBeenCalledTimes(1);
    });

    it("rejects a transport failure and a previously redirected response without following either", async () => {
      const storage = new PrivateFileStorage();
      await expect(storage.readVerifiedVersion(expected)).rejects.toThrow("资料文件版本或完整性暂无法核对");
      const response = new Response(file.toString(), { headers: { "x-cos-version-id": generation } });
      Object.defineProperty(response, "redirected", { value: true });
      remote.mockResolvedValue(response);
      await expect(storage.readVerifiedVersion(expected)).rejects.toThrow("资料文件版本或完整性暂无法核对");
      expect(remote).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["wrong bucket", { bucket: "another-bucket" }],
      ["legacy pinned generation", { expectedGeneration: "null" }],
      ["generation containing a final newline", { expectedGeneration: "pinned\n" }],
      ["legacy missing hash", { contentSha256: "" }],
      ["hash containing a final newline", { contentSha256: expected.contentSha256 + "\n" }],
      ["invalid size", { sizeBytes: 0 }],
      ["unsafe key", { objectKey: "uploads/../secret.pdf" }]
    ])("rejects %s before any transport call", async (_case, patch) => {
      await expect(new PrivateFileStorage().readVerifiedVersion({ ...expected, ...patch }))
        .rejects.toThrow("资料文件版本或完整性暂无法核对");
      expect(remote).not.toHaveBeenCalled();
    });

    it("does not read local storage or an invalid COS origin as versioned evidence", async () => {
      process.env.FILE_STORAGE_DRIVER = "local";
      await expect(new PrivateFileStorage().readVerifiedVersion(expected))
        .rejects.toThrow("资料文件版本或完整性暂无法核对");
      process.env.FILE_STORAGE_DRIVER = "cos";
      process.env.COS_BUCKET = "private-bucket@another-host";
      await expect(new PrivateFileStorage().readVerifiedVersion({ ...expected, bucket: process.env.COS_BUCKET }))
        .rejects.toThrow("资料文件版本或完整性暂无法核对");
      expect(remote).not.toHaveBeenCalled();
    });
  });

  it("stores and reads private files from COS when enabled", async () => {
    const previous = {
      driver: process.env.FILE_STORAGE_DRIVER,
      secretId: process.env.COS_SECRET_ID,
      secretKey: process.env.COS_SECRET_KEY,
      bucket: process.env.COS_BUCKET,
      region: process.env.COS_REGION
    };
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_SECRET_ID = "secret-id";
    process.env.COS_SECRET_KEY = "secret-key";
    process.env.COS_BUCKET = "private-bucket";
    process.env.COS_REGION = "ap-guangzhou";
    const responseBody = Uint8Array.from(Buffer.from("cos-file"));
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => responseBody.buffer
    } as Response);
    const dateNowMock = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    try {
      const privateStorage = new PrivateFileStorage();

      await privateStorage.write("uploads/合同.pdf", Buffer.from("%PDF-1.4\nabc"));
      const buffer = await privateStorage.read("uploads/合同.pdf");

      expect(privateStorage.bucketName()).toBe("private-bucket");
      expect(buffer).toEqual(Buffer.from("cos-file"));
      const expectedMd5 = createHash("md5").update(Buffer.from("%PDF-1.4\nabc")).digest("base64");
      expect(fetchMock).toHaveBeenCalledWith(
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E5%90%88%E5%90%8C.pdf",
        expect.objectContaining({
          method: "PUT",
          headers: expect.objectContaining({
            Host: "private-bucket.cos.ap-guangzhou.myqcloud.com",
            "Content-MD5": expectedMd5,
            "x-cos-server-side-encryption": "AES256",
            Authorization: expect.stringContaining(
              "q-header-list=content-md5;host;x-cos-server-side-encryption"
            )
          }),
          body: new Uint8Array(Buffer.from("%PDF-1.4\nabc")),
          signal: expect.any(AbortSignal)
        })
      );

      expect(fetchMock).toHaveBeenLastCalledWith(
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E5%90%88%E5%90%8C.pdf",
        expect.objectContaining({
          method: "GET",
          signal: expect.any(AbortSignal),
          headers: expect.objectContaining({
            Authorization:
              "q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1700000000;1700000600" +
              "&q-key-time=1700000000;1700000600&q-header-list=host&q-url-param-list=" +
              "&q-signature=a69c3d8d01bd4da652ef8cb81548968625404997"
          })
        })
      );

      // Verify DELETE also attaches an AbortSignal timeout (#657).
      fetchMock.mockClear();
      await privateStorage.delete("uploads/合同.pdf");
      expect(fetchMock).toHaveBeenCalledWith(
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E5%90%88%E5%90%8C.pdf",
        expect.objectContaining({
          method: "DELETE",
          signal: expect.any(AbortSignal)
        })
      );

      // Verify zero-copy Uint8Array view (shares backing ArrayBuffer & byteOffset, no RAM doubling).
      const backing = Buffer.from("PREFIX-zero-copy-payload-SUFFIX");
      const sliced = backing.subarray(7, 24);
      fetchMock.mockClear();
      await privateStorage.write("uploads/zero-copy.bin", sliced);
      const putInit = fetchMock.mock.calls[0]?.[1] as { body?: Uint8Array } | undefined;
      expect(putInit?.body).toBeInstanceOf(Uint8Array);
      expect(putInit?.body?.buffer).toBe(sliced.buffer);
      expect(putInit?.body?.byteOffset).toBe(sliced.byteOffset);
      expect(putInit?.body?.byteLength).toBe(sliced.byteLength);
      expect(Buffer.from(putInit!.body!).toString("utf8")).toBe("zero-copy-payload");
    } finally {
      dateNowMock.mockRestore();
      fetchMock.mockRestore();
      if (previous.driver === undefined) delete process.env.FILE_STORAGE_DRIVER;
      else process.env.FILE_STORAGE_DRIVER = previous.driver;
      if (previous.secretId === undefined) delete process.env.COS_SECRET_ID;
      else process.env.COS_SECRET_ID = previous.secretId;
      if (previous.secretKey === undefined) delete process.env.COS_SECRET_KEY;
      else process.env.COS_SECRET_KEY = previous.secretKey;
      if (previous.bucket === undefined) delete process.env.COS_BUCKET;
      else process.env.COS_BUCKET = previous.bucket;
      if (previous.region === undefined) delete process.env.COS_REGION;
      else process.env.COS_REGION = previous.region;
    }
  });

  it("signs the raw Chinese COS path while requesting its encoded URL", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0)
    } as Response);
    const dateNowMock = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    try {
      const privateStorage = new PrivateFileStorage();

      const payload = Buffer.from("%PDF-1.4\nabc");
      const contentMd5 = createHash("md5").update(payload).digest("base64");
      const canonicalHeaders = [
        `content-md5=${encodeURIComponent(contentMd5)}`,
        `host=${encodeURIComponent("private-bucket.cos.ap-guangzhou.myqcloud.com")}`,
        "x-cos-server-side-encryption=AES256"
      ].join("&");
      const httpString = ["put", "/uploads/合同.pdf", "", canonicalHeaders, ""].join("\n");
      const keyTime = "1700000000;1700000600";
      const stringToSign = [
        "sha1",
        keyTime,
        createHash("sha1").update(httpString).digest("hex"),
        ""
      ].join("\n");
      const signKey = createHmac("sha1", "secret-key").update(keyTime).digest("hex");
      const expectedSignature = createHmac("sha1", signKey).update(stringToSign).digest("hex");

      await privateStorage.write("uploads/合同.pdf", payload);

      expect(fetchMock).toHaveBeenCalledWith(
        "https://private-bucket.cos.ap-guangzhou.myqcloud.com/uploads/%E5%90%88%E5%90%8C.pdf",
        expect.objectContaining({
          method: "PUT",
          headers: expect.objectContaining({
            "Content-MD5": contentMd5,
            "x-cos-server-side-encryption": "AES256",
            Authorization:
              "q-sign-algorithm=sha1&q-ak=secret-id&q-sign-time=1700000000;1700000600" +
              "&q-key-time=1700000000;1700000600&q-header-list=content-md5;host;x-cos-server-side-encryption" +
              `&q-url-param-list=&q-signature=${expectedSignature}`
          })
        })
      );
    } finally {
      dateNowMock.mockRestore();
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("allows disabling COS SSE via COS_SERVER_SIDE_ENCRYPTION=none while retaining Content-MD5 (#673)", async () => {
    const previous = snapshotStorageEnv();
    const previousSse = process.env.COS_SERVER_SIDE_ENCRYPTION;
    configureCosStorage();
    process.env.COS_SERVER_SIDE_ENCRYPTION = "none";
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0)
    } as Response);

    try {
      const privateStorage = new PrivateFileStorage();
      const payload = Buffer.from("rollback-sse-off");
      await privateStorage.write("uploads/rollback.pdf", payload);

      const putHeaders = (fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers;
      expect(putHeaders?.["Content-MD5"]).toBe(createHash("md5").update(payload).digest("base64"));
      expect(putHeaders?.["x-cos-server-side-encryption"]).toBeUndefined();
      expect(putHeaders?.Authorization).toContain("q-header-list=content-md5;host&");
    } finally {
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
      if (previousSse === undefined) delete process.env.COS_SERVER_SIDE_ENCRYPTION;
      else process.env.COS_SERVER_SIDE_ENCRYPTION = previousSse;
    }
  });

  it("validates COS_SERVER_SIDE_ENCRYPTION fail-fast in assertConfigured and sorts headers by ASCII code points (#673)", () => {
    const previous = snapshotStorageEnv();
    const previousSse = process.env.COS_SERVER_SIDE_ENCRYPTION;
    configureCosStorage();
    process.env.COS_SERVER_SIDE_ENCRYPTION = "AES128";

    try {
      const invalidStorage = new PrivateFileStorage();
      expect(() => invalidStorage.assertConfigured()).toThrow("私有对象存储服务端加密配置无效");

      process.env.COS_SERVER_SIDE_ENCRYPTION = "AES256";
      const validStorage = new PrivateFileStorage();
      expect(() => validStorage.assertConfigured()).not.toThrow();

      // Verify strict ASCII code-point order: '-' (45) < '_' (95), whereas UCA/localeCompare can diverge.
      const auth = (
        validStorage as unknown as {
          cosAuthorization: (
            method: "PUT",
            pathname: string,
            signedHeaders: Record<string, string>
          ) => string;
        }
      ).cosAuthorization("PUT", "/uploads/ascii.pdf", {
        "x_cos_custom": "b",
        "x-cos-server-side-encryption": "AES256",
        Host: "bucket.cos.ap-guangzhou.myqcloud.com",
        "Content-MD5": "abc+def=="
      });
      expect(auth).toContain(
        "q-header-list=content-md5;host;x-cos-server-side-encryption;x_cos_custom&"
      );
    } finally {
      restoreStorageEnv(previous);
      if (previousSse === undefined) delete process.env.COS_SERVER_SIDE_ENCRYPTION;
      else process.env.COS_SERVER_SIDE_ENCRYPTION = previousSse;
    }
  });

  it.each(["write", "read", "delete"] as const)("reports restricted storage for %s without provider detail leakage", async method => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const remote = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      "<Error><Code>UnavailableForLegalReasons</Code><Message>private billing message</Message></Error>",
      { status: 451 }
    ));
    const log = jest.spyOn(Logger.prototype, "error").mockImplementation();
    try {
      const storage = new PrivateFileStorage();
      const action = method === "write" ? storage.write("uploads/synthetic.png", Buffer.from("synthetic")) : storage[method]("uploads/synthetic.png");
      const error = await action.catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getStatus()).toBe(503);
      expect((error as Error).message).toContain("资料存储服务当前受限");
      expect(JSON.stringify((error as ServiceUnavailableException).getResponse())).not.toMatch(/private billing|UnavailableForLegalReasons|secret-key/);
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 451, cosErrorCode: "UnavailableForLegalReasons" }));
    } finally { remote.mockRestore(); log.mockRestore(); restoreStorageEnv(previous); }
  });

  it("logs sanitized COS diagnostics without exposing credentials or file names", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const objectKey = "uploads/历史接管合同.pdf";
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        [
          "<Error>",
          "<Code>SignatureDoesNotMatch</Code>",
          "<Message>敏感上游错误细节</Message>",
          "<RequestId>NjY4OGQ1YjRfMTIzNDU2Nw==</RequestId>",
          "</Error>"
        ].join(""),
        { status: 403 }
      )
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();

    try {
      const privateStorage = new PrivateFileStorage();
      const action = privateStorage.write(objectKey, Buffer.from("%PDF-1.4\nabc"));

      await expect(action).rejects.toThrow(
        "私有文件上传到对象存储失败，请稍后重试或联系管理员"
      );
      expect(loggerError).toHaveBeenCalledWith({
        event: "private_file_cos_request_failed",
        operation: "上传",
        statusCode: 403,
        cosErrorCode: "SignatureDoesNotMatch",
        cosRequestId: "NjY4OGQ1YjRfMTIzNDU2Nw==",
        objectKeyFingerprint: createHash("sha256").update(objectKey).digest("hex").slice(0, 16)
      });

      const loggedOutput = JSON.stringify(loggerError.mock.calls);
      expect(loggedOutput).not.toContain(objectKey);
      expect(loggedOutput).not.toContain("secret-id");
      expect(loggedOutput).not.toContain("secret-key");
      expect(loggedOutput).not.toContain("敏感上游错误细节");
    } finally {
      loggerError.mockRestore();
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("keeps COS transport failures observable without logging the upstream error", async () => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const objectKey = "uploads/历史接管合同.pdf";
    const fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error(`socket failure: secret-key ${objectKey}`));
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();

    try {
      const privateStorage = new PrivateFileStorage();
      const action = privateStorage.read(objectKey);

      await expect(action).rejects.toThrow(
        "资料文件暂时无法从对象存储读取，请稍后重试或联系管理员"
      );
      expect(loggerError).toHaveBeenCalledWith({
        event: "private_file_cos_request_failed",
        operation: "读取",
        failureType: "传输失败",
        objectKeyFingerprint: createHash("sha256").update(objectKey).digest("hex").slice(0, 16)
      });

      const loggedOutput = JSON.stringify(loggerError.mock.calls);
      expect(loggedOutput).not.toContain(objectKey);
      expect(loggedOutput).not.toContain("secret-key");
      expect(loggedOutput).not.toContain("socket failure");
    } finally {
      loggerError.mockRestore();
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it.each([
    ["PUT", "私有文件上传到对象存储失败，请稍后重试或联系管理员"],
    ["GET", "资料文件暂时无法从对象存储读取，请稍后重试或联系管理员"]
  ] as const)("uses a business message when COS %s fails", async (method, message) => {
    const previous = {
      driver: process.env.FILE_STORAGE_DRIVER,
      secretId: process.env.COS_SECRET_ID,
      secretKey: process.env.COS_SECRET_KEY,
      bucket: process.env.COS_BUCKET,
      region: process.env.COS_REGION
    };
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_SECRET_ID = "secret-id";
    process.env.COS_SECRET_KEY = "secret-key";
    process.env.COS_BUCKET = "private-bucket";
    process.env.COS_REGION = "ap-guangzhou";
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 403,
      arrayBuffer: async () => new ArrayBuffer(0)
    } as Response);

    try {
      const privateStorage = new PrivateFileStorage();
      const action =
        method === "PUT"
          ? privateStorage.write("uploads/合同.pdf", Buffer.from("%PDF-1.4\nabc"))
          : privateStorage.read("uploads/合同.pdf");

      await expect(action).rejects.toThrow(message);
    } finally {
      fetchMock.mockRestore();
      if (previous.driver === undefined) delete process.env.FILE_STORAGE_DRIVER;
      else process.env.FILE_STORAGE_DRIVER = previous.driver;
      if (previous.secretId === undefined) delete process.env.COS_SECRET_ID;
      else process.env.COS_SECRET_ID = previous.secretId;
      if (previous.secretKey === undefined) delete process.env.COS_SECRET_KEY;
      else process.env.COS_SECRET_KEY = previous.secretKey;
      if (previous.bucket === undefined) delete process.env.COS_BUCKET;
      else process.env.COS_BUCKET = previous.bucket;
      if (previous.region === undefined) delete process.env.COS_REGION;
      else process.env.COS_REGION = previous.region;
    }
  });

  it.each([
    ["PUT", "私有文件上传到对象存储失败，请稍后重试或联系管理员"],
    ["GET", "资料文件暂时无法从对象存储读取，请稍后重试或联系管理员"]
  ] as const)("does not treat a COS %s 404 as success", async (method, message) => {
    const previous = snapshotStorageEnv();
    configureCosStorage();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0)
    } as Response);

    try {
      const privateStorage = new PrivateFileStorage();
      const action =
        method === "PUT"
          ? privateStorage.write("uploads/file.pdf", Buffer.from("%PDF-1.4\nabc"))
          : privateStorage.read("uploads/file.pdf");

      await expect(action).rejects.toThrow(message);
    } finally {
      fetchMock.mockRestore();
      restoreStorageEnv(previous);
    }
  });

  it("throws NotFoundException with Chinese message when COS returns NoSuchKey or local storage file/directory is missing", async () => {
    const previous = snapshotStorageEnv();
    const missingMessage = "凭证文件暂缺失或未上传完成，请核对后重新上传";
    try {
      configureCosStorage();
      const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 404,
        text: async () => "<Error><Code>NoSuchKey</Code><RequestId>req-1</RequestId></Error>",
        headers: new Headers()
      } as Response);
      try {
        const cosStorage = new PrivateFileStorage();
        await expect(cosStorage.read("seed/payment-vouchers/FK-2026-006.pdf")).rejects.toThrow(
          missingMessage
        );
      } finally {
        fetchMock.mockRestore();
      }
    } finally {
      restoreStorageEnv(previous);
    }

    const tempRoot = await mkdtemp(join(tmpdir(), "jgzg-missing-file-"));
    const prevRoot = process.env.FILE_STORAGE_ROOT;
    const prevDriver = process.env.FILE_STORAGE_DRIVER;
    try {
      process.env.FILE_STORAGE_DRIVER = "local";
      process.env.FILE_STORAGE_ROOT = tempRoot;
      const localStorage = new PrivateFileStorage();
      await expect(localStorage.read("seed/payment-vouchers/FK-2026-006.pdf")).rejects.toMatchObject({
        status: 404,
        message: missingMessage
      });
      await expect(
        localStorage.openReadStream("seed/payment-vouchers/FK-2026-006.pdf")
      ).rejects.toMatchObject({
        status: 404,
        message: missingMessage
      });
    } finally {
      if (prevRoot === undefined) delete process.env.FILE_STORAGE_ROOT;
      else process.env.FILE_STORAGE_ROOT = prevRoot;
      if (prevDriver === undefined) delete process.env.FILE_STORAGE_DRIVER;
      else process.env.FILE_STORAGE_DRIVER = prevDriver;
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("stores a private upload and records a file object with audit log", async () => {
    const buffer = VALID_MINIMAL_PDF;
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "private/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = await service.uploadPrivateFile({
      originalName: "盖章合同.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer
    });

    expect(result.id).toBe("file-1");
    expect(storage.write).toHaveBeenCalledWith(
      expect.stringMatching(/^uploads\/[a-f0-9-]+-盖章合同\.pdf$/),
      buffer
    );
    expect(tx.fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bucket: "private-local",
        objectKey: expect.stringMatching(/^uploads\/[a-f0-9-]+-盖章合同\.pdf$/),
        originalName: "盖章合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        contentSha256,
        storageStatus: "active",
        supersedesFileObjectId: null
      })
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "contract-staff-1",
      action: "file.upload",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        bucket: "private-local",
        objectKey: "private/file-1.pdf",
        originalName: "盖章合同.pdf",
        sizeBytes: VALID_MINIMAL_PDF.length
      }
    });
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("returns an exact idempotent upload replay before touching storage", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const buffer = VALID_MINIMAL_PDF;
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const existing = {
      id: idempotencyKey,
      bucket: "private-local",
      objectKey: `uploads/idempotent/${idempotencyKey}/existing-object.pdf`,
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      contentSha256,
      storageStatus: "active",
      supersedesFileObjectId: null,
      createdAt: new Date()
    };
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(existing)
      },
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer,
        idempotencyKey
      })
    ).resolves.toBe(existing);

    expect(storage.write).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("uses the upload idempotency key as the file id and a unique content-bound object key", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const buffer = VALID_MINIMAL_PDF;
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date()
          })
        )
      }
    };
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      $transaction: jest.fn(
        async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = await service.uploadPrivateFile({
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer,
      idempotencyKey
    });

    expect(result.id).toBe(idempotencyKey);
    const objectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(objectKey).toMatch(
      new RegExp(
        `^uploads/idempotent/${idempotencyKey}/[a-f0-9-]+-${contentSha256}-合同附件\\.pdf$`,
        "u"
      )
    );
    expect(storage.write).toHaveBeenCalledWith(objectKey, buffer);
    expect(tx.fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: idempotencyKey,
        contentSha256
      })
    });
  });

  it("rejects a malformed upload idempotency key before touching storage", async () => {
    const prisma = {
      fileObject: { findUnique: jest.fn() },
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF,
        idempotencyKey: "not-a-uuid"
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(storage.write).not.toHaveBeenCalled();
    expect(prisma.fileObject.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects reuse of an upload idempotency key for different content", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: idempotencyKey,
          bucket: "private-local",
          objectKey: `uploads/idempotent/${idempotencyKey}-winner-合同附件.pdf`,
          originalName: "合同附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
          uploadedByUserId: "contract-staff-1",
          contentSha256: createHash("sha256")
            .update(Buffer.from("winner"))
            .digest("hex"),
          storageStatus: "active",
          supersedesFileObjectId: null,
          createdAt: new Date()
        })
      },
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF,
        idempotencyKey
      })
    ).rejects.toBeInstanceOf(ConflictException);

    expect(storage.write).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("replays the committed winner after a concurrent idempotent upload conflict", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const buffer = VALID_MINIMAL_PDF;
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const winner = {
      id: idempotencyKey,
      bucket: "private-local",
      objectKey: `uploads/idempotent/${idempotencyKey}/winner.pdf`,
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      contentSha256,
      storageStatus: "active",
      supersedesFileObjectId: null,
      createdAt: new Date()
    };
    const conflict = Object.assign(new Error("unique conflict"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002"
    });
    const prisma = {
      fileObject: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(winner)
      },
      $transaction: jest.fn().mockRejectedValue(conflict)
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer,
        idempotencyKey
      })
    ).resolves.toBe(winner);

    const losingObjectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(losingObjectKey).not.toBe(winner.objectKey);
    expect(storage.delete).toHaveBeenCalledWith(losingObjectKey);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("deletes only its unique losing object after a concurrent idempotency conflict", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const buffer = VALID_MINIMAL_PDF;
    const contentSha256 = createHash("sha256").update(buffer).digest("hex");
    const winner = {
      id: idempotencyKey,
      bucket: "private-local",
      objectKey: `uploads/idempotent/${idempotencyKey}/winner.pdf`,
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "another-contract-staff",
      contentSha256,
      storageStatus: "active",
      supersedesFileObjectId: null,
      createdAt: new Date()
    };
    const conflict = Object.assign(new Error("unique conflict"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002"
    });
    const prisma = {
      fileObject: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(winner)
      },
      $transaction: jest.fn().mockRejectedValue(conflict)
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer,
        idempotencyKey
      })
    ).rejects.toBeInstanceOf(ConflictException);

    const losingObjectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(losingObjectKey).not.toBe(winner.objectKey);
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(losingObjectKey);
    expect(storage.delete).not.toHaveBeenCalledWith(winner.objectKey);
  });

  it("keeps another in-flight upload object when one same-key transaction fails before registration", async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((next) => {
        resolve = next;
      });
      return { promise, resolve };
    };
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const buffer = VALID_MINIMAL_PDF;
    const firstEntered = deferred<void>();
    const secondEntered = deferred<void>();
    const releaseFirst = deferred<void>();
    const releaseSecond = deferred<void>();
    const firstFailure = new Error("transaction connection failed");
    let transactionCall = 0;
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date()
          })
        )
      }
    };
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      $transaction: jest.fn(
        async (callback: (transaction: typeof tx) => unknown) => {
          transactionCall += 1;
          if (transactionCall === 1) {
            firstEntered.resolve();
            await releaseFirst.promise;
            throw firstFailure;
          }
          secondEntered.resolve();
          await releaseSecond.promise;
          return callback(legacyFileTransaction(tx));
        }
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const input = {
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer,
      idempotencyKey
    };

    const first = service.uploadPrivateFile(input);
    const firstFailureExpectation = expect(first).rejects.toBe(firstFailure);
    await firstEntered.promise;
    const second = service.uploadPrivateFile(input);
    await secondEntered.promise;
    const firstObjectKey = storage.write.mock.calls[0]?.[0] as string;
    const secondObjectKey = storage.write.mock.calls[1]?.[0] as string;
    expect(firstObjectKey).not.toBe(secondObjectKey);

    releaseFirst.resolve();
    await firstFailureExpectation;
    expect(storage.delete).toHaveBeenCalledWith(firstObjectKey);
    expect(storage.delete).not.toHaveBeenCalledWith(secondObjectKey);

    releaseSecond.resolve();
    await expect(second).resolves.toMatchObject({
      id: idempotencyKey,
      objectKey: secondObjectKey
    });
    expect(storage.delete).not.toHaveBeenCalledWith(secondObjectKey);
  });

  it("returns its own idempotent upload after transaction acknowledgement loss", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    let persisted: Record<string, unknown> | null = null;
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => {
            persisted = { ...data, createdAt: new Date() };
            return persisted;
          }
        )
      }
    };
    const prisma = {
      fileObject: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockImplementation(async () => persisted)
      },
      $transaction: jest.fn(
        async (callback: (transaction: typeof tx) => unknown) => {
          await callback(legacyFileTransaction(tx));
          throw new Error("transaction acknowledgement lost");
        }
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = await service.uploadPrivateFile({
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer: VALID_MINIMAL_PDF,
      idempotencyKey
    });

    expect(result).toBe(persisted);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("does not delete an idempotent object when commit acknowledgement is lost before the row becomes visible", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const acknowledgementError = new Error(
      "transaction acknowledgement lost before visibility"
    );
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date()
          })
        )
      }
    };
    const prisma = {
      fileObject: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null)
      },
      $transaction: jest.fn(
        async (callback: (transaction: typeof tx) => unknown) => {
          await callback(legacyFileTransaction(tx));
          throw acknowledgementError;
        }
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF,
        idempotencyKey
      })
    ).rejects.toThrow("文件登记结果暂时无法确认");

    const attemptedObjectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(attemptedObjectKey).toContain(
      `uploads/idempotent/${idempotencyKey}/`
    );
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("审批单生成文件在登记事务中同时 CAS 绑定持久 claim", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { create: jest.fn().mockResolvedValue({
        id: "file-claim-1",
        bucket: "private-local",
        objectKey: "uploads/file-claim-1.pdf",
        originalName: "合同审批单.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "user-1"
      }) },
      approvalFormGenerationClaim: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(legacyFileTransaction(tx))),
      fileObject: { findUnique: jest.fn().mockResolvedValue(null) }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.uploadPrivateFile({
      originalName: "合同审批单.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "user-1",
      buffer: VALID_MINIMAL_PDF,
      approvalFormGenerationClaim: {
        approvalInstanceId: "instance-1",
        claimToken: "claim-token-1"
      }
    });

    expect(tx.approvalFormGenerationClaim.updateMany).toHaveBeenCalledWith({
      where: {
        approvalInstanceId: "instance-1",
        claimToken: "claim-token-1",
        status: "pending",
        uploadedFileId: null
      },
      data: {
        status: "uploaded",
        uploadedFileId: "file-claim-1",
        safeFailureCode: null
      }
    });
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("returns a committed ordinary upload when the transaction acknowledgement is lost", async () => {
    const acknowledgementError = new Error("transaction acknowledgement lost");
    let persisted: Record<string, unknown> | null = null;
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          persisted = { ...data, createdAt: new Date() };
          return persisted;
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => {
        await callback(legacyFileTransaction(tx));
        throw acknowledgementError;
      }),
      fileObject: { findUnique: jest.fn(async () => persisted) }
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = await service.uploadPrivateFile({
      originalName: "合同附件.pdf", mimeType: "application/pdf", sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1", buffer: VALID_MINIMAL_PDF
    });

    expect(result.id).toBe((tx.fileObject.create.mock.calls[0]?.[0].data as { id: string }).id);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("returns a committed settlement-claim upload only when the claim points to its preallocated id", async () => {
    const acknowledgementError = new Error("transaction acknowledgement lost");
    let persisted: Record<string, unknown> | null = null;
    let uploadedFileId: string | null = null;
    const claim = {
      updateMany: jest.fn(async (args: { data: { uploadedFileId: string } }) => {
        uploadedFileId = args.data.uploadedFileId;
        return { count: 1 };
      }),
      findFirst: jest.fn(async ({ where }: { where: { uploadedFileId: string } }) =>
        where.uploadedFileId === uploadedFileId ? { settlementId: "settlement-1" } : null
      )
    };
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          persisted = { ...data, createdAt: new Date() };
          return persisted;
        })
      },
      settlementSignedDocumentGenerationClaim: claim
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => {
        await callback(legacyFileTransaction(tx));
        throw acknowledgementError;
      }),
      fileObject: { findUnique: jest.fn(async () => persisted) },
      settlementSignedDocumentGenerationClaim: claim
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = await service.uploadPrivateFile({
      originalName: "结算签名合成件.pdf", mimeType: "application/pdf", sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-director-1", buffer: VALID_MINIMAL_PDF,
      settlementSignedDocumentGenerationClaim: {
        settlementId: "settlement-1", claimToken: "123e4567-e89b-42d3-a456-426614174000"
      }
    });

    expect(result.id).toBe(uploadedFileId);
    expect(claim.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ uploadedFileId })
    }));
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("does not delete storage when commit verification itself fails after the transaction callback completed", async () => {
    const transactionError = new Error("transaction acknowledgement lost");
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            ...data,
            createdAt: new Date()
          })
        )
      }
    };
    const prisma = {
      $transaction: jest.fn(
        async (callback: (transaction: typeof tx) => unknown) => {
          await callback(legacyFileTransaction(tx));
          throw transactionError;
        }
      ),
      fileObject: { findUnique: jest.fn().mockRejectedValue(new Error("database unavailable")) }
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.uploadPrivateFile({
      originalName: "合同附件.pdf", mimeType: "application/pdf", sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1", buffer: VALID_MINIMAL_PDF
    })).rejects.toThrow("文件登记结果暂时无法确认");

    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("cleans its unique object when an idempotent transaction fails before callback completion and winner verification is unavailable", async () => {
    const idempotencyKey = "a43073f9-9731-4d71-9498-b9727344dbd4";
    const transactionError = new Error("transaction unavailable");
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(transactionError),
      fileObject: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockRejectedValueOnce(new Error("winner verification unavailable"))
      }
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF,
        idempotencyKey
      })
    ).rejects.toThrow("文件登记结果暂时无法确认");

    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(
      storage.write.mock.calls[0]?.[0]
    );
  });

  it("claim CAS 丢失时回滚文件登记并清理已写入 COS，不留孤儿", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { create: jest.fn().mockResolvedValue({
        id: "file-loser",
        bucket: "private-local",
        objectKey: "uploads/file-loser.pdf",
        originalName: "合同审批单.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "user-1"
      }) },
      approvalFormGenerationClaim: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(legacyFileTransaction(tx))),
      fileObject: { findUnique: jest.fn().mockResolvedValue(null) }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.uploadPrivateFile({
      originalName: "合同审批单.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "user-1",
      buffer: VALID_MINIMAL_PDF,
      approvalFormGenerationClaim: {
        approvalInstanceId: "instance-1",
        claimToken: "lost-token"
      }
    })).rejects.toThrow("审批单生成权已变化");

    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(expect.stringMatching(/^uploads\//u));
  });

  it.each(["file object creation", "upload audit"] as const)(
    "deletes the written object once and rethrows the original transaction error when %s fails",
    async (failureStage) => {
      const transactionError = Object.assign(new Error(`transaction failed at ${failureStage}`), {
        name: "PrismaClientKnownRequestError",
        code: "P2002"
      });
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          create: jest.fn()
        }
      };
      if (failureStage === "file object creation") {
        tx.fileObject.create.mockRejectedValue(transactionError as never);
        audit.record.mockResolvedValue(undefined);
      } else {
        tx.fileObject.create.mockResolvedValue({
          id: "file-transaction-failure",
          bucket: "private-local",
          objectKey: "uploads/file-transaction-failure.pdf",
          originalName: "合同附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1"
        } as never);
        audit.record.mockRejectedValue(transactionError);
      }
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
        ),
        fileObject: { findUnique: jest.fn().mockResolvedValue(null) }
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      let thrown: unknown;
      try {
        await service.uploadPrivateFile({
          originalName: "合同附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1",
          buffer: VALID_MINIMAL_PDF
        });
      } catch (error) {
        thrown = error;
      }

      const objectKey = storage.write.mock.calls[0]?.[0] as string;
      expect(objectKey).toMatch(/^uploads\/[a-f0-9-]+-合同附件\.pdf$/);
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledWith(objectKey);
      expect(thrown).toBe(transactionError);
      expect((thrown as Error).name).toBe("PrismaClientKnownRequestError");
      expect((thrown as Error & { code: string }).code).toBe("P2002");
    }
  );

  it("logs only safe failure facts and returns a fixed 500 when orphan cleanup also fails", async () => {
    const transactionError = Object.assign(
      new Error("database failed Authorization=Bearer db-secret"),
      {
        name: "PrismaClientKnownRequestError",
        code: "P2002",
        secret: "db-secret",
        buffer: Buffer.from("db-buffer-secret")
      }
    );
    const cleanupError = Object.assign(
      new Error("COS delete failed Authorization=Bearer cos-secret"),
      {
        name: "CosDeleteError",
        code: "COS_DELETE_FAILED",
        Authorization: "Bearer cos-secret",
        buffer: Buffer.from("cos-buffer-secret")
      }
    );
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(transactionError),
      fileObject: { findUnique: jest.fn().mockResolvedValue(null) }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    storage.delete.mockRejectedValue(cleanupError);

    try {
      let thrown: unknown;
      try {
        await service.uploadPrivateFile({
          originalName: "敏感合同附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1",
          buffer: VALID_MINIMAL_PDF
        });
      } catch (error) {
        thrown = error;
      }

      const objectKey = storage.write.mock.calls[0]?.[0] as string;
      expect(storage.delete).toHaveBeenCalledTimes(1);
      expect(storage.delete).toHaveBeenCalledWith(objectKey);
      expect(loggerError).toHaveBeenCalledTimes(1);

      const logged = JSON.stringify(loggerError.mock.calls);
      expect(logged).toContain(
        createHash("sha256").update(objectKey).digest("hex").slice(0, 16)
      );
      expect(logged).not.toContain(objectKey);
      expect(logged).not.toContain("敏感合同附件.pdf");
      expect(logged).toContain("database_transaction");
      expect(logged).toContain("orphan_cleanup");
      expect(logged).toContain("PrismaClientKnownRequestError");
      expect(logged).toContain("P2002");
      expect(logged).toContain("CosDeleteError");
      expect(logged).toContain("COS_DELETE_FAILED");
      expect(logged).not.toContain("db-secret");
      expect(logged).not.toContain("cos-secret");
      expect(logged).not.toContain("db-buffer-secret");
      expect(logged).not.toContain("cos-buffer-secret");
      expect(logged).not.toContain("Authorization");

      expect(thrown).toBeInstanceOf(InternalServerErrorException);
      expect((thrown as InternalServerErrorException).getStatus()).toBe(500);
      expect((thrown as InternalServerErrorException).message).toBe(
        "文件登记失败且存储清理未完成"
      );
      const publicFailure = JSON.stringify(thrown);
      expect(publicFailure).not.toContain(objectKey);
      expect(publicFailure).not.toContain("db-secret");
      expect(publicFailure).not.toContain("cos-secret");
      expect(publicFailure).not.toContain("敏感合同附件.pdf");
    } finally {
      loggerError.mockRestore();
    }
  });

  it("deletes its unique attempted object when the storage write response fails", async () => {
    const storageError = new Error("storage write failed");
    storage.write.mockRejectedValue(storageError);
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF
      })
    ).rejects.toBe(storageError);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(
      storage.write.mock.calls[0]?.[0]
    );
  });

  it("returns a fixed error and logs only safe facts when storage-write compensation cannot be confirmed", async () => {
    const storageError = Object.assign(
      new Error("COS PUT lost Authorization=Bearer put-secret"),
      {
        name: "CosPutError",
        code: "COS_PUT_FAILED",
        secret: "put-secret"
      }
    );
    const cleanupError = Object.assign(
      new Error("COS DELETE lost Authorization=Bearer delete-secret"),
      {
        name: "CosDeleteError",
        code: "COS_DELETE_FAILED",
        secret: "delete-secret"
      }
    );
    storage.write.mockRejectedValue(storageError);
    storage.delete.mockRejectedValue(cleanupError);
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation();

    const thrown = await service
      .uploadPrivateFile({
        originalName: "敏感合同附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-staff-1",
        buffer: VALID_MINIMAL_PDF
      })
      .catch((error) => error);

    const objectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(objectKey);
    expect(loggerError).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(loggerError.mock.calls);
    expect(logged).toContain("storage_write");
    expect(logged).toContain("orphan_cleanup");
    expect(logged).toContain("CosPutError");
    expect(logged).toContain("COS_PUT_FAILED");
    expect(logged).toContain("CosDeleteError");
    expect(logged).toContain("COS_DELETE_FAILED");
    expect(logged).not.toContain(objectKey);
    expect(logged).not.toContain("敏感合同附件.pdf");
    expect(logged).not.toContain("put-secret");
    expect(logged).not.toContain("delete-secret");
    expect(logged).not.toContain("Authorization");
    expect(thrown).toBeInstanceOf(InternalServerErrorException);
    expect((thrown as InternalServerErrorException).message).toBe(
      "文件登记失败且存储清理未完成"
    );
  });

  it("does not delete a shared settlement-generation key when its storage write response fails", async () => {
    const storageError = new Error("storage write failed");
    const claimToken = "123e4567-e89b-42d3-a456-426614174000";
    storage.write.mockRejectedValue(storageError);
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.uploadPrivateFile({
        originalName: "结算签名合成件.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: "contract-director-1",
        buffer: VALID_MINIMAL_PDF,
        settlementSignedDocumentGenerationClaim: {
          settlementId: "settlement-1",
          claimToken
        }
      })
    ).rejects.toBe(storageError);

    expect(storage.write).toHaveBeenCalledWith(
      `uploads/settlement-signed-generation/${claimToken}.pdf`,
      VALID_MINIMAL_PDF
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("ignores a forged replacement pointer during upload so linking only happens through the replacement helper", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn().mockResolvedValue({
          id: "file-new",
          bucket: "private-local",
          objectKey: "uploads/new-file.pdf",
          originalName: "合同更正件.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1",
          supersedesFileObjectId: null
        }),
        update: jest.fn(),
        delete: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const input = {
      originalName: "合同更正件.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer: VALID_MINIMAL_PDF,
      supersedesFileObjectId: "file-old"
    };

    await service.uploadPrivateFile(input);

    const objectKey = storage.write.mock.calls[0]?.[0] as string;
    expect(objectKey).toMatch(/^uploads\/[a-f0-9-]+-合同更正件\.pdf$/);
    expect(objectKey).not.toBe("uploads/file-old.pdf");
    expect(tx.fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        objectKey,
        supersedesFileObjectId: null
      })
    });
    expect(tx.fileObject.update).not.toHaveBeenCalled();
    expect(tx.fileObject.delete).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  function replacementFile(
    id: string,
    overrides: Partial<{
      uploadedByUserId: string;
      storageStatus: string;
      supersedesFileObjectId: string | null;
    }> = {}
  ) {
    return {
      id,
      uploadedByUserId: "contract-staff-1",
      storageStatus: "active",
      supersedesFileObjectId: null,
      ...overrides
    };
  }

  function replacementTransaction(
    rows: ReadonlyArray<ReturnType<typeof replacementFile>>,
    options: {
      casCount?: number;
      rereadSupersedesFileObjectId?: string | null;
      unlockedRows?: ReadonlyArray<ReturnType<typeof replacementFile>>;
      events?: string[];
    } = {}
  ) {
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const queryRaw = jest.fn(async (query: { values?: unknown[] }) => {
      const text = (
        query as { strings?: readonly string[] }
      ).strings?.join("?") ?? "";
      if (text.includes("pg_advisory_xact_lock")) {
        return [{ pg_advisory_xact_lock: null }];
      }
      options.events?.push("lock");
      return (query.values ?? [])
        .filter((value): value is string => typeof value === "string")
        .map((id) => rowsById.get(id))
        .filter((row): row is ReturnType<typeof replacementFile> => Boolean(row));
    });
    const updateMany = jest.fn(async () => {
      options.events?.push("update");
      return { count: options.casCount ?? 1 };
    });

    return {
      $queryRaw: queryRaw,
      fileObject: {
        findMany: jest.fn().mockResolvedValue(options.unlockedRows ?? rows),
        updateMany,
        findUnique: jest.fn().mockResolvedValue({
          supersedesFileObjectId: options.rereadSupersedesFileObjectId ?? null
        }),
        delete: jest.fn()
      }
    };
  }

  it("rejects linking a file replacement to itself without touching storage", async () => {
    const tx = replacementTransaction([]);
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = service.linkFileReplacement(tx as never, {
      newFileId: "file-same",
      oldFileId: "file-same",
      actorUserId: "contract-staff-1"
    });
    await expect(result).rejects.toBeInstanceOf(BadRequestException);
    await expect(result).rejects.toThrow("新旧文件不能为同一文件");

    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("does not remap an unexpected database failure while locking replacement files", async () => {
    const tx = replacementTransaction([
      replacementFile("file-new"),
      replacementFile("file-old")
    ]);
    const databaseError = new Error("database connection lost");
    tx.$queryRaw
      .mockResolvedValueOnce([{ pg_advisory_xact_lock: null }])
      .mockRejectedValueOnce(databaseError);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toBe(databaseError);

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["new file", [replacementFile("file-old")]],
    ["old file", [replacementFile("file-new")]]
  ] as const)("rejects linking when the %s is missing", async (_label, files) => {
    const tx = replacementTransaction(files);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("新文件或被替换文件不存在");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it.each(["file-new", "file-old"])(
    "rejects linking when %s is not active",
    async (inactiveFileId) => {
      const tx = replacementTransaction([
        replacementFile("file-new", {
          storageStatus: inactiveFileId === "file-new" ? "quarantined" : "active"
        }),
        replacementFile("file-old", {
          storageStatus: inactiveFileId === "file-old" ? "quarantined" : "active"
        })
      ]);
      const service = new FileService({} as PrismaService, audit as never, storage as never);

      await expect(
        service.linkFileReplacement(tx as never, {
          newFileId: "file-new",
          oldFileId: "file-old",
          actorUserId: "contract-staff-1"
        })
      ).rejects.toThrow("新旧文件必须处于可用状态");

      expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    }
  );

  it("rejects linking when the actor did not upload the new file", async () => {
    const tx = replacementTransaction([
      replacementFile("file-new", { uploadedByUserId: "another-user" }),
      replacementFile("file-old")
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    const result = service.linkFileReplacement(tx as never, {
      newFileId: "file-new",
      oldFileId: "file-old",
      actorUserId: "contract-staff-1"
    });
    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    await expect(result).rejects.toThrow("当前账号无权接入该文件替换链");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("links an unlinked new file with a conditional CAS update and preserves the old file", async () => {
    const events: string[] = [];
    const tx = replacementTransaction(
      [replacementFile("file-z-new"), replacementFile("file-a-old")],
      { events }
    );
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-z-new",
        oldFileId: "file-a-old",
        actorUserId: "contract-staff-1"
      })
    ).resolves.toBeUndefined();

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const advisoryLockQuery = tx.$queryRaw.mock.calls[0]?.[0] as {
      strings: string[];
    };
    expect(advisoryLockQuery.strings.join("?")).toContain(
      "pg_advisory_xact_lock"
    );
    const initialLockQuery = tx.$queryRaw.mock.calls[1]?.[0] as {
      strings: string[];
      values: unknown[];
    };
    expect(initialLockQuery.values).toEqual(["file-a-old", "file-z-new"]);
    expect(initialLockQuery.strings.join("?")).toContain("FOR UPDATE");
    expect(initialLockQuery.strings.join("?")).toContain('FROM "FileObject"');
    expect(initialLockQuery.strings.join("?")).not.toContain("file-a-old");
    expect(initialLockQuery.strings.join("?")).not.toContain("file-z-new");
    expect(tx.fileObject.findMany).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).toHaveBeenCalledWith({
      where: {
        id: "file-z-new",
        uploadedByUserId: "contract-staff-1",
        storageStatus: "active",
        supersedesFileObjectId: null
      },
      data: { supersedesFileObjectId: "file-a-old" }
    });
    expect(events).toEqual(["lock", "update"]);
    expect(tx.fileObject.findUnique).not.toHaveBeenCalled();
    expect(tx.fileObject.delete).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("treats an existing link to the same old file as idempotent", async () => {
    const tx = replacementTransaction([
      replacementFile("file-new", { supersedesFileObjectId: "file-old" }),
      replacementFile("file-old")
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).resolves.toBeUndefined();

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(tx.fileObject.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an existing link to a different old file", async () => {
    const tx = replacementTransaction([
      replacementFile("file-new", { supersedesFileObjectId: "file-other" }),
      replacementFile("file-old")
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("新文件已关联其他被替换文件");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a direct A-B replacement cycle after locking both rows", async () => {
    const tx = replacementTransaction([
      replacementFile("file-a"),
      replacementFile("file-b", { supersedesFileObjectId: "file-a" })
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-a",
        oldFileId: "file-b",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("文件替换链存在循环，无法接入");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("rejects closing an A-B-C replacement chain back to A", async () => {
    const tx = replacementTransaction([
      replacementFile("file-a", { supersedesFileObjectId: "file-b" }),
      replacementFile("file-b", { supersedesFileObjectId: "file-c" }),
      replacementFile("file-c")
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-c",
        oldFileId: "file-a",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("文件替换链存在循环，无法接入");

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an already corrupted repeating replacement chain", async () => {
    const tx = replacementTransaction([
      replacementFile("file-new"),
      replacementFile("file-a", { supersedesFileObjectId: "file-b" }),
      replacementFile("file-b", { supersedesFileObjectId: "file-a" })
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-a",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("文件替换链存在循环，无法接入");

    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("uses the locked snapshot when an unlocked old row appeared active", async () => {
    const tx = replacementTransaction(
      [replacementFile("file-new"), replacementFile("file-old", { storageStatus: "deleted" })],
      {
        unlockedRows: [replacementFile("file-new"), replacementFile("file-old")]
      }
    );
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("新旧文件必须处于可用状态");

    expect(tx.fileObject.findMany).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("rejects the reverse concurrent link after sorted locks reveal the first committed link", async () => {
    const tx = replacementTransaction([
      replacementFile("file-a", { supersedesFileObjectId: "file-b" }),
      replacementFile("file-b")
    ]);
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-b",
        oldFileId: "file-a",
        actorUserId: "contract-staff-1"
      })
    ).rejects.toThrow("文件替换链存在循环，无法接入");

    const lockQuery = tx.$queryRaw.mock.calls[1]?.[0] as { values: unknown[] };
    expect(lockQuery.values).toEqual(["file-a", "file-b"]);
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("treats a lost CAS as concurrent idempotency when reread links the same old file", async () => {
    const tx = replacementTransaction(
      [replacementFile("file-new"), replacementFile("file-old")],
      { casCount: 0, rereadSupersedesFileObjectId: "file-old" }
    );
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.linkFileReplacement(tx as never, {
        newFileId: "file-new",
        oldFileId: "file-old",
        actorUserId: "contract-staff-1"
      })
    ).resolves.toBeUndefined();

    expect(tx.fileObject.findUnique).toHaveBeenCalledWith({
      where: { id: "file-new" },
      select: { supersedesFileObjectId: true }
    });
  });

  it.each(["file-other", null])(
    "rejects a lost CAS when reread replacement is %s",
    async (supersedesFileObjectId) => {
      const tx = replacementTransaction(
        [replacementFile("file-new"), replacementFile("file-old")],
        { casCount: 0, rereadSupersedesFileObjectId: supersedesFileObjectId }
      );
      const service = new FileService({} as PrismaService, audit as never, storage as never);

      await expect(
        service.linkFileReplacement(tx as never, {
          newFileId: "file-new",
          oldFileId: "file-old",
          actorUserId: "contract-staff-1"
        })
      ).rejects.toThrow("新文件已关联其他被替换文件");
    }
  );

  it("loads a private file buffer for an authorized internal service", async () => {
    const buffer = Buffer.from("docx");
    const file = {
      id: "file-docx",
      objectKey: "uploads/template.docx",
      storageStatus: "active",
      contentSha256: createHash("sha256").update(buffer).digest("hex")
    };
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(file)
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(buffer);

    const result = await service.getFileBuffer("file-docx");

    expect(result.file.id).toBe("file-docx");
    expect(result.buffer.equals(Buffer.from("docx"))).toBe(true);
  });

  it("reads an active owned receipt source only when hash and size both match", async () => {
    const buffer = Buffer.from("receipt-photo");
    const file = {
      id: "receipt-source",
      objectKey: "uploads/receipt-source.jpg",
      uploadedByUserId: "handler-1",
      storageStatus: "active",
      sizeBytes: buffer.length,
      contentSha256: createHash("sha256").update(buffer).digest("hex")
    };
    const prisma = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(buffer);

    await expect(
      service.getOwnedVerifiedFileBuffer("receipt-source", "handler-1")
    ).resolves.toEqual({ file, buffer });
  });

  it("rejects a receipt source uploaded by another user before storage read", async () => {
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "receipt-source",
          uploadedByUserId: "other-user",
          storageStatus: "active",
          contentSha256: "a".repeat(64),
          sizeBytes: 1
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.getOwnedVerifiedFileBuffer("receipt-source", "handler-1")
    ).rejects.toThrow("当前账号无权使用该收货原始文件");
    expect(storage.read).not.toHaveBeenCalled();
  });

  it("rejects an inactive owned receipt source before storage read", async () => {
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "receipt-source",
          uploadedByUserId: "handler-1",
          storageStatus: "quarantined",
          contentSha256: "a".repeat(64),
          sizeBytes: 1
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.getOwnedVerifiedFileBuffer("receipt-source", "handler-1")
    ).rejects.toThrow("资料文件当前不可用");
    expect(storage.read).not.toHaveBeenCalled();
  });

  it.each([null, "invalid-hash"])(
    "rejects a receipt source with invalid integrity metadata %s before storage read",
    async (contentSha256) => {
      const prisma = {
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "receipt-source",
            objectKey: "uploads/receipt-source.jpg",
            uploadedByUserId: "handler-1",
            storageStatus: "active",
            contentSha256,
            sizeBytes: 1
          })
        }
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );
      const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();

      try {
        await expect(
          service.getOwnedVerifiedFileBuffer("receipt-source", "handler-1")
        ).rejects.toThrow("资料文件完整性校验失败");
        expect(storage.read).not.toHaveBeenCalled();
      } finally {
        loggerError.mockRestore();
      }
    }
  );

  it("rejects a receipt source whose registered size differs from private storage", async () => {
    const buffer = Buffer.from("receipt-photo");
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "receipt-source",
          objectKey: "uploads/receipt-source.jpg",
          uploadedByUserId: "handler-1",
          storageStatus: "active",
          contentSha256: createHash("sha256").update(buffer).digest("hex"),
          sizeBytes: buffer.length + 1
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    storage.read.mockResolvedValue(buffer);

    try {
      await expect(
        service.getOwnedVerifiedFileBuffer("receipt-source", "handler-1")
      ).rejects.toThrow("资料文件完整性校验失败");
    } finally {
      loggerError.mockRestore();
    }
  });

  it("locks and returns an active file only when no business record binds it", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([
          {
            id: "unbound-file",
            uploadedByUserId: "finance-staff",
            storageStatus: "active"
          }
        ])
        .mockResolvedValueOnce([]),
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertFileHasNoBusinessBinding(
        legacyFileTransaction(tx) as never,
        "unbound-file"
      )
    ).resolves.toEqual({
      id: "unbound-file",
      uploadedByUserId: "finance-staff",
      storageStatus: "active"
    });
    expect(
      (tx.$queryRaw.mock.calls[0][0] as { strings: string[] }).strings.join(" ")
    ).toContain("pg_advisory_xact_lock");
    expect(
      (tx.$queryRaw.mock.calls[1][0] as { strings: string[] }).strings.join(" ")
    ).toContain("FOR UPDATE");
  });

  it.each(["receipt_photo", "other_business"])(
    "rejects a file already bound by %s after taking the file lock",
    async (bindingType) => {
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            { pg_advisory_xact_lock: null }
          ])
          .mockResolvedValueOnce([
            {
              id: "bound-file",
              uploadedByUserId: "finance-staff",
              storageStatus: "active"
            }
          ])
          .mockResolvedValueOnce(
            bindingType === "other_business"
              ? [{ fileId: "bound-file" }]
              : []
          ),
        spotProcurementReceiptPhoto: {
          findFirst: jest.fn().mockResolvedValue(
            bindingType === "receipt_photo" ? { id: "photo-1" } : null
          )
        }
      };
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(
        service.assertFileHasNoBusinessBinding(
          legacyFileTransaction(tx) as never,
          "bound-file"
        )
      ).rejects.toThrow(
        "该文件已绑定其他业务记录，不能重复使用"
      );
    }
  );

  it("locks draft attachment files and allows only the current owner with no other binding", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ pg_advisory_xact_lock: null }])
        .mockResolvedValueOnce([
          {
            id: "draft-attachment-1",
            mimeType: "application/pdf",
            uploadedByUserId: "owner-1",
            storageStatus: "active"
          }
        ])
        .mockResolvedValueOnce([]),
      contractDraftAttachment: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertCanBindContractDraftAttachments(
        legacyFileTransaction(tx) as never,
        "contract-version-1",
        ["draft-attachment-1"],
        "owner-1"
      )
    ).resolves.toBeUndefined();
    expect(
      (tx.$queryRaw.mock.calls[0][0] as { strings: string[] }).strings.join(" ")
    ).toContain("pg_advisory_xact_lock");
    expect(
      (tx.$queryRaw.mock.calls[1][0] as { strings: string[] }).strings.join(" ")
    ).toContain("FOR UPDATE");
  });

  it.each(["other_draft", "other_business"])(
    "rejects a draft attachment already bound by %s",
    async (bindingType) => {
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ pg_advisory_xact_lock: null }])
          .mockResolvedValueOnce([
            {
              id: "draft-attachment-1",
              mimeType: "application/pdf",
              uploadedByUserId: "owner-1",
              storageStatus: "active"
            }
          ])
          .mockResolvedValueOnce(
            bindingType === "other_business"
              ? [{ fileId: "draft-attachment-1" }]
              : []
          ),
        contractDraftAttachment: {
          findFirst: jest.fn().mockResolvedValue(
            bindingType === "other_draft" ? { id: "other-draft-link" } : null
          )
        },
        spotProcurementReceiptPhoto: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      };
      const service = new FileService(
        {} as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(
        service.assertCanBindContractDraftAttachments(
          legacyFileTransaction(tx) as never,
          "contract-version-1",
          ["draft-attachment-1"],
          "owner-1"
        )
      ).rejects.toThrow("该文件已绑定其他业务记录，不能重复使用");
    }
  );

  it("rejects a missing file before checking business bindings", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([]),
      spotProcurementReceiptPhoto: { findFirst: jest.fn() }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertFileHasNoBusinessBinding(legacyFileTransaction(tx) as never, "missing-file")
    ).rejects.toThrow("文件不存在或已被移除");
    expect(tx.spotProcurementReceiptPhoto.findFirst).not.toHaveBeenCalled();
  });

  it("quarantines an owned active watermark only when no receipt photo binds it", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([
          {
            id: "watermark-file",
            uploadedByUserId: "handler-1",
            storageStatus: "active"
          }
        ])
        .mockResolvedValueOnce([{ state: "absent" }])
        .mockResolvedValueOnce([]),
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      fileObject: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.quarantineUnboundReceiptWatermark("watermark-file", "handler-1")
    ).resolves.toBe(true);
    expect(tx.fileObject.updateMany).toHaveBeenCalledWith({
      where: {
        id: "watermark-file",
        uploadedByUserId: "handler-1",
        storageStatus: "active"
      },
      data: { storageStatus: "quarantined" }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "file.quarantine.unbound_receipt_watermark",
        businessId: "watermark-file"
      })
    );
  });

  it("never quarantines a generated receipt file that another business already bound", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([
          {
            id: "generated-file",
            uploadedByUserId: "handler-1",
            storageStatus: "active"
          }
        ])
        .mockResolvedValueOnce([
          { fileId: "generated-file" }
        ]),
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      fileObject: {
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.quarantineUnboundReceiptWatermark(
        "generated-file",
        "handler-1"
      )
    ).resolves.toBe(false);
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("preserves a generated file when either receipt photo column already binds it", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([
          {
            id: "watermark-file",
            uploadedByUserId: "handler-1",
            storageStatus: "active"
          }
        ])
        .mockResolvedValueOnce([]),
      spotProcurementReceiptPhoto: {
        findFirst: jest.fn().mockResolvedValue({ id: "photo-1" })
      },
      fileObject: {
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.quarantineUnboundReceiptWatermark("watermark-file", "handler-1")
    ).resolves.toBe(false);
    expect(
      tx.spotProcurementReceiptPhoto.findFirst
    ).toHaveBeenCalledWith({
      where: {
        OR: [
          { originalFileId: "watermark-file" },
          { watermarkedFileId: "watermark-file" }
        ]
      },
      select: { id: true }
    });
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("never quarantines another user's unbound file", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { pg_advisory_xact_lock: null }
        ])
        .mockResolvedValueOnce([
          {
            id: "watermark-file",
            uploadedByUserId: "other-user",
            storageStatus: "active"
          }
        ]),
      spotProcurementReceiptPhoto: { findFirst: jest.fn() },
      fileObject: { updateMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.quarantineUnboundReceiptWatermark("watermark-file", "handler-1")
    ).resolves.toBe(false);
    expect(tx.spotProcurementReceiptPhoto.findFirst).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("keeps a historical internal file without a content hash readable without download audit", async () => {
    const file = {
      id: "file-legacy-docx",
      objectKey: "uploads/legacy-template.docx",
      storageStatus: "active",
      contentSha256: null
    };
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(file)
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(Buffer.from("legacy-docx"));

    await expect(service.getFileBuffer("file-legacy-docx")).resolves.toEqual({
      file,
      buffer: Buffer.from("legacy-docx")
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects an inactive file before an internal storage read", async () => {
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-inactive",
          objectKey: "uploads/inactive.docx",
          storageStatus: "quarantined",
          contentSha256: null
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.getFileBuffer("file-inactive")).rejects.toThrow(
      "资料文件当前不可用，请联系管理员核对文件状态"
    );
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed", "not-a-valid-hash", VALID_MINIMAL_PDF],
    ["mismatched", "0".repeat(64), Buffer.from("tampered-file")]
  ])("rejects an internal file with a %s content hash", async (_caseName, contentSha256, buffer) => {
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-invalid-hash",
          objectKey: "uploads/invalid.docx",
          storageStatus: "active",
          contentSha256
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    storage.read.mockResolvedValue(buffer);

    try {
      await expect(service.getFileBuffer("file-invalid-hash")).rejects.toThrow(
        "资料文件完整性校验失败，请联系管理员核对存储文件"
      );
      expect(loggerError).toHaveBeenCalledWith(
        "私有文件完整性校验失败 fileId=file-invalid-hash"
      );
      expect(JSON.stringify(loggerError.mock.calls)).not.toContain(contentSha256);
      expect(audit.record).not.toHaveBeenCalled();
    } finally {
      loggerError.mockRestore();
    }
  });

  it("uses a fixed message when an internal storage read fails", async () => {
    const prisma = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-storage-error",
          objectKey: "uploads/storage-error.docx",
          storageStatus: "active",
          contentSha256: null
        })
      }
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockRejectedValue(new Error("ENOENT /private/secret/path"));

    await expect(service.getFileBuffer("file-storage-error")).rejects.toThrow(
      "资料文件暂时无法读取，请稍后重试或联系管理员核对私有存储"
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("authorizes and returns file metadata with the caller transaction", async () => {
    const file = {
      id: "file-1",
      uploadedByUserId: "owner-1"
    };
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(file)
      }
    };
    const service = new FileService(
      {} as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.assertCanDownloadFile(legacyFileTransaction(tx) as never, "file-1", "owner-1")
    ).resolves.toBe(file);
    expect(tx.fileObject.findUnique).toHaveBeenCalledWith({ where: { id: "file-1" } });
  });

  it("rejects private uploads without an uploader in business Chinese", async () => {
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.uploadPrivateFile({
        originalName: "盖章合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: VALID_MINIMAL_PDF.length,
        uploadedByUserId: " ",
        buffer: VALID_MINIMAL_PDF
      })
    ).rejects.toThrow("上传人信息缺失，请重新登录后再上传资料");
    expect(storage.write).not.toHaveBeenCalled();
  });

  it("rejects empty private uploads in business Chinese", async () => {
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.uploadPrivateFile({
        originalName: "盖章合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: 0,
        uploadedByUserId: "contract-staff-1",
        buffer: Buffer.alloc(0)
      })
    ).rejects.toThrow("上传文件为空，请重新选择资料文件");
    expect(storage.write).not.toHaveBeenCalled();
  });

  it("rejects files over FILE_UPLOAD_MAX_BYTES", async () => {
    const previous = process.env.FILE_UPLOAD_MAX_BYTES;
    process.env.FILE_UPLOAD_MAX_BYTES = "4";
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    try {
      await expect(
        service.uploadPrivateFile({
          originalName: "template.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 5,
          uploadedByUserId: "contract-staff-1",
          buffer: Buffer.from("12345")
        })
      ).rejects.toThrow("上传文件超过系统限制，请压缩后重新上传或联系管理员");
      expect(storage.write).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.FILE_UPLOAD_MAX_BYTES;
      else process.env.FILE_UPLOAD_MAX_BYTES = previous;
    }
  });

  it("rejects extensions outside controlled Word Excel PDF and image types", async () => {
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    await expect(
      service.uploadPrivateFile({
        originalName: "template.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
        uploadedByUserId: "contract-staff-1",
        buffer: Buffer.from("text")
      })
    ).rejects.toThrow("文件格式不支持，请上传 PDF、Word、Excel 或图片资料");
    expect(storage.write).not.toHaveBeenCalled();
  });

  it.each([
    ["旧版报价.doc", "application/msword"],
    ["旧版清单.xls", "application/vnd.ms-excel"]
  ])(
    "accepts the controlled legacy Office file %s",
    async (originalName, mimeType) => {
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          create: jest.fn().mockResolvedValue({
            id: "file-legacy",
            bucket: "private-local",
            objectKey: `uploads/${originalName}`,
            originalName,
            mimeType,
            sizeBytes: VALID_MINIMAL_PDF.length,
            uploadedByUserId: "material-1"
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) =>
            callback(legacyFileTransaction(tx))
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as never,
        storage as never
      );

      await expect(
        service.uploadPrivateFile({
          originalName,
          mimeType,
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "material-1",
          buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00, 0x00, 0x00])
        })
      ).resolves.toMatchObject({ id: "file-legacy" });
    }
  );

  it("rechecks scope at signed attachment ticket consumption and returns the same original bytes", async () => {
    const keySetting = "SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY";
    const oldKey = process.env[keySetting];
    process.env[keySetting] = "a".repeat(64);
    try {
      const original = Buffer.from("%PDF-1.4 signed original");
      const binding = { database: "isolated", role: "attachment_runtime", xid: "88", backend: "5", expires: "1795370000" };
      const file = { id: "file", bucket: "private-local", objectKey: "uploads/signed-contract-settlement/fixture/original",
        originalName: "已签原件.pdf", mimeType: "application/pdf", sizeBytes: original.length,
        contentSha256: createHash("sha256").update(original).digest("hex"), storageStatus: "active" };
      const scope = { projectId: "project", settlementId: "settlement", fileId: "file" };
      const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([binding]).mockResolvedValueOnce([file])
        .mockResolvedValueOnce([binding]).mockResolvedValueOnce([file])
        .mockResolvedValueOnce([binding]).mockResolvedValueOnce([file])
        .mockResolvedValueOnce([binding]).mockResolvedValueOnce([file])
        .mockResolvedValueOnce([binding]).mockResolvedValueOnce([]) };
      const prisma = { $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx)) };
      const service = new FileService(prisma as unknown as PrismaService, audit as never, storage as never);
      storage.read.mockResolvedValue(original);
      const issued = await service.createSignedSettlementDownloadTicket(scope, { actorUserId: "actor", downloadReason: "核对原件" });
      const issuedSecond = await service.createSignedSettlementDownloadTicket(scope, { actorUserId: "actor", downloadReason: "核对原件" });
      expect(issued).not.toHaveProperty("objectKey");
      const query = new URL(issued.downloadUrl, "http://localhost").searchParams;
      const input = { actorUserId: "actor", downloadReason: query.get("downloadReason")!, expiresAt: query.get("expiresAt")!, jti: query.get("jti")!, token: query.get("token")! };
      const querySecond = new URL(issuedSecond.downloadUrl, "http://localhost").searchParams;
      const inputSecond = { actorUserId: "actor", downloadReason: querySecond.get("downloadReason")!, expiresAt: querySecond.get("expiresAt")!, jti: querySecond.get("jti")!, token: querySecond.get("token")! };
      await expect(service.readSignedSettlementFile({ ...scope, projectId: "other" }, input)).rejects.toThrow("下载链接校验失败");
      await expect(service.readSignedSettlementFile(scope, { ...input, actorUserId: "other" })).rejects.toThrow("下载链接校验失败");
      expect((await service.readSignedSettlementFile(scope, input)).buffer).toEqual(original);
      expect(storage.read).toHaveBeenCalledWith(file.objectKey);
      expect(audit.record.mock.calls.map(([, f]) => f.action)).toEqual(["file.download.ticket", "file.download.ticket", "file.download"]);
      await expect(service.readSignedSettlementFile(scope, input)).rejects.toThrow("下载链接已使用或已失效");
      await expect(service.readSignedSettlementFile(scope, inputSecond)).rejects.toThrow("当前账号无权");
      expect(storage.read).toHaveBeenCalledTimes(1);
    } finally {
      if (oldKey === undefined) delete process.env[keySetting];
      else process.env[keySetting] = oldKey;
    }
  });

  it("returns only signed-settlement upload metadata and audits the storage key written in the transaction", async () => {
    const uploaded = { id: "file-signed", originalName: "已签原件.pdf", mimeType: "application/pdf" };
    const tx = { fileObject: { create: jest.fn().mockResolvedValue(uploaded) } };
    const prisma = { $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx)) };
    const service = new FileService(prisma as unknown as PrismaService, audit as never, storage as never);
    const buffer = VALID_MINIMAL_PDF;

    await expect(service.uploadPrivateFile({
      originalName: uploaded.originalName, mimeType: uploaded.mimeType, sizeBytes: buffer.length,
      uploadedByUserId: "contract-staff", signedSettlementProjectId: "project-1", buffer
    })).resolves.toEqual(uploaded);

    expect(tx.fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ objectKey: expect.stringMatching(/^uploads\/signed-contract-settlement\//) }),
      select: { id: true, originalName: true, mimeType: true }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "file.upload",
      metadata: expect.objectContaining({ objectKey: storage.write.mock.calls[0][0], bucket: "private-local", sizeBytes: buffer.length })
    }));
  });

  it("rejects DOCM and XLSM macro files", async () => {
    const service = new FileService({} as PrismaService, audit as never, storage as never);

    for (const originalName of ["template.docm", "bill.xlsm"]) {
      await expect(
        service.uploadPrivateFile({
          originalName,
          mimeType: "application/octet-stream",
          sizeBytes: 4,
          uploadedByUserId: "contract-staff-1",
          buffer: Buffer.from("data")
        })
      ).rejects.toThrow("文件格式不支持，请上传 PDF、Word、Excel 或图片资料");
    }
    expect(storage.write).not.toHaveBeenCalled();
  });

  it("inspects magic bytes and overwrites client-supplied MIME with canonical MIME", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...data,
          id: "file-1"
        }))
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as never, storage as never);

    await expect(
      service.uploadPrivateFile({
        originalName: "template.docx",
        mimeType: "application/octet-stream",
        sizeBytes: 15,
        uploadedByUserId: "contract-staff-1",
        buffer: Buffer.from("not-a-real-docx")
      })
    ).rejects.toThrow("文件内容与扩展名不匹配或存在安全风险");
    expect(storage.write).not.toHaveBeenCalled();

    const validZipHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    await expect(
      service.uploadPrivateFile({
        originalName: "template.docx",
        mimeType: "text/html",
        sizeBytes: validZipHeader.length,
        uploadedByUserId: "contract-staff-1",
        buffer: validZipHeader
      })
    ).resolves.toMatchObject({
      id: "file-1",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    expect(storage.write).toHaveBeenCalledTimes(1);
  });

  it("records the configured storage bucket for private uploads", async () => {
    storage.bucketName.mockReturnValue("private-cos-bucket");
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        create: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-cos-bucket",
          objectKey: "uploads/file-1.pdf",
          originalName: "archive.pdf",
          mimeType: "application/pdf",
          sizeBytes: VALID_MINIMAL_PDF.length,
          uploadedByUserId: "contract-staff-1"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await service.uploadPrivateFile({
      originalName: "archive.pdf",
      mimeType: "application/pdf",
      sizeBytes: VALID_MINIMAL_PDF.length,
      uploadedByUserId: "contract-staff-1",
      buffer: VALID_MINIMAL_PDF
    });

    expect(tx.fileObject.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bucket: "private-cos-bucket"
      })
    });
  });

  it("does not let the original uploader use a historical Review file ticket after losing project access", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue({
        id: "file-historical-review", bucket: "private-local", objectKey: "uploads/review.pdf",
        originalName: "旧原件.pdf", mimeType: "application/pdf", sizeBytes: VALID_MINIMAL_PDF.length, contentSha256: "a".repeat(64),
        uploadedByUserId: "original-uploader", storageStatus: "active", purgeReceiptId: null, supersedesFileObjectId: null
      }) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const legacy = legacyFileTransaction(tx);
    const database = new Proxy(legacy, { get(target, key, receiver) {
      if (key !== "$queryRaw") return Reflect.get(target, key, receiver);
      return (query: { sql: string }) => {
        if (query.sql.includes("contract_economic_review_file_reference_catalog")) return [{ state: "ready" }];
        if (query.sql.includes("contract_economic_review_file_reference_completed_206")) return [{ completed: true }];
        if (query.sql.includes("contract_economic_review_ticket_references")) return [{ reviewId: "review-1", projectId: "old-project" }];
        return Reflect.get(target, key, receiver)(query);
      };
    } });
    const visibility = jest.spyOn(ProjectVisibilityService.prototype, "visibleProjectIdsInTransaction").mockResolvedValue([]);
    const service = new FileService(
      { $transaction: (operation: (value: typeof tx) => unknown) => operation(database) } as unknown as PrismaService,
      audit as unknown as AuditService, storage as unknown as PrivateFileStorage
    );
    try {
      await expect(service.createDownloadTicket("file-historical-review", {
        actorUserId: "original-uploader", downloadReason: "查看原履约复核"
      })).rejects.toBeInstanceOf(ForbiddenException);
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
      expect(storage.read).not.toHaveBeenCalled();
    } finally {
      visibility.mockRestore();
    }
  });

  it.each(["same-key retained peer", "missing reference in confirmed source", "confirmed source with incomplete display summary", "incomplete retention migration", "ordinary unreferenced file"])(
    "applies the correct uploader ticket policy for %s",
    async scenario => {
      const fileId = scenario === "same-key retained peer" ? "alias-file" : "original-file";
      const tx = {
        contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue({
          id: fileId, bucket: "private-local", objectKey: "uploads/frozen-original.pdf",
          originalName: "旧原件.pdf", mimeType: "application/pdf", sizeBytes: 12, contentSha256: "a".repeat(64),
          uploadedByUserId: "original-uploader", storageStatus: "active", purgeReceiptId: null, supersedesFileObjectId: null
        }) },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        contractArchiveFile: { findFirst: jest.fn() },
        settlementArchiveFile: { findFirst: jest.fn() },
        paymentExecution: { findFirst: jest.fn() },
        auditLog: { create: jest.fn() }
      };
      const legacy = legacyFileTransaction(tx);
      const database = new Proxy(legacy, { get(target, key, receiver) {
        if (key !== "$queryRaw") return Reflect.get(target, key, receiver);
        return (query: { sql: string }) => {
          if (query.sql.includes("contract_economic_review_file_reference_catalog")) return [{ state: "ready" }];
          if (query.sql.includes("contract_economic_review_file_reference_completed_206")) return [{ completed: scenario !== "incomplete retention migration" }];
          if (query.sql.includes("contract_economic_review_ticket_references")) return [];
          if (query.sql.includes("contract_economic_review_ticket_orphaned_proof")) {
            // The confirmed, nested proof still contains this file. In this
            // persistence fixture, display-only fields on the outer side are
            // absent, so a SQL predicate on any of them would filter it out.
            const filtersDisplayOnlyFields = /side\.value->>?'(?:formal|numericProtocolVersion|projectId)'/u.test(query.sql);
            return [{
              retainedAlias: scenario === "same-key retained peer",
              confirmedWithoutReference: scenario === "missing reference in confirmed source" ||
                (scenario === "confirmed source with incomplete display summary" && !filtersDisplayOnlyFields)
            }];
          }
          return Reflect.get(target, key, receiver)(query);
        };
      } });
      const service = new FileService(
        { $transaction: (operation: (value: typeof tx) => unknown) => operation(database) } as unknown as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );
      const ticket = service.createDownloadTicket(fileId, {
        actorUserId: "original-uploader", downloadReason: "查看原履约复核"
      });
      if (scenario === "ordinary unreferenced file") {
        await expect(ticket).resolves.toMatchObject({ fileId, fileName: "旧原件.pdf" });
      } else {
        await expect(ticket).rejects.toBeInstanceOf(scenario === "incomplete retention migration" ? ServiceUnavailableException : ForbiddenException);
        expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
      }
      expect(storage.read).not.toHaveBeenCalled();
    }
  );

  it("binds a signed-settlement photo ticket to current project authority and rejects a stale ticket after revocation", async () => {
    const buffer = Buffer.from("isolated PNG content");
    const file = {
      id: "settlement-photo", bucket: "private-local", objectKey: `${signedSettlementUploadPrefix("project")}photo.png`,
      originalName: "已签单.png", mimeType: "image/png", sizeBytes: buffer.length, uploadedByUserId: "staff",
      storageStatus: "active", contentSha256: createHash("sha256").update(buffer).digest("hex")
    };
    const settlement = { projectId: "project", ownerUserId: "staff", state: "pending_review" };
    let hasRole = true;
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      signedContractSettlementAttachment: { findUnique: jest.fn().mockImplementation(async () => ({ sha256: file.contentSha256, settlement })) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockImplementation(async () => hasRole ? [{ projectId: "project", positionKey: "contract_director" }] : []) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project" }]) }
    };
    const prisma = { $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(legacyFileTransaction(tx))) } as unknown as PrismaService;
    const service = new FileService(prisma, audit as unknown as AuditService, storage as unknown as PrivateFileStorage);
    storage.read.mockResolvedValue(buffer);
    const request = { actorUserId: "director", downloadReason: "主管复核已签结算", accessMode: "preview" as const };
    const ticket = await service.createDownloadTicket(file.id, request);
    const secondTicket = await service.createDownloadTicket(file.id, request);
    const search = new URL(ticket.downloadUrl, "https://fixture.invalid").searchParams;
    const issued = { ...request, jti: search.get("jti")!, token: search.get("token")!, expiresAt: ticket.expiresAt };
    const secondSearch = new URL(secondTicket.downloadUrl, "https://fixture.invalid").searchParams;
    const secondIssued = { ...request, jti: secondSearch.get("jti")!, token: secondSearch.get("token")!, expiresAt: secondTicket.expiresAt };
    const result = await service.readPrivateFile(file.id, issued);
    expect(result.buffer.equals(buffer)).toBe(true);
    expect(result.accessMode).toBe("preview");
    await expect(service.readPrivateFile(file.id, issued)).rejects.toThrow("下载链接已使用或已失效");
    storage.read.mockClear();
    hasRole = false;
    await expect(service.readPrivateFile(file.id, secondIssued)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.createDownloadTicket(file.id, { ...request, actorUserId: "staff" })).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it("creates a short-lived download ticket for a private file", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "合同归档复核"
    });

    expect(ticket.fileId).toBe("file-1");
    expect(ticket.downloadUrl).toContain("/files/file-1/download?");
    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(ticket.downloadUrl).toContain(
      `downloadReason=${encodeURIComponent("合同归档复核")}`
    );
    expect(ticket.expiresAt).toMatch(/T/);
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "合同归档复核"
      }
    });
  });

  it("allows the uploader to download an unbound temporary document via a short-lived ticket", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "generated-docx",
          bucket: "private-local",
          objectKey: "uploads/generated-docx.pdf",
          originalName: "HT-20260806-007-外发合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "owner-1"
        })
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      approvalFormGenerationClaim: { findFirst: jest.fn().mockResolvedValue(null) },
      projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("generated-docx", {
      actorUserId: "owner-1",
      downloadReason: "外发合同核对"
    });

    expect(ticket.downloadUrl).toContain("/files/generated-docx/download?");
    expect(ticket.downloadUrl).toContain("actorUserId=owner-1");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "owner-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "generated-docx",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "外发合同核对"
      }
    });
  });

  it("publishes a download-ticket capability only after the same file ACL check", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.getDownloadTicketCapability("file-1", "finance-1")
    ).resolves.toEqual({
      availableActions: ["create_private_file_download_ticket"],
      action: {
        key: "create_private_file_download_ticket",
        enabled: true
      }
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("authorizes an offline-revision preview by the current contract owner, not the former uploader", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "preview-pdf",
          bucket: "private-local",
          objectKey: "uploads/preview-pdf.pdf",
          originalName: "线下修订预览.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "former-owner"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      offlineRevisionBinding: jest.fn().mockResolvedValue([{ contractVersionId: "version-1" }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          ownerUserId: "current-owner",
          voidedAt: null
        })
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("preview-pdf", {
        actorUserId: "current-owner",
        downloadReason: "复核本轮合同差异"
      })
    ).resolves.toMatchObject({ fileId: "preview-pdf" });
    await expect(
      service.createDownloadTicket("preview-pdf", {
        actorUserId: "former-owner",
        downloadReason: "复核本轮合同差异"
      })
    ).rejects.toThrow("当前账号无权下载该线下修订稿文件");

    tx.fileObject.findUnique.mockResolvedValue({
      id: "offline-docx",
      bucket: "private-local",
      objectKey: "uploads/offline-docx.docx",
      originalName: "线下修订稿.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 24,
      uploadedByUserId: "former-owner"
    });
    await expect(
      service.createDownloadTicket("offline-docx", {
        actorUserId: "current-owner",
        downloadReason: "复核线下修订原文"
      })
    ).resolves.toMatchObject({ fileId: "offline-docx" });
    await expect(
      service.createDownloadTicket("offline-docx", {
        actorUserId: "former-owner",
        downloadReason: "复核线下修订原文"
      })
    ).rejects.toThrow("当前账号无权下载该线下修订稿文件");
    expect(tx.offlineRevisionBinding.mock.calls).toEqual([
      ["preview-pdf"], ["preview-pdf"], ["offline-docx"], ["offline-docx"]
    ]);
  });

  it("rejects download ticket creation when actor cannot access the file", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const result = service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
    await expect(result).rejects.toThrow("当前账号无权下载该资料");
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("allows project archive roles to create download tickets for takeover evidence", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "历史合同扫描件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "contract_takeover",
          businessId: "takeover-1"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "复核历史接管资料"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(tx.contractTakeover.findUnique).toHaveBeenCalledWith({
      where: { id: "takeover-1" },
      select: { projectId: true }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "复核历史接管资料"
      }
    });
  });

  it("denies takeover evidence download tickets to users outside the project", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "历史合同扫描件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "contract_takeover",
          businessId: "takeover-1"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", {
        actorUserId: "other-project-user-1",
        downloadReason: "复核历史接管资料"
      })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(tx.contractTakeover.findUnique).toHaveBeenCalledWith({
      where: { id: "takeover-1" },
      select: { projectId: true }
    });
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it.each([
    "contract_staff",
    "contract_director",
    "finance_staff",
    "finance_director",
    "comprehensive_director"
  ])("allows %s to use a short ticket for a project-visible takeover correction attachment", async (positionKey) => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "correction-file-1",
          bucket: "private-local",
          objectKey: "uploads/correction-file-1.pdf",
          originalName: "主体更正依据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-user"
        })
      },
      contractTakeoverCorrection: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "project-1" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey }]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("correction-file-1", {
      actorUserId: `actor-${positionKey}`,
      downloadReason: "复核历史主体更正依据"
    });

    expect(tx.contractTakeoverCorrection.groupBy).toHaveBeenCalledWith({
      where: { attachmentFileId: "correction-file-1" },
      by: ["projectId"],
      orderBy: { projectId: "asc" },
      take: 2
    });
    expect(ticket.expiresAt).toBeTruthy();
    expect(ticket.downloadUrl).toContain("correction-file-1");
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "file.download.ticket",
      businessId: "correction-file-1"
    }));
  });

  it("denies a takeover correction attachment even to its uploader without an approved project role", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "correction-file-1",
          bucket: "private-local",
          objectKey: "uploads/correction-file-1.pdf",
          originalName: "主体更正依据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "unapproved-uploader"
        })
      },
      contractTakeoverCorrection: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "project-1" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "project_manager" }])
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.createDownloadTicket("correction-file-1", {
      actorUserId: "unapproved-uploader",
      downloadReason: "复核历史主体更正依据"
    })).rejects.toThrow("当前账号无权下载该历史接管更正依据");
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it.each(["formal", "authorization"])(
    "does not let correction ACL override an invalidated governed contract %s file",
    async (kind) => {
      const invalidated = {
        status: "invalidated",
        contractVersionId: "contract-version-1",
        originContractVersionId: "contract-version-1"
      };
      const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "conflicting-file",
            bucket: "private-local",
            objectKey: "uploads/conflicting-file.pdf",
            originalName: "已失效合同文件.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12,
            uploadedByUserId: "contract-user"
          })
        },
        contractFormalFile: {
          findFirst: jest.fn().mockResolvedValue(kind === "formal" ? invalidated : null)
        },
        contractAuthorization: {
          findFirst: jest.fn().mockResolvedValue(kind === "authorization" ? invalidated : null)
        },
        pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
        contractSealTask: { findFirst: jest.fn() },
        contractTakeoverCorrection: {
          groupBy: jest.fn().mockResolvedValue([{ projectId: "project-1" }])
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_director" }])
        },
        auditLog: { create: jest.fn() }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(service.createDownloadTicket("conflicting-file", {
        actorUserId: "contract-director",
        downloadReason: "复核历史主体更正依据"
      })).rejects.toThrow("当前账号无权下载该合同签署资料");
      expect(tx.contractTakeoverCorrection.groupBy).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
    }
  );

  it("denies takeover correction file bindings across two projects before checking actor roles", async () => {
    const tx = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "correction-file-1",
          bucket: "private-local",
          objectKey: "uploads/correction-file-1.pdf",
          originalName: "主体更正依据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "uploader"
        })
      },
      contractTakeoverCorrection: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "project-1" }, { projectId: "project-2" }])
      },
      projectMember: { findMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as unknown as AuditService, storage as unknown as PrivateFileStorage);

    await expect(service.createDownloadTicket("correction-file-1", {
      actorUserId: "uploader", downloadReason: "复核历史接管依据"
    })).rejects.toThrow("资料文件存在跨业务绑定冲突");
    expect(tx.projectMember.findMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("allows finance users to create download tickets for linked contract archives", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          contractVersionId: "contract-version-1",
          fileId: "file-1",
          status: "confirmed"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it.each(["generated_approval", "direct_signed"])(
    "requires a current archive reader role for a %s original even when the caller uploaded it",
    async archiveSource => {
      const buffer = Buffer.from("synthetic signed PDF");
      const file = {
        id: "signed-file", originalName: "盖章合同.pdf", mimeType: "application/pdf",
        bucket: "private-local", objectKey: "uploads/signed-file.pdf", sizeBytes: buffer.length,
        uploadedByUserId: "archive-handler", storageStatus: "active",
        contentSha256: createHash("sha256").update(buffer).digest("hex")
      };
      const evidence = { id: "evidence", fileId: file.id, archiveFileId: "archive", contractVersionId: "version" };
      const parent = {
        id: "archive", archiveProtocolVersion: 2, archiveSource, contractVersionId: "version", status: "confirmed",
        approvalInstanceId: archiveSource === "generated_approval" ? "approval" : null,
        sealTaskId: archiveSource === "generated_approval" ? "seal" : null
      };
      let active = true;
      let archiveRole = true;
      const tx = {
        contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        contractArchiveEvidenceFile: {
          findFirst: jest.fn().mockResolvedValue(evidence),
          findMany: jest.fn().mockResolvedValue([evidence])
        },
        contractArchiveFile: { findUnique: jest.fn().mockResolvedValue(parent) },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ id: "version", contractId: "contract", signingSubjectType: "our_company" })
        },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract", projectId: "project" }) },
        user: { findUnique: jest.fn().mockImplementation(async () => ({ isActive: active })) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn().mockImplementation(async () => archiveRole ? [{ positionKey: "contract_staff" }] : [])
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(legacyFileTransaction(tx))
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma, audit as unknown as AuditService, storage as unknown as PrivateFileStorage
      );
      storage.read.mockResolvedValue(buffer);
      const request = { actorUserId: file.uploadedByUserId, downloadReason: "复核盖章合同" };
      const ticket = await service.createDownloadTicket(file.id, request);
      const url = new URL(ticket.downloadUrl, "https://fixture.invalid");
      const issued = {
        ...request,
        expiresAt: ticket.expiresAt,
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      };

      audit.record.mockClear();
      archiveRole = false;
      await expect(service.getDownloadTicketCapability(file.id, request.actorUserId)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.createDownloadTicket(file.id, request)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.readPrivateFile(file.id, issued)).rejects.toBeInstanceOf(ForbiddenException);

      archiveRole = true;
      active = false;
      await expect(service.createDownloadTicket(file.id, request)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.readPrivateFile(file.id, issued)).rejects.toBeInstanceOf(ForbiddenException);
      expect(storage.read).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download" }));
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
    }
  );

  it("rejects download tickets for pending contract archive files", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "待确认盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          contractVersionId: "contract-version-1",
          fileId: "file-1",
          status: "pending_confirm"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "finance-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("资料尚未归档确认，暂不能下载");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects download tickets for pending settlement archive files", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "待确认签章结算单.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-staff-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-archive-file-1",
          settlementId: "settlement-1",
          fileId: "file-1",
          status: "pending_confirm"
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "finance-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("资料尚未归档确认，暂不能下载");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("allows finance users to create download tickets for project receipt vouchers", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "收款凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: {
        findFirst: jest.fn().mockResolvedValue({
          id: "receipt-1",
          projectId: "project-1",
          voucherFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("allows finance users to create download tickets for project proxy payment vouchers", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "总包代付凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "proxy-payment-1",
          projectId: "project-1",
          voucherFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("allows budget users to create download tickets for upstream settlement vouchers", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "对上审定凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "budget-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "upstream-1",
          projectId: "project-1",
          voucherFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "budget-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=budget-1");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "budget-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("allows 10-role finance users and rejects non-10/non-budget users from downloading upstream settlement vouchers", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "对上审定凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "budget-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "upstream-1",
          projectId: "project-1",
          voucherFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "finance-1", downloadReason: "资料下载复核" })
    ).resolves.toMatchObject({ fileId: "file-1" });

    tx.projectMember.findMany.mockResolvedValue([{ positionKey: "engineering_foreman" }]);
    audit.record.mockClear();
    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "foreman-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("allows project finance users to download upstream fund evidence", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "挂靠拨款依据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", {
        actorUserId: "finance-1",
        downloadReason: "上游资金依据复核"
      })
    ).resolves.toMatchObject({
      downloadUrl: expect.stringContaining("actorUserId=finance-1")
    });
    expect(tx.projectUpstreamFundFact.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { evidenceFileId: "file-1" },
          { confirmationSignatureFileId: "file-1" }
        ]
      },
      select: { projectId: true }
    });
  });

  it("rejects non-finance project roles from downloading upstream fund evidence", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "挂靠拨款依据.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: {
        findFirst: jest.fn().mockResolvedValue({ projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", {
        actorUserId: "budget-1",
        downloadReason: "上游资金依据复核"
      })
    ).rejects.toThrow("当前账号无权下载该上游资金资料");
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("does not grant upstream settlement voucher access through voided records", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "作废对上审定凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "budget-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "budget-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(tx.projectUpstreamSettlement.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { voucherFileId: "file-1" },
          { confirmationSignatureFileId: "file-1" }
        ],
        voidedAt: null
      },
      select: { projectId: true }
    });
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("allows financing approval roles to create download tickets for project financing quota attachments", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "项目垫资额度附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "project-manager-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectSettlementExceptionQuota: { findFirst: jest.fn().mockResolvedValue(null) },
      projectFinancingQuota: {
        findFirst: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          attachmentFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-director-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-director-1");
    expect(tx.projectFinancingQuota.findFirst).toHaveBeenCalledWith({
      where: { attachmentFileId: "file-1" },
      select: { projectId: true }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-director-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("rejects finance staff from downloading project financing quota attachments", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "项目垫资额度附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "project-manager-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectSettlementExceptionQuota: { findFirst: jest.fn().mockResolvedValue(null) },
      projectFinancingQuota: {
        findFirst: jest.fn().mockResolvedValue({
          id: "financing-quota-1",
          projectId: "project-1",
          attachmentFileId: "file-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "finance-staff-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("allows project expense approvers to create download tickets for request attachments", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "综合费用附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "employee-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectExpenseExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectExpenseRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "expense-1",
          projectId: "project-1",
          applicantUserId: "employee-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "budget_director" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "budget-director-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=budget-director-1");
    expect(tx.projectExpenseRequest.findFirst).toHaveBeenCalledWith({
      where: { attachmentFileId: "file-1", voidedAt: null },
      select: {
        id: true,
        projectId: true,
        applicantUserId: true,
        handlerUserId: true,
        status: true
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "budget-director-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("allows finance users to create download tickets for project expense execution vouchers", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "综合费用实付凭证.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "cashier-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectExpenseExecution: {
        findFirst: jest.fn().mockResolvedValue({
          projectId: "project-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(tx.projectExpenseExecution.findFirst).toHaveBeenCalledWith({
      where: { voucherFileId: "file-1" },
      select: { projectId: true }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("allows archive-readable contract roles to download active project owner contract files", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "业主主合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectOwnerContract: {
        findFirst: jest.fn(({ where }: { where: { voidedAt?: null | { not: null } } }) =>
          Promise.resolve(
            where.voidedAt === null
              ? {
                  id: "owner-contract-1",
                  projectId: "project-1",
                  fileId: "file-1",
                  voidedAt: null
                }
              : {
                  id: "owner-contract-voided",
                  projectId: "project-1",
                  fileId: "file-1",
                  voidedAt: new Date("2026-07-01T00:00:00.000Z")
                }
          )
        )
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_director" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "contract-director-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=contract-director-1");
    expect(tx.projectOwnerContract.findFirst).toHaveBeenCalledWith({
      where: { fileId: "file-1", voidedAt: null },
      select: { projectId: true, status: true, recordedByUserId: true }
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "contract-director-1",
      action: "file.download.ticket",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        expiresAt: ticket.expiresAt,
        downloadReason: "资料下载复核"
      }
    });
  });

  it("does not grant project owner contract file access through voided records", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "作废业主主合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-uploader"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectReceipt: { findFirst: jest.fn().mockResolvedValue(null) },
      projectProxyPayment: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      projectOwnerContract: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "owner-contract-voided" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_director" }])
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "contract-director-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(1, {
      where: { fileId: "file-1", voidedAt: null },
      select: { projectId: true, status: true, recordedByUserId: true }
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(2, {
      where: { fileId: "file-1", voidedAt: { not: null } },
      select: { id: true }
    });
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("rejects uploader download when the project owner contract file belongs to a voided record", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "作废业主主合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "contract-uploader"
        })
      },
      projectOwnerContract: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: "owner-contract-voided" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "contract-uploader", downloadReason: "资料下载复核" })
    ).rejects.toThrow("当前账号无权下载该资料");
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(1, {
      where: { fileId: "file-1", voidedAt: null },
      select: { projectId: true, status: true, recordedByUserId: true }
    });
    expect(tx.projectOwnerContract.findFirst).toHaveBeenNthCalledWith(2, {
      where: { fileId: "file-1", voidedAt: { not: null } },
      select: { id: true }
    });
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("blocks raw-file bypass: allows the applicant to download an approval-form PDF", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "审批单-PAY-2026-001.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "payment_request",
          businessId: "pay-1",
          fileId: "file-1",
          templateKey: "approval_form"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "approved"
        })
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.createDownloadTicket("file-1", {
      actorUserId: "applicant-1",
      downloadReason: "资料下载复核"
    })).rejects.toThrow("审批单必须通过专用下载入口下载");
  });

  it("blocks raw-file bypass: allows finance staff to download a project expense approval-form PDF by project role", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "审批单-BX-2026-001.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "chairman-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectExpenseRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({ id: "expense-1", projectId: "project-1" })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "project_expense_request",
          businessId: "expense-1",
          fileId: "file-1",
          templateKey: "approval_form"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "approved"
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }]) },
      position: { findMany: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    })).rejects.toThrow("审批单必须通过专用下载入口下载");
    expect(tx.projectExpenseRequest.findUnique).not.toHaveBeenCalled();
  });

  it("requires current contract project access even for the original archive uploader", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          originalName: "合同归档.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "uploader"
        })
      },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "contract_version", businessId: "version-1"
        })
      },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: "contract-1" }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
    } as unknown as PrismaService;
    const service = new FileService(prisma, audit as never, storage as never);

    await expect(service.createDownloadTicket("file-1", { actorUserId: "uploader" }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download.ticket" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));

    tx.projectMember.findMany.mockResolvedValue([{ positionKey: "contract_staff" }]);
    await expect(service.createDownloadTicket("file-1", { actorUserId: "uploader" }))
      .resolves.toMatchObject({ fileId: "file-1" });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      actorUserId: "uploader", action: "file.download.ticket", businessId: "file-1"
    }));
  });

  it("allows finance staff to download a project expense archived PDF by project role", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "报销归档-BX-2026-001.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-director-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      projectExpenseRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({ id: "expense-1", projectId: "project-1" })
      },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      archiveRecord: {
        findFirst: jest.fn().mockResolvedValue({
          businessType: "project_expense_request",
          businessId: "expense-1"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }]) },
      position: { findMany: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });

    expect(ticket.downloadUrl).toContain("actorUserId=finance-1");
    expect(tx.archiveRecord.findFirst).toHaveBeenCalledWith({
      where: { fileId: "file-1" },
      select: { businessType: true, businessId: true }
    });
  });

  it("blocks raw-file bypass: allows the applicant to download the latest in-progress settlement approval PDF", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "JS-2026-019-结算审批最新.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "settlement",
          businessId: "settlement-1",
          fileId: "file-1",
          templateKey: "settlement_approval_latest"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "in_progress"
        })
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.createDownloadTicket("file-1", {
      actorUserId: "applicant-1",
      downloadReason: "资料下载复核"
    })).rejects.toThrow("审批单必须通过专用下载入口下载");
  });

  it("blocks raw-file bypass: denies latest settlement approval PDF download to roles outside the frozen approval route", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "JS-2026-019-结算审批最新.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "settlement",
          businessId: "settlement-1",
          fileId: "file-1",
          templateKey: "settlement_approval_latest"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          frozenNodes: [
            { name: "物资员", mode: "any", roleKeys: ["material_staff"] },
            { name: "物资主管", mode: "any", roleKeys: ["material_director"] }
          ]
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({ id: "settlement-1", projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "engineering_foreman" }])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "engineering-user-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("审批单必须通过专用下载入口下载");
  });

  it("blocks raw-file bypass: allows latest settlement approval PDF download to roles in the frozen approval route", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "JS-2026-019-结算审批最新.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "settlement",
          businessId: "settlement-1",
          fileId: "file-1",
          templateKey: "settlement_approval_latest"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          frozenNodes: [
            { name: "物资员", mode: "any", roleKeys: ["material_staff"] },
            { name: "物资主管", mode: "any", roleKeys: ["material_director"] }
          ]
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({ id: "settlement-1", projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "material_staff" }])
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(service.createDownloadTicket("file-1", {
      actorUserId: "material-user-1",
      downloadReason: "资料下载复核"
    })).rejects.toThrow("审批单必须通过专用下载入口下载");
  });

  it("blocks raw-file bypass: does not treat non-signature approval logs as latest settlement approval PDF signatures", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "JS-2026-019-结算审批最新.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "settlement",
          businessId: "settlement-1",
          fileId: "file-1",
          templateKey: "settlement_approval_latest"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          frozenNodes: [{ name: "物资员", mode: "any", roleKeys: ["material_staff"] }]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn(async (args: { where?: { action?: unknown } }) =>
          args.where?.action ? null : { id: "remind-log-1", action: "remind" }
        )
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({ id: "settlement-1", projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "engineering_foreman" }])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "reminder-user-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("审批单必须通过专用下载入口下载");
    expect(tx.approvalActionLog.findFirst).not.toHaveBeenCalled();
  });

  it("blocks raw-file bypass: denies an unrelated user from downloading an approval-form PDF", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "审批单-PAY-2026-001.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "system-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-1",
          businessType: "payment_request",
          businessId: "pay-1",
          fileId: "file-1",
          templateKey: "approval_form"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-1",
          applicantUserId: "applicant-1",
          status: "approved"
        })
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ id: "pay-1", projectId: "project-1" })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", { actorUserId: "stranger-1", downloadReason: "资料下载复核" })
    ).rejects.toThrow("审批单必须通过专用下载入口下载");
  });

  it("rejects overly long download reasons before creating a ticket", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadTicket("file-1", {
        actorUserId: "finance-1",
        downloadReason: "下载".repeat(101)
      })
    ).rejects.toThrow("下载原因不能超过 200 个字，请精简后重新提交");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("uses the default audit reason when the download reason is blank", async () => {
    const file = {
      id: "file-1",
      bucket: "private",
      objectKey: "private/file-1.pdf",
      originalName: "合同.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      contentSha256: "a".repeat(64),
      storageStatus: "active",
      uploadedByUserId: "uploader-1"
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    jest.spyOn(service as unknown as { assertCanDownloadFileObject: () => Promise<undefined> },
      "assertCanDownloadFileObject").mockResolvedValue(undefined);

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "   "
    });

    expect(ticket.downloadUrl).toContain(
      `downloadReason=${encodeURIComponent("单据可见权限内下载")}`
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        metadata: expect.objectContaining({ downloadReason: "单据可见权限内下载" })
      })
    );
  });

  it("authorizes every file in a package before reading and records one package audit", async () => {
    const files = [
      {
        id: "file-1",
        bucket: "private",
        objectKey: "private/file-1.pdf",
        originalName: "合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: 13,
        contentSha256: "a".repeat(64),
        storageStatus: "active",
        uploadedByUserId: "uploader-1"
      },
      {
        id: "file-2",
        bucket: "private",
        objectKey: "private/file-2.pdf",
        originalName: "凭证.pdf",
        mimeType: "application/pdf",
        sizeBytes: 13,
        contentSha256: "b".repeat(64),
        storageStatus: "active",
        uploadedByUserId: "uploader-1"
      }
    ];
    const tx = {
      fileObject: { findMany: jest.fn().mockResolvedValue(files) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const assertDownload = jest
      .spyOn(service as unknown as {
        assertCanDownloadFileObject: (...args: unknown[]) => Promise<undefined>;
      }, "assertCanDownloadFileObject")
      .mockResolvedValue(undefined);
    jest.spyOn(service as unknown as {
      readVerifiedFileBuffer: (file: { id: string }) => Promise<Buffer>;
    }, "readVerifiedFileBuffer").mockImplementation(async (file) =>
      Buffer.from(`buffer-${file.id}`)
    );

    const result = await service.createDownloadPackage(["file-1", "file-2"], "actor-1");

    expect(assertDownload).toHaveBeenCalledTimes(2);
    expect(result.fileCount).toBe(2);
    expect(result.totalBytes).toBe(26);
    expect(result.buffer.subarray(0, 2).toString()).toBe("PK");
    expect(result.fileName).toMatch(/^资料库打包-\d{8}-\d{4}\.zip$/u);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "actor-1",
        action: "file.package.download",
        businessType: "file_package",
        metadata: expect.objectContaining({
          fileCount: 2,
          totalBytes: 26,
          fileIds: ["file-1", "file-2"]
        })
      })
    );
  });

  it("fails a package without audit when any selected file is not authorized", async () => {
    const files = [
      { id: "file-1", originalName: "合同.pdf", sizeBytes: 5 },
      { id: "file-2", originalName: "凭证.pdf", sizeBytes: 6 }
    ];
    const tx = {
      fileObject: { findMany: jest.fn().mockResolvedValue(files) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    jest.spyOn(service as unknown as {
      assertCanDownloadFileObject: (tx: unknown, file: { id: string }) => Promise<undefined>;
    }, "assertCanDownloadFileObject")
      .mockImplementation(async (_tx, file) => {
        if (file.id === "file-2") throw new ForbiddenException("当前账号无权下载该归档原件");
        return undefined;
      });
    const read = jest.spyOn(service as unknown as {
      readVerifiedFileBuffer: () => Promise<Buffer>;
    }, "readVerifiedFileBuffer");

    await expect(
      service.createDownloadPackage(["file-1", "file-2"], "actor-1")
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.package.download" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied", businessType: "file_package" }));
  });

  it("rejects an oversized package before any per-file read", async () => {
    const service = new FileService(
      { $transaction: jest.fn() } as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.createDownloadPackage(
        Array.from({ length: 51 }, (_, index) => `file-${index}`),
        "actor-1"
      )
    ).rejects.toThrow("单次最多打包 50 份资料，请减少选择后重试");
  });

  it("reads a private file through a short-lived ticket and records download audit", async () => {
    const buffer = Buffer.from("%PDF-1.4\nabc");
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256: createHash("sha256").update(buffer).digest("hex")
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(buffer);

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    audit.record.mockClear();

    const result = await service.readPrivateFile("file-1", {
      actorUserId: url.searchParams.get("actorUserId") ?? "",
      expiresAt: url.searchParams.get("expiresAt") ?? "",
      downloadReason: url.searchParams.get("downloadReason") ?? "",
      jti: url.searchParams.get("jti") ?? "",
      token: url.searchParams.get("token") ?? ""
    });

    expect(result.buffer).toEqual(buffer);
    expect(storage.read).toHaveBeenCalledWith("uploads/file-1.pdf");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.download",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        originalName: "盖章合同.pdf",
        sizeBytes: 12,
        downloadReason: "资料下载复核"
      }
    });

    const legacyExpiresAt = new Date(Date.now() + 60_000).toISOString();
    const legacyToken = createHmac("sha256", "test-file-download-secret")
      .update(`file-1.finance-1.${legacyExpiresAt}.资料下载复核`)
      .digest("base64url");
    const dotV1Token = createHmac("sha256", "test-file-download-secret")
      .update(`file-1.finance-1.${legacyExpiresAt}.资料下载复核.download`)
      .digest("base64url");
    audit.record.mockClear();

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: "finance-1",
        expiresAt: legacyExpiresAt,
        downloadReason: "资料下载复核",
        token: legacyToken
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: "finance-1",
        expiresAt: legacyExpiresAt,
        downloadReason: "资料下载复核",
        jti: "dot-v1-jti",
        token: dotV1Token
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(audit.record).not.toHaveBeenCalled();

    const previewTicket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "合同正式文件复核",
      accessMode: "preview"
    });
    const previewUrl = new URL(`http://local${previewTicket.downloadUrl}`);
    expect(previewUrl.searchParams.get("accessMode")).toBe("preview");
    audit.record.mockClear();

    const previewResult = await service.readPrivateFile("file-1", {
      actorUserId: previewUrl.searchParams.get("actorUserId") ?? "",
      expiresAt: previewUrl.searchParams.get("expiresAt") ?? "",
      downloadReason: previewUrl.searchParams.get("downloadReason") ?? "",
      accessMode: "preview",
      jti: previewUrl.searchParams.get("jti") ?? "",
      token: previewUrl.searchParams.get("token") ?? ""
    });

    expect(previewResult.accessMode).toBe("preview");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "finance-1",
      action: "file.preview",
      businessType: "file_object",
      businessId: "file-1",
      metadata: {
        originalName: "盖章合同.pdf",
        sizeBytes: 12,
        downloadReason: "合同正式文件复核",
        accessMode: "preview"
      }
    });
  });

  it("rechecks formal final-contract access at download time and records the successful download", async () => {
    const buffer = Buffer.from("formal-final-contract");
    let hasContractStaffRole = true;
    const file = {
      id: "formal-final-file-1",
      bucket: "private-local",
      objectKey: "uploads/formal-final-file-1.docx",
      originalName: "双方最终版.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: buffer.length,
      uploadedByUserId: "contract-staff-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update(buffer).digest("hex")
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
      contractFormalFile: { findFirst: jest.fn().mockResolvedValue({
        contractVersionId: "version-1",
        purpose: "mutually_signed_final",
        status: "active",
        uploadedByUserId: "contract-staff-1",
        confirmedByUserId: "contract-director-1"
      }) },
      contractAuthorization: { findFirst: jest.fn().mockResolvedValue(null) },
      contractSealTask: { findFirst: jest.fn().mockResolvedValue({ handlerUserId: "handler-1" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-1", contractId: "contract-1" }) },
      contract: { findUnique: jest.fn().mockResolvedValue({
        projectId: "project-1", ownerUserId: "owner-1", voidedAt: null
      }) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn(() =>
        Promise.resolve(hasContractStaffRole ? [{ positionKey: "contract_staff" }] : [])
      ) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(legacyFileTransaction(tx)))
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(buffer);

    const ticket = await service.createDownloadTicket(file.id, {
      actorUserId: "contract-reader-1",
      downloadReason: "合同最终归档复核"
    });
    const secondTicket = await service.createDownloadTicket(file.id, {
      actorUserId: "contract-reader-1",
      downloadReason: "合同最终归档复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    const secondUrl = new URL(`http://local${secondTicket.downloadUrl}`);
    audit.record.mockClear();

    await expect(service.readPrivateFile(file.id, {
      actorUserId: url.searchParams.get("actorUserId") ?? "",
      expiresAt: url.searchParams.get("expiresAt") ?? "",
      downloadReason: url.searchParams.get("downloadReason") ?? "",
      jti: url.searchParams.get("jti") ?? "",
      token: url.searchParams.get("token") ?? ""
    })).resolves.toMatchObject({ buffer });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "file.download",
      businessId: file.id
    }));

    hasContractStaffRole = false;
    audit.record.mockClear();
    storage.read.mockClear();
    await expect(service.readPrivateFile(file.id, {
      actorUserId: secondUrl.searchParams.get("actorUserId") ?? "",
      expiresAt: secondUrl.searchParams.get("expiresAt") ?? "",
      downloadReason: secondUrl.searchParams.get("downloadReason") ?? "",
      jti: secondUrl.searchParams.get("jti") ?? "",
      token: secondUrl.searchParams.get("token") ?? ""
    })).rejects.toThrow("当前账号无权下载该合同签署资料");
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.download" }));
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "file.access.denied" }));
  });

  it("rejects a private file whose stored content hash no longer matches", async () => {
    const expectedHash = "0".repeat(64);
    const actualHash = createHash("sha256").update("tampered-file").digest("hex");
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256: expectedHash
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    storage.read.mockResolvedValue(Buffer.from("tampered-file"));

    try {
      const ticket = await service.createDownloadTicket("file-1", {
        actorUserId: "finance-1",
        downloadReason: "资料下载复核"
      });
      const url = new URL(`http://local${ticket.downloadUrl}`);
      audit.record.mockClear();

      await expect(
        service.readPrivateFile("file-1", {
          actorUserId: url.searchParams.get("actorUserId") ?? "",
          expiresAt: url.searchParams.get("expiresAt") ?? "",
          downloadReason: url.searchParams.get("downloadReason") ?? "",
          jti: url.searchParams.get("jti") ?? "",
          token: url.searchParams.get("token") ?? ""
        })
      ).rejects.toThrow("资料文件完整性校验失败，请联系管理员核对存储文件");

      const logged = JSON.stringify(loggerError.mock.calls);
      expect(loggerError).toHaveBeenCalled();
      expect(logged).not.toContain(expectedHash);
      expect(logged).not.toContain(actualHash);
      expect(logged).not.toContain("uploads/file-1.pdf");
      expect(logged).not.toContain("secret-id");
      expect(logged).not.toContain("secret-key");
      expect(audit.record).not.toHaveBeenCalled();
    } finally {
      loggerError.mockRestore();
    }
  });

  it.each([
    ["empty", ""],
    ["short", "abc"],
    ["uppercase", "A".repeat(64)],
    ["non-hex", "g".repeat(64)]
  ])("rejects a non-null malformed stored content hash: %s", async (_caseName, contentSha256) => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-malformed",
          bucket: "private-local",
          objectKey: "uploads/malformed.pdf",
          originalName: "合同附件.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    const loggerError = jest.spyOn(Logger.prototype, "error").mockImplementation();
    storage.read.mockResolvedValue(Buffer.from("%PDF-1.4\nabc"));

    try {
      const ticket = await service.createDownloadTicket("file-malformed", {
        actorUserId: "finance-1",
        downloadReason: "资料下载复核"
      });
      const url = new URL(`http://local${ticket.downloadUrl}`);
      audit.record.mockClear();

      await expect(
        service.readPrivateFile("file-malformed", {
          actorUserId: url.searchParams.get("actorUserId") ?? "",
          expiresAt: url.searchParams.get("expiresAt") ?? "",
          downloadReason: url.searchParams.get("downloadReason") ?? "",
          jti: url.searchParams.get("jti") ?? "",
          token: url.searchParams.get("token") ?? ""
        })
      ).rejects.toThrow("资料文件完整性校验失败，请联系管理员核对存储文件");

      expect(storage.read).toHaveBeenCalledWith("uploads/malformed.pdf");
      expect(loggerError).toHaveBeenCalledTimes(1);
      expect(loggerError).toHaveBeenCalledWith(
        "私有文件完整性校验失败 fileId=file-malformed"
      );
      expect(audit.record).not.toHaveBeenCalled();
    } finally {
      loggerError.mockRestore();
    }
  });

  it("keeps historical files without a content hash readable", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-legacy",
          bucket: "private-local",
          objectKey: "uploads/legacy.pdf",
          originalName: "历史合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256: null
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockResolvedValue(Buffer.from("legacy-file"));

    const ticket = await service.createDownloadTicket("file-legacy", {
      actorUserId: "finance-1",
      downloadReason: "历史资料复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    const result = await service.readPrivateFile("file-legacy", {
      actorUserId: url.searchParams.get("actorUserId") ?? "",
      expiresAt: url.searchParams.get("expiresAt") ?? "",
      downloadReason: url.searchParams.get("downloadReason") ?? "",
      jti: url.searchParams.get("jti") ?? "",
      token: url.searchParams.get("token") ?? ""
    });

    expect(result.buffer).toEqual(Buffer.from("legacy-file"));
  });

  it("rejects an inactive ticket file before storage read or download success audit", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-inactive-ticket",
          bucket: "private-local",
          objectKey: "uploads/inactive.pdf",
          originalName: "停用资料.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "quarantined",
          contentSha256: null
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-inactive-ticket", {
      actorUserId: "finance-1",
      downloadReason: "停用资料复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    audit.record.mockClear();

    await expect(
      service.readPrivateFile("file-inactive-ticket", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: url.searchParams.get("downloadReason") ?? "",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("资料文件当前不可用，请联系管理员核对文件状态");
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects tampered download ticket fields before reading or auditing a ticket", async () => {
    const tx = {
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1"
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const transaction = jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
      callback(legacyFileTransaction(tx))
    );
    const prisma = {
      $transaction: transaction
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    transaction.mockClear();
    audit.record.mockClear();

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: "篡改下载原因",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: "篡改下载原因",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(transaction).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    await expect(
      service.readPrivateFile("file-2", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: url.searchParams.get("downloadReason") ?? "",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(transaction).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: "other-user",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: url.searchParams.get("downloadReason") ?? "",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(transaction).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
        downloadReason: url.searchParams.get("downloadReason") ?? "",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(transaction).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("returns a business message when private storage cannot read a ticket file", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          bucket: "private-local",
          objectKey: "uploads/file-1.pdf",
          originalName: "盖章合同.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12,
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256: null
        })
      },
      contractArchiveFile: { findFirst: jest.fn() },
      settlementArchiveFile: { findFirst: jest.fn() },
      paymentExecution: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(legacyFileTransaction(tx))
      )
    } as unknown as PrismaService;
    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );
    storage.read.mockRejectedValueOnce(new Error("ENOENT: object missing"));

    const ticket = await service.createDownloadTicket("file-1", {
      actorUserId: "finance-1",
      downloadReason: "资料下载复核"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    audit.record.mockClear();

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: url.searchParams.get("actorUserId") ?? "",
        expiresAt: url.searchParams.get("expiresAt") ?? "",
        downloadReason: url.searchParams.get("downloadReason") ?? "",
        jti: url.searchParams.get("jti") ?? "",
        token: url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("资料文件暂时无法读取，请稍后重试或联系管理员核对私有存储");
    expect(storage.read).toHaveBeenCalledWith("uploads/file-1.pdf");
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects overly long download reasons before reading a ticket", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage
    );

    await expect(
      service.readPrivateFile("file-1", {
        actorUserId: "finance-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        token: "signed-ticket",
        downloadReason: "下载".repeat(101)
      })
    ).rejects.toThrow("下载原因不能超过 200 个字，请精简后重新提交");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(storage.read).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each(["image/jpeg", "image/png", "image/webp"])(
    "allows previewing confirmed contract archive %s scan images for management and project_manager while denying super_admin (P1-5)",
    async (mimeType) => {
      const makeService = (roleKey: string) => {
        const tx = {
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "archive-scan-1",
              bucket: "private-local",
              objectKey: "uploads/archive-scan-1.jpg",
              originalName: "合同盖章页.jpg",
              mimeType,
              sizeBytes: 2048,
              uploadedByUserId: "staff-1",
              storageStatus: "active",
              contentSha256: null
            })
          },
          projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
          contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) },
          contractArchiveFile: {
            findFirst: jest.fn().mockResolvedValue({
              id: "caf-1",
              contractVersionId: "version-1",
              fileId: "archive-scan-1",
              status: "confirmed",
              archiveProtocolVersion: 1
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "version-1",
              contractId: "contract-1"
            })
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              id: "contract-1",
              projectId: "project-1"
            })
          },
          settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
          paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
          pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
          userPosition: { findMany: jest.fn().mockResolvedValue([]) },
          projectMember: {
            findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
          },
          auditLog: { create: jest.fn() }
        };
        const prisma = {
          $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
            callback(legacyFileTransaction(tx))
          )
        } as unknown as PrismaService;
        return new FileService(
          prisma,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );
      };

      const ticket = await makeService("project_manager").createDownloadTicket("archive-scan-1", {
        actorUserId: "pm-1",
        downloadReason: "合同归档图片预览",
        accessMode: "preview"
      });
      expect(ticket.downloadUrl).toContain("accessMode=preview");

      const chairmanTicket = await makeService("chairman").createDownloadTicket("archive-scan-1", {
        actorUserId: "chairman-1",
        downloadReason: "董事长查阅合同归档",
        accessMode: "download"
      });
      expect(chairmanTicket.downloadUrl).toContain("archive-scan-1");

      await expect(
        makeService("super_admin").createDownloadTicket("archive-scan-1", {
          actorUserId: "admin-1",
          downloadReason: "管理员尝试下载",
          accessMode: "download"
        })
      ).rejects.toThrow("当前账号无权下载该资料");
    }
  );

  it.each(["image/jpeg", "image/png", "image/webp", "image/gif"])(
    "allows previewing active expense claim attachment %s images for project_manager and active approvers while denying nonparticipants",
    async (mimeType) => {
      const makeService = (actorKind: "project_manager" | "active_approver" | "stranger" | "removed") => {
        const tx = {
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          expenseAttachmentBinding: jest.fn().mockResolvedValue([
            {
              expenseClaimId: "claim-1",
              attachedByUserId: "handler-1",
              removedAt: actorKind === "removed" ? new Date("2026-12-08T01:00:00.000Z") : null
            }
          ]),
          expenseClaim: {
            findUnique: jest.fn().mockResolvedValue({
              projectId: "project-1",
              applicantUserId: "applicant-1",
              handledByUserId: "handler-1",
              approvalInstanceId: "approval-1"
            })
          },
          approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
          approvalInstance: {
            findUnique: jest.fn().mockResolvedValue({
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: [
                {
                  name: "工程主管审批",
                  protocolVersion: 1,
                  executionMode: "parallel",
                  mode: "any",
                  candidatePolicy: "current_role_scope",
                  roleKeys: ["engineering_director"],
                  roleScopesByRole: { engineering_director: "project" },
                  approvedRoleKeys: []
                }
              ]
            })
          },
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "expense-img-1",
              bucket: "private-local",
              objectKey: "uploads/expense-img-1.png",
              originalName: "发票照片.png",
              mimeType,
              sizeBytes: 4096,
              uploadedByUserId: "handler-1",
              storageStatus: "active",
              contentSha256: null
            })
          },
          userPosition: { findMany: jest.fn().mockResolvedValue([]) },
          projectMember: {
            findMany: jest.fn().mockResolvedValue(
              actorKind === "project_manager"
                ? [{ positionKey: "project_manager" }]
                : actorKind === "active_approver"
                  ? [{ positionKey: "engineering_director" }]
                  : []
            )
          },
          position: { findMany: jest.fn().mockResolvedValue([]) },
          auditLog: { create: jest.fn() }
        };
        const prisma = {
          $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
            callback(legacyFileTransaction(tx))
          )
        } as unknown as PrismaService;
        return new FileService(
          prisma,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );
      };

      const pmTicket = await makeService("project_manager").createDownloadTicket("expense-img-1", {
        actorUserId: "pm-1",
        downloadReason: "费用审批查看附件",
        accessMode: "preview"
      });
      expect(pmTicket.downloadUrl).toContain("accessMode=preview");

      const approverTicket = await makeService("active_approver").createDownloadTicket("expense-img-1", {
        actorUserId: "eng-dir-1",
        downloadReason: "费用审批查看附件",
        accessMode: "preview"
      });
      expect(approverTicket.downloadUrl).toContain("accessMode=preview");

      await expect(
        makeService("stranger").createDownloadTicket("expense-img-1", {
          actorUserId: "stranger-1",
          downloadReason: "越权预览",
          accessMode: "preview"
        })
      ).rejects.toThrow("当前账号无权下载该费用附件");

      await expect(
        makeService("removed").createDownloadTicket("expense-img-1", {
          actorUserId: "pm-1",
          downloadReason: "尝试预览已移除附件",
          accessMode: "preview"
        })
      ).rejects.toThrow("当前账号无权下载该费用附件");
    }
  );

  it("supports passwordless and reasonless inline image and Office preview across business files while recording structured audit and blocking unsafe/unsupported formats", async () => {
    const fileRecord = {
      id: "voucher-img-1",
      bucket: "private-local",
      objectKey: "uploads/voucher-img-1.jpg",
      originalName: "银行回单.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 2048,
      uploadedByUserId: "cashier-1",
      storageStatus: "active",
      contentSha256: null
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const converter = jest.fn();
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage as unknown as PrivateFileStorage,
      undefined,
      undefined,
      undefined,
      undefined,
      converter
    );
    jest.spyOn(
      service as unknown as { assertCanDownloadFileObject: () => Promise<undefined> },
      "assertCanDownloadFileObject"
    ).mockResolvedValue(undefined);

    const previewTicket = await service.createDownloadTicket("voucher-img-1", {
      actorUserId: "finance-1",
      accessMode: "preview"
    });
    expect(previewTicket.downloadUrl).toContain("accessMode=preview");
    expect(previewTicket.downloadUrl).toContain(
      `downloadReason=${encodeURIComponent("单据可见权限内在线预览")}`
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "finance-1",
        action: "file.preview.ticket",
        businessType: "file_object",
        businessId: "voucher-img-1",
        metadata: expect.objectContaining({
          downloadReason: "单据可见权限内在线预览",
          accessMode: "preview"
        })
      })
    );

    // Office MIME types (.doc, .docx, .xls, .xlsx) are now allowed on ticket creation without invoking conversion
    for (const mimeType of [
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ]) {
      tx.fileObject.findUnique.mockResolvedValueOnce({ ...fileRecord, mimeType });
      const officeTicket = await service.createDownloadTicket("voucher-img-1", {
        actorUserId: "finance-1",
        accessMode: "preview"
      });
      expect(officeTicket.downloadUrl).toContain("accessMode=preview");
    }
    expect(converter).not.toHaveBeenCalled();

    // Unsafe SVG and unsupported non-Office formats must remain blocked from inline preview
    for (const mimeType of [
      "image/svg+xml",
      "application/zip",
      "text/plain",
      "text/csv",
      "application/octet-stream"
    ]) {
      tx.fileObject.findUnique.mockResolvedValueOnce({ ...fileRecord, mimeType });
      await expect(
        service.createDownloadTicket("voucher-img-1", {
          actorUserId: "finance-1",
          accessMode: "preview"
        })
      ).rejects.toThrow(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
    }
  });

  it("prevents dot-delimiter collision, enforces atomic one-time jti via AuthRateLimit, blocks unsigned delivery=redirect, and triggers DLP on preview", async () => {
    const payload = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
    const fileRecord = {
      id: "file-sec-1",
      bucket: "private-local",
      objectKey: "uploads/file-sec-1.pdf",
      originalName: "合同附件.pdf",
      mimeType: "application/pdf",
      sizeBytes: payload.length,
      uploadedByUserId: "finance-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update(payload).digest("hex")
    };
    const seenJtis = new Set<string>();
    const authRateLimit = {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn(async ({ data }: { data: { key: string; hits: number; expiresAt: Date } }) => {
        if (seenJtis.has(data.key)) {
          throw { code: "P2002" };
        }
        seenJtis.add(data.key);
        return data;
      })
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(legacyFileTransaction(tx))),
      authRateLimit
    } as unknown as PrismaService;
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: payload.length,
        channelsNotified: []
      })
    };
    const cosAwareStorage = {
      ...storage,
      openReadStream: jest.fn(async () => Readable.from([payload])),
      createPresignedGetUrl: jest.fn(() => ({
        url: "https://cos.example/presigned",
        expiresAt: new Date(Date.now() + 120_000).toISOString()
      }))
    };
    storage.read.mockResolvedValue(payload);

    const service = new FileService(
      prisma,
      audit as unknown as AuditService,
      cosAwareStorage as unknown as PrivateFileStorage,
      undefined,
      undefined,
      undefined,
      downloadAnomalyMonitor as never
    );

    // 1. Dot-delimiter collision: downloadReason with dots cannot be split into delegatorUserId
    const dotTicket = await service.createDownloadTicket("file-sec-1", {
      actorUserId: "finance-1",
      downloadReason: "正常原因.preview.delegator-spoof",
      accessMode: "download"
    });
    const dotUrl = new URL(`http://local${dotTicket.downloadUrl}`);
    await expect(
      service.readPrivateFile("file-sec-1", {
        actorUserId: "finance-1",
        expiresAt: dotUrl.searchParams.get("expiresAt") ?? "",
        downloadReason: "正常原因",
        accessMode: "preview",
        delegatorUserId: "delegator-spoof",
        jti: dotUrl.searchParams.get("jti") ?? "",
        token: dotUrl.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");

    // 2. Unsigned delivery=redirect smuggling on a normal stream ticket MUST be rejected before COS redirect
    await expect(
      service.openPrivateFileDownload(
        "file-sec-1",
        {
          actorUserId: dotUrl.searchParams.get("actorUserId") ?? "",
          expiresAt: dotUrl.searchParams.get("expiresAt") ?? "",
          downloadReason: dotUrl.searchParams.get("downloadReason") ?? "",
          accessMode: "download",
          jti: dotUrl.searchParams.get("jti") ?? "",
          delivery: "redirect",
          token: dotUrl.searchParams.get("token") ?? ""
        },
        { allowPresignedRedirect: true }
      )
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(cosAwareStorage.createPresignedGetUrl).not.toHaveBeenCalled();

    // 3. Valid single-use consumption via AuthRateLimit + lazy cleanup + P2002 replay block
    const first = await service.readPrivateFile("file-sec-1", {
      actorUserId: dotUrl.searchParams.get("actorUserId") ?? "",
      expiresAt: dotUrl.searchParams.get("expiresAt") ?? "",
      downloadReason: dotUrl.searchParams.get("downloadReason") ?? "",
      accessMode: "download",
      jti: dotUrl.searchParams.get("jti") ?? "",
      token: dotUrl.searchParams.get("token") ?? ""
    });
    expect(first.buffer).toEqual(payload);
    expect(authRateLimit.deleteMany).toHaveBeenCalledWith({
      where: {
        key: { startsWith: "file-download-jti:" },
        expiresAt: { lt: expect.any(Date) }
      }
    });
    expect(authRateLimit.create).toHaveBeenCalledWith({
      data: {
        key: `file-download-jti:${dotUrl.searchParams.get("jti")}`,
        hits: 1,
        expiresAt: expect.any(Date)
      }
    });
    await expect(
      service.readPrivateFile("file-sec-1", {
        actorUserId: dotUrl.searchParams.get("actorUserId") ?? "",
        expiresAt: dotUrl.searchParams.get("expiresAt") ?? "",
        downloadReason: dotUrl.searchParams.get("downloadReason") ?? "",
        accessMode: "download",
        jti: dotUrl.searchParams.get("jti") ?? "",
        token: dotUrl.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接已使用或已失效，请重新申请下载");

    // 4. Preview mode MUST trigger DownloadAnomalyMonitorService in both readPrivateFile and openPrivateFileDownload
    const preview1 = await service.createDownloadTicket("file-sec-1", {
      actorUserId: "finance-1",
      downloadReason: "预览1",
      accessMode: "preview"
    });
    const p1Url = new URL(`http://local${preview1.downloadUrl}`);
    downloadAnomalyMonitor.recordDownloadAndInspect.mockClear();
    await service.readPrivateFile("file-sec-1", {
      actorUserId: "finance-1",
      expiresAt: p1Url.searchParams.get("expiresAt") ?? "",
      downloadReason: p1Url.searchParams.get("downloadReason") ?? "",
      accessMode: "preview",
      jti: p1Url.searchParams.get("jti") ?? "",
      token: p1Url.searchParams.get("token") ?? ""
    });
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "finance-1",
        fileCount: 1,
        totalBytes: payload.length,
        source: "file_download",
        targetLabel: "合同附件.pdf"
      })
    );

    const preview2 = await service.createDownloadTicket("file-sec-1", {
      actorUserId: "finance-1",
      downloadReason: "预览2",
      accessMode: "preview"
    });
    const p2Url = new URL(`http://local${preview2.downloadUrl}`);
    downloadAnomalyMonitor.recordDownloadAndInspect.mockClear();
    const opened = await service.openPrivateFileDownload("file-sec-1", {
      actorUserId: "finance-1",
      expiresAt: p2Url.searchParams.get("expiresAt") ?? "",
      downloadReason: p2Url.searchParams.get("downloadReason") ?? "",
      accessMode: "preview",
      jti: p2Url.searchParams.get("jti") ?? "",
      token: p2Url.searchParams.get("token") ?? ""
    });
    expect(opened.mode).toBe("stream");
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "finance-1",
        fileCount: 1,
        totalBytes: payload.length,
        source: "file_download",
        targetLabel: "合同附件.pdf"
      })
    );
    await expect(
      service.openPrivateFileDownload("file-sec-1", {
        actorUserId: "finance-1",
        expiresAt: p2Url.searchParams.get("expiresAt") ?? "",
        downloadReason: p2Url.searchParams.get("downloadReason") ?? "",
        accessMode: "preview",
        jti: p2Url.searchParams.get("jti") ?? "",
        token: p2Url.searchParams.get("token") ?? ""
      })
    ).rejects.toThrow("下载链接已使用或已失效，请重新申请下载");
  });

  describe("Office attachment transparent PDF preview conversion and caching", () => {
    function createOfficePreviewFixture(
      fileOverrides: Partial<{
        id: string;
        objectKey: string;
        originalName: string;
        mimeType: string;
        sizeBytes: number;
        contentSha256: string | null;
        storageStatus: string;
      }>,
      sourceBytes: Buffer,
      options: {
        converter?: jest.Mock;
        withPresigned?: boolean;
        memoryCache?: OfficePreviewMemoryCache;
      } = {}
    ) {
      const store = new Map<string, Buffer>();
      const objectKey = fileOverrides.objectKey ?? "uploads/office-sample.docx";
      store.set(objectKey, sourceBytes);

      const contentSha256: string | null =
        fileOverrides.contentSha256 !== undefined
          ? fileOverrides.contentSha256
          : createHash("sha256").update(sourceBytes).digest("hex");

      const fileRecord = {
        id: fileOverrides.id ?? "office-file-1",
        bucket: "private-local",
        objectKey,
        originalName: fileOverrides.originalName ?? "劳务分包合同.docx",
        mimeType:
          fileOverrides.mimeType ??
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: fileOverrides.sizeBytes ?? sourceBytes.length,
        uploadedByUserId: "contract-staff-1",
        storageStatus: fileOverrides.storageStatus ?? "active",
        purgeReceiptId: null as string | null,
        contentSha256
      };

      const tx = {
        $queryRaw: jest.fn(async (query: { strings?: readonly string[] } | string) => {
          const sqlText =
            typeof query === "string" ? query : (query?.strings ?? []).join(" ");
          if (sqlText.includes("contract_economic_review_file_reference_catalog")) {
            return [{ state: "legacy" }];
          }
          if (sqlText.includes("contract_economic_review_file_reference_migration")) {
            return [{ applied: false }];
          }
          if (sqlText.includes("contract_economic_review_legacy_cleanup_key")) {
            return [{ exact: true }];
          }
          return [{ id: fileRecord.id }];
        }),
        fileObject: {
          findUnique: jest.fn(async () => ({ ...fileRecord })),
          updateMany: jest.fn(async ({ data }: { data?: { storageStatus?: string } }) => {
            if (fileRecord.storageStatus !== "active") {
              return { count: 0 };
            }
            if (data?.storageStatus) {
              fileRecord.storageStatus = data.storageStatus;
            }
            return { count: 1 };
          })
        },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
        contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const prisma = {
        $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
        fileObject: {
          findUnique: jest.fn(async () => ({ ...fileRecord }))
        }
      };
      const localAudit = { record: jest.fn().mockResolvedValue(undefined) };
      const localStorage = {
        bucketName: jest.fn(() => "private-local"),
        read: jest.fn(async (key: string) => {
          const hit = store.get(key);
          if (!hit) {
            throw new Error("本地文件读取失败");
          }
          return hit;
        }),
        write: jest.fn(async (key: string, buf: Buffer) => {
          store.set(key, buf);
        }),
        delete: jest.fn(async (key: string) => {
          store.delete(key);
        }),
        openReadStream: jest.fn(async (key: string) => Readable.from([store.get(key) ?? Buffer.alloc(0)])),
        ...(options.withPresigned
          ? {
              createPresignedGetUrl: jest.fn(() => ({
                url: "https://bucket.cos.ap-chengdu.myqcloud.com/uploads/raw-office?q-signature=abc",
                expiresAt: "2099-01-01T00:02:00.000Z"
              }))
            }
          : {})
      };
      const converter =
        options.converter ??
        jest.fn(async (_buf: Buffer, ext: string) => Buffer.from(`%PDF-1.7-converted-${ext}`));
      const memoryCache = options.memoryCache ?? new OfficePreviewMemoryCache({ env: {} });

      const service = new FileService(
        prisma as unknown as PrismaService,
        localAudit as unknown as AuditService,
        localStorage as unknown as PrivateFileStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        converter,
        memoryCache
      );
      jest
        .spyOn(
          service as unknown as { assertCanDownloadFileObject: () => Promise<undefined> },
          "assertCanDownloadFileObject"
        )
        .mockResolvedValue(undefined);

      return { service, fileRecord, store, localStorage, localAudit, converter, memoryCache, tx };
    }

    async function issuePreviewReadInput(service: FileService, fileId: string, actorUserId = "contract-1") {
      const ticket = await service.createDownloadTicket(fileId, {
        actorUserId,
        downloadReason: "合同附件在线审阅",
        accessMode: "preview"
      });
      const url = new URL(`http://local${ticket.downloadUrl}`);
      return {
        ticket,
        readInput: {
          actorUserId: url.searchParams.get("actorUserId") ?? "",
          expiresAt: url.searchParams.get("expiresAt") ?? "",
          downloadReason: url.searchParams.get("downloadReason") ?? "",
          accessMode: "preview" as const,
          jti: url.searchParams.get("jti") ?? "",
          token: url.searchParams.get("token") ?? ""
        }
      };
    }

    it.each([
      {
        ext: "doc",
        originalName: "旧版分包合同.DOC",
        expectedPdfName: "旧版分包合同.pdf",
        mimeType: "application/msword"
      },
      {
        ext: "docx",
        originalName: "采购合同草稿.docx",
        expectedPdfName: "采购合同草稿.pdf",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      },
      {
        ext: "xls",
        originalName: "工程量清单.xls",
        expectedPdfName: "工程量清单.pdf",
        mimeType: "application/vnd.ms-excel"
      },
      {
        ext: "xlsx",
        originalName: "报价明细.v2.xlsx",
        expectedPdfName: "报价明细.v2.pdf",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }
    ])(
      "converts .$ext on preview via openPrivateFileDownload and readPrivateFile, caches PDF in memory with zero COS preview-cache I/O, and serves subsequent hits without re-converting",
      async ({ ext, originalName, expectedPdfName, mimeType }) => {
        const sourceBytes = Buffer.from(`fake-${ext}-source-bytes`);
        const { service, fileRecord, store, localStorage, localAudit, converter, memoryCache } =
          createOfficePreviewFixture(
            { id: `office-${ext}`, objectKey: `uploads/office.${ext}`, originalName, mimeType },
            sourceBytes
          );

        const expectedCacheKey = buildOfficePreviewCacheKey(fileRecord);
        expect(expectedCacheKey).toBe(
          `preview-cache/v1/${fileRecord.id}/${fileRecord.contentSha256}.pdf`
        );
        expect(replaceExtWithPdf(originalName)).toBe(expectedPdfName);

        // 1. Ticket creation stays fast and never triggers conversion
        const first = await issuePreviewReadInput(service, fileRecord.id);
        expect(converter).not.toHaveBeenCalled();

        // 2. First preview converts, caches PDF in memory only (0 preview-cache reads/writes to storage), returns buffer with application/pdf + .pdf filename, and logs file.preview
        const opened = await service.openPrivateFileDownload(fileRecord.id, first.readInput);
        const expectedPdf = Buffer.from(`%PDF-1.7-converted-${ext}`);
        expect(opened).toEqual({
          mode: "buffer",
          file: expect.objectContaining({
            id: fileRecord.id,
            mimeType: "application/pdf",
            originalName: expectedPdfName,
            sizeBytes: expectedPdf.length
          }),
          buffer: expectedPdf,
          accessMode: "preview"
        });
        expect(converter).toHaveBeenCalledTimes(1);
        expect(converter).toHaveBeenCalledWith(sourceBytes, ext);
        expect(localStorage.read).toHaveBeenCalledTimes(1);
        expect(localStorage.read).toHaveBeenCalledWith(fileRecord.objectKey);
        expect(localStorage.write).not.toHaveBeenCalled();
        expect(store.has(expectedCacheKey)).toBe(false);
        expect(memoryCache.get(expectedCacheKey)).toEqual(expectedPdf);
        expect(service.getOfficePreviewCacheStats()).toEqual(
          expect.objectContaining({
            entryCount: 1,
            totalBytes: expectedPdf.byteLength
          })
        );
        expect(localAudit.record).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            actorUserId: "contract-1",
            action: "file.preview",
            businessType: "file_object",
            businessId: fileRecord.id,
            metadata: expect.objectContaining({
              originalName,
              accessMode: "preview"
            })
          })
        );

        // 3. Second preview (via readPrivateFile) hits in-memory LRU cache with ZERO storage I/O and ZERO converter calls
        localStorage.read.mockClear();
        localStorage.write.mockClear();
        const second = await issuePreviewReadInput(service, fileRecord.id);
        const readResult = await service.readPrivateFile(fileRecord.id, second.readInput);
        expect(readResult).toEqual({
          file: expect.objectContaining({
            id: fileRecord.id,
            mimeType: "application/pdf",
            originalName: expectedPdfName,
            sizeBytes: expectedPdf.length
          }),
          buffer: expectedPdf,
          accessMode: "preview"
        });
        expect(converter).toHaveBeenCalledTimes(1);
        expect(localStorage.read).not.toHaveBeenCalled();
        expect(localStorage.write).not.toHaveBeenCalled();
      }
    );

    it("falls back to file.sizeBytes in cache key when historical file has null contentSha256 and never writes preview-cache to storage", async () => {
      const sourceBytes = Buffer.from("legacy-doc-without-sha");
      const { service, fileRecord, localStorage, converter, memoryCache } =
        createOfficePreviewFixture(
          {
            id: "legacy-doc-1",
            objectKey: "uploads/legacy.doc",
            originalName: "历史旧合同.doc",
            mimeType: "application/msword",
            contentSha256: null
          },
          sourceBytes
        );

      const { readInput } = await issuePreviewReadInput(service, fileRecord.id);
      const result = await service.openPrivateFileDownload(fileRecord.id, readInput);

      const expectedPdf = Buffer.from("%PDF-1.7-converted-doc");
      expect(result.mode).toBe("buffer");
      if (result.mode === "buffer") {
        expect(result.buffer).toEqual(expectedPdf);
        expect(result.file.mimeType).toBe("application/pdf");
        expect(result.file.originalName).toBe("历史旧合同.pdf");
      }
      expect(converter).toHaveBeenCalledTimes(1);
      expect(localStorage.read).toHaveBeenCalledTimes(1);
      expect(localStorage.read).toHaveBeenCalledWith("uploads/legacy.doc");
      expect(localStorage.write).not.toHaveBeenCalled();
      expect(memoryCache.get(`preview-cache/v1/legacy-doc-1/${sourceBytes.length}.pdf`)).toEqual(
        expectedPdf
      );
    });

    it("deduplicates concurrent Office preview conversions via in-memory single-flight map with zero preview-cache storage I/O", async () => {
      const sourceBytes = Buffer.from("concurrent-docx-source");
      let resolveConversion!: (buf: Buffer) => void;
      const conversionGate = new Promise<Buffer>((resolve) => {
        resolveConversion = resolve;
      });
      const converter = jest.fn(async () => conversionGate);
      const { service, fileRecord, localStorage } = createOfficePreviewFixture(
        { id: "office-concurrent-1" },
        sourceBytes,
        { converter }
      );

      const [req1, req2, req3] = await Promise.all([
        issuePreviewReadInput(service, fileRecord.id, "user-1"),
        issuePreviewReadInput(service, fileRecord.id, "user-2"),
        issuePreviewReadInput(service, fileRecord.id, "user-3")
      ]);

      const p1 = service.openPrivateFileDownload(fileRecord.id, req1.readInput);
      const p2 = service.openPrivateFileDownload(fileRecord.id, req2.readInput);
      const p3 = service.readPrivateFile(fileRecord.id, req3.readInput);

      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(converter).toHaveBeenCalledTimes(1);

      const expectedPdf = Buffer.from("%PDF-1.7-single-flight");
      resolveConversion(expectedPdf);

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1.mode).toBe("buffer");
      expect(r2.mode).toBe("buffer");
      if (r1.mode === "buffer" && r2.mode === "buffer") {
        expect(r1.buffer).toEqual(expectedPdf);
        expect(r2.buffer).toEqual(expectedPdf);
      }
      expect(r3.buffer).toEqual(expectedPdf);
      expect(converter).toHaveBeenCalledTimes(1);
      expect(localStorage.read).toHaveBeenCalledTimes(1);
      expect(localStorage.read).toHaveBeenCalledWith(fileRecord.objectKey);
      expect(localStorage.write).not.toHaveBeenCalled();
    });

    it("evicts memory preview cache immediately on discard, non-active status, in-flight invalidation, and exact object cleanup", async () => {
      const sourceBytes = Buffer.from("discardable-office-source");
      const { service, fileRecord, converter, memoryCache } = createOfficePreviewFixture(
        {
          id: "office-discard-1",
          objectKey: "uploads/generated-discardable.docx",
          originalName: "待作废附件.docx"
        },
        sourceBytes
      );
      const cacheKey = buildOfficePreviewCacheKey(fileRecord);

      // 1. Prime cache via preview
      const first = await issuePreviewReadInput(service, fileRecord.id);
      await service.openPrivateFileDownload(fileRecord.id, first.readInput);
      expect(memoryCache.get(cacheKey)).not.toBeNull();
      expect(service.getOfficePreviewCacheStats().entryCount).toBe(1);

      // 2. Discard unlinked generated file -> evicts memory cache immediately & blocks subsequent preview
      jest
        .spyOn(
          service as unknown as { isFileReferenced: () => Promise<boolean> },
          "isFileReferenced"
        )
        .mockResolvedValue(false);
      await service.discardUnlinkedGeneratedFile(fileRecord.id, fileRecord.uploadedByUserId);
      expect(fileRecord.storageStatus).toBe("discarded");
      expect(memoryCache.get(cacheKey)).toBeNull();
      expect(service.getOfficePreviewCacheStats()).toEqual(
        expect.objectContaining({ entryCount: 0, totalBytes: 0 })
      );

      // Even if a stale cache entry were somehow present when storageStatus !== active, preview rejects & evicts
      memoryCache.set(fileRecord.id, cacheKey, Buffer.from("%PDF-1.7-stale"), fileRecord.objectKey);
      expect(memoryCache.stats().entryCount).toBe(1);
      const afterDiscard = await issuePreviewReadInput(service, fileRecord.id);
      await expect(
        service.openPrivateFileDownload(fileRecord.id, afterDiscard.readInput)
      ).rejects.toThrow("资料文件当前不可用，请联系管理员核对文件状态");
      expect(memoryCache.get(cacheKey)).toBeNull();
      expect(memoryCache.stats()).toEqual(expect.objectContaining({ entryCount: 0, totalBytes: 0 }));

      // 3. Eviction during an in-flight conversion prevents stale PDF from being written into cache
      let releaseSlowConvert!: (buf: Buffer) => void;
      const slowConverter = jest.fn(
        () =>
          new Promise<Buffer>((resolve) => {
            releaseSlowConvert = resolve;
          })
      );
      const raceFixture = createOfficePreviewFixture(
        {
          id: "office-race-1",
          objectKey: "uploads/race-office.docx",
          originalName: "并发作废.docx"
        },
        Buffer.from("race-source"),
        { converter: slowConverter }
      );
      const raceReq = await issuePreviewReadInput(raceFixture.service, raceFixture.fileRecord.id);
      const inFlightPreview = raceFixture.service.openPrivateFileDownload(
        raceFixture.fileRecord.id,
        raceReq.readInput
      );
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(slowConverter).toHaveBeenCalledTimes(1);

      raceFixture.service.evictOfficePreviewCache(raceFixture.fileRecord.id);
      releaseSlowConvert(Buffer.from("%PDF-1.7-race-result"));
      await inFlightPreview;
      expect(
        raceFixture.memoryCache.get(buildOfficePreviewCacheKey(raceFixture.fileRecord))
      ).toBeNull();
      expect(raceFixture.memoryCache.stats().entryCount).toBe(0);

      // 4. FileCleanupSeamService.deleteExactObjects evicts shared cache entries bound to deleted objectKey
      const sharedCache = new OfficePreviewMemoryCache({ env: {} });
      const cleanupFixture = createOfficePreviewFixture(
        {
          id: "office-cleanup-1",
          objectKey: "uploads/11111111-1111-4111-8111-111111111111-purge.docx"
        },
        Buffer.from("cleanup-source"),
        { memoryCache: sharedCache }
      );
      const cleanupReq = await issuePreviewReadInput(
        cleanupFixture.service,
        cleanupFixture.fileRecord.id
      );
      await cleanupFixture.service.openPrivateFileDownload(
        cleanupFixture.fileRecord.id,
        cleanupReq.readInput
      );
      expect(sharedCache.stats().entryCount).toBe(1);

      const seam = new FileCleanupSeamService({} as PrismaService, sharedCache);
      const versionedStorage = new InMemoryVersionedObjectStorage();
      versionedStorage.seed(cleanupFixture.fileRecord.objectKey, [
        { versionId: "v1", isLatest: true, sizeBytes: 14 }
      ]);
      await seam.deleteExactObjects([cleanupFixture.fileRecord.objectKey], versionedStorage);
      expect(sharedCache.stats()).toEqual(expect.objectContaining({ entryCount: 0, totalBytes: 0 }));
      expect(converter).toHaveBeenCalledTimes(1);
    });

    it("never redirects Office accessMode=preview to raw COS presigned URLs while keeping download presigned", async () => {
      const sourceBytes = Buffer.from("cos-office-source");
      const { service, fileRecord, localStorage, converter } = createOfficePreviewFixture(
        {
          id: "cos-office-1",
          originalName: "外部合同.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        },
        sourceBytes,
        { withPresigned: true }
      );

      // 1. createPresignedDownload with accessMode="preview" must NOT return presigned_cos
      const previewPresigned = await service.createPresignedDownload(fileRecord.id, {
        actorUserId: "contract-1",
        accessMode: "preview"
      });
      expect(previewPresigned.delivery).toBe("stream");
      expect(localStorage.createPresignedGetUrl).not.toHaveBeenCalled();

      // 2. openPrivateFileDownload with accessMode="preview" and allowPresignedRedirect=true must serve converted PDF buffer
      const { readInput } = await issuePreviewReadInput(service, fileRecord.id);
      const opened = await service.openPrivateFileDownload(fileRecord.id, readInput, {
        allowPresignedRedirect: true
      });
      expect(opened.mode).toBe("buffer");
      if (opened.mode === "buffer") {
        expect(opened.file.mimeType).toBe("application/pdf");
        expect(opened.file.originalName).toBe("外部合同.pdf");
      }
      expect(localStorage.createPresignedGetUrl).not.toHaveBeenCalled();
      expect(converter).toHaveBeenCalledTimes(1);

      // 3. Regular download (accessMode="download") still uses COS presigned URL normally
      const downloadPresigned = await service.createPresignedDownload(fileRecord.id, {
        actorUserId: "contract-1",
        accessMode: "download"
      });
      expect(downloadPresigned.delivery).toBe("presigned_cos");
      expect(localStorage.createPresignedGetUrl).toHaveBeenCalledTimes(1);
    });

    it("rejects oversized Office previews before reading storage and maps validation vs converter failures cleanly", async () => {
      const oversizedFixture = createOfficePreviewFixture(
        {
          id: "office-too-big",
          sizeBytes: OFFICE_PREVIEW_MAX_BYTES + 1
        },
        Buffer.from("small-placeholder")
      );
      const oversizedReq = await issuePreviewReadInput(oversizedFixture.service, "office-too-big");
      await expect(
        oversizedFixture.service.openPrivateFileDownload("office-too-big", oversizedReq.readInput)
      ).rejects.toThrow(BadRequestException);
      expect(oversizedFixture.localStorage.read).not.toHaveBeenCalled();

      // OLE2 / OOXML validation failure -> BadRequestException (HTTP 400)
      const invalidFixture = createOfficePreviewFixture(
        { id: "office-bad-ole2", mimeType: "application/msword", originalName: "伪造.doc" },
        Buffer.from("not-ole2"),
        {
          converter: jest
            .fn()
            .mockRejectedValueOnce(new OfficeAttachmentValidationError("附件文件内容与扩展名不匹配"))
            .mockRejectedValueOnce(new OoxmlSecurityError("EXTERNAL_RELATIONSHIP", "存在外部引用"))
        }
      );
      const bad1 = await issuePreviewReadInput(invalidFixture.service, "office-bad-ole2");
      await expect(
        invalidFixture.service.openPrivateFileDownload("office-bad-ole2", bad1.readInput)
      ).rejects.toBeInstanceOf(BadRequestException);

      const bad2 = await issuePreviewReadInput(invalidFixture.service, "office-bad-ole2");
      await expect(
        invalidFixture.service.openPrivateFileDownload("office-bad-ole2", bad2.readInput)
      ).rejects.toBeInstanceOf(BadRequestException);

      // LibreOffice runtime failure -> ServiceUnavailableException (HTTP 503) with plain Chinese message
      const failFixture = createOfficePreviewFixture(
        { id: "office-lo-down" },
        Buffer.from("valid-source"),
        {
          converter: jest.fn().mockRejectedValue(new Error("spawn soffice ENOENT"))
        }
      );
      const failReq = await issuePreviewReadInput(failFixture.service, "office-lo-down");
      await expect(
        failFixture.service.openPrivateFileDownload("office-lo-down", failReq.readInput)
      ).rejects.toThrow(new ServiceUnavailableException("附件在线预览转换失败，请稍后重试或下载原文件查看"));
    });
  });

  describe("Wave D: unified approval form PDF ACL", () => {
    it("checks representedUserId and participant BEFORE company_transfer guard, and widens project approval form readers without employee/super_admin", async () => {
      const makeTx = (opts: {
        businessType: string;
        representedMatch?: boolean;
        globalRoles?: string[];
        projectRoles?: string[];
      }) => ({
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-1",
            businessType: opts.businessType,
            businessId: "biz-1",
            status: "approved",
            applicantUserId: "someone-else",
            frozenNodes: []
          })
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(opts.representedMatch ? { id: "log-rep" } : null),
          findMany: jest.fn().mockResolvedValue([])
        },
        companyTransfer: {
          findUnique: jest.fn().mockResolvedValue({ applicantUserId: "someone-else", approvedByUserId: null }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ status: "approved", sourceProjectId: "p-1", destinationProjectId: "p-2" })
        },
        paymentRequest: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", projectId: "p-1" }) },
        settlement: { findUnique: jest.fn().mockResolvedValue({ id: "biz-1", projectId: "p-1", preparedByUserId: "someone-else" }) },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "biz-1",
            status: "approved",
            linkedProcurementKind: null,
            projectId: "p-1",
            applicantUserId: "someone-else",
            handledByUserId: "someone-else",
            approvalInstanceId: "inst-1"
          })
        },
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(
              (where.projectId === null ? opts.globalRoles ?? [] : opts.projectRoles ?? []).map((key) => ({ positionId: `pos-${key}` }))
            )
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "pos-project_manager", key: "project_manager" },
            { id: "pos-comprehensive_staff", key: "comprehensive_staff" },
            { id: "pos-material_director", key: "material_director" },
            { id: "pos-material_staff", key: "material_staff" },
            { id: "pos-budget_staff", key: "budget_staff" },
            { id: "pos-employee", key: "employee" },
            { id: "pos-super_admin", key: "super_admin" }
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([])
      });

      const makeSvc = (tx: object) =>
        new FileService(
          { $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx))) } as unknown as PrismaService,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );

      // Represented principal allowed on company_transfer before company_transfer role guard
      await expect(
        makeSvc(makeTx({ businessType: "company_transfer", representedMatch: true })).assertCanDownloadApprovalFormByBusiness("company_transfer", "biz-1", "principal-1")
      ).resolves.toBeUndefined();

      // Sensitive 10 roles allowed on payment_request & settlement approval form PDFs
      for (const role of ["project_manager", "comprehensive_staff"]) {
        await expect(
          makeSvc(makeTx({ businessType: "payment_request", projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("payment_request", "biz-1", `u-${role}`)
        ).resolves.toBeUndefined();
        await expect(
          makeSvc(makeTx({ businessType: "settlement", projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("settlement", "biz-1", `u-${role}`)
        ).resolves.toBeUndefined();
      }

      // Non-10 roles MUST be denied on payment_request & settlement approval form PDFs (no fallback bypass)
      for (const role of ["material_director", "budget_staff", "employee", "super_admin"]) {
        await expect(
          makeSvc(makeTx({ businessType: "payment_request", globalRoles: [role], projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("payment_request", "biz-1", `u-${role}`)
        ).rejects.toThrow("当前账号无权下载该付款审批单");
        await expect(
          makeSvc(makeTx({ businessType: "settlement", globalRoles: [role], projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("settlement", "biz-1", `u-${role}`)
        ).rejects.toThrow("当前账号无权下载该结算审批单");
      }

      // comprehensive_staff, material_director & material_staff allowed on expense_claim approval form PDF
      for (const role of ["comprehensive_staff", "material_director", "material_staff"]) {
        await expect(
          makeSvc(makeTx({ businessType: "expense_claim", projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("expense_claim", "biz-1", `u-${role}`)
        ).resolves.toBeUndefined();
      }

      // Unauthorized roles MUST be denied on expense_claim approval form PDF (no fallback bypass)
      for (const role of ["budget_staff", "employee", "super_admin"]) {
        await expect(
          makeSvc(makeTx({ businessType: "expense_claim", globalRoles: [role], projectRoles: [role] })).assertCanDownloadApprovalFormByBusiness("expense_claim", "biz-1", `u-${role}`)
        ).rejects.toThrow("当前账号无权下载该报销审批单");
      }

      // material_staff & comprehensive_staff MUST remain denied on expenseClaimPaymentExecution vouchers
      for (const role of ["material_staff", "comprehensive_staff"]) {
        const voucherTx = {
          ...makeTx({ businessType: "expense_claim", projectRoles: [role] }),
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "voucher-1",
              uploadedByUserId: "cashier-1",
              storageStatus: "active",
              mimeType: "application/pdf"
            })
          },
          expenseClaimPaymentExecution: {
            findFirst: jest.fn().mockResolvedValue({
              id: "exec-1",
              expenseClaimId: "biz-1",
              recordedByUserId: "cashier-1",
              voucherFileId: "voucher-1"
            })
          },
          position: {
            findMany: jest.fn().mockResolvedValue([
              { id: "pos-material_staff", key: "material_staff" },
              { id: "pos-comprehensive_staff", key: "comprehensive_staff" }
            ])
          },
          approvalInstance: {
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null)
          },
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) }
        };
        await expect(
          makeSvc(voucherTx).assertCanDownloadFile(legacyFileTransaction(voucherTx) as never, "voucher-1", `u-${role}`)
        ).rejects.toThrow("无权下载");
      }

      // Missing expense_claim record MUST fail closed without falling back
      const missingClaimTx = makeTx({ businessType: "expense_claim", projectRoles: ["comprehensive_staff"] });
      missingClaimTx.expenseClaim.findUnique = jest.fn().mockResolvedValue(null);
      await expect(
        makeSvc(missingClaimTx).assertCanDownloadApprovalFormByBusiness("expense_claim", "biz-missing", "u-comprehensive_staff")
      ).rejects.toThrow("当前账号无权下载该报销审批单");
    });

    it("restricts draft expense claim attachments strictly to handledByUserId (blocking proxy applicant, finance, chairman, and former approvers) and allows GeneralProcurementCloseAttachment downloads for authorized readers", async () => {
      const makeDraftAttachmentTx = (options: {
        claimStatus: string;
        actorGlobalRoles?: string[];
        participated?: boolean;
      }) => {
        const tx: Record<string, unknown> = {
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "draft-att-file-1",
              uploadedByUserId: "comp-handler",
              storageStatus: "active",
              mimeType: "image/jpeg"
            })
          },
          expenseClaimAttachment: {
            findFirst: jest.fn().mockResolvedValue({
              id: "att-1",
              expenseClaimId: "claim-proxy-1",
              attachedByUserId: "comp-handler",
              fileId: "draft-att-file-1"
            })
          },
          expenseClaim: {
            findUnique: jest.fn().mockResolvedValue({
              id: "claim-proxy-1",
              status: options.claimStatus,
              linkedProcurementKind: null,
              projectId: "proj-1",
              applicantUserId: "emp-applicant",
              handledByUserId: "comp-handler",
              approvalInstanceId: "inst-1"
            })
          },
          approvalActionLog: {
            findFirst: jest.fn().mockResolvedValue(options.participated ? { id: "act-1" } : null)
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue(
              (options.actorGlobalRoles ?? []).map((key) => ({ positionId: `pos-${key}` }))
            )
          },
          position: {
            findMany: jest.fn().mockResolvedValue(
              (options.actorGlobalRoles ?? []).map((key) => ({ id: `pos-${key}`, key }))
            )
          },
          projectMember: { findMany: jest.fn().mockResolvedValue([]) },
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          expenseAttachmentBinding: () => [{ expenseClaimId: "claim-proxy-1", attachedByUserId: "comp-handler", removedAt: null }],
          $queryRaw: jest.fn().mockResolvedValue([])
        };
        const svc = new FileService(
          { $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx))) } as unknown as PrismaService,
          audit as never,
          storage as never
        );
        return { svc, tx: legacyFileTransaction(tx) };
      };

      // Draft proxy claim: ONLY handledByUserId ("comp-handler") can download
      const handlerHarness = makeDraftAttachmentTx({ claimStatus: "draft" });
      await expect(
        handlerHarness.svc.assertCanDownloadFile(handlerHarness.tx as never, "draft-att-file-1", "comp-handler")
      ).resolves.toBeDefined();

      // Draft proxy claim: actual applicant ("emp-applicant") denied before submit
      const applicantDraftHarness = makeDraftAttachmentTx({ claimStatus: "draft" });
      await expect(
        applicantDraftHarness.svc.assertCanDownloadFile(applicantDraftHarness.tx as never, "draft-att-file-1", "emp-applicant")
      ).rejects.toThrow("当前账号无权下载该费用附件");

      // Draft claim: finance_director & former approver denied
      const financeDraftHarness = makeDraftAttachmentTx({
        claimStatus: "draft",
        actorGlobalRoles: ["finance_director"],
        participated: true
      });
      await expect(
        financeDraftHarness.svc.assertCanDownloadFile(financeDraftHarness.tx as never, "draft-att-file-1", "fin-dir")
      ).rejects.toThrow("当前账号无权下载该费用附件");

      // Submitted claim: actual applicant CAN download
      const applicantSubmittedHarness = makeDraftAttachmentTx({ claimStatus: "approval_pending" });
      await expect(
        applicantSubmittedHarness.svc.assertCanDownloadFile(applicantSubmittedHarness.tx as never, "draft-att-file-1", "emp-applicant")
      ).resolves.toBeDefined();

      // GeneralProcurementCloseAttachment download: authorized V2 reader allowed, outsider denied
      const makeCloseAttTx = (globalRoles: string[]) => {
        const tx: Record<string, unknown> = {
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "gp-close-file-1",
              uploadedByUserId: "comp-dir",
              storageStatus: "active",
              mimeType: "image/jpeg"
            })
          },
          generalProcurementCloseAttachment: {
            findFirst: jest.fn().mockResolvedValue({
              procurementId: "gp-v2-closed",
              uploadedByUserId: "comp-dir"
            })
          },
          generalProcurement: {
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue({
              id: "gp-v2-closed",
              projectId: null,
              applicantUserId: "gp-applicant",
              requestProtocolVersion: 2,
              status: "closed"
            })
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({ id: "reader-1", name: "读者", isActive: true })
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue(globalRoles.map((key) => ({ positionId: `pos-${key}` })))
          },
          position: {
            findMany: jest.fn().mockResolvedValue(globalRoles.map((key) => ({ id: `pos-${key}`, key })))
          },
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          $queryRaw: jest.fn().mockResolvedValue([])
        };
        const svc = new FileService(
          { $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx))) } as unknown as PrismaService,
          audit as never,
          storage as never
        );
        return { svc, tx: legacyFileTransaction(tx) };
      };

      const financeClose = makeCloseAttTx(["finance_director"]);
      await expect(
        financeClose.svc.assertCanDownloadFile(financeClose.tx as never, "gp-close-file-1", "reader-1")
      ).resolves.toBeDefined();

      const outsiderClose = makeCloseAttTx(["employee"]);
      await expect(
        outsiderClose.svc.assertCanDownloadFile(outsiderClose.tx as never, "gp-close-file-1", "reader-1")
      ).rejects.toThrow("当前账号无权下载该采购完成附件");
    });

    it.each([
      {
        label: "projectCashReturnRegistration",
        delegateKey: "projectCashReturnRegistration",
        method: "findUnique",
        record: { id: "cash-ret-1" },
        expectedMessage: "当前账号无权读取项目现金回流凭证"
      },
      {
        label: "offlinePaidBackfillRecord",
        delegateKey: "offlinePaidBackfillRecord",
        method: "findFirst",
        record: { id: "offline-1" },
        expectedMessage: "当前账号无权读取线下已付补录凭证"
      },
      {
        label: "registeredFundAdvanceReceipt",
        delegateKey: "registeredFundAdvanceReceipt",
        method: "findUnique",
        record: { id: "adv-1" },
        expectedMessage: "当前账号无权读取垫资/借款凭证"
      },
      {
        label: "nonOperatingIncomeRegistration",
        delegateKey: "nonOperatingIncomeRegistration",
        method: "findUnique",
        record: { id: "noi-1" },
        expectedMessage: "当前账号无权读取营业外收入凭证"
      },
      {
        label: "contractLegacyDebtOffset",
        delegateKey: "contractLegacyDebtOffset",
        method: "findUnique",
        record: { id: "ldo-1" },
        expectedMessage: "当前账号无权读取老项目旧欠抵扣核销佐证文件"
      },
      {
        label: "companyPoolReceipt",
        delegateKey: "companyPoolReceipt",
        method: "findUnique",
        record: { id: "pool-1" },
        expectedMessage: "当前账号无权读取统筹资金入账凭证"
      },
      {
        label: "principalRepaymentBackfillRecord",
        delegateKey: "principalRepaymentBackfillRecord",
        method: "findUnique",
        record: { id: "prb-1" },
        expectedMessage: "当前账号无权读取已归还本金补录凭证"
      },
      {
        label: "bankFeeRegistration",
        delegateKey: "bankFeeRegistration",
        method: "findUnique",
        record: { id: "fee-1" },
        expectedMessage: "当前账号无权读取银行手续费凭证"
      },
      {
        label: "outboundLoanDisbursement",
        delegateKey: "outboundLoanDisbursement",
        method: "findUnique",
        record: { id: "disb-1", outboundLoan: { createdByUserId: "other-creator" } },
        expectedMessage: "当前账号无权读取对外出借放款回单"
      },
      {
        label: "outboundLoanRepayment",
        delegateKey: "outboundLoanRepayment",
        method: "findUnique",
        record: { id: "repay-1", status: "confirmed", createdByUserId: "other-creator" },
        expectedMessage: "当前账号无权读取对外出借收回本金凭证"
      },
      {
        label: "paymentExecutionOutboundLoanOffset",
        delegateKey: "paymentExecutionOutboundLoanOffset",
        method: "findUnique",
        record: { id: "offset-1", paymentRequestId: "pay-1", projectId: "proj-1" },
        expectedMessage: "当前账号无权读取合同实付跨名抵扣确认单"
      },
      {
        label: "loanBilateralOffsetRecord",
        delegateKey: "loanBilateralOffsetRecord",
        method: "findUnique",
        record: { id: "bilateral-1", status: "confirmed", createdByUserId: "other-creator" },
        expectedMessage: "当前账号无权读取双向显式互抵确认单"
      }
    ])(
      "returns ForbiddenException and logs file.access.denied (never 500) when employee/project-only actor accesses $label",
      async ({ delegateKey, method, record, expectedMessage }) => {
        audit.record.mockClear();
        const tx: Record<string, unknown> = {
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: `file-${delegateKey}`,
              bucket: "private-local",
              objectKey: `uploads/${delegateKey}.pdf`,
              originalName: `${delegateKey}.pdf`,
              mimeType: "application/pdf",
              sizeBytes: 128,
              uploadedByUserId: "finance-uploader",
              storageStatus: "active",
              contentSha256: "a".repeat(64)
            })
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false })
          },
          // No global UserPosition (projectId: null) — triggers COMPANY_ROLE_RESOLUTION_ERROR in CompanyRoleResolverService
          userPosition: {
            findMany: jest.fn().mockResolvedValue([])
          },
          projectMember: {
            findMany: jest.fn().mockResolvedValue([{ positionKey: "employee" }])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([])
          },
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          $queryRaw: jest.fn().mockResolvedValue([]),
          [delegateKey]: {
            [method]: jest.fn().mockResolvedValue(record)
          }
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx)))
        } as unknown as PrismaService;
        const svc = new FileService(
          prisma,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );

        const promise = svc.createDownloadTicket(`file-${delegateKey}`, {
          actorUserId: "employee-user-1",
          downloadReason: "越权读取核验"
        });
        await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
        await expect(promise).rejects.toThrow(expectedMessage);
        expect(audit.record).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            actorUserId: "employee-user-1",
            action: "file.access.denied",
            businessType: "file_object",
            businessId: `file-${delegateKey}`
          })
        );
      }
    );

    it("preserves project_manager fallback on PaymentExecutionOutboundLoanOffset when actor has no global UserPosition row and blocks inactive users", async () => {
      const makeOffsetTx = (options: { isActive: boolean; projectRoleKey?: string }) => {
        const tx: Record<string, unknown> = {
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "offset-file-1",
              bucket: "private-local",
              objectKey: "uploads/offset-file-1.pdf",
              originalName: "跨名抵扣确认单.pdf",
              mimeType: "application/pdf",
              sizeBytes: 256,
              uploadedByUserId: "finance-uploader",
              storageStatus: "active",
              contentSha256: "b".repeat(64)
            })
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({
              isActive: options.isActive,
              mustChangePassword: false
            })
          },
          userPosition: {
            findMany: jest.fn().mockImplementation(async (args?: { where?: { projectId?: string | null } }) => {
              if (args?.where?.projectId === null) {
                return [];
              }
              return options.projectRoleKey ? [{ positionId: `pos-${options.projectRoleKey}` }] : [];
            })
          },
          projectMember: {
            findMany: jest.fn().mockResolvedValue(
              options.projectRoleKey ? [{ positionKey: options.projectRoleKey }] : []
            )
          },
          position: {
            findMany: jest.fn().mockResolvedValue(
              options.projectRoleKey
                ? [{ id: `pos-${options.projectRoleKey}`, key: options.projectRoleKey }]
                : []
            )
          },
          paymentExecutionOutboundLoanOffset: {
            findUnique: jest.fn().mockResolvedValue({
              id: "offset-1",
              paymentRequestId: "pay-1",
              projectId: "proj-1"
            })
          },
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          $queryRaw: jest.fn().mockResolvedValue([])
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx)))
        } as unknown as PrismaService;
        const svc = new FileService(
          prisma,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );
        return { svc, tx: legacyFileTransaction(tx) };
      };

      const activePm = makeOffsetTx({ isActive: true, projectRoleKey: "project_manager" });
      await expect(
        activePm.svc.assertCanDownloadFile(activePm.tx as never, "offset-file-1", "pm-user-1")
      ).resolves.toMatchObject({ id: "offset-file-1" });

      const inactivePm = makeOffsetTx({ isActive: false, projectRoleKey: "project_manager" });
      await expect(
        inactivePm.svc.assertCanDownloadFile(inactivePm.tx as never, "offset-file-1", "pm-user-1")
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it.each([
      {
        label: "spot refund voucher",
        kind: "refund" as const,
        archiveRole: "refund_voucher",
        wrongRole: "payment_invoice"
      },
      {
        label: "spot payment invoice (active)",
        kind: "invoice" as const,
        archiveRole: "payment_invoice",
        wrongRole: "refund_voucher"
      },
      {
        label: "spot payment invoice (invalidated)",
        kind: "invoice" as const,
        archiveRole: "invalidated_payment_invoice",
        wrongRole: "refund_voucher"
      }
    ])(
      "allows same-payment SpotProcurementPaymentArchiveFile snapshot for $label and blocks cross-payment or mismatched-role archive conflicts with 409",
      async ({ kind, archiveRole, wrongRole }) => {
        const makeSpotArchiveTx = (options: {
          archivePaymentId: string;
          fileRole: string;
          otherNonReceiptConflict?: boolean;
        }) => {
          const tx: Record<string, unknown> = {
            fileObject: {
              findUnique: jest.fn().mockResolvedValue({
                id: "spot-archived-file-1",
                bucket: "private-local",
                objectKey: "uploads/spot-archived-file-1.pdf",
                originalName: "零采证据.pdf",
                mimeType: "application/pdf",
                sizeBytes: 256,
                uploadedByUserId: "finance-uploader",
                storageStatus: "active",
                contentSha256: "c".repeat(64)
              })
            },
            user: {
              findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false })
            },
            spotProcurementReceiptPhoto: {
              findFirst: jest.fn().mockResolvedValue(null)
            },
            spotProcurementRefund: {
              findMany: jest.fn().mockResolvedValue(
                kind === "refund" ? [{ id: "refund-1", paymentId: "spot-pay-1" }] : []
              )
            },
            spotProcurementPaymentInvoice: {
              findMany: jest.fn().mockResolvedValue(
                kind === "invoice" ? [{ id: "inv-1", paymentId: "spot-pay-1" }] : []
              )
            },
            invoiceRecord: {
              findMany: jest.fn().mockResolvedValue([])
            },
            noInvoiceConfirmation: {
              findMany: jest.fn().mockResolvedValue([])
            },
            invoiceExceptionConfirmation: {
              findMany: jest.fn().mockResolvedValue([])
            },
            spotProcurementPaymentArchiveFile: {
              findMany: jest.fn().mockResolvedValue([
                { archiveId: "archive-1", fileRole: options.fileRole }
              ])
            },
            spotProcurementPaymentArchive: {
              findMany: jest.fn().mockResolvedValue([
                { id: "archive-1", paymentId: options.archivePaymentId }
              ])
            },
            contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
            $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
              const sql = typeof query?.sql === "string"
                ? query.sql
                : Array.isArray(query?.strings)
                  ? query.strings.join("?")
                  : "";
              // Simulate real PG: SpotProcurementPaymentArchiveFile table is populated;
              // if the query forgot to exclude it, return a conflict row!
              if (sql.includes("SpotProcurementPaymentArchiveFile")) {
                return [{ exists: 1 }];
              }
              return options.otherNonReceiptConflict ? [{ exists: 1 }] : [];
            })
          };
          const spotAccess = {
            resolveFileDownloadAccess: jest.fn().mockResolvedValue("allowed")
          };
          const prisma = {
            $transaction: jest.fn(async (cb: (client: unknown) => unknown) => cb(legacyFileTransaction(tx)))
          } as unknown as PrismaService;
          const svc = new FileService(
            prisma,
            audit as unknown as AuditService,
            storage as unknown as PrivateFileStorage,
            spotAccess as unknown as SpotProcurementAccessService
          );
          return { svc, tx: legacyFileTransaction(tx) };
        };

        // 1) Same-payment archive with matching fileRole -> ALLOWED
        const samePayment = makeSpotArchiveTx({
          archivePaymentId: "spot-pay-1",
          fileRole: archiveRole
        });
        await expect(
          samePayment.svc.assertCanDownloadFile(samePayment.tx as never, "spot-archived-file-1", "finance-1")
        ).resolves.toMatchObject({ id: "spot-archived-file-1" });

        // 2) Cross-payment archive -> 409 ConflictException
        const crossPayment = makeSpotArchiveTx({
          archivePaymentId: "spot-pay-other",
          fileRole: archiveRole
        });
        await expect(
          crossPayment.svc.assertCanDownloadFile(crossPayment.tx as never, "spot-archived-file-1", "finance-1")
        ).rejects.toBeInstanceOf(ConflictException);

        // 3) Same-payment archive with wrong fileRole -> 409 ConflictException
        const mismatchedRole = makeSpotArchiveTx({
          archivePaymentId: "spot-pay-1",
          fileRole: wrongRole
        });
        await expect(
          mismatchedRole.svc.assertCanDownloadFile(mismatchedRole.tx as never, "spot-archived-file-1", "finance-1")
        ).rejects.toBeInstanceOf(ConflictException);
      }
    );
  });

  describe("R2 P1-2(b): Owner contract, owner supplement, and external application draft/returned file download isolation", () => {
    it.each(["draft", "returned", "withdrawn"] as const)(
      "restricts ProjectOwnerContract (%s) file download strictly to recordedByUserId",
      async (status) => {
        const makeTx = (roleKey: string) =>
          legacyFileTransaction({
            contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
            fileObject: {
              findUnique: jest.fn().mockResolvedValue({
                id: "owner-draft-file",
                bucket: "private-local",
                objectKey: "uploads/owner-draft.pdf",
                originalName: "业主合同草稿.pdf",
                mimeType: "application/pdf",
                sizeBytes: 12,
                uploadedByUserId: "u-recorder"
              })
            },
            projectOwnerContract: {
              findFirst: jest.fn(({ where }: { where: { voidedAt?: null | { not: null } } }) =>
                Promise.resolve(
                  where.voidedAt === null
                    ? {
                        projectId: "proj-1",
                        status,
                        recordedByUserId: "u-recorder"
                      }
                    : null
                )
              )
            },
            userPosition: {
              findMany: jest.fn().mockResolvedValue([{ positionId: `pos-${roleKey}`, projectId: null }])
            },
            position: {
              findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }])
            },
            projectMember: { findMany: jest.fn().mockResolvedValue([]) }
          });

        const ownerTx = makeTx("contract_staff");
        const ownerSvc = new FileService(
          { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(ownerTx)) } as unknown as PrismaService,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );
        await expect(
          ownerSvc.assertCanDownloadFile(ownerTx as never, "owner-draft-file", "u-recorder")
        ).resolves.toMatchObject({ id: "owner-draft-file" });

        for (const otherRole of ["contract_director", "finance_director", "contract_staff", "super_admin"] as const) {
          const otherTx = makeTx(otherRole);
          const otherSvc = new FileService(
            { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(otherTx)) } as unknown as PrismaService,
            audit as unknown as AuditService,
            storage as unknown as PrivateFileStorage
          );
          await expect(
            otherSvc.assertCanDownloadFile(otherTx as never, "owner-draft-file", `u-other-${otherRole}`)
          ).rejects.toBeInstanceOf(ForbiddenException);
        }
      }
    );

    it.each(["draft", "returned", "withdrawn"] as const)(
      "restricts ProjectOwnerContractSupplement (%s) file download strictly to recordedByUserId",
      async (status) => {
        const makeTx = (roleKey: string) =>
          legacyFileTransaction({
            contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
            fileObject: {
              findUnique: jest.fn().mockResolvedValue({
                id: "owner-supp-draft-file",
                bucket: "private-local",
                objectKey: "uploads/owner-supp-draft.pdf",
                originalName: "业主补协草稿.pdf",
                mimeType: "application/pdf",
                sizeBytes: 12,
                uploadedByUserId: "u-recorder"
              })
            },
            projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
            projectOwnerContractSupplement: {
              findFirst: jest.fn(({ where }: { where: { voidedAt?: null | { not: null } } }) =>
                Promise.resolve(
                  where.voidedAt === null
                    ? {
                        projectId: "proj-1",
                        status,
                        recordedByUserId: "u-recorder"
                      }
                    : null
                )
              )
            },
            userPosition: {
              findMany: jest.fn().mockResolvedValue([{ positionId: `pos-${roleKey}`, projectId: null }])
            },
            position: {
              findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }])
            },
            projectMember: { findMany: jest.fn().mockResolvedValue([]) }
          });

        const ownerTx = makeTx("contract_staff");
        const ownerSvc = new FileService(
          { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(ownerTx)) } as unknown as PrismaService,
          audit as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );
        await expect(
          ownerSvc.assertCanDownloadFile(ownerTx as never, "owner-supp-draft-file", "u-recorder")
        ).resolves.toMatchObject({ id: "owner-supp-draft-file" });

        for (const otherRole of ["contract_director", "finance_director", "contract_staff"] as const) {
          const otherTx = makeTx(otherRole);
          const otherSvc = new FileService(
            { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(otherTx)) } as unknown as PrismaService,
            audit as unknown as AuditService,
            storage as unknown as PrivateFileStorage
          );
          await expect(
            otherSvc.assertCanDownloadFile(otherTx as never, "owner-supp-draft-file", `u-other-${otherRole}`)
          ).rejects.toBeInstanceOf(ForbiddenException);
        }
      }
    );

    it("restricts ExternalContractApplicationFile in returned_for_revision strictly to applicantUserId", async () => {
      const makeTx = (roleKey: string) =>
        legacyFileTransaction({
          contractGeneratedDocument: { findMany: jest.fn().mockResolvedValue([]) },
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "ext-ret-file",
              bucket: "private-local",
              objectKey: "uploads/ext-ret.pdf",
              originalName: "退回表外申请.pdf",
              mimeType: "application/pdf",
              sizeBytes: 12,
              uploadedByUserId: "u-applicant"
            })
          },
          externalContractApplicationFile: {
            findFirst: jest.fn().mockResolvedValue({
              application: {
                id: "ext-ret-1",
                projectId: "proj-1",
                status: "returned_for_revision",
                submittedAt: new Date("2026-12-29T00:00:00.000Z"),
                approvalInstanceId: "inst-ext-ret-1",
                applicantUserId: "u-applicant"
              }
            })
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([{ positionId: `pos-${roleKey}`, projectId: null }])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }])
          },
          projectMember: { findMany: jest.fn().mockResolvedValue([]) }
        });

      const ownerTx = makeTx("contract_staff");
      const ownerSvc = new FileService(
        { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(ownerTx)) } as unknown as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );
      await expect(
        ownerSvc.assertCanDownloadFile(ownerTx as never, "ext-ret-file", "u-applicant")
      ).resolves.toMatchObject({ id: "ext-ret-file" });

      const directorTx = makeTx("contract_director");
      const directorSvc = new FileService(
        { $transaction: jest.fn(async (cb: (c: unknown) => unknown) => cb(directorTx)) } as unknown as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );
      await expect(
        directorSvc.assertCanDownloadFile(directorTx as never, "ext-ret-file", "u-director")
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
