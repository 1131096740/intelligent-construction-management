import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma, type PaymentPlan, type PaymentPlanItem, type PaymentRequest } from "@prisma/client";
import { canReadDraftRecord, withDraftOwnerOnlyWhere } from "../common/draft-visibility";
import {
  canPerform,
  chinaDateOnly,
  isAllowedPaymentPlanSourceType,
  isPaymentPlanEditableStatus,
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
  PAYMENT_PLAN_APPROVAL_FLOW_TYPE,
  PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
  PAYMENT_PLAN_NUMBER_PREFIX,
  PAYMENT_PLAN_PERIOD_TYPE_LABELS,
  resolveEffectiveRoleKeys,
  resolvePaymentPlanBalanceVisibility,
  type PaymentPlanAccountSubtotal,
  type PaymentPlanAvailableActions,
  type PaymentPlanCreateCapabilityResponse,
  type PaymentPlanDefaultPeriod,
  type PaymentPlanDetailResponse,
  type PaymentPlanItemDetail,
  type PaymentPlanItemInput,
  type PaymentPlanListResponse,
  type PaymentPlanPeriodType,
  type PaymentPlanRejectionBanner,
  type PaymentPlanSourceType,
  type PaymentPlanStatus,
  type PaymentPlanSubjectType,
  type PaymentPlanSummary,
  type PaymentRequestStatus,
  type RoleKey
} from "@jiangkong/shared-domain";
import { PrismaService } from "../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { BUSINESS_ENTRY_SCENE_DEFINITIONS } from "../business-entry-definition/business-entry-definition.scene-registry";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { activeApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import {
  resolveApprovalReviewIdentity,
  type ApprovalActorRoleScopes,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import {
  snapshotApprovalSignature,
  withApprovalIdentity
} from "../approval/approval-signature-snapshot";
import {
  activeApprovalNodeIndexes,
  canReturnToPreviousApprovalNode,
  executionModeOfApprovalRound,
  isApprovalDutyComplete,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawBeforeFirstApprovalFromLoaded
} from "../approval/approval-withdrawal-guard";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { ApprovalTransitionNotificationService } from "../approval/approval-transition-notification.service";
import { ApprovalFormService } from "../approval/approval-form.service";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import { pickPendingHandlerFields } from "../approval/pending-handler-display";
import { formatMoneyCentsAsYuan, parseMoneyCentsInput } from "../money/decimal-money";
import {
  assertContractAdvanceTotalCapacity
} from "../payment/contract-advance-capacity";
import {
  assertAffiliateDirectPaymentCapacity,
  assertAffiliateSettlementPaymentCapacity,
  loadAffiliateContractPaymentCapacity,
  lockAffiliateContractPaymentCapacityRows
} from "../payment/affiliate-contract-payment-capacity";
import {
  assertDirectPaymentApplicationCapacity,
  assertHistoricalTakeoverPaymentReady,
  lockContractAdvancePaymentRows,
  lockContractPaymentCapacityRows,
  sumContractDueAllocatedCentsForSettlement,
  sumProjectProxyPaymentCents
} from "../payment/payment-request-capacity";
import {
  loadSignedSettlementPaymentBasis
} from "../payment/signed-settlement-payment-capacity";
import {
  calculateSettlementPaymentCapacityBigInt,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES
} from "../payment/settlement-payment-capacity";
import {
  isConfirmedTextAgreementContract,
  PAYMENT_TEXT_AGREEMENT_BASIS,
  readDirectPaymentContractLimit
} from "../payment/payment-text-agreement";
import { loadActorRoleScopes } from "../payment/payment-request-access";
import {
  queueApprovedRegisteredPaymentNotifications,
  RegisteredPaymentNotificationService
} from "../payment/registered-payment-notification.service";
import { PaymentPlanBalanceService } from "./payment-plan-balance.service";
import { computePaymentPlanDetailMaxPayableMap } from "./payment-plan-detail-capacity";
import {
  buildPaymentPlanFrozenNodes,
  type PaymentPlanFrozenApprovalNode
} from "./payment-plan-approval-nodes";
import {
  assertContractNotUpward,
  isUpwardContractVersion,
  loadTakeoverRootDraftDataByContractIds,
  resolveDownstreamPaymentSubject
} from "../contract/contract-subject-guard";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import type {
  ApprovePaymentPlanDto,
  CreatePaymentPlanDto,
  DeletePaymentPlanDto,
  PaymentPlanListQueryDto,
  RejectPaymentPlanDto,
  SubmitPaymentPlanDto,
  UpdatePaymentPlanDto,
  WithdrawPaymentPlanDto
} from "./dto/payment-plan.dto";

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/u;
const SOURCES_REQUIRING_MATTER_AND_EXPLANATION = new Set<string>([
  "contract_due",
  "contract_advance",
  "affiliate_direct_payment"
]);

function optionalTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function computeDefaultWeeklyPeriod(now = new Date()): PaymentPlanDefaultPeriod {
  const todayStr = chinaDateOnly(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = utcDate.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(utcDate.getTime() + diffToMonday * 86_400_000);
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  const fmt = (dt: Date) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
  return {
    periodType: "weekly",
    periodStartDate: fmt(monday),
    periodEndDate: fmt(sunday)
  };
}

function validatePeriodDates(periodStartDate: string, periodEndDate: string) {
  if (!DATE_ONLY_REGEX.test(periodStartDate) || !DATE_ONLY_REGEX.test(periodEndDate)) {
    throw new BadRequestException("计划周期起止日期格式必须为 YYYY-MM-DD");
  }
  if (periodStartDate > periodEndDate) {
    throw new BadRequestException("周期结束日期不能早于周期开始日期");
  }
}

function defaultPlanTitle(
  projectName: string,
  periodType: PaymentPlanPeriodType,
  periodStartDate: string,
  periodEndDate: string
): string {
  const label = PAYMENT_PLAN_PERIOD_TYPE_LABELS[periodType] ?? periodType;
  return `${projectName} ${periodStartDate}~${periodEndDate}（${label}）资金计划`;
}

function centsToYuanDecimalString(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const abs = cents < 0n ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${sign}${whole.toString()}.${frac}`;
}

interface NormalizedPlanItemWrite {
  lineNo: number;
  paymentSubjectType: PaymentPlanSubjectType;
  sourceType: PaymentPlanSourceType;
  contractId: string | null;
  contractVersionId: string | null;
  affiliateContractLedgerId: string | null;
  affiliateContractFactId: string | null;
  settlementId: string | null;
  signedSettlementId: string | null;
  affiliateSettlementFactId: string | null;
  contractTypeKeySnapshot: string;
  contractNameSnapshot: string;
  payeeNameSnapshot: string;
  plannedPayerAccountScopeKey: string | null;
  plannedPayerAccountNameSnapshot: string | null;
  requestedAmountCents: bigint;
  paymentMatter: string | null;
  amountCalculationExplanation: string | null;
  remark: string | null;
}

@Injectable()
export class PaymentPlanService {
  private readonly logger = new Logger(PaymentPlanService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly numbering: BusinessNumberingService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly balanceService: PaymentPlanBalanceService,
    @Optional() private readonly businessEntry?: BusinessEntryTransactionService,
    @Optional() private readonly sms?: ApprovalSmsService,
    @Optional() private readonly approvalForms?: ApprovalFormService,
    @Optional() private readonly registeredNotifications?: RegisteredPaymentNotificationService,
    @Optional() private readonly transitionNotices?: ApprovalTransitionNotificationService
  ) {}

  async createCapability(
    projectId: string | undefined,
    actorUserId: string
  ): Promise<PaymentPlanCreateCapabilityResponse> {
    const normalizedProjectId = optionalTrimmed(projectId);
    let effectiveRoleKeys: RoleKey[];
    if (normalizedProjectId) {
      effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        normalizedProjectId
      );
    } else {
      const visibleIds = await this.projectVisibility.visibleProjectIds(actorUserId);
      let matchedRoles: RoleKey[] = await this.projectVisibility.effectiveRoleKeys(actorUserId, "");
      if (!canPerform("payment_plan.create", matchedRoles)) {
        for (const pid of visibleIds) {
          const roles = await this.projectVisibility.effectiveRoleKeys(actorUserId, pid);
          if (canPerform("payment_plan.create", roles)) {
            matchedRoles = roles;
            break;
          }
        }
      }
      effectiveRoleKeys = matchedRoles;
    }
    const canCreate = canPerform("payment_plan.create", effectiveRoleKeys);
    if (!canCreate) {
      let readableRoleKeys = effectiveRoleKeys;
      if (!canPerform("payment_plan.read", readableRoleKeys) && !normalizedProjectId) {
        const visibleIds = await this.projectVisibility.visibleProjectIds(actorUserId);
        for (const pid of visibleIds) {
          const roles = await this.projectVisibility.effectiveRoleKeys(actorUserId, pid);
          if (canPerform("payment_plan.read", roles)) {
            readableRoleKeys = roles;
            break;
          }
        }
      }
      if (!canPerform("payment_plan.read", readableRoleKeys)) {
        throw new ForbiddenException("当前账号无权在本项目查阅或编制项目资金计划表");
      }
      const definitions = BUSINESS_ENTRY_SCENE_DEFINITIONS.filter(
        (def) =>
          def.key === PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY ||
          def.key === PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY
      );
      return {
        canCreate: false,
        blockedReason: "当前账号无权在本项目编制项目资金计划表",
        businessEntry: {
          headerScene: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
          lineScene: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
          definitions
        },
        defaultPeriod: computeDefaultWeeklyPeriod(),
        balanceVisibility: resolvePaymentPlanBalanceVisibility(readableRoleKeys)
      };
    }

    const definitions = BUSINESS_ENTRY_SCENE_DEFINITIONS.filter(
      (def) =>
        def.key === PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY ||
        def.key === PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY
    );

    return {
      canCreate: true,
      blockedReason: null,
      businessEntry: {
        headerScene: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
        lineScene: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
        definitions
      },
      defaultPeriod: computeDefaultWeeklyPeriod(),
      balanceVisibility: resolvePaymentPlanBalanceVisibility(effectiveRoleKeys)
    };
  }

  async list(
    query: PaymentPlanListQueryDto,
    visibleProjectIds: readonly string[] | null,
    actorUserId: string
  ): Promise<PaymentPlanListResponse> {
    const requestedProjectId = optionalTrimmed(query.projectId);
    if (visibleProjectIds !== null) {
      if (visibleProjectIds.length === 0) {
        return { items: [], nextCursor: null, total: 0 };
      }
      if (requestedProjectId && !visibleProjectIds.includes(requestedProjectId)) {
        return { items: [], nextCursor: null, total: 0 };
      }
    }

    const limitRaw = query.limit ? Number.parseInt(query.limit, 10) : 20;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 20;
    const keyword = optionalTrimmed(query.keyword);
    const mineOnly = query.mineOnly === "true";

    const baseWhere: Prisma.PaymentPlanWhereInput = {
      ...(requestedProjectId
        ? { projectId: requestedProjectId }
        : visibleProjectIds !== null
          ? { projectId: { in: [...visibleProjectIds] } }
          : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.periodType ? { periodType: query.periodType } : {}),
      ...(mineOnly
        ? { OR: [{ createdByUserId: actorUserId }, { submittedByUserId: actorUserId }] }
        : {}),
      ...(keyword
        ? {
            OR: [
              { code: { contains: keyword, mode: "insensitive" } },
              { title: { contains: keyword, mode: "insensitive" } },
              { project: { name: { contains: keyword, mode: "insensitive" } } }
            ]
          }
        : {})
    };
    const where = withDraftOwnerOnlyWhere(
      baseWhere as Record<string, unknown>,
      actorUserId,
      { ownerFields: ["createdByUserId", "submittedByUserId"] }
    ) as Prisma.PaymentPlanWhereInput;

    const [total, rows] = await Promise.all([
      this.prisma.paymentPlan.count({ where }),
      this.prisma.paymentPlan.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        include: {
          project: { select: { name: true } }
        }
      })
    ]);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const creatorIds = [...new Set(pageRows.map((r) => r.createdByUserId))];
    const pendingApprovalPlanIds = pageRows
      .filter((r) => r.status === "in_approval" || r.status === "approval_pending")
      .map((r) => r.id);
    const projectIdByPlanId = new Map(pageRows.map((r) => [r.id, r.projectId]));
    const [users, activeApprovals] = await Promise.all([
      creatorIds.length > 0
        ? this.prisma.user.findMany({
            where: { id: { in: creatorIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([]),
      pendingApprovalPlanIds.length > 0
        ? loadActiveApprovalSummaries(this.prisma, "project_fund_plan", pendingApprovalPlanIds, {
            projectIdByBusinessId: projectIdByPlanId,
            prioritizeUserId: actorUserId
          })
        : Promise.resolve(new Map())
    ]);
    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const distinctProjectIds = [...new Set(pageRows.map((r) => r.projectId))];
    const roleKeysByProjectId = new Map<string, readonly RoleKey[]>();
    if (
      distinctProjectIds.length > 0 &&
      typeof this.projectVisibility?.effectiveRoleKeys === "function"
    ) {
      const roleEntries = await Promise.all(
        distinctProjectIds.map(async (pid) => [
          pid,
          await this.projectVisibility.effectiveRoleKeys(actorUserId, pid)
        ] as const)
      );
      for (const [pid, roles] of roleEntries) {
        roleKeysByProjectId.set(pid, roles);
      }
    }

    const items: PaymentPlanSummary[] = pageRows.map((row) => {
      const creatorName = userNameById.get(row.createdByUserId) ?? "";
      const projectRoles = roleKeysByProjectId.get(row.projectId) ?? [];
      const canEdit =
        isPaymentPlanEditableStatus(row.status) &&
        canPerform("payment_plan.create", projectRoles);
      const summary: PaymentPlanSummary = {
        ...this.toPlanSummary(row, row.project.name, creatorName),
        availableActions: { canEdit }
      };
      if (row.status === "in_approval" || row.status === "approval_pending") {
        const approval = activeApprovals.get(row.id);
        if (approval) {
          return { ...summary, ...pickPendingHandlerFields(approval) };
        }
      } else if (row.status === "draft") {
        return {
          ...summary,
          currentHandlerNames: creatorName ? [creatorName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "草稿待提交"
        };
      } else if (row.status === "returned" || row.status === "rejected") {
        return {
          ...summary,
          currentHandlerNames: creatorName ? [creatorName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "已退回待修改"
        };
      }
      return summary;
    });

    return {
      items,
      nextCursor: hasMore ? pageRows[pageRows.length - 1].id : null,
      total
    };
  }

  async detail(
    planId: string,
    visibleProjectIds: readonly string[] | null,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    const plan = await this.prisma.paymentPlan.findUnique({
      where: { id: planId },
      include: {
        project: { select: { id: true, name: true, contractingMode: true } },
        items: {
          orderBy: [{ lineNo: "asc" }],
          include: {
            paymentRequest: {
              select: {
                id: true,
                code: true,
                status: true,
                paidAmountCents: true,
                remainingWithdrawnCents: true,
                remainingVoidedAt: true
              }
            }
          }
        }
      }
    });
    if (!plan) {
      throw new NotFoundException("未找到对应的项目资金计划表");
    }

    const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
      actorUserId,
      plan.projectId
    );
    const hasProjectAccess =
      visibleProjectIds === null || visibleProjectIds.includes(plan.projectId);
    const isCreatorOrSubmitter =
      plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId;

    if (
      !canReadDraftRecord({
        status: plan.status,
        actorUserId,
        ownerUserIds: [plan.createdByUserId, plan.submittedByUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看该项目资金计划表");
    }

    if (
      !isCreatorOrSubmitter &&
      (!hasProjectAccess || !canPerform("payment_plan.read", effectiveRoleKeys))
    ) {
      const chainAllowed = await sensitiveBusinessReadAllowed(
        this.prisma,
        PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        plan.id,
        actorUserId,
        effectiveRoleKeys
      );
      if (!chainAllowed) {
        throw new ForbiddenException("当前账号无权查看该项目资金计划表");
      }
    }

    return this.buildDetailResponse(plan, actorUserId, effectiveRoleKeys);
  }

  async create(
    input: CreatePaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
      actorUserId,
      input.projectId
    );
    if (!canPerform("payment_plan.create", effectiveRoleKeys)) {
      throw new ForbiddenException("当前账号无权在本项目创建项目资金计划表");
    }

    validatePeriodDates(input.periodStartDate, input.periodEndDate);

    const createdId = await this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: input.projectId },
        select: { id: true, name: true, contractingMode: true }
      });
      if (!project) {
        throw new NotFoundException("未找到目标项目");
      }

      const normalizedItems = await this.normalizeAndValidateItems(
        tx,
        project,
        input.items ?? [],
        false
      );
      const { ourCompanyTotalCents, affiliateTotalCents } = this.computeTotals(normalizedItems);
      const code = await this.numbering.allocateDaily(tx, PAYMENT_PLAN_NUMBER_PREFIX);
      const title =
        optionalTrimmed(input.title) ??
        defaultPlanTitle(project.name, input.periodType, input.periodStartDate, input.periodEndDate);

      const created = await tx.paymentPlan.create({
        data: {
          code,
          projectId: project.id,
          title,
          periodType: input.periodType,
          periodStartDate: input.periodStartDate,
          periodEndDate: input.periodEndDate,
          status: "draft",
          remark: optionalTrimmed(input.remark),
          ourCompanyTotalCents,
          affiliateTotalCents,
          itemCount: normalizedItems.length,
          createdByUserId: actorUserId,
          items: {
            create: normalizedItems
          }
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.create",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: created.id,
        metadata: {
          code: created.code,
          projectId: created.projectId,
          periodType: created.periodType,
          periodStartDate: created.periodStartDate,
          periodEndDate: created.periodEndDate,
          itemCount: normalizedItems.length,
          ourCompanyTotalCents: ourCompanyTotalCents.toString(),
          affiliateTotalCents: affiliateTotalCents.toString()
        }
      });

      return created.id;
    });

    return this.detail(createdId, null, actorUserId);
  }

  async update(
    planId: string,
    input: UpdatePaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const existing = await tx.paymentPlan.findUnique({
        where: { id: planId },
        include: {
          project: { select: { id: true, name: true, contractingMode: true } },
          items: { orderBy: { lineNo: "asc" } }
        }
      });
      if (!existing) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }

      const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        existing.projectId
      );
      if (!canPerform("payment_plan.create", effectiveRoleKeys)) {
        throw new ForbiddenException("当前账号无权编辑该项目资金计划表");
      }
      if (!isPaymentPlanEditableStatus(existing.status)) {
        throw new ConflictException("当前状态的项目资金计划表不允许编辑");
      }

      const nextPeriodType = (input.periodType ?? existing.periodType) as PaymentPlanPeriodType;
      const nextStartDate = input.periodStartDate ?? existing.periodStartDate;
      const nextEndDate = input.periodEndDate ?? existing.periodEndDate;
      validatePeriodDates(nextStartDate, nextEndDate);

      const requestedProjectId = optionalTrimmed(input.projectId);
      const isSwitchingProject = Boolean(
        requestedProjectId && requestedProjectId !== existing.projectId
      );
      let targetProject = existing.project;
      if (isSwitchingProject) {
        const targetRoleKeys = await this.projectVisibility.effectiveRoleKeys(
          actorUserId,
          requestedProjectId!
        );
        if (!canPerform("payment_plan.create", targetRoleKeys)) {
          throw new ForbiddenException("当前账号无权在目标项目编制项目资金计划表");
        }
        const nextProject = await tx.project.findUnique({
          where: { id: requestedProjectId! },
          select: { id: true, name: true, contractingMode: true, isActive: true }
        });
        if (!nextProject || nextProject.isActive === false) {
          throw new BadRequestException("目标项目不存在或已停用");
        }
        targetProject = nextProject;
      }

      const normalizedItems = await this.normalizeAndValidateItems(
        tx,
        targetProject,
        input.items ?? [],
        false
      );
      const { ourCompanyTotalCents, affiliateTotalCents } = this.computeTotals(normalizedItems);
      const nextTitle =
        input.title !== undefined
          ? optionalTrimmed(input.title) ??
            defaultPlanTitle(targetProject.name, nextPeriodType, nextStartDate, nextEndDate)
          : isSwitchingProject
            ? defaultPlanTitle(targetProject.name, nextPeriodType, nextStartDate, nextEndDate)
            : existing.title;

      // Preserve lastPaymentRequestId hints only when staying within the same project
      const oldLastIdsByKey = new Map<string, string[]>();
      if (!isSwitchingProject) {
        for (const oldItem of existing.items) {
          if (oldItem.lastPaymentRequestId) {
            const key = this.itemReuseMatchKey(oldItem);
            const list = oldLastIdsByKey.get(key) ?? [];
            list.push(oldItem.lastPaymentRequestId);
            oldLastIdsByKey.set(key, list);
          }
        }
      } else if (existing.submissionCount > 0 && typeof tx.paymentRequest?.updateMany === "function") {
        const now = new Date();
        await tx.paymentRequest.updateMany({
          where: {
            paymentPlanId: existing.id,
            status: "draft"
          },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: "资金计划表切换所属项目，原项目草稿子付款单自动作废"
          }
        });
      }

      const nextItemsData = normalizedItems.map((item) => {
        const key = this.itemReuseMatchKey(item);
        const queue = oldLastIdsByKey.get(key);
        const lastPaymentRequestId = queue && queue.length > 0 ? queue.shift()! : null;
        return {
          ...item,
          lastPaymentRequestId
        };
      });

      if (
        !isSwitchingProject &&
        existing.submissionCount > 0 &&
        typeof tx.paymentRequest?.updateMany === "function"
      ) {
        const retainedDraftIds = nextItemsData
          .map((item) => item.lastPaymentRequestId)
          .filter((id): id is string => typeof id === "string" && id.length > 0);
        const now = new Date();
        await tx.paymentRequest.updateMany({
          where: {
            paymentPlanId: existing.id,
            status: "draft",
            ...(retainedDraftIds.length ? { id: { notIn: retainedDraftIds } } : {})
          },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: "资金计划表修改时移除该明细行，对应草稿子付款单自动作废"
          }
        });
      }

      // 严格顺序：先清空旧项目 PaymentPlanItem，再更新 PaymentPlan.projectId 并写入新项目明细
      await tx.paymentPlanItem.deleteMany({ where: { paymentPlanId: existing.id } });
      await tx.paymentPlan.update({
        where: { id: existing.id },
        data: {
          ...(isSwitchingProject ? { projectId: targetProject.id } : {}),
          title: nextTitle,
          periodType: nextPeriodType,
          periodStartDate: nextStartDate,
          periodEndDate: nextEndDate,
          remark: input.remark !== undefined ? optionalTrimmed(input.remark) : existing.remark,
          ourCompanyTotalCents,
          affiliateTotalCents,
          itemCount: normalizedItems.length,
          items: {
            create: nextItemsData
          }
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.update",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: existing.id,
        metadata: {
          code: existing.code,
          status: existing.status,
          ...(isSwitchingProject
            ? { previousProjectId: existing.projectId, projectId: targetProject.id }
            : { projectId: existing.projectId }),
          itemCount: normalizedItems.length,
          ourCompanyTotalCents: ourCompanyTotalCents.toString(),
          affiliateTotalCents: affiliateTotalCents.toString()
        }
      });
    });

    return this.detail(planId, null, actorUserId);
  }

  async removeOrVoid(
    planId: string,
    input: DeletePaymentPlanDto,
    actorUserId: string
  ): Promise<{ deleted: boolean; voided: boolean; id: string }> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const existing = await tx.paymentPlan.findUnique({
        where: { id: planId },
        select: {
          id: true,
          code: true,
          projectId: true,
          status: true,
          submissionCount: true,
          createdByUserId: true
        }
      });
      if (!existing) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }

      const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        existing.projectId
      );
      if (!canPerform("payment_plan.create", effectiveRoleKeys)) {
        throw new ForbiddenException("当前账号无权删除或作废该项目资金计划表");
      }

      if (existing.status === "draft" && existing.submissionCount === 0) {
        await tx.paymentPlan.delete({ where: { id: existing.id } });
        await this.audit.record(tx, {
          actorUserId,
          action: "payment_plan.delete",
          businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: { code: existing.code, projectId: existing.projectId }
        });
        return { deleted: true, voided: false, id: existing.id };
      }

      if (
        existing.status === "rejected" ||
        existing.status === "withdrawn" ||
        (existing.status === "draft" && existing.submissionCount > 0)
      ) {
        const now = new Date();
        const reason = optionalTrimmed(input?.reason) ?? "作废资金计划表";
        await tx.paymentPlan.update({
          where: { id: existing.id },
          data: {
            status: "voided",
            voidedAt: now,
            voidedByUserId: actorUserId,
            voidReason: reason
          }
        });
        // Abandon any remaining draft child PaymentRequests tied to this plan
        await tx.paymentRequest.updateMany({
          where: {
            paymentPlanId: existing.id,
            status: "draft"
          },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: reason
          }
        });

        await this.audit.record(tx, {
          actorUserId,
          action: "payment_plan.void",
          businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            fromStatus: existing.status,
            reason
          }
        });
        return { deleted: false, voided: true, id: existing.id };
      }

      throw new ConflictException("当前状态的项目资金计划表不允许删除或作废");
    });
  }

  async submit(
    planId: string,
    input: SubmitPaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
    if (Number.isNaN(expectedUpdatedAt.getTime())) {
      throw new BadRequestException("页面信息已过期，请刷新后重试");
    }

    const submittedInfo = await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const plan = await tx.paymentPlan.findUnique({
        where: { id: planId },
        include: {
          project: { select: { id: true, name: true, contractingMode: true } },
          items: { orderBy: { lineNo: "asc" } }
        }
      });
      if (!plan) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }

      const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        plan.projectId
      );
      if (!canPerform("payment_plan.submit", effectiveRoleKeys)) {
        throw new ForbiddenException("当前账号无权提交该项目资金计划表");
      }
      if (!isPaymentPlanEditableStatus(plan.status)) {
        throw new ConflictException("当前状态的项目资金计划表不能提交审批");
      }
      if (plan.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw new ConflictException("项目资金计划表已被更新，请刷新页面核对后再提交");
      }
      if (plan.items.length === 0) {
        throw new BadRequestException("请至少添加一条付款明细后再提交审批");
      }

      // 1. Deterministic ascending lock order: our_company contractId ASC -> affiliate ledgerId ASC
      await this.lockPlanItemCapacityTargets(tx, plan.projectId, plan.items);

      // 2. Validate every line + aggregated capacity checks + prepare child PaymentRequest payloads
      const preparedLines = await this.validateAndPrepareSubmissionLines(
        tx,
        plan.project,
        plan.items,
        actorUserId,
        { excludePlanPendingRequests: false, phaseLabel: "提交" }
      );

      // 3. Build dynamic 5-7 parallel approval nodes (rejects missing roles)
      const contractTypeKeys = plan.items.map((item) => item.contractTypeKeySnapshot);
      const frozenNodes = await buildPaymentPlanFrozenNodes(
        tx,
        plan.projectId,
        contractTypeKeys
      );

      // 4. Reuse matching draft child PaymentRequests or allocate fresh formal PaymentRequests
      const existingDraftRequests = await tx.paymentRequest.findMany({
        where: {
          paymentPlanId: plan.id,
          status: "draft"
        }
      });
      const draftById = new Map(existingDraftRequests.map((r) => [r.id, r]));
      const reusedDraftIds = new Set<string>();

      const boundPaymentRequestIds: string[] = [];
      for (const prepared of preparedLines) {
        const { item, paymentData } = prepared;
        const candidateDraft = item.lastPaymentRequestId
          ? draftById.get(item.lastPaymentRequestId)
          : undefined;
        let boundRequest: PaymentRequest;

        if (
          candidateDraft &&
          !reusedDraftIds.has(candidateDraft.id) &&
          this.canReuseDraftPaymentRequest(candidateDraft, paymentData)
        ) {
          reusedDraftIds.add(candidateDraft.id);
          boundRequest = await tx.paymentRequest.update({
            where: { id: candidateDraft.id },
            data: {
              status: "approval_pending",
              requestedAmountCents: paymentData.requestedAmountCents,
              paymentMatter: paymentData.paymentMatter ?? null,
              amountCalculationExplanation: paymentData.amountCalculationExplanation ?? null,
              signedSettlementConfirmationNo: paymentData.signedSettlementConfirmationNo ?? null,
              signedSettlementConfirmedYuan: paymentData.signedSettlementConfirmedYuan ?? null,
              signedSettlementContractConfirmedYuan:
                paymentData.signedSettlementContractConfirmedYuan ?? null,
              signedSettlementOccupiedCents: paymentData.signedSettlementOccupiedCents ?? null,
              signedSettlementBasisAt: paymentData.signedSettlementBasisAt ?? null
            }
          });
        } else {
          const code = await this.numbering.allocateDaily(tx, "FK");
          boundRequest = await tx.paymentRequest.create({
            data: {
              ...paymentData,
              code,
              paymentPlanId: plan.id,
              status: "approval_pending",
              approvedAmountCents: null,
              paidAmountCents: 0n
            }
          });
        }

        await tx.paymentPlanItem.update({
          where: { id: item.id },
          data: { paymentRequestId: boundRequest.id }
        });
        boundPaymentRequestIds.push(boundRequest.id);
      }

      // Abandon any old draft child PaymentRequests that were removed/replaced on resubmit
      const now = new Date();
      const orphanDraftIds = existingDraftRequests
        .filter((r) => !reusedDraftIds.has(r.id))
        .map((r) => r.id);
      if (orphanDraftIds.length > 0) {
        await tx.paymentRequest.updateMany({
          where: { id: { in: orphanDraftIds }, status: "draft" },
          data: {
            status: "abandoned",
            abandonedAt: now,
            abandonedByUserId: actorUserId,
            abandonReason: "资金计划表修改或重提时移除该明细行"
          }
        });
      }

      // 5. Freeze unified BusinessEntrySubmissionSnapshots (header + lines)
      if (this.businessEntry) {
        const headerTarget = {
          projectId: plan.projectId,
          entityType: "payment_plan",
          entityId: plan.id
        };
        const prevHeaderSnap = await tx.businessEntrySubmissionSnapshot.findFirst({
          where: { ...headerTarget, sceneKey: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY },
          orderBy: { revision: "desc" },
          select: { revision: true }
        });
        await this.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
          sceneKey: PAYMENT_PLAN_HEADER_ENTRY_SCENE_KEY,
          definitionVersion: 1,
          target: headerTarget,
          expectedRevision: prevHeaderSnap?.revision ?? 0,
          values: {
            title: plan.title,
            periodType: plan.periodType,
            periodStartDate: plan.periodStartDate,
            periodEndDate: plan.periodEndDate,
            ...(plan.remark ? { remark: plan.remark } : {})
          }
        });

        for (const item of plan.items) {
          const lineTarget = {
            projectId: plan.projectId,
            entityType: "payment_plan_item",
            entityId: item.id
          };
          const prevLineSnap = await tx.businessEntrySubmissionSnapshot.findFirst({
            where: { ...lineTarget, sceneKey: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY },
            orderBy: { revision: "desc" },
            select: { revision: true }
          });
          await this.businessEntry.freezeSubmissionSnapshotInTransaction(tx, actorUserId, {
            sceneKey: PAYMENT_PLAN_LINE_ENTRY_SCENE_KEY,
            definitionVersion: 1,
            target: lineTarget,
            expectedRevision: prevLineSnap?.revision ?? 0,
            values: {
              paymentSubjectType: item.paymentSubjectType,
              sourceType: item.sourceType as
              | "settlement"
              | "signed_settlement"
              | "contract_advance"
              | "contract_due",
              ...(item.plannedPayerAccountScopeKey
                ? { plannedPayerAccountScopeKey: item.plannedPayerAccountScopeKey }
                : {}),
              requestedAmountYuan: centsToYuanDecimalString(item.requestedAmountCents),
              ...(item.paymentMatter ? { paymentMatter: item.paymentMatter } : {}),
              ...(item.amountCalculationExplanation
                ? { amountCalculationExplanation: item.amountCalculationExplanation }
                : {}),
              ...(item.remark ? { remark: item.remark } : {})
            }
          });
        }
      }

      // 6. Create single parent ApprovalInstance
      const instance = await tx.approvalInstance.create({
        data: {
          flowType: PAYMENT_PLAN_APPROVAL_FLOW_TYPE,
          businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
          businessId: plan.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });

      await tx.paymentPlan.update({
        where: { id: plan.id },
        data: {
          status: "in_approval",
          currentApprovalInstanceId: instance.id,
          submissionCount: plan.submissionCount + 1,
          submittedByUserId: actorUserId,
          submittedAt: now
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.submit",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: plan.id,
        metadata: {
          code: plan.code,
          projectId: plan.projectId,
          approvalInstanceId: instance.id,
          submissionCount: plan.submissionCount + 1,
          nodeCount: frozenNodes.length,
          boundPaymentRequestIds,
          abandonedDraftIds: orphanDraftIds,
          advanceWarnings: preparedLines
            .filter((p) => p.advanceWarning)
            .map((p) => ({ lineNo: p.item.lineNo, ...p.advanceWarning }))
        }
      });

      let noticeQueued = false;
      if (this.transitionNotices) {
        noticeQueued = await this.transitionNotices.queue(tx, instance.id, actorUserId, false);
      }

      return {
        noticeQueued
      };
    });

    if (submittedInfo.noticeQueued) {
      void this.transitionNotices?.afterCommit();
    }

    return this.detail(planId, null, actorUserId);
  }

  async withdraw(
    planId: string,
    input: WithdrawPaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const plan = await tx.paymentPlan.findUnique({
        where: { id: planId },
        include: { items: true }
      });
      if (!plan) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }

      const effectiveRoleKeys = await this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        plan.projectId
      );
      if (!canPerform("payment_plan.withdraw", effectiveRoleKeys)) {
        throw new ForbiddenException("当前账号无权撤回该项目资金计划表");
      }
      if (plan.status !== "in_approval") {
        throw new ConflictException("只有审批中的项目资金计划表可以撤回");
      }

      const instance = await this.lockActiveApprovalInstance(tx, plan.id, plan.currentApprovalInstanceId);
      const submitterId = plan.submittedByUserId ?? instance.applicantUserId ?? plan.createdByUserId;
      if (submitterId !== actorUserId) {
        throw new ForbiddenException("只有本计划表的提交人可以撤回审批");
      }

      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);

      const withdrawReason = optionalTrimmed(input?.reason) ?? "申请人主动撤回";
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "withdrawn" }
      });
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "withdraw",
          actorUserId,
          comment: withdrawReason
        }
      });

      // Release child PaymentRequest capacity & unbind so items can be freely edited/deleted
      await this.releaseChildPaymentRequestsToDraft(tx, plan.items);

      await tx.paymentPlan.update({
        where: { id: plan.id },
        data: { status: "draft" }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.withdraw",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: plan.id,
        metadata: {
          code: plan.code,
          approvalInstanceId: instance.id,
          reason: withdrawReason
        }
      });
    });

    return this.detail(planId, null, actorUserId);
  }

  async approve(
    planId: string,
    input: ApprovePaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    const commitOutcome = await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const plan = await tx.paymentPlan.findUnique({
        where: { id: planId },
        include: {
          project: { select: { id: true, name: true, contractingMode: true } },
          items: { orderBy: { lineNo: "asc" } }
        }
      });
      if (!plan) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }
      if (plan.status !== "in_approval") {
        throw new ConflictException("当前项目资金计划表不在审批中，不能签批");
      }

      const instance = await this.lockActiveApprovalInstance(tx, plan.id, plan.currentApprovalInstanceId);
      if (
        input.expectedApprovalInstanceId &&
        input.expectedApprovalInstanceId !== instance.id
      ) {
        throw new ConflictException("审批轮次已变化，请刷新页面后重新审批");
      }

      const nodes = this.parseFrozenNodes(instance.frozenNodes);
      const match = await this.resolvePendingApprovalDuty(
        tx,
        plan.projectId,
        nodes,
        instance.currentNodeIndex,
        actorUserId
      );
      if (!match) {
        throw new ForbiddenException("当前账号没有该资金计划表的待办审批职责，或您已完成本岗位签批");
      }

      // Self-review check: applicant reviewing their own node MUST provide reason + password
      const selfReview = await confirmApprovalSelfReview({
        applicantUserId: instance.applicantUserId,
        actorUserId,
        actorRoleKeys: match.actorEffectiveRoleKeys,
        approvedRoleKey: match.identity.approvedRoleKey,
        representedUserId: match.identity.representedUserId,
        viaAssignment: match.identity.viaAssignment,
        selfReviewReason: input.selfReviewReason,
        confirmationPassword: input.confirmationPassword,
        confirmPassword: (password) => this.auth.confirmPassword(actorUserId, password)
      });

      // Freeze handwritten signature snapshot
      const signature = await snapshotApprovalSignature(tx, actorUserId, { required: true });

      const updatedNodes = nodes.map((node, idx) => {
        if (idx !== match.nodeIndex) return node;
        const approvedRoles = Array.isArray(node.approvedRoleKeys)
          ? [...node.approvedRoleKeys]
          : [];
        if (!approvedRoles.includes(match.identity.approvedRoleKey)) {
          approvedRoles.push(match.identity.approvedRoleKey);
        }
        return { ...node, approvedRoleKeys: approvedRoles };
      });

      const allComplete = updatedNodes.every((node) =>
        isApprovalDutyComplete(node as unknown as Record<string, unknown>)
      );

      let approvedBalanceSnapshot: unknown = null;
      const ourCompanyPaymentIds: string[] = [];

      if (allComplete) {
        // Final mandatory node: lock all contract/affiliate rows in same deterministic ascending order
        // and re-verify capacity for EVERY line (excluding this plan's own approval_pending requests).
        await this.lockPlanItemCapacityTargets(tx, plan.projectId, plan.items);
        await this.validateAndPrepareSubmissionLines(
          tx,
          plan.project,
          plan.items,
          actorUserId,
          { excludePlanPendingRequests: true, phaseLabel: "终审" }
        );

        approvedBalanceSnapshot = await this.balanceService.captureInternalAuditBalanceSnapshot(
          tx,
          {
            projectId: plan.projectId,
            actorUserId,
            contractingMode: plan.project.contractingMode,
            excludePlanId: plan.id
          }
        );
      }

      const logPayload = await withApprovalIdentity(
        tx,
        {
          approvalInstanceId: instance.id,
          action: "approve",
          actorUserId,
          approvedRoleKey: match.identity.approvedRoleKey,
          representedUserId: match.identity.representedUserId,
          comment: optionalTrimmed(input.comment),
          signatureFileIdSnapshot: signature.fileId,
          signatureSha256Snapshot: signature.sha256,
          signatureVersionIdSnapshot: signature.versionId,
          metadata: {
            paymentPlanId: plan.id,
            paymentPlanNodeIndex: match.nodeIndex,
            ...selfReview.metadata
          }
        },
        signature
      );

      const actionLog = await tx.approvalActionLog.create({ data: logPayload });

      const parallel = isParallelApprovalRound(updatedNodes);
      const nextNodeIndex = allComplete
        ? Math.max(0, updatedNodes.length - 1)
        : parallel
          ? activeApprovalNodeIndexes(updatedNodes, instance.currentNodeIndex)[0] ?? Math.max(0, updatedNodes.length - 1)
          : instance.currentNodeIndex + 1;

      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: {
          frozenNodes: updatedNodes as unknown as Prisma.InputJsonValue,
          currentNodeIndex: nextNodeIndex,
          ...(allComplete ? { status: "approved" } : {})
        }
      });

      if (allComplete) {
        const now = new Date();
        await tx.paymentPlan.update({
          where: { id: plan.id },
          data: {
            status: "approved",
            approvedAt: now
          }
        });

        // Atomically advance ALL bound child PaymentRequests to approved_pending_payment
        for (const item of plan.items) {
          if (!item.paymentRequestId) {
            throw new ConflictException(`第 ${item.lineNo} 行缺少正式付款申请绑定，无法终审通过`);
          }
          await tx.paymentRequest.update({
            where: { id: item.paymentRequestId },
            data: {
              status: "approved_pending_payment",
              approvedAmountCents: item.requestedAmountCents
            }
          });
          if (item.paymentSubjectType === "our_company") {
            ourCompanyPaymentIds.push(item.paymentRequestId);
          }
        }

        // Queue cashier/public-cash disbursement notifications ONLY for our_company child PaymentRequests
        for (const paymentId of ourCompanyPaymentIds) {
          try {
            await queueApprovedRegisteredPaymentNotifications(
              tx,
              paymentId,
              instance.id,
              actionLog
            );
          } catch (error) {
            this.logger.warn(
              `计划子单 ${paymentId} 生成出纳办理通知失败（不阻断终审）: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.approve",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: plan.id,
        metadata: {
          code: plan.code,
          approvalInstanceId: instance.id,
          nodeIndex: match.nodeIndex,
          approvedRoleKey: match.identity.approvedRoleKey,
          representedUserId: match.identity.representedUserId,
          flowCompleted: allComplete,
          ...selfReview.metadata,
          ...(allComplete && approvedBalanceSnapshot
            ? { balanceSnapshot: approvedBalanceSnapshot }
            : {})
        }
      });

      let noticeQueued = false;
      if (!allComplete && !parallel && updatedNodes[nextNodeIndex] && this.transitionNotices) {
        noticeQueued = await this.transitionNotices.queue(tx, instance.id, actorUserId, false);
      }

      return {
        flowCompleted: allComplete,
        approvalInstanceId: instance.id,
        ourCompanyPaymentIds,
        noticeQueued
      };
    });

    if (commitOutcome.noticeQueued) {
      void this.transitionNotices?.afterCommit();
    }

    if (commitOutcome.flowCompleted) {
      if (this.registeredNotifications) {
        for (const paymentId of commitOutcome.ourCompanyPaymentIds) {
          try {
            await this.registeredNotifications.dispatchQueued(paymentId);
          } catch (error) {
            this.logger.warn(
              `计划子单 ${paymentId} 发送出纳通知失败: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }
      if (this.approvalForms) {
        try {
          await this.approvalForms.generateForInstance(
            commitOutcome.approvalInstanceId,
            actorUserId
          );
        } catch (error) {
          this.logger.warn(
            `项目资金计划 ${planId} 汇总 PDF 自动归档失败: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
    }

    return this.detail(planId, null, actorUserId);
  }

  async reject(
    planId: string,
    input: RejectPaymentPlanDto,
    actorUserId: string
  ): Promise<PaymentPlanDetailResponse> {
    const reason = optionalTrimmed(input.reason);
    if (!reason) {
      throw new BadRequestException("请填写驳回原因");
    }

    const rejectedInfo = await this.prisma.$transaction(async (tx) => {
      await this.lockPaymentPlanForUpdate(tx, planId);
      const plan = await tx.paymentPlan.findUnique({
        where: { id: planId },
        include: {
          project: { select: { name: true } },
          items: true
        }
      });
      if (!plan) {
        throw new NotFoundException("未找到对应的项目资金计划表");
      }
      if (plan.status !== "in_approval") {
        throw new ConflictException("当前项目资金计划表不在审批中，不能驳回");
      }

      const instance = await this.lockActiveApprovalInstance(tx, plan.id, plan.currentApprovalInstanceId);
      if (
        input.expectedApprovalInstanceId &&
        input.expectedApprovalInstanceId !== instance.id
      ) {
        throw new ConflictException("审批轮次已变化，请刷新页面后重新操作");
      }

      const nodes = this.parseFrozenNodes(instance.frozenNodes);
      const match = await this.resolvePendingApprovalDuty(
        tx,
        plan.projectId,
        nodes,
        instance.currentNodeIndex,
        actorUserId
      );
      if (!match) {
        throw new ForbiddenException("当前账号没有该资金计划表的待办审批职责，不能驳回");
      }

      const requestedAction = input.decision ?? input.mode ?? "reject";
      const isReturnToPrevious =
        requestedAction === "return_to_previous" || requestedAction === "reject_previous";

      if (isReturnToPrevious) {
        if (isParallelApprovalRound(nodes)) {
          throw new BadRequestException("并联审批只能退回原申请人修改");
        }
        if (match.nodeIndex === 0) {
          throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
        }
        const previousNodeIndex = match.nodeIndex - 1;
        const nextNodes = nodes.map((node, idx) =>
          idx === previousNodeIndex || idx === match.nodeIndex
            ? { ...node, approvedRoleKeys: [] }
            : node
        );
        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: {
            currentNodeIndex: previousNodeIndex,
            frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
            status: "in_progress"
          }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "return_to_previous",
            actorUserId,
            approvedRoleKey: match.identity.approvedRoleKey,
            representedUserId: match.identity.representedUserId,
            comment: reason,
            metadata: {
              paymentPlanId: plan.id,
              paymentPlanNodeIndex: match.nodeIndex,
              returnToNodeIndex: previousNodeIndex
            }
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "payment_plan.return_to_previous",
          businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
          businessId: plan.id,
          metadata: {
            code: plan.code,
            approvalInstanceId: instance.id,
            fromNodeIndex: match.nodeIndex,
            toNodeIndex: previousNodeIndex,
            approvedRoleKey: match.identity.approvedRoleKey,
            reason
          }
        });
        let noticeQueued = false;
        if (this.transitionNotices) {
          noticeQueued = await this.transitionNotices.queue(tx, instance.id, actorUserId, false);
        }
        return {
          kind: "return_to_previous" as const,
          noticeQueued
        };
      }

      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "rejected" }
      });

      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "reject",
          actorUserId,
          approvedRoleKey: match.identity.approvedRoleKey,
          representedUserId: match.identity.representedUserId,
          comment: reason,
          metadata: {
            paymentPlanId: plan.id,
            paymentPlanNodeIndex: match.nodeIndex
          }
        }
      });

      await this.releaseChildPaymentRequestsToDraft(tx, plan.items);

      await tx.paymentPlan.update({
        where: { id: plan.id },
        data: { status: "rejected" }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment_plan.reject",
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: plan.id,
        metadata: {
          code: plan.code,
          approvalInstanceId: instance.id,
          approvedRoleKey: match.identity.approvedRoleKey,
          reason
        }
      });

      let noticeQueued = false;
      if (this.transitionNotices) {
        noticeQueued = await this.transitionNotices.queue(tx, instance.id, actorUserId, true);
      }

      const applicant = !this.transitionNotices
        ? await tx.user.findUnique({
            where: { id: instance.applicantUserId },
            select: { id: true, name: true, phone: true }
          })
        : null;

      return {
        kind: "reject" as const,
        planCode: plan.code,
        planTitle: plan.title,
        projectName: plan.project.name,
        applicant,
        noticeQueued
      };
    });

    if (rejectedInfo.kind === "return_to_previous") {
      if (rejectedInfo.noticeQueued) {
        void this.transitionNotices?.afterCommit();
      }
      return this.detail(planId, null, actorUserId);
    }

    if (this.transitionNotices) {
      if (rejectedInfo.noticeQueued) {
        void this.transitionNotices.afterCommit();
      }
      return this.detail(planId, null, actorUserId);
    }

    // Fallback immediate rejection SMS for isolated tests without ApprovalTransitionNotificationService
    if (this.sms && rejectedInfo.applicant?.phone) {
      try {
        await this.sms.sendDutyIntent(
          rejectedInfo.applicant.phone,
          {
            businessLabel: "项目资金计划表已驳回",
            dutyName: "退回修改",
            businessCode: rejectedInfo.planCode,
            scopeName: rejectedInfo.projectName,
            initiatorName: rejectedInfo.applicant.name,
            subject: rejectedInfo.planTitle,
            participants: [],
            amountText: "",
            targetPath: `/项目资金计划/${encodeURIComponent(planId)}`,
            smsRoute: { domain: "payment", kind: "rejected" }
          }
        );
      } catch (error) {
        this.logger.warn(
          `项目资金计划 ${planId} 驳回短信发送失败: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    return this.detail(planId, null, actorUserId);
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  private async lockPaymentPlanForUpdate(tx: Prisma.TransactionClient, planId: string) {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentPlan" WHERE "id" = ${planId} FOR UPDATE`);
    }
  }

  private async lockActiveApprovalInstance(
    tx: Prisma.TransactionClient,
    planId: string,
    currentApprovalInstanceId: string | null
  ) {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "ApprovalInstance"
        WHERE "businessType" = ${PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE}
          AND "businessId" = ${planId}
          AND "flowType" = ${PAYMENT_PLAN_APPROVAL_FLOW_TYPE}
          AND "status" = 'in_progress'
        FOR UPDATE
      `);
    }
    const instance = await tx.approvalInstance.findFirst({
      where: {
        ...(currentApprovalInstanceId ? { id: currentApprovalInstanceId } : {}),
        businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
        businessId: planId,
        flowType: PAYMENT_PLAN_APPROVAL_FLOW_TYPE,
        status: "in_progress"
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!instance) {
      throw new ConflictException("未找到进行中的资金计划审批轮次，请刷新后重试");
    }
    return instance;
  }

  private parseFrozenNodes(raw: unknown): PaymentPlanFrozenApprovalNode[] {
    if (!isParallelApprovalRound(raw) && !isSerialApprovalRound(raw)) {
      throw new ConflictException("该资金计划的审批流程设置异常，请联系管理员调整");
    }
    return raw as unknown as PaymentPlanFrozenApprovalNode[];
  }

  private async releaseChildPaymentRequestsToDraft(
    tx: Prisma.TransactionClient,
    items: readonly PaymentPlanItem[]
  ) {
    const boundIds = items
      .map((item) => item.paymentRequestId)
      .filter((id): id is string => Boolean(id));

    for (const item of items) {
      if (item.paymentRequestId) {
        await tx.paymentPlanItem.update({
          where: { id: item.id },
          data: {
            lastPaymentRequestId: item.paymentRequestId,
            paymentRequestId: null
          }
        });
      }
    }

    if (boundIds.length > 0) {
      await tx.paymentRequest.updateMany({
        where: {
          id: { in: boundIds },
          status: "approval_pending"
        },
        data: { status: "draft" }
      });
    }
  }

  private async lockPlanItemCapacityTargets(
    tx: Prisma.TransactionClient,
    projectId: string,
    items: readonly PaymentPlanItem[]
  ) {
    const allContractIds = [
      ...new Set(
        items
          .filter((i) => Boolean(i.contractId))
          .map((i) => i.contractId!)
      )
    ].sort((a, b) => a.localeCompare(b));

    for (const contractId of allContractIds) {
      await lockContractPaymentCapacityRows(tx, contractId);
      await lockContractAdvancePaymentRows(tx, contractId);
    }

    const affiliateLedgerIds = [
      ...new Set(
        items
          .filter((i) => i.paymentSubjectType === "affiliate" && i.affiliateContractLedgerId)
          .map((i) => i.affiliateContractLedgerId!)
      )
    ].sort((a, b) => a.localeCompare(b));

    for (const ledgerId of affiliateLedgerIds) {
      await lockAffiliateContractPaymentCapacityRows(tx, projectId, ledgerId);
    }
  }

  private async normalizeAndValidateItems(
    tx: Prisma.TransactionClient,
    project: { id: string; contractingMode: string },
    rawItems: readonly PaymentPlanItemInput[],
    requireNonEmpty: boolean
  ): Promise<NormalizedPlanItemWrite[]> {
    if (requireNonEmpty && rawItems.length === 0) {
      throw new BadRequestException("请至少添加一条付款明细");
    }

    const hideAffiliate = project.contractingMode === "self_operated";
    const payerAccounts = await this.balanceService.listActivePayerAccounts(tx);
    const payerAccountByScope = new Map(payerAccounts.map((a) => [a.scopeKey, a]));

    const contractIds = [
      ...new Set(
        rawItems
          .filter((i) => Boolean(i.contractId))
          .map((i) => i.contractId!)
      )
    ];
    const affiliateLedgerIds = [
      ...new Set(
        rawItems
          .filter((i) => i.paymentSubjectType === "affiliate" && i.affiliateContractLedgerId)
          .map((i) => i.affiliateContractLedgerId!)
      )
    ];

    const [contracts, versions, affiliateFacts, takeoverRootDraftByContractId] = await Promise.all([
      contractIds.length > 0
        ? tx.contract.findMany({
            where: { id: { in: contractIds }, projectId: project.id, voidedAt: null },
            select: { id: true, name: true, contractTypeKey: true, counterparty: true }
          })
        : Promise.resolve([]),
      contractIds.length > 0
        ? tx.contractVersion.findMany({
            where: { contractId: { in: contractIds }, status: "effective" },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
            select: {
              id: true,
              contractId: true,
              status: true,
              signingSubjectType: true,
              companyEntityIdSnapshot: true,
              draftData: true
            }
          })
        : Promise.resolve([]),
      affiliateLedgerIds.length > 0
        ? tx.projectAffiliateContractFact.findMany({
            where: {
              projectId: project.id,
              ledgerId: { in: affiliateLedgerIds },
              status: "confirmed",
              voidedAt: null,
              entryKind: "original"
            }
          })
        : Promise.resolve([]),
      contractIds.length > 0
        ? loadTakeoverRootDraftDataByContractIds(tx, contractIds)
        : Promise.resolve(new Map<string, unknown>())
    ]);

    const contractById = new Map(contracts.map((c) => [c.id, c]));
    const latestVersionByContractId = new Map<string, (typeof versions)[number]>();
    for (const v of versions) {
      if (!latestVersionByContractId.has(v.contractId)) {
        latestVersionByContractId.set(v.contractId, v);
      }
    }
    const affiliateFactByLedgerId = new Map(affiliateFacts.map((f) => [f.ledgerId, f]));

    const normalized: NormalizedPlanItemWrite[] = [];

    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const lineNo = idx + 1;
      const item = rawItems[idx];

      if (item.paymentSubjectType === "affiliate" && hideAffiliate) {
        throw new BadRequestException(`第 ${lineNo} 行：自营项目不包含施工企业（表外）付款板块`);
      }

      if (
        item.paymentSubjectType === "affiliate" &&
        item.sourceType === "contract_advance"
      ) {
        throw new BadRequestException(`第 ${lineNo} 行：表外施工企业合同严禁新增合同预付款`);
      }

      if (!isAllowedPaymentPlanSourceType(item.paymentSubjectType, item.sourceType)) {
        throw new BadRequestException(
          `第 ${lineNo} 行：所选付款板块与付款来源类型不匹配，请重新选择`
        );
      }

      const amountCents = parseMoneyCentsInput(
        item.requestedAmountCents,
        "本期拟付金额",
        `第 ${lineNo} 行：本期拟付金额必须大于 0，请填写有效金额（元）`
      );
      if (amountCents <= 0n) {
        throw new BadRequestException(`第 ${lineNo} 行：本期拟付金额必须大于 0`);
      }

      const paymentMatter = optionalTrimmed(item.paymentMatter);
      const amountCalculationExplanation = optionalTrimmed(item.amountCalculationExplanation);
      if (SOURCES_REQUIRING_MATTER_AND_EXPLANATION.has(item.sourceType)) {
        if (!paymentMatter || !amountCalculationExplanation) {
          throw new BadRequestException(
            `第 ${lineNo} 行：按合同直接付款、合同预付款及表外通用直接付款必须填写付款事由与金额计算说明`
          );
        }
      } else if ((paymentMatter === null) !== (amountCalculationExplanation === null)) {
        throw new BadRequestException(
          `第 ${lineNo} 行：付款事由与金额计算说明必须同时填写或同时留空`
        );
      }

      if (item.paymentSubjectType === "our_company") {
        const contractId = optionalTrimmed(item.contractId);
        if (!contractId) {
          throw new BadRequestException(`第 ${lineNo} 行：表内付款明细必须选择关联合同`);
        }
        const contract = contractById.get(contractId);
        const version = latestVersionByContractId.get(contractId);
        if (!contract || !version) {
          throw new BadRequestException(`第 ${lineNo} 行：所选表内合同不存在、已作废或尚未归档生效`);
        }
        const takeoverRootDraftData = takeoverRootDraftByContractId.get(contract.id);
        assertContractNotUpward(
          version,
          takeoverRootDraftData,
          `第 ${lineNo} 行（${contract.name}）：对上合同不支持纳入项目资金计划付款`
        );
        if (
          isBridgedChangeSupplementCarrier(contract, {
            draftData: version.draftData,
            status: version.status
          })
        ) {
          throw new BadRequestException(
            `第 ${lineNo} 行（${contract.name}）：该补充协议已并入原合同，不支持单独纳入项目资金计划付款`
          );
        }
        if (
          resolveDownstreamPaymentSubject({
            contract,
            version,
            takeoverRootDraftData
          }) !== "our_company"
        ) {
          throw new BadRequestException(`第 ${lineNo} 行：所选表内合同不存在、已作废或尚未归档生效`);
        }

        const scopeKey = optionalTrimmed(item.plannedPayerAccountScopeKey);
        if (!scopeKey) {
          throw new BadRequestException(`第 ${lineNo} 行：表内付款明细必须选择拟出款账户`);
        }
        const accountOption = payerAccountByScope.get(scopeKey);
        if (!accountOption || !accountOption.active) {
          throw new BadRequestException(`第 ${lineNo} 行：所选拟出款账户不存在或已停用`);
        }

        normalized.push({
          lineNo,
          paymentSubjectType: "our_company",
          sourceType: item.sourceType,
          contractId: contract.id,
          contractVersionId: optionalTrimmed(item.contractVersionId) ?? version.id,
          affiliateContractLedgerId: null,
          affiliateContractFactId: null,
          settlementId: item.sourceType === "settlement" ? optionalTrimmed(item.settlementId) : null,
          signedSettlementId:
            item.sourceType === "signed_settlement"
              ? optionalTrimmed(item.signedSettlementId)
              : null,
          affiliateSettlementFactId: null,
          contractTypeKeySnapshot: contract.contractTypeKey ?? "other",
          contractNameSnapshot: contract.name,
          payeeNameSnapshot: contract.counterparty,
          plannedPayerAccountScopeKey: accountOption.scopeKey,
          plannedPayerAccountNameSnapshot: accountOption.name,
          requestedAmountCents: amountCents,
          paymentMatter,
          amountCalculationExplanation,
          remark: optionalTrimmed(item.remark)
        });
      } else {
        if (optionalTrimmed(item.plannedPayerAccountScopeKey)) {
          throw new BadRequestException(`第 ${lineNo} 行：表外施工企业付款不得指定我方拟出款账户`);
        }

        const systemContractId = optionalTrimmed(item.contractId);
        const ledgerId = optionalTrimmed(item.affiliateContractLedgerId);

        if (systemContractId && ledgerId) {
          throw new BadRequestException(`第 ${lineNo} 行：表外付款明细不能同时指定主合同与台账表外合同`);
        }

        if (systemContractId) {
          if (!["signed_settlement", "settlement", "contract_due"].includes(item.sourceType)) {
            throw new BadRequestException(
              `第 ${lineNo} 行：表外正式合同仅支持已签结算、结算付款或按合同直接付款`
            );
          }
          const contract = contractById.get(systemContractId);
          const version = latestVersionByContractId.get(systemContractId);
          if (!contract || !version) {
            throw new BadRequestException(`第 ${lineNo} 行：所选表外合同不存在、已作废或尚未归档生效`);
          }
          const takeoverRootDraftData = takeoverRootDraftByContractId.get(contract.id);
          assertContractNotUpward(
            version,
            takeoverRootDraftData,
            `第 ${lineNo} 行（${contract.name}）：对上合同不支持纳入项目资金计划付款`
          );
          if (
            isBridgedChangeSupplementCarrier(contract, {
              draftData: version.draftData,
              status: version.status
            })
          ) {
            throw new BadRequestException(
              `第 ${lineNo} 行（${contract.name}）：该补充协议已并入原合同，不支持单独纳入项目资金计划付款`
            );
          }
          if (
            resolveDownstreamPaymentSubject({
              contract,
              version,
              takeoverRootDraftData
            }) !== "affiliate"
          ) {
            throw new BadRequestException(`第 ${lineNo} 行：所选表外合同不存在、已作废或尚未归档生效`);
          }
          normalized.push({
            lineNo,
            paymentSubjectType: "affiliate",
            sourceType: item.sourceType,
            contractId: contract.id,
            contractVersionId: optionalTrimmed(item.contractVersionId) ?? version.id,
            affiliateContractLedgerId: null,
            affiliateContractFactId: null,
            settlementId: item.sourceType === "settlement" ? optionalTrimmed(item.settlementId) : null,
            signedSettlementId:
              item.sourceType === "signed_settlement"
                ? optionalTrimmed(item.signedSettlementId)
                : null,
            affiliateSettlementFactId: null,
            contractTypeKeySnapshot: contract.contractTypeKey ?? "other",
            contractNameSnapshot: contract.name,
            payeeNameSnapshot: contract.counterparty,
            plannedPayerAccountScopeKey: null,
            plannedPayerAccountNameSnapshot: null,
            requestedAmountCents: amountCents,
            paymentMatter,
            amountCalculationExplanation,
            remark: optionalTrimmed(item.remark)
          });
        } else {
          if (!ledgerId) {
            throw new BadRequestException(`第 ${lineNo} 行：表外付款明细必须选择已确认的表外合同`);
          }
          if (
            !["signed_settlement", "affiliate_settlement_fact", "affiliate_direct_payment"].includes(
              item.sourceType
            )
          ) {
            throw new BadRequestException(
              `第 ${lineNo} 行：表外台账合同的付款来源类型无效，请重新选择`
            );
          }
          const fact = affiliateFactByLedgerId.get(ledgerId);
          if (!fact) {
            throw new BadRequestException(`第 ${lineNo} 行：所选表外合同不存在或尚未确认生效`);
          }

          normalized.push({
            lineNo,
            paymentSubjectType: "affiliate",
            sourceType: item.sourceType,
            contractId: null,
            contractVersionId: null,
            affiliateContractLedgerId: fact.ledgerId,
            affiliateContractFactId: optionalTrimmed(item.affiliateContractFactId) ?? fact.id,
            settlementId: null,
            signedSettlementId:
              item.sourceType === "signed_settlement"
                ? optionalTrimmed(item.signedSettlementId)
                : null,
            affiliateSettlementFactId:
              item.sourceType === "affiliate_settlement_fact"
                ? optionalTrimmed(item.affiliateSettlementFactId)
                : null,
            contractTypeKeySnapshot: fact.contractType,
            contractNameSnapshot: fact.externalContractReference,
            payeeNameSnapshot: fact.counterpartyName,
            plannedPayerAccountScopeKey: null,
            plannedPayerAccountNameSnapshot: null,
            requestedAmountCents: amountCents,
            paymentMatter,
            amountCalculationExplanation,
            remark: optionalTrimmed(item.remark)
          });
        }
      }
    }

    return normalized;
  }

  private async validateAndPrepareSubmissionLines(
    tx: Prisma.TransactionClient,
    project: { id: string; contractingMode: string },
    items: readonly PaymentPlanItem[],
    actorUserId: string,
    options: { excludePlanPendingRequests: boolean; phaseLabel: string }
  ): Promise<
    Array<{
      item: PaymentPlanItem;
      paymentData: Omit<Prisma.PaymentRequestUncheckedCreateInput, "code" | "status">;
      advanceWarning?: { exceedsThreshold: boolean; cumulativeRatioBps: number | null; contractAmountCents: string | null };
    }>
  > {
    const payerAccounts = await this.balanceService.listActivePayerAccounts(tx);
    const activePayerScopes = new Set(payerAccounts.map((a) => a.scopeKey));
    const activeCompanies = await tx.companyEntity.findMany({
      where: { isActive: true },
      select: { id: true }
    });
    const activeCompanyIds = new Set(activeCompanies.map((c) => c.id));
    const itemContractIds = [
      ...new Set(items.map((i) => i.contractId).filter((id): id is string => Boolean(id)))
    ];
    const takeoverRootDraftByContractId =
      itemContractIds.length > 0
        ? await loadTakeoverRootDraftDataByContractIds(tx, itemContractIds)
        : new Map<string, unknown>();

    const planPendingRequestIds = options.excludePlanPendingRequests
      ? new Set(
          items
            .map((i) => i.paymentRequestId)
            .filter((id): id is string => Boolean(id))
        )
      : new Set<string>();

    // Aggregate requested amounts by contract / affiliate ledger across lines in this plan
    const systemContractAgg = new Map<string, { total: bigint; lineNos: number[] }>();
    const affiliateAggByLedger = new Map<string, { total: bigint; lineNos: number[] }>();
    for (const item of items) {
      if (item.contractId) {
        const key =
          item.sourceType === "settlement"
            ? `${item.contractId}:${item.sourceType}:${item.settlementId ?? ""}`
            : `${item.contractId}:${item.sourceType}`;
        const entry = systemContractAgg.get(key) ?? { total: 0n, lineNos: [] };
        entry.total += item.requestedAmountCents;
        entry.lineNos.push(item.lineNo);
        systemContractAgg.set(key, entry);
      } else if (item.paymentSubjectType === "affiliate" && item.affiliateContractLedgerId) {
        const entry = affiliateAggByLedger.get(item.affiliateContractLedgerId) ?? {
          total: 0n,
          lineNos: []
        };
        entry.total += item.requestedAmountCents;
        entry.lineNos.push(item.lineNo);
        affiliateAggByLedger.set(item.affiliateContractLedgerId, entry);
      }
    }

    const checkedContractGroups = new Set<string>();
    const checkedAffiliateLedgers = new Set<string>();
    const results: Array<{
      item: PaymentPlanItem;
      paymentData: Omit<Prisma.PaymentRequestUncheckedCreateInput, "code" | "status">;
      advanceWarning?: { exceedsThreshold: boolean; cumulativeRatioBps: number | null; contractAmountCents: string | null };
    }> = [];

    for (const item of items) {
      if (item.paymentSubjectType === "affiliate" && project.contractingMode === "self_operated") {
        throw new BadRequestException(
          `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）属于表外付款，自营项目不允许提交表外明细`
        );
      }
      if (item.paymentSubjectType === "affiliate" && item.sourceType === "contract_advance") {
        throw new BadRequestException(
          `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）表外合同严禁预付款`
        );
      }
      if (SOURCES_REQUIRING_MATTER_AND_EXPLANATION.has(item.sourceType)) {
        if (!item.paymentMatter?.trim() || !item.amountCalculationExplanation?.trim()) {
          throw new BadRequestException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）缺少必填的付款事由或金额计算说明`
          );
        }
      }

      if (item.contractId) {
        const isOurCompany = item.paymentSubjectType === "our_company";
        if (isOurCompany) {
          if (
            !item.plannedPayerAccountScopeKey ||
            !activePayerScopes.has(item.plannedPayerAccountScopeKey)
          ) {
            throw new ConflictException(
              `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）所选拟出款账户已停用或无效`
            );
          }
        } else if (item.plannedPayerAccountScopeKey) {
          throw new BadRequestException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）表外施工企业付款不得指定我方拟出款账户`
          );
        }

        const contract = await tx.contract.findUnique({
          where: { id: item.contractId },
          select: { id: true, projectId: true, name: true, contractTypeKey: true, voidedAt: true }
        });
        if (!contract || contract.projectId !== project.id || contract.voidedAt) {
          throw new ConflictException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）关联合同不存在或已作废`
          );
        }

        const version = await tx.contractVersion.findFirst({
          where: {
            contractId: contract.id,
            ...(item.contractVersionId ? { id: item.contractVersionId } : {}),
            status: "effective"
          },
          orderBy: { versionNo: "desc" }
        });
        if (!version) {
          throw new ConflictException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）合同版本尚未归档生效`
          );
        }
        const takeoverRootDraftData = takeoverRootDraftByContractId.get(contract.id);
        assertContractNotUpward(
          version,
          takeoverRootDraftData,
          `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）为对上合同，不支持纳入项目资金计划付款`
        );
        if (
          isBridgedChangeSupplementCarrier(contract, {
            draftData: version.draftData,
            status: version.status
          })
        ) {
          throw new BadRequestException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）为已并入原合同的补充协议，不支持单独纳入项目资金计划付款`
          );
        }
        const expectedSubject = isOurCompany ? "our_company" : "affiliate";
        if (
          resolveDownstreamPaymentSubject({
            contract,
            version,
            takeoverRootDraftData
          }) !== expectedSubject
        ) {
          throw new ConflictException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）合同版本尚未归档生效`
          );
        }
        if (
          isOurCompany &&
          version.companyEntityIdSnapshot &&
          !activeCompanyIds.has(version.companyEntityIdSnapshot)
        ) {
          throw new ConflictException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）签约我方公司已停用`
          );
        }

        await assertHistoricalTakeoverPaymentReady(
          { prisma: this.prisma, audit: this.audit, takeoverBalances: undefined },
          tx,
          {
            contractId: contract.id,
            contractVersionId: version.id,
            sourceType: item.sourceType as
              | "settlement"
              | "signed_settlement"
              | "contract_advance"
              | "contract_due",
            actorUserId
          }
        );

        const paymentTermsVersion = await tx.paymentTermsVersion.findFirst({
          where: { contractVersionId: version.id, status: "effective" },
          orderBy: { versionNo: "desc" }
        });
        if (!paymentTermsVersion) {
          throw new ConflictException(
            `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）缺少生效付款条款`
          );
        }

        const groupKey =
          item.sourceType === "settlement"
            ? `${contract.id}:${item.sourceType}:${item.settlementId ?? ""}`
            : `${contract.id}:${item.sourceType}`;
        const groupInfo = systemContractAgg.get(groupKey)!;
        const proposedGroupTotal = groupInfo.total;
        const linesTag =
          groupInfo.lineNos.length > 1
            ? `第 ${groupInfo.lineNos.join("、")} 行合并`
            : `第 ${item.lineNo} 行`;

        if (item.sourceType === "signed_settlement") {
          const basis = await loadSignedSettlementPaymentBasis(tx, contract.id, { lock: true });
          const ownExcluded = this.sumOwnPendingCentsForContract(
            tx,
            planPendingRequestIds,
            items,
            contract.id,
            "signed_settlement"
          );
          const effectiveRemaining =
            (basis.rawRemainingCents ?? basis.remainingCents) + ownExcluded;
          if (!checkedContractGroups.has(groupKey)) {
            checkedContractGroups.add(groupKey);
            if (proposedGroupTotal > effectiveRemaining) {
              throw new ConflictException(
                `${options.phaseLabel}失败：${linesTag}（${contract.name}）超过已签结算可付净余额（最多可付 ${formatMoneyCentsAsYuan(effectiveRemaining > 0n ? effectiveRemaining : 0n)} 元）`
              );
            }
          }
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              signedSettlementId: basis.latestConfirmed.id,
              signedSettlementConfirmationNo: basis.latestConfirmed.confirmationNo,
              signedSettlementConfirmedYuan: basis.latestConfirmed.amountYuan,
              signedSettlementContractConfirmedYuan: basis.confirmedContractYuan,
              signedSettlementOccupiedCents: basis.occupiedCents,
              signedSettlementBasisAt: new Date(),
              sourceType: "signed_settlement",
              paymentSubjectType: expectedSubject,
              contractId: contract.id,
              contractVersionId: version.id,
              paymentTermsVersionId: paymentTermsVersion.id,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        } else if (item.sourceType === "settlement") {
          if (!item.settlementId) {
            throw new BadRequestException(`第 ${item.lineNo} 行缺少结算标识`);
          }
          const settlement = await tx.settlement.findUnique({ where: { id: item.settlementId } });
          if (
            !settlement ||
            settlement.contractId !== contract.id ||
            !["effective", "partially_paid"].includes(settlement.status)
          ) {
            throw new ConflictException(
              `${options.phaseLabel}失败：第 ${item.lineNo} 行（${contract.name}）关联结算未生效或已结清`
            );
          }
          if (!checkedContractGroups.has(groupKey)) {
            checkedContractGroups.add(groupKey);
            const existingRequests = await tx.paymentRequest.findMany({
              where: {
                settlementId: settlement.id,
                status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] },
                ...(planPendingRequestIds.size > 0
                  ? { id: { notIn: [...planPendingRequestIds] } }
                  : {})
              }
            });
            const [proxyPaid, dueAllocated] = await Promise.all([
              sumProjectProxyPaymentCents(tx, settlement.id),
              sumContractDueAllocatedCentsForSettlement(tx, settlement.id)
            ]);
            const cap = calculateSettlementPaymentCapacityBigInt({
              payableAmountCents: settlement.payableAmountCents,
              actualPaidAmountCents: settlement.paidAmountCents,
              proxyPaidAmountCents: proxyPaid + dueAllocated,
              paymentRequests: existingRequests
            });
            if (proposedGroupTotal > cap.remainingCents) {
              throw new ConflictException(
                `${options.phaseLabel}失败：${linesTag}（${contract.name}）超过结算可付余额（最多可付 ${formatMoneyCentsAsYuan(cap.remainingCents > 0n ? cap.remainingCents : 0n)} 元）`
              );
            }
          }
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: settlement.id,
              sourceType: "settlement",
              paymentSubjectType: expectedSubject,
              contractId: contract.id,
              contractVersionId: version.id,
              paymentTermsVersionId: paymentTermsVersion.id,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        } else if (item.sourceType === "contract_advance") {
          let advanceWarning:
            | {
                exceedsThreshold: boolean;
                cumulativeRatioBps: number | null;
                contractAmountCents: string | null;
              }
            | undefined;
          if (!checkedContractGroups.has(groupKey)) {
            checkedContractGroups.add(groupKey);
            const netProposedAdvance =
              proposedGroupTotal -
              this.sumOwnPendingCentsForContract(
                tx,
                planPendingRequestIds,
                items,
                contract.id,
                "contract_advance"
              );
            try {
              const { warning } = await assertContractAdvanceTotalCapacity(tx, {
                contractId: contract.id,
                projectId: project.id,
                contractVersion: version,
                proposedAmountCents: netProposedAdvance > 0n ? netProposedAdvance : 0n
              });
              advanceWarning = {
                exceedsThreshold: warning.exceedsThreshold,
                cumulativeRatioBps: warning.cumulativeRatioBps,
                contractAmountCents: warning.contractAmountCents
              };
            } catch (error) {
              throw new ConflictException(
                `${options.phaseLabel}失败：${linesTag}（${contract.name}）${error instanceof Error ? error.message : "超过合同预付款上限"}`
              );
            }
          }
          results.push({
            item,
            advanceWarning,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              sourceType: "contract_advance",
              paymentSubjectType: "our_company",
              contractId: contract.id,
              contractVersionId: version.id,
              paymentTermsVersionId: paymentTermsVersion.id,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        } else {
          // contract_due
          const textAgreement = isConfirmedTextAgreementContract(contract, version);
          const stages = await tx.paymentTermsStage.findMany({
            where: { paymentTermsVersionId: paymentTermsVersion.id },
            orderBy: { id: "asc" },
            take: 1
          });
          const stage = !textAgreement && stages.length > 0 ? stages[0] : null;
          if (!checkedContractGroups.has(groupKey)) {
            checkedContractGroups.add(groupKey);
            const effectiveLimit = await readDirectPaymentContractLimit(tx, version, project.id);
            const netProposed =
              proposedGroupTotal -
              this.sumOwnPendingCentsForContract(
                tx,
                planPendingRequestIds,
                items,
                contract.id,
                "contract_due"
              );
            try {
              await assertDirectPaymentApplicationCapacity(
                tx,
                version,
                stage,
                netProposed > 0n ? netProposed : 0n,
                effectiveLimit
              );
            } catch (error) {
              throw new ConflictException(
                `${options.phaseLabel}失败：${linesTag}（${contract.name}）${error instanceof Error ? error.message : "超过按合同直接付款可付上限"}`
              );
            }
          }
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              sourceType: "contract_due",
              paymentSubjectType: expectedSubject,
              contractId: contract.id,
              contractVersionId: version.id,
              paymentTermsVersionId: paymentTermsVersion.id,
              paymentTermsStageId: stage?.id ?? null,
              ...(textAgreement && !stage ? { contractDueBasis: PAYMENT_TEXT_AGREEMENT_BASIS } : {}),
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        }
      } else {
        // Affiliate line
        const ledgerId = item.affiliateContractLedgerId!;
        const aggInfo = affiliateAggByLedger.get(ledgerId)!;
        const linesTag =
          aggInfo.lineNos.length > 1
            ? `第 ${aggInfo.lineNos.join("、")} 行合并`
            : `第 ${item.lineNo} 行`;

        const snapshot = await loadAffiliateContractPaymentCapacity(tx, {
          projectId: project.id,
          affiliateContractLedgerId: ledgerId
        });

        const ownExcluded = options.excludePlanPendingRequests
          ? items
              .filter(
                (i) =>
                  i.paymentSubjectType === "affiliate" &&
                  i.affiliateContractLedgerId === ledgerId &&
                  i.paymentRequestId &&
                  planPendingRequestIds.has(i.paymentRequestId)
              )
              .reduce((sum, i) => sum + i.requestedAmountCents, 0n)
          : 0n;

        const adjustedSnapshot = {
          ...snapshot,
          remainingSettlementPayableCents: snapshot.remainingSettlementPayableCents + ownExcluded,
          remainingDirectPaymentCents:
            snapshot.remainingDirectPaymentCents !== null
              ? snapshot.remainingDirectPaymentCents + ownExcluded
              : null
        };

        if (!checkedAffiliateLedgers.has(ledgerId)) {
          checkedAffiliateLedgers.add(ledgerId);
          try {
            if (item.sourceType === "affiliate_direct_payment") {
              assertAffiliateDirectPaymentCapacity(
                adjustedSnapshot,
                aggInfo.total,
                options.phaseLabel
              );
            } else {
              assertAffiliateSettlementPaymentCapacity(
                adjustedSnapshot,
                aggInfo.total,
                options.phaseLabel
              );
            }
          } catch (error) {
            throw new ConflictException(
              `${options.phaseLabel}失败：${linesTag}（${item.contractNameSnapshot}）${error instanceof Error ? error.message : "超过表外合同可付余额"}`
            );
          }
        }

        if (item.sourceType === "signed_settlement") {
          const latestSigned = snapshot.latestConfirmedSignedSettlement;
          if (!latestSigned) {
            throw new ConflictException(
              `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）缺少已确认表外已签结算`
            );
          }
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              signedSettlementId: latestSigned.id,
              signedSettlementConfirmationNo: latestSigned.confirmationNo,
              signedSettlementConfirmedYuan: latestSigned.amountYuan,
              signedSettlementContractConfirmedYuan: snapshot.confirmedSignedSettlementsYuan,
              signedSettlementOccupiedCents:
                snapshot.actualPaidCents +
                snapshot.proxyPaidCents +
                snapshot.outstandingPaymentRequestCents,
              signedSettlementBasisAt: new Date(),
              sourceType: "signed_settlement",
              paymentSubjectType: "affiliate",
              contractId: null,
              contractVersionId: null,
              paymentTermsVersionId: null,
              affiliateContractFactId: snapshot.originalFactId,
              affiliateContractLedgerId: snapshot.ledgerId,
              affiliateSettlementFactId: null,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        } else if (item.sourceType === "affiliate_settlement_fact") {
          const factId = item.affiliateSettlementFactId ?? snapshot.settlementFacts[0]?.settlementFactId;
          if (!factId) {
            throw new ConflictException(
              `${options.phaseLabel}失败：第 ${item.lineNo} 行（${item.contractNameSnapshot}）缺少已确认表外结算事实`
            );
          }
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              signedSettlementId: null,
              sourceType: "affiliate_settlement_fact",
              paymentSubjectType: "affiliate",
              contractId: null,
              contractVersionId: null,
              paymentTermsVersionId: null,
              affiliateContractFactId: snapshot.originalFactId,
              affiliateContractLedgerId: snapshot.ledgerId,
              affiliateSettlementFactId: factId,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        } else {
          results.push({
            item,
            paymentData: {
              projectId: project.id,
              settlementId: null,
              signedSettlementId: null,
              sourceType: "affiliate_direct_payment",
              paymentSubjectType: "affiliate",
              contractId: null,
              contractVersionId: null,
              paymentTermsVersionId: null,
              affiliateContractFactId: snapshot.originalFactId,
              affiliateContractLedgerId: snapshot.ledgerId,
              affiliateSettlementFactId: null,
              paymentMatter: item.paymentMatter,
              amountCalculationExplanation: item.amountCalculationExplanation,
              requestedAmountCents: item.requestedAmountCents
            }
          });
        }
      }
    }

    return results;
  }

  private sumOwnPendingCentsForContract(
    _tx: Prisma.TransactionClient,
    planPendingRequestIds: ReadonlySet<string>,
    items: readonly PaymentPlanItem[],
    contractId: string,
    sourceType?: string
  ): bigint {
    if (planPendingRequestIds.size === 0) return 0n;
    return items
      .filter(
        (i) =>
          i.contractId === contractId &&
          (sourceType === undefined || i.sourceType === sourceType) &&
          i.paymentRequestId &&
          planPendingRequestIds.has(i.paymentRequestId)
      )
      .reduce((sum, i) => sum + i.requestedAmountCents, 0n);
  }

  private canReuseDraftPaymentRequest(
    draft: PaymentRequest,
    next: Omit<Prisma.PaymentRequestUncheckedCreateInput, "code" | "status">
  ): boolean {
    return (
      draft.projectId === next.projectId &&
      draft.sourceType === (next.sourceType ?? "settlement") &&
      draft.paymentSubjectType === (next.paymentSubjectType ?? "our_company") &&
      (draft.contractId ?? null) === (next.contractId ?? null) &&
      (draft.contractVersionId ?? null) === (next.contractVersionId ?? null) &&
      (draft.paymentTermsVersionId ?? null) === (next.paymentTermsVersionId ?? null) &&
      (draft.paymentTermsStageId ?? null) === (next.paymentTermsStageId ?? null) &&
      (draft.settlementId ?? null) === (next.settlementId ?? null) &&
      (draft.signedSettlementId ?? null) === (next.signedSettlementId ?? null) &&
      (draft.affiliateContractFactId ?? null) === (next.affiliateContractFactId ?? null) &&
      (draft.affiliateContractLedgerId ?? null) === (next.affiliateContractLedgerId ?? null) &&
      (draft.affiliateSettlementFactId ?? null) === (next.affiliateSettlementFactId ?? null) &&
      (draft.contractDueBasis ?? null) === (next.contractDueBasis ?? null)
    );
  }

  private itemReuseMatchKey(item: {
    paymentSubjectType: string;
    sourceType: string;
    contractId: string | null;
    affiliateContractLedgerId: string | null;
  }): string {
    return `${item.paymentSubjectType}:${item.sourceType}:${item.contractId ?? ""}:${item.affiliateContractLedgerId ?? ""}`;
  }

  private computeTotals(items: readonly { paymentSubjectType: string; requestedAmountCents: bigint }[]) {
    let ourCompanyTotalCents = 0n;
    let affiliateTotalCents = 0n;
    for (const item of items) {
      if (item.paymentSubjectType === "our_company") {
        ourCompanyTotalCents += item.requestedAmountCents;
      } else {
        affiliateTotalCents += item.requestedAmountCents;
      }
    }
    return { ourCompanyTotalCents, affiliateTotalCents };
  }

  private async resolvePendingApprovalDuty(
    tx: Prisma.TransactionClient,
    projectId: string,
    nodes: readonly PaymentPlanFrozenApprovalNode[],
    currentNodeIndex: number,
    actorUserId: string
  ): Promise<{
    nodeIndex: number;
    actorEffectiveRoleKeys: RoleKey[];
    identity: NonNullable<ReturnType<typeof resolveApprovalReviewIdentity>>;
  } | null> {
    const actorRoleScopes = await loadActorRoleScopes(tx, actorUserId, projectId);
    const actorEffectiveRoleKeys = resolveEffectiveRoleKeys(
      actorRoleScopes.globalRoleKeys,
      actorRoleScopes.projectRoleKeys
    );

    const delegatorIds = await activeApprovalDelegatorIds(tx, actorUserId);
    const activeDelegators: Array<{
      userId: string;
      roleKeys: RoleKey[];
      roleScopes: ApprovalActorRoleScopes;
    }> = [];
    for (const delegatorId of delegatorIds) {
      const scopes = await loadActorRoleScopes(tx, delegatorId, projectId);
      activeDelegators.push({
        userId: delegatorId,
        roleKeys: resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys),
        roleScopes: scopes
      });
    }

    const activeIndexes = activeApprovalNodeIndexes(nodes, currentNodeIndex);
    for (const nodeIndex of activeIndexes) {
      const node = nodes[nodeIndex];
      const identity = resolveApprovalReviewIdentity({
        node: node as unknown as FrozenApprovalNode,
        actorUserId,
        actorRoleKeys: actorEffectiveRoleKeys,
        actorRoleScopes,
        activeDelegators
      });
      if (identity && canPerform("payment_plan.approve", [identity.approvedRoleKey])) {
        return { nodeIndex, actorEffectiveRoleKeys, identity };
      }
    }
    return null;
  }

  private toPlanSummary(
    plan: PaymentPlan,
    projectName: string,
    createdByUserName: string
  ): PaymentPlanSummary {
    return {
      id: plan.id,
      code: plan.code,
      projectId: plan.projectId,
      projectName,
      title: plan.title,
      periodType: plan.periodType as PaymentPlanPeriodType,
      periodStartDate: plan.periodStartDate,
      periodEndDate: plan.periodEndDate,
      status: plan.status as PaymentPlanStatus,
      ourCompanyTotalCents: plan.ourCompanyTotalCents.toString(),
      affiliateTotalCents: plan.affiliateTotalCents.toString(),
      itemCount: plan.itemCount,
      submissionCount: plan.submissionCount,
      createdByUserId: plan.createdByUserId,
      createdByUserName,
      submittedByUserId: plan.submittedByUserId,
      submittedAt: plan.submittedAt ? plan.submittedAt.toISOString() : null,
      approvedAt: plan.approvedAt ? plan.approvedAt.toISOString() : null,
      createdAt: plan.createdAt.toISOString(),
      updatedAt: plan.updatedAt.toISOString()
    };
  }

  private async buildDetailResponse(
    plan: PaymentPlan & {
      project: { id: string; name: string; contractingMode: string };
      items: Array<
        PaymentPlanItem & {
          paymentRequest: {
            id: string;
            code: string;
            status: string;
            paidAmountCents: bigint;
            remainingWithdrawnCents: bigint | null;
            remainingVoidedAt?: Date | null;
          } | null;
        }
      >;
    },
    actorUserId: string,
    effectiveRoleKeys: readonly RoleKey[]
  ): Promise<PaymentPlanDetailResponse> {
    const [creator, balancePreview, approvalInstance, retainedPdf] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: plan.createdByUserId },
        select: { name: true }
      }),
      this.balanceService.getBalancePreview({
        projectId: plan.projectId,
        actorUserId,
        effectiveRoleKeys,
        excludePlanId: plan.id,
        contractingMode: plan.project.contractingMode
      }),
      plan.currentApprovalInstanceId
        ? this.prisma.approvalInstance.findUnique({
            where: { id: plan.currentApprovalInstanceId }
          })
        : Promise.resolve(null),
      typeof this.prisma.pdfDocument?.findFirst === "function"
        ? this.prisma.pdfDocument.findFirst({
            where: {
              businessType: PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
              businessId: plan.id
            },
            orderBy: { createdAt: "desc" },
            select: { fileId: true }
          })
        : Promise.resolve(null)
    ]);

    const hideAffiliateSection = plan.project.contractingMode === "self_operated";
    const isEditable = isPaymentPlanEditableStatus(plan.status);

    // For editable plans (draft / rejected / withdrawn), detect historical items pointing to
    // upward contracts, bridged change supplement carriers, or voided/mismatched contracts so
    // detail reflects zero payable capacity and disables blind one-click submit.
    const ineligibleItemIds = new Set<string>();
    const detailContractIds = isEditable
      ? [
          ...new Set(
            plan.items.map((item) => item.contractId).filter((id): id is string => Boolean(id))
          )
        ]
      : [];
    if (
      detailContractIds.length > 0 &&
      typeof this.prisma.contract?.findMany === "function" &&
      typeof this.prisma.contractVersion?.findMany === "function"
    ) {
      const [detailContracts, detailVersions, detailTakeoverRoots] = await Promise.all([
        this.prisma.contract.findMany({
          where: { id: { in: detailContractIds } },
          select: { id: true, projectId: true, contractTypeKey: true, voidedAt: true }
        }),
        this.prisma.contractVersion.findMany({
          where: { contractId: { in: detailContractIds }, status: "effective" },
          orderBy: [{ contractId: "asc" }, { versionNo: "desc" }],
          select: {
            id: true,
            contractId: true,
            status: true,
            signingSubjectType: true,
            draftData: true
          }
        }),
        loadTakeoverRootDraftDataByContractIds(this.prisma, detailContractIds)
      ]);
      const contractById = new Map(detailContracts.map((c) => [c.id, c]));
      const versionById = new Map(detailVersions.map((v) => [v.id, v]));
      const latestVersionByContractId = new Map<string, (typeof detailVersions)[number]>();
      for (const v of detailVersions) {
        if (!latestVersionByContractId.has(v.contractId)) {
          latestVersionByContractId.set(v.contractId, v);
        }
      }
      for (const item of plan.items) {
        if (!item.contractId) continue;
        const contract = contractById.get(item.contractId);
        const version =
          (item.contractVersionId ? versionById.get(item.contractVersionId) : undefined) ??
          latestVersionByContractId.get(item.contractId);
        const rootDraft = detailTakeoverRoots.get(item.contractId);
        if (
          !contract ||
          contract.projectId !== plan.projectId ||
          contract.voidedAt !== null ||
          !version ||
          isUpwardContractVersion(version, rootDraft) ||
          isBridgedChangeSupplementCarrier(contract, {
            draftData: version.draftData,
            status: version.status
          }) ||
          resolveDownstreamPaymentSubject({
            contract,
            version,
            takeoverRootDraftData: rootDraft
          }) !== item.paymentSubjectType
        ) {
          ineligibleItemIds.add(item.id);
        }
      }
    }

    const maxPayableByItemId = await computePaymentPlanDetailMaxPayableMap(
      this.prisma,
      plan,
      ineligibleItemIds
    );

    const toItemDetail = (
      item: (typeof plan.items)[number]
    ): PaymentPlanItemDetail => ({
      id: item.id,
      lineNo: item.lineNo,
      paymentSubjectType: item.paymentSubjectType as PaymentPlanSubjectType,
      sourceType: item.sourceType as PaymentPlanSourceType,
      contractId: item.contractId,
      contractVersionId: item.contractVersionId,
      affiliateContractLedgerId: item.affiliateContractLedgerId,
      affiliateContractFactId: item.affiliateContractFactId,
      settlementId: item.settlementId,
      signedSettlementId: item.signedSettlementId,
      affiliateSettlementFactId: item.affiliateSettlementFactId,
      contractTypeKeySnapshot: item.contractTypeKeySnapshot,
      contractNameSnapshot: item.contractNameSnapshot,
      payeeNameSnapshot: item.payeeNameSnapshot,
      plannedPayerAccountScopeKey: item.plannedPayerAccountScopeKey,
      plannedPayerAccountNameSnapshot: item.plannedPayerAccountNameSnapshot,
      requestedAmountCents: item.requestedAmountCents.toString(),
      paymentMatter: item.paymentMatter,
      amountCalculationExplanation: item.amountCalculationExplanation,
      remark: item.remark,
      paymentRequestId: item.paymentRequestId,
      paymentRequestCode: item.paymentRequest?.code ?? null,
      paymentRequestStatus: (item.paymentRequest?.status ?? null) as PaymentRequestStatus | null,
      paidAmountCents: item.paymentRequest ? item.paymentRequest.paidAmountCents.toString() : null,
      remainingWithdrawnCents:
        item.paymentRequest?.remainingWithdrawnCents != null
          ? item.paymentRequest.remainingWithdrawnCents.toString()
          : null,
      remainingVoidedAt: item.paymentRequest?.remainingVoidedAt
        ? item.paymentRequest.remainingVoidedAt.toISOString()
        : null,
      lastPaymentRequestId: item.lastPaymentRequestId,
      maxPayableCents: maxPayableByItemId.get(item.id) ?? null
    });

    const ourCompanyItems = plan.items
      .filter((i) => i.paymentSubjectType === "our_company")
      .map(toItemDetail);
    const affiliateItems = hideAffiliateSection
      ? []
      : plan.items.filter((i) => i.paymentSubjectType === "affiliate").map(toItemDetail);

    // Account subtotals (our_company only — NEVER mixed with affiliate!)
    const subtotalMap = new Map<
      string,
      { scopeKey: string; accountName: string; itemCount: number; total: bigint }
    >();
    for (const item of plan.items) {
      if (item.paymentSubjectType !== "our_company" || !item.plannedPayerAccountScopeKey) continue;
      const existing = subtotalMap.get(item.plannedPayerAccountScopeKey);
      if (existing) {
        existing.itemCount += 1;
        existing.total += item.requestedAmountCents;
      } else {
        subtotalMap.set(item.plannedPayerAccountScopeKey, {
          scopeKey: item.plannedPayerAccountScopeKey,
          accountName: item.plannedPayerAccountNameSnapshot ?? item.plannedPayerAccountScopeKey,
          itemCount: 1,
          total: item.requestedAmountCents
        });
      }
    }
    const accountSubtotals: PaymentPlanAccountSubtotal[] = [...subtotalMap.values()].map((s) => ({
      scopeKey: s.scopeKey,
      accountName: s.accountName,
      itemCount: s.itemCount,
      plannedAmountCents: s.total.toString()
    }));

    // Build approval progress & pending duty check
    let canApproveNow = false;
    let requiresSelfPassword = false;
    let canWithdrawBeforeFirstApproval = false;
    let approvalProgress: unknown = null;
    let rejectionBanner: PaymentPlanRejectionBanner | null = null;

    if (approvalInstance) {
      const approvalActions =
        typeof this.prisma.approvalActionLog?.findMany === "function"
          ? await this.prisma.approvalActionLog.findMany({
              where: { approvalInstanceId: approvalInstance.id },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }]
            })
          : [];
      const actionUserIds = [
        ...new Set(approvalActions.map((a) => a.actorUserId))
      ];
      const actionUsers =
        actionUserIds.length > 0
          ? await this.prisma.user.findMany({
              where: { id: { in: actionUserIds } },
              select: { id: true, name: true }
            })
          : [];
      const actionUserNameById = new Map(actionUsers.map((u) => [u.id, u.name]));

      const rawNodes =
        isParallelApprovalRound(approvalInstance.frozenNodes) ||
        isSerialApprovalRound(approvalInstance.frozenNodes)
          ? (approvalInstance.frozenNodes as unknown as PaymentPlanFrozenApprovalNode[])
          : [];

      if (plan.status === "in_approval" && approvalInstance.status === "in_progress") {
        const pendingMatch = await this.resolvePendingApprovalDuty(
          this.prisma,
          plan.projectId,
          rawNodes,
          approvalInstance.currentNodeIndex,
          actorUserId
        );
        if (pendingMatch) {
          canApproveNow = true;
          requiresSelfPassword = approvalInstance.applicantUserId === actorUserId;
        }
      }

      if (plan.status === "rejected") {
        const latestReject = [...approvalActions]
          .reverse()
          .find((a) => a.action === "reject" || a.action === "return_to_applicant");
        if (latestReject) {
          rejectionBanner = {
            rejectedAt: latestReject.createdAt.toISOString(),
            rejectedByUserId: latestReject.actorUserId,
            rejectedByUserName: actionUserNameById.get(latestReject.actorUserId) ?? "",
            reason: latestReject.comment ?? ""
          };
        }
      }

      canWithdrawBeforeFirstApproval =
        approvalInstance.status === "in_progress" &&
        canWithdrawBeforeFirstApprovalFromLoaded(approvalInstance, approvalActions);

      approvalProgress = {
        id: approvalInstance.id,
        status: approvalInstance.status,
        executionMode: executionModeOfApprovalRound(approvalInstance.frozenNodes),
        currentNodeIndex: approvalInstance.currentNodeIndex,
        canReturnToPrevious: canReturnToPreviousApprovalNode(
          approvalInstance.frozenNodes,
          approvalInstance.currentNodeIndex,
          approvalInstance.status
        ),
        applicantUserId: approvalInstance.applicantUserId,
        nodes: rawNodes.map((node, index) => ({
          index,
          name: node.name,
          mode: node.mode,
          roleKeys: node.roleKeys,
          approvedRoleKeys: node.approvedRoleKeys ?? [],
          completed: isApprovalDutyComplete(node as unknown as Record<string, unknown>)
        })),
        actions: approvalActions.map((a) => ({
          id: a.id,
          action: a.action,
          actorUserId: a.actorUserId,
          actorName: actionUserNameById.get(a.actorUserId) ?? "",
          approvedRoleKey: a.approvedRoleKey,
          representedUserId: a.representedUserId,
          comment: a.comment,
          createdAt: a.createdAt.toISOString()
        }))
      };
    }

    const hasCreateRight = canPerform("payment_plan.create", effectiveRoleKeys);
    const hasSubmitRight = canPerform("payment_plan.submit", effectiveRoleKeys);
    const hasWithdrawRight = canPerform("payment_plan.withdraw", effectiveRoleKeys);
    const isSubmitter =
      (plan.submittedByUserId ?? approvalInstance?.applicantUserId ?? plan.createdByUserId) ===
      actorUserId;

    const canPreviewPdf = plan.status === "in_approval" || plan.status === "approved";
    const canDownloadPdf = plan.status === "in_approval" || plan.status === "approved";

    const availableActions: PaymentPlanAvailableActions = {
      canEdit: isEditable && hasCreateRight,
      canDeleteOrVoid: isEditable && hasCreateRight,
      canSubmit: isEditable && hasSubmitRight && plan.items.length > 0 && ineligibleItemIds.size === 0,
      canWithdraw:
        plan.status === "in_approval" &&
        hasWithdrawRight &&
        isSubmitter &&
        canWithdrawBeforeFirstApproval,
      canApprove: canApproveNow,
      canReject: canApproveNow,
      canPreviewPdf,
      canDownloadPdf
    };

    const summary = this.toPlanSummary(plan, plan.project.name, creator?.name ?? "");

    return {
      plan: {
        ...summary,
        remark: plan.remark,
        contractingMode: plan.project.contractingMode,
        hideAffiliateSection,
        currentApprovalInstanceId: plan.currentApprovalInstanceId,
        voidedAt: plan.voidedAt ? plan.voidedAt.toISOString() : null,
        voidedByUserId: plan.voidedByUserId,
        voidReason: plan.voidReason
      },
      ourCompanyItems,
      affiliateItems,
      accountSubtotals,
      balancePreview,
      approvalProgress,
      requiresSelfPassword,
      rejectionBanner,
      availableActions,
      pdfCapability: {
        canPreview: canPreviewPdf,
        canDownload: canDownloadPdf,
        hasRetainedPdf: Boolean(retainedPdf?.fileId),
        retainedFileId: retainedPdf?.fileId ?? null
      }
    };
  }
}
