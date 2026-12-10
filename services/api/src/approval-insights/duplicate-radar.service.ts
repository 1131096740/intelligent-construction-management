import { Injectable } from "@nestjs/common";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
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
  approval_pending: "审批中",
  in_approval: "审批中",
  approved_pending_payment: "待财务付款",
  approved_pending_archive: "待归档",
  approved_pending_procurement: "已批准待采购",
  partially_paid: "部分已付",
  paid: "已付清",
  effective: "已生效",
  archived: "已归档",
  closed: "已办结",
  returned: "已退回",
  returned_to_applicant: "已退回",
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
  return STATUS_LABELS[status] ?? status;
}

function daysBetween(a: Date, b: Date): number {
  return Math.max(0, Math.round(Math.abs(a.getTime() - b.getTime()) / (24 * 60 * 60 * 1000)));
}

@Injectable()
export class DuplicateRadarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService
  ) {}

  async check(actorUserId: string, input: DuplicateRadarQueryInput): Promise<DuplicateRadarResult> {
    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    const visibleProjectSet = new Set(visibleProjectIds);

    const normalizedType = (input.businessType ?? "").trim().toLowerCase();
    const currentId = input.businessId?.trim() || undefined;
    const referenceDate = input.referenceDate ?? new Date();

    // Auto-collect context (projectId, counterpartyName, amountCents, fileIds) if businessType+businessId provided
    let projectId = input.projectId?.trim() || null;
    let counterpartyName = input.counterpartyName?.trim() || null;
    let amountCents = parseOptionalBigInt(input.amountCents);
    const fileIdSet = new Set(
      (input.fileIds ?? []).map((id) => id.trim()).filter(Boolean)
    );

    if (normalizedType && currentId) {
      const hydrated = await this.hydrateRecordContext(normalizedType, currentId, visibleProjectSet, actorUserId);
      if (hydrated) {
        projectId = projectId ?? hydrated.projectId;
        counterpartyName = counterpartyName ?? hydrated.counterpartyName;
        amountCents = amountCents ?? hydrated.amountCents;
        for (const fid of hydrated.fileIds) {
          fileIdSet.add(fid);
        }
      }
    }

    const [fileHashMatches, nearDuplicateMatches] = await Promise.all([
      this.findDuplicateFileHashes([...fileIdSet], normalizedType, currentId, visibleProjectSet),
      this.findNearDuplicates30d({
        projectId,
        counterpartyName,
        amountCents,
        currentType: normalizedType,
        currentId,
        referenceDate,
        visibleProjectSet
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
    actorUserId: string
  ): Promise<{
    projectId: string | null;
    counterpartyName: string | null;
    amountCents: bigint | null;
    fileIds: string[];
  } | null> {
    if (businessType === "payment_request" || businessType === "payment") {
      const payment = await this.prisma.paymentRequest.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          requestedAmountCents: true,
          approvedAmountCents: true
        }
      });
      if (!payment || !visibleProjectSet.has(payment.projectId)) return null;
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
        projectId: payment.projectId,
        counterpartyName: contract?.counterparty ?? null,
        amountCents: payment.approvedAmountCents ?? payment.requestedAmountCents,
        fileIds
      };
    }

    if (businessType === "expense_claim") {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          applicantUserId: true,
          handledByUserId: true,
          payeeNameSnapshot: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true
        }
      });
      if (!claim) return null;
      if (claim.projectId && !visibleProjectSet.has(claim.projectId)) return null;
      if (!claim.projectId && claim.applicantUserId !== actorUserId && claim.handledByUserId !== actorUserId && visibleProjectSet.size === 0) {
        return null;
      }
      const [attachments, executions] = await Promise.all([
        this.prisma.expenseClaimAttachment.findMany({
          where: { expenseClaimId: claim.id, removedAt: null },
          select: { fileId: true }
        }),
        this.prisma.expenseClaimPaymentExecution.findMany({
          where: { expenseClaimId: claim.id },
          select: { voucherFileId: true }
        })
      ]);
      return {
        projectId: claim.projectId,
        counterpartyName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot ?? null,
        amountCents: claim.requestedAmountCents,
        fileIds: [
          ...attachments.map((a) => a.fileId),
          ...executions.map((e) => e.voucherFileId)
        ]
      };
    }

    if (businessType === "spot_procurement") {
      const procurement = await this.prisma.spotProcurement.findUnique({
        where: { id: businessId },
        select: { id: true, projectId: true, supplierNameSnapshot: true, approvedAmountCents: true }
      });
      if (!procurement || !visibleProjectSet.has(procurement.projectId)) return null;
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
      return {
        projectId: procurement.projectId,
        counterpartyName: firstPayment?.payeeNameSnapshot ?? firstPayment?.merchantNameSnapshot ?? procurement.supplierNameSnapshot ?? null,
        amountCents: firstPayment?.settlementAmountCents ?? firstPayment?.companyPaymentAmountCents ?? procurement.approvedAmountCents ?? null,
        fileIds: invoices.map((inv) => inv.fileId)
      };
    }

    if (businessType === "spot_procurement_payment") {
      const payment = await this.prisma.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          projectId: true,
          merchantNameSnapshot: true,
          payeeNameSnapshot: true,
          settlementAmountCents: true,
          companyPaymentAmountCents: true
        }
      });
      if (!payment || !visibleProjectSet.has(payment.projectId)) return null;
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
      return {
        projectId: payment.projectId,
        counterpartyName: payment.payeeNameSnapshot ?? payment.merchantNameSnapshot ?? null,
        amountCents: payment.settlementAmountCents > 0n ? payment.settlementAmountCents : payment.companyPaymentAmountCents,
        fileIds: [...invoices.map((i) => i.fileId), ...vouchers.map((v) => v.fileId)]
      };
    }

    if (businessType === "general_procurement") {
      const proc = await this.prisma.generalProcurement.findUnique({
        where: { id: businessId },
        select: { id: true, projectId: true, applicantNameSnapshot: true, requestedAmountCents: true, archiveFileId: true }
      });
      if (!proc) return null;
      if (proc.projectId && !visibleProjectSet.has(proc.projectId)) return null;
      return {
        projectId: proc.projectId,
        counterpartyName: proc.applicantNameSnapshot,
        amountCents: proc.requestedAmountCents,
        fileIds: proc.archiveFileId ? [proc.archiveFileId] : []
      };
    }

    return null;
  }

  private async findDuplicateFileHashes(
    sourceFileIds: string[],
    currentType: string,
    currentId: string | undefined,
    visibleProjectSet: Set<string>
  ): Promise<DuplicateFileHashMatch[]> {
    if (!sourceFileIds.length) return [];

    const sourceFiles = await this.prisma.fileObject.findMany({
      where: {
        id: { in: sourceFileIds },
        storageStatus: "active",
        contentSha256: { not: null }
      },
      select: { id: true, originalName: true, contentSha256: true }
    });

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
        id: { notIn: sourceFileIds },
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
        where: { voucherFileId: { in: peerFileIds } },
        select: { id: true, expenseClaimId: true, voucherFileId: true, createdAt: true }
      })
    ]);

    // Hydrate parent business codes + visibility in batch (zero N+1)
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
            select: { id: true, code: true, projectId: true, status: true, voidedAt: true }
          })
        : [],
      spotPaymentIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: { id: true, code: true, projectId: true, status: true, invalidatedAt: true }
          })
        : []
    ]);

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
      kindLabel: string
    ) => {
      if (currentId && businessId === currentId && (businessType === currentType || (currentType === "payment" && businessType === "payment_request"))) {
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
      if (!parent || parent.abandonedAt || !visibleProjectSet.has(parent.projectId)) continue;
      pushMatch(exec.voucherFileId, "payment_request", parent.id, parent.code, parent.status, exec.createdAt, "付款凭证");
    }

    for (const reg of registeredVouchers) {
      const parent = paymentById.get(reg.execution.paymentRequestId);
      if (!parent || parent.abandonedAt || !visibleProjectSet.has(parent.projectId)) continue;
      pushMatch(reg.fileId, "payment_request", parent.id, parent.code, parent.status, reg.createdAt, "付款凭证");
    }

    for (const inv of invoices) {
      if (inv.projectId && !visibleProjectSet.has(inv.projectId)) continue;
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
      if (!parent || parent.invalidatedAt || !visibleProjectSet.has(parent.projectId)) continue;
      pushMatch(spotInv.fileId, "spot_procurement_payment", parent.id, parent.code, parent.status, spotInv.createdAt, "零采发票");
    }

    for (const att of expenseAttachments) {
      const parent = claimById.get(att.expenseClaimId);
      if (!parent || parent.voidedAt) continue;
      if (parent.projectId && !visibleProjectSet.has(parent.projectId)) continue;
      pushMatch(att.fileId, "expense_claim", parent.id, parent.code, parent.status, att.createdAt, "报销票据");
    }

    for (const exec of expenseExecutions) {
      const parent = claimById.get(exec.expenseClaimId);
      if (!parent || parent.voidedAt) continue;
      if (parent.projectId && !visibleProjectSet.has(parent.projectId)) continue;
      pushMatch(exec.voucherFileId, "expense_claim", parent.id, parent.code, parent.status, exec.createdAt, "报销付款凭证");
    }

    return matches.slice(0, 10);
  }

  private async findNearDuplicates30d(params: {
    projectId: string | null;
    counterpartyName: string | null;
    amountCents: bigint | null;
    currentType: string;
    currentId: string | undefined;
    referenceDate: Date;
    visibleProjectSet: Set<string>;
  }): Promise<NearDuplicateRecordMatch[]> {
    const { projectId, counterpartyName, amountCents, currentType, currentId, referenceDate, visibleProjectSet } = params;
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
          status: true,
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
          status: true,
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
          status: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true,
          createdAt: true
        },
        take: 25
      })
    ]);

    const contractIds = [...new Set(paymentRequests.map((p) => p.contractId).filter(Boolean))] as string[];
    const contracts = contractIds.length
      ? await this.prisma.contract.findMany({
          where: { id: { in: contractIds } },
          select: { id: true, counterparty: true }
        })
      : [];
    const contractById = new Map(contracts.map((c) => [c.id, c]));

    const matches: NearDuplicateRecordMatch[] = [];
    const amountYuanText = formatMoneyCentsAsYuan(amountCents);

    for (const pr of paymentRequests) {
      if (currentId && pr.id === currentId && (currentType === "payment_request" || currentType === "payment")) continue;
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
      if (currentId && claim.id === currentId && currentType === "expense_claim") continue;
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
      if (currentId && sp.id === currentId && currentType === "spot_procurement_payment") continue;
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
      if (currentId && gp.id === currentId && currentType === "general_procurement") continue;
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
        statusLabel: statusLabelOf(gp.status),
        occurredAt: gp.createdAt.toISOString(),
        daysApart,
        reason: `近 30 天内同项目、同申请方（${peerParty}）存在同金额（¥${amountYuanText}）综合采购单 ${gp.code}`
      });
    }

    matches.sort((a, b) => a.daysApart - b.daysApart);
    return matches.slice(0, 10);
  }
}
