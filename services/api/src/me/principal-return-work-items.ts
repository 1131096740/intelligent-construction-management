import { type Prisma } from "@prisma/client";
import type { FrozenApprovalNode } from "../approval/approval-review-identity";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  formatApprovalNodeName,
  resolvePendingHandlersForInstances
} from "../approval/pending-handler-display";
import type { PrismaService } from "../database/prisma.service";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  PRINCIPAL_RETURN_BUSINESS_TYPE,
  principalReturnPrimaryDutyScopeKeys,
  resolvePrincipalReturnReviewIdentity,
} from "../fund-account/fund-principal-return.service";
import { workItemIsPublicCashPayable, workItemNoticeAt } from "./work-item-notice-order";
import type { WorkItem } from "./me.service";

export async function principalReturnWorkItems(
  prisma: PrismaService, actorId: string, mode: "pending" | "started" | "delegated",
): Promise<WorkItem[]> {
  if (!prisma.registeredPrincipalReturnApplication?.findMany) return [];
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const actor = await tx.user.findUnique({ where: { id: actorId }, select: { isActive: true } });
    if (!actor?.isActive) return [];
    const rows = await tx.registeredPrincipalReturnApplication.findMany({
      where: {
        status: { in: mode === "pending" ? ["pending", "approved", "partially_paid"] : ["pending"] },
        ...(mode === "started" ? { createdByUserId: actorId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    const outstandingRows = mode === "pending"
      ? rows.filter(row => (row.status === "approved" || row.status === "partially_paid") && row.approvedYuan?.gt(row.paidYuan))
      : [];
    const primaryDutyScopes = outstandingRows.length
      ? await principalReturnPrimaryDutyScopeKeys(tx, actorId)
      : [];
    const originAccountKindByKey = new Map<string, "public_cash" | "company">();
    if (outstandingRows.length && primaryDutyScopes.length) {
      const receiptSourceIds = [...new Set(outstandingRows.filter(row => row.sourceKind === "advance_receipt").map(row => row.sourceId))];
      const advanceSourceIds = [...new Set(outstandingRows.filter(row => row.sourceKind === "payment_advance").map(row => row.sourceId))];
      const [receiptOrigins, advanceOrigins] = await Promise.all([
        receiptSourceIds.length && typeof tx.registeredFundAdvanceReceipt?.findMany === "function"
          ? tx.registeredFundAdvanceReceipt.findMany({
              where: { id: { in: receiptSourceIds } },
              select: { id: true, account: { select: { kind: true } } },
            })
          : Promise.resolve([]),
        advanceSourceIds.length && typeof tx.registeredPaymentProjectAdvance?.findMany === "function"
          ? tx.registeredPaymentProjectAdvance.findMany({
              where: { executionId: { in: advanceSourceIds } },
              select: { executionId: true, account: { select: { kind: true } } },
            })
          : Promise.resolve([]),
      ]);
      for (const receipt of receiptOrigins) {
        originAccountKindByKey.set(
          `advance_receipt:${receipt.id}`,
          receipt.account?.kind === "public_cash" ? "public_cash" : "company"
        );
      }
      for (const advance of advanceOrigins) {
        originAccountKindByKey.set(
          `payment_advance:${advance.executionId}`,
          advance.account?.kind === "public_cash" ? "public_cash" : "company"
        );
      }
    }
    const canPayPublicCash = primaryDutyScopes.includes("public_cash");
    const canPayCompany = primaryDutyScopes.some(scope => scope !== "public_cash");
    const creatorIds = [...new Set(rows.map(row => row.createdByUserId).filter((id): id is string => Boolean(id)))];
    const [rounds, projects, creators] = await Promise.all([
      tx.approvalInstance.findMany({
        where: { id: { in: rows.filter(row => row.status === "pending").map(row => row.approvalInstanceId) },
          status: { in: ["in_progress", "approval_pending"] }, businessType: PRINCIPAL_RETURN_BUSINESS_TYPE },
      }),
      tx.project.findMany({
        where: { id: { in: rows.flatMap(row => row.projectId ? [row.projectId] : []) } },
        select: { id: true, name: true },
      }),
      creatorIds.length && typeof tx.user?.findMany === "function"
        ? tx.user.findMany({ where: { id: { in: creatorIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const roundsById = new Map(rounds.map(round => [round.id, round]));
    const projectNames = new Map(projects.map(project => [project.id, project.name]));
    const creatorNames = new Map(creators.map(user => [user.id, user.name]));
    const projectIdByRoundId = new Map(
      rows
        .filter((row) => row.status === "pending" && row.approvalInstanceId)
        .map((row) => [row.approvalInstanceId, row.projectId ?? null])
    );
    const pendingHandlersByRoundId = rounds.length
      ? await resolvePendingHandlersForInstances(
          tx,
          rounds.map((round) => ({
            id: round.id,
            businessId: round.businessId,
            businessType: round.businessType || PRINCIPAL_RETURN_BUSINESS_TYPE,
            projectId: projectIdByRoundId.get(round.id) ?? null,
            applicantUserId: round.applicantUserId ?? null,
            status: round.status,
            currentNodeIndex: round.currentNodeIndex,
            frozenNodes: round.frozenNodes
          })),
          { prioritizeUserId: actorId }
        )
      : new Map();
    const items: WorkItem[] = [];
    for (const row of rows) {
      const base = {
        [workItemNoticeAt]: row.createdAt,
        businessId: row.id,
        businessType: PRINCIPAL_RETURN_BUSINESS_TYPE,
        projectId: row.projectId ?? undefined,
        projectName: row.projectId ? projectNames.get(row.projectId) ?? "关联项目" : "公司日常",
        businessCode: "垫资本金归还",
        title: `${row.contributorName} · 垫资本金归还`,
        payeeName: row.contributorName?.trim() || null,
        stayedText: "",
        targetPath: `/垫资本金归还/${encodeURIComponent(row.id)}`,
        applicantName: creatorNames.get(row.createdByUserId) ?? "经办人",
      };
      if (row.status !== "pending") {
        if (!primaryDutyScopes.length || !row.approvedYuan?.gt(row.paidYuan)) continue;
        const originKind = originAccountKindByKey.get(`${row.sourceKind}:${row.sourceId}`);
        if (originKind === "public_cash" && !canPayPublicCash) continue;
        if (originKind === "company" && !canPayCompany) continue;
        const remainingYuan = new RegisteredBalanceDecimal(row.approvedYuan.toFixed(4))
          .minus(row.paidYuan.toFixed(4)).toFixed(4);
        const isPublicCashOrigin = originKind === "public_cash";
        items.push({
          ...base,
          id: `principal-return-pay:${row.id}`,
          type: "payment_execution",
          actionGroup: "payment",
          ...(isPublicCashOrigin ? { payerName: "公共现金" } : {}),
          [workItemIsPublicCashPayable]: isPublicCashOrigin,
          amountText: `待归还 ¥${remainingYuan}`,
          currentNode: "登记实际归还",
          nextAction: "登记实付",
          tone: "warning",
          canHandle: true,
        });
        continue;
      }
      const round = roundsById.get(row.approvalInstanceId);
      if (!round || round.businessId !== row.id || (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) continue;
      const nodes = round.frozenNodes as unknown[];
      const approval = { ...base, amountText: `¥${row.requestedYuan.toFixed(4)}`, type: "approval" } as const;
      const resolvedHandlers = pendingHandlersByRoundId.get(round.id);
      const handlerFields = resolvedHandlers
        ? {
            currentHandlerNames: resolvedHandlers.currentHandlerNames,
            currentHandlerMode: resolvedHandlers.currentHandlerMode,
            currentHandlerSubtitle: resolvedHandlers.currentHandlerSubtitle
          }
        : {};
      if (mode === "started") {
        items.push({ ...approval, ...handlerFields, id: `principal-return-started:${round.id}`,
          currentNode: "多人审批", nextAction: "查看审批进度", tone: "primary", canHandle: false });
        continue;
      }
      for (const index of activeApprovalNodeIndexes(nodes, round.currentNodeIndex)) {
        const node = nodes[index] as FrozenApprovalNode;
        const review = await resolvePrincipalReturnReviewIdentity(tx, actorId, row.projectId, round.id, index, node);
        if (!review || (row.createdByUserId === actorId && review.identity.viaAssignment) ||
            (mode === "delegated" && !review.identity.viaAssignment)) continue;
        const itemId = `principal-return-review:${round.id}:${index}`;
        items.push({ ...approval, ...handlerFields, id: itemId, actionGroup: "approval",
          businessStatus: round.status, nodeIndex: index, dutyStepKey: `${itemId}:${round.status}`,
          currentNode: formatApprovalNodeName(node), nextAction: "处理当前审批", tone: "warning", canHandle: true });
      }
    }
    return items;
  });
}
