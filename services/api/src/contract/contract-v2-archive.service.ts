import { assertRichSubmissionFiles } from "./contract-rich-submission-source";
import { UPWARD_DIRECT_ARCHIVE_AUTHORITY, prepareUpwardDirectRegistration, type UpwardDirectArchiveAuthority } from "./contract-upward-direct-registration";
import { assertNotDirectPendingVersion } from "./contract-direct-pending-policy";
import { assertDirectPendingSourceQualification, hasDirectSigningInput } from "./contract-direct-pending-source";
import { readDirectPendingInput } from "./contract-direct-pending-save";
import { assertDirectArchivePersistentProof } from "./contract-direct-archive-persistent-proof";
import { readDirectArchivePreflightProfile, rejectUnqualifiedDirectArchiveWriter } from "./contract-direct-archive-writer-profile";
import { readDirectArchiveNativeAdmission } from "./contract-direct-archive-native-admission";
import { hasDirectOutsideOperatingExecutor } from "./contract-direct-outside-operating-executor-qualification";
import { DIRECT_ARCHIVE_EXECUTOR, type DirectArchiveExecution, type DirectArchiveExecutor } from "./contract-direct-archive-executor";
import { assertDirectArchiveSourceScope } from "./contract-direct-archive-scope";
import { assertDirectArchiveIntentSourceClosed } from "./contract-direct-archive-intent-source";
import { directArchiveRequestSha } from "./contract-direct-archive-request";
import { requiresGeneratedArchiveOriginals } from "./contract-generated-archive-original-read";
import { assertContractV2ArchivePersistentProof } from "./contract-v2-archive-persistent-proof";
import { archiveRequestSha } from "./contract-archive-request-digest";
import { tryAcquireFileBusinessBindingTransactionLock } from "../file/file-business-binding";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { PDFDocument } from "pdf-lib";
import { chinaDateOnly, isAsyncDocumentJobSucceeded } from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import {
  ensureDownstreamBusinessPartyInTransaction,
  type EnsureDownstreamBusinessPartyInput
} from "../business-party/business-party-auto-ingest";
import { AuditService } from "../audit/audit.service";
import {
  IndependentRejectionNotificationService,
  loadActiveRoleHolderUserIds
} from "../approval/independent-rejection-notification.service";
import {
  CONTRACT_COUNTERPARTY_SCAN_MIME_TYPES,
  isContractCounterpartyScan
} from "../file/contract-rich-body-file";
import { buildSignedAppendixPdfFromFiles } from "./contract-formal-pdf-inspector";
import {
  ArchiveSignedContractV2Dto,
  ConfirmSignedContractArchiveV2Dto,
  ReturnSignedContractArchiveV2Dto,
  SubmitSignedContractArchiveV2Dto,
  WithdrawSignedContractArchiveV2Dto,
  type ContractArchiveBindingBusyResponse,
  type RegisterDirectSignedContractV2Dto
} from "./dto/contract-lifecycle-v2.dto";
import { contractRoundSubmissionSnapshot } from "./contract-parallel-duty-access";
import { latestEconomicReviews, excludedAmountYuan, reviewAppliesToVersion } from "../contract-ledger/contract-economic-coverage";
import { assertDirectReviewQualification } from "../contract-ledger/contract-direct-review-qualification";
import { readStoredDirectReviewPins } from "../contract-ledger/contract-direct-review-source";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import {
  convergeChangeSupplementToOriginalContract,
  isPendingChangeSupplementConvergence,
  readSimpleOriginalContractConvergence,
  type SupplementConvergenceAppendixFile
} from "./contract-supplement-convergence";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import { assertGeneratedArchiveSealSources, generatedArchiveSealScope } from "./contract-generated-archive-seal-authority";
import { assertGeneratedArchiveRequestBinding, GENERATED_ARCHIVE_PREPARATION_READER, prepareGeneratedArchive, type GeneratedArchivePreparationReader } from "./contract-generated-archive-preparation";
import { assertGeneratedArchiveSealContinuity, qualifyGeneratedArchiveSealAuthority, readGeneratedArchiveWriterAuthority, type GeneratedArchiveRequestBinding } from "./contract-generated-archive-installation";
import { writeGeneratedArchive } from "./contract-generated-archive-writer";

const sha = (v: Buffer | string) => createHash("sha256").update(v).digest("hex");
const json = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v, (_k, value) => typeof value === "bigint" ? value.toString() : value));
function object(v: unknown): Record<string, unknown> { return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}; }
function isAllowedV2SignedArchiveMime(mimeType: string): boolean {
  return CONTRACT_COUNTERPARTY_SCAN_MIME_TYPES.includes(mimeType);
}
async function assertValidV2SignedArchiveBytes(mimeType: string, sizeBytes: number, contentSha256: string | null, buffer: Buffer) {
  if (!isAllowedV2SignedArchiveMime(mimeType) || sizeBytes <= 0 || sizeBytes !== buffer.length || contentSha256 !== sha(buffer)) {
    throw new BadRequestException("双方签章原件必须是可校验的PDF或JPG/PNG/WEBP图片文件");
  }
  if (mimeType === "application/pdf") {
    const pdf = await PDFDocument.load(buffer).catch(() => {
      throw new BadRequestException("归档PDF无法解析，请重新核对原件");
    });
    if (!pdf.getPageCount()) throw new BadRequestException("归档PDF不能为空");
    return;
  }
  if (!isContractCounterpartyScan(mimeType, buffer)) {
    throw new BadRequestException("双方签章图片格式校验失败，请重新上传完好的JPG/PNG/WEBP图片");
  }
}

function conflict(text: string): never { throw new ConflictException(text); }
class ArchiveBindingBusyBeforeWrite extends Error {}

/** ArchiveProtocol2 is persisted authority. No legacy seal/terminal approval is synthesized. */
@Injectable()
export class ContractV2ArchiveService {
  constructor(private readonly prisma: PrismaService, private readonly files: FileService,
    private readonly audit: AuditService, private readonly activation: ContractVersionActivationService,
    @Optional() @Inject(GENERATED_ARCHIVE_PREPARATION_READER) private readonly preparationReader?: GeneratedArchivePreparationReader,
    @Optional() @Inject(DIRECT_ARCHIVE_EXECUTOR) private readonly directArchiveExecutor?: DirectArchiveExecutor,
    @Optional() @Inject(UPWARD_DIRECT_ARCHIVE_AUTHORITY) private readonly upwardDirectAuthority?: UpwardDirectArchiveAuthority,
    @Optional() private readonly operatingSources?: OperatingSourceReplayService,
    @Optional() private readonly independentNotifications?: IndependentRejectionNotificationService) {}

  async archive(versionId: string, actor: string, input: ArchiveSignedContractV2Dto) {
    return this.executeGeneratedArchive(versionId, actor, input, null);
  }

  async submitForDirectorConfirm(versionId: string, actor: string, input: SubmitSignedContractArchiveV2Dto) {
    let queuedDutyNotice = false;
    const result = await this.prisma.$transaction(async tx => {
      const locate = await tx.contractVersion.findUnique({ where: { id: versionId } });
      if (!locate) conflict("合同不存在，请刷新后重试");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${locate.contractId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${versionId} FOR UPDATE`);
      const version = await tx.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
      const contract = await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } });
      if (version.contractId !== locate.contractId || contract.voidedAt) {
        throw new ForbiddenException("合同状态已变化，请刷新后核对");
      }
      assertNotDirectPendingVersion(version);
      const actorAccess = await resolveGovernedFinalArchiveAccess(tx, {
        actorUserId: actor,
        projectId: contract.projectId,
        handlerUserId: contract.ownerUserId,
        uploadedByUserId: actor
      });
      if (!actorAccess.canCollaborateUpload) {
        throw new ForbiddenException("只有本项目合同专员或合同部主管可以提交本合同双方签章原件");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${input.expectedApprovalInstanceId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSealTask" WHERE "id" = ${input.expectedSealTaskId} FOR UPDATE`);
      const round = await tx.approvalInstance.findUnique({ where: { id: input.expectedApprovalInstanceId } });
      const task = await tx.contractSealTask.findUnique({ where: { id: input.expectedSealTaskId } });
      const snapshot = contractRoundSubmissionSnapshot(round?.frozenNodes);
      if (
        version.numericProtocolVersion !== 2 || version.changeType !== "original" || version.supersedesVersionId ||
        version.status !== "seal_approved_pending_archive" || !snapshot || !round || round.status !== "approved" ||
        round.businessId !== versionId || round.businessType !== "contract_version" || round.flowType !== "contract.approve" ||
        round.applicantUserId !== contract.ownerUserId || !task || task.contractVersionId !== versionId || task.approvalInstanceId !== round.id ||
        task.handlerUserId !== contract.ownerUserId || task.status !== "completed" || !task.completedAt || !task.completedByUserId
      ) {
        conflict("合同审批或盖章资料已变化，请刷新后核对当前轮次");
      }
      if (
        input.documentContentRevision !== version.documentContentRevision ||
        input.documentContentFingerprint !== version.documentContentFingerprint ||
        snapshot.documentContentRevision !== input.documentContentRevision ||
        snapshot.documentContentFingerprint !== input.documentContentFingerprint ||
        snapshot.contractVersionId !== versionId
      ) {
        conflict("正文已变化，请核对本轮签章原件");
      }
      if (await tx.contractArchiveFile.count({ where: { contractVersionId: versionId } })) {
        conflict("合同已有归档记录，不能重复提交");
      }
      const existingPending = await tx.contractV2ArchiveReview.findFirst({
        where: { contractVersionId: versionId, status: "pending_confirm" }
      });
      if (existingPending) {
        conflict("已提交合同部主管二次确认，请等待审核或退回后再重新提交");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id", "isActive" FROM "Project" WHERE "id" = ${contract.projectId} FOR UPDATE`);
      const project = await tx.project.findUniqueOrThrow({ where: { id: contract.projectId } });
      if (!project.isActive) conflict("项目当前不可办理归档");

      const sourceRefs = [
        ...(Array.isArray(snapshot.files) ? snapshot.files : []),
        ...(Array.isArray(snapshot.counterpartySignedFiles) ? snapshot.counterpartySignedFiles : [])
      ];
      const sourceFileIds = sourceRefs
        .map(ref => object(ref).fileId)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (input.fileIds.length < 1 || input.fileIds.length > 20 || new Set(input.fileIds).size !== input.fileIds.length) {
        throw new BadRequestException("请上传 1 至 20 份不同的双方盖章扫描件");
      }
      if (input.fileIds.some(fileId => sourceFileIds.includes(fileId))) {
        conflict("双方签章原件须与本轮合同正文和乙方回传件分开上传");
      }
      const signingIdentity = object(snapshot.signingIdentity);
      const requiresPdfOnly =
        signingIdentity.relationship === "outside" ||
        signingIdentity.relationship === "upward" ||
        version.signingSubjectType === "affiliate" ||
        version.signingSubjectType === "upward";
      if (requiresPdfOnly && !actorAccess.canUpload) {
        throw new ForbiddenException("只有当前冻结经办人可以提交本合同双方签章原件");
      }
      await this.lockArchiveFiles(tx, input.fileIds, sourceFileIds);
      for (const fileId of input.fileIds) {
        await this.files.assertCanAttachUnlinkedFile(tx, fileId, actor, versionId);
        const file = await tx.fileObject.findUniqueOrThrow({ where: { id: fileId } });
        if (requiresPdfOnly && file.mimeType !== "application/pdf") {
          throw new BadRequestException("当前生成式表外/对上合同归档仅支持 PDF 格式的双方签章原件");
        }
        const data = await this.files.getFileBuffer(fileId, tx);
        await assertValidV2SignedArchiveBytes(file.mimeType, file.sizeBytes, file.contentSha256, data.buffer);
      }

      const review = await tx.contractV2ArchiveReview.create({
        data: {
          contractVersionId: versionId,
          approvalInstanceId: round.id,
          sealTaskId: task.id,
          documentContentRevision: version.documentContentRevision,
          documentContentFingerprint: version.documentContentFingerprint,
          fileIds: input.fileIds,
          submittedByUserId: actor,
          status: "pending_confirm"
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract.archive.v2.submit",
        businessType: "contract_version",
        businessId: versionId,
        metadata: json({
          reviewId: review.id,
          approvalInstanceId: round.id,
          sealTaskId: task.id,
          fileIds: input.fileIds,
          actingRoleKey: actorAccess.actingRoleKey,
          uploadedByUserId: actor,
          authorityOwnerUserId: contract.ownerUserId
        })
      });
      if (this.independentNotifications) {
        const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
          scope: "global",
          excludeUserIds: actorAccess.canSelfConfirm ? [] : [actor]
        });
        if (directorIds.length) {
          queuedDutyNotice = await this.independentNotifications.queueDuty(tx, {
            domain: "seal_archive",
            reviewKind: "contract_v2_archive",
            businessId: versionId,
            recipientUserIds: directorIds,
            actorUserId: actor,
            eventKey: `submit:${review.id}`,
            stage: "archive_confirm"
          });
        }
      }
      return {
        reviewId: review.id,
        contractVersionId: versionId,
        status: "pending_confirm" as const,
        fileIds: input.fileIds
      };
    });
    if (queuedDutyNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return result;
  }

  async returnSubmission(versionId: string, reviewId: string, actor: string, input: ReturnSignedContractArchiveV2Dto) {
    const reason = input.reason?.trim() ?? "";
    if (!reason) throw new BadRequestException("请填写退回补正原因");
    let queuedRejectionNotice = false;
    const result = await this.prisma.$transaction(async tx => {
      const locate = await tx.contractVersion.findUnique({ where: { id: versionId } });
      if (!locate) conflict("合同不存在，请刷新后重试");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${locate.contractId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${versionId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractV2ArchiveReview" WHERE "id" = ${reviewId} FOR UPDATE`);
      const version = await tx.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
      const contract = await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } });
      if (version.contractId !== locate.contractId || contract.voidedAt) {
        conflict("合同状态已变化，请刷新后核对");
      }
      const review = await tx.contractV2ArchiveReview.findUnique({ where: { id: reviewId } });
      if (!review || review.contractVersionId !== versionId || review.status !== "pending_confirm") {
        conflict("未找到待合同部主管确认的双方签章提交记录，请刷新后核对");
      }
      const directorAccess = await resolveGovernedFinalArchiveAccess(tx, {
        actorUserId: actor,
        projectId: contract.projectId,
        handlerUserId: contract.ownerUserId,
        uploadedByUserId: review.submittedByUserId
      });
      if (!directorAccess.canConfirm) {
        throw new ForbiddenException("只有当前合同部主管可以退回合同归档提交");
      }
      const now = new Date();
      await tx.contractV2ArchiveReview.update({
        where: { id: reviewId },
        data: {
          status: "returned",
          reviewedByUserId: actor,
          reviewedAt: now,
          returnReason: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract.archive.v2.return",
        businessType: "contract_version",
        businessId: versionId,
        metadata: json({
          reviewId,
          reason,
          submittedByUserId: review.submittedByUserId
        })
      });
      if (this.independentNotifications) {
        const recipients = [...new Set([review.submittedByUserId, contract.ownerUserId].filter(Boolean))];
        for (const recipientUserId of recipients) {
          const queued = await this.independentNotifications.queueRejection(tx, {
            domain: "contract",
            reviewKind: "contract_v2_archive",
            businessId: versionId,
            recipientUserId,
            actorUserId: actor,
            eventKey: `return:${reviewId}:${now.toISOString()}`
          });
          if (queued) queuedRejectionNotice = true;
        }
      }
      return {
        reviewId,
        contractVersionId: versionId,
        status: "returned" as const,
        returnReason: reason
      };
    });
    if (queuedRejectionNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return result;
  }

  async withdrawSubmission(versionId: string, reviewId: string, actor: string, input?: WithdrawSignedContractArchiveV2Dto) {
    const reason = input?.reason?.trim() || null;
    return this.prisma.$transaction(async tx => {
      const locate = await tx.contractVersion.findUnique({ where: { id: versionId } });
      if (!locate) conflict("合同不存在，请刷新后重试");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${locate.contractId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${versionId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractV2ArchiveReview" WHERE "id" = ${reviewId} FOR UPDATE`);
      const version = await tx.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
      const contract = await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } });
      if (version.contractId !== locate.contractId || contract.voidedAt) {
        conflict("合同状态已变化，请刷新后核对");
      }
      const review = await tx.contractV2ArchiveReview.findUnique({ where: { id: reviewId } });
      if (!review || review.contractVersionId !== versionId) {
        throw new NotFoundException("未找到该合同的归档提交记录");
      }
      if (review.submittedByUserId !== actor) {
        throw new ForbiddenException("仅原提交人可以撤回待主管确认的归档提交");
      }
      const actorAccess = await resolveGovernedFinalArchiveAccess(tx, {
        actorUserId: actor,
        projectId: contract.projectId,
        handlerUserId: contract.ownerUserId,
        uploadedByUserId: review.submittedByUserId
      });
      if (!actorAccess.canCollaborateUpload) {
        throw new ForbiddenException("当前账号已无本项目合同经办权限");
      }
      if (version.status !== "seal_approved_pending_archive" || review.status !== "pending_confirm") {
        conflict("该归档提交已被主管处理或合同已生效，无法撤回");
      }
      await tx.contractV2ArchiveReview.update({
        where: { id: reviewId },
        data: {
          status: "withdrawn",
          returnReason: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract.archive.v2.withdraw",
        businessType: "contract_version",
        businessId: versionId,
        metadata: json({
          reviewId,
          reason,
          fileIds: review.fileIds
        })
      });
      return {
        reviewId,
        contractVersionId: versionId,
        status: "withdrawn" as const,
        reason
      };
    });
  }

  async confirmSubmission(versionId: string, reviewId: string, directorUserId: string, input: ConfirmSignedContractArchiveV2Dto) {
    const preflightReview = await this.prisma.contractV2ArchiveReview.findUnique({ where: { id: reviewId } });
    if (!preflightReview || preflightReview.contractVersionId !== versionId) {
      conflict("未找到待合同部主管确认的双方签章提交记录，请刷新后核对");
    }
    if (preflightReview.status === "returned") {
      conflict("该归档提交已退回补正，请等待合同员重新上传");
    }
    const fileIds = Array.isArray(preflightReview.fileIds)
      ? preflightReview.fileIds.filter((item): item is string => typeof item === "string")
      : [];
    if (!fileIds.length) {
      conflict("待确认的归档文件清单不完整，请退回补正");
    }
    const archiveInput: ArchiveSignedContractV2Dto = {
      expectedApprovalInstanceId: preflightReview.approvalInstanceId,
      expectedSealTaskId: preflightReview.sealTaskId,
      documentContentRevision: preflightReview.documentContentRevision,
      documentContentFingerprint: preflightReview.documentContentFingerprint,
      archiveProtocolVersion: 2,
      archiveSource: "generated_approval",
      idempotencyKey: input.idempotencyKey,
      fileIds,
      confirmedMatchingSignedDocument: true
    };
    return this.executeGeneratedArchive(versionId, preflightReview.submittedByUserId, archiveInput, {
      reviewId,
      directorUserId
    });
  }

  private async executeGeneratedArchive(
    versionId: string,
    fileUploaderUserId: string,
    input: ArchiveSignedContractV2Dto,
    directorConfirmation: { reviewId: string; directorUserId: string } | null
  ) {
    let preparedAppendix: SupplementConvergenceAppendixFile | null = null;
    let appendixCopyUsed = false;
    let transactionError: unknown;
    let archivedDownstreamParty: EnsureDownstreamBusinessPartyInput | null = null;
    let requestSha256 = archiveRequestSha(versionId, fileUploaderUserId, input);
    try {
      // Pre-download and parse immutable archive & source files OUTSIDE the locking DB transaction
      // so COS HTTP calls and PDFDocument.load never run while holding FOR UPDATE row locks.
      const preverifiedFiles = new Map<string, {
        mimeType: string;
        sizeBytes: number;
        sha256: string;
        pdfPageCount: number | null;
        pdfInvalid: boolean;
        imageValid: boolean | null;
      }>();
      const preverifyFile = async (targetFileId: string, inspectSignedCandidate: boolean) => {
        if (preverifiedFiles.has(targetFileId)) {
          const existing = preverifiedFiles.get(targetFileId)!;
          if (!inspectSignedCandidate || existing.pdfPageCount !== null || existing.pdfInvalid || existing.imageValid !== null) return;
        }
        try {
          const loaded = await this.files.getFileBuffer(targetFileId);
          const digest = sha(loaded.buffer);
          let pdfPageCount: number | null = null;
          let pdfInvalid = false;
          let imageValid: boolean | null = null;
          if (inspectSignedCandidate) {
            if (loaded.file.mimeType === "application/pdf") {
              try {
                const parsed = await PDFDocument.load(loaded.buffer);
                pdfPageCount = parsed.getPageCount();
              } catch {
                pdfInvalid = true;
              }
            } else if (isAllowedV2SignedArchiveMime(loaded.file.mimeType)) {
              imageValid = isContractCounterpartyScan(loaded.file.mimeType, loaded.buffer);
            }
          }
          preverifiedFiles.set(targetFileId, {
            mimeType: loaded.file.mimeType,
            sizeBytes: loaded.buffer.length,
            sha256: digest,
            pdfPageCount,
            pdfInvalid,
            imageValid
          });
        } catch {
          // Defer errors to inside the transaction so permission/conflict precedence stays identical.
        }
      };

      const preflightVersion = await this.prisma.contractVersion.findUnique({ where: { id: versionId } });
      const preflightContract = preflightVersion
        ? await this.prisma.contract.findUnique({ where: { id: preflightVersion.contractId } })
        : null;
      const authorityOwnerUserId = preflightContract?.ownerUserId ?? fileUploaderUserId;
      requestSha256 = archiveRequestSha(versionId, authorityOwnerUserId, input);
      const preflightAccess = preflightContract && !directorConfirmation
        ? await resolveGovernedFinalArchiveAccess(this.prisma, {
            actorUserId: fileUploaderUserId,
            projectId: preflightContract.projectId,
            handlerUserId: preflightContract.ownerUserId,
            uploadedByUserId: fileUploaderUserId
          })
        : null;
      if (
        preflightVersion &&
        preflightContract &&
        !preflightContract.voidedAt &&
        (directorConfirmation || (preflightContract.ownerUserId === fileUploaderUserId && preflightAccess?.canSelfConfirm)) &&
        isPendingChangeSupplementConvergence(preflightContract, preflightVersion) &&
        !readSimpleOriginalContractConvergence(preflightVersion.draftData) &&
        input.fileIds.length > 0
      ) {
        const loadedSources: Array<{
          file: { id: string; originalName: string; mimeType: string; sizeBytes: number; contentSha256: string | null };
          buffer: Buffer;
        }> = [];
        let allLoadedValid = true;
        for (const candidateId of input.fileIds) {
          let stored: Awaited<ReturnType<FileService["getFileBuffer"]>>;
          try {
            stored = await this.files.getFileBuffer(candidateId);
          } catch {
            allLoadedValid = false;
            break;
          }
          const digest = sha(stored.buffer);
          let pdfPageCount: number | null = null;
          let pdfInvalid = false;
          let imageValid: boolean | null = null;
          if (stored.file.mimeType === "application/pdf") {
            const parsedPdf = await PDFDocument.load(stored.buffer).catch(() => null);
            pdfPageCount = parsedPdf?.getPageCount() ?? null;
            pdfInvalid = parsedPdf === null;
            if (!parsedPdf || (pdfPageCount ?? 0) <= 0) allLoadedValid = false;
          } else if (isAllowedV2SignedArchiveMime(stored.file.mimeType)) {
            imageValid = isContractCounterpartyScan(stored.file.mimeType, stored.buffer);
            if (!imageValid) allLoadedValid = false;
          } else {
            allLoadedValid = false;
          }
          if (stored.buffer.length <= 0 || stored.file.sizeBytes !== stored.buffer.length) {
            allLoadedValid = false;
          }
          preverifiedFiles.set(candidateId, {
            mimeType: stored.file.mimeType,
            sizeBytes: stored.buffer.length,
            sha256: digest,
            pdfPageCount,
            pdfInvalid,
            imageValid
          });
          loadedSources.push({ file: stored.file, buffer: stored.buffer });
        }
        if (allLoadedValid && loadedSources.length > 0) {
          if (loadedSources.length === 1 && loadedSources[0].file.mimeType === "application/pdf") {
            const only = loadedSources[0];
            const pageCount = preverifiedFiles.get(only.file.id)?.pdfPageCount ?? 0;
            const onlyDigest = preverifiedFiles.get(only.file.id)?.sha256 ?? sha(only.buffer);
            if (pageCount > 0) {
              if (typeof this.files.uploadPrivateFile === "function") {
                const copied = await this.files.uploadPrivateFile({
                  originalName: only.file.originalName,
                  mimeType: "application/pdf",
                  sizeBytes: only.buffer.length,
                  uploadedByUserId: fileUploaderUserId,
                  buffer: only.buffer
                });
                preparedAppendix = {
                  fileId: copied.id,
                  contentSha256: copied.contentSha256 ?? onlyDigest,
                  sizeBytes: copied.sizeBytes,
                  pageCount
                };
              } else {
                preparedAppendix = {
                  fileId: only.file.id,
                  contentSha256: only.file.contentSha256 ?? onlyDigest,
                  sizeBytes: only.file.sizeBytes,
                  pageCount
                };
              }
            }
          } else {
            const bundled = await buildSignedAppendixPdfFromFiles(
              loadedSources.map(item => ({
                buffer: item.buffer,
                mimeType: item.file.mimeType,
                name: item.file.originalName
              }))
            ).catch((error: unknown) => {
              throw new BadRequestException(error instanceof Error ? error.message : "补充协议签署原件合并PDF失败");
            });
            if (typeof this.files.uploadPrivateFile === "function") {
              const baseName = loadedSources[0].file.originalName.replace(/\.[^.]+$/u, "") || "补充协议签署原件";
              const copied = await this.files.uploadPrivateFile({
                originalName: `${baseName}.pdf`,
                mimeType: "application/pdf",
                sizeBytes: bundled.buffer.length,
                uploadedByUserId: fileUploaderUserId,
                buffer: bundled.buffer
              });
              preparedAppendix = {
                fileId: copied.id,
                contentSha256: copied.contentSha256 ?? bundled.sha256,
                sizeBytes: copied.sizeBytes,
                pageCount: bundled.pageCount
              };
            }
          }
        }
      }
      if (
        preflightVersion &&
        preflightVersion.signingSubjectType === "our_company" &&
        preflightContract &&
        !preflightContract.voidedAt &&
        (directorConfirmation || preflightContract.ownerUserId === fileUploaderUserId) &&
        typeof this.prisma.approvalInstance?.findUnique === "function"
      ) {
        const preflightRound = await this.prisma.approvalInstance
          .findUnique({ where: { id: input.expectedApprovalInstanceId } })
          .catch(() => null);
        const preflightSnapshot = contractRoundSubmissionSnapshot(preflightRound?.frozenNodes);
        const sourceRefs = Array.isArray(preflightSnapshot?.files)
          ? preflightSnapshot.files.map(object)
          : [];
        for (const ref of sourceRefs) {
          if (typeof ref.fileId === "string" && ref.fileId) {
            await preverifyFile(ref.fileId, false);
          }
        }
        for (const candidateFileId of input.fileIds) {
          await preverifyFile(candidateFileId, true);
        }
      }
      const prepared = await this.prisma.$transaction(async tx => {
        const locate = await tx.contractVersion.findUnique({ where: { id: versionId } });
        if (!locate) conflict("合同不存在，请刷新后重试");
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${locate.contractId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${versionId} FOR UPDATE`);
        const version = await tx.contractVersion.findUniqueOrThrow({ where: { id: versionId } });
        const contract = await tx.contract.findUniqueOrThrow({ where: { id: version.contractId } });
        if (version.contractId !== locate.contractId || contract.voidedAt) {
          throw new ForbiddenException("只有当前合同员经办人可以归档本合同");
        }
        if (!directorConfirmation && contract.ownerUserId !== fileUploaderUserId) {
          throw new ForbiddenException("只有当前合同员经办人可以归档本合同");
        }
        if (contract.ownerUserId !== authorityOwnerUserId) {
          conflict("合同经办人已变化，请刷新后重试");
        }
        assertNotDirectPendingVersion(version);
        const previous = await tx.contractArchiveFile.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        const actorAccess = await resolveGovernedFinalArchiveAccess(tx, {
          actorUserId: fileUploaderUserId,
          projectId: contract.projectId,
          handlerUserId: previous?.uploadedByUserId ?? contract.ownerUserId,
          uploadedByUserId: fileUploaderUserId
        });
        if (directorConfirmation) {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractV2ArchiveReview" WHERE "id" = ${directorConfirmation.reviewId} FOR UPDATE`);
          const review = await tx.contractV2ArchiveReview.findUnique({ where: { id: directorConfirmation.reviewId } });
          if (!review || review.contractVersionId !== versionId) {
            conflict("未找到待合同部主管确认的双方签章提交记录，请刷新后核对");
          }
          if (review.submittedByUserId !== fileUploaderUserId) {
            conflict("待确认的归档提交人已变化，请刷新后核对");
          }
          const directorAccess = await resolveGovernedFinalArchiveAccess(tx, {
            actorUserId: directorConfirmation.directorUserId,
            projectId: contract.projectId,
            handlerUserId: contract.ownerUserId,
            uploadedByUserId: review.submittedByUserId
          });
          if (!directorAccess.canConfirm) {
            throw new ForbiddenException("只有当前合同部主管可以确认双方签章归档生效");
          }
          if (review.submittedByUserId === directorConfirmation.directorUserId && !directorAccess.canSelfConfirm) {
            throw new ForbiddenException("上传人与归档确认人不能是同一人");
          }
          if (previous) {
            if (previous.contractVersionId !== versionId || previous.uploadedByUserId !== authorityOwnerUserId || previous.requestSha256 !== requestSha256 || previous.archiveProtocolVersion !== 2) conflict("该归档标识已用于不同内容，请核对原归档结果");
            return;
          }
          if (review.status !== "pending_confirm") {
            conflict("该归档提交状态已变化，请刷新后核对");
          }
        } else {
          if (!actorAccess.canUpload) throw new ForbiddenException("当前账号已无本项目合同经办上传权限");
          if (!actorAccess.canSelfConfirm) {
            throw new ForbiddenException("普通合同员上传双方签章原件后，须由合同部主管二次确认方可归档生效");
          }
          if (previous) {
            if (previous.contractVersionId !== versionId || previous.uploadedByUserId !== authorityOwnerUserId || previous.requestSha256 !== requestSha256 || previous.archiveProtocolVersion !== 2) conflict("该归档标识已用于不同内容，请核对原归档结果");
            return;
          }
          const pendingReview = typeof tx.contractV2ArchiveReview?.findFirst === "function"
            ? await tx.contractV2ArchiveReview.findFirst({ where: { contractVersionId: versionId, status: "pending_confirm" } })
            : null;
          if (pendingReview) {
            conflict("当前存在待主管确认的双方签章提交记录，请在确认区完成核对或退回");
          }
        }
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${input.expectedApprovalInstanceId} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSealTask" WHERE "id" = ${input.expectedSealTaskId} FOR UPDATE`);
        const round = await tx.approvalInstance.findUnique({ where: { id: input.expectedApprovalInstanceId } });
        const task = await tx.contractSealTask.findUnique({ where: { id: input.expectedSealTaskId } });
        const snapshot = contractRoundSubmissionSnapshot(round?.frozenNodes);
        if (version.numericProtocolVersion !== 2 || version.changeType !== "original" || version.supersedesVersionId || version.status !== "seal_approved_pending_archive" || !snapshot || !round || round.status !== "approved" || round.businessId !== versionId || round.businessType !== "contract_version" || round.flowType !== "contract.approve" || round.applicantUserId !== authorityOwnerUserId || !task || task.contractVersionId !== versionId || task.approvalInstanceId !== round.id || task.handlerUserId !== authorityOwnerUserId || task.status !== "completed" || !task.completedAt || !task.completedByUserId) conflict("合同审批或盖章资料已变化，请刷新后核对当前轮次");
        if (input.documentContentRevision !== version.documentContentRevision || input.documentContentFingerprint !== version.documentContentFingerprint || snapshot.documentContentRevision !== input.documentContentRevision || snapshot.documentContentFingerprint !== input.documentContentFingerprint || snapshot.contractVersionId !== versionId) conflict("正文已变化，请核对本轮签章原件");
        if (await tx.contractArchiveFile.count({ where: { contractVersionId: versionId } })) conflict("合同已有归档记录，不能替换原件");
        const archivedAt = new Date();
        await tx.$queryRaw(Prisma.sql`SELECT "id", "isActive" FROM "Project" WHERE "id" = ${contract.projectId} FOR UPDATE`);
        const project = await tx.project.findUniqueOrThrow({ where: { id: contract.projectId } });
        if (!project.isActive) conflict("项目当前不可办理归档");
        const preparationScope = generatedArchiveSealScope(contract, version, round, task, snapshot, task.completedByUserId, input.documentContentFingerprint);
        if (preparationScope) {
          if (!this.preparationReader) throw new ServiceUnavailableException("生成合同归档资格尚未就绪，请保留原件和本次标识");
          const generatedFileIds = preparationScope.files.map(file => file.fileId);
          if (input.fileIds.some(fileId => generatedFileIds.includes(fileId))) conflict("双方签章原件须与本轮生成文书分开上传");
          await this.lockArchiveFiles(tx, input.fileIds, generatedFileIds);
          await assertGeneratedArchiveSealSources(tx, preparationScope, snapshot);
          const installation = await qualifyGeneratedArchiveSealAuthority(tx, preparationScope);
          const { binding, verifiedVersions } = await prepareGeneratedArchive(tx, this.files, this.preparationReader, preparationScope, {
            uploaderUserId: authorityOwnerUserId, fileOwnerUserId: fileUploaderUserId, idempotencyKey: input.idempotencyKey, requestSha256, fileIds: input.fileIds
          });
          await assertGeneratedArchiveRequestBinding(tx, installation, binding, verifiedVersions);
          await assertGeneratedArchiveSealSources(tx, preparationScope, snapshot);
          await assertGeneratedArchiveSealContinuity(tx, preparationScope, installation);
          const writer = await readGeneratedArchiveWriterAuthority(tx, JSON.parse(JSON.stringify(binding)) as GeneratedArchiveRequestBinding);
          if (!writer) return true;
          if (!isDeepStrictEqual(writer.installation, installation)) {
            throw new ServiceUnavailableException("生成合同归档写入资格已变化，请保留原件和本次标识");
          }
          await writeGeneratedArchive(tx, {
            binding, writer, owner: contract, version, snapshot, archivedAt, actingRoleKey: actorAccess.actingRoleKey ?? "contract_staff",
            activation: this.activation, audit: this.audit
          });
          if (directorConfirmation) {
            const written = await tx.contractArchiveFile.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } });
            await tx.contractV2ArchiveReview.update({
              where: { id: directorConfirmation.reviewId },
              data: {
                status: "confirmed",
                reviewedByUserId: directorConfirmation.directorUserId,
                reviewedAt: archivedAt,
                archiveFileId: written?.id ?? null
              }
            });
            await this.audit.record(tx, {
              actorUserId: directorConfirmation.directorUserId,
              action: "contract.archive.confirm",
              businessType: "contract_version",
              businessId: versionId,
              metadata: json({
                reviewId: directorConfirmation.reviewId,
                archiveId: written?.id ?? null,
                uploadedByUserId: fileUploaderUserId,
                authorityOwnerUserId,
                confirmedByUserId: directorConfirmation.directorUserId,
                fileIds: input.fileIds,
                actingRoleKey: "contract_director"
              })
            });
          }
          await assertGeneratedArchiveSealSources(tx, preparationScope, snapshot);
          await assertGeneratedArchiveSealContinuity(tx, preparationScope, installation);
          if (version.signingSubjectType !== "upward") {
            archivedDownstreamParty = extractArchivedDownstreamPartyInput(
              contract,
              snapshot,
              directorConfirmation?.directorUserId ?? authorityOwnerUserId,
              versionId
            );
          }
          return;
        }
        if (version.signingSubjectType !== "our_company") conflict("合同签约主体与本轮归档资料不一致");
        const identity = object(snapshot.signingIdentity), company = object(identity.company);
        if (identity.relationship !== "inside" || company.id !== version.companyEntityVersionId || company.companyEntityId !== version.companyEntityIdSnapshot) conflict("本轮正式签约主体与当前版本不一致");
        const participant = await tx.projectParticipatingCompany.findUnique({ where: { id: String(company.projectParticipatingCompanyId) } });
        const day = new Date(`${chinaDateOnly(archivedAt)}T00:00:00.000Z`);
        if (!participant || participant.projectId !== contract.projectId || participant.companyEntityId !== version.companyEntityIdSnapshot || participant.effectiveFrom > day || participant.endedAt && participant.endedAt <= day) conflict("签约公司在归档日期的项目参与资格已变化");
        let generatedDocumentId: string | null = null;
        let generatedDocumentFiles: { word: unknown; pdf: unknown };
        let richEvidence = {};
        if (snapshot.bodySource === "rich_html_pdf") {
          const refs = [...(Array.isArray(snapshot.files) ? snapshot.files : []),
            ...(Array.isArray(snapshot.counterpartySignedFiles) ? snapshot.counterpartySignedFiles : [])];
          const sourceIds = refs.map(ref => String(object(ref).fileId));
          if (input.fileIds.length < 1 || input.fileIds.length > 20 || new Set(input.fileIds).size !== input.fileIds.length) {
            throw new BadRequestException("请上传 1 至 20 份不同的双方盖章扫描件");
          }
          if (input.fileIds.some(fileId => sourceIds.includes(fileId))) conflict("双方盖章扫描件须与正文 PDF 和乙方回传件分开上传");
          await this.lockArchiveFiles(tx, input.fileIds, sourceIds);
          const source = await assertRichSubmissionFiles(tx, versionId, snapshot);
          const preverifiedPdf = preverifiedFiles.get(source.pdf.fileId);
          if (preverifiedPdf) {
            if (preverifiedPdf.sha256 !== source.pdf.contentSha256 || preverifiedPdf.sizeBytes !== source.pdf.sizeBytes) {
              conflict("本轮合同正文 PDF 校验失败");
            }
          } else {
            const pdf = await this.files.getFileBuffer(source.pdf.fileId, tx);
            if (sha(pdf.buffer) !== source.pdf.contentSha256 || pdf.buffer.length !== source.pdf.sizeBytes) conflict("本轮合同正文 PDF 校验失败");
          }
          generatedDocumentFiles = { word: null, pdf: source.pdf };
          richEvidence = { bodySource: "rich_html_pdf", counterpartySignedFiles: source.counterpartySignedFiles };
        } else {
          const generated = await tx.contractGeneratedDocument.findUnique({ where: { id: String(snapshot.generatedDocumentId) } });
          const refs = Array.isArray(snapshot.files) ? snapshot.files.map(object) : [];
          const trace = object(generated?.inputSnapshot), layout = object(snapshot.layoutSnapshot), mapping = object(trace.layoutSourceMapping);
          if (!generated || generated.contractVersionId !== versionId || !isAsyncDocumentJobSucceeded(generated.status) || generated.sourceRevision !== snapshot.draftRevision || generated.layoutTemplateVersionId !== snapshot.layoutTemplateVersionId || trace.documentContentRevision !== snapshot.documentContentRevision || trace.documentContentFingerprint !== snapshot.documentContentFingerprint || trace.templateFileId !== layout.docxFileId || mapping.sourceSha256 !== snapshot.sourceSha256 || refs.length !== 2 || !generated.docxFileId || !generated.pdfFileId || generated.docxFileId === generated.pdfFileId || refs[0].fileId !== generated.docxFileId || refs[1].fileId !== generated.pdfFileId) conflict("本轮Word及PDF生成来源不完整");
          await this.lockArchiveFiles(tx, input.fileIds, refs.map(ref => String(ref.fileId)));

          for (const ref of refs) {
            const refFileId = String(ref.fileId);
            const file = await tx.fileObject.findUnique({ where: { id: refFileId } });
            const preverifiedRef = preverifiedFiles.get(refFileId);
            if (preverifiedRef) {
              if (!file || file.storageStatus !== "active" || file.sizeBytes !== ref.sizeBytes || file.mimeType !== ref.mimeType || file.contentSha256 !== ref.contentSha256 || preverifiedRef.sha256 !== ref.contentSha256 || preverifiedRef.sizeBytes !== ref.sizeBytes) conflict("本轮生成文书校验失败，请核对原文件");
            } else {
              const data = await this.files.getFileBuffer(refFileId, tx);
              if (!file || file.storageStatus !== "active" || file.sizeBytes !== ref.sizeBytes || file.mimeType !== ref.mimeType || file.contentSha256 !== ref.contentSha256 || sha(data.buffer) !== ref.contentSha256 || data.buffer.length !== ref.sizeBytes) conflict("本轮生成文书校验失败，请核对原文件");
            }
          }
          generatedDocumentId = generated.id;
          generatedDocumentFiles = { word: refs[0], pdf: refs[1] };
        }
        const manifest: Array<{ fileId: string; displayOrder: number; mimeType: string; sizeBytes: number; contentSha256: string }> = [];
        for (const [displayOrder, fileId] of input.fileIds.entries()) {
          await this.files.assertCanAttachUnlinkedFile(tx, fileId, fileUploaderUserId, versionId);
          const file = await tx.fileObject.findUniqueOrThrow({ where: { id: fileId } });
          const preverifiedCandidate = preverifiedFiles.get(fileId);
          let verifiedSha256: string;
          if (
            preverifiedCandidate &&
            preverifiedCandidate.mimeType === file.mimeType &&
            (preverifiedCandidate.pdfPageCount !== null || preverifiedCandidate.pdfInvalid || preverifiedCandidate.imageValid !== null)
          ) {
            if (!isAllowedV2SignedArchiveMime(file.mimeType) || file.sizeBytes <= 0 || file.sizeBytes !== preverifiedCandidate.sizeBytes || file.contentSha256 !== preverifiedCandidate.sha256) {
              throw new BadRequestException("双方签章原件必须是可校验的PDF或JPG/PNG/WEBP图片文件");
            }
            if (file.mimeType === "application/pdf") {
              if (preverifiedCandidate.pdfInvalid) throw new BadRequestException("归档PDF无法解析，请重新核对原件");
              if (!preverifiedCandidate.pdfPageCount) throw new BadRequestException("归档PDF不能为空");
            } else if (!preverifiedCandidate.imageValid) {
              throw new BadRequestException("双方签章图片格式校验失败，请重新上传完好的JPG/PNG/WEBP图片");
            }
            verifiedSha256 = preverifiedCandidate.sha256;
          } else {
            const data = await this.files.getFileBuffer(fileId, tx);
            await assertValidV2SignedArchiveBytes(file.mimeType, file.sizeBytes, file.contentSha256, data.buffer);
            verifiedSha256 = sha(data.buffer);
          }
          manifest.push({ fileId, displayOrder, mimeType: file.mimeType, sizeBytes: file.sizeBytes, contentSha256: verifiedSha256 });
        }
        const ref = `contract:${contract.id}`, revision = `${version.id}:${version.documentContentRevision}`;
        const applicable = (await tx.contractEconomicReview.findMany({ where: { projectId: contract.projectId, status: "confirmed", confirmedAt: { lte: archivedAt }, OR: [{ leftSourceRef: ref }, { rightSourceRef: ref }] } })).filter(review => reviewAppliesToVersion(review, ref, revision));
        const latest = latestEconomicReviews(applicable);
        if (latest.some(review => applicable.filter(other => other.leftSourceRef === review.leftSourceRef && other.rightSourceRef === review.rightSourceRef && other.confirmedAt?.getTime() === review.confirmedAt?.getTime()).length !== 1)) conflict("同时确认的履约范围存在歧义，请先核对复核来源");
        const Decimal = Prisma.Decimal.clone({ precision: 60 });
        const excluded = latest.reduce((sum, review) => sum.plus(excludedAmountYuan(review, ref)), new Decimal(0));
        const amount = version.amountYuan?.toFixed(4) ?? null;
        if (amount !== null && excluded.gt(amount)) conflict("已确认排除范围超过合同金额，请先核对");
        const delta = amount === null ? null : new Decimal(amount).minus(excluded);
        const direction = delta === null ? "notice" : delta.lt(0) ? "decrease" : "increase";
        const reviewSources = latest.sort((a, b) => a.id.localeCompare(b.id)).map(review => ({ reviewId: review.id, revision: review.revision, confirmedAt: review.confirmedAt!.toISOString(), leftSourceRef: review.leftSourceRef, rightSourceRef: review.rightSourceRef, coverage: review.coverage, frozenDocument: (review.frozenSources as Prisma.JsonArray).find(d => object(d).ref === ref) }));
        const sourceBasis = { basisProtocolVersion: 1, sourceLocator: { projectId: contract.projectId, contractId: contract.id, contractVersionId: versionId, sourceType: "contract_version", sourceBusinessId: versionId, entryKind: "original", sourceVersion: version.versionNo, versionNo: version.versionNo, changeType: "original", formalCode: contract.code },
          versionEvidence: { draftRevision: snapshot.draftRevision, documentContentRevision: snapshot.documentContentRevision, documentContentFingerprint: snapshot.documentContentFingerprint, businessTemplateVersionId: snapshot.businessTemplateVersionId, layoutTemplateVersionId: snapshot.layoutTemplateVersionId, sourceSha256: snapshot.sourceSha256, generatedDocumentId, generatedDocumentFiles, ...richEvidence, approvalInstanceId: round.id, sealTaskId: task.id },
          businessTime: { archivedAt: archivedAt.toISOString(), businessDay: chinaDateOnly(archivedAt), handlerUserId: authorityOwnerUserId }, fileManifest: manifest,
          money: { numericProtocolVersion: 2, amountCents: null, amountYuan: amount, amountState: amount === null ? "unknown" : "known", amountLimitType: version.amountLimitType, pricingNature: version.pricingNature, amountSource: version.amountSource, commitmentDeltaYuan: delta?.toFixed(4) ?? null, direction, economicExcludedYuan: excluded.toFixed(4), economicReviewSources: reviewSources, predecessor: null },
          subjects: { signingIdentity: snapshot.signingIdentity, parties: snapshot.parties, participation: { id: participant.id, companyEntityId: participant.companyEntityId, companyEntityVersionId: participant.companyEntityVersionId, effectiveFrom: participant.effectiveFrom.toISOString().slice(0, 10) } }, termsAndTax: { paymentTerms: snapshot.paymentTerms, taxFacts: snapshot.taxFacts } };
        const isConvergingSupplement = isPendingChangeSupplementConvergence(contract, version);
        const expectedSource = !isConvergingSupplement && project.operatingLedgerEffectiveDate ? { sourceType: "contract_version", sourceBusinessId: versionId, sourceVersion: version.versionNo, entryKind: "original", factIdempotencyKey: `contract_version:${versionId}`, impactIdempotencyKey: `contract_version:${versionId}:commitment`, sourceImpactKey: "contract_commitment_reference", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountState: delta === null ? "unknown" : "known", amountYuan: delta?.abs().toFixed(4) ?? null, direction } : null;
        const id = randomUUID();
        const response = { archiveId: id, contractVersionId: versionId, status: "effective", fileIds: input.fileIds };
        // PostgreSQL BEFORE INSERT derives B/M/A from its JSONB canonical bytes.
        // Consume returned opaque values; never substitute JS hashes for them.
        const archive = await tx.contractArchiveFile.create({ data: { id, contractVersionId: versionId, fileId: null, archiveProtocolVersion: 2, archiveSource: "generated_approval", uploadedByUserId: authorityOwnerUserId, confirmedByUserId: authorityOwnerUserId, confirmedAt: archivedAt, status: "confirmed", approvalInstanceId: round.id, sealTaskId: task.id, idempotencyKey: input.idempotencyKey, requestSha256, sourceRevision: Number(snapshot.draftRevision), documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint,
          authoritySnapshot: json({ authorityProtocolVersion: 1, projectId: contract.projectId, contractId: contract.id, contractVersionId: versionId, archiveSource: "generated_approval", handlerUserId: authorityOwnerUserId, archivedAt: archivedAt.toISOString(), requestSha256, sourceRevision: snapshot.draftRevision, documentContentRevision: version.documentContentRevision, documentContentFingerprint: version.documentContentFingerprint, approvalInstanceId: round.id, sealTaskId: task.id, sourceBasis, fileManifest: manifest, operatingConsequence: { protocolVersion: 1, mode: expectedSource ? "projection_required" : "not_applicable", operatingLedgerEffectiveDateSnapshot: expectedSource ? project.operatingLedgerEffectiveDate?.toISOString().slice(0, 10) ?? null : null, expectedSource } }), responseSnapshot: json(response) } });
        const authority = object(archive.authoritySnapshot);
        if (!archive.authoritySha256 || !archive.fileManifestSha256 || typeof authority.sourceBasisSha256 !== "string") conflict("归档权威摘要未完整返回，尚不能确认成功");
        for (const file of manifest) await tx.contractArchiveEvidenceFile.create({ data: { archiveFileId: id, contractVersionId: versionId, ...file } });
        await this.activation.activateArchivedV2(tx, versionId, authorityOwnerUserId, archivedAt, archive.id);
        if (isConvergingSupplement) {
          if (!preparedAppendix) {
            conflict("补充协议签署原件并入副本未就绪，请重新核对后归档");
          }
          await convergeChangeSupplementToOriginalContract(tx, {
            carrierContract: contract,
            carrierVersion: version,
            actorUserId: directorConfirmation?.directorUserId ?? authorityOwnerUserId,
            submitterUserId: fileUploaderUserId,
            reviewerUserId: directorConfirmation?.directorUserId ?? authorityOwnerUserId,
            approvalInstanceId: round.id,
            appendixFile: preparedAppendix,
            convergedAt: archivedAt,
            audit: this.audit,
            operatingSources: this.operatingSources
          });
          appendixCopyUsed = true;
        }
        if (directorConfirmation) {
          await tx.contractV2ArchiveReview.update({
            where: { id: directorConfirmation.reviewId },
            data: {
              status: "confirmed",
              reviewedByUserId: directorConfirmation.directorUserId,
              reviewedAt: archivedAt,
              archiveFileId: archive.id
            }
          });
          await this.audit.record(tx, {
            actorUserId: directorConfirmation.directorUserId,
            action: "contract.archive.confirm",
            businessType: "contract_version",
            businessId: versionId,
            metadata: json({
              reviewId: directorConfirmation.reviewId,
              archiveId: archive.id,
              approvalInstanceId: round.id,
              sealTaskId: task.id,
              uploadedByUserId: fileUploaderUserId,
              authorityOwnerUserId,
              confirmedByUserId: directorConfirmation.directorUserId,
              fileIds: input.fileIds,
              authoritySha256: archive.authoritySha256,
              actingRoleKey: "contract_director"
            })
          });
        }
        await this.audit.record(tx, { actorUserId: directorConfirmation?.directorUserId ?? authorityOwnerUserId, action: "contract.archive.complete", businessType: "contract_version", businessId: versionId, metadata: json({ archiveId: archive.id, approvalInstanceId: round.id, sealTaskId: task.id, fileIds: input.fileIds, authoritySha256: archive.authoritySha256, actingRoleKey: directorConfirmation ? "contract_director" : actorAccess.actingRoleKey, uploadedByUserId: fileUploaderUserId, authorityOwnerUserId, confirmedByUserId: directorConfirmation?.directorUserId ?? authorityOwnerUserId }) });
        archivedDownstreamParty = extractArchivedDownstreamPartyInput(
          contract,
          snapshot,
          directorConfirmation?.directorUserId ?? authorityOwnerUserId,
          versionId
        );
      });
      if (prepared) throw new ServiceUnavailableException("签章原件已核对，正式归档暂不可办理，请保留原件和本次标识");
    } catch (error) { transactionError = error; }
    if (preparedAppendix && !appendixCopyUsed && preparedAppendix.fileId !== input.fileIds[0]) {
      try {
        await this.files.discardUnlinkedGeneratedFiles?.([preparedAppendix.fileId], fileUploaderUserId);
      } catch {
        // Best-effort cleanup for unused appendix copy when archive fails or replays.
      }
    }
    // A resolved transaction result alone is insufficient: deferred COMMIT can
    // fail. Read the durable original key; never resend from catch or finally.
    const result = await this.getArchiveResult(versionId, directorConfirmation?.directorUserId ?? fileUploaderUserId, input.idempotencyKey);
    if (result.status === "unknown") {
      // This exact branch wrote nothing. Claim only this attempt's outcome,
      // after leaving the failed TX and finishing the fresh original-key read.
      if (transactionError instanceof ArchiveBindingBusyBeforeWrite) {
        const response: ContractArchiveBindingBusyResponse = { statusCode: 409, error: "Conflict", code: "CONTRACT_ARCHIVE_BINDING_BUSY", attemptOutcome: "not_applied", message: transactionError.message };
        throw new ConflictException(response);
      }
      if (transactionError) throw transactionError;
      throw new ServiceUnavailableException("归档结果尚未确认，请保留本次标识并查询结果，不要重复发起归档");
    }
    if (result.requestSha256 !== requestSha256) conflict("该归档标识已用于不同内容，请核对原归档结果");
    if (archivedDownstreamParty) {
      await this.syncArchivedDownstreamBusinessParty(archivedDownstreamParty);
    }
    return result.result;
  }

  private async syncArchivedDownstreamBusinessParty(
    input: EnsureDownstreamBusinessPartyInput
  ) {
    try {
      await this.prisma.$transaction((tx) =>
        ensureDownstreamBusinessPartyInTransaction(tx, input, this.audit)
      );
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
      const message = error instanceof Error ? error.message : String(error);
      if (code === "42501" || message.includes("permission denied for table")) {
        return;
      }
      throw error;
    }
  }

  private async lockArchiveFiles(tx: Prisma.TransactionClient, signedFileIds: readonly string[], generatedFileIds: readonly string[]) {
    // Keep C/V/R/T/P and complete sorted file-lock order.
    for (const fileId of [...new Set([...signedFileIds, ...generatedFileIds])].sort()) {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FileObject" WHERE "id" = ${fileId} FOR UPDATE`);
    }
    // Old callers use both G→F and F→G. Never wait for G while holding F/P.
    if (!await tryAcquireFileBusinessBindingTransactionLock(tx)) throw new ArchiveBindingBusyBeforeWrite("文件绑定正在办理，请先查询本次归档结果，再手动继续原请求");
  }

  async registerDirect(versionId: string, actor: string, input: RegisterDirectSignedContractV2Dto) {
    const prepared = await this.prisma.$transaction(async tx => {
      const target = await tx.contractVersion.findUnique({ where: { id: versionId } });
      if (object(object(target?.draftData).directSigningInput).relationship === "upward") {
        return prepareUpwardDirectRegistration(tx, versionId, actor, input, this.upwardDirectAuthority);
      }
      const located = await tx.contractVersion.findUnique({ where: { id: versionId }, select: { contractId: true } });
      if (!located) throw new ForbiddenException("只有当前合同员经办人可以登记本合同");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM public."Contract" WHERE "id" = ${located.contractId} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM public."ContractVersion" WHERE "id" = ${versionId} FOR UPDATE`);
      const version = await tx.contractVersion.findUnique({ where: { id: versionId } });
      const owner = version && version.contractId === located.contractId
        ? await tx.contract.findUnique({ where: { id: located.contractId } }) : null;
      if (!version || !owner || owner.ownerUserId !== actor || owner.voidedAt) throw new ForbiddenException("只有当前合同员经办人可以登记本合同");
      const access = await resolveGovernedFinalArchiveAccess(tx, { actorUserId: actor, projectId: owner.projectId, handlerUserId: actor });
      if (!access.canUpload) throw new ForbiddenException("当前账号已无本项目合同经办上传权限");
      const existing = await tx.contractArchiveFile.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) {
        const request = directArchiveRequestSha(owner.id, versionId, actor, input);
        if (existing.contractVersionId !== versionId || existing.uploadedByUserId !== actor || existing.archiveProtocolVersion !== 2
          || existing.archiveSource !== "direct_signed" || existing.requestSha256 !== request) {
          conflict("该归档标识已用于不同内容，请核对原归档结果");
        }
        return { requestSha256: request };
      }
      if (version.numericProtocolVersion !== 2 || version.versionNo !== 1 || version.changeType !== "original"
        || version.supersedesVersionId || !hasDirectSigningInput(version.draftData)) {
        conflict("当前合同不属于可登记的已签合同来源");
      }
      if (await tx.contractArchiveFile.count({ where: { contractVersionId: versionId } })) {
        conflict("合同已有归档记录，请查询原归档标识");
      }
      if (version.status !== "draft" || version.firstSubmittedAt || version.effectiveAt || version.endedAt) {
        conflict("当前合同状态不能登记，请刷新后核对");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM public."Project" WHERE "id" = ${owner.projectId} FOR UPDATE`);
      const project = await tx.project.findUnique({ where: { id: owner.projectId } });
      if (!project?.isActive) conflict("项目当前不可办理登记");
      const operating = Boolean(project.operatingLedgerEffectiveDate);
      const qualification = await assertDirectPendingSourceQualification(tx);
      const completion = qualification.retention?.completion;
      const profile = await readDirectArchivePreflightProfile(tx, !!(qualification.dispatch && completion));
      const executor = object(object(version.draftData).directSigningInput).relationship === "outside" ? this.directArchiveExecutor : undefined;
      const operatingAdmission = operating && executor && profile === "attached_closed" && completion
        ? await readDirectArchiveNativeAdmission(tx, qualification.bootstrap) : null;
      if (operating && (!operatingAdmission || operatingAdmission.completionOid !== completion?.actual.relationOid
        || !await hasDirectOutsideOperatingExecutor(tx, operatingAdmission))) conflict("项目已启用经营账，当前暂不能直接登记");
      if (profile === "attached_closed" && !executor) await assertDirectArchiveIntentSourceClosed(tx, qualification.bootstrap);
      const source = await readDirectPendingInput(tx, version.id);
      const pending = object(source.Q), locator = object(pending.locator);
      const files: unknown[] = Array.isArray(pending.signedFiles) ? pending.signedFiles : [];
      if (source.state !== "complete" || version.draftRevision !== input.expectedDraftRevision || source.sourceRevision !== input.expectedDraftRevision
        || source.inputSha256 !== input.expectedInputSha256 || locator.contractId !== owner.id || locator.projectId !== owner.projectId
        || locator.versionNo !== version.versionNo || files.length !== input.fileIds.length || files.some((value, index) => {
          const file = object(value);
          return file.fileId !== input.fileIds[index] || file.displayOrder !== index;
        })) {
        conflict("待登记资料或签章原件顺序已变化，请刷新后核对");
      }
      const enterprise = object(object(pending.subjects).enterprise);
      const now = new Date();
      const assignments = await tx.projectAffiliateAssignment.findMany({ where: {
        projectId: owner.projectId, effectiveFrom: { lte: now }, OR: [{ endedAt: null }, { endedAt: { gt: now } }]
      } });
      const assignment = assignments.length === 1 ? assignments[0] : null;
      if (!assignment || assignment.id !== enterprise.assignmentId || assignment.id !== version.affiliateAssignmentId
        || assignment.businessPartyVersionId !== enterprise.businessPartyVersionId || assignment.businessPartyVersionId !== version.affiliateBusinessPartyVersionId
        || assignment.businessPartyId !== enterprise.businessPartyId) conflict("施工企业的当前项目签约资格已变化，请刷新后核对");
      await this.assertDirectRegistrationReviewScope(tx, owner.projectId, owner.id, version.id, input, now, operating);
      if (profile === "attached_closed") {
        if (!operating) await assertDirectArchiveSourceScope(tx, {
          contractId: owner.id, versionId: version.id, projectId: project.id, actor,
          sourceRevision: input.expectedDraftRevision, inputSha256: input.expectedInputSha256
        }, completion?.actual.relationOid, qualification.bootstrap);
        if (!executor) rejectUnqualifiedDirectArchiveWriter();
        const admission = operatingAdmission ?? await readDirectArchiveNativeAdmission(tx, qualification.bootstrap);
        if (!admission || admission.completionOid !== completion?.actual.relationOid) rejectUnqualifiedDirectArchiveWriter();
        const originals: DirectArchiveExecution["originals"][number][] = [];
        for (const [displayOrder, fileId] of input.fileIds.entries()) {
          const row = await tx.fileObject.findUnique({ where: { id: fileId } });
          const frozen = object(files[displayOrder]);
          if (!row || row.uploadedByUserId !== actor || row.storageStatus !== "active"
            || row.purgeReceiptId !== null || row.supersedesFileObjectId !== null
            || !row.bucket || !row.objectKey || !row.contentSha256 || !/^[a-f0-9]{64}$/u.test(row.contentSha256)
            || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1
            || !["application/pdf", "image/jpeg", "image/png"].includes(row.mimeType)
            || row.mimeType !== frozen.mimeType || row.sizeBytes !== frozen.sizeBytes || row.contentSha256 !== frozen.contentSha256) {
            throw new ServiceUnavailableException("直签原件身份尚未完整核对，请保留原件和本次标识");
          }
          originals.push({ fileId, displayOrder, bucket: row.bucket, objectKey: row.objectKey,
            mimeType: row.mimeType, sizeBytes: row.sizeBytes, contentSha256: row.contentSha256 });
        }
        const command: DirectArchiveExecution = { actor, projectId: project.id, contractId: owner.id, versionId,
          revision: input.expectedDraftRevision, inputSha256: input.expectedInputSha256, key: input.idempotencyKey, nativeNonce: admission.nonce,
          originals, ...(operating ? { operating: true as const } :
            owner.contractTypeKey === "material_purchase" && originals.length === 2 ? { outsideMaterialPair: true as const } : {}) };
        return { requestSha256: directArchiveRequestSha(owner.id, versionId, actor, input), execute: () => executor.execute(command) };
      }
      throw new ServiceUnavailableException("正式登记暂不可办理，请保留原件和本次标识");
    });
    // End the ordinary preflight transaction before the confined writer acquires its own locks.
    // A failed or lost execution response is resolved once from the original durable key.
    const executionError: unknown = await prepared.execute?.().catch((error: unknown) => error);
    // An exact key can only recover a committed result, even after the draft slot is gone.
    const recovered = await this.getArchiveResult(versionId, actor, input.idempotencyKey);
    if (recovered.status === "unknown") {
      if (executionError instanceof BadRequestException) throw executionError;
      throw new ServiceUnavailableException("直签归档持久结果尚未确认，请保留原标识");
    }
    if (recovered.requestSha256 !== prepared.requestSha256) conflict("该归档标识已用于不同内容，请核对原归档结果");
    return recovered.result;
  }

  private async assertDirectRegistrationReviewScope(tx: Prisma.TransactionClient, projectId: string, contractId: string,
    versionId: string, input: RegisterDirectSignedContractV2Dto, now: Date, operating: boolean) {
    const ref = `contract:${contractId}`;
    const related = await tx.contractEconomicReview.findMany({ where: { projectId,
      OR: [{ leftSourceRef: ref }, { rightSourceRef: ref }],
      status: { in: ["pending_review", "pending_finance", "confirmed"] }
    } });
    if (!related.length) return;
    await assertDirectReviewQualification(tx, "read");
    const coordinate = `${versionId}:direct:${input.expectedDraftRevision}:${input.expectedInputSha256}`;
    const applicable: typeof related = [];
    for (const review of related) {
      const pins = await readStoredDirectReviewPins(tx, review.id, [review.leftSourceRef, review.rightSourceRef]);
      if (!pins.some(pin => pin.sourceRef === ref && pin.contractVersionId === versionId
        && pin.sourceRevision === input.expectedDraftRevision && pin.inputSha256 === input.expectedInputSha256)) continue;
      if (review.status !== "confirmed") conflict("请先完成履约复核，再办理登记");
      if (!review.confirmedAt || review.confirmedAt > now || !reviewAppliesToVersion(review, ref, coordinate) || !Array.isArray(review.coverage)) {
        throw new ServiceUnavailableException("本次履约复核依据尚未核对，请保留登记资料");
      }
      applicable.push(review);
    }
    const latest = latestEconomicReviews(applicable);
    if (latest.some(review => applicable.some(other => other.id !== review.id && other.leftSourceRef === review.leftSourceRef
      && other.rightSourceRef === review.rightSourceRef && other.confirmedAt?.getTime() === review.confirmedAt?.getTime()))) {
      conflict("同时确认的履约范围存在歧义，请先核对复核来源");
    }
    if (!operating && latest.some(review => excludedAmountYuan(review, ref) !== "0.0000")) conflict("本合同履约复核存在非零排除额，当前暂不能直接登记");
  }

  /** Reads the original durable outcome only; never activates or replays. */
  async getArchiveResult(versionId: string, actor: string, key: string) {
    const locatedVersion = await this.prisma.contractVersion.findUnique({ where: { id: versionId } });
    const locatedContract = locatedVersion ? await this.prisma.contract.findUnique({ where: { id: locatedVersion.contractId } }) : null;
    if (!locatedContract || locatedContract.voidedAt) throw new ForbiddenException("当前账号无权查询该归档结果");
    const access = await resolveGovernedFinalArchiveAccess(this.prisma, {
      actorUserId: actor,
      projectId: locatedContract.projectId,
      handlerUserId: locatedContract.ownerUserId
    });
    const isStrictArchiveVersion =
      Boolean(object(locatedVersion?.draftData).directSigningInput) ||
      locatedVersion?.signingSubjectType === "affiliate" ||
      locatedVersion?.signingSubjectType === "upward";
    const isDirectHandlerReader = locatedContract.ownerUserId === actor && access.canUpload;
    const isDirectorReader = access.canConfirm;
    const isAllowedReader = isStrictArchiveVersion
      ? (isDirectHandlerReader || isDirectorReader)
      : (access.canCollaborateUpload || isDirectorReader);
    if (!isAllowedReader) throw new ForbiddenException("当前账号已无本项目合同归档查询权限，不能读取归档结果");
    const durable = await this.prisma.contractArchiveFile.findUnique({ where: { idempotencyKey: key } });
    if (!durable) return { status: "unknown" as const };
    if (durable.contractVersionId !== versionId || durable.archiveProtocolVersion !== 2) throw new ForbiddenException("当前账号或合同与原归档结果不一致");
    const isDirectSigned = durable.archiveSource === "direct_signed";
    if (isDirectSigned && !isDirectorReader && (!isDirectHandlerReader || durable.uploadedByUserId !== actor)) {
      throw new ForbiddenException("当前账号或合同与原归档结果不一致");
    }
    // Version is the persisted link; avoid accepting a stale caller's contract.
    const version = await this.prisma.contractVersion.findUnique({ where: { id: versionId } });
    const owner = version ? await this.prisma.contract.findUnique({ where: { id: version.contractId } }) : null;
    if (!version || !owner || owner.voidedAt) throw new ForbiddenException("当前经办权限已变化，不能读取归档结果");
    const currentAccess = await resolveGovernedFinalArchiveAccess(this.prisma, { actorUserId: actor, projectId: owner.projectId, handlerUserId: durable.uploadedByUserId });
    const currentDirectHandlerReader = owner.ownerUserId === actor && currentAccess.canUpload;
    const currentDirectorReader = currentAccess.canConfirm;
    const currentAllowed = isDirectSigned ? (currentDirectHandlerReader || currentDirectorReader) : (currentAccess.canCollaborateUpload || currentDirectorReader);
    if (!currentAllowed) throw new ForbiddenException("当前账号已无本项目合同归档查询权限，不能读取归档结果");
    if (durable.archiveSource === "direct_signed" || requiresGeneratedArchiveOriginals(version, durable)) {
      return this.prisma.$transaction(async tx => {
        const currentVersion = await tx.contractVersion.findUnique({ where: { id: versionId } });
        const currentOwner = currentVersion ? await tx.contract.findUnique({ where: { id: currentVersion.contractId } }) : null;
        if (!currentVersion || !currentOwner || currentOwner.voidedAt) {
          throw new ForbiddenException("当前经办权限已变化，不能读取归档结果");
        }
        const scopedAccess = await resolveGovernedFinalArchiveAccess(tx, {
          actorUserId: actor, projectId: currentOwner.projectId, handlerUserId: currentOwner.ownerUserId
        });
        const scopedDirectHandler = currentOwner.ownerUserId === actor && scopedAccess.canUpload;
        const scopedDirector = scopedAccess.canConfirm;
        const scopedAllowed = isDirectSigned ? (scopedDirectHandler || scopedDirector) : (scopedAccess.canCollaborateUpload || scopedDirector);
        if (!scopedAllowed) throw new ForbiddenException("当前账号已无本项目合同归档查询权限，不能读取归档结果");
        const current = await tx.contractArchiveFile.findUnique({ where: { idempotencyKey: key } });
        if (!current || current.id !== durable.id || (isDirectSigned && !scopedDirector && current.uploadedByUserId !== actor) || current.contractVersionId !== versionId
          || current.archiveSource !== durable.archiveSource) {
          throw new ServiceUnavailableException(durable.archiveSource === "direct_signed"
            ? "直签归档持久结果尚未完整核对，请保留原标识"
            : "归档持久结果尚未完整核对，请保留原标识");
        }
        if (current.archiveSource === "direct_signed") return assertDirectArchivePersistentProof(tx, currentOwner, currentVersion, current);
        if (!requiresGeneratedArchiveOriginals(currentVersion, current)) {
          throw new ServiceUnavailableException("归档原件固定版本尚未完整核对，请保留本次标识");
        }
        return assertContractV2ArchivePersistentProof(tx, currentOwner, currentVersion, current);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }
    return assertContractV2ArchivePersistentProof(this.prisma, owner, version, durable);
  }
}

function extractArchivedDownstreamPartyInput(
  contract: { projectId: string; contractTypeKey: string | null; counterparty: string },
  snapshot: Record<string, unknown>,
  actorUserId: string,
  versionId: string
): EnsureDownstreamBusinessPartyInput | null {
  const signingIdentity = object(snapshot.signingIdentity);
  const relationship =
    typeof signingIdentity.relationship === "string" ? signingIdentity.relationship : "";
  if (relationship === "upward") {
    return null;
  }
  const excludedRoleKey =
    relationship === "outside"
      ? typeof object(signingIdentity.enterprise).roleKey === "string"
        ? String(object(signingIdentity.enterprise).roleKey)
        : "party_a"
      : typeof object(signingIdentity.company).roleKey === "string"
        ? String(object(signingIdentity.company).roleKey)
        : "party_a";
  const targetRoleKey = excludedRoleKey === "party_b" ? "party_a" : "party_b";
  const parties = Array.isArray(snapshot.parties) ? snapshot.parties : [];
  const downstreamParty = parties
    .map((entry) => object(entry))
    .find((entry) => entry.roleKey === targetRoleKey);
  const partyBSnapshot = downstreamParty ? object(downstreamParty.snapshot) : {};
  const partyName =
    (typeof partyBSnapshot.name === "string" && partyBSnapshot.name.trim()) ||
    contract.counterparty?.trim() ||
    "";
  if (!partyName) return null;
  const businessPartyVersionId =
    typeof downstreamParty?.businessPartyVersionId === "string" &&
    downstreamParty.businessPartyVersionId.trim()
      ? downstreamParty.businessPartyVersionId.trim()
      : null;
  return {
    projectId: contract.projectId,
    actorUserId,
    partyName,
    contractTypeKey: contract.contractTypeKey,
    businessPartyVersionId,
    contactName: typeof partyBSnapshot.contactName === "string" ? partyBSnapshot.contactName : null,
    contactPhone: typeof partyBSnapshot.contactPhone === "string" ? partyBSnapshot.contactPhone : null,
    address: typeof partyBSnapshot.address === "string" ? partyBSnapshot.address : null,
    bankName:
      typeof partyBSnapshot.bankName === "string"
        ? partyBSnapshot.bankName
        : typeof partyBSnapshot.openingBank === "string"
          ? partyBSnapshot.openingBank
          : null,
    bankAccountName:
      typeof partyBSnapshot.bankAccountName === "string" ? partyBSnapshot.bankAccountName : null,
    bankAccountNo:
      typeof partyBSnapshot.bankAccountNo === "string"
        ? partyBSnapshot.bankAccountNo
        : typeof partyBSnapshot.bankAccount === "string"
          ? partyBSnapshot.bankAccount
          : null,
    sourceLabel: "合同业务自动建档（表内新签归档）",
    sourceBusinessType: "contract_version",
    sourceBusinessId: versionId
  };
}
