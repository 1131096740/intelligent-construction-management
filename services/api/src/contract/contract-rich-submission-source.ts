import { QUALIFICATION_FILES_KEY, SIMPLE_SCAN_FILES_KEY, simpleFileIds } from "../contract-html-document/contract-simple-workbench.types";
import { ConflictException } from "@nestjs/common";
import { Prisma, type FileObject } from "@prisma/client";
import { readRichBodyDocument, recordValue } from "../contract-html-document/contract-html-document.types";
import {
  CONTRACT_COUNTERPARTY_SCAN_LIMIT, CONTRACT_COUNTERPARTY_SCAN_MIME_TYPES, CONTRACT_COUNTERPARTY_SCAN_SLOT,
  CONTRACT_QUALIFICATION_MIME_TYPES,
  contractCounterpartyScanObjectPrefix, contractQualificationObjectPrefix, contractRichBodyObjectPrefix
} from "../file/contract-rich-body-file";

const SHA256 = /^[a-f0-9]{64}$/u;

function fileReference(file: FileObject) {
  return { fileId: file.id, contentSha256: file.contentSha256, sizeBytes: file.sizeBytes, mimeType: file.mimeType };
}

function validFile(file: FileObject | undefined, prefix: string, mimeTypes: readonly string[]): file is FileObject {
  return Boolean(file && file.storageStatus === "active" && !file.supersedesFileObjectId &&
    file.objectKey.startsWith(prefix) && mimeTypes.includes(file.mimeType) && file.sizeBytes > 0 &&
    SHA256.test(file.contentSha256 ?? ""));
}

export async function readRichSubmissionFiles(
  tx: Prisma.TransactionClient, versionId: string, draftData: unknown,
  revision: unknown, fingerprint: unknown, requestedIds?: readonly string[], lock = false
) {
  const document = readRichBodyDocument(draftData);
  if (!document?.pdfFileId || document.revision !== revision || document.contentSha256 !== fingerprint) {
    throw new ConflictException("请先保存当前合同正文并生成正文 PDF");
  }
  const draft = recordValue(draftData);
  const ids = requestedIds ?? (Object.hasOwn(draft, SIMPLE_SCAN_FILES_KEY) ? simpleFileIds(draft[SIMPLE_SCAN_FILES_KEY]) : (await tx.contractDraftAttachment.findMany({
    where: { contractVersionId: versionId, slotKey: CONTRACT_COUNTERPARTY_SCAN_SLOT },
    orderBy: { displayOrder: "asc" }
  })).map(row => row.fileId));
  if (ids.length > CONTRACT_COUNTERPARTY_SCAN_LIMIT || new Set(ids).size !== ids.length) {
    throw new ConflictException("乙方盖章回传件最多上传 20 份且不能重复");
  }
  const pdfId = document.pdfFileId;
  if (ids.includes(pdfId)) throw new ConflictException("乙方盖章回传件须与合同正文 PDF 分开上传");
  const allIds = [pdfId, ...ids].sort();
  if (lock) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FileObject" WHERE "id" IN (${Prisma.join(allIds)}) ORDER BY "id" FOR SHARE`);
  const files = new Map((await tx.fileObject.findMany({ where: { id: { in: allIds } } })).map(file => [file.id, file]));
  const pdf = files.get(pdfId);
  if (!validFile(pdf, contractRichBodyObjectPrefix(versionId), ["application/pdf"]) ||
    pdf.sizeBytes !== document.pdfSizeBytes || pdf.contentSha256 !== document.pdfSha256) {
    throw new ConflictException("当前合同正文 PDF 校验失败，请重新生成后提交");
  }
  const counterpartySignedFiles = ids.map((id, displayOrder) => {
    const file = files.get(id);
    if (!validFile(file, contractCounterpartyScanObjectPrefix(versionId), CONTRACT_COUNTERPARTY_SCAN_MIME_TYPES)) {
      throw new ConflictException("乙方盖章回传件与当前合同不一致，请重新上传");
    }
    return { ...fileReference(file), displayOrder, originalName: file.originalName };
  });
  const { html: _html, plainTextExcerpt: _text, ...richBodyDocumentMeta } = document;
  void _html;
  void _text;
  const qualificationIds = simpleFileIds(draft[QUALIFICATION_FILES_KEY]);
  const qualificationFiles = qualificationIds.length ? (await tx.fileObject.findMany({
    where: { id: { in: qualificationIds } }, orderBy: { id: "asc" }
  })).flatMap(file => validFile(file, contractQualificationObjectPrefix(versionId), CONTRACT_QUALIFICATION_MIME_TYPES)
    ? [{ ...fileReference(file), originalName: file.originalName }] : []) : [];
  return { pdf: fileReference(pdf), counterpartySignedFiles, richBodyDocumentMeta, qualificationFiles };
}

export async function assertRichSubmissionFiles(tx: Prisma.TransactionClient, versionId: string, snapshot: Record<string, unknown>) {
  const frozenScans = Array.isArray(snapshot.counterpartySignedFiles) ? snapshot.counterpartySignedFiles.map(recordValue) : [];
  const frozenPdf = Array.isArray(snapshot.files) && snapshot.files.length === 1 ? recordValue(snapshot.files[0]) : {};
  const refs = await readRichSubmissionFiles(tx, versionId, snapshot.draftData, snapshot.documentContentRevision,
    snapshot.documentContentFingerprint, frozenScans.map(file => String(file.fileId)));
  if (Object.entries(refs.pdf).some(([key, value]) => frozenPdf[key] !== value) ||
    refs.counterpartySignedFiles.some((file, index) => Object.entries(file).some(([key, value]) => frozenScans[index][key] !== value))) {
    throw new ConflictException("本轮合同正文或乙方盖章回传件校验失败");
  }
  return refs;
}
