import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canReadDraftRecord, withDraftOwnerOnlyWhere } from "../common/draft-visibility";
import { createHash, randomUUID } from "node:crypto";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_SUMMARY_VIEW_ROLE_KEYS,
  GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  canPerform,
  chinaDateOnly,
  isDirectPaymentContract,
  normalizeContractTypeKey,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { ApprovalTransitionNotificationService } from "../approval/approval-transition-notification.service";
import {
  IndependentRejectionNotificationService,
  loadActiveRoleHolderUserIds
} from "../approval/independent-rejection-notification.service";
import {
  isFrozenDelegateAssignmentLive,
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity,
  type ApprovalReviewIdentity,
  type FrozenApprovalAssignment,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import {
  assertOrdinaryApplicantCannotReview,
  confirmApprovalSelfReview
} from "../approval/approval-self-review";
import {
  activeApprovalNodeIndexes,
  isApprovalDutyComplete,
  isParallelApprovalRound
} from "../approval/parallel-approval-protocol";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  pickPendingHandlerFields,
  resolveRoleHolderNamesBatch,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ensureDownstreamBusinessPartyInTransaction } from "../business-party/business-party-auto-ingest";
import { ContractApprovalRouteService } from "../contract/contract-approval-route.service";
import { loadContractOwnerRisk } from "../contract/contract-owner-risk";
import { PrismaService } from "../database/prisma.service";
import {
  acquireFileBusinessBindingTransactionLock,
  nonReceiptBusinessFileBindingIds
} from "../file/file-business-binding";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { formatMoneyCentsAsYuan, moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { resolveCurrentProjectAffiliate } from "../project/project-affiliate-subject";
import type {
  ConfirmExternalContractArchiveDto,
  ConfirmExternalContractSealDto,
  CreateExternalContractApplicationDto,
  ExternalContractApplicationType,
  ExternalContractTypeKey,
  ReviewExternalContractApplicationDto,
  UpdateExternalContractApplicationDto,
  UploadExternalContractSignedArchiveDto
} from "./dto/external-contract-application.dto";

export const EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE = "external_contract_application";

const OUTSIDE_CONTRACT_TYPES = new Set<string>([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement",
  "general_direct_payment"
]);

const UPWARD_CONTRACT_TYPES = new Set<string>([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "generic_contract",
  "general_settlement"
]);

const EDITABLE_STATUSES = new Set(["draft", "returned_for_revision"]);
const EXTERNAL_CONTRACT_DRAFT_VISIBILITY_STATUSES = ["draft", "returned_for_revision"] as const;
const FULL_CONTRACT_READ_ROLES = new Set<RoleKey>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.filter((role) => role !== "super_admin"),
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);
const SUMMARY_CONTRACT_READ_ROLES = new Set<RoleKey>(CONTRACT_SUMMARY_VIEW_ROLE_KEYS);

function hasFullContractReadRole(roleKeys: readonly RoleKey[]): boolean {
  return roleKeys.some((role) => FULL_CONTRACT_READ_ROLES.has(role));
}

function hasSummaryContractReadRole(roleKeys: readonly RoleKey[]): boolean {
  return roleKeys.some((role) => SUMMARY_CONTRACT_READ_ROLES.has(role));
}

const SELF_OPERATED_EXTERNAL_APPLICATION_FORBIDDEN_MESSAGE =
  "自营总包项目无外部施工企业，不支持发起或办理表外/对上合同申请";

async function assertProjectAllowsExternalContractApplication(
  client: { project?: { findUnique?: unknown; findFirst?: unknown } },
  projectId: string,
  knownContractingMode?: string | null
): Promise<void> {
  let contractingMode = knownContractingMode;
  if (contractingMode === undefined) {
    if (typeof client.project?.findUnique === "function") {
      const project = await (
        client.project.findUnique as (args: {
          where: { id: string };
          select: { contractingMode: true };
        }) => Promise<{ contractingMode?: string | null } | null>
      )({
        where: { id: projectId },
        select: { contractingMode: true }
      });
      contractingMode = project?.contractingMode;
    } else if (typeof client.project?.findFirst === "function") {
      const project = await (
        client.project.findFirst as (args: {
          where: { id: string };
          select: { contractingMode: true };
        }) => Promise<{ contractingMode?: string | null } | null>
      )({
        where: { id: projectId },
        select: { contractingMode: true }
      });
      contractingMode = project?.contractingMode;
    }
  }
  if (contractingMode === "self_operated") {
    throw new BadRequestException(SELF_OPERATED_EXTERNAL_APPLICATION_FORBIDDEN_MESSAGE);
  }
}

@Injectable()
export class ExternalContractApplicationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly routeService: ContractApprovalRouteService,
    @Optional() private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly visibility?: ProjectVisibilityService,
    @Optional() private readonly transitionNotices?: ApprovalTransitionNotificationService,
    @Optional()
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort = missingOperatingSourceReplayService(),
    @Optional() private readonly independentNotifications?: IndependentRejectionNotificationService
  ) {}

  private resolveVisibilityService(): ProjectVisibilityService | undefined {
    if (this.visibility) return this.visibility;
    if (
      typeof this.prisma?.project?.findMany === "function" &&
      typeof this.prisma?.projectRosterMember?.groupBy === "function"
    ) {
      return new ProjectVisibilityService(this.prisma);
    }
    return undefined;
  }

  async list(
    actorUserId: string,
    filters?: {
      projectId?: string;
      applicationType?: string;
      status?: string;
    }
  ) {
    const visibility = this.resolveVisibilityService();
    const visibleProjectIds = visibility
      ? await visibility.visibleProjectIds(actorUserId)
      : null;
    const projectIdFilter = filters?.projectId?.trim() || undefined;
    if (
      projectIdFilter &&
      visibleProjectIds !== null &&
      !visibleProjectIds.includes(projectIdFilter)
    ) {
      throw new ForbiddenException("当前账号无权查看该项目的新签表外或对上合同申请");
    }
    const where: Prisma.ExternalContractApplicationWhereInput = {
      ...(projectIdFilter
        ? { projectId: projectIdFilter }
        : visibleProjectIds !== null
          ? { projectId: { in: visibleProjectIds } }
          : {}),
      ...(filters?.applicationType && ["outside", "upward"].includes(filters.applicationType)
        ? { applicationType: filters.applicationType }
        : {}),
      ...(filters?.status?.trim() ? { status: filters.status.trim() } : {})
    };

    const rows = await this.prisma.externalContractApplication.findMany({
      where: withDraftOwnerOnlyWhere(
        where as Record<string, unknown>,
        actorUserId,
        {
          ownerFields: ["applicantUserId"],
          draftStatuses: EXTERNAL_CONTRACT_DRAFT_VISIBILITY_STATUSES
        }
      ) as Prisma.ExternalContractApplicationWhereInput,
      include: { files: { select: { fileRole: true } } },
      orderBy: [{ createdAt: "desc" }]
    });

    const projectIds = [...new Set(rows.map((r) => r.projectId))];
    const roleMap = new Map<string, RoleKey[]>();
    if (projectIds.length) {
      if (visibility && typeof visibility.effectiveRoleKeysByProject === "function") {
        const resolved = await visibility.effectiveRoleKeysByProject(actorUserId, projectIds);
        for (const [pid, roles] of resolved.entries()) {
          roleMap.set(pid, roles);
        }
      } else {
        for (const pid of projectIds) {
          const scopes = await loadActorRoleScopes(this.prisma, actorUserId, pid);
          const hasProjectAccess =
            scopes.globalRoleKeys.some((role) =>
              (GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS as readonly RoleKey[]).includes(role)
            ) || scopes.projectRoleKeys.length > 0;
          roleMap.set(
            pid,
            hasProjectAccess
              ? resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys)
              : []
          );
        }
      }
    }

    const visibleEntries: Array<{ row: (typeof rows)[number]; summaryOnly: boolean }> = [];
    for (const row of rows) {
      if (
        !canReadDraftRecord({
          status: row.status,
          draftStatuses: EXTERNAL_CONTRACT_DRAFT_VISIBILITY_STATUSES,
          actorUserId,
          ownerUserIds: [row.applicantUserId]
        })
      ) {
        continue;
      }
      const roles = roleMap.get(row.projectId) ?? [];
      const isFull = hasFullContractReadRole(roles) || row.applicantUserId === actorUserId;
      if (isFull) {
        visibleEntries.push({ row, summaryOnly: false });
        continue;
      }
      if (hasSummaryContractReadRole(roles) && row.status === "effective") {
        visibleEntries.push({ row, summaryOnly: true });
      }
    }

    const visibleProjectIdsForMeta = [...new Set(visibleEntries.map((entry) => entry.row.projectId))];
    const userIds = [
      ...new Set(
        visibleEntries.flatMap(({ row }) =>
          [
            row.applicantUserId,
            row.sealConfirmedByUserId,
            row.archiveUploadedByUserId,
            row.archiveConfirmedByUserId
          ].filter((id): id is string => Boolean(id))
        )
      )
    ];
    const pendingApprovalIds = visibleEntries
      .filter(({ row, summaryOnly }) => !summaryOnly && row.status === "in_approval")
      .map(({ row }) => row.id);
    const projectIdByAppId = new Map(visibleEntries.map(({ row }) => [row.id, row.projectId]));
    const postApprovalRoleRequests = visibleEntries.flatMap<RoleHolderLookupRequest>(({ row, summaryOnly }) => {
      if (summaryOnly) return [];
      if (row.status === "approved_pending_seal") {
        return [{ key: row.id, roleKeys: ["comprehensive_director"], projectId: row.projectId, scope: "global" }];
      }
      if (row.status === "pending_archive_confirm") {
        return [{ key: row.id, roleKeys: ["contract_director"], projectId: row.projectId, scope: "any" }];
      }
      if (row.status === "seal_approved_pending_archive" || row.status === "approved_pending_archive") {
        return [{ key: row.id, roleKeys: ["contract_staff", "contract_director"], projectId: row.projectId, scope: "any" }];
      }
      return [];
    });
    const [projects, users, activeApprovals, postApprovalHolders] = await Promise.all([
      visibleProjectIdsForMeta.length
        ? this.prisma.project.findMany({
            where: { id: { in: visibleProjectIdsForMeta } },
            select: { id: true, name: true, code: true }
          })
        : [],
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true }
          })
        : [],
      pendingApprovalIds.length
        ? loadActiveApprovalSummaries(
            this.prisma,
            "external_contract_application",
            pendingApprovalIds,
            {
              projectIdByBusinessId: projectIdByAppId,
              prioritizeUserId: actorUserId
            }
          )
        : Promise.resolve(new Map()),
      postApprovalRoleRequests.length
        ? resolveRoleHolderNamesBatch(this.prisma, postApprovalRoleRequests)
        : Promise.resolve(new Map<string, string[]>())
    ]);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const userNameById = new Map(users.map((u) => [u.id, u.name]));

    return {
      items: visibleEntries.map(({ row, summaryOnly }) => {
        const applicantName = userNameById.get(row.applicantUserId) ?? "未记录";
        let handlerFields = {};
        if (!summaryOnly) {
          if (row.status === "in_approval") {
            const activeApproval = activeApprovals.get(row.id);
            if (activeApproval) {
              handlerFields = pickPendingHandlerFields(activeApproval);
            }
          } else if (row.status === "approved_pending_seal") {
            const holders = postApprovalHolders.get(row.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? ("any" as const) : ("single" as const),
              currentHandlerSubtitle: "待综合部主管确认用章"
            };
          } else if (row.status === "pending_archive_confirm") {
            const holders = postApprovalHolders.get(row.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? ("any" as const) : ("single" as const),
              currentHandlerSubtitle: "待合同部主管确认归档"
            };
          } else if (row.status === "seal_approved_pending_archive" || row.status === "approved_pending_archive") {
            const holders = postApprovalHolders.get(row.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? ("any" as const) : ("single" as const),
              currentHandlerSubtitle: "待上传已签扫描件"
            };
          } else if (row.status === "draft") {
            handlerFields = {
              currentHandlerNames: applicantName !== "未记录" ? [applicantName] : [],
              currentHandlerMode: "single" as const,
              currentHandlerSubtitle: "草稿待提交"
            };
          } else if (row.status === "returned_for_revision") {
            handlerFields = {
              currentHandlerNames: applicantName !== "未记录" ? [applicantName] : [],
              currentHandlerMode: "single" as const,
              currentHandlerSubtitle: "已退回待修改"
            };
          } else if (row.status === "rejected" || row.status === "abandoned") {
            // B15：永久驳回/放弃属终态，不挂经办人待办，也不错标「已退回待修改」。
            handlerFields = {
              currentHandlerNames: [],
              currentHandlerMode: "single" as const,
              currentHandlerSubtitle: row.status === "abandoned" ? "已放弃（已结束）" : "审批已驳回（已结束）"
            };
          }
        }
        return {
          id: row.id,
          applicationCode: row.applicationCode,
          paperContractNumber: row.paperContractNumber,
          applicationType: row.applicationType as ExternalContractApplicationType,
          projectId: row.projectId,
          projectName: projectById.get(row.projectId)?.name ?? "",
          contractTypeKey: row.contractTypeKey,
          contractName: row.contractName,
          partyAName: row.affiliateNameSnapshot,
          partyBName: row.counterpartyName,
          amountNature: row.amountNature,
          amountCents: summaryOnly || row.amountCents === null ? null : moneyCentsToApi(row.amountCents),
          taxRateBps: summaryOnly ? null : row.taxRateBps,
          status: row.status,
          applicantUserId: row.applicantUserId,
          applicantName,
          approvalInstanceId: summaryOnly ? null : row.approvalInstanceId,
          submittedAt: row.submittedAt?.toISOString() ?? null,
          approvedAt: row.approvedAt?.toISOString() ?? null,
          sealConfirmedAt: row.sealConfirmedAt?.toISOString() ?? null,
          signedAt: row.signedAt?.toISOString() ?? null,
          archiveConfirmedAt: row.archiveConfirmedAt?.toISOString() ?? null,
          materializedAffiliateFactId: summaryOnly ? null : row.materializedAffiliateFactId,
          materializedAffiliateCompanyContractId: summaryOnly ? null : row.materializedAffiliateCompanyContractId,
          draftFileCount: summaryOnly ? 0 : row.files.filter((f) => f.fileRole === "draft_document").length,
          signedFileCount: summaryOnly ? 0 : row.files.filter((f) => f.fileRole === "signed_archive").length,
          ...handlerFields,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString()
        };
      })
    };
  }

  async getDetail(applicationId: string, actorUserId: string) {
    const app = await this.prisma.externalContractApplication.findUnique({
      where: { id: applicationId },
      include: { files: { orderBy: [{ fileRole: "asc" }, { displayOrder: "asc" }] } }
    });
    if (!app) {
      throw new NotFoundException("新签表外或对上合同申请不存在");
    }
    const visibility = this.resolveVisibilityService();
    let hasProjectVisibility = true;
    if (visibility) {
      const visibleIds = await visibility.visibleProjectIds(actorUserId);
      hasProjectVisibility = visibleIds.includes(app.projectId);
    }
    const actorScopes = await loadActorRoleScopes(this.prisma, actorUserId, app.projectId);
    if (!visibility) {
      hasProjectVisibility =
        actorScopes.globalRoleKeys.some((role) =>
          (GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS as readonly RoleKey[]).includes(role)
        ) || actorScopes.projectRoleKeys.length > 0;
    }
    const actorRoles = resolveEffectiveRoleKeys(
      actorScopes.globalRoleKeys,
      actorScopes.projectRoleKeys
    );
    if (
      !canReadDraftRecord({
        status: app.status,
        draftStatuses: EXTERNAL_CONTRACT_DRAFT_VISIBILITY_STATUSES,
        actorUserId,
        ownerUserIds: [app.applicantUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看该合同申请");
    }
    const isFullRead = hasFullContractReadRole(actorRoles) || app.applicantUserId === actorUserId;
    const isSummaryOnly = !isFullRead && hasSummaryContractReadRole(actorRoles);
    const isDraftOrUnboundAbandoned =
      app.status === "draft" ||
      app.status === "returned_for_revision" ||
      (app.status === "abandoned" && !app.submittedAt && !app.approvalInstanceId);
    const externalFileReadRoleSet = new Set<RoleKey>([
      "contract_staff",
      "contract_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "comprehensive_director",
      "comprehensive_staff",
      "project_manager",
      "material_director",
      "engineering_director",
      "budget_director"
    ]);
    const isSuperAdmin =
      actorScopes.globalRoleKeys.includes("super_admin") ||
      actorScopes.projectRoleKeys.includes("super_admin");
    let preloadedApprovalInstance: Awaited<ReturnType<typeof this.prisma.approvalInstance.findUnique>> | null = null;
    let preloadedApprovalLogs: Awaited<ReturnType<typeof this.prisma.approvalActionLog.findMany>> | null = null;
    let isExternalApprovalParticipantOrDelegated = false;

    const evaluateExternalApprovalParticipation = async (
      instance: NonNullable<typeof preloadedApprovalInstance>,
      logs: NonNullable<typeof preloadedApprovalLogs>
    ): Promise<boolean> => {
      if (isDraftOrUnboundAbandoned || isSuperAdmin) return false;
      if (instance.applicantUserId === actorUserId) return true;
      const reviewActions = new Set([
        "approve",
        "reject",
        "reject_previous",
        "return_to_previous",
        "return_to_applicant",
        "transfer",
        "delegate"
      ]);
      if (
        logs.some(
          (log) =>
            (log.actorUserId === actorUserId || log.representedUserId === actorUserId) &&
            reviewActions.has(log.action)
        )
      ) {
        return true;
      }
      if (!["in_progress", "approval_pending"].includes(instance.status)) return false;
      const nodes = Array.isArray(instance.frozenNodes)
        ? (instance.frozenNodes as unknown as FrozenApprovalNode[])
        : [];
      if (!nodes.length) return false;
      const parallel = isParallelApprovalRound(nodes);
      const startIndex = parallel ? 0 : Math.max(0, instance.currentNodeIndex);
      const now = new Date();
      const verification = await loadFrozenDelegateAssignmentVerification(this.prisma, nodes, {
        resourceType: "external_contract_application",
        resourceId: app.id
      });
      const delegationClient = (this.prisma as unknown as {
        approvalDelegation?: {
          findMany?: (args: Record<string, unknown>) => Promise<Array<{
            fromUserId: string;
            enabled?: boolean;
            startsAt?: Date;
            endsAt?: Date;
            actionKey?: string | null;
            resourceType?: string | null;
            resourceId?: string | null;
          }>>;
        };
      }).approvalDelegation;
      const rawDelegations = typeof delegationClient?.findMany === "function"
        ? await delegationClient.findMany({
            where: {
              toUserId: actorUserId,
              enabled: true,
              startsAt: { lte: now },
              endsAt: { gt: now },
              actionKey: null,
              resourceType: null,
              resourceId: null
            },
            select: {
              fromUserId: true,
              enabled: true,
              startsAt: true,
              endsAt: true,
              actionKey: true,
              resourceType: true,
              resourceId: true
            }
          })
        : [];
      const activeDelegators: Array<{
        userId: string;
        roleKeys: RoleKey[];
        roleScopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] };
      }> = [];
      for (const delegation of rawDelegations) {
        if (delegation.enabled === false) continue;
        if (delegation.actionKey != null || delegation.resourceType != null || delegation.resourceId != null) continue;
        const principal = typeof this.prisma.user?.findUnique === "function"
          ? await this.prisma.user.findUnique({ where: { id: delegation.fromUserId }, select: { isActive: true } })
          : { isActive: true };
        if (principal && principal.isActive === false) continue;
        const principalScopes = await loadActorRoleScopes(this.prisma, delegation.fromUserId, app.projectId);
        if (
          principalScopes.globalRoleKeys.includes("super_admin") ||
          principalScopes.projectRoleKeys.includes("super_admin")
        ) {
          continue;
        }
        activeDelegators.push({
          userId: delegation.fromUserId,
          roleKeys: resolveEffectiveRoleKeys(principalScopes.globalRoleKeys, principalScopes.projectRoleKeys),
          roleScopes: principalScopes
        });
      }
      for (let idx = startIndex; idx < nodes.length; idx += 1) {
        const node = nodes[idx];
        if (!node || node.skipped === true || isApprovalDutyComplete(node as unknown as Record<string, unknown>)) {
          continue;
        }
        const directOrDelegated = resolveApprovalReviewIdentity({
          node,
          actorUserId,
          actorRoleKeys: actorRoles,
          actorRoleScopes: actorScopes,
          activeDelegators,
          now,
          delegateAssignmentVerification: verification
        });
        if (directOrDelegated) return true;
        const assignments = Array.isArray(node.assignments)
          ? (node.assignments as FrozenApprovalAssignment[])
          : [];
        if (
          assignments.some(
            (a) => a.toUserId === actorUserId && isFrozenDelegateAssignmentLive(a, now, verification)
          )
        ) {
          return true;
        }
      }
      return false;
    };

    if ((!hasProjectVisibility || !isFullRead) && !isDraftOrUnboundAbandoned && app.approvalInstanceId) {
      [preloadedApprovalInstance, preloadedApprovalLogs] = await Promise.all([
        this.prisma.approvalInstance.findUnique({ where: { id: app.approvalInstanceId } }),
        this.prisma.approvalActionLog.findMany({
          where: { approvalInstanceId: app.approvalInstanceId },
          orderBy: { createdAt: "asc" }
        })
      ]);
      if (preloadedApprovalInstance && preloadedApprovalLogs) {
        isExternalApprovalParticipantOrDelegated = await evaluateExternalApprovalParticipation(
          preloadedApprovalInstance,
          preloadedApprovalLogs
        );
      }
    }

    if (!hasProjectVisibility && !isExternalApprovalParticipantOrDelegated) {
      throw new ForbiddenException("当前账号无权查看该合同申请");
    }

    const effectiveFullRead = isFullRead || isExternalApprovalParticipantOrDelegated;
    const effectiveSummaryOnly = !effectiveFullRead && isSummaryOnly;
    if (!effectiveFullRead && !effectiveSummaryOnly) {
      throw new ForbiddenException("当前账号无权查看该合同申请");
    }
    if (effectiveSummaryOnly && app.status !== "effective") {
      throw new ForbiddenException("当前岗位仅可查看已归档生效的合同摘要");
    }

    const fileIds = effectiveSummaryOnly ? [] : app.files.map((f) => f.fileId);
    const [project, fileObjects, approvalInstance, approvalLogs, ownerRisk] = await Promise.all([
      this.prisma.project.findUnique({
        where: { id: app.projectId },
        select: { id: true, name: true, code: true, isActive: true }
      }),
      fileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true }
          })
        : [],
      !effectiveSummaryOnly && app.approvalInstanceId
        ? preloadedApprovalInstance ??
          this.prisma.approvalInstance.findUnique({
            where: { id: app.approvalInstanceId }
          })
        : null,
      !effectiveSummaryOnly && app.approvalInstanceId
        ? preloadedApprovalLogs ??
          this.prisma.approvalActionLog.findMany({
            where: { approvalInstanceId: app.approvalInstanceId },
            orderBy: { createdAt: "asc" }
          })
        : [],
      effectiveSummaryOnly
        ? null
        : app.applicationType === "outside"
          ? loadContractOwnerRisk(this.prisma, app.projectId, {
              excludeExternalApplicationId: app.id,
              additionalDownstreamAmountCents:
                app.materializedAffiliateFactId === null && app.amountNature === "fixed"
                  ? (app.amountCents ?? 0n)
                  : 0n
            })
          : loadContractOwnerRisk(this.prisma, app.projectId)
    ]);
    if (
      !isExternalApprovalParticipantOrDelegated &&
      !effectiveSummaryOnly &&
      !isDraftOrUnboundAbandoned &&
      approvalInstance
    ) {
      isExternalApprovalParticipantOrDelegated = await evaluateExternalApprovalParticipation(
        approvalInstance,
        approvalLogs
      );
    }

    const userIds = new Set<string>([app.applicantUserId]);
    if (app.sealConfirmedByUserId) userIds.add(app.sealConfirmedByUserId);
    if (app.archiveUploadedByUserId) userIds.add(app.archiveUploadedByUserId);
    if (app.archiveConfirmedByUserId) userIds.add(app.archiveConfirmedByUserId);
    for (const log of approvalLogs) {
      userIds.add(log.actorUserId);
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: Array.from(userIds) } },
      select: { id: true, name: true }
    });
    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const fileById = new Map(fileObjects.map((f) => [f.id, f]));

    const isContractRole =
      actorRoles.includes("contract_staff") || actorRoles.includes("contract_director");
    const isDirector = actorRoles.includes("contract_director");
    const isSealRole = canPerform("contract.seal", actorScopes.globalRoleKeys);

    const frozenNodes = Array.isArray(approvalInstance?.frozenNodes)
      ? (approvalInstance.frozenNodes as unknown as FrozenApprovalNode[])
      : [];
    const isParallel = isParallelApprovalRound(frozenNodes);
    const hasOwnerContractRiskWarning = Boolean(
      ownerRisk &&
      app.applicationType === "outside" &&
      (ownerRisk.status === "missing_owner_contract" ||
        ownerRisk.status === "exceeds_owner_contract")
    );
    const pendingDuties: Array<{
      nodeIndex: number;
      name: string;
      roleKeys: string[];
      isSelfReview: boolean;
      requiresOwnerRiskConfirmation: boolean;
    }> = [];
    if (
      app.status === "in_approval" &&
      approvalInstance &&
      approvalInstance.status === "in_progress"
    ) {
      const activeIndexes = activeApprovalNodeIndexes(
        frozenNodes,
        approvalInstance.currentNodeIndex
      );
      for (const nodeIndex of activeIndexes) {
        const node = frozenNodes[nodeIndex];
        if (!node) continue;
        const identity = resolveApprovalReviewIdentity({
          node,
          actorUserId,
          actorRoleKeys: actorRoles,
          actorRoleScopes: actorScopes
        });
        if (!identity) continue;
        if (
          !canSelfReviewExternalContractDuty(
            approvalInstance.applicantUserId,
            actorUserId,
            actorRoles,
            identity
          )
        ) {
          continue;
        }
        const nodeRoleKeys = Array.isArray(node.roleKeys)
          ? node.roleKeys.filter((r): r is string => typeof r === "string")
          : [];
        const nodeIsLastSerial = !isParallel && nodeIndex + 1 >= frozenNodes.length;
        pendingDuties.push({
          nodeIndex,
          name: typeof node.name === "string" ? node.name : "审批节点",
          roleKeys: nodeRoleKeys,
          isSelfReview: approvalInstance.applicantUserId === actorUserId,
          requiresOwnerRiskConfirmation: Boolean(
            hasOwnerContractRiskWarning &&
            (isParallel ? isExecutiveApprovalNode(node) : nodeIsLastSerial)
          )
        });
      }
    }

    const canReview = pendingDuties.length > 0;
    const isSelfReview = pendingDuties.length > 0 ? pendingDuties[0].isSelfReview : false;
    const isLastApprovalNode = isParallel
      ? pendingDuties.some((duty) => duty.requiresOwnerRiskConfirmation)
      : canReview &&
        approvalInstance !== null &&
        approvalInstance.currentNodeIndex + 1 >= frozenNodes.length;

    const availableActions: string[] = [];
    if (EDITABLE_STATUSES.has(app.status) && isContractRole) {
      if (app.applicantUserId === actorUserId || isDirector) {
        availableActions.push("edit", "submit", "abandon");
      }
    }
    if (app.status === "in_approval") {
      if (canReview) availableActions.push("review");
      if (
        app.applicantUserId === actorUserId &&
        approvalInstance?.status === "in_progress" &&
        canWithdrawBeforeFirstApprovalFromLoaded(approvalInstance, approvalLogs)
      ) {
        availableActions.push("withdraw");
      }
    }
    if (app.status === "approved_pending_seal" && app.applicationType === "upward" && isSealRole) {
      availableActions.push("confirm_seal");
    }
    if (
      (app.status === "seal_approved_pending_archive" || app.status === "approved_pending_archive") &&
      isContractRole
    ) {
      availableActions.push("upload_signed_archive");
    }
    if (app.status === "pending_archive_confirm") {
      if (isContractRole) availableActions.push("upload_signed_archive");
      if (isDirector) availableActions.push("confirm_archive");
    }

    const ownerRiskRequiresConfirm = isParallel
      ? pendingDuties.some((duty) => duty.requiresOwnerRiskConfirmation)
      : Boolean(hasOwnerContractRiskWarning && isLastApprovalNode);

    if (effectiveSummaryOnly) {
      return {
        id: app.id,
        applicationCode: app.applicationCode,
        paperContractNumber: app.paperContractNumber,
        applicationType: app.applicationType as ExternalContractApplicationType,
        projectId: app.projectId,
        projectName: project?.name ?? "",
        projectCode: project?.code ?? "",
        contractTypeKey: app.contractTypeKey,
        contractName: app.contractName,
        affiliateAssignmentId: app.affiliateAssignmentId,
        affiliateNameSnapshot: app.affiliateNameSnapshot,
        affiliateCreditCodeSnapshot: app.affiliateCreditCodeSnapshot,
        partyAName: app.affiliateNameSnapshot,
        partyBName: app.counterpartyName,
        counterpartyName: app.counterpartyName,
        counterpartyVersionId: null,
        counterpartyContactName: null,
        counterpartyContactPhone: null,
        counterpartyBankName: null,
        counterpartyBankAccountName: null,
        counterpartyBankAccountNo: null,
        companyEntityId: app.companyEntityId,
        companyEntityNameSnapshot: app.companyEntityNameSnapshot,
        companyEntityCreditCodeSnapshot: app.companyEntityCreditCodeSnapshot,
        amountNature: app.amountNature,
        amountCents: null,
        taxRateBps: null,
        summary: app.summary,
        paymentTermsSummary: null,
        advanceAllowed: false,
        advanceLimitCents: null,
        advanceTermsSummary: null,
        status: app.status,
        applicantUserId: app.applicantUserId,
        applicantName: userNameById.get(app.applicantUserId) ?? "未记录",
        applicantRoleKey: app.applicantRoleKey,
        approvalInstanceId: null,
        submittedAt: app.submittedAt?.toISOString() ?? null,
        approvedAt: app.approvedAt?.toISOString() ?? null,
        sealConfirmedByUserId: app.sealConfirmedByUserId,
        sealConfirmedByName: app.sealConfirmedByUserId
          ? (userNameById.get(app.sealConfirmedByUserId) ?? "未记录")
          : null,
        sealConfirmedAt: app.sealConfirmedAt?.toISOString() ?? null,
        sealComment: null,
        signedAt: app.signedAt?.toISOString() ?? null,
        archiveUploadedByUserId: app.archiveUploadedByUserId,
        archiveUploadedByName: app.archiveUploadedByUserId
          ? (userNameById.get(app.archiveUploadedByUserId) ?? "未记录")
          : null,
        archiveUploadedAt: app.archiveUploadedAt?.toISOString() ?? null,
        archiveConfirmedByUserId: app.archiveConfirmedByUserId,
        archiveConfirmedByName: app.archiveConfirmedByUserId
          ? (userNameById.get(app.archiveConfirmedByUserId) ?? "未记录")
          : null,
        archiveConfirmedAt: app.archiveConfirmedAt?.toISOString() ?? null,
        archiveSelfConfirmed: app.archiveSelfConfirmed,
        archiveSelfConfirmReason: null,
        requiresArchiveSelfConfirmReason: false,
        canDirectArchiveConfirm: false,
        materializedAffiliateFactId: null,
        materializedAffiliateCompanyContractId: null,
        draftFiles: [],
        signedFiles: [],
        approval: null,
        ownerContractRisk: null,
        reviewContext: {
          canReview: false,
          isLastApprovalNode: false,
          isSelfReview: false,
          isParallel: false,
          pendingDuties: []
        },
        availableActions: [],
        createdAt: app.createdAt.toISOString(),
        updatedAt: app.updatedAt.toISOString()
      };
    }

    const effectiveOwnerRisk = ownerRisk!;

    const canDownloadExternalFiles = isDraftOrUnboundAbandoned
      ? app.applicantUserId === actorUserId
      : app.applicantUserId === actorUserId ||
        (!isSuperAdmin && actorRoles.some((role) => externalFileReadRoleSet.has(role))) ||
        (!isSuperAdmin && canReview) ||
        isExternalApprovalParticipantOrDelegated;

    return {
      id: app.id,
      applicationCode: app.applicationCode,
      paperContractNumber: app.paperContractNumber,
      applicationType: app.applicationType as ExternalContractApplicationType,
      projectId: app.projectId,
      projectName: project?.name ?? "",
      projectCode: project?.code ?? "",
      contractTypeKey: app.contractTypeKey,
      contractName: app.contractName,
      affiliateAssignmentId: app.affiliateAssignmentId,
      affiliateNameSnapshot: app.affiliateNameSnapshot,
      affiliateCreditCodeSnapshot: app.affiliateCreditCodeSnapshot,
      partyAName: app.affiliateNameSnapshot,
      partyBName: app.counterpartyName,
      counterpartyName: app.counterpartyName,
      counterpartyVersionId: app.counterpartyVersionId,
      counterpartyContactName: app.counterpartyContactName,
      counterpartyContactPhone: app.counterpartyContactPhone,
      counterpartyBankName: app.counterpartyBankName,
      counterpartyBankAccountName: app.counterpartyBankAccountName,
      counterpartyBankAccountNo: app.counterpartyBankAccountNo,
      companyEntityId: app.companyEntityId,
      companyEntityNameSnapshot: app.companyEntityNameSnapshot,
      companyEntityCreditCodeSnapshot: app.companyEntityCreditCodeSnapshot,
      amountNature: app.amountNature,
      amountCents: app.amountCents === null ? null : moneyCentsToApi(app.amountCents),
      taxRateBps: app.taxRateBps,
      summary: app.summary,
      paymentTermsSummary: app.paymentTermsSummary,
      advanceAllowed: app.advanceAllowed,
      advanceLimitCents:
        app.advanceLimitCents === null ? null : moneyCentsToApi(app.advanceLimitCents),
      advanceTermsSummary: app.advanceTermsSummary,
      status: app.status,
      applicantUserId: app.applicantUserId,
      applicantName: userNameById.get(app.applicantUserId) ?? "未记录",
      applicantRoleKey: app.applicantRoleKey,
      approvalInstanceId: app.approvalInstanceId,
      submittedAt: app.submittedAt?.toISOString() ?? null,
      approvedAt: app.approvedAt?.toISOString() ?? null,
      sealConfirmedByUserId: app.sealConfirmedByUserId,
      sealConfirmedByName: app.sealConfirmedByUserId
        ? (userNameById.get(app.sealConfirmedByUserId) ?? "未记录")
        : null,
      sealConfirmedAt: app.sealConfirmedAt?.toISOString() ?? null,
      sealComment: app.sealComment,
      signedAt: app.signedAt?.toISOString() ?? null,
      archiveUploadedByUserId: app.archiveUploadedByUserId,
      archiveUploadedByName: app.archiveUploadedByUserId
        ? (userNameById.get(app.archiveUploadedByUserId) ?? "未记录")
        : null,
      archiveUploadedAt: app.archiveUploadedAt?.toISOString() ?? null,
      archiveConfirmedByUserId: app.archiveConfirmedByUserId,
      archiveConfirmedByName: app.archiveConfirmedByUserId
        ? (userNameById.get(app.archiveConfirmedByUserId) ?? "未记录")
        : null,
      archiveConfirmedAt: app.archiveConfirmedAt?.toISOString() ?? null,
      archiveSelfConfirmed: app.archiveSelfConfirmed,
      archiveSelfConfirmReason: app.archiveSelfConfirmReason,
      requiresArchiveSelfConfirmReason:
        app.archiveUploadedByUserId !== null && app.archiveUploadedByUserId === actorUserId,
      canDirectArchiveConfirm: isDirector,
      materializedAffiliateFactId: app.materializedAffiliateFactId,
      materializedAffiliateCompanyContractId: app.materializedAffiliateCompanyContractId,
      draftFiles: app.files
        .filter((f) => f.fileRole === "draft_document")
        .map((f) => ({
          id: f.id,
          fileId: f.fileId,
          displayOrder: f.displayOrder,
          originalName: fileById.get(f.fileId)?.originalName ?? "合同草稿文档",
          mimeType: fileById.get(f.fileId)?.mimeType ?? "",
          sizeBytes: fileById.get(f.fileId)?.sizeBytes ?? 0,
          createdAt: f.createdAt.toISOString(),
          canDownload: canDownloadExternalFiles
        })),
      signedFiles: app.files
        .filter((f) => f.fileRole === "signed_archive")
        .map((f) => ({
          id: f.id,
          fileId: f.fileId,
          displayOrder: f.displayOrder,
          originalName: fileById.get(f.fileId)?.originalName ?? "双方签章扫描件",
          mimeType: fileById.get(f.fileId)?.mimeType ?? "",
          sizeBytes: fileById.get(f.fileId)?.sizeBytes ?? 0,
          createdAt: f.createdAt.toISOString(),
          canDownload: canDownloadExternalFiles
        })),
      approval: approvalInstance
        ? {
            id: approvalInstance.id,
            status: approvalInstance.status,
            currentNodeIndex: approvalInstance.currentNodeIndex,
            isParallel,
            nodes: frozenNodes.map((node, index) => ({
              index,
              name: node.name,
              roleKeys: node.roleKeys,
              approvedRoleKeys: Array.isArray(node.approvedRoleKeys)
                ? node.approvedRoleKeys.filter((r): r is string => typeof r === "string")
                : [],
              completed: isParallel
                ? isApprovalDutyComplete(node as unknown as Record<string, unknown>)
                : index < approvalInstance.currentNodeIndex
            })),
            actionLogs: approvalLogs.map((log) => ({
              id: log.id,
              action: log.action,
              actorUserId: log.actorUserId,
              actorName: userNameById.get(log.actorUserId) ?? "未记录",
              approvedRoleKey: log.approvedRoleKey,
              comment: log.comment,
              createdAt: log.createdAt.toISOString()
            }))
          }
        : null,
      ownerContractRisk: {
        status: effectiveOwnerRisk.status,
        ownerContractAmountCents: effectiveOwnerRisk.ownerContractAmountCents.toString(),
        downstreamContractAmountCents: effectiveOwnerRisk.downstreamContractAmountCents.toString(),
        excessAmountCents: effectiveOwnerRisk.excessAmountCents.toString(),
        requiresExplicitConfirmation: ownerRiskRequiresConfirm,
        message: (() => {
          const base =
            app.applicationType === "upward"
              ? effectiveOwnerRisk.ownerContractAmountCents > 0n
                ? `本项目已生效业主主合同总额 ${formatMoneyCentsAsYuan(effectiveOwnerRisk.ownerContractAmountCents)} 元（对上合同不占用下游超额额度，仅供审批参考）。`
                : "对上合同不占用下游合同超额额度，仅作主体往来依据。"
              : effectiveOwnerRisk.status === "clear"
                ? "项目对下合同累计金额（含表内与表外）未超过业主主合同有效金额。"
                : effectiveOwnerRisk.status === "uncapped_owner_contract"
                  ? "项目已登记生效业主主合同（无固定总价），当前下游合同累计金额供审批参考。"
                  : effectiveOwnerRisk.status === "missing_owner_contract"
                    ? "项目尚未登记生效业主主合同，本次表外合同终审必须显式确认风险。"
                    : `项目对下合同累计金额（含表内与表外）已超过业主主合同有效金额 ${formatMoneyCentsAsYuan(effectiveOwnerRisk.excessAmountCents)} 元，本次合同终审必须显式确认风险。`;
          const uncappedCount = effectiveOwnerRisk.uncappedDownstreamContractCount ?? 0;
          if (app.applicationType === "upward" && app.amountNature === "uncapped") {
            return `${base}本合同为无固定总价敞口合同，请审批人重点核对计价方式及后续实际结算规模。`;
          }
          if (app.applicationType === "outside" && (uncappedCount > 0 || app.amountNature === "uncapped")) {
            const countText = uncappedCount > 0 ? `${uncappedCount} 份` : "";
            return `${base}本合同/本项目含${countText}无固定总价敞口合同，请审批人重点核对单价及后续实际结算规模。`;
          }
          return base;
        })()
      },
      reviewContext: {
        canReview,
        isLastApprovalNode,
        isSelfReview,
        isParallel,
        pendingDuties
      },
      availableActions,
      createdAt: app.createdAt.toISOString(),
      updatedAt: app.updatedAt.toISOString()
    };
  }

  async create(actorUserId: string, input: CreateExternalContractApplicationDto) {
    validateContractTypeForApplicationType(input.applicationType, input.contractTypeKey);
    const canonicalContractTypeKey = canonicalizeExternalContractType(
      input.applicationType,
      input.contractTypeKey
    );
    const contractName = requiredTrimmed(input.contractName, "请填写合同名称");
    const summary = requiredTrimmed(input.summary, "请填写合同主要内容与权利义务摘要");
    const paperContractNumber = optionalTrimmed(input.paperContractNumber) ?? null;
    const amountNature = input.amountNature;
    if (amountNature === "uncapped" && input.amountCents !== undefined) {
      throw new BadRequestException("未约定总额的合同不能同时填写固定金额");
    }
    const amountCents =
      amountNature === "fixed"
        ? normalizePositiveCents(input.amountCents, "固定金额合同的金额必须大于零")
        : null;
    const advanceAllowed = input.advanceAllowed === true;
    assertExternalContractAdvanceRules(
      input.applicationType,
      canonicalContractTypeKey,
      advanceAllowed
    );
    const advanceLimitCents = advanceAllowed
      ? normalizePositiveCents(input.advanceLimitCents, "预付款上限必须大于零")
      : null;
    const advanceTermsSummary = advanceAllowed
      ? requiredTrimmed(input.advanceTermsSummary, "请填写预付款约定摘要")
      : null;
    const draftFileIds = uniqueTrimmedList(input.draftFileIds ?? []);

    const created = await this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", input.projectId, "share");
      const project = await tx.project.findFirst({
        where: { id: input.projectId, isActive: true },
        select: { id: true, contractingMode: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }
      await assertProjectAllowsExternalContractApplication(tx, project.id, project.contractingMode);

      const scopes = await loadActorRoleScopes(tx, actorUserId, project.id);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (!actorRoles.includes("contract_staff") && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同专员或合同部主管可以发起新签表外或对上合同申请");
      }
      const applicantRoleKey = actorRoles.includes("contract_director")
        ? "contract_director"
        : "contract_staff";

      const affiliate = await resolveCurrentProjectAffiliate(tx, project.id);
      const partyB = await resolveApplicationPartyB(tx, {
        projectId: project.id,
        applicationType: input.applicationType,
        affiliateName: affiliate.name,
        affiliateBusinessPartyId: affiliate.businessPartyId,
        counterpartyName: input.counterpartyName,
        counterpartyVersionId: input.counterpartyVersionId,
        companyEntityId: input.companyEntityId
      });

      await assertExternalApplicationFilesBindable(tx, draftFileIds, actorUserId);

      const applicationCode = await allocateExternalContractCode(
        tx,
        input.applicationType === "outside" ? "BW" : "DS"
      );

      const app = await tx.externalContractApplication.create({
        data: {
          applicationCode,
          paperContractNumber,
          applicationType: input.applicationType,
          projectId: project.id,
          contractTypeKey: canonicalContractTypeKey,
          contractName,
          affiliateAssignmentId: affiliate.assignmentId,
          affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
          affiliateNameSnapshot: affiliate.name,
          affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode,
          counterpartyName: partyB.counterpartyName,
          counterpartyVersionId: partyB.counterpartyVersionId,
          counterpartyContactName: optionalTrimmed(input.counterpartyContactName) ?? null,
          counterpartyContactPhone: optionalTrimmed(input.counterpartyContactPhone) ?? null,
          counterpartyBankName: optionalTrimmed(input.counterpartyBankName) ?? null,
          counterpartyBankAccountName: optionalTrimmed(input.counterpartyBankAccountName) ?? null,
          counterpartyBankAccountNo: optionalTrimmed(input.counterpartyBankAccountNo) ?? null,
          companyEntityId: partyB.companyEntityId,
          companyEntityVersionId: partyB.companyEntityVersionId,
          companyEntityNameSnapshot: partyB.companyEntityNameSnapshot,
          companyEntityCreditCodeSnapshot: partyB.companyEntityCreditCodeSnapshot,
          companyEntityRegisteredAddressSnapshot: partyB.companyEntityRegisteredAddressSnapshot,
          amountNature,
          amountCents,
          taxRateBps: input.taxRateBps ?? null,
          summary,
          paymentTermsSummary: optionalTrimmed(input.paymentTermsSummary) ?? null,
          advanceAllowed,
          advanceLimitCents,
          advanceTermsSummary,
          status: "draft",
          applicantUserId: actorUserId,
          applicantRoleKey
        }
      });

      if (draftFileIds.length) {
        await tx.externalContractApplicationFile.createMany({
          data: draftFileIds.map((fileId, displayOrder) => ({
            applicationId: app.id,
            fileRole: "draft_document",
            fileId,
            displayOrder,
            uploadedByUserId: actorUserId
          }))
        });
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.create",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: app.id,
        metadata: {
          projectId: project.id,
          applicationCode: app.applicationCode,
          applicationType: app.applicationType,
          contractTypeKey: app.contractTypeKey,
          contractName: app.contractName,
          counterpartyName: app.counterpartyName,
          amountCents: app.amountCents?.toString() ?? null
        }
      });

      return app;
    });

    if (input.submitImmediately) {
      return this.submit(created.id, actorUserId);
    }

    return {
      id: created.id,
      applicationCode: created.applicationCode,
      status: created.status
    };
  }

  async updateDraft(
    applicationId: string,
    actorUserId: string,
    input: UpdateExternalContractApplicationDto
  ) {
    return this.prisma.$transaction(async (tx) => {
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({
        where: { id: applicationId },
        include: { files: true }
      });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      if (!EDITABLE_STATUSES.has(app.status)) {
        throw new BadRequestException("当前状态不可编辑，只有草稿或退回修改状态可以修改");
      }
      const nextApplicationType = (input.applicationType ??
        app.applicationType) as ExternalContractApplicationType;
      const isSwitchingType = nextApplicationType !== app.applicationType;
      const nextProjectId = input.projectId?.trim() || app.projectId;
      const isSwitchingProject = nextProjectId !== app.projectId;

      const projectIdsToLock = [...new Set([app.projectId, nextProjectId])].sort();
      for (const pid of projectIdsToLock) {
        await lockMasterDataRow(tx, "Project", pid, "share");
      }

      const activeProject = await tx.project.findFirst({
        where: { id: app.projectId, isActive: true },
        select: { id: true, contractingMode: true }
      });
      if (!activeProject) {
        throw new NotFoundException("项目不存在或已停用，请刷新后重试");
      }
      await assertProjectAllowsExternalContractApplication(
        tx,
        activeProject.id,
        activeProject.contractingMode
      );

      let targetProject = activeProject;
      if (isSwitchingProject) {
        const nextProject = await tx.project.findFirst({
          where: { id: nextProjectId, isActive: true },
          select: { id: true, contractingMode: true }
        });
        if (!nextProject) {
          throw new NotFoundException("目标项目不存在或已停用，请刷新后重试");
        }
        await assertProjectAllowsExternalContractApplication(
          tx,
          nextProject.id,
          nextProject.contractingMode
        );
        targetProject = nextProject;
      }

      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      const isDirector = actorRoles.includes("contract_director");
      if (!actorRoles.includes("contract_staff") && !isDirector) {
        throw new ForbiddenException("只有合同专员或合同部主管可以修改该草稿");
      }
      if (app.applicantUserId !== actorUserId && !isDirector) {
        throw new ForbiddenException("只有原经办人或合同部主管可以修改该草稿");
      }

      if (isSwitchingProject) {
        const targetScopes = await loadActorRoleScopes(tx, actorUserId, targetProject.id);
        const targetRoles = resolveEffectiveRoleKeys(
          targetScopes.globalRoleKeys,
          targetScopes.projectRoleKeys
        );
        if (!targetRoles.includes("contract_staff") && !targetRoles.includes("contract_director")) {
          throw new ForbiddenException("当前账号无权在目标项目发起或修改表外/对上合同申请");
        }
      }

      const rawNextContractTypeKey = (input.contractTypeKey ?? app.contractTypeKey) as ExternalContractTypeKey;
      validateContractTypeForApplicationType(nextApplicationType, rawNextContractTypeKey);
      const nextContractTypeKey = canonicalizeExternalContractType(
        nextApplicationType,
        rawNextContractTypeKey
      );
      const nextAmountNature = input.amountNature ?? (app.amountNature as "fixed" | "uncapped");
      if (
        nextAmountNature === "uncapped" &&
        input.amountCents !== undefined &&
        input.amountCents !== null
      ) {
        throw new BadRequestException("未约定总额的合同不能同时填写固定金额");
      }
      const nextAmountCents =
        nextAmountNature === "uncapped"
          ? null
          : input.amountCents !== undefined
            ? normalizePositiveCents(input.amountCents, "固定金额合同的金额必须大于零")
            : app.amountCents;
      if (nextAmountNature === "fixed" && (!nextAmountCents || nextAmountCents <= 0n)) {
        throw new BadRequestException("固定金额合同的金额必须大于零");
      }
      const nextAdvanceAllowed =
        input.advanceAllowed !== undefined
          ? input.advanceAllowed
          : isSwitchingType && nextApplicationType === "upward"
            ? false
            : app.advanceAllowed;
      assertExternalContractAdvanceRules(
        nextApplicationType,
        nextContractTypeKey,
        nextAdvanceAllowed
      );
      const nextAdvanceLimitCents = nextAdvanceAllowed
        ? input.advanceLimitCents !== undefined
          ? normalizePositiveCents(input.advanceLimitCents, "预付款上限必须大于零")
          : app.advanceLimitCents
        : null;
      const nextAdvanceTermsSummary = nextAdvanceAllowed
        ? input.advanceTermsSummary !== undefined
          ? requiredTrimmed(input.advanceTermsSummary, "请填写预付款约定摘要")
          : app.advanceTermsSummary
        : null;

      let affiliateUpdate: Partial<Prisma.ExternalContractApplicationUncheckedUpdateManyInput> = {};
      let partyBUpdate: Partial<Prisma.ExternalContractApplicationUncheckedUpdateManyInput> = {};
      if (
        isSwitchingType ||
        isSwitchingProject ||
        input.counterpartyName !== undefined ||
        input.counterpartyVersionId !== undefined ||
        input.companyEntityId !== undefined
      ) {
        const affiliate = await resolveCurrentProjectAffiliate(tx, targetProject.id);
        if (isSwitchingProject) {
          affiliateUpdate = {
            affiliateAssignmentId: affiliate.assignmentId,
            affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
            affiliateNameSnapshot: affiliate.name,
            affiliateCreditCodeSnapshot: affiliate.unifiedSocialCreditCode
          };
        }
        const resolved = await resolveApplicationPartyB(tx, {
          projectId: targetProject.id,
          applicationType: nextApplicationType,
          affiliateName: affiliate.name,
          affiliateBusinessPartyId: affiliate.businessPartyId,
          counterpartyName:
            isSwitchingType && nextApplicationType === "outside"
              ? input.counterpartyName
              : (input.counterpartyName ?? app.counterpartyName),
          counterpartyVersionId:
            isSwitchingType && nextApplicationType === "outside"
              ? input.counterpartyVersionId
              : input.counterpartyVersionId !== undefined
                ? input.counterpartyVersionId
                : (app.counterpartyVersionId ?? undefined),
          companyEntityId:
            isSwitchingType && nextApplicationType === "upward"
              ? input.companyEntityId
              : (input.companyEntityId ?? (app.companyEntityId ?? undefined))
        });
        partyBUpdate = {
          counterpartyName: resolved.counterpartyName,
          counterpartyVersionId: resolved.counterpartyVersionId,
          companyEntityId: resolved.companyEntityId,
          companyEntityVersionId: resolved.companyEntityVersionId,
          companyEntityNameSnapshot: resolved.companyEntityNameSnapshot,
          companyEntityCreditCodeSnapshot: resolved.companyEntityCreditCodeSnapshot,
          companyEntityRegisteredAddressSnapshot: resolved.companyEntityRegisteredAddressSnapshot,
          ...(isSwitchingType && nextApplicationType === "upward"
            ? {
                counterpartyContactName: null,
                counterpartyContactPhone: null,
                counterpartyBankName: null,
                counterpartyBankAccountName: null,
                counterpartyBankAccountNo: null
              }
            : {})
        };
      }

      const nextApplicationCode = isSwitchingType
        ? await allocateExternalContractCode(
            tx,
            nextApplicationType === "outside" ? "BW" : "DS"
          )
        : app.applicationCode;

      let nextDraftFileIds: string[] | undefined;
      if (input.draftFileIds !== undefined) {
        nextDraftFileIds = uniqueTrimmedList(input.draftFileIds);
        const existingSignedIds = new Set(
          app.files.filter((f) => f.fileRole === "signed_archive").map((f) => f.fileId)
        );
        if (nextDraftFileIds.some((id) => existingSignedIds.has(id))) {
          throw new BadRequestException("合同草稿附件不能复用双方签章扫描件");
        }
        const existingDraftIds = new Set(
          app.files.filter((f) => f.fileRole === "draft_document").map((f) => f.fileId)
        );
        const newlyAddedIds = nextDraftFileIds.filter((id) => !existingDraftIds.has(id));
        const keptDraftIds = nextDraftFileIds.filter((id) => existingDraftIds.has(id));
        if (newlyAddedIds.length) {
          await assertExternalApplicationFilesBindable(tx, newlyAddedIds, actorUserId);
        }
        if (keptDraftIds.length) {
          await assertExternalApplicationFilesBindable(tx, keptDraftIds, actorUserId, {
            allowExistingApplicationId: app.id,
            allowExistingFileRole: "draft_document",
            skipUploaderCheck: true
          });
        }
      }

      const clearExternalContactFields = isSwitchingType && nextApplicationType === "upward";
      const updateData: Prisma.ExternalContractApplicationUncheckedUpdateManyInput = {
        ...(isSwitchingType
          ? {
              applicationType: nextApplicationType,
              applicationCode: nextApplicationCode,
              sealConfirmedByUserId: null,
              sealConfirmedAt: null,
              sealComment: null
            }
          : {}),
        ...(isSwitchingProject ? { projectId: targetProject.id } : {}),
        contractTypeKey: nextContractTypeKey,
        ...(input.contractName !== undefined
          ? { contractName: requiredTrimmed(input.contractName, "请填写合同名称") }
          : {}),
        ...(input.paperContractNumber !== undefined
          ? { paperContractNumber: optionalTrimmed(input.paperContractNumber) ?? null }
          : {}),
        ...(!clearExternalContactFields && input.counterpartyContactName !== undefined
          ? { counterpartyContactName: optionalTrimmed(input.counterpartyContactName) ?? null }
          : {}),
        ...(!clearExternalContactFields && input.counterpartyContactPhone !== undefined
          ? { counterpartyContactPhone: optionalTrimmed(input.counterpartyContactPhone) ?? null }
          : {}),
        ...(!clearExternalContactFields && input.counterpartyBankName !== undefined
          ? { counterpartyBankName: optionalTrimmed(input.counterpartyBankName) ?? null }
          : {}),
        ...(!clearExternalContactFields && input.counterpartyBankAccountName !== undefined
          ? { counterpartyBankAccountName: optionalTrimmed(input.counterpartyBankAccountName) ?? null }
          : {}),
        ...(!clearExternalContactFields && input.counterpartyBankAccountNo !== undefined
          ? { counterpartyBankAccountNo: optionalTrimmed(input.counterpartyBankAccountNo) ?? null }
          : {}),
        amountNature: nextAmountNature,
        amountCents: nextAmountCents,
        ...(input.taxRateBps !== undefined ? { taxRateBps: input.taxRateBps } : {}),
        ...(input.summary !== undefined
          ? { summary: requiredTrimmed(input.summary, "请填写合同主要内容与权利义务摘要") }
          : {}),
        ...(input.paymentTermsSummary !== undefined
          ? { paymentTermsSummary: optionalTrimmed(input.paymentTermsSummary) ?? null }
          : {}),
        advanceAllowed: nextAdvanceAllowed,
        advanceLimitCents: nextAdvanceLimitCents,
        advanceTermsSummary: nextAdvanceTermsSummary,
        ...affiliateUpdate,
        ...partyBUpdate
      };

      const casUpdated = await tx.externalContractApplication.updateMany({
        where: {
          id: app.id,
          status: app.status,
          updatedAt: app.updatedAt
        },
        data: updateData
      });
      if (casUpdated.count !== 1) {
        throw new ConflictException("合同申请状态或内容已被其他操作修改，请刷新后重试");
      }

      if (nextDraftFileIds !== undefined) {
        await tx.externalContractApplicationFile.deleteMany({
          where: { applicationId: app.id, fileRole: "draft_document" }
        });
        if (nextDraftFileIds.length) {
          await tx.externalContractApplicationFile.createMany({
            data: nextDraftFileIds.map((fileId, displayOrder) => ({
              applicationId: app.id,
              fileRole: "draft_document",
              fileId,
              displayOrder,
              uploadedByUserId: actorUserId
            }))
          });
        }
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.update_draft",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: app.id,
        metadata: {
          projectId: targetProject.id,
          ...(isSwitchingProject ? { previousProjectId: app.projectId } : {}),
          applicationCode: nextApplicationCode,
          ...(isSwitchingType
            ? {
                previousCode: app.applicationCode,
                newCode: nextApplicationCode,
                previousApplicationType: app.applicationType,
                applicationType: nextApplicationType
              }
            : {})
        }
      });

      return {
        id: app.id,
        applicationCode: nextApplicationCode,
        status: app.status
      };
    });
  }

  async submit(applicationId: string, actorUserId: string) {
    let queuedNotice = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({
        where: { id: applicationId },
        include: { files: { where: { fileRole: "draft_document" } } }
      });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(tx, app.projectId);
      if (!EDITABLE_STATUSES.has(app.status)) {
        throw new BadRequestException("当前状态不可提交审批");
      }
      if (!app.files.length) {
        throw new BadRequestException("送审前请至少上传 1 份待审合同草稿文档（PDF、Word 或图片）");
      }
      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      const isDirector = actorRoles.includes("contract_director");
      if (app.applicantUserId !== actorUserId && !isDirector) {
        throw new ForbiddenException("只有经办人或合同部主管可以提交该申请");
      }
      assertExternalContractAdvanceRules(
        app.applicationType as ExternalContractApplicationType,
        app.contractTypeKey as ExternalContractTypeKey,
        app.advanceAllowed
      );
      await assertExternalApplicationFilesBindable(
        tx,
        app.files.map((f) => f.fileId),
        actorUserId,
        {
          allowExistingApplicationId: app.id,
          allowExistingFileRole: "draft_document",
          skipUploaderCheck: true
        }
      );

      const routeType = mapToRouteContractType(app.contractTypeKey);
      const frozenNodes = await this.routeService.freezeNewContractRoute(
        tx,
        { id: app.id, projectId: app.projectId, contractTypeKey: routeType },
        actorUserId,
        "serial"
      );
      assertFrozenExternalContractNodesConfigured(frozenNodes);

      const isResubmit = app.status === "returned_for_revision" || app.approvalInstanceId !== null;
      const approval = await tx.approvalInstance.create({
        data: {
          businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
          businessId: app.id,
          flowType:
            app.applicationType === "outside"
              ? "external_contract_outside"
              : "external_contract_upward",
          applicantUserId: actorUserId,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
        }
      });

      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: approval.id,
          actorUserId,
          action: isResubmit ? "resubmit" : "submit",
          comment: isResubmit ? "修改后重新提交审批" : "发起表外/对上合同盖章前审批"
        }
      });

      const now = new Date();
      const submitCas = await tx.externalContractApplication.updateMany({
        where: {
          id: app.id,
          status: app.status,
          updatedAt: app.updatedAt
        },
        data: {
          status: "in_approval",
          approvalInstanceId: approval.id,
          submittedAt: now
        }
      });
      if (submitCas.count !== 1) {
        throw new ConflictException("合同申请状态已被其他操作修改，请刷新后重试");
      }
      const updated = {
        ...app,
        status: "in_approval",
        approvalInstanceId: approval.id,
        submittedAt: now,
        updatedAt: now
      };

      await this.audit.record(tx, {
        actorUserId,
        action: isResubmit
          ? "external_contract_application.resubmit"
          : "external_contract_application.submit",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          applicationCode: updated.applicationCode,
          applicationType: updated.applicationType,
          approvalInstanceId: approval.id,
          draftFileCount: app.files.length
        }
      });

      if (this.transitionNotices) {
        queuedNotice = await this.transitionNotices.queue(tx, approval.id, actorUserId);
      }

      return {
        id: updated.id,
        applicationCode: updated.applicationCode,
        status: updated.status,
        approvalInstanceId: approval.id
      };
    });

    if (queuedNotice && this.transitionNotices) {
      await this.transitionNotices.afterCommit();
    }
    return result;
  }

  async reviewApproval(
    applicationId: string,
    actorUserId: string,
    input: ReviewExternalContractApplicationDto
  ) {
    let queuedNotice = false;
    let queuedPostApprovalNotice = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({
        where: { id: applicationId }
      });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(tx, app.projectId);
      if (app.status !== "in_approval" || !app.approvalInstanceId) {
        throw new BadRequestException("当前申请不在审批中");
      }

      const approval = await tx.approvalInstance.findUnique({
        where: { id: app.approvalInstanceId }
      });
      if (!approval || approval.status !== "in_progress") {
        throw new BadRequestException("当前审批轮次已结束，请刷新核对");
      }

      const nodes = Array.isArray(approval.frozenNodes)
        ? (approval.frozenNodes as unknown as FrozenApprovalNode[])
        : [];
      const isParallel = isParallelApprovalRound(nodes);

      const actorScopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(
        actorScopes.globalRoleKeys,
        actorScopes.projectRoleKeys
      );

      let targetNodeIndex: number;
      let targetNode: FrozenApprovalNode;
      let identity: ApprovalReviewIdentity;

      if (isParallel) {
        const activeIndexes = activeApprovalNodeIndexes(nodes, 0);
        if (activeIndexes.length === 0) {
          throw new ConflictException("当前审批轮次所有岗位均已完成审批，请刷新核对");
        }
        if (input.expectedNodeIndex !== undefined) {
          if (input.expectedNodeIndex < 0 || input.expectedNodeIndex >= nodes.length) {
            throw new ConflictException("指定的审批节点不存在，请刷新后重试");
          }
          if (!activeIndexes.includes(input.expectedNodeIndex)) {
            throw new ConflictException("该审批岗位已完成办理，请刷新核对");
          }
          const selectedNode = nodes[input.expectedNodeIndex];
          const selectedIdentity = resolveApprovalReviewIdentity({
            node: selectedNode,
            actorUserId,
            actorRoleKeys: actorRoles,
            actorRoleScopes: actorScopes
          });
          if (!selectedIdentity) {
            throw new ForbiddenException("当前账号无权审批此节点");
          }
          targetNodeIndex = input.expectedNodeIndex;
          targetNode = selectedNode;
          identity = selectedIdentity;
        } else {
          const matchedDuties: Array<{
            nodeIndex: number;
            node: FrozenApprovalNode;
            identity: ApprovalReviewIdentity;
          }> = [];
          for (const idx of activeIndexes) {
            const candidateNode = nodes[idx];
            if (!candidateNode) continue;
            const candidateIdentity = resolveApprovalReviewIdentity({
              node: candidateNode,
              actorUserId,
              actorRoleKeys: actorRoles,
              actorRoleScopes: actorScopes
            });
            if (!candidateIdentity) continue;
            matchedDuties.push({ nodeIndex: idx, node: candidateNode, identity: candidateIdentity });
          }
          if (matchedDuties.length === 0) {
            throw new ForbiddenException("当前账号无权审批此节点");
          }
          const eligibleDuties =
            approval.applicantUserId === actorUserId
              ? matchedDuties.filter((duty) =>
                  canSelfReviewExternalContractDuty(
                    approval.applicantUserId,
                    actorUserId,
                    actorRoles,
                    duty.identity
                  )
                )
              : matchedDuties;
          if (eligibleDuties.length > 1) {
            throw new BadRequestException("您同时兼任多个待审岗位，请先选择要办理的审批岗位");
          }
          const chosen = eligibleDuties[0] ?? matchedDuties[0];
          targetNodeIndex = chosen.nodeIndex;
          targetNode = chosen.node;
          identity = chosen.identity;
        }
      } else {
        if (
          input.expectedNodeIndex !== undefined &&
          input.expectedNodeIndex !== approval.currentNodeIndex
        ) {
          throw new ConflictException("当前审批节点已变化，请刷新核对");
        }
        const currentNode = nodes[approval.currentNodeIndex];
        if (!currentNode) {
          throw new ConflictException("当前审批节点配置异常，请联系管理员核对");
        }
        const currentIdentity = resolveApprovalReviewIdentity({
          node: currentNode,
          actorUserId,
          actorRoleKeys: actorRoles,
          actorRoleScopes: actorScopes
        });
        if (!currentIdentity) {
          throw new ForbiddenException("当前账号无权审批此节点");
        }
        targetNodeIndex = approval.currentNodeIndex;
        targetNode = currentNode;
        identity = currentIdentity;
      }

      const selfReview = await confirmApprovalSelfReview({
        applicantUserId: approval.applicantUserId,
        actorUserId,
        actorRoleKeys: actorRoles,
        approvedRoleKey: identity.approvedRoleKey,
        representedUserId: identity.representedUserId,
        viaAssignment: identity.viaAssignment,
        allowContractDirectorSelfReview: true,
        selfReviewReason: input.selfReviewReason,
        confirmationPassword: input.confirmationPassword,
        confirmPassword: this.auth
          ? (pwd) => this.auth!.confirmPassword(actorUserId, pwd, tx)
          : undefined
      });

      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: input.decision === "approve"
      });

      const comment = optionalTrimmed(input.comment);
      if (input.decision !== "approve" && !comment) {
        throw new BadRequestException("退回或驳回时请填写审批意见");
      }

      const isLastSerialNode = !isParallel && targetNodeIndex + 1 >= nodes.length;
      const requiresOwnerRiskCheck = isParallel
        ? isExecutiveApprovalNode(targetNode)
        : isLastSerialNode;
      let ownerRiskMeta: Record<string, unknown> | undefined;
      if (input.decision === "approve" && requiresOwnerRiskCheck && app.applicationType === "outside") {
        const risk = await loadContractOwnerRisk(tx, app.projectId, {
          excludeExternalApplicationId: app.id,
          additionalDownstreamAmountCents:
            app.amountNature === "fixed" ? (app.amountCents ?? 0n) : 0n
        });
        if (
          (risk.status === "missing_owner_contract" || risk.status === "exceeds_owner_contract") &&
          !input.ownerContractRiskConfirmed
        ) {
          throw new BadRequestException(
            risk.status === "missing_owner_contract"
              ? "项目尚未登记生效业主主合同，终审通过前必须显式确认风险"
              : "项目下游合同累计总额已超过有效业主主合同金额，终审通过前必须显式确认风险"
          );
        }
        ownerRiskMeta = {
          ownerContractRisk: {
            status: risk.status,
            ownerContractAmountCents: risk.ownerContractAmountCents.toString(),
            downstreamContractAmountCents: risk.downstreamContractAmountCents.toString(),
            excessAmountCents: risk.excessAmountCents.toString()
          }
        };
      }

      const isReturnPrevious =
        input.decision === "return_to_previous" || input.decision === "reject_previous";
      if (isReturnPrevious) {
        if (isParallel) {
          throw new BadRequestException("并联审批不支持退回上一节点，请选择退回申请人");
        }
        if (targetNodeIndex <= 0) {
          throw new BadRequestException("第1棒节点不能退回上一节点，请选择退回申请人");
        }
      }
      const updatedNodes = nodes.map((node, idx) => {
        if (isReturnPrevious && (idx === targetNodeIndex - 1 || idx === targetNodeIndex)) {
          return {
            ...node,
            approvedRoleKeys: []
          };
        }
        if (input.decision !== "approve" || idx !== targetNodeIndex) return node;
        const existingApproved = Array.isArray(node.approvedRoleKeys)
          ? node.approvedRoleKeys.filter((r): r is string => typeof r === "string")
          : [];
        return {
          ...node,
          approvedRoleKeys: [...new Set([...existingApproved, identity.approvedRoleKey])]
        };
      });

      let nextAppStatus = app.status;
      let nextApprovalStatus = "in_progress";
      let nextNodeIndex = approval.currentNodeIndex;
      let approvedAt: Date | null = app.approvedAt;

      if (input.decision === "approve") {
        if (isParallel) {
          const remaining = activeApprovalNodeIndexes(updatedNodes, 0);
          if (remaining.length === 0) {
            nextApprovalStatus = "approved";
            nextNodeIndex = updatedNodes.length;
            approvedAt = new Date();
            // Upward requires comprehensive_director offline seal; outside skips our-company seal!
            nextAppStatus =
              app.applicationType === "upward"
                ? "approved_pending_seal"
                : "seal_approved_pending_archive";
          } else {
            nextApprovalStatus = "in_progress";
            nextNodeIndex = remaining[0];
            nextAppStatus = "in_approval";
          }
        } else if (isLastSerialNode) {
          nextApprovalStatus = "approved";
          nextNodeIndex = nodes.length;
          approvedAt = new Date();
          // Upward requires comprehensive_director offline seal; outside skips our-company seal!
          nextAppStatus =
            app.applicationType === "upward"
              ? "approved_pending_seal"
              : "seal_approved_pending_archive";
        } else {
          nextNodeIndex = approval.currentNodeIndex + 1;
        }
      } else if (isReturnPrevious) {
        nextApprovalStatus = "in_progress";
        nextNodeIndex = targetNodeIndex - 1;
        nextAppStatus = "in_approval";
      } else if (input.decision === "return_to_applicant") {
        nextApprovalStatus = "returned";
        nextAppStatus = "returned_for_revision";
      } else {
        nextApprovalStatus = "rejected";
        nextAppStatus = "rejected";
      }

      const recordedAction = isReturnPrevious ? "return_to_previous" : input.decision;
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: approval.id,
          actorUserId,
          approvedRoleKey: identity.approvedRoleKey,
          representedUserId: identity.representedUserId,
          action: recordedAction,
          comment: comment ?? null,
          signatureFileIdSnapshot: input.decision === "approve" ? signature.fileId : null,
          signatureSha256Snapshot: input.decision === "approve" ? signature.sha256 : null,
          signatureVersionIdSnapshot: input.decision === "approve" ? signature.versionId : null,
          metadata: {
            nodeIndex: targetNodeIndex,
            ...(isReturnPrevious ? { targetNodeIndex: nextNodeIndex } : {}),
            ...(signature.actorName ? { approverName: signature.actorName } : {}),
            ...selfReview.metadata,
            ...(ownerRiskMeta ?? {})
          } as Prisma.InputJsonValue
        }
      });

      await tx.approvalInstance.update({
        where: { id: approval.id },
        data: {
          status: nextApprovalStatus,
          currentNodeIndex: nextNodeIndex,
          frozenNodes: updatedNodes as unknown as Prisma.InputJsonValue
        }
      });

      const updated = await tx.externalContractApplication.update({
        where: { id: app.id },
        data: {
          status: nextAppStatus,
          ...(approvedAt ? { approvedAt } : {})
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: `external_contract_application.approval.${input.decision}`,
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          applicationCode: updated.applicationCode,
          applicationType: updated.applicationType,
          approvalInstanceId: approval.id,
          nodeIndex: targetNodeIndex,
          roleKey: identity.approvedRoleKey,
          nextStatus: nextAppStatus
        }
      });

      if (!isParallel && nextApprovalStatus === "in_progress" && this.transitionNotices) {
        queuedNotice = await this.transitionNotices.queue(tx, approval.id, actorUserId);
      } else if (
        (input.decision === "return_to_applicant" || input.decision === "reject") &&
        this.transitionNotices
      ) {
        queuedNotice = await this.transitionNotices.queue(tx, approval.id, actorUserId, true);
      }
      if (nextApprovalStatus === "approved" && this.independentNotifications) {
        if (nextAppStatus === "approved_pending_seal") {
          const sealRecipients = await loadActiveRoleHolderUserIds(tx, ["comprehensive_director"], {
            scope: "global"
          });
          if (sealRecipients.length) {
            queuedPostApprovalNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "external_contract_post_approval",
              businessId: updated.id,
              recipientUserIds: sealRecipients,
              actorUserId,
              eventKey: `approved_seal:${approval.id}`,
              stage: "seal"
            });
          }
        } else if (nextAppStatus === "seal_approved_pending_archive") {
          let uploadRecipients = await loadActiveRoleHolderUserIds(tx, ["contract_staff"], {
            projectId: updated.projectId,
            scope: "global_or_project"
          });
          if (!uploadRecipients.length) {
            uploadRecipients = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
              projectId: updated.projectId,
              scope: "global_or_project"
            });
          }
          if (uploadRecipients.length) {
            queuedPostApprovalNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "external_contract_post_approval",
              businessId: updated.id,
              recipientUserIds: uploadRecipients,
              actorUserId,
              eventKey: `approved_upload:${approval.id}`,
              stage: "upload"
            });
          }
        }
      }

      return {
        id: updated.id,
        applicationCode: updated.applicationCode,
        status: updated.status
      };
    });

    if (queuedNotice && this.transitionNotices) {
      await this.transitionNotices.afterCommit();
    }
    if (queuedPostApprovalNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return result;
  }

  async withdraw(applicationId: string, actorUserId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({ where: { id: applicationId } });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      if (app.status !== "in_approval" || !app.approvalInstanceId) {
        throw new BadRequestException("只有审批中的申请可以撤回");
      }
      const approvalInstance = await tx.approvalInstance.findUnique({
        where: { id: app.approvalInstanceId }
      });
      if (!approvalInstance || approvalInstance.status !== "in_progress") {
        throw new ConflictException("当前审批轮次已结束，无法撤回");
      }
      if (
        app.applicantUserId !== actorUserId &&
        approvalInstance.applicantUserId !== actorUserId
      ) {
        throw new ForbiddenException("只有原申请人或本次提交审批人可以撤回审批中的申请");
      }
      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approvalInstance);
      await tx.approvalInstance.update({
        where: { id: app.approvalInstanceId },
        data: { status: "withdrawn" }
      });
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: app.approvalInstanceId,
          actorUserId,
          action: "withdraw",
          comment: optionalTrimmed(reason) ?? "申请人主动撤回修改"
        }
      });
      const updated = await tx.externalContractApplication.update({
        where: { id: app.id },
        data: { status: "draft" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.withdraw",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: { projectId: updated.projectId, applicationCode: updated.applicationCode }
      });
      return { id: updated.id, applicationCode: updated.applicationCode, status: updated.status };
    });
  }

  async abandon(applicationId: string, actorUserId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({ where: { id: applicationId } });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      if (!EDITABLE_STATUSES.has(app.status)) {
        throw new BadRequestException("只有草稿或退回修改状态可以放弃");
      }
      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (app.applicantUserId !== actorUserId && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有原申请人或合同部主管可以放弃该申请");
      }
      const updated = await tx.externalContractApplication.update({
        where: { id: app.id },
        data: { status: "abandoned" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.abandon",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          applicationCode: updated.applicationCode,
          reason: optionalTrimmed(reason) ?? "申请人放弃"
        }
      });
      return { id: updated.id, applicationCode: updated.applicationCode, status: updated.status };
    });
  }

  async confirmSeal(
    applicationId: string,
    actorUserId: string,
    input: ConfirmExternalContractSealDto
  ) {
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { externalContractApplication?: { findUnique?: unknown } })?.externalContractApplication?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const app = await this.prisma.externalContractApplication.findUnique({ where: { id: applicationId } });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      if (app.applicationType !== "upward") {
        throw new BadRequestException("表外合同由施工企业对外盖章，无需我方综合部用章确认");
      }
      if (app.status !== "approved_pending_seal") {
        throw new BadRequestException("当前对上合同状态不可进行用章确认");
      }
      const scopes = await loadActorRoleScopes(this.prisma, actorUserId, app.projectId);
      if (!canPerform("contract.seal", scopes.globalRoleKeys)) {
        throw new ForbiddenException("只有综合部主管可以确认对上合同我方用章完成");
      }
    }
    if (!this.auth) {
      throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), null);

    let queuedUploadNotice = false;
    const sealed = await this.prisma.$transaction(async (tx) => {
      if (preparedPassword) {
        await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
      }
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({ where: { id: applicationId } });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(tx, app.projectId);
      if (app.applicationType !== "upward") {
        throw new BadRequestException("表外合同由施工企业对外盖章，无需我方综合部用章确认");
      }
      if (app.status !== "approved_pending_seal") {
        throw new BadRequestException("当前对上合同状态不可进行用章确认");
      }

      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      if (!canPerform("contract.seal", scopes.globalRoleKeys)) {
        throw new ForbiddenException("只有综合部主管可以确认对上合同我方用章完成");
      }

      const now = new Date();
      const updated = await tx.externalContractApplication.update({
        where: { id: app.id },
        data: {
          status: "seal_approved_pending_archive",
          sealConfirmedByUserId: actorUserId,
          sealConfirmedAt: now,
          sealComment: optionalTrimmed(input.sealComment) ?? "综合部已确认线下用章完成"
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.seal.confirm",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          applicationCode: updated.applicationCode,
          sealConfirmedAt: now.toISOString(),
          sealComment: updated.sealComment
        }
      });

      if (this.independentNotifications) {
        let uploadRecipients = await loadActiveRoleHolderUserIds(tx, ["contract_staff"], {
          projectId: updated.projectId,
          scope: "global_or_project"
        });
        if (!uploadRecipients.length) {
          uploadRecipients = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
            projectId: updated.projectId,
            scope: "global_or_project"
          });
        }
        if (uploadRecipients.length) {
          queuedUploadNotice = await this.independentNotifications.queueDuty(tx, {
            domain: "seal_archive",
            reviewKind: "external_contract_post_approval",
            businessId: updated.id,
            recipientUserIds: uploadRecipients,
            actorUserId,
            eventKey: `sealed_upload:${now.toISOString()}`,
            stage: "upload"
          });
        }
      }

      return {
        id: updated.id,
        applicationCode: updated.applicationCode,
        status: updated.status
      };
    });
    if (queuedUploadNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return sealed;
  }

  async uploadSignedArchive(
    applicationId: string,
    actorUserId: string,
    input: UploadExternalContractSignedArchiveDto
  ) {
    const signedFileIds = uniqueTrimmedList(input.signedFileIds);
    if (!signedFileIds.length) {
      throw new BadRequestException("请至少上传 1 份双方签章原件扫描件");
    }
    const signedAt = parseStrictDate(input.signedAt, "实际签订日期格式不正确");
    const confirmImmediately = input.confirmImmediately === true;
    const immediatePassword = confirmImmediately
      ? requiredTrimmed(input.confirmationPassword, "立即归档生效必须输入当前登录密码")
      : undefined;
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { externalContractApplication?: { findUnique?: unknown } })?.externalContractApplication?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const preApp = await this.prisma.externalContractApplication.findUnique({
        where: { id: applicationId },
        include: { files: true }
      });
      if (!preApp) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(this.prisma, preApp.projectId);
      if (
        preApp.status !== "seal_approved_pending_archive" &&
        preApp.status !== "approved_pending_archive" &&
        preApp.status !== "pending_archive_confirm"
      ) {
        throw new BadRequestException("当前状态不可上传双方签章归档原件");
      }
      const scopes = await loadActorRoleScopes(this.prisma, actorUserId, preApp.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (!actorRoles.includes("contract_staff") && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同专员或合同部主管可以上传双方签章归档原件");
      }
      if (confirmImmediately && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同部主管可以上传并立即确认归档生效");
      }
      const draftIds = new Set(
        preApp.files.filter((f) => f.fileRole === "draft_document").map((f) => f.fileId)
      );
      if (signedFileIds.some((id) => draftIds.has(id))) {
        throw new BadRequestException("双方签章扫描件须独立上传，不能直接复用送审前草稿文档");
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    let preparedPassword: { passwordHash: string } | null = null;
    if (confirmImmediately) {
      if (!this.auth) {
        throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
      }
      preparedPassword =
        typeof authLike.preparePasswordConfirmation === "function" &&
        typeof authLike.assertConfirmedPasswordInTransaction === "function"
          ? await authLike.preparePasswordConfirmation(actorUserId, immediatePassword!)
          : (await this.auth.confirmPassword(actorUserId, immediatePassword!), null);
    }

    let queuedArchiveConfirmNotice = false;
    const uploaded = await this.prisma.$transaction(async (tx) => {
      if (preparedPassword) {
        await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
      }
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({
        where: { id: applicationId },
        include: { files: true }
      });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(tx, app.projectId);
      if (
        app.status !== "seal_approved_pending_archive" &&
        app.status !== "approved_pending_archive" &&
        app.status !== "pending_archive_confirm"
      ) {
        throw new BadRequestException("当前状态不可上传双方签章归档原件");
      }

      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (!actorRoles.includes("contract_staff") && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同专员或合同部主管可以上传双方签章归档原件");
      }
      if (confirmImmediately && !actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同部主管可以上传并立即确认归档生效");
      }

      const existingSignedIds = new Set(
        app.files.filter((f) => f.fileRole === "signed_archive").map((f) => f.fileId)
      );
      const draftIds = new Set(
        app.files.filter((f) => f.fileRole === "draft_document").map((f) => f.fileId)
      );
      if (signedFileIds.some((id) => draftIds.has(id))) {
        throw new BadRequestException("双方签章扫描件须独立上传，不能直接复用送审前草稿文档");
      }
      const newIds = signedFileIds.filter((id) => !existingSignedIds.has(id));
      const retainedSignedIds = signedFileIds.filter((id) => existingSignedIds.has(id));
      if (newIds.length) {
        await assertExternalApplicationFilesBindable(tx, newIds, actorUserId, {
          alreadyBoundErrorMessage:
            "所选双方签章扫描件已被其他合同申请或业务单据绑定，请重新上传专用签章件"
        });
      }
      if (retainedSignedIds.length) {
        await assertExternalApplicationFilesBindable(
          tx,
          retainedSignedIds,
          actorUserId,
          {
            allowExistingApplicationId: app.id,
            allowExistingFileRole: "signed_archive",
            skipUploaderCheck: true,
            alreadyBoundErrorMessage:
              "所选双方签章扫描件已被其他合同申请或业务单据绑定，请重新上传专用签章件"
          }
        );
      }

      const now = new Date();
      const paperNumber =
        input.paperContractNumber !== undefined
          ? optionalTrimmed(input.paperContractNumber) ?? null
          : app.paperContractNumber;

      const uploadCas = await tx.externalContractApplication.updateMany({
        where: {
          id: app.id,
          status: app.status,
          updatedAt: app.updatedAt
        },
        data: {
          status: "pending_archive_confirm",
          signedAt,
          paperContractNumber: paperNumber,
          archiveUploadedByUserId: actorUserId,
          archiveUploadedAt: now
        }
      });
      if (uploadCas.count !== 1) {
        throw new ConflictException("合同申请归档状态已被其他操作修改，请刷新后重试");
      }

      await tx.externalContractApplicationFile.deleteMany({
        where: { applicationId: app.id, fileRole: "signed_archive" }
      });
      await tx.externalContractApplicationFile.createMany({
        data: signedFileIds.map((fileId, displayOrder) => ({
          applicationId: app.id,
          fileRole: "signed_archive",
          fileId,
          displayOrder,
          uploadedByUserId: actorUserId
        }))
      });

      const updated = {
        ...app,
        status: "pending_archive_confirm",
        signedAt,
        paperContractNumber: paperNumber,
        archiveUploadedByUserId: actorUserId,
        archiveUploadedAt: now,
        updatedAt: now
      };

      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.archive.upload",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          applicationCode: updated.applicationCode,
          signedFileIds,
          signedAt: signedAt.toISOString(),
          paperContractNumber: paperNumber
        }
      });

      if (!confirmImmediately && this.independentNotifications) {
        const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
          projectId: updated.projectId,
          scope: "global_or_project"
        });
        if (directorIds.length) {
          queuedArchiveConfirmNotice = await this.independentNotifications.queueDuty(tx, {
            domain: "seal_archive",
            reviewKind: "external_contract_post_approval",
            businessId: updated.id,
            recipientUserIds: directorIds,
            actorUserId,
            eventKey: `uploaded_confirm:${now.toISOString()}`,
            stage: "archive_confirm"
          });
        }
      }

      return updated;
    });

    if (confirmImmediately) {
      return this.confirmArchiveInternal(uploaded.id, actorUserId, {
        confirmationPassword: immediatePassword!,
        selfConfirmReason: input.selfConfirmReason,
        paperContractNumber: input.paperContractNumber
      }, preparedPassword);
    }

    if (queuedArchiveConfirmNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return {
      id: uploaded.id,
      applicationCode: uploaded.applicationCode,
      status: uploaded.status
    };
  }

  async confirmArchive(
    applicationId: string,
    actorUserId: string,
    input: ConfirmExternalContractArchiveDto
  ) {
    return this.confirmArchiveInternal(applicationId, actorUserId, input, undefined);
  }

  private async confirmArchiveInternal(
    applicationId: string,
    actorUserId: string,
    input: ConfirmExternalContractArchiveDto,
    alreadyPrepared?: { passwordHash: string } | null
  ) {
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    let preparedPassword = alreadyPrepared;
    if (alreadyPrepared === undefined) {
      const hasPreCheckPrisma =
        typeof (this.prisma as unknown as { externalContractApplication?: { findUnique?: unknown } })?.externalContractApplication?.findUnique === "function";
      if (hasPreCheckPrisma) {
        const preApp = await this.prisma.externalContractApplication.findUnique({
          where: { id: applicationId },
          include: {
            files: {
              where: { fileRole: "signed_archive" },
              orderBy: { displayOrder: "asc" }
            }
          }
        });
        if (!preApp) throw new NotFoundException("新签表外或对上合同申请不存在");
        if (preApp.status !== "pending_archive_confirm") {
          throw new BadRequestException("当前申请尚未上传双方签章原件或已完成归档");
        }
        if (!preApp.files.length || !preApp.signedAt) {
          throw new BadRequestException("缺少双方签章原件或签订日期，不能确认归档生效");
        }
        const scopes = await loadActorRoleScopes(this.prisma, actorUserId, preApp.projectId);
        const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
        if (!actorRoles.includes("contract_director")) {
          throw new ForbiddenException("只有合同部主管可以确认归档生效");
        }
      }
      if (!this.auth) {
        throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
      }
      preparedPassword =
        typeof authLike.preparePasswordConfirmation === "function" &&
        typeof authLike.assertConfirmedPasswordInTransaction === "function"
          ? await authLike.preparePasswordConfirmation(actorUserId, confirmationPassword)
          : (await this.auth.confirmPassword(actorUserId, confirmationPassword), null);
    }

    return this.prisma.$transaction(async (tx) => {
      if (preparedPassword) {
        await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
      }
      await lockExternalContractApplication(tx, applicationId);
      const app = await tx.externalContractApplication.findUnique({
        where: { id: applicationId },
        include: {
          files: {
            where: { fileRole: "signed_archive" },
            orderBy: { displayOrder: "asc" }
          }
        }
      });
      if (!app) throw new NotFoundException("新签表外或对上合同申请不存在");
      await assertProjectAllowsExternalContractApplication(tx, app.projectId);
      if (app.status !== "pending_archive_confirm") {
        throw new BadRequestException("当前申请尚未上传双方签章原件或已完成归档");
      }
      if (!app.files.length || !app.signedAt) {
        throw new BadRequestException("缺少双方签章原件或签订日期，不能确认归档生效");
      }

      const scopes = await loadActorRoleScopes(tx, actorUserId, app.projectId);
      const actorRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      if (!actorRoles.includes("contract_director")) {
        throw new ForbiddenException("只有合同部主管可以确认归档生效");
      }

      const isSelfConfirm = app.archiveUploadedByUserId === actorUserId;
      const selfConfirmReason = isSelfConfirm
        ? (optionalTrimmed(input.selfConfirmReason) ?? "合同部主管经办上传并确认双方签章原件")
        : null;

      const validatedSignedFiles = await assertExternalApplicationFilesBindable(
        tx,
        app.files.map((f) => f.fileId),
        actorUserId,
        {
          allowExistingApplicationId: app.id,
          allowExistingFileRole: "signed_archive",
          skipUploaderCheck: true,
          integrityErrorMessage: "双方签章原件尚未完成完整性校验，不能归档生效",
          alreadyBoundErrorMessage:
            "双方签章扫描件已被其他合同申请或业务单据绑定，不能归档生效"
        }
      );
      const primaryFile = validatedSignedFiles.get(app.files[0].fileId)!;

      const signature = await snapshotApprovalSignature(tx, actorUserId, { required: true });
      const now = new Date();
      const finalReference =
        optionalTrimmed(input.paperContractNumber) ??
        optionalTrimmed(app.paperContractNumber) ??
        app.applicationCode;
      const fingerprintHex = createHash("sha256")
        .update(
          JSON.stringify({
            source: "external_contract_application",
            applicationId: app.id,
            applicationCode: app.applicationCode,
            finalReference,
            fileId: primaryFile.id
          })
        )
        .digest("hex");

      let materializedAffiliateFactId: string | null = null;
      let materializedAffiliateCompanyContractId: string | null = null;
      let resolvedCounterpartyVersionId = app.counterpartyVersionId;
      let resolvedCounterpartyName = app.counterpartyName;

      if (app.applicationType === "outside") {
        // 1. Auto-ingest & auto-classify downstream counterparty ONLY at formal ledger entry!
        const partyResult = await ensureDownstreamBusinessPartyInTransaction(
          tx,
          {
            projectId: app.projectId,
            actorUserId,
            partyName: app.counterpartyName,
            contractTypeKey: app.contractTypeKey,
            businessPartyVersionId: app.counterpartyVersionId,
            contactName: app.counterpartyContactName,
            contactPhone: app.counterpartyContactPhone,
            bankName: app.counterpartyBankName,
            bankAccountName: app.counterpartyBankAccountName,
            bankAccountNo: app.counterpartyBankAccountNo,
            sourceLabel: "合同业务自动建档（表外新签审批归档）",
            sourceBusinessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
            sourceBusinessId: app.id
          },
          this.audit
        );
        if (!partyResult) {
          throw new InternalServerErrorException("下游合作单位自动建档服务不可用，归档已中止");
        }
        resolvedCounterpartyVersionId = partyResult.businessPartyVersionId;
        resolvedCounterpartyName = partyResult.name;

        // 2. Atomically materialize confirmed ProjectAffiliateContractFact
        const factId = randomUUID();
        const createdFact = await tx.projectAffiliateContractFact.create({
          data: {
            id: factId,
            ledgerId: factId,
            projectId: app.projectId,
            entryKind: "original",
            adjustsFactId: null,
            effectDirection: "increase",
            contractType: toAffiliateFactContractType(app.contractTypeKey),
            externalContractReference: finalReference,
            counterpartyName: resolvedCounterpartyName,
            counterpartyVersionId: resolvedCounterpartyVersionId,
            signedAt: app.signedAt,
            amountNature: app.amountNature,
            amountCents: app.amountCents,
            advanceAllowed: app.advanceAllowed,
            advanceLimitCents: app.advanceLimitCents,
            advanceTermsSummary: app.advanceTermsSummary,
            affiliateAssignmentId: app.affiliateAssignmentId,
            affiliateBusinessPartyVersionId: app.affiliateBusinessPartyVersionId,
            affiliateNameSnapshot: app.affiliateNameSnapshot,
            basisType: "written",
            description: app.summary,
            evidenceFileId: primaryFile.id,
            documentVersion: 1,
            fileContentSha256Snapshot: primaryFile.contentSha256,
            idempotencyKey: `ext-app:${app.id}`,
            requestFingerprint: fingerprintHex,
            recordedByUserId: app.applicantUserId,
            recordedByRoleKey: app.applicantRoleKey,
            status: "confirmed",
            confirmedByUserId: actorUserId,
            confirmedAt: now,
            confirmationActionId: `ext-app-confirm:${app.id}`,
            confirmationSignatureVersionId: signature.versionId,
            confirmationSignatureFileId: signature.fileId,
            confirmationSignatureSha256: signature.sha256,
            selfConfirmed: isSelfConfirm,
            selfConfirmReason,
            sourceMode: "approved_new_contract",
            approvalApplicationId: app.id
          }
        });
        materializedAffiliateFactId = createdFact.id;

        // 3. Project into Project Operating Ledger in the same transaction
        await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
          tx,
          {
            projectId: app.projectId,
            sourceType: "project_affiliate_contract_fact",
            sourceBusinessId: createdFact.id
          },
          actorUserId
        );
      } else {
        if (
          !app.companyEntityId ||
          !app.companyEntityVersionId ||
          !app.companyEntityNameSnapshot ||
          !app.companyEntityCreditCodeSnapshot
        ) {
          throw new BadRequestException("对上合同缺少我方签约主体快照，不能归档生效");
        }
        // Atomically materialize confirmed ProjectAffiliateCompanyContract (no consolidated operating fact)
        const createdUpward = await tx.projectAffiliateCompanyContract.create({
          data: {
            projectId: app.projectId,
            contractType: canonicalizeExternalContractType("upward", app.contractTypeKey),
            contractReference: finalReference,
            contractName: app.contractName,
            signedAt: app.signedAt,
            rightsObligationsSummary: app.summary?.trim() || app.contractName,
            amountNature: app.amountNature,
            amountCents: app.amountCents,
            affiliateAssignmentId: app.affiliateAssignmentId,
            affiliateBusinessPartyVersionId: app.affiliateBusinessPartyVersionId,
            affiliateNameSnapshot: app.affiliateNameSnapshot,
            affiliateCreditCodeSnapshot: app.affiliateCreditCodeSnapshot,
            companyEntityId: app.companyEntityId,
            companyEntityVersionId: app.companyEntityVersionId,
            companyEntityNameSnapshot: app.companyEntityNameSnapshot,
            companyEntityCreditCodeSnapshot: app.companyEntityCreditCodeSnapshot,
            companyEntityRegisteredAddressSnapshot: app.companyEntityRegisteredAddressSnapshot,
            fileId: primaryFile.id,
            documentVersion: 1,
            fileContentSha256Snapshot: primaryFile.contentSha256,
            idempotencyKey: `ext-app:${app.id}`,
            requestFingerprint: fingerprintHex,
            recordedByUserId: app.applicantUserId,
            recordedByRoleKey: app.applicantRoleKey,
            status: "confirmed",
            confirmedByUserId: actorUserId,
            confirmedAt: now,
            confirmationActionId: `ext-app-confirm:${app.id}`,
            confirmationSignatureVersionId: signature.versionId,
            confirmationSignatureFileId: signature.fileId,
            confirmationSignatureSha256: signature.sha256,
            selfConfirmed: isSelfConfirm,
            selfConfirmReason,
            sourceMode: "approved_new_contract",
            approvalApplicationId: app.id
          }
        });
        materializedAffiliateCompanyContractId = createdUpward.id;
      }

      const finalPaperNumber =
        optionalTrimmed(input.paperContractNumber) ?? app.paperContractNumber;
      const confirmCas = await tx.externalContractApplication.updateMany({
        where: {
          id: app.id,
          status: "pending_archive_confirm",
          updatedAt: app.updatedAt
        },
        data: {
          status: "effective",
          paperContractNumber: finalPaperNumber,
          counterpartyName: resolvedCounterpartyName,
          counterpartyVersionId: resolvedCounterpartyVersionId,
          archiveConfirmedByUserId: actorUserId,
          archiveConfirmedAt: now,
          archiveSelfConfirmed: isSelfConfirm,
          archiveSelfConfirmReason: selfConfirmReason,
          materializedAffiliateFactId,
          materializedAffiliateCompanyContractId
        }
      });
      if (confirmCas.count !== 1) {
        throw new ConflictException("合同申请归档确认状态已被其他操作处理，请刷新后重试");
      }
      const finalized = {
        ...app,
        status: "effective",
        paperContractNumber: finalPaperNumber,
        counterpartyName: resolvedCounterpartyName,
        counterpartyVersionId: resolvedCounterpartyVersionId,
        archiveConfirmedByUserId: actorUserId,
        archiveConfirmedAt: now,
        archiveSelfConfirmed: isSelfConfirm,
        archiveSelfConfirmReason: selfConfirmReason,
        materializedAffiliateFactId,
        materializedAffiliateCompanyContractId,
        updatedAt: now
      };

      await this.audit.record(tx, {
        actorUserId,
        action: "external_contract_application.archive.confirm",
        businessType: EXTERNAL_CONTRACT_APPLICATION_BUSINESS_TYPE,
        businessId: finalized.id,
        metadata: {
          projectId: finalized.projectId,
          applicationCode: finalized.applicationCode,
          applicationType: finalized.applicationType,
          finalReference,
          materializedAffiliateFactId,
          materializedAffiliateCompanyContractId,
          confirmedAt: now.toISOString(),
          ...(isSelfConfirm ? { selfConfirmed: true, selfConfirmReason, auditTag: "主管自录自认" } : {})
        }
      });

      return {
        id: finalized.id,
        applicationCode: finalized.applicationCode,
        status: finalized.status,
        materializedAffiliateFactId,
        materializedAffiliateCompanyContractId
      };
    });
  }
}

function isExecutiveApprovalNode(node: FrozenApprovalNode): boolean {
  const roleKeys = Array.isArray(node.roleKeys) ? node.roleKeys : [];
  return roleKeys.some((role) => role === "chairman" || role === "general_manager");
}

function canSelfReviewExternalContractDuty(
  applicantUserId: string,
  actorUserId: string,
  actorRoles: readonly RoleKey[],
  identity: ApprovalReviewIdentity
): boolean {
  if (applicantUserId !== actorUserId) return true;
  try {
    assertOrdinaryApplicantCannotReview({
      applicantUserId,
      actorUserId,
      actorRoleKeys: actorRoles,
      approvedRoleKey: identity.approvedRoleKey,
      representedUserId: identity.representedUserId,
      viaAssignment: identity.viaAssignment,
      allowContractDirectorSelfReview: true
    });
    return true;
  } catch {
    return false;
  }
}

function assertFrozenExternalContractNodesConfigured(
  frozenNodes: ReadonlyArray<{
    name?: unknown;
    roleKeys?: unknown;
    candidateUserIds?: unknown;
  }>
) {
  for (const node of frozenNodes) {
    const candidates = Array.isArray(node.candidateUserIds)
      ? node.candidateUserIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    if (candidates.length === 0) {
      const roleKeys = Array.isArray(node.roleKeys) ? node.roleKeys : [];
      if (roleKeys.length > 1) {
        throw new BadRequestException("董事长或总经理没有可审批本合同的人员，请先完善岗位配置");
      }
      const nodeName = typeof node.name === "string" && node.name.trim() ? node.name : "审批岗位";
      throw new BadRequestException(`${nodeName}没有可审批本合同的人员，请先完善岗位配置`);
    }
  }
}

function validateContractTypeForApplicationType(
  applicationType: ExternalContractApplicationType,
  contractTypeKey: string
) {
  if (applicationType === "outside" && !OUTSIDE_CONTRACT_TYPES.has(contractTypeKey)) {
    throw new BadRequestException("表外合同类型不正确，请选择材料采购、设备租赁、劳务分包、专业分包、其他合同或直接付款合同");
  }
  if (applicationType === "upward" && !UPWARD_CONTRACT_TYPES.has(contractTypeKey)) {
    throw new BadRequestException("对上合同类型不正确，请选择材料采购、设备租赁、劳务分包、专业分包或其他合同");
  }
}

function canonicalizeExternalContractType(
  applicationType: ExternalContractApplicationType,
  contractTypeKey: string
): ExternalContractTypeKey {
  const normalized = normalizeContractTypeKey(contractTypeKey, {
    relationship: applicationType
  });
  if (!normalized) {
    validateContractTypeForApplicationType(applicationType, contractTypeKey);
    return "other";
  }
  return normalized;
}

function mapToRouteContractType(contractTypeKey: string): string {
  if (
    contractTypeKey === "material_purchase" ||
    contractTypeKey === "equipment_rental" ||
    contractTypeKey === "labor_subcontract" ||
    contractTypeKey === "professional_subcontract"
  ) {
    return contractTypeKey;
  }
  return "generic_contract";
}

function toAffiliateFactContractType(contractTypeKey: string): string {
  const normalized = normalizeContractTypeKey(contractTypeKey, {
    relationship: "outside"
  });
  return normalized ?? "other";
}

async function allocateExternalContractCode(
  tx: Prisma.TransactionClient,
  prefix: "BW" | "DS"
): Promise<string> {
  const year = chinaDateOnly(new Date()).slice(0, 4);
  if (typeof tx.$queryRaw === "function") {
    const rows = await tx.$queryRaw<Array<{ nextSequence: number }>>(Prisma.sql`
      INSERT INTO "BusinessDailySequence" ("prefix", "businessDate", "nextSequence", "updatedAt")
      VALUES (${prefix}, ${year}, 1, NOW())
      ON CONFLICT ("prefix", "businessDate")
      DO UPDATE SET
        "nextSequence" = "BusinessDailySequence"."nextSequence" + 1,
        "updatedAt" = NOW()
      RETURNING "nextSequence"
    `);
    const seq = Number(rows[0]?.nextSequence ?? 1);
    return `${prefix}-${year}-${String(seq).padStart(3, "0")}`;
  }
  const existing = await tx.businessDailySequence.findUnique({
    where: { prefix_businessDate: { prefix, businessDate: year } }
  });
  const seq = (existing?.nextSequence ?? 0) + 1;
  await tx.businessDailySequence.upsert({
    where: { prefix_businessDate: { prefix, businessDate: year } },
    create: { prefix, businessDate: year, nextSequence: seq },
    update: { nextSequence: seq }
  });
  return `${prefix}-${year}-${String(seq).padStart(3, "0")}`;
}

async function resolveApplicationPartyB(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    applicationType: ExternalContractApplicationType;
    affiliateName: string;
    affiliateBusinessPartyId: string;
    counterpartyName?: string;
    counterpartyVersionId?: string;
    companyEntityId?: string;
  }
) {
  if (input.applicationType === "upward") {
    const companyEntityId = requiredTrimmed(input.companyEntityId, "请选择我方参与公司（乙方）");
    const participation = await tx.projectParticipatingCompany.findFirst({
      where: {
        projectId: input.projectId,
        companyEntityId,
        endedAt: null
      }
    });
    if (!participation) {
      throw new BadRequestException("所选我方公司不是当前项目的有效参与公司，请先在项目资料中维护参与公司");
    }
    const version = await tx.companyEntityVersion.findUnique({
      where: { id: participation.companyEntityVersionId }
    });
    if (!version) {
      throw new BadRequestException("我方公司主体版本信息缺失，请刷新后重试");
    }
    return {
      counterpartyName: version.name,
      counterpartyVersionId: null,
      companyEntityId: version.companyEntityId,
      companyEntityVersionId: version.id,
      companyEntityNameSnapshot: version.name,
      companyEntityCreditCodeSnapshot: version.unifiedSocialCreditCode,
      companyEntityRegisteredAddressSnapshot: version.registeredAddress
    };
  }

  const normalizedName = requiredTrimmed(input.counterpartyName, "请填写下游合作单位名称")
    .normalize("NFC")
    .replace(/\s+/gu, " ");
  const ownCompany = await tx.companyEntityVersion.findFirst({
    where: { name: normalizedName },
    select: { id: true }
  });
  if (ownCompany) {
    throw new BadRequestException("该单位属于我方公司主体，请改选「对上合同」入口发起审批");
  }
  const normalizedAffiliate = input.affiliateName.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (normalizedName === normalizedAffiliate) {
    throw new BadRequestException("下游合作单位不能与本项目施工企业相同");
  }

  const versionId = optionalTrimmed(input.counterpartyVersionId) ?? null;
  if (versionId) {
    const version = await tx.businessPartyVersion.findUnique({ where: { id: versionId } });
    const party = version
      ? await tx.businessParty.findUnique({ where: { id: version.businessPartyId } })
      : null;
    if (!version || !party || party.status !== "active") {
      throw new BadRequestException("所选合作单位档案不存在或已停用，请重新选择或直接输入单位名称");
    }
    if (party.id === input.affiliateBusinessPartyId) {
      throw new BadRequestException("下游合作单位不能选择本项目施工企业");
    }
    return {
      counterpartyName: party.name,
      counterpartyVersionId: version.id,
      companyEntityId: null,
      companyEntityVersionId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      companyEntityRegisteredAddressSnapshot: null
    };
  }

  return {
    counterpartyName: normalizedName,
    counterpartyVersionId: null,
    companyEntityId: null,
    companyEntityVersionId: null,
    companyEntityNameSnapshot: null,
    companyEntityCreditCodeSnapshot: null,
    companyEntityRegisteredAddressSnapshot: null
  };
}

function assertExternalContractAdvanceRules(
  applicationType: ExternalContractApplicationType,
  contractTypeKey: ExternalContractTypeKey,
  advanceAllowed: boolean
) {
  if (advanceAllowed && applicationType !== "outside") {
    throw new BadRequestException("对上合同不设置下游预付款上限约定");
  }
  if (advanceAllowed && isDirectPaymentContract(contractTypeKey)) {
    throw new BadRequestException("直接付款表外合同不使用结算前预付款例外");
  }
}

async function assertExternalApplicationFilesBindable(
  tx: Prisma.TransactionClient,
  fileIds: string[],
  actorUserId: string,
  options: {
    allowExistingApplicationId?: string;
    allowExistingFileRole?: "draft_document" | "signed_archive";
    skipUploaderCheck?: boolean;
    integrityErrorMessage?: string;
    alreadyBoundErrorMessage?: string;
  } = {}
): Promise<
  Map<
    string,
    {
      id: string;
      uploadedByUserId: string;
      storageStatus: string;
      contentSha256: string;
    }
  >
> {
  const uniqueIds = [...new Set(fileIds.map((id) => id.trim()).filter(Boolean))].sort();
  const byId = new Map<
    string,
    {
      id: string;
      uploadedByUserId: string;
      storageStatus: string;
      contentSha256: string;
    }
  >();
  if (!uniqueIds.length) return byId;

  await acquireFileBusinessBindingTransactionLock(tx);
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "FileObject" WHERE "id" IN (${Prisma.join(uniqueIds)}) ORDER BY "id" ASC FOR UPDATE`
  );

  const files = await tx.fileObject.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      uploadedByUserId: true,
      storageStatus: true,
      purgeReceiptId: true,
      contentSha256: true
    }
  });
  if (files.length !== uniqueIds.length) {
    throw new NotFoundException("部分上传文件不存在，请重新上传");
  }
  for (const file of files) {
    if (!options.skipUploaderCheck && file.uploadedByUserId !== actorUserId) {
      throw new BadRequestException("只能绑定本人上传的合同文档或扫描件");
    }
    const normalizedSha = file.contentSha256?.trim().toLowerCase() ?? "";
    if (
      file.storageStatus !== "active" ||
      file.purgeReceiptId != null ||
      !/^[0-9a-f]{64}$/.test(normalizedSha)
    ) {
      throw new BadRequestException(
        options.integrityErrorMessage ?? "部分文件尚未完成完整性校验，请重新上传"
      );
    }
    byId.set(file.id, {
      id: file.id,
      uploadedByUserId: file.uploadedByUserId,
      storageStatus: file.storageStatus,
      contentSha256: normalizedSha
    });
  }

  const appFileDelegate = (tx as unknown as {
    externalContractApplicationFile?: {
      findFirst?: Prisma.TransactionClient["externalContractApplicationFile"]["findFirst"];
    };
  }).externalContractApplicationFile;
  const receiptPhotoDelegate = (tx as unknown as {
    spotProcurementReceiptPhoto?: {
      findFirst?: Prisma.TransactionClient["spotProcurementReceiptPhoto"]["findFirst"];
    };
  }).spotProcurementReceiptPhoto;
  const v2ReviewDelegate = (tx as unknown as {
    contractV2ArchiveReview?: {
      findFirst?: Prisma.TransactionClient["contractV2ArchiveReview"]["findFirst"];
    };
  }).contractV2ArchiveReview;
  const draftAttachmentDelegate = (tx as unknown as {
    userFormDraftAttachment?: {
      findFirst?: Prisma.TransactionClient["userFormDraftAttachment"]["findFirst"];
    };
  }).userFormDraftAttachment;

  const appFileConflictWhere: Prisma.ExternalContractApplicationFileWhereInput =
    options.allowExistingApplicationId
      ? {
          fileId: { in: uniqueIds },
          OR: [
            { applicationId: { not: options.allowExistingApplicationId } },
            ...(options.allowExistingFileRole
              ? [{ fileRole: { not: options.allowExistingFileRole } }]
              : [])
          ]
        }
      : {
          fileId: { in: uniqueIds }
        };

  const [
    otherAppFileBinding,
    nonReceiptBindings,
    receiptBinding,
    v2ReviewBinding,
    draftAttachmentBinding
  ] = await Promise.all([
    typeof appFileDelegate?.findFirst === "function"
      ? appFileDelegate.findFirst({
          where: appFileConflictWhere,
          select: { id: true }
        })
      : Promise.resolve(null),
    nonReceiptBusinessFileBindingIds(tx, uniqueIds, []),
    typeof receiptPhotoDelegate?.findFirst === "function"
      ? receiptPhotoDelegate.findFirst({
          where: {
            OR: [
              { originalFileId: { in: uniqueIds } },
              { watermarkedFileId: { in: uniqueIds } }
            ]
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof v2ReviewDelegate?.findFirst === "function"
      ? Promise.all(
          uniqueIds.map((fileId) =>
            v2ReviewDelegate.findFirst!({
              where: {
                status: "pending_confirm",
                fileIds: { array_contains: [fileId] }
              },
              select: { id: true }
            })
          )
        )
          .then((hits) => hits.find(Boolean) ?? null)
          .catch(() => null)
      : Promise.resolve(null),
    typeof draftAttachmentDelegate?.findFirst === "function"
      ? draftAttachmentDelegate.findFirst({
          where: { fileId: { in: uniqueIds } },
          select: { id: true }
        })
      : Promise.resolve(null)
  ]);

  if (
    otherAppFileBinding ||
    nonReceiptBindings.length > 0 ||
    receiptBinding ||
    v2ReviewBinding ||
    draftAttachmentBinding
  ) {
    throw new ConflictException(
      options.alreadyBoundErrorMessage ??
        "所选文件已绑定其他合同申请或业务单据，请勿跨单复用"
    );
  }

  return byId;
}

async function lockExternalContractApplication(tx: Prisma.TransactionClient, id: string) {
  if (typeof tx.$queryRaw === "function") {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "ExternalContractApplication" WHERE "id" = ${id} FOR UPDATE
    `);
  }
}

async function loadActorRoleScopes(
  tx: Pick<Prisma.TransactionClient, "userPosition" | "projectMember" | "position">,
  actorUserId: string,
  projectId: string
): Promise<{ globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }> {
  const [globalPositions, projectPositions, projectMembers] = await Promise.all([
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
    tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
    tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
  ]);
  const positionIds = [
    ...new Set([...globalPositions, ...projectPositions].map((item) => item.positionId))
  ];
  const positions = positionIds.length
    ? await tx.position.findMany({ where: { id: { in: positionIds } } })
    : [];
  const keyById = new Map(positions.map((p) => [p.id, p.key as RoleKey]));
  const globalRoleKeys = [
    ...new Set(
      globalPositions
        .map((p) => keyById.get(p.positionId))
        .filter((key): key is RoleKey => Boolean(key))
    )
  ];
  const projectRoleKeys = [
    ...new Set([
      ...projectPositions
        .map((p) => keyById.get(p.positionId))
        .filter((key): key is RoleKey => Boolean(key)),
      ...projectMembers.map((m) => m.positionKey as RoleKey)
    ])
  ];
  return { globalRoleKeys, projectRoleKeys };
}

function requiredTrimmed(value: unknown, message: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new BadRequestException(message);
  return text;
}

function optionalTrimmed(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function uniqueTrimmedList(values: readonly string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

function normalizePositiveCents(value: unknown, message: string): bigint {
  const cents = parseMoneyCentsInput(value as string, "金额", message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

function parseStrictDate(value: unknown, message: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new BadRequestException(message);
  }
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    throw new BadRequestException(message);
  }
  return date;
}
