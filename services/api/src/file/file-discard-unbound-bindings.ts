import { type FileObject, Prisma } from "@prisma/client";
import { hasAnyBusinessFileBinding } from "./file-business-binding";

/**
 * 中心注册表 `NON_RECEIPT_FILE_BINDINGS`（128 项）之外，所有可能引用 `FileObject`
 * 的表列或 JSONB 字段，供 `DELETE /files/:fileId` 零引用守卫与自动化 Schema 守卫单测共享。
 *
 * 严禁修改 `NON_RECEIPT_FILE_BINDINGS` 原有 128 项闭包（避免影响既有关联动态门禁）；
 * 新增业务文件引用字段如未纳入中心注册表，必须登记于此并在下方 `hasAnyUnboundDiscardBlocker` 中核查。
 */
export const DISCARD_EXTRA_FILE_BINDINGS = [
  "SpotProcurementReceiptPhoto.originalFileId",
  "SpotProcurementReceiptPhoto.watermarkedFileId",
  "ContractEconomicReviewFileReference.fileId",
  "UserFormDraftAttachment.fileId",
  "ProjectOwnerContractSupplement.fileId",
  "ExternalContractApplicationFile.fileId",
  "ContractV2ArchiveReview.fileIds"
] as const;

/**
 * Schema 中名称匹配 `*FileId` / `*FileIds` 但不表示其他业务表引用 `FileObject.id` 的白名单：
 * - `ContractArchiveEvidenceFile.archiveFileId` / `ContractV2ArchiveReview.archiveFileId` 指向父 `ContractArchiveFile.id`；
 * - `FileObject.supersedesFileObjectId` 为文件替换链自引用，已在 `nonReceiptBusinessFileBindingIds` 内双向校验。
 */
export const NON_FILE_OBJECT_ID_ALLOWLIST = [
  "ContractArchiveEvidenceFile.archiveFileId",
  "ContractV2ArchiveReview.archiveFileId",
  "FileObject.supersedesFileObjectId"
] as const;

type OptionalFileBindingTx = Prisma.TransactionClient & {
  contractEconomicReviewFileReference?: {
    findFirst?: (args: {
      where: { OR: Array<{ fileId?: string; objectKey?: string }> };
      select: { fileId: true };
    }) => Promise<{ fileId: string } | null>;
  };
  userFormDraftAttachment?: {
    findFirst?: (args: {
      where: { fileId: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
  projectOwnerContractSupplement?: {
    findFirst?: (args: {
      where: { fileId: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
  externalContractApplicationFile?: {
    findFirst?: (args: {
      where: { fileId: string };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
  contractV2ArchiveReview?: {
    findFirst?: (args: {
      where: { fileIds: { array_contains: string[] } };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
  };
};

/**
 * 全库 7 层零引用守卫（必须在事务内持有全局文件绑定锁与 `FileObject FOR UPDATE` 后调用）：
 * 1. `hasAnyBusinessFileBinding`（128 项中心注册表 + 收货照原/水印图 + 替换链双向 + 合同富文本正文前缀）
 * 2. `ContractEconomicReviewFileReference`（`fileId` 或 `objectKey`，与保留触发器对齐）
 * 3. `UserFormDraftAttachment`（草稿箱已存附件保护，防止删成断链）
 * 4. `ProjectOwnerContractSupplement`（业主合同补充协议）
 * 5. `ExternalContractApplicationFile`（表外/对上合同申请附件）
 * 6. `ContractV2ArchiveReview.fileIds`（JSONB 数组，不限状态）
 * 7. `FileObject` 物理存储别名（同一 `bucket + objectKey` 存在其他 `FileObject` 行）
 */
export async function hasAnyUnboundDiscardBlocker(
  tx: Prisma.TransactionClient,
  file: Pick<FileObject, "id" | "bucket" | "objectKey">
): Promise<boolean> {
  if (await hasAnyBusinessFileBinding(tx, [file.id])) {
    return true;
  }

  const typedTx = tx as OptionalFileBindingTx;

  if (typeof typedTx.contractEconomicReviewFileReference?.findFirst === "function") {
    const economicReviewRef = await typedTx.contractEconomicReviewFileReference.findFirst({
      where: {
        OR: [{ fileId: file.id }, { objectKey: file.objectKey }]
      },
      select: { fileId: true }
    });
    if (economicReviewRef) return true;
  }

  if (typeof typedTx.userFormDraftAttachment?.findFirst === "function") {
    const draftAttachment = await typedTx.userFormDraftAttachment.findFirst({
      where: { fileId: file.id },
      select: { id: true }
    });
    if (draftAttachment) return true;
  }

  if (typeof typedTx.projectOwnerContractSupplement?.findFirst === "function") {
    const ownerSupplement = await typedTx.projectOwnerContractSupplement.findFirst({
      where: { fileId: file.id },
      select: { id: true }
    });
    if (ownerSupplement) return true;
  }

  if (typeof typedTx.externalContractApplicationFile?.findFirst === "function") {
    const externalFile = await typedTx.externalContractApplicationFile.findFirst({
      where: { fileId: file.id },
      select: { id: true }
    });
    if (externalFile) return true;
  }

  if (typeof typedTx.contractV2ArchiveReview?.findFirst === "function") {
    const v2Review = await typedTx.contractV2ArchiveReview.findFirst({
      where: { fileIds: { array_contains: [file.id] } },
      select: { id: true }
    });
    if (v2Review) return true;
  }

  if (typeof tx.fileObject?.findFirst === "function") {
    const physicalAlias = await tx.fileObject.findFirst({
      where: {
        id: { not: file.id },
        bucket: file.bucket,
        objectKey: file.objectKey
      },
      select: { id: true }
    });
    if (physicalAlias) return true;
  }

  return false;
}
