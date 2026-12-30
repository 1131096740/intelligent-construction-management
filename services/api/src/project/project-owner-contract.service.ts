import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  CONTRACT_SUMMARY_VIEW_ROLE_KEYS,
  GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS,
  resolveEffectiveRoleKeys,
  type ProjectContractingMode,
  type RoleKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import {
  IndependentRejectionNotificationService,
  loadActiveRoleHolderUserIds
} from "../approval/independent-rejection-notification.service";
import { canReadDraftRecord, filterVisibleDraftRecords } from "../common/draft-visibility";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import type { ConfirmProjectOwnerContractDto } from "./dto/confirm-project-owner-contract.dto";
import type {
  AbandonProjectOwnerContractDto,
  RecordProjectOwnerContractSupplementDto,
  ResubmitProjectOwnerContractDto,
  ResubmitProjectOwnerContractSupplementDto,
  ReturnProjectOwnerContractDto,
  UpdateProjectOwnerContractDraftDto,
  UpdateProjectOwnerContractSupplementDraftDto,
  VoidProjectOwnerContractDto,
  WithdrawProjectOwnerContractDto
} from "./dto/project-owner-contract-actions.dto";

const EFFECTIVE_OWNER_CONTRACT_STATUSES = ["effective", "confirmed"] as const;
const OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES = ["draft", "returned", "withdrawn"] as const;
const ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES = [
  "pending_confirm",
  ...EFFECTIVE_OWNER_CONTRACT_STATUSES
] as const;

function isEffectiveOwnerContractStatus(status: string): boolean {
  return status === "effective" || status === "confirmed";
}

const OWNER_CONTRACT_FULL_READ_ROLES = new Set<RoleKey>([
  ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS.filter((role) => role !== "super_admin"),
  ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
]);
const OWNER_CONTRACT_SUMMARY_READ_ROLES = new Set<RoleKey>(
  CONTRACT_SUMMARY_VIEW_ROLE_KEYS.filter((role) => role !== "employee")
);

function hasOwnerContractFullReadRole(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => OWNER_CONTRACT_FULL_READ_ROLES.has(role));
}

function hasOwnerContractSummaryReadRole(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => OWNER_CONTRACT_SUMMARY_READ_ROLES.has(role));
}

@Injectable()
export class ProjectOwnerContractService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly audit: AuditService = new AuditService(),
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly visibility?: ProjectVisibilityService,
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

  private async assertProjectVisible(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string,
    scopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }
  ) {
    if (this.visibility) {
      const visibleIds = await this.visibility.visibleProjectIds(actorUserId);
      if (!visibleIds.includes(projectId)) {
        throw new ForbiddenException("当前账号无权查看该项目的业主主合同");
      }
      return;
    }
    if (
      typeof tx.project?.findMany === "function" &&
      typeof tx.projectRosterMember?.groupBy === "function"
    ) {
      const visibleIds = await new ProjectVisibilityService(this.prisma).visibleProjectIdsInTransaction(
        tx,
        actorUserId
      );
      if (!visibleIds.includes(projectId)) {
        throw new ForbiddenException("当前账号无权查看该项目的业主主合同");
      }
      return;
    }
    const hasGlobalVisibility = scopes.globalRoleKeys.some((role) =>
      (GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS as readonly RoleKey[]).includes(role)
    );
    if (!hasGlobalVisibility && scopes.projectRoleKeys.length === 0) {
      throw new ForbiddenException("当前账号无权查看该项目的业主主合同");
    }
  }

  async listByProject(projectId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        select: {
          id: true,
          name: true,
          code: true,
          isActive: true,
          contractingMode: true,
          generalContractorCompanyEntityId: true,
          generalContractorCompanyEntityVersionId: true
        }
      });
      if (!project) {
        throw new NotFoundException("项目不存在，请刷新后重试");
      }
      const roleScopes = await loadActorRoleScopes(tx, actorUserId, projectId);
      await this.assertProjectVisible(tx, actorUserId, projectId, roleScopes);
      const roles = roleScopes.effectiveRoleKeys;
      const isFullRead = hasOwnerContractFullReadRole(roles);
      const isSummaryOnly = !isFullRead && hasOwnerContractSummaryReadRole(roles);
      if (!isFullRead && !isSummaryOnly) {
        throw new ForbiddenException("当前账号无权查看该项目的业主主合同");
      }
      const isSelfOperated = project.contractingMode === "self_operated";
      const [activeAffiliate, selfOperatedAnchor, contracts, supplements] = await Promise.all([
        tx.projectAffiliateAssignment.findFirst({
          where: { projectId, endedAt: null, assignmentKind: "external_affiliate" },
          select: {
            id: true,
            affiliateNameSnapshot: true,
            affiliateCreditCodeSnapshot: true
          }
        }),
        isSelfOperated
          ? tx.projectAffiliateAssignment.findFirst({
              where: { projectId, endedAt: null, assignmentKind: "self_operated_anchor" },
              orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
              select: {
                sourceCompanyEntityId: true,
                sourceCompanyEntityVersionId: true,
                affiliateNameSnapshot: true,
                affiliateCreditCodeSnapshot: true
              }
            })
          : Promise.resolve(null),
        tx.projectOwnerContract.findMany({
          where: { projectId },
          orderBy: [{ signedAt: "desc" }, { createdAt: "desc" }]
        }),
        tx.projectOwnerContractSupplement.findMany({
          where: { projectId },
          orderBy: [{ signedAt: "asc" }, { createdAt: "asc" }]
        })
      ]);
      const contractingMode: ProjectContractingMode =
        project.contractingMode === "self_operated" ||
        project.contractingMode === "external_construction_enterprise" ||
        project.contractingMode === "unconfigured"
          ? project.contractingMode
          : activeAffiliate
            ? "external_construction_enterprise"
            : "unconfigured";
      const generalContractorCompany =
        contractingMode === "self_operated"
          ? await resolveGeneralContractorCompanyInfo(tx, project, selfOperatedAnchor)
          : null;
      const visibleContracts = isSummaryOnly
        ? contracts.filter((contract) => isEffectiveOwnerContractStatus(contract.status) && !contract.voidedAt)
        : filterVisibleDraftRecords(contracts, {
            actorUserId,
            draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
            getStatus: (contract) => contract.status,
            getOwnerUserIds: (contract) => [contract.recordedByUserId]
          });
      const visibleSupplements = isSummaryOnly
        ? supplements.filter((supp) => isEffectiveOwnerContractStatus(supp.status) && !supp.voidedAt)
        : filterVisibleDraftRecords(supplements, {
            actorUserId,
            draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
            getStatus: (supp) => supp.status,
            getOwnerUserIds: (supp) => [supp.recordedByUserId]
          });
      const userIds = collectUserIds(visibleContracts, visibleSupplements);
      const users = userIds.length
        ? await tx.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true }
          })
        : [];
      const userNameById = new Map(users.map((u) => [u.id, u.name]));
      const fileMetaById = isSummaryOnly
        ? new Map<string, { originalName: string; mimeType: string }>()
        : await loadOwnerContractFileMetaMap(tx, visibleContracts, visibleSupplements);
      const supplementsByContractId = groupByOwnerContract(visibleSupplements);

      const canRecord =
        !isSummaryOnly &&
        project.isActive &&
        (roles.includes("contract_staff") || roles.includes("contract_director"));
      const canConfirm = !isSummaryOnly && roles.includes("contract_director");

      const items = visibleContracts.map((contract) =>
        formatOwnerContractItem(
          contract,
          supplementsByContractId.get(contract.id) ?? [],
          userNameById,
          actorUserId,
          canRecord,
          canConfirm,
          project.name,
          isSummaryOnly,
          fileMetaById
        )
      );

      let effectiveFixedTotalCents = 0n;
      let effectiveCount = 0;
      let pendingConfirmCount = 0;
      let hasUncappedEffective = false;
      for (const item of items) {
        if (isEffectiveOwnerContractStatus(item.status)) {
          effectiveCount += 1;
          if (!isSummaryOnly) {
            if (item.effectiveAmountCents !== null) {
              effectiveFixedTotalCents += BigInt(item.effectiveAmountCents);
            } else {
              hasUncappedEffective = true;
            }
          }
        } else if (item.status === "pending_confirm") {
          pendingConfirmCount += 1;
        }
      }

      return {
        project: {
          id: project.id,
          name: project.name,
          code: project.code,
          isActive: project.isActive,
          contractingMode
        },
        contractingMode,
        constructionEnterprise:
          contractingMode === "self_operated" || !activeAffiliate
            ? null
            : {
                assignmentId: activeAffiliate.id,
                name: activeAffiliate.affiliateNameSnapshot,
                unifiedSocialCreditCode: activeAffiliate.affiliateCreditCodeSnapshot
              },
        generalContractorCompany,
        availableActions: canRecord ? (["record_owner_contract"] as const) : [],
        canSelfConfirm: canConfirm,
        summary: {
          totalCount: items.length,
          effectiveCount,
          pendingConfirmCount: isSummaryOnly ? 0 : pendingConfirmCount,
          effectiveFixedTotalCents: isSummaryOnly ? null : effectiveFixedTotalCents.toString(),
          hasUncappedEffective: isSummaryOnly ? false : hasUncappedEffective
        },
        contracts: items
      };
    });
  }

  async listVisibleLedger(actorUserId: string, projectIdFilter?: string) {
    const visibility = this.resolveVisibilityService();
    const visibleIds = visibility
      ? await visibility.visibleProjectIds(actorUserId)
      : null;
    const normalizedProjectId = projectIdFilter?.trim() || undefined;
    if (
      normalizedProjectId &&
      visibleIds !== null &&
      !visibleIds.includes(normalizedProjectId)
    ) {
      throw new ForbiddenException("当前账号无权查看该项目的业主主合同");
    }
    const projectWhere: Prisma.ProjectWhereInput = normalizedProjectId
      ? { id: normalizedProjectId }
      : visibleIds !== null
        ? { id: { in: visibleIds } }
        : {};
    const projects = await this.prisma.project.findMany({
      where: projectWhere,
      select: { id: true, name: true, code: true, isActive: true, contractingMode: true },
      orderBy: { name: "asc" }
    });
    const projectIds = projects.map((p) => p.id);
    if (!projectIds.length) {
      return { contracts: [], summary: { totalCount: 0, effectiveCount: 0, pendingConfirmCount: 0, effectiveFixedTotalCents: "0" } };
    }
    const [contracts, supplements] = await Promise.all([
      this.prisma.projectOwnerContract.findMany({
        where: { projectId: { in: projectIds } },
        orderBy: [{ signedAt: "desc" }, { createdAt: "desc" }]
      }),
      this.prisma.projectOwnerContractSupplement.findMany({
        where: { projectId: { in: projectIds } },
        orderBy: [{ signedAt: "asc" }, { createdAt: "asc" }]
      })
    ]);

    const contractProjectIds = [...new Set(contracts.map((c) => c.projectId))];
    let roleMap: Map<string, RoleKey[]>;
    if (visibility && typeof visibility.effectiveRoleKeysByProject === "function") {
      roleMap = await visibility.effectiveRoleKeysByProject(actorUserId, contractProjectIds);
    } else {
      roleMap = new Map<string, RoleKey[]>();
      for (const pid of contractProjectIds) {
        const scopes = await loadActorRoleScopes(this.prisma, actorUserId, pid);
        const hasProjectAccess =
          scopes.globalRoleKeys.some((role) =>
            (GLOBAL_PROJECT_VISIBILITY_ROLE_KEYS as readonly RoleKey[]).includes(role)
          ) || scopes.projectRoleKeys.length > 0;
        roleMap.set(pid, hasProjectAccess ? scopes.effectiveRoleKeys : []);
      }
    }

    const filteredContracts: Array<{ contract: (typeof contracts)[number]; summaryOnly: boolean; roles: RoleKey[] }> = [];
    let hasAnyFullReadContract = false;
    let hasAnySummaryOnlyContract = false;
    for (const contract of contracts) {
      if (
        !canReadDraftRecord({
          status: contract.status,
          draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
          actorUserId,
          ownerUserIds: [contract.recordedByUserId]
        })
      ) {
        continue;
      }
      const roles = roleMap.get(contract.projectId) ?? [];
      const isFull = hasOwnerContractFullReadRole(roles);
      if (isFull) {
        hasAnyFullReadContract = true;
        filteredContracts.push({ contract, summaryOnly: false, roles });
        continue;
      }
      if (hasOwnerContractSummaryReadRole(roles) && isEffectiveOwnerContractStatus(contract.status) && !contract.voidedAt) {
        hasAnySummaryOnlyContract = true;
        filteredContracts.push({ contract, summaryOnly: true, roles });
      }
    }

    const filteredContractIds = new Set(filteredContracts.map((entry) => entry.contract.id));
    const relevantSupplements = supplements.filter((s) => filteredContractIds.has(s.ownerContractId));
    const userIds = collectUserIds(
      filteredContracts.map((entry) => entry.contract),
      relevantSupplements
    );
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true }
        })
      : [];
    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const fullReadContracts = filteredContracts.filter((entry) => !entry.summaryOnly).map((entry) => entry.contract);
    const fullReadContractIds = new Set(fullReadContracts.map((c) => c.id));
    const fileMetaById = await loadOwnerContractFileMetaMap(
      this.prisma,
      fullReadContracts,
      relevantSupplements.filter((s) => fullReadContractIds.has(s.ownerContractId))
    );
    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const supplementsByContractId = groupByOwnerContract(relevantSupplements);

    const items = filteredContracts.map(({ contract, summaryOnly, roles }) => {
      const canRecord =
        !summaryOnly && (roles.includes("contract_staff") || roles.includes("contract_director"));
      const canConfirm = !summaryOnly && roles.includes("contract_director");
      const rawSupps = supplementsByContractId.get(contract.id) ?? [];
      const visibleSupps = summaryOnly
        ? rawSupps.filter((s) => isEffectiveOwnerContractStatus(s.status) && !s.voidedAt)
        : filterVisibleDraftRecords(rawSupps, {
            actorUserId,
            draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
            getStatus: (s) => s.status,
            getOwnerUserIds: (s) => [s.recordedByUserId]
          });
      return formatOwnerContractItem(
        contract,
        visibleSupps,
        userNameById,
        actorUserId,
        canRecord,
        canConfirm,
        projectNameById.get(contract.projectId) ?? "",
        summaryOnly,
        summaryOnly ? undefined : fileMetaById
      );
    });

    let effectiveFixedTotalCents = 0n;
    let effectiveCount = 0;
    let pendingConfirmCount = 0;
    for (const item of items) {
      if (isEffectiveOwnerContractStatus(item.status)) {
        effectiveCount += 1;
        if (item.effectiveAmountCents !== null) {
          effectiveFixedTotalCents += BigInt(item.effectiveAmountCents);
        }
      } else if (item.status === "pending_confirm") {
        pendingConfirmCount += 1;
      }
    }

    return {
      summary: {
        totalCount: items.length,
        effectiveCount,
        pendingConfirmCount,
        effectiveFixedTotalCents:
          hasAnySummaryOnlyContract && !hasAnyFullReadContract
            ? null
            : effectiveFixedTotalCents.toString()
      },
      contracts: items
    };
  }

  async getDetail(projectId: string, ownerContractId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        select: {
          id: true,
          name: true,
          code: true,
          isActive: true,
          contractingMode: true,
          generalContractorCompanyEntityId: true,
          generalContractorCompanyEntityVersionId: true
        }
      });
      if (!project) {
        throw new NotFoundException("项目不存在，请刷新后重试");
      }
      const roleScopes = await loadActorRoleScopes(tx, actorUserId, projectId);
      await this.assertProjectVisible(tx, actorUserId, projectId, roleScopes);
      const roles = roleScopes.effectiveRoleKeys;
      const isFullRead = hasOwnerContractFullReadRole(roles);
      const isSummaryOnly = !isFullRead && hasOwnerContractSummaryReadRole(roles);
      if (!isFullRead && !isSummaryOnly) {
        throw new ForbiddenException("当前账号无权查看该业主主合同");
      }
      const isSelfOperated = project.contractingMode === "self_operated";
      const [activeAffiliate, selfOperatedAnchor, contract, supplements] = await Promise.all([
        tx.projectAffiliateAssignment.findFirst({
          where: { projectId, endedAt: null, assignmentKind: "external_affiliate" },
          select: {
            id: true,
            affiliateNameSnapshot: true,
            affiliateCreditCodeSnapshot: true
          }
        }),
        isSelfOperated
          ? tx.projectAffiliateAssignment.findFirst({
              where: { projectId, endedAt: null, assignmentKind: "self_operated_anchor" },
              orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
              select: {
                sourceCompanyEntityId: true,
                sourceCompanyEntityVersionId: true,
                affiliateNameSnapshot: true,
                affiliateCreditCodeSnapshot: true
              }
            })
          : Promise.resolve(null),
        tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId }
        }),
        tx.projectOwnerContractSupplement.findMany({
          where: { ownerContractId, projectId },
          orderBy: [{ signedAt: "asc" }, { createdAt: "asc" }]
        })
      ]);
      if (!contract) {
        throw new NotFoundException("业主主合同不存在");
      }
      if (
        !canReadDraftRecord({
          status: contract.status,
          draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
          actorUserId,
          ownerUserIds: [contract.recordedByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看该业主主合同");
      }
      const contractingMode: ProjectContractingMode =
        project.contractingMode === "self_operated" ||
        project.contractingMode === "external_construction_enterprise" ||
        project.contractingMode === "unconfigured"
          ? project.contractingMode
          : activeAffiliate
            ? "external_construction_enterprise"
            : "unconfigured";
      const generalContractorCompany =
        contractingMode === "self_operated"
          ? await resolveGeneralContractorCompanyInfo(tx, project, selfOperatedAnchor)
          : null;
      if (isSummaryOnly && (!isEffectiveOwnerContractStatus(contract.status) || contract.voidedAt !== null)) {
        throw new ForbiddenException("当前岗位仅可查看已生效的业主主合同摘要");
      }
      const visibleSupplements = isSummaryOnly
        ? supplements.filter((s) => isEffectiveOwnerContractStatus(s.status) && !s.voidedAt)
        : filterVisibleDraftRecords(supplements, {
            actorUserId,
            draftStatuses: OWNER_CONTRACT_DRAFT_VISIBILITY_STATUSES,
            getStatus: (s) => s.status,
            getOwnerUserIds: (s) => [s.recordedByUserId]
          });
      const userIds = collectUserIds([contract], visibleSupplements);
      const users = userIds.length
        ? await tx.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true }
          })
        : [];
      const userNameById = new Map(users.map((u) => [u.id, u.name]));
      const fileMetaById = isSummaryOnly
        ? new Map<string, { originalName: string; mimeType: string }>()
        : await loadOwnerContractFileMetaMap(tx, [contract], visibleSupplements);
      const canRecord =
        !isSummaryOnly &&
        project.isActive &&
        (roles.includes("contract_staff") || roles.includes("contract_director"));
      const canConfirm = !isSummaryOnly && roles.includes("contract_director");
      return {
        project: {
          id: project.id,
          name: project.name,
          code: project.code,
          isActive: project.isActive,
          contractingMode
        },
        contractingMode,
        constructionEnterprise:
          contractingMode === "self_operated" || !activeAffiliate
            ? null
            : {
                assignmentId: activeAffiliate.id,
                name: activeAffiliate.affiliateNameSnapshot,
                unifiedSocialCreditCode: activeAffiliate.affiliateCreditCodeSnapshot
              },
        generalContractorCompany,
        contract: formatOwnerContractItem(
          contract,
          visibleSupplements,
          userNameById,
          actorUserId,
          canRecord,
          canConfirm,
          project.name,
          isSummaryOnly,
          fileMetaById
        )
      };
    });
  }

  async returnOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: ReturnProjectOwnerContractDto
  ) {
    const reason = requiredTrimmed(input.reason, "请填写退回原因");
    let queuedRejectionNotice = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractRow(tx, projectId, ownerContractId);
      const now = new Date();
      const updated = await tx.projectOwnerContract.updateMany({
        where: { id: ownerContractId, projectId, status: "pending_confirm", voidedAt: null },
        data: {
          status: "returned",
          returnReason: reason,
          returnedByUserId: actorUserId,
          returnedAt: now
        }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("当前业主主合同状态不可退回");
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract.return",
        businessType: "project_owner_contract",
        businessId: ownerContractId,
        metadata: { projectId, ownerContractId, reason, returnedAt: now.toISOString() }
      });
      const row = await tx.projectOwnerContract.findUniqueOrThrow({ where: { id: ownerContractId } });
      if (this.independentNotifications) {
        queuedRejectionNotice = await this.independentNotifications.queueRejection(tx, {
          domain: "contract",
          reviewKind: "owner_contract",
          businessId: ownerContractId,
          recipientUserId: row.recordedByUserId,
          actorUserId,
          eventKey: `return:${now.toISOString()}`
        });
      }
      return toOwnerContractReadModel(row);
    });
    if (queuedRejectionNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return result;
  }

  async withdrawOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: WithdrawProjectOwnerContractDto = {}
  ) {
    const reason = optionalTrimmed(input?.reason) ?? null;
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractRow(tx, projectId, ownerContractId);
      const existing = await tx.projectOwnerContract.findFirst({
        where: { id: ownerContractId, projectId }
      });
      if (!existing) {
        throw new NotFoundException("业主主合同不存在");
      }
      if (existing.voidedAt != null || existing.status !== "pending_confirm") {
        throw new ConflictException("当前业主主合同状态不可撤回，仅待确认状态可撤回");
      }
      if (existing.recordedByUserId !== actorUserId) {
        throw new ForbiddenException("只有原登记人可以撤回待确认的业主主合同");
      }
      const now = new Date();
      const updated = await tx.projectOwnerContract.update({
        where: { id: ownerContractId },
        data: {
          status: "draft",
          withdrawnByUserId: actorUserId,
          withdrawnAt: now,
          withdrawReason: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract.withdraw",
        businessType: "project_owner_contract",
        businessId: ownerContractId,
        metadata: {
          projectId,
          ownerContractId,
          previousStatus: existing.status,
          nextStatus: "draft",
          reason,
          withdrawnAt: now.toISOString()
        }
      });
      return toOwnerContractReadModel(updated);
    });
  }

  async updateOwnerContractDraft(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: UpdateProjectOwnerContractDraftDto
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        await lockOwnerContractRow(tx, projectId, ownerContractId);
        const existing = await tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId }
        });
        if (!existing) {
          throw new NotFoundException("业主主合同不存在");
        }
        if (existing.voidedAt != null || existing.status !== "draft") {
          throw new ConflictException("只有草稿状态的业主主合同可以编辑");
        }
        if (existing.recordedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原登记人可以编辑业主主合同草稿");
        }
        const resolved = resolveOwnerContractMutationFields(existing, input);
        let fileContentSha256Snapshot = existing.fileContentSha256Snapshot;
        let documentVersion = existing.documentVersion;
        if (resolved.fileId !== existing.fileId) {
          const conflictingFile = await tx.projectOwnerContract.findFirst({
            where: {
              id: { not: existing.id },
              fileId: resolved.fileId,
              voidedAt: null,
              status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
            },
            select: { id: true }
          });
          if (conflictingFile) {
            throw new ConflictException("该业主主合同文件已绑定到其他有效或待确认记录");
          }
          fileContentSha256Snapshot = await validateReplacementFile(
            tx,
            resolved.fileId,
            actorUserId,
            "业主主合同"
          );
          documentVersion = existing.documentVersion + 1;
        }
        const updated = await tx.projectOwnerContract.update({
          where: { id: existing.id },
          data: {
            ownerName: resolved.ownerName,
            contractName: resolved.contractName,
            contractCode: resolved.contractCode,
            signedAt: resolved.signedAt,
            amountNature: resolved.amountNature,
            amountCents: resolved.amountCents,
            estimatedAmountCents: resolved.estimatedAmountCents,
            taxRateBps: resolved.taxRateBps,
            pricingMethod: resolved.pricingMethod,
            paymentTermsSummary: resolved.paymentTermsSummary,
            retentionSummary: resolved.retentionSummary,
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract.draft_update",
          businessType: "project_owner_contract",
          businessId: existing.id,
          metadata: {
            projectId,
            ownerContractId: existing.id,
            contractCode: resolved.contractCode,
            amountNature: resolved.amountNature,
            amountCents: resolved.amountCents === null ? null : moneyCentsToApi(resolved.amountCents),
            estimatedAmountCents:
              resolved.estimatedAmountCents === null ? null : moneyCentsToApi(resolved.estimatedAmountCents),
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        return toOwnerContractReadModel(updated);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("业主主合同编号或文件已被占用");
      }
      throw error;
    }
  }

  async resubmitOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: ResubmitProjectOwnerContractDto = {}
  ) {
    let queuedDutyNotice = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        await lockOwnerContractRow(tx, projectId, ownerContractId);
        if (typeof tx.project?.findUnique === "function") {
          const project = await tx.project.findUnique({
            where: { id: projectId },
            select: { id: true, isActive: true }
          });
          if (!project || !project.isActive) {
            throw new BadRequestException("项目不存在或已停用，不能重新提交业主主合同");
          }
        }
        const existing = await tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId }
        });
        if (!existing) {
          throw new NotFoundException("业主主合同不存在");
        }
        if (
          existing.voidedAt != null ||
          !["draft", "returned", "withdrawn"].includes(existing.status)
        ) {
          throw new ConflictException("当前业主主合同状态不可重新提交");
        }
        if (existing.recordedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原登记人可以重新提交业主主合同");
        }
        const resolved = resolveOwnerContractMutationFields(existing, input);
        let fileContentSha256Snapshot = existing.fileContentSha256Snapshot;
        let documentVersion = existing.documentVersion;
        if (resolved.fileId !== existing.fileId) {
          fileContentSha256Snapshot = await validateReplacementFile(
            tx,
            resolved.fileId,
            actorUserId,
            "业主主合同"
          );
          documentVersion = existing.documentVersion + 1;
        }
        const conflictingCode = await tx.projectOwnerContract.findFirst({
          where: {
            id: { not: existing.id },
            projectId,
            contractCode: resolved.contractCode,
            voidedAt: null,
            status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
          },
          select: { id: true }
        });
        if (conflictingCode) {
          throw new ConflictException("业主主合同编号已存在，请修改后再重新提交");
        }
        const conflictingFile = await tx.projectOwnerContract.findFirst({
          where: {
            id: { not: existing.id },
            fileId: resolved.fileId,
            voidedAt: null,
            status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
          },
          select: { id: true }
        });
        if (conflictingFile) {
          throw new ConflictException("该业主主合同文件已绑定到其他有效或待确认记录");
        }
        const updated = await tx.projectOwnerContract.update({
          where: { id: existing.id },
          data: {
            status: "pending_confirm",
            ownerName: resolved.ownerName,
            contractName: resolved.contractName,
            contractCode: resolved.contractCode,
            signedAt: resolved.signedAt,
            amountNature: resolved.amountNature,
            amountCents: resolved.amountCents,
            estimatedAmountCents: resolved.estimatedAmountCents,
            taxRateBps: resolved.taxRateBps,
            pricingMethod: resolved.pricingMethod,
            paymentTermsSummary: resolved.paymentTermsSummary,
            retentionSummary: resolved.retentionSummary,
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot,
            confirmedByUserId: null,
            confirmedAt: null,
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawReason: null,
            withdrawnByUserId: null,
            withdrawnAt: null
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract.resubmit",
          businessType: "project_owner_contract",
          businessId: existing.id,
          metadata: {
            projectId,
            ownerContractId: existing.id,
            previousStatus: existing.status,
            nextStatus: "pending_confirm",
            contractCode: resolved.contractCode,
            amountNature: resolved.amountNature,
            amountCents: resolved.amountCents === null ? null : moneyCentsToApi(resolved.amountCents),
            estimatedAmountCents:
              resolved.estimatedAmountCents === null ? null : moneyCentsToApi(resolved.estimatedAmountCents),
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        if (this.independentNotifications) {
          const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
            projectId,
            scope: "global_or_project"
          });
          if (directorIds.length) {
            queuedDutyNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "owner_contract",
              businessId: existing.id,
              recipientUserIds: directorIds,
              actorUserId,
              eventKey: `resubmit:${updated.updatedAt instanceof Date ? updated.updatedAt.toISOString() : new Date().toISOString()}`,
              stage: "confirm"
            });
          }
        }
        return toOwnerContractReadModel(updated);
      });
      if (queuedDutyNotice && this.independentNotifications) {
        void this.independentNotifications.afterCommit();
      }
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("当前项目已存在相同的业主主合同编号或文件");
      }
      throw error;
    }
  }

  async abandonOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: AbandonProjectOwnerContractDto = {}
  ) {
    const reason = optionalTrimmed(input?.reason) ?? null;
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractRow(tx, projectId, ownerContractId);
      const existing = await tx.projectOwnerContract.findFirst({
        where: { id: ownerContractId, projectId }
      });
      if (!existing) {
        throw new NotFoundException("业主主合同不存在");
      }
      if (
        existing.voidedAt != null ||
        !["draft", "returned", "withdrawn"].includes(existing.status)
      ) {
        throw new ConflictException("当前业主主合同状态不可放弃，仅草稿、已退回或已撤回状态可放弃");
      }
      if (existing.recordedByUserId !== actorUserId) {
        throw new ForbiddenException("只有原登记人可以放弃业主主合同草稿");
      }
      const now = new Date();
      const updated = await tx.projectOwnerContract.update({
        where: { id: existing.id },
        data: {
          status: "abandoned",
          confirmedByUserId: null,
          confirmedAt: null
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract.abandon",
        businessType: "project_owner_contract",
        businessId: existing.id,
        metadata: {
          projectId,
          ownerContractId: existing.id,
          previousStatus: existing.status,
          nextStatus: "abandoned",
          reason,
          abandonedAt: now.toISOString()
        }
      });
      return toOwnerContractReadModel(updated);
    });
  }

  async voidOwnerContract(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: VoidProjectOwnerContractDto
  ) {
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
    const reason = requiredTrimmed(input.reason, "请填写作废原因");
    if (!this.auth) {
      throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
    }
    if (typeof (this.prisma as unknown as { projectOwnerContract?: { findFirst?: unknown } })?.projectOwnerContract?.findFirst === "function") {
      const target = await this.prisma.projectOwnerContract.findFirst({
        where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        select: { id: true }
      });
      if (!target) {
        throw new BadRequestException("只有已生效的业主主合同可以受控作废");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      const now = new Date();
      const target = await tx.projectOwnerContract.findFirst?.({
        where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        select: { id: true }
      });
      if (target === null) {
        throw new BadRequestException("只有已生效的业主主合同可以受控作废");
      }
      await assertPasswordInTx(tx);
      const updated = await tx.projectOwnerContract.updateMany({
        where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        data: {
          status: "voided",
          voidedAt: now,
          voidedByUserId: actorUserId,
          voidReason: reason
        }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("只有已生效的业主主合同可以受控作废");
      }
      let cascadedNonTerminalSupplementCount = 0;
      if (typeof tx.projectOwnerContractSupplement?.updateMany === "function") {
        const cascaded = await tx.projectOwnerContractSupplement.updateMany({
          where: {
            ownerContractId,
            projectId,
            voidedAt: null,
            status: { in: ["draft", "pending_confirm", "returned", "withdrawn"] }
          },
          data: {
            status: "voided",
            voidedAt: now,
            voidedByUserId: actorUserId,
            voidReason: "所属业主主合同已作废，关联未终态补充协议同步作废"
          }
        });
        cascadedNonTerminalSupplementCount = cascaded.count;
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract.void",
        businessType: "project_owner_contract",
        businessId: ownerContractId,
        metadata: {
          projectId,
          ownerContractId,
          reason,
          voidedAt: now.toISOString(),
          cascadedNonTerminalSupplementCount
        }
      });
      return tx.projectOwnerContract.findUniqueOrThrow({ where: { id: ownerContractId } });
    });
  }

  async recordSupplement(
    projectId: string,
    ownerContractId: string,
    actorUserId: string,
    input: RecordProjectOwnerContractSupplementDto
  ) {
    const supplementCode = requiredTrimmed(input.supplementCode, "请填写补充协议编号");
    const supplementName = requiredTrimmed(input.supplementName, "请填写补充协议名称");
    const signedAt = parseDateInput(input.signedAt, "补充协议签订日期不正确");
    const changeDirection = input.changeDirection;
    if (!["increase", "decrease", "unchanged"].includes(changeDirection)) {
      throw new BadRequestException("补充协议金额变更方向不正确");
    }
    const amountDeltaCents =
      changeDirection === "unchanged"
        ? 0n
        : normalizePositiveCents(input.amountDeltaCents, "增项或减项补充协议的调整金额必须大于零");
    const summary = requiredTrimmed(input.summary, "请填写补充协议变更说明");
    const fileId = requiredTrimmed(input.fileId, "请上传已签补充协议扫描件");

    const confirmImmediately = input.confirmImmediately === true;
    const immediatePassword = confirmImmediately
      ? requiredTrimmed(input.confirmationPassword, "主管自录自认必须输入当前登录密码")
      : undefined;
    const immediateSelfConfirmReason = confirmImmediately
      ? requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明")
      : undefined;
    if (confirmImmediately) {
      if (!this.auth) {
        throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
      }
      if (typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function") {
        const roles = await loadActorRoleKeys(this.prisma as unknown as Prisma.TransactionClient, actorUserId, projectId);
        if (!roles.includes("contract_staff") && !roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同专员或合同部主管可以登记业主主合同补充协议");
        }
        if (!roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同部主管可以保存并立即自确认业主主合同补充协议");
        }
      }
      if (typeof (this.prisma as unknown as { projectOwnerContract?: { findFirst?: unknown } })?.projectOwnerContract?.findFirst === "function") {
        const ownerContract = await this.prisma.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
        });
        if (!ownerContract) {
          throw new BadRequestException("只有已生效的业主主合同才能登记补充协议");
        }
      }
    }
    const assertPasswordInTx = confirmImmediately
      ? typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth!, actorUserId, immediatePassword!)
        : (await this.auth!.confirmPassword(actorUserId, immediatePassword!), async () => undefined)
      : null;

    let queuedDutyNotice = false;
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        const roles = await loadActorRoleKeys(tx, actorUserId, projectId);
        if (!roles.includes("contract_staff") && !roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同专员或合同部主管可以登记业主主合同补充协议");
        }
        if (confirmImmediately && !roles.includes("contract_director")) {
          throw new ForbiddenException("只有合同部主管可以保存并立即自确认业主主合同补充协议");
        }
        const recordedByRoleKey = roles.includes("contract_director")
          ? "contract_director"
          : "contract_staff";

        const ownerContract = await tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
        });
        if (!ownerContract) {
          throw new BadRequestException("只有已生效的业主主合同才能登记补充协议");
        }
        if (assertPasswordInTx) {
          await assertPasswordInTx(tx);
        }

        const file = await tx.fileObject.findUnique({
          where: { id: fileId },
          select: { id: true, uploadedByUserId: true, storageStatus: true, contentSha256: true }
        });
        if (!file) {
          throw new NotFoundException("补充协议文件不存在，请重新上传");
        }
        if (file.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("只能使用本人上传的补充协议文件");
        }
        if (file.storageStatus !== "active" || !file.contentSha256) {
          throw new BadRequestException("补充协议文件尚未完成摘要校验，不能登记");
        }

        if (changeDirection === "decrease") {
          await assertDecreaseNotBelowZero(tx, ownerContract, amountDeltaCents);
        }

        const supplement = await tx.projectOwnerContractSupplement.create({
          data: {
            projectId,
            ownerContractId,
            supplementCode,
            supplementName,
            signedAt,
            changeDirection,
            amountDeltaCents,
            summary,
            fileId,
            documentVersion: 1,
            fileContentSha256Snapshot: file.contentSha256,
            recordedByUserId: actorUserId,
            recordedByRoleKey,
            status: "pending_confirm"
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract_supplement.record",
          businessType: "project_owner_contract_supplement",
          businessId: supplement.id,
          metadata: {
            projectId,
            ownerContractId,
            supplementId: supplement.id,
            supplementCode,
            changeDirection,
            amountDeltaCents: amountDeltaCents.toString(),
            recordedByRoleKey
          }
        });

        if (!confirmImmediately && this.independentNotifications) {
          const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
            projectId,
            scope: "global_or_project"
          });
          if (directorIds.length) {
            queuedDutyNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "owner_contract_supplement",
              businessId: supplement.id,
              recipientUserIds: directorIds,
              actorUserId,
              eventKey: `record:${supplement.id}`,
              stage: "confirm"
            });
          }
        }

        return supplement;
      });

      if (confirmImmediately && created.status === "pending_confirm") {
        try {
          return await this.confirmSupplement(projectId, ownerContractId, created.id, actorUserId, {
            confirmationPassword: immediatePassword!,
            selfConfirmReason: immediateSelfConfirmReason!
          });
        } catch (confirmError) {
          if (this.independentNotifications) {
            try {
              const directorIds = await loadActiveRoleHolderUserIds(
                this.prisma as unknown as Prisma.TransactionClient,
                ["contract_director"],
                { projectId, scope: "global_or_project" }
              );
              if (directorIds.length) {
                const queued = await this.independentNotifications.queueDuty(
                  this.prisma as unknown as Prisma.TransactionClient,
                  {
                    domain: "seal_archive",
                    reviewKind: "owner_contract_supplement",
                    businessId: created.id,
                    recipientUserIds: directorIds,
                    actorUserId,
                    eventKey: `record:${created.id}`,
                    stage: "confirm"
                  }
                );
                if (queued) {
                  void this.independentNotifications.afterCommit();
                }
              }
            } catch {
              // 兜底补发待确认通知失败不影响原自确认异常透传
            }
          }
          throw confirmError;
        }
      }
      if (queuedDutyNotice && this.independentNotifications) {
        void this.independentNotifications.afterCommit();
      }
      return toSupplementReadModel(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("该业主主合同补充协议编号或文件已登记");
      }
      throw error;
    }
  }

  async confirmSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: ConfirmProjectOwnerContractDto
  ) {
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
    if (!this.auth) {
      throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
    }
    if (
      typeof (this.prisma as unknown as { projectOwnerContract?: { findFirst?: unknown } })?.projectOwnerContract?.findFirst === "function" &&
      typeof (this.prisma as unknown as { projectOwnerContractSupplement?: { findFirst?: unknown } })?.projectOwnerContractSupplement?.findFirst === "function"
    ) {
      const [ownerContract, supplement] = await Promise.all([
        this.prisma.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
        }),
        this.prisma.projectOwnerContractSupplement.findFirst({
          where: { id: supplementId, ownerContractId, projectId, status: "pending_confirm", voidedAt: null }
        })
      ]);
      if (!ownerContract) {
        throw new BadRequestException("对应业主主合同未生效或已作废，不能确认补充协议");
      }
      if (!supplement) {
        throw new BadRequestException("当前补充协议状态不可确认");
      }
      if (supplement.recordedByUserId === actorUserId) {
        requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
      const [ownerContract, supplement] = await Promise.all([
        tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
        }),
        tx.projectOwnerContractSupplement.findFirst({
          where: { id: supplementId, ownerContractId, projectId, status: "pending_confirm", voidedAt: null }
        })
      ]);
      if (!ownerContract) {
        throw new BadRequestException("对应业主主合同未生效或已作废，不能确认补充协议");
      }
      if (!supplement) {
        throw new BadRequestException("当前补充协议状态不可确认");
      }
      if (supplement.changeDirection === "decrease") {
        await assertDecreaseNotBelowZero(tx, ownerContract, supplement.amountDeltaCents);
      }

      const isSelfConfirm = supplement.recordedByUserId === actorUserId;
      const selfConfirmReason = isSelfConfirm
        ? requiredTrimmed(input.selfConfirmReason, "合同部主管自录自认必须填写自确认说明")
        : null;
      await assertPasswordInTx(tx);
      const now = new Date();

      const updated = await tx.projectOwnerContractSupplement.update({
        where: { id: supplement.id },
        data: {
          status: "effective",
          confirmedByUserId: actorUserId,
          confirmedAt: now,
          ...(isSelfConfirm ? { selfConfirmed: true, selfConfirmReason } : {})
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract_supplement.confirm",
        businessType: "project_owner_contract_supplement",
        businessId: updated.id,
        metadata: {
          projectId,
          ownerContractId,
          supplementId: updated.id,
          changeDirection: updated.changeDirection,
          amountDeltaCents: updated.amountDeltaCents.toString(),
          confirmedAt: now.toISOString(),
          ...(isSelfConfirm ? { selfConfirmed: true, selfConfirmReason, auditTag: "主管自录自认" } : {})
        }
      });

      return toSupplementReadModel(updated);
    });
  }

  async returnSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: ReturnProjectOwnerContractDto
  ) {
    const reason = requiredTrimmed(input.reason, "请填写退回原因");
    let queuedRejectionNotice = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
      const now = new Date();
      const updated = await tx.projectOwnerContractSupplement.updateMany({
        where: { id: supplementId, ownerContractId, projectId, status: "pending_confirm", voidedAt: null },
        data: {
          status: "returned",
          returnReason: reason,
          returnedByUserId: actorUserId,
          returnedAt: now
        }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("当前补充协议状态不可退回");
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract_supplement.return",
        businessType: "project_owner_contract_supplement",
        businessId: supplementId,
        metadata: { projectId, ownerContractId, supplementId, reason }
      });
      const row = await tx.projectOwnerContractSupplement.findUniqueOrThrow({ where: { id: supplementId } });
      if (this.independentNotifications) {
        queuedRejectionNotice = await this.independentNotifications.queueRejection(tx, {
          domain: "contract",
          reviewKind: "owner_contract_supplement",
          businessId: supplementId,
          recipientUserId: row.recordedByUserId,
          actorUserId,
          eventKey: `return:${now.toISOString()}`
        });
      }
      return toSupplementReadModel(row);
    });
    if (queuedRejectionNotice && this.independentNotifications) {
      void this.independentNotifications.afterCommit();
    }
    return result;
  }

  async withdrawSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: WithdrawProjectOwnerContractDto = {}
  ) {
    const reason = optionalTrimmed(input?.reason) ?? null;
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
      const existing = await tx.projectOwnerContractSupplement.findFirst({
        where: { id: supplementId, ownerContractId, projectId }
      });
      if (!existing) {
        throw new NotFoundException("业主主合同补充协议不存在");
      }
      if (existing.voidedAt != null || existing.status !== "pending_confirm") {
        throw new ConflictException("当前补充协议状态不可撤回，仅待确认状态可撤回");
      }
      if (existing.recordedByUserId !== actorUserId) {
        throw new ForbiddenException("只有原登记人可以撤回待确认的补充协议");
      }
      const now = new Date();
      const updated = await tx.projectOwnerContractSupplement.update({
        where: { id: supplementId },
        data: {
          status: "draft",
          withdrawnByUserId: actorUserId,
          withdrawnAt: now,
          withdrawReason: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract_supplement.withdraw",
        businessType: "project_owner_contract_supplement",
        businessId: supplementId,
        metadata: {
          projectId,
          ownerContractId,
          supplementId,
          previousStatus: existing.status,
          nextStatus: "draft",
          reason,
          withdrawnAt: now.toISOString()
        }
      });
      return toSupplementReadModel(updated);
    });
  }

  async updateSupplementDraft(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: UpdateProjectOwnerContractSupplementDraftDto
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
        const existing = await tx.projectOwnerContractSupplement.findFirst({
          where: { id: supplementId, ownerContractId, projectId }
        });
        if (!existing) {
          throw new NotFoundException("业主主合同补充协议不存在");
        }
        if (existing.voidedAt != null || existing.status !== "draft") {
          throw new ConflictException("只有草稿状态的补充协议可以编辑");
        }
        if (existing.recordedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原登记人可以编辑补充协议草稿");
        }
        const resolved = resolveSupplementMutationFields(existing, input);
        if (resolved.changeDirection === "decrease") {
          const ownerContract = await tx.projectOwnerContract.findFirst({
            where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
          });
          if (ownerContract) {
            await assertDecreaseNotBelowZero(tx, ownerContract, resolved.amountDeltaCents);
          }
        }
        let fileContentSha256Snapshot = existing.fileContentSha256Snapshot;
        let documentVersion = existing.documentVersion;
        if (resolved.fileId !== existing.fileId) {
          const conflictingFile = await tx.projectOwnerContractSupplement.findFirst({
            where: {
              id: { not: existing.id },
              fileId: resolved.fileId,
              voidedAt: null,
              status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
            },
            select: { id: true }
          });
          if (conflictingFile) {
            throw new ConflictException("该补充协议文件已绑定到其他有效或待确认记录");
          }
          fileContentSha256Snapshot = await validateReplacementFile(
            tx,
            resolved.fileId,
            actorUserId,
            "补充协议"
          );
          documentVersion = existing.documentVersion + 1;
        }
        const updated = await tx.projectOwnerContractSupplement.update({
          where: { id: existing.id },
          data: {
            supplementCode: resolved.supplementCode,
            supplementName: resolved.supplementName,
            signedAt: resolved.signedAt,
            changeDirection: resolved.changeDirection,
            amountDeltaCents: resolved.amountDeltaCents,
            summary: resolved.summary,
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract_supplement.draft_update",
          businessType: "project_owner_contract_supplement",
          businessId: existing.id,
          metadata: {
            projectId,
            ownerContractId,
            supplementId: existing.id,
            supplementCode: resolved.supplementCode,
            changeDirection: resolved.changeDirection,
            amountDeltaCents: resolved.amountDeltaCents.toString(),
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        return toSupplementReadModel(updated);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("该业主主合同补充协议编号或文件已占用");
      }
      throw error;
    }
  }

  async resubmitSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: ResubmitProjectOwnerContractSupplementDto = {}
  ) {
    let queuedDutyNotice = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await lockMasterDataRow(tx, "Project", projectId);
        await lockOwnerContractRow(tx, projectId, ownerContractId);
        await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
        const existing = await tx.projectOwnerContractSupplement.findFirst({
          where: { id: supplementId, ownerContractId, projectId }
        });
        if (!existing) {
          throw new NotFoundException("业主主合同补充协议不存在");
        }
        if (
          existing.voidedAt != null ||
          !["draft", "returned", "withdrawn"].includes(existing.status)
        ) {
          throw new ConflictException("当前补充协议状态不可重新提交");
        }
        if (existing.recordedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原登记人可以重新提交补充协议");
        }
        const ownerContract = await tx.projectOwnerContract.findFirst({
          where: { id: ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null }
        });
        if (!ownerContract) {
          throw new ConflictException("对应业主主合同未生效或已作废，不能重新提交补充协议");
        }
        const resolved = resolveSupplementMutationFields(existing, input);
        if (resolved.changeDirection === "decrease") {
          await assertDecreaseNotBelowZero(tx, ownerContract, resolved.amountDeltaCents);
        }
        let fileContentSha256Snapshot = existing.fileContentSha256Snapshot;
        let documentVersion = existing.documentVersion;
        if (resolved.fileId !== existing.fileId) {
          fileContentSha256Snapshot = await validateReplacementFile(
            tx,
            resolved.fileId,
            actorUserId,
            "补充协议"
          );
          documentVersion = existing.documentVersion + 1;
        }
        const conflictingCode = await tx.projectOwnerContractSupplement.findFirst({
          where: {
            id: { not: existing.id },
            ownerContractId,
            supplementCode: resolved.supplementCode,
            voidedAt: null,
            status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
          },
          select: { id: true }
        });
        if (conflictingCode) {
          throw new ConflictException("补充协议编号已存在，请修改后再重新提交");
        }
        const conflictingFile = await tx.projectOwnerContractSupplement.findFirst({
          where: {
            id: { not: existing.id },
            fileId: resolved.fileId,
            voidedAt: null,
            status: { in: [...ACTIVE_OR_PENDING_OWNER_CONTRACT_STATUSES] }
          },
          select: { id: true }
        });
        if (conflictingFile) {
          throw new ConflictException("该补充协议文件已绑定到其他有效或待确认记录");
        }
        const updated = await tx.projectOwnerContractSupplement.update({
          where: { id: existing.id },
          data: {
            status: "pending_confirm",
            supplementCode: resolved.supplementCode,
            supplementName: resolved.supplementName,
            signedAt: resolved.signedAt,
            changeDirection: resolved.changeDirection,
            amountDeltaCents: resolved.amountDeltaCents,
            summary: resolved.summary,
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot,
            confirmedByUserId: null,
            confirmedAt: null,
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawReason: null,
            withdrawnByUserId: null,
            withdrawnAt: null
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project.owner_contract_supplement.resubmit",
          businessType: "project_owner_contract_supplement",
          businessId: existing.id,
          metadata: {
            projectId,
            ownerContractId,
            supplementId: existing.id,
            previousStatus: existing.status,
            nextStatus: "pending_confirm",
            supplementCode: resolved.supplementCode,
            changeDirection: resolved.changeDirection,
            amountDeltaCents: resolved.amountDeltaCents.toString(),
            fileId: resolved.fileId,
            documentVersion,
            fileContentSha256Snapshot
          }
        });
        if (this.independentNotifications) {
          const directorIds = await loadActiveRoleHolderUserIds(tx, ["contract_director"], {
            projectId,
            scope: "global_or_project"
          });
          if (directorIds.length) {
            queuedDutyNotice = await this.independentNotifications.queueDuty(tx, {
              domain: "seal_archive",
              reviewKind: "owner_contract_supplement",
              businessId: existing.id,
              recipientUserIds: directorIds,
              actorUserId,
              eventKey: `resubmit:${updated.updatedAt instanceof Date ? updated.updatedAt.toISOString() : new Date().toISOString()}`,
              stage: "confirm"
            });
          }
        }
        return toSupplementReadModel(updated);
      });
      if (queuedDutyNotice && this.independentNotifications) {
        void this.independentNotifications.afterCommit();
      }
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("该业主主合同补充协议编号或文件已登记");
      }
      throw error;
    }
  }

  async abandonSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: AbandonProjectOwnerContractDto = {}
  ) {
    const reason = optionalTrimmed(input?.reason) ?? null;
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      await lockOwnerContractSupplementRow(tx, projectId, ownerContractId, supplementId);
      const existing = await tx.projectOwnerContractSupplement.findFirst({
        where: { id: supplementId, ownerContractId, projectId }
      });
      if (!existing) {
        throw new NotFoundException("业主主合同补充协议不存在");
      }
      if (
        existing.voidedAt != null ||
        !["draft", "returned", "withdrawn"].includes(existing.status)
      ) {
        throw new ConflictException("当前补充协议状态不可放弃，仅草稿、已退回或已撤回状态可放弃");
      }
      if (existing.recordedByUserId !== actorUserId) {
        throw new ForbiddenException("只有原登记人可以放弃补充协议草稿");
      }
      const now = new Date();
      const updated = await tx.projectOwnerContractSupplement.update({
        where: { id: existing.id },
        data: {
          status: "abandoned",
          confirmedByUserId: null,
          confirmedAt: null
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract_supplement.abandon",
        businessType: "project_owner_contract_supplement",
        businessId: existing.id,
        metadata: {
          projectId,
          ownerContractId,
          supplementId: existing.id,
          previousStatus: existing.status,
          nextStatus: "abandoned",
          reason,
          abandonedAt: now.toISOString()
        }
      });
      return toSupplementReadModel(updated);
    });
  }

  async voidSupplement(
    projectId: string,
    ownerContractId: string,
    supplementId: string,
    actorUserId: string,
    input: VoidProjectOwnerContractDto
  ) {
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "请输入当前登录密码");
    const reason = requiredTrimmed(input.reason, "请填写作废原因");
    if (!this.auth) {
      throw new InternalServerErrorException("登录密码校验服务不可用，请稍后重试");
    }
    if (typeof (this.prisma as unknown as { projectOwnerContractSupplement?: { findFirst?: unknown } })?.projectOwnerContractSupplement?.findFirst === "function") {
      const target = await this.prisma.projectOwnerContractSupplement.findFirst({
        where: { id: supplementId, ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        select: { id: true }
      });
      if (!target) {
        throw new BadRequestException("只有已生效的补充协议可以受控作废");
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);
    return this.prisma.$transaction(async (tx) => {
      await lockMasterDataRow(tx, "Project", projectId);
      const target = await tx.projectOwnerContractSupplement.findFirst?.({
        where: { id: supplementId, ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        select: { id: true, changeDirection: true, amountDeltaCents: true }
      });
      if (target === null) {
        throw new BadRequestException("只有已生效的补充协议可以受控作废");
      }
      if (target?.changeDirection === "increase") {
        const ownerContract = await tx.projectOwnerContract.findFirst?.({
          where: { id: ownerContractId, projectId },
          select: { id: true, amountNature: true, amountCents: true, estimatedAmountCents: true }
        });
        if (ownerContract) {
          await assertVoidIncreaseNotBelowZero(tx, ownerContract, supplementId);
        }
      }
      await assertPasswordInTx(tx);
      const now = new Date();
      const updated = await tx.projectOwnerContractSupplement.updateMany({
        where: { id: supplementId, ownerContractId, projectId, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
        data: {
          status: "voided",
          voidedAt: now,
          voidedByUserId: actorUserId,
          voidReason: reason
        }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("只有已生效的补充协议可以受控作废");
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project.owner_contract_supplement.void",
        businessType: "project_owner_contract_supplement",
        businessId: supplementId,
        metadata: { projectId, ownerContractId, supplementId, reason }
      });
      const row = await tx.projectOwnerContractSupplement.findUniqueOrThrow({ where: { id: supplementId } });
      return toSupplementReadModel(row);
    });
  }
}

async function assertDecreaseNotBelowZero(
  tx: Prisma.TransactionClient,
  ownerContract: { id: string; amountNature: string; amountCents: bigint | null; estimatedAmountCents: bigint | null },
  decreaseCents: bigint
) {
  const base =
    ownerContract.amountNature === "fixed"
      ? ownerContract.amountCents
      : ownerContract.estimatedAmountCents;
  if (base === null) return;
  const existing = await tx.projectOwnerContractSupplement.findMany({
    where: { ownerContractId: ownerContract.id, status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] }, voidedAt: null },
    select: { changeDirection: true, amountDeltaCents: true }
  });
  let current = base;
  for (const item of existing) {
    if (item.changeDirection === "increase") current += item.amountDeltaCents;
    else if (item.changeDirection === "decrease") current -= item.amountDeltaCents;
  }
  if (current - decreaseCents < 0n) {
    throw new BadRequestException("本次减项金额超过业主主合同当前有效金额，请核对后再提交");
  }
}

async function assertVoidIncreaseNotBelowZero(
  tx: Prisma.TransactionClient,
  ownerContract: { id: string; amountNature: string; amountCents: bigint | null; estimatedAmountCents: bigint | null },
  voidingSupplementId: string
) {
  const base =
    ownerContract.amountNature === "fixed"
      ? ownerContract.amountCents
      : ownerContract.estimatedAmountCents;
  if (base === null) return;
  const remainingSupplements = await tx.projectOwnerContractSupplement.findMany({
    where: {
      ownerContractId: ownerContract.id,
      id: { not: voidingSupplementId },
      status: { in: [...EFFECTIVE_OWNER_CONTRACT_STATUSES] },
      voidedAt: null
    },
    select: { changeDirection: true, amountDeltaCents: true }
  });
  let netAfterVoid = base;
  for (const item of remainingSupplements) {
    if (item.changeDirection === "increase") netAfterVoid += item.amountDeltaCents;
    else if (item.changeDirection === "decrease") netAfterVoid -= item.amountDeltaCents;
  }
  if (netAfterVoid < 0n) {
    throw new BadRequestException(
      "作废该增项补充协议后业主主合同有效金额将为负数，请先处理对应减项补充协议"
    );
  }
}

async function loadActorRoleScopes(
  tx: Pick<Prisma.TransactionClient, "userPosition" | "projectMember" | "position">,
  actorUserId: string,
  projectId: string
): Promise<{ globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[]; effectiveRoleKeys: RoleKey[] }> {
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
  const positionKeyById = new Map(positions.map((item) => [item.id, item.key as RoleKey]));
  const globalRoleKeys = [
    ...new Set(
      globalPositions
        .map((item) => positionKeyById.get(item.positionId))
        .filter((role): role is RoleKey => Boolean(role))
    )
  ];
  const projectRoleKeys = [
    ...new Set([
      ...projectPositions
        .map((item) => positionKeyById.get(item.positionId))
        .filter((role): role is RoleKey => Boolean(role)),
      ...projectMembers.map((item) => item.positionKey as RoleKey)
    ])
  ];
  return {
    globalRoleKeys,
    projectRoleKeys,
    effectiveRoleKeys: resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys)
  };
}

async function loadActorRoleKeys(
  tx: Pick<Prisma.TransactionClient, "userPosition" | "projectMember" | "position">,
  actorUserId: string,
  projectId: string
): Promise<RoleKey[]> {
  return (await loadActorRoleScopes(tx, actorUserId, projectId)).effectiveRoleKeys;
}

function collectUserIds(
  contracts: Array<{ recordedByUserId: string; confirmedByUserId: string | null; returnedByUserId?: string | null; voidedByUserId?: string | null }>,
  supplements: Array<{ recordedByUserId: string; confirmedByUserId: string | null; returnedByUserId?: string | null; voidedByUserId?: string | null }>
) {
  const ids = new Set<string>();
  for (const row of [...contracts, ...supplements]) {
    ids.add(row.recordedByUserId);
    if (row.confirmedByUserId) ids.add(row.confirmedByUserId);
    if (row.returnedByUserId) ids.add(row.returnedByUserId);
    if (row.voidedByUserId) ids.add(row.voidedByUserId);
  }
  return Array.from(ids);
}

async function loadOwnerContractFileMetaMap(
  client: { fileObject?: Pick<Prisma.TransactionClient["fileObject"], "findMany"> },
  contracts: Array<{ fileId: string }>,
  supplements: Array<{ fileId: string }>
): Promise<Map<string, { originalName: string; mimeType: string }>> {
  const fileIds = [...new Set([...contracts, ...supplements].map((row) => row.fileId).filter(Boolean))];
  if (!fileIds.length || typeof client.fileObject?.findMany !== "function") {
    return new Map();
  }
  const files = await client.fileObject.findMany({
    where: { id: { in: fileIds } },
    select: { id: true, originalName: true, mimeType: true }
  });
  return new Map(files.map((file) => [file.id, { originalName: file.originalName, mimeType: file.mimeType }]));
}

function groupByOwnerContract<T extends { ownerContractId: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    map.set(row.ownerContractId, [...(map.get(row.ownerContractId) ?? []), row]);
  }
  return map;
}

function formatOwnerContractItem(
  contract: {
    id: string;
    projectId: string;
    ownerName: string;
    contractName: string;
    contractCode: string;
    signedAt: Date;
    amountNature: string;
    amountCents: bigint | null;
    estimatedAmountCents: bigint | null;
    taxRateBps: number;
    pricingMethod: string;
    paymentTermsSummary: string;
    retentionSummary: string;
    affiliateAssignmentId: string | null;
    affiliateBusinessPartyVersionId: string | null;
    affiliateNameSnapshot: string | null;
    affiliateCreditCodeSnapshot: string | null;
    generalContractorCompanyEntityId?: string | null;
    generalContractorCompanyEntityVersionId?: string | null;
    generalContractorNameSnapshot?: string | null;
    generalContractorCreditCodeSnapshot?: string | null;
    fileId: string;
    documentVersion: number;
    fileContentSha256Snapshot: string | null;
    recordedByUserId: string;
    recordedByRoleKey: string | null;
    confirmedByUserId: string | null;
    confirmedAt: Date | null;
    selfConfirmed: boolean;
    selfConfirmReason: string | null;
    status: string;
    returnReason: string | null;
    returnedByUserId: string | null;
    returnedAt: Date | null;
    withdrawnByUserId: string | null;
    withdrawnAt: Date | null;
    withdrawReason: string | null;
    voidedAt: Date | null;
    voidedByUserId: string | null;
    voidReason: string | null;
    createdAt: Date;
    updatedAt: Date;
  },
  supplements: Array<{
    id: string;
    projectId: string;
    ownerContractId: string;
    supplementCode: string;
    supplementName: string;
    signedAt: Date;
    changeDirection: string;
    amountDeltaCents: bigint;
    summary: string;
    fileId: string;
    documentVersion: number;
    fileContentSha256Snapshot: string;
    recordedByUserId: string;
    recordedByRoleKey: string;
    status: string;
    confirmedByUserId: string | null;
    confirmedAt: Date | null;
    selfConfirmed: boolean;
    selfConfirmReason: string | null;
    returnReason: string | null;
    returnedByUserId: string | null;
    returnedAt: Date | null;
    withdrawnByUserId: string | null;
    withdrawnAt: Date | null;
    withdrawReason: string | null;
    voidedAt: Date | null;
    voidedByUserId: string | null;
    voidReason: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>,
  userNameById: Map<string, string>,
  actorUserId: string,
  canRecord: boolean,
  canConfirm: boolean,
  projectName: string,
  summaryOnly = false,
  fileMetaById?: ReadonlyMap<string, { originalName: string; mimeType: string }>
) {
  let supplementDeltaCents = 0n;
  for (const s of supplements) {
    if (!isEffectiveOwnerContractStatus(s.status) || s.voidedAt) continue;
    if (s.changeDirection === "increase") supplementDeltaCents += s.amountDeltaCents;
    else if (s.changeDirection === "decrease") supplementDeltaCents -= s.amountDeltaCents;
  }
  const baseAmount =
    contract.amountNature === "fixed" ? contract.amountCents : contract.estimatedAmountCents;
  const effectiveAmountCents =
    baseAmount !== null ? (baseAmount + supplementDeltaCents > 0n ? baseAmount + supplementDeltaCents : 0n) : null;

  const availableActions: string[] = [];
  if (!summaryOnly) {
    if (contract.status === "pending_confirm" && !contract.voidedAt) {
      if (canConfirm) availableActions.push("confirm", "return");
      if (canRecord && contract.recordedByUserId === actorUserId) availableActions.push("withdraw");
    } else if (contract.status === "draft" && !contract.voidedAt) {
      if (canRecord && contract.recordedByUserId === actorUserId) {
        availableActions.push("edit_draft", "resubmit", "abandon");
      }
    } else if (
      (contract.status === "returned" || contract.status === "withdrawn") &&
      !contract.voidedAt
    ) {
      if (canRecord && contract.recordedByUserId === actorUserId) {
        availableActions.push("resubmit", "abandon");
      }
    } else if (isEffectiveOwnerContractStatus(contract.status) && !contract.voidedAt) {
      if (canRecord) availableActions.push("record_supplement");
      if (canConfirm) availableActions.push("void");
    }
  }

  return {
    id: contract.id,
    projectId: contract.projectId,
    projectName,
    ownerName: contract.ownerName,
    contractName: contract.contractName,
    contractCode: contract.contractCode,
    signedAt: contract.signedAt.toISOString(),
    amountNature: contract.amountNature,
    amountCents: summaryOnly || contract.amountCents === null ? null : moneyCentsToApi(contract.amountCents),
    estimatedAmountCents:
      summaryOnly || contract.estimatedAmountCents === null ? null : moneyCentsToApi(contract.estimatedAmountCents),
    supplementDeltaCents: summaryOnly ? null : supplementDeltaCents.toString(),
    effectiveAmountCents: summaryOnly || effectiveAmountCents === null ? null : effectiveAmountCents.toString(),
    taxRateBps: summaryOnly ? null : contract.taxRateBps,
    pricingMethod: contract.pricingMethod,
    paymentTermsSummary: summaryOnly ? null : contract.paymentTermsSummary,
    retentionSummary: summaryOnly ? null : contract.retentionSummary,
    affiliateAssignmentId: contract.affiliateAssignmentId,
    affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: contract.affiliateNameSnapshot,
    affiliateCreditCodeSnapshot: contract.affiliateCreditCodeSnapshot,
    generalContractorCompanyEntityId: contract.generalContractorCompanyEntityId ?? null,
    generalContractorCompanyEntityVersionId: contract.generalContractorCompanyEntityVersionId ?? null,
    generalContractorNameSnapshot: contract.generalContractorNameSnapshot ?? null,
    generalContractorCreditCodeSnapshot: contract.generalContractorCreditCodeSnapshot ?? null,
    contractorPartyKind: contract.generalContractorCompanyEntityId
      ? ("self_operated_company" as const)
      : ("external_construction_enterprise" as const),
    contractorPartyName: contract.generalContractorCompanyEntityId
      ? (contract.generalContractorNameSnapshot ?? null)
      : (contract.affiliateNameSnapshot ?? null),
    fileId: summaryOnly ? null : contract.fileId,
    fileName: summaryOnly ? null : (fileMetaById?.get(contract.fileId)?.originalName ?? null),
    fileMimeType: summaryOnly ? null : (fileMetaById?.get(contract.fileId)?.mimeType ?? null),
    documentVersion: contract.documentVersion,
    fileContentSha256Snapshot: summaryOnly ? null : contract.fileContentSha256Snapshot,
    recordedByUserId: contract.recordedByUserId,
    recordedByName: userNameById.get(contract.recordedByUserId) ?? "未记录",
    recordedByRoleKey: contract.recordedByRoleKey ?? "contract_staff",
    confirmedByUserId: contract.confirmedByUserId,
    confirmedByName: contract.confirmedByUserId ? (userNameById.get(contract.confirmedByUserId) ?? "未记录") : null,
    confirmedAt: contract.confirmedAt?.toISOString() ?? null,
    selfConfirmed: contract.selfConfirmed,
    selfConfirmReason: summaryOnly ? null : contract.selfConfirmReason,
    requiresSelfConfirmReason: !summaryOnly && contract.recordedByUserId === actorUserId,
    status: contract.voidedAt ? "voided" : contract.status,
    returnReason: summaryOnly ? null : contract.returnReason,
    returnedAt: summaryOnly ? null : (contract.returnedAt?.toISOString() ?? null),
    withdrawReason: summaryOnly ? null : contract.withdrawReason,
    withdrawnAt: summaryOnly ? null : (contract.withdrawnAt?.toISOString() ?? null),
    voidReason: summaryOnly ? null : contract.voidReason,
    voidedAt: summaryOnly ? null : (contract.voidedAt?.toISOString() ?? null),
    availableActions,
    supplements: supplements.map((s) => {
      const sActions: string[] = [];
      const parentVoided = Boolean(contract.voidedAt || contract.status === "voided");
      if (!summaryOnly && !parentVoided) {
        if (s.status === "pending_confirm" && !s.voidedAt) {
          if (canConfirm) sActions.push("confirm", "return");
          if (canRecord && s.recordedByUserId === actorUserId) sActions.push("withdraw");
        } else if (s.status === "draft" && !s.voidedAt) {
          if (canRecord && s.recordedByUserId === actorUserId) {
            sActions.push("edit_draft", "resubmit", "abandon");
          }
        } else if (
          (s.status === "returned" || s.status === "withdrawn") &&
          !s.voidedAt
        ) {
          if (canRecord && s.recordedByUserId === actorUserId) {
            sActions.push("resubmit", "abandon");
          }
        } else if (isEffectiveOwnerContractStatus(s.status) && !s.voidedAt && canConfirm) {
          sActions.push("void");
        }
      }
      return {
        ...toSupplementReadModel(s, summaryOnly, fileMetaById),
        recordedByName: userNameById.get(s.recordedByUserId) ?? "未记录",
        confirmedByName: s.confirmedByUserId ? (userNameById.get(s.confirmedByUserId) ?? "未记录") : null,
        requiresSelfConfirmReason: !summaryOnly && s.recordedByUserId === actorUserId,
        availableActions: sActions
      };
    }),
    createdAt: contract.createdAt.toISOString(),
    updatedAt: contract.updatedAt.toISOString()
  };
}

function toSupplementReadModel(s: {
  id: string;
  projectId: string;
  ownerContractId: string;
  supplementCode: string;
  supplementName: string;
  signedAt: Date;
  changeDirection: string;
  amountDeltaCents: bigint;
  summary: string;
  fileId: string;
  documentVersion: number;
  fileContentSha256Snapshot: string;
  recordedByUserId: string;
  recordedByRoleKey: string;
  status: string;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
  selfConfirmed: boolean;
  selfConfirmReason: string | null;
  returnReason: string | null;
  returnedAt: Date | null;
  withdrawReason: string | null;
  withdrawnAt: Date | null;
  voidReason: string | null;
  voidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}, summaryOnly = false, fileMetaById?: ReadonlyMap<string, { originalName: string; mimeType: string }>) {
  return {
    id: s.id,
    projectId: s.projectId,
    ownerContractId: s.ownerContractId,
    supplementCode: s.supplementCode,
    supplementName: s.supplementName,
    signedAt: s.signedAt.toISOString(),
    changeDirection: s.changeDirection,
    amountDeltaCents: summaryOnly ? null : s.amountDeltaCents.toString(),
    summary: s.summary,
    fileId: summaryOnly ? null : s.fileId,
    fileName: summaryOnly ? null : (fileMetaById?.get(s.fileId)?.originalName ?? null),
    fileMimeType: summaryOnly ? null : (fileMetaById?.get(s.fileId)?.mimeType ?? null),
    documentVersion: s.documentVersion,
    fileContentSha256Snapshot: summaryOnly ? null : s.fileContentSha256Snapshot,
    recordedByUserId: s.recordedByUserId,
    recordedByRoleKey: s.recordedByRoleKey,
    status: s.voidedAt ? "voided" : s.status,
    confirmedByUserId: s.confirmedByUserId,
    confirmedAt: s.confirmedAt?.toISOString() ?? null,
    selfConfirmed: s.selfConfirmed,
    selfConfirmReason: summaryOnly ? null : s.selfConfirmReason,
    returnReason: summaryOnly ? null : s.returnReason,
    returnedAt: summaryOnly ? null : (s.returnedAt?.toISOString() ?? null),
    withdrawReason: summaryOnly ? null : s.withdrawReason,
    withdrawnAt: summaryOnly ? null : (s.withdrawnAt?.toISOString() ?? null),
    voidReason: summaryOnly ? null : s.voidReason,
    voidedAt: summaryOnly ? null : (s.voidedAt?.toISOString() ?? null),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString()
  };
}

function toOwnerContractReadModel(contract: {
  id: string;
  projectId: string;
  ownerName: string;
  contractName: string;
  contractCode: string;
  signedAt: Date;
  amountNature: string;
  amountCents: bigint | null;
  estimatedAmountCents: bigint | null;
  taxRateBps: number;
  pricingMethod: string;
  paymentTermsSummary: string;
  retentionSummary: string;
  affiliateAssignmentId: string | null;
  affiliateBusinessPartyVersionId: string | null;
  affiliateNameSnapshot: string | null;
  affiliateCreditCodeSnapshot: string | null;
  generalContractorCompanyEntityId?: string | null;
  generalContractorCompanyEntityVersionId?: string | null;
  generalContractorNameSnapshot?: string | null;
  generalContractorCreditCodeSnapshot?: string | null;
  fileId: string;
  documentVersion: number;
  fileContentSha256Snapshot: string | null;
  recordedByUserId: string;
  recordedByRoleKey: string | null;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
  selfConfirmed: boolean;
  selfConfirmReason: string | null;
  status: string;
  returnReason: string | null;
  returnedAt: Date | null;
  withdrawReason: string | null;
  withdrawnAt: Date | null;
  voidReason: string | null;
  voidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: contract.id,
    projectId: contract.projectId,
    ownerName: contract.ownerName,
    contractName: contract.contractName,
    contractCode: contract.contractCode,
    signedAt: contract.signedAt.toISOString(),
    amountNature: contract.amountNature,
    amountCents: contract.amountCents === null ? null : moneyCentsToApi(contract.amountCents),
    estimatedAmountCents:
      contract.estimatedAmountCents === null ? null : moneyCentsToApi(contract.estimatedAmountCents),
    taxRateBps: contract.taxRateBps,
    pricingMethod: contract.pricingMethod,
    paymentTermsSummary: contract.paymentTermsSummary,
    retentionSummary: contract.retentionSummary,
    affiliateAssignmentId: contract.affiliateAssignmentId,
    affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: contract.affiliateNameSnapshot,
    affiliateCreditCodeSnapshot: contract.affiliateCreditCodeSnapshot,
    generalContractorCompanyEntityId: contract.generalContractorCompanyEntityId ?? null,
    generalContractorCompanyEntityVersionId: contract.generalContractorCompanyEntityVersionId ?? null,
    generalContractorNameSnapshot: contract.generalContractorNameSnapshot ?? null,
    generalContractorCreditCodeSnapshot: contract.generalContractorCreditCodeSnapshot ?? null,
    fileId: contract.fileId,
    documentVersion: contract.documentVersion,
    fileContentSha256Snapshot: contract.fileContentSha256Snapshot,
    recordedByUserId: contract.recordedByUserId,
    recordedByRoleKey: contract.recordedByRoleKey ?? "contract_staff",
    confirmedByUserId: contract.confirmedByUserId,
    confirmedAt: contract.confirmedAt?.toISOString() ?? null,
    selfConfirmed: contract.selfConfirmed,
    selfConfirmReason: contract.selfConfirmReason,
    status: contract.voidedAt ? "voided" : contract.status,
    returnReason: contract.returnReason,
    returnedAt: contract.returnedAt?.toISOString() ?? null,
    withdrawReason: contract.withdrawReason,
    withdrawnAt: contract.withdrawnAt?.toISOString() ?? null,
    voidReason: contract.voidReason,
    voidedAt: contract.voidedAt?.toISOString() ?? null,
    createdAt: contract.createdAt.toISOString(),
    updatedAt: contract.updatedAt.toISOString()
  };
}

async function lockOwnerContractRow(
  tx: Prisma.TransactionClient,
  projectId: string,
  ownerContractId: string
) {
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "ProjectOwnerContract"
    WHERE "id" = ${ownerContractId}
      AND "projectId" = ${projectId}
    FOR UPDATE
  `);
}

async function lockOwnerContractSupplementRow(
  tx: Prisma.TransactionClient,
  projectId: string,
  ownerContractId: string,
  supplementId: string
) {
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "ProjectOwnerContractSupplement"
    WHERE "id" = ${supplementId}
      AND "ownerContractId" = ${ownerContractId}
      AND "projectId" = ${projectId}
    FOR UPDATE
  `);
}

async function validateReplacementFile(
  tx: Prisma.TransactionClient,
  fileId: string,
  actorUserId: string,
  label: string
): Promise<string> {
  const file = await tx.fileObject.findUnique({
    where: { id: fileId },
    select: { id: true, uploadedByUserId: true, storageStatus: true, contentSha256: true }
  });
  if (!file) {
    throw new NotFoundException(`${label}文件不存在，请重新上传`);
  }
  if (file.uploadedByUserId !== actorUserId) {
    throw new BadRequestException(`只能使用本人上传的${label}文件`);
  }
  if (file.storageStatus !== "active" || !file.contentSha256 || file.contentSha256.length !== 64) {
    throw new BadRequestException(`${label}文件尚未完成摘要校验，不能绑定`);
  }
  return file.contentSha256;
}

function resolveOwnerContractMutationFields(
  existing: {
    ownerName: string;
    contractName: string;
    contractCode: string;
    signedAt: Date;
    amountNature: string;
    amountCents: bigint | null;
    estimatedAmountCents: bigint | null;
    taxRateBps: number;
    pricingMethod: string;
    paymentTermsSummary: string;
    retentionSummary: string;
    fileId: string;
  },
  input: UpdateProjectOwnerContractDraftDto
) {
  const ownerName =
    input.ownerName !== undefined
      ? requiredTrimmed(input.ownerName, "请填写业主名称")
      : existing.ownerName;
  const contractName =
    input.contractName !== undefined
      ? requiredTrimmed(input.contractName, "请填写业主主合同名称")
      : existing.contractName;
  const contractCode =
    input.contractCode !== undefined
      ? requiredTrimmed(input.contractCode, "请填写业主主合同编号")
      : existing.contractCode;
  const signedAt =
    input.signedAt !== undefined
      ? parseDateInput(input.signedAt, "业主主合同签订日期不正确")
      : existing.signedAt;
  const amountNature = input.amountNature ?? (existing.amountNature as "fixed" | "uncapped");
  if (amountNature !== "fixed" && amountNature !== "uncapped") {
    throw new BadRequestException("业主主合同金额性质不正确");
  }
  let amountCents: bigint | null;
  let estimatedAmountCents: bigint | null;
  if (amountNature === "fixed") {
    if (
      input.estimatedAmountCents !== undefined &&
      input.estimatedAmountCents !== null &&
      input.estimatedAmountCents !== ""
    ) {
      throw new BadRequestException("固定总价业主主合同不需要填写预估参考金额");
    }
    if (input.amountCents !== undefined) {
      if (input.amountCents === null || input.amountCents === "") {
        throw new BadRequestException("业主主合同金额必须大于零");
      }
      amountCents = normalizePositiveCents(input.amountCents, "业主主合同金额必须大于零");
    } else if (existing.amountCents !== null && existing.amountCents > 0n) {
      amountCents = existing.amountCents;
    } else {
      throw new BadRequestException("业主主合同金额必须大于零");
    }
    estimatedAmountCents = null;
  } else {
    if (
      input.amountCents !== undefined &&
      input.amountCents !== null &&
      input.amountCents !== ""
    ) {
      throw new BadRequestException("未约定总额的业主主合同不能填写固定合同金额");
    }
    amountCents = null;
    if (input.estimatedAmountCents === null || input.estimatedAmountCents === "") {
      estimatedAmountCents = null;
    } else if (input.estimatedAmountCents !== undefined) {
      estimatedAmountCents = normalizePositiveCents(
        input.estimatedAmountCents,
        "业主主合同预估参考金额必须大于零"
      );
    } else {
      estimatedAmountCents =
        existing.amountNature === "uncapped" ? existing.estimatedAmountCents : null;
    }
  }
  const taxRateBps =
    input.taxRateBps !== undefined
      ? normalizeRequiredBps(input.taxRateBps, "业主主合同税率必须是 0 到 10000 之间的整数")
      : existing.taxRateBps;
  const pricingMethod =
    input.pricingMethod !== undefined
      ? requiredTrimmed(input.pricingMethod, "请填写业主主合同计价方式")
      : existing.pricingMethod;
  const paymentTermsSummary =
    input.paymentTermsSummary !== undefined
      ? requiredTrimmed(input.paymentTermsSummary, "请填写业主主合同付款条款摘要")
      : existing.paymentTermsSummary;
  const retentionSummary =
    input.retentionSummary !== undefined
      ? requiredTrimmed(input.retentionSummary, "请填写业主主合同质保金摘要")
      : existing.retentionSummary;
  const fileId =
    input.fileId !== undefined
      ? requiredTrimmed(input.fileId, "请上传业主主合同文件")
      : existing.fileId;
  return {
    ownerName,
    contractName,
    contractCode,
    signedAt,
    amountNature,
    amountCents,
    estimatedAmountCents,
    taxRateBps,
    pricingMethod,
    paymentTermsSummary,
    retentionSummary,
    fileId
  };
}

function resolveSupplementMutationFields(
  existing: {
    supplementCode: string;
    supplementName: string;
    signedAt: Date;
    changeDirection: string;
    amountDeltaCents: bigint;
    summary: string;
    fileId: string;
  },
  input: UpdateProjectOwnerContractSupplementDraftDto
) {
  const supplementCode =
    input.supplementCode !== undefined
      ? requiredTrimmed(input.supplementCode, "请填写补充协议编号")
      : existing.supplementCode;
  const supplementName =
    input.supplementName !== undefined
      ? requiredTrimmed(input.supplementName, "请填写补充协议名称")
      : existing.supplementName;
  const signedAt =
    input.signedAt !== undefined
      ? parseDateInput(input.signedAt, "补充协议签订日期不正确")
      : existing.signedAt;
  const changeDirection = input.changeDirection ?? (existing.changeDirection as "increase" | "decrease" | "unchanged");
  if (!["increase", "decrease", "unchanged"].includes(changeDirection)) {
    throw new BadRequestException("补充协议金额变更方向不正确");
  }
  let amountDeltaCents: bigint;
  if (changeDirection === "unchanged") {
    amountDeltaCents = 0n;
  } else if (input.amountDeltaCents !== undefined) {
    if (input.amountDeltaCents === null || input.amountDeltaCents === "") {
      throw new BadRequestException("增项或减项补充协议的调整金额必须大于零");
    }
    amountDeltaCents = normalizePositiveCents(
      input.amountDeltaCents,
      "增项或减项补充协议的调整金额必须大于零"
    );
  } else if (existing.amountDeltaCents > 0n) {
    amountDeltaCents = existing.amountDeltaCents;
  } else {
    throw new BadRequestException("增项或减项补充协议的调整金额必须大于零");
  }
  const summary =
    input.summary !== undefined
      ? requiredTrimmed(input.summary, "请填写补充协议变更说明")
      : existing.summary;
  const fileId =
    input.fileId !== undefined
      ? requiredTrimmed(input.fileId, "请上传已签补充协议扫描件")
      : existing.fileId;
  return {
    supplementCode,
    supplementName,
    signedAt,
    changeDirection,
    amountDeltaCents,
    summary,
    fileId
  };
}

function normalizeRequiredBps(value: unknown, message: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10_000) {
    throw new BadRequestException(message);
  }
  return value;
}

function requiredTrimmed(value: unknown, message: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new BadRequestException(message);
  return text;
}

function optionalTrimmed(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function parseDateInput(value: unknown, message: string): Date {
  if (typeof value !== "string" || !value.trim()) throw new BadRequestException(message);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(message);
  return date;
}

function normalizePositiveCents(value: unknown, message: string): bigint {
  const cents = parseMoneyCentsInput(value as string, "金额", message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

async function resolveGeneralContractorCompanyInfo(
  tx: Prisma.TransactionClient,
  project: {
    generalContractorCompanyEntityId?: string | null;
    generalContractorCompanyEntityVersionId?: string | null;
  },
  anchor: {
    sourceCompanyEntityId: string | null;
    sourceCompanyEntityVersionId: string | null;
    affiliateNameSnapshot: string;
    affiliateCreditCodeSnapshot: string | null;
  } | null
) {
  if (anchor) {
    return {
      companyEntityId: project.generalContractorCompanyEntityId ?? anchor.sourceCompanyEntityId ?? "",
      companyEntityVersionId:
        project.generalContractorCompanyEntityVersionId ??
        anchor.sourceCompanyEntityVersionId ??
        "",
      name: anchor.affiliateNameSnapshot,
      creditCode: anchor.affiliateCreditCodeSnapshot,
      unifiedSocialCreditCode: anchor.affiliateCreditCodeSnapshot
    };
  }
  if (
    project.generalContractorCompanyEntityId &&
    project.generalContractorCompanyEntityVersionId &&
    typeof tx.companyEntityVersion?.findUnique === "function"
  ) {
    const version = await tx.companyEntityVersion.findUnique({
      where: { id: project.generalContractorCompanyEntityVersionId },
      select: { name: true, unifiedSocialCreditCode: true }
    });
    if (version) {
      return {
        companyEntityId: project.generalContractorCompanyEntityId,
        companyEntityVersionId: project.generalContractorCompanyEntityVersionId,
        name: version.name,
        creditCode: version.unifiedSocialCreditCode ?? null,
        unifiedSocialCreditCode: version.unifiedSocialCreditCode ?? null
      };
    }
  }
  return null;
}
