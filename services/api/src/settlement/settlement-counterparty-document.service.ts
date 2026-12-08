import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { inspectSignedPdf } from "../contract/contract-formal-pdf-inspector";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";

const SHA256 = /^[0-9a-f]{64}$/u;

export class SettlementDocumentGovernanceDenial extends BadRequestException {
  readonly settlementDocumentDenial = true;
  constructor(message: string, readonly action: string) { super(message); }
}

type LockedDraft = {
  id: string;
  projectId: string;
  ownerUserId: string;
  revision: number;
  status: string;
  governanceVersion: number | null;
};

type SignedDocumentRow = {
  id: string;
  settlementDraftId: string | null;
  purpose: string;
  fileId: string;
  contentSha256: string;
  pageCount: number;
  sourceRevision: number;
  businessSnapshotToken: string;
  status: string;
  declarationSnapshot: Prisma.JsonValue | null;
  supersedesId: string | null;
};

type PdfInspectionSnapshot = {
  version: 1;
  frozenPageCount: number;
  originalPageCount: number;
  hasDifferences: boolean;
  differences: Array<"page_count" | "orientation" | "dimensions" | "rotation">;
};

@Injectable()
export class SettlementCounterpartyDocumentService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly files?: FileService
  ) {}

  async assertReadyForSubmission(tx: Prisma.TransactionClient, draft: LockedDraft) {
    if (draft.governanceVersion !== 1) return null;
    const documents = await this.lockDocuments(tx, draft.id);
    this.assertReplacementGraph(documents);
    const frozen = documents.find((item) => item.purpose === "frozen_counterparty_copy" && item.status === "active" && item.sourceRevision === draft.revision);
    const original = documents.find((item) => item.purpose === "counterparty_signed_original" && item.status === "active" && item.sourceRevision === draft.revision);
    if (!frozen) throw this.deny("请先生成并冻结当前修订版结算单", "settlement.submission.frozen_document_denied");
    if (!original) throw this.deny("请先上传乙方完整签章扫描件", "settlement.submission.counterparty_document_denied");
    if (original.businessSnapshotToken !== frozen.businessSnapshotToken || !this.storedDeclarationComplete(original.declarationSnapshot, original.pageCount)) {
      throw this.deny("乙方签章扫描件与当前冻结版不一致，请重新上传", "settlement.submission.counterparty_document_denied");
    }
    const inspections = new Map<string, Awaited<ReturnType<typeof inspectSignedPdf>>>();
    for (const document of [frozen, original].sort((left, right) => left.fileId.localeCompare(right.fileId))) {
      inspections.set(
        document.id,
        await this.inspectFile(tx, document.fileId, document.contentSha256)
      );
    }
    const frozenPdf = inspections.get(frozen.id)!;
    const originalPdf = inspections.get(original.id)!;
    return {
      frozen,
      counterpartyOriginal: original,
      pdfInspection: this.comparePdfFacts(frozenPdf, originalPdf)
    };
  }

  private lockDocuments(tx: Prisma.TransactionClient, draftId: string) {
    return tx.$queryRaw<SignedDocumentRow[]>(Prisma.sql`SELECT "id", "settlementDraftId", "purpose", "fileId", "contentSha256", "pageCount", "sourceRevision", "businessSnapshotToken", "status", "declarationSnapshot", "supersedesId" FROM "SettlementSignedDocument" WHERE "settlementDraftId" = ${draftId} ORDER BY "createdAt" ASC, "id" ASC FOR UPDATE`);
  }

  private storedDeclarationComplete(value: Prisma.JsonValue | null, pageCount: number) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
      ["pageOrderMatchesFrozenDocument", "counterpartySignedAndDated", "everyPageStamped"]
        .every((key) => (value as Prisma.JsonObject)[key] === true) &&
      (pageCount <= 1 || (value as Prisma.JsonObject).crossPageSealCompleted === true));
  }

  private assertReplacementGraph(documents: SignedDocumentRow[]) {
    const byId = new Map(documents.map((item) => [item.id, item]));
    const successors = new Map<string, number>();
    for (const item of documents) {
      if (!item.supersedesId) continue;
      const parent = byId.get(item.supersedesId);
      if (!parent || parent.settlementDraftId !== item.settlementDraftId || parent.purpose !== item.purpose) {
        throw this.deny("结算签章文件替代关系异常，请联系管理员", "settlement.counterparty_document.replacement_denied");
      }
      successors.set(parent.id, (successors.get(parent.id) ?? 0) + 1);
      if ((successors.get(parent.id) ?? 0) > 1) throw this.deny("同一旧文件存在多个替代件，请联系管理员", "settlement.counterparty_document.replacement_denied");
      const visited = new Set([item.id]);
      let cursor: SignedDocumentRow | undefined = parent;
      while (cursor) {
        if (visited.has(cursor.id)) throw this.deny("结算签章文件替代关系形成循环，请联系管理员", "settlement.counterparty_document.replacement_denied");
        visited.add(cursor.id);
        cursor = cursor.supersedesId ? byId.get(cursor.supersedesId) : undefined;
      }
    }
  }

  private async inspectFile(tx: Prisma.TransactionClient, fileId: string, expectedSha?: string, owner?: string) {
    if (!this.files) throw new BadRequestException("结算 PDF 校验服务暂不可用，请稍后重试");
    const [file] = await tx.$queryRaw<Array<{ id: string; uploadedByUserId: string; storageStatus: string; mimeType: string; sizeBytes: number; contentSha256: string | null }>>(Prisma.sql`SELECT "id", "uploadedByUserId", "storageStatus", "mimeType", "sizeBytes", "contentSha256" FROM "FileObject" WHERE "id" = ${fileId} FOR UPDATE`);
    if (!file || file.storageStatus !== "active" || file.mimeType !== "application/pdf" || file.sizeBytes <= 0 || file.sizeBytes > Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)) throw this.deny("结算扫描件不存在、格式不正确或大小超限，请重新上传", "settlement.counterparty_document.file_denied");
    if (owner && file.uploadedByUserId !== owner) throw this.deny("只能关联本人本次上传的结算扫描件", "settlement.counterparty_document.file_denied");
    if (!file.contentSha256 || !SHA256.test(file.contentSha256) || (expectedSha && file.contentSha256 !== expectedSha)) throw this.deny("结算 PDF 完整性摘要异常，请重新上传", "settlement.counterparty_document.file_denied");
    const loaded = await this.files.getFileBuffer(fileId);
    if (loaded.buffer.length !== file.sizeBytes || loaded.file.contentSha256 !== file.contentSha256 || createHash("sha256").update(loaded.buffer).digest("hex") !== file.contentSha256) throw this.deny("结算 PDF 原字节完整性校验失败，请重新上传", "settlement.counterparty_document.file_denied");
    try { return await inspectSignedPdf(loaded.buffer); } catch { throw this.deny("无法读取结算 PDF，请确认文件未损坏、未加密后重试", "settlement.counterparty_document.file_denied"); }
  }

  private comparePdfFacts(
    frozen: Awaited<ReturnType<typeof inspectSignedPdf>>,
    original: Awaited<ReturnType<typeof inspectSignedPdf>>
  ): PdfInspectionSnapshot {
    const differences = new Set<PdfInspectionSnapshot["differences"][number]>();
    if (frozen.pageCount !== original.pageCount) differences.add("page_count");
    for (let index = 0; index < Math.min(frozen.pages.length, original.pages.length); index += 1) {
      const left = frozen.pages[index];
      const right = original.pages[index];
      if (left.orientation !== right.orientation) differences.add("orientation");
      if (Math.abs(left.width - right.width) > 12 || Math.abs(left.height - right.height) > 12) {
        differences.add("dimensions");
      }
      if (left.rotationDegrees !== right.rotationDegrees) differences.add("rotation");
    }
    return {
      version: 1,
      frozenPageCount: frozen.pageCount,
      originalPageCount: original.pageCount,
      hasDifferences: differences.size > 0,
      differences: [...differences]
    };
  }

  private deny(message: string, action: string) { return new SettlementDocumentGovernanceDenial(message, action); }
  async persistDenial(draftId: string, actorUserId: string, error: unknown) {
    if (!(error instanceof SettlementDocumentGovernanceDenial) || !this.audit) return;
    try { await this.prisma.$transaction((tx) => this.audit!.record(tx, { actorUserId, action: error.action, businessType: "settlement_draft", businessId: draftId, metadata: { tag: error.action, reason: error.message } })); } catch { /* preserve original denial */ }
  }

}
