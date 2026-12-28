import {
  buildSummaryTags,
  formatGeneralProcurementCategoryLabel,
  formatGeneralProcurementSummary
} from "../common/document-summary-metadata";
import { workItemNoticeAt } from "../me/work-item-notice-order";
import { generalRequestEstimateText } from "./general-procurement-request-facts";
import { Prisma } from "@prisma/client";
import type { WorkItem } from "../me/me.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  formatApprovalNodeName,
  resolvePendingHandlersForInstances
} from "../approval/pending-handler-display";
import { GENERAL_REQUEST_DUTY_RESOURCE, generalRequestActor, generalRequestDutyIdentity } from "./general-procurement-request-access";

export async function generalRequestWorkItems(tx: Prisma.TransactionClient, visibility: ProjectVisibilityService, userId: string,
  mode: "pending" | "started" | "delegated" | "procurement" = "pending"): Promise<WorkItem[]> {
  if (!tx.generalProcurement?.findMany) return [];
  const actor = await generalRequestActor(tx, visibility, userId, null);
  const globalDirector = actor.globalRoleKeys.includes("comprehensive_director");
  const globalComprehensive = actor.globalRoleKeys.some((role) =>
    ["comprehensive_director", "comprehensive_staff"].includes(role)
  );
  if (mode === "procurement" && !globalComprehensive) return [];
  let scopeWhere: Prisma.GeneralProcurementWhereInput[] | undefined;
  if (mode === "delegated" || (mode === "pending" && !globalDirector)) {
    const now = new Date();
    const mandates = await tx.approvalDelegation.findMany({ where: { toUserId: userId, enabled: true,
      actionKey: "general_procurement.approve", resourceType: GENERAL_REQUEST_DUTY_RESOURCE, startsAt: { lte: now }, endsAt: { gt: now } }, select: { resourceId: true } });
    const roundIds = [...new Set(mandates.flatMap(mandate => typeof mandate.resourceId === "string" && /^[0-9a-f-]{36}:[01]$/i.test(mandate.resourceId) ? [mandate.resourceId.split(":")[0]] : []))];
    const projectIds = mode === "pending" ? await visibility.businessProjectIdsInTransaction(tx, userId) : [];
    scopeWhere = [{ projectId: { in: projectIds } }, { approvalInstanceId: { in: roundIds } }];
    if (mode === "pending") scopeWhere.push({ applicantUserId: userId, status: "returned" });
    else if (!roundIds.length) return [];
  }
  const result: WorkItem[] = [];
  const updatedAtById = new Map<string, number>();
  let afterId: string | undefined;
  // Bound each read, then authorize every row before producing personal items.
  // A global top-N before authorization can hide older work and undercount duties.
  let hasMore = true;
  while (hasMore) {
    const rows = await tx.generalProcurement.findMany({ where: { requestProtocolVersion: 2,
      ...(afterId ? { id: { gt: afterId } } : {}), ...(scopeWhere ? { OR: scopeWhere } : {}),
      ...(mode === "started" ? { applicantUserId: userId, status: { in: ["approval_pending", "approved_pending_procurement"] } } : {
        status: mode === "procurement" ? "approved_pending_procurement" : { in: mode === "pending" ? ["approval_pending", "returned"] : ["approval_pending"] }
      }) }, orderBy: { id: "asc" }, take: 100 });
    hasMore = rows.length === 100;
    if (!rows.length) break;
    afterId = rows[rows.length - 1].id;
    const approvalIds = [...new Set(rows.flatMap(row => row.approvalInstanceId ? [row.approvalInstanceId] : []))];
    const pageProjectIds = [...new Set(rows.flatMap(row => row.projectId ? [row.projectId] : []))];
    const returnedProjectIds = mode === "pending"
      ? [...new Set(rows.flatMap(row => row.status === "returned" && row.applicantUserId === userId && row.projectId ? [row.projectId] : []))]
      : [];
    const applicantIds = [...new Set(rows.flatMap(row => row.applicantUserId ? [row.applicantUserId] : []))];
    const [rounds, projects, visibleReturnedProjectIds, applicants] = await Promise.all([
      approvalIds.length
        ? (typeof tx.approvalInstance.findMany === "function"
            ? tx.approvalInstance.findMany({ where: { id: { in: approvalIds } } })
            : Promise.all(approvalIds.map(id => tx.approvalInstance.findUnique({ where: { id } }))).then(list => list.filter((item): item is NonNullable<typeof item> => Boolean(item))))
        : Promise.resolve([]),
      pageProjectIds.length
        ? (typeof tx.project.findMany === "function"
            ? tx.project.findMany({ where: { id: { in: pageProjectIds } }, select: { id: true, name: true } })
            : Promise.all(pageProjectIds.map(async id => {
                const project = await tx.project.findUnique({ where: { id }, select: { name: true } });
                return project ? { id, name: project.name } : null;
              })).then(list => list.filter((item): item is { id: string; name: string } => Boolean(item))))
        : Promise.resolve([]),
      returnedProjectIds.length
        ? visibility.visibleRequestedProjectIdsInTransaction(tx, userId, returnedProjectIds)
        : Promise.resolve([]),
      applicantIds.length && typeof tx.user?.findMany === "function"
        ? tx.user.findMany({ where: { id: { in: applicantIds } }, select: { id: true, name: true } })
        : Promise.resolve([])
    ]);
    const roundById = new Map(rounds.map(round => [round.id, round]));
    const projectNameById = new Map(projects.map(project => [project.id, project.name]));
    const applicantNameById = new Map(applicants.map(user => [user.id, user.name]));
    const visibleReturnedProjectSet = new Set(visibleReturnedProjectIds);
    const activeRoundsForHandlers = rows.flatMap((row) => {
      if (row.requestProtocolVersion !== 2 || !row.approvalInstanceId) return [];
      const round = roundById.get(row.approvalInstanceId);
      if (!round || round.status !== "in_progress") return [];
      return [{
        id: round.id,
        businessId: round.businessId,
        businessType: round.businessType || "general_procurement",
        projectId: row.projectId ?? null,
        applicantUserId: round.applicantUserId ?? row.applicantUserId ?? null,
        status: round.status,
        currentNodeIndex: round.currentNodeIndex,
        frozenNodes: round.frozenNodes
      }];
    });
    const pendingHandlersByRoundId = activeRoundsForHandlers.length
      ? await resolvePendingHandlersForInstances(tx, activeRoundsForHandlers, {
          prioritizeUserId: userId
        })
      : new Map();
    for (const row of rows) {
      if (row.requestProtocolVersion !== 2) continue;
      const round = row.approvalInstanceId ? roundById.get(row.approvalInstanceId) ?? null : null;
      if (!round || round.businessType !== "general_procurement" || round.businessId !== row.id ||
          (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) continue;
      const projectName = row.projectId ? projectNameById.get(row.projectId) ?? "公司日常" : "公司日常";
      const applicantName = applicantNameById.get(row.applicantUserId) ?? "经办人";
      const summary = formatGeneralProcurementSummary(row.reason, row.lines, "详见需求清单") ?? "详见需求清单";
      const summaryTags = buildSummaryTags([
        formatGeneralProcurementCategoryLabel(row.category),
        row.projectId ? null : "公司日常"
      ]);
      const submittedAtRaw = round.createdAt ?? row.createdAt ?? row.updatedAt;
      const submittedAtDate =
        submittedAtRaw instanceof Date
          ? submittedAtRaw
          : submittedAtRaw
            ? new Date(submittedAtRaw)
            : null;
      const submittedAt =
        submittedAtDate && !Number.isNaN(submittedAtDate.getTime())
          ? submittedAtDate.toISOString()
          : null;
      const common = { [workItemNoticeAt]: row.updatedAt, title: `综合采购申请：${row.reason || "详见需求清单"}`,
        businessTypeLabel: "综合采购审批",
        summary,
        ...(summaryTags?.length ? { summaryTags } : {}),
        submittedAt,
        handlerName: applicantName,
        payerName: row.companyNameSnapshot?.trim() || null,
        payeeName: null,
        projectId: row.projectId ?? undefined, projectName, businessCode: row.code,
        businessType: "general_procurement", businessId: row.id, amountText: row.estimatedAmount == null ? "预计金额待明确" : `整单独立预计 ¥${generalRequestEstimateText(row.estimatedAmount)}`,
        stayedText: "", targetPath: `/综合采购申请/${encodeURIComponent(row.id)}`, applicantName };
      if (mode === "procurement") {
        if (round.status !== "approved" || !globalComprehensive) continue;
        updatedAtById.set(row.id, row.updatedAt.getTime());
        result.push({ ...common, id: `general-procurement:${row.id}`, type: "procurement", actionGroup: "procurement", currentNode: "综合部采购", nextAction: "按实际需要采购", tone: "warning", canHandle: true });
        continue;
      }
      const resolvedHandlers = pendingHandlersByRoundId.get(round.id);
      const handlerFields = resolvedHandlers
        ? {
            currentHandlerNames: resolvedHandlers.currentHandlerNames,
            currentHandlerMode: resolvedHandlers.currentHandlerMode,
            currentHandlerSubtitle: resolvedHandlers.currentHandlerSubtitle
          }
        : {};
      if (mode === "started") {
        updatedAtById.set(row.id, row.updatedAt.getTime());
        result.push({
          ...common,
          ...(row.status === "approved_pending_procurement" ? {} : handlerFields),
          id: `general-request-started:${row.id}`,
          type: "approval",
          currentNode:
            row.status === "approved_pending_procurement"
              ? "综合部采购"
              : isParallelApprovalRound(round.frozenNodes)
                ? "多人审批"
                : Array.isArray(round.frozenNodes) && round.frozenNodes[round.currentNodeIndex]
                  ? formatApprovalNodeName(round.frozenNodes[round.currentNodeIndex])
                  : "审批中",
          nextAction: "查看办理进度",
          tone: "primary",
          canHandle: false
        });
        continue;
      }
      if (mode === "pending" && row.status === "returned" && round.status === "returned" && row.applicantUserId === userId &&
          (!row.projectId || visibleReturnedProjectSet.has(row.projectId))) {
        updatedAtById.set(row.id, row.updatedAt.getTime());
        result.push({
          ...common,
          id: `general-request-correction:${round.id}`,
          type: "procurement",
          actionGroup: "supplement",
          businessStatus: "returned",
          currentNode: "修改退回的申请",
          currentHandlerNames: applicantName !== "经办人" ? [applicantName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "已退回待修改",
          nextAction: "查看驳回意见并修改重提",
          tone: "danger",
          canHandle: true
        });
      }
      if (round.status !== "in_progress") continue;
      for (const index of activeApprovalNodeIndexes(round.frozenNodes, round.currentNodeIndex)) {
        const identity = await generalRequestDutyIdentity(tx, visibility, row, round, index, userId);
        if (!identity || (mode === "delegated" && !identity.delegationId)) continue;
        const name = formatApprovalNodeName(round.frozenNodes[index]);
        updatedAtById.set(row.id, row.updatedAt.getTime());
        const itemId = `general-request-duty:${round.id}:${index}`;
        result.push({
          ...common,
          ...handlerFields,
          id: itemId,
          type: "approval",
          actionGroup: "approval",
          businessStatus: round.status,
          nodeIndex: index,
          dutyStepKey: `${itemId}:${round.status}`,
          currentNode: name,
          nextAction: `办理${name}审批`,
          tone: "warning",
          canHandle: true
        });
      }
    }
  }
  return result.sort((left, right) => (updatedAtById.get(right.businessId!) ?? 0) - (updatedAtById.get(left.businessId!) ?? 0) || left.id.localeCompare(right.id));
}
