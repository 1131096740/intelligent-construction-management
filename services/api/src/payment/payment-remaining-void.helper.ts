import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuditService } from "../audit/audit.service";
import { invalidateMeReadCache } from "../me/me-read-cache";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import type { PaymentQueuePriorityBusinessType } from "../payment-queue-priority/payment-queue-priority.dto";
import { loadActorGlobalRoleKeys } from "../payment-queue-priority/payment-queue-priority.service";

export type VoidRemainingChannel = "company" | "public_cash" | "any";

export const PAYMENT_DUTY_OUTBOX_NOTICE_KINDS_BY_BUSINESS_TYPE: Readonly<
  Record<PaymentQueuePriorityBusinessType, readonly string[]>
> = {
  payment_request: ["registered_payment_execution_notification_v1"],
  expense_claim: ["expense_claim_funding_duty_notification"],
  spot_procurement_payment: ["spot_payment_execution_duty_notification"],
  temporary_contract_advance: ["temporary_contract_advance_duty_notification"],
  company_transfer: ["company_transfer_cash_duty_notification"],
  registered_principal_return: [
    "principal_return_duty_notification",
    "fund_principal_return_duty_notification"
  ],
  outbound_loan: [
    "outbound_loan_disbursement_duty_notification",
    "outbound_loan_funding_duty_notification"
  ]
};

export function validateVoidRemainingInputs(input: {
  reason?: string | null;
  confirmationPassword?: string | null;
}): { reason: string; confirmationPassword: string } {
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 2 || reason.length > 500) {
    throw new BadRequestException("请填写作废原因（2-500字）");
  }
  const confirmationPassword =
    typeof input?.confirmationPassword === "string"
      ? input.confirmationPassword.trim()
      : "";
  if (!confirmationPassword) {
    throw new BadRequestException("作废待付金额必须输入本人当前登录密码二次确认");
  }
  return { reason, confirmationPassword };
}

export async function assertVoidRemainingAuthority(
  tx: Prisma.TransactionClient,
  options: {
    actorUserId: string;
    channel: VoidRemainingChannel;
    globalRoles?: readonly string[];
    projectRoles?: readonly string[];
  }
): Promise<{ globalRoles: string[]; projectRoles: string[] }> {
  if (typeof tx.user?.findUnique === "function") {
    const actor = await tx.user.findUnique({
      where: { id: options.actorUserId },
      select: { isActive: true }
    });
    if (actor && !actor.isActive) {
      throw new ForbiddenException("当前账号不存在或已停用");
    }
  }

  let globalRoles = options.globalRoles ? [...options.globalRoles] : [];
  if (!options.globalRoles) {
    globalRoles = await loadActorGlobalRoleKeys(tx, options.actorUserId);
  }
  const projectRoles = options.projectRoles ? [...options.projectRoles] : [];

  const isFinanceDirector = globalRoles.includes("finance_director");
  const isCashier =
    globalRoles.includes("finance_staff") ||
    projectRoles.includes("finance_staff");
  const isPublicCashCustodian = globalRoles.includes("comprehensive_director");

  let allowed = false;
  if (options.channel === "company") {
    allowed = isCashier || isFinanceDirector;
  } else if (options.channel === "public_cash") {
    allowed = isPublicCashCustodian || isFinanceDirector;
  } else {
    allowed = isCashier || isPublicCashCustodian || isFinanceDirector;
  }

  if (!allowed) {
    const message =
      options.channel === "public_cash"
        ? "只有公共现金保管人（综合部主管）或财务主管可以作废该公共现金待付申请单的剩余金额"
        : options.channel === "company"
          ? "只有出纳或财务主管可以作废该待付申请单的剩余金额"
          : "只有出纳、公共现金保管人或财务主管可以作废该待付申请单的剩余金额";
    throw new ForbiddenException(message);
  }

  return { globalRoles, projectRoles };
}

export async function finalizeVoidRemainingSideEffects(
  tx: Prisma.TransactionClient,
  params: {
    audit: AuditService;
    actorUserId: string;
    domainAction: string;
    businessType: PaymentQueuePriorityBusinessType;
    businessId: string;
    code: string;
    projectId?: string | null;
    originalApprovedCents: bigint;
    paidCents: bigint;
    voidedRemainingCents: bigint;
    reason: string;
    applicantUserId?: string | null;
    outboxBusinessId?: string | null;
    extraMetadata?: Record<string, unknown>;
  }
): Promise<void> {
  const isFullUnpaidVoid = params.paidCents === 0n;
  let financeDirectorIds: string[] = [];
  if (
    typeof tx.position?.findMany === "function" &&
    typeof tx.userPosition?.findMany === "function"
  ) {
    const directorPositions =
      (await tx.position.findMany({
        where: { key: "finance_director" },
        select: { id: true }
      })) ?? [];
    const directorPositionIds = directorPositions
      .map((row) => row?.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    if (directorPositionIds.length > 0) {
      const assignments =
        (await tx.userPosition.findMany({
          where: {
            projectId: null,
            positionId: { in: directorPositionIds }
          },
          select: { userId: true }
        })) ?? [];
      const candidateUserIds = [
        ...new Set(
          assignments
            .map((row) => row?.userId)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        )
      ];
      if (candidateUserIds.length > 0 && typeof tx.user?.findMany === "function") {
        const activeUsers =
          (await tx.user.findMany({
            where: { id: { in: candidateUserIds }, isActive: true },
            select: { id: true }
          })) ?? [];
        financeDirectorIds = activeUsers
          .map((u) => u?.id)
          .filter((id): id is string => typeof id === "string" && id.length > 0);
      } else {
        financeDirectorIds = candidateUserIds;
      }
    }
  }

  const notifyUserIds = [
    ...new Set(
      [params.applicantUserId ?? null, ...financeDirectorIds].filter(
        (id): id is string =>
          typeof id === "string" && id.length > 0 && id !== params.actorUserId
      )
    )
  ];

  const voidedYuanText = formatMoneyCentsAsPlainYuan(params.voidedRemainingCents);
  const paidYuanText = formatMoneyCentsAsPlainYuan(params.paidCents);
  const noticeTitle = isFullUnpaidVoid
    ? `待付申请单已整单作废（${params.code}）`
    : `待付申请单已按实结清并作废剩余（${params.code}）`;
  const noticeSummary = isFullUnpaidVoid
    ? `作废未付金额 ¥${voidedYuanText}；原因：${params.reason}`
    : `已实付 ¥${paidYuanText}，作废剩余未付 ¥${voidedYuanText}；原因：${params.reason}`;

  const baseMetadata = {
    code: params.code,
    projectId: params.projectId ?? null,
    originalApprovedCents: params.originalApprovedCents.toString(),
    paidCents: params.paidCents.toString(),
    voidedRemainingCents: params.voidedRemainingCents.toString(),
    isFullUnpaidVoid,
    reason: params.reason,
    notifyUserIds,
    noticeTitle,
    noticeSummary,
    ...(params.extraMetadata ?? {})
  };

  await params.audit.record(tx, {
    actorUserId: params.actorUserId,
    action: params.domainAction,
    businessType: params.businessType,
    businessId: params.businessId,
    metadata: baseMetadata
  });

  if (params.domainAction !== "payment.remaining_voided") {
    await params.audit.record(tx, {
      actorUserId: params.actorUserId,
      action: "payment.remaining_voided",
      businessType: params.businessType,
      businessId: params.businessId,
      metadata: baseMetadata
    });
  }

  // Clean up any stale queue priority record
  const priorityDelegate = (
    tx as unknown as {
      paymentQueuePriority?: { deleteMany?: (args: Record<string, unknown>) => Promise<unknown> };
    }
  ).paymentQueuePriority;
  if (typeof priorityDelegate?.deleteMany === "function") {
    await priorityDelegate.deleteMany({
      where: {
        businessType: params.businessType,
        businessId: params.businessId
      }
    });
  }

  // Cancel any pending payment-duty SMS notifications for this document
  const outboxDelegate = (
    tx as unknown as {
      dutyNotificationOutbox?: { updateMany?: (args: Record<string, unknown>) => Promise<unknown> };
    }
  ).dutyNotificationOutbox;
  const paymentDutyNoticeKinds =
    PAYMENT_DUTY_OUTBOX_NOTICE_KINDS_BY_BUSINESS_TYPE[params.businessType];
  const outboxBusinessIds = [
    ...new Set(
      [params.businessId, params.outboxBusinessId].filter(
        (id): id is string => typeof id === "string" && id.length > 0
      )
    )
  ];
  if (typeof outboxDelegate?.updateMany === "function" && paymentDutyNoticeKinds?.length) {
    await outboxDelegate.updateMany({
      where: {
        businessId:
          outboxBusinessIds.length > 1
            ? { in: outboxBusinessIds }
            : params.businessId,
        noticeKind: { in: [...paymentDutyNoticeKinds] },
        status: "pending"
      },
      data: {
        status: "dead",
        lastError: "payment_remaining_voided"
      }
    });
  }
}

export function afterVoidRemainingCommitted(): void {
  invalidateMeReadCache();
}
