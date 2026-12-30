import { isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { canWithdrawBeforeFirstApprovalFromLoaded } from "../approval/approval-withdrawal-guard";
import {
  pickPendingHandlerFields,
  resolvePendingHandlersForInstances
} from "../approval/pending-handler-display";
import { companyRepaymentApprovals } from "./company-transfer-repayment-approval";
import { approvalEvidenceMetadata } from "../approval/approval-evidence";
import { appendLegacyProxyBalances } from "./company-transfer-legacy-balances";
import {
  draftOwnerOnlyWhere,
  filterVisibleDraftRecords
} from "../common/draft-visibility";
import {
  ACTIVE_OPERATIONAL_PAYMENT_WHERE,
  INTER_ENTITY_TRANSFER_DEBT_ENTRY_KINDS,
  isInterEntityTransferDebtEntryKind,
  readLegacyTransferDebt,
  transferRepaymentUsage
} from "./company-transfer-legacy";
import { summarizeCompanyTransfers } from "./company-transfer-summary";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { findUnclaimedBankObservationsByIds } from "../database/unclaimed-bank-observations";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { companyTransferRoles } from "./company-transfer.access";
import {
  companyTransferV2Approvals,
  registeredExecutionTotals,
  TRANSFER_LABELS,
  transferTotals
} from "./company-transfer.domain";
import { resolveApprovalReviewIdentity } from "../approval/approval-review-identity";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import type { RoleKey } from "@jiangkong/shared-domain";

@Injectable()
export class CompanyTransferReadService {
  constructor(private readonly prisma: PrismaService, private readonly visibility: ProjectVisibilityService) { }
  private today() {
    return new Date().toLocaleDateString("en-CA", {timeZone: "Asia/Shanghai"});
  }

  async detail(actor: string, id: string) {
    const missing = () => new NotFoundException("互转记录不存在或当前账号无权查看");
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(id)) throw missing();
    try {
      const { rows } = await this.list(actor, { transferId: id }, false, true);
      const row = rows.find(item => item.id === id);
      if (!row) throw missing();
      return row;
    } catch (error) {
      if (error instanceof ForbiddenException) throw missing();
      throw error;
    }
  }
  async list(actor: string, query: { projectId?: string; companyId?: string; asOf?: string; projectsOnly?: string; page?: string; transferId?: string; originalSource?: string } = {}, allRows = false, detailOnly = false) {
return this.prisma.$transaction(async tx => {
      const global = await companyTransferRoles(tx, actor), finance = global.some(r => ["finance_staff", "finance_director"].includes(r)), leader = global.some(r => ["chairman", "general_manager", "deputy_general_manager", "finance_accountant"].includes(r));
      const visible = await this.visibility.visibleProjectIdsInTransaction(tx, actor), scopes = await this.visibility.effectiveRoleKeysByProjectInTransaction(tx, actor, visible), allowed = visible.filter(p => (scopes.get(p) ?? []).some(r => ["finance_staff", "finance_accountant", "finance_director", "project_manager", "contract_staff", "contract_director"].includes(r)));
      const comprehensive = global.includes("comprehensive_director");
      const ordinaryAllowed = [...allowed];
      if (comprehensive) allowed.push(...visible.filter(projectId => !allowed.includes(projectId)));
      const scopedProxyRows: Prisma.CompanyTransferWhereInput[] = comprehensive ? [{
        kind: "repayment", requiresParallelRepaymentApproval: true, AND: [
          { sourceProjectId: { in: visible }, destinationProjectId: { in: visible } },
          { OR: [{originalProxyId:{not:null}}, {originalFundMovementRelationshipId:{not:null}}, {originalInterEntityRelationshipId:{not:null}}, {originalOperationalPaymentId:{not:null}}] },
        ],
      }] : [];
      const all = finance || leader, projectsOnly = query.projectsOnly === "true"; const authorizedProjects = all ? visible : allowed; if (!all && !allowed.length) throw new ForbiddenException("无权读取公司互转台账");
      if (query.projectId && !all && !allowed.includes(query.projectId)) throw new ForbiddenException("无权读取该项目互转");
      const date = query.asOf ?? this.today(), until = new Date(`${date}T23:59:59.999+08:00`), page = Number(query.page ?? 1);
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || Number.isNaN(until.getTime()) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date || !Number.isSafeInteger(page) || page < 1) throw new BadRequestException("台账基准日或页码无效");
      const originalSource = typeof query.originalSource === "string"
        ? query.originalSource.match(/^(proxy|inter_entity|movement|operational):([A-Za-z0-9_-]{1,128})$/u) : null;
      if (query.originalSource !== undefined && !originalSource) throw new BadRequestException("原往来筛选无效");
      if (query.transferId !== undefined && (typeof query.transferId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(query.transferId))) {
        throw new BadRequestException("互转记录筛选无效");
      }
      const transferred = originalSource ? await tx.companyTransferOriginalDebtCorrection.findMany({
        where: { targetOriginalSource: originalSource[0], status: "confirmed" },
        select: { outgoingEvent: { select: { transferId: true } } },
      }) : [];
      const matchingTransfers: Prisma.CompanyTransferWhereInput[] = originalSource ? [{ OR: [
        originalSource[1] === "proxy" ? { originalProxyId: originalSource[2] }
          : originalSource[1] === "inter_entity" ? { originalInterEntityRelationshipId: originalSource[2] }
          : originalSource[1] === "operational" ? { originalOperationalPaymentId: originalSource[2] }
          : { originalFundMovementRelationshipId: originalSource[2] },
        { id: { in: transferred.map(row => row.outgoingEvent.transferId) } },
      ] }] : [];
      const regExecDelegate = (tx as unknown as {
        registeredCompanyTransferExecution?: {
          findMany?: (args: Record<string, unknown>) => Promise<Array<{
            id: string;
            transferId: string;
            amountCents: bigint;
            paidOn: string;
            status: string;
            voucherFileId: string;
            executedByUserId: string;
            executedAsDirectorProxy: boolean;
            directorProxyReason: string | null;
            sourceRegistrationId: string;
            destinationRegistrationId: string;
            reversedAt: Date | null;
            reversedByUserId: string | null;
            reversalReason: string | null;
            createdAt: Date;
          }>>;
        };
      }).registeredCompanyTransferExecution;
      const [occurred, v2Occurred] = detailOnly
        ? [[], []]
        : await Promise.all([
            tx.companyTransferEvent.findMany({
              where: { occurredAt: { lte: until } },
              select: { transferId: true },
              distinct: ["transferId"]
            }),
            regExecDelegate?.findMany
              ? regExecDelegate.findMany({
                  where: { status: "confirmed", paidOn: { lte: date } },
                  select: { transferId: true }
                })
              : Promise.resolve([])
          ]);
      const occurredTransferIds = [
        ...new Set([
          ...occurred.map(e => e.transferId),
          ...v2Occurred.map(e => e.transferId)
        ])
      ];
      const dateFilter: Prisma.CompanyTransferWhereInput[] = detailOnly
        ? []
        : [{ OR: [{ createdAt: { lte: until } }, ...(occurredTransferIds.length ? [{ id: { in: occurredTransferIds } }] : [])] }];
      const rawRows = await tx.companyTransfer.findMany({
        where: {
          AND: [
            draftOwnerOnlyWhere(actor, {
              ownerFields: ["applicantUserId"]
            }) as Prisma.CompanyTransferWhereInput,
            ...matchingTransfers,
            ...(query.transferId ? [{ id: query.transferId }] : []),
            ...dateFilter,
            ...(!all || projectsOnly ? [{ OR: [{ sourceProjectId: { in: all ? authorizedProjects : ordinaryAllowed } }, { destinationProjectId: { in: all ? authorizedProjects : ordinaryAllowed } }, ...scopedProxyRows] }] : []),
            ...(query.projectId ? [{ OR: [{ sourceProjectId: query.projectId }, { destinationProjectId: query.projectId }] }] : []),
            ...(query.companyId ? [{ OR: [{ sourceCompanyId: query.companyId }, { destinationCompanyId: query.companyId }, { repaymentDebtorCompanyId: query.companyId }] }] : [])
          ]
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }]
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actor,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.applicantUserId]
      });
      if (detailOnly && rows.length === 0) {
        return {
          legacyOptions: [], asOf: date, page, pageSize: 50, total: 0, rows: [], companies: [], payerCompanies: [], projects: [],
          canRequestProxyRepayment: false, canCreate: false, originalSourceFound: undefined, canDecide: false, canExecute: false, canReverseRegistered: false,
          canReadEvidence: false, canUseOwnFunds: finance, originalLoans: [], originalProxies: [], balances: [], notice: ""
        };
      }
      const rowIds = rows.map(r => r.id);
      const approvalInstanceIds = [...new Set(rows.flatMap(r => r.approvalInstanceId ? [r.approvalInstanceId] : []))];
      const projectIdsToLoad = detailOnly
        ? [...new Set(rows.flatMap(r => [r.sourceProjectId, r.destinationProjectId].filter((pid): pid is string => typeof pid === "string" && pid.length > 0 && (all ? visible.includes(pid) : allowed.includes(pid)))))]
        : (all ? visible : allowed);
      const [events, registeredExecutions, approvalActions, approvals, projects, participants] = await Promise.all([
        rowIds.length ? tx.companyTransferEvent.findMany({ where: { transferId: { in: rowIds }, occurredAt: { lte: until } } }) : Promise.resolve([]),
        rowIds.length && regExecDelegate?.findMany
          ? regExecDelegate.findMany({
              where: { transferId: { in: rowIds }, ...(detailOnly ? {} : { paidOn: { lte: date } }) },
              orderBy: { createdAt: "asc" }
            })
          : Promise.resolve([]),
        approvalInstanceIds.length ? tx.approvalActionLog.findMany({ where: { approvalInstanceId: { in: approvalInstanceIds } }, orderBy: { createdAt: "asc" } }) : Promise.resolve([]),
        approvalInstanceIds.length ? tx.approvalInstance.findMany({ where: { id: { in: approvalInstanceIds } } }) : Promise.resolve([]),
        projectIdsToLoad.length ? tx.project.findMany({ where: { id: { in: projectIdsToLoad } }, select: { id: true, name: true } }) : Promise.resolve([]),
        all ? Promise.resolve([]) : tx.projectParticipatingCompany.findMany({ where: { projectId: { in: allowed }, effectiveFrom: { lte: new Date() }, OR: [{ endedAt: null }, { endedAt: { gt: new Date() } }] }, select: { companyEntityId: true } })
      ]);
      const outgoingEventIds = events.filter(event => event.kind === "outgoing").map(event => event.id);
      const actionActorIds = [...new Set([
        ...approvalActions.map(a => a.actorUserId),
        ...registeredExecutions.map(e => e.executedByUserId),
        ...registeredExecutions.map(e => e.reversedByUserId).filter((uid): uid is string => Boolean(uid))
      ])];
      const companyIdsNeeded = detailOnly && all
        ? [...new Set(rows.map(r => r.repaymentDebtorCompanyId ?? r.sourceCompanyId).filter((id): id is string => !!id))]
        : [...new Set([...participants.map(p => p.companyEntityId), ...rows.map(r => r.repaymentDebtorCompanyId).filter((id): id is string => !!id)])];
      const [correctedEvents, actionActors, companies, payerCompanies] = await Promise.all([
        finance && outgoingEventIds.length
          ? tx.companyTransferOriginalDebtCorrection.findMany({
              where: { outgoingEventId: { in: outgoingEventIds }, status: "confirmed" },
              select: { outgoingEventId: true, targetOriginalSource: true }
            })
          : Promise.resolve([]),
        actionActorIds.length ? tx.user.findMany({ where: { id: { in: actionActorIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
        detailOnly
          ? (companyIdsNeeded.length ? tx.companyEntity.findMany({ where: { id: { in: companyIdsNeeded } }, select: { id: true, name: true } }) : Promise.resolve([]))
          : tx.companyEntity.findMany({ where: { ...(!all ? { id: { in: companyIdsNeeded } } : {}) }, select: { id: true, name: true } }),
        detailOnly ? Promise.resolve([]) : tx.companyEntity.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } })
      ]);
      const correctedSourceByEvent = new Map(correctedEvents.map(row => [row.outgoingEventId, row.targetOriginalSource]));
      const eventsByTransferId = new Map<string, Array<(typeof events)[number]>>();
      for (const event of events) {
        const list = eventsByTransferId.get(event.transferId);
        if (list) list.push(event);
        else eventsByTransferId.set(event.transferId, [event]);
      }
      const regExecsByTransferId = new Map<string, Array<(typeof registeredExecutions)[number]>>();
      for (const exec of registeredExecutions) {
        const list = regExecsByTransferId.get(exec.transferId);
        if (list) list.push(exec);
        else regExecsByTransferId.set(exec.transferId, [exec]);
      }
      const approvalById = new Map(approvals.map(a => [a.id, a]));
      const activeTransferApprovals = rows.flatMap((r) => {
        if (r.status !== "submitted" || !r.approvalInstanceId) return [];
        const approval = approvalById.get(r.approvalInstanceId);
        if (!approval || !["in_progress", "approval_pending"].includes(approval.status)) return [];
        return [{
          id: approval.id,
          businessId: r.id,
          businessType: approval.businessType || "company_transfer",
          projectId: r.sourceProjectId ?? r.destinationProjectId ?? null,
          applicantUserId: approval.applicantUserId ?? r.applicantUserId ?? null,
          status: approval.status,
          currentNodeIndex: approval.currentNodeIndex,
          frozenNodes: approval.frozenNodes
        }];
      });
      const transferPendingHandlersByApprovalId = await resolvePendingHandlersForInstances(
        tx,
        activeTransferApprovals,
        { prioritizeUserId: actor }
      );
      const actionsByApprovalId = new Map<string, Array<(typeof approvalActions)[number]>>();
      for (const action of approvalActions) {
        const list = actionsByApprovalId.get(action.approvalInstanceId);
        if (list) list.push(action);
        else actionsByApprovalId.set(action.approvalInstanceId, [action]);
      }
      const actorNameById = new Map(actionActors.map(u => [u.id, u.name]));
      const companyNameById = new Map(companies.map(c => [c.id, c.name]));
      const projectNameById = new Map(projects.map(p => [p.id, p.name]));
      const rowCodeById = new Map(rows.map(x => [x.id, x.code]));
      const allowedSet = new Set(allowed);
      const visibleSet = new Set(visible);
      const permittedSide = (p: string | null) => all || (!!p && allowedSet.has(p));
      const netReceivedById = new Map<string, bigint>();
      const result = await Promise.all(rows.map(async r => {
        const protocolVersion = r.protocolVersion ?? 1;
        const isV2 = protocolVersion === 2;
        const own = eventsByTransferId.get(r.id) ?? [];
        const ownRegExecs = regExecsByTransferId.get(r.id) ?? [];
        const v1Totals = transferTotals(own);
        const v2Totals = registeredExecutionTotals(ownRegExecs);
        const totals = isV2
          ? { sent: v2Totals.confirmed, received: v2Totals.confirmed, returned: 0n, netReceived: v2Totals.confirmed, inTransit: 0n }
          : v1Totals;
        netReceivedById.set(r.id, totals.netReceived > 0n ? totals.netReceived : 0n);
        const parties = r.frozenParties as { source: { name: string }; destination: { name: string } };
        const approval = r.approvalInstanceId ? approvalById.get(r.approvalInstanceId) : undefined;
        const identity = approval ? resolveApprovalReviewIdentity({ node: (approval.frozenNodes as Prisma.JsonArray)[0] as object, actorUserId: actor, actorRoleKeys: global as RoleKey[] }) : null;
        const v1Parallel = !isV2 && !!approval && r.requiresParallelRepaymentApproval && (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes));
        const v2Parallel = isV2 && !!approval && (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes));
        const parallel = v1Parallel || v2Parallel;
        const approvalDuties = v2Parallel && r.status === "submitted" && approval?.status === "in_progress"
          ? (await companyTransferV2Approvals(tx, actor, r.applicantUserId, approval.frozenNodes as Record<string, unknown>[], approval.currentNodeIndex))
            .map(({ nodeIndex, roleKeys, requiresSelfPassword }) => ({ nodeIndex, roleKeys, requiresSelfPassword }))
          : v1Parallel && r.status === "submitted" && approval?.status === "in_progress" && r.sourceProjectId
            ? (await companyRepaymentApprovals(tx, this.visibility, actor, r.sourceProjectId, r.applicantUserId, approval.frozenNodes as Record<string, unknown>[], approval.currentNodeIndex))
              .map(({nodeIndex, roleKeys, requiresSelfPassword}) => ({nodeIndex, roleKeys, requiresSelfPassword}))
            : [];
        const chainApproverRead = Boolean(
          approval &&
          Array.isArray(approval.frozenNodes) &&
          approval.frozenNodes.some((node) => {
            const rks = (node as { roleKeys?: unknown })?.roleKeys;
            return Array.isArray(rks) && rks.some((rk) => typeof rk === "string" && global.includes(rk));
          })
        );
        const canReconcile = finance || [r.sourceProjectId, r.destinationProjectId].every(p => !!p && (scopes.get(p) ?? []).some(role => ["finance_staff", "finance_director"].includes(role)));
        const scopedComprehensive = v1Parallel && comprehensive && !!r.sourceProjectId && visibleSet.has(r.sourceProjectId);
        const voidedRemainingV2Cents = r.voidedRemainingAmountCents ?? 0n;
        const effectiveApprovedV2Cents = r.amountCents > voidedRemainingV2Cents ? r.amountCents - voidedRemainingV2Cents : 0n;
        const remainingV2Cents = effectiveApprovedV2Cents > v2Totals.confirmed ? effectiveApprovedV2Cents - v2Totals.confirmed : 0n;
        const canExecuteRegistered = isV2 && r.status === "approved" && remainingV2Cents > 0n && finance;
        const canVoidRemaining = isV2 && r.status === "approved" && voidedRemainingV2Cents === 0n && remainingV2Cents > 0n && finance;
        const executeRegisteredMode = canExecuteRegistered
          ? (global.includes("finance_staff") ? ("cashier" as const) : ("director_proxy" as const))
          : null;
        const canReverseRegistered = isV2 && voidedRemainingV2Cents === 0n && !r.closedShortAt && global.includes("finance_director") && ownRegExecs.some(exec => exec.status === "confirmed");
        const canExecute = isV2 ? canExecuteRegistered : (canReconcile || scopedComprehensive);
        const canReadEvidence = all || canReconcile || approvalDuties.length > 0 || chainApproverRead || r.applicantUserId === actor ||
          scopedComprehensive && (r.status === "approved" || r.applicantUserId === actor);
        const repaymentDebtorCompanyId = r.repaymentDebtorCompanyId ?? r.sourceCompanyId;
        const onBehalfRepayment = r.kind === "repayment" && repaymentDebtorCompanyId !== r.sourceCompanyId;
        const originalSourceId = r.originalProxyId ? `proxy:${r.originalProxyId}`
          : r.originalInterEntityRelationshipId ? `inter_entity:${r.originalInterEntityRelationshipId}`
          : r.originalFundMovementRelationshipId ? `movement:${r.originalFundMovementRelationshipId}`
          : r.originalOperationalPaymentId ? `operational:${r.originalOperationalPaymentId}` : null;
        const rowApprovalActions = r.approvalInstanceId ? (actionsByApprovalId.get(r.approvalInstanceId) ?? []) : [];
        const statusLabel = r.status === "approved"
          ? (isV2
            ? (voidedRemainingV2Cents > 0n
                ? "已按实结清（余款已作废）"
                : v2Totals.confirmed === r.amountCents ? "执行完成" : v2Totals.confirmed > 0n ? "部分执行" : "已批准待出纳转账")
            : (totals.inTransit > 0n ? "已出款待到账" : totals.sent === r.amountCents ? (totals.returned === totals.sent ? "款项已退回" : "执行完成") : totals.sent > 0n ? "部分执行" : "已批准待出款"))
          : r.status === "submitted"
            ? (isV2 ? "待财务主管与领导多人审批" : v1Parallel ? "待多人审批" : "待董事长或总经理任一人审批")
            : r.status === "draft"
              ? "草稿"
              : r.status === "abandoned"
                ? (voidedRemainingV2Cents > 0n ? "已整单作废（未付）" : "已放弃")
                : r.status === "rejected" ? "已退回" : "已撤回";
          return {
          ...(r.status === "submitted" && approval && transferPendingHandlersByApprovalId.get(approval.id)
            ? pickPendingHandlerFields(transferPendingHandlersByApprovalId.get(approval.id))
            : {}),
          protocolVersion,
          accountRemark: canReadEvidence ? (r.accountRemark ?? null) : null,
          canExecuteRegistered,
          canVoidRemaining,
          voidedRemainingAmountCents: voidedRemainingV2Cents.toString(),
          closedShortAt: r.closedShortAt?.toISOString() ?? null,
          closedShortReason: r.closedShortReason ?? null,
          executeRegisteredMode,
          canReverseRegistered,
          registeredExecutions: ownRegExecs.map(exec => ({
            id: exec.id,
            amountCents: exec.amountCents.toString(),
            paidOn: exec.paidOn,
            status: exec.status,
            voucherFileId: canReadEvidence ? exec.voucherFileId : null,
            executedByUserId: exec.executedByUserId,
            executedByName: actorNameById.get(exec.executedByUserId) ?? "财务经办人",
            executedAsDirectorProxy: exec.executedAsDirectorProxy,
            directorProxyReason: exec.directorProxyReason,
            sourceRegistrationId: exec.sourceRegistrationId,
            destinationRegistrationId: exec.destinationRegistrationId,
            reversedAt: exec.reversedAt?.toISOString() ?? null,
            reversedByUserId: exec.reversedByUserId,
            reversedByName: exec.reversedByUserId ? (actorNameById.get(exec.reversedByUserId) ?? "财务主管") : null,
            reversalReason: exec.reversalReason,
            createdAt: exec.createdAt.toISOString()
          })),
          canReadOriginalDebtCorrections: finance && v1Parallel, originalSource: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? originalSourceId : null, originalTransferId: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? r.originalTransferId : null, originalProxyId: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? r.originalProxyId : null, originalFundMovementRelationshipId: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? r.originalFundMovementRelationshipId : null, originalInterEntityRelationshipId: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? r.originalInterEntityRelationshipId : null, originalOperationalPaymentId: permittedSide(r.sourceProjectId) && permittedSide(r.destinationProjectId) ? r.originalOperationalPaymentId : null, approvalFlow: isV2 ? "v2_parallel" as const : v1Parallel ? "proxy_repayment_parallel" as const : "standard" as const, approvalDuties, approvalActions: all || canExecute ? rowApprovalActions.map(a => ({ action: a.action, actorName: typeof approvalEvidenceMetadata(a.metadata).approverName === "string" ? approvalEvidenceMetadata(a.metadata).approverName as string : actorNameById.get(a.actorUserId) ?? "原审批人", roleKey: a.approvedRoleKey, at: a.createdAt.toISOString(), comment: a.comment, signed: !!a.signatureVersionIdSnapshot })) : [], id: r.id, code: r.code, kind: r.kind, kindLabel: TRANSFER_LABELS[r.kind as keyof typeof TRANSFER_LABELS], sourceCompanyId: r.sourceCompanyId, destinationCompanyId: r.destinationCompanyId, repaymentDebtorCompanyId, repaymentDebtorCompany: companyNameById.get(repaymentDebtorCompanyId) ?? (parties as { debtor?: { name: string } }).debtor?.name ?? "原债务公司", onBehalfRepayment, sourceCompany: parties.source.name, destinationCompany: parties.destination.name, sourceProjectId: permittedSide(r.sourceProjectId) ? r.sourceProjectId : null, destinationProjectId: permittedSide(r.destinationProjectId) ? r.destinationProjectId : null, sourceScope: r.sourceProjectId ? (projectNameById.get(r.sourceProjectId) ?? "其他项目") : "公司自有资金", destinationScope: r.destinationProjectId ? (projectNameById.get(r.destinationProjectId) ?? "其他项目") : "公司自有资金", sourceAccountLast4: all || canExecute ? r.sourceAccountLast4 : null, destinationAccountLast4: all || canExecute ? r.destinationAccountLast4 : null, originalReference: r.originalTransferId ? rowCodeById.get(r.originalTransferId) ?? "原公司借款" : r.originalProxyId ? "原公司间合同代付" : r.originalFundMovementRelationshipId ? "原资金移动往来" : r.originalInterEntityRelationshipId ? "原跨主体代付往来" : r.originalOperationalPaymentId ? "原业务代付" : null, approvedAt: r.approvedAt?.toISOString() ?? null, approvedByUserId: r.approvedByUserId, amountCents: r.amountCents.toString(), sentCents: totals.sent.toString(), receivedCents: totals.received.toString(), returnedCents: totals.returned.toString(), inTransitCents: totals.inTransit.toString(), status: r.status, statusLabel, reason: canReadEvidence ? r.reason : "项目关联资金互转", evidenceFileId: canReadEvidence ? r.evidenceFileId : null, canApprove: r.status === "submitted" && (parallel ? approvalDuties.length > 0 : r.applicantUserId !== actor && !!identity), canWithdraw: r.status === "submitted" && r.applicantUserId === actor && (isV2 || !parallel || comprehensive) && approval?.status === "in_progress" && canWithdrawBeforeFirstApprovalFromLoaded(approval, rowApprovalActions), canEditDraft: r.status === "draft" && r.applicantUserId === actor, canResubmit: r.status === "draft" && r.applicantUserId === actor, canAbandon: r.status === "draft" && r.applicantUserId === actor, canExecute: isV2 ? canExecuteRegistered : (r.status === "approved" && canExecute), events: own.filter(e => permittedSide(e.kind === "incoming" ? r.destinationProjectId : r.sourceProjectId)).map(e => ({ id: e.id,
          effectiveOriginalSource: correctedSourceByEvent.get(e.outgoingEventId ?? e.id),
          kind: e.returnedIncomingEventId ? "settled_return" : e.kind,
          amountCents: e.amountCents.toString(), occurredAt: e.occurredAt.toISOString(), outgoingEventId: e.outgoingEventId,
          canReconcile: e.kind === "outgoing" && e.recordedByUserId !== actor && canReconcile,
          canRefund: onBehalfRepayment && e.kind === "incoming" && canReconcile &&
            own.some(outgoing => outgoing.id === e.outgoingEventId && outgoing.recordedByUserId !== actor),
          remainingCents: (e.amountCents - own.filter(x => e.kind === "incoming"
            ? x.returnedIncomingEventId === e.id
            : x.outgoingEventId === e.id && !x.returnedIncomingEventId).reduce((a, x) => a + x.amountCents, 0n)).toString() })) };
      }));
      if (detailOnly) {
        return {
          legacyOptions: [], asOf: date, page, pageSize: 50, total: result.length, rows: result, companies, payerCompanies, projects,
          canRequestProxyRepayment: false, canCreate: false, originalSourceFound: undefined,
          canDecide: result.some(r => r.canApprove || r.canWithdraw),
          canExecute: result.some(r => r.canExecute),
          canReverseRegistered: result.some(r => r.canReverseRegistered),
          canReadEvidence: result.some(r => !!r.evidenceFileId),
          canUseOwnFunds: finance, originalLoans: [], originalProxies: [], balances: [], notice: ""
        };
      }
      const financeProjects = ordinaryAllowed.filter(p => (scopes.get(p) ?? []).some(r => ["finance_staff", "finance_director"].includes(r)));
      const proxyProjects = comprehensive ? visible : financeProjects;
      const proxyRows = finance || proxyProjects.length ? await tx.contractProxyExecution.findMany({ where: { entryKind: "payment", status: "confirmed", ...(!finance ? { projectId: { in: proxyProjects } } : {}) }, select: { id: true, projectId: true, amountCents: true, frozenSource: true } }) : [];
      const loanCandidates = result.filter(r => {
        if (r.status !== "approved") return false;
        if (r.kind === "loan") return BigInt(r.receivedCents) > 0n;
        if (r.kind === "repayment" && r.onBehalfRepayment) {
          if ((netReceivedById.get(r.id) ?? 0n) <= 0n) return false;
          if (query.companyId && r.sourceCompanyId !== query.companyId && r.repaymentDebtorCompanyId !== query.companyId) {
            return false;
          }
          if (query.projectId && r.sourceProjectId !== query.projectId) {
            return false;
          }
          if ((!all || projectsOnly) && (!r.sourceProjectId || !(all ? authorizedProjects : ordinaryAllowed).includes(r.sourceProjectId))) {
            return false;
          }
          return true;
        }
        return false;
      });
      const thirdPartyCandidateIds = loanCandidates
        .filter(r => r.kind === "repayment" && r.onBehalfRepayment)
        .map(r => r.id);
      const loanReceiptByTransferId = new Map<string, bigint>();
      const thirdPartySettledReturnByTransferId = new Map<string, bigint>();
      let usedLoanGroupBy = false;
      if (loanCandidates.length && typeof tx.companyTransferEvent.groupBy === "function") {
        usedLoanGroupBy = true;
        const grouped = await tx.companyTransferEvent.groupBy({
          by: ["transferId"],
          where: { transferId: { in: loanCandidates.map(r => r.id) }, kind: "incoming" },
          _sum: { amountCents: true }
        });
        for (const item of grouped) {
          loanReceiptByTransferId.set(item.transferId, item._sum.amountCents ?? 0n);
        }
        if (thirdPartyCandidateIds.length) {
          const settledReturns = await tx.companyTransferEvent.groupBy({
            by: ["transferId"],
            where: {
              transferId: { in: thirdPartyCandidateIds },
              kind: "returned",
              returnedIncomingEventId: { not: null }
            },
            _sum: { amountCents: true }
          });
          for (const item of settledReturns) {
            thirdPartySettledReturnByTransferId.set(item.transferId, item._sum.amountCents ?? 0n);
          }
        }
      }
      const loanV2ReceiptByTransferId = new Map<string, bigint>();
      if (loanCandidates.length && regExecDelegate?.findMany) {
        const allLoanV2 = await regExecDelegate.findMany({
          where: { transferId: { in: loanCandidates.map(r => r.id) }, status: "confirmed" },
          select: { transferId: true, amountCents: true }
        });
        for (const item of allLoanV2) {
          loanV2ReceiptByTransferId.set(item.transferId, (loanV2ReceiptByTransferId.get(item.transferId) ?? 0n) + item.amountCents);
        }
      }
      const loanOptions = [];
      for (const r of loanCandidates) {
        const isThirdParty = r.kind === "repayment" && r.onBehalfRepayment;
        const usage = await transferRepaymentUsage(tx, { originalTransferId: r.id }, until);
        const currentV1Incoming = usedLoanGroupBy
          ? (loanReceiptByTransferId.get(r.id) ?? 0n)
          : typeof tx.companyTransferEvent.aggregate === "function"
            ? ((await tx.companyTransferEvent.aggregate({ where: { transferId: r.id, kind: "incoming" }, _sum: { amountCents: true } }))._sum.amountCents ?? 0n)
            : 0n;
        const currentV1SettledReturned = !isThirdParty
          ? 0n
          : usedLoanGroupBy
            ? (thirdPartySettledReturnByTransferId.get(r.id) ?? 0n)
            : typeof tx.companyTransferEvent.aggregate === "function"
              ? ((await tx.companyTransferEvent.aggregate({
                  where: { transferId: r.id, kind: "returned", returnedIncomingEventId: { not: null } },
                  _sum: { amountCents: true }
                }))._sum.amountCents ?? 0n)
              : 0n;
        const currentV1NetSum = currentV1Incoming > currentV1SettledReturned ? currentV1Incoming - currentV1SettledReturned : 0n;
        const currentReceiptSum = currentV1NetSum + (loanV2ReceiptByTransferId.get(r.id) ?? 0n);
        if (isThirdParty) {
          const asOfNet = netReceivedById.get(r.id) ?? 0n;
          const remainingCents = asOfNet > usage.received ? asOfNet - usage.received : 0n;
          const availableCents = currentReceiptSum > usage.reserved ? currentReceiptSum - usage.reserved : 0n;
          if (remainingCents <= 0n && availableCents <= 0n) continue;
          loanOptions.push({
            ...r,
            // Project the newly created A -> C on-behalf debt as creditor(C) -> debtor(A)
            // scoped to r.sourceProjectId so repayment pickers pre-fill A -> C cleanly.
            destinationCompanyId: r.repaymentDebtorCompanyId,
            destinationCompany: r.repaymentDebtorCompany,
            destinationProjectId: r.sourceProjectId,
            destinationScope: r.sourceScope,
            remainingCents: remainingCents.toString(),
            availableCents: availableCents.toString()
          });
        } else {
          loanOptions.push({
            ...r,
            remainingCents: (BigInt(r.receivedCents) - usage.received).toString(),
            availableCents: (currentReceiptSum - usage.reserved).toString()
          });
        }
      }
      const legacyOptions = [];
      if (finance || proxyProjects.length) {
        const [movement, inter, operational] = await Promise.all([
          tx.fundMovementRelationshipEntry.findMany({ where: { status: "confirmed", direction: "increase", adjustsEntryId: null, ...(!finance ? { sourceProjectId: { in: proxyProjects }, beneficiaryProjectId: { in: proxyProjects } } : {}) }, select: { id: true, debtorCompanyEntityId: true, creditorCompanyEntityId: true } }),
          tx.interEntityRelationshipEntry.findMany({ where: { status: "confirmed", entryKind: { in: [...INTER_ENTITY_TRANSFER_DEBT_ENTRY_KINDS] }, direction: "increase", adjustsEntryId: null, projectId: finance ? { not: null } : { in: proxyProjects } }, select: { id: true, originalDebtorCompanyId: true, creditorCompanyId: true } }),
          tx.registeredOperationalPayment.findMany({ where: {
            actualPayerCompanyId: { not: null },
            originalDebtorCompanyId: { not: null },
            projectId: !finance ? { in: proxyProjects } : (query.projectId ? query.projectId : { not: null }),
            ...ACTIVE_OPERATIONAL_PAYMENT_WHERE,
            ...(query.companyId ? { OR: [{ originalDebtorCompanyId: query.companyId }, { actualPayerCompanyId: query.companyId }] } : {}),
          }, select: { id: true, originalDebtorCompanyId: true, actualPayerCompanyId: true } })
        ]);
        for (const ref of [...operational.filter(row => row.originalDebtorCompanyId && row.actualPayerCompanyId && row.originalDebtorCompanyId !== row.actualPayerCompanyId).map(row => ({ originalOperationalPaymentId: row.id })), ...movement.filter(r => r.debtorCompanyEntityId !== r.creditorCompanyEntityId).map(r => ({ originalFundMovementRelationshipId: r.id })), ...inter.filter(r => r.originalDebtorCompanyId !== r.creditorCompanyId).map(r => ({ originalInterEntityRelationshipId: r.id }))]) {
          let debt: Awaited<ReturnType<typeof readLegacyTransferDebt>>;
          try {
            debt = await readLegacyTransferDebt(tx, ref);
          } catch (error) {
            if ("originalOperationalPaymentId" in ref && error instanceof BadRequestException) continue;
            throw error;
          }
          if (!debt || comprehensive && !finance && !financeProjects.includes(debt.sourceProjectId) && (debt.sourceProjectId !== debt.destinationProjectId || !isInterEntityTransferDebtEntryKind(debt.kind)) || projectsOnly && ![debt.sourceProjectId,debt.destinationProjectId].some(p => authorizedProjects.includes(p)) || query.projectId && ![debt.sourceProjectId, debt.destinationProjectId].includes(query.projectId) || query.companyId && ![debt.sourceCompanyId, debt.destinationCompanyId].includes(query.companyId)) continue;
          const usage = await transferRepaymentUsage(tx, ref, until);
          if ("originalOperationalPaymentId" in ref && debt.remainingCents <= 0n && usage.received === 0n && usage.reserved === 0n) {
            continue;
          }
          let datedDebt: Awaited<ReturnType<typeof readLegacyTransferDebt>>;
          try {
            datedDebt = await readLegacyTransferDebt(tx, ref, until);
          } catch (error) {
            if ("originalOperationalPaymentId" in ref && error instanceof BadRequestException) continue;
            throw error;
          }
          if (!datedDebt || datedDebt.occurredAt > until) continue;
          const remainingCents = datedDebt.remainingCents > usage.received ? datedDebt.remainingCents - usage.received : 0n;
          const availableCents = debt.remainingCents > usage.reserved ? debt.remainingCents - usage.reserved : 0n;
          legacyOptions.push({ ...ref, ...debt, approvalFlow: debt.sourceProjectId === debt.destinationProjectId && isInterEntityTransferDebtEntryKind(debt.kind) ? "proxy_repayment_parallel" as const : "standard" as const, amountCents: debt.amountCents.toString(), remainingCents: remainingCents.toString(), availableCents: availableCents.toString() });
        }
      }
      const eligibleProxies = proxyRows.filter((row) => {
        if (query.projectId && row.projectId !== query.projectId || projectsOnly && !authorizedProjects.includes(row.projectId) ||
            originalSource && (originalSource[1] !== "proxy" || originalSource[2] !== row.id)) return false;
        const source = row.frozenSource as {
          debtor?: { kind: string; id: string; name?: string };
          actualPayer?: { kind: string; id: string; name?: string };
          reference?: string;
        };
        return source.debtor?.kind === "participating_company" && source.actualPayer?.kind === "participating_company" &&
          source.debtor.id !== source.actualPayer.id && (!query.companyId || [source.debtor.id, source.actualPayer.id].includes(query.companyId));
      });
      const proxyExistingByOriginalId = new Map<string, bigint>();
      let usedProxyGroupBy = false;
      if (eligibleProxies.length && typeof tx.contractProxyExecution.groupBy === "function") {
        usedProxyGroupBy = true;
        const grouped = await tx.contractProxyExecution.groupBy({
          by: ["originalId"],
          where: { originalId: { in: eligibleProxies.map(row => row.id) }, status: { in: ["pending_confirm", "confirmed"] } },
          _sum: { amountCents: true }
        });
        for (const item of grouped) {
          if (item.originalId) proxyExistingByOriginalId.set(item.originalId, item._sum.amountCents ?? 0n);
        }
      }
      const originalProxies = [];
      for (const row of eligibleProxies) {
        const source = row.frozenSource as {
          debtor: { kind: string; id: string; name?: string };
          actualPayer: { kind: string; id: string; name?: string };
          reference?: string;
        };
        const usage = await transferRepaymentUsage(tx, { originalProxyId: row.id }, until);
        const existingSum = usedProxyGroupBy
          ? (proxyExistingByOriginalId.get(row.id) ?? 0n)
          : (await tx.contractProxyExecution.aggregate({ where: { originalId: row.id, status: { in: ["pending_confirm", "confirmed"] } }, _sum: { amountCents: true } }))._sum.amountCents ?? 0n;
        originalProxies.push({ id: row.id, projectId: row.projectId, amountCents: row.amountCents.toString(),
          remainingCents: (row.amountCents - usage.received - existingSum).toString(),
          availableCents: (row.amountCents - usage.reserved - existingSum).toString(),
          approvalFlow: "proxy_repayment_parallel" as const,
          source: finance || financeProjects.includes(row.projectId) ? row.frozenSource : {
            debtor: { id: source.debtor.id, name: source.debtor.name },
            actualPayer: { id: source.actualPayer.id, name: source.actualPayer.name },
            reference: source.reference,
          } });
      }
      const matchingLegacy = originalSource
        ? legacyOptions.filter(row => row.legacyType === originalSource[1] && row.id === originalSource[2])
        : legacyOptions;
      const canRequestProxyRepayment = finance || (comprehensive && visible.length > 0);
      const canCreateOrdinary = finance || [...scopes.values()].some(rs => rs.some(r => ["finance_staff", "finance_director"].includes(r)));
      const originalSourceFound = originalSource ? originalProxies.length + matchingLegacy.length > 0 : undefined;
      const canCreate = originalSource ? (
        originalProxies.some(row => BigInt(row.availableCents) > 0n && (finance || financeProjects.includes(row.projectId))) ||
        matchingLegacy.some(row => BigInt(row.availableCents) > 0n && (finance || [row.sourceProjectId, row.destinationProjectId].every(projectId => financeProjects.includes(projectId))))
      ) : canCreateOrdinary;
      return { legacyOptions: matchingLegacy, asOf: date, page, pageSize: 50, total: result.length,
        rows: allRows || query.transferId ? result : result.slice((page - 1) * 50, page * 50), companies, payerCompanies, projects,
        canRequestProxyRepayment, canCreate, originalSourceFound, canDecide: result.some(r=>r.canApprove||r.canWithdraw),
        canExecute: result.some(r=>r.canExecute), canReverseRegistered: result.some(r=>r.canReverseRegistered), canReadEvidence: result.some(r=>!!r.evidenceFileId),
        canUseOwnFunds: finance, originalLoans: loanOptions, originalProxies, balances: (await appendLegacyProxyBalances(tx, summarizeCompanyTransfers(rows, events, { projectIds: query.projectId && (all || ordinaryAllowed.includes(query.projectId)) ? [query.projectId] : projectsOnly && all ? authorizedProjects : all ? undefined : ordinaryAllowed, includeOwn: all && !query.projectId && !projectsOnly, companyId: query.companyId }, registeredExecutions), until, { projectIds: query.projectId && (all || ordinaryAllowed.includes(query.projectId)) ? [query.projectId] : projectsOnly && all ? authorizedProjects : all ? undefined : ordinaryAllowed, companyId: query.companyId })).map(b => ({ ...b, projectName: b.projectId ? projectNameById.get(b.projectId) ?? "项目资金" : "公司自有资金" })), notice: "互转资金变动及本类借款未清额；公司完整银行余额须结合全部资金事实和期初核对。未清额按基准日，可申请额按当前已占用额度计算。转存不形成项目收入成本，已归还代付款在原代付往来核销。" };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
}
  async banks(actor: string, id: string, kind: string) {
return this.prisma.$transaction(async tx => {
      if (!["outgoing", "incoming", "returned", "settled_return"].includes(kind)) throw new BadRequestException("资金动作无效"); const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } });
      const roles = await companyTransferRoles(tx, actor);
      const canRegisterProxyOutgoing = kind === "outgoing" && row.status === "approved" && row.requiresParallelRepaymentApproval &&
        roles.includes("comprehensive_director") &&
        (await this.visibility.visibleProjectIdsInTransaction(tx, actor)).includes(row.sourceProjectId!);
      if (!canRegisterProxyOutgoing && !roles.some(r => ["finance_staff", "finance_director"].includes(r))) { const p = [row.sourceProjectId, row.destinationProjectId]; const by = await this.visibility.effectiveRoleKeysByProjectInTransaction(tx, actor, p.filter((x): x is string => !!x)); if (p.some(x => !x || !(by.get(x) ?? []).some(r => ["finance_staff", "finance_director"].includes(r)))) throw new ForbiddenException("无权办理本次互转"); }
      const incoming = kind === "incoming";
      const accountHash = incoming ? row.destinationAccountHash : row.sourceAccountHash;
      if (!accountHash) return [];
      const requests = await tx.contractBankVerificationRequest.findMany({ where: { status: "confirmed", projectId: incoming ? row.destinationProjectId : row.sourceProjectId, companyEntityId: incoming ? row.destinationCompanyId : row.sourceCompanyId, accountHash, direction: kind === "outgoing" ? "outflow" : "inflow" }, select: { observationId: true, bankReference: true } });
      const observationIds = requests.flatMap(r => r.observationId ? [r.observationId] : []);
      const bankReferenceByObservationId = new Map<string, string>();
      for (const req of requests) {
        if (req.observationId && !bankReferenceByObservationId.has(req.observationId)) {
          bankReferenceByObservationId.set(req.observationId, req.bankReference);
        }
      }
      const observations = await findUnclaimedBankObservationsByIds(tx, observationIds);
      return observations.map(o => ({
        value: o.id,
        label: `${bankReferenceByObservationId.get(o.id)?.trim() || "无回单编号"} · ${formatMoneyCentsAsYuan(o.amountCents)} 元 · ${o.occurredAt.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}`
      }));
    });
}
}
