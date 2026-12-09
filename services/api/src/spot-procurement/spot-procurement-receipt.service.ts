import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ACTION_REQUIRED_ROLES,
  resolveEffectiveRoleKeys,
  type DetailActionReadModel,
  type RoleKey
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { SpotProcurementAccessService } from "./spot-procurement-access.service";
import { SpotProcurementPilotService } from "./spot-procurement-pilot.service";
import {
  isCurrentFormalReceiptPdfFact,
  RECEIPT_PDF_REFRESH_ACTION
} from "./spot-procurement-receipt-pdf-facts";
import { SpotProcurementReceiptPdfService } from "./spot-procurement-receipt-pdf.service";
import { spotPaymentRefundOwnerId } from "./spot-payment-refund-owner";
import {
  SPOT_PROCUREMENT_BUSINESS_TYPES,
  SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY
} from "./spot-procurement.constants";

const INVOICE_APPEND_ROLES = new Set<RoleKey>(
  ACTION_REQUIRED_ROLES["spot_procurement.invoice.append"]
);

type ProcurementLockRow = {
  id: string;
  projectId: string;
  code: string;
  applicantUserId: string;
  handlerUserId: string;
  currentVersionId: string | null;
  status: string;
  actualCostCents: bigint | null;
};

type VersionLockRow = {
  id: string;
  procurementId: string;
  versionNo: number;
  status: string;
  handlerUserId: string;
  totalAmountCents: bigint;
};

type ReceiptLockRow = {
  id: string;
  projectId: string;
  procurementId: string;
  procurementVersionId: string;
  status: string;
  currentRevisionNo: number;
  handlerUserId: string;
  note: string | null;
  actualCostCents: bigint;
  firstSubmittedAt: Date | null;
  submittedAt: Date | null;
  submittedByUserId: string | null;
  submissionDelegationId: string | null;
  lockedAt: Date | null;
};

type ReceiptRevisionLockRow = {
  id: string;
  receiptId: string;
  revisionNo: number;
  procurementId: string;
  procurementVersionId: string;
  handlerUserId: string;
  note: string | null;
  actualCostCents: bigint;
  submittedAt: Date | null;
  submittedByUserId: string | null;
  submissionDelegationId: string | null;
};

type ReceiptReviewLockRow = {
  id: string;
  receiptId: string;
  receiptRevisionNo: number;
  procurementId: string;
  procurementVersionId: string;
  sequenceNo: number;
  decision: string;
  comment: string | null;
  reviewedByUserId: string;
  submissionDelegationId: string | null;
  targetReviewId: string | null;
  createdAt: Date;
};

type ReceiptActionScope = {
  active: boolean;
  effectiveRoleKeys: RoleKey[];
  projectRoleKeys: RoleKey[];
  hasProjectMembership: boolean;
};

type LockedReceiptContext = {
  procurement: ProcurementLockRow;
  version: VersionLockRow;
  receipt: ReceiptLockRow;
  revision: ReceiptRevisionLockRow;
};

@Injectable()
export class SpotProcurementReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pilot: SpotProcurementPilotService,
    private readonly access: SpotProcurementAccessService,
    private readonly receiptPdfs: SpotProcurementReceiptPdfService
  ) {}

  async getReceipt(procurementId: string, actorUserId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const receipt =
          await tx.spotProcurementReceipt.findUnique({
            where: { procurementId },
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
              lockedAt: true
            }
          });
        if (!receipt) {
          throw new NotFoundException("零星采购收货单不存在");
        }
        if (
          (await this.access.resolveReceiptViewAccess(
            receipt.id,
            actorUserId,
            tx
          )) !== "allowed"
        ) {
          throw new ForbiddenException(
            "零星采购资源不存在或当前账号无权访问"
          );
        }
        this.pilot.assertEnabled(receipt.projectId);

        const [
          procurement,
          version,
          revision,
          procurementLines,
          receiptLines,
          delegation,
          versionRevisions,
          reviews,
          pdfDocuments,
          latestPdfRefresh,
          discrepancy
        ] = await Promise.all([
          tx.spotProcurement.findUnique({
          where: { id: procurementId },
          select: {
            id: true,
            code: true,
            projectId: true,
            applicantUserId: true,
            handlerUserId: true,
              currentVersionId: true,
              status: true
            }
          }),
          tx.spotProcurementVersion.findUnique({
            where: { id: receipt.procurementVersionId },
            select: {
              id: true,
              versionNo: true,
              status: true,
              handlerUserId: true
            }
          }),
          tx.spotProcurementReceiptRevision.findUnique({
            where: {
              receiptId_revisionNo: {
                receiptId: receipt.id,
                revisionNo: receipt.currentRevisionNo
              }
            }
          }),
          tx.spotProcurementLine.findMany({
            where: { versionId: receipt.procurementVersionId },
            orderBy: { sortOrder: "asc" }
          }),
          tx.spotProcurementReceiptLine.findMany({
            where: {
              receiptId: receipt.id,
              receiptRevisionNo: receipt.currentRevisionNo
            }
          }),
          tx.spotProcurementReceiptDelegation.findFirst({
            where: { receiptId: receipt.id, revokedAt: null },
            orderBy: { delegatedAt: "desc" }
          }),
          tx.spotProcurementReceiptRevision.findMany({
            where: {
              receiptId: receipt.id,
              procurementId,
              procurementVersionId:
                receipt.procurementVersionId,
              revisionNo: { lte: receipt.currentRevisionNo }
            },
            select: { revisionNo: true },
            orderBy: { revisionNo: "asc" }
          }),
          tx.spotProcurementReceiptReview.findMany({
            where: {
              receiptId: receipt.id,
              procurementId,
              procurementVersionId:
                receipt.procurementVersionId
            },
            orderBy: { sequenceNo: "asc" }
          }),
          tx.pdfDocument.findMany({
            where: {
              businessType:
                SPOT_PROCUREMENT_BUSINESS_TYPES.receipt,
              businessId: receipt.id,
              templateKey:
                SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY
            },
            select: {
              id: true,
              fileId: true,
              templateKey: true,
              createdAt: true
            },
            orderBy: [
              { createdAt: "desc" },
              { id: "desc" }
            ],
            take: 2
          }),
          tx.auditLog.findFirst({
            where: {
              action: RECEIPT_PDF_REFRESH_ACTION,
              businessType:
                SPOT_PROCUREMENT_BUSINESS_TYPES.receipt,
              businessId: receipt.id
            },
            orderBy: [
              { createdAt: "desc" },
              { id: "desc" }
            ],
            select: { metadata: true }
          }),
          tx.spotProcurementDiscrepancy.findFirst({
            where: {
              procurementId,
              procurementVersionId: receipt.procurementVersionId,
              invalidatedAt: null
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: {
              id: true,
              status: true,
              resolutionType: true,
              replenishedAt: true,
              refundExpectedAmountCents: true,
              resolvedAt: true
            }
          })
        ]);
        if (!procurement || !version || !revision) {
          throw new ConflictException(
            "零星采购收货关联数据不完整"
          );
        }
        if (
          procurement.projectId !== receipt.projectId ||
          procurement.currentVersionId !==
            receipt.procurementVersionId ||
          procurement.handlerUserId !== receipt.handlerUserId ||
          version.handlerUserId !== receipt.handlerUserId ||
          revision.procurementVersionId !==
            receipt.procurementVersionId ||
          revision.handlerUserId !== receipt.handlerUserId
        ) {
          throw new ConflictException(
            "零星采购收货当前版本坐标不一致，请刷新后重试"
          );
        }
        const firstActualPayment =
          await this.findActualPaymentExecution(
            tx,
            procurementId,
            receipt.procurementVersionId
          );
        const actorScope = await this.loadReceiptActionScope(
          tx,
          actorUserId,
          receipt.projectId
        );
        const versionRevisionNos = versionRevisions.map(
          (item) => item.revisionNo
        );
        if (
          !versionRevisionNos.includes(
            receipt.currentRevisionNo
          )
        ) {
          throw new ConflictException(
            "零星采购收货版本修订链不完整，请刷新后重试"
          );
        }
        const photos =
          await tx.spotProcurementReceiptPhoto.findMany({
            where: {
              receiptId: receipt.id,
              receiptRevisionNo: {
                in: versionRevisionNos
              }
            },
            orderBy: [
              { serverRecordedAt: "asc" },
              { id: "asc" }
            ]
          });
        const userIds = [
          receipt.handlerUserId,
          receipt.submittedByUserId,
          delegation?.delegateUserId
        ].filter((value): value is string => Boolean(value));
        const users = userIds.length
          ? await tx.user.findMany({
              where: { id: { in: [...new Set(userIds)] } },
              select: { id: true, name: true }
            })
          : [];
        const userNameById = new Map(
          users.map((user) => [user.id, user.name])
        );
        const receiptLineByProcurementLineId = new Map(
          receiptLines.map((line) => [
            line.procurementLineId,
            line
          ])
        );
        const latestReview = reviews.at(-1);
        const currentFormalPdf =
          pdfDocuments.length === 1 &&
          isCurrentFormalReceiptPdfFact({
            binding: pdfDocuments[0],
            receipt,
            latestReview,
            refreshMetadata: latestPdfRefresh?.metadata
          })
            ? pdfDocuments[0]
            : null;
        const availableActions = this.receiptActions({
          actorUserId,
          actorScope,
          procurement,
          version,
          receipt,
          revision,
          latestReview,
          discrepancy,
          firstActualPayment
        });
        return {
          receipt: {
            id: receipt.id,
            projectId: receipt.projectId,
            procurementId: receipt.procurementId,
            procurementCode: procurement.code,
            procurementVersionId: receipt.procurementVersionId,
            procurementVersionNo: version.versionNo,
            procurementVersionStatus: version.status,
            status: receipt.status,
            currentRevisionNo: receipt.currentRevisionNo,
            receiptOpen: false,
            firstActualPayment: firstActualPayment
              ? {
                  executionId: firstActualPayment.id,
                  paidAt: firstActualPayment.paidAt.toISOString()
                }
              : null,
            blockedReason: "收货办理已退出，历史记录仍可查询",
            handler: {
              id: receipt.handlerUserId,
              name:
                userNameById.get(receipt.handlerUserId) ??
                receipt.handlerUserId
            },
            note: receipt.note,
            actualCostCents: receipt.actualCostCents.toString(),
            firstSubmittedAt: asIso(receipt.firstSubmittedAt),
            submittedAt: asIso(receipt.submittedAt),
            submittedBy: receipt.submittedByUserId
              ? {
                  id: receipt.submittedByUserId,
                  name:
                    userNameById.get(receipt.submittedByUserId) ??
                    receipt.submittedByUserId
                }
              : null,
            lockedAt: asIso(receipt.lockedAt)
          },
          delegation: delegation
            ? {
                id: delegation.id,
                delegatorUserId: delegation.delegatorUserId,
                delegateUserId: delegation.delegateUserId,
                delegateName:
                  userNameById.get(delegation.delegateUserId) ??
                  delegation.delegateUserId,
                delegatedAt: delegation.delegatedAt.toISOString()
              }
            : null,
          latestPdf: currentFormalPdf
            ? {
                documentId: currentFormalPdf.id,
                fileId: currentFormalPdf.fileId,
                templateKey: currentFormalPdf.templateKey,
                createdAt:
                  currentFormalPdf.createdAt.toISOString()
              }
            : null,
          lines: procurementLines.map((line) => {
            const received =
              receiptLineByProcurementLineId.get(line.id);
            return {
              procurementLineId: line.id,
              sortOrder: line.sortOrder,
              materialName: line.materialName,
              specification: line.specification,
              unit: line.unit,
              approvedQuantity: line.quantity?.toString() ?? null,
              frozenUnitPrice: line.unitPrice?.toString() ?? null,
              qualifiedQuantity:
                received?.qualifiedQuantity.toString() ?? null,
              unqualifiedQuantity:
                received?.unqualifiedQuantity.toString() ?? null,
              unqualifiedReason:
                received?.unqualifiedReason ?? null,
              freeGiftQuantity:
                received?.freeGiftQuantity.toString() ?? null,
              replenishmentPending:
                received?.replenishmentPending ?? null,
              discrepancyNote:
                received?.discrepancyNote ?? null,
              actualCostCents:
                received?.actualCostCents.toString() ?? null
            };
          }),
          photos: photos.map((photo) => ({
            id: photo.id,
            watermarkedFileId: photo.watermarkedFileId,
            primaryFileId: photo.watermarkedFileId,
            source: photo.source,
            category: photo.category,
            note: photo.note,
            appendReason: photo.appendReason,
            uploadedByUserId: photo.uploadedByUserId,
            serverRecordedAt:
              photo.serverRecordedAt.toISOString(),
            locked: photo.lockedAt !== null
          })),
          reviews: reviews.map((review) => ({
            id: review.id,
            sequenceNo: review.sequenceNo,
            receiptRevisionNo: review.receiptRevisionNo,
            decision: review.decision,
            comment: review.comment,
            reviewedBy: {
              id: review.reviewedByUserId,
              name: review.reviewedByNameSnapshot
            },
            submissionDelegationId:
              review.submissionDelegationId,
            targetReviewId: review.targetReviewId,
            createdAt: review.createdAt.toISOString()
          })),
          discrepancy: discrepancy
            ? {
                id: discrepancy.id,
                status: discrepancy.status,
                resolutionType: discrepancy.resolutionType,
                replenishedAt: asIso(discrepancy.replenishedAt),
                refundExpectedAmountCents:
                  discrepancy.refundExpectedAmountCents.toString(),
                resolvedAt: asIso(discrepancy.resolvedAt),
                nextStep:
                  discrepancy.status === "pending_resolution"
                    ? "请由经办人选择商户补货，或由财务登记退款"
                    : null
              }
            : {
                status: "none",
                nextStep: null
              },
          availableActions,
          removablePhotoIds: []
        };
      },
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.RepeatableRead
      }
    );
  }

  async assertActionAvailable(
    procurementId: string,
    actorUserId: string,
    actionKey: string
  ) {
    if (actionKey === "record_refund") {
      return this.assertRefundActionAvailable(procurementId, actorUserId);
    }
    const detail = await this.getReceipt(procurementId, actorUserId);
    if (
      detail.receipt.procurementId !== procurementId ||
      !detail.availableActions.some(
        (action) => action.key === actionKey && action.enabled
      )
    ) {
      throw new ForbiddenException("当前账号不能执行该零星采购收货操作");
    }
    return detail;
  }

  private async assertRefundActionAvailable(
    procurementId: string,
    actorUserId: string
  ) {
    return this.prisma.$transaction(async (tx) => {
      const receipt = await tx.spotProcurementReceipt.findUnique({
        where: { procurementId },
        select: { id: true, projectId: true, procurementId: true, procurementVersionId: true, currentRevisionNo: true, status: true }
      });
      const procurement = await tx.spotProcurement.findUnique({
        where: { id: procurementId },
        select: { id: true, projectId: true, currentVersionId: true, status: true }
      });
      if (
        !receipt || !procurement || procurement.projectId !== receipt.projectId ||
        procurement.currentVersionId !== receipt.procurementVersionId ||
        procurement.status !== "approved_in_progress" ||
        !["reviewed", "locked"].includes(receipt.status)
      ) {
        throw new ForbiddenException("当前账号不能执行该零星采购退款操作");
      }
      this.pilot.assertEnabled(receipt.projectId);
      const scope = await this.loadReceiptActionScope(tx, actorUserId, receipt.projectId);
      if (!scope.active || !scope.projectRoleKeys.includes("finance_staff")) {
        throw new ForbiddenException("当前账号不能执行该零星采购退款操作");
      }
      const version = await tx.spotProcurementVersion.findUnique({
        where: { id: receipt.procurementVersionId },
        select: { id: true, procurementId: true, status: true }
      });
      const latestReview = await tx.spotProcurementReceiptReview.findFirst({
        where: { receiptId: receipt.id },
        orderBy: [{ sequenceNo: "desc" }, { createdAt: "desc" }],
        select: { id: true, receiptRevisionNo: true, procurementId: true, procurementVersionId: true, decision: true }
      });
      if (
        !version || version.procurementId !== procurementId || version.status !== "approved" ||
        !latestReview || latestReview.decision !== "approved" ||
        latestReview.receiptRevisionNo !== receipt.currentRevisionNo ||
        latestReview.procurementId !== procurementId ||
        latestReview.procurementVersionId !== receipt.procurementVersionId
      ) {
        throw new ForbiddenException("当前账号不能执行该零星采购退款操作");
      }
      const discrepancies = await tx.spotProcurementDiscrepancy.findMany({
        where: {
          receiptId: receipt.id,
          procurementId,
          procurementVersionId: receipt.procurementVersionId,
          projectId: receipt.projectId,
          status: "awaiting_refund",
          resolutionType: "full_refund",
          invalidatedAt: null
        },
        select: { procurementId: true, procurementVersionId: true, receiptRevisionNo: true, receiptReviewId: true }
      });
      if (
        discrepancies.length !== 1 ||
        discrepancies[0]!.receiptRevisionNo !== receipt.currentRevisionNo ||
        discrepancies[0]!.receiptReviewId !== latestReview.id
      ) {
        throw new ForbiddenException("当前账号不能执行该零星采购退款操作");
      }
      const discrepancy = discrepancies[0]!;
      const payments = await tx.spotProcurementPayment.findMany({
        where: { procurementId, invalidatedAt: null },
        select: { id: true, procurementId: true, procurementVersionId: true, status: true, createdAt: true }
      });
      const ownerPaymentId = spotPaymentRefundOwnerId(discrepancy, payments);
      if (!ownerPaymentId || (await this.access.resolvePaymentViewAccess(ownerPaymentId, actorUserId, tx)) !== "allowed") {
        throw new ForbiddenException("当前账号不能执行该零星采购退款操作");
      }
      return { receipt: { procurementId }, availableActions: [{ key: "record_refund", enabled: true }] };
    });
  }

  private receiptActions(input: {
    actorUserId: string;
    actorScope: ReceiptActionScope;
    procurement: { id: string; projectId: string; handlerUserId: string; currentVersionId: string | null; status: string };
    version: { id: string; status: string; handlerUserId: string };
    receipt: {
      id: string;
      handlerUserId: string;
      procurementVersionId: string;
      status: string;
      currentRevisionNo: number;
      firstSubmittedAt: Date | null;
      submittedAt: Date | null;
      submittedByUserId: string | null;
      submissionDelegationId: string | null;
      lockedAt: Date | null;
    };
    revision: {
      procurementVersionId: string;
      submittedAt: Date | null;
      submittedByUserId: string | null;
      submissionDelegationId: string | null;
    };
    latestReview: {
      id: string;
      decision: string;
      receiptRevisionNo: number;
      procurementId: string;
      procurementVersionId: string;
    } | undefined;
    discrepancy: { status: string } | null;
    firstActualPayment: { id: string; paymentId: string; paidAt: Date } | null;
  }): DetailActionReadModel[] {
    const action = (
      key: string,
      label: string,
      kind: DetailActionReadModel["kind"],
      enabled: boolean,
      disabledReason: string,
      requiredAction?: DetailActionReadModel["requiredAction"]
    ): DetailActionReadModel => ({
      key,
      label,
      kind,
      enabled,
      disabledReason: enabled ? null : disabledReason,
      requiredAction
    });
    const { actorScope } = input;
    const businessOpen =
      input.procurement.status === "approved_in_progress" &&
      input.version.status === "approved" &&
      input.procurement.currentVersionId === input.version.id &&
      input.receipt.procurementVersionId === input.version.id &&
      input.revision.procurementVersionId === input.version.id &&
      input.receipt.lockedAt === null;
    const isMaterialDirector =
      actorScope.active &&
      actorScope.effectiveRoleKeys.includes("material_director");
    const isHandler = input.actorUserId === input.receipt.handlerUserId;
    const isProjectFinanceStaff =
      actorScope.active &&
      actorScope.effectiveRoleKeys.includes("finance_staff") &&
      actorScope.projectRoleKeys.includes("finance_staff");
    const canAppendInvoice =
      Boolean(input.firstActualPayment) &&
      actorScope.active &&
      actorScope.effectiveRoleKeys.some((role) =>
        INVOICE_APPEND_ROLES.has(role)
      ) &&
      (isHandler ||
        actorScope.effectiveRoleKeys.includes("finance_accountant") ||
        actorScope.effectiveRoleKeys.includes("finance_director"));
    const hasSubmissionCoordinates =
      Boolean(input.receipt.firstSubmittedAt) &&
      Boolean(input.receipt.submittedAt) &&
      Boolean(input.receipt.submittedByUserId) &&
      Boolean(input.revision.submittedAt) &&
      Boolean(input.revision.submittedByUserId) &&
      input.receipt.submittedAt?.getTime() ===
        input.revision.submittedAt?.getTime() &&
      input.receipt.submittedByUserId ===
        input.revision.submittedByUserId &&
      input.receipt.submissionDelegationId ===
        input.revision.submissionDelegationId;
    const hasCurrentApprovedReview =
      input.latestReview?.decision === "approved" &&
      input.latestReview.receiptRevisionNo ===
        input.receipt.currentRevisionNo &&
      input.latestReview.procurementId === input.procurement.id &&
      input.latestReview.procurementVersionId === input.version.id;
    const canRefreshReceiptPdf =
      this.pilot.isEnabled(input.procurement.projectId) &&
      isMaterialDirector &&
      (input.receipt.status === "reviewed" ||
        input.receipt.status === "locked") &&
      input.receipt.procurementVersionId === input.version.id &&
      input.revision.procurementVersionId === input.version.id &&
      hasSubmissionCoordinates &&
      hasCurrentApprovedReview;
    return [
      action("confirm_discrepancy", "确认少货事实", "primary", businessOpen && isMaterialDirector && input.discrepancy?.status === "pending_resolution", "仅本项目物资主管可确认待处理少货事实"),
      action("record_refund", "登记退款", "primary", businessOpen && isProjectFinanceStaff && input.discrepancy?.status === "awaiting_refund", "仅本项目财务人员可登记待退款事实"),
      action("append_invoice", "追加整单发票", "normal", canAppendInvoice, "仅采购经办人或财务人员可在实际付款后追加发票", "spot_procurement.invoice.append"),
      action("refresh_receipt_pdf", "重新生成收货 PDF", "normal", canRefreshReceiptPdf, "仅本项目物资主管可对坐标一致且已复核通过的当前收货确认重新生成正式 PDF", "spot_procurement.receipt.review")
    ];
  }

  private async loadReceiptActionScope(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<ReceiptActionScope> {
    const [actor, globalAssignments, projectAssignments, memberships, roster] =
      await Promise.all([
        tx.user.findUnique({
          where: { id: actorUserId },
          select: { id: true, isActive: true }
        }),
        tx.userPosition.findMany({
          where: { userId: actorUserId, projectId: null },
          select: { positionId: true }
        }),
        tx.userPosition.findMany({
          where: { userId: actorUserId, projectId },
          select: { positionId: true }
        }),
        tx.projectMember.findMany({
          where: { userId: actorUserId, projectId },
          select: { positionKey: true }
        }),
        tx.projectRosterMember.findFirst({
          where: { userId: actorUserId, projectId },
          select: { id: true }
        })
      ]);
    if (!actor?.isActive) {
      return {
        active: false,
        effectiveRoleKeys: [],
        projectRoleKeys: [],
        hasProjectMembership: false
      };
    }
    const positionIds = [
      ...new Set(
        [...globalAssignments, ...projectAssignments].map(
          (assignment) => assignment.positionId
        )
      )
    ];
    const positions = positionIds.length
      ? await tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true }
        })
      : [];
    const keyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = globalAssignments.flatMap((assignment) => {
      const role = keyById.get(assignment.positionId);
      return role ? [role] : [];
    });
    const projectRoleKeys = [
      ...projectAssignments.flatMap((assignment) => {
        const role = keyById.get(assignment.positionId);
        return role ? [role] : [];
      }),
      ...memberships.map((membership) => membership.positionKey as RoleKey)
    ];
    return {
      active: true,
      effectiveRoleKeys: resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys),
      projectRoleKeys: [...new Set(projectRoleKeys)],
      hasProjectMembership:
        projectAssignments.length > 0 || memberships.length > 0 || Boolean(roster)
    };
  }

  retryFormalPdf(
    procurementId: string,
    actorUserId: string
  ) {
    return this.runWrite(async () => {
      const target = await this.runSerializable(async (tx) => {
        const context = await this.requireLockedContext(
          tx,
          procurementId
        );
        await this.requireMaterialDirector(
          tx,
          actorUserId,
          context.receipt.projectId
        );
        this.pilot.assertEnabled(context.receipt.projectId);
        if (
          context.receipt.status !== "reviewed" &&
          context.receipt.status !== "locked"
        ) {
          throw new ConflictException(
            "只有复核通过或已办结锁定的收货确认可以重试生成正式 PDF"
          );
        }
        if (
          context.receipt.procurementVersionId !==
            context.version.id ||
          context.revision.procurementVersionId !==
            context.version.id
        ) {
          throw new ConflictException(
            "收货单与当前采购版本不一致，请刷新后重试"
          );
        }
        this.assertReceiptSubmissionCoordinates(
          context,
          context.receipt.status,
          "当前收货确认缺少完整的已提交事实"
        );

        const latestReview =
          await this.lockLatestReceiptReview(
            tx,
            context.receipt.id
          );
        if (
          !latestReview ||
          latestReview.decision !== "approved" ||
          latestReview.receiptRevisionNo !==
            context.receipt.currentRevisionNo ||
          latestReview.procurementId !== context.procurement.id ||
          latestReview.procurementVersionId !== context.version.id
        ) {
          throw new ConflictException(
            "当前收货确认缺少坐标一致的有效复核，不能生成正式 PDF"
          );
        }
        return {
          receiptId: context.receipt.id,
          sourceRevisionNo:
            context.receipt.currentRevisionNo,
          reviewId: latestReview.id
        };
      });

      const document = await this.receiptPdfs.refreshLatest(
        target.receiptId,
        actorUserId,
        "receipt.pdf.manual_retry",
        {
          sourceRevisionNo: target.sourceRevisionNo,
          reviewId: target.reviewId
        }
      );
      if (!document) {
        throw new InternalServerErrorException(
          "正式收货 PDF 生成结果缺失，请稍后重试"
        );
      }
      return {
        receiptId: target.receiptId,
        documentId: document.id,
        fileId: document.fileId,
        templateKey: document.templateKey
      };
    });
  }

  private assertReceiptSubmissionCoordinates(
    context: LockedReceiptContext,
    expectedStatus: "submitted" | "reviewed" | "locked",
    message: string
  ) {
    if (
      context.receipt.status !== expectedStatus ||
      !context.receipt.firstSubmittedAt ||
      !context.receipt.submittedAt ||
      !context.receipt.submittedByUserId ||
      !context.revision.submittedAt ||
      !context.revision.submittedByUserId ||
      context.receipt.submittedAt.getTime() !==
        context.revision.submittedAt.getTime() ||
      context.receipt.submittedByUserId !==
        context.revision.submittedByUserId ||
      context.receipt.submissionDelegationId !==
        context.revision.submissionDelegationId
    ) {
      throw new ConflictException(message);
    }
  }

  private async lockLatestReceiptReview(
    tx: Prisma.TransactionClient,
    receiptId: string
  ): Promise<ReceiptReviewLockRow | null> {
    const rows = await tx.$queryRaw<
      ReceiptReviewLockRow[]
    >(Prisma.sql`
      SELECT
        "id",
        "receiptId",
        "receiptRevisionNo",
        "procurementId",
        "procurementVersionId",
        "sequenceNo",
        "decision",
        "comment",
        "reviewedByUserId",
        "submissionDelegationId",
        "targetReviewId",
        "createdAt"
      FROM "SpotProcurementReceiptReview"
      WHERE "receiptId" = ${receiptId}
      ORDER BY "sequenceNo" DESC
      LIMIT 1
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  private async requireMaterialDirector(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ) {
    const reviewer = await this.requireActiveUser(
      tx,
      actorUserId,
      "当前物资主管不存在或已停用"
    );
    const [
      globalAssignments,
      projectAssignments,
      memberships
    ] = await Promise.all([
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId: null },
        select: { positionId: true }
      }),
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionId: true }
      }),
      tx.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
    const positionIds = [
      ...new Set(
        [...globalAssignments, ...projectAssignments].map(
          (assignment) => assignment.positionId
        )
      )
    ];
    const positions = positionIds.length
      ? await tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true }
        })
      : [];
    const globalPositionIds = new Set(
      globalAssignments.map(
        (assignment) => assignment.positionId
      )
    );
    const projectPositionIds = new Set(
      projectAssignments.map(
        (assignment) => assignment.positionId
      )
    );
    const effectiveRoles = resolveEffectiveRoleKeys(
      positions
        .filter((position) =>
          globalPositionIds.has(position.id)
        )
        .map((position) => position.key as RoleKey),
      [
        ...positions
          .filter((position) =>
            projectPositionIds.has(position.id)
          )
          .map((position) => position.key as RoleKey),
        ...memberships.map(
          (membership) => membership.positionKey as RoleKey
        )
      ]
    );
    if (!effectiveRoles.includes("material_director")) {
      throw new ForbiddenException(
        "只有本项目物资主管可以复核收货"
      );
    }
    return reviewer;
  }

  private async requireActiveUser(
    tx: Prisma.TransactionClient,
    userId: string,
    message: string
  ) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, isActive: true }
    });
    if (!user?.isActive) {
      throw new ForbiddenException(message);
    }
    return user;
  }

  private async requireLockedContext(
    tx: Prisma.TransactionClient,
    procurementId: string
  ): Promise<LockedReceiptContext> {
    const procurementRows =
      await tx.$queryRaw<ProcurementLockRow[]>(Prisma.sql`
        SELECT
          "id",
          "projectId",
          "code",
          "applicantUserId",
          "handlerUserId",
          "currentVersionId",
          "status",
          "actualCostCents"
        FROM "SpotProcurement"
        WHERE "id" = ${procurementId}
        LIMIT 1
        FOR UPDATE
      `);
    const procurement = procurementRows[0];
    if (!procurement) {
      throw new NotFoundException("零星采购不存在");
    }
    if (!procurement.currentVersionId) {
      throw new ConflictException("零星采购缺少当前版本");
    }

    const versionRows = await tx.$queryRaw<VersionLockRow[]>(
      Prisma.sql`
        SELECT
          "id",
          "procurementId",
          "versionNo",
          "status",
          "handlerUserId",
          "totalAmountCents"
        FROM "SpotProcurementVersion"
        WHERE "id" = ${procurement.currentVersionId}
          AND "procurementId" = ${procurement.id}
        LIMIT 1
        FOR UPDATE
      `
    );
    const version = versionRows[0];
    if (!version) {
      throw new ConflictException(
        "零星采购当前版本不存在或归属不正确"
      );
    }

    const receiptRows = await tx.$queryRaw<ReceiptLockRow[]>(
      Prisma.sql`
        SELECT
          "id",
          "projectId",
          "procurementId",
          "procurementVersionId",
          "status",
          "currentRevisionNo",
          "handlerUserId",
          "note",
          "actualCostCents",
          "firstSubmittedAt",
          "submittedAt",
          "submittedByUserId",
          "submissionDelegationId",
          "lockedAt"
        FROM "SpotProcurementReceipt"
        WHERE "procurementId" = ${procurement.id}
        LIMIT 1
        FOR UPDATE
      `
    );
    const receipt = receiptRows[0];
    if (!receipt) {
      throw new ConflictException(
        "采购审批完成后尚未生成最终收货单"
      );
    }
    if (
      receipt.projectId !== procurement.projectId ||
      receipt.procurementId !== procurement.id
    ) {
      throw new ConflictException("零星采购收货单归属不正确");
    }

    const revisionRows =
      await tx.$queryRaw<ReceiptRevisionLockRow[]>(Prisma.sql`
        SELECT
          "id",
          "receiptId",
          "revisionNo",
          "procurementId",
          "procurementVersionId",
          "handlerUserId",
          "note",
          "actualCostCents",
          "submittedAt",
          "submittedByUserId",
          "submissionDelegationId"
        FROM "SpotProcurementReceiptRevision"
        WHERE "receiptId" = ${receipt.id}
          AND "revisionNo" = ${receipt.currentRevisionNo}
          AND "procurementId" = ${procurement.id}
        LIMIT 1
        FOR UPDATE
      `);
    const revision = revisionRows[0];
    if (!revision) {
      throw new ConflictException(
        "零星采购当前收货修订不存在"
      );
    }
    return { procurement, version, receipt, revision };
  }

  private async findActualPaymentExecution(
    tx: Prisma.TransactionClient,
    procurementId: string,
    procurementVersionId: string
  ): Promise<{ id: string; paymentId: string; paidAt: Date } | null> {
    const rows = await tx.$queryRaw<
      Array<{ id: string; paymentId: string; paidAt: Date }>
    >(Prisma.sql`
      SELECT
        execution."id",
        execution."paymentId",
        execution."paidAt"
      FROM "SpotProcurementPaymentExecution" execution
      INNER JOIN "SpotProcurementPayment" payment
        ON payment."id" = execution."paymentId"
      WHERE payment."procurementId" = ${procurementId}
        AND payment."procurementVersionId" = ${procurementVersionId}
        AND execution."voidedAt" IS NULL
      ORDER BY execution."paidAt" ASC, execution."id" ASC
      LIMIT 1
      FOR KEY SHARE OF execution
    `);
    return rows[0] ?? null;
  }

  private runSerializable<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>
  ) {
    return this.prisma.$transaction(operation, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable
    });
  }

  private async runWrite<T>(
    operation: () => Promise<T>
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = prismaErrorCode(error);
      if (code === "P2034") {
        throw new ConflictException(
          "零星采购收货数据已变化，请刷新后重试"
        );
      }
      if (
        code === "P2002" ||
        code === "P2003" ||
        code === "P2025"
      ) {
        throw new ConflictException(
          "零星采购收货关联数据已变化，请刷新后重试"
        );
      }
      throw error;
    }
  }
}

function asIso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function prismaErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  if (code === "P2010") {
    const meta = (error as { meta?: unknown }).meta;
    if (meta && typeof meta === "object") {
      const postgresCode = (meta as { code?: unknown }).code;
      if (String(postgresCode) === "40001") {
        return "P2034";
      }
    }
  }
  return typeof code === "string" ? code : undefined;
}
