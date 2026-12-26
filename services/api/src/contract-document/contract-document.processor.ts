import { COMPANY_BANK_BINDING_GATE } from "../contract-workbench/company-bank-binding";
import { assertAutomaticPartyMapping, AUTOMATIC_PARTY_GUARD_PREFIX } from "./contract-automatic-party-mapping";
import { reviewedBuiltinTemplateKind } from "./builtin-template-parts";
import { applyMechanicalContactLayout, MECHANICAL_CONTACT_LAYOUT_V1, MECHANICAL_CONTACT_LAYOUT_VERSION } from "./mechanical-contact-layout";
import { mappedLayoutSourceForVersion } from "../contract-template/layout-field-mapping";
import { assertGenericPartySourceMapping, assertLaborPartySourceMapping, assertSignatureSupplementMapping, assertLaborProtectedSignatureEdits, assertSignatureSupplementReview } from "./contract-body-document";
import { GENERIC_BANK_BLANKS_PLACEMENT_VERSION, GENERIC_BANK_VALUES_VERSION, GENERIC_SIGNATURE_REVIEW_VERSION, LABOR_PARTY_PLACEMENT_VERSION, LABOR_GLYPH_PLACEMENT_VERSION, LABOR_BANK_VALUES_VERSION, LABOR_GLYPH_BANK_VALUES_VERSION, LABOR_SIGNATURE_REVIEW_VERSION, LABOR_GLYPH_SIGNATURE_REVIEW_VERSION } from "./contract-body-document";
import { addGenericBankBlanksToDocx, GENERIC_SIGNATURE_HEADING_VERSION } from "./generic-bank-blanks";
import { assertBankFieldCapacity } from "./contract-signature-bank-fields";
import { renderLayoutPreviewDocx } from "./layout-preview-docx";
import { layoutPreviewValues } from "./layout-preview-values";
import {
  Injectable,
  BadRequestException,
  Optional,
  OnModuleDestroy,
  OnApplicationBootstrap,
  OnApplicationShutdown
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import {
  CONTRACT_DOCUMENT_JOBS_CHANNEL,
  isBackgroundWorkersEnabled,
  ManagedBackgroundLoop,
  onLocalWorkerWake
} from "../common/background-worker-runtime";
import { subscribeSharedPgChannel } from "../common/pg-notify-listener";
import { lockContractDraftMutationBoundary } from "../contract/contract-draft-lifecycle";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { appendDocxImageAttachments } from "./docx-attachment-appender";
import { extractContractDocx } from "./contract-docx-extractor";
import { compareContractDocumentSnapshots } from "./contract-document-comparison";
import { renderContractDocx } from "./contract-docx-renderer";
import { appendLegacySignatureBankFields, prepareLegacyPartyRoleBindings, removeMechanicalPartyDetailsFromLegacyDocx } from "./contract-mechanical-party-placement";
import { appendLaborFinalPartyPageToDocx, applyLaborMainSignaturePageToDocx, LABOR_MAIN_SIGNATURE_PAGE_VERSION } from "./contract-labor-final-party-page";
import { MAPPED_MATERIAL_SIGNATURE_GATE, MAPPED_GENERIC_BODY_GATE, MAPPED_GENERIC_LEGACY_GATE, type PartyPlacementVersion, LEGACY_BODY_SIGNATURE_VERSION, LEGACY_SIGNATURE_BANK_VERSION, LEGACY_MECHANICAL_SOURCE_BOUND_VERSION, BUILT_IN_PARTY_PLACEMENT_VERSION, SIGNATURE_SUPPLEMENT_PLACEMENT_VERSION, SIGNATURE_SUPPLEMENT_COMPANY_VERSION, SIGNATURE_SUPPLEMENT_PAGE_VERSION, builtInPartyPlacementKind, REVIEWED_MATERIAL_SOURCE_SHA256, REVIEWED_ORIGINAL_MECHANICAL_SOURCE_SHA256, REVIEWED_ORIGINAL_MECHANICAL_PAGE_NUMBER_VERSION, REVIEWED_ORIGINAL_MECHANICAL_TYPOGRAPHY_VERSION, REVIEWED_MATERIAL_SIGNATURE_DATE_VERSION, finalizeContractBodyLineBoxScope, REVIEWED_MATERIAL_TYPOGRAPHY_V4_VERSION, reviewedTypographySourceSha256, isReviewedTypographyVersion, REVIEWED_LABOR_SOURCE_SHA256, REVIEWED_LABOR_TAX_BINDING_VERSION, REVIEWED_LABOR_TYPOGRAPHY_VERSION, isContractBodyTableLayoutVersion, prepareContractBodyTableMargins, CONTRACT_BODY_MONEY_SEMANTICS_VERSION, renderContractBody } from "./contract-body-document";
import { assertContractBodyPdfRuntimeLock, convertContractBodyDocxToPdf } from "./contract-body-pdf-converter";
import { laborFinalPartyNames } from "./contract-labor-final-party-page";
import { LABOR_FONT_CHECK_ERROR, LABOR_NAME_GLYPH_ERROR } from "./labor-font-coverage";
import { createHash } from "node:crypto";
import {
  CONTRACT_DOCUMENT_ENGINE_VERSION,
  CONTRACT_BODY_DOCUMENT_ENGINE_VERSION,
  CONTRACT_BODY_DOCX4J_ENGINE_VERSION,
  declaredBillKeys,
  requiredPlaceholderKeys,
  type ContractDocumentInputSnapshot
} from "./contract-document.service";
import { convertDocxToPdf } from "./libreoffice-converter";
import { assertSafeOoxmlArchive } from "./ooxml-security-validator";
import { assertContractPreviewFontOutput } from "./contract-preview-font-output";
import { BUILT_IN_GENERIC_FONT_VERSION, EQUIVALENT_GENERIC_FONT_VERSION, completeContractDocxFontTableType } from "./contract-docx-package-metadata";
import { contractAttachmentType, normalizeContractPdf, UPLOAD_ORDERED_ATTACHMENTS_VERSION, type PdfAttachment } from "./pdf-normalizer";
import { beginCon18WorkerJob, type Con18PublishPhase } from "./task12-con18-worker-diagnostic";

const ERROR_MESSAGE_LIMIT = 2_000;
const PROCESSING_LEASE_MS = 10 * 60 * 1_000;
export const CONTRACT_DOCUMENT_FALLBACK_POLL_MS = 60_000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const SAFE_PERSISTED_ERROR_MESSAGES = new Set([
  "合同版式版本不存在",
  "合同版式版本已不可预览，请刷新后重试",
  "合同版式预览清单数据格式不正确",
  "合同生成文档前驱文件记录异常，无法接入版本链",
  "合同文档输入快照格式不正确",
  "合同文书金额口径版本无法核对，请联系管理员处理",
  "合同签署日期呈现版本无法核对，请联系管理员处理",
  "合同页码呈现版本无法核对，请联系管理员处理",
  "合同文书表格版式版本无法核对，请联系管理员处理",
  "合同正文字体呈现版本无法核对，请联系管理员处理",
  "合同模板的表格边距设置暂不支持，请核对模板后再生成",
  "合同金额格式不正确",
  "合同金额超出中文大写金额可转换范围",
  "合同文档缺少必填内容，请补充后重试",
  "签章区已有银行资料，请先核对并保留原内容后再生成合同",
  "通用合同签章位置无法核对，请联系合同管理员处理",
  "合同主体名称过长或含不支持的字符，请核对后重试",
  LABOR_FONT_CHECK_ERROR,
  LABOR_NAME_GLYPH_ERROR,
  "合同 DOCX 模板格式不正确",
  "合同 DOCX 模板渲染失败，请检查模板内容",
  "合同附件合并所用 DOCX 文件结构不正确",
  "合同附件图片格式不正确",
  "合同文档包含不允许的字体，请按模板字体规范调整",
  "合同文档字体检查失败，请联系管理员",
  "合同文档所需字体在转换服务中不可用，请联系管理员",
  "合同 PDF 转换服务不可用，请联系管理员",
  "合同 PDF 转换超时，请稍后重试",
  "合同 PDF 转换失败，请稍后重试",
  "合同 PDF 转换未生成输出文件，请稍后重试",
  "合同 PDF 字体输出异常，请联系管理员核对转换服务字体后重试",
  "合同 Word 模板的字体资料无法安全核对，请检查模板后重试",
  "合同正文转换运行环境未就绪，请联系管理员",
  "合同正文 PDF 转换失败，请联系管理员核对保留的转换记录",
  "合同正文文件无法安全转换，请核对文件内容",
  "合同正文 PDF 格式不正确",
  "合同附件文件类型不受支持",
  "合同附件处理失败，请检查文件是否完整且格式正确",
  "合同 PDF 总页数超过系统限制",
  "合同附件图片像素超过系统限制",
  "合同 PDF 及附件总大小超过系统限制"
]);

const APPROVED_EXTERNAL_VERSION_STATUSES = [
  "approved",
  "approved_pending_seal",
  "in_seal",
  "seal_approved_pending_archive",
  "sealed_pending_archive",
  "pending_archive_confirm",
  "effective"
];

@Injectable()
export class ContractDocumentProcessor
  implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown
{
  private automatic = true;
  private qualifiedPreviewPointer = false;
  private loop?: ManagedBackgroundLoop;
  private unsubscribeLocalWake?: () => void;
  private unsubscribePgNotify?: () => void;
  private initialRecoveryDone = false;
  private running = false;
  private stopping = false;
  private activeWork?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    @Optional() private readonly writeFreeze: OperationalWriteFreezeService = new OperationalWriteFreezeService()
  ) {}

  static forManualScheduling(prisma: PrismaService, files: FileService, audit: AuditService, pointerPublication?: "ATOMIC_POINTER_V1") {
    const processor = new ContractDocumentProcessor(prisma, files, audit);
    processor.automatic = false;
    processor.qualifiedPreviewPointer = pointerPublication === "ATOMIC_POINTER_V1";
    return processor;
  }

  onApplicationBootstrap() {
    if (this.stopping || !this.automatic || !isBackgroundWorkersEnabled()) return;
    if (this.loop?.isActive()) return;
    const fallbackIntervalMs = this.resolveFallbackPollMs();
    this.unsubscribeLocalWake = onLocalWorkerWake(CONTRACT_DOCUMENT_JOBS_CHANNEL, () => {
      this.wake();
    });
    this.unsubscribePgNotify = subscribeSharedPgChannel(
      CONTRACT_DOCUMENT_JOBS_CHANNEL,
      () => {
        this.wake();
      },
      {
        onReconnect: () => {
          this.wake();
        }
      }
    );
    this.loop = new ManagedBackgroundLoop({
      name: "ContractDocumentProcessor",
      baseIntervalMs: fallbackIntervalMs,
      maxIdleIntervalMs: fallbackIntervalMs,
      activeIntervalMs: 0,
      backoffFactor: 1,
      initialDelayMs: 0,
      startupJitterMs: 0,
      tick: () => this.processNext({ backgroundProbe: true }),
      onError: () => undefined
    });
    this.loop.start();
  }

  wake() {
    this.loop?.wake();
  }

  async onModuleDestroy() {
    await this.onApplicationShutdown();
  }

  async onApplicationShutdown() {
    this.stopping = true;
    this.unsubscribeLocalWake?.();
    this.unsubscribeLocalWake = undefined;
    this.unsubscribePgNotify?.();
    this.unsubscribePgNotify = undefined;
    const activeLoop = this.loop;
    this.loop = undefined;
    if (activeLoop) {
      await activeLoop.stop();
    }
    await this.activeWork;
  }

  private resolveFallbackPollMs(): number {
    const raw = Number(process.env.CONTRACT_DOCUMENT_FALLBACK_POLL_MS?.trim());
    if (Number.isFinite(raw) && raw >= 1_000 && raw <= 300_000) {
      return Math.floor(raw);
    }
    return CONTRACT_DOCUMENT_FALLBACK_POLL_MS;
  }

  private async probePendingOrExpiredJobs(): Promise<{
    hasWork: boolean;
    hasExpiredProcessing: boolean;
  }> {
    const expiredBefore = new Date(Date.now() - PROCESSING_LEASE_MS);
    const where = {
      OR: [
        { status: "queued" },
        { status: "processing", startedAt: { lt: expiredBefore } }
      ]
    };
    const preview = await this.prisma.contractLayoutPreviewJob.findFirst({
      where,
      select: { id: true, status: true }
    });
    if (preview) {
      return { hasWork: true, hasExpiredProcessing: preview.status === "processing" };
    }
    const expiredComparison =
      typeof this.prisma.contractDocumentComparison?.findFirst === "function"
        ? await this.prisma.contractDocumentComparison.findFirst({
            where: { status: "processing", startedAt: { lt: expiredBefore } },
            select: { id: true }
          })
        : null;
    const revision = await this.prisma.contractOfflineRevision.findFirst({
      where,
      select: { id: true, status: true }
    });
    if (revision) {
      return {
        hasWork: true,
        hasExpiredProcessing: revision.status === "processing" || Boolean(expiredComparison)
      };
    }
    const document = await this.prisma.contractGeneratedDocument.findFirst({
      where,
      select: { id: true, status: true }
    });
    if (document) {
      return {
        hasWork: true,
        hasExpiredProcessing: document.status === "processing" || Boolean(expiredComparison)
      };
    }
    if (expiredComparison) {
      return { hasWork: true, hasExpiredProcessing: true };
    }
    return { hasWork: false, hasExpiredProcessing: false };
  }

  async processNext(options: { backgroundProbe?: boolean } = {}) {
    if (this.stopping || this.running) return false;
    // Recovery and job claiming write even without an HTTP request. Reuse the
    // existing contract/file freeze before reaching any database or storage.
    if (this.writeFreeze.isFrozen("contract") || this.writeFreeze.isFrozen("files")) return false;
    this.running = true;
    let finished!: () => void;
    this.activeWork = new Promise<void>((resolve) => { finished = resolve; });
    try {
      let runRecovery = true;
      if (options.backgroundProbe) {
        const probe = await this.probePendingOrExpiredJobs();
        if (this.stopping) return false;
        if (!probe.hasWork) {
          this.initialRecoveryDone = true;
          return false;
        }
        runRecovery = !this.initialRecoveryDone || probe.hasExpiredProcessing;
      }
      if (runRecovery) {
        await this.recoverExpiredJobs();
        this.initialRecoveryDone = true;
      }
      if (this.stopping) return false;
      const preview = await this.claimPreview();
      if (preview) {
        await this.processPreview(preview);
        return true;
      }
      if (this.stopping) return false;
      const offlineRevision = await this.claimOfflineRevision();
      if (offlineRevision) {
        await this.processOfflineRevision(offlineRevision);
        return true;
      }
      if (this.stopping) return false;
      const document = await this.claimDocument();
      if (!document) return false;
      await this.processDocument(document);
      return true;
    } finally {
      this.running = false;
      this.activeWork = undefined;
      finished();
    }
  }

  private async recoverExpiredJobs() {
    const expiredBefore = new Date(Date.now() - PROCESSING_LEASE_MS);
    await this.prisma.contractLayoutPreviewJob.updateMany({
      where: {
        status: "processing",
        startedAt: { lt: expiredBefore }
      },
      data: {
        status: "queued",
        startedAt: null,
        completedAt: null,
        errorMessage: null
      }
    });
    await this.prisma.contractGeneratedDocument.updateMany({
      where: {
        status: "processing",
        startedAt: { lt: expiredBefore }
      },
      data: {
        status: "queued",
        startedAt: null,
        completedAt: null,
        errorMessage: null
      }
    });
    await this.prisma.contractOfflineRevision.updateMany({
      where: {
        status: "processing",
        startedAt: { lt: expiredBefore }
      },
      data: {
        status: "queued",
        startedAt: null,
        completedAt: null,
        errorMessage: null
      }
    });
    await this.prisma.contractDocumentComparison.updateMany({
      where: {
        status: "processing",
        startedAt: { lt: expiredBefore }
      },
      data: {
        status: "queued",
        startedAt: null,
        completedAt: null,
        errorMessage: null
      }
    });
  }

  private async claimPreview() {
    const job = await this.prisma.contractLayoutPreviewJob.findFirst({
      where: { status: "queued" },
      orderBy: { createdAt: "asc" }
    });
    if (!job || this.stopping) return null;
    const startedAt = new Date();
    const claimed = await this.prisma.contractLayoutPreviewJob.updateMany({
      where: { id: job.id, status: "queued" },
      data: { status: "processing", startedAt, errorMessage: null }
    });
    return claimed.count === 1 ? { ...job, status: "processing", startedAt } : null;
  }

  private async claimDocument() {
    const job = await this.prisma.contractGeneratedDocument.findFirst({
      where: { status: "queued" },
      orderBy: { createdAt: "asc" }
    });
    if (!job || this.stopping) return null;
    const startedAt = new Date();
    const claimed = await this.prisma.contractGeneratedDocument.updateMany({
      where: { id: job.id, status: "queued" },
      data: { status: "processing", startedAt, errorMessage: null }
    });
    return claimed.count === 1 ? { ...job, status: "processing", startedAt } : null;
  }

  private async claimOfflineRevision() {
    const job = await this.prisma.contractOfflineRevision.findFirst({
      where: { status: "queued" },
      orderBy: { createdAt: "asc" }
    });
    if (!job || this.stopping) return null;
    const comparison = await this.prisma.contractDocumentComparison.findUnique({
      where: { offlineRevisionId: job.id }
    });
    if (this.stopping) return null;
    if (!comparison || comparison.status !== "queued") {
      await this.prisma.$transaction(async (tx) => {
        if (this.stopping) return;
        const errorMessage = "线下修订稿比较记录异常，请联系管理员";
        const updated = await tx.contractOfflineRevision.updateMany({
          where: { id: job.id, status: "queued" },
          data: { status: "failed", errorMessage, completedAt: new Date() }
        });
        if (updated.count !== 1) return;
        await this.audit.record(tx, {
          actorUserId: job.confirmedByUserId,
          action: "contract.offline_revision.process_failure",
          businessType: "contract_offline_revision",
          businessId: job.id,
          metadata: {
            comparisonId: comparison?.id ?? null,
            errorMessage,
            sourceRevision: job.sourceRevision
          }
        });
      });
      return null;
    }
    const startedAt = new Date();
    return this.prisma.$transaction(async (tx) => {
      if (this.stopping) return null;
      const revisionClaimed = await tx.contractOfflineRevision.updateMany({
        where: { id: job.id, status: "queued" },
        data: { status: "processing", startedAt, errorMessage: null }
      });
      if (revisionClaimed.count !== 1) return null;
      const comparisonClaimed = await tx.contractDocumentComparison.updateMany({
        where: { id: comparison.id, status: "queued" },
        data: { status: "processing", startedAt, errorMessage: null }
      });
      if (comparisonClaimed.count !== 1) {
        throw new Error("线下修订稿比较任务状态已变化");
      }
      return { ...job, status: "processing", startedAt, comparisonId: comparison.id };
    });
  }

  private async processOfflineRevision(job: {
    id: string;
    contractVersionId: string;
    negotiationRoundId: string | null;
    sourceGeneratedDocumentId: string | null;
    sourceRevision: number | null;
    fileId: string;
    previewPdfFileId: string | null;
    label: string;
    confirmedByUserId: string;
    comparisonId: string;
  }) {
    let uploadedPdfFileId: string | null = null;
    try {
      if (
        !job.negotiationRoundId ||
        !job.sourceGeneratedDocumentId ||
        job.sourceRevision === null
      ) {
        throw new Error("线下修订稿来源记录异常");
      }
      const [source, revision, version, round] = await Promise.all([
        this.prisma.contractGeneratedDocument.findUnique({
          where: { id: job.sourceGeneratedDocumentId }
        }),
        this.files.getFileBuffer(job.fileId),
        this.prisma.contractVersion.findUnique({ where: { id: job.contractVersionId } }),
        this.prisma.contractNegotiationRound.findUnique({
          where: { id: job.negotiationRoundId }
        })
      ]);
      const sourceInput = source?.inputSnapshot &&
        typeof source.inputSnapshot === "object" &&
        !Array.isArray(source.inputSnapshot)
        ? source.inputSnapshot as Prisma.JsonObject
        : null;
      const sourceDocumentContentRevision =
        sourceInput?.documentContentRevision;
      const sourceDocumentContentFingerprint =
        sourceInput?.documentContentFingerprint;
      if (
        !source?.docxFileId ||
        source.contractVersionId !== job.contractVersionId ||
        source.sourceRevision !== job.sourceRevision ||
        !Number.isInteger(sourceDocumentContentRevision) ||
        (sourceDocumentContentRevision as number) < 1 ||
        typeof sourceDocumentContentFingerprint !== "string" ||
        !SHA256_PATTERN.test(sourceDocumentContentFingerprint) ||
        !version ||
        !round ||
        round.status !== "open" ||
        round.sourceGeneratedDocumentId !== source.id
      ) {
        throw new Error("线下修订稿来源记录异常");
      }
      const sourceFile = await this.files.getFileBuffer(source.docxFileId);
      assertSafeOoxmlArchive(revision.buffer, "docx", {
        errorMessage: "合同正文文件无法安全转换，请核对文件内容"
      });
      const baseSnapshot = extractContractDocx(sourceFile.buffer);
      const revisedSnapshot = extractContractDocx(revision.buffer);
      const result = compareContractDocumentSnapshots(
        baseSnapshot,
        revisedSnapshot,
        version.clauseSnapshot,
        version.templateSnapshot
      );
      const convertedPdf = await convertDocxToPdf(revision.buffer);
      await assertContractPreviewFontOutput(convertedPdf);
      const normalizedPdf = await normalizeContractPdf(convertedPdf, []);
      const preview = await this.files.uploadPrivateFile({
        originalName: `${job.label.replace(/[\\/\0\r\n]/gu, "_")}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: normalizedPdf.buffer.length,
        uploadedByUserId: job.confirmedByUserId,
        buffer: normalizedPdf.buffer
      });
      uploadedPdfFileId = preview.id;
      const completedAt = new Date();
      await this.prisma.$transaction(async (tx) => {
        const mutationBoundary = await lockContractDraftMutationBoundary<{
          id: string;
          contractId: string;
          draftRevision: number;
          documentContentRevision: number;
          documentContentFingerprint: string | null;
          status: string;
          changeType: string | null;
        }, {
          id: string;
          voidedAt: Date | null;
        }>(tx, job.contractVersionId, {
          allowHistoricalTakeoverInspection: true,
          allowEndedApplicationInspection: true
        });
        const currentRound = await tx.contractNegotiationRound.findUnique({
          where: { id: job.negotiationRoundId! }
        });
        const version = mutationBoundary?.version;
        if (
          !mutationBoundary ||
          mutationBoundary.contract.voidedAt ||
          mutationBoundary.formalBlockers.length > 0 ||
          !version ||
          version.changeType === "historical_takeover" ||
          version.hasHistoricalTakeoverRelation === true ||
          version.status !== "draft" ||
          version.documentContentRevision !== sourceDocumentContentRevision ||
          version.documentContentFingerprint !== sourceDocumentContentFingerprint ||
          !currentRound ||
          currentRound.status !== "open"
        ) {
          const revisionUpdated = await tx.contractOfflineRevision.updateMany({
            where: { id: job.id, status: "processing" },
            data: { status: "stale", completedAt, errorMessage: null }
          });
          await tx.contractDocumentComparison.updateMany({
            where: { id: job.comparisonId, status: "processing" },
            data: { status: "stale", completedAt, errorMessage: null }
          });
          if (revisionUpdated.count === 1) {
            await this.audit.record(tx, {
              actorUserId: job.confirmedByUserId,
              action: "contract.offline_revision.process_stale",
              businessType: "contract_offline_revision",
              businessId: job.id,
              metadata: {
                comparisonId: job.comparisonId,
                orphanPdfFileId: preview.id,
                sourceRevision: job.sourceRevision
              }
            });
          }
          return;
        }
        await tx.contractDocumentDifference.deleteMany({
          where: { comparisonId: job.comparisonId }
        });
        if (result.differences.length) {
          await tx.contractDocumentDifference.createMany({
            data: result.differences.map((difference) => ({
              comparisonId: job.comparisonId,
              differenceKey: difference.differenceKey,
              sortOrder: difference.sortOrder,
              changeType: difference.changeType,
              kind: difference.kind,
              locationPath: difference.locationPath,
              basePath: difference.basePath,
              revisedPath: difference.revisedPath,
              beforeText: difference.beforeText,
              afterText: difference.afterText,
              candidate: difference.candidate
                ? (difference.candidate as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              disposition: "pending"
            }))
          });
        }
        const revisionUpdated = await tx.contractOfflineRevision.updateMany({
          where: { id: job.id, status: "processing" },
          data: {
            status: "succeeded",
            previewPdfFileId: preview.id,
            completedAt,
            errorMessage: null
          }
        });
        const comparisonUpdated = await tx.contractDocumentComparison.updateMany({
          where: { id: job.comparisonId, status: "processing" },
          data: {
            status: "succeeded",
            algorithmVersion: result.algorithmVersion,
            baseNormalizedSha256: result.baseNormalizedSha256,
            revisedNormalizedSha256: result.revisionNormalizedSha256,
            completedAt,
            errorMessage: null
          }
        });
        if (revisionUpdated.count !== 1 || comparisonUpdated.count !== 1) {
          throw new Error("线下修订稿处理状态已变化");
        }
        if (job.previewPdfFileId) {
          await this.files.linkFileReplacement(tx, {
            newFileId: preview.id,
            oldFileId: job.previewPdfFileId,
            actorUserId: job.confirmedByUserId
          });
        }
        await this.audit.record(tx, {
          actorUserId: job.confirmedByUserId,
          action: "contract.offline_revision.process_success",
          businessType: "contract_offline_revision",
          businessId: job.id,
          metadata: {
            comparisonId: job.comparisonId,
            previewPdfFileId: preview.id,
            previousPreviewPdfFileId: job.previewPdfFileId,
            replacementKind: job.previewPdfFileId
              ? "contract_offline_revision_preview_retry"
              : null,
            differenceCount: result.differences.length,
            algorithmVersion: result.algorithmVersion,
            sourceRevision: job.sourceRevision
          }
        });
      });
    } catch (cause) {
      await this.failOfflineRevision(job, cause, uploadedPdfFileId);
    }
  }

  private async processPreview(job: {
    id: string;
    layoutTemplateVersionId: string;
    sampleData: Prisma.JsonValue;
    sourceRevision: number;
    createdByUserId: string;
  }) {
    try {
      const layout = await this.prisma.contractLayoutTemplateVersion.findUnique({
        where: { id: job.layoutTemplateVersionId }
      });
      if (!layout) throw new Error("合同版式版本不存在");
      if (!["draft", "submitted"].includes(layout.status)) {
        throw new Error("合同版式版本已不可预览，请刷新后重试");
      }
      if (layout.draftRevision !== job.sourceRevision) {
        await this.markPreviewStale(job);
        return;
      }
      const billKeys = declaredBillKeys(
        layout.placeholderSchema,
        layout.inspectionReport
      );
      const values = layoutPreviewValues(job.sampleData, billKeys);
      const source = await this.files.getFileBuffer(layout.docxFileId);
      const docx = renderLayoutPreviewDocx(
        mappedLayoutSourceForVersion(source.buffer, layout),
        { values },
        requiredPlaceholderKeys(layout.placeholderSchema, layout.inspectionReport)
      );
      const pdf = await convertDocxToPdf(docx);
      await assertContractPreviewFontOutput(pdf);
      const uploaded = await this.files.uploadPrivateFile({
        originalName: `layout-preview-${job.id}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: pdf.length,
        uploadedByUserId: job.createdByUserId,
        buffer: pdf
      });
      const completedAt = new Date();
      await this.prisma.$transaction(async (tx) => {
        const currentLayout = await tx.contractLayoutTemplateVersion.findUnique({
          where: { id: job.layoutTemplateVersionId }
        });
        if (!currentLayout || !["draft", "submitted"].includes(currentLayout.status)) {
          throw new Error("合同版式版本已不可预览，请刷新后重试");
        }
        if (currentLayout.draftRevision !== job.sourceRevision) {
          await tx.contractLayoutPreviewJob.updateMany({
            where: { id: job.id, status: "processing", sourceRevision: job.sourceRevision },
            data: { status: "stale", completedAt, errorMessage: null }
          });
          return;
        }
        const updated = await tx.contractLayoutPreviewJob.updateMany({
          where: { id: job.id, status: "processing", sourceRevision: job.sourceRevision },
          data: {
            status: "succeeded",
            previewPdfFileId: uploaded.id,
            completedAt,
            errorMessage: null
          }
        });
        if (updated.count !== 1) return;
        await this.audit.record(tx, {
          actorUserId: job.createdByUserId,
          action: "contract.layout_preview.success",
          businessType: "contract_layout_preview_job",
          businessId: job.id,
          metadata: { previewPdfFileId: uploaded.id, sourceRevision: job.sourceRevision }
        });
      });
    } catch (cause) {
      await this.failPreview(job, cause);
    }
  }

  private markPreviewStale(job: { id: string; sourceRevision: number }) {
    return this.prisma.$transaction((tx) =>
      tx.contractLayoutPreviewJob.updateMany({
        where: { id: job.id, status: "processing", sourceRevision: job.sourceRevision },
        data: { status: "stale", completedAt: new Date(), errorMessage: null }
      })
    );
  }

  private async processDocument(job: {
    id: string;
    contractVersionId: string;
    purpose: string;
    sourceRevision: number;
    inputSnapshot: Prisma.JsonValue;
    createdByUserId: string;
  }) {
    const uploadedFileIds: string[] = [];
    const diagnostic = beginCon18WorkerJob(this, job);
    const stage = (name: "TEMPLATE" | "DOCX_RENDER" | "ATTACHMENTS" | "PDF_CONVERT" | "UPLOAD_DOCX" | "UPLOAD_PDF" | "PUBLISH" | "CLEANUP") => { try { diagnostic?.step(name); } catch { /* Diagnostic only. */ } };
    try {
      const snapshot = this.documentSnapshot(job.inputSnapshot);
      if([LEGACY_BODY_SIGNATURE_VERSION,LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION,GENERIC_BANK_VALUES_VERSION,GENERIC_SIGNATURE_REVIEW_VERSION,LABOR_BANK_VALUES_VERSION,LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===(snapshot.bodyDocument?.partyDetailsVersion??snapshot.partyDetailsVersion)))assertBankFieldCapacity(snapshot.renderInput.values);
      stage("TEMPLATE");
      if (snapshot.bodyDocument?.pdfEngine === "docx4j-17.3.5") await assertContractBodyPdfRuntimeLock(snapshot.bodyDocument.runtimeLockSha256!, snapshot.bodyDocument.typographyVersion);
      const template = await this.files.getFileBuffer(snapshot.templateFileId);
      if (snapshot.automaticPartyMappingGuard) assertAutomaticPartyMapping(template.buffer,snapshot.layoutSourceMapping);
      const templateKind = snapshot.equivalentBuiltInSource ? reviewedBuiltinTemplateKind(template.buffer) : builtInPartyPlacementKind(createHash("sha256").update(template.buffer).digest("hex"));
      if (snapshot.equivalentBuiltInSource) {
        const placement = snapshot.bodyDocument?.partyDetailsVersion ?? snapshot.partyDetailsVersion;
        const allowed = templateKind === "labor" ? [LABOR_GLYPH_SIGNATURE_REVIEW_VERSION,LABOR_SIGNATURE_REVIEW_VERSION] : templateKind === "generic" ? [GENERIC_SIGNATURE_REVIEW_VERSION,GENERIC_BANK_VALUES_VERSION] : ["material","mechanical"].includes(templateKind ?? "") ? [LEGACY_BODY_SIGNATURE_VERSION,LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION,SIGNATURE_SUPPLEMENT_PAGE_VERSION] : [];
        if (!placement || !allowed.some(version => version === placement)) throw new Error("合同文档输入快照格式不正确");
      }
      if (snapshot.partyDetailsVersion===LEGACY_MECHANICAL_SOURCE_BOUND_VERSION && templateKind!=="mechanical") throw new Error("合同文档输入快照格式不正确");
      if (snapshot.partyDetailsVersion===LEGACY_SIGNATURE_BANK_VERSION && !["material","mechanical"].includes(templateKind ?? "")) throw new Error("合同文档输入快照格式不正确");
      if ([GENERIC_BANK_BLANKS_PLACEMENT_VERSION,GENERIC_BANK_VALUES_VERSION].some(version=>version===snapshot.partyDetailsVersion) && templateKind !== "generic") throw new Error("合同文档输入快照格式不正确");
      if ([LABOR_PARTY_PLACEMENT_VERSION,LABOR_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.partyDetailsVersion) && templateKind !== "labor") throw new Error("合同文档输入快照格式不正确");
      if (snapshot.partyDetailsVersion || snapshot.bodyDocument?.partyDetailsVersion) { assertGenericPartySourceMapping(template.buffer,snapshot.layoutSourceMapping); assertLaborPartySourceMapping(template.buffer,snapshot.layoutSourceMapping); }
      // Old queued jobs keep their original bytes. New jobs use only the exact
      // confirmed coordinates captured when queued, never a current template.
      const source = snapshot.layoutSourceMapping === undefined ? template.buffer : mappedLayoutSourceForVersion(template.buffer, {
        docxFileId: snapshot.templateFileId,
        draftRevision: snapshot.layoutSourceMapping.draftRevision,
        placeholderSchema: { sourceMapping: snapshot.layoutSourceMapping }
      });
      if([LABOR_SIGNATURE_REVIEW_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===(snapshot.bodyDocument?.partyDetailsVersion??snapshot.partyDetailsVersion))) {
        const plan=snapshot.bodyDocument?.editPlan,layoutId=snapshot.bodyDocument?.layoutTemplateVersionId??"";
        assertSignatureSupplementMapping(template.buffer,source,layoutId,plan);
        assertLaborProtectedSignatureEdits(template.buffer,source,layoutId,plan);
        assertSignatureSupplementReview(template.buffer,source,layoutId,plan);
      }
      if (snapshot.bodyDocument && createHash("sha256").update(template.buffer).digest("hex") !== snapshot.bodyDocument.sourceSha256) throw new Error("正文所用模板已变化，请重新核对后生成");
      if (snapshot.laborMainSignaturePageVersion && createHash("sha256").update(template.buffer).digest("hex") !== REVIEWED_LABOR_SOURCE_SHA256) {
        throw new BadRequestException("劳务合同正文签署页来源已变化，请重新核对后生成");
      }
      stage("DOCX_RENDER");
      const renderedBody = snapshot.bodyDocument
        ? renderContractBody(template.buffer, source, snapshot.renderInput, snapshot.requiredKeys, snapshot.bodyDocument.layoutTemplateVersionId, snapshot.bodyDocument.editPlan,
          { allowBlankWatermark: job.purpose === "external", tableLayoutVersion: snapshot.bodyDocument.tableLayoutVersion,
            ...(Object.hasOwn(snapshot.bodyDocument, "typographyVersion") ? { typographyVersion: snapshot.bodyDocument.typographyVersion } : {}),
            ...(Object.hasOwn(snapshot.bodyDocument, "signatureDateVersion") ? { signatureDateVersion: snapshot.bodyDocument.signatureDateVersion } : {}),
            ...(Object.hasOwn(snapshot.bodyDocument, "pageNumberVersion") ? { pageNumberVersion: snapshot.bodyDocument.pageNumberVersion } : {}),
            ...(snapshot.bodyDocument.partyDetailsVersion ? { partyDetailsVersion: snapshot.bodyDocument.partyDetailsVersion } : {}),
            laborMainSignaturePageVersion: snapshot.laborMainSignaturePageVersion,
            genericSignatureHeadingVersion: snapshot.genericSignatureHeadingVersion,
            genericMappedSupplement:snapshot.mappedSignatureVersion === "built-in-mapped-signature-supplement-v1" && snapshot.bodyDocument.partyDetailsVersion===GENERIC_SIGNATURE_REVIEW_VERSION,
            mappedSignatureSupplement:snapshot.mappedSignatureVersion === "built-in-mapped-signature-supplement-v1" })
        : undefined;
      const legacySource = !renderedBody && snapshot.partyDetailsVersion ? prepareLegacyPartyRoleBindings(template.buffer, source, {signatureBankAnchor:[LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION].some(v=>v===snapshot.partyDetailsVersion),sourceBoundSystemFields:snapshot.partyDetailsVersion===LEGACY_MECHANICAL_SOURCE_BOUND_VERSION,genericMappedSupplement:snapshot.mappedSignatureVersion === "built-in-mapped-signature-supplement-v1" && snapshot.partyDetailsVersion===GENERIC_BANK_VALUES_VERSION}) : source;
      const legacyDocx = renderedBody ? undefined : renderContractDocx(legacySource, snapshot.renderInput, snapshot.requiredKeys, { allowBlankWatermark: job.purpose === "external" });
      const legacyOutput = renderedBody ? undefined : snapshot.partyDetailsVersion ? removeMechanicalPartyDetailsFromLegacyDocx(template.buffer,legacyDocx!,{rolesPrepared:true,sourceBoundSystemFields:snapshot.partyDetailsVersion===LEGACY_MECHANICAL_SOURCE_BOUND_VERSION}) : legacyDocx!;
      const docx = renderedBody ? renderedBody.docx : snapshot.laborMainSignaturePageVersion ? applyLaborMainSignaturePageToDocx(legacyOutput!, snapshot.renderInput.values) : [LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION].some(v=>v===snapshot.partyDetailsVersion) ? appendLegacySignatureBankFields(template.buffer,legacyOutput!,snapshot.renderInput.values) : [GENERIC_BANK_BLANKS_PLACEMENT_VERSION,GENERIC_BANK_VALUES_VERSION].some(version=>version===snapshot.partyDetailsVersion) ? addGenericBankBlanksToDocx(legacyOutput!,snapshot.partyDetailsVersion===GENERIC_BANK_VALUES_VERSION?snapshot.renderInput.values:undefined) : snapshot.partyDetailsVersion && templateKind === "labor" ? appendLaborFinalPartyPageToDocx(legacyOutput!, snapshot.renderInput.values,[LABOR_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.partyDetailsVersion),snapshot.partyDetailsVersion===LABOR_SIGNATURE_REVIEW_VERSION) : legacyOutput!;
      const contactLayoutDocx=snapshot.mechanicalContactLayoutVersion ? applyMechanicalContactLayout(template.buffer,docx,snapshot.mechanicalContactLayoutVersion) : docx;
      stage("ATTACHMENTS");
      const attachments: PdfAttachment[] = [];
      for (const attachment of snapshot.attachmentFiles) {
        const source = await this.files.getFileBuffer(attachment.id);
        attachments.push({
          name: attachment.originalName,
          buffer: source.buffer,
          type: contractAttachmentType(attachment.originalName, attachment.mimeType)
        });
      }
      const preserveUploadOrder = snapshot.attachmentOrderVersion === UPLOAD_ORDERED_ATTACHMENTS_VERSION;
      const templateSha256 = createHash("sha256").update(template.buffer).digest("hex");
      const completePackage = (bytes: Buffer) => completeContractDocxFontTableType(
        prepareContractBodyTableMargins(bytes, snapshot.bodyDocument?.tableLayoutVersion),
        templateSha256,
        snapshot.genericFontTableVersion,
        snapshot.genericFontTableVersion === EQUIVALENT_GENERIC_FONT_VERSION ? template.buffer : undefined
      );
      const completedPackage = completePackage(preserveUploadOrder
        ? appendDocxImageAttachments(contactLayoutDocx, attachments, { preserveUploadOrder: true })
        : appendDocxImageAttachments(contactLayoutDocx, attachments));
      const finalDocx = completedPackage.docx;
      const pdfDocx = preserveUploadOrder ? completePackage(contactLayoutDocx).docx : finalDocx;
      const finalLineBoxScope = renderedBody?.lineBoxScope ? finalizeContractBodyLineBoxScope(pdfDocx, renderedBody.lineBoxScope) : undefined;
      stage("PDF_CONVERT");
      const useDocx4j = snapshot.bodyDocument?.pdfEngine === "docx4j-17.3.5";
      const bodyConversion = useDocx4j
        ? await convertContractBodyDocxToPdf(pdfDocx, snapshot.bodyDocument!.runtimeLockSha256!, {
          ...(snapshot.bodyDocument!.typographyVersion ? { typographyVersion: snapshot.bodyDocument!.typographyVersion } : {}),
          ...([LABOR_GLYPH_PLACEMENT_VERSION,LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument!.partyDetailsVersion) ? { laborPartyNames: laborFinalPartyNames(snapshot.renderInput.values) } : {}),
          ...([LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument!.partyDetailsVersion) ? {laborBankValues:["party.owner","party.counterparty"].flatMap(alias=>["openingBank","bankAccount","paymentBank","paymentAccount"].map(field=>snapshot.renderInput.values[`${alias}.${field}`]).filter((value):value is string=>typeof value==="string"&&value!==""))} : {}),
          ...(finalLineBoxScope ? { lineBoxScope: finalLineBoxScope } : {}) }) : undefined;
      const generatedPdf = bodyConversion?.pdf ?? await convertDocxToPdf(pdfDocx);
      if (!bodyConversion) await assertContractPreviewFontOutput(generatedPdf);
      const normalized = preserveUploadOrder
        ? await normalizeContractPdf(generatedPdf, attachments, { preserveUploadOrder: true })
        : await normalizeContractPdf(generatedPdf, attachments.filter(attachment => attachment.type === "pdf"));
      // Both frozen engines finish conversion and output checks before either upload.
      stage("UPLOAD_DOCX");
      const docxFile = await this.files.uploadPrivateFile({
        originalName: `${snapshot.outputBaseName}.docx`,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: finalDocx.length,
        uploadedByUserId: job.createdByUserId,
        buffer: finalDocx
      });
      uploadedFileIds.push(docxFile.id);
      stage("UPLOAD_PDF");
      const pdfFile = await this.files.uploadPrivateFile({
        originalName: `${snapshot.outputBaseName}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: normalized.buffer.length,
        uploadedByUserId: job.createdByUserId,
        buffer: normalized.buffer
      });
      uploadedFileIds.push(pdfFile.id);
      const completedAt = new Date();
      stage("PUBLISH");
      const publishStep = (phase: Con18PublishPhase) => {
        try { diagnostic?.publishStep(phase); } catch { /* Diagnostic only. */ }
      };
      publishStep("TRANSACTION_BEGIN");
      const outcome = await this.prisma.$transaction(async (tx) => {
        publishStep("DRAFT_LOCK");
        const mutationBoundary = await lockContractDraftMutationBoundary<{
          id: string;
          contractId: string;
          draftRevision: number;
          documentContentRevision: number;
          documentContentFingerprint: string | null;
          status: string;
          changeType: string | null;
          draftData: Prisma.JsonValue;
          latestDraftPreviewDocumentId: string | null;
        }, {
          id: string;
          voidedAt: Date | null;
        }>(tx, job.contractVersionId, {
          allowHistoricalTakeoverInspection: true,
          allowEndedApplicationInspection: true
        });
        const version = mutationBoundary?.version;
        const isExternal = job.purpose === "external";
        const validVersionStatus = isExternal
          ? Boolean(version && APPROVED_EXTERNAL_VERSION_STATUSES.includes(version.status))
          : Boolean(version && version.status === "draft");
        const hasDisallowedFormalBlockers =
          !isExternal && Boolean(mutationBoundary && mutationBoundary.formalBlockers.length > 0);
        const approvalDelegate = (tx as unknown as {
          approvalInstance?: {
            findFirst?: Prisma.TransactionClient["approvalInstance"]["findFirst"];
          };
        }).approvalInstance;
        const missingExternalApproval =
          isExternal &&
          version &&
          typeof approvalDelegate?.findFirst === "function" &&
          !(await approvalDelegate.findFirst({
            where: {
              businessType: "contract_version",
              businessId: version.id,
              flowType: "contract.approve",
              status: "approved"
            },
            select: { id: true }
          }));
        if (
          !mutationBoundary ||
          mutationBoundary.contract.voidedAt ||
          hasDisallowedFormalBlockers ||
          !version ||
          version.documentContentRevision !== snapshot.documentContentRevision ||
          version.documentContentFingerprint !== snapshot.documentContentFingerprint ||
          !validVersionStatus ||
          missingExternalApproval ||
          version.changeType === "historical_takeover" ||
          version.hasHistoricalTakeoverRelation === true
        ) {
          publishStep("STALE_WRITE");
          await tx.contractGeneratedDocument.updateMany({
            where: {
              id: job.id,
              status: "processing",
              sourceRevision: job.sourceRevision
            },
            data: { status: "stale", completedAt, errorMessage: null }
          });
          publishStep("CALLBACK_RETURNED");
          return { published: false, discardFileIds: uploadedFileIds };
        }
        const draftData = version.draftData &&
          typeof version.draftData === "object" &&
          !Array.isArray(version.draftData)
          ? version.draftData
          : {};
        const selection = "companyEntitySelection" in draftData &&
          draftData.companyEntitySelection &&
          typeof draftData.companyEntitySelection === "object" &&
          !Array.isArray(draftData.companyEntitySelection)
          ? draftData.companyEntitySelection
          : {};
        const companyEntityId = "id" in selection && typeof selection.id === "string"
          ? selection.id
          : null;
        const companyVersionNo = "versionNo" in selection &&
          typeof selection.versionNo === "number" &&
          Number.isInteger(selection.versionNo)
          ? selection.versionNo
          : null;
        if (
          !isExternal &&
          version.changeType !== "change" &&
          version.changeType !== "supplement" &&
          companyEntityId &&
          companyVersionNo !== null
        ) {
          publishStep("COMPANY_LOCK");
          await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "CompanyEntity"
            WHERE "id" = ${companyEntityId}
            FOR UPDATE
          `);
          publishStep("COMPANY_READ");
          const companyEntity = await tx.companyEntity.findUnique({
            where: { id: companyEntityId }
          });
          if (
            !companyEntity ||
            !companyEntity.isActive ||
            companyEntity.dataStatus !== "complete" ||
            companyEntity.currentVersionNo !== companyVersionNo
          ) {
            publishStep("STALE_WRITE");
            await tx.contractGeneratedDocument.updateMany({
              where: {
                id: job.id,
                status: "processing",
                sourceRevision: job.sourceRevision
              },
              data: { status: "stale", completedAt, errorMessage: null }
            });
            publishStep("CALLBACK_RETURNED");
            return { published: false, discardFileIds: uploadedFileIds };
          }
        }
        publishStep("DOCUMENT_WRITE");
        const updated = await tx.contractGeneratedDocument.updateMany({
          where: {
            id: job.id,
            status: "processing",
            sourceRevision: job.sourceRevision
          },
          data: {
            status: "succeeded",
            docxFileId: docxFile.id,
            pdfFileId: pdfFile.id,
            completedAt,
            errorMessage: null,
            engineVersion: snapshot.bodyDocument?.pdfEngine === "docx4j-17.3.5" ? CONTRACT_BODY_DOCX4J_ENGINE_VERSION
              : snapshot.bodyDocument ? CONTRACT_BODY_DOCUMENT_ENGINE_VERSION : CONTRACT_DOCUMENT_ENGINE_VERSION,
            inputSnapshot: {
              // The renderer resolves the frozen profile to its effective mode.
              // Keep the queued input intact when attaching the output inspection.
              ...(job.inputSnapshot as Prisma.JsonObject),
              inspection: {
                pageCount: normalized.pageCount,
                pageSizes: normalized.pageSizes,
                warnings: normalized.warnings,
                ...(completedPackage.normalization ? { packageMetadataNormalization: completedPackage.normalization } : {}),
                ...(bodyConversion ? { runtime: { ...bodyConversion.provenance,
                  exportedDocxSha256: createHash("sha256").update(finalDocx).digest("hex"),
                  exportedPdfSha256: createHash("sha256").update(normalized.buffer).digest("hex") } } : {})
              }
            } as unknown as Prisma.InputJsonValue
          }
        });
        if (updated.count !== 1) {
          publishStep("CALLBACK_RETURNED");
          return { published: false, discardFileIds: uploadedFileIds };
        }
        publishStep("PREDECESSOR_READ");
        const predecessor = await tx.contractGeneratedDocument.findFirst({
          where:
            job.purpose === "draft" &&
            version.latestDraftPreviewDocumentId
              ? {
                  id: version.latestDraftPreviewDocumentId,
                  contractVersionId: job.contractVersionId,
                  purpose: "draft",
                  status: { in: [...ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES, "stale"] },
                  docxFileId: { not: null },
                  pdfFileId: { not: null }
                }
              : {
                  id: { not: job.id },
                  contractVersionId: job.contractVersionId,
                  purpose: job.purpose,
                  status: { in: [...ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES, "stale"] },
                  docxFileId: { not: null },
                  pdfFileId: { not: null }
                },
          orderBy: [
            { createdAt: "desc" },
            { id: "desc" }
          ],
          select: {
            id: true,
            sourceRevision: true,
            status: true,
            docxFileId: true,
            pdfFileId: true
          }
        });
        if (
          job.purpose === "draft" &&
          version.latestDraftPreviewDocumentId &&
          !predecessor
        ) {
          throw new Error("上一份合同草稿预览记录异常，请刷新后重试");
        }
        let predecessorDocumentId: string | null = null;
        let docxOldFileId: string | null = null;
        let pdfOldFileId: string | null = null;
        if (predecessor) {
          const { id, docxFileId, pdfFileId } = predecessor;
          if (
            typeof id !== "string" ||
            !id.trim() ||
            typeof docxFileId !== "string" ||
            !docxFileId.trim() ||
            typeof pdfFileId !== "string" ||
            !pdfFileId.trim()
          ) {
            throw new Error("合同生成文档前驱文件记录异常，无法接入版本链");
          }
          predecessorDocumentId = id;
          docxOldFileId = docxFileId;
          pdfOldFileId = pdfFileId;
          if (job.purpose !== "draft") {
            publishStep("FILE_REPLACEMENT");
            await this.files.linkFileReplacement(tx, {
              newFileId: docxFile.id,
              oldFileId: docxFileId,
              actorUserId: job.createdByUserId
            });
            await this.files.linkFileReplacement(tx, {
              newFileId: pdfFile.id,
              oldFileId: pdfFileId,
              actorUserId: job.createdByUserId
            });
          }
        }
        if (job.purpose === "draft") {
          publishStep("PREVIEW_POINTER");
          const pointerUpdated = this.qualifiedPreviewPointer
            ? (await tx.$queryRaw<Array<{ published: boolean }>>(Prisma.sql`
                SELECT public.jg_publish_contract_preview_pointer_v1(
                  ${job.contractVersionId}::text, ${version.draftRevision}::integer,
                  ${snapshot.documentContentRevision}::integer, ${snapshot.documentContentFingerprint}::text,
                  ${version.latestDraftPreviewDocumentId ?? null}::text, ${job.id}::text, ${job.sourceRevision}::integer
                ) AS published
              `))[0]?.published === true
            : (await tx.contractVersion.updateMany({
                where: {
                  id: job.contractVersionId,
                  documentContentRevision: snapshot.documentContentRevision,
                  documentContentFingerprint: snapshot.documentContentFingerprint,
                  latestDraftPreviewDocumentId:
                    version.latestDraftPreviewDocumentId ?? null
                },
                data: { latestDraftPreviewDocumentId: job.id }
              })).count === 1;
          if (!pointerUpdated) {
            throw new Error("合同草稿预览已被其他任务更新，请刷新后重试");
          }
          if (predecessor && docxOldFileId && pdfOldFileId) {
            publishStep("SUPERSEDE");
            const superseded = await tx.contractGeneratedDocument.updateMany({
              where: {
                id: predecessor.id,
                status: predecessor.status,
                docxFileId: docxOldFileId,
                pdfFileId: pdfOldFileId
              },
              data: {
                status: "superseded",
                docxFileId: null,
                pdfFileId: null
              }
            });
            if (superseded.count !== 1) {
              throw new Error("上一份合同草稿预览状态已变化，请刷新后重试");
            }
          }
        }
        publishStep("AUDIT");
        await this.audit.record(tx, {
          actorUserId: job.createdByUserId,
          action: "contract.document.success",
          businessType: "contract_generated_document",
          businessId: job.id,
          metadata: {
            docxFileId: docxFile.id,
            pdfFileId: pdfFile.id,
            pageCount: normalized.pageCount,
            predecessorDocumentId,
            docxOldFileId,
            docxNewFileId: docxFile.id,
            pdfOldFileId,
            pdfNewFileId: pdfFile.id,
            sourceRevision: job.sourceRevision,
            documentContentRevision: snapshot.documentContentRevision,
            documentContentFingerprint: snapshot.documentContentFingerprint,
            replacementKind: predecessorDocumentId
              ? job.purpose === "draft"
                ? "contract_draft_preview_superseded"
                : "contract_generated_document_revision"
              : null
          }
        });
        publishStep("CALLBACK_RETURNED");
        return {
          published: true,
          discardFileIds:
            job.purpose === "draft" && docxOldFileId && pdfOldFileId
              ? [docxOldFileId, pdfOldFileId]
              : []
        };
      });
      stage("CLEANUP");
      await this.files.discardUnlinkedGeneratedFiles(
        outcome.discardFileIds,
        job.createdByUserId
      );
      try { diagnostic?.success(); } catch { /* Diagnostic only. */ }
    } catch (cause) {
      try { diagnostic?.fail(cause); } catch { /* Preserve the original failure. */ }
      await this.failDocument(job, cause, uploadedFileIds);
      await this.files.discardUnlinkedGeneratedFiles(
        uploadedFileIds,
        job.createdByUserId
      );
    }
  }

  private async failPreview(
    job: { id: string; createdByUserId: string; sourceRevision: number },
    cause: unknown
  ) {
    const errorMessage = this.errorMessage(
      cause,
      "合同版式预览生成失败，请检查版式和预览数据后重试"
    );
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.contractLayoutPreviewJob.updateMany({
        where: { id: job.id, status: "processing", sourceRevision: job.sourceRevision },
        data: { status: "failed", errorMessage, completedAt: new Date() }
      });
      if (updated.count !== 1) return;
      await this.audit.record(tx, {
        actorUserId: job.createdByUserId,
        action: "contract.layout_preview.failure",
        businessType: "contract_layout_preview_job",
        businessId: job.id,
        metadata: { errorMessage, sourceRevision: job.sourceRevision }
      });
    });
  }

  private async failDocument(
    job: { id: string; createdByUserId: string; sourceRevision: number },
    cause: unknown,
    uploadedFileIds: string[]
  ) {
    const errorMessage = this.errorMessage(
      cause,
      "合同文档生成失败，请检查模板和附件后重试"
    );
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.contractGeneratedDocument.updateMany({
        where: {
          id: job.id,
          status: "processing",
          sourceRevision: job.sourceRevision
        },
        data: { status: "failed", errorMessage, completedAt: new Date() }
      });
      if (updated.count !== 1) return;
      await this.audit.record(tx, {
        actorUserId: job.createdByUserId,
        action: "contract.document.failure",
        businessType: "contract_generated_document",
        businessId: job.id,
        metadata: { errorMessage, orphanFileIds: uploadedFileIds }
      });
    });
  }

  private async failOfflineRevision(
    job: {
      id: string;
      comparisonId: string;
      confirmedByUserId: string;
      sourceRevision: number | null;
    },
    _cause: unknown,
    orphanPdfFileId: string | null
  ) {
    const errorMessage = "线下修订稿解析、比较或 PDF 生成失败，请检查 DOCX 后重试";
    await this.prisma.$transaction(async (tx) => {
      const revisionUpdated = await tx.contractOfflineRevision.updateMany({
        where: { id: job.id, status: "processing" },
        data: { status: "failed", errorMessage, completedAt: new Date() }
      });
      if (revisionUpdated.count !== 1) return;
      await tx.contractDocumentComparison.updateMany({
        where: { id: job.comparisonId, status: "processing" },
        data: { status: "failed", errorMessage, completedAt: new Date() }
      });
      await this.audit.record(tx, {
        actorUserId: job.confirmedByUserId,
        action: "contract.offline_revision.process_failure",
        businessType: "contract_offline_revision",
        businessId: job.id,
        metadata: {
          comparisonId: job.comparisonId,
          errorMessage,
          orphanPdfFileId,
          sourceRevision: job.sourceRevision
        }
      });
    });
  }

  private documentSnapshot(value: Prisma.JsonValue): Omit<ContractDocumentInputSnapshot, "partyDetailsVersion" | "bodyDocument"> & { partyDetailsVersion?: PartyPlacementVersion; bodyDocument?: Omit<NonNullable<ContractDocumentInputSnapshot["bodyDocument"]>, "partyDetailsVersion"> & { partyDetailsVersion?: PartyPlacementVersion }; equivalentBuiltInSource: boolean; automaticPartyMappingGuard: boolean } {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("合同文档输入快照格式不正确");
    }
    const raw = value as unknown as ContractDocumentInputSnapshot;
    const frozenTag=raw.bodyDocument?.partyDetailsVersion ?? raw.partyDetailsVersion;
    const automaticPartyMappingGuard=typeof frozenTag==="string" && frozenTag.startsWith(AUTOMATIC_PARTY_GUARD_PREFIX);
    const guardedTag=automaticPartyMappingGuard ? (frozenTag as string).slice(AUTOMATIC_PARTY_GUARD_PREFIX.length) : frozenTag;
    const bankBound=typeof guardedTag==="string" && guardedTag.startsWith(COMPANY_BANK_BINDING_GATE);
    if(bankBound&&!automaticPartyMappingGuard)throw new Error("合同文档输入快照格式不正确");
    const bankTag=bankBound ? (guardedTag as string).slice(COMPANY_BANK_BINDING_GATE.length) : guardedTag;
    const equivalentBuiltInSource=typeof bankTag==="string" && bankTag.startsWith("built-in-equivalent-v1:");
    const rawTag=equivalentBuiltInSource ? (bankTag as string).slice("built-in-equivalent-v1:".length) : bankTag;
    if (equivalentBuiltInSource && ![MAPPED_MATERIAL_SIGNATURE_GATE,MAPPED_GENERIC_BODY_GATE,MAPPED_GENERIC_LEGACY_GATE,LEGACY_BODY_SIGNATURE_VERSION,LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION,LABOR_SIGNATURE_REVIEW_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===rawTag)) throw new Error("合同文档输入快照格式不正确");
    const gates=new Map<string,PartyPlacementVersion>([[MAPPED_MATERIAL_SIGNATURE_GATE,SIGNATURE_SUPPLEMENT_PAGE_VERSION],[MAPPED_GENERIC_BODY_GATE,GENERIC_SIGNATURE_REVIEW_VERSION],[MAPPED_GENERIC_LEGACY_GATE,GENERIC_BANK_VALUES_VERSION]]);
    const mappedCanonical=typeof rawTag==="string"?gates.get(rawTag):undefined;
    const canonical=mappedCanonical;
    if (Object.hasOwn(raw, "imagePlacementVersion")) throw new Error("合同文档输入快照格式不正确");
    if(raw.mappedSignatureVersion!==undefined || mappedCanonical!==undefined){
      if(raw.mappedSignatureVersion!=="built-in-mapped-signature-supplement-v1" || !mappedCanonical || (rawTag===MAPPED_GENERIC_LEGACY_GATE ? raw.bodyDocument!==undefined : raw.bodyDocument===undefined)) throw new Error("合同文档输入快照格式不正确");
    }
    const snapshot={...raw,equivalentBuiltInSource,automaticPartyMappingGuard,...(raw.bodyDocument ? {bodyDocument:{...raw.bodyDocument,partyDetailsVersion:canonical ?? rawTag}} : {}),...(raw.partyDetailsVersion ? {partyDetailsVersion:canonical ?? rawTag} : {})} as Omit<ContractDocumentInputSnapshot,"partyDetailsVersion"|"bodyDocument"> & {partyDetailsVersion?:PartyPlacementVersion;bodyDocument?:Omit<NonNullable<ContractDocumentInputSnapshot["bodyDocument"]>,"partyDetailsVersion"> & {partyDetailsVersion?:PartyPlacementVersion};equivalentBuiltInSource:boolean;automaticPartyMappingGuard:boolean};
    if (
      !Number.isInteger(snapshot.documentContentRevision) ||
      snapshot.documentContentRevision < 1 ||
      typeof snapshot.documentContentFingerprint !== "string" ||
      !SHA256_PATTERN.test(snapshot.documentContentFingerprint) ||
      typeof snapshot.templateFileId !== "string" ||
      typeof snapshot.outputBaseName !== "string" ||
      !snapshot.outputBaseName.trim() ||
      !snapshot.renderInput ||
      typeof snapshot.renderInput.values !== "object" ||
      (snapshot.requiredKeys !== undefined && !Array.isArray(snapshot.requiredKeys)) ||
      !Array.isArray(snapshot.attachmentFiles) ||
      (snapshot.attachmentOrderVersion !== undefined && snapshot.attachmentOrderVersion !== UPLOAD_ORDERED_ATTACHMENTS_VERSION)
    ) {
      throw new Error("合同文档输入快照格式不正确");
    }
    if (snapshot.bodyDocument !== undefined && (!snapshot.bodyDocument || typeof snapshot.bodyDocument !== "object" || Array.isArray(snapshot.bodyDocument) || snapshot.bodyDocument.protocolVersion !== 1 || typeof snapshot.bodyDocument.layoutTemplateVersionId !== "string" || !SHA256_PATTERN.test(snapshot.bodyDocument.sourceSha256))) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.partyDetailsVersion !== undefined && (![LEGACY_SIGNATURE_BANK_VERSION,LEGACY_MECHANICAL_SOURCE_BOUND_VERSION,BUILT_IN_PARTY_PLACEMENT_VERSION,GENERIC_BANK_BLANKS_PLACEMENT_VERSION,GENERIC_BANK_VALUES_VERSION,LABOR_PARTY_PLACEMENT_VERSION,LABOR_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.partyDetailsVersion) || snapshot.bodyDocument !== undefined)) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.laborMainSignaturePageVersion !== undefined &&
        (snapshot.laborMainSignaturePageVersion !== LABOR_MAIN_SIGNATURE_PAGE_VERSION || equivalentBuiltInSource ||
          (snapshot.bodyDocument ? snapshot.bodyDocument.partyDetailsVersion !== LABOR_GLYPH_SIGNATURE_REVIEW_VERSION ||
              snapshot.bodyDocument.sourceSha256 !== REVIEWED_LABOR_SOURCE_SHA256
            : snapshot.partyDetailsVersion !== LABOR_SIGNATURE_REVIEW_VERSION))) {
      throw new Error("合同文档输入快照格式不正确");
    }
    if (snapshot.mechanicalContactLayoutVersion !== undefined && snapshot.mechanicalContactLayoutVersion !== MECHANICAL_CONTACT_LAYOUT_VERSION && snapshot.mechanicalContactLayoutVersion !== MECHANICAL_CONTACT_LAYOUT_V1) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.genericSignatureHeadingVersion !== undefined &&
        (snapshot.genericSignatureHeadingVersion !== GENERIC_SIGNATURE_HEADING_VERSION || equivalentBuiltInSource ||
          snapshot.bodyDocument?.partyDetailsVersion !== GENERIC_SIGNATURE_REVIEW_VERSION ||
          builtInPartyPlacementKind(snapshot.bodyDocument.sourceSha256) !== "generic")) {
      throw new Error("合同文档输入快照格式不正确");
    }
    if (snapshot.genericFontTableVersion !== undefined && snapshot.genericFontTableVersion !== BUILT_IN_GENERIC_FONT_VERSION && !(snapshot.genericFontTableVersion === EQUIVALENT_GENERIC_FONT_VERSION && equivalentBuiltInSource)) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.mappedSignatureVersion !== undefined && (snapshot.mappedSignatureVersion !== "built-in-mapped-signature-supplement-v1" || ![SIGNATURE_SUPPLEMENT_PAGE_VERSION,GENERIC_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument?.partyDetailsVersion) && snapshot.partyDetailsVersion !== GENERIC_BANK_VALUES_VERSION)) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.bodyDocument?.partyDetailsVersion !== undefined && (![LEGACY_BODY_SIGNATURE_VERSION,BUILT_IN_PARTY_PLACEMENT_VERSION,SIGNATURE_SUPPLEMENT_PLACEMENT_VERSION,SIGNATURE_SUPPLEMENT_COMPANY_VERSION,SIGNATURE_SUPPLEMENT_PAGE_VERSION,GENERIC_BANK_BLANKS_PLACEMENT_VERSION,GENERIC_BANK_VALUES_VERSION,GENERIC_SIGNATURE_REVIEW_VERSION,LABOR_PARTY_PLACEMENT_VERSION,LABOR_GLYPH_PLACEMENT_VERSION,LABOR_BANK_VALUES_VERSION,LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].includes(snapshot.bodyDocument.partyDetailsVersion) || (!equivalentBuiltInSource && (!builtInPartyPlacementKind(snapshot.bodyDocument.sourceSha256) || ([LEGACY_BODY_SIGNATURE_VERSION,SIGNATURE_SUPPLEMENT_PLACEMENT_VERSION,SIGNATURE_SUPPLEMENT_COMPANY_VERSION,SIGNATURE_SUPPLEMENT_PAGE_VERSION].some(version=>version===snapshot.bodyDocument!.partyDetailsVersion)&&!(["mechanical","material"].includes(builtInPartyPlacementKind(snapshot.bodyDocument.sourceSha256) ?? ""))) || ([GENERIC_BANK_BLANKS_PLACEMENT_VERSION,GENERIC_BANK_VALUES_VERSION,GENERIC_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument!.partyDetailsVersion)&&builtInPartyPlacementKind(snapshot.bodyDocument.sourceSha256)!=="generic") || ([LABOR_PARTY_PLACEMENT_VERSION,LABOR_GLYPH_PLACEMENT_VERSION,LABOR_BANK_VALUES_VERSION,LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_SIGNATURE_REVIEW_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument!.partyDetailsVersion)&&builtInPartyPlacementKind(snapshot.bodyDocument.sourceSha256)!=="labor"))))) throw new Error("合同文档输入快照格式不正确");
    if ([LABOR_GLYPH_PLACEMENT_VERSION,LABOR_GLYPH_BANK_VALUES_VERSION,LABOR_GLYPH_SIGNATURE_REVIEW_VERSION].some(version=>version===snapshot.bodyDocument?.partyDetailsVersion) && snapshot.bodyDocument?.pdfEngine !== "docx4j-17.3.5") throw new Error("合同文档输入快照格式不正确");
    if (snapshot.bodyDocument?.pdfEngine !== undefined && (snapshot.bodyDocument.pdfEngine !== "docx4j-17.3.5" || typeof snapshot.bodyDocument.runtimeLockSha256 !== "string" || !SHA256_PATTERN.test(snapshot.bodyDocument.runtimeLockSha256))) throw new Error("合同文档输入快照格式不正确");
    if (snapshot.bodyDocument?.pdfEngine === undefined && snapshot.bodyDocument?.runtimeLockSha256 !== undefined) throw new Error("合同文档输入快照格式不正确");
    const values = snapshot.renderInput.values;
    const hasBodyVersion = Boolean(snapshot.bodyDocument && Object.hasOwn(snapshot.bodyDocument, "renderSemanticVersion"));
    const hasValueVersion = Boolean(values && Object.hasOwn(values, "contract.renderSemanticVersion"));
    if ((hasBodyVersion || hasValueVersion) && (!hasBodyVersion || !hasValueVersion ||
      snapshot.bodyDocument?.renderSemanticVersion !== CONTRACT_BODY_MONEY_SEMANTICS_VERSION ||
      values["contract.renderSemanticVersion"] !== CONTRACT_BODY_MONEY_SEMANTICS_VERSION)) {
      throw new Error("合同文书金额口径版本无法核对，请联系管理员处理");
    }
    const hasBodyLayoutVersion = Boolean(snapshot.bodyDocument && Object.hasOwn(snapshot.bodyDocument, "tableLayoutVersion"));
    const hasValueLayoutVersion = Boolean(values && Object.hasOwn(values, "contract.tableLayoutVersion"));
    if ((hasBodyLayoutVersion || hasValueLayoutVersion) && (!hasBodyLayoutVersion || !hasValueLayoutVersion ||
      !isContractBodyTableLayoutVersion(snapshot.bodyDocument?.tableLayoutVersion) ||
      values["contract.tableLayoutVersion"] !== snapshot.bodyDocument?.tableLayoutVersion)) {
      throw new Error("合同文书表格版式版本无法核对，请联系管理员处理");
    }
    if (snapshot.bodyDocument?.typographyVersion === REVIEWED_MATERIAL_TYPOGRAPHY_V4_VERSION && snapshot.bodyDocument?.pdfEngine !== "docx4j-17.3.5") {
      throw new Error("合同正文纸面运行版本无法核对，请联系管理员处理");
    }
    const hasPageBody = Boolean(snapshot.bodyDocument && Object.hasOwn(snapshot.bodyDocument, "pageNumberVersion"));
    const hasPageValue = Object.hasOwn(values, "contract.pageNumberVersion");
    if ((snapshot.bodyDocument?.typographyVersion === REVIEWED_ORIGINAL_MECHANICAL_TYPOGRAPHY_VERSION ||
      values["contract.typographyVersion"] === REVIEWED_ORIGINAL_MECHANICAL_TYPOGRAPHY_VERSION) && (!hasPageBody || !hasPageValue)) {
      throw new Error("合同页码呈现版本无法核对，请联系管理员处理");
    }
    if ((hasPageBody || hasPageValue) && (!hasPageBody || !hasPageValue ||
      snapshot.bodyDocument?.pageNumberVersion !== REVIEWED_ORIGINAL_MECHANICAL_PAGE_NUMBER_VERSION || values["contract.pageNumberVersion"] !== REVIEWED_ORIGINAL_MECHANICAL_PAGE_NUMBER_VERSION ||
      snapshot.bodyDocument?.sourceSha256 !== REVIEWED_ORIGINAL_MECHANICAL_SOURCE_SHA256 || snapshot.bodyDocument?.pdfEngine !== "docx4j-17.3.5" ||
      snapshot.bodyDocument?.renderSemanticVersion !== CONTRACT_BODY_MONEY_SEMANTICS_VERSION ||
      ((Object.hasOwn(snapshot.bodyDocument, "typographyVersion") || Object.hasOwn(values, "contract.typographyVersion")) &&
        (snapshot.bodyDocument?.typographyVersion !== REVIEWED_ORIGINAL_MECHANICAL_TYPOGRAPHY_VERSION || values["contract.typographyVersion"] !== REVIEWED_ORIGINAL_MECHANICAL_TYPOGRAPHY_VERSION)) ||
      Object.hasOwn(snapshot.bodyDocument, "signatureDateVersion") || Object.hasOwn(values, "contract.signatureDateVersion") || Object.hasOwn(values, "contract.reviewedLaborTaxBindingVersion"))) {
      throw new Error("合同页码呈现版本无法核对，请联系管理员处理");
    }
    const hasDateBody = Boolean(snapshot.bodyDocument && Object.hasOwn(snapshot.bodyDocument, "signatureDateVersion"));
    const hasDateValue = Object.hasOwn(values, "contract.signatureDateVersion");
    if ((hasDateBody || hasDateValue) && (!hasDateBody || !hasDateValue ||
      snapshot.bodyDocument?.signatureDateVersion !== REVIEWED_MATERIAL_SIGNATURE_DATE_VERSION || values["contract.signatureDateVersion"] !== REVIEWED_MATERIAL_SIGNATURE_DATE_VERSION ||
      snapshot.bodyDocument?.sourceSha256 !== REVIEWED_MATERIAL_SOURCE_SHA256 || snapshot.bodyDocument?.typographyVersion !== REVIEWED_MATERIAL_TYPOGRAPHY_V4_VERSION ||
      snapshot.bodyDocument?.pdfEngine !== "docx4j-17.3.5")) {
      throw new Error("合同签署日期呈现版本无法核对，请联系管理员处理");
    }
    const hasBodyTypography = Boolean(snapshot.bodyDocument && Object.hasOwn(snapshot.bodyDocument, "typographyVersion"));
    const hasValueTypography = Object.hasOwn(values, "contract.typographyVersion");
    if ((hasBodyTypography || hasValueTypography) && (!hasBodyTypography || !hasValueTypography ||
      !isReviewedTypographyVersion(snapshot.bodyDocument?.typographyVersion) ||
      values["contract.typographyVersion"] !== snapshot.bodyDocument?.typographyVersion ||
      snapshot.bodyDocument?.sourceSha256 !== reviewedTypographySourceSha256(snapshot.bodyDocument?.typographyVersion) ||
      (snapshot.bodyDocument?.typographyVersion === REVIEWED_LABOR_TYPOGRAPHY_VERSION
        ? !Object.hasOwn(values, "contract.reviewedLaborTaxBindingVersion")
        : Object.hasOwn(values, "contract.reviewedLaborTaxBindingVersion")))) {
      throw new Error("合同正文字体呈现版本无法核对，请联系管理员处理");
    }
    if (Object.hasOwn(values, "contract.reviewedLaborTaxBindingVersion") &&
      (values["contract.reviewedLaborTaxBindingVersion"] !== REVIEWED_LABOR_TAX_BINDING_VERSION ||
        snapshot.bodyDocument?.sourceSha256 !== REVIEWED_LABOR_SOURCE_SHA256 ||
        values["contract.renderSemanticVersion"] !== CONTRACT_BODY_MONEY_SEMANTICS_VERSION ||
        !["tax_inclusive", "tax_exclusive"].includes(values["contract.amountBasis"] as string) ||
        typeof values["contract.taxRateLabel"] !== "string" || !/^(?:待补充|\d+(?:\.\d+)?%)$/u.test(values["contract.taxRateLabel"] as string))) {
      throw new Error("合同正文税率呈现版本无法核对，请联系管理员处理");
    }
    return {
      ...snapshot,
      requiredKeys: snapshot.requiredKeys ?? []
    };
  }


  private errorMessage(cause: unknown, fallback: string) {
    let message: string;
    try {
      message = cause instanceof Error ? cause.message : String(cause);
    } catch {
      return fallback;
    }
    return SAFE_PERSISTED_ERROR_MESSAGES.has(message)
      ? message.slice(0, ERROR_MESSAGE_LIMIT)
      : fallback;
  }
}
