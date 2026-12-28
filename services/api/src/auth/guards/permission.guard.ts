import { EXPENSE_CURRENT_ROLE_SCOPE, supportsExpenseParallelApproval, loadExpenseApprovalRoleScopes, resolveExpenseParallelDutyIdentity } from "../../expense-claim/expense-claim-parallel-approval";
import { isLegacyContractParallelRound } from "../../contract/contract-approval-cutover";
import { isOrdinaryPaymentParallelRound, loadOrdinaryPaymentDelegationPrincipals, resolveOrdinaryPaymentDuty } from "../../payment/ordinary-payment-parallel";
import { matchesOwnFundReviewReceipt, type FundReviewDecision } from "../../fund-account/fund-account-receipt";
import { FUND_REVIEW_ACTION, resolveFundReviewIdentity } from "../../fund-account/fund-account-duty";
import { scopedSpotDutyNodeIndexes } from "../../approval/spot-approval-duty-access";
import { activeApprovalNodeIndexes, hasVersionedApprovalNodes, isParallelApprovalRound, isSerialApprovalRound } from "../../approval/parallel-approval-protocol";
import { contractParallelDutyIdentity, contractRoundSubmissionSnapshot } from "../../contract/contract-parallel-duty-access";
import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  ACTION_REQUIRED_ROLES,
  canPerform,
  resolveEffectiveRoleKeys,
  type BusinessAction,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  activeApprovalDelegatorIds,
  activeScopedApprovalDelegatorIds,
  type ActiveApprovalDelegationClient
} from "../../approval/active-approval-delegations";
import {
  isGovernedFrozenApprovalNode,
  resolveApprovalReviewIdentity,
  type FrozenApprovalNode
} from "../../approval/approval-review-identity";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import { CompanyRoleResolverService } from "../company-role-resolver.service";
import { loadPositionsByIdsCached } from "../position-catalog-cache";
import { getRequestAuthContext } from "../request-auth-context";
import { SpotProcurementAccessService } from "../../spot-procurement/spot-procurement-access.service";
import { resolveGovernedFinalArchiveAccess } from "../../contract/contract-final-archive-access";
import type { AuthenticatedRequest } from "../auth.types";
import { ALLOW_SUPER_ADMIN_CLEANUP_KEY } from "../decorators/allow-super-admin-cleanup.decorator";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY,
  type PositionScope
} from "../decorators/require-positions.decorator";
import { REQUIRED_PROJECT_ACTION_KEY } from "../decorators/require-project-role.decorator";
import { SERVICE_SCOPED_AUTH_KEY } from "../decorators/service-scoped-auth.decorator";

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly spotAccess: SpotProcurementAccessService =
      new SpotProcurementAccessService(prisma),
    private readonly companyRoles: CompanyRoleResolverService =
      new CompanyRoleResolverService(prisma)
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPositions = this.reflector.getAllAndOverride<RoleKey[]>(
      REQUIRED_POSITIONS_KEY,
      [context.getHandler(), context.getClass()]
    );
    const declaredAction = this.reflector.getAllAndOverride<BusinessAction>(
      REQUIRED_PROJECT_ACTION_KEY,
      [context.getHandler(), context.getClass()]
    );

    if (!requiredPositions?.length && !declaredAction) {
      const isPublic = Boolean(
        this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          context.getHandler(),
          context.getClass()
        ])
      );
      if (isPublic) {
        return true;
      }
      const serviceScopedAuth = this.reflector.getAllAndOverride<string | boolean>(
        SERVICE_SCOPED_AUTH_KEY,
        [context.getHandler(), context.getClass()]
      );
      if (!serviceScopedAuth) {
        throw new ForbiddenException("接口未声明权限策略，已按默认拒绝拦截");
      }
      const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
      if (!request?.user) {
        throw new ForbiddenException("未获取到登录用户，请重新登录");
      }
      return true;
    }

    const positionScope = requiredPositions?.length
      ? this.reflector.getAllAndOverride<PositionScope>(POSITION_SCOPE_KEY, [
          context.getHandler(),
          context.getClass()
        ])
      : undefined;
    if (
      requiredPositions?.length &&
      positionScope !== "global" &&
      positionScope !== "scoped" &&
      positionScope !== "service_filtered_scoped"
    ) {
      throw new ForbiddenException("接口岗位作用域未声明，已按默认拒绝拦截");
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (!request?.user) {
      throw new ForbiddenException("未获取到登录用户，请重新登录");
    }
    if (context.getClass().name === "FundAccountController") {
      const handler = context.getHandler().name;
      const receiptAction: FundReviewDecision | null = handler === "confirmCorrection" ? "approve" : handler === "returnCorrection" ? "reject" : handler === "withdrawCorrection" ? "withdraw" : null;
      const registrationId = request.params?.registrationId;
      if (receiptAction && registrationId && await matchesOwnFundReviewReceipt(this.prisma as never, request.user.id, registrationId, request.body, receiptAction)) return true;
    }
    const requiredAction = await this.resolveRequiredAction(request, declaredAction, context.getHandler().name);

    const isGlobalPositionsOnly = positionScope === "global" && !requiredAction;
    const projectId = isGlobalPositionsOnly
      ? undefined
      : await this.extractProjectId(request, requiredAction);
    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    if (requestCtx && !isGlobalPositionsOnly) {
      requestCtx.extractedProjectId = projectId;
      requestCtx.hasExtractedProjectId = true;
    }
    const allowServiceFilteredProjectScope =
      Boolean(requiredPositions?.length) &&
      !projectId &&
      (positionScope === "service_filtered_scoped" ||
        (positionScope === "scoped" &&
          Boolean(
            this.reflector.getAllAndOverride<string | boolean>(SERVICE_SCOPED_AUTH_KEY, [
              context.getHandler(),
              context.getClass()
            ])
          )));
    const includeAnyProjectRole =
      !projectId &&
      (allowServiceFilteredProjectScope ||
        requiredAction === "expense_claim.create" ||
        requiredAction === "expense_claim.submit" ||
        requiredAction === "expense_claim.attachment.append");
    const roleScopes = await this.loadRoleScopes(
      request.user.id,
      isGlobalPositionsOnly ? undefined : projectId,
      includeAnyProjectRole,
      (requiredAction === "business_party.create" || requiredAction === "project.master_data.manage" || requiredAction === "project.basics.manage")
    );
    const effectiveRoleKeys = resolveEffectiveRoleKeys(
      roleScopes.globalRoleKeys,
      roleScopes.projectRoleKeys
    );
    const actionRoleKeys = (requiredAction === "business_party.create" || requiredAction === "project.master_data.manage" || requiredAction === "project.basics.manage")
      ? roleScopes.globalRoleKeys
      : effectiveRoleKeys;

    if (requiredPositions?.length) {
      const allowed = requiredPositions.some((position) =>
        position === "super_admin" || positionScope === "global"
          ? roleScopes.globalRoleKeys.includes(position)
          : effectiveRoleKeys.includes(position)
      );

      if (!allowed) {
        throw new ForbiddenException("当前账号缺少执行该操作所需的岗位权限");
      }
    }

    if (requiredAction) {
      const governedFinalArchiveAccess = await this.governedFinalArchiveAccess(
        request,
        request.user.id,
        requiredAction,
        context.getHandler().name
      );
      if (governedFinalArchiveAccess === false) {
        throw new ForbiddenException("当前账号无权处理双方最终版合同归档");
      }
      const governedApprovalAccess = this.isDelegatedApprovalAction(requiredAction)
        ? await this.governedApprovalAccess(
            request,
            request.user.id,
            effectiveRoleKeys,
            projectId,
            roleScopes,
            requiredAction,
            context.getHandler().name === "delegateApproval"
          )
        : null;
      if (governedApprovalAccess === false) {
        if (roleScopes.globalRoleKeys.includes("super_admin")) {
          throw new ForbiddenException("系统管理员账号不可办理业务审批，请使用纯业务岗位账号办理");
        }
        throw new ForbiddenException("当前账号不是该审批节点冻结的处理人");
      }
      if (!canPerform(requiredAction, actionRoleKeys)) {
        const isSuperAdminActor = roleScopes.globalRoleKeys.includes("super_admin");
        const allowSuperAdminCleanup =
          isSuperAdminActor &&
          Boolean(
            this.reflector.getAllAndOverride<boolean>(ALLOW_SUPER_ADMIN_CLEANUP_KEY, [
              context.getHandler(),
              context.getClass()
            ])
          );
        const scopedClearingAllowed =
          !isSuperAdminActor && requiredAction.startsWith("clearing.")
            ? await this.hasScopedClearingAction(
                request,
                request.user.id,
                requiredAction,
                projectId
              )
            : false;
        const delegatedApprovalAllowed =
          allowSuperAdminCleanup ||
          (!isSuperAdminActor &&
            (scopedClearingAllowed ||
              (requiredAction === FUND_REVIEW_ACTION &&
                (await this.scopedFundDutyAccess(request, request.user.id))) ||
              (requiredAction === "spot_procurement.approve" &&
                projectId &&
                (await this.scopedSpotDutyAccess(request, request.user.id, projectId))) ||
              governedApprovalAccess === true ||
              (requiredAction !== "project_expense.approve" &&
                projectId &&
                this.isDelegatedApprovalAction(requiredAction) &&
                (await this.hasDelegatedProjectActionRole(request.user.id, projectId, requiredAction)))));
        if (!delegatedApprovalAllowed) {
          throw new ForbiddenException("当前账号缺少执行该项目操作所需的岗位权限");
        }
      }

      if (
        (requiredAction === "project_expense.create" ||
          requiredAction === "project.operating_profile.manage") &&
        projectId &&
        !this.hasProjectScopedActionRole(requiredAction, roleScopes)
      ) {
        throw new ForbiddenException("当前账号缺少执行该项目操作所需的岗位权限");
      }
    }

    return true;
  }

  async loadEffectiveRoleKeys(userId: string, projectId?: string): Promise<RoleKey[]> {
    const roleScopes = await this.loadRoleScopes(userId, projectId);
    return resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys);
  }

  private async scopedFundDutyAccess(request: AuthenticatedRequest, actorUserId: string) {
    const id = request.params?.registrationId;
    const expected = request.body?.expectedApprovalInstanceId;
    const readOnly = (request as AuthenticatedRequest & { method?: string }).method === "GET";
    if (!id || (!readOnly && typeof expected !== "string")) return false;
    try { await resolveFundReviewIdentity(this.prisma as never, id, actorUserId, typeof expected === "string" ? expected : undefined, false, undefined, { readOnly: true }); return true; }
    catch { return false; }
  }

  private async scopedSpotDutyAccess(request: AuthenticatedRequest, actorUserId: string, projectId: string) {
    if (typeof this.prisma.approvalInstance?.findUnique !== "function") return false;
    const instanceId = request.body?.expectedApprovalInstanceId;
    const index = request.body?.expectedNodeIndex;
    if (typeof instanceId !== "string" || typeof index !== "number" || !Number.isInteger(index)) return false;
    const round = await this.prisma.approvalInstance.findUnique({where: {id: instanceId}});
    if (!round || round.businessType !== "spot_procurement_version") return false;
    const version = await this.prisma.spotProcurementVersion.findUnique({where: {id: round.businessId}});
    const application = version ? await this.prisma.spotProcurement.findUnique({where: {id: version.procurementId}}) : null;
    if (!application || application.id !== request.params?.procurementId || application.projectId !== projectId || application.currentVersionId !== round.businessId) return false;
    return (await scopedSpotDutyNodeIndexes(this.prisma as never, round, projectId, actorUserId)).includes(index);
  }

  private async loadRoleScopes(
    userId: string,
    projectId?: string,
    includeAnyProjectRole = false,
    useCanonicalCompanyScope = false
  ) {
    if (useCanonicalCompanyScope) {
      try {
        return {
          globalRoleKeys: await this.companyRoles.resolveActiveRoleScopes(userId),
          projectRoleKeys: [] as RoleKey[]
        };
      } catch {
        throw new ForbiddenException("当前账号缺少维护基础资料所需的公司级岗位，请联系管理员");
      }
    }
    const requestCtx = getRequestAuthContext(this.prisma, this.prisma);
    const [globalPositions, userProjectPositions, projectMemberPositions] = await Promise.all([
      requestCtx
        ? requestCtx.memoize(requestCtx.globalUserPositions, userId, () =>
            this.prisma.userPosition.findMany({
              where: { userId, projectId: null }
            })
          )
        : this.prisma.userPosition.findMany({
            where: { userId, projectId: null }
          }),
      projectId
        ? requestCtx
          ? requestCtx.memoize(requestCtx.projectUserPositions, `${userId}\u0000${projectId}`, () =>
              this.prisma.userPosition.findMany({
                where: { userId, projectId }
              })
            )
          : this.prisma.userPosition.findMany({
              where: { userId, projectId }
            })
        : includeAnyProjectRole
          ? requestCtx
            ? requestCtx.memoize(requestCtx.allProjectUserPositions, userId, () =>
                this.prisma.userPosition.findMany({
                  where: { userId, projectId: { not: null } }
                })
              )
            : this.prisma.userPosition.findMany({
                where: { userId, projectId: { not: null } }
              })
        : Promise.resolve([]),
      projectId
        ? requestCtx
          ? requestCtx.memoize(requestCtx.projectMembers, `${userId}\u0000${projectId}`, () =>
              this.prisma.projectMember.findMany({
                where: { userId, projectId }
              })
            )
          : this.prisma.projectMember.findMany({
              where: { userId, projectId }
            })
        : includeAnyProjectRole
          ? requestCtx
            ? requestCtx.memoize(requestCtx.allProjectMembers, userId, () =>
                this.prisma.projectMember.findMany({ where: { userId } })
              )
            : this.prisma.projectMember.findMany({ where: { userId } })
        : Promise.resolve([])
    ]);
    const positionIds = Array.from(
      new Set([...globalPositions, ...userProjectPositions].map((position) => position.positionId))
    );
    const positions = positionIds.length
      ? await loadPositionsByIdsCached(this.prisma, positionIds)
      : [];
    const positionKeyById = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const globalPositionIds = new Set(globalPositions.map((position) => position.positionId));
    const userProjectPositionIds = new Set(userProjectPositions.map((position) => position.positionId));
    const globalRoleKeys = positions
      .filter((position) => globalPositionIds.has(position.id))
      .map((position) => positionKeyById.get(position.id)!)
      .filter(Boolean);
    const projectRoleKeys = [
      ...positions
        .filter((position) => userProjectPositionIds.has(position.id))
        .map((position) => positionKeyById.get(position.id)!)
        .filter(Boolean),
      ...projectMemberPositions.map((position) => position.positionKey as RoleKey)
    ];

    return { globalRoleKeys, projectRoleKeys };
  }

  private hasProjectScopedActionRole(
    action: BusinessAction,
    roleScopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }
  ) {
    const requiredRoles = ACTION_REQUIRED_ROLES[action];
    return (
      roleScopes.projectRoleKeys.some((role) => requiredRoles.includes(role)) ||
      roleScopes.globalRoleKeys.some((role) => role !== "employee" && requiredRoles.includes(role))
    );
  }

  private isDelegatedApprovalAction(action: BusinessAction) {
    return (
      action === "contract.approve" ||
      action === "settlement.approve" ||
      action === "payment.approve" ||
      action === "project_expense.approve" ||
      action === "expense_claim.approve"
    );
  }

  private async governedFinalArchiveAccess(
    request: AuthenticatedRequest,
    actorUserId: string,
    requiredAction: BusinessAction,
    handlerName: string
  ): Promise<boolean | null> {
    const isFinalArchiveRoute =
      requiredAction === "contract.archive.final.upload" ||
      (requiredAction === "contract.archive.confirm" && [
        "returnMutuallySignedFinal",
        "confirmMutuallySignedFinal"
      ].includes(handlerName));
    const contractVersionId = request.params?.contractVersionId;
    if (!isFinalArchiveRoute || !contractVersionId) return null;

    const version = await this.prisma.contractVersion.findUnique({
      where: { id: contractVersionId },
      select: { contractId: true, contractGovernanceVersion: true }
    });
    if (!version || version.contractGovernanceVersion !== 1) return null;
    const [contract, task] = await Promise.all([
      this.prisma.contract.findUnique({
        where: { id: version.contractId },
        select: { projectId: true }
      }),
      this.prisma.contractSealTask.findFirst({
        where: { contractVersionId, status: { not: "cancelled" } },
        orderBy: { createdAt: "desc" },
        select: { handlerUserId: true }
      })
    ]);
    if (!contract || !task) return false;
    const access = await resolveGovernedFinalArchiveAccess(this.prisma, {
      actorUserId,
      projectId: contract.projectId,
      handlerUserId: task.handlerUserId
    });
    return requiredAction === "contract.archive.final.upload"
      ? access.canUpload
      : access.canConfirm;
  }

  private async governedApprovalAccess(
    request: AuthenticatedRequest,
    userId: string,
    roleKeys: RoleKey[],
    projectId?: string,
    roleScopes?: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] },
    requiredAction?: BusinessAction,
    directOrdinaryPaymentDelegation = false
  ): Promise<boolean | null> {
    if (roleScopes?.globalRoleKeys.includes("super_admin")) {
      return false;
    }
    const target: {
      businessType: string;
      businessId: string;
      flowType?: string;
    } | null = request.params?.contractVersionId
      ? { businessType: "contract_version", businessId: request.params.contractVersionId }
      : request.params?.settlementId
        ? { businessType: "settlement", businessId: request.params.settlementId }
      : request.params?.paymentId
        ? await this.resolvePaymentApprovalTarget(request.params.paymentId)
        : request.params?.expenseRequestId
          ? {
              businessType: "project_expense_request",
              businessId: request.params.expenseRequestId,
              flowType: "project_expense.approve"
            }
        : request.params?.claimId
          ? { businessType: "expense_claim", businessId: request.params.claimId }
          : null;
    if (!target) return null;
    const approvalClient = this.prisma as unknown as {
      approvalInstance?: {
        findFirst(input: unknown): Promise<{
          id: string;
          status: string;
          flowType: string;
          applicantUserId?: string;
          frozenNodes: unknown;
          currentNodeIndex: number;
        } | null>;
      };
    };
    if (!approvalClient.approvalInstance) return null;
    const instance = await approvalClient.approvalInstance.findFirst({
      where: {
        businessType: target.businessType,
        businessId: target.businessId,
        ...(target.flowType ? { flowType: target.flowType } : {}),
        status: "in_progress"
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, flowType: true, applicantUserId: true, frozenNodes: true, currentNodeIndex: true }
    });
    if (!instance || !Array.isArray(instance.frozenNodes)) return null;
    const hasExpenseDynamicScopeNode = instance.frozenNodes.some(
      (node) =>
        node &&
        typeof node === "object" &&
        !Array.isArray(node) &&
        (node as Record<string, unknown>).candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE
    );
    if (
      requiredAction === "expense_claim.approve" &&
      target.businessType === "expense_claim" &&
      (hasVersionedApprovalNodes(instance.frozenNodes) ||
        isSerialApprovalRound(instance.frozenNodes) ||
        hasExpenseDynamicScopeNode)
    ) {
      const isParallelExpense = isParallelApprovalRound(instance.frozenNodes);
      const isSerialExpense = isSerialApprovalRound(instance.frozenNodes);
      if (
        (!isParallelExpense && !isSerialExpense && !hasExpenseDynamicScopeNode) ||
        instance.flowType !== "expense_claim.approve"
      ) {
        return false;
      }
      const [claim, actor] = await Promise.all([
        this.prisma.expenseClaim.findUnique({
          where: { id: target.businessId },
          select: { claimType: true, status: true, projectId: true, approvalInstanceId: true, generalProcurementId: true, linkedProcurementKind: true, actualPurchaseBatchId: true }
        }),
        this.prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } })
      ]);
      if (!claim || !actor?.isActive || !supportsExpenseParallelApproval(claim) ||
          claim.status !== "approval_pending" || claim.approvalInstanceId !== instance.id) return false;
      const scopes = await loadExpenseApprovalRoleScopes(this.prisma, userId, claim.projectId);
      const frozenNodes = instance.frozenNodes as FrozenApprovalNode[];
      const index = request.body?.approvalDutyIndex;
      const activeIndexes = activeApprovalNodeIndexes(frozenNodes, instance.currentNodeIndex);
      const current = request.body?.approvalInstanceId === instance.id && typeof index === "number" &&
        activeIndexes.includes(index);
      // A currently authorized signer may receive the service's explicit stale-coordinate response.
      // The service repeats the identity check for the exact pending duty under the write lock.
      const nodes = current
        ? [frozenNodes[index]]
        : isParallelExpense
          ? frozenNodes.map(node => ({ ...node, approvedRoleKeys: [] }))
          : activeIndexes.map(activeIndex => frozenNodes[activeIndex]).filter(Boolean);
      return nodes.some(node => Boolean(resolveExpenseParallelDutyIdentity({
        node, actorUserId: userId, actorRoleScopes: scopes
      })));
    }
    if (target.businessType === "contract_version" && (isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes))) {
      const index = request.body?.expectedNodeIndex;
      if (!projectId || typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= instance.frozenNodes.length || request.body?.expectedApprovalInstanceId !== instance.id || instance.flowType !== "contract.approve") return false;
      const version = await this.prisma.contractVersion.findUnique({ where: { id: target.businessId } });
      if (version?.numericProtocolVersion === 1 && version.status === "in_approval" &&
          isLegacyContractParallelRound(instance.frozenNodes)) {
        const node = instance.frozenNodes[index];
        if (roleScopes?.globalRoleKeys.includes("super_admin") || !Array.isArray(node.approvedRoleKeys) ||
            node.approvedRoleKeys.length !== 0) return false;
        const identity = resolveApprovalReviewIdentity({
          node, actorUserId: userId, actorRoleKeys: roleKeys, actorRoleScopes: roleScopes, legacyContractRoute: true
        });
        return identity?.representedUserId === userId && !identity.viaAssignment;
      }
      const snapshot = contractRoundSubmissionSnapshot(instance.frozenNodes);
      if (!version || version.numericProtocolVersion !== 2 || version.status !== "in_approval" || !snapshot || snapshot.contractVersionId !== version.id || snapshot.documentContentRevision !== version.documentContentRevision || snapshot.documentContentFingerprint !== version.documentContentFingerprint) return false;
      return Boolean(await contractParallelDutyIdentity(this.prisma as never, instance, projectId, userId, index));
    }
    const ordinaryParallelPayment = requiredAction === "payment.approve" && target.businessType === "payment_request" && instance.flowType === "payment.approve" &&
      isOrdinaryPaymentParallelRound(instance.frozenNodes);
    const expectedIndex = request.body?.expectedNodeIndex;
    if (ordinaryParallelPayment && (!projectId || request.body?.expectedApprovalInstanceId !== instance.id ||
        typeof expectedIndex !== "number" || !Number.isInteger(expectedIndex))) return false;
    if (ordinaryParallelPayment && directOrdinaryPaymentDelegation) {
      if (instance.applicantUserId === userId || instance.applicantUserId === request.body?.toUserId ||
          typeof request.body?.expectedApprovalUpdatedAt !== "string") return false;
      return Boolean(resolveOrdinaryPaymentDuty(instance.frozenNodes, expectedIndex as number, {
        actorUserId: userId, actorRoleKeys: roleKeys, actorRoleScopes: roleScopes
      }, true));
    }
    const node = instance.frozenNodes[instance.currentNodeIndex] as FrozenApprovalNode | undefined;
    if (!ordinaryParallelPayment && (!node || !isGovernedFrozenApprovalNode(node))) return null;

    if (target.businessType === "project_expense_request") {
      return Boolean(resolveApprovalReviewIdentity({
        node: { ...node, assignments: [] },
        actorUserId: userId,
        actorRoleKeys: roleKeys,
        actorRoleScopes: roleScopes
      }));
    }

    const delegationClient = this.prisma as Partial<ActiveApprovalDelegationClient>;
    const delegatorIds = delegationClient.approvalDelegation && delegationClient.user
      ? await activeApprovalDelegatorIds(delegationClient as ActiveApprovalDelegationClient, userId)
      : [];
    const activeDelegators = projectId
      ? await Promise.all(delegatorIds.map(async (delegatorId) => {
          const delegatorRoleScopes = await this.loadRoleScopes(delegatorId, projectId);
          return {
            userId: delegatorId,
            roleKeys: resolveEffectiveRoleKeys(
              delegatorRoleScopes.globalRoleKeys,
              delegatorRoleScopes.projectRoleKeys
            ),
            roleScopes: delegatorRoleScopes
          };
        }))
      : [];
    const identity = {
      actorUserId: userId,
      actorRoleKeys: roleKeys,
      actorRoleScopes: roleScopes,
      activeDelegators,
      legacyContractRoute: target.businessType === "contract_version"
    };
    const delegationPrincipals = ordinaryParallelPayment && projectId
      ? await loadOrdinaryPaymentDelegationPrincipals(this.prisma, instance.frozenNodes, userId, projectId,
        id => this.loadRoleScopes(id, projectId), { dutyIndex: expectedIndex as number })
      : undefined;
    return ordinaryParallelPayment
      ? Boolean(resolveOrdinaryPaymentDuty(instance.frozenNodes, expectedIndex as number, { ...identity, delegationPrincipals }))
      : Boolean(resolveApprovalReviewIdentity({ node: node!, ...identity }));
  }

  private async resolvePaymentApprovalTarget(paymentId: string) {
    const payment = await this.prisma.paymentRequest.findFirst({
      where: { OR: [{ id: paymentId }, { code: paymentId }] },
      select: { id: true }
    });
    return payment ? { businessType: "payment_request", businessId: payment.id } : null;
  }

  private async hasDelegatedProjectActionRole(
    userId: string,
    projectId: string,
    action: BusinessAction
  ) {
    const delegationClient = this.prisma as Partial<ActiveApprovalDelegationClient>;
    if (!delegationClient.approvalDelegation || !delegationClient.user) return false;
    const delegatorIds = await activeApprovalDelegatorIds(
      delegationClient as ActiveApprovalDelegationClient,
      userId
    );
    for (const delegatorId of delegatorIds) {
      const scopes = await this.loadRoleScopes(delegatorId, projectId);
      const roleKeys = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (canPerform(action, roleKeys)) {
        return true;
      }
    }

    return false;
  }

  private async hasScopedClearingAction(
    request: AuthenticatedRequest,
    userId: string,
    action: BusinessAction,
    projectId?: string
  ) {
    const delegatorUserId = typeof request.body?.delegatorUserId === "string"
      ? request.body.delegatorUserId.trim()
      : "";
    const scopes = await this.clearingDelegationScopes(request, action);
    if (!delegatorUserId || !scopes.length) return false;
    const delegationClient = this.prisma as Partial<ActiveApprovalDelegationClient>;
    if (!delegationClient.approvalDelegation || !delegationClient.user) return false;
    let exactDelegation = false;
    for (const scope of scopes) {
      const delegatorIds = await activeScopedApprovalDelegatorIds(
        delegationClient as ActiveApprovalDelegationClient,
        userId,
        scope
      );
      if (delegatorIds.includes(delegatorUserId)) {
        exactDelegation = true;
        break;
      }
    }
    if (!exactDelegation) return false;
    const roleKeys = await this.companyRoles.resolveActiveRoleScopes(
      delegatorUserId,
      projectId
    );
    return canPerform(action, roleKeys);
  }

  private async isActivePublicCashCustodian(userId: string): Promise<boolean> {
    const account = await this.prisma.registeredFundAccount?.findUnique?.({
      where: { scopeKey: "public_cash" },
      select: { publicCashCustody: { select: { currentCustodianId: true } } }
    });
    return account?.publicCashCustody?.currentCustodianId === userId;
  }

  private async resolveRequiredAction(
    request: AuthenticatedRequest,
    declaredAction?: BusinessAction,
    handler?: string
  ): Promise<BusinessAction | undefined> {
    const funding = request.body?.registeredFunding;
    const bodyScopeKey = this.readOptionalStringResourceId(request.body, "scopeKey");
    const queryScopeKey = this.readOptionalStringResourceId(request.query, "scopeKey");
    const directScopeKey = bodyScopeKey ?? queryScopeKey ?? "";
    const fundingScopeKey =
      funding !== null && typeof funding === "object" && "scopeKey" in funding && typeof funding.scopeKey === "string"
        ? funding.scopeKey.trim()
        : "";
    if (declaredAction === "expense_claim.payment.execute" && (
      (handler === "recordReimbursementPayment" && fundingScopeKey === "public_cash") ||
      (handler === "uploadPaymentVoucherFile" && directScopeKey === "public_cash") ||
      (handler === "recordPaymentBatch" && fundingScopeKey === "public_cash") ||
      (handler === "uploadPaymentBatchVoucherFile" && directScopeKey === "public_cash") ||
      (handler === "previewPaymentBatch" && directScopeKey === "public_cash")
    )) {
      return "expense_claim.public_cash_payment.execute";
    }
    if (
      declaredAction === "expense_claim.payment.execute" &&
      handler === "previewPaymentBatch" &&
      !directScopeKey &&
      request.user?.id
    ) {
      if (await this.isActivePublicCashCustodian(request.user.id)) {
        const roleScopes = await this.loadRoleScopes(request.user.id, undefined, false, false);
        const effectiveRoles = resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys);
        if (!effectiveRoles.includes("finance_staff")) {
          return "expense_claim.public_cash_payment.execute";
        }
      }
    }
    if (
      declaredAction === "expense_claim.payment.execute" &&
      handler === "generateFinalPaymentPdf" &&
      request.user?.id
    ) {
      const claimId = request.params?.claimId;
      if (typeof claimId === "string" && claimId.trim()) {
        const [claim, publicCashPayment] = await Promise.all([
          this.prisma.expenseClaim?.findUnique?.({
            where: { id: claimId.trim() },
            select: { projectId: true }
          }),
          this.prisma.registeredOperationalPayment?.findFirst?.({
            where: {
              expenseExecution: { is: { expenseClaimId: claimId.trim() } },
              actualPayerCompanyId: null
            },
            select: { id: true }
          })
        ]);
        if (publicCashPayment && (await this.isActivePublicCashCustodian(request.user.id))) {
          const roleScopes = await this.loadRoleScopes(
            request.user.id,
            claim?.projectId ?? undefined,
            false,
            false
          );
          const effectiveRoles = resolveEffectiveRoleKeys(roleScopes.globalRoleKeys, roleScopes.projectRoleKeys);
          if (!effectiveRoles.includes("finance_staff")) {
            return "expense_claim.public_cash_payment.execute";
          }
        }
      }
    }
    if (
      (declaredAction === "expense_claim.payment.execute" &&
        (handler === "dutySmsStatus" || handler === "retryDutySms")) ||
      (declaredAction === "expense_claim.disburse" &&
        handler === "generateLoanFinalDisbursementPdf")
    ) {
      const claimId = request.params?.claimId;
      if (typeof claimId === "string" && claimId.trim()) {
        const claim = await this.prisma.expenseClaim.findUnique({
          where: { id: claimId.trim() },
          select: { claimType: true, loanFundingChannel: true, paymentSubject: true }
        });
        if (claim?.claimType === "loan" && claim.loanFundingChannel === "public_cash") {
          return "expense_claim.public_cash_disburse";
        }
        if (
          declaredAction === "expense_claim.payment.execute" &&
          (handler === "dutySmsStatus" || handler === "retryDutySms") &&
          claim &&
          claim.claimType !== "loan" &&
          claim.paymentSubject === "public_cash"
        ) {
          return "expense_claim.public_cash_payment.execute";
        }
      }
    }
    if (declaredAction === "expense_claim.disburse" && (
      (handler === "recordLoanDisbursement" && funding !== null && typeof funding === "object" &&
        "scopeKey" in funding && funding.scopeKey === "public_cash") ||
      (handler === "uploadDisbursementVoucherFile" && request.query?.scopeKey === "public_cash")
    )) {
      return "expense_claim.public_cash_disburse";
    }

    const eventId = request.params?.eventId;
    if (
      declaredAction !== "clearing.confirm" ||
      typeof eventId !== "string" ||
      !eventId.trim()
    ) {
      return declaredAction;
    }
    const event = await this.prisma.clearingEvent.findUnique({
      where: { id: eventId.trim() },
      select: { kind: true }
    });
    if (!event) {
      throw new ForbiddenException("清算事件不存在或当前账号无权访问");
    }
    return event.kind === "technical_reversal"
      ? "clearing.reconciliation.reverse"
      : declaredAction;
  }

  private async clearingDelegationScopes(
    request: AuthenticatedRequest,
    action: BusinessAction
  ) {
    const impactId = request.params?.impactId;
    if (impactId) {
      const impact = await this.prisma.invoiceEvidenceRepairImpact.findUnique({
        where: { id: impactId },
        select: { projectId: true, clearingCaseId: true }
      });
      return impact
        ? [
            {
              actionKey: action,
              resourceType: "clearing_case",
              resourceId: impact.clearingCaseId
            },
            {
              actionKey: action,
              resourceType: "clearing_project",
              resourceId: impact.projectId
            }
          ]
        : [];
    }
    const clearingAllocationId = request.params?.clearingAllocationId;
    if (clearingAllocationId) {
      const allocation = await this.prisma.invoiceClearingAllocation.findUnique({
        where: { id: clearingAllocationId },
        select: { projectId: true, clearingCaseId: true }
      });
      return allocation
        ? [
            {
              actionKey: action,
              resourceType: "clearing_case",
              resourceId: allocation.clearingCaseId
            },
            {
              actionKey: action,
              resourceType: "clearing_project",
              resourceId: allocation.projectId
            }
          ]
        : [];
    }
    const scope = clearingDelegationScope(request, action);
    return scope ? [scope] : [];
  }

  private readOptionalStringResourceId(
    container: unknown,
    field: string
  ): string | undefined {
    if (!container || typeof container !== "object" || Array.isArray(container)) {
      return undefined;
    }
    const value = (container as Record<string, unknown>)[field];
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value !== "string") {
      throw new BadRequestException(`请求参数 ${field} 格式不正确`);
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private async extractProjectId(
    request: AuthenticatedRequest,
    requiredAction?: BusinessAction
  ) {
    const expenseClaimId = this.readOptionalStringResourceId(request.params, "claimId");
    const procurementId = this.readOptionalStringResourceId(request.params, "procurementId");
    const procurementPaymentId = this.readOptionalStringResourceId(request.params, "procurementPaymentId");
    const receiptId = this.readOptionalStringResourceId(request.params, "receiptId");
    const clearingAllocationId = this.readOptionalStringResourceId(request.params, "clearingAllocationId");
    const evidenceRepairImpactId = this.readOptionalStringResourceId(request.params, "impactId");
    const allocationId = this.readOptionalStringResourceId(request.params, "allocationId");
    const paymentId = this.readOptionalStringResourceId(request.params, "paymentId");
    const paymentRequestId = this.readOptionalStringResourceId(request.params, "paymentRequestId");
    const settlementIdFromParams = this.readOptionalStringResourceId(request.params, "settlementId");
    const contractBillIdFromParams = this.readOptionalStringResourceId(request.params, "billId");
    const targetContractVersionId = this.readOptionalStringResourceId(request.params, "toContractVersionId");
    const negotiationRoundId = this.readOptionalStringResourceId(request.params, "roundId");
    const contractDifferenceId = this.readOptionalStringResourceId(request.params, "differenceId");
    const offlineRevisionId = this.readOptionalStringResourceId(request.params, "revisionId");
    const takeoverIdFromParams = this.readOptionalStringResourceId(request.params, "takeoverId");
    const generatedDocumentId = this.readOptionalStringResourceId(request.params, "documentId");
    const contractVersionIdFromParams = this.readOptionalStringResourceId(request.params, "contractVersionId");
    const contractIdFromParams = this.readOptionalStringResourceId(request.params, "contractId");
    const projectIdFromParams = this.readOptionalStringResourceId(request.params, "projectId");

    const clearingCaseIdFromBody = this.readOptionalStringResourceId(request.body, "clearingCaseId");
    const contractVersionIdFromBody = this.readOptionalStringResourceId(request.body, "contractVersionId");
    const settlementIdFromBody = this.readOptionalStringResourceId(request.body, "settlementId");
    const signedSettlementIdFromBody = this.readOptionalStringResourceId(request.body, "signedSettlementId");
    const affiliateSettlementFactId = this.readOptionalStringResourceId(request.body, "affiliateSettlementFactId");
    const affiliateContractFactIdFromBody = this.readOptionalStringResourceId(request.body, "affiliateContractFactId");
    const projectIdFromBody = this.readOptionalStringResourceId(request.body, "projectId");

    const affiliateContractFactIdFromQuery = this.readOptionalStringResourceId(request.query, "affiliateContractFactId");
    const contractVersionIdFromQuery = this.readOptionalStringResourceId(request.query, "contractVersionId");
    const projectIdFromQuery = this.readOptionalStringResourceId(request.query, "projectId");

    let resolvedProjectId: string | undefined;
    let resolvedCompanyLevelClaim = false;
    const recordProjectId = (candidate: string | undefined) => {
      if (!candidate) return;
      if (resolvedCompanyLevelClaim) {
        throw new ForbiddenException("请求中多个业务资源所属项目不一致，已拒绝访问");
      }
      if (resolvedProjectId !== undefined && resolvedProjectId !== candidate) {
        throw new ForbiddenException("请求中多个业务资源所属项目不一致，已拒绝访问");
      }
      resolvedProjectId = candidate;
    };

    if (expenseClaimId) {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: expenseClaimId },
        select: { projectId: true }
      });
      if (!claim) {
        throw new ForbiddenException("费用申请资源不存在或当前账号无权访问");
      }
      if (claim.projectId) {
        recordProjectId(claim.projectId);
      } else {
        if (resolvedProjectId !== undefined) {
          throw new ForbiddenException("请求中多个业务资源所属项目不一致，已拒绝访问");
        }
        resolvedCompanyLevelClaim = true;
      }
    }

    if (procurementId) {
      recordProjectId(await this.spotAccess.requireProcurementProjectId(procurementId));
    }

    if (procurementPaymentId) {
      recordProjectId(await this.spotAccess.requirePaymentProjectId(procurementPaymentId));
    }

    if (receiptId) {
      recordProjectId(await this.spotAccess.requireReceiptProjectId(receiptId));
    }

    if (clearingAllocationId) {
      const allocation = await this.prisma.invoiceClearingAllocation.findUnique({
        where: { id: clearingAllocationId },
        select: { projectId: true }
      });
      if (!allocation) {
        throw new ForbiddenException("清算发票分配不存在或当前账号无权访问");
      }
      recordProjectId(allocation.projectId);
    }

    if (evidenceRepairImpactId) {
      const impact = await this.prisma.invoiceEvidenceRepairImpact.findUnique({
        where: { id: evidenceRepairImpactId },
        select: { projectId: true, clearingCaseId: true }
      });
      if (!impact) {
        throw new ForbiddenException("发票证据修复资源不存在或当前账号无权访问");
      }
      recordProjectId(impact.projectId);
    }

    if (allocationId) {
      recordProjectId(await this.spotAccess.requireInvoiceAllocationProjectId(allocationId));
    }

    let resolvedPaymentViaSpot = false;
    if (paymentId && !paymentRequestId) {
      const spotProjectId = await this.spotAccess.findPaymentProjectId(paymentId);
      if (spotProjectId) {
        recordProjectId(spotProjectId);
        resolvedPaymentViaSpot = true;
      }
    }
    const paymentReference = paymentRequestId ?? (resolvedPaymentViaSpot ? undefined : paymentId);
    if (paymentReference) {
      const payment = await this.prisma.paymentRequest.findFirst({
        where: { OR: [{ id: paymentReference }, { code: paymentReference }] },
        select: { projectId: true }
      });

      if (!payment) {
        throw new ForbiddenException("付款资源不存在或当前账号无权访问");
      }
      recordProjectId(payment.projectId);
    }

    if (settlementIdFromParams) {
      const settlement = await this.prisma.settlement.findFirst({
        where: { OR: [{ id: settlementIdFromParams }, { code: settlementIdFromParams }] },
        select: { projectId: true }
      });

      recordProjectId(settlement?.projectId);
    }

    if (contractBillIdFromParams) {
      recordProjectId(await this.extractProjectIdFromContractBill(contractBillIdFromParams));
    }

    if (targetContractVersionId) {
      recordProjectId(await this.extractProjectIdFromContractVersion(targetContractVersionId));
    }

    if (negotiationRoundId) {
      recordProjectId(
        await this.extractProjectIdFromContractNegotiationRound(negotiationRoundId)
      );
    }

    if (contractDifferenceId) {
      recordProjectId(
        await this.extractProjectIdFromContractDocumentDifference(contractDifferenceId)
      );
    }

    if (offlineRevisionId && !takeoverIdFromParams) {
      recordProjectId(
        await this.extractProjectIdFromContractOfflineRevision(offlineRevisionId)
      );
    }

    if (takeoverIdFromParams && !projectIdFromParams) {
      const takeover = await this.prisma.contractTakeover.findUnique({
        where: { id: takeoverIdFromParams },
        select: { projectId: true }
      });
      recordProjectId(takeover?.projectId);
    }

    if (generatedDocumentId) {
      recordProjectId(
        await this.extractProjectIdFromContractGeneratedDocument(generatedDocumentId)
      );
    }

    if (contractVersionIdFromParams) {
      let projectId = await this.extractProjectIdFromContractVersion(contractVersionIdFromParams);
      if (!projectId && requiredAction === "contract.draft.delete") {
        const receipt = await this.prisma.contractPristineDraftDeletionReceipt.findUnique({
          where: { contractVersionId: contractVersionIdFromParams },
          select: { projectId: true }
        });
        projectId = receipt?.projectId;
      }
      recordProjectId(projectId);
    }

    if (contractIdFromParams) {
      const contract = await this.prisma.contract.findFirst({
        where: { OR: [{ id: contractIdFromParams }, { code: contractIdFromParams }] },
        select: { projectId: true }
      });

      recordProjectId(contract?.projectId);
    }

    if (projectIdFromParams) {
      recordProjectId(projectIdFromParams);
    }

    if (clearingCaseIdFromBody) {
      const clearingCase = await this.prisma.clearingCase.findUnique({
        where: { id: clearingCaseIdFromBody },
        select: { projectId: true }
      });
      if (!clearingCase) {
        throw new ForbiddenException("清算案件不存在或当前账号无权访问");
      }
      recordProjectId(clearingCase.projectId);
    }

    const resolvedContractVersionIds = new Set<string>();
    if (contractVersionIdFromParams) resolvedContractVersionIds.add(contractVersionIdFromParams);
    if (targetContractVersionId) resolvedContractVersionIds.add(targetContractVersionId);

    if (contractVersionIdFromBody && !resolvedContractVersionIds.has(contractVersionIdFromBody)) {
      resolvedContractVersionIds.add(contractVersionIdFromBody);
      recordProjectId(await this.extractProjectIdFromContractVersion(contractVersionIdFromBody));
    }

    if (settlementIdFromBody && settlementIdFromBody !== settlementIdFromParams) {
      const settlement = await this.prisma.settlement.findFirst({
        where: { OR: [{ id: settlementIdFromBody }, { code: settlementIdFromBody }] },
        select: { projectId: true }
      });

      recordProjectId(settlement?.projectId);
    }

    if (signedSettlementIdFromBody) {
      const signedSettlement = await this.prisma.signedContractSettlement.findUnique({
        where: { id: signedSettlementIdFromBody },
        select: { projectId: true }
      });
      if (!signedSettlement) {
        throw new ForbiddenException("已签结算资源不存在或当前账号无权访问");
      }
      recordProjectId(signedSettlement.projectId);
    }

    if (affiliateSettlementFactId) {
      const fact = await this.prisma.projectAffiliateSettlementFact.findUnique({
        where: { id: affiliateSettlementFactId },
        select: { projectId: true }
      });
      if (!fact) {
        throw new ForbiddenException("表外结算记录不存在或当前账号无权访问");
      }
      recordProjectId(fact.projectId);
    }

    const resolvedAffiliateContractFactIds = new Set<string>();
    if (affiliateContractFactIdFromBody) {
      resolvedAffiliateContractFactIds.add(affiliateContractFactIdFromBody);
      const fact = await this.prisma.projectAffiliateContractFact.findUnique({
        where: { id: affiliateContractFactIdFromBody },
        select: { projectId: true }
      });
      if (!fact) {
        throw new ForbiddenException("表外合同记录不存在或当前账号无权访问");
      }
      recordProjectId(fact.projectId);
    }

    if (
      affiliateContractFactIdFromQuery &&
      !resolvedAffiliateContractFactIds.has(affiliateContractFactIdFromQuery)
    ) {
      const fact = await this.prisma.projectAffiliateContractFact.findUnique({
        where: { id: affiliateContractFactIdFromQuery },
        select: { projectId: true }
      });
      if (!fact) {
        throw new ForbiddenException("表外合同记录不存在或当前账号无权访问");
      }
      recordProjectId(fact.projectId);
    }

    if (contractVersionIdFromQuery && !resolvedContractVersionIds.has(contractVersionIdFromQuery)) {
      recordProjectId(await this.extractProjectIdFromContractVersion(contractVersionIdFromQuery));
    }

    if (projectIdFromBody) {
      recordProjectId(projectIdFromBody);
    }

    if (projectIdFromQuery) {
      recordProjectId(projectIdFromQuery);
    }

    return resolvedProjectId;
  }

  private supportsRawSqlJoin(hasOrmFallback: boolean): boolean {
    if (typeof this.prisma.$queryRaw !== "function") return false;
    if (this.prisma instanceof PrismaClient) return true;
    return !hasOrmFallback;
  }

  private async extractProjectIdFromContractVersion(contractVersionId: string) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractVersion?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractVersion" cv
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE cv."id" = ${contractVersionId}
        LIMIT 1
      `);
      return rows[0]?.projectId;
    }
    const contractVersion = await this.prisma.contractVersion.findUnique({
      where: { id: contractVersionId },
      select: { contractId: true }
    });
    if (!contractVersion) {
      return undefined;
    }
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractVersion.contractId },
      select: { projectId: true }
    });

    return contract?.projectId;
  }

  private async extractProjectIdFromContractBill(contractBillId: string) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractBill?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractBill" b
        JOIN "ContractVersion" cv ON cv."id" = b."contractVersionId"
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE b."id" = ${contractBillId}
        LIMIT 1
      `);
      if (!rows[0]?.projectId) {
        throw new ForbiddenException("合同清单资源不存在或当前账号无权访问");
      }
      return rows[0].projectId;
    }
    const bill = await this.prisma.contractBill.findUnique({
      where: { id: contractBillId },
      select: { contractVersionId: true }
    });
    if (!bill) {
      throw new ForbiddenException("合同清单资源不存在或当前账号无权访问");
    }
    const projectId = await this.extractProjectIdFromContractVersion(
      bill.contractVersionId
    );
    if (!projectId) {
      throw new ForbiddenException("合同清单资源不存在或当前账号无权访问");
    }
    return projectId;
  }

  private async extractProjectIdFromContractNegotiationRound(roundId: string) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractNegotiationRound?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractNegotiationRound" r
        JOIN "ContractVersion" cv ON cv."id" = r."contractVersionId"
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE r."id" = ${roundId}
        LIMIT 1
      `);
      if (!rows[0]?.projectId) {
        throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
      }
      return rows[0].projectId;
    }
    const round = await this.prisma.contractNegotiationRound.findUnique({
      where: { id: roundId },
      select: { contractVersionId: true }
    });
    return this.requireContractDocumentProjectId(round?.contractVersionId);
  }

  private async extractProjectIdFromContractOfflineRevision(revisionId: string) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractOfflineRevision?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractOfflineRevision" r
        JOIN "ContractVersion" cv ON cv."id" = r."contractVersionId"
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE r."id" = ${revisionId}
        LIMIT 1
      `);
      if (!rows[0]?.projectId) {
        throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
      }
      return rows[0].projectId;
    }
    const revision = await this.prisma.contractOfflineRevision.findUnique({
      where: { id: revisionId },
      select: { contractVersionId: true }
    });
    return this.requireContractDocumentProjectId(revision?.contractVersionId);
  }

  private async extractProjectIdFromContractGeneratedDocument(documentId: string) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractGeneratedDocument?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractGeneratedDocument" d
        JOIN "ContractVersion" cv ON cv."id" = d."contractVersionId"
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE d."id" = ${documentId}
        LIMIT 1
      `);
      if (!rows[0]?.projectId) {
        throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
      }
      return rows[0].projectId;
    }
    const document = await this.prisma.contractGeneratedDocument.findUnique({
      where: { id: documentId },
      select: { contractVersionId: true }
    });
    return this.requireContractDocumentProjectId(document?.contractVersionId);
  }

  private async extractProjectIdFromContractDocumentDifference(
    differenceId: string
  ) {
    if (this.supportsRawSqlJoin(typeof this.prisma.contractDocumentDifference?.findUnique === "function")) {
      const rows = await this.prisma.$queryRaw<Array<{ projectId: string }>>(Prisma.sql`
        SELECT c."projectId"
        FROM "ContractDocumentDifference" diff
        JOIN "ContractDocumentComparison" cmp ON cmp."id" = diff."comparisonId"
        LEFT JOIN "ContractOfflineRevision" rev ON rev."id" = cmp."offlineRevisionId"
        LEFT JOIN "ContractNegotiationRound" rnd ON rnd."id" = cmp."negotiationRoundId"
        JOIN "ContractVersion" cv ON cv."id" = CASE WHEN cmp."offlineRevisionId" IS NOT NULL THEN rev."contractVersionId" ELSE rnd."contractVersionId" END
        JOIN "Contract" c ON c."id" = cv."contractId"
        WHERE diff."id" = ${differenceId}
        LIMIT 1
      `);
      if (!rows[0]?.projectId) {
        throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
      }
      return rows[0].projectId;
    }
    const difference = await this.prisma.contractDocumentDifference.findUnique({
      where: { id: differenceId },
      select: { comparisonId: true }
    });
    if (!difference) {
      throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
    }
    const comparison = await this.prisma.contractDocumentComparison.findUnique({
      where: { id: difference.comparisonId },
      select: { negotiationRoundId: true, offlineRevisionId: true }
    });
    if (!comparison) {
      throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
    }
    if (comparison.offlineRevisionId) {
      return this.extractProjectIdFromContractOfflineRevision(
        comparison.offlineRevisionId
      );
    }
    return this.extractProjectIdFromContractNegotiationRound(
      comparison.negotiationRoundId
    );
  }

  private async requireContractDocumentProjectId(
    contractVersionId: string | undefined
  ) {
    if (!contractVersionId) {
      throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
    }
    const projectId = await this.extractProjectIdFromContractVersion(
      contractVersionId
    );
    if (!projectId) {
      throw new ForbiddenException("合同文档资源不存在或当前账号无权访问");
    }
    return projectId;
  }
}

function clearingDelegationScope(
  request: AuthenticatedRequest,
  action: BusinessAction
) {
  const eventId = request.params?.eventId;
  if (typeof eventId === "string" && eventId) {
    return { actionKey: action, resourceType: "clearing_event", resourceId: eventId };
  }
  const caseId = request.params?.caseId;
  if (typeof caseId === "string" && caseId) {
    return { actionKey: action, resourceType: "clearing_case", resourceId: caseId };
  }
  const bodyCaseId = typeof request.body?.clearingCaseId === "string"
    ? request.body.clearingCaseId.trim()
    : "";
  if (bodyCaseId) {
    return {
      actionKey: action,
      resourceType: "clearing_case",
      resourceId: bodyCaseId
    };
  }
  const projectId = typeof request.body?.projectId === "string"
    ? request.body.projectId
    : typeof request.query?.projectId === "string"
      ? request.query.projectId
      : undefined;
  return projectId
    ? { actionKey: action, resourceType: "clearing_project", resourceId: projectId }
    : null;
}
