import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import { expenseReminderIntent } from "../approval/approval-reminder-business-intent";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import { EXPENSE_CURRENT_ROLE_SCOPE, supportsExpenseParallelApproval, loadExpenseApprovalCandidateIds, loadExpenseApprovalRoleScopes, parallelLoanWhere, parallelReimbursementWhere, projectIncidentalExpenseWhere, resolveExpenseParallelDutyIdentity } from "./expense-claim-parallel-approval";
import { approvalDutyTarget } from "../approval/approval-duty-sms-intent";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import { expenseClaimFundingDuty } from "./expense-claim-funding-duty";
import { Injectable } from "@nestjs/common";
import { DutyNotificationPollingBase } from "../approval/duty-notification-polling.base";
import { Prisma, type AuditLog, type ExpenseClaim } from "@prisma/client";
import {
  approvalRoundReturnEpoch,
  auditDutyNoticeId,
  auditDutyNoticeStatus,
  collectAuditDutyDigestCandidates,
  dispatchAuditDutyNotices,
  dutyNodeDedupKey,
  retryFailedAuditDutyNotice,
  type AuditDutySmsMessage,
  type DutyDispatchMessage
} from "../approval/audit-duty-notification-delivery";
import type { DutyBatchDispatchResult, DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";

const kind = "expense_claim_funding_duty_notification";
const approvalKind = "expense_claim_approval_duty_notification";
const roles = ["finance_staff"];
type Claim = Pick<ExpenseClaim, "id" | "code" | "projectId" | "claimType" | "status" | "requestedAmountCents" |
  "companyPayableAmountCents" | "fundedAmountCents" | "voidedAt"> & { loanFundingChannel?: string | null; paymentSubject?: string | null };

@Injectable()
export class ExpenseClaimFundingNotificationService extends DutyNotificationPollingBase {
  private approvalReconcileBusy = false;
  private approvalCursor?: string;
  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return [kind, approvalKind];
  }

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["expense"];
  }

  protected runPollingTick(): Promise<void> {
    return this.reconcilePendingApprovalDuties();
  }

  protected override dispatchOutboxBatch(
    noticeKind: string,
    intentIds: readonly string[]
  ): Promise<void | DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) {
      return Promise.resolve({ deferredIntentIds: [...intentIds] });
    }
    if (noticeKind === kind) {
      return dispatchAuditDutyNotices(
        this.prisma,
        this.sms,
        kind,
        (tx, businessId) => this.lockDuty(tx, businessId),
        (tx, intent) => this.currentMessage(tx, intent),
        undefined,
        intentIds
      );
    }
    if (noticeKind === approvalKind) {
      return dispatchAuditDutyNotices(
        this.prisma,
        this.sms,
        approvalKind,
        (tx, businessId) => this.lockDuty(tx, businessId),
        (tx, intent) => this.currentApprovalMessage(tx, intent),
        undefined,
        intentIds
      );
    }
    return Promise.resolve();
  }

  protected override async collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) return [];
    const [funding, approval] = await Promise.all([
      collectAuditDutyDigestCandidates(
        this.prisma,
        kind,
        (tx, businessId) => this.lockDuty(tx, businessId),
        (tx, intent) => this.currentMessage(tx, intent)
      ),
      collectAuditDutyDigestCandidates(
        this.prisma,
        approvalKind,
        (tx, businessId) => this.lockDuty(tx, businessId),
        (tx, intent) => this.currentApprovalMessage(tx, intent),
        undefined,
        (intent) => {
          const data = intent.metadata as Prisma.JsonObject | null;
          if (typeof data?.approvalInstanceId !== "string" || typeof data.approvalDutyIndex !== "number") return undefined;
          return {
            kind: "approval_instance",
            approvalInstanceId: data.approvalInstanceId,
            nodeIndex: data.approvalDutyIndex
          };
        }
      )
    ]);
    return [...funding, ...approval];
  }

  protected override reconcilePendingDuties(): Promise<boolean> {
    return this.reconcilePendingApprovalDutiesInternal(false);
  }

  async queue(tx: Prisma.TransactionClient, claim: Claim, actorUserId: string) {
    const duty = expenseClaimFundingDuty(claim, false)?.duty;
    if (!duty || claim.voidedAt) return false;
    if (claim.projectId && !(await tx.project.findUnique({ where: { id: claim.projectId }, select: { isActive: true } }))?.isActive) return false;
    const isPublicCashDuty = duty === "loan_public_cash_disbursement" || duty === "payment_public_cash";
    const targetRoles = isPublicCashDuty ? ["comprehensive_director"] : roles;
    let recipients: Set<string>;
    if (isPublicCashDuty) {
      const cash = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      const custodianId = cash?.publicCashCustody?.currentCustodianId;
      if (custodianId) {
        const user = await tx.user.findUnique({ where: { id: custodianId }, select: { isActive: true } });
        let isGlobalComprehensiveDirector = true;
        if (typeof tx.position?.findMany === "function" && typeof tx.userPosition?.findFirst === "function") {
          const cdPositions = await tx.position.findMany({ where: { key: "comprehensive_director" }, select: { id: true } });
          const assignment = cdPositions.length
            ? await tx.userPosition.findFirst({
                where: { userId: custodianId, projectId: null, positionId: { in: cdPositions.map(row => row.id) } },
                select: { id: true }
              })
            : null;
          isGlobalComprehensiveDirector = Boolean(assignment);
        }
        recipients = user?.isActive && isGlobalComprehensiveDirector ? new Set([custodianId]) : new Set();
      } else {
        recipients = new Set();
      }
    } else if (claim.projectId) {
      const positions = await loadEffectiveProjectApprovalAssignments(tx, claim.projectId, targetRoles);
      recipients = new Set(positions.filter(row => row.userIsActive).map(row => row.userId));
    } else {
      const targetPositions = await tx.position.findMany({
        where: { key: { in: targetRoles } },
        select: { id: true }
      });
      const assignments = targetPositions.length
        ? await tx.userPosition.findMany({
            where: { projectId: null, positionId: { in: targetPositions.map(row => row.id) } },
            select: { userId: true }
          })
        : [];
      const userIds = [...new Set(assignments.map(row => row.userId))];
      const activeUsers = userIds.length
        ? await tx.user.findMany({ where: { id: { in: userIds }, isActive: true }, select: { id: true } })
        : [];
      recipients = new Set(activeUsers.map(row => row.id));
    }
    if (!recipients.size) return false;
    const write = await tx.auditLog.createMany({ skipDuplicates: true, data: [...recipients].map(recipientId => ({
      id: auditDutyNoticeId(kind, claim.id, duty, recipientId), action: "queued", businessType: kind, businessId: claim.id,
      actorUserId, metadata: { recipientId, duty }
    })) });
    return write.count > 0;
  }

  async queueApprovalDuties(
    tx: Prisma.TransactionClient,
    claim: Pick<ExpenseClaim, "id" | "projectId" | "status" | "approvalInstanceId">,
    round: { id: string; frozenNodes: unknown; currentNodeIndex?: number },
    actorUserId: string,
    anchor?: string
  ) {
    const nodes = round.frozenNodes;
    if (claim.status !== "approval_pending" || claim.approvalInstanceId !== round.id ||
        (!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes))) return false;
    const returnEpoch = await approvalRoundReturnEpoch(tx, round.id);
    const recipients = await loadExpenseApprovalCandidateIds(tx, claim.projectId, nodes);
    const rows = activeApprovalNodeIndexes(nodes, round.currentNodeIndex ?? 0).flatMap(index => {
      const dedupKey = dutyNodeDedupKey(index, returnEpoch);
      return recipients[index].map(recipientId => ({
        id: anchor
          ? auditDutyNoticeId(approvalKind, claim.id, round.id, dedupKey, anchor, recipientId)
          : auditDutyNoticeId(approvalKind, claim.id, round.id, dedupKey, recipientId),
        action: "queued",
        businessType: approvalKind,
        businessId: claim.id,
        actorUserId,
        metadata: {
          recipientId,
          approvalInstanceId: round.id,
          approvalDutyIndex: index,
          ...(returnEpoch > 0 ? { returnEpoch } : {})
        }
      }));
    });
    if (!rows.length) return false;
    return (await tx.auditLog.createMany({ skipDuplicates: true, data: rows })).count > 0;
  }

  async queueApprovalCorrection(
    tx: Prisma.TransactionClient,
    claimId: string,
    round: { id: string; applicantUserId: string },
    actorUserId: string
  ) {
    return (await tx.auditLog.createMany({ skipDuplicates: true, data: [{
      id: auditDutyNoticeId(approvalKind, claimId, round.id, "correction", round.applicantUserId),
      action: "queued", businessType: approvalKind, businessId: claimId, actorUserId,
      metadata: { recipientId: round.applicantUserId, approvalInstanceId: round.id, duty: "correction" }
    }] })).count > 0;
  }

  async reconcilePendingApprovalDuties(): Promise<void> {
    await this.reconcilePendingApprovalDutiesInternal(true);
  }

  private async reconcilePendingApprovalDutiesInternal(dispatchAfterReconcile: boolean): Promise<boolean> {
    if (this.approvalReconcileBusy || this.isWriteFrozen()) return false;
    this.approvalReconcileBusy = true;
    let enqueuedAny = false;
    try {
      // A newly staffed duty enters the same persistent queue as a duty that
      // had an assignee at submission. Migrated frozen candidates are not reseated.
      const claims = await this.prisma.expenseClaim.findMany({
        where: { OR: [parallelReimbursementWhere, parallelLoanWhere, projectIncidentalExpenseWhere],
          status: "approval_pending", voidedAt: null, approvalInstanceId: { not: null },
          ...(this.approvalCursor ? { id: { gt: this.approvalCursor } } : {}) },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 100
      });
      this.approvalCursor = claims.length === 100 ? claims.at(-1)?.id : undefined;
      for (const { id } of claims) await this.prisma.$transaction(async tx => {
        await this.lockDuty(tx, id);
        const claim = await tx.expenseClaim.findUnique({
          where: { id },
          select: { id: true, status: true, claimType: true, projectId: true, approvalInstanceId: true,
            actualPurchaseBatchId: true, generalProcurementId: true, linkedProcurementKind: true, voidedAt: true }
        });
        if (!claim?.approvalInstanceId || claim.status !== "approval_pending" || claim.voidedAt ||
            !supportsExpenseParallelApproval(claim)) return;
        const round = await tx.approvalInstance.findUnique({ where: { id: claim.approvalInstanceId } });
        const nodes: unknown = round?.frozenNodes;
        if (!round || round.status !== "in_progress" || round.businessType !== "expense_claim" ||
            round.flowType !== "expense_claim.approve" || round.businessId !== claim.id ||
            (!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes)) ||
            !nodes.some(node => node.candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE)) return;
        if (await this.queueApprovalDuties(tx, claim, round, round.applicantUserId)) {
          enqueuedAny = true;
        }
      });
      return enqueuedAny;
    } catch {
      this.logger.warn("费用审批待办通知同步暂未完成，保留记录以供核对");
      return enqueuedAny;
    } finally {
      try {
        if (dispatchAfterReconcile) {
          await this.afterCommit();
        }
      } finally {
        this.approvalReconcileBusy = false;
      }
    }
  }

  private async lockDuty(tx: Prisma.TransactionClient, businessId: string) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${businessId} FOR UPDATE`);
  }

  async afterCommit() {
    if (this.isWriteFrozen()) return;
    await this.runAfterCommit("费用资金办理通知暂未完成，保留记录以供核对", async () => {
      await dispatchAuditDutyNotices(this.prisma, this.sms, kind,
        (tx, businessId) => this.lockDuty(tx, businessId), (tx, intent) => this.currentMessage(tx, intent));
    });
    await this.runAfterCommit("费用审批通知暂未完成，保留记录以供核对", async () => {
      await dispatchAuditDutyNotices(this.prisma, this.sms, approvalKind,
        (tx, businessId) => this.lockDuty(tx, businessId), (tx, intent) => this.currentApprovalMessage(tx, intent));
    });
  }

  private noticeAccess() {
    return {
      prisma: this.prisma, sms: this.sms, kind, scope: { duty: "payment" },
      lockDuty: (tx: Prisma.TransactionClient, id: string) => this.lockDuty(tx, id),
      currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => this.currentMessage(tx, intent)
    };
  }

  notificationStatus(id: string, actorId: string) {
    return auditDutyNoticeStatus(this.noticeAccess(), id, actorId);
  }

  async retry(id: string, actorId: string, attemptId: string) {
    const result = await retryFailedAuditDutyNotice(this.noticeAccess(), id, actorId, attemptId);
    if (result.enqueued) void this.afterCommit();
    return result.status;
  }

  private approvalNoticeAccess(approvalDutyIndex?: number, approvalInstanceId?: string) {
    const scope: Record<string, string | number> = {};
    if (approvalInstanceId !== undefined) scope.approvalInstanceId = approvalInstanceId;
    if (approvalDutyIndex !== undefined) scope.approvalDutyIndex = approvalDutyIndex;
    else if (approvalInstanceId !== undefined) scope.duty = "correction";
    return {
      prisma: this.prisma, sms: this.sms, kind: approvalKind, scope,
      lockDuty: (tx: Prisma.TransactionClient, id: string) => this.lockDuty(tx, id),
      currentMessage: (tx: Prisma.TransactionClient, intent: AuditLog) => this.currentApprovalMessage(tx, intent)
    };
  }

  approvalStatus(id: string, actorId: string, approvalDutyIndex?: number, approvalInstanceId?: string) {
    return auditDutyNoticeStatus(this.approvalNoticeAccess(approvalDutyIndex, approvalInstanceId), id, actorId);
  }

  async retryApproval(id: string, actorId: string, attemptId: string, approvalDutyIndex?: number, approvalInstanceId?: string) {
    const result = await retryFailedAuditDutyNotice(this.approvalNoticeAccess(approvalDutyIndex, approvalInstanceId), id, actorId, attemptId);
    if (result.enqueued) await this.afterCommit();
    return (await this.approvalStatus(id, actorId, approvalDutyIndex, approvalInstanceId)) ?? result.status;
  }

  private async currentApprovalMessage(tx: Prisma.TransactionClient, intent: AuditLog): Promise<DutyDispatchMessage | null> {
    const data = intent.metadata as Prisma.JsonObject | null;
    const recipientId = data?.recipientId;
    const instanceId = data?.approvalInstanceId;
    const nodeIndex = data?.approvalDutyIndex;
    if (!intent.businessId || typeof recipientId !== "string" || typeof instanceId !== "string") return null;
    const claim = await tx.expenseClaim.findUnique({
      where: { id: intent.businessId },
      select: { id: true, projectId: true, claimType: true, generalProcurementId: true, linkedProcurementKind: true, actualPurchaseBatchId: true,
        approvalInstanceId: true, status: true, voidedAt: true }
    });
    if (data?.duty === "correction") {
      if (!claim || claim.voidedAt || !["draft", "rejected"].includes(claim.status)) return null;
      const round = await tx.approvalInstance.findFirst({
        where: { businessId: claim.id, businessType: "expense_claim", flowType: "expense_claim.approve" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, status: true, applicantUserId: true }
      });
      if (round?.id !== instanceId || round.applicantUserId !== recipientId ||
          round.status !== (claim.status === "draft" ? "returned" : "rejected")) return null;
      const user = await tx.user.findUnique({ where: { id: recipientId }, select: { phone: true, isActive: true } });
      return user?.isActive ? { phone: user.phone ?? "" } : null;
    }
    if (typeof nodeIndex !== "number" || !Number.isInteger(nodeIndex)) return null;
    if (!claim || !supportsExpenseParallelApproval(claim) || claim.voidedAt ||
        claim.status !== "approval_pending" || claim.approvalInstanceId !== instanceId) return null;
    const round = await tx.approvalInstance.findUnique({
      where: { id: instanceId },
      select: { status: true, businessId: true, businessType: true, flowType: true, frozenNodes: true, currentNodeIndex: true }
    });
    const nodes: unknown = round?.frozenNodes;
    if (round?.status !== "in_progress" || round.businessId !== claim.id || round.businessType !== "expense_claim" ||
        round.flowType !== "expense_claim.approve" ||
        (!isParallelApprovalRound(nodes) && !isSerialApprovalRound(nodes)) ||
        !activeApprovalNodeIndexes(nodes, round.currentNodeIndex).includes(nodeIndex)) return null;
    if (
      typeof data?.returnEpoch === "number" &&
      Number.isInteger(data.returnEpoch) &&
      data.returnEpoch !== (await approvalRoundReturnEpoch(tx, instanceId))
    ) {
      return null;
    }
    const node = nodes[nodeIndex];
    if (typeof node.name !== "string") return null;
    const user = await tx.user.findUnique({ where: { id: recipientId }, select: { phone: true, isActive: true } });
    if (!user?.isActive) return null;
    const roleScopes = await loadExpenseApprovalRoleScopes(tx, recipientId, claim.projectId);
    const identity = resolveExpenseParallelDutyIdentity({ node, actorUserId: recipientId, actorRoleScopes: roleScopes });
    if (!identity) return null;
    const project = claim.projectId ? await tx.project.findUnique({
      where: { id: claim.projectId }, select: { isActive: true, name: true }
    }) : null;
    if (claim.projectId && !project?.isActive) return null;
    const message = await expenseReminderIntent(tx, claim.id, {
      projectId: claim.projectId, projectName: project?.name, dutyName: node.name,
      businessLabel: claim.claimType === "reimbursement" ? "费用报销"
        : claim.claimType === "loan" ? "暂支备用金"
          : claim.generalProcurementId ? "综合采购付款" : "无合同直接付款"
    });
    return message ? { phone: user.phone ?? "", intent: message } : null;
  }

  private async currentMessage(tx: Prisma.TransactionClient, intent: AuditLog): Promise<AuditDutySmsMessage | null> {
    const id = intent.businessId;
    const data = intent.metadata as Prisma.JsonObject | null;
    const recipientId = data?.recipientId;
    if (!id || typeof recipientId !== "string") return null;
    const claim = await tx.expenseClaim.findUnique({ where: { id } });
    if (!claim || claim.voidedAt) return null;
    let refundedAmountCents = 0n;
    if (
      claim.claimType !== "loan" &&
      claim.fundedAmountCents > 0n &&
      typeof tx.expenseClaimPaymentExecution?.findMany === "function" &&
      typeof tx.paymentExecutionRefund?.aggregate === "function"
    ) {
      const executions = await tx.expenseClaimPaymentExecution.findMany({
        where: { expenseClaimId: claim.id, status: "confirmed" },
        select: { id: true }
      });
      if (executions.length) {
        const refunded = await tx.paymentExecutionRefund.aggregate({
          where: {
            executionType: "expense_claim_payment_execution",
            expenseClaimPaymentExecutionId: { in: executions.map((item) => item.id) }
          },
          _sum: { amountCents: true }
        });
        refundedAmountCents = refunded._sum.amountCents ?? 0n;
      }
    }
    const duty = expenseClaimFundingDuty({ ...claim, refundedAmountCents }, true);
    if (!duty || duty.duty !== data?.duty) return null;
    const isPublicCashDuty = duty.duty === "loan_public_cash_disbursement" || duty.duty === "payment_public_cash";
    const project = claim.projectId
      ? await tx.project.findUnique({ where: { id: claim.projectId }, select: { isActive: true, name: true } })
      : null;
    if (claim.projectId && !project?.isActive) return null;
    if (isPublicCashDuty) {
      const cash = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      if (cash?.publicCashCustody?.currentCustodianId !== recipientId) return null;
      if (typeof tx.position?.findMany === "function" && typeof tx.userPosition?.findFirst === "function") {
        const cdPositions = await tx.position.findMany({ where: { key: "comprehensive_director" }, select: { id: true } });
        const assignment = cdPositions.length
          ? await tx.userPosition.findFirst({
              where: { userId: recipientId, projectId: null, positionId: { in: cdPositions.map(row => row.id) } },
              select: { id: true }
            })
          : null;
        if (!assignment) return null;
      }
    } else if (claim.projectId) {
      const assignments = await loadEffectiveProjectApprovalAssignments(tx, claim.projectId, roles, recipientId);
      if (!assignments.some(row => row.userIsActive && row.userId === recipientId)) return null;
    } else {
      const financePositions = await tx.position.findMany({
        where: { key: { in: roles } },
        select: { id: true }
      });
      const globalFinance = financePositions.length
        ? await tx.userPosition.findFirst({
            where: { userId: recipientId, projectId: null, positionId: { in: financePositions.map(row => row.id) } },
            select: { id: true }
          })
        : null;
      if (!globalFinance) return null;
    }
    const user = await tx.user.findUnique({ where: { id: recipientId }, select: { phone: true, isActive: true } });
    if (!user?.isActive) return null;
    const lines = claim.claimType === "reimbursement" ? await tx.expenseClaimLine.findMany({
      where: { expenseClaimId: claim.id }, select: { expenseCategory: true, amountCents: true },
      orderBy: { sortOrder: "asc" }, take: 3
    }) : [];
    const payerLabel = claim.paymentSubjectNameSnapshot
      ?? claim.companyEntityNameSnapshot
      ?? (claim.loanFundingChannel === "public_cash" ? "公共现金" : claim.claimType === "loan" ? "公司账户" : "待付款时确定");
    return {
      phone: user.phone ?? "",
      smsRoute: { domain: "payment_execution", kind: "duty" },
      intent: {
        businessLabel: claim.claimType === "loan" ? "暂支待办" : "费用待办", dutyName: duty.label, businessCode: claim.code,
        scopeName: project?.name ?? "公司日常（无项目）", initiatorName: claim.applicantNameSnapshot,
        subject: claim.claimType === "reimbursement" ? "费用报销" : claim.claimType === "loan" ? "暂支备用金" : "零星费用",
        participants: [payerLabel, resolveExpensePayeeName(claim) ?? claim.applicantNameSnapshot],
        amountText: `${formatMoneyCentsAsPlainYuan(duty.remaining)} 元`,
        totalText: `${formatMoneyCentsAsPlainYuan(claim.requestedAmountCents)} 元`,
        details: lines.map(line => `${line.expenseCategory.trim().replace(/\s+/gu, " ").slice(0, 24)} ${formatMoneyCentsAsPlainYuan(line.amountCents)} 元`),
        targetPath: approvalDutyTarget("expense", claim.id)
      }
    };
  }
}
