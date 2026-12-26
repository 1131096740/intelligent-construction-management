import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { approvalDateTime } from "../approval/approval-date";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf,
  validateRasterImageToDataUri
} from "../pdf/html-to-pdf";
import {
  VOUCHER_PDF_TOKENS,
  buildPdfHeaderTemplate,
  buildPdfPageNumberFooterTemplate,
  buildVoucherBaseCss,
  formatVoucherCurrency
} from "../pdf/voucher-pdf-styles";
import {
  SPOT_PROCUREMENT_BUSINESS_TYPES,
  SPOT_PROCUREMENT_RECEIPT_MAX_PHOTO_COUNT,
  SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY
} from "./spot-procurement.constants";

export const RECEIPT_PDF_BUSINESS_TYPE =
  SPOT_PROCUREMENT_BUSINESS_TYPES.receipt;
export const RECEIPT_PDF_TEMPLATE_KEY =
  SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY;

const RECEIPT_PDF_REFRESH_ACTION = "spot_procurement.receipt.pdf.refresh";
const RECEIPT_PDF_REFRESH_FAILED_ACTION =
  "spot_procurement.receipt.pdf.refresh_failed";
const RECEIPT_PDF_ORPHAN_ACTION = "spot_procurement.receipt.pdf.orphan_file";
const A4_LANDSCAPE_WIDTH_PT = 841.89;
const A4_LANDSCAPE_HEIGHT_PT = 595.28;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const RECEIPT_PDF_MAX_EVIDENCE_BYTES = 96 * 1024 * 1024;

type ReceiptPdfClient = Pick<
  Prisma.TransactionClient,
  | "$queryRaw"
  | "spotProcurementReceipt"
  | "spotProcurementReceiptRevision"
  | "spotProcurementReceiptLine"
  | "spotProcurementReceiptPhoto"
  | "spotProcurementReceiptReview"
  | "spotProcurementReceiptDelegation"
  | "spotProcurement"
  | "spotProcurementVersion"
  | "spotProcurementLine"
  | "project"
  | "user"
  | "pdfDocument"
  | "fileObject"
  | "auditLog"
>;

export interface ReceiptPdfProjection {
  sourceRevisionNo?: number;
  reviewId?: string;
}

export interface ReceiptPdfSnapshotToken {
  receiptId: string;
  receiptUpdatedAt: string;
  currentRevisionNo: number;
  receiptStatus: string;
  sourceRevisionNo: number;
  sourceRevisionUpdatedAt: string;
  reviewId: string | null;
  latestReviewId: string | null;
  factFingerprint: string;
}

export interface ReceiptPdfLine {
  sortOrder: number;
  materialName: string;
  specification: string | null;
  unit: string;
  frozenUnitPrice: string;
  approvedQuantity: string;
  qualifiedQuantity: string;
  unqualifiedQuantity: string;
  freeGiftQuantity: string;
  discrepancy: string;
  note: string;
  actualCostCents: bigint;
}

export interface ReceiptPdfReview {
  id: string;
  decision: string;
  conclusion: string;
  reviewerName: string;
  reviewedAt: Date;
  comment: string | null;
  targetReviewId: string | null;
}

export interface ReceiptPdfPhotoFact {
  id: string;
  receiptRevisionNo: number;
  watermarkedFileId: string;
  watermarkedSha256: string;
  category: string;
  source: string;
  note: string | null;
  appendReason: string | null;
  uploadedByName: string;
  serverRecordedAt: Date;
  lockedAt: Date;
}

export interface ReceiptPdfEvidencePhoto
  extends Omit<ReceiptPdfPhotoFact, "watermarkedSha256" | "lockedAt"> {
  buffer: Buffer;
}

export interface ReceiptPdfRenderInput {
  projectCode: string;
  projectName: string;
  procurementCode: string;
  procurementVersionNo: number;
  receiptRevisionNo: number;
  receiptStatus: string;
  supplierName: string;
  handlerName: string;
  submittedByName: string;
  submittedAt: Date | null;
  delegationSummary: string;
  receiptNote: string | null;
  approvedAmountCents: bigint;
  actualCostCents: bigint;
  differenceAmountCents: bigint;
  lines: ReceiptPdfLine[];
  review: ReceiptPdfReview | null;
  photos: ReceiptPdfEvidencePhoto[];
  generatedAt: Date;
}

export interface ReceiptPdfSnapshot {
  token: ReceiptPdfSnapshotToken;
  renderInput: ReceiptPdfRenderInput;
  photoFacts: ReceiptPdfPhotoFact[];
}

@Injectable()
export class SpotProcurementReceiptPdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileService,
    private readonly audit: AuditService
  ) {}

  /**
   * 收货业务动作提交后的容错入口。PDF 失败只留审计，不反向回滚复核。
   */
  async tryRefreshLatest(
    receiptId: string,
    actorUserId: string,
    trigger: string,
    projection: ReceiptPdfProjection = {}
  ): Promise<void> {
    try {
      await this.refreshLatest(receiptId, actorUserId, trigger, projection);
    } catch (error) {
      await this.recordRefreshFailure(
        receiptId,
        actorUserId,
        trigger,
        projection,
        error
      ).catch(() => undefined);
    }
  }

  /**
   * 生成并原子切换收货确认单的唯一最新 PDF 指针。
   * 渲染和文件 IO 在事务外；关联前以收货根行锁重新校验完整快照。
   */
  async refreshLatest(
    receiptId: string,
    actorUserId: string,
    trigger: string,
    projection: ReceiptPdfProjection = {}
  ) {
    const normalizedReceiptId = requiredId(receiptId, "收货单编号缺失");
    const normalizedActorUserId = requiredId(actorUserId, "PDF 生成人缺失");
    const normalizedTrigger = requiredId(trigger, "PDF 刷新来源缺失");
    const normalizedProjection = normalizeProjection(projection);

    const source = await this.prisma.$transaction(
      async (tx) => {
        const snapshot = await this.loadSourceSnapshot(
          tx,
          normalizedReceiptId,
          normalizedProjection
        );
        const currentPdf = await this.findCurrentPdfForSnapshot(
          tx,
          normalizedReceiptId,
          snapshot.token
        );
        return currentPdf ? { currentPdf } : { snapshot };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    if ("currentPdf" in source) {
      return source.currentPdf;
    }

    const { snapshot } = source;
    const evidence = await this.loadWatermarkedEvidence(snapshot.photoFacts);
    const renderInput: ReceiptPdfRenderInput = {
      ...snapshot.renderInput,
      photos: evidence,
      generatedAt: new Date()
    };
    const buffer = await this.renderPdf(renderInput);
    const file = await this.files.uploadPrivateFile({
      buffer,
      originalName: receiptPdfFileName(renderInput),
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: normalizedActorUserId
    });

    let orphanReason: ReceiptPdfOrphanReason = "association_failed";
    let associationResult: {
      pdfDocument: Awaited<ReturnType<Prisma.TransactionClient["pdfDocument"]["create"]>>;
      uploadedFileLinked: boolean;
    };
    try {
      associationResult = await this.prisma.$transaction(async (tx) => {
        await this.lockReceipt(tx, normalizedReceiptId);
        const currentSnapshot = await this.loadSourceSnapshot(
          tx,
          normalizedReceiptId,
          normalizedProjection
        );
        if (!sameSnapshotToken(snapshot.token, currentSnapshot.token)) {
          orphanReason = "stale_snapshot";
          throw new Error("收货或复核事实已变化，本次 PDF 不再关联");
        }

        const alreadyCurrent = await this.findCurrentPdfForSnapshot(
          tx,
          normalizedReceiptId,
          currentSnapshot.token
        );
        if (alreadyCurrent) {
          return { pdfDocument: alreadyCurrent, uploadedFileLinked: false };
        }

        const existing = await tx.pdfDocument.findFirst({
          where: {
            businessType: RECEIPT_PDF_BUSINESS_TYPE,
            businessId: normalizedReceiptId,
            templateKey: RECEIPT_PDF_TEMPLATE_KEY
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        const oldFileId = existing?.fileId ?? null;
        let pdfDocument;
        if (existing) {
          await this.files.linkFileReplacement(tx, {
            newFileId: file.id,
            oldFileId: existing.fileId,
            actorUserId: normalizedActorUserId
          });
          pdfDocument = await tx.pdfDocument.update({
            where: { id: existing.id },
            data: { fileId: file.id }
          });
        } else {
          pdfDocument = await tx.pdfDocument.create({
            data: {
              businessType: RECEIPT_PDF_BUSINESS_TYPE,
              businessId: normalizedReceiptId,
              fileId: file.id,
              templateKey: RECEIPT_PDF_TEMPLATE_KEY
            }
          });
        }

        await this.audit.record(tx, {
          actorUserId: normalizedActorUserId,
          action: RECEIPT_PDF_REFRESH_ACTION,
          businessType: RECEIPT_PDF_BUSINESS_TYPE,
          businessId: normalizedReceiptId,
          metadata: {
            pdfDocumentId: pdfDocument.id,
            newFileId: file.id,
            oldFileId,
            trigger: normalizedTrigger,
            templateKey: RECEIPT_PDF_TEMPLATE_KEY,
            sourceRevisionNo: snapshot.token.sourceRevisionNo,
            reviewId: snapshot.token.reviewId,
            sourceSnapshotToken: { ...snapshot.token }
          }
        });
        return { pdfDocument, uploadedFileLinked: true };
      });
    } catch (error) {
      await this.handleUnlinkedFile({
        receiptId: normalizedReceiptId,
        actorUserId: normalizedActorUserId,
        trigger: normalizedTrigger,
        orphanFileId: file.id,
        reason: orphanReason
      });
      throw error;
    }

    if (!associationResult.uploadedFileLinked) {
      await this.handleUnlinkedFile({
        receiptId: normalizedReceiptId,
        actorUserId: normalizedActorUserId,
        trigger: normalizedTrigger,
        orphanFileId: file.id,
        reason: "already_current"
      });
    }
    return associationResult.pdfDocument;
  }

  private async loadSourceSnapshot(
    client: ReceiptPdfClient,
    receiptId: string,
    projection: ReceiptPdfProjection
  ): Promise<ReceiptPdfSnapshot> {
    const receipt = await client.spotProcurementReceipt.findUnique({
      where: { id: receiptId },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        procurementVersionId: true,
        status: true,
        currentRevisionNo: true,
        handlerUserId: true,
        note: true,
        actualCostCents: true,
        firstSubmittedAt: true,
        submittedAt: true,
        submittedByUserId: true,
        submissionDelegationId: true,
        lockedAt: true,
        createdByUserId: true,
        createdAt: true,
        updatedAt: true
      }
    });
    if (!receipt) {
      throw new Error("零星采购收货单不存在");
    }

    const reviews = await client.spotProcurementReceiptReview.findMany({
      where: { receiptId },
      orderBy: [{ sequenceNo: "asc" }, { id: "asc" }]
    });
    const latestReview = reviews.at(-1) ?? null;
    const requestedReview = projection.reviewId
      ? reviews.find((review) => review.id === projection.reviewId) ?? null
      : null;
    if (projection.reviewId && !requestedReview) {
      throw new Error("指定的收货复核记录不存在");
    }
    // 历史刷新不得在新复核事实出现后反向覆盖最新指针。
    if (requestedReview && latestReview?.id !== requestedReview.id) {
      throw new Error("指定的收货复核已不是最新事实");
    }

    const sourceRevisionNo =
      projection.sourceRevisionNo ??
      requestedReview?.receiptRevisionNo ??
      receipt.currentRevisionNo;
    if (
      !Number.isSafeInteger(sourceRevisionNo) ||
      sourceRevisionNo <= 0 ||
      sourceRevisionNo > receipt.currentRevisionNo
    ) {
      throw new Error("收货 PDF 源修订号不正确");
    }
    if (
      requestedReview &&
      requestedReview.receiptRevisionNo !== sourceRevisionNo
    ) {
      throw new Error("收货 PDF 源修订与复核记录不一致");
    }

    const revision = await client.spotProcurementReceiptRevision.findUnique({
      where: {
        receiptId_revisionNo: { receiptId, revisionNo: sourceRevisionNo }
      }
    });
    if (!revision) {
      throw new Error("收货 PDF 对应修订不存在");
    }
    const selectedReview =
      requestedReview ??
      (latestReview &&
      latestReview.receiptRevisionNo === sourceRevisionNo &&
      latestReview.procurementId === revision.procurementId &&
      latestReview.procurementVersionId === revision.procurementVersionId
        ? latestReview
        : null);

    const [
      procurement,
      version,
      project,
      procurementLines,
      receiptLines,
      versionRevisions,
      delegation
    ] = await Promise.all([
      client.spotProcurement.findUnique({ where: { id: revision.procurementId } }),
      client.spotProcurementVersion.findUnique({
        where: { id: revision.procurementVersionId }
      }),
      client.project.findUnique({ where: { id: receipt.projectId } }),
      client.spotProcurementLine.findMany({
        where: { versionId: revision.procurementVersionId },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      client.spotProcurementReceiptLine.findMany({
        where: {
          receiptId,
          receiptRevisionNo: sourceRevisionNo,
          procurementId: revision.procurementId,
          procurementVersionId: revision.procurementVersionId
        },
        orderBy: { id: "asc" }
      }),
      client.spotProcurementReceiptRevision.findMany({
        where: {
          receiptId,
          procurementId: revision.procurementId,
          procurementVersionId: revision.procurementVersionId,
          revisionNo: { lte: sourceRevisionNo }
        },
        select: { revisionNo: true },
        orderBy: { revisionNo: "asc" }
      }),
      revision.submissionDelegationId
        ? client.spotProcurementReceiptDelegation.findUnique({
            where: { id: revision.submissionDelegationId }
          })
        : Promise.resolve(null)
    ]);
    if (!procurement || !version || !project) {
      throw new Error("收货 PDF 关联的项目或采购数据不完整");
    }
    assertSourceCoordinates({ receipt, revision, procurement, version, project });
    assertReviewCoordinates(selectedReview, revision, receiptId);
    assertDelegationCoordinates(revision, delegation, receiptId);
    if (!versionRevisions.some((item) => item.revisionNo === sourceRevisionNo)) {
      throw new Error("收货 PDF 修订链不完整");
    }

    const revisionNos = versionRevisions.map((item) => item.revisionNo);
    const photos = await client.spotProcurementReceiptPhoto.findMany({
      where: {
        receiptId,
        receiptRevisionNo: { in: revisionNos }
      },
      orderBy: [{ serverRecordedAt: "asc" }, { id: "asc" }]
    });
    if (
      photos.length >
      SPOT_PROCUREMENT_RECEIPT_MAX_PHOTO_COUNT
    ) {
      throw new Error("收货照片数量超过 PDF 生成上限");
    }
    if (photos.some((photo) => photo.lockedAt === null)) {
      throw new Error("收货 PDF 不能包含未提交锁定的照片");
    }
    if (!photos.some((photo) => photo.category === "material_scene")) {
      throw new Error("收货 PDF 缺少正式材料或卸货现场照片");
    }

    const userIds = uniqueStrings([
      revision.handlerUserId,
      revision.submittedByUserId,
      delegation?.delegatorUserId,
      delegation?.delegateUserId,
      ...photos.map((photo) => photo.uploadedByUserId)
    ]);
    const users = userIds.length
      ? await client.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, updatedAt: true }
        })
      : [];
    const userNameById = new Map(users.map((user) => [user.id, user.name]));
    for (const userId of userIds) {
      if (!userNameById.has(userId)) {
        throw new Error("收货 PDF 关联人员信息不完整");
      }
    }

    const receiptLineByProcurementLineId = new Map(
      receiptLines.map((line) => [line.procurementLineId, line])
    );
    if (
      receiptLineByProcurementLineId.size !== procurementLines.length ||
      receiptLines.length !== procurementLines.length
    ) {
      throw new Error("收货 PDF 明细与冻结采购明细不一致");
    }
    const renderLines = procurementLines.map((line): ReceiptPdfLine => {
      const received = receiptLineByProcurementLineId.get(line.id);
      if (!received) {
        throw new Error("收货 PDF 明细缺失");
      }
      if (
        received.receiptId !== receiptId ||
        received.receiptRevisionNo !== sourceRevisionNo ||
        received.procurementId !== revision.procurementId ||
        received.procurementVersionId !== revision.procurementVersionId ||
        (line.quantity === null || !decimalEquals(received.approvedQuantitySnapshot, line.quantity))
      ) {
        throw new Error("收货 PDF 明细坐标或审批数量快照不一致");
      }
      const approvedQuantity = decimalText(received.approvedQuantitySnapshot);
      const qualifiedQuantity = decimalText(received.qualifiedQuantity);
      const difference = new Prisma.Decimal(received.approvedQuantitySnapshot).minus(
        received.qualifiedQuantity
      );
      const notes = [
        received.unqualifiedReason
          ? `不合格原因：${received.unqualifiedReason}`
          : null,
        received.discrepancyNote,
        received.replenishmentPending ? "供应商待补货" : null,
        line.note
      ].filter((value): value is string => Boolean(value?.trim()));
      return {
        sortOrder: line.sortOrder,
        materialName: line.materialName,
        specification: line.specification,
        unit: line.unit ?? "待确定",
        frozenUnitPrice:
          line.unitPrice === null
            ? "付款申请确定"
            : decimalText(line.unitPrice),
        approvedQuantity,
        qualifiedQuantity,
        unqualifiedQuantity: decimalText(received.unqualifiedQuantity),
        freeGiftQuantity: decimalText(received.freeGiftQuantity),
        discrepancy: difference.isZero()
          ? "无"
          : `${difference.isPositive() ? "少货" : "超量"} ${decimalText(
              difference.abs()
            )} ${line.unit}`,
        note: notes.join("；") || "—",
        actualCostCents: dbMoneyToBigInt(
          received.actualCostCents,
          "收货明细实际成本"
        )
      };
    });
    const lineActualCostCents = renderLines.reduce(
      (total, line) => total + line.actualCostCents,
      0n
    );
    const actualCostCents = dbMoneyToBigInt(
      revision.actualCostCents,
      "收货实际成本"
    );
    if (lineActualCostCents !== actualCostCents) {
      throw new Error("收货 PDF 明细成本与修订合计不一致");
    }
    const approvedAmountCents = dbMoneyToBigInt(
      version.totalAmountCents,
      "采购审批金额"
    );

    const handlerName = userName(userNameById, revision.handlerUserId);
    const submittedByName = revision.submittedByUserId
      ? userName(userNameById, revision.submittedByUserId)
      : handlerName;
    const review = selectedReview
      ? {
          id: selectedReview.id,
          decision: selectedReview.decision,
          conclusion: reviewDecisionLabel(selectedReview.decision),
          reviewerName: requiredSnapshotName(
            selectedReview.reviewedByNameSnapshot,
            "收货复核人姓名快照缺失"
          ),
          reviewedAt: selectedReview.createdAt,
          comment: selectedReview.comment,
          targetReviewId: selectedReview.targetReviewId
        }
      : null;
    const photoFacts: ReceiptPdfPhotoFact[] = photos.map((photo) => ({
      id: photo.id,
      receiptRevisionNo: photo.receiptRevisionNo,
      watermarkedFileId: photo.watermarkedFileId,
      watermarkedSha256: photo.watermarkedSha256,
      category: photo.category,
      source: photo.source,
      note: photo.note,
      appendReason: photo.appendReason,
      uploadedByName: userName(userNameById, photo.uploadedByUserId),
      serverRecordedAt: photo.serverRecordedAt,
      lockedAt: requiredDate(photo.lockedAt, "收货照片锁定时间缺失")
    }));
    const renderInput: ReceiptPdfRenderInput = {
      projectCode: project.code,
      projectName: project.name,
      procurementCode: procurement.code,
      procurementVersionNo: version.versionNo,
      receiptRevisionNo: sourceRevisionNo,
      receiptStatus: receipt.status,
      supplierName: procurement.supplierNameSnapshot ?? "付款申请确定",
      handlerName,
      submittedByName,
      submittedAt: revision.submittedAt,
      delegationSummary: delegationSummary(
        delegation,
        userNameById,
        handlerName,
        submittedByName
      ),
      receiptNote: revision.note,
      approvedAmountCents,
      actualCostCents,
      differenceAmountCents: approvedAmountCents - actualCostCents,
      lines: renderLines,
      review,
      photos: [],
      generatedAt: new Date()
    };

    const fingerprintFacts = {
      receipt,
      revision,
      procurement,
      version,
      project,
      procurementLines,
      receiptLines,
      versionRevisionNos: revisionNos,
      photos,
      reviews,
      selectedReviewId: selectedReview?.id ?? null,
      delegation,
      users,
      renderInput: { ...renderInput, generatedAt: null, photos: [] }
    };
    return {
      token: {
        receiptId,
        receiptUpdatedAt: receipt.updatedAt.toISOString(),
        currentRevisionNo: receipt.currentRevisionNo,
        receiptStatus: receipt.status,
        sourceRevisionNo,
        sourceRevisionUpdatedAt: revision.updatedAt.toISOString(),
        reviewId: selectedReview?.id ?? null,
        latestReviewId: latestReview?.id ?? null,
        factFingerprint: fingerprint(fingerprintFacts)
      },
      renderInput,
      photoFacts
    };
  }

  private async loadWatermarkedEvidence(
    photoFacts: ReceiptPdfPhotoFact[]
  ): Promise<ReceiptPdfEvidencePhoto[]> {
    const evidence: ReceiptPdfEvidencePhoto[] = [];
    let totalBytes = 0;
    for (const photo of photoFacts) {
      if (!SHA256_PATTERN.test(photo.watermarkedSha256)) {
        throw new Error("收货水印照片完整性元数据不正确");
      }
      const stored = await this.files.getFileBuffer(photo.watermarkedFileId);
      totalBytes += stored.buffer.length;
      if (totalBytes > RECEIPT_PDF_MAX_EVIDENCE_BYTES) {
        throw new Error("收货水印照片总大小超过 PDF 生成上限");
      }
      const actualSha256 = createHash("sha256")
        .update(stored.buffer)
        .digest("hex");
      if (
        stored.file.id !== photo.watermarkedFileId ||
        stored.file.storageStatus !== "active" ||
        !["image/jpeg", "image/png"].includes(stored.file.mimeType) ||
        stored.file.sizeBytes !== stored.buffer.length ||
        stored.file.contentSha256 !== photo.watermarkedSha256 ||
        actualSha256 !== photo.watermarkedSha256
      ) {
        throw new Error("收货水印照片完整性校验失败");
      }
      evidence.push({
        id: photo.id,
        receiptRevisionNo: photo.receiptRevisionNo,
        watermarkedFileId: photo.watermarkedFileId,
        category: photo.category,
        source: photo.source,
        note: photo.note,
        appendReason: photo.appendReason,
        uploadedByName: photo.uploadedByName,
        serverRecordedAt: photo.serverRecordedAt,
        buffer: stored.buffer
      });
    }
    return evidence;
  }

  private renderPdf(input: ReceiptPdfRenderInput): Promise<Buffer> {
    return renderSpotProcurementReceiptPdf(input);
  }

  private async findCurrentPdfForSnapshot(
    client: ReceiptPdfClient,
    receiptId: string,
    token: ReceiptPdfSnapshotToken
  ) {
    const existing = await client.pdfDocument.findFirst({
      where: {
        businessType: RECEIPT_PDF_BUSINESS_TYPE,
        businessId: receiptId,
        templateKey: RECEIPT_PDF_TEMPLATE_KEY
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!existing) return null;
    const latestRefresh = await client.auditLog.findFirst({
      where: {
        action: RECEIPT_PDF_REFRESH_ACTION,
        businessType: RECEIPT_PDF_BUSINESS_TYPE,
        businessId: receiptId
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { metadata: true }
    });
    const metadata = jsonObject(latestRefresh?.metadata);
    if (
      metadata?.pdfDocumentId !== existing.id ||
      metadata?.newFileId !== existing.fileId
    ) {
      return null;
    }
    const storedToken = parseSnapshotToken(metadata.sourceSnapshotToken);
    return storedToken &&
      (sameSnapshotToken(token, storedToken) ||
        isFinalLockOfReviewedSnapshot(token, storedToken))
      ? existing
      : null;
  }

  private async lockReceipt(client: ReceiptPdfClient, receiptId: string): Promise<void> {
    const rows = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "SpotProcurementReceipt"
      WHERE "id" = ${receiptId}
      FOR UPDATE
    `);
    if (!rows[0]) {
      throw new Error("零星采购收货单不存在，无法关联最新 PDF");
    }
  }

  private async handleUnlinkedFile(input: {
    receiptId: string;
    actorUserId: string;
    trigger: string;
    orphanFileId: string;
    reason: ReceiptPdfOrphanReason;
  }): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockReceipt(tx, input.receiptId);
        const binding = await tx.pdfDocument.findFirst({
          where: { fileId: input.orphanFileId },
          select: { id: true, businessType: true, businessId: true }
        });
        if (binding) {
          await this.recordOrphanAudit(tx, input, {
            cleanupStatus: "bound_pdf_preserved",
            retryable: false,
            boundPdfDocumentId: binding.id,
            boundBusinessType: binding.businessType,
            boundBusinessId: binding.businessId
          });
          return;
        }

        const file = await tx.fileObject.findUnique({
          where: { id: input.orphanFileId },
          select: {
            id: true,
            uploadedByUserId: true,
            storageStatus: true,
            supersedesFileObjectId: true
          }
        });
        const successor = await tx.fileObject.findFirst({
          where: { supersedesFileObjectId: input.orphanFileId },
          select: { id: true }
        });
        if (file?.supersedesFileObjectId || successor) {
          await this.recordOrphanAudit(tx, input, {
            cleanupStatus: "bound_replacement_preserved",
            retryable: false,
            predecessorFileId: file?.supersedesFileObjectId ?? null,
            successorFileId: successor?.id ?? null
          });
          return;
        }

        const quarantined = await tx.fileObject.updateMany({
          where: {
            id: input.orphanFileId,
            uploadedByUserId: input.actorUserId,
            storageStatus: "active",
            supersedesFileObjectId: null
          },
          data: { storageStatus: "quarantined" }
        });
        await this.recordOrphanAudit(tx, input, {
          cleanupStatus: quarantined.count === 1 ? "quarantined" : "not_quarantined",
          retryable: quarantined.count !== 1
        });
      });
    } catch (cleanupError) {
      await this.audit
        .record(this.prisma, {
          actorUserId: input.actorUserId,
          action: RECEIPT_PDF_ORPHAN_ACTION,
          businessType: RECEIPT_PDF_BUSINESS_TYPE,
          businessId: input.receiptId,
          metadata: {
            orphanFileId: input.orphanFileId,
            reason: input.reason,
            trigger: input.trigger,
            cleanupStatus: "cleanup_failed",
            retryable: true,
            errorType: safeErrorType(cleanupError)
          }
        })
        .catch(() => undefined);
    }
  }

  private recordOrphanAudit(
    client: ReceiptPdfClient,
    input: {
      receiptId: string;
      actorUserId: string;
      trigger: string;
      orphanFileId: string;
      reason: ReceiptPdfOrphanReason;
    },
    metadata: Record<string, string | boolean | null>
  ) {
    return this.audit.record(client, {
      actorUserId: input.actorUserId,
      action: RECEIPT_PDF_ORPHAN_ACTION,
      businessType: RECEIPT_PDF_BUSINESS_TYPE,
      businessId: input.receiptId,
      metadata: {
        orphanFileId: input.orphanFileId,
        reason: input.reason,
        trigger: input.trigger,
        ...metadata
      }
    });
  }

  private recordRefreshFailure(
    receiptId: string,
    actorUserId: string,
    trigger: string,
    projection: ReceiptPdfProjection,
    error: unknown
  ): Promise<unknown> {
    return this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: RECEIPT_PDF_REFRESH_FAILED_ACTION,
        businessType: RECEIPT_PDF_BUSINESS_TYPE,
        businessId: receiptId,
        metadata: {
          retryable: true,
          status: "retryable",
          trigger,
          templateKey: RECEIPT_PDF_TEMPLATE_KEY,
          sourceRevisionNo: projection.sourceRevisionNo ?? null,
          reviewId: projection.reviewId ?? null,
          errorType: safeErrorType(error),
          errorSummary: "历史收货单生成失败，可稍后重试"
        }
      })
    );
  }
}

type ReceiptPdfOrphanReason =
  | "stale_snapshot"
  | "already_current"
  | "association_failed";

export async function renderSpotProcurementReceiptPdf(
  input: ReceiptPdfRenderInput
): Promise<Buffer> {
  // 正式证据图不做静默降级：损坏图像必须让本次刷新失败。
  const photoDataUris = await Promise.all(
    input.photos.map((photo) =>
      validateRasterImageToDataUri(photo.buffer, {
        allowedMimes: ["image/jpeg", "image/png"],
        invalidMessage: "收货水印证据图片无法解码，不能生成历史收货单"
      })
    )
  );
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const html = buildSpotProcurementReceiptHtml(input, photoDataUris, fontFaceCss);
  return renderOfflineHtmlToPdf(html, {
    pageSize: { width: A4_LANDSCAPE_WIDTH_PT, height: A4_LANDSCAPE_HEIGHT_PT },
    displayHeaderFooter: true,
    headerTemplate: buildPdfHeaderTemplate({
      leftText: "项目零星材料历史收货单",
      rightText: `采购单号：${input.procurementCode}（V${input.procurementVersionNo} / R${input.receiptRevisionNo}）`,
      fontSize: "7.5pt",
      paddingX: "11mm"
    }),
    footerTemplate: buildPdfPageNumberFooterTemplate({
      fontSize: "7.5pt",
      paddingX: "11mm"
    }),
    margin: { top: "13mm", right: "11mm", bottom: "13mm", left: "11mm" },
    unavailableMessage: "历史收货单 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "历史收货单 PDF 生成超时，请稍后重试",
    failureMessage: "历史收货单 PDF 生成失败，请稍后重试"
  });
}

export function buildSpotProcurementReceiptHtml(
  input: ReceiptPdfRenderInput,
  photoDataUris: readonly string[],
  fontFaceCss = ""
): string {
  const marginVmm = 13;
  const marginHmm = 11;
  const marginVpt = (marginVmm * 72) / 25.4;
  const marginHpt = (marginHmm * 72) / 25.4;
  const contentWidth = A4_LANDSCAPE_WIDTH_PT - marginHpt * 2;
  const contentHeight = Math.floor(A4_LANDSCAPE_HEIGHT_PT - marginVpt * 2) - 4;
  const sceneCount = input.photos.filter((photo) => photo.category === "material_scene").length;
  const deliveryCount = input.photos.filter((photo) => photo.category === "delivery_note").length;

  const infoTable1 = buildReceiptKeyValueTableHtml([
    [
      { label: "项目", value: `${input.projectName}（${input.projectCode}）`, strong: true },
      { label: "采购编号", value: input.procurementCode, mono: true, strong: true }
    ],
    [
      { label: "采购版本 / 收货修订", value: `V${input.procurementVersionNo} / R${input.receiptRevisionNo}`, numeric: true },
      { label: "供应商", value: input.supplierName, strong: true }
    ],
    [
      { label: "采购经办人", value: input.handlerName },
      { label: "实际提交人", value: input.submittedByName }
    ],
    [
      { label: "提交时间", value: formatOptionalDateTime(input.submittedAt), numeric: true },
      { label: "生成时间", value: formatDateTime(input.generatedAt), numeric: true }
    ],
    [
      { label: "委托关系", value: input.delegationSummary },
      { label: "收货备注", value: display(input.receiptNote) }
    ]
  ]);

  const infoTable2 = buildReceiptKeyValueTableHtml([
    [
      { label: "采购审批金额", value: formatYuan(input.approvedAmountCents), money: true },
      { label: "本次采购实际成本", value: formatYuan(input.actualCostCents), money: true }
    ],
    [
      { label: "差异金额", value: formatYuan(input.differenceAmountCents), money: true },
      { label: "照片 / 送货单", value: `${sceneCount} / ${deliveryCount}`, numeric: true }
    ]
  ]);

  const materialTable = buildReceiptMaterialTableHtml(input.lines, contentWidth);

  const reviewTable = buildReceiptKeyValueTableHtml([
    [
      { label: "复核结论", value: input.review?.conclusion ?? "待复核", strong: true },
      { label: "复核人", value: input.review?.reviewerName ?? "—" }
    ],
    [
      { label: "复核时间", value: input.review ? formatDateTime(input.review.reviewedAt) : "—", numeric: true },
      { label: "复核意见", value: display(input.review?.comment) }
    ]
  ]);

  const photoPagesHtml = input.photos
    .map((photo, index) => {
      const category =
        photo.category === "delivery_note" ? "乙方送货单" : "材料/卸货现场照片";
      const captionItems = [
        `收货修订：R${photo.receiptRevisionNo}`,
        `上传人：${photo.uploadedByName}`,
        `服务器时间：${formatDateTime(photo.serverRecordedAt)}`,
        `来源：${photo.source === "camera" ? "系统拍照" : "相册上传"}`,
        `备注：${display(photo.note)}`,
        photo.appendReason ? `补充原因：${photo.appendReason}` : null
      ]
        .filter((value): value is string => Boolean(value))
        .map((item) => escapeHtml(item))
        .join("&nbsp;&nbsp;&nbsp;&nbsp;");
      return `
        <section class="photo-page">
          <div class="photo-header">
            <div class="photo-title">${escapeHtml(`${category}（${index + 1}/${input.photos.length}）`)}</div>
            <div class="photo-meta v-mono">采购单号：${escapeHtml(input.procurementCode)} · R${photo.receiptRevisionNo}</div>
          </div>
          <div class="photo-caption v-num">${captionItems}</div>
          <div class="photo-frame">
            <img class="photo-img" src="${photoDataUris[index]}" alt="" />
          </div>
        </section>
      `;
    })
    .join("");

  const baseCss = buildVoucherBaseCss({
    fontSize: "9pt",
    lineHeight: "1.42",
    titleFontSize: "17pt",
    outerBorderWidth: VOUCHER_PDF_TOKENS.outerBorderWidth,
    cellPadding: "4.5pt 6pt",
    theadFontSize: "8.5pt",
    labelFontSize: "8.5pt"
  });
  const badgeColor = statusColor(input.receiptStatus);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${OFFLINE_PDF_CSP_META}
  <title>项目零星材料历史收货单 - ${escapeHtml(input.procurementCode)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: ${A4_LANDSCAPE_WIDTH_PT}pt ${A4_LANDSCAPE_HEIGHT_PT}pt;
      margin: ${marginVmm}mm ${marginHmm}mm ${marginVmm}mm ${marginHmm}mm;
    }
    ${baseCss}
    .receipt-header {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: end;
      gap: 8px;
      margin-bottom: 8pt;
    }
    .receipt-header-left {
      font-size: 8.4pt;
      color: ${VOUCHER_PDF_TOKENS.textMuted};
      text-align: left;
    }
    .receipt-header-left strong {
      color: ${VOUCHER_PDF_TOKENS.textPrimary};
      font-weight: 600;
    }
    .receipt-header-center {
      text-align: center;
    }
    .receipt-header-right {
      display: flex;
      justify-content: flex-end;
      align-items: center;
    }
    .doc-status {
      border: 1.25px solid ${badgeColor};
      color: ${badgeColor};
      padding: 1.5px 7px;
      font-size: 8.5pt;
      font-weight: 600;
      line-height: 1.25;
      white-space: nowrap;
    }
    .kv-table + .kv-table {
      margin-top: 7pt;
    }
    .kv-table th.v-label {
      text-align: left;
      padding-left: 7pt;
    }
    .section-block {
      margin-top: 9pt;
    }
    .section-review {
      margin-top: 9pt;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .material-table th,
    .material-table td {
      padding: 5pt 4.5pt;
      font-size: 8.5pt;
      line-height: 1.42;
    }
    .photo-page {
      page-break-before: always;
      break-before: page;
      width: 100%;
      height: ${contentHeight}pt;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .photo-header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 1.5px solid ${VOUCHER_PDF_TOKENS.outerBorderColor};
      padding-bottom: 4pt;
      flex-shrink: 0;
    }
    .photo-title {
      font-size: 13pt;
      font-weight: 700;
      line-height: 1.3;
      color: ${VOUCHER_PDF_TOKENS.textPrimary};
    }
    .photo-meta {
      font-size: 8.5pt;
      color: ${VOUCHER_PDF_TOKENS.textSecondary};
    }
    .photo-caption {
      margin-top: 5pt;
      font-size: 8.8pt;
      line-height: 1.42;
      text-align: left;
      color: ${VOUCHER_PDF_TOKENS.textSecondary};
      background: ${VOUCHER_PDF_TOKENS.labelBg};
      border: 0.75px solid ${VOUCHER_PDF_TOKENS.innerBorderColor};
      padding: 4pt 7pt;
      flex-shrink: 0;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .photo-frame {
      margin-top: 8pt;
      flex: 1;
      min-height: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      border: 0.75px solid #cbd5e1;
      padding: 4pt;
    }
    .photo-img {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
      display: block;
    }
  </style>
</head>
<body>
  <div class="v-sheet">
    <header class="receipt-header">
      <div class="receipt-header-left">采购单号：<strong class="v-mono">${escapeHtml(input.procurementCode)}</strong>（V${input.procurementVersionNo} / R${input.receiptRevisionNo}）</div>
      <div class="receipt-header-center"><h1 class="v-title">项目零星材料历史收货单</h1></div>
      <div class="receipt-header-right"><span class="doc-status">${escapeHtml(receiptStatusLabel(input.receiptStatus))}</span></div>
    </header>
    ${infoTable1}
    ${infoTable2}
    <section class="section-block">
      <h2 class="v-section-heading">一、最终收货明细</h2>
      ${materialTable}
    </section>
    <section class="section-review">
      <h2 class="v-section-heading">二、物资主管复核</h2>
      ${reviewTable}
    </section>
    ${photoPagesHtml}
  </div>
</body>
</html>`;
}

type ReceiptKvPair = {
  label: string;
  value: string;
  strong?: boolean;
  mono?: boolean;
  numeric?: boolean;
  money?: boolean;
};

function buildReceiptKeyValueTableHtml(rows: Array<[ReceiptKvPair, ReceiptKvPair]>): string {
  const colgroup = `
    <col style="width:14%" />
    <col style="width:36%" />
    <col style="width:14%" />
    <col style="width:36%" />
  `;
  const renderValClass = (pair: ReceiptKvPair): string => {
    if (pair.money) return "v-amount v-num";
    const classes: string[] = [];
    if (pair.mono) classes.push("v-mono");
    else if (pair.numeric) classes.push("v-num");
    if (pair.strong) classes.push("v-strong");
    return classes.join(" ");
  };
  const body = rows
    .map(([left, right]) => {
      const rowClass = left.money || right.money ? ' class="v-money-row"' : "";
      const leftCls = renderValClass(left);
      const rightCls = renderValClass(right);
      return `<tr${rowClass}><th class="v-label">${escapeHtml(left.label)}</th><td${leftCls ? ` class="${leftCls}"` : ""}>${escapeHtml(left.value)}</td><th class="v-label">${escapeHtml(right.label)}</th><td${rightCls ? ` class="${rightCls}"` : ""}>${escapeHtml(right.value)}</td></tr>`;
    })
    .join("");
  return `<table class="v-table no-thead kv-table"><colgroup>${colgroup}</colgroup><tbody>${body}</tbody></table>`;
}

function buildReceiptMaterialTableHtml(lines: ReceiptPdfLine[], contentWidth: number): string {
  const headers: Array<{ label: string; align: "left" | "center" | "right" }> = [
    { label: "序号", align: "center" },
    { label: "材料", align: "left" },
    { label: "规格", align: "left" },
    { label: "单位", align: "center" },
    { label: "审批数量", align: "right" },
    { label: "合格", align: "right" },
    { label: "不合格", align: "right" },
    { label: "附赠", align: "right" },
    { label: "差异", align: "right" },
    { label: "实际成本", align: "right" },
    { label: "说明", align: "left" }
  ];
  const baseWidths = [30, 82, 74, 34, 62, 60, 58, 56, 86, 74];
  const fixedSum = baseWidths.reduce((sum, width) => sum + width, 0);
  const widths = [...baseWidths, Math.max(contentWidth - fixedSum, 120)];
  const colgroup = widths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const headRow = headers
    .map((col) => `<th class="v-align-${col.align}">${escapeHtml(col.label)}</th>`)
    .join("");
  const bodyRows = lines
    .map((line) => {
      const cells: Array<{ text: string; cls: string }> = [
        { text: String(line.sortOrder), cls: "v-align-center v-num" },
        { text: line.materialName, cls: "v-align-left v-strong" },
        { text: display(line.specification), cls: "v-align-left" },
        { text: line.unit, cls: "v-align-center" },
        { text: line.approvedQuantity, cls: "v-align-right v-num" },
        { text: line.qualifiedQuantity, cls: "v-align-right v-num" },
        { text: line.unqualifiedQuantity, cls: "v-align-right v-num" },
        { text: line.freeGiftQuantity, cls: "v-align-right v-num" },
        { text: line.discrepancy, cls: "v-align-right v-num" },
        { text: formatYuan(line.actualCostCents), cls: "v-amount v-num" },
        { text: `冻结单价：${line.frozenUnitPrice}；${line.note}`, cls: "v-align-left" }
      ];
      return `<tr>${cells
        .map((cell) => `<td class="${cell.cls}">${escapeHtml(cell.text)}</td>`)
        .join("")}</tr>`;
    })
    .join("");
  return `<table class="v-table material-table"><colgroup>${colgroup}</colgroup><thead><tr>${headRow}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

function assertSourceCoordinates(input: {
  receipt: {
    id: string;
    projectId: string;
    procurementId: string;
  };
  revision: {
    receiptId: string;
    procurementId: string;
    procurementVersionId: string;
  };
  procurement: { id: string; projectId: string };
  version: { id: string; procurementId: string };
  project: { id: string };
}): void {
  if (
    input.revision.receiptId !== input.receipt.id ||
    input.revision.procurementId !== input.receipt.procurementId ||
    input.procurement.id !== input.receipt.procurementId ||
    input.procurement.projectId !== input.receipt.projectId ||
    input.project.id !== input.receipt.projectId ||
    input.version.id !== input.revision.procurementVersionId ||
    input.version.procurementId !== input.receipt.procurementId
  ) {
    throw new Error("收货 PDF 项目、采购或版本坐标不一致");
  }
}

function assertReviewCoordinates(
  review: {
    receiptId: string;
    receiptRevisionNo: number;
    procurementId: string;
    procurementVersionId: string;
    submissionDelegationId: string | null;
  } | null,
  revision: {
    revisionNo: number;
    procurementId: string;
    procurementVersionId: string;
    submissionDelegationId: string | null;
  },
  receiptId: string
): void {
  if (!review) return;
  if (
    review.receiptId !== receiptId ||
    review.receiptRevisionNo !== revision.revisionNo ||
    review.procurementId !== revision.procurementId ||
    review.procurementVersionId !== revision.procurementVersionId ||
    review.submissionDelegationId !== revision.submissionDelegationId
  ) {
    throw new Error("收货 PDF 复核事实与修订坐标不一致");
  }
}

function assertDelegationCoordinates(
  revision: {
    handlerUserId: string;
    submittedByUserId: string | null;
    submissionDelegationId: string | null;
  },
  delegation: {
    id: string;
    receiptId: string;
    delegatorUserId: string;
    delegateUserId: string;
    scope: string;
  } | null,
  receiptId: string
): void {
  if (!revision.submissionDelegationId) {
    if (
      revision.submittedByUserId &&
      revision.submittedByUserId !== revision.handlerUserId
    ) {
      throw new Error("收货 PDF 提交人与委托事实不一致");
    }
    return;
  }
  if (
    !delegation ||
    delegation.id !== revision.submissionDelegationId ||
    delegation.receiptId !== receiptId ||
    delegation.delegatorUserId !== revision.handlerUserId ||
    delegation.delegateUserId !== revision.submittedByUserId ||
    delegation.scope !== "receipt_confirmation"
  ) {
    throw new Error("收货 PDF 委托事实与提交修订不一致");
  }
}

function delegationSummary(
  delegation: {
    delegatorUserId: string;
    delegateUserId: string;
    delegatedAt: Date;
  } | null,
  userNames: Map<string, string>,
  handlerName: string,
  submittedByName: string
): string {
  if (!delegation) return `${handlerName}本人确认收货`;
  return `${userName(userNames, delegation.delegatorUserId)}于${formatDateTime(
    delegation.delegatedAt
  )}委托${userName(userNames, delegation.delegateUserId)}办理；实际提交人：${submittedByName}`;
}

function parseSnapshotToken(value: unknown): ReceiptPdfSnapshotToken | null {
  const token = jsonObject(value);
  if (!token) return null;
  const currentRevisionNo = Number(token.currentRevisionNo);
  const sourceRevisionNo = Number(token.sourceRevisionNo);
  if (!Number.isSafeInteger(currentRevisionNo) || !Number.isSafeInteger(sourceRevisionNo)) {
    return null;
  }
  return {
    receiptId: String(token.receiptId ?? ""),
    receiptUpdatedAt: String(token.receiptUpdatedAt ?? ""),
    currentRevisionNo,
    receiptStatus: String(token.receiptStatus ?? ""),
    sourceRevisionNo,
    sourceRevisionUpdatedAt: String(token.sourceRevisionUpdatedAt ?? ""),
    reviewId: nullableString(token.reviewId),
    latestReviewId: nullableString(token.latestReviewId),
    factFingerprint: String(token.factFingerprint ?? "")
  };
}

function sameSnapshotToken(
  left: ReceiptPdfSnapshotToken,
  right: ReceiptPdfSnapshotToken
): boolean {
  return (
    left.receiptId === right.receiptId &&
    left.receiptUpdatedAt === right.receiptUpdatedAt &&
    left.currentRevisionNo === right.currentRevisionNo &&
    left.receiptStatus === right.receiptStatus &&
    left.sourceRevisionNo === right.sourceRevisionNo &&
    left.sourceRevisionUpdatedAt === right.sourceRevisionUpdatedAt &&
    left.reviewId === right.reviewId &&
    left.latestReviewId === right.latestReviewId &&
    left.factFingerprint === right.factFingerprint
  );
}

function isFinalLockOfReviewedSnapshot(
  current: ReceiptPdfSnapshotToken,
  stored: ReceiptPdfSnapshotToken
): boolean {
  return (
    current.receiptStatus === "locked" &&
    stored.receiptStatus === "reviewed" &&
    current.receiptId === stored.receiptId &&
    current.currentRevisionNo === stored.currentRevisionNo &&
    current.sourceRevisionNo === stored.sourceRevisionNo &&
    current.sourceRevisionUpdatedAt ===
      stored.sourceRevisionUpdatedAt &&
    current.reviewId === stored.reviewId &&
    current.latestReviewId === stored.latestReviewId
  );
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return '"[undefined]"';
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("PDF 快照包含非法数字");
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Prisma.Decimal.isDecimal(value)) return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  throw new Error("PDF 快照包含不可序列化数据");
}

function normalizeProjection(projection: ReceiptPdfProjection): ReceiptPdfProjection {
  const reviewId = projection.reviewId?.trim();
  if (projection.reviewId !== undefined && !reviewId) {
    throw new Error("收货复核记录编号不能为空");
  }
  if (
    projection.sourceRevisionNo !== undefined &&
    (!Number.isSafeInteger(projection.sourceRevisionNo) || projection.sourceRevisionNo <= 0)
  ) {
    throw new Error("收货 PDF 源修订号不正确");
  }
  return {
    sourceRevisionNo: projection.sourceRevisionNo,
    reviewId
  };
}

function requiredId(value: string, message: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new Error(message);
  return normalized;
}

function requiredDate(value: Date | null, message: string): Date {
  if (!value) throw new Error(message);
  return value;
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
}

function userName(names: Map<string, string>, userId: string): string {
  const name = names.get(userId)?.trim();
  if (!name) throw new Error("收货 PDF 关联人员姓名缺失");
  return name;
}

function requiredSnapshotName(
  value: string,
  message: string
): string {
  const name = value?.trim();
  if (!name) throw new Error(message);
  return name;
}

function decimalText(value: Prisma.Decimal.Value): string {
  return new Prisma.Decimal(value).toString();
}

function decimalEquals(left: Prisma.Decimal.Value, right: Prisma.Decimal.Value): boolean {
  return new Prisma.Decimal(left).equals(right);
}

function reviewDecisionLabel(decision: string): string {
  if (decision === "approved") return "复核通过";
  if (decision === "returned") return "退回修改";
  if (decision === "revoked") return "复核已撤销";
  return "复核状态待确认";
}

function receiptStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    draft: "草稿",
    submitted: "待物资主管复核",
    reviewed: "复核通过",
    locked: "已完成（已锁定）",
    returned: "已退回",
    review_revoked: "复核已撤销",
    invalidated: "已失效"
  };
  return labels[status] ?? "状态待确认";
}

function statusColor(status: string): string {
  return status === "reviewed" || status === "locked"
    ? "#237804"
    : "#b42318";
}

function receiptPdfFileName(input: ReceiptPdfRenderInput): string {
  return `${safeFilePart(input.procurementCode)}-历史收货单-R${input.receiptRevisionNo}.pdf`;
}

function safeFilePart(value: string): string {
  const sanitized = Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f ||
      '\\/:*?"<>|'.includes(character)
      ? "_"
      : character;
  }).join("");
  return sanitized.slice(0, 80) || "零星采购";
}

function formatYuan(cents: bigint): string {
  return formatVoucherCurrency(formatMoneyCentsAsYuan(cents));
}

function display(value: string | null | undefined): string {
  return value?.trim() || "—";
}

function formatOptionalDateTime(value: Date | null): string {
  return value ? formatDateTime(value) : "—";
}

function formatDateTime(value: Date): string {
  return approvalDateTime(value);
}

function safeErrorType(error: unknown): string {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(name) ? name : "UnknownError";
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}
