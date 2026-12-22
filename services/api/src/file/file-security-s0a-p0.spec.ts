import "reflect-metadata";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiValidationPipe } from "../validation/api-validation";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { resolveCanonicalPrivateFileMime } from "./file-magic";
import { FileService, type PrivateFileStorage } from "./file.service";
import { PaymentAmountService } from "../payment/payment-amount.service";
import { PaymentRequestService } from "../payment/payment-request.service";
import { NecessaryExpenseReserveService } from "../necessary-expense-reserve/necessary-expense-reserve.service";
import { buildNecessaryExpenseReserveIdentity } from "../necessary-expense-reserve/necessary-expense-reserve.domain";
import { AffiliateClearingAuthorityService } from "../clearing/affiliate-clearing-authority.service";
import { CreateAffiliateClearingAuthorityDto, AuthorityLifecycleDto } from "../clearing/affiliate-clearing-authority.dto";
import { QueueContractDocumentDto, MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES } from "../contract-document/dto/queue-contract-document.dto";
import { ContractDocumentService } from "../contract-document/contract-document.service";
import { HistoryExpenseService } from "../history-expense/history-expense.service";

const VALID_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
);
const VALID_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_WEBP = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("VP8 ", "ascii")
]);
const VALID_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
const VALID_OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);

describe("S0-A P0/P1 security hardening regression suite", () => {
  describe("[P0-NEW-1] magic bytes & canonical MIME enforcement", () => {
    it("rejects HTML and SVG disguised under allowed extensions and neutralizes client MIME", async () => {
      const storage = {
        write: jest.fn().mockResolvedValue(undefined),
        writeFromFile: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
        bucketName: jest.fn(() => "private-local")
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => data);
      const prisma = {
        $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
          cb({ fileObject: { create } })
        )
      } as unknown as PrismaService;
      const service = new FileService(
        prisma,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      const htmlPayload = Buffer.from("<!doctype html><html><script>alert(1)</script></html>");
      const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');

      for (const [name, mimeType, buffer] of [
        ["主合同.pdf", "text/html", htmlPayload],
        ["主合同.pdf", "application/pdf", htmlPayload],
        ["图章.png", "image/svg+xml", svgPayload],
        ["发票.jpg", "text/html", htmlPayload],
        ["正文.docx", "text/html", htmlPayload],
        ["清单.xlsx", "text/html", htmlPayload],
        ["旧版.doc", "text/html", htmlPayload],
        ["旧版.xls", "text/html", htmlPayload]
      ] as const) {
        await expect(
          service.uploadPrivateFile({
            originalName: name,
            mimeType,
            sizeBytes: buffer.length,
            uploadedByUserId: "attacker-1",
            buffer
          })
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(storage.write).not.toHaveBeenCalled();

      // Even if a client supplies text/html with real PDF/PNG/JPEG/ZIP/OLE2 bytes,
      // the server overwrites mimeType with the canonical MIME derived from magic bytes.
      const pdfResult = await service.uploadPrivateFile({
        originalName: "真实合同.pdf",
        mimeType: "text/html",
        sizeBytes: VALID_PDF.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_PDF
      });
      expect(pdfResult.mimeType).toBe("application/pdf");

      const pngResult = await service.uploadPrivateFile({
        originalName: "真实图片.png",
        mimeType: "image/svg+xml",
        sizeBytes: VALID_PNG.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_PNG
      });
      expect(pngResult.mimeType).toBe("image/png");

      const jpgResult = await service.uploadPrivateFile({
        originalName: "真实照片.jpeg",
        mimeType: "text/html",
        sizeBytes: VALID_JPEG.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_JPEG
      });
      expect(jpgResult.mimeType).toBe("image/jpeg");

      const webpResult = await service.uploadPrivateFile({
        originalName: "资质.webp",
        mimeType: "text/html",
        sizeBytes: VALID_WEBP.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_WEBP,
        contractQualificationVersionId: "123e4567-e89b-42d3-a456-426614174000"
      });
      expect(webpResult.mimeType).toBe("image/webp");

      const xlsxResult = await service.uploadPrivateFile({
        originalName: "清单.xlsx",
        mimeType: "application/octet-stream",
        sizeBytes: VALID_ZIP.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_ZIP
      });
      expect(xlsxResult.mimeType).toBe(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );

      const docResult = await service.uploadPrivateFile({
        originalName: "旧合同.doc",
        mimeType: "text/html",
        sizeBytes: VALID_OLE2.length,
        uploadedByUserId: "staff-1",
        buffer: VALID_OLE2
      });
      expect(docResult.mimeType).toBe("application/msword");

      // Plain text / CSV helper rejects HTML/SVG markup and fixes canonical MIME
      expect(resolveCanonicalPrivateFileMime(".csv", Buffer.from("a,b,c\n1,2,3\n"))).toBe("text/csv");
      expect(resolveCanonicalPrivateFileMime(".txt", Buffer.from("plain text note"))).toBe("text/plain");
      expect(() => resolveCanonicalPrivateFileMime(".csv", htmlPayload)).toThrow(BadRequestException);
      expect(() => resolveCanonicalPrivateFileMime(".txt", svgPayload)).toThrow(BadRequestException);
    });

    it("enforces magic-byte validation on temp-file streaming uploads and deletes temp file on rejection", async () => {
      const tempDir = await mkdtemp(join(tmpdir(), "jg-s0a-magic-"));
      try {
        const fakePdfPath = join(tempDir, "evil.tmp");
        const evilBytes = Buffer.from("<html><script>alert(1)</script></html>");
        await writeFile(fakePdfPath, evilBytes);

        const storage = {
          writeFromFile: jest.fn(),
          delete: jest.fn(),
          bucketName: jest.fn(() => "private-local")
        };
        const service = new FileService(
          { $transaction: jest.fn() } as unknown as PrismaService,
          { record: jest.fn() } as unknown as AuditService,
          storage as unknown as PrivateFileStorage
        );

        await expect(
          service.uploadPrivateFileFromTempFile({
            originalName: "伪装合同.pdf",
            mimeType: "text/html",
            sizeBytes: evilBytes.length,
            uploadedByUserId: "attacker-1",
            tempFilePath: fakePdfPath
          })
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(storage.writeFromFile).not.toHaveBeenCalled();
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("rejects Batch 1A 90B fake PDF stubs while accepting valid minimal, ObjStm, and large middle-/Pages PDFs", async () => {
      const batch1aStub = Buffer.from(
        "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% Batch1A evidence: B1:emp:dec:SS:R655\n%%EOF"
      );
      expect(() => resolveCanonicalPrivateFileMime(".pdf", batch1aStub)).toThrow(BadRequestException);
      expect(() =>
        resolveCanonicalPrivateFileMime(".pdf", Buffer.from("%PDF-1.4\n"))
      ).toThrow(BadRequestException);
      expect(() =>
        resolveCanonicalPrivateFileMime(
          ".pdf",
          Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\nstartxref\n0\n")
        )
      ).toThrow(BadRequestException);

      // Valid minimal PDF passes
      expect(resolveCanonicalPrivateFileMime(".pdf", VALID_PDF)).toBe("application/pdf");

      // Compressed PDF 1.5+ style with /Root, /Type /XRef, /ObjStm, startxref, %%EOF passes
      const objStmPdf = Buffer.from(
        "%PDF-1.5\n1 0 obj << /Type /ObjStm /N 1 /First 5 /Length 10 >> stream\n0123456789\nendstream endobj\n2 0 obj << /Type /XRef /Root 1 0 R /Size 3 >> stream\n0\nendstream endobj\nstartxref\n100\n%%EOF\n"
      );
      expect(resolveCanonicalPrivateFileMime(".pdf", objStmPdf)).toBe("application/pdf");

      // Large (>128KB) PDF where /Pages only appears in the middle passes via temp-file & buffer upload paths
      const padding = Buffer.alloc(80 * 1024, 0x20);
      const largePdf = Buffer.concat([
        Buffer.from("%PDF-1.4\n"),
        padding,
        Buffer.from("\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n"),
        padding,
        Buffer.from("\nxref\n0 3\ntrailer << /Size 3 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n")
      ]);
      const storage = {
        write: jest.fn().mockResolvedValue(undefined),
        writeFromFile: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
        bucketName: jest.fn(() => "private-local")
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => data);
      const service = new FileService(
        {
          $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
            cb({ fileObject: { create } })
          )
        } as unknown as PrismaService,
        audit as unknown as AuditService,
        storage as unknown as PrivateFileStorage
      );

      await expect(
        service.uploadPrivateFile({
          originalName: "fake-stub.pdf",
          mimeType: "application/pdf",
          sizeBytes: batch1aStub.length,
          uploadedByUserId: "staff-1",
          buffer: batch1aStub
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.uploadPrivateFile({
          originalName: "large-valid.pdf",
          mimeType: "application/pdf",
          sizeBytes: largePdf.length,
          uploadedByUserId: "staff-1",
          buffer: largePdf
        })
      ).resolves.toMatchObject({ mimeType: "application/pdf" });

      const tempDir = await mkdtemp(join(tmpdir(), "jg-pdf-struct-"));
      try {
        const stubPath = join(tempDir, "stub.pdf");
        const largePath = join(tempDir, "large.pdf");
        await writeFile(stubPath, batch1aStub);
        await writeFile(largePath, largePdf);

        await expect(
          service.uploadPrivateFileFromTempFile({
            originalName: "stub.pdf",
            mimeType: "application/pdf",
            sizeBytes: batch1aStub.length,
            uploadedByUserId: "staff-1",
            tempFilePath: stubPath
          })
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(
          service.uploadPrivateFileFromTempFile({
            originalName: "large.pdf",
            mimeType: "application/pdf",
            sizeBytes: largePdf.length,
            uploadedByUserId: "staff-1",
            tempFilePath: largePath
          })
        ).resolves.toMatchObject({ mimeType: "application/pdf" });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("[P0-NEW-2] fail-closed file ACL & payment recordPdfArchive guards", () => {
    function buildAclFileService(options: {
      contractProjectId?: string;
      archiveRecordProjectId?: string;
      reserveProjectId?: string;
      actorProjectIds: string[];
      actorRole?: string;
    }) {
      const file = {
        id: "target-file-b",
        bucket: "private-local",
        objectKey: "uploads/target-file-b.pdf",
        originalName: "机密合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: 128,
        uploadedByUserId: "uploader-b",
        storageStatus: "active",
        contentSha256: "a".repeat(64)
      };
      const emptyDelegate = {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null)
      };
      const role = options.actorRole ?? "contract_director";
      const tx = new Proxy(
        {
          $queryRaw: jest.fn(async (query: { text?: string; strings?: readonly string[] }) => {
            const sql = (query.text ?? query.strings?.join("?") ?? "").replace(/\s+/gu, " ");
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
            if (
              options.reserveProjectId &&
              sql.includes('FROM public."ProjectNecessaryExpenseReserveEntry"')
            ) {
              return [{ projectId: options.reserveProjectId }];
            }
            return [];
          }),
          fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
          contractTakeoverCorrection: { groupBy: jest.fn().mockResolvedValue([]) },
          contractArchiveFile: {
            findFirst: jest.fn().mockResolvedValue(
              options.contractProjectId
                ? { id: "caf-1", fileId: file.id, status: "confirmed", contractVersionId: "cv-b" }
                : null
            )
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue(
              options.contractProjectId
                ? { id: "cv-b", contractId: "c-b" }
                : null
            )
          },
          contract: {
            findUnique: jest.fn().mockResolvedValue(
              options.contractProjectId
                ? { id: "c-b", projectId: options.contractProjectId }
                : null
            )
          },
          archiveRecord: {
            findFirst: jest.fn().mockResolvedValue(
              options.archiveRecordProjectId
                ? { businessType: "payment_request", businessId: "pay-a" }
                : null
            )
          },
          paymentRequest: {
            findUnique: jest.fn().mockResolvedValue(
              options.archiveRecordProjectId
                ? { id: "pay-a", projectId: options.archiveRecordProjectId }
                : null
            )
          },
          userPosition: { findMany: jest.fn().mockResolvedValue([]) },
          position: { findMany: jest.fn().mockResolvedValue([]) },
          projectMember: {
            findMany: jest.fn(async ({ where }: { where: { projectId?: string } }) =>
              where.projectId && options.actorProjectIds.includes(where.projectId)
                ? [{ positionKey: role }]
                : []
            )
          }
        },
        {
          get(target, key) {
            return key in target ? target[key as keyof typeof target] : emptyDelegate;
          }
        }
      );
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const service = new FileService(
        prisma as unknown as PrismaService,
        { record: jest.fn() } as unknown as AuditService,
        {} as unknown as PrivateFileStorage,
        { resolveFileDownloadAccess: jest.fn().mockResolvedValue("not_spot") } as never
      );
      return { service };
    }

    it("fails closed when a file belongs to Project B contractArchiveFile even if also linked in Project A ArchiveRecord", async () => {
      const { service } = buildAclFileService({
        contractProjectId: "project-B",
        archiveRecordProjectId: "project-A",
        actorProjectIds: ["project-A"],
        actorRole: "finance_director"
      });

      await expect(
        service.createDownloadTicket("target-file-b", {
          actorUserId: "attacker-project-a",
          downloadReason: "跨项目洗白尝试"
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("does not allow an unauthorized Project A reserve entry to preempt Project B legitimate contract archive download", async () => {
      const { service } = buildAclFileService({
        contractProjectId: "project-B",
        reserveProjectId: "project-A",
        actorProjectIds: ["project-B"],
        actorRole: "contract_director"
      });

      await expect(
        service.createDownloadTicket("target-file-b", {
          actorUserId: "director-project-b",
          downloadReason: "原项目合法下载"
        })
      ).resolves.toMatchObject({
        downloadUrl: expect.stringContaining("/files/target-file-b/download?")
      });
    });

    it("blocks forged templateKey, non-uploader files, inactive files, and already-bound files in recordPdfArchive", async () => {
      const makePaymentService = (opts: {
        file?: Record<string, unknown> | null;
        boundFileIds?: string[];
      }) => {
        const tx = {
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join("?") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
            if (sql.includes("receipt_non_receipt_file_binding")) {
              return (opts.boundFileIds ?? []).map((fileId) => ({ fileId }));
            }
            return [{ id: "file-1" }];
          }),
          paymentRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: "payment-1",
              code: "FK-2026-099",
              paidAmountCents: 10_000n
            })
          },
          financeRecord: {
            findMany: jest.fn().mockResolvedValue([{ amountCents: 10_000n }])
          },
          pdfDocument: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn()
          },
          archiveRecord: { create: jest.fn() },
          fileObject: {
            findUnique: jest.fn().mockResolvedValue(opts.file === undefined ? null : opts.file)
          },
          auditLog: { create: jest.fn() }
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
        };
        return {
          service: new PaymentRequestService(new PaymentAmountService(), prisma as never),
          tx
        };
      };

      // 1. Forged approval_form templateKey rejected before DB touch
      const forged = makePaymentService({});
      await expect(
        forged.service.recordPdfArchive("FK-2026-099", "finance-1", {
          fileId: "file-other-project",
          templateKey: "approval_form"
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      // 2. Non-uploader file rejected with 403
      const nonUploader = makePaymentService({
        file: {
          id: "file-other-project",
          storageStatus: "active",
          uploadedByUserId: "someone-else",
          contentSha256: "a".repeat(64)
        }
      });
      await expect(
        nonUploader.service.recordPdfArchive("FK-2026-099", "finance-1", {
          fileId: "file-other-project"
        })
      ).rejects.toBeInstanceOf(ForbiddenException);

      // 3. Inactive file rejected
      const inactive = makePaymentService({
        file: {
          id: "file-deleting",
          storageStatus: "deleting",
          uploadedByUserId: "finance-1",
          contentSha256: "a".repeat(64)
        }
      });
      await expect(
        inactive.service.recordPdfArchive("FK-2026-099", "finance-1", {
          fileId: "file-deleting"
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      // 4. Already-bound file rejected with 409
      const alreadyBound = makePaymentService({
        file: {
          id: "file-already-bound",
          storageStatus: "active",
          uploadedByUserId: "finance-1",
          contentSha256: "a".repeat(64)
        },
        boundFileIds: ["file-already-bound"]
      });
      await expect(
        alreadyBound.service.recordPdfArchive("FK-2026-099", "finance-1", {
          fileId: "file-already-bound"
        })
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("[P1] 4 file-binding endpoints & real DTO validation", () => {
    it("enforces class-validator whitelist DTOs on AffiliateClearingAuthority and ContractDocument", async () => {
      const pipe = createApiValidationPipe();

      // Rejects Prisma object injection on evidenceRef and unknown fields
      await expect(
        pipe.transform(
          {
            idempotencyKey: "k-1",
            expectedRevision: 0,
            contractSelectionRef: "c-1",
            effectiveFrom: "2026-08-01",
            evidenceRef: { not: "injected" },
            wageLines: [],
            guaranteeObligations: []
          },
          { type: "body", metatype: CreateAffiliateClearingAuthorityDto }
        )
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        pipe.transform(
          {
            idempotencyKey: "k-1",
            expectedRevision: 0,
            unexpectedField: "forged"
          },
          { type: "body", metatype: AuthorityLifecycleDto }
        )
      ).rejects.toBeInstanceOf(BadRequestException);

      // Rejects >30 attachmentFileIds and unknown fields on QueueContractDocumentDto
      await expect(
        pipe.transform(
          {
            purpose: "draft",
            attachmentFileIds: Array.from(
              { length: MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES + 1 },
              (_, i) => `file-${i}`
            )
          },
          { type: "body", metatype: QueueContractDocumentDto }
        )
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        pipe.transform(
          { purpose: "draft", extraForged: true },
          { type: "body", metatype: QueueContractDocumentDto }
        )
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects non-uploader and already-bound files in NecessaryExpenseReserveService.saveDraft while allowing same-draft re-save", async () => {
      const sha = "a".repeat(64);
      const makeReserveService = (opts: {
        uploadedByUserId: string;
        boundNonReserveIds?: string[];
        existingEntry?: {
          id: string;
          evidenceFileId: string;
          preparedByUserId: string;
          reserveId: string;
          status: string;
          draftRevision: number;
          entryKind: string;
          adjustsEntryId: string | null;
        };
      }) => {
        const tx = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join("?") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
            if (sql.includes("receipt_non_receipt_file_binding")) {
              return (opts.boundNonReserveIds ?? []).map((fileId) => ({ fileId }));
            }
            return [{ id: "locked" }];
          }),
          user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: "project-1" }])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_accountant" }])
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
              id: "assign-1",
              businessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工方",
              affiliateCreditCodeSnapshot: "91310000"
            })
          },
          fileObject: {
            findUnique: jest.fn().mockResolvedValue({
              id: "file-ev-1",
              contentSha256: sha,
              storageStatus: "active",
              uploadedByUserId: opts.uploadedByUserId
            })
          },
          projectNecessaryExpenseReserveCommandReceipt: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn()
          },
          projectNecessaryExpenseReserve: {
            findUnique: jest.fn().mockResolvedValue(
              opts.existingEntry
                ? (() => {
                    const idInfo = buildNecessaryExpenseReserveIdentity({
                      projectId: "project-1",
                      affiliateAssignmentId: "assign-1",
                      fundHolderKind: "construction_enterprise",
                      fundHolderId: "party-v1",
                      basisKind: "written_evidence",
                      basisBusinessIdOrEvidenceSha256: sha,
                      currencyCode: "CNY"
                    });
                    return {
                      id: opts.existingEntry.reserveId,
                      projectId: "project-1",
                      businessCode: "必要准备-归属校验",
                      affiliateAssignmentId: "assign-1",
                      fundHolderKind: "construction_enterprise",
                      fundHolderId: "party-v1",
                      reasonKind: "mandatory_closeout",
                      title: "项目收尾资料整理",
                      basisKind: "written_evidence",
                      basisBusinessIdOrEvidenceSha256: sha,
                      basisSummary: "书面证据说明",
                      economicIdentityKey: idInfo.economicIdentityKey,
                      sourceIdentityKey: idInfo.sourceIdentityKey
                    };
                  })()
                : null
            ),
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => data)
          },
          projectNecessaryExpenseReserveEntry: {
            findUnique: jest.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
              if (where.idempotencyKey) return null;
              if (opts.existingEntry && where.id === opts.existingEntry.id) {
                return {
                  ...opts.existingEntry,
                  reserve: { projectId: "project-1" },
                  replacements: []
                };
              }
              return null;
            }),
            findFirst: jest.fn().mockResolvedValue(null),
            aggregate: jest.fn().mockResolvedValue({ _max: { sequenceNo: 1 } }),
            create: jest.fn(),
            update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
              id: opts.existingEntry?.id ?? "entry-1",
              reserveId: opts.existingEntry?.reserveId ?? "reserve-1",
              sequenceNo: 1,
              draftRevision: 2,
              entryKind: "establish",
              adjustsEntryId: null,
              amountCents: 10000n,
              occurredAt: new Date("2026-08-10T00:00:00.000Z"),
              reason: "更新说明",
              evidenceLevel: "A",
              evidenceFileId: "file-ev-1",
              evidenceSha256: sha,
              status: "draft",
              fingerprint: "fp",
              preparedByUserId: "preparer-1",
              submittedByUserId: null,
              attestedByUserId: null,
              confirmedByUserId: null,
              confirmedAt: null,
              returnReason: null,
              ...data
            }))
          }
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
        };
        return new NecessaryExpenseReserveService(
          prisma as never,
          { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
          { record: jest.fn() } as never
        );
      };

      const baseCommand = {
        projectId: "project-1",
        businessCode: "必要准备-归属校验",
        affiliateAssignmentId: "assign-1",
        fundHolderKind: "construction_enterprise" as const,
        fundHolderId: "party-v1",
        reasonKind: "mandatory_closeout" as const,
        title: "项目收尾资料整理",
        basisKind: "written_evidence" as const,
        basisBusinessIdOrEvidenceSha256: sha,
        basisSummary: "书面证据说明",
        entryKind: "establish" as const,
        amountCents: "10000",
        occurredAt: "2026-08-10",
        reason: "必要费用准备依据说明",
        evidenceLevel: "A" as const,
        evidenceFileId: "file-ev-1",
        evidenceSha256: sha,
        idempotencyKey: "11111111-1111-4111-8111-111111111111"
      };

      // Non-uploader -> 403
      await expect(
        makeReserveService({ uploadedByUserId: "victim-uploader" }).saveDraft(baseCommand, {
          userId: "preparer-1"
        })
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Already bound to another business entity -> 409
      await expect(
        makeReserveService({
          uploadedByUserId: "preparer-1",
          boundNonReserveIds: ["file-ev-1"]
        }).saveDraft(baseCommand, { userId: "preparer-1" })
      ).rejects.toBeInstanceOf(ConflictException);

      // Re-saving same draft with same evidenceFileId -> allowed
      const resaveService = makeReserveService({
        uploadedByUserId: "preparer-1",
        existingEntry: {
          id: "entry-1",
          reserveId: "reserve-1",
          evidenceFileId: "file-ev-1",
          preparedByUserId: "preparer-1",
          status: "draft",
          draftRevision: 1,
          entryKind: "establish",
          adjustsEntryId: null
        }
      });
      await expect(
        resaveService.saveDraft(
          {
            ...baseCommand,
            reserveId: "reserve-1",
            entryId: "entry-1",
            expectedRevision: 1
          },
          { userId: "preparer-1" }
        )
      ).resolves.toMatchObject({ id: "entry-1", evidenceFileId: "file-ev-1" });
    });

    it("rejects non-string evidenceRef, non-uploader, and already-bound files in AffiliateClearingAuthorityService.createAuthority", async () => {
      const makeAuthorityService = (opts: {
        file?: Record<string, unknown> | null;
        boundIds?: string[];
      }) => {
        const tx = {
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join("?") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
            if (sql.includes("receipt_non_receipt_file_binding")) {
              return (opts.boundIds ?? []).map((fileId) => ({ fileId }));
            }
            return [{ id: "file-1" }];
          }),
          affiliateClearingAuthorityVersion: {
            findUnique: jest.fn().mockResolvedValue(null),
            findFirst: jest.fn().mockResolvedValue(null)
          },
          projectAffiliateCompanyContract: {
            findFirst: jest.fn().mockResolvedValue({
              id: "contract-1",
              projectId: "project-1",
              contractReference: "HT-1",
              contractName: "挂靠协议",
              affiliateAssignmentId: "assign-1",
              affiliateNameSnapshot: "挂靠企业",
              companyEntityNameSnapshot: "公司",
              companyEntityCreditCodeSnapshot: "9111"
            })
          },
          projectAffiliateAssignment: {
            findFirst: jest.fn().mockResolvedValue({
              id: "assign-1",
              projectId: "project-1",
              affiliateNameSnapshot: "挂靠企业",
              affiliateCreditCodeSnapshot: "9111"
            })
          },
          fileObject: {
            findFirst: jest.fn().mockResolvedValue(opts.file ?? null)
          }
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
        };
        const roles = {
          resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_accountant"])
        };
        const selectionRefs = {
          verify: jest.fn().mockReturnValue({
            actorUserId: "actor-1",
            subjectId: "contract-1",
            subjectFingerprint: "fp",
            kind: "contract",
            expectedVersion: 0
          })
        };
        const svc = new AffiliateClearingAuthorityService(
          prisma as never,
          roles as never,
          selectionRefs as never,
          { record: jest.fn() } as never
        );
        jest
          .spyOn(svc as unknown as { findContractBySelection: () => Promise<unknown> }, "findContractBySelection")
          .mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractReference: "HT-1",
            contractName: "挂靠协议",
            affiliateAssignmentId: "assign-1",
            affiliateNameSnapshot: "挂靠企业",
            companyEntityNameSnapshot: "公司",
            companyEntityCreditCodeSnapshot: "9111"
          });
        return svc;
      };

      const baseInput = {
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        expectedRevision: 0,
        contractSelectionRef: "ref-1",
        effectiveFrom: "2026-08-01",
        evidenceRef: "file-1",
        wageLines: [],
        guaranteeObligations: [
          {
            selectionRef: "g-1",
            baseAmountCents: "10000",
            calculationMode: "FIXED_AMOUNT" as const,
            fixedAmountCents: "10000",
            returnCondition: "完工返还"
          }
        ]
      };

      // Non-string evidenceRef (object injection) -> 400
      await expect(
        makeAuthorityService({}).createAuthority("actor-1", {
          ...baseInput,
          evidenceRef: { not: "x" } as unknown as string
        })
      ).rejects.toBeInstanceOf(BadRequestException);

      // Non-uploader -> 403
      await expect(
        makeAuthorityService({
          file: {
            id: "file-1",
            storageStatus: "active",
            uploadedByUserId: "other-user",
            contentSha256: "b".repeat(64)
          }
        }).createAuthority("actor-1", baseInput)
      ).rejects.toBeInstanceOf(ForbiddenException);

      // Already bound -> 409
      await expect(
        makeAuthorityService({
          file: {
            id: "file-1",
            storageStatus: "active",
            uploadedByUserId: "actor-1",
            contentSha256: "b".repeat(64)
          },
          boundIds: ["file-1"]
        }).createAuthority("actor-1", baseInput)
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("enforces attachment limit and contract draft binding check in ContractDocumentService.queue", async () => {
      const files = {
        assertCanBindContractDraftAttachments: jest
          .fn()
          .mockRejectedValue(new ConflictException("该文件已绑定其他业务记录")),
        assertCanDownloadFile: jest.fn()
      };
      const service = new ContractDocumentService(
        { $transaction: jest.fn() } as never,
        files as never,
        { record: jest.fn() } as never
      );

      // >30 attachments rejected before entering transaction
      await expect(
        service.queue("version-1", "owner-1", {
          layoutTemplateVersionId: "layout-1",
          purpose: "draft",
          attachmentFileIds: Array.from(
            { length: MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES + 1 },
            (_, i) => `file-${i}`
          )
        })
      ).rejects.toThrow(`最多附带 ${MAX_CONTRACT_DOCUMENT_ATTACHMENT_FILES} 个附件`);
    });

    it("blocks non-uploader, inactive, and already-bound sourceFileId in HistoryExpenseService.createBatch", async () => {
      const makeHistoryService = (opts: {
        file?: Record<string, unknown> | null;
        boundIds?: string[];
      }) => {
        const tx = {
          $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
            const sql = query.strings?.join("?") ?? "";
            if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
            if (sql.includes("receipt_non_receipt_file_binding")) {
              return (opts.boundIds ?? []).map((fileId) => ({ fileId }));
            }
            return [{ id: "project-1" }];
          }),
          fileObject: {
            findUnique: jest.fn().mockResolvedValue(opts.file ?? null)
          },
          operatingTakeoverBatch: { create: jest.fn() }
        };
        const prisma = {
          project: {
            findUnique: jest.fn().mockResolvedValue({
              id: "project-1",
              isActive: true,
              operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
            })
          },
          operatingTakeoverBatch: {
            findFirst: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([])
          },
          operatingTakeoverRow: { findMany: jest.fn().mockResolvedValue([]) },
          fileObject: { findUnique: jest.fn() },
          $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
        };
        const service = new HistoryExpenseService(
          prisma as never,
          { effectiveRoleKeys: jest.fn().mockResolvedValue(["comprehensive_director"]) } as never,
          { record: jest.fn() } as never,
          {} as never
        );
        return { service, prisma, tx };
      };

      const validRow = {
        values: {
          businessRef: "历史费用-001",
          occurredAt: "2026-07-01",
          amountYuan: "1200.00",
          purpose: "项目部临时用工",
          costCategoryCode: "crew_and_labor",
          paymentStatus: "paid",
          paidAmountYuan: "1200.00",
          payerCompanyName: "承担公司A",
          payeeName: "劳务队",
          costBearingCompanyName: "承担公司A",
          sourceDescription: "历史凭证"
        }
      };

      // Non-uploader -> 403 (and pre-tx prisma.fileObject.findUnique is NEVER called to leak filename!)
      const nonUploader = makeHistoryService({
        file: {
          id: "victim-file",
          originalName: "机密薪资.pdf",
          storageStatus: "active",
          uploadedByUserId: "victim-user",
          contentSha256: "a".repeat(64)
        }
      });
      await expect(
        nonUploader.service.createBatch("project-1", "actor-1", {
          sourceFileId: "victim-file",
          rows: [validRow]
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(nonUploader.prisma.fileObject.findUnique).not.toHaveBeenCalled();

      // Already bound -> 400
      const bound = makeHistoryService({
        file: {
          id: "bound-file",
          originalName: "已绑定.pdf",
          storageStatus: "active",
          uploadedByUserId: "actor-1",
          contentSha256: "a".repeat(64)
        },
        boundIds: ["bound-file"]
      });
      await expect(
        bound.service.createBatch("project-1", "actor-1", {
          sourceFileId: "bound-file",
          rows: [validRow]
        })
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("[顶格 P1] execute-contract-draft-retention.cjs excludes userFormDraftAttachment", () => {
    it("treats active UserFormDraftAttachment fileIds as bound so COS originals are never deleted", async () => {
      jest.mock(
        "../../dist/file/file-business-binding",
        () => jest.requireActual("./file-business-binding"),
        { virtual: true }
      );
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const retentionScript = require("../../scripts/execute-contract-draft-retention.cjs") as {
        businessBindingIds: (tx: unknown, ids: string[]) => Promise<Set<string>>;
      };

      const tx = {
        $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
          const sql = query.strings?.join("?") ?? "";
          if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
          if (sql.includes("receipt_non_receipt_file_binding")) return [];
          return [{ lockResult: "" }];
        }),
        spotProcurementReceiptPhoto: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        userFormDraftAttachment: {
          findMany: jest.fn().mockResolvedValue([{ fileId: "personal-draft-file-1" }])
        }
      };

      const bound = await retentionScript.businessBindingIds(tx, [
        "personal-draft-file-1",
        "truly-orphan-file-2"
      ]);

      expect(tx.userFormDraftAttachment.findMany).toHaveBeenCalledWith({
        where: { fileId: { in: ["personal-draft-file-1", "truly-orphan-file-2"] } },
        select: { fileId: true }
      });
      expect(bound.has("personal-draft-file-1")).toBe(true);
      expect(bound.has("truly-orphan-file-2")).toBe(false);
    });
  });
});
