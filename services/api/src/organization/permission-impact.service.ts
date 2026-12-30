import { BadRequestException, Injectable } from "@nestjs/common";
import {
  ACTION_REQUIRED_ROLES,
  DUAL_SCOPE_ROLE_KEYS,
  GLOBAL_USER_POSITION_ROLE_KEYS,
  isRetiredRoleKey,
  ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { isGovernedFrozenApprovalNode, resolveApprovalReviewIdentity, type FrozenApprovalNode } from "../approval/approval-review-identity";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import { isLegacyContractParallelRound } from "../contract/contract-approval-cutover";
import { PrismaService } from "../database/prisma.service";
import {
  EXPENSE_CURRENT_ROLE_SCOPE,
  resolveExpenseParallelDutyIdentity
} from "../expense-claim/expense-claim-parallel-approval";
import type { PreviewRoleAdditionDto } from "./dto/preview-role-addition.dto";
import type { PreviewRoleRemovalBatchDto } from "./dto/preview-role-removal-batch.dto";
import type { PreviewRoleRemovalDto } from "./dto/preview-role-removal.dto";
import {
  RETIRED_ROLE_ADDITION_ERROR,
  type RemovableRoleKey
} from "./organization-management-policy";
import { OrganizationService } from "./organization.service";

const ROLE_KEY_SET = new Set<string>(ROLE_KEYS);
const LEADER_ROLE_KEYS = new Set<RoleKey>(["chairman", "general_manager", "deputy_general_manager"]);
const LEGACY_BUSINESS_TYPES = [
  "contract_version",
  "contract_work_completion",
  "settlement",
  "payment_request",
  "project_fund_plan",
  "general_procurement",
  "expense_claim",
  "temporary_contract_advance",
  "temporary_contract_advance_expense_conversion",
  "external_contract_application",
  "outbound_loan",
  "outbound_loan_write_off",
  "company_transfer",
  "fund_account_balance_registration",
  "registered_principal_return"
] as const;
const SPOT_BUSINESS_TYPES = ["spot_procurement_version", "spot_procurement_payment"] as const;
const SUPPORTED_BUSINESS_TYPES = [...LEGACY_BUSINESS_TYPES, ...SPOT_BUSINESS_TYPES] as const;
type SupportedBusinessType = (typeof SUPPORTED_BUSINESS_TYPES)[number];
const COMPANY_SCOPED_OPTIONAL_PROJECT_BUSINESS_TYPES = new Set<SupportedBusinessType>([
  "general_procurement",
  "expense_claim",
  "outbound_loan",
  "outbound_loan_write_off",
  "company_transfer",
  "fund_account_balance_registration",
  "registered_principal_return"
]);
const INDIRECT_APPROVAL_BUSINESS_TYPES = new Set<string>([
  "contract_version",
  "contract_work_completion",
  "external_contract_application",
  "settlement",
  "payment_request",
  "project_fund_plan"
]);
const APPROVAL_ROLE_SETS_BY_BUSINESS_TYPE = {
  general_procurement: new Set<RoleKey>(["comprehensive_director", "project_manager", "chairman"]),
  expense_claim: new Set(ACTION_REQUIRED_ROLES["expense_claim.approve"]),
  contract_version: new Set(ACTION_REQUIRED_ROLES["contract.approve"]),
  contract_work_completion: new Set<RoleKey>(["project_manager", "contract_director", "finance_director"]),
  settlement: new Set(ACTION_REQUIRED_ROLES["settlement.approve"]),
  payment_request: new Set(ACTION_REQUIRED_ROLES["payment.approve"]),
  project_fund_plan: new Set(ACTION_REQUIRED_ROLES["payment_plan.approve"]),
  temporary_contract_advance: new Set(ACTION_REQUIRED_ROLES["temporary_contract_advance.approve"]),
  temporary_contract_advance_expense_conversion: new Set<RoleKey>(["finance_director", "chairman", "general_manager"]),
  external_contract_application: new Set(ACTION_REQUIRED_ROLES["contract.approve"]),
  outbound_loan: new Set<RoleKey>([
    "project_manager",
    "comprehensive_director",
    "finance_director",
    "general_manager",
    "chairman"
  ]),
  outbound_loan_write_off: new Set<RoleKey>([
    "project_manager",
    "comprehensive_director",
    "finance_director",
    "general_manager",
    "chairman"
  ]),
  company_transfer: new Set<RoleKey>([
    "comprehensive_director",
    "project_manager",
    "finance_director",
    "chairman",
    "general_manager"
  ]),
  fund_account_balance_registration: new Set(ACTION_REQUIRED_ROLES["fund_account.balance.review"]),
  registered_principal_return: new Set(ACTION_REQUIRED_ROLES["fund_account.principal_return.review"]),
  spot_procurement_version: new Set(ACTION_REQUIRED_ROLES["spot_procurement.approve"]),
  spot_procurement_payment: new Set(ACTION_REQUIRED_ROLES["spot_procurement.payment.approve"])
} satisfies Record<SupportedBusinessType, ReadonlySet<RoleKey>>;
type PermissionImpactClient = Pick<
  Prisma.TransactionClient,
  | "user"
  | "position"
  | "userPosition"
  | "projectMember"
  | "project"
  | "approvalInstance"
  | "approvalDelegation"
  | "contractVersion"
  | "contract"
  | "settlement"
  | "paymentRequest"
  | "paymentPlan"
  | "spotProcurementVersion"
  | "spotProcurement"
  | "spotProcurementPayment"
  | "generalProcurement"
  | "expenseClaim"
> &
  Partial<
    Pick<
      Prisma.TransactionClient,
      | "contractWorkCompletion"
      | "temporaryContractAdvance"
      | "temporaryContractAdvanceExpenseConversion"
      | "externalContractApplication"
      | "outboundLoan"
      | "outboundLoanWriteOff"
      | "companyTransfer"
      | "fundAccountBalanceRegistration"
      | "registeredPrincipalReturnApplication"
    >
  >;

export type RoleRemovalBlockingIssueCode =
  | "target_user_missing"
  | "target_position_missing"
  | "target_project_missing"
  | "target_assignment_missing"
  | "target_assignment_ambiguous"
  | "legacy_shadow_assignment"
  | "last_active_global_super_admin";

const BLOCKING_ISSUE_MESSAGES: Record<RoleRemovalBlockingIssueCode, string> = {
  target_user_missing: "待撤销岗位的人员不存在",
  target_position_missing: "待撤销的固定岗位不存在",
  target_project_missing: "待撤销岗位所属项目不存在",
  target_assignment_missing: "未找到待撤销的规范岗位事实",
  target_assignment_ambiguous: "待撤销的规范岗位事实不唯一",
  legacy_shadow_assignment: "项目范围仍存在会继续授权的旧版遗留岗位分配",
  last_active_global_super_admin: "不能撤销最后一个启用的全局超级管理员"
};

export type RoleAdditionBlockingIssueCode =
  | "target_user_missing"
  | "target_user_inactive"
  | "target_position_missing"
  | "target_project_missing"
  | "target_project_inactive"
  | "target_assignment_exists"
  | "target_assignment_ambiguous"
  | "project_super_admin_forbidden"
  | "global_role_scope_required"
  | "project_role_scope_required"
  | "engineering_director_already_active"
  | "legacy_shadow_assignment"
  | "canonical_role_writes_not_ready";

const ADDITION_BLOCKING_ISSUE_MESSAGES: Record<RoleAdditionBlockingIssueCode, string> = {
  target_user_missing: "待新增岗位的人员不存在",
  target_user_inactive: "待新增岗位的人员已停用",
  target_position_missing: "待新增的固定岗位不存在",
  target_project_missing: "待新增岗位所属项目不存在",
  target_project_inactive: "待新增岗位所属项目已停用",
  target_assignment_exists: "该规范岗位事实已存在",
  target_assignment_ambiguous: "该规范岗位事实存在重复",
  project_super_admin_forbidden: "超级管理员不允许新增到项目范围",
  global_role_scope_required: "该岗位只能新增到全局范围",
  project_role_scope_required: "该岗位只能新增到项目范围",
  engineering_director_already_active: "当前已有启用的工程技术部主管，请先预览并完成更换",
  legacy_shadow_assignment: "项目范围存在旧版遗留岗位分配",
  canonical_role_writes_not_ready: "权限事实完整性未通过，不能新增岗位"
};

interface UserRow {
  id: string;
  isActive: boolean;
}

interface PositionRow {
  id: string;
  key: string;
}

interface UserPositionRow {
  id: string;
  userId: string;
  positionId: string;
  projectId: string | null;
}

interface ProjectMemberRow {
  id: string;
  userId: string;
  projectId: string;
  positionKey: string;
}

interface ApprovalInstanceRow {
  id: string;
  businessType: string;
  businessId: string;
  applicantUserId: string;
  currentNodeIndex: number;
  frozenNodes: unknown;
}

interface DelegationRow {
  id: string;
  fromUserId: string;
  toUserId: string;
  startsAt: Date;
  endsAt: Date;
  enabled: boolean;
}

interface FrozenAssignment {
  toUserId: string;
  fromRoleKey: RoleKey;
}

interface ParsedNode {
  name: string;
  mode: "any" | "all";
  roleKeys: RoleKey[];
  approvedRoleKeys: RoleKey[];
  pendingRoleKeys: RoleKey[];
  assignments: FrozenAssignment[];
}

interface MappedApprovalInstance extends ApprovalInstanceRow {
  projectId: string | null;
  businessScope: "project" | "company" | "missing";
  parsedNode: ParsedNode | null;
}

export interface NormalizedRoleRemovalChange {
  operation: "remove";
  userId: string;
  scope: "global" | "project";
  projectId: string | null;
  roleKey: RemovableRoleKey;
}

export interface NormalizedRoleAdditionChange {
  operation: "add";
  userId: string;
  scope: "global" | "project";
  projectId: string | null;
  roleKey: RoleKey;
}

export interface RoleRemovalImpactPreview {
  change: NormalizedRoleRemovalChange;
  evaluatedAt: string;
  snapshotHash: string;
  canApply: boolean;
  summary: { affectedInstances: number; blockingInstances: number };
  blockingIssues: Array<{ code: RoleRemovalBlockingIssueCode; message: string }>;
  impacts: Array<{
    approvalInstanceId: string;
    businessType: string;
    businessId: string;
    projectId: string | null;
    currentNodeIndex: number;
    currentNodeName: string | null;
    mode: "any" | "all" | null;
    pendingRoleKeys: RoleKey[];
    blocking: boolean;
    reasonCode:
      | "no_executable_current_approver"
      | "invalid_approval_instance_data"
      | "approval_execution_semantics_not_safe"
      | null;
    roleCoverage: Array<{
      roleKey: RoleKey;
      targetStillDirectAfter: boolean;
      otherDirectApproverUserIds: string[];
      directApproverUserIdsAfter: string[];
      assignmentApproverUserIds: string[];
      delegationApproverUserIds: string[];
      requiresSelfReviewConfirmation: boolean;
      executable: boolean;
    }>;
  }>;
}

export interface RoleRemovalEvaluation {
  preview: RoleRemovalImpactPreview;
  targetAssignment: {
    id: string;
    source: "user_position" | "project_member";
  } | null;
}

export interface RoleRemovalBatchImpactPreview {
  evaluatedAt: string;
  combinedSnapshotHash: string;
  canApply: boolean;
  simulatedTargets: number;
  blockingTarget: NormalizedRoleRemovalChange | null;
  steps: Array<RoleRemovalImpactPreview & { sequence: number }>;
}

export interface RoleAdditionResolution {
  channel: "direct" | "assignment" | "delegation" | null;
  roleKey: RoleKey | null;
  canReview: boolean;
  requiresSelfReviewConfirmation: boolean;
}

export interface RoleAdditionImpactPreview {
  change: NormalizedRoleAdditionChange;
  evaluatedAt: string;
  snapshotHash: string;
  canApply: boolean;
  summary: { affectedNodes: number; blockingNodes: number };
  blockingIssues: Array<{ code: RoleAdditionBlockingIssueCode; message: string }>;
  impacts: Array<{
    approvalInstanceId: string;
    businessType: string;
    businessId: string;
    projectId: string | null;
    nodeIndex: number;
    nodeName: string | null;
    mode: "any" | "all" | null;
    roleKeys: RoleKey[];
    pendingRoleKeys: RoleKey[];
    blocking: boolean;
    reasonCode:
      | "no_executable_current_approver"
      | "invalid_approval_instance_data"
      | "approval_execution_semantics_not_safe"
      | "role_addition_revokes_target_review_capability"
      | null;
    targetBefore: RoleAdditionResolution;
    targetAfter: RoleAdditionResolution;
    roleCoverage: RoleRemovalImpactPreview["impacts"][number]["roleCoverage"];
  }>;
}

export type RoleAdditionCreateTarget =
  | {
      source: "user_position";
      userId: string;
      projectId: null;
      roleKey: RoleKey;
      positionId: string;
    }
  | {
      source: "project_member";
      userId: string;
      projectId: string;
      roleKey: RoleKey;
    };

export interface RoleAdditionEvaluation {
  preview: RoleAdditionImpactPreview;
  targetCreate: RoleAdditionCreateTarget | null;
}

interface DirectFacts {
  usersByProjectAndRole: Map<string, Set<string>>;
  usersByGlobalRole: Map<RoleKey, Set<string>>;
  globalSuperAdminUserIds: Set<string>;
}

@Injectable()
export class PermissionImpactService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organization?: OrganizationService
  ) {}

  async previewRoleRemoval(
    input: PreviewRoleRemovalDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleRemovalImpactPreview> {
    return (await this.evaluateRoleRemoval(this.prisma, input, evaluatedAt)).preview;
  }

  async previewRoleRemovalBatch(
    input: PreviewRoleRemovalBatchDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleRemovalBatchImpactPreview> {
    normalizeBatchRemovalTargets(input.targets);
    return this.prisma.$transaction(
      (tx) => this.evaluateRoleRemovalBatch(tx, input, evaluatedAt),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  async evaluateRoleRemovalBatch(
    tx: Prisma.TransactionClient,
    input: PreviewRoleRemovalBatchDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleRemovalBatchImpactPreview> {
    const targets = input.targets.length === 1 ? [normalizeChange(input.targets[0])] : normalizeBatchRemovalTargets(input.targets);
    const snapshotClient = cachedPermissionImpactClient(tx);
    const excludedUserPositionIds = new Set<string>();
    const excludedProjectMemberIds = new Set<string>();
    const evaluatedSteps: Array<{
      preview: RoleRemovalImpactPreview;
      targetAssignment: RoleRemovalEvaluation["targetAssignment"];
    }> = [];

    for (const target of targets) {
      const client = excludingRoleAssignments(
        snapshotClient,
        excludedUserPositionIds,
        excludedProjectMemberIds
      );
      const evaluation = await this.evaluateRoleRemoval(client, target, evaluatedAt);
      evaluatedSteps.push(evaluation);
      if (!evaluation.preview.canApply || !evaluation.targetAssignment) break;
      if (evaluation.targetAssignment.source === "user_position") {
        excludedUserPositionIds.add(evaluation.targetAssignment.id);
      } else {
        excludedProjectMemberIds.add(evaluation.targetAssignment.id);
      }
    }

    const firstBlockingStep = evaluatedSteps.find((step) => !step.preview.canApply);
    const combinedSnapshotHash = hashSnapshot({
      schemaVersion: 1,
      targets,
      steps: evaluatedSteps.map((step, sequence) => ({
        sequence,
        change: step.preview.change,
        snapshotHash: step.preview.snapshotHash,
        targetAssignment: step.targetAssignment
      }))
    });

    return {
      evaluatedAt: evaluatedAt.toISOString(),
      combinedSnapshotHash,
      canApply:
        evaluatedSteps.length === targets.length &&
        evaluatedSteps.every((step) => step.preview.canApply),
      simulatedTargets: evaluatedSteps.length,
      blockingTarget: firstBlockingStep?.preview.change ?? null,
      steps: evaluatedSteps.map((step, sequence) => ({ sequence, ...step.preview }))
    };
  }

  async evaluateProjectRosterDeparture(
    tx: Prisma.TransactionClient,
    projectId: string,
    userId: string,
    evaluatedAt = new Date()
  ) {
    const instances = await tx.approvalInstance.findMany({
      where: { status: "in_progress", businessType: { in: LEGACY_BUSINESS_TYPES.filter(supportsIndirectApproval) } },
      select: { id: true, businessType: true, businessId: true, applicantUserId: true, currentNodeIndex: true, frozenNodes: true },
      orderBy: { id: "asc" }
    });
    const relevant = (await this.mapApprovalProjects(tx, instances)).filter((row) => row.projectId === projectId);
    const delegatorIds = await activeApprovalDelegatorIds(tx, userId, evaluatedAt);
    const actorIds = [userId, ...delegatorIds];
    const [users, positions, userPositions, projectMembers] = await Promise.all([
      tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, isActive: true }, orderBy: { id: "asc" } }),
      tx.position.findMany({ select: { id: true, key: true }, orderBy: { id: "asc" } }),
      tx.userPosition.findMany({ where: { userId: { in: actorIds }, OR: [{ projectId: null }, { projectId }] },
        select: { id: true, userId: true, positionId: true, projectId: true }, orderBy: { id: "asc" } }),
      tx.projectMember.findMany({ where: { projectId, userId: { in: actorIds } },
        select: { id: true, userId: true, projectId: true, positionKey: true }, orderBy: { id: "asc" } })
    ]);
    const facts = buildDirectFacts(users, positions,
      userPositions.filter((row) => row.userId !== userId || row.projectId !== projectId),
      projectMembers.filter((row) => row.userId !== userId));
    const activeDelegators = delegatorIds.map((id) => {
      const roleScopes = approvalActorScopes(facts, projectId, id);
      return { userId: id, roleKeys: [...roleScopes.globalRoleKeys, ...roleScopes.projectRoleKeys], roleScopes };
    });
    const indirectApprovalIds = new Set<string>();
    for (const instance of relevant) {
      if (!Array.isArray(instance.frozenNodes)) continue;
      const nodesToCheck = isParallelApprovalRound(instance.frozenNodes)
        ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex).map((idx) => (instance.frozenNodes as unknown[])[idx])
        : instance.frozenNodes.slice(instance.currentNodeIndex);
      for (const node of nodesToCheck) {
        if (!isRecord(node) || isSkippedFrozenNode(node)) continue;
        // 只检测调出后仍存在的转审/委托职责；公司直接岗位另行保留并在预览说明。
        const identity = resolveApprovalReviewIdentity({
          node, actorUserId: userId, actorRoleKeys: [], actorRoleScopes: { globalRoleKeys: [], projectRoleKeys: [] },
          activeDelegators, legacyContractRoute: instance.businessType === "contract_version"
        });
        if (identity && (identity.viaAssignment || identity.representedUserId !== userId)) indirectApprovalIds.add(instance.id);
      }
    }
    return {
      indirectApprovalIds: [...indirectApprovalIds],
      snapshotHash: hashSnapshot({ projectId, userId, instances: relevant, users, positions, userPositions, projectMembers, delegatorIds: stableText(delegatorIds) })
    };
  }

  async evaluateRoleRemoval(
    client: PermissionImpactClient,
    input: PreviewRoleRemovalDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleRemovalEvaluation> {
    const change = normalizeChange(input);
    const [users, positions, userPositions, projectMembers, projects, instances, delegations] =
      (await Promise.all([
        client.user.findMany({ select: { id: true, isActive: true } }),
        client.position.findMany({ select: { id: true, key: true } }),
        client.userPosition.findMany({
          select: { id: true, userId: true, positionId: true, projectId: true }
        }),
        client.projectMember.findMany({
          select: { id: true, userId: true, projectId: true, positionKey: true }
        }),
        client.project.findMany({ select: { id: true } }),
        client.approvalInstance.findMany({
          where: {
            OR: [
              {
                status: "in_progress",
                businessType: { in: [...LEGACY_BUSINESS_TYPES] }
              },
              {
                status: "approval_pending",
                businessType: { in: [...SPOT_BUSINESS_TYPES] }
              }
            ]
          },
          select: {
            id: true,
            businessType: true,
            businessId: true,
            applicantUserId: true,
            currentNodeIndex: true,
            frozenNodes: true
          }
        }),
        client.approvalDelegation.findMany({
          where: {
            enabled: true,
            startsAt: { lte: evaluatedAt },
            endsAt: { gte: evaluatedAt }
          },
          select: {
            id: true,
            fromUserId: true,
            toUserId: true,
            startsAt: true,
            endsAt: true,
            enabled: true
          }
        })
      ])) as [
        UserRow[],
        PositionRow[],
        UserPositionRow[],
        ProjectMemberRow[],
        Array<{ id: string }>,
        ApprovalInstanceRow[],
        DelegationRow[]
      ];

    const blockingIssues: Array<{ code: RoleRemovalBlockingIssueCode; message: string }> = [];
    const issue = (code: RoleRemovalBlockingIssueCode) =>
      blockingIssues.push({ code, message: BLOCKING_ISSUE_MESSAGES[code] });
    const position = positions.find((row) => row.key === change.roleKey);
    const isRetiredProjectRemoval =
      change.scope === "project" && isRetiredRoleKey(change.roleKey);

    if (!users.some((user) => user.id === change.userId)) issue("target_user_missing");
    if (!position && !isRetiredProjectRemoval) issue("target_position_missing");
    if (change.scope === "project" && !projects.some((project) => project.id === change.projectId)) {
      issue("target_project_missing");
    }
    const targetAssignments =
      change.scope === "global"
        ? position
          ? userPositions.filter(
              (assignment) =>
                assignment.userId === change.userId &&
                assignment.positionId === position.id &&
                assignment.projectId === null
            )
          : []
        : position || isRetiredProjectRemoval
          ? projectMembers.filter(
              (assignment) =>
                assignment.userId === change.userId &&
                assignment.projectId === change.projectId &&
                assignment.positionKey === change.roleKey
            )
          : [];
    if ((position || isRetiredProjectRemoval) && targetAssignments.length === 0) {
      issue("target_assignment_missing");
    }
    if (targetAssignments.length > 1) issue("target_assignment_ambiguous");

    const targetAssignmentId = targetAssignments.length === 1 ? targetAssignments[0]?.id ?? null : null;
    const remainingUserPositions =
      change.scope === "global" && targetAssignmentId
        ? userPositions.filter((assignment) => assignment.id !== targetAssignmentId)
        : userPositions;
    const remainingProjectMembers =
      change.scope === "project" && targetAssignmentId
        ? projectMembers.filter((assignment) => assignment.id !== targetAssignmentId)
        : projectMembers;

    if (
      change.scope === "project" &&
      targetAssignmentId !== null &&
      position &&
      userPositions.some(
        (assignment) =>
          assignment.userId === change.userId &&
          assignment.positionId === position.id &&
          assignment.projectId === change.projectId
      )
    ) {
      issue("legacy_shadow_assignment");
    }

    if (
      change.scope === "global" &&
      targetAssignmentId !== null &&
      change.roleKey === "super_admin" &&
      !hasActiveGlobalSuperAdmin(users, positions, remainingUserPositions)
    ) {
      issue("last_active_global_super_admin");
    }

    const mappedInstances = await this.mapApprovalProjects(client, instances);
    const directFacts = buildDirectFacts(
      users,
      positions,
      remainingUserPositions,
      remainingProjectMembers
    );
    const resolutionIssueCodes = new Set<RoleRemovalBlockingIssueCode>([
      "target_user_missing",
      "target_position_missing",
      "target_project_missing",
      "target_assignment_missing",
      "target_assignment_ambiguous"
    ]);
    const targetResolved = !blockingIssues.some((blockingIssue) =>
      resolutionIssueCodes.has(blockingIssue.code)
    );
    const relevantInstances = targetResolved
      ? collectRelevantRemovalNodes(mappedInstances, change).sort(
          (left, right) =>
            compareText(left.id, right.id) || left.currentNodeIndex - right.currentNodeIndex
        )
      : [];
    const impacts = relevantInstances
      .map((instance) => buildImpact(instance, change, users, directFacts, delegations))
      .sort(
        (left, right) =>
          compareText(left.approvalInstanceId, right.approvalInstanceId) ||
          left.currentNodeIndex - right.currentNodeIndex
      );
    const blockingInstances = impacts.filter((impact) => impact.blocking).length;

    const snapshotHash = hashSnapshot({
      schemaVersion: 1,
      change,
      targetAssignmentId,
      instances: relevantInstances.map((instance) => ({
          id: instance.id,
          businessType: instance.businessType,
          businessId: instance.businessId,
          applicantUserId: instance.applicantUserId,
          currentNodeIndex: instance.currentNodeIndex,
          currentNode: Array.isArray(instance.frozenNodes)
            ? instance.frozenNodes[instance.currentNodeIndex] ?? null
            : null,
          projectId: instance.projectId
        })),
      users: stableRows(users, (row) => row.id),
      positions: stableRows(positions, (row) => `${row.id}\u0000${row.key}`),
      projects: stableRows(projects, (row) => row.id),
      userPositions: stableRows(userPositions, (row) => row.id),
      projectMembers: stableRows(projectMembers, (row) => row.id),
      delegations: stableRows(delegations, (row) => row.id)
    });

    const preview: RoleRemovalImpactPreview = {
      change,
      evaluatedAt: evaluatedAt.toISOString(),
      snapshotHash,
      canApply: blockingIssues.length === 0 && blockingInstances === 0,
      summary: { affectedInstances: impacts.length, blockingInstances },
      blockingIssues,
      impacts
    };
    return {
      preview,
      targetAssignment: targetAssignmentId
        ? {
            id: targetAssignmentId,
            source: change.scope === "global" ? "user_position" : "project_member"
          }
        : null
    };
  }

  async previewRoleAddition(
    input: PreviewRoleAdditionDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleAdditionImpactPreview> {
    return (await this.evaluateRoleAddition(this.prisma, input, evaluatedAt)).preview;
  }

  async evaluateRoleAddition(
    client: PermissionImpactClient,
    input: PreviewRoleAdditionDto,
    evaluatedAt: Date = new Date()
  ): Promise<RoleAdditionEvaluation> {
    if (!this.organization) {
      throw new Error("岗位新增影响评估缺少组织完整性服务");
    }
    const change = normalizeAdditionChange(input);
    const [integrity, users, positions, userPositions, projectMembers, projects, instances, delegations] =
      (await Promise.all([
        this.organization.evaluatePermissionIntegrity(client),
        client.user.findMany({ select: { id: true, isActive: true } }),
        client.position.findMany({ select: { id: true, key: true } }),
        client.userPosition.findMany({
          select: { id: true, userId: true, positionId: true, projectId: true }
        }),
        client.projectMember.findMany({
          select: { id: true, userId: true, projectId: true, positionKey: true }
        }),
        client.project.findMany({ select: { id: true, isActive: true } }),
        client.approvalInstance.findMany({
          where: {
            OR: [
              {
                status: "in_progress",
                businessType: { in: [...LEGACY_BUSINESS_TYPES] }
              },
              {
                status: "approval_pending",
                businessType: { in: [...SPOT_BUSINESS_TYPES] }
              }
            ]
          },
          select: {
            id: true,
            businessType: true,
            businessId: true,
            applicantUserId: true,
            currentNodeIndex: true,
            frozenNodes: true
          }
        }),
        client.approvalDelegation.findMany({
          where: {
            enabled: true,
            startsAt: { lte: evaluatedAt },
            endsAt: { gte: evaluatedAt }
          },
          select: {
            id: true,
            fromUserId: true,
            toUserId: true,
            startsAt: true,
            endsAt: true,
            enabled: true
          }
        })
      ])) as [
        Awaited<ReturnType<OrganizationService["getPermissionIntegrity"]>>,
        UserRow[],
        PositionRow[],
        UserPositionRow[],
        ProjectMemberRow[],
        Array<{ id: string; isActive: boolean }>,
        ApprovalInstanceRow[],
        DelegationRow[]
      ];

    const blockingIssues: Array<{ code: RoleAdditionBlockingIssueCode; message: string }> = [];
    const issue = (code: RoleAdditionBlockingIssueCode) => {
      if (!blockingIssues.some((item) => item.code === code)) {
        blockingIssues.push({ code, message: ADDITION_BLOCKING_ISSUE_MESSAGES[code] });
      }
    };
    const user = users.find((row) => row.id === change.userId);
    const position = positions.find((row) => row.key === change.roleKey);
    const project = change.projectId
      ? projects.find((row) => row.id === change.projectId)
      : undefined;
    if (!user) issue("target_user_missing");
    else if (!user.isActive) issue("target_user_inactive");
    if (!position) issue("target_position_missing");
    if (change.scope === "project" && !project) issue("target_project_missing");
    else if (change.scope === "project" && !project?.isActive) issue("target_project_inactive");
    if (change.scope === "project" && change.roleKey === "super_admin") {
      issue("project_super_admin_forbidden");
    }
    if (
      change.scope === "project" &&
      GLOBAL_USER_POSITION_ROLE_KEYS.includes(change.roleKey) &&
      !DUAL_SCOPE_ROLE_KEYS.includes(change.roleKey)
    ) {
      issue("global_role_scope_required");
    }
    if (
      change.scope === "global" &&
      !GLOBAL_USER_POSITION_ROLE_KEYS.includes(change.roleKey)
    ) {
      issue("project_role_scope_required");
    }
    if (change.roleKey === "engineering_department_director" && change.scope === "global") {
      const directorPosition = positions.find(
        (row) => row.key === "engineering_department_director"
      );
      const activeUserIds = new Set(users.filter((row) => row.isActive).map((row) => row.id));
      if (
        directorPosition &&
        userPositions.some(
          (row) =>
            row.positionId === directorPosition.id &&
            row.projectId === null &&
            row.userId !== change.userId &&
            activeUserIds.has(row.userId)
        )
      ) {
        issue("engineering_director_already_active");
      }
    }
    if (!integrity.readiness.canonicalRoleWritesReady) {
      issue("canonical_role_writes_not_ready");
    }

    const canonicalTargets = position
      ? change.scope === "global"
        ? userPositions.filter(
            (row) =>
              row.userId === change.userId &&
              row.positionId === position.id &&
              row.projectId === null
          )
        : projectMembers.filter(
            (row) =>
              row.userId === change.userId &&
              row.projectId === change.projectId &&
              row.positionKey === change.roleKey
          )
      : [];
    if (canonicalTargets.length === 1) issue("target_assignment_exists");
    else if (canonicalTargets.length > 1) issue("target_assignment_ambiguous");
    if (
      change.scope === "project" &&
      position &&
      userPositions.some(
        (row) =>
          row.userId === change.userId &&
          row.positionId === position.id &&
          row.projectId === change.projectId
      )
    ) {
      issue("legacy_shadow_assignment");
    }

    const resolutionIssueCodes = new Set<RoleAdditionBlockingIssueCode>([
      "target_user_missing",
      "target_user_inactive",
      "target_position_missing",
      "target_project_missing",
      "target_project_inactive",
      "target_assignment_exists",
      "target_assignment_ambiguous",
      "project_super_admin_forbidden",
      "global_role_scope_required",
      "project_role_scope_required",
      "engineering_director_already_active",
      "legacy_shadow_assignment"
    ]);
    const targetResolved = !blockingIssues.some((item) => resolutionIssueCodes.has(item.code));
    const targetCreate: RoleAdditionCreateTarget | null =
      targetResolved && position
        ? change.scope === "global"
          ? {
              source: "user_position",
              userId: change.userId,
              projectId: null,
              roleKey: change.roleKey,
              positionId: position.id
            }
          : {
              source: "project_member",
              userId: change.userId,
              projectId: change.projectId as string,
              roleKey: change.roleKey
            }
        : null;
    const userPositionsAfter =
      targetCreate?.source === "user_position"
        ? [
            ...userPositions,
            {
              id: "__pending_role_addition__",
              userId: targetCreate.userId,
              positionId: targetCreate.positionId,
              projectId: null
            }
          ]
        : userPositions;
    const projectMembersAfter =
      targetCreate?.source === "project_member"
        ? [
            ...projectMembers,
            {
              id: "__pending_role_addition__",
              userId: targetCreate.userId,
              projectId: targetCreate.projectId,
              positionKey: targetCreate.roleKey
            }
          ]
        : projectMembers;
    const factsBefore = buildDirectFacts(users, positions, userPositions, projectMembers, false);
    const factsAfter = buildDirectFacts(
      users,
      positions,
      userPositionsAfter,
      projectMembersAfter,
      false
    );
    const mappedInstances = await this.mapApprovalProjects(client, instances);
    const relevantNodes = targetCreate
      ? collectRelevantAdditionNodes(mappedInstances, change)
      : [];
    const stableRelevantNodes = [...relevantNodes].sort(
      (left, right) =>
        compareText(left.id, right.id) || left.currentNodeIndex - right.currentNodeIndex
    );
    const impacts = stableRelevantNodes
      .map((instance) => {
        const impact = buildImpact(instance, change, users, factsAfter, delegations, true);
        const targetBefore = resolveUserOnNode(
          instance,
          change.userId,
          users,
          factsBefore,
          delegations
        );
        const targetAfter = resolveUserOnNode(
          instance,
          change.userId,
          users,
          factsAfter,
          delegations
        );
        const revokesTargetReviewCapability = targetBefore.canReview && !targetAfter.canReview;
        return {
          approvalInstanceId: impact.approvalInstanceId,
          businessType: impact.businessType,
          businessId: impact.businessId,
          projectId: impact.projectId,
          nodeIndex: impact.currentNodeIndex,
          nodeName: impact.currentNodeName,
          mode: impact.mode,
          roleKeys: instance.parsedNode?.roleKeys ?? [],
          pendingRoleKeys: impact.pendingRoleKeys,
          blocking: impact.blocking || revokesTargetReviewCapability,
          reasonCode:
            impact.reasonCode ??
            (revokesTargetReviewCapability
              ? ("role_addition_revokes_target_review_capability" as const)
              : null),
          targetBefore,
          targetAfter,
          roleCoverage: impact.roleCoverage
        };
      });
    const blockingNodes = impacts.filter((impact) => impact.blocking).length;
    const snapshotHash = hashSnapshot({
      schemaVersion: 1,
      kind: "role_addition",
      change,
      targetCreate,
      integrity,
      instances: stableRelevantNodes.map((instance) => ({
        id: instance.id,
        businessType: instance.businessType,
        businessId: instance.businessId,
        applicantUserId: instance.applicantUserId,
        nodeIndex: instance.currentNodeIndex,
        node: Array.isArray(instance.frozenNodes)
          ? instance.frozenNodes[instance.currentNodeIndex] ?? null
          : null,
        projectId: instance.projectId
      })),
      users: stableRows(users, (row) => row.id),
      positions: stableRows(positions, (row) => `${row.id}\u0000${row.key}`),
      projects: stableRows(projects, (row) => row.id),
      userPositions: stableRows(userPositions, (row) => row.id),
      projectMembers: stableRows(projectMembers, (row) => row.id),
      delegations: stableRows(delegations, (row) => row.id)
    });
    const preview: RoleAdditionImpactPreview = {
      change,
      evaluatedAt: evaluatedAt.toISOString(),
      snapshotHash,
      canApply: blockingIssues.length === 0 && blockingNodes === 0,
      summary: { affectedNodes: impacts.length, blockingNodes },
      blockingIssues,
      impacts
    };
    return { preview, targetCreate };
  }

  private async mapApprovalProjects(
    client: PermissionImpactClient,
    instances: ApprovalInstanceRow[]
  ): Promise<MappedApprovalInstance[]> {
    const ids = (businessType: SupportedBusinessType) =>
      instances.filter((row) => row.businessType === businessType).map((row) => row.businessId);
    const findOptional = async <T>(
      delegate: { findMany?: (...args: never[]) => unknown } | undefined,
      args: Record<string, unknown>
    ): Promise<T[]> =>
      typeof delegate?.findMany === "function"
        ? ((await (delegate.findMany as (query: Record<string, unknown>) => Promise<T[]>)(args)) ?? [])
        : [];

    const contractVersionIds = ids("contract_version");
    const workCompletionIds = ids("contract_work_completion");
    const spotVersionIds = ids("spot_procurement_version");
    const spotPaymentIds = ids("spot_procurement_payment");
    const generalProcurementIds = ids("general_procurement");
    const expenseClaimIds = ids("expense_claim");
    const paymentPlanIds = ids("project_fund_plan");
    const tempAdvanceIds = ids("temporary_contract_advance");
    const tempConversionIds = ids("temporary_contract_advance_expense_conversion");
    const externalContractIds = ids("external_contract_application");
    const outboundLoanIds = ids("outbound_loan");
    const outboundLoanWriteOffIds = ids("outbound_loan_write_off");
    const companyTransferIds = ids("company_transfer");
    const fundBalanceIds = ids("fund_account_balance_registration");
    const principalReturnIds = ids("registered_principal_return");

    const [
      procurements,
      expenseClaims,
      workCompletions,
      tempConversions,
      externalContracts,
      outboundLoans,
      outboundLoanWriteOffs,
      companyTransfers,
      fundBalanceRegistrations,
      principalReturns
    ] = await Promise.all([
      generalProcurementIds.length
        ? client.generalProcurement.findMany({
            where: { id: { in: generalProcurementIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([] as Array<{ id: string; projectId: string | null }>),
      expenseClaimIds.length
        ? client.expenseClaim.findMany({
            where: { id: { in: expenseClaimIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([] as Array<{ id: string; projectId: string | null }>),
      workCompletionIds.length
        ? findOptional<{ id: string; contractVersionId: string }>(client.contractWorkCompletion, {
            where: { id: { in: workCompletionIds } },
            select: { id: true, contractVersionId: true }
          })
        : Promise.resolve([] as Array<{ id: string; contractVersionId: string }>),
      tempConversionIds.length
        ? findOptional<{ id: string; temporaryAdvanceId: string }>(
            client.temporaryContractAdvanceExpenseConversion,
            {
              where: { id: { in: tempConversionIds } },
              select: { id: true, temporaryAdvanceId: true }
            }
          )
        : Promise.resolve([] as Array<{ id: string; temporaryAdvanceId: string }>),
      externalContractIds.length
        ? findOptional<{ id: string; projectId: string }>(client.externalContractApplication, {
            where: { id: { in: externalContractIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([] as Array<{ id: string; projectId: string }>),
      outboundLoanIds.length
        ? findOptional<{ id: string; projectId: string | null }>(client.outboundLoan, {
            where: { id: { in: outboundLoanIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([] as Array<{ id: string; projectId: string | null }>),
      outboundLoanWriteOffIds.length
        ? findOptional<{ id: string; projectId: string | null }>(client.outboundLoanWriteOff, {
            where: { id: { in: outboundLoanWriteOffIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([] as Array<{ id: string; projectId: string | null }>),
      companyTransferIds.length
        ? findOptional<{ id: string; sourceProjectId: string | null; destinationProjectId: string | null }>(
            client.companyTransfer,
            {
              where: { id: { in: companyTransferIds } },
              select: { id: true, sourceProjectId: true, destinationProjectId: true }
            }
          )
        : Promise.resolve([] as Array<{ id: string; sourceProjectId: string | null; destinationProjectId: string | null }>),
      fundBalanceIds.length
        ? findOptional<{ id: string }>(client.fundAccountBalanceRegistration, {
            where: { id: { in: fundBalanceIds } },
            select: { id: true }
          })
        : Promise.resolve([] as Array<{ id: string }>),
      principalReturnIds.length
        ? findOptional<{ id: string; projectId: string | null }>(
            client.registeredPrincipalReturnApplication,
            {
              where: { id: { in: principalReturnIds } },
              select: { id: true, projectId: true }
            }
          )
        : Promise.resolve([] as Array<{ id: string; projectId: string | null }>)
    ]);

    const allContractVersionIds = [
      ...new Set([
        ...contractVersionIds,
        ...workCompletions.map((row) => row.contractVersionId)
      ])
    ];
    const allTempAdvanceIds = [
      ...new Set([
        ...tempAdvanceIds,
        ...tempConversions.map((row) => row.temporaryAdvanceId)
      ])
    ];

    const [
      contractVersions,
      settlements,
      payments,
      spotVersions,
      spotPayments,
      paymentPlans,
      tempAdvances
    ] = (await Promise.all([
      client.contractVersion.findMany({
        where: { id: { in: allContractVersionIds } },
        select: { id: true, contractId: true }
      }),
      client.settlement.findMany({
        where: { id: { in: ids("settlement") } },
        select: { id: true, projectId: true }
      }),
      client.paymentRequest.findMany({
        where: { id: { in: ids("payment_request") } },
        select: { id: true, projectId: true }
      }),
      spotVersionIds.length
        ? client.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds } },
            select: { id: true, procurementId: true }
          })
        : Promise.resolve([]),
      spotPaymentIds.length
        ? client.spotProcurementPayment.findMany({
            where: { id: { in: spotPaymentIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      paymentPlanIds.length
        ? findOptional<{ id: string; projectId: string }>(client.paymentPlan, {
            where: { id: { in: paymentPlanIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([]),
      allTempAdvanceIds.length
        ? findOptional<{ id: string; projectId: string }>(client.temporaryContractAdvance, {
            where: { id: { in: allTempAdvanceIds } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([])
    ])) as [
      Array<{ id: string; contractId: string }>,
      Array<{ id: string; projectId: string }>,
      Array<{ id: string; projectId: string }>,
      Array<{ id: string; procurementId: string }>,
      Array<{ id: string; projectId: string }>,
      Array<{ id: string; projectId: string }>,
      Array<{ id: string; projectId: string }>
    ];

    const [contracts, spotProcurements] = (await Promise.all([
      client.contract.findMany({
        where: { id: { in: contractVersions.map((row) => row.contractId) } },
        select: { id: true, projectId: true }
      }),
      spotVersions.length
        ? client.spotProcurement.findMany({
            where: { id: { in: [...new Set(spotVersions.map((row) => row.procurementId))] } },
            select: { id: true, projectId: true }
          })
        : Promise.resolve([])
    ])) as [
      Array<{ id: string; projectId: string }>,
      Array<{ id: string; projectId: string }>
    ];

    const contractById = new Map(contracts.map((row) => [row.id, row.projectId]));
    const contractVersionProjectById = new Map<string, string>();
    for (const row of contractVersions) {
      const projectId = contractById.get(row.contractId);
      if (projectId) contractVersionProjectById.set(row.id, projectId);
    }
    const projectBySpotProcurementId = new Map(
      spotProcurements.map((row) => [row.id, row.projectId])
    );
    const projectByTempAdvanceId = new Map(
      tempAdvances.map((row) => [row.id, row.projectId])
    );

    const projectByBusinessKey = new Map<string, string>();
    const companyScopedBusinessKeys = new Set<string>();
    const recordBusinessScope = (
      businessType: SupportedBusinessType,
      businessId: string,
      projectId: string | null | undefined
    ) => {
      const key = `${businessType}:${businessId}`;
      if (projectId) {
        projectByBusinessKey.set(key, projectId);
      } else if (COMPANY_SCOPED_OPTIONAL_PROJECT_BUSINESS_TYPES.has(businessType)) {
        companyScopedBusinessKeys.add(key);
      }
    };

    for (const row of contractVersions) {
      const projectId = contractVersionProjectById.get(row.id);
      if (projectId) recordBusinessScope("contract_version", row.id, projectId);
    }
    for (const row of workCompletions) {
      const projectId = contractVersionProjectById.get(row.contractVersionId);
      if (projectId) recordBusinessScope("contract_work_completion", row.id, projectId);
    }
    for (const [businessType, rows] of [
      ["general_procurement", procurements],
      ["expense_claim", expenseClaims],
      ["settlement", settlements],
      ["payment_request", payments],
      ["project_fund_plan", paymentPlans],
      ["temporary_contract_advance", tempAdvances],
      ["external_contract_application", externalContracts],
      ["outbound_loan", outboundLoans],
      ["outbound_loan_write_off", outboundLoanWriteOffs],
      ["registered_principal_return", principalReturns],
      ["spot_procurement_payment", spotPayments]
    ] as const) {
      for (const row of rows) {
        recordBusinessScope(businessType, row.id, row.projectId);
      }
    }
    for (const row of tempConversions) {
      const projectId = projectByTempAdvanceId.get(row.temporaryAdvanceId);
      if (projectId) recordBusinessScope("temporary_contract_advance_expense_conversion", row.id, projectId);
    }
    for (const row of companyTransfers) {
      recordBusinessScope("company_transfer", row.id, row.sourceProjectId ?? row.destinationProjectId ?? null);
    }
    for (const row of fundBalanceRegistrations) {
      recordBusinessScope("fund_account_balance_registration", row.id, null);
    }
    for (const row of spotVersions) {
      const projectId = projectBySpotProcurementId.get(row.procurementId);
      if (projectId) recordBusinessScope("spot_procurement_version", row.id, projectId);
    }

    return instances.map((instance) => {
      const key = `${instance.businessType}:${instance.businessId}`;
      const projectId = projectByBusinessKey.get(key) ?? null;
      const businessScope: MappedApprovalInstance["businessScope"] = projectId
        ? "project"
        : companyScopedBusinessKeys.has(key)
          ? "company"
          : "missing";
      return {
        ...instance,
        projectId,
        businessScope,
        parsedNode: parseCurrentNode(instance)
      };
    });
  }
}

function normalizeChange(input: PreviewRoleRemovalDto): NormalizedRoleRemovalChange {
  if (input.operation !== "remove") {
    throw new BadRequestException("只支持预览撤销岗位");
  }
  if (input.scope === "global" && input.projectId !== undefined && input.projectId !== null) {
    throw new BadRequestException("全局岗位不得提交项目标识");
  }
  if (input.scope === "project" && !input.projectId?.trim()) {
    throw new BadRequestException("项目岗位必须提交项目标识");
  }
  return {
    operation: "remove",
    userId: input.userId.trim(),
    scope: input.scope,
    projectId: input.scope === "project" ? input.projectId?.trim() || null : null,
    roleKey: input.roleKey
  };
}

function normalizeBatchRemovalTargets(
  targets: PreviewRoleRemovalDto[]
): NormalizedRoleRemovalChange[] {
  if (!Array.isArray(targets) || targets.length < 2) {
    throw new BadRequestException("批量撤销至少需要 2 个目标");
  }
  if (targets.length > 20) {
    throw new BadRequestException("批量撤销一次最多 20 个目标");
  }
  const normalized = targets.map(normalizeChange);
  const coordinates = new Set<string>();
  for (const target of normalized) {
    const coordinate = [target.userId, target.scope, target.projectId ?? "", target.roleKey].join(
      "\u0000"
    );
    if (coordinates.has(coordinate)) {
      throw new BadRequestException("批量撤销目标不得重复");
    }
    coordinates.add(coordinate);
  }
  return normalized;
}

function normalizeAdditionChange(input: PreviewRoleAdditionDto): NormalizedRoleAdditionChange {
  if (input.operation !== "add") {
    throw new BadRequestException("只支持新增岗位");
  }
  if (isRetiredRoleKey(input.roleKey)) {
    throw new BadRequestException(RETIRED_ROLE_ADDITION_ERROR);
  }
  if (input.scope === "global" && input.projectId !== undefined && input.projectId !== null) {
    throw new BadRequestException("全局岗位不得提交项目标识");
  }
  if (input.scope === "project" && !input.projectId?.trim()) {
    throw new BadRequestException("项目岗位必须提交项目标识");
  }
  return {
    operation: "add",
    userId: input.userId.trim(),
    scope: input.scope,
    projectId: input.scope === "project" ? input.projectId?.trim() || null : null,
    roleKey: input.roleKey
  };
}

function parseCurrentNode(instance: ApprovalInstanceRow): ParsedNode | null {
  return parseNodeAt(
    instance,
    instance.currentNodeIndex,
    spotApprovalRoleSetForBusinessType(instance.businessType) ?? undefined
  );
}

function parseNodeAt(
  instance: ApprovalInstanceRow,
  nodeIndex: number,
  allowedRoles?: ReadonlySet<RoleKey>
): ParsedNode | null {
  if (!Array.isArray(instance.frozenNodes)) return null;
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0) return null;
  const value = instance.frozenNodes[nodeIndex];
  if (!isRecord(value)) return null;
  if (typeof value.name !== "string" || value.name.trim().length === 0) return null;
  if (value.mode !== "any" && value.mode !== "all") return null;
  const roleKeys = validRoleKeyArray(value.roleKeys, allowedRoles);
  if (!roleKeys || roleKeys.length === 0) return null;
  const approvedRoleKeys =
    value.approvedRoleKeys === undefined
      ? []
      : validRoleKeyArray(value.approvedRoleKeys, allowedRoles);
  if (!approvedRoleKeys || approvedRoleKeys.some((role) => !roleKeys.includes(role))) return null;
  const pendingRoleKeys = roleKeys.filter((role) => !approvedRoleKeys.includes(role));
  if (pendingRoleKeys.length === 0) return null;
  const assignments = supportsIndirectApproval(instance.businessType)
    ? parseAssignments(value.assignments, allowedRoles)
    : [];
  if (!assignments) return null;
  if (
    allowedRoles &&
    assignments.some((assignment) => !roleKeys.includes(assignment.fromRoleKey))
  ) {
    return null;
  }
  return {
    name: value.name.trim(),
    mode: value.mode,
    roleKeys,
    approvedRoleKeys,
    pendingRoleKeys,
    assignments
  };
}

function validRoleKeyArray(
  value: unknown,
  allowedRoles?: ReadonlySet<RoleKey>
): RoleKey[] | null {
  if (!Array.isArray(value)) return null;
  const result: RoleKey[] = [];
  for (const item of value) {
    if (
      typeof item !== "string" ||
      !ROLE_KEY_SET.has(item) ||
      (allowedRoles && !allowedRoles.has(item as RoleKey))
    ) {
      return null;
    }
    if (!result.includes(item as RoleKey)) result.push(item as RoleKey);
  }
  return result;
}

function parseAssignments(
  value: unknown,
  allowedRoles?: ReadonlySet<RoleKey>
): FrozenAssignment[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const result: FrozenAssignment[] = [];
  for (const assignment of value) {
    if (
      !isRecord(assignment) ||
      typeof assignment.toUserId !== "string" ||
      assignment.toUserId.trim().length === 0 ||
      typeof assignment.fromRoleKey !== "string" ||
      !ROLE_KEY_SET.has(assignment.fromRoleKey) ||
      (allowedRoles && !allowedRoles.has(assignment.fromRoleKey as RoleKey))
    ) {
      return null;
    }
    result.push({
      toUserId: assignment.toUserId,
      fromRoleKey: assignment.fromRoleKey as RoleKey
    });
  }
  return uniqueInOrder(result, (row) => `${row.fromRoleKey}\u0000${row.toUserId}`);
}

function buildDirectFacts(
  users: UserRow[],
  positions: PositionRow[],
  userPositions: UserPositionRow[],
  projectMembers: ProjectMemberRow[],
  allowGlobalSuperAdmin = true
): DirectFacts {
  const activeUserIds = new Set(users.filter((user) => user.isActive).map((user) => user.id));
  const roleByPositionId = new Map(
    positions.filter((row) => ROLE_KEY_SET.has(row.key)).map((row) => [row.id, row.key as RoleKey])
  );
  const usersByGlobalRole = new Map<RoleKey, Set<string>>();
  const usersByProjectAndRole = new Map<string, Set<string>>();
  const globalSuperAdminUserIds = new Set<string>();
  const add = (map: Map<string, Set<string>>, key: string, userId: string) => {
    if (!activeUserIds.has(userId)) return;
    const set = map.get(key) ?? new Set<string>();
    set.add(userId);
    map.set(key, set);
  };

  for (const assignment of userPositions) {
    const roleKey = roleByPositionId.get(assignment.positionId);
    if (!roleKey) continue;
    if (assignment.projectId === null) {
      if (roleKey === "super_admin" && activeUserIds.has(assignment.userId)) {
        globalSuperAdminUserIds.add(assignment.userId);
      }
      if (!allowGlobalSuperAdmin && roleKey === "super_admin") continue;
      const set = usersByGlobalRole.get(roleKey) ?? new Set<string>();
      if (activeUserIds.has(assignment.userId)) set.add(assignment.userId);
      usersByGlobalRole.set(roleKey, set);
    } else if (roleKey !== "super_admin") {
      add(usersByProjectAndRole, `${assignment.projectId}\u0000${roleKey}`, assignment.userId);
    }
  }
  for (const assignment of projectMembers) {
    if (!ROLE_KEY_SET.has(assignment.positionKey) || assignment.positionKey === "super_admin") continue;
    add(
      usersByProjectAndRole,
      `${assignment.projectId}\u0000${assignment.positionKey}`,
      assignment.userId
    );
  }
  return { usersByGlobalRole, usersByProjectAndRole, globalSuperAdminUserIds };
}

function directUsersForRole(facts: DirectFacts, projectId: string | null, roleKey: RoleKey) {
  return stableText([
    ...(facts.usersByGlobalRole.get(roleKey) ?? []),
    ...(projectId ? facts.usersByProjectAndRole.get(`${projectId}\u0000${roleKey}`) ?? [] : [])
  ]);
}

function approvalActorScopes(facts: DirectFacts, projectId: string | null, userId: string) {
  return {
    globalRoleKeys: ROLE_KEYS.filter((role) => facts.usersByGlobalRole.get(role)?.has(userId)),
    projectRoleKeys: projectId
      ? ROLE_KEYS.filter((role) => facts.usersByProjectAndRole.get(`${projectId}\u0000${role}`)?.has(userId))
      : []
  };
}

function hasValidBusinessScope(instance: MappedApprovalInstance) {
  return instance.businessScope === "company" || (instance.businessScope === "project" && Boolean(instance.projectId));
}

function usesProcurementFrozenCandidates(businessType: string) {
  return businessType === "general_procurement" || businessType === "expense_claim";
}

function isSkippedFrozenNode(node: unknown): boolean {
  return isRecord(node) && node.skipped === true;
}

function isDynamicContractV2Round(
  instance: Pick<ApprovalInstanceRow, "businessType" | "frozenNodes">
): boolean {
  return (
    instance.businessType === "contract_version" &&
    (isSerialApprovalRound(instance.frozenNodes) || isParallelApprovalRound(instance.frozenNodes)) &&
    !isLegacyContractParallelRound(instance.frozenNodes)
  );
}

function allowsAnyBusinessRoleDirectSelfReview(
  instance: Pick<ApprovalInstanceRow, "businessType" | "frozenNodes">
): boolean {
  return usesProcurementFrozenCandidates(instance.businessType) || isDynamicContractV2Round(instance);
}

function frozenContractDutyRoleScope(
  node: Record<string, unknown>,
  role: RoleKey
): "global" | "project" | null {
  const scopes = node.roleScopesByRole;
  if (!scopes || typeof scopes !== "object" || Array.isArray(scopes)) return null;
  const scope = (scopes as Record<string, unknown>)[role];
  return scope === "global" || scope === "project" ? scope : null;
}

function resolveContractV2DutyRole(
  node: Record<string, unknown>,
  actorRoleScopes: { globalRoleKeys: readonly RoleKey[]; projectRoleKeys: readonly RoleKey[] },
  isGlobalSuperAdmin: boolean
): RoleKey | null {
  if (isGlobalSuperAdmin || actorRoleScopes.globalRoleKeys.includes("super_admin")) {
    return null;
  }
  if (isSkippedFrozenNode(node) || !Array.isArray(node.roleKeys)) {
    return null;
  }
  const approved = Array.isArray(node.approvedRoleKeys) ? node.approvedRoleKeys : [];
  const pending = (node.roleKeys as RoleKey[]).filter((role) => !approved.includes(role));
  if (pending.length === 0) return null;
  if (pending.some((role) => !frozenContractDutyRoleScope(node, role))) return null;
  return (
    pending.find((role) => {
      const scope = frozenContractDutyRoleScope(node, role);
      if (scope === "global") return actorRoleScopes.globalRoleKeys.includes(role);
      return scope === "project" && actorRoleScopes.projectRoleKeys.includes(role);
    }) ?? null
  );
}

function directUsersForApprovalRole(facts: DirectFacts, instance: MappedApprovalInstance, roleKey: RoleKey) {
  const candidates = directUsersForRole(facts, instance.projectId, roleKey);
  const node = Array.isArray(instance.frozenNodes) ? instance.frozenNodes[instance.currentNodeIndex] : null;
  const dynamicContractV2 = isDynamicContractV2Round(instance);
  if (
    !dynamicContractV2 &&
    !usesProcurementFrozenCandidates(instance.businessType) &&
    !isGovernedFrozenApprovalNode(node)
  ) {
    return candidates;
  }
  if (!isRecord(node) || isSkippedFrozenNode(node)) return [];
  const dynamicExpenseNode =
    instance.businessType === "expense_claim" &&
    node.candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE;
  return candidates.filter((userId) => {
    const { globalRoleKeys, projectRoleKeys } = approvalActorScopes(facts, instance.projectId, userId);
    const isGlobalSuperAdmin = facts.globalSuperAdminUserIds.has(userId);
    if (dynamicContractV2) {
      return (
        resolveContractV2DutyRole(node, { globalRoleKeys, projectRoleKeys }, isGlobalSuperAdmin) ===
        roleKey
      );
    }
    const identity = dynamicExpenseNode
      ? resolveExpenseParallelDutyIdentity({
          node: node as FrozenApprovalNode & { candidatePolicy?: unknown },
          actorUserId: userId,
          actorRoleScopes: { globalRoleKeys, projectRoleKeys, isGlobalSuperAdmin }
        })
      : resolveApprovalReviewIdentity({
          node: node as FrozenApprovalNode,
          actorUserId: userId,
          actorRoleKeys: [...globalRoleKeys, ...projectRoleKeys],
          actorRoleScopes: { globalRoleKeys, projectRoleKeys },
          legacyContractRoute: instance.businessType === "contract_version"
        });
    return identity?.approvedRoleKey === roleKey && !identity.viaAssignment;
  });
}

function buildImpact(
  instance: MappedApprovalInstance,
  change: { userId: string },
  users: UserRow[],
  directFacts: DirectFacts,
  delegations: DelegationRow[],
  enforceActionGuardEligibility = false
) {
  if (!instance.parsedNode || !hasValidBusinessScope(instance)) {
    return {
      approvalInstanceId: instance.id,
      businessType: instance.businessType,
      businessId: instance.businessId,
      projectId: instance.projectId,
      currentNodeIndex: instance.currentNodeIndex,
      currentNodeName: instance.parsedNode?.name ?? null,
      mode: instance.parsedNode?.mode ?? null,
      pendingRoleKeys: instance.parsedNode?.pendingRoleKeys ?? [],
      blocking: true,
      reasonCode: "invalid_approval_instance_data" as const,
      roleCoverage: []
    };
  }

  const activeUserIds = new Set(users.filter((user) => user.isActive).map((user) => user.id));
  const supportsIndirect = supportsIndirectApproval(instance.businessType);
  const directRoleByUser = new Map<string, RoleKey>();
  for (const roleKey of instance.parsedNode.roleKeys) {
    for (const userId of directUsersForApprovalRole(directFacts, instance, roleKey)) {
      if (!directRoleByUser.has(userId)) directRoleByUser.set(userId, roleKey);
    }
  }
  const assignmentRoleByUser = new Map<string, RoleKey>();
  if (supportsIndirect) {
    for (const assignment of instance.parsedNode.assignments) {
      if (
        activeUserIds.has(assignment.toUserId) &&
        !directRoleByUser.has(assignment.toUserId) &&
        !assignmentRoleByUser.has(assignment.toUserId) &&
        (!enforceActionGuardEligibility ||
          isApprovalActionGuardEligible(
            instance,
            assignment.toUserId,
            users,
            directFacts,
            delegations
          ))
      ) {
        assignmentRoleByUser.set(assignment.toUserId, assignment.fromRoleKey);
      }
    }
  }
  const anyRoleSelfReview = allowsAnyBusinessRoleDirectSelfReview(instance);
  const roleCoverage = instance.parsedNode.pendingRoleKeys.map((roleKey) => {
    const rawDirect = directUsersForApprovalRole(directFacts, instance, roleKey);
    const roleAllowsSelfReview =
      LEADER_ROLE_KEYS.has(roleKey) || (anyRoleSelfReview && roleKey !== "super_admin");
    const directSelfReviewAllowed = (userId: string) =>
      userId !== instance.applicantUserId || roleAllowsSelfReview;
    const directApproverUserIdsAfter = stableText(
      [...directRoleByUser.entries()]
        .filter(
          ([userId, selectedRoleKey]) =>
            selectedRoleKey === roleKey && directSelfReviewAllowed(userId)
        )
        .map(([userId]) => userId)
    );
    const assignmentApproverUserIds = supportsIndirect
      ? stableText(
          [...assignmentRoleByUser.entries()]
            .filter(
              ([userId, selectedRoleKey]) =>
                selectedRoleKey === roleKey && userId !== instance.applicantUserId
            )
            .map(([userId]) => userId)
        )
      : [];
    const delegationApproverUserIds = supportsIndirect
      ? stableText(
          delegations
            .filter(
              (delegation) =>
                activeUserIds.has(delegation.fromUserId) &&
                activeUserIds.has(delegation.toUserId) &&
                directRoleByUser.get(delegation.fromUserId) === roleKey &&
                !directRoleByUser.has(delegation.toUserId) &&
                !assignmentRoleByUser.has(delegation.toUserId) &&
                delegation.toUserId !== instance.applicantUserId
            )
            .map((delegation) => delegation.toUserId)
        )
      : [];
    const allApprovers = stableText([
      ...directApproverUserIdsAfter,
      ...assignmentApproverUserIds,
      ...delegationApproverUserIds
    ]);
    return {
      roleKey,
      targetStillDirectAfter: rawDirect.includes(change.userId),
      otherDirectApproverUserIds: directApproverUserIdsAfter.filter(
        (userId) => userId !== change.userId
      ),
      directApproverUserIdsAfter,
      assignmentApproverUserIds,
      delegationApproverUserIds,
      requiresSelfReviewConfirmation:
        directApproverUserIdsAfter.includes(instance.applicantUserId) && roleAllowsSelfReview,
      executable: allApprovers.length > 0
    };
  });
  const executionSemanticsUnsafe =
    instance.parsedNode.mode === "all" && instance.parsedNode.roleKeys.length > 1;
  const executableByCoverage =
    instance.parsedNode.mode === "any"
      ? roleCoverage.some((coverage) => coverage.executable)
      : roleCoverage.every((coverage) => coverage.executable);
  const executable = !executionSemanticsUnsafe && executableByCoverage;
  return {
    approvalInstanceId: instance.id,
    businessType: instance.businessType,
    businessId: instance.businessId,
    projectId: instance.projectId,
    currentNodeIndex: instance.currentNodeIndex,
    currentNodeName: instance.parsedNode.name,
    mode: instance.parsedNode.mode,
    pendingRoleKeys: instance.parsedNode.pendingRoleKeys,
    blocking: !executable,
    reasonCode: executable
      ? null
      : executionSemanticsUnsafe
        ? ("approval_execution_semantics_not_safe" as const)
        : ("no_executable_current_approver" as const),
    roleCoverage
  };
}

function collectCandidateNodeIndexes(instance: MappedApprovalInstance): number[] | null {
  if (
    !Array.isArray(instance.frozenNodes) ||
    !Number.isInteger(instance.currentNodeIndex) ||
    instance.currentNodeIndex < 0 ||
    instance.currentNodeIndex >= instance.frozenNodes.length
  ) {
    return null;
  }
  if (isParallelApprovalRound(instance.frozenNodes)) {
    const activeIndexes = activeApprovalNodeIndexes(
      instance.frozenNodes,
      instance.currentNodeIndex
    ).filter((nodeIndex) => !isSkippedFrozenNode((instance.frozenNodes as unknown[])[nodeIndex]));
    return activeIndexes.length > 0 ? activeIndexes : null;
  }
  const indexes: number[] = [];
  for (
    let nodeIndex = instance.currentNodeIndex;
    nodeIndex < instance.frozenNodes.length;
    nodeIndex += 1
  ) {
    if (isSkippedFrozenNode(instance.frozenNodes[nodeIndex])) continue;
    indexes.push(nodeIndex);
  }
  return indexes.length > 0 ? indexes : null;
}

function collectRelevantAdditionNodes(
  instances: MappedApprovalInstance[],
  change: NormalizedRoleAdditionChange
): MappedApprovalInstance[] {
  const relevant: MappedApprovalInstance[] = [];
  for (const instance of instances) {
    if (
      change.scope === "project" &&
      (instance.businessScope === "company" ||
        (instance.projectId && instance.projectId !== change.projectId))
    ) {
      continue;
    }
    const candidateIndexes = collectCandidateNodeIndexes(instance);
    if (!candidateIndexes) {
      relevant.push({ ...instance, parsedNode: null });
      continue;
    }
    for (const nodeIndex of candidateIndexes) {
      const allowedRoles = approvalRoleSetForBusinessType(instance.businessType);
      const parsedNode = allowedRoles ? parseNodeAt(instance, nodeIndex, allowedRoles) : null;
      const mayUnlockFrozenAssignment =
        supportsIndirectApproval(instance.businessType) &&
        allowedRoles?.has(change.roleKey) &&
        parsedNode?.assignments.some((assignment) => assignment.toUserId === change.userId);
      if (
        !parsedNode ||
        parsedNode.roleKeys.includes(change.roleKey) ||
        mayUnlockFrozenAssignment
      ) {
        relevant.push({ ...instance, currentNodeIndex: nodeIndex, parsedNode });
      }
    }
  }
  return relevant;
}

function collectRelevantRemovalNodes(
  instances: MappedApprovalInstance[],
  change: NormalizedRoleRemovalChange
): MappedApprovalInstance[] {
  const relevant: MappedApprovalInstance[] = [];
  for (const instance of instances) {
    if (
      change.scope === "project" &&
      (instance.businessScope === "company" ||
        (instance.projectId && instance.projectId !== change.projectId))
    ) {
      continue;
    }
    const candidateIndexes = collectCandidateNodeIndexes(instance);
    if (!candidateIndexes) {
      relevant.push({ ...instance, parsedNode: null });
      continue;
    }
    for (const nodeIndex of candidateIndexes) {
      const parsedNode = parseNodeAt(
        instance,
        nodeIndex,
        spotApprovalRoleSetForBusinessType(instance.businessType) ?? undefined
      );
      if (!parsedNode || parsedNode.pendingRoleKeys.includes(change.roleKey as RoleKey)) {
        relevant.push({ ...instance, currentNodeIndex: nodeIndex, parsedNode });
      }
    }
  }
  return relevant;
}

function approvalRoleSetForBusinessType(
  businessType: string
): ReadonlySet<RoleKey> | null {
  if (!SUPPORTED_BUSINESS_TYPES.includes(businessType as SupportedBusinessType)) return null;
  return APPROVAL_ROLE_SETS_BY_BUSINESS_TYPE[businessType as SupportedBusinessType];
}

function spotApprovalRoleSetForBusinessType(businessType: string): ReadonlySet<RoleKey> | null {
  if (!SPOT_BUSINESS_TYPES.includes(businessType as (typeof SPOT_BUSINESS_TYPES)[number])) {
    return null;
  }
  return approvalRoleSetForBusinessType(businessType);
}

function supportsIndirectApproval(businessType: string) {
  return INDIRECT_APPROVAL_BUSINESS_TYPES.has(businessType);
}

function isApprovalActionGuardEligible(
  instance: MappedApprovalInstance,
  userId: string,
  users: UserRow[],
  directFacts: DirectFacts,
  delegations: DelegationRow[]
): boolean {
  if (!hasValidBusinessScope(instance) || !users.some((user) => user.id === userId && user.isActive)) {
    return false;
  }
  const allowedRoles = approvalRoleSetForBusinessType(instance.businessType);
  if (!allowedRoles) return false;
  const hasAllowedDirectRole = (candidateUserId: string) =>
    [...allowedRoles].some((roleKey) =>
      directUsersForApprovalRole(directFacts, instance, roleKey).includes(candidateUserId)
    );
  if (hasAllowedDirectRole(userId)) return true;
  if (!supportsIndirectApproval(instance.businessType)) return false;

  const activeUserIds = new Set(users.filter((user) => user.isActive).map((user) => user.id));
  return delegations.some(
    (delegation) =>
      delegation.toUserId === userId &&
      activeUserIds.has(delegation.fromUserId) &&
      activeUserIds.has(delegation.toUserId) &&
      hasAllowedDirectRole(delegation.fromUserId)
  );
}

function resolveUserOnNode(
  instance: MappedApprovalInstance,
  userId: string,
  users: UserRow[],
  directFacts: DirectFacts,
  delegations: DelegationRow[]
): RoleAdditionResolution {
  const none: RoleAdditionResolution = {
    channel: null,
    roleKey: null,
    canReview: false,
    requiresSelfReviewConfirmation: false
  };
  const node = instance.parsedNode;
  if (!node || !hasValidBusinessScope(instance) || !users.some((user) => user.id === userId && user.isActive)) {
    return none;
  }
  const directRoleByUser = new Map<string, RoleKey>();
  for (const roleKey of node.roleKeys) {
    for (const directUserId of directUsersForApprovalRole(directFacts, instance, roleKey)) {
      if (!directRoleByUser.has(directUserId)) directRoleByUser.set(directUserId, roleKey);
    }
  }
  const directRole = directRoleByUser.get(userId);
  if (directRole) {
    const requiresSelfReviewConfirmation =
      userId === instance.applicantUserId &&
      (LEADER_ROLE_KEYS.has(directRole) ||
        (allowsAnyBusinessRoleDirectSelfReview(instance) && directRole !== "super_admin"));
    return {
      channel: "direct",
      roleKey: directRole,
      canReview: userId !== instance.applicantUserId || requiresSelfReviewConfirmation,
      requiresSelfReviewConfirmation
    };
  }
  if (!supportsIndirectApproval(instance.businessType)) return none;
  const assignment = node.assignments.find((item) => item.toUserId === userId);
  if (
    assignment &&
    isApprovalActionGuardEligible(instance, userId, users, directFacts, delegations)
  ) {
    return {
      channel: "assignment",
      roleKey: assignment.fromRoleKey,
      canReview: userId !== instance.applicantUserId,
      requiresSelfReviewConfirmation: false
    };
  }
  const activeUserIds = new Set(users.filter((user) => user.isActive).map((user) => user.id));
  for (const roleKey of node.roleKeys) {
    const delegated = delegations.some(
      (delegation) =>
        delegation.toUserId === userId &&
        activeUserIds.has(delegation.fromUserId) &&
        activeUserIds.has(delegation.toUserId) &&
        directRoleByUser.get(delegation.fromUserId) === roleKey
    );
    if (delegated) {
      return {
        channel: "delegation",
        roleKey,
        canReview: userId !== instance.applicantUserId,
        requiresSelfReviewConfirmation: false
      };
    }
  }
  return none;
}

function hasActiveGlobalSuperAdmin(
  users: UserRow[],
  positions: PositionRow[],
  userPositions: UserPositionRow[]
) {
  const activeIds = new Set(users.filter((user) => user.isActive).map((user) => user.id));
  const adminPositionIds = new Set(
    positions.filter((position) => position.key === "super_admin").map((position) => position.id)
  );
  return userPositions.some(
    (assignment) =>
      assignment.projectId === null &&
      adminPositionIds.has(assignment.positionId) &&
      activeIds.has(assignment.userId)
  );
}

function excludingRoleAssignments(
  client: PermissionImpactClient,
  excludedUserPositionIds: ReadonlySet<string>,
  excludedProjectMemberIds: ReadonlySet<string>
): PermissionImpactClient {
  const findUserPositions = client.userPosition.findMany.bind(client.userPosition) as (
    args: unknown
  ) => Promise<UserPositionRow[]>;
  const findProjectMembers = client.projectMember.findMany.bind(client.projectMember) as (
    args: unknown
  ) => Promise<ProjectMemberRow[]>;
  return {
    user: client.user,
    position: client.position,
    userPosition: {
      findMany: async (args: unknown) =>
        (await findUserPositions(args)).filter(
          (assignment) => !excludedUserPositionIds.has(assignment.id)
        )
    },
    projectMember: {
      findMany: async (args: unknown) =>
        (await findProjectMembers(args)).filter(
          (assignment) => !excludedProjectMemberIds.has(assignment.id)
        )
    },
    project: client.project,
    approvalInstance: client.approvalInstance,
    approvalDelegation: client.approvalDelegation,
    contractVersion: client.contractVersion,
    contract: client.contract,
    settlement: client.settlement,
    paymentRequest: client.paymentRequest,
    paymentPlan: client.paymentPlan,
    spotProcurementVersion: client.spotProcurementVersion,
    spotProcurement: client.spotProcurement,
    spotProcurementPayment: client.spotProcurementPayment,
    generalProcurement: client.generalProcurement,
    expenseClaim: client.expenseClaim,
    contractWorkCompletion: client.contractWorkCompletion,
    temporaryContractAdvance: client.temporaryContractAdvance,
    temporaryContractAdvanceExpenseConversion: client.temporaryContractAdvanceExpenseConversion,
    externalContractApplication: client.externalContractApplication,
    outboundLoan: client.outboundLoan,
    outboundLoanWriteOff: client.outboundLoanWriteOff,
    companyTransfer: client.companyTransfer,
    fundAccountBalanceRegistration: client.fundAccountBalanceRegistration,
    registeredPrincipalReturnApplication: client.registeredPrincipalReturnApplication
  } as unknown as PermissionImpactClient;
}

function cachedPermissionImpactClient(client: PermissionImpactClient): PermissionImpactClient {
  const cachedDelegate = <T extends { findMany: (...args: never[]) => unknown } | undefined>(
    delegate: T
  ) => {
    if (!delegate || typeof delegate.findMany !== "function") return undefined;
    const cache = new Map<string, unknown>();
    return {
      findMany: (...args: never[]) => {
        const key = JSON.stringify(stableValue(args));
        if (!cache.has(key)) {
          cache.set(key, delegate.findMany(...args));
        }
        return cache.get(key);
      }
    };
  };
  return {
    user: cachedDelegate(client.user),
    position: cachedDelegate(client.position),
    userPosition: cachedDelegate(client.userPosition),
    projectMember: cachedDelegate(client.projectMember),
    project: cachedDelegate(client.project),
    approvalInstance: cachedDelegate(client.approvalInstance),
    approvalDelegation: cachedDelegate(client.approvalDelegation),
    contractVersion: cachedDelegate(client.contractVersion),
    contract: cachedDelegate(client.contract),
    settlement: cachedDelegate(client.settlement),
    paymentRequest: cachedDelegate(client.paymentRequest),
    paymentPlan: cachedDelegate(client.paymentPlan),
    spotProcurementVersion: cachedDelegate(client.spotProcurementVersion),
    spotProcurement: cachedDelegate(client.spotProcurement),
    spotProcurementPayment: cachedDelegate(client.spotProcurementPayment),
    generalProcurement: cachedDelegate(client.generalProcurement),
    expenseClaim: cachedDelegate(client.expenseClaim),
    contractWorkCompletion: cachedDelegate(client.contractWorkCompletion),
    temporaryContractAdvance: cachedDelegate(client.temporaryContractAdvance),
    temporaryContractAdvanceExpenseConversion: cachedDelegate(
      client.temporaryContractAdvanceExpenseConversion
    ),
    externalContractApplication: cachedDelegate(client.externalContractApplication),
    outboundLoan: cachedDelegate(client.outboundLoan),
    outboundLoanWriteOff: cachedDelegate(client.outboundLoanWriteOff),
    companyTransfer: cachedDelegate(client.companyTransfer),
    fundAccountBalanceRegistration: cachedDelegate(client.fundAccountBalanceRegistration),
    registeredPrincipalReturnApplication: cachedDelegate(
      client.registeredPrincipalReturnApplication
    )
  } as unknown as PermissionImpactClient;
}

function hashSnapshot(value: unknown) {
  const canonical = stableValue(value);
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (value instanceof Date) return value.toISOString();
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort(compareText)
        .map((key) => [key, stableValue(value[key])])
    );
  }
  return value;
}

function stableText(values: Iterable<string>) {
  return [...new Set(values)].sort(compareText);
}

function uniqueInOrder<T>(values: T[], key: (value: T) => string) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const stableKey = key(value);
    if (seen.has(stableKey)) return false;
    seen.add(stableKey);
    return true;
  });
}

function stableRows<T>(values: T[], key: (value: T) => string) {
  return [...values].sort((left, right) => compareText(key(left), key(right)));
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
