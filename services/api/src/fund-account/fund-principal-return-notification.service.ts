import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { Prisma, type ApprovalInstance, type AuditLog, type RegisteredPrincipalReturnApplication } from "@prisma/client";
import { approvalRoundReturnEpoch, auditDutyNoticeId, auditDutyNoticeStatus, collectAuditDutyDigestCandidates, dispatchAuditDutyNotices, dutyNodeDedupKey, retryFailedAuditDutyNotice, type AuditDutySmsMessage } from "../approval/audit-duty-notification-delivery";
import type { DutyBatchDispatchResult, DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import { approvalDutyTarget } from "../approval/approval-duty-sms-intent";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { DutyNotificationPollingBase } from "../approval/duty-notification-polling.base";
import type { FrozenApprovalNode } from "../approval/approval-review-identity";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { currentFundCompanyRoles } from "./fund-account-duty";
import { currentPublicCashCustodian } from "./public-cash-custodian";
import { PRINCIPAL_RETURN_BUSINESS_TYPE, PRINCIPAL_RETURN_REVIEW_ACTION,
  principalReturnPrimaryDutyScopeKeys, resolvePrincipalReturnReviewIdentity } from "./fund-principal-return.service";

const KIND = "principal_return_duty_notification";
type Tx = Prisma.TransactionClient;
type Duty = { kind: "review"; nodeIndex: number } | { kind: "pay" };

@Injectable()
export class FundPrincipalReturnNotificationService extends DutyNotificationPollingBase {
  constructor(prisma: PrismaService, sms: ApprovalSmsService) {
    super(prisma, sms);
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return [KIND];
  }

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["finance"];
  }

  protected runPollingTick(): Promise<void> {
    return this.afterCommit();
  }

  protected override dispatchOutboxBatch(_kind: string, intentIds: readonly string[]): Promise<DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) return Promise.resolve({ deferredIntentIds: [...intentIds] });
    const access = this.noticeAccess();
    return dispatchAuditDutyNotices(
      this.prisma,
      this.sms,
      KIND,
      access.lockDuty,
      access.currentMessage,
      undefined,
      intentIds
    );
  }

  protected override collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) return Promise.resolve([]);
    const access = this.noticeAccess();
    return collectAuditDutyDigestCandidates(
      this.prisma,
      KIND,
      access.lockDuty,
      access.currentMessage,
      undefined,
      (intent) => {
        const meta = (intent.metadata ?? {}) as Prisma.JsonObject;
        if (meta.kind !== "review" || typeof meta.roundId !== "string" || typeof meta.nodeIndex !== "number") return undefined;
        return { kind: "approval_instance", approvalInstanceId: meta.roundId, nodeIndex: meta.nodeIndex };
      }
    );
  }

  async queueReview(tx: Tx, row: RegisteredPrincipalReturnApplication, actorId: string) {
    const round = await tx.approvalInstance.findUnique({ where: {id: row.approvalInstanceId} });
    if (!round || row.status !== "pending" || !["in_progress", "approval_pending"].includes(round.status) ||
        round.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE || round.businessId !== row.id ||
        (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) return;
    const nodes = round.frozenNodes as unknown[];
    for (const nodeIndex of activeApprovalNodeIndexes(nodes, round.currentNodeIndex)) {
      const node = nodes[nodeIndex] as FrozenApprovalNode;
      const now = new Date();
      const [holders, delegates] = await Promise.all([
        this.assigned(tx, node.roleKeys as string[], row.projectId),
        tx.approvalDelegation.findMany({
          where: {actionKey: PRINCIPAL_RETURN_REVIEW_ACTION, resourceType: PRINCIPAL_RETURN_BUSINESS_TYPE,
            resourceId: `${round.id}:${nodeIndex}`, enabled: true, startsAt: {lte: now}, endsAt: {gt: now}},
          select: {toUserId: true},
        }),
      ]);
      await this.queue(tx, row, round, {kind: "review", nodeIndex}, [...holders, ...delegates.map(item => item.toUserId)], actorId);
    }
  }

  async queuePayment(tx: Tx, row: RegisteredPrincipalReturnApplication, actorId: string) {
    const round = await tx.approvalInstance.findUnique({where: {id: row.approvalInstanceId}});
    if (!round || round.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE || round.businessId !== row.id) return;
    const originKind = await this.originAccountKind(tx, row);
    const payRoles = originKind === "public_cash" ? ["comprehensive_director"] : ["finance_staff"];
    await this.queue(tx, row, round, {kind: "pay"}, await this.assigned(tx, payRoles, null), actorId);
  }

  private async originAccountKind(tx: Tx, row: Pick<RegisteredPrincipalReturnApplication, "sourceKind" | "sourceId">): Promise<"public_cash" | "company"> {
    if (row.sourceKind === "advance_receipt" && typeof tx.registeredFundAdvanceReceipt?.findUnique === "function") {
      const receipt = await tx.registeredFundAdvanceReceipt.findUnique({
        where: { id: row.sourceId },
        select: { account: { select: { kind: true } } }
      });
      if (receipt?.account?.kind === "public_cash") return "public_cash";
      return "company";
    }
    if (row.sourceKind === "payment_advance" && typeof tx.registeredPaymentProjectAdvance?.findUnique === "function") {
      const advance = await tx.registeredPaymentProjectAdvance.findUnique({
        where: { executionId: row.sourceId },
        select: { account: { select: { kind: true } } }
      });
      if (advance?.account?.kind === "public_cash") return "public_cash";
      return "company";
    }
    return "company";
  }

  async status(applicationId: string, actorId: string, key: string) {
    return {notice: await auditDutyNoticeStatus(this.noticeAccess(this.parseDuty(key)), applicationId, actorId)};
  }

  async retry(applicationId: string, actorId: string, key: string, attemptId: string) {
    const access = this.noticeAccess(this.parseDuty(key));
    if (!await auditDutyNoticeStatus(access, applicationId, actorId)) {
      throw new ConflictException("当前待办或短信记录已变化，请刷新");
    }
    const result = await retryFailedAuditDutyNotice(access, applicationId, actorId, attemptId);
    if (!result.enqueued) return result.status;
    await this.afterCommit();
    return await auditDutyNoticeStatus(access, applicationId, actorId) ?? result.status;
  }

  private parseDuty(key: string): Duty {
    if (key === "pay") return {kind: "pay"};
    const node = /^review-([0-3])$/u.exec(key);
    if (!node) throw new BadRequestException("短信职责无法核对");
    return {kind: "review", nodeIndex: Number(node[1])};
  }

  private noticeAccess(duty?: Duty) {
    return {
      prisma: this.prisma, sms: this.sms, kind: KIND,
      ...(duty ? {scope: {...duty}} : {}),
      lockDuty: async (tx: Tx, id: string) => {
        await tx.$queryRaw`SELECT id FROM public."RegisteredPrincipalReturnApplication" WHERE id = ${id} FOR UPDATE`;
      },
      currentMessage: (tx: Tx, intent: AuditLog) => this.currentMessage(tx, intent),
      canAccess: async (tx: Tx, intent: AuditLog) => Boolean(await this.readCurrentDuty(tx, intent)),
    };
  }

  async afterCommit() {
    if (this.isWriteFrozen()) return;
    try {
      const access = this.noticeAccess();
      await dispatchAuditDutyNotices(this.prisma, this.sms, KIND, access.lockDuty, access.currentMessage);
    } catch {
      this.logger.warn("垫资本金归还待办短信暂未完成，保留记录以供核对");
    }
  }

  private async assigned(tx: Tx, roleKeys: string[], projectId: string | null) {
    const positions = await tx.position.findMany({where: {key: {in: roleKeys}}, select: {id: true, key: true}});
    const projectManager = positions.find(position => position.key === "project_manager");
    const projectDuty = projectId && projectManager ? {projectId, positionId: projectManager.id} : null;
    const [members, assignments] = await Promise.all([
      projectDuty ? tx.projectMember.findMany({where: {projectId: projectDuty.projectId, positionKey: "project_manager"},
        select: {userId: true}}) : [],
      tx.userPosition.findMany({where: {OR: [
        {projectId: null, positionId: {in: positions.filter(position => position.key !== "project_manager").map(position => position.id)}},
        ...(projectDuty ? [projectDuty] : []),
      ]}, select: {userId: true}}),
    ]);
    return [...members, ...assignments].map(item => item.userId);
  }

  private async queue(tx: Tx, row: RegisteredPrincipalReturnApplication, round: ApprovalInstance, duty: Duty,
      recipients: string[], actorId: string) {
    const returnEpoch = duty.kind === "review" ? await approvalRoundReturnEpoch(tx, round.id) : 0;
    const data: Prisma.AuditLogCreateManyInput[] = [];
    for (const recipientId of new Set(recipients)) {
      if (!await this.currentDuty(tx, row, round, duty, recipientId)) continue;
      data.push({id: this.intentId(round.id, duty, recipientId, returnEpoch), actorUserId: actorId, action: "queued",
        businessType: KIND, businessId: row.id, metadata: {roundId: round.id, recipientId, ...duty, ...(duty.kind === "review" && returnEpoch > 0 ? { returnEpoch } : {})}});
    }
    if (data.length) await tx.auditLog.createMany({data, skipDuplicates: true});
  }

  private intentId(roundId: string, duty: Duty, recipientId: string, returnEpoch = 0) {
    return auditDutyNoticeId(
      KIND,
      roundId,
      duty.kind,
      duty.kind === "review" ? dutyNodeDedupKey(duty.nodeIndex, returnEpoch) : "",
      recipientId
    );
  }

  private async currentDuty(tx: Tx, row: RegisteredPrincipalReturnApplication, round: ApprovalInstance, duty: Duty, recipientId: string) {
    if (duty.kind === "pay") {
      if (round.status !== "approved" || !["approved", "partially_paid"].includes(row.status) || !row.approvedYuan?.gt(row.paidYuan)) {
        return null;
      }
      const roles = await currentFundCompanyRoles(tx, recipientId);
      const originKind = await this.originAccountKind(tx, row);
      if (originKind === "public_cash") {
        if (!roles.includes("comprehensive_director")) return null;
        if (typeof tx.registeredFundAccount?.findUnique === "function") {
          const cashAccount = await tx.registeredFundAccount.findUnique({ where: { scopeKey: "public_cash" }, select: { id: true } });
          if (cashAccount) {
            const custodian = await currentPublicCashCustodian(tx, cashAccount.id);
            if (!custodian || custodian !== recipientId) return null;
          }
        }
        const payable = await principalReturnPrimaryDutyScopeKeys(tx, recipientId, roles);
        return payable.includes("public_cash") ? "登记实际归还" : null;
      }
      if (!roles.includes("finance_staff")) return null;
      const payable = await principalReturnPrimaryDutyScopeKeys(tx, recipientId, roles);
      return payable.some(scope => scope !== "public_cash") ? "登记实际归还" : null;
    }
    if (row.status !== "pending" || !["in_progress", "approval_pending"].includes(round.status) ||
        (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) ||
        !activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).includes(duty.nodeIndex)) return null;
    const node = (round.frozenNodes as unknown[])[duty.nodeIndex] as FrozenApprovalNode;
    const review = await resolvePrincipalReturnReviewIdentity(tx, recipientId, row.projectId, round.id, duty.nodeIndex, node);
    if (!review || (row.createdByUserId === recipientId && review.identity.viaAssignment)) return null;
    return typeof node.name === "string" ? node.name : "本金归还审批";
  }

  private async readCurrentDuty(tx: Tx, intent: AuditLog) {
    const intentMeta = (intent.metadata ?? {}) as Prisma.JsonObject;
    const {roundId, recipientId, kind, nodeIndex} = intentMeta;
    const duty: Duty | null = kind === "pay" ? {kind} :
      kind === "review" && typeof nodeIndex === "number" && Number.isInteger(nodeIndex) ? {kind, nodeIndex} : null;
    if (!intent.businessId || typeof recipientId !== "string" || typeof roundId !== "string" || !duty) return null;
    const rawEpoch = intentMeta.returnEpoch;
    const returnEpoch = duty.kind === "review" && typeof rawEpoch === "number" && Number.isInteger(rawEpoch) && rawEpoch > 0 ? rawEpoch : 0;
    const [row, round] = await Promise.all([
      tx.registeredPrincipalReturnApplication.findUnique({where: {id: intent.businessId}}),
      tx.approvalInstance.findUnique({where: {id: roundId}}),
    ]);
    if (!row || row.approvalInstanceId !== roundId || !round || round.businessId !== row.id ||
        round.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE) return null;
    const dutyName = await this.currentDuty(tx, row, round, duty, recipientId);
    if (!dutyName) return null;

    const originalId = this.intentId(roundId, duty, recipientId, returnEpoch);
    let attempt = intent;
    const visited = new Set<string>();
    for (;;) {
      const meta = (attempt.metadata ?? {}) as Prisma.JsonObject;
      if (attempt.action !== "queued" || attempt.businessType !== KIND || attempt.businessId !== intent.businessId ||
          meta.roundId !== roundId || meta.recipientId !== recipientId || meta.kind !== kind || meta.nodeIndex !== nodeIndex ||
          meta.returnEpoch !== rawEpoch ||
          visited.has(attempt.id)) return null;
      if (attempt.id === originalId) return meta.retryOf === undefined ? {row, duty, recipientId, dutyName} : null;
      if (typeof meta.retryOf !== "string" || attempt.id !== auditDutyNoticeId(KIND, meta.retryOf, "retry")) return null;
      visited.add(attempt.id);
      const [prior, failure] = await Promise.all([
        tx.auditLog.findUnique({where: {id: meta.retryOf}}),
        tx.auditLog.findUnique({where: {id: auditDutyNoticeId(KIND, meta.retryOf, "terminal")}}),
      ]);
      if (!prior || !failure || failure.action !== "failed" || failure.businessType !== KIND ||
          failure.businessId !== intent.businessId || (failure.metadata as Prisma.JsonObject | null)?.intentId !== prior.id) return null;
      attempt = prior;
    }
  }

  private async currentMessage(tx: Tx, intent: AuditLog): Promise<AuditDutySmsMessage | null> {
    const current = await this.readCurrentDuty(tx, intent);
    if (!current) return null;
    const {row, duty, recipientId, dutyName} = current;
    const recipient = await tx.user.findUnique({where: {id: recipientId}, select: {phone: true, isActive: true}});
    if (!recipient?.isActive || !recipient.phone) return null;
    const [originator, project] = await Promise.all([
      tx.user.findUnique({where: {id: row.createdByUserId}, select: {name: true}}),
      row.projectId ? tx.project.findUnique({where: {id: row.projectId}, select: {name: true}}) : null,
    ]);
    return {phone: recipient.phone, intent: {
      businessLabel: "垫资本金归还", businessCode: "垫资本金归还", dutyName,
      scopeName: project?.name ?? "公司日常", initiatorName: originator?.name ?? "发起人待核对",
      subject: dutyName, participants: [row.contributorName],
      amountText: `${(duty.kind === "pay" ? row.approvedYuan!.minus(row.paidYuan) : row.requestedYuan).toFixed(4)} 元`,
      targetPath: approvalDutyTarget("principalReturn", row.id),
    }};
  }
}
