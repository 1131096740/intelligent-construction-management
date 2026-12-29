import "reflect-metadata";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { SERVICE_SCOPED_AUTH_KEY } from "../auth/decorators/service-scoped-auth.decorator";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import * as fileBusinessBinding from "./file-business-binding";
import {
  DISCARD_EXTRA_FILE_BINDINGS,
  NON_FILE_OBJECT_ID_ALLOWLIST
} from "./file-discard-unbound-bindings";
import { FileController } from "./file.controller";
import { FileService } from "./file.service";
import { signedSettlementUploadPrefix } from "./signed-settlement-file";

describe("PR 3 automated Prisma schema guard for DELETE /files/:fileId", () => {
  it("ensures every FileObject FK and *FileId/*FileIds column in schema.prisma is guarded before discarding", () => {
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
    const discoveredColumns = new Set<string>();
    const modelPattern = /^model\s+([A-Za-z][A-Za-z0-9]*)\s+\{([\s\S]*?)^\}/gmu;

    for (const match of schema.matchAll(modelPattern)) {
      const [, model, body] = match;
      for (const rawLine of body.split("\n")) {
        const line = rawLine.trim();
        if (!line || line.startsWith("//") || line.startsWith("@@")) continue;

        const fkMatch = /^(\w+)\s+FileObject\??\s+@relation\(.*fields:\s*\[([^\]]+)\]/u.exec(line);
        if (fkMatch) {
          for (const col of fkMatch[2].split(",").map((item) => item.trim()).filter(Boolean)) {
            discoveredColumns.add(`${model}.${col}`);
          }
          continue;
        }

        const fieldMatch =
          /^(fileId|fileIds|[A-Za-z][A-Za-z0-9]*(?:FileId|FileIdSnapshot|FileIds))\s+(?:String\??|String\[\]|Json\??)(?:\s|$)/u.exec(
            line
          );
        if (fieldMatch) {
          discoveredColumns.add(`${model}.${fieldMatch[1]}`);
        }
      }
    }

    const centralBindings = new Set(
      fileBusinessBinding.NON_RECEIPT_FILE_BINDINGS.flatMap(({ table, columns }) =>
        columns.map((column) => `${table}.${column}`)
      )
    );
    const extraBindings = new Set<string>(DISCARD_EXTRA_FILE_BINDINGS);
    const allowlist = new Set<string>(NON_FILE_OBJECT_ID_ALLOWLIST);

    const uncovered = [...discoveredColumns]
      .filter((col) => !centralBindings.has(col) && !extraBindings.has(col) && !allowlist.has(col))
      .sort();
    expect(uncovered).toEqual([]);

    const staleExtra = [...extraBindings].filter((col) => !discoveredColumns.has(col));
    expect(staleExtra).toEqual([]);

    const staleAllowlist = [...allowlist].filter((col) => !discoveredColumns.has(col));
    expect(staleAllowlist).toEqual([]);
  });
});

describe("FileController DELETE /files/:fileId authorization wiring", () => {
  it("requires authentication and service-scoped auth without restricting business positions", () => {
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, FileController.prototype.discardUnboundUpload)
    ).toBeFalsy();
    expect(
      Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, FileController.prototype.discardUnboundUpload)
    ).toBeTruthy();
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, FileController.prototype.discardUnboundUpload)
    ).toBeUndefined();
  });

  it("delegates DELETE /files/:fileId to FileService.discardUnboundUploadedFile", async () => {
    const discardUnboundUploadedFile = jest.fn().mockResolvedValue({
      id: "file-1",
      storageStatus: "discarded",
      discarded: true
    });
    const controller = new FileController({ discardUnboundUploadedFile } as never);
    await expect(
      controller.discardUnboundUpload("file-1", { id: "user-1" } as never)
    ).resolves.toEqual({
      id: "file-1",
      storageStatus: "discarded",
      discarded: true
    });
    expect(discardUnboundUploadedFile).toHaveBeenCalledWith("file-1", "user-1");
  });
});

describe("FileService.discardUnboundUploadedFile", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createDiscardHarness(overrides: {
    actorActive?: boolean;
    file?: Record<string, unknown> | null;
    updateCount?: number;
    hasBusinessBinding?: boolean;
    economicReviewRef?: { fileId: string } | null;
    draftAttachment?: { id: string } | null;
    ownerSupplement?: { id: string } | null;
    externalFile?: { id: string } | null;
    v2Review?: { id: string } | null;
    physicalAlias?: { id: string } | null;
    storageDeleteError?: Error;
  } = {}) {
    const events: string[] = [];
    const defaultFile = {
      id: "file-1",
      bucket: "local-private",
      objectKey: "uploads/temp-file-1.pdf",
      originalName: "票据.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      uploadedByUserId: "user-1",
      contentSha256: "a".repeat(64),
      storageStatus: "active",
      purgeReceiptId: null,
      supersedesFileObjectId: null
    };
    const fileRecord = overrides.file === undefined ? defaultFile : overrides.file;

    const lockSpy = jest
      .spyOn(fileBusinessBinding, "acquireFileBusinessBindingTransactionLock")
      .mockImplementation(async () => {
        events.push("advisory_lock");
      });
    const hasBindingSpy = jest
      .spyOn(fileBusinessBinding, "hasAnyBusinessFileBinding")
      .mockResolvedValue(overrides.hasBusinessBinding ?? false);

    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue(
          overrides.actorActive === false ? { isActive: false } : { isActive: true }
        )
      },
      $queryRaw: jest.fn().mockImplementation(async (query: Prisma.Sql) => {
        if (query.sql.includes('FROM "FileObject"') && query.sql.includes("FOR UPDATE")) {
          events.push("file_for_update");
        }
        return [{ id: "file-1" }];
      }),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(fileRecord),
        findFirst: jest.fn().mockResolvedValue(overrides.physicalAlias ?? null),
        updateMany: jest.fn().mockImplementation(async () => {
          events.push("mark_discarded");
          return { count: overrides.updateCount ?? 1 };
        })
      },
      contractEconomicReviewFileReference: {
        findFirst: jest.fn().mockResolvedValue(overrides.economicReviewRef ?? null)
      },
      userFormDraftAttachment: {
        findFirst: jest.fn().mockResolvedValue(overrides.draftAttachment ?? null)
      },
      projectOwnerContractSupplement: {
        findFirst: jest.fn().mockResolvedValue(overrides.ownerSupplement ?? null)
      },
      externalContractApplicationFile: {
        findFirst: jest.fn().mockResolvedValue(overrides.externalFile ?? null)
      },
      contractV2ArchiveReview: {
        findFirst: jest.fn().mockResolvedValue(overrides.v2Review ?? null)
      }
    };

    const prisma = {
      $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const storage = {
      bucketName: jest.fn().mockReturnValue("local-private"),
      delete: overrides.storageDeleteError
        ? jest.fn().mockRejectedValue(overrides.storageDeleteError)
        : jest.fn().mockImplementation(async () => {
            events.push("storage_delete");
          })
    };
    const audit = {
      record: jest.fn().mockImplementation(async () => {
        events.push("audit_record");
      })
    };
    const service = new FileService(prisma as never, audit as never, storage as never);
    const evictSpy = jest.spyOn(service, "evictOfficePreviewCache").mockImplementation(() => {
      events.push("evict_cache");
    });

    return { service, tx, prisma, storage, audit, events, lockSpy, hasBindingSpy, evictSpy };
  }

  it("acquires the global binding lock before FOR UPDATE, soft-discards, audits, evicts cache, and deletes storage", async () => {
    const { service, tx, storage, audit, events } = createDiscardHarness();

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).resolves.toEqual({
      id: "file-1",
      storageStatus: "discarded",
      discarded: true
    });

    expect(events).toEqual([
      "advisory_lock",
      "file_for_update",
      "mark_discarded",
      "audit_record",
      "evict_cache",
      "storage_delete"
    ]);
    expect(tx.fileObject.updateMany).toHaveBeenCalledWith({
      where: {
        id: "file-1",
        uploadedByUserId: "user-1",
        storageStatus: "active",
        purgeReceiptId: null
      },
      data: { storageStatus: "discarded" }
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "user-1",
        action: "file.unbound_upload.discard",
        businessType: "file_object",
        businessId: "file-1"
      })
    );
    expect(storage.delete).toHaveBeenCalledWith("uploads/temp-file-1.pdf");
  });

  it("rejects blank fileId with 400 and inactive user with 403", async () => {
    const { service, lockSpy } = createDiscardHarness({ actorActive: false });
    await expect(service.discardUnboundUploadedFile("   ", "user-1")).rejects.toThrow(
      BadRequestException
    );
    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).rejects.toThrow(
      ForbiddenException
    );
    expect(lockSpy).not.toHaveBeenCalled();
  });

  it("returns 404 when the FileObject does not exist", async () => {
    const { service, storage } = createDiscardHarness({ file: null });
    await expect(service.discardUnboundUploadedFile("missing", "user-1")).rejects.toThrow(
      NotFoundException
    );
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("rejects non-uploader with 403 before disclosing status or bindings", async () => {
    const { service, tx, storage, hasBindingSpy } = createDiscardHarness({
      file: {
        id: "file-1",
        bucket: "local-private",
        objectKey: "uploads/other.pdf",
        originalName: "他人文件.pdf",
        mimeType: "application/pdf",
        sizeBytes: 100,
        uploadedByUserId: "other-user",
        storageStatus: "quarantined",
        purgeReceiptId: "purge-1"
      }
    });

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).rejects.toThrow(
      ForbiddenException
    );
    expect(hasBindingSpy).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("returns idempotently when the uploader's file is already discarded", async () => {
    const { service, tx, audit, storage, hasBindingSpy } = createDiscardHarness({
      file: {
        id: "file-1",
        bucket: "local-private",
        objectKey: "uploads/temp-file-1.pdf",
        originalName: "票据.pdf",
        mimeType: "application/pdf",
        sizeBytes: 100,
        uploadedByUserId: "user-1",
        storageStatus: "discarded",
        purgeReceiptId: null
      }
    });

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).resolves.toEqual({
      id: "file-1",
      storageStatus: "discarded",
      discarded: false
    });
    expect(hasBindingSpy).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["quarantined status", { storageStatus: "quarantined" }],
    ["purgeReceiptId set", { purgeReceiptId: "receipt-1" }],
    ["mismatched bucket", { bucket: "another-bucket" }]
  ])("rejects invalid file state (%s) with 409", async (_label, patch) => {
    const { service, tx, storage } = createDiscardHarness({
      file: {
        id: "file-1",
        bucket: "local-private",
        objectKey: "uploads/temp-file-1.pdf",
        originalName: "票据.pdf",
        mimeType: "application/pdf",
        sizeBytes: 100,
        uploadedByUserId: "user-1",
        storageStatus: "active",
        purgeReceiptId: null,
        ...patch
      }
    });

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).rejects.toThrow(
      ConflictException
    );
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["central NON_RECEIPT_FILE_BINDINGS / receipt photo", { hasBusinessBinding: true }],
    ["ContractEconomicReviewFileReference", { economicReviewRef: { fileId: "file-1" } }],
    ["UserFormDraftAttachment", { draftAttachment: { id: "draft-att-1" } }],
    ["ProjectOwnerContractSupplement", { ownerSupplement: { id: "supp-1" } }],
    ["ExternalContractApplicationFile", { externalFile: { id: "ext-1" } }],
    ["ContractV2ArchiveReview.fileIds", { v2Review: { id: "rev-1" } }],
    ["physical bucket+objectKey alias", { physicalAlias: { id: "file-alias" } }]
  ])("blocks deletion with 409 when referenced by %s", async (_label, override) => {
    const { service, tx, audit, storage } = createDiscardHarness(override);

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).rejects.toThrow(
      ConflictException
    );
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("still succeeds when post-commit storage delete fails", async () => {
    const { service, storage } = createDiscardHarness({
      storageDeleteError: new Error("transient COS timeout")
    });

    await expect(service.discardUnboundUploadedFile("file-1", "user-1")).resolves.toEqual({
      id: "file-1",
      storageStatus: "discarded",
      discarded: true
    });
    expect(storage.delete).toHaveBeenCalledWith("uploads/temp-file-1.pdf");
  });
});

describe("FileService assertSignedSettlementFileAccess unbound temp preview", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setupSignedSettlementPreview(options: {
    actorUserId?: string;
    uploadedByUserId?: string;
    storageStatus?: string;
    actorActive?: boolean;
    visibleProjectIds?: string[];
    projectActive?: boolean;
    projectRoles?: string[];
  } = {}) {
    const projectId = "proj-1";
    const file = {
      id: "signed-temp-1",
      bucket: "local-private",
      objectKey: `${signedSettlementUploadPrefix(projectId)}temp-scan.pdf`,
      originalName: "已签结算单.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024,
      uploadedByUserId: options.uploadedByUserId ?? "staff-1",
      contentSha256: "b".repeat(64),
      storageStatus: options.storageStatus ?? "active",
      purgeReceiptId: null,
      supersedesFileObjectId: null
    };
    const tx = {
      signedContractSettlementAttachment: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(
          options.actorActive === false ? { isActive: false } : { isActive: true }
        )
      },
      project: {
        findFirst: jest.fn().mockResolvedValue(
          options.projectActive === false ? null : { id: projectId }
        )
      }
    };
    jest
      .spyOn(ProjectVisibilityService.prototype, "visibleProjectIdsInTransaction")
      .mockResolvedValue(options.visibleProjectIds ?? [projectId]);
    jest
      .spyOn(ProjectVisibilityService.prototype, "effectiveRoleKeysByProjectInTransaction")
      .mockResolvedValue(new Map([[projectId, (options.projectRoles ?? ["contract_staff"]) as never]]));

    const service = new FileService({} as never, { record: jest.fn() } as never, {} as never);
    const run = () =>
      (
        service as unknown as {
          assertSignedSettlementFileAccess(
            txClient: unknown,
            fileObject: unknown,
            actorId: string
          ): Promise<void>;
        }
      ).assertSignedSettlementFileAccess(tx, file, options.actorUserId ?? "staff-1");

    return { run, tx };
  }

  it.each(["contract_staff", "contract_director"])(
    "allows the uploader with %s role on the active project to preview an unbound signed settlement file",
    async (role) => {
      const { run } = setupSignedSettlementPreview({ projectRoles: [role] });
      await expect(run()).resolves.toBeUndefined();
    }
  );

  it("denies another user even if they are contract_director on the same project", async () => {
    const { run } = setupSignedSettlementPreview({
      actorUserId: "director-2",
      uploadedByUserId: "staff-1",
      projectRoles: ["contract_director"]
    });
    await expect(run()).rejects.toThrow(ForbiddenException);
  });

  it.each([
    ["non-active file", { storageStatus: "discarded" }],
    ["inactive user", { actorActive: false }],
    ["project removed from visibility", { visibleProjectIds: ["other-proj"] }],
    ["inactive project", { projectActive: false }],
    ["contract role revoked", { projectRoles: ["employee"] }]
  ])("denies unbound signed settlement preview when %s", async (_label, overrides) => {
    const { run } = setupSignedSettlementPreview(overrides);
    await expect(run()).rejects.toThrow(ForbiddenException);
  });
});

describe("FileService.getDownloadTicketCapability discard_unbound_private_file advertisement", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setupCapability(options: {
    fileOverrides?: Record<string, unknown>;
    hasBusinessBinding?: boolean;
    draftAttachment?: { id: string } | null;
    bindingError?: Error;
    delegatorUserId?: string;
    actorUserId?: string;
  } = {}) {
    const fileRecord = {
      id: "file-cap-1",
      bucket: "local-private",
      objectKey: "uploads/temp-cap.pdf",
      originalName: "票据.pdf",
      mimeType: "application/pdf",
      sizeBytes: 512,
      uploadedByUserId: "user-1",
      contentSha256: "c".repeat(64),
      storageStatus: "active",
      purgeReceiptId: null,
      supersedesFileObjectId: null,
      ...(options.fileOverrides ?? {})
    };
    const tx = {
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(fileRecord),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      contractEconomicReviewFileReference: { findFirst: jest.fn().mockResolvedValue(null) },
      userFormDraftAttachment: {
        findFirst: jest.fn().mockResolvedValue(options.draftAttachment ?? null)
      },
      projectOwnerContractSupplement: { findFirst: jest.fn().mockResolvedValue(null) },
      externalContractApplicationFile: { findFirst: jest.fn().mockResolvedValue(null) },
      contractV2ArchiveReview: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const storage = { bucketName: jest.fn().mockReturnValue("local-private") };
    const service = new FileService(prisma as never, { record: jest.fn() } as never, storage as never);
    jest
      .spyOn(
        service as unknown as {
          assertCanDownloadFileObject: (...args: unknown[]) => Promise<undefined>;
        },
        "assertCanDownloadFileObject"
      )
      .mockResolvedValue(undefined);
    jest
      .spyOn(
        service as unknown as {
          archiveDownloadGeneration: (...args: unknown[]) => Promise<null>;
        },
        "archiveDownloadGeneration"
      )
      .mockResolvedValue(null);

    if (options.bindingError) {
      jest
        .spyOn(fileBusinessBinding, "hasAnyBusinessFileBinding")
        .mockRejectedValue(options.bindingError);
    } else {
      jest
        .spyOn(fileBusinessBinding, "hasAnyBusinessFileBinding")
        .mockResolvedValue(options.hasBusinessBinding ?? false);
    }

    return service.getDownloadTicketCapability(
      "file-cap-1",
      options.actorUserId ?? "user-1",
      options.delegatorUserId
    );
  }

  it("advertises discard_unbound_private_file only for the uploader's unbound active file", async () => {
    await expect(setupCapability()).resolves.toEqual({
      availableActions: ["create_private_file_download_ticket", "discard_unbound_private_file"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
  });

  it.each([
    ["bound to business table", { hasBusinessBinding: true }],
    ["saved in UserFormDraftAttachment", { draftAttachment: { id: "draft-att-1" } }],
    ["owned by another user", { actorUserId: "other-user" }],
    ["requested via delegator", { delegatorUserId: "boss-1" }],
    ["non-active storageStatus", { fileOverrides: { storageStatus: "discarded" } }],
    ["purgeReceiptId set", { fileOverrides: { purgeReceiptId: "purge-1" } }],
    ["bucket mismatch", { fileOverrides: { bucket: "other-bucket" } }],
    ["legacy/restricted DB query error (fail-closed)", { bindingError: new Error("42P01") }]
  ])("omits discard_unbound_private_file when %s", async (_label, options) => {
    await expect(setupCapability(options)).resolves.toEqual({
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
  });
});
