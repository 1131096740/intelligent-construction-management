import { PRINCIPAL_RETURN_BUSINESS_TYPE } from "../fund-account/fund-principal-return.service";
import { createPrincipalReturnDelegation, loadPrincipalReturnDelegationDuty, principalReturnDelegationOptions } from "./principal-return-delegation";
import { createFundReviewDelegation, fundReviewDelegationCapability, fundReviewDutyOptions, isFundReviewDuty } from "../fund-account/fund-account-delegation";
import { FUND_REVIEW_RESOURCE } from "../fund-account/fund-account-duty";
import { GENERAL_REQUEST_DUTY_RESOURCE, generalRequestDutyIdentity } from "../general-procurement/general-procurement-request-access";
import { GeneralProcurementRequestNotificationService } from "../general-procurement/general-procurement-request-notification.service";
import {SpotProcurementApprovalNotificationService} from "../spot-procurement/spot-procurement-approval-notification.service";
import {Prisma} from "@prisma/client";
import {activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound} from "./parallel-approval-protocol";
import {loadEffectiveProjectApprovalAssignments} from "./project-approval-assignments";
import {SPOT_APPROVAL_DUTY_RESOURCE} from "./spot-approval-duty-access";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { BUSINESS_ACTIONS, type BusinessAction } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import {
  activeApprovalDelegatorIds,
  type ActiveApprovalDelegationClient
} from "./active-approval-delegations";
import { isSuperAdminUser } from "./approval-review-identity";
import { CreateApprovalDelegationDto } from "./dto/create-approval-delegation.dto";

@Injectable()
export class ApprovalDelegationService {
  constructor(
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly projectVisibility?: ProjectVisibilityService,
    @Optional() private readonly notifications?: SpotProcurementApprovalNotificationService,
    @Optional() private readonly generalNotifications?: GeneralProcurementRequestNotificationService
  ) {}

  async create(fromUserId: string, input: CreateApprovalDelegationDto) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to create approval delegation");
    }

    if (input.resourceType === PRINCIPAL_RETURN_BUSINESS_TYPE) return createPrincipalReturnDelegation(this.prisma, this.audit, fromUserId, input);
    if (input.resourceType === FUND_REVIEW_RESOURCE) return createFundReviewDelegation(this.prisma, this.audit, fromUserId, input);
    if (input.resourceType === GENERAL_REQUEST_DUTY_RESOURCE) return this.createGeneralDutyDelegation(fromUserId, input);
    if (input.resourceType === SPOT_APPROVAL_DUTY_RESOURCE) return this.createDutyDelegation(fromUserId, input);
    const scope = delegationScope(input);
    if (scope) {
      throw new BadRequestException("当前不支持该委托作用域，请选择需要委托的具体审批职责");
    }

    if (!input.toUserId || input.toUserId === fromUserId) {
      throw new BadRequestException("请选择需要委托的审批接收人，不能委托给自己");
    }

    const sameProjectUserIds = await this.sameProjectUserIds(fromUserId);
    if (!sameProjectUserIds.includes(input.toUserId)) {
      throw new ForbiddenException("只能委托给同项目可协作人员，请重新选择接收人");
    }

    const targetUser = await this.prisma.user.findFirst({
      where: { id: input.toUserId, isActive: true },
      select: { id: true }
    });
    if (!targetUser) {
      throw new NotFoundException("委托接收人不存在或已停用，请重新选择");
    }
    if (await isSuperAdminUser(this.prisma, input.toUserId)) {
      throw new ForbiddenException("技术管理员不能作为业务审批接收人，请重新选择");
    }

    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);

    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      throw new BadRequestException("委托有效期不正确，请重新选择开始和结束时间");
    }

    if (endsAt <= startsAt) {
      throw new BadRequestException("委托结束时间必须晚于开始时间");
    }

    throw new BadRequestException("请选择明确的审批职责，不能创建无范围委托");
  }


  private async generalDuty(tx: Prisma.TransactionClient, userId: string, resourceId: string, lock: boolean) {
    const match = /^([^:]+):(0|[1-9][0-9]*)$/.exec(resourceId);
    if (!match) return null;
    if (lock) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${match[1]} FOR UPDATE`);
    const round = await tx.approvalInstance.findUnique({ where: { id: match[1] } });
    if (!round || round.businessType !== "general_procurement") return null;
    const row = await tx.generalProcurement.findUnique({ where: { id: round.businessId } });
    if (!row || row.requestProtocolVersion !== 2 || row.approvalInstanceId !== round.id || row.status !== "approval_pending" || round.status !== "in_progress") throw new ForbiddenException("该综合采购审批职责已结束或无权委托");
    const identity = await generalRequestDutyIdentity(tx, this.projectVisibility ?? new ProjectVisibilityService(this.prisma!), row, round, Number(match[2]), userId, false, lock);
    if (!identity) throw new ForbiddenException("当前账号不是该职责的有效审批人");
    const project = row.projectId ? await tx.project.findUnique({ where: { id: row.projectId }, select: { name: true } }) : null;
    const node = (round.frozenNodes as Array<Record<string, unknown>>)[Number(match[2])];
    return { row, round, label: `${project?.name ?? "公司日常"} · ${row.code} · ${String(node.name)}` };
  }

  private async createGeneralDutyDelegation(fromUserId: string, input: CreateApprovalDelegationDto) {
    if (!this.prisma) throw new BadRequestException("委托服务暂不可用，请稍后重试");
    const scope = delegationScope(input);
    if (!scope || scope.actionKey !== "general_procurement.approve" || scope.resourceType !== GENERAL_REQUEST_DUTY_RESOURCE || !input.toUserId || input.toUserId === fromUserId) throw new BadRequestException("请选择明确的综合采购审批职责和其他启用接收人");
    const startsAt = new Date(input.startsAt), endsAt = new Date(input.endsAt);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt || endsAt <= new Date()) throw new BadRequestException("委托有效期不正确，请填写尚未结束的起止时间");
    const result = await this.prisma.$transaction(async tx => {
      const duty = await this.generalDuty(tx, fromUserId, scope.resourceId, true);
      if (!duty) throw new ForbiddenException("该综合采购审批职责不存在或无权委托");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${input.toUserId} FOR SHARE`);
      const target = await tx.user.findUnique({ where: { id: input.toUserId }, select: { isActive: true } });
      if (!target?.isActive) throw new BadRequestException("委托接收人不存在或已停用，请重新选择");
      if (duty.round.applicantUserId === input.toUserId) {
        throw new ForbiddenException("不能将审批委托给单据申请人本人");
      }
      if (await isSuperAdminUser(tx, input.toUserId)) {
        throw new ForbiddenException("技术管理员不能作为业务审批接收人，请重新选择");
      }
      const delegation = await tx.approvalDelegation.create({ data: { fromUserId, toUserId: input.toUserId, startsAt, endsAt, ...scope } });
      await this.generalNotifications?.queueInTransaction(tx, duty.row, duty.round);
      await this.audit.record(tx, { actorUserId: fromUserId, action: "approval.delegation.create", businessType: "approval_delegation", businessId: delegation.id,
        metadata: { ...scope, toUserId: input.toUserId, dutyLabel: duty.label, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() } });
      return delegation;
    });
    await this.generalNotifications?.dispatchQueued().catch(() => undefined);
    return result;
  }

  private async duty(tx: Prisma.TransactionClient, userId: string, resourceId: string, lock: boolean) {
    const match = /^([^:]+):(0|[1-9][0-9]*)$/.exec(resourceId);
    if (!match) throw new BadRequestException("请选择明确的审批职责");
    const index = Number(match[2]);
    if (lock) await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${match[1]} FOR UPDATE`);
    const round = await tx.approvalInstance.findUnique({where: {id: match[1]}});
    if (!round || round.businessType !== "spot_procurement_version" || round.status !== "approval_pending" ||
        (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) ||
        !activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex).includes(index)) throw new ForbiddenException("该审批职责已结束或无权委托，请刷新后重试");
    const version = await tx.spotProcurementVersion.findUnique({where: {id: round.businessId}});
    const application = version ? await tx.spotProcurement.findUnique({where: {id: version.procurementId}}) : null;
    if (!application || application.currentVersionId !== round.businessId || application.status !== "approval_pending") throw new ForbiddenException("该审批职责已结束或无权委托，请刷新后重试");
    const node = (round.frozenNodes as Array<Record<string, unknown>>)[index];
    const assignments = await loadEffectiveProjectApprovalAssignments(tx, application.projectId, node.roleKeys as string[], userId);
    if (!assignments.some(row => row.userIsActive && row.userId === userId && row.projectId === application.projectId && (node.roleKeys as string[]).includes(row.roleKey))) throw new ForbiddenException("当前账号不是该职责的有效审批人");
    const project = await tx.project.findUnique({where: {id: application.projectId}, select: {name: true}});
    return {round, application, label: `${project?.name ?? "项目"} · ${application.code} · ${String(node.name)}`};
  }

  private async createDutyDelegation(fromUserId: string, input: CreateApprovalDelegationDto) {
    if (!this.prisma) throw new BadRequestException("委托服务暂不可用，请稍后重试");
    const scope = delegationScope(input);
    if (!scope || scope.actionKey !== "spot_procurement.approve" || !input.toUserId || input.toUserId === fromUserId) throw new BadRequestException("请选择明确的审批职责和其他启用接收人");
    const startsAt = new Date(input.startsAt); const endsAt = new Date(input.endsAt);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt || endsAt <= new Date()) throw new BadRequestException("委托有效期不正确，请填写尚未结束的起止时间");
    const result = await this.prisma.$transaction(async tx => {
      const duty = await this.duty(tx, fromUserId, scope.resourceId, true);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${input.toUserId} FOR SHARE`);
      const target = await tx.user.findUnique({where: {id: input.toUserId}, select: {isActive: true}});
      if (!target?.isActive) throw new BadRequestException("委托接收人不存在或已停用，请重新选择");
      if (duty.round.applicantUserId === input.toUserId || duty.application.applicantUserId === input.toUserId) {
        throw new ForbiddenException("不能将审批委托给单据申请人本人");
      }
      if (await isSuperAdminUser(tx, input.toUserId)) {
        throw new ForbiddenException("技术管理员不能作为业务审批接收人，请重新选择");
      }
      const delegation = await tx.approvalDelegation.create({data: {fromUserId, toUserId: input.toUserId, startsAt, endsAt, ...scope}});
      await this.notifications?.queueInTransaction(tx, duty.round, duty.application.projectId, duty.application.code);
      await this.audit.record(tx, {actorUserId: fromUserId, action: "approval.delegation.create", businessType: "approval_delegation", businessId: delegation.id,
        metadata: {...scope, toUserId: input.toUserId, dutyLabel: duty.label, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString()}});
      return delegation;
    });
    await this.notifications?.dispatchQueued().catch(() => undefined);
    return result;
  }

  async dutyCapability(userId: string, resourceId: string) {
    if (!this.prisma) return {canDelegate: false};
    const principalReturn = await loadPrincipalReturnDelegationDuty(this.prisma, userId, resourceId);
    if (principalReturn) return { canDelegate: true, actionKey: principalReturn.actionKey, resourceType: principalReturn.resourceType, resourceId };
    if (await isFundReviewDuty(this.prisma, resourceId)) { await fundReviewDelegationCapability(this.prisma as never, userId, resourceId); return { canDelegate: true, actionKey: "fund_account.balance.review", resourceType: FUND_REVIEW_RESOURCE, resourceId }; }
    if (await this.generalDuty(this.prisma as never, userId, resourceId, false)) return { canDelegate: true, actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE, resourceId };
    await this.duty(this.prisma as never, userId, resourceId, false);
    return {canDelegate: true, actionKey: "spot_procurement.approve", resourceType: SPOT_APPROVAL_DUTY_RESOURCE, resourceId};
  }

  async revokeCapability(userId: string, id: string) {
    const row = await this.prisma?.approvalDelegation.findUnique({where: {id}});
    return {canRevoke: Boolean(row && row.enabled && row.fromUserId === userId)};
  }

  async listDutyOptions(userId: string) {
    if (!this.prisma) return [];
    const rounds = await this.prisma.approvalInstance.findMany({where: {businessType: "spot_procurement_version", status: "approval_pending"}, orderBy: {createdAt: "desc"}});
    const result: Array<{value: string; label: string; actionKey: BusinessAction; resourceType: string}> = [
      ...await fundReviewDutyOptions(this.prisma as never, userId),
      ...await principalReturnDelegationOptions(this.prisma, userId),
    ];
    for (const round of rounds) {
      if (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) continue;
      for (const index of activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex)) {
        const value = `${round.id}:${index}`;
        try { const duty = await this.duty(this.prisma as never, userId, value, false); result.push({value, label: duty.label, actionKey: "spot_procurement.approve", resourceType: SPOT_APPROVAL_DUTY_RESOURCE}); }
        catch (error) { if (!(error instanceof ForbiddenException)) throw error; }
      }
    }
    const generalRounds = await this.prisma.approvalInstance.findMany({ where: { businessType: "general_procurement", status: "in_progress" }, orderBy: { createdAt: "desc" } });
    for (const round of generalRounds) {
      if (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes)) continue;
      for (const index of activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex)) {
        const value = `${round.id}:${index}`;
        try { const duty = await this.generalDuty(this.prisma as never, userId, value, false); if (duty) result.push({ value, label: duty.label, actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE }); }
        catch (error) { if (!(error instanceof ForbiddenException)) throw error; }
      }
    }
    return result;
  }

  async listForUser(userId: string) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list approval delegations");
    }

    const delegations = await this.prisma.approvalDelegation.findMany({
      where: { OR: [{ fromUserId: userId }, { toUserId: userId }] },
      orderBy: { createdAt: "desc" }
    });
    const userIds = [
      ...new Set(delegations.flatMap((delegation) => [delegation.fromUserId, delegation.toUserId]))
    ];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true }
        })
      : [];
    const nameById = new Map(users.map((user) => [user.id, user.name]));
    const scopedIds = delegations.filter(row => [SPOT_APPROVAL_DUTY_RESOURCE, FUND_REVIEW_RESOURCE, GENERAL_REQUEST_DUTY_RESOURCE, PRINCIPAL_RETURN_BUSINESS_TYPE].includes(row.resourceType ?? "")).map(row => row.id);
    const creationFacts = scopedIds.length ? await this.prisma.auditLog.findMany({where: {action: "approval.delegation.create", businessType: "approval_delegation", businessId: {in: scopedIds}}, orderBy: {createdAt: "asc"}, select: {businessId: true, metadata: true}}) : [];
    const labelById = new Map<string, string>();
    for (const fact of creationFacts) {
      const data = fact.metadata && typeof fact.metadata === "object" && !Array.isArray(fact.metadata) ? fact.metadata : {};
      if (fact.businessId && typeof data.dutyLabel === "string" && !labelById.has(fact.businessId)) labelById.set(fact.businessId, data.dutyLabel);
    }


    const reviewPathById = new Map<string, string>();
    for (const delegation of delegations) {
      if (delegation.resourceType === PRINCIPAL_RETURN_BUSINESS_TYPE && delegation.toUserId === userId && delegation.resourceId) {
        try {
          const duty = await loadPrincipalReturnDelegationDuty(this.prisma, userId, delegation.resourceId, false);
          if (duty) reviewPathById.set(delegation.id, `/垫资本金归还/${encodeURIComponent(duty.applicationId)}`);
        } catch (error) { if (!(error instanceof ForbiddenException)) throw error; }
        continue;
      }
      if (delegation.resourceType !== FUND_REVIEW_RESOURCE || delegation.toUserId !== userId || !delegation.resourceId) continue;
      try {
        const { resolveFundReviewIdentity } = await import("../fund-account/fund-account-duty");
        const roundId = delegation.resourceId.replace(/:0$/, "");
        const round = await this.prisma.approvalInstance.findUnique({ where: { id: roundId } });
        if (!round) continue;
        await resolveFundReviewIdentity(this.prisma as never, round.businessId, userId, round.id, false, undefined, { readOnly: true });
        reviewPathById.set(delegation.id, `/资金余额复核/${encodeURIComponent(round.businessId)}`);
      } catch { /* Expired, closed or revoked duties convey no entry. */ }
    }
    const targetMetaById = await this.resolveDelegationDocumentMetadata(delegations, reviewPathById);
    return delegations.map((delegation) => {
      const meta = targetMetaById.get(delegation.id);
      const reviewPath = reviewPathById.get(delegation.id);
      return {
        ...delegation,
        ...(reviewPath ? { reviewPath } : {}),
        ...(labelById.has(delegation.id) ? { scopeLabel: labelById.get(delegation.id) } : {}),
        projectName: meta?.projectName ?? null,
        summary: meta?.summary ?? labelById.get(delegation.id) ?? null,
        businessCode: meta?.businessCode ?? null,
        targetPath: reviewPath ?? meta?.targetPath ?? null,
        fromUserName: nameById.get(delegation.fromUserId) ?? "未知委托人",
        toUserName: nameById.get(delegation.toUserId) ?? "未知受托人"
      };
    });
  }

  private async resolveDelegationDocumentMetadata(
    delegations: Array<{
      id: string;
      resourceType: string | null;
      resourceId: string | null;
    }>,
    reviewPathById: ReadonlyMap<string, string>
  ) {
    type DelegationDocMeta = {
      projectName: string | null;
      summary: string | null;
      businessCode: string | null;
      targetPath: string | null;
    };
    const result = new Map<string, DelegationDocMeta>();
    if (!this.prisma || !delegations.length) return result;

    const roundIdFromResource = (resourceId: string | null) => {
      if (!resourceId) return null;
      const match = /^([^:]+):\d+$/.exec(resourceId);
      return match ? match[1] : resourceId;
    };

    const roundBackedTypes = new Set<string>([
      SPOT_APPROVAL_DUTY_RESOURCE,
      GENERAL_REQUEST_DUTY_RESOURCE,
      FUND_REVIEW_RESOURCE,
      PRINCIPAL_RETURN_BUSINESS_TYPE
    ]);
    const roundIds = [
      ...new Set(
        delegations
          .filter((d) => d.resourceType && roundBackedTypes.has(d.resourceType))
          .map((d) => roundIdFromResource(d.resourceId))
          .filter((id): id is string => Boolean(id))
      )
    ];

    const prismaOpt = this.prisma as unknown as {
      approvalInstance?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; businessType: true; businessId: true } }) => Promise<Array<{ id: string; businessType: string; businessId: string }>> };
      spotProcurementVersion?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; procurementId: true; reason: true } }) => Promise<Array<{ id: string; procurementId: string; reason: string }>> };
      spotProcurement?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; code: true; projectId: true } }) => Promise<Array<{ id: string; code: string; projectId: string }>> };
      generalProcurement?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; code: true; projectId: true; reason: true } }) => Promise<Array<{ id: string; code: string; projectId: string | null; reason: string }>> };
      registeredPrincipalReturnApplication?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; projectId: true; contributorName: true; reason: true } }) => Promise<Array<{ id: string; projectId: string | null; contributorName: string; reason: string }>> };
      fundAccountBalanceRegistration?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; accountId: true; asOfDate: true } }) => Promise<Array<{ id: string; accountId: string; asOfDate: string }>> };
      project?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>> };
    };

    const rounds =
      roundIds.length && typeof prismaOpt.approvalInstance?.findMany === "function"
        ? await prismaOpt.approvalInstance.findMany({
            where: { id: { in: roundIds } },
            select: { id: true, businessType: true, businessId: true }
          })
        : [];

    const roundById = new Map(rounds.map((r) => [r.id, r]));
    const spotVersionIds = [
      ...new Set(rounds.filter((r) => r.businessType === "spot_procurement_version").map((r) => r.businessId))
    ];
    const generalIds = [
      ...new Set(rounds.filter((r) => r.businessType === "general_procurement").map((r) => r.businessId))
    ];
    const principalReturnIds = [
      ...new Set(rounds.filter((r) => r.businessType === PRINCIPAL_RETURN_BUSINESS_TYPE).map((r) => r.businessId))
    ];
    const fundBalanceIds = [
      ...new Set(rounds.filter((r) => r.businessType !== "spot_procurement_version" && r.businessType !== "general_procurement" && r.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE).map((r) => r.businessId))
    ];

    const [spotVersions, generals, principalReturns, fundBalances] = await Promise.all([
      spotVersionIds.length && typeof prismaOpt.spotProcurementVersion?.findMany === "function"
        ? prismaOpt.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds } },
            select: { id: true, procurementId: true, reason: true }
          })
        : Promise.resolve([]),
      generalIds.length && typeof prismaOpt.generalProcurement?.findMany === "function"
        ? prismaOpt.generalProcurement.findMany({
            where: { id: { in: generalIds } },
            select: { id: true, code: true, projectId: true, reason: true }
          })
        : Promise.resolve([]),
      principalReturnIds.length && typeof prismaOpt.registeredPrincipalReturnApplication?.findMany === "function"
        ? prismaOpt.registeredPrincipalReturnApplication.findMany({
            where: { id: { in: principalReturnIds } },
            select: { id: true, projectId: true, contributorName: true, reason: true }
          })
        : Promise.resolve([]),
      fundBalanceIds.length && typeof prismaOpt.fundAccountBalanceRegistration?.findMany === "function"
        ? prismaOpt.fundAccountBalanceRegistration.findMany({
            where: { id: { in: fundBalanceIds } },
            select: { id: true, accountId: true, asOfDate: true }
          })
        : Promise.resolve([])
    ]);

    const spotProcurementIds = [...new Set(spotVersions.map((v) => v.procurementId))];
    const spotProcurements =
      spotProcurementIds.length && typeof prismaOpt.spotProcurement?.findMany === "function"
        ? await prismaOpt.spotProcurement.findMany({
            where: { id: { in: spotProcurementIds } },
            select: { id: true, code: true, projectId: true }
          })
        : [];

    const allProjectIds = [
      ...new Set(
        [
          ...spotProcurements.map((p) => p.projectId),
          ...generals.map((g) => g.projectId),
          ...principalReturns.map((p) => p.projectId)
        ].filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const projects =
      allProjectIds.length && typeof prismaOpt.project?.findMany === "function"
        ? await prismaOpt.project.findMany({
            where: { id: { in: allProjectIds } },
            select: { id: true, name: true }
          })
        : [];

    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const spotVersionById = new Map(spotVersions.map((v) => [v.id, v]));
    const spotProcurementById = new Map(spotProcurements.map((p) => [p.id, p]));
    const generalById = new Map(generals.map((g) => [g.id, g]));
    const principalReturnById = new Map(principalReturns.map((p) => [p.id, p]));
    const fundBalanceById = new Map(fundBalances.map((f) => [f.id, f]));

    for (const delegation of delegations) {
      const rt = delegation.resourceType;
      const rid = delegation.resourceId;
      if (!rt || !rid) continue;
      if (rt === SPOT_APPROVAL_DUTY_RESOURCE) {
        const round = roundById.get(roundIdFromResource(rid) ?? "");
        const ver = round ? spotVersionById.get(round.businessId) : undefined;
        const proc = ver ? spotProcurementById.get(ver.procurementId) : undefined;
        if (proc) {
          result.set(delegation.id, {
            projectName: projectNameById.get(proc.projectId) ?? null,
            summary: ver?.reason?.trim() || null,
            businessCode: proc.code,
            targetPath: `/零星采购/${encodeURIComponent(proc.id)}`
          });
        }
      } else if (rt === GENERAL_REQUEST_DUTY_RESOURCE) {
        const round = roundById.get(roundIdFromResource(rid) ?? "");
        const gp = round ? generalById.get(round.businessId) : undefined;
        if (gp) {
          result.set(delegation.id, {
            projectName: gp.projectId ? (projectNameById.get(gp.projectId) ?? null) : "公司日常",
            summary: gp.reason?.trim() || null,
            businessCode: gp.code,
            targetPath: `/综合采购申请/${encodeURIComponent(gp.id)}`
          });
        }
      } else if (rt === PRINCIPAL_RETURN_BUSINESS_TYPE) {
        const round = roundById.get(roundIdFromResource(rid) ?? "");
        const app = round ? principalReturnById.get(round.businessId) : undefined;
        const appId = app?.id ?? round?.businessId ?? null;
        result.set(delegation.id, {
          projectName: app?.projectId ? (projectNameById.get(app.projectId) ?? null) : null,
          summary: app ? `${app.contributorName}：${app.reason}`.trim() : null,
          businessCode: null,
          targetPath: reviewPathById.get(delegation.id) ?? (appId ? `/垫资本金归还/${encodeURIComponent(appId)}` : null)
        });
      } else if (rt === FUND_REVIEW_RESOURCE) {
        const round = roundById.get(roundIdFromResource(rid) ?? "");
        const bal = round ? fundBalanceById.get(round.businessId) : undefined;
        const regId = bal?.id ?? round?.businessId ?? null;
        result.set(delegation.id, {
          projectName: null,
          summary: bal?.asOfDate ? `资金账户余额核对（截至 ${bal.asOfDate}）` : "资金账户余额核对",
          businessCode: null,
          targetPath: reviewPathById.get(delegation.id) ?? (regId ? `/资金余额复核/${encodeURIComponent(regId)}` : null)
        });
      } else if (rt === "contract") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/合同管理/${encodeURIComponent(rid)}` });
      } else if (rt === "settlement") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/结算管理/${encodeURIComponent(rid)}` });
      } else if (rt === "payment_request" || rt === "payment") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/付款管理/${encodeURIComponent(rid)}` });
      } else if (rt === "project_fund_plan") {
        result.set(delegation.id, { projectName: null, summary: "项目资金计划审批", businessCode: null, targetPath: `/项目资金计划/${encodeURIComponent(rid)}` });
      } else if (rt === "expense_claim") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/费用与报销/${encodeURIComponent(rid)}` });
      } else if (rt === "spot_procurement_payment") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/零星材料付款/${encodeURIComponent(rid)}` });
      } else if (rt === "temporary_contract_advance") {
        result.set(delegation.id, { projectName: null, summary: null, businessCode: null, targetPath: `/待补合同暂付款/${encodeURIComponent(rid)}` });
      }
    }
    return result;
  }

  async listActiveUserOptions(userId: string, dutyId?: string) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list active users");
    }

    if (dutyId) {
      if (await isFundReviewDuty(this.prisma, dutyId)) {
        await fundReviewDelegationCapability(this.prisma as never, userId, dutyId);
        return this.prisma.user.findMany({ where: { isActive: true, id: { not: userId } }, orderBy: { name: "asc" }, select: { id: true, name: true } });
      }
      if (!(await loadPrincipalReturnDelegationDuty(this.prisma, userId, dutyId)) && !(await this.generalDuty(this.prisma as never, userId, dutyId, false))) await this.duty(this.prisma as never, userId, dutyId, false);
      return this.prisma.user.findMany({where: {isActive: true, id: {not: userId}}, orderBy: {name: "asc"}, select: {id: true, name: true}});
    }
    const sameProjectUserIds = await this.sameProjectUserIds(userId);
    return this.prisma.user.findMany({
      where: { id: { in: sameProjectUserIds, not: userId }, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true }
    });
  }

  async revoke(id: string, actorUserId: string, reason?: string) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to revoke approval delegation");
    }

    const normalizedReason = typeof reason === "string" ? reason.trim() : "";
    if (normalizedReason.length > 500) {
      throw new BadRequestException("撤销原因最多填写 500 个字");
    }
    const delegation = await this.prisma.approvalDelegation.findUnique({ where: { id } });

    if (!delegation) {
      throw new NotFoundException("审批委托记录不存在或已被删除");
    }

    const isScopedDutyResource = [
      SPOT_APPROVAL_DUTY_RESOURCE,
      FUND_REVIEW_RESOURCE,
      GENERAL_REQUEST_DUTY_RESOURCE,
      PRINCIPAL_RETURN_BUSINESS_TYPE
    ].includes(delegation.resourceType ?? "");

    if (!isScopedDutyResource) {
      if (delegation.fromUserId !== actorUserId) {
        throw new ForbiddenException("只有委托发起人可以撤销这条审批委托");
      }
      if (!delegation.enabled) {
        throw new BadRequestException("这条审批委托已撤销，无需重复操作");
      }
    }

    const executeRevoke = async (tx: Prisma.TransactionClient) => {
      const cleanedApprovalInstanceIds = await this.cleanupFrozenDelegateAssignmentsInTransaction(
        tx,
        delegation
      );
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalDelegation" WHERE "id" = ${id} FOR UPDATE`);
      }
      const current = await tx.approvalDelegation.findUnique({ where: { id } });
      if (!current) {
        throw new NotFoundException("审批委托记录不存在或已被删除");
      }
      if (current.fromUserId !== actorUserId) {
        throw new ForbiddenException("只有委托发起人可以撤销这条审批委托");
      }
      if (!current.enabled) {
        throw new BadRequestException("这条审批委托已撤销，无需重复操作");
      }
      const updated = await tx.approvalDelegation.update({
        where: { id },
        data: { enabled: false }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "approval.delegation.revoke",
        businessType: "approval_delegation",
        businessId: id,
        metadata: {
          toUserId: current.toUserId,
          ...(isScopedDutyResource
            ? {
                actionKey: current.actionKey,
                resourceType: current.resourceType,
                resourceId: current.resourceId
              }
            : {}),
          ...(normalizedReason ? { reason: normalizedReason } : {}),
          ...(cleanedApprovalInstanceIds.length
            ? { cleanedApprovalInstanceIds }
            : {})
        }
      });
      return updated;
    };

    if (typeof (this.prisma as { $transaction?: unknown }).$transaction === "function") {
      return this.prisma.$transaction(executeRevoke);
    }
    return executeRevoke(this.prisma as unknown as Prisma.TransactionClient);
  }

  private async cleanupFrozenDelegateAssignmentsInTransaction(
    tx: Prisma.TransactionClient,
    delegation: {
      id: string;
      fromUserId: string;
      toUserId: string;
      resourceType?: string | null;
      resourceId?: string | null;
    }
  ): Promise<string[]> {
    const instanceClient = (
      tx as unknown as {
        approvalInstance?: {
          findMany?: (args: Record<string, unknown>) => Promise<
            Array<{ id: string; status: string; frozenNodes: unknown }>
          >;
          findUnique?: (args: Record<string, unknown>) => Promise<
            { id: string; status: string; frozenNodes: unknown } | null
          >;
          update?: (args: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).approvalInstance;

    const activeStatuses = ["in_progress", "approval_pending"];
    const dutyInstanceMatch =
      typeof delegation.resourceId === "string"
        ? /^([^:]+):(0|[1-9][0-9]*)$/.exec(delegation.resourceId)
        : null;
    const isScopedDutyResource = [
      SPOT_APPROVAL_DUTY_RESOURCE,
      FUND_REVIEW_RESOURCE,
      GENERAL_REQUEST_DUTY_RESOURCE,
      PRINCIPAL_RETURN_BUSINESS_TYPE
    ].includes(delegation.resourceType ?? "");

    if (isScopedDutyResource) {
      const instanceId = delegation.resourceId?.split(":")[0];
      if (instanceId && typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${instanceId} FOR UPDATE`);
      }
      if (!instanceId || typeof instanceClient?.findUnique !== "function" || typeof instanceClient?.update !== "function") {
        return [];
      }
      const instance = await instanceClient.findUnique({
        where: { id: instanceId },
        select: { id: true, status: true, frozenNodes: true }
      });
      if (!instance || !activeStatuses.includes(instance.status)) {
        return [];
      }
      const cleaned = stripRevokedDelegateAssignments(instance.frozenNodes, delegation);
      if (!cleaned.changed) return [];
      await instanceClient.update({
        where: { id: instance.id },
        data: { frozenNodes: cleaned.nextNodes as Prisma.InputJsonValue }
      });
      return [instance.id];
    }

    if (typeof instanceClient?.findMany !== "function" || typeof instanceClient?.update !== "function") {
      return [];
    }

    const where: Record<string, unknown> = { status: { in: activeStatuses } };
    if (dutyInstanceMatch) {
      where.id = dutyInstanceMatch[1];
    } else if (delegation.resourceType && delegation.resourceId) {
      where.businessType = delegation.resourceType;
      where.businessId = delegation.resourceId;
    }

    const candidates = await instanceClient.findMany({
      where,
      orderBy: { id: "asc" },
      select: { id: true, status: true, frozenNodes: true }
    });
    if (!Array.isArray(candidates) || !candidates.length) {
      return [];
    }

    const cleanedIds: string[] = [];
    for (const candidate of candidates) {
      const initialCheck = stripRevokedDelegateAssignments(candidate.frozenNodes, delegation);
      if (!initialCheck.changed) continue;
      if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === "function") {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ApprovalInstance" WHERE "id" = ${candidate.id} FOR UPDATE`);
      }
      const fresh =
        typeof instanceClient.findUnique === "function"
          ? await instanceClient.findUnique({
              where: { id: candidate.id },
              select: { id: true, status: true, frozenNodes: true }
            })
          : candidate;
      if (!fresh || !activeStatuses.includes(fresh.status)) continue;
      const cleaned = stripRevokedDelegateAssignments(fresh.frozenNodes, delegation);
      if (!cleaned.changed) continue;
      await instanceClient.update({
        where: { id: fresh.id },
        data: { frozenNodes: cleaned.nextNodes as Prisma.InputJsonValue }
      });
      cleanedIds.push(fresh.id);
    }
    return cleanedIds;
  }

  // 供合同/结算/付款审批 review 在事务内调用：返回当前时点对该被委托人有效的委托人 id。
  async activeDelegatorIds(
    client: ActiveApprovalDelegationClient,
    toUserId: string,
    now: Date = new Date()
  ): Promise<string[]> {
    return activeApprovalDelegatorIds(client, toUserId, now);
  }

  private async sameProjectUserIds(userId: string): Promise<string[]> {
    if (!this.prisma) return [];
    const projectIds = await this.visibleProjectIds(userId);
    if (!projectIds.length) return [];

    const [positionRows, memberRows] = await Promise.all([
      this.prisma.userPosition.findMany({
        where: { projectId: { in: projectIds } },
        select: { userId: true }
      }),
      this.prisma.projectMember.findMany({
        where: { projectId: { in: projectIds } },
        select: { userId: true }
      })
    ]);

    return Array.from(new Set([...positionRows, ...memberRows].map((row) => row.userId)));
  }

  private visibleProjectIds(userId: string): Promise<string[]> {
    if (!this.projectVisibility) {
      throw new Error("Project visibility service is required to scope approval delegation");
    }
    return this.projectVisibility.visibleProjectIds(userId);
  }
}

function delegationScope(input: CreateApprovalDelegationDto) {
  const values = [input.actionKey, input.resourceType, input.resourceId];
  if (values.every((value) => value === undefined)) return null;
  if (values.some((value) => typeof value !== "string" || !value.trim())) {
    throw new BadRequestException("委托作用域必须同时包含动作、资源类型和资源标识");
  }
  const actionKey = input.actionKey as BusinessAction;
  const resourceType = input.resourceType!.trim();
  const resourceId = input.resourceId!.trim();
  if (!BUSINESS_ACTIONS.includes(actionKey)) {
    throw new BadRequestException("委托动作不在受支持的业务权限清单中");
  }
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(resourceType) || resourceId.length > 200) {
    throw new BadRequestException("委托资源作用域不合法");
  }
  return { actionKey, resourceType, resourceId };
}

function stripRevokedDelegateAssignments(
  frozenNodes: unknown,
  delegation: { id: string; fromUserId: string; toUserId: string }
): { changed: boolean; nextNodes: unknown } {
  if (!Array.isArray(frozenNodes)) {
    return { changed: false, nextNodes: frozenNodes };
  }
  let changed = false;
  const nextNodes = frozenNodes.map((rawNode) => {
    if (!rawNode || typeof rawNode !== "object" || Array.isArray(rawNode)) {
      return rawNode;
    }
    const node = rawNode as Record<string, unknown>;
    if (!Array.isArray(node.assignments) || !node.assignments.length) {
      return rawNode;
    }
    const filtered = node.assignments.filter((rawAssignment) => {
      if (!rawAssignment || typeof rawAssignment !== "object" || Array.isArray(rawAssignment)) {
        return true;
      }
      const assignment = rawAssignment as Record<string, unknown>;
      if (assignment.kind !== "delegate") return true;
      if (assignment.ordinaryPaymentDelegation === true) return true;
      if (typeof assignment.delegationId === "string" && assignment.delegationId.trim()) {
        return assignment.delegationId !== delegation.id;
      }
      return !(
        assignment.fromUserId === delegation.fromUserId &&
        assignment.toUserId === delegation.toUserId
      );
    });
    if (filtered.length !== node.assignments.length) {
      changed = true;
      return { ...node, assignments: filtered };
    }
    return rawNode;
  });
  return { changed, nextNodes };
}
