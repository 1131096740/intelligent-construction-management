import { ForbiddenException, BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { readContractV2LifecycleContext } from "./contract-v2-lifecycle-context";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import { contractCounterpartyScanObjectPrefix, contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

async function buildFixture(options: { handlerIsDirector: boolean }) {
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdf = Buffer.from(await doc.save());
  const date = new Date("2026-12-08T03:00:00.000Z");

  const contractId = randomUUID();
  const versionId = randomUUID();
  const roundId = randomUUID();
  const sealTaskId = randomUUID();
  const bodyPdfId = randomUUID();
  const partyBScanId = randomUUID();
  const signedPdfId = randomUUID();

  const files = new Map<string, {
    id: string; mimeType: string; originalName: string; objectKey: string;
    storageStatus: string; sizeBytes: number; contentSha256: string; uploadedByUserId: string; buffer: Buffer;
  }>([
    [bodyPdfId, { id: bodyPdfId, mimeType: "application/pdf", originalName: "正文.pdf", objectKey: `${contractRichBodyObjectPrefix(versionId)}body.pdf`, storageStatus: "active", sizeBytes: pdf.length, contentSha256: sha(pdf), uploadedByUserId: "handler", buffer: pdf }],
    [partyBScanId, { id: partyBScanId, mimeType: "application/pdf", originalName: "乙方盖章.pdf", objectKey: `${contractCounterpartyScanObjectPrefix(versionId)}b.pdf`, storageStatus: "active", sizeBytes: pdf.length, contentSha256: sha(pdf), uploadedByUserId: "handler", buffer: pdf }],
    [signedPdfId, { id: signedPdfId, mimeType: "application/pdf", originalName: "双方签章.pdf", objectKey: `uploads/${signedPdfId}.pdf`, storageStatus: "active", sizeBytes: pdf.length, contentSha256: sha(pdf), uploadedByUserId: "handler", buffer: pdf }]
  ]);

  const fingerprint = sha(pdf);
  const company = { id: "company-v1", companyEntityId: "company", projectParticipatingCompanyId: "participant-1", name: "测试公司" };
  const project = { id: "project-1", isActive: true, name: "测试项目", operatingLedgerEffectiveDate: null };
  const participant = { id: "participant-1", projectId: project.id, companyEntityId: "company", companyEntityVersionId: "company-v1", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null };
  const contract = { id: contractId, projectId: project.id, code: "HT-515-001", ownerUserId: "handler", voidedAt: null, updatedAt: date, name: "双人复核测试合同", counterparty: "乙单位", contractTypeKey: "material_purchase", source: "system" };
  const version: Record<string, unknown> = {
    id: versionId, contractId, status: "seal_approved_pending_archive", numericProtocolVersion: 2, versionNo: 1,
    changeType: "original", supersedesVersionId: null, signingSubjectType: "our_company",
    companyEntityIdSnapshot: "company", companyEntityVersionId: "company-v1",
    draftRevision: 2, documentContentRevision: 2, documentContentFingerprint: fingerprint,
    amountCents: null, amountYuan: new Prisma.Decimal("1000.0000"), amountLimitType: "capped",
    pricingNature: "fixed_total", amountSource: "manual", effectiveAt: null, updatedAt: date,
    draftData: {
      richBodyDocument: {
        schemaVersion: 1, templateKey: "material_purchase", title: "双人复核测试合同", html: "<p>测试正文</p>", plainTextExcerpt: "测试正文",
        sourceFormSha256: fingerprint, contentSha256: fingerprint, revision: 2,
        pdfFileId: bodyPdfId, pdfSha256: sha(pdf), pdfSizeBytes: pdf.length, pdfFileName: "正文.pdf",
        generatedAt: date.toISOString(), updatedAt: date.toISOString(), updatedByUserId: "handler"
      }
    }
  };
  const parties = [{ id: "party-b", contractVersionId: versionId, roleKey: "party_b", displayOrder: 0, businessPartyVersionId: null, snapshot: { name: "乙单位" } }];
  const submissionSnapshot = {
    submissionProtocolVersion: 2,
    contractVersionId: versionId,
    draftRevision: 2,
    documentContentRevision: 2,
    documentContentFingerprint: fingerprint,
    bodySource: "rich_html_pdf",
    draftData: version.draftData,
    signingIdentity: { relationship: "inside", company },
    parties: [{ id: "party-b", roleKey: "party_b", displayOrder: 0, businessPartyVersionId: null, snapshot: { name: "乙单位" } }],
    files: [{ fileId: bodyPdfId, mimeType: "application/pdf", sizeBytes: pdf.length, contentSha256: sha(pdf) }],
    counterpartySignedFiles: [{ fileId: partyBScanId, displayOrder: 0, mimeType: "application/pdf", sizeBytes: pdf.length, contentSha256: sha(pdf), originalName: "乙方盖章.pdf" }],
    paymentTerms: null,
    taxFacts: null,
    businessTemplateVersionId: null,
    layoutTemplateVersionId: null,
    sourceSha256: null,
    generatedDocumentId: null
  };
  const round = {
    id: roundId, businessType: "contract_version", flowType: "contract.approve", businessId: versionId,
    applicantUserId: "handler", status: "approved",
    frozenNodes: [{ protocolVersion: 1, executionMode: "parallel", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: ["contract_director"], submissionSnapshot }]
  };
  const task = {
    id: sealTaskId, contractVersionId: versionId, approvalInstanceId: roundId,
    handlerUserId: "handler", status: "completed", approvedAt: date, approvedByUserId: "director-1",
    completedAt: date, completedByUserId: "comp-1"
  };

  let archiveRecord: Record<string, unknown> | null = null;
  const archiveEvidence: Array<Record<string, unknown>> = [];
  const reviewRows: Array<Record<string, unknown>> = [];
  const auditRows: Array<Record<string, unknown>> = [];

  const globalDirectors = new Set<string>(options.handlerIsDirector ? ["handler", "director-1"] : ["director-1"]);
  const projectStaff = new Set<string>(options.handlerIsDirector ? [] : ["handler", "other-staff"]);

  const tx = {
    $queryRaw: jest.fn(async (sql: Prisma.Sql) =>
      sql.text.includes("pg_try_advisory_xact_lock") ? [{ acquired: true }] : []
    ),
    contract: {
      findUnique: jest.fn(async () => contract),
      findUniqueOrThrow: jest.fn(async () => contract)
    },
    contractVersion: {
      findUnique: jest.fn(async () => version),
      findUniqueOrThrow: jest.fn(async () => version),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(version, data))
    },
    project: {
      findUnique: jest.fn(async () => project),
      findUniqueOrThrow: jest.fn(async () => project)
    },
    projectParticipatingCompany: { findUnique: jest.fn(async () => participant) },
    contractPartySnapshot: { findMany: jest.fn(async () => parties) },
    contractDraftAttachment: { findMany: jest.fn(async () => [{ fileId: partyBScanId, slotKey: "counterparty_signed", displayOrder: 0 }]) },
    approvalInstance: { findUnique: jest.fn(async () => round) },
    contractSealTask: {
      findUnique: jest.fn(async () => task),
      findMany: jest.fn(async () => [task])
    },
    contractEconomicReview: { findMany: jest.fn(async () => []) },
    paymentTermsVersion: { updateMany: jest.fn(async () => ({ count: 1 })) },
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: where.id, isActive: true })),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id, name: id })))
    },
    position: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
        where.key === "contract_director" ? { id: "pos-cd", key: "contract_director" } : null
      )
    },
    userPosition: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string; positionId: string; projectId: null } }) =>
        where.positionId === "pos-cd" && globalDirectors.has(where.userId) ? { id: `up-${where.userId}` } : null
      )
    },
    projectMember: {
      findFirst: jest.fn(async ({ where }: { where: { userId: string; positionKey: string } }) =>
        where.positionKey === "contract_staff" && projectStaff.has(where.userId) ? { id: `pm-${where.userId}` } : null
      )
    },
    fileObject: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id)!),
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.flatMap(id => files.get(id) ?? []))
    },
    contractArchiveFile: {
      count: jest.fn(async () => (archiveRecord ? 1 : 0)),
      findUnique: jest.fn(async ({ where }: { where: { idempotencyKey?: string } }) =>
        archiveRecord && (!where.idempotencyKey || archiveRecord.idempotencyKey === where.idempotencyKey) ? archiveRecord : null
      ),
      findFirst: jest.fn(async () => archiveRecord),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        archiveRecord = {
          ...data,
          authoritySha256: "b".repeat(64),
          fileManifestSha256: "c".repeat(64),
          authoritySnapshot: { ...(data.authoritySnapshot as Record<string, unknown>), sourceBasisSha256: "d".repeat(64) }
        };
        return archiveRecord;
      })
    },
    contractArchiveEvidenceFile: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { archiveEvidence.push(data); return data; }),
      findMany: jest.fn(async () => archiveEvidence)
    },
    contractV2ArchiveReview: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => reviewRows.find(row => row.id === where.id) ?? null),
      findFirst: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
        [...reviewRows].reverse().find(row =>
          (!where?.contractVersionId || row.contractVersionId === where.contractVersionId) &&
          (!where?.status || row.status === where.status)
        ) ?? null
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: randomUUID(), createdAt: date, updatedAt: date, reviewedByUserId: null, reviewedAt: null, returnReason: null, archiveFileId: null, ...data };
        reviewRows.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = reviewRows.find(item => item.id === where.id);
        if (row) Object.assign(row, data, { updatedAt: date });
        return row;
      })
    }
  };

  const prisma = { ...tx, $transaction: async <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  const fileService = {
    assertCanAttachUnlinkedFile: jest.fn(async () => undefined),
    getFileBuffer: jest.fn(async (id: string) => ({ file: files.get(id)!, buffer: files.get(id)!.buffer }))
  };
  const audit = { record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => { auditRows.push(entry); }) };
  const service = new ContractV2ArchiveService(prisma as never, fileService as never, audit as never, new ContractVersionActivationService());

  return {
    tx, contract, version, roundId, sealTaskId, fingerprint, signedPdfId,
    reviewRows, auditRows, service,
    coordinates: {
      expectedApprovalInstanceId: roundId,
      expectedSealTaskId: sealTaskId,
      documentContentRevision: 2,
      documentContentFingerprint: fingerprint
    }
  };
}

describe("ContractV2ArchiveService dual-control matrix (#515-B2)", () => {
  it("blocks ordinary contract_staff from 1-step archive and enforces director confirmation/return cycle", async () => {
    const f = await buildFixture({ handlerIsDirector: false });

    // 1. Ordinary contract_staff cannot direct-archive
    await expect(f.service.archive(f.version.id as string, "handler", {
      ...f.coordinates,
      archiveProtocolVersion: 2,
      archiveSource: "generated_approval",
      idempotencyKey: randomUUID(),
      fileIds: [f.signedPdfId],
      confirmedMatchingSignedDocument: true
    })).rejects.toThrow(ForbiddenException);

    // 2. Non-handler (director-1, other-staff, super_admin) cannot upload/submit
    for (const outsider of ["director-1", "other-staff", "super_admin"]) {
      await expect(f.service.submitForDirectorConfirm(f.version.id as string, outsider, {
        ...f.coordinates,
        fileIds: [f.signedPdfId],
        confirmedMatchingSignedDocument: true
      })).rejects.toThrow(ForbiddenException);
    }

    // 3. Handler submits for director confirmation
    const submitted = await f.service.submitForDirectorConfirm(f.version.id as string, "handler", {
      ...f.coordinates,
      fileIds: [f.signedPdfId],
      confirmedMatchingSignedDocument: true
    });
    expect(submitted.status).toBe("pending_confirm");

    // Duplicate submission while pending is blocked
    await expect(f.service.submitForDirectorConfirm(f.version.id as string, "handler", {
      ...f.coordinates,
      fileIds: [f.signedPdfId],
      confirmedMatchingSignedDocument: true
    })).rejects.toThrow(ConflictException);

    // 4. Handler, other-staff, and super_admin cannot confirm or return
    for (const nonDirector of ["handler", "other-staff", "super_admin"]) {
      await expect(f.service.confirmSubmission(f.version.id as string, submitted.reviewId, nonDirector, {
        idempotencyKey: randomUUID(),
        confirmedMatchingSignedDocument: true
      })).rejects.toThrow(ForbiddenException);
      await expect(f.service.returnSubmission(f.version.id as string, submitted.reviewId, nonDirector, {
        reason: "无权退回"
      })).rejects.toThrow(ForbiddenException);
    }

    // Empty return reason rejected
    await expect(f.service.returnSubmission(f.version.id as string, submitted.reviewId, "director-1", {
      reason: "   "
    })).rejects.toThrow(BadRequestException);

    // 5. Director returns -> staff re-submits -> director confirms
    await f.service.returnSubmission(f.version.id as string, submitted.reviewId, "director-1", { reason: "签章漏页" });
    await expect(f.service.confirmSubmission(f.version.id as string, submitted.reviewId, "director-1", {
      idempotencyKey: randomUUID(),
      confirmedMatchingSignedDocument: true
    })).rejects.toThrow(ConflictException);

    const resubmitted = await f.service.submitForDirectorConfirm(f.version.id as string, "handler", {
      ...f.coordinates,
      fileIds: [f.signedPdfId],
      confirmedMatchingSignedDocument: true
    });
    const confirmed = await f.service.confirmSubmission(f.version.id as string, resubmitted.reviewId, "director-1", {
      idempotencyKey: randomUUID(),
      confirmedMatchingSignedDocument: true
    });
    expect(confirmed).toMatchObject({ status: "effective", fileIds: [f.signedPdfId] });
    expect(f.version.status).toBe("effective");
    expect(f.auditRows.some(row => row.action === "contract.archive.confirm" && row.actorUserId === "director-1")).toBe(true);
    expect(f.auditRows.some(row => row.action === "contract.archive.complete" && row.actorUserId === "director-1")).toBe(true);
  });

  it("allows 1-step self-confirm ONLY when the frozen handler IS currently an active contract_director", async () => {
    const f = await buildFixture({ handlerIsDirector: true });
    const ctx = await readContractV2LifecycleContext(f.tx as never, f.contract as never, f.version as never, "handler", false);
    expect(ctx).toMatchObject({
      status: "ready",
      state: "pending_archive",
      archiveMode: "direct_self_confirm",
      archiveAction: { eligible: true, enabled: true },
      submitArchiveAction: { eligible: false, enabled: false }
    });

    // Another contract_director (not the handler) and super_admin still cannot direct-archive
    for (const other of ["director-1", "super_admin"]) {
      await expect(f.service.archive(f.version.id as string, other, {
        ...f.coordinates,
        archiveProtocolVersion: 2,
        archiveSource: "generated_approval",
        idempotencyKey: randomUUID(),
        fileIds: [f.signedPdfId],
        confirmedMatchingSignedDocument: true
      })).rejects.toThrow(ForbiddenException);
    }

    const res = await f.service.archive(f.version.id as string, "handler", {
      ...f.coordinates,
      archiveProtocolVersion: 2,
      archiveSource: "generated_approval",
      idempotencyKey: randomUUID(),
      fileIds: [f.signedPdfId],
      confirmedMatchingSignedDocument: true
    });
    expect(res).toMatchObject({ status: "effective", fileIds: [f.signedPdfId] });
    expect(f.version.status).toBe("effective");
  });
});
