import { ForbiddenException, Injectable } from "@nestjs/common";
import { ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { nonReceiptBusinessFileBindingIds } from "../file/file-business-binding";

export type RetentionApplyScope =
  | "temporary"
  | "business_purge"
  | "retain_only";

export interface RetentionCategory {
  key: string;
  label: string;
  retentionDays: number | null;
  candidateCount: number;
  oldestCandidateAt: string | null;
  applyScope: RetentionApplyScope;
  rule: string;
  blockedReason?: string;
}

const DAY_MS = 86_400_000;
const UNBOUND_FILE_SCAN_PAGE_SIZE = 500;
const UNBOUND_FILE_SCAN_MAX_PAGES = 200;
const TERMINAL_JOB_STATUSES = [
  "completed",
  "failed",
  "discarded",
  "invalidated"
];

function iso(value: Date | null | undefined) {
  return value?.toISOString() ?? null;
}

@Injectable()
export class DraftRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async preview(now = new Date()) {
    const before = (days: number) =>
      new Date(now.getTime() - days * DAY_MS);
    const [
      settlementImportStats,
      settlementPreviewStats,
      layoutPreviewStats,
      billImportStats,
      generatedDocuments,
      failedGeneratedDocumentStats,
      saveReceiptStats,
      abandonedDraftStats,
      unboundFiles
    ] = await Promise.all([
      this.prisma.settlementImport.aggregate({
        where: {
          status: { in: ["preview", "failed"] },
          updatedAt: { lt: before(7) }
        },
        _count: { _all: true },
        _min: { updatedAt: true }
      }),
      this.prisma.settlementTemplatePreviewJob.aggregate({
        where: {
          status: { in: TERMINAL_JOB_STATUSES },
          updatedAt: { lt: before(7) }
        },
        _count: { _all: true },
        _min: { updatedAt: true }
      }),
      this.prisma.contractLayoutPreviewJob.aggregate({
        where: { status: { in: TERMINAL_JOB_STATUSES } },
        _count: { _all: true },
        _min: { updatedAt: true }
      }),
      this.prisma.contractBillImport.aggregate({
        where: {
          status: { in: ["preview", "failed"] },
          createdAt: { lt: before(7) }
        },
        _count: { _all: true },
        _min: { createdAt: true }
      }),
      this.prisma.contractGeneratedDocument.findMany({
        where: {
          purpose: "draft",
          status: { in: [...ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES, "stale"] }
        },
        orderBy: [
          { contractVersionId: "asc" },
          { sourceRevision: "desc" },
          { updatedAt: "desc" },
          { id: "desc" }
        ],
        select: { id: true, contractVersionId: true, updatedAt: true }
      }),
      this.prisma.contractGeneratedDocument.aggregate({
        where: {
          purpose: "draft",
          status: "failed"
        },
        _count: { _all: true },
        _min: { updatedAt: true }
      }),
      this.prisma.contractDraftSaveRequest.aggregate({
        where: { createdAt: { lt: before(7) } },
        _count: { _all: true },
        _min: { createdAt: true }
      }),
      this.prisma.contractVersion.aggregate({
        where: {
          status: "abandoned",
          abandonedAt: { lt: before(7) },
          abandonReason: null,
          changeType: "original",
          versionNo: 1
        },
        _count: { _all: true },
        _min: { abandonedAt: true }
      }),
      this.unboundFilePreview(before(1))
    ]);
    const settlementImports = settlementImportStats._count._all;
    const settlementPreviewJobs = settlementPreviewStats._count._all;
    const layoutPreviewJobs = layoutPreviewStats._count._all;
    const billImports = billImportStats._count._all;
    const failedGeneratedDocuments = failedGeneratedDocumentStats._count._all;
    const saveReceipts = saveReceiptStats._count._all;
    const abandonedDrafts = abandonedDraftStats._count._all;
    const seenGeneratedVersions = new Set<string>();
    const supersededGeneratedDocuments = generatedDocuments.filter(
      (document) => {
        if (seenGeneratedVersions.has(document.contractVersionId)) return true;
        seenGeneratedVersions.add(document.contractVersionId);
        return false;
      }
    );
    const categories: RetentionCategory[] = [
      {
        key: "unbound_temporary_file",
        label: "未绑定上传文件",
        retentionDays: 1,
        candidateCount: unboundFiles.truncated ? 0 : unboundFiles.count,
        oldestCandidateAt: iso(unboundFiles.oldest),
        applyScope: "temporary",
        rule: "活动文件超过 24 小时，且全量业务绑定与文件替换链均无引用",
        ...(unboundFiles.truncated
          ? { blockedReason: "FILE_SCAN_TRUNCATED" }
          : {})
      },
      {
        key: "contract_bill_import_preview",
        label: "合同清单 Excel 导入预览和失败记录",
        retentionDays: 7,
        candidateCount: billImports,
        oldestCandidateAt: iso(billImportStats._min.createdAt),
        applyScope: "temporary",
        rule: "仅预览或失败记录且超过 7 天；已应用导入永久保留"
      },
      {
        key: "settlement_contract_import_preview",
        label: "结算/合同导入预览文件",
        retentionDays: 7,
        candidateCount: settlementImports + settlementPreviewJobs,
        oldestCandidateAt:
          [
            settlementImportStats._min.updatedAt,
            settlementPreviewStats._min.updatedAt
          ]
            .filter((value): value is Date => value instanceof Date)
            .sort((left, right) => left.getTime() - right.getTime())[0]
            ?.toISOString() ?? null,
        applyScope: "temporary",
        rule: "仅预览或失败记录且超过 7 天；正式结算及其文件永久保留"
      },
      {
        key: "render_intermediate_file",
        label: "DOCX/PDF 渲染中间临时文件",
        retentionDays: 0,
        candidateCount: layoutPreviewJobs + failedGeneratedDocuments,
        oldestCandidateAt:
          [
            layoutPreviewStats._min.updatedAt,
            failedGeneratedDocumentStats._min.updatedAt
          ]
            .filter((value): value is Date => value instanceof Date)
            .sort((left, right) => left.getTime() - right.getTime())[0]
            ?.toISOString() ?? null,
        applyScope: "temporary",
        rule: "成功绑定或失败收尾后立即清理；正式文件、审批冻结文件和归档禁止删除"
      },
      {
        key: "contract_draft_preview_superseded",
        label: "合同草稿旧预览",
        retentionDays: 0,
        candidateCount: supersededGeneratedDocuments.length,
        oldestCandidateAt: iso(
          supersededGeneratedDocuments
            .map((document) => document.updatedAt)
            .sort((left, right) => left.getTime() - right.getTime())[0]
        ),
        applyScope: "temporary",
        rule: "每个合同版本仅保留最新一组成功 DOCX/PDF；其余成功草稿预览进入候选"
      },
      {
        key: "contract_draft_save_receipt",
        label: "合同草稿自动保存技术收据",
        retentionDays: 7,
        candidateCount: saveReceipts,
        oldestCandidateAt: iso(saveReceiptStats._min.createdAt),
        applyScope: "temporary",
        rule: "仅草稿自动保存临时收据超过 7 天；提交审批防重记录和审计日志永久保留"
      },
      {
        key: "pristine_abandoned_contract_draft",
        label: "已逻辑删除的纯净合同草稿",
        retentionDays: 7,
        candidateCount: abandonedDrafts,
        oldestCandidateAt: iso(abandonedDraftStats._min.abandonedAt),
        applyScope: "business_purge",
        rule: "至少 7 天宽限且执行前重新锁定证明全程纯净；仅已废弃的原始草稿可候选，已生效或已被替代（含历史生效版本）永久排除；默认永远只预览"
      },
      {
        key: "contract_draft_checkpoint",
        label: "合同草稿检查点",
        retentionDays: null,
        candidateCount: 0,
        oldestCandidateAt: null,
        applyScope: "retain_only",
        rule: "当前阶段只读保留；后续阶段须另行授权后才可讨论删除"
      }
    ];
    return {
      generatedAt: now.toISOString(),
      mode: "preview_only" as const,
      executionAllowed: false,
      policyVersion: "contract-draft-retention-v2",
      businessDraftPurgeEnabled: false,
      totalCandidateCount: categories.reduce(
        (sum, category) => sum + category.candidateCount,
        0
      ),
      categories,
      fileScanTruncated: unboundFiles.truncated,
      notice:
        "这是只读候选预览。临时文件清理与业务草稿彻底删除使用不同授权门；任何正式文件、审批冻结文件、归档、历史付款凭证和草稿检查点均不在本次删除范围。"
    };
  }

  async controlledEntry(mode: "preview" | "execute") {
    if (mode === "execute") {
      throw new ForbiddenException(
        "保留策略执行只允许受控运维脚本；HTTP 入口拒绝物理删除"
      );
    }
    return this.preview();
  }

  private async unboundFilePreview(cutoff: Date) {
    const probe = await this.prisma.fileObject.findMany({
      where: {
        storageStatus: { in: ["active", "deleting"] },
        createdAt: { lt: cutoff }
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 1,
      select: { id: true }
    });
    if (!probe.length) {
      return { count: 0, oldest: null as Date | null, truncated: false };
    }

    let count = 0;
    let oldest: Date | null = null;
    let truncated = false;

    await this.prisma.$transaction(
      async (tx) => {
        let cursor: { createdAt: Date; id: string } | null = null;

        for (let pages = 0; pages <= UNBOUND_FILE_SCAN_MAX_PAGES; pages += 1) {
          const files: Array<{
            id: string;
            createdAt: Date;
            supersedesFileObjectId: string | null;
          }> = await tx.fileObject.findMany({
            where: {
              storageStatus: { in: ["active", "deleting"] },
              createdAt: { lt: cutoff },
              ...(cursor
                ? {
                    OR: [
                      { createdAt: { gt: cursor.createdAt } },
                      { createdAt: cursor.createdAt, id: { gt: cursor.id } }
                    ]
                  }
                : {})
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: UNBOUND_FILE_SCAN_PAGE_SIZE,
            select: {
              id: true,
              createdAt: true,
              supersedesFileObjectId: true
            }
          });
          if (!files.length) break;

          if (pages >= UNBOUND_FILE_SCAN_MAX_PAGES) {
            truncated = true;
            count = 0;
            oldest = oldest ?? files[0]?.createdAt ?? null;
            break;
          }

          const chainBound = new Set(
            files.flatMap((file) =>
              file.supersedesFileObjectId
                ? [file.id, file.supersedesFileObjectId]
                : []
            )
          );
          const pending = files.filter((file) => !chainBound.has(file.id));
          if (pending.length) {
            const pendingIds = pending.map((file) => file.id);
            const userFormDraftAttachmentClient = (
              tx as unknown as {
                userFormDraftAttachment?: Prisma.TransactionClient["userFormDraftAttachment"];
              }
            ).userFormDraftAttachment;
            const [
              nonReceipt,
              receiptPhotos,
              replacements,
              userFormDraftAttachments
            ] = await Promise.all([
              nonReceiptBusinessFileBindingIds(tx, pendingIds),
              tx.spotProcurementReceiptPhoto.findMany({
                where: {
                  OR: [
                    { originalFileId: { in: pendingIds } },
                    { watermarkedFileId: { in: pendingIds } }
                  ]
                },
                select: {
                  originalFileId: true,
                  watermarkedFileId: true
                }
              }),
              tx.fileObject.findMany({
                where: { supersedesFileObjectId: { in: pendingIds } },
                select: { id: true, supersedesFileObjectId: true }
              }),
              typeof userFormDraftAttachmentClient?.findMany === "function"
                ? userFormDraftAttachmentClient.findMany({
                    where: { fileId: { in: pendingIds } },
                    select: { fileId: true }
                  })
                : Promise.resolve([])
            ]);
            const boundIds = new Set([
              ...nonReceipt,
              ...receiptPhotos.flatMap((photo) => [
                photo.originalFileId,
                photo.watermarkedFileId
              ]),
              ...replacements.flatMap((file) => [
                file.id,
                file.supersedesFileObjectId
              ]),
              ...userFormDraftAttachments.map((attachment) => attachment.fileId)
            ]);
            for (const file of pending) {
              if (!boundIds.has(file.id)) {
                count += 1;
                if (!oldest) oldest = file.createdAt;
              }
            }
          }

          if (files.length < UNBOUND_FILE_SCAN_PAGE_SIZE) break;
          const last = files[files.length - 1]!;
          cursor = { createdAt: last.createdAt, id: last.id };
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );

    return { count, oldest, truncated };
  }
}
