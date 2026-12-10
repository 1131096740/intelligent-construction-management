import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import { contractCounterpartyScanObjectPrefix, contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";

const describePg = process.env.DATABASE_URL ? describe : describe.skip;
const rollback = new Error("Discard the disposable fixture transaction");

describePg("在线正文合同归档 PostgreSQL 16", () => {
  it("校验真实归档摘要、原件清单和延期生效约束", async () => {
    const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    try {
      await expect(db.$transaction(async tx => {
        const [server] = await tx.$queryRaw<Array<{ version: number }>>`SELECT current_setting('server_version_num')::int AS version`;
        expect(Math.floor(server.version / 10000)).toBe(16);
        const migration = await tx.$queryRaw<Array<{ applied: boolean }>>`
          SELECT EXISTS (SELECT 1 FROM "_prisma_migrations"
            WHERE migration_name = '20261206000000_contract_rich_html_pdf_archive_v1'
              AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied
        `;
        expect(migration[0]?.applied).toBe(true);

        const key = randomUUID();
        const actor = await tx.user.create({ data: { name: "在线正文归档经办", mustChangePassword: false } });
        const director = await tx.user.create({ data: { name: "在线正文归档主管", mustChangePassword: false } });
        const directorPosition = await tx.position.findUniqueOrThrow({ where: { key: "contract_director" } });
        await tx.userPosition.create({ data: { userId: director.id, positionId: directorPosition.id, projectId: null } });
        const project = await tx.project.create({ data: { code: key, name: "在线正文归档测试项目" } });
        await tx.projectMember.create({ data: { projectId: project.id, userId: actor.id, positionKey: "contract_staff" } });
        const company = await tx.companyEntity.create({ data: {
          name: "测试签约公司", currentVersionNo: 1, dataStatus: "complete"
        } });
        const companyVersion = await tx.companyEntityVersion.create({ data: {
          companyEntityId: company.id, versionNo: 1, name: company.name, isActive: true, action: "create"
        } });
        const affiliateParty = await tx.businessParty.create({ data: {
          type: "organization", name: `测试施工企业-${key}`, normalizedName: `测试施工企业-${key}`, createdByUserId: actor.id
        } });
        const affiliateVersion = await tx.businessPartyVersion.create({ data: {
          businessPartyId: affiliateParty.id, versionNo: 1,
          snapshot: { name: affiliateParty.name }, createdByUserId: actor.id
        } });
        await tx.projectAffiliateAssignment.create({ data: {
          projectId: project.id, businessPartyId: affiliateParty.id, businessPartyVersionId: affiliateVersion.id,
          affiliateNameSnapshot: "测试施工企业", effectiveFrom: new Date("2025-01-01T00:00:00Z"),
          changeReason: "隔离验收", assignedByUserId: actor.id
        } });
        const participant = await tx.projectParticipatingCompany.create({ data: {
          projectId: project.id, companyEntityId: company.id, companyEntityVersionId: companyVersion.id,
          companyNameSnapshot: company.name, effectiveFrom: new Date("2025-01-01T00:00:00Z"),
          changeReason: "隔离验收", addedByUserId: actor.id
        } });
        const contract = await tx.contract.create({ data: {
          projectId: project.id, ownerUserId: actor.id, contractTypeKey: "material_purchase",
          code: `HT-${key}`, name: "测试材料合同", counterparty: "测试供货商",
          companyEntityId: company.id, companyEntityName: company.name
        } });
        const fingerprint = "a".repeat(64);
        const version = await tx.contractVersion.create({ data: {
          contractId: contract.id, versionNo: 1, changeType: "original", status: "draft", numericProtocolVersion: 2,
          amountCents: 10000n, amountYuan: "100.0000", documentContentRevision: 2, documentContentFingerprint: fingerprint,
          companyEntityIdSnapshot: company.id, companyEntityVersionId: companyVersion.id, companyEntityNameSnapshot: company.name,
          draftData: { contractBasics: { relationship: "inside" } }, clauseSnapshot: [], templateSnapshot: {}
        } });
        const pdf = await PDFDocument.create();
        pdf.addPage();
        const buffer = Buffer.from(await pdf.save());
        const sha = createHash("sha256").update(buffer).digest("hex");
        const createFile = (objectKey: string, originalName: string) => tx.fileObject.create({ data: {
          objectKey, originalName, contentSha256: sha, bucket: "phase-3b-fixture", mimeType: "application/pdf",
          sizeBytes: buffer.length, uploadedByUserId: actor.id
        } });
        const body = await createFile(`${contractRichBodyObjectPrefix(version.id)}body.pdf`, "合同正文.pdf");
        const scan = await createFile(`${contractCounterpartyScanObjectPrefix(version.id)}party-b.pdf`, "乙方盖章.pdf");
        const signed = await createFile(`uploads/${key}/final.pdf`, "双方盖章.pdf");
        const ref = (file: typeof body) => ({ fileId: file.id, mimeType: file.mimeType, sizeBytes: file.sizeBytes, contentSha256: sha });
        const snapshot = {
          submissionProtocolVersion: 2, bodySource: "rich_html_pdf", contractVersionId: version.id, applicantUserId: actor.id,
          draftRevision: version.draftRevision, documentContentRevision: 2, documentContentFingerprint: fingerprint,
          formalCode: contract.code, generatedDocumentId: null, layoutTemplateVersionId: null, sourceSha256: null,
          businessTemplateVersionId: null, files: [ref(body)], counterpartySignedFiles: [{ ...ref(scan), displayOrder: 0, originalName: scan.originalName }],
          signingIdentity: { relationship: "inside", company: { id: companyVersion.id, companyEntityId: company.id, projectParticipatingCompanyId: participant.id } },
          versionFacts: {
            companyEntityIdSnapshot: company.id, companyEntityVersionId: companyVersion.id, companyEntityNameSnapshot: company.name,
            companyEntityCreditCodeSnapshot: null, companyEntityRegisteredAddressSnapshot: null
          },
          paymentTerms: null, taxFacts: { invoiceType: null, taxMode: "single_rate", defaultTaxRatePercent: null }, parties: [],
          draftData: { richBodyDocument: {
            schemaVersion: 1, templateKey: "material_purchase", title: contract.name, html: "<p>测试正文</p>",
            plainTextExcerpt: "测试正文", sourceFormSha256: fingerprint, contentSha256: fingerprint, revision: 2,
            pdfFileId: body.id, pdfSha256: sha, pdfSizeBytes: buffer.length, pdfFileName: body.originalName,
            generatedAt: version.createdAt.toISOString(), updatedAt: version.updatedAt.toISOString(), updatedByUserId: actor.id
          } }
        };
        const node = { protocolVersion: 1, executionMode: "parallel", mode: "any", roleKeys: ["contract_director"],
          approvedRoleKeys: [], submissionSnapshot: snapshot };
        const round = await tx.approvalInstance.create({ data: {
          businessType: "contract_version", businessId: version.id, flowType: "contract.approve",
          status: "in_progress", currentNodeIndex: 0, applicantUserId: actor.id, frozenNodes: [node]
        } });
        const now = new Date();
        await tx.contractVersion.update({ where: { id: version.id }, data: {
          status: "in_approval", firstSubmittedAt: now, readinessSnapshot: snapshot
        } });
        await tx.approvalInstance.update({ where: { id: round.id }, data: {
          status: "approved", currentNodeIndex: 1, frozenNodes: [{ ...node, approvedRoleKeys: ["contract_director"] }]
        } });
        await tx.contractVersion.update({ where: { id: version.id }, data: { status: "approved_pending_seal" } });
        const task = await tx.contractSealTask.create({ data: {
          contractVersionId: version.id, approvalInstanceId: round.id, handlerUserId: actor.id,
          status: "in_seal", approvedAt: now, approvedByUserId: actor.id
        } });
        await tx.contractSealTask.update({ where: { id: task.id }, data: {
          status: "completed", completedAt: now, completedByUserId: actor.id
        } });
        await tx.contractVersion.update({ where: { id: version.id }, data: { status: "seal_approved_pending_archive" } });

        let nestedTxSeq = 0;
        const inFixture = Object.assign(Object.create(tx), {
          $transaction: async (work: (client: Prisma.TransactionClient) => Promise<unknown>) => {
            const sp = `nested_tx_${++nestedTxSeq}`;
            await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
            try {
              const result = await work(tx);
              await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
              return result;
            } catch (error) {
              await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
              throw error;
            }
          }
        });
        const audit = { record: jest.fn() };
        const activation = new ContractVersionActivationService();
        const files = { getFileBuffer: async () => ({ buffer }), assertCanAttachUnlinkedFile: jest.fn() };
        const archives = new ContractV2ArchiveService(inFixture, files as never, audit as never, activation);
        const input = { archiveProtocolVersion: 2, archiveSource: "generated_approval", documentContentRevision: 2,
          documentContentFingerprint: fingerprint, expectedApprovalInstanceId: round.id, expectedSealTaskId: task.id,
          idempotencyKey: randomUUID(), confirmedMatchingSignedDocument: true, fileIds: [signed.id] } as const;
        const request = { ...input, fileIds: [signed.id] };
        await expect(archives.archive(version.id, actor.id, request)).rejects.toThrow(/合同部主管二次确认/u);
        const submitted = await archives.submitForDirectorConfirm(version.id, actor.id, {
          expectedApprovalInstanceId: round.id,
          expectedSealTaskId: task.id,
          documentContentRevision: 2,
          documentContentFingerprint: fingerprint,
          fileIds: [signed.id],
          confirmedMatchingSignedDocument: true
        });
        await tx.$executeRaw`SAVEPOINT incomplete_archive`;
        jest.spyOn(activation, "activateArchivedV2").mockImplementationOnce(async (client, id, _actor, effectiveAt) => {
          await client.contractVersion.update({ where: { id }, data: { status: "effective", effectiveAt } });
        });
        await archives.confirmSubmission(version.id, submitted.reviewId, director.id, {
          idempotencyKey: request.idempotencyKey,
          confirmedMatchingSignedDocument: true
        });
        await expect(tx.$executeRaw`SET CONSTRAINTS "ContractArchiveFile_v2_complete" IMMEDIATE`)
          .rejects.toMatchObject({ code: "P2010", meta: { code: "23514", message: expect.stringContaining("税事实冻结") } });
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT incomplete_archive`;
        const result = await archives.confirmSubmission(version.id, submitted.reviewId, director.id, {
          idempotencyKey: request.idempotencyKey,
          confirmedMatchingSignedDocument: true
        });
        const confirmedReview = await tx.contractV2ArchiveReview.findUniqueOrThrow({ where: { id: submitted.reviewId } });
        expect(confirmedReview).toMatchObject({
          status: "confirmed",
          submittedByUserId: actor.id,
          reviewedByUserId: director.id,
          archiveFileId: result.archiveId
        });

        await tx.$executeRaw`SELECT public.jg_assert_contract_archive_v2_manifest(${result.archiveId})`;
        await tx.$executeRaw`SET CONSTRAINTS "ContractArchiveFile_v2_complete", "ContractArchiveEvidenceFile_v2_complete" IMMEDIATE`;
        const archived = await tx.contractArchiveFile.findUniqueOrThrow({ where: { id: result.archiveId } });
        expect(archived.authoritySha256).toMatch(/^[a-f0-9]{64}$/u);
        expect(archived.fileManifestSha256).toMatch(/^[a-f0-9]{64}$/u);
        expect(archived.authoritySnapshot).toMatchObject({
          sourceBasisSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
          sourceBasis: { versionEvidence: { bodySource: "rich_html_pdf", generatedDocumentFiles: { word: null, pdf: ref(body) },
            counterpartySignedFiles: snapshot.counterpartySignedFiles } }
        });
        expect(await tx.contractVersion.findUniqueOrThrow({ where: { id: version.id } })).toMatchObject({
          status: "effective", effectiveAt: archived.confirmedAt, taxFactsFrozenAt: archived.confirmedAt
        });
        throw rollback;
      }, { timeout: 40_000 })).rejects.toBe(rollback);
    } finally { await db.$disconnect(); }
  }, 50_000);
});

// Legacy per-service direct dispatch protocol tests run with digest batching disabled.
const __origApprovalSmsDigestEnabled = process.env.APPROVAL_SMS_DIGEST_ENABLED;
beforeEach(() => { process.env.APPROVAL_SMS_DIGEST_ENABLED = "false"; });
afterAll(() => {
  if (__origApprovalSmsDigestEnabled === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
  else process.env.APPROVAL_SMS_DIGEST_ENABLED = __origApprovalSmsDigestEnabled;
});
