import { ApprovalTransitionNotificationService } from "../approval/approval-transition-notification.service";
import { requiredPastChinaDate } from "@jiangkong/shared-domain";
import { ApprovalFormService } from "../approval/approval-form.service";
import { approvalDateTime } from "../approval/approval-date";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { canReadDraftRecord, withDraftOwnerOnlyWhere } from "../common/draft-visibility";
import {
  GLOBAL_BUSINESS_ROLE_KEYS,
  canPerform,
  resolveEffectiveRoleKeys,
  type DetailActionReadModel,
  type ProjectExpenseApprovalDetailReadModel,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  resolveApprovalReviewIdentity,
  type ApprovalReviewIdentity,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import {
  activeApprovalNodeIndexes,
  hasVersionedApprovalNodes,
  isParallelApprovalRound
} from "../approval/parallel-approval-protocol";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature , withApprovalIdentity } from "../approval/approval-signature-snapshot";
import {
  APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE,
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawApprovalInstanceBeforeFirstApproval,
  findApprovalInstanceIdsWithApprovals
} from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { ProjectFundingAvailabilityService } from "../project-funding/project-funding-availability.service";
import { approvalTimelineForBusiness } from "../core-flow/approval-timeline-read";
import { detailAction } from "../core-flow/detail-actions";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  mapBigIntMoneyFieldsToApi,
  moneyCentsToApi,
  parseMoneyCentsInput,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import { renderSimplePdf } from "../pdf/simple-pdf";
import type { AbandonProjectExpenseDraftDto } from "./dto/abandon-project-expense-draft.dto";
import type { ConfirmProjectExpenseReceiptDto } from "./dto/confirm-project-expense-receipt.dto";
import type { CreateProjectExpenseRequestDto } from "./dto/create-project-expense-request.dto";
import type { RecordProjectExpenseExecutionDto } from "./dto/record-project-expense-execution.dto";
import type { RecordProjectExpenseFinanceRecordDto } from "./dto/record-project-expense-finance-record.dto";
import type { RecordProjectExpensePurchaseExecutionDto } from "./dto/record-project-expense-purchase-execution.dto";
import type { ResubmitProjectExpenseDraftDto } from "./dto/resubmit-project-expense-draft.dto";
import type { ReviewProjectExpenseApprovalDto } from "./dto/review-project-expense-approval.dto";
import type { UpdateProjectExpenseDraftDto } from "./dto/update-project-expense-draft.dto";
import type { WithdrawProjectExpenseApprovalDto } from "./dto/withdraw-project-expense-approval.dto";

import {
  assertProjectEmployeeLoanWritable,
  isRetiredProjectEmployeeLoan,
  PROJECT_EMPLOYEE_LOAN_RETIRED
} from "./project-employee-loan-retirement";

interface ProjectExpenseApprovalNode extends FrozenApprovalNode {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  candidateUserIds?: string[];
  candidateUserIdsByRole?: Partial<Record<RoleKey, string[]>>;
  approvedRoleKeys?: RoleKey[];
  protocolVersion?: 1;
  executionMode?: "parallel" | "serial";
}

export interface ProjectExpensePendingDuty {
  nodeIndex: number;
  name: string;
  roleKeys: RoleKey[];
  canSetApprovedAmount: boolean;
  requiresSelfReviewConfirmation: boolean;
}

interface ProjectExpenseApprovalCandidateRow {
  userId: string;
  roleKey: RoleKey;
}

type ProjectExpenseLedgerView = "formal_ledger" | "my_drafts" | "returned_for_revision" | "ended";

export interface ProjectExpenseDraftContext {
  expectedExpenseUpdatedAt: string;
  paymentMethod: string | null;
  counterpartyName: string | null;
  counterpartyAccountName: string | null;
  counterpartyBankName: string | null;
  counterpartyBankAccount: string | null;
}

type ProjectExpenseApprovalLifecycleReadModel = ProjectExpenseApprovalDetailReadModel & {
  lifecycleKind: "formal_record" | "approval_draft";
  ledgerView: "formal_ledger" | "my_drafts" | "ended";
  lifecycleUpdatedAt: string | null;
  hasPersistentDraft: boolean;
  historicalEmployeeLoan: boolean;
  paymentMethod?: string | null;
  counterpartyName?: string | null;
  counterpartyAccountName?: string | null;
  counterpartyBankName?: string | null;
  counterpartyBankAccount?: string | null;
  availableActions: DetailActionReadModel[];
  blockedReasons: string[];
  withdrawalContext: ProjectExpenseWithdrawalContext | null;
  draftContext: ProjectExpenseDraftContext | null;
  reviewApprovalContext: ProjectExpenseReviewApprovalContext | null;
  isParallel: boolean;
  pendingDuties: ProjectExpensePendingDuty[];
};

export interface ProjectExpenseWithdrawalContext {
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

export interface ProjectExpenseReviewApprovalContext {
  expectedExpenseUpdatedAt: string;
  expectedApprovalInstanceId: string;
  expectedNodeIndex: number;
  expectedApprovalUpdatedAt: string;
}

interface ProjectExpenseLedgerQuery {
  view?: ProjectExpenseLedgerView;
  page?: string | number;
  pageSize?: string | number;
}

const PROJECT_EXPENSE_POST_MONEY_FIELDS = [
  "requestedAmountCents",
  "approvedAmountCents",
  "paidAmountCents",
  "amountCents"
] as const;

function projectExpensePostResponseToApi<T>(value: T) {
  return mapBigIntMoneyFieldsToApi(value, PROJECT_EXPENSE_POST_MONEY_FIELDS);
}

interface ExpenseLockRow {
  id: string;
  projectId: string;
  code: string;
  expenseType: string;
  expenseSubtype: string;
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  applicantUserId: string;
  handlerUserId?: string | null;
  purchaseExecutedAt: Date | null;
  receiptConfirmedByUserId: string | null;
  receiptConfirmedAt: Date | null;
  receiptConfirmationIdempotencyKey: string | null;
  receiptConfirmationNote: string | null;
  updatedAt: Date;
}

interface ProjectExpenseReceiptFactRow {
  id: string;
  projectId: string;
  receiptConfirmedByUserId: string | null;
  receiptConfirmedAt: Date | null;
  receiptConfirmationIdempotencyKey: string | null;
  receiptConfirmationNote: string | null;
  updatedAt: Date;
}

interface ProjectExpenseExecutionFactRow {
  id: string;
  idempotencyKey: string;
  projectExpenseRequestId: string;
  projectId: string;
  amountCents: bigint;
  paidAt: Date;
  executedByUserId: string;
  voucherFileId: string;
}

interface ProjectExpenseFinanceFactRow {
  id: string;
  idempotencyKey: string | null;
  projectId: string;
  projectExpenseRequestId: string | null;
  paymentRequestId: string | null;
  settlementId: string | null;
  direction: string;
  amountCents: bigint;
  occurredAt: Date;
  createdByUserId: string;
}

interface ApprovalInstanceLockRow {
  id: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: Prisma.JsonValue;
  applicantUserId: string;
  updatedAt: Date;
}

const PROJECT_EXPENSE_APPROVAL_NODES = [
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
] satisfies ProjectExpenseApprovalNode[];

const REIMBURSEMENT_APPROVAL_NODES = [
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
] satisfies ProjectExpenseApprovalNode[];

const PROJECT_EXPENSE_RECEIPT_CONFIRMABLE_STATUSES = new Set([
  "approved_pending_payment",
  "partially_paid",
  "paid"
]);

const SPOT_PURCHASE_APPROVAL_NODES = [
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
  { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
] satisfies ProjectExpenseApprovalNode[];

const PROJECT_EXPENSE_READ_ROLES: readonly RoleKey[] = [
  "project_manager",
  "contract_director",
  "budget_director",
  "material_director",
  "engineering_director",
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "deputy_general_manager",
  "chairman",
  "general_manager"
];

const APPROVAL_PDF_TEMPLATE_KEY = "approval_form";
const FINANCE_PDF_TEMPLATE_KEY = "project_expense_finance_archive";
const EXPENSE_TYPES = [
  "sporadic_payment",
  "loan_reserve",
  "comprehensive_expense",
  "reimbursement",
  "spot_purchase"
] as const;
const EXPENSE_SUBTYPES = [
  "sporadic_material",
  "sporadic_machinery",
  "sporadic_labor",
  "temporary_service",
  "other_sporadic",
  "employee_loan",
  "owner_loan",
  "project_reserve",
  "travel",
  "entertainment",
  "reimbursement",
  "spot_material_purchase",
  "spot_tool_purchase",
  "spot_service_purchase",
  "spot_other_purchase"
] as const;
const PAYMENT_METHODS = ["cash", "wechat", "alipay", "bank_transfer", "other"] as const;
const SPORADIC_PAYMENT_SUBTYPES = [
  "sporadic_material",
  "sporadic_machinery",
  "sporadic_labor",
  "temporary_service",
  "other_sporadic"
] as const;
const LOAN_RESERVE_SUBTYPES = ["employee_loan", "owner_loan", "project_reserve"] as const;
const COMPREHENSIVE_EXPENSE_SUBTYPES = ["travel", "entertainment"] as const;
const REIMBURSEMENT_SUBTYPES = ["reimbursement"] as const;
const SPOT_PURCHASE_SUBTYPES = [
  "spot_material_purchase",
  "spot_tool_purchase",
  "spot_service_purchase",
  "spot_other_purchase"
] as const;

@Injectable()
export class ProjectExpenseService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly audit: AuditService = new AuditService(),
    @Optional()
    private readonly auth?: AuthService,
    @Optional()
    private readonly files?: FileService,
    private readonly projectFunding?: ProjectFundingAvailabilityService,
    @Optional() private readonly approvalForms?: ApprovalFormService,
    @Optional() private readonly approvalNotifications?: ApprovalTransitionNotificationService
  ) {}

  async list(projectId: string, actorUserId: string, query?: ProjectExpenseLedgerQuery) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, isActive: true },
      select: { id: true }
    });
    if (!project) {
      throw new NotFoundException("项目不存在或已停用");
    }

    const roleKeys = await this.loadActorRoleKeys(this.prisma, actorUserId, projectId);
    const canReadAll = roleKeys.some((role) => PROJECT_EXPENSE_READ_ROLES.includes(role));
    const scopedOr: Prisma.ProjectExpenseRequestWhereInput[] = [
      { applicantUserId: actorUserId },
      { handlerUserId: actorUserId }
    ];
    if (roleKeys.includes("material_staff")) {
      scopedOr.push({ expenseType: "spot_purchase" });
    }

    const scopedWhere: Prisma.ProjectExpenseRequestWhereInput = canReadAll
      ? { projectId }
      : { projectId, OR: scopedOr };
    const baseWhere: Prisma.ProjectExpenseRequestWhereInput = withDraftOwnerOnlyWhere(
      scopedWhere as Record<string, unknown>,
      actorUserId,
      { ownerFields: ["applicantUserId", "handlerUserId"] }
    ) as Prisma.ProjectExpenseRequestWhereInput;
    const rowSelect = {
      id: true,
      code: true,
      expenseType: true,
      expenseSubtype: true,
      paymentSubject: true,
      reason: true,
      requestedAmountCents: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      paymentMethod: true,
      counterpartyName: true,
      attachmentFileId: true,
      purchaseExecutedAt: true,
      receiptConfirmedAt: true,
      status: true,
      applicantUserId: true,
      handlerUserId: true,
      createdAt: true,
      updatedAt: true
    } as const;
    const endedStatuses = ["withdrawn", "rejected", "voided"];

    if (query && typeof this.prisma.projectExpenseRequest?.groupBy === "function") {
      const view = this.projectExpenseLedgerView(query.view);
      const page = this.positiveInteger(query.page, 1);
      const pageSize = Math.min(this.positiveInteger(query.pageSize, 20), 100);
      const offset = (page - 1) * pageSize;

      const myDraftsWhere: Prisma.ProjectExpenseRequestWhereInput = {
        projectId,
        status: "draft",
        OR: [{ applicantUserId: actorUserId }, { handlerUserId: actorUserId }]
      };
      const viewWhere: Prisma.ProjectExpenseRequestWhereInput | null =
        view === "formal_ledger"
          ? { ...baseWhere, status: { notIn: ["draft", ...endedStatuses] } }
          : view === "my_drafts"
            ? myDraftsWhere
            : view === "ended"
              ? { ...baseWhere, status: { in: endedStatuses } }
              : null;

      const [statusGroups, pageRows, myDraftsCount] = await Promise.all([
        this.prisma.projectExpenseRequest.groupBy({
          by: ["status"],
          where: baseWhere,
          _count: { _all: true },
          _sum: { requestedAmountCents: true, paidAmountCents: true }
        }),
        viewWhere
          ? this.prisma.projectExpenseRequest.findMany({
              where: viewWhere,
              orderBy: [{ createdAt: "desc" }, { code: "asc" }],
              skip: offset,
              take: pageSize,
              select: rowSelect
            })
          : Promise.resolve([]),
        typeof this.prisma.projectExpenseRequest?.count === "function"
          ? this.prisma.projectExpenseRequest.count({ where: myDraftsWhere })
          : Promise.resolve(0)
      ]);

      const pdfBusinessIds = pageRows.length
        ? new Set(
            (
              await this.prisma.pdfDocument.findMany({
                where: {
                  businessType: "project_expense_request",
                  businessId: { in: pageRows.map((row) => row.id) },
                  templateKey: APPROVAL_PDF_TEMPLATE_KEY
                },
                select: { businessId: true }
              })
            ).map((pdf) => pdf.businessId)
          )
        : new Set<string>();

      const withdrawablePageExpenseIds = await this.findWithdrawableExpenseRequestIds(
        pageRows,
        actorUserId
      );
      const mappedPageRows = pageRows.map(({ attachmentFileId, applicantUserId, handlerUserId, ...row }) => {
        const isDraft = row.status === "draft";
        const ended = endedStatuses.includes(row.status);
        const paid = row.paidAmountCents > 0n || row.status === "paid";
        const receiptConfirmed = row.receiptConfirmedAt instanceof Date;
        const availableActions: string[] = [];
        const retired = isRetiredProjectEmployeeLoan(row);
        if (
          !retired &&
          isDraft &&
          (applicantUserId === actorUserId || handlerUserId === actorUserId)
        ) {
          availableActions.push("edit_draft", "resubmit", "abandon_draft");
        }
        if (
          !retired &&
          row.status === "approval_pending" &&
          applicantUserId === actorUserId &&
          withdrawablePageExpenseIds.has(row.id)
        ) {
          availableActions.push("withdraw");
        }
        if (
          !retired &&
          ["approval_pending", "approved_pending_payment"].includes(row.status) &&
          !paid &&
          !receiptConfirmed &&
          canPerform("project_expense.void", roleKeys)
        ) {
          availableActions.push("void");
        }
        return {
          ...row,
          requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
          approvedAmountCents:
            row.approvedAmountCents === null ? null : moneyCentsToApi(row.approvedAmountCents),
          paidAmountCents: moneyCentsToApi(row.paidAmountCents),
          hasAttachment: Boolean(attachmentFileId),
          hasApprovalPdf: pdfBusinessIds.has(row.id),
          isPurchaseExecuted: Boolean(row.purchaseExecutedAt),
          isReceiptConfirmed: receiptConfirmed,
          purchaseExecutedAt: row.purchaseExecutedAt?.toISOString() ?? null,
          receiptConfirmedAt: row.receiptConfirmedAt?.toISOString() ?? null,
          lifecycleKind: isDraft ? ("approval_draft" as const) : ("formal_record" as const),
          ledgerView: isDraft
            ? ("my_drafts" as const)
            : ended
              ? ("ended" as const)
              : ("formal_ledger" as const),
          hasPersistentDraft: isDraft,
          availableActions,
          blockedReasons: receiptConfirmed
            ? ["已确认收货，不能普通作废"]
            : paid
              ? ["已有实付记录，不能删除或普通作废"]
              : [],
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString()
        };
      });

      let total = 0;
      let approvalPending = 0;
      let approvedPendingPayment = 0;
      let paidCount = 0;
      let totalRequestedCents = 0n;
      let totalPaidCents = 0n;
      let formalTotal = 0;
      let endedTotal = 0;
      let formalRequestedCents = 0n;
      let formalPaidCents = 0n;

      for (const group of statusGroups) {
        const count = group._count._all;
        const reqSum = group._sum.requestedAmountCents ?? 0n;
        const paidSum = group._sum.paidAmountCents ?? 0n;
        total += count;
        totalRequestedCents += reqSum;
        totalPaidCents += paidSum;
        if (group.status === "approval_pending") approvalPending += count;
        if (group.status === "approved_pending_payment" || group.status === "partially_paid") {
          approvedPendingPayment += count;
        }
        if (group.status === "paid") paidCount += count;
        if (group.status === "draft") {
          continue;
        }
        if (endedStatuses.includes(group.status)) {
          endedTotal += count;
        } else {
          formalTotal += count;
          formalRequestedCents += reqSum;
          formalPaidCents += paidSum;
        }
      }

      const viewCounts: Record<ProjectExpenseLedgerView, number> = {
        formal_ledger: formalTotal,
        my_drafts: myDraftsCount,
        returned_for_revision: 0,
        ended: endedTotal
      };
      const viewTotal = viewCounts[view];

      return {
        rows: mappedPageRows,
        summary: {
          total,
          approvalPending,
          approvedPendingPayment,
          paid: paidCount,
          paymentBlocked: 0,
          totalRequestedCents: moneyCentsToApi(totalRequestedCents),
          totalPaidCents: moneyCentsToApi(totalPaidCents)
        },
        view,
        hasPersistentDraft: false,
        localUnsavedAction: "discard_local",
        pagination: {
          page,
          pageSize,
          total: viewTotal,
          totalPages: viewTotal === 0 ? 0 : Math.ceil(viewTotal / pageSize)
        },
        viewCounts,
        statistics: {
          formalTotal,
          pendingApproval: approvalPending,
          pendingPayment: approvedPendingPayment,
          paid: paidCount,
          formalRequestedAmountCents: moneyCentsToApi(formalRequestedCents),
          formalPaidAmountCents: moneyCentsToApi(formalPaidCents)
        }
      };
    }

    const rows = await this.prisma.projectExpenseRequest.findMany({
      where: baseWhere,
      orderBy: [{ createdAt: "desc" }, { code: "asc" }],
      ...(query ? {} : { take: 100 }),
      select: rowSelect
    });

    const pdfBusinessIds = rows.length
      ? new Set(
          (
            await this.prisma.pdfDocument.findMany({
              where: {
                businessType: "project_expense_request",
                businessId: { in: rows.map((row) => row.id) },
                templateKey: APPROVAL_PDF_TEMPLATE_KEY
              },
              select: { businessId: true }
            })
          ).map((pdf) => pdf.businessId)
        )
      : new Set<string>();

    const withdrawableExpenseIds = await this.findWithdrawableExpenseRequestIds(
      rows,
      actorUserId
    );
    const mappedRows = rows.map(({ attachmentFileId, applicantUserId, handlerUserId, ...row }) => {
      const isDraft = row.status === "draft";
      const ended = ["withdrawn", "rejected", "voided"].includes(row.status);
      const paid = row.paidAmountCents > 0n || row.status === "paid";
      const receiptConfirmed = row.receiptConfirmedAt instanceof Date;
      const availableActions: string[] = [];
      const retired = isRetiredProjectEmployeeLoan(row);
      if (
        !retired &&
        isDraft &&
        (applicantUserId === actorUserId || handlerUserId === actorUserId)
      ) {
        availableActions.push("edit_draft", "resubmit", "abandon_draft");
      }
      if (
        !retired &&
        row.status === "approval_pending" &&
        applicantUserId === actorUserId &&
        withdrawableExpenseIds.has(row.id)
      ) {
        availableActions.push("withdraw");
      }
      if (
        !retired &&
        ["approval_pending", "approved_pending_payment"].includes(row.status) &&
        !paid &&
        !receiptConfirmed &&
        canPerform("project_expense.void", roleKeys)
      ) {
        availableActions.push("void");
      }
      return {
        ...row,
        requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
        approvedAmountCents:
          row.approvedAmountCents === null ? null : moneyCentsToApi(row.approvedAmountCents),
        paidAmountCents: moneyCentsToApi(row.paidAmountCents),
        hasAttachment: Boolean(attachmentFileId),
        hasApprovalPdf: pdfBusinessIds.has(row.id),
        isPurchaseExecuted: Boolean(row.purchaseExecutedAt),
        isReceiptConfirmed: receiptConfirmed,
        purchaseExecutedAt: row.purchaseExecutedAt?.toISOString() ?? null,
        receiptConfirmedAt: row.receiptConfirmedAt?.toISOString() ?? null,
        lifecycleKind: isDraft ? ("approval_draft" as const) : ("formal_record" as const),
        ledgerView: isDraft
          ? ("my_drafts" as const)
          : ended
            ? ("ended" as const)
            : ("formal_ledger" as const),
        hasPersistentDraft: isDraft,
        availableActions,
        blockedReasons: receiptConfirmed
          ? ["已确认收货，不能普通作废"]
          : paid
            ? ["已有实付记录，不能删除或普通作废"]
            : [],
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
      };
    });
    const summary = {
      total: rows.length,
      approvalPending: rows.filter((row) => row.status === "approval_pending").length,
      approvedPendingPayment: rows.filter((row) =>
        ["approved_pending_payment", "partially_paid"].includes(row.status)
      ).length,
      paid: rows.filter((row) => row.status === "paid").length,
      paymentBlocked: 0,
      totalRequestedCents: moneyCentsToApi(
        sumDbMoneyToBigInt(rows.map((row) => row.requestedAmountCents), "项目支出申请合计")
      ),
      totalPaidCents: moneyCentsToApi(
        sumDbMoneyToBigInt(rows.map((row) => row.paidAmountCents), "项目支出实付合计")
      )
    };

    if (!query) {
      return { rows: mappedRows, summary };
    }

    const view = this.projectExpenseLedgerView(query.view);
    const page = this.positiveInteger(query.page, 1);
    const pageSize = Math.min(this.positiveInteger(query.pageSize, 20), 100);
    const byView = {
      formal_ledger: mappedRows.filter((row) => row.ledgerView === "formal_ledger"),
      my_drafts: mappedRows.filter((row) => row.ledgerView === "my_drafts"),
      returned_for_revision: [],
      ended: mappedRows.filter((row) => row.ledgerView === "ended")
    } satisfies Record<ProjectExpenseLedgerView, typeof mappedRows>;
    const selectedRows = byView[view];
    const offset = (page - 1) * pageSize;
    const formalRows = rows.filter(
      (row) => !["draft", "withdrawn", "rejected", "voided"].includes(row.status)
    );

    return {
      rows: selectedRows.slice(offset, offset + pageSize),
      summary,
      view,
      hasPersistentDraft: false,
      localUnsavedAction: "discard_local",
      pagination: {
        page,
        pageSize,
        total: selectedRows.length,
        totalPages: selectedRows.length === 0 ? 0 : Math.ceil(selectedRows.length / pageSize)
      },
      viewCounts: {
        formal_ledger: byView.formal_ledger.length,
        my_drafts: byView.my_drafts.length,
        returned_for_revision: byView.returned_for_revision.length,
        ended: byView.ended.length
      },
      statistics: {
        formalTotal: formalRows.length,
        pendingApproval: formalRows.filter((row) => row.status === "approval_pending").length,
        pendingPayment: formalRows.filter((row) =>
          ["approved_pending_payment", "partially_paid"].includes(row.status)
        ).length,
        paid: formalRows.filter((row) => row.status === "paid").length,
        formalRequestedAmountCents: moneyCentsToApi(
          sumDbMoneyToBigInt(
            formalRows.map((row) => row.requestedAmountCents),
            "项目支出正式台账申请合计"
          )
        ),
        formalPaidAmountCents: moneyCentsToApi(
          sumDbMoneyToBigInt(
            formalRows.map((row) => row.paidAmountCents),
            "项目支出正式台账实付合计"
          )
        )
      }
    };
  }

  async getApprovalDetail(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string
  ): Promise<ProjectExpenseApprovalLifecycleReadModel> {
    const expense = await this.prisma.projectExpenseRequest.findFirst({
      where: { id: expenseRequestId, projectId },
      select: {
        id: true,
        projectId: true,
        code: true,
        expenseType: true,
        expenseSubtype: true,
        paymentSubject: true,
        reason: true,
        paymentMethod: true,
        counterpartyName: true,
        counterpartyAccountName: true,
        counterpartyBankName: true,
        counterpartyBankAccount: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        purchaseExecutedAt: true,
        receiptConfirmedByUserId: true,
        receiptConfirmedAt: true,
        receiptConfirmationIdempotencyKey: true,
        receiptConfirmationNote: true,
        applicantUserId: true,
        handlerUserId: true,
        status: true,
        updatedAt: true
      }
    });
    if (!expense) {
      throw new NotFoundException("项目支出申请不存在");
    }

    const [actorRoleKeys, instances, financeRoleAccess] = await Promise.all([
      this.loadActorRoleKeys(this.prisma, actorUserId, projectId),
      expense.status === "approval_pending"
        ? this.prisma.approvalInstance.findMany({
          where: {
            businessType: "project_expense_request",
            businessId: expense.id,
            flowType: "project_expense.approve",
            status: "in_progress"
          },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: 2,
          select: {
            id: true,
            status: true,
            currentNodeIndex: true,
            frozenNodes: true,
            applicantUserId: true,
            updatedAt: true
          }
        })
        : Promise.resolve([]),
      this.currentProjectExpenseFinanceRoleAccess(
        this.prisma,
        actorUserId,
        projectId
      )
    ]);
    const instance = instances.length === 1 ? instances[0]! : null;
    const nodes = (instance?.frozenNodes ?? []) as unknown as ProjectExpenseApprovalNode[];
    const isParallel = isParallelApprovalRound(nodes);
    const currentNode = instance ? nodes[instance.currentNodeIndex] ?? null : null;
    const activeIndexes = instance
      ? activeApprovalNodeIndexes(nodes, instance.currentNodeIndex)
      : [];
    const retired = isRetiredProjectEmployeeLoan(expense);
    const isApprovalApplicant = instance?.applicantUserId === actorUserId;
    const pendingDuties: ProjectExpensePendingDuty[] = [];
    let anyMatchedIdentity = false;
    let blockedBySelfReview = false;
    if (instance) {
      for (const nodeIndex of activeIndexes) {
        const node = nodes[nodeIndex];
        if (!node) continue;
        const identity = this.resolveProjectExpenseReviewIdentity(
          node,
          actorUserId,
          actorRoleKeys
        );
        if (!identity) continue;
        anyMatchedIdentity = true;
        const isLeaderSelfReview = isProjectExpenseLeaderSelfReview(
          instance.applicantUserId,
          actorUserId,
          identity
        );
        if (isApprovalApplicant && !isLeaderSelfReview) {
          blockedBySelfReview = true;
          continue;
        }
        if (!retired && expense.status === "approval_pending") {
          pendingDuties.push({
            nodeIndex,
            name: node.name,
            roleKeys: [...node.roleKeys],
            canSetApprovedAmount: isParallel
              ? isExecutiveProjectExpenseNode(node)
              : nodeIndex === nodes.length - 1,
            requiresSelfReviewConfirmation: isLeaderSelfReview
          });
        }
      }
    }
    const isExpenseApplicant = expense.applicantUserId === actorUserId;
    const isExpenseHandler =
      Boolean(expense.handlerUserId) && expense.handlerUserId === actorUserId;
    const isDraftOwner = isExpenseApplicant || isExpenseHandler;
    const canReadAsExpenseExecutor =
      canPerform("project_expense.execution", actorRoleKeys) ||
      canPerform("project_expense.finance_record", actorRoleKeys);
    const canExecuteExpense =
      financeRoleAccess.actorActive &&
      financeRoleAccess.canRecordExecution;
    if (
      !canReadDraftRecord({
        status: expense.status,
        actorUserId,
        ownerUserIds: [expense.applicantUserId, expense.handlerUserId]
      })
    ) {
      throw new ForbiddenException("无权查看该项目支出审批详情");
    }
    if (
      !isDraftOwner &&
      !canPerform("project_expense.approve", actorRoleKeys) &&
      !canReadAsExpenseExecutor &&
      !anyMatchedIdentity
    ) {
      throw new ForbiddenException("无权查看该项目支出审批详情");
    }
    const paidAmountCents = expense.paidAmountCents ?? 0n;
    const financeRecords =
      paidAmountCents > 0n
        ? await this.prisma.financeRecord.findMany({
            where: {
              projectExpenseRequestId: expense.id,
              direction: "outflow"
            },
            select: { amountCents: true }
          })
        : [];
    const financeRecordedAmountCents = sumDbMoneyToBigInt(
      financeRecords.map((record) => record.amountCents),
      "项目支出财务入账金额"
    );
    if (financeRecordedAmountCents > paidAmountCents) {
      throw new ConflictException(
        "项目支出财务入账事实超过实付金额，请联系管理员核对"
      );
    }
    const financeRemainingAmountCents =
      paidAmountCents - financeRecordedAmountCents;
    const usedFinancingUsage =
      expense.status === "approval_pending" && isExpenseApplicant
        ? await this.prisma.projectExpenseFinancingQuotaUsage.findFirst({
            where: {
              projectExpenseRequestId: expense.id,
              status: "used"
            },
            select: { id: true }
          })
        : null;
    const primaryDuty = pendingDuties[0] ?? null;
    const isLeaderSelfReview = primaryDuty?.requiresSelfReviewConfirmation ?? false;
    const disabledReason = retired
      ? PROJECT_EMPLOYEE_LOAN_RETIRED
      : expense.status !== "approval_pending"
      ? "当前项目支出状态不可审批"
      : instances.length !== 1
        ? "项目支出审批实例异常，请联系管理员处理"
        : activeIndexes.length === 0 || (!isParallel && !currentNode)
        ? "项目支出当前审批节点不存在"
        : !anyMatchedIdentity
          ? "当前账号不是本审批节点处理人"
          : pendingDuties.length === 0 && blockedBySelfReview
            ? "申请人不能审批自己发起的业务"
            : undefined;
    const reviewEnabled = !retired && expense.status === "approval_pending" && Boolean(primaryDuty);
    const reviewApprovalContext =
      reviewEnabled &&
      instance &&
      primaryDuty &&
      expense.updatedAt instanceof Date &&
      instance.updatedAt instanceof Date
        ? {
            expectedExpenseUpdatedAt: expense.updatedAt.toISOString(),
            expectedApprovalInstanceId: instance.id,
            expectedNodeIndex: primaryDuty.nodeIndex,
            expectedApprovalUpdatedAt: instance.updatedAt.toISOString()
          }
        : null;
    const approvedAmountCents = expense.approvedAmountCents;
    const remainingAmountCents =
      approvedAmountCents !== null && approvedAmountCents > paidAmountCents
        ? approvedAmountCents - paidAmountCents
        : 0n;
    const executionEnabled =
      !retired &&
      canExecuteExpense &&
      ["approved_pending_payment", "partially_paid"].includes(expense.status) &&
      approvedAmountCents !== null &&
      remainingAmountCents > 0n &&
      (expense.expenseType !== "spot_purchase" ||
        expense.purchaseExecutedAt instanceof Date) &&
      expense.updatedAt instanceof Date;
    const executionContext = executionEnabled
      ? { expectedExpenseUpdatedAt: expense.updatedAt.toISOString() }
      : null;
    const financeEnabled =
      !retired &&
      financeRoleAccess.actorActive &&
      financeRoleAccess.canRecordFinance &&
      ["partially_paid", "paid"].includes(
        expense.status
      ) &&
      paidAmountCents > 0n &&
      financeRemainingAmountCents > 0n &&
      expense.updatedAt instanceof Date;
    const financeContext = financeEnabled
      ? { expectedExpenseUpdatedAt: expense.updatedAt.toISOString() }
      : null;
    const isDraft = expense.status === "draft";
    const ended = ["withdrawn", "rejected", "voided"].includes(expense.status);
    const availableActions: DetailActionReadModel[] = [];
    const blockedReasons: string[] = [];
    const draftContext: ProjectExpenseDraftContext | null =
      !retired && isDraft && isDraftOwner && expense.updatedAt instanceof Date
        ? {
            expectedExpenseUpdatedAt: expense.updatedAt.toISOString(),
            paymentMethod: expense.paymentMethod ?? null,
            counterpartyName: expense.counterpartyName ?? null,
            counterpartyAccountName: expense.counterpartyAccountName ?? null,
            counterpartyBankName: expense.counterpartyBankName ?? null,
            counterpartyBankAccount: expense.counterpartyBankAccount ?? null
          }
        : null;
    const canWithdrawBeforeFirstApproval =
      !retired &&
      expense.status === "approval_pending" &&
      isExpenseApplicant &&
      instance?.applicantUserId === actorUserId &&
      !usedFinancingUsage
        ? await canWithdrawApprovalInstanceBeforeFirstApproval(this.prisma, instance)
        : false;
    const withdrawalContext =
      !retired &&
      expense.status === "approval_pending" &&
      isExpenseApplicant &&
      instance?.applicantUserId === actorUserId &&
      !usedFinancingUsage &&
      canWithdrawBeforeFirstApproval &&
      expense.updatedAt instanceof Date &&
      instance.updatedAt instanceof Date
        ? {
            expectedExpenseUpdatedAt:
              expense.updatedAt.toISOString(),
            expectedApprovalInstanceId: instance.id,
            expectedNodeIndex: instance.currentNodeIndex,
            expectedApprovalUpdatedAt:
              instance.updatedAt.toISOString()
          }
        : null;
    if (executionEnabled) {
      availableActions.push(
        detailAction({
          key: "record_execution",
          label: "登记实付",
          kind: "primary",
          roleKeys: actorRoleKeys,
          requiredAction: "project_expense.execution",
          enabled: true
        })
      );
    }
    if (financeEnabled) {
      availableActions.push(
        detailAction({
          key: "record_finance",
          label: "财务入账",
          kind: "primary",
          roleKeys: actorRoleKeys,
          requiredAction: "project_expense.finance_record",
          enabled: true,
          requiresPassword: true,
          skipRoleCheck: true
        })
      );
    }
    if (expense.status === "approval_pending") {
      availableActions.push(detailAction({
        key: "review_approval",
        label: "审批项目支出",
        kind: "primary",
        roleKeys: actorRoleKeys,
        requiredAction: "project_expense.approve",
        skipRoleCheck: true,
        enabled: reviewApprovalContext !== null,
        disabledReason,
        requiresSelfReviewConfirmation: isLeaderSelfReview
      }));
    }
    if (retired) {
      blockedReasons.push(PROJECT_EMPLOYEE_LOAN_RETIRED);
    } else if (isDraft) {
      if (draftContext) {
        availableActions.push(
          detailAction({
            key: "edit_draft",
            label: "编辑草稿",
            kind: "primary",
            roleKeys: actorRoleKeys,
            skipRoleCheck: true,
            enabled: true
          }),
          detailAction({
            key: "resubmit",
            label: "重新提交审批",
            kind: "primary",
            roleKeys: actorRoleKeys,
            skipRoleCheck: true,
            enabled: true
          }),
          detailAction({
            key: "abandon_draft",
            label: "放弃申请",
            kind: "danger",
            roleKeys: actorRoleKeys,
            skipRoleCheck: true,
            enabled: true
          })
        );
      } else {
        blockedReasons.push("只有原申请人或经办人可以编辑、重提或放弃项目支出草稿");
      }
    } else if (ended) {
      blockedReasons.push("项目支出申请已结束，只能查看历史记录");
    } else if (expense.receiptConfirmedAt instanceof Date) {
      blockedReasons.push("已确认收货，不能普通作废");
    } else if (paidAmountCents > 0n || ["partially_paid", "paid"].includes(expense.status)) {
      blockedReasons.push("已有实付记录，不能删除或普通作废");
    } else if (expense.status === "approval_pending") {
      if (withdrawalContext) {
        availableActions.push(detailAction({
          key: "withdraw",
          label: "撤回项目支出申请",
          kind: "danger",
          roleKeys: actorRoleKeys,
          skipRoleCheck: true,
          enabled: true
        }));
      } else if (isExpenseApplicant && usedFinancingUsage) {
        blockedReasons.push(
          "已有实付资金占用的项目支出不能撤回"
        );
      } else if (
        isExpenseApplicant &&
        instance?.applicantUserId === actorUserId &&
        !canWithdrawBeforeFirstApproval
      ) {
        blockedReasons.push(APPROVAL_WITHDRAWAL_BLOCKED_AFTER_APPROVAL_MESSAGE);
      }
      if (canPerform("project_expense.void", actorRoleKeys)) {
        availableActions.push(detailAction({
          key: "void",
          label: "作废项目支出申请",
          kind: "danger",
          roleKeys: actorRoleKeys,
          requiredAction: "project_expense.void",
          enabled: true,
          requiresComment: true
        }));
      }
      if (!availableActions.some((action) => action.enabled)) {
        blockedReasons.push("只有申请人可以撤回，或由具备作废权限的岗位结束审批中的项目支出申请");
      }
    } else if (expense.status === "approved_pending_payment") {
      if (canPerform("project_expense.void", actorRoleKeys)) {
        availableActions.push(detailAction({
          key: "void",
          label: "作废项目支出申请",
          kind: "danger",
          roleKeys: actorRoleKeys,
          requiredAction: "project_expense.void",
          enabled: true,
          requiresComment: true
        }));
      } else {
        blockedReasons.push("当前岗位无权作废已批待付的项目支出申请");
      }
    }

    return {
      id: expense.id,
      projectId: expense.projectId,
      code: expense.code,
      title: `${expense.code} · ${expense.paymentSubject}`,
      status: expense.status,
      statusLabel: projectExpenseStatusLabel(expense.status),
      expenseTypeLabel: projectExpenseTypeLabel(expense.expenseType),
      expenseSubtypeLabel: projectExpenseSubtypeLabel(expense.expenseSubtype),
      paymentSubject: expense.paymentSubject,
      reason: expense.reason,
      paymentMethod: expense.paymentMethod ?? null,
      counterpartyName: expense.counterpartyName ?? null,
      counterpartyAccountName: expense.counterpartyAccountName ?? null,
      counterpartyBankName: expense.counterpartyBankName ?? null,
      counterpartyBankAccount: expense.counterpartyBankAccount ?? null,
      requestedAmountCents: moneyCentsToApi(expense.requestedAmountCents),
      approvedAmountCents:
        expense.approvedAmountCents === null ? null : moneyCentsToApi(expense.approvedAmountCents),
      paidAmountCents: moneyCentsToApi(paidAmountCents),
      remainingAmountCents: moneyCentsToApi(remainingAmountCents),
      financeRecordedAmountCents: moneyCentsToApi(
        financeRecordedAmountCents
      ),
      financeRemainingAmountCents: moneyCentsToApi(
        financeRemainingAmountCents
      ),
      receiptConfirmedAt:
        expense.receiptConfirmedAt?.toISOString() ?? null,
      receiptConfirmedByUserId:
        expense.receiptConfirmedByUserId ?? null,
      receiptConfirmationIdempotencyKey:
        expense.receiptConfirmationIdempotencyKey ?? null,
      receiptConfirmationNote:
        expense.receiptConfirmationNote ?? null,
      currentNodeName:
        isParallel && instance && expense.status === "approval_pending" && activeIndexes.length > 0
          ? "多人审批"
          : currentNode?.name ?? null,
      canSetApprovedAmount: Boolean(
        reviewApprovalContext &&
        (isParallel
          ? pendingDuties.some((duty) => duty.canSetApprovedAmount)
          : primaryDuty?.canSetApprovedAmount)
      ),
      reviewAction: detailAction({
        key: "review",
        label: "审批项目支出",
        kind: "primary",
        roleKeys: actorRoleKeys,
        enabled: reviewEnabled,
        disabledReason,
        skipRoleCheck: true,
        requiresSelfReviewConfirmation: isLeaderSelfReview
      }),
      approvalTimeline: await approvalTimelineForBusiness(
        this.prisma,
        "project_expense_request",
        expense.id
      ),
      lifecycleKind: isDraft ? "approval_draft" : "formal_record",
      ledgerView: isDraft ? "my_drafts" : ended ? "ended" : "formal_ledger",
      lifecycleUpdatedAt: expense.updatedAt instanceof Date ? expense.updatedAt.toISOString() : null,
      hasPersistentDraft: isDraft,
      historicalEmployeeLoan: retired,
      availableActions,
      blockedReasons,
      withdrawalContext,
      draftContext,
      reviewApprovalContext,
      isParallel: Boolean(instance && isParallel),
      pendingDuties,
      executionContext,
      financeContext,
      receiptContext: null
    };
  }

  async getActionCapability(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string
  ) {
    const expense = await this.prisma.projectExpenseRequest.findFirst({
      where: { id: expenseRequestId, projectId },
      select: {
        id: true,
        projectId: true,
        expenseType: true,
        expenseSubtype: true,
        status: true,
        applicantUserId: true,
        handlerUserId: true,
        attachmentFileId: true,
        purchaseExecutedAt: true,
        receiptConfirmedAt: true,
        paidAmountCents: true,
        voidedAt: true
      }
    });
    if (!expense) throw new NotFoundException("项目支出申请不存在");
    if (
      !canReadDraftRecord({
        status: expense.status,
        actorUserId,
        ownerUserIds: [expense.applicantUserId, expense.handlerUserId]
      })
    ) {
      throw new ForbiddenException("无权查看该项目支出申请");
    }
    const roleKeys = await this.loadActorRoleKeys(this.prisma, actorUserId, projectId);
    const isDraftOwner =
      expense.applicantUserId === actorUserId ||
      (Boolean(expense.handlerUserId) && expense.handlerUserId === actorUserId);
    const canReadAll = roleKeys.some((role) => PROJECT_EXPENSE_READ_ROLES.includes(role));
    const canReadGeneral = isDraftOwner || canReadAll;
    const canRead =
      canReadGeneral ||
      (expense.expenseType === "spot_purchase" && roleKeys.includes("material_staff"));
    if (!canRead) throw new ForbiddenException("无权查看该项目支出申请");

    const paid = expense.paidAmountCents > 0n || expense.status === "paid";
    const receiptConfirmed = expense.receiptConfirmedAt instanceof Date;
    const availableActions: string[] = [];
    if (
      !isRetiredProjectEmployeeLoan(expense) &&
      !expense.voidedAt &&
      expense.status === "draft" &&
      isDraftOwner
    ) {
      availableActions.push("edit_draft", "resubmit", "abandon_draft");
    }
    if (
      !isRetiredProjectEmployeeLoan(expense) &&
      !expense.voidedAt &&
      ["approval_pending", "approved_pending_payment"].includes(expense.status) &&
      !paid &&
      !receiptConfirmed &&
      canPerform("project_expense.void", roleKeys)
    ) {
      availableActions.push("void");
    }
    if (
      !expense.voidedAt &&
      expense.expenseType === "spot_purchase" &&
      expense.status === "approved_pending_payment" &&
      !(expense.purchaseExecutedAt instanceof Date) &&
      canPerform("project_expense.purchase_execute", roleKeys)
    ) {
      availableActions.push("record_purchase_execution");
    }
    if (!expense.voidedAt && expense.attachmentFileId) {
      availableActions.push("download_attachment");
    }
    if (!expense.voidedAt && canReadGeneral) {
      const pdf = await this.prisma.pdfDocument.findFirst({
        where: {
          businessType: "project_expense_request",
          businessId: expense.id,
          templateKey: APPROVAL_PDF_TEMPLATE_KEY
        },
        select: { id: true }
      });
      if (pdf) availableActions.push("download_approval_pdf");
    }
    return { projectId, expenseRequestId: expense.id, availableActions };
  }

  async createAttachmentDownloadTicket(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    confirmationPassword?: string,
    downloadReason?: string,
    accessMode?: "download" | "preview"
  ) {
    if (!this.files) {
      throw new Error("File service is required to create project expense attachment download ticket");
    }

    const unavailable = "项目支出附件不可下载";
    const expense = await this.prisma.projectExpenseRequest.findFirst({
      where: { id: expenseRequestId, projectId, voidedAt: null },
      select: {
        id: true,
        projectId: true,
        applicantUserId: true,
        expenseType: true,
        attachmentFileId: true
      }
    });
    if (!expense) {
      throw new BadRequestException(unavailable);
    }
    if (!expense.attachmentFileId) {
      throw new BadRequestException(unavailable);
    }
    const roleKeys = await this.loadActorRoleKeys(
      this.prisma,
      actorUserId,
      expense.projectId
    );
    const canRead =
      expense.applicantUserId === actorUserId ||
      roleKeys.some((role) => PROJECT_EXPENSE_READ_ROLES.includes(role)) ||
      (expense.expenseType === "spot_purchase" && roleKeys.includes("material_staff"));
    if (!canRead) {
      throw new ForbiddenException(unavailable);
    }

    if (confirmationPassword?.trim()) {
      if (!this.auth) {
        throw new Error("Auth service is required to confirm project expense attachment download");
      }
      await this.auth.confirmPassword(actorUserId, confirmationPassword);
    }
    const resolvedReason =
      downloadReason?.trim() || (accessMode === "preview" ? "项目支出附件在线预览" : "项目支出附件下载");
    return this.files.createDownloadTicket(expense.attachmentFileId, {
      actorUserId,
      downloadReason: resolvedReason,
      ...(accessMode ? { accessMode } : {})
    });
  }

  async createApprovalPdfDownloadTicket(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    confirmationPassword?: string,
    downloadReason?: string
  ) {
    if (!this.files) {
      throw new Error("File service is required to create project expense approval PDF download ticket");
    }

    const unavailable = "项目支出审批单不可下载";
    const expense = await this.prisma.projectExpenseRequest.findFirst({
      where: { projectId, voidedAt: null, OR: [{ id: expenseRequestId }, { code: expenseRequestId }] },
      select: { id: true, projectId: true, applicantUserId: true }
    });
    if (!expense) {
      throw new BadRequestException(unavailable);
    }
    const roleKeys = await this.loadActorRoleKeys(this.prisma, actorUserId, expense.projectId);
    const canRead =
      expense.applicantUserId === actorUserId ||
      roleKeys.some((role) => PROJECT_EXPENSE_READ_ROLES.includes(role));
    if (!canRead) {
      throw new ForbiddenException(unavailable);
    }
    if (!this.approvalForms) throw new BadRequestException("审批单下载服务暂不可用");
    const resolvedReason = downloadReason?.trim() || "项目支出审批单下载";
    return this.approvalForms.renderForDownload(
      "project_expense_request",
      expense.id,
      actorUserId,
      confirmationPassword?.trim() || undefined,
      resolvedReason
    );
  }

  async create(projectId: string, actorUserId: string, input: CreateProjectExpenseRequestDto) {
    const code = requiredTrimmed(input.code, "支出单号必填");
    const expenseType = enumValue(input.expenseType, EXPENSE_TYPES, "项目支出类型无效");
    if (
      expenseType === "comprehensive_expense" ||
      expenseType === "reimbursement" ||
      expenseType === "loan_reserve"
    ) {
      throw new GoneException(
        "旧项目支出入口已停止新建，请使用费用与报销流程"
      );
    }
    const expenseSubtype = enumValue(input.expenseSubtype, EXPENSE_SUBTYPES, "项目支出明细类型无效");
    const paymentMethod = enumValue(input.paymentMethod, PAYMENT_METHODS, "项目支出付款方式无效");
    assertExpenseSubtypeMatchesType(expenseType, expenseSubtype);
    const paymentSubject = requiredTrimmed(input.paymentSubject, "付款主体必填");
    const reason = requiredTrimmed(input.reason, "付款事由必填");
    const requestedAmountCents = positiveMoneyCents(input.requestedAmountCents, "申请金额必须大于零");
    if (expenseType === "sporadic_payment") {
      throw new GoneException(
        "旧零星支出入口已停止新建，请使用零星费用支付流程"
      );
    }
    if (expenseType === "spot_purchase") {
      throw new GoneException(
        "旧零星采购入口已停止新建，请使用零星材料申请流程"
      );
    }
    const attachmentFileId = input.attachmentFileId?.trim() || undefined;

    let noticeQueued = false;
    const request = await this.prisma.$transaction(async (tx) => {
      const [project, attachmentFile] = await Promise.all([
        tx.project.findFirst({ where: { id: projectId, isActive: true }, select: { id: true } }),
        attachmentFileId
          ? tx.fileObject.findUnique({
              where: { id: attachmentFileId },
              select: { id: true, uploadedByUserId: true }
            })
          : Promise.resolve(null)
      ]);
      if (!project) {
        throw new NotFoundException("项目不存在或已停用");
      }
      if (attachmentFileId && !attachmentFile) {
        throw new NotFoundException("项目支出附件不存在");
      }
      if (attachmentFile && attachmentFile.uploadedByUserId !== actorUserId) {
        throw new BadRequestException("项目支出附件必须由申请人本人上传");
      }
      const frozenNodes = await this.freezeApprovalNodes(
        tx,
        project.id,
        expenseType,
        actorUserId
      );
      const request = await tx.projectExpenseRequest.create({
        data: {
          projectId: project.id,
          code,
          expenseType,
          expenseSubtype,
          paymentSubject,
          reason,
          requestedAmountCents,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          paymentMethod,
          counterpartyName: trimmedOrNull(input.counterpartyName),
          counterpartyAccountName: trimmedOrNull(input.counterpartyAccountName),
          counterpartyBankName: trimmedOrNull(input.counterpartyBankName),
          counterpartyBankAccount: trimmedOrNull(input.counterpartyBankAccount),
          handlerUserId: input.handlerUserId?.trim() || actorUserId,
          applicantUserId: actorUserId,
          attachmentFileId,
          status: "approval_pending"
        }
      });

      const round = await tx.approvalInstance.create({
        data: {
          flowType: "project_expense.approve",
          businessType: "project_expense_request",
          businessId: request.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.submit",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: {
          projectId: project.id,
          code,
          expenseType,
          expenseSubtype,
          requestedAmountCents: moneyCentsToApi(requestedAmountCents)
        }
      });

      if (round?.id) {
        noticeQueued = await this.approvalNotifications?.queue(tx, round.id, actorUserId) ?? false;
      }

      return request;
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();

    return projectExpensePostResponseToApi(request);
  }

  async reviewApproval(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: ReviewProjectExpenseApprovalDto
  ) {
    if (
      !["approve", "reject", "return_to_previous", "reject_previous"].includes(
        input.decision
      )
    ) {
      throw new BadRequestException("项目支出审批动作无效");
    }
    const isReturnToPrevious =
      input.decision === "return_to_previous" || input.decision === "reject_previous";
    if (input.decision !== "approve" && !input.comment?.trim()) {
      throw new BadRequestException("驳回或退回项目支出时必须填写审批意见");
    }
    const expectedExpenseUpdatedAt = new Date(input.expectedExpenseUpdatedAt);
    const expectedApprovalUpdatedAt = new Date(input.expectedApprovalUpdatedAt);
    const expectedApprovalInstanceId = input.expectedApprovalInstanceId?.trim();
    if (Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException("预期项目支出版本格式不正确");
    }
    if (Number.isNaN(expectedApprovalUpdatedAt.getTime())) {
      throw new BadRequestException("预期审批版本格式不正确");
    }
    if (!expectedApprovalInstanceId) {
      throw new BadRequestException("预期审批实例不能空白");
    }
    if (
      input.expectedNodeIndex !== undefined &&
      (!Number.isInteger(input.expectedNodeIndex) || input.expectedNodeIndex < 0)
    ) {
      throw new BadRequestException("预期审批节点格式不正确");
    }

    let noticeQueued = false;
    const reviewed = await this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequestById(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      if (request.status !== "approval_pending") {
        throw new ConflictException("当前项目支出已离开审批中，请刷新后重试");
      }

      const instances = await this.lockApprovalInstances(tx, request.id);
      if (instances.length === 0) {
        throw new ConflictException("项目支出审批实例不存在，请刷新后重试");
      }
      if (instances.length !== 1) {
        throw new ConflictException("项目支出审批实例异常，请联系管理员处理");
      }
      const instance = instances[0]!;
      const nodes = instance.frozenNodes as unknown as ProjectExpenseApprovalNode[];
      const isParallel = isParallelApprovalRound(nodes);
      if (hasVersionedApprovalNodes(nodes) && !isParallel) {
        throw new ConflictException("审批职责协议版本无效，请联系管理员核对");
      }
      const actorRoleKeys = await this.loadActorRoleKeys(tx, actorUserId, projectId);

      let targetNodeIndex: number;
      let targetNode: ProjectExpenseApprovalNode;
      let identity: ApprovalReviewIdentity;

      if (isParallel) {
        const activeIndexes = activeApprovalNodeIndexes(nodes, 0);
        if (activeIndexes.length === 0) {
          throw new ConflictException("当前审批轮次所有岗位均已完成审批，请刷新核对");
        }
        if (input.expectedNodeIndex !== undefined) {
          if (
            input.expectedNodeIndex < 0 ||
            input.expectedNodeIndex >= nodes.length ||
            !activeIndexes.includes(input.expectedNodeIndex)
          ) {
            throw new ConflictException("项目支出审批坐标已变化，请刷新页面后重试");
          }
          const selectedNode = nodes[input.expectedNodeIndex]!;
          const identityNode = input.decision === "approve"
            ? selectedNode
            : { ...selectedNode, approvedRoleKeys: [] };
          const selectedIdentity = this.resolveProjectExpenseReviewIdentity(
            identityNode,
            actorUserId,
            actorRoleKeys
          );
          if (!selectedIdentity) {
            throw new ForbiddenException(`当前账号不能处理“${selectedNode.name}”项目支出审批节点`);
          }
          targetNodeIndex = input.expectedNodeIndex;
          targetNode = selectedNode;
          identity = selectedIdentity;
        } else {
          const matchedDuties: Array<{
            nodeIndex: number;
            node: ProjectExpenseApprovalNode;
            identity: ApprovalReviewIdentity;
          }> = [];
          for (const idx of activeIndexes) {
            const candidateNode = nodes[idx];
            if (!candidateNode) continue;
            const identityNode = input.decision === "approve"
              ? candidateNode
              : { ...candidateNode, approvedRoleKeys: [] };
            const candidateIdentity = this.resolveProjectExpenseReviewIdentity(
              identityNode,
              actorUserId,
              actorRoleKeys
            );
            if (!candidateIdentity) continue;
            matchedDuties.push({
              nodeIndex: idx,
              node: candidateNode,
              identity: candidateIdentity
            });
          }
          if (matchedDuties.length === 0) {
            throw new ForbiddenException("当前账号不能处理当前项目支出审批节点");
          }
          const eligibleDuties = instance.applicantUserId === actorUserId
            ? matchedDuties.filter((duty) =>
                isProjectExpenseLeaderSelfReview(
                  instance.applicantUserId,
                  actorUserId,
                  duty.identity
                )
              )
            : matchedDuties;
          if (eligibleDuties.length > 1) {
            throw new BadRequestException("您同时兼任多个待审岗位，请先选择要办理的审批岗位");
          }
          const chosen = eligibleDuties[0] ?? matchedDuties[0]!;
          targetNodeIndex = chosen.nodeIndex;
          targetNode = chosen.node;
          identity = chosen.identity;
        }
      } else {
        const currentNode = nodes[instance.currentNodeIndex];
        if (!currentNode) {
          throw new BadRequestException("项目支出当前审批节点不存在");
        }
        const identityNode = input.decision === "approve"
          ? currentNode
          : { ...currentNode, approvedRoleKeys: [] };
        const currentIdentity = this.resolveProjectExpenseReviewIdentity(
          identityNode,
          actorUserId,
          actorRoleKeys
        );
        if (!currentIdentity) {
          throw new ForbiddenException(`当前账号不能处理“${currentNode.name}”项目支出审批节点`);
        }
        targetNodeIndex = instance.currentNodeIndex;
        targetNode = currentNode;
        identity = currentIdentity;
      }

      assertProjectEmployeeLoanWritable(request);
      const approvedRoleKey = identity.approvedRoleKey;

      const selfReview = await confirmApprovalSelfReview({
        applicantUserId: instance.applicantUserId,
        actorUserId,
        actorRoleKeys:
          identity.representedUserId === actorUserId && !identity.viaAssignment
            ? Array.from(new Set([...actorRoleKeys, approvedRoleKey]))
            : actorRoleKeys,
        approvedRoleKey,
        representedUserId: identity.representedUserId,
        viaAssignment: identity.viaAssignment,
        selfReviewReason: input.selfReviewReason,
        confirmationPassword: input.confirmationPassword,
        confirmPassword: this.auth
          ? (password) => this.auth!.confirmPassword(actorUserId, password)
          : undefined
      });

      if (
        !(request.updatedAt instanceof Date) ||
        request.updatedAt.getTime() !== expectedExpenseUpdatedAt.getTime() ||
        expectedApprovalInstanceId !== instance.id ||
        (!isParallel &&
          input.expectedNodeIndex !== undefined &&
          input.expectedNodeIndex !== instance.currentNodeIndex) ||
        !(instance.updatedAt instanceof Date) ||
        instance.updatedAt.getTime() !== expectedApprovalUpdatedAt.getTime()
      ) {
        throw new ConflictException("项目支出审批坐标已变化，请刷新页面后重试");
      }

      const auditCoordinates = {
        expectedExpenseUpdatedAt: expectedExpenseUpdatedAt.toISOString(),
        expectedApprovalInstanceId,
        expectedNodeIndex: input.expectedNodeIndex ?? targetNodeIndex,
        expectedApprovalUpdatedAt: expectedApprovalUpdatedAt.toISOString()
      };

      if (isReturnToPrevious) {
        if (isParallel) {
          throw new BadRequestException("并联审批只能退回原申请人修改");
        }
        if (targetNodeIndex === 0) {
          throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
        }
        const previousNodeIndex = targetNodeIndex - 1;
        const nextNodes = nodes.map((item, idx) =>
          idx === previousNodeIndex || idx === targetNodeIndex
            ? { ...item, approvedRoleKeys: [] }
            : item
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
            comment: input.comment?.trim() || undefined,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            metadata: {
              nodeIndex: targetNodeIndex,
              returnToNodeIndex: previousNodeIndex,
              ...(selfReview.isSelfReview ? selfReview.metadata : {})
            }
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "project_expense.approval.return_to_previous",
          businessType: "project_expense_request",
          businessId: request.id,
          metadata: {
            projectId,
            code: request.code,
            fromStatus: request.status,
            toStatus: "approval_pending",
            fromNodeIndex: targetNodeIndex,
            toNodeIndex: previousNodeIndex,
            nodeName: targetNode.name,
            approvedRoleKey,
            ...auditCoordinates,
            ...selfReview.metadata
          }
        });
        noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId) ?? false;
        return tx.projectExpenseRequest.update({
          where: { id: request.id },
          data: { status: "approval_pending" }
        });
      }

      if (input.decision === "reject") {
        const rejected = await tx.projectExpenseRequest.update({
          where: { id: request.id },
          data: { status: "rejected", approvedAmountCents: null }
        });
        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: { status: "rejected" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "reject",
            actorUserId,
            comment: input.comment?.trim() || undefined,
            approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...(isParallel || selfReview.isSelfReview
              ? {
                  metadata: {
                    ...(isParallel ? { nodeIndex: targetNodeIndex } : {}),
                    ...(selfReview.isSelfReview ? selfReview.metadata : {})
                  }
                }
              : {})
          }
        });
        await this.releaseFinancingQuotaUsage(
          tx,
          request.id,
          actorUserId,
          "project_expense.cash_pool.release.reject"
        );
        await this.audit.record(tx, {
          actorUserId,
          action: "project_expense.approval.reject",
          businessType: "project_expense_request",
          businessId: request.id,
          metadata: {
            projectId,
            code: request.code,
            fromStatus: request.status,
            toStatus: "rejected",
            fromNodeIndex: targetNodeIndex,
            toNodeIndex: null,
            nodeName: targetNode.name,
            approvedRoleKey,
            ...auditCoordinates,
            ...selfReview.metadata
          }
        });
        noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId, true) ?? false;
        return rejected;
      }

      const signature = await snapshotApprovalSignature(tx, actorUserId, {
        required: true
      });

      const nextNodes = [...nodes];
      const nextNode = { ...targetNode };
      const approvedRoleKeys = new Set(nextNode.approvedRoleKeys ?? []);
      approvedRoleKeys.add(approvedRoleKey);
      nextNode.approvedRoleKeys = [...approvedRoleKeys];
      nextNodes[targetNodeIndex] = nextNode;

      const remainingParallelIndexes = isParallel
        ? activeApprovalNodeIndexes(nextNodes, 0)
        : [];
      const flowCompleted = isParallel
        ? remainingParallelIndexes.length === 0
        : targetNodeIndex + 1 >= nextNodes.length;
      const nextNodeIndex = isParallel
        ? (flowCompleted ? nextNodes.length : remainingParallelIndexes[0]!)
        : targetNodeIndex + 1;

      const paidAmountCents = dbMoneyToBigInt(
        request.paidAmountCents,
        "项目支出已实付金额"
      );
      const parsedApprovedAmountCents =
        input.approvedAmountCents === undefined
          ? null
          : positiveMoneyCents(input.approvedAmountCents, "批准金额必须大于零");
      if (
        parsedApprovedAmountCents !== null &&
        parsedApprovedAmountCents !== request.requestedAmountCents
      ) {
        throw new BadRequestException("审批中不允许直接修改批准金额，如金额有误请退回申请人修改后重提");
      }
      const approvedAmountCents = request.requestedAmountCents;
      if (flowCompleted && approvedAmountCents < paidAmountCents) {
        throw new BadRequestException("批准金额不能低于已实付金额");
      }

      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: flowCompleted
          ? { status: "approved_pending_payment", approvedAmountCents }
          : { status: "approval_pending" }
      });
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: {
          currentNodeIndex: nextNodeIndex,
          frozenNodes: nextNodes as unknown as Prisma.InputJsonValue,
          status: flowCompleted ? "approved" : "in_progress"
        }
      });
      await tx.approvalActionLog.create({
        data: await withApprovalIdentity(tx, {
          approvalInstanceId: instance.id,
          action: "approve",
          actorUserId,
          comment: input.comment?.trim() || undefined,
          approvedRoleKey,
          representedUserId: identity.representedUserId,
          signatureFileIdSnapshot: signature.fileId,
          signatureSha256Snapshot: signature.sha256,
          signatureVersionIdSnapshot: signature.versionId,
          ...(isParallel || selfReview.isSelfReview
            ? {
                metadata: {
                  ...(isParallel ? { nodeIndex: targetNodeIndex } : {}),
                  ...(selfReview.isSelfReview ? selfReview.metadata : {})
                }
              }
            : {})
        }, signature)
      });
      if (flowCompleted) {
        await this.shrinkFinancingQuotaUsageToApprovedAmount(
          tx,
          request,
          approvedAmountCents,
          actorUserId
        );
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.approval.approve",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: {
          projectId,
          code: request.code,
          fromStatus: request.status,
          toStatus: flowCompleted ? "approved_pending_payment" : "approval_pending",
          fromNodeIndex: targetNodeIndex,
          toNodeIndex: nextNodeIndex,
          nodeName: targetNode.name,
          approvedRoleKey,
          flowCompleted,
          approvedAmountCents: flowCompleted
            ? moneyCentsToApi(approvedAmountCents)
            : undefined,
          ...auditCoordinates,
          ...selfReview.metadata
        }
      });
      if (!isParallel && !flowCompleted) {
        noticeQueued = await this.approvalNotifications?.queue(tx, instance.id, actorUserId) ?? false;
      }
      return updated;
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();

    if (reviewed.status === "approved_pending_payment" && this.files) {
      await this.ensureApprovalPdfArchive(reviewed.id, actorUserId).catch(() => undefined);
    }
    return reviewed;
  }

  async withdrawApproval(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: WithdrawProjectExpenseApprovalDto
  ) {
    const expectedExpenseUpdatedAt = new Date(
      input.expectedExpenseUpdatedAt
    );
    const expectedApprovalUpdatedAt = new Date(
      input.expectedApprovalUpdatedAt
    );
    if (
      Number.isNaN(expectedExpenseUpdatedAt.getTime()) ||
      Number.isNaN(expectedApprovalUpdatedAt.getTime()) ||
      !Number.isInteger(input.expectedNodeIndex) ||
      input.expectedNodeIndex < 0 ||
      !input.expectedApprovalInstanceId?.trim()
    ) {
      throw new BadRequestException(
        "项目支出撤回坐标格式不正确"
      );
    }
    const expectedApprovalInstanceId =
      input.expectedApprovalInstanceId.trim();
    return this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequestById(
        tx,
        projectId,
        expenseRequestId
      );
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      if (request.applicantUserId !== actorUserId) {
        throw new BadRequestException(
          "只有项目支出申请人可以撤回"
        );
      }
      if (request.status !== "approval_pending") {
        throw new BadRequestException("当前项目支出状态不可撤回");
      }
      if (request.paidAmountCents > 0n) {
        throw new BadRequestException(
          "已有实付的项目支出不能撤回"
        );
      }
      const instances = await this.lockApprovalInstances(
        tx,
        request.id
      );
      if (instances.length !== 1) {
        throw new ConflictException(
          "项目支出审批实例已变化，请刷新后重试"
        );
      }
      const instance = instances[0]!;
      if (instance.applicantUserId !== actorUserId) {
        throw new ConflictException(
          "项目支出申请人与审批实例不一致，请刷新后重试"
        );
      }
      assertProjectEmployeeLoanWritable(request);
      if (
        request.updatedAt.getTime() !==
          expectedExpenseUpdatedAt.getTime() ||
        instance.id !== expectedApprovalInstanceId ||
        instance.currentNodeIndex !== input.expectedNodeIndex ||
        instance.updatedAt.getTime() !==
          expectedApprovalUpdatedAt.getTime()
      ) {
        throw new ConflictException(
          "项目支出或审批坐标已变化，请刷新后重试"
        );
      }
      await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, instance);
      const financingUsage = await this.financingUsageTotals(
        tx,
        request.id
      );
      if (financingUsage.used > 0n) {
        throw new BadRequestException(
          "已有实付资金占用的项目支出不能撤回"
        );
      }
      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: { status: "draft", approvedAmountCents: null }
      });
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { status: "withdrawn" }
      });
      const trimmedReason = input.reason?.trim() || undefined;
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: instance.id,
          action: "withdraw",
          actorUserId,
          ...(trimmedReason ? { comment: trimmedReason } : {})
        }
      });
      await this.releaseFinancingQuotaUsage(
        tx,
        request.id,
        actorUserId,
        "project_expense.cash_pool.release.withdraw"
      );
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.approval.withdraw",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: {
          projectId,
          expectedExpenseUpdatedAt:
            expectedExpenseUpdatedAt.toISOString(),
          expectedApprovalInstanceId,
          expectedNodeIndex: input.expectedNodeIndex,
          expectedApprovalUpdatedAt:
            expectedApprovalUpdatedAt.toISOString()
        }
      });
      return updated;
    });
  }

  async updateDraft(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: UpdateProjectExpenseDraftDto
  ) {
    const expectedExpenseUpdatedAt = input.expectedExpenseUpdatedAt
      ? new Date(input.expectedExpenseUpdatedAt)
      : null;
    if (expectedExpenseUpdatedAt && Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException("预期项目支出版本格式不正确");
    }
    const updateData: Prisma.ProjectExpenseRequestUncheckedUpdateInput = {};
    if (input.paymentSubject !== undefined) {
      updateData.paymentSubject = requiredTrimmed(input.paymentSubject, "付款主体必填");
    }
    if (input.reason !== undefined) {
      updateData.reason = requiredTrimmed(input.reason, "付款事由必填");
    }
    if (input.requestedAmountCents !== undefined) {
      updateData.requestedAmountCents = positiveMoneyCents(
        input.requestedAmountCents,
        "申请金额必须大于零"
      );
    }
    if (input.paymentMethod !== undefined) {
      updateData.paymentMethod = enumValue(
        input.paymentMethod,
        PAYMENT_METHODS,
        "项目支出付款方式无效"
      );
    }
    if (input.counterpartyName !== undefined) {
      updateData.counterpartyName = trimmedOrNull(input.counterpartyName ?? undefined);
    }
    if (input.counterpartyAccountName !== undefined) {
      updateData.counterpartyAccountName = trimmedOrNull(
        input.counterpartyAccountName ?? undefined
      );
    }
    if (input.counterpartyBankName !== undefined) {
      updateData.counterpartyBankName = trimmedOrNull(input.counterpartyBankName ?? undefined);
    }
    if (input.counterpartyBankAccount !== undefined) {
      updateData.counterpartyBankAccount = trimmedOrNull(
        input.counterpartyBankAccount ?? undefined
      );
    }
    const attachmentFileId =
      input.attachmentFileId === undefined
        ? undefined
        : input.attachmentFileId === null || !input.attachmentFileId.trim()
          ? null
          : input.attachmentFileId.trim();

    const updated = await this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequestById(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      assertProjectEmployeeLoanWritable(request);
      if (
        request.applicantUserId !== actorUserId &&
        request.handlerUserId !== actorUserId
      ) {
        throw new ForbiddenException("只有原申请人或经办人可以编辑草稿");
      }
      if (request.status !== "draft") {
        throw new ConflictException("当前项目支出不在草稿状态，不能编辑");
      }
      if (
        expectedExpenseUpdatedAt &&
        request.updatedAt.getTime() !== expectedExpenseUpdatedAt.getTime()
      ) {
        throw new ConflictException("项目支出草稿已变化，请刷新后重试");
      }
      if (attachmentFileId !== undefined) {
        if (attachmentFileId !== null) {
          const file = await tx.fileObject.findUnique({
            where: { id: attachmentFileId },
            select: { id: true, uploadedByUserId: true }
          });
          if (!file) {
            throw new NotFoundException("项目支出附件不存在");
          }
          if (file.uploadedByUserId !== actorUserId) {
            throw new BadRequestException("项目支出附件必须由操作人本人上传");
          }
        }
        updateData.attachmentFileId = attachmentFileId;
      }
      const saved = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: updateData
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.draft.update",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: {
          projectId,
          updatedFields: Object.keys(updateData)
        }
      });
      return saved;
    });

    return projectExpensePostResponseToApi(updated);
  }

  async resubmitDraft(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input?: ResubmitProjectExpenseDraftDto
  ) {
    const expectedExpenseUpdatedAt = input?.expectedExpenseUpdatedAt
      ? new Date(input.expectedExpenseUpdatedAt)
      : null;
    if (expectedExpenseUpdatedAt && Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException("预期项目支出版本格式不正确");
    }

    let noticeQueued = false;
    const resubmitted = await this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequestById(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      assertProjectEmployeeLoanWritable(request);
      if (
        request.applicantUserId !== actorUserId &&
        request.handlerUserId !== actorUserId
      ) {
        throw new ForbiddenException("只有原申请人或经办人可以重新提交审批");
      }
      if (request.status !== "draft") {
        throw new ConflictException("当前项目支出不在草稿状态，不能重新提交");
      }
      if (
        expectedExpenseUpdatedAt &&
        request.updatedAt.getTime() !== expectedExpenseUpdatedAt.getTime()
      ) {
        throw new ConflictException("项目支出草稿已变化，请刷新后重试");
      }
      const project = await tx.project.findFirst({
        where: { id: projectId, isActive: true },
        select: { id: true }
      });
      if (!project) {
        throw new NotFoundException("项目不存在或已停用");
      }
      const frozenNodes = await this.freezeApprovalNodes(
        tx,
        project.id,
        request.expenseType as (typeof EXPENSE_TYPES)[number],
        request.applicantUserId
      );
      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: { status: "approval_pending", approvedAmountCents: null }
      });
      const round = await tx.approvalInstance.create({
        data: {
          flowType: "project_expense.approve",
          businessType: "project_expense_request",
          businessId: request.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: frozenNodes as unknown as Prisma.InputJsonValue,
          applicantUserId: request.applicantUserId
        }
      });
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: round.id,
          action: "resubmit",
          actorUserId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.resubmit",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: {
          projectId: project.id,
          approvalInstanceId: round.id,
          requestedAmountCents: moneyCentsToApi(request.requestedAmountCents)
        }
      });
      if (round?.id) {
        noticeQueued =
          (await this.approvalNotifications?.queue(tx, round.id, actorUserId)) ?? false;
      }
      return updated;
    });
    if (noticeQueued) void this.approvalNotifications?.afterCommit();

    return projectExpensePostResponseToApi(resubmitted);
  }

  async abandonDraft(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input?: AbandonProjectExpenseDraftDto
  ) {
    const expectedExpenseUpdatedAt = input?.expectedExpenseUpdatedAt
      ? new Date(input.expectedExpenseUpdatedAt)
      : null;
    if (expectedExpenseUpdatedAt && Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException("预期项目支出版本格式不正确");
    }
    const abandonReason = input?.reason?.trim() || "申请人放弃草稿";
    const abandoned = await this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequestById(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      assertProjectEmployeeLoanWritable(request);
      if (
        request.applicantUserId !== actorUserId &&
        request.handlerUserId !== actorUserId
      ) {
        throw new ForbiddenException("只有原申请人或经办人可以放弃草稿");
      }
      if (request.status !== "draft") {
        throw new ConflictException("只有草稿状态的项目支出可以放弃");
      }
      if (request.paidAmountCents > 0n) {
        throw new BadRequestException("已有实付的项目支出不能放弃");
      }
      if (
        expectedExpenseUpdatedAt &&
        request.updatedAt.getTime() !== expectedExpenseUpdatedAt.getTime()
      ) {
        throw new ConflictException("项目支出草稿已变化，请刷新后重试");
      }
      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: {
          status: "voided",
          voidedAt: new Date(),
          voidedByUserId: actorUserId,
          voidReason: abandonReason
        }
      });
      await this.releaseFinancingQuotaUsage(
        tx,
        request.id,
        actorUserId,
        "project_expense.cash_pool.release.abandon"
      );
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.draft.abandon",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: { projectId, reason: abandonReason }
      });
      return updated;
    });

    return projectExpensePostResponseToApi(abandoned);
  }

  private async findWithdrawableExpenseRequestIds(
    rows: ReadonlyArray<{ id: string; status: string; applicantUserId: string; category?: string | null; itemDescription?: string | null; expenseKind?: string | null; subjectKind?: string | null }>,
    actorUserId: string
  ): Promise<Set<string>> {
    const candidateIds = rows
      .filter((row) => row.status === "approval_pending" && row.applicantUserId === actorUserId)
      .map((row) => row.id);
    if (candidateIds.length === 0) return new Set();
    if (typeof this.prisma.approvalInstance?.findMany !== "function") {
      return new Set(candidateIds);
    }
    const instances = await this.prisma.approvalInstance.findMany({
      where: {
        businessType: "project_expense_request",
        businessId: { in: candidateIds },
        status: "in_progress"
      },
      select: {
        id: true,
        businessId: true,
        applicantUserId: true,
        currentNodeIndex: true,
        frozenNodes: true
      }
    });
    const instancesByBusinessId = new Map<string, typeof instances>();
    for (const instance of instances) {
      const list = instancesByBusinessId.get(instance.businessId) ?? [];
      list.push(instance);
      instancesByBusinessId.set(instance.businessId, list);
    }
    const uniqueEligibleInstances = [...instancesByBusinessId.values()]
      .filter((list) => list.length === 1 && list[0]!.applicantUserId === actorUserId)
      .map((list) => list[0]!);
    const approvedIds = await findApprovalInstanceIdsWithApprovals(
      this.prisma,
      uniqueEligibleInstances
    );
    return new Set(
      uniqueEligibleInstances
        .filter((instance) => !approvedIds.has(instance.id))
        .map((instance) => instance.businessId)
    );
  }

  async voidRequest(projectId: string, expenseRequestId: string, actorUserId: string, reason: string) {
    const voidReason = requiredTrimmed(reason, "作废原因必填");
    return this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequest(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      assertProjectEmployeeLoanWritable(request);
      if (request.receiptConfirmedAt) {
        throw new BadRequestException("已确认收货的项目支出不能普通作废");
      }
      if (request.paidAmountCents > 0) {
        throw new BadRequestException("已有实付的项目支出不能作废");
      }
      if (!["approval_pending", "approved_pending_payment"].includes(request.status)) {
        throw new BadRequestException("当前项目支出状态不可作废");
      }
      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: { status: "voided", voidedAt: new Date(), voidedByUserId: actorUserId, voidReason }
      });
      const instance = await this.lockApprovalInstance(tx, request.id);
      if (instance) {
        await tx.approvalInstance.update({
          where: { id: instance.id },
          data: { status: "voided" }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: "void",
            actorUserId,
            comment: voidReason
          }
        });
      }
      await this.releaseFinancingQuotaUsage(
        tx,
        request.id,
        actorUserId,
        "project_expense.cash_pool.release.void"
      );
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.void",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: { projectId, voidReason }
      });
      return updated;
    });
  }

  async recordExecution(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: RecordProjectExpenseExecutionDto
  ) {
    if (!this.files || !this.projectFunding) {
      throw new Error(
        "项目支出实付登记依赖服务暂不可用，请稍后重试或联系管理员"
      );
    }
    const amountCents = positiveMoneyCents(input.amountCents, "实付金额必须大于零");
    const idempotencyKey = input.idempotencyKey?.trim().toLowerCase();
    if (
      !idempotencyKey ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        idempotencyKey
      )
    ) {
      throw new BadRequestException("项目支出实付幂等键必须是 UUID");
    }
    const expectedExpenseUpdatedAt = new Date(input.expectedExpenseUpdatedAt);
    if (Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException("预期项目支出版本格式不正确");
    }
    const voucherFileId = requiredTrimmed(input.voucherFileId, "实付凭证必填");
    let paidAt: Date;
    try { paidAt = requiredPastChinaDate(input.paidAt, "项目支出实付日期"); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "项目支出实付日期格式不正确，请核对实际日期"); }
    const confirmationPassword = requiredTrimmed(input.confirmationPassword, "实付登记需要当前登录密码确认");
    if (!this.auth) {
      throw new Error("Auth service is required to confirm project expense execution");
    }
    const fundingScope = typeof (this.prisma as unknown as { projectExpenseRequest?: { findFirst?: unknown } })?.projectExpenseRequest?.findFirst === "function"
      ? await this.prisma.projectExpenseRequest.findFirst({
          where: { id: expenseRequestId, projectId },
          select: { id: true, projectId: true }
        })
      : undefined;
    if (fundingScope === null) {
      throw new NotFoundException("项目支出申请不存在");
    }
    let skipPasswordForReplay = false;
    if (fundingScope) {
      if (
        typeof (this.prisma as unknown as { user?: { findUnique?: unknown } })?.user?.findUnique === "function" &&
        typeof (this.prisma as unknown as { projectMember?: { findMany?: unknown } })?.projectMember?.findMany === "function" &&
        typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
      ) {
        await this.assertCurrentProjectExpenseFinanceStaff(
          this.prisma as unknown as Prisma.TransactionClient,
          actorUserId,
          fundingScope.projectId
        );
      }
      if (typeof (fundingScope as { expenseType?: unknown }).expenseType === "string") {
        assertProjectEmployeeLoanWritable(fundingScope as unknown as Parameters<typeof assertProjectEmployeeLoanWritable>[0]);
      }
      if (typeof (this.prisma as unknown as { projectExpenseExecution?: { findUnique?: unknown } })?.projectExpenseExecution?.findUnique === "function") {
        const existingExecution = await this.prisma.projectExpenseExecution.findUnique({
          where: { idempotencyKey },
          select: { id: true }
        });
        if (existingExecution) {
          skipPasswordForReplay = true;
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);
    if (!fundingScope) {
      throw new NotFoundException("项目支出申请不存在");
    }
    const files = this.files;
    const projectFunding = this.projectFunding;

    try {
      const execution = await this.prisma.$transaction(
        async (tx) => {
          await projectFunding.lockFundingContext(tx, fundingScope.projectId);
          const request = await this.lockExpenseRequestById(
            tx,
            projectId,
            expenseRequestId
          );
          if (!request) {
            throw new NotFoundException("项目支出申请不存在");
          }
          if (
            fundingScope.id !== request.id ||
            fundingScope.projectId !== request.projectId
          ) {
            throw new ConflictException(
              "项目支出的项目资金范围已变化，请刷新后重试"
            );
          }
          await this.assertCurrentProjectExpenseFinanceStaff(
            tx,
            actorUserId,
            request.projectId
          );

          assertProjectEmployeeLoanWritable(request);

          const executionClient = tx.projectExpenseExecution as unknown as {
            findUnique(input: {
              where: { idempotencyKey: string };
            }): Promise<ProjectExpenseExecutionFactRow | null>;
            create(input: {
              data: Record<string, unknown>;
            }): Promise<ProjectExpenseExecutionFactRow>;
          };
          const existingExecution = await executionClient.findUnique({
            where: { idempotencyKey }
          });
          if (existingExecution) {
            this.assertSameProjectExpenseExecutionFacts(existingExecution, {
              idempotencyKey,
              projectExpenseRequestId: request.id,
              projectId: request.projectId,
              amountCents,
              paidAt,
              actorUserId,
              voucherFileId
            });
            await projectFunding.allocateExecution(tx, {
              projectId: request.projectId,
              executionType: "project_expense_execution",
              executionId: existingExecution.id,
              businessType: "project_expense_request",
              businessId: request.id,
              amountCents,
              occurredAt: paidAt,
              actorUserId
            });
            return existingExecution;
          }
          if (assertPasswordInTx) {
            await assertPasswordInTx(tx);
          } else {
            await this.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
          }

          if (
            request.updatedAt.getTime() !==
            expectedExpenseUpdatedAt.getTime()
          ) {
            throw new ConflictException(
              "项目支出申请已变化，请刷新后重试"
            );
          }
          if (
            !["approved_pending_payment", "partially_paid"].includes(
              request.status
            )
          ) {
            throw new BadRequestException("当前项目支出状态不可实付");
          }
          if (
            request.expenseType === "spot_purchase" &&
            !request.purchaseExecutedAt
          ) {
            throw new BadRequestException("零星采购执行后才能登记实付");
          }
          const approvedAmountCents = request.approvedAmountCents;
          if (approvedAmountCents === null) {
            throw new ConflictException(
              "项目支出缺少批准金额，不能登记实付"
            );
          }
          const remaining = approvedAmountCents - request.paidAmountCents;
          if (remaining <= 0n || amountCents > remaining) {
            throw new BadRequestException(
              `实付金额超过剩余批准金额: ${remaining > 0n ? remaining : 0n}`
            );
          }

          // FileObject 的共享 advisory/row lock 固定放在业务和资金锁之后，
          // 与其他付款写路径保持同一顺序，避免交叉死锁。
          const lockedVoucher = await files.assertFileHasNoBusinessBinding(
            tx,
            voucherFileId
          );
          if (lockedVoucher.uploadedByUserId !== actorUserId) {
            throw new ForbiddenException(
              "项目支出实付凭证必须由当前登记人上传"
            );
          }

          const newPaidAmountCents = request.paidAmountCents + amountCents;
          const status =
            newPaidAmountCents >= approvedAmountCents
              ? "paid"
              : "partially_paid";
          const created = await executionClient.create({
            data: {
              idempotencyKey,
              projectExpenseRequestId: request.id,
              projectId: request.projectId,
              amountCents,
              paidAt,
              executedByUserId: actorUserId,
              voucherFileId
            }
          });
          const fundingAllocation = await projectFunding.allocateExecution(tx, {
            projectId: request.projectId,
            executionType: "project_expense_execution",
            executionId: created.id,
            businessType: "project_expense_request",
            businessId: request.id,
            amountCents,
            occurredAt: paidAt,
            actorUserId
          });
          await tx.projectExpenseRequest.update({
            where: { id: request.id },
            data: { paidAmountCents: newPaidAmountCents, status }
          });
          await this.audit.record(tx, {
            actorUserId,
            action: "project_expense.execution.record",
            businessType: "project_expense_request",
            businessId: request.id,
            metadata: {
              code: request.code,
              projectId: request.projectId,
              executionId: created.id,
              amountCents: moneyCentsToApi(amountCents),
              paidAt: paidAt.toISOString(),
              voucherFileId,
              idempotencyKey,
              funding: {
                kind: fundingAllocation.kind,
                projectCashAmountCents: moneyCentsToApi(
                  fundingAllocation.projectCashAmountCents
                ),
                financingQuotaAmountCents: moneyCentsToApi(
                  fundingAllocation.financingQuotaAmountCents
                ),
                allocations: fundingAllocation.allocations.map(
                  (allocation) => ({
                    sourceType: allocation.sourceType,
                    sourceId: allocation.sourceId,
                    amountCents: moneyCentsToApi(allocation.amountCents)
                  })
                )
              },
              fromStatus: request.status,
              toStatus: status
            }
          });
          return created;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );

      return projectExpensePostResponseToApi(execution);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = projectExpensePrismaErrorCode(error);
      const serializationConflict =
        code === "P2034" || projectExpenseRawSerializationConflict(error);
      if (code === "P2002" || serializationConflict) {
        const concurrentExecution =
          await this.resolveConcurrentProjectExpenseExecution({
            idempotencyKey,
            projectExpenseRequestId: fundingScope.id,
            projectId: fundingScope.projectId,
            amountCents,
            paidAt,
            actorUserId,
            voucherFileId
          });
        if (concurrentExecution) {
          return projectExpensePostResponseToApi(concurrentExecution);
        }
        throw new ConflictException(
          serializationConflict
            ? "项目支出实付并发冲突，请刷新后重试"
            : "项目支出实付唯一事实已变化，请刷新后重试"
        );
      }
      throw error;
    }
  }

  private projectExpenseExecutionFactsMatch(
    existing: ProjectExpenseExecutionFactRow,
    expected: {
      idempotencyKey: string;
      projectExpenseRequestId: string;
      projectId: string;
      amountCents: bigint;
      paidAt: Date;
      actorUserId: string;
      voucherFileId: string;
    }
  ): boolean {
    return (
      existing.idempotencyKey === expected.idempotencyKey &&
      existing.projectExpenseRequestId ===
        expected.projectExpenseRequestId &&
      existing.projectId === expected.projectId &&
      existing.amountCents === expected.amountCents &&
      existing.paidAt.getTime() === expected.paidAt.getTime() &&
      existing.executedByUserId === expected.actorUserId &&
      existing.voucherFileId === expected.voucherFileId
    );
  }

  private assertSameProjectExpenseExecutionFacts(
    existing: ProjectExpenseExecutionFactRow,
    expected: Parameters<
      ProjectExpenseService["projectExpenseExecutionFactsMatch"]
    >[1]
  ): void {
    if (!this.projectExpenseExecutionFactsMatch(existing, expected)) {
      throw new ConflictException(
        "该项目支出实付幂等键已绑定不同的持久事实"
      );
    }
  }

  private async resolveConcurrentProjectExpenseExecution(input: {
    idempotencyKey: string;
    projectExpenseRequestId: string;
    projectId: string;
    amountCents: bigint;
    paidAt: Date;
    actorUserId: string;
    voucherFileId: string;
  }): Promise<ProjectExpenseExecutionFactRow | null> {
    const executionClient = this.prisma.projectExpenseExecution as unknown as {
      findUnique(args: {
        where: { idempotencyKey: string };
      }): Promise<ProjectExpenseExecutionFactRow | null>;
    };
    const existing = await executionClient.findUnique({
      where: { idempotencyKey: input.idempotencyKey }
    });
    if (!existing || !this.projectExpenseExecutionFactsMatch(existing, input)) {
      return null;
    }
    return existing;
  }

  async recordPurchaseExecution(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: RecordProjectExpensePurchaseExecutionDto
  ) {
    const executedAt = parseDate(input.executedAt, "采购执行日期无效");
    if (executedAt.getTime() > Date.now()) {
      throw new BadRequestException("采购执行日期不能晚于当前时间");
    }
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "采购执行需要当前登录密码确认"
    );
    if (!this.auth) {
      throw new Error("Auth service is required to confirm project expense purchase execution");
    }
    if (typeof (this.prisma as unknown as { projectExpenseRequest?: { findFirst?: unknown } })?.projectExpenseRequest?.findFirst === "function") {
      const preRequest = await this.prisma.projectExpenseRequest.findFirst({
        where: { projectId, voidedAt: null, OR: [{ id: expenseRequestId }, { code: expenseRequestId }] }
      });
      if (preRequest === null) {
        throw new NotFoundException("项目支出申请不存在");
      }
      if (preRequest && typeof preRequest.expenseType === "string") {
        if (preRequest.expenseType !== "spot_purchase") {
          throw new BadRequestException("只有零星采购申请可以登记采购执行");
        }
        if (preRequest.status !== "approved_pending_payment") {
          throw new BadRequestException("零星采购审批通过后才能登记采购执行");
        }
        if (preRequest.purchaseExecutedAt) {
          throw new BadRequestException("零星采购已登记采购执行");
        }
      }
    }
    const assertPasswordInTx =
      typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
      typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);

    return this.prisma.$transaction(async (tx) => {
      const request = await this.lockExpenseRequest(tx, projectId, expenseRequestId);
      if (!request) {
        throw new NotFoundException("项目支出申请不存在");
      }
      if (request.expenseType !== "spot_purchase") {
        throw new BadRequestException("只有零星采购申请可以登记采购执行");
      }
      if (request.status !== "approved_pending_payment") {
        throw new BadRequestException("零星采购审批通过后才能登记采购执行");
      }
      if (request.purchaseExecutedAt) {
        throw new BadRequestException("零星采购已登记采购执行");
      }
      await assertPasswordInTx(tx);
      const updated = await tx.projectExpenseRequest.update({
        where: { id: request.id },
        data: {
          purchaseExecutedByUserId: actorUserId,
          purchaseExecutedAt: executedAt,
          purchaseExecutionNote: trimmedOrNull(input.note)
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.purchase.execute",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: { projectId, executedAt: executedAt.toISOString() }
      });
      return updated;
    });
  }

  async recordFinance(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: RecordProjectExpenseFinanceRecordDto
  ) {
    const amountCents = positiveMoneyCents(
      input.amountCents,
      "财务记录金额必须大于零"
    );
    const idempotencyKey = input.idempotencyKey?.trim().toLowerCase();
    if (
      !idempotencyKey ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        idempotencyKey
      )
    ) {
      throw new BadRequestException(
        "项目支出财务入账幂等键必须是 UUID"
      );
    }
    const expectedExpenseUpdatedAt = new Date(
      input.expectedExpenseUpdatedAt
    );
    if (Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException(
        "预期项目支出版本格式不正确"
      );
    }
    const occurredAt = parseDate(input.occurredAt, "财务记录日期无效");
    if (occurredAt.getTime() > Date.now()) {
      throw new BadRequestException(
        "项目支出财务入账日期不能晚于当前时间"
      );
    }
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "财务入账需要当前登录密码确认"
    );
    if (!this.auth) {
      throw new Error(
        "项目支出财务入账确认服务暂不可用，请稍后重试或联系管理员"
      );
    }

    const scope = typeof (this.prisma as unknown as { projectExpenseRequest?: { findFirst?: unknown } })?.projectExpenseRequest?.findFirst === "function"
      ? await this.prisma.projectExpenseRequest.findFirst({
          where: { id: expenseRequestId, projectId },
          select: { id: true, projectId: true, expenseType: true }
        })
      : undefined;
    if (scope === null) {
      throw new NotFoundException("项目支出申请不存在");
    }
    let skipPasswordForReplay = false;
    if (scope) {
      if (
        typeof (this.prisma as unknown as { user?: { findUnique?: unknown } })?.user?.findUnique === "function" &&
        typeof (this.prisma as unknown as { projectMember?: { findMany?: unknown } })?.projectMember?.findMany === "function" &&
        typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
      ) {
        await this.assertCurrentProjectExpenseFinanceRecorder(
          this.prisma as unknown as Prisma.TransactionClient,
          actorUserId,
          scope.projectId
        );
      }
      if (typeof (scope as { expenseType?: unknown }).expenseType === "string") {
        assertProjectEmployeeLoanWritable(scope as unknown as Parameters<typeof assertProjectEmployeeLoanWritable>[0]);
      }
      if (typeof (this.prisma as unknown as { financeRecord?: { findUnique?: unknown } })?.financeRecord?.findUnique === "function") {
        const existing = await this.prisma.financeRecord.findUnique({
          where: { idempotencyKey },
          select: { id: true }
        });
        if (existing) {
          skipPasswordForReplay = true;
        }
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);
    if (!scope) {
      throw new NotFoundException("项目支出申请不存在");
    }

    let result: {
      record: ProjectExpenseFinanceFactRow;
      expenseRequestId: string;
      financeRecordedAmountCents: bigint;
      paidAmountCents: bigint;
      requestStatus: string;
    };
    try {
      result = await this.prisma.$transaction(
        async (tx) => {
          const request = await this.lockExpenseRequestById(
            tx,
            projectId,
            expenseRequestId
          );
          if (!request) {
            throw new NotFoundException("项目支出申请不存在");
          }
          if (
            request.id !== scope.id ||
            request.projectId !== scope.projectId
          ) {
            throw new ConflictException(
              "项目支出财务入账范围已变化，请刷新后重试"
            );
          }
          await this.assertCurrentProjectExpenseFinanceRecorder(
            tx,
            actorUserId,
            request.projectId
          );

          assertProjectEmployeeLoanWritable(request);

          const financeClient = tx.financeRecord as unknown as {
            findUnique(input: {
              where: { idempotencyKey: string };
            }): Promise<ProjectExpenseFinanceFactRow | null>;
            findMany(input: {
              where: {
                projectExpenseRequestId: string;
                direction: string;
              };
              select: { amountCents: true };
            }): Promise<Array<{ amountCents: bigint }>>;
            create(input: {
              data: Record<string, unknown>;
            }): Promise<ProjectExpenseFinanceFactRow>;
          };
          const existing = await financeClient.findUnique({
            where: { idempotencyKey }
          });
          if (existing) {
            this.assertSameProjectExpenseFinanceFacts(existing, {
              idempotencyKey,
              projectExpenseRequestId: request.id,
              projectId: request.projectId,
              amountCents,
              occurredAt,
              actorUserId
            });
            const existingRecords = await financeClient.findMany({
              where: {
                projectExpenseRequestId: request.id,
                direction: "outflow"
              },
              select: { amountCents: true }
            });
            return {
              record: existing,
              expenseRequestId: request.id,
              financeRecordedAmountCents: sumDbMoneyToBigInt(
                existingRecords.map((record) => record.amountCents),
                "财务入账金额"
              ),
              paidAmountCents: request.paidAmountCents,
              requestStatus: request.status
            };
          }
          if (assertPasswordInTx) {
            await assertPasswordInTx(tx);
          } else {
            await this.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
          }

          if (
            request.updatedAt.getTime() !==
            expectedExpenseUpdatedAt.getTime()
          ) {
            throw new ConflictException(
              "项目支出申请已变化，请刷新后重试"
            );
          }
          if (
            !["partially_paid", "paid"].includes(
              request.status
            ) ||
            request.paidAmountCents <= 0n
          ) {
            throw new BadRequestException(
              "项目支出实付后才能登记财务记录"
            );
          }
          const existingRecords = await financeClient.findMany({
            where: {
              projectExpenseRequestId: request.id,
              direction: "outflow"
            },
            select: { amountCents: true }
          });
          const recordedCents = sumDbMoneyToBigInt(
            existingRecords.map((record) => record.amountCents),
            "财务入账金额"
          );
          const remaining = request.paidAmountCents - recordedCents;
          if (amountCents > remaining || remaining <= 0n) {
            throw new BadRequestException(
              `财务记录金额超过未入账实付金额: ${
                remaining > 0n ? remaining : 0n
              }`
            );
          }
          const record = await financeClient.create({
            data: {
              idempotencyKey,
              projectId: request.projectId,
              projectExpenseRequestId: request.id,
              direction: "outflow",
              amountCents,
              occurredAt,
              createdByUserId: actorUserId
            }
          });
          await tx.projectExpenseRequest.update({
            where: { id: request.id },
            data: { updatedAt: new Date() }
          });
          const financeRecordedAmountCents =
            recordedCents + amountCents;
          await this.audit.record(tx, {
            actorUserId,
            action: "project_expense.finance.record",
            businessType: "project_expense_request",
            businessId: request.id,
            metadata: {
              code: request.code,
              projectId: request.projectId,
              financeRecordId: record.id,
              idempotencyKey,
              amountCents: moneyCentsToApi(amountCents),
              occurredAt: occurredAt.toISOString(),
              financeRecordedAmountCentsBefore:
                moneyCentsToApi(recordedCents),
              financeRecordedAmountCentsAfter:
                moneyCentsToApi(financeRecordedAmountCents),
              paidAmountCents: moneyCentsToApi(
                request.paidAmountCents
              )
            }
          });
          return {
            record,
            expenseRequestId: request.id,
            financeRecordedAmountCents,
            paidAmountCents: request.paidAmountCents,
            requestStatus: request.status
          };
        },
        {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable
        }
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = projectExpensePrismaErrorCode(error);
      const serializationConflict =
        code === "P2034" ||
        projectExpenseRawSerializationConflict(error);
      if (code === "P2002" || serializationConflict) {
        const concurrentRecord =
          await this.resolveConcurrentProjectExpenseFinanceRecord({
            idempotencyKey,
            projectExpenseRequestId: scope.id,
            projectId: scope.projectId,
            amountCents,
            occurredAt,
            actorUserId
          });
        if (concurrentRecord) {
          const coverage =
            await this.projectExpenseFinanceCoverage(scope.id);
          result = {
            record: concurrentRecord,
            expenseRequestId: scope.id,
            ...coverage
          };
        } else {
          throw new ConflictException(
            serializationConflict
              ? "项目支出财务入账并发冲突，请刷新后重试"
              : "项目支出财务入账唯一事实已变化，请刷新后重试"
          );
        }
      } else {
        throw error;
      }
    }

    if (
      result.requestStatus === "paid" &&
      result.financeRecordedAmountCents >=
      result.paidAmountCents
    ) {
      try {
        await this.ensureFinancePdfArchive(
          result.expenseRequestId,
          actorUserId
        );
      } catch {
        throw new ServiceUnavailableException(
          "财务入账已保存，但财务入账凭证生成未完成；请使用同一操作直接重试"
        );
      }
    }
    return projectExpensePostResponseToApi(result.record);
  }

  private projectExpenseFinanceFactsMatch(
    existing: ProjectExpenseFinanceFactRow,
    expected: {
      idempotencyKey: string;
      projectExpenseRequestId: string;
      projectId: string;
      amountCents: bigint;
      occurredAt: Date;
      actorUserId: string;
    }
  ): boolean {
    return (
      existing.idempotencyKey === expected.idempotencyKey &&
      existing.projectExpenseRequestId ===
        expected.projectExpenseRequestId &&
      existing.projectId === expected.projectId &&
      existing.paymentRequestId === null &&
      existing.settlementId === null &&
      existing.direction === "outflow" &&
      existing.amountCents === expected.amountCents &&
      existing.occurredAt.getTime() ===
        expected.occurredAt.getTime() &&
      existing.createdByUserId === expected.actorUserId
    );
  }

  private assertSameProjectExpenseFinanceFacts(
    existing: ProjectExpenseFinanceFactRow,
    expected: Parameters<
      ProjectExpenseService["projectExpenseFinanceFactsMatch"]
    >[1]
  ): void {
    if (!this.projectExpenseFinanceFactsMatch(existing, expected)) {
      throw new ConflictException(
        "该项目支出财务入账幂等键已绑定不同的持久事实"
      );
    }
  }

  private async resolveConcurrentProjectExpenseFinanceRecord(
    input: Parameters<
      ProjectExpenseService["projectExpenseFinanceFactsMatch"]
    >[1]
  ): Promise<ProjectExpenseFinanceFactRow | null> {
    const financeClient = this.prisma.financeRecord as unknown as {
      findUnique(args: {
        where: { idempotencyKey: string };
      }): Promise<ProjectExpenseFinanceFactRow | null>;
    };
    const existing = await financeClient.findUnique({
      where: { idempotencyKey: input.idempotencyKey }
    });
    if (
      !existing ||
      !this.projectExpenseFinanceFactsMatch(existing, input)
    ) {
      return null;
    }
    return existing;
  }

  private async projectExpenseFinanceCoverage(
    expenseRequestId: string
  ): Promise<{
    financeRecordedAmountCents: bigint;
    paidAmountCents: bigint;
    requestStatus: string;
  }> {
    const request = await this.prisma.projectExpenseRequest.findFirst({
      where: { id: expenseRequestId },
      select: { paidAmountCents: true, status: true }
    });
    if (!request) {
      throw new NotFoundException("项目支出申请不存在");
    }
    const records = await this.prisma.financeRecord.findMany({
      where: {
        projectExpenseRequestId: expenseRequestId,
        direction: "outflow"
      },
      select: { amountCents: true }
    });
    return {
      financeRecordedAmountCents: sumDbMoneyToBigInt(
        records.map((record) => record.amountCents),
        "财务入账金额"
      ),
      paidAmountCents: request.paidAmountCents,
      requestStatus: request.status
    };
  }

  async confirmPurchaseReceipt(
    projectId: string,
    expenseRequestId: string,
    actorUserId: string,
    input: ConfirmProjectExpenseReceiptDto
  ) {
    const idempotencyKey = input.idempotencyKey?.trim().toLowerCase();
    if (
      !idempotencyKey ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        idempotencyKey
      )
    ) {
      throw new BadRequestException(
        "到货验收请求标识必须是 UUID"
      );
    }
    const expectedExpenseUpdatedAt = new Date(
      input.expectedExpenseUpdatedAt
    );
    if (Number.isNaN(expectedExpenseUpdatedAt.getTime())) {
      throw new BadRequestException(
        "预期项目支出版本格式不正确"
      );
    }
    const note = trimmedOrNull(input.note);
    const confirmationPassword = requiredTrimmed(
      input.confirmationPassword,
      "到货验收需要输入当前登录密码确认"
    );
    if (!this.auth) {
      throw new Error("Auth service is required to confirm project expense purchase receipt");
    }

    const scope = typeof (this.prisma as unknown as { projectExpenseRequest?: { findFirst?: unknown } })?.projectExpenseRequest?.findFirst === "function"
      ? await this.prisma.projectExpenseRequest.findFirst({
          where: { id: expenseRequestId, projectId },
          select: {
            id: true,
            projectId: true,
            applicantUserId: true,
            receiptConfirmationIdempotencyKey: true,
            receiptConfirmedAt: true
          }
        })
      : undefined;
    if (scope === null) {
      throw new NotFoundException("项目支出申请不存在");
    }
    let skipPasswordForReplay = false;
    if (scope) {
      if (
        typeof (this.prisma as unknown as { user?: { findUnique?: unknown } })?.user?.findUnique === "function" &&
        typeof (this.prisma as unknown as { projectMember?: { findMany?: unknown } })?.projectMember?.findMany === "function" &&
        typeof (this.prisma as unknown as { userPosition?: { findMany?: unknown } })?.userPosition?.findMany === "function"
      ) {
        await this.assertCurrentProjectExpenseReceiptConfirmer(
          this.prisma as unknown as Prisma.TransactionClient,
          actorUserId,
          scope.projectId
        );
      }
      if (typeof scope.applicantUserId === "string" && scope.applicantUserId !== actorUserId) {
        throw new ForbiddenException("只有零星采购发起人可以确认收货");
      }
      if (scope.receiptConfirmationIdempotencyKey === idempotencyKey) {
        skipPasswordForReplay = true;
      } else if (scope.receiptConfirmedAt) {
        throw new ConflictException("零星采购已由另一收货事实确认");
      }
    }
    const assertPasswordInTx = skipPasswordForReplay
      ? null
      : typeof (this.auth as unknown as { preparePasswordConfirmation?: unknown }).preparePasswordConfirmation === "function" &&
          typeof (this.auth as unknown as { assertConfirmedPasswordInTransaction?: unknown }).assertConfirmedPasswordInTransaction === "function"
        ? await prepareDeferredOutOfTxPasswordCheck(this.auth, actorUserId, confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, confirmationPassword), async () => undefined);
    if (!scope) {
      throw new NotFoundException("项目支出申请不存在");
    }

    try {
      const receipt = await this.prisma.$transaction(
        async (tx) => {
          const request = await this.lockExpenseRequestById(
            tx,
            projectId,
            expenseRequestId
          );
          if (!request) {
            throw new NotFoundException("项目支出申请不存在");
          }
          if (
            request.id !== scope.id ||
            request.projectId !== scope.projectId
          ) {
            throw new ConflictException(
              "项目支出到货验收范围已变化，请刷新后重试"
            );
          }
          await this.assertCurrentProjectExpenseReceiptConfirmer(
            tx,
            actorUserId,
            request.projectId
          );
          if (request.applicantUserId !== actorUserId) {
            throw new ForbiddenException(
              "只有零星采购发起人可以确认收货"
            );
          }

          if (
            request.receiptConfirmationIdempotencyKey ===
            idempotencyKey
          ) {
            this.assertSameProjectExpenseReceiptFacts(request, {
              idempotencyKey,
              projectExpenseRequestId: request.id,
              projectId: request.projectId,
              actorUserId,
              note
            });
            return request;
          }
          if (request.receiptConfirmedAt) {
            throw new ConflictException(
              "零星采购已由另一收货事实确认"
            );
          }
          if (
            request.updatedAt.getTime() !==
            expectedExpenseUpdatedAt.getTime()
          ) {
            throw new ConflictException(
              "项目支出申请已变化，请刷新后重试"
            );
          }
          if (assertPasswordInTx) {
            await assertPasswordInTx(tx);
          } else {
            await this.auth!.confirmPassword(actorUserId, confirmationPassword, tx);
          }
          if (request.expenseType !== "spot_purchase") {
            throw new BadRequestException(
              "只有历史零星采购申请可以确认收货"
            );
          }
          if (!request.purchaseExecutedAt) {
            throw new BadRequestException(
              "零星采购执行后才能确认收货"
            );
          }
          if (
            !PROJECT_EXPENSE_RECEIPT_CONFIRMABLE_STATUSES.has(
              request.status
            )
          ) {
            throw new BadRequestException(
              "当前项目支出状态不可确认收货"
            );
          }

          const confirmedAt = new Date();
          const updated =
            await tx.projectExpenseRequest.update({
              where: { id: request.id },
              data: {
                receiptConfirmedByUserId: actorUserId,
                receiptConfirmedAt: confirmedAt,
                receiptConfirmationIdempotencyKey:
                  idempotencyKey,
                receiptConfirmationNote: note
              }
            });
          await this.audit.record(tx, {
            actorUserId,
            action: "project_expense.receipt.confirm",
            businessType: "project_expense_request",
            businessId: request.id,
            metadata: {
              code: request.code,
              projectId: request.projectId,
              idempotencyKey,
              confirmedByUserId: actorUserId,
              confirmedAt: confirmedAt.toISOString(),
              note,
              statusAtConfirmation: request.status,
              paymentCompleted: request.status === "paid",
              expectedExpenseUpdatedAt:
                expectedExpenseUpdatedAt.toISOString()
            }
          });
          return updated;
        },
        {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable
        }
      );
      return this.projectExpenseReceiptResponse(receipt);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = projectExpensePrismaErrorCode(error);
      const serializationConflict =
        code === "P2034" ||
        projectExpenseRawSerializationConflict(error);
      if (code === "P2002" || serializationConflict) {
        const concurrentReceipt =
          await this.resolveConcurrentProjectExpenseReceipt({
            idempotencyKey,
            projectExpenseRequestId: scope.id,
            projectId: scope.projectId,
            actorUserId,
            note
          });
        if (concurrentReceipt) {
          return this.projectExpenseReceiptResponse(
            concurrentReceipt
          );
        }
        throw new ConflictException(
          serializationConflict
            ? "项目支出到货验收并发冲突，请刷新后重试"
            : "该到货验收请求标识已绑定其他记录"
        );
      }
      throw error;
    }
  }

  private projectExpenseReceiptFactsMatch(
    existing: ProjectExpenseReceiptFactRow,
    expected: {
      idempotencyKey: string;
      projectExpenseRequestId: string;
      projectId: string;
      actorUserId: string;
      note: string | null;
    }
  ): boolean {
    return (
      existing.id === expected.projectExpenseRequestId &&
      existing.projectId === expected.projectId &&
      existing.receiptConfirmationIdempotencyKey ===
        expected.idempotencyKey &&
      existing.receiptConfirmedByUserId === expected.actorUserId &&
      existing.receiptConfirmationNote === expected.note &&
      existing.receiptConfirmedAt instanceof Date
    );
  }

  private assertSameProjectExpenseReceiptFacts(
    existing: ProjectExpenseReceiptFactRow,
    expected: Parameters<
      ProjectExpenseService["projectExpenseReceiptFactsMatch"]
    >[1]
  ): void {
    if (!this.projectExpenseReceiptFactsMatch(existing, expected)) {
      throw new ConflictException(
        "该到货验收请求标识已绑定不同记录"
      );
    }
  }

  private async resolveConcurrentProjectExpenseReceipt(
    input: Parameters<
      ProjectExpenseService["projectExpenseReceiptFactsMatch"]
    >[1]
  ): Promise<ProjectExpenseReceiptFactRow | null> {
    const receiptClient =
      this.prisma.projectExpenseRequest as unknown as {
        findFirst(args: {
          where: {
            receiptConfirmationIdempotencyKey: string;
          };
          select: Record<string, boolean>;
        }): Promise<ProjectExpenseReceiptFactRow | null>;
      };
    const existing = await receiptClient.findFirst({
      where: {
        receiptConfirmationIdempotencyKey: input.idempotencyKey
      },
      select: {
        id: true,
        projectId: true,
        receiptConfirmedByUserId: true,
        receiptConfirmedAt: true,
        receiptConfirmationIdempotencyKey: true,
        receiptConfirmationNote: true,
        updatedAt: true
      }
    });
    if (
      !existing ||
      !this.projectExpenseReceiptFactsMatch(existing, input)
    ) {
      return null;
    }
    return existing;
  }

  private projectExpenseReceiptResponse(
    receipt: ProjectExpenseReceiptFactRow
  ) {
    if (
      !receipt.receiptConfirmationIdempotencyKey ||
      !receipt.receiptConfirmedByUserId ||
      !(receipt.receiptConfirmedAt instanceof Date)
    ) {
      throw new ConflictException(
        "到货验收记录不完整，请联系管理员核对"
      );
    }
    return {
      projectId: receipt.projectId,
      expenseRequestId: receipt.id,
      idempotencyKey:
        receipt.receiptConfirmationIdempotencyKey,
      confirmedByUserId: receipt.receiptConfirmedByUserId,
      confirmedAt: receipt.receiptConfirmedAt.toISOString(),
      note: receipt.receiptConfirmationNote,
      updatedAt: receipt.updatedAt.toISOString()
    };
  }

  private async ensureApprovalPdfArchive(expenseRequestId: string, actorUserId: string) {
    if (!this.approvalForms) throw new BadRequestException("审批单生成服务暂不可用");
    const instance = await this.prisma.approvalInstance.findFirst({
      where: { businessType: "project_expense_request", businessId: expenseRequestId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!instance || instance.status !== "approved") throw new BadRequestException("项目支出最终审批通过后才能生成审批单");
    return this.approvalForms.generateForInstance(instance.id, actorUserId);
  }

  private async ensureFinancePdfArchive(expenseRequestId: string, actorUserId: string) {
    if (!this.files) {
      throw new Error("File service is required to generate project expense finance PDF");
    }

    const expense = await this.prisma.projectExpenseRequest.findFirst({
      where: { OR: [{ id: expenseRequestId }, { code: expenseRequestId }] }
    });
    if (!expense) {
      throw new NotFoundException("项目支出申请不存在");
    }
    const financeRecords = await this.prisma.financeRecord.findMany({
      where: { projectExpenseRequestId: expense.id, direction: "outflow" },
      select: { amountCents: true }
    });
    const financeRecordedAmountCents = sumDbMoneyToBigInt(
      financeRecords.map((record) => record.amountCents),
      "财务入账金额"
    );
    const paidAmountCents = dbMoneyToBigInt(expense.paidAmountCents, "项目支出实付金额");
    if (paidAmountCents <= 0n || financeRecordedAmountCents < paidAmountCents) {
      throw new BadRequestException("项目支出财务入账完成后才能生成财务入账凭证 PDF");
    }

    const existingPdf = await this.prisma.pdfDocument.findFirst({
      where: {
        businessType: "project_expense_request",
        businessId: expense.id,
        templateKey: FINANCE_PDF_TEMPLATE_KEY
      }
    });
    if (existingPdf) {
      return { pdfDocument: existingPdf, archiveRecord: null };
    }

    const buffer = renderSimplePdf([
      projectExpenseFinancePdfTitle(expense.expenseType),
      `单据编号：${expense.code}`,
      `支出类型：${projectExpenseTypeLabel(expense.expenseType)}`,
      `明细类型：${projectExpenseSubtypeLabel(expense.expenseSubtype)}`,
      `付款事由：${expense.paymentSubject}`,
      `申请金额：${formatCents(expense.requestedAmountCents)} 元`,
      `批准金额：${formatCents(expense.approvedAmountCents ?? expense.requestedAmountCents)} 元`,
      `已实付金额：${formatCents(expense.paidAmountCents)} 元`,
      `财务入账金额：${formatCents(financeRecordedAmountCents)} 元`,
      `生成时间：${approvalDateTime(new Date())}`
    ]);
    const file = await this.files.uploadPrivateFile({
      originalName: `${expense.code}-${FINANCE_PDF_TEMPLATE_KEY}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });

    return this.prisma.$transaction(async (tx) => {
      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "project_expense_request",
          businessId: expense.id,
          fileId: file.id,
          templateKey: FINANCE_PDF_TEMPLATE_KEY
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "project_expense_request",
          businessId: expense.id,
          fileId: file.id,
          departmentScope: "finance"
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.finance_pdf.archive",
        businessType: "project_expense_request",
        businessId: expense.id,
        metadata: {
          code: expense.code,
          fileId: file.id,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id,
          templateKey: FINANCE_PDF_TEMPLATE_KEY
        }
      });
      return { pdfDocument, archiveRecord };
    });
  }

  private async releaseFinancingQuotaUsage(
    tx: Prisma.TransactionClient,
    expenseRequestId: string,
    actorUserId: string,
    action: string
  ) {
    const releasedAmountCents = await this.moveFinancingQuotaUsage(
      tx,
      expenseRequestId,
      undefined,
      "released"
    );
    if (releasedAmountCents > 0n) {
      await this.audit.record(tx, {
        actorUserId,
        action,
        businessType: "project_expense_request",
        businessId: expenseRequestId,
        metadata: { releasedAmountCents: releasedAmountCents.toString() }
      });
    }
  }

  private async freezeApprovalNodes(
    tx: Prisma.TransactionClient,
    projectId: string,
    expenseType: (typeof EXPENSE_TYPES)[number],
    applicantUserId: string
  ): Promise<ProjectExpenseApprovalNode[]> {
    const definitions = getProjectExpenseApprovalNodes(expenseType);
    const requiredRoles: RoleKey[] = Array.from(
      new Set<RoleKey>(definitions.flatMap((node) => node.roleKeys))
    );
    const projectCandidates = await tx.$queryRaw<ProjectExpenseApprovalCandidateRow[]>(Prisma.sql`
      SELECT pm."userId", pm."positionKey" AS "roleKey"
      FROM "ProjectMember" pm
      INNER JOIN "User" u ON u."id" = pm."userId"
      WHERE pm."projectId" = ${projectId}
        AND pm."positionKey" IN (${Prisma.join(requiredRoles)})
        AND u."isActive" = TRUE
      FOR SHARE OF pm, u
    `);
    const positionedCandidates = await tx.$queryRaw<ProjectExpenseApprovalCandidateRow[]>(Prisma.sql`
      SELECT up."userId", p."key" AS "roleKey"
      FROM "UserPosition" up
      INNER JOIN "Position" p ON p."id" = up."positionId"
      INNER JOIN "User" u ON u."id" = up."userId"
      WHERE (up."projectId" = ${projectId} OR (up."projectId" IS NULL AND p."key" IN (${Prisma.join([...GLOBAL_BUSINESS_ROLE_KEYS])})))
        AND p."key" IN (${Prisma.join(requiredRoles)})
        AND u."isActive" = TRUE
      FOR SHARE OF up, p, u
    `);
    const candidatesByRole = new Map<RoleKey, Set<string>>();
    for (const candidate of [...projectCandidates, ...positionedCandidates]) {
      if (!requiredRoles.includes(candidate.roleKey)) continue;
      const candidates = candidatesByRole.get(candidate.roleKey) ?? new Set<string>();
      candidates.add(candidate.userId);
      candidatesByRole.set(candidate.roleKey, candidates);
    }

    return definitions.map((definition) => {
      const permitsApplicantSelfReview = definition.roleKeys.every(
        (role) => role === "chairman" || role === "general_manager"
      );
      const rawCandidatesByRole = Object.fromEntries(
        definition.roleKeys.map((role) => [
          role,
          Array.from(candidatesByRole.get(role) ?? [])
            .filter((userId) => permitsApplicantSelfReview || userId !== applicantUserId)
            .sort()
        ])
      ) as Partial<Record<RoleKey, string[]>>;
      const roleMatchCount = new Map<string, number>();
      for (const role of definition.roleKeys) {
        for (const userId of rawCandidatesByRole[role] ?? []) {
          roleMatchCount.set(userId, (roleMatchCount.get(userId) ?? 0) + 1);
        }
      }
      const candidateUserIdsByRole = Object.fromEntries(
        definition.roleKeys.map((role) => [
          role,
          (rawCandidatesByRole[role] ?? []).filter(
            (userId) => roleMatchCount.get(userId) === 1
          )
        ])
      ) as Partial<Record<RoleKey, string[]>>;
      const candidateUserIds = Array.from(
        new Set(definition.roleKeys.flatMap((role) => candidateUserIdsByRole[role] ?? []))
      ).sort();
      if (!candidateUserIds.length) {
        throw new BadRequestException(
          `${definition.name}缺少当前有效且可审批的人员，请先完成组织配置`
        );
      }
      return {
        name: definition.name,
        mode: "any",
        roleKeys: [...definition.roleKeys],
        candidateUserIds,
        candidateUserIdsByRole,
        protocolVersion: 1,
        executionMode: "serial",
        approvedRoleKeys: []
      };
    });
  }

  private resolveProjectExpenseReviewIdentity(
    node: ProjectExpenseApprovalNode,
    actorUserId: string,
    actorRoleKeys: RoleKey[]
  ) {
    return resolveApprovalReviewIdentity({
      node: { ...node, assignments: [] },
      actorUserId,
      actorRoleKeys
    });
  }

  private async shrinkFinancingQuotaUsageToApprovedAmount(
    tx: Prisma.TransactionClient,
    request: { id: string; requestedAmountCents: bigint; approvedAmountCents: bigint | null },
    approvedAmountCents: bigint,
    actorUserId: string
  ) {
    const usageTotals = await this.financingUsageTotals(tx, request.id);
    const cashAllocatedCents =
      dbMoneyToBigInt(request.requestedAmountCents, "项目支出申请金额") -
      usageTotals.occupied -
      usageTotals.used;
    const targetFinancingCents =
      dbMoneyToBigInt(approvedAmountCents, "项目支出批准金额") > cashAllocatedCents
        ? dbMoneyToBigInt(approvedAmountCents, "项目支出批准金额") - cashAllocatedCents
        : 0n;
    if (usageTotals.used > targetFinancingCents) {
      throw new BadRequestException("批准金额不能低于已使用融资额度与现金部分之和");
    }
    const targetOccupiedCents = targetFinancingCents - usageTotals.used;
    const amountToRelease =
      usageTotals.occupied > targetOccupiedCents
        ? usageTotals.occupied - targetOccupiedCents
        : 0n;
    if (amountToRelease === 0n) {
      return;
    }
    const releasedAmountCents = await this.moveFinancingQuotaUsage(
      tx,
      request.id,
      amountToRelease,
      "released"
    );
    if (releasedAmountCents !== amountToRelease) {
      throw new ConflictException("项目支出融资额度占用已变化，请刷新后重试");
    }
    if (releasedAmountCents > 0n) {
      await this.audit.record(tx, {
        actorUserId,
        action: "project_expense.cash_pool.release.approval_amount_reduced",
        businessType: "project_expense_request",
        businessId: request.id,
        metadata: { releasedAmountCents: releasedAmountCents.toString() }
      });
    }
  }

  private async financingUsageTotals(tx: Prisma.TransactionClient, expenseRequestId: string) {
    const usages = await tx.projectExpenseFinancingQuotaUsage.findMany({
      where: { projectExpenseRequestId: expenseRequestId, status: { in: ["occupied", "used"] } },
      select: { amountCents: true, status: true }
    });
    return usages.reduce(
      (totals, usage) => ({
        occupied:
          totals.occupied +
          (usage.status === "occupied"
            ? dbMoneyToBigInt(usage.amountCents, "项目支出垫资额度占用金额")
            : 0n),
        used:
          totals.used +
          (usage.status === "used"
            ? dbMoneyToBigInt(usage.amountCents, "项目支出垫资额度使用金额")
            : 0n)
      }),
      { occupied: 0n, used: 0n }
    );
  }

  private async moveFinancingQuotaUsage(
    tx: Prisma.TransactionClient,
    expenseRequestId: string,
    amountCents: bigint | undefined,
    status: "released" | "used"
  ) {
    let remaining = amountCents;
    let moved = 0n;
    const occupiedUsages = await tx.projectExpenseFinancingQuotaUsage.findMany({
      where: { projectExpenseRequestId: expenseRequestId, status: "occupied" },
      select: { id: true, quotaId: true, projectId: true, amountCents: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }]
    });
    for (const usage of occupiedUsages) {
      if (remaining !== undefined && remaining <= 0n) {
        break;
      }
      const available = dbMoneyToBigInt(usage.amountCents, "项目支出垫资额度占用金额");
      const amount = remaining === undefined || available <= remaining ? available : remaining;
      if (amount <= 0n) {
        continue;
      }
      if (amount === available) {
        await tx.projectExpenseFinancingQuotaUsage.update({
          where: { id: usage.id },
          data: { status }
        });
      } else {
        await tx.projectExpenseFinancingQuotaUsage.update({
          where: { id: usage.id },
          data: { amountCents: available - amount }
        });
        await tx.projectExpenseFinancingQuotaUsage.create({
          data: {
            quotaId: usage.quotaId,
            projectExpenseRequestId: expenseRequestId,
            projectId: usage.projectId,
            amountCents: amount,
            status
          }
        });
      }
      moved += amount;
      if (remaining !== undefined) {
        remaining -= amount;
      }
    }
    return moved;
  }

  private async assertCurrentProjectExpenseFinanceStaff(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<void> {
    const access = await this.currentProjectExpenseFinanceRoleAccess(
      tx,
      actorUserId,
      projectId
    );
    if (!access.actorActive) {
      throw new ForbiddenException(
        "当前项目支出付款登记账号不存在或已停用"
      );
    }
    if (!access.canRecordExecution) {
      throw new ForbiddenException(
        "只有当前项目财务人员可以登记项目支出实付"
      );
    }
  }

  private async assertCurrentProjectExpenseFinanceRecorder(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<void> {
    const access = await this.currentProjectExpenseFinanceRoleAccess(
      tx,
      actorUserId,
      projectId
    );
    if (!access.actorActive) {
      throw new ForbiddenException(
        "当前项目支出财务入账账号不存在或已停用"
      );
    }
    if (!access.canRecordFinance) {
      throw new ForbiddenException(
        "只有当前项目财务人员或财务主管可以登记项目支出财务入账"
      );
    }
  }

  private async assertCurrentProjectExpenseReceiptConfirmer(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<void> {
    const access = await this.currentProjectExpenseFinanceRoleAccess(
      tx,
      actorUserId,
      projectId
    );
    if (!access.actorActive) {
      throw new ForbiddenException(
        "当前操作账号不存在或已停用"
      );
    }
    if (!access.canConfirmReceipt) {
      throw new ForbiddenException(
        "当前账号在本项目无权确认收货"
      );
    }
  }

  private async currentProjectExpenseFinanceRoleAccess(
    tx: {
      user: {
        findUnique(input: unknown): Promise<{
          id: string;
          isActive: boolean;
        } | null>;
      };
      userPosition: {
        findMany(input: unknown): Promise<Array<{ positionId: string }>>;
      };
      projectMember: {
        findMany(input: unknown): Promise<Array<{ positionKey: string }>>;
      };
      position: {
        findMany(input: unknown): Promise<Array<{ key: string }>>;
      };
    },
    actorUserId: string,
    projectId: string
  ): Promise<{
    actorActive: boolean;
    canRecordExecution: boolean;
    canRecordFinance: boolean;
    canConfirmReceipt: boolean;
  }> {
    const actor = await tx.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, isActive: true }
    });
    if (!actor?.isActive) {
      return {
        actorActive: false,
        canRecordExecution: false,
        canRecordFinance: false,
        canConfirmReceipt: false
      };
    }

    const [projectPositions, projectMembers] = await Promise.all([
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionId: true }
      }),
      tx.projectMember.findMany({
        where: { userId: actorUserId, projectId },
        select: { positionKey: true }
      })
    ]);
    const positionIds = [
      ...new Set(projectPositions.map((row) => row.positionId))
    ];
    const positions = positionIds.length
      ? await tx.position.findMany({
          where: { id: { in: positionIds } },
          select: { key: true }
        })
      : [];
    const projectRoleKeys = new Set([
      ...projectMembers.map((row) => row.positionKey),
      ...positions.map((row) => row.key)
    ]);
    return {
      actorActive: true,
      canRecordExecution: projectRoleKeys.has("finance_staff"),
      canRecordFinance:
        projectRoleKeys.has("finance_accountant") ||
        projectRoleKeys.has("finance_director"),
      canConfirmReceipt:
        projectRoleKeys.has("employee") ||
        projectRoleKeys.has("material_staff") ||
        projectRoleKeys.has("project_manager")
    };
  }

  private async lockExpenseRequest(
    tx: Prisma.TransactionClient,
    projectId: string,
    expenseRequestId: string
  ): Promise<ExpenseLockRow | null> {
    const rows = await tx.$queryRaw<Array<ExpenseLockRow>>(Prisma.sql`
      SELECT
        "id",
        "projectId",
        "code",
        "expenseType",
        "expenseSubtype",
        "status",
        "requestedAmountCents",
        "approvedAmountCents",
        "paidAmountCents",
        "applicantUserId",
        "handlerUserId",
        "purchaseExecutedAt",
        "receiptConfirmedByUserId",
        "receiptConfirmedAt",
        "receiptConfirmationIdempotencyKey",
        "receiptConfirmationNote",
        "updatedAt"
      FROM "ProjectExpenseRequest"
      WHERE "projectId" = ${projectId} AND ("id" = ${expenseRequestId} OR "code" = ${expenseRequestId})
      LIMIT 1
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  private async lockExpenseRequestById(
    tx: Prisma.TransactionClient,
    projectId: string,
    expenseRequestId: string
  ): Promise<ExpenseLockRow | null> {
    const rows = await tx.$queryRaw<Array<ExpenseLockRow>>(Prisma.sql`
      SELECT
        "id",
        "projectId",
        "code",
        "expenseType",
        "expenseSubtype",
        "status",
        "requestedAmountCents",
        "approvedAmountCents",
        "paidAmountCents",
        "applicantUserId",
        "handlerUserId",
        "purchaseExecutedAt",
        "receiptConfirmedByUserId",
        "receiptConfirmedAt",
        "receiptConfirmationIdempotencyKey",
        "receiptConfirmationNote",
        "updatedAt"
      FROM "ProjectExpenseRequest"
      WHERE "projectId" = ${projectId}
        AND "id" = ${expenseRequestId}
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  private async lockApprovalInstance(
    tx: Prisma.TransactionClient,
    expenseRequestId: string,
    status = "in_progress"
  ): Promise<ApprovalInstanceLockRow | null> {
    const rows = await tx.$queryRaw<Array<ApprovalInstanceLockRow>>(Prisma.sql`
      SELECT
        "id",
        "status",
        "currentNodeIndex",
        "frozenNodes",
        "applicantUserId",
        "updatedAt"
      FROM "ApprovalInstance"
      WHERE "businessType" = 'project_expense_request'
        AND "businessId" = ${expenseRequestId}
        AND "flowType" = 'project_expense.approve'
        AND "status" = ${status}
      LIMIT 1
      FOR UPDATE
    `);
    return rows[0] ?? null;
  }

  private async lockApprovalInstances(
    tx: Prisma.TransactionClient,
    expenseRequestId: string
  ): Promise<ApprovalInstanceLockRow[]> {
    return tx.$queryRaw<Array<ApprovalInstanceLockRow>>(Prisma.sql`
      SELECT
        "id",
        "status",
        "currentNodeIndex",
        "frozenNodes",
        "applicantUserId",
        "updatedAt"
      FROM "ApprovalInstance"
      WHERE "businessType" = 'project_expense_request'
        AND "businessId" = ${expenseRequestId}
        AND "flowType" = 'project_expense.approve'
        AND "status" = 'in_progress'
      ORDER BY "id"
      FOR UPDATE
    `);
  }

  private async loadActorRoleKeys(
    tx: {
      userPosition: {
        findMany(input: unknown): Promise<Array<{ positionId: string; projectId: string | null }>>;
      };
      projectMember: { findMany(input: unknown): Promise<Array<{ positionKey: string }>> };
      position: { findMany(input: unknown): Promise<Array<{ id: string; key: string }>> };
    },
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    const [globalPositions, projectPositions, memberPositions] = await Promise.all([
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId: null } }),
      tx.userPosition.findMany({ where: { userId: actorUserId, projectId } }),
      tx.projectMember.findMany({ where: { userId: actorUserId, projectId } })
    ]);
    const positionIds = [...new Set([...globalPositions, ...projectPositions].map((item) => item.positionId))];
    const positions = await tx.position.findMany({ where: { id: { in: positionIds } } });
    const keys = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    return resolveEffectiveRoleKeys(
      globalPositions.flatMap((position) => keys.get(position.positionId) ?? []),
      [
        ...projectPositions.flatMap((position) => keys.get(position.positionId) ?? []),
        ...memberPositions.map((member) => member.positionKey as RoleKey)
      ]
    );
  }

  private positiveInteger(rawValue: string | number | undefined, fallback: number) {
    const parsed = typeof rawValue === "number" ? rawValue : Number(rawValue ?? fallback);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
  }

  private projectExpenseLedgerView(
    value: ProjectExpenseLedgerView | undefined
  ): ProjectExpenseLedgerView {
    return value && ["formal_ledger", "my_drafts", "returned_for_revision", "ended"].includes(value)
      ? value
      : "formal_ledger";
  }
}

function requiredTrimmed(value: string | undefined, message: string) {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new BadRequestException(message);
  }
  return trimmed;
}

function trimmedOrNull(value: string | undefined) {
  return value?.trim() || null;
}

function positiveMoneyCents(value: string, message: string): bigint {
  const cents = parseMoneyCentsInput(value, "金额", message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

function projectExpensePrismaErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function projectExpenseRawSerializationConflict(error: unknown): boolean {
  if (
    projectExpensePrismaErrorCode(error) !== "P2010" ||
    !error ||
    typeof error !== "object" ||
    !("meta" in error)
  ) {
    return false;
  }
  const meta = (error as { meta?: unknown }).meta;
  return (
    meta !== null &&
    meta !== undefined &&
    typeof meta === "object" &&
    "code" in meta &&
    (meta as { code?: unknown }).code === "40001"
  );
}

function parseDate(value: string | undefined, message: string) {
  const raw = requiredTrimmed(value, message);
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(message);
  }
  return date;
}

function enumValue<T extends readonly string[]>(value: string, allowed: T, message: string): T[number] {
  if (!allowed.includes(value)) {
    throw new BadRequestException(message);
  }
  return value as T[number];
}

function assertExpenseSubtypeMatchesType(
  expenseType: (typeof EXPENSE_TYPES)[number],
  expenseSubtype: (typeof EXPENSE_SUBTYPES)[number]
) {
  const allowedSubtypes =
    expenseType === "sporadic_payment"
      ? SPORADIC_PAYMENT_SUBTYPES
      : expenseType === "loan_reserve"
        ? LOAN_RESERVE_SUBTYPES
        : expenseType === "reimbursement"
          ? REIMBURSEMENT_SUBTYPES
          : expenseType === "spot_purchase"
            ? SPOT_PURCHASE_SUBTYPES
            : COMPREHENSIVE_EXPENSE_SUBTYPES;
  if (!(allowedSubtypes as readonly string[]).includes(expenseSubtype)) {
    throw new BadRequestException("项目支出类型与明细类型不匹配");
  }
}

function isExecutiveProjectExpenseNode(node: ProjectExpenseApprovalNode): boolean {
  return node.roleKeys.some(
    (role) => role === "chairman" || role === "general_manager"
  );
}

function isProjectExpenseLeaderSelfReview(
  applicantUserId: string | undefined,
  actorUserId: string,
  identity: ApprovalReviewIdentity | null
): boolean {
  if (!applicantUserId || applicantUserId !== actorUserId || !identity) {
    return false;
  }
  return (
    identity.representedUserId === actorUserId &&
    identity.viaAssignment !== true &&
    (identity.approvedRoleKey === "chairman" ||
      identity.approvedRoleKey === "general_manager" ||
      identity.approvedRoleKey === "deputy_general_manager")
  );
}

function getProjectExpenseApprovalNodes(expenseType: (typeof EXPENSE_TYPES)[number]) {
  if (expenseType === "reimbursement") {
    return REIMBURSEMENT_APPROVAL_NODES;
  }
  if (expenseType === "spot_purchase") {
    return SPOT_PURCHASE_APPROVAL_NODES;
  }
  return PROJECT_EXPENSE_APPROVAL_NODES;
}

function formatCents(amountCents: bigint) {
  return formatMoneyCentsAsYuan(dbMoneyToBigInt(amountCents, "项目支出金额")).replace(/,/g, "");
}

function projectExpenseFinancePdfTitle(expenseType: string) {
  if (expenseType === "reimbursement") return "报销财务入账凭证单";
  if (expenseType === "spot_purchase") return "零星采购财务入账凭证单";
  return "项目支出财务入账凭证单";
}

function projectExpenseTypeLabel(expenseType: string) {
  if (expenseType === "sporadic_payment") return "零星付款";
  if (expenseType === "loan_reserve") return "借款备用金";
  if (expenseType === "comprehensive_expense") return "综合费用";
  if (expenseType === "reimbursement") return "报销";
  if (expenseType === "spot_purchase") return "零星采购";
  return "项目支出";
}

function projectExpenseSubtypeLabel(expenseSubtype: string) {
  if (expenseSubtype === "sporadic_material") return "零星材料";
  if (expenseSubtype === "sporadic_machinery") return "零星机械";
  if (expenseSubtype === "sporadic_labor") return "零星人工";
  if (expenseSubtype === "temporary_service") return "临时服务";
  if (expenseSubtype === "other_sporadic") return "其他零星";
  if (expenseSubtype === "employee_loan") return "员工借款";
  if (expenseSubtype === "owner_loan") return "业主借款";
  if (expenseSubtype === "project_reserve") return "项目备用金";
  if (expenseSubtype === "travel") return "差旅费";
  if (expenseSubtype === "entertainment") return "业务招待费";
  if (expenseSubtype === "reimbursement") return "报销";
  if (expenseSubtype === "spot_material_purchase") return "零星材料采购";
  if (expenseSubtype === "spot_tool_purchase") return "零星工具采购";
  if (expenseSubtype === "spot_service_purchase") return "零星服务采购";
  if (expenseSubtype === "spot_other_purchase") return "其他零星采购";
  return "其他支出";
}

function projectExpenseStatusLabel(status: string) {
  const labels: Record<string, string> = {
    draft: "草稿",
    in_approval: "审批中",
    approval_pending: "审批中",
    approved_pending_payment: "审批通过待付款",
    partially_paid: "部分付款",
    paid: "已付款",
    payment_blocked: "付款受阻",
    returned: "已退回",
    returned_for_revision: "退回待修改",
    rejected: "已驳回",
    approval_rejected: "已退回",
    withdrawn: "已撤回",
    withdrawn_for_revision: "已撤回",
    abandoned: "已作废",
    voided: "已作废"
  };
  return labels[status] ?? "处理中";
}
