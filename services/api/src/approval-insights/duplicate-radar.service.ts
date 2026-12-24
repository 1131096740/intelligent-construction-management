import { ForbiddenException, Injectable, Optional } from "@nestjs/common";
import { GENERAL_PROCUREMENT_STATUS_LABELS } from "@jiangkong/shared-domain";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import {
  canReadExpenseClaimRecord,
  canReadGeneralProcurementRecord,
  canReadInvoiceRecord,
  canReadPaymentRequestRecord,
  canReadSpotProcurementRecord,
  filterReadablePaymentRequestIds,
  filterReadableSpotPaymentIds,
  loadActorRoleScopes,
  type ActorRoleScopes
} from "./approval-insights-access";
import type {
  DuplicateFileHashMatch,
  DuplicateRadarResult,
  NearDuplicateRecordMatch
} from "./approval-insights.types";

const INACTIVE_RECORD_STATUSES = new Set([
  "voided",
  "abandoned",
  "rejected",
  "canceled",
  "cancelled",
  "invalidated",
  "deleted",
  "deleting"
]);

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  submitted: "已提交",
  approval_pending: "审批中",
  in_approval: "审批中",
  pending_review: "待复核",
  pending_confirm: "待确认",
  pending_archive_confirm: "待归档确认",
  archive_pending: "待归档确认",
  pending_generation: "待生成文件",
  approved: "已通过",
  approved_pending_seal: "待用印",
  approved_pending_payment: "待财务付款",
  approved_pending_archive: "待归档",
  approved_pending_procurement: "已批准待采购",
  partially_paid: "部分已付",
  paid: "已付清",
  settled: "已结清",
  payment_blocked: "付款受阻",
  effective: "已生效",
  confirmed: "已确认",
  reviewed: "复核通过",
  locked: "已完成（已锁定）",
  archived: "已归档",
  completed: "已完成",
  closed: "已完成",
  returned: "已退回",
  returned_to_applicant: "已退回",
  returned_for_revision: "退回待修改",
  rejected: "已退回",
  approval_rejected: "已退回",
  withdrawn: "已撤回",
  withdrawn_for_revision: "已撤回",
  superseded: "已替代",
  abandoned: "已作废",
  voided: "已作废",
  invalidated: "已失效",
  active: "有效"
};

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface DuplicateRadarQueryInput {
  businessType?: string;
  businessId?: string;
  projectId?: string | null;
  counterpartyName?: string | null;
  amountCents?: bigint | string | null;
  fileIds?: readonly string[];
  referenceDate?: Date;
}

interface ProcurementLinkRef {
  isActive?: boolean;
  generalProcurementId?: string | null;
  spotProcurementId?: string | null;
}

interface DuplicateExclusionContext {
  spotProcurementCode: string | null;
  spotPaymentIds: Set<string>;
  spotProcurementIds: Set<string>;
  generalProcurementIds: Set<string>;
  expenseClaimIds: Set<string>;
}

interface PeerLinkMetadata {
  code?: string | null;
  spotProcurementId?: string | null;
  generalProcurementId?: string | null;
  procurementLinks?: readonly ProcurementLinkRef[] | null;
}

function createEmptyExclusionContext(): DuplicateExclusionContext {
  return {
    spotProcurementCode: null,
    spotPaymentIds: new Set<string>(),
    spotProcurementIds: new Set<string>(),
    generalProcurementIds: new Set<string>(),
    expenseClaimIds: new Set<string>()
  };
}

function collectActiveLinkIds(
  links: readonly ProcurementLinkRef[] | null | undefined,
  field: "generalProcurementId" | "spotProcurementId"
): string[] {
  if (!links?.length) return [];
  const ids: string[] = [];
  for (const link of links) {
    if (link.isActive === false) continue;
    const id = link[field];
    if (id) ids.push(id);
  }
  return ids;
}

function isSpotPaymentCodeOfProcurement(
  procurementCode: string | null,
  paymentCode: string | null | undefined
): boolean {
  if (!procurementCode || !paymentCode) return false;
  return paymentCode === procurementCode || paymentCode.startsWith(`${procurementCode}-V`);
}

type HydrateContextOutcome =
  | { status: "not_found" }
  | { status: "forbidden" }
  | {
      status: "ok";
      data: {
        projectId: string | null;
        counterpartyName: string | null;
        amountCents: bigint | null;
        fileIds: string[];
        exclusions: DuplicateExclusionContext;
      };
    };

export function normalizeCounterpartyName(value?: string | null): string {
  if (!value) return "";
  return value
    .normalize("NFKC")
    .replace(/[\s()（）【】[\]·•.,，。、\-_/]+/gu, "")
    .trim()
    .toLowerCase();
}

function parseOptionalBigInt(value?: bigint | string | null): bigint | null {
  if (typeof value === "bigint") return value > 0n ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const parsed = BigInt(trimmed);
  return parsed > 0n ? parsed : null;
}

function statusLabelOf(status: string): string {
  return STATUS_LABELS[status] ?? "处理中";
}

function daysBetween(a: Date, b: Date): number {
  return Math.max(0, Math.round(Math.abs(a.getTime() - b.getTime()) / (24 * 60 * 60 * 1000)));
}

@Injectable()
export class DuplicateRadarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    @Optional()
    private readonly spotAccess?: SpotProcurementAccessService
  ) {}

  async check(actorUserId: string, input: DuplicateRadarQueryInput): Promise<DuplicateRadarResult> {
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    const visibleProjectSet = new Set(visibleProjectIds);
    const scopeCache = new Map<string, ActorRoleScopes>();

    const normalizedType = (input.businessType ?? "").trim().toLowerCase();
    const currentId = input.businessId?.trim() || undefined;
    const referenceDate = input.referenceDate ?? new Date();

    let projectId = input.projectId?.trim() || null;
    let counterpartyName = input.counterpartyName?.trim() || null;
    let amountCents = parseOptionalBigInt(input.amountCents);
    const clientFileIdSet = new Set(
      (input.fileIds ?? []).map((id) => id.trim()).filter(Boolean)
    );
    const hydratedFileIdSet = new Set<string>();
    let exclusions = createEmptyExclusionContext();

    if (normalizedType && currentId) {
      const hydrated = await this.hydrateRecordContext(
        normalizedType,
        currentId,
        visibleProjectSet,
        actorUserId,
        scopeCache
      );
      if (hydrated.status === "forbidden") {
        throw new ForbiddenException("当前账号无权查看该单据的防重校验信息");
      }
      if (hydrated.status === "ok") {
        projectId = projectId ?? hydrated.data.projectId;
        counterpartyName = counterpartyName ?? hydrated.data.counterpartyName;
        amountCents = amountCents ?? hydrated.data.amountCents;
        exclusions = hydrated.data.exclusions;
        for (const fid of hydrated.data.fileIds) {
          hydratedFileIdSet.add(fid);
        }
      }
    }

    const [fileHashMatches, nearDuplicateMatches] = await Promise.all([
      this.findDuplicateFileHashes({
        hydratedFileIds: [...hydratedFileIdSet],
        clientFileIds: [...clientFileIdSet].filter((id) => !hydratedFileIdSet.has(id)),
        currentType: normalizedType,
        currentId,
        exclusions,
        actorUserId,
        visibleProjectSet,
        scopeCache
      }),
      this.findNearDuplicates30d({
        projectId,
        counterpartyName,
        amountCents,
        currentType: normalizedType,
        currentId,
        exclusions,
        referenceDate,
        actorUserId,
        visibleProjectSet,
        scopeCache
      })
    ]);

    return {
      hasDuplicates: fileHashMatches.length > 0 || nearDuplicateMatches.length > 0,
      fileHashMatches,
      nearDuplicateMatches
    };
  }

  private async hydrateRecordContext(
    businessType: string,
    businessId: string,
    visibleProjectSet: Set<string>,
    actorUserId: string,
    scopeCache: Map<string, ActorRoleScopes>
  ): Promise<HydrateContextOutcome> {
    if (businessType === "payment_request" || businessType === "payment") {
      const payment = await this.prisma.paymentRequest.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          status: true,
          requestedAmountCents: true,
          approvedAmountCents: true
        }
      });
      if (!payment) return { status: "not_found" };
      const canRead = await canReadPaymentRequestRecord(
        this.prisma,
        this.visibility,
        payment,
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canRead) return { status: "forbidden" };

      const [contract, executions, invoices] = await Promise.all([
        payment.contractId
          ? this.prisma.contract.findUnique({ where: { id: payment.contractId }, select: { counterparty: true } })
          : Promise.resolve(null),
        this.prisma.paymentExecution.findMany({
          where: { paymentRequestId: payment.id },
          select: { id: true, voucherFileId: true, registeredVoucher: { select: { fileId: true } } }
        }),
        this.prisma.invoiceRecord.findMany({
          where: { sourceBusinessId: payment.id, status: "active" },
          select: { fileId: true }
        })
      ]);
      const fileIds: string[] = [];
      for (const exec of executions) {
        if (exec.voucherFileId) fileIds.push(exec.voucherFileId);
        if (exec.registeredVoucher?.fileId) fileIds.push(exec.registeredVoucher.fileId);
      }
      for (const inv of invoices) {
        if (inv.fileId) fileIds.push(inv.fileId);
      }
      return {
        status: "ok",
        data: {
          projectId: payment.projectId,
          counterpartyName: contract?.counterparty ?? null,
          amountCents: payment.approvedAmountCents ?? payment.requestedAmountCents,
          fileIds,
          exclusions: createEmptyExclusionContext()
        }
      };
    }

    if (businessType === "expense_claim") {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          status: true,
          generalProcurementId: true,
          spotProcurementId: true,
          linkedProcurementKind: true,
          procurementLinks: {
            where: { isActive: true },
            select: {
              isActive: true,
              generalProcurementId: true,
              spotProcurementId: true
            }
          },
          applicantUserId: true,
          handledByUserId: true,
          payeeNameSnapshot: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true
        }
      });
      if (!claim) return { status: "not_found" };
      const canRead = await canReadExpenseClaimRecord(
        this.prisma,
        this.visibility,
        claim,
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canRead) return { status: "forbidden" };

      const [attachments, executions] = await Promise.all([
        this.prisma.expenseClaimAttachment.findMany({
          where: { expenseClaimId: claim.id, removedAt: null },
          select: { fileId: true }
        }),
        this.prisma.expenseClaimPaymentExecution.findMany({
          where: { expenseClaimId: claim.id },
          select: {
            voucherFileId: true,
            paymentBatch: { select: { voucherFileId: true } }
          }
        })
      ]);
      const exclusions = createEmptyExclusionContext();
      exclusions.expenseClaimIds.add(claim.id);
      if (claim.generalProcurementId) exclusions.generalProcurementIds.add(claim.generalProcurementId);
      for (const id of collectActiveLinkIds(claim.procurementLinks, "generalProcurementId")) {
        exclusions.generalProcurementIds.add(id);
      }
      if (claim.spotProcurementId) exclusions.spotProcurementIds.add(claim.spotProcurementId);
      for (const id of collectActiveLinkIds(claim.procurementLinks, "spotProcurementId")) {
        exclusions.spotProcurementIds.add(id);
      }
      return {
        status: "ok",
        data: {
          projectId: claim.projectId,
          counterpartyName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? null,
          amountCents: claim.requestedAmountCents,
          fileIds: [
            ...attachments.map((a) => a.fileId),
            ...executions
              .map((e) => e.voucherFileId ?? e.paymentBatch?.voucherFileId ?? null)
              .filter((id): id is string => Boolean(id))
          ],
          exclusions
        }
      };
    }

    if (businessType === "spot_procurement") {
      const procurement = await this.prisma.spotProcurement.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          applicantUserId: true,
          handlerUserId: true,
          currentVersionId: true,
          supplierNameSnapshot: true,
          approvedAmountCents: true
        }
      });
      if (!procurement) return { status: "not_found" };
      const canRead = await canReadSpotProcurementRecord(
        this.prisma,
        this.visibility,
        procurement,
        actorUserId,
        visibleProjectSet,
        this.spotAccess,
        scopeCache
      );
      if (!canRead) return { status: "forbidden" };

      const payments = await this.prisma.spotProcurementPayment.findMany({
        where: { procurementId: procurement.id },
        select: { id: true, merchantNameSnapshot: true, payeeNameSnapshot: true, companyPaymentAmountCents: true, settlementAmountCents: true }
      });
      const paymentIds = payments.map((p) => p.id);
      const invoices = paymentIds.length
        ? await this.prisma.spotProcurementPaymentInvoice.findMany({
            where: { paymentId: { in: paymentIds }, status: "active" },
            select: { fileId: true }
          })
        : [];
      const firstPayment = payments[0];
      const exclusions = createEmptyExclusionContext();
      exclusions.spotProcurementIds.add(procurement.id);
      exclusions.spotProcurementCode = procurement.code ?? null;
      for (const pid of paymentIds) exclusions.spotPaymentIds.add(pid);
      return {
        status: "ok",
        data: {
          projectId: procurement.projectId,
          counterpartyName: firstPayment?.payeeNameSnapshot ?? firstPayment?.merchantNameSnapshot ?? procurement.supplierNameSnapshot ?? null,
          amountCents: firstPayment?.settlementAmountCents ?? firstPayment?.companyPaymentAmountCents ?? procurement.approvedAmountCents ?? null,
          fileIds: invoices.map((inv) => inv.fileId),
          exclusions
        }
      };
    }

    if (businessType === "spot_procurement_payment") {
      const payment = await this.prisma.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          procurementId: true,
          projectId: true,
          status: true,
          handlerUserId: true,
          merchantNameSnapshot: true,
          payeeNameSnapshot: true,
          settlementAmountCents: true,
          companyPaymentAmountCents: true
        }
      });
      if (!payment) return { status: "not_found" };
      const allowedSpotPaymentIds = await filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        [payment],
        actorUserId,
        visibleProjectSet,
        this.spotAccess,
        scopeCache
      );
      if (!allowedSpotPaymentIds.has(payment.id)) return { status: "forbidden" };

      const [invoices, executions] = await Promise.all([
        this.prisma.spotProcurementPaymentInvoice.findMany({
          where: { paymentId: payment.id, status: "active" },
          select: { fileId: true }
        }),
        this.prisma.spotProcurementPaymentExecution.findMany({
          where: { paymentId: payment.id },
          select: { id: true }
        })
      ]);
      const vouchers = executions.length
        ? await this.prisma.spotProcurementPaymentExecutionVoucher.findMany({
            where: { paymentExecutionId: { in: executions.map((e) => e.id) } },
            select: { fileId: true }
          })
        : [];
      const exclusions = createEmptyExclusionContext();
      exclusions.spotPaymentIds.add(payment.id);
      if (payment.procurementId) exclusions.spotProcurementIds.add(payment.procurementId);
      return {
        status: "ok",
        data: {
          projectId: payment.projectId,
          counterpartyName: payment.payeeNameSnapshot ?? payment.merchantNameSnapshot ?? null,
          amountCents: payment.settlementAmountCents > 0n ? payment.settlementAmountCents : payment.companyPaymentAmountCents,
          fileIds: [...invoices.map((i) => i.fileId), ...vouchers.map((v) => v.fileId)],
          exclusions
        }
      };
    }

    if (businessType === "general_procurement") {
      const proc = await this.prisma.generalProcurement.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          status: true,
          applicantUserId: true,
          requestProtocolVersion: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true,
          archiveFileId: true
        }
      });
      if (!proc) return { status: "not_found" };
      const canRead = await canReadGeneralProcurementRecord(
        this.prisma,
        this.visibility,
        proc,
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canRead) return { status: "forbidden" };

      const exclusions = createEmptyExclusionContext();
      exclusions.generalProcurementIds.add(proc.id);
      return {
        status: "ok",
        data: {
          projectId: proc.projectId,
          counterpartyName: proc.applicantNameSnapshot,
          amountCents: proc.requestedAmountCents,
          fileIds: proc.archiveFileId ? [proc.archiveFileId] : [],
          exclusions
        }
      };
    }

    return { status: "not_found" };
  }

  private isExcludedParentChildPeer(params: {
    currentType: string;
    currentId: string | undefined;
    exclusions: DuplicateExclusionContext;
    peerType: string;
    peerId: string;
    peer?: PeerLinkMetadata;
  }): boolean {
    const { currentType, currentId, exclusions, peerType, peerId, peer } = params;
    if (
      currentId &&
      peerId === currentId &&
      (peerType === currentType || (currentType === "payment" && peerType === "payment_request"))
    ) {
      return true;
    }

    if (currentType === "spot_procurement" && currentId) {
      if (peerType === "spot_procurement_payment") {
        if (
          exclusions.spotPaymentIds.has(peerId) ||
          peer?.spotProcurementId === currentId ||
          isSpotPaymentCodeOfProcurement(exclusions.spotProcurementCode, peer?.code)
        ) {
          return true;
        }
      }
      if (peerType === "expense_claim") {
        if (
          exclusions.expenseClaimIds.has(peerId) ||
          peer?.spotProcurementId === currentId ||
          collectActiveLinkIds(peer?.procurementLinks, "spotProcurementId").includes(currentId)
        ) {
          return true;
        }
      }
    }

    if (currentType === "spot_procurement_payment" && peerType === "spot_procurement") {
      if (exclusions.spotProcurementIds.has(peerId)) {
        return true;
      }
    }

    if (currentType === "general_procurement" && currentId && peerType === "expense_claim") {
      if (
        exclusions.expenseClaimIds.has(peerId) ||
        peer?.generalProcurementId === currentId ||
        collectActiveLinkIds(peer?.procurementLinks, "generalProcurementId").includes(currentId)
      ) {
        return true;
      }
    }

    if (currentType === "expense_claim") {
      if (peerType === "spot_procurement" && exclusions.spotProcurementIds.has(peerId)) {
        return true;
      }
      if (peerType === "general_procurement" && exclusions.generalProcurementIds.has(peerId)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Authorizes client-supplied file IDs strictly fail-closed: only files linked to a
   * business record the actor is explicitly authorized to read are permitted.
   */
  private async resolveAuthorizedLinkedFileIds(
    candidateFileIds: string[],
    actorUserId: string,
    visibleProjectSet: Set<string>,
    scopeCache: Map<string, ActorRoleScopes>
  ): Promise<Set<string>> {
    const allowed = new Set<string>();
    if (!candidateFileIds.length) return allowed;

    const [
      paymentExecutions,
      registeredVouchers,
      invoices,
      spotInvoices,
      expenseAttachments,
      expenseExecutions
    ] = await Promise.all([
      typeof this.prisma.paymentExecution?.findMany === "function"
        ? this.prisma.paymentExecution.findMany({
            where: { voucherFileId: { in: candidateFileIds } },
            select: { paymentRequestId: true, voucherFileId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.registeredPaymentVoucher?.findMany === "function"
        ? this.prisma.registeredPaymentVoucher.findMany({
            where: { fileId: { in: candidateFileIds } },
            select: { fileId: true, execution: { select: { paymentRequestId: true } } }
          })
        : Promise.resolve([]),
      typeof this.prisma.invoiceRecord?.findMany === "function"
        ? this.prisma.invoiceRecord.findMany({
            where: { fileId: { in: candidateFileIds }, status: "active" },
            select: {
              id: true,
              fileId: true,
              projectId: true,
              uploadedByUserId: true,
              sourceBusinessType: true,
              sourceBusinessId: true
            }
          })
        : Promise.resolve([]),
      typeof this.prisma.spotProcurementPaymentInvoice?.findMany === "function"
        ? this.prisma.spotProcurementPaymentInvoice.findMany({
            where: { fileId: { in: candidateFileIds }, status: "active" },
            select: { paymentId: true, fileId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.expenseClaimAttachment?.findMany === "function"
        ? this.prisma.expenseClaimAttachment.findMany({
            where: { fileId: { in: candidateFileIds }, removedAt: null },
            select: { expenseClaimId: true, fileId: true }
          })
        : Promise.resolve([]),
      typeof this.prisma.expenseClaimPaymentExecution?.findMany === "function"
        ? this.prisma.expenseClaimPaymentExecution.findMany({
            where: {
              OR: [
                { voucherFileId: { in: candidateFileIds } },
                { paymentBatch: { voucherFileId: { in: candidateFileIds } } }
              ]
            },
            select: {
              expenseClaimId: true,
              voucherFileId: true,
              paymentBatch: { select: { voucherFileId: true } }
            }
          })
        : Promise.resolve([])
    ]);

    const paymentRequestIds = [
      ...new Set([
        ...paymentExecutions.map((e) => e.paymentRequestId),
        ...registeredVouchers.map((v) => v.execution.paymentRequestId)
      ])
    ];
    const expenseClaimIds = [
      ...new Set([
        ...expenseAttachments.map((a) => a.expenseClaimId),
        ...expenseExecutions.map((e) => e.expenseClaimId)
      ])
    ];
    const spotPaymentIds = [...new Set(spotInvoices.map((i) => i.paymentId))];

    const [paymentRequests, expenseClaims, spotPayments] = await Promise.all([
      paymentRequestIds.length && typeof this.prisma.paymentRequest?.findMany === "function"
        ? this.prisma.paymentRequest.findMany({
            where: { id: { in: paymentRequestIds } },
            select: { id: true, projectId: true, status: true, abandonedAt: true }
          })
        : [],
      expenseClaimIds.length && typeof this.prisma.expenseClaim?.findMany === "function"
        ? this.prisma.expenseClaim.findMany({
            where: { id: { in: expenseClaimIds } },
            select: {
              id: true,
              projectId: true,
              status: true,
              voidedAt: true,
              applicantUserId: true,
              handledByUserId: true,
              generalProcurementId: true,
              linkedProcurementKind: true
            }
          })
        : [],
      spotPaymentIds.length && typeof this.prisma.spotProcurementPayment?.findMany === "function"
        ? this.prisma.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: { id: true, projectId: true, status: true, invalidatedAt: true, handlerUserId: true }
          })
        : []
    ]);

    const [allowedPaymentIds, allowedSpotPaymentIds] = await Promise.all([
      filterReadablePaymentRequestIds(
        this.prisma,
        this.visibility,
        paymentRequests.filter((p) => !p.abandonedAt),
        actorUserId,
        visibleProjectSet,
        scopeCache
      ),
      filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        spotPayments.filter((s) => !s.invalidatedAt),
        actorUserId,
        visibleProjectSet,
        this.spotAccess,
        scopeCache
      )
    ]);

    const allowedClaimIds = new Set<string>();
    for (const claim of expenseClaims) {
      if (claim.voidedAt) continue;
      if (await canReadExpenseClaimRecord(this.prisma, this.visibility, claim, actorUserId, visibleProjectSet, scopeCache)) {
        allowedClaimIds.add(claim.id);
      }
    }

    for (const exec of paymentExecutions) {
      if (exec.voucherFileId && allowedPaymentIds.has(exec.paymentRequestId)) {
        allowed.add(exec.voucherFileId);
      }
    }
    for (const reg of registeredVouchers) {
      if (allowedPaymentIds.has(reg.execution.paymentRequestId)) {
        allowed.add(reg.fileId);
      }
    }
    for (const inv of invoices) {
      if (await canReadInvoiceRecord(this.prisma, this.visibility, inv, actorUserId, visibleProjectSet, scopeCache)) {
        allowed.add(inv.fileId);
      }
    }
    for (const spotInv of spotInvoices) {
      if (allowedSpotPaymentIds.has(spotInv.paymentId)) {
        allowed.add(spotInv.fileId);
      }
    }
    for (const att of expenseAttachments) {
      if (allowedClaimIds.has(att.expenseClaimId)) {
        allowed.add(att.fileId);
      }
    }
    for (const exec of expenseExecutions) {
      const effectiveFileId = exec.voucherFileId ?? exec.paymentBatch?.voucherFileId ?? null;
      if (effectiveFileId && allowedClaimIds.has(exec.expenseClaimId)) {
        allowed.add(effectiveFileId);
      }
    }

    return allowed;
  }

  private async findDuplicateFileHashes(params: {
    hydratedFileIds: string[];
    clientFileIds: string[];
    currentType: string;
    currentId: string | undefined;
    exclusions: DuplicateExclusionContext;
    actorUserId: string;
    visibleProjectSet: Set<string>;
    scopeCache: Map<string, ActorRoleScopes>;
  }): Promise<DuplicateFileHashMatch[]> {
    const {
      hydratedFileIds,
      clientFileIds,
      currentType,
      currentId,
      exclusions,
      actorUserId,
      visibleProjectSet,
      scopeCache
    } = params;
    const allCandidateIds = [...new Set([...hydratedFileIds, ...clientFileIds])];
    if (!allCandidateIds.length) return [];

    const hydratedSet = new Set(hydratedFileIds);
    const rawSourceFiles = await this.prisma.fileObject.findMany({
      where: {
        id: { in: allCandidateIds },
        storageStatus: "active",
        contentSha256: { not: null }
      },
      select: { id: true, originalName: true, contentSha256: true, uploadedByUserId: true }
    });
    if (!rawSourceFiles.length) return [];

    // Fail closed on client-supplied fileIds: must be hydrated from an authorized record,
    // uploaded by the actor, global super_admin, or linked to an authorized business record.
    const globalScopes = await loadActorRoleScopes(this.visibility, actorUserId, null, scopeCache);
    const unverifiedClientIds: string[] = [];
    for (const file of rawSourceFiles) {
      const trustedByContext =
        hydratedSet.has(file.id) ||
        file.uploadedByUserId === actorUserId ||
        globalScopes.isGlobalSuperAdmin;
      if (!trustedByContext) {
        unverifiedClientIds.push(file.id);
      }
    }
    const authorizedLinkedIds = unverifiedClientIds.length
      ? await this.resolveAuthorizedLinkedFileIds(
          unverifiedClientIds,
          actorUserId,
          visibleProjectSet,
          scopeCache
        )
      : new Set<string>();

    const sourceFiles = rawSourceFiles.filter(
      (file) =>
        hydratedSet.has(file.id) ||
        file.uploadedByUserId === actorUserId ||
        globalScopes.isGlobalSuperAdmin ||
        authorizedLinkedIds.has(file.id)
    );
    if (!sourceFiles.length) return [];

    const authorizedSourceIds = sourceFiles.map((f) => f.id);
    const shaList = [...new Set(sourceFiles.map((f) => f.contentSha256).filter(Boolean))] as string[];
    if (!shaList.length) return [];

    const sourceBySha = new Map<string, { id: string; originalName: string }>();
    for (const file of sourceFiles) {
      if (file.contentSha256 && !sourceBySha.has(file.contentSha256)) {
        sourceBySha.set(file.contentSha256, { id: file.id, originalName: file.originalName });
      }
    }

    const peerFiles = await this.prisma.fileObject.findMany({
      where: {
        contentSha256: { in: shaList },
        id: { notIn: authorizedSourceIds },
        storageStatus: "active"
      },
      select: { id: true, originalName: true, contentSha256: true, createdAt: true },
      take: 100
    });
    if (!peerFiles.length) return [];

    const peerFileIds = peerFiles.map((f) => f.id);
    const peerById = new Map(peerFiles.map((f) => [f.id, f]));

    const [
      paymentExecutions,
      registeredVouchers,
      invoices,
      spotInvoices,
      expenseAttachments,
      expenseExecutions
    ] = await Promise.all([
      this.prisma.paymentExecution.findMany({
        where: { voucherFileId: { in: peerFileIds } },
        select: { id: true, paymentRequestId: true, voucherFileId: true, createdAt: true }
      }),
      this.prisma.registeredPaymentVoucher.findMany({
        where: { fileId: { in: peerFileIds } },
        select: {
          fileId: true,
          createdAt: true,
          execution: { select: { paymentRequestId: true } }
        }
      }),
      this.prisma.invoiceRecord.findMany({
        where: { fileId: { in: peerFileIds }, status: "active" },
        select: {
          id: true,
          fileId: true,
          projectId: true,
          uploadedByUserId: true,
          invoiceNumber: true,
          sourceBusinessType: true,
          sourceBusinessId: true,
          status: true,
          createdAt: true
        }
      }),
      this.prisma.spotProcurementPaymentInvoice.findMany({
        where: { fileId: { in: peerFileIds }, status: "active" },
        select: { id: true, paymentId: true, fileId: true, createdAt: true }
      }),
      this.prisma.expenseClaimAttachment.findMany({
        where: { fileId: { in: peerFileIds }, removedAt: null },
        select: { id: true, expenseClaimId: true, fileId: true, createdAt: true }
      }),
      this.prisma.expenseClaimPaymentExecution.findMany({
        where: {
          OR: [
            { voucherFileId: { in: peerFileIds } },
            { paymentBatch: { voucherFileId: { in: peerFileIds } } }
          ]
        },
        select: {
          id: true,
          expenseClaimId: true,
          voucherFileId: true,
          paymentBatch: { select: { voucherFileId: true } },
          createdAt: true
        }
      })
    ]);

    const paymentRequestIds = [
      ...new Set([
        ...paymentExecutions.map((e) => e.paymentRequestId),
        ...registeredVouchers.map((v) => v.execution.paymentRequestId)
      ])
    ];
    const expenseClaimIds = [
      ...new Set([
        ...expenseAttachments.map((a) => a.expenseClaimId),
        ...expenseExecutions.map((e) => e.expenseClaimId)
      ])
    ];
    const spotPaymentIds = [...new Set(spotInvoices.map((i) => i.paymentId))];

    const [paymentRequests, expenseClaims, spotPayments] = await Promise.all([
      paymentRequestIds.length
        ? this.prisma.paymentRequest.findMany({
            where: { id: { in: paymentRequestIds } },
            select: { id: true, code: true, projectId: true, status: true, abandonedAt: true }
          })
        : [],
      expenseClaimIds.length
        ? this.prisma.expenseClaim.findMany({
            where: { id: { in: expenseClaimIds } },
            select: {
              id: true,
              code: true,
              projectId: true,
              status: true,
              voidedAt: true,
              applicantUserId: true,
              handledByUserId: true,
              generalProcurementId: true,
              spotProcurementId: true,
              linkedProcurementKind: true,
              procurementLinks: {
                where: { isActive: true },
                select: {
                  isActive: true,
                  generalProcurementId: true,
                  spotProcurementId: true
                }
              }
            }
          })
        : [],
      spotPaymentIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: {
              id: true,
              code: true,
              procurementId: true,
              projectId: true,
              status: true,
              invalidatedAt: true,
              handlerUserId: true
            }
          })
        : []
    ]);

    // Enforce per-record RBAC on every single peer entity before emitting any match!
    const [allowedPaymentIds, allowedSpotPaymentIds] = await Promise.all([
      filterReadablePaymentRequestIds(
        this.prisma,
        this.visibility,
        paymentRequests.filter((p) => !p.abandonedAt),
        actorUserId,
        visibleProjectSet,
        scopeCache
      ),
      filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        spotPayments.filter((s) => !s.invalidatedAt),
        actorUserId,
        visibleProjectSet,
        this.spotAccess,
        scopeCache
      )
    ]);

    const allowedClaimIds = new Set<string>();
    for (const claim of expenseClaims) {
      if (claim.voidedAt) continue;
      if (
        await canReadExpenseClaimRecord(
          this.prisma,
          this.visibility,
          claim,
          actorUserId,
          visibleProjectSet,
          scopeCache
        )
      ) {
        allowedClaimIds.add(claim.id);
      }
    }

    const paymentById = new Map(paymentRequests.map((p) => [p.id, p]));
    const claimById = new Map(expenseClaims.map((c) => [c.id, c]));
    const spotPaymentById = new Map(spotPayments.map((s) => [s.id, s]));

    const matches: DuplicateFileHashMatch[] = [];
    const seenKeys = new Set<string>();

    const pushMatch = (
      peerFileId: string,
      businessType: string,
      businessId: string,
      businessCode: string,
      status: string,
      occurredAt: Date,
      kindLabel: string,
      peer?: PeerLinkMetadata
    ) => {
      if (
        this.isExcludedParentChildPeer({
          currentType,
          currentId,
          exclusions,
          peerType: businessType,
          peerId: businessId,
          peer
        })
      ) {
        return;
      }
      if (INACTIVE_RECORD_STATUSES.has(status)) return;
      const peerFile = peerById.get(peerFileId);
      if (!peerFile?.contentSha256) return;
      const source = sourceBySha.get(peerFile.contentSha256);
      if (!source) return;
      const dedupKey = `${businessType}:${businessId}:${peerFile.contentSha256}`;
      if (seenKeys.has(dedupKey)) return;
      seenKeys.add(dedupKey);
      matches.push({
        matchKind: "duplicate_file_sha256",
        fileId: peerFile.id,
        fileName: source.originalName,
        matchedFileName: peerFile.originalName,
        sha256Prefix: peerFile.contentSha256.slice(0, 12),
        businessType,
        businessId,
        businessCode,
        statusLabel: statusLabelOf(status),
        occurredAt: occurredAt.toISOString(),
        reason: `与${kindLabel} ${businessCode} 的文件指纹（SHA-256 ${peerFile.contentSha256.slice(0, 8)}…）完全一致，请核对是否重复上传`
      });
    };

    for (const exec of paymentExecutions) {
      if (!exec.voucherFileId) continue;
      const parent = paymentById.get(exec.paymentRequestId);
      if (!parent || parent.abandonedAt || !allowedPaymentIds.has(parent.id)) continue;
      pushMatch(exec.voucherFileId, "payment_request", parent.id, parent.code, parent.status, exec.createdAt, "付款凭证");
    }

    for (const reg of registeredVouchers) {
      const parent = paymentById.get(reg.execution.paymentRequestId);
      if (!parent || parent.abandonedAt || !allowedPaymentIds.has(parent.id)) continue;
      pushMatch(reg.fileId, "payment_request", parent.id, parent.code, parent.status, reg.createdAt, "付款凭证");
    }

    for (const inv of invoices) {
      const canReadInv = await canReadInvoiceRecord(
        this.prisma,
        this.visibility,
        inv,
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canReadInv) continue;
      pushMatch(
        inv.fileId,
        inv.sourceBusinessType || "invoice_record",
        inv.sourceBusinessId || inv.id,
        inv.invoiceNumber || inv.id.slice(0, 8),
        inv.status,
        inv.createdAt,
        "电子发票"
      );
    }

    for (const spotInv of spotInvoices) {
      const parent = spotPaymentById.get(spotInv.paymentId);
      if (!parent || parent.invalidatedAt || !allowedSpotPaymentIds.has(parent.id)) continue;
      pushMatch(
        spotInv.fileId,
        "spot_procurement_payment",
        parent.id,
        parent.code,
        parent.status,
        spotInv.createdAt,
        "零采发票",
        { code: parent.code, spotProcurementId: parent.procurementId }
      );
    }

    for (const att of expenseAttachments) {
      const parent = claimById.get(att.expenseClaimId);
      if (!parent || parent.voidedAt || !allowedClaimIds.has(parent.id)) continue;
      pushMatch(
        att.fileId,
        "expense_claim",
        parent.id,
        parent.code,
        parent.status,
        att.createdAt,
        "报销票据",
        {
          code: parent.code,
          spotProcurementId: parent.spotProcurementId,
          generalProcurementId: parent.generalProcurementId,
          procurementLinks: parent.procurementLinks
        }
      );
    }

    for (const exec of expenseExecutions) {
      const effectiveFileId = exec.voucherFileId ?? exec.paymentBatch?.voucherFileId ?? null;
      if (!effectiveFileId) continue;
      const parent = claimById.get(exec.expenseClaimId);
      if (!parent || parent.voidedAt || !allowedClaimIds.has(parent.id)) continue;
      pushMatch(
        effectiveFileId,
        "expense_claim",
        parent.id,
        parent.code,
        parent.status,
        exec.createdAt,
        "报销付款凭证",
        {
          code: parent.code,
          spotProcurementId: parent.spotProcurementId,
          generalProcurementId: parent.generalProcurementId,
          procurementLinks: parent.procurementLinks
        }
      );
    }

    return matches.slice(0, 10);
  }

  private async findNearDuplicates30d(params: {
    projectId: string | null;
    counterpartyName: string | null;
    amountCents: bigint | null;
    currentType: string;
    currentId: string | undefined;
    exclusions: DuplicateExclusionContext;
    referenceDate: Date;
    actorUserId: string;
    visibleProjectSet: Set<string>;
    scopeCache: Map<string, ActorRoleScopes>;
  }): Promise<NearDuplicateRecordMatch[]> {
    const {
      projectId,
      counterpartyName,
      amountCents,
      currentType,
      currentId,
      exclusions,
      referenceDate,
      actorUserId,
      visibleProjectSet,
      scopeCache
    } = params;
    const normalizedCounterparty = normalizeCounterpartyName(counterpartyName);
    if (!projectId || !visibleProjectSet.has(projectId) || !normalizedCounterparty || !amountCents || amountCents <= 0n) {
      return [];
    }

    const windowStart = new Date(referenceDate.getTime() - THIRTY_DAYS_MS);
    const windowEnd = new Date(referenceDate.getTime() + THIRTY_DAYS_MS);

    const [paymentRequests, expenseClaims, spotPayments, generalProcurements] = await Promise.all([
      this.prisma.paymentRequest.findMany({
        where: {
          projectId,
          abandonedAt: null,
          status: { notIn: [...INACTIVE_RECORD_STATUSES] },
          createdAt: { gte: windowStart, lte: windowEnd },
          OR: [
            { requestedAmountCents: amountCents },
            { approvedAmountCents: amountCents }
          ]
        },
        select: {
          id: true,
          code: true,
          projectId: true,
          contractId: true,
          status: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          createdAt: true
        },
        take: 25
      }),
      this.prisma.expenseClaim.findMany({
        where: {
          projectId,
          voidedAt: null,
          status: { notIn: [...INACTIVE_RECORD_STATUSES] },
          createdAt: { gte: windowStart, lte: windowEnd },
          requestedAmountCents: amountCents
        },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          applicantUserId: true,
          handledByUserId: true,
          generalProcurementId: true,
          spotProcurementId: true,
          linkedProcurementKind: true,
          procurementLinks: {
            where: { isActive: true },
            select: {
              isActive: true,
              generalProcurementId: true,
              spotProcurementId: true
            }
          },
          payeeNameSnapshot: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true,
          createdAt: true
        },
        take: 25
      }),
      this.prisma.spotProcurementPayment.findMany({
        where: {
          projectId,
          invalidatedAt: null,
          status: { notIn: [...INACTIVE_RECORD_STATUSES] },
          createdAt: { gte: windowStart, lte: windowEnd },
          OR: [
            { settlementAmountCents: amountCents },
            { companyPaymentAmountCents: amountCents }
          ]
        },
        select: {
          id: true,
          code: true,
          procurementId: true,
          projectId: true,
          status: true,
          handlerUserId: true,
          merchantNameSnapshot: true,
          payeeNameSnapshot: true,
          settlementAmountCents: true,
          companyPaymentAmountCents: true,
          createdAt: true
        },
        take: 25
      }),
      this.prisma.generalProcurement.findMany({
        where: {
          projectId,
          status: { notIn: [...INACTIVE_RECORD_STATUSES] },
          createdAt: { gte: windowStart, lte: windowEnd },
          requestedAmountCents: amountCents
        },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          applicantUserId: true,
          requestProtocolVersion: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true,
          createdAt: true
        },
        take: 25
      })
    ]);

    const contractIds = [...new Set(paymentRequests.map((p) => p.contractId).filter(Boolean))] as string[];
    const [contracts, allowedPaymentIds, allowedSpotPaymentIds] = await Promise.all([
      contractIds.length
        ? this.prisma.contract.findMany({
            where: { id: { in: contractIds } },
            select: { id: true, counterparty: true }
          })
        : [],
      filterReadablePaymentRequestIds(
        this.prisma,
        this.visibility,
        paymentRequests.map((p) => ({ id: p.id, projectId: p.projectId ?? projectId, status: p.status })),
        actorUserId,
        visibleProjectSet,
        scopeCache
      ),
      filterReadableSpotPaymentIds(
        this.prisma,
        this.visibility,
        spotPayments.map((s) => ({
          id: s.id,
          projectId: s.projectId ?? projectId,
          status: s.status,
          handlerUserId: s.handlerUserId
        })),
        actorUserId,
        visibleProjectSet,
        this.spotAccess,
        scopeCache
      )
    ]);
    const contractById = new Map(contracts.map((c) => [c.id, c]));

    const matches: NearDuplicateRecordMatch[] = [];
    const amountYuanText = formatMoneyCentsAsYuan(amountCents);

    for (const pr of paymentRequests) {
      if (currentId && pr.id === currentId && (currentType === "payment_request" || currentType === "payment")) continue;
      if (!allowedPaymentIds.has(pr.id)) continue;
      const peerParty = pr.contractId ? contractById.get(pr.contractId)?.counterparty ?? "" : "";
      if (normalizeCounterpartyName(peerParty) !== normalizedCounterparty) continue;
      const daysApart = daysBetween(referenceDate, pr.createdAt);
      matches.push({
        matchKind: "near_duplicate_30d",
        businessType: "payment_request",
        businessId: pr.id,
        businessCode: pr.code,
        counterpartyName: peerParty,
        amountCents: amountCents.toString(),
        statusLabel: statusLabelOf(pr.status),
        occurredAt: pr.createdAt.toISOString(),
        daysApart,
        reason: `近 30 天内同项目、同收款方（${peerParty}）存在同金额（¥${amountYuanText}）付款单 ${pr.code}`
      });
    }

    for (const claim of expenseClaims) {
      if (
        this.isExcludedParentChildPeer({
          currentType,
          currentId,
          exclusions,
          peerType: "expense_claim",
          peerId: claim.id,
          peer: {
            code: claim.code,
            spotProcurementId: claim.spotProcurementId,
            generalProcurementId: claim.generalProcurementId,
            procurementLinks: claim.procurementLinks
          }
        })
      ) {
        continue;
      }
      const canReadClaim = await canReadExpenseClaimRecord(
        this.prisma,
        this.visibility,
        { ...claim, projectId: claim.projectId ?? projectId },
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canReadClaim) continue;
      const peerParty = claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? "";
      if (normalizeCounterpartyName(peerParty) !== normalizedCounterparty) continue;
      const daysApart = daysBetween(referenceDate, claim.createdAt);
      matches.push({
        matchKind: "near_duplicate_30d",
        businessType: "expense_claim",
        businessId: claim.id,
        businessCode: claim.code,
        counterpartyName: peerParty,
        amountCents: amountCents.toString(),
        statusLabel: statusLabelOf(claim.status),
        occurredAt: claim.createdAt.toISOString(),
        daysApart,
        reason: `近 30 天内同项目、同收款方（${peerParty}）存在同金额（¥${amountYuanText}）报销单 ${claim.code}`
      });
    }

    for (const sp of spotPayments) {
      if (
        this.isExcludedParentChildPeer({
          currentType,
          currentId,
          exclusions,
          peerType: "spot_procurement_payment",
          peerId: sp.id,
          peer: {
            code: sp.code,
            spotProcurementId: sp.procurementId
          }
        })
      ) {
        continue;
      }
      if (!allowedSpotPaymentIds.has(sp.id)) continue;
      const peerParty = sp.payeeNameSnapshot ?? sp.merchantNameSnapshot ?? "";
      if (normalizeCounterpartyName(peerParty) !== normalizedCounterparty) continue;
      const daysApart = daysBetween(referenceDate, sp.createdAt);
      matches.push({
        matchKind: "near_duplicate_30d",
        businessType: "spot_procurement_payment",
        businessId: sp.id,
        businessCode: sp.code,
        counterpartyName: peerParty,
        amountCents: amountCents.toString(),
        statusLabel: statusLabelOf(sp.status),
        occurredAt: sp.createdAt.toISOString(),
        daysApart,
        reason: `近 30 天内同项目、同收款方（${peerParty}）存在同金额（¥${amountYuanText}）零采付款单 ${sp.code}`
      });
    }

    for (const gp of generalProcurements) {
      if (
        this.isExcludedParentChildPeer({
          currentType,
          currentId,
          exclusions,
          peerType: "general_procurement",
          peerId: gp.id,
          peer: { code: gp.code }
        })
      ) {
        continue;
      }
      const canReadGp = await canReadGeneralProcurementRecord(
        this.prisma,
        this.visibility,
        { ...gp, projectId: gp.projectId ?? projectId },
        actorUserId,
        visibleProjectSet,
        scopeCache
      );
      if (!canReadGp) continue;
      const peerParty = gp.applicantNameSnapshot ?? "";
      if (normalizeCounterpartyName(peerParty) !== normalizedCounterparty) continue;
      const daysApart = daysBetween(referenceDate, gp.createdAt);
      matches.push({
        matchKind: "near_duplicate_30d",
        businessType: "general_procurement",
        businessId: gp.id,
        businessCode: gp.code,
        counterpartyName: peerParty,
        amountCents: amountCents.toString(),
        statusLabel: GENERAL_PROCUREMENT_STATUS_LABELS[gp.status] ?? statusLabelOf(gp.status),
        occurredAt: gp.createdAt.toISOString(),
        daysApart,
        reason: `近 30 天内同项目、同申请方（${peerParty}）存在同金额（¥${amountYuanText}）综合采购单 ${gp.code}`
      });
    }

    matches.sort((a, b) => a.daysApart - b.daysApart);
    return matches.slice(0, 10);
  }
}
