import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import {
  resolveActorNameFromRejectionLog,
  resolveRejectionNodeName
} from "../approval/latest-approval-rejection";
import { isRetiredProjectEmployeeLoan } from "../project-expense/project-employee-loan-retirement";
import { PrismaService } from "../database/prisma.service";
import type { WorkItem } from "./me.service";
import { workItemNoticeAt } from "./work-item-notice-order";

const REJECTED_STATUSES = ["rejected", "returned", "returned_to_applicant"] as const;
const REJECTION_LOG_ACTIONS = ["reject", "return_to_applicant"] as const;
const SUPPORTED_BUSINESS_TYPES = [
  "expense_claim",
  "contract_version",
  "settlement",
  "payment_request",
  "spot_procurement_version",
  "spot_procurement_payment",
  "project_expense_request",
  "company_transfer",
  "fund_execution_case"
] as const;

type SupportedBusinessType = (typeof SUPPORTED_BUSINESS_TYPES)[number];

interface ResolvedRejectedBusiness {
  businessId: string;
  businessCode: string;
  title: string;
  projectId: string | null;
  projectName?: string;
  amountText: string;
  targetPath: string;
  canResubmit: boolean;
}

function truncateComment(comment: string | null | undefined, maxLength = 42): string {
  const clean = (comment ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

function formatAmount(cents: bigint | null | undefined): string {
  if (cents == null) return "金额待核对";
  return `${formatMoneyCentsAsPlainYuan(cents)} 元`;
}

function formatStayed(actedAt: Date, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - actedAt.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `已驳回 ${Math.max(1, minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `已驳回 ${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `已驳回 ${days} 天`;
}

/**
 * 全站统一「被驳回待申请人修改」待办聚合器。
 * 覆盖费用报销、合同、结算、付款、零星采购/付款、项目支出、公司互转、资金执行：
 * 仅在「最新一轮审批被驳回/退回」且「原业务仍处于待修改/已驳回（未重提、未通过、未作废）」时产出，
 * 申请人修改重提后自动从首页待办消失。
 * （综合采购已由 generalRequestWorkItems 单独产出，避免重复。）
 */
export async function rejectedApprovalCorrectionWorkItems(
  prisma: PrismaService,
  userId: string,
  projectNameById: ReadonlyMap<string, string>,
  evaluatedAt: Date
): Promise<WorkItem[]> {
  if (
    typeof prisma.approvalInstance?.findMany !== "function" ||
    typeof prisma.approvalActionLog?.findMany !== "function"
  ) {
    return [];
  }

  const rawCandidateRounds = await prisma.approvalInstance.findMany({
    where: {
      applicantUserId: userId,
      status: { in: [...REJECTED_STATUSES] },
      flowType: { not: "formal_approval_evidence" },
      businessType: { in: [...SUPPORTED_BUSINESS_TYPES] }
    },
    orderBy: { updatedAt: "desc" },
    take: 80,
    select: {
      id: true,
      applicantUserId: true,
      flowType: true,
      businessType: true,
      businessId: true,
      status: true,
      currentNodeIndex: true,
      frozenNodes: true,
      createdAt: true,
      updatedAt: true
    }
  });
  const candidateRounds = rawCandidateRounds.filter(
    (round) =>
      round.applicantUserId === userId &&
      round.flowType !== "formal_approval_evidence" &&
      (REJECTED_STATUSES as readonly string[]).includes(round.status) &&
      (SUPPORTED_BUSINESS_TYPES as readonly string[]).includes(round.businessType)
  );
  if (!candidateRounds.length) {
    return [];
  }

  // 每个 (businessType, businessId) 仅保留最新的一条已驳回轮次，再批量校验是否已有更新的后续轮次。
  const latestRejectedByKey = new Map<string, (typeof candidateRounds)[number]>();
  for (const round of candidateRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    const existing = latestRejectedByKey.get(key);
    if (
      !existing ||
      round.createdAt > existing.createdAt ||
      (round.createdAt.getTime() === existing.createdAt.getTime() && round.id > existing.id)
    ) {
      latestRejectedByKey.set(key, round);
    }
  }

  const keys = [...latestRejectedByKey.values()].map((round) => ({
    businessType: round.businessType,
    businessId: round.businessId
  }));
  const allRoundsForKeys = await prisma.approvalInstance.findMany({
    where: {
      flowType: { not: "formal_approval_evidence" },
      OR: keys
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      flowType: true,
      businessType: true,
      businessId: true,
      createdAt: true
    }
  });
  const sortedOverallRounds = [...allRoundsForKeys]
    .filter((round) => round.flowType !== "formal_approval_evidence")
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
  const latestOverallIdByKey = new Map<string, string>();
  for (const round of sortedOverallRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    if (!latestOverallIdByKey.has(key)) {
      latestOverallIdByKey.set(key, round.id);
    }
  }

  const activeRejectedRounds = [...latestRejectedByKey.entries()]
    .filter(([key, round]) => latestOverallIdByKey.get(key) === round.id)
    .map(([, round]) => round);
  if (!activeRejectedRounds.length) {
    return [];
  }

  const byType = new Map<SupportedBusinessType, string[]>();
  for (const round of activeRejectedRounds) {
    const list = byType.get(round.businessType as SupportedBusinessType) ?? [];
    list.push(round.businessId);
    byType.set(round.businessType as SupportedBusinessType, list);
  }

  const [resolvedMap, rejectionLogs] = await Promise.all([
    resolveUnresolvedBusinesses(prisma, userId, byType),
    prisma.approvalActionLog.findMany({
      where: {
        approvalInstanceId: { in: activeRejectedRounds.map((round) => round.id) },
        action: { in: [...REJECTION_LOG_ACTIONS] }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        approvalInstanceId: true,
        actorUserId: true,
        approvedRoleKey: true,
        action: true,
        comment: true,
        metadata: true,
        createdAt: true
      }
    })
  ]);

  if (!resolvedMap.size) {
    return [];
  }

  const logByInstanceId = new Map<string, (typeof rejectionLogs)[number]>();
  for (const log of rejectionLogs) {
    if (!logByInstanceId.has(log.approvalInstanceId)) {
      logByInstanceId.set(log.approvalInstanceId, log);
    }
  }

  const missingProjectIds = [...new Set(
    [...resolvedMap.values()]
      .map((entry) => entry.projectId)
      .filter((id): id is string => typeof id === "string" && id.length > 0 && !projectNameById.has(id))
  )];
  const actorIds = [...new Set([...logByInstanceId.values()].map((log) => log.actorUserId))];
  const [extraProjects, actors] = await Promise.all([
    missingProjectIds.length && typeof prisma.project?.findMany === "function"
      ? prisma.project.findMany({ where: { id: { in: missingProjectIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    actorIds.length && typeof prisma.user?.findMany === "function"
      ? prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
      : Promise.resolve([])
  ]);
  const extraProjectNames = new Map(extraProjects.map((project) => [project.id, project.name]));
  const actorNameById = new Map(actors.map((user) => [user.id, user.name]));

  const items: WorkItem[] = [];
  for (const round of activeRejectedRounds) {
    const key = `${round.businessType}:${round.businessId}`;
    const resolved = resolvedMap.get(key);
    if (!resolved) continue;
    const log = logByInstanceId.get(round.id);
    const actedAt = log?.createdAt ?? round.updatedAt;
    const nodeName = log
      ? resolveRejectionNodeName(round.frozenNodes, round.currentNodeIndex, log.approvedRoleKey)
      : "审批环节";
    const actorName = log ? resolveActorNameFromRejectionLog(log, actorNameById) : "审批人";
    const commentText = truncateComment(log?.comment);
    const currentNode = commentText
      ? `${nodeName}·${actorName}已驳回：${commentText}`
      : `${nodeName}·${actorName}已驳回`;
    const projectName = resolved.projectId
      ? (projectNameById.get(resolved.projectId) ?? extraProjectNames.get(resolved.projectId) ?? "所属项目")
      : (resolved.projectName ?? "公司日常");

    items.push({
      id: `rejected-approval:${round.id}`,
      noticeKey: `rejected-approval:${round.id}`,
      [workItemNoticeAt]: actedAt,
      type: "draft",
      actionGroup: "supplement",
      title: `【已驳回】${resolved.title}`,
      projectName,
      projectId: resolved.projectId ?? undefined,
      businessCode: resolved.businessCode,
      businessType: round.businessType,
      businessId: resolved.businessId,
      amountText: resolved.amountText,
      currentNode,
      stayedText: formatStayed(actedAt, evaluatedAt),
      nextAction: resolved.canResubmit ? "查看驳回意见并修改重提" : "查看驳回意见",
      targetPath: resolved.targetPath,
      tone: "danger"
    });
  }

  return items.sort((left, right) => {
    const rightTime = right[workItemNoticeAt]?.getTime() ?? 0;
    const leftTime = left[workItemNoticeAt]?.getTime() ?? 0;
    return rightTime - leftTime || left.id.localeCompare(right.id);
  });
}

async function resolveUnresolvedBusinesses(
  prisma: PrismaService,
  userId: string,
  byType: ReadonlyMap<SupportedBusinessType, string[]>
): Promise<Map<string, ResolvedRejectedBusiness>> {
  const result = new Map<string, ResolvedRejectedBusiness>();
  const expenseIds = byType.get("expense_claim") ?? [];
  const contractVersionIds = byType.get("contract_version") ?? [];
  const settlementIds = byType.get("settlement") ?? [];
  const paymentIds = byType.get("payment_request") ?? [];
  const spotVersionIds = byType.get("spot_procurement_version") ?? [];
  const spotPaymentIds = byType.get("spot_procurement_payment") ?? [];
  const projectExpenseIds = byType.get("project_expense_request") ?? [];
  const transferIds = byType.get("company_transfer") ?? [];
  const fundCaseKeys = byType.get("fund_execution_case") ?? [];

  const [
    claims,
    contractVersions,
    settlements,
    payments,
    spotVersions,
    spotPayments,
    projectExpenses,
    transfers,
    fundCases
  ] = await Promise.all([
    expenseIds.length && typeof prisma.expenseClaim?.findMany === "function"
      ? prisma.expenseClaim.findMany({
          where: {
            id: { in: expenseIds },
            voidedAt: null,
            status: { in: ["draft", "rejected"] }
          },
          select: {
            id: true,
            code: true,
            claimType: true,
            status: true,
            projectId: true,
            reason: true,
            handledByUserId: true,
            applicantUserId: true,
            requestedAmountCents: true,
            voidedAt: true
          }
        })
      : Promise.resolve([]),
    contractVersionIds.length && typeof prisma.contractVersion?.findMany === "function"
      ? prisma.contractVersion.findMany({
          where: {
            id: { in: contractVersionIds },
            status: { in: ["draft", "rejected"] }
          },
          select: {
            id: true,
            contractId: true,
            status: true,
            amountCents: true
          }
        })
      : Promise.resolve([]),
    settlementIds.length && typeof prisma.settlement?.findMany === "function"
      ? prisma.settlement.findMany({
          where: {
            id: { in: settlementIds },
            status: { in: ["draft", "rejected"] }
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            contractId: true,
            periodLabel: true,
            status: true,
            amountCents: true
          }
        })
      : Promise.resolve([]),
    paymentIds.length && typeof prisma.paymentRequest?.findMany === "function"
      ? prisma.paymentRequest.findMany({
          where: {
            id: { in: paymentIds },
            status: { in: ["draft", "rejected"] }
          },
          select: {
            id: true,
            code: true,
            projectId: true,
            contractId: true,
            status: true,
            requestedAmountCents: true
          }
        })
      : Promise.resolve([]),
    spotVersionIds.length && typeof prisma.spotProcurementVersion?.findMany === "function"
      ? prisma.spotProcurementVersion.findMany({
          where: { id: { in: spotVersionIds } },
          select: { id: true, procurementId: true, totalAmountCents: true }
        })
      : Promise.resolve([]),
    spotPaymentIds.length && typeof prisma.spotProcurementPayment?.findMany === "function"
      ? prisma.spotProcurementPayment.findMany({
          where: { id: { in: spotPaymentIds }, status: { in: ["draft", "rejected"] } },
          select: {
            id: true,
            code: true,
            projectId: true,
            procurementId: true,
            status: true,
            settlementAmountCents: true,
            payeeNameSnapshot: true
          }
        })
      : Promise.resolve([]),
    projectExpenseIds.length && typeof prisma.projectExpenseRequest?.findMany === "function"
      ? prisma.projectExpenseRequest.findMany({
          where: { id: { in: projectExpenseIds }, status: { in: ["draft", "rejected"] } },
          select: {
            id: true,
            code: true,
            projectId: true,
            expenseType: true,
            expenseSubtype: true,
            paymentSubject: true,
            status: true,
            requestedAmountCents: true
          }
        })
      : Promise.resolve([]),
    transferIds.length && typeof prisma.companyTransfer?.findMany === "function"
      ? prisma.companyTransfer.findMany({
          where: { id: { in: transferIds }, status: { in: ["draft", "rejected", "returned"] } },
          select: {
            id: true,
            code: true,
            reason: true,
            status: true,
            amountCents: true,
            sourceProjectId: true
          }
        })
      : Promise.resolve([]),
    fundCaseKeys.length && typeof prisma.fundExecutionCase?.findMany === "function"
      ? prisma.fundExecutionCase.findMany({
          where: { caseKey: { in: fundCaseKeys } },
          orderBy: [{ revision: "desc" }],
          select: {
            id: true,
            caseKey: true,
            status: true,
            reason: true
          }
        })
      : Promise.resolve([])
  ]);

  const contractIds = [...new Set([
    ...contractVersions.map((v) => v.contractId),
    ...settlements.map((s) => s.contractId),
    ...payments.map((p) => p.contractId).filter((id): id is string => typeof id === "string" && id.length > 0)
  ])];
  const spotProcurementIds = [...new Set([
    ...spotVersions.map((v) => v.procurementId),
    ...spotPayments.map((p) => p.procurementId)
  ])];
  const [contracts, spotProcurements] = await Promise.all([
    contractIds.length && typeof prisma.contract?.findMany === "function"
      ? prisma.contract.findMany({
          where: { id: { in: contractIds }, voidedAt: null },
          select: { id: true, projectId: true, code: true, temporaryCode: true, name: true }
        })
      : Promise.resolve([]),
    spotProcurementIds.length && typeof prisma.spotProcurement?.findMany === "function"
      ? prisma.spotProcurement.findMany({
          where: { id: { in: spotProcurementIds } },
          select: { id: true, projectId: true, code: true, status: true, supplierNameSnapshot: true }
        })
      : Promise.resolve([])
  ]);
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const spotById = new Map(spotProcurements.map((s) => [s.id, s]));

  for (const claim of claims) {
    if (!["draft", "rejected"].includes(claim.status) || claim.voidedAt) continue;
    if (claim.handledByUserId !== userId && claim.applicantUserId !== userId) continue;
    const prefix =
      claim.claimType === "loan"
        ? "暂支备用金"
        : claim.claimType === "incidental_expense"
          ? "零星费用"
          : "费用报销";
    result.set(`expense_claim:${claim.id}`, {
      businessId: claim.id,
      businessCode: claim.code,
      title: `${prefix}：${claim.reason || claim.code}`,
      projectId: claim.projectId,
      amountText: formatAmount(claim.requestedAmountCents),
      targetPath: `/费用与报销/${encodeURIComponent(claim.id)}`,
      canResubmit: claim.status === "draft"
    });
  }

  for (const version of contractVersions) {
    if (!["draft", "rejected"].includes(version.status)) continue;
    const contract = contractById.get(version.contractId);
    if (!contract) continue;
    const code = contract.code ?? contract.temporaryCode ?? contract.id;
    result.set(`contract_version:${version.id}`, {
      businessId: version.id,
      businessCode: code,
      title: `合同审批：${contract.name}`,
      projectId: contract.projectId,
      amountText: formatAmount(version.amountCents),
      targetPath: `/合同管理/${encodeURIComponent(code)}`,
      canResubmit: version.status === "draft"
    });
  }

  for (const settlement of settlements) {
    if (!["draft", "rejected"].includes(settlement.status)) continue;
    const contract = contractById.get(settlement.contractId);
    result.set(`settlement:${settlement.id}`, {
      businessId: settlement.id,
      businessCode: settlement.code,
      title: `结算审批：${contract?.name ?? settlement.periodLabel}`,
      projectId: settlement.projectId,
      amountText: formatAmount(settlement.amountCents),
      targetPath: `/结算管理/${encodeURIComponent(settlement.code)}`,
      canResubmit: settlement.status === "draft"
    });
  }

  for (const payment of payments) {
    if (!["draft", "rejected"].includes(payment.status)) continue;
    const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
    result.set(`payment_request:${payment.id}`, {
      businessId: payment.id,
      businessCode: payment.code,
      title: `付款审批：${contract?.name ?? payment.code}`,
      projectId: payment.projectId,
      amountText: formatAmount(payment.requestedAmountCents),
      targetPath: `/付款管理/${encodeURIComponent(payment.code)}`,
      canResubmit: payment.status === "draft"
    });
  }

  for (const version of spotVersions) {
    const procurement = spotById.get(version.procurementId);
    if (!procurement || !["draft", "rejected"].includes(procurement.status)) continue;
    result.set(`spot_procurement_version:${version.id}`, {
      businessId: procurement.id,
      businessCode: procurement.code,
      title: `零星采购：${procurement.code}`,
      projectId: procurement.projectId,
      amountText: version.totalAmountCents != null ? formatAmount(version.totalAmountCents) : "待确定",
      targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
      canResubmit: procurement.status === "draft"
    });
  }

  for (const payment of spotPayments) {
    if (!["draft", "rejected"].includes(payment.status)) continue;
    const procurement = spotById.get(payment.procurementId);
    result.set(`spot_procurement_payment:${payment.id}`, {
      businessId: payment.id,
      businessCode: payment.code,
      title: `零星材料付款：${payment.payeeNameSnapshot || procurement?.supplierNameSnapshot || payment.code}`,
      projectId: payment.projectId,
      amountText: formatAmount(payment.settlementAmountCents),
      targetPath: `/零星材料付款/${encodeURIComponent(payment.id)}`,
      canResubmit: payment.status === "draft"
    });
  }

  for (const expense of projectExpenses) {
    if (isRetiredProjectEmployeeLoan(expense)) continue;
    result.set(`project_expense_request:${expense.id}`, {
      businessId: expense.id,
      businessCode: expense.code,
      title: `项目支出：${expense.paymentSubject || expense.code}`,
      projectId: expense.projectId,
      amountText: formatAmount(expense.requestedAmountCents),
      targetPath: `/项目支出/${encodeURIComponent(expense.projectId)}/${encodeURIComponent(expense.id)}`,
      canResubmit: expense.status === "draft"
    });
  }

  for (const transfer of transfers) {
    result.set(`company_transfer:${transfer.id}`, {
      businessId: transfer.id,
      businessCode: transfer.code,
      title: `公司互转：${transfer.reason || transfer.code}`,
      projectId: transfer.sourceProjectId,
      projectName: "公司资金互转",
      amountText: formatAmount(transfer.amountCents),
      targetPath: `/公司互转台账?transferId=${encodeURIComponent(transfer.id)}`,
      canResubmit: transfer.status !== "rejected"
    });
  }

  const latestFundCaseByKey = new Map<string, (typeof fundCases)[number]>();
  for (const item of fundCases) {
    if (!latestFundCaseByKey.has(item.caseKey)) {
      latestFundCaseByKey.set(item.caseKey, item);
    }
  }
  for (const [caseKey, item] of latestFundCaseByKey.entries()) {
    if (!["draft", "rejected", "returned"].includes(item.status)) continue;
    result.set(`fund_execution_case:${caseKey}`, {
      businessId: caseKey,
      businessCode: "资金执行申请",
      title: `资金执行：${item.reason || "待修改资金执行申请"}`,
      projectId: null,
      projectName: "公司资金执行",
      amountText: "详见资金执行单",
      targetPath: "/资金执行案件",
      canResubmit: item.status !== "rejected"
    });
  }

  return result;
}
