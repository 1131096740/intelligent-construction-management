import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  canReadDraftRecord,
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import {
  canPerform,
  chinaDateOnly,
  normalizeTemporaryAdvanceCounterpartyName,
  requiredPastChinaDate,
  resolveEffectiveRoleKeys,
  TEMPORARY_ADVANCE_EXPENSE_CONVERSION_STATUS_LABELS,
  type RoleKey,
  type TemporaryContractAdvanceBindableContractOptionReadModel,
  type TemporaryContractAdvanceCreateOptionsReadModel,
  type TemporaryContractAdvanceDetailReadModel,
  type TemporaryContractAdvanceListItemReadModel,
  type TemporaryContractAdvanceListResponseReadModel,
  type TemporaryContractAdvancePendingDutyReadModel,
  type TemporaryContractAdvanceStatus
} from "@jiangkong/shared-domain";
import { ApprovalFormService } from "../approval/approval-form.service";
import { ApprovalFreezeService } from "../approval/approval-freeze.service";
import {
  resolveApprovalReviewIdentity,
  type ApprovalActorRoleScopes,
  type ApprovalReviewIdentity,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import {
  assertOrdinaryApplicantCannotReview,
  confirmApprovalSelfReview
} from "../approval/approval-self-review";
import {
  activeApprovalNodeIndexes,
  hasVersionedApprovalNodes,
  isApprovalDutyComplete,
  isParallelApprovalRound
} from "../approval/parallel-approval-protocol";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerFields
} from "../approval/pending-handler-display";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { assertProjectApprovalNodesConfigured } from "../approval/project-approval-configuration";
import { AuditService } from "../audit/audit.service";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability
} from "../payment/payment-execution-authority";
import type { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "../payment/payment-remaining-void.helper";
import {
  assertNoBlockingFundAccountCorrection,
  assertPaymentFinancialAccountAuthority
} from "../payment/payment-financial-funding";
import { planAccountSourceAllocations } from "../fund-account/fund-source-auto-allocation.helper";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import {
  assertContractNotUpward,
  isEffectiveInsideDownstreamContract,
  loadTakeoverRootDraftDataByContractIds,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import {
  assertContractAdvanceTotalCapacity,
  loadContractAdvanceCapacitySnapshot
} from "../payment/contract-advance-capacity";
import { lockContractAdvancePaymentRows } from "../payment/payment-request-capacity";
import { ProjectFundingAvailabilityService } from "../project-funding/project-funding-availability.service";
import type {
  AbandonTemporaryContractAdvanceDto,
  AbandonTemporaryContractAdvanceExpenseConversionDto,
  BindTemporaryContractAdvanceContractDto,
  CreateTemporaryContractAdvanceDto,
  RecordTemporaryContractAdvanceExecutionDto,
  RecordTemporaryContractAdvanceRefundDto,
  RequestTemporaryContractAdvanceExpenseConversionDto,
  ResubmitTemporaryContractAdvanceExpenseConversionDto,
  ReviewTemporaryContractAdvanceApprovalDto,
  ReviewTemporaryContractAdvanceExpenseConversionDto,
  ReviseTemporaryContractAdvanceDto,
  SaveTemporaryContractAdvanceDraftDto,
  UpdateTemporaryContractAdvanceExpenseConversionDraftDto,
  WithdrawTemporaryContractAdvanceExpenseConversionDto
} from "./dto/temporary-contract-advance.dto";
import {
  ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES,
  buildSerialTemporaryAdvanceNodes,
  computeTemporaryAdvanceBalances,
  dateOnlyStringFromDbDate,
  deriveStatusAfterPaymentOrClosure,
  expenseCategoryLabelOf,
  formatYuanFromCents,
  isExecutiveTemporaryAdvanceNode,
  matchesCounterpartyIdentity,
  OPEN_OVERDUE_BLOCKING_STATUSES,
  parseChinaDateOnlyToUtcMidnight,
  statusLabelOfTemporaryAdvance,
  TEMPORARY_ADVANCE_APPROVAL_NODES,
  TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES,
  TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_FLOW_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_FLOW_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE
} from "./temporary-contract-advance.domain";
import {
  temporaryAdvanceContractBindSourceId,
  temporaryAdvanceExecutionSourceId,
  temporaryAdvanceExpenseConversionSourceId,
  temporaryAdvanceRefundSourceId
} from "./temporary-contract-advance-operating-source.adapter";
import { TemporaryContractAdvanceNotificationService } from "./temporary-contract-advance-notification.service";

const LIST_VIEWS = [
  "all",
  "pending_approval",
  "pending_payment",
  "open",
  "open_unsettled",
  "overdue",
  "closed"
] as const;

type ListView = (typeof LIST_VIEWS)[number];

function parsePositiveCents(raw: string, label: string): bigint {
  const value = parseMoneyCentsInput(raw, label, `${label}必须大于 0，请填写有效金额（元）`);
  if (value <= 0n) {
    throw new BadRequestException(`${label}必须大于 0`);
  }
  return value;
}

function parseExpectedDate(iso: string, label: string): Date {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${label}格式不正确，请刷新后重试`);
  }
  return date;
}

function parseExpectedSignDateForSubmission(dateText: string, now = new Date()): Date {
  let parsed: Date;
  try {
    parsed = parseChinaDateOnlyToUtcMidnight(dateText);
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : "预计补签合同日期格式不正确"
    );
  }
  const today = chinaDateOnly(now);
  if (dateOnlyStringFromDbDate(parsed) < today) {
    throw new BadRequestException("预计补签合同日期不能早于今天");
  }
  return parsed;
}

const DEFAULT_ADVANCE_LIST_LIMIT = 200;
const MAX_ADVANCE_LIST_LIMIT = 200;

function canSelfReviewTemporaryAdvanceDuty(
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
      viaAssignment: identity.viaAssignment
    });
    return true;
  } catch {
    return false;
  }
}

function resolveTargetApprovalDuty(params: {
  approval: {
    currentNodeIndex: number;
    frozenNodes: Prisma.JsonValue;
    applicantUserId: string;
  };
  expectedNodeIndex?: number;
  actorUserId: string;
  actorRoles: readonly RoleKey[];
  actorScopes: ApprovalActorRoleScopes;
  forbiddenMessage: string;
  missingNodeMessage: string;
}): {
  isParallel: boolean;
  nodes: FrozenApprovalNode[];
  targetNodeIndex: number;
  targetNode: FrozenApprovalNode;
  identity: ApprovalReviewIdentity;
} {
  const nodes = Array.isArray(params.approval.frozenNodes)
    ? (params.approval.frozenNodes as unknown as FrozenApprovalNode[])
    : [];
  const isParallel = isParallelApprovalRound(nodes);
  if (hasVersionedApprovalNodes(nodes) && !isParallel) {
    throw new ConflictException("审批职责协议版本无效，请联系管理员核对");
  }

  if (isParallel) {
    const activeIndexes = activeApprovalNodeIndexes(nodes, 0);
    if (activeIndexes.length === 0) {
      throw new ConflictException("当前审批轮次所有岗位均已完成审批，请刷新核对");
    }
    if (params.expectedNodeIndex !== undefined) {
      if (params.expectedNodeIndex < 0 || params.expectedNodeIndex >= nodes.length) {
        throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
      }
      if (!activeIndexes.includes(params.expectedNodeIndex)) {
        throw new ConflictException("该审批岗位已完成办理，请刷新后重试");
      }
      const selectedNode = nodes[params.expectedNodeIndex];
      const selectedIdentity = resolveApprovalReviewIdentity({
        node: selectedNode,
        actorUserId: params.actorUserId,
        actorRoleKeys: params.actorRoles,
        actorRoleScopes: params.actorScopes
      });
      if (!selectedIdentity) {
        throw new ForbiddenException(params.forbiddenMessage);
      }
      return {
        isParallel: true,
        nodes,
        targetNodeIndex: params.expectedNodeIndex,
        targetNode: selectedNode,
        identity: selectedIdentity
      };
    }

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
        actorUserId: params.actorUserId,
        actorRoleKeys: params.actorRoles,
        actorRoleScopes: params.actorScopes
      });
      if (!candidateIdentity) continue;
      matchedDuties.push({ nodeIndex: idx, node: candidateNode, identity: candidateIdentity });
    }
    if (matchedDuties.length === 0) {
      throw new ForbiddenException(params.forbiddenMessage);
    }
    const eligibleDuties =
      params.approval.applicantUserId === params.actorUserId
        ? matchedDuties.filter((duty) =>
            canSelfReviewTemporaryAdvanceDuty(
              params.approval.applicantUserId,
              params.actorUserId,
              params.actorRoles,
              duty.identity
            )
          )
        : matchedDuties;
    if (eligibleDuties.length > 1) {
      throw new BadRequestException("您同时兼任多个待审岗位，请先选择要办理的审批岗位");
    }
    const chosen = eligibleDuties[0] ?? matchedDuties[0];
    return {
      isParallel: true,
      nodes,
      targetNodeIndex: chosen.nodeIndex,
      targetNode: chosen.node,
      identity: chosen.identity
    };
  }

  if (
    params.expectedNodeIndex !== undefined &&
    params.approval.currentNodeIndex !== params.expectedNodeIndex
  ) {
    throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
  }
  const currentNode = nodes[params.approval.currentNodeIndex];
  if (!currentNode) {
    throw new ConflictException(params.missingNodeMessage);
  }
  const currentIdentity = resolveApprovalReviewIdentity({
    node: currentNode,
    actorUserId: params.actorUserId,
    actorRoleKeys: params.actorRoles,
    actorRoleScopes: params.actorScopes
  });
  if (!currentIdentity) {
    throw new ForbiddenException(params.forbiddenMessage);
  }
  return {
    isParallel: false,
    nodes,
    targetNodeIndex: params.approval.currentNodeIndex,
    targetNode: currentNode,
    identity: currentIdentity
  };
}

function normalizeAdvanceListLimit(rawLimit?: string | number): number {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return DEFAULT_ADVANCE_LIST_LIMIT;
  }
  const parsed = typeof rawLimit === "number" ? rawLimit : Number(String(rawLimit).trim());
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestException("待补合同暂付款查询条数必须是大于 0 的整数");
  }
  return Math.min(parsed, MAX_ADVANCE_LIST_LIMIT);
}

@Injectable()
export class TemporaryContractAdvanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly approvalFreeze: ApprovalFreezeService,
    private readonly numbering: BusinessNumberingService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly projectFunding: ProjectFundingAvailabilityService,
    private readonly operatingSources: OperatingSourceReplayService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly notifications?: TemporaryContractAdvanceNotificationService,
    @Optional() private readonly approvalForms?: ApprovalFormService
  ) {}

  private async assertProjectActive(
    client: PrismaService | Prisma.TransactionClient,
    projectId: string,
    message: string
  ): Promise<void> {
    if (typeof client.project?.findUnique !== "function") {
      return;
    }
    const project = await client.project.findUnique({
      where: { id: projectId },
      select: { isActive: true }
    });
    if (!project || !project.isActive) {
      throw new ConflictException(message);
    }
  }

  private async assertApplicantProjectVisible(
    client: PrismaService | Prisma.TransactionClient,
    actorUserId: string,
    projectId: string,
    message: string
  ): Promise<void> {
    const visibility = this.projectVisibility as Partial<ProjectVisibilityService>;
    const visibleProjectIds =
      typeof visibility.visibleProjectIdsInTransaction === "function"
        ? await visibility.visibleProjectIdsInTransaction(
            client as Prisma.TransactionClient,
            actorUserId
          )
        : typeof visibility.visibleProjectIds === "function"
          ? await visibility.visibleProjectIds(actorUserId)
          : null;
    if (visibleProjectIds && !visibleProjectIds.includes(projectId)) {
      throw new ForbiddenException(message);
    }
  }

  async createOptions(actorUserId: string): Promise<TemporaryContractAdvanceCreateOptionsReadModel> {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(actorUserId);
    if (!visibleProjectIds.length) {
      return { projects: [] };
    }
    const [projects, roleMap, companies] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: visibleProjectIds }, isActive: true },
        orderBy: [{ code: "asc" }, { name: "asc" }],
        select: { id: true, code: true, name: true }
      }),
      this.projectVisibility.effectiveRoleKeysByProject(actorUserId, visibleProjectIds),
      this.prisma.projectParticipatingCompany.findMany({
        where: { projectId: { in: visibleProjectIds }, endedAt: null },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        select: {
          projectId: true,
          companyEntityId: true,
          companyEntityVersionId: true,
          companyNameSnapshot: true,
          companyCreditCodeSnapshot: true
        }
      })
    ]);

    const companyMap = new Map<
      string,
      Array<{
        companyEntityId: string;
        companyEntityVersionId: string;
        name: string;
        creditCode: string;
      }>
    >();
    for (const row of companies) {
      const list = companyMap.get(row.projectId) ?? [];
      if (!list.some((item) => item.companyEntityId === row.companyEntityId)) {
        list.push({
          companyEntityId: row.companyEntityId,
          companyEntityVersionId: row.companyEntityVersionId,
          name: row.companyNameSnapshot,
          creditCode: row.companyCreditCodeSnapshot ?? ""
        });
      }
      companyMap.set(row.projectId, list);
    }

    return {
      projects: projects
        .map((project) => {
          const roles = roleMap.get(project.id) ?? [];
          return {
            id: project.id,
            code: project.code,
            name: project.name,
            canCreate: canPerform("temporary_contract_advance.create", roles),
            participatingCompanies: companyMap.get(project.id) ?? []
          };
        })
        .filter((project) => project.canCreate)
    };
  }

  async list(
    actorUserId: string,
    query: { view?: string; projectId?: string; keyword?: string; limit?: string | number; sort?: string } = {}
  ): Promise<TemporaryContractAdvanceListResponseReadModel> {
    if (query.projectId !== undefined && typeof query.projectId !== "string") {
      throw new BadRequestException("项目筛选参数必须是文字");
    }
    if (query.view !== undefined && typeof query.view !== "string") {
      throw new BadRequestException("视图筛选参数必须是文字");
    }
    if (query.keyword !== undefined && typeof query.keyword !== "string") {
      throw new BadRequestException("搜索关键字必须是文字");
    }
    if (query.sort !== undefined && typeof query.sort !== "string") {
      throw new BadRequestException("排序参数必须是文字");
    }
    const take = normalizeAdvanceListLimit(query.limit);
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(actorUserId);
    const emptyResponse: TemporaryContractAdvanceListResponseReadModel = {
      summary: {
        totalCount: 0,
        pendingApprovalCount: 0,
        pendingPaymentCount: 0,
        openUnsettledCount: 0,
        overdueCount: 0,
        closedCount: 0,
        openBalanceTotalCents: "0",
        overdueBalanceTotalCents: "0"
      },
      items: []
    };
    if (!visibleProjectIds.length) {
      return emptyResponse;
    }

    const roleMap = await this.projectVisibility.effectiveRoleKeysByProject(
      actorUserId,
      visibleProjectIds
    );
    const readableProjectIds = visibleProjectIds.filter((projectId) =>
      canPerform("temporary_contract_advance.read", roleMap.get(projectId) ?? [])
    );

    const projectFilter = query.projectId?.trim();
    if (projectFilter && !readableProjectIds.includes(projectFilter)) {
      throw new ForbiddenException("当前账号无权查看所选项目的待补合同暂付款");
    }
    if (!readableProjectIds.length) {
      return emptyResponse;
    }

    const targetProjectIds = projectFilter ? [projectFilter] : readableProjectIds;
    const orderBy = temporaryAdvanceListOrderBy(query.sort);
    const draftStatuses = ["draft", "returned_for_revision"] as const;
    const rawRows = await this.prisma.temporaryContractAdvance.findMany({
      where: withDraftOwnerOnlyWhere(
        { projectId: { in: targetProjectIds } },
        actorUserId,
        { draftStatuses, ownerFields: ["applicantUserId"] }
      ) as Prisma.TemporaryContractAdvanceWhereInput,
      include: {
        expenseConversions: {
          where: { status: "approval_pending" },
          select: { amountCents: true }
        }
      },
      orderBy,
      take
    });
    const rows = filterVisibleDraftRecords(rawRows, {
      actorUserId,
      getStatus: (item) => item.status,
      getOwnerUserIds: (item) => [item.applicantUserId],
      draftStatuses
    });

    const projectIds = [...new Set(rows.map((row) => row.projectId))];
    const applicantIds = [...new Set(rows.map((row) => row.applicantUserId))];
    const pendingApprovalIds = rows
      .filter((row) => row.status === "approval_pending")
      .map((row) => row.id);
    const projectIdByAdvanceId = new Map(rows.map((row) => [row.id, row.projectId]));
    const [projects, users, activeApprovals, paymentHandlers] = await Promise.all([
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, code: true, name: true }
          })
        : [],
      applicantIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: applicantIds } },
            select: { id: true, name: true }
          })
        : [],
      loadActiveApprovalSummaries(
        this.prisma,
        TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
        pendingApprovalIds,
        {
          projectIdByBusinessId: projectIdByAdvanceId,
          prioritizeUserId: actorUserId
        }
      ),
      resolveRoleHolderNamesBatch(
        this.prisma,
        rows.flatMap((row) =>
          row.status === "approved_pending_payment" || row.status === "partially_paid"
            ? [{
                key: row.id,
                roleKeys: ["finance_staff"] as const,
                projectId: row.projectId,
                scope: "any" as const
              }]
            : []
        )
      )
    ]);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const userById = new Map(users.map((u) => [u.id, u.name]));

    const now = new Date();
    const mapped: Array<TemporaryContractAdvanceListItemReadModel & PendingHandlerFields> = rows.map((row) => {
      const pendingExpenseCents = row.expenseConversions.reduce(
        (sum, item) => sum + item.amountCents,
        0n
      );
      const balances = computeTemporaryAdvanceBalances(row, pendingExpenseCents, now);
      const project = projectById.get(row.projectId);
      const activeApproval = activeApprovals.get(row.id);
      const applicantName = userById.get(row.applicantUserId) ?? "未知经办人";
      let handlerFields: PendingHandlerFields = {};
      if (row.status === "approval_pending" && activeApproval) {
        handlerFields = {
          currentHandlerNames: activeApproval.currentHandlerNames,
          currentHandlerMode: activeApproval.currentHandlerMode,
          currentHandlerSubtitle: activeApproval.currentHandlerSubtitle,
          ...(activeApproval.myApprovalTurnState !== undefined
            ? {
                myApprovalTurnState: activeApproval.myApprovalTurnState,
                nodesAheadCount: activeApproval.nodesAheadCount ?? null,
                myUpcomingNodeName: activeApproval.myUpcomingNodeName ?? null
              }
            : {})
        };
      } else if (row.status === "approved_pending_payment" || row.status === "partially_paid") {
        const cashiers = paymentHandlers.get(row.id) ?? [];
        handlerFields = {
          currentHandlerNames: cashiers,
          currentHandlerMode: cashiers.length > 1 ? "any" : "single",
          currentHandlerSubtitle: row.status === "partially_paid" ? "待出纳继续付款" : "待出纳付款"
        };
      } else if (
        row.status === "returned_for_revision" ||
        row.status === "returned" ||
        row.status === "rejected"
      ) {
        handlerFields = {
          currentHandlerNames: userById.get(row.applicantUserId) ? [applicantName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "已退回待修改"
        };
      } else if (row.status === "draft") {
        handlerFields = {
          currentHandlerNames: userById.get(row.applicantUserId) ? [applicantName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "草稿待提交"
        };
      }
      return {
        id: row.id,
        code: row.code,
        projectId: row.projectId,
        projectCode: project?.code ?? "",
        projectName: project?.name ?? "未知项目",
        status: row.status as TemporaryContractAdvanceStatus,
        statusLabel: statusLabelOfTemporaryAdvance(row.status),
        ...handlerFields,
        payerCompanyEntityId: row.payerCompanyEntityId,
        payerCompanyNameSnapshot: row.payerCompanyNameSnapshot,
        payeeBusinessPartyId: row.payeeBusinessPartyId,
        payeeNameSnapshot: row.payeeNameSnapshot,
        payeeCreditCodeSnapshot: row.payeeCreditCodeSnapshot,
        expectedContractSummary: row.expectedContractSummary,
        urgencyReason: row.urgencyReason,
        expectedSignDate: dateOnlyStringFromDbDate(row.expectedSignDate),
        requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
        approvedAmountCents:
          row.approvedAmountCents !== null ? moneyCentsToApi(row.approvedAmountCents) : null,
        paidAmountCents: moneyCentsToApi(row.paidAmountCents),
        voidedRemainingAmountCents: moneyCentsToApi(
          (row as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n
        ),
        closedShortAt: (row as { closedShortAt?: Date | null }).closedShortAt?.toISOString() ?? null,
        closedShortReason: (row as { closedShortReason?: string | null }).closedShortReason ?? null,
        convertedAmountCents: moneyCentsToApi(row.convertedAmountCents),
        refundedAmountCents: moneyCentsToApi(row.refundedAmountCents),
        expenseConvertedAmountCents: moneyCentsToApi(row.expenseConvertedAmountCents),
        pendingExpenseConversionAmountCents: moneyCentsToApi(balances.pendingExpenseCents),
        openBalanceCents: moneyCentsToApi(balances.openBalanceCents),
        availableForClosureCents: moneyCentsToApi(balances.availableForClosureCents),
        isOverdue: balances.isOverdue,
        overdueDays: balances.overdueDays,
        applicantUserId: row.applicantUserId,
        applicantName,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        closedAt: row.closedAt ? row.closedAt.toISOString() : null
      };
    });

    let pendingApprovalCount = 0;
    let pendingPaymentCount = 0;
    let openUnsettledCount = 0;
    let overdueCount = 0;
    let closedCount = 0;
    let openBalanceTotal = 0n;
    let overdueBalanceTotal = 0n;

    for (const item of mapped) {
      if (item.status === "approval_pending" || item.status === "returned_for_revision") {
        pendingApprovalCount += 1;
      }
      if (item.status === "approved_pending_payment" || item.status === "partially_paid") {
        pendingPaymentCount += 1;
      }
      const openCents = BigInt(item.openBalanceCents);
      if (openCents > 0n) {
        openUnsettledCount += 1;
        openBalanceTotal += openCents;
      }
      if (item.isOverdue) {
        overdueCount += 1;
        overdueBalanceTotal += openCents > 0n
          ? openCents
          : BigInt(item.approvedAmountCents ?? item.requestedAmountCents);
      }
      if (item.status === "closed") {
        closedCount += 1;
      }
    }

    const view: ListView = LIST_VIEWS.includes(query.view as ListView)
      ? (query.view as ListView)
      : "all";
    const keyword = query.keyword?.trim().toLowerCase() ?? "";

    const filtered = mapped.filter((item) => {
      if (view === "pending_approval") {
        if (item.status !== "approval_pending" && item.status !== "returned_for_revision") {
          return false;
        }
      } else if (view === "pending_payment") {
        if (item.status !== "approved_pending_payment" && item.status !== "partially_paid") {
          return false;
        }
      } else if (view === "open" || view === "open_unsettled") {
        if (BigInt(item.openBalanceCents) <= 0n) return false;
      } else if (view === "overdue") {
        if (!item.isOverdue) return false;
      } else if (view === "closed") {
        if (item.status !== "closed") return false;
      }
      if (!keyword) return true;
      return (
        item.code.toLowerCase().includes(keyword) ||
        item.projectName.toLowerCase().includes(keyword) ||
        item.payeeNameSnapshot.toLowerCase().includes(keyword) ||
        item.expectedContractSummary.toLowerCase().includes(keyword)
      );
    });

    return {
      summary: {
        totalCount: mapped.length,
        pendingApprovalCount,
        pendingPaymentCount,
        openUnsettledCount,
        overdueCount,
        closedCount,
        openBalanceTotalCents: moneyCentsToApi(openBalanceTotal),
        overdueBalanceTotalCents: moneyCentsToApi(overdueBalanceTotal)
      },
      items: filtered
    };
  }

  async detail(
    idOrCode: string,
    actorUserId: string
  ): Promise<
    TemporaryContractAdvanceDetailReadModel & {
      capabilities: TemporaryContractAdvanceDetailReadModel["capabilities"] & {
        executionMode: "cashier" | "director_proxy" | null;
        requiresDirectorProxyReason: boolean;
      };
    }
  > {
    const visibleProjectIds = await this.projectVisibility.visibleProjectIds(actorUserId);
    const row = await this.prisma.temporaryContractAdvance.findFirst({
      where: { OR: [{ id: idOrCode }, { code: idOrCode }] },
      include: {
        attachments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        executions: { orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }] },
        contractConversions: { orderBy: [{ convertedAt: "desc" }, { id: "desc" }] },
        refunds: { orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }] },
        expenseConversions: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] }
      }
    });
    if (!row) {
      throw new NotFoundException("未找到对应的待补合同暂付款单据");
    }
    if (!visibleProjectIds.includes(row.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的待补合同暂付款");
    }

    const actorScopes = await this.projectVisibility.effectiveRoleScopes(actorUserId, row.projectId);
    const actorRoles = resolveEffectiveRoleKeys(
      actorScopes.globalRoleKeys,
      actorScopes.projectRoleKeys
    );
    if (!canPerform("temporary_contract_advance.read", actorRoles)) {
      throw new ForbiddenException("当前账号没有查看该待补合同暂付款单据的权限");
    }
    if (
      !canReadDraftRecord({
        status: row.status,
        actorUserId,
        ownerUserIds: [row.applicantUserId],
        draftStatuses: ["draft", "returned_for_revision"]
      })
    ) {
      throw new ForbiddenException("当前账号没有查看该待补合同暂付款单据的权限");
    }
    row.expenseConversions = filterVisibleDraftRecords(row.expenseConversions, {
      actorUserId,
      getStatus: (conv) => conv.status,
      getOwnerUserIds: (conv) => [conv.requestedByUserId]
    });

    const fileIds = Array.from(
      new Set([
        ...row.attachments.map((item) => item.fileId),
        ...row.executions.map((item) => item.voucherFileId),
        ...row.refunds.map((item) => item.voucherFileId)
      ])
    );
    const contractIds = Array.from(new Set(row.contractConversions.map((item) => item.contractId)));
    const expenseIds = row.expenseConversions.map((item) => item.id);

    const [
      project,
      mainApproval,
      expenseApprovals,
      files,
      convertedContracts,
      sameProjectOpenRows
    ] = await Promise.all([
      this.prisma.project.findUnique({
        where: { id: row.projectId },
        select: { id: true, code: true, name: true }
      }),
      this.prisma.approvalInstance.findFirst({
        where: {
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: row.id
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      }),
      expenseIds.length
        ? this.prisma.approvalInstance.findMany({
            where: {
              businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
              businessId: { in: expenseIds }
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }]
          })
        : [],
      fileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, originalName: true, sizeBytes: true, mimeType: true }
          })
        : [],
      contractIds.length
        ? this.prisma.contract.findMany({
            where: { id: { in: contractIds } },
            select: { id: true, code: true, name: true }
          })
        : [],
      this.prisma.temporaryContractAdvance.findMany({
        where: {
          projectId: row.projectId,
          status: { in: [...OPEN_OVERDUE_BLOCKING_STATUSES] }
        },
        select: {
          id: true,
          code: true,
          status: true,
          payeeBusinessPartyId: true,
          payeeCreditCodeSnapshot: true,
          payeeNormalizedName: true,
          expectedSignDate: true,
          paidAmountCents: true,
          convertedAmountCents: true,
          refundedAmountCents: true,
          expenseConvertedAmountCents: true
        }
      })
    ]);

    const approvalInstanceIds = [
      ...(mainApproval ? [mainApproval.id] : []),
      ...expenseApprovals.map((item) => item.id)
    ];
    const approvalLogs = approvalInstanceIds.length
      ? await this.prisma.approvalActionLog.findMany({
          where: { approvalInstanceId: { in: approvalInstanceIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        })
      : [];

    const userIds = Array.from(
      new Set([
        row.applicantUserId,
        ...row.attachments.map((item) => item.uploadedByUserId),
        ...row.executions.map((item) => item.executedByUserId),
        ...row.contractConversions.map((item) => item.convertedByUserId),
        ...row.refunds.map((item) => item.recordedByUserId),
        ...row.expenseConversions.map((item) => item.requestedByUserId),
        ...approvalLogs.map((item) => item.actorUserId)
      ])
    );
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true }
        })
      : [];
    const userById = new Map(users.map((u) => [u.id, u.name]));
    const fileById = new Map(files.map((f) => [f.id, f]));
    const contractById = new Map(convertedContracts.map((c) => [c.id, c]));

    const now = new Date();
    const pendingExpenseCents = row.expenseConversions
      .filter((item) => item.status === "approval_pending")
      .reduce((sum, item) => sum + item.amountCents, 0n);
    const balances = computeTemporaryAdvanceBalances(row, pendingExpenseCents, now);

    const buildApprovalView = (
      instance: {
        id: string;
        status: string;
        currentNodeIndex: number;
        frozenNodes: Prisma.JsonValue;
        applicantUserId: string;
        updatedAt: Date;
      } | null,
      options: { allowReturn: boolean; allowAmountAdjustment: boolean }
    ) => {
      if (!instance) return null;
      const nodes = Array.isArray(instance.frozenNodes)
        ? (instance.frozenNodes as unknown as FrozenApprovalNode[])
        : [];
      const isParallel = isParallelApprovalRound(nodes);
      const pendingDuties: TemporaryContractAdvancePendingDutyReadModel[] = [];
      if (instance.status === "in_progress") {
        const activeIndexes = activeApprovalNodeIndexes(nodes, instance.currentNodeIndex);
        for (const nodeIndex of activeIndexes) {
          const node = nodes[nodeIndex];
          if (!node) continue;
          const matchedIdentity = resolveApprovalReviewIdentity({
            node,
            actorUserId,
            actorRoleKeys: actorRoles,
            actorRoleScopes: actorScopes
          });
          if (!matchedIdentity) continue;
          if (
            !canSelfReviewTemporaryAdvanceDuty(
              instance.applicantUserId,
              actorUserId,
              actorRoles,
              matchedIdentity
            )
          ) {
            continue;
          }
          const roleKeys = Array.isArray(node.roleKeys)
            ? node.roleKeys.filter((role): role is string => typeof role === "string")
            : [];
          const isLastSerialNode = !isParallel && nodeIndex + 1 >= nodes.length;
          pendingDuties.push({
            nodeIndex,
            name: typeof node.name === "string" ? node.name : `节点 ${nodeIndex + 1}`,
            roleKeys,
            ...(options.allowAmountAdjustment
              ? {
                  canAdjustApprovedAmount: isParallel
                    ? isExecutiveTemporaryAdvanceNode(node)
                    : isLastSerialNode
                }
              : {}),
            requiresSelfReviewConfirmation: instance.applicantUserId === actorUserId
          });
        }
      }

      const canActOnNode = pendingDuties.length > 0;
      const currentNode =
        instance.status === "in_progress" ? nodes[instance.currentNodeIndex] : undefined;
      const currentNodeName =
        instance.status !== "in_progress"
          ? null
          : isParallel
            ? pendingDuties.length > 0
              ? pendingDuties.map((duty) => duty.name).join("、")
              : "多人审批"
            : currentNode && typeof currentNode.name === "string"
              ? currentNode.name
              : null;

      const rawInstanceLogs = approvalLogs.filter(
        (log) => log.approvalInstanceId === instance.id
      );
      const rejectionLog =
        instance.status === "rejected" || instance.status === "returned"
          ? [...rawInstanceLogs]
              .reverse()
              .find((log) => log.action === "reject" || log.action === "return_to_applicant")
          : undefined;
      const rejectedNodeIndex = (() => {
        if (!rejectionLog) return -1;
        const meta =
          rejectionLog.metadata &&
          typeof rejectionLog.metadata === "object" &&
          !Array.isArray(rejectionLog.metadata)
            ? (rejectionLog.metadata as Record<string, unknown>)
            : null;
        if (typeof meta?.nodeIndex === "number" && Number.isInteger(meta.nodeIndex)) {
          return meta.nodeIndex;
        }
        if (rejectionLog.approvedRoleKey) {
          return nodes.findIndex(
            (n) => Array.isArray(n.roleKeys) && n.roleKeys.includes(rejectionLog.approvedRoleKey!)
          );
        }
        return instance.currentNodeIndex;
      })();

      const instanceLogs = rawInstanceLogs.map((log) => ({
        id: log.id,
        action: log.action,
        actorName: userById.get(log.actorUserId) ?? "未知审批人",
        roleKey: log.approvedRoleKey ?? "",
        comment: log.comment,
        createdAt: log.createdAt.toISOString()
      }));

      return {
        instanceId: instance.id,
        status: instance.status,
        isParallel,
        currentNodeIndex: instance.currentNodeIndex,
        currentNodeName,
        updatedAt: instance.updatedAt.toISOString(),
        canApprove: canActOnNode,
        canReturn: options.allowReturn && canActOnNode,
        canReject: canActOnNode,
        canWithdraw:
          instance.status === "in_progress" &&
          instance.applicantUserId === actorUserId &&
          canWithdrawBeforeFirstApprovalFromLoaded(instance, rawInstanceLogs),
        requiresSelfReviewConfirmation:
          pendingDuties.length > 0 ? pendingDuties[0].requiresSelfReviewConfirmation : false,
        pendingDuties,
        nodes: nodes.map((node, index) => ({
          index,
          name: typeof node.name === "string" ? node.name : `节点 ${index + 1}`,
          status: isParallel
            ? instance.status === "approved" ||
              isApprovalDutyComplete(node as unknown as Record<string, unknown>)
              ? ("approved" as const)
              : (instance.status === "rejected" || instance.status === "returned") &&
                  index === rejectedNodeIndex
                ? ("rejected" as const)
                : instance.status === "in_progress"
                  ? ("current" as const)
                  : ("pending" as const)
            : instance.status === "approved"
              ? ("approved" as const)
              : (instance.status === "rejected" || instance.status === "returned") &&
                  index === instance.currentNodeIndex
                ? ("rejected" as const)
                : index < instance.currentNodeIndex
                  ? ("approved" as const)
                  : index === instance.currentNodeIndex && instance.status === "in_progress"
                    ? ("current" as const)
                    : ("pending" as const),
          roleKeys: Array.isArray(node.roleKeys) ? (node.roleKeys as string[]) : []
        })),
        logs: instanceLogs
      };
    };

    const approvalView = buildApprovalView(mainApproval, {
      allowReturn: true,
      allowAmountAdjustment: true
    });
    const expenseApprovalById = new Map<string, (typeof expenseApprovals)[number]>();
    for (const app of expenseApprovals) {
      if (!expenseApprovalById.has(app.businessId)) {
        expenseApprovalById.set(app.businessId, app);
      }
    }

    const refundedByExecution = new Map<string, bigint>();
    for (const refund of row.refunds) {
      refundedByExecution.set(
        refund.executionId,
        (refundedByExecution.get(refund.executionId) ?? 0n) + refund.amountCents
      );
    }

    const canBindContract =
      ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
        row.status as TemporaryContractAdvanceStatus
      ) &&
      balances.availableForClosureCents > 0n &&
      canPerform("temporary_contract_advance.bind_contract", actorRoles);
    const canRefund =
      ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
        row.status as TemporaryContractAdvanceStatus
      ) &&
      balances.availableForClosureCents > 0n &&
      canPerform("temporary_contract_advance.refund", actorRoles);
    const canRequestExpenseConversion =
      ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
        row.status as TemporaryContractAdvanceStatus
      ) &&
      balances.availableForClosureCents > 0n &&
      canPerform("temporary_contract_advance.convert_expense", actorRoles);
    const approvedCents = row.approvedAmountCents ?? row.requestedAmountCents;
    const voidedRemainingCents = (row as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n;
    const effectiveApprovedCents = approvedCents > voidedRemainingCents ? approvedCents - voidedRemainingCents : 0n;
    const companyExecutionCapability = resolveCompanyExecutionCapability(actorRoles);
    const canExecute =
      (row.status === "approved_pending_payment" || row.status === "partially_paid") &&
      row.paidAmountCents < effectiveApprovedCents &&
      companyExecutionCapability.canExecute;
    const canVoidRemaining =
      (row.status === "approved_pending_payment" || row.status === "partially_paid") &&
      voidedRemainingCents === 0n &&
      row.paidAmountCents < effectiveApprovedCents &&
      !(actorScopes.globalRoleKeys.includes("super_admin") && actorRoles.length === 0) &&
      (actorRoles.includes("finance_staff") || actorRoles.includes("finance_director"));

    const bindableContracts = canBindContract
      ? await this.loadBindableContractsForAdvance(row.projectId, row.payerCompanyEntityId, {
          payeeBusinessPartyId: row.payeeBusinessPartyId,
          payeeCreditCodeSnapshot: row.payeeCreditCodeSnapshot,
          payeeNormalizedName: row.payeeNormalizedName
        })
      : [];

    const sameProjectOverdueItems = sameProjectOpenRows
      .filter((candidate) => matchesCounterpartyIdentity(candidate, row))
      .map((candidate) => {
        const b = computeTemporaryAdvanceBalances(candidate, 0n, now);
        return {
          id: candidate.id,
          code: candidate.code,
          expectedSignDate: dateOnlyStringFromDbDate(candidate.expectedSignDate),
          overdueDays: b.overdueDays,
          openBalanceCents: moneyCentsToApi(b.openBalanceCents),
          isOverdue: b.isOverdue
        };
      })
      .filter((candidate) => candidate.isOverdue);

    return {
      item: {
        id: row.id,
        code: row.code,
        projectId: row.projectId,
        projectCode: project?.code ?? "",
        projectName: project?.name ?? "未知项目",
        status: row.status as TemporaryContractAdvanceStatus,
        statusLabel: statusLabelOfTemporaryAdvance(row.status),
        payerCompanyEntityId: row.payerCompanyEntityId,
        payerCompanyNameSnapshot: row.payerCompanyNameSnapshot,
        payeeBusinessPartyId: row.payeeBusinessPartyId,
        payeeNameSnapshot: row.payeeNameSnapshot,
        payeeCreditCodeSnapshot: row.payeeCreditCodeSnapshot,
        expectedContractSummary: row.expectedContractSummary,
        urgencyReason: row.urgencyReason,
        expectedSignDate: dateOnlyStringFromDbDate(row.expectedSignDate),
        requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
        approvedAmountCents:
          row.approvedAmountCents !== null ? moneyCentsToApi(row.approvedAmountCents) : null,
        paidAmountCents: moneyCentsToApi(row.paidAmountCents),
        voidedRemainingAmountCents: moneyCentsToApi(voidedRemainingCents),
        closedShortAt: (row as { closedShortAt?: Date | null }).closedShortAt?.toISOString() ?? null,
        closedShortReason: (row as { closedShortReason?: string | null }).closedShortReason ?? null,
        convertedAmountCents: moneyCentsToApi(row.convertedAmountCents),
        refundedAmountCents: moneyCentsToApi(row.refundedAmountCents),
        expenseConvertedAmountCents: moneyCentsToApi(row.expenseConvertedAmountCents),
        pendingExpenseConversionAmountCents: moneyCentsToApi(balances.pendingExpenseCents),
        openBalanceCents: moneyCentsToApi(balances.openBalanceCents),
        availableForClosureCents: moneyCentsToApi(balances.availableForClosureCents),
        isOverdue: balances.isOverdue,
        overdueDays: balances.overdueDays,
        applicantUserId: row.applicantUserId,
        applicantName: userById.get(row.applicantUserId) ?? "未知经办人",
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        closedAt: row.closedAt ? row.closedAt.toISOString() : null
      },
      payeeBankName: row.payeeBankName,
      payeeBankAccount: row.payeeBankAccount,
      attachments: row.attachments.map((att) => {
        const file = fileById.get(att.fileId);
        return {
          id: att.id,
          fileId: att.fileId,
          originalName: file?.originalName ?? "急付附件",
          sizeBytes: file?.sizeBytes ?? 0,
          mimeType: file?.mimeType ?? "application/octet-stream",
          uploadedByUserId: att.uploadedByUserId,
          uploadedByName: userById.get(att.uploadedByUserId) ?? "未知上传人",
          createdAt: att.createdAt.toISOString()
        };
      }),
      executions: row.executions.map((exec) => {
        const refunded = refundedByExecution.get(exec.id) ?? 0n;
        const maxRefundableByExec = exec.amountCents > refunded ? exec.amountCents - refunded : 0n;
        const refundable =
          maxRefundableByExec < balances.availableForClosureCents
            ? maxRefundableByExec
            : balances.availableForClosureCents;
        return {
          id: exec.id,
          amountCents: moneyCentsToApi(exec.amountCents),
          refundedAmountCents: moneyCentsToApi(refunded),
          refundableAmountCents: moneyCentsToApi(refundable),
          paidAt: chinaDateOnly(exec.paidAt),
          voucherFileId: exec.voucherFileId,
          voucherFileName: fileById.get(exec.voucherFileId)?.originalName ?? "银行打款凭证",
          executedByUserId: exec.executedByUserId,
          executedByName: userById.get(exec.executedByUserId) ?? "未知出纳",
          companyEntityNameSnapshot: exec.companyEntityNameSnapshot,
          note: exec.note,
          createdAt: exec.createdAt.toISOString()
        };
      }),
      contractConversions: row.contractConversions.map((conv) => {
        const contract = contractById.get(conv.contractId);
        return {
          id: conv.id,
          contractId: conv.contractId,
          contractCode: contract?.code ?? "",
          contractName: contract?.name ?? "已转挂合同",
          contractVersionId: conv.contractVersionId,
          amountCents: moneyCentsToApi(conv.amountCents),
          note: conv.note,
          advanceWarningExceeded: conv.advanceWarningExceeded,
          advanceCumulativeRatioBps: conv.advanceCumulativeRatioBps,
          convertedByUserId: conv.convertedByUserId,
          convertedByName: userById.get(conv.convertedByUserId) ?? "未知经办人",
          convertedAt: conv.convertedAt.toISOString()
        };
      }),
      refunds: row.refunds.map((refund) => ({
        id: refund.id,
        executionId: refund.executionId,
        amountCents: moneyCentsToApi(refund.amountCents),
        receivedAt: dateOnlyStringFromDbDate(refund.receivedAt),
        voucherFileId: refund.voucherFileId,
        voucherFileName: fileById.get(refund.voucherFileId)?.originalName ?? "银行退款回单",
        reason: refund.reason,
        recordedByUserId: refund.recordedByUserId,
        recordedByName: userById.get(refund.recordedByUserId) ?? "未知财务",
        createdAt: refund.createdAt.toISOString()
      })),
      expenseConversions: row.expenseConversions.map((conv) => {
        const expApproval = buildApprovalView(expenseApprovalById.get(conv.id) ?? null, {
          allowReturn: false,
          allowAmountAdjustment: false
        });
        const isConvApplicant = conv.requestedByUserId === actorUserId;
        const statusLabel =
          conv.status === "draft"
            ? "草稿"
            : conv.status === "abandoned"
              ? "已放弃"
              : (TEMPORARY_ADVANCE_EXPENSE_CONVERSION_STATUS_LABELS[
                  conv.status as keyof typeof TEMPORARY_ADVANCE_EXPENSE_CONVERSION_STATUS_LABELS
                ] ?? conv.status);
        return {
          id: conv.id,
          code: conv.code,
          amountCents: moneyCentsToApi(conv.amountCents),
          costCategoryCode: conv.costCategoryCode,
          costCategoryLabel: expenseCategoryLabelOf(conv.costCategoryCode),
          reason: conv.reason,
          status: conv.status,
          statusLabel,
          requestedByUserId: conv.requestedByUserId,
          requestedByName: userById.get(conv.requestedByUserId) ?? "未知经办人",
          approvedAt: conv.approvedAt ? conv.approvedAt.toISOString() : null,
          createdAt: conv.createdAt.toISOString(),
          updatedAt: conv.updatedAt.toISOString(),
          canWithdrawApproval: conv.status === "approval_pending" && Boolean(expApproval?.canWithdraw),
          canEditDraft: conv.status === "draft" && isConvApplicant,
          canResubmit: conv.status === "draft" && isConvApplicant,
          canAbandonDraft: conv.status === "draft" && isConvApplicant,
          ...(expApproval
            ? {
                approval: {
                  instanceId: expApproval.instanceId,
                  status: expApproval.status,
                  isParallel: expApproval.isParallel,
                  currentNodeIndex: expApproval.currentNodeIndex,
                  currentNodeName: expApproval.currentNodeName,
                  updatedAt: expApproval.updatedAt,
                  canApprove: expApproval.canApprove,
                  canReject: expApproval.canReject,
                  canWithdraw: expApproval.canWithdraw,
                  requiresSelfReviewConfirmation: expApproval.requiresSelfReviewConfirmation,
                  pendingDuties: expApproval.pendingDuties,
                  nodes: expApproval.nodes,
                  logs: expApproval.logs
                }
              }
            : {})
        };
      }),
      approval: approvalView,
      capabilities: {
        canRevise:
          (row.status === "draft" || row.status === "returned_for_revision") &&
          row.applicantUserId === actorUserId &&
          canPerform("temporary_contract_advance.create", actorRoles),
        canAbandon:
          (row.status === "draft" || row.status === "returned_for_revision") &&
          row.applicantUserId === actorUserId,
        canVoidApproved:
          row.status === "approved_pending_payment" &&
          row.paidAmountCents === 0n &&
          row.executions.length === 0 &&
          row.convertedAmountCents === 0n &&
          row.refundedAmountCents === 0n &&
          row.expenseConvertedAmountCents === 0n &&
          !(actorScopes.globalRoleKeys.includes("super_admin") && actorRoles.length === 0) &&
          (row.applicantUserId === actorUserId ||
            canPerform("temporary_contract_advance.void_approved", actorRoles)),
        canVoidRemaining,
        canExecute,
        executionMode: canExecute ? companyExecutionCapability.executionMode : null,
        requiresDirectorProxyReason: canExecute
          ? companyExecutionCapability.requiresDirectorProxyReason
          : false,
        canBindContract,
        canRefund,
        canRequestExpenseConversion
      },
      bindableContracts,
      ...(sameProjectOverdueItems.length
        ? {
            sameProjectOverdueWarning: {
              hasOverdue: true,
              message: `本项目对「${row.payeeNameSnapshot}」存在 ${sameProjectOverdueItems.length} 笔超期未补签合同暂付款，核销前将拦截对该收款方的新增未签合同急付。`,
              items: sameProjectOverdueItems.map((item) => ({
                id: item.id,
                code: item.code,
                expectedSignDate: item.expectedSignDate,
                overdueDays: item.overdueDays,
                openBalanceCents: item.openBalanceCents
              }))
            }
          }
        : {})
    };
  }

  async create(actorUserId: string, input: CreateTemporaryContractAdvanceDto) {
    const requestedAmountCents = parsePositiveCents(input.requestedAmountCents, "申请金额");
    const expectedSignDate = parseExpectedSignDateForSubmission(input.expectedSignDate);
    const attachmentFileIds = Array.from(
      new Set(input.attachmentFileIds.map((id) => id.trim()).filter(Boolean))
    );
    if (!attachmentFileIds.length) {
      throw new BadRequestException("请至少上传 1 份急付依据附件");
    }

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          input.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        if (!canPerform("temporary_contract_advance.create", actorRoles)) {
          throw new ForbiddenException("当前账号没有在本项目发起待补合同暂付款的权限");
        }

        // 锁定本项目，串行化同项目同收款方的超期未核销拦截检查
        const [project] = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(Prisma.sql`
          SELECT "id", "isActive" FROM "Project" WHERE "id" = ${input.projectId} FOR UPDATE
        `);
        if (!project || !project.isActive) {
          throw new BadRequestException("所属项目不存在或已停用");
        }

        const company = await tx.projectParticipatingCompany.findFirst({
          where: {
            projectId: input.projectId,
            companyEntityId: input.payerCompanyEntityId,
            endedAt: null
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
        });
        if (!company || !company.companyCreditCodeSnapshot?.trim()) {
          throw new BadRequestException("所选我方付款主体公司不是本项目的有效参与公司");
        }

        let payeeBusinessPartyId: string | null = null;
        let payeeBusinessPartyVersionId: string | null = null;
        let payeeNameSnapshot = input.payeeName.trim();
        let payeeCreditCodeSnapshot = input.payeeCreditCode?.trim().toUpperCase() || null;

        if (input.payeeBusinessPartyId?.trim()) {
          const party = await tx.businessParty.findUnique({
            where: { id: input.payeeBusinessPartyId.trim() }
          });
          if (!party || party.status !== "active") {
            throw new BadRequestException("所选收款方合作单位不存在或已停用");
          }
          const latestVersion = await tx.businessPartyVersion.findFirst({
            where: { businessPartyId: party.id },
            orderBy: [{ versionNo: "desc" }]
          });
          payeeBusinessPartyId = party.id;
          payeeBusinessPartyVersionId = latestVersion?.id ?? null;
          payeeNameSnapshot = party.name;
          payeeCreditCodeSnapshot =
            party.unifiedSocialCreditCode?.trim().toUpperCase() || payeeCreditCodeSnapshot;
        }
        const payeeNormalizedName = normalizeTemporaryAdvanceCounterpartyName(payeeNameSnapshot);

        await this.assertNoSameProjectOverdueForCounterparty(tx, input.projectId, {
          payeeBusinessPartyId,
          payeeCreditCodeSnapshot,
          payeeNormalizedName
        });

        await this.assertAttachmentsOwnedAndAvailable(tx, attachmentFileIds, actorUserId);

        const frozenNodes = buildSerialTemporaryAdvanceNodes(
          this.approvalFreeze.freeze(
            TEMPORARY_ADVANCE_APPROVAL_NODES.map((node) => ({
              name: node.name,
              mode: node.mode,
              roleKeys: [...node.roleKeys]
            })),
            requestedAmountCents
          )
        );
        await assertProjectApprovalNodesConfigured(tx, input.projectId, frozenNodes, actorUserId);

        const code = await this.numbering.allocateDaily(tx, "ZFK");
        const created = await tx.temporaryContractAdvance.create({
          data: {
            code,
            projectId: input.projectId,
            status: "approval_pending",
            payerCompanyEntityId: company.companyEntityId,
            payerCompanyEntityVersionId: company.companyEntityVersionId,
            payerCompanyNameSnapshot: company.companyNameSnapshot,
            payerCompanyCreditCodeSnapshot: company.companyCreditCodeSnapshot,
            payeeBusinessPartyId,
            payeeBusinessPartyVersionId,
            payeeNameSnapshot,
            payeeNormalizedName,
            payeeCreditCodeSnapshot,
            payeeBankName: input.payeeBankName?.trim() || null,
            payeeBankAccount: input.payeeBankAccount?.trim() || null,
            expectedContractSummary: input.expectedContractSummary.trim(),
            urgencyReason: input.urgencyReason.trim(),
            expectedSignDate,
            requestedAmountCents,
            applicantUserId: actorUserId
          }
        });

        await tx.temporaryContractAdvanceAttachment.createMany({
          data: attachmentFileIds.map((fileId) => ({
            temporaryAdvanceId: created.id,
            fileId,
            uploadedByUserId: actorUserId
          }))
        });

        const approval = await tx.approvalInstance.create({
          data: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: created.id,
            flowType: TEMPORARY_CONTRACT_ADVANCE_FLOW_TYPE,
            applicantUserId: actorUserId,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.create",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: created.id,
          metadata: {
            code: created.code,
            projectId: created.projectId,
            payeeName: created.payeeNameSnapshot,
            payeeBusinessPartyId: created.payeeBusinessPartyId,
            expectedSignDate: dateOnlyStringFromDbDate(created.expectedSignDate),
            requestedAmountCents: moneyCentsToApi(created.requestedAmountCents),
            attachmentCount: attachmentFileIds.length,
            approvalInstanceId: approval.id
          }
        });

        const noticeQueued = this.notifications
          ? await this.notifications.queueDuty(tx, { roundId: approval.id, actorUserId })
          : false;

        return {
          result: {
            id: created.id,
            code: created.code,
            status: created.status,
            approvalInstanceId: approval.id
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.create" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  private async resolveMutableAdvanceFields(
    tx: Prisma.TransactionClient,
    current: {
      id: string;
      projectId: string;
      payerCompanyEntityId: string;
      payerCompanyEntityVersionId: string;
      payerCompanyNameSnapshot: string;
      payerCompanyCreditCodeSnapshot: string;
      payeeBusinessPartyId: string | null;
      payeeBusinessPartyVersionId: string | null;
      payeeNameSnapshot: string;
      payeeNormalizedName: string;
      payeeCreditCodeSnapshot: string | null;
      payeeBankName: string | null;
      payeeBankAccount: string | null;
    },
    actorUserId: string,
    input: ReviseTemporaryContractAdvanceDto,
    options: { requireFutureSignDate: boolean }
  ) {
    const requestedAmountCents = parsePositiveCents(input.requestedAmountCents, "申请金额");
    const expectedSignDate = options.requireFutureSignDate
      ? parseExpectedSignDateForSubmission(input.expectedSignDate)
      : (() => {
          try {
            return parseChinaDateOnlyToUtcMidnight(input.expectedSignDate);
          } catch (error) {
            throw new BadRequestException(
              error instanceof Error ? error.message : "预计补签合同日期格式不正确"
            );
          }
        })();

    const targetProjectId = input.projectId?.trim() || current.projectId;
    const projectChanged = targetProjectId !== current.projectId;
    const targetPayerCompanyEntityId =
      input.payerCompanyEntityId?.trim() || current.payerCompanyEntityId;
    const payerCompanyChanged =
      projectChanged || targetPayerCompanyEntityId !== current.payerCompanyEntityId;

    if (projectChanged) {
      const targetScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
        tx,
        actorUserId,
        targetProjectId
      );
      const targetRoles = resolveEffectiveRoleKeys(
        targetScopes.globalRoleKeys,
        targetScopes.projectRoleKeys
      );
      if (!canPerform("temporary_contract_advance.create", targetRoles)) {
        throw new ForbiddenException("当前账号没有在目标项目发起待补合同暂付款的权限");
      }
    }

    const [project] = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>(Prisma.sql`
      SELECT "id", "isActive" FROM "Project" WHERE "id" = ${targetProjectId} FOR UPDATE
    `);
    if (project && !project.isActive) {
      throw new BadRequestException("目标所属项目不存在或已停用");
    }

    let payerCompanyEntityId = current.payerCompanyEntityId;
    let payerCompanyEntityVersionId = current.payerCompanyEntityVersionId;
    let payerCompanyNameSnapshot = current.payerCompanyNameSnapshot;
    let payerCompanyCreditCodeSnapshot = current.payerCompanyCreditCodeSnapshot;

    if (payerCompanyChanged) {
      const company = await tx.projectParticipatingCompany.findFirst({
        where: {
          projectId: targetProjectId,
          companyEntityId: targetPayerCompanyEntityId,
          endedAt: null
        },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
      });
      if (!company || !company.companyCreditCodeSnapshot?.trim()) {
        throw new BadRequestException("所选我方付款主体公司不是目标项目的有效参与公司");
      }
      payerCompanyEntityId = company.companyEntityId;
      payerCompanyEntityVersionId = company.companyEntityVersionId;
      payerCompanyNameSnapshot = company.companyNameSnapshot;
      payerCompanyCreditCodeSnapshot = company.companyCreditCodeSnapshot;
    }

    let payeeBusinessPartyId = current.payeeBusinessPartyId;
    let payeeBusinessPartyVersionId = current.payeeBusinessPartyVersionId;
    let payeeNameSnapshot =
      input.payeeName !== undefined ? input.payeeName.trim() : current.payeeNameSnapshot;
    let payeeCreditCodeSnapshot =
      input.payeeCreditCode !== undefined
        ? input.payeeCreditCode?.trim().toUpperCase() || null
        : current.payeeCreditCodeSnapshot;

    if (input.payeeBusinessPartyId !== undefined) {
      const trimmedPartyId = input.payeeBusinessPartyId?.trim() || "";
      if (!trimmedPartyId) {
        payeeBusinessPartyId = null;
        payeeBusinessPartyVersionId = null;
      } else {
        const party = await tx.businessParty.findUnique({
          where: { id: trimmedPartyId }
        });
        if (!party || party.status !== "active") {
          throw new BadRequestException("所选收款方合作单位不存在或已停用");
        }
        const latestVersion = await tx.businessPartyVersion.findFirst({
          where: { businessPartyId: party.id },
          orderBy: [{ versionNo: "desc" }]
        });
        payeeBusinessPartyId = party.id;
        payeeBusinessPartyVersionId = latestVersion?.id ?? null;
        payeeNameSnapshot = party.name;
        payeeCreditCodeSnapshot =
          party.unifiedSocialCreditCode?.trim().toUpperCase() || payeeCreditCodeSnapshot;
      }
    }
    if (!payeeNameSnapshot) {
      throw new BadRequestException("请填写收款方名称");
    }
    const payeeNormalizedName = normalizeTemporaryAdvanceCounterpartyName(payeeNameSnapshot);
    const payeeBankName =
      input.payeeBankName !== undefined
        ? input.payeeBankName?.trim() || null
        : current.payeeBankName;
    const payeeBankAccount =
      input.payeeBankAccount !== undefined
        ? input.payeeBankAccount?.trim() || null
        : current.payeeBankAccount;

    if (input.attachmentFileIds !== undefined) {
      const nextIds = Array.from(
        new Set(input.attachmentFileIds.map((fileId) => fileId.trim()).filter(Boolean))
      );
      if (!nextIds.length) {
        throw new BadRequestException("请至少保留 1 份急付依据附件");
      }
      const existingAttachments = await tx.temporaryContractAdvanceAttachment.findMany({
        where: { temporaryAdvanceId: current.id },
        select: { fileId: true }
      });
      const existingSet = new Set(existingAttachments.map((item) => item.fileId));
      const addedIds = nextIds.filter((fileId) => !existingSet.has(fileId));
      if (addedIds.length) {
        await this.assertAttachmentsOwnedAndAvailable(tx, addedIds, actorUserId);
        await tx.temporaryContractAdvanceAttachment.createMany({
          data: addedIds.map((fileId) => ({
            temporaryAdvanceId: current.id,
            fileId,
            uploadedByUserId: actorUserId
          }))
        });
      }
      const removedIds = [...existingSet].filter((fileId) => !nextIds.includes(fileId));
      if (removedIds.length) {
        await tx.temporaryContractAdvanceAttachment.deleteMany({
          where: { temporaryAdvanceId: current.id, fileId: { in: removedIds } }
        });
      }
    }

    return {
      targetProjectId,
      projectChanged,
      payerCompanyEntityId,
      payerCompanyEntityVersionId,
      payerCompanyNameSnapshot,
      payerCompanyCreditCodeSnapshot,
      payeeBusinessPartyId,
      payeeBusinessPartyVersionId,
      payeeNameSnapshot,
      payeeNormalizedName,
      payeeCreditCodeSnapshot,
      payeeBankName,
      payeeBankAccount,
      expectedContractSummary: input.expectedContractSummary.trim(),
      urgencyReason: input.urgencyReason.trim(),
      expectedSignDate,
      requestedAmountCents
    };
  }

  async saveDraft(
    id: string,
    actorUserId: string,
    input: SaveTemporaryContractAdvanceDraftDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据更新时间");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (current.status !== "draft" && current.status !== "returned_for_revision") {
          throw new ConflictException("只有草稿或退回待修订状态的待补合同暂付款才可以保存草稿");
        }
        if (current.applicantUserId !== actorUserId) {
          throw new ForbiddenException("只有原经办申请人可以编辑草稿");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }

        const resolved = await this.resolveMutableAdvanceFields(
          tx,
          current,
          actorUserId,
          input,
          { requireFutureSignDate: false }
        );

        const updated = await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            status: "draft",
            projectId: resolved.targetProjectId,
            payerCompanyEntityId: resolved.payerCompanyEntityId,
            payerCompanyEntityVersionId: resolved.payerCompanyEntityVersionId,
            payerCompanyNameSnapshot: resolved.payerCompanyNameSnapshot,
            payerCompanyCreditCodeSnapshot: resolved.payerCompanyCreditCodeSnapshot,
            payeeBusinessPartyId: resolved.payeeBusinessPartyId,
            payeeBusinessPartyVersionId: resolved.payeeBusinessPartyVersionId,
            payeeNameSnapshot: resolved.payeeNameSnapshot,
            payeeNormalizedName: resolved.payeeNormalizedName,
            payeeCreditCodeSnapshot: resolved.payeeCreditCodeSnapshot,
            payeeBankName: resolved.payeeBankName,
            payeeBankAccount: resolved.payeeBankAccount,
            expectedContractSummary: resolved.expectedContractSummary,
            urgencyReason: resolved.urgencyReason,
            expectedSignDate: resolved.expectedSignDate,
            requestedAmountCents: resolved.requestedAmountCents,
            approvedAmountCents: null
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.save_draft",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            projectId: resolved.targetProjectId,
            projectChanged: resolved.projectChanged,
            payerCompanyEntityId: resolved.payerCompanyEntityId,
            payeeName: resolved.payeeNameSnapshot,
            requestedAmountCents: moneyCentsToApi(resolved.requestedAmountCents),
            expectedSignDate: dateOnlyStringFromDbDate(resolved.expectedSignDate)
          }
        });

        return {
          id: updated.id,
          code: updated.code,
          status: updated.status,
          updatedAt: updated.updatedAt.toISOString()
        };
      },
      { label: "temporary_contract_advance.save_draft" }
    );
  }

  async reviseAndSubmit(
    id: string,
    actorUserId: string,
    input: ReviseTemporaryContractAdvanceDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据更新时间");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (current.status !== "draft" && current.status !== "returned_for_revision") {
          throw new ConflictException("只有草稿或退回待修订状态的待补合同暂付款才可以修改重提");
        }
        if (current.applicantUserId !== actorUserId) {
          throw new ForbiddenException("只有原经办申请人可以修改并重新提交");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }

        const resolved = await this.resolveMutableAdvanceFields(
          tx,
          current,
          actorUserId,
          input,
          { requireFutureSignDate: true }
        );

        await this.assertNoSameProjectOverdueForCounterparty(
          tx,
          resolved.targetProjectId,
          {
            payeeBusinessPartyId: resolved.payeeBusinessPartyId,
            payeeCreditCodeSnapshot: resolved.payeeCreditCodeSnapshot,
            payeeNormalizedName: resolved.payeeNormalizedName
          },
          current.id
        );

        const frozenNodes = buildSerialTemporaryAdvanceNodes(
          this.approvalFreeze.freeze(
            TEMPORARY_ADVANCE_APPROVAL_NODES.map((node) => ({
              name: node.name,
              mode: node.mode,
              roleKeys: [...node.roleKeys]
            })),
            resolved.requestedAmountCents
          )
        );
        await assertProjectApprovalNodesConfigured(
          tx,
          resolved.targetProjectId,
          frozenNodes,
          actorUserId
        );

        const updated = await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            status: "approval_pending",
            projectId: resolved.targetProjectId,
            payerCompanyEntityId: resolved.payerCompanyEntityId,
            payerCompanyEntityVersionId: resolved.payerCompanyEntityVersionId,
            payerCompanyNameSnapshot: resolved.payerCompanyNameSnapshot,
            payerCompanyCreditCodeSnapshot: resolved.payerCompanyCreditCodeSnapshot,
            payeeBusinessPartyId: resolved.payeeBusinessPartyId,
            payeeBusinessPartyVersionId: resolved.payeeBusinessPartyVersionId,
            payeeNameSnapshot: resolved.payeeNameSnapshot,
            payeeNormalizedName: resolved.payeeNormalizedName,
            payeeCreditCodeSnapshot: resolved.payeeCreditCodeSnapshot,
            payeeBankName: resolved.payeeBankName,
            payeeBankAccount: resolved.payeeBankAccount,
            expectedContractSummary: resolved.expectedContractSummary,
            urgencyReason: resolved.urgencyReason,
            expectedSignDate: resolved.expectedSignDate,
            requestedAmountCents: resolved.requestedAmountCents,
            approvedAmountCents: null
          }
        });

        const approval = await tx.approvalInstance.create({
          data: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: current.id,
            flowType: TEMPORARY_CONTRACT_ADVANCE_FLOW_TYPE,
            applicantUserId: actorUserId,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.revise_submit",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            projectId: resolved.targetProjectId,
            projectChanged: resolved.projectChanged,
            payerCompanyEntityId: resolved.payerCompanyEntityId,
            payeeName: resolved.payeeNameSnapshot,
            requestedAmountCents: moneyCentsToApi(resolved.requestedAmountCents),
            expectedSignDate: dateOnlyStringFromDbDate(resolved.expectedSignDate),
            approvalInstanceId: approval.id
          }
        });

        const noticeQueued = this.notifications
          ? await this.notifications.queueDuty(tx, { roundId: approval.id, actorUserId })
          : false;

        return {
          result: {
            id: updated.id,
            code: updated.code,
            status: updated.status,
            approvalInstanceId: approval.id
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.revise_and_submit" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  async abandon(id: string, actorUserId: string, input: AbandonTemporaryContractAdvanceDto) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据更新时间");
    const reason = input.reason.trim();
    if (!reason) {
      throw new BadRequestException("请填写放弃或作废原因");
    }

    const hasPreCheckAdvance =
      typeof (this.prisma as unknown as { temporaryContractAdvance?: { findUnique?: unknown } })
        ?.temporaryContractAdvance?.findUnique === "function";
    let verifyPasswordInTx:
      | ((tx: Prisma.TransactionClient) => Promise<void>)
      | null = null;
    if (hasPreCheckAdvance) {
      const current = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
      if (!current) {
        throw new NotFoundException("未找到对应的待补合同暂付款单据");
      }
      if (current.status === "approved_pending_payment") {
        if (typeof this.prisma.user?.findUnique === "function") {
          const actor = await this.prisma.user.findUnique({
            where: { id: actorUserId },
            select: { isActive: true }
          });
          if (!actor?.isActive) {
            throw new ForbiddenException("当前账号不存在或已停用");
          }
        }
        await this.assertProjectActive(
          this.prisma,
          current.projectId,
          "所属项目已停用，不能作废或放弃待补合同暂付款"
        );
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          this.prisma,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        const isPureSuperAdmin =
          actorScopes.globalRoleKeys.includes("super_admin") && actorRoles.length === 0;
        const isApplicant = current.applicantUserId === actorUserId;
        const hasVoidRole = canPerform("temporary_contract_advance.void_approved", actorRoles);
        if (isPureSuperAdmin || (!isApplicant && !hasVoidRole)) {
          throw new ForbiddenException(
            "只有财务主管、出纳、综合部主管或原申请人可以作废已批未付的待补合同暂付款"
          );
        }
        if (isApplicant && !hasVoidRole) {
          await this.assertApplicantProjectVisible(
            this.prisma,
            actorUserId,
            current.projectId,
            "您已不再具备该项目访问权限，不能作废该待补合同暂付款"
          );
        }
        if (
          current.paidAmountCents !== 0n ||
          current.convertedAmountCents !== 0n ||
          current.refundedAmountCents !== 0n ||
          current.expenseConvertedAmountCents !== 0n
        ) {
          throw new ConflictException("该待补合同暂付款已发生实际付款或核销，不能直接作废");
        }
        if (typeof this.prisma.temporaryContractAdvanceExecution?.count === "function") {
          const executionCount = await this.prisma.temporaryContractAdvanceExecution.count({
            where: { temporaryAdvanceId: current.id }
          });
          if (executionCount > 0) {
            throw new ConflictException("该待补合同暂付款已存在实际付款记录，不能直接作废");
          }
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        const rawConfirmationPassword = input.confirmationPassword;
        if (!rawConfirmationPassword?.trim()) {
          throw new BadRequestException("作废已审批待实付的急付单必须输入本人当前登录密码二次确认");
        }
        if (this.auth) {
          verifyPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            rawConfirmationPassword,
            { passTxToLegacyMock: true }
          );
        }
      }
    }

    const { result, voidedApproved } = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (current.status === "abandoned") {
          throw new ConflictException("该待补合同暂付款已放弃或作废，请勿重复操作");
        }
        if (
          current.status === "partially_paid" ||
          current.status === "paid_open" ||
          current.status === "closed"
        ) {
          throw new ConflictException(
            "该待补合同暂付款已发生实际付款，不能直接作废，请通过补签合同转挂、对方退款或转无合同费用核销"
          );
        }
        if (current.status === "approved_pending_payment") {
          if (typeof tx.user?.findUnique === "function") {
            const actor = await tx.user.findUnique({
              where: { id: actorUserId },
              select: { isActive: true }
            });
            if (!actor?.isActive) {
              throw new ForbiddenException("当前账号不存在或已停用");
            }
          }
          await this.assertProjectActive(
            tx,
            current.projectId,
            "所属项目已停用，不能作废或放弃待补合同暂付款"
          );
          const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
            tx,
            actorUserId,
            current.projectId
          );
          const actorRoles = resolveEffectiveRoleKeys(
            actorScopes.globalRoleKeys,
            actorScopes.projectRoleKeys
          );
          const isPureSuperAdmin =
            actorScopes.globalRoleKeys.includes("super_admin") && actorRoles.length === 0;
          const isApplicant = current.applicantUserId === actorUserId;
          const hasVoidRole = canPerform("temporary_contract_advance.void_approved", actorRoles);
          if (isPureSuperAdmin || (!isApplicant && !hasVoidRole)) {
            throw new ForbiddenException(
              "只有财务主管、出纳、综合部主管或原申请人可以作废已批未付的待补合同暂付款"
            );
          }
          if (isApplicant && !hasVoidRole) {
            await this.assertApplicantProjectVisible(
              tx,
              actorUserId,
              current.projectId,
              "您已不再具备该项目访问权限，不能作废该待补合同暂付款"
            );
          }
          if (
            current.paidAmountCents !== 0n ||
            current.convertedAmountCents !== 0n ||
            current.refundedAmountCents !== 0n ||
            current.expenseConvertedAmountCents !== 0n
          ) {
            throw new ConflictException("该待补合同暂付款已发生实际付款或核销，不能直接作废");
          }
          if (typeof tx.temporaryContractAdvanceExecution?.count === "function") {
            const executionCount = await tx.temporaryContractAdvanceExecution.count({
              where: { temporaryAdvanceId: current.id }
            });
            if (executionCount > 0) {
              throw new ConflictException("该待补合同暂付款已存在实际付款记录，不能直接作废");
            }
          }
          if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
            throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
          }
          const rawConfirmationPassword = input.confirmationPassword;
          if (!rawConfirmationPassword?.trim()) {
            throw new BadRequestException(
              "作废已审批待实付的急付单必须输入本人当前登录密码二次确认"
            );
          }
          if (!this.auth) {
            throw new BadRequestException("密码确认服务暂不可用");
          }
          if (verifyPasswordInTx) {
            await verifyPasswordInTx(tx);
          } else {
            await this.auth.confirmPassword(actorUserId, rawConfirmationPassword, tx);
          }
          const updated = await tx.temporaryContractAdvance.update({
            where: { id: current.id },
            data: { status: "abandoned" }
          });
          await this.audit.record(tx, {
            actorUserId,
            action: "temporary_contract_advance.void_approved",
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: current.id,
            metadata: {
              code: current.code,
              fromStatus: current.status,
              approvedAmountCents: moneyCentsToApi(
                current.approvedAmountCents ?? current.requestedAmountCents
              ),
              reason,
              actorRoles,
              actedAsApplicant: isApplicant
            }
          });
          return {
            result: { id: updated.id, code: updated.code, status: updated.status },
            voidedApproved: true
          };
        }
        if (current.status !== "draft" && current.status !== "returned_for_revision") {
          throw new ConflictException("只有草稿、退回待修订或已批准未实付状态的单据可以放弃或作废");
        }
        await this.assertProjectActive(
          tx,
          current.projectId,
          "所属项目已停用，不能作废或放弃待补合同暂付款"
        );
        if (current.applicantUserId !== actorUserId) {
          throw new ForbiddenException("只有原经办申请人可以放弃该申请");
        }
        await this.assertApplicantProjectVisible(
          tx,
          actorUserId,
          current.projectId,
          "您已不再具备该项目访问权限，不能放弃该待补合同暂付款"
        );
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        const updated = await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: { status: "abandoned" }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.abandon",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: { code: current.code, reason }
        });
        return {
          result: { id: updated.id, code: updated.code, status: updated.status },
          voidedApproved: false
        };
      },
      { label: "temporary_contract_advance.abandon" }
    );
    if (voidedApproved) {
      await this.approvalForms?.tryRefreshLatestForBusiness(
        TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
        id,
        actorUserId,
        "temporary_contract_advance.void_approved"
      );
    }
    return result;
  }

  async withdrawApproval(
    id: string,
    actorUserId: string,
    expectedApprovalInstanceId?: string,
    reason?: string
  ) {
    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (current.status !== "approval_pending") {
          throw new ConflictException("当前单据不在特批审批中，无法撤回");
        }
        if (current.applicantUserId !== actorUserId) {
          throw new ForbiddenException("只有原经办申请人可以撤回审批");
        }
        const approval = await tx.approvalInstance.findFirst({
          where: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: current.id,
            status: "in_progress"
          },
          orderBy: [{ createdAt: "desc" }]
        });
        if (!approval) {
          throw new ConflictException("未找到进行中的审批轮次，请刷新后重试");
        }
        if (expectedApprovalInstanceId && approval.id !== expectedApprovalInstanceId) {
          throw new ConflictException("审批轮次已变化，请刷新后重试");
        }
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approval);

        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: { status: "withdrawn" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            actorUserId,
            approvedRoleKey: "applicant",
            representedUserId: actorUserId,
            action: "withdraw",
            comment: reason?.trim() || "申请人主动撤回待补合同暂付款特批",
            metadata: { nodeIndex: approval.currentNodeIndex }
          }
        });
        const updated = await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: { status: "draft", approvedAmountCents: null }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.withdraw",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: { code: current.code, approvalInstanceId: approval.id }
        });
        return { id: updated.id, code: updated.code, status: updated.status };
      },
      { label: "temporary_contract_advance.withdraw_approval" }
    );
  }

  async reviewApproval(
    id: string,
    actorUserId: string,
    input: ReviewTemporaryContractAdvanceApprovalDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据版本");
    const expectedApprovalUpdatedAt = parseExpectedDate(
      input.expectedApprovalUpdatedAt,
      "审批版本"
    );
    const comment = input.comment?.trim() || null;
    if (
      (input.decision === "reject" ||
        input.decision === "return_to_applicant" ||
        input.decision === "return_to_previous" ||
        input.decision === "reject_previous") &&
      !comment
    ) {
      throw new BadRequestException("退回或驳回必须填写审批意见");
    }

    let shouldCheckSelfReviewPassword = true;
    const hasPreCheckAdvance =
      typeof (this.prisma as unknown as { temporaryContractAdvance?: { findUnique?: unknown } })?.temporaryContractAdvance?.findUnique === "function" &&
      typeof (this.prisma as unknown as { approvalInstance?: { findUnique?: unknown } })?.approvalInstance?.findUnique === "function";
    if (hasPreCheckAdvance) {
      const current = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
      if (!current) throw new NotFoundException("未找到对应的待补合同暂付款单据");
      if (current.status !== "approval_pending") {
        throw new ConflictException("当前单据不在特批审批中，请刷新后重试");
      }
      if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ConflictException("待补合同暂付款版本已变化，请刷新后重试");
      }
      const approval = await this.prisma.approvalInstance.findUnique({
        where: { id: input.expectedApprovalInstanceId }
      });
      if (
        !approval ||
        approval.businessType !== TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE ||
        approval.businessId !== current.id ||
        approval.status !== "in_progress" ||
        approval.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
      ) {
        throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
      }
      const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
        this.prisma,
        actorUserId,
        current.projectId
      );
      const actorRoles = resolveEffectiveRoleKeys(
        actorScopes.globalRoleKeys,
        actorScopes.projectRoleKeys
      );
      const { identity } = resolveTargetApprovalDuty({
        approval,
        expectedNodeIndex: input.expectedNodeIndex,
        actorUserId,
        actorRoles,
        actorScopes,
        forbiddenMessage: "当前账号无权审批此节点",
        missingNodeMessage: "审批节点配置异常，请联系管理员"
      });
      shouldCheckSelfReviewPassword =
        actorUserId === approval.applicantUserId || identity.representedUserId === approval.applicantUserId;
    }

    const verifySelfReviewPasswordInTx =
      shouldCheckSelfReviewPassword &&
      this.auth &&
      typeof input.confirmationPassword === "string" &&
      input.confirmationPassword.length > 0
        ? await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            input.confirmationPassword,
            { passTxToLegacyMock: true }
          )
        : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (current.status !== "approval_pending") {
          throw new ConflictException("当前单据不在特批审批中，请刷新后重试");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款版本已变化，请刷新后重试");
        }

        const [approval] = await tx.$queryRaw<
          Array<{
            id: string;
            status: string;
            currentNodeIndex: number;
            frozenNodes: Prisma.JsonValue;
            applicantUserId: string;
            updatedAt: Date;
          }>
        >(Prisma.sql`
          SELECT "id", "status", "currentNodeIndex", "frozenNodes", "applicantUserId", "updatedAt"
          FROM "ApprovalInstance"
          WHERE "id" = ${input.expectedApprovalInstanceId}
            AND "businessType" = ${TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE}
            AND "businessId" = ${current.id}
          FOR UPDATE
        `);
        if (
          !approval ||
          approval.status !== "in_progress" ||
          approval.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
        ) {
          throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
        }

        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        const { isParallel, nodes, targetNodeIndex, targetNode, identity } =
          resolveTargetApprovalDuty({
            approval,
            expectedNodeIndex: input.expectedNodeIndex,
            actorUserId,
            actorRoles,
            actorScopes,
            forbiddenMessage: "当前账号无权审批此节点",
            missingNodeMessage: "审批节点配置异常，请联系管理员"
          });

        const selfReview = await confirmApprovalSelfReview({
          applicantUserId: approval.applicantUserId,
          actorUserId,
          actorRoleKeys: actorRoles,
          approvedRoleKey: identity.approvedRoleKey,
          representedUserId: identity.representedUserId,
          viaAssignment: identity.viaAssignment,
          selfReviewReason: input.selfReviewReason,
          confirmationPassword: input.confirmationPassword,
          confirmPassword: this.auth
            ? (pwd) =>
                verifySelfReviewPasswordInTx && pwd === input.confirmationPassword
                  ? verifySelfReviewPasswordInTx(tx)
                  : this.auth!.confirmPassword(actorUserId, pwd, tx)
            : undefined
        });

        const signature =
          input.decision === "approve"
            ? await snapshotApprovalSignature(tx, actorUserId, { required: true })
            : null;

        const isLastSerialNode = !isParallel && targetNodeIndex + 1 >= nodes.length;
        const canAdjustApprovedAmount = isParallel
          ? isExecutiveTemporaryAdvanceNode(targetNode)
          : isLastSerialNode;

        if (input.decision !== "approve" && input.approvedAmountCents !== undefined) {
          throw new BadRequestException("退回或驳回时不能修改批准金额");
        }

        const isReturnToPrevious =
          input.decision === "return_to_previous" || input.decision === "reject_previous";
        if (isReturnToPrevious) {
          if (isParallel) {
            throw new BadRequestException("并联审批只能退回原申请人修改");
          }
          if (targetNodeIndex === 0) {
            throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
        }

        const updatedNodes = nodes.map((itemNode, idx) => {
          if (isReturnToPrevious) {
            return idx === targetNodeIndex - 1 || idx === targetNodeIndex
              ? { ...itemNode, approvedRoleKeys: [] }
              : itemNode;
          }
          if (input.decision !== "approve" || idx !== targetNodeIndex) return itemNode;
          const existingApproved = Array.isArray(itemNode.approvedRoleKeys)
            ? itemNode.approvedRoleKeys.filter((r): r is string => typeof r === "string")
            : [];
          return {
            ...itemNode,
            approvedRoleKeys: [...new Set([...existingApproved, identity.approvedRoleKey])]
          };
        });

        let nextStatus: TemporaryContractAdvanceStatus = "approval_pending";
        let nextApprovalStatus = "in_progress";
        let nextNodeIndex = approval.currentNodeIndex;
        let approvedAmountCents: bigint | null = current.approvedAmountCents;
        let shouldPersistApprovedAmount = false;
        let clearApprovedAmount = false;
        let isRoundComplete = false;

        if (isReturnToPrevious) {
          nextStatus = "approval_pending";
          nextApprovalStatus = "in_progress";
          nextNodeIndex = targetNodeIndex - 1;
        } else if (input.decision === "approve") {
          if (input.approvedAmountCents !== undefined) {
            if (!canAdjustApprovedAmount) {
              throw new BadRequestException(
                isParallel
                  ? "只有董事长/总经理审批岗位可以调整批准金额"
                  : "只有最终审批节点可以调整批准金额"
              );
            }
            const approved = parsePositiveCents(input.approvedAmountCents, "批准金额");
            if (approved > current.requestedAmountCents) {
              throw new BadRequestException("批准金额不能高于申请金额");
            }
            approvedAmountCents = approved;
            shouldPersistApprovedAmount = true;
          }

          if (isParallel) {
            const remaining = activeApprovalNodeIndexes(updatedNodes, 0);
            if (remaining.length === 0) {
              isRoundComplete = true;
              approvedAmountCents = approvedAmountCents ?? current.requestedAmountCents;
              shouldPersistApprovedAmount = true;
              nextStatus = "approved_pending_payment";
              nextApprovalStatus = "approved";
              nextNodeIndex = updatedNodes.length;
            } else {
              nextStatus = "approval_pending";
              nextApprovalStatus = "in_progress";
              nextNodeIndex = remaining[0];
            }
          } else if (isLastSerialNode) {
            isRoundComplete = true;
            approvedAmountCents = approvedAmountCents ?? current.requestedAmountCents;
            shouldPersistApprovedAmount = true;
            nextStatus = "approved_pending_payment";
            nextApprovalStatus = "approved";
            nextNodeIndex = nodes.length;
          } else {
            nextNodeIndex = approval.currentNodeIndex + 1;
          }
        } else if (input.decision === "return_to_applicant") {
          nextStatus = "returned_for_revision";
          nextApprovalStatus = "returned";
          nextNodeIndex = targetNodeIndex;
          approvedAmountCents = null;
          clearApprovedAmount = true;
        } else {
          nextStatus = "rejected";
          nextApprovalStatus = "rejected";
          nextNodeIndex = targetNodeIndex;
          approvedAmountCents = null;
          clearApprovedAmount = true;
        }

        const actionName = isReturnToPrevious ? "return_to_previous" : input.decision;
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            actorUserId,
            approvedRoleKey: identity.approvedRoleKey,
            representedUserId: identity.representedUserId,
            action: actionName,
            comment,
            signatureFileIdSnapshot: signature?.fileId ?? null,
            signatureSha256Snapshot: signature?.sha256 ?? null,
            signatureVersionIdSnapshot: signature?.versionId ?? null,
            metadata: {
              nodeIndex: targetNodeIndex,
              ...(isReturnToPrevious ? { returnToNodeIndex: nextNodeIndex } : {}),
              ...(signature?.actorName ? { approverName: signature.actorName } : {}),
              ...selfReview.metadata,
              ...(approvedAmountCents !== null &&
              input.decision === "approve" &&
              (canAdjustApprovedAmount || isRoundComplete)
                ? { approvedAmountCents: moneyCentsToApi(approvedAmountCents) }
                : {})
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

        const updated = await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            status: nextStatus,
            ...(clearApprovedAmount
              ? { approvedAmountCents: null }
              : shouldPersistApprovedAmount && approvedAmountCents !== null
                ? { approvedAmountCents }
                : {})
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: `temporary_contract_advance.approval.${input.decision}`,
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            approvalInstanceId: approval.id,
            nodeIndex: targetNodeIndex,
            roleKey: identity.approvedRoleKey,
            nextStatus,
            ...(approvedAmountCents !== null
              ? { approvedAmountCents: moneyCentsToApi(approvedAmountCents) }
              : {})
          }
        });

        let noticeQueued = false;
        if (this.notifications) {
          if (nextApprovalStatus === "in_progress") {
            noticeQueued = await this.notifications.queueDuty(tx, {
              roundId: approval.id,
              actorUserId
            });
          } else if (nextApprovalStatus === "rejected" || nextApprovalStatus === "returned") {
            noticeQueued = await this.notifications.queueRejection(tx, {
              roundId: approval.id,
              actorUserId
            });
          }
        }

        return {
          result: {
            id: updated.id,
            code: updated.code,
            status: updated.status,
            approvedAmountCents:
              updated.approvedAmountCents !== null
                ? moneyCentsToApi(updated.approvedAmountCents)
                : null
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.review_approval" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  async recordExecution(
    id: string,
    actorUserId: string,
    input: RecordTemporaryContractAdvanceExecutionDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据版本");
    const amountCents = parsePositiveCents(input.amountCents, "实付金额");
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
    let paidAt: Date;
    try {
      paidAt = requiredPastChinaDate(input.paidAt, "实付日期");
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "实际付款日期格式不正确"
      );
    }

    const requestedScopeKey = input.scopeKey?.trim() || "";
    if (
      requestedScopeKey &&
      requestedScopeKey !== "public_cash" &&
      !requestedScopeKey.startsWith("company:")
    ) {
      throw new BadRequestException("实际付款资金账户格式不正确，请选择公司账户或公共现金");
    }
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() ?? "";
    if (
      voidRemainingAfterPayment &&
      (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)
    ) {
      throw new BadRequestException("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
    }

    const hasPreCheckExecution =
      typeof (this.prisma as unknown as { temporaryContractAdvanceExecution?: { findUnique?: unknown } })?.temporaryContractAdvanceExecution?.findUnique === "function" &&
      typeof (this.prisma as unknown as { temporaryContractAdvance?: { findUnique?: unknown } })?.temporaryContractAdvance?.findUnique === "function";
    if (hasPreCheckExecution) {
      const existing = await this.prisma.temporaryContractAdvanceExecution.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.temporaryAdvanceId !== id || existing.amountCents !== amountCents) {
          throw new ConflictException("实付登记幂等键已用于其他请求");
        }
        await this.assertSameExecutionVoidRemainingReplay(
          this.prisma as unknown as Prisma.TransactionClient,
          id,
          existing.id,
          { voidRemainingAfterPayment, voidRemainingReason }
        );
        return {
          id: existing.id,
          temporaryAdvanceId: existing.temporaryAdvanceId,
          amountCents: moneyCentsToApi(existing.amountCents),
          paidAt: chinaDateOnly(existing.paidAt),
          idempotent: true
        };
      }
      const current = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
      if (!current) throw new NotFoundException("未找到对应的待补合同暂付款单据");
      await this.assertProjectActive(
        this.prisma,
        current.projectId,
        "所属项目已停用，不能登记待补合同暂付款实付"
      );
      const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
        this.prisma,
        actorUserId,
        current.projectId
      );
      const actorRoles = resolveEffectiveRoleKeys(
        actorScopes.globalRoleKeys,
        actorScopes.projectRoleKeys
      );
      const preCheckScopeKey = requestedScopeKey || `company:${current.payerCompanyEntityId}`;
      const preCheckAccountKind: "company" | "public_cash" =
        preCheckScopeKey === "public_cash" ? "public_cash" : "company";
      let preCheckAuthorityAccountId = current.payerCompanyEntityId;
      if (preCheckAccountKind === "public_cash") {
        const fundAccountClient = (this.prisma as unknown as {
          registeredFundAccount?: {
            findUnique?: PrismaService["registeredFundAccount"]["findUnique"];
          };
        }).registeredFundAccount;
        const publicCashAccount =
          typeof fundAccountClient?.findUnique === "function"
            ? await fundAccountClient.findUnique({ where: { scopeKey: "public_cash" } })
            : null;
        if (!publicCashAccount) {
          throw new ConflictException("公共现金账户尚未核对登记余额，不能用于待补合同暂付款实付");
        }
        preCheckAuthorityAccountId = publicCashAccount.id;
      }
      await assertPaymentExecutionAuthority(
        this.prisma as unknown as Prisma.TransactionClient,
        {
          actorUserId,
          accountKind: preCheckAccountKind,
          accountId: preCheckAuthorityAccountId,
          directorProxyReason: input.directorProxyReason,
          globalRoles: actorScopes.globalRoleKeys,
          effectiveRoles: actorRoles
        }
      );
      if (voidRemainingAfterPayment) {
        await assertVoidRemainingAuthority(
          this.prisma as unknown as Prisma.TransactionClient,
          {
            actorUserId,
            channel: "company",
            globalRoles: actorScopes.globalRoleKeys,
            projectRoles: actorScopes.projectRoleKeys
          }
        );
      }
      if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
      }
      if (current.status !== "approved_pending_payment" && current.status !== "partially_paid") {
        throw new ConflictException("只有已批准待实付或部分实付状态的单据可以登记实付");
      }
      const approvedCents = current.approvedAmountCents ?? current.requestedAmountCents;
      const preVoidedCents = current.voidedRemainingAmountCents ?? 0n;
      const remainingPayableCents = approvedCents - preVoidedCents - current.paidAmountCents;
      if (amountCents > remainingPayableCents) {
        throw new BadRequestException(
          `实付金额超过剩余可付额度，当前最多可实付 ${formatYuanFromCents(remainingPayableCents)} 元`
        );
      }
      if (voidRemainingAfterPayment && amountCents === remainingPayableCents) {
        throw new BadRequestException("本次实付已全额结清，无剩余未付金额可作废");
      }
    }

    const verifyPasswordInTx =
      this.auth && typeof input.confirmationPassword === "string"
        ? await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            input.confirmationPassword,
            { passTxToLegacyMock: true }
          )
        : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.temporaryContractAdvanceExecution.findUnique({
          where: { idempotencyKey }
        });
        if (existing) {
          if (existing.temporaryAdvanceId !== id || existing.amountCents !== amountCents) {
            throw new ConflictException("实付登记幂等键已用于其他请求");
          }
          await this.assertSameExecutionVoidRemainingReplay(
            tx,
            id,
            existing.id,
            { voidRemainingAfterPayment, voidRemainingReason }
          );
          return {
            id: existing.id,
            temporaryAdvanceId: existing.temporaryAdvanceId,
            amountCents: moneyCentsToApi(existing.amountCents),
            paidAt: chinaDateOnly(existing.paidAt),
            idempotent: true
          };
        }

        const current = await this.lockAdvanceForUpdate(tx, id);
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        const effectiveScopeKey = requestedScopeKey || `company:${current.payerCompanyEntityId}`;
        const accountKind: "company" | "public_cash" =
          effectiveScopeKey === "public_cash" ? "public_cash" : "company";
        const fundAccountClient = (tx as unknown as {
          registeredFundAccount?: {
            findUnique?: Prisma.TransactionClient["registeredFundAccount"]["findUnique"];
            updateMany?: Prisma.TransactionClient["registeredFundAccount"]["updateMany"];
          };
        }).registeredFundAccount;
        const fundAccount =
          typeof fundAccountClient?.findUnique === "function"
            ? await fundAccountClient.findUnique({
                where: { scopeKey: effectiveScopeKey },
                include: { company: true }
              })
            : null;
        if (accountKind === "public_cash" && !fundAccount) {
          throw new ConflictException("公共现金账户尚未核对登记余额，不能用于待补合同暂付款实付");
        }
        if (requestedScopeKey && !fundAccount) {
          throw new ConflictException("所选资金账户尚未核对登记余额，请先完成资金账户期初登记");
        }

        const authority = await assertPaymentExecutionAuthority(tx, {
          actorUserId,
          accountKind,
          accountId: accountKind === "public_cash" ? fundAccount!.id : current.payerCompanyEntityId,
          directorProxyReason: input.directorProxyReason,
          globalRoles: actorScopes.globalRoleKeys,
          effectiveRoles: actorRoles
        });
        if (voidRemainingAfterPayment) {
          await assertVoidRemainingAuthority(tx, {
            actorUserId,
            channel: "company",
            globalRoles: actorScopes.globalRoleKeys,
            projectRoles: actorScopes.projectRoleKeys
          });
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        if (current.status !== "approved_pending_payment" && current.status !== "partially_paid") {
          throw new ConflictException("只有已批准待实付或部分实付状态的单据可以登记实付");
        }
        const approvedCents = current.approvedAmountCents ?? current.requestedAmountCents;
        const currentVoidedCents = current.voidedRemainingAmountCents ?? 0n;
        const remainingPayableCents = approvedCents - currentVoidedCents - current.paidAmountCents;
        if (amountCents > remainingPayableCents) {
          throw new BadRequestException(
            `实付金额超过剩余可付额度，当前最多可实付 ${formatYuanFromCents(remainingPayableCents)} 元`
          );
        }
        if (voidRemainingAfterPayment && amountCents === remainingPayableCents) {
          throw new BadRequestException("本次实付已全额结清，无剩余未付金额可作废");
        }

        if (!this.auth) {
          throw new BadRequestException("密码确认服务暂不可用");
        }
        if (verifyPasswordInTx) {
          await verifyPasswordInTx(tx);
        } else {
          await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
        }

        if (!fundAccount) {
          await this.projectFunding.lockFundingContext(tx, current.projectId);
        } else {
          await this.assertProjectActive(
            tx,
            current.projectId,
            "所属项目已停用，不能登记待补合同暂付款实付"
          );
        }
        await this.assertVoucherOwnedAndAvailable(tx, input.voucherFileId.trim(), actorUserId);

        const executionId = randomUUID();
        let linkedAccountId: string | null = null;
        let linkedFundRegistrationId: string | null = null;
        let resolvedOpeningTreatment: "not_included" | "included_in_opening" | null = null;

        if (fundAccount) {
          if (fundAccount.kind === "company" && (!fundAccount.company || !fundAccount.company.isActive)) {
            throw new ConflictException("所选公司资金账户已停用，不能用于待补合同暂付款实付");
          }
          await tx.$queryRaw(
            Prisma.sql`SELECT "id" FROM "RegisteredFundAccount" WHERE "id" = ${fundAccount.id} FOR UPDATE`
          );
          await assertNoBlockingFundAccountCorrection(tx, {
            accountId: fundAccount.id,
            actionLabel: "待补合同暂付款实付"
          });
          const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: fundAccount.id, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: true }
          });
          if (!currentReg) {
            throw new ConflictException("所选资金账户尚未核对登记余额，不能办理待补合同暂付款实付");
          }

          const paidDay = chinaDateOnly(paidAt);
          if (currentReg.asOfDate && /^\d{4}-\d{2}-\d{2}$/u.test(currentReg.asOfDate)) {
            if (paidDay > currentReg.asOfDate) {
              if (input.openingTreatment === "included_in_opening") {
                throw new BadRequestException(
                  `实际付款日期（${paidDay}）晚于该资金账户最近核对日期（${currentReg.asOfDate}），不能选择已含期初，必须扣减当前登记资金余额`
                );
              }
              resolvedOpeningTreatment = "not_included";
            } else if (paidDay < currentReg.asOfDate) {
              if (input.openingTreatment === "not_included") {
                throw new BadRequestException(
                  `实际付款日期（${paidDay}）早于该资金账户最近核对日期（${currentReg.asOfDate}），该笔支出应已含在当前核对余额内，不能重复扣减实时余额`
                );
              }
              resolvedOpeningTreatment = "included_in_opening";
            } else {
              resolvedOpeningTreatment = input.openingTreatment ?? "not_included";
            }
          } else {
            resolvedOpeningTreatment = input.openingTreatment ?? "not_included";
          }

          linkedAccountId = fundAccount.id;

          if (resolvedOpeningTreatment === "not_included") {
            if (currentReg.balanceYuan === null) {
              throw new ConflictException("资金账户余额未知（待核对），不能扣减当前余额");
            }
            const amountYuan = new RegisteredBalanceDecimal(amountCents.toString()).div(100);
            const available = await availableRegisteredBalance(tx, currentReg);
            if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
              throw new ConflictException("资金账户可用余额不足，请先核对实际资金");
            }
            const planned = planAccountSourceAllocations({
              available,
              amountCents,
              context: {
                accountKind: fundAccount.kind === "public_cash" ? "public_cash" : "company",
                payerCompanyId: fundAccount.kind === "company" ? fundAccount.companyEntityId : null,
                originalDebtorCompanyId: current.payerCompanyEntityId,
                projectId: current.projectId,
                crossCompanyPolicy: "contract"
              }
            });
            const debitBySourceId = new Map(
              planned.allocations.map((line) => [
                line.sourceBatchId,
                new RegisteredBalanceDecimal(line.amountYuan)
              ])
            );
            const nextBalanceYuan = new RegisteredBalanceDecimal(currentReg.balanceYuan.toFixed(4)).minus(amountYuan);
            if (nextBalanceYuan.lt(0)) {
              throw new ConflictException("付款后资金账户余额不能为负数");
            }
            const touched = await tx.registeredFundAccount.updateMany({
              where: { id: fundAccount.id, writeRevision: fundAccount.writeRevision },
              data: { writeRevision: fundAccount.writeRevision + 1 }
            });
            if (touched.count !== 1) {
              throw new ConflictException("资金账户登记版本已变化，请刷新后重试");
            }
            const latestReg = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
              where: { accountId: fundAccount.id },
              orderBy: { version: "desc" }
            });
            const regId = randomUUID();
            const regFingerprint = createHash("sha256")
              .update(
                JSON.stringify({
                  kind: "temporary_contract_advance_payment",
                  accountId: fundAccount.id,
                  temporaryAdvanceId: current.id,
                  executionId,
                  amountCents: amountCents.toString(),
                  paidAt: paidDay,
                  actorUserId
                }),
                "utf8"
              )
              .digest("hex");
            await tx.fundAccountBalanceRegistration.create({
              data: {
                id: regId,
                kind: "temporary_contract_advance_payment",
                status: "confirmed",
                accountId: fundAccount.id,
                previousRegistrationId: currentReg.id,
                version: latestReg.version + 1,
                balanceYuan: nextBalanceYuan,
                coveredExecutionIds: currentReg.coveredExecutionIds,
                asOfDate: currentReg.asOfDate,
                evidenceReference: `temporary_contract_advance_execution:${executionId}`,
                reconciliationNote: `待补合同暂付款 ${current.code} 实付扣减资金余额`,
                reason: input.note?.trim() || `待补合同暂付款 ${current.code} 实付（收款方：${current.payeeNameSnapshot}）`,
                idempotencyKey: `temporary_contract_advance_execution:${executionId}`,
                payloadFingerprint: regFingerprint,
                createdByUserId: actorUserId,
                confirmedByUserId: actorUserId,
                confirmedAt: new Date()
              }
            });
            const lines = currentReg.sources.map((source) => {
              const debit = debitBySourceId.get(source.id);
              return {
                registrationId: regId,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId,
                amountYuan: debit
                  ? new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debit)
                  : source.amountYuan
              };
            });
            await tx.fundAccountSourceBatch.createMany({ data: lines });
            linkedFundRegistrationId = regId;
          }
        }

        const actualPayerCompany =
          fundAccount && fundAccount.kind === "company" ? fundAccount.company : null;
        const executionCompanyIdSnapshot =
          actualPayerCompany?.id || current.payerCompanyEntityId;
        const executionCompanyNameSnapshot =
          actualPayerCompany?.name || current.payerCompanyNameSnapshot;
        const executionCompanyCreditCodeSnapshot =
          actualPayerCompany?.unifiedSocialCreditCode || current.payerCompanyCreditCodeSnapshot;

        const execution = await tx.temporaryContractAdvanceExecution.create({
          data: {
            id: executionId,
            temporaryAdvanceId: current.id,
            idempotencyKey,
            amountCents,
            paidAt,
            voucherFileId: input.voucherFileId.trim(),
            executedByUserId: actorUserId,
            companyEntityIdSnapshot: executionCompanyIdSnapshot,
            companyEntityNameSnapshot: executionCompanyNameSnapshot,
            companyEntityCreditCodeSnapshot: executionCompanyCreditCodeSnapshot,
            ...(linkedAccountId ? { accountId: linkedAccountId } : {}),
            ...(linkedFundRegistrationId ? { fundRegistrationId: linkedFundRegistrationId } : {}),
            ...(resolvedOpeningTreatment ? { openingTreatment: resolvedOpeningTreatment } : {}),
            note: input.note?.trim() || null
          }
        });

        if (!fundAccount) {
          await this.projectFunding.allocateExecution(tx, {
            projectId: current.projectId,
            executionType: "temporary_contract_advance_execution",
            executionId: execution.id,
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: current.id,
            amountCents,
            occurredAt: paidAt,
            actorUserId
          });
        }

        const nextPaidCents = current.paidAmountCents + amountCents;
        const remainingAfterThisCents = approvedCents - currentVoidedCents - nextPaidCents;
        const didVoidRemaining =
          voidRemainingAfterPayment &&
          remainingAfterThisCents > 0n &&
          currentVoidedCents === 0n;
        const nextVoidedCents = didVoidRemaining
          ? remainingAfterThisCents
          : currentVoidedCents;
        const nextStatus = deriveStatusAfterPaymentOrClosure({
          approvedAmountCents: current.approvedAmountCents,
          requestedAmountCents: current.requestedAmountCents,
          paidAmountCents: nextPaidCents,
          voidedRemainingAmountCents: nextVoidedCents,
          convertedAmountCents: current.convertedAmountCents,
          refundedAmountCents: current.refundedAmountCents,
          expenseConvertedAmountCents: current.expenseConvertedAmountCents
        });
        const voidedNow = didVoidRemaining ? new Date() : null;

        await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            paidAmountCents: nextPaidCents,
            status: nextStatus,
            ...(didVoidRemaining
              ? {
                  voidedRemainingAmountCents: nextVoidedCents,
                  closedShortAt: voidedNow,
                  closedShortByUserId: actorUserId,
                  closedShortReason: voidRemainingReason
                }
              : {}),
            ...(nextStatus === "closed" ? { closedAt: new Date() } : {})
          }
        });

        if (didVoidRemaining) {
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId,
            domainAction: "temporary_contract_advance.remaining_voided",
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: current.id,
            code: current.code,
            projectId: current.projectId,
            originalApprovedCents: approvedCents,
            paidCents: nextPaidCents,
            voidedRemainingCents: remainingAfterThisCents,
            reason: voidRemainingReason,
            applicantUserId: current.applicantUserId,
            extraMetadata: {
              triggeredByExecutionId: execution.id,
              mode: "short_close_on_payment"
            }
          });
        }

        await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
          tx,
          {
            projectId: current.projectId,
            sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
            sourceBusinessId: temporaryAdvanceExecutionSourceId(execution.id)
          },
          actorUserId
        );

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.execution.record",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            executionId: execution.id,
            amountCents: moneyCentsToApi(amountCents),
            paidAt: chinaDateOnly(paidAt),
            voucherFileId: execution.voucherFileId,
            paidAmountCents: moneyCentsToApi(nextPaidCents),
            nextStatus,
            ...paymentExecutionAuditMetadata(authority)
          }
        });

        return {
          id: execution.id,
          temporaryAdvanceId: current.id,
          amountCents: moneyCentsToApi(execution.amountCents),
          paidAt: chinaDateOnly(execution.paidAt),
          status: nextStatus,
          idempotent: false
        };
      },
      { label: "temporary_contract_advance.record_execution" }
    ).then((res) => {
      if (voidRemainingAfterPayment) afterVoidRemainingCommitted();
      return res;
    });
  }

  async voidRemaining(
    id: string,
    actorUserId: string,
    input: VoidRemainingPaymentDto
  ) {
    const { reason, confirmationPassword } = validateVoidRemainingInputs(input);

    const preRow = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
    if (!preRow) {
      throw new NotFoundException("未找到对应的待补合同暂付款单据");
    }
    if (!["approved_pending_payment", "partially_paid"].includes(preRow.status)) {
      throw new ConflictException("仅已审批待付或部分实付中的待补合同暂付款支持作废未付金额");
    }
    await this.assertProjectActive(
      this.prisma,
      preRow.projectId,
      "所属项目已停用，不能作废待补合同暂付款未付余额"
    );
    const preScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
      this.prisma as unknown as Prisma.TransactionClient,
      actorUserId,
      preRow.projectId
    );
    await assertVoidRemainingAuthority(this.prisma as unknown as Prisma.TransactionClient, {
      actorUserId,
      channel: "company",
      globalRoles: preScopes.globalRoleKeys,
      projectRoles: preScopes.projectRoleKeys
    });
    if (!this.auth) {
      throw new BadRequestException("密码确认服务暂不可用");
    }
    const verifyPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
      this.auth,
      actorUserId,
      confirmationPassword,
      { passTxToLegacyMock: true }
    );

    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        await verifyPasswordInTx(tx);
        const current = await this.lockAdvanceForUpdate(tx, id);
        if (!["approved_pending_payment", "partially_paid"].includes(current.status)) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        await this.assertProjectActive(
          tx,
          current.projectId,
          "所属项目已停用，不能作废待补合同暂付款未付余额"
        );
        const scopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        await assertVoidRemainingAuthority(tx, {
          actorUserId,
          channel: "company",
          globalRoles: scopes.globalRoleKeys,
          projectRoles: scopes.projectRoleKeys
        });

        const approvedCents = current.approvedAmountCents ?? current.requestedAmountCents;
        const alreadyVoided = current.voidedRemainingAmountCents ?? 0n;
        if (alreadyVoided > 0n || current.closedShortAt != null) {
          throw new ConflictException("该待补合同暂付款已作废过剩余未付金额，无需重复操作");
        }
        const remainingCents = approvedCents - current.paidAmountCents;
        if (remainingCents <= 0n) {
          throw new ConflictException("该待补合同暂付款已全额实付，无剩余额度可作废");
        }

        const now = new Date();
        const isZeroPaid = current.paidAmountCents === 0n;
        let nextStatus: TemporaryContractAdvanceStatus;
        if (isZeroPaid) {
          const execCount = await tx.temporaryContractAdvanceExecution.count({
            where: { temporaryAdvanceId: current.id }
          });
          if (execCount > 0) {
            throw new ConflictException("该待补合同暂付款已存在实际付款记录，请刷新后重试");
          }
          if (current.approvedAmountCents === null) {
            throw new ConflictException("待补合同暂付款缺少批准金额，不能整单作废");
          }
          nextStatus = "abandoned";
          await tx.temporaryContractAdvance.update({
            where: { id: current.id },
            data: {
              status: "abandoned",
              voidedRemainingAmountCents: remainingCents,
              closedShortAt: now,
              closedShortByUserId: actorUserId,
              closedShortReason: reason
            }
          });
        } else {
          nextStatus = deriveStatusAfterPaymentOrClosure({
            approvedAmountCents: current.approvedAmountCents,
            requestedAmountCents: current.requestedAmountCents,
            paidAmountCents: current.paidAmountCents,
            voidedRemainingAmountCents: remainingCents,
            convertedAmountCents: current.convertedAmountCents,
            refundedAmountCents: current.refundedAmountCents,
            expenseConvertedAmountCents: current.expenseConvertedAmountCents
          });
          await tx.temporaryContractAdvance.update({
            where: { id: current.id },
            data: {
              status: nextStatus,
              voidedRemainingAmountCents: remainingCents,
              closedShortAt: now,
              closedShortByUserId: actorUserId,
              closedShortReason: reason,
              ...(nextStatus === "closed" ? { closedAt: now } : {})
            }
          });
        }

        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId,
          domainAction: "temporary_contract_advance.remaining_voided",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          code: current.code,
          projectId: current.projectId,
          originalApprovedCents: approvedCents,
          paidCents: current.paidAmountCents,
          voidedRemainingCents: remainingCents,
          reason,
          applicantUserId: current.applicantUserId,
          extraMetadata: {
            mode: isZeroPaid ? "full_unpaid_void" : "short_close_standalone"
          }
        });

        return {
          id: current.id,
          code: current.code,
          status: nextStatus,
          paidAmountCents: moneyCentsToApi(current.paidAmountCents),
          voidedRemainingAmountCents: moneyCentsToApi(remainingCents),
          closedShortAt: now.toISOString(),
          closedShortReason: reason
        };
      },
      { label: "temporary_contract_advance.void_remaining" }
    );

    await this.approvalForms?.tryRefreshLatestForBusiness(
      TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
      id,
      actorUserId,
      "temporary_contract_advance.remaining_voided"
    );
    afterVoidRemainingCommitted();
    return result;
  }

  private async assertSameExecutionVoidRemainingReplay(
    tx: Prisma.TransactionClient,
    advanceId: string,
    executionId: string,
    requested: { voidRemainingAfterPayment: boolean; voidRemainingReason: string }
  ): Promise<void> {
    const advance =
      typeof tx.temporaryContractAdvance?.findUnique === "function"
        ? await tx.temporaryContractAdvance.findUnique({
            where: { id: advanceId },
            select: {
              voidedRemainingAmountCents: true,
              closedShortAt: true,
              closedShortReason: true
            }
          })
        : null;
    const advanceWasShortClosed = Boolean(
      advance &&
        (advance.closedShortAt != null || (advance.voidedRemainingAmountCents ?? 0n) > 0n)
    );
    let didVoidOnThisExecution = false;
    if (advanceWasShortClosed) {
      const auditClient = (tx as unknown as {
        auditLog?: {
          findFirst?: (args: Record<string, unknown>) => Promise<{ metadata?: unknown } | null>;
        };
      }).auditLog;
      if (typeof auditClient?.findFirst === "function") {
        const voidAudit = await auditClient.findFirst({
          where: {
            action: "temporary_contract_advance.remaining_voided",
            businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
            businessId: advanceId
          },
          orderBy: { createdAt: "desc" },
          select: { metadata: true }
        });
        if (voidAudit) {
          const meta =
            voidAudit.metadata && typeof voidAudit.metadata === "object" && !Array.isArray(voidAudit.metadata)
              ? (voidAudit.metadata as Record<string, unknown>)
              : null;
          if (meta && typeof meta.triggeredByExecutionId === "string") {
            didVoidOnThisExecution = meta.triggeredByExecutionId === executionId;
          } else {
            didVoidOnThisExecution = false;
          }
        } else {
          didVoidOnThisExecution = true;
        }
      } else {
        didVoidOnThisExecution = true;
      }
    }
    if (requested.voidRemainingAfterPayment !== didVoidOnThisExecution) {
      throw new ConflictException("实付登记幂等键已用于其他请求");
    }
    if (
      requested.voidRemainingAfterPayment &&
      (advance?.closedShortReason ?? "").trim() !== requested.voidRemainingReason
    ) {
      throw new ConflictException("实付登记幂等键已用于其他请求");
    }
  }

  /**
   * 出口 1（主出口）：补签合同生效后，一键转挂为该合同的「合同预付款」。
   * 不重复扣减项目资金，不提前确认项目成本；经营台账仅释放暂付往来应收。
   */
  async bindToContract(
    id: string,
    actorUserId: string,
    input: BindTemporaryContractAdvanceContractDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据版本");
    const amountCents = parsePositiveCents(input.amountCents, "转挂金额");
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.temporaryContractAdvanceContractConversion.findUnique({
          where: { idempotencyKey }
        });
        if (existing) {
          if (
            existing.temporaryAdvanceId !== id ||
            existing.contractId !== input.contractId ||
            existing.amountCents !== amountCents
          ) {
            throw new ConflictException("转挂合同幂等键已用于其他请求");
          }
          return {
            id: existing.id,
            temporaryAdvanceId: existing.temporaryAdvanceId,
            contractId: existing.contractId,
            amountCents: moneyCentsToApi(existing.amountCents),
            advanceWarningExceeded: existing.advanceWarningExceeded,
            advanceCumulativeRatioBps: existing.advanceCumulativeRatioBps,
            idempotent: true
          };
        }

        const current = await this.lockAdvanceForUpdate(tx, id);
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        if (!canPerform("temporary_contract_advance.bind_contract", actorRoles)) {
          throw new ForbiddenException("只有合同部主管、财务主管或综合部主管可以执行补签合同转挂");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        if (
          !ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
            current.status as TemporaryContractAdvanceStatus
          )
        ) {
          throw new ConflictException("只有已实付且未核销完的暂付款才能补签合同转挂");
        }

        const pendingExpenseCents = await this.sumPendingExpenseConversionCents(tx, current.id);
        const balances = computeTemporaryAdvanceBalances(current, pendingExpenseCents);
        if (amountCents > balances.availableForClosureCents) {
          throw new BadRequestException(
            `转挂金额超过当前可用未核销余额，最多可转挂 ${formatYuanFromCents(balances.availableForClosureCents)} 元`
          );
        }

        // 锁定目标合同与下游结算容量，串行防并发超合同总额
        await lockContractAdvancePaymentRows(tx, input.contractId);
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`signed-settlement:downstream:${input.contractId}`}, 0))`
        );

        const [contract, version] = await Promise.all([
          tx.contract.findUnique({ where: { id: input.contractId } }),
          tx.contractVersion.findUnique({ where: { id: input.contractVersionId } })
        ]);
        if (!contract || contract.voidedAt !== null) {
          throw new BadRequestException("目标正式合同不存在或已作废");
        }
        if (contract.projectId !== current.projectId) {
          throw new BadRequestException("补签合同必须属于同一个项目，不能跨项目转挂");
        }
        if (
          !version ||
          version.contractId !== contract.id ||
          version.status !== "effective"
        ) {
          throw new BadRequestException("目标合同版本尚未归档生效，须先完成签章归档后再转挂");
        }
        const takeoverRootDraftData = await loadTakeoverRootDraftDataForContract(tx, contract.id);
        assertContractNotUpward(version, takeoverRootDraftData);
        if (
          !isEffectiveInsideDownstreamContract({
            contract,
            version,
            takeoverRootDraftData
          })
        ) {
          throw new BadRequestException(
            "待补合同暂付款只能转挂到我方签约的有效下游主合同，不支持表外合同或已并入的变更补充协议载体"
          );
        }
        if (
          version.companyEntityIdSnapshot &&
          version.companyEntityIdSnapshot !== current.payerCompanyEntityId
        ) {
          throw new BadRequestException("目标合同的签约公司与原暂付款付款主体不一致，请核对后转挂");
        }

        const partyBSnapshot =
          typeof (tx as unknown as { contractPartySnapshot?: { findFirst?: unknown } })
            .contractPartySnapshot?.findFirst === "function"
            ? await tx.contractPartySnapshot.findFirst({
                where: { contractVersionId: version.id, roleKey: "party_b" },
                orderBy: [{ displayOrder: "asc" }],
                select: {
                  businessPartyVersionId: true,
                  snapshot: true
                }
              })
            : null;
        const partyBVersion =
          partyBSnapshot?.businessPartyVersionId &&
          typeof (tx as unknown as { businessPartyVersion?: { findUnique?: unknown } })
            .businessPartyVersion?.findUnique === "function"
            ? await tx.businessPartyVersion.findUnique({
                where: { id: partyBSnapshot.businessPartyVersionId },
                select: { businessPartyId: true }
              })
            : null;
        const partyBRecord =
          partyBSnapshot?.snapshot &&
          typeof partyBSnapshot.snapshot === "object" &&
          !Array.isArray(partyBSnapshot.snapshot)
            ? (partyBSnapshot.snapshot as Record<string, unknown>)
            : null;
        const contractPartyTarget = {
          payeeBusinessPartyId: partyBVersion?.businessPartyId ?? null,
          payeeCreditCodeSnapshot:
            (typeof partyBRecord?.unifiedSocialCreditCode === "string"
              ? partyBRecord.unifiedSocialCreditCode
              : typeof partyBRecord?.creditCode === "string"
                ? partyBRecord.creditCode
                : null),
          payeeNormalizedName: normalizeTemporaryAdvanceCounterpartyName(
            (typeof partyBRecord?.name === "string" && partyBRecord.name.trim()) ||
              contract.counterparty
          )
        };
        if (!matchesCounterpartyIdentity(contractPartyTarget, current)) {
          throw new BadRequestException(
            "目标正式合同的收款方（相对方）与原暂付款收款方不一致，禁止跨收款方转挂"
          );
        }

        // 复核有效合同总额上限并计算超 30% 预警（无缝沿用一期 #559 口径）
        const { warning } = await assertContractAdvanceTotalCapacity(tx, {
          contractId: contract.id,
          projectId: contract.projectId,
          contractVersion: version,
          proposedAmountCents: amountCents,
          errorPrefix: "转挂为合同预付款后超过有效合同总额",
          actionVerb: "转挂"
        });

        const conversion = await tx.temporaryContractAdvanceContractConversion.create({
          data: {
            temporaryAdvanceId: current.id,
            idempotencyKey,
            contractId: contract.id,
            contractVersionId: version.id,
            amountCents,
            note: input.note.trim(),
            advanceWarningExceeded: warning.exceedsThreshold,
            advanceCumulativeRatioBps: warning.cumulativeRatioBps,
            convertedByUserId: actorUserId
          }
        });

        const nextConvertedCents = current.convertedAmountCents + amountCents;
        const nextStatus = deriveStatusAfterPaymentOrClosure({
          approvedAmountCents: current.approvedAmountCents,
          requestedAmountCents: current.requestedAmountCents,
          paidAmountCents: current.paidAmountCents,
          voidedRemainingAmountCents: current.voidedRemainingAmountCents,
          convertedAmountCents: nextConvertedCents,
          refundedAmountCents: current.refundedAmountCents,
          expenseConvertedAmountCents: current.expenseConvertedAmountCents
        });

        await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            convertedAmountCents: nextConvertedCents,
            status: nextStatus,
            ...(nextStatus === "closed" ? { closedAt: new Date() } : {})
          }
        });

        await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
          tx,
          {
            projectId: current.projectId,
            sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
            sourceBusinessId: temporaryAdvanceContractBindSourceId(conversion.id)
          },
          actorUserId
        );

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.bind_contract",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            contractId: contract.id,
            contractCode: contract.code,
            contractVersionId: version.id,
            amountCents: moneyCentsToApi(amountCents),
            advanceWarningExceeded: warning.exceedsThreshold,
            advanceCumulativeRatioBps: warning.cumulativeRatioBps,
            nextStatus
          }
        });

        return {
          id: conversion.id,
          temporaryAdvanceId: current.id,
          contractId: contract.id,
          contractCode: contract.code,
          amountCents: moneyCentsToApi(amountCents),
          status: nextStatus,
          advanceWarning: warning,
          idempotent: false
        };
      },
      { label: "temporary_contract_advance.bind_to_contract" }
    );
  }

  /**
   * 出口 2：对方退款核销。资金退回项目可用资金，冲销暂付往来，零项目成本。
   */
  async recordRefund(
    id: string,
    actorUserId: string,
    input: RecordTemporaryContractAdvanceRefundDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据版本");
    const amountCents = parsePositiveCents(input.amountCents, "退款金额");
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
    let receivedAt: Date;
    try {
      receivedAt = requiredPastChinaDate(input.receivedAt, "退款到账日期");
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "退款到账日期格式不正确"
      );
    }

    const hasPreCheckRefund =
      typeof (this.prisma as unknown as { temporaryContractAdvanceRefund?: { findUnique?: unknown } })?.temporaryContractAdvanceRefund?.findUnique === "function" &&
      typeof (this.prisma as unknown as { temporaryContractAdvance?: { findUnique?: unknown } })?.temporaryContractAdvance?.findUnique === "function";
    if (hasPreCheckRefund) {
      const existing = await this.prisma.temporaryContractAdvanceRefund.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.temporaryAdvanceId !== id || existing.amountCents !== amountCents) {
          throw new ConflictException("退款登记幂等键已用于其他请求");
        }
        return {
          id: existing.id,
          temporaryAdvanceId: existing.temporaryAdvanceId,
          amountCents: moneyCentsToApi(existing.amountCents),
          receivedAt: dateOnlyStringFromDbDate(existing.receivedAt),
          idempotent: true
        };
      }
      const current = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
      if (!current) throw new NotFoundException("未找到对应的待补合同暂付款单据");
      await this.assertProjectActive(
        this.prisma,
        current.projectId,
        "所属项目已停用，不能登记待补合同暂付款退款"
      );
      const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
        this.prisma,
        actorUserId,
        current.projectId
      );
      const actorRoles = resolveEffectiveRoleKeys(
        actorScopes.globalRoleKeys,
        actorScopes.projectRoleKeys
      );
      if (!canPerform("temporary_contract_advance.refund", actorRoles)) {
        throw new ForbiddenException("只有有权的财务人员或综合部主管可以登记退款核销");
      }
      if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
      }
    }

    const verifyPasswordInTx =
      this.auth && typeof input.confirmationPassword === "string"
        ? await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            input.confirmationPassword,
            { passTxToLegacyMock: true }
          )
        : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.temporaryContractAdvanceRefund.findUnique({
          where: { idempotencyKey }
        });
        if (existing) {
          if (existing.temporaryAdvanceId !== id || existing.amountCents !== amountCents) {
            throw new ConflictException("退款登记幂等键已用于其他请求");
          }
          return {
            id: existing.id,
            temporaryAdvanceId: existing.temporaryAdvanceId,
            amountCents: moneyCentsToApi(existing.amountCents),
            receivedAt: dateOnlyStringFromDbDate(existing.receivedAt),
            idempotent: true
          };
        }

        const current = await this.lockAdvanceForUpdate(tx, id);
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        if (!canPerform("temporary_contract_advance.refund", actorRoles)) {
          throw new ForbiddenException("只有有权的财务人员或综合部主管可以登记退款核销");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }

        if (!this.auth) {
          throw new BadRequestException("密码确认服务暂不可用");
        }
        if (verifyPasswordInTx) {
          await verifyPasswordInTx(tx);
        } else {
          await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
        }

        const pendingExpenseCents = await this.sumPendingExpenseConversionCents(tx, current.id);
        const balances = computeTemporaryAdvanceBalances(current, pendingExpenseCents);
        if (amountCents > balances.availableForClosureCents) {
          throw new BadRequestException(
            `退款金额超过当前可用未核销余额，最多可登记退款 ${formatYuanFromCents(balances.availableForClosureCents)} 元`
          );
        }

        const execution = await tx.temporaryContractAdvanceExecution.findFirst({
          where: { id: input.executionId, temporaryAdvanceId: current.id }
        });
        if (!execution) {
          throw new BadRequestException("指定的原实付记录不存在");
        }
        if (chinaDateOnly(receivedAt) < chinaDateOnly(execution.paidAt)) {
          throw new BadRequestException("退款到账日期不能早于原实付日期");
        }
        const alreadyRefundedOnExec = (
          await tx.temporaryContractAdvanceRefund.findMany({
            where: { executionId: execution.id },
            select: { amountCents: true }
          })
        ).reduce((sum, item) => sum + item.amountCents, 0n);
        if (alreadyRefundedOnExec + amountCents > execution.amountCents) {
          throw new BadRequestException("该笔原实付累计退款金额不能超过原实付金额");
        }

        const hasLegacyFundingAllocation = execution.accountId
          ? typeof tx.projectFundingAllocation?.findFirst === "function"
            ? Boolean(
                await tx.projectFundingAllocation.findFirst({
                  where: {
                    projectId: current.projectId,
                    executionType: "temporary_contract_advance_execution",
                    executionId: execution.id,
                    direction: "debit",
                    reversalKey: "original"
                  },
                  select: { id: true }
                })
              )
            : false
          : true;
        if (hasLegacyFundingAllocation) {
          await this.projectFunding.lockFundingContext(tx, current.projectId);
        } else {
          await this.assertProjectActive(
            tx,
            current.projectId,
            "所属项目已停用，不能登记待补合同暂付款退款"
          );
        }
        await this.assertVoucherOwnedAndAvailable(tx, input.voucherFileId.trim(), actorUserId);

        const refundId = randomUUID();
        const receivedDay = chinaDateOnly(receivedAt);
        const receivedDateOnly = parseChinaDateOnlyToUtcMidnight(receivedDay);
        let refundAccountId: string | null = null;
        let refundFundRegistrationId: string | null = null;

        const requestedRefundScopeKey = input.scopeKey?.trim() || "";
        const refundFundAccountClient = (tx as unknown as {
          registeredFundAccount?: {
            findUnique?: Prisma.TransactionClient["registeredFundAccount"]["findUnique"];
            updateMany?: Prisma.TransactionClient["registeredFundAccount"]["updateMany"];
          };
        }).registeredFundAccount;
        if (typeof refundFundAccountClient?.findUnique === "function") {
          const targetFundAccount = requestedRefundScopeKey
            ? await refundFundAccountClient.findUnique({
                where: { scopeKey: requestedRefundScopeKey },
                include: { company: true }
              })
            : execution.accountId
              ? await refundFundAccountClient.findUnique({
                  where: { id: execution.accountId },
                  include: { company: true }
                })
              : await refundFundAccountClient.findUnique({
                  where: { scopeKey: `company:${current.payerCompanyEntityId}` },
                  include: { company: true }
                });
          if (requestedRefundScopeKey && !targetFundAccount) {
            throw new ConflictException("所选退款收款资金账户尚未核对登记余额，请先核对资金登记");
          }
          if (targetFundAccount) {
            if (
              targetFundAccount.kind === "company" &&
              (!targetFundAccount.company || !targetFundAccount.company.isActive)
            ) {
              throw new ConflictException("退款收款的公司账户已停用，不能登记暂付款退款");
            }
            const refundAccountKind: "company" | "public_cash" =
              targetFundAccount.kind === "public_cash" ? "public_cash" : "company";
            await assertPaymentFinancialAccountAuthority(tx, {
              mode: "record_refund",
              accountId: targetFundAccount.id,
              accountKind: refundAccountKind,
              actorUserId,
              actorRoles: actorScopes.globalRoleKeys
            });
            await tx.$queryRaw(
              Prisma.sql`SELECT "id" FROM "RegisteredFundAccount" WHERE "id" = ${targetFundAccount.id} FOR UPDATE`
            );
            await assertNoBlockingFundAccountCorrection(tx, {
              accountId: targetFundAccount.id,
              actionLabel: "待补合同暂付款退款"
            });
            const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: targetFundAccount.id, status: "confirmed" },
              orderBy: { version: "desc" },
              include: { sources: true }
            });
            if (!currentReg || currentReg.balanceYuan === null) {
              throw new ConflictException("退款收款资金账户尚未核对登记余额，不能登记暂付款退款");
            }
            if (currentReg.asOfDate && receivedDay < currentReg.asOfDate) {
              throw new ConflictException(
                `退款到账日期（${receivedDay}）早于该资金账户最近余额核对日期（${currentReg.asOfDate}），该笔退款应已含在当前核对余额内，不能重复计入实时余额`
              );
            }
            const amountYuan = new RegisteredBalanceDecimal(amountCents.toString()).div(100);
            const nextBalanceYuan = new RegisteredBalanceDecimal(currentReg.balanceYuan.toFixed(4)).plus(amountYuan);
            const touched = await tx.registeredFundAccount.updateMany({
              where: { id: targetFundAccount.id, writeRevision: targetFundAccount.writeRevision },
              data: { writeRevision: targetFundAccount.writeRevision + 1 }
            });
            if (touched.count !== 1) {
              throw new ConflictException("资金账户登记版本已变化，请刷新后重试");
            }
            const latestReg = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
              where: { accountId: targetFundAccount.id },
              orderBy: { version: "desc" }
            });
            const regId = randomUUID();
            const regFingerprint = createHash("sha256")
              .update(
                JSON.stringify({
                  kind: "temporary_contract_advance_refund",
                  accountId: targetFundAccount.id,
                  temporaryAdvanceId: current.id,
                  refundId,
                  executionId: execution.id,
                  amountCents: amountCents.toString(),
                  receivedAt: receivedDay,
                  actorUserId
                }),
                "utf8"
              )
              .digest("hex");
            await tx.fundAccountBalanceRegistration.create({
              data: {
                id: regId,
                kind: "temporary_contract_advance_refund",
                status: "confirmed",
                accountId: targetFundAccount.id,
                previousRegistrationId: currentReg.id,
                version: latestReg.version + 1,
                balanceYuan: nextBalanceYuan,
                coveredExecutionIds: currentReg.coveredExecutionIds,
                asOfDate: currentReg.asOfDate,
                evidenceReference: `temporary_contract_advance_refund:${refundId}`,
                reconciliationNote: `待补合同暂付款 ${current.code} 对方退款回补资金余额`,
                reason: input.reason.trim(),
                idempotencyKey: `temporary_contract_advance_refund:${refundId}`,
                payloadFingerprint: regFingerprint,
                createdByUserId: actorUserId,
                confirmedByUserId: actorUserId,
                confirmedAt: new Date()
              }
            });
            const lines = [
              ...currentReg.sources.map((source) => ({
                registrationId: regId,
                lineNo: source.lineNo,
                previousSourceBatchId: source.id,
                sourceStatus: source.sourceStatus,
                sourceName: source.sourceName,
                projectStatus: source.projectStatus,
                projectId: source.projectId,
                amountYuan: source.amountYuan
              })),
              {
                registrationId: regId,
                lineNo: Math.max(0, ...currentReg.sources.map((source) => source.lineNo)) + 1,
                previousSourceBatchId: null,
                sourceStatus: "known",
                sourceName: "待补合同暂付款退款回补",
                projectStatus: "project",
                projectId: current.projectId,
                amountYuan
              }
            ];
            await tx.fundAccountSourceBatch.createMany({ data: lines });
            refundAccountId = targetFundAccount.id;
            refundFundRegistrationId = regId;
          }
        }

        const refund = await tx.temporaryContractAdvanceRefund.create({
          data: {
            id: refundId,
            temporaryAdvanceId: current.id,
            executionId: execution.id,
            idempotencyKey,
            amountCents,
            receivedAt: receivedDateOnly,
            voucherFileId: input.voucherFileId.trim(),
            reason: input.reason.trim(),
            recordedByUserId: actorUserId,
            ...(refundAccountId ? { accountId: refundAccountId } : {}),
            ...(refundFundRegistrationId ? { fundRegistrationId: refundFundRegistrationId } : {})
          }
        });

        if (hasLegacyFundingAllocation) {
          await this.projectFunding.reverseExecution(tx, {
            projectId: current.projectId,
            executionType: "temporary_contract_advance_execution",
            executionId: execution.id,
            amountCents,
            occurredAt: receivedDateOnly,
            reversalKey: `refund:${refund.id}`,
            reason: input.reason.trim(),
            actorUserId
          });
        }

        const nextRefundedCents = current.refundedAmountCents + amountCents;
        const nextStatus = deriveStatusAfterPaymentOrClosure({
          approvedAmountCents: current.approvedAmountCents,
          requestedAmountCents: current.requestedAmountCents,
          paidAmountCents: current.paidAmountCents,
          voidedRemainingAmountCents: current.voidedRemainingAmountCents,
          convertedAmountCents: current.convertedAmountCents,
          refundedAmountCents: nextRefundedCents,
          expenseConvertedAmountCents: current.expenseConvertedAmountCents
        });

        await tx.temporaryContractAdvance.update({
          where: { id: current.id },
          data: {
            refundedAmountCents: nextRefundedCents,
            status: nextStatus,
            ...(nextStatus === "closed" ? { closedAt: new Date() } : {})
          }
        });

        await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
          tx,
          {
            projectId: current.projectId,
            sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
            sourceBusinessId: temporaryAdvanceRefundSourceId(refund.id)
          },
          actorUserId
        );

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.refund.record",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            refundId: refund.id,
            executionId: execution.id,
            amountCents: moneyCentsToApi(amountCents),
            receivedAt: dateOnlyStringFromDbDate(receivedDateOnly),
            nextStatus
          }
        });

        return {
          id: refund.id,
          temporaryAdvanceId: current.id,
          amountCents: moneyCentsToApi(amountCents),
          receivedAt: dateOnlyStringFromDbDate(receivedDateOnly),
          status: nextStatus,
          idempotent: false
        };
      },
      { label: "temporary_contract_advance.record_refund" }
    );
  }

  /**
   * 出口 3（发起）：确认不再签合同时，申请转为无合同项目费用，
   * 需经财务主管、董事长/总经理（OR 签）并联审批全部确认后一次性确认项目成本。
   */
  async requestExpenseConversion(
    id: string,
    actorUserId: string,
    input: RequestTemporaryContractAdvanceExpenseConversionDto
  ) {
    const expectedUpdatedAt = parseExpectedDate(input.expectedUpdatedAt, "单据版本");
    const amountCents = parsePositiveCents(input.amountCents, "转费用金额");
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { idempotencyKey }
        });
        if (existing) {
          if (existing.temporaryAdvanceId !== id || existing.amountCents !== amountCents) {
            throw new ConflictException("转无合同费用幂等键已用于其他请求");
          }
          return {
            result: {
              id: existing.id,
              code: existing.code,
              status: existing.status,
              amountCents: moneyCentsToApi(existing.amountCents),
              idempotent: true
            },
            noticeQueued: false
          };
        }

        const current = await this.lockAdvanceForUpdate(tx, id);
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        if (!canPerform("temporary_contract_advance.convert_expense", actorRoles)) {
          throw new ForbiddenException("当前账号没有发起转为无合同费用的权限");
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("待补合同暂付款状态已变化，请刷新后重试");
        }
        if (
          !ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
            current.status as TemporaryContractAdvanceStatus
          )
        ) {
          throw new ConflictException("只有已实付且未核销完的暂付款才能申请转为无合同费用");
        }

        const pendingExpenseCents = await this.sumPendingExpenseConversionCents(tx, current.id);
        const balances = computeTemporaryAdvanceBalances(current, pendingExpenseCents);
        if (amountCents > balances.availableForClosureCents) {
          throw new BadRequestException(
            `转费用金额超过当前可用未核销余额，最多可申请 ${formatYuanFromCents(balances.availableForClosureCents)} 元`
          );
        }

        const frozenNodes = buildSerialTemporaryAdvanceNodes(
          this.approvalFreeze.freeze(
            TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES.map((node) => ({
              name: node.name,
              mode: node.mode,
              roleKeys: [...node.roleKeys]
            })),
            amountCents
          )
        );
        await assertProjectApprovalNodesConfigured(tx, current.projectId, frozenNodes, actorUserId);

        const code = await this.numbering.allocateDaily(tx, "ZFY");
        const conversion = await tx.temporaryContractAdvanceExpenseConversion.create({
          data: {
            code,
            temporaryAdvanceId: current.id,
            idempotencyKey,
            amountCents,
            costCategoryCode: input.costCategoryCode,
            reason: input.reason.trim(),
            status: "approval_pending",
            requestedByUserId: actorUserId
          }
        });

        const approval = await tx.approvalInstance.create({
          data: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
            businessId: conversion.id,
            flowType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_FLOW_TYPE,
            applicantUserId: actorUserId,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.expense_conversion.request",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            amountCents: moneyCentsToApi(amountCents),
            costCategoryCode: conversion.costCategoryCode,
            approvalInstanceId: approval.id
          }
        });

        const noticeQueued = this.notifications
          ? await this.notifications.queueDuty(tx, { roundId: approval.id, actorUserId })
          : false;

        return {
          result: {
            id: conversion.id,
            code: conversion.code,
            status: conversion.status,
            amountCents: moneyCentsToApi(amountCents),
            approvalInstanceId: approval.id,
            idempotent: false
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.request_expense_conversion" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  /**
   * 出口 3（审批）：财务主管、董事长/总经理（OR 签）并联审批确认后一次性确认项目成本（兼容历史串行轮次）。
   */
  async reviewExpenseConversion(
    id: string,
    conversionId: string,
    actorUserId: string,
    input: ReviewTemporaryContractAdvanceExpenseConversionDto
  ) {
    const expectedConversionUpdatedAt = parseExpectedDate(
      input.expectedConversionUpdatedAt,
      "转费用申请版本"
    );
    const expectedApprovalUpdatedAt = parseExpectedDate(
      input.expectedApprovalUpdatedAt,
      "审批版本"
    );
    const comment = input.comment?.trim() || null;
    if (
      (input.decision === "reject" ||
        input.decision === "return_to_previous" ||
        input.decision === "reject_previous") &&
      !comment
    ) {
      throw new BadRequestException("驳回或退回转无合同费用申请必须填写审批意见");
    }

    let shouldCheckSelfReviewPassword = true;
    const hasPreCheckConversion =
      typeof (this.prisma as unknown as { temporaryContractAdvance?: { findUnique?: unknown } })?.temporaryContractAdvance?.findUnique === "function" &&
      typeof (this.prisma as unknown as { temporaryContractAdvanceExpenseConversion?: { findFirst?: unknown } })?.temporaryContractAdvanceExpenseConversion?.findFirst === "function" &&
      typeof (this.prisma as unknown as { approvalInstance?: { findUnique?: unknown } })?.approvalInstance?.findUnique === "function";
    if (hasPreCheckConversion) {
      const current = await this.prisma.temporaryContractAdvance.findUnique({ where: { id } });
      if (!current) throw new NotFoundException("未找到对应的待补合同暂付款单据");
      const conversion = await this.prisma.temporaryContractAdvanceExpenseConversion.findFirst({
        where: { id: conversionId, temporaryAdvanceId: current.id }
      });
      if (
        !conversion ||
        conversion.status !== "approval_pending" ||
        conversion.updatedAt.getTime() !== expectedConversionUpdatedAt.getTime()
      ) {
        throw new ConflictException("转无合同费用申请状态已变化，请刷新后重试");
      }
      const approval = await this.prisma.approvalInstance.findUnique({
        where: { id: input.expectedApprovalInstanceId }
      });
      if (
        !approval ||
        approval.businessType !== TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE ||
        approval.businessId !== conversion.id ||
        approval.status !== "in_progress" ||
        approval.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
      ) {
        throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
      }
      const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
        this.prisma,
        actorUserId,
        current.projectId
      );
      const actorRoles = resolveEffectiveRoleKeys(
        actorScopes.globalRoleKeys,
        actorScopes.projectRoleKeys
      );
      const { identity } = resolveTargetApprovalDuty({
        approval,
        expectedNodeIndex: input.expectedNodeIndex,
        actorUserId,
        actorRoles,
        actorScopes,
        forbiddenMessage: "当前账号无权审批该转无合同费用节点",
        missingNodeMessage: "审批节点配置异常"
      });
      shouldCheckSelfReviewPassword =
        actorUserId === approval.applicantUserId || identity.representedUserId === approval.applicantUserId;
    }

    const verifySelfReviewPasswordInTx =
      shouldCheckSelfReviewPassword &&
      this.auth &&
      typeof input.confirmationPassword === "string" &&
      input.confirmationPassword.length > 0
        ? await prepareDeferredOutOfTxPasswordCheck(
            this.auth,
            actorUserId,
            input.confirmationPassword,
            { passTxToLegacyMock: true }
          )
        : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, id);
        const [conversion] = await tx.$queryRaw<
          Array<{
            id: string;
            code: string;
            temporaryAdvanceId: string;
            amountCents: bigint;
            costCategoryCode: string;
            status: string;
            requestedByUserId: string;
            updatedAt: Date;
          }>
        >(Prisma.sql`
          SELECT "id", "code", "temporaryAdvanceId", "amountCents", "costCategoryCode",
                 "status", "requestedByUserId", "updatedAt"
          FROM "TemporaryContractAdvanceExpenseConversion"
          WHERE "id" = ${conversionId} AND "temporaryAdvanceId" = ${current.id}
          FOR UPDATE
        `);
        if (
          !conversion ||
          conversion.status !== "approval_pending" ||
          conversion.updatedAt.getTime() !== expectedConversionUpdatedAt.getTime()
        ) {
          throw new ConflictException("转无合同费用申请状态已变化，请刷新后重试");
        }

        const [approval] = await tx.$queryRaw<
          Array<{
            id: string;
            status: string;
            currentNodeIndex: number;
            frozenNodes: Prisma.JsonValue;
            applicantUserId: string;
            updatedAt: Date;
          }>
        >(Prisma.sql`
          SELECT "id", "status", "currentNodeIndex", "frozenNodes", "applicantUserId", "updatedAt"
          FROM "ApprovalInstance"
          WHERE "id" = ${input.expectedApprovalInstanceId}
            AND "businessType" = ${TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE}
            AND "businessId" = ${conversion.id}
          FOR UPDATE
        `);
        if (
          !approval ||
          approval.status !== "in_progress" ||
          approval.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
        ) {
          throw new ConflictException("审批节点或轮次已变化，请刷新后重试");
        }

        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        const { isParallel, nodes, targetNodeIndex, identity } = resolveTargetApprovalDuty({
          approval,
          expectedNodeIndex: input.expectedNodeIndex,
          actorUserId,
          actorRoles,
          actorScopes,
          forbiddenMessage: "当前账号无权审批该转无合同费用节点",
          missingNodeMessage: "审批节点配置异常"
        });

        const selfReview = await confirmApprovalSelfReview({
          applicantUserId: approval.applicantUserId,
          actorUserId,
          actorRoleKeys: actorRoles,
          approvedRoleKey: identity.approvedRoleKey,
          representedUserId: identity.representedUserId,
          viaAssignment: identity.viaAssignment,
          selfReviewReason: input.selfReviewReason,
          confirmationPassword: input.confirmationPassword,
          confirmPassword: this.auth
            ? (pwd) =>
                verifySelfReviewPasswordInTx && pwd === input.confirmationPassword
                  ? verifySelfReviewPasswordInTx(tx)
                  : this.auth!.confirmPassword(actorUserId, pwd, tx)
            : undefined
        });

        const signature =
          input.decision === "approve"
            ? await snapshotApprovalSignature(tx, actorUserId, { required: true })
            : null;

        const isReturnToPrevious =
          input.decision === "return_to_previous" || input.decision === "reject_previous";
        if (isReturnToPrevious) {
          if (isParallel) {
            throw new BadRequestException("并联审批只能退回原申请人修改");
          }
          if (targetNodeIndex === 0) {
            throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
        }

        const updatedNodes = nodes.map((itemNode, idx) => {
          if (isReturnToPrevious) {
            return idx === targetNodeIndex - 1 || idx === targetNodeIndex
              ? { ...itemNode, approvedRoleKeys: [] }
              : itemNode;
          }
          if (input.decision !== "approve" || idx !== targetNodeIndex) return itemNode;
          const existingApproved = Array.isArray(itemNode.approvedRoleKeys)
            ? itemNode.approvedRoleKeys.filter((r): r is string => typeof r === "string")
            : [];
          return {
            ...itemNode,
            approvedRoleKeys: [...new Set([...existingApproved, identity.approvedRoleKey])]
          };
        });

        const isLastSerialNode = !isParallel && targetNodeIndex + 1 >= nodes.length;
        const remainingParallel = isParallel ? activeApprovalNodeIndexes(updatedNodes, 0) : [];
        const isRoundComplete = isParallel ? remainingParallel.length === 0 : isLastSerialNode;
        const now = new Date();
        let nextConversionStatus = conversion.status;
        let nextApprovalStatus = "in_progress";
        let nextNodeIndex = approval.currentNodeIndex;
        let nextAdvanceStatus = current.status;

        if (isReturnToPrevious) {
          nextConversionStatus = "approval_pending";
          nextApprovalStatus = "in_progress";
          nextNodeIndex = targetNodeIndex - 1;
        } else if (input.decision === "approve") {
          if (isRoundComplete) {
            nextConversionStatus = "approved";
            nextApprovalStatus = "approved";
            nextNodeIndex = nodes.length;

            const nextExpenseCents = current.expenseConvertedAmountCents + conversion.amountCents;
            const settledTotal =
              current.convertedAmountCents + current.refundedAmountCents + nextExpenseCents;
            if (settledTotal > current.paidAmountCents) {
              throw new ConflictException("转费用审批后累计核销超过已实付金额，请刷新核对");
            }
            nextAdvanceStatus = deriveStatusAfterPaymentOrClosure({
              approvedAmountCents: current.approvedAmountCents,
              requestedAmountCents: current.requestedAmountCents,
              paidAmountCents: current.paidAmountCents,
              voidedRemainingAmountCents: current.voidedRemainingAmountCents,
              convertedAmountCents: current.convertedAmountCents,
              refundedAmountCents: current.refundedAmountCents,
              expenseConvertedAmountCents: nextExpenseCents
            });

            await tx.temporaryContractAdvanceExpenseConversion.update({
              where: { id: conversion.id },
              data: {
                status: "approved",
                approvedByUserId: actorUserId,
                approvedAt: now
              }
            });

            await tx.temporaryContractAdvance.update({
              where: { id: current.id },
              data: {
                expenseConvertedAmountCents: nextExpenseCents,
                status: nextAdvanceStatus,
                ...(nextAdvanceStatus === "closed" ? { closedAt: now } : {})
              }
            });

            await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId: current.projectId,
                sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
                sourceBusinessId: temporaryAdvanceExpenseConversionSourceId(conversion.id)
              },
              actorUserId
            );
          } else {
            nextNodeIndex = isParallel ? remainingParallel[0] : approval.currentNodeIndex + 1;
          }
        } else {
          nextConversionStatus = "rejected";
          nextApprovalStatus = "rejected";
          nextNodeIndex = targetNodeIndex;
          await tx.temporaryContractAdvanceExpenseConversion.update({
            where: { id: conversion.id },
            data: { status: "rejected" }
          });
        }

        const actionName = isReturnToPrevious ? "return_to_previous" : input.decision;
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            actorUserId,
            approvedRoleKey: identity.approvedRoleKey,
            representedUserId: identity.representedUserId,
            action: actionName,
            comment,
            signatureFileIdSnapshot: signature?.fileId ?? null,
            signatureSha256Snapshot: signature?.sha256 ?? null,
            signatureVersionIdSnapshot: signature?.versionId ?? null,
            metadata: {
              nodeIndex: targetNodeIndex,
              ...(isReturnToPrevious ? { returnToNodeIndex: nextNodeIndex } : {}),
              ...(signature?.actorName ? { approverName: signature.actorName } : {}),
              ...selfReview.metadata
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

        await this.audit.record(tx, {
          actorUserId,
          action: `temporary_contract_advance.expense_conversion.${actionName}`,
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            approvalInstanceId: approval.id,
            nodeIndex: targetNodeIndex,
            roleKey: identity.approvedRoleKey,
            nextConversionStatus,
            nextAdvanceStatus
          }
        });

        let noticeQueued = false;
        if (this.notifications) {
          if (nextApprovalStatus === "in_progress") {
            noticeQueued = await this.notifications.queueDuty(tx, {
              roundId: approval.id,
              actorUserId
            });
          } else if (nextApprovalStatus === "rejected") {
            noticeQueued = await this.notifications.queueRejection(tx, {
              roundId: approval.id,
              actorUserId
            });
          }
        }

        return {
          result: {
            id: conversion.id,
            code: conversion.code,
            status: nextConversionStatus,
            advanceStatus: nextAdvanceStatus
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.review_expense_conversion" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  async withdrawExpenseConversionById(
    conversionId: string,
    actorUserId: string,
    input: WithdrawTemporaryContractAdvanceExpenseConversionDto = {}
  ) {
    const conversion = await this.prisma.temporaryContractAdvanceExpenseConversion.findUnique({
      where: { id: conversionId },
      select: { temporaryAdvanceId: true }
    });
    if (!conversion) {
      throw new NotFoundException("未找到对应的转无合同费用申请");
    }
    return this.withdrawExpenseConversion(
      conversion.temporaryAdvanceId,
      conversionId,
      actorUserId,
      input
    );
  }

  async withdrawExpenseConversion(
    advanceId: string,
    conversionId: string,
    actorUserId: string,
    input: WithdrawTemporaryContractAdvanceExpenseConversionDto = {}
  ) {
    const reason = input?.reason?.trim() || null;
    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, advanceId);
        const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { id: conversionId }
        });
        if (!conversion || conversion.temporaryAdvanceId !== current.id) {
          throw new NotFoundException("未找到对应的转无合同费用申请");
        }
        if (conversion.status !== "approval_pending") {
          throw new ConflictException("当前转无合同费用申请不在审批中，无法撤回");
        }
        if (conversion.requestedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原发起人可以撤回转无合同费用审批");
        }
        const approval = await tx.approvalInstance.findFirst({
          where: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
            businessId: conversion.id,
            status: { in: ["in_progress", "approval_pending"] }
          },
          orderBy: [{ createdAt: "desc" }]
        });
        if (!approval) {
          throw new ConflictException("未找到进行中的转无合同费用审批轮次");
        }
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approval);

        await tx.approvalInstance.update({
          where: { id: approval.id },
          data: { status: "withdrawn" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: approval.id,
            actorUserId,
            approvedRoleKey: "applicant",
            representedUserId: actorUserId,
            action: "withdraw",
            comment: reason ?? "申请人主动撤回转无合同费用审批",
            metadata: { nodeIndex: approval.currentNodeIndex }
          }
        });
        const updated = await tx.temporaryContractAdvanceExpenseConversion.update({
          where: { id: conversion.id },
          data: { status: "draft" }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.expense_conversion.withdraw",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            approvalInstanceId: approval.id,
            reason
          }
        });
        return {
          id: updated.id,
          code: updated.code,
          status: updated.status,
          approvalInstanceId: approval.id
        };
      },
      { label: "temporary_contract_advance.withdraw_expense_conversion" }
    );
  }

  async updateExpenseConversionDraft(
    advanceId: string,
    conversionId: string,
    actorUserId: string,
    input: UpdateTemporaryContractAdvanceExpenseConversionDraftDto
  ) {
    const amountCents = parsePositiveCents(input.amountCents, "转费用金额");
    const expectedUpdatedAt = input.expectedConversionUpdatedAt
      ? parseExpectedDate(input.expectedConversionUpdatedAt, "转费用申请版本")
      : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, advanceId);
        const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { id: conversionId }
        });
        if (!conversion || conversion.temporaryAdvanceId !== current.id) {
          throw new NotFoundException("未找到对应的转无合同费用申请");
        }
        if (conversion.status !== "draft") {
          throw new ConflictException("只有草稿状态的转无合同费用申请可以编辑");
        }
        if (conversion.requestedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原发起人可以编辑转无合同费用草稿");
        }
        if (expectedUpdatedAt && conversion.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("转无合同费用申请状态已变化，请刷新后重试");
        }
        if (
          !ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
            current.status as TemporaryContractAdvanceStatus
          )
        ) {
          throw new ConflictException("只有已实付且未核销完的暂付款才能编辑转无合同费用草稿");
        }

        const pendingExpenseCents = await this.sumPendingExpenseConversionCents(tx, current.id);
        const balances = computeTemporaryAdvanceBalances(current, pendingExpenseCents);
        if (amountCents > balances.availableForClosureCents) {
          throw new BadRequestException(
            `转费用金额超过当前可用未核销余额，最多可申请 ${formatYuanFromCents(balances.availableForClosureCents)} 元`
          );
        }

        const updated = await tx.temporaryContractAdvanceExpenseConversion.update({
          where: { id: conversion.id },
          data: {
            amountCents,
            costCategoryCode: input.costCategoryCode,
            reason: input.reason.trim()
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.expense_conversion.draft_update",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            amountCents: moneyCentsToApi(amountCents),
            costCategoryCode: updated.costCategoryCode
          }
        });
        return {
          id: updated.id,
          code: updated.code,
          status: updated.status,
          amountCents: moneyCentsToApi(updated.amountCents),
          costCategoryCode: updated.costCategoryCode,
          reason: updated.reason,
          updatedAt: updated.updatedAt.toISOString()
        };
      },
      { label: "temporary_contract_advance.update_expense_conversion_draft" }
    );
  }

  async resubmitExpenseConversion(
    advanceId: string,
    conversionId: string,
    actorUserId: string,
    input: ResubmitTemporaryContractAdvanceExpenseConversionDto = {}
  ) {
    const expectedUpdatedAt = input.expectedConversionUpdatedAt
      ? parseExpectedDate(input.expectedConversionUpdatedAt, "转费用申请版本")
      : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, advanceId);
        const actorScopes = await this.projectVisibility.effectiveRoleScopesInTransaction(
          tx,
          actorUserId,
          current.projectId
        );
        const actorRoles = resolveEffectiveRoleKeys(
          actorScopes.globalRoleKeys,
          actorScopes.projectRoleKeys
        );
        if (!canPerform("temporary_contract_advance.convert_expense", actorRoles)) {
          throw new ForbiddenException("当前账号没有发起转为无合同费用的权限");
        }
        const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { id: conversionId }
        });
        if (!conversion || conversion.temporaryAdvanceId !== current.id) {
          throw new NotFoundException("未找到对应的转无合同费用申请");
        }
        if (conversion.status !== "draft") {
          throw new ConflictException("只有草稿状态的转无合同费用申请可以重新提交");
        }
        if (conversion.requestedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原发起人可以重新提交转无合同费用申请");
        }
        if (expectedUpdatedAt && conversion.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("转无合同费用申请状态已变化，请刷新后重试");
        }
        if (
          !ACTIVE_CONTRACT_ADVANCE_BINDABLE_STATUSES.includes(
            current.status as TemporaryContractAdvanceStatus
          )
        ) {
          throw new ConflictException("只有已实付且未核销完的暂付款才能重新提交转为无合同费用");
        }

        const amountCents =
          input.amountCents !== undefined
            ? parsePositiveCents(input.amountCents, "转费用金额")
            : conversion.amountCents;
        const costCategoryCode = input.costCategoryCode ?? conversion.costCategoryCode;
        const reason = input.reason !== undefined ? input.reason.trim() : conversion.reason;

        const pendingExpenseCents = await this.sumPendingExpenseConversionCents(tx, current.id);
        const balances = computeTemporaryAdvanceBalances(current, pendingExpenseCents);
        if (amountCents > balances.availableForClosureCents) {
          throw new BadRequestException(
            `转费用金额超过当前可用未核销余额，最多可申请 ${formatYuanFromCents(balances.availableForClosureCents)} 元`
          );
        }

        const frozenNodes = buildSerialTemporaryAdvanceNodes(
          this.approvalFreeze.freeze(
            TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES.map((node) => ({
              name: node.name,
              mode: node.mode,
              roleKeys: [...node.roleKeys]
            })),
            amountCents
          )
        );
        await assertProjectApprovalNodesConfigured(tx, current.projectId, frozenNodes, actorUserId);

        const updated = await tx.temporaryContractAdvanceExpenseConversion.update({
          where: { id: conversion.id },
          data: {
            status: "approval_pending",
            amountCents,
            costCategoryCode,
            reason
          }
        });
        const approval = await tx.approvalInstance.create({
          data: {
            businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
            businessId: conversion.id,
            flowType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_FLOW_TYPE,
            applicantUserId: actorUserId,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.expense_conversion.resubmit",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            amountCents: moneyCentsToApi(amountCents),
            costCategoryCode,
            approvalInstanceId: approval.id
          }
        });
        const noticeQueued = this.notifications
          ? await this.notifications.queueDuty(tx, { roundId: approval.id, actorUserId })
          : false;
        return {
          result: {
            id: updated.id,
            code: updated.code,
            status: updated.status,
            amountCents: moneyCentsToApi(updated.amountCents),
            approvalInstanceId: approval.id
          },
          noticeQueued
        };
      },
      { label: "temporary_contract_advance.resubmit_expense_conversion" }
    ).then(({ result, noticeQueued }) => {
      if (noticeQueued) void this.notifications?.afterCommit();
      return result;
    });
  }

  async abandonExpenseConversion(
    advanceId: string,
    conversionId: string,
    actorUserId: string,
    input: AbandonTemporaryContractAdvanceExpenseConversionDto = {}
  ) {
    const reason = input?.reason?.trim() || null;
    const expectedUpdatedAt = input.expectedConversionUpdatedAt
      ? parseExpectedDate(input.expectedConversionUpdatedAt, "转费用申请版本")
      : null;

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const current = await this.lockAdvanceForUpdate(tx, advanceId);
        const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
          where: { id: conversionId }
        });
        if (!conversion || conversion.temporaryAdvanceId !== current.id) {
          throw new NotFoundException("未找到对应的转无合同费用申请");
        }
        if (conversion.status !== "draft") {
          throw new ConflictException("只有草稿状态的转无合同费用申请可以放弃");
        }
        if (conversion.requestedByUserId !== actorUserId) {
          throw new ForbiddenException("只有原发起人可以放弃转无合同费用草稿");
        }
        if (expectedUpdatedAt && conversion.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConflictException("转无合同费用申请状态已变化，请刷新后重试");
        }
        const updated = await tx.temporaryContractAdvanceExpenseConversion.update({
          where: { id: conversion.id },
          data: { status: "abandoned" }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "temporary_contract_advance.expense_conversion.abandon",
          businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
          businessId: current.id,
          metadata: {
            code: current.code,
            conversionId: conversion.id,
            conversionCode: conversion.code,
            reason
          }
        });
        return {
          id: updated.id,
          code: updated.code,
          status: updated.status
        };
      },
      { label: "temporary_contract_advance.abandon_expense_conversion" }
    );
  }

  private async lockAdvanceForUpdate(tx: Prisma.TransactionClient, id: string) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "TemporaryContractAdvance" WHERE "id" = ${id} FOR UPDATE
    `);
    if (!rows.length) {
      throw new NotFoundException("未找到对应的待补合同暂付款单据");
    }
    return tx.temporaryContractAdvance.findUniqueOrThrow({ where: { id } });
  }

  private async sumPendingExpenseConversionCents(
    tx: Prisma.TransactionClient,
    temporaryAdvanceId: string
  ): Promise<bigint> {
    const rows = await tx.temporaryContractAdvanceExpenseConversion.findMany({
      where: { temporaryAdvanceId, status: "approval_pending" },
      select: { amountCents: true }
    });
    return rows.reduce((sum, item) => sum + item.amountCents, 0n);
  }

  private async assertNoSameProjectOverdueForCounterparty(
    tx: Prisma.TransactionClient,
    projectId: string,
    counterparty: {
      payeeBusinessPartyId: string | null;
      payeeCreditCodeSnapshot: string | null;
      payeeNormalizedName: string;
    },
    excludeId?: string
  ): Promise<void> {
    const candidates = await tx.temporaryContractAdvance.findMany({
      where: {
        projectId,
        status: { in: [...OPEN_OVERDUE_BLOCKING_STATUSES] },
        ...(excludeId ? { id: { not: excludeId } } : {})
      },
      select: {
        id: true,
        code: true,
        status: true,
        payeeBusinessPartyId: true,
        payeeCreditCodeSnapshot: true,
        payeeNormalizedName: true,
        payeeNameSnapshot: true,
        expectedSignDate: true,
        paidAmountCents: true,
        convertedAmountCents: true,
        refundedAmountCents: true,
        expenseConvertedAmountCents: true
      }
    });

    const now = new Date();
    const blocking = candidates
      .filter((item) => matchesCounterpartyIdentity(item, counterparty))
      .map((item) => ({
        item,
        balances: computeTemporaryAdvanceBalances(item, 0n, now)
      }))
      .filter(({ balances }) => balances.isOverdue);

    if (blocking.length > 0) {
      const first = blocking[0];
      const openText = formatYuanFromCents(
        first.balances.openBalanceCents > 0n
          ? first.balances.openBalanceCents
          : first.item.paidAmountCents
      );
      throw new ConflictException(
        `本项目对「${first.item.payeeNameSnapshot}」已有超期 ${first.balances.overdueDays} 天未补签合同的暂付款（单号 ${first.item.code}，原定 ${dateOnlyStringFromDbDate(first.item.expectedSignDate)} 补签，尚有 ${openText} 元未核销），须先补签转挂、退款或转费用核销后，才能在本项目对该收款方发起新的未签合同急付`
      );
    }
  }

  private async assertAttachmentsOwnedAndAvailable(
    tx: Prisma.TransactionClient,
    fileIds: readonly string[],
    actorUserId: string
  ): Promise<void> {
    if (!this.files) return;
    for (const fileId of fileIds) {
      const file = await this.files.assertFileHasNoBusinessBinding(tx, fileId);
      if (file.uploadedByUserId !== actorUserId) {
        throw new ForbiddenException("急付依据附件必须由当前经办人上传");
      }
    }
  }

  private async assertVoucherOwnedAndAvailable(
    tx: Prisma.TransactionClient,
    voucherFileId: string,
    actorUserId: string
  ): Promise<void> {
    if (!this.files) return;
    const file = await this.files.assertFileHasNoBusinessBinding(tx, voucherFileId);
    if (file.uploadedByUserId !== actorUserId) {
      throw new ForbiddenException("打款或退款凭证必须由当前登记人上传");
    }
  }

  private async loadBindableContractsForAdvance(
    projectId: string,
    payerCompanyEntityId: string,
    counterparty?: {
      payeeBusinessPartyId?: string | null;
      payeeCreditCodeSnapshot?: string | null;
      payeeNormalizedName: string;
    }
  ): Promise<TemporaryContractAdvanceBindableContractOptionReadModel[]> {
    const contracts = await this.prisma.contract.findMany({
      where: { projectId, voidedAt: null },
      orderBy: [{ code: "asc" }],
      select: {
        id: true,
        code: true,
        name: true,
        counterparty: true,
        contractTypeKey: true
      }
    });
    if (!contracts.length) return [];

    const versions = await this.prisma.contractVersion.findMany({
      where: {
        contractId: { in: contracts.map((c) => c.id) },
        status: "effective",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: payerCompanyEntityId
      },
      orderBy: [{ versionNo: "desc" }],
      select: {
        id: true,
        contractId: true,
        versionNo: true,
        status: true,
        signingSubjectType: true,
        draftData: true,
        changeType: true,
        templateSnapshot: true,
        amountCents: true,
        amountYuan: true,
        amountLimitType: true,
        settlementMode: true,
        companyEntityIdSnapshot: true,
        companyEntityNameSnapshot: true
      }
    });
    const latestVersionByContractId = new Map<string, (typeof versions)[number]>();
    for (const version of versions) {
      if (!latestVersionByContractId.has(version.contractId)) {
        latestVersionByContractId.set(version.contractId, version);
      }
    }

    const contractById = new Map(contracts.map((c) => [c.id, c]));
    const takeoverRootDraftDataByContractId = await loadTakeoverRootDraftDataByContractIds(
      this.prisma,
      [...latestVersionByContractId.keys()]
    );
    for (const [contractId, version] of latestVersionByContractId.entries()) {
      const contract = contractById.get(contractId);
      if (
        !contract ||
        !isEffectiveInsideDownstreamContract({
          contract,
          version,
          takeoverRootDraftData: takeoverRootDraftDataByContractId.get(contractId)
        })
      ) {
        latestVersionByContractId.delete(contractId);
      }
    }

    const latestVersionIds = [...latestVersionByContractId.values()].map((v) => v.id);
    const partyBSnapshots =
      counterparty &&
      latestVersionIds.length &&
      typeof (this.prisma as unknown as { contractPartySnapshot?: { findMany?: unknown } })
        .contractPartySnapshot?.findMany === "function"
        ? await this.prisma.contractPartySnapshot.findMany({
            where: { contractVersionId: { in: latestVersionIds }, roleKey: "party_b" },
            orderBy: [{ displayOrder: "asc" }],
            select: {
              contractVersionId: true,
              businessPartyVersionId: true,
              snapshot: true
            }
          })
        : [];
    const partyBByVersionId = new Map<string, (typeof partyBSnapshots)[number]>();
    for (const snapshot of partyBSnapshots) {
      if (!partyBByVersionId.has(snapshot.contractVersionId)) {
        partyBByVersionId.set(snapshot.contractVersionId, snapshot);
      }
    }
    const partyBVersionIds = [
      ...new Set(
        [...partyBByVersionId.values()]
          .map((item) => item.businessPartyVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const businessPartyVersions =
      partyBVersionIds.length &&
      typeof (this.prisma as unknown as { businessPartyVersion?: { findMany?: unknown } })
        .businessPartyVersion?.findMany === "function"
        ? await this.prisma.businessPartyVersion.findMany({
            where: { id: { in: partyBVersionIds } },
            select: { id: true, businessPartyId: true }
          })
        : [];
    const businessPartyIdByVersionId = new Map(
      businessPartyVersions.map((row) => [row.id, row.businessPartyId])
    );

    const result: TemporaryContractAdvanceBindableContractOptionReadModel[] = [];
    for (const contract of contracts) {
      const version = latestVersionByContractId.get(contract.id);
      if (!version) continue;
      if (counterparty) {
        const partyB = partyBByVersionId.get(version.id);
        const partyBRecord =
          partyB?.snapshot && typeof partyB.snapshot === "object" && !Array.isArray(partyB.snapshot)
            ? (partyB.snapshot as Record<string, unknown>)
            : null;
        const contractPartyTarget = {
          payeeBusinessPartyId: partyB?.businessPartyVersionId
            ? (businessPartyIdByVersionId.get(partyB.businessPartyVersionId) ?? null)
            : null,
          payeeCreditCodeSnapshot:
            (typeof partyBRecord?.unifiedSocialCreditCode === "string"
              ? partyBRecord.unifiedSocialCreditCode
              : typeof partyBRecord?.creditCode === "string"
                ? partyBRecord.creditCode
                : null),
          payeeNormalizedName: normalizeTemporaryAdvanceCounterpartyName(
            (typeof partyBRecord?.name === "string" && partyBRecord.name.trim()) ||
              contract.counterparty
          )
        };
        if (!matchesCounterpartyIdentity(contractPartyTarget, counterparty)) {
          continue;
        }
      }
      const snapshot = await loadContractAdvanceCapacitySnapshot(this.prisma, {
        contractId: contract.id,
        projectId,
        contractVersion: version
      });
      result.push({
        contractId: contract.id,
        contractVersionId: version.id,
        code: contract.code ?? "",
        name: contract.name,
        counterparty: contract.counterparty,
        contractTypeKey: contract.contractTypeKey ?? "",
        settlementMode: version.settlementMode ?? "settlement_required",
        companyEntityId: version.companyEntityIdSnapshot ?? payerCompanyEntityId,
        companyEntityName: version.companyEntityNameSnapshot ?? "",
        unlimitedTotal: snapshot.unlimitedTotal,
        contractAmountCents:
          snapshot.contractAmountCents !== null
            ? moneyCentsToApi(snapshot.contractAmountCents)
            : null,
        contractOccupiedCents: moneyCentsToApi(snapshot.contractOccupiedCents),
        contractRemainingCents:
          snapshot.contractRemainingCents !== null
            ? moneyCentsToApi(snapshot.contractRemainingCents)
            : null,
        existingAdvanceOccupiedCents: moneyCentsToApi(snapshot.existingAdvanceOccupiedCents),
        warningThresholdAmountCents:
          snapshot.warningThresholdAmountCents !== null
            ? moneyCentsToApi(snapshot.warningThresholdAmountCents)
            : null
      });
    }
    return result;
  }
}

function temporaryAdvanceListOrderBy(
  rawSort?: string
): Prisma.TemporaryContractAdvanceOrderByWithRelationInput[] {
  const text = typeof rawSort === "string" ? rawSort.trim() : "";
  if (!text) return [{ createdAt: "desc" }, { id: "desc" }];
  const [rawField, rawDirection] = text.split(":");
  const direction: "asc" | "desc" = rawDirection === "asc" ? "asc" : "desc";
  switch (rawField) {
    case "createdAt":
      return [{ createdAt: direction }, { id: "desc" }];
    case "updatedAt":
      return [{ updatedAt: direction }, { id: "desc" }];
    case "requestedAmount":
    case "requestedAmountCents":
      return [{ requestedAmountCents: direction }, { id: "desc" }];
    case "expectedSignDate":
      return [{ expectedSignDate: direction }, { id: "desc" }];
    case "code":
      return [{ code: direction }, { id: "desc" }];
    default:
      return [{ createdAt: "desc" }, { id: "desc" }];
  }
}
