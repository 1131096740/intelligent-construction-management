import { isApprovalOverdue, type RoleKey } from "@jiangkong/shared-domain";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerMode,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import type { PrismaService } from "../database/prisma.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import { formatStayedDuration, type IndependentWorkItemsScope } from "./independent-pending-work-items";
import type { WorkItem } from "./me.service";
import { workItemNoticeAt } from "./work-item-notice-order";

const SMS_COOLDOWN_MS = 300_000;
const IN_APP_COOLDOWN_MS = 600_000;
const REMINDER_BUSINESS = "approval_progress_reminder";
const REMINDER_SMS_ACTION = "approval_progress.sms_request";
const REMINDER_IN_APP_ACTION = "approval_progress.in_app_request";

function hasFindMany(prisma: PrismaService, modelName: string): boolean {
  const delegate = (prisma as unknown as Record<string, { findMany?: unknown }>)[modelName];
  return typeof delegate?.findMany === "function";
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function formatCents(cents: bigint | null | undefined, emptyText = "详见业务详情"): string {
  if (cents === null || cents === undefined) return emptyText;
  return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(cents, "金额"))}`;
}

function projectIdsWithRole(
  scopes: readonly IndependentWorkItemsScope[],
  roles: readonly RoleKey[]
): string[] {
  return scopes
    .filter((scope) => roles.some((role) => scope.roleKeys.includes(role)))
    .map((scope) => scope.projectId);
}

/**
 * 批量采集多步骤独立复核流程中当前用户的「即将到我」记录：
 * 覆盖 takeover_review、tax_fact_review、contract_economic_review、necessary_expense_reserve、project_fund_dispute。
 * 严格遵循红点互斥（仅进入 upcomingApproval，绝不进入 pending / navBadgeCounts）与草稿保密（不查询 draft）。
 */
export async function independentUpcomingApprovalWorkItems(input: {
  prisma: PrismaService;
  userId: string;
  scopes: readonly IndependentWorkItemsScope[];
  globalRoleKeys: readonly RoleKey[];
  projectNameById: ReadonlyMap<string, string>;
  evaluatedAt: Date;
}): Promise<WorkItem[]> {
  const { prisma, userId, scopes, globalRoleKeys, projectNameById, evaluatedAt } = input;
  if (globalRoleKeys.includes("super_admin")) return [];

  const hasGlobal = (role: RoleKey) => globalRoleKeys.includes(role);
  const visibleProjectIds = scopes.map((s) => s.projectId);
  const rolesByProject = new Map(scopes.map((s) => [s.projectId, s.roleKeys]));
  const projectHasRole = (projectId: string, role: RoleKey) =>
    Boolean(rolesByProject.get(projectId)?.includes(role));

  const financeDirectorProjects = projectIdsWithRole(scopes, ["finance_director"]);
  const contractDirectorProjects = projectIdsWithRole(scopes, ["contract_director"]);

  const projectName = (projectId: string | null | undefined) =>
    projectId ? (projectNameById.get(projectId) ?? "所属项目") : "公司日常";

  interface DraftUpcoming {
    item: WorkItem;
    applicantUserId?: string | null;
    roleRequest: RoleHolderLookupRequest;
    currentRoleSubtitle: string;
    currentRoleMode?: PendingHandlerMode;
  }

  const drafts: DraftUpcoming[] = [];

  const collectors: Array<() => Promise<void>> = [
    // 1. takeover_review (3步串联：出纳填期初已付 -> 财务主管复核 -> 合同部主管复核并归档)
    async () => {
      if (!hasFindMany(prisma, "contractTakeover") || !visibleProjectIds.length) return;
      const isGlobalFinanceDirector = hasGlobal("finance_director");
      const isGlobalFinanceStaff = hasGlobal("finance_staff");
      const hasAnyContractDirector = hasGlobal("contract_director") || contractDirectorProjects.length > 0;
      if (!isGlobalFinanceDirector && !hasAnyContractDirector) return;

      const rows = await prisma.contractTakeover.findMany({
        where: {
          projectId: { in: visibleProjectIds },
          takeoverStatus: { in: ["pending_cashier", "pending_finance_review", "pending_finance"] }
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          takeoverStatus: true,
          submittedByUserId: true,
          createdByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      const takeoverContractIds = [...new Set(rows.map((r) => r.contractId).filter(Boolean))];
      const takeoverContracts =
        takeoverContractIds.length && hasFindMany(prisma, "contract")
          ? await prisma.contract.findMany({
              where: { id: { in: takeoverContractIds } },
              select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
            })
          : [];
      const takeoverContractById = new Map(takeoverContracts.map((c) => [c.id, c]));

      for (const row of rows) {
        const contract = takeoverContractById.get(row.contractId);
        const state = row.takeoverStatus;
        if (state !== "pending_cashier" && state !== "pending_finance" && state !== "pending_finance_review") {
          continue;
        }
        const canContractDirectorHere =
          hasGlobal("contract_director") || projectHasRole(row.projectId, "contract_director");

        let currentNodeIndex = 0;
        let myUpcomingNodeIndex: number | null = null;
        let myUpcomingNodeName: string | null = null;
        let currentNode = "";
        let roleRequest: RoleHolderLookupRequest;

        if (state === "pending_cashier" || state === "pending_finance") {
          currentNodeIndex = 0;
          currentNode = "出纳填期初已付";
          roleRequest = {
            key: `takeover:${row.id}`,
            roleKeys: ["finance_staff"],
            projectId: row.projectId,
            scope: "global"
          };
          // 若当前用户本身是出纳，则已在当前节点待办，不进即将到我
          if (isGlobalFinanceStaff) continue;
          if (isGlobalFinanceDirector) {
            myUpcomingNodeIndex = 1;
            myUpcomingNodeName = "财务主管复核";
          } else if (canContractDirectorHere) {
            myUpcomingNodeIndex = 2;
            myUpcomingNodeName = "合同部主管复核并归档";
          }
        } else {
          // pending_finance_review
          currentNodeIndex = 1;
          currentNode = "财务主管复核";
          roleRequest = {
            key: `takeover:${row.id}`,
            roleKeys: ["finance_director"],
            projectId: row.projectId,
            scope: "global"
          };
          if (isGlobalFinanceDirector) continue;
          if (canContractDirectorHere) {
            myUpcomingNodeIndex = 2;
            myUpcomingNodeName = "合同部主管复核并归档";
          }
        }

        if (myUpcomingNodeIndex === null || !myUpcomingNodeName) continue;

        const progressId = `independent:takeover_review:${row.id}`;
        const code = contract?.code ?? contract?.temporaryCode ?? "历史接管";
        const stayedAt = row.updatedAt ?? row.submittedAt ?? evaluatedAt;
        drafts.push({
          applicantUserId: row.submittedByUserId ?? row.createdByUserId,
          roleRequest,
          currentRoleSubtitle: `待${currentNode}`,
          item: {
            id: `upcoming:${progressId}`,
            approvalInstanceId: progressId,
            progressInstanceId: progressId,
            type: "approval",
            title: `历史合同接管复核：${contract?.name ?? code}`,
            summary: contract?.name ?? code,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            businessCode: code,
            businessType: "takeover_review",
            businessTypeLabel: "历史合同接管复核",
            progressBusinessType: "takeover_review",
            progressBusinessId: row.id,
            businessId: row.id,
            payerName: contract?.companyEntityName ?? null,
            payeeName: contract?.counterparty ?? null,
            amountText: "详见业务详情",
            currentNode,
            currentNodeIndex,
            totalNodeCount: 3,
            myUpcomingNodeIndex,
            myUpcomingNodeName,
            nodesAheadCount: myUpcomingNodeIndex - currentNodeIndex,
            stayedText: formatStayedDuration(stayedAt, evaluatedAt),
            submittedAt: (row.submittedAt ?? stayedAt).toISOString(),
            [workItemNoticeAt]: stayedAt,
            nextAction: "查看进度或催办",
            targetPath: `/历史合同接管?takeoverId=${encodeURIComponent(row.id)}`,
            tone: "primary",
            businessStatus: state,
            overdue: isApprovalOverdue(stayedAt, evaluatedAt),
            canHandle: false
          }
        });
      }
    },

    // 2. tax_fact_review (2步串联：财务复核 -> 合同部确认)
    async () => {
      if (!hasFindMany(prisma, "contractTaxFactRevision") || !contractDirectorProjects.length) return;
      const rows = await prisma.contractTaxFactRevision.findMany({
        where: {
          projectId: { in: contractDirectorProjects },
          status: "pending_finance_review",
          submittedAt: { not: null }
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          status: true,
          submittedByUserId: true,
          createdByUserId: true,
          submittedAt: true,
          updatedAt: true
        }
      });
      const taxContractIds = [...new Set(rows.map((r) => r.contractId).filter(Boolean))];
      const taxContracts =
        taxContractIds.length && hasFindMany(prisma, "contract")
          ? await prisma.contract.findMany({
              where: { id: { in: taxContractIds } },
              select: { id: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true }
            })
          : [];
      const taxContractById = new Map(taxContracts.map((c) => [c.id, c]));

      for (const row of rows) {
        if (row.status !== "pending_finance_review") continue;
        // 已是当前节点财务主管则不进入即将到我
        if (hasGlobal("finance_director") || projectHasRole(row.projectId, "finance_director")) continue;
        const contract = taxContractById.get(row.contractId);
        const progressId = `independent:tax_fact_review:${row.id}`;
        const code = contract?.code ?? contract?.temporaryCode ?? "税务信息";
        const stayedAt = row.updatedAt ?? row.submittedAt ?? evaluatedAt;
        drafts.push({
          applicantUserId: row.submittedByUserId ?? row.createdByUserId,
          roleRequest: {
            key: `tax:${row.id}`,
            roleKeys: ["finance_director"],
            projectId: row.projectId,
            scope: "any"
          },
          currentRoleSubtitle: "待财务复核",
          item: {
            id: `upcoming:${progressId}`,
            approvalInstanceId: progressId,
            progressInstanceId: progressId,
            type: "approval",
            title: `合同税务信息复核：${contract?.name ?? code}`,
            summary: contract?.name ?? code,
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            businessCode: code,
            businessType: "tax_fact_review",
            businessTypeLabel: "合同税务信息复核",
            progressBusinessType: "tax_fact_review",
            progressBusinessId: row.id,
            businessId: row.id,
            payerName: contract?.companyEntityName ?? null,
            payeeName: contract?.counterparty ?? null,
            amountText: "详见业务详情",
            currentNode: "财务复核",
            currentNodeIndex: 0,
            totalNodeCount: 2,
            myUpcomingNodeIndex: 1,
            myUpcomingNodeName: "合同部确认",
            nodesAheadCount: 1,
            stayedText: formatStayedDuration(stayedAt, evaluatedAt),
            submittedAt: (row.submittedAt ?? stayedAt).toISOString(),
            [workItemNoticeAt]: stayedAt,
            nextAction: "查看进度或催办",
            targetPath: row.contractId ? `/合同管理/${encodeURIComponent(row.contractId)}` : "/历史合同接管",
            tone: "primary",
            businessStatus: row.status,
            overdue: isApprovalOverdue(stayedAt, evaluatedAt),
            canHandle: false
          }
        });
      }
    },

    // 3. contract_economic_review (financeRequired=true 时 2步串联：合同部复核 -> 财务复核)
    async () => {
      if (!hasFindMany(prisma, "contractEconomicReview") || !financeDirectorProjects.length) return;
      const rows = await prisma.contractEconomicReview.findMany({
        where: {
          projectId: { in: financeDirectorProjects },
          status: "pending_review",
          financeRequired: true
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          status: true,
          financeRequired: true,
          preparedByUserId: true,
          createdAt: true
        }
      });

      for (const row of rows) {
        if (row.status !== "pending_review" || !row.financeRequired) continue;
        if (row.preparedByUserId === userId) continue;
        if (hasGlobal("contract_director") || projectHasRole(row.projectId, "contract_director")) continue;
        const progressId = `independent:contract_economic_review:${row.id}`;
        const stayedAt = row.createdAt ?? evaluatedAt;
        drafts.push({
          applicantUserId: row.preparedByUserId,
          roleRequest: {
            key: `econ:${row.id}`,
            roleKeys: ["contract_director"],
            projectId: row.projectId,
            scope: "any"
          },
          currentRoleSubtitle: "待合同部复核",
          item: {
            id: `upcoming:${progressId}`,
            approvalInstanceId: progressId,
            progressInstanceId: progressId,
            type: "approval",
            title: "履约范围复核",
            summary: "履约范围复核",
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            businessCode: "履约范围复核",
            businessType: "contract_economic_review",
            businessTypeLabel: "履约范围复核",
            progressBusinessType: "contract_economic_review",
            progressBusinessId: row.id,
            businessId: row.id,
            amountText: "详见业务详情",
            currentNode: "合同部复核",
            currentNodeIndex: 0,
            totalNodeCount: 2,
            myUpcomingNodeIndex: 1,
            myUpcomingNodeName: "财务复核",
            nodesAheadCount: 1,
            stayedText: formatStayedDuration(stayedAt, evaluatedAt),
            submittedAt: stayedAt.toISOString(),
            [workItemNoticeAt]: stayedAt,
            nextAction: "查看进度或催办",
            targetPath: `/合同工作台`,
            tone: "primary",
            businessStatus: row.status,
            overdue: isApprovalOverdue(stayedAt, evaluatedAt),
            canHandle: false
          }
        });
      }
    },

    // 4. necessary_expense_reserve (2步串联：项目经理核验 -> 财务主管确认)
    async () => {
      if (!hasFindMany(prisma, "projectNecessaryExpenseReserveEntry") || !financeDirectorProjects.length) return;
      const rows = await prisma.projectNecessaryExpenseReserveEntry.findMany({
        where: {
          status: "submitted",
          reserve: { projectId: { in: financeDirectorProjects } }
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          status: true,
          amountCents: true,
          reason: true,
          preparedByUserId: true,
          submittedByUserId: true,
          updatedAt: true,
          createdAt: true,
          reserve: { select: { projectId: true, businessCode: true, title: true } }
        }
      });

      for (const row of rows) {
        if (row.status !== "submitted" || !row.reserve?.projectId) continue;
        if (row.preparedByUserId === userId) continue;
        if (projectHasRole(row.reserve.projectId, "project_manager")) continue;
        const progressId = `independent:necessary_expense_reserve:${row.id}`;
        const stayedAt = row.updatedAt ?? row.createdAt ?? evaluatedAt;
        const code = row.reserve.businessCode || row.reserve.title || "必要费用准备";
        drafts.push({
          applicantUserId: row.submittedByUserId ?? row.preparedByUserId,
          roleRequest: {
            key: `reserve:${row.id}`,
            roleKeys: ["project_manager"],
            projectId: row.reserve.projectId,
            scope: "project"
          },
          currentRoleSubtitle: "待项目经理核验",
          item: {
            id: `upcoming:${progressId}`,
            approvalInstanceId: progressId,
            progressInstanceId: progressId,
            type: "approval",
            title: `必要费用准备确认：${row.reserve.title || code}`,
            summary: row.reason || row.reserve.title || code,
            projectId: row.reserve.projectId,
            projectName: projectName(row.reserve.projectId),
            businessCode: code,
            businessType: "necessary_expense_reserve",
            businessTypeLabel: "必要费用准备确认",
            progressBusinessType: "necessary_expense_reserve",
            progressBusinessId: row.id,
            businessId: row.id,
            amountText: formatCents(row.amountCents),
            currentNode: "项目经理核验",
            currentNodeIndex: 0,
            totalNodeCount: 2,
            myUpcomingNodeIndex: 1,
            myUpcomingNodeName: "财务主管确认",
            nodesAheadCount: 1,
            stayedText: formatStayedDuration(stayedAt, evaluatedAt),
            submittedAt: (row.createdAt ?? stayedAt).toISOString(),
            [workItemNoticeAt]: stayedAt,
            nextAction: "查看进度或催办",
            targetPath: `/必要费用准备?projectId=${encodeURIComponent(row.reserve.projectId)}`,
            tone: "primary",
            businessStatus: row.status,
            overdue: isApprovalOverdue(stayedAt, evaluatedAt),
            canHandle: false
          }
        });
      }
    },

    // 5. project_fund_dispute (2步串联：业务核验 -> 财务主管确认)
    async () => {
      if (!hasFindMany(prisma, "projectFundDisputeEntry") || !financeDirectorProjects.length) return;
      const rows = await prisma.projectFundDisputeEntry.findMany({
        where: {
          status: "submitted",
          dispute: { projectId: { in: financeDirectorProjects } }
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          status: true,
          amountCents: true,
          preparedByUserId: true,
          submittedByUserId: true,
          updatedAt: true,
          createdAt: true,
          dispute: { select: { projectId: true, businessCode: true, referenceCode: true, counterpartyNameSnapshot: true } }
        }
      });

      for (const row of rows) {
        if (row.status !== "submitted" || !row.dispute?.projectId) continue;
        if (row.preparedByUserId === userId || row.submittedByUserId === userId) continue;
        if (
          projectHasRole(row.dispute.projectId, "project_manager") ||
          hasGlobal("contract_director") ||
          projectHasRole(row.dispute.projectId, "contract_director")
        ) {
          continue;
        }
        const progressId = `independent:project_fund_dispute:${row.id}`;
        const stayedAt = row.updatedAt ?? row.createdAt ?? evaluatedAt;
        const code = row.dispute.businessCode || row.dispute.referenceCode || "项目争议资金";
        drafts.push({
          applicantUserId: row.submittedByUserId ?? row.preparedByUserId,
          roleRequest: {
            key: `dispute:${row.id}`,
            roleKeys: ["project_manager", "contract_director"],
            projectId: row.dispute.projectId,
            scope: "any"
          },
          currentRoleSubtitle: "待业务核验",
          item: {
            id: `upcoming:${progressId}`,
            approvalInstanceId: progressId,
            progressInstanceId: progressId,
            type: "approval",
            title: `项目争议资金确认：${code}`,
            summary: row.dispute.counterpartyNameSnapshot
              ? `${row.dispute.counterpartyNameSnapshot} · ${code}`
              : code,
            projectId: row.dispute.projectId,
            projectName: projectName(row.dispute.projectId),
            businessCode: code,
            businessType: "project_fund_dispute",
            businessTypeLabel: "项目争议资金确认",
            progressBusinessType: "project_fund_dispute",
            progressBusinessId: row.id,
            businessId: row.id,
            payeeName: row.dispute.counterpartyNameSnapshot ?? null,
            amountText: formatCents(row.amountCents),
            currentNode: "业务核验",
            currentNodeIndex: 0,
            totalNodeCount: 2,
            myUpcomingNodeIndex: 1,
            myUpcomingNodeName: "财务主管确认",
            nodesAheadCount: 1,
            stayedText: formatStayedDuration(stayedAt, evaluatedAt),
            submittedAt: (row.createdAt ?? stayedAt).toISOString(),
            [workItemNoticeAt]: stayedAt,
            nextAction: "查看进度或催办",
            targetPath: `/一般争议资金?projectId=${encodeURIComponent(row.dispute.projectId)}`,
            tone: "primary",
            businessStatus: row.status,
            overdue: isApprovalOverdue(stayedAt, evaluatedAt),
            canHandle: false
          }
        });
      }
    }
  ];

  await Promise.all(collectors.map((fn) => fn()));
  if (!drafts.length) return [];

  const applicantIds = [
    ...new Set(drafts.map((d) => d.applicantUserId).filter((id): id is string => Boolean(id)))
  ];
  const [roleHolders, applicantUsers] = await Promise.all([
    resolveRoleHolderNamesBatch(
      prisma,
      drafts.map((d) => d.roleRequest)
    ),
    applicantIds.length && typeof prisma.user?.findMany === "function"
      ? prisma.user.findMany({ where: { id: { in: applicantIds } }, select: { id: true, name: true } })
      : Promise.resolve([])
  ]);
  const applicantNameById = new Map(applicantUsers.map((u) => [u.id, u.name]));

  return drafts.map((draft) => {
    const names = roleHolders.get(draft.roleRequest.key) ?? [];
    const applicantName =
      (draft.applicantUserId ? applicantNameById.get(draft.applicantUserId) : undefined) ?? "经办人";
    draft.item.applicantName = applicantName;
    draft.item.handlerName = applicantName;
    draft.item.currentHandlerNames = names;
    draft.item.currentHandlerMode = names.length > 1 ? "any" : "single";
    draft.item.currentHandlerSubtitle = draft.currentRoleSubtitle;
    return draft.item;
  });
}

/**
 * 批量校验「即将到我」列表项当前活跃节点是否处于催办冷却期，并精确标注 `canRemind`。
 * 全程最多 2 次批量查询（ApprovalActionLog + AuditLog），零 N+1。
 */
export async function attachUpcomingCanRemindFlags(
  prisma: PrismaService,
  items: WorkItem[],
  evaluatedAt: Date
): Promise<void> {
  if (!items.length) return;
  const nowMs = evaluatedAt.getTime();
  const windowStart = new Date(nowMs - IN_APP_COOLDOWN_MS);

  const formalTargets: Array<{ item: WorkItem; instanceId: string }> = [];
  const independentTargets: Array<{ item: WorkItem; progressId: string }> = [];

  for (const item of items) {
    const progressId = item.progressInstanceId ?? item.approvalInstanceId;
    if (!progressId) {
      item.canRemind = false;
      continue;
    }
    if (progressId.startsWith("independent:")) {
      independentTargets.push({ item, progressId });
    } else {
      formalTargets.push({ item, instanceId: progressId });
    }
  }

  const [formalLogs, independentLogs] = await Promise.all([
    formalTargets.length && typeof prisma.approvalActionLog?.findMany === "function"
      ? prisma.approvalActionLog.findMany({
          where: {
            approvalInstanceId: { in: [...new Set(formalTargets.map((t) => t.instanceId))] },
            action: "remind",
            createdAt: { gte: windowStart }
          },
          select: { approvalInstanceId: true, createdAt: true, metadata: true }
        })
      : Promise.resolve([]),
    independentTargets.length && typeof prisma.auditLog?.findMany === "function"
      ? prisma.auditLog.findMany({
          where: {
            businessType: REMINDER_BUSINESS,
            businessId: { in: [...new Set(independentTargets.map((t) => t.progressId))] },
            action: { in: [REMINDER_SMS_ACTION, REMINDER_IN_APP_ACTION] },
            createdAt: { gte: windowStart }
          },
          select: { businessId: true, action: true, createdAt: true, metadata: true }
        })
      : Promise.resolve([])
  ]);

  const formalCooldownNodes = new Map<string, Set<number>>();
  for (const log of formalLogs) {
    const meta = asObj(log.metadata);
    const kind = meta.kind;
    if (kind !== "sms_request" && kind !== "in_app_request") continue;
    const cooldownMs = kind === "in_app_request" ? IN_APP_COOLDOWN_MS : SMS_COOLDOWN_MS;
    if (log.createdAt.getTime() + cooldownMs <= nowMs) continue;
    const duties = Array.isArray(meta.dutyIndexes)
      ? meta.dutyIndexes.filter((v): v is number => typeof v === "number")
      : typeof meta.currentNodeIndex === "number"
        ? [meta.currentNodeIndex]
        : [];
    const set = formalCooldownNodes.get(log.approvalInstanceId) ?? new Set<number>();
    for (const idx of duties) set.add(idx);
    formalCooldownNodes.set(log.approvalInstanceId, set);
  }

  const independentCooldownNodes = new Map<string, Set<number | "*">>();
  for (const log of independentLogs) {
    if (!log.businessId) continue;
    const meta = asObj(log.metadata);
    const isInApp = log.action === REMINDER_IN_APP_ACTION || meta.channel === "in_app";
    const cooldownMs = isInApp ? IN_APP_COOLDOWN_MS : SMS_COOLDOWN_MS;
    if (log.createdAt.getTime() + cooldownMs <= nowMs) continue;
    const set = independentCooldownNodes.get(log.businessId) ?? new Set<number | "*">();
    if (typeof meta.currentNodeIndex === "number") {
      set.add(meta.currentNodeIndex);
    } else {
      set.add("*");
    }
    independentCooldownNodes.set(log.businessId, set);
  }

  for (const { item, instanceId } of formalTargets) {
    const hasPending = (item.currentHandlerNames?.length ?? 0) > 0;
    const nodeIdx = item.currentNodeIndex ?? 0;
    const inCooldown = Boolean(formalCooldownNodes.get(instanceId)?.has(nodeIdx));
    item.canRemind = hasPending && !inCooldown;
  }

  for (const { item, progressId } of independentTargets) {
    const hasPending = (item.currentHandlerNames?.length ?? 0) > 0;
    const nodeIdx = item.currentNodeIndex ?? 0;
    const cooled = independentCooldownNodes.get(progressId);
    const inCooldown = Boolean(cooled && (cooled.has("*") || cooled.has(nodeIdx)));
    item.canRemind = hasPending && !inCooldown;
  }
}

export function sortUpcomingWorkItems(items: readonly WorkItem[]): WorkItem[] {
  return [...items].sort((left, right) => {
    const overdueDiff = (right.overdue ? 1 : 0) - (left.overdue ? 1 : 0);
    if (overdueDiff !== 0) return overdueDiff;
    const aheadDiff =
      (left.nodesAheadCount ?? Number.MAX_SAFE_INTEGER) -
      (right.nodesAheadCount ?? Number.MAX_SAFE_INTEGER);
    if (aheadDiff !== 0) return aheadDiff;
    const rightTime = right[workItemNoticeAt]?.getTime() ?? 0;
    const leftTime = left[workItemNoticeAt]?.getTime() ?? 0;
    if (rightTime !== leftTime) return rightTime - leftTime;
    return left.id.localeCompare(right.id);
  });
}
