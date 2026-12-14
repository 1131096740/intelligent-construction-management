import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canPerform, type RoleKey } from "@jiangkong/shared-domain";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound
} from "../approval/parallel-approval-protocol";
import { dbMoneyToBigInt, moneyCentsToApi } from "../money/decimal-money";
import {
  assertProjectFinancingQuotaApprovalLifecycle,
  indexProjectFinancingQuotaApprovalInstances,
  type FinancingQuotaApprovalInstanceSnapshot
} from "./project-financing-quota-approval";

export interface ProjectFinancingQuotaPendingDuty {
  nodeIndex: number;
  name: string;
  roleKeys: RoleKey[];
  requiresSelfReviewConfirmation: boolean;
}
import {
  loadActorRoleKeys,
  type ProjectDependencies
} from "./project-common";
import {
  type FinancingQuotaLedgerRow,
  financingQuotaLifecycleToken
} from "./project-financing-quota-lifecycle";

export interface FinancingQuotaUsageGroupProjection {
  executionType: string;
  executionId: string;
  businessType: string;
  businessId: string;
  occurredAt: string;
  projectCashNetAmountCents: string;
  financingQuotaNetAmountCents: string;
  currentQuotaDebitAmountCents: string;
  currentQuotaCreditAmountCents: string;
  currentQuotaNetAmountCents: string;
}

function financingQuotaReadAction(input: {
  key: string;
  label: string;
  kind: "primary" | "danger";
  requiredAction: string;
  enabled: boolean;
  disabledReason: string | null;
  requiresPassword?: boolean;
  requiresSelfReviewConfirmation?: boolean;
  requiresFile?: boolean;
}) {
  return {
    key: input.key,
    label: input.label,
    kind: input.kind,
    enabled: input.enabled,
    disabledReason: input.enabled ? null : input.disabledReason,
    requiredAction: input.requiredAction,
    ...(input.requiresPassword ? { requiresPassword: true } : {}),
    ...(input.requiresFile ? { requiresFile: true } : {}),
    ...(input.requiresSelfReviewConfirmation
      ? { requiresSelfReviewConfirmation: true }
      : {})
  };
}

function financingQuotaReviewDisabledReason(input: {
  quotaStatus: string;
  currentApproval: FinancingQuotaApprovalInstanceSnapshot | null;
  hasActiveNode: boolean;
  actorApprovalRole: RoleKey | null;
  actorRoleKeys: RoleKey[];
  blockedBySelfReview: boolean;
}) {
  if (input.quotaStatus !== "approval_pending") {
    return "当前项目垫资额度状态不可审批";
  }
  if (!input.currentApproval || input.currentApproval.status !== "in_progress") {
    return "项目垫资额度审批实例不存在或已结束";
  }
  if (!input.hasActiveNode) {
    return "项目垫资额度当前审批节点无效";
  }
  if (!canPerform("project.financing_quota.approve", input.actorRoleKeys)) {
    return "当前账号无项目垫资额度审批权限";
  }
  if (!input.actorApprovalRole) {
    return "当前账号不是项目垫资额度当前审批节点处理人";
  }
  if (input.blockedBySelfReview) {
    return "项目垫资额度申请人只能独立审批财务主管节点";
  }
  return null;
}

function projectFinancingQuotaStatusLabel(status: string, isExpired: boolean) {
  if (status === "approved" && isExpired) return "已过期";
  return ({
    approval_pending: "审批中",
    approved: "已批准",
    rejected: "已驳回",
    terminated: "已终止"
  } as Record<string, string>)[status] ?? "状态异常";
}

function indexProjectFinancingQuotaUsageGroups(
  allocations: FinancingQuotaLedgerRow[]
) {
  const rowsByExecution = new Map<string, FinancingQuotaLedgerRow[]>();
  for (const allocation of allocations) {
    const key = `${allocation.executionType}\u0000${allocation.executionId}`;
    const rows = rowsByExecution.get(key) ?? [];
    rows.push(allocation);
    rowsByExecution.set(key, rows);
  }
  const result = new Map<string, FinancingQuotaUsageGroupProjection[]>();
  for (const rows of rowsByExecution.values()) {
    const first = rows[0];
    if (!first) continue;
    if (rows.some((row) =>
      row.projectId !== first.projectId ||
      row.businessType !== first.businessType ||
      row.businessId !== first.businessId
    )) {
      throw new ConflictException("同一实付编号绑定了不一致的项目资金业务对象");
    }
    let projectCashNet = 0n;
    let financingQuotaNet = 0n;
    let occurredAt = first.occurredAt;
    const quotaAmounts = new Map<string, { debit: bigint; credit: bigint }>();
    for (const allocation of rows) {
      const amountCents = dbMoneyToBigInt(
        allocation.amountCents,
        "项目资金分配金额"
      );
      const signedAmount = allocation.direction === "credit"
        ? -amountCents
        : amountCents;
      if (allocation.sourceType === "project_cash") {
        projectCashNet += signedAmount;
      } else if (allocation.sourceType === "financing_quota") {
        financingQuotaNet += signedAmount;
        if (allocation.sourceId) {
          const current = quotaAmounts.get(allocation.sourceId) ?? {
            debit: 0n,
            credit: 0n
          };
          current[allocation.direction === "credit" ? "credit" : "debit"] +=
            amountCents;
          quotaAmounts.set(allocation.sourceId, current);
        }
      }
      if (allocation.occurredAt > occurredAt) occurredAt = allocation.occurredAt;
    }
    for (const [quotaId, currentQuota] of quotaAmounts) {
      const groups = result.get(quotaId) ?? [];
      groups.push({
        executionType: first.executionType,
        executionId: first.executionId,
        businessType: first.businessType,
        businessId: first.businessId,
        occurredAt: occurredAt.toISOString(),
        projectCashNetAmountCents: moneyCentsToApi(projectCashNet),
        financingQuotaNetAmountCents: moneyCentsToApi(financingQuotaNet),
        currentQuotaDebitAmountCents: moneyCentsToApi(currentQuota.debit),
        currentQuotaCreditAmountCents: moneyCentsToApi(currentQuota.credit),
        currentQuotaNetAmountCents: moneyCentsToApi(
          currentQuota.debit - currentQuota.credit
        )
      });
      result.set(quotaId, groups);
    }
  }
  return result;
}

export async function getProjectFinancingQuotaWorkbench(deps: Pick<ProjectDependencies, "funding" | "prisma">, projectId: string, actorUserId: string) {
  const readAt = new Date();
  return deps.prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true, code: true, name: true }
    });
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }

    const [
      quotas,
      allocations,
      actorRoleKeys,
      projectCashReceipts,
      affiliateRemittances
    ] = await Promise.all([
      tx.projectFinancingQuota.findMany({
        where: { projectId: project.id },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }]
      }),
      tx.projectFundingAllocation.findMany({
        where: { projectId: project.id },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }, { id: "asc" }]
      }),
      loadActorRoleKeys(tx, actorUserId, project.id),
      tx.projectReceipt.findMany({
        where: {
          projectId: project.id,
          voidedAt: null,
          sourceType: { in: ["general_contractor_payment", "other"] }
        },
        select: { amountCents: true }
      }),
      tx.projectUpstreamFundFact.findMany({
        where: {
          projectId: project.id,
          factType: "affiliate_remittance_to_company",
          status: "confirmed"
        },
        select: { amountCents: true, effectDirection: true }
      })
    ]);
    const quotaIds = quotas.map((quota) => quota.id);
    const approvalInstances = quotaIds.length
      ? await tx.approvalInstance.findMany({
          where: {
            businessType: "project_financing_quota",
            flowType: "project_financing_quota.approve",
            businessId: { in: quotaIds }
          },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }]
        })
      : [];
    const userIds = Array.from(new Set(quotas.flatMap((quota) => [
      quota.requestedByUserId,
      quota.approvedByUserId,
      quota.terminatedByUserId
    ]).filter((userId): userId is string => Boolean(userId))));
    const users = userIds.length
      ? await tx.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true }
        })
      : [];
    const userNameById = new Map(users.map((user) => [user.id, user.name]));
    const approvalByQuotaId = indexProjectFinancingQuotaApprovalInstances(
      approvalInstances
    );
    const { allocationSummary } = deps.funding.assertFundingLedgerCoverage({
      receipts: projectCashReceipts,
      affiliateRemittances,
      quotas,
      allocations
    });
    const usageGroupsByQuotaId = indexProjectFinancingQuotaUsageGroups(
      allocations
    );

    const rows = quotas.map((quota) => {
      const amountCents = dbMoneyToBigInt(quota.amountCents, "项目垫资额度");
      const sourceKey = `financing_quota:${quota.id}`;
      const netUsedAmountCents = allocationSummary.netUsedBySource.get(sourceKey) ?? 0n;
      if (netUsedAmountCents > amountCents) {
        throw new ConflictException("项目垫资额度累计占用超过批准金额");
      }
      const isExpired = quota.validUntil !== null && quota.validUntil < readAt;
      const availableAmountCents =
        quota.status === "approved" && !isExpired
          ? amountCents - netUsedAmountCents
          : 0n;
      const {
        instance: currentApproval,
        nodes
      } = assertProjectFinancingQuotaApprovalLifecycle(
        quota,
        approvalByQuotaId.get(quota.id)
      );
      const isParallel = isParallelApprovalRound(nodes);
      const activeIndexes = currentApproval.status === "in_progress"
        ? activeApprovalNodeIndexes(nodes, currentApproval.currentNodeIndex)
        : [];
      const currentNode = currentApproval.status === "in_progress"
        ? nodes[currentApproval.currentNodeIndex] ?? null
        : null;
      const selfReview = currentApproval.applicantUserId === actorUserId;
      const hasApprovePermission = canPerform(
        "project.financing_quota.approve",
        actorRoleKeys
      );
      const pendingDuties: ProjectFinancingQuotaPendingDuty[] = [];
      let anyMatchedRole: RoleKey | null = null;
      let blockedBySelfReview = false;
      if (
        quota.status === "approval_pending" &&
        currentApproval.status === "in_progress" &&
        hasApprovePermission
      ) {
        for (const nodeIndex of activeIndexes) {
          const node = nodes[nodeIndex];
          if (!node) continue;
          const matchedRole = node.roleKeys.find((roleKey) =>
            actorRoleKeys.includes(roleKey)
          );
          if (!matchedRole) continue;
          if (!anyMatchedRole) anyMatchedRole = matchedRole;
          const dutySelfReviewAllowed =
            selfReview &&
            quota.requestedByRoleKey === "finance_director" &&
            nodeIndex === 0 &&
            matchedRole === "finance_director";
          if (selfReview && !dutySelfReviewAllowed) {
            blockedBySelfReview = true;
            continue;
          }
          pendingDuties.push({
            nodeIndex,
            name: node.name,
            roleKeys: [...node.roleKeys],
            requiresSelfReviewConfirmation: dutySelfReviewAllowed
          });
        }
      }
      const primaryDuty = pendingDuties[0] ?? null;
      const reviewEnabled = pendingDuties.length > 0;
      const terminateEnabled =
        quota.status === "approved" &&
        currentApproval.status === "approved" &&
        canPerform("project.financing_quota.terminate", actorRoleKeys);

      return {
        id: quota.id,
        amountCents: moneyCentsToApi(amountCents),
        reason: quota.reason,
        validUntil: quota.validUntil?.toISOString() ?? null,
        requestedByName: userNameById.get(quota.requestedByUserId) ?? null,
        approvedByName: quota.approvedByUserId
          ? userNameById.get(quota.approvedByUserId) ?? null
          : null,
        approvedAt: quota.approvedAt?.toISOString() ?? null,
        status: quota.status,
        statusLabel: projectFinancingQuotaStatusLabel(quota.status, isExpired),
        isExpired,
        terminatedAt: quota.terminatedAt?.toISOString() ?? null,
        terminatedByName: quota.terminatedByUserId
          ? userNameById.get(quota.terminatedByUserId) ?? null
          : null,
        terminationReason: quota.terminationReason ?? null,
        createdAt: quota.createdAt.toISOString(),
        updatedAt: quota.updatedAt.toISOString(),
        netUsedAmountCents: moneyCentsToApi(netUsedAmountCents),
        availableAmountCents: moneyCentsToApi(availableAmountCents),
        currentApproval: {
          status: currentApproval.status,
          currentNodeIndex: currentApproval.currentNodeIndex,
          currentNodeName:
            currentApproval.status === "in_progress"
              ? (isParallel ? "并联审批" : (currentNode?.name ?? null))
              : null,
          updatedAt: currentApproval.updatedAt.toISOString(),
          isParallel,
          pendingDuties
        },
        lifecycleToken: financingQuotaLifecycleToken(
          quota,
          currentApproval,
          netUsedAmountCents
        ),
        reviewAction: financingQuotaReadAction({
          key: "review_financing_quota",
          label: "审批垫资额度",
          kind: "primary",
          requiredAction: "project.financing_quota.approve",
          enabled: reviewEnabled,
          disabledReason: financingQuotaReviewDisabledReason({
            quotaStatus: quota.status,
            currentApproval,
            hasActiveNode: isParallel ? activeIndexes.length > 0 : Boolean(currentNode),
            actorApprovalRole: anyMatchedRole,
            actorRoleKeys,
            blockedBySelfReview: !reviewEnabled && blockedBySelfReview
          }),
          requiresPassword: true,
          requiresSelfReviewConfirmation: Boolean(
            primaryDuty?.requiresSelfReviewConfirmation
          )
        }),
        terminateAction: financingQuotaReadAction({
          key: "terminate_financing_quota",
          label: "终止垫资额度",
          kind: "danger",
          requiredAction: "project.financing_quota.terminate",
          enabled: terminateEnabled,
          disabledReason: terminateEnabled
            ? null
            : quota.status !== "approved"
              ? "只有已批准的项目垫资额度可以终止"
              : currentApproval?.status !== "approved"
                ? "项目垫资额度审批生命周期不完整"
                : "当前账号无项目垫资额度终止权限",
          requiresPassword: true
        }),
        usageGroups: usageGroupsByQuotaId.get(quota.id) ?? []
      };
    });

    return {
      project,
      readAt: readAt.toISOString(),
      policy: {
        allocationOrder: ["project_cash", "financing_quota"] as const,
        userSelectable: false
      },
      summary: {
        quotaAmountCents: moneyCentsToApi(rows.reduce(
          (total, row) => total + BigInt(row.amountCents),
          0n
        )),
        netUsedAmountCents: moneyCentsToApi(rows.reduce(
          (total, row) => total + BigInt(row.netUsedAmountCents),
          0n
        )),
        currentlyAvailableAmountCents: moneyCentsToApi(rows.reduce(
          (total, row) => total + BigInt(row.availableAmountCents),
          0n
        )),
        projectCashNetUsedAmountCents: moneyCentsToApi(
          allocationSummary.netUsedBySource.get("project_cash") ?? 0n
        )
      },
      requestAction: financingQuotaReadAction({
        key: "request_financing_quota",
        label: "申请垫资额度",
        kind: "primary",
        requiredAction: "project.financing_quota.request",
        enabled: false,
        disabledReason: "项目垫资额度申请已停止，实际到账请登记项目垫资",
        requiresFile: true
      }),
      rows
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
