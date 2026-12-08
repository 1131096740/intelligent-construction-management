import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class SettlementLineAttachmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService()
  ) {}

  async listDraftAttachments(projectId: string, draftId: string, actorUserId: string) {
    await this.assertDraftOwner(projectId, draftId, actorUserId);
    const lines = await this.prisma.settlementDraftLine.findMany({
      where: { settlementDraftId: draftId },
      select: { id: true, lineKey: true }
    });
    const attachments = lines.length ? await this.prisma.settlementLineAttachment.findMany({
      where: { settlementDraftLineId: { in: lines.map((line) => line.id) } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    }) : [];
    const lineKeyById = new Map(lines.map((line) => [line.id, line.lineKey]));
    const fileIds = attachments.map((item) => item.fileId);
    const files = fileIds.length ? await this.prisma.fileObject.findMany({
      where: { id: { in: fileIds } }, select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
    }) : [];
    const fileById = new Map(files.map((file) => [file.id, file]));
    return attachments.flatMap((attachment) => {
      const lineKey = attachment.settlementDraftLineId ? lineKeyById.get(attachment.settlementDraftLineId) : undefined;
      const file = fileById.get(attachment.fileId);
      return lineKey && file ? [{
        id: attachment.id,
        lineKey,
        fileId: file.id,
        fileName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        purpose: attachment.purpose,
        status: attachment.status as "active" | "invalidated",
        createdAt: attachment.createdAt.toISOString()
      }] : [];
    });
  }

  async copyActiveDraftAttachmentsToSettlement(
    tx: Prisma.TransactionClient,
    draftId: string,
    settlementId: string,
    actorUserId: string
  ) {
    const draftLines = await tx.settlementDraftLine.findMany({
      where: { settlementDraftId: draftId, status: "active" }, select: { id: true, lineKey: true }
    });
    const settlementLines = await tx.settlementLine.findMany({
      where: { settlementId }, select: { id: true, lineKey: true }
    });
    const settlementLineByKey = new Map(
      settlementLines.flatMap((line) => line.lineKey ? [[line.lineKey, line.id] as const] : [])
    );
    const draftLineById = new Map(draftLines.map((line) => [line.id, line.lineKey]));
    const attachments = draftLines.length ? await tx.settlementLineAttachment.findMany({
      where: { settlementDraftLineId: { in: draftLines.map((line) => line.id) }, status: "active" }
    }) : [];
    const copies = attachments.map((attachment) => {
      const lineKey = attachment.settlementDraftLineId ? draftLineById.get(attachment.settlementDraftLineId) : undefined;
      const settlementLineId = lineKey ? settlementLineByKey.get(lineKey) : undefined;
      if (!settlementLineId) throw new BadRequestException("结算明细附件找不到对应的正式结算行，已停止提交");
      return { settlementLineId, fileId: attachment.fileId, purpose: attachment.purpose, uploadedByUserId: attachment.uploadedByUserId };
    });
    if (!copies.length) return [];
    await tx.settlementLineAttachment.createMany({ data: copies });
    const formalAttachments = await tx.settlementLineAttachment.findMany({
      where: {
        settlementLineId: { in: settlementLines.map((line) => line.id) },
        status: "active"
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    await this.audit.record(tx, {
      actorUserId,
      action: "settlement.line_attachment.copy_to_settlement",
      businessType: "settlement",
      businessId: settlementId,
      metadata: { draftId, attachmentCount: copies.length }
    });
    return formalAttachments;
  }

  private async assertDraftOwner(projectId: string, draftId: string, actorUserId: string) {
    const draft = await this.prisma.settlementDraft.findUnique({ where: { id: draftId } });
    if (!draft || draft.projectId !== projectId) throw new NotFoundException("未找到当前项目的结算草稿");
    if (draft.ownerUserId !== actorUserId) throw new ForbiddenException("只能查看本人创建的结算草稿附件");
  }

}
