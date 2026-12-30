import { migrateLegacyExpenseApprovalRound } from "./expense-claim-approval-cutover";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { EXPENSE_CURRENT_ROLE_SCOPE, supportsExpenseParallelApproval, loadExpenseApprovalRoleScopes, resolveExpenseParallelDutyIdentity } from "./expense-claim-parallel-approval";
import {
  assertClaimProcurementLinksUnchangedAfterLock,
  autoCloseLinkedProcurementsOnApproval,
  createProcurementLinksForClaim,
  hasComprehensiveProxyRole,
  hasProcurementLinkPatch,
  loadLinkedProcurementsForClaims,
  lockProcurementsInCanonicalOrder,
  normalizeProcurementLinkInput,
  readActiveProcurementLinksForClaim,
  releaseActiveProcurementLinksInTransaction,
  reopenAutoClosedProcurementsOnClaimFullVoid,
  syncDraftProcurementLinksInTransaction,
  userHasAnyComprehensiveProxyRole,
  validateEligibleProcurementsForReimbursement,
  type ProcurementLinkKind
} from "./expense-claim-procurement-links";
import { ExpenseClaimFundingNotificationService } from "./expense-claim-funding-notification.service";
import { prepareProcurementPayment } from "../general-procurement/general-procurement-payment";
import { generalRequestActor } from "../general-procurement/general-procurement-request-access";
import { GENERAL_PROCUREMENT_CATEGORIES, GENERAL_PROCUREMENT_PAYMENT_CATEGORIES } from "@jiangkong/shared-domain";
import { lockActiveProjectForUpdate, lockMasterDataRow } from "../master-data/master-data-lifecycle";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { Prisma } from "@prisma/client";
import { chinaDateOnly, GLOBAL_BUSINESS_ROLE_KEYS, resolveExpensePayeeName, tryBuildEmployeeLoanBorrowerKey, type RoleKey } from "@jiangkong/shared-domain";
import { frozenCandidateUserIds, resolveApprovalReviewIdentity, type FrozenApprovalNode } from "../approval/approval-review-identity";
import {
  activeApprovalNodeIndexes,
  hasVersionedApprovalNodes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import { ApprovalProgressService } from "../approval/approval-progress.service";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerFields
} from "../approval/pending-handler-display";
import { loadLatestApprovalRejections, type LatestApprovalRejection } from "../approval/latest-approval-rejection";
import { ApprovalFormService } from "../approval/approval-form.service";
import { snapshotApprovalSignature , withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { AuditService } from "../audit/audit.service";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability,
  type PaymentExecutionAuthorityResult
} from "../payment/payment-execution-authority";
import { AuthService } from "../auth/auth.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { exportBusinessLedger } from "../core-flow/business-ledger-export";
import {
  LEDGER_DATE_FORMAT,
  LEDGER_MONEY_FORMAT,
  type LedgerExcelColumn
} from "../core-flow/ledger-excel";
import {
  matchesLedgerExportQuery,
  normalizeLedgerExportQuery,
  sortLedgerRows,
  type NormalizedLedgerExportQuery
} from "../core-flow/ledger-export-query";
import { createHash, randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { currentFundCompanyRoles } from "../fund-account/fund-account-duty";
import {
  findDescendantSourceBatchIds,
  hasSubsequentConfirmedCorrection
} from "../fund-account/fund-source-batch-occupancy";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  OperatingLedgerService,
  type AppendOperatingFactInput
} from "../operating-ledger/operating-ledger.service";
import {
  occurredBeforeEffectiveDate,
  sourceJson
} from "../operating-ledger/formal-operating-source.helpers";
import { prepareDeferredOutOfTxPasswordCheck } from "../auth/password-crypto";
import type { VoidRemainingPaymentDto } from "../payment/payment-remaining-void.dto";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "../payment/payment-remaining-void.helper";
import {
  appendRegisteredOperationalPayment,
  readRegisteredOperationalPayment,
  type OperationalPaymentSettledMeta
} from "../fund-account/registered-operational-payment";
import { BankFeeService } from "../fund-account/bank-fee.service";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "../fund-account/bank-fee-validation";
import { formatMoneyCentsAsPlainYuan, moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import {
  missingOperatingSourceReplayService,
  type OperatingSourceAppendPort,
  OperatingSourceReplayService
} from "../operating-ledger/operating-source-replay.service";
import { translateProjectOperatingSerializationConflict } from "../project/project-operating-constraint";
import {
  analyzeEmployeeLoanAccountOperatingState,
  buildExpenseClaimVoidRemainingOperatingSnapshot,
  EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE,
  EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
  EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
  ExpenseClaimApprovalOperatingSourceAdapter,
  resolveExpenseClaimDebtorCompanyId
} from "./expense-claim-operating-source.adapter";
import { renderExpenseClaimFinalPaymentPdf } from "./expense-claim-final-payment-pdf";
import { freezeExpenseClaimEntryInTransaction } from "./expense-claim-entry.adapter";
import { DEFAULT_EXPENSE_CATEGORIES, expenseCategoryKey, mergeExpenseCategories, resolveExpenseCategoryName } from "./expense-claim-category";
import { parseExpenseQuantity } from "./expense-claim-quantity";
import { exactReimbursementAmounts, parseNonReimbursementAmountYuanToCents } from "./expense-claim-amount";
import {
  projectClaimPaymentCapacity
} from "./other-project-payment";
import { expenseCashCostBudgetCents } from "./expense-public-cash-cost-link";
import { recordExpensePublicCashVoucher } from "./expense-public-cash-voucher";
import { EXPENSE_CLAIM_ENTRY_DEFINITION, REIMBURSEMENT_ENTRY_DEFINITION } from "./expense-claim-entry.definition";
import type { CreateExpenseClaimDto, ExpenseClaimLineDto } from "./dto/create-expense-claim.dto";
import type { ReviewExpenseClaimDto } from "./dto/review-expense-claim.dto";
import type { EditReturnedExpenseClaimDto } from "./dto/returned-expense-claim.dto";
import type { AttachExpenseClaimAttachmentDto, RemoveExpenseClaimAttachmentDto } from "./dto/manage-expense-claim-attachment.dto";
import type { AdjustExpenseClaimPaymentSubjectDto } from "./dto/adjust-expense-claim-payment-subject.dto";
import type { AdjustLoanFundingChannelDto } from "./dto/adjust-loan-funding-channel.dto";
import type {
  RecordExpenseClaimPaymentDto,
  ReverseEmployeeLoanRepaymentDto,
  ReverseExpenseClaimPaymentExecutionDto
} from "./dto/record-expense-claim-payment.dto";
import type { RecordLoanDisbursementDto } from "./dto/record-loan-disbursement.dto";
import type { RecordEmployeeLoanRepaymentDto } from "./dto/record-employee-loan-repayment.dto";
import {
  creditFundAccountForLoanRepayment,
  debitFundAccountForLoanDisbursement,
  debitFundAccountForLoanRepaymentReversal,
  type LoanFundingChannel
} from "./employee-loan-funding";

type ExpenseClaimApprovalNode = FrozenApprovalNode & {
  name: string;
  mode: "any";
  roleKeys: RoleKey[];
  candidateUserIds: string[];
  candidateUserIdsByRole: Partial<Record<RoleKey, string[]>>;
  approvedRoleKeys?: RoleKey[];
  candidatePolicy?: string;
};

const COMPREHENSIVE_ROLE: RoleKey = "comprehensive_director";
const FINAL_ROLES: RoleKey[] = ["chairman", "general_manager"];
const PAYMENT_SUBJECT_ADJUSTMENT_ROLES: RoleKey[] = ["finance_staff", "finance_director", "comprehensive_director"];
const LOAN_FUNDING_CHANNEL_ADJUSTMENT_ROLES: RoleKey[] = ["finance_director", "comprehensive_director"];
const EXPENSE_CLAIM_FINAL_PDF_TEMPLATE_KEYS = [
  "expense_claim_final_payment_a5",
  "expense_claim_loan_final_disbursement_a5"
] as const;
const SUPERSEDED_ARCHIVE_SUFFIX = "__superseded";
const INCIDENTAL_EXPENSE_CATEGORIES = [
  "temporary_service",
  "temporary_machinery_shift",
  "sporadic_labor",
  "other_incidental",
  ...GENERAL_PROCUREMENT_PAYMENT_CATEGORIES
] as const;
const INCIDENTAL_EXPENSE_CATEGORY_SET = new Set<string>(
  INCIDENTAL_EXPENSE_CATEGORIES
);

const EXPENSE_PUBLIC_CASH_LABEL = "公共现金";
const EXPENSE_PENDING_PAYER_LABEL = "待付款时确定";

function expensePaymentSubjectDisplayName(claim: {
  paymentSubject?: string | null;
  paymentSubjectNameSnapshot?: string | null;
  companyEntityNameSnapshot?: string | null;
}): string {
  if (claim.paymentSubjectNameSnapshot?.trim()) return claim.paymentSubjectNameSnapshot.trim();
  if (claim.paymentSubject === "public_cash") return EXPENSE_PUBLIC_CASH_LABEL;
  if (claim.paymentSubject === "pending") return EXPENSE_PENDING_PAYER_LABEL;
  return claim.companyEntityNameSnapshot?.trim() || EXPENSE_PENDING_PAYER_LABEL;
}

function normalizedExpensePaymentSubjectKind(claim: {
  paymentSubject?: string | null;
  paymentSubjectCompanyEntityId?: string | null;
  companyEntityId?: string | null;
}): "company" | "public_cash" | "pending" {
  if (claim.paymentSubject === "public_cash" || claim.paymentSubject === "pending" || claim.paymentSubject === "company") {
    return claim.paymentSubject;
  }
  return claim.paymentSubjectCompanyEntityId ?? claim.companyEntityId ? "company" : "pending";
}

function expenseBearingCompanyPeriod(occurredAt: Date) {
  const day = dateOnly(chinaDateOnly(occurredAt), "项目成本归属日期");
  return { effectiveFrom: { lte: day }, OR: [{ endedAt: null }, { endedAt: { gt: day } }] };
}

async function expenseBearingCompanyOptions(tx: Prisma.TransactionClient, projectIds: string[]) {
  if (!projectIds.length) return [];
  return tx.projectParticipatingCompany.findMany({
    where: { projectId: { in: projectIds }, ...expenseBearingCompanyPeriod(new Date()) },
    select: { projectId: true, companyEntityId: true, companyNameSnapshot: true },
    orderBy: [{ companyNameSnapshot: "asc" }, { companyEntityId: "asc" }]
  });
}

async function expenseCostBearingCompanySelection(
  tx: Prisma.TransactionClient,
  input: { companyId: string | null | undefined; projectId?: string | null; linkedPurchase: boolean; occurredAt?: Date }
) {
  if (input.companyId === undefined) return;
  if (!input.projectId) {
    throw new BadRequestException("只有项目费用可以单独设置项目成本归属");
  }
  if (input.linkedPurchase && input.companyId !== null) {
    throw new BadRequestException("只有独立项目费用可以单独选择成本承担公司");
  }
  const companyId = input.companyId === null ? null : requiredText(input.companyId, "请选择成本承担公司或待归属");
  if (companyId !== null) {
    const occurredAt = input.occurredAt ?? new Date();
    const participation = await tx.projectParticipatingCompany.findFirst({
      where: { projectId: input.projectId, companyEntityId: companyId, ...expenseBearingCompanyPeriod(occurredAt) },
      select: { id: true }
    });
    if (!participation) throw new BadRequestException("请选择当前项目有效的成本承担公司");
  }
  return { costBearingCompanySpecified: true, costBearingCompanyEntityId: companyId };
}

export interface ExternalLoanBorrowerScopeBalance {
  scopeKey: string;
  projectId: string | null;
  companyEntityId: string | null;
  balanceAmountCents: string;
  reservedOffsetAmountCents: string;
  availableOffsetAmountCents: string;
}

export interface ExternalLoanBorrowerOption {
  borrowerKey: string;
  name: string;
  phone: string | null;
  totalBalanceAmountCents: string;
  scopes: ExternalLoanBorrowerScopeBalance[];
}

function normalizeOptionalSnapshot(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

@Injectable()
export class ExpenseClaimService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: BusinessNumberingService,
    private readonly audit: AuditService,
    @Optional()
    private readonly auth?: AuthService,
    private readonly visibility?: ProjectVisibilityService,
    @Optional()
    private readonly files?: FileService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService(),
    @Optional() private readonly approvalProgress?: ApprovalProgressService,
    @Optional() private readonly fundingNotifications?: ExpenseClaimFundingNotificationService,
    @Optional() private readonly writeFreeze: OperationalWriteFreezeService = new OperationalWriteFreezeService(),
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional() private readonly bankFees?: BankFeeService,
    @Optional() private readonly operatingLedger?: OperatingLedgerService
  ) {}

  async assertCanUploadPreCreateDraftAttachment(actorUserId: string) {
    const currentUser = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (!currentUser?.isActive) {
      throw new ForbiddenException("当前办理人不存在或已停用");
    }
  }

  async createOptions(actorUserId: string) {
    const currentUser = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!currentUser?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
    const canProxy = true;
    const canProxyProcurementReimbursement = await userHasAnyComprehensiveProxyRole(
      this.prisma,
      actorUserId
    );
    const selfProjectIds = await this.selfApplicationProjectIds(this.prisma, actorUserId);
    const visibleProjectIds = selfProjectIds;
    const accessibleScopeWhere = visibleProjectIds.length
      ? { OR: [{ projectId: null }, { projectId: { in: visibleProjectIds } }] }
      : { projectId: null };
    const [companyEntities, projects, activeUsers, externalLoanAccounts, externalLoanClaims] = await Promise.all([
      this.prisma.companyEntity.findMany({
        where: { isActive: true, dataStatus: "complete" },
        select: { id: true, name: true },
        orderBy: { createdAt: "asc" }
      }),
      visibleProjectIds.length
        ? this.prisma.project.findMany({
          where: { id: { in: visibleProjectIds }, isActive: true },
          select: { id: true, code: true, name: true },
          orderBy: { code: "asc" }
        })
        : [],
      this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" }
      }),
      typeof this.prisma.employeeProjectLoanAccount?.findMany === "function"
        ? this.prisma.employeeProjectLoanAccount.findMany({
            where: {
              borrowerKind: "external_person",
              ...accessibleScopeWhere
            },
            select: {
              borrowerKey: true,
              borrowerNameSnapshot: true,
              borrowerPhoneSnapshot: true,
              scopeKey: true,
              projectId: true,
              companyEntityId: true,
              balanceAmountCents: true,
              reservedOffsetAmountCents: true
            },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof this.prisma.expenseClaim?.findMany === "function"
        ? this.prisma.expenseClaim.findMany({
            where: {
              claimType: "loan",
              applicantUserId: null,
              status: { notIn: ["voided", "rejected", "withdrawn"] },
              ...accessibleScopeWhere
            },
            select: {
              projectId: true,
              applicantNameSnapshot: true,
              applicantPhoneSnapshot: true
            },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);
    const accessibleProjectIdSet = new Set(projects.map((project) => project.id));
    const externalBorrowersByKey = new Map<
      string,
      {
        borrowerKey: string;
        name: string;
        phone: string | null;
        totalBalanceCents: bigint;
        scopes: ExternalLoanBorrowerScopeBalance[];
      }
    >();
    const safeExternalAccounts = Array.isArray(externalLoanAccounts) ? externalLoanAccounts : [];
    for (const account of safeExternalAccounts) {
      if (!account || typeof account.borrowerKey !== "string" || !account.borrowerKey.startsWith("external:")) {
        continue;
      }
      const isProjectScoped = account.projectId !== null || account.scopeKey.startsWith("project:");
      if (isProjectScoped) {
        const scopedProjectId = account.projectId ?? account.scopeKey.slice("project:".length);
        if (!accessibleProjectIdSet.has(scopedProjectId)) {
          continue;
        }
      }
      const fallbackName = account.borrowerKey.slice("external:".length);
      const name = normalizeOptionalSnapshot(account.borrowerNameSnapshot) ?? fallbackName;
      if (!name) continue;
      const phone = normalizeOptionalSnapshot(account.borrowerPhoneSnapshot);
      let entry = externalBorrowersByKey.get(account.borrowerKey);
      if (!entry) {
        entry = {
          borrowerKey: account.borrowerKey,
          name,
          phone,
          totalBalanceCents: 0n,
          scopes: []
        };
        externalBorrowersByKey.set(account.borrowerKey, entry);
      } else if (!entry.phone && phone) {
        entry.phone = phone;
      }
      const balance = account.balanceAmountCents;
      const reserved = account.reservedOffsetAmountCents;
      const available = balance > reserved ? balance - reserved : 0n;
      entry.totalBalanceCents += balance;
      entry.scopes.push({
        scopeKey: account.scopeKey,
        projectId: account.projectId,
        companyEntityId: account.companyEntityId,
        balanceAmountCents: moneyCentsToApi(balance),
        reservedOffsetAmountCents: moneyCentsToApi(reserved),
        availableOffsetAmountCents: moneyCentsToApi(available)
      });
    }
    const safeExternalClaims = Array.isArray(externalLoanClaims) ? externalLoanClaims : [];
    for (const claim of safeExternalClaims) {
      if (!claim) continue;
      if (claim.projectId !== null && claim.projectId !== undefined && !accessibleProjectIdSet.has(claim.projectId)) {
        continue;
      }
      const built = tryBuildEmployeeLoanBorrowerKey({
        userId: null,
        externalName: claim.applicantNameSnapshot
      });
      if (!built || built.borrowerKind !== "external_person" || !built.normalizedName) continue;
      const phone = normalizeOptionalSnapshot(claim.applicantPhoneSnapshot);
      const existing = externalBorrowersByKey.get(built.borrowerKey);
      if (existing) {
        if (!existing.phone && phone) {
          existing.phone = phone;
        }
      } else {
        externalBorrowersByKey.set(built.borrowerKey, {
          borrowerKey: built.borrowerKey,
          name: built.normalizedName,
          phone,
          totalBalanceCents: 0n,
          scopes: []
        });
      }
    }
    const externalLoanBorrowers: ExternalLoanBorrowerOption[] = [...externalBorrowersByKey.values()]
      .sort((a, b) => {
        if (b.totalBalanceCents !== a.totalBalanceCents) {
          return b.totalBalanceCents > a.totalBalanceCents ? 1 : -1;
        }
        return a.name.localeCompare(b.name, "zh-CN");
      })
      .map((entry) => ({
        borrowerKey: entry.borrowerKey,
        name: entry.name,
        phone: entry.phone,
        totalBalanceAmountCents: moneyCentsToApi(entry.totalBalanceCents),
        scopes: entry.scopes.sort((a, b) => {
          if (a.scopeKey === "general" && b.scopeKey !== "general") return -1;
          if (b.scopeKey === "general" && a.scopeKey !== "general") return 1;
          return a.scopeKey.localeCompare(b.scopeKey);
        })
      }));
    const selfLoanBalances = await this.loadSelfLoanBalances(actorUserId, accessibleProjectIdSet);
    return {
      companyEntities,
      projects,
      bearingCompanyOptions: await expenseBearingCompanyOptions(this.prisma, projects.map(project => project.id)),
      selfProjectIds: selfProjectIds.filter((id) => projects.some((project) => project.id === id)),
      selfApplicantUserId: actorUserId,
      selfLoanBalances,
      canProxy,
      canProxyProcurementReimbursement,
      entryDefinition: EXPENSE_CLAIM_ENTRY_DEFINITION,
      reimbursementEntryDefinition: REIMBURSEMENT_ENTRY_DEFINITION,
      availableActions: ["create_expense_claim"],
      applicantUsers: activeUsers,
      externalLoanBorrowers,
      factWitnessUsers: activeUsers,
      expenseCategories: mergeExpenseCategories([]),
      incidentalExpenseCategories: [
        { key: "temporary_service", label: "非材料临时服务" },
        { key: "temporary_machinery_shift", label: "临时机械台班" },
        { key: "sporadic_labor", label: "零星用工" },
        { key: "other_incidental", label: "其他非材料临时费用" }
      ]
    };
  }

  async listMine(actorUserId: string, view?: string) {
    const normalizedView = expenseLedgerView(view);
    const statusFilter = normalizedView === "drafts"
      ? { in: ["draft"] }
      : normalizedView === "in_progress"
        ? { in: ["approval_pending"] }
        : normalizedView === "pending_funds"
          ? { in: [...PENDING_FUNDS_EXPENSE_CLAIM_STATUSES] }
          : normalizedView === "completed"
            ? { in: [...COMPLETED_EXPENSE_CLAIM_STATUSES] }
            : normalizedView === "ended"
              ? { in: [...ENDED_EXPENSE_CLAIM_STATUSES] }
              : { notIn: [...COMPLETED_EXPENSE_CLAIM_STATUSES, ...ENDED_EXPENSE_CLAIM_STATUSES] };
    return this.listMineInternal(actorUserId, {
      statusFilter,
      includeRelatedParticipants: normalizedView !== "drafts"
    });
  }

  private async listMineInternal(
    actorUserId: string,
    options: {
      statusFilter?: { in: string[] } | { notIn: string[] };
      includeRelatedParticipants: boolean;
    }
  ) {
    const relatedIds: string[] = [];
    if (this.approvalProgress && options.includeRelatedParticipants) {
      if (typeof this.approvalProgress.listParticipantBusinessIds === "function") {
        relatedIds.push(
          ...(await this.approvalProgress.listParticipantBusinessIds(actorUserId, "expense_claim"))
        );
      } else {
        let cursor: string | undefined;
        do {
          const page = await this.approvalProgress.list(actorUserId, cursor, "expense_claim");
          relatedIds.push(...page.items.map(item => item.businessId));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      }
    }
    const rows = await this.prisma.expenseClaim.findMany({
      where: {
        // 草稿严格仅经办人本人可见（代填报销草稿在提交前实际报销人不可见）；提交后报销人正常可见
        OR: [
          { handledByUserId: actorUserId },
          { applicantUserId: actorUserId, status: { not: "draft" } },
          ...(relatedIds.length ? [{ id: { in: relatedIds }, status: { not: "draft" } }] : [])
        ],
        ...(options.statusFilter ? { status: options.statusFilter } : {})
      },
      orderBy: [{ createdAt: "desc" }, { code: "asc" }],
      select: { id: true, code: true, claimType: true, incidentalExpenseCategory: true, loanFundingChannel: true, status: true, projectId: true, companyEntityNameSnapshot: true, paymentSubject: true, paymentSubjectNameSnapshot: true, applicantUserId: true, applicantNameSnapshot: true, handledByNameSnapshot: true, reason: true, payeeNameSnapshot: true, payeeAccountNameSnapshot: true, requestedAmountCents: true, requestedAmountYuan: true, loanOffsetAmountCents: true, companyPayableAmountCents: true, fundedAmountCents: true, voidedRemainingAmountCents: true, closedShortAt: true, createdAt: true, submittedAt: true, updatedAt: true }
    });
    const projectIds = [...new Set(rows.flatMap((row) => row.projectId ? [row.projectId] : []))];
    const rejectionCandidateIds = rows
      .filter((row) => row.status === "draft" || row.status === "rejected")
      .map((row) => row.id);
    const pendingApprovalIds = rows
      .filter((row) => row.status === "approval_pending")
      .map((row) => row.id);
    const projectIdByClaimId = new Map(rows.map((row) => [row.id, row.projectId]));
    const fundedNonLoanClaimIds = rows
      .filter((row) => row.claimType !== "loan" && row.fundedAmountCents > 0n)
      .map((row) => row.id);
    const [projects, latestRejections, activeApprovals, nonApprovalRoleHolders, refundedByClaimId] = await Promise.all([
      projectIds.length
        ? this.prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, code: true, name: true } })
        : Promise.resolve([]),
      loadLatestApprovalRejections(this.prisma, "expense_claim", rejectionCandidateIds),
      loadActiveApprovalSummaries(this.prisma, "expense_claim", pendingApprovalIds, {
        projectIdByBusinessId: projectIdByClaimId,
        prioritizeUserId: actorUserId
      }),
      resolveRoleHolderNamesBatch(
        this.prisma,
        rows.flatMap((row) => {
          if (
            ![
              "approved_pending_payment",
              "partially_paid",
              "approved_pending_disbursement",
              "partially_disbursed"
            ].includes(row.status)
          ) {
            return [];
          }
          const isPublicCash =
            row.loanFundingChannel === "public_cash" || row.paymentSubject === "public_cash";
          return [{
            key: row.id,
            roleKeys: isPublicCash ? (["comprehensive_director"] as const) : (["finance_staff"] as const),
            projectId: row.projectId,
            scope: isPublicCash ? ("global" as const) : ("any" as const)
          }];
        })
      ),
      this.loadRefundedCentsByClaimIds(fundedNonLoanClaimIds)
    ]);
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    return rows.map((row) => {
      const latestRejection = latestRejections.get(row.id) ?? null;
      const activeApproval = activeApprovals.get(row.id) ?? null;
      const pendingHandlers = expensePendingHandlerFields(
        row,
        activeApproval,
        latestRejection,
        nonApprovalRoleHolders.get(row.id)
      );
      return {
        ...row,
        ...pendingHandlers,
        latestRejection,
        currentNodeName: expenseCurrentNodeLabel(row.status, Boolean(latestRejection), activeApproval?.currentNodeName, row.loanFundingChannel),
        pendingApproverNames: expensePendingOwnerLabel(row.status, row.applicantNameSnapshot, activeApproval?.pendingApproverNames, row.loanFundingChannel),
        returnReason: formatRejectionReason(latestRejection),
        project: row.projectId ? projectsById.get(row.projectId) ?? null : null,
        requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
        requestedAmountYuan: row.requestedAmountYuan?.toFixed(4) ?? formatMoneyCentsAsPlainYuan(row.requestedAmountCents),
        numericProtocolVersion: row.requestedAmountYuan == null ? 1 : 2,
        loanOffsetAmountCents: moneyCentsToApi(row.loanOffsetAmountCents),
        companyPayableAmountCents: moneyCentsToApi(row.companyPayableAmountCents),
        fundedAmountCents: moneyCentsToApi(row.fundedAmountCents),
        voidedRemainingAmountCents: moneyCentsToApi(
          (row as { voidedRemainingAmountCents?: bigint | null }).voidedRemainingAmountCents ?? 0n
        ),
        closedShortAt:
          (row as { closedShortAt?: Date | null }).closedShortAt?.toISOString() ?? null,
        refundedAmountCents: moneyCentsToApi(refundedByClaimId.get(row.id) ?? 0n)
      };
    });
  }

  private async loadRefundedCentsByClaimIds(
    claimIds: readonly string[]
  ): Promise<Map<string, bigint>> {
    const refundedByClaimId = new Map<string, bigint>();
    if (
      !claimIds.length ||
      typeof this.prisma.expenseClaimPaymentExecution?.findMany !== "function" ||
      typeof this.prisma.paymentExecutionRefund?.findMany !== "function"
    ) {
      return refundedByClaimId;
    }
    const executions = await this.prisma.expenseClaimPaymentExecution.findMany({
      where: { expenseClaimId: { in: [...claimIds] }, status: "confirmed" },
      select: { id: true, expenseClaimId: true }
    });
    if (!executions.length) return refundedByClaimId;
    const claimIdByExecId = new Map(executions.map((item) => [item.id, item.expenseClaimId]));
    const refunds = await this.prisma.paymentExecutionRefund.findMany({
      where: {
        executionType: "expense_claim_payment_execution",
        expenseClaimPaymentExecutionId: { in: executions.map((item) => item.id) }
      },
      select: { expenseClaimPaymentExecutionId: true, amountCents: true }
    });
    for (const refund of refunds) {
      if (!refund.expenseClaimPaymentExecutionId) continue;
      const claimId = claimIdByExecId.get(refund.expenseClaimPaymentExecutionId);
      if (!claimId) continue;
      refundedByClaimId.set(
        claimId,
        (refundedByClaimId.get(claimId) ?? 0n) + refund.amountCents
      );
    }
    return refundedByClaimId;
  }

  /**
   * 费用与报销台账：财务、综合、公司领导与项目经理按项目可见范围跨项目查账；
   * 普通员工仍只见本人申请、经办及参与审批的记录（与原工作台口径一致）。
   * 列表与导出共用本方法与同一行级范围。
   */
  async listLedger(actorUserId: string, rawQuery?: Record<string, unknown>) {
    const normalized = normalizeLedgerExportQuery(rawQuery);
    const view = expenseLedgerView(rawQuery?.view);
    const claimType = expenseLedgerClaimType(rawQuery?.claimType);
    const allRows = await this.expenseLedgerRows(actorUserId);
    const scopedRows = this.filterExpenseLedgerNonViewRows(allRows, normalized, claimType);
    const activeRows = scopedRows.filter(
      (row) => !COMPLETED_EXPENSE_CLAIM_STATUSES.has(row.status) && !ENDED_EXPENSE_CLAIM_STATUSES.has(row.status)
    );
    const filtered = this.filterExpenseLedgerRows(allRows, normalized, view, claimType);
    const completedCount = scopedRows.filter((row) => COMPLETED_EXPENSE_CLAIM_STATUSES.has(row.status)).length;
    const endedCount = scopedRows.filter((row) => ENDED_EXPENSE_CLAIM_STATUSES.has(row.status)).length;
    const page = positiveInteger(rawQuery?.page, 1);
    const pageSize = Math.min(positiveInteger(rawQuery?.pageSize, 20), 100);
    const offset = (page - 1) * pageSize;
    return {
      rows: filtered.slice(offset, offset + pageSize),
      pagination: {
        page,
        pageSize,
        total: filtered.length,
        totalPages: filtered.length === 0 ? 0 : Math.ceil(filtered.length / pageSize)
      },
      summary: {
        total: activeRows.length,
        drafts: activeRows.filter((row) => row.status === "draft").length,
        inProgress: activeRows.filter((row) => row.status === "approval_pending").length,
        pendingFunds: activeRows.filter((row) => PENDING_FUNDS_EXPENSE_CLAIM_STATUSES.has(row.status)).length,
        completed: completedCount,
        ended: endedCount,
        knownAmountRows: filtered.filter((row) => row.requestedAmountCents !== null).length
      },
      filters: {
        projectId: normalized.projectId ?? null,
        dateFrom: normalized.dateFrom ?? null,
        dateTo: normalized.dateTo ?? null,
        status: normalized.status ?? null,
        claimType: claimType ?? null,
        keyword: normalized.keyword ?? null,
        sort: normalized.sortField
          ? `${normalized.sortField}:${normalized.sortDirection}`
          : null
      },
      columns: EXPENSE_LEDGER_COLUMNS.map((column) => ({
        key: String(column.key),
        header: column.header,
        required: Boolean(column.required)
      }))
    };
  }

  /**
   * 报销台账导出：与列表共用 `expenseLedgerRows` 的行级范围，
   * 导出全部筛选后的可见记录；普通员工导出也只含本人可见行。
   */
  async exportLedger(
    actorUserId: string,
    rawQuery?: Record<string, unknown>
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const normalized = normalizeLedgerExportQuery(rawQuery);
    const view = expenseLedgerView(rawQuery?.view);
    const claimType = expenseLedgerClaimType(rawQuery?.claimType);
    const allRows = await this.expenseLedgerRows(actorUserId);
    const rows = this.filterExpenseLedgerRows(allRows, normalized, view, claimType);
    const resolvedColumnKeys = normalized.columnKeys?.map(
      (key) => EXPENSE_LEDGER_EXPORT_COLUMN_ALIASES[key] ?? key
    );
    return exportBusinessLedger({
      prisma: this.prisma,
      audit: this.audit,
      downloadAnomalyMonitor: this.downloadAnomalyMonitor,
      actorUserId,
      action: "expense_claim.ledger.export",
      businessType: "expense_claim_ledger",
      scope: "all_filtered_visible_expense_claims",
      sheetName: "费用与报销台账",
      fileNamePrefix: "费用与报销台账",
      columns: EXPENSE_LEDGER_COLUMNS,
      rows: rows.map((row) => {
        const refundedCents =
          row.claimType === "loan" ? 0n : BigInt(row.refundedAmountCents ?? "0");
        const voidedRemainingCents = BigInt(row.voidedRemainingAmountCents ?? "0");
        const grossFundedCents = BigInt(row.fundedAmountCents);
        const netFundedCents =
          grossFundedCents > refundedCents ? grossFundedCents - refundedCents : 0n;
        const rawOutstandingCents =
          row.claimType === "loan"
            ? BigInt(row.requestedAmountCents) - grossFundedCents - voidedRemainingCents
            : BigInt(row.companyPayableAmountCents) - netFundedCents;
        const outstandingCents = rawOutstandingCents > 0n ? rawOutstandingCents : 0n;
        return {
          ...row,
          projectName: row.projectName,
          settledAmountYuan: formatMoneyCentsAsPlainYuan(
            BigInt(row.loanOffsetAmountCents) +
              (row.claimType === "loan" ? grossFundedCents : netFundedCents)
          ),
          outstandingAmountYuan: formatMoneyCentsAsPlainYuan(outstandingCents),
          createdAtIso: row.createdAt,
          updatedAtIso: row.updatedAt
        };
      }),
      columnKeys: resolvedColumnKeys,
      filters: normalized,
      visibleProjectCount: new Set(rows.flatMap((row) => row.projectId ? [row.projectId] : [])).size
    });
  }

  private async expenseLedgerRows(actorUserId: string): Promise<ExpenseLedgerRow[]> {
    const [roles, isSuperAdmin] = await Promise.all([
      this.loadRoleKeys(this.prisma, actorUserId),
      isActiveSuperAdmin(this.prisma, actorUserId)
    ]);
    const canReadAcrossProjects = isSuperAdmin || roles.some((role) => EXPENSE_LEDGER_GLOBAL_ROLES.has(role));
    if (!canReadAcrossProjects) {
      const mine = await this.listMineInternal(actorUserId, { includeRelatedParticipants: true });
      const mineClaimIds = mine.map((row) => row.id);
      const mineLines = mineClaimIds.length && this.prisma.expenseClaimLine?.findMany
        ? await this.prisma.expenseClaimLine.findMany({
            where: { expenseClaimId: { in: mineClaimIds } },
            orderBy: [{ sortOrder: "asc" }],
            select: { expenseClaimId: true, expenseCategory: true }
          })
        : [];
      const mineCategoryByClaimId = new Map<string, string>();
      for (const line of mineLines) {
        if (!mineCategoryByClaimId.has(line.expenseClaimId)) {
          mineCategoryByClaimId.set(line.expenseClaimId, line.expenseCategory);
        }
      }
      return mine.map((row) => {
        const rawCreatedAt = row.createdAt ?? row.updatedAt;
        const rawSubmittedAt = row.submittedAt;
        return {
        id: row.id,
        code: row.code,
        claimType: row.claimType,
        claimTypeLabel: expenseClaimTypeLabel(row.claimType),
        categoryLabel: expenseCategoryLabel(
          row.claimType,
          row.incidentalExpenseCategory,
          mineCategoryByClaimId.get(row.id) ?? null,
          row.loanFundingChannel
        ),
        loanFundingChannel: row.loanFundingChannel ?? null,
        status: row.status,
        statusLabel: row.status === "draft" && row.latestRejection
          ? "已驳回（待修改）"
          : expenseClaimStatusLabel(row.status, row.requestedAmountCents === "0"),
        latestRejection: row.latestRejection ?? null,
        currentNodeName: row.currentNodeName,
        pendingApproverNames: row.pendingApproverNames,
        returnReason: row.returnReason,
        projectId: row.projectId,
        projectName: row.project ? `${row.project.code} · ${row.project.name}` : "公司日常",
        companyName: row.claimType === "loan"
          ? expenseClaimCompanyDisplay(row.companyEntityNameSnapshot, row.claimType, row.loanFundingChannel)
          : expensePaymentSubjectDisplayName(row),
        applicantUserId: row.applicantUserId ?? null,
        applicantName: row.applicantNameSnapshot,
        handledByName: row.handledByNameSnapshot,
        reason: row.reason,
        payeeName: resolveExpensePayeeName(row) ?? "待确定",
        requestedAmountCents: row.requestedAmountCents,
        requestedAmountYuan: row.requestedAmountYuan,
        loanOffsetAmountCents: row.loanOffsetAmountCents,
        companyPayableAmountCents: row.companyPayableAmountCents,
        fundedAmountCents: row.fundedAmountCents,
        voidedRemainingAmountCents: row.voidedRemainingAmountCents ?? "0",
        closedShortAt: row.closedShortAt ?? null,
        refundedAmountCents: row.refundedAmountCents ?? "0",
        createdAt: rawCreatedAt instanceof Date ? rawCreatedAt.toISOString() : String(rawCreatedAt),
        submittedAt: rawSubmittedAt
          ? (rawSubmittedAt instanceof Date ? rawSubmittedAt.toISOString() : String(rawSubmittedAt))
          : null,
        updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt
        };
      });
    }

    const visibility = this.visibility ?? new ProjectVisibilityService(this.prisma);
    const visibleProjectIds = await visibility.visibleProjectIds(actorUserId);
    const rows = await this.prisma.expenseClaim.findMany({
      where: {
        AND: [
          {
            OR: [
              { projectId: { in: visibleProjectIds } },
              // 公司日常费用不属于项目，仍属公司财务查账范围。
              { projectId: null }
            ]
          },
          // 草稿留在办理工作台，严格仅经办人本人可见（移除 super_admin 豁免；代填报销提交前仅经办人可见）。
          {
            OR: [
              { status: { not: "draft" } },
              { handledByUserId: actorUserId }
            ]
          }
        ]
      },
      orderBy: [{ createdAt: "desc" }, { code: "asc" }],
      select: {
        id: true,
        code: true,
        claimType: true,
        incidentalExpenseCategory: true,
        loanFundingChannel: true,
        status: true,
        projectId: true,
        companyEntityNameSnapshot: true,
        paymentSubject: true,
        paymentSubjectNameSnapshot: true,
        applicantUserId: true,
        applicantNameSnapshot: true,
        handledByNameSnapshot: true,
        reason: true,
        payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true,
        requestedAmountCents: true,
        requestedAmountYuan: true,
        loanOffsetAmountCents: true,
        companyPayableAmountCents: true,
        fundedAmountCents: true,
        voidedRemainingAmountCents: true,
        closedShortAt: true,
        createdAt: true,
        submittedAt: true,
        updatedAt: true
      }
    });
    if (!rows.length) return [];
    const projectIds = [...new Set(rows.flatMap((row) => row.projectId ? [row.projectId] : []))];
    const rejectionCandidateIds = rows
      .filter((row) => row.status === "draft" || row.status === "rejected")
      .map((row) => row.id);
    const pendingApprovalIds = rows
      .filter((row) => row.status === "approval_pending")
      .map((row) => row.id);
    const projectIdByClaimId = new Map(rows.map((row) => [row.id, row.projectId]));
    const fundedNonLoanClaimIds = rows
      .filter((row) => row.claimType !== "loan" && row.fundedAmountCents > 0n)
      .map((row) => row.id);
    const [projects, lines, latestRejections, activeApprovals, nonApprovalRoleHolders, refundedByClaimId] = await Promise.all([
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, code: true, name: true }
          })
        : Promise.resolve([]),
      this.prisma.expenseClaimLine.findMany({
        where: { expenseClaimId: { in: rows.map((row) => row.id) } },
        orderBy: [{ sortOrder: "asc" }],
        select: { expenseClaimId: true, expenseCategory: true }
      }),
      loadLatestApprovalRejections(this.prisma, "expense_claim", rejectionCandidateIds),
      loadActiveApprovalSummaries(this.prisma, "expense_claim", pendingApprovalIds, {
        projectIdByBusinessId: projectIdByClaimId,
        prioritizeUserId: actorUserId
      }),
      resolveRoleHolderNamesBatch(
        this.prisma,
        rows.flatMap((row) => {
          if (
            ![
              "approved_pending_payment",
              "partially_paid",
              "approved_pending_disbursement",
              "partially_disbursed"
            ].includes(row.status)
          ) {
            return [];
          }
          const isPublicCash =
            row.loanFundingChannel === "public_cash" || row.paymentSubject === "public_cash";
          return [{
            key: row.id,
            roleKeys: isPublicCash ? (["comprehensive_director"] as const) : (["finance_staff"] as const),
            projectId: row.projectId,
            scope: isPublicCash ? ("global" as const) : ("any" as const)
          }];
        })
      ),
      this.loadRefundedCentsByClaimIds(fundedNonLoanClaimIds)
    ]);
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const categoryByClaimId = new Map<string, string>();
    for (const line of lines) {
      if (!categoryByClaimId.has(line.expenseClaimId)) {
        categoryByClaimId.set(line.expenseClaimId, line.expenseCategory);
      }
    }
    return rows.map((row) => {
      const project = row.projectId ? projectById.get(row.projectId) : undefined;
      const latestRejection = latestRejections.get(row.id) ?? null;
      const activeApproval = activeApprovals.get(row.id) ?? null;
      const pendingHandlers = expensePendingHandlerFields(
        row,
        activeApproval,
        latestRejection,
        nonApprovalRoleHolders.get(row.id)
      );
      return {
        id: row.id,
        code: row.code,
        claimType: row.claimType,
        claimTypeLabel: expenseClaimTypeLabel(row.claimType),
        categoryLabel: expenseCategoryLabel(
          row.claimType,
          row.incidentalExpenseCategory,
          categoryByClaimId.get(row.id) ?? null,
          row.loanFundingChannel
        ),
        loanFundingChannel: row.loanFundingChannel ?? null,
        status: row.status,
        statusLabel: row.status === "draft" && latestRejection
          ? "已驳回（待修改）"
          : expenseClaimStatusLabel(row.status, row.requestedAmountCents === 0n),
        latestRejection,
        ...pendingHandlers,
        currentNodeName: expenseCurrentNodeLabel(row.status, Boolean(latestRejection), activeApproval?.currentNodeName, row.loanFundingChannel),
        pendingApproverNames: expensePendingOwnerLabel(row.status, row.applicantNameSnapshot, activeApproval?.pendingApproverNames, row.loanFundingChannel),
        returnReason: formatRejectionReason(latestRejection),
        projectId: row.projectId,
        projectName: project ? `${project.code} · ${project.name}` : "公司日常",
        companyName: row.claimType === "loan"
          ? expenseClaimCompanyDisplay(row.companyEntityNameSnapshot, row.claimType, row.loanFundingChannel)
          : expensePaymentSubjectDisplayName(row),
        applicantUserId: row.applicantUserId ?? null,
        applicantName: row.applicantNameSnapshot,
        handledByName: row.handledByNameSnapshot,
        reason: row.reason,
        payeeName: resolveExpensePayeeName(row) ?? "待确定",
        requestedAmountCents: moneyCentsToApi(row.requestedAmountCents),
        requestedAmountYuan: row.requestedAmountYuan?.toFixed(4) ?? formatMoneyCentsAsPlainYuan(row.requestedAmountCents),
        loanOffsetAmountCents: moneyCentsToApi(row.loanOffsetAmountCents),
        companyPayableAmountCents: moneyCentsToApi(row.companyPayableAmountCents),
        fundedAmountCents: moneyCentsToApi(row.fundedAmountCents),
        voidedRemainingAmountCents: moneyCentsToApi(
          (row as { voidedRemainingAmountCents?: bigint | null }).voidedRemainingAmountCents ?? 0n
        ),
        closedShortAt:
          (row as { closedShortAt?: Date | null }).closedShortAt?.toISOString() ?? null,
        refundedAmountCents: moneyCentsToApi(refundedByClaimId.get(row.id) ?? 0n),
        createdAt: (row.createdAt ?? row.updatedAt).toISOString(),
        submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
        updatedAt: row.updatedAt.toISOString()
      };
    });
  }

  private filterExpenseLedgerNonViewRows(
    rows: readonly ExpenseLedgerRow[],
    query: NormalizedLedgerExportQuery,
    claimType?: ExpenseLedgerClaimTypeFilter
  ) {
    return rows.filter((row) => {
      if (claimType && row.claimType !== claimType) return false;
      return matchesLedgerExportQuery(
        {
          projectId: row.projectId ?? "",
          occurredAt: row.updatedAt,
          status: `${row.statusLabel} ${row.claimTypeLabel} ${row.categoryLabel}`,
          keywordParts: [
            row.code,
            row.projectName,
            row.companyName,
            row.applicantName,
            row.handledByName,
            row.reason,
            row.payeeName,
            row.statusLabel,
            row.currentNodeName,
            row.pendingApproverNames,
            row.returnReason,
            row.claimTypeLabel,
            row.categoryLabel
          ]
        },
        query
      );
    });
  }

  private filterExpenseLedgerRows(
    rows: readonly ExpenseLedgerRow[],
    query: NormalizedLedgerExportQuery,
    view: ExpenseLedgerView,
    claimType?: ExpenseLedgerClaimTypeFilter
  ) {
    const viewRows = rows.filter((row) => {
      if (claimType && row.claimType !== claimType) return false;
      if (view === "completed") return COMPLETED_EXPENSE_CLAIM_STATUSES.has(row.status);
      if (view === "ended") return ENDED_EXPENSE_CLAIM_STATUSES.has(row.status);
      if (
        COMPLETED_EXPENSE_CLAIM_STATUSES.has(row.status) ||
        ENDED_EXPENSE_CLAIM_STATUSES.has(row.status)
      ) {
        return false;
      }
      if (view === "drafts") return row.status === "draft";
      if (view === "in_progress") return row.status === "approval_pending";
      if (view === "pending_funds") {
        return PENDING_FUNDS_EXPENSE_CLAIM_STATUSES.has(row.status);
      }
      return true;
    });
    const filtered = this.filterExpenseLedgerNonViewRows(viewRows, query, claimType);
    const effectiveSortField = query.sortField ?? "createdAt";
    const effectiveSortDirection = query.sortField ? query.sortDirection : "desc";
    const requestedAmountSortKey = (row: ExpenseLedgerRow) => {
      const [integer, fraction] = row.requestedAmountYuan.split(".");
      return integer.padStart(20, "0") + fraction.padEnd(4, "0");
    };
    return sortLedgerRows(filtered, effectiveSortField, effectiveSortDirection, {
      createdAt: (row) => new Date(row.createdAt),
      submittedAt: (row) => new Date(row.submittedAt ?? row.createdAt),
      updatedAt: (row) => new Date(row.updatedAt),
      requestedAmount: requestedAmountSortKey,
      requestedAmountCents: requestedAmountSortKey,
      code: (row) => row.code,
      projectName: (row) => row.projectName
    });
  }

  async create(actorUserId: string, input: CreateExpenseClaimDto) {
    const claimType = input.claimType;
    const loanFundingChannel: LoanFundingChannel | null =
      claimType === "loan"
        ? input.loanFundingChannel === "public_cash" || input.loanFundingChannel === "company"
          ? input.loanFundingChannel
          : (() => {
              throw new BadRequestException("请选择暂支放款渠道（现金或公司）");
            })()
        : null;
    if (claimType !== "loan" && input.loanFundingChannel !== undefined) {
      throw new BadRequestException("只有暂支备用金/借款可以设置放款渠道");
    }
    const lines = claimType === "reimbursement" ? this.lines(input.lines) : [];
    const exactLines = lines.some((line) => line.amountYuan !== undefined);
    const exact = input.requestedAmountYuan !== undefined;
    if (exact && (claimType !== "reimbursement" || input.requestedAmountCents !== undefined)) {
      throw new BadRequestException("仅费用报销支持当前金额格式，同一申请请统一按元填写");
    }
    if (exact !== exactLines) throw new BadRequestException("申请金额与费用明细必须使用相同的金额口径");
    const exactAmounts = exact ? exactReimbursementAmounts(lines, input.requestedAmountYuan) : null;
    const requestedAmountCents = exactAmounts?.requestedAmountCents
      ?? positiveCents(input.requestedAmountCents, "申请金额必须大于零");
    const requestedAmountYuan = exactAmounts?.requestedAmountYuan;
    if (claimType === "reimbursement" && !exactAmounts) {
      const lineAmountCents = lines.reduce((total, line) => total + positiveCents(line.amountCents, "费用明细金额必须大于零"), 0n);
      if (lineAmountCents !== requestedAmountCents) throw new BadRequestException("费用明细合计必须等于申请金额");
    }
    const normalizedLinks = normalizeProcurementLinkInput(input);
    if (normalizedLinks && input.generalProcurementRequestKey) {
      throw new BadRequestException("员工垫付报销不需要请款提交标识");
    }
    if (input.generalProcurementId && input.spotProcurementId) {
      throw new BadRequestException("不能同时关联综合采购申请和零星材料采购申请");
    }
    if (input.spotProcurementId && claimType !== "reimbursement") {
      throw new BadRequestException("零星材料采购在此入口仅支持员工垫付报销，公司直付请在零星采购详情页直接发起付款审批");
    }
    if (claimType === "incidental_expense" && !input.payeeName?.trim()) {
      throw new BadRequestException("零星费用收款对象必填");
    }
    const incidentalExpenseCategory =
      input.incidentalExpenseCategory?.trim() || null;
    if (
      claimType === "incidental_expense" &&
      !INCIDENTAL_EXPENSE_CATEGORY_SET.has(incidentalExpenseCategory ?? "")
    ) {
      if (incidentalExpenseCategory === "sporadic_material") {
        throw new BadRequestException("材料费用必须走零星材料或材料采购流程");
      }
      throw new BadRequestException("零星费用分类不正确");
    }
    if (claimType !== "incidental_expense" && incidentalExpenseCategory) {
      throw new BadRequestException("只有零星费用可以填写零星费用分类");
    }
    const normalizedAttachments: Array<{
      fileId: string;
      category: "invoice" | "receipt_or_other" | "other";
      expenseCategory: string | null;
      note: string | null;
    }> = [];
    if (input.attachments?.length) {
      const seenFileIds = new Set<string>();
      for (const item of input.attachments) {
        const fileId = requiredText(item.fileId, "请选择费用附件");
        if (seenFileIds.has(fileId)) continue;
        seenFileIds.add(fileId);
        const category = item.category ?? "invoice";
        if (category !== "invoice" && category !== "receipt_or_other" && category !== "other") {
          throw new BadRequestException("费用附件类别不正确");
        }
        normalizedAttachments.push({
          fileId,
          category,
          expenseCategory: optionalText(item.expenseCategory),
          note: optionalText(item.note)
        });
      }
    }
    if (normalizedAttachments.length > 0 && !this.files) {
      throw new ServiceUnavailableException("费用附件服务暂不可用，请稍后重试");
    }
    return this.prisma.$transaction(async (tx) => {
      const requestedProjectId = input.projectId?.trim() || null;
      const requestedCompanyId = input.companyEntityId?.trim() || null;
      const paymentSubjectKind: "company" | "public_cash" | "pending" | null =
        claimType === "loan"
          ? null
          : input.paymentSubjectKind ?? (requestedCompanyId ? "company" : requestedProjectId ? "pending" : "company");
      if (paymentSubjectKind === "pending" && !requestedProjectId) {
        throw new BadRequestException("非项目（公司日常）费用请明确承担主体公司或公共现金");
      }
      if (paymentSubjectKind === "company" && !requestedCompanyId) {
        throw new BadRequestException(requestedProjectId ? "请选择拟付款公司" : "使用单位不能为空");
      }
      const companyLookupId =
        claimType === "loan"
          ? requestedCompanyId
          : paymentSubjectKind === "company"
            ? requestedCompanyId
            : null;
      if (requestedProjectId) await lockMasterDataRow(tx, "Project", requestedProjectId, "share");
      if (companyLookupId) await lockMasterDataRow(tx, "CompanyEntity", companyLookupId, "share");
      if (normalizedLinks) {
        await lockProcurementsInCanonicalOrder(tx, normalizedLinks.kind, normalizedLinks.ids);
      }
      const [actor, company, project] = await Promise.all([
        tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, name: true, phone: true, isActive: true } }),
        companyLookupId
          ? tx.companyEntity.findFirst({ where: { id: companyLookupId, isActive: true }, select: { id: true, name: true } })
          : Promise.resolve(null),
        requestedProjectId
          ? tx.project.findFirst({ where: { id: requestedProjectId, isActive: true }, select: { id: true } })
          : Promise.resolve(null)
      ]);
      if (!actor?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
      if (companyLookupId && !company) throw new NotFoundException("使用单位不存在或已停用");
      if (requestedProjectId && !project) throw new NotFoundException("项目不存在或已停用");
      const directProcurementReimbursement =
        claimType === "reimbursement" &&
        Boolean(normalizedLinks);
      const procurementPayment =
        directProcurementReimbursement
          ? null
          : await prepareProcurementPayment(
              tx,
              this.prisma,
              actorUserId,
              input,
              requestedAmountCents
            );
      const isComprehensiveProxy = directProcurementReimbursement
        ? await hasComprehensiveProxyRole(tx, actorUserId, requestedProjectId)
        : false;
      if (directProcurementReimbursement && normalizedLinks) {
        const requestedApplicantId = input.applicantUserId?.trim();
        if (!requestedApplicantId && (input.applicantName?.trim() || input.applicantPhone?.trim())) {
          throw new BadRequestException("综合部代填采购合并报销时，实际报销人必须选择系统内在职员工");
        }
        if (requestedApplicantId && requestedApplicantId !== actorUserId && !isComprehensiveProxy) {
          throw new ForbiddenException("关联采购申请的员工垫付报销只能由垫付人本人发起，或由综合部（综合主管/综合员）代填");
        }
        await validateEligibleProcurementsForReimbursement(tx, {
          kind: normalizedLinks.kind,
          procurementIds: normalizedLinks.ids,
          expectedProjectId: requestedProjectId,
          allowSameScopeCompanyDaily: true
        });
      }
      if (procurementPayment?.existing) {
        const existing = procurementPayment.existing;
        return { id: existing.id, code: existing.code, status: existing.status, requestedAmountCents: moneyCentsToApi(existing.requestedAmountCents) };
      }
      const actorRoles = await this.loadRoleKeys(tx, actorUserId, project?.id);
      const applicant = procurementPayment
        ? { userId: actor.id, name: actor.name, phone: actor.phone }
        : directProcurementReimbursement && !input.applicantUserId?.trim()
          ? { userId: actor.id, name: actor.name, phone: actor.phone }
          : await this.applicantSnapshot(tx, actor, input);
      if (directProcurementReimbursement && !applicant.userId) {
        throw new BadRequestException("综合部代填采购合并报销时，实际报销人必须选择系统内在职员工");
      }
      if (project) {
        if (directProcurementReimbursement && isComprehensiveProxy) {
          // 综合部代填或经办采购合并报销，已确认项目有效且具综合部权限
        } else {
          const projectIds = procurementPayment
            ? await (this.visibility ?? new ProjectVisibilityService(this.prisma)).visibleProjectIdsInTransaction(tx, actorUserId)
            : await this.selfApplicationProjectIds(tx, actorUserId);
          if (!projectIds.includes(project.id)) throw new ForbiddenException("当前账号无权选择该项目");
        }
      }
      const effectiveCostBearingInput =
        input.costBearingCompanyEntityId !== undefined
          ? input.costBearingCompanyEntityId
          : project && (company === null || input.paymentSubjectKind !== undefined)
            ? null
            : undefined;
      const costBearingCompany = claimType === "loan"
        ? undefined
        : await expenseCostBearingCompanySelection(tx, {
            companyId: effectiveCostBearingInput, projectId: project?.id,
            linkedPurchase: Boolean(normalizedLinks || input.generalProcurementId || input.spotProcurementId)
          });
      const factWitness = await this.factWitnessSnapshot(tx, input, project?.id);
      const code = await this.numbering.allocateDaily(
        tx,
        claimType === "reimbursement" ? "BX" : claimType === "loan" ? "JK" : "LXFY"
      );
      const paymentSubjectName =
        claimType === "loan"
          ? company?.name ?? null
          : paymentSubjectKind === "public_cash"
            ? EXPENSE_PUBLIC_CASH_LABEL
            : paymentSubjectKind === "pending"
              ? EXPENSE_PENDING_PAYER_LABEL
              : company!.name;
      const claim = await tx.expenseClaim.create({
        data: {
          actualPurchaseBatchId: null,
          generalProcurementId: claimType === "reimbursement" ? null : (input.generalProcurementId ?? null),
          spotProcurementId: null,
          linkedProcurementKind: normalizedLinks?.kind ?? null,
          generalProcurementRequestKey: claimType === "reimbursement" ? null : (input.generalProcurementRequestKey ?? null),
          generalProcurementFingerprint: procurementPayment?.fingerprint ?? null,
          code,
          claimType,
          incidentalExpenseCategory,
          loanFundingChannel,
          status: "draft",
          companyEntityId: company?.id ?? null,
          companyEntityNameSnapshot: company?.name ?? null,
          ...costBearingCompany,
          paymentSubject: paymentSubjectKind,
          paymentSubjectCompanyEntityId: company?.id ?? null,
          paymentSubjectNameSnapshot: paymentSubjectName,
          projectId: project?.id,
          factWitnessUserId: factWitness?.id ?? null,
          factWitnessNameSnapshot: factWitness?.name ?? null,
          applicantUserId: applicant.userId,
          applicantNameSnapshot: applicant.name,
          applicantPhoneSnapshot: applicant.phone,
          handledByUserId: actor.id,
          handledByNameSnapshot: actor.name,
          proxyReason: applicant.userId === actor.id ? null : (isComprehensiveProxy || actorRoles.includes(COMPREHENSIVE_ROLE)) ? "由综合部代办" : "由经办人代办",
          reason: requiredText(input.reason, "事由不能为空"),
          requestedAmountCents,
          ...(requestedAmountYuan === undefined ? {} : { requestedAmountYuan }),
          paymentMethod: optionalText(input.paymentMethod),
          payeeNameSnapshot: optionalText(input.payeeName),
          payeeAccountNameSnapshot: optionalText(input.payeeAccountName),
          payeeBankNameSnapshot: optionalText(input.payeeBankName),
          payeeBankAccountSnapshot: optionalText(input.payeeBankAccount),
          loanExpectedClearanceAt: input.loanExpectedClearanceOn ? dateOnly(input.loanExpectedClearanceOn, "预计清账日期") : null
        }
      });
      if (normalizedLinks) {
        await createProcurementLinksForClaim(tx, {
          claimId: claim.id,
          kind: normalizedLinks.kind,
          procurementIds: normalizedLinks.ids
        });
      }
      if (lines.length) {
        await tx.expenseClaimLine.createMany({
          data: await this.prepareExpenseLines(tx, claim.id, company?.id ?? null, lines, undefined, exactAmounts?.lineAmounts)
        });
      }
      const createdAttachmentIds: string[] = [];
      if (normalizedAttachments.length) {
        const attachmentRepo = (tx as unknown as {
          expenseClaimAttachment: {
            create(args: { data: Record<string, unknown> }): Promise<{ id: string; fileId: string; category: string; expenseCategory: string | null; stage: string; createdAt: Date }>;
          };
        }).expenseClaimAttachment;
        for (const item of normalizedAttachments) {
          const file = await this.files!.assertFileHasNoBusinessBinding(tx, item.fileId);
          if (file.uploadedByUserId !== actorUserId) {
            throw new ForbiddenException("费用附件必须由当前经办人本人上传");
          }
          const attachment = await attachmentRepo.create({
            data: {
              expenseClaimId: claim.id,
              fileId: item.fileId,
              category: item.category,
              expenseCategory: item.expenseCategory,
              stage: "draft",
              attachedByUserId: actorUserId
            }
          });
          createdAttachmentIds.push(attachment.id);
          await this.audit.record(tx, {
            actorUserId,
            action: "expense_claim.attachment.attach",
            businessType: "expense_claim",
            businessId: claim.id,
            metadata: {
              attachmentId: attachment.id,
              fileId: item.fileId,
              category: item.category,
              expenseCategory: item.expenseCategory,
              ...(item.note ? { note: item.note } : {}),
              attachedOnCreate: true
            }
          });
        }
      }
      await this.audit.record(tx, {
        actorUserId,
        action:
          claimType === "incidental_expense"
            ? "incidental_expense.draft.create"
            : "expense_claim.draft.create",
        businessType:
          claimType === "incidental_expense"
            ? "incidental_expense"
            : "expense_claim",
        businessId: claim.id,
        metadata: {
          code,
          claimType,
          loanFundingChannel,
          incidentalExpenseCategory,
          projectId: project?.id ?? null,
          actualPurchaseBatchId: null,
          generalProcurementId: claimType === "reimbursement" ? null : (input.generalProcurementId ?? null),
          spotProcurementId: null,
          linkedProcurementKind: normalizedLinks?.kind ?? null,
          linkedProcurementIds: normalizedLinks?.ids ?? [],
          allowGeneralLoanOffset: Boolean(input.allowGeneralLoanOffset),
          closeProcurementOnApprove: Boolean(input.closeProcurementOnApprove),
          attachmentCount: createdAttachmentIds.length,
          requestedAmountCents: requestedAmountCents.toString(),
          ...(requestedAmountYuan === undefined ? {} : { requestedAmountYuan, numericProtocolVersion: 2 })
        }
      });
      return { id: claim.id, code, status: claim.status, ...(claimType === "loan" ? { loanFundingChannel } : {}), requestedAmountCents: moneyCentsToApi(requestedAmountCents), ...(requestedAmountYuan === undefined ? {} : { requestedAmountYuan, numericProtocolVersion: 2 }) };
    });
  }

  async getMine(claimId: string, actorUserId: string) {
    const claim = await this.prisma.expenseClaim.findFirst({
      where: { id: claimId },
      select: {
        generalProcurementId: true, spotProcurementId: true, linkedProcurementKind: true, actualPurchaseBatchId: true, id: true, code: true, claimType: true, incidentalExpenseCategory: true, status: true, projectId: true, applicantUserId: true, handledByUserId: true, companyEntityId: true, companyEntityNameSnapshot: true,
        costBearingCompanySpecified: true, costBearingCompanyEntityId: true, approvalInstanceId: true,
        paymentSubject: true, paymentSubjectCompanyEntityId: true, paymentSubjectNameSnapshot: true, paymentSubjectAdjustmentReason: true, paymentSubjectAdjustedAt: true, paymentSubjectAdjustedByUserId: true, paymentSubjectAdjustedByRoleKey: true,
        loanFundingChannel: true, loanFundingChannelAdjustmentReason: true, loanFundingChannelAdjustedAt: true, loanFundingChannelAdjustedByUserId: true, loanFundingChannelAdjustedByRoleKey: true,
        applicantNameSnapshot: true, applicantPhoneSnapshot: true, handledByNameSnapshot: true, proxyReason: true,
        factWitnessUserId: true, factWitnessNameSnapshot: true, reason: true, requestedAmountCents: true, requestedAmountYuan: true, loanOffsetAmountCents: true,
        companyPayableAmountCents: true, fundedAmountCents: true, voidedRemainingAmountCents: true,
        closedShortAt: true, closedShortByUserId: true, closedShortReason: true,
        paymentMethod: true, payeeNameSnapshot: true,
        payeeAccountNameSnapshot: true, payeeBankNameSnapshot: true, payeeBankAccountSnapshot: true,
        loanExpectedClearanceAt: true, submittedAt: true, approvedAt: true, voidedAt: true, updatedAt: true
      }
    });
    if (!claim) throw new NotFoundException("费用申请不存在或当前账号无权读取");
    const instance = claim.status === "approval_pending"
      ? await this.prisma.approvalInstance.findFirst({
        where: { businessType: "expense_claim", businessId: claim.id, flowType: "expense_claim.approve", status: "in_progress" },
        orderBy: { createdAt: "desc" },
        select: { id: true, currentNodeIndex: true, frozenNodes: true, applicantUserId: true }
      })
      : null;
    const parallel = Boolean(instance && supportsExpenseParallelApproval(claim) &&
      claim.approvalInstanceId === instance.id && isParallelApprovalRound(instance.frozenNodes));
    const serialV1 = Boolean(instance && supportsExpenseParallelApproval(claim) &&
      claim.approvalInstanceId === instance.id && isSerialApprovalRound(instance.frozenNodes));
    const usesScopeProtocol = parallel || serialV1;
    const roleScopes = usesScopeProtocol ? await loadExpenseApprovalRoleScopes(this.prisma, actorUserId, claim.projectId) : undefined;
    const roles = roleScopes ? [...roleScopes.globalRoleKeys, ...roleScopes.projectRoleKeys]
      : await this.loadRoleKeys(this.prisma, actorUserId, claim.projectId ?? undefined);
    const activeIndexes = instance && (usesScopeProtocol || !hasVersionedApprovalNodes(instance.frozenNodes))
      ? activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex)
      : [];
    const nodes = instance?.frozenNodes as ExpenseClaimApprovalNode[] | undefined;
    const canConsiderIdentity = !usesScopeProtocol || Boolean((await this.prisma.user.findUnique({
      where: { id: actorUserId }, select: { isActive: true }
    }))?.isActive);
    const duties = activeIndexes.flatMap(index => {
      const node = nodes?.[index];
      if (!node || !canConsiderIdentity) return [];
      const identity = roleScopes ? resolveExpenseParallelDutyIdentity({ node, actorUserId, actorRoleScopes: roleScopes })
        : resolveApprovalReviewIdentity({ node, actorUserId, actorRoleKeys: roles });
      if (!identity) return [];
      return [{ index, name: node.name }];
    });
    const currentNode = nodes?.[duties[0]?.index ?? activeIndexes[0]] ?? null;
    const isGlobalSuperAdmin = Boolean(roleScopes?.isGlobalSuperAdmin || roles.includes("super_admin"));
    const canReview = !isGlobalSuperAdmin && duties.length > 0;
    const reviewBlockedReason = isGlobalSuperAdmin && currentNode
      ? "当前账号兼任系统管理员，按安全规则系统管理员账号不可办理业务审批，请使用纯业务岗位账号办理。"
      : undefined;
    const isOwner =
      claim.handledByUserId === actorUserId ||
      (claim.status !== "draft" && claim.applicantUserId === actorUserId);
    const canReadExistingExpenseEvidence =
      !["draft", "rejected"].includes(claim.status) &&
      (claim.status !== "offset_completed" || claim.requestedAmountCents === 0n) &&
      (claim.handledByUserId === actorUserId ||
        claim.applicantUserId === actorUserId ||
        roles.some((role) => ["comprehensive_director", "finance_staff", "finance_accountant", "finance_director"].includes(role)));
    const canAppendExpenseEvidence =
      canReadExistingExpenseEvidence &&
      !["voided", "withdrawn", "abandoned"].includes(claim.status) &&
      !claim.voidedAt;
    const canReadByOversightRole =
      claim.status !== "draft" &&
      roles.some((role) =>
        [
          "chairman",
          "general_manager",
          "deputy_general_manager",
          "finance_director",
          "finance_accountant",
          "finance_staff",
          "comprehensive_director",
          ...(claim.projectId ? (["project_manager"] as RoleKey[]) : [])
        ].includes(role)
      );
    const canAdjustPaymentSubject =
      ["reimbursement", "incidental_expense"].includes(claim.claimType) &&
      claim.status === "approved_pending_payment" &&
      claim.fundedAmountCents === 0n &&
      roles.some((role) => PAYMENT_SUBJECT_ADJUSTMENT_ROLES.includes(role));
    const linkedProcurements = claim.linkedProcurementKind
      ? (await loadLinkedProcurementsForClaims(this.prisma, [claim.id])).get(claim.id) ?? []
      : [];
    const procurementActor = claim.generalProcurementId || claim.linkedProcurementKind === "general"
      ? await generalRequestActor(
          this.prisma,
          this.visibility ?? new ProjectVisibilityService(this.prisma),
          actorUserId,
          claim.projectId
        )
      : null;
    const canReadProcurementPayment =
      claim.status !== "draft" &&
      (Boolean(claim.generalProcurementId) || claim.linkedProcurementKind === "general") &&
      procurementActor && (
      procurementActor.globalRoleKeys.some((role) => [
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "comprehensive_director",
        "comprehensive_staff",
        "finance_staff",
        "finance_accountant",
        "finance_director"
      ].includes(role)) ||
      procurementActor.projectRoleKeys.some((role) => [
        "project_manager",
        "comprehensive_director",
        "comprehensive_staff",
        "finance_staff",
        "finance_accountant",
        "finance_director"
      ].includes(role))
    );
    const canReadLinkedSpotOrGeneralStakeholder =
      claim.status !== "draft" &&
      (
        (claim.linkedProcurementKind === "spot_material" &&
          (roles.some((role) =>
            ["material_director", "material_staff", "comprehensive_director", "comprehensive_staff"].includes(role)
          ) ||
            linkedProcurements.some(
              (lp) => lp.applicantUserId === actorUserId || lp.handlerUserId === actorUserId
            ))) ||
        (claim.linkedProcurementKind === "general" &&
          linkedProcurements.some((lp) => lp.applicantUserId === actorUserId))
      );
    const canComprehensiveProxy = claim.linkedProcurementKind
      ? await hasComprehensiveProxyRole(this.prisma, actorUserId, claim.projectId)
      : false;
    const isSuperAdmin = await isActiveSuperAdmin(this.prisma, actorUserId);
    const existingDetailAccess = isOwner || (isSuperAdmin && claim.status !== "draft") || duties.length > 0 || canReadExistingExpenseEvidence || canReadByOversightRole || Boolean(canReadProcurementPayment) || canReadLinkedSpotOrGeneralStakeholder;
    if (!existingDetailAccess && !(claim.status !== "draft" && await this.approvalProgress?.canViewBusiness("expense_claim", claim.id, actorUserId))) throw new NotFoundException("费用申请不存在或当前账号无权读取");
    const canEditReturnedDraft = claim.handledByUserId === actorUserId && isEditableExpenseDraft(claim);
    const canPayClaim = ["reimbursement", "incidental_expense"].includes(claim.claimType) &&
      ["approved_pending_payment", "partially_paid"].includes(claim.status);
    const canDisburseLoan = claim.claimType === "loan" &&
      ["approved_pending_disbursement", "partially_disbursed"].includes(claim.status) &&
      claim.requestedAmountCents > claim.fundedAmountCents;
    const effectiveLoanChannel: LoanFundingChannel =
      claim.loanFundingChannel === "public_cash" ? "public_cash" : "company";
    const cashAccount = (canPayClaim || claim.claimType === "loan" || (claim.claimType === "reimbursement" && claim.status === "paid")) &&
      roles.includes("comprehensive_director") &&
      this.prisma.registeredFundAccount?.findUnique
      ? await this.prisma.registeredFundAccount.findUnique({
          where: { scopeKey: "public_cash" },
          select: { publicCashCustody: { select: { currentCustodianId: true } } }
        })
      : null;
    const isPublicCashCustodian = cashAccount?.publicCashCustody?.currentCustodianId === actorUserId;
    const canRecordPublicCashPayment = Boolean(canPayClaim && isPublicCashCustodian);
    const needsPublicCashCustodianSetup = Boolean(
      (canPayClaim || canDisburseLoan) &&
      roles.includes("comprehensive_director") &&
      !isPublicCashCustodian &&
      !cashAccount?.publicCashCustody?.currentCustodianId
    );
    const cashCostImpacts = canRecordPublicCashPayment && claim.projectId
      ? await this.prisma.operatingImpactEntry.findMany({
          where: {
            projectId: claim.projectId, impactKind: "confirmed_cost", direction: "increase", numericProtocolVersion: { in: [1, 2] },
            fact: { sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE, sourceBusinessId: claim.id,
              projectId: claim.projectId, entryKind: "original", status: "confirmed", evidenceLevel: "A",
              isBeforeOperatingLedgerEffectiveDate: false, adjustments: { none: { status: "confirmed" } } }
          },
          select: { id: true, description: true, amountCents: true, amountYuan: true, sourceImpactKey: true, impactSnapshot: true,
            expensePublicCashCostLinks: { select: { amountCents: true } } },
          orderBy: [{ sourceImpactKey: "asc" }, { id: "asc" }]
        })
      : [];
    const cashCostAllocationOptions = cashCostImpacts.flatMap(impact => {
      const available = expenseCashCostBudgetCents(impact) - impact.expensePublicCashCostLinks.reduce((sum, link) => sum + link.amountCents, 0n);
      if (available <= 0n) return [];
      const lineNumber = /^confirmed_cost:(\d+)$/u.exec(impact.sourceImpactKey)?.[1];
      const purpose = impact.impactSnapshot && typeof impact.impactSnapshot === "object" && !Array.isArray(impact.impactSnapshot)
        && typeof impact.impactSnapshot.purpose === "string" ? impact.impactSnapshot.purpose : null;
      return [{
        costImpactId: impact.id, lineNumber, description: purpose ?? impact.description, availableAmountCents: available.toString()
      }];
    });
    const [project, lines, attachments, paymentSubjectCompanyEntities, paymentExecutions, finalPaymentPdf] = await Promise.all([
      claim.projectId
        ? this.prisma.project.findUnique({ where: { id: claim.projectId }, select: { id: true, code: true, name: true } })
        : Promise.resolve(null),
      this.prisma.expenseClaimLine.findMany({
        where: { expenseClaimId: claim.id },
        orderBy: { sortOrder: "asc" },
        select: { id: true, sortOrder: true, expenseCategory: true, occurredOn: true, purpose: true, quantity: true, receiptCount: true, amountCents: true, amountYuan: true, evidenceType: true, noEvidenceReason: true, remark: true }
      }),
      (this.prisma as unknown as {
        expenseClaimAttachment?: {
          findMany(args: {
            where: { expenseClaimId: string };
            orderBy: Array<{ createdAt: "asc" } | { id: "asc" }>;
            select: Record<string, true>;
          }): Promise<Array<{
            id: string; fileId: string; category: string; expenseCategory: string | null; stage: string;
            attachedByUserId: string; frozenAt: Date | null; removedAt: Date | null; createdAt: Date;
          }>>;
        };
      }).expenseClaimAttachment?.findMany({
        where: { expenseClaimId: claim.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, fileId: true, category: true, expenseCategory: true, stage: true,
          attachedByUserId: true, frozenAt: true, removedAt: true, createdAt: true
        }
      }) ?? Promise.resolve([]),
      (canAdjustPaymentSubject || canEditReturnedDraft)
        ? this.prisma.companyEntity.findMany({
          where: canAdjustPaymentSubject && !canEditReturnedDraft
            ? { isActive: true, dataStatus: "complete" }
            : { isActive: true },
          select: { id: true, name: true },
          orderBy: { createdAt: "asc" }
        })
        : Promise.resolve([]),
      (claim.claimType === "reimbursement" || claim.claimType === "incidental_expense")
        ? this.prisma.expenseClaimPaymentExecution.findMany({
          where: { expenseClaimId: claim.id },
          select: {
            id: true, amountCents: true, paidAt: true, paymentMethod: true, voucherFileId: true,
            paymentBatchId: true,
            paymentBatch: {
              select: {
                id: true, code: true, voucherFileId: true, scopeKey: true,
                totalAmountCents: true, claimCount: true, paidAt: true
              }
            },
            recordedByUserId: true, note: true, createdAt: true,
            status: true, reversedAt: true, reversedByUserId: true, reversalReason: true, reversalRegistrationId: true,
            registeredOperationalPayment: {
              select: {
                id: true, accountId: true, registrationId: true,
                actualPayerCompanyId: true, actualPayerName: true, originalDebtorCompanyId: true,
                openingTreatment: true, openingReason: true, openingEvidence: true,
                registration: { select: { version: true } }
              }
            }
          },
          orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }]
        })
        : Promise.resolve([]),
      ((claim.claimType === "reimbursement" && claim.status === "paid") ||
        (claim.claimType === "loan" && claim.status === "disbursed"))
        ? this.prisma.pdfDocument.findFirst({
            where: {
              businessType: "expense_claim",
              businessId: claim.id,
              templateKey: claim.claimType === "reimbursement" ? "expense_claim_final_payment_a5" : "expense_claim_loan_final_disbursement_a5"
            },
            select: { id: true, fileId: true, createdAt: true }
          })
        : Promise.resolve(null)
    ]);
    const attachmentFileIds = attachments.map((attachment) => attachment.fileId);
    const paymentExecutionIds = paymentExecutions.map((execution) => execution.id);
    const paymentRefunds = paymentExecutionIds.length
      ? await this.prisma.paymentExecutionRefund.findMany({
        where: {
          executionType: "expense_claim_payment_execution",
          expenseClaimPaymentExecutionId: { in: paymentExecutionIds }
        },
        select: {
          id: true, expenseClaimPaymentExecutionId: true, amountCents: true, receivedAt: true,
          reason: true, evidenceReference: true, accountId: true, recordedByUserId: true, createdAt: true
        },
        orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }]
      })
      : [];
    const refundedCents = paymentRefunds.reduce((total, refund) => total + refund.amountCents, 0n);
    const paymentBatchIds = [...new Set(
      paymentExecutions
        .map((execution) => execution.paymentBatchId)
        .filter((batchId): batchId is string => Boolean(batchId))
    )];
    const batchGlobalReaderRoles: readonly RoleKey[] = [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_accountant",
      "finance_staff",
      "comprehensive_director"
    ];
    const hasGlobalBatchRead =
      claim.applicantUserId === actorUserId ||
      (roleScopes
        ? roleScopes.globalRoleKeys.some((role) => batchGlobalReaderRoles.includes(role))
        : roles.some((role) => batchGlobalReaderRoles.includes(role)));
    const batchSiblingExecutions = paymentBatchIds.length
      ? await this.prisma.expenseClaimPaymentExecution.findMany({
          where: { paymentBatchId: { in: paymentBatchIds }, status: "confirmed" },
          select: {
            paymentBatchId: true,
            expenseClaimId: true,
            amountCents: true
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }]
        })
      : [];
    const siblingClaimIds = [...new Set(batchSiblingExecutions.map((sibling) => sibling.expenseClaimId))];
    const siblingClaimRows = siblingClaimIds.length
      ? await this.prisma.expenseClaim.findMany({
          where: { id: { in: siblingClaimIds } },
          select: { id: true, code: true, projectId: true, applicantUserId: true, approvalInstanceId: true }
        })
      : [];
    const siblingClaimById = new Map(siblingClaimRows.map((row) => [row.id, row]));
    const actorManagedProjectIds = new Set<string>();
    const actorBatchApprovalInstanceIds = new Set<string>();
    if (paymentBatchIds.length > 0 && !hasGlobalBatchRead) {
      const siblingProjectIds = [
        ...new Set(siblingClaimRows.map((row) => row.projectId).filter((pid): pid is string => Boolean(pid)))
      ];
      if (siblingProjectIds.length > 0 && typeof this.prisma.userPosition?.findMany === "function") {
        const pmPositions = await this.prisma.position.findMany({
          where: { key: "project_manager" },
          select: { id: true }
        });
        const pmPosIds = pmPositions.map((p) => p.id);
        if (pmPosIds.length > 0) {
          const pmAssignments = await this.prisma.userPosition.findMany({
            where: {
              userId: actorUserId,
              positionId: { in: pmPosIds },
              projectId: { in: siblingProjectIds }
            },
            select: { projectId: true }
          });
          for (const assignment of pmAssignments) {
            if (assignment.projectId) actorManagedProjectIds.add(assignment.projectId);
          }
        }
      }
      if (claim.projectId && roles.includes("project_manager")) {
        actorManagedProjectIds.add(claim.projectId);
      }
      const siblingApprovalIds = [
        ...new Set(siblingClaimRows.map((row) => row.approvalInstanceId).filter((aid): aid is string => Boolean(aid)))
      ];
      if (siblingApprovalIds.length > 0) {
        if (typeof this.prisma.approvalActionLog?.findMany === "function") {
          const acted = await this.prisma.approvalActionLog.findMany({
            where: {
              approvalInstanceId: { in: siblingApprovalIds },
              actorUserId,
              action: { in: ["approve", "reject_previous", "return_to_previous", "return_to_applicant"] }
            },
            select: { approvalInstanceId: true }
          });
          for (const row of acted) actorBatchApprovalInstanceIds.add(row.approvalInstanceId);
        }
        if (!isGlobalSuperAdmin && typeof this.prisma.approvalInstance?.findMany === "function") {
          const batchInstances = await this.prisma.approvalInstance.findMany({
            where: { id: { in: siblingApprovalIds } },
            select: { id: true, frozenNodes: true }
          });
          for (const inst of batchInstances) {
            const instNodes = Array.isArray(inst.frozenNodes)
              ? (inst.frozenNodes as unknown as ExpenseClaimApprovalNode[])
              : [];
            if (instNodes.some((node) => frozenCandidateUserIds(node).includes(actorUserId))) {
              actorBatchApprovalInstanceIds.add(inst.id);
            }
          }
        }
      }
    }
    const batchRecorderByBatchId = new Map<string, string>();
    for (const execution of paymentExecutions) {
      if (execution.paymentBatchId) {
        batchRecorderByBatchId.set(execution.paymentBatchId, execution.recordedByUserId);
      }
    }
    const canReadBatchVoucherByBatchId = new Map<string, boolean>();
    const batchConfirmedTotalsByBatchId = new Map<string, { claimCount: number; totalAmountCents: bigint }>();
    const siblingClaimsByBatchId = new Map<string, Array<{ id: string; code: string; projectId: string | null; amountCents: string }>>();
    for (const batchId of paymentBatchIds) {
      const isBatchRecorder = batchRecorderByBatchId.get(batchId) === actorUserId;
      const batchSiblings = batchSiblingExecutions.filter((s) => s.paymentBatchId === batchId);
      batchConfirmedTotalsByBatchId.set(batchId, {
        claimCount: batchSiblings.length,
        totalAmountCents: batchSiblings.reduce((sum, s) => sum + s.amountCents, 0n)
      });
      const inAnyBatchApproval = batchSiblings.some((s) => {
        const sc = siblingClaimById.get(s.expenseClaimId);
        return Boolean(sc?.approvalInstanceId && actorBatchApprovalInstanceIds.has(sc.approvalInstanceId));
      });
      const inAnyBatchProject = batchSiblings.some((s) => {
        const sc = siblingClaimById.get(s.expenseClaimId);
        return Boolean(sc?.projectId && actorManagedProjectIds.has(sc.projectId));
      });
      const canReadVoucher = hasGlobalBatchRead || isBatchRecorder || inAnyBatchApproval || inAnyBatchProject;
      canReadBatchVoucherByBatchId.set(batchId, canReadVoucher);

      const visibleSiblings: Array<{ id: string; code: string; projectId: string | null; amountCents: string }> = [];
      for (const sibling of batchSiblings) {
        const siblingClaim = siblingClaimById.get(sibling.expenseClaimId);
        const canSeeSibling =
          hasGlobalBatchRead ||
          isBatchRecorder ||
          sibling.expenseClaimId === claim.id ||
          siblingClaim?.applicantUserId === actorUserId ||
          Boolean(siblingClaim?.projectId && actorManagedProjectIds.has(siblingClaim.projectId)) ||
          Boolean(siblingClaim?.approvalInstanceId && actorBatchApprovalInstanceIds.has(siblingClaim.approvalInstanceId));
        if (!canSeeSibling) continue;
        visibleSiblings.push({
          id: sibling.expenseClaimId,
          code: siblingClaim?.code ?? "",
          projectId: siblingClaim?.projectId ?? null,
          amountCents: moneyCentsToApi(sibling.amountCents)
        });
      }
      siblingClaimsByBatchId.set(batchId, visibleSiblings);
    }
    const paymentAccountIds = [...new Set(
      paymentExecutions
        .map((execution) => (execution.registeredOperationalPayment as { accountId?: string } | null)?.accountId)
        .filter((aid): aid is string => Boolean(aid))
    )];
    const paymentAccountRegs =
      claim.claimType === "reimbursement" &&
      paymentAccountIds.length > 0 &&
      typeof (this.prisma as { fundAccountBalanceRegistration?: { findMany?: unknown } }).fundAccountBalanceRegistration?.findMany === "function"
        ? await this.prisma.fundAccountBalanceRegistration.findMany({
            where: { accountId: { in: paymentAccountIds }, status: { in: ["confirmed", "pending_review"] } },
            select: { id: true, accountId: true, version: true, kind: true, status: true }
          })
        : [];
    const latestConfirmedRegByPaymentAccountId = new Map<string, { id: string; version: number }>();
    const maxCorrectionVersionByPaymentAccountId = new Map<string, number>();
    const pendingReviewPaymentAccountIds = new Set<string>();
    for (const reg of paymentAccountRegs) {
      if (reg.status === "pending_review") {
        pendingReviewPaymentAccountIds.add(reg.accountId);
        continue;
      }
      if (reg.status === "confirmed") {
        const prev = latestConfirmedRegByPaymentAccountId.get(reg.accountId);
        if (!prev || reg.version > prev.version) {
          latestConfirmedRegByPaymentAccountId.set(reg.accountId, { id: reg.id, version: reg.version });
        }
        if (reg.kind === "correction") {
          const prevMax = maxCorrectionVersionByPaymentAccountId.get(reg.accountId) ?? 0;
          if (reg.version > prevMax) {
            maxCorrectionVersionByPaymentAccountId.set(reg.accountId, reg.version);
          }
        }
      }
    }
    const refundedExecutionIds = new Set(
      paymentRefunds
        .map((refund) => refund.expenseClaimPaymentExecutionId)
        .filter((id): id is string => Boolean(id))
    );
    const actorIsGlobalFinanceDirector = roleScopes
      ? roleScopes.globalRoleKeys.includes("finance_director")
      : roles.includes("finance_director");
    const actorIsGlobalComprehensiveCustodian = Boolean(
      isPublicCashCustodian &&
      (roleScopes ? roleScopes.globalRoleKeys.includes("comprehensive_director") : roles.includes("comprehensive_director"))
    );
    const evaluatedPaymentExecutions = paymentExecutions.map(({ registeredOperationalPayment, paymentBatch, ...execution }) => {
      const canReadBatchVoucher = paymentBatch
        ? Boolean(canReadBatchVoucherByBatchId.get(paymentBatch.id))
        : true;
      const execStatus = (execution as { status?: string }).status ?? "confirmed";
      const execReversedAt = (execution as { reversedAt?: Date | null }).reversedAt ?? null;
      const execReversalReason = (execution as { reversalReason?: string | null }).reversalReason ?? null;
      const opAny = registeredOperationalPayment as {
        id: string;
        accountId?: string;
        registrationId?: string | null;
        actualPayerCompanyId: string | null;
        actualPayerName: string;
        originalDebtorCompanyId: string | null;
        openingTreatment: string;
        openingReason: string | null;
        openingEvidence: string | null;
        registration?: { version?: number } | null;
      } | null;
      const isPublicCashExec = Boolean(opAny && opAny.actualPayerCompanyId === null);
      const hasRoleForReverse =
        claim.claimType === "reimbursement" &&
        (isPublicCashExec ? actorIsGlobalComprehensiveCustodian : actorIsGlobalFinanceDirector);
      const isClaimClosedShort =
        ((claim as { closedShortAt?: Date | null }).closedShortAt ?? null) !== null ||
        ((claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n) > 0n;
      let reverseBlockedReason: string | null = null;
      if (execStatus === "confirmed" && hasRoleForReverse) {
        if (isClaimClosedShort) {
          reverseBlockedReason = "该费用报销单已按实结清并作废剩余额度，禁止再冲销实付记录";
        } else if (refundedExecutionIds.has(execution.id)) {
          reverseBlockedReason = "该笔实付已存在生效退款记录，禁止直接冲销";
        } else if (opAny && opAny.openingTreatment !== "included_in_opening" && opAny.accountId) {
          if (pendingReviewPaymentAccountIds.has(opAny.accountId)) {
            reverseBlockedReason = "该资金账户存在待复核余额核对更正，暂不可冲销";
          } else {
            const originVersion = opAny.registration?.version ?? null;
            const maxCorr = maxCorrectionVersionByPaymentAccountId.get(opAny.accountId) ?? null;
            if (originVersion !== null && maxCorr !== null && maxCorr > originVersion) {
              reverseBlockedReason = "该笔实付之后账户已完成新的余额核对更正，禁止直接冲销";
            }
          }
        }
      }
      const canReverse = execStatus === "confirmed" && hasRoleForReverse && !reverseBlockedReason;
      return {
        ...execution,
        status: execStatus as "confirmed" | "reversed",
        reversedAt: execReversedAt ? execReversedAt.toISOString() : null,
        reversalReason: execReversalReason,
        canReverse,
        reverseBlockedReason,
        currentAccountRegistrationId: opAny?.accountId
          ? (latestConfirmedRegByPaymentAccountId.get(opAny.accountId)?.id ?? null)
          : null,
        effectiveVoucherFileId: paymentBatch
          ? (canReadBatchVoucher ? paymentBatch.voucherFileId : null)
          : execution.voucherFileId ?? null,
        amountCents: moneyCentsToApi(execution.amountCents),
        ...(paymentBatch ? (() => {
          const confirmedBatchSummary = batchConfirmedTotalsByBatchId.get(paymentBatch.id);
          const useLiveConfirmedTotals =
            confirmedBatchSummary !== undefined &&
            (confirmedBatchSummary.claimCount > 0 || execStatus === "reversed");
          const effectiveBatchTotalCents = useLiveConfirmedTotals
            ? confirmedBatchSummary.totalAmountCents
            : paymentBatch.totalAmountCents;
          const effectiveBatchClaimCount = useLiveConfirmedTotals
            ? confirmedBatchSummary.claimCount
            : paymentBatch.claimCount;
          return {
            paymentBatch: {
              id: paymentBatch.id,
              code: paymentBatch.code,
              voucherFileId: canReadBatchVoucher ? paymentBatch.voucherFileId : null,
              paymentChannel: paymentBatch.scopeKey === "public_cash" ? "public_cash" : "company_account",
              totalAmountCents: canReadBatchVoucher ? moneyCentsToApi(effectiveBatchTotalCents) : null,
              claimCount: effectiveBatchClaimCount,
              paidAt: paymentBatch.paidAt,
              siblingClaims: siblingClaimsByBatchId.get(paymentBatch.id) ?? []
            }
          };
        })() : {}),
        ...(registeredOperationalPayment ? {
          registeredFunding: {
            actualPayerCompanyId: registeredOperationalPayment.actualPayerCompanyId,
            ...(registeredOperationalPayment.actualPayerCompanyId === null ? { actualPayerKind: "public_cash" as const } : {}),
            actualPayerName: registeredOperationalPayment.actualPayerName,
            originalDebtorCompanyId: registeredOperationalPayment.originalDebtorCompanyId,
            openingTreatment: registeredOperationalPayment.openingTreatment,
            openingReason: registeredOperationalPayment.openingReason,
            openingEvidence: registeredOperationalPayment.openingEvidence,
            relationshipEntryId: registeredOperationalPayment.actualPayerCompanyId !== null &&
              registeredOperationalPayment.originalDebtorCompanyId !== null &&
              registeredOperationalPayment.actualPayerCompanyId !== registeredOperationalPayment.originalDebtorCompanyId
              ? registeredOperationalPayment.id
              : null
          }
        } : {})
      };
    });
    const canReversePaymentExecution = evaluatedPaymentExecutions.some((exec) => exec.canReverse);
    const paymentCapacity = projectClaimPaymentCapacity({
      payableCents: claim.companyPayableAmountCents,
      fundedCents: claim.fundedAmountCents,
      refundedCents
    });
    const attachmentUploaderIds = [...new Set(attachments.map((attachment) => attachment.attachedByUserId))];
    const [files, attachmentUploaders] = await Promise.all([
      attachmentFileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: attachmentFileIds } },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true, storageStatus: true }
          })
        : Promise.resolve([]),
      attachmentUploaderIds.length
        ? this.prisma.user.findMany({ where: { id: { in: attachmentUploaderIds } }, select: { id: true, name: true } })
        : Promise.resolve([])
    ]);
    const fileById = new Map(files.map((file) => [file.id, file]));
    const uploaderNameById = new Map(attachmentUploaders.map((user) => [user.id, user.name]));
    const loanBorrower = existingDetailAccess && claim.claimType === "loan"
      ? tryBuildEmployeeLoanBorrowerKey({
          userId: claim.applicantUserId,
          externalName: claim.applicantNameSnapshot
        })
      : null;
    const loanAccount = loanBorrower
      ? (await this.prisma.employeeProjectLoanAccount.findUnique({
          where: {
            borrowerKey_scopeKey: {
              borrowerKey: loanBorrower.borrowerKey,
              scopeKey: claim.projectId ? `project:${claim.projectId}` : "general"
            }
          },
          select: { id: true, fundedAmountCents: true, offsetAmountCents: true, repaidAmountCents: true, reservedOffsetAmountCents: true, balanceAmountCents: true }
        })) ?? (!claim.projectId && claim.companyEntityId
          ? await this.prisma.employeeProjectLoanAccount.findUnique({
              where: {
                borrowerKey_scopeKey: {
                  borrowerKey: loanBorrower.borrowerKey,
                  scopeKey: `company:${claim.companyEntityId}`
                }
              },
              select: { id: true, fundedAmountCents: true, offsetAmountCents: true, repaidAmountCents: true, reservedOffsetAmountCents: true, balanceAmountCents: true }
            })
          : null)
      : null;
    const [loanDisbursements, loanRepayments] = claim.claimType === "loan"
      ? await Promise.all([
        this.prisma.employeeProjectLoanEntry.findMany({
          where: { ...(loanAccount ? { loanAccountId: loanAccount.id } : {}), sourceExpenseClaimId: claim.id, entryType: "disbursement" },
          select: { id: true, amountCents: true, occurredAt: true, paymentMethod: true, voucherFileId: true, fundingChannel: true, fundAccountId: true, fundRegistrationId: true, note: true },
          orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }]
        }),
        loanAccount ? this.prisma.employeeLoanRepayment.findMany({
          where: { loanAccountId: loanAccount.id },
          select: { id: true, amountCents: true, repaidAt: true, paymentMethod: true, voucherFileId: true, status: true, fundingChannel: true, fundAccountId: true, fundRegistrationId: true, reversalFundRegistrationId: true, recordedByUserId: true, confirmedByUserId: true, confirmedAt: true, confirmationNote: true, reversedAt: true, reversedByUserId: true, reversalReason: true, createdAt: true },
          orderBy: [{ repaidAt: "desc" }, { createdAt: "desc" }]
        }) : Promise.resolve([])
      ])
      : [[], []];
    const loanFundAccountIds = [...new Set([
      ...loanDisbursements.flatMap((entry) => entry.fundAccountId ? [entry.fundAccountId] : []),
      ...loanRepayments.flatMap((repayment) => repayment.fundAccountId ? [repayment.fundAccountId] : [])
    ])];
    const loanActorIds = [...new Set([
      ...(claim.loanFundingChannelAdjustedByUserId ? [claim.loanFundingChannelAdjustedByUserId] : []),
      ...loanRepayments.flatMap((repayment) => [
        repayment.recordedByUserId,
        ...(repayment.confirmedByUserId ? [repayment.confirmedByUserId] : []),
        ...(repayment.reversedByUserId ? [repayment.reversedByUserId] : [])
      ])
    ])];
    const [loanFundAccounts, loanActors] = await Promise.all([
      loanFundAccountIds.length && this.prisma.registeredFundAccount?.findMany
        ? this.prisma.registeredFundAccount.findMany({
            where: { id: { in: loanFundAccountIds } },
            select: { id: true, kind: true, company: { select: { name: true } } }
          })
        : Promise.resolve([]),
      loanActorIds.length && this.prisma.user?.findMany
        ? this.prisma.user.findMany({
            where: { id: { in: loanActorIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);
    const loanFundAccountNameById = new Map(
      loanFundAccounts.map((account) => [
        account.id,
        account.kind === "public_cash" ? "公共现金" : account.company?.name ?? "公司账户"
      ])
    );
    const loanActorNameById = new Map(loanActors.map((user) => [user.id, user.name]));
    const loanAvailableToRepayCents = loanAccount
      ? loanAccount.balanceAmountCents - loanAccount.reservedOffsetAmountCents
      : 0n;
    const sourcePurchase = null;
    const isReturnedOrRejectedForAbandon =
      isReturnedExpenseDraft(claim) ||
      claim.status === "rejected" ||
      (claim.status === "draft" && Boolean(claim.submittedAt) && !claim.approvalInstanceId);
    const canAbandonReturnedDraft =
      !claim.approvedAt &&
      !claim.voidedAt &&
      claim.fundedAmountCents === 0n &&
      claim.loanOffsetAmountCents === 0n &&
      ((isReturnedOrRejectedForAbandon &&
        (claim.handledByUserId === actorUserId || claim.applicantUserId === actorUserId || isSuperAdmin)) ||
        (isSuperAdmin && claim.status === "draft" && claim.handledByUserId !== actorUserId));
    const latestRejection =
      claim.status === "draft" || claim.status === "rejected" || claim.status === "voided"
        ? (await loadLatestApprovalRejections(this.prisma, "expense_claim", [claim.id])).get(claim.id) ?? null
        : null;
    const costBearingCompanyName = claim.costBearingCompanyEntityId
      ? (await this.prisma.companyEntity.findUnique({ where: { id: claim.costBearingCompanyEntityId }, select: { name: true } }))?.name ?? null
      : null;
    const paymentSubjectKind = normalizedExpensePaymentSubjectKind(claim);
    const resolvedPaymentSubjectName = expensePaymentSubjectDisplayName(claim);
    const roundHasApprovedAction =
      usesScopeProtocol && instance
        ? await hasAnyApprovedActionInRound(this.prisma, instance)
        : false;
    const draftOptions = await this.readClaimDraftOptions(this.prisma, claim.id);
    const { companyEntityId, voidedAt, ...displayClaim } = claim;
    return {
      ...displayClaim,
      allowGeneralLoanOffset: draftOptions.allowGeneralLoanOffset,
      closeProcurementOnApprove: draftOptions.closeProcurementOnApprove,
      paymentSubject: claim.claimType === "loan" ? claim.paymentSubject : paymentSubjectKind,
      paymentSubjectNameSnapshot: claim.claimType === "loan" ? claim.paymentSubjectNameSnapshot : resolvedPaymentSubjectName,
      loanFundingChannelAdjustedByName: claim.loanFundingChannelAdjustedByUserId
        ? loanActorNameById.get(claim.loanFundingChannelAdjustedByUserId) ?? null
        : null,
      abandonedAt: voidedAt?.toISOString() ?? null,
      latestRejection,
      costBearingCompanyName,
      cashCostAllocationOptions,
      bearingCompanyOptions: canEditReturnedDraft && claim.projectId && !claim.generalProcurementId && !claim.spotProcurementId && !claim.linkedProcurementKind && claim.claimType !== "loan"
        ? await expenseBearingCompanyOptions(this.prisma, [claim.projectId]) : [],
      canEditReturnedDraft,
      canAbandonReturnedDraft,
      canWithdrawApproval: usesScopeProtocol && canConsiderIdentity && !voidedAt && !claim.approvedAt &&
        claim.fundedAmountCents === 0n && !roundHasApprovedAction &&
        canActorWithdrawExpenseClaim(claim, instance, actorUserId),
      returnedDraftEntryDefinition: canEditReturnedDraft && claim.claimType === "reimbursement" ? REIMBURSEMENT_ENTRY_DEFINITION : null,
      sourcePurchase,
      ...((claim.claimType === "reimbursement" || claim.claimType === "incidental_expense") ? {
        originalDebtorCompanyId: claim.costBearingCompanySpecified
          ? resolveExpenseClaimDebtorCompanyId(claim)
          : (claim.companyEntityNameSnapshot?.trim() ? companyEntityId : null)
      } : {}),
      canDeleteDraft:
        claim.status === "draft" &&
        !claim.submittedAt &&
        claim.handledByUserId === actorUserId &&
        (!claim.linkedProcurementKind ||
          claim.applicantUserId === actorUserId ||
          canComprehensiveProxy),
      linkedProcurementKind: claim.linkedProcurementKind ?? null,
      linkedProcurementCount: linkedProcurements.length,
      linkedProcurements,
      generalProcurement: claim.generalProcurementId
        ? await this.prisma.generalProcurement.findUnique({
            where: { id: claim.generalProcurementId },
            select: { id: true, code: true, scope: true, reason: true }
          })
        : claim.linkedProcurementKind === "general" && linkedProcurements.length === 1
          ? {
              id: linkedProcurements[0].procurementId,
              code: linkedProcurements[0].code,
              scope: linkedProcurements[0].scope,
              reason: linkedProcurements[0].reason
            }
          : null,
      spotProcurement: claim.spotProcurementId
        ? await this.prisma.spotProcurement.findUnique({
            where: { id: claim.spotProcurementId },
            select: { id: true, code: true, projectId: true }
          })
        : claim.linkedProcurementKind === "spot_material" && linkedProcurements.length === 1
          ? {
              id: linkedProcurements[0].procurementId,
              code: linkedProcurements[0].code,
              projectId: linkedProcurements[0].projectId ?? claim.projectId!
            }
          : null,
      project,
      entrySnapshots: await this.prisma.expenseClaimEntrySnapshot.findMany({ where: { expenseClaimId: claim.id }, orderBy: [{ frozenAt: "asc" }, { id: "asc" }] }),
      requestedAmountCents: moneyCentsToApi(claim.requestedAmountCents),
      requestedAmountYuan: claim.requestedAmountYuan?.toFixed(4) ?? formatMoneyCentsAsPlainYuan(claim.requestedAmountCents),
      numericProtocolVersion: claim.requestedAmountYuan == null ? 1 : 2,
      loanOffsetAmountCents: moneyCentsToApi(claim.loanOffsetAmountCents),
      companyPayableAmountCents: moneyCentsToApi(claim.companyPayableAmountCents),
      fundedAmountCents: moneyCentsToApi(claim.fundedAmountCents),
      voidedRemainingAmountCents: moneyCentsToApi(
        (claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n
      ),
      closedShortAt: (claim as { closedShortAt?: Date | null }).closedShortAt?.toISOString() ?? null,
      closedShortReason: (claim as { closedShortReason?: string | null }).closedShortReason ?? null,
      approval: currentNode ? {
        currentNodeName: currentNode.name,
        canReview,
        requiresSelfReviewConfirmation:
          canReview &&
          (instance?.applicantUserId === actorUserId ||
            (claim.applicantUserId !== null && claim.applicantUserId === actorUserId)),
        ...(reviewBlockedReason ? { reviewBlockedReason } : {}),
        ...(usesScopeProtocol ? { approvalInstanceId: instance?.id } : {}),
        ...(parallel ? { actionableDuties: duties } : {})
      } : null,
      attachmentPermissions: { canAppendEvidence: canAppendExpenseEvidence },
      paymentSubjectPermissions: { canAdjust: canAdjustPaymentSubject },
      paymentSubjectCompanyEntities,
      fundsPermissions: {
        canRecordPayment: canPayClaim && resolveCompanyExecutionCapability(roles).canExecute,
        canRecordPublicCashPayment,
        canVoidRemaining: (() => {
          const alreadyVoided =
            ((claim as { closedShortAt?: Date | null }).closedShortAt ?? null) !== null;
          if (alreadyVoided || isSuperAdmin) return false;
          if (claim.claimType === "loan") {
            const loanRem = claim.requestedAmountCents - claim.fundedAmountCents;
            if (!canDisburseLoan || loanRem <= 0n) return false;
            return effectiveLoanChannel === "public_cash"
              ? isPublicCashCustodian || roles.includes("finance_director")
              : roles.includes("finance_staff") || roles.includes("finance_director");
          }
          if (!canPayClaim || paymentCapacity.remainingPayableCents <= 0n) return false;
          if (paymentSubjectKind === "public_cash") {
            return canRecordPublicCashPayment || roles.includes("finance_director");
          }
          if (paymentSubjectKind === "company") {
            return roles.includes("finance_staff") || roles.includes("finance_director");
          }
          return (
            roles.includes("finance_staff") ||
            roles.includes("finance_director") ||
            canRecordPublicCashPayment
          );
        })(),
        needsPublicCashCustodianSetup,
        paymentExecutionMode: canPayClaim
          ? (resolveCompanyExecutionCapability(roles).executionMode ?? (canRecordPublicCashPayment ? "public_cash_custodian" : null))
          : null,
        requiresDirectorProxyReasonForPayment:
          canPayClaim && resolveCompanyExecutionCapability(roles).requiresDirectorProxyReason,
        canRecordReimbursementPayment:
          claim.claimType === "reimbursement" &&
          ["approved_pending_payment", "partially_paid"].includes(claim.status) &&
          resolveCompanyExecutionCapability(roles).canExecute,
        canGenerateFinalPaymentPdf:
          claim.claimType === "reimbursement" &&
          claim.status === "paid" &&
          (roles.includes("finance_staff") ||
            roles.includes("finance_director") ||
            (isPublicCashCustodian &&
              paymentExecutions.some(
                (execution) => execution.registeredOperationalPayment?.actualPayerCompanyId === null
              ))),
        canGenerateLoanFinalDisbursementPdf: claim.claimType === "loan" && claim.status === "disbursed" && (
          effectiveLoanChannel === "public_cash"
            ? isPublicCashCustodian
            : (roles.includes("finance_staff") || roles.includes("finance_director"))
        ),
        canAdjustLoanFundingChannel: canDisburseLoan && LOAN_FUNDING_CHANNEL_ADJUSTMENT_ROLES.some((role) => roles.includes(role)),
        canRecordLoanDisbursement:
          canDisburseLoan &&
          effectiveLoanChannel === "company" &&
          resolveCompanyExecutionCapability(roles).canExecute,
        loanDisbursementExecutionMode: canDisburseLoan
          ? effectiveLoanChannel === "public_cash"
            ? (isPublicCashCustodian ? "public_cash_custodian" : null)
            : resolveCompanyExecutionCapability(roles).executionMode
          : null,
        requiresDirectorProxyReasonForLoanDisbursement:
          canDisburseLoan &&
          effectiveLoanChannel === "company" &&
          resolveCompanyExecutionCapability(roles).requiresDirectorProxyReason,
        canRecordLoanPublicCashDisbursement: canDisburseLoan && effectiveLoanChannel === "public_cash" && isPublicCashCustodian,
        canRecordLoanRepayment:
          claim.claimType === "loan" &&
          ["partially_disbursed", "disbursed"].includes(claim.status) &&
          loanAvailableToRepayCents > 0n &&
          (roles.includes("finance_staff") || roles.includes("finance_director")),
        canRecordLoanPublicCashRepayment:
          claim.claimType === "loan" &&
          ["partially_disbursed", "disbursed"].includes(claim.status) &&
          loanAvailableToRepayCents > 0n &&
          isPublicCashCustodian,
        canConfirmLoanRepayment: false,
        canReverseLoanRepayment:
          claim.claimType === "loan" &&
          ["partially_disbursed", "disbursed"].includes(claim.status) &&
          roles.includes("finance_director") &&
          loanRepayments.some((repayment) => repayment.status === "confirmed"),
        canReversePaymentExecution,
        canRecordRefund: claim.claimType === "incidental_expense" &&
          ["partially_paid", "paid"].includes(claim.status) &&
          paymentCapacity.netPaidCents > 0n &&
          ["finance_staff", "finance_director", "comprehensive_director"].some((role) => roles.includes(role as RoleKey)),
        canCorrectAmount: claim.claimType === "incidental_expense" &&
          ["approved_pending_payment", "partially_paid", "paid"].includes(claim.status) &&
          roles.includes("finance_director")
      },
      paymentCapacity: {
        payableCents: moneyCentsToApi(paymentCapacity.payableCents),
        fundedAmountCents: moneyCentsToApi(paymentCapacity.fundedCents),
        refundedCents: moneyCentsToApi(paymentCapacity.refundedCents),
        netPaidCents: moneyCentsToApi(paymentCapacity.netPaidCents),
        remainingPayableCents: moneyCentsToApi(paymentCapacity.remainingPayableCents),
        overpaidCents: moneyCentsToApi(paymentCapacity.overpaidCents),
        status: paymentCapacity.status,
        costConfirmed: claim.status !== "draft" && claim.companyPayableAmountCents > 0n
      },
      paymentRefunds: paymentRefunds.map((refund) => ({
        ...refund,
        amountCents: moneyCentsToApi(refund.amountCents)
      })),
      paymentExecutions: evaluatedPaymentExecutions,
      loanAccount: loanAccount && {
        ...loanAccount,
        fundedAmountCents: moneyCentsToApi(loanAccount.fundedAmountCents),
        offsetAmountCents: moneyCentsToApi(loanAccount.offsetAmountCents),
        repaidAmountCents: moneyCentsToApi(loanAccount.repaidAmountCents),
        reservedOffsetAmountCents: moneyCentsToApi(loanAccount.reservedOffsetAmountCents),
        balanceAmountCents: moneyCentsToApi(loanAccount.balanceAmountCents),
        availableToRepayCents: moneyCentsToApi(loanAvailableToRepayCents)
      },
      loanDisbursements: loanDisbursements.map((entry) => ({
        ...entry,
        amountCents: moneyCentsToApi(entry.amountCents),
        ...(entry.fundAccountId ? { fundAccountName: loanFundAccountNameById.get(entry.fundAccountId) ?? null } : {})
      })),
      loanRepayments: loanRepayments.map((repayment) => ({
        ...repayment,
        amountCents: moneyCentsToApi(repayment.amountCents),
        ...(repayment.fundAccountId ? { fundAccountName: loanFundAccountNameById.get(repayment.fundAccountId) ?? null } : {}),
        ...(repayment.recordedByUserId ? { recordedByName: loanActorNameById.get(repayment.recordedByUserId) ?? null } : {}),
        ...(repayment.confirmedByUserId ? { confirmedByName: loanActorNameById.get(repayment.confirmedByUserId) ?? null } : {}),
        ...(repayment.reversedByUserId ? { reversedByName: loanActorNameById.get(repayment.reversedByUserId) ?? null } : {})
      })),
      finalPaymentPdf,
      lines: lines.map((line) => ({ ...line, amountCents: moneyCentsToApi(line.amountCents), amountYuan: line.amountYuan?.toFixed(4) ?? formatMoneyCentsAsPlainYuan(line.amountCents) })),
      attachments: attachments.map((attachment) => {
        const file = fileById.get(attachment.fileId);
        return {
          ...attachment,
          stage: attachment.stage === "appended" ? "post_submit_append" : attachment.stage,
          fileName: file?.originalName ?? "文件信息不可用",
          mimeType: file?.mimeType ?? "application/octet-stream",
          sizeBytes: file?.sizeBytes ?? 0,
          fileStatus: file?.storageStatus ?? "missing",
          attachedByName: uploaderNameById.get(attachment.attachedByUserId) ?? "未知用户"
        };
      })
    };
  }

  async getActionCapability(claimId: string, actorUserId: string, paymentScope?: "public_cash") {
    const detail = await this.getMine(claimId, actorUserId);
    const availableActions: string[] = [];
    const isHandler = detail.handledByUserId === actorUserId;
    if (detail.canDeleteDraft) availableActions.push("delete_expense_claim_draft");
    if (detail.canAbandonReturnedDraft) availableActions.push("abandon_expense_claim");
    if (detail.canEditReturnedDraft) availableActions.push("edit_returned_expense_claim");
    if (detail.canWithdrawApproval) availableActions.push("withdraw_expense_claim");

    const detailAttachments = detail.attachments ?? [];
    const activeAppendedAttachments = !["draft", "rejected", "voided"].includes(detail.status)
      ? detailAttachments.filter(
          (attachment) => !attachment.removedAt && attachment.stage === "post_submit_append"
        )
      : [];
    const needsFinanceDirectorCheck = activeAppendedAttachments.some(
      (attachment) => attachment.attachedByUserId !== actorUserId
    );
    const isFinanceDirectorForAppendRemoval = needsFinanceDirectorCheck
      ? (await this.loadRoleKeys(this.prisma, actorUserId, detail.projectId ?? undefined)).includes(
          "finance_director"
        )
      : false;
    const removableAttachmentIds =
      detail.status === "draft" && isHandler
        ? detailAttachments
            .filter(
              (attachment) =>
                !attachment.removedAt &&
                attachment.stage !== "approval_frozen" &&
                attachment.stage !== "post_submit_append"
            )
            .map((attachment) => attachment.id)
        : activeAppendedAttachments
            .filter(
              (attachment) =>
                attachment.attachedByUserId === actorUserId || isFinanceDirectorForAppendRemoval
            )
            .map((attachment) => attachment.id);

    if (detail.status === "draft" && isHandler) {
      availableActions.push("submit_expense_claim", "attach_expense_claim_attachment");
    }
    if (removableAttachmentIds.length > 0) {
      availableActions.push("remove_expense_claim_attachment");
    }
    if (detail.approval?.canReview) {
      availableActions.push("review_expense_claim");
    }
    if (detail.attachmentPermissions.canAppendEvidence) {
      availableActions.push("append_expense_claim_attachment");
    }
    if (detail.paymentSubjectPermissions.canAdjust) {
      availableActions.push("adjust_expense_claim_payment_subject");
    }
    if (detail.fundsPermissions.canAdjustLoanFundingChannel) {
      availableActions.push("adjust_expense_claim_loan_funding_channel");
    }
    if (paymentScope === "public_cash"
      ? detail.fundsPermissions.canRecordPublicCashPayment
      : detail.fundsPermissions.canRecordPayment) {
      availableActions.push("record_expense_claim_payment");
    }
    if (detail.fundsPermissions.canRecordPublicCashPayment) {
      availableActions.push("record_expense_claim_public_cash_payment");
    }
    if (detail.fundsPermissions.canGenerateFinalPaymentPdf) {
      availableActions.push("generate_expense_claim_final_payment_pdf");
    }
    if (paymentScope === "public_cash"
      ? detail.fundsPermissions.canRecordLoanPublicCashDisbursement
      : detail.fundsPermissions.canRecordLoanDisbursement) {
      availableActions.push("record_expense_claim_loan_disbursement");
    }
    if (detail.fundsPermissions.canRecordLoanPublicCashDisbursement) {
      availableActions.push("record_expense_claim_loan_public_cash_disbursement");
    }
    if (detail.fundsPermissions.canGenerateLoanFinalDisbursementPdf) {
      availableActions.push("generate_expense_claim_loan_final_disbursement_pdf");
    }
    if (paymentScope === "public_cash"
      ? detail.fundsPermissions.canRecordLoanPublicCashRepayment
      : detail.fundsPermissions.canRecordLoanRepayment) {
      availableActions.push("record_expense_claim_loan_repayment");
    }
    if (detail.fundsPermissions.canRecordLoanPublicCashRepayment) {
      availableActions.push("record_expense_claim_loan_public_cash_repayment");
    }
    if (detail.fundsPermissions.canVoidRemaining) {
      availableActions.push("void_expense_claim_remaining");
    }
    return {
      claimId: detail.id,
      availableActions,
      removableAttachmentIds
    };
  }

  async getRepaymentActionCapability(
    claimId: string,
    repaymentId: string,
    actorUserId: string
  ) {
    const detail = await this.getMine(claimId, actorUserId);
    const repayment = detail.loanRepayments.find(
      (candidate) => candidate.id === repaymentId
    );
    if (!repayment || !detail.loanAccount) {
      throw new NotFoundException("员工还款记录不存在或不属于当前借款账户");
    }
    const availableActions: string[] = [];
    if (repayment.status === "confirmed" && detail.fundsPermissions.canReverseLoanRepayment) {
      availableActions.push("reverse_expense_claim_loan_repayment");
    }

    return { claimId: detail.id, repaymentId: repayment.id, availableActions };
  }

  async assertActionAvailable(
    claimId: string,
    actorUserId: string,
    action: string,
    paymentScope?: "public_cash"
  ) {
    const capability = await this.getActionCapability(claimId, actorUserId, paymentScope);
    if (!capability.availableActions.includes(action)) {
      throw new ForbiddenException("当前费用申请不允许执行该文件上传动作");
    }
  }

  async adjustPaymentSubject(claimId: string, actorUserId: string, input: AdjustExpenseClaimPaymentSubjectDto) {
    const paymentSubjectKind: "company" | "public_cash" | "pending" = input.paymentSubjectKind ?? "company";
    const companyEntityId = paymentSubjectKind === "company" ? requiredText(input.companyEntityId, "实际付款主体不能为空") : null;
    const costBearingScope = input.costBearingScope ?? "keep";
    const reason = requiredText(input.reason, "调整原因不能为空");
    let notificationQueued = false;
    const result = await translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
      const claims = await tx.$queryRaw<Array<{
        id: string; code: string; claimType: string; status: string; projectId: string | null;
        requestedAmountCents: bigint; companyPayableAmountCents: bigint; fundedAmountCents: bigint; voidedAt: Date | null;
        companyEntityId: string | null; costBearingCompanySpecified: boolean; costBearingCompanyEntityId: string | null;
        paymentSubject: string | null; paymentSubjectCompanyEntityId: string | null; paymentSubjectNameSnapshot: string | null;
      }>>(Prisma.sql`SELECT "id", "code", "claimType", "status", "projectId", "requestedAmountCents", "companyPayableAmountCents", "fundedAmountCents", "voidedAt", "companyEntityId", "costBearingCompanySpecified", "costBearingCompanyEntityId", "paymentSubject", "paymentSubjectCompanyEntityId", "paymentSubjectNameSnapshot" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      if (!["reimbursement", "incidental_expense"].includes(claim.claimType) || claim.status !== "approved_pending_payment" || claim.fundedAmountCents > 0n) {
        throw new BadRequestException("仅已批待付款且尚未实付的费用申请可以调整实际付款主体");
      }
      if (paymentSubjectKind === "pending" && !claim.projectId) {
        throw new BadRequestException("非项目（公司日常）费用请明确付款公司或公共现金");
      }
      if (costBearingScope === "project" && !claim.projectId) {
        throw new BadRequestException("只有关联项目的费用申请可将成本归属调整为归属本项目");
      }
      const roles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
      const adjustedByRoleKey = PAYMENT_SUBJECT_ADJUSTMENT_ROLES.find((role) => roles.includes(role));
      if (!adjustedByRoleKey) throw new ForbiddenException("当前岗位无权调整实际付款主体");
      let company: { id: string; name: string } | null = null;
      if (paymentSubjectKind === "company" && companyEntityId) {
        await lockMasterDataRow(tx, "CompanyEntity", companyEntityId, "share");
        company = await tx.companyEntity.findFirst({
          where: { id: companyEntityId, isActive: true, dataStatus: "complete" },
          select: { id: true, name: true }
        });
        if (!company) throw new NotFoundException("实际付款主体不存在、未完成资料或已停用");
      }
      const previousKind = normalizedExpensePaymentSubjectKind(claim);
      const nextName =
        paymentSubjectKind === "public_cash"
          ? EXPENSE_PUBLIC_CASH_LABEL
          : paymentSubjectKind === "pending"
            ? EXPENSE_PENDING_PAYER_LABEL
            : company!.name;
      const nextCompanyId = company?.id ?? null;
      const paymentSubjectChanged =
        paymentSubjectKind !== previousKind || nextCompanyId !== claim.paymentSubjectCompanyEntityId;
      const costBearingChanged =
        costBearingScope === "project" &&
        (!claim.costBearingCompanySpecified || claim.costBearingCompanyEntityId !== null);
      if (!paymentSubjectChanged && !costBearingChanged) {
        throw new BadRequestException("实际付款主体和成本归属均未发生变化，无需调整");
      }
      const adjustedAt = new Date();
      const updated = await tx.expenseClaim.update({
        where: { id: claim.id },
        data: {
          paymentSubject: paymentSubjectKind,
          paymentSubjectCompanyEntityId: nextCompanyId,
          paymentSubjectNameSnapshot: nextName,
          ...(costBearingScope === "project"
            ? { costBearingCompanySpecified: true, costBearingCompanyEntityId: null }
            : {}),
          paymentSubjectAdjustmentReason: reason,
          paymentSubjectAdjustedAt: adjustedAt,
          paymentSubjectAdjustedByUserId: actorUserId,
          paymentSubjectAdjustedByRoleKey: adjustedByRoleKey
        },
        select: {
          id: true, paymentSubject: true, paymentSubjectCompanyEntityId: true, paymentSubjectNameSnapshot: true,
          costBearingCompanySpecified: true, costBearingCompanyEntityId: true,
          paymentSubjectAdjustmentReason: true, paymentSubjectAdjustedAt: true,
          paymentSubjectAdjustedByUserId: true, paymentSubjectAdjustedByRoleKey: true
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.payment_subject.adjust",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: {
          previousPaymentSubject: previousKind,
          previousCompanyEntityId: claim.paymentSubjectCompanyEntityId,
          previousCompanyEntityName: claim.paymentSubjectNameSnapshot,
          paymentSubject: paymentSubjectKind,
          companyEntityId: nextCompanyId,
          companyEntityName: nextName,
          costBearingScope,
          previousCostBearingCompanySpecified: claim.costBearingCompanySpecified,
          previousCostBearingCompanyEntityId: claim.costBearingCompanyEntityId,
          reason,
          adjustedByRoleKey
        }
      });
      if (paymentSubjectChanged && this.fundingNotifications) {
        notificationQueued = await this.fundingNotifications.queue(
          tx,
          {
            id: claim.id,
            code: claim.code,
            claimType: claim.claimType,
            status: claim.status,
            projectId: claim.projectId,
            paymentSubject: paymentSubjectKind,
            requestedAmountCents: claim.requestedAmountCents,
            companyPayableAmountCents: claim.companyPayableAmountCents,
            fundedAmountCents: claim.fundedAmountCents,
            voidedAt: claim.voidedAt
          },
          actorUserId
        );
      }
        return updated;
      }),
      "费用申请付款主体遇到参与公司并发变化，请刷新后重试"
    );
    if (notificationQueued) void this.fundingNotifications?.afterCommit();
    return result;
  }

  async adjustLoanFundingChannel(
    claimId: string,
    actorUserId: string,
    input: AdjustLoanFundingChannelDto
  ) {
    const nextChannel = input.fundingChannel;
    if (nextChannel !== "public_cash" && nextChannel !== "company") {
      throw new BadRequestException("放款渠道只能选择「现金」或「公司」");
    }
    const reason = requiredText(input.reason, "变更放款渠道必须填写原因");
    let notificationQueued = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const claims = await tx.$queryRaw<Array<{
        id: string;
        code: string;
        claimType: string;
        status: string;
        projectId: string | null;
        requestedAmountCents: bigint;
        companyPayableAmountCents: bigint;
        fundedAmountCents: bigint;
        loanFundingChannel: string | null;
        voidedAt: Date | null;
      }>>(Prisma.sql`SELECT "id", "code", "claimType", "status", "projectId", "requestedAmountCents", "companyPayableAmountCents", "fundedAmountCents", "loanFundingChannel", "voidedAt" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = claims[0];
      if (!claim) throw new NotFoundException("暂支备用金申请不存在");
      if (claim.claimType !== "loan") {
        throw new BadRequestException("只有暂支备用金/借款申请可以变更放款渠道");
      }
      if (!["approved_pending_disbursement", "partially_disbursed"].includes(claim.status) || claim.requestedAmountCents <= claim.fundedAmountCents) {
        throw new BadRequestException("仅审批通过后、尚未全部放款的暂支单可以变更放款渠道");
      }
      const roles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
      const adjustedByRoleKey = LOAN_FUNDING_CHANNEL_ADJUSTMENT_ROLES.find((role) => roles.includes(role));
      if (!adjustedByRoleKey) {
        throw new ForbiddenException("只有财务主管或综合部主管可以留痕变更放款渠道");
      }
      const currentChannel: LoanFundingChannel =
        claim.loanFundingChannel === "public_cash" ? "public_cash" : "company";
      if (currentChannel === nextChannel) {
        throw new BadRequestException("放款渠道未发生变化，无需变更");
      }
      const adjustedAt = new Date();
      const updated = await tx.expenseClaim.update({
        where: { id: claim.id },
        data: {
          loanFundingChannel: nextChannel,
          loanFundingChannelAdjustmentReason: reason,
          loanFundingChannelAdjustedAt: adjustedAt,
          loanFundingChannelAdjustedByUserId: actorUserId,
          loanFundingChannelAdjustedByRoleKey: adjustedByRoleKey
        },
        select: {
          id: true,
          code: true,
          claimType: true,
          status: true,
          projectId: true,
          requestedAmountCents: true,
          companyPayableAmountCents: true,
          fundedAmountCents: true,
          voidedAt: true,
          loanFundingChannel: true,
          loanFundingChannelAdjustmentReason: true,
          loanFundingChannelAdjustedAt: true,
          loanFundingChannelAdjustedByUserId: true,
          loanFundingChannelAdjustedByRoleKey: true
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.loan_funding_channel.adjust",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: {
          previousFundingChannel: currentChannel,
          fundingChannel: nextChannel,
          reason,
          adjustedByRoleKey
        }
      });
      if (this.fundingNotifications) {
        notificationQueued = await this.fundingNotifications.queue(tx, updated, actorUserId);
      }
      return {
        id: updated.id,
        loanFundingChannel: updated.loanFundingChannel,
        loanFundingChannelAdjustmentReason: updated.loanFundingChannelAdjustmentReason,
        loanFundingChannelAdjustedAt: updated.loanFundingChannelAdjustedAt,
        loanFundingChannelAdjustedByUserId: updated.loanFundingChannelAdjustedByUserId,
        loanFundingChannelAdjustedByRoleKey: updated.loanFundingChannelAdjustedByRoleKey
      };
    });
    if (notificationQueued) void this.fundingNotifications?.afterCommit();
    return result;
  }

  async attachAttachment(claimId: string, actorUserId: string, input: AttachExpenseClaimAttachmentDto) {
    if (!this.files) throw new ServiceUnavailableException("费用附件服务暂不可用，请稍后重试");
    const fileId = requiredText(input.fileId, "请选择费用附件");
    return this.prisma.$transaction(async (tx) => {
      const claims = await tx.$queryRaw<Array<{ id: string; claimType: string; status: string; handledByUserId: string }>>(
        Prisma.sql`SELECT "id", "claimType", "status", "handledByUserId" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`
      );
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      if (claim.status !== "draft") throw new BadRequestException("费用申请提交后不能替换已冻结附件");
      if (claim.handledByUserId !== actorUserId) throw new ForbiddenException("只有经办人可以维护草稿费用附件");
      const file = await this.files!.assertFileHasNoBusinessBinding(tx, fileId);
      if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("费用附件必须由当前经办人本人上传");
      const attachment = await (tx as unknown as {
        expenseClaimAttachment: {
          create(args: { data: Record<string, unknown> }): Promise<{ id: string; fileId: string; category: string; expenseCategory: string | null; stage: string; createdAt: Date }>;
        };
      }).expenseClaimAttachment.create({
        data: {
          expenseClaimId: claim.id,
          fileId,
          category: input.category,
          expenseCategory: optionalText(input.expenseCategory),
          stage: "draft",
          attachedByUserId: actorUserId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.attachment.attach",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: { attachmentId: attachment.id, fileId, category: input.category, expenseCategory: optionalText(input.expenseCategory) }
      });
      return attachment;
    });
  }

  async appendAttachment(claimId: string, actorUserId: string, input: AttachExpenseClaimAttachmentDto) {
    if (!this.files) throw new ServiceUnavailableException("费用附件服务暂不可用，请稍后重试");
    const fileId = requiredText(input.fileId, "请选择费用附件");
    return this.prisma.$transaction(async (tx) => {
      const claims = await tx.$queryRaw<Array<{ id: string; claimType: string; status: string; projectId: string | null; applicantUserId: string | null; handledByUserId: string; requestedAmountCents: bigint; voidedAt?: Date | null }>>(
        Prisma.sql`SELECT "id", "claimType", "status", "projectId", "applicantUserId", "handledByUserId", "requestedAmountCents", "voidedAt" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`
      );
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      if (
        ["draft", "rejected", "voided", "withdrawn", "abandoned"].includes(claim.status) ||
        claim.voidedAt != null ||
        (claim.status === "offset_completed" && claim.requestedAmountCents !== 0n)
      ) {
        throw new BadRequestException("当前费用申请不允许追加资料");
      }
      const roleKeys = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
      const canAppend =
        claim.handledByUserId === actorUserId ||
        claim.applicantUserId === actorUserId ||
        roleKeys.some((role) => ["comprehensive_director", "finance_staff", "finance_accountant", "finance_director"].includes(role));
      if (!canAppend) throw new ForbiddenException("当前账号无权追加费用资料");
      const file = await this.files!.assertFileHasNoBusinessBinding(tx, fileId);
      if (file.uploadedByUserId !== actorUserId) throw new ForbiddenException("费用附件必须由追加人本人上传");
      const attachment = await (tx as unknown as {
        expenseClaimAttachment: {
          create(args: { data: Record<string, unknown> }): Promise<{ id: string; fileId: string; category: string; expenseCategory: string | null; stage: string; createdAt: Date }>;
        };
      }).expenseClaimAttachment.create({
        data: {
          expenseClaimId: claim.id,
          fileId,
          category: input.category,
          expenseCategory: optionalText(input.expenseCategory),
          stage: "appended",
          attachedByUserId: actorUserId
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.attachment.append",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: { attachmentId: attachment.id, fileId, category: input.category, expenseCategory: optionalText(input.expenseCategory), status: claim.status }
      });
      return { ...attachment, stage: "post_submit_append" };
    });
  }

  async removeAttachment(claimId: string, attachmentId: string, actorUserId: string, input: RemoveExpenseClaimAttachmentDto) {
    return this.prisma.$transaction(async (tx) => {
      const claims = await tx.$queryRaw<Array<{ id: string; claimType: string; status: string; projectId: string | null; handledByUserId: string }>>(
        Prisma.sql`SELECT "id", "claimType", "status", "projectId", "handledByUserId" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`
      );
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      const attachments = await (tx as unknown as {
        expenseClaimAttachment: {
          findFirst(args: {
            where: { id: string; expenseClaimId: string; removedAt: null };
            select: { id: true; fileId: true; stage: true; attachedByUserId: true };
          }): Promise<{ id: string; fileId: string; stage: string; attachedByUserId: string } | null>;
          update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<{ id: string; removedAt: Date | null }>;
        };
      }).expenseClaimAttachment;
      if (claim.status === "draft") {
        if (claim.handledByUserId !== actorUserId) {
          throw new ForbiddenException("只有经办人可以维护草稿费用附件");
        }
        const attachment = await attachments.findFirst({
          where: { id: attachmentId, expenseClaimId: claim.id, removedAt: null },
          select: { id: true, fileId: true, stage: true, attachedByUserId: true }
        });
        if (!attachment) throw new NotFoundException("费用附件不存在或已经移除");
        if (attachment.stage && attachment.stage !== "draft") {
          throw new BadRequestException("费用申请提交后不能移除已冻结附件");
        }
        const removed = await attachments.update({
          where: { id: attachment.id },
          data: { removedAt: new Date(), removedByUserId: actorUserId, removalReason: optionalText(input.reason) }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.attachment.remove",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: { attachmentId: attachment.id, fileId: attachment.fileId, stage: attachment.stage ?? "draft", reason: optionalText(input.reason) }
        });
        return removed;
      }

      const attachment = await attachments.findFirst({
        where: { id: attachmentId, expenseClaimId: claim.id, removedAt: null },
        select: { id: true, fileId: true, stage: true, attachedByUserId: true }
      });
      if (!attachment) throw new NotFoundException("费用附件不存在或已经移除");
      if (attachment.stage !== "appended") {
        throw new BadRequestException("费用申请提交后不能移除已冻结附件");
      }
      if (["rejected", "voided", "withdrawn", "abandoned"].includes(claim.status)) {
        throw new BadRequestException("当前费用申请状态不允许移除审后追加附件");
      }
      if (attachment.attachedByUserId !== actorUserId) {
        const roleKeys = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
        if (!roleKeys.includes("finance_director")) {
          throw new ForbiddenException("只有原追加人或财务主管可以移除审后追加的费用附件");
        }
      }

      const removed = await attachments.update({
        where: { id: attachment.id },
        data: { removedAt: new Date(), removedByUserId: actorUserId, removalReason: optionalText(input.reason) }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.attachment.remove",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: { attachmentId: attachment.id, fileId: attachment.fileId, stage: attachment.stage, reason: optionalText(input.reason) }
      });
      return removed;
    });
  }

  async deleteUnsubmittedDraft(claimId: string, actorUserId: string, expectedUpdatedAt: string) {
    return this.prisma.$transaction(async (tx) => {
      const [source, preLinks] = await Promise.all([
        tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: { generalProcurementId: true, spotProcurementId: true, linkedProcurementKind: true }
        }),
        readActiveProcurementLinksForClaim(tx, claimId)
      ]);
      const preGpIds = [
        ...new Set([
          ...(source?.generalProcurementId ? [source.generalProcurementId] : []),
          ...preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      const preSpIds = [
        ...new Set([
          ...(source?.spotProcurementId ? [source.spotProcurementId] : []),
          ...preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      if (preGpIds.length) await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
      if (preSpIds.length) await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
      if (!claim) throw new NotFoundException("费用草稿不存在或已删除");
      await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      if (claim.handledByUserId !== actorUserId) throw new ForbiddenException("只有经办人可以删除费用草稿");
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
      if (claim.linkedProcurementKind) {
        if (claim.applicantUserId !== actorUserId) {
          const isProxyAllowed = await hasComprehensiveProxyRole(tx, actorUserId, claim.projectId);
          if (!isProxyAllowed) {
            throw new ForbiddenException("代填采购合并报销草稿只能由具备综合部权限的经办人删除");
          }
        }
      } else if (claim.generalProcurementId) {
        if (claim.claimType === "reimbursement") {
          if (claim.applicantUserId !== actorUserId) {
            const isProxyAllowed = await hasComprehensiveProxyRole(tx, actorUserId, claim.projectId);
            if (!isProxyAllowed) {
              throw new ForbiddenException("关联综合采购的员工垫付报销草稿只能由垫付人本人或具备综合部权限的代填人删除");
            }
          }
        } else {
          const gp = await tx.generalProcurement.findUnique({
            where: { id: claim.generalProcurementId },
            select: { applicantUserId: true }
          });
          const roles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
          const canDeleteGpPayment =
            gp?.applicantUserId === actorUserId ||
            roles.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role));
          if (!canDeleteGpPayment) {
            throw new ForbiddenException("只有综合部（综合主管/综合员）或原综合采购发起人可以删除该付款草稿");
          }
        }
      }
      const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
        SELECT public.jg_delete_unsubmitted_expense_claim(${claimId}, ${actorUserId}, (${new Date(expectedUpdatedAt)}::timestamptz AT TIME ZONE 'UTC')) AS deleted
      `);
      if (!result?.deleted) throw new ConflictException("只能删除从未提交审批的草稿；内容或状态已变化，请刷新后重试");
      return { id: claimId, deleted: true };
    });
  }

  async abandonReturnedClaim(
    claimId: string,
    actorUserId: string,
    input: { expectedUpdatedAt: string; reason: string }
  ) {
    const reason = requiredText(input.reason, "请填写放弃申请的原因");
    return this.prisma.$transaction(async (tx) => {
      const [source, preLinks] = await Promise.all([
        tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: { generalProcurementId: true, spotProcurementId: true, linkedProcurementKind: true }
        }),
        readActiveProcurementLinksForClaim(tx, claimId)
      ]);
      const preGpIds = [
        ...new Set([
          ...(source?.generalProcurementId ? [source.generalProcurementId] : []),
          ...preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      const preSpIds = [
        ...new Set([
          ...(source?.spotProcurementId ? [source.spotProcurementId] : []),
          ...preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      if (preGpIds.length) await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
      if (preSpIds.length) await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
      if (!claim) throw new NotFoundException("费用申请不存在");
      await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (!actor?.isActive) throw new ForbiddenException("当前账号不存在或已停用");
      const isSuperAdmin = await isActiveSuperAdmin(tx, actorUserId);
      const isOwner = claim.handledByUserId === actorUserId || claim.applicantUserId === actorUserId;
      if (!isOwner && !isSuperAdmin) {
        throw new ForbiddenException("只有发起人、经办人或系统管理员可以放弃已退回的费用申请");
      }
      if (claim.status === "voided" && claim.voidedAt) {
        return { id: claim.id, status: "voided", voidedAt: claim.voidedAt.toISOString(), alreadyEnded: true };
      }
      const expectedDate = new Date(input.expectedUpdatedAt);
      if (Number.isNaN(expectedDate.getTime()) || claim.updatedAt.getTime() !== expectedDate.getTime()) {
        throw new ConflictException("费用申请已更新，请刷新后重试");
      }
      if (claim.approvedAt || claim.fundedAmountCents !== 0n || claim.loanOffsetAmountCents !== 0n) {
        throw new ConflictException("费用申请已审批通过或已发生资金记录，不可放弃");
      }
      const isReturnedOrRejected =
        isReturnedExpenseDraft(claim) ||
        claim.status === "rejected" ||
        (claim.status === "draft" && Boolean(claim.submittedAt) && !claim.approvalInstanceId);
      if (!isReturnedOrRejected) {
        if (claim.status === "draft" && !claim.submittedAt) {
          if (!isSuperAdmin) {
            throw new ConflictException("未提交审批的草稿请直接使用「删除草稿」");
          }
        } else {
          throw new ConflictException("当前费用申请状态不允许放弃，仅退回修改或已驳回单据可放弃");
        }
      }
      const [executionCount, loanEntryCount] = await Promise.all([
        typeof tx.expenseClaimPaymentExecution?.count === "function"
          ? tx.expenseClaimPaymentExecution.count({ where: { expenseClaimId: claim.id } })
          : Promise.resolve(0),
        typeof tx.employeeProjectLoanEntry?.count === "function"
          ? tx.employeeProjectLoanEntry.count({ where: { sourceExpenseClaimId: claim.id } })
          : Promise.resolve(0)
      ]);
      if (executionCount > 0 || loanEntryCount > 0) {
        throw new ConflictException("费用申请已关联资金执行记录，不可放弃");
      }
      await this.releaseLoanOffsetReservations(tx, claim.id, actorUserId, `放弃申请：${reason}`);
      const now = new Date();
      await releaseActiveProcurementLinksInTransaction(tx, {
        claimId: claim.id,
        actorUserId,
        reason: "claim_voided"
      });
      const updated = await tx.expenseClaim.update({
        where: { id: claim.id },
        data: {
          status: "voided",
          voidedAt: now,
          voidedByUserId: actorUserId,
          voidReason: reason,
          approvalInstanceId: null
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.application.abandon",
        businessType: claim.claimType === "incidental_expense" ? "incidental_expense" : "expense_claim",
        businessId: claim.id,
        metadata: {
          code: claim.code,
          claimType: claim.claimType,
          fromStatus: claim.status,
          reason,
          bySuperAdmin: isSuperAdmin && !isOwner
        }
      });
      return { id: updated.id, status: updated.status, voidedAt: now.toISOString(), alreadyEnded: false };
    });
  }

  async withdrawApproval(claimId: string, actorUserId: string, expectedRoundId: string, reason?: string) {
    const normalizedReason = typeof reason === "string" && reason.trim() ? reason.trim() : null;
    return this.prisma.$transaction(async (tx) => {
      const [source, preLinks] = await Promise.all([
        tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: { generalProcurementId: true, spotProcurementId: true, linkedProcurementKind: true }
        }),
        readActiveProcurementLinksForClaim(tx, claimId)
      ]);
      const preGpIds = [
        ...new Set([
          ...(source?.generalProcurementId ? [source.generalProcurementId] : []),
          ...preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      const preSpIds = [
        ...new Set([
          ...(source?.spotProcurementId ? [source.spotProcurementId] : []),
          ...preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      if (preGpIds.length) await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
      if (preSpIds.length) await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ExpenseClaim" WHERE id = ${claimId} FOR UPDATE`);
      const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
      if (!claim) throw new NotFoundException("费用申请不存在");
      const activeLinks = await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      const isDirectClaimOwner =
        claim.handledByUserId === actorUserId ||
        (claim.applicantUserId != null && claim.applicantUserId === actorUserId);
      let preLockedRounds: Array<{ id: string; currentNodeIndex: number; frozenNodes: unknown; applicantUserId: string }> | null = null;
      if (!isDirectClaimOwner) {
        preLockedRounds = await this.lockActiveExpenseRounds(tx, claimId);
        const matchedRound = preLockedRounds[0];
        if (!matchedRound || matchedRound.applicantUserId !== actorUserId) {
          throw new ForbiddenException("只有原经办提交人或实际报销人/借款人可以撤回费用审批");
        }
      }
      await this.assertActiveExpenseActor(tx, actorUserId);
      if (claim.status !== "approval_pending" || claim.approvedAt || claim.voidedAt || claim.fundedAmountCents !== 0n ||
          !supportsExpenseParallelApproval(claim) || claim.approvalInstanceId !== expectedRoundId) {
        throw new ConflictException("费用审批已结束或轮次已变化，不能撤回");
      }
      const [round, extra] = preLockedRounds ?? await this.lockActiveExpenseRounds(tx, claimId);
      if (!round || extra || round.id !== expectedRoundId ||
          (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) {
        throw new ConflictException("费用审批已结束或轮次已变化，不能撤回");
      }
      if (!canActorWithdrawExpenseClaim(claim, round, actorUserId)) {
        throw new ForbiddenException("只有原经办提交人或实际报销人/借款人可以撤回费用审批");
      }
      if (await hasAnyApprovedActionInRound(tx, round)) {
        throw new ConflictException("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
      }
      const draftOptions = await this.readClaimDraftOptions(tx, claimId);
      const releasedAmountCents = await this.reopenExpenseDraft(
        tx,
        claimId,
        round.id,
        actorUserId,
        "withdrawn",
        normalizedReason ? `撤回费用审批：${normalizedReason}` : "撤回费用审批"
      );
      const releasedProcurementIds = activeLinks
        .map((link) => link.generalProcurementId ?? link.spotProcurementId)
        .filter((id): id is string => Boolean(id));
      const hadLinkedProcurements = activeLinks.length > 0 || claim.linkedProcurementKind != null;
      if (activeLinks.length > 0) {
        await releaseActiveProcurementLinksInTransaction(tx, {
          claimId,
          actorUserId,
          reason: "withdrawn"
        });
      }
      if (hadLinkedProcurements) {
        await tx.expenseClaim.update({
          where: { id: claimId },
          data: { linkedProcurementKind: null }
        });
      }
      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: round.id,
          action: "withdraw",
          actorUserId,
          ...(normalizedReason ? { comment: normalizedReason } : {})
        }
      });
      const shouldResetCloseProcurementOption = hadLinkedProcurements || draftOptions.closeProcurementOnApprove;
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.approval.withdraw",
        businessType: "expense_claim",
        businessId: claimId,
        metadata: {
          approvalInstanceId: round.id,
          releasedAmountCents: releasedAmountCents.toString(),
          ...(normalizedReason ? { reason: normalizedReason } : {}),
          ...(claim.handledByUserId !== actorUserId ? { withdrawnByApplicant: true } : {}),
          ...(hadLinkedProcurements
            ? {
                releasedProcurementKind: claim.linkedProcurementKind ?? activeLinks[0]?.procurementKind ?? null,
                releasedProcurementIds,
                releasedProcurementLinkCount: activeLinks.length
              }
            : {}),
          ...(shouldResetCloseProcurementOption
            ? {
                allowGeneralLoanOffset: draftOptions.allowGeneralLoanOffset,
                closeProcurementOnApprove: false
              }
            : {})
        }
      });
      return { id: claimId, status: "draft" };
    });
  }

  async editReturnedDraft(claimId: string, actorUserId: string, input: EditReturnedExpenseClaimDto) {
    const reason = requiredText(input.reason, "事由不能为空");
    const hasLinkPatch = hasProcurementLinkPatch(input);
    const hasNonEmptyLinkValues = Boolean(
      input.generalProcurementId?.trim() ||
        input.spotProcurementId?.trim() ||
        (input.generalProcurementIds ?? []).some(
          (id) => typeof id === "string" && id.trim().length > 0
        ) ||
        (input.spotProcurementIds ?? []).some(
          (id) => typeof id === "string" && id.trim().length > 0
        )
    );
    return this.prisma.$transaction(async (tx) => {
      const [source, preLinks] = await Promise.all([
        tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: {
            claimType: true,
            projectId: true,
            generalProcurementId: true,
            spotProcurementId: true,
            linkedProcurementKind: true,
            actualPurchaseBatchId: true
          }
        }),
        readActiveProcurementLinksForClaim(tx, claimId)
      ]);
      const preNextClaimType = input.claimType ?? source?.claimType;
      if (hasLinkPatch && preNextClaimType && preNextClaimType !== "reimbursement" && hasNonEmptyLinkValues) {
        throw new BadRequestException("只有费用报销可以关联采购申请");
      }
      const prePatchedLinks =
        hasLinkPatch && preNextClaimType === "reimbursement"
          ? normalizeProcurementLinkInput({
              claimType: preNextClaimType,
              ...input
            })
          : null;
      const preTargetProjectId =
        input.projectId !== undefined ? (input.projectId?.trim() || null) : (source?.projectId ?? null);
      if (preTargetProjectId && input.projectId !== undefined) {
        await lockMasterDataRow(tx, "Project", preTargetProjectId, "share");
      }
      if (input.companyEntityId?.trim()) {
        await lockMasterDataRow(tx, "CompanyEntity", input.companyEntityId.trim(), "share");
      }
      const preGpIds = [
        ...new Set([
          ...(source?.generalProcurementId ? [source.generalProcurementId] : []),
          ...preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v)),
          ...(prePatchedLinks?.kind === "general" ? prePatchedLinks.ids : [])
        ])
      ];
      const preSpIds = [
        ...new Set([
          ...(source?.spotProcurementId ? [source.spotProcurementId] : []),
          ...preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v)),
          ...(prePatchedLinks?.kind === "spot_material" ? prePatchedLinks.ids : [])
        ])
      ];
      if (preGpIds.length) await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
      if (preSpIds.length) await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "ExpenseClaim" WHERE id = ${claimId} FOR UPDATE`);
      const claim = await tx.expenseClaim.findUnique({ where: { id: claimId } });
      if (!claim) throw new NotFoundException("费用申请不存在");
      const currentActiveLinks = await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      if (claim.handledByUserId !== actorUserId) throw new ForbiddenException("只有原经办人可以修改退回的费用申请");
      await this.assertActiveExpenseActor(tx, actorUserId);
      if (!isEditableExpenseDraft(claim) || claim.updatedAt.getTime() !== new Date(input.expectedUpdatedAt).getTime()) {
        throw new ConflictException("费用草稿状态或版本已变化，请刷新后重试");
      }

      const nextClaimType = input.claimType ?? claim.claimType;
      const claimTypeChanged = nextClaimType !== claim.claimType;
      const nextProjectId =
        input.projectId !== undefined ? (input.projectId?.trim() || null) : claim.projectId;
      const projectChanged = nextProjectId !== claim.projectId;

      if (claim.generalProcurementId && claimTypeChanged) {
        throw new BadRequestException("关联综合采购对公付款单不允许修改业务类型，请删除或放弃后重新发起");
      }
      if (claim.generalProcurementId && projectChanged) {
        throw new BadRequestException("关联综合采购对公付款单不允许修改所属项目");
      }
      if (hasLinkPatch && nextClaimType !== "reimbursement" && hasNonEmptyLinkValues) {
        throw new BadRequestException("只有费用报销可以关联采购申请");
      }

      if (projectChanged && nextProjectId !== null) {
        const targetProject = await tx.project.findFirst({
          where: { id: nextProjectId, isActive: true },
          select: { id: true }
        });
        if (!targetProject) throw new NotFoundException("项目不存在或已停用");
      }

      let targetLinks: ReturnType<typeof normalizeProcurementLinkInput> = null;
      let shouldSyncLinks = false;
      if (nextClaimType !== "reimbursement") {
        targetLinks = null;
        shouldSyncLinks = currentActiveLinks.length > 0 || claim.linkedProcurementKind != null;
      } else if (hasLinkPatch) {
        targetLinks = normalizeProcurementLinkInput({
          claimType: nextClaimType,
          ...input
        });
        shouldSyncLinks = true;
      } else if (projectChanged) {
        targetLinks = null;
        shouldSyncLinks = currentActiveLinks.length > 0 || claim.linkedProcurementKind != null;
      }
      const nextLinkedProcurementKind: ProcurementLinkKind | null = shouldSyncLinks
        ? (targetLinks?.kind ?? null)
        : ((claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null);
      const hasActiveProcurementLinksAfterEdit = nextLinkedProcurementKind !== null;

      const hasApplicantPatch =
        input.applicantUserId !== undefined ||
        input.applicantName !== undefined ||
        input.applicantPhone !== undefined;
      let nextApplicant = {
        userId: claim.applicantUserId as string | null,
        name: claim.applicantNameSnapshot,
        phone: claim.applicantPhoneSnapshot as string | null
      };
      if (hasApplicantPatch) {
        const requestedApplicantId =
          input.applicantUserId !== undefined
            ? (input.applicantUserId?.trim() || null)
            : claim.applicantUserId;
        if (requestedApplicantId) {
          const applicantUser = await tx.user.findUnique({
            where: { id: requestedApplicantId },
            select: { id: true, name: true, phone: true, isActive: true }
          });
          if (!applicantUser?.isActive) {
            throw new NotFoundException("报销人或借款人不存在或已停用");
          }
          nextApplicant = {
            userId: applicantUser.id,
            name: applicantUser.name,
            phone: applicantUser.phone ?? null
          };
        } else {
          const nextName =
            input.applicantName !== undefined
              ? requiredText(input.applicantName, "报销人或借款人姓名必填")
              : requiredText(claim.applicantNameSnapshot, "报销人或借款人姓名必填");
          const nextPhone =
            input.applicantPhone !== undefined
              ? optionalText(input.applicantPhone)
              : claim.applicantPhoneSnapshot;
          nextApplicant = {
            userId: null,
            name: nextName,
            phone: nextPhone ?? null
          };
        }
      }

      const needsComprehensiveProxyCheck =
        (nextClaimType === "reimbursement" && hasActiveProcurementLinksAfterEdit) ||
        (hasApplicantPatch && nextApplicant.userId !== claim.handledByUserId);
      const isComprehensiveProxy = needsComprehensiveProxyCheck
        ? await hasComprehensiveProxyRole(tx, actorUserId, nextProjectId)
        : false;
      if (nextClaimType === "reimbursement" && hasActiveProcurementLinksAfterEdit) {
        if (!nextApplicant.userId) {
          throw new BadRequestException("综合部代填采购合并报销时，实际报销人必须选择系统内在职员工");
        }
        if (nextApplicant.userId !== actorUserId && !isComprehensiveProxy) {
          throw new ForbiddenException(
            shouldSyncLinks && !hasApplicantPatch
              ? "只有具备综合部权限的经办人可以修改代填报销关联的采购单"
              : "关联采购申请的员工垫付报销只能由垫付人本人发起，或由综合部（综合主管/综合员）代填"
          );
        }
      }

      if (projectChanged && nextProjectId !== null) {
        const directProcWithProxy =
          nextClaimType === "reimbursement" &&
          hasActiveProcurementLinksAfterEdit &&
          isComprehensiveProxy;
        if (!directProcWithProxy) {
          const projectIds = await this.selfApplicationProjectIds(tx, actorUserId);
          if (!projectIds.includes(nextProjectId)) {
            throw new ForbiddenException("当前账号无权选择该项目");
          }
        }
      }

      const applicantPatch = hasApplicantPatch
        ? {
            applicantUserId: nextApplicant.userId,
            applicantNameSnapshot: nextApplicant.name,
            applicantPhoneSnapshot: nextApplicant.phone,
            proxyReason:
              nextApplicant.userId === claim.handledByUserId
                ? null
                : isComprehensiveProxy
                  ? "由综合部代办"
                  : "由经办人代办"
          }
        : {};

      let factWitnessPatch: Record<string, unknown> = {};
      if (nextProjectId !== null) {
        if (claim.factWitnessUserId != null || claim.factWitnessNameSnapshot != null || projectChanged) {
          factWitnessPatch = {
            factWitnessUserId: null,
            factWitnessNameSnapshot: null
          };
        }
      } else if (input.factWitnessUserId !== undefined) {
        const witnessId = input.factWitnessUserId?.trim() || null;
        if (!witnessId) {
          factWitnessPatch = {
            factWitnessUserId: null,
            factWitnessNameSnapshot: null
          };
        } else {
          const witness = await tx.user.findUnique({
            where: { id: witnessId },
            select: { id: true, name: true, isActive: true }
          });
          if (!witness?.isActive) throw new NotFoundException("事实证明人不存在或已停用");
          factWitnessPatch = {
            factWitnessUserId: witness.id,
            factWitnessNameSnapshot: witness.name
          };
        }
      }

      let paymentSubjectUpdate: Record<string, unknown> = {};
      let effectiveCompanyId = claim.companyEntityId;
      if (nextClaimType === "loan") {
        if (claimTypeChanged || input.companyEntityId !== undefined) {
          const nextLoanCompanyId =
            input.companyEntityId !== undefined ? (input.companyEntityId?.trim() || null) : null;
          if (nextLoanCompanyId) {
            await lockMasterDataRow(tx, "CompanyEntity", nextLoanCompanyId, "share");
            const company = await tx.companyEntity.findFirst({
              where: { id: nextLoanCompanyId, isActive: true },
              select: { id: true, name: true }
            });
            if (!company) throw new NotFoundException("使用单位不存在或已停用");
            effectiveCompanyId = company.id;
            paymentSubjectUpdate = {
              companyEntityId: company.id,
              companyEntityNameSnapshot: company.name,
              paymentSubject: null,
              paymentSubjectCompanyEntityId: company.id,
              paymentSubjectNameSnapshot: company.name
            };
          } else {
            effectiveCompanyId = null;
            paymentSubjectUpdate = {
              companyEntityId: null,
              companyEntityNameSnapshot: null,
              paymentSubject: null,
              paymentSubjectCompanyEntityId: null,
              paymentSubjectNameSnapshot: null
            };
          }
        }
      } else {
        const shouldEvaluatePaymentSubject =
          input.paymentSubjectKind !== undefined ||
          input.companyEntityId !== undefined ||
          claimTypeChanged ||
          projectChanged;
        if (shouldEvaluatePaymentSubject) {
          const requestedCompanyId =
            input.companyEntityId !== undefined
              ? (input.companyEntityId?.trim() || null)
              : claim.companyEntityId;
          const effectivePaymentSubjectKind: "company" | "public_cash" | "pending" =
            input.paymentSubjectKind ??
            (claim.claimType === "loan"
              ? requestedCompanyId
                ? "company"
                : nextProjectId
                  ? "pending"
                  : "company"
              : normalizedExpensePaymentSubjectKind(claim));
          if (effectivePaymentSubjectKind === "pending" && !nextProjectId) {
            throw new BadRequestException("非项目（公司日常）费用请明确承担主体公司或公共现金");
          }
          if (effectivePaymentSubjectKind === "company") {
            const nextCompanyId = requiredText(
              requestedCompanyId,
              nextProjectId ? "请选择拟付款公司" : "使用单位不能为空"
            );
            if (
              input.paymentSubjectKind !== undefined ||
              input.companyEntityId !== undefined ||
              claim.claimType === "loan" ||
              nextCompanyId !== claim.companyEntityId
            ) {
              await lockMasterDataRow(tx, "CompanyEntity", nextCompanyId, "share");
              const company = await tx.companyEntity.findFirst({
                where: { id: nextCompanyId, isActive: true },
                select: { id: true, name: true }
              });
              if (!company) throw new NotFoundException("拟付款公司不存在或已停用");
              effectiveCompanyId = company.id;
              paymentSubjectUpdate = {
                companyEntityId: company.id,
                companyEntityNameSnapshot: company.name,
                paymentSubject: "company",
                paymentSubjectCompanyEntityId: company.id,
                paymentSubjectNameSnapshot: company.name
              };
            }
          } else if (
            input.paymentSubjectKind !== undefined ||
            claim.claimType === "loan" ||
            effectivePaymentSubjectKind !== claim.paymentSubject
          ) {
            effectiveCompanyId = null;
            paymentSubjectUpdate = {
              companyEntityId: null,
              companyEntityNameSnapshot: null,
              paymentSubject: effectivePaymentSubjectKind,
              paymentSubjectCompanyEntityId: null,
              paymentSubjectNameSnapshot:
                effectivePaymentSubjectKind === "public_cash"
                  ? EXPENSE_PUBLIC_CASH_LABEL
                  : EXPENSE_PENDING_PAYER_LABEL
            };
          }
        }
      }

      let requestedAmountCents = claim.requestedAmountCents;
      let requestedAmountYuan: string | null | undefined;
      if (nextClaimType === "reimbursement") {
        if (input.lines !== undefined) {
          const inputLines = this.lines(input.lines);
          const exactLines = inputLines.some((line) => line.amountYuan !== undefined);
          const exactHeader =
            input.requestedAmountYuan !== undefined && input.requestedAmountYuan !== null;
          if (claim.claimType === "reimbursement" && claim.requestedAmountYuan != null && !exactLines) {
            throw new BadRequestException("请使用元金额修改费用明细，避免丢失原金额精度");
          }
          if (exactHeader && !exactLines) {
            throw new BadRequestException("申请金额与费用明细必须使用相同的金额口径");
          }
          const exactAmounts = exactLines
            ? exactReimbursementAmounts(inputLines, exactHeader ? input.requestedAmountYuan! : undefined)
            : null;
          const lines = await this.prepareExpenseLines(
            tx,
            claimId,
            effectiveCompanyId,
            inputLines,
            undefined,
            exactAmounts?.lineAmounts
          );
          requestedAmountCents =
            exactAmounts?.requestedAmountCents ??
            positiveCents(
              lines.reduce((amount, line) => amount + line.amountCents, 0n).toString(),
              "费用明细合计超出申请金额范围"
            );
          if (!exactLines && input.requestedAmountCents !== undefined && input.requestedAmountCents !== null) {
            const providedCents = positiveCents(input.requestedAmountCents, "申请金额必须大于零");
            if (providedCents !== requestedAmountCents) {
              throw new BadRequestException("费用明细合计必须等于申请金额");
            }
          }
          requestedAmountYuan = exactAmounts?.requestedAmountYuan;
          await tx.expenseClaimLine.deleteMany({ where: { expenseClaimId: claimId } });
          await tx.expenseClaimLine.createMany({ data: lines });
        } else {
          if (claim.claimType !== "reimbursement") {
            throw new BadRequestException("报销至少需要一条费用明细");
          }
          if (input.requestedAmountCents !== undefined && input.requestedAmountCents !== null) {
            throw new BadRequestException("报销申请金额须由费用明细合计");
          }
        }
      } else {
        if (input.lines !== undefined && input.lines.length > 0) {
          throw new BadRequestException("只有费用报销可以填写费用明细");
        }
        if (claim.claimType === "reimbursement") {
          await tx.expenseClaimLine.deleteMany({ where: { expenseClaimId: claimId } });
          if (claim.requestedAmountYuan != null) {
            requestedAmountYuan = null;
          }
        }
        const hasCents = input.requestedAmountCents !== undefined && input.requestedAmountCents !== null;
        const hasYuan = input.requestedAmountYuan !== undefined && input.requestedAmountYuan !== null;
        if (hasCents && hasYuan) {
          const centsFromCents = positiveCents(input.requestedAmountCents!, "申请金额必须大于零");
          const centsFromYuan = parseNonReimbursementAmountYuanToCents(input.requestedAmountYuan!, "申请金额");
          if (centsFromCents !== centsFromYuan) {
            throw new BadRequestException("申请金额（元）与申请金额（分）不一致");
          }
          requestedAmountCents = centsFromCents;
        } else if (hasCents) {
          requestedAmountCents = positiveCents(input.requestedAmountCents!, "申请金额必须大于零");
        } else if (hasYuan) {
          requestedAmountCents = parseNonReimbursementAmountYuanToCents(input.requestedAmountYuan!, "申请金额");
        }
      }

      if (shouldSyncLinks) {
        if (targetLinks) {
          await validateEligibleProcurementsForReimbursement(tx, {
            kind: targetLinks.kind,
            procurementIds: targetLinks.ids,
            expectedProjectId: nextProjectId,
            excludeClaimId: claim.id,
            allowSameScopeCompanyDaily: true
          });
        }
        // Phase (a): Release removed/switched active links BEFORE updating ExpenseClaim
        // so ExpenseClaim_linked_procurement_guard allows claimType/projectId/linkedProcurementKind transitions.
        await syncDraftProcurementLinksInTransaction(tx, {
          claimId: claim.id,
          actorUserId,
          targetLinks,
          phase: "release_removed"
        });
      } else if (claim.linkedProcurementKind && currentActiveLinks.length > 0) {
        const retainedIds = currentActiveLinks
          .map((link) => link.generalProcurementId ?? link.spotProcurementId)
          .filter((value): value is string => Boolean(value));
        await validateEligibleProcurementsForReimbursement(tx, {
          kind: claim.linkedProcurementKind as ProcurementLinkKind,
          procurementIds: retainedIds,
          expectedProjectId: nextProjectId,
          excludeClaimId: claim.id,
          allowSameScopeCompanyDaily: true
        });
      }
      if (claim.generalProcurementId) {
        const procurement = await tx.generalProcurement.findUnique({ where: { id: claim.generalProcurementId } });
        if (procurement?.requestProtocolVersion === 2) {
          if (procurement.status !== "approved_pending_procurement") {
            throw new ConflictException("原综合采购申请已完成或状态已变化，不能修改关联付款或报销草稿");
          }
        } else if (!procurement || procurement.requestProtocolVersion !== 1 || procurement.status !== "archived") {
          throw new ConflictException("原综合采购申请已完成或状态已变化，不能修改关联付款或报销草稿");
        }
      }
      if (claim.spotProcurementId) {
        const spot = await tx.spotProcurement.findUnique({
          where: { id: claim.spotProcurementId },
          select: { id: true, status: true }
        });
        if (!spot || spot.status !== "approved_in_progress") {
          throw new ConflictException("关联的零星材料采购申请已完成或状态已变化，不能修改报销草稿");
        }
      }

      let costBearingCompany:
        | { costBearingCompanySpecified: boolean; costBearingCompanyEntityId: string | null }
        | undefined;
      if (nextClaimType === "loan" || nextProjectId === null) {
        if (input.costBearingCompanyEntityId !== undefined && input.costBearingCompanyEntityId !== null) {
          throw new BadRequestException(
            nextClaimType === "loan"
              ? "暂支备用金/借款不需要设置项目成本归属"
              : "只有项目费用可以单独设置项目成本归属"
          );
        }
        if (claim.costBearingCompanySpecified || claim.costBearingCompanyEntityId != null) {
          costBearingCompany = {
            costBearingCompanySpecified: false,
            costBearingCompanyEntityId: null
          };
        }
      } else {
        const effectiveCostBearingUpdate =
          input.costBearingCompanyEntityId !== undefined
            ? input.costBearingCompanyEntityId
            : projectChanged ||
                nextLinkedProcurementKind !== null ||
                (effectiveCompanyId === null && !claim.costBearingCompanySpecified)
              ? null
              : undefined;
        costBearingCompany = await expenseCostBearingCompanySelection(tx, {
          companyId: effectiveCostBearingUpdate,
          projectId: nextProjectId,
          linkedPurchase: Boolean(
            claim.generalProcurementId ||
              claim.spotProcurementId ||
              nextLinkedProcurementKind
          )
        });
      }

      const effectivePayeeName =
        input.payeeName !== undefined ? optionalText(input.payeeName) : claim.payeeNameSnapshot;
      if (nextClaimType === "incidental_expense" && (claimTypeChanged || input.payeeName !== undefined) && !effectivePayeeName) {
        throw new BadRequestException(
          input.payeeName !== undefined ? "收款对象不能为空" : "零星费用收款对象必填"
        );
      }
      const payeeDraftPatch = {
        ...(input.paymentMethod !== undefined ? { paymentMethod: optionalText(input.paymentMethod) } : {}),
        ...(input.payeeName !== undefined
          ? {
              payeeNameSnapshot:
                nextClaimType === "incidental_expense"
                  ? requiredText(input.payeeName, "收款对象不能为空")
                  : optionalText(input.payeeName)
            }
          : {}),
        ...(input.payeeAccountName !== undefined ? { payeeAccountNameSnapshot: optionalText(input.payeeAccountName) } : {}),
        ...(input.payeeBankName !== undefined ? { payeeBankNameSnapshot: optionalText(input.payeeBankName) } : {}),
        ...(input.payeeBankAccount !== undefined ? { payeeBankAccountSnapshot: optionalText(input.payeeBankAccount) } : {})
      };

      let incidentalCategoryPatch: Record<string, unknown> = {};
      if (nextClaimType === "incidental_expense") {
        if (input.incidentalExpenseCategory !== undefined || claimTypeChanged) {
          if (claim.generalProcurementId || nextLinkedProcurementKind) {
            throw new BadRequestException("关联采购申请的付款单不能修改费用分类");
          }
          const nextCategory = input.incidentalExpenseCategory?.trim() || "";
          if (!STANDALONE_INCIDENTAL_CATEGORY_SET.has(nextCategory)) {
            if (nextCategory === "sporadic_material") {
              throw new BadRequestException("材料费用必须走零星材料或材料采购流程");
            }
            throw new BadRequestException("零星费用分类不正确");
          }
          incidentalCategoryPatch = { incidentalExpenseCategory: nextCategory };
        }
      } else {
        if (input.incidentalExpenseCategory !== undefined && input.incidentalExpenseCategory !== null && !claimTypeChanged) {
          throw new BadRequestException("只有无合同直接付款可以修改费用分类");
        }
        if (claim.incidentalExpenseCategory != null) {
          incidentalCategoryPatch = { incidentalExpenseCategory: null };
        }
      }

      let loanDraftPatch: Record<string, unknown> = {};
      if (nextClaimType === "loan") {
        const effectiveLoanChannel =
          input.loanFundingChannel !== undefined ? input.loanFundingChannel : claim.loanFundingChannel;
        if (claimTypeChanged || input.loanFundingChannel !== undefined) {
          if (effectiveLoanChannel !== "public_cash" && effectiveLoanChannel !== "company") {
            throw new BadRequestException("请选择暂支放款渠道（现金或公司）");
          }
          loanDraftPatch.loanFundingChannel = effectiveLoanChannel;
        }
        if (input.loanExpectedClearanceOn !== undefined) {
          loanDraftPatch.loanExpectedClearanceAt = input.loanExpectedClearanceOn
            ? dateOnly(input.loanExpectedClearanceOn, "预计清账日期")
            : null;
        }
      } else {
        if (input.loanFundingChannel !== undefined && input.loanFundingChannel !== null && !claimTypeChanged) {
          throw new BadRequestException("只有暂支备用金/借款可以设置放款渠道");
        }
        if (claim.loanFundingChannel != null || claim.loanExpectedClearanceAt != null) {
          loanDraftPatch = {
            loanFundingChannel: null,
            loanExpectedClearanceAt: null
          };
        }
      }

      const nextCode = claimTypeChanged
        ? await this.numbering.allocateDaily(
            tx,
            nextClaimType === "reimbursement" ? "BX" : nextClaimType === "loan" ? "JK" : "LXFY"
          )
        : claim.code;
      const previousDraftOptions = await this.readClaimDraftOptions(tx, claimId);
      const nextAllowGeneralLoanOffset =
        nextClaimType === "reimbursement"
          ? input.allowGeneralLoanOffset !== undefined
            ? Boolean(input.allowGeneralLoanOffset)
            : previousDraftOptions.allowGeneralLoanOffset
          : false;
      const nextCloseProcurementOnApprove =
        nextClaimType === "reimbursement" && hasActiveProcurementLinksAfterEdit
          ? input.closeProcurementOnApprove !== undefined
            ? Boolean(input.closeProcurementOnApprove)
            : shouldSyncLinks && !hasLinkPatch
              ? false
              : previousDraftOptions.closeProcurementOnApprove
          : false;

      // Phase (b): Update ExpenseClaim (including code, claimType, projectId, linkedProcurementKind & costBearingCompany)
      const updated = await tx.expenseClaim.update({
        where: { id: claimId },
        data: {
          ...(claimTypeChanged ? { code: nextCode, claimType: nextClaimType } : {}),
          ...(projectChanged ? { projectId: nextProjectId } : {}),
          reason,
          requestedAmountCents,
          ...(requestedAmountYuan === undefined ? {} : { requestedAmountYuan }),
          ...(shouldSyncLinks ? { linkedProcurementKind: nextLinkedProcurementKind } : {}),
          ...applicantPatch,
          ...factWitnessPatch,
          ...paymentSubjectUpdate,
          ...costBearingCompany,
          ...(nextLinkedProcurementKind !== null && nextClaimType !== "loan"
            ? { costBearingCompanyEntityId: null }
            : {}),
          ...payeeDraftPatch,
          ...incidentalCategoryPatch,
          ...loanDraftPatch,
          updatedAt: new Date(Math.max(Date.now(), claim.updatedAt.getTime() + 1))
        },
        select: {
          id: true,
          code: true,
          claimType: true,
          status: true,
          updatedAt: true,
          requestedAmountCents: true,
          requestedAmountYuan: true
        }
      });
      // Phase (c): Insert new target links AFTER ExpenseClaim.linkedProcurementKind & projectId are updated
      // so jg_guard_expense_claim_procurement_link() sees the matching linkedProcurementKind & projectId.
      if (shouldSyncLinks && targetLinks) {
        await syncDraftProcurementLinksInTransaction(tx, {
          claimId: claim.id,
          actorUserId,
          targetLinks,
          phase: "upsert_targets"
        });
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.draft.edit_returned",
        businessType: "expense_claim",
        businessId: claimId,
        metadata: {
          previousAmountCents: claim.requestedAmountCents.toString(),
          requestedAmountCents: requestedAmountCents.toString(),
          ...(typeof requestedAmountYuan === "string"
            ? {
                previousAmountYuan:
                  claim.requestedAmountYuan?.toFixed(4) ?? formatMoneyCentsAsPlainYuan(claim.requestedAmountCents),
                requestedAmountYuan,
                numericProtocolVersion: 2
              }
            : {}),
          ...(claimTypeChanged
            ? {
                previousClaimType: claim.claimType,
                claimType: nextClaimType,
                previousCode: claim.code,
                newCode: nextCode
              }
            : {}),
          ...(projectChanged
            ? {
                previousProjectId: claim.projectId,
                projectId: nextProjectId
              }
            : {}),
          ...(hasApplicantPatch
            ? {
                previousApplicantUserId: claim.applicantUserId,
                applicantUserId: nextApplicant.userId,
                applicantName: nextApplicant.name
              }
            : {}),
          allowGeneralLoanOffset: nextAllowGeneralLoanOffset,
          closeProcurementOnApprove: nextCloseProcurementOnApprove
        }
      });
      return {
        ...updated,
        requestedAmountCents: moneyCentsToApi(updated.requestedAmountCents),
        ...(updated.requestedAmountYuan == null
          ? {}
          : { requestedAmountYuan: updated.requestedAmountYuan.toFixed(4), numericProtocolVersion: 2 })
      };
    });
  }

  private async assertActiveExpenseActor(tx: Prisma.TransactionClient, actorUserId: string) {
    const [actor] = await tx.$queryRaw<Array<{ isActive: boolean }>>(Prisma.sql`
      SELECT "isActive" FROM "User" WHERE id = ${actorUserId} FOR SHARE
    `);
    if (!actor?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
  }

  private async lockActiveExpenseRounds(tx: Prisma.TransactionClient, claimId: string) {
    return tx.$queryRaw<Array<{ id: string; currentNodeIndex: number; frozenNodes: unknown; applicantUserId: string }>>(
      Prisma.sql`SELECT "id", "currentNodeIndex", "frozenNodes", "applicantUserId" FROM "ApprovalInstance"
        WHERE "businessType" = 'expense_claim' AND "businessId" = ${claimId}
          AND "flowType" = 'expense_claim.approve' AND status = 'in_progress'
        ORDER BY "createdAt" DESC LIMIT 2 FOR UPDATE`
    );
  }

  private async reopenExpenseDraft(
    tx: Prisma.TransactionClient, claimId: string, roundId: string, actorUserId: string, roundStatus: "withdrawn" | "returned", reason: string
  ) {
    const releasedAmountCents = await this.releaseLoanOffsetReservations(tx, claimId, actorUserId, reason);
    await tx.approvalInstance.update({ where: { id: roundId }, data: { status: roundStatus } });
    await tx.expenseClaim.update({
      where: { id: claimId },
      data: { status: "draft", approvalInstanceId: null, loanOffsetAmountCents: 0n, companyPayableAmountCents: 0n }
    });
    return releasedAmountCents;
  }

  async submit(claimId: string, actorUserId: string) {
    let approvalNoticesQueued = false;
    const result = await this.prisma.$transaction(async (tx) => {
      const [source, preLinks] = await Promise.all([
        tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: {
            projectId: true,
            generalProcurementId: true,
            spotProcurementId: true,
            linkedProcurementKind: true,
            actualPurchaseBatchId: true,
            costBearingCompanySpecified: true,
            costBearingCompanyEntityId: true
          }
        }),
        readActiveProcurementLinksForClaim(tx, claimId)
      ]);
      const preGpIds = [
        ...new Set([
          ...(source?.generalProcurementId ? [source.generalProcurementId] : []),
          ...preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      const preSpIds = [
        ...new Set([
          ...(source?.spotProcurementId ? [source.spotProcurementId] : []),
          ...preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v))
        ])
      ];
      if (!source?.generalProcurementId && source?.projectId && preLinks.length > 0) {
        await lockMasterDataRow(tx, "Project", source.projectId, "share");
      }
      if (preGpIds.length) {
        if (preGpIds.length === 1 && preLinks.length === 0 && source?.generalProcurementId) {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "GeneralProcurement" WHERE "id" = ${source.generalProcurementId} FOR UPDATE`);
        } else {
          await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
        }
      }
      if (preSpIds.length) {
        if (preSpIds.length === 1 && preLinks.length === 0 && source?.spotProcurementId) {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "SpotProcurement" WHERE "id" = ${source.spotProcurementId} FOR UPDATE`);
        } else {
          await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
        }
      }
      const rows = await tx.$queryRaw<Array<{
        id: string; claimType: string; status: string; projectId: string | null; actualPurchaseBatchId: string | null; linkedProcurementKind?: string | null; applicantUserId: string | null; applicantNameSnapshot?: string | null; applicantPhoneSnapshot?: string | null; companyEntityId: string | null; requestedAmountCents: bigint; handledByUserId: string; factWitnessUserId: string | null;
      }>>(Prisma.sql`SELECT "id", "claimType", "status", "projectId", "actualPurchaseBatchId", "linkedProcurementKind", "applicantUserId", "applicantNameSnapshot", "applicantPhoneSnapshot", "companyEntityId", "requestedAmountCents", "handledByUserId", "factWitnessUserId" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = rows[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      const activeLinks = await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      if (source?.projectId !== undefined && source.projectId !== claim.projectId) {
        throw new ConflictException("费用申请所属项目已发生变化，请刷新后重试");
      }
      if (claim.handledByUserId !== actorUserId) throw new ForbiddenException("只有经办人可以提交费用申请");
      if (claim.status !== "draft") throw new BadRequestException("当前费用申请不可提交");
      if (source?.costBearingCompanySpecified) {
        await expenseCostBearingCompanySelection(tx, { companyId: source.costBearingCompanyEntityId, projectId: claim.projectId,
          linkedPurchase: Boolean(source.generalProcurementId || source.spotProcurementId || claim.linkedProcurementKind) });
      }
      const currentActor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (!currentActor?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
      const isComprehensiveProxy = claim.linkedProcurementKind
        ? await hasComprehensiveProxyRole(tx, actorUserId, claim.projectId)
        : false;
      if (!source?.generalProcurementId && claim.projectId) {
        if (!(claim.linkedProcurementKind && preLinks.length > 0)) {
          await lockMasterDataRow(tx, "Project", claim.projectId, "share");
        }
        const project = await tx.project.findFirst({ where: { id: claim.projectId, isActive: true }, select: { id: true } });
        if (!project) throw new ForbiddenException("申请所属项目不存在或已停用");
        if (!(claim.linkedProcurementKind && isComprehensiveProxy)) {
          const projectIds = await this.selfApplicationProjectIds(tx, actorUserId);
          if (!projectIds.includes(claim.projectId)) throw new ForbiddenException("当前账号已不属于申请项目，不能提交");
        }
      }
      if (claim.linkedProcurementKind) {
        if (claim.claimType !== "reimbursement" || activeLinks.length === 0) {
          throw new ConflictException("合并采购报销关联记录无效，请刷新后重试");
        }
        if (claim.applicantUserId !== actorUserId) {
          if (!claim.applicantUserId) {
            throw new ForbiddenException("代填采购合并报销的实际报销人必须为系统内在职员工");
          }
          if (!isComprehensiveProxy) {
            throw new ForbiddenException("代填采购合并报销只能由具备综合部权限的经办人提交");
          }
        }
        const targetIds = activeLinks
          .map((link) => link.generalProcurementId ?? link.spotProcurementId)
          .filter((value): value is string => Boolean(value));
        await validateEligibleProcurementsForReimbursement(tx, {
          kind: claim.linkedProcurementKind as ProcurementLinkKind,
          procurementIds: targetIds,
          expectedProjectId: claim.projectId,
          excludeClaimId: claim.id,
          allowSameScopeCompanyDaily: true
        });
      }
      if (source?.generalProcurementId) {
        const gp = await tx.generalProcurement.findUnique({
          where: { id: source.generalProcurementId },
          select: { id: true, requestProtocolVersion: true, status: true, applicantUserId: true, projectId: true }
        });
        if (!gp) throw new ConflictException("关联的综合采购申请不存在");
        const expectedStatus = gp.requestProtocolVersion === 2 ? "approved_pending_procurement" : "archived";
        if (![1, 2].includes(gp.requestProtocolVersion) || gp.status !== expectedStatus) {
          throw new ConflictException("原综合采购申请已完成或状态已变化，不能提交审批");
        }
        if (claim.claimType === "reimbursement") {
          if (claim.applicantUserId !== actorUserId) {
            throw new ForbiddenException("关联综合采购的员工垫付报销只能由垫付人本人提交");
          }
        } else {
          const actor = await generalRequestActor(
            tx,
            this.visibility ?? new ProjectVisibilityService(this.prisma),
            actorUserId,
            gp.projectId ?? claim.projectId
          );
          const canSubmitGpPayment =
            gp.applicantUserId === actorUserId ||
            actor.globalRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role)) ||
            actor.projectRoleKeys.some((role) => ["comprehensive_director", "comprehensive_staff"].includes(role));
          if (!canSubmitGpPayment) {
            throw new ForbiddenException("综合采购付款须由综合部（综合主管/综合员）或原综合采购发起人提交");
          }
        }
      }
      if (source?.spotProcurementId) {
        const sp = await tx.spotProcurement.findUnique({
          where: { id: source.spotProcurementId },
          select: { id: true, status: true }
        });
        if (!sp || sp.status !== "approved_in_progress") {
          throw new ConflictException("关联的零星材料采购申请已完成或状态已变化，不能提交报销");
        }
        if (claim.applicantUserId !== actorUserId) {
          throw new ForbiddenException("关联零星材料采购的员工垫付报销只能由垫付人本人提交");
        }
      }
      const draftOptions = await this.readClaimDraftOptions(tx, claim.id);
      const offset = await this.reserveLoanOffsets(tx, claim, actorUserId, {
        allowGeneralLoanOffset: draftOptions.allowGeneralLoanOffset
      });
      const claimWithSource = {
        ...claim,
        generalProcurementId: source?.generalProcurementId ?? null,
        linkedProcurementKind: claim.linkedProcurementKind ?? null
      };
      const parallel = supportsExpenseParallelApproval(claimWithSource);
      const nodes = await this.freezeApprovalNodes(tx, claimWithSource, parallel);
      const instance = await tx.approvalInstance.create({
        data: {
          flowType: "expense_claim.approve",
          businessType: "expense_claim",
          businessId: claim.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: nodes as unknown as Prisma.InputJsonValue,
          applicantUserId: actorUserId
        }
      });
      const attachments = (tx as unknown as {
        expenseClaimAttachment?: {
          updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
        };
      }).expenseClaimAttachment;
      if (attachments) {
        await attachments.updateMany({
          where: { expenseClaimId: claim.id, stage: "draft", removedAt: null },
          data: { stage: "approval_frozen", frozenAt: new Date() }
        });
      }
      const updated = await tx.expenseClaim.update({
        where: { id: claim.id },
        data: {
          status: "approval_pending",
          approvalInstanceId: instance.id,
          submittedAt: new Date(),
          loanOffsetAmountCents: offset.amountCents,
          companyPayableAmountCents:
            claim.claimType === "reimbursement"
              ? claim.requestedAmountCents - offset.amountCents
              : claim.claimType === "incidental_expense"
                ? claim.requestedAmountCents
                : 0n
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.submit",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: { claimType: claim.claimType, approvalInstanceId: instance.id }
      });
      await freezeExpenseClaimEntryInTransaction(tx, claim.id, actorUserId, instance.id, draftOptions);
      if (parallel && this.fundingNotifications) {
        approvalNoticesQueued = await this.fundingNotifications.queueApprovalDuties(tx, {
          id: claim.id, projectId: claim.projectId, status: updated.status, approvalInstanceId: instance.id
        }, { id: instance.id, frozenNodes: nodes, currentNodeIndex: 0 }, actorUserId);
      }
      const companyPayableAmountCents =
        claim.claimType === "reimbursement"
          ? claim.requestedAmountCents - offset.amountCents
          : claim.claimType === "incidental_expense"
            ? claim.requestedAmountCents
            : 0n;
      return { id: updated.id, status: updated.status, approvalInstanceId: instance.id, loanOffsetAmountCents: moneyCentsToApi(offset.amountCents), companyPayableAmountCents: moneyCentsToApi(companyPayableAmountCents) };
    });
    if (approvalNoticesQueued) void this.fundingNotifications?.afterCommit();
    return result;
  }

  async migrateLegacyApprovalRound(
    claimId: string,
    actorUserId: string,
    coordinates: { approvalInstanceId: string; claimUpdatedAt: Date; approvalUpdatedAt: Date }
  ) {
    if (!this.writeFreeze.isFrozen("expense")) {
      throw new ConflictException("须暂停费用写入后才能接续历史审批");
    }
    if (!this.files || !this.fundingNotifications) {
      throw new ServiceUnavailableException("费用审批接续服务暂不可用，请稍后重试");
    }
    return migrateLegacyExpenseApprovalRound(
      this.prisma, this.audit, this.files, this.fundingNotifications, claimId, actorUserId, coordinates
    );
  }

  async review(claimId: string, actorUserId: string, input: ReviewExpenseClaimDto) {
    const confirmation = await this.prepareSelfReviewConfirmation(claimId, actorUserId, input);
    let notificationQueued = false;
    const result = await translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
      const [preLinks, preClaim] = await Promise.all([
        readActiveProcurementLinksForClaim(tx, claimId),
        typeof tx.expenseClaim?.findUnique === "function"
          ? tx.expenseClaim.findUnique({
              where: { id: claimId },
              select: { projectId: true }
            })
          : Promise.resolve(null)
      ]);
      const preProjectId = preClaim ? (preClaim.projectId ?? null) : undefined;
      if (preProjectId) {
        await lockMasterDataRow(tx, "Project", preProjectId, "update");
      }
      const preGpIds = preLinks.map((l) => l.generalProcurementId).filter((v): v is string => Boolean(v));
      const preSpIds = preLinks.map((l) => l.spotProcurementId).filter((v): v is string => Boolean(v));
      if (preGpIds.length) await lockProcurementsInCanonicalOrder(tx, "general", preGpIds);
      if (preSpIds.length) await lockProcurementsInCanonicalOrder(tx, "spot_material", preSpIds);
      const claims = await tx.$queryRaw<Array<{
        id: string; code?: string; claimType: string; status: string; projectId: string | null; actualPurchaseBatchId: string | null; generalProcurementId: string | null; linkedProcurementKind?: string | null; approvalInstanceId: string | null; applicantUserId: string | null; handledByUserId: string; factWitnessUserId: string | null; requestedAmountCents: bigint; loanOffsetAmountCents: bigint; companyPayableAmountCents: bigint; approvedAt: Date | null; voidedAt: Date | null; fundedAmountCents: bigint; costBearingCompanySpecified: boolean; costBearingCompanyEntityId: string | null;
      }>>(Prisma.sql`SELECT "id", "code", "claimType", "status", "projectId", "actualPurchaseBatchId", "generalProcurementId", "linkedProcurementKind", "approvalInstanceId", "applicantUserId", "handledByUserId", "factWitnessUserId", "requestedAmountCents", "loanOffsetAmountCents", "companyPayableAmountCents", "approvedAt", "voidedAt", "fundedAmountCents", "costBearingCompanySpecified", "costBearingCompanyEntityId" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      if (preProjectId !== undefined && preProjectId !== claim.projectId) {
        throw new ConflictException("费用申请所属项目已发生变化，请刷新后重试");
      }
      await assertClaimProcurementLinksUnchangedAfterLock(
        tx,
        claim.id,
        (claim.linkedProcurementKind as ProcurementLinkKind | null) ?? null,
        [...preGpIds, ...preSpIds]
      );
      if (claim.status !== "approval_pending") throw new BadRequestException("当前费用申请不可审批");
      const instances = await this.lockActiveExpenseRounds(tx, claim.id);
      const instance = instances[0];
      if (!instance) throw new BadRequestException("费用申请审批实例不存在");
      const parallel = isParallelApprovalRound(instance.frozenNodes);
      const serialV1 = isSerialApprovalRound(instance.frozenNodes);
      const usesScopeProtocol = parallel || serialV1;
      if (usesScopeProtocol && (instances.length !== 1 || claim.approvalInstanceId !== instance.id || !supportsExpenseParallelApproval(claim))) {
        throw new ConflictException("费用审批轮次已变化，请刷新后重新确认");
      }
      const nodeIndex = resolveExpenseReviewNodeIndex(instance, input);
      const nodes = instance.frozenNodes as unknown as ExpenseClaimApprovalNode[];
      const node = nodes[nodeIndex];
      if (!node) throw new BadRequestException("费用申请当前审批节点不存在");
      const roleScopes = usesScopeProtocol ? await loadExpenseApprovalRoleScopes(tx, actorUserId, claim.projectId) : undefined;
      const roles = roleScopes ? [...roleScopes.globalRoleKeys, ...roleScopes.projectRoleKeys]
        : await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
      const identity = roleScopes ? resolveExpenseParallelDutyIdentity({ node, actorUserId, actorRoleScopes: roleScopes })
        : resolveApprovalReviewIdentity({ node, actorUserId, actorRoleKeys: roles });
      if (!identity) {
        throw new ForbiddenException("当前用户不是费用申请的冻结审批人");
      }
      if (usesScopeProtocol && input.decision !== "approve") await this.assertActiveExpenseActor(tx, actorUserId);
      const selfReview = this.selfReviewMetadata(
        { instanceApplicantUserId: instance.applicantUserId, claimApplicantUserId: claim.applicantUserId },
        actorUserId,
        identity,
        input
      );
      if (selfReview.isSelfReview) {
        const [current] = await tx.$queryRaw<Array<{ isActive: boolean; passwordHash: string | null }>>(Prisma.sql`
          SELECT "isActive", "passwordHash" FROM "User" WHERE "id" = ${actorUserId} FOR UPDATE
        `);
        if (!confirmation || confirmation.instanceId !== instance.id || confirmation.nodeIndex !== nodeIndex ||
            !current?.isActive || !confirmation.passwordHash || current.passwordHash !== confirmation.passwordHash) {
          throw new ConflictException("自审资格或登录凭据已变化，请刷新后重新确认");
        }
      }

      if (input.decision === "return_to_previous" || input.decision === "reject_previous") {
        if (parallel) {
          throw new BadRequestException("并联审批只能退回原申请人修改");
        }
        if (nodeIndex === 0) {
          throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
        }
        const comment = requiredText(input.comment, "退回上一节点必须填写原因");
        const previousNodeIndex = nodeIndex - 1;
        const nextNodes = nodes.map((item, idx) =>
          idx === previousNodeIndex || idx === nodeIndex ? { ...item, approvedRoleKeys: [] } : item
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
            comment,
            approvedRoleKey: identity.approvedRoleKey,
            representedUserId: identity.representedUserId,
            metadata: { ...selfReview.metadata, nodeIndex, returnToNodeIndex: previousNodeIndex }
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.approval.return_to_previous",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: {
            fromNodeIndex: nodeIndex,
            toNodeIndex: previousNodeIndex,
            nodeName: node.name,
            approvedRoleKey: identity.approvedRoleKey,
            ...selfReview.metadata
          }
        });
        if (this.fundingNotifications && serialV1) {
          notificationQueued = await this.fundingNotifications.queueApprovalDuties(
            tx,
            { id: claim.id, projectId: claim.projectId, status: claim.status, approvalInstanceId: instance.id },
            { id: instance.id, frozenNodes: nextNodes, currentNodeIndex: previousNodeIndex },
            actorUserId
          );
        }
        return { id: claim.id, status: "approval_pending", completed: false, approvalInstanceId: null };
      }

      if (input.decision === "reject" || input.decision === "return_to_applicant") {
        const comment = usesScopeProtocol ? requiredText(input.comment, "驳回费用申请必须填写原因") : optionalText(input.comment);
        let releasedAmountCents: bigint;
        if (usesScopeProtocol) {
          if (claim.approvedAt || claim.voidedAt || claim.fundedAmountCents !== 0n) {
            throw new ConflictException("费用审批已结束，不能退回");
          }
          releasedAmountCents = await this.reopenExpenseDraft(tx, claim.id, instance.id, actorUserId, "returned", "费用审批退回");
        } else {
          releasedAmountCents = await this.releaseLoanOffsetReservations(tx, claim.id, actorUserId, "审批驳回");
          await releaseActiveProcurementLinksInTransaction(tx, {
            claimId: claim.id,
            actorUserId,
            reason: "claim_rejected"
          });
          await tx.expenseClaim.update({
            where: { id: claim.id },
            data: { status: "rejected", loanOffsetAmountCents: 0n, companyPayableAmountCents: 0n }
          });
          await tx.approvalInstance.update({ where: { id: instance.id }, data: { status: "rejected" } });
        }
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: instance.id,
            action: usesScopeProtocol ? "return_to_applicant" : "reject",
            actorUserId,
            comment,
            approvedRoleKey: identity.approvedRoleKey,
            representedUserId: identity.representedUserId,
            ...(usesScopeProtocol || selfReview.isSelfReview ? { metadata: { ...selfReview.metadata, ...(usesScopeProtocol ? { nodeIndex } : {}) } } : {})
          }
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.approval.reject",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: { nodeName: node.name, approvedRoleKey: identity.approvedRoleKey, releasedAmountCents: releasedAmountCents.toString(), ...selfReview.metadata }
        });
        if (this.fundingNotifications) {
          notificationQueued = await this.fundingNotifications.queueApprovalCorrection(tx, claim.id, instance, actorUserId);
        }
        return { id: claim.id, status: usesScopeProtocol ? "draft" : "rejected" };
      }

      const signature = await snapshotApprovalSignature(tx, actorUserId, { required: true });
      const nextNodes = [...nodes];
      nextNodes[nodeIndex] = { ...node, approvedRoleKeys: [identity.approvedRoleKey] };
      const nextNodeIndex = parallel ? (activeApprovalNodeIndexes(nextNodes, nodeIndex)[0] ?? nextNodes.length)
        : nodeIndex + 1;
      const completed = nextNodeIndex >= nextNodes.length;
      const approvedAt = completed ? new Date() : null;
      if (approvedAt && claim.costBearingCompanySpecified) {
        await expenseCostBearingCompanySelection(tx, {
          companyId: claim.costBearingCompanyEntityId, projectId: claim.projectId,
          linkedPurchase: Boolean(claim.generalProcurementId || claim.linkedProcurementKind), occurredAt: approvedAt
        });
      }
      const postedAmountCents = completed && claim.claimType === "reimbursement"
        ? await this.postLoanOffsetReservations(tx, claim, actorUserId)
        : 0n;
      const claimUpdate = completed
        ? {
            status:
              claim.claimType === "loan"
                ? "approved_pending_disbursement"
                : claim.companyPayableAmountCents > 0n
                  ? "approved_pending_payment"
                  : "offset_completed",
            approvedAt
          }
        : { status: "approval_pending" };
      const updated = await tx.expenseClaim.update({ where: { id: claim.id }, data: claimUpdate });
      await tx.approvalInstance.update({
        where: { id: instance.id },
        data: { currentNodeIndex: nextNodeIndex, frozenNodes: nextNodes as unknown as Prisma.InputJsonValue, status: completed ? "approved" : "in_progress" }
      });
      await tx.approvalActionLog.create({
        data: await withApprovalIdentity(tx, {
          approvalInstanceId: instance.id,
          action: "approve",
          actorUserId,
          comment: optionalText(input.comment),
          approvedRoleKey: identity.approvedRoleKey,
          representedUserId: identity.representedUserId,
          ...(parallel || selfReview.isSelfReview ? { metadata: { ...selfReview.metadata, ...(parallel ? { nodeIndex } : {}) } } : {}),
          signatureFileIdSnapshot: signature.fileId,
          signatureSha256Snapshot: signature.sha256,
          signatureVersionIdSnapshot: signature.versionId
        }, signature)
      });
      if (completed && claim.claimType === "reimbursement" && claim.linkedProcurementKind) {
        const closeOnApprove = await this.shouldCloseProcurementOnApprove(tx, claim.id);
        if (closeOnApprove) {
          await autoCloseLinkedProcurementsOnApproval(tx, this.audit, {
            claimId: claim.id,
            claimCode: claim.code ?? updated.code,
            actorUserId,
            linkedProcurementKind: claim.linkedProcurementKind as ProcurementLinkKind
          });
        }
      }
      if (
        completed &&
        claim.projectId &&
        (claim.claimType === "reimbursement" ||
          claim.claimType === "incidental_expense")
      ) {
        await this.appendOperatingExpenseClaimApproval(
          tx,
          claim.projectId,
          updated.id,
          actorUserId
        );
      }
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.approval.approve",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: { nodeName: node.name, approvedRoleKey: identity.approvedRoleKey, completed, postedAmountCents: postedAmountCents.toString(), ...selfReview.metadata }
      });
      if (!completed && serialV1 && this.fundingNotifications) {
        notificationQueued = await this.fundingNotifications.queueApprovalDuties(
          tx,
          { id: claim.id, projectId: claim.projectId, status: updated.status, approvalInstanceId: instance.id },
          { id: instance.id, frozenNodes: nextNodes, currentNodeIndex: nextNodeIndex },
          actorUserId
        );
      }
      if (completed && this.fundingNotifications) {
        notificationQueued = await this.fundingNotifications.queue(tx, updated, actorUserId);
      }
      return { id: updated.id, status: updated.status, completed, approvalInstanceId: completed ? instance.id : null };
      }),
      "费用审批遇到参与公司并发变化，请刷新后重试"
    );
    if (notificationQueued) void this.fundingNotifications?.afterCommit();
    if (result.completed && result.approvalInstanceId) {
      await this.approvalForms
        ?.generateForInstance(result.approvalInstanceId, actorUserId)
        .catch(async () => {
          await this.audit.record(this.prisma, {
            actorUserId,
            action: "expense_claim.approval_form.generation_failed",
            businessType: "expense_claim",
            businessId: claimId,
            metadata: { approvalInstanceId: result.approvalInstanceId }
          });
        });
    }
    return { id: result.id, status: result.status, completed: result.completed };
  }

  async recordReimbursementPayment(claimId: string, actorUserId: string, input: RecordExpenseClaimPaymentDto) {
    return this.recordPayment(claimId, actorUserId, input);
  }

  async recordPayment(claimId: string, actorUserId: string, input: RecordExpenseClaimPaymentDto) {
    const amountCents = positiveCents(input.amountCents, "补付金额必须大于零");
    const voucherFileId = requiredText(input.voucherFileId, "补付凭证必填");
    const paymentMethod = requiredText(input.paymentMethod, "补付方式必填");
    const paidAt = dateOnly(input.paidAt, "付款日期");
    const note = optionalText(input.note);
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    if (!input.registeredFunding) {
      throw new BadRequestException("报销及零星费用实付必须选择已登记资金账户");
    }
    const funding = input.registeredFunding;
    assertAttachedBankFeeAccountEligible(
      funding.scopeKey,
      bankFeeCents,
      input.feeSourceAllocations
    );
    if (paidAt.toISOString().slice(0, 10) > chinaDateOnly(new Date())) throw new BadRequestException("付款日期不能晚于当前时间");
    if (!this.auth || !input.confirmationPassword?.trim()) throw new BadRequestException("补付登记需要当前登录密码确认");
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() ?? "";
    if (
      voidRemainingAfterPayment &&
      (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)
    ) {
      throw new BadRequestException("勾选作废剩余未付金额时，请填写作废原因（2-500字）");
    }
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { expenseClaim?: { findUnique?: unknown } })?.expenseClaim?.findUnique === "function" &&
      typeof (this.prisma as unknown as { expenseClaimPaymentExecution?: { findUnique?: unknown } })?.expenseClaimPaymentExecution?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: {
          id: true, claimType: true, status: true, projectId: true, companyEntityId: true,
          companyEntityNameSnapshot: true, costBearingCompanySpecified: true, costBearingCompanyEntityId: true,
          fundedAmountCents: true,
          voidedRemainingAmountCents: true, closedShortAt: true, closedShortReason: true
        }
      });
      if (claim === null) throw new NotFoundException("费用申请不存在");
      if (claim) {
        if (
          typeof claim.claimType === "string" &&
          claim.claimType !== "reimbursement" &&
          claim.claimType !== "incidental_expense"
        ) {
          throw new BadRequestException("当前费用申请不可登记实际支付");
        }
        const existingExecution = await this.prisma.expenseClaimPaymentExecution.findUnique({ where: { voucherFileId } });
        if (existingExecution) {
          if (
            existingExecution.expenseClaimId !== (claim.id ?? claimId) ||
            existingExecution.amountCents !== amountCents ||
            existingExecution.paidAt.getTime() !== paidAt.getTime() ||
            existingExecution.paymentMethod !== paymentMethod ||
            existingExecution.recordedByUserId !== actorUserId ||
            existingExecution.note !== note
          ) {
            throw new ConflictException("该补付凭证已绑定不同的公司补付事实");
          }
          await this.assertSameExpenseClaimVoidRemainingReplay(
            this.prisma as unknown as Prisma.TransactionClient,
            claim,
            { executionId: existingExecution.id },
            { voidRemainingAfterPayment, voidRemainingReason },
            "该补付凭证已绑定不同的公司补付事实"
          );
        } else if (existingExecution === null) {
          if (typeof claim.status === "string" && !["approved_pending_payment", "partially_paid"].includes(claim.status)) {
            throw new BadRequestException("当前费用申请不可登记实际支付");
          }
          if (!claim.costBearingCompanySpecified && claim.companyEntityId && typeof claim.companyEntityNameSnapshot === "string" && !claim.companyEntityNameSnapshot.trim()) {
            throw new ConflictException("当前费用归属待核对，不能使用登记公司资金付款");
          }
        }
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), null);

    const result = await translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
      if (preparedPassword) {
        await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
      }
      const fundingScope = await tx.expenseClaim.findUnique({
        where: { id: claimId },
        select: { id: true, claimType: true, projectId: true }
      });
      if (fundingScope?.projectId) {
        await lockActiveProjectForUpdate(
          tx,
          fundingScope.projectId
        );
      }
      const claims = await tx.$queryRaw<Array<{ id: string; code?: string | null; claimType: string; status: string; projectId: string | null; generalProcurementId: string | null; companyEntityId: string | null; companyEntityNameSnapshot: string | null; costBearingCompanySpecified?: boolean; costBearingCompanyEntityId?: string | null; actualPurchaseBatchId?: string | null; incidentalExpenseCategory?: string | null; applicantUserId?: string | null; applicantNameSnapshot?: string | null; applicantPhoneSnapshot?: string | null; handledByUserId?: string | null; payeeNameSnapshot?: string | null; paymentSubject?: string | null; paymentSubjectCompanyEntityId?: string | null; companyPayableAmountCents: bigint; fundedAmountCents: bigint; voidedRemainingAmountCents?: bigint; closedShortAt?: Date | null; closedShortReason?: string | null }>>(Prisma.sql`SELECT "id", "code", "claimType", "status", "projectId", "generalProcurementId", "companyEntityId", "companyEntityNameSnapshot", "costBearingCompanySpecified", "costBearingCompanyEntityId", "actualPurchaseBatchId", "incidentalExpenseCategory", "applicantUserId", "applicantNameSnapshot", "applicantPhoneSnapshot", "handledByUserId", "payeeNameSnapshot", "paymentSubject", "paymentSubjectCompanyEntityId", "companyPayableAmountCents", "fundedAmountCents", "voidedRemainingAmountCents", "closedShortAt", "closedShortReason" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
      const claim = claims[0];
      if (!claim) throw new NotFoundException("费用申请不存在");
      if (
        fundingScope &&
        (fundingScope.id !== claim.id ||
          fundingScope.projectId !== claim.projectId)
      ) {
        throw new BadRequestException(
          "费用申请的项目资金范围已变化，请刷新后重试"
        );
      }
      if (
        claim.claimType !== "reimbursement" &&
        claim.claimType !== "incidental_expense"
      ) {
        throw new BadRequestException("当前费用申请不可登记实际支付");
      }
      const businessType =
        claim.claimType === "incidental_expense"
          ? "incidental_expense"
          : "expense_claim";
      const existingExecution = await tx.expenseClaimPaymentExecution.findUnique({ where: { voucherFileId } });
      const effectiveDebtorCompanyId = resolveExpenseClaimDebtorCompanyId(claim);
      const registeredSource = (executionId: string, effectiveRoles?: readonly RoleKey[]) => ({
        sourceType: "expense_claim_payment_execution" as const,
        executionId,
        actorUserId,
        projectId: claim.projectId,
        originalDebtorCompanyId: effectiveDebtorCompanyId,
        amountCents,
        paidAt,
        ...(input.directorProxyReason !== undefined ? { directorProxyReason: input.directorProxyReason } : {}),
        ...(effectiveRoles ? { effectiveRoles } : {}),
        funding: input.registeredFunding
      });
      if (existingExecution) {
        if (
          existingExecution.expenseClaimId !== (claim.id ?? claimId) ||
          existingExecution.amountCents !== amountCents ||
          existingExecution.paidAt.getTime() !== paidAt.getTime() ||
          existingExecution.paymentMethod !== paymentMethod ||
          existingExecution.recordedByUserId !== actorUserId ||
          existingExecution.note !== note
        ) {
          throw new ConflictException(
            "该补付凭证已绑定不同的公司补付事实"
          );
        }
        await this.assertSameExpenseClaimVoidRemainingReplay(
          tx,
          claim,
          { executionId: existingExecution.id },
          { voidRemainingAfterPayment, voidRemainingReason },
          "该补付凭证已绑定不同的公司补付事实"
        );
        const registered = await readRegisteredOperationalPayment(tx, registeredSource(existingExecution.id));
        if (!registered) {
          throw new ConflictException("原实付记录缺少已登记资金账户资金明细，请核对原单后处理");
        }
        return {
          id: existingExecution.id,
          expenseClaimId: claim.id,
          paidAmountCents: moneyCentsToApi(claim.fundedAmountCents),
          status: claim.status,
          claimType: claim.claimType,
          replayed: true,
          registeredFunding: registered
        };
      }
      if (!["approved_pending_payment", "partially_paid"].includes(claim.status)) throw new BadRequestException("当前费用申请不可登记实际支付");
      if (effectiveDebtorCompanyId && effectiveDebtorCompanyId === claim.companyEntityId && !claim.companyEntityNameSnapshot?.trim()) {
        throw new ConflictException("当前费用归属待核对，不能使用登记公司资金付款");
      }
      const refundedBefore = await tx.paymentExecutionRefund.aggregate({
        where: {
          executionType: "expense_claim_payment_execution",
          expenseClaimExecution: { is: { expenseClaimId: claim.id } }
        },
        _sum: { amountCents: true }
      });
      const refundedBeforeCents = refundedBefore._sum?.amountCents ?? 0n;
      const capacityBefore = projectClaimPaymentCapacity({
        payableCents: claim.companyPayableAmountCents,
        fundedCents: claim.fundedAmountCents,
        refundedCents: refundedBeforeCents
      });
      if (amountCents > capacityBefore.remainingPayableCents) throw new BadRequestException("补付金额超过当前待付金额");
      if (voidRemainingAfterPayment && amountCents === capacityBefore.remainingPayableCents) {
        throw new BadRequestException("本次补付已全额结清，无剩余未付金额可作废");
      }
      const voucher = await tx.fileObject.findUnique({ where: { id: voucherFileId }, select: { id: true, uploadedByUserId: true } });
      if (!voucher) throw new NotFoundException("补付凭证不存在");
      if (voucher.uploadedByUserId !== actorUserId) throw new BadRequestException("补付凭证必须由登记人本人上传");
      const isPublicCash = funding.scopeKey === "public_cash";
      let paymentAuthority: PaymentExecutionAuthorityResult | null = null;
      let actorRolesForPayment: RoleKey[] | undefined;
      if (typeof (tx as { userPosition?: { findMany?: unknown } }).userPosition?.findMany === "function") {
        actorRolesForPayment = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
        if (!isPublicCash) {
          paymentAuthority = await assertPaymentExecutionAuthority(tx, {
            actorUserId,
            accountKind: "company",
            directorProxyReason: input.directorProxyReason,
            effectiveRoles: actorRolesForPayment
          });
        }
        if (voidRemainingAfterPayment) {
          const voidChannel =
            normalizedExpensePaymentSubjectKind({
              paymentSubject: claim.paymentSubject ?? null,
              paymentSubjectCompanyEntityId: claim.paymentSubjectCompanyEntityId ?? null,
              companyEntityId: claim.companyEntityId
            }) === "public_cash"
              ? "public_cash"
              : normalizedExpensePaymentSubjectKind({
                    paymentSubject: claim.paymentSubject ?? null,
                    paymentSubjectCompanyEntityId: claim.paymentSubjectCompanyEntityId ?? null,
                    companyEntityId: claim.companyEntityId
                  }) === "company"
                ? "company"
                : "any";
          await assertVoidRemainingAuthority(tx, {
            actorUserId,
            channel: voidChannel,
            projectRoles: actorRolesForPayment
          });
        }
      }
      if (this.files && !isPublicCash) {
        await this.files.assertFileHasNoBusinessBinding(tx, voucherFileId);
      }
      const execution = isPublicCash
        ? await recordExpensePublicCashVoucher(tx, { claimId: claim.id, actorUserId, amountCents, paidAt,
            paymentMethod, voucherFileId, note, previousRegistrationId: funding.expectedRegistrationId })
        : await tx.expenseClaimPaymentExecution.create({
            data: { expenseClaimId: claim.id, amountCents, paidAt, paymentMethod, voucherFileId, recordedByUserId: actorUserId, note }
          });
      let opMeta: OperationalPaymentSettledMeta | null = null;
      const registered = await appendRegisteredOperationalPayment(tx, {
        ...registeredSource(execution.id, actorRolesForPayment),
        funding,
        ...(bankFeeCents > 0n ? { onSettled: (meta: OperationalPaymentSettledMeta) => { opMeta = meta; } } : {})
      });
      let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
      if (bankFeeCents > 0n && opMeta) {
        if (!this.bankFees) {
          throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
        }
        const settledMeta: OperationalPaymentSettledMeta = opMeta;
        const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
          actorId: actorUserId,
          accountId: settledMeta.accountId,
          expectedRegistrationId: settledMeta.registrationId,
          sourceBusinessType: "operational_payment",
          sourceBusinessId: settledMeta.operationalPaymentId,
          sourceBusinessCodeSnapshot: claim.code ?? null,
          bankFeeCents,
          openingTreatment:
            funding.openingTreatment === "included_in_opening"
              ? "included_in_opening"
              : "post_opening_deduct",
          occurredOn: chinaDateOnly(paidAt),
          feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
            input.feeSourceAllocations,
            settledMeta.sourceBatchIdMap
          ),
          preferredSourceBatchIds: settledMeta.allocatedSourceBatchIds.map(
            (sourceBatchId) => settledMeta.sourceBatchIdMap.get(sourceBatchId) ?? sourceBatchId
          ),
          idempotencyKey: `expense-claim-payment-bank-fee:${voucherFileId}`
        });
        if (feeRecord) {
          attachedBankFee = {
            id: feeRecord.id,
            code: feeRecord.code,
            amountCents: feeRecord.amountCents,
            registrationId: feeRecord.registrationId
          };
        }
      }
      const fundedAmountCents = claim.fundedAmountCents + amountCents;
      const capacityAfter = projectClaimPaymentCapacity({
        payableCents: claim.companyPayableAmountCents,
        fundedCents: fundedAmountCents,
        refundedCents: refundedBeforeCents
      });
      const remainingAfterThisCents = capacityAfter.remainingPayableCents;
      const existingVoidedCents =
        (claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n;
      const didVoidRemaining =
        voidRemainingAfterPayment &&
        remainingAfterThisCents > 0n &&
        ((claim as { closedShortAt?: Date | null }).closedShortAt ?? null) === null;
      const nextPayableCents = didVoidRemaining
        ? capacityAfter.netPaidCents
        : claim.companyPayableAmountCents;
      const status = didVoidRemaining ? "paid" : capacityAfter.status;
      const voidedNow = didVoidRemaining ? new Date() : null;
      await tx.expenseClaim.update({
        where: { id: claim.id },
        data: {
          fundedAmountCents,
          status,
          ...(didVoidRemaining
            ? {
                companyPayableAmountCents: nextPayableCents,
                voidedRemainingAmountCents: existingVoidedCents + remainingAfterThisCents,
                closedShortAt: voidedNow,
                closedShortByUserId: actorUserId,
                closedShortReason: voidRemainingReason
              }
            : {})
        }
      });
      if (claim.projectId) {
        await this.appendOperatingExpenseClaimPaymentExecution(
          tx,
          claim.projectId,
          execution.id,
          actorUserId
        );
      }
      if (didVoidRemaining) {
        await this.appendVoidRemainingOperatingCorrection(
          tx,
          {
            ...claim,
            code: claim.code ?? claim.id,
            applicantUserId: claim.applicantUserId ?? null,
            applicantNameSnapshot: claim.applicantNameSnapshot ?? ""
          },
          remainingAfterThisCents,
          actorUserId,
          voidRemainingReason,
          voidedNow!
        );
        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId,
          domainAction: "expense_claim.remaining_voided",
          businessType: "expense_claim",
          businessId: claim.id,
          code: claim.code ?? claim.id,
          projectId: claim.projectId,
          originalApprovedCents: claim.companyPayableAmountCents,
          paidCents: capacityAfter.netPaidCents,
          voidedRemainingCents: remainingAfterThisCents,
          reason: voidRemainingReason,
          applicantUserId: claim.applicantUserId ?? claim.handledByUserId ?? null,
          extraMetadata: {
            claimType: claim.claimType,
            triggeredByExecutionId: execution.id,
            mode: "short_close_on_payment"
          }
        });
      }
      await this.audit.record(tx, { actorUserId, action: claim.claimType === "incidental_expense" ? "incidental_expense.payment.record" : "expense_claim.reimbursement.payment.record", businessType, businessId: claim.id, metadata: { paymentExecutionId: execution.id, amountCents: amountCents.toString(), voucherFileId, paymentMethod, ...paymentExecutionAuditMetadata(paymentAuthority), registeredFunding: registered, ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {}) } });
        return { id: execution.id, expenseClaimId: claim.id, paidAmountCents: moneyCentsToApi(fundedAmountCents), status, claimType: claim.claimType, replayed: false, registeredFunding: registered };
      }),
      "费用付款遇到参与公司并发变化，请刷新后重试"
    );
    if (voidRemainingAfterPayment && !result.replayed) {
      afterVoidRemainingCommitted();
    }
    if (result.status === "paid" && !result.replayed && result.claimType === "reimbursement") {
      await this.ensureReimbursementFinalPaymentPdf(claimId, actorUserId).catch(async () => {
        await this.audit.record(this.prisma, { actorUserId, action: "expense_claim.reimbursement.final_pdf.generation_failed", businessType: "expense_claim", businessId: claimId, metadata: {} });
      });
    }
    return {
      id: result.id,
      expenseClaimId: result.expenseClaimId,
      paidAmountCents: result.paidAmountCents,
      status: result.status,
      ...(result.registeredFunding ? { registeredFunding: result.registeredFunding } : {})
    };
  }

  async voidRemaining(
    claimId: string,
    actorUserId: string,
    input: VoidRemainingPaymentDto
  ) {
    const { reason, confirmationPassword } = validateVoidRemainingInputs(input);
    if (!this.auth) {
      throw new ServiceUnavailableException("密码确认服务暂不可用");
    }

    const preClaim = await this.prisma.expenseClaim.findUnique({
      where: { id: claimId },
      select: {
        id: true,
        code: true,
        claimType: true,
        status: true,
        projectId: true,
        paymentSubject: true,
        paymentSubjectCompanyEntityId: true,
        companyEntityId: true,
        loanFundingChannel: true,
        requestedAmountCents: true,
        companyPayableAmountCents: true,
        fundedAmountCents: true,
        voidedRemainingAmountCents: true,
        closedShortAt: true
      }
    });
    if (!preClaim) {
      throw new NotFoundException("费用或备用金申请不存在");
    }
    if (preClaim.closedShortAt != null) {
      throw new ConflictException("该申请单已作废过剩余未付金额，无需重复操作");
    }
    const isPreLoan = preClaim.claimType === "loan";
    const validPreStatuses = isPreLoan
      ? ["approved_pending_disbursement", "partially_disbursed"]
      : ["approved_pending_payment", "partially_paid"];
    if (!validPreStatuses.includes(preClaim.status)) {
      throw new ConflictException("仅已审批待付或部分支付中的申请单可以作废未付金额");
    }
    const preChannel = isPreLoan
      ? preClaim.loanFundingChannel === "public_cash"
        ? "public_cash"
        : "company"
      : normalizedExpensePaymentSubjectKind(preClaim) === "public_cash"
        ? "public_cash"
        : normalizedExpensePaymentSubjectKind(preClaim) === "company"
          ? "company"
          : "any";
    const preProjectRoles = preClaim.projectId
      ? await this.loadRoleKeys(
          this.prisma as unknown as Prisma.TransactionClient,
          actorUserId,
          preClaim.projectId
        )
      : [];
    await assertVoidRemainingAuthority(
      this.prisma as unknown as Prisma.TransactionClient,
      {
        actorUserId,
        channel: preChannel,
        projectRoles: preProjectRoles
      }
    );

    const assertPasswordInTx = await prepareDeferredOutOfTxPasswordCheck(
      this.auth,
      actorUserId,
      confirmationPassword,
      { passTxToLegacyMock: true }
    );

    const result = await translateProjectOperatingSerializationConflict(
      withSerializableRetry(this.prisma, async (tx) => {
        await assertPasswordInTx(tx);
        const hasTxClaimFindUnique =
          typeof (tx as { expenseClaim?: { findUnique?: unknown } }).expenseClaim?.findUnique === "function";
        const preReadClaim = hasTxClaimFindUnique
          ? await tx.expenseClaim.findUnique({
              where: { id: claimId },
              select: { id: true, projectId: true }
            })
          : null;
        const preReadProjectId = preReadClaim?.projectId ?? null;
        if (preReadProjectId) {
          await lockMasterDataRow(tx, "Project", preReadProjectId);
        }
        const rows = await tx.$queryRaw<
          Array<{
            id: string;
            code: string;
            claimType: string;
            status: string;
            projectId: string | null;
            companyEntityId: string | null;
            costBearingCompanySpecified: boolean;
            costBearingCompanyEntityId: string | null;
            actualPurchaseBatchId: string | null;
            incidentalExpenseCategory: string | null;
            applicantUserId: string | null;
            applicantNameSnapshot: string;
            applicantPhoneSnapshot: string | null;
            handledByUserId: string;
            payeeNameSnapshot: string | null;
            paymentSubject: string | null;
            paymentSubjectCompanyEntityId: string | null;
            loanFundingChannel: string | null;
            requestedAmountCents: bigint;
            loanOffsetAmountCents: bigint;
            companyPayableAmountCents: bigint;
            fundedAmountCents: bigint;
            voidedRemainingAmountCents: bigint;
            closedShortAt: Date | null;
          }>
        >(Prisma.sql`
          SELECT "id", "code", "claimType", "status", "projectId", "companyEntityId",
                 "costBearingCompanySpecified", "costBearingCompanyEntityId", "actualPurchaseBatchId",
                 "incidentalExpenseCategory", "applicantUserId", "applicantNameSnapshot",
                 "applicantPhoneSnapshot", "handledByUserId", "payeeNameSnapshot",
                 "paymentSubject", "paymentSubjectCompanyEntityId", "loanFundingChannel",
                 "requestedAmountCents", "loanOffsetAmountCents", "companyPayableAmountCents",
                 "fundedAmountCents", "voidedRemainingAmountCents", "closedShortAt"
          FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
        const claim = rows[0];
        if (!claim) {
          throw new NotFoundException("费用或备用金申请不存在");
        }
        if (
          hasTxClaimFindUnique &&
          (preReadClaim?.id !== claim.id || claim.projectId !== preReadProjectId)
        ) {
          throw new ConflictException("费用单所属项目范围已变化，请刷新后重试");
        }
        if (claim.closedShortAt != null) {
          throw new ConflictException("该申请单已作废过剩余未付金额，无需重复操作");
        }
        const isLoan = claim.claimType === "loan";
        const validStatuses = isLoan
          ? ["approved_pending_disbursement", "partially_disbursed"]
          : ["approved_pending_payment", "partially_paid"];
        if (!validStatuses.includes(claim.status)) {
          throw new ConflictException("当前申请单状态已变化，不可作废未付金额");
        }
        const channel = isLoan
          ? claim.loanFundingChannel === "public_cash"
            ? "public_cash"
            : "company"
          : normalizedExpensePaymentSubjectKind(claim) === "public_cash"
            ? "public_cash"
            : normalizedExpensePaymentSubjectKind(claim) === "company"
              ? "company"
              : "any";
        const projectRoles = claim.projectId
          ? await this.loadRoleKeys(tx, actorUserId, claim.projectId)
          : [];
        await assertVoidRemainingAuthority(tx, {
          actorUserId,
          channel,
          projectRoles
        });

        const now = new Date();
        if (isLoan) {
          const priorVoidedLoanCents = claim.voidedRemainingAmountCents ?? 0n;
          const remainingCents =
            claim.requestedAmountCents - priorVoidedLoanCents - claim.fundedAmountCents;
          if (remainingCents <= 0n) {
            throw new ConflictException("该备用金暂支单已全部放款，无剩余额度可作废");
          }
          const nextVoidedLoanCents = priorVoidedLoanCents + remainingCents;
          const isZeroPaid = claim.fundedAmountCents === 0n;
          const nextStatus = isZeroPaid ? "voided" : "disbursed";
          await tx.expenseClaim.update({
            where: { id: claim.id },
            data: {
              status: nextStatus,
              voidedRemainingAmountCents: nextVoidedLoanCents,
              closedShortAt: now,
              closedShortByUserId: actorUserId,
              closedShortReason: reason,
              ...(isZeroPaid
                ? { voidedAt: now, voidedByUserId: actorUserId, voidReason: reason }
                : {})
            }
          });
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId,
            domainAction: "expense_claim.remaining_voided",
            businessType: "expense_claim",
            businessId: claim.id,
            code: claim.code,
            projectId: claim.projectId,
            originalApprovedCents: claim.requestedAmountCents,
            paidCents: claim.fundedAmountCents,
            voidedRemainingCents: remainingCents,
            reason,
            applicantUserId: claim.applicantUserId ?? claim.handledByUserId,
            extraMetadata: {
              claimType: "loan",
              mode: isZeroPaid ? "full_unpaid_void" : "short_close_standalone"
            }
          });
          return {
            claimType: claim.claimType,
            response: {
              id: claim.id,
              code: claim.code,
              status: nextStatus,
              paidAmountCents: moneyCentsToApi(claim.fundedAmountCents),
              voidedRemainingAmountCents: moneyCentsToApi(nextVoidedLoanCents),
              closedShortAt: now.toISOString(),
              closedShortReason: reason
            }
          };
        }

        // reimbursement / incidental_expense
        const refundedCents =
          typeof tx.paymentExecutionRefund?.aggregate === "function"
            ? (
                await tx.paymentExecutionRefund.aggregate({
                  where: {
                    executionType: "expense_claim_payment_execution",
                    expenseClaimExecution: { is: { expenseClaimId: claim.id } }
                  },
                  _sum: { amountCents: true }
                })
              )._sum?.amountCents ?? 0n
            : 0n;
        const capacity = projectClaimPaymentCapacity({
          payableCents: claim.companyPayableAmountCents,
          fundedCents: claim.fundedAmountCents,
          refundedCents
        });
        const remainingCents = capacity.remainingPayableCents;
        if (remainingCents <= 0n) {
          throw new ConflictException("该费用单已全部支付，无剩余额度可作废");
        }
        const priorVoidedCents = claim.voidedRemainingAmountCents ?? 0n;
        const nextVoidedCents = priorVoidedCents + remainingCents;
        const netPaidCents = capacity.netPaidCents;
        const isZeroCashPaid = netPaidCents === 0n;
        const isFullVoid = isZeroCashPaid && claim.loanOffsetAmountCents === 0n;
        const nextStatus = isFullVoid
          ? "voided"
          : isZeroCashPaid
            ? "offset_completed"
            : "paid";

        await tx.expenseClaim.update({
          where: { id: claim.id },
          data: {
            status: nextStatus,
            companyPayableAmountCents: netPaidCents,
            voidedRemainingAmountCents: nextVoidedCents,
            closedShortAt: now,
            closedShortByUserId: actorUserId,
            closedShortReason: reason,
            ...(isFullVoid
              ? { voidedAt: now, voidedByUserId: actorUserId, voidReason: reason }
              : {})
          }
        });

        if (isFullVoid) {
          const activeLinks =
            typeof tx.expenseClaimProcurementLink?.findMany === "function"
              ? await readActiveProcurementLinksForClaim(tx, claim.id)
              : [];
          await releaseActiveProcurementLinksInTransaction(tx, {
            claimId: claim.id,
            actorUserId,
            reason: "claim_voided"
          });
          if (
            activeLinks.length > 0 &&
            claim.claimType === "reimbursement" &&
            (await this.shouldCloseProcurementOnApprove(tx, claim.id))
          ) {
            await reopenAutoClosedProcurementsOnClaimFullVoid(tx, this.audit, {
              claimId: claim.id,
              claimCode: claim.code,
              actorUserId,
              activeLinks
            });
          }
        }

        await this.appendVoidRemainingOperatingCorrection(
          tx,
          claim,
          remainingCents,
          actorUserId,
          reason,
          now
        );

        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId,
          domainAction: "expense_claim.remaining_voided",
          businessType: "expense_claim",
          businessId: claim.id,
          code: claim.code,
          projectId: claim.projectId,
          originalApprovedCents: claim.companyPayableAmountCents,
          paidCents: netPaidCents,
          voidedRemainingCents: remainingCents,
          reason,
          applicantUserId: claim.applicantUserId ?? claim.handledByUserId,
          extraMetadata: {
            claimType: claim.claimType,
            mode: isFullVoid ? "full_unpaid_void" : "short_close_standalone"
          }
        });

        return {
          claimType: claim.claimType,
          response: {
            id: claim.id,
            code: claim.code,
            status: nextStatus,
            paidAmountCents: moneyCentsToApi(netPaidCents),
            voidedRemainingAmountCents: moneyCentsToApi(nextVoidedCents),
            closedShortAt: now.toISOString(),
            closedShortReason: reason
          }
        };
      }),
      "作废费用未付余额遇到并发变化，请刷新后重试"
    );

    afterVoidRemainingCommitted();
    if (this.files && result.claimType === "reimbursement" && result.response.status === "paid") {
      await this.ensureReimbursementFinalPaymentPdf(claimId, actorUserId).catch(async () => {
        await this.audit.record(this.prisma, {
          actorUserId,
          action: "expense_claim.reimbursement.final_pdf.generation_failed",
          businessType: "expense_claim",
          businessId: claimId,
          metadata: {}
        });
      });
    }
    if (this.files && result.claimType === "loan" && result.response.status === "disbursed") {
      await this.ensureLoanFinalDisbursementPdf(claimId, actorUserId).catch(async () => {
        await this.audit.record(this.prisma, {
          actorUserId,
          action: "expense_claim.loan.final_pdf.generation_failed",
          businessType: "expense_claim",
          businessId: claimId,
          metadata: {}
        });
      });
    }
    return result.response;
  }

  private async assertSameExpenseClaimVoidRemainingReplay(
    tx: Prisma.TransactionClient,
    claim: {
      id: string;
      voidedRemainingAmountCents?: bigint | null;
      closedShortAt?: Date | null;
      closedShortReason?: string | null;
    },
    target: { executionId?: string; loanEntryId?: string },
    requested: { voidRemainingAfterPayment: boolean; voidRemainingReason: string },
    conflictMessage: string
  ): Promise<void> {
    const claimWasShortClosed =
      claim.closedShortAt != null || (claim.voidedRemainingAmountCents ?? 0n) > 0n;
    let didVoidOnThisOperation = false;
    if (claimWasShortClosed) {
      const auditClient = (tx as unknown as {
        auditLog?: {
          findFirst?: (args: Record<string, unknown>) => Promise<{ metadata?: unknown } | null>;
        };
      }).auditLog;
      if (typeof auditClient?.findFirst === "function") {
        const voidAudit = await auditClient.findFirst({
          where: {
            action: "expense_claim.remaining_voided",
            businessType: "expense_claim",
            businessId: claim.id
          },
          orderBy: { createdAt: "desc" },
          select: { metadata: true }
        });
        if (voidAudit) {
          const meta =
            voidAudit.metadata && typeof voidAudit.metadata === "object" && !Array.isArray(voidAudit.metadata)
              ? (voidAudit.metadata as Record<string, unknown>)
              : null;
          if (target.executionId && meta && typeof meta.triggeredByExecutionId === "string") {
            didVoidOnThisOperation = meta.triggeredByExecutionId === target.executionId;
          } else if (target.loanEntryId && meta && typeof meta.triggeredByLoanEntryId === "string") {
            didVoidOnThisOperation = meta.triggeredByLoanEntryId === target.loanEntryId;
          } else {
            didVoidOnThisOperation = false;
          }
        } else {
          didVoidOnThisOperation = true;
        }
      } else {
        didVoidOnThisOperation = true;
      }
    }
    if (requested.voidRemainingAfterPayment !== didVoidOnThisOperation) {
      throw new ConflictException(conflictMessage);
    }
    if (
      requested.voidRemainingAfterPayment &&
      (claim.closedShortReason ?? "").trim() !== requested.voidRemainingReason
    ) {
      throw new ConflictException(conflictMessage);
    }
  }

  private async appendVoidRemainingOperatingCorrection(
    tx: Prisma.TransactionClient,
    claim: {
      id: string;
      code: string;
      claimType: string;
      projectId: string | null;
      companyEntityId: string | null;
      costBearingCompanySpecified?: boolean;
      costBearingCompanyEntityId?: string | null;
      actualPurchaseBatchId?: string | null;
      incidentalExpenseCategory?: string | null;
      applicantUserId: string | null;
      applicantNameSnapshot: string;
      applicantPhoneSnapshot?: string | null;
      payeeNameSnapshot?: string | null;
    },
    voidedCents: bigint,
    actorUserId: string,
    reason: string,
    confirmedAt: Date
  ): Promise<void> {
    if (
      !this.operatingLedger ||
      !claim.projectId ||
      voidedCents <= 0n ||
      (claim.claimType !== "reimbursement" && claim.claimType !== "incidental_expense") ||
      typeof tx.operatingFact?.findUnique !== "function"
    ) {
      return;
    }
    const original = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
          sourceBusinessId: claim.id
        }
      },
      select: {
        id: true,
        operatingLedgerEffectiveDateSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true
      }
    });
    if (
      !original ||
      !original.affiliateAssignmentId ||
      !original.affiliateBusinessPartyVersionId ||
      !original.affiliateNameSnapshot
    ) {
      return;
    }

    let correctionBusinessId = `${claim.id}:void_remaining`;
    const existingCorrection = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
          sourceBusinessId: correctionBusinessId
        }
      },
      select: { id: true }
    });
    if (existingCorrection) {
      if (typeof tx.operatingFact.findMany !== "function") {
        return;
      }
      const existingList = await tx.operatingFact.findMany({
        where: {
          projectId: claim.projectId,
          sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
          entryKind: "correction",
          OR: [
            { sourceBusinessId: correctionBusinessId },
            { sourceBusinessId: { startsWith: `${claim.id}:void_remaining:` } }
          ]
        },
        select: { id: true }
      });
      correctionBusinessId = `${claim.id}:void_remaining:${existingList.length + 1}`;
    }

    const reimbursementLines =
      claim.claimType === "reimbursement" &&
      typeof tx.expenseClaimLine?.findMany === "function"
        ? await tx.expenseClaimLine.findMany({
            where: { expenseClaimId: claim.id },
            select: { expenseCategory: true, amountCents: true },
            orderBy: { sortOrder: "asc" }
          })
        : undefined;
    const snapshot = buildExpenseClaimVoidRemainingOperatingSnapshot({
      claim: {
        ...claim,
        projectId: claim.projectId
      },
      originalFact: {
        id: original.id,
        operatingLedgerEffectiveDateSnapshot: original.operatingLedgerEffectiveDateSnapshot,
        affiliateAssignmentId: original.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
        affiliateNameSnapshot: original.affiliateNameSnapshot,
        affiliateCreditCodeSnapshot: original.affiliateCreditCodeSnapshot
      },
      voidedCents,
      actorUserId,
      reason,
      confirmedAt,
      sourceBusinessId: correctionBusinessId,
      reimbursementLines
    });
    const mapped = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(
      snapshot
    );
    await this.operatingLedger.appendConfirmedSourceInTransaction(
      tx,
      mapped.input,
      actorUserId,
      "correction"
    );
  }

  async reversePaymentExecution(
    claimId: string,
    executionId: string,
    actorUserId: string,
    input: ReverseExpenseClaimPaymentExecutionDto
  ) {
    const reason = requiredText(input.reason, "冲销原因不能为空");
    const password = input.confirmationPassword?.trim();
    if (!this.auth || !password) {
      throw new BadRequestException("冲销报销实付记录需要当前登录密码确认");
    }
    const idempotencyKey = input.idempotencyKey?.trim() || randomUUID();
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;

    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, password)
        : (await this.auth.confirmPassword(actorUserId, password), null);

    return translateProjectOperatingSerializationConflict(
      withSerializableRetry(this.prisma, async (tx) => {
        if (preparedPassword) {
          await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
        }

        const hasTxClaimFindUnique =
          typeof (tx as { expenseClaim?: { findUnique?: unknown } }).expenseClaim?.findUnique === "function";
        const preReadClaim = hasTxClaimFindUnique
          ? await tx.expenseClaim.findUnique({
              where: { id: claimId },
              select: { id: true, projectId: true }
            })
          : null;
        const preReadProjectId = preReadClaim?.projectId ?? null;
        if (preReadProjectId) {
          await lockMasterDataRow(tx, "Project", preReadProjectId);
        }

        const claims = await tx.$queryRaw<Array<{
          id: string;
          code: string;
          claimType: string;
          status: string;
          projectId: string | null;
          companyEntityId: string | null;
          companyPayableAmountCents: bigint;
          fundedAmountCents: bigint;
          voidedRemainingAmountCents: bigint;
          closedShortAt: Date | null;
        }>>(Prisma.sql`
          SELECT "id", "code", "claimType", "status", "projectId", "companyEntityId",
                 "companyPayableAmountCents", "fundedAmountCents",
                 "voidedRemainingAmountCents", "closedShortAt"
          FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
        const claim = claims[0];
        if (!claim) {
          throw new NotFoundException("费用报销申请不存在");
        }
        if (
          hasTxClaimFindUnique &&
          (preReadClaim?.id !== claim.id || claim.projectId !== preReadProjectId)
        ) {
          throw new ConflictException("报销单所属项目范围已变化，请刷新后重试");
        }
        if (claim.claimType !== "reimbursement") {
          throw new BadRequestException("仅常规费用报销单支持冲销实付记录");
        }
        if (claim.closedShortAt != null || (claim.voidedRemainingAmountCents ?? 0n) > 0n) {
          throw new ConflictException("该费用报销单已按实结清并作废剩余额度，禁止再冲销实付记录");
        }

        const execution = await tx.expenseClaimPaymentExecution.findFirst({
          where: { id: executionId, expenseClaimId: claim.id },
          include: {
            registeredOperationalPayment: {
              include: {
                allocations: true,
                registration: { select: { id: true, version: true } },
                account: {
                  include: { publicCashCustody: true }
                },
                repayments: {
                  where: { status: { in: ["submitted", "approved", "completed"] } },
                  select: { id: true }
                },
                expensePublicCashCosts: {
                  include: {
                    confirmations: {
                      where: { status: "confirmed" },
                      select: { id: true }
                    }
                  }
                }
              }
            }
          }
        });
        if (!execution) {
          throw new NotFoundException("待冲销的报销实付记录不存在");
        }

        if (execution.status === "reversed") {
          if (
            execution.reversalIdempotencyKey === idempotencyKey &&
            execution.reversedByUserId === actorUserId &&
            execution.reversalReason === reason
          ) {
            return {
              executionId: execution.id,
              expenseClaimId: claim.id,
              paidAmountCents: moneyCentsToApi(claim.fundedAmountCents),
              status: claim.status,
              reversalRegistrationId: execution.reversalRegistrationId,
              replayed: true
            };
          }
          throw new ConflictException("该笔报销实付记录已冲销，无需重复操作");
        }

        if (typeof tx.expenseClaimPaymentExecution.findUnique === "function") {
          const usedKey = await tx.expenseClaimPaymentExecution.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            select: { id: true }
          });
          if (usedKey && usedKey.id !== execution.id) {
            throw new ConflictException("冲销请求标识已用于其他实付记录，请刷新后重试");
          }
        }

        const roles = await currentFundCompanyRoles(tx, actorUserId);
        const op = execution.registeredOperationalPayment;
        const isPublicCash = Boolean(op && (op.account?.kind === "public_cash" || op.actualPayerCompanyId === null));
        if (isPublicCash) {
          const isCustodian =
            roles.includes("comprehensive_director") &&
            op?.account?.publicCashCustody?.currentCustodianId === actorUserId;
          if (!isCustodian) {
            throw new ForbiddenException("公共现金报销实付冲销仅限在任综合部主管办理");
          }
        } else if (!roles.includes("finance_director")) {
          throw new ForbiddenException("对公户报销实付冲销仅限财务主管办理");
        }

        const existingRefundCount =
          typeof tx.paymentExecutionRefund?.count === "function"
            ? await tx.paymentExecutionRefund.count({
                where: {
                  executionType: "expense_claim_payment_execution",
                  expenseClaimPaymentExecutionId: execution.id
                }
              })
            : (
                await tx.paymentExecutionRefund.aggregate({
                  where: {
                    executionType: "expense_claim_payment_execution",
                    expenseClaimPaymentExecutionId: execution.id
                  },
                  _sum: { amountCents: true }
                })
              )._sum.amountCents
              ? 1
              : 0;
        if (existingRefundCount > 0) {
          throw new ConflictException("该笔实付已存在生效退款记录，禁止直接冲销实付");
        }

        if (op?.repayments && op.repayments.length > 0) {
          throw new ConflictException("该笔代付已关联公司互转归还记录，请先处理对应公司互转后再冲销");
        }
        if (op?.expensePublicCashCosts?.some((link) => (link.confirmations?.length ?? 0) > 0)) {
          throw new ConflictException("该笔公共现金实付已关联成本归属确认记录，暂不可直接冲销");
        }

        const now = new Date();
        let reversalRegistrationId: string | null = null;
        if (op && op.openingTreatment !== "included_in_opening" && op.registrationId) {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${op.accountId} FOR UPDATE`);

          const pendingReview = await tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: op.accountId, status: "pending_review" },
            select: { id: true }
          });
          if (pendingReview) {
            throw new ConflictException("该资金账户存在待复核的余额核对更正，暂不可冲销报销实付");
          }

          const current = await tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: op.accountId, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: true }
          });
          if (!current || current.balanceYuan === null) {
            throw new ConflictException("资金账户余额未核对，暂不可冲销报销实付");
          }
          if (expectedRegistrationId && current.id !== expectedRegistrationId) {
            throw new ConflictException("资金账户余额核对版本已变化，请刷新后重试");
          }

          const originReg = op.registration ?? await tx.fundAccountBalanceRegistration.findUnique({
            where: { id: op.registrationId },
            select: { id: true, version: true }
          });
          if (!originReg) {
            throw new ConflictException("原实付缺少资金扣减登记版本，无法自动冲销回补");
          }
          if (await hasSubsequentConfirmedCorrection(tx, op.accountId, originReg.version)) {
            throw new ConflictException("该笔实付之后账户已完成新的余额核对更正，为避免与最新核对余额冲突，禁止直接冲销回补余额，请通过余额核对更正处理");
          }

          if (!op.allocations.length) {
            throw new ConflictException("原实付缺少资金来源扣减明细，无法自动冲销回补");
          }

          const [originRegSources, lineageBatches] = await Promise.all([
            tx.fundAccountSourceBatch.findMany({
              where: { registrationId: op.registrationId },
              select: { id: true, previousSourceBatchId: true }
            }),
            tx.fundAccountSourceBatch.findMany({
              where: {
                registration: {
                  accountId: op.accountId,
                  status: "confirmed",
                  version: { gte: originReg.version }
                }
              },
              select: { id: true, previousSourceBatchId: true }
            })
          ]);

          const originChildByPrev = new Map<string, string>();
          for (const batch of originRegSources) {
            if (batch.previousSourceBatchId) {
              originChildByPrev.set(batch.previousSourceBatchId, batch.id);
            }
          }
          const currentSourceIds = current.sources.map((source) => source.id);
          const restoreByBatchId = new Map<string, Prisma.Decimal>();
          let restoreSum = new RegisteredBalanceDecimal(0);

          for (const alloc of op.allocations) {
            const originChildId = originChildByPrev.get(alloc.sourceBatchId);
            if (!originChildId) {
              throw new ConflictException("原实付扣减的来源批次记录不完整，无法自动冲销回补");
            }
            const descendants = findDescendantSourceBatchIds(originChildId, currentSourceIds, lineageBatches);
            if (descendants.length !== 1) {
              throw new ConflictException("原实付扣减的来源批次已拆分或已核对调整，无法自动冲销回补");
            }
            const targetId = descendants[0]!;
            const allocYuan = new RegisteredBalanceDecimal(alloc.amountCents.toString()).div(100);
            restoreByBatchId.set(
              targetId,
              (restoreByBatchId.get(targetId) ?? new RegisteredBalanceDecimal(0)).plus(allocYuan)
            );
            restoreSum = restoreSum.plus(allocYuan);
          }

          const expectedYuan = new RegisteredBalanceDecimal(execution.amountCents.toString()).div(100);
          if (!restoreSum.eq(expectedYuan)) {
            throw new ConflictException("冲销回补来源合计与原报销实付金额不一致，无法办理冲销");
          }

          await tx.registeredFundAccount.update({
            where: { id: op.accountId },
            data: { writeRevision: { increment: 1 } }
          });
          const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
            where: { accountId: op.accountId },
            orderBy: { version: "desc" }
          });
          const reversalReg = await tx.fundAccountBalanceRegistration.create({
            data: {
              kind: "expense_payment_reversal",
              status: "confirmed",
              accountId: op.accountId,
              previousRegistrationId: current.id,
              version: latest.version + 1,
              balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).plus(expectedYuan),
              coveredExecutionIds: current.coveredExecutionIds,
              asOfDate: current.asOfDate,
              evidenceReference: claim.code,
              reconciliationNote: "常规报销实付冲销回补",
              reason: `报销实付冲销回补（${claim.code}）：${reason}`,
              idempotencyKey: `expense-payment-reversal:${idempotencyKey}`,
              payloadFingerprint: createHash("sha256")
                .update(JSON.stringify([execution.id, op.accountId, execution.amountCents.toString(), reason]))
                .digest("hex"),
              createdByUserId: actorUserId,
              confirmedByUserId: actorUserId,
              confirmedAt: now
            }
          });
          await tx.fundAccountSourceBatch.createMany({
            data: current.sources.map((source) => ({
              id: randomUUID(),
              registrationId: reversalReg.id,
              lineNo: source.lineNo,
              previousSourceBatchId: source.id,
              sourceStatus: source.sourceStatus,
              sourceName: source.sourceName,
              projectStatus: source.projectStatus,
              projectId: source.projectId,
              amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).plus(
                restoreByBatchId.get(source.id) ?? 0
              )
            }))
          });
          reversalRegistrationId = reversalReg.id;
        }

        await tx.expenseClaimPaymentExecution.update({
          where: { id: execution.id },
          data: {
            status: "reversed",
            reversedAt: now,
            reversedByUserId: actorUserId,
            reversalReason: reason,
            reversalRegistrationId,
            reversalIdempotencyKey: idempotencyKey
          }
        });

        if (typeof tx.$executeRaw === "function") {
          await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."ExpenseClaimPaymentExecution_reversal_check" IMMEDIATE`);
          if (reversalRegistrationId) {
            await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."FundAccountBalanceRegistration_expense_payment_reversal",
              public."FundAccountBalanceRegistration_conserve",
              public."FundAccountSourceBatch_conserve" IMMEDIATE`);
          }
        }

        const remainingExecutions = await tx.expenseClaimPaymentExecution.findMany({
          where: { expenseClaimId: claim.id, status: "confirmed" },
          select: { id: true, amountCents: true }
        });
        const nextFundedAmountCents = remainingExecutions.reduce((sum, row) => sum + row.amountCents, 0n);
        const remainingIds = remainingExecutions.map((row) => row.id);
        const remainingRefunded = remainingIds.length
          ? (
              await tx.paymentExecutionRefund.aggregate({
                where: {
                  executionType: "expense_claim_payment_execution",
                  expenseClaimPaymentExecutionId: { in: remainingIds }
                },
                _sum: { amountCents: true }
              })
            )._sum.amountCents ?? 0n
          : 0n;
        const nextCapacity = projectClaimPaymentCapacity({
          payableCents: claim.companyPayableAmountCents,
          fundedCents: nextFundedAmountCents,
          refundedCents: remainingRefunded
        });
        await tx.expenseClaim.update({
          where: { id: claim.id },
          data: {
            fundedAmountCents: nextFundedAmountCents,
            status: nextCapacity.status
          }
        });

        // 冲销实付后以纯 UPDATE 标记旧付讫/放款归档 PDF 与档案索引失效（零 DELETE 兼容 jiangkong_runtime 最小权限，保留 FileObject 与 approval_form 审批单）
        const staleFinalPdfs =
          typeof tx.pdfDocument?.findMany === "function"
            ? await tx.pdfDocument.findMany({
                where: {
                  businessType: "expense_claim",
                  businessId: claim.id,
                  templateKey: { in: [...EXPENSE_CLAIM_FINAL_PDF_TEMPLATE_KEYS] }
                },
                select: { id: true, fileId: true, templateKey: true }
              })
            : [];
        const stalePdfDocumentIds = staleFinalPdfs.map((row) => row.id);
        const staleFileIds = [...new Set(staleFinalPdfs.map((row) => row.fileId))];
        const staleTemplateKeys = [...new Set(staleFinalPdfs.map((row) => row.templateKey))];
        const staleArchiveRecords =
          staleFileIds.length > 0 && typeof tx.archiveRecord?.findMany === "function"
            ? await tx.archiveRecord.findMany({
                where: {
                  businessType: "expense_claim",
                  businessId: claim.id,
                  fileId: { in: staleFileIds }
                },
                select: { id: true, fileId: true }
              })
            : [];
        const staleArchiveRecordIds = staleArchiveRecords.map((row) => row.id);
        const supersededTemplateKeys: string[] = [];
        for (const templateKey of EXPENSE_CLAIM_FINAL_PDF_TEMPLATE_KEYS) {
          const matchingIds = staleFinalPdfs
            .filter((row) => row.templateKey === templateKey)
            .map((row) => row.id);
          if (matchingIds.length === 0) continue;
          const supersededKey = `${templateKey}${SUPERSEDED_ARCHIVE_SUFFIX}`;
          supersededTemplateKeys.push(supersededKey);
          await tx.pdfDocument.updateMany({
            where: {
              id: { in: matchingIds },
              businessType: "expense_claim",
              businessId: claim.id,
              templateKey
            },
            data: { templateKey: supersededKey }
          });
        }
        const supersededArchiveBusinessType = `expense_claim${SUPERSEDED_ARCHIVE_SUFFIX}`;
        if (staleArchiveRecordIds.length > 0) {
          await tx.archiveRecord.updateMany({
            where: {
              id: { in: staleArchiveRecordIds },
              businessType: "expense_claim",
              businessId: claim.id
            },
            data: { businessType: supersededArchiveBusinessType }
          });
        }
        if (stalePdfDocumentIds.length > 0 || staleArchiveRecordIds.length > 0) {
          await this.audit.record(tx, {
            actorUserId,
            action: "expense_claim.reimbursement.final_pdf.invalidate",
            businessType: "expense_claim",
            businessId: claim.id,
            metadata: {
              executionId: execution.id,
              reason,
              pdfDocumentIds: stalePdfDocumentIds,
              archiveRecordIds: staleArchiveRecordIds,
              fileIds: staleFileIds,
              templateKeys: staleTemplateKeys,
              supersededTemplateKeys,
              supersededBusinessType: staleArchiveRecordIds.length > 0 ? supersededArchiveBusinessType : null
            }
          });
        }

        if (claim.projectId && this.operatingLedger && typeof tx.operatingFact?.findUnique === "function") {
          const originalFact = await tx.operatingFact.findUnique({
            where: {
              sourceType_sourceBusinessId: {
                sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
                sourceBusinessId: execution.id
              }
            },
            include: { impacts: true }
          });
          if (
            originalFact &&
            originalFact.affiliateAssignmentId &&
            originalFact.affiliateBusinessPartyVersionId &&
            originalFact.affiliateNameSnapshot
          ) {
            const reversalBusinessId = `${execution.id}:reversal`;
            const existingRevFact = await tx.operatingFact.findUnique({
              where: {
                sourceType_sourceBusinessId: {
                  sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
                  sourceBusinessId: reversalBusinessId
                }
              },
              select: { id: true }
            });
            if (!existingRevFact) {
              const reversedImpacts: AppendOperatingFactInput["impacts"] = originalFact.impacts.map((imp) => {
                // 经营账 reversal 严格要求保留原 sourceImpactKey 与原合法 impactKind（含 public_cash_funds_decrease），仅反转 direction
                const reversedDirection: "increase" | "decrease" | "notice" =
                  imp.direction === "decrease"
                    ? "increase"
                    : imp.direction === "increase"
                      ? "decrease"
                      : "notice";
                return {
                  idempotencyKey: `${EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE}:${reversalBusinessId}:${imp.sourceImpactKey}`,
                  sourceImpactKey: imp.sourceImpactKey,
                  impactKind: imp.impactKind as AppendOperatingFactInput["impacts"][number]["impactKind"],
                  amountCents: imp.amountCents ?? execution.amountCents,
                  direction: reversedDirection,
                  ...(imp.subjectRole && imp.subjectKind && imp.subjectId
                    ? {
                        subjectRole: imp.subjectRole as AppendOperatingFactInput["impacts"][number]["subjectRole"],
                        subject: {
                          kind: imp.subjectKind as NonNullable<AppendOperatingFactInput["impacts"][number]["subject"]>["kind"],
                          id: imp.subjectId
                        }
                      }
                    : {}),
                  ...(imp.costCategoryCode
                    ? { costCategoryCode: imp.costCategoryCode as AppendOperatingFactInput["impacts"][number]["costCategoryCode"] }
                    : {}),
                  ...(imp.fundPurpose ? { fundPurpose: imp.fundPurpose } : {}),
                  description: `冲销报销实付（${claim.code}）：${reason}`
                };
              });
              const subjects: AppendOperatingFactInput["subjects"] = {};
              if (originalFact.actualPayerSubjectKind && originalFact.actualPayerSubjectId) {
                subjects.actualPayer = {
                  kind: originalFact.actualPayerSubjectKind as NonNullable<AppendOperatingFactInput["subjects"]["actualPayer"]>["kind"],
                  id: originalFact.actualPayerSubjectId
                };
              }
              if (originalFact.payeeSubjectKind && originalFact.payeeSubjectId) {
                subjects.payee = {
                  kind: originalFact.payeeSubjectKind as NonNullable<AppendOperatingFactInput["subjects"]["payee"]>["kind"],
                  id: originalFact.payeeSubjectId
                };
              }
              if (originalFact.debtorSubjectKind && originalFact.debtorSubjectId) {
                subjects.debtor = {
                  kind: originalFact.debtorSubjectKind as NonNullable<AppendOperatingFactInput["subjects"]["debtor"]>["kind"],
                  id: originalFact.debtorSubjectId
                };
              }
              for (const imp of originalFact.impacts) {
                if (!subjects.payee && imp.subjectRole === "payee" && imp.subjectKind && imp.subjectId) {
                  subjects.payee = { kind: imp.subjectKind as NonNullable<AppendOperatingFactInput["subjects"]["payee"]>["kind"], id: imp.subjectId };
                } else if (!subjects.actualPayer && imp.subjectRole === "actual_payer" && imp.subjectKind && imp.subjectId) {
                  subjects.actualPayer = { kind: imp.subjectKind as NonNullable<AppendOperatingFactInput["subjects"]["actualPayer"]>["kind"], id: imp.subjectId };
                }
              }
              if (!subjects.actualPayer) {
                if (isPublicCash) {
                  subjects.actualPayer = { kind: "public_cash", id: "public_cash" };
                } else if (op?.actualPayerCompanyId) {
                  subjects.actualPayer = { kind: "participating_company", id: op.actualPayerCompanyId };
                }
              }
              const originalSnapshotObj =
                originalFact.sourceSnapshot &&
                typeof originalFact.sourceSnapshot === "object" &&
                !Array.isArray(originalFact.sourceSnapshot)
                  ? (originalFact.sourceSnapshot as Record<string, unknown>)
                  : null;
              const inheritedOpeningTreatment =
                op?.openingTreatment === "included_in_opening" ||
                originalSnapshotObj?.openingTreatment === "included_in_opening"
                  ? "included_in_opening"
                  : null;
              await this.operatingLedger.appendConfirmedSourceInTransaction(
                tx,
                {
                  projectId: claim.projectId,
                  sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
                  sourceBusinessId: reversalBusinessId,
                  sourceBusinessCode: `${claim.code}/实付冲销/${execution.id}`,
                  sourceVersion: 2,
                  idempotencyKey: `${EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE}:${reversalBusinessId}`,
                  adjustsFactId: originalFact.id,
                  occurredAt: now,
                  confirmedAt: now,
                  confirmedByUserId: actorUserId,
                  factKind: "downstream_payment",
                  operatingLevel: "project",
                  evidenceLevel: "A",
                  amountCents: execution.amountCents,
                  currencyCode: "CNY",
                  direction: "inflow",
                  isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
                    now,
                    originalFact.operatingLedgerEffectiveDateSnapshot
                  ),
                  affiliateAssignmentId: originalFact.affiliateAssignmentId,
                  affiliateBusinessPartyVersionId: originalFact.affiliateBusinessPartyVersionId,
                  affiliateNameSnapshot: originalFact.affiliateNameSnapshot,
                  ...(originalFact.affiliateCreditCodeSnapshot
                    ? { affiliateCreditCodeSnapshot: originalFact.affiliateCreditCodeSnapshot }
                    : {}),
                  sourceSnapshot: sourceJson({
                    formalStatus: "confirmed",
                    claimId: claim.id,
                    expenseClaimId: claim.id,
                    executionId: execution.id,
                    originalOperatingFactId: originalFact.id,
                    ...(inheritedOpeningTreatment
                      ? { openingTreatment: inheritedOpeningTreatment }
                      : {}),
                    reason
                  }),
                  basisSnapshot: sourceJson({
                    authority: "expense_claim_payment_execution_reversal",
                    claimId: claim.id,
                    executionId: execution.id
                  }),
                  subjects,
                  impacts: reversedImpacts
                },
                actorUserId,
                "reversal"
              );
            }
          }
        }

        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.reimbursement.payment.reverse",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: {
            executionId: execution.id,
            amountCents: execution.amountCents.toString(),
            reason,
            reversalRegistrationId,
            openingTreatment: op?.openingTreatment ?? null,
            previousStatus: claim.status,
            nextStatus: nextCapacity.status,
            nextFundedAmountCents: nextFundedAmountCents.toString(),
            idempotencyKey
          }
        });

        return {
          executionId: execution.id,
          expenseClaimId: claim.id,
          paidAmountCents: moneyCentsToApi(nextFundedAmountCents),
          status: nextCapacity.status,
          reversalRegistrationId,
          replayed: false
        };
      }, { label: "expense_claim.payment.reverse" }),
      "报销实付冲销遇到并发状态变化，请刷新后重试"
    );
  }

  async generateReimbursementFinalPaymentPdf(claimId: string, actorUserId: string) {
    return this.ensureReimbursementFinalPaymentPdf(claimId, actorUserId);
  }

  private async ensureReimbursementFinalPaymentPdf(claimId: string, actorUserId: string) {
    if (!this.files) throw new ServiceUnavailableException("费用付讫凭证文件服务暂不可用，请稍后重试");
    const [claim, existingPdf, payments, linkedProcurements] = await Promise.all([
      this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: {
          id: true, code: true, claimType: true, status: true, companyEntityNameSnapshot: true, paymentSubjectNameSnapshot: true,
          projectId: true, applicantNameSnapshot: true, handledByNameSnapshot: true, payeeNameSnapshot: true, payeeAccountNameSnapshot: true,
          reason: true, requestedAmountCents: true, requestedAmountYuan: true, loanOffsetAmountCents: true,
          companyPayableAmountCents: true, fundedAmountCents: true
        }
      }),
      this.prisma.pdfDocument.findFirst({ where: { businessType: "expense_claim", businessId: claimId, templateKey: "expense_claim_final_payment_a5" } }),
      this.prisma.expenseClaimPaymentExecution.findMany({
        where: { expenseClaimId: claimId, status: "confirmed" },
        select: {
          id: true,
          paidAt: true, paymentMethod: true, amountCents: true, note: true,
          registeredOperationalPayment: { select: { actualPayerName: true } },
          paymentBatch: { select: { code: true, claimCount: true, totalAmountCents: true } }
        },
        orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }]
      }),
      loadLinkedProcurementsForClaims(this.prisma, [claimId])
    ]);
    if (!claim || claim.claimType !== "reimbursement") throw new NotFoundException("费用报销申请不存在");
    const paymentIds = payments.map((payment) => payment.id);
    const paymentRefunds = paymentIds.length
      ? await this.prisma.paymentExecutionRefund.findMany({
          where: {
            executionType: "expense_claim_payment_execution",
            expenseClaimPaymentExecutionId: { in: paymentIds }
          },
          select: { amountCents: true }
        })
      : [];
    const refundedCents = paymentRefunds.reduce((total, refund) => total + refund.amountCents, 0n);
    const capacity = projectClaimPaymentCapacity({
      payableCents: claim.companyPayableAmountCents,
      fundedCents: claim.fundedAmountCents,
      refundedCents
    });
    const executionNetPaidCents = payments.reduce((total, payment) => total + payment.amountCents, 0n) - refundedCents;
    if (
      claim.status !== "paid" ||
      payments.length === 0 ||
      claim.companyPayableAmountCents <= 0n ||
      capacity.netPaidCents !== claim.companyPayableAmountCents ||
      executionNetPaidCents !== claim.companyPayableAmountCents
    ) {
      throw new BadRequestException("公司补付全部完成后才能生成付讫凭证 PDF");
    }
    if (existingPdf) return { pdfDocumentId: existingPdf.id, fileId: existingPdf.fileId, existed: true };
    const project = claim.projectId
      ? await this.prisma.project.findUnique({ where: { id: claim.projectId }, select: { code: true, name: true } })
      : null;
    const claimLinkedProcurements = linkedProcurements.get(claim.id) ?? [];
    const linkedProcurementSummary = claimLinkedProcurements.length
      ? claimLinkedProcurements.map((item) => item.code).join("、")
      : undefined;
    const buffer = await renderExpenseClaimFinalPaymentPdf({
      claimType: "reimbursement",
      code: claim.code,
      companyName: claim.companyEntityNameSnapshot ?? (claim.projectId ? "归属本项目" : expensePaymentSubjectDisplayName(claim)),
      paymentSubjectName: expensePaymentSubjectDisplayName(claim),
      projectName: project ? `${project.code} · ${project.name}` : "",
      applicantName: claim.applicantNameSnapshot,
      handlerName: claim.handledByNameSnapshot,
      payeeName: claim.payeeNameSnapshot,
      payeeAccountName: claim.payeeAccountNameSnapshot,
      reason: claim.reason,
      requestedAmountCents: claim.requestedAmountCents,
      requestedAmountYuan: claim.requestedAmountYuan?.toFixed(4) ?? null,
      loanOffsetAmountCents: claim.loanOffsetAmountCents,
      companyPayableAmountCents: claim.companyPayableAmountCents,
      paidAmountCents: capacity.netPaidCents,
      ...(linkedProcurementSummary ? { linkedProcurementSummary } : {}),
      payments: payments.map((payment) => ({
        paidAt: payment.paidAt,
        paymentMethod: payment.paymentMethod,
        amountCents: payment.amountCents,
        note: payment.note,
        ...(payment.registeredOperationalPayment ? { actualPayerName: payment.registeredOperationalPayment.actualPayerName } : {}),
        ...(payment.paymentBatch ? { paymentBatch: payment.paymentBatch } : {})
      }))
    });
    const file = await this.files.uploadPrivateFile({ originalName: `${claim.code}-expense-claim-final-payment-a5.pdf`, mimeType: "application/pdf", sizeBytes: buffer.length, uploadedByUserId: actorUserId, buffer });
    return this.prisma.$transaction(async (tx) => {
      const latestClaim =
        typeof tx.$queryRaw === "function"
          ? (
              await tx.$queryRaw<Array<{ status: string }>>(
                Prisma.sql`SELECT "status" FROM "ExpenseClaim" WHERE "id" = ${claim.id} FOR SHARE`
              )
            )[0] ?? null
          : await tx.expenseClaim.findUnique({ where: { id: claim.id }, select: { status: true } });
      if (!latestClaim || latestClaim.status !== "paid") {
        throw new BadRequestException("公司补付全部完成后才能生成付讫凭证 PDF");
      }
      const duplicate = await tx.pdfDocument.findFirst({ where: { businessType: "expense_claim", businessId: claim.id, templateKey: "expense_claim_final_payment_a5" } });
      if (duplicate) return { pdfDocumentId: duplicate.id, fileId: duplicate.fileId, existed: true };
      const pdfDocument = await tx.pdfDocument.create({ data: { businessType: "expense_claim", businessId: claim.id, fileId: file.id, templateKey: "expense_claim_final_payment_a5" } });
      const archiveRecord = await tx.archiveRecord.create({ data: { businessType: "expense_claim", businessId: claim.id, fileId: file.id, departmentScope: "finance" } });
      await this.audit.record(tx, { actorUserId, action: "expense_claim.reimbursement.final_pdf.archive", businessType: "expense_claim", businessId: claim.id, metadata: { code: claim.code, fileId: file.id, pdfDocumentId: pdfDocument.id, archiveRecordId: archiveRecord.id } });
      return { pdfDocumentId: pdfDocument.id, fileId: file.id, existed: false };
    });
  }

  async recordLoanDisbursement(claimId: string, actorUserId: string, input: RecordLoanDisbursementDto) {
    const amountCents = positiveCents(input.amountCents, "放款金额必须大于零");
    const voucherFileId = requiredText(input.voucherFileId, "放款凭证必填");
    const paymentMethod = requiredText(input.paymentMethod, "放款方式必填");
    const paidAt = dateOnly(input.paidAt, "放款日期");
    const note = optionalText(input.note);
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    assertAttachedBankFeeAccountEligible(
      input.registeredFunding?.scopeKey,
      bankFeeCents,
      input.feeSourceAllocations
    );
    if (paidAt.toISOString().slice(0, 10) > chinaDateOnly(new Date())) throw new BadRequestException("放款日期不能晚于当前时间");
    if (!this.auth || !input.confirmationPassword?.trim()) {
      throw new BadRequestException("放款登记需要当前登录密码确认");
    }
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() ?? "";
    if (
      voidRemainingAfterPayment &&
      (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)
    ) {
      throw new BadRequestException("勾选作废剩余未放款额度时，请填写作废原因（2-500字）");
    }
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { expenseClaim?: { findUnique?: unknown } })?.expenseClaim?.findUnique === "function" &&
      typeof (this.prisma as unknown as { employeeProjectLoanEntry?: { findFirst?: unknown } })?.employeeProjectLoanEntry?.findFirst === "function";
    if (hasPreCheckPrisma) {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: {
          id: true,
          claimType: true,
          status: true,
          applicantUserId: true,
          applicantNameSnapshot: true,
          requestedAmountCents: true,
          fundedAmountCents: true,
          voidedRemainingAmountCents: true,
          closedShortAt: true,
          closedShortReason: true
        }
      });
      if (claim === null) throw new NotFoundException("暂支备用金申请不存在");
      if (claim) {
        const preCheckBorrower = tryBuildEmployeeLoanBorrowerKey({
          userId: claim.applicantUserId,
          externalName: claim.applicantNameSnapshot
        });
        if (claim.claimType !== "loan" || !preCheckBorrower) {
          throw new BadRequestException("当前申请不支持登记暂支放款");
        }
        const existingEntry = await this.prisma.employeeProjectLoanEntry.findFirst({
          where: { voucherFileId, entryType: "disbursement" }
        });
        if (existingEntry) {
          const requestedOpeningTreatment =
            input.registeredFunding.openingTreatment === "included_in_opening"
              ? "included_in_opening"
              : "not_included";
          if (
            existingEntry.sourceExpenseClaimId !== claim.id ||
            existingEntry.amountCents !== amountCents ||
            existingEntry.balanceDeltaCents !== amountCents ||
            existingEntry.occurredAt.getTime() !== paidAt.getTime() ||
            existingEntry.createdByUserId !== actorUserId ||
            existingEntry.paymentMethod !== paymentMethod ||
            existingEntry.note !== note ||
            (existingEntry.openingTreatment ?? "not_included") !== requestedOpeningTreatment
          ) {
            throw new ConflictException("该放款凭证已绑定不同的暂支放款事实");
          }
          await this.assertSameExpenseClaimVoidRemainingReplay(
            this.prisma as unknown as Prisma.TransactionClient,
            claim,
            { loanEntryId: existingEntry.id },
            { voidRemainingAfterPayment, voidRemainingReason },
            "该放款凭证已绑定不同的暂支放款事实"
          );
        } else if (existingEntry === null) {
          if (typeof claim.status === "string" && !["approved_pending_disbursement", "partially_disbursed"].includes(claim.status)) {
            throw new BadRequestException("当前暂支单不可登记放款");
          }
          const preVoidedLoanCents =
            (claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n;
          if (typeof claim.requestedAmountCents === "bigint" && typeof claim.fundedAmountCents === "bigint" &&
              amountCents > claim.requestedAmountCents - preVoidedLoanCents - claim.fundedAmountCents) {
            throw new BadRequestException("放款金额超过暂支单剩余可放金额");
          }
        }
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), null);

    const result = await translateProjectOperatingSerializationConflict(
      withSerializableRetry(
        this.prisma,
        async (tx) => {
        if (preparedPassword) {
          await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
        }
        const hasTxClaimFindUnique =
          typeof (tx as { expenseClaim?: { findUnique?: unknown } }).expenseClaim?.findUnique === "function";
        const fundingScope = hasTxClaimFindUnique
          ? await tx.expenseClaim.findUnique({
              where: { id: claimId },
              select: { id: true, claimType: true, projectId: true }
            })
          : null;
        if (fundingScope?.projectId) {
          await lockActiveProjectForUpdate(tx, fundingScope.projectId);
        }
        const claims = await tx.$queryRaw<Array<{
          id: string;
          code: string;
          claimType: string;
          status: string;
          projectId: string | null;
          companyEntityId: string | null;
          applicantUserId: string | null;
          handledByUserId?: string | null;
          applicantNameSnapshot?: string | null;
          applicantPhoneSnapshot?: string | null;
          requestedAmountCents: bigint;
          fundedAmountCents: bigint;
          voidedRemainingAmountCents?: bigint;
          closedShortAt?: Date | null;
          closedShortReason?: string | null;
          loanFundingChannel: string | null;
        }>>(Prisma.sql`SELECT "id", "code", "claimType", "status", "projectId", "companyEntityId", "applicantUserId", "handledByUserId", "applicantNameSnapshot", "applicantPhoneSnapshot", "requestedAmountCents", "fundedAmountCents", "voidedRemainingAmountCents", "closedShortAt", "closedShortReason", "loanFundingChannel" FROM "ExpenseClaim" WHERE "id" = ${claimId} FOR UPDATE`);
        const claim = claims[0];
        if (!claim) throw new NotFoundException("暂支备用金申请不存在");
        if (
          hasTxClaimFindUnique &&
          (fundingScope?.id !== claim.id ||
            (fundingScope?.projectId ?? null) !== claim.projectId)
        ) {
          throw new ConflictException("暂支申请的项目资金范围已变化，请刷新后重试");
        }
        const borrower = claim.claimType === "loan"
          ? tryBuildEmployeeLoanBorrowerKey({
              userId: claim.applicantUserId,
              externalName: claim.applicantNameSnapshot
            })
          : null;
        if (claim.claimType !== "loan" || !borrower) {
          throw new BadRequestException("当前申请不支持登记暂支放款");
        }
        const existingEntry = await tx.employeeProjectLoanEntry.findFirst({
          where: { voucherFileId, entryType: "disbursement" }
        });
        if (existingEntry) {
          const requestedOpeningTreatment =
            input.registeredFunding.openingTreatment === "included_in_opening"
              ? "included_in_opening"
              : "not_included";
          if (
            existingEntry.sourceExpenseClaimId !== claim.id ||
            existingEntry.amountCents !== amountCents ||
            existingEntry.balanceDeltaCents !== amountCents ||
            existingEntry.occurredAt.getTime() !== paidAt.getTime() ||
            existingEntry.createdByUserId !== actorUserId ||
            existingEntry.paymentMethod !== paymentMethod ||
            existingEntry.note !== note ||
            (existingEntry.openingTreatment ?? "not_included") !== requestedOpeningTreatment
          ) {
            throw new ConflictException("该放款凭证已绑定不同的暂支放款事实");
          }
          await this.assertSameExpenseClaimVoidRemainingReplay(
            tx,
            claim,
            { loanEntryId: existingEntry.id },
            { voidRemainingAfterPayment, voidRemainingReason },
            "该放款凭证已绑定不同的暂支放款事实"
          );
          return {
            id: existingEntry.id,
            expenseClaimId: claim.id,
            loanAccountId: existingEntry.loanAccountId,
            amountCents: moneyCentsToApi(amountCents),
            fundedAmountCents: moneyCentsToApi(claim.fundedAmountCents),
            status: claim.status,
            replayed: true
          };
        }
        if (!["approved_pending_disbursement", "partially_disbursed"].includes(claim.status)) {
          throw new BadRequestException("当前暂支单不可登记放款");
        }
        const existingVoidedLoanCents =
          (claim as { voidedRemainingAmountCents?: bigint }).voidedRemainingAmountCents ?? 0n;
        const remainingLoanBeforeCents =
          claim.requestedAmountCents - existingVoidedLoanCents - claim.fundedAmountCents;
        if (amountCents > remainingLoanBeforeCents) {
          throw new BadRequestException("放款金额超过暂支单剩余可放金额");
        }
        if (voidRemainingAfterPayment && amountCents === remainingLoanBeforeCents) {
          throw new BadRequestException("本次放款已全额结清，无剩余未放款额度可作废");
        }
        const voucher = await tx.fileObject.findUnique({
          where: { id: voucherFileId },
          select: { id: true, uploadedByUserId: true }
        });
        if (!voucher) throw new NotFoundException("放款凭证不存在");
        if (voucher.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("放款凭证必须由放款登记人本人上传");
        }
        if (this.files) {
          await this.files.assertFileHasNoBusinessBinding(tx, voucherFileId);
        }

        const expectedChannel: LoanFundingChannel =
          claim.loanFundingChannel === "public_cash" ? "public_cash" : "company";
        const actorRoles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
        const actorGlobalRoles =
          expectedChannel === "public_cash" &&
          typeof (tx as { userPosition?: { findMany?: unknown } }).userPosition?.findMany === "function"
            ? await this.loadRoleKeys(tx, actorUserId)
            : undefined;
        const debited = await debitFundAccountForLoanDisbursement(tx, {
          claimId: claim.id,
          claimCode: claim.code,
          projectId: claim.projectId,
          expectedChannel,
          amountCents,
          paidAt,
          actorUserId,
          actorRoles,
          actorGlobalRoles,
          directorProxyReason: input.directorProxyReason,
          funding: input.registeredFunding
        });

        const scopeKey = claim.projectId ? `project:${claim.projectId}` : "general";
        if (typeof tx.$executeRaw === "function") {
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`employee-loan-account:${borrower.borrowerKey}:${scopeKey}`}, 0))`
          );
        }
        let accountRows = await tx.$queryRaw<Array<{
          id: string;
          fundedAmountCents: bigint;
          balanceAmountCents: bigint;
          borrowerPhoneSnapshot?: string | null;
        }>>(Prisma.sql`SELECT "id", "fundedAmountCents", "balanceAmountCents", "borrowerPhoneSnapshot" FROM "EmployeeProjectLoanAccount" WHERE "borrowerKey" = ${borrower.borrowerKey} AND "scopeKey" = ${scopeKey} FOR UPDATE`);
        let account = accountRows[0];
        const borrowerNameSnapshot =
          borrower.borrowerKind === "external_person"
            ? (borrower.normalizedName ?? normalizeOptionalSnapshot(claim.applicantNameSnapshot)!)
            : normalizeOptionalSnapshot(claim.applicantNameSnapshot);
        const borrowerPhoneSnapshot = normalizeOptionalSnapshot(claim.applicantPhoneSnapshot);
        if (!account) {
          const created = await tx.employeeProjectLoanAccount.create({
            data: {
              userId: borrower.borrowerKind === "system_user" ? claim.applicantUserId : null,
              borrowerKind: borrower.borrowerKind,
              borrowerKey: borrower.borrowerKey,
              borrowerNameSnapshot,
              borrowerPhoneSnapshot,
              projectId: claim.projectId,
              companyEntityId: null,
              scopeKey,
              fundedAmountCents: 0n,
              offsetAmountCents: 0n,
              repaidAmountCents: 0n,
              reservedOffsetAmountCents: 0n,
              balanceAmountCents: 0n
            },
            select: { id: true, fundedAmountCents: true, balanceAmountCents: true, borrowerPhoneSnapshot: true }
          });
          account = created;
          accountRows = await tx.$queryRaw<Array<{
            id: string;
            fundedAmountCents: bigint;
            balanceAmountCents: bigint;
            borrowerPhoneSnapshot?: string | null;
          }>>(Prisma.sql`SELECT "id", "fundedAmountCents", "balanceAmountCents", "borrowerPhoneSnapshot" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${created.id} FOR UPDATE`);
          account = accountRows[0]!;
        }

        const sequences = await tx.$queryRaw<Array<{ nextSequenceNo: bigint }>>(
          Prisma.sql`SELECT COALESCE(MAX("sequenceNo"), 0) + 1 AS "nextSequenceNo" FROM "EmployeeProjectLoanEntry" WHERE "loanAccountId" = ${account.id}`
        );
        const entry = await tx.employeeProjectLoanEntry.create({
          data: {
            loanAccountId: account.id,
            sequenceNo: sequences[0]!.nextSequenceNo,
            entryType: "disbursement",
            amountCents,
            balanceDeltaCents: amountCents,
            sourceExpenseClaimId: claim.id,
            voucherFileId,
            paymentMethod,
            fundingChannel: debited.fundingChannel,
            fundAccountId: debited.accountId,
            fundRegistrationId: debited.registrationId,
            openingTreatment: debited.openingTreatment,
            previousFundRegistrationId: debited.previousRegistrationId,
            openingReason: debited.openingReason,
            openingEvidence: debited.openingEvidence,
            occurredAt: paidAt,
            createdByUserId: actorUserId,
            note
          }
        });
        const phoneUpdate =
          borrower.borrowerKind === "external_person" &&
          !account.borrowerPhoneSnapshot &&
          borrowerPhoneSnapshot
            ? { borrowerPhoneSnapshot }
            : {};
        await tx.employeeProjectLoanAccount.update({
          where: { id: account.id },
          data: {
            fundedAmountCents: account.fundedAmountCents + amountCents,
            balanceAmountCents: account.balanceAmountCents + amountCents,
            ...phoneUpdate
          }
        });
        const fundedAmountCents = claim.fundedAmountCents + amountCents;
        const remainingAfterLoanCents =
          claim.requestedAmountCents - existingVoidedLoanCents - fundedAmountCents;
        const didVoidLoanRemaining =
          voidRemainingAfterPayment &&
          remainingAfterLoanCents > 0n &&
          existingVoidedLoanCents === 0n;
        const status =
          didVoidLoanRemaining || fundedAmountCents === claim.requestedAmountCents - existingVoidedLoanCents
            ? "disbursed"
            : "partially_disbursed";
        const voidedLoanNow = didVoidLoanRemaining ? new Date() : null;
        await tx.expenseClaim.update({
          where: { id: claim.id },
          data: {
            fundedAmountCents,
            status,
            ...(didVoidLoanRemaining
              ? {
                  voidedRemainingAmountCents: remainingAfterLoanCents,
                  closedShortAt: voidedLoanNow,
                  closedShortByUserId: actorUserId,
                  closedShortReason: voidRemainingReason
                }
              : {})
          }
        });
        if (didVoidLoanRemaining) {
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId,
            domainAction: "expense_claim.remaining_voided",
            businessType: "expense_claim",
            businessId: claim.id,
            code: claim.code,
            projectId: claim.projectId,
            originalApprovedCents: claim.requestedAmountCents,
            paidCents: fundedAmountCents,
            voidedRemainingCents: remainingAfterLoanCents,
            reason: voidRemainingReason,
            applicantUserId: claim.applicantUserId ?? claim.handledByUserId ?? null,
            extraMetadata: {
              claimType: "loan",
              triggeredByLoanEntryId: entry.id,
              mode: "short_close_on_payment"
            }
          });
        }

        let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
        if (bankFeeCents > 0n) {
          if (!this.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
            actorId: actorUserId,
            accountId: debited.accountId,
            expectedRegistrationId: debited.registrationId,
            sourceBusinessType: "employee_loan_disbursement",
            sourceBusinessId: entry.id,
            sourceBusinessCodeSnapshot: claim.code,
            bankFeeCents,
            openingTreatment:
              debited.openingTreatment === "included_in_opening"
                ? "included_in_opening"
                : "post_opening_deduct",
            occurredOn: chinaDateOnly(paidAt),
            feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
              input.feeSourceAllocations,
              debited.sourceBatchIdMap
            ),
            preferredSourceBatchIds: (
              debited.allocatedSourceBatchIds ??
              (input.registeredFunding.sourceAllocations ?? []).map((line) => line.sourceBatchId)
            ).map(
              (sourceBatchId) => debited.sourceBatchIdMap?.get(sourceBatchId) ?? sourceBatchId
            ),
            idempotencyKey: `employee-loan-bank-fee:${voucherFileId}`
          });
          if (feeRecord) {
            attachedBankFee = {
              id: feeRecord.id,
              code: feeRecord.code,
              amountCents: feeRecord.amountCents,
              registrationId: feeRecord.registrationId
            };
          }
        }

        if (
          claim.projectId &&
          debited.fundingChannel === "company" &&
          debited.companyEntityId &&
          (await this.isActiveProjectParticipatingCompany(
            tx,
            claim.projectId,
            debited.companyEntityId,
            paidAt
          ))
        ) {
          await this.appendOperatingEmployeeLoanEntry(tx, claim.projectId, entry.id, actorUserId);
        }

        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.loan.disbursement.record",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: {
            loanAccountId: account.id,
            loanEntryId: entry.id,
            amountCents: amountCents.toString(),
            fundingChannel: debited.fundingChannel,
            fundAccountId: debited.accountId,
            fundAccountName: debited.accountName,
            fundRegistrationId: debited.registrationId,
            openingTreatment: debited.openingTreatment,
            ...(debited.openingReason ? { openingReason: debited.openingReason } : {}),
            voucherFileId,
            paymentMethod,
            status,
            ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {}),
            ...paymentExecutionAuditMetadata(debited.authority)
          }
        });

        return {
          id: entry.id,
          expenseClaimId: claim.id,
          loanAccountId: account.id,
          amountCents: moneyCentsToApi(amountCents),
          fundedAmountCents: moneyCentsToApi(fundedAmountCents),
          fundAccountName: debited.accountName,
          fundingChannel: debited.fundingChannel,
          status,
          replayed: false
        };
      },
      { conflictMessage: "暂支放款遇到并发变化，请刷新后重试" }
      ),
      "暂支放款遇到并发变化，请刷新后重试"
    );

    if (voidRemainingAfterPayment && !result.replayed) {
      afterVoidRemainingCommitted();
    }
    if (result.status === "disbursed" && !result.replayed) {
      await this.ensureLoanFinalDisbursementPdf(claimId, actorUserId).catch(async () => {
        await this.audit.record(this.prisma, {
          actorUserId,
          action: "expense_claim.loan.final_pdf.generation_failed",
          businessType: "expense_claim",
          businessId: claimId,
          metadata: {}
        });
      });
    }
    return result;
  }

  async generateLoanFinalDisbursementPdf(claimId: string, actorUserId: string) {
    return this.ensureLoanFinalDisbursementPdf(claimId, actorUserId);
  }

  private async ensureLoanFinalDisbursementPdf(claimId: string, actorUserId: string) {
    if (!this.files) {
      throw new ServiceUnavailableException("暂支放款凭证文件服务暂不可用，请稍后重试");
    }
    const [claim, existingPdf, disbursements] = await Promise.all([
      this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: {
          id: true,
          code: true,
          claimType: true,
          status: true,
          companyEntityNameSnapshot: true,
          loanFundingChannel: true,
          projectId: true,
          applicantNameSnapshot: true,
          handledByNameSnapshot: true,
          payeeNameSnapshot: true,
          payeeAccountNameSnapshot: true,
          reason: true,
          requestedAmountCents: true,
          fundedAmountCents: true,
          voidedRemainingAmountCents: true
        }
      }),
      this.prisma.pdfDocument.findFirst({
        where: {
          businessType: "expense_claim",
          businessId: claimId,
          templateKey: "expense_claim_loan_final_disbursement_a5"
        }
      }),
      this.prisma.employeeProjectLoanEntry.findMany({
        where: { sourceExpenseClaimId: claimId, entryType: "disbursement" },
        select: {
          occurredAt: true,
          paymentMethod: true,
          amountCents: true,
          note: true,
          fundingChannel: true,
          fundAccountId: true
        },
        orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }]
      })
    ]);
    if (!claim || claim.claimType !== "loan") throw new NotFoundException("暂支备用金申请不存在");
    const voidedRemainingCents =
      (claim as { voidedRemainingAmountCents?: bigint | null }).voidedRemainingAmountCents ?? 0n;
    const effectiveDisbursableCents =
      claim.requestedAmountCents > voidedRemainingCents
        ? claim.requestedAmountCents - voidedRemainingCents
        : 0n;
    const totalDisbursed = disbursements.reduce((sum, entry) => sum + entry.amountCents, 0n);
    if (
      claim.status !== "disbursed" ||
      disbursements.length === 0 ||
      effectiveDisbursableCents <= 0n ||
      claim.fundedAmountCents !== effectiveDisbursableCents ||
      totalDisbursed !== effectiveDisbursableCents
    ) {
      throw new BadRequestException("暂支放款全部完成后才能生成放款凭证 PDF");
    }
    if (existingPdf) {
      return { pdfDocumentId: existingPdf.id, fileId: existingPdf.fileId, existed: true };
    }
    const accountIds = [...new Set(disbursements.flatMap((entry) => entry.fundAccountId ? [entry.fundAccountId] : []))];
    const [project, accounts] = await Promise.all([
      claim.projectId
        ? this.prisma.project.findUnique({ where: { id: claim.projectId }, select: { code: true, name: true } })
        : Promise.resolve(null),
      accountIds.length
        ? this.prisma.registeredFundAccount.findMany({
            where: { id: { in: accountIds } },
            select: { id: true, kind: true, company: { select: { name: true } } }
          })
        : Promise.resolve([])
    ]);
    const accountNameById = new Map(
      accounts.map((account) => [
        account.id,
        account.kind === "public_cash" ? "公共现金" : account.company?.name ?? "公司账户"
      ])
    );
    const buffer = await renderExpenseClaimFinalPaymentPdf({
      claimType: "loan",
      title: "暂支备用金放款凭证单",
      footerText: "放款凭证版：仅在暂支备用金全部放款登记完成后生成；放款事实、凭证与审批单均独立冻结，不得覆盖。",
      offsetLabel: "放款渠道",
      offsetValueText: claim.loanFundingChannel === "public_cash" ? "公共现金（现金放款）" : "公司账户（财务放款）",
      payableLabel: "批准放款",
      paidLabel: "实际放款",
      code: claim.code,
      companyName:
        claim.companyEntityNameSnapshot ??
        (claim.loanFundingChannel === "public_cash" ? "公共现金（现金放款）" : "公司账户（财务放款）"),
      paymentSubjectName: "详见下方放款明细",
      projectName: project ? `${project.code} · ${project.name}` : "无项目（公司日常）",
      applicantName: claim.applicantNameSnapshot,
      handlerName: claim.handledByNameSnapshot,
      payeeName: claim.payeeNameSnapshot,
      payeeAccountName: claim.payeeAccountNameSnapshot,
      reason: claim.reason,
      requestedAmountCents: claim.requestedAmountCents,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: effectiveDisbursableCents,
      paidAmountCents: totalDisbursed,
      payments: disbursements.map((entry) => ({
        paidAt: entry.occurredAt,
        paymentMethod: entry.paymentMethod ?? "未填写",
        amountCents: entry.amountCents,
        note: entry.note,
        actualPayerName: entry.fundAccountId
          ? accountNameById.get(entry.fundAccountId) ?? (entry.fundingChannel === "public_cash" ? "公共现金" : "公司账户")
          : claim.companyEntityNameSnapshot ?? "历史放款"
      }))
    });
    const file = await this.files.uploadPrivateFile({
      originalName: `${claim.code}-loan-final-disbursement-a5.pdf`,
      mimeType: "application/pdf",
      sizeBytes: buffer.length,
      uploadedByUserId: actorUserId,
      buffer
    });
    return this.prisma.$transaction(async (tx) => {
      const latestClaim =
        typeof tx.$queryRaw === "function"
          ? (
              await tx.$queryRaw<Array<{ status: string }>>(
                Prisma.sql`SELECT "status" FROM "ExpenseClaim" WHERE "id" = ${claim.id} FOR SHARE`
              )
            )[0] ?? null
          : await tx.expenseClaim.findUnique({
              where: { id: claim.id },
              select: { status: true }
            });
      if (!latestClaim || latestClaim.status !== "disbursed") {
        throw new BadRequestException("暂支放款全部完成后才能生成放款凭证 PDF");
      }
      const duplicate = await tx.pdfDocument.findFirst({
        where: {
          businessType: "expense_claim",
          businessId: claim.id,
          templateKey: "expense_claim_loan_final_disbursement_a5"
        }
      });
      if (duplicate) {
        return { pdfDocumentId: duplicate.id, fileId: duplicate.fileId, existed: true };
      }
      const pdfDocument = await tx.pdfDocument.create({
        data: {
          businessType: "expense_claim",
          businessId: claim.id,
          fileId: file.id,
          templateKey: "expense_claim_loan_final_disbursement_a5"
        }
      });
      const archiveRecord = await tx.archiveRecord.create({
        data: {
          businessType: "expense_claim",
          businessId: claim.id,
          fileId: file.id,
          departmentScope: "finance"
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "expense_claim.loan.final_pdf.archive",
        businessType: "expense_claim",
        businessId: claim.id,
        metadata: {
          code: claim.code,
          fileId: file.id,
          pdfDocumentId: pdfDocument.id,
          archiveRecordId: archiveRecord.id
        }
      });
      return { pdfDocumentId: pdfDocument.id, fileId: file.id, existed: false };
    });
  }

  async recordEmployeeLoanRepayment(
    claimId: string,
    actorUserId: string,
    input: RecordEmployeeLoanRepaymentDto
  ) {
    const amountCents = positiveCents(input.amountCents, "退还金额必须大于零");
    const repaidAt = dateOnly(input.repaidAt, "退还日期");
    const paymentMethod = requiredText(input.paymentMethod, "退还方式必填");
    const voucherFileId = requiredText(input.voucherFileId, "收款凭据必填");
    const accountScopeKey = requiredText(input.accountScopeKey, "请选择实际收款的资金账户");
    const expectedRegistrationId = requiredText(input.expectedRegistrationId, "请刷新页面核对最新账户余额版本");
    const note = optionalText(input.note);
    if (repaidAt.toISOString().slice(0, 10) > chinaDateOnly(new Date())) {
      throw new BadRequestException("退还日期不能晚于当前时间");
    }
    if (!this.auth || !input.confirmationPassword?.trim()) {
      throw new BadRequestException("登记余款退回需要当前登录密码确认");
    }
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { expenseClaim?: { findUnique?: unknown } })?.expenseClaim?.findUnique === "function" &&
      typeof (this.prisma as unknown as { employeeLoanRepayment?: { findFirst?: unknown } })?.employeeLoanRepayment?.findFirst === "function";
    if (hasPreCheckPrisma) {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: { id: true, claimType: true, status: true, applicantUserId: true, applicantNameSnapshot: true }
      });
      const preCheckBorrower = claim
        ? tryBuildEmployeeLoanBorrowerKey({
            userId: claim.applicantUserId,
            externalName: claim.applicantNameSnapshot
          })
        : null;
      if (claim === null || (claim && (claim.claimType !== "loan" || !preCheckBorrower))) {
        throw new NotFoundException("暂支备用金申请不存在");
      }
      if (claim && !["partially_disbursed", "disbursed"].includes(claim.status)) {
        throw new ConflictException("仅已放款或部分放款的暂支备用金单可以登记余款退回");
      }
      if (claim) {
        const existingRepayment = await this.prisma.employeeLoanRepayment.findFirst({ where: { voucherFileId } });
        if (existingRepayment) {
          throw new ConflictException("该收款凭据已绑定其他退还记录，请勿重复使用");
        }
        const voucher = await this.prisma.fileObject.findUnique({
          where: { id: voucherFileId },
          select: { id: true, uploadedByUserId: true }
        });
        if (voucher === null) throw new NotFoundException("收款凭据不存在");
        if (voucher && voucher.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("收款凭据必须由当前收款登记人本人上传");
        }
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), null);

    return translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
        if (preparedPassword) {
          await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
        }
        const claim = await tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: {
            id: true,
            code: true,
            claimType: true,
            status: true,
            projectId: true,
            companyEntityId: true,
            applicantUserId: true,
            applicantNameSnapshot: true
          }
        });
        const borrower = claim && claim.claimType === "loan"
          ? tryBuildEmployeeLoanBorrowerKey({
              userId: claim.applicantUserId,
              externalName: claim.applicantNameSnapshot
            })
          : null;
        if (!claim || claim.claimType !== "loan" || !borrower) {
          throw new NotFoundException("暂支备用金申请不存在");
        }
        if (!["partially_disbursed", "disbursed"].includes(claim.status)) {
          throw new ConflictException("仅已放款或部分放款的暂支备用金单可以登记余款退回");
        }
        const existingRepayment = await tx.employeeLoanRepayment.findFirst({
          where: { voucherFileId }
        });
        if (existingRepayment) {
          throw new ConflictException("该收款凭据已绑定其他退还记录，请勿重复使用");
        }
        const voucher = await tx.fileObject.findUnique({
          where: { id: voucherFileId },
          select: { id: true, uploadedByUserId: true }
        });
        if (!voucher) throw new NotFoundException("收款凭据不存在");
        if (voucher.uploadedByUserId !== actorUserId) {
          throw new BadRequestException("收款凭据必须由当前收款登记人本人上传");
        }
        if (this.files) {
          await this.files.assertFileHasNoBusinessBinding(tx, voucherFileId);
        }

        const primaryScopeKey = claim.projectId ? `project:${claim.projectId}` : "general";
        let accountRows = await tx.$queryRaw<Array<{
          id: string;
          companyEntityId?: string | null;
          repaidAmountCents: bigint;
          reservedOffsetAmountCents: bigint;
          balanceAmountCents: bigint;
        }>>(Prisma.sql`SELECT "id", "companyEntityId", "repaidAmountCents", "reservedOffsetAmountCents", "balanceAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "borrowerKey" = ${borrower.borrowerKey} AND "scopeKey" = ${primaryScopeKey} FOR UPDATE`);
        if (!accountRows.length && !claim.projectId && claim.companyEntityId) {
          accountRows = await tx.$queryRaw<Array<{
            id: string;
            companyEntityId?: string | null;
            repaidAmountCents: bigint;
            reservedOffsetAmountCents: bigint;
            balanceAmountCents: bigint;
          }>>(Prisma.sql`SELECT "id", "companyEntityId", "repaidAmountCents", "reservedOffsetAmountCents", "balanceAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "borrowerKey" = ${borrower.borrowerKey} AND "scopeKey" = ${`company:${claim.companyEntityId}`} FOR UPDATE`);
        }
        const account = accountRows[0];
        if (!account) {
          throw new BadRequestException("当前借款人尚未产生可退还的借款余额");
        }
        const availableToRepay = account.balanceAmountCents - account.reservedOffsetAmountCents;
        if (availableToRepay <= 0n) {
          throw new BadRequestException("当前借款余额已清零或已全部被在途报销冲账预留，无需退还");
        }
        if (amountCents > availableToRepay) {
          throw new BadRequestException(
            "退还金额超过当前可退余额（已扣除正在审批中的报销预留冲抵金额）"
          );
        }

        const actorRoles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
        const confirmedAt = new Date();
        const repayment = await tx.employeeLoanRepayment.create({
          data: {
            loanAccountId: account.id,
            amountCents,
            repaidAt,
            paymentMethod,
            voucherFileId,
            status: "confirmed",
            recordedByUserId: actorUserId,
            confirmedByUserId: actorUserId,
            confirmedAt,
            confirmationNote: note
          }
        });

        const credited = await creditFundAccountForLoanRepayment(tx, {
          claimId: claim.id,
          claimCode: claim.code,
          repaymentId: repayment.id,
          projectId: claim.projectId,
          accountScopeKey,
          expectedRegistrationId,
          amountCents,
          repaidAt,
          actorUserId,
          actorRoles
        });

        let shouldAppendOperatingRepayment = false;
        if (claim.projectId) {
          const projectOperating =
            typeof tx.project?.findUnique === "function"
              ? await tx.project.findUnique({
                  where: { id: claim.projectId },
                  select: { operatingLedgerEffectiveDate: true }
                })
              : null;
          const operatingEnabled = Boolean(projectOperating?.operatingLedgerEffectiveDate);
          if (typeof tx.employeeProjectLoanEntry?.findMany === "function") {
            const existingEntries = (await tx.employeeProjectLoanEntry.findMany({
              where: {
                loanAccountId: account.id,
                entryType: { in: ["disbursement", "offset", "repayment", "reversal"] }
              },
              orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
            })) ?? [];
            const priorState = await analyzeEmployeeLoanAccountOperatingState(
              tx as never,
              {
                id: account.id,
                projectId: claim.projectId,
                companyEntityId: account.companyEntityId ?? claim.companyEntityId ?? null
              },
              existingEntries
            );
            const creditedCompanyId =
              credited.fundingChannel === "company" ? credited.companyEntityId : null;
            const companyOpen = creditedCompanyId
              ? priorState.operatingOpenByCompany.get(creditedCompanyId) ?? 0n
              : 0n;
            const isCreditedParticipating = creditedCompanyId
              ? await this.isActiveProjectParticipatingCompany(
                  tx,
                  claim.projectId,
                  creditedCompanyId,
                  repaidAt
                )
              : false;
            const hasAnyOperatingOpen = [...priorState.operatingOpenByCompany.values()].some(
              (val) => val > 0n
            );
            if (operatingEnabled && hasAnyOperatingOpen) {
              if (isCreditedParticipating && companyOpen > 0n) {
                if (amountCents > companyOpen) {
                  throw new ConflictException(
                    "退还至该公司账户的金额超过其当前项目经营账未清借款余额，请按原放款公司分笔退还"
                  );
                }
                shouldAppendOperatingRepayment = true;
              } else if (amountCents > priorState.nonOperatingOpenCents) {
                throw new ConflictException(
                  "当前待退余额包含已计入项目经营账的公司借款，须退回原放款公司账户，不可跨渠道或跨公司退还"
                );
              }
            } else if (isCreditedParticipating && companyOpen >= amountCents) {
              shouldAppendOperatingRepayment = true;
            }
          } else if (
            credited.fundingChannel === "company" &&
            credited.companyEntityId &&
            (await this.hasMatchingCompanyOperatingLoanDisbursement(
              tx,
              account.id,
              claim.projectId,
              credited.companyEntityId,
              repaidAt
            ))
          ) {
            shouldAppendOperatingRepayment = true;
          }
        }

        await tx.employeeLoanRepayment.update({
          where: { id: repayment.id },
          data: {
            fundingChannel: credited.fundingChannel,
            fundAccountId: credited.accountId,
            fundRegistrationId: credited.registrationId
          }
        });

        const sequences = await tx.$queryRaw<Array<{ nextSequenceNo: bigint }>>(
          Prisma.sql`SELECT COALESCE(MAX("sequenceNo"), 0) + 1 AS "nextSequenceNo" FROM "EmployeeProjectLoanEntry" WHERE "loanAccountId" = ${account.id}`
        );
        const entry = await tx.employeeProjectLoanEntry.create({
          data: {
            loanAccountId: account.id,
            sequenceNo: sequences[0]!.nextSequenceNo,
            entryType: "repayment",
            amountCents,
            balanceDeltaCents: -amountCents,
            sourceRepaymentId: repayment.id,
            fundingChannel: credited.fundingChannel,
            fundAccountId: credited.accountId,
            fundRegistrationId: credited.registrationId,
            occurredAt: repaidAt,
            createdByUserId: actorUserId,
            note
          }
        });

        const nextBalance = account.balanceAmountCents - amountCents;
        await tx.employeeProjectLoanAccount.update({
          where: { id: account.id },
          data: {
            repaidAmountCents: account.repaidAmountCents + amountCents,
            balanceAmountCents: nextBalance
          }
        });

        if (claim.projectId && shouldAppendOperatingRepayment) {
          await this.appendOperatingEmployeeLoanEntry(tx, claim.projectId, entry.id, actorUserId);
        }

        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.loan.repayment.record",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: {
            repaymentId: repayment.id,
            loanAccountId: account.id,
            loanEntryId: entry.id,
            amountCents: amountCents.toString(),
            balanceAmountCents: nextBalance.toString(),
            fundingChannel: credited.fundingChannel,
            fundAccountId: credited.accountId,
            fundAccountName: credited.accountName,
            fundRegistrationId: credited.registrationId,
            voucherFileId,
            paymentMethod
          }
        });

        return {
          id: repayment.id,
          loanAccountId: account.id,
          loanEntryId: entry.id,
          amountCents: moneyCentsToApi(amountCents),
          balanceAmountCents: moneyCentsToApi(nextBalance),
          fundingChannel: credited.fundingChannel,
          fundAccountName: credited.accountName,
          status: "confirmed"
        };
      }),
      "暂支余款退回遇到并发变化，请刷新后重试"
    );
  }

  async reverseEmployeeLoanRepayment(
    claimId: string,
    repaymentId: string,
    actorUserId: string,
    input: ReverseEmployeeLoanRepaymentDto
  ) {
    const reason = requiredText(input.reason, "冲销原因不能为空");
    if (!this.auth || !input.confirmationPassword?.trim()) {
      throw new BadRequestException("冲销余款退回记录需要当前登录密码确认");
    }
    const hasPreCheckPrisma =
      typeof (this.prisma as unknown as { expenseClaim?: { findUnique?: unknown } })?.expenseClaim?.findUnique === "function" &&
      typeof (this.prisma as unknown as { employeeLoanRepayment?: { findUnique?: unknown } })?.employeeLoanRepayment?.findUnique === "function";
    if (hasPreCheckPrisma) {
      const claim = await this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: { id: true, claimType: true, status: true, projectId: true, applicantUserId: true, applicantNameSnapshot: true }
      });
      const preCheckBorrower = claim
        ? tryBuildEmployeeLoanBorrowerKey({
            userId: claim.applicantUserId,
            externalName: claim.applicantNameSnapshot
          })
        : null;
      if (claim === null || (claim && (claim.claimType !== "loan" || !preCheckBorrower))) {
        throw new NotFoundException("暂支备用金申请不存在");
      }
      if (claim) {
        const roles = await this.loadRoleKeys(this.prisma, actorUserId, claim.projectId ?? undefined);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以冲销已入账的余款退回记录");
        }
        if (!["partially_disbursed", "disbursed"].includes(claim.status)) {
          throw new ConflictException("仅已放款或部分放款的暂支备用金单可以冲销余款退回记录");
        }
        const repayment = await this.prisma.employeeLoanRepayment.findUnique({
          where: { id: repaymentId },
          select: { id: true, status: true }
        });
        if (repayment === null) throw new NotFoundException("余款退回记录不存在");
        if (repayment && repayment.status !== "confirmed") {
          throw new BadRequestException("仅已生效的余款退回记录可以冲销");
        }
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword =
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
        ? await authLike.preparePasswordConfirmation(actorUserId, input.confirmationPassword)
        : (await this.auth.confirmPassword(actorUserId, input.confirmationPassword), null);

    return translateProjectOperatingSerializationConflict(
      this.prisma.$transaction(async (tx) => {
        if (preparedPassword) {
          await authLike.assertConfirmedPasswordInTransaction!(tx, actorUserId, preparedPassword.passwordHash);
        }
        const claim = await tx.expenseClaim.findUnique({
          where: { id: claimId },
          select: { id: true, code: true, claimType: true, status: true, projectId: true, companyEntityId: true, applicantUserId: true, applicantNameSnapshot: true }
        });
        const borrower = claim && claim.claimType === "loan"
          ? tryBuildEmployeeLoanBorrowerKey({
              userId: claim.applicantUserId,
              externalName: claim.applicantNameSnapshot
            })
          : null;
        if (!claim || claim.claimType !== "loan" || !borrower) {
          throw new NotFoundException("暂支备用金申请不存在");
        }
        const roles = await this.loadRoleKeys(tx, actorUserId, claim.projectId ?? undefined);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以冲销已入账的余款退回记录");
        }
        if (!["partially_disbursed", "disbursed"].includes(claim.status)) {
          throw new ConflictException("仅已放款或部分放款的暂支备用金单可以冲销余款退回记录");
        }

        const repaymentRows = await tx.$queryRaw<Array<{
          id: string;
          loanAccountId: string;
          amountCents: bigint;
          status: string;
          fundingChannel: string | null;
          fundAccountId: string | null;
          fundRegistrationId: string | null;
        }>>(Prisma.sql`SELECT "id", "loanAccountId", "amountCents", "status", "fundingChannel", "fundAccountId", "fundRegistrationId" FROM "EmployeeLoanRepayment" WHERE "id" = ${repaymentId} FOR UPDATE`);
        const repayment = repaymentRows[0];
        if (!repayment) throw new NotFoundException("余款退回记录不存在");
        if (repayment.status !== "confirmed") {
          throw new BadRequestException("仅已生效的余款退回记录可以冲销");
        }

        const accountRows = await tx.$queryRaw<Array<{
          id: string;
          userId: string | null;
          borrowerKey?: string;
          projectId: string | null;
          scopeKey?: string;
          companyEntityId?: string | null;
          repaidAmountCents: bigint;
          balanceAmountCents: bigint;
        }>>(Prisma.sql`SELECT "id", "userId", "borrowerKey", "projectId", "scopeKey", "companyEntityId", "repaidAmountCents", "balanceAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${repayment.loanAccountId} FOR UPDATE`);
        const account = accountRows[0];
        const accountBorrowerKey =
          account?.borrowerKey ??
          tryBuildEmployeeLoanBorrowerKey({ userId: account?.userId })?.borrowerKey ??
          null;
        const scopeMatches = Boolean(
          account &&
            (claim.projectId
              ? account.projectId === claim.projectId &&
                (!account.scopeKey || account.scopeKey === `project:${claim.projectId}`)
              : account.projectId === null &&
                (account.scopeKey
                  ? account.scopeKey === "general" ||
                    (claim.companyEntityId != null &&
                      account.scopeKey === `company:${claim.companyEntityId}`)
                  : !account.companyEntityId ||
                    !claim.companyEntityId ||
                    account.companyEntityId === claim.companyEntityId))
        );
        if (
          !account ||
          accountBorrowerKey !== borrower.borrowerKey ||
          !scopeMatches ||
          account.repaidAmountCents < repayment.amountCents
        ) {
          throw new ConflictException("余款退回记录与当前暂支账户不一致");
        }

        const originalEntry = await tx.employeeProjectLoanEntry.findFirst({
          where: {
            loanAccountId: account.id,
            sourceRepaymentId: repayment.id,
            entryType: "repayment"
          },
          select: { id: true, occurredAt: true }
        });
        if (!originalEntry) {
          throw new ConflictException("原余款退回分录不存在，无法冲销");
        }

        const reversedFunding = repayment.fundAccountId
          ? await debitFundAccountForLoanRepaymentReversal(tx, {
              claimCode: claim.code,
              repaymentId: repayment.id,
              accountId: repayment.fundAccountId,
              projectId: claim.projectId,
              amountCents: repayment.amountCents,
              reason,
              actorUserId
            })
          : null;

        const sequences = await tx.$queryRaw<Array<{ nextSequenceNo: bigint }>>(
          Prisma.sql`SELECT COALESCE(MAX("sequenceNo"), 0) + 1 AS "nextSequenceNo" FROM "EmployeeProjectLoanEntry" WHERE "loanAccountId" = ${account.id}`
        );
        const reversalEntry = await tx.employeeProjectLoanEntry.create({
          data: {
            loanAccountId: account.id,
            sequenceNo: sequences[0]!.nextSequenceNo,
            entryType: "reversal",
            amountCents: repayment.amountCents,
            balanceDeltaCents: repayment.amountCents,
            reversalOfEntryId: originalEntry.id,
            fundingChannel: reversedFunding ? repayment.fundingChannel : null,
            fundAccountId: reversedFunding ? repayment.fundAccountId : null,
            fundRegistrationId: reversedFunding?.registrationId ?? null,
            occurredAt: new Date(),
            createdByUserId: actorUserId,
            note: reason
          }
        });

        await tx.employeeLoanRepayment.update({
          where: { id: repayment.id },
          data: {
            status: "reversed",
            reversedAt: new Date(),
            reversedByUserId: actorUserId,
            reversalReason: reason,
            ...(reversedFunding ? { reversalFundRegistrationId: reversedFunding.registrationId } : {})
          }
        });

        const nextBalance = account.balanceAmountCents + repayment.amountCents;
        await tx.employeeProjectLoanAccount.update({
          where: { id: account.id },
          data: {
            repaidAmountCents: account.repaidAmountCents - repayment.amountCents,
            balanceAmountCents: nextBalance
          }
        });

        if (claim.projectId) {
          const originalOperatingFact = await tx.operatingFact.findUnique({
            where: {
              sourceType_sourceBusinessId: {
                sourceType: EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE,
                sourceBusinessId: originalEntry.id
              }
            },
            select: { id: true }
          });
          if (originalOperatingFact) {
            await this.appendOperatingEmployeeLoanEntry(
              tx,
              claim.projectId,
              reversalEntry.id,
              actorUserId
            );
          }
        }

        await this.audit.record(tx, {
          actorUserId,
          action: "expense_claim.loan.repayment.reverse",
          businessType: "expense_claim",
          businessId: claim.id,
          metadata: {
            repaymentId: repayment.id,
            reversalEntryId: reversalEntry.id,
            amountCents: repayment.amountCents.toString(),
            balanceAmountCents: nextBalance.toString(),
            reversalFundRegistrationId: reversedFunding?.registrationId ?? null,
            reason
          }
        });

        return {
          id: repayment.id,
          reversalEntryId: reversalEntry.id,
          status: "reversed",
          balanceAmountCents: moneyCentsToApi(nextBalance)
        };
      }),
      "暂支退回冲销遇到并发变化，请刷新后重试"
    );
  }

  private async isActiveProjectParticipatingCompany(
    tx: Prisma.TransactionClient,
    projectId: string,
    companyEntityId: string,
    occurredAt: Date
  ): Promise<boolean> {
    const day = dateOnly(chinaDateOnly(occurredAt), "业务日期");
    const row = await tx.projectParticipatingCompany.findFirst({
      where: {
        projectId,
        companyEntityId,
        effectiveFrom: { lte: day },
        OR: [{ endedAt: null }, { endedAt: { gt: day } }]
      },
      select: { id: true }
    });
    return Boolean(row);
  }

  private async hasMatchingCompanyOperatingLoanDisbursement(
    tx: Prisma.TransactionClient,
    loanAccountId: string,
    projectId: string,
    companyEntityId: string,
    occurredAt: Date
  ): Promise<boolean> {
    if (!(await this.isActiveProjectParticipatingCompany(tx, projectId, companyEntityId, occurredAt))) {
      return false;
    }
    if (typeof tx.employeeProjectLoanEntry?.findMany === "function") {
      const disbursements = await tx.employeeProjectLoanEntry.findMany({
        where: {
          loanAccountId,
          entryType: "disbursement",
          fundingChannel: "company",
          sourceOfflineBackfillId: null
        },
        select: { fundAccountId: true, occurredAt: true }
      });
      const accountIds = [
        ...new Set(
          disbursements
            .map((item) => item.fundAccountId)
            .filter((id): id is string => Boolean(id))
        )
      ];
      if (!accountIds.length) return false;
      const accounts =
        typeof tx.registeredFundAccount?.findMany === "function"
          ? await tx.registeredFundAccount.findMany({
              where: { id: { in: accountIds } },
              select: { id: true, companyEntityId: true }
            })
          : (
              await Promise.all(
                accountIds.map(async (id) => {
                  const row = await tx.registeredFundAccount.findUnique({
                    where: { id },
                    select: { companyEntityId: true }
                  });
                  return row ? { id, companyEntityId: row.companyEntityId } : null;
                })
              )
            ).filter((row): row is { id: string; companyEntityId: string | null } => row !== null);
      const companyByAccountId = new Map(
        accounts.map((item) => [item.id, item.companyEntityId])
      );
      for (const disb of disbursements) {
        if (!disb.fundAccountId) continue;
        if (companyByAccountId.get(disb.fundAccountId) !== companyEntityId) continue;
        if (
          await this.isActiveProjectParticipatingCompany(
            tx,
            projectId,
            companyEntityId,
            disb.occurredAt ?? occurredAt
          )
        ) {
          return true;
        }
      }
      return false;
    }
    const existing = await tx.employeeProjectLoanEntry.findFirst({
      where: {
        loanAccountId,
        entryType: "disbursement",
        fundingChannel: "company"
      },
      select: { fundAccountId: true }
    });
    if (!existing?.fundAccountId) return false;
    const account = await tx.registeredFundAccount.findUnique({
      where: { id: existing.fundAccountId },
      select: { companyEntityId: true }
    });
    return account?.companyEntityId === companyEntityId;
  }

  private async prepareExpenseLines(
    tx: Prisma.TransactionClient, expenseClaimId: string, companyId: string | null, lines: ExpenseClaimLineDto[], advanceCategory?: string,
    exactAmounts?: ReturnType<typeof exactReimbursementAmounts>["lineAmounts"]
  ) {
    const knownCategories = await this.companyExpenseCategories(tx, companyId);
    return lines.map((line, index) => {
      const expenseCategory = resolveExpenseCategoryName(requiredText(line.expenseCategory, "费用类别不能为空"), knownCategories);
      if (!expenseCategory) throw new BadRequestException("费用类别不能为空且最多 40 个字符");
      if (advanceCategory && expenseCategoryKey(expenseCategory) !== expenseCategoryKey(advanceCategory)) {
        throw new BadRequestException(`关联原采购报销沿用原采购类别：${advanceCategory}`);
      }
      return {
        expenseClaimId, sortOrder: index + 1, expenseCategory,
        occurredOn: dateOnly(line.occurredOn, "发生日期"),
        quantity: parseExpenseQuantity(line.quantity),
        purpose: requiredText(line.purpose, "用途说明不能为空"),
        receiptCount: receiptCount(line.receiptCount),
        ...(exactAmounts?.[index] ?? { amountCents: positiveCents(line.amountCents, "费用明细金额必须大于零") }),
        evidenceType: line.evidenceType,
        noEvidenceReason: line.evidenceType === "none" ? requiredText(line.noEvidenceReason, "无凭证原因必填") : null,
        remark: optionalText(line.remark)
      };
    });
  }

  private lines(lines: ExpenseClaimLineDto[] | undefined) {
    if (!lines?.length) throw new BadRequestException("报销至少需要一条费用明细");
    return lines;
  }

  /**
   * 员工垫付报销直连可选的原采购单（已审批办理中/已归档的新旧两版零星材料采购与综合采购），
   * 不再要求先手工建“实际采购批次”。
   */
  async selectableAdvanceProcurements(
    actorUserId: string,
    filter: { projectId?: string; excludeClaimId?: string; kind?: string; scope?: string }
  ) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (!actor?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
    if (filter.kind !== undefined && typeof filter.kind !== "string") {
      throw new BadRequestException("采购类型筛选参数必须是文字");
    }
    if (filter.scope !== undefined && typeof filter.scope !== "string") {
      throw new BadRequestException("采购范围筛选参数必须是文字");
    }
    if (filter.excludeClaimId !== undefined && typeof filter.excludeClaimId !== "string") {
      throw new BadRequestException("报销单排除参数必须是文字");
    }
    if (filter.projectId !== undefined && typeof filter.projectId !== "string") {
      throw new BadRequestException("项目筛选参数必须是文字");
    }
    const globalRoles = await this.loadRoleKeys(this.prisma, actorUserId);
    if (globalRoles.length > 0 && globalRoles.every((role) => role === "super_admin")) {
      throw new ForbiddenException("技术管理员不参与业务报销采购选单");
    }
    const canReadAllCompanyDaily = globalRoles.some((role) =>
      COMPANY_DAILY_PROCUREMENT_SELECT_ROLES.has(role)
    );
    const kind = filter.kind?.trim() || null;
    if (kind && kind !== "general" && kind !== "spot_material") {
      throw new BadRequestException("采购类型筛选参数不正确");
    }
    const scope = filter.scope?.trim() || null;
    if (scope && scope !== "project" && scope !== "company_daily") {
      throw new BadRequestException("采购范围筛选参数不正确");
    }
    const excludeClaimId = filter.excludeClaimId?.trim() || null;
    if (excludeClaimId) {
      const excludedClaim = await this.prisma.expenseClaim.findUnique({
        where: { id: excludeClaimId },
        select: {
          id: true,
          projectId: true,
          applicantUserId: true,
          handledByUserId: true
        }
      });
      const canUseExcludedClaim = Boolean(
        excludedClaim &&
          (excludedClaim.applicantUserId === actorUserId ||
            excludedClaim.handledByUserId === actorUserId ||
            (await hasComprehensiveProxyRole(
              this.prisma,
              actorUserId,
              excludedClaim.projectId
            )))
      );
      if (!canUseExcludedClaim) {
        throw new ForbiddenException("无权引用指定的报销单");
      }
    }
    const rawProjectId = filter.projectId?.trim() || null;
    const projectId = scope === "company_daily" ? null : rawProjectId;
    let visibleProjectIds: string[];
    if (projectId) {
      const allowed = await this.selfApplicationProjectIds(this.prisma, actorUserId);
      if (!allowed.includes(projectId) && !(await hasComprehensiveProxyRole(this.prisma, actorUserId, projectId))) {
        throw new ForbiddenException("当前账号无权选择该项目");
      }
      visibleProjectIds = [projectId];
    } else {
      visibleProjectIds = await this.selfApplicationProjectIds(this.prisma, actorUserId);
    }

    const companyDailyGeneralFilter: Prisma.GeneralProcurementWhereInput = canReadAllCompanyDaily
      ? { scope: "company_daily", projectId: null }
      : { scope: "company_daily", projectId: null, applicantUserId: actorUserId };

    const canQueryGeneral = kind !== "spot_material";
    const canQuerySpot = kind !== "general" && scope !== "company_daily" && visibleProjectIds.length > 0;

    const [occupiedGpRows, occupiedSpRows] = await Promise.all([
      canQueryGeneral && typeof this.prisma.$queryRaw === "function"
        ? this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT DISTINCT gp."id"
            FROM "GeneralProcurement" gp
            WHERE (
              (gp."requestProtocolVersion" = 2 AND gp."status" = 'approved_pending_procurement')
              OR (gp."requestProtocolVersion" = 1 AND gp."status" = 'archived')
            )
            AND EXISTS (
              SELECT 1 FROM "ActualPurchaseBatch" b
              WHERE b."kind" = 'general' AND b."procurementId" = gp."id" AND b."status" <> 'voided'
                AND (
                  b."status" = 'cost_confirmed'
                  OR EXISTS (
                    SELECT 1 FROM "ExpenseClaim" bec
                    WHERE bec."actualPurchaseBatchId" = b."id"
                      AND bec."voidedAt" IS NULL
                      AND bec."status" NOT IN ('voided', 'rejected', 'withdrawn')
                      AND (${excludeClaimId}::text IS NULL OR bec."id" <> ${excludeClaimId})
                  )
                )
            )
          `)
        : Promise.resolve([]),
      canQuerySpot && typeof this.prisma.$queryRaw === "function"
        ? this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT DISTINCT sp."id"
            FROM "SpotProcurement" sp
            WHERE sp."status" = 'approved_in_progress'
              AND (
                EXISTS (
                  SELECT 1 FROM "ActualPurchaseBatch" b
                  WHERE b."kind" = 'spot_material' AND b."procurementId" = sp."id" AND b."status" <> 'voided'
                    AND (
                      b."status" = 'cost_confirmed'
                      OR EXISTS (
                        SELECT 1 FROM "ExpenseClaim" bec
                        WHERE bec."actualPurchaseBatchId" = b."id"
                          AND bec."voidedAt" IS NULL
                          AND bec."status" NOT IN ('voided', 'rejected', 'withdrawn')
                          AND (${excludeClaimId}::text IS NULL OR bec."id" <> ${excludeClaimId})
                      )
                      OR EXISTS (
                        SELECT 1 FROM "SpotProcurementPayment" bsp
                        WHERE bsp."actualPurchaseBatchId" = b."id"
                          AND bsp."status" NOT IN ('voided', 'invalidated', 'rejected', 'withdrawn', 'returned')
                      )
                    )
                )
                OR EXISTS (
                  SELECT 1 FROM "SpotProcurementVersion" spv
                  WHERE spv."procurementId" = sp."id"
                    AND spv."status" = 'approval_pending'
                )
                OR EXISTS (
                  SELECT 1 FROM "SpotProcurementReceipt" spr
                  WHERE spr."procurementId" = sp."id"
                    AND spr."invalidatedAt" IS NULL
                    AND (spr."status" IN ('submitted', 'reviewed', 'locked') OR spr."actualCostCents" > 0)
                )
              )
          `)
        : Promise.resolve([])
    ]);

    const occupiedGpIds = occupiedGpRows.map((row) => row.id);
    const occupiedSpIds = occupiedSpRows.map((row) => row.id);

    const [generalRows, spotRows] = await Promise.all([
      canQueryGeneral
        ? this.prisma.generalProcurement.findMany({
            where: {
              AND: [
                {
                  OR: [
                    { requestProtocolVersion: 2, status: "approved_pending_procurement" },
                    { requestProtocolVersion: 1, status: "archived" }
                  ]
                },
                scope === "company_daily"
                  ? companyDailyGeneralFilter
                  : projectId
                    ? { scope: "project", projectId }
                    : scope === "project"
                      ? visibleProjectIds.length
                        ? { scope: "project", projectId: { in: visibleProjectIds } }
                        : { id: { in: [] } }
                      : {
                          OR: [
                            companyDailyGeneralFilter,
                            ...(visibleProjectIds.length
                              ? [{ scope: "project", projectId: { in: visibleProjectIds } }]
                              : [])
                          ]
                        },
                ...(occupiedGpIds.length ? [{ id: { notIn: occupiedGpIds } }] : [])
              ]
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              requestProtocolVersion: true,
              scope: true,
              projectId: true,
              category: true,
              reason: true,
              estimatedAmount: true,
              requestedAmountCents: true,
              applicantNameSnapshot: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      canQuerySpot
        ? this.prisma.spotProcurement.findMany({
            where: {
              status: "approved_in_progress",
              projectId: { in: visibleProjectIds },
              closedAt: null,
              abandonedAt: null,
              voidedAt: null,
              ...(occupiedSpIds.length ? { id: { notIn: occupiedSpIds } } : {})
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              projectId: true,
              currentVersionId: true,
              applicantUserId: true,
              updatedAt: true
            }
          })
        : Promise.resolve([])
    ]);

    const spotVersionIds = spotRows
      .map((row) => row.currentVersionId)
      .filter((id): id is string => Boolean(id));
    const projectIds = [
      ...new Set([
        ...generalRows.map((row) => row.projectId).filter((id): id is string => Boolean(id)),
        ...spotRows.map((row) => row.projectId)
      ])
    ];
    const [spotVersions, projects, spotUsers] = await Promise.all([
      spotVersionIds.length
        ? this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: spotVersionIds }, requestProtocolVersion: { in: [1, 2] } },
            select: {
              id: true,
              procurementId: true,
              reason: true,
              estimatedTotalAmount: true,
              totalAmountCents: true,
              applicationNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      projectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([]),
      spotRows.length
        ? this.prisma.user.findMany({
            where: { id: { in: [...new Set(spotRows.map((row) => row.applicantUserId))] } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const spotVersionById = new Map(spotVersions.map((v) => [v.id, v]));
    const spotUserNameById = new Map(spotUsers.map((u) => [u.id, u.name]));

    const items = [
      ...generalRows.map((row) => ({
        kind: "general" as const,
        id: row.id,
        code: row.code,
        scope: row.scope as "project" | "company_daily",
        projectId: row.projectId,
        projectName: row.projectId ? projectNameById.get(row.projectId) ?? "所属项目" : "公司日常",
        category: row.category,
        categoryLabel:
          GENERAL_PROCUREMENT_CATEGORIES.find((item) => item.key === row.category)?.label ?? "其他物资或服务",
        reason: row.reason || "详见采购清单",
        estimatedAmount:
          row.estimatedAmount?.toString() ??
          (row.requestedAmountCents != null
            ? formatMoneyCentsAsPlainYuan(row.requestedAmountCents)
            : null),
        applicantName: row.applicantNameSnapshot,
        updatedAt: row.updatedAt.toISOString()
      })),
      ...spotRows.flatMap((row) => {
        const version = row.currentVersionId ? spotVersionById.get(row.currentVersionId) : undefined;
        if (!version) return [];
        return [
          {
            kind: "spot_material" as const,
            id: row.id,
            code: row.code,
            scope: "project" as const,
            projectId: row.projectId,
            projectName: projectNameById.get(row.projectId) ?? "所属项目",
            category: "spot_material",
            categoryLabel: "零星材料",
            reason: version.reason || "零星材料采购",
            estimatedAmount:
              version.estimatedTotalAmount?.toString() ??
              (version.totalAmountCents != null
                ? formatMoneyCentsAsPlainYuan(version.totalAmountCents)
                : null),
            applicantName:
              version.applicationNameSnapshot ?? spotUserNameById.get(row.applicantUserId) ?? "采购申请人",
            updatedAt: row.updatedAt.toISOString()
          }
        ];
      })
    ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return { items };
  }

  private async companyExpenseCategories(tx: Prisma.TransactionClient, companyEntityId: string | null): Promise<string[]> {
    const usage = await tx.$queryRaw<Array<{ name: string; count: number }>>(companyEntityId
      ? Prisma.sql`
          SELECT line."expenseCategory" AS name, COUNT(*)::int AS count
          FROM "ExpenseClaimLine" line
          JOIN "ExpenseClaim" claim ON claim."id" = line."expenseClaimId"
          WHERE claim."companyEntityId" = ${companyEntityId}
          GROUP BY line."expenseCategory"
        `
      : Prisma.sql`
          SELECT line."expenseCategory" AS name, COUNT(*)::int AS count
          FROM "ExpenseClaimLine" line
          GROUP BY line."expenseCategory"
        `);
    return [
      ...DEFAULT_EXPENSE_CATEGORIES,
      ...usage
        .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, "zh-Hans-CN"))
        .map((row) => row.name)
    ];
  }

  /** 公司级可复用费用类别：默认 10 类 + 本公司已用类别，同名只出现一次。 */
  async expenseCategories(actorUserId: string, companyEntityId?: string) {
    const actor = await this.prisma.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!actor?.isActive) throw new ForbiddenException("当前办理人不存在或已停用");
    const companyId = companyEntityId?.trim();
    if (companyId) {
      const company = await this.prisma.companyEntity.findFirst({ where: { id: companyId, isActive: true }, select: { id: true } });
      if (!company) throw new NotFoundException("使用单位不存在或已停用");
    }
    const usage = await this.prisma.$queryRaw<Array<{ name: string; count: number }>>(companyId
      ? Prisma.sql`
          SELECT line."expenseCategory" AS name, COUNT(*)::int AS count
          FROM "ExpenseClaimLine" line
          JOIN "ExpenseClaim" claim ON claim."id" = line."expenseClaimId"
          WHERE claim."companyEntityId" = ${companyId}
          GROUP BY line."expenseCategory"
        `
      : Prisma.sql`
          SELECT line."expenseCategory" AS name, COUNT(*)::int AS count
          FROM "ExpenseClaimLine" line
          GROUP BY line."expenseCategory"
        `);
    return {
      categories: mergeExpenseCategories(
        usage.map((row) => ({ name: row.name, usageCount: Number(row.count) }))
      )
    };
  }

  /**
   * #404 PUR-12：员工从原采购单垫付报销只认实际采购批次这一成本来源。
   * 供应商、原采购信息与附件从批次/原申请带出；此处只校验来源身份、沿用类别
   * 并在事务内占用批次剩余可付金额，成本仍由批次确认一次。
   */
  // Company business positions apply to every active project; project positions
  // and roster membership stay local. Technical administrator alone is not a business position.
  private async selfApplicationProjectIds(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
    return (this.visibility ?? new ProjectVisibilityService(this.prisma)).businessProjectIdsInTransaction(tx, userId);
  }

  private async applicantSnapshot(tx: Prisma.TransactionClient, actor: { id: string; name: string; phone: string | null; isActive: boolean }, input: CreateExpenseClaimDto) {
    const requestedId = input.applicantUserId?.trim();
    if (!requestedId) {
      return { userId: null, name: requiredText(input.applicantName, "报销人或借款人姓名必填"), phone: optionalText(input.applicantPhone) };
    }
    const applicant = requestedId === actor.id ? actor : await tx.user.findUnique({ where: { id: requestedId }, select: { id: true, name: true, phone: true, isActive: true } });
    if (!applicant?.isActive) throw new NotFoundException("报销人或借款人不存在或已停用");
    return { userId: applicant.id, name: applicant.name, phone: applicant.phone };
  }

  private async factWitnessSnapshot(tx: Prisma.TransactionClient, input: CreateExpenseClaimDto, projectId?: string) {
    if (projectId) return null;
    const witnessId = input.factWitnessUserId?.trim();
    if (!witnessId) {
      if (supportsExpenseParallelApproval({ ...input, projectId: projectId ?? null })) return null;
      throw new BadRequestException("非项目报销必须选择事实证明人");
    }
    const witness = await tx.user.findUnique({ where: { id: witnessId }, select: { id: true, name: true, isActive: true } });
    if (!witness?.isActive) throw new NotFoundException("事实证明人不存在或已停用");
    return witness;
  }

  private async freezeApprovalNodes(
    tx: Prisma.TransactionClient,
    claim: { claimType: string; projectId: string | null; factWitnessUserId: string | null; handledByUserId: string; generalProcurementId?: string | null; linkedProcurementKind?: string | null },
    parallel: boolean
  ): Promise<ExpenseClaimApprovalNode[]> {
    if (
      claim.claimType !== "reimbursement" &&
      claim.claimType !== "loan" &&
      claim.claimType !== "incidental_expense"
    ) {
      throw new BadRequestException("费用业务类型不正确");
    }
    const [assignments, memberships] = await Promise.all([
      tx.userPosition.findMany({
        where: claim.projectId ? { OR: [{ projectId: null }, { projectId: claim.projectId }] } : { projectId: null },
        select: { userId: true, positionId: true, projectId: true }
      }),
      claim.projectId
        ? tx.projectMember.findMany({ where: { projectId: claim.projectId }, select: { userId: true, positionKey: true } })
        : Promise.resolve([])
    ]);
    const positions = assignments.length
      ? await tx.position.findMany({ where: { id: { in: [...new Set(assignments.map((item) => item.positionId))] } }, select: { id: true, key: true } })
      : [];
    const roleByPosition = new Map(positions.map((position) => [position.id, position.key as RoleKey]));
    const candidatesByRole = new Map<RoleKey, Set<string>>();
    for (const assignment of assignments) {
      const role = roleByPosition.get(assignment.positionId);
      if (role && (assignment.projectId !== null || GLOBAL_BUSINESS_ROLE_KEYS.includes(role)) &&
          (!parallel || (role === "project_manager" ? assignment.projectId === claim.projectId : assignment.projectId === null))) {
        addCandidate(candidatesByRole, role, assignment.userId);
      }
    }
    for (const membership of memberships) {
      if (!parallel || membership.positionKey === "project_manager") {
        addCandidate(candidatesByRole, membership.positionKey as RoleKey, membership.userId);
      }
    }
    const candidateIds = [...new Set([...candidatesByRole.values()].flatMap((ids) => [...ids]))];
    const activeUsers = candidateIds.length
      ? await tx.user.findMany({ where: { id: { in: candidateIds }, isActive: true }, select: { id: true } })
      : [];
    const activeIds = new Set(activeUsers.map((user) => user.id));
    const node = (name: string, roleKeys: RoleKey[], selectedUserId?: string): ExpenseClaimApprovalNode => {
      const candidateUserIdsByRole = Object.fromEntries(roleKeys.map((role) => [role, [...(candidatesByRole.get(role) ?? [])].filter((id) => activeIds.has(id)).sort()])) as Partial<Record<RoleKey, string[]>>;
      const candidateUserIds = [...new Set(Object.values(candidateUserIdsByRole).flat())].sort();
      if (!parallel && !candidateUserIds.length) throw new BadRequestException(`${name}缺少当前有效审批人，请先完成组织配置`);
      return { name, mode: "any", roleKeys, candidateUserIds, candidateUserIdsByRole, ...(selectedUserId ? { selectedUserId } : {}) };
    };
    const includeDeputyGm =
      claim.linkedProcurementKind === "general" || Boolean(claim.generalProcurementId);
    if (parallel) {
      const nodes = [
        ...(claim.projectId ? [node("项目经理", ["project_manager"])] : []),
        node("综合部主管", [COMPREHENSIVE_ROLE]),
        node("财务主管", ["finance_director"]),
        ...(includeDeputyGm ? [node("副总经理", ["deputy_general_manager"])] : []),
        node("董事长/总经理", FINAL_ROLES)
      ];
      return nodes.map(frozen => ({
        ...frozen,
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: "serial",
        candidatePolicy: EXPENSE_CURRENT_ROLE_SCOPE,
        roleScopesByRole: Object.fromEntries(frozen.roleKeys.map(role => [role, role === "project_manager" ? "project" : "global"]))
      }));
    }
    const witnessNode = claim.projectId
      ? node("项目经理", ["project_manager"])
      : claim.factWitnessUserId && activeIds.has(claim.factWitnessUserId)
        ? { name: "事实证明人", mode: "any" as const, roleKeys: ["employee" as RoleKey], candidateUserIds: [claim.factWitnessUserId], candidateUserIdsByRole: { employee: [claim.factWitnessUserId] }, selectedUserId: claim.factWitnessUserId }
        : null;
    if (!witnessNode) throw new BadRequestException("事实证明人不存在或已停用，请重新选择后再提交");
    return [
      node("综合部主管", [COMPREHENSIVE_ROLE]),
      witnessNode,
      node("财务主管", ["finance_director"]),
      ...(includeDeputyGm ? [node("副总经理", ["deputy_general_manager"])] : []),
      node("董事长/总经理", FINAL_ROLES)
    ];
  }

  private async loadSelfLoanBalances(actorUserId: string, accessibleProjectIdSet: Set<string>) {
    const borrower = tryBuildEmployeeLoanBorrowerKey({ userId: actorUserId });
    if (!borrower || typeof this.prisma.employeeProjectLoanAccount?.findMany !== "function") {
      return { totalAvailableOffsetAmountCents: moneyCentsToApi(0n), general: null, projects: [] };
    }
    const rows = await this.prisma.employeeProjectLoanAccount.findMany({
      where: { borrowerKey: borrower.borrowerKey },
      select: {
        scopeKey: true,
        projectId: true,
        companyEntityId: true,
        balanceAmountCents: true,
        reservedOffsetAmountCents: true
      },
      orderBy: [{ scopeKey: "asc" }, { id: "asc" }]
    });
    const safeRows = Array.isArray(rows) ? rows : [];
    let general: {
      scopeKey: "general";
      projectId: null;
      companyEntityId: string | null;
      balanceAmountCents: string;
      reservedOffsetAmountCents: string;
      availableOffsetAmountCents: string;
    } | null = null;
    const projects: Array<{
      scopeKey: string;
      projectId: string;
      companyEntityId: string | null;
      balanceAmountCents: string;
      reservedOffsetAmountCents: string;
      availableOffsetAmountCents: string;
    }> = [];
    let totalAvailable = 0n;
    for (const row of safeRows) {
      if (typeof row?.balanceAmountCents !== "bigint" || typeof row?.reservedOffsetAmountCents !== "bigint") {
        continue;
      }
      const available = row.balanceAmountCents > row.reservedOffsetAmountCents
        ? row.balanceAmountCents - row.reservedOffsetAmountCents
        : 0n;
      if (row.scopeKey === "general") {
        general = {
          scopeKey: "general",
          projectId: null,
          companyEntityId: row.companyEntityId ?? null,
          balanceAmountCents: moneyCentsToApi(row.balanceAmountCents),
          reservedOffsetAmountCents: moneyCentsToApi(row.reservedOffsetAmountCents),
          availableOffsetAmountCents: moneyCentsToApi(available)
        };
        totalAvailable += available;
      } else if (row.projectId !== null || row.scopeKey.startsWith("project:")) {
        const scopedProjectId = row.projectId ?? row.scopeKey.slice("project:".length);
        if (!accessibleProjectIdSet.has(scopedProjectId)) continue;
        projects.push({
          scopeKey: row.scopeKey,
          projectId: scopedProjectId,
          companyEntityId: row.companyEntityId ?? null,
          balanceAmountCents: moneyCentsToApi(row.balanceAmountCents),
          reservedOffsetAmountCents: moneyCentsToApi(row.reservedOffsetAmountCents),
          availableOffsetAmountCents: moneyCentsToApi(available)
        });
        totalAvailable += available;
      }
    }
    return {
      totalAvailableOffsetAmountCents: moneyCentsToApi(totalAvailable),
      general,
      projects
    };
  }

  private async readClaimDraftOptions(
    db: Prisma.TransactionClient | PrismaService,
    claimId: string
  ): Promise<{ allowGeneralLoanOffset: boolean; closeProcurementOnApprove: boolean }> {
    const auditLogRepo = (db as unknown as {
      auditLog?: {
        findMany?: (args: Record<string, unknown>) => Promise<Array<{ metadata?: unknown }>>;
        findFirst?: (args: Record<string, unknown>) => Promise<{ metadata?: unknown } | null>;
      };
    }).auditLog;
    const actions = [
      "expense_claim.draft.create",
      "incidental_expense.draft.create",
      "expense_claim.draft.edit_returned",
      "expense_claim.approval.withdraw"
    ];
    let rows: Array<{ metadata?: unknown }> = [];
    if (typeof auditLogRepo?.findMany === "function") {
      rows = await auditLogRepo.findMany({
        where: {
          businessId: claimId,
          action: { in: actions }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { metadata: true },
        take: 20
      });
    } else if (typeof auditLogRepo?.findFirst === "function") {
      const latest = await auditLogRepo.findFirst({
        where: {
          businessId: claimId,
          action: { in: actions }
        },
        orderBy: [{ createdAt: "desc" }],
        select: { metadata: true }
      });
      rows = latest ? [latest] : [];
    }
    let allowGeneralLoanOffset: boolean | undefined;
    let closeProcurementOnApprove: boolean | undefined;
    for (const row of rows) {
      const metadata =
        row?.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : null;
      if (!metadata) continue;
      if (allowGeneralLoanOffset === undefined && typeof metadata.allowGeneralLoanOffset === "boolean") {
        allowGeneralLoanOffset = metadata.allowGeneralLoanOffset;
      }
      if (closeProcurementOnApprove === undefined && typeof metadata.closeProcurementOnApprove === "boolean") {
        closeProcurementOnApprove = metadata.closeProcurementOnApprove;
      }
      if (allowGeneralLoanOffset !== undefined && closeProcurementOnApprove !== undefined) {
        break;
      }
    }
    return {
      allowGeneralLoanOffset: allowGeneralLoanOffset === true,
      closeProcurementOnApprove: closeProcurementOnApprove === true
    };
  }

  private async shouldCloseProcurementOnApprove(
    tx: Prisma.TransactionClient,
    claimId: string
  ): Promise<boolean> {
    const snapshotRepo = (tx as unknown as { expenseClaimEntrySnapshot?: { findFirst?: (args: Record<string, unknown>) => Promise<{ valuesSnapshot?: unknown } | null> } }).expenseClaimEntrySnapshot;
    if (typeof snapshotRepo?.findFirst === "function") {
      const snapshot = await snapshotRepo.findFirst({
        where: { expenseClaimId: claimId },
        orderBy: [{ frozenAt: "desc" }],
        select: { valuesSnapshot: true }
      });
      if (snapshot?.valuesSnapshot && typeof snapshot.valuesSnapshot === "object" && !Array.isArray(snapshot.valuesSnapshot)) {
        const values = snapshot.valuesSnapshot as Record<string, unknown>;
        if (typeof values.closeProcurementOnApprove === "boolean") {
          return values.closeProcurementOnApprove;
        }
      }
    }
    return (await this.readClaimDraftOptions(tx, claimId)).closeProcurementOnApprove;
  }

  private async reserveLoanOffsets(
    tx: Prisma.TransactionClient,
    claim: {
      id: string;
      claimType: string;
      projectId: string | null;
      applicantUserId: string | null;
      applicantNameSnapshot?: string | null;
      applicantPhoneSnapshot?: string | null;
      companyEntityId: string | null;
      requestedAmountCents: bigint;
    },
    actorUserId: string,
    options?: { allowGeneralLoanOffset?: boolean }
  ) {
    if (claim.claimType !== "reimbursement") return { amountCents: 0n };
    const borrower = tryBuildEmployeeLoanBorrowerKey({
      userId: claim.applicantUserId,
      externalName: claim.applicantNameSnapshot
    });
    if (!borrower) return { amountCents: 0n };
    const scopeKeys = claim.projectId
      ? [`project:${claim.projectId}`, ...(options?.allowGeneralLoanOffset ? ["general"] : [])]
      : ["general", ...(claim.companyEntityId ? [`company:${claim.companyEntityId}`] : [])];
    const projectScopeKey = claim.projectId ? `project:${claim.projectId}` : "";
    const accounts = await tx.$queryRaw<Array<{ id: string; scopeKey: string; balanceAmountCents: bigint; reservedOffsetAmountCents: bigint }>>(Prisma.sql`SELECT "id", "scopeKey", "balanceAmountCents", "reservedOffsetAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "borrowerKey" = ${borrower.borrowerKey} AND "scopeKey" IN (${Prisma.join(scopeKeys)}) ORDER BY "id" ASC FOR UPDATE`);
    if (!accounts.length) return { amountCents: 0n };
    accounts.sort((a, b) => {
      const rank = (scopeKey: string) =>
        projectScopeKey && scopeKey === projectScopeKey ? 0 : scopeKey === "general" ? 1 : 2;
      const diff = rank(a.scopeKey) - rank(b.scopeKey);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    let remaining = claim.requestedAmountCents;
    const reservations: Array<{ expenseClaimId: string; loanAccountId: string; loanEntryId: string; amountCents: bigint; status: string; sequenceNo: number }> = [];
    const reservedByAccount = new Map<string, bigint>();

    for (const account of accounts) {
      if (remaining <= 0n) break;
      if (typeof account?.balanceAmountCents !== "bigint" || typeof account?.reservedOffsetAmountCents !== "bigint") {
        continue;
      }
      const availableBalance = account.balanceAmountCents - account.reservedOffsetAmountCents;
      if (availableBalance <= 0n) continue;
      let accountRemaining = remaining < availableBalance ? remaining : availableBalance;
      const rawEntries = (await tx.employeeProjectLoanEntry.findMany({
        where: { loanAccountId: account.id, entryType: { in: ["disbursement", "repayment", "reversal"] } },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          entryType: true,
          amountCents: true,
          fundingChannel: true,
          fundAccountId: true,
          reversalOfEntryId: true
        }
      })) ?? [];
      const entries = rawEntries.filter(
        (entry) => !entry.entryType || entry.entryType === "disbursement"
      );
      const reversedRepaymentIds = new Set(
        rawEntries
          .filter((entry) => entry.entryType === "reversal" && entry.reversalOfEntryId)
          .map((entry) => entry.reversalOfEntryId!)
      );
      const activeRepayments = rawEntries.filter(
        (entry) => entry.entryType === "repayment" && !reversedRepaymentIds.has(entry.id)
      );
      const existing = await tx.expenseLoanOffsetReservation.findMany({
        where: { loanAccountId: account.id, status: { in: ["reserved", "posted"] } },
        select: { loanEntryId: true, amountCents: true }
      });
      const used = new Map<string, bigint>();
      for (const reservation of existing) {
        if (reservation.loanEntryId) {
          used.set(reservation.loanEntryId, (used.get(reservation.loanEntryId) ?? 0n) + reservation.amountCents);
        }
      }
      if (activeRepayments.length > 0 && entries.length > 0) {
        const fundAccountIds = [
          ...new Set(
            [...entries, ...activeRepayments]
              .map((entry) => entry.fundAccountId)
              .filter((id): id is string => typeof id === "string" && id.length > 0)
          )
        ];
        const companyByFundAccountId = new Map<string, string | null>();
        if (
          fundAccountIds.length > 0 &&
          typeof tx.registeredFundAccount?.findMany === "function"
        ) {
          const fundAccounts = await tx.registeredFundAccount.findMany({
            where: { id: { in: fundAccountIds } },
            select: { id: true, kind: true, companyEntityId: true }
          });
          for (const fa of fundAccounts) {
            companyByFundAccountId.set(
              fa.id,
              fa.kind === "company" ? fa.companyEntityId : null
            );
          }
        }
        const entryBucket = (entry: { fundingChannel?: string | null; fundAccountId?: string | null }) => {
          if (entry.fundingChannel === "public_cash") return "public_cash";
          if (entry.fundAccountId) {
            const cid = companyByFundAccountId.get(entry.fundAccountId);
            return cid ? `company:${cid}` : `account:${entry.fundAccountId}`;
          }
          return null;
        };
        for (const repayment of activeRepayments) {
          let repayLeft = repayment.amountCents;
          const repBucket = entryBucket(repayment);
          if (repBucket) {
            for (const entry of entries) {
              if (repayLeft <= 0n) break;
              if (entryBucket(entry) !== repBucket) continue;
              const avail = entry.amountCents - (used.get(entry.id) ?? 0n);
              if (avail <= 0n) continue;
              const take = avail < repayLeft ? avail : repayLeft;
              used.set(entry.id, (used.get(entry.id) ?? 0n) + take);
              repayLeft -= take;
            }
          }
          for (const entry of entries) {
            if (repayLeft <= 0n) break;
            const avail = entry.amountCents - (used.get(entry.id) ?? 0n);
            if (avail <= 0n) continue;
            const take = avail < repayLeft ? avail : repayLeft;
            used.set(entry.id, (used.get(entry.id) ?? 0n) + take);
            repayLeft -= take;
          }
        }
      }
      let accountReserved = 0n;
      for (const entry of entries) {
        if (accountRemaining <= 0n) break;
        const entryAvailable = entry.amountCents - (used.get(entry.id) ?? 0n);
        if (entryAvailable <= 0n) continue;
        const amountCents = entryAvailable < accountRemaining ? entryAvailable : accountRemaining;
        reservations.push({
          expenseClaimId: claim.id,
          loanAccountId: account.id,
          loanEntryId: entry.id,
          amountCents,
          status: "reserved",
          sequenceNo: reservations.length + 1
        });
        accountRemaining -= amountCents;
        remaining -= amountCents;
        accountReserved += amountCents;
      }
      if (accountReserved > 0n) {
        reservedByAccount.set(account.id, accountReserved);
      }
    }

    const amountCents = claim.requestedAmountCents - remaining;
    if (!reservations.length) return { amountCents: 0n };
    const historic = await tx.expenseLoanOffsetReservation.aggregate({
      where: { expenseClaimId: claim.id }, _max: { sequenceNo: true }
    });
    const previousSequence = historic._max.sequenceNo ?? 0;
    await tx.expenseLoanOffsetReservation.createMany({
      data: reservations.map(reservation => ({ ...reservation, sequenceNo: previousSequence + reservation.sequenceNo }))
    });
    for (const account of accounts) {
      const add = reservedByAccount.get(account.id);
      if (!add) continue;
      await tx.employeeProjectLoanAccount.update({
        where: { id: account.id },
        data: { reservedOffsetAmountCents: account.reservedOffsetAmountCents + add }
      });
    }
    await this.audit.record(tx, {
      actorUserId,
      action: "expense_claim.loan_offset.reserve",
      businessType: "expense_claim",
      businessId: claim.id,
      metadata: {
        loanAccountIds: [...reservedByAccount.keys()],
        amountCents: amountCents.toString(),
        allocationCount: reservations.length
      }
    });
    return { amountCents };
  }

  private async releaseLoanOffsetReservations(tx: Prisma.TransactionClient, expenseClaimId: string, actorUserId: string, reason: string) {
    const reservations = await tx.expenseLoanOffsetReservation.findMany({ where: { expenseClaimId, status: "reserved" }, select: { id: true, loanAccountId: true, amountCents: true } });
    if (!reservations.length) return 0n;
    const byAccount = groupReservationAmounts(reservations);
    for (const [loanAccountId, amountCents] of byAccount) {
      const accounts = await tx.$queryRaw<Array<{ id: string; reservedOffsetAmountCents: bigint }>>(Prisma.sql`SELECT "id", "reservedOffsetAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${loanAccountId} FOR UPDATE`);
      const account = accounts[0];
      if (!account || account.reservedOffsetAmountCents < amountCents) throw new BadRequestException("借款冲销预留状态异常，暂不能释放");
      await tx.employeeProjectLoanAccount.update({ where: { id: account.id }, data: { reservedOffsetAmountCents: account.reservedOffsetAmountCents - amountCents } });
    }
    await tx.expenseLoanOffsetReservation.updateMany({ where: { id: { in: reservations.map((item) => item.id) }, status: "reserved" }, data: { status: "released", releasedAt: new Date(), adjustedByUserId: actorUserId, adjustmentReason: reason } });
    const amountCents = reservations.reduce((total, item) => total + item.amountCents, 0n);
    await this.audit.record(tx, { actorUserId, action: "expense_claim.loan_offset.release", businessType: "expense_claim", businessId: expenseClaimId, metadata: { amountCents: amountCents.toString(), reason } });
    return amountCents;
  }

  private async appendOperatingExpenseClaimApproval(
    tx: Prisma.TransactionClient,
    projectId: string,
    expenseClaimId: string,
    actorUserId: string
  ): Promise<void> {
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
        sourceBusinessId: expenseClaimId
      },
      actorUserId
    );
  }

  private async appendOperatingExpenseClaimPaymentExecution(
    tx: Prisma.TransactionClient,
    projectId: string,
    paymentExecutionId: string,
    actorUserId: string
  ): Promise<void> {
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
        sourceBusinessId: paymentExecutionId
      },
      actorUserId
    );
  }

  private async appendOperatingEmployeeLoanEntry(
    tx: Prisma.TransactionClient,
    projectId: string,
    loanEntryId: string,
    actorUserId: string
  ): Promise<void> {
    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
      tx,
      {
        projectId,
        sourceType: EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE,
        sourceBusinessId: loanEntryId
      },
      actorUserId
    );
  }

  private async postLoanOffsetReservations(
    tx: Prisma.TransactionClient,
    claim: { id: string; claimType: string; projectId: string | null; applicantUserId: string | null; loanOffsetAmountCents: bigint },
    actorUserId: string
  ) {
    const reservations = await tx.expenseLoanOffsetReservation.findMany({ where: { expenseClaimId: claim.id, status: "reserved" }, orderBy: { sequenceNo: "asc" }, select: { id: true, loanAccountId: true, loanEntryId: true, amountCents: true } });
    if (!reservations.length) return 0n;
    const byAccount = groupReservationAmounts(reservations);
    for (const [loanAccountId, amountCents] of byAccount) {
      const accounts = await tx.$queryRaw<Array<{ id: string; projectId?: string | null; companyEntityId: string | null; offsetAmountCents: bigint; reservedOffsetAmountCents: bigint; balanceAmountCents: bigint }>>(Prisma.sql`SELECT "id", "projectId", "companyEntityId", "offsetAmountCents", "reservedOffsetAmountCents", "balanceAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${loanAccountId} FOR UPDATE`);
      const account = accounts[0];
      if (!account || account.reservedOffsetAmountCents < amountCents || account.balanceAmountCents < amountCents) throw new BadRequestException("借款冲销预留状态异常，暂不能入账");
      const sequences = await tx.$queryRaw<Array<{ nextSequenceNo: bigint }>>(Prisma.sql`SELECT COALESCE(MAX("sequenceNo"), 0) + 1 AS "nextSequenceNo" FROM "EmployeeProjectLoanEntry" WHERE "loanAccountId" = ${account.id}`);
      const accountReservations = reservations.filter((item) => item.loanAccountId === account.id);
      const isSameProjectAccount =
        Boolean(claim.projectId) &&
        (account.projectId === undefined || account.projectId === claim.projectId);
      const createdOffsetEntries: Array<{ id: string; occurredAt: Date; sourceReservationId: string | null; amountCents: bigint; sequenceNo: bigint }> = [];
      for (const reservation of accountReservations) {
        const occurredAt = new Date();
        const sequenceNo = sequences[0]!.nextSequenceNo + BigInt(accountReservations.indexOf(reservation));
        const entry = await tx.employeeProjectLoanEntry.create({ data: { loanAccountId: account.id, sequenceNo, entryType: "offset", amountCents: reservation.amountCents, balanceDeltaCents: -reservation.amountCents, sourceExpenseClaimId: claim.id, sourceReservationId: reservation.id, occurredAt, createdByUserId: actorUserId } });
        createdOffsetEntries.push({
          id: entry.id,
          occurredAt: (entry as { occurredAt?: Date }).occurredAt ?? occurredAt,
          sourceReservationId: reservation.id,
          amountCents: reservation.amountCents,
          sequenceNo
        });
      }
      if (claim.projectId && isSameProjectAccount && createdOffsetEntries.length > 0) {
        let operatingCompanyByEntryId: Map<string, string | null> | null = null;
        if (typeof tx.employeeProjectLoanEntry?.findMany === "function") {
          const allAccountEntries = (await tx.employeeProjectLoanEntry.findMany({
            where: {
              loanAccountId: account.id,
              entryType: { in: ["disbursement", "offset", "repayment", "reversal"] }
            },
            orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
          })) ?? [];
          if (allAccountEntries.length > 0) {
            const analysis = await analyzeEmployeeLoanAccountOperatingState(
              tx as never,
              {
                id: account.id,
                projectId: claim.projectId,
                companyEntityId: account.companyEntityId
              },
              allAccountEntries
            );
            operatingCompanyByEntryId = analysis.operatingCompanyByEntryId;
          }
        }
        for (const offsetEntry of createdOffsetEntries) {
          const shouldAppend = operatingCompanyByEntryId
            ? Boolean(operatingCompanyByEntryId.get(offsetEntry.id))
            : true;
          if (shouldAppend) {
            await this.appendOperatingEmployeeLoanEntry(
              tx,
              claim.projectId,
              offsetEntry.id,
              actorUserId
            );
          }
        }
      }
      await tx.employeeProjectLoanAccount.update({ where: { id: account.id }, data: { offsetAmountCents: account.offsetAmountCents + amountCents, reservedOffsetAmountCents: account.reservedOffsetAmountCents - amountCents, balanceAmountCents: account.balanceAmountCents - amountCents } });
    }
    await tx.expenseLoanOffsetReservation.updateMany({ where: { id: { in: reservations.map((item) => item.id) }, status: "reserved" }, data: { status: "posted", postedAt: new Date() } });
    const amountCents = reservations.reduce((total, item) => total + item.amountCents, 0n);
    if (amountCents !== claim.loanOffsetAmountCents) throw new BadRequestException("借款冲销预留金额与报销单不一致");
    await this.audit.record(tx, { actorUserId, action: "expense_claim.loan_offset.post", businessType: "expense_claim", businessId: claim.id, metadata: { amountCents: amountCents.toString() } });
    return amountCents;
  }

  private selfReviewMetadata(
    applicant:
      | string
      | { instanceApplicantUserId: string; claimApplicantUserId?: string | null },
    actorUserId: string,
    identity: { representedUserId: string; viaAssignment: boolean },
    input: ReviewExpenseClaimDto
  ) {
    const isApplicant =
      typeof applicant === "string"
        ? applicant === actorUserId
        : applicant.instanceApplicantUserId === actorUserId ||
          (applicant.claimApplicantUserId != null &&
            applicant.claimApplicantUserId === actorUserId);
    if (!isApplicant) return { isSelfReview: false as const, metadata: {} };
    if (identity.representedUserId !== actorUserId || identity.viaAssignment) {
      throw new ForbiddenException("申请人不能通过转交或委托审批自己发起的费用申请");
    }
    const reason = input.selfReviewReason?.trim();
    if (!reason) throw new BadRequestException("审批自己发起的费用申请时，请填写自审原因");
    if (!input.confirmationPassword?.trim()) throw new BadRequestException("自审前，请输入当前密码完成二次确认");
    if (!this.auth) throw new ServiceUnavailableException("审批身份确认服务暂不可用，请稍后重试");
    return { isSelfReview: true as const, auth: this.auth, metadata: { selfReview: true, selfReviewReason: reason } };
  }

  private async prepareSelfReviewConfirmation(claimId: string, actorUserId: string, input: ReviewExpenseClaimDto) {
    if (!input.confirmationPassword?.trim()) return;
    const [instance, claim] = await Promise.all([
      this.prisma.approvalInstance.findFirst({
        where: { businessType: "expense_claim", businessId: claimId, flowType: "expense_claim.approve", status: "in_progress" },
        orderBy: { createdAt: "desc" },
        select: { id: true, applicantUserId: true, currentNodeIndex: true, frozenNodes: true }
      }),
      this.prisma.expenseClaim.findUnique({
        where: { id: claimId },
        select: { status: true, projectId: true, claimType: true, applicantUserId: true }
      })
    ]);
    if (!instance || claim?.status !== "approval_pending") return;
    if (instance.applicantUserId !== actorUserId && claim.applicantUserId !== actorUserId) return;
    const nodeIndex = resolveExpenseReviewNodeIndex(instance, input);
    const nodes = instance.frozenNodes as unknown as ExpenseClaimApprovalNode[];
    const node = nodes[nodeIndex];
    if (!node) return;
    const roleScopes =
      isParallelApprovalRound(instance.frozenNodes) || isSerialApprovalRound(instance.frozenNodes)
        ? await loadExpenseApprovalRoleScopes(this.prisma, actorUserId, claim.projectId)
        : undefined;
    const roles = roleScopes ? [...roleScopes.globalRoleKeys, ...roleScopes.projectRoleKeys]
      : await this.loadRoleKeys(this.prisma, actorUserId, claim.projectId ?? undefined);
    const identity = roleScopes ? resolveExpenseParallelDutyIdentity({ node, actorUserId, actorRoleScopes: roleScopes })
      : resolveApprovalReviewIdentity({ node, actorUserId, actorRoleKeys: roles });
    if (!identity) return;
    const selfReview = this.selfReviewMetadata(
      { instanceApplicantUserId: instance.applicantUserId, claimApplicantUserId: claim.applicantUserId },
      actorUserId,
      identity,
      input
    );
    if (!selfReview.isSelfReview) return;
    const account = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true, passwordHash: true }
    });
    await selfReview.auth.confirmPassword(actorUserId, input.confirmationPassword, { user: { findUnique: async () => account } });
    return { instanceId: instance.id, nodeIndex, passwordHash: account?.passwordHash };
  }

  private async loadRoleKeys(tx: Prisma.TransactionClient, userId: string, projectId?: string): Promise<RoleKey[]> {
    const [assignments, memberships] = await Promise.all([
      tx.userPosition.findMany({ where: { userId, OR: [{ projectId: null }, ...(projectId ? [{ projectId }] : [])] }, select: { positionId: true } }),
      projectId ? tx.projectMember.findMany({ where: { userId, projectId }, select: { positionKey: true } }) : Promise.resolve([])
    ]);
    const positions = assignments.length ? await tx.position.findMany({ where: { id: { in: assignments.map((item) => item.positionId) } }, select: { key: true } }) : [];
    return [...new Set([...positions.map((item) => item.key as RoleKey), ...memberships.map((item) => item.positionKey as RoleKey)])];
  }
}

function resolveExpenseReviewNodeIndex(
  instance: { id: string; frozenNodes: unknown; currentNodeIndex: number },
  input: ReviewExpenseClaimDto
) {
  if (isSerialApprovalRound(instance.frozenNodes)) {
    if (input.approvalInstanceId !== undefined && input.approvalInstanceId !== instance.id) {
      throw new ConflictException("费用审批轮次已变化，请刷新后重新确认");
    }
    if (input.approvalDutyIndex !== undefined && input.approvalDutyIndex !== instance.currentNodeIndex) {
      throw new ConflictException("费用审批职责已办理或已变化，请刷新后重新确认");
    }
    return instance.currentNodeIndex;
  }
  if (!hasVersionedApprovalNodes(instance.frozenNodes)) {
    if (input.approvalInstanceId !== undefined || input.approvalDutyIndex !== undefined) {
      throw new ConflictException("费用审批轮次已变化，请刷新后重新确认");
    }
    return instance.currentNodeIndex;
  }
  const indexes = activeApprovalNodeIndexes(instance.frozenNodes, instance.currentNodeIndex);
  if (input.approvalInstanceId !== instance.id || input.approvalDutyIndex === undefined ||
      !indexes.includes(input.approvalDutyIndex)) {
    throw new ConflictException("费用审批职责已办理或已变化，请刷新后重新确认");
  }
  return input.approvalDutyIndex;
}

function requiredText(value: unknown, message: string) {
  if (typeof value !== "string" || !value.trim()) throw new BadRequestException(message);
  return value.trim();
}

function optionalText(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  return requiredText(value, "文字不能为空白");
}

function addCandidate(candidatesByRole: Map<RoleKey, Set<string>>, role: RoleKey, userId: string) {
  const candidates = candidatesByRole.get(role) ?? new Set<string>();
  candidates.add(userId);
  candidatesByRole.set(role, candidates);
}

function groupReservationAmounts(reservations: Array<{ loanAccountId: string; amountCents: bigint }>) {
  const grouped = new Map<string, bigint>();
  for (const reservation of reservations) {
    grouped.set(reservation.loanAccountId, (grouped.get(reservation.loanAccountId) ?? 0n) + reservation.amountCents);
  }
  return grouped;
}

function canActorWithdrawExpenseClaim(
  claim: { handledByUserId: string; applicantUserId: string | null },
  instance: { applicantUserId: string } | null | undefined,
  actorUserId: string
): boolean {
  if (!instance) return false;
  return (
    claim.handledByUserId === actorUserId ||
    instance.applicantUserId === actorUserId ||
    (claim.applicantUserId != null && claim.applicantUserId === actorUserId)
  );
}

async function hasAnyApprovedActionInRound(
  db: Prisma.TransactionClient | PrismaService,
  instance: { id: string; currentNodeIndex?: number; frozenNodes: unknown }
): Promise<boolean> {
  if (Array.isArray(instance.frozenNodes)) {
    const hasApprovedNode = (instance.frozenNodes as Array<Record<string, unknown>>).some(
      (node) => Array.isArray(node?.approvedRoleKeys) && node.approvedRoleKeys.length > 0
    );
    if (hasApprovedNode) return true;
    if (
      !isParallelApprovalRound(instance.frozenNodes) &&
      typeof instance.currentNodeIndex === "number" &&
      instance.currentNodeIndex > 0
    ) {
      return true;
    }
  }
  const logRepo = (db as unknown as {
    approvalActionLog?: {
      findFirst?: (args: {
        where: { approvalInstanceId: string; action: string };
        select: { id: true };
      }) => Promise<{ id: string } | null>;
    };
  }).approvalActionLog;
  if (typeof logRepo?.findFirst === "function") {
    const approvedLog = await logRepo.findFirst({
      where: { approvalInstanceId: instance.id, action: "approve" },
      select: { id: true }
    });
    if (approvedLog) return true;
  }
  return false;
}

function isReturnedExpenseDraft(claim: {
  claimType: string; projectId: string | null; actualPurchaseBatchId: string | null; generalProcurementId: string | null; linkedProcurementKind?: string | null;
  status: string; submittedAt: Date | null; approvalInstanceId: string | null; approvedAt: Date | null; voidedAt: Date | null; fundedAmountCents: bigint;
}): boolean {
  return supportsExpenseParallelApproval(claim) && claim.status === "draft" && Boolean(claim.submittedAt) &&
    !claim.approvalInstanceId && !claim.approvedAt && !claim.voidedAt && claim.fundedAmountCents === 0n;
}

function isEditableExpenseDraft(claim: {
  claimType: string; projectId: string | null; actualPurchaseBatchId: string | null; generalProcurementId: string | null; linkedProcurementKind?: string | null;
  status: string; submittedAt: Date | null; approvalInstanceId: string | null; approvedAt: Date | null; voidedAt: Date | null; fundedAmountCents: bigint;
}): boolean {
  return supportsExpenseParallelApproval(claim) && claim.status === "draft" &&
    !claim.approvalInstanceId && !claim.approvedAt && !claim.voidedAt && claim.fundedAmountCents === 0n;
}

const STANDALONE_INCIDENTAL_CATEGORY_SET = new Set<string>([
  "temporary_service",
  "temporary_machinery_shift",
  "sporadic_labor",
  "other_incidental"
]);

const EXPENSE_LEDGER_EXPORT_COLUMN_ALIASES: Record<string, string> = {
  requestedAmount: "requestedAmountYuan",
  settledAmount: "settledAmountYuan",
  outstandingAmount: "outstandingAmountYuan",
  createdAt: "createdAtIso",
  updatedAt: "updatedAtIso"
};

type ExpenseLedgerClaimTypeFilter = "reimbursement" | "incidental_expense" | "loan";

function expenseLedgerClaimType(value: unknown): ExpenseLedgerClaimTypeFilter | undefined {
  return value === "reimbursement" || value === "incidental_expense" || value === "loan"
    ? value
    : undefined;
}

function positiveCents(value: unknown, message: string) {
  if (typeof value !== "string") throw new BadRequestException(message);
  const cents = parseMoneyCentsInput(value, message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

function receiptCount(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10000) {
    throw new BadRequestException("单据张数必须在 0 到 10000 之间");
  }
  return value;
}

function dateOnly(value: string, field: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw new BadRequestException(`${field}格式不正确`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException(`${field}格式不正确`);
  }
  return date;
}

type ExpenseLedgerView = "all" | "drafts" | "in_progress" | "pending_funds" | "completed" | "ended";
const COMPLETED_EXPENSE_CLAIM_STATUSES = new Set<string>(["paid", "offset_completed", "disbursed"]);
const ENDED_EXPENSE_CLAIM_STATUSES = new Set<string>(["rejected", "voided", "withdrawn"]);
const PENDING_FUNDS_EXPENSE_CLAIM_STATUSES = new Set<string>([
  "approved_pending_payment",
  "partially_paid",
  "approved_pending_disbursement",
  "partially_disbursed"
]);

type ExpenseLedgerRow = {
  id: string;
  code: string;
  claimType: string;
  claimTypeLabel: string;
  categoryLabel: string;
  loanFundingChannel?: string | null;
  status: string;
  statusLabel: string;
  latestRejection: LatestApprovalRejection | null;
  currentNodeName: string;
  pendingApproverNames: string;
  returnReason: string;
  projectId: string | null;
  projectName: string;
  companyName: string;
  applicantUserId: string | null;
  applicantName: string;
  handledByName: string;
  reason: string;
  payeeName: string;
  requestedAmountCents: string;
  requestedAmountYuan: string;
  loanOffsetAmountCents: string;
  companyPayableAmountCents: string;
  fundedAmountCents: string;
  voidedRemainingAmountCents?: string;
  closedShortAt?: string | null;
  refundedAmountCents?: string;
  createdAt: string;
  submittedAt: string | null;
  updatedAt: string;
};

/** 可跨项目查账的岗位：财务、综合、公司领导与项目经理。 */
const EXPENSE_LEDGER_GLOBAL_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "project_manager"
]);

const COMPANY_DAILY_PROCUREMENT_SELECT_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "material_director",
  "material_staff"
]);

const EXPENSE_LEDGER_COLUMNS: LedgerExcelColumn<Record<string, unknown>>[] = [
  { header: "报销编号", key: "code", width: 20, required: true },
  { header: "项目或使用单位", key: "projectName", width: 26, required: true },
  { header: "报销单位", key: "companyName", width: 24, required: true },
  { header: "报销人/借款人", key: "applicantName", width: 16, required: true },
  { header: "业务类型", key: "claimTypeLabel", width: 14 },
  { header: "费用类别", key: "categoryLabel", width: 16 },
  { header: "事由", key: "reason", width: 32 },
  { header: "收款对象", key: "payeeName", width: 20 },
  {
    header: "申请金额（元）",
    key: "requestedAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum",
    required: true
  },
  {
    header: "已付款/冲销（元）",
    key: "settledAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum"
  },
  {
    header: "待付金额（元）",
    key: "outstandingAmountYuan",
    width: 18,
    kind: "number",
    numFmt: LEDGER_MONEY_FORMAT,
    align: "right",
    total: "sum"
  },
  { header: "状态", key: "statusLabel", width: 16 },
  { header: "当前节点", key: "currentNodeName", width: 18 },
  { header: "当前处理人", key: "pendingApproverNames", width: 16 },
  { header: "退回原因", key: "returnReason", width: 28 },
  { header: "经办人", key: "handledByName", width: 14 },
  { header: "提交时间", key: "createdAtIso", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT },
  { header: "更新时间", key: "updatedAtIso", width: 16, kind: "date", numFmt: LEDGER_DATE_FORMAT }
];

function expensePendingHandlerFields(
  row: {
    status: string;
    claimType?: string;
    loanFundingChannel?: string | null;
    paymentSubject?: string | null;
    applicantNameSnapshot?: string | null;
    handledByNameSnapshot?: string | null;
  },
  activeApproval: {
    currentHandlerNames: string[];
    currentHandlerMode: "single" | "any" | "all";
    currentHandlerSubtitle: string;
    myApprovalTurnState?: "current" | "upcoming" | "none";
    nodesAheadCount?: number | null;
    myUpcomingNodeName?: string | null;
  } | null,
  latestRejection: { nodeName: string } | null,
  nonApprovalHolders?: string[]
): PendingHandlerFields {
  if (row.status === "approval_pending" && activeApproval) {
    return {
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
  }
  const ownerName =
    row.handledByNameSnapshot?.trim() || row.applicantNameSnapshot?.trim() || "";
  if ((row.status === "draft" && latestRejection) || row.status === "rejected") {
    return {
      currentHandlerNames: ownerName ? [ownerName] : [],
      currentHandlerMode: "single",
      currentHandlerSubtitle: latestRejection ? `${latestRejection.nodeName}已驳回` : "已驳回待修改"
    };
  }
  if (row.status === "draft") {
    return {
      currentHandlerNames: ownerName ? [ownerName] : [],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "草稿待提交"
    };
  }
  if (
    row.status === "approved_pending_payment" ||
    row.status === "partially_paid" ||
    row.status === "approved_pending_disbursement" ||
    row.status === "partially_disbursed"
  ) {
    const holders = nonApprovalHolders ?? [];
    const isPublicCash =
      row.loanFundingChannel === "public_cash" || row.paymentSubject === "public_cash";
    const isLoan =
      row.claimType === "loan" ||
      row.status === "approved_pending_disbursement" ||
      row.status === "partially_disbursed";
    const subtitle = isPublicCash
      ? isLoan
        ? "待公共现金保管人放款"
        : "待公共现金保管人付款"
      : isLoan
        ? "待出纳放款"
        : "待出纳付款";
    return {
      currentHandlerNames: holders,
      currentHandlerMode: holders.length > 1 ? "any" : "single",
      currentHandlerSubtitle: subtitle
    };
  }
  return {};
}

function expenseLedgerView(value: unknown): ExpenseLedgerView {
  return value === "drafts" ||
    value === "in_progress" ||
    value === "pending_funds" ||
    value === "completed" ||
    value === "ended"
    ? value
    : "all";
}

function positiveInteger(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : fallback;
}

function expenseClaimCompanyDisplay(
  companyEntityNameSnapshot: string | null,
  claimType: string,
  loanFundingChannel?: string | null
): string {
  if (companyEntityNameSnapshot?.trim()) return companyEntityNameSnapshot;
  if (claimType === "loan") {
    return loanFundingChannel === "public_cash" ? "公共现金（现金放款）" : "公司账户（财务放款）";
  }
  return "";
}

function expenseClaimTypeLabel(value: string): string {
  return value === "loan"
    ? "暂支备用金"
    : value === "incidental_expense"
      ? "无合同直接付款"
      : "费用报销";
}

function expenseClaimStatusLabel(value: string, noPayment = false): string {
  return ({
    draft: "草稿",
    approval_pending: "审批中",
    approved_pending_payment: "待公司付款",
    partially_paid: "部分公司付款",
    paid: "公司补付完成",
    approved_pending_disbursement: "待放款",
    partially_disbursed: "部分放款",
    disbursed: "已放款",
    offset_completed: noPayment ? "审批通过，无需付款" : "借款冲销完成",
    rejected: "已驳回",
    voided: "已放弃",
    withdrawn: "已放弃"
  } as Record<string, string>)[value] ?? "待确认状态";
}

const INCIDENTAL_EXPENSE_CATEGORY_LABELS: Record<string, string> = {
  temporary_service: "非材料临时服务",
  temporary_machinery_shift: "临时机械台班",
  sporadic_labor: "零星用工",
  other_incidental: "其他非材料临时费用",
  ...Object.fromEntries(
    GENERAL_PROCUREMENT_CATEGORIES.map((item) => [
      `procurement_${item.key}`,
      `综合采购·${item.label}`
    ])
  )
};

function expenseCategoryLabel(
  claimType: string,
  incidentalExpenseCategory: string | null,
  lineCategory: string | null,
  loanFundingChannel?: string | null
): string {
  if (claimType === "loan") {
    return loanFundingChannel === "public_cash"
      ? "现金放款"
      : loanFundingChannel === "company"
        ? "公司放款"
        : "暂支备用金";
  }
  if (claimType === "incidental_expense") {
    return incidentalExpenseCategory
      ? INCIDENTAL_EXPENSE_CATEGORY_LABELS[incidentalExpenseCategory] ?? "待确认类别"
      : "待确认类别";
  }
  return lineCategory ?? "待确定";
}

function expenseCurrentNodeLabel(
  status: string,
  hasRejection: boolean,
  activeNodeName?: string,
  loanFundingChannel?: string | null
): string {
  if (status === "approval_pending") return activeNodeName ?? "审批中";
  if (status === "draft") return hasRejection ? "已退回修改" : "草稿填写";
  if (status === "approved_pending_payment" || status === "partially_paid") return "待公司付款";
  if (status === "approved_pending_disbursement" || status === "partially_disbursed") {
    return loanFundingChannel === "public_cash" ? "待现金放款" : "待公司放款";
  }
  if (status === "disbursed" || status === "offset_completed" || status === "paid") return "已完成";
  if (status === "rejected") return "已驳回";
  if (status === "voided" || status === "withdrawn") return "已结束";
  return "—";
}

function expensePendingOwnerLabel(
  status: string,
  applicantName: string,
  pendingApproverNames?: string,
  loanFundingChannel?: string | null
): string {
  if (status === "approval_pending") return pendingApproverNames ?? "审批人";
  if (status === "draft") return applicantName || "申请人";
  if (status === "approved_pending_disbursement" || status === "partially_disbursed") {
    return loanFundingChannel === "public_cash" ? "综合部主管" : "财务";
  }
  if (status === "approved_pending_payment" || status === "partially_paid") {
    return "财务";
  }
  return "—";
}

function formatRejectionReason(rejection: LatestApprovalRejection | null): string {
  if (!rejection) return "—";
  return `${rejection.actorName}：${rejection.comment || "已驳回，请核对修改"}`;
}
