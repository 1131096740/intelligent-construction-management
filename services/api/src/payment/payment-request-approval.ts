import { assertContractAdvanceCapacityForExistingPayment } from "./contract-advance-capacity";
import {
  assertAffiliateDirectPaymentCapacity,
  assertAffiliateSettlementPaymentCapacity,
  loadAffiliateContractPaymentCapacity,
  lockAffiliateContractPaymentCapacityRows
} from "./affiliate-contract-payment-capacity";
import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";
import { randomUUID } from "node:crypto";
import { paymentApprovalAmountEntryValues } from "./payment-approval-amount-business-entry-definition";
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { Prisma } from "@prisma/client";
import {
  approvalElapsedHours,
  canPerform,
  canRemindApproval,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity,
  assertActiveApprovalRecipient
} from "../approval/approval-review-identity";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { queueApprovedRegisteredPaymentNotifications } from "./registered-payment-notification.service";
import { lockApprovalReviewRow, supportsApprovalReviewLock } from "../approval/approval-review-lock";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { dbMoneyToBigInt, moneyCentsToApi } from "../money/decimal-money";
import type {
  AssignPaymentApprovalDto,
  DelegatePaymentApprovalDto
} from "./dto/assign-payment-approval.dto";
import type { AbandonPaymentRequestDto } from "./dto/abandon-payment-request.dto";
import type { ReviewPaymentApprovalDto } from "./dto/review-payment-approval.dto";
import { hasPaymentRevisionBasis, paymentRevisionAction } from "./payment-revision-basis";
import { inspectPaymentApprovalHistory } from "./payment-approval-cutover";
import {
  hasOrdinaryPaymentParallelMarker,
  isOrdinaryPaymentParallelRound,
  loadOrdinaryPaymentDelegationPrincipals,
  ordinaryPaymentParallelNodes,
  resolveOrdinaryPaymentDuty
} from "./ordinary-payment-parallel";
import { activeApprovalNodeIndexes, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { loadActorRoleKeys, loadActorRoleScopes } from "./payment-request-access";
import {
  assertSignedSettlementApprovalCapacity,
  assertTextAgreementCapacity
} from "./payment-request-capacity";
import {
  formatYuan,
  lockPaymentRequestForUpdate,
  paymentPostResponseToApi,
  type PaymentRequestDependencies,
  positiveMoneyCents
} from "./payment-request-common";
import {
  assertContractNotUpward,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";

type MigrateLegacyApprovalRoundDependencies = Pick<
  PaymentRequestDependencies,
  "approvalNotifications" |
  "audit" |
  "files" |
  "prisma" |
  "writeFreeze"
>;

type ReviewApprovalDependencies = Pick<
  PaymentRequestDependencies,
  "approvalForms" |
  "approvalNotifications" |
  "audit" |
  "auth" |
  "businessEntry" |
  "delegations" |
  "prisma" |
  "registeredNotifications"
>;

type TransferApprovalDependencies = Pick<
  PaymentRequestDependencies,
  "approvalNotifications" |
  "audit" |
  "delegations" |
  "prisma"
>;

interface PaymentApprovalAssignment {
  kind: "transfer" | "delegate";
  fromUserId: string;
  fromRoleKey: RoleKey;
  toUserId: string;
  delegationId?: string;
  startsAt?: string;
  endsAt?: string;
}

export interface PaymentApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  approvedRoleKeys?: RoleKey[];
  assignments?: PaymentApprovalAssignment[];
  candidateUserIds?: string[];
  candidateUserIdsByRole?: Partial<Record<RoleKey, string[]>>;
  selectedUserId?: string;
}

function requireApprovalCommentForReturn(decision: ReviewPaymentApprovalDto["decision"], comment?: string) {
  if (decision !== "approve" && !comment?.trim()) {
    throw new BadRequestException("请填写审批意见，说明驳回或退回原因");
  }
}

export async function withdrawApproval(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma">,
  paymentId: string,
  actorUserId: string,
  expectedApprovalInstanceId?: string,
  reason?: string
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款审批撤回服务暂不可用，请稍后重试或联系管理员");
  }

  return deps.prisma.$transaction(async (tx) => {
    const payment = await lockPaymentRequestForUpdate(tx, paymentId);

    if (!payment) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }
    if (typeof tx.paymentRequest?.findUnique === "function") {
      const paymentPlanCheck = await tx.paymentRequest.findUnique({
        where: { id: payment.id },
        select: { paymentPlanId: true }
      });
      if (paymentPlanCheck?.paymentPlanId) {
        throw new ConflictException("该付款申请属于项目资金计划表统一审批，请在对应项目资金计划表内撤回");
      }
    }
    if (payment.status !== "approval_pending") {
      throw new ConflictException("当前付款申请已离开审批中，不能撤回");
    }

    await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance"
        WHERE "businessType" = 'payment_request' AND "businessId" = ${payment.id}
          AND "flowType" = 'payment.approve' AND "status" = 'in_progress'
        FOR UPDATE
      `);
    const instance = await tx.approvalInstance.findFirst({
      where: {
        businessType: "payment_request",
        businessId: payment.id,
        flowType: "payment.approve",
        status: "in_progress"
      }
    });

    if (!instance) {
      throw new ConflictException("未找到进行中的付款审批，请刷新后重试");
    }

    if (instance.applicantUserId !== actorUserId) {
      throw new ForbiddenException("只有付款申请人可以撤回审批");
    }

    const parallel = isOrdinaryPaymentParallelRound(instance.frozenNodes);
    const serialV1 = isSerialApprovalRound(instance.frozenNodes);
    if (!parallel && hasOrdinaryPaymentParallelMarker(instance.frozenNodes)) {
      throw new ConflictException("付款审批职责记录无效，不能撤回");
    }
    if ((parallel || serialV1) && instance.id !== expectedApprovalInstanceId) {
      throw new ConflictException("付款审批轮次已变化，请刷新详情后重新确认撤回");
    }
    await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);
    const nextStatus = parallel || serialV1 ? "draft" : "withdrawn";
    const updated = await tx.paymentRequest.update({
      where: { id: payment.id },
      data: { status: nextStatus }
    });

    await tx.approvalInstance.update({
      where: { id: instance.id },
      data: { status: "withdrawn" }
    });

    const trimmedReason = reason?.trim() || undefined;
    await tx.approvalActionLog.create({
      data: {
        approvalInstanceId: instance.id,
        action: "withdraw",
        actorUserId,
        ...(trimmedReason ? { comment: trimmedReason } : {})
      }
    });

    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.approval.withdraw",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        fromStatus: payment.status,
        toStatus: nextStatus,
        applicantUserId: instance.applicantUserId
      }
    });

    return updated;
  });
}

export async function abandonReturnedRequest(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma">,
  paymentId: string,
  actorUserId: string,
  input: AbandonPaymentRequestDto
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款申请放弃服务暂不可用，请稍后重试或联系管理员");
  }

  const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
  const reason = input.reason.trim();
  if (!reason) {
    throw new BadRequestException("放弃原因不能为空");
  }

  return deps.prisma.$transaction(async (tx) => {
    const payment = await lockPaymentRequestForUpdate(tx, paymentId);
    if (!payment) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }

    const current = await tx.paymentRequest.findUnique({ where: { id: payment.id } });
    if (!current) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }
    if (current.paymentPlanId) {
      throw new ConflictException("该付款申请属于项目资金计划表统一管理，请在对应项目资金计划表内删改或作废");
    }
    const isSuperAdmin = await isActiveSuperAdmin(tx, actorUserId);
    if (current.status === "abandoned") {
      if (current.abandonedByUserId !== actorUserId && !isSuperAdmin) {
        throw new ForbiddenException("只有当前付款申请人可以查看放弃结果");
      }
      return paymentPostResponseToApi(current);
    }
    if (current.status !== "draft") {
      throw new ConflictException("当前付款申请不是退回待修改状态，不能放弃申请");
    }
    if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new ConflictException("付款申请已被更新，请刷新后重试");
    }

    const approvalRows = await tx.$queryRaw<Array<{
      id: string;
      status: string;
      applicantUserId: string;
      frozenNodes: unknown;
    }>>(Prisma.sql`
        SELECT "id", "status", "applicantUserId", "frozenNodes"
        FROM "ApprovalInstance"
        WHERE "businessType" = 'payment_request'
          AND "businessId" = ${payment.id}
          AND "flowType" = 'payment.approve'
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT 1
        FOR UPDATE
      `);
    const latestApproval = approvalRows[0];
    const revisionAction = paymentRevisionAction(latestApproval);
    if (!latestApproval || !revisionAction) {
      throw new ConflictException("付款申请没有有效的退回待修改审批记录，不能放弃申请");
    }
    if (latestApproval.applicantUserId !== actorUserId && !isSuperAdmin) {
      throw new ForbiddenException("只有当前付款申请人可以放弃申请");
    }

    const returnAction = await tx.approvalActionLog.findFirst({
      where: {
        approvalInstanceId: latestApproval.id,
        action: revisionAction,
        ...(revisionAction === "withdraw" ? { actorUserId: latestApproval.applicantUserId } : {})
      },
      select: { id: true }
    });
    if (!returnAction) {
      throw new ConflictException("付款申请缺少退回审批动作记录，不能放弃申请");
    }

    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "PaymentExecution"
        WHERE "paymentRequestId" = ${payment.id}
        FOR UPDATE
      `);

    const [executionCount, allocationCount, pdfArchiveCount, archiveCount] =
      await Promise.all([
        tx.paymentExecution.count({ where: { paymentRequestId: payment.id } }),
        tx.paymentExecutionAllocation.count({ where: { paymentRequestId: payment.id } }),
        tx.pdfDocument.count({
          where: { businessType: "payment_request", businessId: payment.id }
        }),
        tx.archiveRecord.count({
          where: { businessType: "payment_request", businessId: payment.id }
        })
      ]);
    if (executionCount > 0) {
      throw new ConflictException("付款申请已有实际付款或付款凭证，不能放弃申请");
    }
    if (allocationCount > 0) {
      throw new ConflictException("付款申请已有实付分摊记录，不能放弃申请");
    }
    if (pdfArchiveCount > 0) {
      throw new ConflictException("付款申请已有 PDF 归档，不能放弃申请");
    }
    if (archiveCount > 0) {
      throw new ConflictException("付款申请已有业务归档记录，不能放弃申请");
    }
    if (dbMoneyToBigInt(payment.paidAmountCents, "付款实付金额") > 0n) {
      throw new ConflictException("付款申请已有实付金额，不能放弃申请");
    }

    const updated = await tx.paymentRequest.updateMany({
      where: {
        id: payment.id,
        status: "draft",
        updatedAt: expectedUpdatedAt,
        abandonedAt: null
      },
      data: {
        status: "abandoned",
        abandonedAt: new Date(),
        abandonedByUserId: actorUserId,
        abandonReason: reason
      }
    });
    if (updated.count !== 1) {
      throw new ConflictException("付款申请已被更新，请刷新后重试");
    }

    await tx.approvalActionLog.create({
      data: {
        approvalInstanceId: latestApproval.id,
        action: "abandon_application",
        actorUserId,
        comment: reason
      }
    });

    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.request.abandon",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        fromStatus: "draft",
        toStatus: "abandoned",
        approvalInstanceId: latestApproval.id,
        reason,
        residualOccupiedAmountCents: "0"
      }
    });

    const abandoned = await tx.paymentRequest.findUnique({ where: { id: payment.id } });
    if (!abandoned) {
      throw new NotFoundException("付款申请放弃结果未找到，请刷新付款台账后重试");
    }
    return paymentPostResponseToApi(abandoned);
  });
}

// 超时催办：申请人督促当前冻结节点（董事长/总经理）处理；超时/重复节流由 shared-domain 判定。
export async function remindApproval(deps: Pick<PaymentRequestDependencies, "audit" | "prisma">, paymentId: string, actorUserId: string, now: Date = new Date()) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款审批催办服务暂不可用，请稍后重试或联系管理员");
  }

  return deps.prisma.$transaction(async (tx) => {
    const payment = await tx.paymentRequest.findFirst({
      where: { OR: [{ id: paymentId }, { code: paymentId }] }
    });

    if (!payment) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }

    if (payment.status !== "approval_pending") {
      throw new ConflictException("当前付款申请已离开审批中，不能催办");
    }

    const instance = await tx.approvalInstance.findFirst({
      where: {
        businessType: "payment_request",
        businessId: payment.id,
        flowType: "payment.approve",
        status: "in_progress"
      }
    });

    if (!instance) {
      throw new ConflictException("未找到进行中的付款审批，请刷新后重试");
    }

    if (instance.applicantUserId !== actorUserId) {
      throw new ForbiddenException("只有付款申请人可以催办审批");
    }

    const lastRemind = await tx.approvalActionLog.findFirst({
      where: { approvalInstanceId: instance.id, action: "remind" },
      orderBy: { createdAt: "desc" }
    });

    // 催办不改写实例（不影响 updatedAt），仅记动作日志；超时与重复节流见 shared-domain。
    if (
      !canRemindApproval({
        status: instance.status,
        lastActivityAt: instance.updatedAt,
        lastRemindedAt: lastRemind?.createdAt ?? null,
        now
      })
    ) {
      throw new ConflictException("当前付款审批还未达到催办时间，请稍后再试");
    }

    const nodes = instance.frozenNodes as unknown as Array<{ name: string }>;
    const currentNode = nodes[instance.currentNodeIndex];

    const log = await tx.approvalActionLog.create({
      data: {
        approvalInstanceId: instance.id,
        action: "remind",
        actorUserId
      }
    });

    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.approval.remind",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        approvalInstanceId: instance.id,
        currentNodeIndex: instance.currentNodeIndex,
        nodeName: currentNode?.name,
        overdueHours: Math.floor(approvalElapsedHours(instance.updatedAt, now))
      }
    });

    return log;
  });
}

/** Internal operation for the cutover runner while ordinary payment writes are stopped. */
export function migrateLegacyApprovalRound(deps: MigrateLegacyApprovalRoundDependencies, paymentId: string, actorUserId: string, expected: {
  approvalInstanceId: string;
  paymentUpdatedAt: Date;
  approvalUpdatedAt: Date;
}) {
  if (!deps.writeFreeze.isFrozen("payment")) {
    throw new ConflictException("请先暂停普通付款写入，再切换在途审批");
  }
  if (!deps.prisma || !deps.files || !deps.approvalNotifications) {
    throw new ConflictException("普通付款审批切换服务暂不可用");
  }
  const { files, approvalNotifications } = deps;
  return deps.prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "PaymentRequest" WHERE id = ${paymentId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ApprovalInstance" WHERE "businessType" = 'payment_request'
        AND "businessId" = ${paymentId} AND "flowType" = 'payment.approve' AND status = 'in_progress' FOR UPDATE`;
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!actor?.isActive) throw new ForbiddenException("付款审批切换经办人不存在或已停用");
    const payment = await tx.paymentRequest.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status !== "approval_pending" || !hasPaymentRevisionBasis(payment) ||
        await tx.paymentExecution.findFirst({ where: { paymentRequestId: paymentId }, select: { id: true } })) {
      throw new ConflictException("只有可退回重提且尚未实付的普通付款可切换审批");
    }
    const active = await tx.approvalInstance.findMany({
      where: { businessType: "payment_request", businessId: paymentId, flowType: "payment.approve", status: "in_progress" }, take: 2
    });
    if (active.length !== 1) throw new ConflictException("在途普通付款审批轮次不唯一");
    const current = active[0];
    const stale = () => new ConflictException("付款审批轮次已变化，请重新盘点");
    if (current.id !== expected.approvalInstanceId || payment.updatedAt.getTime() !== expected.paymentUpdatedAt.getTime()) {
      throw stale();
    }
    const evidence = {
      approvalInstanceId: expected.approvalInstanceId,
      paymentUpdatedAt: expected.paymentUpdatedAt.toISOString(),
      approvalUpdatedAt: expected.approvalUpdatedAt.toISOString()
    };
    if (isOrdinaryPaymentParallelRound(current.frozenNodes)) {
      const prior = await tx.auditLog.findFirst({ where: {
        actorUserId, businessType: "payment_request", businessId: payment.id, action: "payment.approval.legacy_cutover",
        AND: Object.entries({ ...evidence, mappedApprovalUpdatedAt: current.updatedAt.toISOString() })
          .map(([key, value]) => ({ metadata: { path: [key], equals: value } }))
      }, select: { id: true } });
      if (!prior) throw stale();
      return { status: "already_mapped" as const };
    }
    if (current.updatedAt.getTime() !== expected.approvalUpdatedAt.getTime()) throw stale();
    const { plan, round } = await inspectPaymentApprovalHistory(tx, files, paymentId);
    const oldNodes = round.frozenNodes as Array<Record<string, unknown>>;
    if (oldNodes.some(node => (node.roleKeys as RoleKey[]).some(role => !canPerform("payment.approve", [role])))) {
      throw new ConflictException("原付款职责含无付款审批权限的岗位，请核对原轮次");
    }
    if (oldNodes.slice(round.currentNodeIndex).some(duty => Array.isArray(duty.assignments) &&
        duty.assignments.some(assignment => assignment?.kind === "delegate"))) {
      throw new ConflictException("原付款审批委托没有冻结有效期，请核对原委托后再切换");
    }
    const frozenNodes = ordinaryPaymentParallelNodes(oldNodes).map((node, index) => ({
      ...node,
      ...(index === round.currentNodeIndex ? { legacyPaymentNoticeRevision: round.updatedAt.toISOString() } : {}),
      ...(plan.completedActionIds[index] ? { legacyPaymentApprovalActionId: plan.completedActionIds[index] } : {})
    }));
    const migrated = await tx.approvalInstance.update({
      where: { id: round.id }, data: { frozenNodes: frozenNodes as Prisma.InputJsonValue }
    });
    await approvalNotifications.queue(tx, payment, migrated, null);
    const pendingNodeIndexes = plan.pendingDuties.map(duty => duty.nodeIndex);
    await deps.audit.record(tx, {
      actorUserId, businessType: "payment_request", businessId: payment.id, action: "payment.approval.legacy_cutover",
      metadata: { ...evidence, mappedApprovalUpdatedAt: migrated.updatedAt.toISOString(),
        completedActionIds: plan.completedActionIds, pendingNodeIndexes }
    });
    return { status: "mapped" as const, pendingNodeIndexes };
  });
}

export async function reviewApproval(
  deps: ReviewApprovalDependencies,
  paymentId: string,
  actorUserId: string,
  input: ReviewPaymentApprovalDto
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款审批服务暂不可用，请稍后重试或联系管理员");
  }
  if (
    !["approve", "reject", "reject_previous", "return_to_previous", "return_to_applicant"].includes(
      input.decision
    )
  ) {
    throw new BadRequestException("不支持的付款审批处理方式");
  }
  requireApprovalCommentForReturn(input.decision, input.comment);
  const expectedPaymentUpdatedAt = new Date(input.expectedPaymentUpdatedAt);
  const expectedApprovalUpdatedAt = new Date(input.expectedApprovalUpdatedAt);
  if (Number.isNaN(expectedPaymentUpdatedAt.getTime())) {
    throw new BadRequestException("预期付款申请版本格式不正确");
  }
  if (Number.isNaN(expectedApprovalUpdatedAt.getTime())) {
    throw new BadRequestException("预期审批版本格式不正确");
  }

  let completedInstanceId: string | undefined;
  let correctionQueued = false;
  const result = await deps.prisma.$transaction(async (tx) => {
    const lockedPayment = supportsApprovalReviewLock(tx)
      ? await lockPaymentRequestForUpdate(tx, paymentId)
      : null;
    const payment = await tx.paymentRequest.findFirst({
      where: { OR: [{ id: paymentId }, { code: paymentId }] }
    });

    if (!payment) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }

    if (payment.paymentPlanId) {
      throw new ConflictException("该付款申请属于项目资金计划表统一审批，请在对应项目资金计划表内签批");
    }

    if (payment.status !== "approval_pending") {
      throw new ConflictException("当前付款申请已离开审批中，不能处理审批");
    }

    await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance"
        WHERE "businessType" = 'payment_request'
          AND "businessId" = ${payment.id}
          AND "flowType" = 'payment.approve'
          AND "status" = 'in_progress'
        FOR UPDATE
      `);

    const approvalWhere = {
      businessType: "payment_request",
      businessId: payment.id,
      flowType: "payment.approve",
      status: "in_progress"
    } as const;
    const approvalClient = tx.approvalInstance as typeof tx.approvalInstance & {
      findMany?: typeof tx.approvalInstance.findMany;
    };
    const instances = approvalClient.findMany
      ? await approvalClient.findMany({
          where: approvalWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 2
        })
      : [await tx.approvalInstance.findFirst({ where: approvalWhere })].filter(
          (item): item is NonNullable<typeof item> => item !== null
        );

    if (instances.length === 0) {
      throw new ConflictException("未找到进行中的付款审批，请刷新后重试");
    }
    if (instances.length !== 1) {
      throw new ConflictException("付款审批实例异常，请刷新页面后重试");
    }
    const instance = instances[0];

    const nodes = instance.frozenNodes as unknown as PaymentApprovalNode[];
    const parallel = isOrdinaryPaymentParallelRound(instance.frozenNodes);
    if (hasOrdinaryPaymentParallelMarker(instance.frozenNodes) && !parallel) {
      throw new ConflictException("付款审批职责版本无法识别，请核对原审批记录");
    }
    const nodeIndex = parallel ? input.expectedNodeIndex : instance.currentNodeIndex;
    const expectedNode =
      Number.isInteger(input.expectedNodeIndex) && input.expectedNodeIndex >= 0
        ? nodes[input.expectedNodeIndex]
        : undefined;
    const parallelDutyInactive =
      parallel &&
      !activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex).includes(nodeIndex);
    const currentNode = nodes[nodeIndex];

    if (!currentNode && !parallelDutyInactive) {
      throw new ConflictException("当前付款审批节点异常，请刷新后重试");
    }

    const actorRoleScopes = parallel ? await loadActorRoleScopes(tx, actorUserId, payment.projectId) : undefined;
    const actorRoleKeys = actorRoleScopes
      ? resolveEffectiveRoleKeys(actorRoleScopes.globalRoleKeys, actorRoleScopes.projectRoleKeys)
      : await loadActorRoleKeys(tx, actorUserId, payment.projectId);
    const delegationPrincipals =
      parallel && !parallelDutyInactive
        ? await loadOrdinaryPaymentDelegationPrincipals(
            tx,
            instance.frozenNodes,
            actorUserId,
            payment.projectId,
            (id) => loadActorRoleScopes(tx, id, payment.projectId),
            { dutyIndex: nodeIndex, lock: true }
          )
        : undefined;
    const directIdentity = { actorUserId, actorRoleKeys, actorRoleScopes, delegationPrincipals };
    let activeDelegatorsCache:
      | Array<{
          userId: string;
          roleKeys: RoleKey[];
          roleScopes: Awaited<ReturnType<typeof loadActorRoleScopes>> | undefined;
        }>
      | undefined;
    const loadActiveDelegators = async () => {
      if (!activeDelegatorsCache) {
        const delegatorIds = deps.delegations
          ? await deps.delegations.activeDelegatorIds(tx, actorUserId)
          : await activeApprovalDelegatorIds(tx, actorUserId);
        activeDelegatorsCache = await Promise.all(
          delegatorIds.map(async (userId) => {
            const roleScopes = parallel
              ? await loadActorRoleScopes(tx, userId, payment.projectId)
              : undefined;
            const roleKeys = roleScopes
              ? resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys)
              : await loadActorRoleKeys(tx, userId, payment.projectId);
            return { userId, roleKeys, roleScopes };
          })
        );
      }
      return activeDelegatorsCache;
    };
    const delegateAssignmentVerification = parallel
      ? undefined
      : await loadFrozenDelegateAssignmentVerification(tx, instance.frozenNodes, {
          resourceType: "payment_request",
          resourceId: payment.id
        });
    const resolveSerialIdentity = async (targetNode: PaymentApprovalNode) => {
      let resolved = resolveApprovalReviewIdentity({
        node: targetNode,
        ...directIdentity,
        delegateAssignmentVerification
      });
      if (!resolved) {
        resolved = resolveApprovalReviewIdentity({
          node: targetNode,
          ...directIdentity,
          activeDelegators: await loadActiveDelegators(),
          delegateAssignmentVerification
        });
      }
      return resolved;
    };

    if (parallel) {
      if (parallelDutyInactive) {
        if (currentNode) {
          const inactiveCandidate = await resolveSerialIdentity({
            ...currentNode,
            approvedRoleKeys: []
          });
          if (inactiveCandidate && canPerform("payment.approve", [inactiveCandidate.approvedRoleKey])) {
            throw new ConflictException("该付款审批职责已办理或不在当前轮次，请刷新页面后重试");
          }
        }
        throw new ForbiddenException("该付款审批职责已办理或不在当前轮次");
      }
      if (input.decision === "reject_previous" || input.decision === "return_to_previous") {
        throw new BadRequestException("并联审批只能退回原申请人修改");
      }
      if (input.approvedAmountCents !== undefined) {
        throw new BadRequestException("付款审批中不能修改金额，请退回原申请人修改后重提");
      }
    } else if (input.expectedNodeIndex !== instance.currentNodeIndex && expectedNode) {
      const expectedIdentity = await resolveSerialIdentity({
        ...expectedNode,
        approvedRoleKeys: []
      });
      if (expectedIdentity) {
        throw new ConflictException("付款审批坐标已变化，请刷新页面后重试");
      }
    }

    const identityIgnoringApproved = parallel
      ? undefined
      : await resolveSerialIdentity({ ...currentNode, approvedRoleKeys: [] });
    let identity = parallel
      ? resolveOrdinaryPaymentDuty(instance.frozenNodes, nodeIndex, directIdentity)
      : undefined;
    if (parallel && !identity) {
      identity = resolveOrdinaryPaymentDuty(instance.frozenNodes, nodeIndex, {
        ...directIdentity,
        activeDelegators: await loadActiveDelegators()
      });
    }
    if (parallel ? !identity : !identityIgnoringApproved) {
      throw new ForbiddenException(`当前账号不能处理“${currentNode.name}”付款审批节点`);
    }

    if (!parallel) {
      identity =
        input.decision === "approve"
          ? await resolveSerialIdentity(currentNode)
          : identityIgnoringApproved;
    }
    if (!identity) {
      throw new ConflictException("付款审批坐标已变化，请刷新页面后重试");
    }
    const approvedRoleKey = identity.approvedRoleKey;
    const delegationMetadata = "ordinaryPaymentDelegationActionId" in identity &&
      typeof identity.ordinaryPaymentDelegationActionId === "string"
      ? { ordinaryPaymentDelegationActionId: identity.ordinaryPaymentDelegationActionId, ordinaryPaymentDutyIndex: nodeIndex }
      : undefined;

    const selfReview = await confirmApprovalSelfReview({
      applicantUserId: instance.applicantUserId,
      actorUserId,
      actorRoleKeys: identity.representedUserId === actorUserId &&
        !identity.viaAssignment
        ? Array.from(new Set([...actorRoleKeys, approvedRoleKey]))
        : actorRoleKeys,
      approvedRoleKey,
      representedUserId: identity.representedUserId,
      viaAssignment: identity.viaAssignment,
      selfReviewReason: input.selfReviewReason,
      confirmationPassword: input.confirmationPassword,
      confirmPassword: deps.auth
        ? (password) => deps.auth!.confirmPassword(actorUserId, password)
        : undefined
    });

    if (
      !(payment.updatedAt instanceof Date) ||
      payment.updatedAt.getTime() !== expectedPaymentUpdatedAt.getTime() ||
      input.expectedApprovalInstanceId !== instance.id ||
      input.expectedNodeIndex !== nodeIndex ||
      !(instance.updatedAt instanceof Date) ||
      instance.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
    ) {
      throw new ConflictException("付款审批坐标已变化，请刷新页面后重试");
    }

    const signature = await snapshotApprovalSignature(tx, actorUserId, {
      required: input.decision === "approve"
    });

    if (input.decision === "reject_previous" || input.decision === "return_to_previous") {
      if (instance.currentNodeIndex === 0) {
        throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
      }

      const previousNodeIndex = instance.currentNodeIndex - 1;
      const nextNodes = nodes.map((node, index) =>
        index === previousNodeIndex || index === instance.currentNodeIndex
          ? { ...node, approvedRoleKeys: [] }
          : node
      );
      const updated = await tx.paymentRequest.update({
        where: { id: payment.id },
        data: { status: "approval_pending" }
      });

      const nextRound = await tx.approvalInstance.update({
        where: { id: instance.id },
        data: {
          currentNodeIndex: previousNodeIndex,
          frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
          status: "in_progress"
        }
      });

      const actionName = input.decision === "return_to_previous" ? "return_to_previous" : "reject_previous";
      const transition = await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: actionName,
          actorUserId,
          comment: input.comment?.trim() || undefined,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...(selfReview.isSelfReview ? { metadata: selfReview.metadata } : {})
        }
      });

      await deps.audit.record(tx, {
        actorUserId,
        action: `payment.approval.${actionName}`,
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          fromStatus: payment.status,
          toStatus: "approval_pending",
          fromNodeName: currentNode.name,
          toNodeName: nextNodes[previousNodeIndex].name,
          approvedRoleKey,
          ...selfReview.metadata
        }
      });

      await deps.approvalNotifications?.queue(tx, updated, nextRound, transition);
      return updated;
    }

    if (input.decision === "return_to_applicant" || (parallel && input.decision === "reject")) {
      const updated = await tx.paymentRequest.update({
        where: { id: payment.id },
        data: { status: "draft" }
      });

      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "returned_to_applicant" }
      });

      const returnedAction = await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "return_to_applicant",
          actorUserId,
          comment: input.comment?.trim() || undefined,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...(selfReview.isSelfReview || delegationMetadata ? { metadata: { ...selfReview.metadata, ...delegationMetadata } } : {})
        }
      });

      await deps.audit.record(tx, {
        actorUserId,
        action: "payment.approval.return_to_applicant",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          fromStatus: payment.status,
          toStatus: "draft",
          nodeName: currentNode.name,
          approvedRoleKey,
          ...selfReview.metadata,
          ...delegationMetadata
        }
      });

      if (deps.approvalNotifications) {
        // 退回修改后原申请人要改单重提，与审批待办共用同一入队/重试通道。
        await deps.approvalNotifications.queueCorrection(tx, updated, { ...instance, status: "returned_to_applicant" }, returnedAction);
        correctionQueued = true;
      }

      return updated;
    }

    if (input.decision === "reject") {
      const rejected = await tx.paymentRequest.update({
        where: { id: payment.id },
        data: {
          status: "approval_rejected",
          approvedAmountCents: null
        }
      });
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "rejected" }
      });
      const rejectedAction = await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "reject",
          actorUserId,
          comment: input.comment?.trim() || undefined,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...(selfReview.isSelfReview ? { metadata: selfReview.metadata } : {})
        }
      });
      await deps.audit.record(tx, {
        actorUserId,
        action: "payment.approval.reject",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          fromStatus: payment.status,
          toStatus: "approval_rejected",
          nodeName: currentNode.name,
          approvedRoleKey,
          ...selfReview.metadata
        }
      });
      if (deps.approvalNotifications) {
        await deps.approvalNotifications.queueCorrection(tx, rejected, { ...instance, status: "rejected" }, rejectedAction);
        correctionQueued = true;
      }
      return rejected;
    }

    const requestedApprovedAmountCents =
      input.approvedAmountCents === undefined
        ? undefined
        : positiveMoneyCents(
            input.approvedAmountCents,
            "批准付款金额必须大于 0，请按元填写有效金额"
          );

    if (
      requestedApprovedAmountCents !== undefined &&
      requestedApprovedAmountCents > payment.requestedAmountCents
    ) {
      throw new BadRequestException(
        `批准付款金额不能超过申请金额，当前最多可批准 ${formatYuan(
          payment.requestedAmountCents
        )} 元`
      );
    }

    const nextNodes = [...nodes];
    const nextNode = { ...currentNode };
    const approvedRoleKeys = new Set(nextNode.approvedRoleKeys ?? []);
    approvedRoleKeys.add(approvedRoleKey);
    nextNode.approvedRoleKeys = [...approvedRoleKeys];
    nextNodes[nodeIndex] = nextNode;

    const nodeCompleted =
      nextNode.mode === "any" || nextNode.roleKeys.every((role) => approvedRoleKeys.has(role));
    const nextNodeIndex = parallel
      ? activeApprovalNodeIndexes(nextNodes, instance.currentNodeIndex)[0] ?? nextNodes.length
      : nodeCompleted ? instance.currentNodeIndex + 1 : instance.currentNodeIndex;
    const flowCompleted = nextNodeIndex >= nextNodes.length;
    const approvedAmountCents = requestedApprovedAmountCents ?? payment.requestedAmountCents;

    if (!flowCompleted && input.approvedAmountCents !== undefined) {
      throw new BadRequestException("只有最后一个付款审批节点才能调整批准金额");
    }
    const payerFacts = lockedPayment ??
      (payment as typeof payment & {
        signingSubjectType?: string;
        contractVersionDraftData?: unknown;
        companyEntityIdSnapshot?: string | null;
        companyEntityNameSnapshot?: string | null;
        companyEntityCreditCodeSnapshot?: string | null;
      });
    {
      let versionForUpwardGuard: { signingSubjectType?: string | null; draftData?: unknown } = {
        signingSubjectType: payerFacts.signingSubjectType,
        draftData: payerFacts.contractVersionDraftData
      };
      if (
        versionForUpwardGuard.draftData === undefined &&
        payment.contractVersionId &&
        typeof tx.contractVersion?.findUnique === "function"
      ) {
        const versionRow = await tx.contractVersion.findUnique({
          where: { id: payment.contractVersionId },
          select: { signingSubjectType: true, draftData: true }
        });
        if (versionRow) {
          versionForUpwardGuard = {
            signingSubjectType:
              versionForUpwardGuard.signingSubjectType ?? versionRow.signingSubjectType,
            draftData: versionRow.draftData
          };
        }
      }
      const takeoverRootDraftData = payment.contractId
        ? await loadTakeoverRootDraftDataForContract(tx, payment.contractId)
        : undefined;
      assertContractNotUpward(versionForUpwardGuard, takeoverRootDraftData);
    }
    if (
      flowCompleted &&
      (payerFacts.paymentSubjectType === "affiliate"
        ? payerFacts.signingSubjectType !== "affiliate"
        : payerFacts.paymentSubjectType !== "our_company" ||
          payerFacts.signingSubjectType !== "our_company" ||
          !payerFacts.companyEntityIdSnapshot?.trim() ||
          !payerFacts.companyEntityNameSnapshot?.trim() ||
          !payerFacts.companyEntityCreditCodeSnapshot?.trim())
    ) {
      throw new BadRequestException(
        payerFacts.paymentSubjectType === "affiliate"
          ? "施工企业付款申请必须关联施工企业签约合同"
          : "付款合同不是完整的我方付款主体，不能完成付款审批"
      );
    }

    if (flowCompleted && payment.affiliateContractLedgerId) {
      await lockAffiliateContractPaymentCapacityRows(
        tx,
        payment.projectId,
        payment.affiliateContractLedgerId
      );
      const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
        projectId: payment.projectId,
        affiliateContractLedgerId: payment.affiliateContractLedgerId,
        excludePaymentRequestId: payment.id
      });
      if (payment.sourceType === "affiliate_direct_payment") {
        assertAffiliateDirectPaymentCapacity(snapshot, approvedAmountCents, "批准");
      } else {
        assertAffiliateSettlementPaymentCapacity(snapshot, approvedAmountCents, "批准");
      }
    }

    if (flowCompleted && payment.sourceType === "signed_settlement" && payment.contractId && payment.contractVersionId) {
      await assertSignedSettlementApprovalCapacity(
        deps,
        tx,
        { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
        approvedAmountCents,
        actorUserId
      );
    }

    if (flowCompleted && payerFacts.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS && payment.contractId && payment.contractVersionId) {
      await assertTextAgreementCapacity(
        tx,
        { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
        approvedAmountCents
      );
    }

    if (flowCompleted && payment.sourceType === "contract_advance" && payment.contractId && payment.contractVersionId) {
      await assertContractAdvanceCapacityForExistingPayment(
        tx,
        { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
        approvedAmountCents,
        {
          errorPrefix: "合同预付款超过有效合同可批准总额",
          actionVerb: "批准"
        }
      );
    }

    const approved = await tx.paymentRequest.update({
      where: { id: payment.id },
      data: flowCompleted
        ? {
            status: "approved_pending_payment",
            approvedAmountCents
          }
        : { status: "approval_pending" }
    });
    const nextRound = await tx.approvalInstance.update({
      where: { id: instance.id },
      data: {
        currentNodeIndex: nextNodeIndex,
        frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
        status: flowCompleted ? "approved" : "in_progress"
      }
    });
    const finalApprovalAction = await tx.approvalActionLog.create({
      data: await withApprovalIdentity(tx, {
        approvalInstanceId: instance.id,
        action: "approve",
        actorUserId,
        comment: input.comment?.trim() || undefined,
        approvedRoleKey,
        representedUserId: identity.representedUserId,
        signatureFileIdSnapshot: signature.fileId,
        signatureSha256Snapshot: signature.sha256,
        signatureVersionIdSnapshot: signature.versionId,
        ...(parallel || selfReview.isSelfReview ? { metadata: {
          ...(parallel ? { ordinaryPaymentDutyIndex: nodeIndex } : {}),
          ...delegationMetadata,
          ...(selfReview.isSelfReview ? selfReview.metadata : {})
        } } : {})
      }, signature)
    });
    if (!parallel && !flowCompleted && nodeCompleted) {
      await deps.approvalNotifications?.queue(tx, approved, nextRound, finalApprovalAction);
    }
    if (flowCompleted && payerFacts.paymentSubjectType === "our_company") {
      await queueApprovedRegisteredPaymentNotifications(tx, payment.id, instance.id, finalApprovalAction);
    }
    if (flowCompleted) {
      if (deps.businessEntry) {
        const businessEntrySnapshot = parallel
          ? await deps.businessEntry.freezeFinalOrdinaryPaymentAmountInTransaction(
            tx, actorUserId, payment.projectId, payment.id, approvedAmountCents
          )
          : await deps.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
            sceneKey: "payment_approval_amount",
            definitionVersion: 1,
            target: {
              projectId: payment.projectId,
              entityType: "payment_request",
              entityId: payment.id
            },
            values: paymentApprovalAmountEntryValues(approvedAmountCents)
          });
        Object.assign(approved, { businessEntrySnapshot });
      }
    }
    await deps.audit.record(tx, {
      actorUserId,
      action: "payment.approval.approve",
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        code: payment.code,
        fromStatus: payment.status,
        toStatus: flowCompleted ? "approved_pending_payment" : "approval_pending",
        requestedAmountCents: moneyCentsToApi(payment.requestedAmountCents),
        approvedAmountCents: flowCompleted ? moneyCentsToApi(approvedAmountCents) : undefined,
        nodeName: currentNode.name,
        approvedRoleKey,
        nodeCompleted,
        ...selfReview.metadata,
        ...delegationMetadata
      }
    });
    if (flowCompleted) {
      completedInstanceId = instance.id;
    }
    return approved;
  });

  if (result.status === "approval_pending" || correctionQueued) await deps.approvalNotifications?.afterCommit(result.id);
  if (completedInstanceId) {
    // Approval is already committed. Notification failure cannot turn this
    // result into an apparent failed approval or repeat the business action.
    await deps.registeredNotifications?.dispatchQueued(result.id).catch(() => {
      Logger.warn("付款已批准，定向办理通知的派发结果仍待核验", "PaymentRequestService");
    });
    await deps.approvalForms
      ?.generateForInstance(completedInstanceId, actorUserId)
      .catch(() => undefined);
  }

  return result;
}

export function transferApproval(deps: TransferApprovalDependencies, paymentId: string, actorUserId: string, input: AssignPaymentApprovalDto) {
  return assignApproval(deps, "transfer", paymentId, actorUserId, input);
}

export function delegateApproval(deps: TransferApprovalDependencies, paymentId: string, actorUserId: string, input: DelegatePaymentApprovalDto) {
  return assignApproval(deps, "delegate", paymentId, actorUserId, input);
}

async function assignApproval(
  deps: TransferApprovalDependencies,
  kind: PaymentApprovalAssignment["kind"],
  paymentId: string,
  actorUserId: string,
  input: DelegatePaymentApprovalDto
) {
  if (!deps.prisma) {
    throw new ServiceUnavailableException("付款审批转交服务暂不可用，请稍后重试或联系管理员");
  }

  if (!input.toUserId || input.toUserId === actorUserId) {
    throw new BadRequestException("请选择有效的审批接收人，不能选择当前操作人");
  }

  let noticePaymentId: string | undefined;
  const result = await deps.prisma.$transaction(async (tx) => {
    if (supportsApprovalReviewLock(tx)) await lockPaymentRequestForUpdate(tx, paymentId);
    const payment = await tx.paymentRequest.findFirst({
      where: { OR: [{ id: paymentId }, { code: paymentId }] }
    });

    if (!payment) {
      throw new NotFoundException("未找到付款申请，请刷新付款台账后重试");
    }

    if (payment.paymentPlanId) {
      throw new ConflictException("该付款申请属于项目资金计划表统一审批，不支持单独转交或委托");
    }

    if (payment.status !== "approval_pending") {
      throw new ConflictException("当前付款申请已离开审批中，不能转交或委托审批");
    }

    await lockApprovalReviewRow(tx, Prisma.sql`
        SELECT "id" FROM "ApprovalInstance" WHERE "businessType" = 'payment_request'
          AND "businessId" = ${payment.id} AND "flowType" = 'payment.approve'
          AND "status" = 'in_progress' FOR UPDATE
      `);

    const instance = await tx.approvalInstance.findFirst({
      where: {
        businessType: "payment_request",
        businessId: payment.id,
        flowType: "payment.approve",
        status: "in_progress"
      }
    });

    if (!instance) {
      throw new ConflictException("未找到进行中的付款审批，请刷新后重试");
    }
    const parallel = isOrdinaryPaymentParallelRound(instance.frozenNodes);
    if (hasOrdinaryPaymentParallelMarker(instance.frozenNodes) && (!parallel || kind !== "delegate")) {
      throw new ConflictException("并联付款审批需按当前职责办理，原转审入口不支持该轮审批");
    }
    const nodeIndex = parallel ? input.expectedNodeIndex ?? -1 : instance.currentNodeIndex;
    if (parallel && (input.expectedApprovalInstanceId !== instance.id ||
        !activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex).includes(nodeIndex))) {
      throw new ConflictException("付款审批职责已变化，请刷新后重新确认委托");
    }
    if (!parallel && (input.expectedApprovalInstanceId !== undefined || input.expectedApprovalUpdatedAt !== undefined || input.expectedNodeIndex !== undefined || input.endsAt !== undefined)) {
      throw new ConflictException("当前付款审批轮次不支持按职责委托");
    }

    const nodes = instance.frozenNodes as unknown as PaymentApprovalNode[];
    const currentNode = nodes[nodeIndex];

    if (!currentNode) {
      throw new ConflictException("当前付款审批节点异常，请刷新后重试");
    }

    const actorRoleScopes = parallel ? await loadActorRoleScopes(tx, actorUserId, payment.projectId) : undefined;
    const actorRoleKeys = actorRoleScopes
      ? resolveEffectiveRoleKeys(actorRoleScopes.globalRoleKeys, actorRoleScopes.projectRoleKeys)
      : await loadActorRoleKeys(tx, actorUserId, payment.projectId);
    // 禁止受转交人/受托人二次转交或转委托，仅当前节点直接审批人可发起转交或委托。
    const identity = parallel
      ? resolveOrdinaryPaymentDuty(instance.frozenNodes, nodeIndex, { actorUserId, actorRoleKeys, actorRoleScopes }, true)
      : resolveApprovalReviewIdentity({
          node: { ...currentNode, assignments: [] },
          actorUserId,
          actorRoleKeys
        });
    if (parallel && (!identity || instance.applicantUserId === actorUserId || instance.applicantUserId === input.toUserId)) {
      throw new ForbiddenException("仅当前岗位审批人可以委托，申请人不能参与委托");
    }
    if (!identity || identity.viaAssignment || identity.representedUserId !== actorUserId) {
      throw new ForbiddenException(`当前账号不能转交或委托“${currentNode.name}”付款审批节点`);
    }
    if (instance.applicantUserId === input.toUserId) {
      throw new ForbiddenException("不能将审批委托或转交给单据申请人本人");
    }
    const fromRoleKey = identity.approvedRoleKey;
    await assertActiveApprovalRecipient(tx, input.toUserId);

    let scopedDelegation: {
      ordinaryPaymentDelegation: true; ordinaryPaymentDutyIndex: number; delegationActionId: string;
      startsAt: string; endsAt: string; expectedApprovalUpdatedAt: string;
    } | undefined;
    if (parallel) {
      const startsAt = new Date();
      const endsAt = new Date(input.endsAt ?? "");
      if (!input.endsAt || !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(input.endsAt) ||
          !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) {
        throw new BadRequestException("委托截止时间必须晚于当前时间并包含时区");
      }
      const end = endsAt.toISOString();
      const expectedRevision = input.expectedApprovalUpdatedAt;
      if (typeof expectedRevision !== "string") throw new ConflictException("请刷新付款审批轮次后重新确认委托");
      if (currentNode.assignments?.some(assignment => assignment.kind === "delegate" &&
          assignment.fromUserId === actorUserId && assignment.fromRoleKey === fromRoleKey && assignment.toUserId === input.toUserId &&
          "endsAt" in assignment && assignment.endsAt === end &&
          "expectedApprovalUpdatedAt" in assignment && assignment.expectedApprovalUpdatedAt === expectedRevision)) return instance;
      if (expectedRevision !== instance.updatedAt.toISOString()) {
        throw new ConflictException("付款审批职责已变化，请刷新后重新确认委托");
      }
      scopedDelegation = {
        ordinaryPaymentDelegation: true, ordinaryPaymentDutyIndex: nodeIndex, delegationActionId: randomUUID(),
        startsAt: startsAt.toISOString(), endsAt: end, expectedApprovalUpdatedAt: expectedRevision
      };
    }
    let serialDelegation:
      | { delegationId?: string; startsAt: string; endsAt: string }
      | undefined;
    if (!scopedDelegation && kind === "delegate") {
      const replacedDelegationIds = (currentNode.assignments ?? [])
        .filter(
          (existing) =>
            existing.kind === "delegate" &&
            existing.fromUserId === identity.representedUserId &&
            existing.fromRoleKey === fromRoleKey &&
            typeof existing.delegationId === "string" &&
            existing.delegationId.length > 0
        )
        .map((existing) => existing.delegationId as string);
      if (
        replacedDelegationIds.length > 0 &&
        typeof tx.approvalDelegation?.updateMany === "function"
      ) {
        await tx.approvalDelegation.updateMany({
          where: { id: { in: replacedDelegationIds }, enabled: true },
          data: { enabled: false }
        });
      }
      const startsAt = new Date();
      const endsAt = new Date(startsAt.getTime() + 30 * 24 * 60 * 60 * 1000);
      const createdDelegation = await tx.approvalDelegation.create({
        data: {
          fromUserId: identity.representedUserId,
          toUserId: input.toUserId,
          startsAt,
          endsAt,
          actionKey: "payment.approve",
          resourceType: "payment_request",
          resourceId: payment.id
        }
      });
      const delegationId =
        createdDelegation &&
        typeof (createdDelegation as { id?: unknown }).id === "string"
          ? (createdDelegation as { id: string }).id
          : undefined;
      serialDelegation = {
        ...(delegationId ? { delegationId } : {}),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString()
      };
    }
    const assignment = {
      kind,
      fromUserId: identity.representedUserId,
      fromRoleKey,
      toUserId: input.toUserId,
      ...scopedDelegation,
      ...serialDelegation
    };
    const nextNodes = [...nodes];
    const nextAssignments = [
      ...(currentNode.assignments ?? []).filter(
        (existing) =>
          !(
            existing.kind === kind &&
            existing.fromUserId === identity.representedUserId &&
            existing.fromRoleKey === fromRoleKey
          )
      ),
      assignment
    ];
    nextNodes[nodeIndex] = { ...currentNode, assignments: nextAssignments };

    const updated = await tx.approvalInstance.update({
      where: { id: instance.id },
      data: {
        frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
        ...(scopedDelegation ? { updatedAt: new Date(Math.max(Date.now(), instance.updatedAt.getTime() + 1)) } : {})
      }
    });

    const assignmentAction = await tx.approvalActionLog.create({
      data: {
        ...(scopedDelegation ? { id: scopedDelegation.delegationActionId } : {}),
        approvalInstanceId: instance.id,
        action: kind,
        actorUserId,
        approvedRoleKey: fromRoleKey,
        representedUserId: identity.representedUserId,
        metadata: assignment
      }
    });

    if (scopedDelegation) {
      await deps.approvalNotifications?.queue(tx, payment, updated, assignmentAction);
      noticePaymentId = payment.id;
    }

    await deps.audit.record(tx, {
      actorUserId,
      action: `payment.approval.${kind}`,
      businessType: "payment_request",
      businessId: payment.id,
      metadata: {
        nodeName: currentNode.name,
        fromRoleKey,
        toUserId: input.toUserId,
        ...(scopedDelegation ? { approvalInstanceId: instance.id, ...scopedDelegation } : {}),
        ...(serialDelegation ? serialDelegation : {})
      }
    });

    return updated;
  });
  if (noticePaymentId) await deps.approvalNotifications?.afterCommit(noticePaymentId);
  return result;
}
