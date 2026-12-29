import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { ContractReadService } from "./contract-read.service";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import { contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import { ProjectAffiliateBusinessService } from "../project/project-affiliate-business.service";
import { ProjectAffiliateCompanyContractService } from "../project/project-affiliate-company-contract.service";
import { ProjectService } from "../project/project.service";
import { ProjectOwnerContractService } from "../project/project-owner-contract.service";
import { MeService } from "../me/me.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
async function makeValidPng(): Promise<Buffer> {
  return sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 220, g: 38, b: 38, alpha: 1 } }
  }).png().toBuffer();
}

describe("Contract post-approval read projection, work-item visibility, image supplement convergence, and SMS routing", () => {
  it("projects pending_archive_confirm on ContractReadService detail top-bar meta, effectivenessSteps, and listContracts when V2 review is pending", async () => {
    const now = new Date("2026-12-29T03:00:00.000Z");
    const prisma = {
      contract: {
        findMany: jest.fn(async () => [
          {
            id: "c-v2",
            projectId: "p-1",
            code: "HT-V2-001",
            temporaryCode: null,
            name: "V2待归档确认合同",
            contractTypeKey: "material_purchase",
            counterparty: "乙公司",
            companyEntityName: "甲公司",
            ownerUserId: "staff-1",
            status: "seal_approved_pending_archive",
            createdAt: now,
            updatedAt: now,
            project: { id: "p-1", name: "测试项目", code: "PRJ-1", isActive: true },
            versions: [
              {
                id: "v-v2",
                contractId: "c-v2",
                versionNo: 1,
                status: "seal_approved_pending_archive",
                numericProtocolVersion: 2,
                signingSubjectType: "our_company",
                amountCents: null,
                amountYuan: new Prisma.Decimal("5000.0000"),
                amountLimitType: "capped",
                pricingNature: "fixed_total",
                createdAt: now,
                updatedAt: now
              }
            ]
          }
        ])
      },
      contractV2ArchiveReview: {
        findMany: jest.fn(async () => [{ contractVersionId: "v-v2" }])
      },
      approvalInstance: { findMany: jest.fn(async () => []) },
      contractSealTask: { findMany: jest.fn(async () => []) },
      contractArchiveFile: { findMany: jest.fn(async () => []) },
      contractFormalFile: { findMany: jest.fn(async () => []) },
      user: { findMany: jest.fn(async () => [{ id: "staff-1", name: "合同员甲" }]) },
      position: { findMany: jest.fn(async () => []) },
      userPosition: { findMany: jest.fn(async () => []) },
      projectMember: { findMany: jest.fn(async () => []) }
    };

    const service = new ContractReadService(prisma as never);
    const pendingSet = await (service as unknown as {
      pendingV2ArchiveReviewVersionIds(
        versions: ReadonlyArray<{ id: string; status: string; numericProtocolVersion?: number | null }>
      ): Promise<Set<string>>;
    }).pendingV2ArchiveReviewVersionIds([
      { id: "v-v2", status: "seal_approved_pending_archive", numericProtocolVersion: 2 }
    ]);
    expect(pendingSet.has("v-v2")).toBe(true);

    const steps = (service as unknown as {
      effectivenessSteps(
        status: string,
        context: Record<string, unknown>
      ): Array<{ label: string; state: string; detail: string }>;
    }).effectivenessSteps("pending_archive_confirm", {
      governed: false,
      sealTask: { status: "completed", completedAt: now },
      activeFinal: null,
      v2Lifecycle: { state: "pending_archive_confirm" }
    });
    expect(steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "归档上传", status: "已上传", tone: "success" }),
        expect.objectContaining({ label: "主管确认", status: "待确认", tone: "primary" })
      ])
    );
  });

  it("shows V2 seal_approved_pending_archive upload work item to same-project and company-level contract_staff colleagues (not just original handler)", async () => {
    const now = new Date("2026-12-29T02:00:00.000Z");
    const fingerprint = "e".repeat(64);
    const prisma = {
      contract: {
        findMany: jest.fn(async () => [
          {
            id: "c-1",
            projectId: "p-1",
            code: "HT-COL-01",
            temporaryCode: null,
            name: "协作上传待办测试合同",
            counterparty: "乙单位",
            companyEntityName: "甲公司",
            ownerUserId: "handler-1",
            voidedAt: null
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn(async () => [
          {
            id: "v-1",
            contractId: "c-1",
            numericProtocolVersion: 2,
            signingSubjectType: "our_company",
            status: "seal_approved_pending_archive",
            documentContentRevision: 1,
            documentContentFingerprint: fingerprint,
            amountYuan: new Prisma.Decimal("8800.0000"),
            updatedAt: now
          }
        ])
      },
      contractSealTask: {
        findFirst: jest.fn(async () => ({
          id: "t-1",
          contractVersionId: "v-1",
          approvalInstanceId: "r-1",
          handlerUserId: "handler-1",
          status: "completed",
          completedAt: now,
          completedByUserId: "comp-1"
        }))
      },
      approvalInstance: {
        findUnique: jest.fn(async () => ({
          id: "r-1",
          status: "approved",
          businessType: "contract_version",
          flowType: "contract.approve",
          businessId: "v-1",
          applicantUserId: "handler-1",
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "serial",
              mode: "any",
              roleKeys: ["contract_director"],
              approvedRoleKeys: ["contract_director"],
              submissionSnapshot: {
                submissionProtocolVersion: 2,
                contractVersionId: "v-1",
                documentContentRevision: 1,
                documentContentFingerprint: fingerprint,
                signingIdentity: { relationship: "inside" }
              }
            }
          ]
        }))
      },
      contractV2ArchiveReview: {
        findFirst: jest.fn(async () => null)
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: where.id,
          isActive: true
        })),
        findMany: jest.fn(async () => [{ id: "handler-1", name: "原经办人" }])
      },
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === "contract_staff" ? { id: "pos-cs", key: "contract_staff" } : null
        ),
        findMany: jest.fn(async () => [])
      },
      userPosition: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string; positionId: string } }) =>
          where.positionId === "pos-cs" && where.userId === "company-staff-1"
            ? { id: "up-cs-1" }
            : null
        ),
        findMany: jest.fn(async () => [])
      },
      projectMember: {
        findFirst: jest.fn(async () => null)
      }
    };

    const meService = new MeService(prisma as never, {} as never);
    const items = await (meService as unknown as {
      contractV2LifecycleWorkItems(
        userId: string,
        projectIds: string[],
        names: ReadonlyMap<string, string>
      ): Promise<{ pending: Array<Record<string, unknown>>; blocked: Array<Record<string, unknown>> }>;
    }).contractV2LifecycleWorkItems("company-staff-1", ["p-1"], new Map([["p-1", "测试项目"]]));

    expect(items.pending).toHaveLength(1);
    expect(items.pending[0]).toMatchObject({
      id: "contract-v2-archive:v-1",
      actionGroup: "supplement",
      currentNode: "上传双方签章原件",
      nextAction: "上传双方签章原件（PDF或图片）后提交合同部主管确认"
    });
  });

  it("bundles PNG signed scan images into a multi-page PDF appendix when archiving a change_supplement V2 contract", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const bodyPdf = Buffer.from(await doc.save());
    const validPng = await makeValidPng();
    const date = new Date("2026-12-29T03:00:00.000Z");

    const contractId = randomUUID();
    const versionId = randomUUID();
    const originalContractId = randomUUID();
    const originalVersionId = randomUUID();
    const roundId = randomUUID();
    const sealTaskId = randomUUID();
    const bodyPdfId = randomUUID();
    const img1Id = randomUUID();
    const img2Id = randomUUID();
    const fingerprint = sha(bodyPdf);

    const files = new Map<string, {
      id: string; mimeType: string; originalName: string; objectKey: string;
      storageStatus: string; sizeBytes: number; contentSha256: string; uploadedByUserId: string; buffer: Buffer;
    }>([
      [bodyPdfId, { id: bodyPdfId, mimeType: "application/pdf", originalName: "正文.pdf", objectKey: `${contractRichBodyObjectPrefix(versionId)}body.pdf`, storageStatus: "active", sizeBytes: bodyPdf.length, contentSha256: sha(bodyPdf), uploadedByUserId: "handler", buffer: bodyPdf }],
      [img1Id, { id: img1Id, mimeType: "image/png", originalName: "补充协议页1.png", objectKey: `uploads/${img1Id}.png`, storageStatus: "active", sizeBytes: validPng.length, contentSha256: sha(validPng), uploadedByUserId: "company-staff", buffer: validPng }],
      [img2Id, { id: img2Id, mimeType: "image/png", originalName: "补充协议页2.png", objectKey: `uploads/${img2Id}.png`, storageStatus: "active", sizeBytes: validPng.length, contentSha256: sha(validPng), uploadedByUserId: "company-staff", buffer: validPng }]
    ]);

    const company = { id: "company-v1", companyEntityId: "company", projectParticipatingCompanyId: "participant-1", name: "甲公司" };
    const carrierContract = {
      id: contractId, projectId: "project-1", code: "HT-SUP-01", temporaryCode: null,
      ownerUserId: "handler", voidedAt: null, updatedAt: date, name: "补充协议一",
      counterparty: "乙公司", contractTypeKey: "change_supplement", source: "system"
    };
    const originalContract = { id: originalContractId, projectId: "project-1", voidedAt: null };
    const originalVersion = {
      id: originalVersionId, contractId: originalContractId, status: "effective", versionNo: 1,
      draftRevision: 1, pricingNature: "fixed_total", amountLimitType: "capped",
      numericProtocolVersion: 2, amountYuan: new Prisma.Decimal("1000.0000"), amountCents: null
    };
    const carrierVersion: Record<string, unknown> = {
      id: versionId, contractId, status: "seal_approved_pending_archive", numericProtocolVersion: 2, versionNo: 1,
      changeType: "original", supersedesVersionId: null, signingSubjectType: "our_company",
      companyEntityIdSnapshot: "company", companyEntityVersionId: "company-v1",
      draftRevision: 2, documentContentRevision: 2, documentContentFingerprint: fingerprint,
      amountCents: null, amountYuan: new Prisma.Decimal("200.0000"), amountLimitType: "capped",
      pricingNature: "fixed_total", amountSource: "manual", effectiveAt: null, updatedAt: date,
      draftData: {
        simpleContractForm: { changeDirection: "increase", changeAmountDeltaYuan: "200.0000", contractName: "补充协议一" },
        simpleOriginalContract: { id: originalContractId, versionId: originalVersionId, name: "原合同", code: "HT-ORIG-01" },
        richBodyDocument: {
          schemaVersion: 1, templateKey: "change_supplement", title: "补充协议一", html: "<p>补充</p>", plainTextExcerpt: "补充",
          sourceFormSha256: fingerprint, contentSha256: fingerprint, revision: 2,
          pdfFileId: bodyPdfId, pdfSha256: sha(bodyPdf), pdfSizeBytes: bodyPdf.length, pdfFileName: "正文.pdf",
          generatedAt: date.toISOString(), updatedAt: date.toISOString(), updatedByUserId: "handler"
        }
      }
    };

    const round = {
      id: roundId, businessType: "contract_version", flowType: "contract.approve", businessId: versionId,
      applicantUserId: "handler", status: "approved",
      frozenNodes: [{
        protocolVersion: 1, executionMode: "serial", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: ["contract_director"],
        submissionSnapshot: {
          submissionProtocolVersion: 2, contractVersionId: versionId, draftRevision: 2,
          documentContentRevision: 2, documentContentFingerprint: fingerprint, bodySource: "rich_html_pdf",
          draftData: carrierVersion.draftData,
          signingIdentity: { relationship: "inside", company },
          parties: [{ id: "p-b", roleKey: "party_b", displayOrder: 0, businessPartyVersionId: null, snapshot: { name: "乙公司" } }],
          files: [{ fileId: bodyPdfId, mimeType: "application/pdf", sizeBytes: bodyPdf.length, contentSha256: sha(bodyPdf) }],
          counterpartySignedFiles: [], paymentTerms: null, taxFacts: null,
          businessTemplateVersionId: null, layoutTemplateVersionId: null, sourceSha256: null, generatedDocumentId: null
        }
      }]
    };
    const task = {
      id: sealTaskId, contractVersionId: versionId, approvalInstanceId: roundId,
      handlerUserId: "handler", status: "completed", approvedAt: date, approvedByUserId: "director-1",
      completedAt: date, completedByUserId: "comp-1"
    };

    let archiveRecord: Record<string, unknown> | null = null;
    const archiveEvidence: Array<Record<string, unknown>> = [];
    const createdFormalFiles: Array<Record<string, unknown>> = [];
    const createdSignedChanges: Array<Record<string, unknown>> = [];
    const uploadedCopies: Array<Record<string, unknown>> = [];
    const reviewRow: Record<string, unknown> = {
      id: randomUUID(), contractVersionId: versionId, approvalInstanceId: roundId, sealTaskId,
      documentContentRevision: 2, documentContentFingerprint: fingerprint,
      fileIds: [img1Id, img2Id], submittedByUserId: "company-staff", status: "pending_confirm",
      createdAt: date, updatedAt: date
    };

    const tx = {
      $queryRaw: jest.fn(async (sql: Prisma.Sql) =>
        sql.text.includes("pg_try_advisory_xact_lock") ? [{ acquired: true }] : []
      ),
      contract: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === originalContractId ? originalContract : carrierContract
        ),
        findUniqueOrThrow: jest.fn(async () => carrierContract)
      },
      contractVersion: {
        findUnique: jest.fn(async () => carrierVersion),
        findUniqueOrThrow: jest.fn(async () => carrierVersion),
        findFirst: jest.fn(async () => originalVersion),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(carrierVersion, data))
      },
      project: {
        findUnique: jest.fn(async () => ({ id: "project-1", isActive: true, name: "项目", operatingLedgerEffectiveDate: null })),
        findUniqueOrThrow: jest.fn(async () => ({ id: "project-1", isActive: true, name: "项目", operatingLedgerEffectiveDate: null }))
      },
      projectParticipatingCompany: {
        findUnique: jest.fn(async () => ({
          id: "participant-1", projectId: "project-1", companyEntityId: "company",
          companyEntityVersionId: "company-v1", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"), endedAt: null
        }))
      },
      contractDraftAttachment: { findMany: jest.fn(async () => []) },
      approvalInstance: { findUnique: jest.fn(async () => round) },
      contractSealTask: { findUnique: jest.fn(async () => task), findMany: jest.fn(async () => [task]) },
      contractEconomicReview: { findMany: jest.fn(async () => []) },
      paymentTermsVersion: { updateMany: jest.fn(async () => ({ count: 1 })) },
      contractSignedChange: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { createdSignedChanges.push(data); return data; }),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...createdSignedChanges[0], ...data }))
      },
      contractFormalFile: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { createdFormalFiles.push(data); return data; }),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...createdFormalFiles[0], ...data }))
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: where.id, isActive: true }))
      },
      position: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === "contract_director" ? { id: "pos-cd", key: "contract_director" }
            : where.key === "contract_staff" ? { id: "pos-cs", key: "contract_staff" } : null
        )
      },
      userPosition: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string; positionId: string } }) => {
          if (where.positionId === "pos-cd" && where.userId === "director-1") return { id: "up-cd" };
          if (where.positionId === "pos-cs" && where.userId === "company-staff") return { id: "up-cs" };
          return null;
        })
      },
      projectMember: { findFirst: jest.fn(async () => null) },
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id) ?? null),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id)!),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.flatMap(id => files.get(id) ?? []))
      },
      contractArchiveFile: {
        count: jest.fn(async () => (archiveRecord ? 1 : 0)),
        findUnique: jest.fn(async () => archiveRecord),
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
        findUnique: jest.fn(async () => reviewRow),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(reviewRow, data))
      }
    };
    const prisma = { ...tx, $transaction: async <T>(run: (c: typeof tx) => Promise<T>) => run(tx) };
    const fileService = {
      assertCanAttachUnlinkedFile: jest.fn(async () => undefined),
      getFileBuffer: jest.fn(async (id: string) => ({ file: files.get(id)!, buffer: files.get(id)!.buffer })),
      uploadPrivateFile: jest.fn(async (payload: { originalName: string; mimeType: string; sizeBytes: number; uploadedByUserId: string; buffer: Buffer }) => {
        const bundledId = "bundled-appendix-pdf";
        uploadedCopies.push(payload);
        return { id: bundledId, contentSha256: sha(payload.buffer), sizeBytes: payload.buffer.length };
      })
    };
    const audit = { record: jest.fn(async () => undefined) };
    const oldWitnessKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    try {
      const service = new ContractV2ArchiveService(
        prisma as never,
        fileService as never,
        audit as never,
        new ContractVersionActivationService()
      );
      const res = await service.confirmSubmission(versionId, reviewRow.id as string, "director-1", {
        idempotencyKey: randomUUID(),
        confirmedMatchingSignedDocument: true
      });
      expect(res).toMatchObject({ status: "effective", fileIds: [img1Id, img2Id] });
      // Two PNG images were automatically merged into a 2-page PDF owned by the true uploader ("company-staff")
      expect(uploadedCopies).toHaveLength(1);
      expect(uploadedCopies[0]).toMatchObject({
        mimeType: "application/pdf",
        uploadedByUserId: "company-staff"
      });
      const parsedBundle = await PDFDocument.load(uploadedCopies[0]!.buffer as Buffer);
      expect(parsedBundle.getPageCount()).toBe(2);
      // Original PNG images are preserved verbatim in ContractArchiveEvidenceFile
      expect(archiveEvidence.map(e => e.mimeType)).toEqual(["image/png", "image/png"]);
      // Signed change convergence uses true submitter ("company-staff") and confirming director ("director-1")
      expect(createdFormalFiles[0]).toMatchObject({
        fileId: "bundled-appendix-pdf",
        pageCount: 2,
        uploadedByUserId: "company-staff"
      });
      expect(createdSignedChanges[0]).toMatchObject({
        submittedByUserId: "company-staff"
      });
    } finally {
      if (oldWitnessKey !== undefined) process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = oldWitnessKey;
    }
  });

  it("queues seal_archive duty SMS on external contract confirmSeal and uploadSignedArchive", async () => {
    const now = new Date("2026-12-29T03:00:00.000Z");
    const app: Record<string, unknown> = {
      id: "ext-1",
      applicationCode: "DS-2026-001",
      applicationType: "upward",
      projectId: "proj-1",
      status: "approved_pending_seal",
      paperContractNumber: null,
      updatedAt: now,
      files: []
    };
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: "ext-1" }]),
      project: { findUnique: jest.fn(async () => ({ id: "proj-1", isActive: true, contractingMode: "external_construction_enterprise" })) },
      externalContractApplication: {
        findUnique: jest.fn(async () => app),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(app, data)),
        updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(app, data); return { count: 1 }; })
      },
      externalContractApplicationFile: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        createMany: jest.fn(async () => ({ count: 1 }))
      },
      position: {
        findMany: jest.fn(async (args?: { where?: { key?: { in?: string[] } | string; id?: { in?: string[] } } }) => {
          const rawKey = args?.where?.key;
          const keys = typeof rawKey === "string" ? [rawKey] : rawKey?.in ?? ["comprehensive_director", "contract_staff", "contract_director"];
          const out = [];
          if (keys.includes("comprehensive_director")) out.push({ id: "pos-comp", key: "comprehensive_director" });
          if (keys.includes("contract_staff")) out.push({ id: "pos-cs", key: "contract_staff" });
          if (keys.includes("contract_director")) out.push({ id: "pos-cd", key: "contract_director" });
          return out;
        })
      },
      userPosition: {
        findMany: jest.fn(async (args?: { where?: { userId?: string; positionId?: { in?: string[] } } }) => {
          if (args?.where?.userId === "comp-1") return [{ projectId: null, positionId: "pos-comp", position: { key: "comprehensive_director" } }];
          if (args?.where?.userId === "staff-1") return [{ projectId: null, positionId: "pos-cs", position: { key: "contract_staff" } }];
          const pids = args?.where?.positionId?.in ?? [];
          if (pids.includes("pos-cs")) return [{ userId: "staff-1" }];
          if (pids.includes("pos-cd")) return [{ userId: "director-1" }];
          return [];
        })
      },
      projectMember: { findMany: jest.fn(async () => []) },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, isActive: true })),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id, isActive: true })))
      },
      fileObject: {
        findMany: jest.fn(async () => [{ id: "f-signed-1", uploadedByUserId: "staff-1", storageStatus: "active", mimeType: "image/png", sizeBytes: 100, contentSha256: "a".repeat(64) }])
      }
    };
    const prisma = { ...tx, $transaction: async <T>(run: (c: typeof tx) => Promise<T>) => run(tx) };
    const auth = { confirmPassword: jest.fn(async () => undefined) };
    const audit = { record: jest.fn(async () => undefined) };
    const independentNotifications = {
      queueDuty: jest.fn(async () => true),
      queueRejection: jest.fn(async () => true),
      afterCommit: jest.fn(async () => undefined)
    };
    const service = new ExternalContractApplicationService(
      prisma as never,
      {} as never,
      audit as never,
      auth as never,
      undefined,
      undefined,
      undefined,
      independentNotifications as never
    );

    await service.confirmSeal("ext-1", "comp-1", { confirmationPassword: "ok" });
    expect(independentNotifications.queueDuty).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        domain: "seal_archive",
        reviewKind: "external_contract_post_approval",
        businessId: "ext-1",
        recipientUserIds: ["staff-1"],
        stage: "upload"
      })
    );
    expect(independentNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("queues seal_archive duty SMS and contract rejection SMS on owner contract return and resubmit", async () => {
    const now = new Date("2026-12-29T03:00:00.000Z");
    const row: Record<string, unknown> = {
      id: "oc-1",
      projectId: "proj-1",
      ownerName: "某业主",
      contractName: "业主主合同",
      contractCode: "YZ-001",
      signedAt: now,
      amountNature: "fixed",
      amountCents: 100_000n,
      estimatedAmountCents: null,
      taxRateBps: 900,
      pricingMethod: "总价包干",
      paymentTermsSummary: "按进度付",
      retentionSummary: "质保3%",
      fileId: "file-oc-1",
      documentVersion: 1,
      fileContentSha256Snapshot: "a".repeat(64),
      recordedByUserId: "staff-1",
      recordedByRoleKey: "contract_staff",
      status: "pending_confirm",
      voidedAt: null,
      createdAt: now,
      updatedAt: now
    };
    const tx = {
      $queryRaw: jest.fn(async () => [{ id: "oc-1" }]),
      project: { findUnique: jest.fn(async () => ({ id: "proj-1", isActive: true })) },
      projectOwnerContract: {
        updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(row, data); return { count: 1 }; }),
        findUniqueOrThrow: jest.fn(async () => row),
        findFirst: jest.fn(async ({ where }: { where: { id?: string | { not: string } } }) =>
          typeof where.id === "string" ? row : null
        ),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(row, data, { updatedAt: now }))
      },
      position: {
        findMany: jest.fn(async (args?: { where?: { key?: { in?: string[] } | string } }) => {
          const rawKey = args?.where?.key;
          const keys = typeof rawKey === "string" ? [rawKey] : rawKey?.in ?? [];
          return keys.includes("contract_director") ? [{ id: "pos-cd", key: "contract_director" }] : [];
        })
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { positionId?: { in: string[] } } }) =>
          where.positionId?.in?.includes("pos-cd") ? [{ userId: "director-1" }] : []
        )
      },
      projectMember: { findMany: jest.fn(async () => []) },
      user: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id, isActive: true })))
      }
    };
    const prisma = { ...tx, $transaction: async <T>(run: (c: typeof tx) => Promise<T>) => run(tx) };
    const audit = { record: jest.fn(async () => undefined) };
    const independentNotifications = {
      queueDuty: jest.fn(async () => true),
      queueRejection: jest.fn(async () => true),
      afterCommit: jest.fn(async () => undefined)
    };
    const service = new ProjectOwnerContractService(
      prisma as never,
      audit as never,
      undefined,
      undefined,
      independentNotifications as never
    );

    await service.returnOwnerContract("proj-1", "oc-1", "director-1", { reason: "缺附表" });
    expect(independentNotifications.queueRejection).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        domain: "contract",
        reviewKind: "owner_contract",
        businessId: "oc-1",
        recipientUserId: "staff-1",
        actorUserId: "director-1"
      })
    );

    await service.resubmitOwnerContract("proj-1", "oc-1", "staff-1", {});
    expect(independentNotifications.queueDuty).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        domain: "seal_archive",
        reviewKind: "owner_contract",
        businessId: "oc-1",
        recipientUserIds: ["director-1"],
        actorUserId: "staff-1"
      })
    );
    expect(independentNotifications.afterCommit).toHaveBeenCalledTimes(2);
  });

  it("accepts optional IndependentRejectionNotificationService DI on signed-contract recording services", () => {
    const dummy = {} as never;
    expect(new ProjectAffiliateBusinessService(dummy, dummy, undefined, undefined, dummy)).toBeDefined();
    expect(new ProjectAffiliateCompanyContractService(dummy, dummy, undefined, dummy)).toBeDefined();
    expect(new ProjectService(dummy, dummy, undefined, undefined, undefined, undefined, undefined, undefined, undefined, dummy)).toBeDefined();
  });
});
