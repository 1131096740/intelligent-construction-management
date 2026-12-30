import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import { resolveCompanyExecutionCapability } from "../payment/payment-execution-authority";
import { currentSpotMaterialRoleKeys } from "./spot-procurement-material-role-scope";
import {
  hasInvalidLegacySerialCutoverMarker,
  isLegacySerialCutoverRound,
  pendingSpotPaymentPayerApprovalRoles
} from "./spot-payment-approval-cutover";
import {scopedSpotDutyNodeIndexes} from "../approval/spot-approval-duty-access";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import {
  formatApprovalNodeName,
  pickPendingHandlerFields,
  resolvePendingHandlersForInstances,
  resolveRoleHolderNamesBatch,
  type PendingHandlerFields
} from "../approval/pending-handler-display";
import {
  isUntouchedSpotPlaceholderPayment,
  loadProcurementInvoiceAttachmentsForClaims,
  loadSpotProcurementLinkedClaims
} from "../expense-claim/expense-claim-procurement-links";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  Prisma,
  type ApprovalInstance,
  type FileObject,
  type Project,
  type SpotProcurement,
  type SpotProcurementDiscrepancy,
  type SpotProcurementLine,
  type SpotProcurementPayment,
  type SpotProcurementPaymentArchive,
  type SpotProcurementPaymentArchiveFile,
  type SpotProcurementPaymentChannel,
  type SpotProcurementPaymentExecution,
  type SpotProcurementReceipt,
  type SpotProcurementRefund,
  type SpotProcurementVersion
} from "@prisma/client";
import {
  GLOBAL_BUSINESS_ROLE_KEYS,
  SPOT_PROCUREMENT_PAYMENT_STATUSES,
  SPOT_PROCUREMENT_STATUSES,
  resolveEffectiveRoleKeys,
  type DetailActionReadModel,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE,
  canWithdrawApprovalInstanceBeforeFirstApproval,
  findApprovalInstanceIdsWithApprovals
} from "../approval/approval-withdrawal-guard";
import {
  approvalReviewAccessOnFrozenNode,
  pendingRoleKeysForFrozenApprovalNode
} from "../approval/approval-node-access";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { exportBusinessLedger } from "../core-flow/business-ledger-export";
import { approvalTimelineForBusiness } from "../core-flow/approval-timeline-read";
import {
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import {
  normalizeLedgerExportQuery,
  shanghaiDateKey,
  sortLedgerRows,
  type NormalizedLedgerExportQuery
} from "../core-flow/ledger-export-query";
import {
  detailAction,
  disabledActionReasons,
  primaryActionKey
} from "../core-flow/detail-actions";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { SpotProcurementAccessService } from "./spot-procurement-access.service";
import { loadSpotProcurementCloseAttachments } from "./spot-procurement-application.service";
import { executionHasActiveVoucher } from "./spot-payment-voucher";
import { SpotProcurementInvoiceService } from "./spot-procurement-invoice.service";
import { SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY } from "./spot-procurement-form-renderer";
import { SpotProcurementPilotService } from "./spot-procurement-pilot.service";
import { isSpotPaymentPayerTaskComplete } from "./spot-payment-payer-task";
import { spotPaymentRefundOwnerId } from "./spot-payment-refund-owner";
import { SPOT_PROCUREMENT_BUSINESS_TYPES } from "./spot-procurement.constants";

const LIST_LIMIT = 200;
const LIST_SCAN_BATCH_SIZE = 200;
const LIST_SCAN_MAX_ROWS = 2_000;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const PAYMENT_TASK_SORT_AT = Symbol("paymentTaskSortAt");
const PAYMENT_AMOUNT_FACTS = Symbol("paymentAmountFacts");
const RESOURCE_FORBIDDEN_MESSAGE = "零星采购资源不存在或当前账号无权访问";
const PROCUREMENT_CREATE_ROLES = new Set<RoleKey>(["material_staff", "material_director"]);
const PROCUREMENT_VOID_ROLES = new Set<RoleKey>([
  "project_manager",
  "finance_director"
]);
const ACTIVE_PAYMENT_STATUSES = new Set([
  "approval_pending",
  "approved",
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "settled"
]);
const TERMINAL_PAYMENT_STATUSES = new Set([
  "invalidated",
  "voided",
  "withdrawn",
  "rejected",
  "returned"
]);
const PAYMENT_VOIDABLE_STATUSES = new Set([
  "draft",
  "approval_pending",
  "approved_pending_payment"
]);
const PAYMENT_EXECUTABLE_STATUSES = new Set([
  "approved_pending_payment",
  "partially_paid"
]);
const PROCUREMENT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  approval_pending: "采购审批中",
  approved_in_progress: "采购已批，办理中",
  closed: "已完成",
  abnormally_terminated: "异常终止",
  voided: "已撤销",
  abandoned: "已放弃"
};
const PAYMENT_STATUS_LABELS: Record<string, string> = {
  draft: "付款草稿",
  approval_pending: "付款审批中",
  approved: "审批已通过",
  approved_pending_payment: "已批待付",
  partially_paid: "部分已付",
  paid: "公司付款已付",
  settled: "已结清",
  returned: "已退回",
  rejected: "已驳回",
  withdrawn: "已撤回",
  voided: "已作废",
  invalidated: "已失效"
};

export interface SpotProcurementListQuery {
  projectId?: string;
  status?: string;
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
  columns?: string | string[];
  page?: string | number;
  pageSize?: string | number;
  view?: string;
  surface?: string;
}

export interface SpotProcurementPaymentListQuery {
  projectId?: string;
  status?: string;
  keyword?: string;
  view?: string;
  sort?: string;
}

export const SPOT_PAYMENT_WORKBENCH_VIEWS = ["mine", "all", "closed"] as const;
export type SpotPaymentWorkbenchView =
  (typeof SPOT_PAYMENT_WORKBENCH_VIEWS)[number];
export type SpotPaymentCurrentTask = {
  key: string;
  label: string;
  hint: string;
  priority: 400 | 300 | 200 | 0;
  scope: "personal" | "shared" | "none";
  enabled: boolean;
  disabledReason: string | null;
};
export type SpotPaymentListAmountSummary = {
  approvalAmountCents: string;
  actualPaidAmountCents: string;
  refundAmountCents: string;
  netPaidAmountCents: string;
  complete: boolean;
};

export interface ProjectSummary {
  id: string;
  code: string;
  name: string;
}

export interface UserSummary {
  id: string;
  name: string;
}

type UserNameRow = {
  id: string;
  name: string;
};

export interface ApprovalSummary {
  status: string;
  statusLabel: string;
  currentNodeName: string;
  currentRoleKeys: RoleKey[];
}

const NO_SPOT_PAYMENT_TASK: SpotPaymentCurrentTask = {
  key: "none",
  label: "无需办理",
  hint: "当前付款无需您办理",
  priority: 0,
  scope: "none",
  enabled: false,
  disabledReason: null
};

export function deriveSpotPaymentCurrentTask(input: {
  payment: Pick<
    SpotProcurementPayment,
    | "status"
    | "handlerUserId"
    | "payerCompanyEntityId"
    | "payerCompanyNameSnapshot"
  >;
  approval: Pick<
    ApprovalInstance,
    "status" | "currentNodeIndex" | "frozenNodes" | "applicantUserId"
  > | null;
  discrepancy: Pick<
    SpotProcurementDiscrepancy,
    "status" | "resolutionType"
  > | null;
  actorUserId: string;
  roleKeys: readonly RoleKey[];
  projectScopedRoleKeys: readonly RoleKey[];
  canRecordPublicCashPayment?: boolean;
  paymentMethodCount: number;
  availableActions: Array<
    Pick<DetailActionReadModel, "key" | "label" | "enabled" | "disabledReason">
  >;
}): SpotPaymentCurrentTask {
  const action = (key: string) =>
    input.availableActions.find((candidate) => candidate.key === key);
  const canFinanceExecute =
    input.projectScopedRoleKeys.includes("finance_staff") ||
    input.roleKeys.includes("finance_staff");
  const canExecuteActor =
    canFinanceExecute || Boolean(input.canRecordPublicCashPayment);
  const executionAction = action("record_execution");
  const payerRoles = [
    "finance_staff",
    "finance_accountant",
    "comprehensive_director",
    "finance_director"
  ] as const;
  const pendingApprovalRoleKeys = input.approval
    ? pendingSpotPaymentPayerApprovalRoles(
        input.approval.frozenNodes,
        input.approval.currentNodeIndex
      )
    : [];
  const isModernPayerRound = Boolean(
    input.approval &&
      (isParallelApprovalRound(input.approval.frozenNodes) ||
        isSerialApprovalRound(input.approval.frozenNodes)) &&
      !isLegacySerialCutoverRound(input.approval.frozenNodes)
  );
  const canCompletePayerAtCurrentStage =
    input.payment.status === "draft" ||
    (input.payment.status === "approval_pending" &&
      input.approval?.status === "approval_pending" &&
      !hasInvalidLegacySerialCutoverMarker(input.approval.frozenNodes) &&
      (isModernPayerRound ||
        input.approval.currentNodeIndex === 0 ||
        (input.roleKeys.includes("finance_director") &&
          pendingApprovalRoleKeys.includes("finance_director"))));
  const payerTaskComplete = isSpotPaymentPayerTaskComplete(
    input.payment,
    input.paymentMethodCount
  );

  if (
    canFinanceExecute &&
    input.discrepancy?.status === "awaiting_refund" &&
    input.discrepancy.resolutionType === "full_refund"
  ) {
    return {
      key: "record_refund",
      label: "登记供应商退款",
      hint: "收货差异已确认整笔退款，等待财务登记到账",
      priority: 400,
      scope: "personal",
      enabled: true,
      disabledReason: null
    };
  }
  if (
    canExecuteActor &&
    executionAction?.enabled === false &&
    executionAction.disabledReason?.includes("凭证")
  ) {
    return {
      key: "view_only",
      label: "核对付款凭证异常",
      hint: executionAction.disabledReason,
      priority: 400,
      scope: "personal",
      enabled: true,
      disabledReason: null
    };
  }
  if (
    input.payment.status === "draft" &&
    action("edit_draft")?.enabled
  ) {
    return {
      key: "complete_payment_draft",
      label: "完善付款草稿",
      hint: "补齐付款信息与附件后提交审批",
      priority: 300,
      scope:
        input.payment.handlerUserId === input.actorUserId ? "personal" : "shared",
      enabled: true,
      disabledReason: null
    };
  }
  if (
    canCompletePayerAtCurrentStage &&
    !payerTaskComplete &&
    input.roleKeys.some((role) =>
      payerRoles.includes(role as (typeof payerRoles)[number])
    )
  ) {
    return {
      key: "complete_payer",
      label: "补充付款主体与方式",
      hint: "付款主体或付款方式未补齐，等待有权岗位共享补录",
      priority: 200,
      scope: "shared",
      enabled: true,
      disabledReason: null
    };
  }
  if (
    input.approval?.status === "approval_pending" &&
    action("review_approval")?.enabled
  ) {
    return {
      key: "review_payment",
      label: "处理付款审批",
      hint: "当前冻结审批节点等待您处理",
      priority: 300,
      scope: "personal",
      enabled: true,
      disabledReason: null
    };
  }
  if (
    canExecuteActor &&
    PAYMENT_EXECUTABLE_STATUSES.has(input.payment.status) &&
    executionAction?.enabled
  ) {
    return {
      key: "record_execution",
      label: input.canRecordPublicCashPayment && !canFinanceExecute
        ? "登记公共现金付款"
        : "登记公司实际付款",
      hint: "当前付款已批，等待财务登记实付与凭证",
      priority: 300,
      scope: "personal",
      enabled: true,
      disabledReason: null
    };
  }
  if (input.roleKeys.includes("material_director")) {
    return {
      ...NO_SPOT_PAYMENT_TASK,
      hint: "当前无需办理付款；历史资料仍可查询"
    };
  }
  return { ...NO_SPOT_PAYMENT_TASK };
}

@Injectable()
export class SpotProcurementReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projectVisibility: ProjectVisibilityService,
    private readonly access: SpotProcurementAccessService,
    private readonly pilot: SpotProcurementPilotService,
    private readonly paymentInvoices?: SpotProcurementInvoiceService,
    @Optional() private readonly audit?: AuditService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  async capabilities(actorUserId: string, projectId: string) {
    const normalizedProjectId = requiredQueryText(projectId, "请选择采购项目");
    const visibleProjectIds =
      await this.projectVisibility.visibleProjectIds(actorUserId);
    if (!visibleProjectIds.includes(normalizedProjectId)) {
      throw new ForbiddenException(RESOURCE_FORBIDDEN_MESSAGE);
    }
    const project = await this.prisma.project.findFirst({
      where: { id: normalizedProjectId, isActive: true },
      select: { id: true }
    });
    if (!project) {
      throw new ForbiddenException(RESOURCE_FORBIDDEN_MESSAGE);
    }

    const roleKeys = await currentSpotMaterialRoleKeys(this.prisma, actorUserId, await this.projectVisibility.effectiveRoleKeys(
      actorUserId, normalizedProjectId
    ));
    const enabled = this.pilot.isEnabled(normalizedProjectId);
    const canCreate =
      enabled && roleKeys.some((role) => PROCUREMENT_CREATE_ROLES.has(role));
    const canExecutePayment =
      enabled && roleKeys.includes("finance_staff");
    const unavailableReason = !enabled
      ? "零星采购未对当前项目开放"
      : !canCreate
        ? "当前账号不是本项目物资员"
        : null;
    const handlerOptions =
      enabled && canCreate
        ? await this.eligibleHandlerOptions(normalizedProjectId)
        : [];

    return {
      projectId: normalizedProjectId,
      enabled,
      canCreate,
      canExecutePayment,
      availableActions: canCreate ? ["create_spot_procurement"] : [],
      unavailableReason,
      handlerOptions
    };
  }

  async assertCreateActionAvailable(
    actorUserId: string,
    projectId: string
  ) {
    const capability = await this.capabilities(actorUserId, projectId);
    if (!capability.availableActions.includes("create_spot_procurement")) {
      throw new ForbiddenException("当前账号不能在该项目新建零星采购");
    }
    return capability;
  }

  async assertProcurementActionAvailable(
    procurementId: string,
    actorUserId: string,
    actionKey: string
  ) {
    const detail = await this.getProcurement(procurementId, actorUserId);
    if (
      detail.procurement.id !== procurementId ||
      !detail.availableActions.some(
        (action) => action.key === actionKey && action.enabled
      )
    ) {
      throw new ForbiddenException("当前账号不能执行该零星采购操作");
    }
    return detail;
  }

  async assertPaymentActionAvailable(
    paymentId: string,
    actorUserId: string,
    actionKey: string
  ) {
    const detail = await this.getPayment(paymentId, actorUserId);
    if (
      detail.payment.id !== paymentId ||
      !detail.availableActions.some(
        (action) => action.key === actionKey && action.enabled
      )
    ) {
      throw new ForbiddenException("当前账号不能执行该零星采购付款操作");
    }
    return detail;
  }

  async createProjectOptions(actorUserId: string): Promise<ProjectSummary[]> {
    const visibleProjectIds =
      await this.projectVisibility.visibleProjectIds(actorUserId);
    if (!visibleProjectIds.length) return [];

    const projects = await this.prisma.project.findMany({
      where: { id: { in: visibleProjectIds }, isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: [{ code: "asc" }, { name: "asc" }]
    });
    const options = await Promise.all(
      projects.map(async (project) => ({
        project,
        roleKeys: await currentSpotMaterialRoleKeys(this.prisma, actorUserId, await this.projectVisibility.effectiveRoleKeys(
          actorUserId, project.id
        ))
      }))
    );

    return options
      .filter(
        ({ project, roleKeys }) =>
          this.pilot.isEnabled(project.id) &&
          roleKeys.some((role) => PROCUREMENT_CREATE_ROLES.has(role))
      )
      .map(({ project }) => project);
  }

  async listProcurements(
    actorUserId: string,
    query: SpotProcurementListQuery
  ) {
    const normalized = normalizeLedgerExportQuery(query as Record<string, unknown>);
    const pagination = listPagination(query.page, query.pageSize);
    const { rows: filteredRows, view, surface, statistics } =
      await this.filteredProcurementRows(actorUserId, query, normalized);
    const pageRows = filteredRows.slice(
      pagination.skip,
      pagination.skip + pagination.pageSize
    );
    const items = await this.procurementListItems(pageRows, actorUserId);

    return {
      items,
      view,
      surface,
      pagination: paginationResult(pagination, filteredRows.length),
      statistics,
      filters: {
        projectId: normalized.projectId ?? null,
        dateFrom: normalized.dateFrom ?? null,
        dateTo: normalized.dateTo ?? null,
        status: normalized.status ?? null,
        keyword: normalized.keyword ?? null,
        sort: normalized.sortField
          ? `${normalized.sortField}:${normalized.sortDirection}`
          : null
      },
      columns: SPOT_PROCUREMENT_LEDGER_COLUMNS.map((column) => ({
        key: String(column.key),
        header: column.header,
        required: Boolean(column.required)
      }))
    };
  }

  /**
   * 零星采购台账导出：与列表共用 `filteredProcurementRows`，其中
   * `scanAccessibleProcurements` 已逐行调用 `accessibleProcurementIds`；
   * 导出只拿到筛选后的可见行，不扩大读取范围。
   */
  async exportLedger(
    actorUserId: string,
    rawQuery?: Record<string, unknown>
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const normalized = normalizeLedgerExportQuery(rawQuery);
    const { rows } = await this.filteredProcurementRows(
      actorUserId,
      (rawQuery ?? {}) as SpotProcurementListQuery,
      normalized
    );
    const items = await this.procurementListItems(rows, actorUserId);
    const exported = items.map((item) => {
      const record = item as Record<string, unknown>;
      return {
        ...record,
        projectName: item.project.name,
        applicantText:
          (typeof record.applicationName === "string" && record.applicationName) ||
          ((record.applicant as { name?: string } | undefined)?.name ?? "待确定"),
        purchaserText:
          (typeof record.purchaserName === "string" && record.purchaserName) ||
          ((record.handler as { name?: string } | undefined)?.name ?? "待确定"),
        supplierText:
          typeof record.supplierName === "string" && record.supplierName
            ? record.supplierName
            : "待确定",
        estimatedAmountYuan: spotLedgerAmountYuan(record),
        updatedAtIso: item.updatedAt,
        createdAtIso: item.createdAt,
        arrivalDate:
          typeof record.requestedArrivalAt === "string"
            ? record.requestedArrivalAt
            : null
      };
    });
    return exportBusinessLedger({
      prisma: this.prisma,
      audit: this.audit,
      downloadAnomalyMonitor: this.downloadAnomalyMonitor,
      actorUserId,
      action: "spot_procurement.ledger.export",
      businessType: "spot_procurement_ledger",
      scope: "all_filtered_visible_spot_procurements",
      sheetName: "零星采购台账",
      fileNamePrefix: "零星采购台账",
      columns: SPOT_PROCUREMENT_LEDGER_COLUMNS,
      rows: exported,
      columnKeys: normalized.columnKeys,
      filters: normalized,
      visibleProjectCount: (await this.visibleProjectIdsForQuery(
        actorUserId,
        normalized.projectId
      )).length
    });
  }

  private async filteredProcurementRows(
    actorUserId: string,
    query: SpotProcurementListQuery,
    normalized: NormalizedLedgerExportQuery
  ): Promise<{
    rows: SpotProcurement[];
    view: "active" | "ended";
    surface: "procurement" | "receipt";
    statistics: { total: number; byStatus: Record<string, number> };
  }> {
    const projectIds = await this.visibleProjectIdsForQuery(
      actorUserId,
      normalized.projectId
    );
    const view = lifecycleView(query.view);
    const surface = query.surface === "receipt" ? "receipt" : "procurement";
    if (!projectIds.length) {
      return {
        rows: [],
        view,
        surface,
        statistics: { total: 0, byStatus: {} }
      };
    }
    const status = optionalQueryText(normalized.status);
    if (
      status &&
      !SPOT_PROCUREMENT_STATUSES.includes(
        status as (typeof SPOT_PROCUREMENT_STATUSES)[number]
      )
    ) {
      throw new BadRequestException("零星采购状态筛选值不正确");
    }
    const keyword = optionalQueryText(normalized.keyword);
    const keywordMatch = keyword
      ? await this.procurementIdsMatchingVersionKeyword(projectIds, keyword)
      : [];
    const where: Prisma.SpotProcurementWhereInput = {
      projectId: { in: projectIds },
      ...(keyword
        ? {
            OR: [
              { code: { contains: keyword, mode: "insensitive" } },
              {
                supplierNameSnapshot: {
                  contains: keyword,
                  mode: "insensitive"
                }
              },
              { id: { in: keywordMatch } }
            ]
          }
        : {})
    };
    const accessible = await this.scanAccessibleProcurements(where, actorUserId);
    const lifecycleRows = accessible.rows.filter((row) =>
      view === "ended" ? row.status === "abandoned" : row.status !== "abandoned"
    );
    let surfaceRows = lifecycleRows;
    if (surface === "receipt") {
      const historicalReceipts = await this.prisma.spotProcurementReceipt.findMany({
        where: { procurementId: { in: lifecycleRows.map((row) => row.id) } },
        select: { procurementId: true }
      });
      const historyIds = new Set(historicalReceipts.map((row) => row.procurementId));
      surfaceRows = lifecycleRows.filter((row) => historyIds.has(row.id));
    }
    const statusRows = status
      ? surfaceRows.filter((row) => row.status === status)
      : surfaceRows;
    const dateRows = statusRows.filter((row) => {
      if (!normalized.dateFrom && !normalized.dateTo) return true;
      const key = shanghaiDateKey(row.updatedAt);
      if (key === null) return false;
      if (normalized.dateFrom && key < normalized.dateFrom) return false;
      if (normalized.dateTo && key > normalized.dateTo) return false;
      return true;
    });
    const effectiveSortField = normalized.sortField ?? "createdAt";
    const effectiveSortDirection = normalized.sortField ? normalized.sortDirection : "desc";
    return {
      rows: sortLedgerRows(dateRows, effectiveSortField, effectiveSortDirection, {
        createdAt: (row) => row.createdAt,
        updatedAt: (row) => row.updatedAt,
        status: (row) => row.status,
        code: (row) => row.code
      }),
      view,
      surface,
      statistics: statusCounts(surfaceRows)
    };
  }

  async getProcurement(procurementId: string, actorUserId: string) {
    const procurement = await this.prisma.spotProcurement.findUnique({
      where: { id: procurementId }
    });
    if (!procurement) {
      throw new NotFoundException("未找到该零星采购单");
    }
    if (
      (await this.access.resolveProcurementViewAccess(
        procurement.id,
        actorUserId
      )) !== "allowed"
    ) {
      throw new ForbiddenException(RESOURCE_FORBIDDEN_MESSAGE);
    }
    if (!procurement.currentVersionId) {
      throw new ConflictException("零星采购缺少当前版本，请联系管理员核对");
    }

    const [
      project,
      versions,
      lines,
      attachments,
      allPayments,
      currentPdf,
      receipt,
      discrepancy,
      refunds,
      abnormalTermination
    ] = await Promise.all([
      this.prisma.project.findFirst({
        where: { id: procurement.projectId },
        select: { id: true, code: true, name: true }
      }),
      this.prisma.spotProcurementVersion.findMany({
        where: { procurementId: procurement.id },
        orderBy: [{ versionNo: "desc" }, { id: "desc" }]
      }),
      this.prisma.spotProcurementLine.findMany({
        where: { versionId: procurement.currentVersionId },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementAttachment.findMany({
        where: { versionId: procurement.currentVersionId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementPayment.findMany({
        where: { procurementId: procurement.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.pdfDocument.findFirst({
        where: {
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: procurement.currentVersionId,
          templateKey: {
            in: [
              SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
              "approval_form"
            ]
          }
        },
        orderBy: { createdAt: "desc" }
      }),
      this.prisma.spotProcurementReceipt.findUnique({
        where: { procurementId: procurement.id },
        select: {
          id: true,
          status: true,
          currentRevisionNo: true,
          handlerUserId: true,
          firstSubmittedAt: true,
          submittedAt: true,
          lockedAt: true,
          invalidatedAt: true,
          actualCostCents: true
        }
      }),
      this.prisma.spotProcurementDiscrepancy.findFirst({
        where: {
          procurementId: procurement.id,
          procurementVersionId: procurement.currentVersionId,
          invalidatedAt: null
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      }),
      this.prisma.spotProcurementRefund.findMany({
        where: { procurementId: procurement.id },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementAbnormalTermination.findUnique({
        where: { procurementId: procurement.id }
      })
    ]);
    if (!project) {
      throw new ConflictException("零星采购所属项目不存在，请联系管理员核对");
    }
    const currentVersion = versions.find(
      (version) => version.id === procurement.currentVersionId
    );
    if (!currentVersion) {
      throw new ConflictException("零星采购当前版本不存在，请联系管理员核对");
    }
    const allVersionLines = await this.prisma.spotProcurementLine.findMany({
      where: { versionId: { in: versions.map((version) => version.id) } },
      select: { id: true, versionId: true, sortOrder: true }
    });
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const lineById = new Map(allVersionLines.map((line) => [line.id, line]));
    const entrySnapshots = await this.prisma.businessEntrySubmissionSnapshot.findMany({
      where: {
        projectId: procurement.projectId,
        OR: [
          {
            sceneKey: {
              in: ["spot_procurement.application", "spot_procurement.request_v2"]
            },
            entityType: "spot_procurement_version",
            entityId: { in: versions.map((version) => version.id) }
          },
          {
            sceneKey: {
              in: [
                "spot_procurement.application_line",
                "spot_procurement.request_line_v2"
              ]
            },
            entityType: "spot_procurement_line",
            entityId: { in: allVersionLines.map((line) => line.id) }
          }
        ]
      },
      orderBy: [{ frozenAt: "asc" }, { sceneKey: "asc" }, { entityId: "asc" }]
    });
    const actualPayment = allPayments.length
      ? await this.prisma.spotProcurementPaymentExecution.findFirst({
          where: {
            paymentId: { in: allPayments.map((payment) => payment.id) },
            voidedAt: null
          },
          select: { id: true }
        })
      : null;


    const [approvalInstances, accessiblePaymentIds, linkedAdvanceClaims, activeBatch, closeAttachments] = await Promise.all([
      this.prisma.approvalInstance.findMany({
        where: {
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
          businessId: { in: versions.map((version) => version.id) }
        },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      }),
      this.access.accessiblePaymentIds(
        allPayments.map((payment) => payment.id),
        actorUserId
      ),
      loadSpotProcurementLinkedClaims(this.prisma, procurement.id),
      typeof (this.prisma as { actualPurchaseBatch?: { findFirst?: unknown } }).actualPurchaseBatch?.findFirst === "function"
        ? this.prisma.actualPurchaseBatch.findFirst({
            where: { kind: "spot_material", procurementId: procurement.id },
            select: { id: true }
          })
        : Promise.resolve(null),
      loadSpotProcurementCloseAttachments(this.prisma, procurement.id)
    ]);
    const visibleAdvanceClaims = linkedAdvanceClaims.filter(
      (claim) => claim.status !== "draft" || claim.handledByUserId === actorUserId
    );
    const invoiceAttachments = await loadProcurementInvoiceAttachmentsForClaims(
      this.prisma,
      visibleAdvanceClaims.map((claim) => ({ id: claim.id, code: claim.code, status: claim.status }))
    );
    const activeAdvanceClaims = linkedAdvanceClaims.filter(
      (claim) => !["rejected", "voided", "withdrawn"].includes(claim.status)
    );
    const visibleActiveAdvanceClaims = visibleAdvanceClaims.filter(
      (claim) => !["rejected", "voided", "withdrawn"].includes(claim.status)
    );
    const hasPendingRevisionVersion = versions.some(
      (version) => version.status === "approval_pending"
    );
    const hasBlockingReceipt =
      receipt != null &&
      (receipt.invalidatedAt ?? null) === null &&
      (["submitted", "reviewed", "locked"].includes(receipt.status) ||
        (receipt.actualCostCents ?? 0n) > 0n);
    const roleKeys = await this.projectVisibility.effectiveRoleKeys(
      actorUserId,
      procurement.projectId
    );
    const canInitiateAdvanceReimburse =
      actorUserId === procurement.applicantUserId ||
      actorUserId === procurement.handlerUserId ||
      roleKeys.includes("material_director") ||
      roleKeys.includes("material_staff") ||
      roleKeys.includes("comprehensive_director") ||
      roleKeys.includes("comprehensive_staff");
    const advanceReimburseBlockedReason =
      procurement.status !== "approved_in_progress" ||
      procurement.closedAt != null ||
      procurement.abandonedAt != null ||
      procurement.voidedAt != null
        ? "当前零星采购状态不可发起垫付报销"
        : hasPendingRevisionVersion ||
            (currentVersion.status !== undefined &&
              currentVersion.status !== "approved")
          ? "存在审批中的修订版本，不能发起垫付报销"
          : hasBlockingReceipt
            ? "已确认收货成本，不能发起垫付报销"
            : activeBatch
              ? "已登记实际采购批次，请走对应批次报销"
              : !canInitiateAdvanceReimburse
                ? "只有原采购发起人、经办人、物资岗或综合部可以发起关联垫付报销"
                : null;
    const canAdvanceReimburse = advanceReimburseBlockedReason === null;
    const mergedReimbursementClaim = selectPrimaryMergedReimbursement(
      visibleActiveAdvanceClaims
    );
    const mergedReimbursements = visibleActiveAdvanceClaims.map((claim) => ({
      claimId: claim.id,
      claimCode: claim.code,
      claimStatus: claim.status,
      applicantName: claim.applicantNameSnapshot,
      payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
      totalAmountCents: claim.requestedAmountCents.toString(),
      fundedAmountCents: (claim.fundedAmountCents ?? 0n).toString(),
      linkedProcurementCount: claim.linkedProcurementCount,
      linkedProcurementCodes: claim.linkedProcurementCodes,
      isMergedReimbursement: claim.linkedProcurementCount > 1
    }));
    const accessiblePayments = allPayments.filter((payment) =>
      accessiblePaymentIds.has(payment.id)
    );
    const accessiblePaymentIdSet = new Set(
      accessiblePayments.map((payment) => payment.id)
    );
    const accessibleRefunds = refunds.filter(
      (refund) =>
        refund.paymentId !== null && accessiblePaymentIdSet.has(refund.paymentId)
    );
    const executionPaymentIds = accessiblePayments.map((payment) => payment.id);
    const [executionHistory, reservations, paymentArchives] = executionPaymentIds.length
      ? await Promise.all([
          this.prisma.spotProcurementPaymentExecution.findMany({
            where: { paymentId: { in: executionPaymentIds } },
            orderBy: [{ paidAt: "asc" }, { id: "asc" }]
          }),
          this.prisma.supplierBalanceReservation.findMany({
            where: { paymentId: { in: executionPaymentIds } },
            orderBy: { paymentId: "asc" }
          }),
          this.prisma.spotProcurementPaymentArchive.findMany({
            where: { paymentId: { in: executionPaymentIds } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          })
        ])
      : [[], [], []];
    const executions = executionHistory.filter(
      (execution) => execution.voidedAt === null
    );
    const fileIds = attachments.map((attachment) => attachment.fileId);
    const files = fileIds.length
      ? await this.prisma.fileObject.findMany({
          where: { id: { in: fileIds } }
        })
      : [];
    const userIds = new Set<string>([
      procurement.applicantUserId,
      procurement.handlerUserId,
      ...(procurement.closedByUserId ? [procurement.closedByUserId] : []),
      ...versions.map((version) => version.createdByUserId),
      ...attachments.map((attachment) => attachment.uploadedByUserId),
      ...accessiblePayments.map((payment) => payment.handlerUserId)
    ]);
    const users = await this.loadUsers([...userIds]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const fileById = new Map(files.map((file) => [file.id, file]));
    const approvalByBusinessId = latestApprovalByBusinessId(
      approvalInstances,
      SPOT_PROCUREMENT_BUSINESS_TYPES.application
    );
    const currentPendingApprovals = approvalInstances.filter(
      (approval) =>
        approval.businessType === SPOT_PROCUREMENT_BUSINESS_TYPES.application &&
        approval.businessId === currentVersion.id &&
        approval.flowType === "spot_procurement.approve" &&
        approval.status === "approval_pending"
    );
    const currentApproval =
      currentPendingApprovals.length === 1
        ? currentPendingApprovals[0]
        : approvalByBusinessId.get(currentVersion.id) ?? null;
    const paymentRows = (
      await this.paymentListItems(
        accessiblePayments,
        actorUserId,
        new Map([[project.id, project]]),
        new Map([[procurement.id, procurement]]),
        userById
      )
    ).map(stripPaymentInternalFacts);
    const actualPaidByPaymentId = sumActiveExecutionsByPaymentId(executions);
    const paymentSummary = summarizePayments(
      accessiblePayments,
      actualPaidByPaymentId
    );
    const realPaymentSummary = summarizeRealPaymentFacts(
      accessiblePayments,
      actualPaidByPaymentId,
      accessibleRefunds
    );
    const currentPaymentId = uniqueVisibleCurrentPaymentId(
      allPayments,
      accessiblePaymentIds
    );
    const usesRealProcurementForm = isCanonicalRealProcurementForm(
      procurement,
      currentVersion,
      lines
    );
    const canonicalRealRevisionSource =
      usesRealProcurementForm && procurement.actualCostCents === null;
    const currentApprovalTimeline = await approvalTimelineForBusiness(
      this.prisma,
      SPOT_PROCUREMENT_BUSINESS_TYPES.application,
      currentVersion.id
    );
    const delegatedReviewIndexes = currentApproval ? await scopedSpotDutyNodeIndexes(this.prisma as never, currentApproval, procurement.projectId, actorUserId) : [];
    const canWithdrawCurrentBeforeFirstApproval =
      currentApproval?.status === "approval_pending"
        ? await canWithdrawApprovalInstanceBeforeFirstApproval(this.prisma, currentApproval)
        : false;
    const availableActions = this.procurementActions({
      delegatedReviewIndexes,
      materialRoleKeys: await currentSpotMaterialRoleKeys(this.prisma, actorUserId, roleKeys),
      procurement,
      currentVersion,
      currentApproval,
      currentPendingApprovalCount: currentPendingApprovals.length,
      canWithdrawBeforeFirstApproval: canWithdrawCurrentBeforeFirstApproval,
      roleKeys,
      actorUserId,
      activePayments: allPayments.filter((payment) =>
        ACTIVE_PAYMENT_STATUSES.has(payment.status)
      ),
      allPayments,
      executions,
      executionHistory,
      paymentSummary,
      currentPdfExists: Boolean(currentPdf),
      versions,
      approvalInstances,
      receipt,
      discrepancy,
      refunds,
      reservations,
      paymentArchives,
      abnormalTermination,
      hasActualPayment: Boolean(actualPayment),
      hasPendingApprovalReimbursement: activeAdvanceClaims.some(
        (claim) => claim.status === "approval_pending"
      ),
      pilotEnabled: this.pilot.isEnabled(procurement.projectId),
      canonicalRealRevisionSource
    });
    const canReviewCurrentApproval = availableActions.some(
      (action) => action.key === "review_approval" && action.enabled
    );
    const canWithdrawCurrentApproval = availableActions.some(
      (action) =>
        action.key === "withdraw_approval" && action.enabled
    );
    const reviewApprovalContext =
      canReviewCurrentApproval && currentApproval
        ? {
            expectedVersionId: currentVersion.id,
            expectedApprovalInstanceId: currentApproval.id,
            expectedNodeIndex: activeApprovalNodeIndexes(currentApproval.frozenNodes, currentApproval.currentNodeIndex).find(index =>
              pendingRoleKeysForFrozenApprovalNode(currentApproval.frozenNodes, index).some(role => roleKeys.includes(role)) || delegatedReviewIndexes.includes(index)
            ) ?? currentApproval.currentNodeIndex
          }
        : null;
    const withdrawApprovalContext =
      canWithdrawCurrentApproval && currentApproval
        ? {
            expectedVersionId: currentVersion.id,
            expectedApprovalInstanceId: currentApproval.id,
            expectedNodeIndex: currentApproval.currentNodeIndex
          }
        : null;
    const invoiceCoverage = invoiceCoverageUnavailable();
    const invoiceLedgerDetail = invoiceLedgerDetailUnavailable();

    const realReceipt = usesRealProcurementForm
      ? receiptReadSummary(
          receipt,
          discrepancy,
          executions.some((execution) => execution.voidedAt === null)
        )
      : futureUnavailable();

    const refundByPaymentId = sumRefundsByPaymentId(refunds);
    const settlementSummary = summarizeProcurementSettlement({
      estimatedTotalAmount: currentVersion.estimatedTotalAmount,
      approvedAmountCents: procurement.approvedAmountCents,
      lines,
      payments: allPayments,
      draftPayments: accessiblePayments,
      actualPaidByPaymentId,
      refundByPaymentId,
      linkedClaims: linkedAdvanceClaims,
      draftLinkedClaims: visibleAdvanceClaims
    });
    const detailPurchaseTask = this.purchaseTask(
      procurement.status,
      currentVersion,
      await currentSpotMaterialRoleKeys(this.prisma, actorUserId, roleKeys),
      settlementSummary
    );

    return {
      procurement: {
        id: procurement.id,
        code: procurement.code,
        project: projectSummary(project),
        applicant: userSummary(
          procurement.applicantUserId,
          userById,
          "采购申请人待补充"
        ),
        handler: userSummary(
          procurement.handlerUserId,
          userById,
          "采购经办人待补充"
        ),
        status: procurement.status,
        statusLabel: procurementStatusLabel(procurement.status),
        closedAt: isoOrNull(procurement.closedAt),
        closedByName: procurement.closedByUserId
          ? userById.get(procurement.closedByUserId)?.name ?? null
          : null,
        closeNote: procurement.closeNote ?? null,
        voidedAt: isoOrNull(procurement.voidedAt),
        voidReason: procurement.voidReason,
        abandonedAt: isoOrNull(procurement.abandonedAt),
        abandonReason: procurement.abandonReason,
        createdAt: procurement.createdAt.toISOString(),
        updatedAt: procurement.updatedAt.toISOString(),
        ...(usesRealProcurementForm
          ? {
              form: "real_application",
              payment: {
                paymentId: currentPaymentId,
                ...realPaymentSummary
              }
            }
          : {
              form: "legacy",
              supplierPartyId: procurement.supplierPartyId,
              supplierName: procurement.supplierNameSnapshot,
              approvedAmountCents: moneyText(procurement.approvedAmountCents),
              actualCostCents: null,
              actualCost: futureUnavailable()
            })
      },
      currentVersion: versionReadModel(currentVersion, usesRealProcurementForm),
      versions: versions.map((version) =>
        versionReadModel(version, isRealProcurementForm(version))
      ),
      entrySnapshots: entrySnapshots.flatMap((snapshot) => {
        const isHeaderSnapshot =
          snapshot.sceneKey === "spot_procurement.application" ||
          snapshot.sceneKey === "spot_procurement.request_v2";
        const isLineSnapshot =
          snapshot.sceneKey === "spot_procurement.application_line" ||
          snapshot.sceneKey === "spot_procurement.request_line_v2";
        const version = isHeaderSnapshot
          ? versionById.get(snapshot.entityId)
          : versionById.get(lineById.get(snapshot.entityId)?.versionId ?? "");
        if (!version) return [];
        const line = isLineSnapshot
          ? lineById.get(snapshot.entityId)
          : undefined;
        return [{
          sceneKey: snapshot.sceneKey,
          versionNo: version.versionNo,
          lineNumber: line?.sortOrder ?? null,
          revision: snapshot.revision,
          definitionVersion: snapshot.definitionVersion,
          definitionSnapshot: snapshot.definitionSnapshot,
          valuesSnapshot: snapshot.valuesSnapshot,
          frozenAt: snapshot.frozenAt.toISOString()
        }];
      }),
      lines: lines.map((line) => lineReadModel(line, usesRealProcurementForm)),
      attachments: attachments.flatMap((attachment) => {
        const file = fileById.get(attachment.fileId);
        if (!file) return [];
        return [
          evidenceFileReadModel(
            file,
            userById,
            attachment.category,
            attachment.id,
            true
          )
        ];
      }),
      approval: approvalSummary(currentApproval),
      reviewApprovalContext,
      withdrawApprovalContext,
      approvalTimeline: currentApprovalTimeline,
      payments: paymentRows,
      canAdvanceReimburse,
      advanceReimburseBlockedReason,
      isMergedReimbursement: Boolean(
        mergedReimbursementClaim && mergedReimbursementClaim.linkedProcurementCount > 1
      ),
      mergedProcurementCount: mergedReimbursementClaim?.linkedProcurementCount ?? null,
      mergedProcurementCodes: mergedReimbursementClaim?.linkedProcurementCodes ?? [],
      mergedReimbursement: mergedReimbursementClaim
        ? {
            claimId: mergedReimbursementClaim.id,
            claimCode: mergedReimbursementClaim.code,
            claimStatus: mergedReimbursementClaim.status,
            applicantName: mergedReimbursementClaim.applicantNameSnapshot,
            payeeName:
              mergedReimbursementClaim.payeeNameSnapshot ??
              mergedReimbursementClaim.applicantNameSnapshot,
            totalAmountCents: mergedReimbursementClaim.requestedAmountCents.toString(),
            fundedAmountCents: (mergedReimbursementClaim.fundedAmountCents ?? 0n).toString(),
            linkedProcurementCount: mergedReimbursementClaim.linkedProcurementCount,
            linkedProcurementCodes: mergedReimbursementClaim.linkedProcurementCodes,
            isMergedReimbursement: mergedReimbursementClaim.linkedProcurementCount > 1
          }
        : null,
      mergedReimbursements,
      invoiceAttachments,
      closeAttachments,
      advanceReimbursements: visibleAdvanceClaims.map((claim) => ({
        id: claim.id,
        code: claim.code,
        status: claim.status,
        applicantName: claim.applicantNameSnapshot,
        payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
        requestedAmountCents: claim.requestedAmountCents.toString(),
        fundedAmountCents: claim.fundedAmountCents.toString(),
        linkedProcurementCount: claim.linkedProcurementCount,
        linkedProcurementCodes: claim.linkedProcurementCodes,
        isMergedReimbursement: claim.linkedProcurementCount > 1,
        createdAt: claim.createdAt.toISOString()
      })),
      paymentSummary: usesRealProcurementForm
        ? {
            paymentId: currentPaymentId,
            ...realPaymentSummary,
            visibilityRestricted:
              accessiblePayments.length !== allPayments.length
          }
        : {
            ...paymentSummary,
            visibilityRestricted:
              accessiblePayments.length !== allPayments.length
          },
      settlementSummary,
      nextStepLabel: detailPurchaseTask.label,
      nextStepNote: detailPurchaseTask.note,
      receipt: realReceipt,
      abnormalTermination: abnormalTermination
        ? {
            id: abnormalTermination.id,
            procurementId: abnormalTermination.procurementId,
            status: abnormalTermination.status,
            reason: abnormalTermination.reason,
            requestedByUserId: abnormalTermination.requestedByUserId,
            requestedAt: abnormalTermination.requestedAt.toISOString(),
            confirmedByUserId: abnormalTermination.confirmedByUserId,
            confirmedAt: isoOrNull(abnormalTermination.confirmedAt)
          }
        : null,
      ...(usesRealProcurementForm
        ? {
            discrepancy: discrepancyReadSummary(discrepancy, accessibleRefunds),
            invoice: await this.realProcurementInvoiceSummary(accessiblePayments)
          }
        : {
            invoiceComposition: invoiceComposition(lines),
            invoiceCoverage,
            invoiceLedger: invoiceLedgerDetail,
            discrepancy: futureUnavailable()
          }),
      applicationPdf: {
        available: currentApproval?.status === "approved",
        generated: Boolean(currentPdf),
        businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
        businessId: currentVersion.id,
        disabledReason:
          currentApproval?.status === "approved"
            ? null
            : "采购审批完成后才可下载正式审批单"
      },
      purchaseTask: detailPurchaseTask,
      availableActions,
      primaryAction: primaryActionKey(availableActions),
      disabledReasons: [
        ...disabledActionReasons(availableActions),
        ...(usesRealProcurementForm
          ? []
          : ["发票覆盖不可用"])
      ]
    };
  }

  async listPayments(
    actorUserId: string,
    query: SpotProcurementPaymentListQuery
  ) {
    const view = paymentWorkbenchView(query.view);
    const projectIds = await this.visibleProjectIdsForQuery(
      actorUserId,
      query.projectId
    );
    if (!projectIds.length) {
      return {
        view,
        items: [],
        viewCounts: { mine: 0, all: 0, closed: 0 },
        amountSummary: null,
        truncated: false,
        limit: LIST_LIMIT
      };
    }
    const status = optionalQueryText(query.status);
    if (
      status &&
      !SPOT_PROCUREMENT_PAYMENT_STATUSES.includes(
        status as (typeof SPOT_PROCUREMENT_PAYMENT_STATUSES)[number]
      )
    ) {
      throw new BadRequestException("零星采购付款状态筛选值不正确");
    }
    const keyword = optionalQueryText(query.keyword);
    const matchingProcurements = keyword
      ? await this.prisma.spotProcurement.findMany({
          where: {
            projectId: { in: projectIds },
            OR: [
              { code: { contains: keyword, mode: "insensitive" } },
              {
                supplierNameSnapshot: {
                  contains: keyword,
                  mode: "insensitive"
                }
              }
            ]
          },
          select: { id: true },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          take: LIST_SCAN_MAX_ROWS + 1
        })
      : [];
    const keywordSourceTruncated =
      matchingProcurements.length > LIST_SCAN_MAX_ROWS;
    const matchingProcurementIds = matchingProcurements
      .slice(0, LIST_SCAN_MAX_ROWS)
      .map((row) => row.id);
    const where: Prisma.SpotProcurementPaymentWhereInput = {
      projectId: { in: projectIds },
      ...(status ? { status } : {}),
      ...(keyword
        ? {
            OR: [
              { code: { contains: keyword, mode: "insensitive" } },
              {
                payeeNameSnapshot: {
                  contains: keyword,
                  mode: "insensitive"
                }
              },
              {
                merchantNameSnapshot: {
                  contains: keyword,
                  mode: "insensitive"
                }
              },
              {
                payerCompanyNameSnapshot: {
                  contains: keyword,
                  mode: "insensitive"
                }
              },
              {
                procurementId: {
                  in: matchingProcurementIds
                }
              }
            ]
          }
        : {})
    };
    const scan = await this.scanAccessiblePayments(where, actorUserId);
    const roleContextByProjectId = await this.paymentRoleContexts(
      actorUserId,
      projectIds
    );
    const projected = await this.paymentListItems(
      scan.rows,
      actorUserId,
      undefined,
      undefined,
      undefined,
      roleContextByProjectId
    );
    const mine = projected.filter(
      (item) => item.currentTask.enabled && item.currentTask.scope !== "none"
    );
    const closed = projected.filter((item) =>
      ["paid", "settled", "voided", "invalidated"].includes(item.status)
    );
    const selected = view === "mine" ? mine : view === "closed" ? closed : projected;
    const normalizedSort = normalizeLedgerExportQuery(
      query.sort ? { sort: query.sort } : undefined
    );
    sortSpotPaymentWorkbenchItems(selected, view, normalizedSort);
    const sourceTruncated = keywordSourceTruncated || scan.sourceTruncated;
    const truncated = sourceTruncated || selected.length > LIST_LIMIT;
    const amountSummary =
      view === "all" &&
      [...roleContextByProjectId.values()].some((context) =>
        context.effectiveRoleKeys.some((role) =>
          ["finance_staff", "finance_accountant", "finance_director"].includes(role)
        )
      )
        ? paymentAmountSummary(projected, !sourceTruncated)
        : null;
    const items = selected.slice(0, LIST_LIMIT).map(stripPaymentInternalFacts);

    return {
      view,
      items,
      viewCounts: {
        mine: mine.length,
        all: projected.length,
        closed: closed.length
      },
      amountSummary,
      truncated,
      limit: LIST_LIMIT
    };
  }

  async getPayment(paymentId: string, actorUserId: string) {
    const payment = await this.prisma.spotProcurementPayment.findUnique({
      where: { id: paymentId }
    });
    if (
      !payment ||
      (await this.access.resolvePaymentViewAccess(payment.id, actorUserId)) !==
        "allowed"
    ) {
      throw new ForbiddenException(RESOURCE_FORBIDDEN_MESSAGE);
    }

    const [
      procurement,
      version,
      project,
      executions,
      reservations,
      approval,
      paymentLines,
      procurementMaterials,
      paymentChannels,
      paymentMethods,
      paymentAttachments,
      receipt,
      discrepancy,
      refundDiscrepancies,
      refundOwnerCandidates,
      refunds,
      approvalOriginal,
      archives
    ] = await Promise.all([
      this.prisma.spotProcurement.findUnique({
        where: { id: payment.procurementId }
      }),
      this.prisma.spotProcurementVersion.findUnique({
        where: { id: payment.procurementVersionId }
      }),
      this.prisma.project.findFirst({
        where: { id: payment.projectId },
        select: { id: true, code: true, name: true }
      }),
      this.prisma.spotProcurementPaymentExecution.findMany({
        where: { paymentId: payment.id },
        include: { registeredOperationalPayment: { select: { id: true, actualPayerCompanyId: true, actualPayerName: true, originalDebtorCompanyId: true } } },
        orderBy: [{ paidAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.supplierBalanceReservation.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      }),
      this.prisma.approvalInstance.findFirst({
        where: {
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id
        },
        orderBy: { updatedAt: "desc" }
      }),
      this.prisma.spotProcurementPaymentLine.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementLine.findMany({
        where: { versionId: payment.procurementVersionId },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementPaymentChannel.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementPaymentMethodOption.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementPaymentAttachment.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.spotProcurementReceipt.findUnique({
        where: { procurementId: payment.procurementId },
        select: {
          id: true,
          status: true,
          currentRevisionNo: true,
          firstSubmittedAt: true,
          submittedAt: true,
          lockedAt: true
        }
      }),
      this.prisma.spotProcurementDiscrepancy.findFirst({
        where: {
          procurementId: payment.procurementId,
          procurementVersionId: payment.procurementVersionId,
          invalidatedAt: null
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      }),
      this.prisma.spotProcurementDiscrepancy.findMany({
        where: {
          procurementId: payment.procurementId,
          procurementVersionId: payment.procurementVersionId
        },
        select: {
          id: true,
          procurementId: true,
          procurementVersionId: true
        }
      }),
      this.prisma.spotProcurementPayment.findMany({
        where: {
          procurementId: payment.procurementId,
          procurementVersionId: payment.procurementVersionId
        },
        select: {
          id: true,
          procurementId: true,
          procurementVersionId: true,
          status: true,
          createdAt: true
        }
      }),
      this.prisma.spotProcurementRefund.findMany({
        where: {
          procurementId: payment.procurementId,
          OR: [{ paymentId: payment.id }, { paymentId: null }]
        },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }]
      }),
      this.prisma.pdfDocument.findFirst({
        where: {
          businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
          businessId: payment.id,
          templateKey: {
            in: [
              SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
              "approval_form"
            ]
          }
        },
        orderBy: { createdAt: "desc" }
      }),
      this.prisma.spotProcurementPaymentArchive.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ versionNo: "desc" }, { id: "desc" }]
      })
    ]);
    if (
      !procurement ||
      !version ||
      !project ||
      procurement.projectId !== payment.projectId ||
      version.procurementId !== payment.procurementId
    ) {
      throw new ConflictException("零星采购付款关联事实不完整，请联系管理员核对");
    }

    const executionVouchers = executions.length
      ? await this.prisma.spotProcurementPaymentExecutionVoucher.findMany({
          where: {
            paymentExecutionId: { in: executions.map((execution) => execution.id) }
          },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        })
      : [];

    const fileIds = [
      payment.supportingAttachmentFileId,
      payment.merchantPaymentProofFileId,
      ...executions.map((execution) => execution.voucherFileId),
      ...paymentAttachments.map((attachment) => attachment.fileId),
      ...executionVouchers.map((voucher) => voucher.fileId)
    ].filter((fileId): fileId is string => Boolean(fileId));
    const userIds = [
      payment.handlerUserId,
      payment.createdByUserId,
      procurement.applicantUserId,
      ...executions.flatMap((execution) => [
        execution.executedByUserId,
        execution.voidedByUserId
      ])
    ].filter((userId): userId is string => Boolean(userId));
    const [files, users, timeline, roleKeys] = await Promise.all([
      fileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: [...new Set(fileIds)] } }
          })
        : Promise.resolve([]),
      this.loadUsers([...new Set(userIds)]),
      approvalTimelineForBusiness(
        this.prisma,
        SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        payment.id
      ),
      this.projectVisibility.effectiveRoleKeys(
        actorUserId,
        payment.projectId
      )
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const fileById = new Map(files.map((file) => [file.id, file]));
    const refundDiscrepancyById = new Map(
      refundDiscrepancies.map((refundDiscrepancy) => [
        refundDiscrepancy.id,
        refundDiscrepancy
      ])
    );
    const paymentRefunds = refunds.filter(
      (refund) =>
        refundOwnerPaymentId(
          refund,
          refundDiscrepancyById.get(refund.discrepancyId) ?? null,
          refundOwnerCandidates
        ) === payment.id
    );
    const taskDiscrepancy = paymentTaskDiscrepancy(
      payment,
      discrepancy,
      refundOwnerCandidates
    );
    const activeExecutions = executions.filter(
      (execution) => execution.voidedAt === null
    );
    const actualPaidAmountCents = activeExecutions.reduce(
      (total, execution) => total + execution.amountCents,
      0n
    );
    const activeVoucherFileIds = new Set(
      files
        .filter((file) => file.storageStatus === "active")
        .map((file) => file.id)
    );
    const voucherFilesByExecutionId = groupBy(
      executionVouchers,
      (executionVoucher) => executionVoucher.paymentExecutionId
    );
    const voucher = voucherFact(
      activeExecutions,
      activeVoucherFileIds,
      voucherFilesByExecutionId
    );
    const effectiveCompanyPaymentAmountCents = nonNegative(
      payment.companyPaymentAmountCents -
        payment.canceledCompanyPaymentAmountCents
    );
    const remainingCompanyPaymentAmountCents = nonNegative(
      effectiveCompanyPaymentAmountCents - actualPaidAmountCents
    );
    const companyExecutionCapability = resolveCompanyExecutionCapability(roleKeys);
    const canFinanceExecute = companyExecutionCapability.canExecute;
    const isProjectFinanceStaff = roleKeys.includes("finance_staff");
    const isProjectMaterialStaff =
      roleKeys.includes("material_staff") &&
      (await this.hasProjectScopedRole(
        actorUserId,
        payment.projectId,
        "material_staff"
      ));
    const cashAccount =
      PAYMENT_EXECUTABLE_STATUSES.has(payment.status) &&
      roleKeys.includes("comprehensive_director") &&
      typeof this.prisma.registeredFundAccount?.findUnique === "function"
        ? await this.prisma.registeredFundAccount.findUnique({
            where: { scopeKey: "public_cash" },
            select: { publicCashCustody: { select: { currentCustodianId: true } } }
          })
        : null;
    const canRecordPublicCashPayment =
      cashAccount?.publicCashCustody?.currentCustodianId === actorUserId;
    const needsPublicCashCustodianSetup = Boolean(
      PAYMENT_EXECUTABLE_STATUSES.has(payment.status) &&
      roleKeys.includes("comprehensive_director") &&
      !canRecordPublicCashPayment &&
      !cashAccount?.publicCashCustody?.currentCustodianId
    );
    const canWithdrawPaymentBeforeFirstApproval =
      approval && ["approval_pending", "in_progress"].includes(approval.status)
        ? await canWithdrawApprovalInstanceBeforeFirstApproval(this.prisma, approval)
        : false;
    const availableActions = this.paymentActions({
      procurement,
      versionHandlerUserId: version.handlerUserId,
      payment,
      approval,
      canWithdrawBeforeFirstApproval: canWithdrawPaymentBeforeFirstApproval,
      roleKeys,
      actorUserId,
      isProjectMaterialStaff,
      canManagePayer:
        isRealPaymentForm(payment, version) &&
        payerManagementReadModel({
          payment,
          approval,
          roleKeys,
          activeExecutionCount: activeExecutions.length
        }).enabled,
      remainingCompanyPaymentAmountCents,
      isProjectFinanceStaff: canFinanceExecute,
      canRecordPublicCashPayment,
      paymentFactConsistent:
        payment.paidAmountCents === actualPaidAmountCents,
      voucherFactConsistent: voucher.status !== "anomaly"
    });
    const currentTask = deriveSpotPaymentCurrentTask({
      payment,
      approval,
      discrepancy: taskDiscrepancy,
      actorUserId,
      roleKeys,
      projectScopedRoleKeys: isProjectFinanceStaff
        ? ["finance_staff"]
        : [],
      canRecordPublicCashPayment,
      paymentMethodCount: paymentMethods.length,
      availableActions
    });
    const usesRealPaymentForm = isRealPaymentForm(payment, version);
    const invoiceCoverage = invoiceCoverageUnavailable();
    const invoiceLedgerDetail = invoiceLedgerDetailUnavailable();
    const paymentInvoiceSummary =
      usesRealPaymentForm && this.paymentInvoices
        ? await this.paymentInvoices.summary(payment.id)
        : null;
    const canAppendInvoice = Boolean(
      usesRealPaymentForm &&
      this.pilot.isEnabled(payment.projectId) &&
      ["approved_in_progress", "closed", "abnormally_terminated"].includes(
        procurement.status
      ) &&
      payment.status !== "invalidated" &&
      payment.invalidatedAt === null &&
      Boolean(payment.paymentType) &&
      Boolean(payment.factsFrozenAt) &&
      activeExecutions.length > 0 &&
      roleKeys.some((role) =>
        [
          "material_staff",
          "material_director",
          "finance_director"
        ].includes(role)
      ) &&
      (actorUserId === payment.handlerUserId ||
        roleKeys.includes("material_director") ||
        roleKeys.includes("finance_director"))
    );
    const paymentInvoicesWithActions = paymentInvoiceSummary
      ? paymentInvoiceSummary.invoices.map((invoice) => ({
          ...invoice,
          availableActions: this.paymentInvoiceActions({
            procurement,
            payment,
            invoice,
            actorUserId,
            roleKeys,
            pilotEnabled: this.pilot.isEnabled(payment.projectId)
          })
        }))
      : null;
    const canInvalidateInvoice = Boolean(
      paymentInvoicesWithActions?.some((invoice) =>
        invoice.availableActions.some(
          (action) => action.key === "invalidate_invoice" && action.enabled
        )
      )
    );
    const paymentInvoice =
      paymentInvoiceSummary && paymentInvoicesWithActions
        ? {
            ...paymentInvoiceSummary,
            canAppend: canAppendInvoice,
            canInvalidate: canInvalidateInvoice,
            invoices: paymentInvoicesWithActions
          }
        : null;
    const materialIds = paymentLines.map((line) => line.procurementLineId);
    const materials = materialIds.length
      ? await this.prisma.spotProcurementLine.findMany({
          where: { id: { in: materialIds } },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        })
      : [];
    const materialById = new Map(materials.map((material) => [material.id, material]));
    const archiveFiles = archives.length
      ? await this.prisma.spotProcurementPaymentArchiveFile.findMany({
          where: { archiveId: { in: archives.map((archive) => archive.id) } },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        })
      : [];
    const archiveFilesByArchiveId = groupBy(archiveFiles, (archiveFile) => archiveFile.archiveId);
    const realPaymentFacts = usesRealPaymentForm
      ? realPaymentFactReadModel(payment, actualPaidAmountCents, paymentRefunds)
      : null;
    const payerManagement = usesRealPaymentForm
      ? payerManagementReadModel({
          payment,
          approval,
          roleKeys,
          activeExecutionCount: activeExecutions.length
        })
      : null;

    return {
      payment: {
        id: payment.id,
        code: payment.code,
        status: payment.status,
        statusLabel: paymentStatusLabel(payment.status),
        project: projectSummary(project),
        procurement: {
          id: procurement.id,
          code: procurement.code
        },
        procurementVersionId: payment.procurementVersionId,
        handler: userSummary(
          payment.handlerUserId,
          userById,
          "采购经办人待补充"
        ),
        submittedAt: isoOrNull(payment.submittedAt),
        approvedAt: isoOrNull(payment.approvedAt),
        invalidatedAt: isoOrNull(payment.invalidatedAt),
        invalidatedReason: payment.invalidatedReason,
        closedShortAt: isoOrNull((payment as { closedShortAt?: Date | null }).closedShortAt ?? null),
        closedShortReason: (payment as { closedShortReason?: string | null }).closedShortReason ?? null,
        draftOrigin: payment.draftOrigin ?? "legacy_unknown",
        sourcePaymentId: payment.sourcePaymentId,
        createdAt: payment.createdAt.toISOString(),
        updatedAt: payment.updatedAt.toISOString(),
        ...(usesRealPaymentForm
          ? {
              form: "real_payment",
              paymentType: payment.paymentType,
              paymentTypeLabel: paymentTypeLabel(payment.paymentType),
              merchantName: payment.merchantNameSnapshot,
              merchantPayeeMismatchNote: payment.merchantPayeeMismatchNote,
              payerAccountKind:
                payment.payerAccountKind ??
                (payment.payerCompanyEntityId ? "company" : null),
              payerCompanyEntityId: payment.payerCompanyEntityId ?? null,
              payerCompanyName:
                payment.payerCompanyNameSnapshot ??
                (payment.payerAccountKind === "public_cash"
                  ? "公共现金"
                  : payment.payerAccountKind === "pending"
                    ? "待付款时确定"
                    : null),
              paymentNote: payment.paymentNote ?? null,
              canRecordCompanyPayment: canFinanceExecute,
              companyExecutionMode: companyExecutionCapability.executionMode,
              requiresDirectorProxyReason:
                payment.payerAccountKind === "public_cash"
                  ? false
                  : companyExecutionCapability.requiresDirectorProxyReason,
              canRecordPublicCashPayment,
              needsPublicCashCustodianSetup,
              payee: {
                name: payment.payeeNameSnapshot,
                accountName: payment.payeeAccountNameSnapshot,
                primaryChannel: paymentChannels
                  .filter((channel) => channel.isPrimary)
                  .map(maskedPaymentChannelReadModel)
                  .at(0) ?? null
              },
              ...realPaymentFacts!,
              paymentFactConsistent:
                payment.paidAmountCents === actualPaidAmountCents,
              voucherStatus: voucher.status,
              voucherStatusLabel: voucher.label,
              payerManagement
            }
          : {
              form: "legacy",
              supplierName: procurement.supplierNameSnapshot,
              settlementAmountCents: moneyText(payment.settlementAmountCents),
              supplierBalanceAmountCents: moneyText(
                payment.supplierBalanceAmountCents
              ),
              companyPaymentAmountCents: moneyText(
                payment.companyPaymentAmountCents
              ),
              effectiveCompanyPaymentAmountCents: moneyText(
                effectiveCompanyPaymentAmountCents
              ),
              paidAmountCents: moneyText(actualPaidAmountCents),
              remainingCompanyPaymentAmountCents: moneyText(
                remainingCompanyPaymentAmountCents
              ),
              paymentFactConsistent:
                payment.paidAmountCents === actualPaidAmountCents,
              voucherStatus: voucher.status,
              voucherStatusLabel: voucher.label,
              executedSupplierBalanceAmountCents: moneyText(
                payment.executedSupplierBalanceAmountCents
              ),
              canceledAmountCents: moneyText(payment.canceledAmountCents),
              canceledCompanyPaymentAmountCents: moneyText(
                payment.canceledCompanyPaymentAmountCents
              ),
              canceledSupplierBalanceAmountCents: moneyText(
                payment.canceledSupplierBalanceAmountCents
              ),
              paymentPath: payment.paymentPath,
              paymentPathLabel: paymentPathLabel(payment.paymentPath),
              paymentMethod: payment.paymentMethod,
              paymentMethodLabel: paymentMethodLabel(payment.paymentMethod),
              payeeName: payment.payeeNameSnapshot,
              payeeAccountName: payment.payeeAccountNameSnapshot,
              payeeBankName: payment.payeeBankNameSnapshot,
              payeeBankAccountLast4: bankAccountLast4(
                payment.payeeBankAccountSnapshot
              ),
              expectedPaymentAt: isoOrNull(payment.expectedPaymentAt),
              paymentNote: payment.paymentNote,
              balanceOverrideReason: payment.balanceOverrideReason
            })
      },
      procurementVersion: versionReadModel(version, isRealProcurementForm(version)),
      approval: approvalSummary(approval),
      approvalTimeline: timeline,
      ...(usesRealPaymentForm
        ? {
            actualLines: Array.isArray(payment.actualLines) ? payment.actualLines : [],
            materials: paymentLines.map((line) => ({
              id: line.id,
              procurementLineId: line.procurementLineId,
              sortOrder: line.sortOrder,
              materialName:
                materialById.get(line.procurementLineId)?.materialName ?? "材料待补充",
              specification:
                materialById.get(line.procurementLineId)?.specification ?? null,
              unit: materialById.get(line.procurementLineId)?.unit ?? "—",
              approvedQuantity: line.approvedQuantitySnapshot.toString(),
              paymentQuantity: line.paymentQuantity.toString(),
              unitPrice: line.unitPrice.toString(),
              amountCents: moneyText(line.amountCents),
              expectedInvoiceCondition: line.expectedInvoiceCondition,
              expectedInvoiceConditionLabel: expectedInvoiceConditionLabel(
                line.expectedInvoiceCondition
              ),
              vatRateOptionId: line.vatRateOptionId,
              vatRateValue: line.vatRateValueSnapshot?.toString() ?? null,
              vatRateLabel: line.vatRateLabelSnapshot
            })),
            procurementMaterials: procurementMaterials.map((line) => ({
              id: line.id,
              sortOrder: line.sortOrder,
              materialName: line.materialName,
              specification: line.specification,
              unit: line.unit,
              approvedQuantity: line.quantity?.toString() ?? null,
              note: line.note
            })),
            paymentMethods: paymentMethods.map((method) => ({
              value: method.paymentMethod,
              label: paymentMethodLabel(method.paymentMethod)
            })),
            paymentChannels: paymentChannels.map(maskedPaymentChannelReadModel),
            receipt: receiptReadSummary(
              receipt,
              discrepancy,
              activeExecutions.length > 0
            ),
            discrepancy: discrepancyReadSummary(discrepancy, paymentRefunds),
            approvalOriginal: approvalOriginal
              ? {
                  documentId: approvalOriginal.id,
                  fileId: approvalOriginal.fileId,
                  templateKey: approvalOriginal.templateKey,
                  createdAt: approvalOriginal.createdAt.toISOString(),
                  immutable: true
                }
              : null,
            archives: archiveReadModels(archives, archiveFilesByArchiveId),
            archiveStatus: archiveStatusReadModel(
              payment,
              approvalOriginal,
              archives.at(0) ?? null
            )
          }
        : {
            composition: {
              settlementAmountCents: moneyText(payment.settlementAmountCents),
              supplierBalanceAmountCents: moneyText(
                payment.supplierBalanceAmountCents
              ),
              companyPaymentAmountCents: moneyText(
                payment.companyPaymentAmountCents
              )
            },
            companyPayment: {
        status: payment.status,
        statusLabel: companyPaymentStatusLabel(
          payment,
          actualPaidAmountCents
        ),
        approvedAmountCents: moneyText(
          effectiveCompanyPaymentAmountCents
        ),
        paidAmountCents: moneyText(actualPaidAmountCents),
        remainingAmountCents: moneyText(
          remainingCompanyPaymentAmountCents
        ),
        paymentFactConsistent:
          payment.paidAmountCents === actualPaidAmountCents,
        voucherStatus: voucher.status,
        voucherStatusLabel: voucher.label
            },
            balanceExecution: {
        requestedAmountCents: moneyText(
          payment.supplierBalanceAmountCents
        ),
        executedAmountCents: moneyText(
          payment.executedSupplierBalanceAmountCents
        ),
        reservationStatus: reservations[0]?.status ?? null
            }
          }),
      canRecordCompanyPayment: canFinanceExecute,
      canRecordPublicCashPayment,
      canVoidRemaining:
        payment.invalidatedAt === null &&
        ["approved_pending_payment", "partially_paid"].includes(payment.status) &&
        remainingCompanyPaymentAmountCents > 0n &&
        (payment.payerAccountKind === "public_cash"
          ? canRecordPublicCashPayment || roleKeys.includes("finance_director")
          : payment.payerAccountKind === "company"
            ? canFinanceExecute || roleKeys.includes("finance_director")
            : canFinanceExecute || canRecordPublicCashPayment || roleKeys.includes("finance_director")),
      canAppendInvoice,
      canInvalidateInvoice,
      needsPublicCashCustodianSetup,
      originalDebtorCompanyId: payment.originalDebtorCompanyId ?? null,
      originalDebtorCompanyName: payment.originalDebtorCompanyName ?? null,
      executions: executions.map((execution) => ({
        ...(execution.registeredOperationalPayment ? {
          actualPayerCompanyId: execution.registeredOperationalPayment.actualPayerCompanyId,
          actualPayerCompanyName: execution.registeredOperationalPayment.actualPayerName,
          relationshipEntryId:
            execution.registeredOperationalPayment.actualPayerCompanyId !== null &&
            execution.registeredOperationalPayment.originalDebtorCompanyId !== null &&
            execution.registeredOperationalPayment.actualPayerCompanyId !==
              execution.registeredOperationalPayment.originalDebtorCompanyId
              ? execution.registeredOperationalPayment.id
              : null,
        } : {}),
        id: execution.id,
        amountCents: moneyText(execution.amountCents),
        paidAt: execution.paidAt.toISOString(),
        paymentMethod: execution.paymentMethod,
        paymentMethodLabel: paymentMethodLabel(execution.paymentMethod),
        executedBy: userSummary(
          execution.executedByUserId,
          userById,
          "付款登记人待补充"
        ),
        voucherFileId: execution.voucherFileId,
        voucherFileName:
          (execution.voucherFileId
            ? fileById.get(execution.voucherFileId)?.originalName
            : null) ?? "未上传付款凭证",
        voidedAt: isoOrNull(execution.voidedAt),
        voidReason: execution.voidReason,
        active: execution.voidedAt === null,
        vouchers: executionVouchers
          .filter((voucher) => voucher.paymentExecutionId === execution.id)
          .map((voucher) => ({
            id: voucher.id,
            fileId: voucher.fileId,
            sortOrder: voucher.sortOrder
          }))
      })),
      evidenceFiles: usesRealPaymentForm
        ? paymentAttachments.flatMap((attachment) => {
            const file = fileById.get(attachment.fileId);
            return file
              ? [
                  evidenceFileReadModel(
                    file,
                    userById,
                    attachment.category,
                    attachment.id,
                    true
                  )
                ]
              : [];
          })
        : this.paymentEvidenceFiles(
            payment,
            activeExecutions,
            fileById,
            userById
          ),
      ...(usesRealPaymentForm
        ? { invoice: paymentInvoice ?? realInvoiceSummaryUnavailable() }
        : {
            invoiceCoverage,
            invoiceLedger: invoiceLedgerDetail,
            paymentInvoice,
            receipt: futureUnavailable()
          }),
      paymentPdf: {
        available:
          approval?.status === "approved" ||
          approval?.status === "approval_pending",
        businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        businessId: payment.id,
        disabledReason:
          approval?.status === "approved" ||
          approval?.status === "approval_pending"
            ? null
            : "付款审批发起后才可预览或下载审批单"
      },
      currentTask,
      availableActions,
      primaryAction: primaryActionKey(availableActions),
      disabledReasons: [
        ...disabledActionReasons(availableActions),
        ...(usesRealPaymentForm
          ? []
          : ["发票覆盖、无票确认和采购自动办结将在代码阶段 B 开放"])
      ]
    };
  }

  private async procurementIdsMatchingVersionKeyword(
    projectIds: string[],
    keyword: string
  ) {
    const [versions, linkedClaims] = await Promise.all([
      this.prisma.spotProcurementVersion.findMany({
        where: {
          OR: [
            { reason: { contains: keyword, mode: "insensitive" } },
            { note: { contains: keyword, mode: "insensitive" } }
          ]
        },
        select: { procurementId: true },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      }),
      typeof (this.prisma as { expenseClaimProcurementLink?: { findMany?: unknown } }).expenseClaimProcurementLink?.findMany === "function"
        ? this.prisma.expenseClaimProcurementLink.findMany({
            where: {
              spotProcurementId: { not: null },
              isActive: true,
              spotProcurement: { projectId: { in: projectIds } },
              expenseClaim: {
                OR: [
                  { code: { contains: keyword, mode: "insensitive" } },
                  { applicantNameSnapshot: { contains: keyword, mode: "insensitive" } },
                  { handledByNameSnapshot: { contains: keyword, mode: "insensitive" } },
                  { payeeNameSnapshot: { contains: keyword, mode: "insensitive" } }
                ]
              }
            },
            select: { spotProcurementId: true }
          })
        : Promise.resolve([])
    ]);
    const candidateIds = [
      ...new Set([
        ...versions.map((version) => version.procurementId),
        ...linkedClaims
          .map((link) => link.spotProcurementId)
          .filter((id): id is string => Boolean(id))
      ])
    ];
    if (!candidateIds.length) {
      return [];
    }
    const procurements = await this.prisma.spotProcurement.findMany({
      where: {
        id: { in: candidateIds },
        projectId: { in: projectIds }
      },
      select: { id: true }
    });
    return procurements.map((procurement) => procurement.id);
  }

  private async visibleProjectIdsForQuery(
    actorUserId: string,
    requestedProjectId?: string
  ) {
    const visibleProjectIds =
      await this.projectVisibility.visibleProjectIds(actorUserId);
    const projectId = optionalQueryText(requestedProjectId);
    return projectId
      ? visibleProjectIds.filter((visibleId) => visibleId === projectId)
      : visibleProjectIds;
  }

  private async scanAccessibleProcurements(
    where: Prisma.SpotProcurementWhereInput,
    actorUserId: string
  ) {
    const accessible: SpotProcurement[] = [];
    let cursorId: string | undefined;
    let scannedRows = 0;
    let sourceTruncated = false;

    while (scannedRows < LIST_SCAN_MAX_ROWS) {
      const remainingRows = LIST_SCAN_MAX_ROWS - scannedRows;
      const take =
        remainingRows <= LIST_SCAN_BATCH_SIZE
          ? remainingRows + 1
          : LIST_SCAN_BATCH_SIZE;
      const batch = await this.prisma.spotProcurement.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {})
      });
      if (!batch.length) break;
      const scannedBatch = batch.slice(0, remainingRows);
      scannedRows += scannedBatch.length;
      const allowedIds = await this.access.accessibleProcurementIds(
        scannedBatch.map((row) => row.id),
        actorUserId
      );
      accessible.push(
        ...scannedBatch.filter((row) => allowedIds.has(row.id))
      );
      if (batch.length > remainingRows) {
        sourceTruncated = true;
        break;
      }
      if (batch.length < take) break;
      cursorId = scannedBatch.at(-1)?.id;
      if (!cursorId) break;
    }

    return {
      rows: accessible,
      sourceTruncated
    };
  }

  private async scanAccessiblePayments(
    where: Prisma.SpotProcurementPaymentWhereInput,
    actorUserId: string
  ) {
    const accessible: SpotProcurementPayment[] = [];
    let cursorId: string | undefined;
    let scannedRows = 0;
    let sourceTruncated = false;

    while (scannedRows < LIST_SCAN_MAX_ROWS) {
      const remainingRows = LIST_SCAN_MAX_ROWS - scannedRows;
      const take =
        remainingRows <= LIST_SCAN_BATCH_SIZE
          ? remainingRows + 1
          : LIST_SCAN_BATCH_SIZE;
      const batch = await this.prisma.spotProcurementPayment.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {})
      });
      if (!batch.length) break;
      const scannedBatch = batch.slice(0, remainingRows);
      scannedRows += scannedBatch.length;
      const allowedIds = await this.access.accessiblePaymentIds(
        scannedBatch.map((row) => row.id),
        actorUserId
      );
      accessible.push(
        ...scannedBatch.filter((row) => allowedIds.has(row.id))
      );
      if (batch.length > remainingRows) {
        sourceTruncated = true;
        break;
      }
      if (batch.length < take) break;
      cursorId = scannedBatch.at(-1)?.id;
      if (!cursorId) break;
    }

    return {
      rows: accessible,
      sourceTruncated
    };
  }

  private purchaseTask(
    status: string,
    version: { requestProtocolVersion?: number },
    roles: RoleKey[],
    settlementSummary?: ReturnType<typeof summarizeProcurementSettlement>
  ) {
    const canHandleRole = roles.some(
      (role) => role === "material_staff" || role === "material_director"
    );
    const inProgressCount = settlementSummary?.inProgressCount ?? 0;
    const hasSettledRecords =
      (settlementSummary?.directPaymentCount ?? 0) > 0 ||
      (settlementSummary?.reimbursementCount ?? 0) > 0;
    if (status === "closed") {
      return {
        pending: false,
        canHandle: false,
        label: inProgressCount > 0 ? `已完成（待实付 ${inProgressCount} 笔）` : "已完成",
        requiresReceipt: false,
        note:
          inProgressCount > 0
            ? "采购已完成（不再新增付款或报销）；已生成的待付款单仍由出纳正常实付。"
            : null
      };
    }
    const pending =
      version.requestProtocolVersion === 2 && status === "approved_in_progress";
    if (!pending) {
      return {
        pending: false,
        canHandle: false,
        label: "暂无采购待办",
        requiresReceipt: false,
        note: null
      };
    }
    if (inProgressCount > 0) {
      return {
        pending: true,
        canHandle: canHandleRole,
        label: `采购结算中（进行中 ${inProgressCount} 笔）`,
        requiresReceipt: false,
        note: "已有在途直付或报销单办理中，可继续分批发起直接付款或垫付报销；买完后可标记采购完成（不影响已生成付款单的出纳实付）。"
      };
    }
    if (hasSettledRecords) {
      return {
        pending: true,
        canHandle: canHandleRole,
        label: "付款处理中",
        requiresReceipt: false,
        note: "当前关联付款/报销已完成办理，如无后续采购可标记采购完成。"
      };
    }
    return {
      pending: true,
      canHandle: canHandleRole,
      label: "待采购",
      requiresReceipt: false,
      note: "按审批需求线下采购；预计与实际差异供经办人核对，无收货登记。实际采购批次及付款在对应办理入口记录。"
    };
  }

  private async procurementListItems(
    rows: SpotProcurement[],
    actorUserId: string
  ) {
    if (!rows.length) return [];
    const projectIds = [...new Set(rows.map((row) => row.projectId))];
    const versionIds = rows
      .map((row) => row.currentVersionId)
      .filter((id): id is string => Boolean(id));
    const procurementIds = rows.map((row) => row.id);
    const [
      projects,
      versions,
      lines,
      payments,
      approvals,
      receipts,
      discrepancies,
      refunds,
      activeProcurementLinks,
      activeLegacyClaims,
      activeBatches,
      pendingRevisionVersions
    ] =
      await Promise.all([
        this.prisma.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, code: true, name: true }
        }),
        this.prisma.spotProcurementVersion.findMany({
          where: { id: { in: versionIds } }
        }),
        this.prisma.spotProcurementLine.findMany({
          where: { versionId: { in: versionIds } },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
        }),
        this.prisma.spotProcurementPayment.findMany({
          where: { procurementId: { in: procurementIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        }),
        versionIds.length
          ? this.prisma.approvalInstance.findMany({
              where: {
                businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.application,
                businessId: { in: versionIds }
              },
              orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
            })
          : Promise.resolve([]),
        this.prisma.spotProcurementReceipt.findMany({
          where: { procurementId: { in: procurementIds } },
          select: {
            id: true,
            procurementId: true,
            status: true,
            currentRevisionNo: true,
            handlerUserId: true,
            firstSubmittedAt: true,
            submittedAt: true,
            lockedAt: true,
            invalidatedAt: true,
            actualCostCents: true,
            updatedAt: true
          }
        }),
        this.prisma.spotProcurementDiscrepancy.findMany({
          where: {
            procurementId: { in: procurementIds },
            invalidatedAt: null
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        }),
        this.prisma.spotProcurementRefund.findMany({
          where: { procurementId: { in: procurementIds } },
          orderBy: [{ receivedAt: "asc" }, { id: "asc" }]
        }),
        typeof (this.prisma as { expenseClaimProcurementLink?: { findMany?: unknown } }).expenseClaimProcurementLink?.findMany === "function"
          ? this.prisma.expenseClaimProcurementLink.findMany({
              where: { spotProcurementId: { in: procurementIds }, isActive: true },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: {
                spotProcurementId: true,
                expenseClaimId: true,
                expenseClaim: {
                  select: {
                    id: true,
                    code: true,
                    status: true,
                    handledByUserId: true,
                    applicantNameSnapshot: true,
                    payeeNameSnapshot: true,
                    requestedAmountCents: true,
                    fundedAmountCents: true,
                    createdAt: true
                  }
                }
              }
            })
          : Promise.resolve([]),
        typeof (this.prisma as { expenseClaim?: { findMany?: unknown } }).expenseClaim?.findMany === "function"
          ? this.prisma.expenseClaim.findMany({
              where: {
                spotProcurementId: { in: procurementIds },
                voidedAt: null,
                status: { notIn: ["rejected", "voided", "withdrawn"] }
              },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: {
                id: true,
                code: true,
                status: true,
                handledByUserId: true,
                spotProcurementId: true,
                applicantNameSnapshot: true,
                payeeNameSnapshot: true,
                requestedAmountCents: true,
                fundedAmountCents: true,
                createdAt: true
              }
            })
          : Promise.resolve([]),
        typeof (this.prisma as { actualPurchaseBatch?: { findMany?: unknown } }).actualPurchaseBatch?.findMany === "function"
          ? this.prisma.actualPurchaseBatch.findMany({
              where: {
                kind: "spot_material",
                procurementId: { in: procurementIds }
              },
              select: { procurementId: true }
            })
          : Promise.resolve([]),
        typeof (this.prisma as { spotProcurementVersion?: { findMany?: unknown } }).spotProcurementVersion?.findMany === "function"
          ? this.prisma.spotProcurementVersion.findMany({
              where: {
                procurementId: { in: procurementIds },
                status: "approval_pending"
              },
              select: { procurementId: true, status: true }
            })
          : Promise.resolve([])
      ]);
    const pendingRevisionSpotIds = new Set(
      pendingRevisionVersions
        .filter((version) => version.status === "approval_pending")
        .map((version) => version.procurementId)
    );
    const listClaimIds = [
      ...new Set(activeProcurementLinks.map((link) => link.expenseClaimId))
    ];
    const siblingListLinks =
      listClaimIds.length > 0 &&
      typeof (this.prisma as { expenseClaimProcurementLink?: { findMany?: unknown } }).expenseClaimProcurementLink?.findMany === "function"
        ? await this.prisma.expenseClaimProcurementLink.findMany({
            where: { expenseClaimId: { in: listClaimIds }, isActive: true },
            select: { expenseClaimId: true }
          })
        : [];
    const listLinkedCountByClaimId = new Map<string, number>();
    for (const s of siblingListLinks) {
      listLinkedCountByClaimId.set(
        s.expenseClaimId,
        (listLinkedCountByClaimId.get(s.expenseClaimId) ?? 0) + 1
      );
    }
    type SpotListClaimRecord = {
      id: string;
      code: string;
      status: string;
      handledByUserId?: string;
      applicantNameSnapshot: string;
      payeeNameSnapshot: string | null;
      requestedAmountCents: bigint;
      fundedAmountCents: bigint;
      linkedProcurementCount: number;
      viaProcurementLink: boolean;
      createdAtMs: number;
    };
    const activeClaimsBySpotId = new Map<string, SpotListClaimRecord[]>();
    const addSpotListClaim = (spotId: string, claim: SpotListClaimRecord) => {
      const bucket = activeClaimsBySpotId.get(spotId) ?? [];
      const existingIndex = bucket.findIndex((item) => item.id === claim.id);
      if (existingIndex === -1) {
        bucket.push(claim);
      } else if (claim.viaProcurementLink && !bucket[existingIndex]!.viaProcurementLink) {
        bucket[existingIndex] = claim;
      }
      activeClaimsBySpotId.set(spotId, bucket);
    };
    for (const claim of activeLegacyClaims) {
      if (!claim.spotProcurementId) continue;
      addSpotListClaim(claim.spotProcurementId, {
        id: claim.id,
        code: claim.code,
        status: claim.status,
        handledByUserId: claim.handledByUserId,
        applicantNameSnapshot: claim.applicantNameSnapshot,
        payeeNameSnapshot: claim.payeeNameSnapshot ?? null,
        requestedAmountCents: claim.requestedAmountCents,
        fundedAmountCents: claim.fundedAmountCents ?? 0n,
        linkedProcurementCount: 1,
        viaProcurementLink: false,
        createdAtMs: claim.createdAt instanceof Date ? claim.createdAt.getTime() : 0
      });
    }
    for (const link of activeProcurementLinks) {
      if (!link.spotProcurementId) continue;
      addSpotListClaim(link.spotProcurementId, {
        id: link.expenseClaim.id,
        code: link.expenseClaim.code,
        status: link.expenseClaim.status,
        handledByUserId: link.expenseClaim.handledByUserId,
        applicantNameSnapshot: link.expenseClaim.applicantNameSnapshot,
        payeeNameSnapshot: link.expenseClaim.payeeNameSnapshot ?? null,
        requestedAmountCents: link.expenseClaim.requestedAmountCents,
        fundedAmountCents: link.expenseClaim.fundedAmountCents ?? 0n,
        linkedProcurementCount: listLinkedCountByClaimId.get(link.expenseClaim.id) ?? 1,
        viaProcurementLink: true,
        createdAtMs:
          link.expenseClaim.createdAt instanceof Date
            ? link.expenseClaim.createdAt.getTime()
            : 0
      });
    }
    for (const bucket of activeClaimsBySpotId.values()) {
      bucket.sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
    }
    const activeBatchSpotIds = new Set(activeBatches.map((b) => b.procurementId));
    const delegations = receipts.length
      ? await this.prisma.spotProcurementReceiptDelegation.findMany({
          where: {
            receiptId: { in: receipts.map((receipt) => receipt.id) },
            revokedAt: null
          },
          orderBy: [{ delegatedAt: "desc" }, { id: "desc" }]
        })
      : [];
    const [accessiblePaymentIds, activeExecutions] = await Promise.all([
      this.access.accessiblePaymentIds(
        payments.map((payment) => payment.id),
        actorUserId
      ),
      payments.length
        ? this.prisma.spotProcurementPaymentExecution.findMany({
            where: {
              paymentId: { in: payments.map((payment) => payment.id) },
              voidedAt: null
            }
          })
        : Promise.resolve([])
    ]);
    const actualPaidByPaymentId =
      sumActiveExecutionsByPaymentId(activeExecutions);
    const userIds = [
      ...new Set([
        ...rows.flatMap((row) => [row.applicantUserId, row.handlerUserId]),
        ...receipts.map((receipt) => receipt.handlerUserId),
        ...delegations.flatMap((delegation) => [
          delegation.delegatorUserId,
          delegation.delegateUserId
        ])
      ])
    ];
    const users = await this.loadUsers(userIds);
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const userById = new Map(users.map((user) => [user.id, user]));
    const approvalByBusinessId = latestApprovalByBusinessId(
      approvals,
      SPOT_PROCUREMENT_BUSINESS_TYPES.application
    );
    const linesByVersionId = groupBy(lines, (line) => line.versionId);
    const paymentsByProcurementId = groupBy(
      payments.filter((payment) => accessiblePaymentIds.has(payment.id)),
      (payment) => payment.procurementId
    );
    const allPaymentsByProcurementId = groupBy(
      payments,
      (payment) => payment.procurementId
    );
    const receiptByProcurementId = new Map(
      receipts.map((receipt) => [receipt.procurementId, receipt])
    );
    const activeDelegationByReceiptId = new Map<string, (typeof delegations)[number]>();
    for (const delegation of delegations) {
      if (!activeDelegationByReceiptId.has(delegation.receiptId)) {
        activeDelegationByReceiptId.set(delegation.receiptId, delegation);
      }
    }
    const activeProcApprovals = rows.flatMap((row) => {
      if (row.status !== "approval_pending" || !row.currentVersionId) return [];
      const version = versionById.get(row.currentVersionId);
      if (!version) return [];
      const approval = approvalByBusinessId.get(version.id);
      if (!approval || !["in_progress", "approval_pending"].includes(approval.status)) return [];
      return [{
        id: approval.id,
        businessId: version.id,
        businessType: approval.businessType || SPOT_PROCUREMENT_BUSINESS_TYPES.application,
        projectId: row.projectId,
        applicantUserId: approval.applicantUserId ?? row.applicantUserId ?? null,
        status: approval.status,
        currentNodeIndex: approval.currentNodeIndex,
        frozenNodes: approval.frozenNodes
      }];
    });
    const procPendingHandlersByApprovalId = await resolvePendingHandlersForInstances(
      this.prisma,
      activeProcApprovals,
      { prioritizeUserId: actorUserId }
    );
    const discrepancyByProcurementId = new Map<string, (typeof discrepancies)[number]>();
    for (const discrepancy of discrepancies) {
      if (!discrepancyByProcurementId.has(discrepancy.procurementId)) {
        discrepancyByProcurementId.set(discrepancy.procurementId, discrepancy);
      }
    }
    const invoiceCoverageByProcurementId = new Map<
      string,
      ReturnType<typeof invoiceCoverageUnavailable>
    >();

    const purchaseRoles = new Map(await Promise.all(projectIds.map(async projectId => [projectId, await currentSpotMaterialRoleKeys(this.prisma, actorUserId, await this.projectVisibility.effectiveRoleKeys(actorUserId, projectId))] as const)));
    return rows.flatMap((row) => {
      const project = projectById.get(row.projectId);
      const version = row.currentVersionId
        ? versionById.get(row.currentVersionId)
        : undefined;
      if (!project || !version) return [];
      const rowLines = linesByVersionId.get(version.id) ?? [];
      const visiblePayments = paymentsByProcurementId.get(row.id) ?? [];
      const allRowPayments = allPaymentsByProcurementId.get(row.id) ?? [];
      const isRealApplication = isCanonicalRealProcurementForm(
        row,
        version,
        rowLines
      );
      const realPayment = summarizeRealPaymentFacts(
        visiblePayments,
        actualPaidByPaymentId,
        refunds.filter(
          (refund) =>
            refund.procurementId === row.id &&
            refund.paymentId !== null &&
            accessiblePaymentIds.has(refund.paymentId)
        )
      );
      const currentPaymentId = uniqueVisibleCurrentPaymentId(
        allRowPayments,
        accessiblePaymentIds
      );
      const receipt = receiptByProcurementId.get(row.id) ?? null;
      const activeDelegation = receipt
        ? activeDelegationByReceiptId.get(receipt.id) ?? null
        : null;
      const receiptResponsibleUserId =
        receipt?.handlerUserId ?? row.handlerUserId;
      const hasActiveBatch = activeBatchSpotIds.has(row.id);
      const allRowClaims = activeClaimsBySpotId.get(row.id) ?? [];
      const rowClaims = allRowClaims.filter(
        (claim) => claim.status !== "draft" || claim.handledByUserId === actorUserId
      );
      const visibleActiveRowClaims = rowClaims.filter(
        (claim) => !["rejected", "voided", "withdrawn", "abandoned"].includes(claim.status)
      );
      const rowPrimaryMergedClaim = selectPrimaryMergedReimbursement(
        visibleActiveRowClaims
      );
      const rowMergedReimbursements = visibleActiveRowClaims.map((claim) => ({
        claimId: claim.id,
        claimCode: claim.code,
        claimStatus: claim.status,
        applicantName: claim.applicantNameSnapshot,
        payeeName: claim.payeeNameSnapshot ?? claim.applicantNameSnapshot,
        totalAmountCents: claim.requestedAmountCents.toString(),
        fundedAmountCents: claim.fundedAmountCents.toString(),
        linkedProcurementCount: claim.linkedProcurementCount,
        isMergedReimbursement: claim.linkedProcurementCount > 1
      }));
      const rowRefundByPaymentId = sumRefundsByPaymentId(
        refunds.filter((refund) => refund.procurementId === row.id)
      );
      const rowSettlementSummary = summarizeProcurementSettlement({
        estimatedTotalAmount: version.estimatedTotalAmount,
        approvedAmountCents: row.approvedAmountCents,
        lines: rowLines,
        payments: allRowPayments,
        draftPayments: visiblePayments,
        actualPaidByPaymentId,
        refundByPaymentId: rowRefundByPaymentId,
        linkedClaims: allRowClaims,
        draftLinkedClaims: rowClaims
      });
      const rowRoleKeys = purchaseRoles.get(row.projectId) ?? [];
      const rowCanInitiateAdvanceReimburse =
        actorUserId === row.applicantUserId ||
        actorUserId === row.handlerUserId ||
        rowRoleKeys.includes("material_director") ||
        rowRoleKeys.includes("material_staff") ||
        rowRoleKeys.includes("comprehensive_director") ||
        rowRoleKeys.includes("comprehensive_staff");
      const hasPendingRevision =
        pendingRevisionSpotIds.has(row.id) ||
        (version.status !== undefined && version.status !== "approved");
      const hasBlockingReceipt =
        receipt != null &&
        (receipt.invalidatedAt ?? null) === null &&
        (["submitted", "reviewed", "locked"].includes(receipt.status) ||
          (receipt.actualCostCents ?? 0n) > 0n);
      const rowAdvanceBlockedReason =
        row.status !== "approved_in_progress" ||
        row.closedAt != null ||
        row.abandonedAt != null ||
        row.voidedAt != null
          ? "当前零星采购状态不可发起垫付报销"
          : hasPendingRevision
            ? "存在审批中的修订版本，不能发起垫付报销"
            : hasBlockingReceipt
              ? "已确认收货成本，不能发起垫付报销"
              : hasActiveBatch
                ? "已登记实际采购批次，请走对应批次报销"
                : !rowCanInitiateAdvanceReimburse
                  ? "只有原采购发起人、经办人、物资岗或综合部可以发起关联垫付报销"
                  : null;
      const rowPurchaseTask = this.purchaseTask(
        row.status,
        version,
        rowRoleKeys,
        rowSettlementSummary
      );
      const receiptWorkbench = {
        materialSummary: procurementMaterialSummary(rowLines),
        approvedQuantitySummary: procurementQuantitySummary(rowLines),
        actualPaidAmountCents: isRealApplication
          ? realPayment.actualPaidAmountCents
          : summarizePayments(visiblePayments, actualPaidByPaymentId)
              .paidAmountCents,
        receiptResponsible: userSummary(
          receiptResponsibleUserId,
          userById,
          "收货责任人待补充"
        ),
        receiptDelegate: activeDelegation
          ? userSummary(
              activeDelegation.delegateUserId,
              userById,
              "受托人待补充"
            )
          : null,
        updatedAt: (receipt?.updatedAt ?? row.updatedAt).toISOString()
      };
      const procApproval = approvalByBusinessId.get(version.id) ?? null;
      const procResolvedHandlers = procApproval
        ? procPendingHandlersByApprovalId.get(procApproval.id)
        : undefined;
      const handlerName = userById.get(row.handlerUserId)?.name?.trim() || "";
      let procHandlerFields: PendingHandlerFields = {};
      if (row.status === "approval_pending" && procResolvedHandlers) {
        procHandlerFields = pickPendingHandlerFields(procResolvedHandlers);
      } else if (row.status === "draft") {
        procHandlerFields = {
          currentHandlerNames: handlerName ? [handlerName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "草稿待提交"
        };
      } else if (row.status === "returned" || row.status === "rejected") {
        procHandlerFields = {
          currentHandlerNames: handlerName ? [handlerName] : [],
          currentHandlerMode: "single",
          currentHandlerSubtitle: "已退回待修改"
        };
      }
      return [
        {
          id: row.id,
          code: row.code,
          project: projectSummary(project),
          reason: version.reason,
          applicant: userSummary(
            row.applicantUserId,
            userById,
            "采购申请人待补充"
          ),
          handler: userSummary(
            row.handlerUserId,
            userById,
            "采购经办人待补充"
          ),
          purchaseTask: rowPurchaseTask,
          settlementSummary: rowSettlementSummary,
          nextStepLabel: rowPurchaseTask.label,
          status: row.status,
          statusLabel: procurementStatusLabel(row.status),
          ...procHandlerFields,
          approval: approvalSummary(procApproval),
          receiptWorkbench,
          canAdvanceReimburse: rowAdvanceBlockedReason === null,
          advanceReimburseBlockedReason: rowAdvanceBlockedReason,
          mergedReimbursement: rowPrimaryMergedClaim
            ? {
                claimId: rowPrimaryMergedClaim.id,
                claimCode: rowPrimaryMergedClaim.code,
                claimStatus: rowPrimaryMergedClaim.status,
                applicantName: rowPrimaryMergedClaim.applicantNameSnapshot,
                payeeName:
                  rowPrimaryMergedClaim.payeeNameSnapshot ??
                  rowPrimaryMergedClaim.applicantNameSnapshot,
                totalAmountCents: rowPrimaryMergedClaim.requestedAmountCents.toString(),
                fundedAmountCents: rowPrimaryMergedClaim.fundedAmountCents.toString(),
                linkedProcurementCount: rowPrimaryMergedClaim.linkedProcurementCount,
                isMergedReimbursement: rowPrimaryMergedClaim.linkedProcurementCount > 1
              }
            : null,
          mergedReimbursements: rowMergedReimbursements,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          ...(isRealApplication
            ? {
                form: "real_application",
                applicationDepartment: version.applicationDepartmentSnapshot,
                applicationName: version.applicationNameSnapshot,
                purchaserName: version.purchaserNameSnapshot,
                purchaserDepartment: version.purchaserDepartmentNameSnapshot,
                requestedArrivalAt: version.requestedArrivalAt?.toISOString() ?? null,
                requestProtocolVersion: version.requestProtocolVersion,
                estimatedTotalAmount: version.estimatedTotalAmount?.toString() ?? null,
                payment: {
                  paymentId: currentPaymentId,
                  ...realPayment,
                  visibilityRestricted:
                    visiblePayments.length !== allRowPayments.length
                },
                receipt: receiptReadSummary(
                  receipt,
                  discrepancyByProcurementId.get(row.id) ?? null,
                  visiblePayments.some(
                    (payment) =>
                      (actualPaidByPaymentId.get(payment.id) ?? 0n) > 0n
                  )
                )
              }
            : {
                form: "legacy",
                supplierPartyId: row.supplierPartyId,
                supplierName: row.supplierNameSnapshot,
                approvedAmountCents: moneyText(row.approvedAmountCents),
                currentTotalAmountCents: moneyText(version.totalAmountCents),
                actualCostCents: null,
                actualCost: futureUnavailable(),
                invoiceComposition: invoiceComposition(rowLines),
                payment: {
                  ...summarizePayments(visiblePayments, actualPaidByPaymentId),
                  visibilityRestricted:
                    visiblePayments.length !== allRowPayments.length
                },
                receipt: futureUnavailable(),
                invoiceCoverage:
                  invoiceCoverageByProcurementId.get(row.id) ??
                  invoiceCoverageUnavailable()
              })
        }
      ];
    });
  }

  private async paymentListItems(
    rows: SpotProcurementPayment[],
    actorUserId: string,
    suppliedProjects?: Map<string, ProjectSummary>,
    suppliedProcurements?: Map<string, SpotProcurement>,
    suppliedUsers?: Map<string, UserNameRow>,
    suppliedRoleContexts?: Map<
      string,
      { effectiveRoleKeys: RoleKey[]; projectScopedRoleKeys: RoleKey[] }
    >
  ) {
    if (!rows.length) return [];
    const projectIds = [...new Set(rows.map((row) => row.projectId))];
    const procurementIds = [...new Set(rows.map((row) => row.procurementId))];
    const versionIds = [
      ...new Set(rows.map((row) => row.procurementVersionId))
    ];
    const [
      loadedProjects,
      loadedProcurements,
      loadedVersions,
      loadedVersionLines,
      approvals,
      loadedUsers,
      activeExecutions,
      paymentLines,
      paymentMethods,
      paymentInvoices,
      receipts,
      refunds,
      discrepancies,
      refundOwnerCandidates,
      roleContextByProjectId
    ] =
      await Promise.all([
        suppliedProjects
          ? Promise.resolve([])
          : this.prisma.project.findMany({
              where: { id: { in: projectIds } },
              select: { id: true, code: true, name: true }
            }),
        suppliedProcurements
          ? Promise.resolve([])
          : this.prisma.spotProcurement.findMany({
              where: { id: { in: procurementIds } }
            }),
        this.prisma.spotProcurementVersion.findMany({
          where: { id: { in: versionIds } },
          select: { id: true, procurementId: true, handlerUserId: true, totalAmountCents: true, reason: true, note: true }
        }),
        typeof this.prisma.spotProcurementLine?.findMany === "function"
          ? this.prisma.spotProcurementLine.findMany({
              where: { versionId: { in: versionIds } },
              orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
            })
          : Promise.resolve([]),
        this.prisma.approvalInstance.findMany({
          where: {
            businessType: SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
            businessId: { in: rows.map((row) => row.id) }
          },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
        }),
        suppliedUsers
          ? Promise.resolve([])
          : this.loadUsers([
              ...new Set(rows.map((row) => row.handlerUserId))
            ]),
        this.prisma.spotProcurementPaymentExecution.findMany({
          where: {
            paymentId: { in: rows.map((row) => row.id) },
            voidedAt: null
          }
        }),
        this.prisma.spotProcurementPaymentLine.findMany({
          where: { paymentId: { in: rows.map((row) => row.id) } },
          select: { paymentId: true, expectedInvoiceCondition: true }
        }),
        this.prisma.spotProcurementPaymentMethodOption.findMany({
          where: { paymentId: { in: rows.map((row) => row.id) } },
          select: { paymentId: true }
        }),
        this.prisma.spotProcurementPaymentInvoice.findMany({
          where: { paymentId: { in: rows.map((row) => row.id) } },
          select: { paymentId: true, fileId: true, status: true }
        }),
        this.prisma.spotProcurementReceipt.findMany({
          where: { procurementId: { in: procurementIds } },
          select: {
            id: true,
            procurementId: true,
            status: true,
            currentRevisionNo: true,
            firstSubmittedAt: true,
            submittedAt: true,
            lockedAt: true
          }
        }),
        this.prisma.spotProcurementRefund.findMany({
          where: { procurementId: { in: procurementIds } },
          select: {
            discrepancyId: true,
            procurementId: true,
            paymentId: true,
            amountCents: true,
            receivedAt: true
          }
        }),
        this.prisma.spotProcurementDiscrepancy.findMany({
          where: {
            procurementVersionId: { in: versionIds }
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        }),
        this.prisma.spotProcurementPayment.findMany({
          where: {
            procurementVersionId: { in: versionIds }
          },
          select: {
            id: true,
            procurementId: true,
            procurementVersionId: true,
            status: true,
            createdAt: true
          }
        }),
        suppliedRoleContexts
          ? Promise.resolve(suppliedRoleContexts)
          : this.paymentRoleContexts(actorUserId, projectIds)
      ]);
    const executionVouchers = activeExecutions.length
      ? await this.prisma.spotProcurementPaymentExecutionVoucher.findMany({
          where: {
            paymentExecutionId: {
              in: activeExecutions.map((execution) => execution.id)
            }
          },
          select: { paymentExecutionId: true, fileId: true }
        })
      : [];
    const projectById =
      suppliedProjects ??
      new Map(loadedProjects.map((project) => [project.id, project]));
    const procurementById =
      suppliedProcurements ??
      new Map(
        loadedProcurements.map((procurement) => [
          procurement.id,
          procurement
        ])
      );
    const versionById = new Map(
      loadedVersions.map((version) => [version.id, version])
    );
    const versionLinesByVersionId = groupBy(
      loadedVersionLines,
      (line) => line.versionId
    );
    const userById =
      suppliedUsers ??
      new Map(loadedUsers.map((user) => [user.id, user]));
    const approvalByBusinessId = latestApprovalByBusinessId(
      approvals,
      SPOT_PROCUREMENT_BUSINESS_TYPES.payment
    );
    const voucherFileIds = [
      ...new Set(
        [
          ...activeExecutions.flatMap((execution) =>
            execution.voucherFileId ? [execution.voucherFileId] : []
          ),
          ...executionVouchers.map((voucher) => voucher.fileId)
        ]
      )
    ];
    const voucherFiles = voucherFileIds.length
      ? await this.prisma.fileObject.findMany({
          where: { id: { in: voucherFileIds } },
          select: { id: true, storageStatus: true }
        })
      : [];
    const activeVoucherFileIds = new Set(
      voucherFiles
        .filter((file) => file.storageStatus === "active")
        .map((file) => file.id)
    );
    const voucherFilesByExecutionId = groupBy(
      executionVouchers,
      (executionVoucher) => executionVoucher.paymentExecutionId
    );
    const executionsByPaymentId = groupBy(
      activeExecutions,
      (execution) => execution.paymentId
    );
    const paymentLinesByPaymentId = groupBy(
      paymentLines,
      (line) => line.paymentId
    );
    const paymentMethodsByPaymentId = groupBy(
      paymentMethods,
      (method) => method.paymentId
    );
    const paymentInvoicesByPaymentId = groupBy(
      paymentInvoices,
      (invoice) => invoice.paymentId
    );
    const receiptByProcurementId = new Map(
      receipts.map((receipt) => [receipt.procurementId, receipt])
    );
    const discrepancyByCoordinate = new Map<
      string,
      (typeof discrepancies)[number]
    >();
    const discrepancyById = new Map(
      discrepancies.map((discrepancy) => [discrepancy.id, discrepancy])
    );
    for (const discrepancy of discrepancies) {
      const coordinate = procurementVersionCoordinate(
        discrepancy.procurementId,
        discrepancy.procurementVersionId
      );
      if (
        !discrepancy.invalidatedAt &&
        !discrepancyByCoordinate.has(coordinate)
      ) {
        discrepancyByCoordinate.set(coordinate, discrepancy);
      }
    }
    const paymentsByVersionCoordinate = groupBy(
      refundOwnerCandidates,
      (payment) =>
        procurementVersionCoordinate(
          payment.procurementId,
          payment.procurementVersionId
        )
    );
    const paymentIds = new Set(rows.map((payment) => payment.id));
    const refundsByPaymentId = new Map<
      string,
      Array<(typeof refunds)[number]>
    >();
    for (const refund of refunds) {
      const discrepancy = discrepancyById.get(refund.discrepancyId);
      const ownerPaymentId = refundOwnerPaymentId(
        refund,
        discrepancy ?? null,
        discrepancy
          ? paymentsByVersionCoordinate.get(
              procurementVersionCoordinate(
                discrepancy.procurementId,
                discrepancy.procurementVersionId
              )
            ) ?? []
          : []
      );
      if (!ownerPaymentId || !paymentIds.has(ownerPaymentId)) continue;
      const grouped = refundsByPaymentId.get(ownerPaymentId) ?? [];
      grouped.push(refund);
      refundsByPaymentId.set(ownerPaymentId, grouped);
    }
    const invoiceCoverageByPaymentId = new Map<
      string,
      ReturnType<typeof invoiceCoverageUnavailable>
    >();

    const hasAnyComprehensiveDirector = [...roleContextByProjectId.values()].some(
      (context) => context.effectiveRoleKeys.includes("comprehensive_director")
    );
    const listCashAccount =
      hasAnyComprehensiveDirector &&
      typeof this.prisma.registeredFundAccount?.findUnique === "function"
        ? await this.prisma.registeredFundAccount.findUnique({
            where: { scopeKey: "public_cash" },
            select: { publicCashCustody: { select: { currentCustodianId: true } } }
          })
        : null;
    const listCanRecordPublicCashPayment =
      listCashAccount?.publicCashCustody?.currentCustodianId === actorUserId;

    const activePaymentApprovals = rows.flatMap((row) => {
      if (row.status !== "approval_pending") return [];
      const approval = approvalByBusinessId.get(row.id);
      if (!approval || !["in_progress", "approval_pending"].includes(approval.status)) return [];
      return [{
        id: approval.id,
        businessId: row.id,
        businessType: approval.businessType || SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
        projectId: row.projectId,
        applicantUserId: approval.applicantUserId ?? row.handlerUserId ?? null,
        status: approval.status,
        currentNodeIndex: approval.currentNodeIndex,
        frozenNodes: approval.frozenNodes
      }];
    });
    const [
      paymentPendingHandlersByApprovalId,
      spotPaymentCashierHolders,
      approvedPaymentInstanceIds
    ] = await Promise.all([
      resolvePendingHandlersForInstances(this.prisma, activePaymentApprovals, {
        prioritizeUserId: actorUserId
      }),
      resolveRoleHolderNamesBatch(
        this.prisma,
        rows.flatMap((row) => {
          if (row.status !== "approved_pending_payment" && row.status !== "partially_paid") {
            return [];
          }
          const isPublicCash = row.payerAccountKind === "public_cash";
          return [{
            key: row.id,
            roleKeys: isPublicCash ? (["comprehensive_director"] as const) : (["finance_staff"] as const),
            projectId: row.projectId,
            scope: isPublicCash ? ("global" as const) : ("any" as const)
          }];
        })
      ),
      findApprovalInstanceIdsWithApprovals(this.prisma, activePaymentApprovals)
    ]);

    return rows.flatMap((row) => {
      const project = projectById.get(row.projectId);
      const procurement = procurementById.get(row.procurementId);
      const version = versionById.get(row.procurementVersionId);
      if (
        !project ||
        !procurement ||
        !version ||
        procurement.projectId !== row.projectId ||
        version.procurementId !== row.procurementId
      ) {
        throw new ConflictException(
          "零星采购付款关联事实不完整，请联系管理员核对"
        );
      }
      const effectiveCompany = nonNegative(
        row.companyPaymentAmountCents -
          row.canceledCompanyPaymentAmountCents
      );
      const rowExecutions = executionsByPaymentId.get(row.id) ?? [];
      const actualPaidAmountCents = rowExecutions.reduce(
        (total, execution) => total + execution.amountCents,
        0n
      );
      const voucher = voucherFact(
        rowExecutions,
        activeVoucherFileIds,
        voucherFilesByExecutionId
      );
      const rowRefunds = refundsByPaymentId.get(row.id) ?? [];
      const discrepancy =
        discrepancyByCoordinate.get(
          procurementVersionCoordinate(
            row.procurementId,
            row.procurementVersionId
          )
        ) ?? null;
      const taskDiscrepancy = paymentTaskDiscrepancy(
        row,
        discrepancy,
        paymentsByVersionCoordinate.get(
          procurementVersionCoordinate(
            row.procurementId,
            row.procurementVersionId
          )
        ) ?? []
      );
      const realPayment = isRealPaymentForm(row, version);
      const approval = approvalByBusinessId.get(row.id) ?? null;
      const roleContext = roleContextByProjectId.get(row.projectId) ?? {
        effectiveRoleKeys: [] as RoleKey[],
        projectScopedRoleKeys: [] as RoleKey[]
      };
      const remainingCompanyPaymentAmountCents = nonNegative(
        effectiveCompany - actualPaidAmountCents
      );
      const availableActions = this.paymentActions({
        procurement,
        versionHandlerUserId: version.handlerUserId ?? procurement.handlerUserId,
        payment: row,
        approval,
        canWithdrawBeforeFirstApproval:
          Boolean(approval && ["approval_pending", "in_progress"].includes(approval.status)) &&
          !approvedPaymentInstanceIds.has(approval!.id),
        roleKeys: roleContext.effectiveRoleKeys,
        actorUserId,
        isProjectMaterialStaff:
          roleContext.projectScopedRoleKeys.includes("material_staff"),
        canManagePayer:
          realPayment &&
          payerManagementReadModel({
            payment: row,
            approval,
            roleKeys: roleContext.effectiveRoleKeys,
            activeExecutionCount: rowExecutions.length
          }).enabled,
        remainingCompanyPaymentAmountCents,
        isProjectFinanceStaff: resolveCompanyExecutionCapability(
          roleContext.effectiveRoleKeys
        ).canExecute,
        canRecordPublicCashPayment: listCanRecordPublicCashPayment,
        paymentFactConsistent: row.paidAmountCents === actualPaidAmountCents,
        voucherFactConsistent: voucher.status !== "anomaly"
      });
      const currentTask = deriveSpotPaymentCurrentTask({
        payment: row,
        approval,
        discrepancy: taskDiscrepancy,
        actorUserId,
        roleKeys: roleContext.effectiveRoleKeys,
        projectScopedRoleKeys: roleContext.projectScopedRoleKeys,
        canRecordPublicCashPayment: listCanRecordPublicCashPayment,
        paymentMethodCount:
          paymentMethodsByPaymentId.get(row.id)?.length ?? 0,
        availableActions
      });
      return [
        {
          [PAYMENT_TASK_SORT_AT]: paymentTaskFactAt(
            row,
            approval,
            currentTask,
            taskDiscrepancy,
            voucher.status === "anomaly"
              ? earliestVoucherAnomalyAt(
                  rowExecutions,
                  activeVoucherFileIds,
                  voucherFilesByExecutionId
                )
              : null
          ),
          [PAYMENT_AMOUNT_FACTS]: {
            approvalAmountCents: nonNegative(
              (row.approvalAmountCents > 0n
                ? row.approvalAmountCents
                : row.settlementAmountCents) -
                (row.canceledCompanyPaymentAmountCents ?? 0n)
            ),
            actualPaidAmountCents,
            refundAmountCents: rowRefunds.reduce(
              (total, refund) => total + refund.amountCents,
              0n
            ),
            effective:
              ACTIVE_PAYMENT_STATUSES.has(row.status) &&
              row.invalidatedAt === null
          },
          id: row.id,
          code: row.code,
          procurement: {
            id: procurement.id,
            code: procurement.code
          },
          project: projectSummary(project),
          status: row.status,
          statusLabel: paymentStatusLabel(row.status),
          ...(() => {
            if (row.status === "approval_pending" && approval) {
              const resolved = paymentPendingHandlersByApprovalId.get(approval.id);
              if (resolved) {
                return pickPendingHandlerFields(resolved);
              }
            }
            if (row.status === "approved_pending_payment" || row.status === "partially_paid") {
              const holders = spotPaymentCashierHolders.get(row.id) ?? [];
              const isPublicCash = row.payerAccountKind === "public_cash";
              return {
                currentHandlerNames: holders,
                currentHandlerMode: holders.length > 1 ? ("any" as const) : ("single" as const),
                currentHandlerSubtitle: isPublicCash
                  ? "待公共现金保管人付款"
                  : row.status === "partially_paid"
                    ? "待出纳继续付款"
                    : "待出纳付款"
              };
            }
            const handlerName = userById.get(row.handlerUserId)?.name?.trim() || "";
            if (row.status === "returned" || row.status === "rejected") {
              return {
                currentHandlerNames: handlerName ? [handlerName] : [],
                currentHandlerMode: "single" as const,
                currentHandlerSubtitle: "已退回待修改"
              };
            }
            if (row.status === "draft") {
              return {
                currentHandlerNames: handlerName ? [handlerName] : [],
                currentHandlerMode: "single" as const,
                currentHandlerSubtitle: "草稿待提交"
              };
            }
            return {};
          })(),
          draftOrigin: row.draftOrigin ?? "legacy_unknown",
          sourcePaymentId: row.sourcePaymentId,
          companyPaymentStatusLabel: companyPaymentStatusLabel(
            row,
            actualPaidAmountCents
          ),
          approval: approvalSummary(approval),
          currentTask,
          handler: userSummary(
            row.handlerUserId,
            userById,
            "采购经办人待补充"
          ),
          voucherStatus: voucher.status,
          voucherStatusLabel: voucher.label,
          paymentFactConsistent:
            row.paidAmountCents === actualPaidAmountCents,
          procurementSummary: spotPaymentProcurementSummary(
            versionLinesByVersionId.get(row.procurementVersionId) ?? [],
            version,
            row
          ),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          ...(realPayment
            ? {
                form: "real_payment",
                paymentType: row.paymentType,
                paymentTypeLabel: paymentTypeLabel(row.paymentType),
                payerCompanyName: row.payerCompanyNameSnapshot,
                merchantName: row.merchantNameSnapshot,
                payee: {
                  name: row.payeeNameSnapshot,
                  accountName: row.payeeAccountNameSnapshot,
                  accountNumberLast4: bankAccountLast4(
                    row.payeeBankAccountSnapshot
                  )
                },
                ...realPaymentFactReadModel(
                  row,
                  actualPaidAmountCents,
                  rowRefunds
                ),
                receipt: receiptReadSummary(
                  receiptByProcurementId.get(row.procurementId) ?? null,
                  null,
                  rowExecutions.length > 0
                ),
                invoice: paymentInvoiceListSummary(
                  paymentLinesByPaymentId.get(row.id) ?? [],
                  paymentInvoicesByPaymentId.get(row.id) ?? []
                )
              }
            : {
                form: "legacy",
                supplierName: procurement.supplierNameSnapshot,
                paymentPath: row.paymentPath,
                paymentPathLabel: paymentPathLabel(row.paymentPath),
                payeeName: row.payeeNameSnapshot,
                approvalAmountCents: moneyText(
                  nonNegative(
                    (row.approvalAmountCents > 0n
                      ? row.approvalAmountCents
                      : row.settlementAmountCents) -
                      (row.canceledCompanyPaymentAmountCents ?? 0n)
                  )
                ),
                settlementAmountCents: moneyText(row.settlementAmountCents),
                supplierBalanceAmountCents: moneyText(
                  row.supplierBalanceAmountCents
                ),
                companyPaymentAmountCents: moneyText(
                  row.companyPaymentAmountCents
                ),
                effectiveCompanyPaymentAmountCents: moneyText(effectiveCompany),
                paidAmountCents: moneyText(actualPaidAmountCents),
                remainingCompanyPaymentAmountCents: moneyText(
                  remainingCompanyPaymentAmountCents
                ),
                executedSupplierBalanceAmountCents: moneyText(
                  row.executedSupplierBalanceAmountCents
                ),
                canceledAmountCents: moneyText(row.canceledAmountCents),
                invoiceCoverage:
                  invoiceCoverageByPaymentId.get(row.id) ??
                  invoiceCoverageUnavailable()
              })
        }
      ];
    });
  }

  private procurementActions(input: {
    materialRoleKeys: RoleKey[];
    procurement: SpotProcurement;
    currentVersion: SpotProcurementVersion;
    currentApproval: ApprovalInstance | null;
    currentPendingApprovalCount: number;
    canWithdrawBeforeFirstApproval?: boolean;
    delegatedReviewIndexes?: number[];
    roleKeys: RoleKey[];
    actorUserId: string;
    activePayments: SpotProcurementPayment[];
    allPayments: SpotProcurementPayment[];
    executions: SpotProcurementPaymentExecution[];
    executionHistory: SpotProcurementPaymentExecution[];
    paymentSummary: ReturnType<typeof summarizePayments>;
    currentPdfExists: boolean;
    versions: SpotProcurementVersion[];
    approvalInstances: ApprovalInstance[];
    receipt: Pick<
      SpotProcurementReceipt,
      "status" | "firstSubmittedAt" | "submittedAt" | "invalidatedAt"
    > | null;
    discrepancy: SpotProcurementDiscrepancy | null;
    refunds: SpotProcurementRefund[];
    reservations: Array<{ status: string }>;
    paymentArchives: SpotProcurementPaymentArchive[];
    abnormalTermination: {
      id: string;
      status: string;
      reason: string;
      requestedByUserId: string;
      requestedAt: Date;
      confirmedByUserId: string | null;
      confirmedAt: Date | null;
    } | null;
    hasActualPayment: boolean;
    hasPendingApprovalReimbursement?: boolean;
    pilotEnabled: boolean;
    canonicalRealRevisionSource: boolean;
  }): DetailActionReadModel[] {
    const isOwner =
      input.actorUserId === input.procurement.applicantUserId ||
      input.actorUserId === input.procurement.handlerUserId;
    const canCreate = input.materialRoleKeys.some((role) =>
      PROCUREMENT_CREATE_ROLES.has(role)
    );
    const reviewAccess =
      input.currentPendingApprovalCount === 1 &&
      input.currentApproval?.status === "approval_pending"
        ? approvalReviewAccessOnFrozenNode(
            input.currentApproval.frozenNodes,
            input.currentApproval.currentNodeIndex,
            input.roleKeys,
            input.actorUserId,
            input.currentApproval.applicantUserId,
            false
          )
        : null;
    const hasRevisionDownstreamFacts =
      input.allPayments.length > 0 || input.receipt !== null;
    const canMutateCurrentApplicationRevision =
      input.canonicalRealRevisionSource &&
      !hasRevisionDownstreamFacts;
    const canReview =
      canMutateCurrentApplicationRevision &&
      Boolean(reviewAccess?.canReview || input.delegatedReviewIndexes?.length);
    const canWithdraw =
      input.pilotEnabled &&
      canMutateCurrentApplicationRevision &&
      input.procurement.status === "approval_pending" &&
      input.currentVersion.status === "approval_pending" &&
      input.currentPendingApprovalCount === 1 &&
      input.currentApproval?.status === "approval_pending" &&
      input.currentApproval.applicantUserId ===
        input.procurement.applicantUserId &&
      input.actorUserId === input.procurement.applicantUserId &&
      input.canWithdrawBeforeFirstApproval !== false;
    const hasActualPayment = input.executions.some(
      (execution) => execution.voidedAt === null
    );
    const canVoid =
      input.procurement.status !== "closed" &&
      input.procurement.status !== "voided" &&
      input.roleKeys.some((role) => PROCUREMENT_VOID_ROLES.has(role)) &&
      !hasActualPayment &&
      input.activePayments.length === 0;
    const hasActivePayment = input.allPayments.some(
      (payment) =>
        payment.status === "draft" || ACTIVE_PAYMENT_STATUSES.has(payment.status)
    );
    const hasRecreatableSource = input.allPayments.some(
      (payment) =>
        payment.procurementVersionId === input.currentVersion.id &&
        payment.status === "invalidated" &&
        payment.submittedAt === null
    );
    const canCreateDirectPayment =
      input.pilotEnabled &&
      input.procurement.status === "approved_in_progress" &&
      input.currentVersion.status === "approved" &&
      (isOwner || canCreate);
    const hasPendingApprovalPayment = input.allPayments.some(
      (payment) => payment.status === "approval_pending"
    );
    const hasPendingApprovalReimbursement = Boolean(
      input.hasPendingApprovalReimbursement
    );
    const canCloseProcurement =
      input.pilotEnabled &&
      input.procurement.status === "approved_in_progress" &&
      input.currentVersion.status === "approved" &&
      !hasPendingApprovalPayment &&
      !hasPendingApprovalReimbursement &&
      (isOwner || canCreate || input.roleKeys.includes("project_manager"));
    const canCreatePayment =
      input.canonicalRealRevisionSource &&
      input.procurement.status === "approved_in_progress" &&
      input.currentVersion.status === "approved" &&
      input.actorUserId === input.procurement.handlerUserId &&
      canCreate &&
      !hasActivePayment &&
      hasRecreatableSource;
    const canCreateVersion =
      !(input.currentVersion.requestProtocolVersion === 2 && input.currentVersion.status === "approved") &&
      input.canonicalRealRevisionSource &&
      !["closed", "voided"].includes(input.procurement.status) &&
      ["approved", "rejected"].includes(input.currentVersion.status) &&
      isOwner &&
      canCreate &&
      !hasActualPayment &&
      input.activePayments.length === 0;
    const hasApprovalHistory =
      input.versions.some((version) => version.submittedAt !== null) ||
      input.approvalInstances.some(
        (approval) =>
          approval.businessType === SPOT_PROCUREMENT_BUSINESS_TYPES.application
      );
    const formalBlocker = procurementAbandonmentBlocker(input);
    const isSuperAdmin = input.roleKeys.includes("super_admin");
    const canAbandonAsAdmin = hasApprovalHistory && isSuperAdmin;
    const canAbandon =
      input.procurement.status === "draft" &&
      input.currentVersion.status === "draft" &&
      formalBlocker === null &&
      ((input.actorUserId === input.procurement.handlerUserId && canCreate) ||
        canAbandonAsAdmin);
    const abnormalTerminationBaseReady =
      input.pilotEnabled &&
      input.procurement.status === "approved_in_progress" &&
      input.hasActualPayment;
    const canRequestAbnormalTermination =
      abnormalTerminationBaseReady &&
      (input.abnormalTermination === null ||
        input.abnormalTermination.status === "rejected" ||
        input.abnormalTermination.status === "withdrawn") &&
      (input.actorUserId === input.procurement.handlerUserId ||
        input.roleKeys.includes("material_director"));
    const canConfirmAbnormalTermination =
      abnormalTerminationBaseReady &&
      input.abnormalTermination?.status === "requested" &&
      input.roleKeys.includes("finance_director");
    const canWithdrawAbnormalTermination =
      abnormalTerminationBaseReady &&
      input.abnormalTermination?.status === "requested" &&
      (input.actorUserId === input.abnormalTermination.requestedByUserId ||
        input.actorUserId === input.procurement.handlerUserId ||
        input.roleKeys.includes("material_director") ||
        input.roleKeys.includes("finance_director") ||
        input.roleKeys.includes("finance_staff"));

    return [
      detailAction({
        key: hasApprovalHistory
          ? "abandon_application"
          : "delete_pristine_draft",
        label: hasApprovalHistory ? "放弃采购申请" : "删除采购草稿",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.create",
        skipRoleCheck: canAbandonAsAdmin,
        enabled: canAbandon,
        disabledReason:
          formalBlocker ??
          "只有保留物资岗位的当前采购经办人或系统管理员可放弃采购草稿",
        requiresComment: hasApprovalHistory
      }),
      detailAction({
        key: "edit_draft",
        label: "编辑采购草稿",
        kind: "normal",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.create",
        enabled:
          canMutateCurrentApplicationRevision &&
          input.procurement.status === "draft" &&
          input.currentVersion.status === "draft" &&
          isOwner &&
          canCreate,
        disabledReason: !input.canonicalRealRevisionSource
          ? "旧版或混合采购申请仅支持只读，请联系管理员处理"
          : hasRevisionDownstreamFacts
            ? "当前采购已存在付款或收货事实，不能继续编辑"
          : "只有当前草稿的申请人或经办人可以编辑"
      }),
      detailAction({
        key: "submit_approval",
        label: "提交采购审批",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.create",
        enabled:
          canMutateCurrentApplicationRevision &&
          input.procurement.status === "draft" &&
          input.currentVersion.status === "draft" &&
          isOwner &&
          canCreate,
        disabledReason: !input.canonicalRealRevisionSource
          ? "旧版或混合采购申请仅支持只读，请联系管理员处理"
          : hasRevisionDownstreamFacts
            ? "当前采购已存在付款或收货事实，不能提交审批"
          : "采购草稿完整后由申请人或经办人提交"
      }),
      detailAction({
        key: "review_approval",
        label: "处理采购审批",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.approve",
        skipRoleCheck: true,
        enabled: canReview,
        requiresSelfReviewConfirmation: canReview && input.currentApproval?.applicantUserId === input.actorUserId,
        disabledReason:
          input.currentPendingApprovalCount > 1
            ? "当前采购存在多个待审批实例，请联系管理员处理"
            : !input.canonicalRealRevisionSource
              ? "旧版或混合采购申请仅支持只读，请联系管理员处理"
            : hasRevisionDownstreamFacts
              ? "当前采购已存在付款或收货事实，不能处理审批"
            : "当前账号不是本审批职责处理人"
      }),
      detailAction({
        key: "withdraw_approval",
        label: "撤回采购审批",
        kind: "normal",
        roleKeys: input.roleKeys,
        enabled: canWithdraw,
        disabledReason:
          input.currentPendingApprovalCount > 1
            ? "当前采购存在多个待审批实例，请联系管理员处理"
            : input.currentApproval?.status === "approval_pending" &&
                input.currentApproval.applicantUserId !==
                  input.procurement.applicantUserId
              ? "当前审批申请人与采购申请人不一致，请联系管理员处理"
            : !input.canonicalRealRevisionSource
              ? "旧版或混合采购申请暂不支持撤回，请联系管理员处理"
            : hasRevisionDownstreamFacts
              ? "当前采购已存在付款或收货事实，不能撤回审批"
            : !input.pilotEnabled
              ? "当前项目尚未开放零星采购办理"
              : "只有采购申请人可撤回唯一审批中的当前版本"
      }),
      detailAction({
        key: "create_direct_payment",
        label: "发起付款审批",
        kind: "primary",
        roleKeys: input.roleKeys,
        skipRoleCheck: true,
        enabled: canCreateDirectPayment,
        disabledReason:
          input.procurement.status !== "approved_in_progress"
            ? "采购审批通过后才能发起付款审批"
            : "只有原采购发起人、物资主管或同项目物资员可以发起零星材料付款审批"
      }),
      detailAction({
        key: "close_procurement",
        label: "标记采购完成",
        kind: "normal",
        roleKeys: input.roleKeys,
        skipRoleCheck: true,
        enabled: canCloseProcurement,
        disabledReason: hasPendingApprovalPayment
          ? "存在审批中的付款申请，请待审批结束后再标记完成"
          : hasPendingApprovalReimbursement
            ? "存在审批中的员工垫付报销，请待审批结束后再标记完成"
            : "只有办理中的采购可由发起人、物资岗或项目经理标记完成"
      }),
      detailAction({
        key: "create_payment_draft",
        label: "重新创建付款草稿",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.submit",
        enabled: canCreatePayment,
        disabledReason: !input.canonicalRealRevisionSource
          ? "旧版或混合采购申请不能进入新版付款流程"
          : "只有采购批准、原草稿已放弃且不存在活动付款时，当前采购经办人才可重新创建"
      }),
      detailAction({
        key: "create_version",
        label: "创建采购修订版本",
        kind: "normal",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.create",
        enabled: canCreateVersion,
        disabledReason: !input.canonicalRealRevisionSource
          ? "旧版或混合采购申请仅支持只读，请联系管理员处理"
          : "仅当前申请人或经办人可在无活动付款、无实际付款时修订已批准或已驳回版本"
      }),
      detailAction({
        key: "void_procurement",
        label: "撤销采购",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.void",
        enabled: canVoid,
        disabledReason: "已完成、已付款或仍有活动付款时不能撤销",
        requiresComment: true
      }),
      detailAction({
        key: "request_abnormal_termination",
        label: "发起异常终止",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.abnormal_termination.request",
        enabled: canRequestAbnormalTermination,
        disabledReason:
          input.abnormalTermination !== null
            ? "当前采购已存在异常终止处理事实"
            : !input.hasActualPayment
              ? "采购尚未发生真实付款，不能异常终止"
              : "只有办理中的采购可由当前经办人或本项目财务人员发起异常终止",
        requiresComment: true
      }),
      detailAction({
        key: "confirm_abnormal_termination",
        label: "确认异常终止",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.abnormal_termination.confirm",
        enabled: canConfirmAbnormalTermination,
        disabledReason:
          input.abnormalTermination?.status === "requested"
            ? "只有本项目财务主管可以确认异常终止"
            : "当前采购不存在待确认的异常终止申请"
      }),
      detailAction({
        key: "reject_abnormal_termination",
        label: "驳回异常终止",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.abnormal_termination.confirm",
        enabled: canConfirmAbnormalTermination,
        disabledReason:
          input.abnormalTermination?.status === "requested"
            ? "只有本项目财务主管可以驳回异常终止"
            : "当前采购不存在待确认的异常终止申请",
        requiresComment: true
      }),
      detailAction({
        key: "withdraw_abnormal_termination",
        label: "撤回异常终止",
        kind: "normal",
        roleKeys: input.roleKeys,
        skipRoleCheck: true,
        enabled: canWithdrawAbnormalTermination,
        disabledReason:
          input.abnormalTermination?.status === "requested"
            ? "只有异常终止发起人、采购经办人或物资主管可以撤回异常终止申请"
            : "当前采购不存在待确认的异常终止申请",
        requiresComment: false
      }),
      detailAction({
        key: "download_application_pdf",
        label: "下载采购审批单",
        kind: "normal",
        roleKeys: input.roleKeys,
        enabled: Boolean(input.currentApproval && (
          isParallelApprovalRound(input.currentApproval.frozenNodes)
            ? ["approved", "approval_pending"].includes(input.currentApproval.status)
            : input.currentApproval.status === "approved" && input.currentPdfExists
        )),
        disabledReason:
          input.currentApproval?.status === "approved"
            ? "正式采购审批单尚未生成，请稍后重试"
            : "采购审批完成后才可下载正式审批单",
        requiresPassword: true
      })
    ];
  }

  private paymentActions(input: {
    procurement?: Pick<SpotProcurement, "applicantUserId" | "handlerUserId">;
    versionHandlerUserId?: string;
    payment: SpotProcurementPayment;
    approval: ApprovalInstance | null;
    canWithdrawBeforeFirstApproval?: boolean;
    roleKeys: RoleKey[];
    actorUserId: string;
    isProjectMaterialStaff?: boolean;
    canManagePayer: boolean;
    remainingCompanyPaymentAmountCents: bigint;
    isProjectFinanceStaff: boolean;
    canRecordPublicCashPayment?: boolean;
    paymentFactConsistent: boolean;
    voucherFactConsistent: boolean;
  }): DetailActionReadModel[] {
    const isHandler = input.actorUserId === input.payment.handlerUserId;
    const isDirectV2Collaborator =
      input.payment.draftOrigin === "direct_v2" &&
      (isHandler ||
        input.actorUserId === input.procurement?.applicantUserId ||
        input.actorUserId === input.procurement?.handlerUserId ||
        input.roleKeys.includes("material_director") ||
        Boolean(input.isProjectMaterialStaff));
    const canManageDraft = isHandler || isDirectV2Collaborator;
    const skipDraftRoleCheck =
      input.payment.draftOrigin === "direct_v2" &&
      (isHandler ||
        input.actorUserId === input.procurement?.applicantUserId ||
        input.actorUserId === input.procurement?.handlerUserId);
    const reviewAccess =
      input.approval?.status === "approval_pending"
        ? approvalReviewAccessOnFrozenNode(
            input.approval.frozenNodes,
            input.approval.currentNodeIndex,
            input.roleKeys,
            input.actorUserId,
            input.approval.applicantUserId,
            false
          )
        : null;
    const isSuperAdmin = input.roleKeys.includes("super_admin");
    const canVoidAsAdminDraft =
      input.payment.status === "draft" && isSuperAdmin;
    const canVoid =
      PAYMENT_VOIDABLE_STATUSES.has(input.payment.status) &&
      (input.roleKeys.some((role) => PROCUREMENT_VOID_ROLES.has(role)) ||
        canVoidAsAdminDraft);
    const canExecuteByChannel =
      input.payment.payerAccountKind === "public_cash"
        ? Boolean(input.canRecordPublicCashPayment)
        : input.payment.payerAccountKind === "company"
          ? input.isProjectFinanceStaff
          : input.isProjectFinanceStaff ||
            Boolean(input.canRecordPublicCashPayment);
    const canExecute =
      PAYMENT_EXECUTABLE_STATUSES.has(input.payment.status) &&
      input.remainingCompanyPaymentAmountCents > 0n &&
      canExecuteByChannel &&
      input.paymentFactConsistent &&
      input.voucherFactConsistent;

    return [
      detailAction({
        key: "abandon_payment_draft",
        label: "删除付款草稿",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.submit",
        skipRoleCheck: skipDraftRoleCheck,
        enabled:
          input.payment.status === "draft" &&
          (input.payment.draftOrigin === "direct_v2"
            ? isHandler
            : canManageDraft),
        disabledReason: "只有当前采购经办人或有权物资岗可删除尚未提交的付款草稿",
        requiresComment: true
      }),
      detailAction({
        key: "edit_draft",
        label: "编辑付款草稿",
        kind: "normal",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.submit",
        skipRoleCheck: skipDraftRoleCheck,
        enabled: input.payment.status === "draft" && canManageDraft,
        disabledReason: "只有采购经办人或有权物资岗可以编辑付款草稿"
      }),
      detailAction({
        key: "manage_payer",
        label: "维护付款主体",
        kind: "normal",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.facts.manage",
        enabled: input.canManagePayer,
        disabledReason: "当前付款主体维护资格或付款状态不允许调整"
      }),
      detailAction({
        key: "submit_approval",
        label: "提交付款审批",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.submit",
        skipRoleCheck: skipDraftRoleCheck,
        enabled: input.payment.status === "draft" && canManageDraft,
        disabledReason:
          "付款信息与支撑附件完整后由经办人或有权物资岗提交"
      }),
      detailAction({
        key: "review_approval",
        label: "处理付款审批",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.approve",
        skipRoleCheck: true,
        enabled: Boolean(reviewAccess?.canReview),
        disabledReason: reviewAccess?.canAct
          ? "当前审批需要先确认本人申请的复核风险"
          : "当前账号不是本付款审批节点处理人",
        requiresSelfReviewConfirmation:
          reviewAccess?.requiresSelfReviewConfirmation ?? false
      }),
      detailAction({
        key: "withdraw_approval",
        label: "撤回付款审批",
        kind: "normal",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.submit",
        skipRoleCheck: skipDraftRoleCheck,
        enabled:
          input.payment.status === "approval_pending" &&
          Boolean(
            input.approval &&
              ["approval_pending", "in_progress"].includes(input.approval.status)
          ) &&
          isHandler &&
          input.actorUserId === input.approval?.applicantUserId &&
          (input.payment.draftOrigin === "direct_v2" ||
            input.versionHandlerUserId === undefined ||
            input.payment.handlerUserId === input.versionHandlerUserId) &&
          input.canWithdrawBeforeFirstApproval !== false,
        disabledReason:
          input.payment.status === "approval_pending" &&
          isHandler &&
          input.actorUserId === input.approval?.applicantUserId &&
          input.canWithdrawBeforeFirstApproval === false
            ? APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE
            : "只有发起审批的采购经办人可以撤回尚未审批的付款申请"
      }),
      detailAction({
        key: "record_execution",
        label: "登记公司实际付款",
        kind: "primary",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.payment.execute",
        enabled: canExecute,
        disabledReason:
          !input.paymentFactConsistent
            ? "付款累计与实际执行记录不一致，请先由管理员核对，禁止继续登记实付"
            : !input.voucherFactConsistent
              ? "已有实际付款缺少有效凭证，请先核对凭证事实，禁止继续登记实付"
              : "仅当前项目财务人员可对已批待付或部分已付申请登记实付",
        requiresPassword: true,
        requiresFile: true
      }),
      detailAction({
        key: "void_payment",
        label: "作废付款申请",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.void",
        skipRoleCheck: canVoidAsAdminDraft,
        enabled: canVoid,
        disabledReason: "仅项目经理或财务主管可在付款执行前作废",
        requiresComment: true
      }),
      detailAction({
        key: "download_payment_pdf",
        label: "下载付款审批单",
        kind: "normal",
        roleKeys: input.roleKeys,
        enabled:
          input.approval?.status === "approved" ||
          input.approval?.status === "approval_pending",
        disabledReason: "付款审批发起后才可预览或下载审批单",
        requiresPassword: true
      })
    ];
  }

  private paymentInvoiceActions(input: {
    procurement: Pick<SpotProcurement, "status">;
    payment: Pick<
      SpotProcurementPayment,
      | "status"
      | "invalidatedAt"
      | "paymentType"
      | "factsFrozenAt"
      | "handlerUserId"
    >;
    invoice: { status: string };
    actorUserId: string;
    roleKeys: RoleKey[];
    pilotEnabled: boolean;
  }): DetailActionReadModel[] {
    const actorCanAppend =
      input.actorUserId === input.payment.handlerUserId ||
      input.roleKeys.includes("material_director") ||
      input.roleKeys.includes("finance_director");
    const canInvalidate =
      input.pilotEnabled &&
      input.procurement.status === "approved_in_progress" &&
      input.payment.status !== "invalidated" &&
      input.payment.invalidatedAt === null &&
      Boolean(input.payment.paymentType) &&
      Boolean(input.payment.factsFrozenAt) &&
      actorCanAppend &&
      input.invoice.status === "active";

    return [
      detailAction({
        key: "invalidate_invoice",
        label: "作废发票附件",
        kind: "danger",
        roleKeys: input.roleKeys,
        requiredAction: "spot_procurement.invoice.append",
        enabled: canInvalidate,
        disabledReason:
          input.invoice.status !== "active"
            ? "该付款发票附件已经作废"
            : input.procurement.status !== "approved_in_progress"
              ? "采购完成或异常终止后不能作废既有附件"
              : "只有采购经办人或本项目财务人员可作废已冻结付款的发票附件",
        requiresComment: true
      })
    ];
  }

  private paymentEvidenceFiles(
    payment: SpotProcurementPayment,
    executions: SpotProcurementPaymentExecution[],
    fileById: Map<string, FileObject>,
    userById: Map<string, UserNameRow>
  ) {
    const references = [
      payment.supportingAttachmentFileId
        ? {
            id: `support:${payment.id}`,
            fileId: payment.supportingAttachmentFileId,
            purpose: "付款支撑附件"
          }
        : null,
      payment.merchantPaymentProofFileId
        ? {
            id: `merchant-proof:${payment.id}`,
            fileId: payment.merchantPaymentProofFileId,
            purpose: "商家付款证明"
          }
        : null,
      ...executions.flatMap((execution) =>
        execution.voucherFileId
          ? [
              {
                id: `voucher:${execution.id}`,
                fileId: execution.voucherFileId,
                purpose: "公司实际付款凭证"
              }
            ]
          : []
      )
    ].filter(
      (
        reference
      ): reference is { id: string; fileId: string; purpose: string } =>
        Boolean(reference)
    );
    return references.flatMap((reference) => {
      const file = fileById.get(reference.fileId);
      if (!file) return [];
      return [
        evidenceFileReadModel(
          file,
          userById,
          reference.purpose,
          reference.id,
          true
        )
      ];
    });
  }

  private async realProcurementInvoiceSummary(
    payments: SpotProcurementPayment[]
  ) {
    const payment = payments.find((candidate) => isRealPaymentForm(candidate));
    if (!payment || !this.paymentInvoices) {
      return realInvoiceSummaryUnavailable();
    }
    return this.paymentInvoices.summary(payment.id);
  }

  private async loadUsers(userIds: string[]) {
    return userIds.length
      ? this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true }
        })
      : [];
  }

  private async eligibleHandlerOptions(projectId: string) {
    const eligibleRoleKeys = [...PROCUREMENT_CREATE_ROLES];
    const positions = await this.prisma.position.findMany({
      where: { key: { in: eligibleRoleKeys } },
      select: { id: true, key: true }
    });
    const roleKeyByPositionId = new Map(
      positions.map((position) => [
        position.id,
        position.key as RoleKey
      ])
    );
    const [assignments, memberships] = await Promise.all([
      positions.length
        ? this.prisma.userPosition.findMany({
            where: {
              positionId: { in: positions.map((position) => position.id) },
              OR: [{ projectId: null }, { projectId }]
            },
            select: {
              userId: true,
              positionId: true,
              projectId: true
            }
          })
        : Promise.resolve([]),
      this.prisma.projectMember.findMany({
        where: {
          projectId,
          positionKey: { in: eligibleRoleKeys }
        },
        select: { userId: true, positionKey: true }
      })
    ]);
    const roleKeysByUserId = new Map<string, Set<RoleKey>>();
    for (const assignment of assignments) {
      const roleKey = roleKeyByPositionId.get(assignment.positionId);
      if (!roleKey) continue;
      if (
        assignment.projectId === null &&
        !GLOBAL_BUSINESS_ROLE_KEYS.includes(roleKey)
      ) {
        continue;
      }
      const roleKeys =
        roleKeysByUserId.get(assignment.userId) ?? new Set<RoleKey>();
      roleKeys.add(roleKey);
      roleKeysByUserId.set(assignment.userId, roleKeys);
    }
    for (const membership of memberships) {
      const roleKey = membership.positionKey as RoleKey;
      if (!PROCUREMENT_CREATE_ROLES.has(roleKey)) continue;
      const roleKeys =
        roleKeysByUserId.get(membership.userId) ?? new Set<RoleKey>();
      roleKeys.add(roleKey);
      roleKeysByUserId.set(membership.userId, roleKeys);
    }
    const userIds = [...roleKeysByUserId.keys()];
    if (!userIds.length) return [];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds }, isActive: true },
      select: { id: true, name: true }
    });
    return users
      .map((user) => ({
        id: user.id,
        name: user.name,
        roleKeys: [...(roleKeysByUserId.get(user.id) ?? [])].sort()
      }))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name, "zh-CN") ||
          left.id.localeCompare(right.id)
      );
  }

  private async paymentRoleContexts(
    actorUserId: string,
    projectIds: string[]
  ) {
    const [assignments, memberships] = await Promise.all([
      this.prisma.userPosition.findMany({
        where: {
          userId: actorUserId,
          OR: [{ projectId: null }, { projectId: { in: projectIds } }]
        },
        select: { positionId: true, projectId: true }
      }),
      this.prisma.projectMember.findMany({
        where: { userId: actorUserId, projectId: { in: projectIds } },
        select: { projectId: true, positionKey: true }
      })
    ]);
    const positionIds = [
      ...new Set(assignments.map((assignment) => assignment.positionId))
    ];
    const positions = positionIds.length
      ? await this.prisma.position.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true }
        })
      : [];
    const positionKeyById = new Map(
      positions.map((position) => [position.id, position.key as RoleKey])
    );
    const globalRoleKeys = assignments
      .filter((assignment) => assignment.projectId === null)
      .map((assignment) => positionKeyById.get(assignment.positionId))
      .filter((role): role is RoleKey => Boolean(role));
    const contexts = new Map<
      string,
      { effectiveRoleKeys: RoleKey[]; projectScopedRoleKeys: RoleKey[] }
    >();
    for (const projectId of projectIds) {
      const projectScopedRoleKeys = [
        ...assignments
          .filter((assignment) => assignment.projectId === projectId)
          .map((assignment) => positionKeyById.get(assignment.positionId))
          .filter((role): role is RoleKey => Boolean(role)),
        ...memberships
          .filter((membership) => membership.projectId === projectId)
          .map((membership) => membership.positionKey as RoleKey)
      ];
      contexts.set(projectId, {
        effectiveRoleKeys: resolveEffectiveRoleKeys(
          globalRoleKeys,
          projectScopedRoleKeys
        ),
        projectScopedRoleKeys: [...new Set(projectScopedRoleKeys)]
      });
    }
    return contexts;
  }

  private async hasProjectScopedRole(
    actorUserId: string,
    projectId: string,
    roleKey: RoleKey
  ) {
    const [assignments, memberships] = await Promise.all([
      this.prisma.userPosition.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionId: true }
      }),
      this.prisma.projectMember.findMany({
        where: { userId: actorUserId, projectId, positionKey: roleKey },
        select: { id: true },
        take: 1
      })
    ]);
    if (memberships.length) return true;
    if (!assignments.length) return false;
    const position = await this.prisma.position.findFirst({
      where: {
        id: { in: assignments.map((assignment) => assignment.positionId) },
        key: roleKey
      },
      select: { id: true }
    });
    return Boolean(position);
  }
}

function approvalSummary(
  approval: ApprovalInstance | null | undefined
): ApprovalSummary {
  if (!approval) {
    return {
      status: "not_started",
      statusLabel: "尚未发起审批",
      currentNodeName: "尚未发起审批",
      currentRoleKeys: []
    };
  }
  const currentRoleKeys =
    approval.status === "approval_pending"
      ? activeApprovalNodeIndexes(approval.frozenNodes, approval.currentNodeIndex).flatMap(index =>
          pendingRoleKeysForFrozenApprovalNode(approval.frozenNodes, index))
      : [];
  const currentNodeName =
    approval.status === "approval_pending"
      ? frozenNodeName(approval)
      : approval.status === "approved"
        ? "审批完成"
        : approvalStatusLabel(approval.status);
  return {
    status: approval.status,
    statusLabel: approvalStatusLabel(approval.status),
    currentNodeName,
    currentRoleKeys
  };
}

function paymentWorkbenchView(value?: string): SpotPaymentWorkbenchView {
  const normalized = optionalQueryText(value) ?? "mine";
  if (
    !SPOT_PAYMENT_WORKBENCH_VIEWS.includes(
      normalized as SpotPaymentWorkbenchView
    )
  ) {
    throw new BadRequestException("零星采购付款工作台视图不正确");
  }
  return normalized as SpotPaymentWorkbenchView;
}

function procurementVersionCoordinate(
  procurementId: string,
  procurementVersionId: string
) {
  return `${procurementId}\u0000${procurementVersionId}`;
}

type RefundOwnerPayment = Pick<
  SpotProcurementPayment,
  "id" | "procurementId" | "procurementVersionId" | "status" | "createdAt"
>;

function refundOwnerPaymentId(
  refund: Pick<
    SpotProcurementRefund,
    "discrepancyId" | "procurementId" | "paymentId"
  >,
  discrepancy: Pick<
    SpotProcurementDiscrepancy,
    "id" | "procurementId" | "procurementVersionId"
  > | null,
  payments: RefundOwnerPayment[]
) {
  if (refund.paymentId !== null) return refund.paymentId;
  if (
    !discrepancy ||
    discrepancy.id !== refund.discrepancyId ||
    discrepancy.procurementId !== refund.procurementId
  ) {
    return null;
  }
  return spotPaymentRefundOwnerId(discrepancy, payments);
}

function paymentTaskDiscrepancy(
  payment: Pick<SpotProcurementPayment, "id">,
  discrepancy: SpotProcurementDiscrepancy | null,
  payments: RefundOwnerPayment[]
) {
  if (
    discrepancy?.status !== "awaiting_refund" ||
    discrepancy.resolutionType !== "full_refund"
  ) {
    return discrepancy;
  }
  return spotPaymentRefundOwnerId(discrepancy, payments) === payment.id
    ? discrepancy
    : null;
}

function paymentTaskFactAt(
  payment: SpotProcurementPayment,
  approval: ApprovalInstance | null,
  currentTask: SpotPaymentCurrentTask,
  discrepancy: SpotProcurementDiscrepancy | null,
  voucherAnomalyAt: Date | null
) {
  if (currentTask.key === "record_refund") {
    return discrepancy?.updatedAt ?? discrepancy?.createdAt ?? payment.updatedAt;
  }
  if (currentTask.key === "view_only" && voucherAnomalyAt) {
    return voucherAnomalyAt;
  }
  if (currentTask.key === "review_payment") {
    return approval?.updatedAt ?? payment.updatedAt;
  }
  if (currentTask.key === "record_execution") {
    return payment.approvedAt ?? payment.updatedAt;
  }
  if (currentTask.key === "complete_payment_draft") {
    return payment.createdAt;
  }
  return payment.updatedAt;
}

function earliestVoucherAnomalyAt(
  executions: Array<
    Pick<
      SpotProcurementPaymentExecution,
      "id" | "paidAt" | "createdAt" | "voucherFileId"
    >
  >,
  activeVoucherFileIds: ReadonlySet<string>,
  voucherFilesByExecutionId: ReadonlyMap<
    string,
    Array<{ fileId: string }>
  >
) {
  return executions
    .filter(
      (execution) =>
        !executionHasActiveVoucher(
          execution,
          activeVoucherFileIds,
          voucherFilesByExecutionId
        )
    )
    .reduce<Date | null>((earliest, execution) => {
      const factAt = execution.paidAt ?? execution.createdAt;
      return !earliest || factAt.getTime() < earliest.getTime()
        ? factAt
        : earliest;
    }, null);
}

function comparePaymentWorkbenchItems(
  left: {
    id: string;
    currentTask: SpotPaymentCurrentTask;
    [PAYMENT_TASK_SORT_AT]: Date;
  },
  right: {
    id: string;
    currentTask: SpotPaymentCurrentTask;
    [PAYMENT_TASK_SORT_AT]: Date;
  }
) {
  return (
    right.currentTask.priority - left.currentTask.priority ||
    left[PAYMENT_TASK_SORT_AT].getTime() -
      right[PAYMENT_TASK_SORT_AT].getTime() ||
    left.id.localeCompare(right.id)
  );
}

function spotPaymentProcurementSummary(
  lines: readonly SpotProcurementLine[],
  version: { reason?: string | null; note?: string | null },
  payment: { paymentNote?: string | null }
): string | null {
  const materialSummary = lines.length > 0 ? procurementMaterialSummary(lines) : null;
  const reason = version.reason?.trim() || null;
  const note = payment.paymentNote?.trim() || version.note?.trim() || null;
  if (materialSummary && reason) {
    return reason.includes(materialSummary) ? reason : `${materialSummary} · ${reason}`;
  }
  return reason ?? materialSummary ?? note;
}

function sortSpotPaymentWorkbenchItems<
  T extends {
    id: string;
    code: string;
    createdAt: string;
    updatedAt: string;
    currentTask: SpotPaymentCurrentTask;
    [PAYMENT_TASK_SORT_AT]: Date;
    [PAYMENT_AMOUNT_FACTS]: {
      approvalAmountCents: bigint;
      actualPaidAmountCents: bigint;
      refundAmountCents: bigint;
    };
  }
>(
  items: T[],
  view: SpotPaymentWorkbenchView,
  normalizedSort: NormalizedLedgerExportQuery
) {
  const field = normalizedSort.sortField;
  if (!field) {
    if (view === "mine") {
      items.sort(comparePaymentWorkbenchItems);
      return;
    }
    items.sort(
      (left, right) =>
        Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
        left.id.localeCompare(right.id)
    );
    return;
  }
  const factor = normalizedSort.sortDirection === "asc" ? 1 : -1;
  if (field === "createdAt") {
    items.sort(
      (left, right) =>
        (Date.parse(left.createdAt) - Date.parse(right.createdAt)) * factor ||
        left.id.localeCompare(right.id)
    );
    return;
  }
  if (field === "updatedAt") {
    items.sort(
      (left, right) =>
        (Date.parse(left.updatedAt) - Date.parse(right.updatedAt)) * factor ||
        left.id.localeCompare(right.id)
    );
    return;
  }
  if (
    field === "requestedAmount" ||
    field === "approvalAmount" ||
    field === "approvalAmountCents"
  ) {
    items.sort((left, right) => {
      const av = left[PAYMENT_AMOUNT_FACTS].approvalAmountCents;
      const bv = right[PAYMENT_AMOUNT_FACTS].approvalAmountCents;
      return (
        (av > bv ? 1 : av < bv ? -1 : 0) * factor ||
        Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
        left.id.localeCompare(right.id)
      );
    });
    return;
  }
  if (field === "code") {
    items.sort(
      (left, right) =>
        left.code.localeCompare(right.code, "zh-CN") * factor ||
        left.id.localeCompare(right.id)
    );
    return;
  }
  if (field === "task") {
    items.sort(comparePaymentWorkbenchItems);
    return;
  }
  items.sort(
    (left, right) =>
      Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
      left.id.localeCompare(right.id)
  );
}

function stripPaymentInternalFacts<
  T extends {
    id: string;
    status: string;
    currentTask: SpotPaymentCurrentTask;
    [PAYMENT_TASK_SORT_AT]: Date;
    [PAYMENT_AMOUNT_FACTS]: {
      approvalAmountCents: bigint;
      actualPaidAmountCents: bigint;
      refundAmountCents: bigint;
      effective: boolean;
    };
  }
>(item: T): {
  id: string;
  status: string;
  currentTask: SpotPaymentCurrentTask;
  [key: string]: unknown;
} {
  const {
    [PAYMENT_TASK_SORT_AT]: _taskSortAt,
    [PAYMENT_AMOUNT_FACTS]: _amountFacts,
    ...readModel
  } = item;
  void _taskSortAt;
  void _amountFacts;
  return readModel;
}

function paymentAmountSummary(
  items: Array<{
    [PAYMENT_AMOUNT_FACTS]: {
      approvalAmountCents: bigint;
      actualPaidAmountCents: bigint;
      refundAmountCents: bigint;
      effective: boolean;
    };
  }>,
  complete: boolean
): SpotPaymentListAmountSummary {
  // 严格只汇总有效付款单（排除草稿、已撤回、已退回、已驳回、已作废与已失效），
  // 防止撤回/退回产生克隆单后导致列表顶部合计翻倍。
  const effectiveItems = items.filter(
    (item) => item[PAYMENT_AMOUNT_FACTS].effective
  );
  const totals = effectiveItems.reduce(
    (sum, item) => ({
      approvalAmountCents:
        sum.approvalAmountCents +
        item[PAYMENT_AMOUNT_FACTS].approvalAmountCents,
      actualPaidAmountCents:
        sum.actualPaidAmountCents +
        item[PAYMENT_AMOUNT_FACTS].actualPaidAmountCents,
      refundAmountCents:
        sum.refundAmountCents + item[PAYMENT_AMOUNT_FACTS].refundAmountCents
    }),
    {
      approvalAmountCents: 0n,
      actualPaidAmountCents: 0n,
      refundAmountCents: 0n
    }
  );
  return {
    approvalAmountCents: totals.approvalAmountCents.toString(),
    actualPaidAmountCents: totals.actualPaidAmountCents.toString(),
    refundAmountCents: totals.refundAmountCents.toString(),
    netPaidAmountCents: (
      totals.actualPaidAmountCents - totals.refundAmountCents
    ).toString(),
    complete
  };
}

function frozenNodeName(approval: ApprovalInstance) {
  if (isParallelApprovalRound(approval.frozenNodes)) return "多人审批";
  if (!Array.isArray(approval.frozenNodes)) return "审批环节";
  const node = approval.frozenNodes[approval.currentNodeIndex];
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return "审批环节";
  }
  return formatApprovalNodeName(node as Record<string, unknown>);
}

function approvalStatusLabel(status: string) {
  const labels: Record<string, string> = {
    approval_pending: "审批中",
    approved: "审批通过",
    rejected: "已驳回",
    returned: "已退回",
    withdrawn: "已撤回",
    voided: "已作废"
  };
  return labels[status] ?? "审批状态待核对";
}

function latestApprovalByBusinessId(
  approvals: ApprovalInstance[],
  businessType: string
) {
  const result = new Map<string, ApprovalInstance>();
  for (const approval of approvals) {
    if (
      approval.businessType === businessType &&
      !result.has(approval.businessId)
    ) {
      result.set(approval.businessId, approval);
    }
  }
  return result;
}

function summarizePayments(
  payments: SpotProcurementPayment[],
  actualPaidByPaymentId: ReadonlyMap<string, bigint> = new Map()
) {
  const active = payments.filter((payment) =>
    ACTIVE_PAYMENT_STATUSES.has(payment.status)
  );
  const sum = (
    selector: (payment: SpotProcurementPayment) => bigint
  ): string =>
    active.reduce((total, payment) => total + selector(payment), 0n).toString();
  return {
    paymentCount: active.length,
    activeSettlementAmountCents: sum(
      (payment) => payment.settlementAmountCents
    ),
    companyPaymentAmountCents: sum(
      (payment) => payment.companyPaymentAmountCents
    ),
    paidAmountCents: sum(
      (payment) => actualPaidByPaymentId.get(payment.id) ?? 0n
    ),
    supplierBalanceAmountCents: sum(
      (payment) => payment.supplierBalanceAmountCents
    ),
    executedSupplierBalanceAmountCents: sum(
      (payment) => payment.executedSupplierBalanceAmountCents
    ),
    canceledAmountCents: sum((payment) => payment.canceledAmountCents),
    statusLabel: aggregatePaymentStatusLabel(active)
  };
}

function aggregatePaymentStatusLabel(payments: SpotProcurementPayment[]) {
  if (!payments.length) return "未申请付款";
  if (payments.every((payment) => payment.status === "settled")) return "已结清";
  if (payments.some((payment) => payment.status === "partially_paid")) {
    return "部分已付";
  }
  if (payments.some((payment) => payment.status === "paid")) {
    return "公司付款已付";
  }
  if (
    payments.some((payment) => payment.status === "approved_pending_payment")
  ) {
    return "已批待付";
  }
  if (payments.some((payment) => payment.status === "approval_pending")) {
    return "付款审批中";
  }
  return "付款草稿";
}

function isRealProcurementForm(
  version: Pick<SpotProcurementVersion, "totalAmountCents">
) {
  return version.totalAmountCents === null;
}

function isCanonicalRealProcurementForm(
  procurement: Pick<
    SpotProcurement,
    | "supplierPartyId"
    | "supplierKey"
    | "supplierNameSnapshot"
    | "approvedAmountCents"
    | "handlerUserId"
  >,
  version: Pick<
    SpotProcurementVersion,
    | "supplierPartyId"
    | "supplierKey"
    | "supplierNameSnapshot"
    | "totalAmountCents"
    | "handlerUserId"
  >,
  lines: Array<
    Pick<
      SpotProcurementLine,
      | "invoiceMode"
      | "invoiceType"
      | "vatRateOptionId"
      | "vatRateValueSnapshot"
      | "vatRateLabelSnapshot"
      | "unitPrice"
      | "amountCents"
      | "usageLocation"
    >
  >
) {
  return (
    lines.length > 0 &&
    procurement.handlerUserId === version.handlerUserId &&
    [
      procurement.supplierPartyId,
      procurement.supplierKey,
      procurement.supplierNameSnapshot,
      procurement.approvedAmountCents,
      version.supplierPartyId,
      version.supplierKey,
      version.supplierNameSnapshot,
      version.totalAmountCents
    ].every((value) => value === null) &&
    lines.every((line) =>
      [
        line.invoiceMode,
        line.invoiceType,
        line.vatRateOptionId,
        line.vatRateValueSnapshot,
        line.vatRateLabelSnapshot,
        line.unitPrice,
        line.amountCents,
        line.usageLocation
      ].every((value) => value === null)
    )
  );
}

function isRealPaymentForm(
  payment: Pick<SpotProcurementPayment, "paymentType" | "status">,
  version?: Pick<SpotProcurementVersion, "totalAmountCents">
) {
  if (payment.paymentType) {
    return true;
  }

  return (
    payment.status === "draft" &&
    version !== undefined &&
    isRealProcurementForm(version)
  );
}

function summarizeRealPaymentFacts(
  payments: SpotProcurementPayment[],
  actualPaidByPaymentId: ReadonlyMap<string, bigint>,
  refunds: Array<Pick<SpotProcurementRefund, "paymentId" | "amountCents">>
) {
  // 排除草稿与终止态付款，避免未提交草稿或撤回/退回自动克隆草稿重复计入累计审批额
  const captured = payments.filter(
    (payment) =>
      ACTIVE_PAYMENT_STATUSES.has(payment.status) &&
      payment.invalidatedAt === null &&
      Boolean(payment.paymentType)
  );
  if (!captured.length) {
    const hasCapturedDraft = payments.some(
      (payment) =>
        payment.status === "draft" &&
        payment.invalidatedAt === null &&
        Boolean(payment.paymentType)
    );
    return {
      status: hasCapturedDraft ? "draft" : "pending_determination",
      statusLabel: hasCapturedDraft ? paymentStatusLabel("draft") : "付款金额待确定",
      approvalAmountCents: null,
      actualPaidAmountCents: null,
      refundAmountCents: null,
      netPaidAmountCents: null,
      remainingAmountCents: null
    };
  }
  const approvalAmountCents = captured.reduce(
    (total, payment) =>
      total +
      nonNegative(
        payment.approvalAmountCents -
          (payment.canceledCompanyPaymentAmountCents ?? 0n)
      ),
    0n
  );
  const actualPaidAmountCents = captured.reduce(
    (total, payment) =>
      total + (actualPaidByPaymentId.get(payment.id) ?? 0n),
    0n
  );
  const paymentIds = new Set(captured.map((payment) => payment.id));
  const refundAmountCents = refunds.reduce(
    (total, refund) =>
      refund.paymentId && paymentIds.has(refund.paymentId)
        ? total + refund.amountCents
        : total,
    0n
  );
  const netPaidAmountCents = actualPaidAmountCents - refundAmountCents;
  const remainingAmountCents = captured.reduce((total, payment) => {
    const effectiveApproved = nonNegative(
      payment.approvalAmountCents -
        (payment.canceledCompanyPaymentAmountCents ?? 0n)
    );
    const paid = actualPaidByPaymentId.get(payment.id) ?? 0n;
    return total + nonNegative(effectiveApproved - paid);
  }, 0n);
  return {
    status: aggregateRealPaymentStatus(captured),
    statusLabel: aggregateRealPaymentStatusLabel(captured),
    approvalAmountCents: approvalAmountCents.toString(),
    actualPaidAmountCents: actualPaidAmountCents.toString(),
    refundAmountCents: refundAmountCents.toString(),
    netPaidAmountCents: netPaidAmountCents.toString(),
    remainingAmountCents: remainingAmountCents.toString()
  };
}

function uniqueVisibleCurrentPaymentId(
  payments: readonly SpotProcurementPayment[],
  accessiblePaymentIds: ReadonlySet<string>
) {
  const currentPayments = payments.filter(isCurrentPayment);
  if (currentPayments.length !== 1) return null;
  const [currentPayment] = currentPayments;
  return currentPayment && accessiblePaymentIds.has(currentPayment.id)
    ? currentPayment.id
    : null;
}

function isCurrentPayment(payment: SpotProcurementPayment) {
  return (
    !TERMINAL_PAYMENT_STATUSES.has(payment.status) &&
    payment.invalidatedAt === null
  );
}

function realPaymentFactReadModel(
  payment: SpotProcurementPayment,
  actualPaidAmountCents: bigint,
  refunds: Array<Pick<SpotProcurementRefund, "amountCents">>
) {
  if (!payment.paymentType) {
    return {
      approvalAmountCents: null,
      actualPaidAmountCents: null,
      refundAmountCents: null,
      netPaidAmountCents: null,
      remainingAmountCents: null
    };
  }
  const refundAmountCents = refunds.reduce(
    (total, refund) => total + refund.amountCents,
    0n
  );
  const approvalAmountCents = payment.approvalAmountCents;
  const canceledCompanyPaymentAmountCents =
    payment.canceledCompanyPaymentAmountCents ?? 0n;
  const netPaidAmountCents = actualPaidAmountCents - refundAmountCents;
  return {
    approvalAmountCents: approvalAmountCents.toString(),
    actualPaidAmountCents: actualPaidAmountCents.toString(),
    refundAmountCents: refundAmountCents.toString(),
    netPaidAmountCents: netPaidAmountCents.toString(),
    remainingAmountCents: nonNegative(
      approvalAmountCents -
        canceledCompanyPaymentAmountCents -
        actualPaidAmountCents
    ).toString()
  };
}

function aggregateRealPaymentStatus(payments: SpotProcurementPayment[]) {
  if (payments.some((payment) => payment.status === "settled")) {
    return "settled";
  }
  if (payments.some((payment) => payment.status === "paid")) return "paid";
  if (payments.some((payment) => payment.status === "partially_paid")) {
    return "partially_paid";
  }
  if (
    payments.some((payment) => payment.status === "approved_pending_payment")
  ) {
    return "approved_pending_payment";
  }
  if (payments.some((payment) => payment.status === "approval_pending")) {
    return "approval_pending";
  }
  return payments.at(0)?.status ?? "pending_determination";
}

function aggregateRealPaymentStatusLabel(payments: SpotProcurementPayment[]) {
  return paymentStatusLabel(aggregateRealPaymentStatus(payments));
}

function paymentTypeLabel(value: string | null) {
  if (value === "company_direct") return "公司直付";
  if (value === "handler_reimbursement") return "经办人垫付报回";
  return "付款类型待确认";
}

function maskedPaymentChannelReadModel(
  channel: Pick<
    SpotProcurementPaymentChannel,
    | "id"
    | "sortOrder"
    | "channelType"
    | "accountNameSnapshot"
    | "accountNumberSnapshot"
    | "bankNameSnapshot"
    | "channelNote"
    | "isPrimary"
  >
) {
  return {
    id: channel.id,
    sortOrder: channel.sortOrder,
    channelType: channel.channelType,
    channelTypeLabel: paymentMethodLabel(channel.channelType),
    accountName: channel.accountNameSnapshot,
    accountNumberLast4: bankAccountLast4(channel.accountNumberSnapshot),
    bankName: channel.bankNameSnapshot,
    note: channel.channelNote,
    primary: channel.isPrimary
  };
}

function receiptReadSummary(
  receipt:
    | (Pick<
        SpotProcurementReceipt,
        | "id"
        | "status"
        | "currentRevisionNo"
        | "firstSubmittedAt"
        | "submittedAt"
        | "lockedAt"
      > &
        Partial<
          Pick<
            SpotProcurementReceipt,
            "handlerUserId" | "invalidatedAt"
          >
        >)
    | null,
  discrepancy: Pick<SpotProcurementDiscrepancy, "status"> | null,
  hasActualPayment = false
) {
  if (!receipt) {
    return {
      available: false,
      status: "not_created",
      statusLabel: "尚未生成收货单",
      openAfterActualPayment: false,
      hasActualPayment,
      blockedReason: "尚未生成收货单",
      currentRevisionNo: null,
      firstSubmittedAt: null,
      submittedAt: null,
      lockedAt: null
    };
  }
  return {
    available: true,
    id: receipt.id,
    status: receipt.status,
    statusLabel: receiptStatusLabel(receipt.status),
    openAfterActualPayment: false,
    hasActualPayment,
    blockedReason: "收货办理已退出，历史记录仍可查询",
    currentRevisionNo: receipt.currentRevisionNo,
    firstSubmittedAt: isoOrNull(receipt.firstSubmittedAt),
    submittedAt: isoOrNull(receipt.submittedAt),
    lockedAt: isoOrNull(receipt.lockedAt),
    discrepancyStatus: discrepancy?.status ?? null
  };
}

function receiptStatusLabel(status: string) {
  const labels: Record<string, string> = {
    draft: "待确认收货",
    submitted: "待物资主管复核",
    returned: "历史收货已退回",
    approved: "收货已复核",
    review_revoked: "收货复核已撤销",
    closed: "已完成"
  };
  return labels[status] ?? "收货状态待核对";
}

function discrepancyReadSummary(
  discrepancy: SpotProcurementDiscrepancy | null,
  refunds: Array<Pick<SpotProcurementRefund, "amountCents" | "receivedAt">>
) {
  if (!discrepancy) {
    return {
      status: "none",
      statusLabel: "无待处理收货差异",
      nextStep: null,
      refund: null
    };
  }
  const refund = refunds.at(-1) ?? null;
  return {
    status: discrepancy.status,
    statusLabel: discrepancyStatusLabel(discrepancy.status),
    resolutionType: discrepancy.resolutionType,
    replenishedAt: isoOrNull(discrepancy.replenishedAt),
    refundExpectedAmountCents: discrepancy.refundExpectedAmountCents.toString(),
    nextStep:
      discrepancy.status === "pending_resolution"
        ? "请由经办人选择商户补货，或由财务登记退款"
        : null,
    refund: refund
      ? {
          amountCents: refund.amountCents.toString(),
          receivedAt: refund.receivedAt.toISOString()
        }
      : null
  };
}

function discrepancyStatusLabel(status: string) {
  const labels: Record<string, string> = {
    pending: "待处理少货差异",
    pending_resolution: "待处理少货差异",
    awaiting_replenishment: "待商户补货",
    replenishment_pending: "待商户补货",
    awaiting_refund: "待商户退款",
    resolved: "差异已处理",
    refunded: "已退款"
  };
  return labels[status] ?? "差异状态待核对";
}

function archiveTriggerLabel(trigger: string): string {
  const labels: Record<string, string> = {
    "payment.approval.completed": "审批通过自动生成",
    "payment.approve": "审批通过自动生成",
    "payment.execution.record": "登记实付后自动更新",
    "payment.invoice.append": "补传发票后自动更新",
    "payment.invoice.invalidate": "发票作废后自动更新",
    "procurement.abnormal_termination.confirmed": "采购异常终止后自动更新",
    "expense_claim.approval.auto_close": "关联报销完成后自动更新",
    "receipt.review.approved": "收货复核通过生成"
  };
  return labels[trigger] ?? (/[\u4e00-\u9fff]/u.test(trigger) ? trigger : "业务变更自动更新");
}

function archiveReadModels(
  archives: SpotProcurementPaymentArchive[],
  filesByArchiveId: ReadonlyMap<string, SpotProcurementPaymentArchiveFile[]>
) {
  return archives.map((archive) => ({
    id: archive.id,
    versionNo: archive.versionNo,
    trigger: archiveTriggerLabel(archive.archiveTrigger),
    status: archive.status,
    generatedPackageFileId: archive.generatedPackageFileId,
    createdAt: archive.createdAt.toISOString(),
    files: (filesByArchiveId.get(archive.id) ?? []).map((file) => ({
      id: file.id,
      fileId: file.fileId,
      role: file.fileRole,
      sortOrder: file.sortOrder
    }))
  }));
}

function archiveStatusReadModel(
  payment: Pick<SpotProcurementPayment, "factsFrozenAt">,
  approvalOriginal: Pick<FileObject, "id"> | null,
  latestArchive: Pick<SpotProcurementPaymentArchive, "id" | "versionNo" | "status" | "createdAt"> | null
) {
  if (!payment.factsFrozenAt) {
    return {
      status: "not_ready",
      label: "付款审批完成后生成凭证包",
      canRetry: false,
      latestVersionNo: null
    };
  }
  if (!approvalOriginal) {
    return {
      status: "waiting_approval_original",
      label: "付款审批单待生成",
      canRetry: false,
      latestVersionNo: null
    };
  }
  if (!latestArchive) {
    return {
      status: "pending_generation",
      label: "待生成付款凭证包",
      canRetry: true,
      latestVersionNo: null
    };
  }
  return {
    status: latestArchive.status,
    label: latestArchive.status === "generated" ? "凭证包已生成" : "凭证包待重新生成",
    canRetry: latestArchive.status !== "generated",
    latestVersionNo: latestArchive.versionNo,
    latestGeneratedAt: latestArchive.createdAt.toISOString()
  };
}

function payerManagementReadModel(input: {
  payment: SpotProcurementPayment;
  approval: ApprovalInstance | null;
  roleKeys: RoleKey[];
  activeExecutionCount: number;
}) {
  const canManage = input.roleKeys.some((role) =>
    ["finance_staff", "finance_accountant", "comprehensive_director", "finance_director"].includes(role)
  );
  if (!canManage) {
    return {
      visible: false,
      enabled: false,
      disabledReason: "当前账号不是付款主体维护岗位",
      requiresReapproval: false
    };
  }
  if (input.activeExecutionCount) {
    return {
      visible: true,
      enabled: false,
      disabledReason: "已发生实际付款，不能再调整付款主体",
      requiresReapproval: false
    };
  }
  if (!["draft", "approval_pending", "approved_pending_payment"].includes(input.payment.status)) {
    return {
      visible: true,
      enabled: false,
      disabledReason: "当前付款状态不能再调整付款主体",
      requiresReapproval: false
    };
  }
  if (input.payment.status === "approved_pending_payment") {
    return {
      visible: true,
      enabled: true,
      disabledReason: null,
      requiresReapproval: false
    };
  }
  if (!input.approval) {
    return {
      visible: true,
      enabled: true,
      disabledReason: null,
      requiresReapproval: false
    };
  }
  if (hasInvalidLegacySerialCutoverMarker(input.approval.frozenNodes)) {
    return {
      visible: true,
      enabled: false,
      disabledReason: "历史付款审批轮次需要核对后才能调整付款主体",
      requiresReapproval: false
    };
  }
  if (
    (isParallelApprovalRound(input.approval.frozenNodes) ||
      isSerialApprovalRound(input.approval.frozenNodes)) &&
    !isLegacySerialCutoverRound(input.approval.frozenNodes)
  ) {
    return {
      visible: true,
      enabled: true,
      disabledReason: null,
      requiresReapproval: false
    };
  }
  const pendingRoles = pendingSpotPaymentPayerApprovalRoles(
    input.approval.frozenNodes,
    input.approval.currentNodeIndex
  );
  const financeDirectorNode =
    pendingRoles.includes("finance_director") &&
    input.roleKeys.includes("finance_director");
  if (financeDirectorNode) {
    return {
      visible: true,
      enabled: true,
      disabledReason: null,
      requiresReapproval: true
    };
  }
  if (input.approval.currentNodeIndex === 0) {
    return {
      visible: true,
      enabled: true,
      disabledReason: null,
      requiresReapproval: false
    };
  }
  return {
    visible: true,
    enabled: false,
    disabledReason: "首个审批节点完成后，仅财务主管可在财务审批节点调整付款主体",
    requiresReapproval: false
  };
}

function realInvoiceSummaryUnavailable() {
  return {
    status: "not_required",
    statusLabel: "尚未填写付款材料票据条件",
    activeCount: 0,
    invoices: []
  };
}

function paymentInvoiceListSummary(
  lines: Array<{ expectedInvoiceCondition: string }>,
  invoices: Array<{ status: string }>
) {
  const activeCount = invoices.filter(
    (invoice) => invoice.status === "active"
  ).length;
  if (activeCount > 0) {
    return { status: "uploaded", statusLabel: "已上传发票", activeCount };
  }
  const expectsInvoice =
    lines.length === 0 ||
    lines.some((line) => line.expectedInvoiceCondition !== "no_invoice");
  if (!expectsInvoice) {
    return { status: "not_required", statusLabel: "无需发票", activeCount };
  }
  return { status: "pending", statusLabel: "待补发票", activeCount };
}

function invoiceComposition(lines: SpotProcurementLine[]) {
  const modes = new Set(lines.map((line) => line.invoiceMode));
  if (modes.has("invoice") && modes.has("no_invoice")) return "mixed";
  if (modes.has("invoice")) return "invoice";
  if (modes.has("no_invoice")) return "no_invoice";
  return "unknown";
}

function versionReadModel(
  version: SpotProcurementVersion,
  realApplication = isRealProcurementForm(version)
) {
  const common = {
    id: version.id,
    versionNo: version.versionNo,
    status: version.status,
    statusLabel: versionStatusLabel(version.status),
    reason: version.reason,
    note: version.note,
    handlerUserId: version.handlerUserId,
    changeReason: version.changeReason,
    changeSummary: version.changeSummary,
    submittedAt: isoOrNull(version.submittedAt),
    approvedAt: isoOrNull(version.approvedAt),
    abandonedAt: isoOrNull(version.abandonedAt),
    abandonReason: version.abandonReason,
    createdByUserId: version.createdByUserId,
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString()
  };
  return realApplication
    ? {
        ...common,
        applicationDepartment: version.applicationDepartmentSnapshot,
        applicationName: version.applicationNameSnapshot,
        purchaserName: version.purchaserNameSnapshot,
        purchaserDepartment: version.purchaserDepartmentNameSnapshot,
        requestedArrivalAt: version.requestedArrivalAt?.toISOString() ?? null,
        requestProtocolVersion: version.requestProtocolVersion,
        draftRevision: version.draftRevision,
        estimatedTotalAmount: version.estimatedTotalAmount?.toString() ?? null
      }
    : {
        ...common,
        supplierPartyId: version.supplierPartyId,
        supplierName: version.supplierNameSnapshot,
        totalAmountCents: moneyText(version.totalAmountCents)
      };
}

function lineReadModel(line: SpotProcurementLine, realApplication = false) {
  const common = {
    id: line.id,
    sortOrder: line.sortOrder,
    materialName: line.materialName,
    specification: line.specification,
    unit: line.unit,
    quantity: line.quantity?.toString() ?? null,
    estimatedUnitPrice: line.estimatedUnitPrice?.toString() ?? null,
    estimatedAmount: line.estimatedAmount?.toString() ?? null,
    note: line.note
  };
  return realApplication
    ? common
    : {
        ...common,
    invoiceMode: line.invoiceMode,
    invoiceType: line.invoiceType,
    vatRateOptionId: line.vatRateOptionId,
    vatRateValue: line.vatRateValueSnapshot?.toString() ?? null,
    vatRateLabel: line.vatRateLabelSnapshot,
    unitPrice: line.unitPrice?.toString() ?? null,
    amountCents: moneyText(line.amountCents),
    usageLocation: line.usageLocation,
      };
}

function procurementMaterialSummary(lines: readonly SpotProcurementLine[]) {
  const visible = lines.slice(0, 2).map((line) =>
    line.specification
      ? `${line.materialName}（${line.specification}）`
      : line.materialName
  );
  if (!visible.length) return "材料明细未填写";
  return lines.length > visible.length
    ? `${visible.join("；")} 等 ${lines.length} 项`
    : visible.join("；");
}

function procurementQuantitySummary(lines: readonly SpotProcurementLine[]) {
  if (!lines.length) return "批准数量未填写";
  return lines
    .map((line) => `${line.quantity?.toString() ?? "待确定"} ${line.unit ?? ""}`)
    .join("；");
}

function attachmentCategoryLabel(value: string) {
  const labels: Record<string, string> = {
    merchant_quote: "商家报价单",
    merchant_receipt: "商家收据",
    merchant_invoice: "商家发票",
    material_list: "材料清单",
    reference_photo: "参考照片",
    other: "其他依据"
  };
  return labels[value] ?? (/[\u4e00-\u9fff]/u.test(value) ? value : "其他附件");
}

function expectedInvoiceConditionLabel(value: string) {
  const labels: Record<string, string> = {
    no_invoice: "无票",
    vat_general: "增值税普通发票",
    vat_special: "增值税专用发票",
    expected: "预计开票",
    not_required: "无需开票"
  };
  return labels[value] ?? (/[\u4e00-\u9fff]/u.test(value) ? value : "待确认");
}

function evidenceFileReadModel(
  file: FileObject,
  userById: Map<string, UserNameRow>,
  purpose: string,
  recordId: string,
  canDownload: boolean
) {
  return {
    recordId,
    fileId: file.id,
    fileName: file.originalName,
    purpose,
    purposeLabel: attachmentCategoryLabel(purpose),
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    status: file.storageStatus,
    statusLabel:
      file.storageStatus === "active" ? "可用" : "已失效",
    uploadedByName:
      userById.get(file.uploadedByUserId)?.name ?? "上传人待补充",
    uploadedAt: file.createdAt.toISOString(),
    confirmedByName: null,
    confirmedAt: null,
    canDownload:
      canDownload && file.storageStatus === "active",
    disabledReason:
      file.storageStatus === "active"
        ? null
        : "文件已失效，不能下载"
  };
}

function futureUnavailable() {
  return {
    available: false,
    status: "not_available",
    label: "当前单据暂无此项记录"
  } as const;
}

function invoiceCoverageUnavailable() {
  return futureUnavailable();
}

function invoiceLedgerDetailUnavailable() {
  return {
    available: false,
    currentCoordinates: null,
    invoices: [],
    allocations: [],
    noInvoiceConfirmations: [],
    invoiceExceptions: []
  } as const;
}

function projectSummary(
  project: Pick<Project, "id" | "code" | "name"> | ProjectSummary
): ProjectSummary {
  return { id: project.id, code: project.code, name: project.name };
}

function userSummary(
  userId: string,
  userById: Map<string, UserNameRow>,
  fallback: string
): UserSummary {
  return { id: userId, name: userById.get(userId)?.name ?? fallback };
}

function procurementStatusLabel(status: string) {
  return PROCUREMENT_STATUS_LABELS[status] ?? "采购状态待核对";
}

function procurementAbandonmentBlocker(input: {
  procurement: SpotProcurement;
  currentVersion: SpotProcurementVersion;
  allPayments: SpotProcurementPayment[];
  executionHistory: SpotProcurementPaymentExecution[];
  approvalInstances: ApprovalInstance[];
  receipt: Pick<
    SpotProcurementReceipt,
    "status" | "firstSubmittedAt" | "submittedAt" | "invalidatedAt"
  > | null;
  discrepancy: SpotProcurementDiscrepancy | null;
  refunds: SpotProcurementRefund[];
  reservations: Array<{ status: string }>;
  paymentArchives: SpotProcurementPaymentArchive[];
}) {
  if (
    input.procurement.status !== "draft" ||
    input.currentVersion.status !== "draft"
  ) {
    return "当前采购应使用撤销或异常终止";
  }
  if (
    input.allPayments.some(
      (payment) =>
        payment.submittedAt !== null ||
        !["draft", "invalidated"].includes(payment.status)
    ) ||
    input.approvalInstances.some(
      (approval) =>
        approval.businessType === SPOT_PROCUREMENT_BUSINESS_TYPES.payment
    )
  ) {
    return "已形成正式付款申请，不能放弃";
  }
  if (input.executionHistory.length > 0) {
    return "已发生实际付款历史，不能放弃";
  }
  if (input.reservations.some((reservation) => reservation.status === "executed")) {
    return "已执行供应商余额抵扣，不能放弃";
  }
  if (
    input.receipt &&
    input.receipt.invalidatedAt === null &&
    (input.receipt.firstSubmittedAt !== null ||
      input.receipt.submittedAt !== null ||
      input.receipt.status !== "draft")
  ) {
    return "收货单已提交或生效，不能放弃";
  }
  if (input.discrepancy) return "已形成收货差异事实，不能放弃";
  if (input.refunds.length > 0) return "已形成退款事实，不能放弃";
  if (input.paymentArchives.length > 0) return "已形成归档证据，不能放弃";
  return null;
}

function paymentStatusLabel(status: string) {
  return PAYMENT_STATUS_LABELS[status] ?? "付款状态待核对";
}

function versionStatusLabel(status: string) {
  const labels: Record<string, string> = {
    draft: "草稿",
    approval_pending: "审批中",
    approved: "审批通过",
    returned: "已退回",
    withdrawn: "已撤回",
    invalidated: "已失效",
    abandoned: "已放弃"
  };
  return labels[status] ?? "版本状态待核对";
}

function companyPaymentStatusLabel(
  payment: Pick<
    SpotProcurementPayment,
    | "status"
    | "companyPaymentAmountCents"
    | "canceledCompanyPaymentAmountCents"
  >,
  actualPaidAmountCents: bigint
) {
  const approved = nonNegative(
    payment.companyPaymentAmountCents -
      payment.canceledCompanyPaymentAmountCents
  );
  if (approved === 0n) return "无需公司付款";
  if (actualPaidAmountCents === 0n) {
    return payment.status === "approved_pending_payment"
      ? "已批待付"
      : "尚未实际付款";
  }
  if (actualPaidAmountCents < approved) return "部分已付";
  return "已付";
}

function sumActiveExecutionsByPaymentId(
  executions: SpotProcurementPaymentExecution[]
) {
  const result = new Map<string, bigint>();
  for (const execution of executions) {
    if (execution.voidedAt !== null) continue;
    result.set(
      execution.paymentId,
      (result.get(execution.paymentId) ?? 0n) + execution.amountCents
    );
  }
  return result;
}

function voucherFact(
  executions: Array<
    Pick<SpotProcurementPaymentExecution, "id" | "voucherFileId">
  >,
  activeVoucherFileIds: ReadonlySet<string>,
  voucherFilesByExecutionId: ReadonlyMap<
    string,
    Array<{ fileId: string }>
  >
) {
  if (!executions.length) {
    return { status: "none", label: "暂无实付凭证" } as const;
  }
  if (
    executions.every(
      (execution) =>
        executionHasActiveVoucher(
          execution,
          activeVoucherFileIds,
          voucherFilesByExecutionId
        )
    )
  ) {
    return {
      status: "complete",
      label: "已上传实际付款凭证"
    } as const;
  }
  return {
    status: "anomaly",
    label: "实付记录的凭证缺失或已失效"
  } as const;
}


function paymentPathLabel(value: string | null) {
  if (value === "supplier_direct") return "公司直付供应商";
  if (value === "handler_reimbursement") return "经办人垫付报回";
  return "待确认支付路径";
}

function paymentMethodLabel(value: string | null) {
  const labels: Record<string, string> = {
    cash: "现金",
    public_cash: "公共现金",
    pending: "待付款时确定",
    wechat: "微信",
    alipay: "支付宝",
    bank_transfer: "银行转账",
    other: "其他"
  };
  return value ? labels[value] ?? "付款方式待补充" : "未选择";
}

function bankAccountLast4(value: string | null) {
  const normalized = value?.replace(/\s+/gu, "") ?? "";
  return normalized ? normalized.slice(-4) : null;
}

function decimalYuanToCents(
  value: Prisma.Decimal | string | null | undefined
): bigint | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/u.test(text)) return null;
  const [yuanPart, rawFrac = ""] = text.split(".");
  const padded = rawFrac.padEnd(3, "0");
  let cents = BigInt(yuanPart) * 100n + BigInt(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1n;
  return cents;
}

function sumSpotLineEstimatedCents(
  lines?: ReadonlyArray<
    Pick<SpotProcurementLine, "estimatedAmount" | "quantity" | "estimatedUnitPrice">
  >
): bigint | null {
  if (!lines?.length) return null;
  let total = 0n;
  let knownCount = 0;
  for (const line of lines) {
    const direct = decimalYuanToCents(line.estimatedAmount);
    if (direct !== null) {
      total += direct;
      knownCount += 1;
      continue;
    }
    if (line.quantity != null && line.estimatedUnitPrice != null) {
      try {
        const qty = new Prisma.Decimal(String(line.quantity));
        const price = new Prisma.Decimal(String(line.estimatedUnitPrice));
        if (qty.isFinite() && price.isFinite() && qty.gt(0) && price.gte(0)) {
          total += BigInt(
            qty
              .mul(price)
              .mul(100)
              .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
              .toFixed(0)
          );
          knownCount += 1;
        }
      } catch {
        // Ignore malformed decimal line estimates
      }
    }
  }
  return knownCount > 0 ? total : null;
}

function sumRefundsByPaymentId(
  refunds: ReadonlyArray<Pick<SpotProcurementRefund, "paymentId" | "amountCents">>
): Map<string, bigint> {
  const byPaymentId = new Map<string, bigint>();
  for (const refund of refunds) {
    if (!refund.paymentId) continue;
    byPaymentId.set(
      refund.paymentId,
      (byPaymentId.get(refund.paymentId) ?? 0n) + refund.amountCents
    );
  }
  return byPaymentId;
}

function selectPrimaryMergedReimbursement<
  T extends {
    status: string;
    linkedProcurementCount: number;
    viaProcurementLink: boolean;
  }
>(claims: readonly T[]): T | null {
  if (!claims.length) return null;
  const nonDraft = claims.filter((claim) => claim.status !== "draft");
  const pool = nonDraft.length ? nonDraft : claims;
  return (
    pool.find((claim) => claim.linkedProcurementCount > 1) ??
    pool.find((claim) => claim.viaProcurementLink) ??
    pool[0] ??
    null
  );
}

function summarizeProcurementSettlement(input: {
  estimatedTotalAmount: Prisma.Decimal | string | null | undefined;
  approvedAmountCents?: bigint | null;
  lines?: ReadonlyArray<
    Pick<SpotProcurementLine, "estimatedAmount" | "quantity" | "estimatedUnitPrice">
  >;
  payments: SpotProcurementPayment[];
  draftPayments?: SpotProcurementPayment[];
  actualPaidByPaymentId: Map<string, bigint>;
  refundByPaymentId?: Map<string, bigint>;
  linkedClaims: Array<{
    status: string;
    requestedAmountCents: bigint;
    effectiveAmountCents?: bigint;
    fundedAmountCents?: bigint;
    netPaidAmountCents?: bigint;
    linkedProcurementCount?: number;
  }>;
  draftLinkedClaims?: Array<{
    status: string;
    requestedAmountCents: bigint;
    effectiveAmountCents?: bigint;
    fundedAmountCents?: bigint;
    netPaidAmountCents?: bigint;
    linkedProcurementCount?: number;
  }>;
}) {
  const headerEstimatedCents = decimalYuanToCents(input.estimatedTotalAmount);
  const approvedCents =
    input.approvedAmountCents !== null &&
    input.approvedAmountCents !== undefined &&
    input.approvedAmountCents > 0n
      ? input.approvedAmountCents
      : null;
  const estimatedAmountCents =
    headerEstimatedCents ??
    approvedCents ??
    sumSpotLineEstimatedCents(input.lines);
  // 严格只统计已提交/在途/已付的有效直付单，排除 draft、withdrawn、returned、rejected、voided、invalidated
  const activeDirectPayments = input.payments.filter(
    (payment) =>
      ACTIVE_PAYMENT_STATUSES.has(payment.status) &&
      (payment.invalidatedAt ?? null) === null &&
      !isUntouchedSpotPlaceholderPayment(payment)
  );
  const draftDirectPayments = (input.draftPayments ?? input.payments).filter(
    (payment) =>
      payment.status === "draft" &&
      (payment.invalidatedAt ?? null) === null &&
      !isUntouchedSpotPlaceholderPayment(payment)
  );
  const directPaymentRequestedAmountCents = activeDirectPayments.reduce(
    (sum, payment) => {
      const raw =
        payment.approvalAmountCents > 0n
          ? payment.approvalAmountCents
          : payment.settlementAmountCents;
      const canceled =
        payment.canceledCompanyPaymentAmountCents ??
        payment.canceledAmountCents ??
        0n;
      return sum + nonNegative(raw - canceled);
    },
    0n
  );
  const refundByPaymentId = input.refundByPaymentId ?? new Map<string, bigint>();
  const directPaymentPaidAmountCents = activeDirectPayments.reduce(
    (sum, payment) => {
      const grossPaid =
        input.actualPaidByPaymentId.get(payment.id) ??
        payment.paidAmountCents ??
        0n;
      const refunded = refundByPaymentId.get(payment.id) ?? 0n;
      return sum + nonNegative(grossPaid - refunded);
    },
    0n
  );
  const activeClaims = input.linkedClaims.filter(
    (claim) =>
      !["draft", "rejected", "voided", "withdrawn", "abandoned"].includes(
        claim.status
      )
  );
  const draftClaims = (input.draftLinkedClaims ?? input.linkedClaims).filter(
    (claim) => claim.status === "draft"
  );
  const singleLinkedClaims = activeClaims.filter(
    (claim) => (claim.linkedProcurementCount ?? 1) <= 1
  );
  const mergedLinkedClaims = activeClaims.filter(
    (claim) => (claim.linkedProcurementCount ?? 1) > 1
  );
  const reimbursementAmountCents = singleLinkedClaims.reduce(
    (sum, claim) => sum + (claim.effectiveAmountCents ?? claim.requestedAmountCents),
    0n
  );
  const reimbursementPaidAmountCents = singleLinkedClaims.reduce(
    (sum, claim) => sum + (claim.netPaidAmountCents ?? claim.fundedAmountCents ?? 0n),
    0n
  );
  const mergedReimbursementTotalAmountCents = mergedLinkedClaims.reduce(
    (sum, claim) => sum + (claim.effectiveAmountCents ?? claim.requestedAmountCents),
    0n
  );
  const mergedReimbursementPaidAmountCents = mergedLinkedClaims.reduce(
    (sum, claim) => sum + (claim.netPaidAmountCents ?? claim.fundedAmountCents ?? 0n),
    0n
  );
  const draftPaymentAmountCents = draftDirectPayments.reduce(
    (sum, payment) =>
      sum +
      (payment.approvalAmountCents > 0n
        ? payment.approvalAmountCents
        : payment.settlementAmountCents),
    0n
  );
  const draftReimbursementAmountCents = draftClaims
    .filter((claim) => (claim.linkedProcurementCount ?? 1) <= 1)
    .reduce((sum, claim) => sum + claim.requestedAmountCents, 0n);
  const draftAmountCents =
    draftPaymentAmountCents + draftReimbursementAmountCents;
  const totalOccupiedAmountCents =
    directPaymentRequestedAmountCents + reimbursementAmountCents;
  const remainingAmountCents =
    estimatedAmountCents !== null
      ? nonNegative(estimatedAmountCents - totalOccupiedAmountCents)
      : null;
  const inProgressDirectCount = activeDirectPayments.filter((payment) =>
    ["approval_pending", "approved_pending_payment", "partially_paid"].includes(
      payment.status
    )
  ).length;
  const inProgressClaimCount = activeClaims.filter((claim) =>
    ["approval_pending", "approved_pending_payment", "partially_paid"].includes(
      claim.status
    )
  ).length;
  const inProgressCount = inProgressDirectCount + inProgressClaimCount;
  return {
    estimatedAmountCents:
      estimatedAmountCents !== null ? estimatedAmountCents.toString() : null,
    remainingAmountCents:
      remainingAmountCents !== null ? remainingAmountCents.toString() : null,
    directPaymentCount: activeDirectPayments.length,
    directPaymentRequestedAmountCents:
      directPaymentRequestedAmountCents.toString(),
    directPaymentPaidAmountCents: directPaymentPaidAmountCents.toString(),
    reimbursementCount: activeClaims.length,
    reimbursementAmountCents: reimbursementAmountCents.toString(),
    reimbursementPaidAmountCents: reimbursementPaidAmountCents.toString(),
    mergedReimbursementCount: mergedLinkedClaims.length,
    mergedReimbursementTotalAmountCents:
      mergedReimbursementTotalAmountCents.toString(),
    mergedReimbursementPaidAmountCents:
      mergedReimbursementPaidAmountCents.toString(),
    totalOccupiedAmountCents: totalOccupiedAmountCents.toString(),
    overEstimated:
      estimatedAmountCents !== null &&
      totalOccupiedAmountCents > estimatedAmountCents,
    inProgressCount,
    hasActiveDirectPayment: activeDirectPayments.length > 0,
    hasActiveReimbursement: activeClaims.length > 0,
    draftPaymentCount: draftDirectPayments.length,
    draftReimbursementCount: draftClaims.length,
    draftTotalCount: draftDirectPayments.length + draftClaims.length,
    draftAmountCents: draftAmountCents.toString()
  };
}

function moneyText(value: bigint | null) {
  return value?.toString() ?? "—";
}

function nonNegative(value: bigint) {
  return value > 0n ? value : 0n;
}

function isoOrNull(value: Date | null) {
  return value?.toISOString() ?? null;
}

function requiredQueryText(value: unknown, message: string) {
  if (typeof value !== "string" || !value.trim()) {
    throw new BadRequestException(message);
  }
  return value.trim();
}

function optionalQueryText(value: unknown) {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : undefined;
}

interface ListPagination {
  page: number;
  pageSize: number;
  skip: number;
}

function listPagination(pageValue: unknown, pageSizeValue: unknown): ListPagination {
  const page = positiveInteger(pageValue, 1, "页码");
  const pageSize = positiveInteger(pageSizeValue, DEFAULT_PAGE_SIZE, "每页条数");
  if (pageSize > MAX_PAGE_SIZE) {
    throw new BadRequestException(`每页最多查询 ${MAX_PAGE_SIZE} 条记录`);
  }
  return { page, pageSize, skip: (page - 1) * pageSize };
}

function positiveInteger(value: unknown, fallback: number, label: string) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestException(`${label}必须为正整数`);
  }
  return parsed;
}

function lifecycleView(value: unknown): "active" | "ended" {
  const normalized = optionalQueryText(value) ?? "active";
  if (normalized !== "active" && normalized !== "ended") {
    throw new BadRequestException("生命周期视图筛选值不正确");
  }
  return normalized;
}

function paginationResult(pagination: ListPagination, total: number) {
  return {
    page: pagination.page,
    pageSize: pagination.pageSize,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / pagination.pageSize)
  };
}

function statusCounts(rows: Array<{ status: string }>) {
  const byStatus: Record<string, number> = {};
  for (const row of rows) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  return { total: rows.length, byStatus };
}

function groupBy<T>(
  rows: T[],
  key: (row: T) => string
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    const group = grouped.get(value) ?? [];
    group.push(row);
    grouped.set(value, group);
  }
  return grouped;
}


const SPOT_PROCUREMENT_LEDGER_COLUMNS: LedgerExcelColumn<Record<string, unknown>>[] = [
  { header: "采购编号", key: "code", width: 18, required: true },
  { header: "项目", key: "projectName", width: 24, required: true },
  { header: "申请人", key: "applicantText", width: 14 },
  { header: "采购人", key: "purchaserText", width: 14 },
  { header: "供应商", key: "supplierText", width: 22 },
  { header: "采购内容与用途", key: "reason", width: 30 },
  {
    header: "预计金额（元）",
    key: "estimatedAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum"
  },
  { header: "采购状态", key: "statusLabel", width: 14 },
  { header: "要求到位日期", key: "arrivalDate", width: 14, kind: "date", numFmt: LEDGER_DATE_FORMAT },
  { header: "更新时间", key: "updatedAtIso", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT }
];

/** 预计金额优先；历史单退回已批准/当前总额的分币字段。未知保持空白。 */
function spotLedgerAmountYuan(item: Record<string, unknown>): string | null {
  const estimated = item.estimatedTotalAmount;
  if (typeof estimated === "string" && estimated.trim() !== "") return estimated;
  const cents = item.approvedAmountCents ?? item.currentTotalAmountCents;
  return typeof cents === "string" && /^-?\d+$/u.test(cents)
    ? formatMoneyCentsAsPlainYuan(BigInt(cents))
    : null;
}
