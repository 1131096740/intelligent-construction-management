import { formatMoneyCentsAsYuan as approvalMoneyYuan } from "../money/decimal-money";
import {
  invalidateIndependentApproval,
  recordIndependentApproval
} from "../approval/independent-approval-evidence";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { FileService } from "../file/file.service";
import { SpotProcurementPilotService } from "../spot-procurement/spot-procurement-pilot.service";
import { SpotProcurementClosureService } from "../spot-procurement/spot-procurement-closure.service";
import {
  SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE
} from "../spot-procurement/spot-procurement-operating-source.adapter";
import type {
  CreateInvoiceExceptionConfirmationDto
} from "./dto/create-invoice-exception-confirmation.dto";
import type { CreateNoInvoiceConfirmationDto } from "./dto/create-no-invoice-confirmation.dto";
import type { CreateProcurementInvoiceDto } from "./dto/create-procurement-invoice.dto";
import type { ReverseInvoiceAllocationDto } from "./dto/reverse-invoice-allocation.dto";
import type { ReverseInvoiceClearingAllocationDto } from "./dto/reverse-invoice-clearing-allocation.dto";
import type { CreateInvoiceClearingAllocationDto } from "./dto/create-invoice-clearing-allocation.dto";
import type { CreateGlobalInvoiceDto } from "./dto/create-global-invoice.dto";
import type { VoidGlobalInvoiceDto } from "./dto/void-global-invoice.dto";
import type { CreateRedGlobalInvoiceDto } from "./dto/create-red-global-invoice.dto";
import type { CreateReissueGlobalInvoiceDto } from "./dto/create-reissue-global-invoice.dto";
import type {
  ReviewInvoiceExceptionConfirmationDto
} from "./dto/review-invoice-exception-confirmation.dto";
import type { ReviewNoInvoiceConfirmationDto } from "./dto/review-no-invoice-confirmation.dto";
import type { ResolveInvoiceEvidenceRepairDto } from "./dto/resolve-invoice-evidence-repair.dto";
import {
  requireConfirmationSubmitter,
  requireFinanceDirector,
  requireInvoiceManager
} from "./invoice-ledger-access";
import {
  createClearingAllocation,
  resolveEvidenceRepairImpact,
  reverseClearingAllocation
} from "./invoice-ledger-clearing";
import {
  CURRENT_CONFIRMATION_STATUSES,
  optionalId,
  requiredId,
  runSerializable,
  runWrite
} from "./invoice-ledger-common";
import {
  assertCurrentCoordinates,
  assertLegacyInvoiceLedgerMutationAllowed,
  assertPaymentTarget,
  lockCurrentContext,
  requireAnySettlement,
  requireProcurementLine
} from "./invoice-ledger-context";
import {
  createGlobalInvoice,
  createRedGlobalInvoice,
  createReissueGlobalInvoice,
  globalInvoiceCapabilities,
  listGlobalInvoiceEvidenceRepairImpacts,
  listGlobalInvoices,
  voidGlobalInvoice
} from "./invoice-ledger-global";
import {
  MAX_TEXT_LENGTH,
  assertSameInvoiceFacts,
  confirmationReadModel,
  createInvoiceRecord,
  invoiceMismatchReason,
  invoiceReadModel,
  lockInvoiceByIdentity,
  optionalText,
  prepareConfirmationInput,
  prepareInvoiceHeader,
  prepareInvoiceLines,
  requiredText,
  type InvoiceRecordWithLines
} from "./invoice-ledger-records";
import {
  coverageForPaymentIds,
  coverageForProcurementIds,
  detailForPayment,
  detailForProcurement
} from "./invoice-ledger-read";
import {
  assertConfirmationCoversRemaining,
  assertReserveCapacity,
  recomputeInvoiceCounters
} from "./invoice-ledger-reserve";

type ConfirmationReviewInput = {
  operation: "confirm" | "return" | "reverse";
  comment?: string;
  confirmReversal?: boolean;
};

@Injectable()
export class InvoiceLedgerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly files: FileService,
    private readonly pilot: SpotProcurementPilotService,
    private readonly closure: SpotProcurementClosureService,
    private readonly companyRoles: CompanyRoleResolverService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional()
    private readonly rejectionNotifications?: IndependentRejectionNotificationService
  ) {}

  private get dependencies() {
    return {
      audit: this.audit,
      companyRoles: this.companyRoles,
      files: this.files,
      prisma: this.prisma
    };
  }

  async globalInvoiceCapabilities(actorUserId: string) {
    return globalInvoiceCapabilities({ prisma: this.prisma }, actorUserId);
  }

  async listGlobalInvoices(actorUserId: string) {
    return listGlobalInvoices(
      { globalInvoiceCapabilities: (id) => this.globalInvoiceCapabilities(id), prisma: this.prisma },
      actorUserId
    );
  }

  async listGlobalInvoiceEvidenceRepairImpacts(actorUserId: string) {
    return listGlobalInvoiceEvidenceRepairImpacts(
      { globalInvoiceCapabilities: (id) => this.globalInvoiceCapabilities(id), prisma: this.prisma },
      actorUserId
    );
  }

  async createProcurementInvoice(
    procurementId: string,
    actorUserId: string,
    input: CreateProcurementInvoiceDto
  ) {
    const header = prepareInvoiceHeader(input);
    await this.files.assertCanDownloadFileById(header.fileId, actorUserId);

    return runWrite(() =>
      runSerializable({ prisma: this.prisma }, async (tx) => {
        const context = await lockCurrentContext(tx, procurementId);
        this.pilot.assertEnabled(context.procurement.projectId);
        assertLegacyInvoiceLedgerMutationAllowed(context);
        await requireInvoiceManager(
          tx,
          actorUserId,
          context
        );
        requireAnySettlement(context);

        const preparedLines = await prepareInvoiceLines(
          tx,
          input.lines,
          header.totalAmountCents
        );
        let invoice = await lockInvoiceByIdentity(
          tx,
          header.identityKey
        );
        let created = false;
        if (invoice) {
          assertSameInvoiceFacts(
            invoice,
            header,
            preparedLines,
            context
          );
        } else {
          const file = await this.files.assertFileHasNoBusinessBinding(
            tx,
            header.fileId
          );
          if (file.uploadedByUserId !== actorUserId) {
            throw new ForbiddenException(
              "只能将本人上传且尚未绑定的文件登记为发票"
            );
          }
          invoice = await createInvoiceRecord(
            tx,
            context,
            actorUserId,
            header,
            preparedLines
          );
          created = true;
          await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: context.procurement.projectId,
              sourceType: SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE,
              sourceBusinessId: invoice.id
            },
            actorUserId
          );
          await this.audit.record(tx, {
            actorUserId,
            action: "spot_procurement.invoice.create",
            businessType: "invoice_record",
            businessId: invoice.id,
            metadata: {
              projectId: context.procurement.projectId,
              procurementId,
              invoiceType: header.invoiceType,
              totalAmountCents: header.totalAmountCents.toString(),
              lineCount: preparedLines.length
            }
          });
        }

        const lineByNumber = new Map(
          invoice.lines.map((line) => [line.lineNo, line])
        );
        const procurementLineById = new Map(
          context.procurementLines.map((line) => [line.id, line])
        );
        const receiptLineByProcurementLineId = new Map(
          context.receiptLines.map((line) => [
            line.procurementLineId,
            line
          ])
        );
        const allocations: Array<{
          id: string;
          invoiceLineId: string;
          procurementLineId: string;
          paymentId: string | null;
          amountCents: bigint;
          existing: boolean;
        }> = [];
        const exceptionCandidates: Array<{
          invoiceLineId: string;
          procurementLineId: string;
          paymentId: string | null;
          amountCents: string;
          reason: string;
        }> = [];

        for (const preparedLine of preparedLines) {
          const invoiceLine = lineByNumber.get(preparedLine.lineNo);
          if (!invoiceLine) {
            throw new ConflictException(
              "发票明细已变化，请刷新后重试"
            );
          }
          for (const requested of preparedLine.allocations) {
            const procurementLine = procurementLineById.get(
              requested.procurementLineId
            );
            const receiptLine = receiptLineByProcurementLineId.get(
              requested.procurementLineId
            );
            if (!procurementLine || !receiptLine) {
              throw new BadRequestException(
                "发票分摊只能选择当前有效收货明细"
              );
            }
            assertPaymentTarget(context, requested.paymentId);
            if (procurementLine.invoiceMode !== "invoice") {
              throw new ConflictException(
                "原冻结无票材料不能按普通发票覆盖，请走无票确认"
              );
            }

            const mismatchReason = invoiceMismatchReason(
              header.invoiceType,
              preparedLine.vatRateValueSnapshot,
              procurementLine
            );
            if (mismatchReason) {
              exceptionCandidates.push({
                invoiceLineId: invoiceLine.id,
                procurementLineId: procurementLine.id,
                paymentId: requested.paymentId,
                amountCents: requested.amountCents.toString(),
                reason: mismatchReason
              });
              await this.audit.record(tx, {
                actorUserId,
                action: "spot_procurement.invoice.mismatch_detected",
                businessType: "invoice_record",
                businessId: invoice.id,
                metadata: {
                  projectId: context.procurement.projectId,
                  procurementId,
                  invoiceLineId: invoiceLine.id,
                  procurementLineId: procurementLine.id,
                  paymentId: requested.paymentId,
                  amountCents: requested.amountCents.toString(),
                  reason: mismatchReason
                }
              });
              continue;
            }

            const existingAllocation =
              await tx.invoiceAllocation.findFirst({
                where: {
                  invoiceLineId: invoiceLine.id,
                  procurementLineId: procurementLine.id,
                  paymentId: requested.paymentId,
                  invalidatedAt: null
                }
              });
            if (existingAllocation) {
              if (
                existingAllocation.procurementId !== procurementId ||
                existingAllocation.procurementVersionId !==
                  context.version.id ||
                existingAllocation.receiptId !== context.receipt.id ||
                existingAllocation.receiptRevisionNo !==
                  context.receipt.currentRevisionNo ||
                existingAllocation.amountCents !== requested.amountCents
              ) {
                throw new ConflictException(
                  "该发票明细已按不同事实分摊"
                );
              }
              allocations.push({
                id: existingAllocation.id,
                invoiceLineId: invoiceLine.id,
                procurementLineId: procurementLine.id,
                paymentId: requested.paymentId,
                amountCents: requested.amountCents,
                existing: true
              });
              continue;
            }

            await assertReserveCapacity(tx, context, {
              procurementLineId: procurementLine.id,
              invoiceLineId: invoiceLine.id,
              paymentId: requested.paymentId,
              amountCents: requested.amountCents,
              invoiceLineLimitCents:
                invoiceLine.taxInclusiveAmountCents
            });
            const allocation = await tx.invoiceAllocation.create({
              data: {
                projectId: context.procurement.projectId,
                invoiceLineId: invoiceLine.id,
                receiptId: context.receipt.id,
                receiptRevisionNo:
                  context.receipt.currentRevisionNo,
                procurementId,
                procurementVersionId: context.version.id,
                procurementLineId: procurementLine.id,
                paymentId: requested.paymentId,
                amountCents: requested.amountCents,
                createdByUserId: actorUserId
              }
            });
            allocations.push({
              id: allocation.id,
              invoiceLineId: invoiceLine.id,
              procurementLineId: procurementLine.id,
              paymentId: requested.paymentId,
              amountCents: requested.amountCents,
              existing: false
            });
            await this.audit.record(tx, {
              actorUserId,
              action: "spot_procurement.invoice.allocate",
              businessType: "invoice_allocation",
              businessId: allocation.id,
              metadata: {
                projectId: context.procurement.projectId,
                procurementId,
                invoiceRecordId: invoice.id,
                invoiceLineId: invoiceLine.id,
                procurementLineId: procurementLine.id,
                paymentId: requested.paymentId,
                amountCents: requested.amountCents.toString()
              }
            });
          }
        }

        await recomputeInvoiceCounters(tx, invoice.id);
        const refreshedRecord = await tx.invoiceRecord.findUnique({
          where: { id: invoice.id }
        });
        if (!refreshedRecord) {
          throw new ConflictException(
            "发票记录已变化，请刷新后重试"
          );
        }
        const refreshed: InvoiceRecordWithLines = {
          ...refreshedRecord,
          lines: await tx.invoiceLine.findMany({
            where: { invoiceRecordId: refreshedRecord.id },
            orderBy: [{ lineNo: "asc" }, { id: "asc" }]
          })
        };
        await this.closure.recalculateAndClose(
          tx,
          procurementId,
          "invoice.allocate",
          actorUserId
        );
        return {
          invoice: invoiceReadModel(refreshed),
          allocations: allocations.map((allocation) => ({
            ...allocation,
            amountCents: allocation.amountCents.toString()
          })),
          exceptionCandidates,
          created
        };
      })
    );
  }

  async createGlobalInvoice(actorUserId: string, input: CreateGlobalInvoiceDto) {
    return createGlobalInvoice(this.dependencies, actorUserId, input);
  }

  async voidGlobalInvoice(invoiceRecordId: string, actorUserId: string, input: VoidGlobalInvoiceDto) {
    return voidGlobalInvoice({ audit: this.audit, prisma: this.prisma }, invoiceRecordId, actorUserId, input);
  }

  async resolveEvidenceRepairImpact(
    impactId: string,
    actorUserId: string,
    input: ResolveInvoiceEvidenceRepairDto
  ) {
    return resolveEvidenceRepairImpact(this.dependencies, impactId, actorUserId, input);
  }

  async createRedGlobalInvoice(actorUserId: string, input: CreateRedGlobalInvoiceDto) {
    return createRedGlobalInvoice(this.dependencies, actorUserId, input);
  }

  async createReissueGlobalInvoice(actorUserId: string, input: CreateReissueGlobalInvoiceDto) {
    return createReissueGlobalInvoice(this.dependencies, actorUserId, input);
  }

  async createClearingAllocation(
    actorUserId: string,
    input: CreateInvoiceClearingAllocationDto
  ) {
    return createClearingAllocation(this.dependencies, actorUserId, input);
  }

  async reverseClearingAllocation(
    allocationId: string,
    actorUserId: string,
    input: ReverseInvoiceClearingAllocationDto
  ) {
    return reverseClearingAllocation(this.dependencies, allocationId, actorUserId, input);
  }

  async reverseAllocation(
    allocationId: string,
    actorUserId: string,
    input: ReverseInvoiceAllocationDto
  ) {
    const normalizedAllocationId = requiredId(
      allocationId,
      "请选择需要冲销的发票分摊"
    );
    const reason = requiredText(
      input.reason,
      "发票分摊冲销原因",
      MAX_TEXT_LENGTH
    );
    if (input.confirmReversal !== true) {
      throw new BadRequestException("请明确确认冲销本次发票分摊");
    }
    const pointer = await this.prisma.invoiceAllocation.findUnique({
      where: { id: normalizedAllocationId },
      select: { procurementId: true }
    });
    if (!pointer) {
      throw new NotFoundException("发票分摊不存在");
    }

    return runWrite(() =>
      runSerializable({ prisma: this.prisma }, async (tx) => {
        const context = await lockCurrentContext(
          tx,
          pointer.procurementId
        );
        this.pilot.assertEnabled(context.procurement.projectId);
        assertLegacyInvoiceLedgerMutationAllowed(context);
        await requireFinanceDirector(
          tx,
          actorUserId,
          context.procurement.projectId
        );
        const allocations = await tx.$queryRaw<
          Array<{
            id: string;
            projectId: string;
            invoiceLineId: string;
            receiptId: string;
            receiptRevisionNo: number;
            procurementId: string;
            procurementVersionId: string;
            procurementLineId: string;
            paymentId: string | null;
            amountCents: bigint;
            invalidatedAt: Date | null;
            invalidatedByUserId: string | null;
            invalidationReason: string | null;
          }>
        >(Prisma.sql`
          SELECT *
          FROM "InvoiceAllocation"
          WHERE "id" = ${normalizedAllocationId}
          FOR UPDATE
        `);
        const allocation = allocations[0];
        if (!allocation) {
          throw new NotFoundException("发票分摊不存在");
        }
        assertCurrentCoordinates(context, allocation);
        if (allocation.invalidatedAt) {
          if (
            allocation.invalidatedByUserId === actorUserId &&
            allocation.invalidationReason === reason
          ) {
            return {
              allocationId: allocation.id,
              status: "reversed",
              reversedAt: allocation.invalidatedAt.toISOString(),
              reversedByUserId: actorUserId,
              reason
            };
          }
          throw new ConflictException("该发票分摊已经冲销");
        }
        const now = new Date();
        const updated = await tx.invoiceAllocation.updateMany({
          where: {
            id: allocation.id,
            invalidatedAt: null
          },
          data: {
            invalidatedAt: now,
            invalidatedByUserId: actorUserId,
            invalidationReason: reason
          }
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            "发票分摊状态已变化，请刷新后重试"
          );
        }
        const invoiceLine = await tx.invoiceLine.findUnique({
          where: { id: allocation.invoiceLineId },
          select: { invoiceRecordId: true }
        });
        if (!invoiceLine) {
          throw new ConflictException(
            "发票明细不存在，请联系管理员核对"
          );
        }
        await recomputeInvoiceCounters(
          tx,
          invoiceLine.invoiceRecordId
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.invoice.allocation.reverse",
          businessType: "invoice_allocation",
          businessId: allocation.id,
          metadata: {
            projectId: context.procurement.projectId,
            procurementId: context.procurement.id,
            invoiceLineId: allocation.invoiceLineId,
            procurementLineId: allocation.procurementLineId,
            paymentId: allocation.paymentId,
            amountCents: allocation.amountCents.toString(),
            reason,
            explicitConfirmation: true
          }
        });
        await this.closure.recalculateAndClose(
          tx,
          context.procurement.id,
          "invoice.allocation.reverse",
          actorUserId
        );
        return {
          allocationId: allocation.id,
          status: "reversed",
          reversedAt: now.toISOString(),
          reversedByUserId: actorUserId,
          reason
        };
      })
    );
  }

  async createNoInvoiceConfirmation(
    procurementId: string,
    actorUserId: string,
    input: CreateNoInvoiceConfirmationDto
  ) {
    const prepared = prepareConfirmationInput(input);
    await this.files.assertCanDownloadFileById(
      prepared.proofFileId,
      actorUserId
    );

    return runWrite(() =>
      runSerializable({ prisma: this.prisma }, async (tx) => {
        const context = await lockCurrentContext(tx, procurementId);
        this.pilot.assertEnabled(context.procurement.projectId);
        assertLegacyInvoiceLedgerMutationAllowed(context);
        await requireConfirmationSubmitter(
          tx,
          context,
          actorUserId
        );
        requireAnySettlement(context);
        const procurementLine = requireProcurementLine(
          context,
          prepared.procurementLineId
        );
        if (procurementLine.invoiceMode !== "no_invoice") {
          throw new ConflictException(
            "原冻结有票材料不能直接申请无票；未实付请新建版本，已实付请走票据异常"
          );
        }
        assertPaymentTarget(context, prepared.paymentId);
        const currentConfirmation =
          await tx.noInvoiceConfirmation.findFirst({
            where: {
              procurementLineId: procurementLine.id,
              status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
            }
          });
        if (currentConfirmation) {
          if (
            currentConfirmation.procurementId === procurementId &&
            currentConfirmation.procurementVersionId ===
              context.version.id &&
            currentConfirmation.receiptId === context.receipt.id &&
            currentConfirmation.receiptRevisionNo ===
              context.receipt.currentRevisionNo &&
            currentConfirmation.paymentId === prepared.paymentId &&
            currentConfirmation.amountCents ===
              prepared.amountCents &&
            currentConfirmation.reason === prepared.reason &&
            currentConfirmation.proofFileId ===
              prepared.proofFileId &&
            currentConfirmation.submittedByUserId === actorUserId
          ) {
            return confirmationReadModel(currentConfirmation);
          }
          throw new ConflictException(
            "该采购明细已有待复核或已确认的无票事实"
          );
        }
        const file = await this.files.assertFileHasNoBusinessBinding(
          tx,
          prepared.proofFileId
        );
        if (file.uploadedByUserId !== actorUserId) {
          throw new ForbiddenException(
            "只能使用本人上传且尚未绑定的无票证明"
          );
        }
        await assertConfirmationCoversRemaining(
          tx,
          context,
          procurementLine.id,
          prepared.amountCents,
          "无票确认"
        );
        await assertReserveCapacity(tx, context, {
          procurementLineId: procurementLine.id,
          paymentId: prepared.paymentId,
          amountCents: prepared.amountCents
        });
        const confirmation = await tx.noInvoiceConfirmation.create({
          data: {
            projectId: context.procurement.projectId,
            receiptId: context.receipt.id,
            receiptRevisionNo: context.receipt.currentRevisionNo,
            procurementId,
            procurementVersionId: context.version.id,
            procurementLineId: procurementLine.id,
            paymentId: prepared.paymentId,
            amountCents: prepared.amountCents,
            reason: prepared.reason,
            proofFileId: prepared.proofFileId,
            submittedByUserId: actorUserId
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.no_invoice.submit",
          businessType: "no_invoice_confirmation",
          businessId: confirmation.id,
          metadata: {
            projectId: context.procurement.projectId,
            procurementId,
            procurementLineId: procurementLine.id,
            paymentId: prepared.paymentId,
            amountCents: prepared.amountCents.toString()
          }
        });
        return confirmationReadModel(confirmation);
      })
    );
  }

  async reviewNoInvoiceConfirmation(
    procurementId: string,
    confirmationId: string,
    actorUserId: string,
    input: ReviewNoInvoiceConfirmationDto
  ) {
    return this.reviewConfirmation(
      "no_invoice",
      procurementId,
      confirmationId,
      actorUserId,
      input
    );
  }

  async createInvoiceException(
    procurementId: string,
    actorUserId: string,
    input: CreateInvoiceExceptionConfirmationDto
  ) {
    const prepared = prepareConfirmationInput(input);
    const invoiceLineId = optionalId(input.invoiceLineId);
    await this.files.assertCanDownloadFileById(
      prepared.proofFileId,
      actorUserId
    );

    return runWrite(() =>
      runSerializable({ prisma: this.prisma }, async (tx) => {
        const context = await lockCurrentContext(tx, procurementId);
        this.pilot.assertEnabled(context.procurement.projectId);
        assertLegacyInvoiceLedgerMutationAllowed(context);
        await requireConfirmationSubmitter(
          tx,
          context,
          actorUserId
        );
        requireAnySettlement(context);
        const procurementLine = requireProcurementLine(
          context,
          prepared.procurementLineId
        );
        if (
          procurementLine.invoiceMode !== "invoice" ||
          !procurementLine.invoiceType ||
          !procurementLine.vatRateOptionId ||
          !procurementLine.vatRateValueSnapshot ||
          !procurementLine.vatRateLabelSnapshot
        ) {
          throw new ConflictException(
            "只有原冻结有票材料才能发起票据异常"
          );
        }
        assertPaymentTarget(context, prepared.paymentId);
        const currentConfirmation =
          await tx.invoiceExceptionConfirmation.findFirst({
            where: {
              procurementLineId: procurementLine.id,
              status: { in: [...CURRENT_CONFIRMATION_STATUSES] }
            }
          });
        if (currentConfirmation) {
          if (
            currentConfirmation.procurementId === procurementId &&
            currentConfirmation.procurementVersionId ===
              context.version.id &&
            currentConfirmation.receiptId === context.receipt.id &&
            currentConfirmation.receiptRevisionNo ===
              context.receipt.currentRevisionNo &&
            currentConfirmation.paymentId === prepared.paymentId &&
            currentConfirmation.invoiceLineId === invoiceLineId &&
            currentConfirmation.amountCents ===
              prepared.amountCents &&
            currentConfirmation.reason === prepared.reason &&
            currentConfirmation.proofFileId ===
              prepared.proofFileId &&
            currentConfirmation.submittedByUserId === actorUserId
          ) {
            return confirmationReadModel(currentConfirmation);
          }
          throw new ConflictException(
            "该采购明细已有待复核或已确认的票据异常"
          );
        }
        let invoiceLine:
          | {
              id: string;
              taxInclusiveAmountCents: bigint;
              vatRateValueSnapshot: Prisma.Decimal;
              record: {
                invoiceType: string;
                status: string;
                sourceProcurementId: string | null;
              };
            }
          | null = null;
        if (invoiceLineId) {
          const storedInvoiceLine = await tx.invoiceLine.findUnique({
            where: { id: invoiceLineId },
            select: {
              id: true,
              invoiceRecordId: true,
              taxInclusiveAmountCents: true,
              vatRateValueSnapshot: true
            }
          });
          const storedInvoiceRecord = storedInvoiceLine
            ? await tx.invoiceRecord.findUnique({
                where: { id: storedInvoiceLine.invoiceRecordId },
                select: {
                  invoiceType: true,
                  status: true,
                  sourceProcurementId: true
                }
              })
            : null;
          invoiceLine =
            storedInvoiceLine && storedInvoiceRecord
              ? {
                  id: storedInvoiceLine.id,
                  taxInclusiveAmountCents:
                    storedInvoiceLine.taxInclusiveAmountCents,
                  vatRateValueSnapshot:
                    storedInvoiceLine.vatRateValueSnapshot,
                  record: storedInvoiceRecord
                }
              : null;
          if (
            !invoiceLine ||
            invoiceLine.record.status !== "active" ||
            invoiceLine.record.sourceProcurementId !== procurementId
          ) {
            throw new BadRequestException(
              "票据异常关联的发票明细不存在或不属于当前采购"
            );
          }
          if (
            !invoiceMismatchReason(
              invoiceLine.record.invoiceType,
              invoiceLine.vatRateValueSnapshot,
              procurementLine
            )
          ) {
            throw new ConflictException(
              "该发票明细与冻结票据条件一致，应走正常发票分摊"
            );
          }
        }
        const file = await this.files.assertFileHasNoBusinessBinding(
          tx,
          prepared.proofFileId
        );
        if (file.uploadedByUserId !== actorUserId) {
          throw new ForbiddenException(
            "只能使用本人上传且尚未绑定的票据异常证明"
          );
        }
        await assertConfirmationCoversRemaining(
          tx,
          context,
          procurementLine.id,
          prepared.amountCents,
          "票据异常"
        );
        await assertReserveCapacity(tx, context, {
          procurementLineId: procurementLine.id,
          invoiceLineId: invoiceLine?.id,
          paymentId: prepared.paymentId,
          amountCents: prepared.amountCents,
          invoiceLineLimitCents:
            invoiceLine?.taxInclusiveAmountCents
        });
        const confirmation =
          await tx.invoiceExceptionConfirmation.create({
            data: {
              projectId: context.procurement.projectId,
              receiptId: context.receipt.id,
              receiptRevisionNo:
                context.receipt.currentRevisionNo,
              procurementId,
              procurementVersionId: context.version.id,
              procurementLineId: procurementLine.id,
              paymentId: prepared.paymentId,
              invoiceLineId: invoiceLine?.id ?? null,
              expectedInvoiceType: procurementLine.invoiceType,
              expectedVatRateOptionId:
                procurementLine.vatRateOptionId,
              expectedVatRateValueSnapshot:
                procurementLine.vatRateValueSnapshot,
              expectedVatRateLabelSnapshot:
                procurementLine.vatRateLabelSnapshot,
              expectedUnitPriceSnapshot:
                procurementLine.unitPrice,
              amountCents: prepared.amountCents,
              reason: prepared.reason,
              proofFileId: prepared.proofFileId,
              submittedByUserId: actorUserId
            }
          });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.invoice_exception.submit",
          businessType: "invoice_exception_confirmation",
          businessId: confirmation.id,
          metadata: {
            projectId: context.procurement.projectId,
            procurementId,
            procurementLineId: procurementLine.id,
            paymentId: prepared.paymentId,
            invoiceLineId: invoiceLine?.id ?? null,
            amountCents: prepared.amountCents.toString()
          }
        });
        return confirmationReadModel(confirmation);
      })
    );
  }

  async reviewInvoiceException(
    procurementId: string,
    confirmationId: string,
    actorUserId: string,
    input: ReviewInvoiceExceptionConfirmationDto
  ) {
    return this.reviewConfirmation(
      "invoice_exception",
      procurementId,
      confirmationId,
      actorUserId,
      input
    );
  }

  async coverageForProcurementIds(
    procurementIds: readonly string[],
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return coverageForProcurementIds(procurementIds, client);
  }

  async coverageForPaymentIds(
    paymentIds: readonly string[],
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return coverageForPaymentIds(
      (ids, tx) => this.coverageForProcurementIds(ids, tx),
      paymentIds,
      client
    );
  }

  async detailForProcurement(
    procurementId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return detailForProcurement(procurementId, client);
  }

  async detailForPayment(
    paymentId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return detailForPayment(
      (id, tx) => this.detailForProcurement(id, tx),
      paymentId,
      client
    );
  }

  private async reviewConfirmation(
    kind: "no_invoice" | "invoice_exception",
    procurementId: string,
    confirmationIdInput: string,
    actorUserId: string,
    input: ConfirmationReviewInput
  ) {
    const confirmationId = requiredId(
      confirmationIdInput,
      "请选择需要复核的票据确认"
    );
    const operation = input.operation;
    if (!["confirm", "return", "reverse"].includes(operation)) {
      throw new BadRequestException("票据复核操作不正确");
    }
    const comment = optionalText(input.comment, MAX_TEXT_LENGTH);
    if (
      (operation === "return" || operation === "reverse") &&
      !comment
    ) {
      throw new BadRequestException(
        operation === "return"
          ? "退回票据确认必须填写原因"
          : "冲销票据确认必须填写原因"
      );
    }
    if (operation === "reverse" && input.confirmReversal !== true) {
      throw new BadRequestException("请明确确认冲销本次票据确认");
    }

    return runWrite(async () => {
      const result = await runSerializable({ prisma: this.prisma }, async (tx) => {
        const context = await lockCurrentContext(tx, procurementId);
        this.pilot.assertEnabled(context.procurement.projectId);
        assertLegacyInvoiceLedgerMutationAllowed(context);
        await requireFinanceDirector(
          tx,
          actorUserId,
          context.procurement.projectId
        );
        const rows =
          kind === "no_invoice"
            ? await tx.$queryRaw<
                Array<{
                  id: string;
                  projectId: string;
                  receiptId: string;
                  receiptRevisionNo: number;
                  procurementId: string;
                  procurementVersionId: string;
                  procurementLineId: string;
                  paymentId: string | null;
                  amountCents: bigint;
                  status: string;
                  submittedByUserId: string;
                  reviewedByUserId: string | null;
                  reviewedAt: Date | null;
                  reviewComment: string | null;
                  reversedAt: Date | null;
                  reversedByUserId: string | null;
                  reversalReason: string | null;
                }>
              >(Prisma.sql`
                SELECT *
                FROM "NoInvoiceConfirmation"
                WHERE "id" = ${confirmationId}
                FOR UPDATE
              `)
            : await tx.$queryRaw<
                Array<{
                  id: string;
                  projectId: string;
                  receiptId: string;
                  receiptRevisionNo: number;
                  procurementId: string;
                  procurementVersionId: string;
                  procurementLineId: string;
                  paymentId: string | null;
                  amountCents: bigint;
                  status: string;
                  submittedByUserId: string;
                  reviewedByUserId: string | null;
                  reviewedAt: Date | null;
                  reviewComment: string | null;
                  reversedAt: Date | null;
                  reversedByUserId: string | null;
                  reversalReason: string | null;
                }>
              >(Prisma.sql`
                SELECT *
                FROM "InvoiceExceptionConfirmation"
                WHERE "id" = ${confirmationId}
                FOR UPDATE
              `);
        const confirmation = rows[0];
        if (!confirmation || confirmation.procurementId !== procurementId) {
          throw new NotFoundException("票据确认不存在");
        }
        assertCurrentCoordinates(context, confirmation);
        if (
          (operation === "confirm" &&
            confirmation.status === "confirmed") ||
          (operation === "return" &&
            confirmation.status === "returned") ||
          (operation === "reverse" &&
            confirmation.status === "reversed")
        ) {
          const sameActor =
            operation === "reverse"
              ? confirmation.reversedByUserId === actorUserId
              : confirmation.reviewedByUserId === actorUserId;
          const sameComment =
            operation === "confirm"
              ? confirmation.reviewComment === comment
              : operation === "return"
                ? confirmation.reviewComment === comment
                : confirmation.reversalReason === comment;
          const effectiveAt =
            operation === "reverse"
              ? confirmation.reversedAt
              : confirmation.reviewedAt;
          if (sameActor && sameComment && effectiveAt) {
            return {
              confirmationId: confirmation.id,
              status: confirmation.status,
              operation,
              reviewedByUserId: actorUserId,
              reviewedAt: effectiveAt.toISOString(),
              comment
            };
          }
        }
        if (
          operation !== "reverse" &&
          confirmation.status !== "pending_review"
        ) {
          throw new ConflictException(
            "当前票据确认已完成复核，不能重复处理"
          );
        }
        if (
          operation === "reverse" &&
          confirmation.status !== "confirmed"
        ) {
          throw new ConflictException(
            "只有已确认票据事实可以冲销"
          );
        }

        const now = new Date();
        const data =
          operation === "confirm"
            ? {
                status: "confirmed",
                reviewedByUserId: actorUserId,
                reviewedAt: now,
                reviewComment: comment
              }
            : operation === "return"
              ? {
                  status: "returned",
                  reviewedByUserId: actorUserId,
                  reviewedAt: now,
                  reviewComment: comment
                }
              : {
                  status: "reversed",
                  reversedAt: now,
                  reversedByUserId: actorUserId,
                  reversalReason: comment
                };
        const updateWhere = {
          id: confirmation.id,
          status: confirmation.status
        };
        const updated =
          kind === "no_invoice"
            ? await tx.noInvoiceConfirmation.updateMany({
                where: updateWhere,
                data
              })
            : await tx.invoiceExceptionConfirmation.updateMany({
                where: updateWhere,
                data
              });
        if (updated.count !== 1) {
          throw new ConflictException(
            "票据确认状态已变化，请刷新后重试"
          );
        }
        if (operation === "reverse") {
          await invalidateIndependentApproval(tx, {
            businessType: kind === "no_invoice" ? "no_invoice_confirmation" : "invoice_exception_confirmation",
            businessId: confirmation.id, actorUserId, reason: comment, invalidatedAt: now
          });
        }
        if (operation === "confirm") {
          const source = kind === "no_invoice"
            ? await tx.noInvoiceConfirmation.findUniqueOrThrow({ where: { id: confirmation.id } })
            : await tx.invoiceExceptionConfirmation.findUniqueOrThrow({ where: { id: confirmation.id } });
          await recordIndependentApproval(tx, {
            businessType: kind === "no_invoice" ? "no_invoice_confirmation" : "invoice_exception_confirmation",
            businessId: confirmation.id, applicantUserId: source.submittedByUserId, actorUserId,
            roleKey: "finance_director", nodeName: "财务主管", comment, signedAt: now,
            form: { title: kind === "no_invoice" ? "无票确认审批单" : "发票例外审批单", code: context.procurement.code,
              projectId: context.procurement.projectId, companyName: "",
              summary: [{ label: "确认原因", value: source.reason }, { label: "确认金额（元）", value: approvalMoneyYuan(source.amountCents) }] }
          });
        }
        await this.audit.record(tx, {
          actorUserId,
          action: `spot_procurement.${
            kind === "no_invoice"
              ? "no_invoice"
              : "invoice_exception"
          }.${operation}`,
          businessType:
            kind === "no_invoice"
              ? "no_invoice_confirmation"
              : "invoice_exception_confirmation",
          businessId: confirmation.id,
          metadata: {
            projectId: context.procurement.projectId,
            procurementId,
            procurementLineId: confirmation.procurementLineId,
            paymentId: confirmation.paymentId,
            amountCents: confirmation.amountCents.toString(),
            comment,
            explicitConfirmation:
              operation === "reverse" ? true : undefined
          }
        });
        await this.closure.recalculateAndClose(
          tx,
          procurementId,
          `ticket.${kind}.${operation}`,
          actorUserId
        );
        if (operation === "return") {
          await this.rejectionNotifications?.queueRejection(tx, {
            domain: "fund_ledger",
            reviewKind: kind,
            businessId: confirmation.id,
            recipientUserId: confirmation.submittedByUserId,
            actorUserId,
            eventKey: "return"
          });
        }
        return {
          confirmationId: confirmation.id,
          status:
            operation === "confirm"
              ? "confirmed"
              : operation === "return"
                ? "returned"
                : "reversed",
          operation,
          reviewedByUserId: actorUserId,
          reviewedAt: now.toISOString(),
          comment
        };
      });
      if (operation === "return" && result.status === "returned") {
        void this.rejectionNotifications?.afterCommit();
      }
      return result;
    });
  }
}
