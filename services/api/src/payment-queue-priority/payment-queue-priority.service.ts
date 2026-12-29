import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { invalidateMeReadCache } from "../me/me-read-cache";
import {
  PAYMENT_QUEUE_PRIORITIES,
  PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES,
  type PaymentQueuePriorityBusinessType,
  type PaymentQueuePriorityLevel,
  type SetPaymentQueuePriorityDto
} from "./payment-queue-priority.dto";

type TxLike = Prisma.TransactionClient | PrismaService;

const FULL_PRIORITY_GLOBAL_ROLES = new Set([
  "finance_staff",
  "finance_director",
  "chairman",
  "general_manager"
]);

export interface PaymentQueuePriorityReadInfo {
  priority: PaymentQueuePriorityLevel;
  note: string | null;
  updatedAt: string;
  updatedByName: string | null;
}

export function paymentQueuePriorityKey(
  businessType: string,
  businessId: string
): string {
  return `${businessType}:${businessId}`;
}

export function normalizePaymentQueueBusinessType(
  raw: string | null | undefined
): PaymentQueuePriorityBusinessType | null {
  if (!raw) return null;
  if (raw === "spot_payment") return "spot_procurement_payment";
  if (raw === "payment") return "payment_request";
  if (
    (PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES as readonly string[]).includes(raw)
  ) {
    return raw as PaymentQueuePriorityBusinessType;
  }
  return null;
}

export function paymentQueuePriorityRank(
  priority: string | null | undefined
): number {
  if (priority === "urgent") return 0;
  if (priority === "deferred") return 2;
  return 1;
}

interface PayableTargetResolution {
  businessType: PaymentQueuePriorityBusinessType;
  businessId: string;
  projectId: string | null;
  code: string;
  isPublicCashEligible: boolean;
}

export async function loadPaymentQueuePrioritiesMap(
  tx: TxLike,
  targets: ReadonlyArray<{
    businessType: PaymentQueuePriorityBusinessType;
    businessId: string;
  }>
): Promise<Map<string, PaymentQueuePriorityReadInfo>> {
  const result = new Map<string, PaymentQueuePriorityReadInfo>();
  if (!targets.length) return result;
  const delegate = (
    tx as unknown as {
      paymentQueuePriority?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            businessType: string;
            businessId: string;
            priority: string;
            note: string | null;
            updatedAt: Date;
            updatedBy?: { name: string } | null;
          }>
        >;
      };
    }
  ).paymentQueuePriority;
  if (typeof delegate?.findMany !== "function") return result;

  const idsByType = new Map<PaymentQueuePriorityBusinessType, Set<string>>();
  for (const target of targets) {
    const id = target.businessId?.trim();
    if (!id) continue;
    let bucket = idsByType.get(target.businessType);
    if (!bucket) {
      bucket = new Set();
      idsByType.set(target.businessType, bucket);
    }
    bucket.add(id);
  }
  if (!idsByType.size) return result;

  const orClauses = [...idsByType.entries()].map(([businessType, ids]) => ({
    businessType,
    businessId: { in: [...ids] }
  }));

  const rows = await delegate.findMany({
    where: { OR: orClauses },
    select: {
      businessType: true,
      businessId: true,
      priority: true,
      note: true,
      updatedAt: true,
      updatedBy: { select: { name: true } }
    }
  });

  for (const row of rows) {
    const level: PaymentQueuePriorityLevel = (
      PAYMENT_QUEUE_PRIORITIES as readonly string[]
    ).includes(row.priority)
      ? (row.priority as PaymentQueuePriorityLevel)
      : "normal";
    result.set(paymentQueuePriorityKey(row.businessType, row.businessId), {
      priority: level,
      note: row.note?.trim() || null,
      updatedAt: row.updatedAt.toISOString(),
      updatedByName: row.updatedBy?.name?.trim() || null
    });
  }
  return result;
}

export async function loadActorGlobalRoleKeys(
  tx: TxLike,
  actorUserId: string
): Promise<string[]> {
  if (typeof tx.userPosition?.findMany !== "function") return [];
  const assignments =
    (await tx.userPosition.findMany({
      where: { userId: actorUserId, projectId: null },
      select: { positionId: true }
    })) ?? [];
  const positionIds = [
    ...new Set(
      assignments
        .map((row) => row?.positionId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  ];
  if (!positionIds.length || typeof tx.position?.findMany !== "function") {
    return [];
  }
  const positions =
    (await tx.position.findMany({
      where: { id: { in: positionIds } },
      select: { key: true }
    })) ?? [];
  return positions
    .map((pos) => pos?.key)
    .filter((key): key is string => typeof key === "string" && key.length > 0);
}

export function canActorManagePaymentQueuePriority(options: {
  projectId: string | null;
  isPublicCashEligible: boolean;
  globalRoles?: readonly string[];
  projectRoles?: readonly string[];
}): boolean {
  const globalRoles = options.globalRoles ?? [];
  if (globalRoles.some((role) => FULL_PRIORITY_GLOBAL_ROLES.has(role))) {
    return true;
  }
  if (
    options.isPublicCashEligible &&
    globalRoles.includes("comprehensive_director")
  ) {
    return true;
  }
  if (
    options.projectId &&
    (options.projectRoles ?? []).includes("finance_staff")
  ) {
    return true;
  }
  return false;
}

@Injectable()
export class PaymentQueuePriorityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly visibility: ProjectVisibilityService
  ) {}

  async getCapability(
    actorUserId: string,
    businessType: PaymentQueuePriorityBusinessType,
    businessId: string
  ): Promise<{ canEdit: boolean }> {
    const trimmedId = typeof businessId === "string" ? businessId.trim() : "";
    if (
      !trimmedId ||
      !(PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES as readonly string[]).includes(
        businessType
      )
    ) {
      return { canEdit: false };
    }
    return this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { isActive: true }
      });
      if (!actor?.isActive) return { canEdit: false };
      let target: PayableTargetResolution;
      try {
        target = await this.resolvePayableTarget(tx, businessType, trimmedId);
      } catch {
        return { canEdit: false };
      }
      const globalRoles = await loadActorGlobalRoleKeys(tx, actorUserId);
      let projectRoles: string[] = [];
      if (target.projectId) {
        const scopes = await this.visibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          target.projectId
        );
        projectRoles = [...scopes.projectRoleKeys];
      }
      return {
        canEdit: canActorManagePaymentQueuePriority({
          projectId: target.projectId,
          isPublicCashEligible: target.isPublicCashEligible,
          globalRoles,
          projectRoles
        })
      };
    });
  }

  async setPriority(actorUserId: string, input: SetPaymentQueuePriorityDto) {
    const businessType = input?.businessType;
    if (
      !businessType ||
      !(PAYMENT_QUEUE_PRIORITY_BUSINESS_TYPES as readonly string[]).includes(
        businessType
      )
    ) {
      throw new BadRequestException("不支持为该业务类型设置待付款优先级");
    }
    const businessId =
      typeof input?.businessId === "string" ? input.businessId.trim() : "";
    if (!businessId) {
      throw new BadRequestException("缺少业务单据标识");
    }
    const priority = input?.priority;
    if (
      !priority ||
      !(PAYMENT_QUEUE_PRIORITIES as readonly string[]).includes(priority)
    ) {
      throw new BadRequestException(
        "待付款优先级仅支持优先付（urgent）、正常（normal）或可暂缓（deferred）"
      );
    }
    const note =
      typeof input?.note === "string" && input.note.trim()
        ? input.note.trim()
        : null;
    if (note && note.length > 200) {
      throw new BadRequestException("优先级备注最多两百字");
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { id: true, name: true, isActive: true }
      });
      if (!actor?.isActive) {
        throw new ForbiddenException("当前账号不存在或已停用");
      }

      const target = await this.resolvePayableTarget(
        tx,
        businessType,
        businessId
      );

      const globalRoles = await loadActorGlobalRoleKeys(tx, actorUserId);

      let projectRoles: string[] = [];
      if (target.projectId) {
        const scopes = await this.visibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          target.projectId
        );
        projectRoles = [...scopes.projectRoleKeys];
      }

      const allowed = canActorManagePaymentQueuePriority({
        projectId: target.projectId,
        isPublicCashEligible: target.isPublicCashEligible,
        globalRoles,
        projectRoles
      });
      if (!allowed) {
        throw new ForbiddenException(
          "仅出纳、财务主管、公共现金保管人（限公共现金单）及董事长/总经理可以调整待付款优先级"
        );
      }

      const existing = await tx.paymentQueuePriority.findUnique({
        where: {
          businessType_businessId: {
            businessType: target.businessType,
            businessId: target.businessId
          }
        }
      });
      const previousPriority = existing?.priority ?? "normal";
      const now = new Date();

      let updatedAt = now;
      if (priority === "normal" && note === null) {
        if (existing) {
          await tx.paymentQueuePriority.delete({ where: { id: existing.id } });
        }
      } else {
        const saved = await tx.paymentQueuePriority.upsert({
          where: {
            businessType_businessId: {
              businessType: target.businessType,
              businessId: target.businessId
            }
          },
          create: {
            id: randomUUID(),
            businessType: target.businessType,
            businessId: target.businessId,
            priority,
            note,
            updatedByUserId: actorUserId
          },
          update: {
            priority,
            note,
            updatedByUserId: actorUserId
          }
        });
        updatedAt = saved.updatedAt;
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_queue_priority.set",
        businessType: target.businessType,
        businessId: target.businessId,
        metadata: {
          code: target.code,
          priority,
          previousPriority,
          note
        }
      });

      return {
        businessType: target.businessType,
        businessId: target.businessId,
        priority,
        note,
        updatedAt: updatedAt.toISOString(),
        updatedByName: actor.name
      };
    });

    invalidateMeReadCache();
    return result;
  }

  private async resolvePayableTarget(
    tx: Prisma.TransactionClient,
    businessType: PaymentQueuePriorityBusinessType,
    businessId: string
  ): Promise<PayableTargetResolution> {
    if (businessType === "payment_request") {
      const row = await tx.paymentRequest.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          paymentSubjectType: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          remainingWithdrawnCents: true
        }
      });
      if (!row) throw new NotFoundException("付款申请不存在");
      const remaining =
        row.approvedAmountCents !== null && row.remainingWithdrawnCents == null
          ? row.approvedAmountCents - row.paidAmountCents
          : 0n;
      if (
        !["approved_pending_payment", "partially_paid"].includes(row.status) ||
        row.remainingWithdrawnCents != null ||
        remaining <= 0n
      ) {
        throw new ConflictException("仅已审批待付或部分支付中的单据可以设置付款优先级");
      }
      return {
        businessType,
        businessId: row.id,
        projectId: row.projectId,
        code: row.code,
        isPublicCashEligible: false
      };
    }

    if (businessType === "expense_claim") {
      const row = await tx.expenseClaim.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          projectId: true,
          claimType: true,
          status: true,
          requestedAmountCents: true,
          companyPayableAmountCents: true,
          fundedAmountCents: true,
          voidedRemainingAmountCents: true,
          paymentSubject: true,
          loanFundingChannel: true
        }
      });
      if (!row) throw new NotFoundException("费用申请不存在");
      const payableStatuses =
        row.claimType === "loan"
          ? ["approved_pending_disbursement", "partially_disbursed"]
          : ["approved_pending_payment", "partially_paid"];
      const remaining =
        row.claimType === "loan"
          ? row.requestedAmountCents -
            row.voidedRemainingAmountCents -
            row.fundedAmountCents
          : row.companyPayableAmountCents - row.fundedAmountCents;
      if (!payableStatuses.includes(row.status) || remaining <= 0n) {
        throw new ConflictException("仅已审批待付或部分支付中的费用单可以设置付款优先级");
      }
      const isPublicCash =
        row.claimType === "loan"
          ? row.loanFundingChannel === "public_cash"
          : row.paymentSubject === "public_cash";
      return {
        businessType,
        businessId: row.id,
        projectId: row.projectId,
        code: row.code,
        isPublicCashEligible: isPublicCash
      };
    }

    if (businessType === "spot_procurement_payment") {
      const row = await tx.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          invalidatedAt: true,
          companyPaymentAmountCents: true,
          canceledCompanyPaymentAmountCents: true,
          paidAmountCents: true,
          payerAccountKind: true
        }
      });
      if (!row) throw new NotFoundException("零星材料付款申请不存在");
      const remaining =
        row.companyPaymentAmountCents -
        row.canceledCompanyPaymentAmountCents -
        row.paidAmountCents;
      if (
        row.invalidatedAt ||
        !["approved_pending_payment", "partially_paid"].includes(row.status) ||
        remaining <= 0n
      ) {
        throw new ConflictException("仅已审批待付或部分支付中的零星材料付款单可以设置付款优先级");
      }
      return {
        businessType,
        businessId: row.id,
        projectId: row.projectId,
        code: row.code,
        isPublicCashEligible: row.payerAccountKind === "public_cash"
      };
    }

    if (businessType === "temporary_contract_advance") {
      const row = await tx.temporaryContractAdvance.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          voidedRemainingAmountCents: true
        }
      });
      if (!row) throw new NotFoundException("待补合同暂付款不存在");
      const remaining =
        row.approvedAmountCents !== null
          ? row.approvedAmountCents -
            row.voidedRemainingAmountCents -
            row.paidAmountCents
          : 0n;
      if (
        !["approved_pending_payment", "partially_paid"].includes(row.status) ||
        remaining <= 0n
      ) {
        throw new ConflictException("仅已审批待付或部分支付中的待补合同暂付款可以设置付款优先级");
      }
      return {
        businessType,
        businessId: row.id,
        projectId: row.projectId,
        code: row.code,
        isPublicCashEligible: false
      };
    }

    if (businessType === "company_transfer") {
      const row = await tx.companyTransfer.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          code: true,
          sourceProjectId: true,
          protocolVersion: true,
          status: true,
          amountCents: true,
          voidedRemainingAmountCents: true,
          registeredExecutions: {
            where: { status: "confirmed" },
            select: { amountCents: true }
          }
        }
      });
      if (!row) throw new NotFoundException("公司互转申请不存在");
      const confirmed = row.registeredExecutions.reduce(
        (sum, item) => sum + item.amountCents,
        0n
      );
      const remaining =
        row.amountCents - row.voidedRemainingAmountCents - confirmed;
      if (row.protocolVersion !== 2 || row.status !== "approved" || remaining <= 0n) {
        throw new ConflictException("仅已审批待转出的公司互转单可以设置付款优先级");
      }
      return {
        businessType,
        businessId: row.id,
        projectId: row.sourceProjectId,
        code: row.code,
        isPublicCashEligible: false
      };
    }

    if (businessType === "registered_principal_return") {
      const row = await tx.registeredPrincipalReturnApplication.findUnique({
        where: { id: businessId },
        select: {
          id: true,
          sourceKind: true,
          sourceId: true,
          projectId: true,
          status: true,
          approvedYuan: true,
          paidYuan: true
        }
      });
      if (!row) throw new NotFoundException("垫资本金归还申请不存在");
      const remainingPositive =
        row.approvedYuan !== null && row.approvedYuan.gt(row.paidYuan);
      if (
        !["approved", "partially_paid"].includes(row.status) ||
        !remainingPositive
      ) {
        throw new ConflictException("仅已审批待归还的本金归还申请可以设置付款优先级");
      }
      let isPublicCash = false;
      if (
        row.sourceKind === "advance_receipt" &&
        typeof tx.registeredFundAdvanceReceipt?.findUnique === "function"
      ) {
        const receipt = await tx.registeredFundAdvanceReceipt.findUnique({
          where: { id: row.sourceId },
          select: { account: { select: { kind: true } } }
        });
        isPublicCash = receipt?.account?.kind === "public_cash";
      } else if (
        row.sourceKind === "payment_advance" &&
        typeof tx.registeredPaymentProjectAdvance?.findUnique === "function"
      ) {
        const advance = await tx.registeredPaymentProjectAdvance.findUnique({
          where: { executionId: row.sourceId },
          select: { account: { select: { kind: true } } }
        });
        isPublicCash = advance?.account?.kind === "public_cash";
      }
      return {
        businessType,
        businessId: row.id,
        projectId: row.projectId,
        code: row.id,
        isPublicCashEligible: isPublicCash
      };
    }

    // outbound_loan
    const row = await tx.outboundLoan.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        code: true,
        entryMode: true,
        projectId: true,
        status: true,
        preferredFundingChannel: true,
        amountYuan: true,
        disbursedYuan: true,
        voidedRemainingYuan: true
      }
    });
    if (!row) throw new NotFoundException("对外出借申请不存在");
    const remainingPositive = row.amountYuan
      .minus(row.voidedRemainingYuan ?? 0)
      .gt(row.disbursedYuan);
    if (
      row.entryMode !== "approval" ||
      !["approved_pending_disbursement", "partially_disbursed"].includes(
        row.status
      ) ||
      !remainingPositive
    ) {
      throw new ConflictException("仅已审批待放款的对外出借申请可以设置付款优先级");
    }
    return {
      businessType,
      businessId: row.id,
      projectId: row.projectId,
      code: row.code,
      isPublicCashEligible: row.preferredFundingChannel === "public_cash"
    };
  }
}
