import { readOrdinaryContractTaxFact } from "../contract/contract-effective-tax.service";
import { watermarkApprovalPdf } from "../approval/approval-pdf-watermark";
import { buildDynamicPdfWatermarkLines } from "../common/pdf-watermark";
import { finalApprovalEvidence } from "../approval/approval-evidence";
import { assertNoConfirmedSignedSettlementForPeriod } from "../operating-ledger/settlement-source-dedup";
import { assertEconomicContractReady, lockEconomicProject } from "../contract-ledger/contract-economic-coverage";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma, type Settlement } from "@prisma/client";
import {
  resolveEffectiveRoleKeys,
  roleLabel,
  contractInvoiceTypeLabel,
  contractTaxModeLabel,
  SettlementStatus,
  type ContractInvoiceType,
  type ContractTaxMode,
  type RoleKey
} from "@jiangkong/shared-domain";
import { ApprovalFormService } from "../approval/approval-form.service";
import { verifyApprovalSignatureSnapshot } from "../approval/approval-signature-snapshot";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import {
  dbMoneyToBigInt,
  deriveTaxExclusiveUnitPrice,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import type { ConfirmSettlementArchiveDto } from "./dto/confirm-settlement-archive.dto";
import type { GenerateSettlementPdfArchiveDto } from "./dto/generate-settlement-pdf-archive.dto";
import type { UploadSettlementArchiveFileDto } from "./dto/upload-settlement-archive-file.dto";
import {
  renderSettlementArchivePdf,
  renderSettlementDraftExcel,
  type SettlementDocumentInput
} from "./settlement-document-renderer";
import { SettlementSignedDocumentService } from "./settlement-signed-document.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";

interface SettlementApprovalNode {
  name: string;
  mode: "all" | "any";
  roleKeys: RoleKey[];
}

interface SettlementApprovalActionLogSnapshot {
  id: string;
  signatureVersionIdSnapshot?: string | null;
  action: string;
  actorUserId: string;
  comment: string | null;
  createdAt: Date;
  metadata?: unknown;
  approvedRoleKey?: string | null;
  signatureFileIdSnapshot?: string | null;
  signatureSha256Snapshot?: string | null;
}

interface SettlementApprovalLogMetadataSnapshot {
  nodeName?: string;
  roleKey?: RoleKey;
  roleName?: string;
  approverName?: string;
}

interface SettlementDocumentSnapshotClient {
  contractVersion?: {
    findUnique(args: {
      where: { id: string };
    }): Promise<{
      invoiceType: string | null;
      taxMode: string | null;
      defaultTaxRatePercent: Prisma.Decimal | null;
      taxFactRevision: number;
      signingSubjectType?: string | null;
      affiliateNameSnapshot?: string | null;
      companyEntityNameSnapshot?: string | null;
    } | null>;
  };
  contractTaxFactRevision?: {
    findFirst(args: {
      where: {
        contractVersionId: string;
        revisionNo: number;
        status: string;
      };
    }): Promise<{
      invoiceType: string | null;
      taxMode: string | null;
      defaultTaxRatePercent: Prisma.Decimal | null;
    } | null>;
  };
  settlementLine?: {
    findMany(args: {
      where: { settlementId: string };
      orderBy: { sortOrder: "asc" };
    }): Promise<
      Array<{
        contractBillRowId: string | null;
        sourceType: string;
        name: string;
        unit: string | null;
        quantity: Prisma.Decimal | null;
        unitPriceSnapshot: Prisma.Decimal | null;
        taxRatePercentSnapshot: Prisma.Decimal | null;
        pricingModeSnapshot: string | null;
        amountCents: bigint;
        taxExclusiveAmountCents: bigint | null;
        taxAmountCents: bigint | null;
        remark: string | null;
      }>
    >;
  };
}

@Injectable()
export class SettlementService {
  constructor(
    private readonly prisma?: PrismaService,
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    @Optional()
    private readonly signedDocuments?: SettlementSignedDocumentService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService()
  ) {}

  private async useSettlementExceptionQuotaUsage(
    tx: Prisma.TransactionClient,
    settlementId: string,
    actorUserId: string
  ) {
    const updated = await tx.projectSettlementExceptionQuotaUsage.updateMany({
      where: { settlementId, status: "occupied" },
      data: { status: "used" }
    });

    if (updated.count > 0) {
      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.exception_quota.use",
        businessType: "settlement",
        businessId: settlementId,
        metadata: { usedUsageCount: updated.count }
      });
    }
  }

  async uploadArchiveFile(
    settlementId: string,
    actorUserId: string,
    input: UploadSettlementArchiveFileDto
  ) {
    if (!this.prisma) {
      throw new Error("结算归档上传服务暂不可用，请稍后重试或联系管理员");
    }

    return this.prisma.$transaction(async (tx) => {
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "Settlement" WHERE "id" = ${settlementId} FOR UPDATE
        `);
      }
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.governanceVersion === 1) {
        throw new BadRequestException("新结算由系统自动生成最终签名合成件，不得上传普通归档文件");
      }

      if (settlement.status !== "approved_pending_archive") {
        throw new Error("当前结算单尚不能上传归档文件，请确认审批已通过并等待归档");
      }

      if (!this.files) {
        throw new Error("结算归档文件服务暂不可用，请稍后重试或联系管理员");
      }
      await this.files.assertCanDownloadFile(tx, input.fileId, actorUserId);

      const archiveFile = await tx.settlementArchiveFile.create({
        data: {
          settlementId: settlement.id,
          fileId: input.fileId,
          uploadedByUserId: actorUserId,
          status: "pending_confirm"
        }
      });

      await tx.settlement.update({
        where: { id: settlement.id },
        data: { status: "pending_archive_confirm" satisfies SettlementStatus }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.archive.upload",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          fileId: input.fileId,
          archiveFileId: archiveFile.id
        }
      });

      return archiveFile;
    });
  }

  async confirmArchiveFile(
    settlementId: string,
    actorUserId: string,
    input: ConfirmSettlementArchiveDto
  ) {
    if (!this.prisma) {
      throw new Error("结算归档确认服务暂不可用，请稍后重试或联系管理员");
    }

    if (!input.confirmationPassword?.trim()) {
      throw new Error("确认结算归档需要当前登录密码");
    }

    if (!this.auth) {
      throw new Error("当前密码校验服务暂不可用，请稍后重试或联系管理员");
    }

    if (typeof (this.prisma as unknown as { settlement?: { findUnique?: unknown } })?.settlement?.findUnique === "function") {
      const preSettlement = await this.prisma.settlement.findUnique({ where: { id: settlementId } });
      if (preSettlement === null) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }
      if (preSettlement) {
        if (typeof preSettlement.status === "string" && preSettlement.status !== "pending_archive_confirm") {
          throw new Error("当前结算单尚不能确认归档，请先上传已签署的结算归档文件");
        }
        if (
          preSettlement.governanceVersion === 1 &&
          typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
        ) {
          const actorRoles = await this.loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, preSettlement.projectId);
          if (!actorRoles.includes("contract_director")) {
            throw new BadRequestException("仅所属项目合同部主管可以确认最终签名合成件归档");
          }
        } else if (preSettlement.governanceVersion !== 1) {
          if (!input.archiveFileId) {
            throw new BadRequestException("请选择结算归档文件");
          }
          if (typeof (this.prisma as unknown as { settlementArchiveFile?: { findFirst?: unknown } })?.settlementArchiveFile?.findFirst === "function") {
            const archiveFile = await this.prisma.settlementArchiveFile.findFirst({
              where: { id: input.archiveFileId, settlementId: preSettlement.id }
            });
            if (archiveFile === null) {
              throw new Error("未找到待确认的结算归档文件，请刷新后重试");
            }
            if (archiveFile) {
              if (typeof archiveFile.status === "string" && archiveFile.status !== "pending_confirm") {
                throw new Error("该结算归档文件已处理，不能重复确认");
              }
              if (archiveFile.uploadedByUserId === actorUserId) {
                throw new ForbiddenException("结算归档上传人不能自行确认归档，请由合同部主管确认");
              }
            }
          }
        }
      }
    }

    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      await assertPasswordInTx(tx);
      const projectScope=await tx.settlement.findUnique({where:{id:settlementId},select:{projectId:true}});
      if(projectScope)await lockEconomicProject(tx,projectScope.projectId);
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "Settlement" WHERE "id" = ${settlementId} FOR UPDATE
        `);
      }
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.status !== "pending_archive_confirm") {
        throw new Error("当前结算单尚不能确认归档，请先上传已签署的结算归档文件");
      }

      await assertEconomicContractReady(tx, settlement.projectId, `contract:${settlement.contractId}`, settlement.amountCents, `settlement:${settlement.id}`, settlement.contractVersionId);

      if (settlement.governanceVersion === 1) {
        const actorRoles = await this.loadActorRoleKeys(tx, actorUserId, settlement.projectId);
        if (!actorRoles.includes("contract_director")) {
          throw new BadRequestException("仅所属项目合同部主管可以确认最终签名合成件归档");
        }
        if (!this.signedDocuments) {
          throw new BadRequestException("结算签名合成服务暂不可用，请稍后重试");
        }
        const finalDocument = await this.signedDocuments.confirmInTransaction(
          tx,
          settlement.id,
          actorUserId
        );
        const effectiveSettlement = await tx.settlement.update({
          where: { id: settlement.id }, data: { status: "effective" satisfies SettlementStatus }
        });
        await this.closeContractAfterFinalSettlement(tx, effectiveSettlement, actorUserId);
        await this.useSettlementExceptionQuotaUsage(tx, settlement.id, actorUserId);
        await this.appendOperatingSettlement(
          tx,
          effectiveSettlement.projectId,
          effectiveSettlement.id,
          actorUserId,
          settlement
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "settlement.archive.confirm",
          businessType: "settlement",
          businessId: settlement.id,
          metadata: { signedDocumentId: finalDocument.id, fileId: finalDocument.fileId }
        });
        return effectiveSettlement;
      }

      if (!input.archiveFileId) {
        throw new BadRequestException("请选择结算归档文件");
      }

      const archiveFile = await tx.settlementArchiveFile.findFirst({
        where: {
          id: input.archiveFileId,
          settlementId: settlement.id
        }
      });

      if (!archiveFile) {
        throw new Error("未找到待确认的结算归档文件，请刷新后重试");
      }

      if (archiveFile.status !== "pending_confirm") {
        throw new Error("该结算归档文件已处理，不能重复确认");
      }

      if (archiveFile.uploadedByUserId === actorUserId) {
        throw new ForbiddenException("结算归档上传人不能自行确认归档，请由合同部主管确认");
      }

      const confirmedAt = new Date();
      await tx.settlementArchiveFile.update({
        where: { id: archiveFile.id },
        data: {
          confirmedByUserId: actorUserId,
          confirmedAt,
          status: "confirmed"
        }
      });

      const effectiveSettlement = await tx.settlement.update({
        where: { id: settlement.id },
        data: { status: "effective" satisfies SettlementStatus }
      });

      await this.closeContractAfterFinalSettlement(tx, effectiveSettlement, actorUserId);
      await this.useSettlementExceptionQuotaUsage(tx, settlement.id, actorUserId);
      await this.appendOperatingSettlement(
        tx,
        effectiveSettlement.projectId,
        effectiveSettlement.id,
        actorUserId,
        settlement
      );

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.archive.confirm",
        businessType: "settlement",
        businessId: settlement.id,
        metadata: {
          archiveFileId: archiveFile.id
        }
      });

      return effectiveSettlement;
    });
  }

  private async appendOperatingSettlement(
    tx: Prisma.TransactionClient,
    projectId: string,
    settlementId: string,
    actorUserId: string,
    settlement: Pick<Settlement, "contractId" | "contractVersionId" | "periodLabel" | "code">
  ): Promise<void> {
    await this.assertNoConfirmedSignedSettlementForPeriod(
      tx,
      projectId,
      settlement
    );
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: "settlement",
        sourceBusinessId: settlementId
      },
      actorUserId
    );
  }

  /**
   * 旧结算生效与已签结算确认都能确认同一笔下游成本。若同一合同版本、同一
   * 结算期次已由新已签结算确认，旧入口必须 fail-closed，整个归档确认事务回滚。
   */
  private async assertNoConfirmedSignedSettlementForPeriod(
    tx: Prisma.TransactionClient,
    projectId: string,
    legacy: Pick<Settlement, "contractId" | "contractVersionId" | "periodLabel" | "code">
  ): Promise<void> {
    try {
      await assertNoConfirmedSignedSettlementForPeriod(tx, {
        projectId,
        ...legacy
      });
    } catch (error) {
      throw new ConflictException((error as Error).message);
    }
  }

  private async closeContractAfterFinalSettlement(
    tx: Prisma.TransactionClient,
    settlement: Pick<Settlement, "id" | "contractId" | "isFinal">,
    actorUserId: string
  ) {
    if (!settlement.isFinal) return;
    const closedAt = new Date();
    const closed = await tx.contract.updateMany({
      where: {
        id: settlement.contractId,
        settlementClosedAt: null,
        finalSettlementId: null
      },
      data: {
        settlementClosedAt: closedAt,
        finalSettlementId: settlement.id
      }
    });
    if (closed.count !== 1) {
      throw new ConflictException("合同结算入口已被其他最终结算关闭，请刷新后核对");
    }
    await this.audit.record(tx, {
      actorUserId,
      action: "contract.settlement.close",
      businessType: "contract",
      businessId: settlement.contractId,
      metadata: { finalSettlementId: settlement.id, settlementClosedAt: closedAt.toISOString() }
    });
  }

  async generatePdfArchive(
    settlementId: string,
    actorUserId: string,
    input: GenerateSettlementPdfArchiveDto = {}
  ) {
    if (!this.prisma) {
      throw new Error("结算归档 PDF 服务暂不可用，请稍后重试或联系管理员");
    }

    if (!this.files) {
      throw new Error("结算归档 PDF 文件服务暂不可用，请稍后重试或联系管理员");
    }

    const templateKey = input.templateKey ?? "settlement_archive";
    const departmentScope = input.departmentScope ?? "contract";
    const source = await this.prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new Error("未找到结算单，请刷新结算台账后重试");
      }

      if (settlement.governanceVersion === 1) {
        throw new BadRequestException("新结算仅使用受治理最终签名合成件，不得生成普通归档 PDF");
      }

      if (
        !["approved_pending_archive", "pending_archive_confirm", "effective", "partially_paid", "paid"].includes(
          settlement.status
        )
      ) {
        throw new Error("当前结算单尚不能生成归档 PDF，请先完成审批或归档确认");
      }

      const existingPdf = await tx.pdfDocument.findFirst({
        where: {
          businessType: "settlement",
          businessId: settlement.id,
          templateKey
        }
      });

      if (existingPdf) {
        throw new Error("结算归档 PDF 已生成，请勿重复生成");
      }

      const source = await this.loadSettlementDocumentInput(tx, settlement.id);
      const instance = await tx.approvalInstance.findFirst({
        where: { businessType: "settlement", businessId: settlement.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      const actions = instance ? await tx.approvalActionLog.findMany({
        where: { approvalInstanceId: instance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }) : [];
      finalApprovalEvidence(instance?.status ?? "", instance?.frozenNodes, actions);
      if (!settlement.preparerSignatureFileId || !settlement.preparerSignatureSha256) {
        throw new BadRequestException("历史结算缺少编制人签名证据，不能补造正式结算单");
      }
      return source;
    });
    const buffer = await renderSettlementArchivePdf(source);
    const file = await this.files.uploadPrivateFile({
      originalName: `${source.settlementCode}-${templateKey}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });

    return this.prisma.$transaction(async (tx) => {
      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "settlement",
          businessId: source.settlementId,
          fileId: file.id,
          templateKey
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "settlement",
          businessId: source.settlementId,
          fileId: file.id,
          departmentScope
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "settlement.pdf_archive.generate",
        businessType: "settlement",
        businessId: source.settlementId,
        metadata: {
          code: source.settlementCode,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id,
          fileId: file.id,
          templateKey,
          departmentScope
        }
      });

      return { pdfDocument, archiveRecord };
    });
  }

  async exportDraftExcel(settlementId: string, _actorUserId: string) {
    void _actorUserId;

    if (!this.prisma) {
      throw new ServiceUnavailableException("结算明细表导出服务暂不可用，请稍后重试或联系管理员");
    }

    const source = await this.prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId }
      });

      if (!settlement) {
        throw new NotFoundException("结算单不存在，无法导出结算明细表。请刷新结算台账后重试");
      }

      if (!["approval_pending", "in_approval", "approval_rejected"].includes(settlement.status)) {
        if (["effective", "partially_paid", "paid"].includes(settlement.status)) {
          throw new BadRequestException("已生效结算不支持导出草稿表格，请下载正式归档件");
        }
        throw new BadRequestException("当前结算单不是审批中或审批退回状态，不能导出草稿明细表。请在结算发起或退回后再导出");
      }

      return this.loadSettlementDocumentInput(tx, settlement.id, true);
    });

    return {
      buffer: await renderSettlementDraftExcel(source),
      fileName: `${source.settlementCode}-结算单-草稿.xlsx`
    };
  }

  async downloadLatestApprovalPdf(
    settlementId: string,
    actorUserId: string,
    confirmationPassword?: string,
    downloadReason?: string
  ) {
    const resolvedReason = downloadReason?.trim() || "结算审批单下载";
    const round = this.prisma && await this.pendingApprovalPdfRound(this.prisma, settlementId);
    if (!round) {
      if (!this.approvalForms) throw new BadRequestException("结算单下载服务暂不可用");
      return this.approvalForms.renderForDownload(
        "settlement",
        settlementId,
        actorUserId,
        confirmationPassword?.trim() || undefined,
        resolvedReason
      );
    }
    if (!this.files || !this.prisma) throw new BadRequestException("结算单下载服务暂不可用");
    await this.files.assertCanViewApprovalFlow("settlement", settlementId, actorUserId);
    if (confirmationPassword?.trim()) {
      if (!this.auth) throw new BadRequestException("结算单下载服务暂不可用");
      await this.auth.confirmPassword(actorUserId, confirmationPassword);
    }
    const input = await this.prisma.$transaction(async (tx) => {
      const current = await this.pendingApprovalPdfRound(tx, settlementId);
      if (current?.id !== round.id || current.updatedAt.getTime() !== round.updatedAt.getTime()) {
        throw new ConflictException("结算审批进度已变化，请刷新后重新下载");
      }
      return this.loadSettlementDocumentInput(tx, settlementId);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const downloader = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { name: true, phone: true } });
    const buffer = await watermarkApprovalPdf(
      await renderSettlementArchivePdf({ ...input, approvalPreview: true }),
      buildDynamicPdfWatermarkLines(
        { name: downloader?.name ?? "下载人未读取", phone: downloader?.phone },
        { extraLines: ["审批未完成，仅供查看"] }
      )
    );
    const current = await this.pendingApprovalPdfRound(this.prisma, settlementId);
    if (current?.id !== round.id || current.updatedAt.getTime() !== round.updatedAt.getTime()) {
      throw new ConflictException("结算审批进度已变化，请刷新后重新下载");
    }
    await this.audit.record(this.prisma, {
      actorUserId, action: "approval.form.download", businessType: "settlement", businessId: settlementId,
      metadata: { approvalInstanceId: round.id, businessCode: input.settlementCode, downloadReason: resolvedReason, incomplete: true }
    });
    return { buffer, fileName: `审批未完成-${input.settlementCode}-结算审批单.pdf` };
  }

  async canDownloadPendingApprovalPdf(settlementId: string, actorUserId: string) {
    if (!this.prisma || !this.auth || !this.files || !await this.pendingApprovalPdfRound(this.prisma, settlementId)) return false;
    return this.files.canViewApprovalFlow("settlement", settlementId, actorUserId);
  }

  private async pendingApprovalPdfRound(tx: Prisma.TransactionClient, settlementId: string) {
    const settlement = await tx.settlement.findUnique({ where: { id: settlementId }, select: { status: true } });
    if (!settlement || !["in_approval", "approval_pending"].includes(settlement.status)) return null;
    const instance = await tx.approvalInstance.findFirst({
      where: { businessType: "settlement", businessId: settlementId, flowType: "settlement.approve" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true, updatedAt: true }
    });
    return instance && ["in_progress", "approval_pending"].includes(instance.status) ? instance : null;
  }

  private async loadSettlementDocumentInput(
    tx: Prisma.TransactionClient,
    settlementId: string,
    draftHistory = false
  ): Promise<SettlementDocumentInput> {
    const settlement = await tx.settlement.findUnique({
      where: { id: settlementId }
    });

    if (!settlement) {
      throw new Error("未找到该结算单，请刷新结算台账后重试");
    }

    const documentSnapshotClient = tx as unknown as SettlementDocumentSnapshotClient;
    const [contract, project, previousSettlements, approvalInstance, contractVersion, settlementLines, frozenTaxRevision] = await Promise.all([
      tx.contract.findUnique({
        where: { id: settlement.contractId },
        select: {
          id: true,
          code: true,
          name: true,
          contractTypeKey: true,
          counterparty: true,
          companyEntityName: true
        }
      }),
      tx.project.findUnique({
        where: { id: settlement.projectId },
        select: { id: true, name: true }
      }),
      tx.settlement.findMany({
        where: {
          contractId: settlement.contractId,
          id: { not: settlement.id },
          status: { in: ["effective", "partially_paid", "paid"] }
        },
        select: { amountCents: true }
      }),
      tx.approvalInstance.findFirst({
        where: {
          businessType: "settlement",
          businessId: settlement.id,
          flowType: "settlement.approve"
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      }),
      documentSnapshotClient.contractVersion?.findUnique({
        where: { id: settlement.contractVersionId }
      }) ?? Promise.resolve(null),
      documentSnapshotClient.settlementLine?.findMany({
        where: { settlementId: settlement.id },
        orderBy: { sortOrder: "asc" }
      }) ?? Promise.resolve([]),
      settlement.taxFactRevisionSnapshot !== null &&
      documentSnapshotClient.contractTaxFactRevision
        ? readOrdinaryContractTaxFact(tx, settlement.contractVersionId, settlement.contractId, settlement.taxFactRevisionSnapshot)
          .then(ordinary => ordinary ?? documentSnapshotClient.contractTaxFactRevision!.findFirst({
            where: {
              contractVersionId: settlement.contractVersionId,
              revisionNo: settlement.taxFactRevisionSnapshot!,
              status: "confirmed"
            }
          }))
        : Promise.resolve(null)
    ]);

    if (!contract) {
      throw new Error("未找到结算关联合同，请刷新结算台账后重试");
    }

    if (!project) {
      throw new Error("未找到结算所属项目，请刷新结算台账后重试");
    }

    const actionLogs = approvalInstance
      ? await tx.approvalActionLog.findMany({
          where: { approvalInstanceId: approvalInstance.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        })
      : [];
    const currentTaxFactsStillMatch =
      settlement.taxFactRevisionSnapshot !== null &&
      settlement.taxFactRevisionSnapshot === (contractVersion?.taxFactRevision ?? null);
    const lineTaxRates = Array.from(
      new Set(
        settlementLines
          .map((line) => decimalSnapshotText(line.taxRatePercentSnapshot))
          .filter((rate): rate is string => rate !== null)
      )
    );
    const invoiceType =
      settlement.invoiceTypeSnapshot ??
      frozenTaxRevision?.invoiceType ??
      (currentTaxFactsStillMatch ? contractVersion?.invoiceType ?? null : null);
    const taxMode =
      frozenTaxRevision?.taxMode ??
      (currentTaxFactsStillMatch ? contractVersion?.taxMode ?? null : null) ??
      (lineTaxRates.length > 1
        ? "multiple_rate"
          : lineTaxRates.length === 1
            ? "single_rate"
            : null);
    assertSettlementDocumentTaxFacts(invoiceType, taxMode);
    const defaultTaxRatePercent =
      decimalSnapshotText(frozenTaxRevision?.defaultTaxRatePercent) ??
      (currentTaxFactsStillMatch
        ? decimalSnapshotText(contractVersion?.defaultTaxRatePercent)
        : null) ??
      (lineTaxRates.length === 1 ? lineTaxRates[0] : null);

    const governanceClients = tx as unknown as {
      settlementDraft?: { findFirst(args: unknown): Promise<{ id: string } | null> };
      settlementSignedDocument?: { findFirst(args: unknown): Promise<{ sourceRevision: number } | null> };
      contractBillRow?: { findMany(args: unknown): Promise<Array<{ id: string; specification: string | null }>> };
    };
    const submittedDraft = settlement.governanceVersion === 1 && governanceClients.settlementDraft
      ? await governanceClients.settlementDraft.findFirst({
          where: { submittedSettlementId: settlement.id }, select: { id: true }
        })
      : null;
    const governedOriginal = submittedDraft && governanceClients.settlementSignedDocument
      ? await governanceClients.settlementSignedDocument.findFirst({
          where: {
            settlementDraftId: submittedDraft.id,
            purpose: "counterparty_signed_original",
            status: "active"
          },
          select: { sourceRevision: true }
        })
      : null;
    if (settlement.governanceVersion === 1 && governanceClients.settlementSignedDocument && !governedOriginal) {
      throw new BadRequestException("受治理结算缺少当前乙方签章原件，不能生成冻结文档");
    }
    const billRowIds = settlementLines
      .map((line) => line.contractBillRowId)
      .filter((id): id is string => Boolean(id));
    const billRows = billRowIds.length && governanceClients.contractBillRow
      ? await governanceClients.contractBillRow.findMany({
          where: { id: { in: billRowIds } }, select: { id: true, specification: true }
        })
      : [];
    const specificationById = new Map(billRows.map((row) => [row.id, row.specification]));

    return {
      settlementId: settlement.id,
      settlementCode: settlement.code,
      periodLabel: settlement.periodLabel,
      status: settlement.status,
      projectName: project.name,
      contractCode: contract.code ?? contract.id,
      contractName: contract.name,
      counterparty: contract.counterparty,
      companyEntityName:
        contractVersion?.signingSubjectType === "affiliate"
          ? contractVersion.affiliateNameSnapshot?.trim() || "原施工企业签约主体未提供"
          : contractVersion?.companyEntityNameSnapshot?.trim() ||
            contract.companyEntityName?.trim() ||
            "我方主体",
      amountCents: settlement.amountCents,
      invoiceType: settlementInvoiceTypeLabel(invoiceType),
      taxMode: settlementTaxModeLabel(taxMode),
      defaultTaxRatePercent,
      taxFactRevision: settlement.taxFactRevisionSnapshot,
      finalCumulativeAmountCents: settlement.finalCumulativeAmountCents,
      payableAmountCents: settlement.payableAmountCents,
      previousEffectiveSettlementCents: previousSettlements.reduce<bigint>(
        (total, row) => total + row.amountCents,
        0n
      ),
      isFinal: settlement.isFinal,
      generatedAt: new Date(),
      documentRevision: governedOriginal?.sourceRevision ?? null,
      contractTypeKey: contract.contractTypeKey as SettlementDocumentInput["contractTypeKey"],
      fieldReviewerRoleKey: settlement.fieldReviewerRoleKey as SettlementDocumentInput["fieldReviewerRoleKey"],
      lines: settlementLines.map((line) => {
        const nonContractSource = line.sourceType !== "contract_bill_row";
        const visaChange = line.sourceType === "visa_change";
        const unitPrices = nonContractSource
          ? { inclusive: null, exclusive: null }
          : settlementDocumentUnitPrices(
              decimalSnapshotText(line.unitPriceSnapshot),
              decimalSnapshotText(line.taxRatePercentSnapshot),
              line.pricingModeSnapshot
            );
        return {
          sourceType: visaChange
            ? "visa_change"
            : nonContractSource
              ? "manual_adjustment"
              : "contract_bill_row",
          name: line.name,
          specification: line.contractBillRowId
            ? specificationById.get(line.contractBillRowId) ?? null
            : null,
          unit: line.unit,
          quantity: decimalSnapshotText(line.quantity),
          taxInclusiveUnitPrice: unitPrices.inclusive,
          taxExclusiveUnitPrice: unitPrices.exclusive,
          taxRatePercent: nonContractSource
            ? null
            : decimalSnapshotText(line.taxRatePercentSnapshot),
          taxInclusiveAmountCents: line.amountCents,
          taxExclusiveAmountCents: nonContractSource
            ? null
            : line.taxExclusiveAmountCents,
          taxAmountCents: nonContractSource ? null : line.taxAmountCents,
          remark: line.remark
        };
      }),
      approvalRows: await this.buildSettlementApprovalRows(
        tx,
        settlement.projectId,
        Array.isArray(approvalInstance?.frozenNodes)
          ? (approvalInstance.frozenNodes as unknown as SettlementApprovalNode[])
          : [],
        draftHistory || approvalInstance?.status === "approved" ? actionLogs : [],
        !draftHistory
      )
    };
  }

  private async buildSettlementApprovalRows(
    _tx: Prisma.TransactionClient,
    _projectId: string,
    frozenNodes: SettlementApprovalNode[],
    actionLogs: SettlementApprovalActionLogSnapshot[],
    requireFormal = true
  ): Promise<SettlementDocumentInput["approvalRows"]> {
    if (!actionLogs.length) return [];
    const signatureLogs = requireFormal ? finalApprovalEvidence("approved", frozenNodes, actionLogs) : actionLogs.filter(log => log.action === "approve");

    const signatureByLog = new Map<SettlementApprovalActionLogSnapshot, Buffer>();
    for (const log of signatureLogs) {
      if (!log.signatureFileIdSnapshot) continue;
      if (!this.files) {
        throw new BadRequestException("审批签名文件服务不可用，请稍后重试");
      }
      const { buffer } = await this.files.getFileBuffer(log.signatureFileIdSnapshot);
      signatureByLog.set(
        log,
        verifyApprovalSignatureSnapshot(buffer, log.signatureSha256Snapshot)
      );
    }

    const approvedRoleKeysByNode = frozenNodes.map(() => new Set<RoleKey>());
    let nodeIndex = 0;

    return signatureLogs.map((log) => {
      const metadata = this.approvalLogMetadataSnapshot(log.metadata);
      const node = frozenNodes[nodeIndex] ?? frozenNodes.at(-1);
      const roleKey = log.approvedRoleKey as RoleKey | null | undefined;
      const roleName = roleKey
        ? roleLabel(roleKey)
        : "未记录";

      if (log.action === "approve" && node) {
        const completedRoleKey = metadata.roleKey ?? roleKey;
        if (completedRoleKey) {
          approvedRoleKeysByNode[nodeIndex].add(completedRoleKey);
        }
        const nodeCompleted =
          node.mode === "any" ||
          node.roleKeys.every((requiredRole) =>
            approvedRoleKeysByNode[nodeIndex].has(requiredRole)
          );
        if (nodeCompleted) {
          nodeIndex += 1;
        }
      } else if (log.action === "reject_previous" || log.action === "return_to_previous") {
        nodeIndex = Math.max(nodeIndex - 1, 0);
        approvedRoleKeysByNode[nodeIndex]?.clear();
      }

      return {
        nodeName: metadata.nodeName ?? node?.name ?? "审批节点",
        roleName,
        roleKey: metadata.roleKey ?? roleKey ?? null,
        approverName: metadata.approverName?.trim() || "—",
        comment: log.comment ?? "",
        approvedAt: log.createdAt,
        signatureImage: signatureByLog.get(log) ?? null
      };
    });
  }

  private approvalLogMetadataSnapshot(
    raw: unknown
  ): SettlementApprovalLogMetadataSnapshot {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }

    const value = raw as Record<string, unknown>;
    return {
      nodeName: typeof value.nodeName === "string" ? value.nodeName : undefined,
      roleKey: typeof value.roleKey === "string" ? (value.roleKey as RoleKey) : undefined,
      roleName: typeof value.roleName === "string" ? value.roleName : undefined,
      approverName: typeof value.approverName === "string" ? value.approverName : undefined
    };
  }

  private async loadActorRoleKeys(
    tx: {
      userPosition: {
        findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>>;
      };
      projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
      position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
    },
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...projectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await tx.position.findMany({ where: { id: { in: positionIds } } })
      : [];
    const keys = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    return resolveEffectiveRoleKeys(
      globalPositions.flatMap((position) => keys.get(position.positionId) ?? []),
      [
        ...projectPositions.flatMap((position) => keys.get(position.positionId) ?? []),
        ...projectMembers.map((member) => member.positionKey as RoleKey)
      ]
    );
  }
}

function decimalSnapshotText(
  value: Prisma.Decimal | string | number | null | undefined
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(typeof value === "object" ? value.toString() : value)
    .replace(/(\.\d*?)0+$/u, "$1")
    .replace(/\.$/u, "");
}

function settlementDocumentUnitPrices(
  unitPrice: string | null,
  taxRatePercent: string | null,
  pricingMode: string | null
): { inclusive: string | null; exclusive: string | null } {
  if (unitPrice === null) {
    return { inclusive: null, exclusive: null };
  }
  if (pricingMode === "tax_exclusive") {
    if (taxRatePercent === null) {
      return { inclusive: null, exclusive: unitPrice };
    }
    return {
      inclusive: new Prisma.Decimal(unitPrice)
        .mul(new Prisma.Decimal(taxRatePercent).div(100).add(1))
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(2),
      exclusive: unitPrice
    };
  }
  if (pricingMode !== "tax_inclusive") {
    return { inclusive: null, exclusive: null };
  }
  if (taxRatePercent === null) {
    return { inclusive: unitPrice, exclusive: null };
  }
  return {
    inclusive: unitPrice,
    exclusive: deriveTaxExclusiveUnitPrice({
      taxInclusiveUnitPrice: unitPrice,
      taxRatePercent
    })
  };
}

function settlementInvoiceTypeLabel(value: string | null): string {
  if (value === "none") return "无票";
  return value === "vat_general" || value === "vat_special"
    ? contractInvoiceTypeLabel(value as ContractInvoiceType)
    : "—";
}

function assertSettlementDocumentTaxFacts(invoiceType: string | null, taxMode: string | null) {
  if (
    invoiceType !== null &&
    invoiceType !== "vat_general" &&
    invoiceType !== "vat_special" &&
    invoiceType !== "none"
  ) {
    throw new BadRequestException("结算单发票或税率信息不完整，暂无法生成文件");
  }
  if (taxMode !== null && taxMode !== "single_rate" && taxMode !== "multiple_rate") {
    throw new BadRequestException("结算单发票或税率信息不完整，暂无法生成文件");
  }
}

function settlementTaxModeLabel(value: string | null): string {
  return value === "single_rate" || value === "multiple_rate"
    ? contractTaxModeLabel(value as ContractTaxMode)
    : "—";
}

export function calculateSettlementLineTotalBigInt(
  amountCents: readonly (bigint)[]
): bigint {
  return sumDbMoneyToBigInt(amountCents, "结算明细金额");
}

export function calculateSettlementPayableAmountBigInt(
  amountCents: bigint,
  ratioBps: number | null
): bigint {
  const amount = dbMoneyToBigInt(amountCents, "结算金额");
  if (ratioBps === null) {
    return amount;
  }
  return (amount * BigInt(ratioBps)) / 10_000n;
}

export function calculateFinalSettlementCurrentAmountBigInt(
  finalCumulativeAmountCents: bigint,
  previousEffectiveAmountCents: readonly (bigint)[]
): bigint {
  return (
    dbMoneyToBigInt(finalCumulativeAmountCents, "最终审定累计结算总额") -
    calculateSettlementLineTotalBigInt(previousEffectiveAmountCents)
  );
}
